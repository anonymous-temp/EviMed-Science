"""Bounded original-image recovery for explicitly requested entries, independent from their cached text.

The text API queues missing media without waiting for a page read. The worker and the --entry/--entry-file CLI share
leases, a daily cap and terminal no-image/blocked outcomes. Only the entry's own original URL is read; no model,
paid-provider call, inferred image or cross-article fallback is involved. Text and facts are never rewritten.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from collections import Counter
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

from psycopg.types.json import Jsonb

from .adapters.base import decode_body
from .db import lock_seq, meta_get, meta_set
from .enrich.common import get
from .enrich.feeds import feed_urls, publisher_pictures
from .enrich.landing import ACCEPT_HTML
from .enrich.page import _host_in, meta_refresh_target
from .enrich.page_media import pictures_of, stored_media
from .normalize import clean_media
from .record_media import clean_candidates
from .social.media import MediaStore
from .social.wechat import is_article as is_wechat_article
from .store import fill_post

MAX_ENTRIES = 100
MAX_ATTEMPTS = 3
READ_TIMEOUT = 120
LEASE_SECONDS = 180
DAILY_KEY = "original-media-daily"
QUEUE_LOCK = "evimed-knowledge-original-media"


def clock():
    return datetime.now(timezone.utc)


async def enqueue(conn, entry_id: str, now: datetime, *, priority: int = 0) -> bool:
    """Idempotent, only for a retained entry without media; social providers retain their own media path and budgets."""
    result = await conn.execute(
        """INSERT INTO evimed_knowledge.entry_media_jobs (entry_id, priority, requested_at, next_attempt_at)
             SELECT e.entry_id, %s, %s, %s FROM evimed_knowledge.entries e
              WHERE e.entry_id = %s AND e.media = '[]'::jsonb AND e.url IS NOT NULL
                AND coalesce(e.platform, '') NOT IN ('wechat', 'x', 'xhs', 'weibo', 'douyin', 'bilibili', 'channels')
                AND coalesce(e.channel, '') NOT IN ('wechat', 'x', 'social')
                AND e.url !~* '^https?://mp\\.weixin\\.qq\\.com/'
           ON CONFLICT (entry_id) DO UPDATE SET priority = greatest(evimed_knowledge.entry_media_jobs.priority, EXCLUDED.priority)""",
        (priority, now, now, entry_id))
    return bool(result.rowcount)


async def enqueue_record_media(conn, entry_id: str, pictures: list, now: datetime, *, priority: int = 0) -> bool:
    """Bind the existing leased job to this entry's feed/API images. Repeated records never reset failures or leases."""
    pictures = clean_candidates(pictures, "")
    result = await conn.execute(
        """INSERT INTO evimed_knowledge.entry_media_jobs (entry_id, priority, requested_at, next_attempt_at, record_media)
             SELECT entry_id, %s, %s, %s, %s FROM evimed_knowledge.entries WHERE entry_id = %s AND media = '[]'::jsonb
           ON CONFLICT (entry_id) DO UPDATE SET record_media = EXCLUDED.record_media, state = 'queued', attempts = 0,
             priority = greatest(evimed_knowledge.entry_media_jobs.priority, EXCLUDED.priority),
             requested_at = EXCLUDED.requested_at, next_attempt_at = EXCLUDED.next_attempt_at,
             checked_at = NULL, last_error = NULL, lease_owner = NULL, lease_until = NULL
           WHERE evimed_knowledge.entry_media_jobs.record_media IS DISTINCT FROM EXCLUDED.record_media
             AND (evimed_knowledge.entry_media_jobs.lease_until IS NULL OR evimed_knowledge.entry_media_jobs.lease_until <= %s)""",
        (priority, now, now, Jsonb(pictures), entry_id, now))
    return bool(result.rowcount)


