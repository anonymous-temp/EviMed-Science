#!/usr/bin/env node
/**
 * `pnpm test:server`: the server's test files, with the integration files kept
 * apart from each other when there is a database for them.
 *
 * Hidden knowledge: an `*.integration.test.mjs` file resets, counts and leases
 * across the schema of the PostgreSQL it is given (`OPEN_SCIENCE_TEST_POSTGRES_URL`),
 * so two of them against one database deadlock each other — `node --test` runs
 * files in parallel by default, and a plain `node --test test/*.test.mjs` with
 * the URL set did exactly that. CI never meets it: the durable-state job runs
 * each integration file alone in a database of its own
 * (`scripts/ops/test-product-state.mjs`, serial), and the unit job has no URL,
 * so those files skip.
 *
 * So: with no URL, every file runs in one parallel `node --test`, as before. With
 * one, the integration files leave that run and go through a second one at
 * `--test-concurrency=1`, one file at a time against the database. Everything
 * after `pnpm test:server --` (a name pattern, a reporter) reaches both runs.
 *
 * A test that never ends must fail by name, in minutes. On 2026-10-04 a release
 * candidate's job ran out its whole 75 minutes on one test: it froze `Date.now`
 * and reached a wait loop that only the clock ends. `node --test` has no
 * default timeout, so both runs carry `--test-timeout` (per test,
 * `OPEN_SCIENCE_TEST_TIMEOUT_MS`, five minutes unless set; a test's own
 * `timeout` option still wins, so the engine-backed ones keep theirs).
 *
 * They no longer carry `--test-force-exit`. Beside `--test-timeout` it ended a
 * file part-way through, at random, and reported the tests it had run as the
 * whole file: on 2026-10-07 `evolutionCore.test.mjs` ran 16, 23, 25, 33 or 38 of
 * its 38 tests on Node 22.22 and 24.18, every run green, and a full local run
 * counted 13 fewer tests than the same tree without the flag. A file whose event
 * loop stays busy after its tests is caught instead by a bound on the whole run
 * (`OPEN_SCIENCE_TEST_RUN_TIMEOUT_MS`, 45 minutes unless set): the run is killed
 * and fails with that said, and the per-test timeout has already named any test
 * that did not end. Without the flag the full server suite ends on its own today.
 *
 * A run that executes nothing fails (2026-12-11, E6 B2 / E2 D5). The invariant
 * proofs under `test/invariants/` were never run by CI because the collection read
 * only the top level of `test/`, and a run whose name pattern matches nothing
 * reported green. So the collection walks every subdirectory except `fixtures/`,
 * an empty collection is an error (an empty file list would make `node --test`
 * discover files by its own default glob), and each run carries a second, counting
 * reporter (`testCountReporter.mjs`). Fully skipped files are reported as not
 * checked. A run that executed zero tests fails unless every file explicitly
 * skipped because the test database is not configured.
 *
 * @module runServerTests
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const testDirectory = new URL("../../apps/server/test/", import.meta.url);
const noDatabaseReason = "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured";

/** How long one test may run before it is cancelled and reported by name. */
export const DEFAULT_TEST_TIMEOUT_MS = 300_000;
/** How long one `node --test` run may take before it is killed and fails. */
export const DEFAULT_RUN_TIMEOUT_MS = 2_700_000;

/** @param {string | undefined} raw @param {number} fallback */
const positiveInteger = (raw, fallback) => {
  const configured = Number(raw);
  return Number.isInteger(configured) && configured > 0 ? configured : fallback;
};

/**
 * The flags that keep a hung test from holding the run.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function hangGuardFlags(env) {
  return [`--test-timeout=${positiveInteger(env.OPEN_SCIENCE_TEST_TIMEOUT_MS, DEFAULT_TEST_TIMEOUT_MS)}`];
}

/** @param {Record<string, string | undefined>} env */
export function runTimeoutMs(env) {
  return positiveInteger(env.OPEN_SCIENCE_TEST_RUN_TIMEOUT_MS, DEFAULT_RUN_TIMEOUT_MS);
}

/**
 * Split the server's test files into the parallel run and the serial one.
 * @param {readonly string[]} files names under `apps/server/test`
 * @param {{ database: boolean }} options whether a test database is configured
 * @returns {{ parallel: string[], serial: string[] }}
 */
export function partitionServerTests(files, { database }) {
  const tests = files.filter((name) => name.endsWith(".test.mjs")).sort();
  if (!database) return { parallel: tests, serial: [] };
  const isIntegration = (/** @type {string} */ name) => name.endsWith(".integration.test.mjs");
  return { parallel: tests.filter((name) => !isIntegration(name)), serial: tests.filter(isIntegration) };
}

/** Directories under `test/` that hold data, never test files. */
const NOT_TEST_DIRECTORIES = new Set(["fixtures", "node_modules"]);

/**
 * Every test file under the server's `test/` directory, as paths relative to it
 * (`agentRuns.test.mjs`, `invariants/runLifecycle.test.mjs`).
 * @param {string | URL} [directory]
 * @returns {string[]}
 */
