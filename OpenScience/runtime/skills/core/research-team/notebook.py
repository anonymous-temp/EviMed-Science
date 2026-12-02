#!/usr/bin/env python3
"""The research team's notebook: one JSON line per entry in research/<id>/notebook.jsonl.

Every command records facts the program establishes itself -- a file's hash, a script's exit code, the value at a key
of a run's results, whether a re-run in a fresh directory gave the same numbers -- and never a judgement. Whether a
finding is verified, what stage the work is at and what the page shows are decided by the platform from this file
(@evimed/domain researchTeam.mjs); `status` prints a short orientation for the next step.

Commands (all paths workspace-relative; run from the workspace root, or pass --workspace):

  status   --dir research/<id> [--json]
  init     --dir research/<id> --question TEXT [--type verification|own-data|experiment|triangulation|simulation|methods-note|open]
  evidence --dir D --file evidence.json
  plan     --dir D --file plan.json [--amend --reason TEXT]
  data     --dir D --path FILE --source TEXT [--note TEXT]
  run      --dir D --id R1 --interpreter python|r --script FILE [--input FILE ...] --results FILE.json [--arg A ...] [--purpose TEXT]
  engine   --dir D --id R2 --engine METHOD --job JOB_ID --results FILE.json [--input FILE ...] [--purpose TEXT] [--package DIR]
  finding  --dir D --file finding.json
  figure   --dir D --id G1 --run R1 --path FILE --caption TEXT
  rerun    --dir D --run R1 [--timeout SECONDS]
  deliver  --dir D --path FILE [--title TEXT] [--template FILE] [--version RESULT_VERSION_ID] [--format report|manuscript|letter|gap]
  review   --dir D --path FILE [--issues N] [--summary TEXT] [--of ENTRY_ID] [--answers yes|partly|no]
  blocked  --dir D --question Q1 --route ROUTE --reason TEXT [--need TEXT ...]
  ask      --dir D --question Q1 --text TEXT [--need TEXT ...]
  decision --dir D --text TEXT [--by pi|secretary]
  note     --dir D --text TEXT [--by MEMBER]
  close    --dir D --summary TEXT
"""
from __future__ import annotations

import argparse
from collections.abc import Callable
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
TYPES = ("verification", "own-data", "experiment", "triangulation", "simulation", "methods-note", "open")
ROUTES = ("own-data", "public-data", "literature", "engine", "simulation")
NOTEBOOK_ENTRY_KINDS = ("question", "evidence", "plan", "data", "run", "finding", "figure", "check",
                        "deliverable", "review", "blocked", "ask", "decision", "note", "close")
QUESTION_ID = re.compile(r"Q[0-9]{1,2}")
SIMULATION_TYPES = ("simulation", "methods-note")
SIMULATION_REFUSAL = "A question about real data is not answered by a simulation; take another route or record it blocked."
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
            if isinstance(value, dict) and value.get("v") == VERSION and value.get("kind") in NOTEBOOK_ENTRY_KINDS:
                found.append(value)
        return found

    def append(self, kind: str, fields: dict | Callable[[list], dict], by: str | None = None) -> dict:
        self.dir.mkdir(parents=True, exist_ok=True)
        with open(self.file, "a+", encoding="utf-8") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            try:
                # A state-dependent write validates against the entries it will follow.
                if callable(fields):
                    fields = fields(self.entries())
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


def bounded_text(value, label: str, limit: int, *, required=False) -> str:
    if not isinstance(value, str) or len(value.strip()) > limit or (required and not value.strip()):
        condition = "non-empty text" if required else "text"
        raise Refused(f"{label} must be {condition} of at most {limit} characters.")
    return value.strip()


def bounded_list(value, label: str, limit: int, *, minimum=0) -> list:
    if not isinstance(value, list) or not minimum <= len(value) <= limit:
        count = f"{minimum} to {limit}" if minimum else f"at most {limit}"
        raise Refused(f"{label} must be a list of {count} items.")
    return value


def text_list(value, label: str, count: int, length: int) -> list:
    return [bounded_text(item, f"{label}[{index}]", length) for index, item in enumerate(bounded_list(value, label, count))]


DOI = re.compile(r"(?:doi:\s*|https://doi\.org/)?(10\.[0-9]{4,9}/\S+)", re.IGNORECASE)
PMID = re.compile(r"(?:PMID:?\s*)?([0-9]{1,9})", re.IGNORECASE)
NCT = re.compile(r"NCT[0-9]{8}")
CHICTR = re.compile(r"ChiCTR[-A-Za-z0-9]{4,30}")


