"""One model call's whole wait is bounded: no hidden SDK retries, one retry at most, a total deadline."""

from __future__ import annotations

from types import SimpleNamespace

import httpx
import openai
import pytest

from bibliometric.llm.client import DeepSeekClient


def _request():
    return httpx.Request("POST", "https://api.deepseek.com/chat/completions")


def _ok():
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="ok"), finish_reason="stop")],
        usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1),
    )


class _Completions:
    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.timeouts = []

    def create(self, **kwargs):
        self.timeouts.append(kwargs["timeout"])
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


def _client(outcomes, **env):
    client = DeepSeekClient(api_key="k")
    for name, value in env.items():
        setattr(client, name, value)
    completions = _Completions(outcomes)
    client._sync_client = SimpleNamespace(chat=SimpleNamespace(completions=completions))
    return client, completions


def test_the_sdk_clients_do_not_retry_behind_our_back():
    client = DeepSeekClient(api_key="k")
    assert client._get_sync_client().max_retries == 0
    assert client._get_async_client().max_retries == 0


def test_a_timeout_is_not_asked_again(monkeypatch):
    """The SDK default (2 retries) x 300 s turned one hang into 15 minutes of silence."""
    client, api = _client([openai.APITimeoutError(request=_request()), _ok()])
    with pytest.raises(openai.APITimeoutError):
        client.complete([{"role": "user", "content": "x"}])
    assert len(api.timeouts) == 1


def test_a_dropped_connection_is_retried_once_inside_the_budget(monkeypatch):
    monkeypatch.setattr(DeepSeekClient, "_retry_sleep", lambda self, seconds: None)
    client, api = _client([openai.APIConnectionError(request=_request()), _ok()])
    assert client.complete([{"role": "user", "content": "x"}]) == "ok"
    assert len(api.timeouts) == 2


def test_each_attempt_timeout_is_capped_by_what_is_left_of_the_call_budget():
    client, api = _client([_ok()], call_deadline_seconds=20.0)
    client.complete([{"role": "user", "content": "x"}], tier="pro")
    assert api.timeouts[0] <= 20.0 < client.pro_timeout_seconds


def test_the_truncation_expansion_does_not_start_after_the_deadline(monkeypatch):
    truncated = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="{"), finish_reason="length")],
        usage=None,
    )
    client, api = _client([truncated, _ok()], call_deadline_seconds=0.0)
    # A zero budget still allows the first attempt's retry loop a 1 s floor, but never a second budget.
    with pytest.raises(RuntimeError, match="budget"):
        client.complete([{"role": "user", "content": "x"}])
    assert len(api.timeouts) <= 1
