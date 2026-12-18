"""Command-line runner for one full analysis (P4 acceptance helper).

Usage:
    python -m safety_agent.analysis.runner \
        --drug atorvastatin --reactions myalgia,myopathy,rhabdomyolysis \
        --language zh --outdir out/atorvastatin

Writes report.md + signals.csv + report.docx (+ report.pdf when a local
LibreOffice is available). LLM steps are skipped (with visible degradation
notes) when DEEPSEEK_API_KEY is not configured.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

from safety_agent import number_display
from safety_agent.analysis.models import AnalysisResult
from safety_agent.analysis.scope import (
    build_scope_audit,
    frozen_faers_capabilities,
    openfda_live_capabilities,
)
from safety_agent.core.config import get_settings
from safety_agent.core.logging import configure_logging, get_logger
from safety_agent.analysis.concordance import signal_concordance
from safety_agent.report.docx_export import export_docx, export_pdf
from safety_agent.signals.disproportionality import FORMULAS
from safety_agent.report.markdown import (
    render_markdown,
    signal_provenance,
    signal_table_csv,
)

logger = get_logger(__name__)


def _stage_printer(stage: str, status: str, detail: dict) -> None:
    extra = " ".join(f"{k}={v}" for k, v in detail.items())
    print(f"[stage] {stage:<10} {status:<9} {extra}")


async def run_to_files(
    drug: str,
    reactions: list[str],
    *,
    language: str = "zh",
    outdir: Path,
    on_stage=None,
    timeout_seconds: float = 600.0,
    stem: str = "report",
    drug_aliases: tuple[str, ...] | None = None,
    suspect_roles: frozenset[str] | None = None,
    administration_routes: tuple[str, ...] | None = None,
    study_date_from: str | None = None,
    study_date_to: str | None = None,
    background_date_from: str | None = None,
    background_date_to: str | None = None,
    indication: str | None = None,
) -> dict[str, Path | None]:
    """Run the pipeline and write all report artifacts into ``outdir``."""
    settings = get_settings()
    # Import lazily because the service module reuses write_artifacts from this
    # module. The shared context is the canonical assembly path for REST, WS,
    # and managed OpenScience runs, so snapshot/prior/scope settings cannot
    # silently diverge between entry points.
    from safety_agent.api.service import ServiceContext

    service = ServiceContext(
        settings,
        jobs_dir=outdir / ".jobs",
        drug_aliases=drug_aliases,
        suspect_roles=suspect_roles,
        drug_routes=administration_routes,
        study_date_from=study_date_from,
        study_date_to=study_date_to,
        background_date_from=background_date_from,
        background_date_to=background_date_to,
    )
    pipeline = service.make_pipeline(
        on_stage=on_stage or _stage_printer,
        timeout_seconds=timeout_seconds,
        indication=indication,
    )
    try:
        result = await pipeline.run(drug, reactions, language=language)
    finally:
        await service.aclose()
    return write_artifacts(result, outdir, stem=stem)


def module_ledger(result: AnalysisResult) -> dict[str, dict]:
    """Per-step ledger for the specialist-job receipt.

    The data source and the disproportionality statistics are what the report
    means, so they never appear here as "degraded" with the job still succeeding.
    LLM interpretation, label checking and evidence retrieval may degrade, but
    only into this ledger.
    """

    def entry(status: str, reason: str = "", *, fatal: bool = False) -> dict:
        item: dict = {"status": status}
        if reason:
            item["reason"] = reason
        if fatal:
            item["fatal"] = True
        return item

    modules: dict[str, dict] = {
        "dataSource": entry(
            "ok",
            f"tier={result.data_source}"
            + (f"; snapshot={result.snapshot_id}" if result.snapshot_id else ""),
        ),
        "disproportionality": (
            entry("ok") if result.signals
            else entry("failed", "no signal row was produced", fatal=True)
        ),
    }

    matching_issues = []
    if result.unresolved_reactions:
        matching_issues.append(
            "not normalized to a MedDRA PT: "
            + "; ".join(
                f"{item.query} (candidates: {', '.join(item.candidates) or 'none'})"
                for item in result.unresolved_reactions
            )
        )
    if result.unmatched_reactions:
        matching_issues.append(
            "no FAERS report matched: " + ", ".join(result.unmatched_reactions)
        )
    modules["reactionMatching"] = (
        entry("degraded", " | ".join(matching_issues)) if matching_issues else entry("ok")
    )

    if result.llm_status == "ok":
        modules["llmInterpretation"] = entry("ok")
    elif result.llm_status == "not_configured":
        modules["llmInterpretation"] = entry(
            "skipped", "DEEPSEEK_API_KEY is empty; the report carries statistics only"
        )
    else:
        modules["llmInterpretation"] = entry(
            "degraded",
            "; ".join(result.degradation_notes) or "LLM interpretation failed",
        )

    modules["labelCheck"] = _label_check_entry(result, entry)
    modules["evidenceRetrieval"] = _evidence_entry(result, entry)

    stratum_entry = _indication_stratum_entry(result, entry)
    if stratum_entry is not None:
        modules["indicationStratum"] = stratum_entry

    # The GPS prior is a paper-grade input; an unfitted starting prior is a
    # narrower claim, not a silent equivalence.
    modules["gpsPrior"] = (
        entry("ok", f"fitted prior {result.gps_prior_id}") if result.gps_prior_fitted
        else entry("degraded", "unfitted starting prior; EBGM/EB05 are reported, not used to decide")
    )
    audit = _scope_audit(result)
    unsupported = audit.get("unsupported") or []
    modules["scopeEnforcement"] = (
        entry(
            "degraded",
            "; ".join(f"{item['code']}: {item['reason']}" for item in unsupported),
        )
        if unsupported
        else entry("ok")
    )
    return modules


def _label_check_entry(result: AnalysisResult, entry) -> dict:
    """The label check as it actually ended, not merely as "an object exists"."""
    check = result.label_check
    if check is None:
        if result.llm_status == "not_configured":
            return entry("skipped", "no LLM is configured; the label check was not run")
        if not any(reaction.normalized for reaction in result.reactions):
            return entry("skipped", "no target ADR was given, so there was nothing to check")
        return entry("skipped", "the label check was not run")
    if check.status == "ok":
        return entry("ok", check.note) if check.note else entry("ok")
    reason = check.note or check.status
    if check.status == "unavailable":
        return entry("failed", reason)
    return entry("degraded", reason)  # no_label_data, llm_unavailable


def _indication_stratum_entry(result: AnalysisResult, entry) -> dict | None:
    """The optional same-indication stratum; absent when none was requested.

    It is a sensitivity analysis: whatever happens to it, the main rows stand,
    so it is never fatal. A stratum that could not be estimated or computed
    is ``degraded``/``failed`` with the reason, not ``ok``.
    """
    stratum = result.indication_stratum
    if result.indication is None or stratum is None:
        return None
    status = stratum.get("status")
    reason = f"{status}: {stratum.get('reason') or ''}".rstrip(": ")
    if status == "computed":
        rows = stratum.get("rows") or {}
        not_ok = {key: value for key, value in rows.items() if key != "ok"}
        if not_ok:
            return entry(
                "degraded",
                "rows without a stratum estimate: "
                + ", ".join(f"{key}={value}" for key, value in sorted(not_ok.items())),
            )
        return entry("ok", f"{rows.get('ok', 0)} rows estimated within the stratum")
    if status in {"not_computed_frozen_tier", "not_searchable"}:
        return entry("skipped", reason)
    if status == "failed":
        return entry("failed", reason)
    return entry("degraded", reason)  # empty, no_comparators, inconsistent


def _evidence_entry(result: AnalysisResult, entry) -> dict:
    """The EviMed evidence layer as ``disabled``, ``failed`` or ``ok``."""
    evidence = result.evidence
    if evidence is None or not evidence.enabled or evidence.status == "disabled":
        return entry(
            "disabled",
            (evidence.note if evidence is not None else "")
            or "the EviMed evidence layer was not configured",
        )
    if evidence.status == "failed":
        return entry("failed", evidence.note or "evidence retrieval failed")
    return entry("ok")


def _scope_audit(result: AnalysisResult) -> dict:
    """Return the pipeline's scope audit, or derive a deterministic fallback."""
    if result.scope_audit:
        return result.scope_audit
    caps = (
        frozen_faers_capabilities()
        if result.data_source == "frozen_faers"
        else openfda_live_capabilities(
            supports_role_filter=result.suspect_binding != "target_name_only"
            or set(result.suspect_roles) == {"PS", "SS", "C", "I"}
        )
    )
    return build_scope_audit(
        caps,
        drug_query=result.drug_query,
        drug_normalized=result.drug_normalized,
        requested_roles=result.suspect_roles,
        requested_routes=result.administration_routes,
        study_date_from=result.study_date_from,
        study_date_to=result.study_date_to,
        background_date_from=result.background_date_from,
        background_date_to=result.background_date_to,
        indication=result.indication,
        drug_field_used=result.drug_field_used,
    )


