"""Properties of capability-skills/drug-selection/scripts/compare_bands.py (W2-7).

Repair rows 1214 #10 and 1216 #14 were a report band table that left out a label's renal stop band while the label
text read was complete. The comparison of the two structured band sets is arithmetic, so it is computed: a band set
is always a match with itself, a dropped band is `missing-band`, a moved boundary is `boundary-mismatch`, and a band
the label does not have is an `extra-band`. The apixaban-shaped fixtures below are synthetic band sets in the shape
of a DOAC renal table, not a transcription of any label.

Run:  python -m pytest -q -p no:cacheprovider OpenScience/evals/drug-evidence-quality/test_compare_bands.py
"""
from __future__ import annotations

import copy
import json
import random
import subprocess
import sys
from pathlib import Path

from hypothesis import given, settings, strategies as st

SCRIPT = Path(__file__).resolve().parents[2] / "capability-skills" / "drug-selection" / "scripts" / "compare_bands.py"
sys.path.insert(0, str(SCRIPT.parent))

import compare_bands as cb  # noqa: E402


def band(lower, upper, action, lower_in=True, upper_in=False, **extra):
    return {"lower": lower, "lowerInclusive": lower_in, "upper": upper, "upperInclusive": upper_in, "action": action, **extra}


LABEL = {"measure": "CrCl", "unit": "mL/min", "bands": [
    band(30, None, "no_adjustment"),
    band(15, 30, "dose_reduction", detail="2.5 mg twice daily"),
    band(None, 15, "not_recommended"),
]}


def compare(label, report):
    return cb.compare({"label": label, "report": report})


def test_a_report_without_the_stop_band_is_missing_band():
    report = copy.deepcopy(LABEL)
    report["bands"] = report["bands"][:2]
    out = compare(LABEL, report)
    assert out["verdict"] == "mismatch"
    assert [row["verdict"] for row in out["bands"]] == ["match", "match", "missing-band"]


def test_the_full_band_set_matches():
    out = compare(LABEL, copy.deepcopy(LABEL))
    assert out["verdict"] == "match" and out["labelGaps"] == [] and out["extraBands"] == []


def test_a_moved_or_reinclusive_boundary_is_boundary_mismatch():
    report = copy.deepcopy(LABEL)
    report["bands"][1] = band(15, 30, "dose_reduction", upper_in=True)  # 30 itself is in the label's top band
    report["bands"][0] = band(30, None, "no_adjustment", lower_in=False)
    out = compare(LABEL, report)
    assert [row["verdict"] for row in out["bands"]][:2] == ["boundary-mismatch", "boundary-mismatch"]


def test_same_bounds_other_action_is_action_mismatch_and_dose_detail_counts():
    report = copy.deepcopy(LABEL)
    report["bands"][2]["action"] = "contraindicated"
    report["bands"][1]["detail"] = "5 mg twice daily"
    out = compare(LABEL, report)
    assert [row["verdict"] for row in out["bands"]] == ["match", "action-mismatch", "action-mismatch"]


def test_a_band_the_label_does_not_have_is_extra_and_label_gaps_are_listed():
    label = {"measure": "CrCl", "unit": "mL/min", "bands": [band(30, None, "no_adjustment"), band(15, 30, "dose_reduction")]}
    report = copy.deepcopy(label)
    report["bands"].append(band(None, 15, "dose_reduction"))
    out = compare(label, report)
    assert out["verdict"] == "mismatch" and len(out["extraBands"]) == 1
    assert out["labelGaps"] == [{"lower": "0", "lowerInclusive": True, "upper": "15", "upperInclusive": False}]


def test_units_convert_exactly_and_measures_do_not():
    per_second = {"measure": "CrCl", "unit": "mL/s", "bands": [band(0.5, None, "no_adjustment"), band(0.25, 0.5, "dose_reduction"),
                                                              band(None, 0.25, "not_recommended")]}
    label = {"measure": "CrCl", "unit": "mL/min", "bands": [band(30, None, "no_adjustment"), band(15, 30, "dose_reduction"),
                                                           band(None, 15, "not_recommended")]}
    assert compare(label, per_second)["verdict"] == "match"
    egfr = copy.deepcopy(label)
    egfr.update({"measure": "eGFR", "unit": "mL/min/1.73 m2"})
    out = compare(label, egfr)
    assert out["verdict"] == "unclear" and "not interchangeable" in out["reason"]
    assert compare(label, {**label, "unit": "furlongs"})["verdict"] == "unclear"


def test_child_pugh_classes():
    label = {"measure": "Child-Pugh", "bands": [{"class": "A", "action": "no_adjustment"}, {"class": "B", "action": "use_with_caution"},
                                               {"class": "C", "action": "not_recommended"}]}
    report = copy.deepcopy(label)
    report["bands"].pop()
    out = compare(label, report)
    assert [row["verdict"] for row in out["bands"]] == ["match", "match", "missing-band"]
    assert compare(label, copy.deepcopy(label))["verdict"] == "match"


def test_nothing_to_compare_is_unclear_not_a_match():
    assert compare({"measure": "CrCl", "unit": "mL/min", "bands": []}, {"measure": "CrCl", "unit": "mL/min", "bands": []})["verdict"] == "unclear"
    assert compare(LABEL, {"measure": "CrCl", "unit": "mL/min", "bands": [{"lower": "x", "action": "no_adjustment"}]})["verdict"] == "unclear"


# ---- properties ---------------------------------------------------------------------------------------------------

cuts = st.lists(st.integers(min_value=1, max_value=150), min_size=1, max_size=5, unique=True).map(sorted)


def partition(points, actions):
    """Bands that tile [0, inf) at the given cut points."""
    edges = [None, *points, None]
    return [band(edges[i], edges[i + 1], actions[i % len(actions)]) for i in range(len(edges) - 1)]


@settings(max_examples=200, deadline=None)
@given(cuts, st.lists(st.sampled_from(cb.ACTIONS), min_size=1, max_size=4), st.randoms(use_true_random=False))
def test_a_band_set_compared_with_itself_in_any_order_is_a_match(points, actions, rng):
    bands = partition(points, actions)
    shuffled = bands[:]
    rng.shuffle(shuffled)
    out = compare({"measure": "CrCl", "unit": "mL/min", "bands": bands}, {"measure": "CrCl", "unit": "mL/min", "bands": shuffled})
    assert out["verdict"] == "match" and out["labelGaps"] == []


@settings(max_examples=200, deadline=None)
@given(cuts, st.lists(st.sampled_from(cb.ACTIONS), min_size=1, max_size=4), st.data())
def test_dropping_any_band_is_never_a_match_and_names_that_band(points, actions, data):
    bands = partition(points, actions)
    dropped = data.draw(st.integers(0, len(bands) - 1))
    report = [item for index, item in enumerate(bands) if index != dropped]
    out = compare({"measure": "CrCl", "unit": "mL/min", "bands": bands}, {"measure": "CrCl", "unit": "mL/min", "bands": report})
    assert out["verdict"] == "mismatch"
    assert out["bands"][dropped]["verdict"] == "missing-band"
    assert all(row["verdict"] == "match" for index, row in enumerate(out["bands"]) if index != dropped)


def test_cli_prints_one_json_object():
    done = subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps({"label": LABEL, "report": LABEL}),
                          capture_output=True, text=True, check=True)
    assert json.loads(done.stdout)["verdict"] == "match"
