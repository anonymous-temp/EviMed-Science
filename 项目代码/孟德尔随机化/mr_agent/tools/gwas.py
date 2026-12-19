# [IN] None (external API + local CSV)
# [OUT] GWASEntry list
# [POS] mr_agent/tools/gwas.py - OpenGWAS data retrieval
"""OpenGWAS API and data retrieval."""

from __future__ import annotations

from mr_agent.source_context import outcome_effect_type, repository_scale

import json
import logging
import os
import re
import threading
import time
from pathlib import Path

import pandas as pd
import requests

from mr_agent.models import GWASEntry
from mr_agent.utils import safe_int

logger = logging.getLogger(__name__)

OPENGWAS_API = "https://api.opengwas.io/api"
OPENGWAS_TIMEOUT = 10
_OPENGWAS_RETRIES = 3
_OPENGWAS_RETRY_DELAY = 3


class OpenGwasAuthError(RuntimeError):
    """OpenGWAS refused the credential rather than the query.

    Since 1 May 2024 OpenGWAS requires a JWT, and they expire. A refused token
    used to travel the same path as an empty result set: retried three times,
    logged as a warning, and finally reported to the user as "no GWAS data
    matched your exposure or outcome" — which points at the research question
    when the problem is the credential. Retrying an expired token cannot help,
    so this is raised immediately and carries its own instruction.
    """

    def __init__(self, status: int):
        super().__init__(
            "OpenGWAS rejected the request (HTTP %d): the OPENGWAS_JWT token is missing, "
            "expired, or not accepted. Issue a new one at https://api.opengwas.io/ and set "
            "OPENGWAS_JWT before retrying. No GWAS data can be read until then." % status
        )
        self.status = status


def _raise_if_unauthorized(resp) -> None:
    if resp.status_code in (401, 403):
        raise OpenGwasAuthError(resp.status_code)

# 全量 GWAS 数据库内存缓存（首次拉取后所有搜索直接过滤）
_gwas_db_cache: dict | None = None
_gwas_db_lock = threading.Lock()

# Valid GWAS ID pattern: alphanumeric + hyphens + dots
GWAS_ID_PATTERN = re.compile(r'^[a-zA-Z0-9\-\.\_]+$')
_SEARCH_STOP_WORDS = {
    "and", "the", "for", "with", "from", "level", "levels", "trait",
    "disease", "disorder", "adult", "adults", "blood", "serum", "plasma",
}


def _auth_headers() -> dict:
    """Build Authorization header from OPENGWAS_JWT (ContextVar with os.environ fallback)."""
    # 优先从 start 模块的 ContextVar 读取（并发安全，避免多用户 token 互相覆盖）
    # 回退到 os.environ（兼容旧调用路径）
    token = ""
    try:
        import importlib
        _start = importlib.import_module("start")
        token = _start._OPENGWAS_JWT.get("").strip()
    except Exception:
        pass
    if not token:
        token = os.getenv("OPENGWAS_JWT", "").strip()
    if token:
        return {"Authorization": f"Bearer {token}"}
    return {}


# A cross-job copy of the public `/gwasinfo` listing, kept by the adapter (the trusted side) in a directory it mounts
# read-only into the job. The runner only reads it: never writes, never follows a link, never reads past the size bound,
# and ignores a copy older than the freshness bound or fetched from another API base. Off when the variable is unset.
GWASINFO_CACHE_ENV = "EVIMED_MR_GWASINFO_CACHE_DIR"
GWASINFO_CACHE_FILE = "gwasinfo.json"
GWASINFO_CACHE_MAX_AGE_SECONDS = 24 * 3600
GWASINFO_CACHE_MAX_BYTES = 128 * 1024 * 1024
# Where the listing in memory came from, for the run's provenance: {"source": "cache"|"api", "fetched_at": ...}.
gwas_db_provenance: dict | None = None


def _read_gwasinfo_cache(now: float | None = None) -> tuple[dict, str] | None:
    """The adapter's cached listing and its fetch time, or None when absent, stale, oversized or malformed."""
    directory = os.getenv(GWASINFO_CACHE_ENV, "").strip()
    if not directory:
        return None
    path = os.path.join(directory, GWASINFO_CACHE_FILE)
    try:
        if os.path.islink(path) or not os.path.isfile(path) or os.path.getsize(path) > GWASINFO_CACHE_MAX_BYTES:
            return None
        with open(path, "rb") as handle:
            blob = handle.read(GWASINFO_CACHE_MAX_BYTES + 1)
        payload = json.loads(blob)
    except (OSError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("api") != OPENGWAS_API:
        return None
    data, fetched_at = payload.get("data"), payload.get("fetched_at")
    if not isinstance(data, dict) or not data or not isinstance(fetched_at, (int, float)):
        return None
    age = (time.time() if now is None else now) - float(fetched_at)
    if not 0 <= age <= GWASINFO_CACHE_MAX_AGE_SECONDS:
        return None
    return data, time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(fetched_at)))


