// `pnpm test:server` never runs two integration files against one database.
//
// Integration files reset, count and lease across the schema of the PostgreSQL
// they are given, so two at once deadlock. CI runs them one per database
// (`scripts/ops/test-product-state.mjs`); `pnpm test:server` with
// OPEN_SCIENCE_TEST_POSTGRES_URL set used to hand them all to one parallel
// `node --test`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import fc from "fast-check";

import { DEFAULT_RUN_TIMEOUT_MS, DEFAULT_TEST_TIMEOUT_MS, collectServerTestFiles, countingReporterFlags, hangGuardFlags, partitionServerTests, runServerTests, runTimeoutMs } from "../../test/runServerTests.mjs";
import { countTestEvents } from "../../test/testCountReporter.mjs";

/** A count file that says tests ran, for the stubbed runs below. */
const ran = () => ({ executed: 1, passed: 1, failed: 0, skipped: 0, files: 1 });

const files = ["agentRuns.test.mjs", "pluginService.integration.test.mjs", "server.test.mjs", "sourceApp.integration.test.mjs", "helpers", "notATest.mjs"];

test("without a database every test file runs in the one parallel run, as before", () => {
  assert.deepEqual(partitionServerTests(files, { database: false }), {
    parallel: ["agentRuns.test.mjs", "pluginService.integration.test.mjs", "server.test.mjs", "sourceApp.integration.test.mjs"], serial: [],
  });
});

test("with a database the integration files leave the parallel run and go one at a time", () => {
  assert.deepEqual(partitionServerTests(files, { database: true }), {
    parallel: ["agentRuns.test.mjs", "server.test.mjs"], serial: ["pluginService.integration.test.mjs", "sourceApp.integration.test.mjs"],
  });
});

test("the real server tests are all in one run or the other, never both and never neither", () => {
  const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/server/test");
  const names = collectServerTestFiles(directory);
  const topLevel = readdirSync(directory).filter((name) => name.endsWith(".test.mjs"));
  assert.ok(topLevel.length >= 500, `the walk found ${topLevel.length} top-level test files`);
  for (const database of [false, true]) {
    const { parallel, serial } = partitionServerTests(names, { database });
    const together = [...parallel, ...serial];
    assert.equal(new Set(together).size, together.length, "no file twice");
    assert.deepEqual(together.sort(), [...names].sort());
  }
  for (const name of topLevel) assert.ok(names.includes(name), `${name} is collected`);
});

test("E6-B2 the invariant proofs under test/invariants are collected, and nothing under fixtures is", () => {
  const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/server/test");
  const names = collectServerTestFiles(directory);
  const invariants = readdirSync(path.join(directory, "invariants")).filter((name) => name.endsWith(".test.mjs"));
  assert.ok(invariants.length >= 8, `found ${invariants.length} invariant test files`);
  for (const name of invariants) assert.ok(names.includes(`invariants/${name}`), `invariants/${name} is collected`);
  assert.ok(!names.some((name) => name.startsWith("fixtures/")));
  assert.ok(names.every((name) => name.endsWith(".test.mjs")));
});

test("E2-D5 a run that collects no test file fails, and never hands node --test an empty list", () => {
  /** @type {string[][]} */
  const runs = [];
  const execute = (/** @type {string} */ _bin, /** @type {string[]} */ args) => { runs.push(args); return { status: 0 }; };
  const errors = [];
  const original = console.error;
  console.error = (/** @type {any} */ line) => { errors.push(String(line)); };
  try {
    assert.equal(runServerTests([], { execute: /** @type {any} */ (execute), env: {}, files: [], counts: ran }), 1);
    assert.equal(runServerTests([], { execute: /** @type {any} */ (execute), env: {}, files: ["helpers", "notATest.mjs"], counts: ran }), 1);
  } finally { console.error = original; }
  assert.equal(runs.length, 0, "nothing was started");
  assert.match(errors.join("\n"), /no test file was collected/);
  // With a database and only integration files there is no parallel run at all (an empty one would glob the cwd).
  runServerTests([], { execute: /** @type {any} */ (execute), env: { OPEN_SCIENCE_TEST_POSTGRES_URL: "postgresql://x" }, files: ["a.integration.test.mjs"], counts: ran });
  assert.equal(runs.length, 1);
  assert.ok(runs[0].includes("--test-concurrency=1"));
});

