"""Which side of the null each computed effect lies on: counts and flags, never prose.

A manuscript sentence about agreement between studies ("the two trials point
the same way") is the writer's. Whether the studies do point the same way is a
property of the numbers, and it is recorded here as a label next to the text.
"""
from __future__ import annotations

import math

# Measures whose null value is 1 (compared on the ratio scale); every other
# effect measure is a difference with null 0.
RATIO_MEASURES = frozenset({"OR", "RR", "HR", "IRR", "RATE RATIO", "RISK RATIO", "ODDS RATIO", "HAZARD RATIO"})


def _null_value(effect_measure: object) -> float:
    return 1.0 if str(effect_measure or "").strip().upper() in RATIO_MEASURES else 0.0


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def effect_side_of_null(effect_measure: object, estimate: object, ci_lower: object = None,
                        ci_upper: object = None) -> dict | None:
    """``{"side": "below_null"|"above_null"|"at_null", "interval_excludes_null": bool|None}`` or None."""
    value = _number(estimate)
    if value is None:
        return None
    null = _null_value(effect_measure)
    side = "below_null" if value < null else "above_null" if value > null else "at_null"
    lower, upper = _number(ci_lower), _number(ci_upper)
    excludes = None if lower is None or upper is None else not (lower <= null <= upper)
    return {"side": side, "interval_excludes_null": excludes}


def study_direction_summary(effect_measure: object, studies: list[dict]) -> dict | None:
    """Count the per-study effects below, at and above the null of ``effect_measure``.

    ``studies`` are the fact table's rows (``{"study_label", "effect", ...}`` with
    the effect on its original scale). None when no row carries an effect.
    """
    null = _null_value(effect_measure)
    below: list[str] = []
    above: list[str] = []
    at_null: list[str] = []
    for index, row in enumerate(studies or []):
        if not isinstance(row, dict):
            continue
        value = _number(row.get("effect"))
        if value is None:
            continue
        label = str(row.get("study_label") or row.get("study_id") or f"study {index + 1}")
        (below if value < null else above if value > null else at_null).append(label)
    n = len(below) + len(above) + len(at_null)
    if not n:
        return None
    return {
        "effect_measure": str(effect_measure or ""),
        "null_value": null,
        "n_studies": n,
        "below_null": below,
        "above_null": above,
        "at_null": at_null,
        "all_on_one_side": (len(below) == n) or (len(above) == n),
    }
