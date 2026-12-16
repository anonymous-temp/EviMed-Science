"""Controls for local article review and exposure by research family."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from evimed_fulltext import reconcile


class FullTextIntake(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name)
        (self.folder / "nlm").mkdir()
        self.identity = dict(pmcid="PMC123", pmid="42", doi="10.1234/demo")
        self.queue = [dict(self.identity, titleInPilot="False", quarantineReason="")]
        self.screen = [dict(pmc="PMC123", pmid="42", doi="10.1234/demo", tracks=["meta"], reviewGroup="family-a",
                            status="awaiting-family-and-rights-review", reasons=[])]
        self.article = b"""<article><front><article-meta><article-id pub-id-type="pmid">42</article-id>
            <article-id pub-id-type="doi">10.1234/DEMO</article-id><article-id pub-id-type="pmc">123</article-id>
            <permissions><license/></permissions></article-meta></front><body><p>Fixture text</p></body></article>"""
        listing = b"<listing><IsTruncated>false</IsTruncated><CommonPrefixes><Prefix>PMC123.1/</Prefix></CommonPrefixes></listing>"
        self.deposit = dict(pmcid="PMC123", status="recorded", versions=[1],
                            versionListSha256=self.write("nlm/PMC123-versions.xml", listing))
        self.metadata = dict(self.identity, is_retracted=False, is_manuscript=False, version=1,
                             license_code="CC BY", is_pmc_openaccess=True)
        self.body = dict(self.identity, track="meta", sha256=self.write("PMC123.xml", self.article))
        self.pin_metadata()
        self.updates = {"10.1234/demo": dict(status="none-found", total=0, notices=[])}

    def pin_metadata(self):
        self.body["nlmMetadataDigest"] = self.write("nlm/PMC123.json", json.dumps(self.metadata).encode())

    def write(self, name, data):
        (self.folder / name).write_bytes(data)
        return hashlib.sha256(data).hexdigest()

    def run_review(self):
        return reconcile(self.screen, self.queue, [self.body], [self.deposit], self.updates, self.folder, {"PMC123"}, "test")

    def state(self):
        return self.run_review()["intake"][0]["review"]

    def test_exposure_propagates_to_linked_studies_and_never_grants_eligibility(self):
        self.screen.append(dict(self.screen[0], pmid="51", pmc=None, doi=None))
        self.queue.append(dict(self.queue[0], pmid="51", pmcid="", doi=""))
        report = self.run_review()
        self.assertIn("pmid:51", report["entries"][1]["identifiers"])
        self.assertNotIn("Fixture text", json.dumps(report))
        entry, = report["intake"]
        self.assertEqual(entry["review"], "review-candidate")
        self.assertTrue(entry["exposed"])
        self.assertFalse(entry["blind"] or entry["eligibleForPromotion"])

    def test_a_changed_body_or_another_papers_ids_never_pass(self):
        data = self.article.replace(b">42<", b">43<")
        sha = self.write("PMC123.xml", data)
        self.assertEqual(self.state(), "source-unverified")
        self.body["sha256"] = sha
        self.assertEqual(self.state(), "identity-review")

    def test_incomplete_listings_and_missing_or_positive_notices_need_review(self):
        for value in ({}, {"status": "retracted"}, {"status": "none-found", "total": 1, "notices": []}):
            self.updates["10.1234/demo"] = value
            self.assertEqual(self.state(), "notice-review")
        self.updates["10.1234/demo"] = dict(status="none-found", total=0, notices=[])
        self.deposit["versions"] = [1, 2]
        self.assertEqual(self.state(), "version-review")
        self.deposit["versions"] = [1]
        self.deposit["versionListSha256"] = self.write("nlm/PMC123-versions.xml", b"<listing/>")
        self.assertEqual(self.state(), "version-review")

    def test_rights_and_status_changes_require_review_even_if_the_digest_is_current(self):
        for name, value in (("license_code", "CC BY-NC"), ("is_pmc_openaccess", False), ("is_retracted", True)):
            old, self.metadata[name] = self.metadata[name], value
            self.pin_metadata()
            self.assertNotEqual(self.state(), "review-candidate")
            self.metadata[name] = old

    def test_empty_or_duplicated_inventory_and_quarantined_discovery_are_refused(self):
        for rows in ([], self.queue * 2, [dict(self.queue[0], quarantineReason="notice")],
                     [dict(self.queue[0], titleInPilot="True")]):
            self.queue = rows
            with self.assertRaises(ValueError):
                self.run_review()
