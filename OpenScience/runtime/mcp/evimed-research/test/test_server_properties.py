"""Server-level properties (audit 1210, lane mcp): the status wait (B5), concurrent tool calls (B11), the peer-review schema (W4-2b)."""

import ast
import importlib.util
import io
import json
import pathlib
import sys
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from hypothesis import example, given, settings, strategies as st

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def load_server():
    spec = importlib.util.spec_from_file_location("evimed_research_server_properties_test", ROOT / "server.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SERVER = load_server()
SETTINGS = settings(max_examples=200, deadline=None)


class FakeClock:
    def __init__(self):
        self.now = 0.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


def status(job_status, stage=None, percent=None):
    data = {"jobStatus": job_status}
    if stage is not None:
        data["progress"] = {"stage": stage, **({"percent": percent} if percent is not None else {})}
    return {"status": "warning" if job_status in ("queued", "running") else "success", "summary": job_status, "data": data}


class StatusWaitB5(unittest.TestCase):
    def wait(self, sequence, wait_seconds):
        """Run one wait against a scripted job; the scripted answer advances with every poll, the last one repeats."""
        clock, polls = FakeClock(), []

        def status_call(arguments):
            polls.append(clock.now)
            return sequence[min(len(polls) - 1, len(sequence) - 1)]

        with mock.patch.object(SERVER.time, "monotonic", clock.monotonic), mock.patch.object(SERVER.time, "sleep", clock.sleep):
            result = SERVER._managed_status_with_wait(status_call, {"action": "status", "jobId": "job-12345678", "waitSeconds": wait_seconds})
        return result, polls, clock.now

    @SETTINGS
    @given(st.lists(st.sampled_from(("queued", "running", "succeeded", "failed")), min_size=1, max_size=60), st.integers(0, 45))
    @example(["running"] * 60, 45)
    def test_B5_the_wait_ends_at_the_first_end_or_change_and_never_past_its_bound(self, statuses, wait_seconds):
        result, polls, elapsed = self.wait([status(item) for item in statuses], wait_seconds)
        first = statuses[0]
        changed_at = next((i for i, item in enumerate(statuses) if item != first), None)
        ended_at = next((i for i, item in enumerate(statuses) if item not in ("queued", "running")), None)
        stop_candidates = [index for index in (changed_at, ended_at) if index is not None]
        # polls happen once a second; the wait stops at the first end/change inside the bound, else at the bound
        expected_stop = min(stop_candidates) if stop_candidates else None
        if wait_seconds == 0 or first not in ("queued", "running"):
            self.assertEqual(len(polls), 1, "a job already ended, or a poll with no wait, is read once")
        elif expected_stop is not None and expected_stop <= wait_seconds:
            self.assertEqual(len(polls) - 1, expected_stop)
        else:
            self.assertEqual(len(polls) - 1, wait_seconds)
        self.assertLessEqual(elapsed, wait_seconds + 1e-9, "no wait outlives its bound")
        if wait_seconds > 0:
            self.assertIn(result["data"]["waited"]["endedBy"], ("job_ended", "state_changed", "time_limit"))
            self.assertEqual(result["data"]["waited"]["requestedSeconds"], wait_seconds)

    def test_B5_a_job_that_has_ended_returns_at_once_and_says_so(self):
        result, polls, elapsed = self.wait([status("succeeded")], 45)
        self.assertEqual((len(polls), elapsed), (1, 0.0))
        self.assertEqual(result["data"]["waited"]["endedBy"], "job_ended")

    def test_B5_a_new_engine_stage_ends_the_wait_before_the_job_does(self):
        script = [status("running", "screening", 10)] * 3 + [status("running", "extraction", 40)] + [status("running", "extraction", 40)] * 10
        result, polls, elapsed = self.wait(script, 45)
        self.assertEqual(result["data"]["waited"]["endedBy"], "state_changed")
        self.assertEqual(result["data"]["progress"]["stage"], "extraction")
        self.assertLess(elapsed, 5)

    def test_B5_a_job_that_changes_nothing_waits_exactly_its_bound(self):
        result, polls, elapsed = self.wait([status("running", "screening", 10)], 7)
        self.assertEqual(result["data"]["waited"]["endedBy"], "time_limit")
        self.assertAlmostEqual(elapsed, 7)

    def test_B5_a_failed_job_is_returned_at_once(self):
        failure = {"status": "error", "summary": "boom", "error": {"code": "x", "message": "boom", "retryable": False, "stopReason": "s"}}
        result, polls, elapsed = self.wait([failure], 45)
        self.assertEqual((len(polls), result["status"]), (1, "error"))


def frame(request_id, method="tools/call", **params):
    return (json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}) + "\n").encode()


