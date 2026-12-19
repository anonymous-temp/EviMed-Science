"""Unit and property tests for unified literature identity, retraction, license, and family hygiene."""
from __future__ import annotations

import itertools
import random
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import evimed_candidates  # noqa: E402
import source_hygiene as sh  # noqa: E402


class IdentifierNormalization(unittest.TestCase):
    def test_doi_normalization_strips_prefixes_and_lowercases(self):
        expected = "10.1056/nejm198907203210301"
        for raw in (
            "10.1056/NEJM198907203210301",
            "doi:10.1056/NEJM198907203210301",
            "https://doi.org/10.1056/NEJM198907203210301",
            "http://dx.doi.org/10.1056/NEJM198907203210301",
            "  DOI: https://dx.doi.org/10.1056/NEJM198907203210301  ",
        ):
            self.assertEqual(sh.normalize_doi(raw), expected, raw)
        for bad in ("", "not-a-doi", "10.1234", None, 123):
            self.assertIsNone(sh.normalize_doi(bad), str(bad))

    def test_pmid_pmcid_and_registration_extraction(self):
        self.assertEqual(sh.normalize_pmid("12345678"), "12345678")
        self.assertEqual(sh.normalize_pmid("PMID: 98765"), "98765")
        self.assertIsNone(sh.normalize_pmid("01234"))
        self.assertIsNone(sh.normalize_pmid("1234567890"))
        self.assertIsNone(sh.normalize_pmid(True))
        self.assertEqual(sh.normalize_pmcid("pmc12345"), "PMC12345")
        self.assertEqual(sh.normalize_pmcid("pmcid:PMC987654"), "PMC987654")
        self.assertIsNone(sh.normalize_pmcid("12345"))

        regs = sh.extract_registration_ids([
            "Trial NCT01234567 and ISRCTN87654321",
            "PROSPERO CRD42023123456; ChiCTR2000034567; UMIN000012345",
            "ACTRN12619000123456; EudraCT 2020-001234-56; DRKS00012345; jRCTs031200123; CTRI/2021/05/033456",
        ])
        self.assertTrue({
            "NCT01234567",
            "ISRCTN87654321",
            "CRD42023123456",
            "CHICTR2000034567",
            "UMIN000012345",
            "ACTRN12619000123456",
            "EUDRACT-2020-001234-56",
            "DRKS00012345",
            "JRCTS031200123",
            "CTRI/2021/05/033456",
        } <= regs, regs)


class RetractionAndLicense(unittest.TestCase):
    def test_worst_status_wins_and_unknown_never_masks_as_clear(self):
        self.assertEqual(sh.rank_retraction_status(["none-found", "retracted"]), "retracted")
        self.assertEqual(sh.rank_retraction_status(["none-found", "expression-of-concern"]), "expression-of-concern")
        self.assertEqual(sh.rank_retraction_status(["none-found", "unknown"]), "unknown")
        self.assertEqual(sh.rank_retraction_status(["none-found", "made-up-status"]), "unknown")
        self.assertEqual(sh.rank_retraction_status(["unknown", "retracted"]), "retracted")
        self.assertEqual(sh.rank_retraction_status([]), "unknown")
        self.assertEqual(sh.rank_crossref_updates(["correction", "retraction"]), "retracted")
        self.assertEqual(sh.rank_crossref_updates([]), "none-found")

    def test_retraction_clearance_enforces_status_freshness_and_future_date(self):
        ok = sh.check_retraction_clearance(
            {"status": "none-found", "checkedAt": "2026-12-01"},
            as_of="2026-12-18",
            max_age_days=30,
        )
        self.assertTrue(ok["cleared"])
        self.assertEqual(ok["ageDays"], 17)

        stale = sh.check_retraction_clearance(
            {"status": "none-found", "checkedAt": "2026-11-01"},
            as_of="2026-12-18",
            max_age_days=30,
        )
        self.assertFalse(stale["cleared"])
        self.assertEqual(stale["reason"], "retraction_check_stale")

        future = sh.check_retraction_clearance(
            {"status": "none-found", "checkedAt": "2026-12-25"},
            as_of="2026-12-18",
            max_age_days=30,
        )
        self.assertFalse(future["cleared"])
        self.assertEqual(future["reason"], "retraction_checked_at_future")

        retracted = sh.check_retraction_clearance({"status": "retracted", "checkedAt": "2026-12-18"}, as_of="2026-12-18")
        self.assertFalse(retracted["cleared"])
        self.assertEqual(retracted["reason"], "retraction_retracted")

        probe_real = sh.check_retraction_clearance({"status": "not-applicable-probe"}, synthetic=False)
        self.assertFalse(probe_real["cleared"])
        probe_synth = sh.check_retraction_clearance({"status": "not-applicable-probe"}, synthetic=True)
        self.assertTrue(probe_synth["cleared"])

    def test_license_clearance_fails_closed(self):
        self.assertTrue(sh.check_license({"license": "CC-BY-4.0"})["cleared"])
        self.assertTrue(sh.check_license({"license": "CC0-1.0"})["cleared"])
        self.assertFalse(sh.check_license({"license": "CC-BY-NC-4.0"})["cleared"])
        self.assertFalse(sh.check_license({"license": "all-rights-reserved"})["cleared"])
        self.assertFalse(sh.check_license({})["cleared"])
        self.assertTrue(sh.check_license({}, synthetic=True)["cleared"])


