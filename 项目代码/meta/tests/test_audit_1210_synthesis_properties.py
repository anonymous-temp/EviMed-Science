"""Property tests for what the synthesis result carries to the report (audit-1210 D5-8, D5-9, D5-16)."""
from __future__ import annotations

import math

import pytest
from hypothesis import example, given, settings, strategies as st

from new_meta.core.method_manuscript import _contrast_table
from new_meta.engines.meta_engine import fixed_effect, random_effects_reml
from new_meta.schemas.meta_result import LeaveOneOutResult, MetaAnalysisResults, PublicationBiasResult, StudyEffect
from new_meta.schemas.method_policy import MethodPlan  # noqa: F401  (import check of the contract module)
from new_meta.schemas.synthesis_result import _leave_one_out_summary, _small_study_summary

SETTINGS = settings(max_examples=200, deadline=None)


def _se(i, yi, vi, unit=""):
    return StudyEffect(study_id=f"s{i}", study_label=f"S{i} 2020", yi=yi, vi=vi, se=math.sqrt(vi), unit=unit)


# ---- D5-16: the unit of a pooled continuous effect --------------------------------------------

@given(units=st.lists(st.sampled_from(["mL", "ml", "mg/dL", "", "points"]), min_size=2, max_size=8))
@example(units=["mL"] * 5)  # the audited run stated mL on every study and the report still wrote "unit not recorded"
@SETTINGS
def test_D5_16_the_pooled_unit_is_the_one_unit_every_study_states_and_never_guessed(units):
    studies = [_se(i, 0.1 * i, 0.05, unit=u) for i, u in enumerate(units)]
    for fn in (fixed_effect, random_effects_reml):
        pooled = fn(studies, "MD", "blood loss")
        stated = sorted({u for u in units if u})
        if len(stated) == 1:
            assert pooled.unit == stated[0] and pooled.units_reported == []
        elif not stated:
            assert pooled.unit == "" and pooled.units_reported == []
        else:
            assert pooled.unit == "" and pooled.units_reported == stated


# ---- D5-9: leave-one-out and small-study summary -----------------------------------------------

def _results(effect_rows, k_studies, egger_p=0.03):
    studies = [_se(i, 0.1, 0.05) for i in range(k_studies)]
    primary = fixed_effect(studies, "MD", "o") if k_studies >= 2 else None
    loo = [LeaveOneOutResult(excluded_study_id=f"s{i}", excluded_study_label=f"S{i}", pooled_effect=e, ci_lower=lo, ci_upper=hi,
                             i_squared=0.0) for i, (e, lo, hi) in enumerate(effect_rows)]
    return MetaAnalysisResults(primary_outcome=primary, leave_one_out=loo,
                               publication_bias=PublicationBiasResult(egger_p_value=egger_p)), primary


@given(rows=st.lists(st.tuples(st.floats(-3, 3), st.floats(0.01, 1), st.floats(0.01, 1)), min_size=1, max_size=10))
@SETTINGS
def test_D5_9_leave_one_out_summary_reports_the_range_and_whether_any_omission_changes_the_conclusion(rows):
    effects = [(e, e - a, e + b) for e, a, b in rows]
    results, primary = _results(effects, 12)
    summary = _leave_one_out_summary(results, primary)
    assert summary["computed"] and summary["n_omissions"] == len(rows)
    assert summary["pooled_min"] == min(e for e, _, _ in effects) and summary["pooled_max"] == max(e for e, _, _ in effects)
    assert summary["every_interval_excludes_null"] == all(not (lo <= 0 <= hi) for _, lo, hi in effects)
    assert summary["same_direction_as_primary"] == all(e * primary.pooled_effect > 0 for e, _, _ in effects)


def test_D5_9_without_leave_one_out_rows_the_summary_says_it_was_not_computed():
    results, primary = _results([], 12)
    assert _leave_one_out_summary(results, primary)["computed"] is False


@given(k=st.integers(2, 30), p=st.floats(0, 1))
@example(k=11, p=0.022)  # the audited run: k = 11, Egger p = 0.022, reported as "no test run"
@SETTINGS
def test_D5_9_small_study_tests_are_carried_from_ten_studies_and_declined_with_a_reason_below(k, p):
    results, primary = _results([(0.1, 0.0, 0.2)], k, egger_p=p)
    summary = _small_study_summary(results, primary)
    if k >= 10:
        assert summary["computed"] and summary["egger_p_value"] == p
    else:
        assert summary["computed"] is False and "ten studies" in summary["reason"]


