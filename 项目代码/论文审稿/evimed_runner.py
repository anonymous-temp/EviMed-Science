"""Fixed-argument EviMed adapter for the peer-review specialist."""

from __future__ import annotations

import argparse
import asyncio
import json
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FAILURE_MARKERS = (
    "由于技术原因",
    "建议人工复核",
    "待评估",
    "待生成",
)


def _provider_usage() -> dict | None:
    """What the job spent at the provider, for EviMed's usage ledger.

    Imported here, like the orchestrator, so that an engine that cannot even be
    imported still writes the failure result it exists to write.
    """
    try:
        from src.services import llm_usage as provider_usage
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


def _notes(result) -> dict:
    notes = getattr(result, "review_notes", None)
    return notes if isinstance(notes, dict) else {}


def _document_parse_entry(parse: dict) -> dict:
    """What the parser read: pages with no text layer are named, never silent."""
    blank = list(parse.get("pages_without_text") or [])
    pages = int(parse.get("page_count") or 0)
    if blank:
        return _module(
            "degraded",
            f"{len(blank)} of {pages} pages have no text layer and were not read "
            f"(pages {', '.join(str(n) for n in blank[:20])}"
            f"{'…' if len(blank) > 20 else ''}); tables_found={parse.get('tables_found', 0)}; "
            "items that depend on those pages may be reported as missing",
        )
    if parse.get("parse_method") == "pypdf":
        return _module(
            "ok",
            f"text layer of {pages} pages read; tables are read as text only (tables_found={parse.get('tables_found', 0)})",
        )
    return _module("ok")


def _module_ledger(result) -> dict:
    """Per-step ledger for the specialist-job receipt.

    Parsing and rubric evaluation change what the review means and fail the run;
    quote verification and the statistical pass may degrade, but only into this
    ledger.
    """
    meta = getattr(result, "meta_review", None)
    notes = _notes(result)
    modules: dict[str, dict] = {"documentParse": _document_parse_entry(notes.get("parse") or {})}

    rubrics = list(getattr(result, "rubrics_used", None) or [])
    checklists = notes.get("checklists") or []
    failed_items = sum(int(row.get("items_failed") or 0) for row in checklists)
    rubric_failures = notes.get("rubric_failures") or {}
    if not rubrics:
        modules["rubricEvaluation"] = _module("failed", "no reporting checklist was applied", fatal=True)
    elif rubric_failures or failed_items:
        parts = [f"{name}: {reason}" for name, reason in rubric_failures.items()]
        if failed_items:
            parts.append(f"{failed_items} checklist items could not be evaluated")
        modules["rubricEvaluation"] = _module("degraded", "; ".join(parts))
    else:
        modules["rubricEvaluation"] = _module("ok")

    verification = dict(getattr(meta, "quote_verification", None) or {}) if meta else {}
    if not verification:
        modules["quoteVerification"] = _module(
            "skipped", "no findings carried quotes to verify"
        )
    elif verification.get("quotes_dropped") or verification.get("issues_demoted"):
        modules["quoteVerification"] = _module(
            "degraded",
            f"{verification.get('quotes_dropped', 0)} of "
            f"{verification.get('quotes_checked', 0)} quotes could not be located in "
            f"the manuscript; {verification.get('issues_demoted', 0)} findings demoted",
        )
    else:
        modules["quoteVerification"] = _module("ok")

    selection = notes.get("selection") or {}
    rejected = list(getattr(meta, "rejected_rubrics", None) or []) if meta else []
    selection_problems = [
        f"{item.get('rubric', '?')}: {item.get('reason', 'rejected')}"
        for item in rejected if isinstance(item, dict)
    ]
    selection_problems += [
        f"requested {item.get('rubric', '?')}: {item.get('reason', 'rejected')}"
        for item in selection.get("rejected_requests") or []
    ]
    if selection.get("status") == "degraded":
        selection_problems.insert(0, selection.get("reason") or "the checklist selector failed")
    if selection_problems:
        modules["rubricSelection"] = _module("degraded", "; ".join(selection_problems))
    elif selection:
        modules["rubricSelection"] = _module("ok", selection.get("reason", ""))

    accounting = dict(getattr(meta, "findings_accounting", None) or {}) if meta else {}
    if accounting.get("unparsed") or accounting.get("unevaluated"):
        modules["findingsAccounting"] = _module(
            "degraded",
            f"{len(accounting.get('unparsed') or [])} findings the review model wrote could not be "
            f"parsed; {accounting.get('unevaluated', 0)} checklist items were not evaluated",
        )

    stat = notes.get("statistical") or {}
    if stat.get("status") == "degraded":
        modules["statisticalReview"] = _module(
            "degraded",
            f"{stat.get('chunks_failed', 0)} of {stat.get('chunks', 0)} passages failed "
            f"({stat.get('chars_read', 0)} of {stat.get('chars_total', 0)} characters read): {stat.get('reason', '')}",
        )
    elif stat.get("status") == "skipped":
        modules["statisticalReview"] = _module("skipped", stat.get("reason", ""))
    elif stat:
        modules["statisticalReview"] = _module(
            "ok", f"{stat.get('chars_read', 0)} of {stat.get('chars_total', 0)} characters read"
        )

    if notes.get("cognitive_error"):
        modules["cognitiveReview"] = _module("degraded", notes["cognitive_error"])

    context = (notes.get("analysis_context") or {}).get("status")
    if context == "failed":
        modules["studyTypeDetection"] = _module("degraded", notes["analysis_context"].get("reason", ""))

    # No statistic in the manuscript is recomputed; the reviewer only reads them.
    modules["statisticalRecomputation"] = _module(
        "skipped", "this engine does not recompute reported statistics"
    )
    return modules


