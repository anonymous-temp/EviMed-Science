#!/usr/bin/env python3
"""Tests of the stack definition's pure parts: the levers, the overlay, the pins, the readiness reading, the metrics reading. No Docker, no network.
Run: python3 -I -m unittest discover -s . -p "test_stack.py" (from this directory)."""
import importlib.util
import json
import os
import pathlib
import re
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
OPENSCIENCE = HERE.parents[2]
os.environ["LAB_WORK"] = tempfile.mkdtemp()
os.environ["LAB_SRC"] = str(OPENSCIENCE)
spec = importlib.util.spec_from_file_location("stack", HERE / "stack.py")
stack = importlib.util.module_from_spec(spec)
sys.modules["stack"] = stack
spec.loader.exec_module(stack)


class ContextEngine(unittest.TestCase):
    def test_memory_and_the_context_engine_are_on_as_in_production(self):
        overrides = stack.lab_overrides(3)
        for name in ("OPEN_SCIENCE_OPENVIKING_URL", "OPEN_SCIENCE_MEMORY_ENABLED"):
            self.assertNotIn(name, overrides, f"{name} is no longer a difference from production")
            self.assertNotIn(name, stack.PARITY)
        self.assertIn("evimed-openviking", stack.SERVICES)
        self.assertLess(stack.SERVICES.index("evimed-openviking"), stack.SERVICES.index("open-science-web"), "the engine is started before the control plane")
        self.assertEqual(stack.PARITY["OPEN_SCIENCE_MEMORY_INDEX_PROVIDER"], "openviking")
        self.assertEqual(stack.PARITY["OPEN_SCIENCE_OPENVIKING_ACCOUNT"], "evimed")
        # the levers production sets for the reranker and the recall budgets (the 2026-11-01 snapshot's values)
        self.assertEqual(stack.PARITY["OPEN_SCIENCE_MEMORY_RERANK_MODEL"], "qwen3-rerank")
        self.assertEqual(stack.PARITY["OPEN_SCIENCE_MEMORY_CONTEXT_LIMIT"], "8")

    def test_the_engine_image_is_the_pin_of_deps_version_and_the_compose_default(self):
        image = stack.openviking_image()
        pin = json.loads((OPENSCIENCE / "deps-version.json").read_text())["openviking"]
        self.assertEqual(image, f"ghcr.io/volcengine/openviking:{pin['imageTag']}@{pin['imageDigest']}")
        self.assertRegex(image, r"@sha256:[0-9a-f]{64}$")
        compose = (OPENSCIENCE / "deploy/web/docker-compose.yml").read_text()
        self.assertEqual(len(re.findall(re.escape(image), compose)), 2, "the base stack's engine and its init step name the same pin")

    def test_the_overlay_starts_the_engine_and_keeps_the_dataset_hosts_pinned(self):
        overlay = (HERE / "docker-compose.lab.yml").read_text()
        self.assertNotRegex(overlay, r'OPEN_SCIENCE_OPENVIKING_URL:\s*""')
        self.assertRegex(overlay, r"evimed-openviking:\s*\n\s*#[^\n]*\n\s*condition: service_started")
        self.assertIn('"huggingface.co:127.0.0.1"', overlay)


# The parser team's HTTP service and everything that addressed it, retired on 2026-12-12 when DeepSeek's OCR became the document reader.
RETIRED_PARSER_LEVERS = re.compile(r"OPEN_SCIENCE_(?:REQUIRE_)?DOCUMENT_PARSER(?:_[A-Z_]+)?")


