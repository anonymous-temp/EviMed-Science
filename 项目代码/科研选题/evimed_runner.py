"""Fixed-argument EviMed adapter for the research-topic specialist."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import secrets
import sys
import traceback
from pathlib import Path
from types import SimpleNamespace
from config.language import set_output_language, titles
from config.settings import settings
from core.input_processor import InputValidator
from core.research_context import CONTEXT_FIELDS, render_research_context, validate_research_context
from core.research_portfolio import build_research_portfolio
from services import llm_usage as provider_usage

ROOT = Path(__file__).resolve().parent
#: Failures a later run of the same request can clear.
RETRYABLE_ERROR_CODES = frozenset({"pubmed_throttled", "pubmed_unavailable", "job_deadline_exceeded"})
#: What the report file of this path holds, said in the result: the capability writes the narrative itself.
REPORT_NOTE = (
    "research-topic-report.md is a structured digest built by code from the module outputs "
    "(summary, methods, each module's key findings, conclusion, references). The engine wrote "
    "no narrative chapters on this path."
)
# Marks the managed path so services/llm_service.py refuses its development stub.
os.environ["EVIMED_MANAGED_RUN"] = "1"


def _write_result(output_dir: Path, value: dict) -> None:
    # What the job spent at the provider travels with every outcome: a failed
    # job's tokens were paid for too. The adapter forwards it to EviMed's
    # usage ledger.
    value = {**value, "usage": provider_usage.snapshot()}
    (output_dir / "result.json").write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


#: Where the managed adapter reads this job's stage while it runs.
PROGRESS_ENV = "EVIMED_JOB_PROGRESS_FILE"
PROGRESS_INTERVAL_SECONDS = 5.0


def _write_progress(path: Path, stage: str, percent: int) -> None:
    payload = json.dumps(
        {"stage": " ".join(stage.split())[:200], "percent": max(0, min(100, int(percent)))},
        ensure_ascii=False,
    ).encode("utf-8")
    # A fresh name, never followed: the directory is inside the workspace.
    temporary = path.with_name(f".{path.name}.{secrets.token_hex(8)}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        os.write(descriptor, payload)
    finally:
        os.close(descriptor)
    os.replace(temporary, path)


async def _report_progress(task) -> None:
    """Publish the task's phase for the adapter polling this job from outside.

    The phase lives only in this process: without it a poller sees nothing
    between a job's start and its end, and a 21-minute retrieval under PubMed
    throttling looks the same as a dead job.
    """
    target = os.environ.get(PROGRESS_ENV, "").strip()
    if not target:
        return
    last = None
    while True:
        current = (str(task.current_phase or "").strip(), int(task.progress_percentage or 0))
        if current[0] and current != last:
            try:
                _write_progress(Path(target), *current)
            except OSError as error:
                print(f"progress not published: {error}", file=sys.stderr, flush=True)
                return
            last = current
        await asyncio.sleep(PROGRESS_INTERVAL_SECONDS)


def _dump_model(value):
    return value.model_dump(mode="json") if hasattr(value, "model_dump") else value


def _dump_evidence_record(record):
    value = _dump_model(record)
    return {
        **value,
        "publicationStatus": value.get("publication_status", "unknown"),
        "statusCheckedAt": value.get("status_checked_at"),
        "statusSource": value.get("status_source"),
        "statusNote": value.get("status_note"),
    }


def _module(status: str, reason: str = "", *, fatal: bool = False) -> dict:
    entry: dict = {"status": status}
    if reason:
        entry["reason"] = reason
    if fatal:
        entry["fatal"] = True
    return entry


def _module_ledger(completed, evidence_records, review: dict | None = None) -> dict:
    """Per-step ledger for the specialist-job receipt.

    ``review`` (``_release_review``) adds the ``report`` entry: ``degraded`` with the
    notices as its reasons when there are any; with only labels it stays ``ok`` and
    says how many values are listed for verification.

    Evidence retrieval and the six analysis modules change what the portfolio
    means, so a failed one fails the job (see the invalid-module check above).
    An empty internal-library response or a module that produced no candidates
    is recorded here instead of disappearing.
    """
    modules: dict[str, dict] = {}
    for module_id, output in (completed.module_outputs or {}).items():
        status = getattr(output, "status", "")
        reason = str(getattr(output, "error_message", "") or "")
        if status == "success":
            modules[module_id] = _module("ok")
        elif status == "skipped":
            modules[module_id] = _module("skipped", reason)
        else:
            modules[module_id] = _module("failed", reason or status, fatal=True)

    diagnostics = getattr(getattr(completed, "blueprint", None), "search_diagnostics", None)
    incomplete = bool(getattr(diagnostics, "retrieval_incomplete", False))
    if not evidence_records:
        modules["evidenceRetrieval"] = _module(
            "failed",
            diagnostics.retrieval_note() if incomplete else "no literature records were retrieved",
            fatal=True,
        )
    elif incomplete:
        # PubMed left sub-queries unanswered: the report is built on a partial
        # set and says so; the ledger names how many.
        modules["evidenceRetrieval"] = _module("degraded", diagnostics.retrieval_note())
    elif getattr(diagnostics, "status", "") == "low_recall":
        # A thin evidence base is delivered, and marked, not hidden.
        modules["evidenceRetrieval"] = _module("degraded", diagnostics.diagnosis)
    else:
        modules["evidenceRetrieval"] = _module("ok")
    if review is not None:
        notices = review["notices"]
        listed = sum(len(items) for items in review["labels"].values())
        if notices:
            codes = list(dict.fromkeys(notice["code"] for notice in notices))
            modules["report"] = _module("degraded", f"{len(notices)} notice(s): " + ", ".join(codes))
        elif listed:
            modules["report"] = _module("ok", f"{listed} item(s) listed for verification")
        else:
            modules["report"] = _module("ok")
    return modules


def _degraded(modules: dict) -> bool:
    return any(entry["status"] in {"degraded", "failed"} for entry in modules.values())


# --------------------------------------------------------------------------- release labels
#
# What the code can decide about generated prose is decided by format, and the
# answer is a label on the result, never a rewrite of the prose and never a
# reason to withhold it: how strongly a sentence claims something is the
# model's judgement (the evidence-wording rule in config/language.py), and a
# finished report is delivered with what could not be checked listed beside it.

#: Marks the note the runner appends, so a revalidation replaces it instead of stacking a second one.
NOTE_MARKER = "<!-- evimed:release-labels -->"
NOTE_LIST_LIMIT = 40
#: Artifact keys that hold source excerpts and metadata: never inspected, never touched.
SOURCE_KEYS = frozenset({"supporting_evidence", "evidence_records"})
#: How many records without a design verdict the result lists by id (the count is always given).
DESIGN_UNJUDGED_LISTED = 100

_NUMBER = r"\d+(?:[.,]\d+)?"
_RANGE = rf"{_NUMBER}(?:\s*[-\u2013\u2014\u2212~]\s*{_NUMBER})?"
_UNIT_WORD = "[A-Za-z\u00b5\u03bc\u00b0\u03a9]+"
#: A ratio unit of any substance: mg/L, mL/min, g/day, mg/kg/day, events/100.
_RATIO_UNIT = rf"{_UNIT_WORD}(?:\s*/\s*(?:{_UNIT_WORD}|\d+))+"
_COMPARATOR = "(?:<=|>=|[<>\u2264\u2265])"
_VALUE_PATTERNS = (
    # A threshold: a comparator, a number or range, then a percent sign, a ratio unit or an attached symbol (>35mg).
    re.compile(rf"{_COMPARATOR}\s*{_RANGE}\s*(?:%|{_RATIO_UNIT}|(?<=\d){_UNIT_WORD}(?![A-Za-z]))"),
    # A dose, rate or concentration: a number or range and a ratio unit (6 g/day, 60-90 mL/min).
    re.compile(rf"(?<![\d.]){_RANGE}\s*{_RATIO_UNIT}"),
    # A ratio target: two names around a slash, a comparator, a number (AUC/MIC >= 400).
    re.compile(rf"{_UNIT_WORD}\s*/\s*{_UNIT_WORD}\s*{_COMPARATOR}\s*{_RANGE}"),
    # A sample size written as a count of cases.
    re.compile(rf"(?<![\d.]){_RANGE}\s*\u4f8b"),
)
_PMID_TOKEN = re.compile(r"\bPMID\s*[:\uff1a]\s*([^\s,;\uff0c\uff1b\u3002)\uff09\]]+)", flags=re.IGNORECASE)
_PLACEHOLDER = re.compile(r"\bTODO\b|\[[^\[\]\n]{0,40}\bURL\b[^\[\]\n]{0,40}\]")
_SCORE_PHRASE = re.compile(
    r"(?:\u4f18\u5148\u7ea7\u8bc4\u5206|(?:priority|feasibility|novelty|clinical_impact)[_ ]score)"
    r"[^\n]{0,80}\d+(?:\.\d+)?",
    flags=re.IGNORECASE,
)


def _value_key(value: str) -> str:
    """A value with whitespace, dash, micro-sign and comparator variants folded together."""
    key = value.casefold()
    for variant, plain in (("\u2212", "-"), ("\u2013", "-"), ("\u2014", "-"), ("~", "-"),
                           ("\u03bc", "\u00b5"), (">=", "\u2265"), ("<=", "\u2264")):
        key = key.replace(variant, plain)
    key = re.sub(r"\s+", "", key)
    return re.sub(r"(?<=\d),(?=\d)", ".", key)


class _EvidenceValues:
    """The retrieved evidence text, normalised once and only when a value needs checking."""

    def __init__(self, text: str):
        self._text = text
        self._key = None

    def supports(self, value: str) -> bool:
        if self._key is None:
            self._key = _value_key(self._text)
        key = _value_key(value)
        start = 0
        while True:
            at = self._key.find(key, start)
            if at < 0:
                return False
            # "5 mg/L" is not supported by "25 mg/L": the number must start where it starts.
            if at == 0 or not (self._key[at - 1].isdigit() or self._key[at - 1] == "."):
                return True
            start = at + 1


def _value_spans(text: str) -> list[tuple[int, int]]:
    spans = sorted(
        (match.start(), match.end()) for pattern in _VALUE_PATTERNS for match in pattern.finditer(text)
    )
    kept: list[tuple[int, int]] = []
    for start, end in spans:
        if kept and start < kept[-1][1]:
            if end > kept[-1][1]:
                kept[-1] = (kept[-1][0], end)
            continue
        kept.append((start, end))
    return kept


def _unsupported_values(text: str, evidence: _EvidenceValues, where: str) -> list[dict]:
    """Values in ``text`` that occur in no retrieved evidence text, each once per place, with its offset."""
    found, seen = [], set()
    for start, end in _value_spans(text):
        value = text[start:end].strip()
        if value in seen or evidence.supports(value):
            continue
        seen.add(value)
        found.append({"value": value, "where": where, "offset": start})
    return found


def _artifact_strings(value, path: str):
    """Every generated string of a module artifact with its path; source excerpts and metadata are skipped."""
    if isinstance(value, dict):
        for key, item in value.items():
            if key not in SOURCE_KEYS:
                yield from _artifact_strings(item, f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _artifact_strings(item, f"{path}[{index}]")
    elif isinstance(value, str):
        yield path, value


def release_labels(content: str, module_artifacts, evidence_text: str) -> dict:
    """Label what code can decide about the generated text. Nothing is rewritten and nothing is refused.

    ``unsupportedValues``: a value (number with unit, ratio, percent threshold, case count) that occurs in no
    retrieved title or abstract. ``malformedPmids``: a PMID that is not all digits. ``placeholders``: TODO and
    bracketed URL placeholders. ``uncalibratedScores``: a score phrase followed by a number.
    """
    evidence = _EvidenceValues(evidence_text)
    texts = [("report", content), *_artifact_strings(module_artifacts or {}, "modules")]
    labels: dict[str, list] = {
        "unsupportedValues": [], "malformedPmids": [], "placeholders": [], "uncalibratedScores": [],
    }
    for where, text in texts:
        labels["unsupportedValues"].extend(_unsupported_values(text, evidence, where))
        for match in _PMID_TOKEN.finditer(text):
            token = match.group(1).rstrip(".")
            if not re.fullmatch(r"[0-9]+", token):
                labels["malformedPmids"].append({"value": token, "where": where, "offset": match.start(1)})
        for match in _PLACEHOLDER.finditer(text):
            labels["placeholders"].append({"value": match.group(0), "where": where, "offset": match.start()})
        for match in _SCORE_PHRASE.finditer(text):
            labels["uncalibratedScores"].append({"value": match.group(0), "where": where, "offset": match.start()})
    return labels


def values_note(labels: dict) -> str:
    """The short note at the end of the report that lists what could not be checked (empty when nothing)."""
    words = titles()
    groups = (
        ("unsupportedValues", "label_value"), ("malformedPmids", "label_malformed_pmid"),
        ("placeholders", "label_placeholder"), ("uncalibratedScores", "label_score"),
    )
    lines = []
    for field, label in groups:
        items = labels.get(field) or []
        for item in items[:NOTE_LIST_LIMIT]:
            lines.append(f"- {words[label]}: {item['value']} ({item['where']})")
        if len(items) > NOTE_LIST_LIMIT:
            lines.append("- " + words["label_more"].format(count=len(items) - NOTE_LIST_LIMIT))
    if not lines:
        return ""
    return f"\n\n{NOTE_MARKER}\n## {words['values_to_check']}\n\n{words['values_to_check_note']}\n\n" + "\n".join(lines) + "\n"


def strip_values_note(content: str) -> str:
    """The report without the note a previous run appended."""
    at = content.find(NOTE_MARKER)
    return content[:at].rstrip("\n") if at >= 0 else content


def _build_run_details(report, module_artifacts: dict) -> dict:
    """Build the reproducibility artifact from the same sanitized public modules."""
    details = report.model_dump(mode="json") if hasattr(report, "model_dump") else {"content": str(report)}
    if isinstance(details, dict) and "module_outputs" in details:
        details["module_outputs"] = module_artifacts
    return details


class ReleaseRefused(RuntimeError):
    """The package has no substance to deliver. Only missing substance ends a run; wording never does."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _notice(code: str, detail: str) -> dict:
    return {"code": code, "detail": detail}


