"""Meta-analysis core engine — fixed/random effects, heterogeneity, subgroup, sensitivity.

All computations are deterministic (numpy/scipy), no LLM involved.
"""
from __future__ import annotations

import math
import re
from typing import Callable, NamedTuple

import numpy as np
from scipy import optimize, stats

from new_meta.schemas.meta_result import (
    StudyEffect, PooledEffect, LeaveOneOutResult,
    MetaRegressionResult, CumulativeResult,
)

# The 97.5th percentile of the standard normal, in full. Every 95% Wald interval
# here uses it: a truncated 1.96 made this engine disagree with metafor, with the
# other engines of this package and with itself (adjusted_effects.py recovered a
# standard error from an interval built with 1.96 by dividing with the full value).
Z_975 = 1.959963984540054

#: A prediction interval needs at least three studies (t distribution on k - 2
#: degrees of freedom, Higgins, Thompson & Spiegelhalter 2009, eq. 12).
MIN_STUDIES_PREDICTION_INTERVAL = 3

Pooler = Callable[[list[StudyEffect], str, str], PooledEffect]


def _study_arrays(studies: list[StudyEffect], method: str) -> tuple[np.ndarray, np.ndarray]:
    """Effects and variances of the studies, or a refusal that names the reason."""
    if len(studies) < 2:
        raise ValueError(f"{method} meta-analysis requires >= 2 studies, got {len(studies)}")
    yi = np.array([s.yi for s in studies], dtype=float)
    vi = np.array([s.vi for s in studies], dtype=float)
    if np.any(~np.isfinite(yi)) or np.any(~np.isfinite(vi)):
        raise ValueError("Study effect sizes and variances must be finite")
    if np.any(vi <= 0):
        raise ValueError("All study variances must be positive")
    return yi, vi


def _weighted_studies(studies: list[StudyEffect], weights: np.ndarray) -> list[StudyEffect]:
    """Copies of the studies carrying their percentage weight in the pooled result."""
    total = float(np.sum(weights))
    updated = []
    for s, w in zip(studies, weights):
        sc = s.model_copy()
        sc.weight = float(w / total * 100)
        updated.append(sc)
    return updated


def fixed_effect(studies: list[StudyEffect], effect_measure: str, outcome_name: str) -> PooledEffect:
    """Inverse-variance fixed-effect meta-analysis."""
    yi, vi = _study_arrays(studies, "Fixed-effect")

    wi = 1.0 / vi

    pooled = np.sum(wi * yi) / np.sum(wi)
    se_pooled = np.sqrt(1.0 / np.sum(wi))

    z = pooled / se_pooled
    p = 2 * stats.norm.sf(abs(z))

    q, q_p, i2, tau2, h2 = _heterogeneity(yi, vi, wi)

    return _build_pooled(
        outcome_name=outcome_name,
        n_studies=len(studies),
        effect_measure=effect_measure,
        model="fixed",
        pooled_log=float(pooled),
        se=float(se_pooled),
        p_value=float(p),
        q=float(q), q_p=float(q_p), i2=float(i2), tau2=float(tau2), h2=float(h2),
        studies=_weighted_studies(studies, wi),
        tau_estimator="none", requested_method="FIXED",
    )


