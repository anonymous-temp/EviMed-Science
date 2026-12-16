from __future__ import annotations

import base64
import hashlib
import hmac
import importlib
import json
import os
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


def _encoded(value: dict) -> str:
    return base64.urlsafe_b64encode(
        json.dumps(value, separators=(",", ":")).encode()
    ).decode().rstrip("=")


def _token(secret: str, *, user: str = "user1", project: str = "project1", expired: bool = False) -> str:
    now = int(time.time())
    header = _encoded({"alg": "HS256", "typ": "JWT"})
    body = _encoded({
        "v": 1,
        "aud": "evimed-adapter",
        "userId": user,
        "projectId": project,
        "iat": now - 120 if expired else now,
        "exp": now - 60 if expired else now + 300,
        "jti": "test-token-1",
    })
    signature = base64.urlsafe_b64encode(
        hmac.new(secret.encode(), f"{header}.{body}".encode(), hashlib.sha256).digest()
    ).decode().rstrip("=")
    return f"{header}.{body}.{signature}"


def _load_service(tmp_path: Path, monkeypatch, *, kind="bibliometric-analysis"):
    secret = "test-only-workload-signing-secret-32-bytes"
    agent = tmp_path / "agent"
    (agent / "src" / "bibliometric").mkdir(parents=True)
    (agent / "src" / "bibliometric" / "pipeline.py").write_text("# marker\n", encoding="utf-8")
    (agent / "evimed_runner.py").write_text(
        "import argparse,json\n"
        "from pathlib import Path\n"
        "p=argparse.ArgumentParser();p.add_argument('--request');p.add_argument('--output-dir');a=p.parse_args()\n"
        "out=Path(a.output_dir);(out/'report.md').write_text('# Verified report\\n\\nEvidence.',encoding='utf-8')\n"
        "(out/'result.json').write_text(json.dumps({'status':'succeeded'}),encoding='utf-8')\n",
        encoding="utf-8",
    )
    data = tmp_path / "data"
    workspace = data / "users" / "user1" / "projects" / "project1" / "workspace"
    workspace.mkdir(parents=True)
    signing = tmp_path / "signing.secret"
    signing.write_text(secret, encoding="utf-8")
    signing.chmod(0o600)
    model = tmp_path / "model.secret"
    model.write_text("test-model-key", encoding="utf-8")
    model.chmod(0o600)
    monkeypatch.setenv("EVIMED_SPECIALIST_KIND", kind)
    monkeypatch.setenv("EVIMED_AGENT_ROOT", str(agent))
    monkeypatch.setenv("EVIMED_DATA_ROOT", str(data))
    monkeypatch.setenv("EVIMED_WORKLOAD_SIGNING_SECRET_FILE", str(signing))
    monkeypatch.setenv("LLM_API_KEY_FILE", str(model))
    monkeypatch.setenv("LLM_MODEL", "deepseek-flash")
    parent = Path(__file__).resolve().parent
    monkeypatch.syspath_prepend(str(parent))
    sys.modules.pop("evimed_specialist_adapter.service", None)
    module = importlib.import_module("evimed_specialist_adapter.service")
    return module, TestClient(module.app), secret, workspace


def test_adapter_requires_scoped_workload_token(tmp_path, monkeypatch) -> None:
    _, client, secret, _ = _load_service(tmp_path, monkeypatch)
    endpoint = "/api/v1/evimed/bibliometric-analysis"
    assert client.post(endpoint, json={"action": "capabilities"}).status_code == 401
    assert client.post(
        endpoint,
        json={"action": "capabilities"},
        headers={"Authorization": f"Bearer {_token(secret, expired=True)}"},
    ).status_code == 401


def test_capabilities_prove_model_and_managed_service(tmp_path, monkeypatch) -> None:
    _, client, secret, _ = _load_service(tmp_path, monkeypatch)
    response = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "capabilities"},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "success"
    assert body["data"] == {"available": True, "model": "deepseek-flash", "thinking": True}
    assert body["sources"][0]["source"] == "Bibliometric analysis"


def test_start_and_worker_publish_only_workspace_artifacts(tmp_path, monkeypatch) -> None:
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch)

    class FakeProcess:
        def wait(self, timeout=None):
            return 0

    original_popen = module.subprocess.Popen
    popen_calls = []

    def fake_popen(command, *args, **kwargs):
        popen_calls.append((command, kwargs))
        return FakeProcess()

    monkeypatch.setattr(module.subprocess, "Popen", fake_popen)
    response = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "start", "topic": "antimicrobial stewardship", "maxRecords": 20},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    )
    monkeypatch.setattr(module.subprocess, "Popen", original_popen)
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "warning"
    job_id = body["data"]["jobId"]
    assert popen_calls[0][0][1:4] == ["-m", "evimed_specialist_adapter.service", "--run-job"]
    assert popen_calls[0][1]["cwd"] == str(Path(module.__file__).resolve().parents[1])
    state_path = workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"
    state = json.loads(state_path.read_text(encoding="utf-8"))
    assert state["request"] == {"topic": "antimicrobial stewardship", "maxRecords": 20}
    completed = subprocess.run(
        popen_calls[0][0],
        cwd=popen_calls[0][1]["cwd"],
        env=popen_calls[0][1]["env"],
        check=False,
    )
    assert completed.returncode == 0

    finished = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "status", "jobId": job_id},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    ).json()
    assert finished["status"] == "success"
    paths = {item["path"] for item in finished["artifacts"]}
    assert any(path.endswith("/report.md") for path in paths)
    assert all(not path.startswith("/") and ".." not in Path(path).parts for path in paths)


