#!/usr/bin/env python3
"""How much of a bibliometric corpus holds each concept of its query, counted from the records.

A report that says what a corpus is about must say it from the records, not from the query: a query that
asks for a drug in the title and a condition anywhere in title or abstract returns records that hold the
condition only in the abstract (a corpus called "obesity" was 52% obesity titles). Each concept is a label and
the terms that stand for it; a record holds the concept when its title contains one of the terms, compared
case-insensitively as plain text. The output is what the report states, with its definition.

    python corpus_composition.py --records data/cleaned_records.csv \
        --concept "drug=semaglutide|liraglutide|tirzepatide" --concept "weight=obesity|overweight|weight"
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path


def holds(title: str, terms: list[str]) -> bool:
    folded = title.casefold()
    return any(term.casefold() in folded for term in terms)


def composition(titles: list[str], concepts: dict[str, list[str]]) -> dict:
    """Counts of titles holding each concept, all of them, and none of them; shares are of every record."""
    total = len(titles)
    flags = [{label: holds(title, terms) for label, terms in concepts.items()} for title in titles]

    def entry(count: int) -> dict:
        return {"records": count, "share": (count / total) if total else None}

    return {
        "records": total,
        "field": "title",
        "matching": "case-insensitive plain-text containment of any listed term in the record's title",
        "concepts": [{"label": label, "terms": terms, **entry(sum(row[label] for row in flags))} for label, terms in concepts.items()],
        "allConcepts": entry(sum(all(row.values()) for row in flags)) if concepts else None,
        "noConcept": entry(sum(not any(row.values()) for row in flags)) if concepts else None,
    }


def read_titles(path: Path, column: str = "title") -> list[str]:
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if column not in (reader.fieldnames or []):
            raise SystemExit(f"{path} has no {column!r} column; its columns are {reader.fieldnames}")
        return [(row.get(column) or "") for row in reader]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--records", required=True, type=Path)
    parser.add_argument("--concept", action="append", default=[], help="LABEL=term|term|...")
    args = parser.parse_args()
    concepts: dict[str, list[str]] = {}
    for item in args.concept:
        label, _, terms = item.partition("=")
        listed = [term.strip() for term in terms.split("|") if term.strip()]
        if not label.strip() or not listed:
            raise SystemExit(f"--concept needs LABEL=term|term, got {item!r}")
        concepts[label.strip()] = listed
    print(json.dumps(composition(read_titles(args.records), concepts), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
