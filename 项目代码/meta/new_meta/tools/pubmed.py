"""PubMed E-utilities API for literature search."""
from __future__ import annotations

import time
import logging
import os
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field

import requests

from new_meta.config import PUBMED_EMAIL, PUBMED_API_KEY

logger = logging.getLogger("metaagent.pubmed")

BASE_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
PUBMED_SEARCH_TIMEOUT = float(os.getenv("PUBMED_SEARCH_TIMEOUT", "10"))
PUBMED_FETCH_TIMEOUT = float(os.getenv("PUBMED_FETCH_TIMEOUT", "90"))
PUBMED_ESEARCH_PAGE_SIZE = min(9999, max(1, int(os.getenv("PUBMED_ESEARCH_PAGE_SIZE", "9999"))))
_WARNED_MISSING_EMAIL = False


def _contact_params() -> dict[str, str]:
    """Return optional NCBI contact parameters without inventing fake contact details."""
    global _WARNED_MISSING_EMAIL
    params: dict[str, str] = {}
    email = str(PUBMED_EMAIL or "").strip()
    if email:
        params["email"] = email
    elif not _WARNED_MISSING_EMAIL:
        logger.warning(
            "PUBMED_EMAIL is not configured; set a real NCBI contact email to improve E-utilities compliance."
        )
        _WARNED_MISSING_EMAIL = True
    api_key = str(PUBMED_API_KEY or "").strip()
    if api_key:
        params["api_key"] = api_key
    return params


def _parse_year(text: str | None) -> int:
    if not text:
        return 0
    text = str(text).strip()
    return int(text[:4]) if text[:4].isdigit() else 0


def _search_params(
    *,
    query: str,
    retmax: int,
    min_date: str | None = None,
    max_date: str | None = None,
) -> dict:
    params = {
        "db": "pubmed",
        "term": query,
        "retmax": retmax,
        "retmode": "xml",
        "sort": "relevance",
    }
    params.update(_contact_params())
    if min_date:
        params["mindate"] = min_date
        params["datetype"] = "pdat"
    if max_date:
        params["maxdate"] = max_date
        params["datetype"] = "pdat"
    return params


def _ids_from_esearch_xml(text: str) -> list[str]:
    root = ET.fromstring(text)
    return [id_elem.text for id_elem in root.findall(".//Id") if id_elem.text]


def _count_from_esearch_xml(text: str) -> int | None:
    """The query's hit count (esearch <Count>), or None when PubMed did not report one."""
    root = ET.fromstring(text)
    # The top-level Count; a TranslationStack also carries per-term Count nodes.
    raw = root.findtext("Count")
    if raw is None:
        raw = root.findtext(".//Count")
    try:
        return int(str(raw).strip()) if raw is not None and str(raw).strip() else None
    except ValueError:
        return None


@dataclass
class PubMedSearchResult:
    """One PubMed query: what was retrieved, and what it matched but was not.

    ``pmids`` are the retrieved IDs in PubMed relevance order. ``count`` is the
    number of records the query matches (esearch <Count>; None when PubMed
    did not report it). ``unretrieved_pmids`` are the matching IDs past the
    retrieval limit that esearch listed; esearch lists at most
    PUBMED_ESEARCH_PAGE_SIZE IDs per query without paging, so
    ``unretrieved_listed`` says whether every unretrieved ID is in the list.
    """

    pmids: list[str] = field(default_factory=list)
    count: int | None = None
    unretrieved_pmids: list[str] = field(default_factory=list)
    unretrieved_listed: bool = True

    @property
    def unretrieved_count(self) -> int:
        if self.count is None:
            return len(self.unretrieved_pmids)
        return max(0, self.count - len(self.pmids))


def _search_with_history(
    query: str,
    *,
    max_results: int,
    min_date: str | None = None,
    max_date: str | None = None,
) -> list[str]:
    """Retrieve large PubMed result sets via WebEnv/query_key paging."""
    return _search_with_history_counted(
        query,
        max_results=max_results,
        min_date=min_date,
        max_date=max_date,
    )[0]


