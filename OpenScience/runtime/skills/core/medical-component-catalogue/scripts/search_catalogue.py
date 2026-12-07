#!/usr/bin/env python3
"""Search the screened medical component catalogue bundled with this skill.

Reads ../data/catalogue.jsonl.gz (standard library only, no network). Every entry passed 书生·青囊's own screening; see
../data/catalogue.meta.json for the rule and the source commit.

Examples:
  python3 search_catalogue.py --query "propensity score"
  python3 search_catalogue.py --query 生存分析 --type skill --limit 10
  python3 search_catalogue.py --show "skill:leigao0203/r-medical-statistics-skills/..."
  python3 search_catalogue.py --stats
"""
from __future__ import annotations

import argparse
import gzip
import json
import sys
from collections import Counter
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data" / "catalogue.jsonl.gz"
TYPES = ("skill", "mcp", "dsh-plugin")


def load() -> list[dict]:
    with gzip.open(DATA, "rt", encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def haystack(row: dict) -> str:
    parts = [row.get("name"), row.get("repository"), row.get("path"), row.get("tool"), row.get("description"), row.get("domain")]
    parts += row.get("function") or []
    parts += row.get("tags") or []
    return " ".join(str(part) for part in parts if part).lower()


def score(row: dict, terms: list[str], require_all: bool) -> int:
    """Rank by how well the words match: every word present (when required), the words together as typed, then hits."""
    text = haystack(row)
    hits = [term for term in terms if term in text]
    if not hits or (require_all and len(hits) < len(terms)):
        return 0
    name = f"{row.get('name', '')} {row.get('path', '')} {row.get('tool', '')}".lower()
    phrase = " ".join(terms)
    return (10 if len(terms) > 1 and phrase in text else 0) + sum(3 for term in hits if term in name) + len(hits)


def import_hint(row: dict) -> str:
    if row["type"] == "skill":
        return (f"repository {row['repository']} · commit {row['commit']} · subdirectory {row.get('path') or '(root)'}")
    if row["type"] == "mcp":
        return f"MCP tool {row.get('tool')} of {row['repository']} ({row.get('server')}) at {row['commit']}"
    return f"DSH plugin of {row['repository']} at {row['commit']}"


def brief(row: dict) -> dict:
    return {
        "id": row["id"], "type": row["type"], "name": row["name"], "quality": row.get("quality"),
        "function": row.get("function"), "description": row.get("description"), "coordinates": import_hint(row),
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Search the screened medical component catalogue.")
    parser.add_argument("--query", help="words to look for in names, descriptions, functions and tags (all words count; any order)")
    parser.add_argument("--type", choices=TYPES, help="only this kind of component")
    parser.add_argument("--function", help="only entries whose function labels contain this text, e.g. 写作与报告")
    parser.add_argument("--repository", help="only entries from this owner/repository")
    parser.add_argument("--limit", type=int, default=15, help="at most this many results (default 15, max 100)")
    parser.add_argument("--show", help="print one entry in full by its id")
    parser.add_argument("--stats", action="store_true", help="counts by kind and by function")
    args = parser.parse_args(argv)

    rows = load()
    if args.show:
        found = next((row for row in rows if row["id"] == args.show), None)
        if not found:
            print(json.dumps({"error": "no entry with that id"}, ensure_ascii=False))
            return 1
        print(json.dumps({**found, "coordinates": import_hint(found)}, ensure_ascii=False, indent=2))
        return 0
    if args.stats:
        meta = json.loads((DATA.parent / "catalogue.meta.json").read_text(encoding="utf-8"))
        print(json.dumps({
            "source": meta["source"], "rule": meta["rule"], "entries": meta["entries"],
            "functions": Counter(label for row in rows for label in (row.get("function") or [])[:1]).most_common(),
        }, ensure_ascii=False, indent=2))
        return 0

    if args.type:
        rows = [row for row in rows if row["type"] == args.type]
    if args.function:
        rows = [row for row in rows if any(args.function in label for label in row.get("function") or [])]
    if args.repository:
        rows = [row for row in rows if row["repository"].lower() == args.repository.lower()]
    terms = [term for term in (args.query or "").lower().split() if term]
    if terms:
        # Every word must match; only when nothing does are entries with some of the words shown, and the result says so.
        scored = [(score(row, terms, True), row) for row in rows]
        partial = not any(value for value, _ in scored)
        if partial:
            scored = [(score(row, terms, False), row) for row in rows]
        rows = [row for value, row in sorted(scored, key=lambda pair: (-pair[0], -(pair[1].get("quality") or 0), pair[1]["id"])) if value > 0]
    else:
        partial = False
        rows = sorted(rows, key=lambda row: (-(row.get("quality") or 0), row["id"]))
    limit = max(1, min(args.limit, 100))
    print(json.dumps({"matched": len(rows), "shown": min(limit, len(rows)), **({"partial": "no entry matched every word; these match some"} if partial else {}),
                      "results": [brief(row) for row in rows[:limit]]}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