def test_request_contract_rejects_unknown_fields(tmp_path, monkeypatch) -> None:
    _, client, secret, _ = _load_service(tmp_path, monkeypatch)
    response = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "start", "topic": "x", "command": "whoami"},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "request contains unsupported fields"

    ignored_job = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "start", "topic": "x", "jobId": "bibliometric-caller-selected"},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    )
    assert ignored_job.status_code == 422


def test_topic_request_preserves_context_and_rejects_invalid_types(tmp_path, monkeypatch) -> None:
    module, _, _, _ = _load_service(tmp_path, monkeypatch)
    monkeypatch.setenv("EVIMED_SPECIALIST_KIND", "research-topic-selection")
    request = {"action": "start", "researchDirection": "Dialysis adherence",
               "availableData": "Existing records", "population": "Adults", "studySetting": "One hospital",
               "resourceConstraints": ["Six months"]}
    assert module._validated_arguments(request) == request
    import pytest
    for invalid in ({"resourceConstraints": "six months"}, {"availableData": {}},
                    {"resourceConstraints": ["x"] * 21}, {"studySetting": "x" * 1001},
                    {"resourceConstraints": ["x" * 201]}, {"population": None}):
        with pytest.raises(ValueError):
            module._validated_arguments({**request, **invalid})


def test_drug_safety_request_accepts_an_optional_bounded_indication(tmp_path, monkeypatch) -> None:
    module, _, _, _ = _load_service(tmp_path, monkeypatch)
    monkeypatch.setenv("EVIMED_SPECIALIST_KIND", "drug-safety-analysis")
    request = {"action": "start", "drug": "darolutamide", "indication": "prostate cancer"}
    assert module._validated_arguments(request) == request
    assert module._validated_arguments({"action": "start", "drug": "darolutamide"}) == {
        "action": "start", "drug": "darolutamide",
    }
    import pytest
    for invalid in ("", "   ", "x" * 201, ["prostate cancer"], 3):
        with pytest.raises(ValueError):
            module._validated_arguments({**request, "indication": invalid})
    # Another specialist does not take the field.
    monkeypatch.setenv("EVIMED_SPECIALIST_KIND", "peer-review")
    with pytest.raises(ValueError):
        module._validated_arguments({"action": "start", "manuscript": "paper.md", "indication": "x"})


