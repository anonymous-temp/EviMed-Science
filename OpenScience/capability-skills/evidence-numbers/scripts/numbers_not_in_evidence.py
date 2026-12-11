#!/usr/bin/env python3
"""List the numbers a report states that no evidence file carries.

The report's numbers are compared, as numbers, with every number in the evidence
files (the evidence table, the snapshot, anything else passed with --evidence): a
sum of two table cells, a rate generalised from one arm or a number copied wrong
is listed. The result is an advisory label for the revision notes, never a
condition for delivery.

Numbers are a closed format, so this is a format check and not a reading of the
prose. Not listed: citation numbers in square brackets, claim markers (HTML
comments), link targets, a number written inside an identifier (PMID12345,
NCT0123, a DOI), the number opening a heading or list item, and integers below
``--min-integer`` (default 11), which are mostly ordinals and counts of listed
items. ``1,234`` and ``1234``, ``0.50`` and ``0.5`` are the same number.

When the evidence files hold no number the result says nothing was checked; it
never reports an empty list as a pass.

Standard library only (Python 3.10).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

_NUMBER = re.compile(r"(?<![\w.])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?")
_PLAIN = re.compile(r"(?<![\w.])\d+(?:\.\d+)?")
_CITATION = re.compile(r"\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]")
_COMMENT = re.compile(r"<!--.*?-->", re.S)
_LINK_TARGET = re.compile(r"\]\([^)]*\)")
_URL = re.compile(r"https?://\S+")
_LINE_OPENER = re.compile(r"^\s*(?:#{1,6}\s+)?(?:\d+(?:\.\d+)*[.)]\s+|\d+(?:\.\d+)*\s+)")


def canonical(token: str) -> str:
    """The number's canonical text: thousands separators and trailing zeros dropped."""
    text = token.replace(",", "")
    try:
        return format(Decimal(text).normalize(), "f")
    except InvalidOperation:
        return text


def numbers_in(text: str) -> set[str]:
    """Every number an evidence text carries. A comma is a thousands separator in one reading and a
    field separator in the other (a CSV row ``a,254,123``), so both readings are admitted."""
    return ({canonical(match.group()) for match in _NUMBER.finditer(text)}
            | {canonical(match.group()) for match in _PLAIN.finditer(text)})


def _strip_report_noise(line: str) -> str:
    line = _COMMENT.sub(" ", line)
    line = _LINK_TARGET.sub("] ", line)
    line = _URL.sub(" ", line)
    line = _CITATION.sub(" ", line)
    return _LINE_OPENER.sub("", line, count=1)


def report_numbers(report_text: str, min_integer: int) -> list[dict]:
    found = []
    in_comment = False
    for number, raw in enumerate(report_text.splitlines(), start=1):
        line = raw
        # A comment may span lines; blank its lines whole.
        if in_comment:
            if "-->" in line:
                line = line.split("-->", 1)[1]
                in_comment = False
            else:
                continue
        if "<!--" in line and "-->" not in line.split("<!--", 1)[1]:
            line = line.split("<!--", 1)[0]
            in_comment = True
        cleaned = _strip_report_noise(line)
        for match in _NUMBER.finditer(cleaned):
            token = match.group()
            text = token.replace(",", "")
            if "." not in text and int(text) < min_integer:
                continue
            found.append({"value": canonical(token), "shown": token, "line": number, "context": raw.strip()[:160]})
    return found


def compare(report_text: str, evidence_texts: list[str], min_integer: int = 11) -> dict:
    evidence: set[str] = set()
    for text in evidence_texts:
        evidence |= numbers_in(text)
    if not evidence:
        return {"checked": False, "reason": "the evidence files hold no numbers, so nothing could be compared", "not_in_evidence": []}
    seen: set[str] = set()
    missing = []
    checked = 0
    for item in report_numbers(report_text, min_integer):
        checked += 1
        if item["value"] in evidence or item["value"] in seen:
            continue
        seen.add(item["value"])
        missing.append(item)
    return {"checked": True, "numbers_checked": checked, "evidence_numbers": len(evidence), "not_in_evidence": missing}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--report", required=True)
    parser.add_argument("--evidence", action="append", required=True)
    parser.add_argument("--min-integer", type=int, default=11)
    args = parser.parse_args(argv)
    texts = []
    unreadable = []
    for path in args.evidence:
        try:
            texts.append(Path(path).read_text(encoding="utf-8", errors="replace"))
        except OSError as error:
            unreadable.append({"path": path, "error": str(error)})
    try:
        report = Path(args.report).read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        json.dump({"checked": False, "reason": f"the report could not be read: {error}", "not_in_evidence": []}, sys.stdout, ensure_ascii=False)
        sys.stdout.write("\n")
        return 0
    result = compare(report, texts, args.min_integer)
    if unreadable:
        result["unreadable_evidence"] = unreadable
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