def _degraded(modules: dict) -> bool:
    return any(entry["status"] in {"degraded", "failed"} for entry in modules.values())


def _issue_count(result) -> int:
    meta = getattr(result, "meta_review", None)
    if meta is None:
        return 0
    return len(meta.fatal_issues) + len(meta.major_issues) + len(meta.minor_issues)


_HEADINGS = {
    "zh": {
        "overall": "总体评价", "strengths": "主要优点", "critical": "修改意见",
        "minor": "次要建议", "recommendation": "推荐意见", "findings": "问题清单",
        "basis": "审稿依据", "coverage": "清单逐条结果",
        "no_strengths": "未识别到可由手稿原文充分支持的明确优势。",
        "no_critical": "未发现关键问题。",
        "critical_missing": "核查后的问题未能生成叙述文本。",
        "no_minor": "未识别到独立于上述关键问题之外、且有充分证据支持的次要建议。",
        "no_recommendation": "本次运行未能生成推荐意见，报告不附默认结论。",
        "not_located": "未定位（稿件解析文本中找不到可核对的引文）",
        "located": "位置", "quote": "原文引文",
        "severity": {"fatal": "致命", "major": "主要", "minor": "次要"},
    },
    "en": {
        "overall": "Overall evaluation", "strengths": "Key strengths", "critical": "Critical issues",
        "minor": "Minor suggestions", "recommendation": "Recommendation", "findings": "Findings",
        "basis": "Review basis", "coverage": "Checklist coverage",
        "no_strengths": "No clear strength could be supported by the manuscript text.",
        "no_critical": "No critical issues were found.",
        "critical_missing": "The verified issues could not be written up as text.",
        "no_minor": "No further minor suggestion is supported by the evidence.",
        "no_recommendation": "No recommendation could be generated in this run; the report carries no default verdict.",
        "not_located": "not located (no quotable passage found in the parsed manuscript)",
        "located": "Location", "quote": "Quoted passage",
        "severity": {"fatal": "Fatal", "major": "Major", "minor": "Minor"},
    },
}


def _words(result) -> dict:
    return _HEADINGS["en" if str(getattr(result, "language", "zh")).startswith("en") else "zh"]


def _all_issues(result) -> list:
    meta = getattr(result, "meta_review", None)
    if meta is None:
        return []
    return list(meta.fatal_issues) + list(meta.major_issues) + list(meta.minor_issues)


def _coverage_table(result) -> str:
    """Per-item coverage, so a review with no findings is still a deliverable.

    Without it, "no critical issues" is indistinguishable from "the checklist was
    never applied", which is why the report used to need findings to look real.
    """
    rows = ["| Checklist | Item | Verdict |", "|---|---|---|"]
    counted = 0
    for rubric_name, blocks in (getattr(result, "rubric_results", None) or {}).items():
        for block in blocks or []:
            for item in getattr(block, "results", []) or []:
                verdict = getattr(item.verdict, "value", item.verdict)
                item_id = getattr(item, "item_id", "") or getattr(item, "rubric_item_id", "")
                rows.append(f"| {rubric_name} | {item_id} | {verdict} |")
                counted += 1
    if not counted:
        return ""
    return f"## {_words(result)['coverage']}\n\n" + "\n".join(rows)