class ConcurrentCallsB11(unittest.TestCase):
    def run_main(self, frames, handler, workers=4):
        stdout = io.StringIO()
        with mock.patch.object(sys, "stdin", SimpleNamespace(buffer=io.BytesIO(b"".join(frames)))), mock.patch.object(sys, "stdout", stdout):
            self.assertEqual(SERVER.main(handler, workers=workers), 0)
        return [json.loads(line) for line in stdout.getvalue().splitlines()]

    def test_B11_a_slow_call_does_not_hold_the_next_one_and_results_are_not_mixed(self):
        second_done, outcome = threading.Event(), {}

        def handler(request):
            if request.get("method") != "tools/call":
                return {"jsonrpc": "2.0", "id": request["id"], "result": {"echo": request["id"]}}
            if request["id"] == 1:
                # the first call can only finish after the second one has: a one-frame-at-a-time server would stall here
                outcome["second_finished_first"] = second_done.wait(timeout=10)
            else:
                second_done.set()
            return {"jsonrpc": "2.0", "id": request["id"], "result": {"echo": request["id"], "tool": request["params"]["name"]}}

        started = time.monotonic()
        responses = self.run_main([frame(1, name="slow"), frame(2, name="fast")], handler)
        self.assertTrue(outcome["second_finished_first"], "the two calls were never in flight together")
        self.assertLess(time.monotonic() - started, 9)
        by_id = {item["id"]: item for item in responses}
        self.assertEqual(sorted(by_id), [1, 2])
        self.assertEqual(by_id[1]["result"], {"echo": 1, "tool": "slow"})
        self.assertEqual(by_id[2]["result"], {"echo": 2, "tool": "fast"})
        self.assertEqual([item["id"] for item in responses], [2, 1], "the quick call answered while the slow one was still running")

    @SETTINGS
    @given(st.lists(st.tuples(st.sampled_from(("tools/call", "tools/list", "ping", "initialize")), st.integers(0, 3)), min_size=1, max_size=25),
           st.integers(1, 6))
    def test_B11_every_request_gets_exactly_its_own_answer_on_one_line(self, requests, workers):
        frames = [frame(index, method, name="t%d" % index, delay=delay) for index, (method, delay) in enumerate(requests)]

        def handler(request):
            time.sleep(request["params"]["delay"] / 1000)
            return {"jsonrpc": "2.0", "id": request["id"], "result": {"method": request["method"], "name": request["params"]["name"]}}

        responses = self.run_main(frames, handler, workers=workers)
        self.assertEqual(sorted(item["id"] for item in responses), list(range(len(requests))))
        for item in responses:
            method, _ = requests[item["id"]]
            self.assertEqual(item["result"], {"method": method, "name": "t%d" % item["id"]})

    def test_B11_input_that_ends_while_calls_are_running_still_gets_every_answer(self):
        release = threading.Event()

        def handler(request):
            release.wait(timeout=0.2)
            return {"jsonrpc": "2.0", "id": request["id"], "result": {}}

        responses = self.run_main([frame(i, name="t") for i in range(6)], handler, workers=3)
        self.assertEqual(sorted(item["id"] for item in responses), list(range(6)))

    def test_B11_a_handler_that_raises_answers_with_a_json_rpc_error_not_silence(self):
        def handler(request):
            raise RuntimeError("boom")

        responses = self.run_main([frame(7, name="t")], handler)
        self.assertEqual(responses[0]["id"], 7)
        self.assertEqual(responses[0]["error"]["code"], -32603)


class PeerReviewSchemaW42b(unittest.TestCase):
    def definition(self):
        return next(item for item in SERVER.TOOL_DEFINITIONS if item["name"] == "peer_review")

    def test_W4_2b_the_checklist_choice_is_a_tool_input_and_the_design_is_free_text(self):
        properties = self.definition()["inputSchema"]["properties"]
        self.assertEqual(set(properties["rubrics"]["items"]["enum"]), set(SERVER.PEER_REVIEW_CHECKLISTS))
        self.assertNotIn("enum", properties["articleType"], "an observational cohort cannot be said with four values")
        self.assertIn("observational cohort", properties["articleType"]["description"])
        self.assertIn("strobe", properties["rubrics"]["description"])

    def test_W4_2b_the_checklist_ids_equal_the_engines(self):
        engine = ROOT.parents[3] / "项目代码" / "论文审稿" / "src" / "agents" / "rubric_selector.py"
        if not engine.is_file():
            self.skipTest("the peer-review engine is not in this checkout")
        tree = ast.parse(engine.read_text(encoding="utf-8"))
        keys = next(
            [key.value for key in node.value.keys]
            for node in ast.walk(tree)
            if isinstance(node, ast.AnnAssign) and getattr(node.target, "id", "") == "AVAILABLE_RUBRICS"
        )
        self.assertEqual(set(keys), set(SERVER.PEER_REVIEW_CHECKLISTS))

    def test_W4_2b_a_call_with_rubrics_validates_and_an_unknown_checklist_is_refused(self):
        arguments = {"action": "start", "manuscript": "paper.pdf", "rubrics": ["strobe"], "articleType": "observational cohort study"}
        SERVER._validate(arguments, self.definition()["inputSchema"], "arguments")
        with self.assertRaises(Exception):
            SERVER._validate({**arguments, "rubrics": ["not_a_checklist"]}, self.definition()["inputSchema"], "arguments")


if __name__ == "__main__":
    unittest.main()
