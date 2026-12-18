"""Authenticated SaaS adapter for fixed-argument EviMed specialist runners.

The service derives project scope exclusively from a short-lived platform token,
launches one reviewed ``evimed_runner.py`` with fixed arguments, and publishes
only workspace-relative artifacts. It intentionally accepts no executable,
environment variable, absolute output path, or caller-supplied tenant scope.
"""
from __future__ import annotations

import fcntl
import importlib.util
import json
import os
import re
import secrets
import signal
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator

from fastapi import Header, Body, FastAPI, HTTPException, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .mr_job_store import MRJobStore
from . import audit_receipt, engine_model, isolated_job, job_slots, usage_report
from .security import _authorized_claims, _read_secret, _signing_secret


_SAFE_WORKSPACE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_. -]{0,127}$")
_STATE_LIMIT = 256 * 1024
_LOG_TAIL_LIMIT = 16 * 1024
_WORKERS: dict[str, subprocess.Popen[bytes]] = {}
#: How often a running job's state is rewritten while its engine works. A
#: poller tells a slow job from a dead one by `updatedAt`: on 2026-09-27 a
#: research-topic job PubMed was throttling still carried its start time after
#: fifteen minutes, was recorded as dead, and succeeded six minutes later.
_HEARTBEAT_SECONDS = 30.0
#: Where an engine that knows its own stage says so: `{"stage", "percent"}`.
_PROGRESS_ENV = "EVIMED_JOB_PROGRESS_FILE"
_PROGRESS_LIMIT = 4 * 1024
#: The failure codes a failed MR runner may hand the run: its closed families
#: and three named delivery codes. `mr_open_` is the token-free GWAS Catalog
#: path. Until it was added here (2026-09-28) every one of its refusals — a
#: PubMed id with two studies, a study EBI has no harmonised file for, the same
#: study on both sides — reached the run as "The fixed MR runner failed." with
#: no code, and three production jobs in a row read as a broken engine.
_MR_RUNNER_CODE = re.compile(r"mr_(?:input|analysis|open)_[a-z_]{1,80}")
_MR_RUNNER_NAMED_CODES = frozenset({
    "mr_interpretation_failed", "mr_interpretation_incomplete", "mr_plot_generation_failed",
    "analysis_failed", "no_instruments", "no_outcome_data", "insufficient_harmonised_snps", "ld_clumping_failed",
    "opengwas_auth_failed", "opengwas_rate_limited", "opengwas_unavailable", "mr_analysis_incomplete", "mr_no_instruments",
})
_MR_RUNNER_FAILED = "The fixed MR runner failed."
_MR_RUNNER_MESSAGE_LIMIT = 2000
#: What a job that the deployment's specialist cap kept from starting ends as. An
#: existing code, not a new one: nothing ran, the deployment was at capacity, and
#: trying again later is the whole remedy -- the same fact as an engine that is
#: not running, which this code already says.
_SLOT_FAILURE_CODE = "specialist_worker_unavailable"
#: Why an optional data source was not used, in the three words every engine's
#: result uses (`sourcesNotUsed`): the deployment and the researcher have no key
#: for it, it answered no, or it could not be reached.
_SOURCE_STATUSES = frozenset({"not_configured", "refused", "unreachable"})
#: What a job the engine's wall clock stopped ends as (`job_slots.execution_timeout()`):
#: a named code of its own, because "the engine failed" and "the engine did not
#: finish in the time a job may take" ask for different next steps. `124` is the
#: exit status `timeout(1)` and the MR engine's own wall clock use for it.
_TIMEOUT_CODE = "specialist_job_timeout"
#: The engine ended because the request had nothing to work on (`status: no_input`): its own state, never a generic engine failure.
_NO_INPUT_CODE = "specialist_no_input"
_TIMEOUT_RETURN_CODE = 124


SPECS: dict[str, dict[str, Any]] = {
    "mendelian-randomization": {
        "label": "Mendelian randomization",
        "endpoint": "/api/v1/evimed/mendelian-randomization",
        "prefix": "mr-",
        "directory": "mendelian-randomization-runs",
        "marker": "mr_agent/core/engine.py",
        "required": ("exposure", "outcome"),
        "inputs": (
            "exposure",
            "outcome",
            "outputLanguage",
            "analysisDirection",
            "exposureSource",
            "outcomeSource",
        ),
    },
    "bibliometric-analysis": {
        "label": "Bibliometric analysis",
        "endpoint": "/api/v1/evimed/bibliometric-analysis",
        "prefix": "bibliometric-",
        "directory": "bibliometric-analysis-runs",
        "marker": "src/bibliometric/pipeline.py",
        "required": ("topic",),
        "inputs": ("topic", "dateFrom", "dateTo", "maxRecords", "outputLanguage"),
    },
    "research-topic-selection": {
        "label": "Research topic selection",
        "endpoint": "/api/v1/evimed/research-topic-selection",
        "prefix": "topic-",
        "directory": "research-topic-runs",
        "marker": "services/task_service.py",
        "required": ("researchDirection",),
        "inputs": (
            "researchDirection",
            "outputLanguage",
            "availableData",
            "population",
            "studySetting",
            "resourceConstraints",
        ),
    },
    "peer-review": {
        "label": "Peer review",
        "endpoint": "/api/v1/evimed/peer-review",
        "prefix": "review-",
        "directory": "peer-review-runs",
        "marker": "src/main_v2.py",
        "required": ("manuscript",),
        "inputs": ("manuscript", "articleType", "outputLanguage", "rubrics"),
    },
    "drug-safety-analysis": {
        "label": "Drug safety analysis",
        "endpoint": "/api/v1/evimed/drug-safety-analysis",
        "prefix": "safety-",
        "directory": "drug-safety-runs",
        "marker": "safety_agent/analysis/pipeline.py",
        "required": ("drug",),
        "inputs": (
            "drug",
            "reactions",
            "outputLanguage",
            "drugAliases",
            "suspectRoles",
            "administrationRoutes",
            "studyDateFrom",
            "studyDateTo",
            "backgroundDateFrom",
            "backgroundDateTo",
            "indication",
        ),
    },
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _job_id(arguments: dict[str, Any], spec: dict[str, Any]) -> str:
    requested = arguments.get("jobId")
    if requested is None:
        return f"{spec['prefix']}{time.strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(6)}"
    if not isinstance(requested, str) or not re.fullmatch(
        re.escape(spec["prefix"]) + r"[a-z0-9-]{8,80}", requested
    ):
        raise ValueError(
            "jobId must use the specialist prefix and contain only lowercase letters, numbers, and hyphens"
        )
    return requested


def _kind() -> str:
    kind = os.getenv("EVIMED_SPECIALIST_KIND", "").strip()
    if kind not in SPECS:
        raise RuntimeError("EVIMED_SPECIALIST_KIND is not a supported specialist")
    return kind


def _spec() -> dict[str, Any]:
    return SPECS[_kind()]


def _accepted_start_inputs() -> list[str]:
    inputs = [*_spec()["inputs"]]
    if _kind() == "research-topic-selection":
        inputs.append("jobId")
    return inputs


def _agent_root() -> Path:
    root = Path(os.getenv("EVIMED_AGENT_ROOT", "/agent"))
    if not root.is_absolute() or "\0" in str(root):
        raise RuntimeError("invalid specialist root")
    resolved = root.resolve()
    spec = _spec()
    if (
        not resolved.is_dir()
        or not (resolved / spec["marker"]).is_file()
        or not (resolved / "evimed_runner.py").is_file()
    ):
        raise RuntimeError("specialist source is unavailable")
    return resolved


def _no_symlink_tree(root: Path, target: Path) -> None:
    root = root.resolve()
    target = target.absolute()
    if target != root and root not in target.parents:
        raise ValueError("workspace path escaped the EviMed data root")
    current = root
    for part in target.relative_to(root).parts:
        current = current / part
        info = current.lstat()
        if stat.S_ISLNK(info.st_mode):
            raise ValueError("symbolic links are not allowed in workspace paths")
    if target.resolve() != target:
        raise ValueError("symbolic links are not allowed in workspace paths")


def workspace_for_claims(claims: dict[str, Any], data_root: str | Path | None = None) -> Path:
    root = Path(data_root or os.getenv("EVIMED_DATA_ROOT", "/data")).resolve()
    base = root / "users" / claims["userId"] / "projects" / claims["projectId"] / "workspace"
    try:
        _no_symlink_tree(root, base)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="EviMed project workspace not found") from exc
    active = ""
    project_file = base.parent / "project.json"
    if project_file.exists():
        if project_file.is_symlink() or project_file.stat().st_size > 128 * 1024:
            raise HTTPException(status_code=400, detail="Invalid EviMed project metadata")
        try:
            active = str(json.loads(project_file.read_text(encoding="utf-8")).get("activeWorkspace") or "")
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise HTTPException(status_code=400, detail="Invalid EviMed project metadata") from exc
        if active and not _SAFE_WORKSPACE.fullmatch(active):
            raise HTTPException(status_code=400, detail="Invalid active workspace")
    workspace = base / active if active else base
    try:
        _no_symlink_tree(root, workspace)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Active EviMed workspace not found") from exc
    return workspace


