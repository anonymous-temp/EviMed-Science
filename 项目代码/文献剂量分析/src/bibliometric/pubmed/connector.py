# [IN] query string, date range, max_results, Config
# [OUT] list of PMIDs, list of raw XML records
# [POS] src/bibliometric/pubmed/connector.py - PubMed E-utilities API

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Callable, Iterable, Optional, TypeVar

import requests

from bibliometric.config import Config

logger = logging.getLogger(__name__)

BASE_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
_EFETCH_TIMEOUT = 120  # EFetch 单批次可能返回大量 XML，需要更长超时
_PAGE = 9999  # E-utilities return at most the first 9,999 ids of one esearch result
_FIRST_PUBMED_YEAR = 1781  # earliest publication year PubMed indexes (the census starts here)

_T = TypeVar("_T")
_R = TypeVar("_R")


class PhaseDeadlineExceeded(requests.RequestException):
    """The total budget of a PubMed phase ran out; finished work is kept."""


def _year_of(date: Optional[str]) -> Optional[int]:
    """The four-digit year a PubMed date bound starts with, or None."""
    head = (date or "").strip()[:4]
    return int(head) if head.isdigit() else None


def _date_params(date_from: Optional[str], date_to: Optional[str]) -> dict:
    """PubMed needs mindate and maxdate together; an open end is made explicit."""
    if not (date_from or date_to):
        return {}
    return {
        "mindate": date_from or str(_FIRST_PUBMED_YEAR),
        "maxdate": date_to or "3000",
        "datetype": "pdat",
    }


def allocate_by_year(census: dict[int, int], budget: int) -> dict[int, int]:
    """Split ``budget`` records over years in proportion to PubMed's own counts.

    Largest-remainder rounding, so the quotas sum to exactly ``min(budget,
    total)`` and no year gets more than it has (Hamilton's method; the sample
    is stratified by publication year, not random). A budget that covers the
    whole set returns the census itself.
    """
    total = sum(census.values())
    if budget >= total:
        return dict(census)
    shares = {y: budget * n / total for y, n in census.items()}
    quota = {y: int(shares[y]) for y in census}
    left = budget - sum(quota.values())
    for y in sorted(census, key=lambda y: (shares[y] - quota[y], census[y], y), reverse=True)[:left]:
        quota[y] += 1
    return quota


