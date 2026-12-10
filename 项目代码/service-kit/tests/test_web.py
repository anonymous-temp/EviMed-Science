"""The Starlette integration, as a FastAPI app would use it, over Starlette's test client."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.testclient import TestClient
from starlette.websockets import WebSocket, WebSocketDisconnect

from evimed_service_kit.access import ServiceAuth, Settings
from evimed_service_kit.audit import AuditTrail
from evimed_service_kit.web import (
    audit,
    authenticate_websocket,
    client_ip,
    cors_options,
    ensure_owner,
    install,
    require,
    token_from_message,
)

from helpers import Issuer


def read_trail(spool: Path) -> list[dict]:
    events = []
    for path in sorted(spool.glob("audit-*.jsonl")):
        events.extend(json.loads(line) for line in path.read_text().splitlines() if line)
    return events


@pytest.fixture()
def world(tmp_path: Path):
    issuer = Issuer()
    spool = tmp_path / "audit"
    auth = ServiceAuth(Settings(service_id="peer-review", trusted_proxy_hops=1), keys=issuer.keyring(),
                       audit=AuditTrail("peer-review", spool_dir=spool))
    jobs = {"job-a": "alice"}

    async def submit(request: Request) -> JSONResponse:
        principal = await require("peer-review.submit")(request)
        audit(request, principal, "peer-review.job.submit", "success", resource_type="job", resource_id="job-new")
        return JSONResponse({"owner": principal.user_id}, status_code=202)

    async def read(request: Request) -> JSONResponse:
        principal = await require("peer-review.read")(request)
        job = request.path_params["job"]
        ensure_owner(request, principal, jobs.get(job), any_permission="jobs.read.any", resource_type="job", resource_id=job)
        return JSONResponse({"job": job})

    async def boom(request: Request) -> JSONResponse:
        raise RuntimeError("database password is hunter2")

    async def ws(websocket: WebSocket) -> None:
        await websocket.accept()
        principal = await authenticate_websocket(websocket, await websocket.receive_text(), "peer-review.submit")
        if principal is None:
            return
        await websocket.send_text(json.dumps({"hello": principal.user_id}))
        await websocket.close()

    app = Starlette(routes=[Route("/submit", submit, methods=["POST"]), Route("/jobs/{job}", read),
                            Route("/boom", boom), WebSocketRoute("/ws", ws)])
    install(app, auth)
    return issuer, app, spool


def test_a_token_with_the_permission_passes_and_the_operation_is_recorded(world) -> None:
    issuer, app, spool = world
    client = TestClient(app)
    response = client.post("/submit", headers={"Authorization": f"Bearer {issuer.mint()}", "X-Forwarded-For": "198.51.100.9",
                                               "X-Request-Id": "req_abc"})
    assert response.status_code == 202
    assert response.json() == {"owner": "alice"}
    assert response.headers["x-request-id"] == "req_abc"
    event = read_trail(spool)[-1]
    assert event["action"] == "peer-review.job.submit"
    assert event["userId"] == "alice"
    assert event["requestId"] == "req_abc"
    assert event["clientIp"] == "198.51.100.9"


def test_no_token_is_401_a_missing_permission_403_and_both_are_recorded(world) -> None:
    issuer, app, spool = world
    client = TestClient(app)
    anonymous = client.post("/submit")
    assert anonymous.status_code == 401
    assert anonymous.headers["www-authenticate"].startswith("Bearer")
    body = anonymous.json()
    assert body["code"] == "unauthorized" and body["requestId"].startswith("req_")
    reader = client.post("/submit", headers={"Authorization": f"Bearer {issuer.mint(scope='peer-review.read')}"})
    assert reader.status_code == 403
    denied = [event for event in read_trail(spool) if event["outcome"] == "denied"]
    assert [event["statusCode"] for event in denied] == [401, 403]
    assert denied[1]["detail"]["permission"] == "peer-review.submit"


def test_another_users_job_is_absent_unless_the_caller_may_read_any(world) -> None:
    issuer, app, _ = world
    client = TestClient(app)
    assert client.get("/jobs/job-a", headers={"Authorization": f"Bearer {issuer.mint()}"}).status_code == 200
    assert client.get("/jobs/job-a", headers={"Authorization": f"Bearer {issuer.mint(sub='bob')}"}).status_code == 404
    operator = issuer.mint(sub="bob", scope="peer-review.read jobs.read.any")
    assert client.get("/jobs/job-a", headers={"Authorization": f"Bearer {operator}"}).status_code == 200


def test_an_unhandled_error_names_the_request_not_the_exception(world) -> None:
    _, app, _ = world
    response = TestClient(app, raise_server_exceptions=False).get("/boom")
    assert response.status_code == 500
    assert "hunter2" not in response.text
    assert response.json()["code"] == "internal_error"


def test_a_websocket_signs_in_with_its_first_message(world) -> None:
    issuer, app, spool = world
    client = TestClient(app)
    with client.websocket_connect("/ws") as socket:
        socket.send_text(json.dumps({"type": "auth", "token": issuer.mint()}))
        assert json.loads(socket.receive_text()) == {"hello": "alice"}
    assert any(event["action"] == "peer-review.session.open" for event in read_trail(spool))
    with client.websocket_connect("/ws") as socket:
        socket.send_text(json.dumps({"token": "nonsense"}))
        assert json.loads(socket.receive_text())["code"] == "unauthorized"
        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_text()
        assert closed.value.code == 4401


def test_token_from_message_accepts_the_shapes_clients_send() -> None:
    assert token_from_message('{"type":"auth","token":"abc"}') == "abc"
    assert token_from_message('{"token":"Bearer abc"}') == "abc"
    assert token_from_message("Bearer abc") == "abc"
    assert token_from_message("abc") == "abc"
    assert token_from_message('{"type":"heartbeat"}') is None
    assert token_from_message("") is None


def test_client_address_and_cors() -> None:
    class Conn:
        def __init__(self, header: str) -> None:
            self.headers = {"x-forwarded-for": header}
            self.client = type("Client", (), {"host": "10.0.0.2"})()
            self.app = None

    assert client_ip(Conn("1.1.1.1, 203.0.113.4"), hops=1) == "203.0.113.4"
    assert client_ip(Conn("1.1.1.1"), hops=2) == "10.0.0.2"
    assert client_ip(Conn("1.1.1.1, 203.0.113.4"), hops=2) == "1.1.1.1"
    assert client_ip(Conn("1.1.1.1, 203.0.113.4"), hops=0) == "10.0.0.2"
    assert client_ip(Conn(""), hops=1) == "10.0.0.2"
    options = cors_options({"EVIMED_CORS_ALLOW_ORIGINS": "https://app.example.com, https://admin.example.com"})
    assert options["allow_origins"] == ["https://app.example.com", "https://admin.example.com"]
    assert options["allow_credentials"] is False
    assert cors_options({})["allow_origins"] == ["*"]
