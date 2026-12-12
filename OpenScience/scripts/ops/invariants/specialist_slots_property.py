"""INV-18 / INV-19 / INV-20: the specialist slots never exceed their cap, every exit path releases them, every wait is bounded.

Runs the real `deploy/specialist-adapter/evimed_specialist_adapter/job_slots.py` against a temporary data root.
Threads stand in for engine workers: `flock` locks belong to an open file description, so two descriptors in one
process conflict exactly as two processes do, which is the property `job_slots` relies on (its docstring).

Seeded generator: N rounds, each with a random cap (1-3), 4-8 jobs, random hold times, and random exits (normal,
exception inside `with slot`, `release()` called twice, a wait bound that runs out). After each round no lock file
is left behind. Exit status 0 when every round holds, 1 otherwise. `HOLDS (property, N cases)`.
"""
from __future__ import annotations

import os
import random
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "deploy" / "specialist-adapter"))

ROUNDS = int(os.getenv("INV_SLOT_ROUNDS", "25"))


def one_round(seed: int, base: Path) -> str | None:
    from evimed_specialist_adapter import job_slots

    rng = random.Random(seed)
    cap = rng.randint(1, 3)
    jobs = rng.randint(4, 8)
    data = Path(tempfile.mkdtemp(prefix=f"slots-{seed}-", dir=base))
    os.environ["EVIMED_DATA_ROOT"] = str(data)
    os.environ[job_slots.LIMIT_ENV] = str(cap)
    holding = 0
    peak = 0
    guard = threading.Lock()
    errors: list[str] = []

    def work(index: int) -> None:
        nonlocal holding, peak
        exit_kind = rng.choice(["normal", "raise", "double-release", "short-wait"])
        wait = 0.05 if exit_kind == "short-wait" else 30.0
        try:
            slot = job_slots.acquire(f"job-{seed}-{index}", "inv", wait_seconds=wait, poll=0.005, report_every=60)
        except job_slots.SlotsUnavailable as error:
            if error.code != "slot_wait_expired":
                errors.append(f"job {index}: {error.code}")
            return
        try:
            with slot:
                with guard:
                    holding += 1
                    peak = max(peak, holding)
                time.sleep(rng.uniform(0.0, 0.03))
                with guard:
                    holding -= 1
                if exit_kind == "raise":
                    raise RuntimeError("engine failed")
            if exit_kind == "double-release":
                slot.release()
        except RuntimeError:
            pass

    threads = [threading.Thread(target=work, args=(index,)) for index in range(jobs)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
    if any(thread.is_alive() for thread in threads):
        return f"seed {seed}: a job never finished waiting (liveness)"
    if errors:
        return f"seed {seed}: {errors}"
    if peak > cap:
        return f"seed {seed}: {peak} jobs held a slot at once under a cap of {cap}"
    directory = job_slots.directory()
    left = sorted(name for name in os.listdir(directory) if name.endswith(".lock") and name != "admission.lock") if directory.exists() else []
    if left:
        return f"seed {seed}: lock files left after every job ended: {left}"
    return None


def bounds() -> list[str]:
    """INV-20: whatever the deployment writes in the two settings, a job waits at most a day and runs 1 min to 4 h."""
    from evimed_specialist_adapter import job_slots

    failures = []
    rng = random.Random(7)
    texts = ["", " ", "0", "-1", "1", "0.5", "nan", "NaN", "inf", "-inf", "1e309", "86400", "86401", "14400", "14401", "59", "abc", "１２"]
    texts += [str(rng.uniform(-1e6, 1e6)) for _ in range(200)]
    for text in texts:
        os.environ[job_slots.WAIT_ENV] = text
        os.environ[job_slots.TIMEOUT_ENV] = text
        wait, run = job_slots.wait_bound(), job_slots.execution_timeout()
        if not (1 <= wait <= job_slots.MAX_WAIT_SECONDS):
            failures.append(f"wait bound {wait!r} for {text!r}")
        if not (job_slots.MIN_TIMEOUT_SECONDS <= run <= job_slots.MAX_TIMEOUT_SECONDS):
            failures.append(f"execution timeout {run!r} for {text!r}")
    os.environ.pop(job_slots.WAIT_ENV, None)
    os.environ.pop(job_slots.TIMEOUT_ENV, None)
    return failures


def main() -> int:
    base = Path(os.getenv("TMPDIR") or tempfile.gettempdir())
    failures = bounds()
    if not failures:
        print(f"HOLDS   specialist wait and run bounds stay inside [1 s, 1 day] and [1 min, 4 h] for every setting tried")
    failures += [message for seed in range(1, ROUNDS + 1) if (message := one_round(seed, base))]
    for message in failures:
        print("REFUTED", message)
    if failures:
        return 1
    print(f"HOLDS   specialist slots: cap never exceeded and every exit releases its slot ({ROUNDS} seeded rounds)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
