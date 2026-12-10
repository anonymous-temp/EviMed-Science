"""The six-stage analysis pipeline.

    normalize -> overview -> signals -> label cross-check (+ evidence)
    -> LLM interpretation -> assemble

Failure policy (explicit, never silent):
- drug name unresolvable        -> NormalizationError (maps to HTTP 400);
- zero FAERS reports for drug   -> NoDataError (clear "no data" outcome);
- target ADR unresolvable       -> NormalizationError with candidates;
- openFDA outage mid-run        -> typed OpenFDAError propagates;
- LLM label check / interpret   -> degraded report (statistics + methodology
                                   note), never a failed run;
- evidence layer unconfigured   -> skipped with a visible note;
- the whole run is bounded by ``timeout_seconds``.
"""

from __future__ import annotations

import asyncio
import inspect
from collections.abc import Awaitable, Callable
from datetime import date
from typing import Any
from urllib.parse import quote

from safety_agent.analysis.interpret import interpret_results
from safety_agent.analysis.models import (
    AnalysisResult,
    NormalizedReaction,
    SignalRow,
    UnresolvedReaction,
    signal_row_from_analysis,
)
from safety_agent.analysis.overview import OverviewBuilder
from safety_agent.core.exceptions import (
    EvidenceSearchError,
    LLMError,
    NoDataError,
    NoResults,
    NormalizationError,
)
from safety_agent.core.logging import get_logger
from safety_agent.evidence.label_check import check_label_coverage
from safety_agent.evidence.models import EvidenceLayerResult
from safety_agent.faers import DrugScope, FrozenFAERSSnapshot
from safety_agent.normalize.adr import normalize_adr_async
from safety_agent.normalize.drugs import normalize_drug
from safety_agent.normalize.routes import describe_routes
from safety_agent.openfda.live_counts import (
    DrugCoverage,
    IndicationStratum,
    count_reaction,
    drug_coverage,
    event_url,
    indication_stratum,
    reaction_searches,
)
from safety_agent.openfda.queries import (
    DRUG_FIELD_MEDICINALPRODUCT,
    DRUG_FIELD_OPENFDA_GENERIC,
    DRUG_FIELD_UNION,
    FIELD_REACTION_EXACT,
    LiveDrugScope,
    characterization_roles,
    date_range_clause,
    openfda_search_name,
    reaction_clause,
    role_filter_codes,
)
from safety_agent.signals.pt_categories import (
    CATEGORY_LABELS_ZH,
    pt_category,
)
from safety_agent.signals import (
    DEFAULT_MGPS_PRIOR,
    MGPSPrior,
    analyze,
    build_table_from_counts,
    evaluate,
)

logger = get_logger(__name__)

#: (stage, status, detail) -> None or awaitable; status: started|finished|degraded
StageCallback = Callable[[str, str, dict[str, Any]], "Awaitable[None] | None"]

DEFAULT_TIMEOUT_SECONDS = 300.0

#: Automatic candidates are drawn from the drug's own most-reported PTs and
#: ranked by IC025 (not by report count): count order surfaces the PTs every
#: drug has (death, drug ineffective, product issues) ahead of the ones that
#: are disproportionate to this drug.
CANDIDATE_POOL = 100
#: openFDA's count limit; one background query gives the event total of every
#: PT frequent enough to be in it.
BACKGROUND_TERM_LIMIT = 1000
#: The signal rule needs a >= 3, so a candidate with fewer reports cannot be one.
MIN_CANDIDATE_REPORTS = 3


