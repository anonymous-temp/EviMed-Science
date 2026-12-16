// The fix ledger keeps itself honest (2026-12-11, E6 §F2), in the house style of the deployment walks: every row that names a
// test names a file that exists and a test that is in it, every reason comes from the closed list, `pending` is only for the
// historical backfill, and the walk proves it walked. scripts/ops/check-fix-ledger.mjs (CI job `fix-ledger`) is the other half.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import fc from "fast-check";

import { LEDGER_PATH, checkFixLedger, isFixCommit, isSourceFile, uncoveredFixCommits } from "../../../scripts/ops/check-fix-ledger.mjs";

const OPEN_SCIENCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ledger = JSON.parse(readFileSync(LEDGER_PATH, "utf8"));

/** Whether a file declares a test (or describe/it) with exactly this title. @param {string} text @param {string} title */
function declaresTest(text, title) {
  const quoted = [JSON.stringify(title), `'${title.replaceAll("'", "\\'")}'`, `\`${title}\``];
  return quoted.some((literal) => new RegExp(`\\b(?:test|it|describe)(?:\\.\\w+)?\\(\\s*${literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text));
}

test("FIX-LEDGER-1 every row is well formed: a closed kind, a closed reason, a known class, a unique id, pending only before the ledger's start", () => {
  assert.ok(ledger.entries.length >= 200, `the ledger holds ${ledger.entries.length} rows; the backfill is missing`);
  const ids = new Set();
  for (const row of ledger.entries) {
    assert.ok(typeof row.id === "string" && row.id && !ids.has(row.id), `id ${row.id} is unique`);
    ids.add(row.id);
    assert.ok(ledger.kinds.includes(row.kind), `${row.id}: kind ${row.kind}`);
    assert.ok(ledger.classes.includes(row.class), `${row.id}: class ${row.class}`);
    assert.ok(typeof row.subject === "string" && row.subject, `${row.id}: a subject`);
    assert.ok(row.commit === null || /^[0-9a-f]{7,40}$/.test(row.commit), `${row.id}: a commit hash or null`);
    if (row.kind === "property") assert.match(String(row.test), /^[^:]+::.+/, `${row.id}: a property names path::test`);
    if (row.kind === "eval") assert.match(String(row.eval), /^evals\/[^#]+#.+/, `${row.id}: an eval names evals/<harness>/<cases>#<id>`);
    if (row.kind === "not-property-testable") {
      assert.ok(ledger.reasons.includes(row.reason), `${row.id}: reason ${row.reason} is not on the closed list`);
      if (row.reason === "retired") {
        assert.ok(row.commit && row.date < ledger.sinceDate, "retired is reserved for historical removals");
        assert.match(row.note, /^code deleted: .+/, "name the removed implementation");
      }
      if (row.reason === "language") assert.ok(row.eval, `${row.id}: a language reason carries its eval case`);
    }
    if (row.kind === "pending") {
      assert.ok(String(row.date) <= ledger.sinceDate, `${row.id}: pending is for the historical backfill only (dated ${row.date})`);
      assert.ok(row.template, `${row.id}: pending names the property template it awaits`);
    }
  }
});

test("FIX-LEDGER-2 every property row names a test file that exists and a test title that file declares (the walk proves it walked)", () => {
  const properties = ledger.entries.filter((/** @type {any} */ row) => row.kind === "property");
  assert.ok(properties.length >= 20, `only ${properties.length} property rows; the scan found too little`);
  const missing = [];
  for (const row of properties) {
    const at = row.test.indexOf("::");
    const file = row.test.slice(0, at);
    const title = row.test.slice(at + 2);
    const full = path.join(OPEN_SCIENCE, file);
    if (!existsSync(full)) { missing.push(`${row.id}: no file ${file}`); continue; }
    const contents = readFileSync(full, "utf8");
    const found = file.endsWith(".py")
      ? /^test_[a-zA-Z0-9_]+$/.test(title) && contents.split("\n").some(line => line.trimStart().startsWith(`def ${title}(`) || line.trimStart().startsWith(`async def ${title}(`))
      : file.endsWith(".R")
        ? /^[A-Za-z0-9_-]+$/.test(title) && contents.split("\n").some(line => line.trimStart().startsWith(`vcr_case("${title}",`))
        : declaresTest(contents, title);
    if (!found) missing.push(`${row.id}: ${file} declares no test "${title}"`);
  }
  assert.deepEqual(missing, []);
  // Evals too, when a row names one: the cases file exists and holds the id.
  for (const row of ledger.entries.filter((/** @type {any} */ entry) => entry.eval)) {
    const [file, id] = String(row.eval).split("#");
    assert.ok(existsSync(path.join(OPEN_SCIENCE, file)), `${row.id}: no eval file ${file}`);
    assert.ok(readFileSync(path.join(OPEN_SCIENCE, file), "utf8").includes(JSON.stringify(id)), `${row.id}: ${file} has no case ${id}`);
  }
});

