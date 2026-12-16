"""Summarize latest paper cards and all extraction attempts in one run directory."""

import argparse
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path
import sys

from extract import DROPS, LIST_LIMITS, json_line, read_rows


def summarize(directory):
    latest = {row["pmcid"]: row for row in read_rows(directory / "cards.jsonl")}
    if not latest:
        raise ValueError("zero_cards")
    statuses, designs, items, dropped = Counter(), Counter(), Counter(), Counter()
    coverage = defaultdict(Counter)
    methods = defaultdict(Counter)
    truncated = 0
    for row in latest.values():
        status = row["status"]
        statuses[status] += 1
        coverage[(row["journal"], (row["pubdate"] or "")[:4])][status] += 1
        truncated += row["truncated"] is True
        dropped.update(row["dropped"])
        card = row["card"]
        if card is None:
            continue
        if card["design"] is not None:
            designs[card["design"]] += 1
        items["question"] += bool(card["question"])
        for kind in LIST_LIMITS:
            items[kind] += len(card[kind])
        tool_ids = {entry["tool"] for entry in card["tools"]}
        names = {entry["name"] for entry in card["methods"]}
        for tool in tool_ids:
            methods[tool].update(names)

    tokens = dict.fromkeys(("prompt_tokens", "completion_tokens", "cached_tokens"), 0)
    known_cost, charged = Decimal(0), Decimal(0)
    outcomes = Counter()
    unknown, unmetered, simulated = 0, 0, 0
    for row in read_rows(directory / "ledger.jsonl"):
        outcomes[row["outcome"]] += 1
        if row["simulated"]:
            simulated += 1
            continue
        if row["prompt_tokens"] is None:
            unmetered += 1
        else:
            for key in tokens:
                tokens[key] += row[key]
        charged += Decimal(row["charged_cny"])
        if row["cost_cny"] is None:
            unknown += 1
        else:
            known_cost += Decimal(row["cost_cny"])

    retained = sum(items.values()) + sum(designs.values())
    assessed = retained + sum(dropped.values())
    return {
        "cards": len(latest), "statuses": dict(statuses), "designs": dict(designs),
        "journal_year": [{"journal": journal, "year": year, "statuses": dict(counts)}
                         for (journal, year), counts in sorted(coverage.items(), key=lambda x: (x[0][0] or "", x[0][1]))],
        "items": dict(items), "truncated": truncated, "dropped": dict(dropped),
        "drop_rate": sum(dropped.values()) / assessed if assessed else None,
        "drop_rates": {key: dropped[key] / assessed if assessed else None for key in DROPS},
        "drop_rate_denominator": assessed,
        "attempts": {"outcomes": dict(outcomes), "simulated": simulated,
                     "without_provider_usage": unmetered, "unknown_cost": unknown},
        "provider_tokens": tokens, "known_cost_cny": str(known_cost), "charged_cny": str(charged),
        "top_methods_by_tool": {
            tool: [{"name": name, "cards": count} for name, count in
                   sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:20]]
            for tool, counts in sorted(methods.items())
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="directory containing cards.jsonl and ledger.jsonl")
    args = parser.parse_args()
    try:
        summary = summarize(args.out)
    except ValueError as error:
        print("zero_cards" if str(error) == "zero_cards" else "invalid_report_input", file=sys.stderr)
        return 2
    except (OSError, KeyError, TypeError, ArithmeticError):
        print("invalid_report_input", file=sys.stderr)
        return 2
    print(json_line(summary).decode().rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
