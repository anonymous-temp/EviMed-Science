"""iCite refuses a request line over about 4 KB (HTTP 413). A 400-PMID batch of
8-digit PMIDs is 4.4 KB, so the primary citation source resolved only the last
partial batch (measured 2026-12-18). Batches stay under the limit and run in
a bounded pool."""

from __future__ import annotations

import threading
import time
from urllib.parse import urlencode

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from bibliometric.analysis import citations

URL_LIMIT = 4096


class _Response:
    def __init__(self, payload=None, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def json(self):
        return self._payload


class _IciteSession:
    """Answers like iCite: 413 when the request line is over 4 KB, else one row per PMID."""

    def __init__(self, fail_first=0, hold=0.0):
        self.line_lengths = []
        self.batches = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()
        self.fail_first = fail_first
        self.hold = hold

    def get(self, url, params=None, timeout=None):
        assert url == citations.ICITE_URL
        line = f"GET /api/pubs?{urlencode(params)} HTTP/1.1"
        with self._lock:
            self.line_lengths.append(len(line))
            self.batches.append(params["pmids"].split(","))
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            failing = self.fail_first > 0
            self.fail_first -= 1 if failing else 0
        try:
            if self.hold:
                time.sleep(self.hold)
            if len(line) > URL_LIMIT:
                return _Response(status_code=413)
            if failing:
                return _Response(status_code=503)
            pmids = params["pmids"].split(",")
            return _Response({"data": [{"pmid": int(p), "citation_count": int(p) % 97, "references": [], "cited_by": []} for p in pmids]})
        finally:
            with self._lock:
                self.active -= 1


def _articles(count):
    # 8-digit PMIDs: every record published since about 2013.
    return [{"pmid": str(30_000_000 + index), "title": f"T{index}", "year": "2020"} for index in range(count)]


def test_counterexample_the_old_400_batch_is_refused_by_the_url_limit(monkeypatch):
    monkeypatch.setattr(citations, "ICITE_BATCH_LIMIT", 400)
    session = _IciteSession()
    _, coverage = citations.fetch_citations(_articles(400), session=session, openalex_api_key="")
    assert max(session.line_lengths) > URL_LIMIT, "the fake must reproduce the 413 it stands for"
    assert coverage["sources_unavailable"][citations.SOURCE_ICITE] == "http_413"
    assert coverage["by_source"].get(citations.SOURCE_ICITE, 0) == 0


def test_positive_control_every_pmid_resolves_under_the_limit():
    session = _IciteSession()
    articles, coverage = citations.fetch_citations(_articles(1000), session=session, openalex_api_key="")
    assert coverage["by_source"] == {citations.SOURCE_ICITE: 1000}
    assert coverage["observed"] == 1000 and citations.SOURCE_ICITE not in coverage["sources_unavailable"]
    assert max(session.line_lengths) <= URL_LIMIT
    assert all(len(batch) <= 200 for batch in session.batches)
    assert coverage["fetched_at"][citations.SOURCE_ICITE].endswith("+00:00")


def test_batches_overlap_but_never_exceed_the_worker_bound():
    session = _IciteSession(hold=0.05)
    started = time.monotonic()
    citations.fetch_citations(_articles(2000), session=session, openalex_api_key="")
    elapsed = time.monotonic() - started
    assert 2 <= session.max_active <= citations.ICITE_WORKERS
    # 10 batches x 50 ms serially is 0.5 s; four at a time is about 0.15 s.
    assert elapsed < 0.4, elapsed


def test_a_transient_503_is_retried_inside_the_budget_and_413_is_not(monkeypatch):
    monkeypatch.setattr(citations, "_sleep", lambda seconds: None)
    session = _IciteSession(fail_first=1)
    _, coverage = citations.fetch_citations(_articles(150), session=session, openalex_api_key="")
    assert coverage["observed"] == 150
    assert len(session.batches) == 2  # the 503, then the retry

    monkeypatch.setattr(citations, "ICITE_BATCH_LIMIT", 400)
    session = _IciteSession()
    citations.fetch_citations(_articles(400), session=session, openalex_api_key="")
    assert len(session.batches) == 1, "a 413 is final, never retried"


@settings(max_examples=40, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(count=st.integers(1, 1300))
def test_property_every_pmid_is_asked_exactly_once_and_resolved(count):
    session = _IciteSession()
    articles, coverage = citations.fetch_citations(_articles(count), session=session, openalex_api_key="")
    asked = [pmid for batch in session.batches for pmid in batch]
    assert sorted(asked) == sorted(a["pmid"] for a in articles) and len(set(asked)) == count
    assert coverage["observed"] == count and max(session.line_lengths) <= URL_LIMIT
    # The merge is independent of completion order: each count is its own PMID's answer.
    assert all(a["citations"] == int(a["pmid"]) % 97 for a in articles)
