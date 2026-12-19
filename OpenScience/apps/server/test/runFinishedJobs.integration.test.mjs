// The finish of a run is a durable job (E7 C-02): its steps run exactly once across any crash point, a worker takes over what a dead
// process left, and the sweep finds every terminal chargeable run with no settlement.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import fc from "fast-check";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { ProductJobs } from "../src/productJobs.mjs";
import { RUN_FINISHED_JOB_KIND, RunFinishedJobs, RunFinishedJournal, runFinishedKey } from "../src/runFinishedJobs.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) { const parsed = new URL(url); assert.ok(["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)); assert.match(parsed.pathname, /evimed_test/); }
const options = { skip: !url && "A disposable localhost test database is required" };
const STEPS = ["memory.native_turn_commit", "results.capture", "usage.late_attribution", "vcr.complete", "geo.complete", "credits.settle", "inbox.run_finished", "run.transcript", "learning.triggers"];

/** A completion that runs the steps above through the journal and records each execution; `crashAfter` steps in, the process "dies". */
function completion(executions, { crashAfter = Infinity } = {}) {
  return async (_project, run, journal) => {
    let done = 0;
    for (const step of STEPS) {
      if (done >= crashAfter) throw Object.assign(new Error("process died"), { code: "simulated_crash" });
      const ran = await journal.once(step, async () => { executions.push(`${run.id}:${step}`); });
      if (ran !== undefined || executions.at(-1) === `${run.id}:${step}`) done += 1;
    }
  };
}

test("C-02 the journal runs a step once, skips what was attempted, and stops once its job is held elsewhere", async () => {
  const persisted = [];
  let owned = true;
  const journal = new RunFinishedJournal(["a"], async (steps) => { persisted.push(steps); return owned; });
  const ran = [];
  await journal.once("a", () => ran.push("a"));
  await journal.once("b", () => ran.push("b"));
  owned = false;
  await journal.once("c", () => ran.push("c"));
  await journal.once("d", () => ran.push("d"));
  assert.deepEqual(ran, ["b", "c"], "a is the earlier attempt's; d comes after the lease was lost");
  assert.equal(journal.lost, true);
  assert.deepEqual(persisted[0], ["a", "b"]);
});

test("C-02 without a product database the steps run in process, as before", async () => {
  const executions = [];
  const jobs = new RunFinishedJobs({ jobs: null, complete: completion(executions), resolveProject: async () => null, readRuns: async () => [] });
  await jobs.runNow({ userId: "u", id: "p" }, { id: "run_x", status: "succeeded" });
  assert.equal(executions.length, STEPS.length);
});

test("C-02 for any crash point, every finishing step runs exactly once between the fast path and the worker that takes over (fast-check)", options, async () => {
  const database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 4, databaseConnectionTimeoutMs: 2000 });
  const owner = `run_finished_${randomUUID()}`;
  let cases = 0;
  try {
    await database.migrate();
    await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Run finished','development')", [owner]);
    await database.query("INSERT INTO evimed_control.projects(user_id,id,name,quota_bytes) VALUES($1,'p','P',1048576)", [owner]);
    const project = { userId: owner, id: "p" };
    const jobs = new ProductJobs(database);
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: STEPS.length }), fc.boolean(), async (crashAfter, expireLease) => {
      cases += 1;
      const run = { id: `run_${cases}_${randomUUID().slice(0, 8)}`, status: "succeeded" };
      const executions = [];
      const fast = new RunFinishedJobs({ jobs, complete: completion(executions, { crashAfter }), resolveProject: async () => project,
        readRuns: async () => [run], leaseMs: 60_000, takeoverDelayMs: 600_000 });
      await fast.runNow(project, run).catch((error) => assert.equal(error.code, "simulated_crash"));
      if (crashAfter < STEPS.length) {
        // The process is gone: either its lease ran out, or it died before claiming and the job's due time came. Both reach the worker.
        await database.query(expireLease
          ? "UPDATE evimed_product.jobs SET status='running',lease_expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1 AND idempotency_key=$2 AND status <> 'succeeded'"
          : "UPDATE evimed_product.jobs SET run_after=clock_timestamp()-interval '1 second' WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(run.id)]);
        const worker = new RunFinishedJobs({ jobs, complete: completion(executions), resolveProject: async () => project, readRuns: async () => [run], leaseMs: 60_000 });
        // Other jobs of this kind (earlier cases) may be claimed first: drain until this run's is done.
        for (let pass = 0; pass < 20; pass += 1) {
          const done = (await database.query("SELECT status FROM evimed_product.jobs WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(run.id)])).rows[0]?.status;
          if (done === "succeeded") break;
          await worker.tick();
        }
      }
      const counts = new Map();
      for (const name of executions) counts.set(name, (counts.get(name) ?? 0) + 1);
      for (const step of STEPS) assert.equal(counts.get(`${run.id}:${step}`), 1, `${step} ran ${counts.get(`${run.id}:${step}`) ?? 0} times (crash after ${crashAfter})`);
      const row = (await database.query("SELECT status,result FROM evimed_product.jobs WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(run.id)])).rows[0];
      assert.equal(row.status, "succeeded");
      assert.deepEqual([...row.result.steps].sort(), [...STEPS].sort());
      // A second fast path for the same run (a hook fired twice) runs nothing.
      const again = [];
      await new RunFinishedJobs({ jobs, complete: completion(again), resolveProject: async () => project, readRuns: async () => [run] }).runNow(project, run);
      assert.deepEqual(again, []);
    }), { numRuns: 200 });
  } finally {
    await database.query("DELETE FROM evimed_product.jobs WHERE user_id=$1", [owner]).catch(() => {});
    await database.query("DELETE FROM evimed_control.projects WHERE user_id=$1", [owner]).catch(() => {});
    await database.query("DELETE FROM evimed_control.users WHERE id=$1", [owner]).catch(() => {});
    await database.close();
  }
  assert.equal(cases, 200);
});

