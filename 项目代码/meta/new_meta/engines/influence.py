"""Influence diagnostics and advanced sensitivity analysis.

Provides Cook's distance, DFBETAS, hat values, and Baujat plot data
for identifying influential studies in meta-analysis, and a p-curve.
All computations are deterministic (numpy/scipy), no LLM involved.
"""
from __future__ import annotations

import numpy as np
from scipy import optimize, stats

from new_meta.schemas.meta_result import StudyEffect

#: Power the p-curve flatness test compares against (Simonsohn, Nelson & Simmons 2014).
P_CURVE_FLATNESS_POWER = 0.33
_P_SIGNIFICANT = 0.05
_P_CLIP = 1e-12


def _random_effects_fit(yi: np.ndarray, vi: np.ndarray, model: str) -> tuple[float, float, float]:
    """(mu, SE(mu), tau^2) of an inverse-variance fit; DerSimonian-Laird tau^2 for the random model."""
    k = len(yi)
    wi_fe = 1.0 / vi
    tau2 = 0.0
    if model == "random" and k > 1:
        pooled_fe = np.sum(wi_fe * yi) / np.sum(wi_fe)
        q = float(np.sum(wi_fe * (yi - pooled_fe) ** 2))
        c = float(np.sum(wi_fe) - np.sum(wi_fe ** 2) / np.sum(wi_fe))
        tau2 = max(0.0, (q - (k - 1)) / c) if c > 0 else 0.0
    wi = 1.0 / (vi + tau2)
    return float(np.sum(wi * yi) / np.sum(wi)), float(np.sqrt(1.0 / np.sum(wi))), tau2


def influence_diagnostics(
    studies: list[StudyEffect],
    model: str = "random",
) -> list[dict]:
    """Compute influence diagnostics for each study.

    Returns list of dicts with: study_id, study_label, hat_value, cooks_distance,
    dfbetas, ext_std_residual, contribution_to_q (Baujat x) and loo_influence
    (Baujat y).

    Reference: Viechtbauer & Cheung (2010). ``ext_std_residual`` is the
    externally standardized (studentized deleted) residual
    ``(y_i - mu_{-i}) / sqrt(v_i + tau2_{-i} + SE(mu_{-i})^2)`` and ``dfbetas``
    is ``(mu - mu_{-i}) / SE(mu_{-i})``, each from the fit with study i left out
    and its own tau^2 (audit-1210 E2-7); the usual cut-offs |rstudent| > 2 and
    |DFBETAS| > 1 apply to them. Cook's distance, the hat value and the Baujat
    quantities use the full-data weights.
    """
    if len(studies) < 3:
        return []

    k = len(studies)
    yi = np.array([s.yi for s in studies])
    vi = np.array([s.vi for s in studies])

    pooled, _, tau2 = _random_effects_fit(yi, vi, model)
    wi = 1.0 / (vi + tau2)
    h = wi / np.sum(wi)  # diagonal of the hat matrix of the intercept-only model
    resid = yi - pooled
    e_std = resid * np.sqrt(wi)  # internally standardized residual

    # Cook's distance with the full-data weights: D_i = e_std_i^2 h_i / (1 - h_i)^2 (p = 1 parameter).
    cooks_d = np.zeros(k)
    ext_resid = np.zeros(k)
    dfbetas = np.zeros(k)
    loo_influence = np.zeros(k)
    for i in range(k):
        if (1 - h[i]) > 1e-10:
            cooks_d[i] = e_std[i] ** 2 * h[i] / (1 - h[i]) ** 2
        keep = np.arange(k) != i
        mu_i, se_i, tau2_i = _random_effects_fit(yi[keep], vi[keep], model)
        ext_resid[i] = (yi[i] - mu_i) / np.sqrt(vi[i] + tau2_i + se_i ** 2)
        dfbetas[i] = (pooled - mu_i) / se_i
        # Baujat y: shift of the pooled estimate with the full-data weights kept for the rest.
        loo_influence[i] = abs(pooled - np.sum(wi[keep] * yi[keep]) / np.sum(wi[keep]))

    contrib_q = wi * resid ** 2  # study contribution to Q (Baujat x-axis)

    results = []
    for i, s in enumerate(studies):
        results.append({
            "study_id": s.study_id,
            "study_label": s.study_label,
            "hat_value": float(h[i]),
            "cooks_distance": float(cooks_d[i]),
            "dfbetas": float(dfbetas[i]),
            "ext_std_residual": float(ext_resid[i]),
            "contribution_to_q": float(contrib_q[i]),
            "loo_influence": float(loo_influence[i]),
        })
    return results


