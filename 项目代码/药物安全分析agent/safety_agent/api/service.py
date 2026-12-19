"""Shared service context: long-lived clients + job execution helpers.

One ServiceContext lives on ``app.state`` for the process lifetime; the
openFDA client (with its cache) and the LLM client are created once and
reused across jobs, then closed on shutdown.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from urllib.parse import quote

from safety_agent.analysis.live_counts import build_live_universe, gather_all
from safety_agent.analysis.models import AnalysisResult
from safety_agent.analysis.pipeline import AnalysisPipeline, explain_empty_scope
from safety_agent.analysis.runner import write_artifacts
from safety_agent.analysis.scope import (
    build_scope_audit,
    frozen_faers_capabilities,
    openfda_live_capabilities,
)
from safety_agent.core.config import PROJECT_ROOT, Settings
from safety_agent.core.exceptions import (
    NoDataError,
    NoResults,
    NormalizationError,
    SafetyAgentError,
)
from safety_agent.core.logging import get_logger
from safety_agent.evidence.evimed import EviMedEvidenceClient
from safety_agent.drug_classes import ClassAnalysisEngine, ClassAnalysisResult
from safety_agent.faers import DrugScope, FrozenFAERSSnapshot, load_faers_snapshot
from safety_agent.llm.client import DeepSeekClient
from safety_agent.llm.fallbacks import DeepSeekNameTranslator
from safety_agent.normalize.adr import normalize_adr_async
from safety_agent.normalize.drugs import normalize_drug
from safety_agent.openfda.client import OpenFDAClient
from safety_agent.openfda.queries import (
    DRUG_FIELD_UNION,
    LiveDrugScope,
    characterization_roles,
    date_range_clause,
    openfda_search_name,
    reaction_clause,
)
from safety_agent.signals import (
    DEFAULT_MGPS_PRIOR,
    ContingencyTable2x2,
    SignalMetrics,
    analyze,
    build_table_from_counts,
    evaluate,
    gps_scope_fingerprint,
    load_gps_prior_artifact,
)

from .jobs import Job, JobStore

logger = get_logger(__name__)

# The report-level class methods run in a worker thread; this is the wait, named in the failure when it is passed.
CLASS_ANALYSIS_TIMEOUT_SECONDS = 300.0


@dataclass(frozen=True)
class SignalComputationResult:
    drug_normalized: str
    rows: list[dict]
    query_urls: dict[str, str]
    drug_field_used: str
    data_source: str
    suspect_binding: str
    suspect_roles: list[str]
    snapshot_id: str | None
    snapshot_source: str | None = None
    snapshot_sha256: str | None = None
    snapshot_extracted_at: str | None = None
    snapshot_deduplication: str | None = None
    study_date_from: str | None = None
    study_date_to: str | None = None
    administration_routes: list[str] | None = None
    route_binding: str = "none"
    scope_audit: dict | None = None
    background_date_from: str | None = None
    background_date_to: str | None = None
    statistics_version: str = "gps-v2"
    gps_prior_fitted: bool = False
    gps_prior_id: str | None = None
    #: Requested terms that matched no report: named, never turned into a row.
    unmatched_reactions: list[str] | None = None


class ServiceContext:
    """Owns the shared clients and the job store."""

    def __init__(
        self,
        settings: Settings,
        *,
        openfda: "object | None" = None,
        llm: "object | None" = None,
        evidence: "object | None" = None,
        faers_snapshot: FrozenFAERSSnapshot | None = None,
        jobs_dir: Path | None = None,
        max_concurrent_jobs: int | None = None,
        drug_aliases: tuple[str, ...] | None = None,
        suspect_roles: frozenset[str] | None = None,
        drug_routes: tuple[str, ...] | None = None,
        study_date_from: date | str | None = None,
        study_date_to: date | str | None = None,
        background_date_from: date | str | None = None,
        background_date_to: date | str | None = None,
    ) -> None:
        self.settings = settings
        self.openfda = openfda if openfda is not None else OpenFDAClient.from_settings(settings)
        if llm is not None:
            self.llm = llm
        elif settings.deepseek_api_key.get_secret_value():
            self.llm = DeepSeekClient.from_settings(settings)
        else:
            self.llm = None
            logger.warning("DEEPSEEK_API_KEY empty; LLM steps will degrade")
        # CJK translation seam for the normalize layer (None when no LLM).
        self.name_translator = (
            DeepSeekNameTranslator(self.llm) if self.llm is not None else None
        )
        self.evidence = (
            evidence if evidence is not None else EviMedEvidenceClient.from_settings(settings)
        )
        snapshot_path = settings.resolved_faers_snapshot_path
        self.faers_snapshot = (
            faers_snapshot
            if faers_snapshot is not None
            else load_faers_snapshot(snapshot_path)
            if snapshot_path is not None
            else None
        )
        # Name the tier. A deployment with no FAERS_SNAPSHOT_PATH silently lost
        # the frozen snapshot, the fitted GPS prior and the drug-class engine at
        # once; nothing in a report said which tier had produced it.
        self.data_tier = "frozen_faers" if self.faers_snapshot is not None else "openfda_live"
        self.snapshot_status = (
            "configured"
            if self.faers_snapshot is not None
            else "faers_snapshot_not_configured"
        )
        if self.faers_snapshot is None:
            logger.warning(
                "FAERS_SNAPSHOT_PATH is not set: running the live openFDA tier "
                "(%s). Report-level drug-class analysis and a fitted GPS prior "
                "are unavailable in this deployment.",
                self.snapshot_status,
            )
        aliases = settings.parsed_faers_drug_aliases if drug_aliases is None else drug_aliases
        roles = settings.parsed_faers_suspect_roles if suspect_roles is None else suspect_roles
        routes = settings.parsed_faers_administration_routes if drug_routes is None else drug_routes
        validated_scope = DrugScope(
            names=("scope-validation", *aliases),
            role_codes=roles,
            routes=routes,
            date_from=settings.faers_study_date_from if study_date_from is None else study_date_from,
            date_to=settings.faers_study_date_to if study_date_to is None else study_date_to,
            background_date_from=(
                settings.faers_background_date_from
                if background_date_from is None
                else background_date_from
            ),
            background_date_to=(
                settings.faers_background_date_to
                if background_date_to is None
                else background_date_to
            ),
        )
        self.drug_aliases = tuple(
            name for name in validated_scope.names if name != "scope-validation"
        )
        self.suspect_roles = validated_scope.role_codes
        self.drug_routes = validated_scope.routes
        self.study_date_from = validated_scope.date_from
        self.study_date_to = validated_scope.date_to
        self.background_date_from = validated_scope.background_date_from
        self.background_date_to = validated_scope.background_date_to
        self.gps_scope_fingerprint = (
            gps_scope_fingerprint(
                date_from=(
                    self.study_date_from.isoformat()
                    if self.study_date_from is not None
                    else None
                ),
                date_to=(
                    self.study_date_to.isoformat()
                    if self.study_date_to is not None
                    else None
                ),
                role_codes=tuple(self.suspect_roles),
                deduplication=self.faers_snapshot.provenance.deduplication,
                routes=self.drug_routes,
                background_date_from=(
                    self.background_date_from.isoformat()
                    if self.background_date_from is not None
                    and self.background_date_from != self.study_date_from
                    else None
                ),
                background_date_to=(
                    self.background_date_to.isoformat()
                    if self.background_date_to is not None
                    and self.background_date_to != self.study_date_to
                    else None
                ),
            )
            if self.faers_snapshot is not None
            else None
        )
        prior_path = settings.resolved_gps_prior_artifact_path
        if prior_path is not None and self.faers_snapshot is None:
            raise ValueError("GPS prior artifacts require a configured frozen FAERS snapshot")
        self.gps_prior = (
            load_gps_prior_artifact(
                prior_path,
                expected_snapshot_id=self.faers_snapshot.provenance.snapshot_id,
                expected_snapshot_sha256=self.faers_snapshot.provenance.sha256,
                expected_scope_fingerprint=self.gps_scope_fingerprint,
            )
            if prior_path is not None and self.faers_snapshot is not None
            else DEFAULT_MGPS_PRIOR
        )
        self.jobs = JobStore(jobs_dir or (PROJECT_ROOT / "jobs"))
        self._sem = asyncio.Semaphore(max_concurrent_jobs or settings.max_concurrent_sessions)

    async def aclose(self) -> None:
        await self.openfda.aclose()
        if self.llm is not None:
            await self.llm.aclose()
        await self.evidence.aclose()

    # -- full analysis jobs -------------------------------------------------

    def make_pipeline(
        self, on_stage=None, *, timeout_seconds: float = 300.0, indication: str | None = None
    ) -> AnalysisPipeline:
        return AnalysisPipeline(
            openfda=self.openfda,
            llm=self.llm,
            evidence=self.evidence,
            on_stage=on_stage,
            timeout_seconds=timeout_seconds,
            openfda_base_url=self.settings.openfda_base_url,
            name_fallback=self.name_translator,
            adr_fallback=self.name_translator,
            faers_snapshot=self.faers_snapshot,
            drug_aliases=self.drug_aliases,
            suspect_roles=self.suspect_roles,
            drug_routes=self.drug_routes,
            study_date_from=self.study_date_from,
            study_date_to=self.study_date_to,
            background_date_from=self.background_date_from,
            background_date_to=self.background_date_to,
            gps_prior=self.gps_prior,
            indication=indication,
        )

    async def run_job(self, job: Job) -> None:
        """Execute one job end-to-end, updating progress as stages advance."""
        job.status = "running"

        def on_stage(stage: str, status: str, detail: dict) -> None:
            self.jobs.update_stage(job, stage, status)

        async with self._sem:
            try:
                pipeline = self.make_pipeline(on_stage=on_stage, indication=job.indication)
                result = await pipeline.run(
                    job.drug, job.reactions, language=job.language
                )
                job.result = result
                job.stage = "write"
                job.progress = 95
                # Artifact export (docx/pdf conversion) is sync CPU/subprocess
                # work; keep the event loop responsive.
                job.artifacts = await asyncio.to_thread(
                    write_artifacts, result, self.jobs.job_dir(job)
                )
                job.status = "succeeded"
                job.progress = 100
                job.stage = "finished"
            except asyncio.CancelledError:
                job.status = "failed"
                job.error = "job cancelled"
                raise
            except Exception as exc:  # typed errors carry a safe .message
                job.status = "failed"
                job.error = getattr(exc, "message", None) or "analysis failed"
                job.exception = exc
                logger.warning("job %s failed: %s", job.id, exc)

    async def run_sync(
        self, drug: str, reactions: list[str], language: str, indication: str | None = None
    ) -> tuple[AnalysisResult, dict[str, Path | None]]:
        """Synchronous (?wait=true) analysis: result + artifacts."""
        job = self.jobs.create(drug, reactions, language, indication)
        await self.run_job(job)
        if job.status != "succeeded" or job.result is None:
            if job.exception is not None:
                raise job.exception
            raise SafetyAgentError(job.error or "analysis failed")
        return job.result, job.artifacts

    async def compute_class_analysis(
        self,
        class_id: str,
        reactions: list[str],
        role_codes: list[str],
    ) -> ClassAnalysisResult:
        """Run exact report-level class methods against the configured snapshot."""
        if self.faers_snapshot is None:
            raise SafetyAgentError(
                "faers_snapshot_not_configured: drug-class analysis requires a frozen "
                "report-level FAERS snapshot; set FAERS_SNAPSHOT_PATH to a snapshot "
                "built from the quarterly FAERS/AEMS files"
            )
        engine = ClassAnalysisEngine(self.faers_snapshot, prior=self.gps_prior)
        async with self._sem:
            try:
                return await asyncio.wait_for(
                    asyncio.to_thread(
                        engine.run,
                        class_id,
                        reactions,
                        role_codes=frozenset(role_codes),
                        date_from=self.study_date_from,
                        date_to=self.study_date_to,
                    ),
                    timeout=CLASS_ANALYSIS_TIMEOUT_SECONDS,
                )
            except asyncio.TimeoutError as error:
                raise TimeoutError(
                    f"drug-class analysis did not finish within its {CLASS_ANALYSIS_TIMEOUT_SECONDS:g}-second limit"
                ) from error

    # -- lightweight signal endpoint ------------------------------------------

    async def compute_signals(
        self,
        drug: str,
        reactions: list[str],
        *,
        drug_field: str = DRUG_FIELD_UNION,
        ps_only: bool = True,
    ) -> SignalComputationResult:
        """Normalize + 2x2 + metrics only (no overview, no LLM).

        Returns normalized drug, rows, query refs, field, data source,
        binding mode, role codes, and optional snapshot id.
        """
        drug_norm = await normalize_drug(
            drug, client=self.openfda, llm_fallback=self.name_translator
        )
        if not drug_norm.normalized:
            raise NormalizationError(f"药品名无法归一化: {drug}")
        normalized: list[str] = []
        for query in reactions:
            result = await normalize_adr_async(
                query, llm_fallback=self.name_translator, client=self.openfda
            )
            if result.normalized is None:
                raise NormalizationError(
                    f"ADR 词无法归一化: {query}",
                    detail=f"candidates: {[c.term for c in result.candidates]}",
                )
            normalized.append(result.normalized)
        if not normalized:
            raise NormalizationError("reaction 参数不能为空")

        if self.faers_snapshot is not None:
            scope = DrugScope(
                names=(drug_norm.normalized, *self.drug_aliases),
                role_codes=self.suspect_roles,
                routes=self.drug_routes,
                date_from=self.study_date_from,
                date_to=self.study_date_to,
                background_date_from=self.background_date_from,
                background_date_to=self.background_date_to,
            )

            async def exact_row(reaction: str) -> dict:
                counts = await asyncio.to_thread(
                    self.faers_snapshot.contingency, scope, reaction
                )
                table = build_table_from_counts(
                    counts.joint,
                    counts.drug_total,
                    counts.event_total,
                    counts.grand_total,
                )
                metrics = analyze(table, prior=self.gps_prior)
                decision = evaluate(metrics)
                return _signal_dict(reaction, table, metrics, decision.is_signal)

            rows = await asyncio.gather(*(exact_row(reaction) for reaction in normalized))
            if not rows or all(row["a"] + row["b"] == 0 for row in rows):
                raise NoDataError(f"冻结 FAERS 快照中未检索到 {drug_norm.normalized} 的目标报告")
            study_from_iso = scope.date_from.isoformat() if scope.date_from is not None else None
            study_to_iso = scope.date_to.isoformat() if scope.date_to is not None else None
            bg_from_iso = (
                scope.background_date_from.isoformat()
                if scope.background_date_from is not None
                else None
            )
            bg_to_iso = (
                scope.background_date_to.isoformat()
                if scope.background_date_to is not None
                else None
            )
            scope_audit = build_scope_audit(
                frozen_faers_capabilities(
                    supports_route_filter=getattr(self.faers_snapshot, "schema_version", "2") != "1"
                ),
                drug_query=drug,
                drug_normalized=drug_norm.normalized,
                requested_aliases=self.drug_aliases,
                requested_roles=scope.role_codes,
                requested_routes=scope.routes,
                study_date_from=study_from_iso,
                study_date_to=study_to_iso,
                background_date_from=bg_from_iso,
                background_date_to=bg_to_iso,
                drug_field_used="frozen_normalized",
            )
            return SignalComputationResult(
                drug_normalized=drug_norm.normalized,
                rows=rows,
                query_urls={},
                drug_field_used="frozen_normalized",
                data_source="frozen_faers",
                suspect_binding="same_drug_object",
                suspect_roles=sorted(scope.role_codes),
                administration_routes=list(scope.routes),
                route_binding=scope_audit["applied"]["routeBinding"],
                scope_audit=scope_audit,
                snapshot_id=self.faers_snapshot.provenance.snapshot_id,
                gps_prior_fitted=self.gps_prior.fitted,
                gps_prior_id=self.gps_prior.fit_id,
                snapshot_source=self.faers_snapshot.provenance.source,
                snapshot_sha256=self.faers_snapshot.provenance.sha256,
                snapshot_extracted_at=self.faers_snapshot.provenance.extracted_at,
                snapshot_deduplication=self.faers_snapshot.provenance.deduplication,
                study_date_from=study_from_iso,
                study_date_to=study_to_iso,
                background_date_from=bg_from_iso,
                background_date_to=bg_to_iso,
            )

        if openfda_search_name(drug_norm.normalized) is None:
            raise NormalizationError(
                f"药品名无法归一为 FAERS 可检索的拉丁字符名称: {drug}"
            )
        # Validated at construction: the background window contains the study window.
        study_from, study_to = self.study_date_from, self.study_date_to
        bg_from, bg_to = self.background_date_from, self.background_date_to
        live_scope = LiveDrugScope(
            drug_name=drug_norm.normalized,
            aliases=self.drug_aliases,
            role_codes=self.suspect_roles if ps_only else None,
            routes=self.drug_routes,
            date_from=study_from,
            date_to=study_to,
        )
        requested_field = drug_field
        drug_search = live_scope.search(drug_field)
        async def exposed_total() -> int:
            try:
                return await self.openfda.count_total(drug_search)
            except NoResults:
                return 0

        background_clause = (
            date_range_clause(bg_from, bg_to) if bg_from is not None or bg_to is not None else None
        )
        # The exposed count and the background total are independent reads.
        drug_total, grand_total = await gather_all(
            exposed_total(), _count_or_zero(self.openfda, background_clause)
        )
        # The same exposure set as the full pipeline (the union of the
        # drug-name fields by default): no field-by-field fallback.
        if drug_total == 0:
            raise NoDataError(
                await explain_empty_scope(
                    lambda search: _count_or_zero(self.openfda, search),
                    live_scope,
                    requested_field,
                )
            )

        async def count(search: str | None) -> int:
            return await _count_or_zero(self.openfda, search)

        # The same universe construction as the full pipeline (analysis.live_counts).
        universe = await build_live_universe(
            count,
            drug_search=drug_search,
            drug_total=drug_total,
            background_search=background_clause,
            background_drug_search=(
                live_scope.with_window(bg_from, bg_to).search(drug_field)
                if (bg_from, bg_to) != (study_from, study_to)
                else None
            ),
            grand_total=grand_total,
        )
        unmatched: list[str] = []

        async def one(reaction: str) -> dict | None:
            async with self._sem:
                table, _ = await universe.table(count, reaction_clause(reaction, exact=True))
            if table is None:
                unmatched.append(reaction)  # not a PT as spelled: no zero-corrected row
                return None
            metrics = analyze(table, prior=self.gps_prior)
            decision = evaluate(metrics)
            return _signal_dict(reaction, table, metrics, decision.is_signal)

        rows = [row for row in await asyncio.gather(*(one(r) for r in normalized)) if row is not None]
        base = self.settings.openfda_base_url.rstrip("/")
        urls = {
            "drug_total": f"{base}/drug/event.json?limit=1&search=" + quote(drug_search),
            "grand_total": f"{base}/drug/event.json?limit=1"
            + ("&search=" + quote(universe.background_search) if universe.background_search else ""),
        }
        for reaction in normalized:
            urls[f"signal_joint[{reaction}]"] = (
                f"{base}/drug/event.json?limit=1&search="
                + quote(f"({drug_search}) AND ({reaction_clause(reaction, exact=True)})")
            )
        study_from_iso = study_from.isoformat() if study_from is not None else None
        study_to_iso = study_to.isoformat() if study_to is not None else None
        bg_from_iso = bg_from.isoformat() if bg_from is not None else None
        bg_to_iso = bg_to.isoformat() if bg_to is not None else None
        scope_audit = build_scope_audit(
            openfda_live_capabilities(supports_role_filter=ps_only),
            drug_query=drug,
            drug_normalized=drug_norm.normalized,
            requested_aliases=self.drug_aliases,
            requested_roles=self.suspect_roles,
            requested_routes=self.drug_routes,
            study_date_from=study_from_iso,
            study_date_to=study_to_iso,
            background_date_from=bg_from_iso,
            background_date_to=bg_to_iso,
            drug_field_used=drug_field,
        )
        return SignalComputationResult(
            drug_normalized=drug_norm.normalized,
            rows=rows,
            query_urls=urls,
            drug_field_used=drug_field,
            data_source="openfda_live",
            suspect_binding=(
                "report_contains_suspect_approximation"
                if live_scope.characterization
                else "target_name_only"
            ),
            suspect_roles=(
                characterization_roles(live_scope.characterization)
                if live_scope.characterization
                else ["PS", "SS", "C", "I"]
            ),
            administration_routes=list(self.drug_routes),
            route_binding=scope_audit["applied"]["routeBinding"],
            scope_audit=scope_audit,
            snapshot_id=None,
            study_date_from=study_from_iso,
            study_date_to=study_to_iso,
            background_date_from=bg_from_iso,
            background_date_to=bg_to_iso,
            gps_prior_fitted=False,
            gps_prior_id=None,
            unmatched_reactions=unmatched,
        )


def _signal_dict(
    reaction: str,
    table: ContingencyTable2x2,
    metrics: SignalMetrics,
    is_signal: bool,
) -> dict:
    """Shared API serialization for live and frozen signal providers."""
    return {
        "reaction": reaction,
        "a": table.a,
        "b": table.b,
        "c": table.c,
        "d": table.d,
        "n": table.n,
        "ror": metrics.ror.value,
        "ror_ci95_lower": metrics.ror.ci95_lower,
        "ror_ci95_upper": metrics.ror.ci95_upper,
        "prr": metrics.prr.value,
        "prr_ci95_lower": metrics.prr.ci95_lower,
        "prr_ci95_upper": metrics.prr.ci95_upper,
        "chi2": metrics.chi2.value,
        "ic": metrics.ic.value,
        "ic025": metrics.ic.ic025,
        "ebgm": metrics.ebgm.value,
        "eb05": metrics.ebgm.eb05,
        "expected_count": metrics.ebgm.expected,
        "haldane_anscombe_applied": metrics.haldane_anscombe_applied,
        "gps_prior_id": metrics.ebgm.prior.fit_id,
        "is_signal": is_signal,
    }


async def _count_or_zero(client: object, search: str) -> int:
    """Map a valid empty openFDA count query to zero."""
    try:
        return await client.count_total(search)  # type: ignore[attr-defined]
    except NoResults:
        return 0
