// One exclusive section per key with a bounded wait (E2 no-deadlock 3): a waiter runs or is refused within the bound, two holders of
// one key never overlap, and the three modules that kept their own unbounded mutex use this one.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { keyedMutex, keyedMutexMetricFamilies } from "../src/keyedMutex.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("E2-no-deadlock-3 for any schedule of holders, every waiter runs or is refused within the bound and one key never has two holders (fast-check)", async () => {
  let cases = 0;
  await fc.assert(fc.asyncProperty(
    fc.array(fc.record({ key: fc.constantFrom("a", "b"), holdMs: fc.integer({ min: 0, max: 30 }), startMs: fc.integer({ min: 0, max: 20 }), throws: fc.boolean() }), { minLength: 1, maxLength: 8 }),
    async (jobs) => {
      cases += 1;
      const bound = 25;
      const mutex = keyedMutex({ name: `prop-${cases}`, timeoutMs: bound });
      /** @type {Map<string, number>} */
      const inside = new Map();
      let overlap = false;
      const outcomes = await Promise.all(jobs.map(async (job) => {
        await new Promise((resolve) => setTimeout(resolve, job.startMs));
        const asked = Date.now();
        try {
          await mutex.run(job.key, async () => {
            // Admitted within the bound (timer slack allowed).
            assert.ok(Date.now() - asked <= bound + 40, "a waiter waited past the bound");
            inside.set(job.key, (inside.get(job.key) ?? 0) + 1);
            if ((inside.get(job.key) ?? 0) > 1) overlap = true;
            await new Promise((resolve) => setTimeout(resolve, job.holdMs));
            inside.set(job.key, (inside.get(job.key) ?? 0) - 1);
            if (job.throws) throw new Error("work failed");
          });
          return "ran";
        } catch (error) {
          if (/** @type {any} */ (error)?.code === "keyed_mutex_timeout") {
            assert.ok(Date.now() - asked <= bound + 40, "a refusal came late");
            return "refused";
          }
          return "ran";
        }
      }));
      assert.equal(overlap, false, "two holders of one key overlapped");
      assert.equal(outcomes.length, jobs.length);
      // A refused waiter keeps its place until the holder ahead of it is done; once every holder has finished, the line is empty.
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(mutex.size, 0, "nothing is left queued once every holder is done");
    },
  ), { numRuns: 200 });
  assert.equal(cases, 200);
});

test("E2-no-deadlock-3 a holder that never finishes refuses the waiters behind it by name, and the refusal is counted", async (t) => {
  // The wait's own timer is unref'd (it must never hold a process open); here it is all the event loop has, and Node 22
  // ends a test file whose promises wait on nothing that keeps the loop alive. A keep-alive handle for the test's length.
  const keepAlive = setInterval(() => {}, 1_000);
  t.after(() => clearInterval(keepAlive));
  const mutex = keyedMutex({ name: "hung-holder", timeoutMs: 20 });
  /** @type {() => void} */
  let finish = () => {};
  const holder = mutex.run("study", () => new Promise((resolve) => { finish = () => resolve(undefined); }));
  await assert.rejects(mutex.run("study", async () => "never"), (error) => /** @type {any} */ (error).code === "keyed_mutex_timeout");
  assert.equal(await mutex.run("other", async () => "free"), "free", "another key is not held up");
  const rejected = keyedMutexMetricFamilies().find((family) => family.name === "open_science_keyed_mutex_rejected_total");
  assert.equal(rejected?.series.find((row) => row.labels?.mutex === "hung-holder")?.value, 1);
  finish();
  await holder;
  assert.equal(await mutex.run("study", async () => "after"), "after", "once the holder is done the key is free again");
});

test("E2-no-deadlock-3 the GEO and VCR orchestrators and the state store use the shared keyed mutex, not their own unbounded chain", async () => {
  const files = { "geoOrchestrator.mjs": "geo-project", "vcrOrchestrator.mjs": "vcr-study", "store.mjs": "state-write" };
  for (const [file, name] of Object.entries(files)) {
    const source = await readFile(path.join(here, "../src", file), "utf8");
    assert.match(source, /import \{ keyedMutex \} from "\.\/keyedMutex\.mjs";/, `${file} imports the shared mutex`);
    assert.match(source, new RegExp(`keyedMutex\\(\\{ name: "${name}"`), `${file} names its mutex`);
    assert.doesNotMatch(source, /previous\.catch\(\(\) => \{\}\)\.then\((work|operation)\)/, `${file} keeps no promise chain of its own`);
  }
});
