"""The social collector: one loop beside the scheduler that reads X, WeChat and the six platforms (see the package).

Each tick (a minute) runs the three adapters in turn, each guarded on its own — one failing never stops the others —,
and once an hour the upkeep: the media store's eviction, the ledger's 30-day retention.

Every read of a source ends the way a scheduler poll does: one row in the fetch log (``ok`` or ``empty`` for a read,
``host-budget`` for a call the plugin itself declined — a daily cap, a paused provider —, the failure's outcome
otherwise), and the source's state updated in the same transaction — next read, last success, the failure streak and
health by the same rule (``policy.health_state``) — so ``/v1/sources`` and the hourly health re-check see these sources
like any other. A post already stored is not bought again: posts are matched against the stream by their key before an
article or body is fetched. A missing WeChat cover may use the same post-history record's supplied URL through the
leased media queue, without another provider call.

A WeChat article's text that was not bought with the post is bought when the platform asks ``/text`` for it
(``wechat_text``, called by the scheduler's text worker instead of the page reader; ``wechat`` module docstring, Bodies).
Both paths share one bound: five body calls failing in a row pause every body purchase for an hour.
"""

from __future__ import annotations

import asyncio
import logging
from collections import Counter
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from psycopg.types.json import Jsonb

from .. import policy
from ..db import meta_get, meta_set
from ..model import SUCCESS_OUTCOMES, EntryTextResult
from ..normalize import Rejected, entry_id_for, key_sha256, prepare
from ..registry import source_from_row
from ..store import StoreResult, insert_fetch, reliability_24h, store_entries
from . import crawl as crawl_mod
from . import cut_posts
from . import wechat as wechat_mod
from . import x as x_mod
from .media import MediaStore
from .providers import (ARTICLE_DETAIL_CNY, DAJIALA_HOST, SOCIALDATA_HOST, CrawlClient, DajialaClient, History,
                        ProviderError, SocialDataClient)
from .spend import DAJIALA, SOCIALDATA, ProviderLedger, SpendCapReached, day_window

log = logging.getLogger("knowledge_plugin.social")

UPKEEP_EVERY = timedelta(hours=1)
WECHAT_PER_TICK = 6
REFUSED_PAUSE = timedelta(hours=1)
RATE_LIMITED_WAIT = timedelta(minutes=5)


