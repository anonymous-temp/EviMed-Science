#!/usr/bin/env python3
"""The research team's notebook: one JSON line per entry in research/<id>/notebook.jsonl.

Every command records facts the program establishes itself -- a file's hash, a script's exit code, the value at a key
of a run's results, whether a re-run in a fresh directory gave the same numbers -- and never a judgement. Whether a
finding is verified, what stage the work is at and what the page shows are decided by the platform from this file
(@evimed/domain researchTeam.mjs); `status` prints a short orientation for the next step.

Commands (all paths workspace-relative; run from the workspace root, or pass --workspace):

  status   --dir research/<id> [--json]
  init     --dir research/<id> --question TEXT [--type verification|own-data|triangulation|simulation|open]
  plan     --dir D --file plan.json [--amend --reason TEXT]
  data     --dir D --path FILE --source TEXT [--note TEXT]
  run      --dir D --id R1 --interpreter python|r --script FILE [--input FILE ...] --results FILE.json [--arg A ...] [--purpose TEXT]
  engine   --dir D --id R2 --engine METHOD --job JOB_ID --results FILE.json [--input FILE ...] [--purpose TEXT]
  finding  --dir D --file finding.json
  rerun    --dir D --run R1 [--timeout SECONDS]
  deliver  --dir D --path FILE [--title TEXT] [--template FILE] [--version RESULT_VERSION_ID]
  review   --dir D --path FILE [--issues N] [--summary TEXT] [--of ENTRY_ID]
  decision --dir D --text TEXT [--by pi|secretary]
  note     --dir D --text TEXT [--by MEMBER]
  close    --dir D --summary TEXT
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

VERSION = 1
DIR_PATTERN = re.compile(r"research/rt-[a-z0-9]{8,24}")
ID_PATTERN = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,39}")
TYPES = ("verification", "own-data", "triangulation", "simulation", "open")
MEMBERS = ("pi", "secretary", "intel", "methods", "data", "stats", "verify", "writer", "reviewer")
FINDING_KINDS = ("computed", "reproduced", "simulated", "prediction", "null", "literature")
OUTCOMES = ("supported", "refuted", "inconclusive")
PLAN_FIELDS = ("question", "hypotheses", "target", "design", "data", "methods", "falsification", "successCriterion")
MAX_RESULTS_BYTES = 32 * 1024 * 1024
RELATIVE_TOLERANCE = 1e-6


class Refused(Exception):
    """An operation that cannot be done as asked; the message says what to change."""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def inside(root: Path, value: str, what: str, *, must_exist=True) -> Path:
    if not isinstance(value, str) or not value or value.startswith("/") or "\\" in value or any(part in ("", ".", "..") for part in value.split("/")):
        raise Refused(f"The {what} must be a workspace-relative path, like research/rt-…/data/table.csv.")
    path = (root / value).resolve()
    if not path.is_relative_to(root) or path == root:
        raise Refused(f"The {what} must stay inside the workspace.")
    if must_exist and not path.is_file():
        raise Refused(f"The {what} {value} does not exist.")
    return path


def relative(root: Path, path: Path) -> str:
    return path.relative_to(root).as_posix()


class Notebook:
    def __init__(self, root: Path, directory: str):
        if not DIR_PATTERN.fullmatch(directory or ""):
            raise Refused("--dir must be the research directory this research was given, research/rt-….")
        self.root = root
        self.dir = root / directory
        self.directory = directory
        self.file = self.dir / "notebook.jsonl"

    def entries(self) -> list:
        if not self.file.is_file():
            return []
        found = []
        for line in self.file.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                value = json.loads(line)
            except ValueError:
                continue
            if isinstance(value, dict) and value.get("v") == VERSION and isinstance(value.get("kind"), str):
                found.append(value)
        return found

    def append(self, kind: str, fields: dict, by: str | None = None) -> dict:
        self.dir.mkdir(parents=True, exist_ok=True)
        with open(self.file, "a+", encoding="utf-8") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            try:
                stream.seek(0)
                count = sum(1 for line in stream if line.strip())
                entry = {"v": VERSION, "id": f"E{count + 1}", "at": now(), "kind": kind, **({"by": by} if by else {}), **fields}
                stream.seek(0, os.SEEK_END)
                stream.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
                stream.flush()
                os.fsync(stream.fileno())
            finally:
                fcntl.flock(stream, fcntl.LOCK_UN)
        return entry

    def runs(self) -> dict:
        return {entry.get("runId"): entry for entry in self.entries() if entry.get("kind") == "run" and entry.get("runId")}


def read_json(path: Path, what: str):
    try:
        if path.stat().st_size > MAX_RESULTS_BYTES:
            raise Refused(f"The {what} is larger than 32 MiB; keep results as summaries, not row-level data.")
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError) as error:
        raise Refused(f"The {what} could not be read as JSON ({type(error).__name__}).") from None


def leaves(value, prefix="", into=None) -> dict:
    """Every finite number in a JSON value, by its path (a.b[2].c)."""
    into = {} if into is None else into
    if isinstance(value, bool):
        return into
    if isinstance(value, (int, float)):
        if math.isfinite(value):
            into[prefix or "$"] = float(value)
        return into
    if isinstance(value, dict):
        for key, item in value.items():
            leaves(item, f"{prefix}.{key}" if prefix else str(key), into)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            leaves(item, f"{prefix}[{index}]", into)
    return into


KEY_PART = re.compile(r"([^.\[\]]+)|\[(\d+)\]")


def lookup(value, key: str):
    """The value at a.b[2].c, or raises KeyError."""
    current = value
    position = 0
    for match in KEY_PART.finditer(key):
        if match.start() != position and key[position:match.start()] != ".":
            raise KeyError(key)
        position = match.end()
        name, index = match.groups()
        if index is not None:
            if not isinstance(current, list) or int(index) >= len(current):
                raise KeyError(key)
            current = current[int(index)]
        else:
            if isinstance(current, dict) and name in current:
                current = current[name]
            elif isinstance(current, list) and name.isdigit() and int(name) < len(current):
                current = current[int(name)]
            else:
                raise KeyError(key)
    if position != len(key):
        raise KeyError(key)
    return current


def decimals(value) -> int:
    """The decimal places a stated number is written with: a string keeps its trailing zeros (\"0.790\" is three)."""
    text = value.strip() if isinstance(value, str) else repr(float(value))
    if "e" in text.lower():
        return 12
    return len(text.split(".", 1)[1]) if "." in text else 0


def agrees_at_precision(stated, computed) -> bool:
    """Whether a computed value, rounded the way the stated one is written, is the stated one."""
    stated_value = float(stated)
    if math.isclose(stated_value, computed, rel_tol=1e-9, abs_tol=1e-12):
        return True
    places = decimals(stated)
    return abs(computed - stated_value) <= 0.5 * 10 ** (-places) + 1e-12


def as_number(value, what):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise Refused(f"{what} must be a number.")
    try:
        number = float(value)
    except ValueError:
        raise Refused(f"{what} must be a number.") from None
    if not math.isfinite(number):
        raise Refused(f"{what} must be finite.")
    return value if isinstance(value, str) else number


def has_plan(notebook: Notebook) -> bool:
    return any(entry.get("kind") == "plan" for entry in notebook.entries())


def table_shape(path: Path):
    suffix = path.suffix.lower()
    try:
        if suffix in (".csv", ".tsv", ".txt") and path.stat().st_size <= 512 * 1024 * 1024:
            separator = "\t" if suffix == ".tsv" else ","
            with path.open("r", encoding="utf-8", errors="replace") as stream:
                header = stream.readline().rstrip("\r\n")
                rows = sum(1 for line in stream if line.strip())
            columns = [cell.strip().strip('"') for cell in header.split(separator)][:200] if header else []
            return rows, columns
        if suffix == ".json" and path.stat().st_size <= MAX_RESULTS_BYTES:
            value = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(value, list):
                columns = sorted({key for item in value[:200] if isinstance(item, dict) for key in item})[:200]
                return len(value), columns
    except (OSError, UnicodeError, ValueError):
        pass
    return None, []


def run_analysis_script() -> Path | None:
    here = Path(__file__).resolve()
    candidates = []
    skills = os.environ.get("EVIMED_CAPABILITY_SKILLS_DIR", "").strip()
    if skills:
        candidates.append(Path(skills) / "statistical-analysis/scripts/run_analysis.py")
    for parent in here.parents:
        candidates.append(parent / "capability-skills/statistical-analysis/scripts/run_analysis.py")
        candidates.append(parent / "capabilities/statistical-analysis/scripts/run_analysis.py")
    return next((path for path in candidates if path.is_file()), None)


def interpreter_command(interpreter: str) -> list:
    if interpreter == "python":
        return [sys.executable]
    executable = shutil.which("Rscript")
    if not executable:
        raise Refused("Rscript is not installed in this runtime; use --interpreter python.")
    return [executable, "--vanilla"]


# ---- commands ---------------------------------------------------------------------------------------------------


def cmd_init(notebook: Notebook, args):
    if notebook.entries():
        raise Refused("This notebook already has entries; it was set up when the research started.")
    kind = args.type if args.type in TYPES else "open"
    return notebook.append("question", {"text": args.question.strip()[:4000], "type": kind}, "pi")


def cmd_plan(notebook: Notebook, args):
    plan = read_json(inside(notebook.root, args.file, "plan file"), "plan file")
    if not isinstance(plan, dict):
        raise Refused("The plan file must be one JSON object.")
    missing = [field for field in PLAN_FIELDS if not plan.get(field)]
    if missing:
        raise Refused("The plan needs " + ", ".join(missing) + ". `falsification` is what result would show the hypothesis wrong; "
                      "`successCriterion` is how you will know the analysis answered the question (for a verification, "
                      "the published numbers it must reproduce and the tolerance).")
    previous = [entry for entry in notebook.entries() if entry.get("kind") == "plan"]
    if previous and not args.amend:
        raise Refused("A plan is already recorded (" + previous[-1]["id"] + "). A change is an amendment: pass --amend --reason "
                      "with what changed and why; the first plan stays on record.")
    if args.amend and not (args.reason or "").strip():
        raise Refused("An amendment needs --reason.")
    fields = {key: plan[key] for key in PLAN_FIELDS}
    published = []
    for item in plan.get("published") or []:
        if isinstance(item, dict) and item.get("label") and item.get("value") is not None:
            published.append({"label": str(item["label"])[:200], "value": float(as_number(item["value"], "published value")), "source": str(item.get("source", ""))[:300]})
    fields["published"] = published
    canonical = json.dumps(fields, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    fields["sha256"] = hashlib.sha256(canonical).hexdigest()
    if args.amend:
        fields["amends"] = previous[-1]["id"]
        fields["reason"] = args.reason.strip()[:1200]
    return notebook.append("plan", fields, "methods")


def cmd_data(notebook: Notebook, args):
    path = inside(notebook.root, args.path, "data file")
    rows, columns = table_shape(path)
    fields = {"path": relative(notebook.root, path), "sha256": sha256(path), "bytes": path.stat().st_size, "source": args.source.strip()[:600]}
    if rows is not None:
        fields["rows"] = rows
    if columns:
        fields["columns"] = columns
    if args.note:
        fields["note"] = args.note.strip()[:1200]
    return notebook.append("data", fields, "data")


def require_new_run(notebook: Notebook, run_id: str):
    if not ID_PATTERN.fullmatch(run_id or ""):
        raise Refused("--id is a short name like R1.")
    if run_id in notebook.runs():
        raise Refused(f"{run_id} is already recorded; give this analysis a new id (R2, …). A run is never rewritten.")


def cmd_run(notebook: Notebook, args):
    require_new_run(notebook, args.id)
    root = notebook.root
    script = inside(root, args.script, "script")
    inputs = [inside(root, value, "input") for value in (args.input or [])]
    results = inside(root, args.results, "results file", must_exist=False)
    if results.suffix.lower() != ".json":
        raise Refused("--results must be a .json file the script writes its numbers to.")
    receipt = notebook.dir / "runs" / args.id / "receipt.json"
    receipt.parent.mkdir(parents=True, exist_ok=True)
    helper = run_analysis_script()
    started = time.monotonic()
    if helper:
        command = [sys.executable, str(helper), "--workspace", str(root), "--interpreter", args.interpreter, "--script", relative(root, script),
                   "--results", relative(root, results), "--receipt", relative(root, receipt)]
        for item in (inputs or [script]):
            command += ["--input", relative(root, item)]
        for value in args.arg or []:
            command.append(f"--arg={value}")
        completed = subprocess.run(command, cwd=root, capture_output=True, text=True)
        exit_code = completed.returncode
        detail = completed.stderr.strip()[-600:]
    else:
        completed = subprocess.run([*interpreter_command(args.interpreter), str(script), *(args.arg or [])], cwd=root, capture_output=True, text=True)
        exit_code = completed.returncode
        detail = completed.stderr.strip()[-600:]
        receipt = None
    duration = int((time.monotonic() - started) * 1000)
    fields = {
        "runId": args.id, "interpreter": args.interpreter, "script": relative(root, script), "scriptSha256": sha256(script),
        "inputs": [{"path": relative(root, item), "sha256": sha256(item)} for item in inputs],
        "exitCode": exit_code, "durationMs": duration, "exploratory": not has_plan(notebook),
    }
    if args.arg:
        fields["args"] = [str(value)[:400] for value in args.arg][:40]
    if receipt is not None and receipt.is_file():
        fields["receipt"] = relative(root, receipt)
    if results.is_file():
        fields["results"] = {"path": relative(root, results), "sha256": sha256(results)}
        try:
            fields["values"] = len(leaves(read_json(results, "results file")))
        except Refused:
            fields["values"] = 0
    if args.purpose:
        fields["purpose"] = args.purpose.strip()[:600]
    entry = notebook.append("run", fields, "stats")
    if exit_code != 0 or "results" not in fields:
        tail = f" stderr: {detail}" if detail else " (run the script directly to see its error)"
        raise Refused(f"{args.id} is recorded, but the script {'exited with ' + str(exit_code) if exit_code else 'wrote no results file'}.{tail} "
                      "Fix it and record the fixed analysis under a new id.")
    return entry


def cmd_engine(notebook: Notebook, args):
    require_new_run(notebook, args.id)
    results = inside(notebook.root, args.results, "results file")
    value = read_json(results, "results file")
    inputs = [inside(notebook.root, item, "input") for item in (args.input or [])]
    fields = {"runId": args.id, "engine": args.engine.strip()[:60], "jobId": args.job.strip()[:160],
              "inputs": [{"path": relative(notebook.root, item), "sha256": sha256(item)} for item in inputs],
              "results": {"path": relative(notebook.root, results), "sha256": sha256(results)}, "values": len(leaves(value)),
              "exitCode": 0, "exploratory": not has_plan(notebook)}
    if args.purpose:
        fields["purpose"] = args.purpose.strip()[:600]
    return notebook.append("run", fields, "stats")


def cmd_finding(notebook: Notebook, args):
    finding = read_json(inside(notebook.root, args.file, "finding file"), "finding file")
    if not isinstance(finding, dict) or not str(finding.get("statement", "")).strip():
        raise Refused("A finding is one JSON object with a statement.")
    kind = finding.get("kind", "computed")
    if kind not in FINDING_KINDS:
        raise Refused("kind is one of " + ", ".join(FINDING_KINDS) + ".")
    runs = notebook.runs()
    existing = [entry for entry in notebook.entries() if entry.get("kind") == "finding"]
    finding_id = str(finding.get("id") or f"F{len({entry.get('findingId') for entry in existing}) + 1}")
    if not ID_PATTERN.fullmatch(finding_id):
        raise Refused("A finding id is a short name like F1.")
    numbers = []
    problems = []
    cache = {}
    for index, item in enumerate(finding.get("numbers") or []):
        if not isinstance(item, dict) or not item.get("label"):
            raise Refused(f"numbers[{index}] needs a label.")
        stated = as_number(item.get("value"), f"numbers[{index}].value")
        number = {"label": str(item["label"])[:200], "value": float(stated)}
        run_id, key = item.get("run"), item.get("key")
        if run_id:
            number["run"] = str(run_id)[:40]
            number["key"] = str(key or "")[:300]
            run = runs.get(run_id)
            if not run or not run.get("results"):
                number["matches"] = False
                problems.append(f"{number['label']}: run {run_id} is not recorded with a results file")
            else:
                if run_id not in cache:
                    cache[run_id] = read_json(inside(notebook.root, run["results"]["path"], "results file"), f"results of {run_id}")
                try:
                    found = lookup(cache[run_id], number["key"])
                    if isinstance(found, bool) or not isinstance(found, (int, float)) or not math.isfinite(found):
                        raise KeyError(number["key"])
                    number["found"] = float(found)
                    number["matches"] = agrees_at_precision(stated, float(found))
                    if not number["matches"]:
                        problems.append(f"{number['label']}: {stated} is not {run_id}'s {number['key']} = {found}")
                except KeyError:
                    number["matches"] = False
                    problems.append(f"{number['label']}: {run_id}'s results have no number at {number['key']!r}")
        elif kind not in ("literature",):
            problems.append(f"{number['label']}: no run named; a computed number names the run and the key it came from")
        if item.get("published") is not None:
            published = as_number(item["published"], f"numbers[{index}].published")
            number["published"] = float(published)
            if "found" in number:
                number["agrees"] = agrees_at_precision(published, number["found"])
        if item.get("source"):
            number["source"] = str(item["source"])[:300]
        numbers.append(number)
    fields = {"findingId": finding_id, "statement": str(finding["statement"]).strip()[:2000], "findingKind": kind, "numbers": numbers,
              "runs": [str(run)[:40] for run in finding.get("runs") or [] if run]}
    sources = [{"id": str(item.get("id"))[:200], "title": str(item.get("title", ""))[:400]} for item in finding.get("sources") or [] if isinstance(item, dict) and item.get("id")]
    if sources:
        fields["sources"] = sources
    falsification = finding.get("falsification")
    if isinstance(falsification, dict):
        outcome = falsification.get("outcome")
        if outcome not in OUTCOMES:
            raise Refused("falsification.outcome is one of " + ", ".join(OUTCOMES) + ".")
        fields["falsification"] = {"criterion": str(falsification.get("criterion", ""))[:1200], "outcome": outcome}
    if finding.get("supersedes"):
        fields["supersedes"] = str(finding["supersedes"])[:40]
    # Who found it: what the finding says, else 情报 for what the literature or a search established, else 统计.
    by = finding.get("by") if finding.get("by") in MEMBERS else ("intel" if kind in ("literature", "null") and not any(n.get("run") for n in numbers) else "stats")
    entry = notebook.append("finding", fields, by)
    return entry, problems


def compare(original: dict, rerun: dict):
    keys = sorted(set(original) | set(rerun))
    differences = []
    exact = True
    for key in keys:
        a, b = original.get(key), rerun.get(key)
        if a is None or b is None:
            differences.append({"key": key, "original": a, "rerun": b})
            continue
        if a == b:
            continue
        exact = False
        if not math.isclose(a, b, rel_tol=RELATIVE_TOLERANCE, abs_tol=1e-12):
            differences.append({"key": key, "original": a, "rerun": b})
    if differences:
        return "differs", differences
    return ("identical" if exact else "within_tolerance"), []


def cmd_rerun(notebook: Notebook, args):
    run = notebook.runs().get(args.run)
    if not run:
        raise Refused(f"No run {args.run} is recorded.")
    if not run.get("results"):
        raise Refused(f"{args.run} recorded no results, so there is nothing to compare a re-run with.")
    root = notebook.root
    original = leaves(read_json(inside(root, run["results"]["path"], "results file"), "original results"))
    if run.get("engine"):
        raise Refused(f"{args.run} is a platform engine calculation ({run['engine']}); the engine records its own receipt, so it is not re-run here.")
    script = inside(root, run["script"], "script")
    inputs = [inside(root, item["path"], "input") for item in run.get("inputs", [])]
    changed = sha256(script) != run.get("scriptSha256") or any(sha256(path) != item.get("sha256") for path, item in zip(inputs, run.get("inputs", [])))
    reruns = notebook.dir / "reruns"
    reruns.mkdir(parents=True, exist_ok=True)
    fresh = Path(tempfile.mkdtemp(prefix=f"{args.run}-", dir=reruns))
    # Only what the run recorded: the script and its inputs, at their own paths. Anything else it read is missing here,
    # which is the point -- an analysis that needs an unrecorded file cannot be re-run from its record.
    for source in [script, *inputs]:
        target = fresh / relative(root, source)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    results_relative = run["results"]["path"]
    timeout = max(10, min(int(args.timeout or 600), 1800))
    outcome, differences, detail = "failed", [], ""
    try:
        arguments = [str(value) for value in run.get("args") or []]
        completed = subprocess.run([*interpreter_command(run.get("interpreter") or "python"), str(fresh / run["script"]), *arguments], cwd=fresh,
                                   capture_output=True, text=True, timeout=timeout)
        produced = fresh / results_relative
        if completed.returncode != 0:
            detail = f"exit {completed.returncode}: {completed.stderr.strip()[-400:]}"
        elif not produced.is_file():
            detail = "the script wrote no results file in the fresh directory"
        else:
            outcome, differences = compare(original, leaves(read_json(produced, "re-run results")))
    except subprocess.TimeoutExpired:
        detail = f"timed out after {timeout} s"
    fields = {"check": "rerun", "run": args.run, "outcome": outcome, "compared": len(original), "differences": differences[:20], "inputsChanged": changed}
    produced = fresh / results_relative
    if produced.is_file():
        fields["results"] = {"path": relative(root, produced), "sha256": sha256(produced)}
    entry = notebook.append("check", fields, "verify")
    return entry, detail


GROUPED = re.compile(r"\d{1,3}(?:[,\u2009\u202f ]\d{3})+(?![\d.])")
DECIMAL = re.compile(r"(?<![\w.])-?\d+\.\d+(?!\w)(?!\.\d)")


def untraced_decimals(notebook: Notebook, text: str) -> list:
    """The decimals a report states that no recorded run's results hold at the precision written: for the team to fix or cite
    while it can. An orientation, like `status`; the platform's own labels come from its numeric trace."""
    values = []
    for run in notebook.runs().values():
        path = (run.get("results") or {}).get("path")
        if not path:
            continue
        try:
            values.extend(leaves(read_json(inside(notebook.root, path, "results file"), "results")).values())
        except Refused:
            continue
    if not values:
        return []
    text = GROUPED.sub(lambda match: re.sub(r"[,\u2009\u202f ]", "", match.group(0)), text)
    missing = []
    for literal in DECIMAL.findall(text):
        number, places = abs(float(literal)), decimals(literal)
        half = 0.5 * 10 ** (-places) + 1e-12
        # As written, as a percentage of a fraction the run holds (51.0 for 0.510) and as a fraction of a percentage.
        found = any(abs(abs(value) - number) <= half or abs(abs(value) * 100 - number) <= half or abs(abs(value) / 100 - number) <= half / 100
                    for value in values)
        if not found and literal not in missing:
            missing.append(literal)
    return missing[:40]


def cmd_deliver(notebook: Notebook, args):
    path = inside(notebook.root, args.path, "deliverable")
    fields = {"path": relative(notebook.root, path), "sha256": sha256(path), "title": (args.title or path.stem).strip()[:300]}
    if args.template:
        fields["template"] = relative(notebook.root, inside(notebook.root, args.template, "template"))
    if args.version:
        fields["versionId"] = args.version.strip()[:80]
    entry = notebook.append("deliverable", fields, "writer")
    try:
        entry["untraced"] = untraced_decimals(notebook, path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        entry["untraced"] = []
    return entry


def cmd_review(notebook: Notebook, args):
    path = inside(notebook.root, args.path, "review")
    fields = {"path": relative(notebook.root, path), "sha256": sha256(path)}
    if args.issues is not None:
        fields["issues"] = max(0, int(args.issues))
    if args.summary:
        fields["summary"] = args.summary.strip()[:2000]
    if args.of:
        fields["of"] = args.of.strip()[:40]
    return notebook.append("review", fields, "reviewer")


def cmd_text(notebook: Notebook, args, kind: str, default_by: str):
    if not (args.text or "").strip():
        raise Refused("--text is required.")
    by = args.by if getattr(args, "by", None) in MEMBERS else default_by
    return notebook.append(kind, {"text": args.text.strip()[:4000]}, by)


def cmd_close(notebook: Notebook, args):
    entries = notebook.entries()
    deliverables = [entry for entry in entries if entry.get("kind") == "deliverable"]
    missing = []
    if not any(entry.get("kind") == "finding" for entry in entries):
        missing.append("a finding")
    if not deliverables:
        missing.append("a deliverable")
    elif not any(entry.get("kind") == "review" and entry.get("at", "") >= deliverables[-1].get("at", "") for entry in entries):
        missing.append("a review of the latest deliverable")
    if missing:
        raise Refused("The research cannot be closed without " + " and ".join(missing) + ".")
    return notebook.append("close", {"summary": args.summary.strip()[:2000]}, "secretary")


def status(notebook: Notebook) -> dict:
    entries = notebook.entries()
    by_kind = {}
    for entry in entries:
        by_kind.setdefault(entry["kind"], []).append(entry)
    runs = {entry.get("runId"): entry for entry in by_kind.get("run", [])}
    reran = {entry.get("run"): entry.get("outcome") for entry in by_kind.get("check", []) if entry.get("check") == "rerun"}
    findings = {}
    for entry in by_kind.get("finding", []):
        findings[entry.get("findingId")] = entry
    for entry in list(findings.values()):
        if entry.get("supersedes"):
            findings.pop(entry["supersedes"], None)
    unbound = [f"{key}: {number.get('label')}" for key, entry in findings.items() for number in entry.get("numbers", []) if number.get("matches") is False]
    used = {run for entry in findings.values() for run in [*entry.get("runs", []), *(number.get("run") for number in entry.get("numbers", []))] if run}
    not_rerun = sorted(run for run in used if run in runs and not runs[run].get("engine") and run not in reran)
    differs = sorted(run for run in used if reran.get(run) in ("differs", "failed"))
    unsettled = [key for key, entry in findings.items() if not entry.get("falsification") and entry.get("findingKind") != "literature"]
    deliverables = by_kind.get("deliverable", [])
    reviewed = bool(deliverables) and any(entry.get("at", "") >= deliverables[-1].get("at", "") for entry in by_kind.get("review", []))
    closed = bool(by_kind.get("close")) and reviewed and by_kind["close"][-1].get("at", "") >= deliverables[-1].get("at", "")
    if closed:
        step = "done"
    elif not by_kind.get("plan"):
        step = "plan: record the plan before analysing outcome data"
    elif not findings:
        step = "analysis: run the planned analyses and record findings"
    elif not_rerun or unsettled:
        step = "verify: rerun " + ", ".join(not_rerun) if not_rerun else "verify: settle the falsification outcome of " + ", ".join(unsettled)
    elif not deliverables:
        step = "write: render the report from the runs and record it with deliver"
    elif not reviewed:
        step = "review: have a reviewer that sees only the notebook and the deliverable review it"
    else:
        step = "close"
    question = (by_kind.get("question") or [{}])[0]
    return {"dir": notebook.directory, "question": question.get("text"), "type": question.get("type"),
            "counts": {kind: len(items) for kind, items in by_kind.items()}, "plan": bool(by_kind.get("plan")),
            "runs": sorted(runs), "findings": sorted(key for key in findings if key), "unboundNumbers": unbound[:20],
            "runsToRerun": not_rerun, "rerunsThatDiffer": differs, "unsettledFindings": unsettled, "next": step}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--workspace", default=".")
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name):
        sub = commands.add_parser(name)
        sub.add_argument("--dir", required=True)
        return sub

    command("status").add_argument("--json", action="store_true")
    sub = command("init"); sub.add_argument("--question", required=True); sub.add_argument("--type", default="open")
    sub = command("plan"); sub.add_argument("--file", required=True); sub.add_argument("--amend", action="store_true"); sub.add_argument("--reason")
    sub = command("data"); sub.add_argument("--path", required=True); sub.add_argument("--source", required=True); sub.add_argument("--note")
    sub = command("run")
    for flag in ("--id", "--script", "--results"):
        sub.add_argument(flag, required=True)
    sub.add_argument("--interpreter", choices=["python", "r"], default="python"); sub.add_argument("--input", action="append")
    sub.add_argument("--arg", action="append"); sub.add_argument("--purpose")
    sub = command("engine")
    for flag in ("--id", "--engine", "--job", "--results"):
        sub.add_argument(flag, required=True)
    sub.add_argument("--input", action="append"); sub.add_argument("--purpose")
    command("finding").add_argument("--file", required=True)
    sub = command("rerun"); sub.add_argument("--run", required=True); sub.add_argument("--timeout", type=int, default=600)
    sub = command("deliver"); sub.add_argument("--path", required=True); sub.add_argument("--title"); sub.add_argument("--template"); sub.add_argument("--version")
    sub = command("review"); sub.add_argument("--path", required=True); sub.add_argument("--issues", type=int); sub.add_argument("--summary"); sub.add_argument("--of")
    sub = command("decision"); sub.add_argument("--text", required=True); sub.add_argument("--by", default="secretary")
    sub = command("note"); sub.add_argument("--text", required=True); sub.add_argument("--by", default="secretary")
    command("close").add_argument("--summary", required=True)
    args = parser.parse_args(argv)
    try:
        root = Path(args.workspace).resolve(strict=True)
        notebook = Notebook(root, args.dir)
        if args.command == "status":
            report = status(notebook)
            print(json.dumps(report, ensure_ascii=False, indent=None if args.json else 2))
            return 0
        handlers = {"init": cmd_init, "plan": cmd_plan, "data": cmd_data, "run": cmd_run, "engine": cmd_engine, "deliver": cmd_deliver,
                    "review": cmd_review, "close": cmd_close,
                    "decision": lambda nb, a: cmd_text(nb, a, "decision", "secretary"), "note": lambda nb, a: cmd_text(nb, a, "note", "secretary")}
        if args.command == "finding":
            entry, problems = cmd_finding(notebook, args)
            print(json.dumps({"recorded": entry["id"], "finding": entry["findingId"], "numbersBound": sum(1 for n in entry["numbers"] if n.get("matches")),
                              "numbers": len(entry["numbers"]), "problems": problems}, ensure_ascii=False))
            return 0 if not problems else 3
        if args.command == "rerun":
            entry, detail = cmd_rerun(notebook, args)
            print(json.dumps({"recorded": entry["id"], "run": args.run, "outcome": entry["outcome"], "differences": entry["differences"][:5],
                              "inputsChanged": entry["inputsChanged"], **({"detail": detail} if detail else {})}, ensure_ascii=False))
            return 0 if entry["outcome"] in ("identical", "within_tolerance") else 3
        entry = handlers[args.command](notebook, args)
        report = {"recorded": entry["id"], "kind": entry["kind"]}
        if entry.get("untraced"):
            report["decimalsNoRunHolds"] = entry["untraced"]
            report["note"] = ("These decimals in the deliverable are in no recorded run's results at the precision written. "
                              "Render them from the runs, correct them, or give a literature number its citation; then deliver again.")
        print(json.dumps(report, ensure_ascii=False))
        return 0
    except Refused as error:
        print(str(error), file=sys.stderr)
        return 2
    except OSError as error:
        print(f"The notebook operation failed: {type(error).__name__}: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