class AnalysisPipeline:
    """Orchestrates one full drug-safety analysis run."""

    def __init__(
        self,
        *,
        openfda: "object",
        llm: "object | None" = None,
        evidence: "object | None" = None,
        on_stage: StageCallback | None = None,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        top_pt_count: int = 10,
        signal_concurrency: int = 8,
        openfda_base_url: str = "https://api.fda.gov",
        name_fallback: "object | None" = None,
        adr_fallback: "object | None" = None,
        drug_field: str = DRUG_FIELD_UNION,
        ps_only: bool = True,
        indication: str | None = None,
        faers_snapshot: FrozenFAERSSnapshot | None = None,
        drug_aliases: tuple[str, ...] = (),
        suspect_roles: frozenset[str] = frozenset({"PS"}),
        drug_routes: tuple[str, ...] = (),
        study_date_from: date | str | None = None,
        study_date_to: date | str | None = None,
        background_date_from: date | str | None = None,
        background_date_to: date | str | None = None,
        gps_prior: MGPSPrior = DEFAULT_MGPS_PRIOR,
    ) -> None:
        self._openfda = openfda
        self._llm = llm
        self._evidence = evidence
        self._on_stage = on_stage
        self._timeout = timeout_seconds
        self._top_pt_count = top_pt_count
        self._sem = asyncio.Semaphore(signal_concurrency)
        self._base_url = openfda_base_url.rstrip("/")
        # LLM translation seams for CJK inputs (DrugNameLLMFallback /
        # AdrTermLLMFallback protocols; None keeps rules-only behavior).
        self._name_fallback = name_fallback
        self._adr_fallback = adr_fallback
        # Pharmacovigilance query conventions (READUS-PV aligned):
        # standardized generic-name field + suspect-only approximation.
        # drugcharacterization:1 covers PS+SS — see queries.py notes.
        self._drug_field = drug_field
        self._ps_only = ps_only
        self._indication = " ".join(indication.split()) if indication and indication.strip() else None
        self._faers_snapshot = faers_snapshot
        self._drug_aliases = drug_aliases
        validated_scope = DrugScope(
            names=("scope-validation",),
            role_codes=suspect_roles,
            routes=drug_routes,
            date_from=study_date_from,
            date_to=study_date_to,
            background_date_from=background_date_from,
            background_date_to=background_date_to,
        )
        self._suspect_roles = validated_scope.role_codes
        self._drug_routes = validated_scope.routes
        self._study_date_from = validated_scope.date_from
        self._study_date_to = validated_scope.date_to
        self._background_date_from = validated_scope.background_date_from
        self._background_date_to = validated_scope.background_date_to
        self._gps_prior = gps_prior
        # Reaction terms that matched no FAERS report at all. Reported as
        # unmatched instead of becoming a zero-cell-corrected ROR row.
        self._unmatched_reactions: list[str] = []
        self._candidate_notes: list[str] = []
        self._indication_stratum: IndicationStratum | None = None

    async def run(
        self,
        drug: str,
        reactions: list[str] | None = None,
        *,
        language: str = "zh",
    ) -> AnalysisResult:
        return await asyncio.wait_for(
            self._run(drug, reactions or [], language=language),
            timeout=self._timeout,
        )

    # -- stages -------------------------------------------------------------

    async def _run(
        self, drug: str, reaction_queries: list[str], *, language: str
    ) -> AnalysisResult:
        notes: list[str] = []
        self._unmatched_reactions = []
        self._candidate_notes = []
        self._indication_stratum = None
        coverage: DrugCoverage | None = None

        # 1) normalize
        await self._emit("normalize", "started")
        drug_norm = await normalize_drug(
            drug, client=self._openfda, llm_fallback=self._name_fallback
        )
        if not drug_norm.normalized:
            raise NormalizationError(
                f"药品名无法归一化: {drug}",
                detail=f"candidates: {[c.term for c in drug_norm.candidates]}",
            )
        if openfda_search_name(drug_norm.normalized) is None:
            # FAERS names are Latin-script and openFDA answers 400 to anything
            # else; an untranslated CJK name is a normalization failure, not a
            # query to send.
            raise NormalizationError(
                f"药品名无法归一为 FAERS 可检索的拉丁字符名称: {drug}",
                detail=f"candidates: {[c.term for c in drug_norm.candidates]}",
            )
        normalized_reactions: list[NormalizedReaction] = []
        unresolved: list[UnresolvedReaction] = []
        for query in reaction_queries:
            result = await normalize_adr_async(
                query, llm_fallback=self._adr_fallback, client=self._openfda
            )
            if result.normalized is None:
                unresolved.append(
                    UnresolvedReaction(
                        query=query,
                        method=result.method,
                        candidates=[c.term for c in result.candidates[:5]],
                    )
                )
                continue
            normalized_reactions.append(
                NormalizedReaction(
                    query=query,
                    normalized=result.normalized,
                    method=result.method,
                    confidence=result.confidence,
                )
            )
        if unresolved:
            described = "; ".join(
                f"{item.query}(候选: {', '.join(item.candidates) or '无'})"
                for item in unresolved
            )
            if not normalized_reactions:
                # Nothing the request named can be computed: a report on other
                # reactions would answer a different question.
                raise NormalizationError(
                    "ADR 词无法归一化: " + "、".join(item.query for item in unresolved),
                    detail=f"candidates: {described}",
                )
            # One term that is not a MedDRA PT refuses that term's computation,
            # not the whole analysis of the terms that are.
            notes.append(
                "以下 ADR 词未能确定性归一为 MedDRA PT,未纳入目标 ADR 统计: " + described
            )
            await self._emit(
                "normalize", "degraded",
                reason="unresolved_reaction_terms",
                terms=[item.query for item in unresolved],
            )
        normalized_reactions, duplicate_reaction_groups = _deduplicate_reactions(
            normalized_reactions
        )
        if duplicate_reaction_groups:
            details = "; ".join(
                f"{normalized}: {', '.join(queries)}"
                for normalized, queries in duplicate_reaction_groups.items()
            )
            notes.append(
                "ADR 同义输入在 MedDRA PT 归一后已合并,"
                f"每个 PT 仅保留一条统计记录: {details}"
            )
        await self._emit("normalize", "finished", normalized=drug_norm.normalized)

        # 2) case overview (also proves data availability). The live exposure
        # set is the union of every drug-name field (see LiveDrugScope), so no
        # field has to be empty before another is tried.
        await self._emit("overview", "started")
        snapshot_scope: DrugScope | None = None
        drug_search = ""
        if self._faers_snapshot is not None:
            snapshot_scope = DrugScope(
                names=(drug_norm.normalized, *self._drug_aliases),
                role_codes=self._suspect_roles,
                routes=self._drug_routes,
                date_from=self._study_date_from,
                date_to=self._study_date_to,
                background_date_from=self._background_date_from,
                background_date_to=self._background_date_to,
            )
            overview = await asyncio.to_thread(
                self._faers_snapshot.overview, snapshot_scope
            )
            drug_field_used = "frozen_normalized"
            notes.append(
                "信号统计使用冻结 FAERS 逐报告快照;药名与 ROLE_COD 在同一药品对象上精确匹配。"
            )
            if self._indication:
                notes.append(
                    "同适应证对照仅在 live openFDA 档计算;冻结快照档未按适应证限定,"
                    f"适应证「{self._indication}」未参与计算。"
                )
        else:
            live_scope = self._live_scope(drug_norm.normalized)
            if live_scope.unsearchable_aliases:
                notes.append(
                    "以下药名别名不是拉丁字符,openFDA 无法检索,未纳入药名检索(仅作记录): "
                    + "、".join(live_scope.unsearchable_aliases)
                )
            drug_field_used = self._drug_field
            drug_search = live_scope.search(drug_field_used)
            builder = OverviewBuilder(self._openfda)
            overview = None
            try:
                overview = await builder.build(
                    drug_search,
                    drug_norm.normalized,
                    drug_aliases=await self._target_names(drug_norm.normalized),
                )
            except NoResults:
                overview = None
            if self._ps_only:
                notes.append(
                    "openFDA live 聚合仅表示报告同时含目标药和 suspect 药,无法保证二者属于同一 drug 对象;"
                    "该口径为报告级近似,不是 PS-only。"
                )
            if self._drug_routes:
                notes.append(
                    "给药途径按 openFDA 的 ICH E2B 途径代码检索("
                    + describe_routes(self._drug_routes)
                    + ");openFDA live 聚合仅表示报告同时含目标药、指定角色和给药途径,"
                    "无法保证三者属于同一 drug 对象。"
                )
            if overview is None or overview.total_reports == 0:
                raise NoDataError(
                    await explain_empty_scope(self._count, live_scope, self._drug_field)
                )
            if drug_field_used == DRUG_FIELD_UNION:
                coverage = await drug_coverage(self._count, live_scope)
                generic_share = coverage.fields.get(DRUG_FIELD_OPENFDA_GENERIC, 0)
                if coverage.union and generic_share / coverage.union < 0.9:
                    notes.append(
                        "openfda.generic_name 只覆盖该药暴露集的 "
                        f"{generic_share / coverage.union:.1%}"
                        f"({generic_share:,} / {coverage.union:,} 份);"
                        "暴露集取 generic_name、activesubstancename 与 medicinalproduct 的并集。"
                    )
        if overview is None or overview.total_reports == 0:
            raise NoDataError(f"FAERS 中未检索到 {drug_norm.normalized} 的任何报告")
        await self._emit("overview", "finished", total=overview.total_reports)

        # 3) signals for user-specified + top PTs
        await self._emit("signals", "started")
        if snapshot_scope is not None:
            signals = await self._snapshot_signals(snapshot_scope, normalized_reactions)
        else:
            signals = await self._signals(
                drug_search, overview.total_reports, normalized_reactions
            )
        notes.extend(self._candidate_notes)
        await self._emit("signals", "finished", rows=len(signals))

        # 4) label cross-check (LLM flash) + optional EviMed evidence
        await self._emit("evidence", "started")
        user_pts = [r.normalized for r in normalized_reactions if r.normalized]
        label_report = None
        if self._llm is not None and user_pts:
            label_report = await check_label_coverage(
                self._openfda, self._llm, drug_norm.normalized, user_pts
            )
            if label_report.status != "ok":
                notes.append(f"说明书对照:{label_report.note or label_report.status}")
        elif self._llm is None:
            notes.append("说明书对照:LLM 未配置,未执行。")
        evidence_result = await self._evidence_layer(drug_norm.normalized, user_pts, notes)
        await self._emit("evidence", "finished")

        # 5) LLM interpretation (Pro) — degradable
        await self._emit("interpret", "started")
        interpretation = None
        llm_status: str = "ok"
        if self._llm is None:
            llm_status = "not_configured"
            notes.append("LLM 未配置(DEEPSEEK_API_KEY 为空),报告仅含统计结果与方法学声明。")
            await self._emit("interpret", "degraded", reason="llm_not_configured")
        else:
            focus = _focus_reactions(signals, user_pts)
            try:
                interpretation = await interpret_results(
                    self._llm,
                    drug=drug_norm.normalized,
                    overview=overview,
                    signals=signals,
                    label_check=label_report,
                    focus_reactions=focus,
                    data_source="frozen_faers" if snapshot_scope is not None else "openfda_live",
                )
                await self._emit("interpret", "finished")
            except LLMError as exc:
                llm_status = "degraded"
                notes.append(f"LLM 解读失败({exc.message}),报告降级为仅统计结果。")
                logger.warning("interpretation degraded: %s", exc)
                await self._emit("interpret", "degraded", reason=exc.message)

        # 6) assemble
        if self._unmatched_reactions:
            notes.append(
                "以下反应术语在 FAERS 中无任何匹配报告,未产生信号行(可能非 MedDRA PT 或拼写不符):"
                + "、".join(self._unmatched_reactions)
            )
            await self._emit(
                "signals", "degraded",
                reason="unmatched_reaction_terms",
                terms=list(self._unmatched_reactions),
            )
        query_urls = (
            self._label_query_url(drug_norm.normalized)
            if snapshot_scope is not None
            else self._query_urls(drug_search, drug_norm.normalized, user_pts)
        )
        provenance = self._faers_snapshot.provenance if self._faers_snapshot else None
        releases = sorted(getattr(self._openfda, "releases_used", None) or ())
        if len(releases) > 1:
            notes.append(
                "openFDA 计数来自多个 FAERS 数据版本(" + "、".join(releases) + "),"
                "版本核对未能完成,缓存中的旧版本答案未被替换。"
            )
        return AnalysisResult(
            drug_query=drug,
            drug_normalized=drug_norm.normalized,
            drug_candidates=[c.term for c in drug_norm.candidates],
            reactions=normalized_reactions,
            language=language,
            overview=overview,
            signals=signals,
            label_check=label_report,
            evidence=evidence_result,
            interpretation=interpretation,
            llm_status=llm_status,  # type: ignore[arg-type]
            degradation_notes=notes,
            unmatched_reactions=list(self._unmatched_reactions),
            unresolved_reactions=unresolved,
            query_urls=query_urls,
            drug_field=self._drug_field,
            # Deprecated compatibility flag: True only when the target drug
            # itself is bound to raw ROLE_COD=PS in a frozen snapshot.
            ps_only=(
                snapshot_scope is not None and self._suspect_roles == frozenset({"PS"})
            ),
            drug_field_used=drug_field_used,
            drug_aliases=list(self._drug_aliases),
            drug_coverage=coverage.as_dict() if coverage is not None else None,
            indication=self._indication,
            indication_stratum=(
                self._indication_stratum.as_dict()
                if self._indication_stratum is not None
                else None
            ),
            data_source="frozen_faers" if snapshot_scope is not None else "openfda_live",
            suspect_binding=(
                "same_drug_object"
                if snapshot_scope is not None
                else "report_contains_suspect_approximation"
                if self._live_characterization()
                else "target_name_only"
            ),
            suspect_roles=(
                sorted(self._suspect_roles)
                if snapshot_scope is not None
                else self._live_roles()
            ),
            administration_routes=list(self._drug_routes),
            study_date_from=(
                snapshot_scope.date_from.isoformat()
                if snapshot_scope is not None and snapshot_scope.date_from
                else _iso_date(self._study_date_from)
            ),
            study_date_to=(
                snapshot_scope.date_to.isoformat()
                if snapshot_scope is not None and snapshot_scope.date_to
                else _iso_date(self._study_date_to)
            ),
            background_date_from=(
                snapshot_scope.background_date_from.isoformat()
                if snapshot_scope is not None and snapshot_scope.background_date_from
                else _iso_date(self._background_date_from or self._study_date_from)
            ),
            background_date_to=(
                snapshot_scope.background_date_to.isoformat()
                if snapshot_scope is not None and snapshot_scope.background_date_to
                else _iso_date(self._background_date_to or self._study_date_to)
            ),
            snapshot_id=provenance.snapshot_id if provenance else None,
            snapshot_source=provenance.source if provenance else None,
            snapshot_sha256=provenance.sha256 if provenance else None,
            snapshot_extracted_at=provenance.extracted_at if provenance else None,
            snapshot_deduplication=provenance.deduplication if provenance else None,
            openfda_last_updated=releases,
            gps_prior_fitted=self._gps_prior.fitted,
            gps_prior_id=self._gps_prior.fit_id,
        )

    def _live_scope(self, drug_name: str) -> LiveDrugScope:
        """The one live-openFDA scope every drug-side query is built from.

        The role filter ANDs into every drug-side query (drug marginal,
        joint counts, all overview aggregations) so the 2x2 cells b/c/d
        derived from them stay marginally consistent; the reaction
        marginal and the grand total deliberately stay unfiltered.
        """
        return LiveDrugScope(
            drug_name=drug_name,
            aliases=self._drug_aliases,
            role_codes=self._suspect_roles if self._ps_only else None,
            routes=self._drug_routes,
            date_from=self._study_date_from,
            date_to=self._study_date_to,
        )

    def _live_characterization(self) -> tuple[str, ...]:
        """drugcharacterization codes the live role filter applies; () = none."""
        return role_filter_codes(self._suspect_roles) if self._ps_only else ()

    def _live_roles(self) -> list[str]:
        """FAERS roles the live filter actually selects (code 1 is PS and SS)."""
        codes = self._live_characterization()
        return characterization_roles(codes) if codes else ["PS", "SS", "C", "I"]

    def _background_search(self) -> str | None:
        date_from = self._background_date_from or self._study_date_from
        date_to = self._background_date_to or self._study_date_to
        if date_from is None and date_to is None:
            return None
        return date_range_clause(date_from, date_to)

    # -- signal computation ---------------------------------------------------

    async def _target_names(self, drug_name: str) -> tuple[str, ...]:
        """Aliases plus the brand names the FDA label gives the target drug.

        The overview's co-medication list drops the target's own products; a
        brand the user never typed (NUBEQA for darolutamide) was ranked first
        among "other" drugs until the label's brand names were added here.
        Only single-ingredient labels count: a combination product's other
        ingredient is a genuine co-medication.
        """
        names = list(self._drug_aliases)
        search_labels = getattr(self._openfda, "search_labels", None)
        if search_labels is not None:
            try:
                labels = await search_labels(drug_name, limit=5)
            except Exception as exc:  # label names are an enrichment, never a failure
                logger.warning("label brand names unavailable for %r: %s", drug_name, exc)
                labels = []
            needle = drug_name.casefold()
            for label in labels:
                generics = [g.casefold() for g in label.generic_names]
                if generics and all(needle in generic for generic in generics):
                    names.extend(label.brand_names)
        return tuple(dict.fromkeys(name for name in names if name.strip()))

    async def _same_indication(
        self, drug_search: str, background_search: str | None
    ) -> IndicationStratum | None:
        if not self._indication:
            return None
        stratum = await indication_stratum(
            self._count, drug_search, self._indication, background_search
        )
        self._indication_stratum = stratum
        if stratum.drug_total == 0:
            self._candidate_notes.append(
                f"同适应证对照:报告中没有目标药与适应证「{self._indication}」同时出现的报告,"
                "同适应证列为空。"
            )
            return None
        return stratum

    async def _signals(
        self,
        drug_search: str,
        drug_total: int,
        normalized_reactions: list[NormalizedReaction],
    ) -> list[SignalRow]:
        background_search = self._background_search()
        grand_total = await self._count(background_search)
        stratum = await self._same_indication(drug_search, background_search)
        user_pts = [r.normalized for r in normalized_reactions if r.normalized]

        async def stratum_for(reaction: str):
            """The same PT's 2x2 inside the indication stratum, or None."""
            if stratum is None:
                return None
            async with self._sem:
                counts = await count_reaction(
                    self._count, stratum.drug_search, reaction, stratum.background_search
                )
            if counts.event_total == 0:
                return None
            table = build_table_from_counts(
                counts.joint, stratum.drug_total, counts.event_total, stratum.grand_total
            )
            metrics = analyze(table, prior=self._gps_prior)
            return table, metrics, evaluate(metrics)

        async def user_row(reaction: str) -> SignalRow | None:
            async with self._sem:
                counts = await count_reaction(
                    self._count, drug_search, reaction, background_search
                )
            if counts.event_total == 0:
                # The term matched no report in the background at all: it is not
                # a MedDRA PT as spelled. A row here would be zero-cell-corrected
                # into ROR = d/b, which reads as an enormous signal.
                self._unmatched_reactions.append(reaction)
                logger.warning(
                    "reaction %r matched no FAERS report; no signal row produced", reaction
                )
                return None
            table = build_table_from_counts(
                counts.joint, drug_total, counts.event_total, grand_total
            )
            metrics = analyze(table, prior=self._gps_prior)
            return signal_row_from_analysis(
                reaction, "user-specified", table, metrics, evaluate(metrics),
                gps_prior_id=self._gps_prior.fit_id,
                stratum=await stratum_for(reaction),
            )

        produced = await asyncio.gather(*(user_row(pt) for pt in user_pts))
        rows = sorted(
            (row for row in produced if row is not None), key=lambda r: -r.a
        )
        candidates = await self._auto_candidates(
            drug_search, drug_total, grand_total, background_search, user_pts
        )
        top_rows: list[SignalRow] = []
        for reaction, table, metrics in candidates:
            top_rows.append(
                signal_row_from_analysis(
                    reaction, "top-pt", table, metrics, evaluate(metrics),
                    gps_prior_id=self._gps_prior.fit_id,
                    stratum=await stratum_for(reaction),
                )
            )
        return rows + top_rows

    async def _auto_candidates(
        self,
        drug_search: str,
        drug_total: int,
        grand_total: int,
        background_search: str | None,
        exclude: list[str],
    ) -> list[tuple[str, Any, Any]]:
        """The drug's most disproportionate reaction PTs among its top 100.

        Every PT in the drug's 100 most reported gets its 2x2 (a from the
        drug-scoped count, the event total from one background count plus one
        query for each PT too rare to be in it), non-reaction categories are
        set aside, and the rest are ranked by IC025. Nothing here is chosen by
        report count.
        """
        if self._top_pt_count <= 0:
            return []
        excluded = {pt.casefold() for pt in exclude}
        drug_terms = await self._openfda.count_terms(
            FIELD_REACTION_EXACT, drug_search, limit=CANDIDATE_POOL
        )
        pool: dict[str, int] = {}
        for term in drug_terms:
            pt = " ".join(term.term.split()).lower()
            if pt and pt not in excluded and pt not in pool:
                pool[pt] = term.count
        pool = {pt: a for pt, a in pool.items() if a >= MIN_CANDIDATE_REPORTS}
        set_aside = {pt: a for pt, a in pool.items() if pt_category(pt) != "reaction"}
        pool = {pt: a for pt, a in pool.items() if pt not in set_aside}
        if set_aside:
            listed = "、".join(
                f"{pt}({CATEGORY_LABELS_ZH[pt_category(pt)]})"
                for pt, _ in sorted(set_aside.items(), key=lambda item: -item[1])[:12]
            )
            self._candidate_notes.append(
                f"自动候选已排除 {len(set_aside)} 个非反应类 PT(产品问题、用药错误、使用情形、"
                f"疗效不佳、结局、疾病进程;表见 data/pt_categories.json): {listed}"
            )
        if not pool:
            return []
        try:
            background_terms = await self._openfda.count_terms(
                FIELD_REACTION_EXACT, background_search, limit=BACKGROUND_TERM_LIMIT
            )
        except NoResults:
            background_terms = []
        event_totals = {
            " ".join(term.term.split()).lower(): term.count for term in background_terms
        }

        async def event_total(pt: str, a: int) -> int:
            known = event_totals.get(pt)
            if known is not None and known >= a:
                return known
            # Too rare for the background top list: ask for it.
            async with self._sem:
                _, search = reaction_searches(drug_search, pt, background_search)
                return await self._count(search)

        totals = await asyncio.gather(*(event_total(pt, a) for pt, a in pool.items()))
        scored: list[tuple[str, Any, Any]] = []
        for (pt, a), total in zip(pool.items(), totals):
            if total < a:
                continue
            table = build_table_from_counts(a, drug_total, total, grand_total)
            scored.append((pt, table, analyze(table, prior=self._gps_prior)))
        scored.sort(key=lambda item: (-item[2].ic.ic025, -item[1].a, item[0]))
        return scored[: self._top_pt_count]

    async def _snapshot_signals(
        self,
        scope: DrugScope,
        normalized_reactions: list[NormalizedReaction],
    ) -> list[SignalRow]:
        """Signal panel from one immutable report-level snapshot."""
        if self._faers_snapshot is None:  # defensive; caller establishes this invariant
            raise RuntimeError("frozen FAERS snapshot is not configured")
        user_pts = [reaction.normalized for reaction in normalized_reactions if reaction.normalized]
        excluded = {pt.casefold() for pt in user_pts}

        async def row(reaction: str, source: str):
            counts = await asyncio.to_thread(
                self._faers_snapshot.contingency, scope, reaction
            )
            table = build_table_from_counts(
                counts.joint,
                counts.drug_total,
                counts.event_total,
                counts.grand_total,
            )
            metrics = analyze(table, prior=self._gps_prior)
            return signal_row_from_analysis(
                reaction, source, table, metrics, evaluate(metrics),
                gps_prior_id=self._gps_prior.fit_id,
            )

        user_rows = list(await asyncio.gather(*(row(pt, "user-specified") for pt in user_pts)))
        user_rows.sort(key=lambda r: -r.a)
        if self._top_pt_count <= 0:
            return user_rows
        top_buckets = await asyncio.to_thread(
            self._faers_snapshot.top_reactions,
            scope,
            limit=CANDIDATE_POOL + len(excluded),
        )
        pool = [
            bucket.term
            for bucket in top_buckets
            if bucket.term.casefold() not in excluded
            and bucket.count >= MIN_CANDIDATE_REPORTS
        ][:CANDIDATE_POOL]
        set_aside = [pt for pt in pool if pt_category(pt) != "reaction"]
        if set_aside:
            self._candidate_notes.append(
                f"自动候选已排除 {len(set_aside)} 个非反应类 PT: "
                + "、".join(
                    f"{pt}({CATEGORY_LABELS_ZH[pt_category(pt)]})" for pt in set_aside[:12]
                )
            )
        candidates = await asyncio.gather(
            *(row(pt, "top-pt") for pt in pool if pt_category(pt) == "reaction")
        )
        candidates = sorted(candidates, key=lambda r: (-r.ic025, -r.a, r.reaction))
        return user_rows + candidates[: self._top_pt_count]

    async def _count(self, search: str | None) -> int:
        try:
            return await self._openfda.count_total(search)
        except NoResults:
            return 0

    # -- evidence layer --------------------------------------------------------

    async def _evidence_layer(
        self, drug_name: str, user_pts: list[str], notes: list[str]
    ) -> EvidenceLayerResult:
        client = self._evidence
        if client is None or not getattr(client, "enabled", False):
            result = EvidenceLayerResult(
                enabled=False,
                status="disabled",
                note="未配置 EVIMED_EVIDENCE_SEARCH_URL/EVIMED_EVIDENCE_SEARCH_KEY,循证证据检索层未启用。",
            )
            notes.append(result.note)
            return result
        query = " ".join([drug_name, *user_pts[:3]]).strip()
        try:
            items = await client.search_guidelines(query, count=5)
        except EvidenceSearchError as exc:
            note = f"循证证据检索失败({exc.message}),已跳过该层。"
            logger.warning("evidence layer failed: %s", exc)
            notes.append(note)
            return EvidenceLayerResult(enabled=True, status="failed", note=note)
        return EvidenceLayerResult(
            enabled=True, items=items, note=f"检索到 {len(items)} 条指南/证据记录。"
        )

    # -- traceability -----------------------------------------------------------

    def _query_urls(
        self,
        drug_search: str,
        drug_name: str,
        user_pts: list[str],
    ) -> dict[str, str]:
        background_search = self._background_search()
        urls: dict[str, str] = {
            "drug_total": event_url(self._base_url, drug_search),
            "grand_total": event_url(self._base_url, background_search),
            "top_pt_counts": (
                f"{self._base_url}/drug/event.json?limit={CANDIDATE_POOL}"
                f"&count={FIELD_REACTION_EXACT}&search=" + quote(drug_search)
            ),
            "label_search": (
                f"{self._base_url}/drug/label.json?limit=2&search="
                + quote(
                    f'(openfda.generic_name:"{drug_name}" OR openfda.brand_name:"{drug_name}")'
                )
            ),
        }
        if self._top_pt_count > 0:
            urls["background_pt_counts"] = (
                f"{self._base_url}/drug/event.json?limit={BACKGROUND_TERM_LIMIT}"
                f"&count={FIELD_REACTION_EXACT}"
                + (f"&search={quote(background_search)}" if background_search else "")
            )
        for pt in user_pts:
            joint_search, event_search = reaction_searches(drug_search, pt, background_search)
            urls[f"signal_joint[{pt}]"] = event_url(self._base_url, joint_search)
            urls[f"signal_event[{pt}]"] = event_url(self._base_url, event_search)
        stratum = self._indication_stratum
        if stratum is not None:
            urls["indication_drug_total"] = event_url(self._base_url, stratum.drug_search)
            urls["indication_grand_total"] = event_url(self._base_url, stratum.background_search)
        return urls

    def _label_query_url(self, drug_name: str) -> dict[str, str]:
        return {
            "label_search": (
                f"{self._base_url}/drug/label.json?limit=2&search="
                + quote(
                    f'(openfda.generic_name:"{drug_name}" OR openfda.brand_name:"{drug_name}")'
                )
            )
        }

    async def _emit(self, stage: str, status: str, **detail: Any) -> None:
        if self._on_stage is None:
            return
        outcome = self._on_stage(stage, status, detail)
        if inspect.isawaitable(outcome):
            await outcome


