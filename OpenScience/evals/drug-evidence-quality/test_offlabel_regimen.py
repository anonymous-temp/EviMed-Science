"""Property tests for capability-skills/off-label-analysis/scripts/compare_regimen.py (F4).

Verifies that dose, frequency, daily-amount, maximum, route, and duration
comparisons against structured label regimens are computed deterministically:
  - Equal daily amount with a different frequency is never "match" on frequency
    (pinned counterexample: 500 mg TID = 1,500 mg/day for 6 months vs label
    initial 500 mg BID / 850 mg QD, max 2,550 mg/day, >2,000 mg/day TID condition).
  - Mass/volume/molar/activity/composite unit conversions and interval <-> per-day
    conversions round-trip exactly; incompatible units yield "unclear".
  - Missing values on either side always yield "unclear" (never guessed).
  - Positive control: 500 mg twice daily vs label 500 mg twice daily matches on
    every dimension.

Run with:
  python3 -m pytest -q OpenScience/evals/drug-evidence-quality/test_offlabel_regimen.py
"""
from __future__ import annotations

from fractions import Fraction
import json
import subprocess
import sys
from pathlib import Path

from hypothesis import assume, example, given, settings, strategies as st
import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "capability-skills" / "off-label-analysis" / "scripts"
sys.path.insert(0, str(SCRIPTS))

import compare_regimen as cr  # noqa: E402


SETTINGS = settings(max_examples=200, deadline=None)

MASS_UNITS = ("kg", "g", "mg", "ug", "\u00b5g", "\u03bcg", "mcg", "ng")
VOLUME_UNITS = ("L", "mL", "uL", "\u00b5L", "mcl")
MOLAR_UNITS = ("mol", "mmol", "umol", "\u00b5mol")
ACTIVITY_UNITS = ("MIU", "kIU", "IU", "U")
MASS_PER_KG_UNITS = ("g/kg", "mg/kg", "ug/kg", "\u00b5g/kg")
INTERVAL_UNITS = ("minutes", "hours", "days", "weeks")
DURATION_DAY_UNITS = ("hours", "days", "weeks")
DURATION_MONTH_UNITS = ("months", "years")


def _metformin_label_regimens() -> list[dict]:
    """Pinned label regimens from the 2026-12-13 off-label release-battery case."""
    return [
        {
            "id": "adult-initial-bid",
            "evidenceId": "nmpa-metformin-1",
            "jurisdiction": "China (NMPA)",
            "labelVersion": "2024-01-15",
            "population": "adult",
            "phase": "initial",
            "sourceQuote": "Adult initial dose: 500 mg twice daily (1,000 mg/day) orally with meals.",
            "singleDose": {"amount": 500, "unit": "mg", "sourceQuote": "500 mg"},
            "frequency": {"timesPerDay": 2, "sourceQuote": "twice daily"},
            "route": {"value": "oral", "sourceQuote": "orally with meals"},
        },
        {
            "id": "adult-initial-qd",
            "evidenceId": "nmpa-metformin-1",
            "jurisdiction": "China (NMPA)",
            "labelVersion": "2024-01-15",
            "population": "adult",
            "phase": "initial",
            "sourceQuote": "Or 850 mg once daily orally.",
            "singleDose": {"amount": 850, "unit": "mg", "sourceQuote": "850 mg"},
            "frequency": {"timesPerDay": 1, "sourceQuote": "once daily"},
            "route": {"value": "oral", "sourceQuote": "orally"},
        },
        {
            "id": "adult-maximum",
            "evidenceId": "nmpa-metformin-1",
            "jurisdiction": "China (NMPA)",
            "labelVersion": "2024-01-15",
            "population": "adult",
            "phase": "maximum",
            "sourceQuote": "Maximum recommended daily dose is 2,550 mg/day.",
            "maxDailyDose": {"amount": 2550, "unit": "mg", "sourceQuote": "2,550 mg/day"},
            "route": {"value": "oral", "sourceQuote": "orally"},
        },
        {
            "id": "adult-over-2000-tid",
            "evidenceId": "nmpa-metformin-1",
            "jurisdiction": "China (NMPA)",
            "labelVersion": "2024-01-15",
            "population": "adult",
            "phase": "maintenance",
            "sourceQuote": "Doses >2,000 mg/day may be better tolerated given three times daily with meals.",
            "condition": {
                "field": "dailyDose",
                "operator": ">",
                "amount": 2000,
                "unit": "mg",
                "sourceQuote": "Doses >2,000 mg/day",
            },
            "frequency": {"timesPerDay": 3, "sourceQuote": "three times daily"},
            "route": {"value": "oral", "sourceQuote": "with meals"},
        },
    ]


