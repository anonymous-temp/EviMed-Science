"""Property tests for the meta-analysis engines (audit-1210, round 2).

Two kinds of test live here. The first guards the invariants of the pooled estimators
(fixed effect, DerSimonian-Laird, REML, HKSJ; every effect measure's back-transform;
k = 1 and k = 2). The second pins each audit finding fixed in rounds 1 and 2 with a
generator and an assertion, the original failing case kept as an ``@example``.
"""
from __future__ import annotations

import math

import numpy as np
import pytest
from hypothesis import example, given, settings, strategies as st

from new_meta.engines import effect_size, influence, meta_engine
from new_meta.engines.meta_engine import (
    Z_975,
    cumulative_meta_analysis,
    fixed_effect,
    leave_one_out,
    pooling_function,
    random_effects_dl,
    random_effects_hksj,
    random_effects_reml,
    subgroup_analysis,
)
from new_meta.schemas.meta_result import StudyEffect

SETTINGS = settings(max_examples=200, deadline=None)

POOLERS = {
    "fixed": fixed_effect,
    "dl": random_effects_dl,
    "reml": random_effects_reml,
    "hksj_dl": random_effects_hksj,
    "hksj_reml": lambda s, m, o: random_effects_hksj(s, m, o, tau_estimator="REML"),
}
RANDOM_POOLERS = {name: fn for name, fn in POOLERS.items() if name != "fixed"}

# The analysis scale and the reporting transform of each effect measure.
MEASURES = ["MD", "SMD", "RD", "OR", "RR", "HR", "IRR", "COR"]


def _se(i: int, yi: float, vi: float, label: str | None = None, subgroup: str | None = None) -> StudyEffect:
    return StudyEffect(study_id=f"s{i}", study_label=label or f"Study {i} 20{i % 100:02d}", yi=yi, vi=vi,
                       se=math.sqrt(vi), subgroup=subgroup)


@st.composite
def study_lists(draw, min_k: int = 2, max_k: int = 12, y_range: float = 3.0):
    k = draw(st.integers(min_k, max_k))
    ys = draw(st.lists(st.floats(-y_range, y_range, allow_nan=False, allow_infinity=False), min_size=k, max_size=k))
    vs = draw(st.lists(st.floats(0.001, 2.0, allow_nan=False, allow_infinity=False), min_size=k, max_size=k))
    return [_se(i, y, v) for i, (y, v) in enumerate(zip(ys, vs))]


def _rel(a: float, b: float, tol: float = 1e-6) -> bool:
    return math.isclose(a, b, rel_tol=tol, abs_tol=tol)


# ---------------------------------------------------------------------------
# Pooled-estimator invariants
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("name", list(POOLERS))
@given(studies=study_lists(), measure=st.sampled_from(["MD", "OR"]))
@SETTINGS
def test_pooled_estimate_lies_between_the_study_estimates_and_inside_its_ci(name, studies, measure):
    result = POOLERS[name](studies, measure, "o")
    lo, hi = min(s.yi for s in studies), max(s.yi for s in studies)
    eps = 1e-9 * (1 + abs(lo) + abs(hi))
    assert lo - eps <= result.pooled_log <= hi + eps
    assert result.ci_lower_log <= result.pooled_log <= result.ci_upper_log
    assert result.ci_lower <= result.pooled_effect <= result.ci_upper
    assert math.isclose(sum(s.weight for s in result.studies), 100.0, rel_tol=1e-9)
    assert all(s.weight > 0 for s in result.studies)


@pytest.mark.parametrize("name", list(POOLERS))
@given(studies=study_lists())
@SETTINGS
def test_heterogeneity_statistics_stay_in_range(name, studies):
    result = POOLERS[name](studies, "MD", "o")
    assert result.tau_squared >= 0.0
    assert 0.0 <= result.i_squared < 100.0
    assert result.q_statistic >= 0.0 and result.h_squared >= 0.0
    assert 0.0 <= result.p_value <= 1.0 and 0.0 <= result.q_p_value <= 1.0
    assert result.se is not None and result.se > 0
    if name == "fixed":
        assert result.model == "fixed" and result.tau_estimator == "none"


@pytest.mark.parametrize("name", list(POOLERS))
@given(studies=study_lists(), data=st.data())
@SETTINGS
def test_pooled_result_does_not_depend_on_study_order(name, studies, data):
    shuffled = data.draw(st.permutations(studies))
    a, b = POOLERS[name](studies, "MD", "o"), POOLERS[name](shuffled, "MD", "o")
    for field in ("pooled_log", "ci_lower_log", "ci_upper_log", "tau_squared", "i_squared", "p_value"):
        assert _rel(getattr(a, field), getattr(b, field), 1e-6), field


