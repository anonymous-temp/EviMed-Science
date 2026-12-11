"""Fixed-argument EviMed adapter for the Mendelian-randomization specialist."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import traceback
from pathlib import Path

from dotenv import load_dotenv

from evimed_local_inputs import (
    MANIFEST_NAME,
    OPEN_INPUT_NAMES,
    OPEN_PROVENANCE_NAME,
    MRInputError,
    bind_open_metadata,
    bind_remote_metadata,
    bind_result_provenance,
    open_catalog_pair,
    open_catalog_sources,
    relative_parts,
    remote_metadata,
    runner_sources,
    verify_published_inputs,
)
from mr_agent import source_notes
from mr_agent.tools.mr_replay import copy_replay_package
from mr_agent.llm import usage as provider_usage
from mr_agent.analysis.delivery import MRDeliveryError, diagnostic_artifact_name, diagnostic_plot_checks, interpretation_diagnostics, require_interpretations, require_report_ready

# Load environment from .env and deploy.env for API tokens
load_dotenv(Path(__file__).parent / ".env", override=False)
load_dotenv(Path(__file__).parent / "deploy.env", override=True)

ROOT = Path(__file__).resolve().parent
SECTION_ORDER = (
    "abstract", "introduction", "methods", "results", "discussion",
    "limitations", "conclusion", "data_availability", "ethics_statement",
    "table1", "table2", "references",
)


# Source access, LD clumping and the primary MR estimate change what the paper
# means, so they fail the job. Optional sensitivity analyses may degrade, but
# only into this ledger.
_SOURCE_FAILURE_CODES = frozenset({
    "opengwas_auth_failed", "opengwas_rate_limited", "opengwas_unavailable",
})


def _analysis_failure_code(results: list) -> str:
    """A named input failure of the analysis itself (e.g. an effect size that cannot be derived).

    Only the engine's own `mr_input_*` family passes through: the other
    analysis codes (no instruments, no outcome rows) keep reading as "no valid
    instruments", which is what they are for the researcher.
    """
    for result in results:
        code = str(getattr(result, "analysis_error_code", "") or "")
        if code.startswith("mr_input_"):
            return code
    return ""


def _write_result(output_dir: Path, value: dict) -> None:
    # What the job spent at the provider travels with every outcome: a failed
    # job's tokens were paid for too. The adapter forwards it to EviMed's
    # usage ledger.
    value = {**value, "usage": provider_usage.snapshot()}
    (output_dir / "result.json").write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    if value.get("status") != "succeeded":
        # The log says why the runner stopped, not only result.json: a failure
        # handled here printed nothing, and a failed job's log was empty.
        print(f"MR runner failed ({value.get('errorCode') or 'no error code'}): {value.get('error') or ''}",
              file=sys.stderr, flush=True)


def _module(status: str, reason: str = "", *, fatal: bool = False) -> dict:
    entry: dict = {"status": status}
    if reason:
        entry["reason"] = reason
    if fatal:
        entry["fatal"] = True
    return entry


def _source_notes_of(state) -> list:
    """The optional sources the analysis did not use; none for a state that predates them."""
    return list(getattr(state, "source_notes", None) or [])


def _module_ledger(results: list, bidirectional: bool, notes: list | None = None) -> dict:
    """Per-step ledger for the specialist-job receipt.

    `notes` are the optional sources that were not used (`mr_agent.source_notes`):
    each one degrades the module it stood behind, with its reason, instead of
    leaving a log line and a result that reads as if it had been used.
    """
    modules = {
        "instrumentSelection": _module("ok"),
        "primaryEstimate": _module("ok"),
        "interpretation": _module("ok"),
    }
    # Instruments chosen below genome-wide significance, or clumped on a panel of
    # another ancestry, are a departure from the stated method, recorded as such.
    selection_notes: list[str] = []
    for result in results:
        if result.instrument_threshold_relaxed:
            selection_notes.append(f"threshold relaxed to p<{result.pval_threshold:.1e} (not genome-wide significance)")
        if (result.instrument_selection or {}).get("reference_status") == "unmatched_ancestry":
            selection_notes.append(
                f"LD clumped on the {result.instrument_selection.get('reference')} panel although the exposure "
                f"population is {result.instrument_selection.get('exposure_population') or 'unreported'}"
            )
    if selection_notes:
        modules["instrumentSelection"] = _module("degraded", "; ".join(dict.fromkeys(selection_notes)))
    mismatched = [
        f"{match['exposure']} vs {match['outcome']}"
        for result in results for match in [result.ancestry_match] if match["status"] == "mismatched"
    ]
    if mismatched:
        modules["ancestryMatch"] = _module(
            "degraded", "exposure and outcome GWAS populations differ: " + "; ".join(dict.fromkeys(mismatched)),
        )
    try:
        require_interpretations(results)
    except MRDeliveryError as error:
        modules["interpretation"] = _module("failed", error.code, fatal=True)
    plot_checks = [diagnostic_plot_checks(result) for result in results]
    failed_plots = any(item["status"] == "failed" for checks in plot_checks for item in checks.values())
    skipped_plots = any(item["status"] == "skipped" for checks in plot_checks for item in checks.values())
    modules["diagnosticPlots"] = _module(
        "failed" if failed_plots else "degraded" if skipped_plots else "ok",
        "plot_artifact_invalid" if failed_plots else "inapplicable diagnostics are explicitly skipped" if skipped_plots else "",
        fatal=failed_plots,
    )
    modules["diagnosticPlots"]["checks"] = plot_checks

    skipped: list[str] = []
    for result in results:
        skipped.extend(result.skipped_analyses or [])
    if skipped:
        modules["sensitivityAnalyses"] = _module(
            "degraded", "; ".join(sorted(set(skipped)))
        )
    else:
        modules["sensitivityAnalyses"] = _module("ok")

    # The reason names what the test lacked ("not computable: no instrument has
    # samplesize.outcome"), so the report can say why direction is untested.
    unresolved = sorted({
        ": ".join(filter(None, (result.steiger_status.replace("_", " "), result.steiger_reason)))
        for result in results
        if result.steiger_correct is None
    })
    modules["steigerDirection"] = (
        _module("degraded", "; ".join(unresolved)) if unresolved else _module("ok")
    )

    if bidirectional:
        forward = {(r.exposure_id, r.outcome_id) for r in results}
        executed = any((out, exp) in forward for exp, out in forward)
        modules["reverseMR"] = (
            _module("ok") if executed
            else _module("degraded", "bidirectional was requested but no reverse pair produced instruments")
        )
    else:
        modules["reverseMR"] = _module("skipped", "bidirectional analysis was not requested")

    for note in notes or []:
        modules[note["module"]] = _module("degraded", source_notes.ledger_reason(note))
    return modules


def _degraded(modules: dict) -> bool:
    return any(entry["status"] in {"degraded", "failed"} for entry in modules.values())


def _failure_ledger(code: str) -> dict:
    """Ledger for a run that never reached a result."""
    if code in _SOURCE_FAILURE_CODES:
        return {"instrumentSelection": _module("failed", f"OpenGWAS: {code}", fatal=True)}
    if code == "ld_clumping_failed":
        return {"instrumentSelection": _module("failed", "LD clumping failed", fatal=True)}
    if code.startswith("mr_input_"):
        return {"localInputs": _module("failed", code, fatal=True)}
    if code.startswith("mr_interpretation_"):
        return {"interpretation": _module("failed", code, fatal=True)}
    if code == "mr_plot_generation_failed":
        return {"diagnosticPlots": _module("failed", code, fatal=True)}
    return {"primaryEstimate": _module("failed", code or "analysis produced no result", fatal=True)}


def _paper_markdown(sections: dict, exposure: str, outcome: str) -> str:
    title = str(sections.get("title") or f"Mendelian randomization: {exposure} and {outcome}").strip()
    parts = [f"# {title}"]
    for key in SECTION_ORDER:
        content = str(sections.get(key) or "").strip()
        if content:
            parts.append(f"## {key.replace('_', ' ').title()}\n\n{content}")
    return "\n\n".join(parts)


def _parse_paper_markdown(content: str) -> dict[str, str]:
    """Parse the adapter's top-level Markdown sections for deterministic re-finalization."""
    sections: dict[str, str] = {}
    current = None
    buffer: list[str] = []
    for line in content.splitlines():
        if line.startswith("# ") and "title" not in sections:
            sections["title"] = line[2:].strip()
            continue
        if line.startswith("## "):
            if current:
                sections[current] = "\n".join(buffer).strip()
            current = line[3:].strip().casefold().replace(" ", "_")
            buffer = []
        elif current:
            buffer.append(line)
    if current:
        sections[current] = "\n".join(buffer).strip()
    return sections


