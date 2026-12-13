"""Condense verified paper cards into family-counted, evidence-linked knowledge objects."""

import argparse
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
import sys

from extract import json_line, short_string, strict_json
from knowledge import (by_support, card_items, evidence, lexical, numbers_supported, records,
                       replace_lines, stable_id, tool_key, year_of)


@dataclass(frozen=True, slots=True)
class Occurrence:
    row: dict
    item: dict
    name: str
    cluster: str


def alias_map(aliases, kind, tool):
    if kind == "method":
        return aliases.get(tool, {})
    return aliases.get(kind, {}).get(tool_key(tool), {})


def canonical_summary(aliases, kind, tool, name):
    return aliases.get("summaries", {}).get(kind, {}).get(tool_key(tool), {}).get(name)


def candidates_for(entries, limit=8):
    # Preserve one row per exact quote and source. Each round favors unseen family,
    # then unseen journal and year, then deterministic source order.
    candidates = {}
    for entry in entries:
        row, item = entry.row, entry.item
        source = evidence(row, item)
        candidates[(row["pmcid"], item["quote"], item.get("section") or "")] = (row["family"], source)
    seen_family, seen_journal, seen_year = set(), set(), set()
    selected = []
    while candidates and len(selected) < limit:
        def rank(key):
            family, source = candidates[key]
            journal = source["journal"]
            year = source["year"]
            return (-int(bool(family) and family not in seen_family),
                    -(int(bool(journal) and journal not in seen_journal) +
                      int(year is not None and year not in seen_year)), key)

        family, source = candidates.pop(min(candidates, key=rank))
        seen_family.add(family)
        seen_journal.add(source["journal"])
        seen_year.add(source["year"])
        selected.append(source)
    return selected


def source_counts(entries, field):
    groups = defaultdict(set)
    for entry in entries:
        row, item = entry.row, entry.item
        value = item[field]
        if value.strip():
            families = groups[value]
            if row["family"]:
                families.add(row["family"])
    return by_support(groups)


def checked_summary(entries, aliases, kind, tool, names):
    for name in names:
        summary = canonical_summary(aliases, kind, tool, name)
        if short_string(summary, 400) and numbers_supported(summary, (entry.item["quote"] for entry in entries)):
            return summary
    return None


def name_order(names):
    return sorted(set(names), key=lambda name: (name.casefold(), name))


def knowledge_object(kind, tool, key, entries, aliases, names):
    names = name_order(names)
    rows = {entry.row["pmcid"]: entry.row for entry in entries}.values()
    families = {row["family"] for row in rows if row["family"]}
    years = [year for row in rows if (year := year_of(row)) is not None]
    designs = defaultdict(set)
    for row in rows:
        design_families = designs[row["card"]["design"] or "unknown"]
        if row["family"]:
            design_families.add(row["family"])
    result = dict(
        id=stable_id(kind, tool, key), kind=kind, tool=tool, name=names[0],
        support=len(families), unidentified_reports=sum(not row["family"] for row in rows),
        designs={design: len(found) for design, found in sorted(designs.items())},
        journals=sorted({row["journal"] for row in rows if row["journal"]}),
        years=[min(years), max(years)] if years else [None, None],
        topics=sorted({topic for row in rows for topic in row["card"]["topics"]}),
        evidence=candidates_for(entries),
    )
    if kind == "method":
        result.update(purposes=source_counts(entries, "purpose"),
                      conditions=source_counts(entries, "conditions"),
                      variants=name_order(entry.item["name"] for entry in entries))
    if kind == "pitfall":
        result["variants"] = name_order(entry.item["statement"] for entry in entries)
    if kind == "problem":
        statements = defaultdict(list)
        for entry in entries:
            statements[entry.cluster].append(entry)
        result["statements"] = []
        for group in statements.values():
            canonical = name_order(entry.name for entry in group)
            supported = {entry.row["family"] for entry in group if entry.row["family"]}
            statement = {"text": canonical[0], "support": len(supported),
                         "variants": name_order(entry.item["statement"] for entry in group)}
            summary = checked_summary(group, aliases, kind, tool, canonical)
            if summary:
                statement["summary"] = summary
            result["statements"].append(statement)
        result["statements"].sort(key=lambda statement: (-statement["support"], statement["text"]))
    else:
        summary = checked_summary(entries, aliases, kind, tool, names)
        if summary:
            result["summary"] = summary
    return result


def objects(rows, aliases):
    buckets = defaultdict(list)
    names = defaultdict(set)
    source_names = defaultdict(set)
    if aliases:
        for kind, tool, raw, _, _ in card_items(rows):
            source_names[kind, tool].add(raw)
    resolved = {}
    for (kind, tool), raw_names in source_names.items():
        valid = {raw: target for raw, target in alias_map(aliases, kind, tool).items()
                 if raw in raw_names and isinstance(target, str) and target in raw_names}
        roots = set(valid.values())
        resolved[kind, tool] = {**{name: name for name in roots}, **valid}
    for kind, tool, raw, row, item in card_items(rows):
        target = resolved.get((kind, tool), {}).get(raw)
        if target is not None:
            entry = Occurrence(row, item, target, target)
        else:
            entry = Occurrence(row, item, raw, lexical(raw))
        if kind == "problem":
            topics = row["card"]["topics"]
            groups = [(lexical(topic), topic) for topic in topics] or [(None, "Unspecified topic")]
        else:
            groups = [(entry.cluster, entry.name)]
        for key, name in groups:
            bucket = (kind, tool, key)
            names[bucket].add(name)
            buckets[bucket].append(entry)
    for bucket in sorted(buckets, key=lambda value: (value[0], value[1] or "", value[2] or "")):
        yield knowledge_object(*bucket, buckets[bucket], aliases, names[bucket])


def condense(cards, out, aliases_path=None):
    rows = records(cards)
    aliases = strict_json(aliases_path.read_bytes()) if aliases_path is not None else {}
    count = 0

    def counted_objects():
        nonlocal count
        for obj in objects(rows, aliases):
            count += 1
            yield obj

    replace_lines(out / "objects.jsonl", counted_objects())
    return {"cards": len(rows), "objects": count}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cards", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--aliases", type=Path)
    args = parser.parse_args()
    try:
        result = condense(args.cards, args.out, args.aliases)
    except (ValueError, OSError, KeyError, TypeError, AttributeError) as error:
        print(str(error) if str(error) == "zero_cards" else "invalid_condense_input", file=sys.stderr)
        return 2
    print(json_line(result).decode().rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