def _random_effects(
    studies: list[StudyEffect],
    effect_measure: str,
    outcome_name: str,
    *,
    requested_method: str,
    tau_estimator: str,
    hksj: bool,
) -> PooledEffect:
    """Random-effects pooling with tau^2 from ``tau_estimator`` ("DL" or "REML").

    With ``hksj`` the pooled-effect variance is rescaled by
    ``q = sum(w*(y - mu)^2)/(k - 1)`` and the interval and p value use the t
    distribution with k - 1 degrees of freedom. The rescaling is floored at 1
    (``max(1, q)``: Knapp & Hartung 2003; IntHout, Ioannidis & Borm 2014), so the
    adjusted interval is never narrower than the ordinary random-effects one;
    metafor's ``test="knha"`` has no floor, and the two agree whenever q >= 1
    (Raudenbush 2009, Table 16.3). The prediction interval then uses the adjusted
    standard error and t(k - 1), as metafor's ``predict()`` does under
    ``test="knha"``; otherwise it is the t(k - 2) interval of Higgins et al.
    (2009) on sqrt(SE^2 + tau^2).
    References: DerSimonian & Laird (1986); Viechtbauer (2005); Hartung & Knapp
    (2001); Sidik & Jonkman (2002).

    Two studies are pooled with their own tau^2 (metafor and the vcr engine do the
    same); only the prediction interval, which needs k >= 3, is withheld and the
    result says so.
    """
    yi, vi = _study_arrays(studies, requested_method)
    k = len(studies)

    wi_fixed = 1.0 / vi
    pooled_fixed = np.sum(wi_fixed * yi) / np.sum(wi_fixed)
    q = float(np.sum(wi_fixed * (yi - pooled_fixed) ** 2))
    if tau_estimator == "REML":
        tau_fit = _estimate_reml_tau2(yi, vi)
        tau2, estimator, converged = tau_fit.value, tau_fit.estimator, tau_fit.converged
    else:
        c = np.sum(wi_fixed) - np.sum(wi_fixed ** 2) / np.sum(wi_fixed)
        tau2, estimator, converged = (max(0.0, (q - (k - 1)) / c) if c > 0 else 0.0), "DL", None

    wi_star = 1.0 / (vi + tau2)
    pooled = float(np.sum(wi_star * yi) / np.sum(wi_star))
    se_re = float(np.sqrt(1.0 / np.sum(wi_star)))

    q_p = stats.chi2.sf(q, k - 1)
    i2 = max(0.0, (q - (k - 1)) / q * 100) if q > 0 else 0.0
    h2 = q / (k - 1)

    if hksj:
        q_hksj = float(np.sum(wi_star * (yi - pooled) ** 2) / (k - 1))
        se = se_re * float(np.sqrt(max(1.0, q_hksj)))
        t_crit = float(stats.t.ppf(0.975, k - 1))
        p = float(2 * stats.t.sf(abs(pooled / se), k - 1))
        pred_crit = t_crit
        ci_method = "modified_hksj_t"
    else:
        se, t_crit, ci_method = se_re, Z_975, "normal_wald"
        p = float(2 * stats.norm.sf(abs(pooled / se)))
        pred_crit = float(stats.t.ppf(0.975, max(k - 2, 1)))
    pred_se = float(np.sqrt(se ** 2 + tau2))

    result = _build_pooled(
        outcome_name=outcome_name,
        n_studies=k,
        effect_measure=effect_measure,
        model="random",
        pooled_log=pooled,
        se=se,
        p_value=p,
        q=q, q_p=float(q_p), i2=float(i2), tau2=float(tau2), h2=float(h2),
        studies=_weighted_studies(studies, wi_star),
        tau_estimator=estimator,
        ci_method=ci_method,
        requested_method=requested_method,
        fallback_reason=None if converged is not False else "reml_optimizer_failed",
        tau_estimation_converged=converged,
        crit=t_crit,
    )
    if k >= MIN_STUDIES_PREDICTION_INTERVAL:
        n_prop = _prop_harmonic_n(result.studies)
        result.prediction_interval = (
            _to_original(pooled - pred_crit * pred_se, effect_measure, n=n_prop),
            _to_original(pooled + pred_crit * pred_se, effect_measure, n=n_prop),
        )
    else:
        result.prediction_interval_withheld = "fewer_than_three_studies"
    return result


def random_effects_dl(studies: list[StudyEffect], effect_measure: str, outcome_name: str) -> PooledEffect:
    """DerSimonian-Laird random-effects meta-analysis."""
    return _random_effects(studies, effect_measure, outcome_name,
                           requested_method="DL", tau_estimator="DL", hksj=False)