def source_id(value: str) -> tuple[str, str]:
    for kind, pattern in (("doi", DOI), ("pmid", PMID)):
        match = pattern.fullmatch(value)
        if match:
            return match[1], kind
    if NCT.fullmatch(value):
        return value, "nct"
    if CHICTR.fullmatch(value):
        return value, "chictr"
    return value, "url" if re.match(r"https?://", value, re.IGNORECASE) else "other"


def plan_questions(plan: dict, research_type: str | None) -> list:
    if "questions" in plan:
        return plan["questions"]
    if research_type in ("own-data", "experiment"):
        route = "own-data"
    elif research_type in SIMULATION_TYPES:
        route = "simulation"
    else:
        route = "literature"
    return [{"id": "Q1", "text": plan.get("question", ""), "route": route, "needs": [], "primary": True}]


def current_findings(entries: list) -> dict:
    findings = {entry["findingId"]: entry for entry in entries if entry.get("findingId")}
    # Only a finding as it now stands retires another, and never itself ("F1 supersedes F1" is F1 recorded again).
    retired = {entry.get("supersedes") for key, entry in findings.items() if entry.get("supersedes") and entry.get("supersedes") != key}
    return {key: entry for key, entry in findings.items() if key not in retired}


class NotebookState:
    def __init__(self, entries: list):
        self.by_kind = {}
        for entry in entries:
            self.by_kind.setdefault(entry["kind"], []).append(entry)
        self.question = (self.by_kind.get("question") or [{}])[0]
        self.plans = self.by_kind.get("plan", [])
        research_type = self.question.get("type")
        self.questions = {item["id"]: item for item in plan_questions(self.plans[-1], research_type)} if self.plans else {}
        self.first_routes = {item["id"]: item["route"] for item in plan_questions(self.plans[0], research_type)} if self.plans else {}
        self.findings = current_findings(self.by_kind.get("finding", []))
        self.answered_by = {question: [] for question in self.questions}
        # An old plan (no questions) reads as one question Q1 that every finding answers, until a finding names what it answers.
        legacy = bool(self.plans) and not isinstance(self.plans[-1].get("questions"), list)
        implicit = legacy and not any("answers" in entry for entry in self.by_kind.get("finding", []))
        for finding_id, entry in self.findings.items():
            for question in (["Q1"] if implicit else dict.fromkeys(entry.get("answers", []))):
                if question in self.questions and (entry.get("findingKind") != "simulated" or self.first_routes.get(question) == "simulation"):
                    self.answered_by[question].append(finding_id)
        self.blocked_routes = {question: set() for question in self.questions}
        for entry in self.by_kind.get("blocked", []):
            question, route = entry.get("question"), entry.get("route")
            if question in self.questions and route in ROUTES:
                self.blocked_routes[question].add(route)
        self.open_asks = {}
        self.last_deliverable = -1
        self.last_review = -1
        self.last_close = -1
        for index, entry in enumerate(entries):
            kind = entry["kind"]
            if kind == "ask":
                question = entry.get("question")
                self.open_asks.pop(question, None)
                self.open_asks[question] = entry
            elif kind in ("decision", "note") and entry.get("by") == "pi":
                self.open_asks.clear()
            elif kind == "deliverable":
                self.last_deliverable = index
            elif kind == "review":
                self.last_review = index
            elif kind == "close":
                self.last_close = index
        self.primary = [key for key, item in self.questions.items() if item["primary"]]
        self.unresolved = [key for key in self.primary if not self.answered_by[key] and len(self.blocked_routes[key]) < 2]
        # A gap report (no question could be answered) has nothing a reviewer could check, so it closes without one.
        latest = entries[self.last_deliverable] if self.last_deliverable >= 0 else {}
        self.reviewed = self.last_deliverable >= 0 and (self.last_review > self.last_deliverable or len(self.by_kind.get("review", [])) >= 2
                                                        or latest.get("format") == "gap")

    def require_question(self, question: str):
        if question not in self.questions:
            raise Refused(f"{question} is not in the latest plan; use a question id from the plan.")

    def close_requirements(self) -> list:
        missing = []
        if self.last_deliverable < 0:
            missing.append("a deliverable")
        if not self.reviewed:
            missing.append("a review after the latest deliverable or two recorded reviews")
        if self.open_asks:
            missing.append("the person's answer to the open ask")
        if self.unresolved:
            missing.append("a finding answering or two blocked routes for " + ", ".join(self.unresolved))
        return missing


