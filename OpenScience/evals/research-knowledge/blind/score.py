#!/usr/bin/env python3
"""Score the prespecified paired rubric comparison."""

import argparse
from collections import Counter
import json
from math import comb
from pathlib import Path

from pack import LABELS
from prepare import read_json


def sign_test(wins, losses):
    n = wins + losses
    if not n:
        return 1.0
    return min(1.0, 2 * sum(comb(n, k) for k in range(min(wins, losses) + 1)) / (2 ** n))


def compare(case_id, review, case):
    if not case["terminalPair"]:
        raise ValueError(f"{case_id} has no terminal pair")
    if not isinstance(review["rationale"], str) or not review["rationale"].strip():
        raise ValueError(f"{case_id} needs a rationale")
    if set(review["rubric"]) != set(case["rubric"]):
        raise ValueError(f"{case_id} has a different rubric")
    passes = Counter(dict.fromkeys(LABELS, 0))
    for kind, items in case["rubric"].items():
        decisions = review["rubric"][kind]
        if set(decisions) != set(items):
            raise ValueError(f"{case_id} has different {kind} items")
        for item, decision in decisions.items():
            if set(decision) != set(LABELS) or any(type(value) is not bool for value in decision.values()):
                raise ValueError(f"{case_id} needs X/Y booleans for {kind} {item}")
            passes.update(decision)
    critical = review["criticalErrors"]
    if set(critical) != set(LABELS) or any(
        not isinstance(errors, list) or any(not isinstance(error, str) or not error.strip() for error in errors)
        for errors in critical.values()
    ):
        raise ValueError(f"{case_id} needs an error list for each label")
    return {case["labels"][label]: (not critical[label], passes[label]) for label in LABELS}


def summarize(rows, arms):
    counts = Counter()
    passes = Counter()
    knowledge = {arm: {"used": 0, "unused": 0, "unknown": 0} for arm in arms}
    possible = 0
    for scores, size, observations in rows:
        left, right = (scores[arm] for arm in arms)
        counts["wins" if left > right else "losses" if left < right else "ties"] += 1
        possible += size
        for arm in arms:
            passes[arm] += scores[arm][1]
            observation = observations[arm]
            knowledge[arm]["unknown" if observation is None else "used" if observation else "unused"] += 1
    return {
        "pairs": len(rows), "wins": counts["wins"], "ties": counts["ties"], "losses": counts["losses"],
        "rubricItemsPerArm": possible, "rubricItemsPassed": {arm: passes[arm] for arm in arms},
        "knowledgeToolCallsByCase": knowledge,
        "signTestPValue": sign_test(counts["wins"], counts["losses"]) if rows else None,
    }


def score(reviews, key):
    arms = key["arms"]
    by_tool = {case["capability"]: [] for case in key["cases"].values()}
    rows = []
    skipped = {"missingTerminalPair": [], "unreviewed": []}
    unknown = reviews["cases"].keys() - key["cases"].keys()
    if unknown:
        raise ValueError(f"Unknown cases in reviews: {', '.join(sorted(unknown))}")
    for case_id, case in sorted(key["cases"].items()):
        review = reviews["cases"].get(case_id)
        if not case["terminalPair"]:
            skipped["missingTerminalPair"].append(case_id)
            continue
        if review is None or (review["rationale"] == "" and all(
            value is None for decisions in review["rubric"].values()
            for decision in decisions.values() for value in decision.values()
        ) and all(value is None for value in review["criticalErrors"].values())):
            skipped["unreviewed"].append(case_id)
            continue
        observations = {arm: case["knowledgeToolUsed"][label] for label, arm in case["labels"].items()}
        size = sum(map(len, case["rubric"].values()))
        row = (compare(case_id, review, case), size, observations)
        by_tool[case["capability"]].append(row)
        rows.append(row)
    return {
        "winArm": arms[0], "lossArm": arms[1], "total": summarize(rows, arms),
        "byTool": {tool: summarize(group, arms) for tool, group in sorted(by_tool.items())},
        "excluded": skipped,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reviews", type=Path)
    parser.add_argument("key", type=Path)
    args = parser.parse_args()
    print(json.dumps(score(read_json(args.reviews), read_json(args.key)), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
