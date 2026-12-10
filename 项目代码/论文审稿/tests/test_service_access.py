"""Unified access on the review API: a token is required, a job is its owner's, every operation is recorded."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from evimed_service_kit.testing import TestIssuer
from src.api import main as api_main
from src.schemas.review_state import JobStatus, ReviewState

ISSUER = TestIssuer()
SCOPE = "peer-review.submit peer-review.read peer-review.delete"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    auth = ISSUER.service_auth("peer-review", spool_dir=tmp_path / "audit")
    # Starlette State stores attributes in its backing mapping. monkeypatch's
    # attribute teardown removes the backing entry, so allow subsequent tests
    # to install their own isolated auth instance.
    monkeypatch.setattr(api_main.app.state, "evimed_auth", auth, raising=False)
    # Not entered as a context manager: the app's lifespan (Redis, the legacy gateway) is not started.
    yield TestClient(api_main.app)


def _job(owner: str) -> str:
    job_id = f"job-{owner}"
    state = ReviewState(job_id=job_id, manuscript_path="/nonexistent/x.pdf", status=JobStatus.COMPLETED, owner_user_id=owner)
    state.final_reports["report"] = "# report"
    asyncio.run(api_main.job_store.set(job_id, state))
    return job_id


def _trail(tmp_path) -> list[dict]:
    events = []
    for path in sorted((tmp_path / "audit").glob("audit-*.jsonl")):
        events.extend(json.loads(line) for line in path.read_text().splitlines() if line)
    return events


def test_health_is_open_and_everything_else_needs_a_token(client):
    assert client.get("/health").status_code == 200
    for method, path in [("post", "/api/v1/review/submit"), ("get", "/api/v1/review/x/status"),
                         ("get", "/api/v1/review/x/report/author"), ("get", "/api/v1/checklists"),
                         ("delete", "/api/v1/review/x"), ("post", "/review")]:
        response = getattr(client, method)(path)
        assert response.status_code == 401, path
        assert response.json()["code"] == "unauthorized"


def test_a_job_is_its_owners_and_an_operator_may_read_any(client, tmp_path):
    job_id = _job("alice")
    owner = {"Authorization": f"Bearer {ISSUER.mint('alice', SCOPE)}"}
    stranger = {"Authorization": f"Bearer {ISSUER.mint('mallory', SCOPE)}"}
    operator = {"Authorization": f"Bearer {ISSUER.mint('olivia', 'peer-review.read jobs.read.any')}"}
    assert client.get(f"/api/v1/review/{job_id}/status", headers=owner).status_code == 200
    assert client.get(f"/api/v1/review/{job_id}/status", headers=stranger).status_code == 404
    assert client.get(f"/api/v1/review/{job_id}/report/author", headers=stranger).status_code == 404
    assert client.delete(f"/api/v1/review/{job_id}", headers=stranger).status_code == 404
    report = client.get(f"/api/v1/review/{job_id}/report/author", headers=operator)
    assert report.status_code == 200 and report.json()["content"] == "# report"
    actions = [(event["action"], event["outcome"], event.get("userId")) for event in _trail(tmp_path)]
    assert ("peer-review.access.denied", "denied", "mallory") in actions
    assert ("peer-review.report.read", "success", "olivia") in actions


def test_a_submitted_job_belongs_to_the_submitter_and_a_traversing_name_stays_in_its_directory(client, tmp_path, monkeypatch):
    headers = {"Authorization": f"Bearer {ISSUER.mint('alice', SCOPE)}"}
    monkeypatched = []
    monkeypatch.setattr(api_main.tempfile, "gettempdir", lambda: str(tmp_path))

    async def no_review(**kwargs):
        monkeypatched.append(kwargs)

    api_main.process_review_job, original = no_review, api_main.process_review_job
    try:
        response = client.post("/api/v1/review/submit", headers=headers,
                               files={"file": ("../../escape.txt", b"manuscript text", "text/plain")})
    finally:
        api_main.process_review_job = original
    assert response.status_code == 200
    job_id = response.json()["job_id"]
    state = asyncio.run(api_main.job_store.get(job_id))
    assert state.owner_user_id == "alice"
    assert Path(state.manuscript_path) == tmp_path / "medical_review" / job_id / "escape.txt"
    assert any(event["action"] == "peer-review.job.submit" and event["resourceId"] == job_id for event in _trail(tmp_path))


def test_a_read_only_token_cannot_submit(client):
    headers = {"Authorization": f"Bearer {ISSUER.mint('alice', 'peer-review.read')}"}
    response = client.post("/api/v1/review/submit", headers=headers, files={"file": ("a.txt", b"x", "text/plain")})
    assert response.status_code == 403


def test_the_websocket_refuses_a_session_without_a_valid_token(client):
    with client.websocket_connect("/ws") as socket:
        socket.send_text(json.dumps({"type": "auth", "token": "not-a-token"}))
        answer = json.loads(socket.receive_text())
        assert answer["code"] == "unauthorized"
