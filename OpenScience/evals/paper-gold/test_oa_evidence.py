"""Offline controls for source identity, retraction and overlapping comparisons."""
import hashlib
import itertools
import json
import sqlite3
import unittest

from oa_lookup import search
from oa_evidence import digest, figure_asset, inspect_article, locate, participant_union, read_anchor, review_statement, xml

BY = b'https://creativecommons.org/licenses/by/4.0/'
LIST = b'<list><Prefix>PMC2.</Prefix><IsTruncated>false</IsTruncated><CommonPrefixes><Prefix>PMC2.1/</Prefix></CommonPrefixes></list>'
ARTICLE = (b'<article article-type="research-article"><front><article-meta>'
           b'<article-id pub-id-type="pmcid">PMC2</article-id><article-id pub-id-type="doi">10.1/ABC</article-id>'
           b'<article-id pub-id-type="pmid">1</article-id><permissions><license>'
           b'<license_ref xmlns="http://www.niso.org/schemas/ali/1.0/" specific-use="textmining">'
           + BY + b'</license_ref><license-p>https://creativecommons.org/publicdomain/zero/1.0/</license-p>'
           b'</license></permissions></article-meta></front><body><sec sec-type="methods"><title>Methods</title>'
           b'<p>one <italic>two</italic></p><sec><title>Island</title><p>&#20013;&#25991;</p></sec>'
           b'<p>one two</p><table-wrap><caption><p>Data</p></caption></table-wrap></sec></body></article>')


def example(body=ARTICLE, listing=LIST, retracted=False):
    record = dict(pmcid="PMC2", pmid="1", doi="10.1/abc")
    meta = json.dumps(dict(record, version=1, is_retracted=retracted, is_pmc_openaccess=True, license_code="CC BY",
                           xml_url="s3://pmc-oa-opendata/PMC2.1/PMC2.1.xml?md5=" + hashlib.md5(body).hexdigest())).encode()
    return (dict(record, state="development", sha256=digest(body), metaSha256=digest(meta), versionSha256=digest(listing)),
            body, meta, listing)


