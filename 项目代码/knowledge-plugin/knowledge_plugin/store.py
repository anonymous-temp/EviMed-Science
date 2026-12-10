"""Writes to the plugin database: entries (seq, revision), seen_keys, fetches, texts, source state.

Entry upsert, by ``(source_id, external_key)``, in one transaction per parsed page, holding the seq
lock (``db.lock_seq``) so that commit order is seq order:

- **new** → insert (a fresh ``seq``, ``revision`` 1, ``backfill`` per the first-contact guard);
- **same content hash** → nothing is written to ``entries`` (only ``seen_keys.last_seen_at``);
- **changed** → ``revision + 1`` and a new ``seq`` via ``UPDATE … SET seq = DEFAULT`` (an identity
  column takes its next value on ``DEFAULT``), so the row moves to the end of the stream and the
  consumer sees the new revision exactly once;
- **purged but remembered** (``seen_keys`` has the key, ``entries`` no longer has the row): the same
  hash is a no-op — the 400-day memory is what stops a deep feed (MMWR back to 2019) or an undated
  list from coming back as new a month after the purge (review finding 13 #23); a changed hash
  re-delivers with the revision after the last one delivered.

A revision re-arms text enrichment when the platform had asked for the text: content changed, so
the abstract may have too.

An entry that arrives with its own full text (contract 1.5.0: an X post, a WeChat article the paid API returned) has it
written into ``entry_texts`` in the same transaction and is ``available`` at once: nothing is left to enrich, so ``/text``
answers the post without a round trip and the enrichment worker never fetches its page.

``redeliver`` is the one revision without a content change: a text that arrives after the platform was answered
``unavailable`` for it (the WeChat texts recovered by ``python -m knowledge_plugin wechat-bodies --apply``). The platform
asks ``/text`` again when it sees a new revision of an entry (contract, ``getEntryText``) and would not otherwise.
``fill_post`` is the same revision for a social post stored short of itself: the post's whole text, or its pictures, arrive
after the entry was delivered with an excerpt (the six Chinese platforms' posts before 2026-10-31), and are written in with it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta

from psycopg import AsyncConnection
from psycopg.types.json import Jsonb

from . import policy, text_policy
from .db import lock_seq
from .model import (ENRICHMENT_TYPES, FETCHED_FROM, NEUTRAL_DETAILS, OPEN_ACCESS, TEXT_KINDS, TRIAL_FACT_TYPES,
                    EntryTextResult)
from .normalize import Prepared, clean_body, clean_media, clean_text, cut, is_backfill, key_sha256, resolve_dates

ENTRY_COLUMNS = (
    "seq, entry_id, source_id, external_key, identity_key, url, canonical_url, doi, pmid, registry_ids, title, "
    "summary, lang, lane_hint, published_at, date_precision, first_seen_at, content_sha256, revision, backfill, "
    "defects, facts, text_status, text_requested_at, delivered_at, channel, platform, author, media, quoted, metrics"
)


def _json(value):
    return Jsonb(value) if value is not None else None


def _body_columns(item: Prepared) -> tuple[str, str | None, str | None]:
    """(text_kind, body_text, body_excerpt) of the text an entry arrived with: a full text is also its own excerpt (its
    head, at most 20,000 characters), so a reader of the excerpt alone sees the post; a part is an excerpt only."""
    if item.body_kind == "excerpt":
        return "excerpt", None, cut(item.body_text, 20_000)
    return "full", item.body_text, cut(item.body_text, 20_000)


@dataclass
class StoreResult:
    seen: int = 0
    inserted: int = 0          # new, delivered as new
    backfilled: int = 0        # new, delivered with backfill=true (first contact, older than 7 days)
    revised: int = 0
    unchanged: int = 0
    resurrected: int = 0       # purged rows re-delivered because their content changed
    dated: int = 0             # entries whose adapter gave a date (drift: "all dates empty")

    @property
    def new(self) -> int:
        return self.inserted + self.resurrected

    def add(self, other: "StoreResult") -> None:
        for name in ("seen", "inserted", "backfilled", "revised", "unchanged", "resurrected", "dated"):
            setattr(self, name, getattr(self, name) + getattr(other, name))


async def store_entries(conn: AsyncConnection, source_id: str, batch: list[Prepared], *, now: datetime,
                        first_contact: bool) -> StoreResult:
    """Upsert one page of prepared entries of one source (see module docstring)."""
    result = StoreResult()
    unique: dict[str, Prepared] = {}
    for item in batch:
        unique.setdefault(item.external_key, item)
    items = list(unique.values())
    result.seen = len(items)
    result.dated = sum(1 for item in items if item.raw_published_at is not None)
    if not items:
        return result
    async with conn.transaction():
        await lock_seq(conn)
        rows = await (await conn.execute(
            """SELECT external_key, content_sha256, revision, first_seen_at, text_requested_at, text_status
                 FROM evimed_knowledge.entries
                WHERE source_id = %s AND external_key = ANY(%s) FOR UPDATE""",
            (source_id, [i.external_key for i in items]),
        )).fetchall()
        existing = {row["external_key"]: row for row in rows}
        memory_rows = await (await conn.execute(
            """SELECT key_sha256, content_sha256, revision, first_seen_at FROM evimed_knowledge.seen_keys
                WHERE source_id = %s AND key_sha256 = ANY(%s)""",
            (source_id, [i.key_sha256 for i in items]),
        )).fetchall()
        memory = {row["key_sha256"]: row for row in memory_rows}
        seen_rows: list[tuple] = []
        for item in items:
            current = existing.get(item.external_key)
            if current is not None:
                if current["content_sha256"] == item.content_sha256:
                    result.unchanged += 1
                    seen_rows.append((source_id, item.key_sha256, item.content_sha256, current["first_seen_at"], now, current["revision"]))
                    continue
                published, precision, date_defects = resolve_dates(item, current["first_seen_at"])
                rearm = (not item.body_text and current["text_requested_at"] is not None
                         and current["text_status"] in ("available", "unavailable", "pending"))
                await conn.execute(
                    """UPDATE evimed_knowledge.entries SET seq = DEFAULT, revision = revision + 1, identity_key = %s,
                              url = %s, canonical_url = %s, doi = %s, pmid = %s, registry_ids = %s, title = %s,
                              summary = %s, lang = %s, lane_hint = %s, published_at = %s, date_precision = %s,
                              content_sha256 = %s, defects = %s, facts = %s, delivered_at = %s,
                              text_status = CASE WHEN %s THEN 'available' WHEN %s THEN 'pending' ELSE text_status END,
                              channel = %s, platform = %s, author = %s, media = %s, quoted = %s, metrics = %s
                        WHERE source_id = %s AND external_key = %s""",
                    (item.identity_key, item.url, item.canonical_url, item.doi, item.pmid, item.registry_ids, item.title,
                     item.summary, item.language, item.lane_hint, published, precision, item.content_sha256,
                     item.defects + date_defects, Jsonb(item.facts), now, bool(item.body_text), rearm, item.channel,
                     item.platform, _json(item.author), Jsonb(item.media), _json(item.quoted), _json(item.metrics),
                     source_id, item.external_key),
                )
                if item.body_text:
                    await _store_body(conn, item, current["revision"] + 1, now)
                if rearm:
                    await conn.execute(
                        """INSERT INTO evimed_knowledge.entry_texts (entry_id, revision, next_attempt_at)
                           VALUES (%s, %s, %s)
                           ON CONFLICT (entry_id) DO UPDATE SET next_attempt_at = EXCLUDED.next_attempt_at, attempts = 0""",
                        (item.entry_id, current["revision"] + 1, now),
                    )
                result.revised += 1
                seen_rows.append((source_id, item.key_sha256, item.content_sha256, current["first_seen_at"], now, current["revision"] + 1))
                continue
            remembered = memory.get(item.key_sha256)
            if remembered is not None and remembered["content_sha256"] == item.content_sha256:
                result.unchanged += 1
                seen_rows.append((source_id, item.key_sha256, item.content_sha256, remembered["first_seen_at"], now, remembered["revision"]))
                continue
            first_seen = remembered["first_seen_at"] if remembered is not None else now
            revision = remembered["revision"] + 1 if remembered is not None else 1
            backfill = False if remembered is not None else is_backfill(item, now, first_contact)
            published, precision, date_defects = resolve_dates(item, first_seen)
            await conn.execute(
                """INSERT INTO evimed_knowledge.entries
                     (entry_id, source_id, external_key, identity_key, url, canonical_url, doi, pmid, registry_ids,
                      title, summary, lang, lane_hint, published_at, date_precision, first_seen_at, content_sha256,
                      revision, backfill, defects, facts, delivered_at, text_status, channel, platform, author, media,
                      quoted, metrics)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                           %s, %s, %s, %s, %s, %s)""",
                (item.entry_id, source_id, item.external_key, item.identity_key, item.url, item.canonical_url, item.doi,
                 item.pmid, item.registry_ids, item.title, item.summary, item.language, item.lane_hint, published,
                 precision, first_seen, item.content_sha256, revision, backfill, item.defects + date_defects,
                 Jsonb(item.facts), now, "available" if item.body_text else "none", item.channel, item.platform,
                 _json(item.author), Jsonb(item.media), _json(item.quoted), _json(item.metrics)),
            )
            if item.body_text:
                await _store_body(conn, item, revision, now)
            if remembered is not None:
                result.resurrected += 1
            elif backfill:
                result.backfilled += 1
            else:
                result.inserted += 1
            seen_rows.append((source_id, item.key_sha256, item.content_sha256, first_seen, now, revision))
        async with conn.cursor() as cur:
            await cur.executemany(
                """INSERT INTO evimed_knowledge.seen_keys (source_id, key_sha256, content_sha256, first_seen_at, last_seen_at, revision)
                   VALUES (%s, %s, %s, %s, %s, %s)
                   ON CONFLICT (source_id, key_sha256) DO UPDATE SET content_sha256 = EXCLUDED.content_sha256,
                     last_seen_at = EXCLUDED.last_seen_at,
                     revision = greatest(evimed_knowledge.seen_keys.revision, EXCLUDED.revision)""",
                seen_rows,
            )
    return result


async def _store_body(conn: AsyncConnection, item: Prepared, revision: int, now: datetime) -> None:
    """The full text an entry arrived with, as its text (module docstring)."""
    await conn.execute(
        """INSERT INTO evimed_knowledge.entry_texts
             (entry_id, revision, text_kind, body_text, body_excerpt, fetched_from, fetched_at)
           VALUES (%s, %s, %s, %s, %s, %s, %s)
           ON CONFLICT (entry_id) DO UPDATE SET revision = EXCLUDED.revision, text_kind = EXCLUDED.text_kind,
             body_text = EXCLUDED.body_text, body_excerpt = EXCLUDED.body_excerpt, fetched_from = EXCLUDED.fetched_from,
             fetched_at = EXCLUDED.fetched_at, next_attempt_at = NULL, last_error = NULL""",
        (item.entry_id, revision, *_body_columns(item), item.body_from, now),
    )


async def redeliver(conn: AsyncConnection, entry_id: str, now: datetime) -> int | None:
    """Deliver an entry again as its next revision, its content unchanged (module docstring); returns the revision, or
    ``None`` when the entry is gone. Holds the seq lock for the caller's transaction, so commit order stays seq order."""
    async with conn.transaction():
        await lock_seq(conn)
        row = await (await conn.execute(
            """UPDATE evimed_knowledge.entries SET seq = DEFAULT, revision = revision + 1, delivered_at = %s
                WHERE entry_id = %s RETURNING source_id, external_key, revision""", (now, entry_id))).fetchone()
        if row is None:
            return None
        await conn.execute("UPDATE evimed_knowledge.entry_texts SET revision = %s WHERE entry_id = %s",
                           (row["revision"], entry_id))
        await conn.execute(
            """UPDATE evimed_knowledge.seen_keys SET revision = greatest(revision, %s)
                WHERE source_id = %s AND key_sha256 = %s""",
            (row["revision"], row["source_id"], key_sha256(row["external_key"])))
    return int(row["revision"])


