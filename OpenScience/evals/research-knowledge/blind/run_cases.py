"""Dispatch frozen blind cases through the acceptance driver."""

import argparse
from datetime import datetime, timezone
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

from prepare import HERE, MANUSCRIPTS, prepare_case, read_json, select_cases, terminal_result

OPEN_SCIENCE = HERE.parents[2]
DRIVER = OPEN_SCIENCE / "scripts/ops/capability-acceptance.mjs"
ARM_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]*")


def _load_rsi_budget_guard():
    module = sys.modules.get("_evimed_rsi_budget_guard")
    if module is not None:
        return module
    guard_path = OPEN_SCIENCE / "evals/paper-gold/rsi_budget_guard.py"
    spec = importlib.util.spec_from_file_location("_evimed_rsi_budget_guard", guard_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load rsi_budget_guard from {guard_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["_evimed_rsi_budget_guard"] = module
    spec.loader.exec_module(module)
    return module


def dispatch_allowed(now):
    # The owner can lift the weekday spending windows for one run (2026-12-14: "不要都等着了，赶紧都全部执行完");
    # the override is an explicit environment value, logged by run.sh, never a default.
    guard = _load_rsi_budget_guard()
    return guard.dispatch_allowed(now, override=os.environ.get("BLIND_OWNER_LIFTED_WINDOWS") == "1")


def now_utc():
    return datetime.now(timezone.utc)


def run(arm, base, out, cases, workers, cleared):
    arm_dir = out / "runs" / arm
    arm_dir.mkdir(parents=True, exist_ok=True)
    with (arm_dir / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        base_file = arm_dir / "base.txt"
        if not base_file.exists():
            base_file.write_text(base + "\n", encoding="utf-8")
        elif base_file.read_text(encoding="utf-8") != base + "\n":
            raise ValueError("Arm base URL changed. Choose a new arm name.")
        with (out / f"{arm}.log").open("a", encoding="utf-8", buffering=1) as log:
            return dispatch(base, out, arm_dir, cases, workers, cleared, log)


def dispatch(base, out, arm_dir, cases, workers, cleared, log):
    active = {}
    exit_code = 0
    stop = None

    def request_stop(signum, _frame):
        nonlocal stop
        stop = signum

    def record(case_id, status, detail):
        print(now_utc().isoformat(), case_id, status, detail, file=log)

    def reap():
        nonlocal exit_code
        for child, (case_dir, attempt) in list(active.items()):
            code = child.poll()
            if code is None:
                continue
            del active[child]
            result = attempt / "results/run.json"
            status = read_json(result)["outcome"]["status"] if result.exists() else "no_result"
            record(case_dir.name, status, f"exit={code} attempt={attempt.name}")
            if code:
                exit_code = 1

    previous = {sig: signal.signal(sig, request_stop) for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)}
    try:
        for case in cases:
            if stop:
                break
            case_id = case["id"]
            case_dir = arm_dir / case_id
            if terminal_result(case_dir):
                continue
            prepared = out / "prepared" / case_id
            try:
                prepare_case(case, prepared.parent, MANUSCRIPTS)
            except (OSError, ValueError) as error:
                record(case_id, "input_error", str(error))
                exit_code = 1
                continue
            input_args = []
            if "manuscript" in case["inputs"]:
                if cleared.get(case_id) != case["sha256"]:
                    record(case_id, "privacy_review_required", "no clearance for the frozen SHA-256")
                    exit_code = 1
                    continue
                input_args = ["--inputs", str(prepared / "inputs")]

            while len(active) >= workers and not stop:
                reap()
                if len(active) >= workers:
                    time.sleep(0.2)
            if stop:
                break

            if not dispatch_allowed(now_utc()):
                record(case_id, "dispatch_refused", "restricted UTC hours; remaining cases left queued")
                exit_code = 1
                break
            case_dir.mkdir(exist_ok=True)
            attempt = Path(tempfile.mkdtemp(prefix="attempt-", dir=case_dir))
            command = ["node", str(DRIVER), "--capability", case["capability"], "--brief-id", case_id,
                       "--prompt-file", str(prepared / "prompt.txt"), *input_args, "--base", base,
                       "--timeout-ms", "5400000", "--results-dir", str(attempt / "results")]
            try:
                with (attempt / "driver.log").open("xb") as output:
                    child = subprocess.Popen(command, cwd=OPEN_SCIENCE, stdout=output, stderr=subprocess.STDOUT,
                                             start_new_session=True)
            except OSError as error:
                record(case_id, "driver_error", str(error))
                exit_code = 1
                continue
            active[child] = (case_dir, attempt)

        while active and not stop:
            reap()
            if active:
                time.sleep(0.2)
    finally:
        for child in active:
            child.terminate()
        # Give the acceptance driver's signal handler time to cancel and delete its account.
        deadline = time.monotonic() + 270
        while active and time.monotonic() < deadline:
            reap()
            if active:
                time.sleep(0.2)
        for child in active:
            child.kill()
            child.wait()
        reap()
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    return 128 + stop if stop else exit_code


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("arm")
    parser.add_argument("base")
    parser.add_argument("out", type=Path)
    parser.add_argument("ids", nargs="*")
    args = parser.parse_args()
    try:
        workers = int(os.environ.get("BLIND_CONCURRENCY", "3"))
        if not ARM_NAME.fullmatch(args.arm) or workers < 1:
            raise ValueError("Use a simple arm name and a positive BLIND_CONCURRENCY")
        base = urlsplit(args.base)
        if base.scheme not in {"http", "https"} or not base.hostname or base.username is not None or base.query or base.fragment:
            raise ValueError("Use an HTTP(S) base URL without credentials, query or fragment")
        cases = select_cases(args.ids)
        clearance = os.environ.get("BLIND_MANUSCRIPT_CLEARANCE")
        cleared = read_json(Path(clearance)) if clearance else {}
        if not isinstance(cleared, dict):
            raise ValueError("Manuscript clearance must map case IDs to SHA-256 digests")
        return run(args.arm, args.base.rstrip("/"), args.out.resolve(), cases, workers, cleared)
    except (OSError, ValueError) as error:
        parser.exit(2, f"blind run: {error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
