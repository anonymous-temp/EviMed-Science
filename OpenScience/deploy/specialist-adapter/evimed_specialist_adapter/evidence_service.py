"""Authenticated internal adapters for the five evidence-backed drug workflows."""
from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, HTTPException, Security

from .security import _authorized_claims, _signing_secret


MCP_ROOT = Path(os.getenv("EVIMED_MCP_ROOT", "/mcp")).resolve()
if str(MCP_ROOT) not in sys.path:
    sys.path.insert(0, str(MCP_ROOT))

import drug_label_index  # noqa: E402
import public_sources  # noqa: E402
import terminology  # noqa: E402


ENDPOINTS = {
    "/api/v1/evimed/adr-cases": "adr_case_query",
    "/api/v1/evimed/adr-signal": "adr_signal_analysis",
    "/api/v1/evimed/offlabel-evidence-packet": "offlabel_evidence_packet",
    "/api/v1/evimed/comprehensive-drug-evaluation": "comprehensive_drug_evaluation",
    "/api/v1/evimed/drug-selection-evaluation": "drug_selection_evaluation",
    "/api/v1/evimed/pharmacy-reference-search": "pharmacy_reference_search",
    "/api/v1/evimed/research-knowledge-search": "research_knowledge_search",
    # Searches the drug-label index mounted at EVIMED_DRUG_LABEL_DB and reads a
    # label by labelId; without the file it answers from the public label
    # connectors, as the runtime would.
    "/api/v1/evimed/drug-label-search": "drug_label_search",
    # Looks a term up in the terminology file mounted at EVIMED_TERMINOLOGY_DB (term_normalize); without the file it answers a warning, and the
    # runtime goes on with its built-in table.
    "/api/v1/evimed/terminology-lookup": "terminology_lookup",
}


def _pharmacy_database_ready() -> bool:
    configured = os.getenv("EVIMED_PHARMACY_REFERENCE_DB", "").strip()
    if not configured or not os.path.isabs(configured) or "\0" in configured:
        return False
    database = Path(configured)
    try:
        if database.is_symlink() or not database.is_file():
            return False
        connection = sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True, timeout=2)
        try:
            connection.execute("PRAGMA query_only = ON")
            records = connection.execute("SELECT COUNT(*) FROM records").fetchone()
            fts = connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'records_fts'"
            ).fetchone()
            return bool(records and records[0] > 0 and fts and fts[0] == 1)
        finally:
            connection.close()
    except (OSError, sqlite3.Error):
        return False


# Match evals/research-knowledge/index.py's lexical tokens. The adapter image
# has no lab dependencies. Quote each token so user text never becomes FTS syntax.
_HAN = r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af"
_RUN = re.compile(rf"([{_HAN}]+)|(?:(?![{_HAN}])[^\W_])+")


def _knowledge_match(query: str) -> str:
    tokens = []
    for match in _RUN.finditer(unicodedata.normalize("NFKC", query).casefold()):
        word = match[0]
        if match[1] and len(word) > 1:
            tokens.extend(word[i:i + 2] for i in range(len(word) - 1))
        else:
            tokens.append(word)
    return " OR ".join(f'"{term}"' for term in dict.fromkeys(tokens))


# How long one archive search may run. 2 s (the first value) interrupted the first query after the adapter started on a
# cold page cache (staging, 2026-12-13: a 539 MB snapshot, first query "unavailable", the same query 0.97 s warm and the
# slowest of six warm ones 1.6 s); a search that runs out of time is reported as such, never as a missing archive.
KNOWLEDGE_SEARCH_SECONDS = 8.0
# SQLite virtual-machine steps between deadline checks.
KNOWLEDGE_PROGRESS_STEPS = 10_000


