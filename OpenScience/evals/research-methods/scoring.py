"""Deterministic scores for the research-methods acceptance cases.

Each score returns None for its rate when it has no case to measure: zero cases are
reported as unmeasured, never as a pass.

    python scoring.py references <deliverable-dir>
    python scoring.py flaws <judgements.json>
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

SKILLS = Path(__file__).resolve().parents[2] / "capability-skills"
sys.path.insert(0, str(SKILLS / "research-topic-selection" / "scripts"))
from evidence_floor import citations_in, works_in  # noqa: E402

REPORT = "research-topic-report.md"
RECORDS = "evidence-records.json"
#: Record fields that hold text the platform read; a record with none of them is an identifier only.
TEXT_FIELDS = ("abstract", "abstract_zh", "excerpt", "passage", "fulltext")


def _record_ids(record: dict) -> set[str]:
    parts = [str(record.get("id", ""))]
    if record.get("pmid"):
        parts.append(f"PMID {record['pmid']}")
    if record.get("doi"):
        parts.append(str(record["doi"]))
    return citations_in("\n".join(parts)) | ({str(record["id"]).lower()} if record.get("id") else set())


def reference_preservation(deliverable: Path) -> dict:
    """Share of works the report cites that have a record with readable text in the package."""
    report = (deliverable / REPORT).read_text(encoding="utf-8") if (deliverable / REPORT).is_file() else ""
    try:
        records = json.loads((deliverable / RECORDS).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        records = []
    readable: set[str] = set()
    for record in records if isinstance(records, list) else []:
        if isinstance(record, dict) and any(isinstance(record.get(f), str) and record[f].strip() for f in TEXT_FIELDS):
            readable |= _record_ids(record)
    cited = works_in(report)
    kept = [work for work in cited if work & readable]
    return {"cited": len(cited), "preserved": len(kept), "share": (len(kept) / len(cited)) if cited else None,
            "missing": sorted(min(work) for work in cited if not work & readable)}


def planted_flaw_score(judgements: list[dict]) -> dict:
    """Recall of planted flaws on defect manuscripts and false flags on their flaw-free controls.

    Each judgement is one blind reading: {"caseId", "role": "counterexample"|"control",
    "planted": [flaw ids], "found": [flaw ids the judge saw reported as present]}.
    """
    planted = found = 0
    control_flags = controls = 0
    for item in judgements:
        if item["role"] == "counterexample":
            planted += len(item["planted"])
            found += len(set(item["found"]) & set(item["planted"]))
        elif item["role"] == "control":
            controls += 1
            control_flags += len(item["found"])
    return {"plantedFlaws": planted, "recall": (found / planted) if planted else None,
            "controls": controls, "falseFlagsPerControl": (control_flags / controls) if controls else None}


def main(argv: list[str]) -> int:
    if len(argv) != 3 or argv[1] not in {"references", "flaws"}:
        print(__doc__)
        return 2
    path = Path(argv[2])
    result = reference_preservation(path) if argv[1] == "references" else planted_flaw_score(json.loads(path.read_text(encoding="utf-8")))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