def effective_scope(result: AnalysisResult) -> dict:
    """The scope the numbers were computed under, plus requested/applied/unsupported."""
    audit = _scope_audit(result)
    return {
        "dataSource": result.data_source,
        "drugNormalized": result.drug_normalized,
        "drugFieldUsed": result.drug_field_used,
        "drugCoverage": result.drug_coverage,
        "suspectBinding": result.suspect_binding,
        "suspectRoles": list(result.suspect_roles),
        "administrationRoutes": list(result.administration_routes),
        "routeBinding": audit["applied"]["routeBinding"],
        "studyDateFrom": result.study_date_from,
        "studyDateTo": result.study_date_to,
        "backgroundDateFrom": result.background_date_from,
        "backgroundDateTo": result.background_date_to,
        "requested": audit["requested"],
        "applied": audit["applied"],
        "unsupported": audit["unsupported"],
        "exact": audit["exact"],
        "sources": audit["sources"],
        **(
            {
                "indication": result.indication,
                "indicationStratum": {
                    key: value
                    for key, value in (result.indication_stratum or {}).items()
                    if key not in ("drug_search", "background_search")
                },
            }
            if result.indication is not None
            else {}
        ),
    }


def module_ledger_is_degraded(modules: dict[str, dict]) -> bool:
    return any(entry["status"] in {"degraded", "failed"} for entry in modules.values())