def write_gwasinfo_cache(directory: str, data: dict, fetched_at: float | None = None) -> str:
    """Write the listing for later jobs, atomically. For the adapter's refresh, never called by a job."""
    if not isinstance(data, dict) or not data:
        raise ValueError("refusing to cache an empty listing")
    os.makedirs(directory, exist_ok=True)
    target = os.path.join(directory, GWASINFO_CACHE_FILE)
    temporary = target + ".tmp-%d" % os.getpid()
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump({"api": OPENGWAS_API, "fetched_at": time.time() if fetched_at is None else fetched_at, "data": data}, handle)
    os.replace(temporary, target)
    return target


def _get_gwas_db() -> dict | None:
    """Fetch and cache the full OpenGWAS database (50k+ entries).

    Thread-safe double-checked locking with retry. A fresh copy in the adapter's read-only cache directory
    (`EVIMED_MR_GWASINFO_CACHE_DIR`, at most 24 hours old) is used first; it saves the 15-30 s download per job.
    """
    global _gwas_db_cache, gwas_db_provenance
    if _gwas_db_cache is not None:
        return _gwas_db_cache
    with _gwas_db_lock:
        if _gwas_db_cache is not None:
            return _gwas_db_cache
        cached = _read_gwasinfo_cache()
        if cached is not None:
            _gwas_db_cache, fetched = cached
            gwas_db_provenance = {"source": "cache", "fetched_at": fetched}
            logger.info(f"OpenGWAS 数据库读取自缓存（{fetched}），共 {len(_gwas_db_cache)} 条记录")
            return _gwas_db_cache
        logger.info("首次拉取 OpenGWAS 全量数据库，约需 15-30 秒...")
        headers = _auth_headers()
        for attempt in range(1, _OPENGWAS_RETRIES + 1):
            try:
                resp = requests.post(
                    f"{OPENGWAS_API}/gwasinfo",
                    json={},
                    headers=headers,
                    timeout=30,
                )
                _raise_if_unauthorized(resp)
                resp.raise_for_status()
                data = resp.json()
                if isinstance(data, dict) and data:
                    _gwas_db_cache = data
                    gwas_db_provenance = {"source": "api", "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
                    logger.info(f"OpenGWAS 数据库已缓存，共 {len(data)} 条记录")
                    return _gwas_db_cache
            except OpenGwasAuthError:
                raise
            except Exception as e:
                logger.warning(
                    f"OpenGWAS 全量拉取失败 ({attempt}/{_OPENGWAS_RETRIES}): {e}"
                )
                if attempt < _OPENGWAS_RETRIES:
                    time.sleep(_OPENGWAS_RETRY_DELAY)
        logger.error("OpenGWAS 全量拉取最终失败，将降级到直接搜索或本地CSV")
    return None

def validate_gwas_id(gwas_id: str) -> bool:
    """Validate GWAS ID format to prevent injection."""
    return bool(GWAS_ID_PATTERN.match(gwas_id))


def sanitize_gwas_id(gwas_id: str) -> str:
    """Sanitize GWAS ID, raising ValueError if invalid."""
    gwas_id = gwas_id.strip()
    if not validate_gwas_id(gwas_id):
        raise ValueError(f"Invalid GWAS ID format: {gwas_id}")
    return gwas_id


class OpenGwasMetadataError(RuntimeError):
    """The requested repository record could not be verified."""


def fetch_gwas_metadata(gwas_id: str) -> dict:
    """Fetch one explicit dataset through the existing fixed OpenGWAS client."""
    identifier = sanitize_gwas_id(gwas_id)
    headers = _auth_headers()
    if not headers:
        raise OpenGwasAuthError(401)
    try:
        with requests.post(
            f"{OPENGWAS_API}/gwasinfo",
            json={"id": [identifier]},
            headers=headers,
            timeout=OPENGWAS_TIMEOUT,
            allow_redirects=False,
            stream=True,
        ) as response:
            _raise_if_unauthorized(response)
            if response.status_code != 200:
                raise OpenGwasMetadataError("Requested OpenGWAS metadata is unavailable.")
            content = bytearray()
            for chunk in response.iter_content(chunk_size=8192):
                content.extend(chunk)
                if len(content) > 1024 * 1024:
                    raise OpenGwasMetadataError(
                        "Requested OpenGWAS metadata exceeds its size limit."
                    )
            payload = json.loads(content)
    except (OpenGwasAuthError, OpenGwasMetadataError):
        raise
    except (requests.RequestException, ValueError, UnicodeError):
        raise OpenGwasMetadataError("Requested OpenGWAS metadata is unavailable.") from None
    if isinstance(payload, dict):
        row = payload.get(identifier)
    elif isinstance(payload, list) and len(payload) == 1 and isinstance(payload[0], dict):
        row = payload[0] if payload[0].get("id") == identifier else None
    else:
        row = None
    if not isinstance(row, dict) or row.get("id", identifier) != identifier:
        raise OpenGwasMetadataError("Requested OpenGWAS metadata has no matching dataset.")
    if any(
        not isinstance(row.get(key), str) or not row[key].strip() for key in ("trait", "population")
    ):
        raise OpenGwasMetadataError("Requested OpenGWAS metadata is incomplete.")
    for key in ("sample_size", "year"):
        value = row.get(key)
        if isinstance(value, bool) or not (
            isinstance(value, int)
            or isinstance(value, str) and re.fullmatch(r"[0-9]+", value)
            or isinstance(value, float) and value.is_integer()
        ):
            raise OpenGwasMetadataError("Requested OpenGWAS metadata is incomplete.")
    entry = _dict_to_gwas_entry({**row, "id": identifier})
    if (
        entry is None
        or not entry.trait.strip()
        or not entry.population
        or not entry.population.strip()
        or not entry.sample_size
        or entry.sample_size <= 0
        or not entry.year
        or not 1900 <= entry.year <= 2100
    ):
        raise OpenGwasMetadataError("Requested OpenGWAS metadata is incomplete.")
    return {**entry.model_dump(mode="json"), "metadata_source": "opengwas_api"}


def search_gwas_api(keyword: str, max_results: int = 50) -> list[GWASEntry]:
    """Search OpenGWAS via REST API.

    Uses cached full database for instant lookups after first call.
    Falls back to direct API query if cache fetch fails.
    """
    db = _get_gwas_db()
    if db is not None:
        results = _parse_dict_response(db, keyword, max_results)
        logger.debug(f"GWAS缓存搜索 '{keyword}' → {len(results)} 条 (库大小={len(db)})")
        return results
    # 缓存失败时降级：尝试直接 GET 搜索
    logger.warning(f"GWAS缓存未命中，降级到直接API搜索: '{keyword}'")
    entries = _search_by_get(keyword, max_results)
    if entries:
        return entries
    return search_gwas_local(keyword)


def _search_by_get(keyword: str, max_results: int) -> list[GWASEntry]:
    """Search OpenGWAS with GET query parameter (newer API versions)."""
    url = f"{OPENGWAS_API}/gwasinfo/search"
    try:
        resp = requests.get(
            url, params={"query": keyword},
            headers=_auth_headers(), timeout=OPENGWAS_TIMEOUT,
        )
        _raise_if_unauthorized(resp)
        resp.raise_for_status()
        data = resp.json()
        if isinstance(data, list) and data:
            return _parse_api_results(data, max_results)
        return []
    except requests.RequestException as e:
        logger.debug(f"OpenGWAS GET search unavailable: {e}")
        return []


def _parse_dict_response(
    data: dict, keyword: str, max_results: int,
) -> list[GWASEntry]:
    """Parse dict-format API response: {gwas_id: metadata, ...}, filter by keyword.

    Matches meaningful query terms and ranks exact traits before larger, newer studies.
    Generic words such as "disease" cannot match a dataset on their own.

    This is candidate retrieval over a database of thousands of traits, not a
    judgement: it only narrows the list the trait-selection model reads
    (``_step5_select_gwas``), which chooses among the hits with each trait name
    in front of it. Synonyms and the English term come from the search-term
    step upstream (UMLS or the model), so a phrase in another language or an
    abbreviation reaches the database as its English forms. The number of
    traits the database held and the number kept are logged by the caller
    (``search_gwas_api``).
    """
    normalized_query = _normalize_trait(keyword)
    query_words = _meaningful_words(normalized_query)
    ranked = []
    for gwas_id, meta in data.items():
        if not isinstance(meta, dict):
            continue
        normalized_trait = _normalize_trait(meta.get("trait", ""))
        trait_words = set(_meaningful_words(normalized_trait))
        overlap = len(set(query_words) & trait_words)
        coverage = overlap / len(set(query_words)) if query_words else 0.0
        phrase_match = bool(normalized_query and normalized_query in normalized_trait)
        exact_match = normalized_trait == normalized_query
        if not phrase_match and coverage < 0.5:
            continue
        entry = _dict_to_gwas_entry({**meta, "id": gwas_id})
        if not entry:
            continue
        ranked.append((
            int(exact_match),
            int(phrase_match),
            coverage,
            int(entry.sample_size or 0),
            int(entry.year or 0),
            entry,
        ))
    ranked.sort(key=lambda row: row[:-1], reverse=True)
    return [row[-1] for row in ranked[:max_results]]


def _normalize_trait(value: object) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").casefold()).strip()


def _meaningful_words(value: str) -> list[str]:
    return [
        word for word in value.split()
        if len(word) >= 3 and word not in _SEARCH_STOP_WORDS
    ]


def _parse_api_results(data: list[dict], max_results: int) -> list[GWASEntry]:
    """Parse API response into GWASEntry list."""
    if not isinstance(data, list):
        logger.warning(f"Unexpected API response type: {type(data)}, value[:100]={str(data)[:100]}")
        return []
    entries = []
    for item in data[:max_results]:
        entry = _dict_to_gwas_entry(item)
        if entry:
            entries.append(entry)
    return entries


def _dict_to_gwas_entry(item: dict) -> GWASEntry | None:
    """Convert API dict to GWASEntry."""
    if not isinstance(item, dict):
        return None
    gwas_id = str(item.get("id", ""))
    if not gwas_id or gwas_id == "None":
        return None
    return GWASEntry(
        gwas_id=gwas_id,
        trait=str(item.get("trait", "")),
        year=safe_int(item.get("year")),
        consortium=str(item.get("consortium", "")),
        sample_size=safe_int(item.get("sample_size")),
        nsnp=safe_int(item.get("nsnp")),
        population=str(item.get("population", "")),
        effect_scale=repository_scale(item, source=f"OpenGWAS:{gwas_id}"),
        # OpenGWAS carries ncase/ncontrol for case-control datasets only.
        effect_type=outcome_effect_type(case_count=item.get("ncase"), control_count=item.get("ncontrol")),
    )


def search_gwas_ids(keyword: str, max_pages: int = 5) -> list[GWASEntry]:
    """Search GWAS IDs - tries API first, falls back to local CSV."""
    entries = search_gwas_api(keyword)
    if entries:
        return entries
    return search_gwas_local(keyword)


def search_gwas_local(
    keyword: str,
    csv_path: str | Path | None = None,
) -> list[GWASEntry]:
    """Search GWAS IDs from local CSV file."""
    if csv_path is None:
        candidates = [Path("opengwas.csv"), Path(__file__).parent.parent.parent / "opengwas.csv"]
        csv_path = next((p for p in candidates if p.exists()), None)
    if csv_path is None or not Path(csv_path).exists():
        logger.info("No local GWAS CSV available")
        return []
    df = pd.read_csv(csv_path)
    if "trait" not in df.columns:
        logger.warning(f"Local GWAS CSV missing 'trait' column: {csv_path}")
        return []
    keyword_lower = keyword.lower()
    mask = df["trait"].str.lower().str.contains(keyword_lower, na=False)
    matches = df[mask]
    return [
        GWASEntry(
            gwas_id=str(row.get("id", "")),
            trait=str(row.get("trait", "")),
            year=safe_int(row.get("year")),
            consortium=str(row.get("consortium", "")),
            sample_size=safe_int(row.get("sample_size")),
            nsnp=safe_int(row.get("nsnp")),
            population=str(row.get("population", "")),
        )
        for _, row in matches.iterrows()
        if str(row.get("id", "")).strip() and str(row.get("id", "")).lower() != "nan"
    ]


def format_gwas_for_llm(entries: list[GWASEntry]) -> str:
    """Format GWAS entries for LLM selection."""
    if not entries:
        return "No GWAS datasets found."
    lines = []
    for e in entries:
        parts = [f"ID: {e.gwas_id}", f"Trait: {e.trait}"]
        if e.sample_size:
            parts.append(f"N={e.sample_size:,}")
        if e.year:
            parts.append(f"Year={e.year}")
        if e.population:
            parts.append(f"Pop={e.population}")
        lines.append(" | ".join(parts))
    return "\n".join(lines)