class WechatLeaseLost(Exception):
    """This read no longer owns the source; its state must not be committed."""


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class SocialCollector:
    def __init__(self, settings, pool, fetcher, *, clock=_utcnow, crawl_transport=None) -> None:
        self._settings = settings
        self._pool = pool
        self._clock = clock
        self.ledger = ProviderLedger(pool, clock)
        self.media = MediaStore(settings, pool, fetcher=fetcher, clock=clock)
        self.socialdata = SocialDataClient(fetcher, self.ledger, settings, clock)
        self.dajiala = DajialaClient(fetcher, self.ledger, settings, clock)
        self.crawler = CrawlClient(self.ledger, settings, clock, transport=crawl_transport)
        self.watch = crawl_mod.load_watch_list(settings.social_registry())
        self.paused: dict[str, datetime] = {}
        self.wechat_bodies_per_read = wechat_mod.MAX_BODIES_PER_READ
        self.body_failures = 0                  # body calls failing in a row (wechat.BODY_STREAK)
        self.bodies_paused_until: datetime | None = None
        self._last_upkeep: datetime | None = None
        self.counters: Counter = Counter()
        self.last_error: str | None = None
        self.last_error_at: datetime | None = None

    # ------------------------------------------------------------------ the loop

    async def tick(self) -> dict:
        now = self._clock()
        report: dict = {}
        for name, step in (("x", self.run_x), ("wechat", self.run_wechat), ("crawl", self.run_crawl),
                           ("upkeep", self.upkeep)):
            try:
                report[name] = await step(now)
            except Exception as error:   # one adapter failing never stops the others; the error is named
                self.last_error, self.last_error_at = f"{name}:{type(error).__name__}", self._clock()
                log.exception("social %s step failed", name)
                report[name] = {"error": type(error).__name__}
        return report

    def _paused(self, provider: str, now: datetime) -> bool:
        until = self.paused.get(provider)
        return until is not None and now < until

    async def _rows(self, access: str) -> list[dict]:
        async with self._pool.connection() as conn:
            return await (await conn.execute(
                """SELECT * FROM evimed_knowledge.sources
                    WHERE access = %s AND enabled AND operator_enabled IS DISTINCT FROM false AND retired_at IS NULL
                    ORDER BY id""", (access,))).fetchall()

    async def _known(self, source_id: str, keys: list[str]) -> set[str]:
        """The keys of a source's posts already in the stream or in its 400-day memory."""
        keys = [key for key in keys if key]
        if not keys:
            return set()
        hashes = {key_sha256(key): key for key in keys}
        async with self._pool.connection() as conn:
            stored = await (await conn.execute(
                "SELECT external_key FROM evimed_knowledge.entries WHERE source_id = %s AND external_key = ANY(%s)",
                (source_id, keys))).fetchall()
            seen = await (await conn.execute(
                "SELECT key_sha256 FROM evimed_knowledge.seen_keys WHERE source_id = %s AND key_sha256 = ANY(%s)",
                (source_id, list(hashes)))).fetchall()
        return {row["external_key"] for row in stored} | {hashes[row["key_sha256"]] for row in seen}

    async def _store(self, row: dict, entries: list, now: datetime) -> StoreResult:
        source = source_from_row(row)
        prepared = []
        for entry in entries:
            if entry is None:
                continue
            try:
                prepared.append(prepare(entry, source))
            except Rejected as reason:
                self.counters[f"rejected:{reason.code}"] += 1
        if not prepared:
            return StoreResult()
        async with self._pool.connection() as conn:
            if row.get("access") != "dajiala":
                return await store_entries(conn, source.id, prepared, now=now, first_contact=row["first_contact_at"] is None)
            async with conn.transaction():
                await self._assert_wechat_lease(conn, row)
                return await store_entries(conn, source.id, prepared, now=now, first_contact=row["first_contact_at"] is None)

    async def _assert_wechat_lease(self, conn, row: dict) -> None:
        if row.get("access") != "dajiala":
            return
        owner = row.get("lease_owner")
        if not owner:
            raise WechatLeaseLost()
        held = await (await conn.execute(
            """SELECT id FROM evimed_knowledge.sources WHERE id = %s AND lease_owner = %s
                 AND lease_until > %s FOR NO KEY UPDATE""", (row["id"], owner, self._clock()))).fetchone()
        if held is None:
            raise WechatLeaseLost()

    async def _finish(self, row: dict, now: datetime, *, outcome: str, next_at: datetime, host: str | None,
                      result: StoreResult | None = None, detail: str | None = None, cursor: dict | None = None,
                      requests: int = 1) -> None:
        """One fetch-log row and the source's state, in one transaction (module docstring)."""
        result = result or StoreResult()
        ok = outcome in SUCCESS_OUTCOMES
        neutral = outcome == "host-budget"
        async with self._pool.connection() as conn:
            async with conn.transaction():
                await self._assert_wechat_lease(conn, row)
                await insert_fetch(conn, source_id=row["id"], fetched_at=now, egress=row["egress"], host=host, http_status=None,
                                   outcome=outcome, bytes_=0, duration_ms=max(0, int((self._clock() - now).total_seconds() * 1000)),
                                   content_sha256=None, entries_seen=result.seen, entries_new=result.new + result.backfilled,
                                   error_detail=detail, requests=max(1, requests))
                if neutral:
                    await conn.execute(
                        """UPDATE evimed_knowledge.sources SET next_poll_at = %s, last_attempt_at = %s, last_error_code = %s,
                                  cursor = coalesce(%s, cursor), updated_at = %s, lease_owner = NULL, lease_until = NULL
                            WHERE id = %s""",
                        (next_at, now, (detail or "")[:100] or None, Jsonb(cursor) if cursor is not None else None, now,
                         row["id"]))
                    return
                failures = 0 if ok else int(row["consecutive_failures"] or 0) + 1
                failing_since = None if ok else (row["failing_since"] or now)
                last_ok = now if ok else row["last_ok_at"]
                successes, episodes = await reliability_24h(conn, row["id"], now)
                health = policy.health_state(enabled=True, last_ok_at=last_ok, failing_since=failing_since, now=now,
                                             successes_24h=successes, failure_episodes_24h=episodes, drifted=False)
                await conn.execute(
                    """UPDATE evimed_knowledge.sources SET next_poll_at = %(next)s, last_attempt_at = %(now)s,
                              last_ok_at = %(last_ok)s,
                              first_contact_at = CASE WHEN %(ok)s THEN coalesce(first_contact_at, %(now)s) ELSE first_contact_at END,
                              last_new_entry_at = CASE WHEN %(new)s > 0 THEN %(now)s ELSE last_new_entry_at END,
                              last_nonempty_at = CASE WHEN %(seen)s > 0 THEN %(now)s ELSE last_nonempty_at END,
                              consecutive_failures = %(failures)s, failing_since = %(failing)s, last_error_code = %(detail)s,
                              cursor = coalesce(%(cursor)s, cursor), health = %(health)s, updated_at = %(now)s,
                              lease_owner = NULL, lease_until = NULL
                        WHERE id = %(id)s""",
                    {"next": next_at, "now": now, "last_ok": last_ok, "ok": ok, "new": result.new, "seen": result.seen,
                     "failures": failures, "failing": failing_since, "detail": (detail or "")[:100] or None,
                     "cursor": Jsonb(cursor) if cursor is not None else None, "health": health, "id": row["id"]})
        self.counters[f"poll:{outcome}"] += 1

    async def _failure_next(self, row: dict, now: datetime, error: ProviderError) -> datetime:
        delay = policy.failure_delay_s(row["poll_floor_s"], int(row["consecutive_failures"] or 0) + 1)
        if error.retry_after_s:
            delay = max(delay, int(error.retry_after_s))
        return now + timedelta(seconds=delay)

    # ------------------------------------------------------------------ X

    async def run_x(self, now: datetime) -> dict:
        if not self.socialdata.configured or self._paused(SOCIALDATA, now):
            return {"skipped": "unconfigured" if not self.socialdata.configured else "paused"}
        shards = x_mod.plan_shards(await self._rows("socialdata"))
        done: Counter = Counter()
        for shard in shards:
            if not any(member["next_poll_at"] <= now for member in shard.members):
                continue
            outcome = await self._x_shard(shard, now)
            done[outcome] += 1
            if outcome in ("capped", "balance"):
                break
        return dict(done)

    async def _x_shard(self, shard: x_mod.Shard, now: datetime) -> str:
        since = min(x_mod.covered_to(member, now) for member in shard.members)
        backlog, stretches = [], set()
        for member in shard.members:
            for stretch in (member["cursor"] or {}).get("backlog") or []:
                marker = f"{stretch.get('query')} {stretch.get('next')}"
                if marker not in stretches:
                    stretches.add(marker)
                    backlog.append(stretch)
        try:
            read = await x_mod.read_search(self.socialdata, shard.query, since, backlog)
        except SpendCapReached as capped:
            for member in shard.members:
                await self._finish(member, now, outcome="host-budget", detail="daily_cap", next_at=capped.retry_at,
                                   host=SOCIALDATA_HOST)
            return "capped"
        except ProviderError as error:
            if error.kind == "balance":
                self.paused[SOCIALDATA] = day_window(now)[1]
                for member in shard.members:
                    await self._finish(member, now, outcome="host-budget", detail="socialdata_balance",
                                       next_at=self.paused[SOCIALDATA], host=SOCIALDATA_HOST)
                return "balance"
            for member in shard.members:
                await self._finish(member, now, outcome="blocked" if error.kind == "refused" else "http-error",
                                   detail=f"socialdata_{error.kind}:{error.detail}"[:100],
                                   next_at=await self._failure_next(member, now, error), host=SOCIALDATA_HOST)
            return "failed"
        requests = read.pages + read.backlog_pages
        detail = f"shard={shard.key} pages={read.pages}" + (" truncated" if read.truncated else "") + (
            f" dropped={read.dropped}" if read.dropped else "")
        for member in shard.members:
            mine = [tweet for tweet in read.tweets if x_mod.written_by(tweet, member)]
            known = await self._known(member["id"], [str(tweet["id_str"]) for tweet in mine])
            entries = [await self._x_entry(tweet, member, now) for tweet in mine if str(tweet["id_str"]) not in known]
            result = await self._store(member, entries, now)
            own = int((member["cursor"] or {}).get("last_tweet_id") or 0)
            newest = max([own] + [int(tweet["id_str"]) for tweet in mine])
            cursor = {**(member["cursor"] or {}), "last_ok_at": now.isoformat(), "backlog": read.backlog}
            if newest:
                cursor["last_tweet_id"] = str(newest)
            await self._finish(member, now, outcome="ok" if mine else "empty", result=result, detail=detail,
                               next_at=now + x_mod.pace(member), cursor=cursor, requests=requests, host=SOCIALDATA_HOST)
        return "ok"

    async def _x_entry(self, tweet: dict, row: dict, now: datetime):
        media = [item for item in [await self.media.ensure(m["url"], kind=m["kind"], alt=m["alt"])
                                   for m in x_mod.tweet_media(tweet)] if item]
        quoted_media = []
        if isinstance(tweet.get("quoted_status"), dict):
            quoted_media = [item for item in [await self.media.ensure(m["url"], kind=m["kind"], alt=m["alt"])
                                              for m in x_mod.tweet_media(tweet["quoted_status"])] if item]
        article = None
        if x_mod.links_article(x_mod.tweet_text(tweet)):
            try:
                found = await self.socialdata.article(str(tweet["id_str"]))
                article = x_mod.article_text(found) if found else None
            except (ProviderError, SpendCapReached) as error:
                self.counters["x_article_unavailable"] += 1
                log.info("x article of %s not read: %s", tweet["id_str"], type(error).__name__)
        return x_mod.build_entry(tweet, row, now=now, media=media, quoted_media=quoted_media, article=article)

    # ------------------------------------------------------------------ WeChat

    async def run_wechat(self, now: datetime) -> dict:
        if not self.dajiala.configured or self._paused(DAJIALA, now):
            return {"skipped": "unconfigured" if not self.dajiala.configured else "paused"}
        due = [row for row in await self._rows("dajiala")
               if row["next_poll_at"] <= now and (row["lease_until"] is None or row["lease_until"] < now)]
        due.sort(key=lambda row: (wechat_mod.priority(row), row["next_poll_at"], row["id"]))
        done: Counter = Counter()
        for row in due[:WECHAT_PER_TICK]:
            leased = await self._lease(row, now)
            if leased is None:
                continue
            outcome = await self._run_leased_wechat(leased, now)
            done[outcome] += 1
            if outcome in ("capped", "balance", "refused", "rate-limited"):
                break
        return dict(done)

    async def _lease(self, row: dict, now: datetime) -> dict | None:
        """Take an account for one read, as the scheduler takes a source it polls. Every way a read ends clears the lease
        (``_finish``); a read the process did not come back from — it was killed inside it — leaves the lease, which the
        next start turns into a failed read with its backoff (``Crawler._recover_dead_leases``) instead of reading the same
        account again at once, after every restart, for ever (2026-10-27)."""
        claim_now = self._clock()
        owner = f"{self._settings.worker_id}:{uuid4().hex}"
        async with self._pool.connection() as conn:
            taken = await (await conn.execute(
                """UPDATE evimed_knowledge.sources SET lease_owner = %s, lease_until = %s
                    WHERE id = %s AND access = 'dajiala' AND enabled
                      AND operator_enabled IS DISTINCT FROM false AND retired_at IS NULL
                      AND next_poll_at <= %s AND (lease_until IS NULL OR lease_until < %s)
                    RETURNING *""",
                (owner, claim_now + timedelta(seconds=self._settings.lease_s), row["id"], now,
                 claim_now))).fetchone()
        return taken

    async def _renew_wechat_lease(self, row: dict) -> bool:
        now = self._clock()
        async with self._pool.connection() as conn:
            updated = await (await conn.execute(
                """UPDATE evimed_knowledge.sources SET lease_until = %s
                    WHERE id = %s AND lease_owner = %s AND lease_until > %s RETURNING id""",
                (now + timedelta(seconds=self._settings.lease_s), row["id"], row["lease_owner"], now))).fetchone()
        return updated is not None

    async def _run_leased_wechat(self, row: dict, now: datetime) -> str:
        work = asyncio.create_task(self._wechat_account(row, now))
        lost = False

        async def renew() -> None:
            nonlocal lost
            while True:
                await asyncio.sleep(max(1.0, min(30.0, self._settings.lease_s / 3)))
                if work.done():
                    return
                try:
                    held = await self._renew_wechat_lease(row)
                except Exception:
                    held = False
                if not held and not work.done():
                    lost = True
                    work.cancel()
                    return

        heartbeat = asyncio.create_task(renew())
        try:
            return await work
        except asyncio.CancelledError:
            if lost:
                return "lease-lost"
            raise
        except WechatLeaseLost:
            return "lease-lost"
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)

    async def _wechat_account(self, row: dict, now: datetime) -> str:
        cursor = dict(row["cursor"] or {})
        resolved = cursor.get("resolved") if isinstance(cursor.get("resolved"), dict) else None
        history = None
        resolved_article = None
        if not resolved:
            outcome, resolved, history, resolved_article = await self.wechat_resolve(row, now)
            if resolved is None:
                return outcome
            cursor = {**cursor, "resolved": resolved}
            cursor.pop("mismatch", None)
        if history is None:              # a resolution by name already read the posts (``wechat`` module docstring)
            try:
                if resolved.get("ghid"):
                    history = await self.dajiala.post_history(ghid=resolved["ghid"])
                else:
                    history = await self.dajiala.post_history(url=wechat_mod.resolvable_link(row))
            except SpendCapReached as capped:
                await self._finish(row, now, outcome="host-budget", detail="daily_cap", next_at=capped.retry_at,
                                   host=DAJIALA_HOST, cursor=cursor)
                return "capped"
            except ProviderError as error:
                return await self._wechat_failed(row, now, error, cursor=cursor)
        nickname = resolved.get("nickname") or history.nickname
        posts = sorted(history.posts, key=lambda post: -(wechat_mod.post_time(post) or now).timestamp())
        known = await self._known(row["id"], [wechat_mod.external_key(post) for post in posts])
        first_contact = row["first_contact_at"] is None
        bodies, buying, entries = 0, True, []
        known_covers = []
        seen_in_history = set()
        for post in posts:
            key = wechat_mod.external_key(post)
            link, _ = wechat_mod.article_link(post.get("url"))
            if not key:
                continue
            if key in known:
                pictures = wechat_mod.pictures_of(None, cover_url=post.get("cover_url"))
                if self.media.configured and pictures:
                    known_covers.append((entry_id_for(row["id"], key), pictures))
                continue
            title = post.get("title")
            if key in seen_in_history or not link or not isinstance(title, str) or not title.strip():
                continue
            seen_in_history.add(key)
            detail = None
            if resolved_article:
                resolved_link, resolved_detail = resolved_article
                normalized_link, resolved_keys = wechat_mod.article_link(resolved_link)
                _, post_keys = wechat_mod.article_link(link)
                identity = ("__biz", "mid", "idx")
                same_article = (link == normalized_link or
                                (all(resolved_keys.get(k) and post_keys.get(k) for k in identity) and
                                 all(resolved_keys[k] == post_keys[k] for k in identity)))
                if same_article:
                    detail = resolved_detail
            if detail is None and buying and self.bodies_wait(now) is not None:
                buying = False
            if (detail is None and buying and bodies < self.wechat_bodies_per_read
                    and (not first_contact or wechat_mod.is_recent(post, now))):
                try:
                    detail = await self.dajiala.article_detail(link)
                    bodies += 1 if detail else 0
                    self.body_failures = 0
                except SpendCapReached:
                    buying = False
                except ProviderError as error:
                    if error.kind in ("balance", "refused"):
                        buying = False
                        if error.kind == "balance":
                            self.paused[DAJIALA] = day_window(now)[1]
                    elif error.kind == "failed":
                        self._body_failed(now)   # the post is stored without it; its text is bought when asked for
            entry = wechat_mod.build_entry(post, row, nickname or row["name"], now=now, cover=None, detail=detail,
                                           alias=resolved.get("alias"))
            if entry:
                entry.media = await wechat_mod.stored_media(detail, self.media, cover_url=post.get("cover_url"))
            entries.append(entry)
        result = await self._store(row, entries, now)
        if known_covers:
            from ..media_backfill import enqueue_record_media

            async with self._pool.connection() as conn:
                async with conn.transaction():
                    await self._assert_wechat_lease(conn, row)
                    for entry_id, pictures in known_covers:
                        await enqueue_record_media(conn, entry_id, pictures, now)
        via = " resolved=nickname" if resolved.get("via") == "nickname" and resolved.get("at") == now.isoformat() else ""
        await self._finish(row, now, outcome="ok" if posts else "empty", result=result, cursor=cursor, host=DAJIALA_HOST,
                           detail=f"bodies={bodies}{via}", requests=1 + bodies,
                           next_at=now + wechat_mod.read_interval(row))
        return "ok"

    async def wechat_resolve(self, row: dict, now: datetime) -> tuple[str, dict | None, History | None, tuple[str, dict] | None]:
        """Re-resolve an account (``wechat`` module docstring): from its verified article link when it has one that can
        name the account, else — or when that link answers a code that passes, or a deleted article — by its name.
        ``("ok", resolution, history, article)``: ``history`` is the posts a name resolution already read, and ``article``
        is the verified link and its paid answer for reuse if that same article appears in the first read. Either is
        ``None`` when not applicable. On a parked, capped or failed read, return the outcome and three ``None`` values."""
        link = wechat_mod.resolvable_link(row)
        if link:
            try:
                detail = await self.dajiala.article_detail(link)
            except SpendCapReached as capped:
                await self._finish(row, now, outcome="host-budget", detail="daily_cap", next_at=capped.retry_at,
                                   host=DAJIALA_HOST)
                return "capped", None, None, None
            except ProviderError as error:
                if error.kind in ("balance", "refused", "rate-limited"):
                    return await self._wechat_failed(row, now, error), None, None, None
                # The link cannot name the account any more (code 20002 and friends, a deleted article): ask by name.
                self.counters[f"wechat_link_unresolved:{error.kind}"] += 1
            else:
                resolved = wechat_mod.resolution(detail, row, now)
                if resolved is None:
                    cursor = {**(row["cursor"] or {}),
                              "mismatch": {"nickname": str(detail.get("nick_name") or "")[:100], "at": now.isoformat()}}
                    await self._finish(row, now, outcome="blocked", detail="wechat_nickname_mismatch", cursor=cursor,
                                       next_at=now + wechat_mod.MISMATCH_PARK, host=DAJIALA_HOST)
                    log.warning("wechat %s: the verified link names another account; parked", row["id"])
                    return "mismatch", None, None, None
                return "ok", resolved, None, (link, detail)
        outcome, resolved, history = await self._resolve_by_name(row, now)
        return outcome, resolved, history, None

    async def _resolve_by_name(self, row: dict, now: datetime) -> tuple[str, dict | None, History | None]:
        """``post_history`` by the account's nickname (¥0.16): kept only when the nickname is expected and the posts carry
        the registry's biz (``wechat.name_resolution``); its posts are the first read."""
        name = wechat_mod.ask_name(row)
        if not name:
            await self._finish(row, now, outcome="blocked", detail="wechat_unverified", host=DAJIALA_HOST,
                               next_at=now + wechat_mod.MISMATCH_PARK)
            return "unverified", None, None
        try:
            history = await self.dajiala.post_history(nickname=name, purpose="post_history_by_name")
        except SpendCapReached as capped:
            await self._finish(row, now, outcome="host-budget", detail="daily_cap", next_at=capped.retry_at, host=DAJIALA_HOST)
            return "capped", None, None
        except ProviderError as error:
            return await self._wechat_failed(row, now, error), None, None
        resolved, reason = wechat_mod.name_resolution(history.nickname, history.ghid, history.posts, row, now)
        if resolved is None:
            unconfirmed = reason == "wechat_unconfirmed"
            cursor = {**(row["cursor"] or {}),
                      "mismatch": {"nickname": (history.nickname or "")[:100], "at": now.isoformat(), "reason": reason,
                                   "bizes": sorted(wechat_mod.post_bizes(history.posts))[:3]}}
            await self._finish(row, now, outcome="blocked", detail=reason, cursor=cursor, host=DAJIALA_HOST,
                               next_at=now + (wechat_mod.UNCONFIRMED_RETRY if unconfirmed else wechat_mod.MISMATCH_PARK))
            log.warning("wechat %s: asked by its name, Dajiala answered another account (%s)", row["id"], reason)
            return "unconfirmed" if unconfirmed else "mismatch", None, None
        self.counters["wechat_resolved_by_name"] += 1
        return "ok", resolved, history

    async def _wechat_failed(self, row: dict, now: datetime, error: ProviderError, *, cursor: dict | None = None) -> str:
        if error.kind == "balance":
            self.paused[DAJIALA] = day_window(now)[1]
            await self._finish(row, now, outcome="host-budget", detail="dajiala_balance", next_at=self.paused[DAJIALA],
                               host=DAJIALA_HOST, cursor=cursor)
            return "balance"
        if error.kind == "refused":
            self.paused[DAJIALA] = now + REFUSED_PAUSE
            await self._finish(row, now, outcome="host-budget", detail="dajiala_key_refused", next_at=self.paused[DAJIALA],
                               host=DAJIALA_HOST, cursor=cursor)
            return "refused"
        if error.kind == "rate-limited":
            await self._finish(row, now, outcome="host-budget", detail="dajiala_rate_limited", next_at=now + RATE_LIMITED_WAIT,
                               host=DAJIALA_HOST, cursor=cursor)
            return "rate-limited"
        next_at = now + wechat_mod.GONE_RETRY if error.kind == "gone" else await self._failure_next(row, now, error)
        await self._finish(row, now, outcome="http-error", detail=f"dajiala_{error.kind}:{error.detail}"[:100],
                           next_at=next_at, host=DAJIALA_HOST, cursor=cursor)
        return "failed"

    # ------------------------------------------------------------------ WeChat texts, bought when asked for

    def bodies_wait(self, now: datetime) -> datetime | None:
        """When body purchases may resume — Dajiala paused (balance, key) or the bodies' own pause —, or ``None``."""
        waits = [until for until in (self.paused.get(DAJIALA), self.bodies_paused_until)
                 if until is not None and now < until]
        return max(waits) if waits else None

    async def bodies_blocked(self, now: datetime) -> str | None:
        """Why no body can be bought now (``paused``, ``daily_cap``, ``unconfigured``), or ``None``."""
        if not self.dajiala.configured:
            return "unconfigured"
        if self.bodies_wait(now) is not None:
            return "paused"
        try:
            await self.ledger.check(self.dajiala.cap, ARTICLE_DETAIL_CNY, now)
        except SpendCapReached:
            return "daily_cap"
        return None

    def _body_failed(self, now: datetime) -> None:
        """A body call failed for a reason that passes: the fifth in a row pauses every body purchase for an hour."""
        self.body_failures += 1
        self.counters["wechat_body_failed"] += 1
        if self.body_failures >= wechat_mod.BODY_STREAK:
            self.bodies_paused_until = now + wechat_mod.BODY_PAUSE
            self.body_failures = 0
            self.counters["wechat_bodies_paused"] += 1
            log.warning("wechat bodies paused until %s: %s calls failed in a row", self.bodies_paused_until.isoformat(),
                        wechat_mod.BODY_STREAK)

    async def _paid_attempt(self, job: dict) -> int:
        """Count one call made for an entry's text; returns the calls made so far."""
        async with self._pool.connection() as conn:
            row = await (await conn.execute(
                """UPDATE evimed_knowledge.entry_texts SET paid_attempts = least(paid_attempts + 1, 32767)
                    WHERE entry_id = %s RETURNING paid_attempts""", (job["entry_id"],))).fetchone()
        return int(row["paid_attempts"]) if row else int(job.get("paid_attempts") or 0) + 1

    async def wechat_text(self, job: dict, now: datetime) -> EntryTextResult:
        """The text of a WeChat article the platform asked for: bought through Dajiala ``article_detail`` within the day's
        cap, never read as a page (``wechat`` module docstring, Bodies). ``job`` is a claimed text job
        (``store.claim_texts``: the entry, ``attempts``, ``paid_attempts``). A pending answer names its own retry."""
        link, _ = wechat_mod.article_link(job.get("url"))
        if link is None:
            return EntryTextResult(status="unavailable", notes=["wechat_no_article_link"])
        if not self.dajiala.configured:
            return EntryTextResult(status="unavailable", notes=["wechat_body_unconfigured"])
        if int(job.get("paid_attempts") or 0) >= wechat_mod.BODY_CALLS:
            return EntryTextResult(status="unavailable", notes=["wechat_body_calls_spent"])
        resume = self.bodies_wait(now)
        if resume is not None:
            return _pending(resume, now, "dajiala_paused")
        try:
            detail = await self.dajiala.article_detail(link)
        except SpendCapReached as capped:
            return _pending(capped.retry_at, now, "dajiala_daily_cap")
        except ProviderError as error:
            calls = await self._paid_attempt(job)
            self.counters[f"wechat_text:{error.kind}"] += 1
            if error.kind == "balance":
                self.paused[DAJIALA] = day_window(now)[1]
                return _pending(self.paused[DAJIALA], now, "dajiala_balance")
            if error.kind == "refused":
                self.paused[DAJIALA] = now + REFUSED_PAUSE
                return _pending(self.paused[DAJIALA], now, "dajiala_key_refused")
            if error.kind == "rate-limited":
                return _pending(now + RATE_LIMITED_WAIT, now, "dajiala_rate_limited")
            if error.kind != "failed":           # the article is gone, or Dajiala says the request is wrong
                return EntryTextResult(status="unavailable", notes=[f"dajiala_{error.kind}:{error.detail}"[:100]])
            self._body_failed(now)
            note = f"dajiala_failed:{error.detail}"[:100]
            if calls >= wechat_mod.BODY_CALLS:
                return EntryTextResult(status="unavailable", notes=[note, "wechat_body_calls_spent"])
            return _pending(now + wechat_mod.body_retry_after(calls), now, note)
        await self._paid_attempt(job)
        self.body_failures = 0
        body = wechat_mod.body_of(detail)
        media = await wechat_mod.stored_media(detail, self.media, existing=job.get("media"))
        self.counters["wechat_text:ok" if body else "wechat_text:empty"] += 1
        if not body:
            return EntryTextResult(status="unavailable", notes=["wechat_body_empty"], media=media)
        return EntryTextResult(status="available", text_kind="full", body_text=body, body_excerpt=body,
                               fetched_from="wechat", fetched_at=now, media=media)

    # ------------------------------------------------------------------ the six platforms

    async def run_crawl(self, now: datetime) -> dict:
        if not self.crawler.configured or not self.watch:
            return {"skipped": "unconfigured" if not self.crawler.configured else "no_watch_list"}
        async with self._pool.connection() as conn:
            state = dict(await meta_get(conn, crawl_mod.STATE_KEY) or {})
        if state.get("next_at") and now < datetime.fromisoformat(state["next_at"]):
            return {"skipped": "not_yet"}
        rows = {(row["config"] or {}).get("crawl_platform"): row for row in await self._rows("social-crawl")}
        platforms = [name for name in crawl_mod.PLATFORMS if name in rows]
        parked = dict(state.get("parked") or {})
        pair = crawl_mod.next_pair(self.watch, platforms, state.get("last") or {}, parked=parked, now=now)
        if pair is None:
            if platforms and all(crawl_mod.parked_until(parked, name, now) for name in platforms):
                return {"skipped": "all_parked"}
            return {"skipped": "no_platform"}
        term, platform = pair
        row = rows[platform]
        pace = crawl_mod.interval(self._settings.social_crawl_daily)
        try:
            answer = await self.crawler.crawl(term, platform)
        except SpendCapReached as capped:
            state["next_at"] = capped.retry_at.isoformat()
            await self._save_crawl_state(state)
            await self._finish(row, now, outcome="host-budget", detail="daily_cap", next_at=capped.retry_at, host=None)
            return {"capped": True}
        except ProviderError as error:
            if error.kind == "rate-limited":      # GEO's own queue is busy: every platform waits, none is parked
                state["next_at"] = (now + crawl_mod.BUSY_WAIT).isoformat()
                await self._save_crawl_state(state)
                await self._finish(row, now, outcome="host-budget", detail="geo_busy", next_at=now + crawl_mod.BUSY_WAIT,
                                   host=None)
                return {"busy": error.detail}
            # A failure of this platform: the attempt is recorded for the pair and the platform is parked, so the round
            # robin goes on with the platforms it has not asked (2026-10-25 review G1: xhs answered 500 for three days
            # and the other five were never tried).
            until = now + crawl_mod.park_for(int(row["consecutive_failures"] or 0) + 1)
            last = dict(state.get("last") or {})
            last[f"{term}|{platform}"] = now.isoformat()
            parked[platform] = {"until": until.isoformat(), "reason": error.detail[:60]}
            state.update(last=last, parked=parked, next_at=(now + pace).isoformat())
            await self._save_crawl_state(state)
            await self._finish(row, now, outcome="http-error", detail=f"crawl_{error.detail}"[:100], next_at=until, host=None)
            self.counters["crawl_parked"] += 1
            log.warning("social crawl %s parked until %s: %s", platform, until.isoformat(), error.detail)
            return {"failed": error.detail, "platform": platform, "parked_until": until.isoformat()}
        posts = answer.get("posts") if isinstance(answer.get("posts"), list) else []
        candidates, pictures = [], {}
        for post in posts:
            entry = crawl_mod.build_entry(post, platform, now=now)
            if entry is not None:
                candidates.append(entry)
                pictures[entry.external_key] = crawl_mod.pictures_of(post, platform)
            if isinstance(post, dict):
                post.pop("raw_response", None)      # read for the addresses above, and dropped: it holds the author (crawl module)
        known = await self._known(row["id"], [entry.external_key for entry in candidates])
        fresh = [entry for entry in candidates if entry.external_key not in known]
        for entry in fresh:
            entry.media = await self._post_media(pictures[entry.external_key])
        result = await self._store(row, fresh, now)
        filled = await self._fill_known(row, [entry for entry in candidates if entry.external_key in known], pictures, now)
        last = dict(state.get("last") or {})
        last[f"{term}|{platform}"] = now.isoformat()
        parked.pop(platform, None)
        state.update(last=last, next_at=(now + pace).isoformat())
        if parked:
            state["parked"] = parked
        else:
            state.pop("parked", None)
        await self._save_crawl_state(state)
        status = str((answer.get("meta") or {}).get("collection_status") or "")
        # A read that kept usable posts is a read that worked: a stage short of what was asked (a failed comments stage, fewer posts
        # than the five asked for) is said in the detail, and never counts as the platform failing (its failure streak, its last
        # success). A read that gave nothing usable and had something go wrong never gets here (`CrawlClient.crawl` raises).
        partial = status == "partial_collected"
        if partial:
            self.counters["crawl_partial"] += 1
        await self._finish(row, now, outcome="ok" if candidates else "empty", result=result, host=None,
                           detail=f"{'partial ' if partial else ''}term={term[:40]} status={status[:20]}", next_at=now + pace)
        return {"term": term, "platform": platform, "posts": len(candidates), "new": result.new, **({"filled": filled} if filled else {})}

    async def _post_media(self, pictures: list[dict]) -> list[dict]:
        """A post's pictures (``crawl.pictures_of``) through the media store, in order; one that cannot be stored is left out."""
        return [item for item in [await self.media.ensure(picture["url"], kind=picture["kind"]) for picture in pictures] if item]

    async def _fill_known(self, row: dict, entries: list, pictures: dict, now: datetime) -> int:
        """Posts already stored that this read answers with more than the entry holds (``cut_posts`` module docstring): the whole
        text where the entry holds none, the pictures where it holds none. How many entries were delivered again."""
        if not entries:
            return 0
        held = await cut_posts.stored(self._pool, row["id"], [entry.external_key for entry in entries])
        filled = 0
        for entry in entries:
            current = held.get(entry.external_key)
            if current is None:
                continue                         # remembered, no longer in the stream: not this loop's to bring back
            if not current["media"] and pictures.get(entry.external_key):
                entry.media = await self._post_media(pictures[entry.external_key])
            if await cut_posts.fill(self._pool, current, entry, now):
                filled += 1
                self.counters["crawl_filled"] += 1
        return filled

    async def _save_crawl_state(self, state: dict) -> None:
        async with self._pool.connection() as conn:
            await meta_set(conn, crawl_mod.STATE_KEY, state)

    # ------------------------------------------------------------------ upkeep

    async def upkeep(self, now: datetime) -> dict:
        if self._last_upkeep is not None and now - self._last_upkeep < UPKEEP_EVERY:
            return {"skipped": "not_yet"}
        self._last_upkeep = now
        evicted = await self.media.evict()
        purged = await self.ledger.purge(now)
        async with self._pool.connection() as conn:
            await conn.execute("DELETE FROM evimed_knowledge.media_failures WHERE failed_at < %s", (now - timedelta(days=7),))
        return {"evicted": evicted, "ledger_purged": purged}


def _pending(until: datetime, now: datetime, note: str) -> EntryTextResult:
    return EntryTextResult(status="pending", retry_after_s=max(60, int((until - now).total_seconds())), notes=[note])

