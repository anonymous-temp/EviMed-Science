"""Exploratory, synthetic paired trials with public development readings.

This module prepares data and checks records. The general-task runner owns
dispatch, accounts, tool observations and runtime lifecycle. There is no model
call or production entry point here. Never use this exercise for promotion.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

from transfer import render_skill, skill_issues

SALT = "independent-transfer-1213"
ARMS = ("A", "B", "D", "S")
AREAS = {"topic", "peer", "grant"}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":"))


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def group_cases(rows):
    """The two conditions must be distinct and both must have a scoreable target."""
    pairs = defaultdict(list)
    ids, prompts = set(), set()
    for row in rows:
        key, question = row["id"], row["prompt"].strip()
        check(key.isascii() and key.isalnum() and len(key) <= 32 and key.lower() != "cases"
              and key not in ids, "invalid-id")
        check(question and len(question) <= 10000 and question not in prompts, "duplicate-or-empty-question")
        ids.add(key)
        prompts.add(question)
        gold = row["expected"]
        check(isinstance(gold["decision"], str) and gold["decision"].strip(), "missing-decision")
        check(gold["value"] is None or finite(gold["value"]), "bad-value")
        check(finite(gold["tolerance"]) and gold["tolerance"] >= 0, "bad-tolerance")
        check(row["area"] in AREAS and row["pair"], "missing-area-or-pair")
        pairs[row["pair"]].append(row)
    check(pairs, "empty-experiment")
    for pair in pairs.values():
        check(len(pair) == 2 and pair[0]["area"] == pair[1]["area"], "invalid-pair")
        a, b = [c["expected"] for c in pair]
        if a["decision"] == b["decision"]:
            check(a["value"] is not None and b["value"] is not None and
                  abs(a["value"] - b["value"]) > a["tolerance"] + b["tolerance"], "same-target")
    return pairs


def select(rows, *, pilot):
    pairs = group_cases(rows)
    ordered = sorted(pairs, key=lambda pair: digest(SALT + pair))
    if pilot:
        check({p[0]["area"] for p in pairs.values()} == AREAS, "incomplete-pilot")
        ordered = [next(k for k in ordered if pairs[k][0]["area"] == area) for area in sorted(AREAS)]
    return sorted((q for k in ordered for q in pairs[k]), key=lambda q: digest(SALT + q["id"]))


def reassign(rows, hits, chosen):
    """Select length-matched notes from a different pair, allowing donor reuse.

    Exact permutation is impossible if more than half of the questions point
    to one reading. Preserve the predeclared pilot and count repeated donors.
    """
    groups = {r["id"]: r["pair"] for r in rows}
    keys = sorted(groups)
    used = {k: {h["id"] for h in hits[k]} for k in keys}
    check(0 < len(keys) <= 240 and all(len(u) == 2 for u in used.values()), "insufficient-retrieval")
    sizes = {k: sum(len(seed(h)[1].encode()) for h in hits[k]) for k in keys}
    assignment = {}
    for recipient in chosen:
        k = recipient["id"]
        candidates = [v for v in keys if groups[k] != groups[v] and used[k].isdisjoint(used[v])]
        check(candidates, "no-disjoint-assignment")
        assignment[k] = min(candidates, key=lambda v: (abs(sizes[k] - sizes[v]), digest(SALT + k + "/" + v)))
    return assignment


def seed(note):
    """Expose the question, supporting example, suggested use and limits together."""
    name = "m-" + digest(encode({k: note[k] for k in ("question", "claim", "boundary", "use", "useRisk")}))[:10]
    skill = render_skill(name, note["question"], note["question"], note["boundary"],
                         "Public development reading " + note["pmcid"], note["question"], {
        "Purpose": note["question"],
        "When to Use": note["use"],
        "Inputs": "Check the design and inputs of this question independently.",
        "Workflow": "Published example from " + note["pmcid"] + ". " + note["claim"],
        "Verification": note["useRisk"],
        "Constraints": note["boundary"],
        "Output": "Follow the requested format. The illustration is not data for the new question.",
    })
    check(not skill_issues(skill), "invalid-method")
    return name, skill


def prepare(rows, index, *, pilot=True):
    chosen = select(rows, pilot=pilot)
    hits = {r["id"]: index.search(r["prompt"], limit=2) for r in rows}
    assignment = reassign(rows, hits, chosen)
    planned = {}
    for arm in ARMS:
        units = []
        for row in chosen:
            key = row["id"]
            donor = assignment[key] if arm == "S" else key
            notes = hits[donor] if arm in ("D", "S") else []
            methods = dict(seed(note) for note in notes)
            check(len(methods) == len(notes), "duplicate-method")
            units.append({"id": key, "prompt": row["prompt"], "methods": methods,
                          "sources": [n["id"] for n in notes], "promptSha256": digest(row["prompt"])})
        planned[arm] = units
    return {"schema": "paired-development/1", "claims": [], "promotionEligible": False,
            "cases": chosen, "arms": planned, "retrieval": index.provenance,
            "candidateHits": {k: [(h["id"], h["score"]) for h in values] for k, values in hits.items()},
            "donors": assignment}


def freeze_listing(directory):
    entries = sorted(p for p in directory.rglob("*") if p != directory / "registration.sha256")
    check(not any(p.is_symlink() for p in entries), "unsafe-plan-link")
    return "".join(sha256(p.read_bytes()).hexdigest() + "  " + p.relative_to(directory).as_posix() + "\n"
                   for p in entries if p.is_file())


def load_plan(directory: Path, registration_sha256: str):
    """Verify every solver input against an external pin before opening the key."""
    registration = directory / "registration.sha256"
    check(not registration.is_symlink() and not directory.is_symlink(), "unsafe-plan-link")
    receipt = registration.read_bytes()
    check(sha256(receipt).hexdigest() == registration_sha256, "registration-drift")
    check(receipt == freeze_listing(directory).encode(), "plan-drift")
    return json.loads((directory / "sealed.json").read_bytes(), object_pairs_hook=unique_keys)


def write_plan(plan, directory):
    """Keep the entire build outside solver mounts. Send only each arm's cases and seeds."""
    check(not directory.exists() and not directory.is_symlink(), "destination-exists")
    directory.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with TemporaryDirectory(dir=directory.parent) as stage:
        pending = Path(stage) / "plan"
        pending.mkdir(mode=0o700)
        pin = _write_files(plan, pending, directory)
        check(not directory.exists() and not directory.is_symlink(), "destination-exists")
        pending.rename(directory)
    return pin


