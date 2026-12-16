"""Regression properties for the offline bilingual retrieval diagnostic."""
import json
import unittest
from hashlib import sha256

from retrieval import DevelopmentCaseIndex, IntegrityError
from retrieval_review import SearchView, measure


class DiagnosticTests(unittest.TestCase):
    def setUp(self):
        self.records = [dict(id=str(i), pmcid="PMC" + str(i), question="where", use="scope",
                             boundary="limited", useRisk="test only", claim="example") for i in range(4)]
        self.sources = [{"id": t["id"], "revision": "r" + t["id"]} for t in self.records]
        self.expansions = [dict(**s, question="what", applicability="when",
                                boundary="筛查" if s["id"] == "0" else "other") for s in self.sources]
        self.raw = json.dumps({"records": self.sources}).encode()
        self.base = DevelopmentCaseIndex(self.records, {}, {"reviewedSha256": sha256(self.raw).hexdigest()})

    def view(self, base=None, expansions=None):
        data = json.dumps(self.expansions if expansions is None else expansions).encode()
        return SearchView(base or self.base, self.raw, data, sha256(data).hexdigest())

    def test_search_text_never_changes_returned_evidence_or_restores_an_exclusion(self):
        self.assertEqual(self.base.search("筛查"), [])
        match, = self.view().search("筛查")
        self.assertGreater(match.pop("score"), 0)
        self.assertEqual(match, self.records[0])
        for n in range(1, 5):
            excluded = {str(i): "withdrawn" for i in range(n)}
            subset = DevelopmentCaseIndex(self.records[n:], excluded, self.base.provenance)
            self.assertEqual(self.view(base=subset).search("筛查"), [])

    def test_an_overlay_needs_the_exact_roster_revision_fields_and_digest(self):
        a, *others = self.expansions
        for rows in (others, [a, a, *others], [dict(a, revision="v2"), *others],
                     [dict(a, id="new"), *others], [dict(a, decision="yes"), *others],
                     [dict(a, applicability=""), *others]):
            with self.assertRaises(IntegrityError):
                self.view(expansions=rows)
        with self.assertRaises(IntegrityError):
            SearchView(self.base, self.raw, b"[]", "unregistered")
        self.raw += b" "
        with self.assertRaises(IntegrityError):
            self.view()

    def test_missing_coverage_and_adjacency_never_earn_direct_credit(self):
        q = [{"id": "x", "prompt": "unknown\n\n筛查"}]
        ids = {row["id"] for row in self.records}
        labels = [dict(id="x", strict=[], adjacent=["0"])]
        def score(prompts, judgments, body=False):
            return measure(self.view(), prompts, judgments, ids, body_only=body)
        r = score(q, labels)
        self.assertIsNone(r["strictHitRate"])
        self.assertEqual((r["direct"], r["adjacentOnly"]), (0, 1))
        labels[0].update(strict=["0"], adjacent=[])
        self.assertEqual(score(q, labels)["strictHitRate"], 1)
        self.assertEqual(score(q, labels, True)["noHit"], 1)
        for prompts, refs in [([], []), (q, []), (q, [None]), (q, [dict(id="x")]), (q, labels * 2), ([dict(q[0], expected=1)], labels),
                              (q, [dict(labels[0], adjacent=["0"])]), (q, [dict(labels[0], strict=["bad"])])]:
            with self.assertRaises(IntegrityError):
                score(prompts, refs)

    def test_expired_direct_target_is_unavailable_not_a_ranking_miss(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        import test_retrieval
        from retrieval_review import compare
        fixture = test_retrieval.state()
        overlay = json.dumps([dict(id=row["id"], revision=row["revision"], question="screening",
                                   applicability="sample", boundary="scope")
                              for row in fixture["reviewed"]["records"]]).encode()
        args = (overlay, sha256(overlay).hexdigest(), [dict(id="x", prompt="sample\n\nJSON")],
                [dict(id="x", strict=[fixture["reviewed"]["records"][0]["id"]], adjacent=[])])
        with TemporaryDirectory() as root:
            directory = Path(root)
            pins = test_retrieval.write(directory, fixture)
            native = compare(directory, test_retrieval.AS_OF, *args, pins=pins)
            self.assertEqual(len(native["views"]), 4)
            expired = compare(directory, "2030-01-01", *args, pins=pins)
            self.assertEqual(expired["status"], "empty")
            for name, row in expired["views"].items():
                self.assertEqual(native["views"][name]["covered"], 1)
                self.assertEqual((row["covered"], row["unavailable"], row["noDirectSource"]), (0, 1, 0))
                self.assertIsNone(row["strictHitRate"])
        with self.assertRaisesRegex(IntegrityError, "separator"):
            measure(self.view(), [dict(id="x", prompt="no separator")], args[-1], {"0"}, body_only=True)
