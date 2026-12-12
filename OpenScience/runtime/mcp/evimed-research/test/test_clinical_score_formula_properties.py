"""Property tests for the multi-step clinical formulas (audit 1210, lane mcp).

For each formula: the result's range, the direction it moves in each input the
formula's source states, units handled explicitly (a value in another unit
gives the same result; a missing or foreign unit is refused), and inputs
outside the plausible domain declined with the reason and never clamped.
"""

import math
import pathlib
import sys
import unittest

from hypothesis import assume, example, given, settings, strategies as st

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import clinical_score_formulas as formulas
import clinical_scores
from clinical_score_kit import INPUT_INVALID, NOT_APPLICABLE, OUT_OF_RANGE, UNIT_INVALID, ScoreError


SETTINGS = settings(max_examples=200, deadline=None)
EPSILON = 1e-9


def q(value, unit):
    return {"value": value, "unit": unit}


def compute(score_id, inputs, version=None):
    """(value, unit) of one calculation, from the unrounded figure when the score carries one; ScoreError when declined."""
    request = {"action": "compute", "id": score_id, "inputs": inputs}
    if version:
        request["version"] = version
    result = clinical_scores.call(request)["data"]["result"]
    return result.get("unrounded", result["value"]), result["unit"]


def reported(score_id, inputs, version=None):
    """The value the tool reports (rounded and bounded as the source says), not the unrounded figure."""
    request = {"action": "compute", "id": score_id, "inputs": inputs, **({"version": version} if version else {})}
    return clinical_scores.call(request)["data"]["result"]["value"]


def value_or_none(score_id, inputs, version=None):
    try:
        return compute(score_id, inputs, version)[0]
    except ScoreError as error:
        assume(error.code in (NOT_APPLICABLE,))
        return None


def floats(low, high):
    return st.floats(min_value=low, max_value=high, allow_nan=False, allow_infinity=False)


def non_decreasing(first, second):
    return second >= first - EPSILON * max(1.0, abs(first))


def non_increasing(first, second):
    return second <= first + EPSILON * max(1.0, abs(first))


# One valid baseline per formula, in canonical units; every Num item of it is tested at both edges of its plausible range.
BASELINES = {
    "bmi": {"weight": q(70, "kg"), "height": q(170, "cm")},
    "bsa": {"weight": q(70, "kg"), "height": q(170, "cm")},
    "ckd_epi_2021": {"creatinine": q(1.0, "mg/dL"), "age": q(50, "years"), "sex": "male"},
    "ckd_epi_2009": {"creatinine": q(1.0, "mg/dL"), "age": q(50, "years"), "sex": "male", "black_race": False},
    "mdrd": {"creatinine": q(1.0, "mg/dL"), "age": q(50, "years"), "sex": "male", "black_race": False},
    "cockcroft_gault": {"age": q(50, "years"), "weight": q(70, "kg"), "creatinine": q(1.0, "mg/dL"), "sex": "male"},
    "ideal_body_weight": {"height": q(170, "cm"), "sex": "male"},
    "mean_arterial_pressure": {"systolic": q(120, "mmHg"), "diastolic": q(80, "mmHg")},
    "qtc": {"qt_interval": q(400, "ms"), "heart_rate": q(70, "/min")},
    "meld": {"creatinine": q(1.5, "mg/dL"), "bilirubin": q(2.0, "mg/dL"), "inr": q(1.5, "ratio"), "dialysis": False},
    "fib4": {"age": q(50, "years"), "ast": q(40, "U/L"), "alt": q(35, "U/L"), "platelets": q(200, "10^9/L")},
    "homa_ir": {"glucose": q(90, "mg/dL"), "insulin": q(10, "uIU/mL")},
    "corrected_calcium": {"calcium": q(9.0, "mg/dL"), "albumin": q(3.5, "g/dL")},
    "serum_osmolality": {"sodium": q(140, "mmol/L"), "glucose": q(100, "mg/dL"), "urea_nitrogen": q(14, "mg/dL")},
    "anion_gap": {"sodium": q(140, "mmol/L"), "chloride": q(104, "mmol/L"), "bicarbonate": q(24, "mmol/L")},
    "sodium_correction_hyperglycemia": {"sodium": q(135, "mmol/L"), "glucose": q(300, "mg/dL")},
}


