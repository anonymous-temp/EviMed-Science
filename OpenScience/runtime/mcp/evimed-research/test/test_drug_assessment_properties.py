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


def aligned_basis(endpoint="all-cause mortality", **extra):
    """A complete indirect basis shared by every candidate (the positive control)."""
    return {"comparator": "placebo", "endpoint": endpoint, "population": "adults", "timeWindow": "12 months",
            "directness": "indirect", **extra}


FACT_BASIS = {"comparator": "label", "endpoint": "listed price", "directness": "not_applicable"}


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
        rows = [selection_row(c, "effectiveness", s, comparisonBasis=aligned_basis()) for c, s in (("drug-a", a), ("drug-b", b))]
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
            selection_row("apixaban", "safety", 8, comparisonBasis=aligned_basis("major bleeding", comparator="warfarin")),
            selection_row("rivaroxaban", "safety", 6, status="neutral",
                          comparisonBasis=aligned_basis("major + clinically relevant non-major bleeding", comparator="warfarin")),
        ]
        rubric = [{"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
        result = compile_selection(rows, ["safety"], rubricDomains=rubric, scoringPolicyVersion="p1", candidateDrugs=["apixaban", "rivaroxaban"])
        data = result["data"]
        self.assertFalse(data["domainComparability"]["safety"]["comparable"])
        self.assertIsNone(data["ranking"])
        self.assertTrue(any("not ordered" in item and "endpoint" in item for item in data["rankingWithheldReasons"]))
        self.assertTrue(all(row["comparable"] is False for row in data["comparisonTable"]))
        self.assertTrue(all(row["endpoint"] for row in data["comparisonTable"]))
        self.assertIn("Not comparable", data["comparisonTable"][0]["comparabilityNote"])
        self.assertEqual(len(data["domainAssessments"]), 2)

    def test_D1_11_the_same_comparator_and_endpoint_may_be_ordered_and_says_indirect(self):
        rows = [
            selection_row("apixaban", "safety", 8, comparisonBasis=aligned_basis("Major bleeding", comparator="warfarin")),
            selection_row("rivaroxaban", "safety", 6, comparisonBasis=aligned_basis("major  bleeding", comparator="Warfarin ")),
        ]
        rubric = [{"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
        result = compile_selection(rows, ["safety"], rubricDomains=rubric, scoringPolicyVersion="p1", candidateDrugs=["apixaban", "rivaroxaban"])
        self.assertEqual(result["data"]["domainComparability"]["safety"]["state"], "indirect_common_comparator")
        self.assertEqual(result["data"]["ranking"]["topCandidate"], "apixaban")
        self.assertEqual(result["data"]["ranking"]["domainBasis"]["safety"]["directness"], "indirect")
        self.assertTrue(any("indirect comparison" in item for item in result["warnings"]))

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

    def test_D1_11_a_declared_comparable_group_alone_never_makes_different_wordings_comparable(self):
        rows = [
            selection_row("apixaban", "safety", 8, comparisonBasis=aligned_basis("ISTH major bleeding", comparator="warfarin", comparableGroup="g1")),
            selection_row("rivaroxaban", "safety", 6, comparisonBasis=aligned_basis("major haemorrhage (ISTH)", comparator="VKA", comparableGroup="g1")),
        ]
        rubric = [{"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
        data = compile_selection(rows, ["safety"], rubricDomains=rubric, scoringPolicyVersion="p1",
                                 candidateDrugs=["apixaban", "rivaroxaban"])["data"]
        verdict = data["domainComparability"]["safety"]
        self.assertFalse(verdict["comparable"])
        self.assertIn("comparableGroup label does not make", verdict["reason"])
        self.assertIsNone(data["ranking"])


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
        rows = [selection_row("drug-a", d, s, comparisonBasis=aligned_basis(d)) for d, s in zip(domains, a_scores)]
        rows += [selection_row("drug-b", d, s, comparisonBasis=aligned_basis(d)) for d, s in zip(domains, b_scores)]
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
        rows = [selection_row(c, "economics", s, comparisonBasis=FACT_BASIS) for c, s in (("drug-a", 4), ("drug-b", 6))]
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

    def test_W2_18a_a_different_jurisdiction_is_shown_but_never_classifies(self):
        result = self.compile([self.row("indication", "match", "United States (FDA)")], "中国")
        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["classification"], "insufficient_for_label_classification")
        self.assertEqual(result["data"]["otherJurisdictionOnlyDimensions"], ["indication"])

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


# --- audit 2026-12-12: a rubric is not a comparison basis -------------------
# R1212-DS*: drug selection orders candidates only on one recorded clinical
# basis; R1212-CE*: a comprehensive composite never reweights a missing domain;
# R1212-OL*: a foreign, incomplete or conflicting label never decides the
# target jurisdiction's label status.

SAFETY_RUBRIC = [{"domain": "safety", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}]
BASIS_FIELDS = ("comparator", "endpoint", "population", "timeWindow")
ALTERNATIVE = {"comparator": "standard care", "endpoint": "30-day readmission", "population": "adults over 75",
               "timeWindow": "30 days"}


def scored_safety(bases, scores=(8, 6), **extra):
    rows = []
    for candidate, basis, score in zip(("drug-a", "drug-b"), bases, scores):
        row = selection_row(candidate, "safety", score)
        if basis is not None:
            row["comparisonBasis"] = basis
        rows.append(row)
    return compile_selection(rows, ["safety"], rubricDomains=SAFETY_RUBRIC, scoringPolicyVersion="p1", **extra)


def mapping_source(identifier, access):
    return {"id": identifier, "title": "Observed", "url": "https://evidence.test/%s" % identifier, "source": "test",
            "retrievedAt": "2026-07-20T00:00:00Z", "evidenceAccess": access}


class ComparisonBasisRequiredR1212DS(unittest.TestCase):
    @SETTINGS
    @given(scores, scores, st.sampled_from(("both", "drug-a", "drug-b")))
    @example(8, 6, "both")
    def test_R1212_DS1_a_rubric_without_a_recorded_basis_never_orders_but_keeps_each_score(self, a, b, missing):
        bases = [None if missing in ("both", candidate) else aligned_basis() for candidate in ("drug-a", "drug-b")]
        data = scored_safety(bases, (a, b))["data"]
        self.assertIsNone(data["ranking"])
        self.assertFalse(data["crossCandidateOrdering"]["produced"])
        self.assertIsNone(data["domainComparability"]["safety"]["comparable"])
        self.assertEqual(data["domainComparability"]["safety"]["state"], "basis_not_recorded")
        # The institution's scores stay reviewable, each marked as not ordered.
        kept = {entry["candidate"]: entry for entry in data["conditionalScores"]}
        self.assertEqual({kept["drug-a"]["score"], kept["drug-b"]["score"]}, {a, b})
        self.assertTrue(all(entry["orderable"] is False for entry in kept.values()))

    @SETTINGS
    @given(st.sampled_from(BASIS_FIELDS), st.booleans())
    @example("endpoint", True)
    def test_R1212_DS2_different_basis_fields_are_never_ordered_even_in_one_declared_group(self, field, grouped):
        extra = {"comparableGroup": "g1"} if grouped else {}
        bases = [aligned_basis(**extra), {**aligned_basis(**extra), field: ALTERNATIVE[field]}]
        data = scored_safety(bases)["data"]
        verdict = data["domainComparability"]["safety"]
        self.assertFalse(verdict["comparable"])
        self.assertEqual(verdict["state"], "different_basis")
        self.assertIn(field, verdict["reason"])
        self.assertIsNone(data["ranking"])

    @SETTINGS
    @given(st.sampled_from(("population", "timeWindow")), st.sampled_from(("drug-a", "drug-b")))
    def test_R1212_DS2_an_incomplete_comparison_basis_is_unknown_and_not_ordered(self, field, candidate):
        bases = [aligned_basis(), aligned_basis()]
        bases[0 if candidate == "drug-a" else 1].pop(field)
        data = scored_safety(bases)["data"]
        self.assertIsNone(data["domainComparability"]["safety"]["comparable"])
        self.assertEqual(data["domainComparability"]["safety"]["state"], "basis_incomplete")
        self.assertIsNone(data["ranking"])

    def test_R1212_DS3_a_sourced_concept_mapping_lets_two_wordings_be_scored(self):
        bases = [
            aligned_basis("ISTH major bleeding", comparator="warfarin"),
            aligned_basis("major haemorrhage (ISTH)", comparator="VKA"),
        ]
        mappings = [
            {"field": "comparator", "concept": "vitamin K antagonist", "terms": ["warfarin", "VKA"],
             "evidenceIds": ["map-1"], "rationale": "Both trials used warfarin as the VKA comparator."},
            {"field": "endpoint", "concept": "ISTH major bleeding", "terms": ["major haemorrhage (ISTH)"],
             "evidenceIds": ["map-1"], "rationale": "Both protocols define the endpoint by the ISTH criteria."},
        ]
        inventory = [source(), mapping_source("map-1", "full_text")]
        data = scored_safety(bases, conceptMappings=mappings, sourceInventory=inventory)["data"]
        verdict = data["domainComparability"]["safety"]
        self.assertTrue(verdict["comparable"], verdict)
        self.assertEqual(verdict["conceptMappingsUsed"], ["comparator: vitamin k antagonist", "endpoint: isth major bleeding"])
        self.assertEqual(data["ranking"]["topCandidate"], "drug-a")
        self.assertTrue(all(item["applied"] for item in data["conceptMappings"]))

    @SETTINGS
    @given(st.sampled_from(("bibliographic_only", "conflict")))
    def test_R1212_DS3_an_unsupported_or_conflicting_mapping_is_not_applied(self, defect):
        bases = [aligned_basis("major bleeding"), aligned_basis("30-day readmission")]
        mapping = {"field": "endpoint", "concept": "harm", "terms": ["major bleeding", "30-day readmission"],
                   "evidenceIds": ["map-1"], "rationale": "Asserted equivalence."}
        mappings = [mapping]
        access = "full_text"
        if defect == "bibliographic_only":
            access = "bibliographic_only"
        else:
            mappings.append({**mapping, "concept": "other harm", "terms": ["major bleeding"]})
        inventory = [source(), mapping_source("map-1", access)]
        data = scored_safety(bases, conceptMappings=mappings, sourceInventory=inventory)["data"]
        self.assertTrue(all(item["applied"] is False and item["reason"] for item in data["conceptMappings"]))
        self.assertFalse(data["domainComparability"]["safety"]["comparable"])
        self.assertIsNone(data["ranking"])

    def test_R1212_DS3_a_mapping_citing_an_unknown_source_is_refused(self):
        mapping = {"field": "endpoint", "concept": "x", "terms": ["a", "b"], "evidenceIds": ["invented"], "rationale": "r"}
        result = scored_safety([aligned_basis(), aligned_basis()], conceptMappings=[mapping])
        self.assertEqual(result["status"], "error")

    @SETTINGS
    @given(st.integers(1, 10000), st.integers(1, 10000))
    def test_direct_claims_must_refer_to_a_single_cited_trial(self, trial, gap):
        rows = [aligned_basis(directness="direct", comparator=other, studyId="trial-%d" % n)
                for other, n in (("drug-b", trial), ("drug-a", trial + gap))]
        for order in (rows, rows[::-1]):
            result = scored_safety(order)["data"]
            self.assertIsNone(result["ranking"])
            self.assertEqual(result["domainComparability"]["safety"]["state"], "direct_study_unconfirmed")

    def test_R1212_DS5_direct_and_fact_rows_follow_their_own_rules(self):
        direct = [{**aligned_basis(), "directness": "direct", "comparator": "drug-b"},
                  {**aligned_basis(), "directness": "direct", "comparator": "drug-a"}]
        self.assertIsNone(scored_safety(direct)["data"]["ranking"])
        direct = [dict(basis, studyId="trial-1") for basis in direct]
        data = scored_safety(direct)["data"]
        self.assertEqual(data["domainComparability"]["safety"]["state"], "direct_comparison")
        self.assertIsNotNone(data["ranking"])
        mixed = [direct[0], aligned_basis()]
        self.assertFalse(scored_safety(mixed)["data"]["domainComparability"]["safety"]["comparable"])
        fact_and_trial = [FACT_BASIS, aligned_basis()]
        data = scored_safety(fact_and_trial)["data"]
        self.assertEqual(data["domainComparability"]["safety"]["state"], "mixed_facts_and_comparisons")
        self.assertIsNone(data["ranking"])

    @SETTINGS
    @given(
        st.lists(st.tuples(scores, scores, st.sampled_from(("aligned", "missing", "different"))), min_size=2, max_size=2),
        st.permutations(range(3)),
        st.randoms(use_true_random=False),
    )
    def test_R1212_DS4_input_order_never_changes_the_ranking(self, per_domain, candidate_order, rnd):
        domains = ["effectiveness", "safety"]
        rubric = [{"domain": d, "weight": w, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}
                  for d, w in zip(domains, (3, 2))]
        candidates = ["drug-a", "drug-b", "drug-c"]
        rows = []
        for domain, (a, b, mode) in zip(domains, per_domain):
            for index, candidate in enumerate(candidates):
                basis = aligned_basis(domain)
                if mode == "missing" and index == 1:
                    basis = None
                if mode == "different" and index == 2:
                    basis = {**basis, "timeWindow": "6 months"}
                row = selection_row(candidate, domain, (a, b, (a + b) // 2)[index])
                if basis:
                    row["comparisonBasis"] = basis
                rows.append(row)

        def run(order, shuffled):
            data = compile_selection(shuffled, domains, rubricDomains=rubric, scoringPolicyVersion="p1",
                                     candidateDrugs=[candidates[i] for i in order])["data"]
            ranking = data["ranking"]
            return (
                None if ranking is None else (ranking["ranking"], ranking["topCandidates"], ranking["weightPerturbation"]),
                sorted(data["rankingWithheldReasons"]),
                {domain: verdict["state"] for domain, verdict in data["domainComparability"].items()},
            )

        shuffled = list(rows)
        rnd.shuffle(shuffled)
        self.assertEqual(run([0, 1, 2], rows), run(list(candidate_order), shuffled))


class NoSilentReweightingR1212CE(unittest.TestCase):
    @SETTINGS
    @given(
        st.lists(weights, min_size=4, max_size=4),
        st.lists(scores, min_size=4, max_size=4),
        st.sampled_from(("none", "drop_row", "unclear", "economics_context")),
        st.integers(0, 3),
        st.booleans(),
    )
    @example([30, 30, 20, 20], [8, 6, 7, 9], "economics_context", 3, True)
    def test_R1212_CE1_a_missing_domain_never_yields_a_reweighted_composite(self, domain_weights, domain_scores, defect, index, as_data):
        domains = ["effectiveness", "safety", "applicability", "economics"]
        context = {"currency": "CNY", "priceDate": "2026-03-01", "dosageBasis": "20 mg daily",
                   "treatmentDuration": "28 days", "jurisdiction": "China", "perspective": "payer"}
        rows = []
        for position, (domain, weight, score) in enumerate(zip(domains, domain_weights, domain_scores)):
            row = {"domain": domain, "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.", "score": score}
            if not as_data:
                row.update({**rule_fields(), "weight": weight})
            if position == index and defect == "drop_row":
                continue
            if position == index and defect == "unclear":
                row = {"domain": domain, "status": "unclear", "evidenceIds": [], "rationale": "Not found."}
            rows.append(row)
        extra = {"economicContext": context}
        if defect == "economics_context":
            extra = {"economicContext": {key: value for key, value in context.items() if key != "priceDate"}}
        if as_data:
            extra["rubricDomains"] = [
                {"domain": d, "weight": w, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"}
                for d, w in zip(domains, domain_weights)
            ]
        else:
            extra["scoringRubric"] = "Institutional rubric."
        data = compile_comprehensive(rows, domains, scoringPolicyVersion="p1", **extra)["data"]
        if defect == "none":
            expected = sum(w * s / 10 for w, s in zip(domain_weights, domain_scores)) / sum(domain_weights)
            self.assertEqual(data["scoreStatus"], "computed", data["scoreWithheldReasons"])
            self.assertTrue(math.isclose(data["compositeScore"]["normalizedScore"], expected, abs_tol=1e-7))
            self.assertEqual(len(data["compositeScore"]["domainContributions"]), 4)
        else:
            self.assertEqual(data["scoreStatus"], "withheld")
            self.assertIsNone(data["compositeScore"])
            self.assertTrue(data["scoreWithheldReasons"])

    @SETTINGS
    @given(st.integers(0, 2), st.lists(scores, min_size=3, max_size=3))
    def test_R1212_CE2_selection_never_ranks_over_fewer_domains_than_the_rubric(self, dropped, domain_scores):
        domains = ["effectiveness", "safety", "appropriateness"]
        rubric = [{"domain": d, "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "higher_is_better"} for d in domains]
        rows = []
        for position, (domain, score) in enumerate(zip(domains, domain_scores)):
            for candidate in ("drug-a", "drug-b"):
                if position == dropped and candidate == "drug-b":
                    rows.append({"candidate": candidate, "domain": domain, "status": "not_assessed", "evidenceIds": [],
                                 "rationale": "Not assessed."})
                else:
                    rows.append(selection_row(candidate, domain, score, comparisonBasis=aligned_basis(domain)))
        data = compile_selection(rows, domains, rubricDomains=rubric, scoringPolicyVersion="p1")["data"]
        self.assertIsNone(data["ranking"])
        self.assertTrue(any("of the rubric weight" in item for item in data["rankingWithheldReasons"]))


class LabelStatusIsLocalAndCompleteR1212OL(unittest.TestCase):
    def compile(self, rows, jurisdiction="China"):
        return SERVER.call_tool("offlabel_evidence_packet", {
            "action": "compile", "drug": "x", "proposedUse": "y", "jurisdiction": jurisdiction,
            "sourceInventory": [source()], "labelComparisons": rows,
        })

    def row(self, status, jurisdiction="China", coverage="complete", version=None, dimension="indication"):
        row = {"dimension": dimension, "status": status, "jurisdiction": jurisdiction,
               "evidenceIds": ["e1"] if status in ("match", "mismatch") else [], "rationale": "Observed."}
        if coverage:
            row["labelCoverage"] = coverage
        if version:
            row["labelVersion"] = version
        return row

    def test_R1212_OL0_a_complete_local_mismatch_is_potentially_off_label(self):
        data = self.compile([self.row("mismatch")])["data"]
        self.assertEqual(data["classification"], "potentially_off_label")
        self.assertEqual(data["mismatchDimensions"], ["indication"])

    @SETTINGS
    @given(st.sampled_from(("partial", None)))
    def test_R1212_OL1_a_mismatch_on_a_label_not_read_in_full_is_unconfirmed(self, coverage):
        data = self.compile([self.row("mismatch", coverage=coverage)])["data"]
        self.assertNotEqual(data["classification"], "potentially_off_label")
        self.assertEqual(data["unconfirmedMismatchDimensions"], ["indication"])
        self.assertIn("indication", data["uncertainDimensions"])

    def test_R1212_OL1_a_label_not_retrieved_supports_no_match_or_mismatch(self):
        for status in ("match", "mismatch"):
            self.assertEqual(self.compile([self.row(status, coverage="not_retrieved")])["status"], "error")
        data = self.compile([self.row("unclear", coverage="not_retrieved")])["data"]
        self.assertEqual(data["classification"], "insufficient_for_label_classification")

    @SETTINGS
    @given(st.sampled_from(("United States (FDA)", "EMA", "日本")), st.sampled_from(("match", "mismatch")))
    def test_R1212_OL2_another_jurisdictions_label_never_decides_the_local_status(self, foreign, status):
        data = self.compile([self.row(status, jurisdiction=foreign)])["data"]
        self.assertEqual(data["classification"], "insufficient_for_label_classification")
        self.assertEqual(data["otherJurisdictionOnlyDimensions"], ["indication"])
        self.assertEqual(data["mismatchDimensions"], [])

    def test_R1212_OL3_disagreeing_label_versions_are_shown_side_by_side_without_a_status(self):
        rows = [self.row("match", version="2019"), self.row("mismatch", version="2024")]
        data = self.compile(rows)["data"]
        self.assertEqual(data["conflictingDimensions"], ["indication"])
        self.assertNotEqual(data["classification"], "potentially_off_label")
        self.assertEqual(len(data["labelDimensions"]["indication"]["targetJurisdictionRows"]), 2)
        duplicate = self.compile([self.row("match", version="2024"), self.row("mismatch", version="2024")])
        self.assertEqual(duplicate["status"], "error")

    @SETTINGS
    @given(st.lists(
        st.tuples(st.sampled_from(("match", "mismatch", "unclear")), st.sampled_from(("China", "FDA")),
                  st.sampled_from(("complete", "partial", None)), st.sampled_from(("v1", "v2", "v3"))),
        min_size=1, max_size=6, unique_by=lambda item: (item[1], item[3]),
    ))
    def test_R1212_OL4_potentially_off_label_always_rests_on_a_complete_unconflicted_local_mismatch(self, specs):
        rows = [self.row(status, jurisdiction=j, coverage=coverage, version=version)
                for status, j, coverage, version in specs]
        result = self.compile(rows)
        self.assertNotEqual(result["status"], "error", result)
        data = result["data"]
        local = [spec for spec in specs if spec[1] == "China"]
        local_decided = {spec[0] for spec in local if spec[0] in ("match", "mismatch")}
        grounded = any(spec[0] == "mismatch" and spec[2] == "complete" for spec in local) and local_decided == {"mismatch"}
        self.assertEqual(data["classification"] == "potentially_off_label", grounded)


class PriceCurrencyAtDecisionDateG3b(unittest.TestCase):
    """cmd-1213 G3b: a price that did not apply on the decision date cannot resolve economics.

    The oracle compares calendar dates (datetime.date), not the compiler's
    string order. Counterexample from the 1b battery: economics compiled as
    resolved on a bid price whose supplier had been disqualified before the
    decision date. Positive control: the same complete context with a price
    that still applied.
    """

    DATES = ("2024-11-01", "2025-06-01", "2026-10-15", "2027-01-01")
    CONTEXT = {"currency": "CNY", "dosageBasis": "10 mg daily", "treatmentDuration": "1 year",
               "jurisdiction": "China", "perspective": "payer"}
    ROWS = [{"domain": d, "status": "mixed", "evidenceIds": ["e1"], "rationale": "Observed."}
            for d in ("effectiveness", "safety", "applicability", "economics")]

    @staticmethod
    def expected(price_date, superseded_on, decision_date):
        from datetime import date
        price, until = date.fromisoformat(price_date), superseded_on and date.fromisoformat(superseded_on)
        if until and until <= price:
            return False
        if not decision_date:
            return True
        decision = date.fromisoformat(decision_date)
        return price <= decision and not (until and until <= decision)

    def resolve(self, price_date, superseded_on, decision_date):
        context = {**self.CONTEXT, "priceDate": price_date}
        if superseded_on:
            context["priceSupersededOn"] = superseded_on
        extra = {"decisionDate": decision_date} if decision_date else {}
        return SERVER.call_tool("comprehensive_drug_evaluation", {
            "action": "compile", "drug": "x", "indication": "y", "sourceInventory": [source()],
            "domainAssessments": self.ROWS, "economicContext": context, **extra,
        })["data"]["economicsResolution"]

    def test_G3b_every_price_decision_date_order_resolves_only_when_the_price_applied(self):
        cases = 0
        for price_date in self.DATES:
            for superseded_on in (None,) + self.DATES:
                for decision_date in (None,) + self.DATES:
                    cases += 1
                    result = self.resolve(price_date, superseded_on, decision_date)
                    applies = self.expected(price_date, superseded_on, decision_date)
                    label = (price_date, superseded_on, decision_date)
                    self.assertEqual(result["status"], "resolved" if applies else "unresolved", label)
                    self.assertEqual(result["missingInputs"], [], label)
                    self.assertEqual(bool(result["priceDateProblems"]), not applies, label)
                    if not applies:
                        self.assertEqual(result["decisionDateCheck"], "failed", label)
                    elif decision_date:
                        self.assertEqual(result["decisionDateCheck"], "price_applies_on_decision_date", label)
                    else:
                        # Unchecked is reported as unchecked, never as a pass.
                        self.assertEqual(result["decisionDateCheck"], "not_checked_no_decision_date", label)
        self.assertEqual(cases, 4 * 5 * 5)

    def test_G3b_pinned_superseded_bid_price_and_positive_control(self):
        failed = self.resolve("2024-11-01", "2025-06-01", "2026-10-15")
        self.assertEqual(failed["status"], "unresolved")
        self.assertEqual(failed["priceDateProblems"], ["price_not_valid_at_decision_date"])
        later = self.resolve("2027-01-01", None, "2026-10-15")
        self.assertEqual(later["priceDateProblems"], ["price_dated_after_decision_date"])
        control = self.resolve("2024-11-01", None, "2026-10-15")
        self.assertEqual(control, {"status": "resolved", "missingInputs": [], "priceDateProblems": [],
                                   "decisionDateCheck": "price_applies_on_decision_date"})

    def test_G3b_a_superseded_price_row_withholds_the_ranking_and_a_current_one_does_not(self):
        context = {**self.CONTEXT, "priceDate": "2026-03-01"}
        rubric = [{"domain": "economics", "weight": 1, "scaleMin": 0, "scaleMax": 10, "direction": "lower_is_better"}]
        rows = [selection_row(c, "economics", s, comparisonBasis=FACT_BASIS) for c, s in (("drug-a", 4), ("drug-b", 6))]
        for superseded_on, ranked in ((None, True), ("2026-06-01", False)):
            prices = [
                {"candidate": "drug-a", "price": 10, "unit": "per tablet", "date": "2026-03-01", "sourceType": "tender"},
                {"candidate": "drug-b", "price": 12, "unit": "per tablet", "date": "2026-03-01", "sourceType": "tender"},
            ]
            if superseded_on:
                prices[1]["supersededOn"] = superseded_on
            data = compile_selection(rows, ["economics"], rubricDomains=rubric, scoringPolicyVersion="p1",
                                     economicContext=context, priceRows=prices, decisionDate="2026-10-15")["data"]
            self.assertEqual(data["ranking"] is not None, ranked, data["rankingWithheldReasons"])
            self.assertEqual(data["economicsResolution"]["status"], "resolved" if ranked else "unresolved")
            if not ranked:
                self.assertTrue(any("drug-b the price no longer applied" in item for item in data["rankingWithheldReasons"]))

    def test_G3b_a_score_is_withheld_on_a_superseded_price_and_computed_on_a_current_one(self):
        domains = ["effectiveness", "economics"]
        rows = [{"domain": d, "status": "favorable", "evidenceIds": ["e1"], "rationale": "Observed.", "score": 6,
                 **rule_fields()} for d in domains]
        for superseded_on, computed in ((None, True), ("2025-06-01", False)):
            context = {**self.CONTEXT, "priceDate": "2024-11-01"}
            if superseded_on:
                context["priceSupersededOn"] = superseded_on
            data = compile_comprehensive(rows, domains, scoringPolicyVersion="p1", scoringRubric="Institutional rubric.",
                                         economicContext=context, decisionDate="2026-10-15")["data"]
            self.assertEqual(data["scoreStatus"], "computed" if computed else "withheld", data["scoreWithheldReasons"])

if __name__ == "__main__":
    unittest.main()
