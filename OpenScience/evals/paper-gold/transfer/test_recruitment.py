"""Audited aggregate examples and generated counterexamples for recruitment."""
from fractions import Fraction
import unittest

from recruitment import recruitment


class Recruitment(unittest.TestCase):
    def test_conditional_post_hoc_success_cannot_rescue_the_planned_endpoint(self):
        result = recruitment(screened=37, eligible=20, unassessed=1, enrolled=13,
                             planned=("screeningYield", "0.50"), exploratory=("eligibleYield", "0.60"))
        self.assertEqual(result["planned"]["status"], "below")
        self.assertEqual(result["exploratory"]["status"], "met")
        self.assertEqual(result["rates"]["eligibleYield"]["range"], ["13/21", "13/20"])
        self.assertEqual(result["rates"]["screeningYield"]["range"], ["13/37", "13/37"])
        self.assertIsNone(result["rates"]["consent"]["range"])
        self.assertFalse(result["promotionEligible"])

    def test_consent_target_and_yield_are_distinct_even_if_two_rates_coincide(self):
        result = recruitment(screened=172, invited=60, consented=60, enrolled=60, target=60)
        self.assertEqual(result["rates"]["consent"]["denominator"], "invited")
        self.assertEqual(result["rates"]["targetAttainment"]["denominator"], "target")
        self.assertEqual(result["rates"]["screeningYield"]["range"], ["15/43", "15/43"])
        self.assertEqual(result["planned"]["status"], "unspecified")

    def test_equal_consent_does_not_imply_equal_projected_enrollment(self):
        projections = []
        for eligible, invited, enrolled in [(75, 60, 36), (90, 85, 51)]:
            result = recruitment(screened=300, eligible=eligible, invited=invited, consented=enrolled,
                                 enrolled=enrolled, projected_screens=3600)
            self.assertEqual(result["rates"]["consent"]["range"], ["3/5", "3/5"])
            projections.append(result["expectedIfYieldUnchanged"])
        self.assertEqual(projections, ["432", "612"])

    def test_unknown_denominators_and_zero_eligible_are_not_observed_zero_rates(self):
        result = recruitment(screened=10, enrolled=0, eligible=0, unassessed=2, planned=("eligibleYield", "0"))
        self.assertEqual(result["planned"]["status"], "unavailable")
        self.assertEqual(result["rates"]["eligibleYield"]["status"], "possibly-empty")
        self.assertEqual(result["rates"]["screeningYield"]["range"], ["0", "0"])
        self.assertEqual(result["rates"]["consent"]["status"], "unreported")
        self.assertEqual(recruitment(screened=0, enrolled=0, projected_screens=20)["expectedIfYieldUnchanged"], None)

    def test_incomplete_assessment_bounds_equal_all_integer_completions(self):
        for screened in range(1, 10):
            for eligible in range(1, screened+1):
                for pending in range(screened-eligible+1):
                    for enrolled in range(eligible+1):
                        for threshold in ["0", "0.5", "1"]:
                            result = recruitment(screened=screened, eligible=eligible, enrolled=enrolled,
                                                 unassessed=pending, planned=("eligibleYield", threshold))
                            ratios = [Fraction(enrolled, eligible+i) for i in range(pending+1)]
                            passes = [r >= Fraction(threshold) for r in ratios]
                            self.assertEqual(result["rates"]["eligibleYield"]["range"],
                                             [str(min(ratios)), str(max(ratios))])
                            self.assertEqual(result["planned"]["status"], "met" if all(passes)
                                             else "uncertain" if any(passes) else "below")

    def test_incompatible_or_non_nested_inputs_are_refused(self):
        for bad in (dict(screened=True), dict(eligible=3, unassessed=8), dict(eligible=3, invited=5),
                    dict(consented=1), dict(unassessed=1), dict(invited=12), dict(target=0),
                    dict(planned=("consent", 0.6)), dict(planned=("bad", "0.1"))):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                recruitment(**dict({"screened": 10, "enrolled": 2}, **bad))
