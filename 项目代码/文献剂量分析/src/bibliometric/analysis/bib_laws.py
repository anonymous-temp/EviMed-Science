# [IN] articles, stats (top_authors, top_journals)
# [OUT] dict with law test results (lotka, bradford, zipf)
# [POS] src/bibliometric/analysis/bib_laws.py - bibliometric law testing

from __future__ import annotations

import logging
from collections import Counter

import numpy as np
from scipy import optimize, special
from scipy import stats as sp_stats

logger = logging.getLogger(__name__)


#: Below this many authors the Lotka distribution is not tested at all: the
#: Kolmogorov-Smirnov distance of a few dozen points cannot separate a power law
#: from its alternatives, and a verdict printed anyway reads as a finding.
LOTKA_MIN_AUTHORS = 50
#: Clauset, Shalizi & Newman (2009): a power law is "ruled out" when the bootstrap
#: p-value of the KS distance is below 0.1; above it, the model is merely not rejected.
LOTKA_REJECT_P = 0.10
LOTKA_BOOTSTRAPS = 200
_ALPHA_BOUNDS = (1.01, 12.0)


def test_bibliometric_laws(
    articles: list[dict], stats: dict, *, author_normalization: str | None = None,
    random_state: int = 0,
) -> dict:
    """Test Lotka's Law, Bradford's Law, and Zipf's Law.

    Lotka is a goodness-of-fit test (discrete power-law MLE, KS distance,
    parametric bootstrap p); Bradford and Zipf are descriptive fits and carry no
    conformity verdict. ``author_normalization`` is recorded because the author
    count, and so the exponent, depends on how names were merged.
    """
    return {
        "lotka": _test_lotka(articles, author_normalization=author_normalization, random_state=random_state),
        "bradford": _test_bradford(articles),
        "zipf": _test_zipf(articles),
    }


def lotka_fit(counts: np.ndarray) -> float:
    """Maximum-likelihood exponent of the discrete power law P(x) = x^-a / zeta(a), x >= 1.

    The log-likelihood depends on the data only through n and sum(ln x), so one
    bounded scalar optimisation fits it (Clauset et al. 2009, eq. 3.5 with xmin = 1).
    """
    counts = np.asarray(counts, dtype=float)
    n, sum_log = counts.size, float(np.log(counts).sum())
    result = optimize.minimize_scalar(
        lambda a: a * sum_log + n * np.log(special.zeta(a)),
        bounds=_ALPHA_BOUNDS, method="bounded", options={"xatol": 1e-6},
    )
    return float(result.x)


def lotka_ks_distance(counts: np.ndarray, alpha: float) -> float:
    """Largest gap between the empirical and the fitted discrete power-law CDF."""
    values, freq = np.unique(np.asarray(counts, dtype=int), return_counts=True)
    empirical = np.cumsum(freq) / freq.sum()
    model = 1.0 - special.zeta(alpha, values + 1.0) / special.zeta(alpha)
    # The empirical CDF steps at each value; compare just after and just before the step.
    before = np.concatenate(([0.0], empirical[:-1]))
    model_before = np.concatenate(([0.0], model[:-1]))
    return float(max(np.abs(empirical - model).max(), np.abs(before - model_before).max()))


def lotka_gof(counts: np.ndarray, *, bootstraps: int = LOTKA_BOOTSTRAPS, random_state: int = 0) -> dict:
    """Fit, distance and parametric-bootstrap p-value of the discrete power law.

    The p-value is the share of ``bootstraps`` synthetic samples of the same size,
    drawn from the fitted law and refitted, whose KS distance is at least the
    observed one. The same seed gives the same answer.
    """
    counts = np.asarray(counts, dtype=int)
    alpha = lotka_fit(counts)
    distance = lotka_ks_distance(counts, alpha)
    rng = np.random.default_rng(random_state)
    exceed, alphas = 0, []
    for _ in range(bootstraps):
        sample = np.minimum(rng.zipf(alpha, size=counts.size), 10**9)
        a_b = lotka_fit(sample)
        alphas.append(a_b)
        exceed += lotka_ks_distance(sample, a_b) >= distance
    low, high = np.percentile(alphas, [2.5, 97.5])
    return {
        "exponent": alpha, "ks_distance": distance, "p_value": (exceed + 1) / (bootstraps + 1),
        "exponent_ci95": (float(low), float(high)), "bootstraps": bootstraps,
    }