# ---- commands ---------------------------------------------------------------------------------------------------


def cmd_init(notebook: Notebook, args):
    if notebook.entries():
        raise Refused("This notebook already has entries; it was set up when the research started.")
    kind = args.type if args.type in TYPES else "open"
    return notebook.append("question", {"text": args.question.strip()[:4000], "type": kind}, "pi")


def cmd_evidence(notebook: Notebook, args):
    evidence = read_json(inside(notebook.root, args.file, "evidence file"), "evidence file")
    if not isinstance(evidence, dict):
        raise Refused("The evidence file must be one JSON object.")
    summary = bounded_text(evidence.get("summary"), "evidence summary", 2000, required=True)
    sources, searches = [], []
    for item in bounded_list(evidence.get("sources", []), "sources", 40):
        if not isinstance(item, dict):
            raise Refused("Each source must be an object with an id and title.")
        identifier, kind = source_id(bounded_text(item.get("id"), "source id", 200, required=True))
        sources.append({"id": identifier, "title": bounded_text(item.get("title", ""), "source title", 400), "idKind": kind})
    for item in bounded_list(evidence.get("searches", []), "searches", 20):
        if not isinstance(item, dict) or type(item.get("hits")) is not int or item["hits"] < 0:
            raise Refused("Each search must record its tool, query and a non-negative integer for hits.")
        searches.append({"tool": bounded_text(item.get("tool"), "search tool", 60),
                         "query": bounded_text(item.get("query"), "search query", 400), "hits": item["hits"]})
    if not sources and not searches:
        raise Refused("Record the searches you ran, even one that found nothing.")
    fields = {"summary": summary, "known": text_list(evidence.get("known", []), "known", 20, 600),
              "gap": bounded_text(evidence.get("gap", ""), "gap", 1200), "sources": sources, "searches": searches}
    return notebook.append("evidence", fields, "intel")


def new_plan_questions(plan: dict, state: NotebookState) -> list:
    items = bounded_list(plan.get("questions"), "questions", 12, minimum=1)
    default_primary = not any(isinstance(item, dict) and "primary" in item for item in items)
    questions = {}
    for index, item in enumerate(items):
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not QUESTION_ID.fullmatch(item["id"]):
            raise Refused("Each question needs an id like Q1 (Q followed by one or two digits).")
        key, route = item["id"], item.get("route")
        if key in questions:
            raise Refused(f"Use unique question ids; {key} is repeated.")
        if route not in ROUTES:
            raise Refused(f"{key} needs a route: " + ", ".join(ROUTES) + ".")
        if "primary" in item and not isinstance(item["primary"], bool):
            raise Refused(f"{key} primary must be true or false.")
        primary = item.get("primary", default_primary and index == 0)
        if route == "simulation":
            if key in state.questions and state.first_routes.get(key) != "simulation" and state.questions[key]["route"] != "simulation":
                raise Refused(SIMULATION_REFUSAL)
            if key not in state.questions and state.question.get("type") not in SIMULATION_TYPES:
                primary = False
        questions[key] = {"id": key, "text": bounded_text(item.get("text"), f"{key} text", 600),
                          "route": route, "needs": text_list(item.get("needs", []), f"{key} needs", 20, 300), "primary": primary}
    if dropped := state.questions.keys() - questions.keys():
        raise Refused("Keep every earlier question id in an amendment: " + ", ".join(sorted(dropped)) + ".")
    if not any(item["primary"] for item in questions.values()):
        raise Refused("Keep at least one eligible question marked primary: true.")
    return list(questions.values())