# ---- Pinned counterexample and positive control ------------------------------------------------


def test_F4_pinned_counterexample_500mg_tid_never_matches_frequency():
    """Observed 2026-12-13 defect: 500 mg TID (1,500 mg/day) for 6 months must never match frequency."""
    payload = {
        "ordered": {
            "singleDose": {"amount": 500, "unit": "mg"},
            "frequency": {"timesPerDay": 3},
            "route": "oral",
            "duration": {"amount": 6, "unit": "months"},
            "population": "adult",
        },
        "labelRegimens": _metformin_label_regimens(),
    }
    out = cr.compare_regimen(payload)
    dims = out["dimensions"]
    assert dims["singleDose"]["verdict"] == cr.VERDICT_MATCH
    assert dims["frequency"]["verdict"] == cr.VERDICT_MISMATCH
    assert dims["dailyAmount"]["verdict"] == cr.VERDICT_WITHIN_RANGE_DIFF_SCHEDULE
    assert dims["maximum"]["verdict"] == cr.VERDICT_MATCH
    assert dims["route"]["verdict"] == cr.VERDICT_MATCH
    assert dims["duration"]["verdict"] == cr.VERDICT_UNCLEAR
    assert out["coupledRegimenMatch"]["matched"] is False
    assert out["labelComparisonGuidance"]["frequency"]["status"] == "mismatch"
    assert out["labelComparisonGuidance"]["dose"]["status"] != "match"
    # Arithmetic must show both the computed daily dose and why the >2000 mg/day condition failed
    assert "1500 mg/day" in dims["dailyAmount"]["arithmetic"]
    assert "2000 mg/day is false" in dims["frequency"]["arithmetic"]
    assert out["provenanceComplete"] is True

    # With explicit phase="initial", 1,500 mg/day also exceeds the labelled initial daily doses
    payload_initial = {
        "ordered": {**payload["ordered"], "phase": "initial"},
        "labelRegimens": _metformin_label_regimens(),
    }
    out_init = cr.compare_regimen(payload_initial)
    assert out_init["dimensions"]["frequency"]["verdict"] == cr.VERDICT_MISMATCH
    assert out_init["dimensions"]["dailyAmount"]["verdict"] == cr.VERDICT_MISMATCH
    assert out_init["dimensions"]["maximum"]["verdict"] == cr.VERDICT_MATCH
    assert out_init["labelComparisonGuidance"]["frequency"]["status"] == "mismatch"
    assert out_init["labelComparisonGuidance"]["dose"]["status"] == "mismatch"

    # Condition-met control: 850 mg TID = 2,550 mg/day (maintenance) DOES satisfy >2,000 mg/day
    payload_maint = {
        "ordered": {
            "singleDose": {"amount": 850, "unit": "mg"},
            "frequency": {"timesPerDay": 3},
            "route": "oral",
            "population": "adult",
            "phase": "maintenance",
        },
        "labelRegimens": _metformin_label_regimens(),
    }
    out_maint = cr.compare_regimen(payload_maint)
    assert out_maint["dimensions"]["frequency"]["verdict"] == cr.VERDICT_MATCH
    assert out_maint["dimensions"]["maximum"]["verdict"] == cr.VERDICT_MATCH