export function collectServerTestFiles(directory = testDirectory) {
  const root = directory instanceof URL ? fileURLToPath(directory) : directory;
  /** @type {string[]} */
  const found = [];
  /** @param {string} relative */
  const walk = (relative) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!NOT_TEST_DIRECTORIES.has(entry.name)) walk(name); }
      else if (entry.isFile() && entry.name.endsWith(".test.mjs")) found.push(name);
    }
  };
  walk("");
  return found.sort();
}

/**
 * The reporter flags that keep the caller's own reporters (or the default `spec`)
 * on stdout and add the counting reporter writing to `destination`. Node pairs
 * reporters and destinations by position, so the caller's reporters without a
 * destination get stdout first.
 * @param {readonly string[]} args the caller's extra `node --test` arguments
 * @param {string} destination
 * @returns {string[]}
 */
export function countingReporterFlags(args, destination) {
  const count = (/** @type {string} */ flag) => args.filter((arg) => arg === flag || arg.startsWith(`${flag}=`)).length;
  const reporters = count("--test-reporter");
  const destinations = count("--test-reporter-destination");
  const flags = reporters === 0 ? ["--test-reporter=spec", "--test-reporter-destination=stdout"] : [];
  for (let index = destinations; index < reporters; index += 1) flags.push("--test-reporter-destination=stdout");
  flags.push(`--test-reporter=${fileURLToPath(new URL("./testCountReporter.mjs", import.meta.url))}`, `--test-reporter-destination=${destination}`);
  return flags;
}

/** @param {string} file @returns {import("./testCountReporter.mjs").TestCounts | null} */
export function readCounts(file) {
  try { return JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1) ?? ""); } catch { return null; }
}

/**
 * @param {readonly string[]} [args] extra `node --test` arguments
 * @param {{ execute?: typeof spawnSync, env?: Record<string, string | undefined>, files?: readonly string[], counts?: (file: string) => import("./testCountReporter.mjs").TestCounts | null }} [options]
 */
export function runServerTests(args = [], { execute = spawnSync, env = process.env, files = collectServerTestFiles(), counts = readCounts } = {}) {
  const { parallel, serial } = partitionServerTests(files, { database: Boolean(env.OPEN_SCIENCE_TEST_POSTGRES_URL) });
  if (parallel.length + serial.length === 0) {
    console.error("server tests: no test file was collected under apps/server/test — a run of nothing is not a pass.");
    return 1;
  }
  const guard = fileURLToPath(new URL("./localhostProbeGuard.mjs", import.meta.url));
  const cwd = fileURLToPath(new URL("../../apps/server/", import.meta.url));
  const timeout = runTimeoutMs(env);
  const scratch = mkdtempSync(path.join(os.tmpdir(), "server-test-counts-"));
  /** @param {string} label @param {readonly string[]} flags @param {readonly string[]} names */
  const run = (label, flags, names) => {
    const destination = path.join(scratch, `${label}.json`);
    const result = execute(process.execPath, ["--import", guard, "--test", ...hangGuardFlags(env), ...flags, ...args, ...countingReporterFlags(args, destination), ...names.map((name) => `test/${name}`)],
      { stdio: "inherit", cwd, env, timeout, killSignal: "SIGKILL" });
    if (result.status === null) {
      console.error(`server tests: the run did not end within ${Math.round(timeout / 60_000)} minutes and was stopped — a test file kept its event loop busy after its tests (any test that itself did not end is named above).`);
      return 1;
    }
    const counted = counts(destination);
    if (!counted) {
      console.error(`server tests: the ${label} run (${names.length} files) left no test count, so it cannot be told from a run of nothing — failed.`);
      return result.status || 1;
    }
    const notChecked = new Map((counted.notChecked ?? []).map(({ file, reasons }) => [path.relative(cwd, file), reasons]));
    if (notChecked.size) {
      console.warn(`server tests: not checked (${label}, ${notChecked.size} files)`);
      for (const [file, reasons] of [...notChecked].sort(([left], [right]) => left.localeCompare(right))) {
        console.warn(`  ${file} — ${reasons.join("; ")}`);
      }
    }
    if (counted.executed === 0) {
      const allSkipForDatabase = !env.OPEN_SCIENCE_TEST_POSTGRES_URL && names.every((name) => {
        const reasons = notChecked.get(path.join("test", name));
        return reasons?.length === 1 && reasons[0] === noDatabaseReason;
      });
      if (allSkipForDatabase) return result.status;
      console.error(`server tests: the ${label} run collected ${names.length} files and executed no test (${counted.skipped} skipped) — a name pattern that matches nothing, or files that register no test, is not a pass.`);
      return result.status || 1;
    }
    return result.status ?? 1;
  };
  try {
    /** @type {number[]} */
    const statuses = [];
    if (parallel.length) statuses.push(run("parallel", [], parallel));
    if (serial.length) statuses.push(run("serial", ["--test-concurrency=1"], serial));
    return statuses.find((status) => status !== 0) ?? 0;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = runServerTests(process.argv.slice(2));
}
