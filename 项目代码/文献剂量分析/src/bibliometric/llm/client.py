"""Shared DeepSeek V4 client for sync, async, JSON, and streaming calls."""

from __future__ import annotations

import json
import logging
import os
import time
from pathlib import Path
from typing import Any, AsyncIterator

from dotenv import load_dotenv

from . import usage as provider_usage
from .. import job_runtime


_ROOT = Path(__file__).resolve().parents[3]
load_dotenv(_ROOT / ".env", override=False)
load_dotenv(_ROOT / "deploy.env", override=False)

logger = logging.getLogger(__name__)


class DeepSeekClient:
    """One routing and reliability contract for all bibliometric LLM calls."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        flash_model: str | None = None,
        pro_model: str | None = None,
        pro_reasoning_reserve_tokens: int | None = None,
        max_output_tokens: int | None = None,
        pro_timeout_seconds: float | None = None,
    ):
        self.api_key = api_key if api_key is not None else os.getenv("DEEPSEEK_API_KEY", "")
        self.base_url = base_url or os.getenv(
            "DEEPSEEK_BASE_URL", "https://api.deepseek.com"
        )
        self.flash_model = flash_model or os.getenv(
            "DEEPSEEK_FLASH_MODEL", "deepseek-flash"
        )
        self.pro_model = pro_model or os.getenv(
            "DEEPSEEK_PRO_MODEL", "deepseek-flash"
        )
        self.pro_reasoning_reserve_tokens = (
            pro_reasoning_reserve_tokens
            if pro_reasoning_reserve_tokens is not None
            else int(os.getenv("DEEPSEEK_PRO_REASONING_RESERVE_TOKENS", "4096"))
        )
        self.max_output_tokens = (
            max_output_tokens
            if max_output_tokens is not None
            else int(os.getenv("DEEPSEEK_MAX_OUTPUT_TOKENS", "384000"))
        )
        self.pro_timeout_seconds = (
            pro_timeout_seconds
            if pro_timeout_seconds is not None
            else float(os.getenv("DEEPSEEK_PRO_TIMEOUT_SECONDS", "300"))
        )
        self.flash_timeout_seconds = float(
            os.getenv("DEEPSEEK_FLASH_TIMEOUT_SECONDS", "60")
        )
        # One call's total wait, over every attempt, retry and truncation expansion. The
        # SDK's own retries (default 2) times this loop's attempts used to stack to
        # 15+ minutes of silence before a provider hang was reported.
        self.call_deadline_seconds = float(os.getenv("DEEPSEEK_CALL_DEADLINE_SECONDS", "480"))
        # The managed launcher supplies the gateway policy independently of logical tier.
        managed = os.getenv("EVIMED_MODEL_GATEWAY_POLICY") in {"high-thinking", "managed-thinking"}
        self._gateway_effort = os.getenv("LLM_REASONING_EFFORT", "high") if managed else None
        if self._gateway_effort is not None and self._gateway_effort not in {"off", "low", "high", "max"}:
            raise ValueError("Invalid managed reasoning effort")
        self._sync_client = None
        self._async_client = None

    @classmethod
    def from_config(cls, config) -> "DeepSeekClient":
        """Build a client from the bibliometric Config dataclass."""
        return cls(
            api_key=config.deepseek_api_key,
            base_url=config.deepseek_base_url,
            flash_model=config.deepseek_flash_model,
            pro_model=config.deepseek_pro_model,
            pro_reasoning_reserve_tokens=config.deepseek_pro_reasoning_reserve_tokens,
            max_output_tokens=config.deepseek_max_output_tokens,
            pro_timeout_seconds=config.deepseek_pro_timeout_seconds,
        )

    @property
    def available(self) -> bool:
        return bool(self.api_key)

    def _require_key(self) -> None:
        if not self.api_key:
            raise ValueError("DEEPSEEK_API_KEY is not configured")

    def model_for_tier(self, tier: str = "pro") -> str:
        if tier == "flash":
            return self.flash_model
        if tier == "pro":
            return self.pro_model
        raise ValueError(f"Unsupported DeepSeek model tier: {tier}")

    def _uses_reasoning(self, tier: str) -> bool:
        return self._gateway_effort != "off" if self._gateway_effort is not None else tier == "pro"

    def effective_max_tokens(self, tier: str, answer_tokens: int) -> int:
        if not self._uses_reasoning(tier):
            return answer_tokens
        return min(
            self.max_output_tokens,
            max(
                answer_tokens * 2,
                answer_tokens + self.pro_reasoning_reserve_tokens,
            ),
        )

    def expanded_max_tokens(self, tier: str, current_tokens: int) -> int:
        if not self._uses_reasoning(tier):
            return current_tokens
        return min(self.max_output_tokens, current_tokens * 2)

    def _get_sync_client(self):
        self._require_key()
        if self._sync_client is None:
            import httpx
            from openai import OpenAI

            self._sync_client = OpenAI(
                api_key=self.api_key,
                base_url=self.base_url,
                max_retries=0,  # one bounded retry loop (_create), not the SDK's hidden stack
                http_client=httpx.Client(
                    trust_env=False,
                    timeout=self.pro_timeout_seconds,
                ),
            )
        return self._sync_client

    def _get_async_client(self):
        self._require_key()
        if self._async_client is None:
            import httpx
            from openai import AsyncOpenAI

            self._async_client = AsyncOpenAI(
                api_key=self.api_key,
                base_url=self.base_url,
                max_retries=0,
                http_client=httpx.AsyncClient(
                    trust_env=False,
                    timeout=self.pro_timeout_seconds,
                ),
            )
        return self._async_client

    def _request_kwargs(
        self,
        messages: list[dict[str, str]],
        *,
        tier: str,
        temperature: float,
        max_tokens: int,
        json_mode: bool,
        stream: bool,
    ) -> tuple[str, dict[str, Any]]:
        model = self.model_for_tier(tier)
        thinking_enabled = self._uses_reasoning(tier)
        kwargs: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "max_tokens": self.effective_max_tokens(tier, max_tokens),
            "stream": stream,
            "timeout": (
                self.pro_timeout_seconds if thinking_enabled else self.flash_timeout_seconds
            ),
            "extra_body": {
                "thinking": {"type": "enabled" if thinking_enabled else "disabled"}
            },
        }
        if thinking_enabled:
            kwargs["reasoning_effort"] = self._gateway_effort or "high"
        else:
            kwargs["temperature"] = temperature
        if json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        if stream:
            kwargs["stream_options"] = {"include_usage": True}
        return model, kwargs

    def complete(
        self,
        messages: list[dict[str, str]],
        *,
        tier: str = "pro",
        temperature: float = 0.3,
        max_tokens: int = 4096,
        json_mode: bool = False,
    ) -> str:
        """Run a synchronous completion with one Pro truncation expansion."""
        start_time = time.perf_counter()
        model, kwargs = self._request_kwargs(
            messages,
            tier=tier,
            temperature=temperature,
            max_tokens=max_tokens,
            json_mode=json_mode,
            stream=False,
        )
        budgets = [kwargs["max_tokens"]]
        expanded = self.expanded_max_tokens(tier, kwargs["max_tokens"])
        if expanded > kwargs["max_tokens"]:
            budgets.append(expanded)

        last_issue = ""
        client = self._get_sync_client()
        deadline = job_runtime.Deadline(self.call_deadline_seconds)
        for budget in budgets:
            if deadline.expired:
                last_issue = (
                    f"{last_issue + '; ' if last_issue else ''}"
                    f"DeepSeek call budget of {self.call_deadline_seconds:.0f}s was spent (model={model})"
                )
                break
            kwargs["max_tokens"] = budget
            response = self._create(client, kwargs, deadline)
            # Billed whether or not the answer is usable, a truncated one
            # included, so counted before it is judged (evimed_runner).
            provider_usage.record(getattr(response, "usage", None), model)
            choice = response.choices[0]
            content = choice.message.content
            finish_reason = getattr(choice, "finish_reason", None)
            if finish_reason == "length":
                last_issue = (
                    "DeepSeek response was truncated "
                    f"(model={model}, request_max_tokens={budget})"
                )
                continue
            if not content or not content.strip():
                last_issue = (
                    "DeepSeek returned empty content "
                    f"(model={model}, request_max_tokens={budget})"
                )
                continue
            self._log_completion(
                model, tier, finish_reason, response, time.perf_counter() - start_time
            )
            return content
        raise RuntimeError(last_issue)

    @staticmethod
    def _transient(error: BaseException) -> bool:
        """Worth asking again: a dropped connection, a rate limit or a 5xx.

        A timeout is not: it already spent its share of the budget, and asking
        again would only stack another full wait.
        """
        try:
            import openai
        except ImportError:  # pragma: no cover
            return False
        if isinstance(error, openai.APITimeoutError):
            return False
        return isinstance(error, (openai.APIConnectionError, openai.RateLimitError, openai.InternalServerError))

    def _create(self, client, kwargs: dict[str, Any], deadline) -> Any:
        """``chat.completions.create`` inside the call's total budget, one retry at most."""

        def attempt(remaining: float):
            call = dict(kwargs)
            call["timeout"] = max(1.0, min(float(kwargs["timeout"]), remaining))
            return client.chat.completions.create(**call)

        return job_runtime.retry_until_deadline(
            attempt,
            deadline_seconds=max(1.0, deadline.remaining()),
            max_attempts=2,
            base_delay=2.0,
            retry_on=(Exception,),
            is_retryable=self._transient,
            sleep=self._retry_sleep,
        )

    def _retry_sleep(self, seconds: float) -> None:
        time.sleep(seconds)

    async def astream(
        self,
        messages: list[dict[str, str]],
        *,
        tier: str = "pro",
        temperature: float = 0.3,
        max_tokens: int = 4096,
        json_mode: bool = False,
    ) -> AsyncIterator[str]:
        """Yield final-answer deltas and validate the completed stream."""
        start_time = time.perf_counter()
        model, kwargs = self._request_kwargs(
            messages,
            tier=tier,
            temperature=temperature,
            max_tokens=max_tokens,
            json_mode=json_mode,
            stream=True,
        )
        stream = await self._get_async_client().chat.completions.create(**kwargs)
        has_content = False
        finish_reason = None
        input_tokens = 0
        output_tokens = 0
        final_usage = None
        async for chunk in stream:
            usage = getattr(chunk, "usage", None)
            if usage:
                final_usage = usage
                input_tokens = getattr(usage, "prompt_tokens", input_tokens)
                output_tokens = getattr(usage, "completion_tokens", output_tokens)
            if not chunk.choices:
                continue
            choice = chunk.choices[0]
            if getattr(choice, "finish_reason", None):
                finish_reason = choice.finish_reason
            content = getattr(choice.delta, "content", None)
            if content:
                has_content = True
                yield content
        # The stream's usage arrives in its last chunk; a truncated or empty
        # stream was billed all the same.
        provider_usage.record(final_usage, model)
        if finish_reason == "length":
            raise RuntimeError(
                "DeepSeek stream was truncated "
                f"(model={model}, request_max_tokens={kwargs['max_tokens']})"
            )
        if not has_content:
            raise RuntimeError(
                "DeepSeek returned empty stream "
                f"(model={model}, request_max_tokens={kwargs['max_tokens']})"
            )
        logger.info(
            "DeepSeek stream completed: service=bibliometric_analysis model=%s "
            "tier=%s thinking=%s latency_seconds=%.3f input_tokens=%s "
            "output_tokens=%s finish_reason=%s",
            model,
            tier,
            "enabled" if self._uses_reasoning(tier) else "disabled",
            time.perf_counter() - start_time,
            input_tokens,
            output_tokens,
            finish_reason,
        )

    @staticmethod
    def parse_json(text: str) -> dict | list:
        text = text.strip()
        if text.startswith("```"):
            text = text.split("```", 2)[1]
            if text.startswith("json"):
                text = text[4:]
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            for start_char, end_char in (("{", "}"), ("[", "]")):
                start, end = text.find(start_char), text.rfind(end_char)
                if start >= 0 and end > start:
                    try:
                        return json.loads(text[start : end + 1])
                    except json.JSONDecodeError:
                        continue
        raise ValueError("DeepSeek response did not contain valid JSON")

    def _log_completion(
        self,
        model: str,
        tier: str,
        finish_reason: str | None,
        response,
        latency_seconds: float,
    ) -> None:
        usage = getattr(response, "usage", None)
        logger.info(
            "DeepSeek call completed: service=bibliometric_analysis model=%s "
            "tier=%s thinking=%s latency_seconds=%.3f input_tokens=%s "
            "output_tokens=%s finish_reason=%s",
            model,
            tier,
            "enabled" if self._uses_reasoning(tier) else "disabled",
            latency_seconds,
            getattr(usage, "prompt_tokens", 0) if usage else 0,
            getattr(usage, "completion_tokens", 0) if usage else 0,
            finish_reason,
        )
