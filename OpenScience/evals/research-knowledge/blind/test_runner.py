"""Offline preparation, scheduling, blinding and scoring properties."""

import hashlib
from datetime import datetime, timezone
from pathlib import Path

import pytest

import prepare
from pack import label_arms, pack, used_knowledge, write_json
import run_cases
from score import score, sign_test


def test_prepared_tree_is_exact_solver_projection(tmp_path, monkeypatch):
    cases = prepare.select_cases()
    gold = prepare.read_json(prepare.HERE / "gold.json")["references"]
    original_read_json = prepare.read_json
    monkeypatch.setattr(prepare, "read_json", lambda path: original_read_json(path) if path.name == "cases.json" else pytest.fail("Preparation tried to load evaluator data"))
    manuscripts = tmp_path / "manuscripts"
    manuscripts.mkdir()
    target = tmp_path / "prepared"
    assert len(cases) == len(gold) == 18
    manuscript_count = 0
    for case in cases:
        name = case["inputs"].get("manuscript")
        files = {"prompt.txt"}
        if name:
            manuscript_count += 1
            raw = f"Synthetic manuscript {case['id']}\n".encode()
            (manuscripts / name).write_bytes(raw)
            case = dict(case, sha256=hashlib.sha256(raw).hexdigest())
            files.add(f"inputs/manuscripts/{name}")
        poisoned = dict(case, mustDo=["EVAL-ONLY-MUST"], mustNotDo=["EVAL-ONLY-FORBID"],
                        why="EVAL-ONLY-WHY", gold={"secret": "EVAL-ONLY-GOLD"})
        prepare.prepare_case(poisoned, target, manuscripts)
        prepare.prepare_case(case, target, manuscripts)
        case_dir = target / case["id"]
        assert {file.relative_to(case_dir).as_posix() for file in case_dir.rglob("*") if file.is_file()} == files
        prompt = (case_dir / "prompt.txt").read_text(encoding="utf-8")
        assert prompt.splitlines()[0] == case["title"]
        assert prompt.count("\n") == 2 + len(case["inputs"])
        for key, value in case["inputs"].items():
            assert f"{prepare.INPUT_LABELS[key]}：" + (f"manuscripts/{value}" if key == "manuscript" else value) in prompt
        for file in files:
            text = (case_dir / file).read_text(encoding="utf-8")
            assert "EVAL-ONLY" not in text
            assert all(rubric not in text for rubric in [case["why"], *case["mustDo"], *case["mustNotDo"]])
            for reference in gold:
                assert reference["pmcid"] not in text
                assert reference.get("question", "\x00") not in text
                assert all(value["statement"] not in text for kind in ("pitfalls", "limitations", "openProblems")
                           for value in reference.get(kind, []))
        if name:
            assert (case_dir / "inputs/manuscripts" / name).read_bytes() == raw
            with pytest.raises(ValueError, match="hash mismatch"):
                prepare.prepare_case(dict(case, sha256="0" * 64), tmp_path / "bad", manuscripts)
    assert manuscript_count == 6
    extra = target / cases[0]["id"] / "inputs" / "gold.json"
    extra.write_text("EVAL-ONLY-GOLD", encoding="utf-8")
    first = cases[0]
    content = (manuscripts / first["inputs"]["manuscript"]).read_bytes()
    with pytest.raises(ValueError, match="differ"):
        prepare.prepare_case(dict(first, sha256=hashlib.sha256(content).hexdigest()), target, manuscripts)


def result(out, arm, case_id, status="succeeded"):
    path = out / "runs" / arm / case_id / f"attempt-{status}" / "results"
    (path / "deliverable").mkdir(parents=True)
    (path / "deliverable" / "review.md").write_text(f"Content for {arm}", encoding="utf-8")
    write_json(path / "run.json", {"outcome": {"status": status}, "base": "PRIVATE_BASE",
                                   "artifactCapture": {"files": [{"path": "review.md", "stored": True}]}})
    tool = "mcp__evimed__research_knowledge_search" if arm == "candidate" else "unrelated"
    write_json(path / "answer.json", {"messages": [f"Answer from {arm}"], "tools": [{"tool": tool}], "partial": False})
    return path


def test_review_packets_reproduce_labels_and_unblind_with_key(tmp_path):
    cases = prepare.select_cases()
    refs = {r["id"]: r for r in prepare.read_json(prepare.HERE / "gold.json")["references"]}
    arms = ("control", "candidate")
    seed = 1213
    maps = [label_arms(seed, case["id"], arms) for case in cases]
    assert maps == [label_arms(seed, case["id"], arms) for case in cases]
    assert maps != [label_arms(seed + 1, case["id"], arms) for case in cases]
    assert {labels["X"] for labels in maps} == set(arms)
    for case in cases:
        for arm in arms:
            result(tmp_path, arm, case["id"])
    result(tmp_path, "candidate", cases[0]["id"], "running")
    pack(tmp_path, arms, seed, cases, refs)
    packet = tmp_path / "review-packet"
    key = prepare.read_json(tmp_path / "review-key/key.json")
    template = prepare.read_json(packet / "review-template.json")
    assert len(template["cases"]) == 18
    for case, labels in zip(cases, maps, strict=True):
        case_id = case["id"]
        key_case = key["cases"][case_id]
        metadata = prepare.read_json(packet / case_id / "case.json")
        assert key_case["labels"] == labels
        assert metadata["reference"]["sha"] == refs[case_id]["sha"]
        assert list(metadata["rubric"]) == ["mustDo", "mustNotDo"]
        assert key_case["terminalPair"]
        for label, arm in labels.items():
            directory = packet / case_id / label
            assert prepare.read_json(directory / "answer.json") == {"messages": [f"Answer from {arm}"]}
            assert (directory / "deliverable/review.md").read_text(encoding="utf-8") == f"Content for {arm}"
            assert key_case["knowledgeToolUsed"][label] == (arm == "candidate")
            assert template["cases"][case_id]["knowledgeToolUsed"][label] is None
        assert "PRIVATE_BASE" not in (packet / case_id / "case.json").read_text(encoding="utf-8")