def test_drug_safety_request_validates_roles_routes_and_surfaces_scope_audit(tmp_path, monkeypatch) -> None:
    import pytest
    from test_job_receipts import _complete

    module, client, secret, workspace = _load_service(tmp_path, monkeypatch, kind="drug-safety-analysis")
    agent = tmp_path / "agent"
    marker = agent / "safety_agent" / "analysis" / "pipeline.py"
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text("# safety marker\n", encoding="utf-8")

    # Role and route validation on start arguments.
    valid = {
        "action": "start",
        "drug": "osimertinib",
        "drugAliases": ["Osimertinib", "AZD9291", "泰瑞沙", "TAGRISSO"],
        "suspectRoles": ["PS"],
        "administrationRoutes": ["ORAL"],
        "studyDateFrom": "2023-01-01",
        "studyDateTo": "2025-12-31",
        "backgroundDateFrom": "2016-01-01",
        "backgroundDateTo": "2025-12-31",
    }
    assert module._validated_arguments(valid) == valid
    for invalid in (
        {"suspectRoles": []},
        {"suspectRoles": ["INVALID"]},
        {"suspectRoles": "PS"},
        {"administrationRoutes": "ORAL"},
        {"administrationRoutes": [""]},
    ):
        with pytest.raises(ValueError):
            module._validated_arguments({**valid, **invalid})

    # Stub runner that writes job-request.json alongside safety-report.md and returns
    # structured scope.requested / scope.applied / scope.unsupported (no O_EXCL collision with request.json).
    (agent / "evimed_runner.py").write_text(
        "import argparse, json\n"
        "from pathlib import Path\n"
        "p = argparse.ArgumentParser(); p.add_argument('--request'); p.add_argument('--output-dir'); a = p.parse_args()\n"
        "req = json.loads(Path(a.request).read_text(encoding='utf-8'))\n"
        "out = Path(a.output_dir)\n"
        "(out / 'job-request.json').write_text(json.dumps(req, ensure_ascii=False), encoding='utf-8')\n"
        "(out / 'safety-report.md').write_text('# Report\\n', encoding='utf-8')\n"
        "(out / 'result.json').write_text(json.dumps({\n"
        "  'status': 'succeeded', 'request': 'job-request.json',\n"
        "  'scope': {\n"
        "    'requested': {'suspectRoles': ['PS'], 'administrationRoutes': ['oral']},\n"
        "    'applied': {'suspectRoles': ['PS', 'SS'], 'routeBinding': 'report_contains_route_approximation'},\n"
        "    'unsupported': [{'filter': 'suspectRoles', 'code': 'role_ps_ss_not_separable', 'reason': 'PS/SS merged'}],\n"
        "    'exact': False,\n"
        "  }\n"
        "}), encoding='utf-8')\n",
        encoding="utf-8",
    )
    start_args = {k: v for k, v in valid.items() if k != "action"}
    code, job_id, status = _complete(
        module, client, secret, start_args, monkeypatch, "/api/v1/evimed/drug-safety-analysis"
    )
    assert code == 0 and status["status"] == "success", status
    artifact_paths = {row["path"] for row in status["artifacts"]}
    prefix = f"drug-safety-runs/{job_id}/output/"
    assert f"{prefix}job-request.json" in artifact_paths
    assert f"{prefix}request.json" in artifact_paths
    assert json.loads((workspace / f"{prefix}job-request.json").read_text(encoding="utf-8")) == start_args
    assert status["data"]["scope"]["exact"] is False
    assert status["data"]["scope"]["requested"]["suspectRoles"] == ["PS"]
    assert status["data"]["scope"]["applied"]["suspectRoles"] == ["PS", "SS"]
    assert status["data"]["scope"]["unsupported"][0]["code"] == "role_ps_ss_not_separable"
    assert any("role_ps_ss_not_separable" in w for w in status.get("warnings", []))


def test_http_topic_job_persists_the_validated_request(tmp_path, monkeypatch) -> None:
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch, kind="research-topic-selection")
    marker = tmp_path / "agent" / "services" / "task_service.py"
    marker.parent.mkdir()
    marker.write_text("# topic marker\n")
    monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: object())
    request = {"action": "start", "researchDirection": "Dialysis adherence",
               "availableData": "Existing records", "population": "Adults", "studySetting": "One hospital",
               "resourceConstraints": ["Six months"]}
    response = client.post("/api/v1/evimed/research-topic-selection", json=request,
                           headers={"Authorization": f"Bearer {_token(secret)}"})
    assert response.status_code == 200
    result = response.json()
    assert result["status"] == "warning"
    state = workspace / "research-topic-runs" / ".jobs" / (result["data"]["jobId"] + ".json")
    assert json.loads(state.read_text())["request"] == {key: value for key, value in request.items() if key != "action"}


def test_http_topic_start_accepts_a_safe_scoped_job_id_and_rejects_reuse(tmp_path, monkeypatch) -> None:
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch, kind="research-topic-selection")
    marker = tmp_path / "agent" / "services" / "task_service.py"
    marker.parent.mkdir()
    marker.write_text("# topic marker\n")
    monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: object())
    request = {"action": "start", "jobId": "topic-dialysis-followup-001", "researchDirection": "Dialysis adherence"}
    first = client.post("/api/v1/evimed/research-topic-selection", json=request,
                        headers={"Authorization": f"Bearer {_token(secret)}"})
    second = client.post("/api/v1/evimed/research-topic-selection", json=request,
                         headers={"Authorization": f"Bearer {_token(secret)}"})
    assert first.status_code == 200
    assert first.json()["data"]["jobId"] == request["jobId"]
    assert second.status_code == 200
    assert second.json()["error"]["code"] == "specialist_job_id_conflict"
    state = workspace / "research-topic-runs" / ".jobs" / (request["jobId"] + ".json")
    assert json.loads(state.read_text())["request"] == {"researchDirection": "Dialysis adherence"}


def test_topic_capabilities_publish_the_exact_start_contract(tmp_path, monkeypatch) -> None:
    module, client, secret, _ = _load_service(tmp_path, monkeypatch, kind="research-topic-selection")
    marker = tmp_path / "agent" / "services" / "task_service.py"
    marker.parent.mkdir()
    marker.write_text("# topic marker\n")
    response = client.post("/api/v1/evimed/research-topic-selection", json={"action": "capabilities"},
                           headers={"Authorization": f"Bearer {_token(secret)}"})
    assert response.status_code == 200
    assert response.json()["data"]["acceptedStartInputs"] == [
        "researchDirection", "outputLanguage", "availableData", "population", "studySetting",
        "resourceConstraints", "jobId",
    ]