def _power_noncentrality(power: float) -> float:
    """Non-centrality delta at which a two-sided z test at alpha = .05 has the given power."""
    z_crit = float(stats.norm.isf(_P_SIGNIFICANT / 2))

    def gap(delta: float) -> float:
        return float(stats.norm.sf(z_crit - delta) + stats.norm.cdf(-z_crit - delta)) - power

    return float(optimize.brentq(gap, 0.0, 10.0, xtol=1e-12))


def p_curve_analysis(
    studies: list[StudyEffect],
) -> dict:
    """P-curve of the significant study results (z tests, two-sided p < .05).

    References: Simonsohn, Nelson & Simmons (2014); Simonsohn, Simmons & Nelson
    (2015) for the Stouffer form of both tests. For each significant study the
    pp-value is the probability, given significance, of a result as extreme or
    more extreme than the one observed under a reference curve:

    - right skew (evidential value): the reference is no effect, pp_i = p_i / .05
      (uniform on 0..1); Z = sum(Phi^-1(pp_i)) / sqrt(n) is standard normal under
      it and ``right_skew_p = Phi(Z)`` is small when the curve piles up at low p.
    - flatness: the reference is a true effect with 33% power, pp_i is the
      conditional upper-tail probability under the matching non-centrality;
      ``flat_p = 1 - Phi(Z_33)`` is small when the observed curve is flatter than
      that, i.e. holds less evidential value than 33% power would give.

    Studies are z-tested from yi / se, so the tests are the z approximation of
    the published t/F versions. Returns dict with: n_significant, pp_values,
    right_skew_p, flat_p, conclusion.
    """
    if len(studies) < 3:
        return {"n_significant": 0, "conclusion": "insufficient_studies"}

    yi = np.array([s.yi for s in studies])
    se = np.array([s.se for s in studies])
    z_abs = np.abs(yi / se)
    p_values = 2 * stats.norm.sf(z_abs)

    sig_mask = p_values < _P_SIGNIFICANT
    sig_p = p_values[sig_mask]
    sig_z = z_abs[sig_mask]
    n_sig = len(sig_p)

    if n_sig < 3:
        return {
            "n_significant": n_sig,
            "conclusion": "too_few_significant",
            "total_studies": len(studies),
        }

    pp_null = np.clip(sig_p / _P_SIGNIFICANT, _P_CLIP, 1 - _P_CLIP)
    z_right = float(np.sum(stats.norm.ppf(pp_null)) / np.sqrt(n_sig))
    right_skew_p = float(stats.norm.cdf(z_right))

    delta = _power_noncentrality(P_CURVE_FLATNESS_POWER)
    pp_33 = (stats.norm.sf(sig_z - delta) + stats.norm.cdf(-sig_z - delta)) / P_CURVE_FLATNESS_POWER
    pp_33 = np.clip(pp_33, _P_CLIP, 1 - _P_CLIP)
    z_flat = float(np.sum(stats.norm.ppf(pp_33)) / np.sqrt(n_sig))
    flat_p = float(stats.norm.sf(z_flat))

    if right_skew_p < 0.05:
        conclusion = "evidential_value"
    elif flat_p < 0.05:
        conclusion = "p_hacking_suspected"
    else:
        conclusion = "inconclusive"

    return {
        "n_significant": n_sig,
        "total_studies": len(studies),
        "pp_values": pp_null.tolist(),
        "right_skew_p": right_skew_p,
        "flat_p": flat_p,
        "conclusion": conclusion,
    }