async def report(pool, entry_ids: list[str]) -> list[dict]:
    async with pool.connection() as conn:
        rows = await (await conn.execute(
            """SELECT e.entry_id, e.source_id, jsonb_array_length(e.media) AS images, j.state, j.attempts,
                      j.checked_at, j.next_attempt_at, j.lease_until, j.last_error
                 FROM evimed_knowledge.entries e LEFT JOIN evimed_knowledge.entry_media_jobs j USING (entry_id)
                WHERE e.entry_id = ANY(%s)""", (entry_ids,))).fetchall()
    found = {row["entry_id"]: row for row in rows}
    return [found.get(key, {"entry_id": key, "state": "missing"}) for key in entry_ids]


class MediaBackfill:
    def __init__(self, settings, pool, fetcher, *, now=clock):
        self.settings, self.pool, self.fetcher, self.now = settings, pool, fetcher, now
        self.media = MediaStore(settings, pool, fetcher=fetcher, clock=now)

    async def claim(self, limit: int, entry_ids: list[str] | None = None) -> list[dict]:
        if not self.media.configured or self.settings.media_daily <= 0 or limit <= 0:
            return []
        now = self.now()
        day = now.astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat()
        async with self.pool.connection() as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (QUEUE_LOCK,))
                used = await meta_get(conn, DAILY_KEY, {})
                spent = int(used.get("used", 0)) if used.get("day") == day else 0
                limit = min(limit, MAX_ENTRIES, self.settings.media_daily - spent)
                if limit <= 0:
                    return []
                await conn.execute(
                    """UPDATE evimed_knowledge.entry_media_jobs SET state = 'failed', checked_at = %s,
                              lease_owner = NULL, lease_until = NULL, last_error = 'lease_expired'
                        WHERE state = 'working' AND lease_until <= %s AND attempts >= %s""", (now, now, MAX_ATTEMPTS))
                rows = await (await conn.execute(
                    """SELECT e.*, s.egress AS source_egress, s.config AS source_config, j.attempts AS media_attempts,
                              j.record_media
                         FROM evimed_knowledge.entry_media_jobs j JOIN evimed_knowledge.entries e USING (entry_id)
                         JOIN evimed_knowledge.sources s ON s.id = e.source_id
                        WHERE j.state IN ('queued', 'working', 'failed') AND j.attempts < %s
                          AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= %s)
                          AND (j.lease_until IS NULL OR j.lease_until <= %s)
                          AND (%s::text[] IS NULL OR e.entry_id = ANY(%s::text[]))
                          AND (j.record_media IS NOT NULL OR %s)
                          AND s.enabled AND s.operator_enabled IS DISTINCT FROM false AND s.retired_at IS NULL
                        ORDER BY j.priority DESC, e.first_seen_at DESC, j.requested_at DESC, e.entry_id
                        LIMIT %s FOR UPDATE OF j SKIP LOCKED""",
                    (MAX_ATTEMPTS, now, now, entry_ids, entry_ids, self.settings.media_page_enrichment, limit))).fetchall()
                for row in rows:
                    row["media_lease"] = uuid4().hex
                    row["media_attempts"] += 1
                    await conn.execute(
                        """UPDATE evimed_knowledge.entry_media_jobs SET state = 'working', attempts = attempts + 1,
                                  lease_owner = %s, lease_until = %s, next_attempt_at = NULL WHERE entry_id = %s""",
                        (row["media_lease"], now + timedelta(seconds=LEASE_SECONDS), row["entry_id"]))
                if rows:
                    await meta_set(conn, DAILY_KEY, {"day": day, "used": spent + len(rows)})
        return rows

    async def read(self, row: dict) -> tuple[str, list, str | None, int | None]:
        if row.get("media"):
            return "complete", [], None, None
        if isinstance(row.get("record_media"), list):
            pictures = clean_candidates(row["record_media"], "")
            if not pictures:
                return "no-image", [], "no_record_image", None
            media = []
            for picture in pictures:
                item = await self.media.ensure(picture["url"], alt=picture.get("alt"))
                if item:
                    media.append(item)
            media = clean_media(media)
            return ("complete", media, None, None) if media else ("failed", [], "record_image_unavailable", 86400)
        if not self.settings.media_page_enrichment:
            return "blocked", [], "original_page_media_disabled", None
        url = row.get("url")
        if not url or is_wechat_article(url):
            return "blocked", [], "no_public_article_url", None
        egress = row.get("source_egress") or "direct"
        egress = "direct" if egress == "api" else egress
        attempt = await get(self.fetcher, url, api=False, source_id=row["source_id"], egress=egress, headers={"Accept": ACCEPT_HTML})
        if attempt.result is None:
            reason = attempt.note("media")
            return ("failed", [], reason, 3600) if attempt.transient else ("blocked", [], reason, None)
        result = attempt.result
        # The same one-hop, admitted-host refresh rule as the page text reader; never a search for another article.
        if result.status == 200 and "html" in result.headers.get("content-type", "").lower():
            target = meta_refresh_target(decode_body(result), result.final_url or url)
            hosts = list((row.get("source_config") or {}).get("allowed_hosts") or []) + [urlsplit(url).hostname or ""]
            if target and _host_in(urlsplit(target).hostname or "", hosts):
                attempt = await get(self.fetcher, target, api=False, source_id=row["source_id"], egress=egress, headers={"Accept": ACCEPT_HTML})
                if attempt.result is None:
                    return ("failed", [], attempt.note("media"), 3600) if attempt.transient else ("blocked", [], attempt.note("media"), None)
                result = attempt.result
        content_type = result.headers.get("content-type", "").lower()
        if result.status != 200:
            return ("failed", [], f"http_{result.status}", 3600) if result.status >= 500 or result.status in (408, 425, 429) else (
                "blocked", [], f"http_{result.status}", None)
        if result.body.startswith(b"%PDF-") or (content_type and not any(kind in content_type for kind in ("html", "xml"))):
            return "no-image", [], "not_html", None
        if not pictures_of(decode_body(result), result.final_url):
            return "no-image", [], "no_article_image", None
        media = await stored_media(result, self.media)
        return ("complete", media, None, None) if media else ("failed", [], "image_unavailable", 86400)

    async def finish(self, row: dict, outcome: tuple[str, list, str | None, int | None]) -> dict:
        state, media, reason, delay = outcome
        now = self.now()
        line = {"entry_id": row["entry_id"], "state": state, "images": len(media), "reason": reason}
        async with self.pool.connection() as conn:
            async with conn.transaction():
                await lock_seq(conn)
                held = await (await conn.execute(
                    """SELECT attempts FROM evimed_knowledge.entry_media_jobs
                        WHERE entry_id = %s AND lease_owner = %s AND lease_until > %s FOR UPDATE""",
                    (row["entry_id"], row["media_lease"], now))).fetchone()
                if held is None:
                    return {"entry_id": row["entry_id"], "state": "lease-lost", "images": 0}
                current = await (await conn.execute(
                    "SELECT media FROM evimed_knowledge.entries WHERE entry_id = %s FOR UPDATE", (row["entry_id"],))).fetchone()
                if current is None:
                    return {"entry_id": row["entry_id"], "state": "missing", "images": 0}
                merged = clean_media(list(current["media"] or []) + media)
                if merged != current["media"]:
                    line["revision"] = await fill_post(conn, row["entry_id"], media=merged, now=now)
                if merged:
                    state, reason, delay = "complete", None, None
                next_attempt = now + timedelta(seconds=delay * max(1, held["attempts"])) if delay and held["attempts"] < MAX_ATTEMPTS else None
                await conn.execute(
                    """UPDATE evimed_knowledge.entry_media_jobs SET state = %s, checked_at = %s, next_attempt_at = %s,
                              lease_owner = NULL, lease_until = NULL, last_error = %s WHERE entry_id = %s""",
                    (state, now, next_attempt, (reason or "")[:200] or None, row["entry_id"]))
                line.update(state=state, images=len(merged), reason=reason, next_attempt_at=next_attempt)
        return line

    async def tick(self, *, entry_ids: list[str] | None = None, limit: int | None = None, concurrency: int = 2, emit=None) -> dict:
        # Claim just before each read: a slow host cannot let later entries' leases expire in a waiting list.
        count = min(MAX_ENTRIES, self.settings.media_per_tick if limit is None else limit)
        lines = []
        gate = asyncio.Semaphore(max(1, min(4, concurrency)))

        async def one():
            async with gate:
                rows = await self.claim(1, entry_ids)
                if not rows:
                    return
                row = rows[0]
                try:
                    async with asyncio.timeout(READ_TIMEOUT):
                        outcome = await self.read(row)
                except Exception as error:
                    outcome = ("failed", [], f"read_failed:{type(error).__name__}", 3600)
                line = await self.finish(row, outcome)
                lines.append(line)
                if emit:
                    emit(line)

        await asyncio.gather(*(one() for _ in range(count)))
        return {"processed": len(lines), "states": dict(Counter(line["state"] for line in lines)), "entries": lines}


