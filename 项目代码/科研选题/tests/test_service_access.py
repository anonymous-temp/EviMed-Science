"""Unified access on the topic-selection API: a token is required, a task is its creator's, charts are per task."""

from __future__ import annotations

from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from evimed_service_kit.testing import TestIssuer
from app import main as app_main
from models.schemas import AnalysisPhase, AnalysisTask, TaskStatus

ISSUER = TestIssuer()
SCOPE = "topic-selection.run topic-selection.read"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(app_main.app.state, "evimed_auth", ISSUER.service_auth("topic-selection", spool_dir=tmp_path))
    yield TestClient(app_main.app)


def _task(owner: str) -> str:
    task_id = f"TASK_test_{owner}"
    app_main.task_service.tasks[task_id] = AnalysisTask(
        task_id=task_id, status=TaskStatus.PENDING, input_text="x", created_at=datetime.now(), updated_at=datetime.now(),
        phase=AnalysisPhase.RETRIEVAL, owner_user_id=owner,
    )
    return task_id


def test_health_is_open_and_the_api_needs_a_token(client):
    assert client.get("/health").status_code == 200
    for method, path in [("post", "/api/v1/analysis/start"), ("get", "/api/v1/analysis/status/x"),
                         ("get", "/api/v1/analysis/report/x"), ("get", "/api/v1/analysis/chart-image/x/a.png"),
                         ("post", "/api/v1/http/analysis/stream")]:
        assert getattr(client, method)(path).status_code == 401, path


def test_a_task_is_its_creators(client):
    task_id = _task("alice")
    owner = {"Authorization": f"Bearer {ISSUER.mint('alice', SCOPE)}"}
    stranger = {"Authorization": f"Bearer {ISSUER.mint('mallory', SCOPE)}"}
    assert client.get(f"/api/v1/analysis/status/{task_id}", headers=owner).status_code == 200
    assert client.get(f"/api/v1/analysis/status/{task_id}", headers=stranger).status_code == 404
    assert client.get(f"/api/v1/analysis/execution-sequence/{task_id}", headers=stranger).status_code == 404


def test_a_chart_is_served_only_for_the_task_that_made_it(client):
    task_id = _task("alice")
    owner = {"Authorization": f"Bearer {ISSUER.mint('alice', SCOPE)}"}
    response = client.get(f"/api/v1/analysis/chart-image/{task_id}/someone-elses-chart.png", headers=owner)
    assert response.status_code == 404