@pytest.mark.parametrize("name", list(POOLERS))
@given(studies=study_lists(), scale=st.floats(0.1, 10.0), shift=st.floats(-20.0, 20.0))
@SETTINGS
def test_additive_measures_are_scale_equivariant_and_translation_invariant(name, studies, scale, shift):
    """Rescaling every effect by c (variances by c^2) rescales the result by c; moving every effect by a constant
    moves only the pooled estimate. tau^2, I^2 and the standard error never depend on the location, so an
    estimator whose update has a location term (audit-1210 E2-6) fails here."""
    base = POOLERS[name](studies, "MD", "o")
    scaled = POOLERS[name]([_se(i, s.yi * scale, s.vi * scale ** 2) for i, s in enumerate(studies)], "MD", "o")
    assert _rel(scaled.pooled_log, base.pooled_log * scale, 1e-6)
    assert _rel(scaled.se, base.se * scale, 1e-6)
    assert _rel(scaled.tau_squared, base.tau_squared * scale ** 2, 1e-5)
    assert _rel(scaled.i_squared, base.i_squared, 1e-5)
    shifted = POOLERS[name]([_se(i, s.yi + shift, s.vi) for i, s in enumerate(studies)], "MD", "o")
    assert _rel(shifted.pooled_log, base.pooled_log + shift, 1e-6)
    assert _rel(shifted.se, base.se, 1e-6)
    assert _rel(shifted.tau_squared, base.tau_squared, 1e-5)
    assert _rel(shifted.q_statistic, base.q_statistic, 1e-5)


@given(studies=study_lists(min_k=3))
@SETTINGS
def test_prediction_interval_contains_the_estimate_and_is_wider_than_the_ci_for_random_effects(studies):
    for name, fn in RANDOM_POOLERS.items():
        result = fn(studies, "MD", "o")
        low, high = result.prediction_interval
        assert low <= result.pooled_effect <= high
        assert result.prediction_interval_withheld is None
        if result.ci_method == "normal_wald":
            assert low <= result.ci_lower + 1e-9 and high >= result.ci_upper - 1e-9 or result.tau_squared == 0


@pytest.mark.parametrize("name", list(POOLERS))
def test_one_study_is_declined_with_its_reason(name):
    with pytest.raises(ValueError, match=">= 2 studies"):
        POOLERS[name]([_se(0, 0.1, 0.1)], "MD", "o")
    with pytest.raises(ValueError, match=">= 2 studies"):
        POOLERS[name]([], "MD", "o")


@given(y1=st.floats(-3, 3), y2=st.floats(-3, 3), v1=st.floats(0.001, 2), v2=st.floats(0.001, 2))
@example(y1=0.1, y2=1.0, v1=0.01, v2=0.01)  # audit-1210 E1-4: DL proper gives tau^2 = 0.395, not 0
@SETTINGS
def test_E1_4_two_studies_get_their_own_tau2_and_only_the_prediction_interval_is_withheld(y1, y2, v1, v2):
    """DerSimonian-Laird tau^2 = (Q - (k - 1)) / c in closed form for k = 2; every random-effects method pools two studies."""
    studies = [_se(0, y1, v1), _se(1, y2, v2)]
    w1, w2 = 1 / v1, 1 / v2
    q = (y1 - y2) ** 2 * w1 * w2 / (w1 + w2)
    c = w1 + w2 - (w1 ** 2 + w2 ** 2) / (w1 + w2)
    dl = random_effects_dl(studies, "MD", "o")
    assert _rel(dl.tau_squared, max(0.0, (q - 1) / c), 1e-9)
    for fn in RANDOM_POOLERS.values():
        result = fn(studies, "MD", "o")
        assert result.model == "random" and result.fallback_reason is None
        assert result.prediction_interval is None
        assert result.prediction_interval_withheld == "fewer_than_three_studies"
    if y1 == 0.1:
        assert dl.tau_squared == pytest.approx(0.395, abs=1e-9)
        assert dl.se == pytest.approx(0.45, abs=1e-9)


# ---------------------------------------------------------------------------
# Back-transforms: monotone and inside the measure's range
# ---------------------------------------------------------------------------

@given(a=st.floats(-30, 30), b=st.floats(-30, 30), measure=st.sampled_from(["OR", "RR", "HR", "IRR", "COR", "MD", "SMD", "RD"]))
@SETTINGS
def test_back_transform_is_monotone_and_inside_the_range(a, b, measure):
    lo, hi = sorted((a, b))
    f_lo, f_hi = meta_engine._to_original(lo, measure), meta_engine._to_original(hi, measure)
    assert f_lo <= f_hi
    if measure in {"OR", "RR", "HR", "IRR"}:
        assert f_lo >= 0
    if measure == "COR":
        assert -1.0 <= f_lo <= f_hi <= 1.0


