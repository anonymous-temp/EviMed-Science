"""Acceptance check: does each claim of a clinical evidence matrix rest on independent studies
and on evidence about the same population, comparison, outcome, time point and scale?

Research review 2026-12-12 (clinical evidence synthesis, P0): a protocol, the main report, a
subgroup paper and a correction of one trial can pass as "three sources"; a relative risk can be
restated as an absolute one, and a surrogate result as a mortality claim, with every number still
matching its quotation. The platform gate checks quotations, not these relations.

This check reads only structured facts the writer recorded on each claim (see the
clinical-evidence-synthesis skill, "Study identity and effect context"); it never reads claim
prose, so it classifies no language. It is advisory and offline: it withholds nothing, and it
reports what it could not check separately from what it found.

    python3 claim_context.py deliverables/<id>/clinical-evidence-matrix.json

Fields read, all optional:
  claim / supportingSources[i]: studyId (registration ID, or the study's own name when unregistered;
      the same for every report of one study), reportRole
  claim / supportingSources[i]: estimate = {population, intervention, comparator, outcome,
      outcomeConcept, timepoint, measure, scale}   scale is "relative" or "absolute"
  synthesized claim: studyCount (the number of independent studies the claim states)
  derived claim: derivedFrom (claim ids)
  derived risk difference: estimate.timeAssumption may state an explicit
      scenario for transferring an effect across follow-up periods. Review
      this assumption separately. Use harmonized period labels for both inputs.
"""
from __future__ import annotations

from collections import Counter
import json
import sys
from pathlib import Path

CONTEXT_FIELDS = ("population", "intervention", "comparator", "outcome", "timepoint", "measure")


def _norm(value) -> str:
    return " ".join(str(value or "").casefold().split())


def _field(estimate: dict, name: str) -> str:
    # A recorded concept identifier (e.g. a MeSH or SNOMED code) decides outcome identity when both
    # sides carry one, so two wordings of one outcome are not reported as a substitution.
    if name == "outcome" and _norm(estimate.get("outcomeConcept")):
        return "concept:" + _norm(estimate.get("outcomeConcept"))
    return _norm(estimate.get(name))


def _comparable(a: dict, b: dict, name: str) -> tuple[str, str] | None:
    if name == "outcome" and bool(_norm(a.get("outcomeConcept"))) != bool(_norm(b.get("outcomeConcept"))):
        left, right = _norm(a.get("outcome")), _norm(b.get("outcome"))
    else:
        left, right = _field(a, name), _field(b, name)
    return (left, right) if left and right else None


def _inputs(claim: dict, by_id: dict, unchecked: list[str]) -> list[dict]:
    """The evidence a claim stands on: its sources' records, or for a derived claim its input claims."""
    if claim.get("claimType") == "derived":
        links = claim.get("derivedFrom")
        if not isinstance(links, list) or not links:
            unchecked.append("missing input links")
            return []
        known = dict.fromkeys(i for i in links if isinstance(i, str) and i in by_id)
        if len(known) != len(links):
            unchecked.append("missing, repeated or ambiguous input link")
        return [by_id[i] for i in known]
    if claim.get("claimType") == "synthesized":
        return [s for s in claim.get("supportingSources") or [] if isinstance(s, dict)]
    return []


def _conversion_periods(claim, target, inputs, findings, unchecked):
    """A claim can match the control period while its relative effect belongs to another period."""
    if (claim.get("claimType") != "derived" or _norm(target.get("scale")) != "absolute"
            or _norm(target.get("measure")) != "risk difference"):
        return False
    # Group by the two required roles. A third outcome matching the target
    # time cannot stand in for either input to the conversion.
    roles = {"relative": {"risk ratio", "relative risk", "odds ratio"}, "absolute": {"control risk"}}
    periods = {role: [_norm(e.get("timepoint")) for e in inputs
                      if _norm(e.get("scale")) == role and _norm(e.get("measure")) in measures]
               for role, measures in roles.items()}
    if not all(periods.values()):
        if unchecked or any(not _norm(e.get("scale")) or not _norm(e.get("measure")) for e in inputs):
            unchecked.append("unresolved conversion inputs")
            return True
        return False
    horizon = _norm(target.get("timepoint"))
    assumption = target.get("timeAssumption")
    if isinstance(assumption, str) and assumption.strip():
        unchecked.append("time extrapolation assumption needs independent review")
        return True
    for role, times in periods.items():
        if len(times) > 1:
            unchecked.append(f"multiple {role} inputs need attribution")
        if not horizon or not all(times):
            unchecked.append(f"missing period for the {role} input or target")
        elif horizon not in times:
            findings.append({"code": "mixed_time_horizons", "severity": "major", "role": role,
                             "detail": f"{role} periods {sorted(set(times))}, target at {horizon!r}"})
    return True


