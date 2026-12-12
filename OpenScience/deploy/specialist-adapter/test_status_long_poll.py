"""R-PERF B5 / F-MCP: the adapter's status wait is a long poll that ends when the job changes, not a fixed sleep."""
from __future__ import annotations

from pathlib import Path

import pytest
from hypothesis import given, settings, strategies as st

from test_service import _load_service


@pytest.fixture(scope="module")
def service(tmp_path_factory):
    """The adapter module, loaded once for a topic-selection engine (the wait does not depend on the kind)."""
    patch = pytest.MonkeyPatch()
    try:
        module, _client, _secret, _workspace = _load_service(tmp_path_factory.mktemp("long-poll"), patch, kind="research-topic-selection")
        yield module
    finally:
        patch.undo()


def _result(status: str, stage: str | None, percent: int | None) -> dict:
    data: dict = {"jobStatus": status}
    if stage is not None:
        data["progress"] = {"stage": stage, **({"percent": percent} if percent is not None else {})}
    return {"data": data}


_STATUS = st.sampled_from(["queued", "running", "succeeded", "failed"])
# A percent is the engine's progress, and the engine reports progress with a stage: a state without a stage has no percent to see.
STATES = st.one_of(
    st.tuples(_STATUS, st.none(), st.none()),
    st.tuples(_STATUS, st.sampled_from(["search", "write"]), st.sampled_from([None, 10, 40])),
)


@settings(max_examples=200, deadline=None)
@given(st.lists(STATES, min_size=1, max_size=8), st.integers(0, 60))
def test_the_wait_ends_at_the_first_change_or_terminal_state_never_later(service, states, wait):
    """The call returns the first read that differs from the opening read, or a terminal one, or the last one at the bound."""
    reads = iter(states + [states[-1]] * 200)
    clock = {"now": 0.0}
    served = []

    def status(_arguments, _workspace):
        served.append(1)
        return _result(*next(reads))

    original = (service._status, service.time.monotonic, service.time.sleep)
    service._status = status
    service.time.monotonic = lambda: clock["now"]
    service.time.sleep = lambda seconds: clock.__setitem__("now", clock["now"] + max(seconds, 0.001))
    try:
        result = service._status_with_wait({"waitSeconds": wait}, Path("."))
    finally:
        service._status, service.time.monotonic, service.time.sleep = original
    opening = states[0]
    # The first read that is terminal or differs from the opening read ends the wait; with none, the bound does (one read a second).
    first_change = next((index for index, state in enumerate(states) if state[0] not in {"queued", "running"} or state != opening), len(states) + 10**6)
    assert len(served) == min(first_change + 1, wait + 1)


def test_a_stage_change_ends_the_wait_before_the_bound(service):
    """The original case: a job that moves from `search` to `write` within a 45 s wait is returned at the change."""
    sequence = iter([_result("running", "search", 10), _result("running", "search", 10), _result("running", "write", 40)])
    clock = {"now": 0.0}
    original = (service._status, service.time.monotonic, service.time.sleep)
    service._status = lambda _a, _w: next(sequence)
    service.time.monotonic = lambda: clock["now"]
    service.time.sleep = lambda seconds: clock.__setitem__("now", clock["now"] + seconds)
    try:
        result = service._status_with_wait({"waitSeconds": 45}, Path("."))
    finally:
        service._status, service.time.monotonic, service.time.sleep = original
    assert result["data"]["progress"]["stage"] == "write"
    assert clock["now"] < 5, "returned at the change, not at 45 s"
