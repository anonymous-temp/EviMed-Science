# [IN] annual record counts of the selected topic, PubMed's own annual totals (optional)
# [OUT] annual percent change with a 95% CI and a trend word derived only from its sign and interval
# [POS] src/bibliometric/analysis/growth_model.py - the only source of "rising/falling" for the publication trend

"""Is the topic growing, or is PubMed?

A topic's raw annual counts rise whenever MEDLINE indexes more, so a raw increase
is not evidence that the topic is growing. The model is a Poisson regression of
the annual counts on the year with ``log(PubMed records that year)`` as an offset:

    log E[count_t] = b0 + b1 * (t - mean t) + log(background_t)

``exp(b1) - 1`` is the annual percent change (APC) *relative to PubMed*: a topic
growing exactly as fast as the database has APC 0. Over-dispersion is handled by
a quasi-Poisson scale (Pearson chi-square / df, never below 1) and a t interval
with n - 2 degrees of freedom. A trend word is derived from the interval alone:
``rising`` only when the whole 95% CI is above 0, ``falling`` only when it is
below 0, otherwise ``no_clear_trend``. Without background totals the same model
runs on raw counts and says so (``normalization == "none"``).
"""

from __future__ import annotations

import numpy as np
from scipy import stats as sp_stats

MIN_YEARS = 5
_MAX_ITERATIONS = 100


def fit_growth(
    years: list[int],
    counts: list[int],
    background: list[int] | None = None,
    *,
    min_years: int = MIN_YEARS,
) -> dict:
    """APC of ``counts`` per year, relative to ``background`` when it is given.

    ``background[i] <= 0`` removes that year. Returns ``status`` ``fitted`` or
    ``not_tested`` (with ``reason``); never raises on data it cannot use.
    """
    year = np.asarray(years, dtype=float)
    y = np.asarray(counts, dtype=float)
    if year.size != y.size or (background is not None and len(background) != year.size):
        return _not_tested("years, counts and background differ in length")
    normalized = background is not None
    offset = np.zeros_like(y)
    keep = np.ones(y.size, dtype=bool)
    if normalized:
        b = np.asarray(background, dtype=float)
        keep = b > 0
        offset = np.log(np.where(keep, b, 1.0))
    keep &= y >= 0
    year, y, offset = year[keep], y[keep], offset[keep]
    n = year.size
    if n < min_years:
        return _not_tested(f"fewer than {min_years} usable years ({n})", n_years=n)
    if y.sum() == 0:
        return _not_tested("no records in any usable year", n_years=n)
    if np.unique(year).size != n:
        return _not_tested("a year appears twice", n_years=n)

    x = year - year.mean()
    design = np.column_stack([np.ones(n), x])
    beta = np.array([np.log(y.sum() / np.exp(offset).sum()), 0.0])
    for _ in range(_MAX_ITERATIONS):
        eta = np.clip(design @ beta + offset, -50, 50)
        mu = np.exp(eta)
        weights = mu
        z = eta - offset + (y - mu) / np.maximum(mu, 1e-12)
        info = design.T @ (design * weights[:, None])
        try:
            new_beta = np.linalg.solve(info, design.T @ (weights * z))
        except np.linalg.LinAlgError:
            return _not_tested("the regression is singular", n_years=n)
        converged = np.max(np.abs(new_beta - beta)) < 1e-10
        beta = new_beta
        if converged:
            break
    else:
        return _not_tested("the regression did not converge", n_years=n)

    mu = np.exp(np.clip(design @ beta + offset, -50, 50))
    info = design.T @ (design * mu[:, None])
    pearson = float((((y - mu) ** 2) / np.maximum(mu, 1e-12)).sum())
    dispersion = max(1.0, pearson / (n - 2))
    se = float(np.sqrt(np.linalg.inv(info)[1, 1] * dispersion))
    t_crit = float(sp_stats.t.ppf(0.975, n - 2))
    slope = float(beta[1])
    low, high = slope - t_crit * se, slope + t_crit * se
    apc = [(np.exp(v) - 1.0) * 100.0 for v in (slope, low, high)]
    return {
        "status": "fitted",
        "normalization": "pubmed_background" if normalized else "none",
        "n_years": n,
        "first_year": int(year.min()),
        "last_year": int(year.max()),
        "apc_percent": round(float(apc[0]), 2),
        "apc_ci95": [round(float(apc[1]), 2), round(float(apc[2]), 2)],
        "dispersion": round(dispersion, 3),
        "trend": trend_word(low, high),
        "method": "quasi-Poisson regression, log link"
                  + (", offset log(PubMed records per year)" if normalized else ", raw counts (no offset)")
                  + ", t interval on n-2 df",
    }


def trend_word(low: float, high: float) -> str:
    """The only trend word the report may use: from the interval of the log-rate slope."""
    if low > 0:
        return "rising"
    if high < 0:
        return "falling"
    return "no_clear_trend"


def _not_tested(reason: str, **extra) -> dict:
    return {"status": "not_tested", "trend": "not_tested", "reason": reason, **extra}


def trend_sentence(model: dict | None, lang: str = "en") -> str:
    """One sentence for the report from a ``fit_growth`` result; "" when there is no model."""
    if not isinstance(model, dict) or not model:
        return ""
    zh = lang == "zh"
    if model.get("status") != "fitted":
        reason = model.get("reason", "")
        return (f"年度趋势未做统计检验（{reason}），不使用“上升/下降”等趋势表述。" if zh
                else f"The annual trend was not tested ({reason}); no direction is stated.")
    apc, (low, high) = model["apc_percent"], model["apc_ci95"]
    span = f"{model['first_year']}–{model['last_year']}"
    interval = f"{apc:+.1f}%（95% CI {low:+.1f}% 至 {high:+.1f}%）" if zh else f"{apc:+.1f}% (95% CI {low:+.1f}% to {high:+.1f}%)"
    word = {
        "rising": ("上升", "rising"),
        "falling": ("下降", "falling"),
        "no_clear_trend": ("无明确趋势（区间包含 0）", "no clear trend (the interval includes 0)"),
    }[model["trend"]]
    if model["normalization"] == "pubmed_background":
        return (
            f"以 PubMed 同年总收录量为偏移量的回归（{span}，{model['n_years']} 个完整年份）显示，该主题相对 PubMed 整体的年均变化为 {interval}：{word[0]}。"
            if zh else
            f"Relative to PubMed's own annual output (regression with a log offset, {span}, {model['n_years']} complete years), "
            f"the topic's annual change is {interval}: {word[1]}."
        )
    return (
        f"未能取得 PubMed 同年总收录量，故未做背景校正；原始年度计数（{span}，{model['n_years']} 个完整年份）的年均变化为 {interval}：{word[0]}。该变化可能仅反映数据库收录量的增长。"
        if zh else
        f"PubMed's annual totals were unavailable, so the counts are not adjusted for database growth; "
        f"the raw annual change ({span}, {model['n_years']} complete years) is {interval}: {word[1]}. "
        "It may reflect indexing growth alone."
    )
