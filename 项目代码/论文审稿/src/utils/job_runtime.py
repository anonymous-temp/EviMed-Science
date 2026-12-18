"""Progress and bounded-wait helpers for a specialist engine's job runner.

Standard library only, no relative imports: this file is copied verbatim to the
engines whose runners cannot import the service kit (each runs from its own
directory and requirements). ``tests/test_job_runtime.py`` fails when a copy
differs from this file, so there is one implementation.

``write_job_progress`` publishes the job's phase for the managed adapter that
polls it from outside (``EVIMED_JOB_PROGRESS_FILE``). The adapter reads
``{"stage", "percent"}`` (stage at most 200 printable characters, percent an
int 0-100, file at most 4 KiB) and ignores other keys; the extra keys carry the
counts, a message and the name of a file the reader can already open.

``retry_until_deadline`` is the bounded retry every network call should use:
attempts and the total wait are both capped, and no sleep is ever taken past the
deadline.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from typing import Any, Callable, Iterable, Mapping

#: Where the managed adapter reads this job's stage while it runs.
PROGRESS_ENV = "EVIMED_JOB_PROGRESS_FILE"
#: The adapter ignores a file larger than this.
PROGRESS_LIMIT_BYTES = 4 * 1024
STAGE_LIMIT = 200
MESSAGE_LIMIT = 200
FIRST_LOOK_LIMIT = 200
COUNT_LIMIT = 24

_LAST_PERCENT: dict[str, int] = {}


def _clean(text: Any, limit: int) -> str:
    """One printable line of at most ``limit`` characters."""
    text = "".join(ch if ch.isprintable() else " " for ch in str(text or ""))
    return " ".join(text.split())[:limit]


def _clean_counts(counts: Mapping[str, Any] | None) -> dict[str, int]:
    cleaned: dict[str, int] = {}
    for key, value in (counts or {}).items():
        # bool is an int subclass, and a flag is not a count.
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        if isinstance(value, float) and value != value:
            continue
        name = _clean(key, 40)
        if name and len(cleaned) < COUNT_LIMIT:
            cleaned[name] = int(value)
    return cleaned


def _clean_first_look(value: Any) -> str | None:
    """A relative file name inside the job's output folder, or nothing."""
    text = _clean(value, FIRST_LOOK_LIMIT)
    if not text or text.startswith(("/", "\\")) or ".." in text.replace("\\", "/").split("/"):
        return None
    return text


def write_job_progress(
    phase: str,
    counts: Mapping[str, Any] | None = None,
    message: str = "",
    first_look: str | None = None,
    *,
    percent: int | None = None,
    path: str | os.PathLike | None = None,
) -> bool:
    """Publish the job's phase atomically; True when the file was replaced.

    Progress is best effort and never raises: an unset ``EVIMED_JOB_PROGRESS_FILE``,
    an empty phase or an unwritable directory returns False and the job goes on.
    ``percent`` never goes backwards for one file within one process, so a late
    update from a slow step cannot make the bar retreat.
    """
    target = str(path if path is not None else os.environ.get(PROGRESS_ENV, "")).strip()
    stage = _clean(phase, STAGE_LIMIT)
    if not target or not stage:
        return False
    payload: dict[str, Any] = {"stage": stage}
    if percent is not None:
        try:
            value = max(0, min(100, int(percent)))
        except (TypeError, ValueError, OverflowError):
            value = None
        if value is not None:
            value = max(value, _LAST_PERCENT.get(target, 0))
            _LAST_PERCENT[target] = value
            payload["percent"] = value
    cleaned = _clean_counts(counts)
    if cleaned:
        payload["counts"] = cleaned
    note = _clean(message, MESSAGE_LIMIT)
    if note:
        payload["message"] = note
    look = _clean_first_look(first_look)
    if look:
        payload["firstLook"] = look
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if len(data) > PROGRESS_LIMIT_BYTES:
        # The mandatory part always fits; drop the optional keys that do not.
        data = json.dumps({k: payload[k] for k in ("stage", "percent") if k in payload}, ensure_ascii=False).encode("utf-8")
    directory, name = os.path.split(target)
    # A fresh name, never followed: the directory is inside the job's workspace.
    temporary = os.path.join(directory, f".{name}.{secrets.token_hex(8)}.tmp")
    try:
        descriptor = os.open(
            temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600
        )
        try:
            os.write(descriptor, data)
        finally:
            os.close(descriptor)
        os.replace(temporary, target)
    except OSError:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        return False
    return True


class DeadlineExceeded(TimeoutError):
    """The total budget for an operation ran out before it succeeded."""


class Deadline:
    """A total wait budget shared by every attempt and sleep of one operation."""

    def __init__(self, seconds: float, *, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._end = clock() + max(0.0, float(seconds))

    def remaining(self) -> float:
        return max(0.0, self._end - self._clock())

    @property
    def expired(self) -> bool:
        return self.remaining() <= 0.0


def retry_until_deadline(
    operation: Callable[[float], Any],
    *,
    deadline_seconds: float,
    max_attempts: int = 3,
    base_delay: float = 1.0,
    max_delay: float = 30.0,
    retry_on: Iterable[type[BaseException]] = (Exception,),
    is_retryable: Callable[[BaseException], bool] | None = None,
    on_retry: Callable[[int, BaseException, float], None] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> Any:
    """Call ``operation(remaining_seconds)`` until it returns, within a total budget.

    ``operation`` receives the seconds left so it can cap its own network
    timeout. Attempts and total time are both bounded; the delay doubles from
    ``base_delay`` up to ``max_delay`` and is never slept past the deadline. The
    last error is re-raised unchanged when attempts or the budget run out, so
    the caller sees the real failure; ``DeadlineExceeded`` is raised only when
    the budget was gone before the first attempt. Repeating the operation must be
    safe: only reads and idempotent writes belong here.
    """
    classes = tuple(retry_on)
    deadline = Deadline(deadline_seconds, clock=clock)
    attempts = max(1, int(max_attempts))
    if deadline.expired:
        raise DeadlineExceeded("the budget was spent before the first attempt")
    for attempt in range(1, attempts + 1):
        try:
            return operation(deadline.remaining())
        except classes as error:  # noqa: PERF203 - the loop is the point
            if attempt >= attempts or (is_retryable is not None and not is_retryable(error)):
                raise
            delay = min(max_delay, base_delay * (2 ** (attempt - 1)))
            if delay >= deadline.remaining():
                raise
            if on_retry is not None:
                on_retry(attempt, error, delay)
            sleep(delay)
    raise AssertionError("unreachable")  # pragma: no cover
