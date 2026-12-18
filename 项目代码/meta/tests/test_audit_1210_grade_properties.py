"""Property tests for the GRADE rules fixed in audit-1210 (W1-1, W1-3, D5-10, D5-13)."""
from __future__ import annotations

import math

import pytest
from hypothesis import example, given, settings, strategies as st

from new_meta.agents.grade_agent import GRADEAgent
from new_meta.core.method_certainty import (
    _comparative_inconsistency_domain,
    _publication_bias_domain,
    _risk_of_bias_rating,
)
from new_meta.core.rob_policy import normalize_rob_judgment
from new_meta.engines.meta_engine import Z_975
from new_meta.schemas.meta_result import PooledEffect
from new_meta.schemas.method_certainty import CertaintyDomainRating
from new_meta.schemas.method_policy import ReviewFamily
from new_meta.schemas.risk_of_bias import StudyRoB
from new_meta.schemas.synthesis_result import SynthesisEstimate, SynthesisResultEnvelope

SETTINGS = settings(max_examples=200, deadline=None)

# Overall judgments in the vocabulary of each instrument (RoB 2, ROBINS-I, QUADAS-2/PROBAST, NOS-style).
ROB_WORDS = {
    "low": ["Low", "Low risk", "low risk of bias", "LOW"],
    "some_concerns": ["Some concerns", "Moderate", "Unclear", "Low to moderate", "moderate risk"],
    "high": ["High", "High risk", "Serious", "Critical", "Critical risk of bias", "serious risk of bias"],
    "unknown": ["No information", "Not assessed", "7/9 stars", "", "n/a"],
}
ALL_WORDS = [w for words in ROB_WORDS.values() for w in words]
# The agent path rates a result whose text says "not assessed" on a branch of its own (a deliberate default
# for results nobody assessed); the share-based rule below is what these properties are about.
AGENT_WORDS = [w for w in ALL_WORDS if "not assessed" not in w.lower()]
SEVERITY = {"low": 0, "some_concerns": 1, "high": 2}


# ---- W1-1: risk-of-bias vocabulary -------------------------------------------------------------

@given(word=st.sampled_from(ALL_WORDS), pad=st.text(" \t", max_size=3), upper=st.booleans())
@example(word="Serious", pad="", upper=False)  # round 1: "Serious" was read as no concern
@SETTINGS
def test_W1_1_normalization_is_case_and_space_insensitive_and_maps_into_the_closed_scale(word, pad, upper):
    text = pad + (word.upper() if upper else word) + pad
    level = normalize_rob_judgment(text)
    assert level in {"low", "some_concerns", "high", "unknown"}
    assert level == normalize_rob_judgment(word)
    assert normalize_rob_judgment(level.replace("_", " ")) in {level, "unknown", "some_concerns", "low", "high"}


def _grade_rob(judgments):
    agent = object.__new__(GRADEAgent)
    agent._grade_rationale = lambda *a, **k: ""
    robs = [StudyRoB(study_id=f"s{i}", tool_used="t", overall_judgment=j) for i, j in enumerate(judgments)]
    return agent._assess_risk_of_bias(robs, {r.study_id for r in robs}).rating


ORDER = {"no concern": 0, "serious": 1, "very serious": 2}


@given(judgments=st.lists(st.sampled_from(AGENT_WORDS), min_size=3, max_size=12), index=st.integers(0, 11),
       worse=st.sampled_from(ROB_WORDS["high"]))
@example(judgments=["Serious"] * 4, index=0, worse="High")
@example(judgments=["Some concerns", "Some concerns", "Low", "Some concerns"], index=0, worse="High")  # lifted serious to no concern
@example(judgments=["No information", "No information", "Low", "No information"], index=0, worse="High")
@SETTINGS
def test_W1_1_replacing_a_judgment_by_a_worse_one_never_improves_the_grade_rob_rating(judgments, index, worse):
    index %= len(judgments)
    if normalize_rob_judgment(judgments[index]) == "high":
        return
    before = _grade_rob(judgments)
    after = _grade_rob(judgments[:index] + [worse] + judgments[index + 1:])
    assert ORDER[after] >= ORDER[before]