def _validate_local_metadata(metadata: dict, paper: str, label: str) -> None:
    """Validate supplied file provenance without inventing repository identity."""
    proof = metadata.get("input_provenance")
    if (
        metadata.get("metadata_source") != "provided_local_data"
        or metadata.get("verification_status") != "supplied_not_independently_verified"
        or metadata.get("ld_rechecked") is not False
        or not isinstance(proof, dict)
        or proof.get("type") != "local_file"
        or proof.get("verification_status") != "supplied_not_independently_verified"
        or proof.get("ld_rechecked") is not False
    ):
        raise RuntimeError(f"MR {label} local input provenance is incomplete")
    relative_parts(proof.get("path"))
    if (
        not re.fullmatch(r"[a-f0-9]{64}", str(proof.get("sha256", "")))
        or not isinstance(proof.get("bytes"), int)
        or isinstance(proof.get("bytes"), bool)
        or proof["bytes"] <= 0
    ):
        raise RuntimeError(f"MR {label} local file digest or size is missing")
    if not metadata.get("trait") or metadata.get("gwas_id") or metadata.get("year"):
        raise RuntimeError(
            f"MR {label} local metadata needs a trait, without fabricated GWAS IDs or years"
        )
    if metadata.get("sample_size") != proof.get("sampleSize") or metadata.get(
        "population"
    ) != proof.get("population"):
        raise RuntimeError(f"MR {label} local metadata differs from the supplied declaration")
    sample_size = metadata.get("sample_size")
    if (
        sample_size is not None
        and str(sample_size) not in paper
        and f"{sample_size:,}" not in paper
    ):
        raise RuntimeError(f"MR paper omitted supplied {label} sample size")