class DeclinedOutsideThePlausibleDomain(unittest.TestCase):
    """Out-of-range inputs are refused with a reason; the value is never clamped into range and calculated."""

    def test_every_numeric_input_of_every_baseline_is_declined_outside_its_range(self):
        checked = 0
        for score_id, baseline in BASELINES.items():
            scale = clinical_scores.SCALES[score_id]
            items = scale.items if isinstance(scale.items, dict) else {item.id: item for item in scale.items}
            for item_id, raw in baseline.items():
                item = items[item_id]
                if not hasattr(item, "lo") or item.lo is None or item.hi is None or not isinstance(raw, dict):
                    continue
                for outside in (item.hi * 1.01 + 1, item.lo - 1e-6 if item.lo > 0 else -1):
                    with self.subTest(score=score_id, item=item_id, value=outside):
                        with self.assertRaises(ScoreError) as raised:
                            compute(score_id, {**baseline, item_id: q(outside, raw["unit"])})
                        self.assertIn(raised.exception.code, (OUT_OF_RANGE, INPUT_INVALID))
                        self.assertIn(item_id, str(raised.exception))
                        checked += 1
        self.assertGreater(checked, 25)

    @SETTINGS
    @given(st.sampled_from(sorted(BASELINES)), st.sampled_from(("furlongs", "stone", "", "kg/kg", "mg/dL/dL")))
    @example("bmi", "stone")
    def test_a_foreign_unit_is_refused_and_never_read_as_the_canonical_one(self, score_id, unit):
        baseline = BASELINES[score_id]
        item_id = next(key for key, raw in baseline.items() if isinstance(raw, dict))
        with self.assertRaises(ScoreError) as raised:
            compute(score_id, {**baseline, item_id: q(baseline[item_id]["value"], unit)})
        self.assertIn(raised.exception.code, (UNIT_INVALID, INPUT_INVALID))

    @SETTINGS
    @given(floats(20, 200))
    @example(70.0)
    def test_weight_in_pounds_is_the_same_weight_in_kilograms(self, kilograms):
        pounds = kilograms / 0.45359237
        in_kg, _ = compute("bmi", {"weight": q(kilograms, "kg"), "height": q(170, "cm")})
        in_lb, _ = compute("bmi", {"weight": q(pounds, "lb"), "height": q(170, "cm")})
        self.assertTrue(math.isclose(in_kg, in_lb, rel_tol=1e-6))

    @SETTINGS
    @given(floats(0.4, 6.0))
    def test_creatinine_in_micromoles_is_the_same_creatinine_in_milligrams(self, mg_dl):
        base = {"age": q(50, "years"), "sex": "female"}
        in_mg, _ = compute("ckd_epi_2021", {**base, "creatinine": q(mg_dl, "mg/dL")})
        in_umol, _ = compute("ckd_epi_2021", {**base, "creatinine": q(mg_dl * 88.4, "umol/L")})
        self.assertTrue(math.isclose(in_mg, in_umol, rel_tol=1e-6))


class RenalFunction(unittest.TestCase):
    @SETTINGS
    @given(floats(0.3, 8.0), floats(0.3, 8.0), floats(18, 100), floats(18, 100), st.sampled_from(("male", "female")),
           st.sampled_from(("ckd_epi_2021", "ckd_epi_2009", "mdrd")))
    @example(1.0, 1.1, 50.0, 50.0, "male", "ckd_epi_2021")
    def test_egfr_is_positive_and_falls_with_creatinine_and_with_age(self, scr_low, scr_high, age_low, age_high, sex, score_id):
        extra = {"black_race": False} if score_id != "ckd_epi_2021" else {}
        scr_low, scr_high = sorted((scr_low, scr_high))
        age_low, age_high = sorted((age_low, age_high))
        at = lambda scr, age: value_or_none(score_id, {"creatinine": q(scr, "mg/dL"), "age": q(age, "years"), "sex": sex, **extra})
        low, high = at(scr_low, 50), at(scr_high, 50)
        self.assertTrue(low > 0 and high > 0 and math.isfinite(low) and math.isfinite(high))
        self.assertTrue(non_increasing(low, high), "eGFR must not rise with creatinine")
        young, old = at(1.0, age_low), at(1.0, age_high)
        self.assertTrue(non_increasing(young, old), "eGFR must not rise with age")

    @SETTINGS
    @given(floats(0.3, 6.0), floats(0.3, 6.0), floats(20, 150), floats(20, 150), floats(18, 100), floats(18, 100),
           st.sampled_from(("male", "female")))
    def test_cockcroft_gault_falls_with_creatinine_and_age_and_rises_with_weight(self, s1, s2, w1, w2, a1, a2, sex):
        s1, s2, w1, w2, a1, a2 = sorted((s1, s2)) + sorted((w1, w2)) + sorted((a1, a2))
        at = lambda scr, weight, age: value_or_none("cockcroft_gault", {
            "creatinine": q(scr, "mg/dL"), "weight": q(weight, "kg"), "age": q(age, "years"), "sex": sex,
        }, "actual_weight")
        self.assertTrue(non_increasing(at(s1, 70, 50), at(s2, 70, 50)))
        self.assertTrue(non_increasing(at(1, 70, a1), at(1, 70, a2)))
        self.assertTrue(non_decreasing(at(1, w1, 50), at(1, w2, 50)))


