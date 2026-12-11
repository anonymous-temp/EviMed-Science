"""Dajiala's response and retry handling without a database or external service."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from knowledge_plugin.model import FetchError
from knowledge_plugin.social.providers import DajialaClient, ProviderError
from knowledge_plugin.social.spend import SpendCapReached

NOW = datetime(2026, 12, 10, tzinfo=timezone.utc)


class Ledger:
    def __init__(self, *, reject_second=False):
        self.reservations = []
        self.settlements = []
        self.reject_second = reject_second

    async def reserve_dajiala(self, cap, amount, purpose):
        if self.reject_second and self.reservations:
            raise SpendCapReached(cap.provider, NOW)
        self.reservations.append((cap.provider, amount, purpose))
        return len(self.reservations)

    async def settle_dajiala(self, reservation, **kwargs):
        self.settlements.append((reservation, kwargs))


class Fetcher:
    def __init__(self, outcome):
        self.outcome = outcome
        self.calls = 0

    async def fetch(self, *_args, **_kwargs):
        self.calls += 1
        if isinstance(self.outcome, BaseException):
            raise self.outcome
        return SimpleNamespace(body=json.dumps(self.outcome).encode())


def provider(ledger, fetcher):
    settings = SimpleNamespace(dajiala_daily_cny=0.14, secret=lambda _name: "fake-key")
    return DajialaClient(fetcher, ledger, settings, lambda: NOW)


async def test_success_settles_the_same_reservation_with_actual_cost():
    ledger = Ledger()
    fetcher = Fetcher({"code": 0, "cost_money": 0.12, "data": []})
    await provider(ledger, fetcher).post_history(ghid="fake")
    assert ledger.reservations == [("dajiala", 0.14, "post_history")]
    assert ledger.settlements == [(1, {"outcome": "ok", "amount": 0.12, "remaining": None})]


async def test_infinite_cost_is_unknown_and_does_not_release_the_reservation():
    ledger = Ledger()
    fetcher = Fetcher({"code": 0, "cost_money": float("inf"), "data": []})
    await provider(ledger, fetcher).post_history(ghid="fake")
    assert ledger.settlements[0][1]["amount"] is None


async def test_retry_cannot_run_without_a_new_reservation(monkeypatch):
    async def no_sleep(_seconds):
        return None

    monkeypatch.setattr(asyncio, "sleep", no_sleep)
    ledger = Ledger(reject_second=True)
    fetcher = Fetcher({"code": -1, "cost_money": 0.02})
    with pytest.raises(SpendCapReached):
        await provider(ledger, fetcher).post_history(ghid="fake")
    assert fetcher.calls == 1
    assert ledger.settlements[0][1]["amount"] == 0.02


@pytest.mark.parametrize("error", [FetchError("http-error", "timeout"), asyncio.CancelledError()])
async def test_unknown_result_does_not_settle_to_zero(error):
    ledger = Ledger()
    with pytest.raises(asyncio.CancelledError if isinstance(error, asyncio.CancelledError) else ProviderError):
        await provider(ledger, Fetcher(error)).post_history(ghid="fake")
    assert len(ledger.reservations) == 1
    assert not ledger.settlements or ledger.settlements[0][1].get("amount") is None