def _validate_catalog_metadata(metadata: dict, paper: str, label: str) -> None:
    """A GWAS Catalog source is named in the paper by the accession it was read from."""
    accession = str(metadata.get("gwas_id") or "")
    if (
        metadata.get("metadata_source") != "gwas_catalog"
        or not re.fullmatch(r"GCST\d{6,9}", accession)
        or not metadata.get("trait")
    ):
        raise RuntimeError(f"MR {label} GWAS Catalog metadata is incomplete")
    if accession not in paper:
        raise RuntimeError(f"MR paper omitted the {label} GWAS Catalog accession")


def _validate_release(paper: str, results: list) -> None:
    unsupported_runtime_claims = (
        "通过phenoscanner数据库排除",
        "暴露与结局资料来自独立样本",
        "暴露与结局数据来自独立样本",
        "代码已存档于github",
        "[此处插入基金",
        "[insert fund",
        "confirmed independent cohorts",
        "phenoscanner was used to exclude",
    )
    lowered_paper = paper.casefold()
    if any(claim in lowered_paper for claim in unsupported_runtime_claims):
        raise RuntimeError("MR paper contains an unsupported method, independence, code, or funding claim")
    for result in results:
        for label, metadata in (
            ("exposure", result.exposure_metadata),
            ("outcome", result.outcome_metadata),
        ):
            source_type = getattr(result, f"{label}_source_type", "opengwas")
            if getattr(source_type, "value", source_type) == "local_file":
                _validate_local_metadata(metadata, paper, label)
                continue
            if getattr(source_type, "value", source_type) == "gwas_catalog":
                _validate_catalog_metadata(metadata, paper, label)
                continue
            required = ("gwas_id", "trait", "sample_size", "population", "year")
            missing = [key for key in required if metadata.get(key) in (None, "")]
            if missing:
                raise RuntimeError(
                    f"MR {label} metadata is incomplete: {', '.join(missing)}"
                )
            sample_size = int(metadata["sample_size"])
            if str(sample_size) not in paper and f"{sample_size:,}" not in paper:
                raise RuntimeError(f"MR paper omitted authoritative {label} sample size")
            if str(metadata["gwas_id"]) not in paper:
                raise RuntimeError(f"MR paper omitted authoritative {label} GWAS ID")
        if any(item.q_pval < 0.05 for item in result.heterogeneity):
            if "异质" not in paper and "heterogeneity" not in paper.casefold():
                raise RuntimeError("MR paper omitted significant heterogeneity")
        if result.pleiotropy and result.pleiotropy.pval < 0.05:
            if "多效" not in paper and "pleiotropy" not in paper.casefold():
                raise RuntimeError("MR paper omitted significant directional pleiotropy")
            # The word alone was satisfied by the sentence that denies it. These
            # are this generator's own two sentences, not open prose patterns.
            denials = (
                "未检出显著方向性多效性",
                "no significant directional pleiotropy was detected",
            )
            if any(denial in lowered_paper for denial in denials):
                raise RuntimeError(
                    "MR paper denied directional pleiotropy while the Egger intercept was significant"
                )
        if result.sample_overlap_warning:
            unsupported_overlap_claims = (
                "两个数据集在样本构成上不存在重叠",
                "确认两个gwas队列不重叠",
                "confirmed non-overlapping cohorts",
            )
            if any(claim in lowered_paper for claim in unsupported_overlap_claims):
                raise RuntimeError("MR paper made an unsupported non-overlap claim")
        # A sensitivity analysis that did not run must not be written up as a
        # clean result. Each of these has a value only when the analysis produced
        # one, so an absent value plus a reassuring sentence is a fabrication.
        unavailable_tests = (
            (result.presso_global_pval, r"MR-PRESSO", "MR-PRESSO global test"),
            (result.radial_pval, r"(?:radial(?:[ -]?MR)?|径向)", "radial MR test"),
            (
                result.conmix_pval,
                r"(?:contamination[ -]?mixture|conmix|污染混合)",
                "contamination-mixture test",
            ),
        )
        # Stay inside one sentence, but a period that belongs to a number is not
        # a sentence end: excluding "." outright let "p = 0.31, no evidence of
        # outliers" past the check, which is the exact sentence being guarded.
        within_sentence = r"(?:(?!\.[\s　])[^\n。])"
        for value, token, label in unavailable_tests:
            if value is not None:
                continue
            if re.search(
                rf"{token}{within_sentence}{{0,80}}(?:未发现|无证据|no evidence|negative)",
                paper,
                flags=re.IGNORECASE,
            ):
                raise RuntimeError(f"MR paper treated an unavailable {label} as negative")