def random_effects_reml(studies: list[StudyEffect], effect_measure: str, outcome_name: str) -> PooledEffect:
    """REML random-effects meta-analysis (Viechtbauer 2005)."""
    return _random_effects(studies, effect_measure, outcome_name,
                           requested_method="REML", tau_estimator="REML", hksj=False)


def random_effects_hksj(
    studies: list[StudyEffect],
    effect_measure: str,
    outcome_name: str,
    tau_estimator: str = "DL",
) -> PooledEffect:
    """Random-effects with the Hartung-Knapp-Sidik-Jonkman adjustment; tau^2 from "DL" (default) or "REML"."""
    if tau_estimator not in {"DL", "REML"}:
        raise ValueError("HKSJ tau^2 estimator must be 'DL' or 'REML'")
    return _random_effects(studies, effect_measure, outcome_name,
                           requested_method="HKSJ", tau_estimator=tau_estimator, hksj=True)


def pooling_function(model_preference: str, tau_estimator: str) -> Pooler:
    """The pooling function a protocol's model and tau^2 estimator name.

    One place decides it for the primary result, the leave-one-out, cumulative,
    subgroup and secondary-outcome analyses, so a sensitivity analysis can never
    run on a different model from the result it checks (audit-1210 E2-2).
    """
    if str(model_preference or "").lower() == "fixed":
        return fixed_effect
    return {"REML": random_effects_reml, "HKSJ": random_effects_hksj}.get(
        str(tau_estimator or "").upper(), random_effects_dl)


def leave_one_out(
    studies: list[StudyEffect],
    effect_measure: str,
    outcome_name: str,
    pooler: Pooler = random_effects_reml,
) -> list[LeaveOneOutResult]:
    """Leave-one-out sensitivity analysis, pooled with the primary analysis's ``pooler``."""
    results = []
    for i in range(len(studies)):
        subset = studies[:i] + studies[i + 1:]
        if len(subset) < 2:
            continue
        pooled = pooler(subset, effect_measure, outcome_name)
        results.append(LeaveOneOutResult(
            excluded_study_id=studies[i].study_id,
            excluded_study_label=studies[i].study_label,
            pooled_effect=pooled.pooled_effect,
            ci_lower=pooled.ci_lower,
            ci_upper=pooled.ci_upper,
            i_squared=pooled.i_squared,
        ))
    return results


def subgroup_analysis(
    studies: list[StudyEffect],
    effect_measure: str,
    outcome_name: str,
    pooler: Pooler = random_effects_reml,
) -> list[PooledEffect]:
    """Subgroup analysis: pool within each subgroup, plus the test for subgroup differences.

    Groups are the caller's ``StudyEffect.subgroup`` values, compared exactly:
    the caller passes closed protocol subgroup values (main.py,
    core/subgroup_vocabulary.py), because grouping free-text labels split one
    route into one-study groups (ma-001, 2026-09-28). A study without a value
    is left out rather than lumped into an "Overall" group, which is no value
    of the variable and would be tested against the others. Each subgroup with
    at least two studies is pooled with ``pooler``; with two or more pooled
    subgroups every result carries the Q-between test in
    subgroup_q_between(_p).

    Q-between = sum_g w_g (mu_g - mu_bar)^2 with w_g = 1/SE_g^2 taken from each
    subgroup's own result and mu_bar their weighted mean, on chi^2 with G - 1
    degrees of freedom (Borenstein et al. 2009, eq. 19.6; Cochrane Handbook
    10.11.3). For a fixed-effect pooler this is exactly Q_total - sum Q_within;
    for a random-effects pooler it uses the random-effects weights, so the
    heterogeneity inside the subgroups is not mistaken for a difference between
    them (audit-1210 E2-3).
    """
    groups: dict[str, list[StudyEffect]] = {}
    for s in studies:
        if s.subgroup:
            groups.setdefault(s.subgroup, []).append(s)

    results = []
    for group_name, group_studies in groups.items():
        if len(group_studies) < 2:
            continue
        results.append(pooler(group_studies, effect_measure, f"{outcome_name} — {group_name}"))

    if len(results) >= 2:
        mu = np.array([r.pooled_log for r in results], dtype=float)
        se = np.array([r.se for r in results], dtype=float)
        if np.all(np.isfinite(mu)) and np.all(np.isfinite(se)) and np.all(se > 0):
            w = 1.0 / se ** 2
            mu_bar = np.sum(w * mu) / np.sum(w)
            q_between = float(np.sum(w * (mu - mu_bar) ** 2))
            df_between = len(results) - 1
            p_between = float(stats.chi2.sf(q_between, df_between))
            for pooled in results:
                pooled.subgroup_q_between = q_between
                pooled.subgroup_q_between_p = p_between

    return results