class TestOA(unittest.TestCase):
    def test_control_and_nontransferable_permissions(self):
        inspect_article(*example())
        for url in [b"", BY.replace(b"/by/", b"/by-nc/"), BY.replace(b"/by/", b"/by-nd/"),
                    BY.replace(b"/by/", b"/by-nc-nd/"), b"https://invalid.example/by/4.0/"]:
            with self.assertRaises(ValueError):
                inspect_article(*example(ARTICLE.replace(BY, url)))
        with self.assertRaises(ValueError):
            inspect_article(*example(ARTICLE.replace(
                b"publicdomain/zero/1.0/", b"licenses/by-nc/4.0/")))

    def test_fail_closed_for_mutated_pins_wrong_fields_and_unreadable_body(self):
        for index in range(1, 4):
            args = list(example())
            args[index] += b" "
            with self.assertRaises(ValueError):
                inspect_article(*args)
        for args in [example(ARTICLE.replace(b"10.1/ABC", b"10.1/other")),
                     example(ARTICLE.replace(b"<body>", b"<other>").replace(b"</body>", b"</other>")),
                     example(listing=LIST.replace(b"false", b"true")), example(retracted=True),
                     example(listing=LIST.replace(b"PMC2.1/", b"PMC2.2/"))]:
            with self.assertRaises(ValueError):
                inspect_article(*args)
        args = example()
        args[0]["state"] = "reserve"
        with self.assertRaises(ValueError):
            inspect_article(*args)

    def test_all_nonempty_positions_roundtrip_and_mutations_fail(self):
        body, anchors, sections = locate(inspect_article(*example()))
        self.assertEqual(sections, [[None, "methods", "Methods"], [0, None, "Island"]])
        self.assertEqual([read_anchor(body, anchors, ref) for ref in anchors],
                         ["one two", "中文", "one two", "Data", "Data"])
        for ref, (a, b, _, _) in anchors.items():
            for pos in range(a, b):
                with self.assertRaises(ValueError):
                    read_anchor(body[:pos] + "!" + body[pos + 1:], anchors, ref)
        for invalid in (b'', b'<!DOCTYPE x [<!ENTITY test "t">]><x/>'):
            with self.assertRaises(ValueError):
                xml(invalid)

    def test_source_revision_retracts_dependent_claim_even_with_other_support(self):
        _, anchors, _ = locate(inspect_article(*example()))
        source = dict(pointers=anchors, checked="2026-12-01", notice="none-found", sha256=digest(ARTICLE))
        refs = [dict(pmcid=k, sha256=source["sha256"], anchors={"p1": anchors["p1"][2]}) for k in ("a", "b")]
        for order in itertools.permutations(refs):
            for change, status in [({}, "located"), ({"sha256": "new"}, "revised"), ({"notice": "corrected"}, "review"),
                                   ({"notice": "retracted"}, "withdrawn"), ({"notice": "unknown"}, "review"),
                                   ({"checked": "2026-11-13"}, "stale"), ({"checked": "2026-12-14"}, "stale"),
                                   ({"pointers": {}}, "unverified")]:
                result = review_statement(dict(a=source, b=dict(source, **change)), dict(evidence=order), "2026-12-13")
                self.assertEqual(result, status)
        self.assertEqual(review_statement({}, dict(evidence=[]), "2026-12-13"), "unverified")

    def test_radicals_hd_both_contrasts_survive_one_shared_randomisation(self):
        # Figure 1 in each CC BY article. 10.1016/S0140-6736(24)00548-8 and 00549-X.
        rows = [(1480, {"no": 571, "short-a": 579, "three-no": 166, "three-short": 164}),
                (1523, {"short-b": 597, "long": 600, "three-short": 164, "three-long": 162})]
        for order in itertools.permutations(rows):
            self.assertEqual(participant_union(order, enrolled=2839),
                             dict(participants=2839, duplicateAssignments=164, comparisons=2))
        split = dict(rows[1][1])
        split["second-short"] = split.pop("three-short")
        with self.assertRaisesRegex(ValueError, "exceeds-enrollment"):
            participant_union([rows[0], (1523, split)], enrolled=2839)
        with self.assertRaisesRegex(ValueError, "invalid-enrollment"):
            participant_union(rows, enrolled=True)
        with self.assertRaisesRegex(ValueError, "missing-comparisons"):
            participant_union(iter(()))
        with self.assertRaises(ValueError):
            participant_union([rows[0], (1524, {**rows[1][1], "three-short": 165})])
        for bad in ([], [(0, {})], [(30, {})], [(20, {"a": 5})], [(2, {"a": True, "b": 1})]):
            with self.assertRaises(ValueError):
                participant_union(bad)

    def test_generated_overlap_changes_union_only_by_shared_cells(self):
        for a, b, c in itertools.product(range(1, 7), repeat=3):
            result = participant_union([(a+b, {"x": a, "y": b}), (b+c, {"y": b, "z": c})])
            self.assertEqual(result["participants"], a+b+c)
            independent = participant_union([(a+b, {"x": a, "y": b}), (b+c, {"w": b, "z": c})])
            self.assertEqual(independent["participants"] - result["participants"], b)

    def test_figure_reference_is_specific_and_unambiguous(self):
        illustration = b'<graphic xmlns:l="http://www.w3.org/1999/xlink" l:href="trial-flow.jpg"/>'
        def figure(graphic):
            return xml(b'<fig id="F1">' + graphic + b'</fig>')
        self.assertEqual(figure_asset(figure(illustration), "F1"), "trial-flow.jpg")
        for contents, key in [(b"", "F1"), (illustration, "F2"), (illustration * 2, "F1")]:
            with self.assertRaises(ValueError):
                figure_asset(figure(contents), key)

    def test_lookup_retains_literal_intersection_and_never_defaults_to_all_articles(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.executescript("""
          CREATE VIRTUAL TABLE terms USING fts5(content, content='', detail=none, columnsize=0);
          CREATE TABLE docs(id INTEGER PRIMARY KEY, pmcid, doi, journal, pubdate, title, family);
          INSERT INTO docs(id,pmcid,pubdate) VALUES(1,'PMC1','2024'),(2,'PMC2','2025'),(3,'PMC3','2024');
          INSERT INTO terms(rowid,content) VALUES(1,'trial allocation'),(2,'trial'),(3,'Allocation trial');
        """)
        for words in itertools.permutations(["allocation", "trial"]):
            self.assertEqual([row["pmcid"] for row in search(db, words)], ["PMC1", "PMC3"])
        self.assertEqual(search(db, ["trial"], 1)[0]["pmcid"], "PMC2")
        self.assertEqual(search(db, ["trial", "missing"]), [])
        for words, limit in [([], 1), ([""], 1), (["trial OR allocation"], 1), (["*"], 1),
                             (["x"] * 17, 1), (["x"], 0), (["x"], True), (["x"], 101)]:
            with self.assertRaises(ValueError):
                search(db, words, limit)

    def test_metadata_only_reservation_is_not_isolated_from_citations_or_trials(self):
        import zlib
        from oa_lookup import linked_reservations

        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("""
          CREATE VIRTUAL TABLE terms USING fts5(content, content='', detail=none, columnsize=0);
          CREATE TABLE docs(id INTEGER PRIMARY KEY, pmcid, locators);
        """)
        reserved = {f"PMC{i}": dict(family=str(i), pmid=str(i), trials=[f"NCT{i}"], doi=f"10.1/a{i}")
                    for i in range(1, 6)}
        reserved["PMC3"]["family"] = "2"
        with self.assertRaisesRegex(ValueError, "no-development-articles"):
            linked_reservations(db, reserved)
        db.execute("INSERT INTO docs VALUES(1,'PMC100',?)", (zlib.compress(b'{"refs":["doi:10.1/A1"]}'),))
        db.execute("INSERT INTO terms(rowid,content) VALUES(1,'nct2 NCT50')")
        for order in (reserved, dict(reversed(list(reserved.items())))):
            result = linked_reservations(db, order, ["trial:NCT4"])
            self.assertEqual(result["PMC1"]["matches"][0][0], "reference")
            self.assertEqual(result["PMC2"]["matches"], [("trial-mention", "NCT2", "PMC100")])
            self.assertEqual(result["PMC3"], dict(linked=True, matches=[], blind=False))
            self.assertEqual(result["PMC4"]["matches"][0][0], "prior-or-direct")
            self.assertEqual(result["PMC5"], dict(linked=False, matches=[], blind=False))
        with self.assertRaisesRegex(ValueError, "empty-reserve"):
            linked_reservations(db, {})
        db.execute("UPDATE docs SET pmcid='PMC1'")
        with self.assertRaisesRegex(ValueError, "reserved-body"):
            linked_reservations(db, reserved)
