"""Bidirectional runs share one pool, interpretations run side by side, and an LLM call has a total deadline
(engines-perf #5 and #12). Each test runs the serial path as the oracle for what is returned and in what order."""
from __future__ import annotations

import threading
import time
from types import SimpleNamespace

import pytest

from mr_agent.analysis import pipeline as pipeline_module
from mr_agent.analysis.pipeline import MRPipeline
from mr_agent.core.state import SessionState
from mr_agent.llm.client import LLMClient
from mr_agent.models import AnalysisSlots, MRAnalysisResult, MRResult


def _pipeline(monkeypatch, workers, delay=0.0):
    monkeypatch.setenv("EVIMED_MR_PAIR_CONCURRENCY", str(workers))
    pipeline = MRPipeline(SimpleNamespace(), SessionState())

    def run_single(eid, oid, exp_name, out_name, output_dir, slots):
        time.sleep(delay)
        return MRAnalysisResult(exposure_id=eid, outcome_id=oid, exposure_name=exp_name, outcome_name=out_name,
                                n_instruments=5)

    pipeline._run_single = run_single
    return pipeline


PAIRS = [("e0", "o0", "E0", "O0"), ("e1", "o1", "E1", "O1")]


def test_both_directions_return_what_steps_seven_and_eight_returned(monkeypatch, tmp_path):
    slots = AnalysisSlots(bidirectional=True)
    serial = _pipeline(monkeypatch, 1)
    expected = serial._step8_bidirectional(serial._step7_execute_mr(PAIRS, tmp_path, slots), PAIRS, tmp_path, slots)
    combined = _pipeline(monkeypatch, 3)
    got = combined._execute_both_directions(PAIRS, tmp_path, slots)
    key = lambda results: [(r.exposure_id, r.outcome_id) for r in results]  # noqa: E731
    assert key(got) == key(expected) == [("e0", "o0"), ("e1", "o1"), ("o0", "e0"), ("o1", "e1")]


def test_reverse_runs_do_not_wait_for_every_forward_run(monkeypatch, tmp_path):
    pairs = PAIRS[:1]
    slots = AnalysisSlots(bidirectional=True)
    delay = 0.4
    serial = _pipeline(monkeypatch, 3, delay)
    started = time.monotonic()
    serial._step8_bidirectional(serial._step7_execute_mr(pairs, tmp_path, slots), pairs, tmp_path, slots)
    barrier = time.monotonic() - started
    combined = _pipeline(monkeypatch, 3, delay)
    started = time.monotonic()
    combined._execute_both_directions(pairs, tmp_path, slots)
    together = time.monotonic() - started
    assert barrier >= 2 * delay and together < 1.5 * delay


def _numeric(name):
    return MRAnalysisResult(exposure_id=name, outcome_id="o", n_instruments=8,
                            mr_results=[MRResult(method="Inverse variance weighted", nsnp=8, beta=0.3, se=0.04, pval=0.001)])


def test_interpretations_run_side_by_side_in_order(monkeypatch):
    monkeypatch.setenv("EVIMED_MR_INTERPRET_CONCURRENCY", "3")
    live = {"now": 0, "max": 0}
    lock = threading.Lock()

    def chat(**kwargs):
        with lock:
            live["now"] += 1
            live["max"] = max(live["max"], live["now"])
        time.sleep(0.2)
        with lock:
            live["now"] -= 1
        return "Interpretation."

    results = [_numeric(f"e{i}") for i in range(6)]
    started = time.monotonic()
    assert MRPipeline(SimpleNamespace(chat=chat), SessionState())._step9_interpret(results) == results
    assert time.monotonic() - started < 6 * 0.2 * 0.75
    assert live["max"] == 3
    assert all(r.interpretation_status == "succeeded" for r in results)


def test_one_failed_interpretation_still_fails_the_step_and_keeps_the_others(monkeypatch):
    from mr_agent.analysis.delivery import MRDeliveryError
    monkeypatch.setenv("EVIMED_MR_INTERPRET_CONCURRENCY", "3")

    def chat(messages=None, **kwargs):
        if "e1" in str(messages):
            raise RuntimeError("provider down")
        return "Interpretation."

    results = [_numeric(f"e{i}") for i in range(3)]
    pipeline = MRPipeline(SimpleNamespace(chat=chat), SessionState())
    pipeline._interpret_single = lambda r: (_ for _ in ()).throw(RuntimeError("down")) if r.exposure_id == "e1" else "Interpretation."
    with pytest.raises(MRDeliveryError):
        pipeline._step9_interpret(results)
    assert [r.interpretation_status for r in results] == ["succeeded", "failed", "succeeded"]


@pytest.mark.parametrize("value,expected", [("", 3), ("1", 1), ("6", 6), ("0", 1), ("x", 3)])
def test_the_interpret_bound_reads_its_lever(monkeypatch, value, expected):
    monkeypatch.setenv("EVIMED_MR_INTERPRET_CONCURRENCY", value)
    assert pipeline_module.interpret_concurrency() == expected


def test_an_llm_call_stops_at_its_total_deadline(monkeypatch):
    monkeypatch.setenv("EVIMED_MR_LLM_CALL_DEADLINE_SECONDS", "1")
    client = LLMClient(api_key="synthetic-secret-never-retain")
    attempts = []

    def create(**kwargs):
        attempts.append(kwargs.get("timeout"))
        time.sleep(0.3)
        raise TimeoutError("no answer")

    client._client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    started = time.monotonic()
    with pytest.raises(Exception):
        client.chat([{"role": "user", "content": "x"}])
    elapsed = time.monotonic() - started
    # Five attempts with 3, 6, 12 and 24 s of backoff would take 45 s or more; the deadline ends it near 1 s.
    assert elapsed < 3
    assert len(attempts) < 5
    assert all(timeout is not None and timeout <= 1 for timeout in attempts)


def test_the_sdk_does_not_retry_on_its_own(monkeypatch):
    client = LLMClient(api_key="synthetic-secret-never-retain")
    assert client._get_openai_client().max_retries == 0
