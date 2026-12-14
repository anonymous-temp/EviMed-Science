import hashlib
import itertools
import os
import random
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import public_sources
import quote_locator
import server
import trial_linkage


GUIDELINE = "中国慢性肾脏病筛查、诊断及治疗临床实践指南（2026版）"
CONSENSUS = "2型糖尿病合并慢性肾脏病患者多重用药安全中国专家共识"


def read_index(reader, key, records, **arguments):
    with mock.patch.object(public_sources, "_evimed_post", return_value=({key: records}, "mock-index")):
        return reader(arguments)


class SourceIdentityTests(unittest.TestCase):
    def test_guideline_collision_at_the_same_position_and_quotes_resolve_to_the_right_bytes(self):
        left = {"title": GUIDELINE, "fullText": "Synthetic guideline passage alpha. " * 12}
        right = {"title": CONSENSUS, "fullText": "Synthetic consensus passage beta. " * 12}
        companion = {"title": "Unrelated guideline"}
        indexed = {"title": "Indexed guideline", "guideId": "G-42", "fullText": "Synthetic indexed passage gamma. " * 12}
        with tempfile.TemporaryDirectory() as workspace, mock.patch.dict(os.environ, {"OPEN_SCIENCE_WORKSPACE_DIR": workspace}):
            first = read_index(public_sources._evimed_guidelines, "list", [companion, left, indexed], query="screening")
            second = read_index(public_sources._evimed_guidelines, "list", [companion, right], query="polypharmacy")
            third = read_index(
                public_sources._evimed_guidelines, "guides",
                [{"title": left["title"], "blocks": [{"text": left["fullText"]}], "rerankRank": 2}, companion],
                query="follow-up", mode="blocks",
            )
            a, b = first["sources"][1], second["sources"][1]
            self.assertNotEqual(a["id"], b["id"])
            self.assertEqual(a["id"], third["sources"][0]["id"])
            self.assertEqual(a["artifactPath"], third["sources"][0]["artifactPath"])
            self.assertEqual(first["sources"][2]["id"], "EVIMED-GUIDE:G-42")
            for source, result, quote in (
                (a, first, "Synthetic guideline passage alpha."),
                (b, second, "Synthetic consensus passage beta."),
                (first["sources"][2], first, "Synthetic indexed passage gamma."),
            ):
                with self.subTest(source=source["id"]):
                    located = quote_locator.locate({"sourceId": source["id"], "quote": quote}, workspace)
                    self.assertTrue(located["found"])
                    path = source["artifactPath"]
                    self.assertEqual(located["artifactPaths"], [path])
                    self.assertEqual(located["matches"][0]["text"], quote)
                    self.assertEqual(
                        hashlib.sha256((Path(workspace) / path).read_bytes()).hexdigest(),
                        result["data"]["artifactSha256s"][path],
                    )

    def test_generated_index_answers_keep_document_ids_across_calls_and_shuffles(self):
        cases = [
            (public_sources._evimed_guidelines, "list", "EVIMED-GUIDE:", {"guideId": "G-12"}, "G-12"),
            (lambda args: public_sources._evimed_evidence_records(args["query"], args["limit"]),
             "paper", "EVIMED-PAPER:", {"paperId": 27}, "27"),
            (public_sources._evimed_literature_records, "list", "EVIMED-LITERATURE:", {"id": 0}, "0"),
            (public_sources._evimed_trial_records, "list", "", {"registrationNo": "NCT00000001"}, "NCT00000001"),
            (public_sources.patent, "list", "EVIMED-PATENT:", {"patentNumber": "CN123456"}, "CN123456"),
            (public_sources._evimed_instruction_records, "nmpa", "EVIMED-LABEL:", {"id": "L-43"}, "L-43"),
        ]
        rng = random.Random(1213)
        for reader, key, prefix, upstream_id, expected in cases:
            with self.subTest(prefix=prefix, key=key):
                seen = {}
                for batch in range(24):
                    rows = [
                        {"title": f"Publication {batch}-{i}", "tradeNames": f"Publication {batch}-{i}", "year": 2026}
                        for i in range(rng.randint(2, 12))
                    ]
                    control = {"title": "Indexed result", "tradeNames": "Indexed result", **upstream_id}
                    first = read_index(reader, key, rows + [control], query="first", drug="one", limit=20)
                    second = read_index(reader, key, rng.sample(rows + [control], len(rows) + 1), query="second", drug="two", limit=20)
                    ids = {source["title"]: source["id"] for source in first["sources"]}
                    self.assertEqual(ids, {source["title"]: source["id"] for source in second["sources"]})
                    self.assertEqual(len(ids), len(rows) + 1)
                    self.assertEqual(ids.pop("Indexed result"), prefix + expected)
                    for title, identifier in ids.items():
                        self.assertRegex(identifier, "^" + prefix + "sha256-[0-9a-f]{64}$")
                        self.assertNotIn(identifier, seen)
                        seen[identifier] = title

    def test_guideline_metadata_normalizes_spelling_and_distinguishes_editions_and_addresses(self):
        original = {"title": "Example  Guideline", "publisher": "Publisher", "year": "2026", "url": "https://example.invalid/Guide"}
        same = {"title": "ｅｘａｍｐｌｅ guideline", "formulator": "publisher", "publicationDate": "2026-01-01", "url": {"url": original["url"]}}
        other_editions = [{**original, **change} for change in (
            {"year": 2025}, {"publisher": "Other Publisher"}, {"url": "https://example.invalid/guide"},
        )]
        result = read_index(public_sources._evimed_guidelines, "list", [original, same, *other_editions], query="test")
        first, equivalent, *different = [source["id"] for source in result["sources"]]
        self.assertEqual(first, equivalent)
        self.assertEqual(len({first, *different}), 4)

    def test_candidate_packet_merge_keeps_conflicting_titles_and_marks_the_shared_id(self):
        alpha = public_sources._source("EVIMED-GUIDE:1", GUIDELINE, None, "evimed-guideline")
        beta = public_sources._source("EVIMED-GUIDE:1", CONSENSUS, None, "evimed-guideline")
        for rows in itertools.permutations([alpha, beta, {**alpha, "retrievedAt": "2026-12-14T00:00:00Z"}]):
            with mock.patch.object(public_sources, "_composite", side_effect=[{"sources": [row]} for row in rows]):
                packet = public_sources.drug_selection({"candidateDrugs": ["a", "b", "c"], "indication": "test"})
            result = server._with_source_types("drug_selection_evaluation", packet)
            self.assertCountEqual([source["title"] for source in result["sources"]], [GUIDELINE, CONSENSUS])
            self.assertEqual(result["data"]["sourceIdCollisions"], ["EVIMED-GUIDE:1"])
        with mock.patch.object(public_sources, "_composite", return_value={"sources": [alpha]}):
            repeat = public_sources.drug_selection({"candidateDrugs": ["a", "b"], "indication": "test"})
        self.assertEqual(len(repeat["sources"]), 1)
        self.assertNotIn("sourceIdCollisions", server._with_source_types("drug_selection_evaluation", repeat)["data"])

    def test_deduplication_and_trial_linkage_use_the_same_position_independent_item_ids(self):
        left = {"title": "Synthetic example protocol Alpha"}
        right = {"title": "Synthetic example protocol Beta", "id": "indexed"}
        duplicate = {**left, "id": "repeat"}
        for permuted in ([left, right], [right, left]):
            dedup = server._deduplicate([*permuted, duplicate])
            row = dedup["duplicates"][0]
            self.assertEqual(row["duplicateId"], "repeat")
            links = trial_linkage.annotate(permuted, ask=lambda *args, **kwargs: {"relation": "same_trial"})
            link = links["suspectedSameTrial"][0]
            self.assertRegex(row["canonicalId"], "^item-sha256-[0-9a-f]{64}$")
            self.assertCountEqual([link["leftId"], link["rightId"]], [row["canonicalId"], "indexed"])


if __name__ == "__main__":
    unittest.main()
