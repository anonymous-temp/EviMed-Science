"""Property tests for verify_preserved.py's to-be-supplied marks (register W4-12).

Run: python -m pytest -q OpenScience/evals/manuscript-support/test_verify_preserved.py
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

from hypothesis import example, given, settings, strategies as st

SCRIPT = Path(__file__).resolve().parents[2] / "runtime" / "skills" / "core" / "manuscript-humanize" / "scripts" / "verify_preserved.py"

what = st.text(alphabet="abcdefghijklmnopqrstuvwxyz 样本量效应值日期剂量", min_size=1, max_size=10).filter(lambda value: value.strip())
filler = st.text(alphabet="abcdefghijklmnopqrstuvwxyz ，。", min_size=20, max_size=60)


def verify(before: str, after: str):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        (root / "before.md").write_text(before, encoding="utf-8")
        (root / "after.md").write_text(after, encoding="utf-8")
        done = subprocess.run([sys.executable, str(SCRIPT), "--before", str(root / "before.md"), "--after", str(root / "after.md")],
                              capture_output=True, text=True)
        return done.returncode, json.loads(done.stdout)


@settings(max_examples=100, deadline=None)
@given(st.lists(what, min_size=1, max_size=4), filler, filler)
@example(["样本量"], "the cohort was recruited and described in the paragraph above this one", "the analysis then follows the plan set out in the protocol")
def test_W4_12_marks_that_survive_a_prose_edit_pass(items, first, second):
    before = f"## Methods\n{first} " + " ".join(f"〔待补：{item}〕" for item in items) + f" {second}\n"
    after = f"## Methods\n{second.upper()} " + " ".join(f"〔待补：{item}〕" for item in items) + f" {first}\n"
    code, report = verify(before, after)
    assert code == 0 and report["ok"], report


@settings(max_examples=100, deadline=None)
@given(what, what, filler)
@example("样本量", "人数", "the cohort was recruited and described in the paragraph above this one and more words")
def test_W4_12_a_mark_that_was_reworded_or_filled_in_is_reported(original, replacement, text):
    if original == replacement:
        return
    before = f"## Methods\n{text} 〔待补：{original}〕 {text}\n"
    for after in (before.replace(f"〔待补：{original}〕", f"〔待补：{replacement}〕"), before.replace(f"〔待补：{original}〕", "")):
        code, report = verify(before, after)
        assert code == 1 and any("to-be-supplied mark" in issue for issue in report["issues"]), report
