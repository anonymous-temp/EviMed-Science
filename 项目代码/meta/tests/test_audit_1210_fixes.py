"""Regression tests for the audit-1210 meta-engine fixes (W1-1, W1-2, W1-3, E2-1, E2-5)."""
from __future__ import annotations

import math
from types import SimpleNamespace

import pytest

from new_meta.agents.grade_agent import GRADEAgent
from new_meta.agents.query_builder import QueryBuilder, _STUDY_DESIGN_FILTERS, _study_design_filter
from new_meta.core.method_certainty import _risk_of_bias_rating
from new_meta.core.rob_policy import normalize_rob_judgment
from new_meta.engines.effect_size import proportion_freeman_tukey
from new_meta.engines.meta_engine import cumulative_meta_analysis, random_effects_dl
from new_meta.schemas.risk_of_bias import StudyRoB
from new_meta.schemas.meta_result import PooledEffect, StudyEffect
from new_meta.schemas.method_certainty import CertaintyDomainRating


# ---- W1-1 -----------------------------------------------------------------

@pytest.mark.parametrize("text,expected", [
    ("Low risk", "low"), ("Some concerns", "some_concerns"), ("High risk", "high"),
    ("Low", "low"), ("Moderate", "some_concerns"), ("Serious", "high"),
    ("Critical risk of bias", "high"), ("No information", "unknown"),
    ("Unclear", "some_concerns"), ("7/9 stars", "unknown"), ("", "unknown"),
    ("Low to moderate", "some_concerns"),
])
def test_normalize_rob_judgment(text, expected):
    assert normalize_rob_judgment(text) == expected


def test_compiled_path_serious_and_unknown_are_not_no_concern():
    assert _risk_of_bias_rating(["Serious", "Serious"], required=2) is CertaintyDomainRating.VERY_SERIOUS
    assert _risk_of_bias_rating(["Critical", "Low"], required=2) is CertaintyDomainRating.VERY_SERIOUS
    assert _risk_of_bias_rating(["Unclear", "Low"], required=2) is CertaintyDomainRating.SERIOUS
    assert _risk_of_bias_rating(["Low", "No information"], required=2) is CertaintyDomainRating.NOT_ASSESSED
    assert _risk_of_bias_rating(["Low", "Low risk"], required=2) is CertaintyDomainRating.NO_CONCERN


def _grade_rob(judgments):
    agent = object.__new__(GRADEAgent)
    agent._grade_rationale = lambda *a, **k: ""
    robs = [StudyRoB(study_id=f"s{i}", tool_used="t", overall_judgment=j) for i, j in enumerate(judgments)]
    return agent._assess_risk_of_bias(robs, {r.study_id for r in robs}).rating


def test_grade_agent_non_rob2_judgments():
    assert _grade_rob(["Serious"] * 4) == "very serious"
    assert _grade_rob(["Unclear"] * 4) == "serious"
    assert _grade_rob(["No information"] * 4) != "no concern"
    assert _grade_rob(["Low", "Low", "Low", "Low"]) == "no concern"
    assert _grade_rob(["Low risk"] * 3 + ["No information"]) == "no concern"


# ---- W1-3 -----------------------------------------------------------------

def _pooled(tau2):
    return PooledEffect(
        outcome_name="o", n_studies=5, effect_measure="RR", pooled_effect=0.9,
        ci_lower=0.78, ci_upper=1.04, p_value=0.2, pooled_log=-0.1,
        ci_lower_log=-0.25, ci_upper_log=0.04, model="random",
        q_statistic=1.0, q_p_value=0.9, i_squared=0.0, tau_squared=tau2,
        h_squared=1.0, prediction_interval=(0.7, 1.2), studies=[],
    )


def test_prediction_interval_needs_positive_tau2():
    agent = object.__new__(GRADEAgent)
    agent._grade_rationale = lambda *a, **k: ""
    assert agent._assess_inconsistency(_pooled(0.0)).rating == "no concern"
    assert agent._assess_inconsistency(_pooled(0.01)).rating == "serious"


# ---- E2-1 -----------------------------------------------------------------

def _se(label, yi, vi=0.04):
    return StudyEffect(study_id=label, study_label=label, yi=yi, vi=vi, se=math.sqrt(vi))


def test_cumulative_sorted_by_year_not_author():
    studies = [_se("Zed 1990", 0.1), _se("Moss 2000", 0.2), _se("Adams 2010", 0.3)]
    labels = [r.study_label for r in cumulative_meta_analysis(studies, "MD", "o")]
    assert labels == ["Moss 2000", "Adams 2010"]


# ---- E2-5 -----------------------------------------------------------------

def test_freeman_tukey_back_transform_uses_harmonic_n():
    data = [(2, 50), (5, 80), (1, 40), (10, 120)]
    studies = []
    for i, (e, n) in enumerate(data):
        yi, vi = proportion_freeman_tukey(e, n)
        studies.append(StudyEffect(study_id=str(i), study_label=f"S{i} 2020", yi=yi, vi=vi, se=math.sqrt(vi)))
    res = random_effects_dl(studies, "PROP", "prev")

    def miller(t, n):
        s = math.sin(t)
        inner = s + (s - 1 / s) / n
        return 0.5 * (1 - math.copysign(1, math.cos(t)) * math.sqrt(1 - inner ** 2))

    nh = len(data) / sum(1 / n for _, n in data)
    assert res.pooled_effect == pytest.approx(miller(res.pooled_log, nh), abs=1e-9)
    assert res.ci_lower == pytest.approx(miller(res.ci_lower_log, nh), abs=1e-9)
    assert 0.058 < res.pooled_effect < 0.061  # audit's hand value 0.0595 (old code: 0.0650)
    # prediction interval uses the same back-transform
    assert res.prediction_interval[0] <= res.pooled_effect <= res.prediction_interval[1]


# ---- W1-2 -----------------------------------------------------------------

RCT, OBS = _STUDY_DESIGN_FILTERS["RCT"], _STUDY_DESIGN_FILTERS["observational"]


def test_design_filter_pure_designs_unchanged():
    assert _study_design_filter("RCT") == RCT
    assert _study_design_filter("Randomized controlled trials") == RCT
    assert _study_design_filter("observational") == OBS
    assert _study_design_filter("cohort / case_control") == OBS
    assert _study_design_filter("both") == _STUDY_DESIGN_FILTERS["both"]
    assert _study_design_filter("") == ""


def test_design_filter_mixed_design_keeps_rct_and_observational():
    f = _study_design_filter("cohort / case_control / parallel_rct")
    assert RCT in f and OBS in f and " OR " in f
    assert _study_design_filter("parallel_rct") == RCT
    assert _study_design_filter("cluster_rct / crossover_rct") == RCT


@pytest.mark.parametrize("value", [
    "diagnostic_cross_sectional / diagnostic_cohort / two_gate",
    "prognostic_cohort / case_cohort",
    "prediction_development / prediction_validation",
])
def test_design_filter_none_for_diagnostic_prognostic_prediction(value):
    assert _study_design_filter(value) == ""
    builder = object.__new__(QueryBuilder)
    proto = SimpleNamespace(study_design=value, date_range="", language="No language restriction")
    assert builder._apply_filters('"x"[tiab]', proto) == '"x"[tiab]'
