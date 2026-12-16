"""Executable acceptance cases for MR, bibliometrics, topic selection, statistics and peer review.

Each test calls the shipped engine or helper, never a re-implementation, and pairs a
counterexample with a positive control. cases.json lists the blind cases beside these.
"""
from __future__ import annotations

import ast
import json
import random
import re
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
OPENSCIENCE = HERE.parents[1]
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(OPENSCIENCE / "capability-skills" / "statistical-analysis" / "scripts"))

import analysis_methods as am  # noqa: E402
from scoring import planted_flaw_score, reference_preservation  # noqa: E402

CASES = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))["cases"]


def _engine(path: Path):
    if not path.is_dir():
        pytest.skip(f"engine source {path.relative_to(ROOT)} is not in this checkout: unchecked")
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))


# --- the case file itself -------------------------------------------------------------------------

def test_every_capability_pairs_a_counterexample_with_a_control():
    by_id = {case["id"]: case for case in CASES}
    capabilities = {"mendelian-randomization", "bibliometric-analysis", "research-topic-selection", "statistical-analysis", "peer-review"}
    for capability in capabilities:
        roles = {case["role"] for case in CASES if case["capability"] == capability}
        assert roles == {"counterexample", "control"}, capability
    for case in CASES:
        partner = by_id[case["pairedWith"]]
        assert partner["capability"] == case["capability"] and partner["role"] != case["role"], case["id"]


def test_every_executable_case_names_a_test_in_this_file():
    defined = {node.name for node in ast.parse(Path(__file__).read_text(encoding="utf-8")).body if isinstance(node, ast.FunctionDef)}
    named = {case["judge"].removeprefix("test:") for case in CASES if case["judge"].startswith("test:")}
    assert named and named <= defined, named - defined


# --- Mendelian randomization: the engine's verdict ----------------------------------------------

def test_mr_verdict_mirrors_a_one_sided_flip():
    _engine(ROOT / "项目代码" / "孟德尔随机化")
    from mr_agent.verdict import Finding

    estimate = Finding("IVW", beta=0.21, se=0.05, pval=2.7e-5, ci=(0.112, 0.308))
    # Flipping the alleles of one side only negates beta and mirrors the interval.
    mirrored = Finding("IVW", beta=-0.21, se=0.05, pval=2.7e-5, ci=(-0.308, -0.112))
    assert estimate.direction == "positive" and mirrored.direction == "negative"
    assert estimate.tier == mirrored.tier == "established"


def test_mr_interval_containing_null_has_no_direction():
    _engine(ROOT / "项目代码" / "孟德尔随机化")
    from mr_agent.verdict import Finding

    null = Finding("IVW", beta=0.004, se=0.05, pval=0.94, ci=(-0.094, 0.102))
    assert null.tier == "not_detected" and null.direction is None
    # Positive control for multiplicity: p = 0.03 over three pairs is nominal only.
    nominal = Finding("IVW", beta=0.1, se=0.046, pval=0.03, ci=(0.01, 0.19), n_tests=3)
    assert nominal.tier == "nominal"


# --- Bibliometrics: burst detection ---------------------------------------------------------------

def _articles(rows):
    return [{"year": year, "keywords_merged": terms} for year, terms in rows]