def _copy_release_artifacts(output_dir: Path, state, results: list, *, include_reports: bool = True) -> list[str]:
    """Copy the real analysis package out of the temporary runtime directory.

    Only known report/data/figure formats are published.  Paths in the
    structured result are rewritten to output-relative paths so provenance does
    not point at a disposable macOS temporary directory.
    """
    copied: list[str] = []
    runtime_dir = Path(state.output_dir).resolve() if state.output_dir else None
    if include_reports and runtime_dir and runtime_dir.is_dir():
        for name in ("paper.docx", "mr_report.pdf", "paper.txt"):
            source = runtime_dir / name
            if source.is_file() and not source.is_symlink() and source.stat().st_size <= 50_000_000:
                target_name = {
                    "paper.docx": "mendelian-randomization-report.docx",
                    "mr_report.pdf": "mendelian-randomization-report.pdf",
                    "paper.txt": "mendelian-randomization-report.txt",
                }[name]
                shutil.copy2(source, output_dir / target_name)
                copied.append(target_name)

    allowed_suffixes = {".csv", ".json", ".png", ".pdf"}
    numerical_modules = {"mr_results.csv": "primaryEstimate", "heterogeneity.csv": "heterogeneity", "pleiotropy.csv": "pleiotropy",
                         "steiger.csv": "steiger", "mrpresso.csv": "presso", "radial.csv": "radial", "conmix.csv": "conmix", "f_statistics.csv": "instrumentStrength",
                         "selected-source-rows.csv": "selectedSourceRows", "harmonised-rows.csv": "harmonisedRows",
                         "mr_summary.json": "summary", "instrument-selection.json": "instrumentSelection", "harmonisation.json": "harmonisation",
                         "mr_error.json": "analysisError"}
    for index, result in enumerate(results, start=1):
        raw = Path(result.raw_data_path).resolve() if result.raw_data_path else None
        plot_checks = diagnostic_plot_checks(result)
        published_sources = set()
        pair_name = re.sub(
            r"[^A-Za-z0-9._-]+", "-", f"{index}-{result.exposure_id}-{result.outcome_id}"
        ).strip("-")
        target_dir = output_dir / "analysis-data" / pair_name
        if raw and raw.is_dir():
            target_dir.mkdir(parents=True, exist_ok=True)
            for source in sorted(raw.iterdir()):
                module = numerical_modules.get(source.name)
                if module and result.module_status.get(module, {}).get("status") == "unavailable":
                    continue
                diagnostic = diagnostic_artifact_name(source)
                if diagnostic and plot_checks[diagnostic]["status"] != "ok":
                    continue
                if (
                    source.is_file()
                    and not source.is_symlink()
                    and source.suffix.casefold() in allowed_suffixes
                    and source.stat().st_size <= 50_000_000
                ):
                    target = target_dir / source.name
                    if source.resolve() != target.resolve():
                        shutil.copy2(source, target)
                    copied.append(target.relative_to(output_dir).as_posix())
                    published_sources.add(source)
            copied.extend(
                path.relative_to(output_dir).as_posix()
                for path in copy_replay_package(raw / "replay", target_dir / "replay")
            )
            result.raw_data_path = Path("analysis-data") / pair_name
        rewritten_plots = {}
        for label, path in result.plots.items():
            source = Path(path)
            target = target_dir / source.name
            if source.resolve() in published_sources and target.is_file():
                rewritten_plots[label] = target.relative_to(output_dir)
        result.plots = rewritten_plots
    return copied


