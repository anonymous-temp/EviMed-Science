"""One GRADE imprecision rule for the pairwise profile and the compiled-method certainty (W2-1).

Counterexamples are the behaviours the audit found: a variance-proxy participant count (4 / vi, clamped to
[20, 10000]) and fixed optimal information sizes (600 for any ratio, 800 for SMD, 400 for proportions), and a k < 10
publication-bias domain stored as "no concern". The positive control is the OIS against R's power.prop.test.
"""
from __future__ import annotations

import math
from types import SimpleNamespace

import pytest
from hypothesis import given, settings, strategies as st

from new_meta.agents.grade_agent import GRADEAgent
from new_meta.core import method_certainty
from new_meta.core.imprecision import imprecision_assessment, optimal_information_size
from new_meta.core.manuscript_facts import _grade_facts
from new_meta.schemas.grade import GRADEDomain, GRADEOutcome, GRADEProfile
from new_meta.schemas.meta_result import PooledEffect, StudyEffect
from new_meta.schemas.method_certainty import CertaintyDomainRating
from new_meta.schemas.study import ExtractedStudy, OutcomeData, StudyCharacteristics


def _agent() -> GRADEAgent:
    # The deterministic domains never call the LLM client GRADEAgent builds, so it is not built here.
    return GRADEAgent.__new__(GRADEAgent)


def _pooled(ci=(0.6, 0.9), measure="RR", k=3):
    return PooledEffect(outcome_name="mortality", n_studies=k, effect_measure=measure, pooled_effect=0.75,
                        ci_lower=ci[0], ci_upper=ci[1], p_value=0.01,
                        studies=[StudyEffect(study_id=f"S{i}", study_label=f"S{i}", yi=-0.3, vi=0.0004, se=0.02) for i in range(k)])


def _extracted(events_control=200, total_control=1000, total_intervention=1000, k=3):
    return [ExtractedStudy(characteristics=StudyCharacteristics(study_id=f"S{i}", study_design="randomized trial"),
                           outcomes=[OutcomeData(outcome_name="mortality", events_intervention=150, total_intervention=total_intervention,
                                                 events_control=events_control, total_control=total_control)])
            for i in range(k)]


@pytest.mark.parametrize("cer,r_per_group", [(0.2, 905.365777967), (0.1, 2004.20942976), (0.05, 4201.89596834)])
def test_the_ois_is_r_power_prop_test_for_a_25_percent_risk_reduction(cer, r_per_group):
    # power.prop.test(p1 = cer, p2 = 0.75 * cer, power = 0.8)$n, rounded up per group, two groups.
    assert optimal_information_size(cer) == 2 * math.ceil(r_per_group)


def test_participants_unknown_is_not_assessed_never_a_variance_proxy():
    # Counterexample: tiny variances used to become N = 4 / 0.0004 = 10000 per study and "no concern".
    domain = _agent()._assess_imprecision(_pooled(), studies=[])
    assert domain.rating == "not assessed" and domain.details["reason"] == "participants_unknown"
    assert domain.details["total_n"] is None and "variance" not in domain.details.get("total_source", "")
    assert "10000" not in domain.rationale and "OIS=" not in domain.rationale


def test_extracted_counts_and_control_rate_decide_the_ois():
    # Positive control: 3 x 2000 participants, control event rate 0.2 -> OIS 1812 met, CI excludes 1 -> no concern.
    domain = _agent()._assess_imprecision(_pooled(), studies=_extracted())
    assert domain.details["total_n"] == 6000 and domain.details["control_event_rate"] == pytest.approx(0.2)
    assert domain.details["ois"] == 1812 and domain.rating == "no concern"
    small = _agent()._assess_imprecision(_pooled(), studies=_extracted(events_control=20, total_control=100, total_intervention=100))
    assert small.details["ois_status"] == "not_met" and small.rating == "serious"


def test_a_continuous_outcome_has_no_fixed_ois():
    domain = _agent()._assess_imprecision(_pooled(ci=(0.1, 0.5), measure="SMD"), studies=_extracted())
    assert domain.details["ois"] is None and domain.rating == "not assessed" and domain.details["reason"] == "ois_not_computable"
    crossing = _agent()._assess_imprecision(_pooled(ci=(-0.1, 0.5), measure="SMD"), studies=_extracted())
    assert crossing.rating == "serious"


ratings = st.sampled_from(["OR", "RR", "RD", "MD", "SMD"])


@settings(max_examples=200, deadline=None)
@given(ratings, st.floats(-2, 2), st.floats(0.01, 2), st.one_of(st.none(), st.integers(1, 20000)),
       st.one_of(st.none(), st.floats(0.01, 0.9)))
def test_both_certainty_paths_give_the_same_imprecision_rating(measure, centre, width, total, cer):
    ratio = measure in {"OR", "RR"}
    low, high = (math.exp(centre - width), math.exp(centre + width)) if ratio else (centre - width, centre + width)
    shared = imprecision_assessment(effect_measure=measure, ci_lower=low, ci_upper=high, total_participants=total,
                                    control_event_rate=cer)
    estimate = SimpleNamespace(measure=measure, ci_lower=low, ci_upper=high, prediction_lower=None, prediction_upper=None)
    compiled = method_certainty._comparative_imprecision_domain(estimate, {"total_participants": total, "control_event_rate": cer})
    assert compiled.rating.value.replace("_", " ") == shared["rating"]


def test_publication_bias_below_ten_studies_is_not_assessed_in_the_profile_and_the_facts():
    agent = _agent()
    domain = agent._assess_publication_bias(None, _pooled(k=7))
    assert domain.rating == "not assessed"
    profile = GRADEProfile(outcomes=[GRADEOutcome(outcome_name="mortality", n_studies=7, effect_summary="RR 0.75",
                                                  certainty="Moderate", domains=[
                                                      GRADEDomain(domain="risk_of_bias", rating="serious", rationale="x"),
                                                      GRADEDomain(domain="publication_bias", rating="no concern", rationale="x")])])
    facts = _grade_facts(profile)
    bias = next(item for item in facts["outcomes"][0]["domains"] if item["domain"] == "publication_bias")
    assert bias["rating"] == "not assessed"
    # Not assessed costs no level either: the certainty is the one the assessed domains give.
    assert facts["outcomes"][0]["certainty"] == "Moderate"


def test_a_proportion_without_a_declared_threshold_is_not_assessed():
    synthesis = SimpleNamespace(primary_estimates=[SimpleNamespace(ci_lower=0.01, ci_upper=0.11)],
                                engine_payload={"total_participants": 5000})
    rating, rationale = method_certainty._imprecision_rating(synthesis)
    assert rating is CertaintyDomainRating.NOT_ASSESSED and "threshold" in rationale
    synthesis.engine_payload["decision_threshold"] = 0.05
    assert method_certainty._imprecision_rating(synthesis)[0] is CertaintyDomainRating.SERIOUS
    synthesis.engine_payload["decision_threshold"] = 0.2
    assert method_certainty._imprecision_rating(synthesis)[0] is CertaintyDomainRating.NO_CONCERN