# =============================================================================
# REML estimator for τ²
# =============================================================================

class _TauEstimate(NamedTuple):
    value: float
    estimator: str
    converged: bool


def _reml_score(tau2: float, yi: np.ndarray, vi: np.ndarray) -> float:
    """REML estimating function ``y'P^2 y - tr(P)`` for the intercept-only model.

    Positive while the restricted likelihood is still rising in tau^2, negative
    once it falls; its root is the REML estimate (Viechtbauer 2005, eq. 9).
    """
    w = 1.0 / (vi + tau2)
    sw = np.sum(w)
    mu = np.sum(w * yi) / sw
    return float(np.sum(w ** 2 * (yi - mu) ** 2) - (sw - np.sum(w ** 2) / sw))


def _estimate_reml_tau2(yi: np.ndarray, vi: np.ndarray, max_iter: int = 200, tol: float = 1e-12) -> _TauEstimate:
    """Estimate tau^2 by REML (restricted maximum likelihood).

    Reference: Viechtbauer (2005), Thompson & Sharp (1999).
    The estimate is the root of the REML estimating function, found by Brent's
    method to ``tol`` (the earlier bounded minimiser stopped about 1e-8 short
    of the optimum, and returned 5.7e-9 instead of the exact boundary 0 for
    the homogeneous Hine (1989) trials). When the function is not positive at
    tau^2 = 0 the restricted likelihood only falls from there and the estimate
    is the boundary, 0.
    """
    k = len(yi)
    wi = 1.0 / vi
    pooled_fixed = np.sum(wi * yi) / np.sum(wi)
    q = float(np.sum(wi * (yi - pooled_fixed) ** 2))
    c = np.sum(wi) - np.sum(wi ** 2) / np.sum(wi)
    tau2_dl = max(0.0, (q - (k - 1)) / c) if c > 0 else 0.0

    try:
        if _reml_score(0.0, yi, vi) <= 0.0:
            return _TauEstimate(0.0, "REML", True)
        upper = max(tau2_dl * 10.0, float(np.var(yi, ddof=1)) * 10.0 + float(np.max(vi)), 1.0)
        for _ in range(60):
            if _reml_score(upper, yi, vi) < 0.0:
                break
            upper *= 2.0
        else:
            raise RuntimeError("no upper bracket for the REML estimating function")
        root = optimize.brentq(lambda t: _reml_score(t, yi, vi), 0.0, upper, xtol=tol, rtol=4 * np.finfo(float).eps,
                               maxiter=max_iter)
        if np.isfinite(root):
            return _TauEstimate(max(0.0, float(root)), "REML", True)
    except (RuntimeError, ValueError, FloatingPointError):
        pass

    return _TauEstimate(tau2_dl, "DL", False)



# =============================================================================
# Meta-Regression
# =============================================================================

