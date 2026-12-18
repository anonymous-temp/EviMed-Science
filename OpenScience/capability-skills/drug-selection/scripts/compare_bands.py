#!/usr/bin/env python3
"""Deterministic comparator of renal or hepatic adjustment bands: the label's against the report's.

The label read gives structured bands (measure, unit, lower and upper bound with their inclusivity, action category,
quote); the report's table gives its own. This script compares them with exact rational arithmetic
(``fractions.Fraction`` of each printed number), on closed measure and unit tables, and never reads prose. It is the
recurrence class of a report band table that dropped a label's stop band (a CrCl < 15 mL/min "not recommended" row)
while the label text read was complete.

Each label band receives one verdict:
  - ``match``              a report band has the same bounds, the same inclusivity and the same action category
  - ``action-mismatch``    a report band has the same bounds but another action category (or another dose detail)
  - ``boundary-mismatch``  report bands overlap the label band but none has its exact bounds
  - ``missing-band``       no report band overlaps the label band
  - ``unclear``            the measures differ, a unit is outside the closed table, or a bound is not a number
Report bands no label band overlaps are listed as ``extra-band``: the report states an adjustment for a range the
label does not cover. The overall verdict is ``match`` only when every label band matches and there is no extra band.
The label's own uncovered ranges are listed as gaps, never filled.

    python3 compare_bands.py --input bands.json          (or JSON on stdin)

Input: {"label": {"measure", "unit", "bands": [...]}, "report": {"measure", "unit", "bands": [...]}} where a band is
{"lower", "lowerInclusive", "upper", "upperInclusive", "action", "detail"?, "quote"?} for a continuous measure
(null bound = unbounded) or {"class", "action", "detail"?, "quote"?} for Child-Pugh. Standard library only.
"""
from __future__ import annotations

import argparse
import json
import sys
from fractions import Fraction
from typing import Any

COMPARATOR_VERSION = "1.0.0"

# Closed measure table: measure -> {unit token (casefolded, spaces removed): factor to the canonical unit}.
MEASURES: dict[str, dict[str, Fraction]] = {
    "crcl": {"ml/min": Fraction(1), "ml/s": Fraction(60), "l/h": Fraction(1000, 60)},
    "egfr": {"ml/min/1.73m2": Fraction(1), "ml/min/1.73m²": Fraction(1), "ml/s/1.73m2": Fraction(60), "ml/s/1.73m²": Fraction(60)},
    "child-pugh": {},
}
CANONICAL_UNITS = {"crcl": "mL/min", "egfr": "mL/min/1.73 m2", "child-pugh": "class"}
CHILD_PUGH = ("A", "B", "C")
ACTIONS = ("no_adjustment", "dose_reduction", "interval_extension", "not_recommended", "contraindicated",
           "use_with_caution", "no_data", "dialysis_specific")
VERDICTS = ("match", "action-mismatch", "boundary-mismatch", "missing-band", "unclear")


class Unclear(ValueError):
    pass


def _number(value: Any) -> Fraction | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise Unclear("a bound is not a number")
    try:
        number = Fraction(str(value))
    except (ValueError, ZeroDivisionError):
        raise Unclear("a bound is not a number") from None
    return number


def _detail(value: Any) -> str | None:
    return " ".join(str(value).split()).casefold() if value not in (None, "") else None


def _side(side: dict, name: str) -> tuple[str, list[dict]]:
    if not isinstance(side, dict) or not isinstance(side.get("bands"), list):
        raise Unclear(f"the {name} has no band list")
    measure = str(side.get("measure", "")).strip().casefold().replace(" ", "")
    measure = {"crcl": "crcl", "creatinineclearance": "crcl", "egfr": "egfr", "child-pugh": "child-pugh",
               "childpugh": "child-pugh"}.get(measure)
    if measure is None:
        raise Unclear(f"the {name}'s measure is outside the closed table (CrCl, eGFR, Child-Pugh)")
    bands = []
    for index, band in enumerate(side["bands"]):
        if not isinstance(band, dict) or band.get("action") not in ACTIONS:
            raise Unclear(f"{name} band {index} has no action from the closed list")
        if measure == "child-pugh":
            if band.get("class") not in CHILD_PUGH:
                raise Unclear(f"{name} band {index} has no Child-Pugh class A, B or C")
            lower = upper = Fraction(CHILD_PUGH.index(band["class"]))
            low_in = high_in = True
        else:
            unit = str(side.get("unit", "")).casefold().replace(" ", "")
            factor = MEASURES[measure].get(unit)
            if factor is None:
                raise Unclear(f"the {name}'s unit {side.get('unit')!r} is outside the closed table for {measure}")
            lower, upper = _number(band.get("lower")), _number(band.get("upper"))
            if lower is None and upper is None:
                raise Unclear(f"{name} band {index} has no bound")
            # A clearance has no value below 0: an open lower end is the closed bound 0, however it was written.
            low_in, high_in = bool(band.get("lowerInclusive", True)), bool(band.get("upperInclusive", False))
            lower = Fraction(0) if lower is None or lower <= 0 else lower * factor
            low_in = True if lower == 0 else low_in
            upper = None if upper is None else upper * factor
            if lower is not None and upper is not None and (lower > upper or (lower == upper and not (low_in and high_in))):
                raise Unclear(f"{name} band {index} is empty")
        bands.append({"index": index, "lower": lower, "upper": upper, "lowerInclusive": low_in if lower is not None else False,
                      "upperInclusive": high_in if upper is not None else False, "action": band["action"],
                      "detail": _detail(band.get("detail")), "quote": band.get("quote")})
    return measure, bands


