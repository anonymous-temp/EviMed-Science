#!/usr/bin/env python3
"""Build independent X/Y review packets and a separate arm key."""

import argparse
import hashlib
import json
from pathlib import Path
from shutil import copytree

from prepare import HERE, read_json, select_cases, terminal_result

LABELS = ("X", "Y")


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def label_arms(seed, case_id, arms):
    coin = hashlib.sha256(f"{seed}:{case_id}".encode("utf-8")).digest()[0] & 1
    return dict(zip(LABELS, reversed(arms) if coin else arms, strict=True))


def used_knowledge(answer):
    tools = answer.get("tools")
    if tools is not None and any(
        item["tool"] == "research_knowledge_search"
        or item["tool"].startswith("mcp__") and item["tool"].rsplit("__", 1)[-1] == "research_knowledge_search"
        for item in tools
    ):
        return True
    return False if tools is not None and answer.get("partial") is False else None


def arm_evidence(result, dest):
    if result is None:
        write_json(dest / "answer.json", {"messages": None})
        return {"status": "missing_terminal_result"}, None
    run = read_json(result / "run.json")
    answer_path = result / "answer.json"
    answer = read_json(answer_path) if answer_path.is_file() else {}
    deliverable = result / "deliverable"
    if deliverable.is_dir():
        copytree(deliverable, dest / "deliverable")
    capture = run.get("artifactCapture", {})
    evidence = {
        "status": run["outcome"]["status"],
        "answerPartial": answer.get("partial"),
        "deliverables": sorted(item["path"] for item in capture.get("files", []) if item["stored"]),
        "hashedOnly": capture.get("hashedOnly"),
        "uncapturedDeliverables": [
            {"path": item["path"], "reason": item["reason"]} for item in capture.get("failed", [])
        ],
    }
    write_json(dest / "answer.json", {"messages": answer.get("messages")})
    return evidence, used_knowledge(answer)


def rubric_for(case):
    return {kind: {str(i): line for i, line in enumerate(case[kind], 1)}
            for kind in ("mustDo", "mustNotDo")}


def pack(out, arms, seed, cases, references):
    if arms[0] == arms[1] or any(not arm or Path(arm).name != arm or arm in {".", ".."} for arm in arms):
        raise ValueError("Choose two distinct arm names")
    packet = out / "review-packet"
    key_dir = out / "review-key"
    if packet.exists() or key_dir.exists():
        raise ValueError("Review packet or key already exists")
    key_dir.mkdir(mode=0o700)
    packet.mkdir(mode=0o700)
    key = {"arms": list(arms), "seed": seed, "cases": {}}
    template = {"cases": {}}
    for case in cases:
        case_id = case["id"]
        case_dir = packet / case_id
        case_dir.mkdir()
        rubric = rubric_for(case)
        labels = label_arms(seed, case_id, arms)
        key_case = {"capability": case["capability"], "labels": labels, "rubric": rubric, "knowledgeToolUsed": {}}
        key["cases"][case_id] = key_case
        review = {
            "rubric": {kind: {item: dict.fromkeys(LABELS) for item in lines} for kind, lines in rubric.items()},
            "criticalErrors": dict.fromkeys(LABELS),
            "knowledgeToolUsed": dict.fromkeys(LABELS),
            "rationale": "",
        }
        template["cases"][case_id] = review
        reference = {k: v for k, v in references[case_id].items() if k != "leakProbes"}
        evidence = {}
        for label in LABELS:
            result = terminal_result(out / "runs" / labels[label] / case_id)
            label_dir = case_dir / label
            label_dir.mkdir()
            evidence[label], key_case["knowledgeToolUsed"][label] = arm_evidence(result, label_dir)
        key_case["terminalPair"] = all(arm["status"] != "missing_terminal_result" for arm in evidence.values())
        manuscript = case["inputs"].get("manuscript")
        case_inputs = {"prompt": case["title"], "inputs": case["inputs"]}
        prepared = out / "prepared" / case_id
        if manuscript and (prepared / "inputs" / "manuscripts" / manuscript).is_file():
            copytree(prepared / "inputs", case_dir / "inputs")
        write_json(case_dir / "case.json", {**case_inputs, "rubric": rubric, "reference": reference, "evidence": evidence})
    write_json(packet / "review-template.json", template)
    write_json(key_dir / "key.json", key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("armA")
    parser.add_argument("armB")
    parser.add_argument("--seed", type=int, default=1213)
    args = parser.parse_args()
    references = {ref["id"]: ref for ref in read_json(HERE / "gold.json")["references"]}
    pack(args.out, (args.armA, args.armB), args.seed, select_cases(), references)


if __name__ == "__main__":
    main()