class BodySize(unittest.TestCase):
    @SETTINGS
    @given(floats(2, 400), floats(2, 400), floats(50, 230), floats(50, 230))
    @example(70.0, 71.0, 170.0, 171.0)
    def test_bmi_and_bsa_are_positive_rise_with_weight_and_height_and_bmi_falls_with_height(self, w1, w2, h1, h2):
        w1, w2, h1, h2 = sorted((w1, w2)) + sorted((h1, h2))
        at = lambda weight, height, score="bmi", version=None: compute(score, {"weight": q(weight, "kg"), "height": q(height, "cm")}, version)[0]
        self.assertTrue(at(w1, 170) > 0 and non_decreasing(at(w1, 170), at(w2, 170)))
        self.assertTrue(non_increasing(at(70, h1), at(70, h2)), "BMI falls as height rises")
        for version in ("mosteller", "dubois", "haycock"):
            self.assertTrue(at(w1, 170, "bsa", version) > 0)
            self.assertTrue(non_decreasing(at(w1, 170, "bsa", version), at(w2, 170, "bsa", version)), version)
            self.assertTrue(non_decreasing(at(70, h1, "bsa", version), at(70, h2, "bsa", version)), version)

    @SETTINGS
    @given(floats(100, 230), floats(100, 230), st.sampled_from(("male", "female")), st.sampled_from(("devine", "robinson", "miller")))
    def test_ideal_body_weight_rises_with_height(self, h1, h2, sex, version):
        h1, h2 = sorted((h1, h2))
        at = lambda height: value_or_none("ideal_body_weight", {"height": q(height, "cm"), "sex": sex}, version)
        low, high = at(h1), at(h2)
        if low is not None and high is not None:
            self.assertTrue(non_decreasing(low, high))


class Hemodynamics(unittest.TestCase):
    @SETTINGS
    @given(floats(30, 300), floats(15, 200), floats(15, 200))
    @example(120.0, 80.0, 90.0)
    def test_map_lies_between_diastolic_and_systolic_and_rises_with_each(self, systolic, d1, d2):
        assume(systolic > max(d1, d2))
        d1, d2 = sorted((d1, d2))
        for version in ("one_third", "meaney_0_412"):
            at = lambda s, d: compute("mean_arterial_pressure", {"systolic": q(s, "mmHg"), "diastolic": q(d, "mmHg")}, version)[0]
            value = at(systolic, d1)
            self.assertTrue(d1 - EPSILON <= value <= systolic + EPSILON, version)
            self.assertTrue(non_decreasing(value, at(systolic, d2)), version)
            self.assertTrue(non_decreasing(at(systolic, d1), at(systolic + 10, d1)), version)

    @SETTINGS
    @given(floats(250, 600), floats(250, 600), floats(40, 150))
    def test_qtc_is_positive_and_rises_with_the_measured_interval(self, q1, q2, rate):
        q1, q2 = sorted((q1, q2))
        for version in ("bazett", "fridericia", "framingham"):
            at = lambda qt: compute("qtc", {"qt_interval": q(qt, "ms"), "heart_rate": q(rate, "/min")}, version)[0]
            self.assertTrue(at(q1) > 0 and non_decreasing(at(q1), at(q2)), version)


