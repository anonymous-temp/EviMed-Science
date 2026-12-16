"""Deterministic identifiers for records whose index supplies none."""

import hashlib
import json
import re
import unicodedata


def _normalize(value):
    if isinstance(value, str):
        return " ".join(unicodedata.normalize("NFKC", value).casefold().split())
    if isinstance(value, list):
        return sorted(map(_normalize, value), key=lambda part: json.dumps(part, sort_keys=True))
    if isinstance(value, dict):
        return {key: _normalize(part) for key, part in value.items()}
    return "" if value is None else str(value)


def stable_suffix(*metadata, url=None):
    """Hash bibliographic metadata and a document URL without folding its case-sensitive path."""
    identity = [*map(_normalize, metadata), (url or "").strip()]
    encoded = json.dumps(identity, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode("ascii")
    return "sha256-" + hashlib.sha256(encoded).hexdigest()


def index_suffix(record, identifier_fields, *metadata, url=None):
    """Keep the index's identifier, including an integer zero."""
    for field in identifier_fields:
        value = record.get(field)
        if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value).strip():
            return str(value).strip()
    return stable_suffix(*metadata, url=url)


def guideline_capture_key(identifier, *, legacy=False):
    """Use the full fallback digest and retain the existing paths for index IDs."""
    if not legacy and re.fullmatch(r"sha256-[0-9a-f]{64}", identifier):
        return identifier
    return hashlib.sha256(("evimed-guide:" + identifier).encode("utf-8")).hexdigest()[:16]


def evidence_item_id(item):
    """A title/identifier record referenced by deduplication and trial links."""
    return item.get("id") or "item-" + stable_suffix(
        item.get("title"), item.get("doi"), item.get("pmid"), url=item.get("url"),
    )


def distinct_sources(sources):
    """Deduplicate exact source rows apart from their retrieval timestamps."""
    kept = {}
    for source in sources:
        key = tuple(source.get(field) for field in ("source", "id", "title", "url", "artifactPath"))
        kept.setdefault(key, source)
    return list(kept.values())


def source_id_collisions(sources):
    """Identify reused IDs with contradictory, populated source metadata."""
    evidence = {}
    for source in sources:
        if not isinstance(source, dict) or not source.get("id"):
            continue
        titles, urls = evidence.setdefault(source["id"], (set(), set()))
        if source.get("title"):
            titles.add(_normalize(source["title"]))
        if source.get("url"):
            urls.add(source["url"])
    return sorted(identifier for identifier, (titles, urls) in evidence.items() if len(titles) > 1 or len(urls) > 1)
