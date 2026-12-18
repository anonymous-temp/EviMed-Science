"""Progress file and bounded retry shared by the engines' job runners."""

from __future__ import annotations

import ast
import json
import os
import stat
import sys
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from evimed_service_kit import job_runtime
from evimed_service_kit.job_runtime import (
    PROGRESS_ENV,
    PROGRESS_LIMIT_BYTES,
    Deadline,
    DeadlineExceeded,
    retry_until_deadline,
    write_job_progress,
)

ROOT = Path(__file__).resolve().parents[2]
SOURCE = Path(job_runtime.__file__)
#: Engines whose runner cannot import the kit (the image holds only the engine directory).
ENGINE_COPIES = (
    "文献剂量分析/src/bibliometric/job_runtime.py",
    "药物安全分析agent/safety_agent/job_runtime.py",
    "论文审稿/src/utils/job_runtime.py",
)


def _read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


# ---- the progress file -------------------------------------------------------------------


def test_progress_file_follows_the_adapter_contract(tmp_path, monkeypatch):
    target = tmp_path / "progress.json"
    monkeypatch.setenv(PROGRESS_ENV, str(target))
    assert write_job_progress("检索 PubMed", {"records": 120, "failedBatches": 0}, "第 2 批", "data/first.csv", percent=15)
    value = _read(target)
    assert value["stage"] == "检索 PubMed"
    assert value["percent"] == 15 and type(value["percent"]) is int
    assert value["counts"] == {"records": 120, "failedBatches": 0}
    assert value["message"] == "第 2 批"
    assert value["firstLook"] == "data/first.csv"
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    assert [p.name for p in tmp_path.iterdir()] == ["progress.json"], "no temporary file is left behind"


def test_unset_env_or_empty_phase_writes_nothing_and_never_raises(tmp_path, monkeypatch):
    monkeypatch.delenv(PROGRESS_ENV, raising=False)
    assert write_job_progress("phase") is False
    monkeypatch.setenv(PROGRESS_ENV, str(tmp_path / "p.json"))
    assert write_job_progress("   \n ") is False
    assert not (tmp_path / "p.json").exists()
    # An unwritable directory is a False, not an exception that fails the job.
    monkeypatch.setenv(PROGRESS_ENV, str(tmp_path / "missing" / "p.json"))
    assert write_job_progress("phase") is False


def test_a_symlink_at_the_target_is_replaced_not_followed(tmp_path, monkeypatch):
    victim = tmp_path / "victim.txt"
    victim.write_text("keep", encoding="utf-8")
    target = tmp_path / "progress.json"
    target.symlink_to(victim)
    monkeypatch.setenv(PROGRESS_ENV, str(target))
    assert write_job_progress("phase")
    assert victim.read_text(encoding="utf-8") == "keep"
    assert not target.is_symlink() and _read(target)["stage"] == "phase"


def test_first_look_cannot_point_outside_the_output_folder(tmp_path):
    target = tmp_path / "p.json"
    for bad in ("/etc/passwd", "../secret.csv", "a/../../b", "\\windows\\x"):
        assert write_job_progress("phase", first_look=bad, path=target)
        assert "firstLook" not in _read(target), bad


def test_flags_and_non_numbers_are_not_counts(tmp_path):
    target = tmp_path / "p.json"
    write_job_progress("phase", {"ok": True, "n": 3, "nan": float("nan"), "text": "5", "x": 2.9}, path=target)
    assert _read(target)["counts"] == {"n": 3, "x": 2}


def test_percent_never_goes_backwards_for_one_file(tmp_path):
    target = tmp_path / "p.json"
    seen = []
    for value in (10, 40, 25, 100, 90):
        write_job_progress("phase", percent=value, path=target)
        seen.append(_read(target)["percent"])
    assert seen == sorted(seen) == [10, 40, 40, 100, 100]


@settings(max_examples=150, deadline=None)
@given(
    phase=st.text(max_size=600),
    message=st.text(max_size=600),
    counts=st.dictionaries(st.text(max_size=80), st.integers(-(10**9), 10**9), max_size=60),
    percent=st.one_of(st.none(), st.integers(-500, 500)),
)
def test_property_whatever_the_input_the_file_the_adapter_reads_is_valid(tmp_path_factory, phase, message, counts, percent):
    target = tmp_path_factory.mktemp("p") / "progress.json"
    wrote = write_job_progress(phase, counts, message, percent=percent, path=target)
    if not " ".join("".join(c if c.isprintable() else " " for c in phase).split()):
        assert wrote is False and not target.exists()
        return
    assert wrote
    raw = target.read_bytes()
    assert 0 < len(raw) <= PROGRESS_LIMIT_BYTES
    value = json.loads(raw)
    assert isinstance(value["stage"], str) and value["stage"].strip() and len(value["stage"]) <= 200
    assert value["stage"].isprintable()
    if "percent" in value:
        assert type(value["percent"]) is int and 0 <= value["percent"] <= 100