def cmd_plan(notebook: Notebook, args):
    plan = read_json(inside(notebook.root, args.file, "plan file"), "plan file")
    if not isinstance(plan, dict):
        raise Refused("The plan file must be one JSON object.")
    missing = [field for field in PLAN_FIELDS if not plan.get(field)]
    if missing:
        raise Refused("The plan needs " + ", ".join(missing) + ". `falsification` is what result would show the hypothesis wrong; "
                      "`successCriterion` is how you will know the analysis answered the question (for a verification, "
                      "the published numbers it must reproduce and the tolerance).")
    def fields(entries: list) -> dict:
        state = NotebookState(entries)
        previous = state.plans
        if previous and not args.amend:
            raise Refused("A plan is already recorded (" + previous[-1]["id"] + "). A change is an amendment: pass --amend --reason "
                          "with what changed and why; the first plan stays on record.")
        if args.amend and not (args.reason or "").strip():
            raise Refused("An amendment needs --reason.")
        if args.amend and not previous:
            raise Refused("Record the first plan before using --amend.")
        record = {key: plan[key] for key in PLAN_FIELDS}
        record["questions"] = new_plan_questions(plan, state)
        published = []
        for item in plan.get("published") or []:
            if isinstance(item, dict) and item.get("label") and item.get("value") is not None:
                published.append({"label": str(item["label"])[:200], "value": float(as_number(item["value"], "published value")), "source": str(item.get("source", ""))[:300]})
        record["published"] = published
        canonical = json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
        record["sha256"] = hashlib.sha256(canonical).hexdigest()
        if args.amend:
            record["amends"] = previous[-1]["id"]
            record["reason"] = args.reason.strip()[:1200]
        return record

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
    if args.package is not None:
        package = inside(notebook.root, args.package, "engine package", must_exist=False)
        if not package.is_dir():
            raise Refused("--package must name an existing workspace directory.")
        fields["package"] = relative(notebook.root, package)
    return notebook.append("run", fields, "stats")


def cmd_finding(notebook: Notebook, args):
    finding = read_json(inside(notebook.root, args.file, "finding file"), "finding file")
    if not isinstance(finding, dict) or not str(finding.get("statement", "")).strip():
        raise Refused("A finding is one JSON object with a statement.")
    kind = finding.get("kind", "computed")
    if kind not in FINDING_KINDS:
        raise Refused("kind is one of " + ", ".join(FINDING_KINDS) + ".")
    runs = notebook.runs()
    state = NotebookState(notebook.entries())
    answers = []
    if "answers" in finding:
        answers = bounded_list(finding["answers"], "answers", 10)
        for question in answers:
            if not isinstance(question, str):
                raise Refused("Each answer must name a question id from the latest plan.")
            state.require_question(question)
            if kind == "simulated" and state.first_routes.get(question) != "simulation":
                raise Refused(SIMULATION_REFUSAL)
    existing = state.by_kind.get("finding", [])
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
    if "answers" in finding:
        fields["answers"] = answers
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


def cmd_blocked(notebook: Notebook, args):
    state = NotebookState(notebook.entries())
    state.require_question(args.question)
    if args.route not in ROUTES:
        raise Refused("--route must be one of " + ", ".join(ROUTES) + ".")
    fields = {"question": args.question, "route": args.route, "reason": bounded_text(args.reason, "--reason", 1200, required=True),
              "needs": text_list(args.need or [], "--need", 20, 300)}
    return notebook.append("blocked", fields, "secretary")


def cmd_ask(notebook: Notebook, args):
    state = NotebookState(notebook.entries())
    state.require_question(args.question)
    if len(state.blocked_routes[args.question]) < 2:
        raise Refused("Before asking, record which routes you tried with notebook.py blocked; at least two.")
    fields = {"question": args.question, "text": bounded_text(args.text, "--text", 1200, required=True),
              "needs": text_list(args.need or [], "--need", 20, 300)}
    return notebook.append("ask", fields, "secretary")


def cmd_figure(notebook: Notebook, args):
    if not ID_PATTERN.fullmatch(args.id):
        raise Refused("--id is a short name like G1.")
    if args.run not in notebook.runs():
        raise Refused(f"No run {args.run} is recorded; record the figure's run first.")
    path = inside(notebook.root, args.path, "figure file")
    if not path.is_relative_to(notebook.dir.resolve()):
        raise Refused("Save the figure file inside this research directory.")
    if path.suffix.lower() not in (".png", ".svg", ".jpg", ".jpeg", ".pdf"):
        raise Refused("Save the figure as .png, .svg, .jpg, .jpeg or .pdf.")
    fields = {"figureId": args.id, "run": args.run, "path": relative(notebook.root, path),
              "sha256": sha256(path), "bytes": path.stat().st_size, "caption": bounded_text(args.caption, "--caption", 600)}
    return notebook.append("figure", fields, "stats")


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
REPORT_IDENTIFIERS = re.compile(
    # A PMID in prose counts only when it is written as one ("PMID: 12345678"): a bare number is a number.
    rf"(?<!\w)(?:{DOI.pattern}|{NCT.pattern}(?!\w)|PMID:?\s*[0-9]{{1,9}}(?!\w|\.[0-9]))",
    re.IGNORECASE,
)


