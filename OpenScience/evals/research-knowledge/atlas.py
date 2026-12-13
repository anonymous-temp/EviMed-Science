"""Write per-tool JSON and Markdown atlases from condensed knowledge objects."""

import argparse
import html
from pathlib import Path
import re
import sys

from extract import TOOLS, json_line, read_rows
from knowledge import KINDS, PMCID, replace_bytes, replace_lines

TOP_ISSUES = 10


def plain(text):
    text = html.escape(" ".join(text.split()), quote=False)
    return re.sub(r"([\\*_~\[\]\x60])", r"\\\1", text)


def counted(items):
    return "; ".join(f'{plain(item.get("summary", item["text"]))} ({item["support"]})'
                     for item in items)


def exemplars(obj):
    quotes = []
    for source in obj["evidence"][:3]:
        pmcid = source["pmcid"]
        if not PMCID.fullmatch(pmcid):
            raise ValueError("invalid_pmcid")
        quotes.append(f'“{plain(source["quote"])}” ['
                      f'{pmcid}](https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/)')
    return " · ".join(quotes)


def object_line(obj):
    first, last = obj["years"]
    years = "year unknown" if first is None else str(first) if first == last else f"{first}–{last}"
    designs = ", ".join(f"{plain(name)} {count}" for name, count in obj["designs"].items())
    details = [f'**{plain(obj["name"])}** — {obj["support"]} families, {years} ({designs})']
    if obj["unidentified_reports"]:
        details.append(f'{obj["unidentified_reports"]} reports with unknown family')
    if obj.get("summary"):
        details.append(plain(obj["summary"]))
    if obj["kind"] == "method":
        details.append("Purposes: " + counted(obj["purposes"]))
        if obj["conditions"]:
            details.append("Conditions: " + counted(obj["conditions"]))
    details.append(exemplars(obj))
    return "- " + ". ".join(details)


def markdown(tool, groups):
    if not any(groups.values()):
        yield f"# {tool} — no knowledge objects\n"
        return
    yield f"# {tool}\n"
    yield "\nSuggested use from article cards only. Family counts cover all reports across tools.\n"
    headings = {"method": "Methods", "pitfall": "Pitfalls and limitations (up to 10)",
                "problem": "Open problems (up to 10)"}
    for kind, heading in headings.items():
        if groups[kind]:
            yield f"\n## {heading}\n\n"
            selected = groups[kind] if kind == "method" else groups[kind][:TOP_ISSUES]
            for obj in selected:
                yield object_line(obj) + "\n"


def atlas(objects_path, out):
    groups = {tool: {kind: [] for kind in KINDS} for tool in TOOLS}
    total = 0
    for obj in read_rows(objects_path):
        total += 1
        if obj["kind"] == "problem":
            obj = obj.get("atlas_problem", obj)
            if all(e["background"] is True for e in obj["evidence"]):
                continue
        for tool in obj["suggested_tools"]:
            groups[tool][obj["kind"]].append(obj)
    if not total:
        raise ValueError("zero_objects")
    for tool, by_kind in groups.items():
        for items in by_kind.values():
            items.sort(key=lambda obj: (-obj["support"], obj["name"].casefold(), obj["id"]))
        replace_lines(out / "atlas" / f"{tool}.json", [{"suggested_for": tool, **by_kind}])
        replace_bytes(out / "atlas" / f"{tool}.md", (line.encode() for line in markdown(tool, by_kind)))
    return {"objects": total, "tools": len(groups), "tools_with_objects": sum(
        any(by_kind.values()) for by_kind in groups.values())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--objects", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = atlas(args.objects, args.out)
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(str(error) if str(error) == "zero_objects" else "invalid_atlas_input", file=sys.stderr)
        return 2
    print(json_line(result).decode().rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
