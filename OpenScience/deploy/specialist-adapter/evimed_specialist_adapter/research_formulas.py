"""Closed-form research calculations the adapter runs itself: MR power, MR sample-overlap bias, reporting consistency.

Each function reads a validated plain dict and returns plain JSON values. A value the inputs cannot support is a
`FormulaRefusal` under a named code; nothing is assumed in its place. No input is read from a model's prose: the model
extracts the numbers, the code decides.

- Mendelian randomization power for one allele score (Brion, Shakhbazov & Visscher 2013, Int J Epidemiol 42:1497;
  Burgess 2014, Int J Epidemiol 43:922). The two-stage estimator of a causal effect beta, per SD of the exposure, has
  standard error 1 / sqrt(N R^2) for an outcome in SD units, and 1 / sqrt(N R^2 phi (1 - phi)) on the log-odds scale
  for a binary outcome with case fraction phi. Power at two-sided alpha is
  Phi(|beta| / SE - z) + Phi(-|beta| / SE - z), z = Phi^-1(1 - alpha / 2); at beta = 0 it is alpha. Power needs a
  causal effect: without one the method computes the minimum detectable effect at a stated power instead, and with
  neither it refuses (no effect-free "power").
- Bias from sample overlap in two-sample MR (Burgess, Davies & Thompson 2016, Genet Epidemiol 40:597): the inverse
  variance weighted estimate is biased towards the observational association by about
  overlap x (observational - causal) / mean F, so the relative bias is overlap / F.
- Reporting consistency of printed statistics: the P value of a test statistic and its degrees of freedom
  (statcheck, Nuijten et al. 2016, Behav Res Methods 48:1205), a P value and its confidence interval (Altman & Bland
  2011, BMJ 343:d2304), a mean of integer data and its sample size (GRIM, Brown & Heathers 2017, Soc Psychol Personal
  Sci 8:363) and a percentage and its count (n / N). Each item is consistent, inconsistent or not checkable, and a
  missing degree of freedom is not checkable, never consistent. Every printed value is taken to be rounded: the
  recomputed range covers half a unit of its last printed decimal either way.
"""
from __future__ import annotations

import math
from statistics import NormalDist

_NORMAL = NormalDist()
Z_975 = _NORMAL.inv_cdf(0.975)


def _norm_cdf(x: float) -> float:
    from scipy import stats
    return float(stats.norm.cdf(x))