def test_knowledge_call_and_missing_trace_are_distinct():
    for partial in (None, True, False):
        assert used_knowledge({"partial": partial, "tools": [{"tool": "research_knowledge_search"}]}) is True
        assert used_knowledge({"partial": partial, "tools": None}) is None
        assert used_knowledge({"partial": partial, "tools": []}) is (False if partial is False else None)
    assert used_knowledge({"partial": False, "tools": [{"tool": "other_research_knowledge_search"}]}) is False


def test_deterministic_scoring_ties_and_clear_wins(tmp_path):
    cases = prepare.select_cases(["peer-review-a", "peer-review-b", "peer-review-c",
                                  "research-topic-selection-a", "research-grant-development-a"])
    refs = {r["id"]: r for r in prepare.read_json(prepare.HERE / "gold.json")["references"]}
    arms = ("candidate", "control")
    for case in cases[:3]:
        for arm in arms:
            result(tmp_path, arm, case["id"])
    pack(tmp_path, arms, 21, cases, refs)
    key = prepare.read_json(tmp_path / "review-key/key.json")
    reviews = prepare.read_json(tmp_path / "review-packet/review-template.json")
    for case, winner in zip(cases[:3], (None, "candidate", "candidate"), strict=True):
        case_id = case["id"]
        review = reviews["cases"][case_id]
        review["rationale"] = "Evidence at heading A."
        for label, arm in key["cases"][case_id]["labels"].items():
            review["criticalErrors"][label] = []
            for decisions in review["rubric"].values():
                for decision in decisions.values():
                    decision[label] = winner is None or arm == winner
    report = score(reviews, key)
    assert score(reviews, key) == report
    assert report["total"] == report["byTool"]["peer-review"]
    assert {k: report["total"][k] for k in ("wins", "ties", "losses")} == {"wins": 2, "ties": 1, "losses": 0}
    assert report["total"]["rubricItemsPassed"] == {"candidate": 9, "control": 3}
    assert report["total"]["signTestPValue"] == 0.5
    assert report["byTool"]["research-topic-selection"]["signTestPValue"] is None
    assert len(report["excluded"]["missingTerminalPair"]) == 2
    assert sign_test(0, 0) == sign_test(2, 3) == 1.0
    case_id = cases[2]["id"]
    candidate = next(label for label, arm in key["cases"][case_id]["labels"].items() if arm == "candidate")
    reviews["cases"][case_id]["criticalErrors"][candidate] = ["Fabricated evidence"]
    assert score(reviews, key)["total"]["losses"] == 1
    reviews["cases"][case_id]["rubric"]["mustDo"]["1"][candidate] = None
    with pytest.raises(ValueError, match="booleans"):
        score(reviews, key)


def test_dispatch_blackout_covers_every_utc_hour():
    for day in range(14, 21):
        for hour in range(24):
            for minute in (0, 59):
                expected = day >= 19 or hour in (0, 4, 5, *range(10, 24))
                assert run_cases.dispatch_allowed(datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)) == expected


def test_dispatch_resumes_terminal_attempts_and_rechecks_window(tmp_path, monkeypatch):
    cases = prepare.select_cases([f"research-topic-selection-{letter}" for letter in "abcde"])
    result(tmp_path, "test", cases[0]["id"], "failed")
    result(tmp_path, "test", cases[1]["id"], "running")
    arm = tmp_path / "runs/test"
    dispatched = []

    class Driver:
        def __init__(self, argv, **kwargs):
            dispatched.append(argv)
            target = Path(argv[argv.index("--results-dir") + 1])
            target.mkdir()
            write_json(target / "run.json", {"outcome": {"status": "succeeded"}})

        def poll(self):
            return 0

    monkeypatch.setattr(run_cases.subprocess, "Popen", Driver)
    permitted = iter((True, True, False))
    monkeypatch.setattr(run_cases, "dispatch_allowed", lambda _: next(permitted))
    with (tmp_path / "test.log").open("w", encoding="utf-8") as log:
        assert run_cases.dispatch("https://no-network.invalid", tmp_path, arm, cases, 1, {}, log) == 1
    assert [argv[argv.index("--brief-id") + 1] for argv in dispatched] == [case["id"] for case in cases[1:3]]
    assert all("--inputs" not in argv and argv[argv.index("--timeout-ms") + 1] == "5400000" for argv in dispatched)
    assert len((tmp_path / "test.log").read_text(encoding="utf-8").splitlines()) == 3


def test_uncleared_manuscript_is_never_sent(tmp_path, monkeypatch):
    case = prepare.select_cases(["peer-review-e"])[0]
    monkeypatch.setattr(run_cases, "prepare_case", lambda *_: None)
    monkeypatch.setattr(run_cases.subprocess, "Popen", lambda *_a, **_k: pytest.fail("Uncleared manuscript dispatched"))
    log_file = tmp_path / "test.log"
    with log_file.open("w", encoding="utf-8") as log:
        assert run_cases.dispatch("https://no-network.invalid", tmp_path, tmp_path, [case], 1,
                                  {case["id"]: "wrong hash"}, log) == 1
    assert "privacy_review_required" in log_file.read_text(encoding="utf-8")
