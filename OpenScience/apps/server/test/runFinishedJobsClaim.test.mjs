// R4 (2026-12-11): the durable finish of a run runs each finishing step once, whatever fails between the enqueue and the claim.
//
// `runNow` enqueues the run's `run-finished` job (due after the takeover delay) and claims it at once by its key. When the enqueue
// succeeded and the claim then failed, the catch ran every step in process with an empty journal while the queued job stayed, and
// after the delay the worker ran every step a second time: a second goal round, a second review row, a second learning trigger.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";

import { RUN_FINISHED_JOB_KIND, RunFinishedJobs } from "../src/runFinishedJobs.mjs";

const STEPS = ["memory.native_turn_commit", "results.capture", "run.metrics", "goals.round", "teams.round", "credits.settle",
  "inbox.run_finished", "run.transcript", "review.reply", "learning.triggers"];

/**
 * The job ledger as `RunFinishedJobs` uses it: `enqueue`, the worker's `claim`, the fast path's claim by key (an UPDATE on
 * `database`), the journal written under the lease, `renew`, `finish` and `fail`, over a clock the test moves.
 * @param {{ mode: 'ok' | 'claim-fails' | 'claim-answer-lost' | 'enqueue-fails', clock: { now: number } }} options
 */
function ledger({ mode, clock }) {
  /** @type {Map<string, any>} */
  const rows = new Map();
  let ids = 0;
  const leased = (/** @type {any} */ job, /** @type {string} */ token) => job && job.status === "running" && job.leaseToken === token;
  const database = {
    async transaction(/** @type {(client: any) => Promise<any>} */ work) { return work({ query: async () => ({ rows: [], rowCount: 0 }) }); },
    async query(/** @type {string} */ sql, /** @type {any[]} */ params = []) {
      if (!/^UPDATE evimed_product\.jobs SET status='running'/.test(sql.trim())) return { rows: [], rowCount: 0 };
      if (mode === "claim-fails") throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
      const [, key, , token, leaseMs] = params;
      const job = rows.get(key);
      const claimable = job && job.attempts < job.maxAttempts && (job.status === "queued" || (job.status === "running" && job.leaseUntil <= clock.now));
      if (!claimable) return { rows: [], rowCount: 0 };
      Object.assign(job, { status: "running", leaseToken: token, leaseUntil: clock.now + Number(leaseMs), attempts: job.attempts + 1 });
      // The UPDATE committed and its answer never arrived: the job is running under a lease nobody renews.
      if (mode === "claim-answer-lost") throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
      return { rows: [{ id: job.id, user_id: job.userId, payload: job.payload, result: job.result, lease_token: token }], rowCount: 1 };
    },
  };
  return {
    rows,
    database,
    async enqueue(/** @type {string} */ userId, /** @type {string} */ kind, /** @type {any} */ payload, /** @type {any} */ options) {
      if (mode === "enqueue-fails") throw Object.assign(new Error("database down"), { code: "ECONNREFUSED" });
      const existing = rows.get(options.idempotencyKey);
      if (existing) return existing;
      const job = { id: `job-${++ids}`, userId, kind, payload, result: null, status: "queued", attempts: 0, maxAttempts: options.maxAttempts ?? 3,
        runAfter: options.runAfter ? options.runAfter.getTime() : clock.now, leaseToken: null, leaseUntil: 0 };
      rows.set(options.idempotencyKey, job);
      return job;
    },
    async claim(/** @type {string[]} */ kinds, /** @type {string} */ _worker, /** @type {{ leaseMs: number }} */ { leaseMs }) {
      const job = [...rows.values()].find((row) => kinds.includes(row.kind) && row.attempts < row.maxAttempts
        && ((row.status === "queued" && row.runAfter <= clock.now) || (row.status === "running" && row.leaseUntil <= clock.now)));
      if (!job) return null;
      Object.assign(job, { status: "running", leaseToken: `lease-${job.attempts + 1}-${job.id}`, leaseUntil: clock.now + leaseMs, attempts: job.attempts + 1 });
      return { id: job.id, userId: job.userId, kind: job.kind, payload: job.payload, result: job.result, leaseToken: job.leaseToken };
    },
    async withLease(/** @type {string} */ _userId, /** @type {string} */ id, /** @type {string} */ token, /** @type {(client: any) => Promise<any>} */ work) {
      const job = [...rows.values()].find((row) => row.id === id);
      if (!leased(job, token)) return { rowCount: 0 };
      return work({ query: async (/** @type {string} */ _sql, /** @type {any[]} */ params) => { job.result = JSON.parse(params[3]); return { rowCount: 1 }; } });
    },
    async renew() { return true; },
    async finish(/** @type {string} */ _userId, /** @type {string} */ id, /** @type {string} */ token, /** @type {any} */ result) {
      const job = [...rows.values()].find((row) => row.id === id);
      if (!leased(job, token)) throw Object.assign(new Error("lost"), { code: "product_job_lease_lost" });
      Object.assign(job, { status: "succeeded", result, leaseToken: null });
      return job;
    },
    async fail(/** @type {string} */ _userId, /** @type {string} */ id, /** @type {string} */ token, /** @type {any} */ _error, /** @type {any} */ options) {
      const job = [...rows.values()].find((row) => row.id === id);
      if (!leased(job, token)) return job;
      Object.assign(job, options?.retry ? { status: "queued", runAfter: clock.now + Number(options.delayMs ?? 0), leaseToken: null } : { status: "failed" });
      return job;
    },
  };
}