def test_topic_health_binds_the_deployed_start_contract(tmp_path, monkeypatch) -> None:
    _, client, _, _ = _load_service(tmp_path, monkeypatch, kind="research-topic-selection")

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json()["acceptedStartInputs"] == [
        "researchDirection", "outputLanguage", "availableData", "population", "studySetting",
        "resourceConstraints", "jobId",
    ]


def test_bibliometric_record_limit_is_rejected_before_queue(tmp_path, monkeypatch) -> None:
    _, client, secret, workspace = _load_service(tmp_path, monkeypatch)
    response = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "start", "topic": "GLP-1 obesity", "maxRecords": 10},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "maxRecords must be an integer from 20 through 5000"
    assert not (workspace / "bibliometric-analysis-runs").exists()


def test_a_degraded_engine_step_reaches_the_job_state(tmp_path, monkeypatch) -> None:
    """An engine that finished with steps it could not do has to say which.

    On 2026-09-09 a bibliometric run lost query generation, translation and
    MeSH mapping to a missing dependency, degraded its search to a bare
    `GLP-1`, and finished `succeeded` with nothing anywhere recording which
    steps had not run. The status stays `succeeded` -- the engine did finish
    and did produce artifacts, and renaming that outcome breaks every consumer
    that switches on it -- but the module ledger now travels with it.
    """
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch)
    agent_root = Path(os.environ["EVIMED_AGENT_ROOT"])
    (agent_root / "evimed_runner.py").write_text(
        "import argparse,json\n"
        "from pathlib import Path\n"
        "p=argparse.ArgumentParser();p.add_argument('--request');p.add_argument('--output-dir');a=p.parse_args()\n"
        "out=Path(a.output_dir);(out/'report.md').write_text('# Report\\n\\nEvidence.',encoding='utf-8')\n"
        "(out/'result.json').write_text(json.dumps({'status':'succeeded','modules':{"
        "'query_generation':{'status':'failed','reason':'httpx missing','fatal':False},"
        "'network_analysis':{'status':'ok'}}}),encoding='utf-8')\n",
        encoding="utf-8",
    )
    # The HTTP start would fork the worker; this test runs the worker itself,
    # so the fork is stubbed out and then the real Popen is put back -- the
    # worker has to actually spawn the fake engine for its result.json to exist.
    original_popen = module.subprocess.Popen
    monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: _NeverStarts())
    job_id = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "start", "topic": "degradation"},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    ).json()["data"]["jobId"]
    monkeypatch.setattr(module.subprocess, "Popen", original_popen)
    state_path = workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"
    assert module.run_job(str(state_path)) == 0

    state = json.loads(state_path.read_text(encoding="utf-8"))
    assert state["status"] == "succeeded", state
    assert state["degraded"] is True, "a failed step must be visible outside the engine's own log"
    assert state["modules"]["query_generation"]["reason"] == "httpx missing"
    assert state["modules"]["network_analysis"]["status"] == "ok"


def test_an_engine_that_reports_no_modules_is_not_recorded_as_undegraded(tmp_path, monkeypatch) -> None:
    """Absent is "not reported", which is not the same as "nothing was degraded".

    Defaulting the flag to false would make every engine that has not adopted
    the ledger yet look like one that had, which is the shape of the silence
    this field exists to end.
    """
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch)
    original_popen = module.subprocess.Popen
    monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: _NeverStarts())
    job_id = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "start", "topic": "silent"},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    ).json()["data"]["jobId"]
    monkeypatch.setattr(module.subprocess, "Popen", original_popen)
    state_path = workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"
    assert module.run_job(str(state_path)) == 0
    state = json.loads(state_path.read_text(encoding="utf-8"))
    assert state["status"] == "succeeded"
    assert "degraded" not in state
    assert "modules" not in state


def _usage_receiver():
    """A stand-in for the control plane's usage endpoint that keeps what it got."""
    import http.server
    import threading

    received: list[tuple[dict, bytes]] = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802 — the stdlib's name
            body = self.rfile.read(int(self.headers["content-length"]))
            received.append((dict(self.headers), body))
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"data":{"recorded":true}}')

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, received


