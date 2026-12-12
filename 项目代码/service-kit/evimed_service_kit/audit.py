"""The service side of the central audit trail.

Every event is first appended to a local outbox file, then delivered in batches
to the control plane (``POST /internal/service-audit/v1/events``) by a
background thread. Delivery that fails is retried with back-off; nothing is
dropped because the control plane was unreachable. An event the control plane
refuses as malformed goes to ``rejected.jsonl`` so it can never block the ones
behind it. Without a delivery URL the outbox is the trail: events are kept in
daily ``audit-YYYY-MM-DD.jsonl`` files in the spool directory.

The checks here mirror the control plane's (``serviceAudit.mjs``) so a batch is
not refused for a field the service could have fixed.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping

log = logging.getLogger("evimed_service_kit.audit")

OUTCOMES = frozenset({"success", "denied", "failed"})
ACTION_PATTERN = re.compile(r"^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_-]*){1,4}$")
SERVICE_PATTERN = re.compile(r"^[a-z][a-z0-9-]{1,47}$")
USER_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$")
TOKEN_ID_PATTERN = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
CONTROL = re.compile(r"[\x00-\x1f\x7f]")
MAX_DETAIL_BYTES = 4096
MAX_BATCH = 200


class DeliveryRefused(Exception):
    """The control plane answered 400: the batch holds an event it will never accept."""


def _text(value: object, limit: int) -> str | None:
    if value is None or value == "":
        return None
    text = CONTROL.sub(" ", str(value))[:limit]
    return text or None


def _detail(value: Mapping[str, Any] | None) -> dict[str, Any]:
    if not value:
        return {}
    try:
        detail = json.loads(json.dumps(dict(value), ensure_ascii=False, default=str))
    except (TypeError, ValueError):
        return {"unserializable": True}
    if len(json.dumps(detail, ensure_ascii=False).encode("utf-8")) <= MAX_DETAIL_BYTES:
        return detail
    return {"truncated": True, "keys": sorted(str(key) for key in detail)[:20]}


def build_event(
    action: str,
    outcome: str,
    *,
    user_id: str | None = None,
    token_id: str | None = None,
    actor_kind: str | None = None,
    resource_type: str | None = None,
    resource_id: object = None,
    status_code: int | None = None,
    request_id: str | None = None,
    client_ip: str | None = None,
    user_agent: str | None = None,
    detail: Mapping[str, Any] | None = None,
    clock: Callable[[], float] = time.time,
) -> dict[str, Any]:
    """One event in the control plane's shape. A bad action or outcome is a bug in the caller and raises."""
    if not ACTION_PATTERN.fullmatch(action) or len(action) > 96:
        raise ValueError(f"audit action {action!r} does not match {ACTION_PATTERN.pattern}")
    if outcome not in OUTCOMES:
        raise ValueError(f"audit outcome must be one of {sorted(OUTCOMES)}")
    extra: dict[str, Any] = {}
    if user_id is not None and not USER_ID_PATTERN.fullmatch(str(user_id)):
        # Never lose the actor, never send a value the trail refuses.
        extra["userDigest"] = hashlib.sha256(str(user_id).encode("utf-8")).hexdigest()[:16]
        user_id = None
    kind = actor_kind or ("user" if user_id else "anonymous")
    if kind == "user" and not user_id:
        kind = "anonymous"
    ip = None
    if client_ip:
        try:
            ip = str(ipaddress.ip_address(str(client_ip).strip()))
        except ValueError:
            ip = None
    status = status_code if isinstance(status_code, int) and 100 <= status_code <= 599 else None
    merged = {**_detail(detail), **extra}
    return {
        "id": str(uuid.uuid4()),
        "occurredAt": datetime.fromtimestamp(clock(), timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "action": action,
        "outcome": outcome,
        "actorKind": kind,
        "userId": user_id,
        "tokenId": token_id if token_id and TOKEN_ID_PATTERN.fullmatch(token_id) else None,
        "resourceType": _text(resource_type, 64),
        "resourceId": _text(resource_id, 200),
        "statusCode": status,
        "requestId": request_id if request_id and REQUEST_ID_PATTERN.fullmatch(request_id) else None,
        "clientIp": ip,
        "userAgent": _text(user_agent, 300),
        "detail": _detail(merged),
    }


def _http_send(url: str, service_id: str, secret: str, timeout: float) -> Callable[[list[dict[str, Any]]], None]:
    def send(events: list[dict[str, Any]]) -> None:
        body = json.dumps({"events": events}, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(url, data=body, method="POST", headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {secret}",
            "X-EviMed-Service": service_id,
        })
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - operator-configured URL
                response.read(4096)
        except urllib.error.HTTPError as error:
            if error.code == 400:
                raise DeliveryRefused(str(error.code)) from None
            raise
    return send


class AuditTrail:
    """Record events now; deliver them when the control plane can take them."""

    def __init__(
        self,
        service_id: str,
        *,
        spool_dir: str | os.PathLike[str],
        url: str | None = None,
        secret: str | None = None,
        send: Callable[[list[dict[str, Any]]], None] | None = None,
        clock: Callable[[], float] = time.time,
        flush_interval: float = 2.0,
        batch_size: int = 100,
        timeout: float = 10.0,
        start_thread: bool = True,
    ) -> None:
        if not SERVICE_PATTERN.fullmatch(service_id):
            raise ValueError(f"invalid service id {service_id!r}")
        self.service_id = service_id
        self.spool = Path(spool_dir)
        self.spool.mkdir(parents=True, exist_ok=True, mode=0o700)
        (self.spool / "outbox").mkdir(exist_ok=True, mode=0o700)
        self.clock = clock
        self.batch_size = max(1, min(MAX_BATCH, batch_size))
        self.flush_interval = flush_interval
        if send is None and url:
            if not secret:
                raise ValueError("delivering audit events needs the service's credential")
            send = _http_send(url, service_id, secret, timeout)
        self._send = send
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._backoff = 0.0
        self._next_attempt = 0.0
        self.delivered = 0
        self.rejected = 0
        self._thread: threading.Thread | None = None
        if self._send is not None and start_thread:
            self._thread = threading.Thread(target=self._run, name=f"audit-{service_id}", daemon=True)
            self._thread.start()

    @property
    def delivering(self) -> bool:
        return self._send is not None

    def record(self, action: str, outcome: str, **fields: Any) -> str:
        """Write one event to the outbox (or the local trail) and return its id."""
        event = build_event(action, outcome, clock=self.clock, **fields)
        line = json.dumps(event, ensure_ascii=False) + "\n"
        target = self.spool / "pending.jsonl" if self.delivering else self.spool / f"audit-{event['occurredAt'][:10]}.jsonl"
        with self._lock:
            fd = os.open(target, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
            try:
                os.write(fd, line.encode("utf-8"))
            finally:
                os.close(fd)
        return str(event["id"])

    def _rotate_pending(self) -> None:
        pending = self.spool / "pending.jsonl"
        with self._lock:
            if not pending.exists() or pending.stat().st_size == 0:
                return
            target = self.spool / "outbox" / f"batch-{time.time_ns()}-{uuid.uuid4().hex[:8]}.jsonl"
            os.replace(pending, target)

    def flush(self) -> int:
        """Deliver everything waiting, now. Returns how many events were accepted."""
        if self._send is None:
            return 0
        self._rotate_pending()
        delivered = 0
        for path in sorted((self.spool / "outbox").glob("batch-*.jsonl")):
            events = []
            for raw in path.read_text(encoding="utf-8").splitlines():
                try:
                    events.append(json.loads(raw))
                except ValueError:
                    self._dead_letter([{"unreadable": raw[:2000]}])
            done = 0
            try:
                while done < len(events):
                    chunk = events[done:done + self.batch_size]
                    try:
                        self._send(chunk)
                    except DeliveryRefused:
                        self._deliver_one_by_one(chunk)
                    done += len(chunk)
                    delivered += len(chunk)
            except Exception as error:  # unreachable or 5xx: keep what is left, try again later
                self.delivered += delivered
                if done:
                    remaining = events[done:]
                    path.write_text("".join(json.dumps(item, ensure_ascii=False) + "\n" for item in remaining), encoding="utf-8")
                raise error
            path.unlink(missing_ok=True)
        self.delivered += delivered
        return delivered

    def _deliver_one_by_one(self, chunk: list[dict[str, Any]]) -> None:
        for event in chunk:
            try:
                self._send([event])
            except DeliveryRefused:
                self._dead_letter([event])

    def _dead_letter(self, events: list[dict[str, Any]]) -> None:
        self.rejected += len(events)
        log.warning("audit events refused by the control plane", extra={"count": len(events)})
        with (self.spool / "rejected.jsonl").open("a", encoding="utf-8") as handle:
            for event in events:
                handle.write(json.dumps(event, ensure_ascii=False) + "\n")

    def _run(self) -> None:
        while not self._stop.wait(self.flush_interval):
            if time.monotonic() < self._next_attempt:
                continue
            try:
                self.flush()
                self._backoff = 0.0
            except Exception as error:
                self._backoff = min(300.0, max(self.flush_interval, self._backoff * 2 or 5.0))
                self._next_attempt = time.monotonic() + self._backoff
                log.warning("audit delivery deferred: %s", type(error).__name__)

    def close(self, timeout: float = 5.0) -> None:
        """Stop the sender after one last attempt to deliver."""
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout)
        if self._send is not None:
            try:
                self.flush()
            except Exception:
                log.warning("audit events left in the outbox for the next start")