def _test_lotka(articles: list[dict], *, author_normalization: str | None = None, random_state: int = 0) -> dict:
    """Test Lotka's Law: the number of authors with n papers follows n^-a.

    Reports a discrete power-law MLE exponent with a bootstrap interval, the KS
    distance and its bootstrap p-value. ``gof`` is ``rejected`` (p < 0.10),
    ``not_rejected`` (never "conforms": a failure to reject is not a proof) or
    ``not_tested`` when fewer than ``LOTKA_MIN_AUTHORS`` authors exist.
    """
    author_counts = Counter()
    for art in articles:
        for author in art.get("authors_normalized", []):
            author_counts[author] += 1

    n_authors = len(author_counts)
    if n_authors == 0:
        return {"valid": False, "reason": "no authors"}

    prod_freq = Counter(author_counts.values())
    one_paper = prod_freq.get(1, 0)
    base = {
        "valid": True,
        "n_authors": n_authors,
        "one_paper_authors": one_paper,
        "pct_one_paper": round(one_paper / n_authors, 3),
        "author_normalization": author_normalization or "",
        "method": "discrete power-law MLE, KS distance, parametric bootstrap p (Clauset, Shalizi & Newman 2009)",
        "productivity_distribution": {int(k): v for k, v in sorted(prod_freq.items())[:10]},
    }
    if n_authors < LOTKA_MIN_AUTHORS:
        return {**base, "gof": "not_tested", "reason": f"fewer than {LOTKA_MIN_AUTHORS} authors"}
    if len(prod_freq) < 2:
        # Every author has the same number of papers: no power law has a likelihood maximum.
        return {**base, "gof": "not_tested", "reason": "one productivity level only"}

    fit = lotka_gof(np.array(list(author_counts.values())), random_state=random_state)
    return {
        **base,
        "gof": "rejected" if fit["p_value"] < LOTKA_REJECT_P else "not_rejected",
        "exponent": round(fit["exponent"], 2),
        "exponent_ci95": [round(fit["exponent_ci95"][0], 2), round(fit["exponent_ci95"][1], 2)],
        "ks_distance": round(fit["ks_distance"], 4),
        "p_value": round(fit["p_value"], 4),
        "bootstraps": fit["bootstraps"],
    }


def _test_bradford(articles: list[dict]) -> dict:
    """Test Bradford's Law: journal scatter into core/periphery zones."""
    journal_counts = Counter()
    for art in articles:
        j = art.get("journal", {}).get("title", "")
        if j:
            journal_counts[j] += 1

    if len(journal_counts) < 5:
        return {"valid": False, "reason": "too few journals"}

    sorted_journals = journal_counts.most_common()
    total_articles = sum(c for _, c in sorted_journals)
    third = total_articles / 3

    zones = []
    cumulative = 0
    zone_journals = []
    zone_num = 1

    for j, count in sorted_journals:
        cumulative += count
        zone_journals.append(j)
        if cumulative >= third * zone_num and zone_num <= 3:
            zones.append({
                "zone": zone_num,
                "journals": len(zone_journals),
                "articles": cumulative if zone_num == 1 else cumulative - sum(
                    z["articles"] for z in zones
                ),
                "core_journals": zone_journals[:5],
            })
            zone_journals = []
            zone_num += 1

    if len(zones) < 2:
        return {"valid": False, "reason": "insufficient data for zone analysis"}

    bradford_multiplier = None
    if len(zones) >= 2 and zones[0]["journals"] > 0:
        bradford_multiplier = round(
            zones[1]["journals"] / max(zones[0]["journals"], 1), 2
        )

    return {
        "valid": True,
        "zones": zones,
        "bradford_multiplier": bradford_multiplier,
        "total_journals": len(journal_counts),
        "core_journals": [j for j, _ in sorted_journals[:zones[0]["journals"]]]
        if zones else [],
    }


def _test_zipf(articles: list[dict]) -> dict:
    """Test Zipf's Law on keyword frequency distribution."""
    kw_counts = Counter()
    for art in articles:
        for kw in art.get("keywords_merged", []):
            kw_counts[kw] += 1

    if len(kw_counts) < 10:
        return {"valid": False, "reason": "too few keywords"}

    sorted_kw = kw_counts.most_common()
    ranks = np.arange(1, len(sorted_kw) + 1, dtype=float)
    freqs = np.array([c for _, c in sorted_kw], dtype=float)

    log_r = np.log10(ranks)
    log_f = np.log10(freqs)
    slope, intercept, r_value, p_value, std_err = sp_stats.linregress(log_r, log_f)

    return {
        "valid": True,
        "exponent": round(-slope, 2),
        "r_squared": round(r_value ** 2, 4),
        "p_value": round(p_value, 6),
        # A log-log OLS slope is a description. R^2 is not a goodness-of-fit test, so
        # no conformity verdict is derived from it (the former |a-1|<0.3 and R^2>0.8
        # cut-offs had no source).
        "n_keywords": len(kw_counts),
    }