def meta_regression(
    studies: list[StudyEffect],
    covariate_values: list[float],
    covariate_name: str = "covariate",
    effect_measure: str = "MD",
) -> MetaRegressionResult:
    """Mixed-effects meta-regression on one study-level covariate (method of moments).

    Tests if a study-level covariate explains heterogeneity.
    Reference: Thompson & Sharp (1999), Raudenbush (2009), Borenstein et al. (2009) Ch. 20.

    tau^2 is the DerSimonian-Laird *residual* between-study variance, estimated
    from the weighted-least-squares fit with fixed-effect weights
    (``(Q_E - (k - p)) / (tr(W) - tr((X'WX)^-1 X'W^2 X))``, floored at 0), and the
    coefficients are then refitted with weights ``1/(v + tau^2_residual)``. An
    earlier version weighted the fit with the *unconditional* tau^2, so a
    moderator that explained the heterogeneity still faced weights inflated by
    the heterogeneity it explained; on Raudenbush's (1985) teacher-expectancy
    trials it returned slope -0.1701 (SE 0.0490) where the published mixed-effects
    slope is -0.1572 (SE 0.0358). The R^2 analogue compares the residual with the unconditional DL
    tau^2. The test of the slope is the Wald z test (metafor's default).
    """
    if len(studies) != len(covariate_values):
        raise ValueError("Number of studies must match number of covariate values")
    if len(studies) < 3:
        raise ValueError("Meta-regression requires >= 3 studies")

    yi = np.array([s.yi for s in studies])
    vi = np.array([s.vi for s in studies])
    x = np.array(covariate_values, dtype=float)
    k = len(studies)
    if np.any(vi <= 0) or np.any(~np.isfinite(yi)) or np.any(~np.isfinite(vi)) or np.any(~np.isfinite(x)):
        raise ValueError("Study effects, variances and covariate values must be finite, with positive variances")
    if np.ptp(x) == 0:
        raise ValueError("Singular matrix in meta-regression — covariate may be constant")

    # Unconditional DL tau^2, the reference for the R^2 analogue.
    wi_fixed = 1.0 / vi
    pooled_fixed = np.sum(wi_fixed * yi) / np.sum(wi_fixed)
    q_total = float(np.sum(wi_fixed * (yi - pooled_fixed) ** 2))
    c_total = np.sum(wi_fixed) - np.sum(wi_fixed ** 2) / np.sum(wi_fixed)
    tau2_total = max(0.0, (q_total - (k - 1)) / c_total) if c_total > 0 else 0.0

    X = np.column_stack([np.ones(k), x])

    def wls(weights: np.ndarray):
        xtwx = X.T @ (weights[:, None] * X)
        try:
            inverse = np.linalg.inv(xtwx)
        except np.linalg.LinAlgError:
            raise ValueError("Singular matrix in meta-regression — covariate may be constant") from None
        return inverse, inverse @ (X.T @ (weights * yi))

    # Residual DL tau^2 from the fixed-weight fit.
    inverse0, beta0 = wls(wi_fixed)
    q_resid = float(np.sum(wi_fixed * (yi - X @ beta0) ** 2))
    c_resid = float(np.sum(wi_fixed) - np.trace(inverse0 @ (X.T @ ((wi_fixed ** 2)[:, None] * X))))
    tau2_resid = max(0.0, (q_resid - (k - 2)) / c_resid) if c_resid > 0 else 0.0

    wi_star = 1.0 / (vi + tau2_resid)
    xtwx_inv, beta = wls(wi_star)

    # Omnibus test of the moderator
    b1 = float(beta[1])
    var_b1 = float(xtwx_inv[1, 1])
    q_model = float(b1 ** 2 / var_b1) if var_b1 > 0 else 0.0
    q_model_p = float(stats.chi2.sf(q_model, 1)) if q_model > 0 else 1.0

    r2 = max(0.0, 1 - tau2_resid / tau2_total) if tau2_total > 0 else 0.0

    se_b1 = float(np.sqrt(var_b1))
    z = b1 / se_b1 if se_b1 > 0 else 0
    p_b1 = 2 * stats.norm.sf(abs(z))

    return MetaRegressionResult(
        covariate_name=covariate_name,
        coefficient=b1,
        se=se_b1,
        ci_lower=b1 - Z_975 * se_b1,
        ci_upper=b1 + Z_975 * se_b1,
        p_value=float(p_b1),
        r_squared_analog=float(r2),
        tau_squared_residual=float(tau2_resid),
        q_model=float(q_model),
        q_model_p=float(q_model_p),
        intercept=float(beta[0]),
        intercept_se=float(np.sqrt(xtwx_inv[0, 0])),
        q_residual=q_resid,
    )