_FILTER_LABELS = {"role": "药品角色", "route": "给药途径", "date": "目标时间窗"}


def _filter_detail(scope: LiveDrugScope, filter_id: str, clause: str) -> str:
    if filter_id == "role":
        return (
            "/".join(sorted(scope.role_codes or ()))
            + " -> drugcharacterization "
            + "/".join(scope.characterization)
        )
    if filter_id == "route":
        return describe_routes(scope.routes)
    return clause


async def explain_empty_scope(
    count: Callable[[str], Awaitable[int]],
    scope: LiveDrugScope,
    preferred_field: str,
) -> str:
    """Why a scoped live query found no report: which filter emptied it.

    "No reports in FAERS" is only true when the drug name itself matches
    nothing. Otherwise the filters are re-applied one at a time (role, route,
    target window) and the first one that takes the count to zero is named,
    with every step's count, so the caller corrects that filter instead of
    concluding the drug has no reports.
    """
    # The union contains every single field, so when the preferred one finds
    # nothing the union is the widest name search there is.
    fields = dict.fromkeys((preferred_field, DRUG_FIELD_UNION))
    for field in fields:
        if not scope.names(field):
            continue
        base = scope.name_clause(field)
        name_total = await count(base)
        if name_total == 0:
            continue
        steps = [f"药名 {name_total:,}"]
        for filter_id, clause in scope.filters():
            base = f"({base}) AND ({clause})"
            total = await count(base)
            label = f"{_FILTER_LABELS[filter_id]}({_filter_detail(scope, filter_id, clause)})"
            steps.append(f"+{label} {total:,}")
            if total == 0:
                return (
                    f"FAERS 中有 {scope.drug_name} 的报告 {name_total:,} 份,"
                    f"范围过滤逐步叠加后为 0 份,降为 0 的一步是{label}:"
                    f"是过滤条件清空了报告集,不是 FAERS 没有该药的报告。"
                    f"逐步计数: {' -> '.join(steps)}"
                )
        return (
            f"FAERS 中 {scope.drug_name} 的范围检索未得到报告"
            f"(逐步计数: {' -> '.join(steps)})"
        )
    names = "、".join(scope.names(DRUG_FIELD_MEDICINALPRODUCT))
    return f"FAERS 中未检索到 {scope.drug_name} 的任何报告(检索药名: {names})"


