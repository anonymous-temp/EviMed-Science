"""Development-case retrieval: synthetic positive control, one counterexample per exclusion, global faults and zero samples.

    python3 -B -m unittest discover -s evals/paper-gold/transfer -p 'test_retrieval.py'      (from OpenScience)

Every synthetic test changes one thing in a fixture whose unchanged form keeps every record, so an exclusion can never be an
exclusion of everything. The real-snapshot tests run only where the frozen learning-review directory exists. Nothing here
runs a model, an agent or the network.
"""
from __future__ import annotations

import ast
import copy
import hashlib
import json
import sqlite3
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import retrieval  # noqa: E402

REAL = HERE.parents[3] / "outputs/research-review-20261212/learning-review/scale"
AS_OF = "2026-12-13"
KEYS = {"id", "pmcid", "score", "question", "claim", "use", "boundary", "useRisk"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def paragraph_pointers(paragraphs):
    out, end = {}, 0
    for i, text in enumerate(paragraphs, 1):
        out["p" + str(i)] = [end, end + len(text), sha(text.encode()), None]
        end += len(text) + 1
    return out


ARTICLES = {
    "PMC100001": ("10.1000/alpha", ["Participant-level data covered 54 of 104 trials.", "The odds ratio crossed one."]),
    "PMC100002": ("10.1000/beta", ["The negative control exposure behaved unexpectedly.", "Hazard ratio 2.38."]),
    "PMC100003": ("10.1000/gamma", ["The planning standard deviation was 23 points.", "Attrition was 20 percent."]),
}
CASES = [
    ("S1", "PMC100001", "只拿到部分试验的个体数据，结论会不会随纳入范围改变？",
     "Participant-level data covered about half of the eligible trials; adding aggregate-only trials moved the interval.",
     "Report participant-level and aggregate pools side by side.", "Pools differ in period and risk of bias."),
    ("S2", "PMC100002", "阴性对照没有按预期表现时，研究假设怎么处理？",
     "A designated negative control exposure showed an elevated hazard ratio for intellectual disability.",
     "Treat that outcome as possibly confounded rather than as a drug signal.", "Few events; genetic confounding."),
    ("S3", "PMC100003", "样本量用了哪个时间点、哪个组的标准差？",
     "The trial was sized with a planning standard deviation of 23 to match an eight-point difference.",
     "Verify scale and follow-up before reusing a variance in a sample size calculation.",
     "Planning, baseline and follow-up SDs mean different things."),
    ("S4", "PMC100003", "随访中丢失的受试者应如何计入样本量？",
     "Randomisation targeted 434 people allowing 20% attrition.",
     "Inflate the sample for expected loss to follow-up using feasibility data.", "Loss rates differ by setting."),
]


def state():
    docs = {k: {"doi": doi, "sha256": sha(("article " + k).encode()), "pointers": paragraph_pointers(ps)}
            for k, (doi, ps) in ARTICLES.items()}
    records = []
    for cid, k, question, claim, use, boundary in CASES:
        pointers = docs[k]["pointers"]
        refs = ["p1", "p2"]
        c = {"id": cid, "pmcid": k, "claim": claim, "anchors": [{"ref": r, "hash": pointers[r][2][:12]} for r in refs],
             "use": use, "boundary": boundary, "eligibleForPromotion": False, "area": "topic"}
        review = {"area": "topic", "id": cid, "verdict": "supported", "reason": "p1 and p2 state it.",
                  "useRisk": "Do not generalise beyond the trial population of " + cid + "."}
        records.append(dict(c, question=question, evidence={"pmcid": k, "sha256": docs[k]["sha256"],
                                                             "anchors": {r: pointers[r][2] for r in refs}},
                            doi=ARTICLES[k][0], component="0", initialVersion=revision(c), initialReview=review,
                            revision=revision(c), revised=False, review=review, scope="development", blind=False,
                            clinicalSignoff=False))
    updates = {k: {"doi": doi, "checked": AS_OF, "status": "none-found", "notices": []} for k, (doi, _) in ARTICLES.items()}
    reviewed = {"asOf": AS_OF, "claims": [], "eligibleForPromotion": False, "blind": False, "modelReviewOnly": True,
                "records": records}
    return {"docs": docs, "holds": set(), "updates": updates, "reviewed": reviewed}


def revision(c):
    content = {k: v for k, v in c.items() if k not in retrieval.NOT_IN_REVISION}
    return sha(json.dumps(content, ensure_ascii=False, sort_keys=True).encode())


def write(directory, s):
    """Write a fixture and return the pins that make it the trusted snapshot."""
    db = sqlite3.connect(directory / "archive.db")
    db.executescript("CREATE TABLE docs (id INTEGER PRIMARY KEY, pmcid TEXT UNIQUE, pmid TEXT UNIQUE, doi TEXT, family TEXT,"
                     " journal TEXT, pubdate TEXT, title TEXT, sha TEXT, locators BLOB, receipts TEXT);"
                     "CREATE TABLE holds(pmcid TEXT PRIMARY KEY, reason TEXT);")
    for k, d in s["docs"].items():
        loc = zlib.compress(json.dumps({"pointers": d["pointers"], "sections": [], "refs": []}).encode())
        db.execute("insert into docs(pmcid,doi,sha,locators) values(?,?,?,?)", (k, d["doi"], d["sha256"], loc))
    for k in s["holds"]:
        db.execute("insert into holds values(?,?)", (k, "metadata-hold"))
    db.commit()
    db.close()
    (directory / "reviewed.json").write_text(json.dumps(s["reviewed"], ensure_ascii=False))
    (directory / "updates.json").write_text(json.dumps(s["updates"]))
    digest = lambda name: sha((directory / name).read_bytes())  # noqa: E731
    (directory / "archive.sha256").write_text(digest("archive.db") + "  archive.db\n")
    (directory / "readings.sha256").write_text(digest("reviewed.json") + "  reviewed.json\n")
    return {name: digest(name) for name in ("archive.sha256", "readings.sha256")}


class Fixture(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.n = 0

    def tearDown(self):
        self._tmp.cleanup()

    def build(self, change=None, as_of=AS_OF):
        s = state()
        if change:
            change(s)
        self.n += 1
        directory = self.root / str(self.n)
        directory.mkdir()
        pins = write(directory, s)
        return directory, pins, retrieval.load_index(directory, as_of, pins=pins)

    def excluded(self, change, as_of=AS_OF):
        _, _, index = self.build(change, as_of)
        return index


class Normal(Fixture):
    def test_unchanged_fixture_keeps_every_record(self):
        _, _, index = self.build()
        self.assertEqual((index.size, index.status, index.excluded), (4, "ready", {}))
        self.assertFalse(index.provenance["eligibleForPromotion"])
        self.assertTrue(index.provenance["modelReviewOnly"])

    def test_chinese_and_english_prompts_find_their_case(self):
        _, _, index = self.build()
        self.assertEqual(index.search("阴性对照表现异常怎么办")[0]["id"], "S2")
        self.assertEqual(index.search("How should a negative control exposure be interpreted?")[0]["id"], "S2")
        self.assertEqual(index.search("What standard deviation should a sample size use?")[0]["id"], "S3")

    def test_hits_carry_exactly_the_reader_fields_nonempty(self):
        _, _, index = self.build()
        hits = index.search("sample size attrition follow-up 样本量", limit=10)
        self.assertGreaterEqual(len(hits), 2)
        for h in hits:
            self.assertEqual(set(h), KEYS)
            self.assertTrue(all(h[k] for k in KEYS - {"score"}))
            self.assertGreater(h["score"], 0)
        self.assertEqual([h["score"] for h in hits], sorted((h["score"] for h in hits), reverse=True))
        self.assertTrue(hits[0]["useRisk"].startswith("Do not generalise"))

    def test_limit_and_determinism(self):
        _, _, index = self.build()
        prompt = "trial sample size control data"
        self.assertLessEqual(len(index.search(prompt, limit=1)), 1)
        self.assertEqual(index.search(prompt), index.search(prompt))
        self.assertEqual(index.search(prompt, limit=0), [])
        with self.assertRaises(ValueError):
            index.search(prompt, limit=-1)
        with self.assertRaises(TypeError):
            index.search(None)

    def test_inflection_matches_without_a_vocabulary(self):
        _, _, index = self.build()
        self.assertEqual(index.search("randomization")[0]["id"], "S4")  # fixture spells it "Randomisation"


class Counterexample(Fixture):
    def test_all_punctuation_records_have_no_searchable_terms(self):
        blank = dict.fromkeys(retrieval.FIELDS, "…")
        rows = [dict(blank, id=str(i), pmcid="PMC1") for i in range(3)]
        self.assertEqual(retrieval.DevelopmentCaseIndex(rows, {}, {}).search("trial"), [])
        rows[0]["question"] = "trial"
        hits = retrieval.DevelopmentCaseIndex(rows, {}, {}).search("trial")
        self.assertEqual([r["id"] for r in hits], ["0"])


    def test_prompt_sharing_no_term_returns_empty(self):
        _, _, index = self.build()
        for prompt in ("", "   ", "？！。", "xyzzy qwv", "猫狗"):
            self.assertEqual(index.search(prompt), [], prompt)

    def test_term_in_half_or_more_cases_carries_no_weight(self):
        _, _, index = self.build()
        # "trial" or a trigram of it occurs in most cases: alone it cannot rank anything. The positive control
        # "intellectual" occurs once.
        self.assertEqual(index.search("the"), [])
        self.assertEqual([h["id"] for h in index.search("intellectual")], ["S2"])

    def test_only_the_prompt_is_read(self):
        _, _, index = self.build()
        self.assertEqual(index.search("S2 PMC100002"), [])  # ids and article identifiers are not indexed


class Retraction(Fixture):
    def test_retracted_article_removes_all_its_cases_and_only_those(self):
        def change(s):
            s["updates"]["PMC100003"].update(status="retracted", notices=[{"type": "retraction"}])
        index = self.excluded(change)
        self.assertEqual(index.excluded, {"S3": "withdrawn", "S4": "withdrawn"})
        self.assertEqual(index.size, 2)
        self.assertNotIn("S3", [h["id"] for h in index.search("样本量 标准差 sample size standard deviation", limit=10)])

    def test_retraction_outranks_a_local_defect(self):
        def change(s):
            s["updates"]["PMC100002"]["status"] = "retracted"
            s["reviewed"]["records"][1]["review"]["verdict"] = "partial"
            s["docs"].pop("PMC100002")
        self.assertEqual(self.excluded(change).excluded, {"S2": "withdrawn"})

    def test_correction_or_other_notice_needs_review(self):
        def change(s):
            s["updates"]["PMC100001"].update(status="corrected", notices=[{"type": "correction"}])
        self.assertEqual(self.excluded(change).excluded, {"S1": "review"})


class Mutation(Fixture):
    def mutate(self, edit, reason, ids=("S1",)):
        index = self.excluded(edit)
        self.assertEqual(index.excluded, {i: reason for i in ids})
        self.assertEqual(index.size, 4 - len(ids))

    def test_new_article_version_is_revised(self):
        self.mutate(lambda s: s["docs"]["PMC100001"].update(sha256=sha(b"version 2")), "revised")

    def test_changed_anchor_text_is_unverified(self):
        def edit(s):
            s["docs"]["PMC100001"]["pointers"]["p2"][2] = sha(b"rewritten paragraph")
        self.mutate(edit, "unverified")

    def test_missing_anchor_is_unverified(self):
        self.mutate(lambda s: s["docs"]["PMC100001"]["pointers"].pop("p2"), "unverified")

    def test_anchor_list_disagreeing_with_pins(self):
        self.mutate(lambda s: s["reviewed"]["records"][0]["anchors"].pop(), "reader-changed")

    def test_evidence_pins_must_cover_every_listed_anchor(self):
        self.mutate(lambda s: s["reviewed"]["records"][0]["evidence"]["anchors"].pop("p2"), "anchor-list")

    def test_edited_reader_text_without_new_revision(self):
        self.mutate(lambda s: s["reviewed"]["records"][0].update(use="A stronger, unreviewed recommendation."),
                    "reader-changed")

    def test_silent_revision_reusing_the_first_review(self):
        def edit(s):
            r = s["reviewed"]["records"][0]
            r["use"] = "Revised wording."
            r["revision"] = revision(r)  # digest updated, but revised stays False and the first review is reused
        self.mutate(edit, "reader-changed")

    def test_revised_record_needs_its_new_review(self):
        def edit(s):
            r = s["reviewed"]["records"][0]
            r["use"] = "Revised wording."
            r["revision"] = revision({k: v for k, v in r.items()})
            r["revised"], r["review"] = True, None
        self.mutate(edit, "review-pending")

    def test_revised_record_with_supported_review_is_kept(self):
        def edit(s):
            r = s["reviewed"]["records"][0]
            r["use"] = "Revised wording."
            r["revision"] = revision(r)
            r["revised"] = True
            r["review"] = dict(r["review"], reason="Second review of the revision.")
        _, _, index = self.build(edit)
        self.assertEqual(index.excluded, {})
        self.assertEqual(index.search("revised wording")[0]["use"], "Revised wording.")

    def test_unsupported_verdict(self):
        self.mutate(lambda s: s["reviewed"]["records"][0]["review"].update(verdict="partial"), "review-not-supported")

    def test_empty_reader_field(self):
        self.mutate(lambda s: s["reviewed"]["records"][0]["review"].update(useRisk=" "), "reader-empty")
        self.mutate(lambda s: s["reviewed"]["records"][0].update(question=""), "reader-empty")

    def test_scope_breach(self):
        self.mutate(lambda s: s["reviewed"]["records"][0].update(blind=True), "scope")

    def test_missing_article(self):
        self.mutate(lambda s: s["docs"].pop("PMC100001"), "archive-missing")

    def test_held_article(self):
        self.mutate(lambda s: s["holds"].add("PMC100001"), "held")

    def test_unchecked_notice(self):
        self.mutate(lambda s: s["updates"].pop("PMC100001"), "notice-unchecked")

    def test_identity_mismatch(self):
        self.mutate(lambda s: s["docs"]["PMC100001"].update(doi="10.1000/other"), "article-identity")

    def test_stale_and_future_checks(self):
        self.mutate(lambda s: s["updates"]["PMC100001"].update(checked="2026-11-13"), "stale")
        self.mutate(lambda s: s["updates"]["PMC100001"].update(checked="2026-12-14"), "stale")
        _, _, index = self.build(lambda s: s["updates"]["PMC100001"].update(checked="2026-11-14"))
        self.assertEqual(index.excluded, {})  # 29 days old is still current

    def test_malformed_record_is_local(self):
        def edit(s):
            s["reviewed"]["records"][0]["evidence"]["pmcid"] = "PMC999"
        self.mutate(edit, "malformed")


class GlobalFault(Fixture):
    def refuse(self, damage, code):
        self.n += 1
        directory = self.root / ("g" + str(self.n))
        directory.mkdir()
        pins = write(directory, state())
        damage(directory, pins)
        with self.assertRaises(retrieval.IntegrityError) as caught:
            retrieval.load_index(directory, AS_OF, pins=pins)
        self.assertEqual(str(caught.exception), code)

    def test_changed_reviewed_json(self):
        def damage(d, _):
            data = (d / "reviewed.json").read_bytes().replace(b"Report participant", b"Report Participant")
            (d / "reviewed.json").write_bytes(data)
        self.refuse(damage, "changed:reviewed.json")

    def test_changed_archive(self):
        def damage(d, _):
            db = sqlite3.connect(d / "archive.db")
            db.execute("update docs set doi='10.1000/x' where pmcid='PMC100001'")
            db.commit()
            db.close()
        self.refuse(damage, "changed:archive.db")

    def test_rewritten_listing_does_not_launder_a_change(self):
        def damage(d, _):
            (d / "reviewed.json").write_text("{}")
            (d / "readings.sha256").write_text(sha(b"{}") + "  reviewed.json\n")
        self.refuse(damage, "pin:readings.sha256")

    def test_missing_files(self):
        self.refuse(lambda d, _: (d / "archive.db").unlink(), "missing:archive.db")
        self.refuse(lambda d, _: (d / "updates.json").unlink(), "missing:updates.json")
        self.refuse(lambda d, _: (d / "archive.sha256").unlink(), "missing:archive.sha256")

    def test_malformed_notices(self):
        self.refuse(lambda d, _: (d / "updates.json").write_text("[]"), "malformed:updates.json")
        self.refuse(lambda d, _: (d / "updates.json").write_text('{"PMC100001": {"status": "none-found"}}'),
                    "malformed:updates.json")

    def test_promotion_eligible_snapshot(self):
        def damage(d, pins):
            s = state()
            s["reviewed"]["eligibleForPromotion"] = True
            for p in d.iterdir():
                p.unlink()
            pins.update(write(d, s))
        self.refuse(damage, "scope:reviewed.json")

    def test_duplicate_ids(self):
        def damage(d, pins):
            s = state()
            s["reviewed"]["records"].append(copy.deepcopy(s["reviewed"]["records"][0]))
            for p in d.iterdir():
                p.unlink()
            pins.update(write(d, s))
        self.refuse(damage, "duplicate-id:reviewed.json")

    def test_default_pins_refuse_a_synthetic_snapshot(self):
        directory = self.root / "d"
        directory.mkdir()
        write(directory, state())
        with self.assertRaises(retrieval.IntegrityError):
            retrieval.load_index(directory, AS_OF)

    def test_bad_date_is_a_caller_error(self):
        directory = self.root / "e"
        directory.mkdir()
        pins = write(directory, state())
        with self.assertRaises(ValueError):
            retrieval.load_index(directory, "13/12/2026", pins=pins)


class ZeroSample(Fixture):
    def test_no_records(self):
        _, _, index = self.build(lambda s: s["reviewed"].update(records=[]))
        self.assertEqual((index.size, index.status, index.excluded), (0, "empty", {}))
        self.assertEqual(index.search("negative control 阴性对照"), [])

    def test_every_record_excluded(self):
        _, _, index = self.build(as_of="2027-01-20")
        self.assertEqual((index.size, index.status), (0, "empty"))
        self.assertEqual(set(index.excluded.values()), {"stale"})
        self.assertEqual(index.search("negative control 阴性对照"), [])


class Isolation(unittest.TestCase):
    def test_standard_library_only_and_no_network_or_process(self):
        tree = ast.parse((HERE / "retrieval.py").read_text())
        names = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        names |= {n.module.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) and n.module}
        self.assertFalse(names & {"socket", "urllib", "http", "requests", "subprocess", "ssl", "asyncio"})
        self.assertTrue(names <= set(sys.stdlib_module_names) | {"__future__"}, names)

    def test_reuses_the_shared_statement_review(self):
        sys.path.insert(0, str(HERE.parent))
        import oa_evidence
        self.assertEqual(retrieval.review_statement.__code__.co_code, oa_evidence.review_statement.__code__.co_code)


@unittest.skipUnless((REAL / "reviewed.json").is_file(), "frozen learning-review snapshot not present")
class RealSnapshot(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.index = retrieval.load_index(REAL, AS_OF)
        cls.records = json.loads((REAL / "reviewed.json").read_text())["records"]

    def test_all_forty_verify_on_the_review_date(self):
        self.assertEqual((self.index.size, self.index.excluded), (40, {}))

    def test_each_question_finds_its_own_case(self):
        for r in self.records:
            hits = self.index.search(r["question"])
            self.assertEqual(hits[0]["id"], r["id"])
            self.assertTrue(all(set(h) == KEYS and all(h[k] for k in KEYS - {"score"}) for h in hits))

    def test_snapshot_goes_stale_after_thirty_days(self):
        index = retrieval.load_index(REAL, "2027-01-12")
        self.assertEqual((index.size, set(index.excluded.values())), (0, {"stale"}))
        self.assertEqual(index.search(self.records[0]["question"]), [])
        self.assertEqual(retrieval.load_index(REAL, "2027-01-11").size, 40)


if __name__ == "__main__":
    unittest.main()
