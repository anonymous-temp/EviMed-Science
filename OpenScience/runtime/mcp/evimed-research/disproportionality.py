"""Disproportionality arithmetic for one 2x2 spontaneous-report table, and the signal rule.

Pure functions of four counts; the FAERS reads live in public_sources.adr_signal.

Cells: a = reports with the drug and the reaction, b = the drug with other
reactions, c = other drugs with the reaction, d = the rest; N = a+b+c+d.

- ROR = a*d / (b*c); 95% CI = exp(ln ROR +/- 1.96 SE), SE = sqrt(1/a+1/b+1/c+1/d).
- PRR = (a/(a+b)) / (c/(c+d)); 95% CI = exp(ln PRR +/- 1.96 SE),
  SE = sqrt(1/a - 1/(a+b) + 1/c - 1/(c+d))        (Evans et al. 2001).
- chi-square (1 df) = N (a*d - b*c)^2 / ((a+b)(c+d)(a+c)(b+d)); the Yates form
  uses max(|a*d - b*c| - N/2, 0) in place of |a*d - b*c|.
- crude IC = log2(a N / ((a+b)(a+c))); shrunk IC = log2((a + 0.5) / (E + 0.5)),
  E = (a+b)(a+c)/N, on the observed counts, with the analytic IC025
  approximation IC - 3.3 (a+0.5)^-1/2 - 2 (a+0.5)^-3/2 (Noren et al. 2013,
  Stat Methods Med Res 22:57). The shrinkage is part of the measure, not a
  continuity correction, and is defined for a = 0.
- Continuity correction is explicit, never silent (`correction`):
  "none" (the default) leaves the observed counts, so a zero cell makes the
  ratios that divide by it not estimable (None, named in `notEstimable`);
  "haldane-zero-cell" adds 0.5 to every cell only when some cell is 0
  (Haldane 1956, Anscombe 1956), the managed drug-safety engine's choice;
  "haldane-all-cells" adds 0.5 to every cell of every table. The reported
  cells stay the observed ones either way.
- benjamini_hochberg() adjusts the P values of many tables screened together
  (Benjamini & Hochberg 1995, step-up, monotone).

The signal rule is the managed engine's `signals/rules.py` default
(`项目代码/药物安全分析agent`): at least 3 observed joint reports AND (the ROR
lower 95% limit above 1 OR (PRR >= 2 AND Yates chi-square >= 4)). A table whose
ratios are not estimable has no verdict (`isSignal` None), never a negative one.
"""

import math

Z_95 = 1.96
MIN_CASES = 3
SIGNAL_RULE = (
    "signal = a >= 3 (observed joint reports) AND (ROR 95% CI lower limit > 1 OR (PRR >= 2 AND Yates chi-square >= 4)); "
    "the managed drug-safety engine's default rule"
)
CORRECTIONS = ("none", "haldane-zero-cell", "haldane-all-cells")
CORRECTION_RULES = {
    "none": None,
    "haldane-zero-cell": "0.5 is added to every cell when any cell is 0 (Haldane-Anscombe); the reported cells stay the observed counts",
    "haldane-all-cells": "0.5 is added to every cell of every table (Haldane-Anscombe); the reported cells stay the observed counts",
}
ZERO_CELL_RULE = CORRECTION_RULES["haldane-zero-cell"]


def _chi_square_p(statistic):
    """Upper tail of chi-square on 1 df: erfc(sqrt(x / 2))."""
    return math.erfc(math.sqrt(statistic / 2.0)) if statistic is not None else None


def _log_interval(estimate, se):
    return [math.exp(math.log(estimate) - Z_95 * se), math.exp(math.log(estimate) + Z_95 * se)]


