# [IN] list of raw institution names
# [OUT] dict mapping raw name → standardized ROR name
# [POS] src/bibliometric/cleaning/ror_lookup.py - ROR API institution resolution

from __future__ import annotations

import logging
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import requests

logger = logging.getLogger(__name__)

_ROR_API = "https://api.ror.org/organizations"
_TIMEOUT = 10
#: ROR allows 2000 requests per 5 minutes (about 6.7/s sustained). A job asks for at
#: most ``ror_top_n`` (50) names, so a short burst is far inside the allowance; the
#: spacing keeps even a large ``top_n`` from hammering the public API.
_WORKERS = 8
_MIN_INTERVAL_SECONDS = 0.02
#: Total wait for the whole lookup. Names not answered by then keep their raw form.
_BUDGET_SECONDS = 30.0


def lookup_ror(name: str) -> str | None:
    """Look up a single institution name via the ROR API.

    Returns the standardized name if a confident match is found, else None.
    The ROR API is free and requires no authentication.
    """
    try:
        resp = requests.get(
            _ROR_API,
            params={"affiliation": name},
            timeout=_TIMEOUT,
        )
        resp.raise_for_status()
        data = resp.json()
        items = data.get("items", [])
        if not items:
            return None
        best = items[0]
        # Only accept high-confidence matches
        if best.get("score", 0) >= 0.8 and best.get("chosen", False):
            org = best.get("organization", {})
            return org.get("name")
    except Exception as exc:
        logger.debug("ROR lookup failed for '%s': %s", name, exc)
    return None


def resolve_institutions(
    articles: list[dict],
    top_n: int = 50,
    *,
    workers: int = _WORKERS,
    budget_seconds: float = _BUDGET_SECONDS,
    report: dict | None = None,
    lookup=None,
) -> dict[str, str]:
    """Resolve the top-N most frequent institution names via ROR API.

    Returns a mapping {raw_name: standardized_name} for names that were
    successfully resolved. Silently skips on network errors. The lookups run
    on a bounded pool inside one total budget; a name still waiting when the
    budget ends keeps its raw form, and ``report`` (when given) says how many
    were looked up, resolved or skipped and when, so the numbers can be read as
    "ROR as of that moment". The mapping does not depend on completion order.
    """
    freq: Counter = Counter()
    for art in articles:
        for inst in art.get("institutions", []):
            freq[inst] += 1

    top_names = [name for name, _ in freq.most_common(top_n)]
    mapping: dict[str, str] = {}
    lookup = lookup or lookup_ror
    deadline = time.monotonic() + max(1.0, float(budget_seconds))
    gate = threading.Lock()
    last_start = [0.0]

    def one(name: str):
        with gate:  # spacing between request starts, not between whole requests
            wait = _MIN_INTERVAL_SECONDS - (time.monotonic() - last_start[0])
            if wait > 0:
                time.sleep(wait)
            last_start[0] = time.monotonic()
        if time.monotonic() >= deadline:
            return name, None, True
        return name, lookup(name), False

    skipped = 0
    if top_names:
        with ThreadPoolExecutor(max_workers=max(1, min(int(workers), len(top_names)))) as pool:
            outcomes = list(pool.map(one, top_names))
        for name, resolved, was_skipped in outcomes:
            skipped += was_skipped
            if resolved and resolved.lower() != name.lower():
                mapping[name] = resolved
                logger.info("ROR resolved: '%s' → '%s'", name, resolved)
    if report is not None:
        report.update({
            "looked_up": len(top_names) - skipped,
            "resolved": len(mapping),
            "skipped_after_budget": skipped,
            "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        })
    return mapping


def apply_ror_mapping(articles: list[dict], mapping: dict[str, str]) -> None:
    """Apply ROR name mapping to articles in-place."""
    if not mapping:
        return
    for art in articles:
        art["institutions"] = [
            mapping.get(inst, inst) for inst in art.get("institutions", [])
        ]
