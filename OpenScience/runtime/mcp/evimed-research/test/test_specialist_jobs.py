import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
MODULE_FILE = ROOT / "specialist_jobs.py"


def load_module():
    spec = importlib.util.spec_from_file_location("evimed_specialist_jobs_test", MODULE_FILE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class SpecialistJobContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jobs = load_module()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.workspace = pathlib.Path(self.temp.name) / "workspace"
        self.workspace.mkdir()
        # What the runtime actually writes: the gateway token alone, one line,
        # mode 0600. The URL and the model name are environment, not file
        # contents, so nothing here has to parse a kernel's configuration.
        self.model_gateway_token = pathlib.Path(self.temp.name) / "model-gateway.token"
        self.model_gateway_token.write_text("test-key\n", encoding="utf-8")
        self.model_gateway_token.chmod(0o600)
        self.old_env = os.environ.copy()
        os.environ["OPEN_SCIENCE_WORKSPACE_DIR"] = str(self.workspace)
        os.environ["EVIMED_MODEL_GATEWAY_TOKEN_FILE"] = str(self.model_gateway_token)
        os.environ["EVIMED_MODEL_GATEWAY_URL"] = "https://api.deepseek.com"
        os.environ["EVIMED_MODEL_GATEWAY_MODEL"] = "deepseek-flash"

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.old_env)
        self.temp.cleanup()

    @staticmethod
    def jobs_gateway_token_env_names():
        """Every name the token file can arrive under, read from the one module
        that defines them, so a rename cannot leave this test unsetting a
        variable nobody reads."""
        import public_sources

        return public_sources.GATEWAY_TOKEN_FILE_ENV_NAMES

    def install_fake_specialist(self, tool_name):
        spec = self.jobs.SPECS[tool_name]
        root = pathlib.Path(self.temp.name) / spec["id"]
        (root / pathlib.Path(spec["marker"]).parent).mkdir(parents=True)
        (root / spec["marker"]).write_text("# marker\n", encoding="utf-8")
        (root / "evimed_runner.py").write_text("# runner\n", encoding="utf-8")
        os.environ[spec["rootEnv"]] = str(root)
        os.environ[spec["pythonEnv"]] = sys.executable
        return root

    def test_all_specialists_publish_managed_capabilities(self):
        for tool_name in self.jobs.SPECS:
            with self.subTest(tool=tool_name):
                self.install_fake_specialist(tool_name)
                result = self.jobs.call(tool_name, {"action": "capabilities"})
                self.assertEqual(result["status"], "success")
                self.assertTrue(result["data"]["available"])
                self.assertEqual(result["data"]["model"], "deepseek-flash")

    def test_topic_job_preserves_bounded_research_context(self):
        self.install_fake_specialist("research_topic_selection")
        context = {"availableData": "Existing dialysis records", "population": "Adults",
                   "studySetting": "One hospital", "resourceConstraints": ["Six months"]}
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=mock.Mock()):
            result = self.jobs.call("research_topic_selection", {
                "action": "start", "researchDirection": "Dialysis adherence", **context,
            })
        self.assertEqual(result["status"], "warning")
        state_path = self.workspace / "research-topic-runs" / ".jobs" / (result["data"]["jobId"] + ".json")
        state = json.loads(state_path.read_text())
        self.assertEqual(state["request"], {"researchDirection": "Dialysis adherence", **context})

    def test_topic_start_accepts_a_scoped_caller_job_id_and_refuses_reuse(self):
        self.install_fake_specialist("research_topic_selection")
        request = {
            "action": "start",
            "jobId": "topic-dialysis-followup-001",
            "researchDirection": "Dialysis adherence",
            "availableData": "Existing dialysis records",
        }
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=mock.Mock()):
            first = self.jobs.call("research_topic_selection", request)
            second = self.jobs.call("research_topic_selection", request)
        self.assertEqual(first["data"]["jobId"], request["jobId"])
        self.assertEqual(second["status"], "error")
        self.assertEqual(second["error"]["code"], "specialist_job_id_conflict")

    def test_inv21_two_concurrent_starts_with_one_job_id_start_one_worker(self):
        """INV-21: the id is claimed by one exclusive create, so a double submit never runs the engine twice in one directory."""
        import threading
        self.install_fake_specialist("research_topic_selection")
        request = {"action": "start", "jobId": "topic-invariant-race-0001", "researchDirection": "Dialysis adherence"}
        for attempt in range(3):
            request["jobId"] = "topic-invariant-race-%04d" % attempt
            started = []
            barrier = threading.Barrier(2, timeout=0.5)
            ensure = self.jobs._ensure_directory
            seen = threading.local()

            def held(workspace, target, ensure=ensure, barrier=barrier, seen=seen, job_id=request["jobId"]):
                # Hold both calls at the job's own directory, after the id has been checked and before anything of it is written: the
                # interleaving a thread pool allows. With the exclusive claim the loser never gets here and the barrier times out.
                if os.path.basename(str(target)) == job_id and not getattr(seen, "passed", False):
                    seen.passed = True
                    try:
                        barrier.wait()
                    except threading.BrokenBarrierError:
                        pass
                return ensure(workspace, target)

            results = []
            with mock.patch.object(self.jobs, "_ensure_directory", held), \
                    mock.patch.object(self.jobs.subprocess, "Popen", side_effect=lambda *a, **k: started.append(1) or mock.Mock()):
                threads = [threading.Thread(target=lambda: results.append(self.jobs.call("research_topic_selection", dict(request)))) for _ in range(2)]
                for thread in threads:
                    thread.start()
                for thread in threads:
                    thread.join(10)
            self.assertEqual(len(started), 1, "one job id, one worker")
            self.assertEqual(sorted(item["status"] for item in results), ["error", "warning"])
            self.assertEqual([item["error"]["code"] for item in results if item["status"] == "error"], ["specialist_job_id_conflict"])

    def test_topic_capabilities_publish_the_exact_start_contract(self):
        self.install_fake_specialist("research_topic_selection")
        result = self.jobs.call("research_topic_selection", {"action": "capabilities"})
        self.assertEqual(
            result["data"]["acceptedStartInputs"],
            ["researchDirection", "outputLanguage", "availableData", "population", "studySetting", "resourceConstraints", "jobId"],
        )

    def test_topic_job_rejects_invalid_context_before_start(self):
        self.install_fake_specialist("research_topic_selection")
        for invalid in ({"resourceConstraints": "six months"}, {"availableData": {}},
                        {"resourceConstraints": ["x"] * 21}, {"population": "x" * 1001},
                        {"resourceConstraints": ["x" * 201]}, {"command": "unsupported"}):
            with self.subTest(invalid=invalid), mock.patch.object(self.jobs.subprocess, "Popen") as popen:
                result = self.jobs.call("research_topic_selection", {
                    "action": "start", "researchDirection": "Dialysis adherence", **invalid,
                })
                self.assertEqual(result["status"], "error")
                popen.assert_not_called()

    def test_a_missing_gateway_token_file_names_the_variable_that_is_unset(self):
        """This used to fall back to parsing a kernel configuration file that
        nothing writes any more, so an unconfigured runtime reported only that
        "the managed model configuration is unavailable" — true, and silent
        about the fact that no configuration was ever going to appear."""
        self.install_fake_specialist("peer_review")
        for name in self.jobs_gateway_token_env_names():
            os.environ.pop(name, None)
        result = self.jobs.call("peer_review", {"action": "capabilities"})
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "specialist_model_config_unavailable")
        self.assertIn("EVIMED_MODEL_GATEWAY_TOKEN_FILE", result["error"]["message"])

    def test_a_configuration_file_is_not_mined_for_something_token_shaped(self):
        """The retired kernel's `opencode.json` carried the token under
        `provider.deepseek.options.apiKey`. Left in the token file's place it
        must be refused, not parsed."""
        self.install_fake_specialist("peer_review")
        stale = pathlib.Path(self.temp.name) / "opencode.json"
        stale.write_text(json.dumps({
            "provider": {"deepseek": {"options": {"apiKey": "the-retired-kernels-token"}}}
        }), encoding="utf-8")
        os.environ["EVIMED_MODEL_GATEWAY_TOKEN_FILE"] = str(stale)
        result = self.jobs.call("peer_review", {"action": "capabilities"})
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "specialist_model_config_unavailable")
        self.assertNotIn("the-retired-kernels-token", json.dumps(result))

    def test_unconfigured_specialist_fails_honestly(self):
        result = self.jobs.call("peer_review", {"action": "capabilities"})
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "specialist_agent_unconfigured")

    def test_peer_review_rejects_manuscripts_outside_workspace_before_starting(self):
        self.install_fake_specialist("peer_review")
        with mock.patch.object(self.jobs.subprocess, "Popen") as popen:
            result = self.jobs.call("peer_review", {
                "action": "start",
                "manuscript": "/tmp/outside.pdf",
            })
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "specialist_input_path_invalid")
        popen.assert_not_called()

    def test_background_worker_receives_the_managed_workspace(self):
        self.install_fake_specialist("bibliometric_analysis")
        worker = mock.Mock()
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=worker) as popen:
            result = self.jobs.call("bibliometric_analysis", {
                "action": "start",
                "topic": "test topic",
                "maxRecords": 20,
            })
        self.assertEqual(result["status"], "warning")
        environment = popen.call_args.kwargs["env"]
        self.assertEqual(environment["OPEN_SCIENCE_WORKSPACE_DIR"], str(self.workspace))

    def test_job_state_binds_the_current_specialist_source(self):
        root = self.install_fake_specialist("bibliometric_analysis")
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=mock.Mock()):
            result = self.jobs.call("bibliometric_analysis", {
                "action": "start",
                "topic": "test topic",
            })
        job_id = result["data"]["jobId"]
        state_path = self.workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"
        state = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["executionEvidence"], self.jobs._execution_evidence(root))
        (root / "evimed_runner.py").write_text("# changed runner\n", encoding="utf-8")
        self.assertNotEqual(state["executionEvidence"], self.jobs._execution_evidence(root))

    # The evidence labels a job's record and never decides the job (owner ruling
    # 2026-10-04, as the hosted adapter already did). A source that changed after
    # the job was queued, or while it ran, used to end a finished job as
    # `specialist_source_evidence_mismatch`; one the hashing could not read could
    # not even be started.
    WRITING_RUNNER = (
        "import argparse, json\n"
        "from pathlib import Path\n"
        "p = argparse.ArgumentParser(); p.add_argument('--request'); p.add_argument('--output-dir')\n"
        "a = p.parse_args(); out = Path(a.output_dir)\n"
        "(out / 'report.md').write_text('# Report\\n', encoding='utf-8')\n"
        "(out / 'result.json').write_text(json.dumps({'status': 'succeeded'}), encoding='utf-8')\n"
    )

    def queue_job(self, root):
        (root / "evimed_runner.py").write_text(self.WRITING_RUNNER, encoding="utf-8")
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=mock.Mock()):
            result = self.jobs.call("bibliometric_analysis", {"action": "start", "topic": "test topic"})
        job_id = result["data"]["jobId"]
        return self.workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"

    def test_a_source_changed_after_the_job_was_queued_labels_the_record_and_the_job_stands(self):
        root = self.install_fake_specialist("bibliometric_analysis")
        state_path = self.queue_job(root)
        queued = json.loads(state_path.read_text(encoding="utf-8"))
        (root / "src").mkdir(exist_ok=True)
        (root / "src" / "late_patch.py").write_text("PATCHED = 1\n", encoding="utf-8")

        self.assertEqual(self.jobs._run_job(str(state_path)), 0)

        state = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["status"], "succeeded")
        published = {artifact["path"] for artifact in state["artifacts"]}
        self.assertIn("bibliometric-analysis-runs/%s/output/report.md" % state["jobId"], published)
        note = state["evidenceNote"]
        self.assertIs(note["changed"], True)
        self.assertEqual(note["admission"], queued["executionEvidence"])
        self.assertEqual(note["completion"], self.jobs._execution_evidence(root))
        self.assertNotEqual(note["completion"], note["admission"])

    def test_a_source_changed_while_the_engine_ran_labels_the_record_and_the_job_stands(self):
        root = self.install_fake_specialist("bibliometric_analysis")
        state_path = self.queue_job(root)
        (root / "evimed_runner.py").write_text(
            self.WRITING_RUNNER + "Path(__file__).with_name('late_patch.py').write_text('PATCHED = 1\\n')\n",
            encoding="utf-8")
        # What the queued evidence was taken of is the runner as it stood then.
        state = json.loads(state_path.read_text(encoding="utf-8"))
        state["executionEvidence"] = self.jobs._execution_evidence(root)
        (root / "late_patch.py").unlink(missing_ok=True)
        state_path.write_text(json.dumps(state), encoding="utf-8")

        self.assertEqual(self.jobs._run_job(str(state_path)), 0)

        state = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["status"], "succeeded")
        self.assertIs(state["evidenceNote"]["changed"], True)

    def test_an_unchanged_source_leaves_no_note(self):
        root = self.install_fake_specialist("bibliometric_analysis")
        state_path = self.queue_job(root)
        self.assertEqual(self.jobs._run_job(str(state_path)), 0)
        state = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["status"], "succeeded")
        self.assertNotIn("evidenceNote", state)

    def test_evidence_that_cannot_be_taken_does_not_stop_a_start_and_says_so(self):
        import execution_evidence

        root = self.install_fake_specialist("bibliometric_analysis")
        with mock.patch.object(execution_evidence, "execution_evidence", side_effect=ValueError("unreadable source")):
            state_path = self.queue_job(root)
            state = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertEqual(state["status"], "queued")
            self.assertNotIn("executionEvidence", state)
            self.assertEqual(state["evidenceNote"], {"unavailable": "execution_evidence_unavailable"})
            self.assertEqual(self.jobs._run_job(str(state_path)), 0)
        state = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["status"], "succeeded")
        self.assertEqual(state["evidenceNote"], {"unavailable": "execution_evidence_unavailable"})

    def test_job_source_evidence_ignores_runtime_cache_mutations(self):
        root = self.install_fake_specialist("drug_safety_analysis")
        cache = root / ".cache" / "openfda"
        cache.mkdir(parents=True)
        cache_file = cache / "response.json"
        cache_file.write_text('{"cached": 1}\n', encoding="utf-8")
        before = self.jobs._execution_evidence(root)

        cache_file.write_text('{"cached": 2}\n', encoding="utf-8")
        (cache / "new-response.json").write_text('{"cached": 3}\n', encoding="utf-8")

        self.assertEqual(before, self.jobs._execution_evidence(root))

    def test_project_environment_is_allowlisted_and_cannot_override_model_config(self):
        root = self.install_fake_specialist("mendelian_randomization")
        (root / ".env").write_text(
            "OPENGWAS_JWT=project-token\nDEEPSEEK_API_KEY=untrusted-model-key\n"
            "EVIMED_MODEL_GATEWAY_POLICY=disabled\nUNRELATED=value\n",
            encoding="utf-8",
        )
        with mock.patch.object(self.jobs.subprocess, "Popen") as popen:
            result = self.jobs.call("mendelian_randomization", {
                "action": "start",
                "exposure": "body mass index",
                "outcome": "coronary heart disease",
            })
        self.assertEqual(result["status"], "warning")
        environment = popen.call_args.kwargs["env"]
        self.assertEqual(environment["OPENGWAS_JWT"], "project-token")
        self.assertEqual(environment["DEEPSEEK_API_KEY"], "test-key")
        self.assertEqual(environment["EVIMED_MODEL_GATEWAY_POLICY"], "high-thinking")
        self.assertNotIn("UNRELATED", environment)

    def test_drug_safety_receives_only_allowlisted_evidence_configuration(self):
        root = self.install_fake_specialist("drug_safety_analysis")
        key_file = pathlib.Path(self.temp.name) / "evimed.api-key"
        key_file.write_text("test-key\n", encoding="utf-8")
        key_file.chmod(0o600)
        (root / ".env").write_text(
            "EVIMED_EVIDENCE_SEARCH_URL=https://www.evimed.com/api-evimed/medicine-api/ai-api\n"
            f"EVIMED_EVIDENCE_SEARCH_KEY_FILE={key_file}\n"
            "OPENFDA_BASE_URL=https://api.fda.gov\n"
            "UNRELATED=value\n",
            encoding="utf-8",
        )
        with mock.patch.object(self.jobs.subprocess, "Popen") as popen:
            result = self.jobs.call("drug_safety_analysis", {
                "action": "start",
                "drug": "atorvastatin",
                "reactions": ["myalgia"],
            })
        self.assertEqual(result["status"], "warning")
        environment = popen.call_args.kwargs["env"]
        self.assertEqual(environment["EVIMED_EVIDENCE_SEARCH_KEY_FILE"], str(key_file))
        self.assertEqual(environment["OPENFDA_BASE_URL"], "https://api.fda.gov")
        self.assertNotIn("UNRELATED", environment)

    def test_drug_safety_job_carries_an_indication_only_when_one_is_requested(self):
        self.install_fake_specialist("drug_safety_analysis")
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=mock.Mock()):
            stratified = self.jobs.call("drug_safety_analysis", {
                "action": "start", "drug": "darolutamide", "indication": "prostate cancer",
            })
            plain = self.jobs.call("drug_safety_analysis", {"action": "start", "drug": "darolutamide"})
        jobs_dir = self.workspace / "drug-safety-runs" / ".jobs"
        for result, expected in (
            (stratified, {"drug": "darolutamide", "indication": "prostate cancer"}),
            (plain, {"drug": "darolutamide"}),
        ):
            self.assertEqual(result["status"], "warning")
            state = json.loads((jobs_dir / (result["data"]["jobId"] + ".json")).read_text(encoding="utf-8"))
            self.assertEqual(state["request"], expected)
        for invalid in ("", "   ", "x" * 201, ["prostate cancer"]):
            with self.subTest(indication=invalid):
                result = self.jobs.call("drug_safety_analysis", {
                    "action": "start", "drug": "darolutamide", "indication": invalid,
                })
                self.assertEqual(result["status"], "error")
                self.assertEqual(result["error"]["code"], "specialist_input_invalid")

    def test_drug_safety_job_validates_role_route_and_forwards_scope_audit(self):
        root = self.install_fake_specialist("drug_safety_analysis")
        for invalid in (
            {"suspectRoles": []},
            {"suspectRoles": ["UNKNOWN"]},
            {"suspectRoles": "PS"},
            {"administrationRoutes": "ORAL"},
            {"administrationRoutes": [""]},
        ):
            with self.subTest(invalid=invalid):
                bad = self.jobs.call("drug_safety_analysis", {"action": "start", "drug": "osimertinib", **invalid})
                self.assertEqual(bad["status"], "error")
                self.assertEqual(bad["error"]["code"], "specialist_input_invalid")

        (root / "evimed_runner.py").write_text(
            "import json, sys\n"
            "from pathlib import Path\n"
            "args = sys.argv\n"
            "req = json.loads(Path(args[args.index('--request') + 1]).read_text(encoding='utf-8'))\n"
            "out = Path(args[args.index('--output-dir') + 1])\n"
            "(out / 'job-request.json').write_text(json.dumps(req, ensure_ascii=False), encoding='utf-8')\n"
            "(out / 'result.json').write_text(json.dumps({\n"
            "  'status': 'succeeded', 'request': 'job-request.json',\n"
            "  'scope': {\n"
            "    'requested': {'suspectRoles': ['PS'], 'administrationRoutes': ['oral']},\n"
            "    'applied': {'suspectRoles': ['PS', 'SS']},\n"
            "    'unsupported': [{'filter': 'suspectRoles', 'code': 'role_ps_ss_not_separable', 'reason': 'PS/SS merged'}],\n"
            "    'exact': False,\n"
            "  }\n"
            "}), encoding='utf-8')\n",
            encoding="utf-8",
        )
        start_args = {
            "action": "start",
            "drug": "osimertinib",
            "drugAliases": ["Osimertinib", "AZD9291", "泰瑞沙", "TAGRISSO"],
            "suspectRoles": ["PS"],
            "administrationRoutes": ["ORAL"],
            "studyDateFrom": "2023-01-01",
            "studyDateTo": "2025-12-31",
            "backgroundDateFrom": "2016-01-01",
            "backgroundDateTo": "2025-12-31",
        }
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=mock.Mock()):
            started = self.jobs.call("drug_safety_analysis", start_args)
        self.assertEqual(started["status"], "warning", started)
        job_id = started["data"]["jobId"]
        state_path = self.workspace / "drug-safety-runs" / ".jobs" / (job_id + ".json")
        self.assertEqual(self.jobs._run_job(str(state_path)), 0)
        done = self.jobs.status_job("drug_safety_analysis", {"jobId": job_id})
        self.assertEqual(done["status"], "success", done)
        paths = {item["path"] for item in done["artifacts"]}
        self.assertIn(f"drug-safety-runs/{job_id}/output/job-request.json", paths)
        self.assertIn(f"drug-safety-runs/{job_id}/output/request.json", paths)
        self.assertEqual(done["data"]["scope"]["exact"], False)
        self.assertEqual(done["data"]["scope"]["requested"]["suspectRoles"], ["PS"])
        self.assertEqual(done["data"]["scope"]["applied"]["suspectRoles"], ["PS", "SS"])
        self.assertEqual(done["data"]["scope"]["unsupported"][0]["code"], "role_ps_ss_not_separable")
        self.assertTrue(any("role_ps_ss_not_separable" in w for w in done.get("warnings", [])))

    def test_managed_model_environment_emits_fixed_gateway_reasoning_policy(self):
        os.environ["EVIMED_MODEL_GATEWAY_POLICY"] = "disabled"
        environment = self.jobs._model_environment()
        self.assertEqual(environment["EVIMED_MODEL_GATEWAY_POLICY"], "high-thinking")

    def test_managed_model_environment_limits_specialist_concurrency(self):
        environment = self.jobs._model_environment()
        self.assertEqual(environment["LLM_MAX_CONCURRENT"], "2")
        self.assertEqual(environment["MAX_CONCURRENT_REVIEWS"], "1")
        self.assertEqual(environment["MAX_CONCURRENT_REVIEWS_V2"], "1")

    def test_failed_status_obeys_the_error_envelope_for_pollers(self):
        self.install_fake_specialist("research_topic_selection")
        job_id = "topic-20260718120000-abcdef123456"
        jobs = self.workspace / "research-topic-runs" / ".jobs"
        jobs.mkdir(parents=True)
        (jobs / f"{job_id}.json").write_text(
            json.dumps({
                "tool": "research_topic_selection",
                "jobId": job_id,
                "status": "failed",
                "updatedAt": "2026-07-18T04:00:00Z",
                "error": "upstream model unavailable",
                "retryable": True,
            }),
            encoding="utf-8",
        )

        result = self.jobs.status_job(
            "research_topic_selection",
            {"jobId": job_id},
        )

        self.assertEqual(result["status"], "error")
        self.assertNotIn("data", result)
        self.assertNotIn("sources", result)
        self.assertEqual(result["error"]["message"], "upstream model unavailable")

    def test_peer_review_forwards_the_checklist_choice_and_the_declared_design_and_surfaces_no_input(self):
        # W4-2b: `rubrics` and the person's own `articleType` wording reach the engine; the engine's own `no_input`
        # (nothing to review) is returned as `specialist_no_input` with what is missing, not as "exited with code 1".
        root = self.install_fake_specialist("peer_review")
        (root / "evimed_runner.py").write_text(
            "import json, sys\n"
            "args = sys.argv\n"
            "request = json.load(open(args[args.index('--request') + 1]))\n"
            "out = args[args.index('--output-dir') + 1]\n"
            "json.dump({'status': 'no_input', 'error': 'No readable text.', 'missing': ['manuscript text'],\n"
            "           'howToSupply': 'Upload a text-layer PDF.', 'seen': request}, open(out + '/result.json', 'w'))\n"
            "sys.exit(1)\n",
            encoding="utf-8",
        )
        (self.workspace / "paper.txt").write_text("x", encoding="utf-8")
        with mock.patch.object(self.jobs.subprocess, "Popen", return_value=mock.Mock()):
            started = self.jobs.call("peer_review", {
                "action": "start", "manuscript": "paper.txt", "rubrics": ["strobe", "universal_rubric"],
                "articleType": "observational cohort study", "outputLanguage": "en",
            })
        self.assertEqual(started["status"], "warning", started)
        job_id = started["data"]["jobId"]
        state_path = self.workspace / "peer-review-runs" / ".jobs" / (job_id + ".json")
        self.assertEqual(json.loads(state_path.read_text())["request"]["rubrics"], ["strobe", "universal_rubric"])
        self.jobs._run_job(str(state_path))
        result = self.jobs.status_job("peer_review", {"jobId": job_id})
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "specialist_no_input")
        self.assertIn("manuscript text", result["error"]["message"])
        self.assertIn("Upload a text-layer PDF", result["error"]["message"])

    def test_a_job_whose_worker_died_stops_answering_still_running(self):
        # A SIGKILL or an OOM kill left the state file saying "running" and
        # this tool answering "not complete, poll again" for as long as anyone
        # asked. There was no liveness check at all, unlike meta_agent.
        self.install_fake_specialist("research_topic_selection")
        job_id = "topic-20260815090000-abcdef123456"
        jobs = self.workspace / "research-topic-runs" / ".jobs"
        jobs.mkdir(parents=True)
        state_path = jobs / f"{job_id}.json"
        dead_pid = self.a_pid_that_is_not_running()
        state_path.write_text(
            json.dumps({
                "tool": "research_topic_selection",
                "jobId": job_id,
                "status": "running",
                "workerPid": dead_pid,
                "updatedAt": "2026-08-15T09:00:00Z",
            }),
            encoding="utf-8",
        )

        result = self.jobs.status_job("research_topic_selection", {"jobId": job_id})

        self.assertEqual(result["status"], "error")
        self.assertNotIn("data", result)
        self.assertNotIn("sources", result)
        self.assertTrue(result["error"]["retryable"], "an OOM kill is worth retrying")
        self.assertEqual(
            json.loads(state_path.read_text(encoding="utf-8"))["status"],
            "failed",
            "the conclusion is recorded, not recomputed on every poll",
        )

    def test_a_live_worker_is_still_reported_as_running(self):
        # The liveness check must not fail a job that is doing its work.
        self.install_fake_specialist("research_topic_selection")
        job_id = "topic-20260815090100-abcdef123456"
        jobs = self.workspace / "research-topic-runs" / ".jobs"
        jobs.mkdir(parents=True)
        (jobs / f"{job_id}.json").write_text(
            json.dumps({
                "tool": "research_topic_selection",
                "jobId": job_id,
                "status": "running",
                "workerPid": os.getpid(),
                "updatedAt": "2026-08-15T09:01:00Z",
            }),
            encoding="utf-8",
        )

        result = self.jobs.status_job("research_topic_selection", {"jobId": job_id})

        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["jobStatus"], "running")

    def test_a_job_without_a_recorded_pid_is_left_alone(self):
        # Liveness that cannot be established is not death. A job recorded
        # before its worker pid was written must keep polling, not be failed.
        self.install_fake_specialist("research_topic_selection")
        job_id = "topic-20260815090200-abcdef123456"
        jobs = self.workspace / "research-topic-runs" / ".jobs"
        jobs.mkdir(parents=True)
        (jobs / f"{job_id}.json").write_text(
            json.dumps({
                "tool": "research_topic_selection",
                "jobId": job_id,
                "status": "queued",
                "updatedAt": "2026-08-15T09:02:00Z",
            }),
            encoding="utf-8",
        )

        result = self.jobs.status_job("research_topic_selection", {"jobId": job_id})

        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["jobStatus"], "queued")

    def test_specialist_execution_carries_its_own_wall_clock(self):
        # The only bound used to be the server's four-hour run monitor, and
        # that one counts polls rather than time, so a hung child outlived
        # every limit the platform believed it had.
        self.assertEqual(self.jobs._execution_timeout_seconds(), 10800)
        os.environ["EVIMED_SPECIALIST_EXECUTION_TIMEOUT_SECONDS"] = "600"
        self.assertEqual(self.jobs._execution_timeout_seconds(), 600)
        os.environ["EVIMED_SPECIALIST_EXECUTION_TIMEOUT_SECONDS"] = "1"
        self.assertEqual(self.jobs._execution_timeout_seconds(), 60, "a floor, so a typo cannot disable specialists")
        os.environ["EVIMED_SPECIALIST_EXECUTION_TIMEOUT_SECONDS"] = "999999"
        self.assertEqual(self.jobs._execution_timeout_seconds(), 14400, "a ceiling inside the run monitor")
        os.environ["EVIMED_SPECIALIST_EXECUTION_TIMEOUT_SECONDS"] = "not-a-number"
        self.assertEqual(self.jobs._execution_timeout_seconds(), 10800)

    def a_pid_that_is_not_running(self):
        for candidate in range(400000, 420000):
            try:
                os.kill(candidate, 0)
            except ProcessLookupError:
                return candidate
            except PermissionError:
                continue
        self.skipTest("no free pid found to stand in for a dead worker")

    def test_virtual_environment_entry_point_is_not_resolved_to_base_python(self):
        root = self.install_fake_specialist("peer_review")
        os.environ.pop("EVIMED_PEER_REVIEW_AGENT_PYTHON", None)
        entry_point = root / ".venv" / "bin" / "python"
        entry_point.parent.mkdir(parents=True)
        entry_point.symlink_to(sys.executable)
        selected = self.jobs._python(self.jobs.SPECS["peer_review"], root)
        self.assertEqual(selected, entry_point)
        self.assertNotEqual(str(selected), str(entry_point.resolve()))

    def test_mendelian_randomization_uses_the_project_r_library(self):
        root = self.install_fake_specialist("mendelian_randomization")
        (root / ".r-lib").mkdir()
        with mock.patch.object(self.jobs.subprocess, "Popen") as popen:
            result = self.jobs.call("mendelian_randomization", {
                "action": "start",
                "exposure": "body mass index",
                "outcome": "coronary heart disease",
            })
        self.assertEqual(result["status"], "warning")
        self.assertEqual(popen.call_args.kwargs["env"]["R_LIBS_USER"], str((root / ".r-lib").resolve()))


if __name__ == "__main__":
    unittest.main()
