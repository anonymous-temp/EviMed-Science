#!/usr/bin/env python3
"""Deterministic derived figures for evidence reports.

Each operation prints one JSON object: ``value`` (and ``display``), ``formula``
with its reference, ``assumptions``; an input the operation cannot compute from
is answered with ``{"declined": true, "reason": ...}`` and nothing is invented.

Operations
  nnt          absolute risk reduction and number needed to treat/harm
               (Altman DG. Confidence intervals for the number needed to treat.
               BMJ 1998;317:1309-12: NNT = 1/ARR, interval by inverting the ARR
               interval; an interval that crosses zero is two-sided).
  rate-to-risk cumulative risk from an event rate under a constant rate,
               risk = 1 - exp(-rate * years) (exponential survival).
  risk-under-hr treated-group risk under a hazard ratio with proportional
               hazards over one horizon, risk_t = 1 - (1 - risk_c) ** HR
               (the survival function S_t(t) = S_c(t) ** HR).
  icer         incremental cost-effectiveness ratio = d_cost / d_effect with its
               quadrant on the cost-effectiveness plane.

Standard library only (Python 3.10).
"""
from __future__ import annotations

import argparse
import json
import math
import sys


def _declined(reason: str) -> dict:
    return {"declined": True, "reason": reason}


def _finite(*values: float) -> bool:
    return all(isinstance(v, (int, float)) and math.isfinite(v) for v in values)


def _display(value: float) -> str:
    return f"{value:.3g}"


