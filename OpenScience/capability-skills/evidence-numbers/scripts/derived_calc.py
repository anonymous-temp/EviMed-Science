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
  ni-verdict   a non-inferiority verdict from a confidence interval and the
               prespecified margin: the six cases A-F of the CONSORT extension
               for non-inferiority and equivalence trials (Piaggio G, et al.
               JAMA 2012;308:2594-604, figure). The verdict compares interval
               ends with the margin and with no difference; a point estimate
               or a significance label is not read.
  interaction  the difference between two independent estimates (a subgroup
               interaction): for ratios the ratio of ratios on the log scale,
               SE_diff = sqrt(SE_1^2 + SE_2^2), each SE recovered from its 95%
               interval (Altman DG, Bland JM. Interaction revisited: the
               difference between two estimates. BMJ 2003;326:219).
  ci-p         the P value from an estimate and its 95% interval, or the 95%
               interval from an estimate and its P value (Altman DG, Bland JM.
               BMJ 2011;343:d2304 and d2090): SE = (upper - lower) / (2 x 1.96)
               on the analysis scale (log for ratios), z = estimate / SE.

Standard library only (Python 3.10).
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from statistics import NormalDist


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


# ---- comparisons of an interval with a margin, with another estimate, with a P value ------------

Z_975 = NormalDist().inv_cdf(0.975)
_SCALES = ("difference", "ratio")
_DIRECTIONS = ("higher-better", "lower-better")


def _two_sided_p(z: float) -> float:
    """Exact two-sided normal tail probability, erfc(|z| / sqrt 2)."""
    return math.erfc(abs(z) / math.sqrt(2.0))


def _analysis_scale(value: float, scale: str) -> float:
    return math.log(value) if scale == "ratio" else value


def ni_verdict(ci_low: float, ci_high: float, margin: float, scale: str, direction: str,
               estimate: float | None = None) -> dict:
    """Classify a non-inferiority result as in Piaggio et al. 2012 (CONSORT NI, figure).

    ``margin`` is the non-inferiority boundary on the reported scale, on the worse side of no
    difference: for a difference where higher is better it is below 0 (for example -10), where lower
    is better above 0; for a ratio where lower is better it is above 1 (for example 1.3), where higher
    is better below 1. An interval end that touches the margin or no difference has not excluded it.
    """
    if scale not in _SCALES:
        return _declined("scale must be difference or ratio")
    if direction not in _DIRECTIONS:
        return _declined("direction must be higher-better or lower-better (which side of no difference favours the new treatment)")
    values = (ci_low, ci_high, margin) + (() if estimate is None else (estimate,))
    if not _finite(*values):
        return _declined("an input is not a finite number")
    if ci_low > ci_high:
        return _declined("the interval is not ordered (low must not exceed high)")
    if scale == "ratio" and min(values) <= 0:
        return _declined("a ratio, its interval and its margin must be above 0")
    if estimate is not None and not ci_low <= estimate <= ci_high:
        return _declined("the estimate lies outside its own interval")
    null = 1.0 if scale == "ratio" else 0.0
    # Benefit axis: larger is better for the new treatment, no difference at 0, the margin below 0.
    sign = 1.0 if direction == "higher-better" else -1.0
    bound = sign * (_analysis_scale(margin, scale) - _analysis_scale(null, scale))
    if not bound < 0:
        return _declined("the margin must lie on the worse side of no difference for this direction "
                         "(%s %s: a margin %s %s)" % (scale, direction,
                                                     "below" if direction == "higher-better" else "above", null))
    ends = sorted(sign * (_analysis_scale(v, scale) - _analysis_scale(null, scale)) for v in (ci_low, ci_high))
    low, high = ends
    if low > 0:
        case, verdict, words = "A", "superior", "the interval lies wholly on the better side of no difference: non-inferior and superior"
    elif low > bound and high > 0:
        case, verdict, words = "B", "noninferior", "the interval lies above the margin and includes no difference: non-inferior"
    elif low > bound:
        case, verdict, words = "C", "noninferior", ("the interval lies above the margin but wholly on the worse side of no "
                                                    "difference: non-inferior, yet statistically worse than the comparator")
    elif high > 0:
        case, verdict, words = "D", "inconclusive", ("the interval includes both the margin and no difference: "
                                                     "non-inferiority is not shown and inferiority is not shown")
    elif high >= bound:
        case, verdict, words = "E", "inconclusive", ("the interval includes the margin and lies wholly on the worse side of "
                                                     "no difference: non-inferiority is not shown; worse than the comparator "
                                                     "but not shown to be worse by more than the margin")
    else:
        case, verdict, words = "F", "inferior", "the interval lies wholly beyond the margin on the worse side: inferior"
    return {
        "operation": "ni-verdict", "value": verdict, "display": verdict, "case": case, "direction": words,
        "noninferiorityShown": verdict in ("superior", "noninferior"),
        "inferiorityShown": verdict == "inferior",
        "statisticallyWorse": case in ("C", "E", "F"),
        "inputs": {"ciLow": ci_low, "ciHigh": ci_high, "margin": margin, "scale": scale, "direction": direction,
                   **({} if estimate is None else {"estimate": estimate})},
        "formula": ("compare both interval ends with the margin and with no difference (%s); an end equal to either has "
                    "not excluded it (Piaggio et al., JAMA 2012;308:2594, CONSORT NI figure, cases A-F)" % null),
        "assumptions": ["the interval is the prespecified one (two-sided 95% or one-sided 97.5%) for the prespecified "
                        "analysis population", "the margin is the prespecified one, on the same scale and direction"],
    }


