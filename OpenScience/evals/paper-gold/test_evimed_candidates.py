import itertools
import unittest

from evimed_candidates import screen


class Discovery(unittest.TestCase):
    registration = {"roles": {"doi:10.1/a": "confirmation"}}

    @staticmethod
    def record(n):
        return {"pmid": str(n), "doi": "10.1/" + chr(96 + n), "types": set(), "links": [], "trials": set()}

    def test_duplicates_and_transitive_links_to_confirmation_are_always_quarantined(self):
        rows = [self.record(i) for i in range(1, 5)]
        rows[1]["links"] = [("CommentOn", "1")]
        rows[2]["trials"] = rows[1]["trials"] = {"NCT123"}
        for order in itertools.permutations(rows):
            result = screen([{"track": "meta", "items": list(order) * 2}], rows[::-1], self.registration)
            self.assertEqual(result["counts"]["distinctPMIDs"], 4)
            self.assertEqual(result["counts"]["quarantined"], 3)
            self.assertEqual(result["candidates"][-1]["status"], "awaiting-family-and-rights-review")
            self.assertTrue(all("registered-confirmation" in row["reasons"] for row in result["candidates"][:3]))

    def test_incomplete_batches_and_unresolved_pmids_are_visible(self):
        result = screen([{"failed": True}, {"track": "x", "items": [{"pmid": "2"}, {}]}], [], self.registration)
        self.assertEqual(result["counts"]["failedBatches"], 1)
        self.assertEqual(result["counts"]["missingIdentity"], 1)
        self.assertEqual(result["candidates"][0]["reasons"], ["not-verified"])
        for empty in [[], [{"items": []}], [{"failed": True}]]:
            with self.assertRaises(ValueError):
                screen(empty, [], self.registration)

    def test_retractions_corrections_and_conflicting_dois_never_enter_the_queue(self):
        a, b, c, d = [self.record(i) for i in range(2, 6)]
        b["doi"] = a["doi"]
        c["types"] = {"Retracted Publication"}
        d["links"] = [("ErratumIn", None)]
        rows = [a, b, c, d]
        result = screen([{"track": "adr", "items": rows}], rows, self.registration)
        self.assertEqual(result["counts"]["quarantined"], 4)
