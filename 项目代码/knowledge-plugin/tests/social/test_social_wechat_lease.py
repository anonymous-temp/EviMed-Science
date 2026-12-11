"""A WeChat account is leased for the read, so a read the process does not come back from is not started again at once.

2026-10-27: one article's text killed the plugin (out of memory) a few seconds after it was bought, every restart read the
same first-due account again — nothing about it had been written — and bought the same posts again, ¥0.26 a time, once a
minute for hours. The scheduler's polls were already leased; the social collector's reads were not.
"""

from __future__ import annotations

import asyncio
import socket
from dataclasses import replace
from datetime import timedelta

import pytest
from psycopg.types.json import Jsonb

from knowledge_plugin import policy
from knowledge_plugin.scheduler import Crawler
from knowledge_plugin.social.collector import SocialCollector, WechatLeaseLost

from social_fakes import FakeFetcher, png_bytes
from test_social_collectors import NOW, sync, wx_post, wx_row

pytestmark = pytest.mark.db

HISTORY = "https://www.dajiala.com/fbmain/monitor/v3/post_history"
DETAIL = "https://www.dajiala.com/fbmain/monitor/v3/article_detail"
COVER = "https://mmbiz.qpic.cn/"


async def resolved_account(pool):
    await sync(pool, [wx_row()])
    async with pool.connection() as conn:
        await conn.execute("UPDATE evimed_knowledge.sources SET cursor = %s WHERE id = 'wx-dxy-heart'",
                           (Jsonb({"resolved": {"ghid": "gh_real", "nickname": "丁香园心血管时间", "at": NOW.isoformat()}}),))


def fetcher_that(history, detail=None):
    detail = detail or (lambda spec: (200, {"code": 0, "title": "t", "content": "<p>正文。</p>", "nick_name": "丁香园心血管时间",
                                            "cost_money": 0.03, "remain_money": 29.8}))
    cover = png_bytes((60, 40))
    return FakeFetcher({("POST", HISTORY): history, ("GET", DETAIL): detail,
                        ("GET", COVER): lambda spec: (200, cover, {"content-type": "image/png"})})


def history_ok(spec):
    return 200, {"code": 0, "nickname": "丁香园心血管时间", "ghid": "gh_real", "cost_money": 0.14, "remain_money": 29.8,
                 "data": [wx_post(7, 1)]}


async def row_of(pool):
    async with pool.connection() as conn:
        return await (await conn.execute("SELECT * FROM evimed_knowledge.sources WHERE id = 'wx-dxy-heart'")).fetchone()


async def test_a_finished_read_gives_the_account_back(social_settings, pool):
    await resolved_account(pool)
    collector = SocialCollector(social_settings, pool, fetcher_that(history_ok), clock=lambda: NOW)
    assert (await collector.tick())["wechat"] == {"ok": 1}
    row = await row_of(pool)
    assert row["lease_owner"] is None and row["lease_until"] is None and row["consecutive_failures"] == 0


async def test_a_read_that_never_comes_back_is_not_started_again_until_the_restart_has_parked_it(social_settings, pool):
    mine = replace(social_settings, worker_id=f"{socket.gethostname()}:4242")
    await resolved_account(pool)

    def killed_mid_read(spec):
        raise asyncio.CancelledError("the process died here")       # not an Exception: nothing in the collector catches it

    first = fetcher_that(killed_mid_read)
    with pytest.raises(asyncio.CancelledError):
        await SocialCollector(mine, pool, first, clock=lambda: NOW).tick()
    assert first.count(HISTORY) == 1
    row = await row_of(pool)
    assert row["lease_owner"].startswith(mine.worker_id + ":") and row["lease_until"] == NOW + timedelta(seconds=mine.lease_s)

    # The next tick of a process that is still alive (the lease has not run out) leaves the account alone.
    again = fetcher_that(history_ok)
    assert (await SocialCollector(mine, pool, again, clock=lambda: NOW + timedelta(minutes=1)).tick())["wechat"] == {}
    assert again.count(HISTORY) == 0

    # The restart: a lease held at start is a read that did not come back, a failed read with its backoff.
    crawler = Crawler(mine, pool, FakeFetcher(), adapters={}, clock=lambda: NOW, enricher=lambda *args: None)
    await crawler._recover_dead_leases()
    row = await row_of(pool)
    wait = timedelta(seconds=policy.failure_delay_s(row["poll_floor_s"], 1))
    assert row["lease_owner"] is None and row["consecutive_failures"] == 1 and row["last_error_code"] == "worker_died"
    assert row["next_poll_at"] == NOW + wait

    # Not read before the backoff is over, read (and cleared) after it.
    waiting = fetcher_that(history_ok)
    assert (await SocialCollector(mine, pool, waiting, clock=lambda: NOW + wait - timedelta(seconds=1)).tick())["wechat"] == {}
    assert waiting.count(HISTORY) == 0
    later = NOW + wait + timedelta(seconds=1)
    assert (await SocialCollector(mine, pool, waiting, clock=lambda: later).tick())["wechat"] == {"ok": 1}
    row = await row_of(pool)
    assert waiting.count(HISTORY) == 1 and row["consecutive_failures"] == 0 and row["lease_owner"] is None