test("E2-D5 a run that executed zero tests fails, whatever node --test's own status, and a missing count fails too", () => {
  const original = console.error;
  const errors = [];
  console.error = (/** @type {any} */ line) => { errors.push(String(line)); };
  try {
    fc.assert(fc.property(
      fc.nat(30), fc.constantFrom(0, 1), fc.boolean(),
      (skipped, status, database) => {
        const execute = () => ({ status });
        const files = database ? ["a.test.mjs", "b.integration.test.mjs"] : ["a.test.mjs"];
        const counts = () => ({ executed: 0, passed: 0, failed: 0, skipped, files: 1 });
        const env = database ? { OPEN_SCIENCE_TEST_POSTGRES_URL: "postgresql://x" } : {};
        assert.equal(runServerTests(["--test-name-pattern=nothing"], { execute: /** @type {any} */ (execute), env, files, counts }), 1);
        assert.equal(runServerTests([], { execute: /** @type {any} */ (execute), env, files, counts: () => null }), 1);
        assert.equal(runServerTests([], { execute: /** @type {any} */ (execute), env, files, counts: ran }), status);
      }), { numRuns: 200 });
  } finally { console.error = original; }
  assert.match(errors.join("\n"), /executed no test/);
  assert.match(errors.join("\n"), /left no test count/);
});

test("E2-D5 the counting reporter rides beside the caller's reporters, paired by position", () => {
  const reporterPaths = (/** @type {string[]} */ flags) => flags.filter((flag) => flag.startsWith("--test-reporter=")).length;
  const destinations = (/** @type {string[]} */ flags) => flags.filter((flag) => flag.startsWith("--test-reporter-destination=")).length;
  fc.assert(fc.property(fc.nat(3), fc.nat(3), (reporters, given) => {
    const own = given > reporters ? reporters : given;
    const args = [...Array.from({ length: reporters }, () => "--test-reporter=tap"), ...Array.from({ length: own }, () => "--test-reporter-destination=stdout")];
    const flags = countingReporterFlags(args, "/tmp/x.json");
    const all = [...args, ...flags];
    assert.equal(reporterPaths(all), destinations(all), "one destination per reporter");
    assert.equal(all.at(-1), "--test-reporter-destination=/tmp/x.json", "the counter writes to its file");
    assert.equal(reporterPaths(flags), reporters === 0 ? 2 : 1, "spec is kept when the caller named none");
  }), { numRuns: 200 });
});

test("E2-D5 the counter excludes the placeholder node reports for a file with no tests, and counts real ones", () => {
  const file = "/x/test/a.test.mjs";
  const event = (/** @type {string} */ type, /** @type {any} */ data) => ({ type, data: { file, nesting: 0, details: { type: "test" }, ...data } });
  for (const name of ["a.test.mjs", "test/a.test.mjs", "/x/test/a.test.mjs"]) {
    assert.deepEqual(countTestEvents([event("test:pass", { name })]), { executed: 0, passed: 0, failed: 0, skipped: 0, files: 1 }, name);
  }
  assert.deepEqual(countTestEvents([
    event("test:pass", { name: "one" }), event("test:pass", { name: "two", skip: "x" }), event("test:pass", { name: "s", details: { type: "suite" } }),
    event("test:pass", { name: "in", nesting: 1 }), event("test:fail", { name: "a.test.mjs" }),
  ]), { executed: 3, passed: 2, failed: 1, skipped: 1, files: 1 });
});

