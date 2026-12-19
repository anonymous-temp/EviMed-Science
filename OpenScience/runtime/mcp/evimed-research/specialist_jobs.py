"""Managed execution for EviMed specialist research agents.

The model can select a specialist and provide typed research inputs, but it
cannot provide a command, executable, environment variable, or output path.
Every job runs a fixed operator-installed adapter and writes only below the
current EviMed workspace.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import signal
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from execution_evidence import evidence_note, execution_evidence, observe_execution_evidence
import job_heartbeat


#: The engine's own `status: no_input`: the request had nothing to work on (the adapter reports the same code).
NO_INPUT_CODE = "specialist_no_input"
MAX_STATE_BYTES = 256 * 1024
MAX_LOG_TAIL_BYTES = 16 * 1024
_BACKGROUND_WORKERS = {}
PROJECT_ENV_ALLOWLIST = {
    "EVIMED_EVIDENCE_SEARCH_KEY_FILE",
    "EVIMED_EVIDENCE_SEARCH_URL",
    "NCBI_API_KEY",
    "NCBI_EMAIL",
    "OPENFDA_API_KEY",
    "OPENFDA_BASE_URL",
    "OPENGWAS_JWT",
    "PUBMED_EMAIL",
    "UMLS_API_KEY",
}


SPECS = {
    "mendelian_randomization": {
        "id": "mendelian-randomization",
        "label": "Mendelian randomization",
        "prefix": "mr-",
        "rootEnv": "EVIMED_MR_AGENT_ROOT",
        "pythonEnv": "EVIMED_MR_AGENT_PYTHON",
        "marker": "mr_agent/core/engine.py",
        "directory": "mendelian-randomization-runs",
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
    "bibliometric_analysis": {
        "id": "bibliometric-analysis",
        "label": "Bibliometric analysis",
        "prefix": "bibliometric-",
        "rootEnv": "EVIMED_BIBLIOMETRIC_AGENT_ROOT",
        "pythonEnv": "EVIMED_BIBLIOMETRIC_AGENT_PYTHON",
        "marker": "src/bibliometric/pipeline.py",
        "directory": "bibliometric-analysis-runs",
        "required": ("topic",),
        "inputs": ("topic", "dateFrom", "dateTo", "maxRecords", "outputLanguage"),
    },
    "research_topic_selection": {
        "id": "research-topic-selection",
        "label": "Research topic selection",
        "prefix": "topic-",
        "rootEnv": "EVIMED_RESEARCH_TOPIC_AGENT_ROOT",
        "pythonEnv": "EVIMED_RESEARCH_TOPIC_AGENT_PYTHON",
        "marker": "services/task_service.py",
        "directory": "research-topic-runs",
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
    "peer_review": {
        "id": "peer-review",
        "label": "Peer review",
        "prefix": "review-",
        "rootEnv": "EVIMED_PEER_REVIEW_AGENT_ROOT",
        "pythonEnv": "EVIMED_PEER_REVIEW_AGENT_PYTHON",
        "marker": "src/main_v2.py",
        "directory": "peer-review-runs",
        "required": ("manuscript",),
        "inputs": ("manuscript", "rubrics", "articleType", "outputLanguage"),
    },
    "drug_safety_analysis": {
        "id": "drug-safety-analysis",
        "label": "Drug safety analysis",
        "prefix": "safety-",
        "rootEnv": "EVIMED_DRUG_SAFETY_AGENT_ROOT",
        "pythonEnv": "EVIMED_DRUG_SAFETY_AGENT_PYTHON",
        "marker": "safety_agent/analysis/pipeline.py",
        "directory": "drug-safety-runs",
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


class SpecialistJobError(Exception):
    def __init__(self, code, message, retryable=False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


def _now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _job_id(arguments, spec):
    requested = arguments.get("jobId")
    if requested is None:
        return "%s%s-%s" % (spec["prefix"], time.strftime("%Y%m%d%H%M%S"), secrets.token_hex(6))
    if (
        not isinstance(requested, str)
        or not re.fullmatch(re.escape(spec["prefix"]) + r"[a-z0-9-]{8,80}", requested)
    ):
        raise SpecialistJobError(
            "specialist_job_id_invalid",
            "jobId must use the specialist prefix and contain only lowercase letters, numbers, and hyphens.",
        )
    return requested


def _atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.exists() and path.is_symlink():
        raise SpecialistJobError("specialist_job_state_invalid", "Specialist job state must not be a symbolic link.")
    temporary = path.with_name(".%s.%s.tmp" % (path.name, secrets.token_hex(8)))
    payload = json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8")
    if len(payload) > MAX_STATE_BYTES:
        raise SpecialistJobError("specialist_job_state_too_large", "Specialist job state exceeded its size limit.")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(descriptor, payload)
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    os.replace(temporary, path)


def _read_json(path):
    descriptor = None
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_size <= 0 or before.st_size > MAX_STATE_BYTES:
            raise SpecialistJobError("specialist_job_state_invalid", "Specialist job state is invalid.")
        raw = os.read(descriptor, MAX_STATE_BYTES + 1)
        after = os.fstat(descriptor)
        if (
            len(raw) > MAX_STATE_BYTES
            or before.st_dev != after.st_dev
            or before.st_ino != after.st_ino
            or before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
        ):
            raise SpecialistJobError("specialist_job_state_invalid", "Specialist job state changed while it was read.")
        value = json.loads(raw.decode("utf-8"))
        if not isinstance(value, dict):
            raise ValueError("state must be an object")
        return value
    except SpecialistJobError:
        raise
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
        raise SpecialistJobError("specialist_job_state_invalid", "Specialist job state could not be read.") from error
    finally:
        if descriptor is not None:
            os.close(descriptor)


def _workspace():
    raw = os.environ.get("OPEN_SCIENCE_WORKSPACE_DIR", "").strip()
    if not raw or not os.path.isabs(raw) or "\0" in raw:
        raise SpecialistJobError("specialist_workspace_invalid", "The managed project workspace is unavailable.")
    candidate = Path(raw)
    if candidate.is_symlink():
        raise SpecialistJobError("specialist_workspace_invalid", "The managed project workspace is unavailable.")
    workspace = candidate.resolve()
    if not workspace.is_dir():
        raise SpecialistJobError("specialist_workspace_invalid", "The managed project workspace is unavailable.")
    return workspace


def _execution_timeout_seconds():
    """Wall clock for one specialist process, bounded well inside the server's run monitor."""
    return job_heartbeat.execution_timeout_seconds()