def _number_needed(difference: float) -> int:
    magnitude = abs(difference)
    # Beyond the integer precision of binary64 a reciprocal may round down
    # or overflow. Divide the exact ratio of the supplied difference instead.
    if magnitude <= 2**-53:
        numerator, denominator = magnitude.as_integer_ratio()
        return -(-denominator // numerator)
    return math.ceil(1.0 / magnitude - 1e-12)


def nnt(control_risk: float, treatment_risk: float, arr_ci_low: float | None = None,
        arr_ci_high: float | None = None) -> dict:
    if not _finite(control_risk, treatment_risk):
        return _declined("a risk is not a finite number")
    if not (0.0 <= control_risk <= 1.0 and 0.0 <= treatment_risk <= 1.0):
        return _declined("a risk must lie between 0 and 1 (a proportion, not a percentage)")
    arr = control_risk - treatment_risk
    if arr == 0:
        return _declined("the two risks are equal: the risk difference is 0 and the number needed to treat is undefined")
    direction = "treat" if arr > 0 else "harm"
    number = _number_needed(arr)
    result = {
        "operation": "nnt",
        "arr": arr,
        "value": number,
        "display": str(number),
        "direction": direction,
        "formula": "ARR = risk_control - risk_treatment; NNT (or NNH) = 1 / |ARR|, rounded up (Altman, BMJ 1998;317:1309)",
        "assumptions": ["both risks are over the same follow-up horizon and population"],
    }
    if arr_ci_low is None and arr_ci_high is None:
        return result
    if arr_ci_low is None or arr_ci_high is None:
        return _declined("give both ends of the risk-difference interval or neither")
    if not _finite(arr_ci_low, arr_ci_high) or arr_ci_low > arr_ci_high:
        return _declined("the risk-difference interval is not ordered (low must not exceed high)")
    low, high = arr_ci_low, arr_ci_high
    if low > 0:
        result["interval"] = {"kind": "benefit", "from": _number_needed(high), "to": _number_needed(low)}
    elif high < 0:
        result["interval"] = {"kind": "harm", "from": _number_needed(low), "to": _number_needed(high)}
    else:
        crossing = {"kind": "crosses_no_effect"}
        if high > 0:
            crossing["benefit_from"] = _number_needed(high)
        if low < 0:
            crossing["harm_from"] = _number_needed(low)
        result["interval"] = crossing
        result["note"] = "the interval includes no difference, so the number needed to treat has no finite upper bound"
    return result


def rate_to_risk(rate: float, years: float, per_person_years: float = 1.0,
                 rate_ci_low: float | None = None, rate_ci_high: float | None = None) -> dict:
    if not _finite(rate, years, per_person_years):
        return _declined("an input is not a finite number")
    if rate < 0 or years <= 0 or per_person_years <= 0:
        return _declined("the rate must be 0 or more, and the years and person-year base above 0")

    def risk(r: float) -> float:
        return -math.expm1(-(r / per_person_years) * years)

    result = {
        "operation": "rate-to-risk",
        "value": risk(rate),
        "display": _display(risk(rate)),
        "formula": "risk = 1 - exp(-rate * years), rate per person-year (exponential survival)",
        "assumptions": ["the event rate is constant over the horizon", "no competing risks and no censoring beyond the rate's own"],
        "years": years,
    }
    if rate_ci_low is not None or rate_ci_high is not None:
        if rate_ci_low is None or rate_ci_high is None:
            return _declined("give both ends of the rate interval or neither")
        if not _finite(rate_ci_low, rate_ci_high) or rate_ci_low < 0 or rate_ci_low > rate_ci_high:
            return _declined("the rate interval must be ordered and 0 or more")
        result["interval"] = {"low": risk(rate_ci_low), "high": risk(rate_ci_high)}
    return result


def risk_under_hr(control_risk: float, hr: float, hr_ci_low: float | None = None,
                  hr_ci_high: float | None = None) -> dict:
    if not _finite(control_risk, hr):
        return _declined("an input is not a finite number")
    if not (0.0 <= control_risk <= 1.0):
        return _declined("the control risk must lie between 0 and 1")
    if hr <= 0:
        return _declined("a hazard ratio must be above 0")

    def treated(h: float) -> float:
        return 1.0 - (1.0 - control_risk) ** h

    value = treated(hr)
    result = {
        "operation": "risk-under-hr",
        "value": value,
        "display": _display(value),
        "arr": control_risk - value,
        "formula": "risk_treatment = 1 - (1 - risk_control) ** HR",
        "assumptions": ["hazards are proportional over the horizon", "the control risk is for the same horizon and population as the hazard ratio"],
    }
    if hr_ci_low is not None or hr_ci_high is not None:
        if hr_ci_low is None or hr_ci_high is None:
            return _declined("give both ends of the hazard-ratio interval or neither")
        if not _finite(hr_ci_low, hr_ci_high) or hr_ci_low <= 0 or hr_ci_low > hr_ci_high:
            return _declined("the hazard-ratio interval must be ordered and above 0")
        result["interval"] = {"low": treated(hr_ci_low), "high": treated(hr_ci_high)}
    return result


def icer(cost_treatment: float, cost_control: float, effect_treatment: float, effect_control: float) -> dict:
    if not _finite(cost_treatment, cost_control, effect_treatment, effect_control):
        return _declined("an input is not a finite number")
    d_cost = cost_treatment - cost_control
    d_effect = effect_treatment - effect_control
    base = {"operation": "icer", "delta_cost": d_cost, "delta_effect": d_effect,
            "formula": "ICER = (cost_treatment - cost_control) / (effect_treatment - effect_control)",
            "assumptions": ["cost and effect share one perspective, horizon, currency and price date"]}
    if d_effect == 0:
        if d_cost == 0:
            return _declined("treatment and control have the same cost and the same effect")
        return _declined("the effect difference is 0, so a cost per unit of effect is undefined")
    if d_cost <= 0 and d_effect > 0:
        quadrant, words = "dominant", "the treatment is no more costly and more effective"
    elif d_cost >= 0 and d_effect < 0:
        quadrant, words = "dominated", "the treatment is no less costly and less effective"
    elif d_cost > 0 and d_effect > 0:
        quadrant, words = "north-east", "the treatment is more costly and more effective; the ICER is the cost of each extra unit of effect"
    else:
        quadrant, words = "south-west", "the treatment is less costly and less effective; the ICER is the saving per unit of effect given up"
    base.update({"value": d_cost / d_effect, "display": _display(d_cost / d_effect), "quadrant": quadrant, "direction": words})
    return base


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="operation", required=True)
    a = sub.add_parser("nnt")
    a.add_argument("--control-risk", type=float, required=True)
    a.add_argument("--treatment-risk", type=float, required=True)
    a.add_argument("--arr-ci-low", type=float)
    a.add_argument("--arr-ci-high", type=float)
    b = sub.add_parser("rate-to-risk")
    b.add_argument("--rate", type=float, required=True)
    b.add_argument("--years", type=float, required=True)
    b.add_argument("--per-person-years", type=float, default=1.0)
    b.add_argument("--rate-ci-low", type=float)
    b.add_argument("--rate-ci-high", type=float)
    c = sub.add_parser("risk-under-hr")
    c.add_argument("--control-risk", type=float, required=True)
    c.add_argument("--hr", type=float, required=True)
    c.add_argument("--hr-ci-low", type=float)
    c.add_argument("--hr-ci-high", type=float)
    d = sub.add_parser("icer")
    d.add_argument("--cost-treatment", type=float, required=True)
    d.add_argument("--cost-control", type=float, required=True)
    d.add_argument("--effect-treatment", type=float, required=True)
    d.add_argument("--effect-control", type=float, required=True)
    args = parser.parse_args(argv)
    if args.operation == "nnt":
        out = nnt(args.control_risk, args.treatment_risk, args.arr_ci_low, args.arr_ci_high)
    elif args.operation == "rate-to-risk":
        out = rate_to_risk(args.rate, args.years, args.per_person_years, args.rate_ci_low, args.rate_ci_high)
    elif args.operation == "risk-under-hr":
        out = risk_under_hr(args.control_risk, args.hr, args.hr_ci_low, args.hr_ci_high)
    else:
        out = icer(args.cost_treatment, args.cost_control, args.effect_treatment, args.effect_control)
    json.dump(out, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
