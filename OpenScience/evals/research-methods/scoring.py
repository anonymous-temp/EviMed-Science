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
from topic_coverage import REPORT, RECORDS, source_coverage  # noqa: E402


def reference_preservation(deliverable: Path) -> dict:
    """Coverage from the same reader that inspects the delivered package."""
    path = deliverable / REPORT
    return source_coverage(path.read_text(encoding="utf-8") if path.is_file() and not path.is_symlink() else "",
                           deliverable / RECORDS)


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