def _release_review(completed, content: str, direction: str = "", module_artifacts=None) -> dict:
    """What a reader should know about this package: ``labels`` (see ``release_labels``) and ``notices``.

    Notices are structural facts about the module outputs that code can decide (an identifier that names no
    retrieved record, a missing label prefix, evidence that does not match the stated population). None of
    them withholds the report. The review refuses only a package with nothing to deliver: no report text, or a
    breakthrough module that kept no evidence-traceable opportunity.
    """
    if not content.strip():
        raise ReleaseRefused("empty_report", "research-topic pipeline produced an empty report")
    evidence_text = "\n".join(
        (record.title or "") + "\n" + (record.abstract or "")
        for record in completed.evidence_records
    )
    labels = release_labels(content, module_artifacts, evidence_text)
    notices: list[dict] = []
    valid_pmids = {record.pmid for record in completed.evidence_records if record.pmid}
    m4 = completed.module_outputs.get("M4_SCIENTIFIC_CONTRADICTION")
    m5 = completed.module_outputs.get("M5_BREAKTHROUGH_OPPORTUNITY")
    m6 = completed.module_outputs.get("M6_RESEARCH_AGENDA")
    for contradiction in (m4.data.get("identified_contradictions", []) if m4 else []):
        side_a = contradiction.get("evidence_A_pmids", [])
        side_b = contradiction.get("evidence_B_pmids", [])
        label = contradiction.get("contradiction_id") or contradiction.get("title") or "contradiction"
        if not side_a or not side_b:
            notices.append(_notice("contradiction_side_missing", f"{label}: one side cites no evidence"))
        elif any(str(pmid) not in valid_pmids for pmid in [*side_a, *side_b]):
            notices.append(_notice("contradiction_pmid_not_retrieved", f"{label}: cites a PMID that was not retrieved"))
        elif set(side_a).intersection(side_b):
            notices.append(_notice("contradiction_sides_overlap", f"{label}: both sides cite the same record"))
        if not str(contradiction.get("title") or "").startswith("待复核证据冲突："):
            notices.append(_notice("contradiction_unlabeled", f"{label}: not labelled for full-text review"))
    opportunities = (m5.data.get("opportunities", []) if m5 else [])
    if m5 and not opportunities:
        raise ReleaseRefused(
            "no_traceable_opportunity", "research-topic report has no evidence-traceable breakthrough opportunity"
        )
    opportunity_by_id: dict[str, dict] = {}
    for opportunity in opportunities:
        label = str(opportunity.get("opportunity_id"))
        pmids = opportunity.get("evidence_pmids", [])
        if not pmids or any(str(pmid) not in valid_pmids for pmid in pmids):
            notices.append(_notice("opportunity_pmid_not_retrieved", f"{label}: missing or unretrieved evidence PMID"))
        level = opportunity.get("support_level")
        if level not in {"direct", "indirect", "speculative"}:
            notices.append(_notice("opportunity_support_level_invalid", f"{label}: support level {level!r}"))
        if not opportunity.get("support_rationale"):
            notices.append(_notice("opportunity_rationale_missing", f"{label}: no support rationale"))
        if level == "speculative" and "待验证" not in str(opportunity.get("title") or ""):
            notices.append(_notice("opportunity_speculative_unlabeled", f"{label}: speculative but not labelled"))
        if label in opportunity_by_id:
            notices.append(_notice("opportunity_id_duplicated", label))
        opportunity_by_id[label] = opportunity
    topics = (m6.data.get("research_topics", []) if m6 else [])
    if m6 and len(topics) != len(opportunity_by_id):
        notices.append(_notice(
            "agenda_not_one_to_one", f"{len(topics)} topics for {len(opportunity_by_id)} opportunities"
        ))
    topic_ids: set[str] = set()
    for topic in topics:
        topic_id = str(topic.get("topic_id") or "")
        if topic_id in topic_ids:
            notices.append(_notice("topic_id_duplicated", topic_id))
        topic_ids.add(topic_id)
        source = opportunity_by_id.get(str(topic.get("source_opportunity_id")))
        if not source:
            notices.append(_notice("topic_source_unknown", f"{topic_id}: no source opportunity"))
            continue
        if topic.get("source_evidence_pmids") != source.get("evidence_pmids"):
            notices.append(_notice("topic_evidence_not_inherited", topic_id))
        if topic.get("support_level") != source.get("support_level"):
            notices.append(_notice("topic_support_level_not_inherited", topic_id))
        if not str(topic.get("hypothesis") or "").startswith("待验证："):
            notices.append(_notice("topic_hypothesis_unlabeled", topic_id))
    return {"labels": labels, "notices": notices}