def arguments(argv: list[str]):
    parser = argparse.ArgumentParser(prog="knowledge_plugin media-backfill")
    parser.add_argument("--entry", action="append", default=[])
    parser.add_argument("--entry-file", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--retry", action="store_true", help="explicitly retry completed no-image/blocked/failed checks in this exact list")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--from-records", action="store_true", help="read each target's public feed/API once and use only its matching record images")
    mode.add_argument("--original-pages", action="store_true", help="explicitly enable original-page image recovery for these exact targets")
    args = parser.parse_args(argv)
    entries = args.entry + (args.entry_file.read_text(encoding="utf-8").splitlines() if args.entry_file else [])
    args.entries = list(dict.fromkeys(value.strip() for value in entries if value.strip()))
    if not 1 <= len(args.entries) <= MAX_ENTRIES or any(len(value) > 500 for value in args.entries):
        parser.error(f"provide 1 to {MAX_ENTRIES} exact entry ids through --entry or --entry-file")
    return args


async def queue_from_records(pool, fetcher, entry_ids: list[str], *, now=None, emit=None) -> dict:
    """One bounded public feed/API read per source, up to three response pages; only exact retained targets are queued.

    This never calls social/paid providers, inserts articles, changes text, or follows an article URL. A target absent
    from today's response stays absent. Existing media is not relabelled as coming from this response.
    """
    from .adapters import REGISTRY
    from .model import SourceState
    from .registry import source_from_row

    now = now or clock()
    async with pool.connection() as conn:
        targets = await (await conn.execute(
            "SELECT entry_id, source_id, external_key, doi FROM evimed_knowledge.entries WHERE entry_id = ANY(%s) AND media = '[]'::jsonb",
            (entry_ids,))).fetchall()
        sources = await (await conn.execute(
            """SELECT * FROM evimed_knowledge.sources WHERE id = ANY(%s) AND enabled
                 AND operator_enabled IS DISTINCT FROM false AND retired_at IS NULL""",
            (list({item["source_id"] for item in targets}),))).fetchall()
    lines, gate = [], asyncio.Semaphore(4)

    async def one(row):
        source = source_from_row(row)
        source_targets = [item for item in targets if item["source_id"] == source.id]
        wanted = {item["external_key"]: item["entry_id"] for item in source_targets}
        if source.access == "crossref-issn" and feed_urls(source.config):
            doi_targets = {item["doi"]: item["entry_id"] for item in source_targets if item["doi"]}
            try:
                async with gate, asyncio.timeout(90):
                    records = await publisher_pictures(fetcher, source, doi_targets)
            except (TimeoutError, ValueError) as error:
                return {"source_id": source.id, "state": "record_read_failed", "error": type(error).__name__,
                        "targets": len(wanted)}
            async with pool.connection() as conn:
                for entry_id, pictures in records.items():
                    await enqueue_record_media(conn, entry_id, pictures, now, priority=100)
                    if emit:
                        emit({"entry_id": entry_id, "record_images": len(pictures), "source_id": source.id})
            return {"source_id": source.id, "state": "publisher_records_checked", "targets": len(wanted),
                    "matched_with_images": len(records)}
        if source.access not in ("rss", "atom", "json-api") or source.access not in REGISTRY:
            return {"source_id": source.id, "state": "unsupported_record_source", "targets": len(wanted)}
        adapter = REGISTRY[source.access]
        pending = list(adapter.plan(source, SourceState(None, None, None, None, row["first_contact_at"], {}), now))
        found, requests = set(), 0
        async with gate:
            try:
                async with asyncio.timeout(90):
                    while pending and requests < min(3, max(1, int(source.config.get("max_pages") or 1))):
                        spec = pending.pop(0)
                        spec = replace(spec, conditional=False)
                        result = await fetcher.fetch(spec, source_id=source.id, egress=source.egress,
                                                     allowed_hosts=source.config.get("allowed_hosts"))
                        requests += 1
                        output = adapter.parse(result, source, now)
                        async with pool.connection() as conn:
                            for entry in output.entries:
                                entry_id = wanted.get(entry.external_key)
                                if entry_id and entry_id not in found:
                                    await enqueue_record_media(conn, entry_id, entry.media_candidates, now, priority=100)
                                    found.add(entry_id)
                                    if emit:
                                        emit({"entry_id": entry_id, "record_images": len(entry.media_candidates), "source_id": source.id})
                        if output.next is not None:
                            pending.append(output.next)
                return {"source_id": source.id, "state": "records_read", "targets": len(wanted),
                        "matched": len(found), "requests": requests}
            except Exception as error:
                return {"source_id": source.id, "state": "record_read_failed", "error": type(error).__name__,
                        "targets": len(wanted), "matched": len(found), "requests": requests}

    lines = await asyncio.gather(*(one(row) for row in sources))
    if emit:
        for line in lines:
            emit(line)
    return {"sources": lines, "eligible_targets": len(targets)}


