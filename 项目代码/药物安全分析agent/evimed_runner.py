"""Fixed-argument EviMed adapter for the drug-safety specialist.

OpenScience specialist_jobs contract (mirrors the other Python agents):

    python evimed_runner.py --request request.json --output-dir <dir>

request.json:
    {"drug": "atorvastatin",                     # required
     "reactions": ["myalgia", "myopathy"],       # optional
     "indication": "prostate cancer",            # optional, English MedDRA term:
                                                 # adds a same-indication stratum
     "outputLanguage": "zh" | "en"}              # optional, default zh

On success writes safety-report.md / safety-report.docx / safety-report.pdf
(LibreOffice permitting) / signals.csv into the output dir and a
result.json of the form:
    {"status": "succeeded", "drug": ..., "reactions": [...],
     "report": "safety-report.md", "signals": "signals.csv",
     "artifacts": [...]}
On failure writes {"status": "failed", "error": ...} and exits 1.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import traceback
from datetime import date
from pathlib import Path

from safety_agent import job_runtime
from safety_agent.analysis.runner import _stage_printer, run_to_files
from safety_agent.core.logging import configure_logging, get_logger
from safety_agent.llm import usage as provider_usage

logger = get_logger(__name__)

#: A request is read by one worker and fans out into openFDA counts: each reaction costs two
#: or three counts and a normalisation call. These bounds are resource limits of the engine
#: (they sat on the retired HTTP layer, 2026-12-10 review M11) and are enforced here, before
#: anything is spent.
MAX_REACTIONS = 20
MAX_TERM_CHARS = 200

#: (what the reader sees, percent when the stage starts, percent when it finishes).
_STAGES = {
    "normalize": ("规范化药品与不良反应名称", 5, 15),
    "overview": ("统计 FAERS 报告概览", 20, 35),
    "signals": ("计算不成比例信号", 40, 70),
    "evidence": ("说明书与指南核对", 42, 80),
    "interpret": ("撰写解读", 82, 95),
}


def _publish_stage(stage: str, status: str, detail: dict) -> None:
    """Print the stage line and tell the managed adapter where the job is (best effort)."""
    _stage_printer(stage, status, detail)
    label, started, finished = _STAGES.get(stage, (stage, 50, 50))
    counts = {k: v for k, v in detail.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
    job_runtime.write_job_progress(
        label if status != "degraded" else f"{label}(降级)",
        counts or None,
        percent=started if status == "started" else finished,
    )


def _bounded_text(value: object, name: str) -> str:
    text = " ".join(str(value or "").split())
    if len(text) > MAX_TERM_CHARS:
        raise ValueError(f"{name} must be at most {MAX_TERM_CHARS} characters")
    return text


def _bounded_reactions(request: dict) -> list[str]:
    """The requested reactions: an array of at most 20 strings of at most 200 characters.

    Blanks are dropped and exact repeats collapse silently (the pipeline merges
    synonyms later); more than 20 entries is refused, not truncated, so the
    report never answers a shorter question than the one asked.
    """
    raw = request.get("reactions") or []
    if not isinstance(raw, list):
        raise ValueError("reactions must be an array of strings")
    if len(raw) > MAX_REACTIONS:
        raise ValueError(f"reactions must be an array with at most {MAX_REACTIONS} strings")
    return list(dict.fromkeys(item for item in (_bounded_text(item, "reactions") for item in raw) if item))


def _bounded_string_list(request: dict, name: str, *, maximum: int = 20) -> tuple[str, ...] | None:
    if name not in request:
        return None
    value = request[name]
    if not isinstance(value, list) or len(value) > maximum:
        raise ValueError(f"{name} must be an array with at most {maximum} strings")
    cleaned = tuple(dict.fromkeys(str(item).strip() for item in value if str(item).strip()))
    if len(cleaned) != len(value) or any(len(item) > 200 for item in cleaned):
        raise ValueError(f"{name} contains an invalid value")
    return cleaned


def _optional_date(request: dict, name: str) -> str | None:
    value = request.get(name)
    if value in (None, ""):
        return None
    if not isinstance(value, str):
        raise ValueError(f"{name} must be an ISO date")
    date.fromisoformat(value)
    return value


def _optional_indication(request: dict) -> str | None:
    """The optional same-indication stratum term; absent or blank means none."""
    value = request.get("indication")
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > 200:
        raise ValueError("indication must be a string of at most 200 characters")
    return " ".join(value.split()) or None


def _write_result(output_dir: Path, value: dict) -> None:
    # What the job spent at the provider travels with every outcome: a failed
    # job's tokens were paid for too. The adapter forwards it to EviMed's
    # usage ledger.
    value = {**value, "usage": provider_usage.snapshot()}
    (output_dir / "result.json").write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def run(request_path: Path, output_dir: Path) -> int:
    output_dir.mkdir(parents=True, exist_ok=True)
    request_work_file: Path | None = None
    try:
        request = json.loads(request_path.read_text(encoding="utf-8"))
        if not isinstance(request, dict):
            raise ValueError("request.json must be a JSON object")
        # Persist the job's own request payload as an auditable work file inside
        # output_dir (distinct from the adapter-owned output_root/request.json so
        # isolated O_EXCL publication never collides).
        request_work_file = output_dir / "job-request.json"
        request_work_file.write_text(
            json.dumps(request, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        drug = _bounded_text(request.get("drug"), "drug")
        if not drug:
            raise ValueError("drug is required")
        reactions = _bounded_reactions(request)
        language = str(request.get("outputLanguage") or "zh")
        if language not in ("zh", "en"):
            raise ValueError("outputLanguage must be 'zh' or 'en'")
        aliases = _bounded_string_list(request, "drugAliases")
        roles = _bounded_string_list(request, "suspectRoles", maximum=4)
        if roles is not None and (not roles or not set(roles) <= {"PS", "SS", "C", "I"}):
            raise ValueError("suspectRoles must contain one or more of PS, SS, C, I")
        routes = _bounded_string_list(request, "administrationRoutes")
        indication = _optional_indication(request)
        scope_dates = {
            name: _optional_date(request, name)
            for name in (
                "studyDateFrom", "studyDateTo", "backgroundDateFrom", "backgroundDateTo"
            )
        }

        configure_logging("INFO")
        artifacts = asyncio.run(
            run_to_files(
                drug,
                reactions,
                language=language,
                outdir=output_dir,
                stem="safety-report",
                drug_aliases=aliases,
                suspect_roles=frozenset(roles) if roles is not None else None,
                administration_routes=routes,
                study_date_from=scope_dates["studyDateFrom"],
                study_date_to=scope_dates["studyDateTo"],
                background_date_from=scope_dates["backgroundDateFrom"],
                background_date_to=scope_dates["backgroundDateTo"],
                indication=indication,
                on_stage=_publish_stage,
            )
        )
        names = [
            path.name
            for path in (
                artifacts.get("markdown"),
                artifacts.get("docx"),
                artifacts.get("pdf"),
                artifacts.get("csv"),
                artifacts.get("provenance"),
                request_work_file,
            )
            if path is not None
        ]
        provenance_path = artifacts.get("provenance")
        provenance = (
            json.loads(provenance_path.read_text(encoding="utf-8"))
            if provenance_path is not None
            else {}
        )
        effective = provenance.get("scope", {})
        request_echo = {
            "drugAliases": list(aliases or ()),
            "suspectRoles": list(roles or ()),
            "administrationRoutes": list(routes or ()),
            **scope_dates,
            **({"indication": indication} if indication is not None else {}),
        }
        scope_payload = {
            **request_echo,
            "requested": effective.get("requested")
            if isinstance(effective, dict) and "requested" in effective
            else {
                "drug": drug,
                "reactions": reactions,
                **request_echo,
            },
            "applied": effective.get("applied", {})
            if isinstance(effective, dict)
            else {},
            "unsupported": effective.get("unsupported", [])
            if isinstance(effective, dict)
            else [],
            **(
                {"exact": effective["exact"]}
                if isinstance(effective, dict) and "exact" in effective
                else {}
            ),
            **(
                {"sources": effective["sources"]}
                if isinstance(effective, dict) and "sources" in effective
                else {}
            ),
        }
        _write_result(
            output_dir,
            {
                "status": "succeeded",
                "drug": drug,
                "reactions": reactions,
                "report": "safety-report.md",
                "signals": "signals.csv",
                "request": request_work_file.name,
                "artifacts": names,
                "modules": provenance.get("modules", {}),
                # PTs screened, signals under each criterion and under all of them, and the
                # deduplication tier the counts carry: a screening hit is not a robust signal.
                "signalConcordance": provenance.get("signal_concordance", {}),
                # This job computes no onset analysis (that is the class-analysis engine, on a
                # schema-v3 frozen snapshot, which carries its own time_to_onset_available).
                "timeToOnsetAvailable": False,
                "degraded": any(
                    entry.get("status") in {"degraded", "failed"}
                    for entry in (provenance.get("modules") or {}).values()
                ),
                # Which tier produced these numbers. Without it, a run on the
                # live openFDA tier looked identical to a frozen-snapshot run.
                "dataSource": provenance.get("data_source", ""),
                "statisticsVersion": provenance.get("statistics_version", ""),
                "gpsPriorFitted": provenance.get("gps_prior_fitted", "") == "true",
                "gpsPriorId": provenance.get("gps_prior_id", ""),
                "snapshotId": provenance.get("snapshot_id", ""),
                "snapshotSha256": provenance.get("snapshot_sha256", ""),
                "extractedAt": provenance.get("extracted_at", ""),
                # The data date of live counts: openFDA's FAERS release.
                "dataLastUpdated": provenance.get("openfda_last_updated", ""),
                # What the numbers were computed under (normalized drug, the
                # name fields searched, the roles and windows the tier applied).
                "effectiveScope": effective,
                # The request as received, plus structured requested/applied/unsupported.
                "scope": scope_payload,
            },
        )
        return 0
    except Exception as error:
        traceback.print_exc()
        _write_result(
            output_dir,
            {
                "status": "failed",
                "error": str(error),
                **(
                    {"request": request_work_file.name}
                    if request_work_file is not None and request_work_file.is_file()
                    else {}
                ),
            },
        )
        return 1


def main() -> int:
    parser = argparse.ArgumentParser(description="EviMed drug-safety runner")
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()
    return run(args.request, args.output_dir)


if __name__ == "__main__":
    raise SystemExit(main())