@pytest.mark.parametrize("outcome", ["succeeded", "failed"])
def test_a_finished_job_reports_what_it_spent_to_the_control_plane(tmp_path, monkeypatch, outcome) -> None:
    """The engine's tokens reach the usage ledger, success or not.

    The runtime calls this adapter directly, so the control plane never sees a
    job end: the worker forwards the runner's usage block once the terminal
    state is written, signed with the workload secret, naming the account and
    project from the token that admitted the job.
    """
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch)
    usage = {"requests": 4, "cacheHitTokens": 30000, "cacheMissTokens": 2500, "outputTokens": 900, "model": "deepseek-flash"}
    agent_root = Path(os.environ["EVIMED_AGENT_ROOT"])
    (agent_root / "evimed_runner.py").write_text(
        "import argparse,json,sys\n"
        "from pathlib import Path\n"
        "p=argparse.ArgumentParser();p.add_argument('--request');p.add_argument('--output-dir');a=p.parse_args()\n"
        "out=Path(a.output_dir);(out/'report.md').write_text('# Report',encoding='utf-8')\n"
        f"(out/'result.json').write_text(json.dumps({{'status':'{outcome}','usage':{usage!r}}}),encoding='utf-8')\n"
        f"sys.exit({0 if outcome == 'succeeded' else 1})\n",
        encoding="utf-8",
    )
    server, received = _usage_receiver()
    monkeypatch.setenv("EVIMED_USAGE_REPORT_URL", f"http://127.0.0.1:{server.server_address[1]}/internal/usage/v1/engine")
    try:
        original_popen = module.subprocess.Popen
        monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: _NeverStarts())
        job_id = client.post(
            "/api/v1/evimed/bibliometric-analysis",
            json={"action": "start", "topic": "spend"},
            headers={"Authorization": f"Bearer {_token(secret)}"},
        ).json()["data"]["jobId"]
        monkeypatch.setattr(module.subprocess, "Popen", original_popen)
        state_path = workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"
        assert module.run_job(str(state_path)) == (0 if outcome == "succeeded" else 1)
    finally:
        server.shutdown()

    state = json.loads(state_path.read_text(encoding="utf-8"))
    assert state["status"] == outcome
    assert state["usage"] == usage
    assert len(received) == 1, "one report per job"
    headers, body = received[0]
    key = hmac.new(secret.encode(), b"evimed/engine-usage/key/v1", hashlib.sha256).digest()
    signature = {name.lower(): value for name, value in headers.items()}["x-evimed-engine-usage-signature"]
    assert signature == "v1=" + hmac.new(key, body, hashlib.sha256).hexdigest()
    report = json.loads(body)
    assert report["kind"] == "bibliometric-analysis"
    assert report["jobId"] == job_id
    assert (report["userId"], report["projectId"]) == ("user1", "project1"), "the owner comes from the admitting token"
    assert report["status"] == outcome
    assert report["usage"] == usage
    log = (workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.log").read_text(encoding="utf-8")
    assert "usage report: recorded (HTTP 200)" in log


def test_a_job_whose_runner_reported_no_usage_sends_no_report(tmp_path, monkeypatch) -> None:
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch)
    server, received = _usage_receiver()
    monkeypatch.setenv("EVIMED_USAGE_REPORT_URL", f"http://127.0.0.1:{server.server_address[1]}/internal/usage/v1/engine")
    try:
        original_popen = module.subprocess.Popen
        monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: _NeverStarts())
        job_id = client.post(
            "/api/v1/evimed/bibliometric-analysis",
            json={"action": "start", "topic": "silent spend"},
            headers={"Authorization": f"Bearer {_token(secret)}"},
        ).json()["data"]["jobId"]
        monkeypatch.setattr(module.subprocess, "Popen", original_popen)
        state_path = workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"
        assert module.run_job(str(state_path)) == 0
    finally:
        server.shutdown()
    assert received == []
    assert "usage" not in json.loads(state_path.read_text(encoding="utf-8"))


class _NeverStarts:
    """A Popen stand-in for tests that run the worker themselves."""

    def poll(self):
        return None

    def wait(self, timeout=None):
        return 0


def test_interrupted_worker_is_not_reported_as_running(tmp_path, monkeypatch) -> None:
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch)

    class MissingProcess:
        def poll(self):
            return 1

    monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: MissingProcess())
    started = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "start", "topic": "interrupted analysis"},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    ).json()
    job_id = started["data"]["jobId"]
    status_body = client.post(
        "/api/v1/evimed/bibliometric-analysis",
        json={"action": "status", "jobId": job_id},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    ).json()
    assert status_body["status"] == "error"
    assert status_body["error"]["code"] == "specialist_execution_failed"
    state_path = workspace / "bibliometric-analysis-runs" / ".jobs" / f"{job_id}.json"
    assert json.loads(state_path.read_text(encoding="utf-8"))["status"] == "failed"


