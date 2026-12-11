"""INV-21: one specialist job id is admitted once — two `start` calls naming the same `jobId` never start two workers.

`deploy/specialist-adapter/evimed_specialist_adapter/service.py` `_start` (non-MR kinds) checks
`(run_root / job_id).exists() or state_path.exists()`, then creates the directories with `exist_ok=True`, then writes
the state with `os.replace` (`_atomic_json`), then starts the worker. FastAPI runs the sync endpoint in a thread pool,
so two requests run `_start` at once. This script drives the real `call()` from two threads and holds both inside the
window between the check and the first directory it creates (on `_ensure_directory`), which is one interleaving the
thread pool allows, forced deterministically. The invariant holds when at most one worker is started for the id.

Exit status 0 when it holds, 1 when it is refuted (the current code: two workers, the second state file replacing
the first). Once the claim is one exclusive create, the second call is refused before the barrier and the barrier
times out harmlessly.
"""
from __future__ import annotations

import importlib
import os
import sys
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "deploy" / "specialist-adapter"))


def main() -> int:
    base = Path(tempfile.mkdtemp(prefix="start-race-", dir=os.getenv("TMPDIR") or None))
    agent = base / "agent"
    (agent / "services").mkdir(parents=True)
    (agent / "services" / "task_service.py").write_text("# topic marker\n", encoding="utf-8")
    (agent / "evimed_runner.py").write_text("# never run: the worker is replaced below\n", encoding="utf-8")
    data = base / "data"
    workspace = data / "users" / "user1" / "projects" / "project1" / "workspace"
    workspace.mkdir(parents=True)
    signing = base / "signing.secret"
    signing.write_text("invariant-only-signing-secret-32-bytes!", encoding="utf-8")
    signing.chmod(0o600)
    model = base / "model.secret"
    model.write_text("invariant-model-key", encoding="utf-8")
    model.chmod(0o600)
    os.environ.update({
        "EVIMED_SPECIALIST_KIND": "research-topic-selection", "EVIMED_AGENT_ROOT": str(agent), "EVIMED_DATA_ROOT": str(data),
        "EVIMED_WORKLOAD_SIGNING_SECRET_FILE": str(signing), "LLM_API_KEY_FILE": str(model), "LLM_MODEL": "deepseek-flash",
    })
    service = importlib.import_module("evimed_specialist_adapter.service")

    started: list[str] = []
    barrier = threading.Barrier(2, timeout=3)

    class Worker:
        def __init__(self, *args, **kwargs):
            started.append(kwargs.get("cwd", ""))

    ensure = service._ensure_directory
    first = threading.local()

    def held_ensure(workspace_root, target):
        # The first directory a `_start` creates comes right after its existence check (service.py `_start`): holding both
        # calls here is the interleaving where both have passed the check and neither has created anything yet.
        if not getattr(first, "passed", False):
            first.passed = True
            try:
                barrier.wait()
            except threading.BrokenBarrierError:
                pass
        return ensure(workspace_root, target)

    service.subprocess.Popen = Worker
    service._ensure_directory = held_ensure
    request = {"action": "start", "jobId": "topic-invariant-race-0001", "researchDirection": "Dialysis adherence"}
    results: list[dict] = []

    def start() -> None:
        results.append(service.call(dict(request), workspace, None, {"userId": "user1", "projectId": "project1"}))

    threads = [threading.Thread(target=start) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    admitted = [result for result in results if result.get("data", {}).get("jobId") == request["jobId"]]
    if not admitted:
        # No vacuous truth: a run where nothing was admitted proves nothing about admitting twice.
        print(f"FAILED  the precondition did not hold, no start was admitted: {results}")
        return 1
    if len(started) > 1 or len(admitted) > 1:
        print(f"REFUTED one job id admitted {len(admitted)} times and {len(started)} workers started for it "
              "(service.py _start: exists() check, mkdir(exist_ok=True), os.replace, Popen)")
        return 1
    print(f"HOLDS   one job id, one worker ({len(started)} started, {len(results) - len(admitted)} refused)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