async def test_an_account_leased_by_another_process_is_not_read_twice(social_settings, pool):
    await resolved_account(pool)
    async with pool.connection() as conn:
        await conn.execute(
            "UPDATE evimed_knowledge.sources SET lease_owner = 'other:1', lease_until = %s WHERE id = 'wx-dxy-heart'",
            (NOW + timedelta(minutes=5),))
    fetcher = fetcher_that(history_ok)
    assert (await SocialCollector(social_settings, pool, fetcher, clock=lambda: NOW).tick())["wechat"] == {}
    assert fetcher.calls == []
    expired = SocialCollector(social_settings, pool, fetcher, clock=lambda: NOW + timedelta(minutes=6))
    assert (await expired.tick())["wechat"] == {"ok": 1}, "a lease that has run out is no lease"


async def test_stale_due_snapshot_cannot_repeat_a_finished_read(social_settings, pool):
    await resolved_account(pool)
    first_fetcher, second_fetcher = fetcher_that(history_ok), fetcher_that(history_ok)
    first = SocialCollector(social_settings, pool, first_fetcher, clock=lambda: NOW)
    second = SocialCollector(social_settings, pool, second_fetcher, clock=lambda: NOW)
    has_snapshot, may_claim = asyncio.Event(), asyncio.Event()
    claim = second._lease

    async def wait_before_claim(row, now):
        has_snapshot.set()
        await may_claim.wait()
        return await claim(row, now)

    second._lease = wait_before_claim
    pending = asyncio.create_task(second.run_wechat(NOW))
    await has_snapshot.wait()
    try:
        assert await first.run_wechat(NOW) == {"ok": 1}
    finally:
        may_claim.set()
    assert await pending == {}
    assert first_fetcher.count(HISTORY) == 1
    assert second_fetcher.count(HISTORY) == 0


async def test_claim_uses_current_cursor_and_respects_a_disabled_source(social_settings, pool):
    await resolved_account(pool)
    collector = SocialCollector(social_settings, pool, fetcher_that(history_ok), clock=lambda: NOW)
    stale = await row_of(pool)
    latest_cursor = {"resolved": {"ghid": "gh_new", "nickname": "丁香园心血管时间"}}
    async with pool.connection() as conn:
        await conn.execute("UPDATE evimed_knowledge.sources SET cursor = %s WHERE id = 'wx-dxy-heart'", (Jsonb(latest_cursor),))
    claimed = await collector._lease(stale, NOW)
    assert claimed is not None and claimed["cursor"] == latest_cursor

    async with pool.connection() as conn:
        await conn.execute("UPDATE evimed_knowledge.sources SET lease_owner = NULL, lease_until = NULL, operator_enabled = false "
                           "WHERE id = 'wx-dxy-heart'")
    assert await collector._lease(stale, NOW) is None


async def test_lease_duration_starts_when_the_account_is_claimed(social_settings, pool):
    await resolved_account(pool)
    stale = await row_of(pool)
    claim_time = NOW + timedelta(minutes=10)
    collector = SocialCollector(social_settings, pool, fetcher_that(history_ok), clock=lambda: claim_time)
    claimed = await collector._lease(stale, NOW)
    assert claimed is not None
    assert claimed["lease_until"] == claim_time + timedelta(seconds=social_settings.lease_s)


@pytest.mark.parametrize("outcome", ["host-budget", "ok"])
async def test_stale_read_cannot_finish_or_clear_a_new_lease(social_settings, pool, outcome):
    await resolved_account(pool)
    collector = SocialCollector(social_settings, pool, fetcher_that(history_ok), clock=lambda: NOW)
    old = await collector._lease(await row_of(pool), NOW)
    assert old is not None
    async with pool.connection() as conn:
        await conn.execute("UPDATE evimed_knowledge.sources SET lease_owner = %s, lease_until = %s WHERE id = %s",
                           ("new-worker:new-token", NOW + timedelta(minutes=10), old["id"]))
    with pytest.raises(WechatLeaseLost):
        await collector._finish(old, NOW, outcome=outcome, next_at=NOW + timedelta(days=1), host=None)
    current = await row_of(pool)
    assert current["lease_owner"] == "new-worker:new-token"
    async with pool.connection() as conn:
        logged = await (await conn.execute("SELECT count(*) AS n FROM evimed_knowledge.fetches WHERE source_id = %s", (old["id"],))).fetchone()
    assert logged["n"] == 0


async def test_renewal_cannot_extend_a_replaced_or_expired_lease(social_settings, pool):
    await resolved_account(pool)
    now = NOW
    collector = SocialCollector(social_settings, pool, fetcher_that(history_ok), clock=lambda: now)
    old = await collector._lease(await row_of(pool), NOW)
    assert old is not None
    now += timedelta(minutes=2)
    assert await collector._renew_wechat_lease(old)
    assert (await row_of(pool))["lease_until"] == now + timedelta(seconds=social_settings.lease_s)
    async with pool.connection() as conn:
        await conn.execute("UPDATE evimed_knowledge.sources SET lease_owner = %s WHERE id = %s", ("new-owner", old["id"]))
    assert not await collector._renew_wechat_lease(old)
    assert (await row_of(pool))["lease_owner"] == "new-owner"
