// F-SRV2b #3: the engine lane's claim takes the host's heavy-work lock and asks its controller for room. A worker polls, so with nothing
// queued, due, expired or waiting for a budget that was a lock on every poll for nothing; the claim looks first, without the lock.
import assert from "node:assert/strict";
import test from "node:test";
import { VcrJobs } from "../src/vcrJobs.mjs";

/** @param {boolean} work whether the probe finds a job */
function queue(work) {
  const seen = { probes: 0, transactions: 0 };
  const store = {
    rows: async () => [],
    one: async () => { seen.probes += 1; return work ? { found: 1 } : null; },
    transaction: async () => { seen.transactions += 1; return []; },
  };
  return { seen, jobs: new VcrJobs({ store: /** @type {any} */ (store), config: {}, localExecutors: {} }) };
}

test("F-SRV2b the engine lane takes no lock and opens no transaction when nothing could be claimed", async () => {
  for (let polls = 1; polls <= 25; polls += 1) {
    const { seen, jobs } = queue(false);
    for (let poll = 0; poll < polls; poll += 1) assert.deepEqual(await jobs.claim({ lane: "engine" }), []);
    assert.deepEqual(seen, { probes: polls, transactions: 0 });
  }
});

test("F-SRV2b the engine lane claims in a transaction when the probe finds work", async () => {
  const { seen, jobs } = queue(true);
  await jobs.claim({ lane: "engine" });
  assert.deepEqual(seen, { probes: 1, transactions: 1 });
});