@given(a=st.floats(-2.0, 5.0), b=st.floats(-2.0, 5.0), n=st.floats(1, 5000))
@example(a=0.5, b=1.0, n=1.0)  # the formula alone gave 0.5 at t = 0.5 and 0.065 at t = 1.0
@SETTINGS
def test_freeman_tukey_back_transform_is_monotone_and_a_proportion_for_any_t(a, b, n):
    """Also for values outside the transform's range (a pooled mean of mixed sizes, a prediction limit past the data)."""
    lo, hi = sorted((a, b))
    p_lo, p_hi = (meta_engine._to_original(t, "PROP", n=n) for t in (lo, hi))
    assert 0.0 <= p_lo <= p_hi <= 1.0


@given(n1=st.integers(5, 40), n2=st.integers(200, 5000))
@example(n1=20, n2=1000)  # zero events in both: the pooled proportion was back-transformed to 0.13
@SETTINGS
def test_zero_event_studies_of_different_sizes_pool_to_a_proportion_near_zero(n1, n2):
    studies = []
    for i, n in enumerate((n1, n2, n2)):
        yi, vi = effect_size.proportion_freeman_tukey(0, n)
        studies.append(_se(i, yi, vi))
    res = random_effects_dl(studies, "PROP", "prev")
    assert 0.0 <= res.ci_lower <= res.pooled_effect <= res.ci_upper <= 0.2
    assert res.pooled_effect <= 1.0 / n1


# ---------------------------------------------------------------------------
# audit-1210 E2-5: Freeman-Tukey back-transform uses the harmonic mean of the study sizes
# ---------------------------------------------------------------------------

def _miller(t: float, n: float) -> float:
    """Miller (1978) inverse, with the boundary 0 / 1 outside the transform's range."""
    t = min(max(t, 0.0), math.pi)
    s = math.sin(t)
    if s <= 1e-10:
        return 0.0 if t < math.pi / 2 else 1.0
    inner = s + (s - 1 / s) / n
    if inner <= 0:
        return 0.0 if math.cos(t) >= 0 else 1.0
    return 0.5 * (1 - math.copysign(1, math.cos(t)) * math.sqrt(max(0.0, 1 - inner ** 2)))