test("R4 whatever fails between the enqueue and the claim, every finishing step of a run runs exactly once (fast-check)", async () => {
  const seen = { ok: 0, "claim-fails": 0, "claim-answer-lost": 0, "enqueue-fails": 0 };
  await fc.assert(fc.asyncProperty(
    fc.uniqueArray(fc.constantFrom(...STEPS), { minLength: 1, maxLength: STEPS.length }),
    fc.constantFrom(/** @type {const} */ ("ok"), "claim-fails", "claim-answer-lost", "enqueue-fails"),
    fc.integer({ min: 1, max: 5 }),
    async (steps, mode, wakes) => {
      seen[mode] += 1;
      const clock = { now: Date.parse("2026-12-11T08:00:00.000Z") };
      const jobs = ledger({ mode, clock });
      const project = { id: "project-1", userId: "user-1" };
      const run = { id: `run_${seen[mode]}`, status: "succeeded", finishedAt: new Date(clock.now).toISOString() };
      /** @type {string[]} */
      const ran = [];
      const finished = new RunFinishedJobs({
        jobs, resolveProject: async () => project, readRuns: async () => [run], takeoverDelayMs: 60_000, leaseMs: 60_000,
        now: () => new Date(clock.now), report: () => {},
        complete: async (_project, _run, journal) => {
          for (const name of steps) await journal.once(name, async () => { ran.push(name); });
        },
      });
      await finished.runNow(project, run);
      // The process lives on: past the takeover delay and any lease, its worker wakes, as many times as it likes.
      for (let wake = 0; wake < wakes; wake += 1) {
        clock.now += 5 * 60_000;
        await finished.tick();
      }
      assert.deepEqual([...ran].sort(), [...steps].sort(), `${mode}: each step once, none lost`);
      const job = jobs.rows.get(`run-finished:${run.id}`);
      if (mode === "enqueue-fails") {
        assert.equal(job, undefined);
        assert.equal(finished.counters.unjournaled, 1, "no ledger: the steps ran in process, unjournaled");
      } else {
        assert.equal(job.kind, RUN_FINISHED_JOB_KIND);
        assert.equal(job.status, "succeeded", `${mode}: the job is closed`);
        assert.equal(finished.counters.unjournaled, 0, `${mode}: nothing ran beside the job`);
        assert.equal(finished.counters.claimFailed, mode === "ok" ? 0 : 1);
        assert.equal(finished.counters.takenOver, mode === "ok" ? 0 : 1, "a failed claim is the worker's to take over");
      }
    },
  ), { numRuns: 200 });
  for (const [mode, count] of Object.entries(seen)) assert.ok(count > 0, `the property reached ${mode}`);
});