def _findings_section(result) -> str:
    """Every reported finding with where it is: a located quote, or "not located".

    The counts in the heading are recomputed from the items listed.
    """
    issues = _all_issues(result)
    if not issues:
        return ""
    words = _words(result)
    lines = [f"## {words['findings']} ({len(issues)})", ""]
    for number, issue in enumerate(issues, 1):
        label = words["severity"].get(issue.severity, issue.severity)
        located = getattr(issue, "location_status", "") == "located"
        lines.append(f"{number}. **[{label}] {issue.title}**")
        if located:
            where = (issue.location_in_paper or "").strip()
            quote = next((q for q in issue.evidence_quotes if str(q).strip()), "")
            lines.append(f"   - {words['located']}: {where}".rstrip(": ").rstrip())
            lines.append(f"   - {words['quote']}: “{quote}”")
        else:
            lines.append(f"   - {words['located']}: {words['not_located']}")
    return "\n".join(lines)


def _basis_section(result) -> str:
    """Which checklists were applied, how many findings each outcome has, what was read."""
    notes = _notes(result)
    meta = getattr(result, "meta_review", None)
    zh = _words(result) is _HEADINGS["zh"]
    lines = [f"## {_words(result)['basis']}", ""]
    checklists = notes.get("checklists") or []
    if checklists:
        names = "; ".join(f"{row['name']} ({row['id']}, {row['items']})" for row in checklists)
        lines.append(("适用清单：" if zh else "Checklists applied: ") + names)
    accounting = dict(getattr(meta, "findings_accounting", None) or {}) if meta else {}
    if accounting.get("candidates") is not None:
        if zh:
            lines.append(
                f"需要关注的清单条目 {accounting['candidates']} 条：已写入问题清单 {accounting['reported']} 条"
                f"（其中 {accounting.get('carried_over', 0)} 条审稿模型未交代、原样带入），"
                f"审稿模型自行撤回并写明理由 {accounting['withdrawn']} 条。"
            )
        else:
            lines.append(
                f"{accounting['candidates']} checklist items needed attention: {accounting['reported']} are in the findings "
                f"({accounting.get('carried_over', 0)} carried over as judged because the review model did not account for them), "
                f"{accounting['withdrawn']} were withdrawn by the review model with a stated reason."
            )
        for entry in (getattr(meta, "hallucination_rejected", None) or []):
            if isinstance(entry, dict) and (entry.get("rejection_reason") or entry.get("reason")):
                claim = entry.get("original_claim", "")
                reason = entry.get("rejection_reason") or entry.get("reason")
                found = {"found": "引文已在稿件中找到", "not_found": "引文未在稿件中找到", "no_quote": "未给引文"} if zh else \
                        {"found": "quote found in the manuscript", "not_found": "quote not found in the manuscript", "no_quote": "no quote given"}
                lines.append(f"- {'撤回' if zh else 'Withdrawn'}: {claim} — {reason} ({found.get(entry.get('quote_found'), '')})")
    parse = notes.get("parse") or {}
    if parse:
        blank = parse.get("pages_without_text") or []
        pages = parse.get("page_count")
        if zh:
            lines.append(
                f"稿件解析：{parse.get('parse_method', '')}，共 {pages or '?'} 页，无文字层页 {len(blank)} 页"
                f"，识别表格 {parse.get('tables_found', 0)} 个。"
            )
        else:
            lines.append(
                f"Parsing: {parse.get('parse_method', '')}, {pages or '?'} pages, {len(blank)} pages without a text layer, "
                f"{parse.get('tables_found', 0)} tables recognised."
            )
    stat = notes.get("statistical") or {}
    if stat:
        lines.append(
            (f"统计精查读取 {stat.get('chars_read', 0)} / {stat.get('chars_total', 0)} 字符。" if zh else
             f"Statistical pass read {stat.get('chars_read', 0)} of {stat.get('chars_total', 0)} characters.")
        )
    return "\n".join(lines) if len(lines) > 2 else ""


