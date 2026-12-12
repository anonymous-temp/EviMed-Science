#!/usr/bin/env python3
"""List the links and images of a Markdown report whose target file does not exist.

A report that embeds ``figures/forest_plot.png`` is delivered with a broken picture when
the engine wrote that file under its own project path and nothing copied it beside the
report. This reads every inline link and image target, skips web addresses, mail links and
in-page anchors, resolves each remaining path against the report's directory (a leading
``/`` is resolved against ``--root`` when given) and prints one JSON object:

    {"links": N, "missing": [{"line": L, "target": "..."}], "outside_root": [...]}

``outside_root`` lists targets that resolve outside ``--root`` (only when ``--root`` is
given): a link into another project's files is not part of this deliverable. Nothing is
modified and the exit code is 0; the list is a label on the report, never a condition for
delivering it. A report with no local links says ``"links": 0``, not a pass.

Standard library only (Python 3.10).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

_LINK = re.compile(r"!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
_REMOTE = re.compile(r"^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|#)")
_FENCE = re.compile(r"^\s*(```|~~~)")


def local_targets(markdown: str) -> list[tuple[int, str]]:
    found = []
    fenced = False
    for number, line in enumerate(markdown.splitlines(), start=1):
        if _FENCE.match(line):
            fenced = not fenced
            continue
        if fenced:
            continue
        for match in _LINK.finditer(line):
            target = match.group(1)
            if _REMOTE.match(target):
                continue
            found.append((number, target))
    return found


def check(report: Path, root: Path | None = None) -> dict:
    text = report.read_text(encoding="utf-8", errors="replace")
    base = report.resolve().parent
    root_resolved = root.resolve() if root else None
    missing, outside = [], []
    targets = local_targets(text)
    for number, target in targets:
        path_part = unquote(re.split(r"[?#]", target, maxsplit=1)[0])
        if not path_part:
            continue
        if path_part.startswith("/") and root_resolved is not None:
            resolved = (root_resolved / path_part.lstrip("/")).resolve()
        else:
            resolved = (base / path_part).resolve()
        if root_resolved is not None and root_resolved not in (resolved, *resolved.parents):
            outside.append({"line": number, "target": target})
        elif not resolved.exists():
            missing.append({"line": number, "target": target})
    result = {"links": len(targets), "missing": missing}
    if root_resolved is not None:
        result["outside_root"] = outside
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("report")
    parser.add_argument("--root")
    args = parser.parse_args(argv)
    try:
        result = check(Path(args.report), Path(args.root) if args.root else None)
    except OSError as error:
        result = {"checked": False, "reason": f"the report could not be read: {error}", "links": 0, "missing": []}
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