@given(judgments=st.lists(st.sampled_from(ALL_WORDS), min_size=2, max_size=10))
@SETTINGS
def test_W1_1_the_compiled_and_the_agent_path_never_call_unrated_or_bad_judgments_no_concern(judgments):
    levels = [normalize_rob_judgment(j) for j in judgments]
    compiled = _risk_of_bias_rating(judgments, required=len(judgments))
    agent = _grade_rob([j for j in judgments if "not assessed" not in j.lower()] or ["Low"])
    levels_agent = [normalize_rob_judgment(j) for j in judgments if "not assessed" not in j.lower()] or ["low"]
    if "high" in levels:
        assert compiled is CertaintyDomainRating.VERY_SERIOUS
    if any(level != "low" for level in levels):
        assert compiled is not CertaintyDomainRating.NO_CONCERN
    if levels_agent.count("high") * 2 > len(levels_agent):
        assert agent == "very serious"
    if sum(level != "low" for level in levels_agent) * 2 > len(levels_agent):
        assert agent != "no concern"


# ---- W1-3: a prediction interval downgrades only with between-study variance ------------------

def _pooled(tau2, i2, q_p, k, interval, measure="RR"):
    return PooledEffect(
        outcome_name="o", n_studies=k, effect_measure=measure, pooled_effect=0.9,
        ci_lower=0.78, ci_upper=1.04, p_value=0.2, pooled_log=-0.1, ci_lower_log=-0.25, ci_upper_log=0.04,
        model="random", q_statistic=1.0, q_p_value=q_p, i_squared=i2, tau_squared=tau2, h_squared=1.0,
        prediction_interval=interval, studies=[],
    )


def _inconsistency(pooled):
    agent = object.__new__(GRADEAgent)
    agent._grade_rationale = lambda *a, **k: ""
    return agent._assess_inconsistency(pooled).rating


@given(i2=st.floats(0, 100), q_p=st.floats(0, 1), k=st.integers(2, 20),
       low=st.floats(0.2, 1.0), high=st.floats(1.0, 3.0), tau2=st.floats(0, 2))
@example(i2=0.0, q_p=0.9, k=5, low=0.7, high=1.2, tau2=0.0)
@SETTINGS
def test_W1_3_prediction_interval_crossing_the_null_downgrades_only_with_positive_tau2_and_three_studies(
        i2, q_p, k, low, high, tau2):
    with_pi = _inconsistency(_pooled(tau2, i2, q_p, k, (low, high)))
    without = _inconsistency(_pooled(tau2, i2, q_p, k, None))
    if tau2 == 0 or k < 3:
        assert with_pi == without
    elif ORDER[with_pi] != ORDER[without]:
        # the only effect of the interval is one level, on an otherwise untroubled body of evidence
        assert without == "no concern" and with_pi == "serious"
    if i2 > 50:
        assert with_pi != "no concern"


# ---- D5-13 / D5-10: compiled-path inconsistency and publication-bias domains --------------------

def _envelope(effects, *, i_squared, n=None, egger_p=None):
    k = len(effects) if n is None else n
    return SynthesisResultEnvelope(
        family=ReviewFamily.INTERVENTION_RCT, policy_version="1", method_plan_fingerprint="f", route="pairwise_aggregate",
        estimator="REML", n_studies=k, input_result_ids=[f"r{i}" for i in range(k)],
        primary_estimates=[SynthesisEstimate(estimate_id="e", label="o", measure="MD", scale="difference", estimate=0.0)],
        heterogeneity={"i_squared": i_squared},
        engine_payload={
            "primary_outcome": {"studies": [{"yi": y, "vi": v} for y, v in effects]},
            "publication_bias": {"egger_p_value": egger_p},
        },
    )


RATING_ORDER = {CertaintyDomainRating.NO_CONCERN: 0, CertaintyDomainRating.SERIOUS: 1, CertaintyDomainRating.VERY_SERIOUS: 2}


@st.composite
def effects_lists(draw):
    k = draw(st.integers(3, 12))
    ys = draw(st.lists(st.floats(-2, 2), min_size=k, max_size=k))
    vs = draw(st.lists(st.floats(0.0005, 0.5), min_size=k, max_size=k))
    return list(zip(ys, vs))


@given(effects=effects_lists(), i_squared=st.floats(0, 99))
@example(effects=[(-0.30, 0.0004), (-0.35, 0.0004), (-0.28, 0.0004), (-0.42, 0.0004)], i_squared=80.0)  # D5-13
@SETTINGS
def test_D5_13_inconsistency_never_exceeds_the_i_squared_band_and_agreeing_studies_cost_at_most_one_level(
        effects, i_squared):
    domain = _comparative_inconsistency_domain(_envelope(effects, i_squared=i_squared))
    band = (CertaintyDomainRating.NO_CONCERN if i_squared <= 40 else CertaintyDomainRating.SERIOUS
            if i_squared <= 75 else CertaintyDomainRating.VERY_SERIOUS)
    assert RATING_ORDER[domain.rating] <= RATING_ORDER[band]
    if all(y > 0 for y, _ in effects) or all(y < 0 for y, _ in effects):
        assert RATING_ORDER[domain.rating] <= 1
        lo = max(y - Z_975 * math.sqrt(v) for y, v in effects)
        hi = min(y + Z_975 * math.sqrt(v) for y, v in effects)
        if lo <= hi:
            assert domain.rating is CertaintyDomainRating.NO_CONCERN