test("E2-D5 end to end: a real node --test over a file with no test, or a pattern matching nothing, fails the runner", () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "count-reporter-"));
  try {
    writeFileSync(path.join(scratch, "empty.test.mjs"), "// registers nothing\n");
    writeFileSync(path.join(scratch, "one.test.mjs"), "import test from 'node:test'; test('one', () => {});\n");
    mkdirSync(path.join(scratch, "sub"));
    writeFileSync(path.join(scratch, "sub", "two.test.mjs"), "import test from 'node:test'; test('two', () => {});\n");
    const destination = path.join(scratch, "counts.json");
    // Under `node --test` a child inherits NODE_TEST_CONTEXT and would report to its parent instead of its reporters.
    const { NODE_TEST_CONTEXT: _context, ...childEnv } = process.env;
    const runNode = (/** @type {string[]} */ extra, /** @type {string[]} */ names) => {
      const result = spawnSync(process.execPath, ["--test", ...extra, ...countingReporterFlags(extra, destination), ...names], { cwd: scratch, encoding: "utf8", env: childEnv });
      return { status: result.status, counts: JSON.parse(readFileSync(destination, "utf8")) };
    };
    assert.equal(runNode([], ["empty.test.mjs"]).counts.executed, 0);
    assert.equal(runNode(["--test-name-pattern=nothing"], ["one.test.mjs"]).counts.executed, 0);
    assert.equal(runNode([], ["one.test.mjs", "empty.test.mjs"]).counts.executed, 1);
    assert.equal(runNode(["--test-name-pattern=nothing"], ["sub/two.test.mjs"]).counts.executed, 0, "a nested path's placeholder is not a test");
    assert.equal(runNode([], ["sub/two.test.mjs"]).counts.executed, 1);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("the serial run is one `--test-concurrency=1` invocation after the parallel one, and the extra arguments reach both", () => {
  /** @type {{ args: string[], env: any }[]} */
  const runs = [];
  const execute = (/** @type {string} */ _bin, /** @type {string[]} */ args, /** @type {any} */ options) => { runs.push({ args, env: options.env }); return { status: 0 }; };
  assert.equal(runServerTests(["--test-name-pattern=metrics"], { execute: /** @type {any} */ (execute), env: { OPEN_SCIENCE_TEST_POSTGRES_URL: "postgresql://postgres@127.0.0.1/evimed_test_product" }, counts: ran }), 0);
  assert.equal(runs.length, 2);
  assert.ok(!runs[0].args.includes("--test-concurrency=1"));
  assert.ok(!runs[0].args.some((arg) => arg.endsWith(".integration.test.mjs")), "no integration file in the parallel run");
  assert.ok(runs[1].args.includes("--test-concurrency=1"));
  assert.ok(runs[1].args.filter((arg) => arg.startsWith("test/")).every((arg) => arg.endsWith(".integration.test.mjs")));
  for (const run of runs) assert.ok(run.args.includes("--test-name-pattern=metrics"));
  // Without a database: one run.
  runs.length = 0;
  runServerTests([], { execute: /** @type {any} */ (execute), env: {}, counts: ran });
  assert.equal(runs.length, 1);
});

test("both runs cancel a test that never ends, never cut a file short, and bound the whole run", () => {
  /** @type {{ args: string[], options: any }[]} */
  const runs = [];
  const execute = (/** @type {string} */ _bin, /** @type {string[]} */ args, /** @type {any} */ options) => { runs.push({ args, options }); return { status: 0 }; };
  runServerTests([], { execute: /** @type {any} */ (execute), env: { OPEN_SCIENCE_TEST_POSTGRES_URL: "postgresql://postgres@127.0.0.1/evimed_test_product" }, counts: ran });
  assert.equal(runs.length, 2);
  for (const { args, options } of runs) {
    assert.ok(args.includes(`--test-timeout=${DEFAULT_TEST_TIMEOUT_MS}`), "a default bound per test");
    // 2026-10-07: beside --test-timeout it ended files part-way through and reported them green.
    assert.ok(!args.includes("--test-force-exit"), "no file is cut short");
    assert.equal(options.timeout, DEFAULT_RUN_TIMEOUT_MS, "a file that never exits stops the run, which fails");
    assert.equal(options.killSignal, "SIGKILL");
  }
  assert.deepEqual(hangGuardFlags({ OPEN_SCIENCE_TEST_TIMEOUT_MS: "45000" }), ["--test-timeout=45000"]);
  assert.equal(runTimeoutMs({ OPEN_SCIENCE_TEST_RUN_TIMEOUT_MS: "600000" }), 600_000);
  for (const unusable of ["0", "-5", "soon", "1.5", ""]) {
    assert.deepEqual(hangGuardFlags({ OPEN_SCIENCE_TEST_TIMEOUT_MS: unusable }), [`--test-timeout=${DEFAULT_TEST_TIMEOUT_MS}`], `"${unusable}" is not a bound`);
    assert.equal(runTimeoutMs({ OPEN_SCIENCE_TEST_RUN_TIMEOUT_MS: unusable }), DEFAULT_RUN_TIMEOUT_MS, `"${unusable}" is not a bound`);
  }
});

test("a run stopped by its bound fails", () => {
  const execute = () => ({ status: null, signal: "SIGKILL" });
  const errors = [];
  const original = console.error;
  console.error = (/** @type {any} */ line) => { errors.push(String(line)); };
  try { assert.equal(runServerTests([], { execute: /** @type {any} */ (execute), env: {}, counts: ran }), 1); }
  finally { console.error = original; }
  assert.match(errors.join("\n"), /did not end within 45 minutes/);
});

test("a failing run is the exit status, whichever of the two it was", () => {
  for (const [first, second] of [[1, 0], [0, 1], [0, 0]]) {
    const statuses = [first, second];
    const execute = () => ({ status: statuses.shift() });
    assert.equal(runServerTests([], { execute: /** @type {any} */ (execute), env: { OPEN_SCIENCE_TEST_POSTGRES_URL: "postgresql://x" }, counts: ran }), first || second);
  }
});

test("the durable-state runner says it is serial, one database per file", () => {
  const header = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../test-product-state.mjs"), "utf8").slice(0, 1_500);
  assert.match(header, /Serial by construction/);
  assert.match(header, /one at a time, each alone in a PostgreSQL database/);
});

test("E2-D5 runNodeTests: a glob that matches nothing, or no pattern at all, fails before node starts", async () => {
  const { runNodeTests, resolveTestArguments } = await import("../../test/runNodeTests.mjs");
  /** @type {string[][]} */
  const runs = [];
  const execute = (/** @type {string} */ _bin, /** @type {string[]} */ args) => { runs.push(args); return { status: 0 }; };
  const original = console.error;
  console.error = () => {};
  try {
    fc.assert(fc.property(fc.array(fc.stringMatching(/^[a-z]{1,6}\/\*\.test\.mjs$/), { maxLength: 4 }), (patterns) => {
      const glob = () => [];
      assert.equal(runNodeTests(["--test-concurrency=1", ...patterns], { execute: /** @type {any} */ (execute), glob, counts: ran }), 1);
    }), { numRuns: 200 });
  } finally { console.error = original; }
  assert.equal(runs.length, 0, "node was never started");
  const resolved = resolveTestArguments(["--import=./g.mjs", "a/*.test.mjs", "b.test.mjs"], { glob: (pattern) => (pattern === "a/*.test.mjs" ? ["a/x.test.mjs", "a/y.test.mjs"] : [pattern]) });
  assert.deepEqual(resolved, { flags: ["--import=./g.mjs"], patterns: ["a/*.test.mjs", "b.test.mjs"], files: ["a/x.test.mjs", "a/y.test.mjs", "b.test.mjs"], unmatched: [] });
});

test("E2-D5 runNodeTests end to end: real files run and count; a name pattern that matches nothing fails", async () => {
  const { runNodeTests } = await import("../../test/runNodeTests.mjs");
  const scratch = mkdtempSync(path.join(tmpdir(), "run-node-tests-"));
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const original = console.error;
  console.error = () => {};
  try {
    writeFileSync(path.join(scratch, "one.test.mjs"), "import test from 'node:test'; test('one', () => {});\n");
    const quiet = (/** @type {string} */ bin, /** @type {string[]} */ args, /** @type {any} */ options) => spawnSync(bin, args, { ...options, stdio: "ignore" });
    assert.equal(runNodeTests(["*.test.mjs"], { cwd: scratch, env, execute: /** @type {any} */ (quiet) }), 0);
    assert.equal(runNodeTests(["--test-name-pattern=nothing", "*.test.mjs"], { cwd: scratch, env, execute: /** @type {any} */ (quiet) }), 1);
    assert.equal(runNodeTests(["missing/*.test.mjs"], { cwd: scratch, env, execute: /** @type {any} */ (quiet) }), 1);
  } finally { console.error = original; rmSync(scratch, { recursive: true, force: true }); }
});
