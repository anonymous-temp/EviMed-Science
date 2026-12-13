"""Participant counts for the source rows that enter a comparative synthesis."""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence

from new_meta.schemas.method_policy import ReviewFamily
from new_meta.schemas.study import ExtractedStudy, OutcomeData


COMPARATIVE_FAMILIES = {
    ReviewFamily.INTERVENTION_RCT,
    ReviewFamily.INTERVENTION_NRSI,
    ReviewFamily.NETWORK_META,
    ReviewFamily.DOSE_RESPONSE,
}


def comparison_fields(outcome: OutcomeData) -> dict:
    treatment, reference = outcome.treatment_arm, outcome.reference_arm
    if not (treatment and reference) and outcome.dose_value is not None and outcome.reference_dose_value is not None:
        treatment = f"{outcome.dose_value} {outcome.dose_unit}"
        reference = f"{outcome.reference_dose_value} {outcome.dose_unit}"
    return {
        "outcome_type": outcome.outcome_type,
        "treatment_arm": treatment,
        "reference_arm": reference,
        "n_intervention": outcome.n_intervention,
        "n_control": outcome.n_control,
        "paired_analysis": outcome.paired_analysis,
    }


def comparison_rows_with_extractions(rows: list[dict], studies: Sequence[ExtractedStudy]) -> list[dict]:
    """Recover fields missing from older audits by stable result or row ID."""
    from new_meta.core.extraction_ledger import result_entity_id

    outcomes: dict[str, OutcomeData] = {}
    for study in studies:
        study_id = study.characteristics.pmid or study.characteristics.study_id
        for index, outcome in enumerate(study.outcomes):
            outcomes[result_entity_id(study, index)] = outcome
            outcomes[f"{study_id}:{index}"] = outcome
    enriched = []
    for row in rows:
        outcome = outcomes.get(row.get("result_id") or row.get("row_id"))
        if outcome is not None:
            row = {
                "total_intervention": outcome.total_intervention,
                "total_control": outcome.total_control,
                **comparison_fields(outcome),
                **{key: value for key, value in row.items() if value is not None},
            }
        enriched.append(row)
    return enriched


def comparison_participant_total(rows: list[dict], *, study_ids: set[str] | None = None) -> int | None:
    """Count each contributing arm once per study, including a shared control.

    This is descriptive accounting for Cochrane Handbook chapter 23, section
    23.3.4. It leaves the synthesis's handling of correlated estimates intact.
    Unidentified arms, conflicting counts and incomplete coverage make N unknown.
    """
    by_study = defaultdict(list)
    for row in rows:
        by_study[row.get("study_id")].append(row)
    if not by_study or not all(by_study) or (study_ids is not None and by_study.keys() != study_ids):
        return None

    total = 0
    for comparisons in by_study.values():
        sizes = {}
        for row in comparisons:
            left = _arm_size(row, "intervention")
            right = _arm_size(row, "control")
            if left is None or right is None:
                return None
            if row.get("paired_analysis"):
                if len(comparisons) != 1 or left != right:
                    return None
                total += left
                continue
            treatment = _arm_name(row.get("treatment_arm"))
            reference = _arm_name(row.get("reference_arm"))
            if len(comparisons) == 1 and not (treatment and reference):
                treatment, reference = "intervention", "control"
            if not treatment or not reference or treatment == reference:
                return None
            for arm, size in ((treatment, left), (reference, right)):
                if sizes.setdefault(arm, size) != size:
                    return None
        total += sum(sizes.values())
    return total


def _arm_name(value: str | None) -> str:
    return " ".join((value or "").casefold().split())


def _arm_size(row: dict, side: str) -> int | None:
    keys = (f"total_{side}", f"n_{side}")
    if row.get("outcome_type") == "continuous":
        keys = keys[::-1]
    for key in keys:
        value = row.get(key)
        if isinstance(value, str) and value.isdecimal():
            value = int(value)
        if type(value) is int and value > 0:
            return value
    return None