@pytest.mark.parametrize("label_phase", ("titration", "maintenance"))
@pytest.mark.parametrize(
    "scope",
    ("unspecified-phase", "same-phase", "initial", "other-population", "true-condition", "false-condition", "unresolved-condition"),
)
@pytest.mark.parametrize(
    ("frequency", "frequency_quote", "expected"),
    (
        pytest.param(None, "", cr.VERDICT_UNCLEAR, id="unspecified-schedule"),
        pytest.param({"interval": 8}, "", cr.VERDICT_UNCLEAR, id="unusable-schedule"),
        pytest.param(
            {"minTimesPerDay": 2, "maxTimesPerDay": 3}, " Give in two or three divided doses.",
            cr.VERDICT_MATCH, id="explicit-admits-order",
        ),
        pytest.param(
            {"timesPerDay": 2}, " Give in two divided doses.",
            cr.VERDICT_MISMATCH, id="explicit-excludes-order",
        ),
    ),
)
def test_C1_frequency_requires_an_applicable_explicit_schedule(label_phase, scope, frequency, frequency_quote, expected):
    """Pin 500 mg TID at 1,500 mg/day and exhaust phase, scope and schedule alternatives."""
    ordered = {
        "singleDose": {"amount": 500, "unit": "mg"},
        "frequency": {"timesPerDay": 3},
        "population": "adult",
    }
    if scope == "same-phase":
        ordered["phase"] = label_phase
    elif scope == "initial":
        ordered["phase"] = "initial"

    phase_label = {
        "id": f"adult-{label_phase}",
        "phase": label_phase,
        "population": "pediatric" if scope == "other-population" else "adult",
        "sourceQuote": "Adjust by 500 mg at weekly intervals up to 2,550 mg/day." + frequency_quote,
    }
    if frequency is not None:
        phase_label["frequency"] = frequency
    if scope in ("true-condition", "false-condition"):
        phase_label["condition"] = {
            "field": "dailyDose", "operator": ">",
            "amount": 1000 if scope == "true-condition" else 2000, "unit": "mg",
        }
    if scope == "true-condition":
        phase_label["dailyDose"] = {"min": 1000, "max": 2000, "unit": "mg"}
        phase_label["sourceQuote"] += " The daily dose for this phase ranges from 1,000 to 2,000 mg."
    elif scope == "unresolved-condition":
        phase_label["condition"] = {"field": "duration", "operator": ">", "amount": 1, "unit": "week"}

    out = cr.compare_regimen({"ordered": ordered, "labelRegimens": [*_metformin_label_regimens(), phase_label]})
    dim = out["dimensions"]["frequency"]
    if scope in ("initial", "other-population", "false-condition"):
        expected = cr.VERDICT_MISMATCH
    elif scope == "unresolved-condition" and expected == cr.VERDICT_MATCH:
        expected = cr.VERDICT_UNCLEAR

    assert dim["verdict"] == expected
    assert out["labelComparisonGuidance"]["frequency"]["status"] == expected
    if scope in ("unspecified-phase", "same-phase", "true-condition") and expected == cr.VERDICT_UNCLEAR:
        assert phase_label["sourceQuote"] in dim["sourceQuotes"]
        assert any(
            entry["regimenId"] == phase_label["id"] and entry["verdict"] == cr.VERDICT_UNCLEAR
            for entry in dim["comparedRegimens"]
        )
        assert out["dimensions"]["dailyAmount"]["verdict"] != cr.VERDICT_WITHIN_RANGE_DIFF_SCHEDULE
        assert out["coupledRegimenMatch"]["matched"] is False
    if scope == "true-condition":
        expected_daily = cr.VERDICT_WITHIN_RANGE_DIFF_SCHEDULE if expected == cr.VERDICT_MISMATCH else cr.VERDICT_MATCH
        assert out["dimensions"]["dailyAmount"]["verdict"] == expected_daily