def run(
    request_path: Path,
    output_dir: Path,
    *,
    input_authority: dict | None = None,
    output_directory_fd: int | None = None,
) -> int:
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        request = json.loads(request_path.read_text(encoding="utf-8"))
        exposure = str(request.get("exposure") or "").strip()
        outcome = str(request.get("outcome") or "").strip()
        if not exposure or not outcome:
            raise ValueError("exposure and outcome are required")

        language = str(request.get("outputLanguage") or "zh")
        with tempfile.TemporaryDirectory(prefix="evimed-mr-inputs-") as temporary:
            open_record = None
            if open_catalog_pair(request):
                # Both studies are read from the open GWAS Catalog: no token.
                sources, open_record = open_catalog_sources(
                    request,
                    output_dir,
                    Path(temporary),
                    authority=input_authority,
                    output_directory_fd=output_directory_fd,
                )
                provenance = {}
            else:
                sources, provenance = runner_sources(
                    request,
                    output_dir,
                    Path(temporary),
                    authority=input_authority,
                    output_directory_fd=output_directory_fd,
                )
            repository_metadata = remote_metadata(sources) if sources else {}
            from mr_agent.core.engine import MRAgent

            agent = MRAgent(language=language)
            agent.state.slots.exposure = exposure
            agent.state.slots.outcome = outcome
            agent.state.slots.bidirectional = request.get("analysisDirection") == "bidirectional"
            for role, source in sources.items():
                setattr(agent.state.slots, f"{role}_source", source)  # also reverse_exposure / reverse_outcome
            token = os.environ.get("OPENGWAS_JWT", "").strip()
            if token:
                agent.state.slots.gwas_token = token
            analysis_message = agent._run_analysis()
        for role, source in sources.items():
            if open_record is not None:
                source.file_path = f"inputs/{OPEN_INPUT_NAMES[role]}"
            elif source.is_local():
                source.file_path = f"inputs/{role}.csv"
        valid_results = [
            result for result in agent.state.analysis_results if result.n_instruments > 0
        ]
        if not valid_results:
            _copy_release_artifacts(output_dir, agent.state, agent.state.analysis_results, include_reports=False)
            detail = agent.state.errors[-1] if agent.state.errors else analysis_message
            # A refused or unreachable source is not "no instruments found".
            source_code = str(getattr(agent.state, "error_code", "") or "")
            failure = RuntimeError(
                ("MR source unavailable (%s): %s" % (source_code, detail))
                if source_code else
                ("MR analysis produced no valid instruments: %s" % detail)
            )
            failure.code = source_code or _analysis_failure_code(agent.state.analysis_results) or "mr_no_instruments"
            raise failure
        if provenance:
            bind_result_provenance(valid_results, provenance, request)
            if repository_metadata:
                bind_remote_metadata(valid_results, repository_metadata)
        if open_record is not None:
            bind_open_metadata(valid_results, open_record, request)
        try:
            require_report_ready(valid_results)
        except MRDeliveryError as error:
            if provenance:
                verify_published_inputs(request, output_dir, provenance, output_directory_fd=output_directory_fd)
            modules = _module_ledger(valid_results, agent.state.slots.bidirectional, _source_notes_of(agent.state))
            modules[error.module] = _module("failed", error.code, fatal=True)
            copied = _copy_release_artifacts(output_dir, agent.state, valid_results, include_reports=False)
            analysis_path = output_dir / "mendelian-randomization-run.json"
            analysis_path.write_text(json.dumps(
                [result.model_dump(mode="json") for result in valid_results], ensure_ascii=False, indent=2,
            ), encoding="utf-8")
            _write_result(output_dir, {
                "status": "failed", "errorCode": error.code, "error": str(error),
                "modules": modules, "degraded": True, "diagnosticOnly": True,
                "failureDiagnostics": interpretation_diagnostics(valid_results),
                "artifacts": [analysis_path.name, *copied],
            })
            return 1
        agent._run_paper_generation()
        # Said where the methods list the data sources: an optional source that
        # was not used (and what stood in for it) is part of what the paper rests on.
        unused = _source_notes_of(agent.state)
        stated = source_notes.sentence(unused, language)
        if stated:
            methods = str(agent.state.paper_sections.get("methods") or "").rstrip()
            agent.state.paper_sections["methods"] = f"{methods}\n\n{stated}".strip()
        paper = _paper_markdown(agent.state.paper_sections, exposure, outcome)
        if len(paper.strip()) < 500:
            raise RuntimeError("MR paper generation produced an incomplete manuscript")
        _validate_release(paper, valid_results)
        if provenance:
            verify_published_inputs(
                request, output_dir, provenance, output_directory_fd=output_directory_fd
            )
        report_path = output_dir / "mendelian-randomization-report.md"
        report_path.write_text(paper, encoding="utf-8")
        modules = _module_ledger(valid_results, agent.state.slots.bidirectional, unused)
        copied_artifacts = _copy_release_artifacts(output_dir, agent.state, valid_results)
        if provenance:
            copied_artifacts.extend(
                [
                    MANIFEST_NAME,
                    *[
                        f"inputs/{role}.csv"
                        for role, source in sources.items()
                        if source.is_local()
                    ],
                ]
            )
        if open_record is not None:
            copied_artifacts.extend(
                [MANIFEST_NAME, OPEN_PROVENANCE_NAME, *[f"inputs/{OPEN_INPUT_NAMES[role]}" for role in sources]]
            )
        analysis_path = output_dir / "mendelian-randomization-run.json"
        analysis_path.write_text(
            json.dumps(
                [result.model_dump(mode="json") for result in valid_results],
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        _write_result(
            output_dir,
            {
                "status": "succeeded",
                "exposure": exposure,
                "outcome": outcome,
                "analysisPairs": len(valid_results),
                "instruments": sum(result.n_instruments for result in valid_results),
                "report": report_path.name,
                "artifacts": [report_path.name, analysis_path.name, *copied_artifacts],
                "modules": modules,
                "degraded": _degraded(modules),
                # Which optional source was not used, and why (not_configured /
                # refused / unreachable), beside the sentence in the methods.
                **({"sourcesNotUsed": [
                    {key: note[key] for key in ("source", "label", "status") if key in note}
                    | ({"fallback": note["fallback"]} if note.get("fallback") else {})
                    for note in unused
                ]} if unused else {}),
            },
        )
        return 0
    except MRInputError as error:
        modules = _failure_ledger(error.code)
        _write_result(
            output_dir,
            {
                "status": "failed", "errorCode": error.code, "error": str(error),
                "modules": modules, "degraded": True,
            },
        )
        return 1
    except Exception as error:
        if "agent" in locals() and agent.state.analysis_results:
            try:
                _copy_release_artifacts(output_dir, agent.state, agent.state.analysis_results, include_reports=False)
            except (OSError, ValueError):
                pass
        traceback.print_exc()
        code = str(getattr(error, "code", "") or "")
        failure = {"status": "failed", "error": str(error)}
        if code:
            failure["errorCode"] = code
        failure["modules"] = _failure_ledger(code)
        failure["degraded"] = True
        _write_result(output_dir, failure)
        return 1


def finalize_existing(request_path: Path, output_dir: Path) -> int:
    """Re-finalize a completed real run after release-grounding upgrades."""
    try:
        from mr_agent.models import MRAnalysisResult, SessionState
        from mr_agent.output.report import generate_pdf_report
        from mr_agent.paper.generator import PaperGenerator

        request = json.loads(request_path.read_text(encoding="utf-8"))
        result_path = output_dir / "mendelian-randomization-run.json"
        report_path = output_dir / "mendelian-randomization-report.md"
        results = [MRAnalysisResult.model_validate(item) for item in json.loads(result_path.read_text(encoding="utf-8"))]
        state = SessionState(analysis_results=results)
        state.slots.exposure = str(request.get("exposure") or "")
        state.slots.outcome = str(request.get("outcome") or "")
        state.slots.bidirectional = request.get("analysisDirection") == "bidirectional"
        for result in results:
            if result.raw_data_path:
                raw = Path(result.raw_data_path)
                result.raw_data_path = raw if raw.is_absolute() else (output_dir / raw).resolve()
            result.plots = {
                label: path if Path(path).is_absolute() else (output_dir / Path(path)).resolve()
                for label, path in result.plots.items()
            }
        require_report_ready(results)
        generator = PaperGenerator(object(), state, language=str(request.get("outputLanguage") or "zh"))
        sections = _parse_paper_markdown(report_path.read_text(encoding="utf-8"))
        sections = generator._enforce_structured_grounding(sections)
        state.paper_sections = sections
        paper = _paper_markdown(sections, state.slots.exposure, state.slots.outcome)
        _validate_release(paper, results)
        report_path.write_text(paper, encoding="utf-8")
        with tempfile.TemporaryDirectory(prefix="evimed-mr-finalize-") as temporary:
            state.output_dir = Path(temporary)
            generator.save_paper(state.output_dir)
            generator.save_paper_docx(state.output_dir)
            generate_pdf_report(state, state.output_dir)
            modules = _module_ledger(results, state.slots.bidirectional)
            copied = _copy_release_artifacts(output_dir, state, results)
        result_path.write_text(
            json.dumps([result.model_dump(mode="json") for result in results], ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        _write_result(output_dir, {
            "status": "succeeded",
            "exposure": state.slots.exposure,
            "outcome": state.slots.outcome,
            "analysisPairs": len(results),
            "instruments": sum(result.n_instruments for result in results),
            "report": report_path.name,
            "artifacts": [report_path.name, result_path.name, *copied],
            "refinalized": True,
            "modules": modules,
            "degraded": _degraded(modules),
        })
        return 0
    except Exception as error:
        traceback.print_exc()
        code = str(getattr(error, "code", "") or "")
        _write_result(output_dir, {"status": "failed", "error": str(error),
            "errorCode": code or "mr_finalize_failed", "modules": _failure_ledger(code), "degraded": True})
        return 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--finalize-existing", action="store_true")
    parser.add_argument("--input-authority-fd", type=int)
    parser.add_argument("--working-directory-fd", type=int)
    args = parser.parse_args()
    if args.working_directory_fd is not None:
        if not stat.S_ISDIR(os.fstat(args.working_directory_fd).st_mode):
            raise ValueError("Invalid MR execution directory descriptor.")
        os.fchdir(args.working_directory_fd)
    authority = None
    if args.input_authority_fd is not None:
        if not stat.S_ISFIFO(os.fstat(args.input_authority_fd).st_mode):
            raise ValueError("MR authority must arrive through the worker pipe.")
        with os.fdopen(args.input_authority_fd, "rb") as channel:
            payload = channel.read(64 * 1024 + 1)
        if len(payload) > 64 * 1024:
            raise ValueError("MR input authority exceeds its size limit.")
        authority = json.loads(payload)
    if args.finalize_existing:
        return finalize_existing(args.request, args.output_dir)
    return run(
        args.request, args.output_dir, input_authority=authority,
        output_directory_fd=args.working_directory_fd,
    )


if __name__ == "__main__":
    raise SystemExit(main())