def _root(spec):
    raw = os.environ.get(spec["rootEnv"], "").strip()
    if not raw:
        raise SpecialistJobError("specialist_agent_unconfigured", "%s is not installed in this runtime." % spec["label"])
    if not os.path.isabs(raw) or "\0" in raw:
        raise SpecialistJobError("specialist_agent_root_invalid", "%s must be an absolute path." % spec["rootEnv"])
    root = Path(raw).resolve()
    if not root.is_dir() or not (root / spec["marker"]).is_file() or not (root / "evimed_runner.py").is_file():
        raise SpecialistJobError("specialist_agent_unavailable", "The configured %s package is unavailable." % spec["label"], True)
    return root


def _python(spec, root):
    configured = os.environ.get(spec["pythonEnv"], "").strip()
    candidate = Path(configured) if configured else root / ".venv" / "bin" / "python"
    if not candidate.is_absolute() or "\0" in str(candidate):
        raise SpecialistJobError("specialist_python_unavailable", "%s Python runtime must be an absolute path." % spec["label"])
    executable = Path(os.path.abspath(candidate))
    try:
        resolved = executable.resolve(strict=True)
    except OSError as error:
        raise SpecialistJobError("specialist_python_unavailable", "%s Python runtime is unavailable." % spec["label"], True) from error
    if not resolved.is_file() or not os.access(resolved, os.X_OK):
        raise SpecialistJobError("specialist_python_unavailable", "%s Python runtime is not executable." % spec["label"])
    # Execute the lexical venv entry point. Resolving this symlink would launch
    # the base interpreter and silently discard the virtual environment.
    return executable


def _model_environment(execution_context=None):
    from execution_context import model_environment
    policy = model_environment(execution_context)
    # The three facts a specialist run needs — gateway URL, model, token —
    # arrive as two environment variables plus a bare token file.
    #
    # The retired kernel wrote one `opencode.json` carrying all three, and this
    # function fell back to parsing it whenever no token file was named. That
    # kernel writes nothing now, so the fallback was a fallback to nothing: an
    # unconfigured runtime took it, found no file, and reported "the managed
    # model configuration is unavailable" — true, and silent about the fact
    # that no such configuration was ever going to appear. An absent token file
    # now says so by name.
    from public_sources import (  # noqa: PLC0415 — one reader, one implementation
        GATEWAY_TOKEN_FILE_ENV_NAMES,
        _gateway_token_file,
        _read_bare_token,
    )

    token_file = _gateway_token_file()
    if not token_file:
        raise SpecialistJobError(
            "specialist_model_config_unavailable",
            "The managed model gateway token file is not configured (%s)." % " or ".join(GATEWAY_TOKEN_FILE_ENV_NAMES),
            True,
        )
    base_url = os.environ.get("EVIMED_MODEL_GATEWAY_URL", "").strip()
    model = os.environ.get("EVIMED_MODEL_GATEWAY_MODEL", "").strip()
    if model != "deepseek-flash":
        raise SpecialistJobError("specialist_model_config_unavailable", "DeepSeek V4.1 Flash is not configured for this runtime.", True)
    try:
        api_key = _read_bare_token(token_file)
    except Exception as error:  # noqa: BLE001 — the reader's own error type is not this module's vocabulary
        raise SpecialistJobError("specialist_model_config_unavailable", "The managed model gateway token is unavailable.", True) from error
    # The refusals stay where they were: a token that reads cleanly still has to
    # arrive with a usable gateway URL before any specialist is launched.
    if (
        not isinstance(base_url, str)
        or not base_url.startswith(("http://", "https://"))
        or not isinstance(api_key, str)
        or not api_key
    ):
        raise SpecialistJobError(
            "specialist_model_config_unavailable",
            "The managed model gateway URL or token is unusable for this runtime.",
            True,
        )
    return {
        "DEEPSEEK_API_KEY": api_key,
        "DEEPSEEK_BASE_URL": base_url.rstrip("/"),
        "DEEPSEEK_PRO_MODEL": "deepseek-flash",
        "DEEPSEEK_FLASH_MODEL": "deepseek-flash",
        "LLM_API_KEY": api_key,
        "LLM_BASE_URL": base_url.rstrip("/"),
        "LLM_MODEL": "deepseek-flash",
        **policy,
        "LLM_MAX_CONCURRENT": "2",
        "MAX_CONCURRENT_REVIEWS": "1",
        "MAX_CONCURRENT_REVIEWS_V2": "1",
    }


