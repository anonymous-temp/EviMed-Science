"""DeepSeek V4 configuration and routing contract tests."""

import asyncio
import json

import httpx
from openai import AuthenticationError

from config.settings import settings
from services.llm_service import LLMService


MESSAGES = [{"role": "user", "content": "test"}]


def test_deepseek_configuration_is_active():
    assert settings.LLM_PROVIDER == "deepseek"
    assert settings.DEEPSEEK_BASE_URL == "https://api.deepseek.com"
    assert settings.DEEPSEEK_FLASH_MODEL == "deepseek-flash"
    assert settings.DEEPSEEK_PRO_MODEL == "deepseek-flash"
    assert settings.JAVA_WS_URL == settings.JAVA_WS_URL.strip()
    assert settings.LLM_MAX_CONCURRENT == 4  # B10: independent modules run together (was 2)
    assert settings.LLM_MAX_RETRIES == 2
    assert settings.MODULE_TIMEOUT_SECONDS >= (
        settings.DEEPSEEK_PRO_TIMEOUT_SECONDS * settings.LLM_MAX_RETRIES + 30
    )


def test_flash_request_disables_thinking_and_keeps_temperature():
    service = LLMService()
    model, tier, timeout, kwargs = service._request_kwargs(
        messages=MESSAGES,
        model=None,
        model_tier="flash",
        temperature=0.2,
        max_tokens=1000,
        json_mode=True,
        stream=False,
    )

    assert model == "deepseek-flash"
    assert tier == "flash"
    assert timeout == settings.DEEPSEEK_FLASH_TIMEOUT_SECONDS
    assert kwargs["temperature"] == 0.2
    assert kwargs["max_tokens"] == 1000
    assert kwargs["extra_body"]["thinking"]["type"] == "disabled"
    assert kwargs["response_format"] == {"type": "json_object"}
    assert "reasoning_effort" not in kwargs


def test_pro_request_enables_thinking_and_reserves_reasoning_tokens():
    service = LLMService()
    model, tier, timeout, kwargs = service._request_kwargs(
        messages=MESSAGES,
        model=None,
        model_tier="pro",
        temperature=0.2,
        max_tokens=1000,
        json_mode=False,
        stream=True,
    )

    assert model == "deepseek-flash"
    assert tier == "pro"
    assert timeout == settings.DEEPSEEK_PRO_TIMEOUT_SECONDS
    assert kwargs["max_tokens"] == 5096
    assert kwargs["extra_body"]["thinking"]["type"] == "enabled"
    assert kwargs["reasoning_effort"] == "high"
    assert "temperature" not in kwargs


def test_unknown_model_tier_is_rejected():
    service = LLMService()
    try:
        service.model_for_tier("unknown")
    except ValueError as exc:
        assert "不支持" in str(exc)
    else:
        raise AssertionError("unknown model tier must raise ValueError")


def test_shared_model_id_keeps_the_requested_reasoning_tier(monkeypatch):
    monkeypatch.setattr(settings, "DEEPSEEK_FLASH_MODEL", "deepseek-flash")
    monkeypatch.setattr(settings, "DEEPSEEK_PRO_MODEL", "deepseek-flash")
    service = LLMService()

    model, tier, timeout, kwargs = service._request_kwargs(
        messages=MESSAGES,
        model=None,
        model_tier="flash",
        temperature=0.2,
        max_tokens=1000,
        json_mode=True,
        stream=False,
    )

    assert model == "deepseek-flash"
    assert tier == "flash"
    assert timeout == settings.DEEPSEEK_FLASH_TIMEOUT_SECONDS
    assert kwargs["extra_body"]["thinking"]["type"] == "disabled"
    assert "reasoning_effort" not in kwargs
    assert kwargs["temperature"] == 0.2
    assert kwargs["max_tokens"] == 1000


