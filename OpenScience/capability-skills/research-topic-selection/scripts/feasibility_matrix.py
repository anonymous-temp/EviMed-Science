#!/usr/bin/env python3
"""Which proposed questions the confirmed data can answer: keep, drop or conditional.

The model lists, per question (and per component of a question), the fields its
estimand requires; the data audit says which fields are confirmed present and
which are confirmed absent. Whether a question survives is then a set
operation, so code decides it and the decision is reproducible from the
inventory:

* every required field confirmed            -> ``keep``;
* a required field missing                  -> ``conditional`` when every missing
  field is unchecked or marked obtainable, else ``drop`` (a confirmed shortfall
  that cannot be obtained);
* no required field listed                  -> ``unassessed`` (a question with no
  stated requirement was not checked, so it is never kept by default).

A missing field removes only the questions and components that need it. A question
with components stays ``keep`` while its base requirement and at least one
component are met; each component carries its own decision. Nothing is
substituted: a coarser stand-in for a missing field is not a confirmed field.

Input (JSON)::

    {"questions": [{"id": "Q1", "requires": ["attendance.patient_id", ...],
                    "obtainable": ["dispatch.event_log"],
                    "components": [{"id": "rule_b", "requires": ["reschedule_flag"]}]}],
     "inventory": {"confirmed": [...], "absent": [...]}}

Fields are compared case-insensitively with whitespace collapsed. A field in
neither list is *unchecked*, which is not the same as absent.

    python3 feasibility_matrix.py --input matrix.json [--output feasibility-matrix.json] [--markdown]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

KEEP, DROP, CONDITIONAL, UNASSESSED = "keep", "drop", "conditional", "unassessed"
DECISIONS = (KEEP, CONDITIONAL, DROP, UNASSESSED)


def normalize(field: Any) -> str:
    return " ".join(str(field).split()).casefold()


def _fields(values: Any) -> list[str]:
    """Distinct normalized fields in first-seen order; blanks are not fields."""
    seen: dict[str, None] = {}
    for value in values or []:
        key = normalize(value)
        if key:
            seen.setdefault(key)
    return list(seen)


def decide(requires: list[str], confirmed: set[str], absent: set[str], obtainable: set[str]) -> dict[str, Any]:
    """The decision for one requirement list, with the fields behind it."""
    if not requires:
        return {
            "decision": UNASSESSED, "missing": [], "confirmed_absent": [], "unchecked": [],
            "reason": "no required field was listed, so the question was not checked against the data",
        }
    missing = [field for field in requires if field not in confirmed]
    if not missing:
        return {"decision": KEEP, "missing": [], "confirmed_absent": [], "unchecked": [], "reason": "every required field is confirmed"}
    shortfalls = [field for field in missing if field in absent]
    unchecked = [field for field in missing if field not in absent]
    unobtainable = [field for field in shortfalls if field not in obtainable]
    if unobtainable:
        decision, reason = DROP, "a required field is confirmed absent and is not marked obtainable: " + ", ".join(unobtainable)
    elif shortfalls:
        decision, reason = CONDITIONAL, "conditional on obtaining: " + ", ".join(shortfalls)
        if unchecked:
            reason += "; and on confirming: " + ", ".join(unchecked)
    else:
        decision, reason = CONDITIONAL, "conditional on confirming: " + ", ".join(unchecked)
    return {
        "decision": decision, "missing": missing, "confirmed_absent": shortfalls, "unchecked": unchecked, "reason": reason,
    }


def assess(spec: dict[str, Any]) -> dict[str, Any]:
    """Decide every question of ``spec`` against its inventory."""
    inventory = spec.get("inventory") or {}
    confirmed = set(_fields(inventory.get("confirmed")))
    absent = set(_fields(inventory.get("absent"))) - confirmed  # a field both confirmed and absent is not absent
    results = []
    for question in spec.get("questions") or []:
        obtainable = set(_fields(question.get("obtainable")))
        base = decide(_fields(question.get("requires")), confirmed, absent, obtainable)
        components = [
            {"id": str(component.get("id", "")), **decide(_fields(component.get("requires")), confirmed, absent, obtainable)}
            for component in question.get("components") or []
        ]
        entry: dict[str, Any] = {"id": str(question.get("id", "")), **base}
        # A component that lists nothing inherits the question's own requirement: it adds no field of
        # its own, so it can neither rescue nor sink the question.
        for component in components:
            if component["decision"] == UNASSESSED and base["decision"] != UNASSESSED:
                component.update(base)
        if components:
            entry["components"] = components
            ranks = {DROP: 1, CONDITIONAL: 2, KEEP: 3}
            names = {rank: name for name, rank in ranks.items()}
            best = max((ranks[c["decision"]] for c in components if c["decision"] in ranks), default=None)
            if best is not None:
                # What the question can answer is bounded by its own requirement and by the best of its
                # components; both only improve as fields are confirmed, so the decision does too.
                own = ranks.get(entry["decision"])
                final = best if own is None else min(own, best)
                if names[final] != entry["decision"]:
                    entry["reason"] = (
                        "decided by its components: " + ", ".join(f"{c['id']}={c['decision']}" for c in components)
                    )
                    entry["decision"] = names[final]
                    entry["missing"] = sorted({m for c in components for m in c["missing"]} | set(entry["missing"]))
                    entry["confirmed_absent"] = sorted({m for c in components for m in c["confirmed_absent"]} | set(entry["confirmed_absent"]))
                    entry["unchecked"] = sorted({m for c in components for m in c["unchecked"]} | set(entry["unchecked"]))
                elif entry["decision"] == KEEP and any(c["decision"] != KEEP for c in components):
                    entry["reason"] = "kept without: " + ", ".join(c["id"] for c in components if c["decision"] != KEEP)
        results.append(entry)
    summary = {name: sum(1 for item in results if item["decision"] == name) for name in DECISIONS}
    return {"questions": results, "summary": summary, "inventory": {"confirmed": sorted(confirmed), "absent": sorted(absent)}}


def to_markdown(result: dict[str, Any]) -> str:
    rows = ["| Question | Decision | Missing (confirmed absent / unchecked) | Why |", "|---|---|---|---|"]
    for item in result["questions"]:
        missing = f"{', '.join(item['confirmed_absent']) or '-'} / {', '.join(item['unchecked']) or '-'}"
        rows.append(f"| {item['id']} | {item['decision']} | {missing} | {item['reason']} |")
        for component in item.get("components", []):
            missing = f"{', '.join(component['confirmed_absent']) or '-'} / {', '.join(component['unchecked']) or '-'}"
            rows.append(f"| ↳ {component['id']} | {component['decision']} | {missing} | {component['reason']} |")
    return "\n".join(rows) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--markdown", action="store_true", help="print a table instead of JSON")
    args = parser.parse_args(argv)
    try:
        spec = json.loads(args.input.read_text(encoding="utf-8"))
        if not isinstance(spec, dict) or not isinstance(spec.get("questions"), list):
            raise ValueError("the input must be an object with a 'questions' array")
        result = assess(spec)
    except (OSError, ValueError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        return 2
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        args.output.write_text(text + "\n", encoding="utf-8")
    print(to_markdown(result) if args.markdown else text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
