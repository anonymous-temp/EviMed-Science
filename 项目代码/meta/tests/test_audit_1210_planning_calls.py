"""audit-1210 F-META-P: the scope-check batches of a planning attempt run together and change nothing.

R-CALLS MC-2: the batches of the independent scope check are independent, yet ran one after another
(about seven calls of 10-20 s, two to four planning attempts). They now run on a pool under the request
cap and are merged in batch order. Every worker count must give the receipt, the diagnostics and the
error the one-after-another path gives, whichever batch answers first.
"""
import json
import math
import threading
import time
from unittest import mock

from hypothesis import HealthCheck, example, given, settings, strategies as st

from new_meta import config
from new_meta.agents.research_planner import ResearchPlanner
from new_meta.core.protocol_scope import scope_fields
from new_meta.core.protocol_scope_sources import SCOPE_BATCH_SIZE
from tests.test_protocol_scope import TOPIC, batch_assessment, proposal, scope_response_mock

BATCH_COUNT_MAX = 9


def _protocol(extra_criteria):
    protocol = proposal()
    protocol.inclusion_criteria += [f"Clinical criterion {index}" for index in range(extra_criteria)]
    return protocol


def _run(protocol, workers, behaviour, delays, record_calls=None):
    """check_scope with a deterministic stand-in model; returns ("ok", receipt) or ("error", description)."""
    planner = ResearchPlanner()
    lock = threading.Lock()

    @scope_response_mock
    def check(messages, schema, **kwargs):
        result = batch_assessment(messages, protocol)
        first = result.fields[0].field
        batch = list(scope_fields(protocol)).index(first) // SCOPE_BATCH_SIZE
        with lock:
            count = record_calls.setdefault(batch, 0) + 1 if record_calls is not None else 1
            if record_calls is not None:
                record_calls[batch] = count
        time.sleep(delays[batch % len(delays)] / 1000)
        mode = behaviour.get(batch)
        if mode == "bad_once" and count == 1:
            result.fields[0].source_id = "invented-source-id"
        if mode == "bad_always":
            result.fields[0].source_id = "invented-source-id"
        if mode == "raises":
            raise RuntimeError(f"transport fault in batch {batch}")
        return result

    with mock.patch.object(config, "PLANNER_WORKERS", workers), mock.patch.object(planner.llm, "structured_output", check):
        try:
            return "ok", json.dumps(planner.check_scope(TOPIC, protocol), sort_keys=True, ensure_ascii=False)
        except Exception as exc:  # the class and the evidence of the failure are the compared value
            data = exc.phase.data if hasattr(exc, "phase") else getattr(exc, "scope_check_data", {})
            return "error", json.dumps({"type": type(exc).__name__, "text": str(exc),
                                        "data": data}, sort_keys=True, ensure_ascii=False, default=str)


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(
    extra=st.integers(0, 8 * BATCH_COUNT_MAX - 8),
    workers=st.integers(2, 12),
    delays=st.lists(st.integers(0, 6), min_size=1, max_size=BATCH_COUNT_MAX),
    behaviour=st.dictionaries(st.integers(0, BATCH_COUNT_MAX - 1),
                              st.sampled_from(["bad_once", "bad_always", "raises"]), max_size=3),
)
@example(extra=17, workers=8, delays=[6, 0, 3], behaviour={})
@example(extra=17, workers=8, delays=[0, 6, 0], behaviour={1: "bad_always", 2: "raises"})
@example(extra=17, workers=3, delays=[3, 0], behaviour={0: "bad_once", 2: "bad_always"})
def test_MC_2_scope_batches_in_parallel_give_the_serial_receipt_and_error_for_any_completion_order(
        extra, workers, delays, behaviour):
    protocol = _protocol(extra)
    assert _run(protocol, workers, behaviour, delays) == _run(protocol, 1, behaviour, delays)


@settings(max_examples=60, deadline=None)
@given(extra=st.integers(0, 8 * BATCH_COUNT_MAX - 8), workers=st.integers(2, 12),
       retried=st.sets(st.integers(0, BATCH_COUNT_MAX - 1), max_size=4))
def test_MC_2_a_job_that_passes_asks_exactly_the_same_calls(extra, workers, retried):
    """Calls are unchanged: one per batch, plus one more for every batch whose first answer was refused."""
    protocol = _protocol(extra)
    batches = math.ceil(len(scope_fields(protocol)) / SCOPE_BATCH_SIZE)
    behaviour = {batch: "bad_once" for batch in retried if batch < batches}
    calls_parallel, calls_serial = {}, {}
    assert _run(protocol, workers, behaviour, [0], calls_parallel)[0] == "ok"
    assert _run(protocol, 1, behaviour, [0], calls_serial)[0] == "ok"
    assert calls_parallel == calls_serial
    assert sum(calls_parallel.values()) == batches + len(behaviour)


def test_MC_2_wall_time_of_the_stand_in_job_falls_with_the_worker_count():
    """Seven batches of 50 ms: serial is the sum, parallel is about one call."""
    protocol = _protocol(25)  # 50 fields: 7 batches
    assert math.ceil(len(scope_fields(protocol)) / SCOPE_BATCH_SIZE) == 7
    started = time.perf_counter()
    assert _run(protocol, 1, {}, [50])[0] == "ok"
    serial = time.perf_counter() - started
    started = time.perf_counter()
    assert _run(protocol, 8, {}, [50])[0] == "ok"
    parallel = time.perf_counter() - started
    print(f"MC-2 stand-in wall time: 1 worker {serial:.2f} s, 8 workers {parallel:.2f} s")
    assert serial >= 7 * 0.05 and parallel < serial / 3