class LiverAndMetabolic(unittest.TestCase):
    @SETTINGS
    @given(floats(0.3, 8), floats(0.3, 8), floats(0.3, 30), floats(0.3, 30), floats(0.8, 8), floats(0.8, 8))
    @example(1.0, 4.0, 1.0, 20.0, 1.0, 6.0)
    def test_meld_is_between_6_and_40_and_never_falls_when_a_lab_worsens(self, c1, c2, b1, b2, i1, i2):
        c1, c2, b1, b2, i1, i2 = sorted((c1, c2)) + sorted((b1, b2)) + sorted((i1, i2))
        inputs = lambda c, b, i: {"creatinine": q(c, "mg/dL"), "bilirubin": q(b, "mg/dL"), "inr": q(i, "ratio"), "dialysis": False}
        at = lambda c, b, i: compute("meld", inputs(c, b, i))[0]
        for args in ((c1, b1, i1), (c2, b2, i2)):
            self.assertTrue(6 <= reported("meld", inputs(*args)) <= 40, "OPTN MELD is bounded to 6..40")
        self.assertTrue(non_decreasing(at(c1, b1, i1), at(c2, b1, i1)))
        self.assertTrue(non_decreasing(at(c1, b1, i1), at(c1, b2, i1)))
        self.assertTrue(non_decreasing(at(c1, b1, i1), at(c1, b1, i2)))

    @SETTINGS
    @given(floats(20, 90), floats(20, 90), floats(10, 400), floats(10, 400), floats(20, 500), floats(20, 500))
    def test_fib4_rises_with_age_and_ast_and_falls_with_platelets(self, a1, a2, s1, s2, p1, p2):
        a1, a2, s1, s2, p1, p2 = sorted((a1, a2)) + sorted((s1, s2)) + sorted((p1, p2))
        at = lambda age, ast, plt: compute("fib4", {"age": q(age, "years"), "ast": q(ast, "U/L"), "alt": q(40, "U/L"), "platelets": q(plt, "10^9/L")}, "sterling_2006")[0]
        self.assertTrue(at(a1, 40, 200) > 0)
        self.assertTrue(non_decreasing(at(a1, 40, 200), at(a2, 40, 200)))
        self.assertTrue(non_decreasing(at(40, s1, 200), at(40, s2, 200)))
        self.assertTrue(non_increasing(at(40, 40, p1), at(40, 40, p2)))

    @SETTINGS
    @given(floats(40, 400), floats(40, 400), floats(1, 100), floats(1, 100))
    def test_homa_ir_is_positive_and_rises_with_glucose_and_insulin(self, g1, g2, i1, i2):
        g1, g2, i1, i2 = sorted((g1, g2)) + sorted((i1, i2))
        at = lambda g, i: compute("homa_ir", {"glucose": q(g, "mg/dL"), "insulin": q(i, "uIU/mL")})[0]
        self.assertTrue(at(g1, i1) > 0)
        self.assertTrue(non_decreasing(at(g1, i1), at(g2, i1)) and non_decreasing(at(g1, i1), at(g1, i2)))

    @SETTINGS
    @given(floats(5, 14), floats(1, 7), floats(1, 7))
    @example(9.0, 2.0, 4.0)
    def test_corrected_calcium_falls_as_albumin_rises_and_equals_total_at_albumin_4(self, calcium, a1, a2):
        a1, a2 = sorted((a1, a2))
        at = lambda albumin: compute("corrected_calcium", {"calcium": q(calcium, "mg/dL"), "albumin": q(albumin, "g/dL")})[0]
        self.assertTrue(non_increasing(at(a1), at(a2)))
        self.assertTrue(math.isclose(at(4.0), calcium, rel_tol=1e-9))

    @SETTINGS
    @given(floats(110, 170), floats(110, 170), floats(60, 600), floats(60, 600), floats(5, 100), floats(5, 100))
    def test_osmolality_rises_with_sodium_glucose_and_urea(self, n1, n2, g1, g2, u1, u2):
        n1, n2, g1, g2, u1, u2 = sorted((n1, n2)) + sorted((g1, g2)) + sorted((u1, u2))
        at = lambda n, g, u: compute("serum_osmolality", {"sodium": q(n, "mmol/L"), "glucose": q(g, "mg/dL"), "urea_nitrogen": q(u, "mg/dL")}, "smithline_gardner")[0]
        self.assertTrue(at(n1, g1, u1) > 0)
        self.assertTrue(non_decreasing(at(n1, g1, u1), at(n2, g1, u1)))
        self.assertTrue(non_decreasing(at(n1, g1, u1), at(n1, g2, u1)))
        self.assertTrue(non_decreasing(at(n1, g1, u1), at(n1, g1, u2)))

    @SETTINGS
    @given(floats(120, 160), floats(120, 160), floats(70, 120), floats(70, 120), floats(5, 40), floats(5, 40))
    def test_anion_gap_rises_with_sodium_and_falls_with_chloride_and_bicarbonate(self, n1, n2, c1, c2, h1, h2):
        n1, n2, c1, c2, h1, h2 = sorted((n1, n2)) + sorted((c1, c2)) + sorted((h1, h2))
        at = lambda n, c, h: compute("anion_gap", {"sodium": q(n, "mmol/L"), "chloride": q(c, "mmol/L"), "bicarbonate": q(h, "mmol/L")}, "without_potassium")[0]
        self.assertTrue(non_decreasing(at(n1, c1, h1), at(n2, c1, h1)))
        self.assertTrue(non_increasing(at(n1, c1, h1), at(n1, c2, h1)))
        self.assertTrue(non_increasing(at(n1, c1, h1), at(n1, c1, h2)))

    @SETTINGS
    @given(floats(100, 600), floats(100, 600), floats(120, 150))
    def test_corrected_sodium_never_falls_as_glucose_rises(self, g1, g2, sodium):
        g1, g2 = sorted((g1, g2))
        for version in ("katz_1_6", "hillier_2_4"):
            at = lambda g: compute("sodium_correction_hyperglycemia", {"sodium": q(sodium, "mmol/L"), "glucose": q(g, "mg/dL")}, version)[0]
            self.assertTrue(non_decreasing(at(g1), at(g2)), version)

    @SETTINGS
    @given(floats(100, 399), floats(100, 399), floats(20, 90), floats(50, 350))
    def test_friedewald_ldl_is_declined_at_triglycerides_of_400_or_more_and_never_clamped(self, total, tg, hdl, high_tg):
        assume(total > hdl)
        inputs = lambda t: {"total_cholesterol": q(total, "mg/dL"), "hdl_cholesterol": q(hdl, "mg/dL"), "triglycerides": q(t, "mg/dL")}
        try:
            value, _ = compute("ldl_friedewald", inputs(tg))
        except ScoreError as error:
            self.assertIn(error.code, (NOT_APPLICABLE, OUT_OF_RANGE, INPUT_INVALID))
        else:
            self.assertTrue(math.isfinite(value))
            self.assertTrue(math.isclose(value, total - hdl - tg / 5, rel_tol=1e-6, abs_tol=1e-6))
        with self.assertRaises(ScoreError) as raised:
            compute("ldl_friedewald", inputs(400 + abs(high_tg)))
        self.assertEqual(raised.exception.code, NOT_APPLICABLE)