def _release_fields(review: dict) -> dict:
    """The review as fields of the result: every label list under its name, and the notices."""
    return {**review["labels"], "notices": review["notices"]}


class NoInput(Exception):
    """The request names nothing to analyse; the run ends as the named outcome ``no_input``."""

    def __init__(self, missing: str, detail: str, how: str):
        super().__init__(f"no_input: {detail} {how}")
        self.missing, self.how = missing, how


def _deadline_failure(task, output_dir: Path) -> RuntimeError:
    """The job passed ``JOB_DEADLINE_SECONDS``: write what it had produced and name the end.

    Retrieval's records and statistics and every module that finished are kept as the
    files they would have been; no report or portfolio is written, because both stand
    on a complete set of modules.
    """
    partial = []
    records = list(getattr(task, "evidence_records", None) or [])
    if records:
        (output_dir / "evidence-records.json").write_text(
            json.dumps([_dump_evidence_record(record) for record in records], ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        partial.append("evidence-records.json")
    if getattr(task, "evidence_stats", None) is not None:
        (output_dir / "evidence-stats.json").write_text(
            json.dumps(_dump_model(task.evidence_stats), ensure_ascii=False, indent=2), encoding="utf-8"
        )
        partial.append("evidence-stats.json")
    outputs = dict(getattr(task, "module_outputs", None) or {})
    if outputs:
        (output_dir / "module-outputs.json").write_text(
            json.dumps({module_id: _dump_model(value) for module_id, value in outputs.items()}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        partial.append("module-outputs.json")
    phase = " ".join(str(getattr(task, "current_phase", "") or "").split())
    failure = RuntimeError(
        f"research-topic job passed its {settings.JOB_DEADLINE_SECONDS}-second limit"
        + (f" during {phase!r}" if phase else "")
        + ("; partial files: " + ", ".join(partial) if partial else "; nothing had been produced yet")
        + ". The files hold only what finished; the module outputs listed in `modules` are complete, the rest never ran."
    )
    failure.code = "job_deadline_exceeded"
    ledger = _module_ledger(SimpleNamespace(module_outputs=outputs, blueprint=getattr(task, "blueprint", None)), records)
    ledger["pipeline"] = _module("failed", "job_deadline_exceeded", fatal=True)
    failure.modules = ledger
    return failure


async def _analyze_with_service(request: dict, output_dir: Path, service) -> dict:
    direction = request.get("researchDirection")
    if direction is None or (isinstance(direction, str) and not direction.strip()):
        raise NoInput(
            "researchDirection", "no research direction was given.",
            "Pass `researchDirection` as one or two sentences naming the field or question to analyse.",
        )
    if not isinstance(direction, str) or len(direction) > 4000:
        raise ValueError("researchDirection must be a string of at most 4000 characters")
    direction = direction.strip()
    # Every check that can refuse the job runs here, before the first model call.
    if InputValidator().validate(direction) is not None:
        raise NoInput(
            "researchDirection", "the research direction holds no words to analyse (too short, or only digits and symbols).",
            "Pass `researchDirection` as one or two sentences naming the field or question to analyse.",
        )
    # The report is written in the requested language (outputLanguage), default Chinese.
    set_output_language(request.get("outputLanguage"))
    context = validate_research_context({key: request[key] for key in CONTEXT_FIELDS if key in request})

    from models.schemas import TaskStatus
    task = await service.create_task(direction, context)
    reporter = asyncio.create_task(_report_progress(task))
    try:
        # The whole job has a deadline: what was produced up to it is kept and the end is named.
        completed = await asyncio.wait_for(service.process_task(task.task_id), timeout=settings.JOB_DEADLINE_SECONDS)
    except asyncio.TimeoutError:
        raise _deadline_failure(task, output_dir) from None
    finally:
        reporter.cancel()
        await asyncio.gather(reporter, return_exceptions=True)
    if completed.status != TaskStatus.COMPLETED or completed.report is None:
        # Say which condition failed. Raising error_message alone surfaced the
        # service's own degradation notice as the cause: a caller was told
        # "仅检索到1篇相关文献…系统将执行简化分析" — a statement that the pipeline
        # was continuing — and read it as the reason it had stopped.
        status = getattr(completed.status, "value", completed.status)
        reason = f"status={status}, report={'present' if completed.report else 'missing'}"
        note = (completed.error_message or "").strip()
        failure = RuntimeError(
            f"research-topic pipeline did not complete ({reason})"
            + (f"; service note: {note}" if note else "")
        )
        diagnostics = getattr(getattr(completed, "blueprint", None), "search_diagnostics", None)
        if getattr(diagnostics, "retrieval_incomplete", False):
            # Nothing was retrieved because PubMed did not answer, not because
            # the literature is absent: a named, retryable failure.
            failure.code = (
                "pubmed_throttled" if diagnostics.pubmed_throttled else "pubmed_unavailable"
            )
            failure.modules = {
                "evidenceRetrieval": _module("failed", diagnostics.retrieval_note(), fatal=True)
            }
        raise failure
    invalid_modules = []
    module_codes = {}
    for module_id, module_output in completed.module_outputs.items():
        # A module that failed says so by its status; what a module wrote is never scanned for words.
        if module_output.status != "success":
            invalid_modules.append(module_id)
            code = str(module_output.error_message or "").split(":", 1)[0].strip()
            if code and re.fullmatch(r"[a-z0-9_]+", code):
                module_codes[module_id] = code
    if invalid_modules:
        failure = RuntimeError(
            "research-topic pipeline contains failed analysis modules: "
            + ", ".join(sorted(invalid_modules))
            + "".join(
                f"; {module_id}: {(completed.module_outputs[module_id].error_message or '').strip()}"
                for module_id in sorted(invalid_modules)
                if completed.module_outputs[module_id].error_message
            )
        )
        # A named module failure (insufficient_grounded_opportunities, ...) must
        # reach the caller as a code, not as free text inside one message.
        failure.code = next(
            (module_codes[module_id] for module_id in sorted(invalid_modules)
             if module_id in module_codes),
            "research_topic_module_failed",
        )
        failure.modules = _module_ledger(completed, completed.evidence_records)
        raise failure
    # The model's text is delivered as written; the checks below only label it.
    module_artifacts = {
        module_id: _dump_model(value) for module_id, value in completed.module_outputs.items()
    }
    report = completed.report
    content = report.content if hasattr(report, "content") else str(report)
    context_section = render_research_context(context)
    if context_section:
        content = content.replace(context_section, "", 1)
    review = _release_review(completed, content, direction, module_artifacts)
    # The user-supplied context is input, not a finding: it follows the report and is never labelled.
    if context_section and context_section not in content:
        content += "\n\n" + context_section
    content += values_note(review["labels"])
    if hasattr(report, "content"):
        report.content = content
    opportunities = completed.module_outputs.get("M5_BREAKTHROUGH_OPPORTUNITY")
    agenda = completed.module_outputs.get("M6_RESEARCH_AGENDA")
    portfolio = build_research_portfolio(
        direction, context,
        agenda.data.get("research_topics", []) if agenda else [],
        opportunities.data.get("opportunities", []) if opportunities else [],
        completed.evidence_records,
    )
    portfolio_path = output_dir / "research-portfolio.json"
    portfolio_path.write_text(json.dumps(portfolio, ensure_ascii=False, indent=2), encoding="utf-8")
    report_path = output_dir / "research-topic-report.md"
    report_path.write_text(content, encoding="utf-8")
    details = _build_run_details(report, module_artifacts)
    details["researchContext"] = context
    details["releaseReview"] = _release_fields(review)
    (output_dir / "research-topic-run.json").write_text(
        json.dumps(details, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    evidence_path = output_dir / "evidence-records.json"
    evidence_path.write_text(
        json.dumps([_dump_evidence_record(record) for record in completed.evidence_records], ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    stats_path = output_dir / "evidence-stats.json"
    stats_path.write_text(
        json.dumps(_dump_model(completed.evidence_stats), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    modules_path = output_dir / "module-outputs.json"
    modules_path.write_text(
        json.dumps(
            module_artifacts,
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    modules = _module_ledger(completed, completed.evidence_records, review)
    diagnostics = getattr(getattr(completed, "blueprint", None), "search_diagnostics", None)
    design_unjudged = list(getattr(diagnostics, "design_unjudged", None) or [])
    return {
        "status": "succeeded",
        "taskId": task.task_id,
        "report": report_path.name,
        "evidenceCount": len(completed.evidence_records),
        "excludedRecords": getattr(diagnostics, "excluded_records", []) or [],
        "relevanceUnjudged": getattr(diagnostics, "relevance_unjudged", 0) or 0,
        # Kept records whose study design came from the fallback, not from a judge verdict.
        "designUnjudgedCount": len(design_unjudged),
        "designUnjudged": design_unjudged[:DESIGN_UNJUDGED_LISTED],
        "narrativeReport": bool(getattr(service, "narrative_report", True)),
        **({} if getattr(service, "narrative_report", True) else {"reportNote": REPORT_NOTE}),
        "modules": modules,
        "degraded": _degraded(modules),
        **_release_fields(review),
        "artifacts": [
            report_path.name,
            "research-topic-run.json",
            evidence_path.name,
            stats_path.name,
            modules_path.name,
            portfolio_path.name,
        ],
    }


def revalidate_existing(output_dir: Path, direction: str) -> dict:
    """Review a completed, auditable job again under the same contract as a fresh run.

    The report and module outputs are not rewritten; the labels are recomputed (the note a
    previous run appended is replaced, never stacked) and the review is stored in the run file.
    """
    from models.schemas import LiteratureRecord, ModuleOutput

    evidence_path = output_dir / "evidence-records.json"
    modules_path = output_dir / "module-outputs.json"
    report_path = output_dir / "research-topic-report.md"
    run_path = output_dir / "research-topic-run.json"
    required = (evidence_path, modules_path, report_path, run_path)
    if any(not path.is_file() or path.is_symlink() for path in required):
        raise RuntimeError("research-topic revalidation requires complete regular-file artifacts")
    evidence_records = [
        LiteratureRecord.model_validate(item)
        for item in json.loads(evidence_path.read_text(encoding="utf-8"))
    ]
    module_artifacts = json.loads(modules_path.read_text(encoding="utf-8"))
    details = json.loads(run_path.read_text(encoding="utf-8"))
    context_section = render_research_context(details.get("researchContext", {}))
    content = strip_values_note(report_path.read_text(encoding="utf-8"))
    if context_section:
        content = content.replace(context_section, "", 1)
    completed = SimpleNamespace(
        evidence_records=evidence_records,
        module_outputs={
            module_id: ModuleOutput.model_validate(value)
            for module_id, value in module_artifacts.items()
        },
    )
    review = _release_review(completed, content, direction, module_artifacts)
    if context_section:
        content += "\n\n" + context_section
    content += values_note(review["labels"])
    details["content"] = content
    details["releaseReview"] = _release_fields(review)
    report_path.write_text(content, encoding="utf-8")
    run_path.write_text(json.dumps(details, ensure_ascii=False, indent=2), encoding="utf-8")
    modules = _module_ledger(completed, evidence_records, review)
    return {
        "status": "succeeded",
        "evidenceCount": len(evidence_records),
        "moduleCount": len(module_artifacts),
        "report": report_path.name,
        "modules": modules,
        "degraded": _degraded(modules),
        **_release_fields(review),
    }


async def _analyze(request: dict, output_dir: Path) -> dict:
    from services.task_service import TaskService

    # The capability writes the narrative report itself (its SKILL), so the engine does not.
    service = TaskService(narrative_report=False)
    try:
        return await _analyze_with_service(request, output_dir, service)
    finally:
        await service.close()


def run(request_path: Path, output_dir: Path) -> int:
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        request = json.loads(request_path.read_text(encoding="utf-8"))
        result = asyncio.run(_analyze(request, output_dir))
        _write_result(output_dir, result)
        return 0
    except NoInput as empty:
        _write_result(output_dir, {
            "status": "no_input", "error": str(empty), "missing": empty.missing, "howToSupply": empty.how,
        })
        return 1
    except Exception as error:
        traceback.print_exc()
        failure = {"status": "failed", "error": str(error)}
        code = str(getattr(error, "code", "") or "")
        if code:
            failure["errorCode"] = code
        modules = getattr(error, "modules", None)
        if modules is None and code:
            modules = {"pipeline": _module("failed", code, fatal=True)}
        if modules is not None:
            failure["modules"] = modules
            failure["degraded"] = True
        _write_result(output_dir, failure)
        # EX_TEMPFAIL: the adapter marks exit 75 retryable. A job PubMed
        # throttled can succeed when run again; one with no literature cannot.
        return 75 if code in RETRYABLE_ERROR_CODES else 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--revalidate-existing", action="store_true")
    parser.add_argument("--research-direction", default="")
    args = parser.parse_args()
    if args.revalidate_existing:
        result = revalidate_existing(args.output_dir, args.research_direction)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if args.request is None:
        parser.error("--request is required unless --revalidate-existing is used")
    return run(args.request, args.output_dir)


if __name__ == "__main__":
    raise SystemExit(main())