def _knowledge_lookup(arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    """Search without tool by default. A tool match is a weak article-level suggestion."""
    if arguments is not None:
        query = arguments.get("query")
        kind, tool = arguments.get("kind"), arguments.get("tool")
        since, limit = arguments.get("since"), arguments.get("limit", 5)
        if (not isinstance(query, str) or not query.strip() or len(query) > 512
                or kind not in (None, "method", "pitfall", "problem")
                or (tool is not None and (not isinstance(tool, str) or not 1 <= len(tool) <= 128))
                or (since is not None and (type(since) is not int or not 1000 <= since <= 9999))
                or type(limit) is not int or not 1 <= limit <= 20):
            raise HTTPException(status_code=422, detail="invalid research knowledge search parameters")
        expression = _knowledge_match(query)
    path = Path(os.getenv("EVIMED_RESEARCH_KNOWLEDGE_DB", "").strip())
    try:
        if not path.is_absolute() or path.is_symlink() or not path.is_file():
            raise OSError("missing bundle")
        with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro&immutable=1", uri=True, timeout=2)) as db:
            deadline = time.monotonic() + KNOWLEDGE_SEARCH_SECONDS
            db.set_progress_handler(lambda: time.monotonic() >= deadline, KNOWLEDGE_PROGRESS_STEPS)
            db.row_factory = sqlite3.Row
            meta = db.execute("SELECT source_schema, archive_digest, object_count, built_at, frozen_on "
                              "FROM meta WHERE source_schema IN ('research-knowledge/v1','research-knowledge/v2')").fetchone()
            if meta is None:
                raise ValueError("unsupported bundle")
            archive = dict(meta)
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_notice_check'").fetchone():
                check = db.execute("SELECT notices_sha256, notices_checked_at, notices_checked_from "
                                   "FROM source_notice_check").fetchone()
                archive.update(dict(check))
            db.execute("SELECT terms, tool, kind, latest, item FROM knowledge LIMIT 0")
            if arguments is None:
                return {"status": "available", **archive}
            # v1 snapshots have one scalar slug. Retire this branch after all volumes use v2.
            tool_match = ("tool=:tool" if meta["source_schema"] == "research-knowledge/v1"
                          else "EXISTS (SELECT 1 FROM json_each(knowledge.tool) WHERE value=:tool)")
            items = [json.loads(row["item"]) for row in db.execute(
                "SELECT item FROM knowledge WHERE knowledge MATCH :match "
                f"AND (:tool IS NULL OR {tool_match}) AND (:kind IS NULL OR kind=:kind) "
                "AND (:since IS NULL OR latest>=:since) ORDER BY rank, rowid LIMIT :limit",
                dict(match=expression, tool=tool, kind=kind, since=since, limit=limit)
            )] if expression else []
        retrieved = datetime.now(timezone.utc).isoformat()
        sources = {quote["pmcid"]: dict(id=quote["pmcid"], url=quote["url"], source="PMC archive",
                                        retrievedAt=retrieved)
                   for item in items for quote in item["evidence"]}
        if items and not sources:
            raise ValueError("missing sources")
    except sqlite3.OperationalError as error:
        if arguments is None or "interrupted" not in str(error):
            if arguments is None:
                return {"status": "unavailable"}
            return dict(status="warning", summary="Research knowledge archive unavailable.",
                        warnings=["The frozen bundle is missing or unreadable."],
                        next_actions=["Report the archive as unavailable and continue with current sources."],
                        data={"status": "unavailable", "items": []})
        return dict(status="warning", summary="The archive search did not finish in time.",
                    warnings=[f"The search was stopped after {KNOWLEDGE_SEARCH_SECONDS:g} s; nothing is known about matches."],
                    next_actions=["Search again with fewer, more specific terms, or continue with current sources."],
                    data={"status": "timeout", "items": []})
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
        if arguments is None:
            return {"status": "unavailable"}
        return dict(status="warning", summary="Research knowledge archive unavailable.",
                    warnings=["The frozen bundle is missing or unreadable."],
                    next_actions=["Report the archive as unavailable and continue with current sources."],
                    data={"status": "unavailable", "items": []})
    data = dict(status="ok" if items else "empty", archive=archive, items=items)
    if not items:
        return dict(status="warning", summary="No matches in the frozen archive.", data=data,
                    warnings=["An empty archive search cannot establish novelty."],
                    next_actions=["Report the empty result and check current literature."])
    data["sourceStatusMeaning"] = (
        "Absent means no linked PubMed notice was found for the contributing articles at the archive check date."
        if "notices_checked_at" in archive else "This snapshot carries no publication-notice check metadata."
    )
    return dict(status="success", summary="Frozen archive matches counted by study family.",
                data=data, sources=list(sources.values()))


def _failure(error: public_sources.PublicSourceError) -> dict[str, Any]:
    return {
        "status": "error",
        "summary": str(error),
        "next_actions": ["Review source availability and retry once when the upstream is healthy."],
        "error": {
            "code": error.code,
            "message": str(error),
            "retryable": bool(error.retryable),
            "stopReason": "Stop after one retry if the evidence source remains unavailable.",
        },
    }


def _call(tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(arguments, dict):
        raise HTTPException(status_code=422, detail="request body must be a JSON object")
    if len(arguments) > 100:
        raise HTTPException(status_code=422, detail="request contains too many fields")
    if len(json.dumps(arguments, ensure_ascii=False).encode("utf-8")) > 64 * 1024:
        raise HTTPException(status_code=422, detail="request body is too large")
    if tool_name == "research_knowledge_search":
        return _knowledge_lookup(arguments)
    if tool_name == "terminology_lookup":
        return terminology.adapter_result(arguments)
    try:
        return public_sources.call(tool_name, arguments)
    except public_sources.PublicSourceError as error:
        return _failure(error)


def _create_app() -> FastAPI:
    instance = FastAPI(title="EviMed Drug Evidence Adapters", docs_url=None, redoc_url=None)

    @instance.get("/health")
    def health() -> dict[str, Any]:
        try:
            _signing_secret()
            ready = _pharmacy_database_ready()
        except (OSError, UnicodeDecodeError, RuntimeError):
            ready = False
        return {
            "status": "ok" if ready else "degraded",
            "ready": ready,
            "tools": sorted(ENDPOINTS.values()),
            "evidenceConfigured": public_sources.evimed_evidence_configured(),
            # Reported, never required: a deployment that has not shipped the
            # label index still serves every other workflow, and label search
            # falls back to the public connectors.
            "drugLabelIndex": drug_label_index.status(),
            "researchKnowledge": _knowledge_lookup(),
            # Reported, never required, for the same reason: without the file term_normalize keeps its built-in table.
            "terminology": terminology.status(),
        }

    def route_for(tool_name: str):
        def adapter_call(
            arguments: dict[str, Any] = Body(...),
            _claims: dict[str, Any] = Security(_authorized_claims),
        ) -> dict[str, Any]:
            return _call(tool_name, arguments)

        return adapter_call

    for endpoint, tool_name in ENDPOINTS.items():
        instance.add_api_route(endpoint, route_for(tool_name), methods=["POST"], name=tool_name)
    return instance


app = _create_app()