def _search_with_history_counted(
    query: str,
    *,
    max_results: int,
    min_date: str | None = None,
    max_date: str | None = None,
) -> tuple[list[str], int | None]:
    """History paging that also returns the query's hit count."""
    history_params = _search_params(
        query=query,
        retmax=0,
        min_date=min_date,
        max_date=max_date,
    )
    history_params["usehistory"] = "y"
    resp = requests.post(f"{BASE_URL}/esearch.fcgi", data=history_params, timeout=PUBMED_SEARCH_TIMEOUT)
    resp.raise_for_status()
    root = ET.fromstring(resp.text)
    webenv = root.findtext(".//WebEnv", "")
    query_key = root.findtext(".//QueryKey", "")
    reported_count = _count_from_esearch_xml(resp.text)
    count = reported_count or 0
    if not webenv or not query_key:
        logger.warning("PubMed history paging unavailable; falling back to first %s records.", PUBMED_ESEARCH_PAGE_SIZE)
        fallback_resp = requests.post(
            f"{BASE_URL}/esearch.fcgi",
            data=_search_params(
                query=query,
                retmax=min(max_results, PUBMED_ESEARCH_PAGE_SIZE),
                min_date=min_date,
                max_date=max_date,
            ),
            timeout=PUBMED_SEARCH_TIMEOUT,
        )
        fallback_resp.raise_for_status()
        return _ids_from_esearch_xml(fallback_resp.text), reported_count

    target = min(max_results, count) if count > 0 else max_results
    pmids: list[str] = []
    retstart = 0
    while retstart < target:
        retmax = min(PUBMED_ESEARCH_PAGE_SIZE, target - retstart)
        page_params = {
            "db": "pubmed",
            "query_key": query_key,
            "WebEnv": webenv,
            "retstart": retstart,
            "retmax": retmax,
            "retmode": "xml",
            "sort": "relevance",
        }
        page_params.update(_contact_params())
        page_resp = requests.post(f"{BASE_URL}/esearch.fcgi", data=page_params, timeout=PUBMED_SEARCH_TIMEOUT)
        page_resp.raise_for_status()
        page_pmids = _ids_from_esearch_xml(page_resp.text)
        if not page_pmids:
            logger.warning("PubMed history page returned no IDs at retstart=%s; stopping early.", retstart)
            break
        pmids.extend(page_pmids)
        retstart += len(page_pmids)
        if len(page_pmids) < retmax:
            break
    return pmids[:max_results], reported_count


def search(query: str, max_results: int = 200, min_date: str = None, max_date: str = None) -> list[str]:
    """Search PubMed and return a list of PMIDs.

    Args:
        query: PubMed search string (can include MeSH terms, Boolean operators)
        max_results: Maximum number of results to retrieve
        min_date/max_date: Date range filter (YYYY/MM/DD format)

    Returns:
        List of PMID strings
    """
    max_results = max(0, int(max_results or 0))
    if max_results <= 0:
        return []
    if max_results > PUBMED_ESEARCH_PAGE_SIZE:
        pmids = _search_with_history(
            query,
            max_results=max_results,
            min_date=min_date,
            max_date=max_date,
        )
        logger.info(f"PubMed search returned {len(pmids)} results for: {query[:80]}...")
        return pmids

    params = _search_params(query=query, retmax=max_results, min_date=min_date, max_date=max_date)

    resp = requests.post(f"{BASE_URL}/esearch.fcgi", data=params, timeout=PUBMED_SEARCH_TIMEOUT)
    resp.raise_for_status()

    pmids = _ids_from_esearch_xml(resp.text)
    logger.info(f"PubMed search returned {len(pmids)} results for: {query[:80]}...")
    return pmids


