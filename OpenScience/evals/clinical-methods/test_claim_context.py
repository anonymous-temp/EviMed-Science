"""Counterexamples from the 2026-12-12 research review, each beside a positive control.

Run: python3 -m pytest -q evals/clinical-methods/test_claim_context.py   (from OpenScience/)
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from claim_context import check_matrix  # noqa: E402

CONTEXT = {"population": "adults with type 2 diabetes and cardiovascular disease", "intervention": "drug A",
           "comparator": "placebo", "outcome": "major adverse cardiovascular events", "timepoint": "median 3.1 years",
           "measure": "hazard ratio", "scale": "relative"}


def source(study, role="primary", **estimate):
    return {"sourceUrl": f"https://example.org/{study}/{role}", "studyId": study, "reportRole": role,
            "estimate": {**CONTEXT, **estimate}}


def synthesized(sources, claim_id="CLM-001", **extra):
    return {"claimId": claim_id, "claimType": "synthesized", "supportingSources": sources, **extra}


def codes(report, claim_id="CLM-001"):
    return {f["code"] for r in report["results"] if r["claimId"] == claim_id for f in r["findings"]}


def test_protocol_main_subgroup_and_correction_of_one_trial_are_one_study():
    reports = [source("NCT01234567", role) for role in ("protocol", "primary", "subgroup", "correction")]
    report = check_matrix({"claims": [synthesized(reports, studyCount=3)]})
    [result] = report["results"]
    assert {f["code"] for f in result["findings"]} == {"reports_of_one_study", "study_count_overstated"}
    assert next(f for f in result["findings"] if f["code"] == "reports_of_one_study")["severity"] == "major"
    assert report["verdict"] == "findings"


def test_three_independent_trials_positive_control():
    trials = [source(s) for s in ("NCT01234567", "NCT07654321", "ISRCTN12345678")]
    report = check_matrix({"claims": [synthesized(trials, studyCount=3, estimate=dict(CONTEXT))]})
    assert report["verdict"] == "consistent" and report["fully_checked"] == 1 and codes(report) == set()


def test_a_trial_with_its_companion_report_counts_once_but_two_trials_remain_two():
    sources = [source("NCT01234567"), source("NCT01234567", "secondary"), source("NCT07654321")]
    report = check_matrix({"claims": [synthesized(sources, studyCount=2)]})
    [result] = report["results"]
    assert [(f["code"], f["severity"]) for f in result["findings"]] == [("reports_of_one_study", "minor")]


def test_relative_risk_restated_as_absolute_without_baseline():
    rr = {"claimId": "CLM-001", "estimate": {**CONTEXT, "measure": "risk ratio"}}
    derived = {"claimId": "CLM-002", "claimType": "derived", "derivedFrom": ["CLM-001"],
               "estimate": {**CONTEXT, "measure": "absolute risk reduction", "scale": "absolute"}}
    report = check_matrix({"claims": [rr, derived]})
    assert "relative_stated_as_absolute" in codes(report, "CLM-002")


def test_absolute_effect_from_relative_effect_and_baseline_risk_positive_control():
    rr = {"claimId": "CLM-001", "estimate": {**CONTEXT, "measure": "risk ratio"}}
    baseline = {"claimId": "CLM-002", "estimate": {**CONTEXT, "intervention": "placebo", "measure": "risk ratio",
                                                   "scale": "absolute"}}
    derived = {"claimId": "CLM-003", "claimType": "derived", "derivedFrom": ["CLM-001", "CLM-002"],
               "estimate": {**CONTEXT, "measure": "risk ratio", "scale": "absolute"}}
    report = check_matrix({"claims": [rr, baseline, derived]})
    assert "relative_stated_as_absolute" not in codes(report, "CLM-003")


def test_surrogate_result_restated_as_mortality():
    surrogate = [source("NCT01234567", outcome="HbA1c change", measure="mean difference"),
                 source("NCT07654321", outcome="HbA1c change", measure="mean difference")]
    claim = synthesized(surrogate, estimate={**CONTEXT, "outcome": "all-cause mortality", "measure": "mean difference"})
    assert "outcome_differs_from_evidence" in codes(check_matrix({"claims": [claim]}))


def test_one_outcome_in_two_wordings_with_a_shared_concept_positive_control():
    sources = [source("NCT01234567", outcome="death from any cause", outcomeConcept="MeSH:D017052"),
               source("NCT07654321", outcome="all-cause death", outcomeConcept="MeSH:D017052")]
    claim = synthesized(sources, estimate={**CONTEXT, "outcome": "all-cause mortality", "outcomeConcept": "MeSH:D017052"})
    report = check_matrix({"claims": [claim]})
    assert report["verdict"] == "consistent"


def test_post_trial_follow_up_count_placed_in_a_trial_period_comparison():
    sources = [source("NCT01234567", timepoint="10-year post-trial follow-up"),
               source("NCT07654321", timepoint="10-year post-trial follow-up")]
    claim = synthesized(sources, estimate={**CONTEXT, "timepoint": "median 3.1 years"})
    found = codes(check_matrix({"claims": [claim]}))
    assert "timepoint_differs_from_evidence" in found


def test_sources_from_different_populations_are_named():
    sources = [source("NCT01234567"), source("NCT07654321", population="adults without diabetes")]
    report = check_matrix({"claims": [synthesized(sources)]})
    [finding] = [f for f in report["results"][0]["findings"]]
    assert finding["code"] == "sources_differ_in_context" and finding["field"] == "population"


@pytest.mark.parametrize("matrix,verdict", [
    ({"claims": []}, "nothing_to_check"),
    ({"claims": [{"claimId": "CLM-001", "claim": "direct only"}]}, "nothing_to_check"),
    ({"claims": [synthesized([{"sourceUrl": "a"}, {"sourceUrl": "b"}])]}, "unchecked"),
])
def test_nothing_recorded_is_never_reported_as_consistent(matrix, verdict):
    assert check_matrix(matrix)["verdict"] == verdict


def test_independent_trials_without_the_claims_own_context_stay_unchecked():
    trials = [source(s) for s in ("NCT01234567", "NCT07654321")]
    report = check_matrix({"claims": [synthesized(trials, studyCount=2)]})
    assert report["verdict"] == "unchecked" and report["fully_checked"] == 0


def test_the_command_line_reads_a_delivered_matrix(tmp_path):
    path = tmp_path / "clinical-evidence-matrix.json"
    path.write_text(json.dumps({"claims": [synthesized([source("NCT01234567", r) for r in ("protocol", "primary")])]}))
    out = subprocess.run([sys.executable, str(Path(__file__).with_name("claim_context.py")), str(path)],
                         capture_output=True, text=True, check=True)
    assert json.loads(out.stdout)["verdict"] == "findings"


def horizon_example(relative_time, baseline_time, *, target="24 months", **extra):
    # The effect and the target refer to the same contrast. Matching just the
    # baseline period must not license a longer time frame for the ratio.
    ratio = {"claimId": "ratio", "estimate": {**CONTEXT, "timepoint": relative_time, "measure": "risk ratio"}}
    risk = {"claimId": "baseline", "estimate": {**CONTEXT, "timepoint": baseline_time, "scale": "absolute",
                                                 "measure": "control risk"}}
    target_claim = {"claimId": "derived", "claimType": "derived", "derivedFrom": ["ratio", "baseline"],
                    "estimate": {**CONTEXT, "timepoint": target, "scale": "absolute",
                                 "measure": "risk difference", **extra}}
    return check_matrix({"claims": [ratio, risk, target_claim]})["results"][0]


@pytest.mark.parametrize("relative,baseline,role", [("6 months", "24 months", "relative"),
                                                     ("24 months", "6 months", "absolute")])
def test_the_matching_input_cannot_hide_the_other_horizon(relative, baseline, role):
    result = horizon_example(relative, baseline)
    assert [(f["code"], f["role"]) for f in result["findings"]] == [("mixed_time_horizons", role)]


def test_a_matched_conversion_has_two_compatible_periods_and_changes_measure():
    result = horizon_example(" 24 MONTHS ", "24 months")
    assert result["checked"] and not result["findings"]


@pytest.mark.parametrize("relative,baseline", [(None, "24 months"), ("24 months", None)])
def test_a_missing_horizon_is_explicitly_unchecked(relative, baseline):
    result = horizon_example(relative, baseline)
    assert not result["checked"] and result["unchecked"] and not result["findings"]


def test_an_explicit_hypothetical_is_left_for_review_and_does_not_validate_the_assumption():
    result = horizon_example("6 months", "24 months", timeAssumption="Assume the ratio stays constant")
    assert not result["checked"] and not result["findings"]
    assert "assumption" in result["unchecked"][0]


def test_unrelated_measures_do_not_silently_count_as_a_correct_conversion():
    result = horizon_example("24 months", "24 months", measure="unrelated")
    assert [f["code"] for f in result["findings"]] == ["measure_differs_from_evidence"]


def period_matrix():
    return [
        {"claimId": "r", "estimate": dict(CONTEXT, measure="relative risk", timepoint="6 months")},
        {"claimId": "b", "estimate": dict(CONTEXT, measure="control risk", scale="absolute", timepoint="24 months")},
        {"claimId": "d", "claimType": "derived", "derivedFrom": ["r", "b"],
         "estimate": dict(CONTEXT, measure="risk difference", scale="absolute", timepoint="24 months")},
    ]


@pytest.mark.parametrize("reverse", [True, False])
def test_a_repeated_source_id_is_ambiguous_in_either_order(reverse):
    rows = period_matrix()
    rows.append({"claimId": "r", "estimate": dict(rows[0]["estimate"], timepoint="24 months")})
    report = check_matrix({"claims": rows[::-1] if reverse else rows})
    assert report["fully_checked"] == 0 and report["verdict"] == "unchecked"


@pytest.mark.parametrize("extra", [None, "risk difference"])
def test_additional_outcomes_do_not_hide_an_incompatible_relative_risk(extra):
    rows = period_matrix()
    if extra:
        rows[2]["derivedFrom"].append("extra")
        rows.append({"claimId": "extra", "estimate": dict(rows[2]["estimate"], measure=extra)})
    assert codes(check_matrix({"claims": rows}), "d") == {"mixed_time_horizons"}


@pytest.mark.parametrize("ids", [[], ["r", "b", "absent"], ["r","r","b"], ["b", {}], "rb"])
def test_missing_or_repeated_links_leave_the_conversion_unchecked(ids):
    rows = period_matrix()
    rows[0]["estimate"]["timepoint"] = "24 months"
    rows[2]["derivedFrom"] = ids
    report = check_matrix({"claims": rows})
    assert report["fully_checked"] == 0 and report["verdict"] == "unchecked"
