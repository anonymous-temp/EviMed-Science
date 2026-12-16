"""Report-level source text coverage shared by the topic preflight and the offline lab.

A populated source-text field is observable. Whether it supports a claim needs
an independent reading. Bibliographic identifiers, URLs and AI summaries alone
cannot establish that the source text was retained.
"""
from __future__ import annotations

import json
from pathlib import Path

from evidence_floor import citations_in, works_in


REPORT = "research-topic-report.md"
RECORDS = "evidence-records.json"
TEXT_FIELDS = ("abstract", "abstract_zh", "excerpt", "passage", "fulltext")


def _record_ids(record: dict) -> set[str]:
    parts = [str(record.get("id", ""))]
    if record.get("pmid"):
        parts.append(f"PMID {record['pmid']}")
    if record.get("doi"):
        parts.append(str(record["doi"]))
    if record.get("pmcid"):
        parts.append(str(record["pmcid"]))
    return citations_in("\n".join(parts)) | ({str(record["id"]).lower()} if record.get("id") else set())


def source_coverage(report: str, path: Path) -> dict:
    """Partition the report's identified works. A failed read leaves coverage unmeasured."""
    works = works_in(report)
    registered, readable = set(), set()
    try:
        records = json.loads(path.read_text(encoding="utf-8")) if path.is_file() and not path.is_symlink() else None
    except (OSError, ValueError, RecursionError):
        records = None
    if not isinstance(records, list) or any(not isinstance(row, dict) for row in records):
        return {"status": "unreadable", "cited": len(works), "preserved": None, "share": None,
                "metadataOnly": None, "unmatched": None, "missing": None}
    for row in records:
        identifiers = _record_ids(row)
        registered.update(identifiers)
        if any(isinstance(row.get(key), str) and row[key].strip() for key in TEXT_FIELDS):
            readable.update(identifiers)
    missing = [work for work in works if not work & readable]
    kept = len(works) - len(missing)
    metadata = sum(bool(work & registered) for work in missing)
    return {"status": "measured" if works else "no-identifiable-citations", "cited": len(works),
            "preserved": kept, "share": kept / len(works) if works else None,
            "metadataOnly": metadata, "unmatched": len(missing) - metadata,
            "missing": sorted(min(work) for work in missing)}
