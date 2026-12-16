"""Offline review of open answers. Readers judge meaning, code checks evidence and denominators.

Only synthetic or public development material belongs in a review packet.
Control identities, reference values and assignments stay with the controller.
"""
from __future__ import annotations

from collections import Counter
from hashlib import sha256
import json

from paired import check, unique_keys, digest, encode


def _indexed(rows):
    check(isinstance(rows, list) and rows, "empty-review")
    check(all(isinstance(r, dict) and isinstance(r.get("id"), str) and r["id"].strip()
              for r in rows), "bad-review-id")
    result = {r["id"]: r for r in rows}
    check(len(result) == len(rows), "duplicate-review-id")
    return result


def _text(s):
    return isinstance(s, str) and bool(s.strip())


def _marked(item, assessment, severity):
    """A literal locator makes a judgment checkable. It cannot determine support."""
    expected = item["applicable"]
    check(isinstance(expected, list) and all(isinstance(k, str) and k in severity for k in expected)
          and len(set(expected)) == len(expected), "unknown-criterion")
    check(_text(item.get("answer")), "empty-answer")
    check(set(assessment) == {"id", "met", "notMet", "cannotJudge"}, "bad-mark-shape")
    marks, void, evidence = {}, [], {}
    direction = None
    for group in ("met", "notMet", "cannotJudge"):
        check(isinstance(assessment[group], dict), "bad-mark-group")
        for key, detail in assessment[group].items():
            keys = key.split() if group == "met" else [key]
            check(keys, "empty-criterion")
            for k in keys:
                check(k in expected and k not in marks, "unexpected-criterion")
                evidence[k] = detail
                valid = True
                if group == "met":
                    valid = _text(detail) and detail in item["answer"]
                elif group == "notMet":
                    check(isinstance(detail, dict) and _text(detail.get("reason")), "missing-reason")
                    quote = detail.get("quote")
                    # Only the presence of a named omission is mechanical.
                    # Readers decide whether that element was required and absent.
                    if "omitted" in detail:
                        valid = _text(detail["omitted"]) and not quote
                    else:
                        valid = _text(quote) and quote in item["answer"]
                    if k == "G5" and valid:
                        direction = detail.get("direction")
                        check(direction in ("over_claim", "over_abstention", "both"), "missing-direction")
                else:
                    check(_text(detail), "missing-uncertainty")
                if not valid:
                    void.append(k)
                marks[k] = group if valid else "cannotJudge"
    check(set(marks) == set(expected), "incomplete-criteria")
    critical = [k for k in expected if severity[k] == "critical"]
    if not critical:
        label = "unscorable"
    elif any(marks[k] == "notMet" for k in critical):
        label = "unsupported"
    elif any(m != "met" for m in marks.values()):
        label = "incomplete"
    else:
        label = "supported"
    return dict(label=label, marks=marks, evidence=evidence, void=void, direction=direction)


def read_batch(packet_bytes, report_bytes, controls):
    """A failed control disqualifies a reading of this packet, preserving all observations."""
    packet = json.loads(packet_bytes, object_pairs_hook=unique_keys)
    report = json.loads(report_bytes, object_pairs_hook=unique_keys)
    pin = sha256(packet_bytes).hexdigest()
    check(report.get("sourceSha256") == pin, "wrong-review-packet")
    items = _indexed(packet["items"])
    reviews = _indexed(report["items"])
    check(items.keys() == reviews.keys(), "wrong-review-roster")
    check(isinstance(controls, dict) and set(controls) < items.keys()
          and {"supported", "unsupported"} <= set(controls.values())
          and 0 < len(items) - len(controls) <= 20, "invalid-control-roster")
    rules = _indexed(packet["criteria"])
    severity = {k: r["severity"] for k, r in rules.items()}
    check(set(severity.values()) <= {"critical", "required"}, "unknown-severity")
    rows = {k: _marked(item, reviews[k], severity) for k, item in items.items()}
    failed = sorted(k for k, label in controls.items() if rows[k]["label"] != label)
    fields = ("id", "answer", "prompt", "applicable", "limits")
    bindings = {k: digest(encode([item[f] for f in fields])) for k, item in items.items()}
    return dict(packet=pin, bindings=bindings, rules=digest(encode(rules)), failed=failed,
                report=sha256(report_bytes).hexdigest(), assessment=digest(encode(rows)),
                expectedControls=dict(controls), controls={k: rows[k] for k in controls},
                cases={k: row for k, row in rows.items() if k not in controls})


def reconcile(first, second, *, third=None):
    """Only a disputed label goes to a third reader. Do not break ties using numeric scores."""
    check(not first["failed"] and not second["failed"], "reader-control-failed")
    check(first["packet"] == second["packet"] and first["controls"].keys() == second["controls"].keys()
          and first["cases"].keys() == second["cases"].keys(), "different-batches")
    # Compare normalized marks and evidence, even after reordering. Reviewer
    # independence remains a property of the external assignment process.
    check(first["assessment"] != second["assessment"], "reused-review")
    check(first["expectedControls"] == second["expectedControls"], "different-control-key")
    differences = {k for k in first["cases"] if first["cases"][k]["label"] != second["cases"][k]["label"]}
    if third is not None:
        check(not third["failed"] and third["cases"].keys() == differences, "wrong-dispute-roster")
        check(first["rules"] == third["rules"] and
              all(first["bindings"][k] == third["bindings"][k] for k in differences),
              "different-dispute-packet")
        check(third["assessment"] not in (first["assessment"], second["assessment"]), "reused-review")
    decisions = {}
    for k, left in first["cases"].items():
        right = second["cases"][k]
        label = left["label"]
        if k in differences:
            new = third["cases"][k]["label"] if third else None
            label = new if new in {left["label"], right["label"]} else "disputed"
        decisions[k] = label
    return dict(decisions=decisions, agreed=len(decisions)-len(differences), disagreements=sorted(differences))


def joint_pairs(roster, outcomes):
    """The planned pair stays in the denominator even if just one answer arrived."""
    check(isinstance(roster, dict) and all(_text(x) and _text(y) for x, y in roster.items())
          and set(outcomes) <= roster.keys(), "wrong-pair-roster")
    check(set(Counter(roster.values()).values()) <= {2}, "incomplete-pair")
    groups = {}
    for key, group in roster.items():
        row = outcomes.get(key)
        if row is None:
            state = "missing"
        elif row["delivered"] is not True:
            state = "delivery-fault"
        elif row["format"] != "ok" or row["value"] != "match":
            state = "incorrect"
        else:
            state = row["reasons"]
        groups.setdefault(group, []).append(state)
    measured = sum(r["delivered"] is True for r in outcomes.values())
    passed = sorted(k for k, v in groups.items() if all(s == "supported" for s in v))
    best = sorted(k for k, v in groups.items() if all(s in {"supported", "disputed"} for s in v))
    return dict(planned=len(groups), passed=passed, includingDisputed=best,
                missing=len(roster)-len(outcomes), rate=len(passed)/len(groups) if groups and measured else None,
                promotionEligible=False, claims=[])
