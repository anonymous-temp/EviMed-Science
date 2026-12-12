"""Property tests for capability-skills/meta-analysis/scripts/report_links.py (D5-15).

The audited report embedded figures/prisma_diagram.png, forest_plot.png and rob_summary.png by a
path that was not in the deliverable (the engine wrote them under its project path). The script
lists every local link whose target does not exist; the generator below writes some targets and
omits others and the assertion is that exactly the omitted ones are listed.

Run:  python -m pytest -q OpenScience/evals/meta-analysis/test_report_links.py
"""
from __future__ import annotations

import sys
import tempfile
from pathlib import Path

from hypothesis import example, given, settings, strategies as st

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "capability-skills" / "meta-analysis" / "scripts"))
import report_links as rl  # noqa: E402

name = st.from_regex(r"[a-z][a-z0-9_]{0,10}\.(png|csv|md)", fullmatch=True)


@settings(max_examples=200, deadline=None)
@given(st.lists(st.tuples(name, st.booleans()), min_size=0, max_size=8, unique_by=lambda t: t[0]))
@example([("prisma_diagram.png", False), ("forest_plot.png", False), ("rob_summary.png", True)])
def test_D5_15_exactly_the_absent_targets_are_listed(entries):
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp)
        (base / "figures").mkdir()
        lines = []
        for target, present in entries:
            if present:
                (base / "figures" / target).write_bytes(b"x")
            lines.append(f"![fig](figures/{target})")
        report = base / "report.md"
        report.write_text("\n".join(lines) + "\n", encoding="utf-8")
        out = rl.check(report)
        assert out["links"] == len(entries)
        assert sorted(item["target"] for item in out["missing"]) == sorted(f"figures/{t}" for t, present in entries if not present)


@settings(max_examples=100, deadline=None)
@given(st.sampled_from(["https://example.org/a.png", "http://x.y/z", "mailto:a@b.c", "#section", "//cdn.example/x.js"]))
def test_D5_15_web_addresses_and_anchors_are_not_files(target):
    with tempfile.TemporaryDirectory() as tmp:
        report = Path(tmp) / "r.md"
        report.write_text(f"[a]({target})\n", encoding="utf-8")
        assert rl.check(report) == {"links": 0, "missing": []}


def test_D5_15_a_link_inside_a_code_fence_is_not_a_link():
    with tempfile.TemporaryDirectory() as tmp:
        report = Path(tmp) / "r.md"
        report.write_text("```\n![x](gone.png)\n```\n", encoding="utf-8")
        assert rl.check(report)["links"] == 0


def test_D5_15_a_target_outside_the_root_is_reported_apart():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "ws"
        (root / "deliverables").mkdir(parents=True)
        report = root / "deliverables" / "r.md"
        (Path(tmp) / "other.png").write_bytes(b"x")
        report.write_text("![x](../../other.png)\n", encoding="utf-8")
        out = rl.check(report, root)
        assert [i["target"] for i in out["outside_root"]] == ["../../other.png"]
        assert out["missing"] == []