class FormulaRefusal(ValueError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# ---- Mendelian randomization ----------------------------------------------------------------------------------

def _power_at(beta: float, se: float, z: float) -> float:
    shift = abs(beta) / se
    return _norm_cdf(shift - z) + _norm_cdf(-shift - z)


def mr_power(value: dict) -> dict:
    """Power, or the minimum detectable causal effect, of a one-sample-size MR analysis."""
    outcome = value["outcome"]
    n, alpha = value["sampleSize"], value.get("alpha", 0.05)
    if not 0 < alpha < 1:
        raise FormulaRefusal("replay_input_invalid")
    if "r2" in value:
        r2, r2_source = value["r2"], "r2"
    else:
        # F = (N_x - k - 1) / k * R^2 / (1 - R^2), solved for R^2 on the exposure sample.
        k, f, n_x = value["instruments"], value["meanF"], value["exposureSampleSize"]
        if n_x <= k + 1:
            raise FormulaRefusal("replay_input_invalid")
        r2, r2_source = k * f / (n_x - k - 1 + k * f), "meanF"
    if not 0 < r2 < 1:
        raise FormulaRefusal("replay_input_invalid")
    if outcome == "binary":
        phi = value.get("caseFraction")
        if phi is None:
            raise FormulaRefusal("replay_input_invalid")
        if not 0 < phi < 1:
            raise FormulaRefusal("replay_input_invalid")
        se = 1 / math.sqrt(n * r2 * phi * (1 - phi))
    else:
        if "caseFraction" in value:
            raise FormulaRefusal("replay_input_invalid")
        se = 1 / math.sqrt(n * r2)
    from scipy import stats
    z = float(stats.norm.ppf(1 - alpha / 2))
    has_effect = "causalEffect" in value or "oddsRatio" in value
    if has_effect == ("targetPower" in value):
        # Power is power to detect an effect: without one there is no power to state (W2-8), only, given a target
        # power, the smallest effect the data could detect.
        raise FormulaRefusal("replay_input_invalid")
    result = {"outcome": outcome, "sampleSize": n, "alpha": alpha, "r2": r2, "r2From": r2_source,
              "standardError": se, "zCritical": z}
    if has_effect:
        if "oddsRatio" in value:
            if outcome != "binary" or "causalEffect" in value:
                raise FormulaRefusal("replay_input_invalid")
            beta = math.log(value["oddsRatio"])
        else:
            beta = value["causalEffect"]
        result.update({"causalEffect": beta, "power": _power_at(beta, se, z), "nonCentrality": (beta / se) ** 2})
        return result
    target = value["targetPower"]
    if not alpha < target < 1:
        raise FormulaRefusal("replay_input_invalid")
    # Power rises strictly with |beta| from alpha at 0: bisection on the scale of the standard error.
    low, high = 0.0, se * 64
    for _ in range(200):
        middle = (low + high) / 2
        low, high = (middle, high) if _power_at(middle, se, z) < target else (low, middle)
    result.update({"targetPower": target, "minimumDetectableEffect": high})
    if outcome == "binary":
        result["minimumDetectableOddsRatio"] = math.exp(high)
    return result


def mr_overlap_bias(value: dict) -> dict:
    """Approximate bias of a two-sample IVW estimate from overlapping samples (Burgess, Davies & Thompson 2016)."""
    overlap, mean_f = value["overlapFraction"], value["meanF"]
    if not 0 <= overlap <= 1 or mean_f <= 0:
        raise FormulaRefusal("replay_input_invalid")
    observational, causal = value["observationalEstimate"], value.get("causalEstimate", 0.0)
    relative = overlap / mean_f
    return {"overlapFraction": overlap, "meanF": mean_f, "observationalEstimate": observational, "causalEstimate": causal,
            "relativeBias": relative, "approximateBias": relative * (observational - causal),
            "biasDirection": "towards the observational association" if observational != causal and overlap > 0 else "none"}


# ---- reporting consistency -------------------------------------------------------------------------------------

def _decimals(number: float, stated: int | None) -> int:
    """The printed decimals of a number: stated, or read from its shortest representation (which can only drop a
    trailing zero, so the rounding range it implies is never narrower than the printed one)."""
    if stated is not None:
        return stated
    text = repr(float(number))
    if "e" in text or "E" in text:
        return 6
    return len(text.split(".")[1].rstrip("0")) if "." in text else 0


def _half_unit(decimals: int) -> float:
    return 0.5 * 10.0 ** -decimals


def _test_p(test: str, statistic: float, df1, df2) -> float:
    from scipy import stats
    if test == "z":
        return 2 * _NORMAL.cdf(-abs(statistic))
    if test == "t":
        return float(2 * stats.t.sf(abs(statistic), df1))
    if test == "r":
        if abs(statistic) >= 1:
            return 0.0
        t = statistic * math.sqrt(df1 / (1 - statistic * statistic))
        return float(2 * stats.t.sf(abs(t), df1))
    if test == "chi2":
        return float(stats.chi2.sf(statistic, df1))
    return float(stats.f.sf(statistic, df1, df2))


def _compare_p(p_range: tuple[float, float], reported: float, comparison: str, p_decimals: int) -> bool:
    low, high = p_range
    if comparison == "<":
        return low < reported
    if comparison == ">":
        return high > reported
    half = _half_unit(p_decimals)
    return high >= reported - half - 1e-15 and low <= reported + half + 1e-15


def _check_test(item: dict) -> dict:
    test, statistic = item["test"], item["statistic"]
    df1, df2 = item.get("df1"), item.get("df2")
    needed = {"z": (), "t": ("df1",), "r": ("df1",), "chi2": ("df1",), "F": ("df1", "df2")}[test]
    missing = [name for name in needed if item.get(name) is None]
    if missing:
        return {"status": "not_checkable", "reason": "degrees of freedom not reported: " + ", ".join(missing)}
    if (test in ("chi2", "F") and statistic < 0) or any(item[name] <= 0 for name in needed):
        return {"status": "not_checkable", "reason": "the statistic or a degree of freedom is outside its range"}
    half = _half_unit(_decimals(statistic, item.get("statisticDecimals")))
    edges = [statistic - half, statistic + half]
    if test in ("chi2", "F"):
        edges = [max(edge, 0.0) for edge in edges]
    if test == "r":
        edges = [min(max(edge, -0.999999999), 0.999999999) for edge in edges]
    # P falls as |statistic| grows, so the range of P comes from the two ends of the statistic's rounding range,
    # or reaches 1 when that range contains 0.
    ps = [_test_p(test, edge, df1, df2) for edge in edges]
    if test in ("z", "t", "r") and edges[0] <= 0 <= edges[1]:
        ps.append(1.0)
    p_range = (min(ps), max(ps))
    recomputed = _test_p(test, statistic, df1, df2)
    reported, comparison = item["reportedP"], item.get("comparison", "=")
    consistent = _compare_p(p_range, reported, comparison, _decimals(reported, item.get("pDecimals")))
    out = {"status": "consistent" if consistent else "inconsistent", "recomputedP": recomputed,
           "recomputedPLow": p_range[0], "recomputedPHigh": p_range[1]}
    if not consistent:
        reported_significant = reported < 0.05 if comparison in ("=", "<") else False
        out["decisionError"] = reported_significant != (recomputed < 0.05)
    return out


def _check_ci_p(item: dict) -> dict:
    scale, estimate, low, high = item["scale"], item["estimate"], item["ciLow"], item["ciHigh"]
    if scale == "ratio" and min(estimate, low, high) <= 0:
        return {"status": "not_checkable", "reason": "a ratio or interval end is not above 0"}
    if not low < high or not low <= estimate <= high:
        return {"status": "not_checkable", "reason": "the interval is not ordered around its estimate"}
    stated = item.get("ciDecimals")
    half = _half_unit(stated if stated is not None else max(_decimals(v, None) for v in (estimate, low, high)))
    transform = math.log if scale == "ratio" else (lambda v: v)
    ps = []
    for e in (estimate - half, estimate + half):
        for lo in (low - half, low + half):
            for hi in (high - half, high + half):
                if scale == "ratio" and min(e, lo, hi) <= 0 or not lo < hi:
                    continue
                se = (transform(hi) - transform(lo)) / (2 * Z_975)
                ps.append(2 * _NORMAL.cdf(-abs(transform(e)) / se))
    if not ps:
        return {"status": "not_checkable", "reason": "the printed precision leaves no interval to recompute from"}
    se = (transform(high) - transform(low)) / (2 * Z_975)
    recomputed = 2 * _NORMAL.cdf(-abs(transform(estimate)) / se)
    p_range = (min(ps), max(ps))
    reported, comparison = item["reportedP"], item.get("comparison", "=")
    consistent = _compare_p(p_range, reported, comparison, _decimals(reported, item.get("pDecimals")))
    return {"status": "consistent" if consistent else "inconsistent", "recomputedP": recomputed,
            "recomputedPLow": p_range[0], "recomputedPHigh": p_range[1]}


def _check_grim(item: dict) -> dict:
    mean, n, items = item["mean"], item["n"], item.get("items", 1)
    decimals = _decimals(mean, item.get("decimals"))
    granularity = n * items
    if granularity >= 10 ** decimals:
        # Every mean at this precision is reachable with this many integer responses: GRIM cannot tell.
        return {"status": "not_checkable", "reason": "n x items is at least 10^decimals, so every printed mean is possible"}
    half = _half_unit(decimals)
    total = mean * granularity
    candidates = {math.floor(total), math.ceil(total)}
    possible = [t for t in candidates if abs(t / granularity - mean) <= half + 1e-12]
    nearest = min(candidates, key=lambda t: abs(t / granularity - mean))
    return {"status": "consistent" if possible else "inconsistent", "nearestPossibleMean": nearest / granularity}


def _check_percent(item: dict) -> dict:
    numerator, denominator, percent = item["numerator"], item["denominator"], item["percent"]
    if numerator > denominator:
        return {"status": "inconsistent", "recomputedPercent": 100 * numerator / denominator,
                "reason": "the count exceeds its denominator"}
    recomputed = 100 * numerator / denominator
    half = _half_unit(_decimals(percent, item.get("decimals")))
    return {"status": "consistent" if abs(recomputed - percent) <= half + 1e-9 else "inconsistent",
            "recomputedPercent": recomputed}


CHECKS = {"test": _check_test, "ci_p": _check_ci_p, "grim": _check_grim, "percent": _check_percent}
STATUSES = ("consistent", "inconsistent", "not_checkable")


def review_consistency(items: list[dict]) -> dict:
    """Each extracted item checked by its kind; the counts say how many were checked at all."""
    checked = []
    for item in items:
        outcome = CHECKS[item["kind"]](item)
        checked.append({"id": item["id"], "kind": item["kind"], **outcome})
    counts = {status: sum(1 for row in checked if row["status"] == status) for status in STATUSES}
    return {"items": checked, "counts": {**counts, "extracted": len(checked),
                                         "checked": counts["consistent"] + counts["inconsistent"],
                                         "decisionErrors": sum(1 for row in checked if row.get("decisionError"))}}
