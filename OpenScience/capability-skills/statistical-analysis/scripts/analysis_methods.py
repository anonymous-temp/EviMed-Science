#!/usr/bin/env python3
"""Reference-checked implementations of the methods an ordinary clinical data analysis meets most.

Two-group comparison, contingency tables, linear and logistic regression, Kaplan-Meier, the log-rank
test, Cox regression, multiplicity adjustment and covariate balance. They are an option, not a registry:
a run may use them, or its own code with the same care. What they add is what a script written in a hurry
leaves out:

- every result carries the method record it ran (`analysis_method_records.json`: assumptions, inputs,
  refusals, diagnostics, references), the digest of that record and of this file, no seed (nothing here
  draws a random number) and the versions of the libraries it ran on;
- the data are looked at before the model is fitted. Missing values are counted, repeated measurements
  are not treated as independent, censoring is read as censoring, a table with a zero cell is not given
  a ratio, a model the data cannot identify (collinear predictors, perfect separation, no events in a
  group) is declined, and covariate imbalance and unadjusted multiplicity are named;
- a computation the data cannot support is declined as `status: "unsupported"` with a named reason and
  returns normally. It never raises on data, never returns zero or NaN as an estimate, and never takes
  another analysis down: the caller keeps every other result.

Each function returns one entry shaped for `analysis-results.json`
(`{id, status, method, estimand, n, estimate, interval, pValue, warnings}` plus `values`, `diagnostics`,
`methodRecord`, `seeded`, `seed`, `environment`). Diagnostics are labels: they never change a number and
never withhold a result. The statistics come from scipy and statsmodels where those implement them and
from short, tested code where they do not (Kaplan-Meier, the log-rank test, the proportional-hazards score test).

Used from a run's own script:

    from analysis_methods import compare_groups, cox_regression
    results = {"schemaVersion": 1, "analyses": [compare_groups(df["bp"], df["arm"], contrast=("drug", "placebo")),
                                                 cox_regression(df["days"], df["died"], df[["age", "arm_drug"]])]}
"""
from __future__ import annotations

import hashlib
import importlib.metadata
import json
import math
import platform
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from scipy import optimize, stats

RECORDS_FILE = "analysis_method_records.json"
MODULE_SHA256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
_RECORDS: dict[str, Any] | None = None

NOTICE, WARNING = "notice", "warning"
Z_975 = 1.959963984540054


# -- records, identity, environment -----------------------------------------------------------------------

def method_records() -> dict[str, Any]:
    """The method records shipped beside this module (read once)."""
    global _RECORDS
    if _RECORDS is None:
        loaded = json.loads(Path(__file__).with_name(RECORDS_FILE).read_text(encoding="utf-8"))
        if not isinstance(loaded, dict) or loaded.get("schemaVersion") != 1 or not isinstance(loaded.get("methods"), dict):
            raise ValueError("The analysis method records are unreadable.")
        _RECORDS = loaded["methods"]
    return _RECORDS