def _overlap(a: dict, b: dict) -> bool:
    """Whether two bands share at least one value, with each boundary's inclusivity."""
    def lower_below_upper(low, low_in, high, high_in):
        if low is None or high is None:
            return True
        return low < high or (low == high and low_in and high_in)
    return (lower_below_upper(a["lower"], a["lowerInclusive"], b["upper"], b["upperInclusive"])
            and lower_below_upper(b["lower"], b["lowerInclusive"], a["upper"], a["upperInclusive"]))


def _same_bounds(a: dict, b: dict) -> bool:
    return all(a[key] == b[key] for key in ("lower", "upper", "lowerInclusive", "upperInclusive"))


def _render(value: Fraction | None) -> str | None:
    if value is None:
        return None
    return str(value.numerator) if value.denominator == 1 else f"{float(value):.6g}"


def _show(band: dict, measure: str) -> dict:
    if measure == "child-pugh":
        return {"class": CHILD_PUGH[int(band["lower"])], "action": band["action"], "detail": band["detail"], "quote": band["quote"]}
    return {"lower": _render(band["lower"]), "lowerInclusive": band["lowerInclusive"], "upper": _render(band["upper"]),
            "upperInclusive": band["upperInclusive"], "action": band["action"], "detail": band["detail"], "quote": band["quote"]}


def _contains(band: dict, x: Fraction) -> bool:
    above = band["lower"] is None or x > band["lower"] or (x == band["lower"] and band["lowerInclusive"])
    below = band["upper"] is None or x < band["upper"] or (x == band["upper"] and band["upperInclusive"])
    return above and below


def _gaps(bands: list[dict], measure: str) -> list[dict]:
    """The parts of the measure's range no band covers (from 0 up for a clearance; classes for Child-Pugh).

    The range is cut at every bound into points and open pieces; each piece is covered or not as a whole, and
    adjacent uncovered pieces join into one gap with its exact boundaries."""
    if measure == "child-pugh":
        covered = {CHILD_PUGH[int(band["lower"])] for band in bands}
        return [{"class": item} for item in CHILD_PUGH if item not in covered]
    points = sorted({Fraction(0)} | {value for band in bands for value in (band["lower"], band["upper"])
                                     if value is not None and value >= 0})
    pieces = []  # (start, start inclusive, end, end inclusive, a value inside)
    for index, point in enumerate(points):
        pieces.append((point, True, point, True, point))
        after = points[index + 1] if index + 1 < len(points) else None
        pieces.append((point, False, after, False, point + 1 if after is None else (point + after) / 2))
    runs: list[dict] = []
    current = None
    for start, start_in, end, end_in, probe in pieces:
        if any(_contains(band, probe) for band in bands):
            current = None
            continue
        if current is None:
            current = {"lower": start, "lowerInclusive": start_in, "upper": end, "upperInclusive": end_in}
            runs.append(current)
        else:
            current.update({"upper": end, "upperInclusive": end_in})
    return [{"lower": _render(run["lower"]), "lowerInclusive": run["lowerInclusive"], "upper": _render(run["upper"]),
             "upperInclusive": run["upperInclusive"] if run["upper"] is not None else False} for run in runs]


def compare(data: dict) -> dict:
    try:
        label_measure, label = _side(data.get("label"), "label")
        report_measure, report = _side(data.get("report"), "report")
    except Unclear as reason:
        return {"comparatorVersion": COMPARATOR_VERSION, "verdict": "unclear", "reason": str(reason), "bands": [], "extraBands": []}
    if label_measure != report_measure:
        return {"comparatorVersion": COMPARATOR_VERSION, "verdict": "unclear",
                "reason": f"the label bands are by {label_measure} and the report's by {report_measure}; the measures are not "
                          "interchangeable (a label defined by CrCl is not met by eGFR)", "bands": [], "extraBands": []}
    rows = []
    for band in label:
        overlapping = [other for other in report if _overlap(band, other)]
        exact = [other for other in overlapping if _same_bounds(band, other)]
        if exact:
            same_action = [other for other in exact if other["action"] == band["action"]
                           and (band["detail"] is None or other["detail"] is None or other["detail"] == band["detail"])]
            verdict = "match" if same_action else "action-mismatch"
        else:
            verdict = "boundary-mismatch" if overlapping else "missing-band"
        rows.append({"label": _show(band, label_measure), "verdict": verdict,
                     "reportBands": [other["index"] for other in overlapping]})
    extra = [_show(other, report_measure) for other in report if not any(_overlap(band, other) for band in label)]
    verdict = "match" if all(row["verdict"] == "match" for row in rows) and not extra and rows else (
        "unclear" if not rows else "mismatch")
    return {"comparatorVersion": COMPARATOR_VERSION, "verdict": verdict, "measure": label_measure,
            "unit": CANONICAL_UNITS[label_measure], "bands": rows, "extraBands": extra,
            "counts": {name: sum(1 for row in rows if row["verdict"] == name) for name in VERDICTS},
            "labelGaps": _gaps(label, label_measure),
            "method": "exact rational comparison of each bound after conversion to the canonical unit; a boundary's "
                      "inclusivity is part of the band"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--input", help="JSON file (default: stdin)")
    args = parser.parse_args(argv)
    text = open(args.input, encoding="utf-8").read() if args.input else sys.stdin.read()
    json.dump(compare(json.loads(text)), sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
