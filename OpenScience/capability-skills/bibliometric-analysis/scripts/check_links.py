#!/usr/bin/env python3
"""Which files a Markdown document links to that are not in the deliverable.

A report that embeds `figures/trend.png` or links `tables/years.csv` is only as good as the file being
there: a link to a path that exists only in the engine's working directory is a broken image in the
reader's copy. This lists every local link and image target of a document and whether it resolves
(relative to the document, never outside the deliverable directory). It reports and never fails the delivery.

    python check_links.py --document bibliometric-analysis-report.md [--root <deliverable directory>]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

# [text](target) and ![alt](target); a target may carry a title after whitespace and may be <angle-bracketed>.
LINK = re.compile(r"!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+[\"'][^)]*[\"'])?\s*\)")
EXTERNAL = re.compile(r"^(?:[a-z][a-z0-9+.-]*:|//|#|mailto:)", re.I)
FENCE = re.compile(r"^\s*(```|~~~)")


def local_targets(markdown: str) -> list[str]:
    """Local link targets in document order, without fragments or queries; fenced code is not read."""
    targets: list[str] = []
    fenced = False
    for line in markdown.splitlines():
        if FENCE.match(line):
            fenced = not fenced
            continue
        if fenced:
            continue
        for target in LINK.findall(line):
            if EXTERNAL.match(target):
                continue
            cleaned = unquote(re.split(r"[#?]", target, maxsplit=1)[0])
            if cleaned:
                targets.append(cleaned)
    return targets


def check(document: Path, root: Path) -> dict:
    root = root.resolve()
    resolved, missing, outside = [], [], []
    for target in dict.fromkeys(local_targets(document.read_text(encoding="utf-8"))):
        path = (document.parent / target).resolve()
        if root != path and root not in path.parents:
            outside.append(target)
        elif path.is_file():
            resolved.append(target)
        else:
            missing.append(target)
    return {"document": document.name, "links": len(resolved) + len(missing) + len(outside),
            "resolved": resolved, "missing": missing, "outsideDeliverable": outside}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--document", required=True, type=Path)
    parser.add_argument("--root", type=Path, help="the deliverable directory (default: the document's directory)")
    args = parser.parse_args()
    print(json.dumps(check(args.document, args.root or args.document.parent), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