def _se_from_interval(low: float, high: float, scale: str) -> float:
    return (_analysis_scale(high, scale) - _analysis_scale(low, scale)) / (2 * Z_975)


def interaction(estimate_1: float, ci_low_1: float, ci_high_1: float, estimate_2: float, ci_low_2: float,
                ci_high_2: float, scale: str) -> dict:
    """The difference between two independent estimates with its interval and P (Altman & Bland 2003)."""
    if scale not in _SCALES:
        return _declined("scale must be difference or ratio")
    values = (estimate_1, ci_low_1, ci_high_1, estimate_2, ci_low_2, ci_high_2)
    if not _finite(*values):
        return _declined("an input is not a finite number")
    if scale == "ratio" and min(values) <= 0:
        return _declined("ratios and their intervals must be above 0")
    for est, low, high in ((estimate_1, ci_low_1, ci_high_1), (estimate_2, ci_low_2, ci_high_2)):
        if not low < high:
            return _declined("each interval must have low below high")
        if not low <= est <= high:
            return _declined("an estimate lies outside its own interval")
    se_1, se_2 = _se_from_interval(ci_low_1, ci_high_1, scale), _se_from_interval(ci_low_2, ci_high_2, scale)
    difference = _analysis_scale(estimate_1, scale) - _analysis_scale(estimate_2, scale)
    se = math.hypot(se_1, se_2)
    z = difference / se
    low, high = difference - Z_975 * se, difference + Z_975 * se
    if scale == "ratio":
        value, interval, label = math.exp(difference), {"low": math.exp(low), "high": math.exp(high)}, "ratio of ratios"
    else:
        value, interval, label = difference, {"low": low, "high": high}, "difference of differences"
    return {
        "operation": "interaction", "value": value, "display": _display(value), "measure": label,
        "interval": interval, "z": z, "p": _two_sided_p(z), "seDifference": se,
        "formula": ("d = %s(E1) - %s(E2); SE_i = (upper_i - lower_i) / (2 x 1.959964); SE_d = sqrt(SE_1^2 + SE_2^2); "
                    "95%% CI d +/- 1.959964 SE_d; z = d / SE_d; two-sided normal P (Altman & Bland, BMJ 2003;326:219)"
                    % (("log",) * 2 if scale == "ratio" else ("",) * 2)),
        "assumptions": ["the two estimates come from independent groups (separate subgroups, not overlapping samples)",
                        "each interval is a symmetric 95% Wald interval on the analysis scale (log for ratios)",
                        "a test of interaction has low power; a non-significant P does not show that the effects are equal"],
    }