test("C-02/E7-X2 the sweep enqueues one finish job for every terminal run (chargeable and non-chargeable) in the window without a finish job, skipping already-settled chargeable runs", options, async () => {
  const database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 2, databaseConnectionTimeoutMs: 2000 });
  const owner = `run_finished_sweep_${randomUUID()}`;
  try {
    await database.migrate();
    await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Sweep','development')", [owner]);
    await database.query("INSERT INTO evimed_control.projects(user_id,id,name,quota_bytes) VALUES($1,'p','P',1048576)", [owner]);
    const project = { userId: owner, id: "p" };
    const now = Date.parse("2026-12-11T12:00:00.000Z");
    const at = (/** @type {number} */ minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
    const runs = [
      { id: "run_unsettled", status: "succeeded", finishedAt: at(60) },
      { id: "run_settled", status: "succeeded", finishedAt: at(60) },
      { id: "run_recent", status: "succeeded", finishedAt: at(1) },
      { id: "run_old", status: "succeeded", finishedAt: at(60 * 24 * 5) },
      { id: "run_running", status: "running", finishedAt: null },
      { id: "run_platform", status: "failed", finishedAt: at(60), platform: true },
    ];
    const jobs = new ProductJobs(database);
    const sweeper = new RunFinishedJobs({ jobs, complete: async () => {}, resolveProject: async () => project, readRuns: async () => runs,
      chargeable: (_project, run) => !run.platform, unsettledRunIds: async (_user, ids) => new Set(ids.filter((id) => id !== "run_settled")),
      takeoverDelayMs: 10 * 60_000, sweepWindowMs: 2 * 86_400_000, now: () => new Date(now) });
    const first = await sweeper.sweep([project]);
    // Both the unsettled chargeable run AND the non-chargeable platform run are swept (E7-X2); run_settled is skipped.
    assert.deepEqual(first, { candidates: 2, enqueued: 2 });
    const queued = (await database.query("SELECT idempotency_key,kind FROM evimed_product.jobs WHERE user_id=$1 ORDER BY idempotency_key", [owner])).rows;
    assert.deepEqual(queued, [
      { idempotency_key: runFinishedKey("run_platform"), kind: RUN_FINISHED_JOB_KIND },
      { idempotency_key: runFinishedKey("run_unsettled"), kind: RUN_FINISHED_JOB_KIND },
    ]);
    assert.deepEqual(await sweeper.sweep([project]), { candidates: 2, enqueued: 0 }, "runs that already have their job are not enqueued again");
    // Without unsettledRunIds (e.g. credits service absent), all terminal runs in the window without a finish job are swept.
    const noCredits = new RunFinishedJobs({ jobs, complete: async () => {}, resolveProject: async () => project, readRuns: async () => runs,
      takeoverDelayMs: 10 * 60_000, sweepWindowMs: 2 * 86_400_000, now: () => new Date(now) });
    assert.deepEqual(await noCredits.sweep([project]), { candidates: 3, enqueued: 1 }, "only run_settled lacked a finish job when credits evidence is absent");
  } finally {
    await database.query("DELETE FROM evimed_product.jobs WHERE user_id=$1", [owner]).catch(() => {});
    await database.query("DELETE FROM evimed_control.projects WHERE user_id=$1", [owner]).catch(() => {});
    await database.query("DELETE FROM evimed_control.users WHERE id=$1", [owner]).catch(() => {});
    await database.close();
  }
});