def _project_environment(root):
    """Read non-model research credentials from an operator-owned project file."""
    path = Path(root) / ".env"
    if not path.is_file() or path.is_symlink():
        return {}
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        if os.fstat(descriptor).st_size > MAX_STATE_BYTES:
            raise SpecialistJobError("specialist_project_env_invalid", "Specialist project environment is too large.")
        payload = os.read(descriptor, MAX_STATE_BYTES + 1).decode("utf-8")
    finally:
        os.close(descriptor)
    environment = {}
    for raw_line in payload.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].lstrip()
        key, separator, value = line.partition("=")
        key = key.strip()
        if not separator or key not in PROJECT_ENV_ALLOWLIST:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
            value = value[1:-1]
        if value:
            environment[key] = value
    return environment


def _workspace_file(workspace, value, allowed_suffixes):
    raw = str(value or "").strip()
    if not raw or os.path.isabs(raw) or "\0" in raw:
        raise SpecialistJobError("specialist_input_path_invalid", "Specialist input paths must be workspace-relative.")
    lexical = workspace / raw
    current = workspace
    try:
        for part in lexical.relative_to(workspace).parts:
            current = current / part
            if current.is_symlink():
                raise SpecialistJobError("specialist_input_path_invalid", "Specialist input paths must not contain symbolic links.")
    except ValueError as error:
        raise SpecialistJobError("specialist_input_path_invalid", "Specialist input paths must stay inside the workspace.") from error
    candidate = lexical.resolve()
    if os.path.commonpath([str(workspace), str(candidate)]) != str(workspace) or not candidate.is_file():
        raise SpecialistJobError("specialist_input_path_invalid", "The supplied specialist input file does not exist.")
    if candidate.suffix.casefold() not in allowed_suffixes:
        raise SpecialistJobError("specialist_input_path_invalid", "The supplied specialist input file type is unsupported.")
    return candidate


def _paths(spec, job_id):
    if not isinstance(job_id, str) or not job_id.startswith(spec["prefix"]):
        raise SpecialistJobError("specialist_job_id_invalid", "The specialist job id is invalid.")
    suffix = job_id[len(spec["prefix"]):]
    if not suffix or any(character not in "abcdefghijklmnopqrstuvwxyz0123456789-" for character in suffix):
        raise SpecialistJobError("specialist_job_id_invalid", "The specialist job id is invalid.")
    workspace = _workspace()
    jobs = workspace / spec["directory"] / ".jobs"
    for managed in (jobs.parent, jobs):
        if managed.exists() and managed.is_symlink():
            raise SpecialistJobError("specialist_job_state_invalid", "Specialist job directories must not be symbolic links.")
    return workspace, jobs / (job_id + ".json"), jobs / (job_id + ".log")


def _ensure_directory(workspace, target):
    target = Path(target)
    target.mkdir(parents=False, exist_ok=True, mode=0o700)
    if target.is_symlink() or os.path.commonpath([str(workspace), str(target.resolve())]) != str(workspace):
        raise SpecialistJobError("specialist_output_scope_invalid", "Specialist output must stay inside the workspace.")


def _source(spec, job_id):
    return {"id": "%s:%s" % (spec["id"], job_id), "source": spec["label"], "retrievedAt": _now()}


def _execution_evidence(root):
    return execution_evidence(root, Path(__file__))


