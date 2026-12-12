"""Closed-decision judge calls, run together, answered per call.

The judge client (``evimed_judge.ask``) answers one record at a time and carries its own
15-second request time-out; it reports every failure as "no verdict". What this module adds
is what a loop of such calls lacked: the calls run on a pool bounded by one number, a call
that *raises* is retried a bounded number of times with a growing interval, a failure of one
call is recorded for that call and never stops the others, the result is keyed by the
caller's own key (so it does not depend on the order the calls finish in), and a job that is
being stopped reaches the pool through ``cancel`` so no queued call is started afterwards.
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Callable, Dict, Hashable, Optional, Sequence, Tuple

from config.settings import settings

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class JudgeOutcome:
    """What one call came to. ``failure`` is None when the judge answered, with a verdict or with none."""

    verdict: Any = None
    failure: Optional[str] = None


def _one(
    ask: Callable[[str, dict], Any],
    site: str,
    payload: dict,
    attempts: int,
    backoff: float,
    cancel: Optional[threading.Event],
    sleep: Callable[[float], None],
) -> JudgeOutcome:
    last = ""
    for attempt in range(attempts):
        if cancel is not None and cancel.is_set():
            return JudgeOutcome(failure="cancelled")
        try:
            return JudgeOutcome(verdict=ask(site, payload))
        except Exception as error:  # one call's failure belongs to that call
            last = type(error).__name__
            logger.warning("[judge] %s call failed (attempt %d/%d): %s", site, attempt + 1, attempts, last)
        if attempt < attempts - 1:
            pause = backoff * (2 ** attempt)
            if cancel is not None:
                cancel.wait(pause)
            else:
                sleep(pause)
    return JudgeOutcome(failure=f"error:{last}")


def run_judge_calls(
    ask: Callable[[str, dict], Any],
    calls: Sequence[Tuple[Hashable, str, dict]],
    *,
    workers: int,
    attempts: Optional[int] = None,
    backoff: Optional[float] = None,
    cancel: Optional[threading.Event] = None,
    sleep: Callable[[float], None] = time.sleep,
) -> Dict[Hashable, JudgeOutcome]:
    """Run ``calls`` (key, site, payload) on at most ``workers`` threads; answer per key, in call order."""
    keys = [key for key, _site, _payload in calls]
    if len(set(keys)) != len(keys):
        raise ValueError("judge call keys must be unique")
    if not calls:
        return {}
    attempts = max(1, settings.JUDGE_CALL_ATTEMPTS if attempts is None else attempts)
    backoff = max(0.0, settings.JUDGE_RETRY_BACKOFF_SECONDS if backoff is None else backoff)
    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(calls)))) as pool:
        futures = [
            pool.submit(_one, ask, site, payload, attempts, backoff, cancel, sleep)
            for _key, site, payload in calls
        ]
        return {key: future.result() for key, future in zip(keys, futures)}


async def off_loop(function: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    """Run ``function(*args, cancel=<Event>, **kwargs)`` in a thread without holding the event loop.

    When the awaiting task is cancelled (the whole-job deadline, a cancelled job) the event is
    set, so the calls of the pool that have not started never start.
    """
    cancel = threading.Event()
    try:
        return await asyncio.to_thread(function, *args, cancel=cancel, **kwargs)
    except asyncio.CancelledError:
        cancel.set()
        raise