def test_evidence_adapter_is_authenticated_and_keeps_fixed_tool_mapping(tmp_path, monkeypatch) -> None:
    _, _, secret, _ = _load_service(tmp_path, monkeypatch)
    mcp_root = Path(__file__).resolve().parents[2] / "runtime" / "mcp" / "evimed-research"
    pharmacy = tmp_path / "pharmacy.sqlite"
    connection = sqlite3.connect(pharmacy)
    connection.executescript(
        "CREATE TABLE records(id INTEGER PRIMARY KEY, search_text TEXT NOT NULL);"
        "INSERT INTO records(search_text) VALUES ('aspirin');"
        "CREATE VIRTUAL TABLE records_fts USING fts5(search_text);"
    )
    connection.close()
    monkeypatch.setenv("EVIMED_MCP_ROOT", str(mcp_root))
    monkeypatch.setenv("EVIMED_PHARMACY_REFERENCE_DB", str(pharmacy))
    sys.modules.pop("evimed_specialist_adapter.evidence_service", None)
    module = importlib.import_module("evimed_specialist_adapter.evidence_service")
    calls = []

    def fake_call(name, arguments):
        calls.append((name, arguments))
        return {
            "summary": "Traceable evidence packet.",
            "data": {"items": [{"id": "one"}]},
            "sources": [{"id": "source-one", "source": "test", "retrievedAt": "2026-07-21T00:00:00Z"}],
        }

    monkeypatch.setattr(module.public_sources, "call", fake_call)
    client = TestClient(module.app)
    assert client.get("/health").json()["ready"] is True
    endpoint = "/api/v1/evimed/offlabel-evidence-packet"
    assert client.post(endpoint, json={"drug": "aspirin"}).status_code == 401
    response = client.post(
        endpoint,
        json={"drug": "aspirin"},
        headers={"Authorization": f"Bearer {_token(secret)}"},
    )
    assert response.status_code == 200
    assert response.json()["summary"] == "Traceable evidence packet."
    assert calls == [("offlabel_evidence_packet", {"drug": "aspirin"})]


def test_evidence_adapter_serves_the_drug_label_index_without_depending_on_it(tmp_path, monkeypatch) -> None:
    _, _, secret, _ = _load_service(tmp_path, monkeypatch)
    mcp_root = Path(__file__).resolve().parents[2] / "runtime" / "mcp" / "evimed-research"
    monkeypatch.syspath_prepend(str(mcp_root / "test"))
    import label_fixtures

    index, report = label_fixtures.build_index(tmp_path / "labels")
    pharmacy = tmp_path / "pharmacy.sqlite"
    connection = sqlite3.connect(pharmacy)
    connection.executescript(
        "CREATE TABLE records(id INTEGER PRIMARY KEY, search_text TEXT NOT NULL);"
        "INSERT INTO records(search_text) VALUES ('aspirin');"
        "CREATE VIRTUAL TABLE records_fts USING fts5(search_text);"
    )
    connection.close()
    monkeypatch.setenv("EVIMED_MCP_ROOT", str(mcp_root))
    monkeypatch.setenv("EVIMED_PHARMACY_REFERENCE_DB", str(pharmacy))
    monkeypatch.setenv("EVIMED_DRUG_LABEL_DB", str(index))
    sys.modules.pop("evimed_specialist_adapter.evidence_service", None)
    module = importlib.import_module("evimed_specialist_adapter.evidence_service")
    client = TestClient(module.app)
    headers = {"Authorization": f"Bearer {_token(secret)}"}
    endpoint = "/api/v1/evimed/drug-label-search"

    health = client.get("/health").json()
    assert health["ready"] is True
    assert "drug_label_search" in health["tools"]
    assert health["drugLabelIndex"]["release"] == report["release"]
    assert client.post(endpoint, json={"labelId": "label:国药准字J20130078"}).status_code == 401
    body = client.post(endpoint, json={"labelId": "label:国药准字J20130078", "sections": ["contraindications"]}, headers=headers).json()
    assert body["status"] == "warning"
    label = body["data"]["label"]
    assert label["approvalNumber"] == "国药准字J20130078"
    # The whole label crosses the wire: the runtime preserves it, then trims.
    assert all(section["text"] for section in label["sections"])
    found = client.post(endpoint, json={"drug": "阿司匹林"}, headers=headers).json()
    assert found["data"]["items"][0]["labelId"] == "label:国药准字J20130078"

    # Not shipped yet: the adapter stays ready and says so, a read by id is
    # refused by name, and a search goes on to the public connectors.
    monkeypatch.setenv("EVIMED_DRUG_LABEL_DB", str(tmp_path / "absent.sqlite"))
    health = client.get("/health").json()
    assert health["ready"] is True
    assert health["drugLabelIndex"] == {"configured": False}
    missing = client.post(endpoint, json={"labelId": "label:国药准字J20130078"}, headers=headers).json()
    assert missing["error"]["code"] == "drug_label_index_unconfigured"


