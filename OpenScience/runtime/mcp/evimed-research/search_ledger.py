"""The run's own record of what its search tools asked and what came back.

The model once typed PRISMA-style counts ("1,284 found, 903 after de-duplication") with no file behind them, because the
platform's record of what was searched was never handed to the run (audit 1210, W1-15). Every call of a search tool now
appends one line to `.evimed-run/search-ledger.jsonl` in the project workspace: the query as asked, where it was asked,
how many records came back (and the source's own total when it said one), and the ids returned. A hidden platform
directory, so the file is the run's to read and never counted as a deliverable. A search that returned nothing is a line
with `returned: 0` and what was searched; one that failed is a line with the failure, so "found nothing" and "could not ask"
stay different things.

Appending is best-effort by design: a ledger that cannot be written never fails the search (the result is the fact), and the
miss is said on stderr, not swallowed.
"""

import json
import os
import sys
import threading
from datetime import datetime, timezone

from immutable_capture import ImmutableCaptureError, managed_workspace

LEDGER_DIRECTORY = ".evimed-run"
LEDGER_NAME = "search-ledger.jsonl"
LEDGERED_TOOLS = frozenset({
    "biomedical_source_search", "web_search", "literature_search", "guideline_search", "clinical_trial_search",
    "patent_search", "pharmacy_reference_search", "drug_label_search", "adr_case_query", "identifier_resolve",
})
QUERY_FIELDS = (
    "query", "drug", "product", "adverseEvent", "pmids", "dois", "relation", "source", "databases", "registry", "dateFrom",
    "dateTo", "limit", "offset", "page", "jurisdiction", "labelId", "ids",
)
_LINE_BREAKS = {"\x85": "\\u0085", "\u2028": "\\u2028", "\u2029": "\\u2029"}  # Python's splitlines() breaks on these inside a JSON string
MAX_IDS = 200
MAX_LINE_BYTES = 16 * 1024
_LOCK = threading.Lock()


def _listed(data):
    """The records a search returned: `items` for every tool, `results` for the open-web search."""
    for key in ("items", "results"):
        if isinstance(data.get(key), list):
            return data[key]
    return None


def _asked(arguments):
    return {key: arguments[key] for key in QUERY_FIELDS if key in arguments and arguments[key] not in (None, "", [])}


def entry(name, arguments, result, now=None):
    """One ledger line for one search call."""
    data = result.get("data") if isinstance(result.get("data"), dict) else {}
    items = _listed(data) or []
    ids = [str(item["id"]) for item in items if isinstance(item, dict) and item.get("id") is not None]
    failed = result.get("status") == "error"
    outcome = data.get("outcome") if isinstance(data.get("outcome"), dict) else {}
    total = data.get("total", outcome.get("total"))
    line = {
        "at": (now or datetime.now(timezone.utc)).isoformat().replace("+00:00", "Z"),
        "tool": name,
        "asked": _asked(arguments),
        "reached": not failed,
        "returned": len(items),
        **({"sourceTotal": total} if isinstance(total, int) and not isinstance(total, bool) else {}),
        **({"ids": ids[:MAX_IDS]} if ids else {}),
        **({"idsOmitted": len(ids) - MAX_IDS} if len(ids) > MAX_IDS else {}),
    }
    if failed:
        error = result.get("error") if isinstance(result.get("error"), dict) else {}
        line["failure"] = {"code": error.get("code"), "retryable": error.get("retryable")}
    return line


def _encoded(line):
    text = json.dumps(line, ensure_ascii=False, separators=(",", ":"))
    for character, escape in _LINE_BREAKS.items():
        text = text.replace(character, escape)
    return (text + "\n").encode("utf-8")


def with_outcome(name, arguments, result, tool_properties=()):
    """A search that answered says how it ended: nothing found (and what was searched), or a page of how many.

    One place for every search tool, because the connectors state it in their own words or not at all: a tool that
    returned an empty list read as "nothing exists", and one that cut at its limit read as the whole answer. A result
    that already carries its outcome keeps it (a `no_results` gains `searched`); an error result is left alone, so
    "could not ask" and "asked, nothing there" never share a form.
    """
    if name not in LEDGERED_TOOLS or not isinstance(result, dict) or result.get("status") == "error":
        return result
    data = result.get("data")
    if not isinstance(data, dict) or _listed(data) is None:
        return result
    from source_outcome import more_available, no_results  # lazy: it imports public_sources
    items, asked = _listed(data), _asked(arguments)
    outcome = data.get("outcome")
    if isinstance(outcome, dict):
        if outcome.get("state") == "no_results" and "searched" not in outcome:
            data["outcome"] = {**outcome, "searched": {"tool": name, "asked": asked}}
        return result
    if not items:
        data["outcome"] = no_results(
            reason="no_match",
            how="%s answered and matched nothing for what was asked (see searched). That is not evidence that nothing exists and not a failure to reach the source: broaden or rephrase the query, or search another source." % name,
            searched={"tool": name, "asked": asked},
        )
    elif isinstance(data.get("total"), int) and not isinstance(data["total"], bool) and data["total"] > len(items):
        offset = arguments.get("offset") if isinstance(arguments.get("offset"), int) else 0
        paged = "offset" in tool_properties
        data["outcome"] = more_available(
            returned=len(items), total=data["total"],
            next_arguments={**asked, "offset": offset + len(items)} if paged else None,
            how=(
                "This call returned %d of %d records; ask again with offset=%d for the next page." % (len(items), data["total"], offset + len(items))
                if paged else
                "This call returned %d of %d records; this tool takes no offset, so narrow the query (terms, dates, source) to reach the rest." % (len(items), data["total"])
            ),
        )
    return result


def record(name, arguments, result):
    """Append the call to the run's ledger. Returns the line, or None when it was not a search or could not be written."""
    if name not in LEDGERED_TOOLS or not isinstance(arguments, dict) or not isinstance(result, dict):
        return None
    line = entry(name, arguments, result)
    payload = _encoded(line)
    if len(payload) > MAX_LINE_BYTES:
        line.pop("ids", None)
        line["idsOmitted"] = line["returned"]
        payload = _encoded(line)
    try:
        directory = managed_workspace() / LEDGER_DIRECTORY
        with _LOCK:
            directory.mkdir(mode=0o700, exist_ok=True)
            descriptor = os.open(directory / LEDGER_NAME, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            try:
                os.write(descriptor, payload)
            finally:
                os.close(descriptor)
    except (ImmutableCaptureError, OSError) as error:
        print("search ledger not written: %s" % type(error).__name__, file=sys.stderr, flush=True)
        return None
    return line