def write_artifacts(
    result: AnalysisResult, outdir: Path, *, stem: str = "report"
) -> dict[str, Path | None]:
    """Write markdown/csv/docx/pdf for one finished AnalysisResult."""
    outdir.mkdir(parents=True, exist_ok=True)
    md_path = outdir / f"{stem}.md"
    md_path.write_text(render_markdown(result), encoding="utf-8")
    csv_path = outdir / "signals.csv"
    csv_path.write_text(signal_table_csv(result), encoding="utf-8")
    docx_path = export_docx(result, outdir / f"{stem}.docx")
    pdf_path = export_pdf(docx_path, outdir)
    provenance_path = outdir / "signal-provenance.json"
    provenance_path.write_text(
        json.dumps(
            {
                **signal_provenance(result),
                "modules": module_ledger(result),
                "signal_concordance": signal_concordance(result),
                "scope": effective_scope(result),
                "formulas": FORMULAS,
                "display_convention": number_display.CONVENTION,
                "expected_count_calculations": [
                    {"reaction": row.reaction, **row.expected_count_calculation}
                    for row in result.signals
                ],
                "yearly_count_interpretation": result.overview.yearly_count_interpretation,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return {
        "markdown": md_path,
        "csv": csv_path,
        "docx": docx_path,
        "pdf": pdf_path,
        "provenance": provenance_path,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run one FAERS safety analysis")
    parser.add_argument("--drug", required=True)
    parser.add_argument("--reactions", default="", help="comma-separated ADR terms")
    parser.add_argument("--language", default="zh", choices=["zh", "en"])
    parser.add_argument("--outdir", type=Path, default=Path("out"))
    args = parser.parse_args()
    settings = get_settings()
    configure_logging(settings.log_level)
    reactions = [r.strip() for r in args.reactions.split(",") if r.strip()]
    artifacts = asyncio.run(
        run_to_files(args.drug, reactions, language=args.language, outdir=args.outdir)
    )
    for kind, path in artifacts.items():
        print(f"[artifact] {kind}: {path}")


if __name__ == "__main__":
    main()