# ---- D5-8: which contrasts were consolidated into one study estimate ---------------------------

@st.composite
def payloads(draw):
    studies = []
    for i in range(draw(st.integers(1, 6))):
        k = draw(st.integers(1, 4))
        studies.append({"study_id": f"S{i}", "contrasts": [
            {"contrast_id": f"S{i}:c{j}", "treatment": draw(st.sampled_from(["TXA iv", "TXA topical", "TXA oral"])),
             "comparator": "Placebo", "subgroup_values": draw(st.dictionaries(st.sampled_from(["route", "dose"]),
                                                                              st.sampled_from(["iv", "topical", "low", "high"]), max_size=2))}
            for j in range(k)]})
    return {"study_effects": studies}


@given(payload=payloads(), zh=st.booleans())
@example(payload={"study_effects": [{"study_id": "Drosos2016", "contrasts": [
    {"contrast_id": "a", "treatment": "TXA topical", "comparator": "Placebo", "subgroup_values": {"route": "topical"}},
    {"contrast_id": "b", "treatment": "TXA iv", "comparator": "Placebo", "subgroup_values": {"route": "iv"}}]}]}, zh=False)
@SETTINGS
def test_D5_8_every_contrast_of_a_multi_arm_study_is_listed_and_single_contrast_studies_are_not(payload, zh):
    table = _contrast_table(payload, zh=zh)
    multi = [s for s in payload["study_effects"] if len(s["contrasts"]) > 1]
    if not multi:
        assert table == ""
        return
    for study in multi:
        for contrast in study["contrasts"]:
            assert f"| {study['study_id']} | {contrast['contrast_id']} | {contrast['treatment']} |" in table
    for study in payload["study_effects"]:
        if len(study["contrasts"]) == 1:
            assert f"| {study['study_id']} |" not in table
    assert table.count("\n") >= 2 + sum(len(s["contrasts"]) for s in multi)


def test_D5_8_the_complex_rct_engine_carries_the_arm_mapping_of_every_study():
    from new_meta.engines.complex_rct import run_complex_rct
    from test_complex_rct_engine import _records
    result = run_complex_rct(_records())
    mapped = {s["study_id"]: s["contrasts"] for s in result.study_effects}
    assert all(len(contrasts) == next(s["n_contrasts"] for s in result.study_effects if s["study_id"] == sid)
               for sid, contrasts in mapped.items())
    assert all({"treatment", "comparator", "contrast_id", "subgroup_values"} <= set(c) for cs in mapped.values() for c in cs)


@given(unit=st.sampled_from(["", "mL", "mmHg"]))
@SETTINGS
def test_D5_16_an_empty_measurement_unit_never_changes_a_stored_row_digest(unit):
    """Rows extracted before the field existed keep their fingerprints (their proofs are bound to them)."""
    from new_meta.schemas.study import OutcomeData
    dumped = OutcomeData(outcome_name="o", outcome_type="continuous", measurement_unit=unit).model_dump(mode="json")
    assert ("measurement_unit" in dumped) == bool(unit)


# ---- D5-14: strata that merge differently measured results say so ------------------------------

@given(definitions=st.lists(st.sampled_from(["", "calculated from haemoglobin", "Calculated from Haemoglobin", "drain output over 24 h",
                                              "visual estimate"]), max_size=8))
@example(definitions=["calculated from haemoglobin", "drain output over 24 h", ""])  # total blood loss pooled with drain output
@SETTINGS
def test_D5_14_a_stratum_lists_its_distinct_measurement_definitions_and_flags_a_mixture(definitions):
    from types import SimpleNamespace
    from new_meta.core.analysis_set import _measurement_definitions, _mixed_definitions
    entities = [SimpleNamespace(derivation={"measurement_definition": d} if d else {}) for d in definitions]
    found = _measurement_definitions(entities)
    assert len({d.casefold() for d in found}) == len(found)
    assert {d.casefold() for d in found} == {d.casefold() for d in definitions if d}
    mixed = _mixed_definitions([SimpleNamespace(outcome_name="blood loss", measurement_definitions=found)])
    assert bool(mixed) == (len(found) > 1)
