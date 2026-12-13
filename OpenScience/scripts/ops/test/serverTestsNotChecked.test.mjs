// A file whose every case was skipped is "not checked", never a pass (pre-release review 2026-12-13, finding 11).
import assert from "node:assert/strict";
import test from "node:test";

import { runServerTests } from "../../test/runServerTests.mjs";
import { countTestEvents } from "../../test/testCountReporter.mjs";

const reason = "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured";
const dbFiles = ["controlVocabularyChecks", "nativeCommitStates", "vcrMarkLiveness"]
  .map((id) => `invariants/${id}.test.mjs`);
const control = "invariants/structuralConventions.test.mjs";

test("a file is unchecked exactly when it skipped cases and ran none", () => {
  for (const outcomes of ["skip", "each", "pass", "fail", "empty"]) {
    for (const order of [false, true]) {
      const file = "/x/test/invariants/one.test.mjs";
      const skipped = { type: "test:pass", data: { file, name: "skipped case", skip: reason, nesting: 0 } };
      const real = { type: outcomes === "fail" ? "test:fail" : "test:pass", data: { file, name: "ran a case", nesting: 0 } };
      const placeholder = { type: "test:pass", data: { file, name: file, nesting: 0 } };
      let events = {
        skip: [skipped, { ...skipped, data: { ...skipped.data, skip: "optional dependency disabled" } }],
        each: [skipped, real],
        pass: [real],
        fail: [skipped, real],
        empty: [placeholder],
      }[outcomes];
      if (order) events = [...events].reverse();
      const counts = countTestEvents(events);
      assert.deepEqual(counts.notChecked ?? [], outcomes === "skip"
        ? [{ file, reasons: [reason, "optional dependency disabled"] }] : []);
      assert.equal(counts.executed, Number(["each", "pass", "fail"].includes(outcomes)));
    }
  }
});

test("the real runner names each fully skipped invariant file and preserves the mixed control", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.OPEN_SCIENCE_TEST_POSTGRES_URL;
  const lines = [];
  const original = console.warn;
  console.warn = (line) => lines.push(line);
  try {
    for (const files of [dbFiles, [...dbFiles, control]]) {
      assert.equal(runServerTests(["--test-reporter=dot"], { env, files }), 0);
      const summary = lines.splice(0).join("\n");
      assert.match(summary, /not checked \(parallel, 3 files\)/);
      for (const file of dbFiles) assert.ok(summary.includes(`test/${file} — ${reason}`), summary);
      assert.ok(!summary.includes(control), summary);
    }
    assert.equal(runServerTests(["--test-reporter=dot", "--test-name-pattern=never-match-L6"], { env, files: [control] }), 1);
  } finally {
    console.warn = original;
  }
});