class RemainingFormulas(unittest.TestCase):
    @SETTINGS
    @given(floats(1, 200), floats(1, 200), floats(120, 150), floats(10, 300), floats(0.5, 6))
    def test_fena_is_not_negative_and_rises_with_urine_sodium_and_falls_with_urine_creatinine(self, u1, u2, plasma_na, urine_cr, plasma_cr):
        u1, u2 = sorted((u1, u2))
        at = lambda una, ucr: compute("fena", {"urine_sodium": q(una, "mmol/L"), "plasma_sodium": q(plasma_na, "mmol/L"),
                                                "urine_creatinine": q(ucr, "mg/dL"), "plasma_creatinine": q(plasma_cr, "mg/dL")})[0]
        self.assertTrue(at(u1, urine_cr) >= 0)
        self.assertTrue(non_decreasing(at(u1, urine_cr), at(u2, urine_cr)))
        self.assertTrue(non_increasing(at(u1, urine_cr), at(u1, urine_cr + 10)))

    @SETTINGS
    @given(floats(3, 100), floats(3, 100))
    @example(10.0, 20.0)
    def test_maintenance_fluids_are_positive_and_never_fall_with_weight(self, w1, w2):
        w1, w2 = sorted((w1, w2))
        for version in ("hourly_4_2_1", "daily_100_50_20"):
            at = lambda weight: compute("maintenance_fluids", {"weight": q(weight, "kg")}, version)[0]
            self.assertTrue(at(w1) > 0 and non_decreasing(at(w1), at(w2)), version)

    @SETTINGS
    @given(floats(40, 200), floats(141, 200), floats(141, 200), st.sampled_from(("adult_male", "adult_female", "elderly_male", "elderly_female", "child")))
    def test_free_water_deficit_is_not_negative_above_normal_sodium_and_rises_with_sodium(self, weight, n1, n2, population):
        n1, n2 = sorted((n1, n2))
        at = lambda sodium: compute("free_water_deficit", {"weight": q(weight, "kg"), "sodium": q(sodium, "mmol/L"), "population": population}, "adrogue_madias")[0]
        self.assertTrue(at(n1) >= -EPSILON and non_decreasing(at(n1), at(n2)))

    @SETTINGS
    @given(floats(1, 1000), st.sampled_from(("prednisone", "prednisolone", "dexamethasone", "hydrocortisone", "methylprednisolone")),
           st.sampled_from(("prednisone", "dexamethasone", "hydrocortisone", "methylprednisolone")))
    def test_steroid_conversion_is_proportional_and_round_trips(self, dose, source, target):
        def convert(amount, frm, to):
            return compute("steroid_conversion", {"from_drug": frm, "dose": q(amount, "mg"), "to_drug": to}, "liu_2013")[0]
        there = convert(dose, source, target)
        self.assertTrue(there > 0)
        # the result is rounded to 2 decimals, so equalities hold to that rounding
        self.assertTrue(math.isclose(convert(dose * 2, source, target), 2 * there, abs_tol=0.011))
        self.assertTrue(math.isclose(convert(there, target, source), dose, rel_tol=0.01, abs_tol=0.05))

    @SETTINGS
    @given(floats(60, 250), floats(150, 200), floats(150, 200))
    def test_adjusted_body_weight_lies_between_ideal_and_actual_weight(self, weight, h1, h2):
        height = h1
        ideal = compute("ideal_body_weight", {"height": q(height, "cm"), "sex": "male"}, "devine")[0]
        adjusted = compute("adjusted_body_weight", {"weight": q(weight, "kg"), "height": q(height, "cm"), "sex": "male"}, "factor_0_4")[0]
        low, high = sorted((ideal, weight))
        self.assertTrue(low - 1e-6 <= adjusted <= high + 1e-6)


