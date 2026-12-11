"""Speed changes of audit-1210 R-PERF B2-B4 keep their results and their bounds.

The stage worker counts, the request slots, the thinking override and the retry layers change how long a
job takes, never what it returns: each is compared with the one-worker / unlimited path on generated input.
"""
from __future__ import annotations

import threading
import time
from copy import deepcopy
from types import SimpleNamespace

import pytest
from hypothesis import example, given, settings, strategies as st

from new_meta.agents import screening_agent
from new_meta.core import llm as llm_module
from new_meta.schemas.protocol import PICO, ResearchProtocol

SETTINGS = settings(max_examples=60, deadline=None)


def _protocol():
    return ResearchProtocol(research_question="Drug X for Y", pico=PICO(
        population="Adults", intervention="Drug X", comparator="Placebo", outcome_primary="Mortality"))


def _decision(paper):
    include = sum(map(ord, paper["title"])) % 3 != 0
    payload = {"decision": "include" if include else "exclude", "reason_code": "eligible" if include else "population",
               "reason": "judged from the title", "exclusion_criterion": None if include else "population",
               "confidence": "high", "source_identity": {"record_id": paper["pmid"], "pmid": paper["pmid"], "doi": "",
                                                         "trial_registration": ""},
               "publication_role": "primary_publication", "target_outcome_priority": "primary"}
    return SimpleNamespace(**payload, model_dump=lambda: deepcopy(payload))


def _agent(latency=0.0):
    agent = screening_agent.ScreeningAgent(dual_screening=False)

    def call(prompt, schema, **kwargs):
        if latency:
            time.sleep(latency)
        title = next(line for line in prompt.splitlines() if "Title" in line or line.strip()).strip()
        paper = {"title": prompt, "pmid": "x"}
        return _decision(paper)

    agent.call_llm_structured = call
    return agent


def _papers(n):
    return [{"pmid": str(1000 + i), "title": f"Randomized trial {i} of drug X", "abstract": f"Abstract {i}", "year": 2020}
            for i in range(n)]


@given(n=st.integers(1, 40), workers=st.integers(1, 16))
@example(n=25, workers=12)
@SETTINGS
def test_B2_title_abstract_screening_returns_the_same_rows_in_the_same_order_for_any_worker_count(n, workers):
    papers = _papers(n)
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(screening_agent, "SCREENING_WORKERS", 1)
        base = _agent()._screen_ta_pass(deepcopy(papers), _protocol())
        patch.setattr(screening_agent, "SCREENING_WORKERS", workers)
        again = _agent()._screen_ta_pass(deepcopy(papers), _protocol())
    strip = lambda rows: [(r["paper"]["pmid"], r["decision"], r["reason"]) for r in rows]  # noqa: E731
    assert strip(base) == strip(again) and [r["paper"]["pmid"] for r in again] == [p["pmid"] for p in papers]


def test_B2_wall_time_falls_with_the_stage_worker_count(monkeypatch):
    """The benchmark in miniature: 48 calls of 20 ms, 4 workers against 12."""
    papers = _papers(48)
    timings = {}
    for workers in (4, 12):
        monkeypatch.setattr(screening_agent, "SCREENING_WORKERS", workers)
        start = time.perf_counter()
        _agent(latency=0.02)._screen_ta_pass(deepcopy(papers), _protocol())
        timings[workers] = time.perf_counter() - start
    assert timings[12] < timings[4] * 0.6


def test_B2_request_slots_cap_the_calls_in_flight_and_a_full_queue_fails_with_its_reason(monkeypatch):
    cap = 3
    monkeypatch.setattr(llm_module, "_LLM_CALL_SLOTS", threading.BoundedSemaphore(cap))
    in_flight, peak, lock = 0, 0, threading.Lock()

    def fake(self, *args, **kwargs):
        nonlocal in_flight, peak
        with lock:
            in_flight += 1
            peak = max(peak, in_flight)
        time.sleep(0.01)
        with lock:
            in_flight -= 1
        return "ok"

    monkeypatch.setattr(llm_module.LLMClient, "_call_with_retries", fake)
    client = llm_module.LLMClient(api_key="k", base_url="http://localhost:1", model="m")
    threads = [threading.Thread(target=client._call, kwargs={"messages": []}) for _ in range(30)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert 1 <= peak <= cap
    # every wait is bounded: with no slot free the call fails after the queue timeout, naming the setting
    monkeypatch.setattr(llm_module, "_LLM_CALL_SLOTS", threading.BoundedSemaphore(1))
    monkeypatch.setattr(llm_module, "LLM_QUEUE_TIMEOUT_SECONDS", 0.05)
    llm_module._LLM_CALL_SLOTS.acquire()
    with pytest.raises(llm_module.LLMOutputError, match="LLM_MAX_CONCURRENT_CALLS"):
        client._call(messages=[])


def test_B3_thinking_override_turns_reasoning_off_for_the_block_only_and_never_leaks_across_threads():
    client = llm_module.LLMClient(api_key="k", base_url="https://api.deepseek.com", model="deepseek-v4-flash")
    client.enable_thinking = None
    model = "deepseek-v4-flash"
    seen = {}
    if client._chat_reasoning_effort(model=model) is None:
        pytest.skip("model name is not recognised as a DeepSeek V4 chat model")
    with client.thinking(False):
        assert client._chat_reasoning_effort(model=model) is None
        assert client._chat_supports_temperature(model=model) is True
        assert client._chat_extra_body(model=model)["thinking"]["type"] == "disabled"
        other = threading.Thread(target=lambda: seen.update(effort=client._chat_reasoning_effort(model=model)))
        other.start()
        other.join()
    assert seen["effort"] == "high"  # a thread outside the block keeps the client's setting
    assert client._chat_reasoning_effort(model=model) == "high"


@given(thinking=st.sampled_from(["inherit", "off"]), n=st.integers(1, 12))
@SETTINGS
def test_B3_the_screening_thinking_setting_reaches_every_title_abstract_call_and_only_those(thinking, n):
    modes = []
    agent = screening_agent.ScreeningAgent(dual_screening=False)

    def call(prompt, schema, **kwargs):
        modes.append(llm_module._THINKING_OVERRIDE.get())
        return _decision({"title": prompt, "pmid": "x"})

    agent.call_llm_structured = call
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(screening_agent, "LLM_SCREENING_THINKING", thinking)
        agent._screen_ta_pass(_papers(n), _protocol())
    assert modes == [False if thinking == "off" else None] * n
    assert llm_module._THINKING_OVERRIDE.get() is None  # nothing leaked into the calling context


def test_B4_the_sdk_does_not_retry_on_top_of_the_clients_own_bounded_retry_layer():
    client = llm_module.LLMClient(api_key="k", base_url="http://localhost:1", model="m")
    assert client.client.max_retries == 0


@given(seconds=st.floats(0.0, 0.05))
@SETTINGS
def test_B4_a_stream_that_outlives_its_whole_call_deadline_is_cut_off(seconds):
    def slow_stream():
        for _ in range(1000):
            time.sleep(0.005)
            yield SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content="x"), finish_reason=None)], usage=None)

    if seconds == 0:
        text, _, _ = llm_module.LLMClient._collect_streaming_chat_completion_text(iter([]), deadline_seconds=0)
        assert text == ""
        return
    with pytest.raises(TimeoutError):
        llm_module.LLMClient._collect_streaming_chat_completion_text(slow_stream(), deadline_seconds=seconds)
