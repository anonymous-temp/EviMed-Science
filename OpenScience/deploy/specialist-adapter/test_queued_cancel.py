"""Tests for explicit cancellation of queued (slot-waiting) and running specialist jobs."""
from __future__ import annotations

import importlib
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

ADAPTER = Path(__file__).resolve().parent
if str(ADAPTER) not in sys.path:
    sys.path.insert(0, str(ADAPTER))

from evimed_specialist_adapter import job_slots  # noqa: E402


def _wait_until(predicate, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return False


def _setup_engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_root = tmp_path / "data"
    workspace = data_root / "users" / "u1" / "projects" / "p1" / "workspace"
    workspace.mkdir(parents=True)
    agent_root = tmp_path / "agent"
    agent_root.mkdir()
    runner = agent_root / "evimed_runner.py"
    runner.write_text(
        "import json, os, sys, time\n"
        "marker = os.path.join(sys.argv[sys.argv.index('--output-dir') + 1], 'ran.txt')\n"
        "with open(marker, 'w') as f: f.write('ran')\n"
        "time.sleep(0.05)\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("EVIMED_SPECIALIST_KIND", "research-topic-selection")
    monkeypatch.setenv("EVIMED_DATA_ROOT", str(data_root))
    monkeypatch.setenv("EVIMED_SPECIALIST_AGENT_ROOT", str(agent_root))
    monkeypatch.setenv("EVIMED_SPECIALIST_MAX_CONCURRENT_JOBS", "1")
    monkeypatch.setenv("EVIMED_SPECIALIST_SLOT_WAIT_SECONDS", "30")
    monkeypatch.setenv("LLM_API_KEY_FILE", str(tmp_path / "key.txt"))
    (tmp_path / "key.txt").write_text("test-key", encoding="utf-8")
    service = importlib.reload(importlib.import_module("evimed_specialist_adapter.service"))
    return service, data_root, workspace


def test_cancel_queued_job_releases_slot_wait_immediately_and_never_executes_engine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, data_root, workspace = _setup_engine(tmp_path, monkeypatch)
    monkeypatch.setattr(job_slots, "POLL_SECONDS", 0.1)

    # Job A holds the sole deployment slot.
    holder = job_slots.acquire("topic-holder-0001", "research-topic-selection")
    assert holder.held

    try:
        # Prepare Job B state in queued status and start its worker in a thread.
        job_id = "topic-queuedcancel01"
        state_path, _ = service._job_paths(workspace, job_id)
        output_root = workspace / ".evimed-research-topic-selection" / job_id
        output_root.mkdir(parents=True, exist_ok=True)
        state = {
            "kind": "research-topic-selection",
            "jobId": job_id,
            "status": "queued",
            "workspace": str(workspace),
            "outputRoot": str(output_root),
            "logPath": str(output_root / "job.log"),
            "createdAt": service._now(),
            "updatedAt": service._now(),
            "request": {"action": "start", "researchDirection": "cancel queued test"},
        }
        service._write_state(state_path, state)

        worker_done = threading.Event()
        worker_rc: list[int] = []

        def run_worker() -> None:
            try:
                worker_rc.append(service.run_job(str(state_path)))
            finally:
                worker_done.set()

        thread = threading.Thread(target=run_worker, daemon=True)
        thread.start()

        assert _wait_until(lambda: job_slots.snapshot()["waiting"] == 1), "Job B must register in slot queue"

        # Explicitly cancel Job B while it is still queued for the slot.
        canceled = service.call({"action": "cancel", "jobId": job_id}, workspace)
        assert canceled["status"] == "success"
        assert canceled["data"]["jobStatus"] == "canceled"
        assert canceled["data"]["previousStatus"] == "queued"

        # Worker must exit and drop its waiting lock promptly (bounded wait for loaded CI boxes).
        assert worker_done.wait(timeout=10.0), "queued worker did not exit after explicit cancel"
        assert job_slots.snapshot()["waiting"] == 0, "waiting lock must be released on cancel"

        # Releasing Job A's slot must NOT cause Job B to run.
        holder.release()
        time.sleep(0.15)
        assert not (output_root / "ran.txt").exists(), "canceled queued job must never execute engine body"

        # Status reflects canceled cleanly, and second cancel is idempotent.
        status_resp = service.call({"action": "status", "jobId": job_id}, workspace)
        assert status_resp["status"] == "warning"
        assert status_resp["data"]["jobStatus"] == "canceled"

        second_cancel = service.call({"action": "cancel", "jobId": job_id}, workspace)
        assert second_cancel["status"] == "success"
        assert second_cancel["data"]["jobStatus"] == "canceled"
        assert second_cancel["data"]["alreadyTerminal"] is True
    finally:
        holder.release()
        if "thread" in locals():
            thread.join(timeout=5.0)


def test_cancel_is_idempotent_and_never_overwrites_succeeded_job(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, _, workspace = _setup_engine(tmp_path, monkeypatch)
    job_id = "topic-finished0001"
    state_path, _ = service._job_paths(workspace, job_id)
    output_root = workspace / ".evimed-research-topic-selection" / job_id
    output_root.mkdir(parents=True, exist_ok=True)
    service._write_state(
        state_path,
        {
            "kind": "research-topic-selection",
            "jobId": job_id,
            "status": "succeeded",
            "workspace": str(workspace),
            "outputRoot": str(output_root),
            "createdAt": service._now(),
            "updatedAt": service._now(),
            "finishedAt": service._now(),
            "artifacts": [],
        },
    )
    resp = service.call({"action": "cancel", "jobId": job_id}, workspace)
    assert resp["status"] == "success"
    assert resp["data"]["jobStatus"] == "succeeded"
    assert resp["data"]["alreadyTerminal"] is True
    assert service._read_state(state_path)["status"] == "succeeded"


def test_queued_job_self_cancels_when_liveness_endpoint_reports_conversation_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, _, workspace = _setup_engine(tmp_path, monkeypatch)
    monkeypatch.setattr(job_slots, "POLL_SECONDS", 0.05)

    class DeadHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.dumps({"live": False}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    server = HTTPServer(("127.0.0.1", 0), DeadHandler)
    srv_thread = threading.Thread(target=server.serve_forever, daemon=True)
    srv_thread.start()
    monkeypatch.setenv("EVIMED_ENGINE_LIVENESS_URL", f"http://127.0.0.1:{server.server_port}/liveness")

    holder = job_slots.acquire("topic-holder-0002", "research-topic-selection")
    try:
        job_id = "topic-orphanqueue1"
        state_path, _ = service._job_paths(workspace, job_id)
        output_root = workspace / ".evimed-research-topic-selection" / job_id
        output_root.mkdir(parents=True, exist_ok=True)
        service._write_state(
            state_path,
            {
                "kind": "research-topic-selection",
                "jobId": job_id,
                "status": "queued",
                "workspace": str(workspace),
                "outputRoot": str(output_root),
                "logPath": str(output_root / "job.log"),
                "owner": {"userId": "u1", "projectId": "p1"},
                "runId": "run_dead_1",
                "createdAt": service._now(),
                "updatedAt": service._now(),
                "request": {"action": "start", "researchDirection": "orphan queued test"},
            },
        )
        rc = service.run_job(str(state_path))
        assert rc == 1
        assert service._read_state(state_path)["status"] == "canceled"
        assert job_slots.snapshot()["waiting"] == 0
        assert not (output_root / "ran.txt").exists()
    finally:
        holder.release()
        if "thread" in locals():
            thread.join(timeout=5.0)
        server.shutdown()
        server.server_close()
