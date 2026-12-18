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
from itertools import combinations
from typing import Any
from urllib.parse import quote

from safety_agent.analysis.interpret import interpret_results
from safety_agent.analysis.live_counts import (
    LiveUniverse,
    build_live_universe,
    gather_all,
    stratum_row,
    stratum_scope_problems,
)
from safety_agent.analysis.models import (
    AnalysisResult,
    CountBucket,
    EventOverlap,
    IndicationStratumEstimate,
    NormalizedReaction,
    SignalRow,
    UnresolvedReaction,
)
from safety_agent.analysis.overview import OverviewBuilder
from safety_agent.analysis.scope import (
    ALL_FAERS_ROLES,
    build_scope_audit,
    frozen_faers_capabilities,
    openfda_live_capabilities,
)
from safety_agent.analysis.top_pt_filter import REACTION, is_non_adr, pt_category
from safety_agent.analysis.year_filter_check import collapsed_years
from safety_agent.core.exceptions import (
    EvidenceSearchError,
    LLMError,
    NoDataError,
    NoResults,
    NormalizationError,
    OpenFDAError,
    SafetyAgentError,
)
from safety_agent.core.logging import get_logger
from safety_agent.evidence.label_check import check_label_coverage
from safety_agent.evidence.models import EvidenceLayerResult
from safety_agent.faers import DrugScope, FrozenFAERSSnapshot
from safety_agent.normalize.adr import normalize_adr_async
from safety_agent.normalize.drugs import normalize_drug
from safety_agent.normalize.routes import describe_routes
from safety_agent.openfda.queries import (
    DRUG_FIELD_MEDICINALPRODUCT,
    DRUG_FIELD_OPENFDA_GENERIC,
    DRUG_FIELD_UNION,
    LIVE_DRUG_FIELDS,
    FIELD_DRUG_GENERIC,
    FIELD_REACTION_EXACT,
    LiveDrugScope,
    characterization_roles,
    date_range_clause,
    indication_clause,
    openfda_search_name,
    reaction_any_clause,
    reaction_clause,
    role_filter_codes,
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

#: How many of the drug's most frequent PTs are looked at to fill the automatic
#: panel after the non-ADR terms are skipped (openFDA's count page is 100).
_TOP_PT_CANDIDATES = 100


#: Longest indication text accepted (a MedDRA PT is far shorter).
MAX_INDICATION_LENGTH = 200

#: Upper bound on the optional same-indication stratum, so a slow stratum
#: ends as a failed stratum instead of taking the main analysis with it.
_STRATUM_TIMEOUT_SECONDS = 90.0

#: What the stratum's restriction means, for the reader and the result.
_STRATUM_BASIS = (
    "report-level: some drug entry in the report lists the indication "
    "(patient.drug.drugindication phrase match, case-insensitive); the drug set, "
    "the background and N are all restricted to it"
)

#: How the pooled row names its member PTs (``_pooled_label``).
_POOLED_SEPARATOR = " OR "


def _row_category(reaction: str, source: str) -> str:
    """A PT's category; a pooled endpoint is a reaction when any member is one."""
    if source != "user-pooled":
        return pt_category(reaction)
    categories = [pt_category(member) for member in reaction.split(_POOLED_SEPARATOR)]
    return REACTION if REACTION in categories else categories[0]


def _row_order(row: SignalRow) -> tuple[int, float]:
    """Requested terms first (pooled endpoint after its parts), then top PTs, by case count."""
    rank = {"user-specified": 0, "user-pooled": 1, "top-pt": 2}[row.source]
    return (rank, -row.a)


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
        faers_snapshot: FrozenFAERSSnapshot | None = None,
        drug_aliases: tuple[str, ...] = (),
        suspect_roles: frozenset[str] = frozenset({"PS"}),
        drug_routes: tuple[str, ...] = (),
        study_date_from: date | str | None = None,
        study_date_to: date | str | None = None,
        background_date_from: date | str | None = None,
        background_date_to: date | str | None = None,
        gps_prior: MGPSPrior = DEFAULT_MGPS_PRIOR,
        indication: str | None = None,
    ) -> None:
        self._indication = _clean_indication(indication)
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
        # Pharmacovigilance query conventions (READUS-PV aligned): the live
        # exposure set is the union of the drug-name fields + suspect-only approximation.
        # drugcharacterization:1 covers PS+SS — see queries.py notes.
        self._drug_field = drug_field
        self._ps_only = ps_only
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
        # Automatic-panel terms skipped as not adverse reactions (closed list).
        self._top_pt_excluded: list[str] = []
        self._event_overlaps: list[EventOverlap] = []
        self._matched_products: list[CountBucket] = []
        self._drug_coverage: dict | None = None
        # The same-indication stratum as a whole (None: not requested).
        self._indication_stratum: dict | None = None
        self._stratum_notes: list[str] = []
        self._deadline = float("inf")  # set per run; bounds the optional stratum

    async def run(
        self,
        drug: str,
        reactions: list[str] | None = None,
        *,
        language: str = "zh",
    ) -> AnalysisResult:
        try:
            return await asyncio.wait_for(
                self._run(drug, reactions or [], language=language),
                timeout=self._timeout,
            )
        except asyncio.TimeoutError as error:
            # asyncio's timeout carries no text, and before Python 3.11 it is not the builtin TimeoutError: the
            # job's failure reached the caller as an empty message. The bound is named here, once.
            raise TimeoutError(
                f"drug-safety analysis did not finish within its {self._timeout:g}-second limit"
            ) from error

    # -- stages -------------------------------------------------------------

    async def _run(
        self, drug: str, reaction_queries: list[str], *, language: str
    ) -> AnalysisResult:
        notes: list[str] = []
        self._drug_coverage = None
        self._indication_stratum = None
        self._stratum_notes = []
        self._deadline = asyncio.get_running_loop().time() + self._timeout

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
        if drug_norm.mapped_from:
            notes.append(
                f"药名「{drug_norm.mapped_from}」经 FDA 说明书确认为单一成分产品名,"
                f"按其成分 {drug_norm.normalized} 检索。"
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

        # 2) case overview (also proves data availability). The default live
        # exposure set is the union of every drug-name field (LiveDrugScope),
        # so no field has to come back empty before another is tried.
        await self._emit("overview", "started")
        snapshot_scope: DrugScope | None = None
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
            drug_search = LiveDrugScope(drug_name=drug_norm.normalized).name_clause(self._drug_field)
            if self._drug_routes:
                notes.append(
                    "信号统计使用冻结 FAERS 逐报告快照;药名、ROLE_COD 与给药途径在同一药品对象上精确匹配。"
                )
            else:
                notes.append(
                    "信号统计使用冻结 FAERS 逐报告快照;药名与 ROLE_COD 在同一药品对象上精确匹配。"
                )
            if self._indication:
                self._set_stratum(
                    "not_computed_frozen_tier",
                    "the frozen snapshot tier does not restrict by indication",
                    note=(
                        f"同适应证对照「{self._indication}」只在 live openFDA 档计算;"
                        "冻结快照档未按适应证限定,本次未计算,主分析不受影响。"
                    ),
                )
        else:
            live_scope = self._live_scope(drug_norm.normalized)
            if live_scope.unsearchable_aliases:
                notes.append(
                    "以下药名别名不是拉丁字符,openFDA 无法检索,未纳入药名检索(仅作记录): "
                    + "、".join(live_scope.unsearchable_aliases)
                )
            if self._drug_aliases and self._drug_field in (DRUG_FIELD_OPENFDA_GENERIC, DRUG_FIELD_UNION):
                searched = [a for a in self._drug_aliases if a not in live_scope.unsearchable_aliases]
                if searched:
                    notes.append(
                        "药名别名按 medicinalproduct 原始药名字段并入检索(标准化通用名字段不含品牌名/代号): "
                        + "、".join(searched)
                    )
            drug_field_used = self._drug_field
            drug_search = live_scope.search(drug_field_used)
            builder = OverviewBuilder(self._openfda)
            overview = None
            try:
                overview = await builder.build(
                    drug_search,
                    drug_norm.normalized,
                    drug_aliases=await self._target_names(
                        drug_norm.normalized, drug_norm.mapped_from
                    ),
                    unfiltered_search=self._unfiltered_search(live_scope, drug_field_used),
                )
            except NoResults:
                overview = None
            if self._live_characterization():
                notes.append(
                    "openFDA live 聚合仅表示报告同时含目标药和 suspect 药,无法保证二者属于同一 drug 对象;"
                    "该口径为报告级近似,不是 PS-only。"
                )
            elif not self._ps_only and self._suspect_roles < ALL_FAERS_ROLES:
                notes.append(
                    "当前 live 数据源未启用药品角色过滤,请求的角色限定("
                    + "、".join(sorted(self._suspect_roles))
                    + ")未生效。"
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
            notes.extend(_year_filter_notes(overview))
            # Both only read counts and add a note each; read together, noted in order.
            product_notes: list[str] = []
            coverage_notes: list[str] = []
            await gather_all(
                self._describe_matched_products(drug_search, product_notes),
                self._record_coverage(live_scope, coverage_notes)
                if drug_field_used == DRUG_FIELD_UNION
                else asyncio.sleep(0),
            )
            notes.extend(product_notes)
            notes.extend(coverage_notes)
        if overview is None or overview.total_reports == 0:
            raise NoDataError(f"FAERS 中未检索到 {drug_norm.normalized} 的任何报告")
        await self._emit("overview", "finished", total=overview.total_reports)

        # 3) signals for user-specified + top PTs, while the label cross-check (LLM flash)
        # and the EviMed guideline search run: they need only the drug and the requested
        # PTs, which are known, and the data check above has passed, so no call is spent
        # on a drug with no reports. 4) joins them before the interpretation.
        user_pts = [r.normalized for r in normalized_reactions if r.normalized]
        await self._emit("signals", "started")
        await self._emit("evidence", "started")
        cross_check = asyncio.ensure_future(self._cross_check(drug_norm.normalized, user_pts))
        try:
            if snapshot_scope is not None:
                signals = await self._snapshot_signals(snapshot_scope, normalized_reactions)
            else:
                signals = await self._signals(
                    live_scope, drug_field_used, drug_search, overview.total_reports,
                    normalized_reactions,
                )
            await self._emit("signals", "finished", rows=len(signals))
            label_report, evidence_result, check_notes = await cross_check
        except BaseException:
            cross_check.cancel()
            await asyncio.gather(cross_check, return_exceptions=True)
            raise
        notes.extend(check_notes)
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
                    scope=self._interpretation_scope(
                        snapshot_scope, drug_field_used, snapshot_scope is not None
                    ),
                    notes=list(notes),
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
        notes.extend(self._stratum_notes)
        if self._top_pt_excluded:
            notes.append(
                "自动筛查的 top PT 已跳过非不良反应术语(产品使用/用药错误/疗效/适应证/结局,封闭名单): "
                + "、".join(sorted(set(self._top_pt_excluded)))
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
        study_from_iso = (
            snapshot_scope.date_from.isoformat()
            if snapshot_scope is not None and snapshot_scope.date_from
            else _iso_date(self._study_date_from)
        )
        study_to_iso = (
            snapshot_scope.date_to.isoformat()
            if snapshot_scope is not None and snapshot_scope.date_to
            else _iso_date(self._study_date_to)
        )
        bg_from_iso = (
            snapshot_scope.background_date_from.isoformat()
            if snapshot_scope is not None and snapshot_scope.background_date_from
            else _iso_date(self._background_date_from or self._study_date_from)
        )
        bg_to_iso = (
            snapshot_scope.background_date_to.isoformat()
            if snapshot_scope is not None and snapshot_scope.background_date_to
            else _iso_date(self._background_date_to or self._study_date_to)
        )
        source_caps = (
            frozen_faers_capabilities(
                supports_route_filter=getattr(self._faers_snapshot, "schema_version", "2") != "1"
            )
            if snapshot_scope is not None
            else openfda_live_capabilities(supports_role_filter=self._ps_only)
        )
        scope_audit = build_scope_audit(
            source_caps,
            drug_query=drug,
            drug_normalized=drug_norm.normalized,
            requested_aliases=self._drug_aliases,
            requested_roles=self._suspect_roles,
            requested_routes=self._drug_routes,
            study_date_from=study_from_iso,
            study_date_to=study_to_iso,
            background_date_from=bg_from_iso,
            background_date_to=bg_to_iso,
            indication=self._indication,
            drug_field_used=drug_field_used,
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
            route_binding=scope_audit["applied"]["routeBinding"],
            scope_audit=scope_audit,
            study_date_from=study_from_iso,
            study_date_to=study_to_iso,
            background_date_from=bg_from_iso,
            background_date_to=bg_to_iso,
            snapshot_id=provenance.snapshot_id if provenance else None,
            snapshot_source=provenance.source if provenance else None,
            snapshot_sha256=provenance.sha256 if provenance else None,
            snapshot_extracted_at=provenance.extracted_at if provenance else None,
            snapshot_deduplication=provenance.deduplication if provenance else None,
            snapshot_reports_received=getattr(self._faers_snapshot, "reports_received", None),
            snapshot_duplicates_removed=getattr(self._faers_snapshot, "duplicates_removed", None),
            event_overlaps=list(self._event_overlaps),
            matched_product_names=list(self._matched_products),
            drug_coverage=self._drug_coverage,
            top_pt_excluded=sorted(set(self._top_pt_excluded)),
            openfda_last_updated=releases,
            gps_prior_fitted=self._gps_prior.fitted,
            gps_prior_id=self._gps_prior.fit_id,
            indication=self._indication,
            indication_stratum=self._indication_stratum,
        )

    def _interpretation_scope(self, snapshot_scope, drug_field_used: str, frozen: bool) -> dict:
        """The facts that decide how a ratio may be read, for the narrative model."""
        provenance = self._faers_snapshot.provenance if self._faers_snapshot else None
        source_caps = (
            frozen_faers_capabilities(
                supports_route_filter=getattr(self._faers_snapshot, "schema_version", "2") != "1"
            )
            if frozen
            else openfda_live_capabilities(supports_role_filter=self._ps_only)
        )
        audit = build_scope_audit(
            source_caps,
            drug_query="",
            drug_normalized="",
            requested_aliases=self._drug_aliases,
            requested_roles=self._suspect_roles,
            requested_routes=self._drug_routes,
            study_date_from=_iso_date(self._study_date_from),
            study_date_to=_iso_date(self._study_date_to),
            background_date_from=_iso_date(self._background_date_from or self._study_date_from),
            background_date_to=_iso_date(self._background_date_to or self._study_date_to),
            indication=self._indication,
            drug_field_used=drug_field_used,
        )
        return {
            "data_source": "frozen_faers" if frozen else "openfda_live",
            "suspect_binding": (
                "same_drug_object" if frozen
                else "report_contains_suspect_approximation" if self._live_characterization()
                else "target_name_only"
            ),
            "suspect_roles": sorted(self._suspect_roles) if frozen else self._live_roles(),
            "route_binding": audit["applied"]["routeBinding"],
            "scope_unsupported": audit["unsupported"],
            "study_window": [_iso_date(self._study_date_from), _iso_date(self._study_date_to)],
            "background_window": [_iso_date(self._background_date_from), _iso_date(self._background_date_to)],
            "drug_field_used": drug_field_used,
            "drug_coverage": self._drug_coverage,
            "snapshot_id": provenance.snapshot_id if provenance else None,
            "openfda_last_updated": sorted(getattr(self._openfda, "releases_used", None) or ()),
            "pooled_endpoint_rows": "a report-level row over all requested PTs (user-pooled) is not the sum of the PT rows",
            **(
                {"indication_stratum": {
                    key: value
                    for key, value in self._indication_stratum.items()
                    if key not in ("drug_search", "background_search")
                }}
                if self._indication_stratum is not None
                else {}
            ),
        }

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

    def _signal_row(self, reaction: str, source: str, table, metrics, decision) -> SignalRow:
        return SignalRow(
            reaction=reaction,
            source=source,  # type: ignore[arg-type]
            a=table.a,
            b=table.b,
            c=table.c,
            d=table.d,
            n=table.n,
            haldane_anscombe_applied=metrics.haldane_anscombe_applied,
            ror=metrics.ror.value,
            ror_ci95_lower=metrics.ror.ci95_lower,
            ror_ci95_upper=metrics.ror.ci95_upper,
            prr=metrics.prr.value,
            prr_ci95_lower=metrics.prr.ci95_lower,
            prr_ci95_upper=metrics.prr.ci95_upper,
            chi2=metrics.chi2.value,
            chi2_yates=metrics.chi2_yates.value,
            ic=metrics.ic.value,
            ic025=metrics.ic.ic025,
            ebgm=metrics.ebgm.value,
            eb05=metrics.ebgm.eb05,
            is_signal=decision.is_signal,
            expected_count=metrics.ebgm.expected,
            gps_prior_id=self._gps_prior.fit_id,
            pt_category=_row_category(reaction, source),
        )

    def _row_for_table(self, reaction: str, source: str, table) -> SignalRow:
        metrics = analyze(table, prior=self._gps_prior)
        return self._signal_row(reaction, source, table, metrics, evaluate(metrics))

    @staticmethod
    def _pooled_label(user_pts: list[str]) -> str:
        return _POOLED_SEPARATOR.join(user_pts)

    async def _signals(
        self,
        live_scope: LiveDrugScope,
        drug_field: str,
        drug_search: str,
        drug_total: int,
        normalized_reactions: list[NormalizedReaction],
    ) -> list[SignalRow]:
        """Live signal rows: all four cells over one report set (W2-6, D1-1)."""
        background_search = self._background_search()
        background_drug_search = None
        if (self._background_date_from, self._background_date_to) != (
            self._study_date_from, self._study_date_to
        ):
            background_drug_search = live_scope.with_window(
                self._background_date_from, self._background_date_to
            ).search(drug_field)
        user_pts = [r.normalized for r in normalized_reactions if r.normalized]
        # The run-wide cells and the top-PT candidates are independent reads.
        universe, top_pts = await gather_all(
            build_live_universe(
                self._count,
                drug_search=drug_search,
                drug_total=drug_total,
                background_search=background_search,
                background_drug_search=background_drug_search,
            ),
            self._top_pts(drug_search, user_pts),
        )
        targets: list[tuple[str, str, str]] = [
            (pt, "user-specified", reaction_clause(pt, exact=True)) for pt in user_pts
        ]
        if len(user_pts) > 1:
            # One report-level endpoint over all requested PTs: a broad question
            # ("cardiac safety") is not answered by a single PT (W2-4a, D1-4).
            targets.append(
                (self._pooled_label(user_pts), "user-pooled", reaction_any_clause(user_pts, exact=True))
            )
        # .exact, matching how the Top-PT candidates are counted. Without it the
        # term is tokenised: "Pain" also matched "Back pain", "Chest pain" and
        # the rest, so the a that scored a PT was not the a that selected it
        # (live openFDA, 2026-09-10: 2,213,074 vs 607,158).
        targets += [(pt, "top-pt", reaction_clause(pt, exact=True)) for pt in top_pts]

        async def one(reaction: str, source: str, clause: str):
            async with self._sem:
                table, event_background = await universe.table(self._count, clause)
            if table is None:
                # The term matched no report in the background at all: it is not
                # a MedDRA PT as spelled. A row here would be zero-cell-corrected
                # into ROR = d/b, which reads as an enormous signal.
                self._unmatched_reactions.append(reaction)
                logger.warning(
                    "reaction %r matched no FAERS report; no signal row produced", reaction
                )
                return None
            return self._row_for_table(reaction, source, table), clause, table

        produced = await asyncio.gather(*(one(*target) for target in targets))
        computed = [item for item in produced if item is not None]
        rows = [row for row, _, _ in computed]
        if self._indication:
            await self._attach_indication_stratum(universe, computed)
        await self._count_event_overlaps(drug_search, user_pts)
        # user-specified first, then top PTs; both ranked by case count
        return sorted(rows, key=_row_order)

    # -- same-indication stratum ---------------------------------------------

    def _set_stratum(self, status: str, reason: str, *, note: str | None, **detail: Any) -> None:
        """Record the stratum; ``note`` (a degradation note) only when it is not computed."""
        self._indication_stratum = {
            "indication": self._indication,
            "status": status,
            "reason": reason,
            "basis": _STRATUM_BASIS,
            **detail,
        }
        if note:
            self._stratum_notes.append(note)

    async def _attach_indication_stratum(
        self, universe: LiveUniverse, computed: list[tuple[SignalRow, str, Any]]
    ) -> None:
        """Each row's 2x2 over ``U ∩ I``; any failure leaves the main rows as they are."""
        indication = self._indication
        searchable = openfda_search_name(indication or "")
        if searchable is None:
            self._set_stratum(
                "not_searchable",
                "the indication has no Latin-script form; FAERS indications are English MedDRA terms",
                note=(
                    f"同适应证对照:适应证「{indication}」不是拉丁字符,无法在 FAERS 中检索"
                    "(FAERS 适应证为英文 MedDRA 术语),未计算;主分析不受影响。"
                ),
            )
            return
        clause = indication_clause(searchable)
        budget = min(
            _STRATUM_TIMEOUT_SECONDS,
            max(0.0, (self._deadline - asyncio.get_running_loop().time()) / 2),
        )
        try:
            await asyncio.wait_for(
                self._compute_stratum(universe, computed, clause), timeout=budget
            )
        except (asyncio.TimeoutError, SafetyAgentError) as error:
            reason = (
                f"timed out after {budget:g} s"
                if isinstance(error, asyncio.TimeoutError)
                else getattr(error, "message", None) or str(error)
            )
            for row, _, _ in computed:
                row.indication_stratum = None
            self._set_stratum(
                "failed",
                reason,
                clause=clause,
                note=f"同适应证对照「{indication}」计算失败({reason}),未给出分层结果;主分析不受影响。",
            )

    async def _compute_stratum(
        self, universe: LiveUniverse, computed: list[tuple[SignalRow, str, Any]], clause: str
    ) -> None:
        indication = self._indication
        stratum = await universe.within(self._count, clause)
        margins = {
            "clause": clause,
            "drug_search": stratum.drug_search,
            "background_search": stratum.background_search,
            "drug_total": stratum.drug_total,
            "grand_total": stratum.grand_total,
            "background_drug_total": stratum.background_drug_total,
            "n": stratum.n,
        }
        problems = stratum_scope_problems(universe, stratum)
        if problems:
            self._set_stratum(
                "inconsistent", "; ".join(problems), **margins,
                note=(
                    f"同适应证对照「{indication}」的计数不能构成主分析报告集的子集("
                    + "; ".join(problems) + "),已舍弃;主分析不受影响。"
                ),
            )
            return
        if stratum.drug_total == 0:
            self._set_stratum(
                "empty", "no exposed report lists the indication", **margins,
                note=(
                    f"同适应证对照:研究范围内没有同时含目标药与适应证「{indication}」的报告,"
                    "分层不可估计;主分析不受影响。"
                ),
            )
            return
        if stratum.n == stratum.drug_total:
            self._set_stratum(
                "no_comparators", "every report in the stratum carries the target drug", **margins,
                note=(
                    f"同适应证对照:适应证「{indication}」的报告全部含目标药,没有对照报告,"
                    "分层不可估计;主分析不受影响。"
                ),
            )
            return

        async def one(row: SignalRow, reaction_clause_: str, main_table) -> None:
            try:
                async with self._sem:
                    outcome = await stratum_row(self._count, stratum, reaction_clause_, main_table)
            except SafetyAgentError as error:  # this row's counts only; the others stand
                row.indication_stratum = IndicationStratumEstimate(
                    status="failed", reason=getattr(error, "message", None) or str(error)
                )
                return
            if outcome.status != "ok" or outcome.table is None:
                row.indication_stratum = IndicationStratumEstimate(
                    status=outcome.status, reason=outcome.reason
                )
                return
            table = outcome.table
            metrics = analyze(table, prior=self._gps_prior)
            row.indication_stratum = IndicationStratumEstimate(
                status="ok",
                a=table.a, b=table.b, c=table.c, d=table.d, n=table.n,
                haldane_anscombe_applied=metrics.haldane_anscombe_applied,
                ror=metrics.ror.value,
                ror_ci95_lower=metrics.ror.ci95_lower,
                ror_ci95_upper=metrics.ror.ci95_upper,
                prr=metrics.prr.value,
                ic025=metrics.ic.ic025,
                is_signal=evaluate(metrics).is_signal,
            )

        await asyncio.gather(*(one(row, rc, table) for row, rc, table in computed))
        statuses: dict[str, int] = {}
        for row, _, _ in computed:
            if row.indication_stratum is not None:
                key = row.indication_stratum.status
                statuses[key] = statuses.get(key, 0) + 1
        dropped = sum(count for key, count in statuses.items() if key != "ok")
        # A computed stratum is described in the report's section 4.3; only rows
        # without an estimate are a degradation worth a note.
        self._set_stratum(
            "computed", "", **margins, rows=statuses,
            note=(
                f"同适应证对照「{indication}」中 {dropped} 行分层不可估计或计数不一致,原因见 4.3。"
                if dropped
                else None
            ),
        )

    async def _count_event_overlaps(self, drug_search: str, user_pts: list[str]) -> None:
        """Reports carrying each pair of requested events together (live)."""
        for first, second in combinations(user_pts, 2):
            joint = await self._count(
                f"({drug_search}) AND ({reaction_clause(first, exact=True)})"
                f" AND ({reaction_clause(second, exact=True)})"
            )
            self._event_overlaps.append(EventOverlap(reactions=[first, second], reports=joint))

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
        top_buckets = await asyncio.to_thread(
            self._faers_snapshot.top_reactions, scope, limit=_TOP_PT_CANDIDATES
        )
        top_pts = self._pick_top_pts([bucket.term for bucket in top_buckets], excluded)
        targets: list[tuple[str, str, "str | list[str]"]] = [
            (pt, "user-specified", pt) for pt in user_pts
        ]
        if len(user_pts) > 1:
            targets.append((self._pooled_label(user_pts), "user-pooled", list(user_pts)))
        targets += [(pt, "top-pt", pt) for pt in top_pts]

        async def one(reaction: str, source: str, terms: "str | list[str]") -> SignalRow:
            counts = await asyncio.to_thread(self._faers_snapshot.contingency, scope, terms)
            table = build_table_from_counts(
                counts.joint,
                counts.drug_total,
                counts.event_total,
                counts.grand_total,
            )
            return self._row_for_table(reaction, source, table)

        rows = await asyncio.gather(*(one(*target) for target in targets))
        for first, second in combinations(user_pts, 2):
            joint = await asyncio.to_thread(
                self._faers_snapshot.co_reporting, scope, [first, second]
            )
            self._event_overlaps.append(EventOverlap(reactions=[first, second], reports=joint))
        return sorted(rows, key=_row_order)

    def _pick_top_pts(self, candidates: list[str], excluded: set[str]) -> list[str]:
        """The automatic panel: most frequent PTs that are adverse reactions.

        Product-use, medication-error, efficacy and indication terms are
        skipped (closed list, ``top_pt_filter``) and named in the report.
        """
        picked: list[str] = []
        taken = set(excluded)
        for term in candidates:
            key = " ".join(term.split()).casefold()
            if not key or key in taken:
                continue
            taken.add(key)
            if is_non_adr(key):
                self._top_pt_excluded.append(key)
                continue
            picked.append(key)
            if len(picked) >= self._top_pt_count:
                break
        return picked

    async def _top_pts(self, drug_search: str, exclude: list[str]) -> list[str]:
        terms = await self._openfda.count_terms(
            FIELD_REACTION_EXACT, drug_search, limit=_TOP_PT_CANDIDATES
        )
        return self._pick_top_pts([term.term for term in terms], {pt.lower() for pt in exclude})

    def _unfiltered_search(self, live_scope: LiveDrugScope, drug_field: str) -> str | None:
        """The drug predicate without role and route, when either filter is on."""
        if not (live_scope.characterization or live_scope.routes):
            return None
        return live_scope.search(drug_field, skip=("role", "route"))

    async def _describe_matched_products(self, drug_search: str, notes: list[str]) -> None:
        """Which standardized generic names the drug predicate matched.

        A combination product ("A AND B") counts as exposure to A; naming the
        matched products lets the reader see that instead of assuming it away.
        """
        try:
            terms = await self._openfda.count_terms(
                FIELD_DRUG_GENERIC + ".exact", drug_search, limit=10
            )
        except NoResults:
            terms = []
        except SafetyAgentError as error:
            notes.append(f"未能列出药名检索匹配到的通用名(复方制剂不可见):{error}")
            return
        self._matched_products = [CountBucket(term=t.term, count=t.count) for t in terms]
        if any(" AND " in t.term.upper() or "," in t.term for t in terms):
            notes.append("药名检索同时匹配了复方制剂,其报告计入该药的暴露;匹配的通用名见 3.7。")

    async def _cross_check(
        self, drug_name: str, user_pts: list[str]
    ) -> tuple[Any, EvidenceLayerResult, list[str]]:
        """Label coverage and guideline evidence, side by side; their notes in the old order."""
        label_notes: list[str] = []
        evidence_notes: list[str] = []

        async def label():
            if self._llm is not None and user_pts:
                report = await check_label_coverage(self._openfda, self._llm, drug_name, user_pts)
                if report.status != "ok":
                    label_notes.append(f"说明书对照:{report.note or report.status}")
                return report
            if self._llm is None:
                label_notes.append("说明书对照:LLM 未配置,未执行。")
            return None

        label_report, evidence_result = await gather_all(
            label(), self._evidence_layer(drug_name, user_pts, evidence_notes)
        )
        return label_report, evidence_result, [*label_notes, *evidence_notes]

    async def _record_coverage(self, live_scope: LiveDrugScope, notes: list[str]) -> None:
        """Reports each drug-name field caught alone, and their union (the exposure set)."""
        searches = live_scope.coverage_searches()
        try:
            names = [field for field in LIVE_DRUG_FIELDS if field in searches]
            counted = await gather_all(
                *(self._count(searches[field]) for field in names),
                self._count(searches[DRUG_FIELD_UNION]),
            )
            fields = dict(zip(names, counted[:-1]))
            union = counted[-1]
        except OpenFDAError as exc:
            # The coverage figures describe the exposure set; the analysis stands without them.
            logger.warning("drug-name field coverage unavailable: %s", exc)
            notes.append(f"未能统计各药名字段对暴露集的覆盖({exc}),不影响信号计算。")
            return
        self._drug_coverage = {"fields": fields, "union": union}
        generic = fields.get(DRUG_FIELD_OPENFDA_GENERIC, 0)
        if union and generic / union < 0.9:
            notes.append(
                f"openfda.generic_name 单独只覆盖该药暴露集的 {generic / union:.1%}"
                f"({generic:,} / {union:,} 份);暴露集取 generic_name、activesubstancename"
                " 与 medicinalproduct 三个药名字段的并集。"
            )

    async def _target_names(self, drug_name: str, mapped_from: str | None) -> tuple[str, ...]:
        """Aliases, the product name the user typed, and the label's brand names.

        The overview's co-medication list drops the target's own products; a
        brand the user never typed (NUBEQA for darolutamide) was ranked first
        among the "other" products until the label's brand names were added
        (M3, 2026-12-10 review). Only single-ingredient labels of the drug
        count: a combination product's other ingredient is a genuine
        co-medication.
        """
        names = [*self._drug_aliases, *([mapped_from] if mapped_from else [])]
        search_labels = getattr(self._openfda, "search_labels", None)
        if search_labels is not None:
            try:
                labels = await search_labels(drug=drug_name, limit=5)
            except Exception as exc:  # label names are an enrichment, never a failure
                logger.warning("label brand names unavailable for %r: %s", drug_name, exc)
                labels = []
            needle = " ".join(drug_name.casefold().split())
            for label in labels:
                generics = [" ".join(g.casefold().split()) for g in label.generic_names]
                # "darolutamide" or a salt form of it ("atorvastatin calcium").
                if len(generics) == 1 and (
                    generics[0] == needle or generics[0].startswith(needle + " ")
                ):
                    names.extend(label.brand_names)
        return tuple(dict.fromkeys(name for name in names if name and name.strip()))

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
        def event_url(search: str | None) -> str:
            base = f"{self._base_url}/drug/event.json?limit=1"
            return base if not search else base + "&search=" + quote(search)

        urls: dict[str, str] = {
            "drug_total": event_url(drug_search),
            "grand_total": event_url(self._background_search()),
            "top_pt_counts": (
                f"{self._base_url}/drug/event.json?limit=100"
                f"&count={FIELD_REACTION_EXACT}&search=" + quote(drug_search)
            ),
            "label_search": (
                f"{self._base_url}/drug/label.json?limit=2&search="
                + quote(
                    f'(openfda.generic_name:"{drug_name}" OR openfda.brand_name:"{drug_name}")'
                )
            ),
        }
        for pt in user_pts:
            urls[f"signal_joint[{pt}]"] = event_url(
                f"({drug_search}) AND ({reaction_clause(pt, exact=True)})"
            )
            event_search = reaction_clause(pt, exact=True)
            background_search = self._background_search()
            if background_search:
                event_search = f"({event_search}) AND ({background_search})"
            urls[f"signal_event[{pt}]"] = event_url(event_search)
        stratum = self._indication_stratum
        if stratum is not None and stratum.get("drug_search"):
            urls["indication_drug_total"] = event_url(stratum["drug_search"])
            urls["indication_grand_total"] = event_url(stratum["background_search"])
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
    # The union holds every single field, so after the preferred field it is
    # the widest name search there is.
    fields = dict.fromkeys(
        (preferred_field, DRUG_FIELD_UNION, DRUG_FIELD_OPENFDA_GENERIC, DRUG_FIELD_MEDICINALPRODUCT)
    )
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
    names = "、".join(scope.names(DRUG_FIELD_UNION))
    return f"FAERS 中未检索到 {scope.drug_name} 的任何报告(检索药名: {names})"


def _clean_indication(indication: str | None) -> str | None:
    """The requested indication with whitespace collapsed; None when blank."""
    if indication is None:
        return None
    if not isinstance(indication, str):
        raise ValueError("indication must be a string")
    cleaned = " ".join(indication.split())
    if len(cleaned) > MAX_INDICATION_LENGTH:
        raise ValueError(f"indication must be at most {MAX_INDICATION_LENGTH} characters")
    return cleaned or None


def _focus_reactions(signals: list[SignalRow], user_pts: list[str]) -> list[str]:
    """ADRs the Pro model must cover: user-specified + strongest clinical signals.

    A product issue, a medication error, "death" or the disease's own course is
    not a reaction to interpret; only a person's explicit request keeps one.
    """
    focus = list(user_pts)
    focus.extend(r.reaction for r in signals if r.source == "user-pooled" and r.reaction not in focus)
    ranked = sorted(
        (r for r in signals if r.clinical_signal and r.reaction not in focus and r.source == "top-pt"),
        key=lambda r: -r.ror,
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


def _year_filter_notes(overview) -> list[str]:
    """One note per run naming the years the role/route filters nearly empty."""
    flagged = collapsed_years(overview.yearly, overview.yearly_unfiltered)
    if not flagged:
        return []
    detail = "; ".join(
        f"{item['year']} 年 {item['filtered']:,}/{item['unfiltered']:,}"
        f"({item['retained_share']:.0%},其余年份中位 {item['typical_share']:.0%})"
        for item in flagged
    )
    return [
        "角色/给药途径过滤使下列年份的报告数远低于未过滤计数(保留比例低于其他年份中位数的一半),"
        "这些年份的计数可能因过滤字段缺失而偏低,据此计算的比值不宜当作完整数据: " + detail
    ]


def _iso_date(value: date | str | None) -> str | None:
    if value is None:
        return None
    if isinstance(value, date):
        return value.isoformat()
    compact = value.replace("-", "")
    if len(compact) == 8 and compact.isdigit():
        return f"{compact[:4]}-{compact[4:6]}-{compact[6:]}"
    return value