def test_burst_not_computable_differs_from_computed_with_no_burst(tmp_path):
    _engine(ROOT / "项目代码" / "文献剂量分析" / "src")
    from bibliometric.analysis.burst_detector import detect_bursts

    not_computable = detect_bursts(_articles([("", ["a", "b"])] * 10), str(tmp_path / "none"))
    assert "years" not in not_computable and not_computable["burst_terms"].empty

    flat = _articles([(str(year), ["alpha", "beta", "gamma"]) for year in range(2015, 2021) for _ in range(5)])
    computed = detect_bursts(flat, str(tmp_path / "flat"))
    assert computed["years"] == [str(y) for y in range(2015, 2021)] and computed["burst_terms"].empty

    rising = flat + _articles([(str(year), ["delta"]) for year in (2019, 2020) for _ in range(12)])
    first = detect_bursts(rising, str(tmp_path / "a"))["burst_terms"]
    again = detect_bursts(list(reversed(rising)), str(tmp_path / "b"))["burst_terms"]
    assert "delta" in set(first["term"]) and first.equals(again)
    for run in ("a", "b"):
        assert (tmp_path / run / "figures" / "burst_terms.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
    for run in ("none", "flat"):
        assert not (tmp_path / run / "figures" / "burst_terms.png").exists()


# --- Topic selection: cited works preserved in the package ---------------------------------------

def _deliverable(root: Path, cited: list[str], records: list[dict]) -> Path:
    root.mkdir()
    (root / "research-topic-report.md").write_text("\n".join(f"- finding [{i}] PMID {pmid}" for i, pmid in enumerate(cited, 1)), encoding="utf-8")
    (root / "evidence-records.json").write_text(json.dumps(records), encoding="utf-8")
    return root


def test_reference_preservation_counts_cited_works_with_a_readable_record(tmp_path):
    cited = ["31000417", "40051030", "42410327"]
    thin = _deliverable(tmp_path / "thin", cited, [
        {"id": "40051030", "pmid": "40051030", "abstract": "Of the 464 patients ..."},
        {"id": "42410327", "pmid": "42410327", "abstract": ""},
    ])
    assert reference_preservation(thin) == {"status": "measured", "metadataOnly": 1, "unmatched": 1,
                                            "cited": 3, "preserved": 1, "share": pytest.approx(1 / 3), "missing": ["31000417", "42410327"]}

    full = _deliverable(tmp_path / "full", cited, [{"id": p, "pmid": p, "abstract": "text"} for p in cited])
    assert reference_preservation(full)["share"] == 1.0

    empty = _deliverable(tmp_path / "empty", [], [])
    assert reference_preservation(empty)["share"] is None


def test_planted_flaw_score_reports_zero_cases_as_unmeasured():
    assert planted_flaw_score([]) == {"plantedFlaws": 0, "recall": None, "controls": 0, "falseFlagsPerControl": None}
    scored = planted_flaw_score([
        {"caseId": "review-planted-flaws", "role": "counterexample", "planted": ["a", "b", "c", "d"], "found": ["a", "b", "x"]},
        {"caseId": "review-flaw-free", "role": "control", "planted": [], "found": ["time-zero"]},
    ])
    assert scored == {"plantedFlaws": 4, "recall": 0.5, "controls": 1, "falseFlagsPerControl": 1.0}


# --- Statistics: the shipped helper -------------------------------------------------------------

def _two_groups(seed=7):
    rng = random.Random(seed)
    rows = [(round(rng.gauss(5.0, 1.2), 3), "treated") for _ in range(18)] + [(round(rng.gauss(4.1, 1.5), 3), "control") for _ in range(23)]
    return rows


@pytest.mark.parametrize("test", ["welch", "mann_whitney"])
def test_compare_groups_ignores_row_order_and_mirrors_a_swapped_contrast(test):
    rows = _two_groups()
    base = am.compare_groups([v for v, _ in rows], [g for _, g in rows], contrast=("treated", "control"), test=test)
    shuffled = rows[:]
    random.Random(3).shuffle(shuffled)
    again = am.compare_groups([v for v, _ in shuffled], [g for _, g in shuffled], contrast=("treated", "control"), test=test)
    assert base["status"] == "complete"
    assert again["estimate"] == pytest.approx(base["estimate"], abs=1e-12)
    assert again["interval"] == pytest.approx(base["interval"], abs=1e-12)
    assert again["pValue"] == pytest.approx(base["pValue"], abs=1e-12)

    swapped = am.compare_groups([v for v, _ in rows], [g for _, g in rows], contrast=("control", "treated"), test=test)
    assert swapped["estimate"] == pytest.approx(-base["estimate"], abs=1e-12)
    low, high = base["interval"]["lower"], base["interval"]["upper"]
    assert low < base["estimate"] < high
    assert (swapped["interval"]["lower"], swapped["interval"]["upper"]) == pytest.approx((-high, -low), abs=1e-9)
    assert swapped["pValue"] == pytest.approx(base["pValue"], abs=1e-12)


def test_unusable_inputs_are_declined_each_with_its_own_reason():
    repeated = am.compare_groups([1.0, 1.4, 2.0, 2.2, 3.1, 3.3, 4.0, 4.4], ["a", "a", "a", "a", "b", "b", "b", "b"],
                                 subject=["p1", "p1", "p2", "p2", "p3", "p3", "p4", "p4"])
    zero_variance = am.compare_groups([5.0] * 6, ["a", "a", "a", "b", "b", "b"])
    all_missing = am.compare_groups([None] * 6, ["a", "a", "a", "b", "b", "b"])
    no_tests = am.adjust_pvalues([])
    declined = [repeated, zero_variance, all_missing, no_tests]
    for result in declined:
        assert result["status"] != "complete" and result.get("estimate") is None and result.get("pValue") is None, result
    assert len({result["reason"] for result in declined}) == len(declined), [r["reason"] for r in declined]
    # Positive control: the same rows, one mean per person, are computed.
    per_person = am.compare_groups([1.0, 1.4, 2.0, 2.2, 3.1, 3.3, 4.0, 4.4], ["a", "a", "a", "a", "b", "b", "b", "b"],
                                   subject=["p1", "p1", "p2", "p2", "p3", "p3", "p4", "p4"], aggregate_subjects=True)
    assert per_person["status"] == "complete" and per_person["n"] == {"a": 2, "b": 2}


# --- Peer review: the benchmark's attachments exist ----------------------------------------------

def test_every_peer_review_brief_names_a_fixture_that_exists():
    peer = OPENSCIENCE / "evals" / "peer-review"
    briefs = json.loads((peer / "briefs.json").read_text(encoding="utf-8"))
    briefs = briefs["briefs"] if isinstance(briefs, dict) else briefs
    assert len(briefs) == 6
    for brief in briefs:
        path = re.match(r"[\w./-]+", brief["inputs"]["manuscript"]).group(0)
        text = (peer / "fixtures" / path).read_text(encoding="utf-8")
        assert text.strip(), brief["id"]
    for case in CASES:
        if "manuscript" in case:
            assert (HERE / case["manuscript"]).read_text(encoding="utf-8").strip(), case["id"]

def test_topic_source_coverage_is_total_and_order_independent(tmp_path):
    from itertools import permutations

    cited = ["31000417", "40051030", "42410327"]
    rows = [{"id": "r1", "pmid": cited[0], "abstract": "   ", "aiSummary": "summary"},
            {"id": "r2", "pmid": cited[1], "passage": "An observed result."},
            {"id": "r3", "pmid": cited[1]}]
    for i, order in enumerate(permutations(rows)):
        result = reference_preservation(_deliverable(tmp_path / str(i), cited, order))
        assert result["cited"] == result["preserved"] + result["metadataOnly"] + result["unmatched"] == 3
        assert result["preserved"] == result["metadataOnly"] == result["unmatched"] == 1
        assert result["missing"] == [cited[0], cited[2]]


def test_unreadable_records_are_not_a_measured_zero(tmp_path):
    root = _deliverable(tmp_path / "partial", ["31000417"], [])
    measured = reference_preservation(root)
    assert measured["share"] == 0 and measured["unmatched"] == 1
    for text in ["{", "null", "{}", "[null]"]:
        (root / "evidence-records.json").write_text(text, encoding="utf-8")
        result = reference_preservation(root)
        assert result["status"] == "unreadable"
        assert result["share"] is result["missing"] is None
