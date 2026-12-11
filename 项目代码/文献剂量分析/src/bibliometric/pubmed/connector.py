# [IN] query string, date range, max_results, Config
# [OUT] list of PMIDs, list of raw XML records
# [POS] src/bibliometric/pubmed/connector.py - PubMed E-utilities API

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Optional

import requests

from bibliometric.config import Config

logger = logging.getLogger(__name__)

BASE_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
_EFETCH_TIMEOUT = 120  # EFetch 单批次可能返回大量 XML，需要更长超时
_PAGE = 9999  # E-utilities return at most the first 9,999 ids of one esearch result
_FIRST_PUBMED_YEAR = 1781  # earliest publication year PubMed indexes (the census starts here)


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
            self._throttle()
            try:
                resp = self.session.get(url, params=params, timeout=30)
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

        def walk(a: int, b: int, known: Optional[int]) -> None:
            count = self._count(base_params, window(a, b)) if known is None else known
            if count == 0:
                return
            if a == b:
                census[a] = count
                return
            mid = (a + b) // 2
            walk(a, mid, None)
            walk(mid + 1, b, None)

        walk(lo, hi, total_found)
        return census

    def _stratified_pmids(
        self, base_params: dict, query: str, date_from, date_to,
        total_found: int, max_results: int,
    ) -> list[str]:
        census = self._year_census(base_params, date_from, date_to, total_found)
        census_total = sum(census.values())
        self.last_search["year_census"] = {str(y): n for y, n in sorted(census.items())}
        self.last_search["census_total"] = census_total
        if census_total == 0:
            # No year could be read: say so and take PubMed's own order.
            self.last_search["sampling_rule"] = f"first_{max_results}_in_{base_params['sort']}_order"
            return self._page_ids(base_params, max_results)
        allocation = allocate_by_year(census, max_results)
        self.last_search["sampling_rule"] = f"year_stratified_proportional_{base_params['sort']}_within_year"
        self.last_search["allocation"] = {str(y): n for y, n in sorted(allocation.items())}
        pmids: list[str] = []
        for year, quota in sorted(allocation.items()):
            if quota <= 0:
                continue
            year_params = {
                **base_params,
                "mindate": date_from if year == _year_of(date_from) and date_from else f"{year}/01/01",
                "maxdate": date_to if year == _year_of(date_to) and date_to else f"{year}/12/31",
                "datetype": "pdat",
            }
            pmids.extend(self._page_ids(year_params, quota))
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
                    time.sleep(self.config.retry_delay * (attempt + 1))
                else:
                    raise

    def fetch_details(self, pmids: list[str]) -> list[str]:
        """Fetch detailed records for given PMIDs concurrently.

        Splits PMIDs into batches and fetches them in parallel (up to 3 workers)
        to reduce total wall-clock time. Results are returned in original order.
        Uses POST to avoid 414 Request-URI Too Long when batch_size is large.
        """
        if not pmids:
            return []

        batch_size = self.config.batch_size
        batches = [pmids[i:i + batch_size] for i in range(0, len(pmids), batch_size)]
        total = len(pmids)
        results: list[Optional[str]] = [None] * len(batches)
        failures: dict[int, str] = {}

        # 最多 3 个并发批次：NCBI 单次 EFetch 耗时约 2 分钟，
        # 3 路并发可将 2000 篇的拉取时间从 ~8 分钟压缩到 ~3 分钟
        max_workers = min(3, len(batches))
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

        lost = sum(len(batches[i]) for i in failures)
        self.last_fetch = {
            "requested": total, "batches": len(batches),
            "failed_batches": len(failures), "failed_records": lost,
            "failure_kinds": sorted(set(failures.values())),
        }
        if failures:
            logger.warning("EFetch lost %d of %d batches (%d records)", len(failures), len(batches), lost)
        if len(failures) == len(batches):
            raise RuntimeError(
                f"PubMed EFetch failed for all {len(batches)} batches ({', '.join(self.last_fetch['failure_kinds'])})"
            )
        return [r for r in results if r is not None]