def search_with_count(
    query: str,
    max_results: int = 200,
    min_date: str = None,
    max_date: str = None,
    list_unretrieved: bool = True,
) -> PubMedSearchResult:
    """Search PubMed and report the hit count and the IDs left unretrieved.

    ``search()`` returns only the first ``max_results`` IDs, so a query that
    matched 1,082 records and retrieved 200 left no trace of the other 882
    (ma-001, 2026-09-28). One esearch call returns the <Count> and up to
    PUBMED_ESEARCH_PAGE_SIZE IDs without fetching any record, so the IDs past
    the retrieval limit are listed at the cost of that one call; beyond the
    page size only their number is known.
    """
    max_results = max(0, int(max_results or 0))
    if max_results > PUBMED_ESEARCH_PAGE_SIZE:
        pmids, count = _search_with_history_counted(
            query,
            max_results=max_results,
            min_date=min_date,
            max_date=max_date,
        )
        return PubMedSearchResult(
            pmids=pmids,
            count=count,
            unretrieved_pmids=[],
            unretrieved_listed=count is not None and count <= len(pmids),
        )

    retmax = PUBMED_ESEARCH_PAGE_SIZE if list_unretrieved else max(max_results, 1)
    params = _search_params(query=query, retmax=retmax, min_date=min_date, max_date=max_date)
    resp = requests.post(f"{BASE_URL}/esearch.fcgi", data=params, timeout=PUBMED_SEARCH_TIMEOUT)
    resp.raise_for_status()
    ids = _ids_from_esearch_xml(resp.text)
    count = _count_from_esearch_xml(resp.text)
    pmids = ids[:max_results]
    unretrieved = ids[max_results:] if list_unretrieved else []
    expected_unretrieved = max(0, count - len(pmids)) if count is not None else len(unretrieved)
    logger.info(
        f"PubMed search matched {count if count is not None else 'an unreported number of'} records, "
        f"retrieved {len(pmids)} for: {query[:80]}..."
    )
    return PubMedSearchResult(
        pmids=pmids,
        count=count,
        unretrieved_pmids=unretrieved,
        unretrieved_listed=len(unretrieved) >= expected_unretrieved,
    )


#: EFetch batch size (NCBI accepts several hundred ids per POST); fewer, larger requests cost less wall time.
PUBMED_FETCH_BATCH_SIZE = max(1, int(os.getenv("PUBMED_FETCH_BATCH_SIZE", "200")))
#: EFetch requests in flight at once; all of them share one rate limit below.
PUBMED_FETCH_WORKERS = max(1, int(os.getenv("PUBMED_FETCH_WORKERS", "3")))
#: One fetch_details call's total budget: no request starts after it, and none runs past it.
PUBMED_FETCH_DEADLINE_SECONDS = max(1.0, float(os.getenv("PUBMED_FETCH_DEADLINE_SECONDS", "240")))


class _RateLimit:
    """Request starts spaced at least 1/rate apart across threads (NCBI: 3/s without a key, 10/s with one)."""

    def __init__(self, per_second: float):
        import threading
        self._interval = 1.0 / per_second
        self._next = 0.0
        self._lock = threading.Lock()

    def wait(self, deadline: float) -> bool:
        with self._lock:
            now = time.monotonic()
            start = max(now, self._next)
            if start >= deadline:
                return False
            self._next = start + self._interval
        if start > now:
            time.sleep(start - now)
        return True


def fetch_details(pmids: list[str], batch_size: int | None = None, *, workers: int | None = None,
                  deadline_seconds: float | None = None) -> list[dict]:
    """Fetch detailed metadata for a list of PMIDs, in the order of the batches asked for.

    Batches of ``PUBMED_FETCH_BATCH_SIZE`` (200) ids are POSTed by up to ``PUBMED_FETCH_WORKERS`` (3) threads that
    share NCBI's rate limit (3 requests/s, 10 with an API key); there is no fixed sleep after each batch. One total
    deadline (``PUBMED_FETCH_DEADLINE_SECONDS``, 240 s) bounds the call: a request never starts or runs past it, and a
    batch that did not finish is logged and left out, never retried beyond it. 2000 PMIDs used to take about 104 s
    (40 serial batches of 50, each followed by a 1.1 s sleep without a key).

    Returns list of dicts with: pmid, title, abstract, authors, year, journal, doi
    """
    if not pmids:
        return []
    from concurrent.futures import ThreadPoolExecutor

    size = max(1, int(batch_size or PUBMED_FETCH_BATCH_SIZE))
    batches = [pmids[i:i + size] for i in range(0, len(pmids), size)]
    deadline = time.monotonic() + float(deadline_seconds or PUBMED_FETCH_DEADLINE_SECONDS)
    limiter = _RateLimit(10.0 if PUBMED_API_KEY else 3.0)

    def fetch(item: tuple[int, list[str]]) -> list[dict]:
        index, batch = item
        params = {"db": "pubmed", "id": ",".join(batch), "retmode": "xml", "rettype": "abstract"}
        params.update(_contact_params())
        resp = None
        for attempt in range(3):
            if not limiter.wait(deadline):
                logger.error(f"PubMed fetch batch {index + 1} not started before the deadline, skipping {len(batch)} PMIDs")
                return []
            try:
                resp = requests.post(f"{BASE_URL}/efetch.fcgi", data=params,
                                     timeout=max(0.5, min(PUBMED_FETCH_TIMEOUT, deadline - time.monotonic())))
                resp.raise_for_status()
                break
            except (requests.exceptions.ChunkedEncodingError,
                    requests.exceptions.ConnectionError,
                    requests.exceptions.Timeout) as e:
                resp = None
                logger.warning(f"PubMed fetch batch {index + 1} attempt {attempt + 1} failed: {e}")
                if attempt < 2:
                    time.sleep(max(0.0, min(2 ** attempt, deadline - time.monotonic())))
        if resp is None:
            logger.error(f"PubMed fetch batch {index + 1} failed after 3 attempts, skipping {len(batch)} PMIDs")
            return []
        papers = []
        try:
            root = ET.fromstring(resp.text)
            for article in root.findall(".//PubmedArticle"):
                paper = _parse_article(article)
                if paper:
                    papers.append(paper)
        except ET.ParseError as e:
            logger.warning(f"XML parse error for batch {index + 1}: {e}")
        return papers

    count = min(max(1, int(workers or PUBMED_FETCH_WORKERS)), len(batches))
    if count <= 1:
        results = [fetch(item) for item in enumerate(batches)]
    else:
        with ThreadPoolExecutor(max_workers=count, thread_name_prefix="pubmed-efetch") as pool:
            results = list(pool.map(fetch, enumerate(batches)))
    all_papers = [paper for batch in results for paper in batch]
    logger.info(f"Fetched details for {len(all_papers)} papers")
    return all_papers


