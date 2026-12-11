"""Disproportionality arithmetic for one 2x2 spontaneous-report table, and the signal rule.

Pure functions of four counts; the FAERS reads live in public_sources.adr_signal.

Cells: a = reports with the drug and the reaction, b = the drug with other
reactions, c = other drugs with the reaction, d = the rest; N = a+b+c+d.

- ROR = a*d / (b*c); 95% CI = exp(ln ROR +/- 1.96 SE), SE = sqrt(1/a+1/b+1/c+1/d).
- PRR = (a/(a+b)) / (c/(c+d)); 95% CI = exp(ln PRR +/- 1.96 SE),
  SE = sqrt(1/a - 1/(a+b) + 1/c - 1/(c+d))        (Evans et al. 2001).
- chi-square (1 df) = N (a*d - b*c)^2 / ((a+b)(c+d)(a+c)(b+d)); the Yates form
  uses max(|a*d - b*c| - N/2, 0) in place of |a*d - b*c|.
- crude IC = log2(a N / ((a+b)(a+c))).
- A zero cell makes the ratios undefined: 0.5 is added to every cell
  (Haldane 1956, Anscombe 1956) and the result says so; the cells reported
  stay the observed ones. The managed drug-safety engine does the same.

The signal rule is the managed engine's `signals/rules.py` default
(`项目代码/药物安全分析agent`): at least 3 observed joint reports AND (the ROR
lower 95% limit above 1 OR (PRR >= 2 AND Yates chi-square >= 4)).
"""

import math

Z_95 = 1.96
MIN_CASES = 3
SIGNAL_RULE = (
    "signal = a >= 3 (observed joint reports) AND (ROR 95% CI lower limit > 1 OR (PRR >= 2 AND Yates chi-square >= 4)); "
    "the managed drug-safety engine's default rule"
)
ZERO_CELL_RULE = "0.5 is added to every cell when any cell is 0 (Haldane-Anscombe); the reported cells stay the observed counts"


def contingency_metrics(a, b, c, d):
    """All metrics of one table with the zero-cell correction named.

    Cells must be non-negative finite counts whose row and column totals are
    positive (a drug and a reaction that exist in the data); otherwise
    ValueError. The result never depends on which metrics a caller displays.
    """
    cells = (a, b, c, d)
    if not all(isinstance(value, (int, float)) and math.isfinite(value) and value >= 0 for value in cells):
        raise ValueError("Contingency cells must be non-negative finite counts.")
    if a + b <= 0 or c + d <= 0 or a + c <= 0 or b + d <= 0:
        raise ValueError("A row or column of the table is empty; the metrics are undefined.")
    corrected = any(value == 0 for value in cells)
    ca, cb, cc, cd = (value + 0.5 for value in cells) if corrected else cells
    n = ca + cb + cc + cd
    ror = (ca * cd) / (cb * cc)
    ror_se = math.sqrt(1 / ca + 1 / cb + 1 / cc + 1 / cd)
    prr = (ca / (ca + cb)) / (cc / (cc + cd))
    prr_se = math.sqrt(1 / ca - 1 / (ca + cb) + 1 / cc - 1 / (cc + cd))
    denominator = (ca + cb) * (cc + cd) * (ca + cc) * (cb + cd)
    chi2 = n * (ca * cd - cb * cc) ** 2 / denominator
    chi2_yates = n * max(abs(ca * cd - cb * cc) - n / 2, 0) ** 2 / denominator
    ic = math.log2((ca * n) / ((ca + cb) * (ca + cc)))
    checks = {
        "a>=3": a >= MIN_CASES,
        "ror_ci95_lower>1": math.exp(math.log(ror) - Z_95 * ror_se) > 1,
        "prr>=2": prr >= 2,
        "chi2_yates>=4": chi2_yates >= 4,
    }
    return {
        "cells": {"a": a, "b": b, "c": c, "d": d},
        "zeroCellCorrection": {"applied": corrected, "rule": ZERO_CELL_RULE if corrected else None},
        "ror": ror,
        "ror95CI": [math.exp(math.log(ror) - Z_95 * ror_se), math.exp(math.log(ror) + Z_95 * ror_se)],
        "prr": prr,
        "prr95CI": [math.exp(math.log(prr) - Z_95 * prr_se), math.exp(math.log(prr) + Z_95 * prr_se)],
        "chiSquared": chi2,
        "chiSquaredYates": chi2_yates,
        "crudeIc": ic,
        "signal": {
            "isSignal": checks["a>=3"] and (checks["ror_ci95_lower>1"] or (checks["prr>=2"] and checks["chi2_yates>=4"])),
            "rule": SIGNAL_RULE,
            "checks": checks,
        },
    }
