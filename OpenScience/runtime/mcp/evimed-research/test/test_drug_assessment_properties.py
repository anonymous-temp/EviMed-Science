"""Property tests for the drug-assessment compilers (audit 1210, lane mcp).

Each test name carries the register id it guards. The compilers are pure
functions of their arguments, so every property is a generator plus an
assertion; the original failing case of each finding is pinned with
@example.
"""

import importlib.util
import math
import pathlib
import unittest

from hypothesis import example, given, settings, strategies as st


ROOT = pathlib.Path(__file__).resolve().parents[1]


def load_server():
    spec = importlib.util.spec_from_file_location("evimed_research_drug_properties_test", ROOT / "server.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SERVER = load_server()


def source():
    # call_tool annotates the source it is given, so every call gets a fresh one.
    return {
        "id": "e1", "title": "Observed", "url": "https://evidence.test/e1", "source": "test",
        "retrievedAt": "2026-07-20T00:00:00Z", "evidenceAccess": "full_text",
    }


SELECTION_SCORED = ("effectiveness", "safety", "pharmaceutical_properties", "appropriateness")
COMPREHENSIVE_SCORED = ("effectiveness", "safety", "applicability", "innovation", "suitability", "accessibility")
SETTINGS = settings(max_examples=200, deadline=None)


def selection_row(candidate, domain, score=5, **extra):
    row = {
        "candidate": candidate, "domain": domain, "status": "favorable", "evidenceIds": ["e1"],
        "rationale": "Observed.", "score": score,
    }
    row.update(extra)
    return row


def rule_fields(version="p1"):
    return {
        "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better", "weight": 1,
        "scoreOrigin": "institutional_rubric", "ruleVersion": version,
    }


def compile_selection(rows, domains, **extra):
    return SERVER.call_tool("drug_selection_evaluation", {
        "action": "compile", "candidateDrugs": ["drug-a", "drug-b"], "indication": "observed",
        "selectionDomains": domains, "sourceInventory": [source()], "domainAssessments": rows, **extra,
    })


def compile_comprehensive(rows, domains, **extra):
    return SERVER.call_tool("comprehensive_drug_evaluation", {
        "action": "compile", "drug": "observed", "indication": "observed",
        "quantitativeScoringRequested": True, "evaluationDomains": domains,
        "sourceInventory": [source()], "domainAssessments": rows, **extra,
    })


scores = st.integers(min_value=0, max_value=10)
weights = st.integers(min_value=1, max_value=50)


class RubricAsDataW211(unittest.TestCase):
    @SETTINGS
    @given(
        st.lists(st.sampled_from(COMPREHENSIVE_SCORED), min_size=2, max_size=6, unique=True).flatmap(
            lambda domains: st.tuples(
                st.just(domains),
                st.lists(weights, min_size=len(domains), max_size=len(domains)),
                st.lists(scores, min_size=len(domains), max_size=len(domains)),
                st.sets(st.sampled_from(range(len(domains)))),
            )
        )
    )
    @example((["effectiveness", "safety"], [60, 40], [8, 6], {1}))
    def test_W2_11_composite_only_over_the_declared_rubric_domains(self, case):
        domains, domain_weights, domain_scores, dropped = case
        rubric = [
            {"domain": domain, "weight": weight, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}
            for domain, weight in zip(domains, domain_weights)
        ]
        rows = [
            {"domain": domain, "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.", "score": score}
            for index, (domain, score) in enumerate(zip(domains, domain_scores)) if index not in dropped
        ]
        if not rows:
            return
        result = compile_comprehensive(
            rows, domains, rubricDomains=rubric, scoringPolicyVersion="p1",
        )
        data = result["data"]
        self.assertEqual(data["rubric"]["domainCompleteness"], "checked_against_rubricDomains")
        # The domain-by-domain result is always delivered.
        self.assertEqual(len(data["domainAssessments"]), len(rows))
        missing = [domain for index, domain in enumerate(domains) if index in dropped]
        if missing:
            self.assertEqual(data["scoreStatus"], "withheld")
            self.assertIsNone(data["compositeScore"])
            reason = " ".join(data["scoreWithheldReasons"])
            for domain in missing:
                self.assertIn(domain, reason)
            self.assertIn("of the rubric weight", reason)
        else:
            self.assertEqual(data["scoreStatus"], "computed")
            expected = sum(w * s / 10 for w, s in zip(domain_weights, domain_scores)) / sum(domain_weights)
            self.assertTrue(math.isclose(data["compositeScore"]["normalizedScore"], expected, abs_tol=1e-7))
            self.assertTrue(0 <= data["compositeScore"]["normalizedScore"] <= 1)

    def test_W2_11_a_free_text_rubric_says_domain_completeness_could_not_be_checked(self):
        rows = [
            {"domain": domain, "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.", "score": 5,
             **{key: value for key, value in rule_fields().items()}}
            for domain in ("effectiveness", "safety")
        ]
        result = compile_comprehensive(
            rows, ["effectiveness", "safety"], scoringRubric="Hospital rubric.", scoringPolicyVersion="p1",
        )
        self.assertEqual(result["data"]["rubric"]["domainCompleteness"], "could_not_be_checked")
        self.assertEqual(result["data"]["scoreStatus"], "computed")

    def test_W2_11_a_row_rule_that_contradicts_the_rubric_withholds_that_score(self):
        rubric = [{"domain": "effectiveness", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
        rows = [{"domain": "effectiveness", "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.",
                 "score": 5, "weight": 7}]
        result = compile_comprehensive(rows, ["effectiveness"], rubricDomains=rubric, scoringPolicyVersion="p1")
        self.assertEqual(result["data"]["scoreStatus"], "withheld")
        self.assertIn("differs from rubricDomains", " ".join(result["data"]["scoreWithheldReasons"]))

    def test_W2_11_the_rubric_as_data_satisfies_the_requirements_gap(self):
        base = {"drug": "x", "indication": "y", "quantitativeScoringRequested": True}
        gaps = SERVER.call_tool("comprehensive_drug_evaluation", {"action": "requirements", **base})
        fields = {gap["field"] for gap in gaps["data"]["missingUserInputs"]}
        self.assertIn("scoringRubric", fields)
        rubric = [{"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
        gaps = SERVER.call_tool("comprehensive_drug_evaluation", {"action": "requirements", **base, "rubricDomains": rubric})
        fields = {gap["field"] for gap in gaps["data"]["missingUserInputs"]}
        self.assertNotIn("scoringRubric", fields)


class NoRankingWithoutARubricW212(unittest.TestCase):
    @SETTINGS
    @given(st.integers(0, 10), st.integers(0, 10), st.sampled_from(("favorable", "neutral", "unfavorable")))
    @example(8, 6, "favorable")
    def test_W2_12_no_ranking_without_a_supplied_rubric(self, a, b, status):
        rows = [
            selection_row(candidate, "effectiveness", score, status=status, **rule_fields("v0"))
            for candidate, score in (("drug-a", a), ("drug-b", b))
        ]
        result = compile_selection(rows, ["effectiveness"])
        self.assertIsNone(result["data"]["ranking"])
        self.assertFalse(result["data"]["crossCandidateOrdering"]["produced"])
        self.assertEqual(len(result["data"]["domainAssessments"]), 2)

    @SETTINGS
    @given(st.integers(0, 10), st.integers(0, 10), st.sampled_from(("higher_is_better", "lower_is_better")))
    def test_W2_12_with_a_rubric_the_order_follows_the_scores_and_direction(self, a, b, direction):
        rubric = [{"domain": "effectiveness", "weight": 2, "scaleMin": 0, "scaleMax": 10, "direction": direction}]
        rows = [selection_row(c, "effectiveness", s) for c, s in (("drug-a", a), ("drug-b", b))]
        result = compile_selection(rows, ["effectiveness"], rubricDomains=rubric, scoringPolicyVersion="p1")
        ranking = result["data"]["ranking"]
        self.assertIsNotNone(ranking, result["data"]["rankingWithheldReasons"])
        if a == b:
            self.assertIsNone(ranking["topCandidate"])
        else:
            a_wins = (a > b) == (direction == "higher_is_better")
            self.assertEqual(ranking["topCandidate"], "drug-a" if a_wins else "drug-b")


class ComparisonBasisD111(unittest.TestCase):
    def basis(self, comparator, endpoint, directness="indirect", group=None):
        value = {"comparator": comparator, "endpoint": endpoint, "directness": directness}
        if group:
            value["comparableGroup"] = group
        return value

    def test_D1_11_D4_1_rows_on_different_comparators_or_endpoints_are_not_ordered(self):
        rows = [
            selection_row("apixaban", "safety", 8, comparisonBasis=self.basis("warfarin", "major bleeding")),
            selection_row("rivaroxaban", "safety", 6, status="neutral",
                          comparisonBasis=self.basis("warfarin", "major + clinically relevant non-major bleeding")),
        ]
        rubric = [{"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
        result = compile_selection(rows, ["safety"], rubricDomains=rubric, scoringPolicyVersion="p1", candidateDrugs=["apixaban", "rivaroxaban"])
        data = result["data"]
        self.assertFalse(data["domainComparability"]["safety"]["comparable"])
        self.assertIsNone(data["ranking"])
        self.assertTrue(any("not comparable" in item for item in data["rankingWithheldReasons"]))
        self.assertTrue(all(row["comparable"] is False for row in data["comparisonTable"]))
        self.assertTrue(all(row["endpoint"] for row in data["comparisonTable"]))
        self.assertIn("Not comparable", data["comparisonTable"][0]["comparabilityNote"])
        self.assertEqual(len(data["domainAssessments"]), 2)

    def test_D1_11_the_same_comparator_and_endpoint_may_be_ordered_and_says_indirect(self):
        rows = [
            selection_row("apixaban", "safety", 8, comparisonBasis=self.basis("warfarin", "Major bleeding")),
            selection_row("rivaroxaban", "safety", 6, comparisonBasis=self.basis("Warfarin ", "major  bleeding")),
        ]
        rubric = [{"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
        result = compile_selection(rows, ["safety"], rubricDomains=rubric, scoringPolicyVersion="p1", candidateDrugs=["apixaban", "rivaroxaban"])
        self.assertEqual(result["data"]["domainComparability"]["safety"]["state"], "indirect_common_comparator")
        self.assertEqual(result["data"]["ranking"]["topCandidate"], "apixaban")

    @SETTINGS
    @given(st.sets(st.sampled_from(("a", "b", "c")), min_size=0, max_size=3),
           st.sampled_from(("favorable", "neutral", "unfavorable")))
    def test_D1_11_without_a_rubric_no_ordering_or_tally_is_produced_whatever_the_bases(self, bases, status):
        rows = [
            selection_row(candidate, "safety", 5, status=status,
                          **({"comparisonBasis": self.basis("c-" + candidate, "e-" + candidate)} if candidate in bases else {}))
            for candidate in ("drug-a", "drug-b")
        ]
        rows[0].pop("score")
        rows[1].pop("score")
        data = compile_selection(rows, ["safety"])["data"]
        self.assertIsNone(data["ranking"])
        self.assertFalse(data["crossCandidateOrdering"]["produced"])
        self.assertEqual(len(data["comparisonTable"]), 2)
        # A row that records no basis is labelled, never silently comparable.
        if len(bases) < 2:
            self.assertIsNone(data["domainComparability"]["safety"]["comparable"])

    def test_D1_11_a_declared_comparable_group_overrides_wording_differences(self):
        rows = [
            selection_row("apixaban", "safety", 8, comparisonBasis=self.basis("warfarin", "ISTH major bleeding", group="g1")),
            selection_row("rivaroxaban", "safety", 6, comparisonBasis=self.basis("VKA", "major haemorrhage (ISTH)", group="g1")),
        ]
        data = compile_selection(rows, ["safety"])["data"]
        self.assertTrue(data["domainComparability"]["safety"]["comparable"])


class ItemsAndSensitivityW213W214(unittest.TestCase):
    @SETTINGS
    @given(st.lists(st.tuples(st.integers(0, 5), st.integers(5, 10)), min_size=1, max_size=6))
    @example([(2, 5), (4, 5)])
    def test_W2_13_a_domain_score_is_the_sum_of_its_items_and_must_fill_the_scale(self, items):
        capacity = sum(maximum for _, maximum in items)
        points = sum(point for point, _ in items)
        rubric = [{"domain": "effectiveness", "weight": 1, "scaleMin": 0, "scaleMax": capacity, "direction": "higher_is_better"}]
        row_items = [{"itemId": "i%d" % index, "points": point, "maxPoints": maximum} for index, (point, maximum) in enumerate(items)]
        rows = [{"domain": "effectiveness", "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.", "items": row_items}]
        result = compile_comprehensive(rows, ["effectiveness"], rubricDomains=rubric, scoringPolicyVersion="p1")
        self.assertEqual(result["data"]["scoreStatus"], "computed", result["data"]["scoreWithheldReasons"])
        self.assertTrue(math.isclose(result["data"]["compositeScore"]["normalizedScore"], points / capacity, abs_tol=1e-7))
        # Items that do not fill the scale decline that calculation with the reason.
        wrong = [{**rubric[0], "scaleMax": capacity + 1}]
        result = compile_comprehensive(rows, ["effectiveness"], rubricDomains=wrong, scoringPolicyVersion="p1")
        self.assertEqual(result["data"]["scoreStatus"], "withheld")
        self.assertIn("maxPoints sum", " ".join(result["data"]["scoreWithheldReasons"]))

    @SETTINGS
    @given(st.lists(st.integers(0, 10), min_size=3, max_size=3), st.lists(st.integers(0, 10), min_size=3, max_size=3),
           st.lists(weights, min_size=3, max_size=3))
    @example([9, 9, 9], [1, 1, 1], [1, 1, 1])
    def test_W2_14_weight_perturbation_ranges_contain_the_base_rank(self, a_scores, b_scores, domain_weights):
        domains = ["effectiveness", "safety", "appropriateness"]
        rubric = [
            {"domain": d, "weight": w, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}
            for d, w in zip(domains, domain_weights)
        ]
        rows = [selection_row("drug-a", d, s) for d, s in zip(domains, a_scores)]
        rows += [selection_row("drug-b", d, s) for d, s in zip(domains, b_scores)]
        data = compile_selection(rows, domains, rubricDomains=rubric, scoringPolicyVersion="p1")["data"]
        ranking = data["ranking"]
        perturbation = ranking["weightPerturbation"]
        self.assertEqual(perturbation["runs"], 6)
        scores_by_candidate = {item["candidate"]: item["normalizedScore"] for item in ranking["ranking"]}
        for candidate, (best, worst) in perturbation["rankRange"].items():
            base = 1 + sum(1 for value in scores_by_candidate.values() if value > scores_by_candidate[candidate])
            self.assertLessEqual(best, base)
            self.assertGreaterEqual(worst, base)
        if sum(a_scores) > sum(b_scores) and all(x >= y for x, y in zip(a_scores, b_scores)):
            self.assertTrue(perturbation["topCandidateStable"])

    def test_W2_14_a_composite_score_reports_its_range_under_perturbation(self):
        rubric = [
            {"domain": "effectiveness", "weight": 3, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"},
            {"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"},
        ]
        rows = [{"domain": d, "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.", "score": s}
                for d, s in (("effectiveness", 9), ("safety", 3))]
        data = compile_comprehensive(rows, ["effectiveness", "safety"], rubricDomains=rubric, scoringPolicyVersion="p1")["data"]
        low, high = data["compositeScore"]["weightPerturbation"]["normalizedScoreRange"]
        self.assertLessEqual(low, data["compositeScore"]["normalizedScore"])
        self.assertGreaterEqual(high, data["compositeScore"]["normalizedScore"])
        self.assertLess(low, high)


class GuidanceEconomicsAndPricesW215W216D37(unittest.TestCase):
    @SETTINGS
    @given(st.sets(st.sampled_from(("safety", "effectiveness", "economics", "innovation", "suitability", "accessibility"))))
    @example({"safety", "effectiveness"})
    def test_W2_15a_missing_guidance_dimensions_are_a_gap_never_a_score(self, present):
        rows = [{"domain": d, "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed."}
                for d in sorted(present)] or [{"domain": "other", "status": "unclear", "evidenceIds": [], "rationale": "None."}]
        data = SERVER.call_tool("comprehensive_drug_evaluation", {
            "action": "compile", "drug": "x", "indication": "y", "sourceInventory": [source()], "domainAssessments": rows,
        })["data"]
        expected = sorted(set(("safety", "effectiveness", "economics", "innovation", "suitability", "accessibility")) - present)
        self.assertEqual(sorted(data["missingGuidanceDimensions"]), expected)
        self.assertEqual(data["scoreStatus"], "not_requested")

    def test_D3_7_economics_without_its_inputs_is_unresolved_and_lists_them(self):
        rows = [{"domain": "economics", "status": "mixed", "evidenceIds": ["e1"], "rationale": "Observed price."}]
        data = SERVER.call_tool("comprehensive_drug_evaluation", {
            "action": "compile", "drug": "x", "indication": "y", "sourceInventory": [source()], "domainAssessments": rows,
            "economicContext": {"currency": "CNY"},
        })["data"]
        self.assertEqual(data["economicsResolution"]["status"], "unresolved")
        self.assertIn("priceDate", data["economicsResolution"]["missingInputs"])

    @SETTINGS
    @given(st.sampled_from(("2025-01-01", "2026-03-01")), st.sampled_from(("per tablet", "per 28 days")))
    @example("2026-03-01", "per tablet")
    def test_W2_16_prices_on_different_dates_or_units_withhold_economic_comparability(self, date_b, unit_b):
        context = {"currency": "CNY", "priceDate": "2026-03-01", "dosageBasis": "20 mg daily", "treatmentDuration": "28 days",
                   "jurisdiction": "China", "perspective": "payer"}
        rubric = [{"domain": "economics", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "lower_is_better"}]
        rows = [selection_row(c, "economics", s) for c, s in (("drug-a", 4), ("drug-b", 6))]
        prices = [
            {"candidate": "drug-a", "price": 10, "unit": "per tablet", "date": "2026-03-01", "sourceType": "tender"},
            {"candidate": "drug-b", "price": 12, "unit": unit_b, "date": date_b, "sourceType": "tender"},
        ]
        data = compile_selection(rows, ["economics"], rubricDomains=rubric, scoringPolicyVersion="p1",
                                 economicContext=context, priceRows=prices)["data"]
        differs = date_b != "2026-03-01" or unit_b != "per tablet"
        self.assertEqual(data["ranking"] is None, differs)
        if differs:
            self.assertTrue(any("Economics is not comparable" in item for item in data["rankingWithheldReasons"]))


class LabelJurisdictionW217W218(unittest.TestCase):
    def compile(self, rows, jurisdiction):
        return SERVER.call_tool("offlabel_evidence_packet", {
            "action": "compile", "drug": "x", "proposedUse": "y", "jurisdiction": jurisdiction,
            "sourceInventory": [source()], "labelComparisons": rows,
        })

    def row(self, dimension, status, jurisdiction):
        return {"dimension": dimension, "status": status, "jurisdiction": jurisdiction, "evidenceIds": ["e1"], "rationale": "Observed."}

    @SETTINGS
    @given(st.sampled_from(("China (NMPA)", "NMPA", "中国", "cn", "China", "中華人民共和國".replace("中華人民共和國", "中国"))),
           st.sampled_from(("China (NMPA)", "nmpa", "中国", "CN")))
    @example("China (NMPA)", "中国")
    def test_W2_18a_one_jurisdiction_in_different_wordings_is_the_same_jurisdiction(self, requested, label_side):
        result = self.compile([self.row("indication", "match", label_side)], requested)
        self.assertNotEqual(result["status"], "error", result)
        self.assertEqual(result["data"]["jurisdiction"], requested)

    def test_W2_18a_a_different_jurisdiction_is_still_refused(self):
        result = self.compile([self.row("indication", "match", "United States (FDA)")], "中国")
        self.assertEqual(result["status"], "error")

    @SETTINGS
    @given(st.sets(st.sampled_from(("dose", "route", "frequency", "duration", "formulation", "population")), max_size=6))
    @example({"dose"})
    def test_W2_17_an_axis_without_a_comparison_row_keeps_the_classification_insufficient(self, compared):
        rows = [self.row("indication", "match", "China")] + [self.row(d, "match", "China") for d in sorted(compared)]
        data = self.compile(rows, "China")["data"]
        absent = sorted({"population", "dose", "route", "frequency", "duration", "formulation"} - compared)
        self.assertEqual(sorted(data["uncertainDimensions"]), absent)
        if absent:
            self.assertEqual(data["classification"], "insufficient_for_label_classification")
        else:
            self.assertEqual(data["classification"], "label_concordant_preliminary")

    def test_W2_17_an_axis_declared_not_assessed_is_listed_not_hidden(self):
        rows = [self.row("indication", "match", "China")] + [
            self.row(d, "not_assessed", "China") for d in ("population", "dose", "route", "frequency", "duration", "formulation")
        ]
        data = self.compile(rows, "China")["data"]
        self.assertEqual(data["classification"], "label_concordant_preliminary")
        self.assertIn("dose", data["declaredNotAssessedDimensions"])


if __name__ == "__main__":
    unittest.main()
