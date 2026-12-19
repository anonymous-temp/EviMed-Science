"""The PubMed phase and the ROR lookup run on bounded pools, and the outcome does not depend on timing."""

from __future__ import annotations

import threading
import time

import pytest
import requests
from hypothesis import given, settings
from hypothesis import strategies as st

from bibliometric.cleaning import ror_lookup
from bibliometric.config import Config
from bibliometric.pubmed import connector as pubmed


def _connector(**overrides):
    config = Config(ncbi_api_key="k", ncbi_email="", **overrides)  # a key means 10 requests/s
    config.rate_limit = 1000.0  # the unit tests measure scheduling, not the throttle
    return pubmed.PubMedConnector(config)


def _serial_census(counts, lo, hi):
    """The original depth-first bisection, kept here as the oracle."""
    census = {}

    def walk(a, b, known):
        count = known if known is not None else sum(counts.get(y, 0) for y in range(a, b + 1))
        if count == 0:
            return
        if a == b:
            census[a] = count
            return
        mid = (a + b) // 2
        walk(a, mid, None)
        walk(mid + 1, b, None)

    walk(lo, hi, sum(counts.get(y, 0) for y in range(lo, hi + 1)))
    return census


@settings(max_examples=60, deadline=None)
@given(counts=st.dictionaries(st.integers(1990, 2025), st.integers(1, 800), min_size=1, max_size=30))
def test_property_parallel_census_equals_the_serial_walk(counts):
    c = _connector()
    calls = []
    lock = threading.Lock()

    def fake_count(_params, window):
        a, b = int(window[0][:4]), int(window[1][:4])
        with lock:
            calls.append((a, b))
        return sum(n for y, n in counts.items() if a <= y <= b)

    c._count = fake_count
    total = sum(counts.values())
    census = c._year_census({}, "1990/01/01", "2025/12/31", total)
    assert census == _serial_census(counts, 1990, 2025)
    assert len(calls) == len(set(calls)), "no window is counted twice"


def test_the_census_overlaps_requests_but_never_exceeds_the_worker_bound():
    c = _connector(pubmed_max_workers=4)
    counts = {year: 10 for year in range(1990, 2026)}
    state = {"active": 0, "peak": 0}
    lock = threading.Lock()

    def slow_count(_params, window):
        with lock:
            state["active"] += 1
            state["peak"] = max(state["peak"], state["active"])
        time.sleep(0.02)
        with lock:
            state["active"] -= 1
        a, b = int(window[0][:4]), int(window[1][:4])
        return sum(n for y, n in counts.items() if a <= y <= b)

    c._count = slow_count
    started = time.monotonic()
    census = c._year_census({}, "1990/01/01", "2025/12/31", sum(counts.values()))
    elapsed = time.monotonic() - started
    assert census == counts
    assert 2 <= state["peak"] <= 4
    # ~70 windows x 20 ms is 1.4 s serially; levels of up to 4 at a time is far less.
    assert elapsed < 1.0, elapsed


def test_the_workers_follow_the_rate_limit_and_the_cap():
    config = Config()
    assert pubmed.PubMedConnector(config)._workers() == 3  # no key: 3 requests/s
    config = Config(ncbi_api_key="k")
    assert pubmed.PubMedConnector(config)._workers() == 6  # 10 requests/s, capped at 6
    config = Config(pubmed_max_workers=1, ncbi_api_key="k")
    assert pubmed.PubMedConnector(config)._workers() == 1


def test_stratified_years_are_fetched_concurrently_and_returned_in_year_order():
    c = _connector()
    counts = {2018: 40, 2019: 40, 2020: 40}
    c.last_search = {"sort": "relevance"}
    c._year_census = lambda *a, **k: dict(counts)
    seen = []

    def fake_page(params, quota):
        year = int(params["mindate"][:4])
        time.sleep(0.01 * (2021 - year))  # the earliest year answers last
        seen.append(year)
        return [f"{year}-{i}" for i in range(quota)]

    c._page_ids = fake_page
    pmids = c._stratified_pmids({"sort": "relevance"}, "q", None, None, 120, 60)
    assert pmids == [f"{y}-{i}" for y in (2018, 2019, 2020) for i in range(20)]
    assert c.last_search["allocation"] == {"2018": 20, "2019": 20, "2020": 20}