def _report_markdown(result) -> str:
    words = _words(result)
    narrative = result.narrative_report
    key_strengths = narrative.key_strengths_narrative.strip()
    minor_suggestions = narrative.minor_suggestions_narrative.strip()
    critical_issues = narrative.critical_issues_narrative.strip()
    recommendation = narrative.recommendation_narrative.strip()
    if not critical_issues:
        critical_issues = (
            words["no_critical"]
            if _issue_count(result) == 0
            else words["critical_missing"]
        )
    sections = [
        f"# {narrative.title or result.document_title}",
        f"## {words['overall']}\n\n" + narrative.overall_evaluation,
        f"## {words['strengths']}\n\n" + (key_strengths or words["no_strengths"]),
        f"## {words['critical']}\n\n" + critical_issues,
        f"## {words['minor']}\n\n" + (minor_suggestions or words["no_minor"]),
        f"## {words['recommendation']}\n\n" + (recommendation or words["no_recommendation"]),
    ]
    for extra in (_findings_section(result), _basis_section(result), _coverage_table(result)):
        if extra:
            sections.append(extra)
    return "\n\n".join(sections)


def _placeholder_reason(result) -> str:
    """Why this result is a failed pipeline pretending to be a report, or "".

    Report length is not evidence of anything: a manuscript with no critical
    findings has a short critical-issues section by definition, and rejecting
    that was what forced findings to be manufactured.
    """
    narrative = result.narrative_report
    narrative_text = "\n".join([
        narrative.overall_evaluation,
        narrative.key_strengths_narrative,
        narrative.critical_issues_narrative,
        narrative.minor_suggestions_narrative,
        narrative.recommendation_narrative,
    ])
    if result.document_title == "审稿失败":
        return "pipeline reported a failed review"
    if result.meta_review.confidence <= 0:
        return "meta review carries no confidence"
    for marker in FAILURE_MARKERS:
        if marker in result.meta_review.overall_assessment or marker in narrative_text:
            return f"report contains the failure placeholder {marker!r}"
    if len(narrative.overall_evaluation.strip()) < 30:
        return "overall evaluation is empty"
    return ""


PARTIAL_REPORT = "peer-review-partial.md"


class _PartialResult:
    """The checklist stage's output shaped like a result, so the ledger code reads it unchanged."""

    def __init__(self, partial: dict):
        self.review_notes = partial.get("review_notes") or {}
        self.rubrics_used = list((partial.get("rubric_results") or {}).keys())
        self.meta_review = None


def _write_partial(output_dir: Path, partial: dict, *, stage: str = "", error: str = "") -> Path:
    """Write the checklist verdicts as a labelled partial report (a projection, nothing generated)."""
    from src.services.partial_report import render_partial_markdown

    path = output_dir / PARTIAL_REPORT
    path.write_text(
        render_partial_markdown(partial, stage=stage or "unknown", error=error or "the review is still running",
                                language=partial.get("language", "zh")),
        encoding="utf-8",
    )
    return path


def _partial_outcome(incomplete, output_dir: Path, *, article_type: str, language: str) -> dict:
    """A review that stopped after the checklist stage ends as a degraded delivery, not as a loss.

    The report is the partial file; no recommendation, issue count or quote verification is claimed,
    because those are the stages that did not run.
    """
    partial = incomplete.partial
    reason = f"{type(incomplete.error).__name__}: {incomplete.error}"[:300]
    _write_partial(output_dir, partial, stage=incomplete.stage, error=reason)
    result = _PartialResult(partial)
    modules = _module_ledger(result)
    modules["quoteVerification"] = _module("skipped", f"the {incomplete.stage} stage failed before quotes were verified")
    modules["metaReview"] = _module("failed", f"stage {incomplete.stage} failed: {reason}; only the checklist verdicts are delivered")
    modules["narrative"] = _module("skipped", "not generated: an earlier stage failed")
    notes = result.review_notes
    return {
        "status": "succeeded",
        "partial": True,
        "partialStage": incomplete.stage,
        "modules": modules,
        "degraded": True,
        "title": partial.get("document_title"),
        "recommendation": None,
        "rubrics": result.rubrics_used,
        "checklists": notes.get("checklists", []),
        "declaredArticleType": article_type or None,
        "outputLanguage": language,
        "report": PARTIAL_REPORT,
        "issues": None,
        "findings": {},
        "quoteVerification": {},
        "error": reason,
    }