def test_F4_positive_control_500mg_bid_matches_every_dimension():
    """Positive control: 500 mg twice daily vs label 500 mg twice daily matches on every dimension."""
    payload = {
        "ordered": {
            "singleDose": {"amount": 500, "unit": "mg"},
            "frequency": {"timesPerDay": 2},
            "route": "oral",
            "duration": {"amount": 6, "unit": "months"},
            "population": "adult",
            "phase": "initial",
        },
        "labelRegimens": [
            {
                "id": "adult-initial-bid",
                "evidenceId": "nmpa-label-1",
                "jurisdiction": "China (NMPA)",
                "population": "adult",
                "phase": "initial",
                "sourceQuote": "Adult initial 500 mg twice daily orally for 6 months; max 2,550 mg/day.",
                "singleDose": {"amount": 500, "unit": "mg"},
                "frequency": {"timesPerDay": 2},
                "maxDailyDose": {"amount": 2550, "unit": "mg"},
                "route": "oral",
                "duration": {"amount": 6, "unit": "months"},
            }
        ],
    }
    out = cr.compare_regimen(payload)
    for dim in cr.DIMENSIONS:
        assert out["dimensions"][dim]["verdict"] == cr.VERDICT_MATCH, (dim, out["dimensions"][dim])
    assert out["coupledRegimenMatch"]["matched"] is True
    assert out["coupledRegimenMatch"]["matchedRegimenIds"] == ["adult-initial-bid"]
    for axis in ("dose", "frequency", "route", "duration"):
        assert out["labelComparisonGuidance"][axis]["status"] == "match", axis

    # Equivalent units (0.5 g q12h PO for 0.5 years vs 500 mg BID oral for 6 months, max 2.55 g/day)
    payload_converted = {
        "ordered": {
            "singleDose": {"amount": 0.5, "unit": "g"},
            "frequency": {"interval": 12, "intervalUnit": "hours"},
            "route": "PO",
            "duration": {"amount": 0.5, "unit": "years"},
            "population": "adult",
            "phase": "initial",
        },
        "labelRegimens": [
            {
                "id": "adult-initial-bid",
                "evidenceId": "nmpa-label-1",
                "population": "adult",
                "phase": "initial",
                "sourceQuote": "500 mg twice daily orally for 6 months; max 2.55 g/day.",
                "singleDose": {"amount": 500000, "unit": "\u00b5g"},
                "frequency": {"timesPerDay": 2},
                "maxDailyDose": {"amount": 2.55, "unit": "g"},
                "route": "oral",
                "duration": {"amount": 6, "unit": "months"},
            }
        ],
    }
    out_conv = cr.compare_regimen(payload_converted)
    for dim in cr.DIMENSIONS:
        assert out_conv["dimensions"][dim]["verdict"] == cr.VERDICT_MATCH, (dim, out_conv["dimensions"][dim])


# ---- Property tests: frequency vs daily amount -------------------------------------------------