# =============================================================================
# Cumulative Meta-Analysis
# =============================================================================

def _year_label_key(study) -> tuple:
    """Sort key (year, label); the year is the trailing 4 digits of 'Author YYYY'."""
    label = study.study_label or ""
    year = getattr(study, "year", None)
    if not isinstance(year, int):
        m = re.search(r"(\d{4})\s*[a-z]?$", label.strip())
        year = int(m.group(1)) if m else None
    # studies without a year go last, ordered by label
    return (year is None, year or 0, label)


def cumulative_meta_analysis(
    studies: list[StudyEffect],
    effect_measure: str,
    outcome_name: str,
    sort_by: str = "year",
    pooler: Pooler = random_effects_reml,
) -> list[CumulativeResult]:
    """Cumulative meta-analysis: add studies one at a time in order, pooled with ``pooler``.

    sort_by: "year" sorts by study label (expects 'Author YYYY' format),
             "effect" sorts by effect size, "precision" sorts by 1/vi.
    """
    if len(studies) < 2:
        return []

    if sort_by == "year":
        sorted_studies = sorted(studies, key=_year_label_key)
    elif sort_by == "effect":
        sorted_studies = sorted(studies, key=lambda s: s.yi)
    elif sort_by == "precision":
        sorted_studies = sorted(studies, key=lambda s: 1.0 / s.vi, reverse=True)
    else:
        sorted_studies = list(studies)

    results = []
    for i in range(1, len(sorted_studies)):
        subset = sorted_studies[:i + 1]
        pooled = pooler(subset, effect_measure, outcome_name)
        results.append(CumulativeResult(
            study_label=sorted_studies[i].study_label,
            n_studies=len(subset),
            pooled_effect=pooled.pooled_effect,
            ci_lower=pooled.ci_lower,
            ci_upper=pooled.ci_upper,
        ))
    return results


# =============================================================================
# Internal helpers
# =============================================================================

def _heterogeneity(yi, vi, wi):
    """Compute heterogeneity statistics."""
    k = len(yi)
    pooled = np.sum(wi * yi) / np.sum(wi)
    q = float(np.sum(wi * (yi - pooled) ** 2))
    q_p = stats.chi2.sf(q, k - 1) if k > 1 else 1.0
    i2 = max(0.0, (q - (k - 1)) / q * 100) if q > 0 else 0.0
    c = np.sum(wi) - np.sum(wi**2) / np.sum(wi)
    tau2 = max(0.0, (q - (k - 1)) / c) if c > 0 else 0.0
    h2 = q / (k - 1) if k > 1 else 1.0
    return q, q_p, i2, tau2, h2


def _is_log_measure(effect_measure: str) -> bool:
    return effect_measure.upper() in {"OR", "RR", "HR", "IRR"}


def _prop_harmonic_n(studies) -> float | None:
    """Harmonic mean of the study sample sizes behind Freeman-Tukey rows.

    The transform's variance is 1/(n+0.5), so each study's n is recoverable from vi.
    Miller's inverse needs this harmonic mean, not the pooled precision.
    """
    ns = []
    for s in studies or []:
        vi = getattr(s, "vi", None)
        if vi is not None and np.isfinite(vi) and vi > 0 and 1.0 / vi - 0.5 > 0:
            ns.append(1.0 / vi - 0.5)
    if not ns:
        return None
    return len(ns) / sum(1.0 / n for n in ns)