def _note_evidence(state, root):
    """Record in the job's state what its source evidence did since it was queued: its record, never its status.

    The engine has ended, either way, and the record says whether its source is
    the one the job was queued with. A change is a label, not a failure (owner
    ruling 2026-10-04): a finished job used to end here as
    `specialist_source_evidence_mismatch`, and one that could not be hashed could
    not even start. It cannot raise: it runs where an exception would leave a
    finished job unrecorded.
    """
    try:
        note = evidence_note(state.get("executionEvidence"), state.get("evidenceNote"), observe_execution_evidence(root, Path(__file__)))
    except Exception:  # noqa: BLE001
        return
    if note is None:
        state.pop("evidenceNote", None)
    else:
        state["evidenceNote"] = note


def capabilities(tool_name):
    spec = SPECS[tool_name]
    root = _root(spec)
    python = _python(spec, root)
    _model_environment()
    return {
        "status": "success",
        "summary": "%s is configured for managed EviMed execution." % spec["label"],
        "data": {
            "available": True,
            "model": "deepseek-flash",
            "thinking": True,
            "execution": "managed-background-job",
            "supportedActions": ["capabilities", "start", "status"],
            **(
                {"acceptedStartInputs": [*spec["inputs"], "jobId"]}
                if tool_name == "research_topic_selection"
                else {}
            ),
            **(
                {
                    "localSourceExecution": "requires-isolated-adapter",
                    "acceptedStartInputs": [
                        key
                        for key in spec["inputs"]
                        if key not in {"exposureSource", "outcomeSource"}
                    ],
                }
                if tool_name == "mendelian_randomization"
                else {}
            ),
            "python": python.name,
        },
        "sources": [
            {
                "id": "%s:local" % spec["id"],
                "source": spec["label"],
                "retrievedAt": _now(),
            }
        ],
    }


def start_job(tool_name, arguments, execution_context=None):
    spec = SPECS[tool_name]
    allowed = {"action", *spec["inputs"]}
    if tool_name == "research_topic_selection":
        allowed.add("jobId")
    if set(arguments) - allowed:
        raise SpecialistJobError("specialist_input_invalid", "request contains unsupported fields")
    if tool_name == "research_topic_selection":
        for key, limit in (("researchDirection", 4000), ("availableData", 4000), ("population", 1000), ("studySetting", 1000)):
            if key in arguments and (not isinstance(arguments[key], str) or not arguments[key].strip() or len(arguments[key]) > limit):
                raise SpecialistJobError("specialist_input_invalid", f"{key} must be a nonempty string of at most {limit} characters")
        if "resourceConstraints" in arguments:
            value = arguments["resourceConstraints"]
            if not isinstance(value, list) or len(value) > 20 or any(
                not isinstance(item, str) or not item.strip() or len(item) > 200 for item in value
            ):
                raise SpecialistJobError("specialist_input_invalid", "resourceConstraints must be at most 20 nonempty strings of at most 200 characters")
    if tool_name == "drug_safety_analysis":
        if "indication" in arguments and (
            not isinstance(arguments["indication"], str)
            or not arguments["indication"].strip()
            or len(arguments["indication"]) > 200
        ):
            raise SpecialistJobError("specialist_input_invalid", "indication must be a nonempty string of at most 200 characters")
        if "suspectRoles" in arguments:
            roles = arguments["suspectRoles"]
            if (
                not isinstance(roles, list)
                or not 1 <= len(roles) <= 4
                or any(not isinstance(item, str) or item not in {"PS", "SS", "C", "I"} for item in roles)
            ):
                raise SpecialistJobError("specialist_input_invalid", "suspectRoles must be 1 to 4 FAERS role codes (PS, SS, C, I)")
        if "administrationRoutes" in arguments:
            routes = arguments["administrationRoutes"]
            if (
                not isinstance(routes, list)
                or len(routes) > 20
                or any(not isinstance(item, str) or not item.strip() or len(item) > 200 for item in routes)
            ):
                raise SpecialistJobError("specialist_input_invalid", "administrationRoutes must be at most 20 nonempty strings")
    for required in spec["required"]:
        if not str(arguments.get(required) or "").strip():
            raise SpecialistJobError("specialist_input_required", "%s requires %s." % (spec["label"], required))
    if tool_name == "mendelian_randomization" and any(
        key in arguments for key in ("exposureSource", "outcomeSource")
    ):
        raise SpecialistJobError(
            "specialist_agent_unconfigured",
            "Uploaded GWAS inputs require the configured isolated MR adapter.",
            True,
        )
    root = _root(spec)
    python = _python(spec, root)
    model_environment = _model_environment(execution_context)
    workspace = _workspace()
    request = {key: arguments.get(key) for key in spec["inputs"] if arguments.get(key) is not None}
    if tool_name == "peer_review":
        request["manuscript"] = str(_workspace_file(workspace, request["manuscript"], {".pdf", ".docx", ".txt", ".md"}))
    job_id = _job_id(arguments, spec)
    run_root = workspace / spec["directory"]
    _ensure_directory(workspace, run_root)
    _ensure_directory(workspace, run_root / ".jobs")
    job_root = run_root / job_id
    _, state_path, _ = _paths(spec, job_id)
    # The job id is claimed by one exclusive create before anything else is written (INV-21): a check followed by a create lets two
    # calls with one id both pass and start two workers in one output directory.
    try:
        job_root.mkdir(parents=False, exist_ok=False, mode=0o700)
    except FileExistsError:
        raise SpecialistJobError("specialist_job_id_conflict", "jobId already exists in this project workspace.") from None
    _ensure_directory(workspace, job_root)
    if state_path.exists():
        raise SpecialistJobError("specialist_job_id_conflict", "jobId already exists in this project workspace.")
    output_root = job_root / "output"
    _ensure_directory(workspace, output_root)
    observed = observe_execution_evidence(root, Path(__file__))
    state = {
        "schemaVersion": 1,
        "tool": tool_name,
        "jobId": job_id,
        "status": "queued",
        "request": request,
        "createdAt": _now(),
        "updatedAt": _now(),
        "root": str(root),
        "python": str(python),
        # Absent when the evidence could not be taken (`evidenceNote` says why):
        # the job is queued either way.
        **({"executionEvidence": observed["evidence"]} if observed["evidence"] is not None
           else {"evidenceNote": {"unavailable": observed["unavailable"]}}),
        "workspace": str(workspace),
        "outputRoot": str(output_root),
        "artifacts": [],
    }
    _atomic_json(state_path, state)
    environment = {key: value for key, value in os.environ.items() if key in {
        "PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE",
        "NCBI_API_KEY", "OPENGWAS_JWT", "OPEN_SCIENCE_WORKSPACE_DIR",
    }}
    environment.update(_project_environment(root))
    environment.update(model_environment)
    environment[spec["rootEnv"]] = str(root)
    environment[spec["pythonEnv"]] = str(python)
    if tool_name == "mendelian_randomization" and (root / ".r-lib").is_dir():
        environment["R_LIBS_USER"] = str(root / ".r-lib")
    try:
        worker = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "--run-job", str(state_path)],
            cwd=str(workspace),
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        _BACKGROUND_WORKERS[job_id] = worker
    except OSError as error:
        state.update({"status": "failed", "updatedAt": _now(), "finishedAt": _now(), "retryable": True, "error": "The managed specialist worker could not be started."})
        _atomic_json(state_path, state)
        raise SpecialistJobError("specialist_worker_unavailable", "The managed specialist worker could not be started.", True) from error
    return {
        "status": "warning",
        "summary": "%s job %s has started in the background." % (spec["label"], job_id),
        "data": {"jobId": job_id, "jobStatus": "queued"},
        "sources": [_source(spec, job_id)],
        "warnings": ["The specialist analysis is still running; do not present interim files as final results."],
        "next_actions": ["Call %s with action=status and this jobId until it finishes." % tool_name],
    }


