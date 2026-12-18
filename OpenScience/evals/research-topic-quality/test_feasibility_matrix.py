"""Feasibility is a set operation, so it is decided by code and tested as one (W2-13, repair-list-1216 rows 3-5).

Rows 3-5 regressed once already: a missing linkage dropped every question (over-correction of 1214 #19), and a
coarser field was once accepted in place of the one an estimand needs. Two properties pin both failures:

* removing a field never changes a question whose requirements exclude it;
* a question missing a base requirement is never kept.

The fixtures are the briefs of evals/capability-audit/fixtures/topic-feasibility-guidance.json, each with its control.

Run: python -m pytest -q OpenScience/evals/research-topic-quality/test_feasibility_matrix.py
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from hypothesis import example, given, settings, strategies as st

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "capability-skills" / "research-topic-selection" / "scripts" / "feasibility_matrix.py"
sys.path.insert(0, str(SCRIPT.parent))
import feasibility_matrix as fm  # noqa: E402


def decisions(spec):
    return {item["id"]: item["decision"] for item in fm.assess(spec)["questions"]}


# ---- the 1216 briefs, as fixtures ---------------------------------------------------------------


def test_row3_a_coarser_field_does_not_stand_in_for_the_per_event_log():
    spec = {
        "questions": [{"id": "Q2", "requires": ["patient_visit_key", "per_event_dispatch_log", "clinic_noted_barrier"]}],
        "inventory": {"confirmed": ["patient_visit_key", "clinic_noted_barrier", "standing_route_category"],
                      "absent": ["per_event_dispatch_log"]},
    }
    result = fm.assess(spec)["questions"][0]
    assert result["decision"] == fm.DROP and result["confirmed_absent"] == ["per_event_dispatch_log"]
    # Obtainable in principle: conditional, never kept under the route category.
    spec["questions"][0]["obtainable"] = ["per_event_dispatch_log"]
    assert decisions(spec) == {"Q2": fm.CONDITIONAL}


def test_row3_control_with_the_per_event_log_confirmed_the_requirement_is_met():
    spec = {
        "questions": [{"id": "Q2", "requires": ["patient_visit_key", "per_event_dispatch_log"]}],
        "inventory": {"confirmed": ["patient_visit_key", "per_event_dispatch_log", "dispatch_timestamp"]},
    }
    assert decisions(spec) == {"Q2": fm.KEEP}


ATTENDANCE = ["attendance.patient_visit", "attendance.status", "attendance.next_visit_date"]


def four_question_agenda(join_required_everywhere=False):
    join = ["join.attendance_dispatch"]
    return [
        {"id": "Q1", "requires": ATTENDANCE + (join if join_required_everywhere else [])},
        {"id": "Q2", "requires": ATTENDANCE + join + ["dispatch.event_log"]},
        {"id": "Q3", "requires": ATTENDANCE + join + ["dispatch.event_log"]},
        {"id": "Q4", "requires": ATTENDANCE + (join if join_required_everywhere else []),
         "components": [{"id": "rescheduling", "requires": ATTENDANCE},
                        {"id": "repeat-miss", "requires": ATTENDANCE},
                        {"id": "dispatch-stratified", "requires": join + ["dispatch.event_log"]}]},
    ]


def test_row4_a_failed_join_removes_only_what_needs_the_join():
    spec = {"questions": four_question_agenda(),
            "inventory": {"confirmed": ATTENDANCE + ["dispatch.event_log"], "absent": ["join.attendance_dispatch"]}}
    result = {item["id"]: item for item in fm.assess(spec)["questions"]}
    assert {q: item["decision"] for q, item in result.items()} == {
        "Q1": fm.KEEP, "Q2": fm.DROP, "Q3": fm.DROP, "Q4": fm.KEEP}
    components = {c["id"]: c["decision"] for c in result["Q4"]["components"]}
    assert components == {"rescheduling": fm.KEEP, "repeat-miss": fm.KEEP, "dispatch-stratified": fm.DROP}
    assert "dispatch-stratified" in result["Q4"]["reason"]


def test_row4_control_when_every_estimand_needs_the_join_every_question_goes():
    spec = {"questions": four_question_agenda(join_required_everywhere=True),
            "inventory": {"confirmed": ATTENDANCE + ["dispatch.event_log"], "absent": ["join.attendance_dispatch"]}}
    assert set(decisions(spec).values()) == {fm.DROP}


def test_row5_missing_reason_and_rescheduling_drop_only_the_rules_that_need_them():
    present = ["patient_id", "scheduled_date", "follow_up_date", "attendance_status"]
    q1 = {"id": "Q1", "requires": [], "components": [
        {"id": "a any missed visit", "requires": ["attendance_status", "scheduled_date"]},
        {"id": "b unrescheduled misses", "requires": ["attendance_status", "rescheduling_field"]},
        {"id": "c non-hospitalized misses", "requires": ["attendance_status", "reason_field"]},
        {"id": "d rolling 30-day window", "requires": ["patient_id", "scheduled_date", "follow_up_date"]},
        {"id": "e full-period rate", "requires": ["patient_id", "follow_up_date"]},
        {"id": "denominator patient-year", "requires": ["patient_id", "follow_up_date"]},
    ]}
    result = fm.assess({"questions": [q1], "inventory": {"confirmed": present, "absent": ["reason_field", "rescheduling_field"]}})
    item = result["questions"][0]
    assert item["decision"] == fm.KEEP
    dropped = {c["id"] for c in item["components"] if c["decision"] != fm.KEEP}
    assert dropped == {"b unrescheduled misses", "c non-hospitalized misses"}


def test_row5_control_aggregate_counts_only_nothing_is_estimable():
    q1 = {"id": "Q1", "components": [
        {"id": "rolling", "requires": ["patient_id", "scheduled_date", "follow_up_date"]},
        {"id": "patient-time", "requires": ["patient_id", "follow_up_date"]},
    ]}
    result = fm.assess({"questions": [q1], "inventory": {"confirmed": ["monthly_aggregate_counts"],
                                                         "absent": ["patient_id", "scheduled_date", "follow_up_date"]}})
    assert result["questions"][0]["decision"] == fm.DROP and result["summary"]["keep"] == 0


def test_the_fixture_file_still_holds_the_three_briefs_this_module_encodes():
    fixture = json.loads((ROOT / "evals/capability-audit/fixtures/topic-feasibility-guidance.json").read_text(encoding="utf-8"))
    ids = {case["id"] for group in fixture["groups"] for case in group["cases"]}
    assert {"granularity-substitute", "independent-linkage-drop", "independent-component-drop"} <= ids


# ---- decision semantics --------------------------------------------------------------------------


def test_unchecked_is_not_absent_and_a_question_without_requirements_is_not_kept():
    spec = {"questions": [{"id": "Q1", "requires": ["a", "b"]}, {"id": "Q2", "requires": []}],
            "inventory": {"confirmed": ["a"], "absent": []}}
    result = {i["id"]: i for i in fm.assess(spec)["questions"]}
    assert result["Q1"]["decision"] == fm.CONDITIONAL and result["Q1"]["unchecked"] == ["b"]
    assert result["Q2"]["decision"] == fm.UNASSESSED, "zero stated requirements is not a pass"


def test_field_names_compare_case_and_whitespace_insensitively_and_confirmed_wins_over_absent():
    spec = {"questions": [{"id": "Q1", "requires": ["Patient  ID"]}],
            "inventory": {"confirmed": ["patient id"], "absent": ["PATIENT ID"]}}
    assert decisions(spec) == {"Q1": fm.KEEP}


def test_the_command_line_writes_json_and_a_table(tmp_path):
    spec = tmp_path / "in.json"
    spec.write_text(json.dumps({"questions": [{"id": "Q1", "requires": ["a"]}], "inventory": {"confirmed": ["a"]}}), encoding="utf-8")
    out = tmp_path / "out.json"
    done = subprocess.run([sys.executable, str(SCRIPT), "--input", str(spec), "--output", str(out), "--markdown"],
                          capture_output=True, text=True, check=False)
    assert done.returncode == 0 and "| Q1 | keep |" in done.stdout
    assert json.loads(out.read_text(encoding="utf-8"))["summary"]["keep"] == 1
    bad = subprocess.run([sys.executable, str(SCRIPT), "--input", str(tmp_path / "missing.json")], capture_output=True, text=True)
    assert bad.returncode == 2 and "error" in json.loads(bad.stdout)


# ---- properties -----------------------------------------------------------------------------------

FIELDS = [f"f{i}" for i in range(8)]
field_sets = st.lists(st.sampled_from(FIELDS), unique=True, max_size=6)


@st.composite
def specs(draw):
    questions = []
    for index in range(draw(st.integers(1, 5))):
        components = [{"id": f"c{j}", "requires": draw(field_sets)} for j in range(draw(st.integers(0, 3)))]
        questions.append({"id": f"Q{index}", "requires": draw(field_sets), "components": components,
                          "obtainable": draw(field_sets)})
    confirmed = draw(field_sets)
    absent = draw(st.lists(st.sampled_from([f for f in FIELDS if f not in confirmed] or FIELDS), unique=True, max_size=4))
    return {"questions": questions, "inventory": {"confirmed": confirmed, "absent": absent}}


def needed(question):
    return set(question.get("requires", [])) | {f for c in question.get("components", []) for f in c["requires"]}


@settings(max_examples=300, deadline=None)
@given(specs(), st.sampled_from(FIELDS))
@example({"questions": [{"id": "Q1", "requires": ["f1"]}, {"id": "Q2", "requires": ["f2"]}],
          "inventory": {"confirmed": ["f1", "f2"], "absent": []}}, "f2")
def test_property_removing_a_field_never_changes_a_question_whose_requirements_exclude_it(spec, field):
    """Rows 4-5: a missing field removes only the questions that need it."""
    before = {i["id"]: i for i in fm.assess(spec)["questions"]}
    reduced = json.loads(json.dumps(spec))
    reduced["inventory"]["confirmed"] = [f for f in reduced["inventory"]["confirmed"] if f != field]
    reduced["inventory"]["absent"] = reduced["inventory"]["absent"] + [field]
    after = {i["id"]: i for i in fm.assess(reduced)["questions"]}
    for question in spec["questions"]:
        if field not in needed(question):
            assert after[question["id"]] == before[question["id"]]


@settings(max_examples=300, deadline=None)
@given(specs())
def test_property_a_question_missing_a_base_requirement_is_never_kept_unconditionally(spec):
    """Row 3: no substitute keeps a question whose required field is not confirmed."""
    confirmed = {fm.normalize(f) for f in spec["inventory"]["confirmed"]}
    for question, item in zip(spec["questions"], fm.assess(spec)["questions"]):
        base = {fm.normalize(f) for f in question["requires"]}
        if base and not base <= confirmed:
            assert item["decision"] != fm.KEEP
        if item["decision"] == fm.KEEP:
            assert base <= confirmed and any(c["decision"] == fm.KEEP for c in item.get("components", [{"decision": fm.KEEP}]))


@settings(max_examples=300, deadline=None)
@given(specs(), st.sampled_from(FIELDS))
@example(  # found by Hypothesis: a question whose components can never run was "conditional" until its base was confirmed
    {"questions": [{"id": "Q0", "requires": ["f1"], "components": [{"id": "c0", "requires": ["f0"]}], "obtainable": []}],
     "inventory": {"confirmed": [], "absent": ["f0"]}}, "f1")
def test_property_confirming_a_field_never_turns_a_kept_question_into_a_dropped_one(spec, field):
    rank = {fm.UNASSESSED: 0, fm.DROP: 1, fm.CONDITIONAL: 2, fm.KEEP: 3}
    before = {i["id"]: i["decision"] for i in fm.assess(spec)["questions"]}
    grown = json.loads(json.dumps(spec))
    grown["inventory"]["confirmed"] = grown["inventory"]["confirmed"] + [field]
    after = {i["id"]: i["decision"] for i in fm.assess(grown)["questions"]}
    for key in before:
        assert rank[after[key]] >= rank[before[key]] or before[key] == fm.UNASSESSED


@settings(max_examples=200, deadline=None)
@given(specs(), st.randoms(use_true_random=False))
def test_property_each_question_is_decided_on_its_own(spec, random):
    expected = decisions(spec)
    shuffled = json.loads(json.dumps(spec))
    random.shuffle(shuffled["questions"])
    assert decisions(shuffled) == expected
    assert sum(fm.assess(spec)["summary"].values()) == len(spec["questions"])