async def retry_entry(conn, entry_id: str, now: datetime):
    """Retry one exact job; clear cached transport failures only for its record-supplied image URLs."""
    await conn.execute(
        """WITH retried AS (
             UPDATE evimed_knowledge.entry_media_jobs SET state = 'queued', attempts = 0,
                    next_attempt_at = %s, last_error = NULL
              WHERE entry_id = %s AND state IN ('no-image', 'blocked', 'failed', 'queued')
                AND (lease_until IS NULL OR lease_until <= %s)
              RETURNING record_media
           )
           DELETE FROM evimed_knowledge.media_failures
            WHERE reason IN ('timeout:timeout', 'http-error:connect_failed', 'http-error:dns_failed')
              AND original_url IN (
                SELECT picture->>'url' FROM retried CROSS JOIN LATERAL jsonb_array_elements(record_media) AS picture
              )""", (now, entry_id, now))


async def run(settings, argv: list[str]) -> int:
    from .budget import HostBudget, PgCounterStore, host_rules
    from .db import create_pool
    from .fetch import ProtectedFetcher

    args = arguments(argv)
    if args.from_records:
        settings = replace(settings, media_page_enrichment=False)
    elif args.original_pages:
        settings = replace(settings, media_page_enrichment=True)
    pool = await create_pool(settings)
    fetcher = None
    emit = lambda value: print(json.dumps(value, ensure_ascii=False, default=str), flush=True)
    try:
        if not args.apply:
            for row in await report(pool, args.entries):
                emit(row)
            return 0
        if not settings.media_dir:
            emit({"state": "unconfigured", "reason": "media_dir_unset"})
            return 2
        budget = HostBudget(PgCounterStore(pool), host_rules(ncbi_key=False, openfda_key=False))
        await budget.load()
        fetcher = ProtectedFetcher(settings, budget)
        if args.from_records:
            await queue_from_records(pool, fetcher, args.entries, emit=emit)
        async with pool.connection() as conn:
            for entry_id in args.entries:
                if settings.media_page_enrichment and not args.from_records:
                    await enqueue(conn, entry_id, clock(), priority=100)
                if args.retry:
                    await retry_entry(conn, entry_id, clock())
        worker = MediaBackfill(settings, pool, fetcher)
        result = await worker.tick(entry_ids=args.entries, limit=len(args.entries), concurrency=4, emit=emit)
        emit({"processed": result["processed"], "states": result["states"]})
        for row in await report(pool, args.entries):
            emit(row)
        return 0
    finally:
        if fetcher:
            await fetcher.aclose()
        await pool.close()