def test_deepseek_client_bypasses_system_proxy_environment(monkeypatch):
    captured = {}

    class FakeHttpClient:
        def __init__(self, **kwargs):
            captured["http"] = kwargs

    class FakeOpenAI:
        def __init__(self, **kwargs):
            captured["openai"] = kwargs

    monkeypatch.setattr(settings, "DEEPSEEK_API_KEY", "test-key")
    monkeypatch.setattr("services.llm_service.httpx.AsyncClient", FakeHttpClient)
    monkeypatch.setattr("services.llm_service.AsyncOpenAI", FakeOpenAI)

    LLMService()

    assert captured["http"]["trust_env"] is False
    assert isinstance(captured["openai"]["http_client"], FakeHttpClient)
    assert captured["openai"]["max_retries"] == 0


def test_managed_gateway_rotation_rebuilds_client_without_exposing_token(monkeypatch, tmp_path):
    model_config = tmp_path / "opencode.json"
    model_config.write_text(json.dumps({
        "provider": {
            "deepseek": {
                "options": {
                    "apiKey": "rotated-token",
                    "baseURL": "http://127.0.0.1:8798/internal/model/v1/",
                }
            }
        }
    }), encoding="utf-8")
    created = []

    class PreviousClient:
        async def close(self):
            self.closed = True

    previous = PreviousClient()

    def fake_new_client(api_key, base_url):
        created.append((api_key, base_url))
        return object()

    monkeypatch.setenv("EVIMED_MODEL_CONFIG_FILE", str(model_config))
    service = LLMService()
    service.client = previous
    service._client_api_key = "stale-token"
    monkeypatch.setattr(service, "_new_client", fake_new_client)

    refreshed = asyncio.run(service._refresh_managed_client(previous))

    assert refreshed is True
    assert created == [("rotated-token", "http://127.0.0.1:8798/internal/model/v1")]
    assert service._client_api_key == "rotated-token"
    assert previous.closed is True


def test_managed_gateway_rotation_does_not_retry_an_unchanged_token(monkeypatch, tmp_path):
    model_config = tmp_path / "opencode.json"
    model_config.write_text(json.dumps({
        "provider": {
            "deepseek": {
                "options": {"apiKey": "same-token", "baseURL": "http://127.0.0.1:8798/internal/model/v1"}
            }
        }
    }), encoding="utf-8")
    monkeypatch.setenv("EVIMED_MODEL_CONFIG_FILE", str(model_config))
    service = LLMService()
    service.client = object()
    service._client_api_key = "same-token"

    assert asyncio.run(service._refresh_managed_client(service.client)) is False


def test_401_retries_once_with_the_rotated_managed_gateway_token(monkeypatch, tmp_path):
    model_config = tmp_path / "opencode.json"
    model_config.write_text(json.dumps({
        "provider": {
            "deepseek": {
                "options": {"apiKey": "fresh-token", "baseURL": "http://127.0.0.1:8798/internal/model/v1"}
            }
        }
    }), encoding="utf-8")

    class Completions:
        def __init__(self, result=None):
            self.result = result

        async def create(self, **_kwargs):
            if self.result is None:
                response = httpx.Response(401, request=httpx.Request("POST", "http://gateway.test/chat"))
                raise AuthenticationError("expired", response=response, body={"error": "expired"})
            return self.result

    class FakeClient:
        def __init__(self, result=None):
            self.chat = type("Chat", (), {"completions": Completions(result)})()

        async def close(self):
            return None

    monkeypatch.setenv("EVIMED_MODEL_CONFIG_FILE", str(model_config))
    service = LLMService()
    service.client = FakeClient()
    service._client_api_key = "expired-token"
    monkeypatch.setattr(service, "_new_client", lambda *_args: FakeClient("fresh-response"))

    result = asyncio.run(service._create_completion_with_refresh({"model": "deepseek-flash"}, 2))

    assert result == "fresh-response"
    assert service._client_api_key == "fresh-token"