async def fill_post(conn: AsyncConnection, entry_id: str, *, body: str | None = None, media: list | None = None,
                    fetched_from: str = "social", now: datetime) -> int | None:
    """Write a social post's whole text (``body``, already cleaned) and/or its stored pictures (``media``, contract items)
    into the entry it was delivered as, and deliver the entry again as its next revision; returns the revision, or ``None``
    when the entry is gone. A text is a full text (its head is its own excerpt) and the entry is ``available``; the stored
    excerpt, pictures and counts are otherwise left as they were. The caller's transaction holds the seq lock first."""
    async with conn.transaction():
        await lock_seq(conn)
        if body:
            await conn.execute(
                """INSERT INTO evimed_knowledge.entry_texts (entry_id, revision, text_kind, body_text, body_excerpt, fetched_from, fetched_at)
                   SELECT entry_id, revision, 'full', %s, %s, %s, %s FROM evimed_knowledge.entries WHERE entry_id = %s
                   ON CONFLICT (entry_id) DO UPDATE SET text_kind = 'full', body_text = EXCLUDED.body_text,
                     body_excerpt = EXCLUDED.body_excerpt, fetched_from = EXCLUDED.fetched_from, fetched_at = EXCLUDED.fetched_at,
                     next_attempt_at = NULL, last_error = NULL""",
                (body, cut(body, 20_000), fetched_from, now, entry_id))
            await conn.execute("UPDATE evimed_knowledge.entries SET text_status = 'available' WHERE entry_id = %s", (entry_id,))
        if media:
            await conn.execute("UPDATE evimed_knowledge.entries SET media = %s WHERE entry_id = %s", (Jsonb(media), entry_id))
        return await redeliver(conn, entry_id, now)