def _atomic_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.exists() and path.is_symlink():
        raise RuntimeError("job state must not be a symbolic link")
    payload = json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8")
    if len(payload) > _STATE_LIMIT:
        raise RuntimeError("job state exceeded its size limit")
    temporary = path.with_name(f".{path.name}.{secrets.token_hex(8)}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(descriptor, payload)
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    os.replace(temporary, path)


def _mr_store() -> MRJobStore:
    return MRJobStore(Path(os.getenv("EVIMED_DATA_ROOT", "/data")), _mr_inputs())


_STATE_LOCKS_GUARD = threading.Lock()
_STATE_LOCKS: dict[str, threading.Lock] = {}


@contextmanager
def _state_lock(state_path: Path) -> Iterator[None]:
    """Serialize read-modify-write transitions on a job state file across threads and processes.

    Prevents a lost-update race where a queued worker's `slotWait` heartbeat overwrites
    an explicit `action=cancel` transition back to `queued`.
    """
    key = str(state_path.resolve())
    with _STATE_LOCKS_GUARD:
        tlock = _STATE_LOCKS.get(key)
        if tlock is None:
            tlock = threading.Lock()
            _STATE_LOCKS[key] = tlock
    with tlock:
        if _kind() == "mendelian-randomization":
            # MR state lives in the protected MRJobStore (which holds its own per-job flock).
            yield
            return
        lock_path = state_path.with_suffix(state_path.suffix + ".lock")
        fd = None
        try:
            lock_path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            if fd is not None:
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                finally:
                    os.close(fd)


def _read_state(state_path: Path) -> dict[str, Any]:
    if _kind() == "mendelian-randomization":
        return _mr_store().read(state_path)
    return _read_json(state_path)


def _write_state(
    state_path: Path, state: dict[str, Any], *, create: bool = False
) -> None:
    if _kind() == "mendelian-randomization":
        _mr_store().write(state_path, state, create=create)
    else:
        _atomic_json(state_path, state)


def _read_json(path: Path) -> dict[str, Any]:
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_size <= 0 or before.st_size > _STATE_LIMIT:
            raise RuntimeError("invalid job state")
        raw = os.read(descriptor, _STATE_LIMIT + 1)
        after = os.fstat(descriptor)
        if (
            len(raw) > _STATE_LIMIT
            or before.st_dev != after.st_dev
            or before.st_ino != after.st_ino
            or before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
        ):
            raise RuntimeError("job state changed while it was read")
        value = json.loads(raw.decode("utf-8"))
        if not isinstance(value, dict):
            raise RuntimeError("invalid job state")
        return value
    finally:
        os.close(descriptor)


def _moment(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else None


def _seconds_since(value: Any, now: datetime) -> int | None:
    moment = _moment(value)
    return None if moment is None else max(0, int((now - moment).total_seconds()))


def _liveness(state: dict[str, Any]) -> dict[str, Any]:
    """What a poller needs to tell a slow job from a dead one."""
    now = datetime.now(timezone.utc)
    facts: dict[str, Any] = {
        "updatedAt": state.get("updatedAt"),
        "heartbeatSeconds": int(_HEARTBEAT_SECONDS),
    }
    for key, moment in (("secondsSinceUpdate", "updatedAt"), ("elapsedSeconds", "createdAt")):
        seconds = _seconds_since(state.get(moment), now)
        if seconds is not None:
            facts[key] = seconds
    if isinstance(state.get("progress"), dict):
        facts["progress"] = state["progress"]
    return facts


def _engine_progress(path: Path | None) -> dict[str, Any] | None:
    """The engine's own `{"stage", "percent"}`, when it reports one; None otherwise."""
    if path is None:
        return None
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    except OSError:
        return None
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= _PROGRESS_LIMIT:
            return None
        value = json.loads(os.read(descriptor, _PROGRESS_LIMIT + 1).decode("utf-8"))
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    finally:
        os.close(descriptor)
    stage = value.get("stage") if isinstance(value, dict) else None
    if not isinstance(stage, str) or not stage.strip() or len(stage) > 200 or not stage.isprintable():
        return None
    progress: dict[str, Any] = {"stage": stage.strip()}
    if type(value.get("percent")) is int and 0 <= value["percent"] <= 100:
        progress["percent"] = value["percent"]
    return progress


def _log_line(log_path: Path | None, text: str) -> None:
    if log_path is None:
        return
    try:
        descriptor = os.open(
            log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0), 0o600
        )
        with os.fdopen(descriptor, "ab", buffering=0) as log:
            log.write(f"\n{text}\n".encode("utf-8"))
    except OSError:
        pass


@contextmanager
def _heartbeat(
    state_path: Path,
    state: dict[str, Any],
    *,
    read: Callable[[Path], dict[str, Any]],
    write: Callable[[Path, dict[str, Any]], None],
    progress_path: Path | None = None,
) -> Iterator[None]:
    """Advance a running job's `updatedAt` while its engine works.

    The state keeps one writer at a time: the worker writes before this starts
    and after it has stopped, and the status handler writes only for a worker
    that is gone. Each beat still re-reads first and stops as soon as the state
    on disk is not this worker's running job, so a beat does not revive a job
    someone else has ended; the MR store refuses that write under its lock. A
    beat that cannot be written stops the heartbeat and says why in the job
    log; the engine goes on and the job ends as it would have.
    """
    stop = threading.Event()
    pid = os.getpid()
    log_path = state_path.with_suffix(".log")

    def beat() -> None:
        while not stop.wait(_HEARTBEAT_SECONDS):
            # The job's whole directory is gone: its account or project was deleted while it ran. Nobody will read what it writes, and a
            # file it writes now would put back a directory the deletion took (2026-11-03: a report written 34 seconds after an account was
            # deleted). The worker started this process group for the job, so ending the group ends the engine with it.
            if not state_path.parent.exists():
                for group in set(isolated_job.RUNNING_GROUPS):
                    try:
                        os.killpg(group, signal.SIGKILL)
                    except OSError:
                        pass
                os.killpg(os.getpgrp(), signal.SIGKILL)
                return
            try:
                current = read(state_path)
                if current.get("status") != "running" or current.get("workerPid") != pid:
                    return
                state["updatedAt"] = _now()
                elapsed = _seconds_since(state.get("createdAt"), datetime.now(timezone.utc))
                if elapsed is not None:
                    state["elapsedSeconds"] = elapsed
                progress = _engine_progress(progress_path)
                if progress is not None:
                    state["progress"] = progress
                write(state_path, state)
            except Exception as error:  # noqa: BLE001 — the engine keeps running; the log says why the state stopped advancing
                _log_line(log_path, f"heartbeat stopped: {type(error).__name__}: {error}")
                return

    thread = threading.Thread(target=beat, name="evimed-job-heartbeat", daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join()


def _error(
    code: str,
    message: str,
    retryable: bool = False,
    next_actions: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "status": "error",
        "summary": message,
        "next_actions": next_actions
        or ["Correct the reported specialist precondition before retrying."],
        "error": {
            "code": code,
            "message": message,
            "retryable": retryable,
            "stopReason": "Stop until the specialist precondition is satisfied.",
        },
    }


def _source(job_id: str) -> dict[str, str]:
    return {
        "id": f"{_kind()}:{job_id}",
        "source": _spec()["label"],
        "retrievedAt": _now(),
    }


class MRInputSupportUnavailable(ValueError):
    """A missing reviewed helper is a recoverable deployment dependency."""

    code = "specialist_agent_unavailable"


def _mr_inputs(root: Path | None = None) -> Any:
    """Load the fixed dependency-free helper from the reviewed MR source tree."""
    try:
        location = (root or _agent_root()) / "evimed_local_inputs.py"
        spec = importlib.util.spec_from_file_location(
            "evimed_managed_mr_inputs", location
        )
        if spec is None or spec.loader is None:
            raise RuntimeError("missing loader")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    except Exception:
        raise MRInputSupportUnavailable(
            "Managed MR input support is unavailable."
        ) from None


def _mr_job(root: Path) -> Any:
    try:
        spec = importlib.util.spec_from_file_location(
            "evimed_managed_mr_job", root / "evimed_mr_job.py"
        )
        if spec is None or spec.loader is None:
            raise RuntimeError("missing loader")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    except Exception:
        raise MRInputSupportUnavailable(
            "Managed MR execution support is unavailable."
        ) from None


def _source_evidence(root: Path) -> dict[str, Any]:
    """The whole auditable engine tree and this adapter, hashed one way for every engine.

    The same evidence a worker observation carries and a clean checkout recomputes
    (audit_receipt.current_evidence). It used to be three files for every
    engine but MR, which no verifier could reproduce, so only MR could ever be
    certified.

    Strict, so the clean verifier and the tests can compare against it. A job never
    calls it: `_observe_evidence` is what admission and completion use.
    """
    return audit_receipt.current_evidence(root)


def _observe_evidence(root: Path) -> dict[str, Any]:
    """The evidence a job's record can carry, or why not; it cannot raise.

    Evidence is a label (owner ruling 2026-10-04: the receipt is our own mechanism,
    not a gate on a researcher's job). Until then an engine-source change between
    admission and completion failed a finished MR job as `mr_input_changed`, a stale
    pinned adapter manifest answered HTTP 500 on every start, and any file the
    hashing could not read did the same.
    """
    try:
        return audit_receipt.observe_evidence(root)
    except Exception:  # noqa: BLE001 — a surprise from the label is still only a label
        return {"evidence": None, "unavailable": "audit_evidence_error", "pinnedManifest": "unreadable"}


def _evidence_health() -> dict[str, str]:
    """What /health says of the evidence: the pin's status and whether the source can be hashed.

    Reported, never gating: neither value is an input to `ready` or `serving`, so a
    stale pin cannot make a container unhealthy or refuse a job.
    """
    try:
        observed = _observe_evidence(_agent_root())
    except Exception:  # noqa: BLE001 — no engine source to hash (`serving` already says so); /health never raises over evidence
        return {"adapterManifest": audit_receipt.pinned_manifest_status(), "sourceEvidence": "agent_source_unavailable"}
    return {
        "adapterManifest": observed["pinnedManifest"],
        "sourceEvidence": "observable" if observed["evidence"] is not None else str(observed["unavailable"]),
    }


def _note_evidence(state: dict[str, Any], root: Path) -> None:
    """Record in the job's state what its source evidence did since admission: its record, never its status.

    The input-integrity guards -- the user's files, the published outputs, the MR
    workspace and output bindings -- are not evidence and are not touched here.
    """
    try:
        note = audit_receipt.evidence_note(state.get("sourceEvidence"), state.get("evidenceNote"), _observe_evidence(root))
    except Exception:  # noqa: BLE001 — this runs where an exception would leave a finished job unrecorded
        return
    if note is None:
        state.pop("evidenceNote", None)
    else:
        state["evidenceNote"] = note


def _job_paths(workspace: Path, job_id: str) -> tuple[Path, Path]:
    spec = _spec()
    pattern = re.compile(rf"^{re.escape(spec['prefix'])}[a-z0-9-]{{8,80}}$")
    if not pattern.fullmatch(job_id):
        raise ValueError("invalid specialist job id")
    if _kind() == "mendelian-randomization":
        return _mr_store().paths(workspace, job_id)
    root = workspace / spec["directory"] / ".jobs"
    if root.exists():
        _no_symlink_tree(workspace, root)
    return root / f"{job_id}.json", root / f"{job_id}.log"


def _ensure_directory(workspace: Path, target: Path) -> None:
    target.mkdir(parents=False, exist_ok=True, mode=0o700)
    _no_symlink_tree(workspace, target)


#: Where the runtime container mounts the project's workspace. A path a model read inside it names the same file as the one under the
#: adapter's own workspace, so it is taken as that file instead of being refused for being absolute (R-PERF B12, D4: a manuscript
#: the person had put in the conversation was reported `specialist_input_path_invalid`).
_RUNTIME_WORKSPACE_ROOT = "/workspace"
_MANUSCRIPT_SUFFIXES = frozenset({".pdf", ".docx", ".txt", ".md"})


class ManuscriptPathError(ValueError):
    """The manuscript argument is not a path this adapter can resolve inside the workspace (its form, not its absence)."""

    code = "specialist_input_path_invalid"


class ManuscriptNotFound(ManuscriptPathError):
    """The path is well formed and nothing is there: the file was never put in the workspace. Names what is."""

    code = "specialist_input_not_found"

    def __init__(self, message: str, candidates: list[str]):
        super().__init__(message)
        self.candidates = candidates


def _workspace_relative(raw: str) -> str:
    """The workspace-relative form of what a model can hold for a file: relative, ``./``-prefixed, or inside the runtime's mount."""
    mount = os.getenv("EVIMED_RUNTIME_WORKSPACE_ROOT", _RUNTIME_WORKSPACE_ROOT).rstrip("/") or _RUNTIME_WORKSPACE_ROOT
    if raw == mount or raw.startswith(mount + "/"):
        raw = raw[len(mount):].lstrip("/")
    while raw.startswith("./"):
        raw = raw[2:]
    return raw


def _manuscript_candidates(workspace: Path, limit: int = 8) -> list[str]:
    """Supported manuscript files in the workspace, newest first: what the caller may name instead (bounded, no links followed)."""
    found: list[tuple[float, str]] = []
    pending = [(workspace, 0)]
    scanned = 0
    while pending and scanned < 2000:
        directory, depth = pending.pop()
        try:
            entries = list(os.scandir(directory))
        except OSError:
            continue
        for entry in entries:
            scanned += 1
            if entry.name.startswith(".") or entry.is_symlink():
                continue
            try:
                if entry.is_dir(follow_symlinks=False):
                    if depth < 4:
                        pending.append((Path(entry.path), depth + 1))
                elif Path(entry.name).suffix.casefold() in _MANUSCRIPT_SUFFIXES:
                    found.append((entry.stat(follow_symlinks=False).st_mtime, Path(entry.path).relative_to(workspace).as_posix()))
            except OSError:
                continue
    found.sort(reverse=True)
    return [name for _, name in found[:limit]]


def _workspace_file(workspace: Path, value: Any) -> Path:
    raw = str(value or "").strip()
    if not raw or "\0" in raw:
        raise ManuscriptPathError("manuscript must be the path of a file in the workspace")
    relative = _workspace_relative(raw)
    if not relative or os.path.isabs(relative):
        raise ManuscriptPathError("manuscript must be a workspace-relative path")
    target = workspace / relative
    try:
        _no_symlink_tree(workspace, target)
    except FileNotFoundError as exc:
        raise ManuscriptNotFound("manuscript is not in the workspace", _manuscript_candidates(workspace)) from exc
    except ValueError as exc:
        raise ManuscriptPathError("manuscript is unavailable") from exc
    resolved = target.resolve()
    if not resolved.is_file() or resolved.suffix.casefold() not in _MANUSCRIPT_SUFFIXES:
        raise ManuscriptPathError("manuscript must be a supported managed file")
    return resolved


def _validated_arguments(arguments: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(arguments, dict):
        raise ValueError("request body must be a JSON object")
    action = arguments.get("action")
    if action not in {"capabilities", "start", "status", "cancel"}:
        raise ValueError("action must be capabilities, start, status, or cancel")
    spec = _spec()
    if action == "capabilities":
        allowed = {"action"}
    elif action == "start":
        allowed = {"action", *spec["inputs"]}
        if _kind() == "research-topic-selection":
            allowed.add("jobId")
    elif action == "cancel":
        allowed = {"action", "jobId"}
    else:
        allowed = {"action", "jobId", "waitSeconds"}
    if set(arguments) - allowed:
        raise ValueError("request contains unsupported fields")
    if action == "start":
        if "jobId" in arguments:
            _job_id(arguments, spec)
        if _kind() == "mendelian-randomization":
            _mr_inputs().validate_request(arguments)
        if _kind() == "research-topic-selection":
            for key, limit in (("researchDirection", 4000), ("availableData", 4000), ("population", 1000), ("studySetting", 1000)):
                if key in arguments and (not isinstance(arguments[key], str) or not arguments[key].strip() or len(arguments[key]) > limit):
                    raise ValueError(f"{key} must be a nonempty string of at most {limit} characters")
            if "resourceConstraints" in arguments:
                value = arguments["resourceConstraints"]
                if not isinstance(value, list) or len(value) > 20 or any(
                    not isinstance(item, str) or not item.strip() or len(item) > 200 for item in value
                ):
                    raise ValueError("resourceConstraints must be at most 20 nonempty strings of at most 200 characters")
        if _kind() == "peer-review":
            # The engine decides what the type and the checklists mean (its closed list refuses a rubric it does not ship and says so in
            # its record); the adapter bounds only their form.
            if "articleType" in arguments and (not isinstance(arguments["articleType"], str) or not 1 <= len(arguments["articleType"].strip()) <= 80):
                raise ValueError("articleType must be a nonempty string of at most 80 characters")
            if "outputLanguage" in arguments and arguments["outputLanguage"] not in {"zh", "en"}:
                raise ValueError("outputLanguage must be zh or en")
            if "rubrics" in arguments:
                rubrics = arguments["rubrics"]
                if (not isinstance(rubrics, list) or not 1 <= len(rubrics) <= 8
                        or any(not isinstance(item, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", item) for item in rubrics)):
                    raise ValueError("rubrics must be 1 to 8 checklist ids (lowercase letters, digits, - and _)")
        if _kind() == "drug-safety-analysis":
            if "indication" in arguments and (
                not isinstance(arguments["indication"], str)
                or not arguments["indication"].strip()
                or len(arguments["indication"]) > 200
            ):
                raise ValueError("indication must be a nonempty string of at most 200 characters")
            if "suspectRoles" in arguments:
                roles = arguments["suspectRoles"]
                if (
                    not isinstance(roles, list)
                    or not 1 <= len(roles) <= 4
                    or any(not isinstance(item, str) or item not in {"PS", "SS", "C", "I"} for item in roles)
                ):
                    raise ValueError("suspectRoles must be 1 to 4 FAERS role codes (PS, SS, C, I)")
            if "administrationRoutes" in arguments:
                routes = arguments["administrationRoutes"]
                if (
                    not isinstance(routes, list)
                    or len(routes) > 20
                    or any(not isinstance(item, str) or not item.strip() or len(item) > 200 for item in routes)
                ):
                    raise ValueError("administrationRoutes must be at most 20 nonempty strings")
        for required in spec["required"]:
            if not str(arguments.get(required) or "").strip():
                raise ValueError(f"{required} is required")
    if action in {"status", "cancel"} and not str(arguments.get("jobId") or "").strip():
        raise ValueError("jobId is required")
    if (
        action == "start"
        and _kind() == "bibliometric-analysis"
        and "maxRecords" in arguments
        and (
            type(arguments["maxRecords"]) is not int
            or not 20 <= arguments["maxRecords"] <= 5000
        )
    ):
        raise ValueError("maxRecords must be an integer from 20 through 5000")
    if "waitSeconds" in arguments and (
        type(arguments["waitSeconds"]) is not int
        or not 0 <= arguments["waitSeconds"] <= 60
    ):
        raise ValueError("waitSeconds must be an integer from 0 through 60")
    for key, value in arguments.items():
        if isinstance(value, str) and len(value) > 4000:
            raise ValueError(f"{key} is too long")
        if isinstance(value, list) and (
            len(value) > 50 or any(not isinstance(item, str) or not item.strip() or len(item) > 200 for item in value)
        ):
            raise ValueError(f"{key} contains an invalid list")
    return {key: arguments[key] for key in arguments if arguments[key] is not None}


def _model_ready() -> bool:
    try:
        # Through the gateway a job's credential is issued per job, so this
        # container needs no provider key; directly, it needs the mounted one.
        if engine_model.enabled():
            engine_model.token_url()
        else:
            _read_secret(os.getenv("LLM_API_KEY_FILE", "").strip())
        root = _agent_root()
        if _kind() == "mendelian-randomization" and not all(
            (root / name).is_file()
            for name in ("evimed_local_inputs.py", "evimed_mr_job.py")
        ):
            raise RuntimeError("Managed MR input support is unavailable.")
        _signing_secret()
    except (OSError, UnicodeDecodeError, RuntimeError):
        return False
    return os.getenv("LLM_MODEL", "").strip() == "deepseek-flash"


def _evidence_source_state() -> dict[str, bool]:
    """Whether this deployment holds an EviMed evidence key. Reported, never required.

    The drug-safety engine's evidence layer is optional (it says in its result
    when it was not used), and a source nobody configured is the researcher's to
    configure where they use it (owner ruling 2026-10-04). This container used to
    refuse to serve without the deployment's key file, so a deployment without
    one left the web service waiting on an adapter that would never be healthy.
    """
    try:
        _read_secret(os.getenv("EVIMED_EVIDENCE_SEARCH_KEY_FILE", "").strip())
    except (OSError, UnicodeDecodeError, RuntimeError):
        return {"configured": False}
    return {"configured": True}


# The connectors each engine reads directly from its own environment, outside the
# control plane's public-source gateway: connector id -> the variable the engine
# expects. Every other source goes through the gateway, which applies the same
# precedence — deployment first, then the researcher's own — without our help.
#
# A source nobody configured is the researcher's to configure when they use it
# (2026-10-04 ruling), so what they saved reaches the engine for their job: asked
# of the control plane with the caller's own workload token, handed to the worker
# as an environment variable of that one process, never written to the state file
# and never logged. `apps/server/test/connectorCredentials.test.mjs` holds the
# connector ids here to the control plane's `JOB_SCOPED_CONNECTORS`.
_JOB_CONNECTOR_ENV = {
    "mendelian-randomization": {"opengwas": "OPENGWAS_JWT", "umls": "UMLS_API_KEY"},
    "bibliometric-analysis": {"ncbi": "NCBI_API_KEY"},
    "research-topic-selection": {"ncbi": "NCBI_API_KEY"},
    # The EviMed evidence key is the engine's optional guideline layer: the
    # deployment's own (a mounted file) wins, and a researcher's fills the gap.
    "drug-safety-analysis": {"openfda": "OPENFDA_API_KEY", "evimed-evidence": "EVIMED_EVIDENCE_SEARCH_KEY"},
}
# The connectors where this container's own value wins: the deployment decided
# how the source is reached, so a researcher's key is asked for only where the
# container has none. (OpenGWAS keeps its older shape: its token belongs to a
# person, and the control plane answers with the deployment's one when it holds
# one.) The control plane's answer for these is the researcher's own key only,
# never the deployment's.
_DEPLOYMENT_FIRST_CONNECTORS = frozenset({"umls", "ncbi", "openfda", "evimed-evidence"})
_JOB_ENV_PREFIX = "EVIMED_JOB_CREDENTIAL_"


def _deployment_holds(env_name: str) -> bool:
    """Whether this container already carries a value for the engine variable: set directly, or by a readable file.

    A credential mounted as a file (`<NAME>_FILE`, as the EviMed evidence key is) is
    the deployment's all the same, and an engine reads a direct value before the
    file, so a researcher's key must not be handed over where the file holds one.
    """
    if os.environ.get(env_name, "").strip():
        return True
    location = os.environ.get(f"{env_name}_FILE", "").strip()
    if not location:
        return False
    try:
        return bool(_read_secret(location))
    except (OSError, UnicodeDecodeError, RuntimeError):
        return False


def _job_credentials(workload_token: str | None, only: tuple[str, ...] | None = None) -> dict[str, str]:
    """Credentials for one job, resolved from the control plane for the workload that asked.

    Asked with the runtime's own workload token while it is still valid, and
    handed to the worker only through its spawn environment: the value never
    reaches the queued state file. A control plane without the endpoint, or a
    connector nobody configured, leaves the engine on this container's own
    environment exactly as before. `only` narrows the question to the
    connectors a caller needs (a readiness probe asks about OpenGWAS alone).
    """
    wanted = {
        connector: env_name
        for connector, env_name in _JOB_CONNECTOR_ENV.get(_kind(), {}).items()
        if (only is None or connector in only)
        # Deployment first: this container already holds a value, so nothing is asked.
        and not (connector in _DEPLOYMENT_FIRST_CONNECTORS and _deployment_holds(env_name))
    }
    url = os.getenv("EVIMED_CONNECTOR_CREDENTIAL_URL", "").strip()
    if not wanted or not url or not workload_token:
        return {}
    resolved: dict[str, str] = {}
    for connector, env_name in wanted.items():
        request = urllib.request.Request(
            f"{url}?connector={connector}",
            headers={"accept": "application/json", "Authorization": f"Bearer {workload_token}"},
            method="GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=10) as response:  # noqa: S310 — operator-configured internal URL
                payload = json.loads(response.read(64 * 1024).decode("utf-8"))
        except (urllib.error.URLError, OSError, ValueError, TimeoutError):
            continue
        value = payload.get("data", {}).get("value") if isinstance(payload, dict) else None
        if isinstance(value, str) and value and len(value) <= 8 * 1024 and not re.search(r"[\r\n\0\s]", value):
            resolved[f"{_JOB_ENV_PREFIX}{env_name}"] = value
    return resolved


_OPENGWAS_NEXT_ACTIONS = [
    "Without an OpenGWAS token, start with both sources from the open GWAS Catalog: "
    'exposureSource and outcomeSource as {"type": "gwas_catalog", "accession": "GCST..."} '
    '(or {"type": "gwas_catalog", "pubmedId": "..."} for a paper with one such study), '
    "forward direction; or two uploaded GWAS files with declared preclumped instruments.",
    "Tell the researcher OpenGWAS itself is not configured: they can save their own token under "
    "设置 → 数据源 (issued at api.opengwas.io, valid 14 days) or the operator can set "
    "OPEN_SCIENCE_OPENGWAS_JWT; do not retry an OpenGWAS request without one, and offer to redo this "
    "analysis once it is added.",
]


def _open_data_sources() -> list[str]:
    """The open repositories this engine reads with no credential at all."""
    try:
        return [str(name) for name in getattr(_mr_inputs(), "OPEN_DATA_SOURCES", ())]
    except MRInputSupportUnavailable:
        return []


def _opengwas_state(job_credentials: dict[str, str] | None = None) -> dict[str, Any]:
    """OpenGWAS readiness for one caller: their own token first, else the deployment's.

    The same precedence the worker applies (`_child_environment`), so admission
    and execution judge the same token. Nothing here calls OpenGWAS.
    """
    own = (job_credentials or {}).get(f"{_JOB_ENV_PREFIX}OPENGWAS_JWT", "")
    deployment = os.getenv("OPENGWAS_JWT", "")
    state = _mr_inputs().opengwas_credential_state(own or deployment)
    source = "account" if own else ("deployment" if deployment.strip() else "none")
    return {**state, "source": source}


def _start(
    arguments: dict[str, Any],
    workspace: Path,
    job_credentials: dict[str, str] | None = None,
    owner: dict[str, str] | None = None,
    workload_token: str | None = None,
    execution_context: dict | None = None,
) -> dict[str, Any]:
    if not _model_ready():
        return _error(
            "specialist_model_config_unavailable",
            "DeepSeek V4.1 Flash or the specialist credential boundary is unavailable.",
            True,
        )
    spec = _spec()
    request = {key: arguments[key] for key in spec["inputs"] if key in arguments}
    # What the worker record binds the job to: the request exactly as the caller
    # sent it, before a manuscript path is resolved inside the workspace.
    try:
        request_sha256 = audit_receipt.digest(audit_receipt.canonical(request))
    except ValueError:
        request_sha256 = None  # noncanonical input cannot produce a canonical observation
    if _kind() == "mendelian-randomization":
        # A job that can only fail for want of OpenGWAS is refused here, by
        # name, instead of being queued to fail inside the engine.
        helper = _mr_inputs()
        try:
            helper.require_admission_credential(request, _opengwas_state(job_credentials))
        except helper.MRInputError as error:
            return _error(
                error.code,
                str(error),
                next_actions=(
                    _OPENGWAS_NEXT_ACTIONS
                    if error.code == "mr_input_remote_auth_required"
                    else None
                ),
            )
    if _kind() == "peer-review":
        try:
            request["manuscript"] = str(
                _workspace_file(workspace, request.get("manuscript"))
            )
        except ManuscriptNotFound as exc:
            # Said with what the workspace does hold, so the next call names a real file instead of guessing another path.
            held = exc.candidates
            return _error(
                exc.code,
                f"{exc} ({_spec()['label']} reads a file already in the workspace; none was found at {str(request.get('manuscript'))[:200]}).",
                False,
                next_actions=[
                    *([f"Use one of the manuscript files in the workspace: {', '.join(held)}."] if held else []),
                    "If the manuscript is not in the workspace yet, ask the person to add it (the knowledge base or the composer's attachment) "
                    "and name its workspace path; do not review a manuscript that is not there.",
                ],
            )
        except ValueError as exc:
            return _error(getattr(exc, "code", "specialist_input_path_invalid"), str(exc))
    input_bindings = None
    if _kind() == "mendelian-randomization":
        helper = _mr_inputs()
        try:
            input_bindings = helper.capture_bindings(
                workspace, request, Path(os.getenv("EVIMED_DATA_ROOT", "/data"))
            )
        except helper.MRInputError as error:
            return _error(error.code, str(error))
    job_id = _job_id(arguments, spec)
    # With the lever on, the job's model calls go through the gateway under a
    # credential issued for this job alone. Asked for before anything is
    # reserved on disk, so a refusal leaves nothing behind.
    model_credentials: dict[str, str] = {}
    if engine_model.enabled():
        try:
            model_credentials = engine_model.request_credential(
                url=engine_model.token_url(),
                secret=_signing_secret(),
                workload_token=workload_token,
                kind=_kind(),
                job_id=job_id,
                execution_context=execution_context,
            )
        except (engine_model.EngineModelUnavailable, OSError, RuntimeError, UnicodeDecodeError) as error:
            return _error(
                "specialist_model_gateway_unavailable",
                f"The model gateway did not admit this job: {error}.",
                True,
            )
    run_root = workspace / spec["directory"]
    queue_record = None
    if _kind() == "mendelian-randomization":
        try:
            store = _mr_store()
            queue_record = store.scope(workspace, create=True)
            if (
                input_bindings["workspace"]
                != queue_record["context"]["identity"]["workspace"]
            ):
                raise ValueError("MR workspace changed before admission.")
            state_path, _ = store.paths(workspace, job_id, record=queue_record)
            output_root = store.reserve_output(queue_record, job_id)
        except FileExistsError:
            return _error(
                "specialist_job_id_conflict", "jobId already exists in this project."
            )
        except (OSError, ValueError):
            return _error(
                "specialist_worker_unavailable",
                "The protected MR queue or workspace scope is unavailable.",
                True,
            )
    else:
        state_path, _ = _job_paths(workspace, job_id)
        for target in (run_root, run_root / ".jobs"):
            _ensure_directory(workspace, target)
        # The job id is claimed by one exclusive create, before anything else is written (INV-21). The endpoint runs in a
        # thread pool, so a check followed by a create lets two calls with one id both pass; `mkdir` without `exist_ok` is
        # atomic, and the call that loses it is refused as a conflict.
        try:
            (run_root / job_id).mkdir(mode=0o700)
        except FileExistsError:
            return _error(
                "specialist_job_id_conflict",
                "jobId already exists in this project workspace.",
            )
        _no_symlink_tree(workspace, run_root / job_id)
        if state_path.exists():
            return _error(
                "specialist_job_id_conflict",
                "jobId already exists in this project workspace.",
            )
        output_root = run_root / job_id / "output"
        _ensure_directory(workspace, output_root)
    root = _agent_root()
    observed = _observe_evidence(root)
    note = audit_receipt.admission_note(observed)
    state = {
        "schemaVersion": 2 if queue_record is not None else 1,
        "kind": _kind(),
        **(
            {
                "queueContext": queue_record["context"],
                "queueGeneration": queue_record["generation"],
            }
            if queue_record is not None
            else {}
        ),
        "jobId": job_id,
        "status": "queued",
        "request": request,
        **({"mrInputBindings": input_bindings} if input_bindings is not None else {}),
        "workspace": str(workspace),
        "outputRoot": str(output_root),
        # Absent when the evidence could not be taken (`evidenceNote` says why):
        # the job is admitted either way.
        **({"sourceEvidence": observed["evidence"]} if observed["evidence"] is not None else {}),
        **({"evidenceNote": note} if note else {}),
        # Whose spend this job is, from the token that admitted it: the usage
        # report at the end names the account and project, and by then the
        # token is long expired. MR carries the same in its queue context.
        **({"owner": owner} if owner and queue_record is None else {}),
        **({"requestSha256": request_sha256} if queue_record is None and request_sha256 else {}),
        # How the engine reaches the model; never the credential itself.
        **({"modelRoute": "gateway"} if model_credentials else {}),
        **({"modelPolicy": json.loads(model_credentials[engine_model.POLICY_ENV])} if engine_model.POLICY_ENV in model_credentials else {}),
        "createdAt": _now(),
        "updatedAt": _now(),
        "artifacts": [],
    }
    try:
        _write_state(state_path, state, create=True)
    except (OSError, ValueError):
        if _kind() != "mendelian-randomization":
            raise
        return _error(
            "specialist_worker_unavailable",
            "The protected MR queue changed before admission.",
            True,
        )
    try:
        worker = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "evimed_specialist_adapter.service",
                "--run-job",
                str(state_path),
            ],
            cwd=str(Path(__file__).resolve().parents[1]),
            env={**os.environ, **(job_credentials or {}), **model_credentials},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        _WORKERS[job_id] = worker
    except OSError:
        state.update(
            {
                "status": "failed",
                "updatedAt": _now(),
                "error": "Specialist worker could not start.",
            }
        )
        _write_state(state_path, state)
        return _error(
            "specialist_worker_unavailable", "Specialist worker could not start.", True
        )
    return {
        "status": "warning",
        "summary": f"{spec['label']} job {job_id} has started.",
        "data": {"jobId": job_id, "jobStatus": "queued"},
        "sources": [_source(job_id)],
        "warnings": [
            "The specialist analysis is still running; interim files are not final results."
        ],
        "next_actions": [
            "Poll this specialist with action=status and the returned jobId."
        ],
    }


def _log_tail(path: Path) -> str:
    descriptor = None
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        size = os.fstat(descriptor).st_size
        os.lseek(descriptor, max(0, size - _LOG_TAIL_LIMIT), os.SEEK_SET)
        return os.read(descriptor, _LOG_TAIL_LIMIT).decode("utf-8", errors="replace")[-2000:]
    except OSError:
        return ""
    finally:
        if descriptor is not None:
            os.close(descriptor)


def _managed_worker_alive(job_id: str, state_path: Path, state: dict[str, Any]) -> bool:
    worker = _WORKERS.get(job_id)
    if worker is not None:
        if worker.poll() is None:
            return True
        _WORKERS.pop(job_id, None)
        return False
    worker_pid = state.get("workerPid")
    if type(worker_pid) is not int or worker_pid <= 1:
        return False
    try:
        command = Path(f"/proc/{worker_pid}/cmdline").read_bytes().split(b"\0")
    except OSError:
        return False
    return (
        (
            str(Path(__file__).resolve()).encode() in command
            or (b"-m" in command and b"evimed_specialist_adapter.service" in command)
        )
        and b"--run-job" in command
        and str(state_path.resolve()).encode() in command
    )


def _terminate_managed_worker(job_id: str, state_path: Path, state: dict[str, Any]) -> bool:
    """Terminate a verified worker process (and its process group) for this job, if still alive."""
    worker = _WORKERS.pop(job_id, None)
    if worker is not None:
        if worker.poll() is None:
            try:
                os.killpg(worker.pid, signal.SIGTERM)
            except OSError:
                try:
                    worker.terminate()
                except OSError:
                    pass
            return True
        return False
    worker_pid = state.get("workerPid")
    if type(worker_pid) is not int or worker_pid <= 1:
        return False
    if not _managed_worker_alive(job_id, state_path, state):
        return False
    try:
        os.killpg(worker_pid, signal.SIGTERM)
        return True
    except OSError:
        try:
            os.kill(worker_pid, signal.SIGTERM)
            return True
        except OSError:
            return False


def _cancel(arguments: dict[str, Any], workspace: Path) -> dict[str, Any]:
    """Explicitly cancel a queued (slot-waiting) or running specialist job. Idempotent on terminal states."""
    job_id = str(arguments.get("jobId") or "")
    try:
        state_path, log_path = _job_paths(workspace, job_id)
    except MRInputSupportUnavailable as error:
        return _error(error.code, str(error), True)
    except (OSError, ValueError, RuntimeError):
        return _error(
            "specialist_job_unavailable", "The requested specialist job is unavailable."
        )
    with _state_lock(state_path):
        try:
            state = _read_state(state_path)
        except MRInputSupportUnavailable as error:
            return _error(error.code, str(error), True)
        except (OSError, ValueError, RuntimeError, json.JSONDecodeError):
            return _error(
                "specialist_job_unavailable", "The requested specialist job is unavailable."
            )
        if (
            state.get("kind") != _kind()
            or state.get("jobId") != job_id
            or Path(state.get("workspace", "")).absolute() != workspace.absolute()
        ):
            return _error("specialist_job_state_invalid", "The specialist job state is invalid.")
        job_status = state.get("status")
        if job_status in {"succeeded", "failed", "canceled"}:
            return {
                "status": "success",
                "summary": f"{_spec()['label']} job {job_id} is already {job_status}.",
                "data": {"jobId": job_id, "jobStatus": job_status, "alreadyTerminal": True},
                "sources": [_source(job_id)],
            }
        if job_status not in {"queued", "running"}:
            return _error("specialist_job_state_invalid", "The specialist job state is invalid.")
        previous_status = job_status
        now = _now()
        state.pop("slotWait", None)
        state.update({
            "status": "canceled",
            "updatedAt": now,
            "finishedAt": now,
            "canceledAt": now,
            "errorCode": "specialist_job_canceled",
            "error": "The specialist job was canceled.",
        })
        try:
            _write_state(state_path, state)
        except ValueError:
            # Terminal MR job raced to completion while canceling: preserve terminal state.
            refreshed = _read_state(state_path)
            final_status = refreshed.get("status")
            if final_status in {"succeeded", "failed", "canceled"}:
                return {
                    "status": "success",
                    "summary": f"{_spec()['label']} job {job_id} is already {final_status}.",
                    "data": {"jobId": job_id, "jobStatus": final_status, "alreadyTerminal": True},
                    "sources": [_source(job_id)],
                }
            raise
    _log_line(log_path, f"cancel: canceled from state={previous_status}")
    signaled = _terminate_managed_worker(job_id, state_path, state)
    return {
        "status": "success",
        "summary": f"{_spec()['label']} job {job_id} canceled (was {previous_status}).",
        "data": {
            "jobId": job_id,
            "jobStatus": "canceled",
            "previousStatus": previous_status,
            "workerSignaled": signaled,
        },
        "sources": [_source(job_id)],
        **({"artifacts": state["artifacts"]} if state.get("artifacts") else {}),
    }


def _status(arguments: dict[str, Any], workspace: Path) -> dict[str, Any]:
    job_id = str(arguments.get("jobId") or "")
    try:
        state_path, log_path = _job_paths(workspace, job_id)
        state = _read_state(state_path)
    except MRInputSupportUnavailable as error:
        return _error(error.code, str(error), True)
    except (OSError, ValueError, RuntimeError, json.JSONDecodeError):
        return _error(
            "specialist_job_unavailable", "The requested specialist job is unavailable."
        )
    if (
        state.get("kind") != _kind()
        or state.get("jobId") != job_id
        or Path(state.get("workspace", "")).absolute() != workspace.absolute()
    ):
        return _error("specialist_job_state_invalid", "The specialist job state is invalid.")
    job_status = state.get("status")
    if job_status in {"queued", "running"}:
        if _managed_worker_alive(job_id, state_path, state):
            # A job waiting for a slot is `queued` and says why in `progress`, the
            # field a poller already reads, so it never looks hung.
            queue = job_slots.stage_of(state.get("slotWait")) if job_status == "queued" else None
            data = {"jobId": job_id, "jobStatus": job_status, **_liveness(state)}
            if queue:
                data["progress"] = {"stage": queue}
            return {
                "status": "warning",
                "summary": (f"{_spec()['label']} job {job_id} is queued. {queue}" if queue
                            else f"{_spec()['label']} job {job_id} is {job_status}."),
                "data": data,
                "sources": [_source(job_id)],
                "warnings": [
                    "The job is queued behind other specialist jobs and has not started; it starts by itself "
                    "when a slot frees. Do not draw conclusions from it."
                    if queue else "The specialist analysis is incomplete; do not draw final conclusions."
                ],
                "next_actions": ["Poll this job again after additional processing time."],
            }
        try:
            refreshed = _read_state(state_path)
        except (OSError, RuntimeError, json.JSONDecodeError):
            refreshed = state
        if refreshed.get("status") not in {"queued", "running"}:
            state = refreshed
            job_status = state.get("status")
        else:
            state.update({
                "status": "failed",
                "updatedAt": _now(),
                "finishedAt": _now(),
                "retryable": True,
                "error": "The specialist worker stopped before publishing a terminal result.",
            })
            try:
                _write_state(state_path, state)
            except ValueError:
                if _kind() != "mendelian-randomization":
                    raise
                state = _read_state(state_path)
                if state.get("status") not in {"succeeded", "failed"}:
                    raise
            job_status = state["status"]
    worker = _WORKERS.pop(job_id, None)
    if worker is not None:
        try:
            worker.wait(timeout=1)
        except subprocess.TimeoutExpired:
            _WORKERS[job_id] = worker
    cleanup = state.get("cleanupError") if _kind() == "mendelian-randomization" else None
    if job_status == "failed" and state.get("slotError"):
        # The deployment's specialist cap kept this job from starting: nothing ran,
        # there is nothing partial to preserve, and trying again later is the remedy.
        return _error(
            _SLOT_FAILURE_CODE,
            str(state.get("error") or "The job did not start."),
            True,
            next_actions=["The deployment's specialist capacity was full or unavailable and this job did not start; "
                          "start the same request again later."],
        )
    if job_status == "failed":
        message = str(state.get("error") or f"{_spec()['label']} execution failed.")
        if _kind() == "mendelian-randomization":
            # No `data` on an error: the runtime's tool contract refuses it and
            # turned this failure into `adapter_contract_failure`, hiding the
            # engine's own code from the run. The cleanup note goes in the text.
            if cleanup:
                message = f"{message} Cleanup: {cleanup.get('message') or cleanup.get('code') or 'incomplete'}."
            failure = _error(
                state.get("errorCode") or "specialist_execution_failed",
                message,
                bool(state.get("retryable")),
            )
            if state.get("partialScientificReceipt") and state.get("artifacts"):
                failure["artifacts"] = state["artifacts"]
                failure["warnings"] = ["Partial scientific outputs from an incomplete MR job; uncomputed or skipped modules are not negative findings."]
                failure["next_actions"] = ["Preserve the published numerical/source projections and report only their stated available scope."]
            return failure
        if state.get("errorCode") == _NO_INPUT_CODE:
            held = state.get("noInput") if isinstance(state.get("noInput"), dict) else {}
            how = str(held.get("howToSupply") or "").strip()
            # No `data` on an error (see the MR branch above): what is missing is in the text.
            missing = str(held.get("missing") or "").strip()
            return _error(_NO_INPUT_CODE, f"{message} (missing: {missing})" if missing else message, False, next_actions=[how] if how else None)
        tail = _log_tail(log_path)
        if tail:
            message = f"{message} Log tail: {tail}"
        failure = _error(
            _TIMEOUT_CODE if state.get("errorCode") == _TIMEOUT_CODE else "specialist_execution_failed",
            message, bool(state.get("retryable")),
        )
        if state.get("artifacts"):
            failure["artifacts"] = state["artifacts"]
            failure["warnings"] = ["These are partial outputs from a failed job; verify their scope before drawing conclusions."]
            failure["next_actions"] = ["Preserve and inspect the available partial outputs; repair only the failed or missing work."]
            failure["error"]["stopReason"] = "The failed step is incomplete; available partial outputs remain usable after review."
        return failure
    if job_status == "canceled":
        return {
            "status": "warning",
            "summary": f"{_spec()['label']} job {job_id} was canceled.",
            "data": {"jobId": job_id, "jobStatus": "canceled", **_liveness(state)},
            "sources": [_source(job_id)],
            "warnings": ["The specialist job was canceled before completion."],
            "next_actions": ["Start a new specialist job if this analysis is still needed."],
            **({"artifacts": state["artifacts"]} if state.get("artifacts") else {}),
        }
    if job_status != "succeeded":
        return _error("specialist_job_state_invalid", "The specialist job state is invalid.")
    finished = _moment(state.get("finishedAt"))
    elapsed = _seconds_since(state.get("createdAt"), finished) if finished else None
    unused = _sources_not_used({"sourcesNotUsed": state.get("sourcesNotUsed")})
    scope = _scope_audit(state.get("scope"))
    scope_warning = _scope_unsupported_warning(scope)
    notes = [
        *([cleanup["message"]] if cleanup else []),
        *([_sources_not_used_warning(unused)] if unused else []),
        *([scope_warning] if scope_warning else []),
    ]
    return {
        "status": "success",
        "summary": f"{_spec()['label']} job {job_id} completed.",
        "data": {"jobId": job_id, "jobStatus": "succeeded",
                 **({"elapsedSeconds": elapsed} if elapsed is not None else {}),
                 **({"cleanupError": cleanup} if cleanup else {}),
                 **({"sourcesNotUsed": unused} if unused else {}),
                 **({"scope": scope} if scope else {}),
                 **({"auditReceipt": state["auditReceipt"]} if state.get("auditReceipt") else {})},
        "sources": [_source(job_id)],
        "artifacts": state.get("artifacts") or [],
        **({"warnings": notes} if notes else {}),
    }


def call(
    arguments: dict[str, Any],
    workspace: Path,
    job_credentials: dict[str, str] | None = None,
    owner: dict[str, str] | None = None,
    workload_token: str | None = None,
    execution_context: dict | None = None,
) -> dict[str, Any]:
    action = arguments["action"]
    if action == "capabilities":
        if not _model_ready():
            return _error(
                "specialist_model_config_unavailable",
                "DeepSeek V4.1 Flash or the specialist credential boundary is unavailable.",
                True,
            )
        opengwas = (
            _opengwas_state(job_credentials)
            if _kind() == "mendelian-randomization"
            else None
        )
        result = {
            "status": "success",
            "summary": f"{_spec()['label']} is configured for managed EviMed SaaS execution.",
            "data": {
                "available": True,
                "model": "deepseek-flash",
                "thinking": True,
                **(
                    {"acceptedStartInputs": _accepted_start_inputs()}
                    if _kind()
                    in {"research-topic-selection", "mendelian-randomization"}
                    else {}
                ),
                **({"opengwas": opengwas} if opengwas is not None else {}),
            },
            "sources": [_source("service")],
        }
        if _kind() == "mendelian-randomization":
            result["data"]["openDataSources"] = _open_data_sources()
        if opengwas is not None and not opengwas["ready"]:
            # The capability's own first step reads this: OpenGWAS data and
            # online clumping are blocked; GWAS Catalog studies and two
            # preclumped local files are not.
            result.update(
                status="warning",
                warnings=[
                    "blocked: OpenGWAS token "
                    + ("expired" if opengwas["reason"] == "opengwas_token_expired" else "missing")
                    + " — OpenGWAS sources, text-based GWAS selection and online LD clumping "
                    "cannot run for this researcher; "
                    + (
                        "open GWAS Catalog studies (type gwas_catalog) and uploaded files can."
                        if result["data"].get("openDataSources") else
                        "only uploaded files with declared preclumped instruments can."
                    )
                ],
                next_actions=_OPENGWAS_NEXT_ACTIONS,
            )
        return result
    if action == "start":
        return _start(arguments, workspace, job_credentials, owner, workload_token, execution_context)
    if action == "cancel":
        return _cancel(arguments, workspace)
    return _status_with_wait(arguments, workspace)


def _status_with_wait(arguments: dict[str, Any], workspace: Path) -> dict[str, Any]:
    """The job's status, held up to `waitSeconds` for something to change (a long poll, so the caller has no timer of its own)."""
    deadline = time.monotonic() + int(arguments.get("waitSeconds", 0))
    first = None
    while True:
        result = _status(arguments, workspace)
        signature = _progress_signature(result)
        if first is None:
            first = signature
        # The wait ends at a terminal state, at the bound, and (so a poller is not asleep through a stage it could act on) as soon as the
        # job's status, the engine's reported stage or its percent differ from what the call first read.
        if signature[0] not in {"queued", "running"} or signature != first or time.monotonic() >= deadline:
            return result
        time.sleep(min(1.0, max(0.0, deadline - time.monotonic())))


def _progress_signature(result: dict[str, Any]) -> tuple[Any, Any, Any]:
    """What a poller can see change: the job's status and the engine's own stage and percent."""
    data = result.get("data") or {}
    progress = data.get("progress") if isinstance(data.get("progress"), dict) else {}
    return (data.get("jobStatus"), progress.get("stage"), progress.get("percent"))


#: How many model calls one engine job runs at once (R-PERF B10). It was forced to 2, so a peer review's four checklists and a topic
#: job's ready modules took turns in pairs. Four runs those together; the ceiling is the provider's per-key rate and the gateway's own
#: per-call reservation, not an engine's wish, so a larger value is refused rather than trusted.
ENGINE_LLM_CONCURRENCY_DEFAULT = 4
ENGINE_LLM_CONCURRENCY_MAX = 8


def _engine_llm_concurrency() -> int:
    raw = os.getenv("EVIMED_ENGINE_LLM_MAX_CONCURRENT", "").strip()
    if not raw:
        return ENGINE_LLM_CONCURRENCY_DEFAULT
    try:
        value = int(raw)
    except ValueError:
        return ENGINE_LLM_CONCURRENCY_DEFAULT
    return value if 1 <= value <= ENGINE_LLM_CONCURRENCY_MAX else ENGINE_LLM_CONCURRENCY_DEFAULT


def _public_cache_dir() -> str | None:
    """Adapter-owned public metadata cache path under <EVIMED_DATA_ROOT>/.openscience/public-cache (outside tenant workspaces).

    Does not create `.openscience` eagerly; engines create the subdirectory only when writing a public cache entry.
    """
    explicit = os.getenv("EVIMED_PUBLIC_CACHE_DIR", "").strip()
    if explicit:
        return explicit
    data_root = os.getenv("EVIMED_DATA_ROOT", "").strip()
    if not data_root:
        return None
    return str(Path(data_root) / ".openscience" / "public-cache")


def _child_environment() -> dict[str, str]:
    environment = dict(os.environ)
    environment.pop("EVIMED_SPECIALIST_AUDIT_SIGNING_KEY_FILE", None)
    gateway_token = environment.pop(engine_model.TOKEN_ENV, "")
    gateway_base = environment.pop(engine_model.BASE_URL_ENV, "")
    policy_raw = environment.pop(engine_model.POLICY_ENV, "")
    # A credential resolved for this job at submission arrives prefixed in the
    # worker's own environment; the engine sees it under the name it expects,
    # in place of whatever this container was started with.
    for name in list(environment):
        if name.startswith(_JOB_ENV_PREFIX):
            environment[name[len(_JOB_ENV_PREFIX):]] = environment.pop(name)
    if gateway_token and gateway_base:
        # The job was admitted through the gateway: its own credential, and
        # not so much as the path of a provider key.
        environment.pop("LLM_API_KEY_FILE", None)
        environment.update(engine_model.child_environment(gateway_token, gateway_base, json.loads(policy_raw) if policy_raw else None))
    else:
        api_key = _read_secret(os.getenv("LLM_API_KEY_FILE", "").strip())
        environment.update({
            "DEEPSEEK_API_KEY": api_key,
            "DEEPSEEK_BASE_URL": os.getenv("LLM_BASE_URL", "https://api.deepseek.com").rstrip("/"),
            "LLM_API_KEY": api_key,
        })
    environment.update({
        "DEEPSEEK_PRO_MODEL": "deepseek-flash",
        "DEEPSEEK_FLASH_MODEL": "deepseek-flash",
        "LLM_MODEL": "deepseek-flash",
        "LLM_ENABLE_THINKING": environment.get("LLM_ENABLE_THINKING", "true"),
        "LLM_REASONING_EFFORT": environment.get("LLM_REASONING_EFFORT", "high"),
        "LLM_MAX_CONCURRENT": str(_engine_llm_concurrency()),
        "MAX_CONCURRENT_REVIEWS": "1",
        "MAX_CONCURRENT_REVIEWS_V2": "1",
        "PYTHONPATH": str(_agent_root()),
    })
    public_cache = _public_cache_dir()
    if public_cache:
        environment["EVIMED_PUBLIC_CACHE_DIR"] = public_cache
        environment["EVIMED_MR_GWASINFO_CACHE_DIR"] = str(Path(public_cache) / "mr-gwasinfo")
    return environment


def _collect_artifacts(workspace: Path, output_root: Path) -> list[dict[str, str]]:
    artifacts = []
    for path in sorted(output_root.rglob("*")):
        if path.is_file() and not path.is_symlink():
            artifacts.append({
                "kind": path.suffix.lstrip(".") or "file",
                "path": path.relative_to(workspace).as_posix(),
            })
    return artifacts[:100]


def _report_usage(state: dict[str, Any], log_path: Path | None) -> None:
    """Forward a finished job's model spend to the control plane, once.

    After the terminal state is written, never before: the job's outcome is
    settled whatever happens to the report. What happened to it goes to the
    job log, where an operator reading a job finds it.
    """
    usage = state.get("usage")
    context = state.get("queueContext") if _kind() == "mendelian-randomization" else state.get("owner")
    if not isinstance(usage, dict) or not isinstance(context, dict):
        return
    if state.get("modelRoute") == "gateway":
        # Every call was reserved and settled by the gateway as it happened;
        # reporting the totals again would book the job twice.
        _log_line(log_path, "usage report: not sent (metered per call by the model gateway)")
        return
    try:
        secret = _signing_secret()
    except Exception:  # noqa: BLE001 — a missing secret is a report that cannot be signed, not a failed job
        outcome = "unsigned (workload signing secret unavailable)"
    else:
        try:
            outcome = usage_report.report(
                url=os.getenv("EVIMED_USAGE_REPORT_URL", "").strip(),
                secret=secret,
                kind=_kind(),
                job_id=str(state.get("jobId") or ""),
                user_id=str(context.get("userId") or ""),
                project_id=str(context.get("projectId") or ""),
                status=str(state.get("status") or ""),
                finished_at=str(state.get("finishedAt") or _now()),
                usage=usage,
            )
        except Exception as error:  # noqa: BLE001 — the job has ended; its log says why no report went
            outcome = f"failed ({type(error).__name__})"
    _log_line(log_path, f"usage report: {outcome}")


def _mr_runner_failure(result: dict[str, Any], secrets: list[bytes]) -> tuple[str | None, str]:
    """The code and message a failed runner's result may give the run.

    The runner's text is withheld by default: an interpretation failure's
    message can carry a model provider's error body. An open-data refusal
    (`mr_open_*`) is raised before any model is called, and its text is the
    catalogue's and EBI's facts — the studies to choose from, the study with no
    harmonised file, the HTTP status and the route — which is what the run needs
    to correct its request. It is shown on one line, bounded, and not at all if
    it holds a credential the runner was given. A code this adapter does not
    forward is still named in the message when it is a plain identifier.
    """
    code = result.get("errorCode")
    if isinstance(code, str) and any(secret in code.encode("utf-8", "replace") for secret in secrets):
        return None, _MR_RUNNER_FAILED
    if not isinstance(code, str) or not (
        _MR_RUNNER_CODE.fullmatch(code) or code in _MR_RUNNER_NAMED_CODES
    ):
        named = isinstance(code, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,79}", code)
        return None, (f"{_MR_RUNNER_FAILED[:-1]} ({code})." if named else _MR_RUNNER_FAILED)
    message = result.get("error")
    if not code.startswith("mr_open_") or not isinstance(message, str):
        return code, _MR_RUNNER_FAILED
    text = "".join(character for character in " ".join(message.split()) if character.isprintable())
    if not text or any(
        secret in candidate.encode("utf-8", "replace") for secret in secrets for candidate in (message, text)
    ):
        return code, _MR_RUNNER_FAILED
    if len(text) > _MR_RUNNER_MESSAGE_LIMIT:
        text = text[: _MR_RUNNER_MESSAGE_LIMIT - 1] + "…"
    return code, text


def _run_isolated_mr(
    state_path: Path, state: dict[str, Any], root: Path, data_root: Path
) -> int:
    """The hosted worker retains authority and never executes in the shared volume."""
    helper = _mr_inputs(root)
    state.update(
        status="running", workerPid=os.getpid(), startedAt=_now(), updatedAt=_now()
    )
    _write_state(state_path, state)
    try:
        jobs = _mr_job(root)
        job = jobs.Job(
            workspace=Path(state["workspace"]),
            output_root=Path(state["outputRoot"]),
            data_root=data_root,
            request=state["request"],
            bindings=state.get("mrInputBindings", {}),
            python=sys.executable,
            runner=root / "evimed_runner.py",
            # The same wall clock as every other engine (it was a constant 10800
            # in the engine), so one lever bounds them all.
            timeout=int(job_slots.execution_timeout()),
        )
        environment = _child_environment()
        credentials = None
        try:
            store = _mr_store()
            with store.diagnostic_directory(state_path) as diagnostic_directory:
                with _heartbeat(state_path, state, read=store.read, write=store.write):
                    outcome = jobs.execute(helper, job, environment, analysis_credentials=credentials,
                                           failure_directory=diagnostic_directory)
        except helper.MRInputError:
            raise
        except (OSError, ValueError):
            raise helper.MRInputError(
                "mr_analysis_diagnostics_unavailable", "Protected MR diagnostics are unavailable."
            ) from None
        if outcome.get("cleanupError"):
            state["cleanupError"] = outcome["cleanupError"]
        # The engine finished: a source that changed under it is written in the
        # record (and in the receipt below), not turned into `mr_input_changed`,
        # which stays the code of a changed workspace, input or output.
        _note_evidence(state, root)
        result = outcome["result"]
        success = outcome["returnCode"] == 0 and result.get("status") == "succeeded"
        usage = usage_report.normalize(result.get("usage"))
        state.update(
            status="succeeded" if success else "failed",
            finishedAt=_now(),
            updatedAt=_now(),
            returnCode=outcome["returnCode"],
            artifacts=outcome["artifacts"] if success or outcome.get("partialScientificReceipt") else [],
            retryable=outcome["returnCode"] in {75, 137, 143},
            **({"usage": usage} if usage else {}),
            **({"sourcesNotUsed": _sources_not_used(result)} if success and _sources_not_used(result) else {}),
        )
        if success:
            receipt = audit_receipt.produce(state, outcome, data_root)
            if receipt is not None:
                candidate = {**state, "auditReceipt": receipt}
                if len(json.dumps(candidate, ensure_ascii=False, indent=2).encode("utf-8")) <= _STATE_LIMIT:
                    state["auditReceipt"] = receipt
        if not success:
            if outcome.get("partialScientificReceipt"):
                state["partialScientificReceipt"] = outcome["partialScientificReceipt"]
            code, message = _mr_runner_failure(result, jobs.sensitive_values(environment))
            if code:
                state["errorCode"] = code
            state["error"] = message
            if outcome.get("failureDiagnosticReceipt"):
                state["failureDiagnosticReceipt"] = outcome["failureDiagnosticReceipt"]
        _write_state(state_path, state)
        # The terminal state is written: nothing past this line may turn into
        # the job's failure. Without a log path the report still goes, unlogged.
        try:
            _, log_path = _mr_store().paths(Path(state["workspace"]), str(state["jobId"]))
        except Exception:  # noqa: BLE001
            log_path = None
        _report_usage(state, log_path)
        return 0 if success else outcome["returnCode"] or 1
    except helper.MRInputError as error:
        if getattr(error, "cleanup_error", None):
            state["cleanupError"] = error.cleanup_error
        state.update(
            status="failed",
            finishedAt=_now(),
            updatedAt=_now(),
            returnCode=1,
            errorCode=error.code,
            error=str(error),
            retryable=False,
            artifacts=[],
        )
        _write_state(state_path, state)
        return 1
    except MRInputSupportUnavailable as error:
        state.update(
            status="failed",
            finishedAt=_now(),
            updatedAt=_now(),
            returnCode=1,
            errorCode=error.code,
            error=str(error),
            retryable=True,
            artifacts=[],
        )
        _write_state(state_path, state)
        return 1


class _NoSlot(Exception):
    """The job is not going to run in this worker; its state already says why, or is someone else's."""


def _job_log_path(state: dict[str, Any]) -> Path | None:
    """The job's log, or None: a log is for the operator and never stops a job."""
    try:
        return _job_paths(Path(state["workspace"]).absolute(), str(state["jobId"]))[1]
    except Exception:  # noqa: BLE001
        return None


def _liveness_endpoint_ended(state: dict[str, Any]) -> bool:
    """Ask the optional control-plane liveness endpoint whether this queued job's conversation has ended.

    Fail-open on missing configuration or transient network/HTTP errors so a blip never kills a valid queued job.
    """
    endpoint = os.getenv("EVIMED_ENGINE_LIVENESS_URL", "").strip()
    if not endpoint:
        return False
    owner = state.get("owner") if isinstance(state.get("owner"), dict) else {}
    run_id = state.get("runId") or (state.get("executionContext") or {}).get("runId")
    if not (owner.get("userId") and owner.get("projectId") and run_id):
        return False
    token = os.getenv(engine_model.TOKEN_ENV, "").strip()
    payload = json.dumps({
        "userId": owner["userId"],
        "projectId": owner["projectId"],
        "runId": run_id,
    }).encode("utf-8")
    headers = {"content-type": "application/json"}
    if token:
        headers["authorization"] = f"Bearer {token}"
    request = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=2.0) as response:
            body = json.loads(response.read(8192).decode("utf-8"))
            return isinstance(body, dict) and body.get("live") is False
    except urllib.error.HTTPError as error:
        return error.code in (403, 410)
    except Exception:  # noqa: BLE001 — fail open on transient network/parse errors
        return False


def _wait_for_slot(state_path: Path) -> job_slots.Slot:
    """Hold one of the deployment's specialist slots before the job starts, or end the job by name.

    The cap (`job_slots`) is one deployment-wide limit on jobs that run at once,
    across all six engine containers: the host is shared and an engine may use
    2 GB while it works. Without one this returns at once and touches nothing.

    A job over the cap stays `queued`, not `running`: its worker waits here,
    before MR's `claim()` or any other transition, so MR's queue authority is
    untouched and a poller reads the truth. While it waits the worker checks for
    explicit cancellation every second (releasing `waiting-*.lock` promptly),
    keeps the state's `updatedAt` moving every 30 s with `slotWait`, and checks
    optional control-plane liveness so orphaned queued jobs self-cancel before
    ever acquiring a slot. The wait is bounded (`EVIMED_SPECIALIST_SLOT_WAIT_SECONDS`);
    past it, or if the slot directory cannot be used, the job ends retryable with
    `specialist_worker_unavailable` and nothing has run.
    """
    if job_slots.limit() == 0:
        return job_slots.Slot()
    try:
        state = _read_state(state_path)
    except Exception:  # noqa: BLE001 — an unreadable or unsafe state is refused by name by the job itself
        return job_slots.Slot()
    if state.get("status") != "queued":
        return job_slots.Slot()  # not this worker's to run; the job body decides what that means
    log_path = _job_log_path(state)
    since = _now()
    announced: list[bool] = []
    last_heartbeat = [0.0]

    def waiting(info: dict[str, Any]) -> None:
        with _state_lock(state_path):
            current = _read_state(state_path)
            if current.get("status") != "queued":
                raise job_slots.StopWaiting  # someone else canceled, ended or claimed this job
            now_mono = time.monotonic()
            if not announced:
                announced.append(True)
                _log_line(log_path, f"slot: {job_slots.describe(info)}")
            elif now_mono - last_heartbeat[0] < job_slots.REPORT_SECONDS:
                return
            if _liveness_endpoint_ended(current):
                _log_line(log_path, "slot: parent conversation ended while queued; self-canceling")
                now_iso = _now()
                current.pop("slotWait", None)
                current.update(
                    status="canceled",
                    updatedAt=now_iso,
                    finishedAt=now_iso,
                    canceledAt=now_iso,
                    errorCode="specialist_job_canceled",
                    error="The conversation for this queued specialist job ended before a slot became free.",
                )
                _write_state(state_path, current)
                raise job_slots.StopWaiting
            last_heartbeat[0] = now_mono
            current.update(
                workerPid=os.getpid(),
                updatedAt=_now(),
                slotWait={"since": since, **{key: info[key] for key in ("limit", "running", "waiting", "ahead")}},
            )
            _write_state(state_path, current)

    try:
        slot = job_slots.acquire(
            str(state.get("jobId") or ""),
            _kind(),
            on_wait=waiting,
            report_every=min(job_slots.POLL_SECONDS, job_slots.REPORT_SECONDS),
        )
    except job_slots.StopWaiting:
        raise _NoSlot from None
    except job_slots.SlotsUnavailable as error:
        _fail_unslotted(state_path, error, log_path)
        raise _NoSlot from None
    # Close the TOCTOU window where an explicit cancel landed between the last `on_wait`
    # tick and slot acquisition: release the slot immediately before any engine work starts.
    try:
        post_state = _read_state(state_path)
        if post_state.get("status") != "queued":
            slot.release()
            raise _NoSlot from None
    except _NoSlot:
        raise
    except Exception:  # noqa: BLE001 — unreadable state handled by job body
        pass
    if announced:
        _log_line(log_path, f"slot: acquired after {int(slot.waited)} seconds")
        try:
            current = _read_state(state_path)
            if current.get("status") == "queued":
                current.pop("slotWait", None)
                current.update(updatedAt=_now(), slotWaitedSeconds=int(slot.waited))
                _write_state(state_path, current)
        except Exception:  # noqa: BLE001 — the slot is held; the record of the wait is not worth the job
            pass
    return slot


def _fail_unslotted(state_path: Path, error: job_slots.SlotsUnavailable, log_path: Path | None) -> None:
    """End a job the cap kept from starting: retryable, nothing ran, and the log says which limit."""
    _log_line(log_path, f"slot: {error.code}: {error}")
    try:
        state = _read_state(state_path)
        if state.get("status") != "queued":
            return
        state.pop("slotWait", None)
        state.update(
            status="failed", updatedAt=_now(), finishedAt=_now(), returnCode=1, retryable=True,
            errorCode=_SLOT_FAILURE_CODE, slotError=error.code, error=str(error), artifacts=[],
        )
        _write_state(state_path, state)
    except Exception:  # noqa: BLE001 — the log has it; a queued job whose worker is gone is ended by the next poll
        pass


def _sources_not_used(result: Any) -> list[dict[str, str]]:
    """The engine's own list of optional sources it did not use, checked before it is shown.

    A source nobody configured is the researcher's to configure where they use it
    (owner ruling 2026-10-04), and an engine that goes on without one used to say
    so in its log alone. The engine states it in its result; this keeps the
    closed, bounded shape of what it said and drops anything else, because the
    list is read back from disk and reaches the run as text.
    """
    rows = result.get("sourcesNotUsed") if isinstance(result, dict) else None
    if not isinstance(rows, list):
        return []
    kept: list[dict[str, str]] = []
    for row in rows[:8]:
        if not isinstance(row, dict) or row.get("status") not in _SOURCE_STATUSES:
            continue
        source, label = row.get("source"), row.get("label")
        if not all(isinstance(value, str) and 0 < len(value) <= 80 and value.isprintable() for value in (source, label)):
            continue
        entry = {"source": source, "label": label, "status": row["status"]}
        fallback = row.get("fallback")
        if isinstance(fallback, str) and 0 < len(fallback) <= 40 and fallback.isprintable():
            entry["fallback"] = fallback
        kept.append(entry)
    return kept


def _sources_not_used_warning(rows: Any) -> str | None:
    """The one sentence a poller reads for `sourcesNotUsed`; None when there is none."""
    kept = _sources_not_used({"sourcesNotUsed": rows})
    if not kept:
        return None
    named = ", ".join(f"{row['label']} ({row['status'].replace('_', ' ')})" for row in kept)
    return (f"Optional data sources this job did not use: {named}. The analysis went on without them; "
            "say so when reporting the result, and tell the researcher they can add the source under 设置 → 数据源.")


def _scope_audit(value: Any) -> dict[str, Any] | None:
    """Validated requested/applied/unsupported scope record from an engine result."""
    if not isinstance(value, dict):
        return None
    requested = value.get("requested")
    applied = value.get("applied")
    unsupported = value.get("unsupported")
    if not (isinstance(requested, dict) and isinstance(applied, dict) and isinstance(unsupported, list)):
        return None
    clean_unsupported = [
        item for item in unsupported[:16]
        if isinstance(item, dict) and isinstance(item.get("code"), str) and isinstance(item.get("reason"), str)
    ]
    record: dict[str, Any] = {
        "requested": requested,
        "applied": applied,
        "unsupported": clean_unsupported,
        "exact": bool(value.get("exact")) if isinstance(value.get("exact"), bool) else len(clean_unsupported) == 0,
    }
    if isinstance(value.get("sources"), dict):
        record["sources"] = value["sources"]
    return record


def _scope_unsupported_warning(scope: dict[str, Any] | None) -> str | None:
    if not scope or not scope.get("unsupported"):
        return None
    codes = ", ".join(str(item["code"]) for item in scope["unsupported"])
    return (
        f"Requested scope filters could not be fully enforced by the active data source ({codes}). "
        "Report the exact requested vs applied scope and do not claim unsupported filters were enforced."
    )


def _timeout_message() -> str:
    """What a job the wall clock stopped says, for a reader: the limit, what is kept, what to do."""
    return (
        f"{_spec()['label']} was stopped after {int(job_slots.execution_timeout())} seconds without finishing "
        "(the deployment's execution limit for one job). Files it had already written are kept; "
        "starting it again, with a narrower request if it is a large one, may finish."
    )


def run_job(state_file: str) -> int:
    state_path = Path(state_file).absolute()
    data_root = Path(os.getenv("EVIMED_DATA_ROOT", "/data")).resolve()
    if data_root != state_path and data_root not in state_path.parents:
        raise RuntimeError("specialist state escaped the data root")
    try:
        slot = _wait_for_slot(state_path)
    except _NoSlot:
        return 1
    # Held until the worker is done with the engine and its record, however it ends.
    with slot:
        return _run_job(state_path, data_root)


def _run_job(state_path: Path, data_root: Path) -> int:
    if _kind() == "mendelian-randomization":
        with _mr_store().claim(state_path) as state:
            if state is None:
                return 1
    else:
        with _state_lock(state_path):
            state = _read_state(state_path)
            if state.get("status") != "queued":
                return 1
    if state.get("kind") != _kind():
        raise RuntimeError("specialist state kind is invalid")
    workspace = Path(state["workspace"]).absolute()
    output_root = Path(state["outputRoot"]).absolute()
    if _kind() == "mendelian-randomization" and (
        output_root != workspace / _spec()["directory"] / state["jobId"] / "output"
    ):
        raise RuntimeError("Managed MR job scope does not match its location.")
    # The engine source is not compared here. It is compared once the engine has
    # finished and written into the record (`_note_evidence`): a source that
    # changed between admission and now is a label, and the job runs. What this
    # worker does still check is where its state and output live.
    root = _agent_root()
    if _kind() == "mendelian-randomization":
        return _run_isolated_mr(state_path, state, root, data_root)
    expected_state, log_path = _job_paths(workspace, state["jobId"])
    if expected_state.resolve() != state_path or workspace not in output_root.parents:
        raise RuntimeError("specialist state no longer matches its managed source")
    # Use a private staging directory for stable input/output observations.
    # No signing key or privileged UID transition is needed for an ordinary job.
    isolation = {}
    state.update(
        {
            "status": "running",
            "workerPid": os.getpid(),
            "startedAt": _now(),
            "updatedAt": _now(),
        }
    )
    _write_state(state_path, state)
    request_path = output_root / "request.json"
    request = state["request"]
    _atomic_json(request_path, request)
    timed_out = False
    log_descriptor = os.open(
        log_path,
        os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0),
        0o600,
    )
    command = [
        sys.executable,
        str(root / "evimed_runner.py"),
        "--request",
        str(request_path),
        "--output-dir",
        str(output_root),
    ]
    # Beside the state, not in the output: it is the engine's word on where it
    # is, not a deliverable, and it is gone once the job has ended.
    progress_path = state_path.with_name(f"{state['jobId']}.progress.json")
    receipt_rows: dict[str, list[dict[str, Any]]] | None = None
    try:
        with os.fdopen(log_descriptor, "ab", buffering=0) as log:
            if isolation is None:
                with _heartbeat(state_path, state, read=_read_json, write=_atomic_json, progress_path=progress_path):
                    return_code = subprocess.run(
                        command,
                        cwd=str(root),
                        env={**_child_environment(), _PROGRESS_ENV: str(progress_path)},
                        stdin=subprocess.DEVNULL,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        check=False,
                    ).returncode
            else:
                try:
                    return_code, receipt_rows, timed_out = _run_isolated(
                        state, state_path, root, workspace, output_root, request_path, log, isolation
                    )
                except (OSError, ValueError, isolated_job.IsolatedJobError) as error:
                    _log_line(log_path, f"isolated run failed: {type(error).__name__}: {error}")
                    return_code, receipt_rows = 1, None
    finally:
        try:
            progress_path.unlink()
        except OSError:
            pass
    result_path = output_root / "result.json"
    try:
        result = _read_json(result_path)
    except (OSError, ValueError, RuntimeError):
        # A final serialization failure must not hide the files already
        # published through the worker's verified directory descriptors.
        result = {"status": "failed", "error": "The engine's final result metadata is missing or invalid."}
    # What the engine spent at the provider, success or not: a failed job's
    # tokens were paid for as well.
    usage = usage_report.normalize(result.get("usage"))
    # The engine has ended, either way: what its source evidence did since
    # admission goes in the record, and decides nothing about the outcome.
    _note_evidence(state, root)
    if timed_out or return_code != 0 or result.get("status") != "succeeded" or (isolation is not None and receipt_rows is None):
        state.update(
            {
                "status": "failed",
                "updatedAt": _now(),
                "finishedAt": _now(),
                "returnCode": return_code,
                "artifacts": [
                    {"kind": Path(row["path"]).suffix.lstrip(".") or "file", "path": row["path"]}
                    for row in (receipt_rows or {}).get("artifacts", [])
                    if Path(row["path"]).name not in {"request.json", "job-request.json", "result.json"}
                ][:100],
                "retryable": return_code in {75, 137, 143},
                "error": str(
                    result.get("error")
                    or f"{_spec()['label']} exited with code {return_code}."
                ),
                **({"usage": usage} if usage else {}),
            }
        )
        if not timed_out and result.get("status") == "no_input":
            # The engine ended because there was nothing to work on - a request with no manuscript, no research direction, a file with no
            # readable text. Its own state, not an engine fault: the run reads `specialist_no_input` with what is missing and how to supply
            # it (D4-5), and nothing about it is retryable until the caller supplies it.
            state.update(errorCode=_NO_INPUT_CODE, retryable=False, noInput={
                "missing": str(result.get("missing") or "")[:200],
                "howToSupply": str(result.get("howToSupply") or "")[:600],
            })
        if timed_out:
            # Whatever the engine had written was published above and is named in
            # `artifacts` (principle 19); the engine's own last word, if it left
            # one, says nothing about why it was stopped.
            state.update(errorCode=_TIMEOUT_CODE, retryable=True, error=_timeout_message())
        _write_state(state_path, state)
        _report_usage(state, log_path)
        return return_code or 1
    # Which of the engine's own steps did not do what they were meant to.
    #
    # The status is still `succeeded`: the engine finished and produced its
    # artifacts, and a job that renames that outcome breaks every consumer that
    # switches on it. What was missing is a channel at all. On 2026-09-09 a
    # bibliometric run lost query generation, translation and MeSH mapping to a
    # missing dependency, degraded its search to a bare `GLP-1`, and finished
    # `succeeded` with nothing anywhere saying which steps had not run -- the
    # report said so, and only because the model chose to.
    #
    # Passed through verbatim rather than derived. An engine that does not
    # populate `modules` yet leaves both fields absent, which is honestly
    # "not reported" and not "nothing was degraded".
    degradation = {}
    unused = _sources_not_used(result)
    if unused:
        degradation["sourcesNotUsed"] = unused
    scope = _scope_audit(result.get("scope"))
    if scope is not None:
        degradation["scope"] = scope
    modules = result.get("modules")
    if isinstance(modules, dict):
        degradation["modules"] = modules
    if isinstance(result.get("degraded"), bool):
        degradation["degraded"] = result["degraded"]
    elif isinstance(modules, dict):
        degradation["degraded"] = any(
            isinstance(entry, dict) and entry.get("status") in {"degraded", "failed"}
            for entry in modules.values()
        )
    state.update(
        {
            "status": "succeeded",
            "updatedAt": _now(),
            "finishedAt": _now(),
            "returnCode": 0,
            "artifacts": _collect_artifacts(workspace, output_root),
            **degradation,
            **({"usage": usage} if usage else {}),
            **({"analysisStaged": True} if receipt_rows is not None else {}),
        }
    )
    if receipt_rows is not None:
        receipt = audit_receipt.produce_job_receipt(
            state,
            tool=_kind().replace("-", "_"),
            output_prefix=f"{_spec()['directory']}/{state['jobId']}/output/",
            inputs=receipt_rows["inputs"],
            artifacts=receipt_rows["artifacts"],
            data_root=data_root,
        )
        if receipt is None:
            _log_line(log_path, "job evidence: observation unavailable; completed artifacts remain available")
        elif len(json.dumps({**state, "auditReceipt": receipt}, ensure_ascii=False, indent=2).encode("utf-8")) <= _STATE_LIMIT:
            state["auditReceipt"] = receipt
    _write_state(state_path, state)
    _report_usage(state, log_path)
    return 0


#: Credentials an engine reads from a mounted file, which the analysis UID
#: cannot open; under isolation the owner reads them and hands over the value
#: under the name the engine also accepts.
_ISOLATED_FILE_CREDENTIALS = {
    "drug-safety-analysis": {"EVIMED_EVIDENCE_SEARCH_KEY_FILE": "EVIMED_EVIDENCE_SEARCH_KEY"},
}


def _run_isolated(
    state: dict[str, Any],
    state_path: Path,
    root: Path,
    workspace: Path,
    output_root: Path,
    request_path: Path,
    log: Any,
    credentials: dict[str, Any],
) -> tuple[int, dict[str, list[dict[str, Any]]], bool]:
    """Run the engine in a private stage and publish its regular output files.

    Returns its exit code, the owner's receipt rows (the inputs it was handed
    and every file published into the job's output, the request the owner wrote
    there included) and whether the wall clock stopped it. A stopped engine's
    files are published all the same: what it had written before is the partial
    result.
    """
    request = dict(state["request"])
    inputs, handed = [], {}
    if _kind() == "peer-review":
        manuscript = Path(request["manuscript"]).relative_to(workspace).as_posix()
        blob, row = isolated_job.read_input(workspace, manuscript)
        handed["manuscript"] = (blob, manuscript)
        inputs.append(row)
    with isolated_job.stage(credentials) as stage:
        for field, (blob, name) in handed.items():
            request[field] = str(isolated_job.hand_over(blob, name, stage / "input"))
        staged_request = stage / "request.json"
        descriptor = os.open(staged_request, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640)
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(json.dumps(request, ensure_ascii=False).encode("utf-8"))
        os.chmod(staged_request, 0o640)
        progress = stage / "progress.json"
        environment = {
            **_child_environment(),
            _PROGRESS_ENV: str(progress),
            "HOME": str(stage / "home"),
            "TMPDIR": str(stage / "tmp"),
            "MPLCONFIGDIR": str(stage / "home" / "matplotlib"),
        }
        for file_name, value_name in _ISOLATED_FILE_CREDENTIALS.get(_kind(), {}).items():
            location = environment.pop(file_name, "")
            if location:
                try:
                    environment[value_name] = _read_secret(location)
                except (OSError, RuntimeError, UnicodeDecodeError):
                    pass
        command = [
            sys.executable,
            str(root / "evimed_runner.py"),
            "--request",
            str(staged_request),
            "--output-dir",
            str(stage / "output"),
        ]
        timed_out = False
        with _heartbeat(state_path, state, read=_read_json, write=_atomic_json, progress_path=progress):
            try:
                return_code = isolated_job.run(
                    command, credentials=credentials, cwd=str(root), env=environment, log=log,
                    timeout=job_slots.execution_timeout(),
                )
            except isolated_job.ExecutionTimeout:
                return_code, timed_out = _TIMEOUT_RETURN_CODE, True
        artifacts = isolated_job.publish(stage / "output", output_root, workspace)
    artifacts.append(isolated_job.file_row(workspace, request_path))
    return return_code, {"inputs": inputs, "artifacts": sorted(artifacts, key=lambda row: row["path"])}, timed_out


def _create_app() -> FastAPI:
    spec = _spec()
    instance = FastAPI(title=f"EviMed {spec['label']} Adapter", docs_url=None, redoc_url=None)

    @instance.get("/health")
    def health() -> dict[str, Any]:
        # `serving`: the process, its model and its credential boundary are up
        # — what the container healthcheck reads, so a missing third-party
        # token never stops the web service that depends on this container.
        # `ready`: it can run the analysis it advertises. The MR engine reported
        # ready for weeks with no OpenGWAS JWT at all, while every remote
        # request it accepted could only fail.
        serving = _model_ready()
        opengwas = None
        if _kind() == "mendelian-randomization" and serving:
            try:
                state = _opengwas_state()
            except MRInputSupportUnavailable:
                # The reviewed helper is part of the engine: unloadable, it is
                # not serving, and /health says so instead of answering 500.
                serving, state = False, None
            if state is not None:
                opengwas = {
                    **state,
                    # A researcher's own token (设置 → 数据源) still unlocks their jobs.
                    "perAccountCredentials": bool(
                        os.getenv("EVIMED_CONNECTOR_CREDENTIAL_URL", "").strip()
                    ),
                }
        # `ready` means the engine can run an analysis with what this
        # deployment holds. Open GWAS Catalog studies need no credential, so an
        # engine that reads them is ready without OpenGWAS; the `opengwas`
        # block still says, separately, that OpenGWAS sources are blocked.
        open_sources = _open_data_sources() if _kind() == "mendelian-randomization" and serving else []
        ready = serving and (opengwas is None or opengwas["ready"] or bool(open_sources))
        return {
            "status": "ok" if ready else "degraded",
            "ready": ready,
            "serving": serving,
            "specialist": _kind(),
            "modelRoute": "gateway" if engine_model.enabled() else "direct",
            **({"opengwas": opengwas} if opengwas is not None else {}),
            **({"openDataSources": open_sources} if _kind() == "mendelian-randomization" else {}),
            **({"evidenceSource": _evidence_source_state()} if _kind() == "drug-safety-analysis" else {}),
            "auditReceiptsReady": audit_receipt.ready(fixture=_kind() == "mendelian-randomization"),
            **_evidence_health(),
            # Deployment-wide, from the one directory every engine container
            # shares: the cap, the jobs holding a slot, the jobs waiting for one.
            "specialistSlots": job_slots.snapshot(),
            **(
                {"acceptedStartInputs": _accepted_start_inputs()}
                if _kind() in {"research-topic-selection", "mendelian-randomization"}
                else {}
            ),
        }

    def specialist_call(
        arguments: dict[str, Any] = Body(...),
        claims: dict[str, Any] = Security(_authorized_claims),
        bearer: HTTPAuthorizationCredentials | None = Security(HTTPBearer(auto_error=False)),
        execution_header: str | None = Header(default=None, alias="X-EviMed-Execution-Context"),
    ) -> dict[str, Any]:
        try:
            execution_context = engine_model.context_header(execution_header)
            validated = _validated_arguments(arguments)
        except engine_model.EngineModelUnavailable as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except MRInputSupportUnavailable as exc:
            return _error(exc.code, str(exc), True)
        except ValueError as exc:
            if _kind() == "mendelian-randomization" and str(
                getattr(exc, "code", "")
            ).startswith("mr_input_"):
                return _error(exc.code, str(exc))
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        # `capabilities` resolves them too, so it answers for this researcher:
        # their own OpenGWAS token, not only the deployment's, decides it.
        job_credentials = (
            _job_credentials(
                bearer.credentials if bearer is not None else None,
                # A readiness probe is only about OpenGWAS; the engine keys are
                # asked for when a job starts.
                only=("opengwas",) if validated.get("action") == "capabilities" else None,
            )
            if validated.get("action") in {"start", "capabilities"}
            else None
        )
        return call(
            validated,
            workspace_for_claims(claims),
            job_credentials,
            {"userId": claims["userId"], "projectId": claims["projectId"]},
            bearer.credentials if bearer is not None and validated.get("action") == "start" else None,
            execution_context,
        )

    instance.add_api_route(spec["endpoint"], specialist_call, methods=["POST"])
    from .replay_service import install_replay_routes
    install_replay_routes(instance, workspace_for_claims)
    return instance


if len(sys.argv) == 3 and sys.argv[1] == "--run-job":
    try:
        raise SystemExit(run_job(sys.argv[2]))
    except Exception as exc:
        # MR failures are published only while the original scope remains owned.
        # Reopening this path after a scope failure could adopt a replacement job.
        if _kind() == "mendelian-randomization":
            raise SystemExit(1)
        try:
            target = Path(sys.argv[2]).absolute()
            failed = _read_state(target)
            failed.update({"status": "failed", "updatedAt": _now(), "finishedAt": _now(), "error": str(exc)})
            _write_state(target, failed)
        except Exception:
            pass
        raise SystemExit(1)


app = _create_app()