test("E7-X2 failed fold steps retry with bounded attempts without re-running succeeded steps, and dead-letter when exhausted", options, async () => {
  const database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 2, databaseConnectionTimeoutMs: 2000 });
  const owner = `run_finished_retry_${randomUUID()}`;
  try {
    await database.migrate();
    await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Retry','development')", [owner]);
    await database.query("INSERT INTO evimed_control.projects(user_id,id,name,quota_bytes) VALUES($1,'p','P',1048576)", [owner]);
    const project = { userId: owner, id: "p" };
    const jobs = new ProductJobs(database);

    // 1. Transient failure in geo.complete succeeds on retry without re-running already-completed vcr.complete.
    const transientRun = { id: `run_trans_${randomUUID().slice(0, 8)}`, status: "succeeded" };
    let geoCalls = 0;
    let vcrCalls = 0;
    const transientComplete = async (_p, _r, journal) => {
      await journal.onceIsolated("vcr.complete", async () => { vcrCalls += 1; });
      await journal.onceIsolated("geo.complete", async () => {
        geoCalls += 1;
        if (geoCalls === 1) throw Object.assign(new Error("geo blip"), { code: "geo_transient" });
      });
    };
    const runner = new RunFinishedJobs({ jobs, complete: transientComplete, resolveProject: async () => project,
      readRuns: async () => [transientRun], maxStepAttempts: 3, retryDelayMs: 0 });
    await runner.runNow(project, transientRun);
    assert.equal(vcrCalls, 1);
    assert.equal(geoCalls, 1);
    const afterFirst = (await database.query("SELECT status,result FROM evimed_product.jobs WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(transientRun.id)])).rows[0];
    assert.equal(afterFirst.status, "queued", "retryable fold failure re-queues the finish job");
    await database.query("UPDATE evimed_product.jobs SET run_after=clock_timestamp()-interval '1 second' WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(transientRun.id)]);
    await runner.tick();
    assert.equal(vcrCalls, 1, "completed step must not re-run on retry");
    assert.equal(geoCalls, 2, "failed step must retry and succeed");
    const afterRetry = (await database.query("SELECT status,result FROM evimed_product.jobs WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(transientRun.id)])).rows[0];
    assert.equal(afterRetry.status, "succeeded");
    assert.deepEqual([...afterRetry.result.steps].sort(), ["geo.complete", "vcr.complete"]);

    // 2. Permanent failure exhausts maxStepAttempts and records a visible dead-letter.
    const permRun = { id: `run_perm_${randomUUID().slice(0, 8)}`, status: "succeeded" };
    let permCalls = 0;
    const permComplete = async (_p, _r, journal) => {
      await journal.onceIsolated("inbox.run_finished", async () => {
        permCalls += 1;
        throw Object.assign(new Error("inbox broken"), { code: "inbox_perm_err" });
      });
    };
    const permRunner = new RunFinishedJobs({ jobs, complete: permComplete, resolveProject: async () => project,
      readRuns: async () => [permRun], maxStepAttempts: 2, retryDelayMs: 0 });
    await permRunner.runNow(project, permRun);
    await database.query("UPDATE evimed_product.jobs SET run_after=clock_timestamp()-interval '1 second' WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(permRun.id)]);
    await permRunner.tick();
    assert.equal(permCalls, 2, "bounded by maxStepAttempts=2");
    assert.equal(permRunner.counters.deadLettered, 1, "dead-letter counter incremented");
    const finalPerm = (await database.query("SELECT status,result FROM evimed_product.jobs WHERE user_id=$1 AND idempotency_key=$2", [owner, runFinishedKey(permRun.id)])).rows[0];
    assert.equal(finalPerm.status, "succeeded");
    assert.deepEqual(finalPerm.result.deadLetters, ["inbox.run_finished"]);
    assert.equal(finalPerm.result.failed["inbox.run_finished"].deadLettered, true);
  } finally {
    await database.query("DELETE FROM evimed_product.jobs WHERE user_id=$1", [owner]).catch(() => {});
    await database.query("DELETE FROM evimed_control.projects WHERE user_id=$1", [owner]).catch(() => {});
    await database.query("DELETE FROM evimed_control.users WHERE id=$1", [owner]).catch(() => {});
    await database.close();
  }
});
