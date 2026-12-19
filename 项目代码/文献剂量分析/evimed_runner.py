"""Fixed-argument EviMed adapter for the bibliometric specialist."""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))


# Steps whose failure changes what the analysis means. These fail the run; they
# never appear as a degraded module with the job still reported as succeeded.
NON_DEGRADABLE_STEPS = ("searchStrategy", "citationSource")


def _provider_usage() -> dict | None:
    """What the job spent at the provider, for EviMed's usage ledger.

    Imported here, like the pipeline, so that an engine that cannot even be
    imported still writes the failure result it exists to write.
    """
    try:
        from bibliometric.llm import usage as provider_usage
    except Exception:  # noqa: BLE001 — the run's own failure is already the result
        return None
    return provider_usage.snapshot()


def _write_result(output_dir: Path, value: dict) -> None:
    # Travels with every outcome: a failed job's tokens were paid for too. The
    # adapter forwards it to EviMed's usage ledger.
    usage = _provider_usage()
    if usage is not None:
        value = {**value, "usage": usage}
    (output_dir / "result.json").write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _module(status: str, reason: str = "", *, fatal: bool = False) -> dict:
    entry: dict = {"status": status}
    if reason:
        entry["reason"] = reason
    if fatal:
        entry["fatal"] = True
    return entry


def _module_ledger(pipeline, report_written: bool) -> dict:
    """Per-step ledger for the specialist-job receipt.

    A step that was silently swallowed (a concept block dropped, a citation
    source unreachable) is named here with its reason, so the delivery gate can
    say which part of the analysis did not happen.
    """
    stats = getattr(pipeline, "stats", None) or {}
    strategy = getattr(pipeline, "search_strategy", None) or {}
    modules: dict[str, dict] = {}

    corpus = getattr(pipeline, "corpus", None) or {}
    if not corpus:
        modules["corpus"] = _module("skipped", "the search did not record how many records PubMed matched")
    else:
        problems = []
        if corpus["truncated"]:
            problems.append(
                f"analysed {corpus['analysed']:,} of {corpus['total_found']:,} records PubMed matched "
                f"(resource bound {corpus['max_records']:,}; sampling rule {corpus['sampling_rule']}); "
                "the year trend and every ranking describe the sample"
            )
        if corpus["fetch_failed_records"]:
            problems.append(f"{corpus['fetch_failed_records']:,} records were not obtained (EFetch failed after its retries)")
        modules["corpus"] = _module("degraded", "; ".join(problems)) if problems else _module("ok")

    if strategy.get("fallback_reason"):
        modules["searchStrategy"] = _module(
            "degraded",
            f"formal MeSH strategy returned no records; retried the raw topic "
            f"({strategy['fallback_reason']})",
        )
    else:
        modules["searchStrategy"] = _module("ok")

    coverage = stats.get("citation_coverage")
    if coverage is None:
        modules["citationSource"] = _module("skipped", "citation module was not requested")
    else:
        unavailable = coverage.get("sources_unavailable") or {}
        detail = "; ".join(f"{name}: {reason}" for name, reason in sorted(unavailable.items()))
        observed, total = coverage.get("observed", 0), coverage.get("total", 0)
        if observed == 0:
            modules["citationSource"] = _module(
                "failed",
                f"no citation source answered for any of {total} articles"
                + (f" ({detail})" if detail else ""),
                fatal=True,
            )
        elif observed < total:
            modules["citationSource"] = _module(
                "degraded",
                f"citations observed for {observed}/{total} articles"
                + (f"; {detail}" if detail else ""),
            )
        else:
            modules["citationSource"] = _module("ok")

    check = _read_json(Path(getattr(pipeline, "output_dir", "")) / "data" / "narrative_number_check.json") \
        if getattr(pipeline, "output_dir", None) else None
    if check is not None:
        unresolved = len(check.get("unresolved", []))
        if unresolved:
            modules["narrativeNumbers"] = _module(
                "degraded",
                f"{check['unsupported_sentences']} narrative sentences carried numbers that are not among the data values; "
                f"{check['rewritten']} were rewritten without them, {unresolved} remain as written",
            )
        else:
            modules["narrativeNumbers"] = _module("ok")

    generation = stats.get("narrative_generation")
    if isinstance(generation, dict) and generation.get("template_sections"):
        # Deterministic template text is shipped (the report is complete), but a
        # reader must not take it for model-written interpretation.
        reason = str(generation.get("reason") or "").strip()
        modules["narrative"] = _module(
            "degraded",
            f"{len(generation['template_sections'])} of {len(generation.get('model_sections', [])) + len(generation['template_sections'])} "
            f"narrative sections are deterministic templates, not model text ({', '.join(generation['template_sections'])})"
            + (f"; model call: {reason}" if reason else ""),
        )
    elif isinstance(generation, dict):
        modules["narrative"] = _module("ok")

    modules["report"] = _module("ok") if report_written else _module(
        "failed", "the pipeline did not create a usable report", fatal=True
    )
    return modules


