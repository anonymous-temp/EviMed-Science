"""End-to-end and property tests for the unified 12-tool paper-method-manifest/3 suite."""
from __future__ import annotations

import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
OPEN_SCIENCE = HERE.parents[1]
MANIFESTS = HERE / "manifests"
REGISTRATION = MANIFESTS / "registration.json"
DECIDE_MJS = HERE / "replication" / "decide.mjs"

if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import method_suite as ms  # noqa: E402


class ManifestCoverageAndValidation(unittest.TestCase):
    def test_all_twelve_public_tools_have_valid_manifests_and_matching_registration(self):
        manifests = ms.load_manifests(MANIFESTS)
        self.assertEqual([m["toolId"] for m in manifests], list(ms.ALL_TOOLS))
        self.assertEqual(len(manifests), 12)
        for manifest in manifests:
            summary = ms.validate_manifest(manifest, as_of="2026-12-18")
            self.assertGreaterEqual(summary["developmentFamilies"], 1, manifest["toolId"])
            self.assertGreaterEqual(summary["confirmationFamilies"], 1, manifest["toolId"])
            self.assertTrue(summary["directionalOnly"], manifest["toolId"])

        reg = json.loads(REGISTRATION.read_text(encoding="utf-8"))
        self.assertEqual(reg["corpusDigest"], ms.build_registration(manifests)["corpusDigest"])

    def test_zero_cases_manifest_is_refused(self):
        bad = copy.deepcopy(ms.load_manifests(MANIFESTS, ["meta-analysis"])[0])
        bad["cases"] = []
        with self.assertRaisesRegex(ValueError, "manifest_empty_cases"):
            ms.validate_manifest(bad)

    def test_hygiene_mutations_fail_closed(self):
        base = ms.load_manifests(MANIFESTS, ["adr-analysis"])[0]

        # 1. Stale retraction check (>30 days old) fails closed
        stale = copy.deepcopy(base)
        stale["cases"][0]["source"]["retraction"]["checkedAt"] = "2026-10-01"
        with self.assertRaisesRegex(ValueError, "retraction_check_stale"):
            ms.validate_manifest(stale, as_of="2026-12-18", max_age_days=30)

        # 2. Restricted license on reproduction case fails closed
        closed = copy.deepcopy(base)
        closed["cases"][0]["source"]["license"] = "all-rights-reserved"
        with self.assertRaisesRegex(ValueError, "license_restricted"):
            ms.validate_manifest(closed)

        # 3. Dev and confirmation sharing a researchFamily fails closed
        overlap = copy.deepcopy(base)
        overlap["cases"][1]["researchFamily"] = overlap["cases"][0]["researchFamily"]
        with self.assertRaisesRegex(ValueError, "isolation_dev_confirmation_overlap"):
            ms.validate_manifest(overlap)

        # 4. Two distinct researchFamilies linked by a shared NCT trial fail closed (B1)
        trial_cross = copy.deepcopy(base)
        trial_cross["cases"][0]["source"]["trials"] = ["NCT00777777"]
        trial_cross["cases"][1]["source"]["trials"] = ["NCT00777777"]
        with self.assertRaisesRegex(ValueError, "isolation_research_family_crossing"):
            ms.validate_manifest(trial_cross)

        # 5. Hidden reference leak in question fails closed
        leaked = copy.deepcopy(base)
        leaked["cases"][0]["task"]["question"] += " (paper prints 24.25)"
        with self.assertRaisesRegex(ValueError, "hidden_reference_leak"):
            ms.validate_manifest(leaked)


class EndToEndTwelveToolExecution(unittest.TestCase):
    def test_all_twelve_tools_execute_offline_and_integrate_with_decide_mjs(self):
        with tempfile.TemporaryDirectory(prefix="rsi-12tool-test-") as tmp:
            out_dir = Path(tmp)
            report = ms.run_suite(MANIFESTS, REGISTRATION, out_dir, as_of="2026-12-18")
            summary = report["suiteSummary"]
            self.assertEqual(summary["toolCount"], 12)
            self.assertEqual(set(summary["toolsCovered"]), set(ms.ALL_TOOLS))
            for tool_id, tool_info in summary["tools"].items():
                self.assertTrue(tool_info["devCardVerified"], tool_id)
                self.assertEqual(tool_info["confirmationJointPassed"], tool_info["confirmationTotal"], tool_id)
                self.assertGreaterEqual(tool_info["confirmationTotal"], 1, tool_id)

            # Verify zero-cost accounting
            self.assertEqual(report["arms"]["verified-method"]["cost"], {"cny": 0.0, "rowsWithUnknownCost": 0})
            self.assertEqual(report["arms"]["existing"]["cost"], {"cny": 0.0, "rowsWithUnknownCost": 0})

            # Pipe emitted report bundle directly through decide.mjs
            proc = subprocess.run(
                [
                    "node",
                    str(DECIDE_MJS),
                    "--report",
                    str(out_dir / "report.json"),
                    "--registration",
                    str(out_dir / "registration.json"),
                    "--cards",
                    str(out_dir / "card-verification.json"),
                ],
                cwd=OPEN_SCIENCE,
                capture_output=True,
                text=True,
                check=True,
            )
            decision = json.loads(proc.stdout)
            self.assertEqual(decision["schema"], "paper-replication-decision/2")
            self.assertEqual(decision["refusals"], [])
            self.assertEqual(decision["methodConformance"]["executedRows"]["mismatch"], 0)
            self.assertEqual(decision["methodConformance"]["numericPassNotJoint"], [])
            self.assertEqual(decision["productionPromotionEligible"], False)
            self.assertEqual(decision["promotableTracks"], [])


if __name__ == "__main__":
    unittest.main()