def contingency_metrics(a, b, c, d, correction="none"):
    """All metrics of one table, with the continuity correction named.

    Cells must be non-negative finite counts whose row and column totals are
    positive (a drug and a reaction that exist in the data); otherwise
    ValueError. `correction` is one of CORRECTIONS. The result never depends on
    which metrics a caller displays.
    """
    if correction not in CORRECTIONS:
        raise ValueError("correction must be one of %s." % ", ".join(CORRECTIONS))
    cells = (a, b, c, d)
    if not all(isinstance(value, (int, float)) and math.isfinite(value) and value >= 0 for value in cells):
        raise ValueError("Contingency cells must be non-negative finite counts.")
    if a + b <= 0 or c + d <= 0 or a + c <= 0 or b + d <= 0:
        raise ValueError("A row or column of the table is empty; the metrics are undefined.")
    has_zero = any(value == 0 for value in cells)
    applied = correction == "haldane-all-cells" or (correction == "haldane-zero-cell" and has_zero)
    ca, cb, cc, cd = (value + 0.5 for value in cells) if applied else cells
    n = ca + cb + cc + cd
    not_estimable = []
    if cb > 0 and cc > 0 and ca > 0 and cd > 0:
        ror = (ca * cd) / (cb * cc)
        ror_ci = _log_interval(ror, math.sqrt(1 / ca + 1 / cb + 1 / cc + 1 / cd))
    else:
        ror, ror_ci = None, None
        not_estimable.append("ror")
    if ca > 0 and cc > 0:
        prr = (ca / (ca + cb)) / (cc / (cc + cd))
        prr_ci = _log_interval(prr, math.sqrt(1 / ca - 1 / (ca + cb) + 1 / cc - 1 / (cc + cd)))
    else:
        prr, prr_ci = None, None
        not_estimable.append("prr")
    denominator = (ca + cb) * (cc + cd) * (ca + cc) * (cb + cd)
    chi2 = n * (ca * cd - cb * cc) ** 2 / denominator
    chi2_yates = n * max(abs(ca * cd - cb * cc) - n / 2, 0) ** 2 / denominator
    if ca > 0:
        ic = math.log2((ca * n) / ((ca + cb) * (ca + cc)))
    else:
        ic = None
        not_estimable.append("crudeIc")
    # Shrinkage is on the observed counts whatever the continuity correction: it is defined at a = 0.
    observed_n = a + b + c + d
    expected = (a + b) * (a + c) / observed_n
    shrunk_ic = math.log2((a + 0.5) / (expected + 0.5))
    ic025 = shrunk_ic - 3.3 * (a + 0.5) ** -0.5 - 2 * (a + 0.5) ** -1.5
    checks = {
        "a>=3": a >= MIN_CASES,
        "ror_ci95_lower>1": None if ror_ci is None else ror_ci[0] > 1,
        "prr>=2": None if prr is None else prr >= 2,
        "chi2_yates>=4": chi2_yates >= 4,
    }
    if not checks["a>=3"]:
        is_signal = False
    elif checks["ror_ci95_lower>1"] or (checks["prr>=2"] and checks["chi2_yates>=4"]):
        is_signal = True
    elif checks["ror_ci95_lower>1"] is None or checks["prr>=2"] is None:
        is_signal = None  # a ratio the rule reads is not estimable: no verdict, not a negative one
    else:
        is_signal = False
    return {
        "cells": {"a": a, "b": b, "c": c, "d": d},
        "zeroCellCorrection": {"applied": applied, "correction": correction, "rule": CORRECTION_RULES[correction] if applied else None,
                               "zeroCell": has_zero},
        "notEstimable": not_estimable,
        "ror": ror,
        "ror95CI": ror_ci,
        "prr": prr,
        "prr95CI": prr_ci,
        "chiSquared": chi2,
        "chiSquaredP": _chi_square_p(chi2),
        "chiSquaredYates": chi2_yates,
        "chiSquaredYatesP": _chi_square_p(chi2_yates),
        "crudeIc": ic,
        "expectedCount": expected,
        "shrunkIc": shrunk_ic,
        "ic025": ic025,
        "signal": {
            "isSignal": is_signal,
            "rule": SIGNAL_RULE,
            "checks": checks,
        },
    }


def benjamini_hochberg(p_values):
    """Benjamini-Hochberg adjusted P values (q values), in the input order.

    q_(i) = min over j >= i of min(1, m p_(j) / j) for the ascending order p_(1) <= ... <= p_(m). A None
    stays None and is not counted in m (a table without a P was not tested).
    """
    indexed = [(value, index) for index, value in enumerate(p_values) if value is not None]
    for value, _ in indexed:
        if not (isinstance(value, (int, float)) and math.isfinite(value) and 0 <= value <= 1):
            raise ValueError("P values must lie between 0 and 1.")
    m = len(indexed)
    adjusted = [None] * len(p_values)
    running = 1.0
    for rank, (value, index) in reversed(list(enumerate(sorted(indexed), start=1))):
        running = min(running, m * value / rank)
        adjusted[index] = min(1.0, running)
    return adjusted