def _focus_reactions(signals: list[SignalRow], user_pts: list[str]) -> list[str]:
    """ADRs the Pro model must cover: user-specified + strongest clinical signals."""
    focus = list(user_pts)
    # A product issue, a medication error, "death" or the disease's own course
    # is not a reaction to interpret; only a user's explicit request keeps one.
    ranked = sorted(
        (r for r in signals if r.clinical_signal and r.reaction not in focus),
        key=lambda r: (-r.ic025, -r.ror),
    )
    focus.extend(r.reaction for r in ranked[:5])
    return focus


def _deduplicate_reactions(
    reactions: list[NormalizedReaction],
) -> tuple[list[NormalizedReaction], dict[str, list[str]]]:
    """Collapse aliases that resolve to the same normalized MedDRA PT."""
    unique: list[NormalizedReaction] = []
    by_key: dict[str, NormalizedReaction] = {}
    duplicate_groups: dict[str, list[str]] = {}
    for reaction in reactions:
        key = " ".join((reaction.normalized or "").split()).casefold()
        existing = by_key.get(key)
        if existing is None:
            by_key[key] = reaction
            unique.append(reaction)
            continue
        normalized = existing.normalized or key
        group = duplicate_groups.setdefault(normalized, [existing.query])
        group.append(reaction.query)
    return unique, duplicate_groups


def _iso_date(value: date | str | None) -> str | None:
    if value is None:
        return None
    if isinstance(value, date):
        return value.isoformat()
    compact = value.replace("-", "")
    if len(compact) == 8 and compact.isdigit():
        return f"{compact[:4]}-{compact[4:6]}-{compact[6:]}"
    return value
