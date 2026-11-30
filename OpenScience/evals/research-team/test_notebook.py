"""The research team's notebook helper, run as the runtime runs it (a subprocess in a workspace)."""
from __future__ import annotations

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

    def test_a_directory_outside_research_is_refused(self):
        result = self.nb("status", "--dir", "research/../etc", check=False)
        self.assertEqual(result.returncode, 2)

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
        good = self.nb("finding", "--dir", DIR, "--file", self.write("f1.json", {"statement": "The pooled mean is 0.30.", "kind": "reproduced", "runs": ["R1"],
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


if __name__ == "__main__":
    unittest.main()
