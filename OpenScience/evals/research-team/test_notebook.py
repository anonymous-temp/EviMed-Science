"""The research team's notebook helper, run as the runtime runs it (a subprocess in a workspace)."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

NOTEBOOK = Path(__file__).resolve().parents[2] / "runtime/skills/core/research-team/notebook.py"
DIR = "research/rt-test0001"

ANALYSIS = """
import csv, json, os
rows = list(csv.DictReader(open("research/rt-test0001/data/studies.csv")))
effects = [float(row["yi"]) for row in rows]
os.makedirs("research/rt-test0001/runs/R1", exist_ok=True)
json.dump({"pooled": {"mean": sum(effects) / len(effects), "n": len(effects)}}, open("research/rt-test0001/runs/R1/results.json", "w"))
"""
RANDOM = """
import json, os, random
os.makedirs("research/rt-test0001/runs/R2", exist_ok=True)
json.dump({"draw": random.random()}, open("research/rt-test0001/runs/R2/results.json", "w"))
"""
UNRECORDED = """
import json, os
value = float(open("research/rt-test0001/data/secret.txt").read())
os.makedirs("research/rt-test0001/runs/R3", exist_ok=True)
json.dump({"value": value}, open("research/rt-test0001/runs/R3/results.json", "w"))
"""
PLAN = {"question": "Does the pooled mean exceed 0.2?", "hypotheses": ["mean > 0.2"], "target": "pooled mean", "design": "re-analysis",
        "data": ["studies.csv"], "methods": ["arithmetic mean"], "falsification": ["mean <= 0.2"], "successCriterion": "reproduce 0.30 within 0.005",
        "questions": [{"id": "Q1", "text": "Does the pooled mean exceed 0.2?", "route": "literature"}],
        "published": [{"label": "mean", "value": 0.30, "source": "doi:10.1/x"}]}


class NotebookTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / DIR / "data").mkdir(parents=True)
        (self.root / DIR / "analysis").mkdir(parents=True)
        (self.root / DIR / "data/studies.csv").write_text("id,yi\na,0.2\nb,0.3\nc,0.4\n")
        (self.root / DIR / "analysis/meta.py").write_text(ANALYSIS)

    def tearDown(self):
        self.tmp.cleanup()

    def nb(self, *args, check=True):
        result = subprocess.run([sys.executable, str(NOTEBOOK), "--workspace", str(self.root), *args], capture_output=True, text=True,
                                env={**os.environ, "EVIMED_CAPABILITY_SKILLS_DIR": ""})
        if check and result.returncode not in (0, 3):
            self.fail(f"{args[0]} exited {result.returncode}: {result.stderr}")
        return result

    def write(self, name, value):
        path = self.root / DIR / name
        path.write_text(json.dumps(value) if not isinstance(value, str) else value)
        return f"{DIR}/{name}"

    def entries(self):
        return [json.loads(line) for line in (self.root / DIR / "notebook.jsonl").read_text().splitlines()]

    def command(self, name, *args, check=True):
        return self.nb(name, "--dir", DIR, *args, check=check)

    def refused(self, message, name, *args):
        result = self.command(name, *args, check=False)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn(message, result.stderr)

    def plan(self, *questions, amend=False):
        args = ("--amend", "--reason", "New route or question") if amend else ()
        return self.command("plan", "--file", self.write("plan.json", {**PLAN, "questions": list(questions)}), *args)

    def question(self, key="Q1", route="own-data", **fields):
        return {"id": key, "text": f"Question {key}", "route": route, **fields}

    def finding(self, *answers, **fields):
        return self.command("finding", "--file", self.write("finding.json", {
            "statement": "Recorded result.", "kind": "literature", "answers": list(answers), **fields,
        }))

    def block(self, question, *routes):
        for route in routes:
            self.command("blocked", "--question", question, "--route", route, "--reason", "No usable input.", "--need", "Input table")

    def status(self):
        return json.loads(self.command("status", "--json").stdout)

    def test_a_directory_outside_research_is_refused(self):
        result = self.nb("status", "--dir", "research/../etc", check=False)
        self.assertEqual(result.returncode, 2)

    def test_register_a_tooluniverse_capture_as_data(self):
        self.command("init", "--question", "q", "--type", "verification")
        relative = f".evimed-sources/tooluniverse/EuropePMC_search_articles/{'a' * 64}/result.json"
        path = self.root / relative
        payload = b'{ "result": {"structuredContent": {"value": 1.2500e-3}} }\n'
        path.parent.mkdir(parents=True)
        path.write_bytes(payload)

        source = "tooluniverse:EuropePMC_search_articles query=sample"
        result = self.command("data", "--path", relative, "--source", source)
        self.assertEqual(result.returncode, 0, result.stderr)
        entry = self.entries()[-1]
        self.assertEqual(entry["kind"], "data")
        self.assertEqual(entry["path"], relative)
        self.assertEqual(entry["sha256"], hashlib.sha256(payload).hexdigest())
        self.assertEqual(entry["bytes"], len(payload))
        self.assertEqual(entry["source"], source)
        self.assertEqual(path.read_bytes(), payload)

    def test_the_plan_needs_its_falsification_and_a_second_plan_is_an_amendment(self):
        self.nb("init", "--dir", DIR, "--question", "q", "--type", "verification")
        incomplete = self.nb("plan", "--dir", DIR, "--file", self.write("p0.json", {**PLAN, "falsification": []}), check=False)
        self.assertEqual(incomplete.returncode, 2)
        self.assertIn("falsification", incomplete.stderr)
        self.nb("plan", "--dir", DIR, "--file", self.write("p1.json", PLAN))
        again = self.nb("plan", "--dir", DIR, "--file", self.write("p2.json", PLAN), check=False)
        self.assertEqual(again.returncode, 2)
        self.nb("plan", "--dir", DIR, "--file", self.write("p3.json", PLAN), "--amend", "--reason", "added a study")
        plans = [entry for entry in self.entries() if entry["kind"] == "plan"]
        self.assertEqual(len(plans), 2)
        self.assertEqual(plans[1]["amends"], plans[0]["id"])
        self.assertRegex(plans[0]["sha256"], r"^[a-f0-9]{64}$")

    def test_a_run_a_bound_finding_a_rerun_and_the_close(self):
        self.nb("init", "--dir", DIR, "--question", "q", "--type", "verification")
        self.nb("plan", "--dir", DIR, "--file", self.write("plan.json", PLAN))
        self.nb("data", "--dir", DIR, "--path", f"{DIR}/data/studies.csv", "--source", "Table 2")
        run = self.nb("run", "--dir", DIR, "--id", "R1", "--script", f"{DIR}/analysis/meta.py", "--input", f"{DIR}/data/studies.csv",
                      "--results", f"{DIR}/runs/R1/results.json", "--purpose", "pooled mean")
        self.assertEqual(run.returncode, 0, run.stderr)
        recorded = [entry for entry in self.entries() if entry["kind"] == "run"][0]
        self.assertFalse(recorded["exploratory"])
        self.assertEqual(recorded["results"]["path"], f"{DIR}/runs/R1/results.json")
        self.assertEqual(self.entries()[2]["rows"], 3)
        good = self.nb("finding", "--dir", DIR, "--file", self.write("f1.json", {"statement": "The pooled mean is 0.30.", "kind": "reproduced", "runs": ["R1"], "answers": ["Q1"],
            "numbers": [{"label": "mean", "value": 0.30, "run": "R1", "key": "pooled.mean", "published": 0.30}, {"label": "n", "value": 3, "run": "R1", "key": "pooled.n"}],
            "falsification": {"criterion": "mean <= 0.2", "outcome": "supported"}}))
        self.assertEqual(good.returncode, 0, good.stdout)
        finding = [entry for entry in self.entries() if entry["kind"] == "finding"][0]
        self.assertTrue(all(number["matches"] for number in finding["numbers"]))
        self.assertTrue(finding["numbers"][0]["agrees"])
        wrong = self.nb("finding", "--dir", DIR, "--file", self.write("f2.json", {"id": "F2", "statement": "x", "numbers": [{"label": "mean", "value": 0.35, "run": "R1", "key": "pooled.mean"}, {"label": "y", "value": 1, "run": "R1", "key": "nope"}]}))
        self.assertEqual(wrong.returncode, 3)
        self.assertEqual(len(json.loads(wrong.stdout)["problems"]), 2)
        rerun = self.nb("rerun", "--dir", DIR, "--run", "R1")
        self.assertEqual(json.loads(rerun.stdout)["outcome"], "identical", rerun.stdout)
        refused = self.nb("close", "--dir", DIR, "--summary", "done", check=False)
        self.assertEqual(refused.returncode, 2)
        (self.root / DIR / "report.md").write_text("The pooled mean is 0.30 (30.0%), not 0.42.\n")
        delivered = json.loads(self.nb("deliver", "--dir", DIR, "--path", f"{DIR}/report.md", "--title", "核验报告").stdout)
        self.assertEqual(delivered["decimalsNoRunHolds"], ["0.42"])
        self.assertEqual(self.nb("close", "--dir", DIR, "--summary", "done", check=False).returncode, 2)
        (self.root / DIR / "review.md").write_text("No issues.\n")
        self.nb("review", "--dir", DIR, "--path", f"{DIR}/review.md", "--issues", "0")
        self.assertEqual(self.nb("close", "--dir", DIR, "--summary", "done").returncode, 0)
        status = json.loads(self.nb("status", "--dir", DIR, "--json").stdout)
        self.assertEqual(status["next"], "done")

    def test_a_run_before_the_plan_is_exploratory_and_an_unseeded_rerun_differs(self):
        (self.root / DIR / "analysis/draw.py").write_text(RANDOM)
        self.nb("init", "--dir", DIR, "--question", "q")
        self.nb("run", "--dir", DIR, "--id", "R2", "--script", f"{DIR}/analysis/draw.py", "--results", f"{DIR}/runs/R2/results.json")
        self.assertTrue(self.entries()[-1]["exploratory"])
        rerun = self.nb("rerun", "--dir", DIR, "--run", "R2")
        self.assertEqual(rerun.returncode, 3)
        self.assertEqual(json.loads(rerun.stdout)["outcome"], "differs")

    def test_a_rerun_has_only_what_the_run_recorded(self):
        (self.root / DIR / "analysis/unrecorded.py").write_text(UNRECORDED)
        (self.root / DIR / "data/secret.txt").write_text("4.2")
        self.nb("init", "--dir", DIR, "--question", "q")
        self.nb("run", "--dir", DIR, "--id", "R3", "--script", f"{DIR}/analysis/unrecorded.py", "--results", f"{DIR}/runs/R3/results.json")
        rerun = self.nb("rerun", "--dir", DIR, "--run", "R3")
        outcome = json.loads(rerun.stdout)
        self.assertEqual(outcome["outcome"], "failed")
        self.assertIn("exit", outcome["detail"])

    def test_a_literature_finding_with_no_run_is_intels(self):
        self.nb("init", "--dir", DIR, "--question", "q")
        self.nb("finding", "--dir", DIR, "--file", self.write("f.json", {"statement": "No trial was retracted.", "kind": "null", "sources": [{"id": "pmid:1"}]}))
        self.assertEqual(self.entries()[-1]["by"], "intel")
        self.nb("finding", "--dir", DIR, "--file", self.write("g.json", {"id": "F9", "statement": "x", "kind": "literature", "by": "reviewer"}))
        self.assertEqual(self.entries()[-1]["by"], "reviewer")

    def test_a_run_id_is_never_rewritten(self):
        self.nb("init", "--dir", DIR, "--question", "q")
        args = ["run", "--dir", DIR, "--id", "R1", "--script", f"{DIR}/analysis/meta.py", "--input", f"{DIR}/data/studies.csv", "--results", f"{DIR}/runs/R1/results.json"]
        self.nb(*args)
        again = self.nb(*args, check=False)
        self.assertEqual(again.returncode, 2)
        self.assertIn("new id", again.stderr)

    def test_evidence_sources_are_classified_and_an_empty_search_counts(self):
        self.command("init", "--question", "q", "--type", "experiment")
        self.assertEqual(self.entries()[0]["type"], "experiment")
        self.assertTrue(self.status()["next"].startswith("evidence:"))
        identifiers = ["doi:10.1234/Article", "https://doi.org/10.1234/other", "10.1234/plain",
                       "PMID: 12345", "56789", "NCT00001234", "ChiCTR-1200", "https://example.test", "local-1"]
        self.command("evidence", "--file", self.write("evidence.json", {
            "summary": "What is known", "known": ["First result"], "gap": "Missing comparison",
            "sources": [{"id": identifier, "title": "Title"} for identifier in identifiers],
        }))
        entry = self.entries()[-1]
        self.assertEqual((entry["kind"], entry["by"]), ("evidence", "intel"))
        self.assertEqual((entry["summary"], entry["known"], entry["gap"]), ("What is known", ["First result"], "Missing comparison"))
        self.assertEqual([source["idKind"] for source in entry["sources"]],
                         ["doi", "doi", "doi", "pmid", "pmid", "nct", "chictr", "url", "other"])
        self.assertEqual([source["id"] for source in entry["sources"]], ["10.1234/Article", "10.1234/other", *identifiers[2:3], "12345", *identifiers[4:]])
        self.assertTrue(all(source["title"] == "Title" for source in entry["sources"]))
        search = {"tool": "pubmed_search", "query": "comparison", "hits": 0}
        self.command("evidence", "--file", self.write("update.json", {"summary": "Update", "searches": [search]}))
        self.assertEqual(self.entries()[-1]["searches"], [search])
        self.assertEqual(self.status()["counts"]["evidence"], 2)
        self.assertTrue(self.status()["next"].startswith("plan:"))

    def test_evidence_refuses_invalid_content(self):
        search = {"tool": "search", "query": "test", "hits": 0}
        cases = [
            ([], "JSON object"), ({"summary": " "}, "summary"), ({"summary": "x" * 2001}, "summary"),
            ({"summary": "x"}, "Record the searches"), ({"summary": "x", "searches": [{**search, "hits": -1}]}, "hits"),
            ({"summary": "x", "searches": [{**search, "hits": True}]}, "hits"),
            ({"summary": "x", "searches": [search] * 21}, "searches"),
            ({"summary": "x", "sources": [{"id": "x"}] * 41}, "sources"),
            ({"summary": "x", "sources": ["x"]}, "Each source"),
            ({"summary": "x", "sources": [{"id": "x" * 201}]}, "source id"),
            ({"summary": "x", "sources": [{"id": "x", "title": "x" * 401}]}, "source title"),
            ({"summary": "x", "searches": [{**search, "tool": "x" * 61}]}, "search tool"),
            ({"summary": "x", "searches": [{**search, "query": "x" * 401}]}, "search query"),
            ({"summary": "x", "searches": [search], "gap": "x" * 1201}, "gap"),
            ({"summary": "x", "searches": [search], "known": ["x"] * 21}, "known"),
            ({"summary": "x", "searches": [search], "known": ["x" * 601]}, "known[0]"),
        ]
        for value, message in cases:
            with self.subTest(message=message):
                self.refused(message, "evidence", "--file", self.write("evidence.json", value))

    def test_plan_questions_are_validated_and_hashed(self):
        self.command("init", "--question", "q", "--type", "experiment")
        q1, q2 = self.question(), self.question("Q2", "engine", needs=["A receipt"])
        invalid = [
            (None, "questions"), ([], "questions"), ([q1] * 13, "questions"),
            ([self.question("Q100")], "id"), ([q1, q1], "unique"),
            ([self.question(route="unknown")], "route"), ([{**q1, "primary": 1}], "true or false"),
            ([{**q1, "primary": False}, q2], "primary"), ([{**q1, "text": "x" * 601}], "text"),
            ([{**q1, "needs": ["x"] * 21}], "needs"), ([{**q1, "needs": ["x" * 301]}], "needs"),
        ]
        for questions, message in invalid:
            with self.subTest(message=message):
                plan = {**PLAN, "questions": questions}
                if questions is None:
                    del plan["questions"]
                self.refused(message, "plan", "--file", self.write("plan.json", plan))
        self.plan(q1, q2)
        entry = self.entries()[-1]
        self.assertEqual(entry["questions"], [{**q1, "needs": [], "primary": True}, {**q2, "primary": False}])
        fields = {key: entry[key] for key in PLAN}
        encoded = json.dumps(fields, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
        self.assertEqual(entry["sha256"], hashlib.sha256(encoded).hexdigest())
        self.assertTrue(self.status()["next"].startswith("data:"))
        self.command("data", "--path", f"{DIR}/data/studies.csv", "--source", "Table")
        self.assertTrue(self.status()["next"].startswith("analysis:"))

    def test_amendments_keep_ids_and_do_not_make_real_questions_simulated(self):
        self.command("init", "--question", "q", "--type", "own-data")
        q1 = self.question()
        self.plan(q1)
        q2 = self.question("Q2", "simulation", primary=True)
        for questions, message in [([self.question("Q2")], "Keep every earlier"), ([{**q1, "route": "simulation"}], "not answered by a simulation")]:
            with self.subTest(message=message):
                self.refused(message, "plan", "--file", self.write("amend.json", {**PLAN, "questions": questions}),
                             "--amend", "--reason", "Another route")
        self.plan({**q1, "text": "Rephrased", "primary": True}, q2, amend=True)
        self.assertEqual(self.entries()[-1]["questions"][1], {**q2, "needs": [], "primary": False})
        self.refused("not answered by a simulation", "finding", "--file", self.write("sim.json", {
            "statement": "Simulation", "kind": "simulated", "answers": ["Q2"],
        }))
        self.plan({**q1, "primary": True, "route": "public-data"}, q2, amend=True)
        self.assertEqual(self.entries()[-1]["questions"][1]["route"], "simulation")

    def test_simulated_answer_uses_first_plan_and_latest_question_ids(self):
        self.command("init", "--question", "q", "--type", "methods-note")
        self.assertEqual(self.entries()[0]["type"], "methods-note")
        self.plan(self.question("Q1", "simulation"), self.question("Q2"))
        self.plan(self.question("Q1", "literature"), self.question("Q2"), amend=True)
        for answers, message in [(["Q2"], "not answered by a simulation"), (["Q3"], "latest plan"),
                                 ([{}], "question id"), (["Q1"] * 11, "10 items"), ("Q1", "list")]:
            with self.subTest(answers=answers):
                self.refused(message, "finding", "--file", self.write("finding.json", {
                    "statement": "Result", "kind": "simulated", "answers": answers,
                }))
        self.finding("Q1", kind="simulated")
        self.assertEqual(self.entries()[-1]["answers"], ["Q1"])
        self.plan(self.question("Q1", "simulation"), self.question("Q2"), amend=True)
        self.assertEqual(self.status()["questions"][0]["answeredBy"], ["F1"])
        self.finding("Q1", id="F2", supersedes="F1")
        self.assertEqual(self.status()["questions"][0]["answeredBy"], ["F2"])

    def test_no_data_requires_two_distinct_routes_before_asking(self):
        self.command("init", "--question", "q", "--type", "own-data")
        self.plan(self.question())
        ask = ("--question", "Q1", "--text", "Please supply data.", "--need", "Data table")
        self.assertEqual(self.status()["questions"][0]["state"], "open")
        self.refused("at least two", "ask", *ask)
        self.refused("latest plan", "blocked", "--question", "Q9", "--route", "own-data", "--reason", "Unusable")
        self.refused("--route", "blocked", "--question", "Q1", "--route", "unknown", "--reason", "Unusable")
        self.refused("--reason", "blocked", "--question", "Q1", "--route", "own-data", "--reason", "x" * 1201)
        self.refused("--need", "blocked", "--question", "Q1", "--route", "own-data", "--reason", "Unusable", "--need", "x" * 301)
        self.block("Q1", "own-data", "own-data")
        self.assertEqual(self.status()["questions"][0]["state"], "trying")
        self.refused("at least two", "ask", *ask)
        self.block("Q1", "public-data")
        blocked = self.entries()[-1]
        self.assertEqual((blocked["by"], blocked["question"], blocked["route"], blocked["reason"], blocked["needs"]),
                         ("secretary", "Q1", "public-data", "No usable input.", ["Input table"]))
        self.assertEqual(self.status()["questions"], [{"id": "Q1", "route": "own-data", "primary": True, "state": "blocked",
                                                       "answeredBy": [], "blockedRoutes": ["own-data", "public-data"]}])
        self.refused("latest plan", "ask", "--question", "Q9", "--text", "Please supply data.")
        self.refused("--text", "ask", "--question", "Q1", "--text", "x" * 1201)
        self.refused("--need", "ask", *ask, "--need", "x" * 301)
        self.command("ask", *ask)
        entry = self.entries()[-1]
        self.assertEqual((entry["by"], entry["question"], entry["text"], entry["needs"]), ("secretary", "Q1", "Please supply data.", ["Data table"]))
        self.assertEqual(self.status()["next"], "ask: wait for the person's answer")
        self.assertEqual(self.status()["questions"][0]["state"], "asked")
        self.assertEqual(self.status()["openAsk"], "Please supply data.")
        self.assertIsNone(self.status()["outcome"])
        self.command("note", "--text", "Still waiting.", "--by", "secretary")
        self.assertEqual(self.status()["openAsk"], "Please supply data.")
        self.command("decision", "--text", "No private data.", "--by", "pi")
        self.assertIsNone(self.status()["openAsk"])
        self.assertEqual(self.status()["questions"][0]["state"], "blocked")
        self.command("ask", *ask)
        self.command("note", "--text", "No other data.", "--by", "pi")
        self.assertIsNone(self.status()["openAsk"])

    def test_engine_package_and_figure_are_workspace_bound(self):
        results = self.write("results.json", {"mean": 0.3})
        self.command("init", "--question", "q")
        engine = ("--id", "R1", "--engine", "meta_analysis", "--job", "J1", "--results", results)
        for package, message in [(results, "directory"), (f"{DIR}/missing", "directory"), ("../outside", "workspace-relative")]:
            self.refused(message, "engine", *engine, "--package", package)
        self.command("engine", *engine, "--package", f"{DIR}/data")
        self.assertEqual(self.entries()[-1]["package"], f"{DIR}/data")
        image = self.write("figure.svg", "<svg/>")
        outside = self.root / "figure.svg"
        outside.write_text("<svg/>")
        wrong = self.write("figure.txt", "Not an image")
        for key, run, path, caption, message in [
            ("bad id", "R1", image, "Figure", "--id"),
            ("G1", "R2", image, "Figure", "No run"),
            ("G1", "R1", f"{DIR}/missing.svg", "Figure", "does not exist"),
            ("G1", "R1", outside.name, "Figure", "research directory"),
            ("G1", "R1", wrong, "Figure", ".png"),
            ("G1", "R1", image, "x" * 601, "--caption"),
        ]:
            with self.subTest(message=message):
                self.refused(message, "figure", "--id", key, "--run", run, "--path", path, "--caption", caption)
        for caption in ("Figure", "Updated figure"):
            self.command("figure", "--id", "G1", "--run", "R1", "--path", image, "--caption", caption)
        entry = self.entries()[-1]
        self.assertEqual((entry["kind"], entry["by"], entry["figureId"], entry["run"], entry["path"], entry["caption"], entry["bytes"]),
                         ("figure", "stats", "G1", "R1", image, "Updated figure", 6))
        self.assertEqual(entry["sha256"], hashlib.sha256(b"<svg/>").hexdigest())

    def test_deliver_traces_the_same_report_numbers_as_the_page(self):
        example = json.loads((CONTRACT / "report-numbers.json").read_text())
        self.command("init", "--question", "q")
        path = self.write("results.json", example["results"])
        self.command("engine", "--id", "R1", "--engine", "meta", "--job", "job-rt-1", "--results", path)
        self.command("finding", "--file", self.write("bound.json", {"statement": "Heterogeneity", "runs": ["R1"],
                                                                     "numbers": [example["finding"]]}))
        report = self.write("report.md", example["report"])
        reply = json.loads(self.command("deliver", "--path", report, "--format", "gap").stdout)
        self.assertEqual(reply["decimalsNoRunHolds"], example["missing"])

    def test_deliver_identifiers_are_compared_to_evidence_and_finding_sources(self):
        self.command("init", "--question", "q")
        self.plan(self.question())
        self.command("evidence", "--file", self.write("evidence.json", {"summary": "Known", "sources": [{"id": "doi:10.1234/one", "title": "One"}]}))
        self.finding("Q1", sources=[{"id": "pmid:123456789"}, {"id": "NCT00000001"}])
        self.assertTrue(self.status()["next"].startswith("write:"))
        report = self.write("report.md", "(https://doi.org/10.1234/One). PMID: 123456789, NCT00000001. "
                                         "[10.1234/two(foo)]. PMID: 987654321; NCT00000002. 987654321. 0.50")
        reply = json.loads(self.command("deliver", "--path", report, "--format", "letter").stdout)
        self.assertEqual(reply["identifiersNotInNotebook"], ["10.1234/two(foo)", "987654321", "NCT00000002"])
        self.assertEqual(self.entries()[-1]["format"], "letter")
        self.assertTrue(self.status()["next"].startswith("review:"))
        reply = json.loads(self.command("deliver", "--path", self.write("many.md", " ".join(f"NCT{i:08d}" for i in range(10, 60)))).stdout)
        self.assertEqual(len(reply["identifiersNotInNotebook"]), 40)
        self.assertEqual(self.entries()[-1]["format"], "report")

    def test_review_refuses_no_answers_or_a_third_review_and_two_reviews_allow_close(self):
        self.command("init", "--question", "q")
        self.plan(self.question())
        report = self.write("report.md", "Report.")
        review = self.write("review.md", "Review.")
        self.refused("Nothing to review", "review", "--path", review)
        self.refused("--format gap", "deliver", "--path", report)
        self.refused("invalid choice", "deliver", "--path", report, "--format", "summary")
        self.refused("invalid choice", "review", "--path", review, "--answers", "unknown")
        self.finding("Q1")
        self.command("deliver", "--path", report)
        self.command("review", "--path", review, "--answers", "partly")
        self.assertEqual(self.entries()[-1]["answers"], "partly")
        self.command("deliver", "--path", report)
        self.refused("a review after the latest deliverable", "close", "--summary", "Done")
        self.command("review", "--path", review, "--answers", "yes")
        self.command("deliver", "--path", report)
        self.refused("Two reviews are on record", "review", "--path", review)
        self.command("close", "--summary", "Done")
        self.assertEqual(self.status()["outcome"], "answered")

    def test_concurrent_reviews_cannot_exceed_the_limit(self):
        self.command("init", "--question", "q")
        self.plan(self.question())
        self.finding("Q1")
        path = self.write("review.md", "Review.")
        self.command("review", "--path", path, "--answers", "yes")
        with ThreadPoolExecutor(max_workers=2) as pool:
            reviews = [pool.submit(self.command, "review", "--path", path, "--answers", "yes", check=False) for _ in range(2)]
            results = [review.result() for review in reviews]
        self.assertEqual(sorted(result.returncode for result in results), [0, 2])
        self.assertEqual(sum(entry["kind"] == "review" for entry in self.entries()), 2)

    def test_gap_close_after_blocking_every_primary_question_and_reviewing_a_secondary_answer(self):
        self.command("init", "--question", "q")
        self.plan(self.question(primary=True), self.question("Q2", primary=True), self.question("Q3", "literature"))
        report = self.write("report.md", "Gap report.")
        review = self.write("review.md", "Primary questions unanswered.")
        self.refused("a deliverable", "close", "--summary", "Done")
        self.command("deliver", "--path", report, "--format", "gap")
        self.assertEqual(self.entries()[-1]["format"], "gap")
        self.refused("Nothing to review", "review", "--path", review, "--answers", "no")
        self.finding("Q3")
        self.refused("--format gap", "deliver", "--path", report, "--format", "manuscript")
        self.command("review", "--path", review, "--answers", "no")
        self.assertEqual(self.entries()[-1]["answers"], "no")
        self.block("Q1", "own-data", "public-data")
        self.refused("two blocked routes for Q2", "close", "--summary", "Done")
        self.block("Q2", "own-data", "public-data")
        self.command("ask", "--question", "Q2", "--text", "Any other data?")
        self.refused("the person's answer", "close", "--summary", "Done")
        self.command("note", "--text", "No data.", "--by", "pi")
        self.command("close", "--summary", "Done")
        self.assertEqual(self.status()["next"], "done")
        self.assertEqual(self.status()["outcome"], "unanswered")

    def test_partial_outcome_and_computed_finding_verification(self):
        self.command("init", "--question", "q")
        self.plan(self.question(primary=True), self.question("Q2", primary=True))
        self.finding("Q1", kind="computed")
        self.block("Q2", "own-data", "engine")
        self.assertTrue(self.status()["next"].startswith("verify:"))
        self.assertEqual(self.status()["unsettledFindings"], ["F1"])
        self.finding("Q1", id="F1", kind="computed", falsification={"criterion": "Criterion", "outcome": "supported"})
        self.assertTrue(self.status()["next"].startswith("write:"))
        self.command("deliver", "--path", self.write("report.md", "Partial report."))
        self.command("review", "--path", self.write("review.md", "Review."), "--answers", "partly")
        self.assertIsNone(self.status()["outcome"])
        self.command("close", "--summary", "Done")
        self.assertEqual(self.status()["outcome"], "partial")

    def test_old_plan_and_implicit_finding_remain_readable(self):
        self.command("init", "--question", "q", "--type", "own-data")
        old_plan = {key: value for key, value in PLAN.items() if key != "questions"}
        with (self.root / DIR / "notebook.jsonl").open("a") as stream:
            stream.write(json.dumps({"v": 1, "id": "E2", "kind": "plan", **old_plan}) + "\n")
        self.assertTrue(self.status()["next"].startswith("data:"))
        self.command("finding", "--file", self.write("old.json", {"statement": "Old result.", "kind": "literature"}))
        self.command("finding", "--file", self.write("sim.json", {"statement": "Simulation.", "kind": "simulated"}))
        self.assertEqual(self.status()["questions"], [{"id": "Q1", "route": "own-data", "primary": True, "state": "answered",
                                                       "answeredBy": ["F1"], "blockedRoutes": []}])
        self.plan(self.question(primary=True), self.question("Q2", "literature"), amend=True)
        self.finding("Q2")
        self.assertEqual(self.status()["questions"][0]["answeredBy"], [])
        self.assertEqual(self.status()["questions"][1]["answeredBy"], ["F3"])


if __name__ == "__main__":
    unittest.main()


CONTRACT = Path(__file__).resolve().parent / "fixtures/contract"
# The helper's `next` names the stage it is at by its first word; the domain calls the last stretch before close `review`.
NEXT_STAGE = {"close": "review"}


class SharedFixturesTest(unittest.TestCase):
    """The helper and the platform's view (@evimed/domain notebookView) read the same notebooks the same way."""

    def test_status_agrees_with_the_domain_view_on_every_contract_fixture(self):
        expected = json.loads((CONTRACT / "expected.json").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(expected), 8)
        for name, want in expected.items():
            with self.subTest(fixture=name), tempfile.TemporaryDirectory() as tmp:
                directory = Path(tmp) / DIR
                directory.mkdir(parents=True)
                (directory / "notebook.jsonl").write_text((CONTRACT / name).read_text(encoding="utf-8"), encoding="utf-8")
                result = subprocess.run([sys.executable, str(NOTEBOOK), "--workspace", tmp, "status", "--dir", DIR, "--json"],
                                        capture_output=True, text=True, check=True)
                got = json.loads(result.stdout)
                word = got["next"].split(":")[0].split(" ")[0]
                self.assertEqual(NEXT_STAGE.get(word, word), want["stage"], got["next"])
                self.assertEqual(got["outcome"], want["outcome"])
                self.assertEqual({item["id"]: item["state"] for item in got["questions"]}, want["questions"])
                self.assertEqual(got["openAsk"] is not None, want["openAsk"])