def test_evidence_adapter_serves_the_terminology_file_without_depending_on_it(tmp_path, monkeypatch) -> None:
    _, _, secret, _ = _load_service(tmp_path, monkeypatch)
    mcp_root = Path(__file__).resolve().parents[2] / "runtime" / "mcp" / "evimed-research"
    monkeypatch.syspath_prepend(str(mcp_root / "test"))
    import test_terminology

    pharmacy = tmp_path / "pharmacy.sqlite"
    connection = sqlite3.connect(pharmacy)
    connection.executescript(
        "CREATE TABLE records(id INTEGER PRIMARY KEY, search_text TEXT NOT NULL);"
        "INSERT INTO records(search_text) VALUES ('aspirin');"
        "CREATE VIRTUAL TABLE records_fts USING fts5(search_text);"
    )
    connection.close()
    terminology_file = tmp_path / "terminology.sqlite"
    test_terminology.build(str(terminology_file))
    monkeypatch.setenv("EVIMED_MCP_ROOT", str(mcp_root))
    monkeypatch.setenv("EVIMED_PHARMACY_REFERENCE_DB", str(pharmacy))
    monkeypatch.setenv("EVIMED_TERMINOLOGY_DB", str(terminology_file))
    sys.modules.pop("evimed_specialist_adapter.evidence_service", None)
    module = importlib.import_module("evimed_specialist_adapter.evidence_service")
    client = TestClient(module.app)
    headers = {"Authorization": f"Bearer {_token(secret)}"}
    endpoint = "/api/v1/evimed/terminology-lookup"

    health = client.get("/health").json()
    assert health["ready"] is True
    assert "terminology_lookup" in health["tools"]
    assert health["terminology"]["available"] is True
    assert client.post(endpoint, json={"term": "肺癌"}).status_code == 401
    body = client.post(endpoint, json={"term": "肺癌", "limit": 1}, headers=headers).json()
    assert body["status"] == "success"
    assert body["data"]["matches"][0]["english"] == "Lung Carcinoma"
    assert body["sources"][0]["source"] == "evimed-terminology"

    # Not shipped: the adapter stays ready, says so on /health, and answers the lookup with a warning the runtime reads as "keep the built-in table".
    monkeypatch.setenv("EVIMED_TERMINOLOGY_DB", str(tmp_path / "absent.sqlite"))
    health = client.get("/health").json()
    assert health["ready"] is True
    assert health["terminology"] == {"configured": True, "available": False, "reason": "terminology_unavailable"}
    missing = client.post(endpoint, json={"term": "肺癌"}, headers=headers).json()
    assert missing["status"] == "warning"
    assert "data" not in missing


@pytest.mark.parametrize("model", ["deepseek-v4.1-flash", "deepseek-unknown", ""])
def test_capabilities_reject_an_uncertified_model(tmp_path, monkeypatch, model):
    _, client, secret, _ = _load_service(tmp_path, monkeypatch)
    monkeypatch.setenv("LLM_MODEL", model)
    response = client.post("/api/v1/evimed/bibliometric-analysis",
        json={"action": "capabilities"},
        headers={"Authorization": f"Bearer {_token(secret)}"})
    assert response.json()["error"]["code"] == "specialist_model_config_unavailable"


