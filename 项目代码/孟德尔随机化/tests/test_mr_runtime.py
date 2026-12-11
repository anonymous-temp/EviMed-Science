"""Liveness, concurrency, the run ledger and the reverse pair (round 2, 2026-12-10).

R-PERF B6 (a source that cannot be reached is reported once and promptly), B7 (pairs run
concurrently and return what the serial loop returned), W3-2 / W3-3 / D5-3 (the ledger
names a relaxed threshold and an ancestry mismatch), W3-6 (a bidirectional catalogue run).
"""
from __future__ import annotations

import threading
import time
import urllib.error
from types import SimpleNamespace

import pytest
from hypothesis import HealthCheck, given, settings, strategies as st

import evimed_runner
from mr_agent.analysis import pipeline as pipeline_module
from mr_agent.analysis.pipeline import MRPipeline, pair_concurrency
from mr_agent.models import AnalysisSlots, MRAnalysisResult, SessionState
from mr_agent.tools import open_sumstats as osm


# ------------------------------------------------------------------------- B6

class _DeadOpener:
    def __init__(self):
        self.calls = 0

    def __call__(self, request, timeout=None):
        self.calls += 1
        raise urllib.error.URLError("no route to host")


@settings(max_examples=50, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(later=st.integers(1, 40), attempts=st.integers(1, 4))
def test_B6_an_unreachable_host_spends_its_bounded_attempts_once_and_is_reported_once(monkeypatch, later, attempts):
    monkeypatch.setattr(osm.time, "sleep", lambda seconds: None)
    opener = _DeadOpener()
    http = osm._Http(opener=opener)
    url = "https://ftp.ebi.ac.uk/pub/GCST1/file.tsv.gz"
    with pytest.raises(osm.OpenSourceError) as first:
        http.open(url, attempts=attempts)
    assert first.value.code == "mr_open_source_unavailable"
    assert opener.calls == attempts
    for _ in range(later):                       # every later request, from any thread, fails at once
        with pytest.raises(osm.OpenSourceDown) as again:
            http.open(url + "?range", headers={"Range": "bytes=0-9"})
        assert again.value.code == "mr_open_source_unavailable"
    assert opener.calls == attempts               # no further connection was tried


def test_B6_a_host_that_answered_is_never_marked_down_by_one_dropped_connection(monkeypatch):
    monkeypatch.setattr(osm.time, "sleep", lambda seconds: None)
    state = {"n": 0}

    def opener(request, timeout=None):
        state["n"] += 1
        if state["n"] == 2:
            raise urllib.error.URLError("reset")
        return SimpleNamespace(close=lambda: None)

    http = osm._Http(opener=opener)
    url = "https://www.ebi.ac.uk/gwas/rest/api/studies/GCST1"
    http.open(url)
    with pytest.raises(osm.OpenSourceError) as dropped:
        http.open(url, attempts=1)
    assert not isinstance(dropped.value, osm.OpenSourceDown)
    http.open(url)                                # still usable


def test_B6_a_download_slower_than_the_tolerated_rate_is_given_up_with_the_named_code(monkeypatch, tmp_path):
    import os
    monkeypatch.setattr(osm, "_DEADLINE_SLACK_SECONDS", 0.2)
    monkeypatch.setattr(osm, "_min_bytes_per_second", lambda: 10**9)

    def slow(http, url, first, last, total, descriptor, stop, tally):
        stop.wait(5)
        raise osm._Stopped()

    monkeypatch.setattr(osm, "_fetch_span", slow)
    descriptor = os.open(tmp_path / "spool", os.O_RDWR | os.O_CREAT, 0o600)
    started = time.monotonic()
    with pytest.raises(osm.OpenSourceError) as caught:
        osm._fetch_ranges("https://x/y", 4 * 1024 * 1024, osm._Http(opener=_DeadOpener()), descriptor, 1024 * 1024, 4)
    os.close(descriptor)
    assert caught.value.code == "mr_open_source_unavailable" and "KB/s" in str(caught.value)
    assert time.monotonic() - started < 4


def test_B6_the_connection_timeout_is_twenty_seconds_unless_set(monkeypatch):
    monkeypatch.delenv("EVIMED_MR_OPEN_HTTP_TIMEOUT_SECONDS", raising=False)
    assert osm._timeout() == 20


# ------------------------------------------------------------------------- B7

def _pipeline(monkeypatch, workers, failing, delay=0.0, seen=None):
    monkeypatch.setenv("EVIMED_MR_PAIR_CONCURRENCY", str(workers))
    pipeline = MRPipeline(SimpleNamespace(), SessionState())
    lock = threading.Lock()
    live = {"now": 0, "max": 0}

    def run_single(eid, oid, exp_name, out_name, output_dir, slots):
        with lock:
            live["now"] += 1
            live["max"] = max(live["max"], live["now"])
        time.sleep(delay)
        with lock:
            live["now"] -= 1
            if seen is not None:
                seen.append((eid, oid))
        return MRAnalysisResult(exposure_id=eid, outcome_id=oid, exposure_name=exp_name, outcome_name=out_name,
                                n_instruments=0 if eid in failing else 5)

    pipeline._run_single = run_single
    return pipeline, live


@settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(
    groups=st.lists(st.integers(1, 3), min_size=1, max_size=6),
    failing=st.sets(st.integers(0, 5), max_size=4),
    workers=st.integers(2, 4),
)
def test_B7_concurrent_pairs_return_exactly_what_the_serial_loop_returned(monkeypatch, tmp_path, groups, failing, workers):
    """groups[i] alternates (fallback GWAS ids) for the i-th exposure-outcome combination, interleaved."""
    pairs = []
    for position in range(max(groups)):
        for combination, size in enumerate(groups):
            if position < size:
                pairs.append((f"e{combination}_{position}", f"o{combination}", f"E{combination}", f"O{combination}"))
    bad = {f"e{c}_{p}" for c in failing for p in range(3)}
    serial_seen, parallel_seen = [], []
    serial, _ = _pipeline(monkeypatch, 1, bad, seen=serial_seen)
    expected = [(r.exposure_id, r.outcome_id) for r in serial._step7_execute_mr(pairs, tmp_path, AnalysisSlots())]
    parallel, _ = _pipeline(monkeypatch, workers, bad, seen=parallel_seen)
    got = [(r.exposure_id, r.outcome_id) for r in parallel._step7_execute_mr(pairs, tmp_path, AnalysisSlots())]
    assert got == expected                                 # same results, same order
    assert sorted(parallel_seen) == sorted(serial_seen)    # and the same alternates were tried / skipped


def test_B7_independent_combinations_overlap_and_the_bound_holds(monkeypatch, tmp_path):
    pairs = [(f"e{i}", f"o{i}", f"E{i}", f"O{i}") for i in range(6)]
    delay = 0.25
    serial, _ = _pipeline(monkeypatch, 1, set(), delay=delay)
    started = time.monotonic()
    serial._step7_execute_mr(pairs, tmp_path, AnalysisSlots())
    serial_seconds = time.monotonic() - started
    parallel, live = _pipeline(monkeypatch, 3, set(), delay=delay)
    started = time.monotonic()
    parallel._step7_execute_mr(pairs, tmp_path, AnalysisSlots())
    parallel_seconds = time.monotonic() - started
    assert live["max"] == 3
    assert parallel_seconds < serial_seconds / 2          # 6 x 0.25 s serial, about 2 x 0.25 s with three at once


@pytest.mark.parametrize("value,expected", [("", 3), ("1", 1), ("5", 5), ("0", 1), ("x", 3)])
def test_B7_the_concurrency_bound_reads_its_lever(monkeypatch, value, expected):
    monkeypatch.setenv("EVIMED_MR_PAIR_CONCURRENCY", value)
    assert pair_concurrency() == expected


def test_B7_progress_callbacks_from_the_pair_threads_do_not_interleave(monkeypatch, tmp_path):
    inside = {"now": 0, "overlap": False}

    def callback(message, pct):
        inside["now"] += 1
        inside["overlap"] |= inside["now"] > 1
        time.sleep(0.01)
        inside["now"] -= 1

    pipeline, _ = _pipeline(monkeypatch, 4, set(), delay=0.05)
    pipeline.on_progress = callback
    pipeline._step7_execute_mr([(f"e{i}", f"o{i}", f"E{i}", f"O{i}") for i in range(8)], tmp_path, AnalysisSlots())
    assert inside["overlap"] is False


# ------------------------------------------------------------------------- W3-2 / W3-3 / D5-3 (the ledger)

@pytest.fixture(autouse=True)
def _no_plot_inspection(monkeypatch):
    """Plot inspection needs PyPDF2 and real figures, which the ledger tests here are not about."""
    monkeypatch.setattr(evimed_runner, "diagnostic_plot_checks", lambda result: {
        name: {"status": "skipped", "reason": "insufficient_instruments"}
        for name in ("scatter_plot", "forest_plot", "funnel_plot", "loo_plot")})


def _result(**kwargs):
    return MRAnalysisResult(exposure_id="a", outcome_id="b", n_instruments=5, **kwargs)


def test_W3_2_a_relaxed_threshold_degrades_the_instrument_selection_module():
    modules = evimed_runner._module_ledger([_result(instrument_threshold_relaxed=True, pval_threshold=5e-6)], False)
    assert modules["instrumentSelection"]["status"] == "degraded"
    assert "5.0e-06" in modules["instrumentSelection"]["reason"]
    assert evimed_runner._module_ledger([_result()], False)["instrumentSelection"]["status"] == "ok"


def test_MR2_3_an_unmatched_clumping_panel_degrades_the_instrument_selection_module():
    result = _result(instrument_selection={"reference": "EUR", "reference_status": "unmatched_ancestry",
                                           "exposure_population": "Mixed"})
    reason = evimed_runner._module_ledger([result], False)["instrumentSelection"]["reason"]
    assert "EUR" in reason and "Mixed" in reason


@pytest.mark.parametrize("exposure,outcome,status", [
    ("East Asian", "European", "mismatched"), ("European", "European", "matched"),
    ("European", "Mixed", "unknown"), (None, "European", "unknown"), ("EAS", "East Asian", "matched"),
])
def test_W3_3_ancestry_match_is_computed_from_the_two_recorded_populations_and_a_mismatch_is_in_the_ledger(exposure, outcome, status):
    result = _result(exposure_metadata={"population": exposure}, outcome_metadata={"population": outcome})
    assert result.ancestry_match["status"] == status
    assert result.model_dump(mode="json")["ancestry_match"]["status"] == status          # recorded in the run json
    modules = evimed_runner._module_ledger([result], False)
    assert ("ancestryMatch" in modules) is (status == "mismatched")


@pytest.mark.parametrize("language", ["en", "zh"])
def test_W3_3_the_limitations_say_what_the_two_populations_were(language):
    from mr_agent.paper.generator import PaperGenerator
    result = _result(exposure_name="x", outcome_name="y", exposure_metadata={"population": "East Asian"},
                     outcome_metadata={"population": "European"})
    generator = PaperGenerator(SimpleNamespace(), SessionState(analysis_results=[result]), language=language)
    text = generator._grounded_limitations([result])
    assert "East Asian" in text and "European" in text
    assert ("differ" in text) if language == "en" else ("不一致" in text)


def test_W3_7_no_paper_text_hard_codes_a_european_ancestry():
    from pathlib import Path
    root = Path(evimed_runner.__file__).parent / "mr_agent" / "paper"
    for path in root.glob("*.py"):
        text = path.read_text(encoding="utf-8")
        assert "primarily based on European-ancestry" not in text and "主要基于欧洲人群" not in text


def test_W3_5_a_curated_lead_selection_is_worded_as_such_not_as_a_genome_wide_count():
    from mr_agent.paper.generator import PaperGenerator
    selection = {"method": "distance_pruning", "windowKb": 10000, "pThreshold": 5e-8, "genomeWideSignificantVariants": 41,
                 "afterClumping": 30, "candidateSource": "GWAS Catalog curated associations", "candidatesListed": 120}
    text = PaperGenerator._catalog_clumping_sentence(selection, zh=False)
    assert "120 curated lead associations" in text and "not a genome-wide scan" in text and "41 were at p<5e-08" in text
    genome_wide = {k: v for k, v in selection.items() if k not in {"candidateSource", "candidatesListed"}}
    assert "41 variants at p<5e-08" in PaperGenerator._catalog_clumping_sentence(genome_wide, zh=False)


# ------------------------------------------------------------------------- the named failure code

def test_MR2_6_an_underivable_effect_reaches_the_run_as_its_own_code():
    failed = MRAnalysisResult(exposure_id="a", outcome_id="b", analysis_status="failed",
                              analysis_error_code="mr_input_effect_underivable")
    other = MRAnalysisResult(exposure_id="a", outcome_id="b", analysis_status="failed", analysis_error_code="no_instruments")
    assert evimed_runner._analysis_failure_code([failed]) == "mr_input_effect_underivable"
    assert evimed_runner._analysis_failure_code([other]) == ""