def unrecorded_identifiers(state: NotebookState, text: str) -> list:
    recorded = set()
    for entry in state.by_kind.get("evidence", []) + state.by_kind.get("finding", []):
        for source in entry.get("sources", []):
            identifier, kind = source_id(source["id"].strip())
            if kind in ("doi", "pmid", "nct"):
                recorded.add(identifier.casefold())
    missing = []
    for match in REPORT_IDENTIFIERS.finditer(text):
        literal = match[0].rstrip(".,;:\"'\x60>*")
        # Remove citation wrappers while keeping parentheses that belong to a DOI suffix.
        while literal and literal[-1] in ")]}":
            closing = literal[-1]
            opening = {")": "(", "]": "[", "}": "{"}[closing]
            if literal.count(closing) <= literal.count(opening):
                break
            literal = literal[:-1].rstrip(".,;:")
        identifier, kind = source_id(literal)
        key = identifier.casefold()
        if kind in ("doi", "pmid", "nct") and key not in recorded:
            missing.append(identifier)
            recorded.add(key)
            if len(missing) == 40:
                break
    return missing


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
    def fields(entries: list) -> dict:
        state = NotebookState(entries)
        if args.format != "gap" and not any(state.answered_by[key] for key in state.primary):
            raise Refused("No question is answered yet; record findings that answer one, or deliver a gap report with --format gap.")
        path = inside(notebook.root, args.path, "deliverable")
        record = {"path": relative(notebook.root, path), "sha256": sha256(path), "title": (args.title or path.stem).strip()[:300],
                  "format": args.format}
        if args.template:
            record["template"] = relative(notebook.root, inside(notebook.root, args.template, "template"))
        if args.version:
            record["versionId"] = args.version.strip()[:80]
        return record

    entry = notebook.append("deliverable", fields, "writer")
    try:
        text = (notebook.root / entry["path"]).read_text(encoding="utf-8", errors="replace")
    except OSError:
        text = ""
    entry["untraced"] = untraced_decimals(notebook, text)
    entry["identifiersNotInNotebook"] = unrecorded_identifiers(NotebookState(notebook.entries()), text)
    return entry


def cmd_review(notebook: Notebook, args):
    def fields(entries: list) -> dict:
        state = NotebookState(entries)
        if len(state.by_kind.get("review", [])) >= 2:
            raise Refused("Two reviews are on record: answer what is open with decisions, then close.")
        if not any(state.answered_by.values()):
            raise Refused("Nothing to review yet; record a finding that answers a question.")
        path = inside(notebook.root, args.path, "review")
        record = {"path": relative(notebook.root, path), "sha256": sha256(path)}
        if args.issues is not None:
            record["issues"] = max(0, int(args.issues))
        if args.summary:
            record["summary"] = args.summary.strip()[:2000]
        if args.of:
            record["of"] = args.of.strip()[:40]
        if args.answers is not None:
            record["answers"] = args.answers
        return record

    return notebook.append("review", fields, "reviewer")


def cmd_text(notebook: Notebook, args, kind: str, default_by: str):
    if not (args.text or "").strip():
        raise Refused("--text is required.")
    by = args.by if getattr(args, "by", None) in MEMBERS else default_by
    return notebook.append(kind, {"text": args.text.strip()[:4000]}, by)


def cmd_close(notebook: Notebook, args):
    def fields(entries: list) -> dict:
        missing = NotebookState(entries).close_requirements()
        if missing:
            raise Refused("The research cannot be closed without " + " and ".join(missing) + ".")
        return {"summary": args.summary.strip()[:2000]}

    return notebook.append("close", fields, "secretary")