def _write_files(plan, directory, destination):
    # Register only a roster and interventions the scorer can actually accept.
    score(plan, {})
    for arm, cells in plan["arms"].items():
        base = directory / arm
        base.mkdir(mode=0o700)
        specs = []
        for cell in cells:
            spec = {"id": cell["id"], "family": "transfer", "kind": "general",
                    "inputs": [], "turns": [{"text": cell["prompt"]}], "variants": [{"id": "normal"}]}
            if cell["methods"]:
                path = base / (cell["id"] + ".json")
                path.write_bytes(encode({"methods": list(cell["methods"].values())}).encode())
                spec["seed_methods"] = str((destination / arm / path.name).resolve())
            specs.append(spec)
        (base / "cases.json").write_bytes(encode({"cases": specs}).encode())
    (directory / "sealed.json").write_bytes(encode(plan).encode())
    receipt = freeze_listing(directory)
    (directory / "registration.sha256").write_bytes(receipt.encode())
    return digest(receipt)


def unique_keys(items):
    result = {}
    for k, v in items:
        check(k not in result, "duplicate-field")
        result[k] = v
    return result


def parse_answer(text):
    """Parse a single requested response. Never search prose for a favorable substring."""
    check(isinstance(text, str) and 0 < len(text) <= 32000, "invalid-response")
    answer = json.loads(text, object_pairs_hook=unique_keys)
    check(isinstance(answer, dict) and set(answer) == {"decision", "value", "reason"}, "shape")
    check(all(isinstance(answer[n], str) and answer[n].strip() for n in ("decision", "reason")), "empty-answer")
    check(answer["value"] is None or finite(answer["value"]), "not-finite")
    return answer


def valid_digest(value):
    return (isinstance(value, str) and value.startswith("sha256:") and len(value) == 71
            and all(c in "0123456789abcdef" for c in value[7:]))