def _no_input(missing: str, detail: str, how: str, **extra) -> dict:
    """A run with nothing to review ends as this named outcome, never as a review of nothing."""
    return {
        "status": "no_input",
        "error": f"no_input: {detail} {how}",
        "missing": missing,
        "howToSupply": how,
        **extra,
    }


async def _review(request: dict, output_dir: Path) -> dict:
    raw_path = str(request.get("manuscript") or "").strip()
    if not raw_path:
        return _no_input(
            "manuscript", "no manuscript was given.",
            "Pass `manuscript` as the absolute path of a .pdf, .docx, .txt or .md file in the workspace.",
        )
    manuscript = Path(raw_path)
    if not manuscript.is_absolute() or not manuscript.is_file():
        raise ValueError("manuscript must be an existing managed file")
    article_type = str(request.get("articleType") or "").strip()
    language = "en" if str(request.get("outputLanguage") or "zh").lower().startswith("en") else "zh"
    requested = request.get("rubrics")
    if isinstance(requested, str):
        requested = [requested]

    from src.main_v2 import ReviewOrchestratorV2
    from src.services.document_parser import NoManuscriptText

    from src.main_v2 import ReviewIncomplete
    from src.utils import job_runtime

    orchestrator = ReviewOrchestratorV2(language=language)
    orchestrator.progress = lambda phase, percent, **counts: job_runtime.write_job_progress(
        phase, counts or None, percent=percent)

    def first_look(partial: dict) -> None:
        # The checklist verdicts are on disk before the later stages run: a reader (or a crash
        # report) has them even if the wall clock ends the job.
        _write_partial(output_dir, partial)
        job_runtime.write_job_progress("审稿清单逐条结果已可查看", {"checklists": len(partial["rubric_results"])},
                                       percent=60, first_look=PARTIAL_REPORT)

    orchestrator.on_partial = first_look
    try:
        result = await orchestrator.review_manuscript(
            str(manuscript),
            rubrics=requested,
            article_type=article_type,
            language=language,
        )
    except ReviewIncomplete as incomplete:
        return _partial_outcome(incomplete, output_dir, article_type=article_type, language=language)
    except NoManuscriptText as empty:
        return _no_input(
            "manuscript text", f"the file holds no readable text ({empty.detail}).",
            "Supply a text-based PDF, a .docx, or the parsed .md/.txt of the manuscript; "
            "a scanned PDF needs its text layer (OCR) first.",
            pagesTotal=empty.pages_total, pagesWithoutText=empty.pages_without_text,
        )
    reason = _placeholder_reason(result)
    if reason:
        raise RuntimeError(
            f"peer-review pipeline returned an invalid failure placeholder: {reason}"
        )
    report_path = output_dir / "peer-review-report.md"
    report_path.write_text(_report_markdown(result), encoding="utf-8")
    # The full report supersedes the checklist-only file written while the later stages ran.
    (output_dir / PARTIAL_REPORT).unlink(missing_ok=True)
    payload = result.model_dump(mode="json")
    (output_dir / "peer-review-run.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    meta = result.meta_review
    modules = _module_ledger(result)
    notes = _notes(result)
    return {
        "status": "succeeded",
        "modules": modules,
        "degraded": _degraded(modules),
        "title": result.document_title,
        "recommendation": meta.recommendation or None,
        "rubrics": list(result.rubrics_used),
        "checklists": notes.get("checklists", []),
        "declaredArticleType": article_type or None,
        "outputLanguage": language,
        "report": report_path.name,
        "issues": {
            "fatal": len(meta.fatal_issues),
            "major": len(meta.major_issues),
            "minor": len(meta.minor_issues),
        },
        "findings": {
            key: value for key, value in (getattr(meta, "findings_accounting", None) or {}).items()
            if key != "items"
        },
        "quoteVerification": getattr(meta, "quote_verification", {}) or {},
    }


def run(request_path: Path, output_dir: Path) -> int:
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        request = json.loads(request_path.read_text(encoding="utf-8"))
        result = asyncio.run(_review(request, output_dir))
        _write_result(output_dir, result)
        return 0 if result.get("status") == "succeeded" else 1
    except Exception as error:
        traceback.print_exc()
        _write_result(output_dir, {"status": "failed", "error": str(error)})
        return 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()
    return run(args.request, args.output_dir)


if __name__ == "__main__":
    raise SystemExit(main())
