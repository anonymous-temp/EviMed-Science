"""The server holds a managed job's status call while the job is still working (2026-12-16).

Live 2026-12-15: a model that polled a queued meta-analysis with no `waitSeconds` issued 836 model requests (about 15M input
tokens) before the job started; an ADR run polled 73 times. The property: a status answer that says "still queued/running"
is never returned before the server's hold has passed (30 s, growing to 120 s per job), an ended job is returned at the read
that sees it end, no wait outlives max(hold, waitSeconds) plus one read, and every answer is a read the job gave (nothing is
made up). Stdlib only: the cases are enumerated, not drawn, so the suite runs without hypothesis.
"""

import contextlib
import importlib.util
import itertools
import os
import pathlib
import sys
import threading
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def load_server():
    spec = importlib.util.spec_from_file_location("evimed_research_server_status_hold_test", ROOT / "server.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SERVER = load_server()
WORKING = ("queued", "running")


class FakeClock:
    def __init__(self):
        self.now = 0.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += max(seconds, 0.0)


def answer(job_status, stage=None):
    data = {"jobId": "safety-12345678", "jobStatus": job_status}
    if stage is not None:
        data["progress"] = {"stage": stage}
    return {"status": "warning" if job_status in WORKING else "success", "summary": job_status, "data": data}


class ScriptedJob:
    """A job whose state at time t is given by a timeline [(from_second, answer)]; reads are free and instantaneous."""

    def __init__(self, clock, timeline):
        self.clock, self.timeline, self.reads = clock, timeline, []

    def __call__(self, arguments):
        current = [item for start, item in self.timeline if start <= self.clock.now][-1]
        self.reads.append((self.clock.now, dict(arguments)))
        return current

    def adapter(self, arguments):
        """An adapter's own long poll: waits up to `waitSeconds` for a change, then answers."""
        opening = self(arguments)
        if (opening.get("data") or {}).get("jobStatus") not in WORKING:
            return opening
        wait = arguments.get("waitSeconds", 0)
        for _ in range(int(wait)):
            self.clock.now += 1.0
            now = [item for start, item in self.timeline if start <= self.clock.now][-1]
            if now is not opening:
                return now
        return [item for start, item in self.timeline if start <= self.clock.now][-1]


TIMELINES = {
    "queued-forever": [(0, answer("queued", "Waiting for a free specialist slot: 1 of 1 running."))],
    "running-forever": [(0, answer("running"))],
    "stage-changes-early": [(0, answer("running", "search")), (5, answer("running", "write"))],
    "stage-changes-often": [(0, answer("running", "s0"))] + [(t, answer("running", "s%d" % t)) for t in range(3, 200, 3)],
    "ends-at-10": [(0, answer("running")), (10, answer("succeeded"))],
    "ends-at-70": [(0, answer("queued")), (40, answer("running")), (70, answer("failed"))],
    "already-ended": [(0, answer("succeeded"))],
    "adapter-error": [(0, {"status": "error", "error": {"code": "adapter_unavailable", "message": "x", "retryable": True, "stopReason": "x"}})],
}


def first_end(timeline):
    return next((start for start, item in timeline if (item.get("data") or {}).get("jobStatus") not in WORKING), None)


class StatusHold(unittest.TestCase):
    def run_wait(self, timeline, requested, hold, forward_wait=False):
        clock = FakeClock()
        job = ScriptedJob(clock, timeline)
        call = job.adapter if forward_wait else job
        arguments = {"action": "status", "jobId": "safety-12345678", **({"waitSeconds": requested} if requested is not None else {})}
        with mock.patch.object(SERVER.time, "monotonic", clock.monotonic), mock.patch.object(SERVER.time, "sleep", clock.sleep):
            result = SERVER._managed_status_with_wait(call, arguments, hold_seconds=hold, forward_wait=forward_wait)
        return result, job, clock.now

    def test_a_working_answer_is_never_returned_before_the_hold_and_no_wait_outlives_its_bound(self):
        cases = 0
        for (name, timeline), requested, hold, forward in itertools.product(
            TIMELINES.items(), (None, 0, 5, 45), SERVER.STATUS_HOLD_SECONDS, (False, True)
        ):
            with self.subTest(timeline=name, requested=requested, hold=hold, forward=forward):
                cases += 1
                result, job, elapsed = self.run_wait(timeline, requested, hold, forward)
                bound = max(requested or 0, hold)
                job_status = (result.get("data") or {}).get("jobStatus")
                # Never made up: the answer is one the job gave (plus the server's `waited` note).
                given = [item for _, item in timeline]
                stripped = {**result, "data": {k: v for k, v in result["data"].items() if k != "waited"}} if "data" in result else result
                self.assertIn(stripped, given)
                if job_status in WORKING:
                    self.assertGreaterEqual(elapsed, hold, "a still-working answer waited out the server's hold")
                    self.assertGreaterEqual(result["data"]["waited"]["heldSeconds"], hold)
                else:
                    ended = first_end(timeline)
                    expected = 0 if ended is None else ended
                    self.assertLessEqual(elapsed, expected + 1.0, "an ended job is answered at the read that sees it end")
                # Bounded: one adapter chunk at most past the bound, and every chunk asked is within the chunk limit.
                self.assertLessEqual(elapsed, bound + 1.0)
                for _, sent in job.reads:
                    self.assertLessEqual(sent.get("waitSeconds", 0), SERVER.STATUS_ADAPTER_CHUNK_SECONDS)
                    if not forward:
                        self.assertNotIn("waitSeconds", sent)
        self.assertEqual(cases, len(TIMELINES) * 4 * len(SERVER.STATUS_HOLD_SECONDS) * 2)

    def test_positive_control_without_a_hold_the_old_wait_is_unchanged(self):
        # hold 0 is the previous behaviour: a zero wait reads once, a change ends the wait at once.
        result, job, elapsed = self.run_wait(TIMELINES["queued-forever"], 0, 0)
        self.assertEqual((len(job.reads), elapsed), (1, 0.0))
        result, job, elapsed = self.run_wait(TIMELINES["stage-changes-early"], 45, 0)
        self.assertEqual(result["data"]["waited"]["endedBy"], "state_changed")
        self.assertEqual(elapsed, 5.0)

    def poll_until(self, timeline, horizon, model_turn_seconds=2.0, holds=None):
        """A model that polls with no waitSeconds until the job ends or `horizon` passes; returns the number of model turns."""
        clock = FakeClock()
        job = ScriptedJob(clock, timeline)
        SERVER._STATUS_POLLS.clear()
        turns = 0
        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.object(SERVER.time, "monotonic", clock.monotonic))
            stack.enter_context(mock.patch.object(SERVER.time, "sleep", clock.sleep))
            if holds is not None:
                stack.enter_context(mock.patch.object(SERVER, "STATUS_HOLD_SECONDS", holds))
            while clock.now < horizon and turns < 100_000:
                turns += 1
                result = SERVER._held_status("drug_safety_analysis", job, {"action": "status", "jobId": "safety-12345678"})
                if result["data"]["jobStatus"] not in WORKING:
                    return turns, clock.now, result
                clock.now += model_turn_seconds
        return turns, clock.now, None

    def test_counterexample_a_three_hour_queue_costs_about_ninety_turns_not_thousands(self):
        three_hours = 3 * 3600
        turns, _, _ = self.poll_until(TIMELINES["queued-forever"], three_hours)
        self.assertLessEqual(turns, 3 + three_hours // SERVER.STATUS_HOLD_SECONDS[-1] + 1)
        # Without the hold the same model spends one turn per model round trip: thousands.
        unheld, _, _ = self.poll_until(TIMELINES["queued-forever"], three_hours, holds=(0,))
        self.assertGreater(unheld, 5000)

    def test_positive_control_a_job_that_ends_is_answered_when_it_ends(self):
        timeline = [(0, answer("queued")), (100, answer("running")), (250, answer("succeeded"))]
        turns, now, result = self.poll_until(timeline, 3600)
        self.assertEqual(result["data"]["jobStatus"], "succeeded")
        self.assertEqual(result["data"]["waited"]["endedBy"], "job_ended")
        self.assertLessEqual(now, 251.0, "the hold never delays an ended job")
        self.assertLessEqual(turns, 5)

    def test_the_hold_grows_per_job_and_an_ended_job_is_forgotten(self):
        SERVER._STATUS_POLLS.clear()
        key = ("meta_analysis", "meta-2026abcdef")
        seen = []
        for _ in range(6):
            seen.append(SERVER._status_hold_seconds(key))
            SERVER._note_status_answer(key, False)
        self.assertEqual(seen, [30, 60, 90, 120, 120, 120])
        self.assertEqual(SERVER._status_hold_seconds(("meta_analysis", "meta-other12345")), 30, "per job")
        SERVER._note_status_answer(key, True)
        self.assertEqual(SERVER._status_hold_seconds(key), 30)
        for index in range(SERVER._STATUS_POLLS_LIMIT + 50):
            SERVER._note_status_answer(("peer_review", "review-%08d" % index), False)
        self.assertLessEqual(len(SERVER._STATUS_POLLS), SERVER._STATUS_POLLS_LIMIT)

    def test_a_cancelled_call_lets_go_at_the_next_read(self):
        cancel = threading.Event()
        reads = []

        def status_call(arguments):
            reads.append(arguments)
            if len(reads) == 2:
                cancel.set()
            return answer("queued")

        result = SERVER._managed_status_with_wait(
            status_call, {"action": "status", "jobId": "safety-12345678"}, hold_seconds=120, forward_wait=True, cancel=cancel
        )
        self.assertEqual(result["data"]["waited"]["endedBy"], "cancelled")
        self.assertEqual(result["data"]["jobStatus"], "queued", "a cancelled wait returns the real last read")
        self.assertLessEqual(len(reads), 3)

    def test_notifications_cancelled_sets_the_running_calls_event(self):
        event = SERVER._cancel_event(41)
        self.assertFalse(event.is_set())
        self.assertIsNone(SERVER.handle_request({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 41}}))
        self.assertTrue(event.is_set())
        # A cancellation that arrives before its call starts is not lost: the call picks up the same event.
        SERVER.handle_request({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": "early"}})
        self.assertTrue(SERVER._cancel_event("early").is_set())
        SERVER._forget_cancel(41)
        SERVER._forget_cancel("early")
        self.assertFalse(SERVER._cancel_event(41).is_set())
        SERVER._forget_cancel(41)

    def test_a_remote_adapter_status_goes_through_the_hold_in_chunks(self):
        clock = FakeClock()
        job = ScriptedJob(clock, TIMELINES["queued-forever"])
        SERVER._STATUS_POLLS.clear()
        with mock.patch.dict(os.environ, {"EVIMED_DRUG_SAFETY_ANALYSIS_URL": "http://adapter.invalid/api"}), \
                mock.patch.object(SERVER, "_adapter_call", side_effect=lambda name, arguments, **_: job.adapter(arguments)), \
                mock.patch.object(SERVER.time, "monotonic", clock.monotonic), mock.patch.object(SERVER.time, "sleep", clock.sleep):
            result = SERVER._dispatch("drug_safety_analysis", {"action": "status", "jobId": "safety-12345678"})
        self.assertEqual(result["data"]["jobStatus"], "queued")
        self.assertGreaterEqual(clock.now, SERVER.STATUS_HOLD_SECONDS[0])
        self.assertLessEqual(len(job.reads), SERVER.STATUS_HOLD_SECONDS[0] // SERVER.STATUS_ADAPTER_CHUNK_SECONDS + 1)
        self.assertTrue(all(0 < sent["waitSeconds"] <= SERVER.STATUS_ADAPTER_CHUNK_SECONDS for _, sent in job.reads))


if __name__ == "__main__":
    unittest.main()