def status(notebook: Notebook) -> dict:
    state = NotebookState(notebook.entries())
    by_kind = state.by_kind
    runs = {entry.get("runId"): entry for entry in by_kind.get("run", [])}
    reran = {entry.get("run"): entry.get("outcome") for entry in by_kind.get("check", []) if entry.get("check") == "rerun"}
    findings = state.findings
    unbound = [f"{key}: {number.get('label')}" for key, entry in findings.items() for number in entry.get("numbers", []) if number.get("matches") is False]
    used = {run for entry in findings.values() for run in [*entry.get("runs", []), *(number.get("run") for number in entry.get("numbers", []))] if run}
    not_rerun = sorted(run for run in used if run in runs and not runs[run].get("engine") and run not in reran)
    differs = sorted(run for run in used if reran.get(run) in ("differs", "failed"))
    unsettled = [key for key, entry in findings.items() if not entry.get("falsification") and entry.get("findingKind") != "literature"]
    open_ask = next(reversed(state.open_asks.values()))["text"] if state.open_asks else None
    closed = state.last_close > state.last_deliverable and not state.close_requirements()
    outcome = None
    if closed:
        step = "done"
        answered = sum(bool(state.answered_by[key]) for key in state.primary)
        outcome = "unanswered" if not answered else "answered" if answered == len(state.primary) else "partial"
    elif state.open_asks:
        step = "ask: wait for the person's answer"
    elif not by_kind.get("evidence") and not state.plans:
        step = "evidence: search what is already known and record sources and searches with notebook.py evidence"
    elif not state.plans:
        step = "plan: record the plan before analysing outcome data"
    elif not any(by_kind.get(kind) for kind in ("data", "run", "finding")):
        step = "data: gather inputs or record the route blocked before taking the next route"
    elif state.unresolved:
        step = "analysis: answer the open primary questions, or record the route blocked and try the next one"
    elif not_rerun or unsettled:
        step = "verify: rerun " + ", ".join(not_rerun) if not_rerun else "verify: settle the falsification outcome of " + ", ".join(unsettled)
    elif state.last_deliverable < 0:
        step = "write: render the report from the runs and record it with deliver"
    elif not state.reviewed:
        step = "review: have a reviewer that sees only the notebook and the deliverable review it"
    else:
        step = "review: answer any open review issues with decisions, then close"
    questions = []
    for key, item in state.questions.items():
        answered_by = state.answered_by[key]
        blocked = state.blocked_routes[key]
        if answered_by:
            question_state = "answered"
        elif key in state.open_asks:
            question_state = "asked"
        else:
            question_state = "blocked" if len(blocked) >= 2 else "trying" if blocked else "open"
        questions.append({"id": key, "route": item["route"], "primary": item["primary"], "state": question_state,
                          "answeredBy": answered_by, "blockedRoutes": [route for route in ROUTES if route in blocked]})
    question = state.question
    return {"dir": notebook.directory, "question": question.get("text"), "type": question.get("type"),
            "counts": {kind: len(items) for kind, items in by_kind.items()}, "plan": bool(by_kind.get("plan")),
            "runs": sorted(runs), "findings": sorted(key for key in findings if key), "unboundNumbers": unbound[:20],
            "runsToRerun": not_rerun, "rerunsThatDiffer": differs, "unsettledFindings": unsettled, "next": step,
            "questions": questions, "outcome": outcome, "openAsk": open_ask}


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
    command("evidence").add_argument("--file", required=True)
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
    sub.add_argument("--input", action="append"); sub.add_argument("--purpose"); sub.add_argument("--package")
    command("finding").add_argument("--file", required=True)
    sub = command("figure")
    for flag in ("--id", "--run", "--path", "--caption"):
        sub.add_argument(flag, required=True)
    sub = command("rerun"); sub.add_argument("--run", required=True); sub.add_argument("--timeout", type=int, default=600)
    sub = command("deliver"); sub.add_argument("--path", required=True); sub.add_argument("--title"); sub.add_argument("--template"); sub.add_argument("--version")
    sub.add_argument("--format", choices=("report", "manuscript", "letter", "gap"), default="report")
    sub = command("review"); sub.add_argument("--path", required=True); sub.add_argument("--issues", type=int); sub.add_argument("--summary"); sub.add_argument("--of")
    sub.add_argument("--answers", choices=("yes", "partly", "no"))
    sub = command("blocked"); sub.add_argument("--question", required=True); sub.add_argument("--route", required=True)
    sub.add_argument("--reason", required=True); sub.add_argument("--need", action="append")
    sub = command("ask"); sub.add_argument("--question", required=True); sub.add_argument("--text", required=True)
    sub.add_argument("--need", action="append")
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
        handlers = {"init": cmd_init, "evidence": cmd_evidence, "plan": cmd_plan, "data": cmd_data, "run": cmd_run,
                    "engine": cmd_engine, "figure": cmd_figure, "deliver": cmd_deliver, "review": cmd_review,
                    "blocked": cmd_blocked, "ask": cmd_ask, "close": cmd_close,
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
        if args.command == "deliver":
            report["identifiersNotInNotebook"] = entry["identifiersNotInNotebook"]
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
