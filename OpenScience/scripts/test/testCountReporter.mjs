/**
 * A `node --test` reporter that writes one JSON line: how many tests the run
 * executed, passed, failed and skipped. `runServerTests.mjs` adds it beside the
 * visible reporter and fails a run that executed no test (E2 D5, E6 B2: a check
 * that runs nothing reads as green).
 *
 * Hidden knowledge (Node 22 and 24): a file that registers no test — or whose
 * tests a `--test-name-pattern` filters out — is still reported as one passing
 * test named after the file (its path as given on the command line, so relative to
 * the run's cwd). Those placeholders are not tests and are not
 * counted; a file that fails to load is reported the same way as a failing
 * placeholder, which is counted as a failure.
 *
 * @module testCountReporter
 */
import path from "node:path";

/**
 * @typedef {{ executed: number, passed: number, failed: number, skipped: number, files: number }} TestCounts
 */

/**
 * @param {{ name?: string, nesting?: number, file?: string }} data
 * @returns {boolean} whether the event is the file-level placeholder, not a test
 */
export function isFilePlaceholder(data) {
  if (data.nesting !== 0 || typeof data.file !== "string" || typeof data.name !== "string" || !data.name) return false;
  const file = data.file.split(path.sep).join("/");
  const name = data.name.split(path.sep).join("/");
  return name === path.basename(data.file) || path.resolve(data.name) === data.file || file.endsWith(`/${name}`);
}

/**
 * A running fold of `node --test` events into counts.
 * @returns {{ add(event: { type: string, data?: any }): void, counts(): TestCounts }}
 */
export function createTestCounter() {
  const counts = { executed: 0, passed: 0, failed: 0, skipped: 0, files: 0 };
  const files = new Set();
  return {
    add(event) {
      if (event.type !== "test:pass" && event.type !== "test:fail") return;
      const data = event.data ?? {};
      if (typeof data.file === "string") files.add(data.file);
      if (data.details?.type === "suite") return;
      if (data.skip !== undefined || data.todo !== undefined) { counts.skipped += 1; return; }
      if (event.type === "test:pass") {
        if (isFilePlaceholder(data)) return;
        counts.passed += 1;
      } else {
        counts.failed += 1;
      }
      counts.executed += 1;
    },
    counts() { return { ...counts, files: files.size }; },
  };
}

/**
 * Fold `node --test` events into counts.
 * @param {Iterable<{ type: string, data?: any }>} events
 * @returns {TestCounts}
 */
export function countTestEvents(events) {
  const counter = createTestCounter();
  for (const event of events) counter.add(event);
  return counter.counts();
}

/** @param {AsyncIterable<{ type: string, data?: any }>} source */
export default async function* testCountReporter(source) {
  const counter = createTestCounter();
  for await (const event of source) counter.add(event);
  yield `${JSON.stringify(counter.counts())}\n`;
}