@st.composite
def proportion_tables(draw):
    k = draw(st.integers(3, 8))
    totals = draw(st.lists(st.integers(20, 400), min_size=k, max_size=k))
    events = [draw(st.integers(1, max(1, t // 3))) for t in totals]
    return list(zip(events, totals))


@given(data=proportion_tables())
@example(data=[(2, 50), (5, 80), (1, 40), (10, 120)])  # audit hand value 0.0595 (old code: 0.0650)
@SETTINGS
def test_E2_5_freeman_tukey_pooled_proportion_is_back_transformed_with_the_harmonic_mean_n(data):
    studies = []
    for i, (e, n) in enumerate(data):
        yi, vi = effect_size.proportion_freeman_tukey(e, n)
        studies.append(_se(i, yi, vi))
    res = random_effects_dl(studies, "PROP", "prev")
    nh = len(data) / sum(1 / n for _, n in data)
    assert res.pooled_effect == pytest.approx(_miller(res.pooled_log, nh), abs=1e-9)
    assert res.ci_lower == pytest.approx(_miller(res.ci_lower_log, nh), abs=1e-9)
    assert res.ci_upper == pytest.approx(_miller(res.ci_upper_log, nh), abs=1e-9)
    assert res.prediction_interval[0] <= res.pooled_effect <= res.prediction_interval[1]
    assert 0.0 <= res.ci_lower <= res.ci_upper <= 1.0


# ---------------------------------------------------------------------------
# audit-1210 E2-1: cumulative analysis adds studies by year, not by author
# ---------------------------------------------------------------------------

@st.composite
def labelled_studies(draw):
    k = draw(st.integers(2, 8))
    names = draw(st.lists(st.text("abcdefghijklmnopqrstuvwxyz", min_size=3, max_size=8), min_size=k, max_size=k, unique=True))
    years = draw(st.lists(st.integers(1950, 2025), min_size=k, max_size=k))
    ys = draw(st.lists(st.floats(-2, 2), min_size=k, max_size=k))
    return [_se(i, y, 0.04, label=f"{n.title()} {yr}") for i, (n, yr, y) in enumerate(zip(names, years, ys))]


@given(studies=labelled_studies(), data=st.data())
@example(studies=[_se(0, 0.1, 0.04, "Zed 1990"), _se(1, 0.2, 0.04, "Moss 2000"), _se(2, 0.3, 0.04, "Adams 2010")], data=None)
@SETTINGS
def test_E2_1_cumulative_steps_follow_publication_year(studies, data):
    if data is not None:
        studies = data.draw(st.permutations(studies))
    steps = cumulative_meta_analysis(studies, "MD", "o")
    order = sorted(studies, key=lambda s: (int(s.study_label.rsplit(" ", 1)[1]), s.study_label))
    assert [r.study_label for r in steps] == [s.study_label for s in order[1:]]
    assert [r.n_studies for r in steps] == list(range(2, len(studies) + 1))


# ---------------------------------------------------------------------------
# audit-1210 E2-2: leave-one-out, cumulative and subgroup analyses use the primary's pooler
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("model,tau", [("fixed", "DL"), ("random", "DL"), ("random", "REML"), ("random", "HKSJ")])
@given(studies=study_lists(min_k=3, max_k=8))
@SETTINGS
def test_E2_2_sensitivity_analyses_run_on_the_primary_pooling_function(model, tau, studies):
    pooler = pooling_function(model, tau)
    loo = leave_one_out(studies, "MD", "o", pooler=pooler)
    for i, row in enumerate(loo):
        expected = pooler(studies[:i] + studies[i + 1:], "MD", "o")
        assert row.pooled_effect == expected.pooled_effect
        assert (row.ci_lower, row.ci_upper) == (expected.ci_lower, expected.ci_upper)
    cumulative = cumulative_meta_analysis(studies, "MD", "o", pooler=pooler)
    ordered = sorted(studies, key=meta_engine._year_label_key)
    for step in cumulative:
        expected = pooler(ordered[:step.n_studies], "MD", "o")
        assert (step.pooled_effect, step.ci_lower, step.ci_upper) == (
            expected.pooled_effect, expected.ci_lower, expected.ci_upper)


@example(studies=[_se(i, y, 0.02) for i, y in enumerate([-0.5, -0.1, 0.2, 0.6, 0.3])], tau="HKSJ")
@given(studies=study_lists(min_k=4, max_k=8), tau=st.sampled_from(["DL", "REML", "HKSJ"]))
@SETTINGS
def test_E2_2_hksj_primary_never_gets_a_narrower_leave_one_out_interval_than_dl_would_give(studies, tau):
    """With HKSJ as the primary, every leave-one-out interval is the HKSJ one (never narrower than DL's)."""
    loo = leave_one_out(studies, "MD", "o", pooler=pooling_function("random", "HKSJ"))
    dl = leave_one_out(studies, "MD", "o", pooler=pooling_function("random", "DL"))
    for h, d in zip(loo, dl):
        assert (h.ci_upper - h.ci_lower) >= (d.ci_upper - d.ci_lower) - 1e-9


def test_pooling_function_resolves_the_protocol_model():
    assert pooling_function("fixed", "HKSJ") is fixed_effect
    assert pooling_function("random", "REML") is random_effects_reml
    assert pooling_function("random", "hksj") is random_effects_hksj
    assert pooling_function("random", "DL") is random_effects_dl
    assert pooling_function("", "") is random_effects_dl


# ---------------------------------------------------------------------------
# audit-1210 E2-3: the random-effects subgroup test uses random-effects weights
# ---------------------------------------------------------------------------

@st.composite
def grouped_studies(draw):
    groups = draw(st.integers(2, 4))
    studies = []
    for g in range(groups):
        k = draw(st.integers(2, 5))
        for j in range(k):
            studies.append(_se(len(studies), draw(st.floats(-2, 2)), draw(st.floats(0.01, 0.5)), subgroup=f"g{g}"))
    return studies


@given(studies=grouped_studies())
@example(studies=[_se(0, -1.0, 0.01, subgroup="a"), _se(1, 1.0, 0.01, subgroup="a"),
                  _se(2, -0.8, 0.01, subgroup="b"), _se(3, 1.2, 0.01, subgroup="b")])
@SETTINGS
def test_E2_3_subgroup_q_between_matches_its_definition_for_every_pooler(studies):
    from scipy import stats
    for model, tau in (("fixed", "DL"), ("random", "DL"), ("random", "REML"), ("random", "HKSJ")):
        results = subgroup_analysis(studies, "MD", "o", pooler=pooling_function(model, tau))
        mu = np.array([r.pooled_log for r in results])
        se = np.array([r.se for r in results])
        w = 1 / se ** 2
        q_b = float(np.sum(w * (mu - np.sum(w * mu) / np.sum(w)) ** 2))
        assert q_b >= 0
        for r in results:
            assert r.subgroup_q_between == pytest.approx(q_b, rel=1e-9, abs=1e-12)
            assert r.subgroup_q_between_p == pytest.approx(stats.chi2.sf(q_b, len(results) - 1), rel=1e-9, abs=1e-12)


@given(studies=grouped_studies())
@SETTINGS
def test_E2_3_fixed_effect_q_between_equals_q_total_minus_q_within(studies):
    results = subgroup_analysis(studies, "MD", "o", pooler=fixed_effect)
    pooled_all = fixed_effect([s for s in studies if sum(1 for t in studies if t.subgroup == s.subgroup) >= 2], "MD", "o")
    q_within = sum(r.q_statistic for r in results)
    assert results[0].subgroup_q_between == pytest.approx(pooled_all.q_statistic - q_within, rel=1e-7, abs=1e-9)


def test_E2_3_heterogeneity_inside_subgroups_is_not_read_as_a_difference_between_them():
    """Two subgroups with the same wide scatter: the fixed-effect Q_b calls a difference, the random-effects one does not."""
    a = [_se(i, y, 0.01, subgroup="a") for i, y in enumerate([-1.0, 0.0, 1.0, 2.0])]
    b = [_se(4 + i, y, 0.01, subgroup="b") for i, y in enumerate([-0.5, 0.5, 1.5, 2.5])]
    fixed = subgroup_analysis(a + b, "MD", "o", pooler=fixed_effect)[0]
    random = subgroup_analysis(a + b, "MD", "o", pooler=random_effects_dl)[0]
    assert fixed.subgroup_q_between_p < 0.05 < random.subgroup_q_between_p


# ---------------------------------------------------------------------------
# audit-1210 E2-7 / E2-6: influence diagnostics are leave-one-out, and unit-free
# ---------------------------------------------------------------------------

@given(studies=study_lists(min_k=3, max_k=9), scale=st.floats(0.1, 10.0), model=st.sampled_from(["random", "fixed"]))
@example(studies=[_se(i, y, 0.04) for i, y in enumerate([0.0, 0.1, -0.1, 3.0])], scale=1.0, model="fixed")
@SETTINGS
def test_E2_7_influence_diagnostics_are_true_leave_one_out_values_and_scale_free(studies, scale, model):
    rows = influence.influence_diagnostics(studies, model=model)
    yi = np.array([s.yi for s in studies])
    vi = np.array([s.vi for s in studies])
    mu, _, _ = influence._random_effects_fit(yi, vi, model)
    for i, row in enumerate(rows):
        keep = np.arange(len(studies)) != i
        mu_i, se_i, tau2_i = influence._random_effects_fit(yi[keep], vi[keep], model)
        assert row["ext_std_residual"] == pytest.approx((yi[i] - mu_i) / math.sqrt(vi[i] + tau2_i + se_i ** 2), rel=1e-9, abs=1e-12)
        assert row["dfbetas"] == pytest.approx((mu - mu_i) / se_i, rel=1e-9, abs=1e-12)
    scaled = influence.influence_diagnostics([_se(i, s.yi * scale, s.vi * scale ** 2) for i, s in enumerate(studies)], model=model)
    for a, b in zip(rows, scaled):
        assert b["ext_std_residual"] == pytest.approx(a["ext_std_residual"], rel=1e-6, abs=1e-9)
        assert b["dfbetas"] == pytest.approx(a["dfbetas"], rel=1e-6, abs=1e-9)


def test_E2_6_the_untested_paule_mandel_estimator_is_gone():
    assert not hasattr(influence, "paule_mandel_tau2")


# ---------------------------------------------------------------------------
# audit-1210 E2-8: p-curve tests
# ---------------------------------------------------------------------------

def test_E2_8_the_33_percent_power_noncentrality_gives_33_percent_power():
    from scipy import stats
    delta = influence._power_noncentrality(0.33)
    crit = stats.norm.isf(0.025)
    assert stats.norm.sf(crit - delta) + stats.norm.cdf(-crit - delta) == pytest.approx(0.33, abs=1e-10)


@given(z=st.lists(st.floats(1.97, 6.0), min_size=3, max_size=12), data=st.data())
@SETTINGS
def test_E2_8_p_curve_is_order_free_and_evidence_grows_with_the_z_values(z, data):
    studies = [_se(i, zi * 0.1, 0.01) for i, zi in enumerate(z)]  # se = 0.1 so the z value is zi
    a = influence.p_curve_analysis(studies)
    b = influence.p_curve_analysis(data.draw(st.permutations(studies)))
    assert a["n_significant"] == len(z)
    assert 0.0 <= a["right_skew_p"] <= 1.0 and 0.0 <= a["flat_p"] <= 1.0
    assert a["right_skew_p"] == pytest.approx(b["right_skew_p"], rel=1e-9, abs=1e-12)
    stronger = influence.p_curve_analysis([_se(i, (zi + 1.0) * 0.1, 0.01) for i, zi in enumerate(z)])
    assert stronger["right_skew_p"] <= a["right_skew_p"] + 1e-12   # more extreme results: more right skew
    assert stronger["flat_p"] >= a["flat_p"] - 1e-12               # ...and less flatness


def test_E2_8_p_curve_reads_a_curve_that_hugs_the_threshold_as_flat_and_a_steep_one_as_evidential():
    flat = influence.p_curve_analysis([_se(i, 0.1 * 2.0, 0.01) for i in range(8)])   # z = 2.0 for all
    steep = influence.p_curve_analysis([_se(i, 0.1 * 4.5, 0.01) for i in range(8)])  # z = 4.5 for all
    assert flat["flat_p"] < 0.05 and flat["right_skew_p"] > 0.05 and flat["conclusion"] == "p_hacking_suspected"
    assert steep["right_skew_p"] < 0.05 and steep["conclusion"] == "evidential_value"


# ---------------------------------------------------------------------------
# audit-1210 E2-9: double-zero studies
# ---------------------------------------------------------------------------

@given(n1=st.integers(1, 500), n2=st.integers(1, 500), all_events=st.booleans())
@example(n1=100, n2=100, all_events=False)
@SETTINGS
def test_E2_9_double_zero_tables_leave_the_ratio_analyses_and_stay_in_the_risk_difference(n1, n2, all_events):
    a, c = (n1, n2) if all_events else (0, 0)
    b, d = n1 - a, n2 - c
    for fn in (effect_size.odds_ratio, effect_size.risk_ratio):
        with pytest.raises(effect_size.DoubleZeroStudy) as raised:
            fn(a, b, c, d)
        assert raised.value.code == "double_zero_study_excluded"
    rd, var = effect_size.risk_difference(a, b, c, d)
    assert rd == pytest.approx(a / n1 - c / n2) and math.isfinite(var) and var > 0
    with pytest.raises(effect_size.DoubleZeroStudy):
        effect_size.compute_effect_size("dichotomous", "OR", events_i=a, total_i=n1, events_c=c, total_c=n2)
    yi, vi = effect_size.compute_effect_size("dichotomous", "RD", events_i=a, total_i=n1, events_c=c, total_c=n2)
    assert yi == pytest.approx(a / n1 - c / n2) and vi > 0


@given(n1=st.integers(2, 300), n2=st.integers(2, 300), a=st.integers(1, 299), c=st.integers(1, 299))
@SETTINGS
def test_E2_9_tables_with_events_in_an_arm_are_not_changed(n1, n2, a, c):
    a, c = min(a, n1 - 1), min(c, n2 - 1)
    if a < 1 or c < 1:
        return
    b, d = n1 - a, n2 - c
    log_or, var = effect_size.odds_ratio(a, b, c, d)
    assert log_or == pytest.approx(math.log(a * d / (b * c)))
    assert var == pytest.approx(1 / a + 1 / b + 1 / c + 1 / d)
    rd, rd_var = effect_size.risk_difference(a, b, c, d)
    assert rd_var == pytest.approx(a / n1 * (1 - a / n1) / n1 + c / n2 * (1 - c / n2) / n2)


@given(n1=st.integers(5, 300), n2=st.integers(5, 300), c=st.integers(1, 5))
@SETTINGS
def test_E2_9_a_single_zero_arm_risk_difference_has_a_positive_variance_from_the_corrected_table(n1, n2, c):
    c = min(c, n2 - 1)
    rd, var = effect_size.risk_difference(0, n1, c, n2 - c)
    p2 = (c + 0.5) / (n2 + 1)
    p1 = 0.5 / (n1 + 1)
    assert rd == pytest.approx(-c / n2)
    assert var == pytest.approx(p1 * (1 - p1) / (n1 + 1) + p2 * (1 - p2) / (n2 + 1))


# ---------------------------------------------------------------------------
# audit-1210 E2-4: network ranking follows the outcome direction; no direction, no ranking
# ---------------------------------------------------------------------------

@st.composite
def networks(draw):
    arms = ["A", "B", "C", "D"][: draw(st.integers(3, 4))]
    contrasts = []
    for i, (t, c) in enumerate(zip(arms[1:], arms[:-1])):  # a chain: connected by construction
        for j in range(draw(st.integers(1, 3))):
            contrasts.append({"study_id": f"s{i}{j}", "treatment": t, "comparator": c,
                              "yi": draw(st.floats(-1.5, 1.5)), "vi": draw(st.floats(0.02, 0.5))})
    contrasts.append({"study_id": "sx", "treatment": arms[-1], "comparator": arms[0],
                      "yi": draw(st.floats(-1.5, 1.5)), "vi": draw(st.floats(0.02, 0.5))})  # closes a loop
    return contrasts, arms


@given(network=networks())
@example(network=([{"study_id": "s1", "treatment": "B", "comparator": "A", "yi": 1.0, "vi": 0.1},
                   {"study_id": "s2", "treatment": "C", "comparator": "B", "yi": 1.0, "vi": 0.1},
                   {"study_id": "s3", "treatment": "C", "comparator": "A", "yi": 2.0, "vi": 0.1}], ["A", "B", "C"]))
@SETTINGS
def test_E2_4_network_ranking_flips_with_the_outcome_direction_and_is_declined_when_unspecified(network):
    from new_meta.engines.nma import NMAEngine
    contrasts, arms = network
    lower = NMAEngine(contrasts, arms, arms[0], outcome_direction="lower").fit_random_effects()
    higher = NMAEngine(contrasts, arms, arms[0], outcome_direction="higher").fit_random_effects()
    none = NMAEngine(contrasts, arms, arms[0], outcome_direction="unspecified").fit_random_effects()
    assert none.sucra_rankings == {} and none.ranking_direction == "unspecified"
    assert lower.model == "random" and lower.league_table == higher.league_table == none.league_table
    for t in arms:
        assert lower.sucra_rankings[t] + higher.sucra_rankings[t] == pytest.approx(1.0, abs=2e-4)
        assert 0.0 <= lower.sucra_rankings[t] <= 1.0


# ---------------------------------------------------------------------------
# audit-1210 W1-2: the study-design filter also finds records that are not indexed yet
# ---------------------------------------------------------------------------

DESIGN_TOKENS = ["parallel_rct", "cluster_rct", "crossover_rct", "cohort", "case_control", "cross_sectional",
                 "observational", "RCT", "randomized", "mixed_design", "both", "diagnostic_cohort", "prognostic_cohort",
                 "prediction_development"]


@given(designs=st.lists(st.sampled_from(DESIGN_TOKENS), min_size=1, max_size=5, unique=True))
@example(designs=["cohort", "case_control"])  # observational-only protocols had MeSH / publication-type terms alone
@SETTINGS
def test_W1_2_design_filters_carry_free_text_terms_and_a_mixed_design_keeps_every_block(designs):
    import re
    from new_meta.agents.query_builder import _STUDY_DESIGN_FILTERS, _design_kind, _study_design_filter
    value = " / ".join(designs)
    kinds = {_design_kind(d) for d in designs}
    result = _study_design_filter(value)
    if "none" in kinds:
        assert result == ""
        return
    if "RCT" in kinds or "both" in kinds:
        assert _STUDY_DESIGN_FILTERS["RCT"] in result
    if "observational" in kinds or "both" in kinds:
        assert _STUDY_DESIGN_FILTERS["observational"] in result
    if result:
        assert re.search(r'"[^"]+"\[tiab\]', result), "free-text terms find the records indexing has not reached"
        assert result.count("(") == result.count(")")


# ---------------------------------------------------------------------------
# audit-1210 W1-6a / D5-6: the relevance cut never ranks by citation count
# ---------------------------------------------------------------------------

@given(counts=st.lists(st.integers(0, 100000), min_size=6, max_size=6), with_query=st.booleans())
@example(counts=[0, 0, 0, 5000, 0, 0], with_query=True)
@SETTINGS
def test_W1_6a_search_ranking_ignores_citation_counts(counts, with_query):
    from new_meta.agents.paper_retriever import _rank_search_results
    titles = ["Randomized trial of drug X in knee surgery", "Drug X in knee surgery: a cohort study",
              "Drug X knee surgery systematic review", "Knee surgery outcomes", "Drug X pharmacology",
              "Placebo controlled trial of drug X for knee surgery bleeding"]
    query = '("drug X"[tiab]) AND ("knee surgery"[tiab])' if with_query else ""
    base = [{"title": t, "pmid": str(i), "year": 2000 + i, "citation_count": 0} for i, t in enumerate(titles)]
    cited = [dict(p, citation_count=c) for p, c in zip(base, counts)]
    assert [p["pmid"] for p in _rank_search_results(base, query)] == [p["pmid"] for p in _rank_search_results(cited, query)]


def test_D5_6_every_record_is_screened_by_default_up_to_the_ceiling():
    from new_meta.agents.paper_retriever import screening_budget
    from new_meta.config import TA_SCREENING_CEILING
    assert screening_budget(1609) == 1609  # the ma-001 run screened 914 of 1,609
    assert screening_budget(TA_SCREENING_CEILING + 500) == TA_SCREENING_CEILING


# ---------------------------------------------------------------------------
# audit-1210 W1-8: the risk-of-bias text budget keeps the body and says what it left out
# ---------------------------------------------------------------------------

@st.composite
def parsed_papers(draw):
    names = draw(st.lists(st.sampled_from(["Abstract", "Introduction", "Methods", "Results", "Discussion",
                                           "References", "Acknowledgements", "Funding", "Registration"]),
                          min_size=1, max_size=9, unique=True))
    sizes = draw(st.lists(st.integers(1, 4000), min_size=len(names), max_size=len(names)))
    return {"sections": {n: "x" * k for n, k in zip(names, sizes)},
            "full_text": "\n\n".join("x" * k for k in sizes)}


@given(parsed=parsed_papers(), budget=st.integers(500, 12000))
@example(parsed={"sections": {"Introduction": "i" * 20000, "Methods": "m" * 5000, "Results": "r" * 5000, "References": "z" * 9000},
                 "full_text": "x" * 39000}, budget=30000)
@SETTINGS
def test_W1_8_rob_text_budget_keeps_body_sections_in_order_and_names_what_was_cut(parsed, budget):
    from new_meta.agents.rob_agent import _NON_BODY_SECTIONS, budgeted_rob_text
    text, omitted = budgeted_rob_text(parsed, budget)
    if len(parsed["full_text"]) <= budget:
        assert text == parsed["full_text"] and omitted == []
        return
    assert omitted, "a paper that did not fit is never reported as read whole"
    assert len(text) <= budget + 4 * len(parsed["sections"])
    kept = [name for name in parsed["sections"] if f"## {name}\n" in text]
    positions = [text.index(f"## {name}\n") for name in kept]
    assert positions == sorted(positions)
    body = {n: t for n, t in parsed["sections"].items() if n.strip().casefold() not in _NON_BODY_SECTIONS}
    if sum(len(f"## {n}\n{t}") + 2 for n, t in body.items()) <= budget:
        assert all(n in kept for n in body), "labelled back matter goes before any methods or results"


# ---------------------------------------------------------------------------
# audit-1210 W1-9 / R-DEAD C1: background evidence matching has no topic-specific branch
# ---------------------------------------------------------------------------

WORDS = ["dexamethasone", "corticosteroids", "tranexamic", "empagliflozin", "metformin", "hydrocortisone", "aspirin",
         "knee", "arthroplasty", "delirium", "stroke", "sepsis", "asthma", "surgery", "COVID-19", "SGLT2"]


@given(intervention=st.sampled_from(WORDS), population=st.sampled_from(WORDS), outcome=st.sampled_from(WORDS),
       other=st.sampled_from(WORDS))
@example(intervention="corticosteroids", population="knee", outcome="delirium", other="COVID-19")  # needed a COVID title before
@SETTINGS
def test_W1_9_background_papers_match_on_the_protocols_own_terms_and_no_vocabulary_is_added_to_the_query(
        intervention, population, outcome, other):
    from hypothesis import assume
    from new_meta.main import _background_paper_matches_protocol, _pubmed_background_query
    from new_meta.schemas.protocol import PICO, ResearchProtocol
    assume(len(intervention) >= 5 or len(outcome) >= 5)  # with no word of 5+ letters there is nothing to match on
    protocol = ResearchProtocol(research_question=f"{intervention} for {outcome}", pico=PICO(
        population=f"Adults with {population}", intervention=intervention, comparator="Placebo", outcome_primary=outcome))
    on_topic = {"title": f"{intervention} and {outcome} in adults with {population}: a systematic review", "abstract": ""}
    assert _background_paper_matches_protocol(protocol, on_topic) is True
    own = {w.lower() for w in (intervention, population, outcome)}
    if other.lower() not in own and other.lower() not in " ".join(own):
        off_topic = {"title": f"{other} guideline for adults", "abstract": f"About {other} only."}
        assert _background_paper_matches_protocol(protocol, off_topic) is False
        assert other.lower() not in _pubmed_background_query(protocol).lower()


@given(st.integers(0, 20000), st.integers(1, 20000))
@example(0, 1)
@example(1609, 2000)
def test_screening_ledger_matches_the_actual_budget(total, requested):
    from new_meta.agents.paper_retriever import screening_budget, screening_cap_rule

    budget = screening_budget(total, requested)
    rule = screening_cap_rule(total, requested, budget)
    expected = min(total, requested, rule["ceiling"], max(rule["floor"], math.ceil(total * rule["fraction"])))
    assert budget == expected
    assert budget == min(screening_budget(total), requested)