def test_gateway_policy_reserves_flash_reasoning_and_retries_truncation(monkeypatch, caplog):
    from types import SimpleNamespace

    monkeypatch.setenv("EVIMED_MODEL_GATEWAY_POLICY", "high-thinking")
    service = LLMService()
    service.client = object()
    requests = []

    async def completion(kwargs, timeout):
        requests.append(dict(kwargs))
        truncated = len(requests) == 1
        return SimpleNamespace(choices=[SimpleNamespace(
            message=SimpleNamespace(content="partial" if truncated else "complete"),
            finish_reason="length" if truncated else "stop",
        )])

    monkeypatch.setattr(service, "_create_completion_with_refresh", completion)
    with caplog.at_level("INFO"):
        assert asyncio.run(service.complete_messages(MESSAGES, model_tier="flash", max_tokens=2000)) == "complete"
    assert [request["max_tokens"] for request in requests] == [6096, 12192]
    assert "tier=flash thinking=enabled" in caplog.text
    for request in requests:
        assert request["model"] == "deepseek-flash"
        assert request["extra_body"]["thinking"] == {"type": "enabled"}
        assert request["reasoning_effort"] == "high"
        assert request["timeout"] == settings.DEEPSEEK_PRO_TIMEOUT_SECONDS
        assert "temperature" not in request

    _, tier, _, stream_request = service._request_kwargs(
        messages=MESSAGES, model=None, model_tier="flash", temperature=0.2,
        max_tokens=2000, json_mode=False, stream=True,
    )
    assert tier == "flash"
    assert stream_request["max_tokens"] == 6096
    assert stream_request["reasoning_effort"] == "high"


def test_every_billed_response_is_counted_for_the_evimed_usage_ledger(monkeypatch):
    """The runner reports these totals, and EviMed records them per job.

    A truncated answer is retried with a larger budget, and both were billed.
    A stream carries usage only when asked for it, in its last chunk.
    """
    from types import SimpleNamespace

    from services import llm_usage as provider_usage

    provider_usage.reset()
    monkeypatch.setenv("EVIMED_MODEL_GATEWAY_POLICY", "high-thinking")
    service = LLMService()
    service.client = object()
    calls = []

    async def completion(kwargs, timeout):
        calls.append(kwargs)
        truncated = len(calls) == 1
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="partial" if truncated else "complete"),
                                     finish_reason="length" if truncated else "stop")],
            usage=SimpleNamespace(prompt_tokens=400, prompt_cache_hit_tokens=300, prompt_cache_miss_tokens=100,
                                  completion_tokens=50),
        )

    monkeypatch.setattr(service, "_create_completion_with_refresh", completion)
    assert asyncio.run(service.complete_messages(MESSAGES, model_tier="flash", max_tokens=2000)) == "complete"
    assert provider_usage.snapshot() == {
        "requests": 2, "cacheHitTokens": 600, "cacheMissTokens": 200, "outputTokens": 100, "model": "deepseek-flash",
    }

    async def stream_completion(kwargs, timeout):
        assert kwargs["stream_options"] == {"include_usage": True}

        async def chunks():
            yield SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content="答"), finish_reason=None)],
                                  usage=None)
            yield SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content=""), finish_reason="stop")],
                                  usage=None)
            yield SimpleNamespace(choices=[], usage=SimpleNamespace(prompt_tokens=30, completion_tokens=7))

        return chunks()

    monkeypatch.setattr(service, "_create_completion_with_refresh", stream_completion)

    async def drain():
        return "".join([part async for part in service.stream_messages(MESSAGES, model_tier="flash")])

    assert asyncio.run(drain()) == "答"
    assert provider_usage.snapshot()["requests"] == 3
    assert provider_usage.snapshot()["cacheMissTokens"] == 230, "a stream that does not split its prompt is all misses"
    provider_usage.reset()


def test_managed_choice_reaches_request_payload(monkeypatch):
    for effort in ("off", "low", "high", "max"):
        monkeypatch.setenv("EVIMED_MODEL_GATEWAY_POLICY", "managed-thinking")
        monkeypatch.setenv("LLM_REASONING_EFFORT", effort)
        service = LLMService()
        for tier in ("flash", "pro"):
            _, _, _, request = service._request_kwargs(messages=MESSAGES, model=None, model_tier=tier,
                temperature=0.2, max_tokens=1000, json_mode=False, stream=False)
            assert request["extra_body"]["thinking"]["type"] == ("disabled" if effort == "off" else "enabled")
            assert request.get("reasoning_effort") == (None if effort == "off" else effort)