def ci_p(estimate: float, scale: str, ci_low: float | None = None, ci_high: float | None = None,
         p: float | None = None) -> dict:
    """P from an estimate and its 95% interval, or the 95% interval from an estimate and its P (Altman & Bland 2011)."""
    if scale not in _SCALES:
        return _declined("scale must be difference or ratio")
    has_ci = ci_low is not None or ci_high is not None
    if has_ci == (p is not None):
        return _declined("give either both interval ends or a P value, not both and not neither")
    null = 1.0 if scale == "ratio" else 0.0
    if has_ci:
        if ci_low is None or ci_high is None:
            return _declined("give both ends of the interval")
        if not _finite(estimate, ci_low, ci_high):
            return _declined("an input is not a finite number")
        if scale == "ratio" and min(estimate, ci_low, ci_high) <= 0:
            return _declined("a ratio and its interval must be above 0")
        if not ci_low < ci_high or not ci_low <= estimate <= ci_high:
            return _declined("the interval must be ordered and contain the estimate")
        centre = (_analysis_scale(ci_low, scale) + _analysis_scale(ci_high, scale)) / 2
        se = _se_from_interval(ci_low, ci_high, scale)
        z = _analysis_scale(estimate, scale) / se if scale == "difference" else math.log(estimate) / se
        exact = _two_sided_p(z)
        approximate = math.exp(-0.717 * abs(z) - 0.416 * z * z)
        asymmetry = abs(centre - _analysis_scale(estimate, scale)) / se
        result = {
            "operation": "ci-p", "direction": "p-from-ci", "value": exact, "display": "%.2g" % exact, "z": z, "se": se,
            "altmanBlandApproximation": approximate,
            "excludesNoDifference": not (ci_low <= null <= ci_high),
            "formula": ("SE = (%s(upper) - %s(lower)) / (2 x 1.959964); z = %s(estimate) / SE; P = erfc(|z| / sqrt 2); "
                        "Altman & Bland's approximation P = exp(-0.717 z - 0.416 z^2) is given beside it (BMJ 2011;343:d2304)"
                        % (("log",) * 3 if scale == "ratio" else ("",) * 3)),
            "assumptions": ["the interval is a symmetric 95% Wald interval on the analysis scale (log for ratios)",
                            "the test is a two-sided z test of no difference; an exact, t-based or adjusted P can differ"],
        }
        if asymmetry > 0.1:
            result["note"] = ("the estimate is not at the centre of its interval on the analysis scale (off by %.2f SE): the "
                              "interval may not be a Wald interval, so the recomputed P is approximate" % asymmetry)
        return result
    if not _finite(estimate, p):
        return _declined("an input is not a finite number")
    if not 0.0 < p < 1.0:
        return _declined("a P value must lie strictly between 0 and 1 (a reported P = 1 or P < 0.001 has no exact z)")
    if scale == "ratio" and estimate <= 0:
        return _declined("a ratio must be above 0")
    position = _analysis_scale(estimate, scale)
    if position == 0:
        return _declined("an estimate of no difference gives z = 0, so its standard error cannot be recovered from P")
    z = NormalDist().inv_cdf(1 - p / 2)
    se = abs(position) / z
    low, high = position - Z_975 * se, position + Z_975 * se
    interval = {"low": math.exp(low), "high": math.exp(high)} if scale == "ratio" else {"low": low, "high": high}
    return {
        "operation": "ci-p", "direction": "ci-from-p", "value": interval, "display": "%s to %s" % (_display(interval["low"]), _display(interval["high"])),
        "interval": interval, "z": z, "se": se,
        "formula": ("z = Phi^-1(1 - P/2); SE = |%s(estimate)| / z; 95%% CI = estimate +/- 1.959964 SE on the analysis scale "
                    "(Altman & Bland, BMJ 2011;343:d2090)" % ("log" if scale == "ratio" else "")),
        "assumptions": ["the P value comes from a two-sided z (Wald) test of the same estimate",
                        "a rounded P (for example 0.04) gives a correspondingly approximate interval"],
    }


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
    e = sub.add_parser("ni-verdict")
    e.add_argument("--ci-low", type=float, required=True)
    e.add_argument("--ci-high", type=float, required=True)
    e.add_argument("--margin", type=float, required=True)
    e.add_argument("--scale", choices=_SCALES, required=True)
    e.add_argument("--direction", choices=_DIRECTIONS, required=True)
    e.add_argument("--estimate", type=float)
    f = sub.add_parser("interaction")
    for index in ("1", "2"):
        f.add_argument("--estimate-" + index, type=float, required=True)
        f.add_argument("--ci-low-" + index, type=float, required=True)
        f.add_argument("--ci-high-" + index, type=float, required=True)
    f.add_argument("--scale", choices=_SCALES, required=True)
    g = sub.add_parser("ci-p")
    g.add_argument("--estimate", type=float, required=True)
    g.add_argument("--scale", choices=_SCALES, required=True)
    g.add_argument("--ci-low", type=float)
    g.add_argument("--ci-high", type=float)
    g.add_argument("--p", type=float)
    args = parser.parse_args(argv)
    if args.operation == "ni-verdict":
        out = ni_verdict(args.ci_low, args.ci_high, args.margin, args.scale, args.direction, args.estimate)
    elif args.operation == "interaction":
        out = interaction(args.estimate_1, args.ci_low_1, args.ci_high_1, args.estimate_2, args.ci_low_2,
                          args.ci_high_2, args.scale)
    elif args.operation == "ci-p":
        out = ci_p(args.estimate, args.scale, args.ci_low, args.ci_high, args.p)
    elif args.operation == "nnt":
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