def _parse_article(article_elem) -> dict | None:
    """Parse a PubmedArticle XML element into a dict."""
    try:
        medline = article_elem.find(".//MedlineCitation")
        art = medline.find(".//Article")

        pmid = medline.findtext("PMID", "")
        title = art.findtext(".//ArticleTitle", "")

        # Abstract
        abstract_parts = []
        for ab in art.findall(".//Abstract/AbstractText"):
            label = ab.get("Label", "")
            text = ab.text or ""
            if label:
                abstract_parts.append(f"{label}: {text}")
            else:
                abstract_parts.append(text)
        abstract = " ".join(abstract_parts)

        # Authors
        authors = []
        for author in art.findall(".//AuthorList/Author"):
            last = author.findtext("LastName", "")
            fore = author.findtext("ForeName", "")
            if last:
                authors.append(f"{last} {fore}".strip())

        # Journal
        journal = art.findtext(".//Journal/Title", "")
        volume = art.findtext(".//Journal/JournalIssue/Volume", "")
        issue = art.findtext(".//Journal/JournalIssue/Issue", "")
        pages = art.findtext(".//Pagination/MedlinePgn", "")

        # Year
        year_text = art.findtext(".//Journal/JournalIssue/PubDate/Year", "")
        if not year_text:
            year_text = art.findtext(".//Journal/JournalIssue/PubDate/MedlineDate", "")[:4] if art.findtext(".//Journal/JournalIssue/PubDate/MedlineDate") else "0"
        year = _parse_year(year_text)

        epub_year = 0
        for article_date in art.findall(".//ArticleDate"):
            date_type = (article_date.get("DateType") or "").lower()
            if date_type in {"", "electronic", "epublish"}:
                epub_year = _parse_year(article_date.findtext("Year", ""))
                if epub_year:
                    break
        if not epub_year:
            for pub_date in article_elem.findall(".//PubmedData/History/PubMedPubDate"):
                pub_status = (pub_date.get("PubStatus") or "").lower()
                if pub_status in {"aheadofprint", "epublish"}:
                    epub_year = _parse_year(pub_date.findtext("Year", ""))
                    if epub_year:
                        break

        # DOI
        doi = ""
        for eid in article_elem.findall(".//PubmedData/ArticleIdList/ArticleId"):
            if eid.get("IdType") == "doi":
                doi = eid.text or ""
                break

        # Publication type
        pub_types = [pt.text for pt in art.findall(".//PublicationTypeList/PublicationType") if pt.text]

        paper = {
            "pmid": pmid,
            "title": title,
            "abstract": abstract,
            "authors": authors,
            "year": year,
            "journal": journal,
            "volume": volume,
            "issue": issue,
            "pages": pages,
            "doi": doi,
            "pub_types": pub_types,
        }
        if epub_year:
            paper["epub_year"] = epub_year
        return paper
    except Exception as e:
        logger.warning(f"Failed to parse article: {e}")
        return None