class UnversionedEgfrAliasesE13(unittest.TestCase):
    def test_E1_3_no_alias_or_name_is_claimed_by_two_scores(self):
        owners = {}
        for scale in clinical_scores.SCALES.values():
            for name in (scale.id, scale.name, *scale.aliases):
                key = name.lower().replace("-", "_").replace(" ", "_")
                owners.setdefault(key, set()).add(scale.id)
        shared = {key: ids for key, ids in owners.items() if len(ids) > 1}
        self.assertEqual(shared, {}, "a name that two scores claim is resolved by registry order")

    @SETTINGS
    @given(st.sampled_from(("egfr", "eGFR", "EGFR", "ckd-epi", "CKD EPI", "ckd_epi", "Ckd-Epi")), floats(0.4, 6.0), floats(18, 95),
           st.sampled_from(("male", "female")))
    @example("egfr", 1.0, 50.0, "male")
    def test_E1_3_an_unversioned_egfr_name_is_the_race_free_2021_equation(self, alias, creatinine, age, sex):
        inputs = {"creatinine": q(creatinine, "mg/dL"), "age": q(age, "years"), "sex": sex}
        by_alias = clinical_scores.call({"action": "compute", "id": alias, "inputs": inputs})["data"]
        direct = clinical_scores.call({"action": "compute", "id": "ckd_epi_2021", "inputs": inputs})["data"]
        self.assertEqual(by_alias["id"], "ckd_epi_2021")
        self.assertEqual(by_alias["result"], direct["result"])
        # the race-based 2009 equation takes a race input; the unversioned names never ask for one
        self.assertNotIn("black_race", {item["item"] for item in by_alias["items"]})
        with self.assertRaises(ScoreError):
            clinical_scores.call({"action": "compute", "id": alias, "inputs": {**inputs, "black_race": True}})


class EveryFormulaIsRegisteredWithItsSource(unittest.TestCase):
    def test_every_formula_scale_has_a_source_a_scope_and_a_default_version(self):
        self.assertGreater(len(formulas.SCALES), 25)
        for scale in formulas.SCALES:
            with self.subTest(scale=scale.id):
                self.assertTrue(scale.source and scale.scope)
                self.assertTrue(scale.versions)


if __name__ == "__main__":
    unittest.main()