class PubMedConnector:
    """Wrapper for NCBI E-utilities ESearch + EFetch."""

    def __init__(self, config: Config):
        self.config = config
        self.session = requests.Session()
        self._last_request_time = 0.0
        self._throttle_lock = threading.Lock()  # 多线程并发时保护速率限制
        self.last_search: dict = {}  # filled by search(): true Count, sort, cap, sampling rule
        self.last_fetch: dict = {}  # filled by fetch_details(): batches lost after their retries
        self.last_totals: dict = {}  # filled by year_totals(): how many background years were read
        self._deadline: Optional[float] = None  # time.monotonic() at which the running phase must stop
        self._local = threading.local()  # one requests.Session per worker thread
        #: Optional ``callback(phase, counts)`` for progress; never raises into the fetch.
        self.progress: Optional[Callable[[str, dict], None]] = None

    def _workers(self) -> int:
        """Concurrent requests: the shared rate limit decides, the config caps."""
        return max(1, min(int(self.config.pubmed_max_workers), int(self.config.rate_limit)))

    def _thread_session(self) -> requests.Session:
        if threading.current_thread() is threading.main_thread():
            return self.session
        session = getattr(self._local, "session", None)
        if session is None:
            session = self._local.session = requests.Session()
        return session

    def _parallel(self, function: Callable[[_T], _R], items: Iterable[_T]) -> list[_R]:
        """``[function(x) for x in items]`` on a bounded pool, in input order."""
        items = list(items)
        if len(items) < 2 or self._workers() < 2:
            return [function(item) for item in items]
        with ThreadPoolExecutor(max_workers=min(self._workers(), len(items)), thread_name_prefix="pubmed") as pool:
            return list(pool.map(function, items))

    def _start_phase(self, budget_seconds: float) -> None:
        self._deadline = time.monotonic() + max(1.0, float(budget_seconds))

    def _check_deadline(self) -> None:
        if self._deadline is not None and time.monotonic() >= self._deadline:
            raise PhaseDeadlineExceeded("the PubMed phase budget was spent")

    def _report(self, phase: str, **counts) -> None:
        if self.progress is not None:
            try:
                self.progress(phase, counts)
            except Exception:  # noqa: BLE001 - progress is never worth a failed fetch
                logger.debug("progress callback failed", exc_info=True)

    def _throttle(self):
        """Enforce rate limit between requests (thread-safe)."""
        with self._throttle_lock:
            elapsed = time.time() - self._last_request_time
            min_interval = 1.0 / self.config.rate_limit
            if elapsed < min_interval:
                time.sleep(min_interval - elapsed)
            self._last_request_time = time.time()

    def _base_params(self) -> dict:
        """Common API parameters."""
        params = {"db": "pubmed", "retmode": "xml"}
        if self.config.ncbi_api_key:
            params["api_key"] = self.config.ncbi_api_key
        if self.config.ncbi_email:
            params["email"] = self.config.ncbi_email
        return params

    def _request_with_retry(self, url: str, params: dict) -> requests.Response:
        """Make HTTP GET request with retry logic."""
        for attempt in range(self.config.max_retries):
            self._check_deadline()
            self._throttle()
            try:
                resp = self._thread_session().get(url, params=params, timeout=30)
                resp.raise_for_status()
                return resp
            except requests.RequestException as e:
                logger.warning(
                    "Request failed (attempt %d/%d): %s",
                    attempt + 1,
                    self.config.max_retries,
                    e,
                )
                if attempt < self.config.max_retries - 1:
                    self._check_deadline()
                    time.sleep(self.config.retry_delay * (attempt + 1))
                else:
                    raise

    def search(
        self,
        query: str,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        max_results: int = 5000,
    ) -> list[str]:
        """Search PubMed and return the PMIDs to analyse.

        The whole result set is retrieved when it fits in ``max_results`` (the
        resource bound, ``Config.max_records``). When PubMed matched more, the
        bound cuts the set and the cut is made by a stated rule, never by
        whatever PubMed happened to list first: one esearch count per year (a
        census, kept on ``last_search["year_census"]``) fixes how many records
        each year gets (proportional to its count, largest remainder), and
        within a year PubMed's own order (``sort``) decides which records. The
        number PubMed matched, the number retrieved and the rule are kept on
        ``self.last_search`` so every output can state them.
        """
        sort = getattr(self.config, "esearch_sort", "") or "relevance"
        self._start_phase(self.config.pubmed_search_budget_seconds)
        params = {
            **self._base_params(),
            "term": query,
            "retmax": 0,
            "sort": sort,
        }
        params.update(_date_params(date_from, date_to))

        resp = self._request_with_retry(f"{BASE_URL}/esearch.fcgi", params)
        total_found = self._parse_search_response(resp.text)
        truncated = total_found > max_results
        self.last_search = {
            "query": query,
            "sort": sort,
            "date_from": date_from or "",
            "date_to": date_to or "",
            "total_found": total_found,
            "max_records": max_results,
            "truncated": truncated,
            "sampling_rule": "complete",
            "year_census": {},
            "census_total": 0,
            "allocation": {},
            # When PubMed answered: the counts are the index's at that moment.
            "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        if total_found == 0:
            self.last_search["retrieved"] = 0
            return []
        if not truncated:
            pmids = self._page_ids(params, total_found)
        else:
            pmids = self._stratified_pmids(
                params, query, date_from, date_to, total_found, max_results
            )
        logger.info(
            "PubMed matched %d records (sort=%s); retrieved %d (bound %d, rule %s)",
            total_found, sort, len(pmids), max_results, self.last_search["sampling_rule"],
        )
        self.last_search["retrieved"] = len(pmids)
        return pmids

    def _page_ids(self, base_params: dict, total: int) -> list[str]:
        """Page through one esearch result (at most ``_PAGE`` ids a request)."""
        from lxml import etree

        pmids: list[str] = []
        for start in range(0, total, _PAGE):
            params = {
                **base_params,
                "retstart": start,
                "retmax": min(_PAGE, total - start),
                "rettype": "uilist",
            }
            resp = self._request_with_retry(f"{BASE_URL}/esearch.fcgi", params)
            root = etree.fromstring(resp.content)
            page_ids = [el.text for el in root.findall(".//Id") if el.text]
            if not page_ids:
                break  # the source ran out before the stated count: keep what came
            pmids.extend(page_ids)
            logger.info("Fetched PMIDs: %d / %d", len(pmids), total)
        return pmids[:total]

    def _count(self, base_params: dict, window: tuple[str, str]) -> int:
        params = {**base_params, "retmax": 0, "mindate": window[0], "maxdate": window[1],
                  "datetype": "pdat"}
        resp = self._request_with_retry(f"{BASE_URL}/esearch.fcgi", params)
        return self._parse_search_response(resp.text)

    def year_totals(self, years: list[int]) -> dict[int, int]:
        """PubMed's own record count per publication year (one esearch count per year).

        The denominator for the growth model: it tells a topic growing from a
        database growing. Years that could not be read are absent, never zero;
        a failing request is retried within a small budget and then skipped.
        Public index metadata only (no query text is sent); ``fetched_at`` is
        kept on ``last_totals``.
        """
        self._start_phase(max(30.0, self.config.pubmed_search_budget_seconds / 4))
        base = {**self._base_params(), "term": "all[sb]", "sort": "relevance"}

        def one(year: int):
            try:
                return year, self._count(base, (f"{year}/01/01", f"{year}/12/31"))
            except (requests.RequestException, ValueError):
                return year, None

        counted = self._parallel(one, sorted(set(int(y) for y in years)))
        totals = {y: n for y, n in counted if n is not None}
        self.last_totals = {
            "requested_years": len(counted), "read_years": len(totals),
            "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        return totals

    def _year_census(self, base_params: dict, date_from, date_to, total_found: int) -> dict[int, int]:
        """Records PubMed matched per publication year (``pdat``), by bisection.

        An empty range is dropped at once, so the cost follows the number of
        non-empty years, not the span of the calendar.
        """
        lo = _year_of(date_from) or _FIRST_PUBMED_YEAR
        hi = _year_of(date_to) or datetime.now(timezone.utc).year + 1
        census: dict[int, int] = {}

        def window(a: int, b: int) -> tuple[str, str]:
            return (
                date_from if a == lo and date_from else f"{a}/01/01",
                date_to if b == hi and date_to else f"{b}/12/31",
            )

        # Level by level: the two halves of a window are independent, so each
        # level's counts are read concurrently. The census is the same one the
        # depth-first walk produced, whatever the order the answers arrive in.
        level: list[tuple[int, int, Optional[int]]] = [(lo, hi, total_found)]
        while level:
            unknown = [(a, b) for a, b, known in level if known is None]
            counted = dict(zip(unknown, self._parallel(lambda w: self._count(base_params, window(*w)), unknown)))
            following: list[tuple[int, int, Optional[int]]] = []
            for a, b, known in level:
                count = known if known is not None else counted[(a, b)]
                if count == 0:
                    continue
                if a == b:
                    census[a] = count
                    continue
                mid = (a + b) // 2
                following.extend([(a, mid, None), (mid + 1, b, None)])
            level = following
        return census

    def _stratified_pmids(
        self, base_params: dict, query: str, date_from, date_to,
        total_found: int, max_results: int,
    ) -> list[str]:
        try:
            census = self._year_census(base_params, date_from, date_to, total_found)
        except PhaseDeadlineExceeded:
            # A partial census would skew the allocation, so none is used; the
            # fallback below says so instead of presenting a stratified sample.
            census = {}
            self.last_search["census_incomplete"] = "search_budget_exhausted"
        census_total = sum(census.values())
        self.last_search["year_census"] = {str(y): n for y, n in sorted(census.items())}
        self.last_search["census_total"] = census_total
        if census_total == 0:
            # No year could be read: say so and take PubMed's own order.
            self.last_search["sampling_rule"] = f"first_{max_results}_in_{base_params['sort']}_order"
            self._start_phase(self.config.pubmed_search_budget_seconds / 2)  # the fallback reads get a fresh, smaller budget
            return self._page_ids(base_params, max_results)
        allocation = allocate_by_year(census, max_results)
        self.last_search["sampling_rule"] = f"year_stratified_proportional_{base_params['sort']}_within_year"
        self.last_search["allocation"] = {str(y): n for y, n in sorted(allocation.items())}

        def year_ids(item: tuple[int, int]):
            year, quota = item
            year_params = {
                **base_params,
                "mindate": date_from if year == _year_of(date_from) and date_from else f"{year}/01/01",
                "maxdate": date_to if year == _year_of(date_to) and date_to else f"{year}/12/31",
                "datetype": "pdat",
            }
            try:
                return year, self._page_ids(year_params, quota), None
            except requests.RequestException as error:
                return year, [], type(error).__name__

        results = self._parallel(year_ids, [(y, q) for y, q in sorted(allocation.items()) if q > 0])
        failed_years = {str(year): kind for year, ids, kind in results if kind}
        if results and len(failed_years) == len(results):
            raise requests.RequestException(f"PubMed year pages failed for all {len(results)} years")
        if failed_years:
            # Valid years stand; the missing ones are named, not silently thinner.
            self.last_search["failed_years"] = failed_years
        pmids = [p for _, ids, _ in results for p in ids]
        seen: set[str] = set()
        return [p for p in pmids if not (p in seen or seen.add(p))]

    def _parse_search_response(self, xml_text: str) -> int:
        """Extract Count from ESearch XML."""
        from lxml import etree

        root = etree.fromstring(xml_text.encode())
        return int(root.findtext("Count", "0"))

    def _fetch_batch(self, idx: int, chunk: list[str], total: int) -> tuple[int, str]:
        """Fetch a single batch of PMIDs via EFetch POST. Uses an independent
        session per call to avoid thread-safety issues with the shared session."""
        params = {**self._base_params(), "rettype": "xml"}
        data = {"id": ",".join(chunk)}
        batch_size = self.config.batch_size

        session = requests.Session()
        for attempt in range(self.config.max_retries):
            self._check_deadline()
            self._throttle()
            try:
                resp = session.post(
                    f"{BASE_URL}/efetch.fcgi",
                    params=params,
                    data=data,
                    timeout=_EFETCH_TIMEOUT,
                )
                resp.raise_for_status()
                fetched = min((idx + 1) * batch_size, total)
                logger.info("Fetched details: %d / %d", fetched, total)
                return idx, resp.text
            except requests.RequestException as e:
                logger.warning(
                    "Request failed (attempt %d/%d): %s",
                    attempt + 1,
                    self.config.max_retries,
                    e,
                )
                if attempt < self.config.max_retries - 1:
                    self._check_deadline()
                    time.sleep(self.config.retry_delay * (attempt + 1))
                else:
                    raise

    def fetch_details(self, pmids: list[str]) -> list[str]:
        """Fetch detailed records for given PMIDs concurrently.

        Splits PMIDs into batches and fetches them in parallel (bounded by the
        rate limit and ``pubmed_max_workers``) to reduce total wall-clock time. Results are returned in original order.
        Uses POST to avoid 414 Request-URI Too Long when batch_size is large.
        """
        if not pmids:
            return []

        batch_size = self.config.batch_size
        batches = [pmids[i:i + batch_size] for i in range(0, len(pmids), batch_size)]
        total = len(pmids)
        results: list[Optional[str]] = [None] * len(batches)
        failures: dict[int, str] = {}

        # Concurrent batches follow the shared rate limit (3 requests/s, 10 with a
        # key; the throttle still spaces every request) up to pubmed_max_workers.
        max_workers = min(self._workers(), len(batches))
        self._start_phase(self.config.pubmed_fetch_budget_seconds)
        logger.info(
            "Fetching %d records in %d batches (%d workers)",
            total, len(batches), max_workers,
        )

        with ThreadPoolExecutor(
            max_workers=max_workers, thread_name_prefix="efetch"
        ) as pool:
            futures = {
                pool.submit(self._fetch_batch, i, chunk, total): i
                for i, chunk in enumerate(batches)
            }
            for future in as_completed(futures):
                idx = futures[future]
                try:
                    _, text = future.result()
                except requests.RequestException as error:
                    # _fetch_batch has spent its bounded retries: the batch is
                    # lost, the other batches stand and the loss is recorded.
                    failures[idx] = type(error).__name__
                    continue
                results[idx] = text
                self._report("fetch", fetched=min(total, sum(len(batches[i]) for i, r in enumerate(results) if r is not None)), total=total)

        lost = sum(len(batches[i]) for i in failures)
        self.last_fetch = {
            "requested": total, "batches": len(batches),
            "failed_batches": len(failures), "failed_records": lost,
            "failure_kinds": sorted(set(failures.values())),
            "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        if failures:
            logger.warning("EFetch lost %d of %d batches (%d records)", len(failures), len(batches), lost)
        if len(failures) == len(batches):
            raise RuntimeError(
                f"PubMed EFetch failed for all {len(batches)} batches ({', '.join(self.last_fetch['failure_kinds'])})"
            )
        return [r for r in results if r is not None]