class TransitiveStudyFamilyIsolation(unittest.TestCase):
    def test_b1_two_dois_sharing_trial_or_overlap_cannot_split_research_families(self):
        case_a = {
            "id": "trial-primary",
            "researchFamily": "doi:10.1000/trial-primary",
            "source": {"doi": "10.1000/trial-primary", "trials": ["NCT00019999"]},
        }
        case_b = {
            "id": "trial-secondary",
            "researchFamily": "doi:10.1000/trial-secondary",
            "source": {"doi": "10.1000/trial-secondary", "trials": ["NCT00019999"]},
        }
        with self.assertRaisesRegex(ValueError, "isolation_research_family_crossing"):
            sh.validate_family_isolation([case_a, case_b])

        # Positive control: same researchFamily is allowed.
        case_b_same = {**case_b, "researchFamily": "doi:10.1000/trial-primary"}
        clusters = sh.validate_family_isolation([case_a, case_b_same])
        self.assertEqual(len(clusters), 1)
        self.assertEqual(clusters[0]["members"], ["trial-primary", "trial-secondary"])

    def test_transitive_three_hop_chain_and_alias_spellings_are_caught_in_any_order(self):
        a = {"id": "a", "researchFamily": "doi:10.10/a", "source": {"doi": "10.10/a", "trials": ["NCT00011111"]}}
        b = {"id": "b", "researchFamily": "doi:10.10/a", "source": {"doi": "10.10/b", "trials": ["NCT00011111"], "pmid": "77777"}}
        c = {"id": "c", "researchFamily": "doi:10.10/c", "source": {"doi": "10.10/c", "pmid": "77777"}}
        for perm in itertools.permutations([a, b, c]):
            with self.assertRaisesRegex(ValueError, "isolation_research_family_crossing"):
                sh.validate_family_isolation(perm)

        # Alias spelling collision (uppercase / resolver URL)
        x = {"id": "x", "researchFamily": "doi:10.10/X", "source": {"doi": "10.10/x"}}
        y = {"id": "y", "researchFamily": "doi:https://doi.org/10.10/x", "source": {"doi": "10.10/x"}}
        with self.assertRaisesRegex(ValueError, "isolation_research_family_crossing"):
            sh.validate_family_isolation([x, y])

    def test_randomized_property_union_find_is_order_independent_and_propagates_exposure(self):
        rng = random.Random(20261218)
        records = [
            {"id": f"r{i}", "source": {"doi": f"10.5555/study-{i}", "trials": [f"NCT0000{i // 3:04d}"]}}
            for i in range(18)
        ]
        # Add cross-links between group 0 and group 1 via overlapId
        records[2]["source"]["overlapIds"] = ["cohort-alpha"]
        records[3]["source"]["overlapIds"] = ["cohort-alpha"]

        baseline = sh.cluster_study_families(records)
        for _ in range(25):
            shuffled = list(records)
            rng.shuffle(shuffled)
            self.assertEqual(sh.cluster_study_families(shuffled), baseline)

        # Exposure of r0 must quarantine all 6 transitively linked members r0..r5.
        quarantined = sh.check_exposure_leakage(baseline, ["https://doi.org/10.5555/STUDY-0"])
        self.assertEqual(len(quarantined), 1)
        self.assertEqual(quarantined[0]["members"], ["r0", "r1", "r2", "r3", "r4", "r5"])

    def test_evimed_candidates_quarantines_shared_overlap_and_non_nct_registrations(self):
        reg = {"roles": {"doi:10.1/confirm": "confirmation"}}
        rec1 = {"pmid": "101", "doi": "10.1/confirm", "types": set(), "links": [], "trials": {"ISRCTN12345678"}}
        rec2 = {"pmid": "102", "doi": "10.1/followup", "types": set(), "links": [], "trials": {"ISRCTN12345678"}}
        rec3 = {"pmid": "103", "doi": "10.1/clean", "types": set(), "links": [], "trials": set()}
        out = evimed_candidates.screen([{"track": "meta", "items": [rec1, rec2, rec3]}], [rec1, rec2, rec3], reg)
        by_pmid = {row["pmid"]: row for row in out["candidates"]}
        self.assertEqual(by_pmid["101"]["status"], "quarantine")
        self.assertEqual(by_pmid["102"]["status"], "quarantine")
        self.assertIn("registered-confirmation", by_pmid["102"]["reasons"])
        self.assertEqual(by_pmid["103"]["status"], "awaiting-family-and-rights-review")


if __name__ == "__main__":
    unittest.main()