def _freeman_tukey_inverse(t: float, n: float) -> float:
    """Miller's (1978) inverse of the Freeman-Tukey double arcsine transform for sample size ``n``.

    p = 0.5 * (1 - sgn(cos t) * sqrt(1 - (sin t + (sin t - 1/sin t) / n)^2)).
    The transform of a sample of size n lives in [asin(1/sqrt(n+1)), pi - asin(1/sqrt(n+1))],
    where the inner term is in [0, 1]; a pooled value or interval limit outside it (a
    mean of studies of different sizes, a prediction limit past the data) is the
    boundary 0 or 1. The formula itself is not defined there: it returned up to 0.5 for
    a pooled zero-event proportion and let the inverse fall as t rose (audit-1210).
    """
    t = min(max(float(t), 0.0), math.pi)
    sin_t = math.sin(t)
    if sin_t <= 1e-10:
        return 0.0 if t < math.pi / 2 else 1.0
    inner = sin_t + (sin_t - 1.0 / sin_t) / n
    if inner <= 0.0:
        return 0.0 if math.cos(t) >= 0 else 1.0
    p = 0.5 * (1.0 - math.copysign(1.0, math.cos(t)) * math.sqrt(max(0.0, 1.0 - min(inner, 1.0) ** 2)))
    return float(max(0.0, min(1.0, p)))


def _to_original(val: float, effect_measure: str, vi: float | None = None, n: float | None = None) -> float:
    """Convert an analysis-scale effect to its reporting scale.

    For PROP, `n` is the harmonic mean of the study sizes (Miller's inverse).
    """
    measure = (effect_measure or "").upper()
    if not np.isfinite(val):
        return float(val)
    if _is_log_measure(measure):
        return float(np.exp(val))
    if measure == "COR":
        return float(np.tanh(val))
    if measure == "PROP":
        if n is None and vi is not None and np.isfinite(vi) and vi > 0:
            n = max(1.0, (1.0 / vi) - 0.5)
        if n is not None and n > 0:
            return _freeman_tukey_inverse(val, n)
        approx = np.sin(val / 2.0) ** 2
        return float(max(0.0, min(1.0, approx)))
    return float(val)


def _build_pooled(
    outcome_name, n_studies, effect_measure, model,
    pooled_log, se, p_value,
    q, q_p, i2, tau2, h2,
    studies,
    tau_estimator: str = "DL",
    ci_method: str = "normal_wald",
    requested_method: str | None = None,
    fallback_reason: str | None = None,
    tau_estimation_converged: bool | None = None,
    crit: float = Z_975,
) -> PooledEffect:
    """Construct a PooledEffect with both log and original scale values.

    ``crit`` is the critical value of the interval (the normal 97.5th percentile,
    or the t quantile of an HKSJ interval); ``se`` is the standard error that
    interval and p value are based on, kept on the result as ``se``.
    """
    ci_lower_log = pooled_log - crit * se
    ci_upper_log = pooled_log + crit * se

    units = sorted({s.unit for s in studies or [] if getattr(s, "unit", "")})
    return PooledEffect(
        outcome_name=outcome_name,
        unit=units[0] if len(units) == 1 else "",
        units_reported=units if len(units) > 1 else [],
        n_studies=n_studies,
        effect_measure=effect_measure,
        pooled_effect=_to_original(pooled_log, effect_measure, n=_prop_harmonic_n(studies)),
        ci_lower=_to_original(ci_lower_log, effect_measure, n=_prop_harmonic_n(studies)),
        ci_upper=_to_original(ci_upper_log, effect_measure, n=_prop_harmonic_n(studies)),
        p_value=p_value,
        pooled_log=pooled_log,
        se=se,
        ci_lower_log=ci_lower_log,
        ci_upper_log=ci_upper_log,
        model=model,
        tau_estimator=tau_estimator,
        ci_method=ci_method,
        requested_method=requested_method,
        fallback_reason=fallback_reason,
        tau_estimation_converged=tau_estimation_converged,
        q_statistic=q,
        q_p_value=q_p,
        i_squared=i2,
        tau_squared=tau2,
        h_squared=h2,
        prediction_interval=None,
        studies=studies,
    )
