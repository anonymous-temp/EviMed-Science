// The invariant register stays alive (2026-12-11, E7 §E): every invariant it lists names how it is held, a test it names
// exists, a strong invariant (finite or protocol) held only by convention names its open item, and every INV id that a test
// title or an invariant script declares is in the register — the walk proves it walked.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const OPEN_SCIENCE = path.resolve(import.meta.dirname, "../../../..");
const register = JSON.parse(readFileSync(new URL("./register.json", import.meta.url), "utf8"));

/** The titles a JavaScript test file declares. @param {string} text */
const titles = (text) => [...text.matchAll(/\b(?:test|it|describe)(?:\.\w+)?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g)].map((match) => match[2].replace(/\\(["'`\\])/g, "$1"));

/** The leading id group of a title: `INV-33/INV-34 …` → [INV-33, INV-34]. @param {string} title */
const leadingIds = (title) => (title.split(" ", 1)[0] ?? "").split("/");

test("REGISTER-1 every invariant names a known class and enforcement, a unique id, and a strong one held by convention names its open item", () => {
  assert.ok(register.invariants.length >= 36 + 70, `the register lists ${register.invariants.length} invariants`);
  const ids = new Set();
  for (const row of register.invariants) {
    assert.ok(row.id && !ids.has(row.id), `id ${row.id} is unique`);
    ids.add(row.id);
    assert.ok(register.classes.includes(row.class), `${row.id}: class ${row.class}`);
    assert.ok(register.enforcements.includes(row.enforcement), `${row.id}: enforcement ${row.enforcement}`);
    assert.ok(typeof row.statement === "string" && row.statement.length > 10, `${row.id}: a statement`);
    if (row.enforcement === "test") assert.ok(row.test, `${row.id}: enforcement test names its test`);
    if (row.enforcement === "convention" && (row.class === "finite" || row.class === "protocol")) {
      assert.ok(typeof row.openItem === "string" && row.openItem, `${row.id}: a ${row.class} invariant held by convention names its open item`);
    }
  }
  for (let n = 1; n <= 36; n += 1) assert.ok(ids.has(`INV-${n}`), `INV-${n} is registered`);
});

test("REGISTER-2 every test the register names exists, and declares the invariant (by exact title, or a title that leads with its id)", () => {
  let resolved = 0;
  const broken = [];
  for (const row of register.invariants.filter((/** @type {any} */ entry) => entry.test)) {
    const at = row.test.indexOf("::");
    const file = at < 0 ? row.test : row.test.slice(0, at);
    const full = path.join(OPEN_SCIENCE, file);
    if (!existsSync(full)) { broken.push(`${row.id}: no file ${file}`); continue; }
    const text = readFileSync(full, "utf8");
    if (file.endsWith(".py")) {
      if (!text.includes(row.id)) broken.push(`${row.id}: ${file} does not name it`);
    } else if (at >= 0) {
      if (!titles(text).includes(row.test.slice(at + 2))) broken.push(`${row.id}: ${file} declares no test "${row.test.slice(at + 2)}"`);
    } else if (!titles(text).some((title) => leadingIds(title).includes(row.id))) {
      broken.push(`${row.id}: ${file} has no test whose title leads with ${row.id}`);
    }
    resolved += 1;
  }
  assert.deepEqual(broken, []);
  assert.ok(resolved >= 50, `resolved ${resolved} test references`);
});

test("REGISTER-4 every counterexample witness the register names is a test that exists, and every evidence path it leads with is a file", () => {
  let witnesses = 0;
  const broken = [];
  for (const row of register.invariants) {
    if (typeof row.counterexample === "string" && row.counterexample.includes("::")) {
      const at = row.counterexample.indexOf("::");
      const file = row.counterexample.slice(0, at);
      const full = path.join(OPEN_SCIENCE, file);
      if (!existsSync(full)) broken.push(`${row.id}: no file ${file}`);
      else if (!titles(readFileSync(full, "utf8")).includes(row.counterexample.slice(at + 2))) broken.push(`${row.id}: ${file} declares no test "${row.counterexample.slice(at + 2)}"`);
      // A witness stands for an open defect: its row is not closed by a test.
      if (row.enforcement === "test" && !row.scope) broken.push(`${row.id}: closed by a test while naming an open counterexample, with no scope`);
      witnesses += 1;
    }
    const lead = typeof row.evidence === "string" ? /^(apps\/[^\s:]+\.(?:mjs|py))/.exec(row.evidence) : null;
    if (lead && !existsSync(path.join(OPEN_SCIENCE, lead[1]))) broken.push(`${row.id}: evidence names a missing file ${lead[1]}`);
  }
  assert.deepEqual(broken, []);
  // E7-L7 was closed in Wave 2; 4 open counterexample witnesses remain (E7-U3, E7-S6 literal, E7-P3, E7-X1).
  assert.ok(witnesses >= 4, `${witnesses} counterexample witnesses resolved`);
});

test("REGISTER-3 every INV id a test title or an invariant script declares is in the register", () => {
  const ids = new Set(register.invariants.map((/** @type {any} */ row) => row.id));
  /** @type {Set<string>} */
  const declared = new Set();
  const here = path.join(OPEN_SCIENCE, "apps/server/test/invariants");
  const scripts = path.join(OPEN_SCIENCE, "scripts/ops/invariants");
  for (const name of readdirSync(here).filter((file) => file.endsWith(".test.mjs"))) {
    for (const title of titles(readFileSync(path.join(here, name), "utf8"))) for (const id of leadingIds(title)) if (/^(?:INV-\d+|INV-RSI-\d+|E7-[A-Z0-9-]+|REG-\d+)$/.test(id)) declared.add(id);
  }
  for (const name of readdirSync(scripts).filter((file) => file.endsWith(".py"))) {
    for (const match of readFileSync(path.join(scripts, name), "utf8").matchAll(/\bINV-(\d+)\b/g)) declared.add(`INV-${match[1]}`);
  }
  assert.ok(declared.size >= 36, `found ${declared.size} declared ids; the walk did not walk`);
  assert.deepEqual([...declared].filter((id) => !ids.has(id)).sort(), [], "declared in a test but missing from register.json");
});

test("REGISTER-5 every PG-gated invariant test file is executed by CI with PostgreSQL and zero skips, and core package suites use runNodeTests.mjs", () => {
  const workflow = readFileSync(path.join(OPEN_SCIENCE, "../.github/workflows/web.yml"), "utf8");
  const here = path.join(OPEN_SCIENCE, "apps/server/test/invariants");
  const pgGated = readdirSync(here)
    .filter((name) => name.endsWith(".test.mjs"))
    .filter((name) => /OPEN_SCIENCE_TEST_POSTGRES_URL|databaseOptions/.test(readFileSync(path.join(here, name), "utf8")));
  assert.ok(pgGated.length >= 4, `expected >= 4 PG-gated invariant test files, found ${pgGated.length}`);
  assert.match(workflow, /OPEN_SCIENCE_TEST_POSTGRES_URL=[^\n]+\n\s*node scripts\/test\/runNodeTests\.mjs[^\n]*apps\/server\/test\/invariants\/\*\.test\.mjs/,
    "CI web.yml must execute apps/server/test/invariants/*.test.mjs with OPEN_SCIENCE_TEST_POSTGRES_URL");
  assert.match(workflow, /skipped !== 0/,
    "CI web.yml PG invariants step must fail closed on any skipped test");

  for (const pkgName of ["domain", "socket", "harness-port", "contracts"]) {
    const pkg = JSON.parse(readFileSync(path.join(OPEN_SCIENCE, "packages", pkgName, "package.json"), "utf8"));
    assert.match(String(pkg.scripts?.test ?? ""), /runNodeTests\.mjs/,
      `packages/${pkgName}/package.json test script must route through runNodeTests.mjs so 0-test runs fail`);
  }
});