test("FIX-LEDGER-3 a commit is uncovered exactly when it is a fix, changes a source file, and no row names it by hash, subject or trailer", () => {
  const row = { id: "L-x", commit: "abcdef1234", subject: "fix(a): named by subject" };
  let generated = 0;
  fc.assert(fc.property(
    fc.constantFrom("fix(geo): x", "hotfix: y", "fix!: z", "feat(geo): x", "fixup: no", "docs: fix typo"),
    fc.subarray(["apps/server/src/a.mjs", "apps/server/test/a.test.mjs", "docs/a.md", "runtime/mcp/x.py", "scripts/ops/test/test_x.py", "deploy/web/x.sh"]),
    fc.constantFrom("none", "hash", "subject", "trailer", "trailer-unknown"),
    (subject, files, naming) => {
      generated += 1;
      const commit = {
        hash: naming === "hash" ? "abcdef1234567890" : "0123456789abcdef",
        subject: naming === "subject" ? row.subject : subject,
        body: naming === "trailer" ? `${subject}\n\nFix-Ledger: L-x\n` : naming === "trailer-unknown" ? `${subject}\n\nFix-Ledger: L-y\n` : subject,
        files,
      };
      const isFix = /^(?:fix|hotfix)(?:\(|:|!)/.test(commit.subject) && files.some((file) => isSourceFile(file));
      const named = naming === "hash" || naming === "subject" || naming === "trailer";
      assert.equal(uncoveredFixCommits([commit], { entries: [row] }).length === 1, isFix && !named, JSON.stringify(commit));
      assert.equal(isFixCommit(commit), isFix);
    }), { numRuns: 200 });
  assert.ok(generated >= 200);
  assert.equal(isSourceFile("apps/server/src/x.mjs"), true);
  assert.equal(isSourceFile("apps/server/test/x.test.mjs"), false);
  assert.equal(isSourceFile("OpenScience/PROGRESS.md"), false);
});

test("FIX-LEDGER-4 the real history since the ledger's start: every fix commit has a row", (t) => {
  try { execFileSync("git", ["cat-file", "-e", `${ledger.since}^{commit}`], { cwd: OPEN_SCIENCE, stdio: "ignore" }); }
  catch {
    // A shallow clone (the `web` job) does not hold the start; the `fix-ledger` job checks out the full history and runs this.
    t.skip("the ledger's since commit is not in this clone (shallow); CI job fix-ledger runs scripts/ops/check-fix-ledger.mjs on full history");
    return;
  }
  const { checked, uncovered } = checkFixLedger();
  assert.ok(checked >= 0);
  assert.deepEqual(uncovered.map((commit) => `${commit.hash.slice(0, 12)} ${commit.subject}`), []);
});

test("A behavior-only fix in a shipped skill, contract or policy needs evidence", () => {
  for (const file of ["capability-skills/meta-analysis/SKILL.md", "capabilities/meta-analysis/capability.yaml",
    "packages/domain/src/clinical-safety-rules.json", "runtime/mcp/evimed-research/source_catalog.json",
    "runtime/skills/evimed/open-domain-answer/agent.yaml", "apps/server/src/example.json"]) {
    for (const prefix of ["", "OpenScience/"]) {
      const fix = { hash: "1246789", subject: "fix: correct the decision", body: "", files: [prefix + file] };
      assert.deepEqual(uncoveredFixCommits([fix], { entries: [] }), [fix]);
    }
  }
  for (const file of ["docs/example.md", "evals/meta-analysis/briefs.json", "runtime/mcp/test/a.json",
    "capability-skills/meta-analysis/fixtures/test.json"]) assert.equal(isSourceFile(file), false);
});
