"""Which protocol outcome an extracted outcome row reports.

Deciding that "MACE" is "major adverse cardiovascular events", that
"cerebrovascular accident" is "stroke" and that "Pain intensity (VAS)" is
"postoperative pain score" is a clinical judgement. The extraction model makes
it while it reads the source, with the protocol's outcome list in front of it,
and records the answer on the row as a closed id (``protocol_outcome_ref``:
``primary``, ``secondary_<n>`` or ``other``; the older ``protocol_outcome_role``
carries the same judgement as primary / secondary / other). Code does what code
can do: it checks the id exists in the protocol, and it never matches one outcome
name to another by substring, synonym table or edit distance.

A row without any such judgement (a project extracted before the fields existed,
or a model answer left empty) is ``unmapped``. Its name counts only when it is
identical to a protocol outcome after case and spacing are normalised; anything
else is reported as unmapped, with the verbatim name, and never guessed.
"""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

PRIMARY = "primary"
OTHER = "other"
SECONDARY = "secondary"
UNMAPPED = ""


def secondary_ref(index: int) -> str:
    """The id of the ``index``-th (1-based) secondary outcome of the protocol."""
    return f"secondary_{index}"


def protocol_outcome_ids(protocol: Any) -> dict[str, str]:
    """Closed id -> verbatim outcome text for every outcome the protocol names."""
    pico = protocol.pico
    ids = {PRIMARY: str(pico.outcome_primary or "")}
    for index, text in enumerate(pico.outcomes_secondary or [], start=1):
        ids[secondary_ref(index)] = str(text or "")
    return ids


def _normalised(text: object) -> str:
    return " ".join(str(text or "").casefold().split())


def outcome_ref(outcome: Any, protocol: Any) -> str:
    """``primary`` / ``secondary_<n>`` / ``secondary`` / ``other`` / ``""`` (unmapped).

    The extractor's id wins when it names an outcome the protocol has; an id the
    protocol does not have is ignored (unmapped), never reinterpreted.
    """
    ids = protocol_outcome_ids(protocol)
    ref = str(getattr(outcome, "protocol_outcome_ref", "") or "").strip().lower()
    if ref in ids or ref == OTHER:
        return ref
    role = str(getattr(outcome, "protocol_outcome_role", "") or "").strip().lower()
    if role in (PRIMARY, OTHER):
        return role
    if role == SECONDARY:
        return SECONDARY
    name = _normalised(getattr(outcome, "outcome_name", ""))
    if name:
        for key, text in ids.items():
            if _normalised(text) == name:
                return key
    return UNMAPPED


def reports_primary(outcome: Any, protocol: Any) -> bool:
    return outcome_ref(outcome, protocol) == PRIMARY


def reports_secondary(outcome: Any, protocol: Any, index: int) -> bool:
    return outcome_ref(outcome, protocol) == secondary_ref(index)


def study_outcome_mapping(outcomes: list[Any], protocol: Any) -> dict:
    """Every row of one study with its mapping, for the reason a study is left out of a pool."""
    rows = []
    for outcome in outcomes or []:
        rows.append({
            "outcome_name": str(getattr(outcome, "outcome_name", "") or ""),
            "protocol_outcome_ref": outcome_ref(outcome, protocol) or "unmapped",
        })
    return {"rows": rows, "has_primary": any(row["protocol_outcome_ref"] == PRIMARY for row in rows),
            "unmapped": [row["outcome_name"] for row in rows if row["protocol_outcome_ref"] == "unmapped"]}


def mapping_summary(studies: list[Any], protocol: Any, *, label: Callable[[Any], str]) -> dict:
    """How many studies have outcome rows with no mapping, which, and which have no row mapped to the primary.

    ``unmapped`` is a counted state, not a silent exclusion: a study whose rows were extracted
    before the mapping existed (or whose answer was left empty) is named here, and the run says
    so in its warnings. ``studies`` are ExtractedStudy objects; ``label`` names one for a reader.
    """
    with_unmapped: list[str] = []
    unmapped_rows = 0
    no_primary: list[str] = []
    for study in studies:
        mapping = study_outcome_mapping(study.outcomes, protocol)
        if mapping["unmapped"]:
            with_unmapped.append(label(study))
            unmapped_rows += len(mapping["unmapped"])
        if study.outcomes and not mapping["has_primary"]:
            no_primary.append(label(study))
    return {
        "studies": len(studies),
        "studies_with_unmapped_rows": with_unmapped,
        "unmapped_row_count": unmapped_rows,
        "studies_with_no_row_mapped_to_primary": no_primary,
    }


def mapping_warnings(summary: dict) -> list[str]:
    """One plain sentence for the unmapped state, when there is one."""
    names = (summary or {}).get("studies_with_unmapped_rows") or []
    if not names:
        return []
    return [
        f"{len(names)} of {summary.get('studies', len(names))} studies ({', '.join(names)}) have "
        f"{summary.get('unmapped_row_count', 0)} outcome row(s) with no protocol-outcome mapping "
        "(extracted before the mapping existed, or left empty); such a row counts as the primary or a "
        "secondary outcome only when its name is identical to the protocol's, otherwise it is left out "
        "of that pool and named here."
    ]


def benefit_direction(protocol: Any, *, primary: bool) -> str:
    """The direction of benefit of an outcome for the evidence ledger.

    The planner model states it for the primary outcome (``outcome_direction``:
    lower / higher / unspecified, from the question); no other outcome has a
    stated direction, and none is inferred from the outcome's wording
    ("hospital-free days" and "adverse-event-free survival" read the opposite
    way from the words they contain).
    """
    if primary:
        stated = str(getattr(protocol, "outcome_direction", "") or "").strip().lower()
        if stated == "lower":
            return "lower_is_better"
        if stated == "higher":
            return "higher_is_better"
    return "context_dependent"