def _read_json(path: Path) -> dict | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def _degraded(modules: dict) -> bool:
    return any(entry["status"] in {"degraded", "failed"} for entry in modules.values())


def _fatal_step(modules: dict) -> tuple[str, dict] | None:
    for name, entry in modules.items():
        if entry.get("fatal"):
            return name, entry
    return None


def _no_records(pipeline, topic: str) -> RuntimeError:
    """A search that found nothing is a named outcome with what was searched.

    Never a missing report, and never a landscape of an empty set.
    """
    meta = getattr(pipeline, "search_meta", None) or {}
    strategy = getattr(pipeline, "search_strategy", None) or {}
    searched = {
        "formalQuery": strategy.get("formal_query", ""),
        "fallbackQuery": strategy.get("fallback_query", ""),
        "dateFrom": getattr(pipeline, "date_from", ""),
        "dateTo": getattr(pipeline, "date_to", ""),
        "totalFound": meta.get("total_found"),
        "retrieved": meta.get("retrieved"),
    }
    if meta.get("total_found"):
        message = (
            f"PubMed matched {meta['total_found']:,} records for '{topic}' but none was usable "
            "after the records were read and cleaned"
        )
    else:
        message = (
            f"PubMed matched 0 records for '{topic}' (query: {searched['formalQuery'] or topic}"
            + (f"; the raw topic was also tried: {searched['fallbackQuery']}" if searched["fallbackQuery"] else "")
            + "); broaden the topic or the date range"
        )
    failure = RuntimeError(message)
    failure.code = "bibliometric_no_records"
    failure.detail = {"searched": searched}
    return failure


def run(request_path: Path, output_dir: Path) -> int:
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        request = json.loads(request_path.read_text(encoding="utf-8"))
        topic = str(request.get("topic") or "").strip()
        if not topic:
            raise ValueError("topic is required")
        date_from = str(request.get("dateFrom") or "").strip()
        date_to = str(request.get("dateTo") or "").strip()
        output_language = str(request.get("outputLanguage") or "zh").strip().lower()
        if output_language not in {"zh", "en"}:
            raise ValueError("outputLanguage must be zh or en")
        # 0 = the deployment's resource bound (Config.max_records, MAX_RECORDS).
        max_records = int(request.get("maxRecords") or 0)
        if max_records and not 20 <= max_records <= 5000:
            raise ValueError("maxRecords must be between 20 and 5000")

        from bibliometric.config import load_config
        from bibliometric.pipeline import AnalysisPipeline

        config = load_config(output_dir=str(output_dir))
        pipeline = AnalysisPipeline(
            config=config,
            query=topic,
            date_from=date_from,
            date_to=date_to,
            max_records=max_records,
            modules="all",
            lang=output_language,
        )
        pipeline.run()
        if not pipeline.articles:
            raise _no_records(pipeline, topic)
        report = output_dir / "report.md"
        report_written = report.is_file() and report.stat().st_size >= 100
        modules = _module_ledger(pipeline, report_written)
        fatal = _fatal_step(modules)
        if fatal is not None:
            name, entry = fatal
            failure = RuntimeError(f"bibliometric step {name} failed: {entry.get('reason', '')}")
            failure.code = (
                "citation_source_unavailable" if name == "citationSource"
                else "bibliometric_report_missing" if name == "report"
                else "bibliometric_step_failed"
            )
            failure.modules = modules
            raise failure
        result = {
            "status": "succeeded",
            "topic": topic,
            "records": len(pipeline.articles),
            "corpus": getattr(pipeline, "corpus", None) or None,
            "report": report.name,
            "modules": modules,
            "degraded": _degraded(modules),
        }
        methods = getattr(pipeline, "methods", None)
        if methods:
            result["methods"] = methods
        coverage = (getattr(pipeline, "stats", None) or {}).get("citation_coverage")
        if coverage is not None:
            result["citationCoverage"] = coverage
            # Which source was not used, and why (not_configured / refused /
            # unreachable): in the result as well as in the report's own list of
            # citation sources, never only in the log.
            from bibliometric.analysis.citations import sources_not_used

            unused = sources_not_used(coverage)
            if unused:
                result["sourcesNotUsed"] = unused
        _write_result(output_dir, result)
        return 0
    except Exception as error:
        traceback.print_exc()
        failure = {"status": "failed", "error": str(error)}
        code = getattr(error, "code", "")
        if code:
            failure["errorCode"] = code
            labels = getattr(error, "labels", None)
            if labels:
                failure["errorDetail"] = {"unresolvedConcepts": list(labels)}
            elif getattr(error, "detail", None):
                failure["errorDetail"] = error.detail
        modules = getattr(error, "modules", None)
        if modules is None and code == "concept_block_unresolved":
            modules = {
                "searchStrategy": _module("failed", str(error), fatal=True),
            }
        if modules is not None:
            failure["modules"] = modules
            failure["degraded"] = _degraded(modules)
        _write_result(output_dir, failure)
        return 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()
    return run(args.request, args.output_dir)


if __name__ == "__main__":
    raise SystemExit(main())