# ------------------------------------------------------------------------------------ fetch log

async def insert_fetch(conn: AsyncConnection, *, source_id: str, fetched_at: datetime, egress: str, host: str | None,
                       http_status: int | None, outcome: str, bytes_: int, duration_ms: int, content_sha256: str | None,
                       entries_seen: int, entries_new: int, error_detail: str | None, requests: int) -> None:
    await conn.execute(
        """INSERT INTO evimed_knowledge.fetches (source_id, fetched_at, egress, host, http_status, outcome, bytes,
                  duration_ms, content_sha256, entries_seen, entries_new, error_detail, requests)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (source_id, fetched_at, egress, host, http_status, outcome, max(0, bytes_), max(0, duration_ms), content_sha256,
         entries_seen, entries_new, (error_detail or None) and error_detail[:500], max(1, requests)),
    )


# The polls a source's health counts: not the ones the plugin declined itself — its budget
# (``host-budget``) or an exit or key this deployment lacks (``blocked`` with a neutral detail).
_COUNTED_POLLS = ("outcome <> 'host-budget' "
                  "AND NOT (outcome = 'blocked' AND coalesce(error_detail, '') = ANY(%(neutral)s))")


async def reliability_24h(conn: AsyncConnection, source_id: str, now: datetime) -> tuple[int, int]:
    """(successful polls, failure episodes) of one source over the last 24 h (``policy.reliability``)."""
    rows = await (await conn.execute(
        "SELECT outcome FROM evimed_knowledge.fetches WHERE source_id = %(id)s AND fetched_at > %(since)s AND "
        + _COUNTED_POLLS + " ORDER BY fetched_at, id",
        {"id": source_id, "since": now - timedelta(hours=24), "neutral": sorted(NEUTRAL_DETAILS)},
    )).fetchall()
    return policy.reliability(row["outcome"] for row in rows)


async def reliability_24h_all(conn: AsyncConnection, now: datetime) -> dict[str, tuple[int, int]]:
    """``reliability_24h`` of every source polled in the last 24 h, in one read (the hourly re-check)."""
    rows = await (await conn.execute(
        "SELECT source_id, outcome FROM evimed_knowledge.fetches WHERE fetched_at > %(since)s AND "
        + _COUNTED_POLLS + " ORDER BY source_id, fetched_at, id",
        {"since": now - timedelta(hours=24), "neutral": sorted(NEUTRAL_DETAILS)},
    )).fetchall()
    outcomes: dict[str, list[str]] = {}
    for row in rows:
        outcomes.setdefault(row["source_id"], []).append(row["outcome"])
    return {source_id: policy.reliability(values) for source_id, values in outcomes.items()}


_PAGE_FAILED = "(coalesce(starts_with(t.last_error, 'page_') AND strpos(t.last_error, 'feed_text') = 0, false))"
_PAGE_READ = f"(t.fetched_from = 'page' OR {_PAGE_FAILED})"


async def text_outcomes(conn: AsyncConnection, source_id: str) -> list[bool]:
    """The page reads of one source's entries, newest entry first (at most ``policy.TEXT_WINDOW``): ``True`` for a read
    that failed (``policy.text_failing``). A read that failed is an entry whose last attempt ended in a ``page_…`` note
    and has no feed text to fall back on; one that read is an entry whose text came from its page. An entry that never
    asked its page (a record, an article chain, a feed's own text) is neither."""
    rows = await (await conn.execute(
        f"""SELECT {_PAGE_FAILED} AS failed
              FROM evimed_knowledge.entries e JOIN evimed_knowledge.entry_texts t USING (entry_id)
             WHERE e.source_id = %s AND t.attempts > 0 AND {_PAGE_READ}
             ORDER BY e.seq DESC LIMIT %s""",
        (source_id, policy.TEXT_WINDOW))).fetchall()
    return [bool(row["failed"]) for row in rows]


async def text_outcomes_all(conn: AsyncConnection) -> dict[str, list[bool]]:
    """``text_outcomes`` of every source that has any, in one read (the hourly re-check)."""
    rows = await (await conn.execute(
        f"""SELECT source_id, failed FROM (
              SELECT e.source_id, {_PAGE_FAILED} AS failed,
                     row_number() OVER (PARTITION BY e.source_id ORDER BY e.seq DESC) AS n
                FROM evimed_knowledge.entries e JOIN evimed_knowledge.entry_texts t USING (entry_id)
               WHERE t.attempts > 0 AND {_PAGE_READ}) x
             WHERE n <= %s ORDER BY source_id, n""",
        (policy.TEXT_WINDOW,))).fetchall()
    outcomes: dict[str, list[bool]] = {}
    for row in rows:
        outcomes.setdefault(row["source_id"], []).append(bool(row["failed"]))
    return outcomes


# ------------------------------------------------------------------------------------ texts

TEXT_HORIZON = timedelta(days=14)     # the enrichment rule's (``enrich.TEXT_HORIZON``): PubMed's late indexing
TEXT_REFRESH_GRACE = timedelta(days=1)
_COUNTRY = re.compile(r"^[A-Z]{2}$")
TEXT_RETRY_DEFAULT_S = 6 * 3600
TEXT_RETRY_MIN_S = 15 * 60
TEXT_RETRY_MAX_S = 24 * 3600      # a top journal's paper older than a week is asked daily (``text_policy.retry_delay_s``)


def text_deadline(job: dict, now: datetime) -> datetime:
    """When enrichment stops retrying: fourteen days after the entry was first seen (plan 10.3.4 — the
    same clock the readers' own rule uses; five until 2026-10-22), or a day after an operator's refresh of an older
    entry. A top journal's research paper waits twenty-one days (``text_policy``)."""
    first_seen = job.get("first_seen_at") or now
    requested = job.get("text_requested_at") or now
    return max(first_seen + text_policy.horizon(job, TEXT_HORIZON), requested + TEXT_REFRESH_GRACE)


async def entry_row(conn: AsyncConnection, entry_id: str) -> dict | None:
    return await (await conn.execute(
        f"SELECT {ENTRY_COLUMNS} FROM evimed_knowledge.entries WHERE entry_id = %s", (entry_id,)
    )).fetchone()


async def text_row(conn: AsyncConnection, entry_id: str) -> dict | None:
    return await (await conn.execute(
        """SELECT entry_id, revision, text_kind, abstract, body_excerpt, body_text, fetched_from, fetched_at, attempts,
                  next_attempt_at, enrichment, last_error FROM evimed_knowledge.entry_texts WHERE entry_id = %s""",
        (entry_id,),
    )).fetchone()


async def schedule_text(conn: AsyncConnection, entry_id: str, revision: int, now: datetime, *, reset: bool) -> datetime:
    """Queue enrichment for an entry now; ``reset`` clears the attempt count (operator refresh)."""
    await conn.execute(
        """INSERT INTO evimed_knowledge.entry_texts (entry_id, revision, next_attempt_at) VALUES (%s, %s, %s)
           ON CONFLICT (entry_id) DO UPDATE SET next_attempt_at = least(coalesce(evimed_knowledge.entry_texts.next_attempt_at, EXCLUDED.next_attempt_at), EXCLUDED.next_attempt_at),
             attempts = CASE WHEN %s THEN 0 ELSE evimed_knowledge.entry_texts.attempts END""",
        (entry_id, revision, now, reset),
    )
    await conn.execute(
        """UPDATE evimed_knowledge.entries SET text_status = 'pending',
                  text_requested_at = CASE WHEN %s THEN %s ELSE coalesce(text_requested_at, %s) END
            WHERE entry_id = %s""",
        (reset, now, now, entry_id),
    )
    return now


async def claim_texts(conn: AsyncConnection, limit: int, now: datetime, lease_s: int) -> list[dict]:
    """Take up to ``limit`` due enrichment jobs; the lease is a pushed-back ``next_attempt_at``. A due journal entry
    whose text is there but provisional (``enrich``: a feed's teaser, a standfirst) is a job too, marked ``upgrade``."""
    async with conn.transaction():
        rows = await (await conn.execute(
            """WITH due AS (
                 SELECT t.entry_id FROM evimed_knowledge.entry_texts t
                   JOIN evimed_knowledge.entries e ON e.entry_id = t.entry_id
                   JOIN evimed_knowledge.sources s ON s.id = e.source_id
                  WHERE (e.text_status = 'pending'
                         OR (e.text_status = 'available' AND (e.doi IS NOT NULL OR e.pmid IS NOT NULL)))
                    AND t.next_attempt_at <= %s
                  ORDER BY (s.source_type = 'journal' AND s.authority >= %s) DESC, t.next_attempt_at LIMIT %s FOR UPDATE OF t SKIP LOCKED)
               UPDATE evimed_knowledge.entry_texts t SET next_attempt_at = %s
                 FROM due WHERE t.entry_id = due.entry_id
               RETURNING t.entry_id, t.attempts, t.paid_attempts""",
            (now, text_policy.MIN_AUTHORITY, limit, now + timedelta(seconds=lease_s)),
        )).fetchall()
    jobs = []
    for row in rows:
        joined = await (await conn.execute(
            f"""SELECT {', '.join('e.' + c.strip() for c in ENTRY_COLUMNS.split(','))},
                       s.access AS source_access, s.egress AS source_egress, s.source_type AS source_type,
                       s.config AS source_config, s.authority AS source_authority,
                       (SELECT t.enrichment->'publication_types' FROM evimed_knowledge.entry_texts t
                         WHERE t.entry_id = e.entry_id) AS known_publication_types
                  FROM evimed_knowledge.entries e JOIN evimed_knowledge.sources s ON s.id = e.source_id
                 WHERE e.entry_id = %s""",
            (row["entry_id"],),
        )).fetchone()
        if joined:
            joined["attempts"] = row["attempts"]
            joined["paid_attempts"] = row["paid_attempts"]
            joined["upgrade"] = joined.get("text_status") == "available"
            jobs.append(joined)
    return jobs


def whitelist_enrichment(enrichment: dict | None) -> dict:
    """Contract rule 4 for ``EntryText.enrichment``: known keys, right types, bounded sizes."""
    kept: dict = {}
    for key, value in (enrichment or {}).items():
        expected = ENRICHMENT_TYPES.get(key)
        if expected is None or value is None:
            continue
        if key == "affiliation_countries":
            codes = [v.strip().upper() for v in value if isinstance(v, str)] if isinstance(value, list) else []
            codes = list(dict.fromkeys(c for c in codes if _COUNTRY.match(c)))
            if codes:
                kept[key] = codes[:50]
        elif expected is list and isinstance(value, list):
            items = [cut(clean_text(v), 200) for v in value if isinstance(v, str) and clean_text(v)]
            if items:
                kept[key] = items[:50]
        elif expected is str and isinstance(value, str) and clean_text(value):
            text = cut(clean_text(value), 2000)
            if key == "open_access" and text not in OPEN_ACCESS:
                continue
            if key == "oa_pdf_url" and not text.startswith(("http://", "https://")):
                continue
            kept[key] = text
        elif expected is float and isinstance(value, (int, float)) and not isinstance(value, bool):
            kept[key] = float(value)
        elif expected is dict and isinstance(value, dict):
            facts = {}
            for fact, fact_type in TRIAL_FACT_TYPES.items():
                item = value.get(fact)
                if fact_type is int and isinstance(item, int) and not isinstance(item, bool):
                    facts[fact] = item
                elif fact_type is str and isinstance(item, str) and clean_text(item):
                    facts[fact] = cut(clean_text(item), 200)
            if facts:
                kept[key] = facts
    return kept


async def save_text_result(conn: AsyncConnection, job: dict, result: EntryTextResult, now: datetime, *,
                           redeliver_media: bool = True) -> str:
    """Store an enrichment outcome; returns the entry's new text status."""
    attempts = int(job.get("attempts") or 0) + 1
    status = result.status if result.status in ("available", "pending", "unavailable") else "pending"
    if status == "pending" and now >= text_deadline(job, now):
        status = "unavailable"
    enrichment = whitelist_enrichment(result.enrichment)
    # Paragraphs kept (2026-10-22): ``clean_text`` folded every newline, so 5,408 of 7,968 page excerpts and every
    # abstract's sections reached the reader as one block.
    abstract = clean_body(result.abstract, 20_000) if result.abstract else None
    excerpt = clean_body(result.body_excerpt, 20_000) if result.body_excerpt else None
    body = clean_body(result.body_text)
    kind = result.text_kind if result.text_kind in TEXT_KINDS else "none"
    source = result.fetched_from if result.fetched_from in FETCHED_FROM else None
    if status == "pending":
        delay = result.retry_after_s or TEXT_RETRY_DEFAULT_S
        next_attempt = now + timedelta(seconds=min(max(delay, TEXT_RETRY_MIN_S), TEXT_RETRY_MAX_S))
    elif status == "available" and result.retry_after_s:
        # A provisional text, asked again for an index's abstract until the horizon (``enrich``: the upgrade).
        next_attempt = now + timedelta(seconds=min(max(result.retry_after_s, TEXT_RETRY_MIN_S), TEXT_RETRY_MAX_S))
        next_attempt = next_attempt if next_attempt < text_deadline(job, now) else None
    else:
        next_attempt = None
    media = clean_media(result.media)
    async with conn.transaction():
        # Take the stream lock before row locks, as every revision writer does. Images arriving with /text or /refresh
        # belong to Entry.media and need a new seq so the platform sees them without any public contract change.
        changed_media = None
        if media:
            await lock_seq(conn)
            current = await (await conn.execute(
                "SELECT media FROM evimed_knowledge.entries WHERE entry_id = %s FOR UPDATE", (job["entry_id"],))).fetchone()
            if current:
                merged = clean_media(list(current["media"] or []) + media)
                if merged != current["media"]:
                    changed_media = merged
        await conn.execute(
            """UPDATE evimed_knowledge.entry_texts SET revision = %s, attempts = %s, next_attempt_at = %s,
                      text_kind = CASE WHEN %s THEN %s ELSE text_kind END,
                      abstract = coalesce(%s, abstract), body_excerpt = coalesce(%s, body_excerpt),
                      body_text = coalesce(%s, body_text),
                      fetched_from = coalesce(%s, fetched_from), fetched_at = coalesce(%s, fetched_at),
                      enrichment = enrichment || %s, last_error = %s
                WHERE entry_id = %s""",
            (job["revision"], min(attempts, 32767), next_attempt, kind != "none", kind, abstract, excerpt, body, source,
             result.fetched_at or (now if status == "available" else None), Jsonb(enrichment),
             ",".join(result.notes)[:200] or None, job["entry_id"]),
        )
        await conn.execute("UPDATE evimed_knowledge.entries SET text_status = %s WHERE entry_id = %s", (status, job["entry_id"]))
        if changed_media is not None:
            await conn.execute("UPDATE evimed_knowledge.entries SET media = %s WHERE entry_id = %s",
                               (Jsonb(changed_media), job["entry_id"]))
            if redeliver_media:
                await redeliver(conn, job["entry_id"], now)
    return status


async def reopen_top_journal_texts(conn: AsyncConnection, now: datetime, *, limit: int = 500) -> int:
    """Ask again the top journals' papers the 14-day rule gave up on (c3-primary, 2026-10-25): an entry that ended
    ``unavailable`` on ``text_horizon_passed`` and is still inside the longer horizon (``text_policy``) goes back to
    ``pending`` and is due at once, once — its next ending carries the note again but is past the longer horizon, so the
    sweep does not take it again. Not one PubMed typed as something with no abstract, nor one whose PubMed record is final.
    Returns how many were reopened."""
    rows = await (await conn.execute(
        """WITH due AS (
             SELECT e.entry_id FROM evimed_knowledge.entries e
               JOIN evimed_knowledge.entry_texts t ON t.entry_id = e.entry_id
               JOIN evimed_knowledge.sources s ON s.id = e.source_id
              WHERE e.text_status = 'unavailable' AND s.source_type = 'journal' AND s.authority >= %(authority)s
                AND (e.doi IS NOT NULL OR e.pmid IS NOT NULL)
                AND e.first_seen_at > %(since)s AND e.first_seen_at <= %(until)s
                AND t.last_error LIKE %(ended)s AND t.last_error NOT LIKE %(complete)s
                AND t.abstract IS NULL AND t.body_text IS NULL AND t.body_excerpt IS NULL
                AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(t.enrichment->'publication_types', '[]'::jsonb)) x
                                 WHERE lower(x) = ANY(%(types)s))
              ORDER BY e.first_seen_at DESC LIMIT %(limit)s FOR UPDATE OF t, e SKIP LOCKED)
           UPDATE evimed_knowledge.entry_texts t SET next_attempt_at = %(now)s
             FROM due WHERE t.entry_id = due.entry_id RETURNING t.entry_id""",
        {"authority": text_policy.MIN_AUTHORITY, "since": now - text_policy.EXTENDED_HORIZON, "until": now - TEXT_HORIZON,
         "ended": "%text_horizon_passed%", "complete": "%pubmed_record_complete%",
         "types": sorted(text_policy.NON_RESEARCH_TYPES), "limit": limit, "now": now},
    )).fetchall()
    ids = [row["entry_id"] for row in rows]
    if ids:
        await conn.execute("UPDATE evimed_knowledge.entries SET text_status = 'pending' WHERE entry_id = ANY(%s)", (ids,))
    return len(ids)


async def text_failure(conn: AsyncConnection, job: dict, code: str, now: datetime, *, retry_s: int = 3600) -> str:
    """An enrichment attempt that raised or had no enricher: retry later, give up after ``TEXT_HORIZON``."""
    status = "unavailable" if now >= text_deadline(job, now) else "pending"
    async with conn.transaction():
        await conn.execute(
            """UPDATE evimed_knowledge.entry_texts SET attempts = least(attempts + 1, 32767), last_error = %s,
                      next_attempt_at = %s WHERE entry_id = %s""",
            (code[:200], None if status == "unavailable" else now + timedelta(seconds=retry_s), job["entry_id"]),
        )
        await conn.execute("UPDATE evimed_knowledge.entries SET text_status = %s WHERE entry_id = %s", (status, job["entry_id"]))
    return status