def check_claim(claim: dict, by_id: dict) -> dict:
    claim_id = str(claim.get("claimId") or "?")
    findings: list[dict] = []
    unchecked: list[str] = []
    inputs = _inputs(claim, by_id, unchecked)
    if not inputs and not unchecked:
        unchecked.append("no supporting inputs")

    if claim.get("claimType") == "synthesized":
        ids = [_norm(s.get("studyId")) for s in inputs]
        known = [i for i in ids if i]
        if len(known) < len(ids):
            unchecked.append(f"{len(ids) - len(known)} of {len(ids)} sources carry no studyId")
        distinct = sorted(set(known))
        if known and len(distinct) < len(known):
            findings.append({"code": "reports_of_one_study", "severity": "major" if len(distinct) < 2 else "minor",
                             "detail": f"{len(known)} sources are reports of {len(distinct)} independent study(ies)",
                             "studies": distinct})
        stated = claim.get("studyCount")
        if isinstance(stated, int) and known and len(known) == len(ids) and stated > len(distinct):
            findings.append({"code": "study_count_overstated", "severity": "major",
                             "detail": f"claim states {stated} studies; its sources are {len(distinct)}"})

    estimate = claim.get("estimate") if isinstance(claim.get("estimate"), dict) else None
    input_estimates = [i.get("estimate") for i in inputs if isinstance(i.get("estimate"), dict)]
    if inputs and len(input_estimates) < len(inputs):
        unchecked.append(f"{len(inputs) - len(input_estimates)} of {len(inputs)} inputs carry no estimate context")

    if claim.get("claimType") == "synthesized" and len(input_estimates) >= 2:
        for name in CONTEXT_FIELDS:
            recorded = [e for e in input_estimates if _norm(e.get(name))]
            by_concept = name == "outcome" and recorded and all(_norm(e.get("outcomeConcept")) for e in recorded)
            values = {_field(e, name) if by_concept else _norm(e.get(name)) for e in recorded}
            if len(values) > 1:
                findings.append({"code": "sources_differ_in_context", "severity": "minor", "field": name,
                                 "detail": f"supporting sources report different {name}: {sorted(values)}"})

    if estimate and input_estimates:
        conversion = _conversion_periods(claim, estimate, input_estimates, findings, unchecked)
        for name in CONTEXT_FIELDS:
            if conversion and name in ("measure", "timepoint"):
                continue
            pairs = [p for e in input_estimates if (p := _comparable(estimate, e, name))]
            if pairs and all(left != right for left, right in pairs):
                findings.append({"code": f"{name}_differs_from_evidence", "severity": "major",
                                 "detail": f"claim {name} {pairs[0][0]!r} matches no input ({sorted({p[1] for p in pairs})})"})
        scales = {_norm(e.get("scale")) for e in input_estimates if _norm(e.get("scale"))}
        if _norm(estimate.get("scale")) == "absolute" and scales == {"relative"}:
            findings.append({"code": "relative_stated_as_absolute", "severity": "major",
                             "detail": "an absolute effect rests only on relative estimates; no input gives a baseline or absolute risk"})
    elif inputs and not estimate:
        unchecked.append("claim carries no estimate context")

    return {"claimId": claim_id, "checked": bool(inputs) and not unchecked, "findings": findings, "unchecked": unchecked}


def check_matrix(matrix: dict) -> dict:
    claims = [c for c in (matrix or {}).get("claims") or [] if isinstance(c, dict)]
    counts = Counter(c["claimId"] for c in claims if isinstance(c.get("claimId"), str) and c["claimId"].strip())
    by_id = {c["claimId"]: c for c in claims if isinstance(c.get("claimId"), str) and counts[c["claimId"]] == 1}
    relational = [c for c in claims if c.get("claimType") in ("synthesized", "derived")]
    results = [check_claim(c, by_id) for c in relational]
    return {
        "claims": len(claims),
        "relational_claims": len(relational),
        "fully_checked": sum(r["checked"] for r in results),
        "with_findings": sum(bool(r["findings"]) for r in results),
        "partly_or_not_checked": sum(bool(r["unchecked"]) for r in results),
        # Nothing to check is not a pass: zero relational claims is reported as such.
        "verdict": ("nothing_to_check" if not relational else "findings" if any(r["findings"] for r in results)
                    else "unchecked" if any(r["unchecked"] for r in results) else "consistent"),
        "results": results,
    }


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__.strip().splitlines()[0], file=sys.stderr)
        print("usage: claim_context.py <clinical-evidence-matrix.json>", file=sys.stderr)
        return 2
    print(json.dumps(check_matrix(json.loads(Path(argv[1]).read_text(encoding="utf-8"))), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