@SETTINGS
@given(
    label_single=st.integers(min_value=50, max_value=2000),
    label_freq=st.integers(min_value=1, max_value=6),
    ord_freq=st.integers(min_value=1, max_value=6),
    unit=st.sampled_from(("mg", "g", "ug", "\u00b5g")),
)
@example(label_single=500, label_freq=2, ord_freq=1, unit="mg")  # 1000 mg QD vs 500 mg BID
@example(label_single=500, label_freq=2, ord_freq=4, unit="mg")  # 250 mg QID vs 500 mg BID
@example(label_single=750, label_freq=2, ord_freq=3, unit="mg")  # 500 mg TID vs 750 mg BID
def test_F4_equal_daily_amount_different_frequency_never_matches_frequency(
    label_single: int, label_freq: int, ord_freq: int, unit: str
):
    """Equal daily amount under a different schedule is never 'match' on frequency or dailyAmount."""
    assume(ord_freq != label_freq)
    total = label_single * label_freq
    # Pick exact terminating single dose (in mg -> scale by ord_freq if needed)
    assume((total * 100) % ord_freq == 0)
    ord_single = (total * 100 // ord_freq) / 100.0
    payload = {
        "ordered": {
            "singleDose": {"amount": ord_single, "unit": unit},
            "frequency": {"timesPerDay": ord_freq},
            "route": "oral",
            "population": "adult",
        },
        "labelRegimens": [
            {
                "id": "lbl-1",
                "population": "adult",
                "sourceQuote": f"{label_single} {unit} x {label_freq}/day",
                "singleDose": {"amount": label_single, "unit": unit},
                "frequency": {"timesPerDay": label_freq},
                "route": "oral",
            }
        ],
    }
    out = cr.compare_regimen(payload)
    assert out["dimensions"]["frequency"]["verdict"] == cr.VERDICT_MISMATCH
    assert out["dimensions"]["dailyAmount"]["verdict"] == cr.VERDICT_WITHIN_RANGE_DIFF_SCHEDULE
    assert out["dimensions"]["singleDose"]["verdict"] == cr.VERDICT_MISMATCH
    assert out["coupledRegimenMatch"]["matched"] is False
    assert out["labelComparisonGuidance"]["frequency"]["status"] == "mismatch"
    assert out["labelComparisonGuidance"]["dose"]["status"] == "mismatch"


@SETTINGS
@given(
    ord_single=st.integers(min_value=100, max_value=1000),
    ord_freq=st.integers(min_value=1, max_value=6),
    label_freq=st.integers(min_value=1, max_value=6),
    lo_margin=st.integers(min_value=0, max_value=500),
    hi_margin=st.integers(min_value=0, max_value=1500),
)
@example(ord_single=500, ord_freq=3, label_freq=2, lo_margin=500, hi_margin=1050)
def test_F4_daily_amount_within_range_different_frequency_never_matches_frequency(
    ord_single: int, ord_freq: int, label_freq: int, lo_margin: int, hi_margin: int
):
    """A daily amount inside a labelled daily range never grants a frequency match when schedule differs."""
    assume(ord_freq != label_freq)
    daily = ord_single * ord_freq
    lo = max(1, daily - lo_margin)
    hi = daily + hi_margin
    payload = {
        "ordered": {
            "singleDose": {"amount": ord_single, "unit": "mg"},
            "frequency": {"timesPerDay": ord_freq},
            "route": "oral",
            "population": "adult",
        },
        "labelRegimens": [
            {
                "id": "lbl-range",
                "population": "adult",
                "sourceQuote": f"{lo}-{hi} mg/day given {label_freq} times daily",
                "dailyDose": {"min": lo, "max": hi, "unit": "mg"},
                "frequency": {"timesPerDay": label_freq},
                "maxDailyDose": {"amount": hi, "unit": "mg"},
                "route": "oral",
            }
        ],
    }
    out = cr.compare_regimen(payload)
    assert out["dimensions"]["frequency"]["verdict"] == cr.VERDICT_MISMATCH
    assert out["dimensions"]["dailyAmount"]["verdict"] == cr.VERDICT_WITHIN_RANGE_DIFF_SCHEDULE
    assert out["dimensions"]["maximum"]["verdict"] == cr.VERDICT_MATCH
    assert out["labelComparisonGuidance"]["frequency"]["status"] == "mismatch"
    assert out["labelComparisonGuidance"]["dose"]["status"] != "match"


# ---- Property tests: unit and interval conversions ---------------------------------------------


@SETTINGS
@given(
    amount=st.fractions(min_value=Fraction(1, 1000), max_value=Fraction(100000, 1), max_denominator=1000),
    family=st.sampled_from((MASS_UNITS, VOLUME_UNITS, MOLAR_UNITS, ACTIVITY_UNITS, MASS_PER_KG_UNITS)),
    data=st.data(),
)
@example(amount=Fraction(500), family=MASS_UNITS, data=None)
def test_F4_unit_conversions_round_trip_exactly(amount: Fraction, family: tuple[str, ...], data):
    """Unit conversions within every supported family round-trip with zero rational drift."""
    if data is None:
        u1, u2 = "mg", "\u00b5g"
    else:
        u1 = data.draw(st.sampled_from(family))
        u2 = data.draw(st.sampled_from(family))
    converted = cr.convert_quantity(amount, u1, u2)
    back = cr.convert_quantity(converted, u2, u1)
    assert back == amount


@SETTINGS
@given(
    interval=st.fractions(min_value=Fraction(1, 4), max_value=Fraction(168, 1), max_denominator=12),
    unit=st.sampled_from(INTERVAL_UNITS),
)
@example(interval=Fraction(8), unit="hours")   # q8h <-> 3/day
@example(interval=Fraction(12), unit="hours")  # q12h <-> 2/day
@example(interval=Fraction(1), unit="weeks")   # weekly <-> 1/7 per day
def test_F4_interval_and_times_per_day_round_trip(interval: Fraction, unit: str):
    """Interval <-> timesPerDay conversions round-trip exactly in rational arithmetic."""
    tpd = cr.interval_to_times_per_day(interval, unit)
    assert tpd > 0
    back = cr.times_per_day_to_interval(tpd, unit)
    assert back == interval


@SETTINGS
@given(
    amount=st.fractions(min_value=Fraction(1, 2), max_value=Fraction(365, 1), max_denominator=12),
    family=st.sampled_from((DURATION_DAY_UNITS, DURATION_MONTH_UNITS)),
    data=st.data(),
)
def test_F4_duration_conversions_round_trip_within_exact_families(amount: Fraction, family: tuple[str, ...], data):
    u1 = data.draw(st.sampled_from(family))
    u2 = data.draw(st.sampled_from(family))
    converted = cr.convert_duration(amount, u1, u2)
    assert cr.convert_duration(converted, u2, u1) == amount


@SETTINGS
@given(
    amount=st.integers(min_value=1, max_value=1000),
    pair=st.sampled_from((
        ("mg", "mL"),
        ("mg", "mg/kg"),
        ("mg", "IU"),
        ("mL", "mmol"),
        ("tablet", "mg"),
        ("puff", "ug"),
    )),
)
def test_F4_incompatible_units_refuse_conversion_and_yield_unclear(amount: int, pair: tuple[str, str]):
    """Incompatible or unknown unit pairs raise UnitConversionError and yield 'unclear'."""
    u_ord, u_lbl = pair
    with pytest.raises(cr.UnitConversionError):
        cr.convert_quantity(amount, u_ord, u_lbl)

    out = cr.compare_regimen({
        "ordered": {
            "singleDose": {"amount": amount, "unit": u_ord},
            "frequency": {"timesPerDay": 2},
            "route": "oral",
        },
        "labelRegimens": [
            {
                "id": "lbl-incompat",
                "sourceQuote": f"{amount} {u_lbl} twice daily",
                "singleDose": {"amount": amount, "unit": u_lbl},
                "frequency": {"timesPerDay": 2},
                "maxDailyDose": {"amount": amount * 4, "unit": u_lbl},
                "route": "oral",
            }
        ],
    })
    assert out["dimensions"]["singleDose"]["verdict"] == cr.VERDICT_UNCLEAR
    assert out["dimensions"]["dailyAmount"]["verdict"] == cr.VERDICT_UNCLEAR
    assert out["dimensions"]["maximum"]["verdict"] == cr.VERDICT_UNCLEAR
    # Independent dimensions with valid values still evaluate cleanly
    assert out["dimensions"]["frequency"]["verdict"] == cr.VERDICT_MATCH
    assert out["dimensions"]["route"]["verdict"] == cr.VERDICT_MATCH
    assert out["labelComparisonGuidance"]["dose"]["status"] == "unclear"


# ---- Property tests: missing values and maximum bounds -----------------------------------------


@SETTINGS
@given(
    drop_ordered=st.sets(st.sampled_from(("singleDose", "frequency", "route", "duration")), min_size=1),
    drop_label=st.sets(st.sampled_from(("singleDose", "frequency", "maxDailyDose", "route", "duration"))),
)
@example(drop_ordered={"frequency"}, drop_label=set())
@example(drop_ordered={"duration"}, drop_label={"maxDailyDose"})
def test_F4_missing_values_give_unclear(drop_ordered: set[str], drop_label: set[str]):
    """Missing values on either side always yield 'unclear' on affected dimensions, never guessed."""
    ordered = {
        "singleDose": {"amount": 500, "unit": "mg"},
        "frequency": {"timesPerDay": 2},
        "route": "oral",
        "duration": {"amount": 6, "unit": "months"},
        "population": "adult",
    }
    label = {
        "id": "lbl-1",
        "population": "adult",
        "sourceQuote": "500 mg twice daily orally for 6 months; max 2,550 mg/day.",
        "singleDose": {"amount": 500, "unit": "mg"},
        "frequency": {"timesPerDay": 2},
        "maxDailyDose": {"amount": 2550, "unit": "mg"},
        "route": "oral",
        "duration": {"amount": 6, "unit": "months"},
    }
    for k in drop_ordered:
        ordered.pop(k, None)
    for k in drop_label:
        label.pop(k, None)

    out = cr.compare_regimen({"ordered": ordered, "labelRegimens": [label]})
    dims = out["dimensions"]

    if "singleDose" in drop_ordered or "singleDose" in drop_label:
        assert dims["singleDose"]["verdict"] == cr.VERDICT_UNCLEAR
    else:
        assert dims["singleDose"]["verdict"] == cr.VERDICT_MATCH

    if "frequency" in drop_ordered or "frequency" in drop_label:
        assert dims["frequency"]["verdict"] == cr.VERDICT_UNCLEAR
    else:
        assert dims["frequency"]["verdict"] == cr.VERDICT_MATCH

    ordered_daily_missing = "singleDose" in drop_ordered or "frequency" in drop_ordered
    label_daily_missing = "singleDose" in drop_label or "frequency" in drop_label
    if ordered_daily_missing or label_daily_missing:
        assert dims["dailyAmount"]["verdict"] == cr.VERDICT_UNCLEAR
    else:
        assert dims["dailyAmount"]["verdict"] == cr.VERDICT_MATCH

    if ordered_daily_missing or "maxDailyDose" in drop_label:
        assert dims["maximum"]["verdict"] == cr.VERDICT_UNCLEAR
    else:
        assert dims["maximum"]["verdict"] == cr.VERDICT_MATCH

    if "route" in drop_ordered or "route" in drop_label:
        assert dims["route"]["verdict"] == cr.VERDICT_UNCLEAR
    else:
        assert dims["route"]["verdict"] == cr.VERDICT_MATCH

    if "duration" in drop_ordered or "duration" in drop_label:
        assert dims["duration"]["verdict"] == cr.VERDICT_UNCLEAR
    else:
        assert dims["duration"]["verdict"] == cr.VERDICT_MATCH


@SETTINGS
@given(
    single=st.integers(min_value=100, max_value=2000),
    freq=st.integers(min_value=1, max_value=4),
    max_daily=st.integers(min_value=200, max_value=4000),
)
@example(single=1000, freq=3, max_daily=2550)
@example(single=500, freq=2, max_daily=2550)
def test_F4_maximum_verdict_follows_exact_inequality(single: int, freq: int, max_daily: int):
    daily = single * freq
    out = cr.compare_regimen({
        "ordered": {
            "singleDose": {"amount": single, "unit": "mg"},
            "frequency": {"timesPerDay": freq},
        },
        "labelRegimens": [
            {
                "id": "lbl-max",
                "phase": "maximum",
                "sourceQuote": f"Max {max_daily} mg/day",
                "maxDailyDose": {"amount": max_daily, "unit": "mg"},
            }
        ],
    })
    expected = cr.VERDICT_MATCH if daily <= max_daily else cr.VERDICT_MISMATCH
    assert out["dimensions"]["maximum"]["verdict"] == expected
    if daily > max_daily:
        assert out["labelComparisonGuidance"]["dose"]["status"] == "mismatch"


def test_F4_duration_calendar_bounds_and_population_isolation():
    # 6 months ([168, 186] days) vs max 14 days -> strictly outside -> mismatch
    out_exceed = cr.compare_regimen({
        "ordered": {"duration": {"amount": 6, "unit": "months"}},
        "labelRegimens": [
            {"id": "lbl-short", "sourceQuote": "Up to 14 days", "duration": {"max": 14, "unit": "days"}}
        ],
    })
    assert out_exceed["dimensions"]["duration"]["verdict"] == cr.VERDICT_MISMATCH

    # 1 month ([28, 31] days) vs exact 30 days -> calendar boundary overlap -> unclear
    out_overlap = cr.compare_regimen({
        "ordered": {"duration": {"amount": 1, "unit": "months"}},
        "labelRegimens": [
            {"id": "lbl-30d", "sourceQuote": "30 days", "duration": {"amount": 30, "unit": "days"}}
        ],
    })
    assert out_overlap["dimensions"]["duration"]["verdict"] == cr.VERDICT_UNCLEAR

    # Population mismatch: adult order against pediatric-only label -> unclear (never false match)
    out_pop = cr.compare_regimen({
        "ordered": {
            "singleDose": {"amount": 500, "unit": "mg"},
            "frequency": {"timesPerDay": 2},
            "population": "adult",
        },
        "labelRegimens": [
            {
                "id": "lbl-ped",
                "population": "pediatric",
                "sourceQuote": "Pediatric 500 mg twice daily",
                "singleDose": {"amount": 500, "unit": "mg"},
                "frequency": {"timesPerDay": 2},
            }
        ],
    })
    for dim in cr.DIMENSIONS:
        assert out_pop["dimensions"][dim]["verdict"] == cr.VERDICT_UNCLEAR

    # Contradictory ordered dailyDose vs singleDose * frequency -> unclear with warning
    out_contradict = cr.compare_regimen({
        "ordered": {
            "singleDose": {"amount": 500, "unit": "mg"},
            "frequency": {"timesPerDay": 3},
            "dailyDose": {"amount": 1000, "unit": "mg"},
        },
        "labelRegimens": _metformin_label_regimens(),
    })
    assert out_contradict["dimensions"]["dailyAmount"]["verdict"] == cr.VERDICT_UNCLEAR
    assert out_contradict["warnings"]


def test_F4_cli_writes_work_file_matching_stdout(tmp_path: Path):
    inp = tmp_path / "regimen-input.json"
    out_file = tmp_path / "regimen-comparison.json"
    payload = {
        "ordered": {
            "singleDose": {"amount": 500, "unit": "mg"},
            "frequency": {"timesPerDay": 3},
            "route": "oral",
            "duration": {"amount": 6, "unit": "months"},
            "population": "adult",
        },
        "labelRegimens": _metformin_label_regimens(),
    }
    inp.write_text(json.dumps(payload), encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, str(SCRIPTS / "compare_regimen.py"), "--input", str(inp), "--output", str(out_file)],
        capture_output=True,
        text=True,
        check=True,
    )
    stdout_data = json.loads(proc.stdout)
    file_data = json.loads(out_file.read_text(encoding="utf-8"))
    assert stdout_data == file_data
    assert file_data["dimensions"]["frequency"]["verdict"] == cr.VERDICT_MISMATCH
    assert file_data["dimensions"]["dailyAmount"]["verdict"] == cr.VERDICT_WITHIN_RANGE_DIFF_SCHEDULE
