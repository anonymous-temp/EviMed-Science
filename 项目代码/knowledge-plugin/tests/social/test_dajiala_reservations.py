"""The paid API's cap covers in-flight calls and uncertain outcomes across workers."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from knowledge_plugin.model import FetchError
from knowledge_plugin.social.providers import DajialaClient, ProviderError
from knowledge_plugin.social.spend import DAJIALA, ProviderLedger, SpendCapReached

pytestmark = pytest.mark.db
NOW = datetime(2026, 12, 10, 15, 59, tzinfo=timezone.utc)


class Fetcher:
    def __init__(self, answer):
        self.answer = answer
        self.calls = 0

    async def fetch(self, *_args, **_kwargs):
        self.calls += 1
        return await self.answer()


def response(payload):
    return SimpleNamespace(body=json.dumps(payload).encode())


def client(pool, settings, clock, fetcher, cap=0.14):
    return DajialaClient(fetcher, ProviderLedger(pool, clock), replace(settings, dajiala_daily_cny=cap), clock)


async def rows(pool):
    async with pool.connection() as conn:
        return await (await conn.execute(
            "SELECT outcome, amount, error FROM evimed_knowledge.provider_calls WHERE provider = %s ORDER BY id",
            (DAJIALA,))).fetchall()


async def test_concurrent_clients_reserve_before_the_first_response(pool, social_settings):
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed():
        entered.set()
        await release.wait()
        return response({"code": 0, "cost_money": 0.14, "data": []})

    fetcher = Fetcher(delayed)
    first = client(pool, social_settings, lambda: NOW, fetcher)
    second = client(pool, social_settings, lambda: NOW, fetcher)
    pending = asyncio.create_task(first.post_history(ghid="first"))
    try:
        await entered.wait()
        with pytest.raises(SpendCapReached):
            await second.post_history(ghid="second")
        assert fetcher.calls == 1
    finally:
        release.set()
        await pending
    records = await rows(pool)
    assert len(records) == 1 and records[0]["outcome"] == "ok"
    assert float(records[0]["amount"]) == pytest.approx(0.14)


@pytest.mark.parametrize("kind", ["transport", "cancelled"])
async def test_unknown_upstream_result_keeps_the_reservation(pool, social_settings, kind):
    async def lost():
        if kind == "cancelled":
            raise asyncio.CancelledError()
        raise FetchError("http-error", "timeout")

    fetcher = Fetcher(lost)
    provider = client(pool, social_settings, lambda: NOW, fetcher)
    with pytest.raises(asyncio.CancelledError if kind == "cancelled" else ProviderError):
        await provider.post_history(ghid="first")
    with pytest.raises(SpendCapReached):
        await provider.post_history(ghid="second")
    assert fetcher.calls == 1
    records = await rows(pool)
    assert len(records) == 1 and float(records[0]["amount"]) == pytest.approx(0.14)
    assert records[0]["error"] == ("reservation_unconfirmed" if kind == "cancelled" else "http-error:timeout")


async def test_rate_limit_retry_reserves_again_after_known_cost(pool, social_settings, monkeypatch):
    async def limited():
        return response({"code": -1, "cost_money": 0.02})

    async def no_sleep(_seconds):
        return None

    monkeypatch.setattr(asyncio, "sleep", no_sleep)
    fetcher = Fetcher(limited)
    provider = client(pool, social_settings, lambda: NOW, fetcher)
    with pytest.raises(SpendCapReached):
        await provider.post_history(ghid="first")
    assert fetcher.calls == 1
    records = await rows(pool)
    assert len(records) == 1 and records[0]["outcome"] == "rate-limited"
    assert float(records[0]["amount"]) == pytest.approx(0.02)


async def test_reservations_reset_at_shanghai_midnight(pool, social_settings):
    now = NOW

    async def succeeds():
        return response({"code": 0, "cost_money": 0.14, "data": []})

    fetcher = Fetcher(succeeds)
    provider = client(pool, social_settings, lambda: now, fetcher)
    await provider.post_history(ghid="first")
    with pytest.raises(SpendCapReached):
        await provider.post_history(ghid="second")
    now += timedelta(minutes=2)
    await provider.post_history(ghid="third")
    assert fetcher.calls == 2 and len(await rows(pool)) == 2


async def test_admission_uses_the_day_after_waiting_for_the_lock(pool, social_settings):
    from knowledge_plugin.social.spend import Cap

    now = NOW
    ledger = ProviderLedger(pool, lambda: now)
    async with pool.connection() as blocker:
        async with blocker.transaction():
            await blocker.execute("SELECT pg_advisory_xact_lock(hashtext('evimed-dajiala-budget-v1'))")
            task = asyncio.create_task(ledger.reserve_dajiala(Cap(DAJIALA, 0.14), 0.14, "test"))
            await asyncio.sleep(0.1)
            now += timedelta(minutes=2)
    await task
    async with pool.connection() as conn:
        record = await (await conn.execute("SELECT called_at FROM evimed_knowledge.provider_calls WHERE provider = %s", (DAJIALA,))).fetchone()
    assert record["called_at"] == now