def _canonical(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def method_identity(method: str) -> dict[str, str]:
    """The record's id, version and digest, and the digest of this file: what a result says it ran."""
    record = method_records()[method]
    return {"id": method, "version": record["version"], "digest": hashlib.sha256(_canonical(record)).hexdigest(),
            "codeSha256": MODULE_SHA256}


def environment() -> dict[str, Any]:
    """The interpreter and library versions this result was computed on."""
    versions = {}
    for name in ("numpy", "scipy", "pandas", "statsmodels"):
        try:
            versions[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            versions[name] = None
    return {"python": platform.python_version(), "implementation": platform.python_implementation(),
            "platform": sys.platform, "machine": platform.machine(), "packages": versions}


def _diagnostic(code: str, severity: str, **detail: Any) -> dict[str, Any]:
    return {"code": code, "severity": severity, **({"detail": detail} if detail else {})}


def _finite(value: Any) -> float | None:
    """A float, or None for anything that is not finite: a non-finite estimate is never reported."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _shares(counts: dict[str, int], denominator: int) -> dict[str, dict[str, Any]]:
    """Exact group or category counts, denominator, proportion and percentage."""
    denom = int(denominator)
    out: dict[str, dict[str, Any]] = {}
    for key, count in counts.items():
        n_value = int(count)
        out[str(key)] = {
            "n": n_value,
            "denominator": denom,
            "proportion": float(n_value / denom) if denom > 0 else None,
            "percent": float(100.0 * n_value / denom) if denom > 0 else None,
        }
    return out


def _entry(method: str, label: str | None, *, status: str = "complete", estimand: str, n: dict[str, Any],
           estimate: float | None = None, interval: tuple[float, float] | None = None, level: float = 0.95,
           p_value: float | None = None, values: dict[str, Any] | None = None, diagnostics: list[dict[str, Any]] | None = None,
           reason: str | None = None) -> dict[str, Any]:
    diagnostics = diagnostics or []
    low, high = (None, None) if interval is None else (_finite(interval[0]), _finite(interval[1]))
    return {"id": label or method, "status": status, "method": method, "estimand": estimand, "n": n,
            "estimate": _finite(estimate), "interval": None if low is None and high is None else {"lower": low, "upper": high, "level": level},
            "pValue": _finite(p_value), "values": values or {},
            "warnings": [item["code"] for item in diagnostics if item["severity"] == WARNING],
            "diagnostics": diagnostics, **({"reason": reason} if reason else {}),
            "methodRecord": method_identity(method), "seeded": False, "seed": None, "environment": environment()}


def _declined(method: str, label: str | None, code: str, *, estimand: str | None = None, n: dict[str, Any] | None = None,
              diagnostics: list[dict[str, Any]] | None = None, **detail: Any) -> dict[str, Any]:
    """This one computation declined, under the record's name for why. The caller keeps every other result."""
    record = method_records()[method]
    refusal = next((item for item in record["refusals"] if item["code"] == code), None)
    if refusal is None:
        raise ValueError(f"{code} is not a refusal of {method}")
    entry = _entry(method, label, status="unsupported", estimand=estimand or record["estimand"], n=n or {},
                   diagnostics=[*(diagnostics or []), _diagnostic(code, WARNING, **detail)], reason=code)
    entry["message"] = refusal["when"]
    return entry


# -- reading the data -----------------------------------------------------------------------------------------

def _series(value: Any, name: str) -> pd.Series:
    if isinstance(value, pd.Series):
        return value.reset_index(drop=True).rename(name)
    return pd.Series(list(value) if not isinstance(value, np.ndarray) else value.tolist(), name=name)


def _frame(columns: dict[str, Any]) -> pd.DataFrame:
    frame = pd.DataFrame({name: _series(value, name) for name, value in columns.items()})
    if len({len(_series(value, name)) for name, value in columns.items()}) != 1:
        raise ValueError("every column must have the same number of rows")
    return frame


def _design(X: Any, names: list[str] | None) -> pd.DataFrame:
    if isinstance(X, pd.Series):
        X = X.to_frame()
    if isinstance(X, pd.DataFrame):
        frame = X.reset_index(drop=True).copy()
    else:
        array = np.asarray(X, dtype=object)
        if array.ndim == 1:
            array = array.reshape(-1, 1)
        frame = pd.DataFrame(array, columns=names or [f"x{index + 1}" for index in range(array.shape[1])])
    if names and len(names) == frame.shape[1]:
        frame.columns = names
    frame.columns = [str(column) for column in frame.columns]
    return frame.apply(pd.to_numeric, errors="coerce")


def _missing_diagnostics(before: int, after: int, groups_before: pd.Series | None = None, groups_after: pd.Series | None = None) -> list[dict[str, Any]]:
    found = []
    if after < before:
        found.append(_diagnostic("missing_values_dropped", NOTICE, rowsDropped=before - after, rowsKept=after, rowsRead=before))
        if groups_before is not None and groups_after is not None and len(groups_before.dropna().unique()) >= 2:
            read = groups_before.value_counts()
            kept = groups_after.value_counts()
            share = {level: 1 - kept.get(level, 0) / read[level] for level in read.index}
            if max(share.values()) - min(share.values()) > 0.10:
                found.append(_diagnostic("missingness_differs_by_group", WARNING,
                                         share={str(level): round(float(value), 4) for level, value in share.items()}))
    return found


def _family(family_size: int) -> list[dict[str, Any]]:
    return [_diagnostic("multiplicity_unadjusted", NOTICE, tests=int(family_size))] if family_size and family_size > 1 else []


def _balance(groups: pd.Series, covariates: pd.DataFrame | None, levels: list) -> list[dict[str, Any]]:
    """`covariate_imbalance`, when the groups compared differ on a covariate by more than a tenth of a standard deviation."""
    if covariates is None:
        return []
    result = covariate_balance(groups.reset_index(drop=True), covariates.reset_index(drop=True), contrast=(levels[0], levels[1]))
    imbalanced = [row for row in result["values"].get("covariates", []) if row["standardizedDifference"] is not None and abs(row["standardizedDifference"]) > 0.1]
    return [_diagnostic("covariate_imbalance", WARNING, covariates={row["name"]: round(row["standardizedDifference"], 4) for row in imbalanced},
                        threshold=0.1)] if imbalanced else []


#: Pairs (m*n) above which the Hodges-Lehmann shift is not computed: all pairwise differences are held in memory.
HL_MAX_PAIRS = 4_000_000
#: Both groups smaller than this: the exact null distribution of U; otherwise its normal approximation
#: (R's wilcox.test uses the same cut for its exact interval).
HL_EXACT_BELOW = 50


def _mann_whitney_null_cdf(m: int, n: int) -> np.ndarray:
    """P(U <= u), u = 0..m*n, for the Mann-Whitney U of two samples without ties (Mann & Whitney 1947).

    The recurrence on the last observation: it is from the first sample (it beats every one of the j
    second-sample values, adding j to U) with probability i/(i+j), otherwise from the second sample.
    """
    previous = [np.ones(1) for _ in range(n + 1)]  # i = 0: no first-sample value, U = 0 surely
    for i in range(1, m + 1):
        current = [np.ones(1)]  # j = 0
        for j in range(1, n + 1):
            probability = np.zeros(i * j + 1)
            probability[j:] += previous[j] * (i / (i + j))
            probability[: len(current[j - 1])] += current[j - 1] * (j / (i + j))
            current.append(probability)
        previous = current
    return np.cumsum(previous[n])


def _hodges_lehmann(first: np.ndarray, second: np.ndarray, alpha: float) -> tuple[float, tuple[float, float], float]:
    """Hodges-Lehmann shift of the first sample over the second, its distribution-free interval and its level.

    The shift is the median of all m*n differences first_i - second_j (Hodges & Lehmann 1963). The interval
    runs between two order statistics of those differences (Bauer 1972; Hollander & Wolfe 1999, section 4.3), chosen as
    R's wilcox.test(conf.int = TRUE) chooses them: the q-th smallest and q-th largest difference, q the smallest
    integer with P(U < q) <= alpha/2 under the null distribution of U. The level actually reached,
    1 - 2 P(U < q), is returned: it is at least 1 - alpha only up to the discreteness of U, and with tied
    values the null distribution is that of the untied case, so it is approximate there.
    """
    m, n = len(first), len(second)
    differences = np.sort(np.subtract.outer(first, second).ravel())
    pairs = m * n
    if max(m, n) < HL_EXACT_BELOW:
        cdf = _mann_whitney_null_cdf(m, n)
        q = int(np.searchsorted(cdf, alpha / 2 - 1e-12))
        below = (lambda k: float(cdf[k - 1]) if k > 0 else 0.0)
    else:
        sigma = math.sqrt(pairs * (m + n + 1) / 12)
        q = max(0, math.ceil(pairs / 2 + stats.norm.ppf(alpha / 2) * sigma - 0.5))
        below = (lambda k: float(stats.norm.cdf((k - 0.5 - pairs / 2) / sigma)) if k > 0 else 0.0)
    q = max(q, 1)
    interval = (float(differences[q - 1]), float(differences[pairs - q]))
    return float(np.median(differences)), interval, 1 - 2 * below(q)


# -- two groups ---------------------------------------------------------------------------------------------------

def compare_groups(values: Any, groups: Any, *, contrast: tuple[Any, Any] | None = None, test: str = "welch",
                   subject: Any = None, aggregate_subjects: bool = False, covariates: Any = None,
                   family_size: int = 1, level: float = 0.95, label: str | None = None) -> dict[str, Any]:
    """Compare a continuous outcome between two groups: mean(first) - mean(second).

    `test` is "welch" (default), "student", "paired" or "mann_whitney". A `subject` column names the
    person each row belongs to: a person in both groups is a pairing, and a person with several rows in
    one group is repeated measurement, which an independent-groups test cannot take; pass
    `aggregate_subjects=True` to compare each person's mean instead.
    """
    method = "compare_groups"
    data = {"value": values, "group": groups, **({"subject": subject} if subject is not None else {})}
    frame = _frame(data)
    frame["value"] = pd.to_numeric(frame["value"], errors="coerce")
    rows = len(frame)
    kept = frame.dropna(subset=["value", "group"] + (["subject"] if subject is not None else []))
    diagnostics = _missing_diagnostics(rows, len(kept), frame["group"], kept["group"])
    levels = sorted(kept["group"].unique(), key=str)
    if len(levels) != 2:
        return _declined(method, label, "not_two_groups", n={"rows": len(kept)}, diagnostics=diagnostics, groups=len(levels))
    first, second = contrast if contrast is not None else (levels[0], levels[1])
    if {first, second} != set(levels):
        return _declined(method, label, "not_two_groups", n={"rows": len(kept)}, diagnostics=diagnostics, groups=len(levels))
    if contrast is None:
        diagnostics.append(_diagnostic("contrast_direction_inferred", NOTICE, difference=f"{first} - {second}"))
    estimand = f"mean({first}) - mean({second}) of the outcome"
    diagnostics += _balance(kept["group"], _design(covariates, None).iloc[kept.index.to_numpy()] if covariates is not None else None, [first, second])

    if subject is not None:
        per = kept.groupby("subject")["group"].nunique()
        if test != "paired" and (per > 1).any():
            return _declined(method, label, "crossed_subjects", estimand=estimand, n={"rows": len(kept)}, diagnostics=diagnostics, subjects=int((per > 1).sum()))
        within = kept.groupby(["subject", "group"]).size()
        if test != "paired" and (within > 1).any():
            if not aggregate_subjects:
                return _declined(method, label, "repeated_measurements", estimand=estimand, n={"rows": len(kept)}, diagnostics=diagnostics,
                                 subjectsWithRepeats=int((within > 1).groupby(level="subject").any().sum()))
            kept = kept.groupby(["subject", "group"], as_index=False)["value"].mean()
            diagnostics.append(_diagnostic("subject_means_used", NOTICE, subjects=int(kept["subject"].nunique())))
        if test == "paired":
            wide = kept.pivot_table(index="subject", columns="group", values="value", aggfunc="mean")
            if not {first, second} <= set(wide.columns) or wide[[first, second]].isna().any().any() or (kept.groupby(["subject", "group"]).size() > 1).any():
                return _declined(method, label, "unpaired_subjects", estimand=estimand, n={"rows": len(kept)}, diagnostics=diagnostics)
    elif test == "paired":
        return _declined(method, label, "unpaired_subjects", estimand=estimand, n={"rows": len(kept)}, diagnostics=diagnostics)

    sample = {value: kept.loc[kept["group"] == value, "value"].to_numpy(dtype=float) for value in (first, second)}
    n = {str(first): len(sample[first]), str(second): len(sample[second])}
    if min(n.values()) < 2:
        return _declined(method, label, "group_too_small", estimand=estimand, n=n, diagnostics=diagnostics)
    if test != "paired" and np.var(sample[first], ddof=1) == 0 and np.var(sample[second], ddof=1) == 0:
        return _declined(method, label, "zero_variance", estimand=estimand, n=n, diagnostics=diagnostics)
    if min(n.values()) < 10:
        diagnostics.append(_diagnostic("small_group", NOTICE, smallest=min(n.values())))
    if max(n.values()) > 3 * min(n.values()):
        diagnostics.append(_diagnostic("unequal_group_sizes", NOTICE, sizes=n))
    diagnostics += _family(family_size)

    means = {str(key): float(np.mean(sample[key])) for key in sample}
    sds = {str(key): float(np.std(sample[key], ddof=1)) for key in sample}
    difference = float(np.mean(sample[first]) - np.mean(sample[second]))
    total_n = int(n[str(first)] + n[str(second)])
    values_out: dict[str, Any] = {
        "means": means,
        "sds": sds,
        "difference": difference,
        "test": test,
        "totalN": total_n,
        "groupShares": _shares({str(first): n[str(first)], str(second): n[str(second)]}, total_n),
    }
    interval = None
    reported = difference
    if test in {"welch", "student"}:
        result = stats.ttest_ind(sample[first], sample[second], equal_var=test == "student")
        ci = result.confidence_interval(confidence_level=level)
        interval, statistic, p_value = (float(ci.low), float(ci.high)), float(result.statistic), float(result.pvalue)
        values_out["t"], values_out["df"] = statistic, float(result.df)
        pooled = math.sqrt(((n[str(first)] - 1) * sds[str(first)] ** 2 + (n[str(second)] - 1) * sds[str(second)] ** 2) / (sum(n.values()) - 2))
        if pooled > 0:
            df = sum(n.values()) - 2
            correction = math.exp(math.lgamma(df / 2) - 0.5 * math.log(df / 2) - math.lgamma((df - 1) / 2))
            values_out["hedgesG"] = difference / pooled * correction
    elif test == "paired":
        wide = kept.pivot_table(index="subject", columns="group", values="value", aggfunc="mean")
        pairs = wide[first].to_numpy(dtype=float) - wide[second].to_numpy(dtype=float)
        if len(pairs) < 2 or np.var(pairs, ddof=1) == 0:
            return _declined(method, label, "zero_variance" if len(pairs) >= 2 else "group_too_small", estimand=estimand, n=n, diagnostics=diagnostics)
        result = stats.ttest_1samp(pairs, 0.0)
        ci = result.confidence_interval(confidence_level=level)
        interval, statistic, p_value = (float(ci.low), float(ci.high)), float(result.statistic), float(result.pvalue)
        values_out.update(t=statistic, df=float(len(pairs) - 1), pairs=len(pairs))
        n = {"pairs": len(pairs), **n}
    elif test == "mann_whitney":
        result = stats.mannwhitneyu(sample[first], sample[second], use_continuity=True, alternative="two-sided", method="auto")
        statistic, p_value = float(result.statistic), float(result.pvalue)
        values_out["U"] = statistic
        pairs = n[str(first)] * n[str(second)]
        # Kerby (2014): r = P(first > second) - P(first < second) = 2U/(mn) - 1, U counting ties as one half.
        values_out["probabilityOfSuperiority"] = statistic / pairs
        values_out["rankBiserial"] = 2 * statistic / pairs - 1
        estimand = f"Hodges-Lehmann location shift (median of all pairwise differences) of the outcome, {first} - {second}"
        diagnostics.append(_diagnostic("mean_difference_is_descriptive", NOTICE))
        if pairs > HL_MAX_PAIRS:
            reported = None
            diagnostics.append(_diagnostic("hodges_lehmann_not_computed", WARNING, pairs=pairs, limit=HL_MAX_PAIRS))
        else:
            shift, interval, achieved = _hodges_lehmann(sample[first], sample[second], 1 - level)
            values_out.update(hodgesLehmann=shift, nominalLevel=level, intervalMethod="exact U distribution" if max(n.values()) < HL_EXACT_BELOW else "normal approximation to U")
            level, reported = achieved, shift
            if len(np.unique(np.concatenate([sample[first], sample[second]]))) < sum(n.values()):
                diagnostics.append(_diagnostic("hodges_lehmann_ties", NOTICE))
    else:
        raise ValueError("test must be welch, student, paired or mann_whitney")
    return _entry(method, label, estimand=estimand, n=n, estimate=reported, interval=interval, level=level, p_value=p_value,
                  values=values_out, diagnostics=diagnostics)


def covariate_balance(groups: Any, covariates: Any, *, contrast: tuple[Any, Any] | None = None, label: str | None = None) -> dict[str, Any]:
    """Standardized mean difference of each covariate between two groups (Austin 2009: |d| above 0.1 is imbalance).

    d = (mean1 - mean0) / sqrt((s1^2 + s0^2) / 2). A comparison between groups that differ this much on
    something that also drives the outcome is confounded, whatever its p value says.
    """
    method = "covariate_balance"
    grouping = _series(groups, "group")
    design = _design(covariates, None)
    levels = sorted(grouping.dropna().unique(), key=str)
    if len(levels) != 2 or (contrast is not None and set(contrast) != set(levels)):
        return _declined(method, label, "not_two_groups", n={"rows": len(grouping)}, groups=len(levels))
    first, second = contrast if contrast is not None else (levels[0], levels[1])
    rows = []
    for name in design.columns:
        a = design.loc[grouping == first, name].dropna().to_numpy(dtype=float)
        b = design.loc[grouping == second, name].dropna().to_numpy(dtype=float)
        if len(a) < 2 or len(b) < 2:
            rows.append({"name": name, "standardizedDifference": None, "reason": "too_few_observations"})
            continue
        pooled = math.sqrt((np.var(a, ddof=1) + np.var(b, ddof=1)) / 2)
        rows.append({"name": name, "meanFirst": float(np.mean(a)), "meanSecond": float(np.mean(b)),
                     "standardizedDifference": float((np.mean(a) - np.mean(b)) / pooled) if pooled > 0 else None})
    worst = max((abs(row["standardizedDifference"]) for row in rows if row["standardizedDifference"] is not None), default=None)
    diagnostics = []
    if worst is not None and worst > 0.1:
        diagnostics.append(_diagnostic("covariate_imbalance", WARNING, largest=worst, threshold=0.1))
    return _entry(method, label, estimand=f"standardized difference {first} - {second}, per covariate", n={"rows": int(grouping.notna().sum())},
                  estimate=worst, values={"covariates": rows, "contrast": [str(first), str(second)]}, diagnostics=diagnostics)


# -- contingency tables ---------------------------------------------------------------------------------------

def contingency_test(table: Any, *, correct_zero_cells: bool = False, family_size: int = 1, level: float = 0.95,
                     label: str | None = None) -> dict[str, Any]:
    """Association in a table of counts; rows are groups, columns outcomes (the event is the first column).

    A 2 x 2 table also gets the odds ratio (Woolf interval and the conditional estimate with its exact
    interval), the risk ratio (Katz interval), the risk difference (Newcombe interval from Wilson scores), Pearson's chi-square
    (and Yates'), and Fisher's exact p value. A table with a zero cell is given no ratio unless
    `correct_zero_cells=True` adds 0.5 to every cell (and says so); the tests that do not need a ratio still run.
    """
    method = "contingency_test"
    if not isinstance(level, (int, float)) or not math.isfinite(level) or not 0 < level < 1:
        return _declined(method, label, "invalid_confidence_level")
    try:
        counts = np.asarray(table, dtype=float)
    except (TypeError, ValueError):
        return _declined(method, label, "invalid_counts")
    if counts.ndim != 2 or min(counts.shape) < 2 or not np.isfinite(counts).all() or (counts < 0).any() or (counts != np.round(counts)).any():
        return _declined(method, label, "invalid_counts", shape=list(counts.shape) if counts.ndim else [])
    n = {"total": int(counts.sum()), "rows": int(counts.shape[0]), "columns": int(counts.shape[1])}
    if (counts.sum(axis=0) == 0).any() or (counts.sum(axis=1) == 0).any():
        return _declined(method, label, "empty_margin", n=n)
    diagnostics = _family(family_size)
    expected = counts.sum(axis=1)[:, None] * counts.sum(axis=0)[None, :] / counts.sum()
    smallest = float(expected.min())
    if smallest < 5:
        diagnostics.append(_diagnostic("expected_count_below_5", WARNING, smallestExpected=smallest, cellsBelow5=int((expected < 5).sum())))
    if counts.sum() < 20:
        diagnostics.append(_diagnostic("small_total", NOTICE, total=int(counts.sum())))
    pearson = stats.chi2_contingency(counts, correction=False)
    total_counts = int(counts.sum())
    row_totals = counts.sum(axis=1)
    row_shares = [
        {
            "row": int(r),
            "n": int(row_totals[r]),
            "denominator": total_counts,
            "proportion": float(row_totals[r] / total_counts),
            "percent": float(100.0 * row_totals[r] / total_counts),
        }
        for r in range(counts.shape[0])
    ]
    cell_shares = [
        [
            {
                "n": int(counts[r, c]),
                "rowDenominator": int(row_totals[r]),
                "rowProportion": float(counts[r, c] / row_totals[r]),
                "rowPercent": float(100.0 * counts[r, c] / row_totals[r]),
                "totalDenominator": total_counts,
                "totalProportion": float(counts[r, c] / total_counts),
                "totalPercent": float(100.0 * counts[r, c] / total_counts),
            }
            for c in range(counts.shape[1])
        ]
        for r in range(counts.shape[0])
    ]
    values: dict[str, Any] = {"pearsonChi2": float(pearson.statistic), "pearsonDf": int(pearson.dof), "pearsonP": float(pearson.pvalue),
                              "expected": expected.tolist(), "primaryTest": "pearson" if smallest >= 5 else ("fisher_exact" if counts.shape == (2, 2) else "pearson"),
                              "rowShares": row_shares, "cellShares": cell_shares}
    cramers = math.sqrt(pearson.statistic / (counts.sum() * (min(counts.shape) - 1)))
    values["cramersV"] = cramers
    if counts.shape != (2, 2):
        return _entry(method, label, estimand="association between row group and outcome category (no single effect size)", n=n,
                      estimate=cramers, p_value=float(pearson.pvalue), values=values, diagnostics=diagnostics)
    a, b, c, d = (float(counts[0, 0]), float(counts[0, 1]), float(counts[1, 0]), float(counts[1, 1]))
    values["yatesChi2"] = float(stats.chi2_contingency(counts, correction=True).statistic)
    fisher = stats.fisher_exact(counts, alternative="two-sided")
    values["fisherP"] = float(fisher.pvalue)
    try:
        conditional = stats.contingency.odds_ratio(counts.astype(int), kind="conditional")
        ci = conditional.confidence_interval(confidence_level=level)
        values["conditionalOddsRatio"] = _finite(conditional.statistic)
        values["conditionalOddsRatioInterval"] = [_finite(ci.low), _finite(ci.high)]
    except (ValueError, RuntimeError):  # no conditional estimate (a zero margin cell): the other results stand
        values["conditionalOddsRatio"], values["conditionalOddsRatioInterval"] = None, [None, None]
    cells = (a, b, c, d)
    estimable = all(cell > 0 for cell in cells)
    if not estimable:
        if correct_zero_cells:
            a, b, c, d = (cell + 0.5 for cell in cells)
            diagnostics.append(_diagnostic("zero_cell_corrected", NOTICE, increment=0.5))
        else:
            diagnostics.append(_diagnostic("zero_cell_ratio_not_estimable", WARNING))
    z = stats.norm.ppf(1 - (1 - level) / 2)
    if estimable or correct_zero_cells:
        odds = (a * d) / (b * c)
        se_log_or = math.sqrt(1 / a + 1 / b + 1 / c + 1 / d)
        risk_ratio = (a / (a + b)) / (c / (c + d))
        se_log_rr = math.sqrt(1 / a - 1 / (a + b) + 1 / c - 1 / (c + d))
        values.update(oddsRatio=odds, oddsRatioInterval=[math.exp(math.log(odds) - z * se_log_or), math.exp(math.log(odds) + z * se_log_or)],
                      riskRatio=risk_ratio, riskRatioInterval=[math.exp(math.log(risk_ratio) - z * se_log_rr), math.exp(math.log(risk_ratio) + z * se_log_rr)])
    else:
        values.update(oddsRatio=None, oddsRatioInterval=None, riskRatio=None, riskRatioInterval=None)
    p1, p2 = counts[0, 0] / counts[0].sum(), counts[1, 0] / counts[1].sum()
    # Reuse the installed implementation; the interval uses original counts,
    # even when the caller requested a continuity correction for the ratios.
    from statsmodels.stats.proportion import confint_proportions_2indep
    rd_interval = confint_proportions_2indep(
        counts[0, 0], counts[0].sum(), counts[1, 0], counts[1].sum(),
        compare="diff", method="newcomb", alpha=1 - level,
    )
    values.update(riskDifference=float(p1 - p2), riskDifferenceInterval=[float(bound) for bound in rd_interval],
                  riskDifferenceIntervalMethod="newcombe-wilson")
    fisher_primary = values["primaryTest"] == "fisher_exact"
    p_value = values["fisherP"] if fisher_primary else values["pearsonP"]
    estimate, interval = values["oddsRatio"], values["oddsRatioInterval"]
    values["estimateMethod"] = "woolf"
    # Fisher's exact p belongs with the conditional (exact) interval: a Woolf interval beside a Fisher p can
    # exclude 1 while p does not. The Woolf values stay in `values`.
    # A zero-cell table keeps its stated policy (no ratio unless a correction was asked for).
    if fisher_primary and estimable and values["conditionalOddsRatio"] is not None and None not in values["conditionalOddsRatioInterval"]:
        estimate, interval = values["conditionalOddsRatio"], values["conditionalOddsRatioInterval"]
        values["estimateMethod"] = "conditional_mle"
    return _entry(method, label, status="complete" if estimate is not None else "partial",
                  estimand="odds ratio of the event, first row against second (rows are groups, the event is the first column)", n=n,
                  estimate=estimate, interval=tuple(interval) if interval else None, level=level,
                  p_value=p_value, values=values, diagnostics=diagnostics, reason=None if estimate is not None else "zero_cell_ratio_not_estimable")


# -- regression ---------------------------------------------------------------------------------------------------

def _regression_inputs(y, X, names, subject, cluster):
    """Outcome and predictors with complete rows only, the cluster of each kept row, and what was dropped."""
    outcome = _series(y, "y")
    design = _design(X, names)
    if len(outcome) != len(design):
        raise ValueError("y and X must have the same number of rows")
    frame = pd.concat([pd.to_numeric(outcome, errors="coerce").rename("y"), design], axis=1)
    group = cluster if cluster is not None else subject
    group_series = _series(group, "cluster") if group is not None else None
    if group_series is not None and len(group_series) != len(frame):
        raise ValueError("the subject or cluster column must have the same number of rows as y")
    drop = frame.isna().any(axis=1) | (group_series.isna() if group_series is not None else False)
    kept = frame[~drop]
    diagnostics = _missing_diagnostics(len(frame), len(kept))
    clusters = group_series[~drop].reset_index(drop=True) if group_series is not None else None
    return kept.reset_index(drop=True), clusters, diagnostics


def _coefficient_table(names, beta, se, df, level, *, normal: bool):
    critical = stats.norm.ppf(1 - (1 - level) / 2) if normal else stats.t.ppf(1 - (1 - level) / 2, df)
    rows = []
    for name, b, s in zip(names, beta, se):
        statistic = b / s if s > 0 else float("nan")
        p = 2 * (stats.norm.sf(abs(statistic)) if normal else stats.t.sf(abs(statistic), df)) if math.isfinite(statistic) else float("nan")
        rows.append({"name": name, "estimate": float(b), "se": float(s), "statistic": _finite(statistic), "pValue": _finite(p),
                     "lower": float(b - critical * s), "upper": float(b + critical * s)})
    return rows


def linear_regression(y: Any, X: Any, *, names: list[str] | None = None, subject: Any = None, cluster: Any = None,
                      treat_rows_as_independent: bool = False, family_size: int = 1, level: float = 0.95,
                      label: str | None = None) -> dict[str, Any]:
    """Ordinary least squares with an intercept. `subject` names the person each row belongs to.

    A person with several rows is repeated measurement: unless `treat_rows_as_independent=True` the standard
    errors are cluster-robust (CR1, one cluster per subject, t with clusters - 1 degrees of freedom) rather than
    those of independent rows. Predictors that are collinear, or fewer observations than parameters, are declined.
    """
    import statsmodels.api as sm
    from statsmodels.stats.diagnostic import het_breuschpagan
    method = "linear_regression"
    frame, clusters, diagnostics = _regression_inputs(y, X, names, subject, cluster)
    predictors = [column for column in frame.columns if column != "y"]
    n_obs, parameters = len(frame), len(predictors) + 1
    n = {"observations": n_obs, "parameters": parameters}
    estimand = "change in the mean of y per unit of each predictor, holding the others fixed"
    if n_obs <= parameters:
        return _declined(method, label, "too_few_observations", estimand=estimand, n=n, diagnostics=diagnostics)
    exog = sm.add_constant(frame[predictors], has_constant="add")
    if np.linalg.matrix_rank(exog.to_numpy(dtype=float)) < parameters:
        return _declined(method, label, "collinear_predictors", estimand=estimand, n=n, diagnostics=diagnostics)
    use_cluster = clusters is not None and clusters.nunique() < len(clusters) and not treat_rows_as_independent
    if clusters is not None and clusters.nunique() < len(clusters) and treat_rows_as_independent:
        diagnostics.append(_diagnostic("repeated_measurements_ignored", WARNING, subjects=int(clusters.nunique()), rows=int(len(clusters))))
    if use_cluster and clusters.nunique() < 2:
        return _declined(method, label, "too_few_observations", estimand=estimand, n={**n, "clusters": int(clusters.nunique())}, diagnostics=diagnostics)
    fit = sm.OLS(frame["y"].to_numpy(dtype=float), exog.to_numpy(dtype=float)).fit()
    if use_cluster:
        robust = sm.OLS(frame["y"].to_numpy(dtype=float), exog.to_numpy(dtype=float)).fit(cov_type="cluster", cov_kwds={"groups": pd.factorize(clusters)[0]})
        se, df = np.asarray(robust.bse), int(clusters.nunique()) - 1
        diagnostics.append(_diagnostic("cluster_robust_se_used", NOTICE, clusters=int(clusters.nunique()), rows=n_obs))
        n["clusters"] = int(clusters.nunique())
    else:
        se, df = np.asarray(fit.bse), int(fit.df_resid)
    if n_obs / parameters < 10:
        diagnostics.append(_diagnostic("few_observations_per_parameter", WARNING, perParameter=round(n_obs / parameters, 2)))
    vifs = {}
    matrix = exog.to_numpy(dtype=float)
    for index, name in enumerate(["const", *predictors]):
        if index == 0 or parameters < 3:
            continue
        others = np.delete(matrix, index, axis=1)
        r2 = 1 - np.sum((matrix[:, index] - others @ np.linalg.lstsq(others, matrix[:, index], rcond=None)[0]) ** 2) / np.sum((matrix[:, index] - matrix[:, index].mean()) ** 2)
        vifs[name] = float(1 / (1 - r2)) if r2 < 1 else float("inf")
    high = {name: round(value, 2) for name, value in vifs.items() if value > 10}
    if high:
        diagnostics.append(_diagnostic("high_collinearity", WARNING, varianceInflation=high))
    try:
        breusch = het_breuschpagan(fit.resid, matrix)
        if breusch[1] < 0.05:
            diagnostics.append(_diagnostic("heteroscedasticity", NOTICE, breuschPaganP=float(breusch[1])))
    except Exception:  # a diagnostic that cannot run says nothing; the fit stands
        pass
    cooks = fit.get_influence().cooks_distance[0]
    influential = int((cooks > 4 / n_obs).sum())
    if influential:
        diagnostics.append(_diagnostic("influential_observations", NOTICE, count=influential, rule="Cook's distance above 4/n"))
    diagnostics += _family(family_size)
    table = _coefficient_table(["const", *predictors], fit.params, se, df, level, normal=False)
    primary = table[1] if len(table) > 1 else table[0]
    values = {"coefficients": table, "rSquared": float(fit.rsquared), "adjustedRSquared": float(fit.rsquared_adj),
              "residualStandardError": float(math.sqrt(fit.scale)), "residualDf": int(fit.df_resid),
              "fStatistic": _finite(fit.fvalue), "fPValue": _finite(fit.f_pvalue), "varianceInflation": vifs}
    return _entry(method, label, estimand=estimand, n=n, estimate=primary["estimate"], interval=(primary["lower"], primary["upper"]), level=level,
                  p_value=primary["pValue"], values=values, diagnostics=diagnostics)


def _separates(outcome: np.ndarray, matrix: np.ndarray) -> bool:
    """Whether some linear combination of the predictors puts every event on one side and every non-event on the other
    (complete, or quasi-complete, separation): then the maximum likelihood estimate does not exist (Konis 2007)."""
    signs = np.where(outcome > 0, 1.0, -1.0)
    margins = signs[:, None] * matrix
    columns = matrix.shape[1]
    result = optimize.linprog(c=-margins.sum(axis=0), A_ub=-margins, b_ub=np.zeros(len(outcome)), bounds=[(-1, 1)] * columns, method="highs")
    return bool(result.success and -result.fun > 1e-8)


def logistic_regression(y: Any, X: Any, *, names: list[str] | None = None, subject: Any = None, cluster: Any = None,
                        treat_rows_as_independent: bool = False, family_size: int = 1, level: float = 0.95,
                        label: str | None = None) -> dict[str, Any]:
    """Logistic regression of a 0/1 outcome (1 = event) with an intercept, by maximum likelihood.

    A model whose maximum likelihood estimate does not exist (perfect or quasi-perfect separation, collinear
    predictors, an outcome with a single value) is declined, not fitted to a coefficient of 20 and reported.
    Repeated measurements by `subject` get cluster-robust standard errors, as in `linear_regression`.
    """
    import statsmodels.api as sm
    method = "logistic_regression"
    frame, clusters, diagnostics = _regression_inputs(y, X, names, subject, cluster)
    predictors = [column for column in frame.columns if column != "y"]
    n = {"observations": len(frame), "parameters": len(predictors) + 1}
    estimand = "log odds ratio of the event per unit of each predictor, holding the others fixed (reported as odds ratios)"
    outcome = frame["y"].to_numpy(dtype=float)
    if not set(np.unique(outcome)) <= {0.0, 1.0}:
        return _declined(method, label, "outcome_not_binary", estimand=estimand, n=n, diagnostics=diagnostics)
    events = int(outcome.sum())
    n.update(events=events, nonEvents=int(len(outcome) - events))
    if events == 0 or events == len(outcome):
        return _declined(method, label, "outcome_has_one_value", estimand=estimand, n=n, diagnostics=diagnostics)
    exog = sm.add_constant(frame[predictors], has_constant="add")
    matrix = exog.to_numpy(dtype=float)
    if len(frame) <= matrix.shape[1] or np.linalg.matrix_rank(matrix) < matrix.shape[1]:
        return _declined(method, label, "collinear_predictors", estimand=estimand, n=n, diagnostics=diagnostics)
    if _separates(outcome, matrix):
        return _declined(method, label, "separation", estimand=estimand, n=n, diagnostics=diagnostics)
    per_variable = min(events, len(outcome) - events) / max(1, len(predictors))
    if per_variable < 10:
        diagnostics.append(_diagnostic("few_events_per_variable", WARNING, eventsPerVariable=round(per_variable, 2)))
    use_cluster = clusters is not None and clusters.nunique() < len(clusters) and not treat_rows_as_independent
    if clusters is not None and clusters.nunique() < len(clusters) and treat_rows_as_independent:
        diagnostics.append(_diagnostic("repeated_measurements_ignored", WARNING, subjects=int(clusters.nunique()), rows=int(len(clusters))))
    model = sm.Logit(outcome, matrix)
    fit = model.fit(method="newton", maxiter=100, disp=0, tol=1e-12) if not use_cluster else model.fit(
        method="newton", maxiter=100, disp=0, tol=1e-12, cov_type="cluster", cov_kwds={"groups": pd.factorize(clusters)[0]})
    if not bool(fit.mle_retvals.get("converged", False)):
        return _declined(method, label, "did_not_converge", estimand=estimand, n=n, diagnostics=diagnostics)
    if use_cluster:
        diagnostics.append(_diagnostic("cluster_robust_se_used", NOTICE, clusters=int(clusters.nunique()), rows=len(frame)))
        n["clusters"] = int(clusters.nunique())
    diagnostics += _family(family_size)
    table = _coefficient_table(["const", *predictors], fit.params, np.asarray(fit.bse), None, level, normal=True)
    for row in table:
        row["oddsRatio"], row["oddsRatioLower"], row["oddsRatioUpper"] = math.exp(row["estimate"]), math.exp(row["lower"]), math.exp(row["upper"])
    primary = table[1] if len(table) > 1 else table[0]
    values = {"coefficients": table, "logLikelihood": float(fit.llf), "nullLogLikelihood": float(fit.llnull), "aic": float(fit.aic),
              "likelihoodRatioChi2": float(2 * (fit.llf - fit.llnull)), "likelihoodRatioP": float(stats.chi2.sf(2 * (fit.llf - fit.llnull), len(predictors))) if predictors else None,
              "outcomeShares": _shares({"events": events, "nonEvents": int(len(outcome) - events)}, len(outcome))}
    return _entry(method, label, estimand=estimand, n=n, estimate=primary["estimate"], interval=(primary["lower"], primary["upper"]), level=level,
                  p_value=primary["pValue"], values=values, diagnostics=diagnostics)


# -- survival -------------------------------------------------------------------------------------------------------

def _survival_inputs(method, label, time, event, group=None, covariates=None, names=None, cluster=None):
    data = {"time": time, "event": event, **({"group": group} if group is not None else {}), **({"cluster": cluster} if cluster is not None else {})}
    frame = _frame(data)
    frame["time"] = pd.to_numeric(frame["time"], errors="coerce")
    frame["event"] = pd.to_numeric(frame["event"], errors="coerce")
    design = _design(covariates, names) if covariates is not None else None
    if design is not None:
        if len(design) != len(frame):
            raise ValueError("covariates must have the same number of rows as time")
        frame = pd.concat([frame, design], axis=1)
    subset = ["time", "event"] + (["group"] if group is not None else []) + (list(design.columns) if design is not None else []) + (["cluster"] if cluster is not None else [])
    kept = frame.dropna(subset=subset).reset_index(drop=True)
    diagnostics = _missing_diagnostics(len(frame), len(kept), frame["group"] if group is not None else None, kept["group"] if group is not None else None)
    return kept, diagnostics


def _check_survival(method, label, kept, diagnostics, estimand, n):
    """The refusals every time-to-event method shares."""
    if len(kept) == 0:
        return _declined(method, label, "no_complete_rows", estimand=estimand, n=n, diagnostics=diagnostics)
    if not set(kept["event"].unique()) <= {0.0, 1.0}:
        return _declined(method, label, "event_not_binary", estimand=estimand, n=n, diagnostics=diagnostics,
                         values=sorted(str(value) for value in kept["event"].unique())[:5])
    if (kept["time"] < 0).any():
        return _declined(method, label, "negative_time", estimand=estimand, n=n, diagnostics=diagnostics)
    return None


def _survival_notes(kept: pd.DataFrame) -> list[dict[str, Any]]:
    found = []
    events = int(kept["event"].sum())
    censored = int(len(kept) - events)
    if len(kept) and censored / len(kept) > 0.5:
        found.append(_diagnostic("heavy_censoring", NOTICE, censoredShare=round(censored / len(kept), 4)))
    if events < 10:
        found.append(_diagnostic("few_events", WARNING, events=events))
    event_times = kept.loc[kept["event"] == 1, "time"]
    if event_times.duplicated().any():
        found.append(_diagnostic("tied_event_times", NOTICE, tiedTimes=int(event_times.duplicated().sum())))
    if (kept["time"] == 0).any():
        found.append(_diagnostic("zero_follow_up", NOTICE, rows=int((kept["time"] == 0).sum())))
    return found


def _km_curve(time: np.ndarray, event: np.ndarray, level: float, conf_type: str) -> dict[str, Any]:
    order = np.argsort(time, kind="stable")
    time, event = time[order], event[order]
    # A plotting table must include censor-only times and the final observed plateau.
    distinct, starts, counts = np.unique(time, return_index=True, return_counts=True)
    survival, rows, at_risk_total = 1.0, [], len(time)
    greenwood = 0.0
    z = stats.norm.ppf(1 - (1 - level) / 2)
    for point, start, count in zip(distinct, starts, counts):
        at_risk = int(at_risk_total - start)
        deaths = int(event[start:start + count].sum())
        censored = int(count - deaths)
        survival *= 1 - deaths / at_risk
        if deaths:
            greenwood += deaths / (at_risk * (at_risk - deaths)) if at_risk > deaths else float("inf")
        se_log = math.sqrt(greenwood) if math.isfinite(greenwood) else float("nan")
        se = survival * se_log if math.isfinite(se_log) else float("nan")
        if survival <= 0 or not math.isfinite(se_log):
            lower = upper = None
        elif survival == 1:
            # Unit-survival boundary convention of survival 3.8-6; older log-log implementations returned NA.
            lower = upper = 1.0
        elif conf_type == "log":
            lower, upper = survival * math.exp(-z * se_log), min(1.0, survival * math.exp(z * se_log))
        elif conf_type == "log-log":
            se_cll = se_log / abs(math.log(survival)) if survival < 1 else float("nan")
            lower = survival ** math.exp(z * se_cll) if math.isfinite(se_cll) else None
            upper = survival ** math.exp(-z * se_cll) if math.isfinite(se_cll) else None
        else:
            lower, upper = max(0.0, survival - z * se), min(1.0, survival + z * se)
        rows.append({"time": float(point), "atRisk": at_risk, "events": deaths, "censoredAtTime": censored, "survival": float(survival),
                     "se": _finite(se), "variance": _finite(se * se), "greenwoodCumulative": _finite(greenwood), "lower": lower, "upper": upper})
    return {"table": rows, "median": _km_quantile(rows, "survival"), "medianLower": _km_quantile(rows, "lower"), "medianUpper": _km_quantile(rows, "upper"),
            "n": int(at_risk_total), "events": int(event.sum()), "maxTime": float(time.max()) if len(time) else None}


def _km_quantile(rows: list[dict[str, Any]], key: str, p: float = 0.5) -> float | None:
    """Match the median in R summary(survfit)$table, not the terminal-plateau rule of quantile.survfit."""
    rows = [row for row in rows if row["events"] > 0]
    for index, row in enumerate(rows):
        value = row[key]
        if value is not None and value <= p + 1e-12:
            if abs(value - p) <= 1e-12 and index + 1 < len(rows):
                return (row["time"] + rows[index + 1]["time"]) / 2.0
            return row["time"]
    return None


def kaplan_meier(time: Any, event: Any, group: Any = None, *, conf_type: str = "log", level: float = 0.95,
                 label: str | None = None) -> dict[str, Any]:
    """Kaplan-Meier survival with Greenwood standard errors, the confidence band of `conf_type` ("log", "log-log" or
    "plain"; "log" is R's survfit default) and the median with its interval, per group.

    `event` is 1 for the event and 0 for censored; any other coding is declined (read an unrecognised "2" as
    an event and the curve answers a different question). The median is the first time the curve reaches 0.5
    or below, or None when it never does.
    """
    method = "kaplan_meier"
    kept, diagnostics = _survival_inputs(method, label, time, event, group)
    estimand = "survival function P(T > t), the median survival time, and the survival at each event time"
    n = {"rows": len(kept)}
    refused = _check_survival(method, label, kept, diagnostics, estimand, n)
    if refused:
        return refused
    diagnostics += _survival_notes(kept)
    keys = [None] if group is None else sorted(kept["group"].unique(), key=str)
    curves = {}
    for key in keys:
        part = kept if key is None else kept[kept["group"] == key]
        curve = _km_curve(part["time"].to_numpy(dtype=float), part["event"].to_numpy(dtype=float), level, conf_type)
        if curve["events"] == 0:
            diagnostics.append(_diagnostic("no_events_in_group", WARNING, group=None if key is None else str(key)))
        tail = curve["table"][-1]["atRisk"] if curve["table"] else None
        if tail is not None and tail < 10 and len(curve["table"]) > 1:
            diagnostics.append(_diagnostic("small_final_risk_set", NOTICE, group=None if key is None else str(key), atRisk=tail))
        curves["all" if key is None else str(key)] = curve
    first = next(iter(curves.values()))
    interval = None if first["medianLower"] is None or first["medianUpper"] is None else (first["medianLower"], first["medianUpper"])
    n = {"rows": len(kept), "events": int(kept["event"].sum()), "censored": int(len(kept) - kept["event"].sum())}
    reached = first["median"] is not None
    if not reached:
        diagnostics.append(_diagnostic("median_not_reached", NOTICE, group=next(iter(curves))))
    return _entry(method, label, status="complete" if reached else "partial", estimand=estimand, n=n, estimate=first["median"], interval=interval,
                  level=level, reason=None if reached else "median_not_reached",
                  values={"curves": curves, "confType": conf_type,
                          "groupShares": _shares({name: curve["n"] for name, curve in curves.items()}, len(kept)),
                          "eventShares": _shares({"events": n["events"], "censored": n["censored"]}, len(kept)),
                          "medianConvention": "summary(survfit)$table; midpoint to the next event when the curve equals 0.5",
                          "unitSurvivalBandConvention": "bounds 1 at survival 1, as in R survival 3.8-6; no-events findings still apply",
                          "medianNote": "the first group's median is the headline; see curves for every group"},
                  diagnostics=diagnostics)


def log_rank(time: Any, event: Any, group: Any, *, strata: Any = None, label: str | None = None) -> dict[str, Any]:
    """The log-rank test (Mantel-Haenszel form, with the hypergeometric variance that handles tied event times)
    of equal hazards across two or more groups, optionally stratified.

    The statistic is (O - E)' V^-1 (O - E) on all but one group, chi-square on groups - 1 degrees of freedom, as
    R's survdiff. It tests whether the curves differ over follow-up and is most powerful when hazards are
    proportional; it is not an effect size.
    """
    method = "log_rank"
    data = {"time": time, "event": event, "group": group, **({"strata": strata} if strata is not None else {})}
    frame = _frame(data)
    frame["time"] = pd.to_numeric(frame["time"], errors="coerce")
    frame["event"] = pd.to_numeric(frame["event"], errors="coerce")
    kept = frame.dropna().reset_index(drop=True)
    diagnostics = _missing_diagnostics(len(frame), len(kept), frame["group"], kept["group"])
    estimand = "equality of the hazard functions of the groups over follow-up"
    n = {"rows": len(kept)}
    refused = _check_survival(method, label, kept, diagnostics, estimand, n)
    if refused:
        return refused
    levels = sorted(kept["group"].unique(), key=str)
    if len(levels) < 2:
        return _declined(method, label, "one_group", estimand=estimand, n=n, diagnostics=diagnostics)
    diagnostics += _survival_notes(kept)
    k = len(levels)
    observed, expected, variance = np.zeros(k), np.zeros(k), np.zeros((k, k))
    layers = [kept] if strata is None else [part for _, part in kept.groupby("strata")]
    for part in layers:
        times = part["time"].to_numpy(dtype=float)
        events = part["event"].to_numpy(dtype=float)
        membership = np.array([[value == level for level in levels] for value in part["group"]])
        for point in np.unique(times[events == 1]):
            at_risk = membership[times >= point].sum(axis=0).astype(float)
            died = membership[(times == point) & (events == 1)].sum(axis=0).astype(float)
            total, deaths = at_risk.sum(), died.sum()
            observed += died
            expected += deaths * at_risk / total
            if total > 1:
                factor = deaths * (total - deaths) / (total - 1)
                variance += factor * (np.diag(at_risk) / total - np.outer(at_risk, at_risk) / total ** 2)
    if observed.sum() == 0:
        return _declined(method, label, "no_events", estimand=estimand, n=n, diagnostics=diagnostics)
    difference = (observed - expected)[:-1]
    reduced = variance[:-1, :-1]
    if np.linalg.matrix_rank(reduced) < k - 1:
        return _declined(method, label, "singular_variance", estimand=estimand, n=n, diagnostics=diagnostics)
    statistic = float(difference @ np.linalg.solve(reduced, difference))
    p_value = float(stats.chi2.sf(statistic, k - 1))
    total_rows = int(len(kept))
    per_group = []
    for i, level in enumerate(levels):
        group_n = int((kept["group"] == level).sum())
        per_group.append({
            "group": str(level),
            "n": group_n,
            "denominator": total_rows,
            "proportion": float(group_n / total_rows),
            "percent": float(100.0 * group_n / total_rows),
            "observed": float(observed[i]),
            "expected": float(expected[i]),
        })
    n = {"rows": len(kept), "events": int(kept["event"].sum()), "groups": k}
    return _entry(method, label, estimand=estimand, n=n, estimate=statistic, p_value=p_value,
                  values={"chiSquare": statistic, "df": k - 1, "groups": per_group, "stratified": strata is not None}, diagnostics=diagnostics)


def cox_regression(time: Any, event: Any, X: Any, *, names: list[str] | None = None, ties: str = "efron", cluster: Any = None,
                   strata: Any = None, family_size: int = 1, level: float = 0.95, label: str | None = None) -> dict[str, Any]:
    """Cox proportional hazards regression: hazard ratios with Wald intervals, the likelihood-ratio test, and a test of
    the proportional-hazards assumption for each covariate.

    `ties` is "efron" (R's default) or "breslow". `cluster` gives cluster-robust standard errors for repeated or
    clustered subjects. The assumption test is the score test of a time-varying coefficient on 1 - Kaplan-Meier
    (R's cox.zph(transform="km"), which replaced the Schoenfeld-residual form): a small p value says a hazard ratio is an average over a period in
    which it changed, and a large one does not show that it did not. A covariate with no events at one of its two
    levels has no finite hazard ratio and the model is declined; so are collinear covariates and fewer events than
    covariates.
    """
    from statsmodels.duration.hazard_regression import PHReg
    method = "cox_regression"
    kept, diagnostics = _survival_inputs(method, label, time, event, None, X, names, cluster)
    estimand = "log hazard ratio of the event per unit of each covariate, holding the others fixed (reported as hazard ratios)"
    n = {"rows": len(kept)}
    refused = _check_survival(method, label, kept, diagnostics, estimand, n)
    if refused:
        return refused
    covariates = [column for column in kept.columns if column not in {"time", "event", "cluster"}]
    events = int(kept["event"].sum())
    n.update(events=events, censored=int(len(kept) - events), covariates=len(covariates))
    if events == 0:
        return _declined(method, label, "no_events", estimand=estimand, n=n, diagnostics=diagnostics)
    if events <= len(covariates):
        return _declined(method, label, "more_covariates_than_events", estimand=estimand, n=n, diagnostics=diagnostics)
    matrix = kept[covariates].to_numpy(dtype=float)
    if np.linalg.matrix_rank(matrix - matrix.mean(axis=0)) < len(covariates):
        return _declined(method, label, "collinear_covariates", estimand=estimand, n=n, diagnostics=diagnostics)
    stratum = None if strata is None else pd.factorize(_series(strata, "strata").reindex(range(len(kept))))[0]
    for column in covariates:
        levels = np.unique(matrix[:, covariates.index(column)])
        if len(levels) == 2:
            with_events = [int(kept.loc[matrix[:, covariates.index(column)] == value, "event"].sum()) for value in levels]
            if min(with_events) == 0:
                return _declined(method, label, "no_events_in_a_level", estimand=estimand, n=n, diagnostics=diagnostics, covariate=column)
    if events / max(1, len(covariates)) < 10:
        diagnostics.append(_diagnostic("few_events_per_variable", WARNING, eventsPerVariable=round(events / len(covariates), 2)))
    diagnostics += _survival_notes(kept)
    diagnostics += _family(family_size)
    model = PHReg(kept["time"].to_numpy(dtype=float), matrix, status=kept["event"].to_numpy(dtype=float), ties=ties, strata=stratum)
    use_cluster = cluster is not None and kept["cluster"].nunique() < len(kept)
    fit = model.fit(disp=0, groups=pd.factorize(kept["cluster"])[0]) if use_cluster else model.fit(disp=0)
    if use_cluster:
        diagnostics.append(_diagnostic("cluster_robust_se_used", NOTICE, clusters=int(kept["cluster"].nunique()), rows=len(kept)))
        n["clusters"] = int(kept["cluster"].nunique())
    if not np.isfinite(fit.params).all() or not np.isfinite(fit.bse).all():
        return _declined(method, label, "did_not_converge", estimand=estimand, n=n, diagnostics=diagnostics)
    table = _coefficient_table(covariates, fit.params, np.asarray(fit.bse), None, level, normal=True)
    for row in table:
        row["hazardRatio"], row["hazardRatioLower"], row["hazardRatioUpper"] = math.exp(row["estimate"]), math.exp(row["lower"]), math.exp(row["upper"])
    null = PHReg(kept["time"].to_numpy(dtype=float), np.zeros((len(kept), 1)), status=kept["event"].to_numpy(dtype=float), ties=ties, strata=stratum).loglike(np.zeros(1))
    likelihood_ratio = float(2 * (fit.llf - null))
    values: dict[str, Any] = {"coefficients": table, "logLikelihood": float(fit.llf), "nullLogLikelihood": float(null), "ties": ties,
                              "likelihoodRatioChi2": likelihood_ratio, "likelihoodRatioDf": len(covariates),
                              "likelihoodRatioP": float(stats.chi2.sf(likelihood_ratio, len(covariates))),
                              "eventShares": _shares({"events": events, "censored": int(len(kept) - events)}, len(kept))}
    if stratum is None and not use_cluster:
        zph = _proportional_hazards_test(kept["time"].to_numpy(dtype=float), kept["event"].to_numpy(dtype=float), matrix, np.asarray(fit.params), ties, covariates)
        values["proportionalHazards"] = zph
        offending = {row["name"]: round(row["pValue"], 6) for row in zph if row["name"] != "GLOBAL" and row["pValue"] < 0.05}
        if offending:
            diagnostics.append(_diagnostic("proportional_hazards_questioned", WARNING, covariates=offending))
    else:
        diagnostics.append(_diagnostic("proportional_hazards_not_tested", NOTICE, reason="stratified or cluster-robust fit"))
    primary = table[0]
    return _entry(method, label, estimand=estimand, n=n, estimate=primary["estimate"], interval=(primary["lower"], primary["upper"]), level=level,
                  p_value=primary["pValue"], values=values, diagnostics=diagnostics)


def _proportional_hazards_test(time: np.ndarray, status: np.ndarray, X: np.ndarray, beta: np.ndarray, ties: str, names: list[str]) -> list[dict[str, Any]]:
    """The score test of a time-varying coefficient, per covariate and for all of them, as R's `cox.zph(transform="km")`.

    At the fitted coefficients, the hazard exp(x'b) is widened to exp(x'b + c x_j g(t)) with g(t) = 1 - KM(t-) centred on
    its mean over the events, and the score test of c = 0 is u' I^-1 u on the partial likelihood's score u and information
    I, with the tie handling (Efron or Breslow) the model used. A small p value says the hazard ratio of that covariate
    changes over follow-up; a large one does not show that it does not.
    """
    n, p = X.shape
    events = np.unique(time[status == 1])
    survival, running = [], 1.0
    for point in events:
        running *= 1 - ((time == point) & (status == 1)).sum() / (time >= point).sum()
        survival.append(running)
    survival = np.array(survival)
    position = np.searchsorted(events, time, side="left")
    before = np.where(position > 0, survival[np.maximum(position - 1, 0)], 1.0)
    transformed = 1 - before
    centred = transformed - transformed[status == 1].mean()
    weight = np.exp(X @ beta)
    order = np.argsort(time, kind="stable")
    ts, ws, xs, ss, gs = time[order], weight[order], X[order], status[order], centred[order]
    outer = xs[:, :, None] * xs[:, None, :]
    risk0 = np.cumsum(ws[::-1])[::-1]
    risk1 = np.cumsum((ws[:, None] * xs)[::-1], axis=0)[::-1]
    risk2 = np.cumsum((ws[:, None, None] * outer)[::-1], axis=0)[::-1]
    rows = []
    for label, cols in [*((name, [j]) for j, name in enumerate(names)), ("GLOBAL", list(range(p)))]:
        k = len(cols)
        score, information = np.zeros(p + k), np.zeros((p + k, p + k))
        for point in events:
            start, stop = np.searchsorted(ts, point, side="left"), np.searchsorted(ts, point, side="right")
            died = ss[start:stop] == 1
            d = int(died.sum())
            g = gs[start]
            wd, xd = ws[start:stop][died], xs[start:stop][died]
            tied0, tied1 = wd.sum(), (wd[:, None] * xd).sum(axis=0)
            tied2 = (wd[:, None, None] * xd[:, :, None] * xd[:, None, :]).sum(axis=0)
            sum_x = xd.sum(axis=0)
            score += np.concatenate([sum_x, g * sum_x[cols]])
            for step in range(d if ties == "efron" else 1):
                fraction = step / d if ties == "efron" else 0.0
                repeat = 1 if ties == "efron" else d
                s0, s1, s2 = risk0[start] - fraction * tied0, risk1[start] - fraction * tied1, risk2[start] - fraction * tied2
                mean = np.concatenate([s1, g * s1[cols]]) / s0
                block = np.zeros((p + k, p + k))
                block[:p, :p] = s2
                block[:p, p:] = g * s2[:, cols]
                block[p:, :p] = g * s2[cols, :]
                block[p:, p:] = g * g * s2[np.ix_(cols, cols)]
                score -= repeat * mean
                information += repeat * (block / s0 - np.outer(mean, mean))
        statistic = float(score @ np.linalg.solve(information, score))
        rows.append({"name": label, "chiSquare": statistic, "df": k, "pValue": float(stats.chi2.sf(statistic, k))})
    return rows


# -- many tests -------------------------------------------------------------------------------------------------------

def adjust_pvalues(pvalues: Any, *, method: str = "holm", label: str | None = None) -> dict[str, Any]:
    """Adjust p values for the number of tests made: "bonferroni", "holm" (step-down, controls the family-wise error rate)
    or "bh" (Benjamini-Hochberg, controls the false discovery rate). The adjusted values come back in the order given."""
    record = "adjust_pvalues"
    p = pd.to_numeric(_series(pvalues, "p"), errors="coerce")
    if len(p) == 0 or p.isna().any() or ((p < 0) | (p > 1)).any():
        return _declined(record, label, "invalid_pvalues", n={"tests": len(p)})
    if method not in {"bonferroni", "holm", "bh"}:
        raise ValueError("method must be bonferroni, holm or bh")
    values = p.to_numpy(dtype=float)
    m = len(values)
    order = np.argsort(values, kind="stable")
    ranked = values[order]
    if method == "bonferroni":
        adjusted = np.minimum(1.0, ranked * m)
    elif method == "holm":
        adjusted = np.minimum(1.0, np.maximum.accumulate(ranked * (m - np.arange(m))))
    else:
        adjusted = np.minimum(1.0, np.minimum.accumulate((ranked * m / (np.arange(m) + 1))[::-1])[::-1])
    result = np.empty(m)
    result[order] = adjusted
    return _entry(record, label, estimand=f"{method} adjusted p values for {m} tests", n={"tests": m}, estimate=None,
                  values={"method": method, "adjusted": result.tolist(), "rejectedAt05": int((result <= 0.05).sum())})


# -- paired binary, diagnostic accuracy, discrimination, agreement, competing risks, multiple imputation --------

def _counts_2x2(table: Any) -> np.ndarray | None:
    try:
        counts = np.asarray(table, dtype=float)
    except (TypeError, ValueError):
        return None
    if counts.shape != (2, 2) or not np.isfinite(counts).all() or (counts < 0).any() or (counts != np.round(counts)).any():
        return None
    return counts


def mcnemar(table: Any, *, level: float = 0.95, label: str | None = None) -> dict[str, Any]:
    """McNemar's test for a paired binary outcome: rows are the first measurement (yes, no), columns the second.

    Only the discordant pairs b (yes then no) and c (no then yes) carry information. The p value is the exact
    binomial test of b among b + c when b + c < 25, otherwise the continuity-corrected chi-square (R's mcnemar.test
    default); both, the uncorrected chi-square and the mid-p are in `values`. The estimate is the difference of the
    paired proportions (b - c) / n with its Wald interval, and the conditional odds ratio b / c with the exact interval
    from the Clopper-Pearson interval of b / (b + c).
    """
    method = "mcnemar"
    if not isinstance(level, (int, float)) or not math.isfinite(level) or not 0 < level < 1:
        return _declined(method, label, "invalid_confidence_level")
    counts = _counts_2x2(table)
    if counts is None:
        return _declined(method, label, "invalid_counts")
    a, b, c, d = (int(counts[0, 0]), int(counts[0, 1]), int(counts[1, 0]), int(counts[1, 1]))
    total = a + b + c + d
    n = {"pairs": total, "discordant": b + c}
    if b + c == 0:
        return _declined(method, label, "no_discordant_pairs", n=n)
    diagnostics = []
    exact = stats.binomtest(b, b + c, 0.5)
    lower_tail, upper_tail = stats.binom.cdf(min(b, c) - 1, b + c, 0.5), stats.binom.pmf(min(b, c), b + c, 0.5)
    mid_p = min(1.0, 2 * (lower_tail + 0.5 * upper_tail))
    chi2 = (b - c) ** 2 / (b + c)
    chi2_corrected = (abs(b - c) - 1) ** 2 / (b + c) if abs(b - c) >= 1 else 0.0
    use_exact = b + c < 25
    if use_exact:
        diagnostics.append(_diagnostic("exact_test_used", NOTICE, discordant=b + c))
    p_value = exact.pvalue if use_exact else float(stats.chi2.sf(chi2_corrected, 1))
    z = stats.norm.ppf(1 - (1 - level) / 2)
    difference = (b - c) / total
    se = math.sqrt(max((b + c) - (b - c) ** 2 / total, 0.0)) / total
    proportion = exact.proportion_ci(confidence_level=level, method="exact")
    ratio = (b / c) if c else None
    to_ratio = lambda p: p / (1 - p) if p < 1 else None  # noqa: E731
    values = {"discordantFirstOnly": b, "discordantSecondOnly": c, "chi2": chi2, "chi2Corrected": chi2_corrected,
              "chi2CorrectedP": float(stats.chi2.sf(chi2_corrected, 1)), "chi2P": float(stats.chi2.sf(chi2, 1)),
              "exactP": float(exact.pvalue), "midP": float(mid_p), "primaryTest": "exact_binomial" if use_exact else "chi2_corrected",
              "proportionFirst": (a + b) / total, "proportionSecond": (a + c) / total,
              "conditionalOddsRatio": ratio,
              "conditionalOddsRatioInterval": [to_ratio(proportion.low), to_ratio(proportion.high)],
              "shares": _shares({"bothYes": a, "firstOnly": b, "secondOnly": c, "bothNo": d}, total)}
    if c == 0:
        diagnostics.append(_diagnostic("conditional_odds_ratio_not_estimable", WARNING))
    return _entry(method, label, estimand="difference of paired proportions, first measurement minus second", n=n,
                  estimate=difference, interval=(difference - z * se, difference + z * se), level=level,
                  p_value=p_value, values=values, diagnostics=diagnostics)


def _proportion_interval(successes: int, trials: int, level: float, kind: str) -> tuple[float, float] | None:
    if trials <= 0:
        return None
    if kind == "clopper-pearson":
        ci = stats.binomtest(successes, trials).proportion_ci(confidence_level=level, method="exact")
    else:
        ci = stats.binomtest(successes, trials).proportion_ci(confidence_level=level, method="wilson")
    return float(ci.low), float(ci.high)


def diagnostic_accuracy(tp: Any, fp: Any, fn: Any, tn: Any, *, interval: str = "wilson", level: float = 0.95,
                        label: str | None = None) -> dict[str, Any]:
    """Sensitivity, specificity, predictive values, accuracy and likelihood ratios of a test against a reference.

    Proportions carry Wilson (default) or Clopper-Pearson ("clopper-pearson") intervals; the likelihood ratios carry
    the log-method interval of Simel, Samsa & Matchar (1991). Predictive values hold at the sample's prevalence only.
    """
    method = "diagnostic_accuracy"
    if not isinstance(level, (int, float)) or not math.isfinite(level) or not 0 < level < 1:
        return _declined(method, label, "invalid_confidence_level")
    if interval not in {"wilson", "clopper-pearson"}:
        raise ValueError("interval must be wilson or clopper-pearson")
    counts = _counts_2x2([[tp, fp], [fn, tn]])
    if counts is None:
        return _declined(method, label, "invalid_counts")
    tp, fp, fn, tn = (int(counts[0, 0]), int(counts[0, 1]), int(counts[1, 0]), int(counts[1, 1]))
    n = {"total": tp + fp + fn + tn, "diseased": tp + fn, "nonDiseased": fp + tn}
    if tp + fn == 0:
        return _declined(method, label, "no_reference_positives", n=n)
    if fp + tn == 0:
        return _declined(method, label, "no_reference_negatives", n=n)
    diagnostics = [_diagnostic("predictive_values_at_sample_prevalence", NOTICE, prevalence=(tp + fn) / n["total"])]

    def share(successes, trials):
        return {"estimate": successes / trials if trials else None, "n": successes, "denominator": trials,
                "interval": list(_proportion_interval(successes, trials, level, interval)) if trials else None}

    values = {"sensitivity": share(tp, tp + fn), "specificity": share(tn, fp + tn), "ppv": share(tp, tp + fp),
              "npv": share(tn, fn + tn), "accuracy": share(tp + tn, n["total"]), "prevalence": share(tp + fn, n["total"]),
              "intervalMethod": interval}
    z = stats.norm.ppf(1 - (1 - level) / 2)
    sens, spec = tp / (tp + fn), tn / (fp + tn)
    if fp > 0 and tp > 0:
        lr_pos = sens / (1 - spec)
        se_pos = math.sqrt(1 / tp - 1 / (tp + fn) + 1 / fp - 1 / (fp + tn))
        values["positiveLikelihoodRatio"] = {"estimate": lr_pos, "interval": [lr_pos * math.exp(-z * se_pos), lr_pos * math.exp(z * se_pos)]}
    else:
        values["positiveLikelihoodRatio"] = None
        diagnostics.append(_diagnostic("likelihood_ratio_not_estimable", WARNING, ratio="positive"))
    if fn > 0 and tn > 0:
        lr_neg = (1 - sens) / spec
        se_neg = math.sqrt(1 / fn - 1 / (tp + fn) + 1 / tn - 1 / (fp + tn))
        values["negativeLikelihoodRatio"] = {"estimate": lr_neg, "interval": [lr_neg * math.exp(-z * se_neg), lr_neg * math.exp(z * se_neg)]}
    else:
        values["negativeLikelihoodRatio"] = None
        diagnostics.append(_diagnostic("likelihood_ratio_not_estimable", WARNING, ratio="negative"))
    if min(tp + fn, fp + tn) < 30:
        diagnostics.append(_diagnostic("small_reference_group", NOTICE, smallest=min(tp + fn, fp + tn)))
    return _entry(method, label, estimand="sensitivity and specificity of the index test against the reference standard",
                  n=n, estimate=None, level=level, values=values, diagnostics=diagnostics)


def roc_auc(scores: Any, labels: Any, *, level: float = 0.95, label: str | None = None) -> dict[str, Any]:
    """Area under the ROC curve with the DeLong, DeLong & Clarke-Pearson (1988) variance and a normal interval on the
    AUC scale clipped to [0, 1], as pROC's ci.auc(method = "delong"). `labels` are 0/1 (1 = positive); a higher score
    is taken to indicate a positive. Ties count one half."""
    method = "roc_auc"
    if not isinstance(level, (int, float)) or not math.isfinite(level) or not 0 < level < 1:
        return _declined(method, label, "invalid_confidence_level")
    try:
        frame = _frame({"score": scores, "label": labels})
    except ValueError:
        return _declined(method, label, "invalid_labels")
    read = len(frame)
    frame["score"] = pd.to_numeric(frame["score"], errors="coerce")
    frame["label"] = pd.to_numeric(frame["label"], errors="coerce")
    frame = frame.dropna()
    if not frame["label"].isin([0, 1]).all():
        return _declined(method, label, "invalid_labels")
    positives = frame.loc[frame["label"] == 1, "score"].to_numpy(dtype=float)
    negatives = frame.loc[frame["label"] == 0, "score"].to_numpy(dtype=float)
    n = {"positives": len(positives), "negatives": len(negatives)}
    if len(positives) < 2 or len(negatives) < 2:
        return _declined(method, label, "single_class", n=n)
    diagnostics = _missing_diagnostics(read, len(frame))
    psi = (positives[:, None] > negatives[None, :]).astype(float) + 0.5 * (positives[:, None] == negatives[None, :])
    auc = float(psi.mean())
    v10, v01 = psi.mean(axis=1), psi.mean(axis=0)
    variance = float(np.var(v10, ddof=1) / len(positives) + np.var(v01, ddof=1) / len(negatives))
    se = math.sqrt(variance) if variance > 0 else 0.0
    z = stats.norm.ppf(1 - (1 - level) / 2)
    p_value = float(2 * stats.norm.sf(abs(auc - 0.5) / se)) if se > 0 else None
    if auc < 0.5:
        diagnostics.append(_diagnostic("auc_below_half", WARNING, auc=auc))
    if se == 0:
        diagnostics.append(_diagnostic("complete_separation", NOTICE))
    return _entry(method, label, estimand="probability that a random positive scores above a random negative (ties count one half)",
                  n=n, estimate=auc, interval=(max(0.0, auc - z * se), min(1.0, auc + z * se)), level=level, p_value=p_value,
                  values={"auc": auc, "se": se, "variance": variance, "intervalMethod": "delong", "pAgainst": 0.5},
                  diagnostics=diagnostics)


def agreement(first: Any, second: Any = None, *, measure: str = "kappa", weights: str = "linear", categories: list | None = None,
              level: float = 0.95, label: str | None = None) -> dict[str, Any]:
    """Agreement between raters or methods.

    - "kappa": Cohen's kappa of two raters' categories; "weighted_kappa": with linear or quadratic agreement weights
      over the ordered `categories`. Both with the large-sample standard error of Fleiss, Cohen & Everitt (1969),
      computed by statsmodels.
    - "icc": `first` is a subjects x raters table (or `first` and `second` two raters): ICC(2,1) (two-way random,
      absolute agreement) and ICC(3,1) (two-way mixed, consistency) of Shrout & Fleiss (1979) with the F-based intervals
      of McGraw & Wong (1996). The estimate is ICC(2,1).
    - "bland_altman": the mean difference first - second and the 95% limits of agreement, each with its t interval
      (Bland & Altman 1986; SE of a limit sqrt(3 s^2 / n)).
    """
    method = "agreement"
    if not isinstance(level, (int, float)) or not math.isfinite(level) or not 0 < level < 1:
        return _declined(method, label, "invalid_confidence_level")
    if measure not in {"kappa", "weighted_kappa", "icc", "bland_altman"}:
        raise ValueError("measure must be kappa, weighted_kappa, icc or bland_altman")
    alpha = 1 - level
    if measure in {"kappa", "weighted_kappa"}:
        try:
            frame = _frame({"first": first, "second": second}).dropna()
        except ValueError:
            return _declined(method, label, "unequal_lengths")
        levels = list(categories) if categories is not None else sorted(set(frame["first"]) | set(frame["second"]), key=str)
        if not set(frame["first"]) | set(frame["second"]) <= set(levels):
            return _declined(method, label, "unlisted_category")
        if len(levels) < 2 or len(frame) < 2:
            return _declined(method, label, "too_few_ratings", n={"subjects": len(frame)})
        index = {value: position for position, value in enumerate(levels)}
        table = np.zeros((len(levels), len(levels)))
        for one, two in zip(frame["first"], frame["second"]):
            table[index[one], index[two]] += 1
        from statsmodels.stats.inter_rater import cohens_kappa
        wt = None if measure == "kappa" else ("linear" if weights == "linear" else "quadratic")
        if measure == "weighted_kappa" and weights not in {"linear", "quadratic"}:
            raise ValueError("weights must be linear or quadratic")
        fitted = cohens_kappa(table, wt=wt, return_results=True)
        kappa, se = float(fitted.kappa), float(fitted.std_kappa)
        z = stats.norm.ppf(1 - alpha / 2)
        diagnostics = []
        p_o = float(np.trace(table) / table.sum())
        if (table.sum(axis=0) == 0).any() or (table.sum(axis=1) == 0).any():
            diagnostics.append(_diagnostic("category_unused_by_a_rater", NOTICE))
        return _entry(method, label, estimand=("Cohen's kappa" if measure == "kappa" else f"weighted kappa ({weights} weights)"),
                      n={"subjects": int(table.sum()), "categories": len(levels)}, estimate=kappa,
                      interval=(kappa - z * se, kappa + z * se), level=level,
                      p_value=float(2 * stats.norm.sf(abs(kappa) / float(fitted.std_kappa0))) if float(fitted.std_kappa0) > 0 else None,
                      values={"measure": measure, "kappa": kappa, "se": se, "seUnderNull": float(fitted.std_kappa0),
                              "observedAgreement": p_o, "table": table.astype(int).tolist(), "categories": [str(item) for item in levels],
                              **({"weights": weights} if measure == "weighted_kappa" else {})},
                      diagnostics=diagnostics)
    if measure == "icc":
        if second is not None:
            try:
                ratings = _frame({"first": first, "second": second})
            except ValueError:
                return _declined(method, label, "unequal_lengths")
        else:
            ratings = pd.DataFrame(first).apply(pd.to_numeric, errors="coerce")
        ratings = ratings.apply(pd.to_numeric, errors="coerce")
        read = len(ratings)
        ratings = ratings.dropna()
        n_subjects, k = ratings.shape
        if n_subjects < 2 or k < 2:
            return _declined(method, label, "too_few_ratings", n={"subjects": n_subjects, "raters": k})
        x = ratings.to_numpy(dtype=float)
        grand = x.mean()
        ss_rows = k * ((x.mean(axis=1) - grand) ** 2).sum()
        ss_cols = n_subjects * ((x.mean(axis=0) - grand) ** 2).sum()
        ss_error = ((x - grand) ** 2).sum() - ss_rows - ss_cols
        msr, msc = ss_rows / (n_subjects - 1), ss_cols / (k - 1)
        mse = ss_error / ((n_subjects - 1) * (k - 1))
        if mse <= 0 or msr <= 0:
            return _declined(method, label, "no_variation", n={"subjects": n_subjects, "raters": k})
        icc3 = (msr - mse) / (msr + (k - 1) * mse)
        icc2 = (msr - mse) / (msr + (k - 1) * mse + k * (msc - mse) / n_subjects)
        df1, df2 = n_subjects - 1, (n_subjects - 1) * (k - 1)
        f0 = msr / mse
        fl, fu = f0 / stats.f.ppf(1 - alpha / 2, df1, df2), f0 * stats.f.ppf(1 - alpha / 2, df2, df1)
        icc3_ci = ((fl - 1) / (fl + k - 1), (fu - 1) / (fu + k - 1))
        a = k * icc2 / (n_subjects * (1 - icc2))
        b = 1 + k * icc2 * (n_subjects - 1) / (n_subjects * (1 - icc2))
        v = (a * msc + b * mse) ** 2 / ((a * msc) ** 2 / (k - 1) + (b * mse) ** 2 / df2)
        f_star, f_star2 = stats.f.ppf(1 - alpha / 2, df1, v), stats.f.ppf(1 - alpha / 2, v, df1)
        icc2_ci = (n_subjects * (msr - f_star * mse) / (f_star * (k * msc + (k * n_subjects - k - n_subjects) * mse) + n_subjects * msr),
                   n_subjects * (f_star2 * msr - mse) / (k * msc + (k * n_subjects - k - n_subjects) * mse + n_subjects * f_star2 * msr))
        diagnostics = _missing_diagnostics(read, n_subjects)
        if n_subjects < 30:
            diagnostics.append(_diagnostic("few_subjects", NOTICE, subjects=n_subjects))
        return _entry(method, label, estimand="ICC(2,1): absolute agreement of a single rater, raters random", n={"subjects": n_subjects, "raters": k},
                      estimate=icc2, interval=icc2_ci, level=level, p_value=float(stats.f.sf(f0, df1, df2)),
                      values={"measure": "icc", "icc2_1": icc2, "icc2_1Interval": list(icc2_ci), "icc3_1": icc3,
                              "icc3_1Interval": list(icc3_ci), "F": f0, "df1": df1, "df2": df2, "msRows": msr, "msColumns": msc, "msError": mse},
                      diagnostics=diagnostics)
    try:
        frame = _frame({"first": first, "second": second}).apply(pd.to_numeric, errors="coerce")
    except ValueError:
        return _declined(method, label, "unequal_lengths")
    read = len(frame)
    frame = frame.dropna()
    count = len(frame)
    if count < 3:
        return _declined(method, label, "too_few_ratings", n={"pairs": count})
    difference = (frame["first"] - frame["second"]).to_numpy(dtype=float)
    mean_value = ((frame["first"] + frame["second"]) / 2).to_numpy(dtype=float)
    bias, sd = float(difference.mean()), float(difference.std(ddof=1))
    t = stats.t.ppf(1 - alpha / 2, count - 1)
    se_bias, se_limit = sd / math.sqrt(count), math.sqrt(3 * sd * sd / count)
    lower, upper = bias - Z_975 * sd, bias + Z_975 * sd
    diagnostics = _missing_diagnostics(read, count)
    slope = stats.linregress(mean_value, difference) if np.ptp(mean_value) > 0 else None
    if slope is not None and slope.pvalue < 0.05:
        diagnostics.append(_diagnostic("proportional_bias", WARNING, slope=float(slope.slope), p=float(slope.pvalue)))
    return _entry(method, label, estimand="mean difference first - second (bias) with 95% limits of agreement", n={"pairs": count},
                  estimate=bias, interval=(bias - t * se_bias, bias + t * se_bias), level=level,
                  values={"measure": "bland_altman", "bias": bias, "sdDifference": sd, "lowerLimit": lower, "upperLimit": upper,
                          "lowerLimitInterval": [lower - t * se_limit, lower + t * se_limit],
                          "upperLimitInterval": [upper - t * se_limit, upper + t * se_limit]},
                  diagnostics=diagnostics)


def cumulative_incidence(time: Any, event: Any, *, cause: Any = 1, times: list[float] | None = None,
                         label: str | None = None) -> dict[str, Any]:
    """Cumulative incidence of one cause in the presence of competing events: the Aalen-Johansen estimator.

    `event` is 0 for censored and another code for each cause; `cause` names the one estimated. CIF(t) is the sum
    over event times t_j <= t of S(t_j-) d_cause,j / n_j, with S the Kaplan-Meier survival from any event
    (R survival::survfit with a factor status gives the same numbers). 1 - Kaplan-Meier with competing events
    censored is reported beside it: it overstates the incidence. Intervals are not computed by this helper.
    """
    method = "cumulative_incidence"
    try:
        frame = _frame({"time": time, "event": event})
    except ValueError:
        return _declined(method, label, "invalid_survival_data")
    read = len(frame)
    frame["time"] = pd.to_numeric(frame["time"], errors="coerce")
    frame = frame.dropna()
    if len(frame) == 0 or (frame["time"] < 0).any():
        return _declined(method, label, "invalid_survival_data", n={"rows": read})
    status = frame["event"]
    if not (status == cause).any():
        return _declined(method, label, "no_events_of_cause", n={"rows": len(frame)})
    competing = sorted({str(value) for value in status.unique() if value != 0 and value != cause})
    times_sorted = np.sort(frame["time"].unique())
    surv, cif, naive_surv = 1.0, 0.0, 1.0
    rows = []
    for t in times_sorted:
        at_risk = int((frame["time"] >= t).sum())
        here = frame[frame["time"] == t]
        d_cause = int((here["event"] == cause).sum())
        d_any = int((here["event"] != 0).sum())
        if d_any == 0:
            continue
        cif += surv * d_cause / at_risk
        surv *= 1 - d_any / at_risk
        naive_surv *= 1 - d_cause / at_risk
        rows.append({"time": float(t), "atRisk": at_risk, "eventsOfCause": d_cause, "eventsAny": d_any,
                     "cumulativeIncidence": cif, "naiveOneMinusKm": 1 - naive_surv})
    diagnostics = _missing_diagnostics(read, len(frame))
    if competing:
        diagnostics.append(_diagnostic("competing_events_present", NOTICE, causes=competing))
    at = []
    for t in times or []:
        before = [row for row in rows if row["time"] <= t]
        at.append({"time": float(t), "cumulativeIncidence": before[-1]["cumulativeIncidence"] if before else 0.0,
                   "beyondFollowUp": bool(t > float(frame["time"].max()))})
    return _entry(method, label, estimand=f"cumulative incidence of cause {cause} by time, competing events not censored",
                  n={"rows": len(frame), "eventsOfCause": int((status == cause).sum()), "competingEvents": int(((status != 0) & (status != cause)).sum())},
                  estimate=rows[-1]["cumulativeIncidence"] if rows else None,
                  values={"cause": str(cause), "table": rows, "at": at, "intervals": "not computed"},
                  diagnostics=diagnostics)


def pool_imputations(estimates: Any, variances: Any, *, complete_data_df: float | None = None,
                     level: float = 0.95, label: str | None = None) -> dict[str, Any]:
    """Combine one parameter's estimate across m imputed datasets by Rubin's rules (Rubin 1987).

    Q = mean estimate; W = mean within-imputation variance; B = between-imputation variance; T = W + (1 + 1/m) B.
    The interval and p value use t on Rubin's df (m - 1)(1 + 1/r)^2, r = (1 + 1/m) B / W, or the Barnard-Rubin (1999)
    small-sample df when `complete_data_df` is given (mice::pool does the same with dfcom). The fraction of missing
    information lambda = (1 + 1/m) B / T is reported.
    """
    method = "pool_imputations"
    if not isinstance(level, (int, float)) or not math.isfinite(level) or not 0 < level < 1:
        return _declined(method, label, "invalid_confidence_level")
    q = pd.to_numeric(_series(estimates, "q"), errors="coerce")
    u = pd.to_numeric(_series(variances, "u"), errors="coerce")
    m = len(q)
    if m != len(u) or q.isna().any() or u.isna().any() or (u < 0).any() or not np.isfinite(q).all() or not np.isfinite(u).all():
        return _declined(method, label, "invalid_values", n={"imputations": m})
    if m < 2:
        return _declined(method, label, "fewer_than_two_imputations", n={"imputations": m})
    q_bar, w = float(q.mean()), float(u.mean())
    b = float(q.var(ddof=1))
    t_var = w + (1 + 1 / m) * b
    if t_var <= 0:
        return _declined(method, label, "invalid_values", n={"imputations": m})
    lam = (1 + 1 / m) * b / t_var
    r = (1 + 1 / m) * b / w if w > 0 else math.inf
    df_old = (m - 1) / lam ** 2 if lam > 0 else math.inf
    df = df_old
    if complete_data_df is not None:
        nu_com = float(complete_data_df)
        nu_obs = (nu_com + 1) / (nu_com + 3) * nu_com * (1 - lam)
        df = df_old * nu_obs / (df_old + nu_obs) if math.isfinite(df_old) else nu_obs
    se = math.sqrt(t_var)
    crit = stats.t.ppf(1 - (1 - level) / 2, df) if math.isfinite(df) else stats.norm.ppf(1 - (1 - level) / 2)
    statistic = q_bar / se if se > 0 else None
    p_value = None if statistic is None else float(2 * (stats.t.sf(abs(statistic), df) if math.isfinite(df) else stats.norm.sf(abs(statistic))))
    diagnostics = []
    if lam > 0.5:
        diagnostics.append(_diagnostic("high_fraction_missing_information", WARNING, fmi=lam))
    if m < 5:
        diagnostics.append(_diagnostic("few_imputations", NOTICE, imputations=m))
    return _entry(method, label, estimand="the parameter pooled over imputations (Rubin's rules)", n={"imputations": m},
                  estimate=q_bar, interval=(q_bar - crit * se, q_bar + crit * se), level=level, p_value=p_value,
                  values={"withinVariance": w, "betweenVariance": b, "totalVariance": t_var, "se": se,
                          "df": df if math.isfinite(df) else None, "dfMethod": "barnard_rubin" if complete_data_df is not None else "rubin",
                          "relativeIncreaseInVariance": r if math.isfinite(r) else None, "fractionMissingInformation": lam},
                  diagnostics=diagnostics)
