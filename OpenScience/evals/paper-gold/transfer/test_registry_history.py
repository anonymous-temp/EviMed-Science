"""Historical registration controls. Each timeline is fictional."""
from itertools import permutations
import unittest

from registry_history import registry_history


def row(key, posted, state, *, assessed="same", study="T"):
    return dict(registry=key, study=study, posted=posted, status=state,
                assessed=posted if assessed=="same" else assessed)


def snapshot(records, cutoff="2025-01-01", **kwargs):
    return registry_history(records, cutoff=cutoff, searched_through="2025-07-01", **kwargs)


class RegistryHistory(unittest.TestCase):
    def test_later_results_cannot_change_the_earlier_screen(self):
        initial = row("A", "2024-05-01", "ongoing")
        late = row("A", "2025-01-02", "ended", assessed="2024-12-31")
        self.assertEqual(snapshot([initial]), snapshot([late, initial]))
        self.assertEqual(snapshot([initial, late])["ongoing"], ["T"])
        self.assertEqual(snapshot([late, initial], "2025-01-02")["ended"], ["T"])

    def test_duplicate_registrations_are_one_study_and_order_is_irrelevant(self):
        records = [row("A", "2024-01-01", "unknown"), row("A", "2024-02-01", "ongoing"),
                   row("B", "2024-03-01", "ongoing"), row("C", "2024-02-01", "ended", study="U")]
        expected = snapshot(records)
        self.assertEqual((expected["registries"],expected["studies"],expected["ongoing"]), (3,2,["T"]))
        for order in permutations(records):
            self.assertEqual(snapshot(order + order), expected)

    def test_conflicting_labels_and_stale_status_are_never_votes_for_ongoing(self):
        ongoing = row("A", "2025-01-01", "ongoing")
        for other in [row("B", "2025-01-01", "ended"), row("A", "2025-01-01", "ended"),
                      row("B", "2025-01-01", "unknown"), row("B", "2025-01-01", "ongoing", assessed=None),
                      row("B", "2025-01-01", "ongoing", assessed="2020-01-01")]:
            result = snapshot([ongoing,other], status_since="2024-01-01")
            self.assertEqual(result["unresolved"], ["T"])
            self.assertEqual(result["ongoing"], [])

    def test_a_historical_search_never_claims_current_coverage_or_novelty(self):
        result = snapshot([row("A", "2025-10-01", "ongoing")], "2026-01-01")
        self.assertEqual((result["coverage"],result["status"]), ("partial","no-data"))
        self.assertFalse(result["claims"])
        self.assertFalse(result["promotionEligible"])

    def test_bad_dates_and_identity_collisions_are_visible(self):
        for row_set, code in [
            ([row("A","2024-02-31","ongoing")], "invalid-date"),
            ([row("A","2024-01-01","ended",assessed="2024-02-01")], "future-assessment"),
            ([row("A","2024-01-01","ongoing"),row("A","2024-02-01","ended",study="U")],
             "conflicting-study-identity"),
        ]:
            with self.assertRaisesRegex(ValueError,code):
                snapshot(row_set)