class DocumentReader(unittest.TestCase):
    def test_the_lab_names_no_lever_secret_or_mount_of_the_retired_parser_service(self):
        overlay = (HERE / "docker-compose.lab.yml").read_text()
        self.assertEqual(RETIRED_PARSER_LEVERS.findall(overlay), [])
        self.assertNotIn("/run/secrets/document-parser", overlay)
        self.assertEqual([name for name in stack.PARITY if RETIRED_PARSER_LEVERS.fullmatch(name)], [])
        self.assertEqual([name for name in stack.lab_overrides(3) if RETIRED_PARSER_LEVERS.fullmatch(name)], [])
        self.assertEqual(RETIRED_PARSER_LEVERS.findall((HERE / "stack.py").read_text()), [])
        self.assertNotIn("document-parser.", (HERE / "make-bundle.sh").read_text(), "the bundle carries no parser address or token")
        for gone in ("PARSER_URL_FILE", "PARSER_PROBE", "tiny_pdf", "optional_secret"):
            self.assertFalse(hasattr(stack, gone), gone)

    def test_the_reader_needs_only_the_deepseek_key_the_base_stack_mounts(self):
        # the OCR levers production's ingestion overlay forwards are unset in production: the lab sets neither, so the defaults hold in both
        for name in ("OPEN_SCIENCE_DEEPSEEK_OCR_CONCURRENCY", "OPEN_SCIENCE_DEEPSEEK_OCR_TIMEOUT_MS"):
            self.assertIn(name, (OPENSCIENCE / "deploy/web/docker-compose.ingestion.yml").read_text())
            self.assertNotIn(name, stack.PARITY)
            self.assertNotIn(name, stack.lab_overrides(3))
        self.assertIn("OPEN_SCIENCE_DEEPSEEK_API_KEY_HOST_FILE", (HERE / "stack.py").read_text())
        compose = (OPENSCIENCE / "deploy/web/docker-compose.yml").read_text()
        self.assertIn("OPEN_SCIENCE_DEEPSEEK_API_KEY_FILE: /run/secrets/deepseek-api-key", compose)

    def test_the_readiness_entry_is_recorded_as_flags_and_bounded_words(self):
        data = {"checks": {"documentParser": {"ok": True, "configured": True, "reader": "deepseek-ocr", "localReader": True, "auth": "ok",
                                              "balance": "available", "state": "ready", "extra": "dropped", "warning": "has spaces, dropped"},
                           "modelGateway": {"ok": False, "code": "deepseek_release_receipt_invalid"}}}
        self.assertEqual(stack.document_reader_facts(data), {"read": True, "ok": True, "configured": True, "reader": "deepseek-ocr", "localReader": True,
                                                             "auth": "ok", "balance": "available", "state": "ready"})
        degraded = {"checks": {"documentParser": {"ok": True, "configured": True, "reader": "deepseek-ocr", "localReader": False, "auth": "rejected",
                                                  "balance": "unknown", "state": "degraded", "warning": "source_parser_auth_failed"}}}
        self.assertEqual(stack.document_reader_facts(degraded)["warning"], "source_parser_auth_failed")
        self.assertEqual(stack.document_reader_facts({"checks": {"documentParser": {"ok": True, "configured": False, "reader": "deepseek-ocr", "localReader": False, "state": "off"}}}),
                         {"read": True, "ok": True, "configured": False, "reader": "deepseek-ocr", "localReader": False, "state": "off"})
        for unreadable in ({}, {"checks": None}, {"checks": {"documentParser": "x"}}, None):
            self.assertEqual(stack.document_reader_facts(unreadable), {"read": False})
        self.assertEqual(stack.checks_not_ok(data), {"modelGateway": "deepseek_release_receipt_invalid"})
        self.assertEqual(stack.checks_not_ok({"checks": {"x": {"ok": False, "code": "not a word"}}}), {"x": "failed"})
        self.assertEqual(stack.checks_not_ok({"checks": []}), {})


class Metrics(unittest.TestCase):
    def test_commits_refusals_and_records_are_summed_from_the_exposition_text(self):
        text = "\n".join([
            "# HELP open_science_native_memory_turn_commits_total x",
            'open_science_native_memory_turn_commits_total{outcome="committed"} 2',
            'open_science_native_memory_turn_commits_total{outcome="scheduled"} 1',
            'open_science_native_memory_turn_commits_total{outcome="platform_started"} 7',
            'open_science_learning_trigger_refused_total{reason="automated"} 3',
            'open_science_learning_trigger_refused_total{reason="paused"} 1',
            "open_science_learning_evidence_observations_total 4",
            'open_science_learning_evidence_incidents_total{kind="x"} 1',
            "open_science_unrelated_total 99",
        ])
        self.assertEqual(stack.parse_metrics(text), {"read": True, "memoryTurnCommitted": 3.0, "memoryTurnPlatformStarted": 7.0, "learningRefused": 4.0, "learningRecorded": 5.0})
        self.assertEqual(stack.parse_metrics(""), {"read": True, "memoryTurnCommitted": 0.0, "memoryTurnPlatformStarted": 0.0, "learningRefused": 0.0, "learningRecorded": 0.0})


class Deltas(unittest.TestCase):
    def test_the_web_delta_replaces_the_three_places_the_image_holds_the_code_in(self):
        dockerfile = (HERE / "Dockerfile.web-delta").read_text()
        for place in ("/app/apps/server/src", "/app/packages/domain/src", "${DOMAIN_DEPLOYED}/src"):
            self.assertIn(place, dockerfile)
        self.assertRegex(dockerfile, r"RUN rm -rf /app/apps/server/src /app/packages/domain/src \"\$\{DOMAIN_DEPLOYED\}/src\"")
        # the deployed copy's path is the one `pnpm deploy` writes (deploy/web/Dockerfile deploys @ai4s/server with @evimed/domain from the workspace)
        self.assertIn("@evimed+domain@file+packages+domain", dockerfile)
        web = (OPENSCIENCE / "deploy/web/Dockerfile").read_text()
        self.assertIn("pnpm --filter @ai4s/server deploy --prod /server", web)

    def test_the_stack_knows_the_new_commands(self):
        for name in ("cmd_build_web_delta", "cmd_facts"):
            self.assertTrue(callable(getattr(stack, name)), name)
        # sharing a built delta image between jobs by artifact was tried on 2026-11-02 and removed: `docker load` of the saved image fails
        # on the runner ("max depth exceeded"); see .rsi-lab/README.txt on the lanes branch
        self.assertFalse(hasattr(stack, "cmd_save_delta") or hasattr(stack, "cmd_load_delta"))


if __name__ == "__main__":
    unittest.main()