# ---- the bounded retry ---------------------------------------------------------------------


class _Clock:
    """A fake clock whose sleep advances it, so a test measures waits instead of enduring them."""

    def __init__(self):
        self.now = 0.0
        self.slept = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.slept.append(seconds)
        self.now += seconds


def test_positive_control_a_transient_failure_is_retried_and_succeeds():
    clock = _Clock()
    calls = []

    def flaky(remaining):
        calls.append(remaining)
        if len(calls) < 3:
            raise ConnectionError("reset")
        return "done"

    assert retry_until_deadline(flaky, deadline_seconds=60, base_delay=1, sleep=clock.sleep, clock=clock) == "done"
    assert clock.slept == [1, 2]
    assert calls[0] > calls[1] > calls[2], "the operation is told how much time is left"


def test_counterexample_the_retry_never_sleeps_past_the_deadline():
    """A fixed 3 x 30 s retry stack would wait 90 s; a 5 s budget must end at once with the real error."""
    clock = _Clock()

    def always(_remaining):
        raise TimeoutError("provider hung")

    with pytest.raises(TimeoutError, match="provider hung"):
        retry_until_deadline(always, deadline_seconds=5, max_attempts=5, base_delay=30, sleep=clock.sleep, clock=clock)
    assert clock.now <= 5 and clock.slept == []


def test_an_exhausted_budget_before_the_first_attempt_is_a_named_error():
    clock = _Clock()
    called = []
    with pytest.raises(DeadlineExceeded):
        retry_until_deadline(lambda r: called.append(r), deadline_seconds=0, sleep=clock.sleep, clock=clock)
    assert called == []


def test_a_non_retryable_error_is_raised_at_once():
    clock = _Clock()
    calls = []

    def refuse(_remaining):
        calls.append(1)
        raise ValueError("HTTP 413")

    with pytest.raises(ValueError):
        retry_until_deadline(refuse, deadline_seconds=60, is_retryable=lambda e: "413" not in str(e), sleep=clock.sleep, clock=clock)
    assert len(calls) == 1


def test_errors_outside_retry_on_are_not_swallowed():
    clock = _Clock()
    with pytest.raises(KeyError):
        retry_until_deadline(lambda r: {}["x"], deadline_seconds=60, retry_on=(ConnectionError,), sleep=clock.sleep, clock=clock)


@settings(max_examples=200, deadline=None)
@given(
    deadline=st.floats(0.5, 120),
    attempts=st.integers(1, 8),
    base=st.floats(0.1, 40),
    cap=st.floats(0.1, 60),
)
def test_property_total_sleep_and_attempts_stay_inside_the_budget(deadline, attempts, base, cap):
    clock = _Clock()
    calls = []

    def always(_remaining):
        calls.append(1)
        raise OSError("down")

    with pytest.raises(OSError):
        retry_until_deadline(always, deadline_seconds=deadline, max_attempts=attempts, base_delay=base, max_delay=cap, sleep=clock.sleep, clock=clock)
    assert 1 <= len(calls) <= attempts
    assert sum(clock.slept) < deadline, "never sleeps up to or past the deadline"
    assert all(delay <= cap for delay in clock.slept)


def test_deadline_remaining_counts_down_and_expires():
    clock = _Clock()
    deadline = Deadline(10, clock=clock)
    assert deadline.remaining() == 10 and not deadline.expired
    clock.now = 10
    assert deadline.expired and deadline.remaining() == 0


# ---- one implementation ----------------------------------------------------------------------


def test_the_module_imports_only_the_standard_library():
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, "no relative import: the file is copied into engines"
            imported.add((node.module or "").split(".")[0])
    assert imported <= set(sys.stdlib_module_names), imported - set(sys.stdlib_module_names)


@pytest.mark.parametrize("relative", ENGINE_COPIES)
def test_each_engine_copy_is_byte_identical_to_the_kit_module(relative):
    copy = ROOT / relative
    assert copy.is_file(), f"{relative} must exist (cp service-kit/evimed_service_kit/job_runtime.py)"
    assert copy.read_bytes() == SOURCE.read_bytes()


def test_python_files_do_not_leave_stray_temporaries(tmp_path, monkeypatch):
    target = tmp_path / "p.json"
    monkeypatch.setenv(PROGRESS_ENV, str(target))
    for index in range(20):
        write_job_progress(f"phase {index}", {"n": index})
    assert sorted(os.listdir(tmp_path)) == ["p.json"]
