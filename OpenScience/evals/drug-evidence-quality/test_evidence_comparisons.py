"""Properties of derived_calc.py ni-verdict, interaction and ci-p (W2-3).

Repair row 1216 #9 was a model-typed non-inferiority verdict: an interval that crossed the margin and
still included no difference was written up as "not transferable". The verdict is a pure function of
(interval, margin, direction), as the CONSORT non-inferiority figure draws it (Piaggio et al., JAMA
2012;308:2594, cases A-F), so it is computed here and each case is a table row. The subgroup
interaction (Altman & Bland, BMJ 2003;326:219) and the CI <-> P conversions (Altman & Bland, BMJ
2011;343:d2304 and d2090) are closed formulas; the tests recompute them independently.

Run:  python -m pytest -q -p no:cacheprovider OpenScience/evals/drug-evidence-quality/test_evidence_comparisons.py
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path
from statistics import NormalDist

import pytest
from hypothesis import assume, given, settings, strategies as st

SCRIPTS = Path(__file__).resolve().parents[2] / "capability-skills" / "evidence-numbers" / "scripts"
sys.path.insert(0, str(SCRIPTS))

import derived_calc as dc  # noqa: E402

Z = NormalDist().inv_cdf(0.975)
ORDER = {"inferior": 0, "inconclusive": 1, "noninferior": 2, "superior": 3}


# ---- ni-verdict: the six CONSORT-NI cases ------------------------------------------------------

# Difference scale, higher is better, margin -10 (the figure's -Delta). One row per case of the figure.
CASES = [
    ("A", 2.0, 8.0, "superior"),
    ("B", -6.0, 4.0, "noninferior"),
    ("C", -8.0, -1.0, "noninferior"),
    ("D", -13.0, 3.0, "inconclusive"),
    ("E", -14.0, -2.0, "inconclusive"),
    ("F", -20.0, -12.0, "inferior"),
]


@pytest.mark.parametrize("case,low,high,verdict", CASES)
def test_each_consort_ni_case_is_classified(case, low, high, verdict):
    out = dc.ni_verdict(low, high, -10.0, "difference", "higher-better")
    assert (out["case"], out["value"]) == (case, verdict)
    assert out["noninferiorityShown"] is (verdict in ("superior", "noninferior"))
    assert out["inferiorityShown"] is (verdict == "inferior")


@pytest.mark.parametrize("case,low,high,verdict", CASES)
def test_the_same_cases_on_a_lower_is_better_ratio(case, low, high, verdict):
    # Mirror each row onto a hazard ratio where lower is better and the margin is 1.3.
    scale = math.log(1.3) / 10
    out = dc.ni_verdict(math.exp(-high * scale), math.exp(-low * scale), 1.3, "ratio", "lower-better")
    assert (out["case"], out["value"]) == (case, verdict)


def test_1216_row_9_an_interval_across_the_margin_that_includes_no_difference_is_inconclusive():
    # Counterexample from the review: risk difference -4.1% (-9.6% to 1.4%), margin -5%. Not inferior, not shown.
    out = dc.ni_verdict(-9.6, 1.4, -5.0, "difference", "higher-better", estimate=-4.1)
    assert out["value"] == "inconclusive" and out["case"] == "D"
    assert out["inferiorityShown"] is False and out["noninferiorityShown"] is False


def test_an_interval_end_on_the_margin_has_not_excluded_it():
    assert dc.ni_verdict(-10.0, 2.0, -10.0, "difference", "higher-better")["value"] == "inconclusive"
    assert dc.ni_verdict(0.0, 2.0, -10.0, "difference", "higher-better")["case"] == "B"  # 0 not excluded: not superior
    assert dc.ni_verdict(-20.0, -10.0, -10.0, "difference", "higher-better")["value"] == "inconclusive"


@pytest.mark.parametrize("margin,scale,direction", [
    (10.0, "difference", "higher-better"), (-10.0, "difference", "lower-better"),
    (0.8, "ratio", "lower-better"), (1.25, "ratio", "higher-better"), (0.0, "difference", "higher-better"),
])
def test_a_margin_on_the_better_side_is_declined_not_guessed(margin, scale, direction):
    out = dc.ni_verdict(0.9, 1.1, margin, scale, direction)
    assert out["declined"] is True and "worse side" in out["reason"]


def test_nonsense_inputs_are_declined():
    assert dc.ni_verdict(2.0, 1.0, -1.0, "difference", "higher-better")["declined"]
    assert dc.ni_verdict(-1.0, 1.0, 1.3, "ratio", "lower-better")["declined"]
    assert dc.ni_verdict(1.0, 2.0, -1.0, "difference", "higher-better", estimate=3.0)["declined"]
    assert dc.ni_verdict(1.0, 2.0, -1.0, "odds", "higher-better")["declined"]
    assert dc.ni_verdict(float("nan"), 2.0, -1.0, "difference", "higher-better")["declined"]


finite = st.floats(min_value=-50, max_value=50, allow_nan=False)


@settings(max_examples=300, deadline=None)
@given(finite, finite, st.floats(min_value=0.01, max_value=40))
def test_mirroring_the_direction_mirrors_nothing_in_the_verdict(a, b, delta):
    low, high = sorted((a, b))
    up = dc.ni_verdict(low, high, -delta, "difference", "higher-better")
    down = dc.ni_verdict(-high, -low, delta, "difference", "lower-better")
    assert (up["case"], up["value"]) == (down["case"], down["value"])


@settings(max_examples=300, deadline=None)
@given(finite, finite, st.floats(min_value=0.01, max_value=40), st.floats(min_value=0.0, max_value=30))
def test_moving_the_interval_towards_benefit_never_worsens_the_verdict(a, b, delta, shift):
    low, high = sorted((a, b))
    before = dc.ni_verdict(low, high, -delta, "difference", "higher-better")["value"]
    after = dc.ni_verdict(low + shift, high + shift, -delta, "difference", "higher-better")["value"]
    assert ORDER[after] >= ORDER[before]


@settings(max_examples=300, deadline=None)
@given(finite, finite, st.floats(min_value=0.01, max_value=40))
def test_noninferiority_is_shown_exactly_when_the_lower_end_clears_the_margin(a, b, delta):
    low, high = sorted((a, b))
    out = dc.ni_verdict(low, high, -delta, "difference", "higher-better")
    assert out["noninferiorityShown"] is (low > -delta)
    assert out["inferiorityShown"] is (high < -delta)


# ---- interaction ------------------------------------------------------------------------------

def test_interaction_of_two_ratios_by_hand():
    # Independent recomputation of the Altman-Bland steps on the log scale.
    out = dc.interaction(0.7, 0.5, 0.98, 1.1, 0.8, 1.5, "ratio")
    se1 = (math.log(0.98) - math.log(0.5)) / (2 * Z)
    se2 = (math.log(1.5) - math.log(0.8)) / (2 * Z)
    d = math.log(0.7) - math.log(1.1)
    se = math.sqrt(se1 ** 2 + se2 ** 2)
    assert out["value"] == pytest.approx(math.exp(d), rel=1e-12)
    assert out["interval"]["low"] == pytest.approx(math.exp(d - Z * se), rel=1e-12)
    assert out["interval"]["high"] == pytest.approx(math.exp(d + Z * se), rel=1e-12)
    assert out["p"] == pytest.approx(2 * (1 - NormalDist().cdf(abs(d / se))), rel=1e-9)
    assert out["measure"] == "ratio of ratios"


def test_interaction_of_two_differences_by_hand():
    out = dc.interaction(5.0, 1.0, 9.0, 1.0, -2.0, 4.0, "difference")
    se = math.hypot(8 / (2 * Z), 6 / (2 * Z))
    assert out["value"] == pytest.approx(4.0)
    assert out["seDifference"] == pytest.approx(se)
    assert out["p"] == pytest.approx(2 * (1 - NormalDist().cdf(4 / se)), rel=1e-9)


def test_equal_estimates_have_no_interaction():
    out = dc.interaction(0.8, 0.6, 1.07, 0.8, 0.5, 1.28, "ratio")
    assert out["value"] == pytest.approx(1.0) and out["p"] == pytest.approx(1.0)


@settings(max_examples=200, deadline=None)
@given(st.floats(0.1, 10), st.floats(0.01, 1), st.floats(0.1, 10), st.floats(0.01, 1))
def test_swapping_the_groups_inverts_the_ratio_and_keeps_p(e1, s1, e2, s2):
    one = (e1, e1 * math.exp(-Z * s1), e1 * math.exp(Z * s1))
    two = (e2, e2 * math.exp(-Z * s2), e2 * math.exp(Z * s2))
    ab = dc.interaction(*one, *two, "ratio")
    ba = dc.interaction(*two, *one, "ratio")
    assert ab["value"] * ba["value"] == pytest.approx(1.0, rel=1e-9)
    assert ab["p"] == pytest.approx(ba["p"], rel=1e-9, abs=1e-15)


def test_interaction_declines_a_degenerate_interval():
    assert dc.interaction(1.0, 1.0, 1.0, 1.0, 0.5, 2.0, "ratio")["declined"]
    assert dc.interaction(1.0, 0.5, 2.0, 3.0, 0.5, 2.0, "ratio")["declined"]


# ---- ci-p -------------------------------------------------------------------------------------

def test_p_from_a_ratio_interval():
    # RR 0.81 (0.70 to 0.94): z = log(0.81) / SE with SE from the interval width on the log scale.
    out = dc.ci_p(0.81, "ratio", ci_low=0.70, ci_high=0.94)
    se = (math.log(0.94) - math.log(0.70)) / (2 * Z)
    z = math.log(0.81) / se
    assert out["value"] == pytest.approx(2 * (1 - NormalDist().cdf(abs(z))), rel=1e-9)
    assert round(out["value"], 3) == 0.005
    assert out["altmanBlandApproximation"] == pytest.approx(math.exp(-0.717 * abs(z) - 0.416 * z * z))
    assert out["excludesNoDifference"] is True


def test_an_interval_that_includes_no_difference_has_p_above_005():
    out = dc.ci_p(1.2, "difference", ci_low=-0.5, ci_high=2.9)
    assert out["value"] > 0.05 and out["excludesNoDifference"] is False


@settings(max_examples=200, deadline=None)
@given(st.floats(-5, 5), st.floats(0.01, 3))
def test_ci_from_p_inverts_p_from_ci(estimate, se):
    assume(abs(estimate) / se > 0.05 and abs(estimate) / se < 7)
    low, high = estimate - Z * se, estimate + Z * se
    p = dc.ci_p(estimate, "difference", ci_low=low, ci_high=high)["value"]
    back = dc.ci_p(estimate, "difference", p=p)
    assert back["interval"]["low"] == pytest.approx(low, rel=1e-6, abs=1e-9)
    assert back["interval"]["high"] == pytest.approx(high, rel=1e-6, abs=1e-9)


def test_ci_p_declines_what_it_cannot_compute():
    assert dc.ci_p(0.0, "difference", p=0.03)["declined"]  # z = 0 has no SE
    assert dc.ci_p(1.0, "difference", p=1.0)["declined"]
    assert dc.ci_p(1.0, "difference")["declined"]
    assert dc.ci_p(1.0, "difference", ci_low=0.5, ci_high=1.5, p=0.2)["declined"]
    assert dc.ci_p(3.0, "difference", ci_low=0.5, ci_high=1.5)["declined"]


def test_an_asymmetric_interval_is_flagged():
    out = dc.ci_p(1.0, "difference", ci_low=0.9, ci_high=3.0)
    assert "note" in out


def test_cli_runs_the_new_operations():
    for argv in (["ni-verdict", "--ci-low", "-9.6", "--ci-high", "1.4", "--margin", "-5", "--scale", "difference",
                  "--direction", "higher-better"],
                 ["interaction", "--estimate-1", "0.7", "--ci-low-1", "0.5", "--ci-high-1", "0.98", "--estimate-2", "1.1",
                  "--ci-low-2", "0.8", "--ci-high-2", "1.5", "--scale", "ratio"],
                 ["ci-p", "--estimate", "0.81", "--ci-low", "0.7", "--ci-high", "0.94", "--scale", "ratio"]):
        done = subprocess.run([sys.executable, str(SCRIPTS / "derived_calc.py"), *argv], capture_output=True, text=True, check=True)
        out = json.loads(done.stdout)
        assert out["operation"] == argv[0] and "formula" in out
