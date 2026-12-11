"""Account for every checklist finding the review produced.

The review model merges and withdraws findings. Nothing in the report used to say
how many went in, how many it withdrew and why, so a finding could vanish
without a trace. This module is deterministic bookkeeping over ids:

* a *candidate* is a checklist item judged FAIL, PARTIAL or UNCERTAIN;
* it is **reported** when some reported issue names it in ``source_items``;
* it is **withdrawn** when the model listed it in ``hallucination_rejected`` with a
  stated reason (code never decides that a finding is wrong; it only records it);
* anything else is **carried over** into the minor findings, verbatim from the
  checklist verdict, so the number reported is always
  ``candidates - withdrawn`` (merging counts several items into one issue, which
  is why the invariant is stated over items, not over issues).

Items the reviewer could not evaluate (a failed model call) are not findings; they
are counted as ``unevaluated`` so the run ledger can say so.
"""

from __future__ import annotations

import re
from typing import Iterable

from ..schemas.meta_review import ConsolidatedIssue

CANDIDATE_VERDICTS = frozenset({"FAIL", "PARTIAL", "UNCERTAIN"})


def normalise_item_id(value: object) -> str:
    """``PRISMA-ScR_17`` and ``prisma_scr_17`` name the same item."""
    return re.sub(r"[^0-9a-z]", "", str(value or "").casefold())


def _verdict(item) -> str:
    verdict = getattr(item, "verdict", "")
    return str(getattr(verdict, "value", verdict)).upper()


def _status(item) -> str:
    status = getattr(item, "status", "")
    return str(getattr(status, "value", status)).upper()


def collect_candidates(multi_rubric_results: dict) -> tuple[list[tuple[str, object]], int]:
    """(rubric name, item) for every FAIL/PARTIAL/UNCERTAIN item, plus the number of
    items that could not be evaluated."""
    candidates: list[tuple[str, object]] = []
    unevaluated = 0
    for rubric_name, blocks in (multi_rubric_results or {}).items():
        for block in blocks or []:
            for item in getattr(block, "results", None) or []:
                if _status(item) == "EXECUTION_FAILED":
                    unevaluated += 1
                elif _verdict(item) in CANDIDATE_VERDICTS:
                    candidates.append((rubric_name, item))
    return candidates, unevaluated


def _ids(values: object) -> set[str]:
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple, set)):
        return set()
    return {normalise_item_id(v) for v in values if normalise_item_id(v)}


def withdrawn_ids(rejected: Iterable) -> set[str]:
    """Ids the model withdrew *with a reason*; a withdrawal without one is not one."""
    ids: set[str] = set()
    for entry in rejected or []:
        if not isinstance(entry, dict):
            continue
        reason = str(entry.get("rejection_reason") or entry.get("reason") or "").strip()
        if reason:
            ids |= _ids(entry.get("source_items"))
    return ids


def carried_issue(rubric_name: str, item) -> ConsolidatedIssue:
    """A checklist verdict the review model did not account for, as it was judged."""
    missing = str(getattr(item, "missing_detail", "") or "").strip()
    fix = str(getattr(item, "actionable_fix", "") or "").strip()
    verdict = _verdict(item)
    question = str(getattr(item, "question", "") or getattr(item, "item_id", ""))
    description = " ".join(part for part in (missing, fix) if part)
    if not description:
        description = f"清单条目判定为 {verdict}，审稿未给出具体说明。"
    quotes = [q for q in (getattr(item, "evidence_quote", None) or []) if str(q).strip()]
    locations = [loc for loc in (getattr(item, "evidence_location", None) or []) if str(loc).strip()]
    return ConsolidatedIssue(
        issue_type=f"carried_{item.item_id}",
        title=f"{question[:30]}（{'不完整' if verdict == 'PARTIAL' else '待核实'}）",
        description=description,
        severity="minor",
        source_rubrics=[rubric_name],
        source_items=[item.item_id],
        evidence_quotes=quotes,
        # The item's own confidence, not a constant; no location is invented.
        confidence=float(getattr(item, "confidence", 0.5) or 0.5),
        standard_reference=rubric_name,
        location_in_paper=", ".join(str(loc) for loc in locations[:2]),
    )


def account_for_findings(multi_rubric_results: dict, meta_result) -> dict:
    """Carry over what the model left unaccounted for and return the accounting.

    Mutates ``meta_result.minor_issues`` (carried items are appended) and sets
    ``meta_result.findings_accounting``.
    """
    candidates, unevaluated = collect_candidates(multi_rubric_results)
    reported: set[str] = set()
    for bucket in (meta_result.fatal_issues, meta_result.major_issues, meta_result.minor_issues):
        for issue in bucket:
            reported |= _ids(issue.source_items)
    withdrawn = withdrawn_ids(meta_result.hallucination_rejected)

    seen: set[str] = set()
    outcome = {"reported": [], "withdrawn": [], "carried_over": []}
    for rubric_name, item in candidates:
        key = normalise_item_id(item.item_id)
        if key in seen:
            continue
        seen.add(key)
        if key in reported:
            outcome["reported"].append(item.item_id)
        elif key in withdrawn:
            outcome["withdrawn"].append(item.item_id)
        else:
            outcome["carried_over"].append(item.item_id)
            meta_result.minor_issues.append(carried_issue(rubric_name, item))

    unparsed = list((getattr(meta_result, "findings_accounting", None) or {}).get("unparsed") or [])
    meta_result.findings_accounting = {
        "candidates": len(seen),
        "reported": len(outcome["reported"]) + len(outcome["carried_over"]),
        "withdrawn": len(outcome["withdrawn"]),
        "carried_over": len(outcome["carried_over"]),
        "unevaluated": unevaluated,
        "unparsed": unparsed,
        "items": outcome,
    }
    return meta_result.findings_accounting
