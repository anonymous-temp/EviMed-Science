from __future__ import annotations

import json
from pathlib import Path

import pytest

from evimed_service_kit.audit import AuditTrail, DeliveryRefused, build_event


def lines(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


def test_events_match_what_the_control_plane_accepts() -> None:
    event = build_event("peer-review.job.submit", "success", user_id="alice", resource_type="job", resource_id="j1",
                        status_code=202, client_ip="203.0.113.7", user_agent="ua\nwith break", request_id="req_1")
    assert event["actorKind"] == "user"
    assert event["occurredAt"].endswith("Z")
    assert "\n" not in event["userAgent"]
    odd = build_event("peer-review.job.submit", "denied", user_id="has spaces", client_ip="not-an-ip", status_code=42)
    assert odd["userId"] is None and odd["actorKind"] == "anonymous" and odd["detail"]["userDigest"]
    assert odd["clientIp"] is None and odd["statusCode"] is None
    big = build_event("peer-review.job.submit", "success", detail={"blob": "x" * 10_000})
    assert big["detail"]["truncated"] is True
    with pytest.raises(ValueError):
        build_event("Submit", "success")
    with pytest.raises(ValueError):
        build_event("peer-review.job.submit", "maybe")


def test_without_a_delivery_url_the_spool_is_the_trail(tmp_path: Path) -> None:
    trail = AuditTrail("peer-review", spool_dir=tmp_path)
    trail.record("peer-review.job.submit", "success", user_id="alice")
    daily = list(tmp_path.glob("audit-*.jsonl"))
    assert len(daily) == 1
    assert lines(daily[0])[0]["action"] == "peer-review.job.submit"
    assert oct(daily[0].stat().st_mode & 0o777) == oct(0o600)


def test_delivery_survives_an_outage_and_sends_each_event_once(tmp_path: Path) -> None:
    sent: list[dict] = []
    down = {"value": True}

    def send(events: list[dict]) -> None:
        if down["value"]:
            raise OSError("unreachable")
        sent.extend(events)

    trail = AuditTrail("peer-review", spool_dir=tmp_path, send=send, start_thread=False, batch_size=2)
    ids = [trail.record("peer-review.job.submit", "success", user_id="alice") for _ in range(5)]
    with pytest.raises(OSError):
        trail.flush()
    assert not sent
    assert list((tmp_path / "outbox").glob("batch-*.jsonl")), "kept for later"
    down["value"] = False
    assert trail.flush() == 5
    assert [event["id"] for event in sent] == ids
    assert trail.flush() == 0
    assert not list((tmp_path / "outbox").glob("*.jsonl"))


def test_a_failure_part_way_keeps_only_what_was_not_delivered(tmp_path: Path) -> None:
    sent: list[dict] = []
    calls = {"n": 0}

    def send(events: list[dict]) -> None:
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("dropped")
        sent.extend(events)

    trail = AuditTrail("peer-review", spool_dir=tmp_path, send=send, start_thread=False, batch_size=2)
    ids = [trail.record("peer-review.job.submit", "success") for _ in range(4)]
    with pytest.raises(OSError):
        trail.flush()
    trail.flush()
    assert [event["id"] for event in sent] == ids, "nothing lost, nothing twice"


def test_a_refused_event_is_set_aside_and_never_blocks_the_rest(tmp_path: Path) -> None:
    sent: list[dict] = []

    def send(events: list[dict]) -> None:
        if any(event.get("detail", {}).get("poison") for event in events):
            raise DeliveryRefused("400")
        sent.extend(events)

    trail = AuditTrail("peer-review", spool_dir=tmp_path, send=send, start_thread=False)
    trail.record("peer-review.job.submit", "success")
    trail.record("peer-review.job.submit", "success", detail={"poison": True})
    trail.record("peer-review.job.submit", "success")
    assert trail.flush() == 3
    assert len(sent) == 2
    assert trail.rejected == 1
    assert lines(tmp_path / "rejected.jsonl")[0]["detail"]["poison"] is True


def test_close_makes_a_last_delivery(tmp_path: Path) -> None:
    sent: list[dict] = []
    trail = AuditTrail("peer-review", spool_dir=tmp_path, send=sent.extend, flush_interval=60)
    trail.record("peer-review.job.submit", "success")
    trail.close(timeout=1)
    assert len(sent) == 1


def test_delivery_needs_the_service_credential(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        AuditTrail("peer-review", spool_dir=tmp_path, url="http://control/internal/service-audit/v1/events")
    with pytest.raises(ValueError):
        AuditTrail("Peer Review", spool_dir=tmp_path)