def test_one_failed_year_keeps_the_other_years_and_names_the_loss():
    c = _connector()
    c.last_search = {"sort": "relevance"}
    c._year_census = lambda *a, **k: {2018: 50, 2019: 50}

    def fake_page(params, quota):
        if params["mindate"].startswith("2019"):
            raise requests.ConnectionError("reset")
        return [f"a{i}" for i in range(quota)]

    c._page_ids = fake_page
    pmids = c._stratified_pmids({"sort": "relevance"}, "q", None, None, 100, 40)
    assert len(pmids) == 20 and c.last_search["failed_years"] == {"2019": "ConnectionError"}


def test_an_exhausted_search_budget_gives_the_named_fallback_not_a_skewed_census():
    c = _connector()
    c.last_search = {"sort": "relevance"}

    def deadline(*_a, **_k):
        raise pubmed.PhaseDeadlineExceeded("budget")

    c._year_census = deadline
    c._page_ids = lambda params, quota: [str(i) for i in range(quota)]
    pmids = c._stratified_pmids({"sort": "relevance"}, "q", None, None, 9000, 50)
    assert len(pmids) == 50
    assert c.last_search["census_incomplete"] == "search_budget_exhausted"
    assert c.last_search["sampling_rule"] == "first_50_in_relevance_order"


def test_requests_after_the_phase_budget_are_refused_without_a_call(monkeypatch):
    c = _connector()
    c._start_phase(1.0)
    c._deadline = time.monotonic() - 1
    called = []
    monkeypatch.setattr(c.session, "get", lambda *a, **k: called.append(1))
    with pytest.raises(pubmed.PhaseDeadlineExceeded):
        c._request_with_retry("https://example.org", {})
    assert called == []


def test_fetch_details_keeps_finished_batches_when_the_budget_runs_out(monkeypatch):
    c = _connector(batch_size=2, pubmed_fetch_budget_seconds=1.0)
    pmids = [str(i) for i in range(10)]

    def fake_fetch(idx, chunk, total):
        if idx >= 3:
            raise pubmed.PhaseDeadlineExceeded("budget")
        return idx, f"<xml{idx}/>"

    c._fetch_batch = fake_fetch
    chunks = c.fetch_details(pmids)
    assert chunks == ["<xml0/>", "<xml1/>", "<xml2/>"]
    assert c.last_fetch["failed_batches"] == 2 and c.last_fetch["failed_records"] == 4
    assert c.last_fetch["failure_kinds"] == ["PhaseDeadlineExceeded"]
    assert c.last_fetch["fetched_at"].endswith("+00:00")


def test_progress_callback_errors_never_fail_the_fetch():
    c = _connector(batch_size=2)

    def boom(*_a):
        raise RuntimeError("ui down")

    c.progress = boom
    c._fetch_batch = lambda idx, chunk, total: (idx, "<x/>")
    assert c.fetch_details(["1", "2", "3"]) == ["<x/>", "<x/>"]


# ---- ROR ---------------------------------------------------------------------------------------


def _articles(names):
    return [{"institutions": [name]} for name in names]


def test_ror_lookups_run_concurrently_in_the_same_mapping_order():
    names = [f"University {i}" for i in range(40)]
    calls = []

    def fake_lookup(name):
        calls.append(name)
        time.sleep(0.05)
        return name.replace("University", "Univ.")

    report: dict = {}
    started = time.monotonic()
    mapping = ror_lookup.resolve_institutions(_articles(names), top_n=40, report=report, lookup=fake_lookup)
    elapsed = time.monotonic() - started
    assert mapping == {n: n.replace("University", "Univ.") for n in names}
    assert elapsed < 1.5, f"40 x 50 ms serially is 2 s; got {elapsed:.2f}"
    assert report["looked_up"] == 40 and report["resolved"] == 40 and report["skipped_after_budget"] == 0
    assert report["fetched_at"].endswith("+00:00")


def test_ror_budget_leaves_unanswered_names_raw_and_says_how_many():
    names = [f"Institute {i}" for i in range(10)]
    report: dict = {}
    # A budget under one second is raised to one second; every lookup past it is skipped.
    mapping = ror_lookup.resolve_institutions(
        _articles(names), top_n=10, workers=1, budget_seconds=1.0, report=report,
        lookup=lambda name: (time.sleep(0.4), name + " (ROR)")[1],
    )
    assert report["looked_up"] + report["skipped_after_budget"] == 10
    assert report["skipped_after_budget"] >= 1
    assert len(mapping) == report["looked_up"]


def test_ror_failures_are_not_mappings():
    mapping = ror_lookup.resolve_institutions(_articles(["A", "B"]), top_n=5, lookup=lambda name: None)
    assert mapping == {}
