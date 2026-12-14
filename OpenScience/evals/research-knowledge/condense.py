"""Condense verified paper cards into family-counted, evidence-linked knowledge objects."""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
import sys

from article import build_article, parse_article
from families import load_families, verified_xml
from extract import json_line, short_string, strict_json
from knowledge import (by_support, card_items, evidence, lexical, numbers_supported, problem_key,
                       records, replace_lines, stable_id, suggestions, year_of)


@dataclass(frozen=True, slots=True)
class Occurrence:
    row: dict
    item: dict
    name: str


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


def checked_summary(entries, aliases, kind, names):
    for name in names:
        summary = aliases.get("summaries", {}).get(kind, {}).get(name)
        if short_string(summary, 400) and numbers_supported(summary, (entry.item["quote"] for entry in entries)):
            return summary
    return None


def name_order(names):
    return sorted(set(names), key=lambda name: (name.casefold(), name))


def knowledge_object(kind, key, entries, aliases):
    names = name_order(entry.name for entry in entries)
    rows = {entry.row["pmcid"]: entry.row for entry in entries}.values()
    families = {row["family"] for row in rows if row["family"]}
    years = [year for row in rows if (year := year_of(row)) is not None]
    designs = defaultdict(set)
    for row in rows:
        design_families = designs[row["card"]["design"] or "unknown"]
        if row["family"]:
            design_families.add(row["family"])
    result = dict(
        id=stable_id(kind, key), kind=kind, name=names[0],
        suggested_tools=Counter(t["tool"] for row in rows for t in suggestions(row["card"])),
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
    else:
        result["variants"] = name_order(entry.item["statement"] for entry in entries)
    if kind != "problem":
        summary = checked_summary(entries, aliases, kind, names)
        if summary:
            result["summary"] = summary
    if kind == "problem":
        # A mixed cluster can have only background exemplars in the first eight.
        # Count atlas support and hints again using only the eligible reports.
        eligible = [entry for entry in entries if entry.item.get("background") is not True]
        if eligible and len(eligible) != len(entries):
            result["atlas_problem"] = knowledge_object(kind, key, eligible, aliases)
    return result


def objects(rows, aliases):
    buckets = defaultdict(list)
    source_names = defaultdict(set)
    if aliases:
        for kind, raw, _, _ in card_items(rows):
            if kind != "problem":
                source_names[kind].add(raw)
    resolved = {}
    for kind, raw_names in source_names.items():
        valid = {raw: target for raw, target in aliases.get(kind, {}).items()
                 if raw in raw_names and isinstance(target, str) and target in raw_names}
        resolved[kind] = {**{name: name for name in valid.values()}, **valid}
    ordinals = Counter()
    for kind, raw, row, item in card_items(rows):
        target = resolved.get(kind, {}).get(raw)
        if kind == "problem":
            ordinal = ordinals[row["pmcid"]]
            ordinals[row["pmcid"]] = ordinal + 1
            key = problem_key(raw, row, item, ordinal)
        else:
            key = target if target is not None else lexical(raw)
        buckets[kind, key].append(Occurrence(row, item, target or raw))
    for bucket in sorted(buckets):
        yield knowledge_object(*bucket, buckets[bucket], aliases)


def _find_nearest(text, quote, target):
    pos = text.find(quote)
    if pos == -1:
        return None
    best = pos
    while (pos := text.find(quote, pos + 1)) != -1:
        if abs(pos - target) < abs(best - target):
            best = pos
    return best, best + len(quote)


def locate(row, archive):
    xml = verified_xml(archive, row["pmcid"], row["sha"])
    article = build_article(xml)
    has_revised_blocks = None
    for _, _, _, item in card_items([row]):
        start, end = item["quote_start"], item["quote_end"]
        quote = item["quote"]
        if article.full_text[start:end] != quote:
            if has_revised_blocks is None:
                root = parse_article(xml)
                has_revised_blocks = (root.find(".//alternatives") is not None or
                                      root.find(".//boxed-text") is not None)
            if not has_revised_blocks:
                raise ValueError("archive_quote_mismatch")
            relocated = _find_nearest(article.full_text, quote, start)
            if relocated is None:
                item["background"] = None
                continue
            start, end = relocated
        spans = [s for s in article.full_sections if start < s.end and end > s.start]
        item["card_section"] = item.get("section")
        item["section"] = " / ".join(f"{s.id} {s.title}" for s in spans)
        item["background"] = any(s.background for s in spans)


def condense(cards, out, aliases_path=None, families=None, archive=None):
    rows = records(cards)
    if families is not None:
        mapping = load_families(families, {row["pmcid"]: row for row in rows})
        for row in rows:
            row["family"] = mapping[row["pmcid"]]
    if archive is not None:
        for row in rows:
            locate(row, archive)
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
    parser.add_argument("--aliases", dest="aliases_path", type=Path)
    parser.add_argument("--families", type=Path)
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    try:
        result = condense(**vars(args))
    except (ValueError, OSError, KeyError, TypeError, AttributeError) as error:
        print(str(error) if str(error) == "zero_cards" else "invalid_condense_input", file=sys.stderr)
        return 2
    print(json_line(result).decode().rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