def test_research_knowledge_snapshot_is_optional_and_read_only(tmp_path, monkeypatch):
    _, _, secret, _ = _load_service(tmp_path, monkeypatch)
    root = Path(__file__).resolve().parents[2]
    lab = root / "evals/research-knowledge"
    monkeypatch.syspath_prepend(str(lab))
    from bundle import build_bundle
    from condense import condense
    from corrections import write_notices
    from knowledge import records

    monkeypatch.setenv("EVIMED_MCP_ROOT", str(root / "runtime/mcp/evimed-research"))
    path = tmp_path / "research-knowledge.sqlite"
    monkeypatch.setenv("EVIMED_RESEARCH_KNOWLEDGE_DB", str(path))
    sys.modules.pop("evimed_specialist_adapter.evidence_service", None)
    module = importlib.import_module("evimed_specialist_adapter.evidence_service")
    monkeypatch.setattr(module, "_pharmacy_database_ready", lambda: True)
    client = TestClient(module.app)
    endpoint = "/api/v1/evimed/research-knowledge-search"
    headers = {"Authorization": f"Bearer {_token(secret)}"}

    def search(query, **filters):
        response = client.post(endpoint, json=dict(query=query, **filters), headers=headers)
        assert response.status_code == 200
        return response.json()

    assert client.post(endpoint, json={"query": "validation"}).status_code == 401
    for content in (None, b"not a database", b""):
        if content is not None:
            path.write_bytes(content)
        health = client.get("/health").json()
        assert health["ready"] and health["researchKnowledge"]["status"] == "unavailable"
        assert "research_knowledge_search" in health["tools"]
        assert search("validation")["data"] == {"status": "unavailable", "items": []}
        if content is None:
            assert not path.exists()

    cards = tmp_path / "cards.jsonl"
    cards.write_text((lab / "fixtures/cards.jsonl").read_text().replace("blood pressure", "慢性高血压管理"))
    condense(cards, tmp_path)
    meta = build_bundle(cards, tmp_path / "objects.jsonl", path, frozen_on="2026-12-13")
    original = path.read_bytes()
    health = client.get("/health").json()
    assert health["ready"] and health["researchKnowledge"] == {"status": "available", **meta}
    filters = dict(kind="pitfall", tool="meta-analysis", since=2024)
    result = search("validation", **filters)
    assert result["status"] == "success"
    item, = result["data"]["items"]
    assert item["family_count"] == 30 and item["report_count"] == 40
    assert item["suggested_tools"]["meta-analysis"] == 16
    for slug in item["suggested_tools"]:
        assert search("validation", **{**filters, "tool": slug})["data"]["items"] == [item]
    assert search("validation", **{**filters, "tool": "analysis"})["data"]["status"] == "empty"
    assert item["years"] == [2021, 2024]
    assert len(item["evidence"]) == 8
    for quote in item["evidence"]:
        assert quote["quote"] and "section" in quote
        assert "background" in quote and "suggested_tools" in quote
        assert quote["url"] == f"https://pmc.ncbi.nlm.nih.gov/articles/{quote['pmcid']}/"
        assert any(source["id"] == quote["pmcid"] and source["url"] == quote["url"]
                   for source in result["sources"])
    for change in (dict(kind="method"), dict(tool="unknown"), dict(since=2025)):
        assert search("validation", **{**filters, **change})["data"]["status"] == "empty"
    # A rare quote-only term outranks common words, even with limit applied.
    top, = search("the equations", limit=1)["data"]["items"]
    assert top["name"] == "MULTIPLE IMPUTATION"
    assert "equations" in top["evidence"][0]["quote"] and top["evidence"][0]["section"] == "Methods"
    assert search("高血压", kind="problem")["data"]["items"]
    with sqlite3.connect(":memory:") as plain:
        plain.execute("CREATE VIRTUAL TABLE raw USING fts5(topic)")
        plain.execute("INSERT INTO raw VALUES ('慢性高血压管理')")
        assert plain.execute("SELECT count(*) FROM raw WHERE raw MATCH '高血压'").fetchone() == (0,)
    for query in ("肾脏", '" * () : -', "absentidentifier"):
        assert search(query)["data"]["status"] == "empty"
    # The FTS operators below are search text, including quotes and punctuation.
    assert search('"validation" OR * : (')["data"]["items"]
    for limit in range(1, 21):
        hits = search("the validation outcome analysis of in and", limit=limit)["data"]["items"]
        assert len(hits) == limit
    # A search that runs out of time says so; it is neither an empty result nor a missing archive (2026-12-13 staging:
    # the first query on a cold 539 MB snapshot passed the 2 s deadline and read as "unavailable").
    monkeypatch.setattr(module, "KNOWLEDGE_SEARCH_SECONDS", 0.0)
    monkeypatch.setattr(module, "KNOWLEDGE_PROGRESS_STEPS", 1)
    slow = search("the validation outcome analysis of in and")
    assert slow["status"] == "warning" and slow["data"] == {"status": "timeout", "items": []}
    monkeypatch.setattr(module, "KNOWLEDGE_SEARCH_SECONDS", 8.0)
    assert search("the validation outcome analysis of in and")["data"]["items"], "control: in time, the same search answers"
    for invalid in ({"limit": 0}, {"limit": 21}, {"limit": True}, {"since": "2024"},
                    {"kind": "finding"}, {"tool": []}, {"query": "a" * 513}):
        assert client.post(endpoint, json={"query": "bias", **invalid}, headers=headers).status_code == 422
    assert path.read_bytes() == original
    # v1 volumes used a single scalar slug. Probe the compatibility branch
    # separately so a partial slug cannot become a match during migration.
    with sqlite3.connect(path) as legacy:
        legacy.execute("UPDATE meta SET source_schema='research-knowledge/v1'")
        legacy.execute("UPDATE knowledge SET tool='meta-analysis'")
    assert search("validation", **filters)["data"]["items"] == [item]
    assert search("validation", tool="analysis")["data"]["status"] == "empty"
    assert "sourceStatus" not in item
    assert "no publication-notice check metadata" in result["data"]["sourceStatusMeaning"]

    articles = {str(index): row["pmcid"] for index, row in enumerate(records(cards), start=1)}
    pmid, pmcid = next((pmid, pmcid) for pmid, pmcid in articles.items()
                      if pmcid not in {quote["pmcid"] for quote in item["evidence"]})
    checked = {source: [] for source in articles}
    notice = dict(kind="corrected", noticePmid="101", noticeDate="2026-12")
    checked[pmid] = [notice]
    fetched = "2026-12-14T01:00:00+00:00"
    write_notices(tmp_path, articles, [dict(fetchedAt=fetched, checked=checked)])
    meta = build_bundle(cards, tmp_path / "objects.jsonl", path, notices_path=tmp_path / "notices.jsonl")
    data = search("validation", **filters)["data"]
    flagged, = data["items"]
    assert flagged == {**item, "sourceStatus": dict(status="corrected", notices=[
        dict(pmid=pmid, pmcid=pmcid, **notice, fetchedAt=fetched)
    ])}
    assert data["archive"] == meta
    assert "no linked PubMed notice was found" in data["sourceStatusMeaning"]
