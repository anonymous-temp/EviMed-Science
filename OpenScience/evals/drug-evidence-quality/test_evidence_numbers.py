"""Property tests for capability-skills/evidence-numbers/scripts (D1-9, D3-8, D3-9, W1-13).

The two scripts replace model arithmetic and a model's own tally of which report numbers a
source carries. Each property fails on the behaviour the audit found: an NNT typed by hand that
disagrees with 1/ARR (D3-9: 15-27 against a computed 14-29), an ICER with its direction inverted,
and a report number (254 = 77 + 123) that no evidence row holds.

Run with the shared interpreter:  python -m pytest -q OpenScience/evals/drug-evidence-quality/test_evidence_numbers.py
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

from hypothesis import example, given, settings, strategies as st

SCRIPTS = Path(__file__).resolve().parents[2] / "capability-skills" / "evidence-numbers" / "scripts"
sys.path.insert(0, str(SCRIPTS))

import derived_calc as dc  # noqa: E402
import numbers_not_in_evidence as nn  # noqa: E402

risk = st.floats(min_value=0.0, max_value=1.0, allow_nan=False)
open_risk = st.floats(min_value=0.001, max_value=0.999, allow_nan=False)


# ---- nnt ---------------------------------------------------------------------------------------

@settings(max_examples=200, deadline=None)
@given(risk, risk)
@example(0.15, 0.09)  # D3-9-shaped case: ARR 0.06 -> NNT 17
def test_D3_9_nnt_is_one_over_arr_rounded_up(control, treatment):
    out = dc.nnt(control, treatment)
    arr = control - treatment
    if arr == 0:
        assert out["declined"] is True
        return
    assert out["direction"] == ("treat" if arr > 0 else "harm")
    exact = 1 / Fraction(abs(arr))
    assert out["value"] >= exact * Fraction(999999999, 10**9)
    assert out["value"] <= exact * Fraction(1000000001, 10**9) + 1
    assert out["value"] == math.ceil(out["value"])


@settings(max_examples=100, deadline=None)
@given(st.floats(min_value=math.ulp(0.0), max_value=2**-53))
@example(2.2250738585e-313)
@example(math.ulp(0.0))
@example(2**-53)
def test_tiny_nonzero_risk_differences_have_exact_point_and_interval_counts(delta):
    count = math.ceil(1 / Fraction(delta))
    for control, treatment, lo, hi, kind in (
        (delta, 0, delta, 0.5, "benefit"),
        (0, delta, -0.5, -delta, "harm"),
    ):
        result = dc.nnt(control, treatment, lo, hi)
        assert result["value"] == count
        assert result["interval"] == {"kind": kind, "from": 2, "to": count}
        assert json.loads(json.dumps(result, allow_nan=False))["value"] == count
    assert dc.nnt(delta, 0, -delta, delta)["interval"] == {
        "kind": "crosses_no_effect", "benefit_from": count, "harm_from": count,
    }


@settings(max_examples=200, deadline=None)
@given(st.floats(min_value=0.0001, max_value=0.3), st.floats(min_value=1.01, max_value=3.0))
@example(0.02, 1.5)
def test_D3_9_nnt_interval_inverts_the_arr_interval(low, factor):
    high = low * factor
    out = dc.nnt(0.95, 0.95 - (low + high) / 2, low, high)
    assert out["interval"]["kind"] == "benefit"
    assert out["interval"]["from"] <= out["value"] <= out["interval"]["to"]


@settings(max_examples=200, deadline=None)
@given(st.floats(min_value=0.001, max_value=0.4), st.floats(min_value=0.001, max_value=0.4))
def test_D3_9_nnt_interval_crossing_zero_is_two_sided(low, high):
    out = dc.nnt(0.5, 0.45, -low, high)
    assert out["interval"]["kind"] == "crosses_no_effect"
    assert out["interval"]["benefit_from"] == math.ceil(1 / high - 1e-12)
    assert out["interval"]["harm_from"] == math.ceil(1 / low - 1e-12)


@settings(max_examples=100, deadline=None)
@given(st.floats(min_value=1.0001, max_value=50), st.floats(min_value=-50, max_value=-1.0001))
def test_D3_9_nnt_declines_risks_outside_zero_one(too_big, negative):
    assert dc.nnt(too_big, 0.1)["declined"] is True
    assert dc.nnt(0.1, negative)["declined"] is True


# ---- rate-to-risk ------------------------------------------------------------------------------

@settings(max_examples=200, deadline=None)
@given(st.floats(min_value=0, max_value=5), st.floats(min_value=0.1, max_value=30), st.floats(min_value=0.1, max_value=1000))
@example(0.034, 5, 1.0)  # W1-13: a rate is not a cumulative risk
def test_W1_13_rate_to_risk_is_a_probability_and_grows_with_time(rate, years, base):
    r1 = dc.rate_to_risk(rate, years, base)["value"]
    r2 = dc.rate_to_risk(rate, years * 2, base)["value"]
    assert 0.0 <= r1 <= r2 <= 1.0
    # small-rate agreement with the linear approximation it must not be confused with
    if rate / base * years < 1e-3:
        assert math.isclose(r1, rate / base * years, rel_tol=1e-2, abs_tol=1e-12)


@settings(max_examples=100, deadline=None)
@given(st.floats(min_value=-5, max_value=-0.001))
def test_W1_13_rate_to_risk_declines_a_negative_rate(rate):
    assert dc.rate_to_risk(rate, 5)["declined"] is True


# ---- risk-under-hr -----------------------------------------------------------------------------

@settings(max_examples=200, deadline=None)
@given(open_risk, st.floats(min_value=0.05, max_value=5))
def test_W1_13_risk_under_hr_is_monotone_and_hr_one_is_identity(control, hr):
    value = dc.risk_under_hr(control, hr)["value"]
    assert 0.0 <= value <= 1.0
    assert (value <= control + 1e-12) == (hr <= 1 + 1e-12) or math.isclose(hr, 1, abs_tol=1e-9)
    assert math.isclose(dc.risk_under_hr(control, 1.0)["value"], control, rel_tol=1e-9)


@settings(max_examples=100, deadline=None)
@given(open_risk, st.floats(min_value=0.1, max_value=1.0), st.floats(min_value=1.0, max_value=3.0))
def test_W1_13_risk_under_hr_interval_is_ordered(control, lo, hi):
    out = dc.risk_under_hr(control, (lo * hi) ** 0.5, lo, hi)
    assert out["interval"]["low"] <= out["interval"]["high"]


# ---- icer --------------------------------------------------------------------------------------

money = st.floats(min_value=-1e6, max_value=1e6, allow_nan=False)
effect = st.floats(min_value=-50, max_value=50, allow_nan=False)


@settings(max_examples=300, deadline=None)
@given(money, money, effect, effect)
@example(12000.0, 8000.0, 1.5, 1.0)  # more costly, more effective: 8000 per unit
def test_D3_9_icer_quadrant_states_the_direction(ct, cc, et, ec):
    out = dc.icer(ct, cc, et, ec)
    d_cost, d_effect = ct - cc, et - ec
    if d_effect == 0:
        assert out["declined"] is True
        return
    assert math.isclose(out["value"], d_cost / d_effect, rel_tol=1e-12, abs_tol=1e-12)
    if d_cost <= 0 and d_effect > 0:
        assert out["quadrant"] == "dominant"
    elif d_cost >= 0 and d_effect < 0:
        assert out["quadrant"] == "dominated"
    elif d_cost > 0:
        assert out["quadrant"] == "north-east"
    else:
        assert out["quadrant"] == "south-west"


def test_D3_9_cli_prints_one_json_object():
    run = subprocess.run([sys.executable, str(SCRIPTS / "derived_calc.py"), "nnt", "--control-risk", "0.15", "--treatment-risk", "0.09"],
                         capture_output=True, text=True, check=True)
    assert json.loads(run.stdout)["value"] == 17


# ---- numbers_not_in_evidence -------------------------------------------------------------------

counts = st.integers(min_value=11, max_value=999999)


@settings(max_examples=200, deadline=None)
@given(counts, counts)
@example(77, 123)
def test_D1_9_a_sum_no_row_holds_is_listed(a, b):
    total = a + b
    table = f"source,count\nA,{a}\nB,{b}\n"
    report = f"Across both sources {total} participants were reported."
    out = nn.compare(report, [table], min_integer=11)
    values = {item["value"] for item in out["not_in_evidence"]}
    if str(total) in (str(a), str(b)):
        assert str(total) not in values
    else:
        assert str(total) in values


@settings(max_examples=200, deadline=None)
@given(st.lists(counts, min_size=1, max_size=8))
def test_D1_9_a_number_the_evidence_holds_is_never_listed(values):
    table = "\n".join(f"row,{v:,}" for v in values)
    report = " ".join(f"The study reported {v}." for v in values)
    out = nn.compare(report, [table])
    assert out["checked"] is True
    assert out["not_in_evidence"] == []


@settings(max_examples=100, deadline=None)
@given(counts)
def test_D1_9_thousands_separators_and_trailing_zeros_do_not_matter(value):
    assert nn.compare(f"n = {value:,}", [f"{value}"])["not_in_evidence"] == []
    assert nn.compare("rate 0.50 per year", ["0.5"], min_integer=11)["not_in_evidence"] == []


@settings(max_examples=100, deadline=None)
@given(counts, counts)
def test_D1_9_citation_numbers_markers_links_and_identifiers_are_not_numbers_of_the_report(n, m):
    report = (
        f"A finding [{n}] and another [{n}, {m}] and a range [{n}-{m}]. <!-- claim:CLM-{n} -->\n"
        f"See [the source](https://example.org/{n}/{m}) and PMID{n} and NCT{m:08d}.\n"
    )
    out = nn.compare(report, ["0.5 and 12"], min_integer=11)
    assert out["not_in_evidence"] == []


def test_D1_9_no_numbers_in_the_evidence_is_not_a_pass():
    out = nn.compare("Eighty-eight events occurred, 254 in total.", ["no numeric content at all"])
    assert out["checked"] is False
    assert "reason" in out


def test_D1_9_the_254_case_is_listed_and_the_rows_are_not():
    table = "source,n\nconsensus,54\nlabel,77\ntrial,123\n"
    report = "Of 254 recommendations, 77 came from labels and 123 from trials."
    out = nn.compare(report, [table], min_integer=11)
    assert [item["value"] for item in out["not_in_evidence"]] == ["254"]