@given(effects=effects_lists(), i_squared=st.floats(0, 99))
@SETTINGS
def test_D5_13_inconsistency_is_independent_of_study_order(effects, i_squared):
    a = _comparative_inconsistency_domain(_envelope(effects, i_squared=i_squared)).rating
    b = _comparative_inconsistency_domain(_envelope(list(reversed(effects)), i_squared=i_squared)).rating
    assert a is b


@given(k=st.integers(2, 30), p=st.floats(0, 1))
@example(k=11, p=0.022)  # D5-10: k = 11, Egger p = 0.022 was computable and ignored
@SETTINGS
def test_D5_10_publication_bias_uses_the_egger_test_from_ten_studies_and_is_not_assessed_below(k, p):
    envelope = _envelope([(0.0, 0.1)] * k, i_squared=0.0, egger_p=p)
    domain = _publication_bias_domain("context needed", envelope)
    if k < 10:
        assert domain.rating is CertaintyDomainRating.NOT_ASSESSED and domain.requires_human_judgment
    elif p < 0.10:
        assert domain.rating is CertaintyDomainRating.SERIOUS and not domain.requires_human_judgment
    else:
        assert domain.rating is CertaintyDomainRating.NO_CONCERN


def test_D5_10_without_a_test_result_the_domain_stays_not_assessed():
    domain = _publication_bias_domain("context needed", _envelope([(0.0, 0.1)] * 12, i_squared=0.0, egger_p=None))
    assert domain.rating is CertaintyDomainRating.NOT_ASSESSED


# ---- W1-5: publication-bias tests run per outcome, from ten studies, and never downgrade below ten -----------

def _outcome_pooled(name, k):
    from new_meta.schemas.meta_result import StudyEffect
    return PooledEffect(
        outcome_name=name, n_studies=k, effect_measure="MD", pooled_effect=0.1, ci_lower=-0.1, ci_upper=0.3, p_value=0.4,
        pooled_log=0.1, ci_lower_log=-0.1, ci_upper_log=0.3, model="random", q_statistic=1.0, q_p_value=0.9, i_squared=0.0,
        tau_squared=0.0, h_squared=1.0,
        studies=[StudyEffect(study_id=f"{name}-{i}", study_label=f"{name} {i}", yi=0.1, vi=0.04 + i * 0.001, se=0.2) for i in range(k)],
    )


@given(k_primary=st.integers(1, 25), k_secondary=st.integers(1, 25))
@example(k_primary=12, k_secondary=3)  # the primary's tests were reused for a three-study secondary outcome
@SETTINGS
def test_W1_5_publication_bias_tests_run_per_outcome_from_ten_studies_and_never_downgrade_below_ten(k_primary, k_secondary):
    from new_meta.agents import grade_agent as module
    from new_meta.schemas.grade import GRADEDomain
    from new_meta.schemas.meta_result import PublicationBiasResult
    seen = []

    def fake_tests(studies, measure):
        seen.append({s.study_id.rsplit("-", 1)[0] for s in studies})
        return PublicationBiasResult(egger_p_value=0.01, begg_p_value=0.01)  # a loud signal wherever tests ran

    agent = object.__new__(GRADEAgent)
    agent._grade_rationale = lambda *a, **k: ""
    fine = lambda name: (lambda *a, **k: GRADEDomain(domain=name, rating="no concern", rationale="fine"))
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(module, "run_all_tests", fake_tests)
        for name in ("_assess_risk_of_bias", "_assess_inconsistency", "_assess_indirectness", "_assess_imprecision"):
            patch.setattr(agent, name, fine(name))
        patch.setattr(agent, "_initial_certainty", lambda *a, **k: 4)
        for name, k in (("primary", k_primary), ("secondary", k_secondary)):
            outcome = agent._assess_outcome(_outcome_pooled(name, k), [], [], None)
            domain = next(d for d in outcome.domains if d.domain == "publication_bias")
            if k < 10:
                assert domain.rating == "not assessed" and domain.details["reason"] == "fewer_than_ten_studies_not_assessable"
            else:
                assert domain.rating == "serious"
    assert seen == [{name} for name, k in (("primary", k_primary), ("secondary", k_secondary)) if k >= 10]