def delivery(cell, record, runner_arm, *, expected_mounts=None):
    """Validate the controlled input and the run independently of answer quality."""
    result = dict(id=cell["id"], status="missing", delivered=False, opened=None, correct=False)
    if not record:
        return result
    if record.get("id") != cell["id"] or record.get("arm") != runner_arm:
        return dict(result, status="wrong-cell")
    if (record.get("seamOk") is not True or record.get("automated") is not True or record.get("cleaned") is not True
            or record.get("protectedRead") is not True):
        return dict(result, status="unverified-run")
    if record.get("infra") or record.get("status") != "succeeded":
        return dict(result, status="execution-failure")
    if (not record.get("model") or record.get("inputHash") != cell["promptSha256"]
            or record.get("deliveredHash") != cell["promptSha256"]):
        return dict(result, status="changed-input")
    wanted = set(cell["methods"])
    loaded, opened = record.get("loaded"), record.get("invoked")
    if not all(isinstance(v, list) and all(isinstance(k, str) for k in v) for v in (loaded, opened)):
        return dict(result, status="delivery-unknown")
    # Compare the observer's mounted digests to the controller's independent
    # JSONB round trip. Source strings and mounted frontmatter differ in key order.
    assigned = record.get("assignedDigests")
    if (not isinstance(assigned, dict) or set(assigned) != wanted
            or not all(valid_digest(v) for v in assigned.values())
            or record.get("loadedDigests") != assigned
            or set(loaded) != wanted or len(loaded) != len(wanted)
            or type(record.get("seedCount")) is not int or record["seedCount"] != len(wanted)
            or not set(opened) <= wanted or record.get("seedsVerified") is not True
            or record.get("seedHash") != digest(encode(cell["methods"]))):
        return dict(result, status="delivery-failure")
    # Two agreeing fields on the same receipt do not authenticate a mount.
    # The comparison comes from the separately retained controller manifest.
    if wanted and assigned != expected_mounts:
        return dict(result, status="unverified-mount")
    result.update(delivered=True, opened=len(set(opened)), wallMs=record.get("wallMs"),
                  costCny=(record.get("usage") or {}).get("costCny"))
    return dict(result, status="delivered")


def evaluate(cell, expected, arm, record, *, expected_mounts=None):
    """Separately score decision and value. Method invocation implies neither."""
    result = delivery(cell, record, "A" if arm == "A" else "B", expected_mounts=expected_mounts)
    if not result["delivered"]:
        return result
    try:
        answer = parse_answer(record.get("reply"))
    except (ValueError, TypeError, RecursionError, OverflowError):
        return dict(result, status="malformed")
    decision = answer["decision"] == expected["decision"]
    actual, target = answer["value"], expected["value"]
    equal = (actual is target if target is None or actual is None else
             abs(actual - target) <= expected["tolerance"])
    return dict(result, status="matched" if decision and equal else "wrong",
                decision=decision, value=equal, correct=decision and equal)


def score(plan, records, *, mounts=None):
    """Keep all assigned cases, including failed cells, in a descriptive report."""
    check(plan["schema"] == "paired-development/1" and plan["claims"] == [] and
          plan["promotionEligible"] is False, "wrong-scope")
    check(isinstance(records, dict) and all(isinstance(r, dict) for r in records.values()), "invalid-records")
    pairs = group_cases(plan["cases"])
    rows = {c["id"]: c for c in plan["cases"]}
    check(set(plan["arms"]) == set(ARMS) and set(records) <= set(ARMS), "unknown-arm")
    report = {"schema": "paired-descriptive/1", "planDigest": digest(encode(plan)), "claims": [],
              "promotionEligible": False, "independentFamilies": None, "reasonReview": "unscored", "arms": {}}
    for arm, cells in plan["arms"].items():
        actual = records.get(arm, {})
        check(set(actual) <= set(rows) and len(cells) == len(rows) and
              {c["id"] for c in cells} == set(rows), "invalid-roster")
        by_id = {}
        for cell in cells:
            k = cell["id"]
            check(cell["promptSha256"] == digest(rows[k]["prompt"]) == digest(cell["prompt"]), "prompt-mismatch")
            check(len(cell["methods"]) == (0 if arm in ("A", "B") else 2), "assignment-mismatch")
            by_id[k] = evaluate(cell, rows[k]["expected"], arm, actual.get(k),
                                expected_mounts=(mounts or {}).get(arm, {}).get(k))
        results = list(by_id.values())
        passed = sum(all(by_id[r["id"]]["correct"] for r in pair) for pair in pairs.values())
        report["arms"][arm] = dict(
            n=len(rows), submitted=len(actual), delivered=sum(r["delivered"] for r in results),
            correctPairs=passed, assignedPairs=len(pairs), matched=sum(r["correct"] for r in results),
            status=Counter(r["status"] for r in results), rows=results,
            openedAny=(sum(bool(r["opened"]) for r in results) if arm in ("D", "S") else None))
    models = {r.get("model") for rs in records.values() for r in rs.values() if r and r.get("status") == "succeeded"}
    report["deliveryComplete"] = len(models) == 1 and all(a["n"] == a["delivered"] for a in report["arms"].values())
    return report