def _log_tail(path):
    descriptor = None
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        size = os.fstat(descriptor).st_size
        os.lseek(descriptor, max(0, size - MAX_LOG_TAIL_BYTES), os.SEEK_SET)
        return os.read(descriptor, MAX_LOG_TAIL_BYTES).decode("utf-8", errors="replace")
    except OSError:
        return ""
    finally:
        if descriptor is not None:
            os.close(descriptor)


def _worker_is_alive(job_id, state):
    """True, False, or None when liveness cannot be established."""
    worker = _BACKGROUND_WORKERS.get(job_id)
    if worker is not None:
        return worker.poll() is None
    try:
        worker_pid = int(state.get("workerPid"))
    except (TypeError, ValueError):
        return None
    if worker_pid <= 0:
        return None
    try:
        os.kill(worker_pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # The pid exists and belongs to someone else. Reading that as "gone"
        # would fail a job that is still running.
        return True
    return True


def _abandon_lost_job(spec, state_path, state):
    """Mark a job whose worker died without writing a terminal state."""
    state.update({
        "status": "failed",
        "updatedAt": _now(),
        "finishedAt": _now(),
        "retryable": True,
        "error": "%s worker exited without writing a result." % spec["label"],
    })
    try:
        _atomic_json(state_path, state)
    except OSError:
        # Best effort. The liveness check below reaches the same conclusion on
        # every later poll, so an unwritable state file no longer strands the
        # job in "running" the way it used to.
        pass
    return state


def _scope_audit(value):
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
    record = {
        "requested": requested,
        "applied": applied,
        "unsupported": clean_unsupported,
        "exact": bool(value.get("exact")) if isinstance(value.get("exact"), bool) else len(clean_unsupported) == 0,
    }
    if isinstance(value.get("sources"), dict):
        record["sources"] = value["sources"]
    return record


def status_job(tool_name, arguments):
    spec = SPECS[tool_name]
    job_id = str(arguments.get("jobId") or "").strip()
    _, state_path, log_path = _paths(spec, job_id)
    state = _read_json(state_path)
    if state.get("jobId") != job_id or state.get("tool") != tool_name:
        raise SpecialistJobError("specialist_job_state_invalid", "Specialist job state does not match the request.")
    job_status = state.get("status")
    if job_status in {"queued", "running"} and _worker_is_alive(job_id, state) is False:
        # A SIGKILL, an OOM kill, or a failure while writing the failed state
        # left the job saying "running" forever, and this tool answered "still
        # working, poll again" forever with it. Re-read once first: the worker
        # may have written its terminal state between the two reads.
        reread = _read_json(state_path)
        if reread.get("jobId") == job_id and reread.get("status") not in {"queued", "running"}:
            state = reread
        else:
            state = _abandon_lost_job(spec, state_path, state)
        job_status = state.get("status")
    if job_status in {"queued", "running"}:
        return {
            "status": "warning",
            "summary": "%s job %s is %s." % (spec["label"], job_id, job_status),
            "data": {"jobId": job_id, "jobStatus": job_status, **job_heartbeat.liveness(state)},
            "sources": [_source(spec, job_id)],
            "warnings": ["The specialist analysis is not complete; do not draw final conclusions yet."],
            "next_actions": ["Poll this job again after additional processing time."],
        }
    if job_status == "failed":
        input_error = (
            state.get("errorCode", "") if tool_name == "mendelian_randomization" else ""
        )
        input_error = input_error if input_error.startswith("mr_input_") else ""
        no_input = state.get("errorCode") == NO_INPUT_CODE
        if no_input:
            input_error = NO_INPUT_CODE
        tail = "" if input_error else _log_tail(log_path)
        message = str(state.get("error") or "%s execution failed." % spec["label"])
        if no_input:
            message += "".join(
                " %s: %s." % (label, state[key] if isinstance(state[key], str) else json.dumps(state[key], ensure_ascii=False))
                for key, label in (("missing", "Missing"), ("howToSupply", "How to supply it"))
                if state.get(key)
            )
        return {
            "status": "error",
            "summary": message,
            "next_actions": [
                "Supply the missing input named above, then start a new job." if no_input else
                'Review the bounded job log, correct the reported input or '
                'service issue, and start a new job.'
            ],
            "error": {
                "code": input_error or "specialist_execution_failed",
                "message": message + ((" Log tail: " + tail[-2000:]) if tail else ""),
                "retryable": bool(state.get("retryable", False)),
                "stopReason": "Stop until the failed specialist job is reviewed.",
            },
        }
    if job_status == "canceled":
        return {
            "status": "warning",
            "summary": "%s job %s was canceled." % (spec["label"], job_id),
            "data": {"jobId": job_id, "jobStatus": "canceled", **job_heartbeat.liveness(state)},
            "sources": [_source(spec, job_id)],
            "warnings": ["The specialist job was canceled before completion."],
            "next_actions": ["Start a new specialist job if this analysis is still needed."],
            **({"artifacts": state["artifacts"]} if state.get("artifacts") else {}),
        }
    if job_status != "succeeded":
        raise SpecialistJobError("specialist_job_state_invalid", "Specialist job state has an unsupported status.")
    scope = _scope_audit(state.get("scope"))
    warnings = []
    if scope and scope.get("unsupported"):
        codes = ", ".join(str(item["code"]) for item in scope["unsupported"])
        warnings.append(
            "Requested scope filters could not be fully enforced by the active data source (%s). "
            "Report the exact requested vs applied scope and do not claim unsupported filters were enforced."
            % codes
        )
    return {
        "status": "success",
        "summary": "%s job %s completed." % (spec["label"], job_id),
        "data": {
            "jobId": job_id,
            "jobStatus": job_status,
            **({"elapsedSeconds": job_heartbeat.duration(state)} if job_heartbeat.duration(state) is not None else {}),
            **({"scope": scope} if scope else {}),
        },
        "sources": [_source(spec, job_id)],
        "artifacts": state.get("artifacts") or [],
        **({"warnings": warnings} if warnings else {}),
    }


def cancel_job(tool_name, arguments):
    spec = SPECS[tool_name]
    job_id = str(arguments.get("jobId") or "").strip()
    if not job_id:
        raise SpecialistJobError("invalid_input", "action=cancel requires jobId.")
    _workspace_dir, state_path, _log_path = _paths(spec, job_id)
    if not state_path.exists():
        raise SpecialistJobError("specialist_job_not_found", "Specialist job %s was not found." % job_id)
    state = _read_json(state_path)
    if state.get("tool") != tool_name or state.get("jobId") != job_id:
        raise SpecialistJobError("specialist_job_state_invalid", "Specialist job state does not match jobId.")
    job_status = state.get("status")
    if job_status in {"succeeded", "failed", "canceled"}:
        return {
            "status": "success",
            "summary": "%s job %s is already %s." % (spec["label"], job_id, job_status),
            "data": {"jobId": job_id, "jobStatus": job_status, "alreadyTerminal": True},
            "sources": [_source(spec, job_id)],
        }
    previous_status = job_status
    now = _now()
    state.update({
        "status": "canceled",
        "updatedAt": now,
        "finishedAt": now,
        "canceledAt": now,
        "errorCode": "specialist_job_canceled",
        "error": "The specialist job was canceled.",
    })
    _atomic_json(state_path, state)
    worker = _BACKGROUND_WORKERS.pop(job_id, None)
    signaled = False
    if worker is not None and worker.poll() is None:
        try:
            os.killpg(worker.pid, signal.SIGTERM)
            signaled = True
        except OSError:
            try:
                worker.terminate()
                signaled = True
            except OSError:
                pass
    else:
        worker_pid = state.get("workerPid")
        if type(worker_pid) is int and worker_pid > 1 and _worker_is_alive(job_id, state):
            try:
                os.killpg(worker_pid, signal.SIGTERM)
                signaled = True
            except OSError:
                try:
                    os.kill(worker_pid, signal.SIGTERM)
                    signaled = True
                except OSError:
                    pass
    return {
        "status": "success",
        "summary": "%s job %s canceled (was %s)." % (spec["label"], job_id, previous_status),
        "data": {
            "jobId": job_id,
            "jobStatus": "canceled",
            "previousStatus": previous_status,
            "workerSignaled": signaled,
        },
        "sources": [_source(spec, job_id)],
    }


def call(tool_name, arguments, execution_context=None):
    try:
        action = arguments.get("action")
        if action == "capabilities":
            return capabilities(tool_name)
        if action == "start":
            return start_job(tool_name, arguments, execution_context)
        if action == "status":
            return status_job(tool_name, arguments)
        if action == "cancel":
            return cancel_job(tool_name, arguments)
        raise SpecialistJobError("specialist_action_invalid", "Unsupported specialist action.")
    except SpecialistJobError as error:
        return {
            "status": "error",
            "summary": str(error),
            "next_actions": ["Correct the specialist configuration or request before retrying."],
            "error": {
                "code": error.code,
                "message": str(error),
                "retryable": error.retryable,
                "stopReason": "Stop until the specialist precondition is satisfied.",
            },
        }


def _collect_artifacts(workspace, output_root):
    artifacts = []
    for path in sorted(output_root.rglob("*")):
        if path.is_file() and not path.is_symlink():
            artifacts.append({"kind": path.suffix.lstrip(".") or "file", "path": path.relative_to(workspace).as_posix()})
    return artifacts[:100]


def _run_job(state_path):
    state_path = Path(state_path).resolve()
    state = _read_json(state_path)
    spec = SPECS[state["tool"]]
    workspace = _workspace()
    root = _root(spec)
    python = _python(spec, root)
    # The engine's source is not compared here. It is compared once the engine has
    # ended and written into the record (`_note_evidence`): a source that changed
    # since the job was queued is a label, and the job runs. What this worker does
    # still refuse is a state that no longer matches where it lives.
    expected_workspace, expected_state_path, _ = _paths(spec, state.get("jobId"))
    output_root = workspace / spec["directory"] / state["jobId"] / "output"
    if (
        expected_workspace != workspace
        or expected_state_path.resolve() != state_path
        or Path(state.get("workspace", "")).resolve() != workspace
        or Path(state.get("root", "")).resolve() != root
        or os.path.abspath(state.get("python", "")) != str(python)
        or Path(state.get("outputRoot", "")).resolve() != output_root.resolve()
        or os.path.commonpath([str(workspace), str(output_root.resolve())]) != str(workspace)
    ):
        raise SpecialistJobError("specialist_job_state_invalid", "Specialist execution state does not match the operator configuration.")
    state.update({"status": "running", "workerPid": os.getpid(), "startedAt": _now(), "updatedAt": _now()})
    _atomic_json(state_path, state)
    request_path = output_root / "request.json"
    request = state["request"]
    if state["tool"] == "mendelian_randomization" and any(
        key in request for key in ("exposureSource", "outcomeSource")
    ):
        raise SpecialistJobError(
            "specialist_agent_unconfigured",
            "Uploaded GWAS inputs require the configured isolated MR adapter.",
            True,
        )
    _atomic_json(request_path, request)
    _, _, log_path = _paths(spec, state["jobId"])
    # Beside the state, not in the output: the engine's word on where it is,
    # not a deliverable, and gone once the job has ended.
    progress_path = state_path.with_name(state["jobId"] + ".progress.json")
    environment = dict(os.environ)
    environment["PYTHONPATH"] = str(root)
    environment[job_heartbeat.PROGRESS_ENV] = str(progress_path)
    command = [str(python), str(root / "evimed_runner.py"), "--request", str(request_path), "--output-dir", str(output_root)]
    log_descriptor = os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0), 0o600)
    # The heartbeat has stopped before any terminal state below is written.
    try:
        with os.fdopen(log_descriptor, "ab", buffering=0) as log, job_heartbeat.heartbeat(
            state_path, state, read=_read_json, write=_atomic_json, log_path=log_path,
            progress=lambda: job_heartbeat.engine_progress(progress_path),
        ):
            completed = subprocess.run(
                command,
                cwd=str(root),
                env=environment,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                check=False,
                # A specialist process that hangs had no wall clock of its own.
                # The only bound was the server's four-hour run monitor, and
                # that one counts polls rather than time, so a hung child could
                # outlive every limit the platform believed it had.
                timeout=_execution_timeout_seconds(),
            )
    except subprocess.TimeoutExpired:
        _note_evidence(state, root)
        state.update({
            "status": "failed",
            "updatedAt": _now(),
            "finishedAt": _now(),
            "returnCode": None,
            "retryable": True,
            "error": "%s exceeded the %d second execution limit." % (spec["label"], _execution_timeout_seconds()),
        })
        _atomic_json(state_path, state)
        return 1
    finally:
        try:
            progress_path.unlink()
        except OSError:
            pass
    # The engine has ended, either way: what its source evidence did since the job
    # was queued goes in the record, and decides nothing about the outcome.
    _note_evidence(state, root)
    result_path = output_root / "result.json"
    if state["tool"] == "mendelian_randomization" and result_path.is_file():
        result = _read_json(result_path)
        if result.get("status") != "succeeded" and str(
            result.get("errorCode", "")
        ).startswith("mr_input_"):
            state.update(
                status="failed",
                updatedAt=_now(),
                finishedAt=_now(),
                returnCode=completed.returncode,
                retryable=False,
                errorCode=result["errorCode"],
                error=str(result.get("error") or "MR input validation failed."),
            )
            _atomic_json(state_path, state)
            return completed.returncode or 1
    if result_path.is_file():
        result = _read_json(result_path)
        if result.get("status") == "no_input":
            # The engine ended because the request had nothing to work on: its own state, not an engine fault.
            # What is missing and how to supply it are the engine's words and reach the run as they are.
            state.update({
                "status": "failed",
                "updatedAt": _now(),
                "finishedAt": _now(),
                "returnCode": completed.returncode,
                "retryable": False,
                "errorCode": NO_INPUT_CODE,
                "error": str(result.get("error") or "%s had no input to work on." % spec["label"]),
                "missing": result.get("missing"),
                "howToSupply": result.get("howToSupply"),
            })
            _atomic_json(state_path, state)
            return completed.returncode or 1
    if completed.returncode != 0 or not result_path.is_file():
        state.update({
            "status": "failed",
            "updatedAt": _now(),
            "finishedAt": _now(),
            "returnCode": completed.returncode,
            "retryable": completed.returncode in {75, 137, 143},
            "error": "%s exited with code %d." % (spec["label"], completed.returncode),
        })
        _atomic_json(state_path, state)
        return completed.returncode or 1
    result = _read_json(result_path)
    if result.get("status") != "succeeded":
        state.update({"status": "failed", "updatedAt": _now(), "finishedAt": _now(), "returnCode": completed.returncode, "retryable": False, "error": str(result.get("error") or "%s did not produce a successful result." % spec["label"])})
        _atomic_json(state_path, state)
        return 1
    scope = _scope_audit(result.get("scope"))
    state.update({
        "status": "succeeded",
        "updatedAt": _now(),
        "finishedAt": _now(),
        "returnCode": completed.returncode,
        "artifacts": _collect_artifacts(workspace, output_root),
        **({"scope": scope} if scope is not None else {}),
    })
    _atomic_json(state_path, state)
    return 0


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--run-job":
        try:
            raise SystemExit(_run_job(sys.argv[2]))
        except Exception as error:
            try:
                state = _read_json(sys.argv[2])
                state.update({"status": "failed", "updatedAt": _now(), "finishedAt": _now(), "retryable": False, "error": str(error)})
                _atomic_json(sys.argv[2], state)
            except Exception as write_error:
                # The job stays non-terminal on disk. status_job's liveness
                # check is what stops that from reading as "still running"
                # forever, so say enough here to tell the two apart in the log.
                sys.stderr.write(
                    "specialist job failed and its failed state could not be written: %s / %s\n"
                    % (error, write_error)
                )
            raise SystemExit(1)
    raise SystemExit(2)
