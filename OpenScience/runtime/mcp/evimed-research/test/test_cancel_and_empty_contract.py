"""Witness tests for A3 (empty result never passes silently as negative finding),
A4 ({count: 0, rows: []} is empty, not adapter_contract_invalid), specialist cancel,
and gateway NCBI rate-tier pacing."""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

MCP_DIR = Path(__file__).resolve().parents[1]
if str(MCP_DIR) not in sys.path:
    sys.path.insert(0, str(MCP_DIR))

import public_sources  # noqa: E402
import server  # noqa: E402
import specialist_jobs  # noqa: E402


class TestCancelAndEmptyContract(unittest.TestCase):
    def test_a3_empty_success_without_sources_cannot_pass_as_unqualified_negative_finding(self):
        body = {
            "status": "success",
            "summary": "No association found between drug X and event Y.",
            "data": {"items": []},
        }
        normalized = server._normalize_tool_result(
            "literature_search", body, {"query": "drug X event Y"}, {}
        )
        self.assertEqual(normalized["status"], "warning")
        self.assertTrue(normalized.get("warnings"), "must warn that empty != negative finding")
        self.assertEqual(normalized["data"]["outcome"]["state"], "empty")
        self.assertEqual(normalized["data"]["outcome"]["returned"], 0)

    def test_a4_zero_count_empty_rows_is_classified_as_empty_not_contract_invalid(self):
        self.assertTrue(server._is_empty_data({"count": 0, "rows": []}))
        self.assertFalse(server._is_empty_data({"count": 1, "rows": [{"id": "1"}]}))
        body = {
            "status": "success",
            "summary": "0 matching rows returned.",
            "data": {"count": 0, "rows": []},
        }
        normalized = server._normalize_tool_result(
            "literature_search", body, {"query": "rare term"}, {}
        )
        self.assertNotEqual(normalized.get("error", {}).get("code"), "adapter_contract_invalid")
        self.assertEqual(normalized["status"], "warning")
        self.assertEqual(normalized["data"]["outcome"]["state"], "empty")

    def test_all_six_specialist_tool_schemas_advertise_cancel_action(self):
        specialist_names = {
            "meta_analysis",
            "mendelian_randomization",
            "bibliometric_analysis",
            "research_topic_selection",
            "peer_review",
            "drug_safety_analysis",
        }
        tools = server.TOOLS
        for name in specialist_names:
            enum = tools[name]["inputSchema"]["properties"]["action"]["enum"]
            self.assertIn("cancel", enum, f"{name} schema must include cancel action")

    def test_local_specialist_jobs_cancel_queued_and_idempotent_terminal(self):
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.dict(os.environ, {"OPEN_SCIENCE_WORKSPACE_DIR": tmp}):
                spec = specialist_jobs.SPECS["research_topic_selection"]
                job_id = "topic-localcancel01"
                _workspace_dir, state_path, log_path = specialist_jobs._paths(spec, job_id)
                state_path.parent.mkdir(parents=True, exist_ok=True)
                specialist_jobs._atomic_json(
                    state_path,
                    {
                        "tool": "research_topic_selection",
                        "jobId": job_id,
                        "status": "queued",
                        "workspace": tmp,
                        "outputRoot": str(state_path.parent),
                        "logPath": str(log_path),
                        "createdAt": specialist_jobs._now(),
                        "updatedAt": specialist_jobs._now(),
                    },
                )
                canceled = specialist_jobs.call(
                    "research_topic_selection", {"action": "cancel", "jobId": job_id}
                )
                self.assertEqual(canceled["status"], "success")
                self.assertEqual(canceled["data"]["jobStatus"], "canceled")
                self.assertEqual(canceled["data"]["previousStatus"], "queued")

                status_resp = specialist_jobs.call(
                    "research_topic_selection", {"action": "status", "jobId": job_id}
                )
                self.assertEqual(status_resp["status"], "warning")
                self.assertEqual(status_resp["data"]["jobStatus"], "canceled")

                second = specialist_jobs.call(
                    "research_topic_selection", {"action": "cancel", "jobId": job_id}
                )
                self.assertEqual(second["status"], "success")
                self.assertTrue(second["data"]["alreadyTerminal"])

    def test_ncbi_gateway_rate_tier_hint_accelerates_pacing_without_exposing_key(self):
        orig = public_sources._NCBI_GATEWAY_KEYED
        try:
            public_sources._NCBI_GATEWAY_KEYED = False
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("NCBI_API_KEY", None)
                os.environ.pop("EVIMED_NCBI_RATE_PER_SEC", None)
                self.assertAlmostEqual(public_sources._ncbi_minimum_interval(), 0.34)
                public_sources._observe_ncbi_rate_tier(
                    "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi",
                    {"x-evimed-credential-mode": "managed"},
                )
                self.assertAlmostEqual(public_sources._ncbi_minimum_interval(), 0.11)
            with mock.patch.dict(os.environ, {"EVIMED_NCBI_RATE_PER_SEC": "8"}):
                self.assertAlmostEqual(public_sources._ncbi_minimum_interval(), 0.125)
        finally:
            public_sources._NCBI_GATEWAY_KEYED = orig


if __name__ == "__main__":
    unittest.main()