def verify_bank(bank, source_sha):
    """Bind the complete generated bank to its reviewed source, including unselected items."""
    from scenarios import cases

    def contents(rows):
        return digest(encode(sorted(rows, key=lambda q: q["id"])))

    # Historical readings may be audited in isolation. Neither bank is
    # eligible to enter a current experiment or a pooled comparison.
    historical = {
        cases.SUPERSEDED_SHA256[1]: "5cee5dee12c6f87ad329f316f3dad838f9d0ad77a8df1574983ee8dfe16e255a",
        cases.SUPERSEDED_SHA256[2]: "2378a371b590a3771c7d7b855ba74b24ebb250d7838ef321e3561edced9c5199",
    }
    expected = contents(cases.generate()) if source_sha == cases.source_sha256() else historical.get(source_sha)
    check(expected == contents(bank), "question-version-mismatch")


def reviewed_pairs(plan, report, bank, science, source_sha):
    """Keep raw outcomes. Exclude the whole pair if either member is disputed."""
    check(report["planDigest"] == digest(encode(plan)), "score-plan-mismatch")
    check(valid_digest("sha256:" + source_sha) and science["sourceSha256"] == source_sha,
          "review-source-mismatch")
    group_cases(bank)
    verify_bank(bank, source_sha)
    questions = {q["id"]: q for q in bank}
    verdicts = {r["id"]: r["verdict"] for r in science["cases"]}
    check(len(verdicts) == len(science["cases"]) and set(verdicts) == set(questions)
          and set(verdicts.values()) <= {"ok", "ambiguous", "wrong"}, "review-roster-mismatch")
    check(all(q == questions.get(q["id"]) for q in plan["cases"]), "question-version-mismatch")
    pairs = group_cases(plan["cases"])
    blocked = {k: [q["id"] for q in pair if verdicts[q["id"]] != "ok"] for k, pair in pairs.items()}
    eligible = [group for key, group in pairs.items() if not blocked[key]]
    results = {}
    for arm, data in report["arms"].items():
        by_id = {r["id"]: r for r in data["rows"]}
        correct = sum(all(by_id[q["id"]]["correct"] for q in group) for group in eligible)
        results[arm] = {"n": len(eligible), "correct": correct if eligible else None}
    from scenarios import cases
    old_version = next((version for version, sha in cases.SUPERSEDED_SHA256.items() if sha == source_sha), None)
    return dict(excluded={k: v for k, v in blocked.items() if v}, arms=results,
                sourceSha256=source_sha, scenarioVersion=old_version or cases.SCENARIO_VERSION,
                historical=old_version is not None,
                status="descriptive" if eligible else "no-eligible-pairs", promotionEligible=False, claims=[])


def explanation_review(plan, records, blinded, key, review):
    """Rejoin a model review only if it covers the exact anonymized replies.

    The reviewer gets the prompt and reply, never an arm, a method identifier,
    a key, the score or a preferred rationale. A review is not clinical signoff.
    """
    check(sha256(blinded).hexdigest() == review["sourceSha256"], "changed-review-input")
    roster = {(arm, cell["id"]) for arm, cells in plan["arms"].items() for cell in cells}
    available = {(arm, q) for arm, q in roster if (records.get(arm, {}).get(q) or {}).get("reply")}
    prompts = {q["id"]: q["prompt"] for q in plan["cases"]}
    samples = json.loads(blinded, object_pairs_hook=unique_keys)
    indexed = {s["id"]: s for s in samples}
    assessments = {v["id"]: v for v in review["cases"]}
    mapped = {tuple(v) for v in key.values()}
    check(len(samples) == len(indexed) == len(mapped) == len(review["cases"])
          and set(indexed) == set(key) == set(assessments)
          and available <= mapped <= roster, "incomplete-review")
    counts = {a: Counter() for a in plan["arms"]}
    for arm, _ in roster - available:
        counts[arm]["missing"] += 1
    for opaque, (arm, q) in key.items():
        if (arm, q) not in available:
            continue
        sample = indexed[opaque]
        check(set(sample) == {"id", "prompt", "reply"} and sample["prompt"] == prompts[q]
              and sample["reply"] == records[arm][q]["reply"], "review-cell-mismatch")
        verdict = assessments[opaque]["verdict"]
        check(verdict in {"supported", "partial", "unsupported", "unclear"}
              and str(assessments[opaque].get("reason") or "").strip(), "invalid-review")
        counts[arm][verdict] += 1
    status = "no-replies" if not available else "complete" if available == roster else "partial"
    return {"arms": counts, "status": status, "scope": "model-review-only", "sourceSha256": review["sourceSha256"]}
