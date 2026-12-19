"""fetch_details: larger batches, bounded concurrency, one shared rate limit, one total deadline (engines-perf #3).

The serial loop of 50-id batches slept 1.1 s after every batch without a key (2000 PMIDs about 104 s). Each property
compares the parallel path with the serial one on a stand-in for NCBI that answers the ids it was asked for.
"""
from __future__ import annotations

import threading
import time

import pytest

from new_meta.tools import pubmed


def _article(pmid: str) -> str:
    return (f"<PubmedArticle><MedlineCitation><PMID>{pmid}</PMID><Article><ArticleTitle>T{pmid}</ArticleTitle>"
            f"<Journal><Title>J</Title></Journal></Article></MedlineCitation></PubmedArticle>")


class _Response:
    def __init__(self, ids):
        self.text = "<PubmedArticleSet>" + "".join(_article(pmid) for pmid in ids) + "</PubmedArticleSet>"

    def raise_for_status(self):
        return None


@pytest.fixture
def ncbi(monkeypatch):
    seen = {"starts": [], "live": 0, "max": 0, "delay": 0.2, "fail": set()}
    lock = threading.Lock()

    def post(url, data=None, timeout=None):
        ids = data["id"].split(",")
        with lock:
            seen["starts"].append(time.monotonic())
            seen["live"] += 1
            seen["max"] = max(seen["max"], seen["live"])
        time.sleep(seen["delay"])
        with lock:
            seen["live"] -= 1
        if ids[0] in seen["fail"]:
            raise pubmed.requests.exceptions.ConnectionError("down")
        return _Response(ids)

    monkeypatch.setattr(pubmed.requests, "post", post)
    monkeypatch.setattr(pubmed, "PUBMED_API_KEY", "")
    return seen


PMIDS = [str(100000 + i) for i in range(1000)]


def test_parallel_fetch_returns_every_record_in_order_and_faster(ncbi):
    ncbi["delay"] = 0.6  # a request outlasts the 1/3 s spacing, as a 200-id EFetch does
    started = time.monotonic()
    serial = pubmed.fetch_details(PMIDS, batch_size=200, workers=1)
    serial_seconds = time.monotonic() - started
    started = time.monotonic()
    parallel = pubmed.fetch_details(PMIDS, batch_size=200, workers=3)
    parallel_seconds = time.monotonic() - started
    assert [paper["pmid"] for paper in parallel] == [paper["pmid"] for paper in serial] == PMIDS
    assert ncbi["max"] >= 2
    assert parallel_seconds < serial_seconds * 0.7


def test_request_starts_keep_ncbis_rate_without_a_key(ncbi):
    ncbi["delay"] = 0.0
    pubmed.fetch_details(PMIDS, batch_size=100, workers=3)
    starts = sorted(ncbi["starts"])
    gaps = [later - earlier for earlier, later in zip(starts, starts[1:])]
    assert len(starts) == 10 and min(gaps) >= 1 / 3 - 0.02


def test_the_deadline_bounds_the_call_and_keeps_what_finished(ncbi):
    ncbi["delay"] = 0.0
    started = time.monotonic()
    papers = pubmed.fetch_details(PMIDS, batch_size=50, workers=3, deadline_seconds=1.0)
    assert time.monotonic() - started < 2.0
    # 20 batches at 3 starts a second cannot all start within one second; those that did are kept, in order.
    assert 0 < len(papers) < len(PMIDS)
    assert [paper["pmid"] for paper in papers] == PMIDS[:len(papers)]


def test_a_failed_batch_is_left_out_and_the_others_are_kept(ncbi, monkeypatch):
    monkeypatch.setattr(pubmed.time, "sleep", lambda seconds: None)
    ncbi["delay"] = 0.0
    ncbi["fail"] = {PMIDS[200]}
    papers = pubmed.fetch_details(PMIDS, batch_size=200, workers=3)
    assert [paper["pmid"] for paper in papers] == PMIDS[:200] + PMIDS[400:]


def test_no_pmids_fetches_nothing(ncbi):
    assert pubmed.fetch_details([]) == [] and ncbi["starts"] == []
