"""A collector stops its in-flight work when its unique lease is no longer held."""

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace

from knowledge_plugin.social.collector import SocialCollector


async def test_lost_lease_cancels_inflight_read(monkeypatch):
    collector = object.__new__(SocialCollector)
    collector._settings = SimpleNamespace(lease_s=60)
    entered, cancelled = asyncio.Event(), asyncio.Event()

    async def read(_row, _now):
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    async def no_longer_owner(_row):
        await entered.wait()
        return False

    sleep = asyncio.sleep

    async def immediate(_seconds):
        await sleep(0)

    monkeypatch.setattr(asyncio, "sleep", immediate)
    collector._wechat_account = read
    collector._renew_wechat_lease = no_longer_owner
    outcome = await collector._run_leased_wechat({"id": "test", "lease_owner": "old:token"},
                                                  datetime(2026, 12, 10, tzinfo=timezone.utc))
    assert outcome == "lease-lost" and cancelled.is_set()
