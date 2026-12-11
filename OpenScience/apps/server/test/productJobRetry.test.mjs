/**
 * F-SRV2-3 (jobs that never end, 2026-12-11): every kind of leased job reaches a terminal state within a stated number of claims, and the
 * wait between claims never shrinks; a transient failure is a retry (never an instant failure, never an endless one); the ledger's `fail`
 * applies exactly the pure decision.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ProductJobs } from "../src/productJobs.mjs";
import { PRODUCT_JOB_KINDS } from "../src/productPersistence.mjs";
import { JOB_RETRY_BY_KIND, JOB_RETRY_DEFAULT, TRANSIENT_JOB_FAILURE_CODES, decideJobFailure, growingWaitMs, isTransientJobFailure, jobRetryPolicyFor, productJobTerminalCounts } from "../src/productJobRetry.mjs";

/** A small deterministic PRNG (mulberry32): a failing case is replayed from its seed. @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Drive one job of `kind` through generated claims and failures until it ends; returns the claims taken and the waits. */
function drive(/** @type {string} */ kind, /** @type {() => number} */ next, /** @type {{ retryOdds: number, refundOdds: number, delayMs: number, maxAttempts: number }} */ options) {
  const policy = jobRetryPolicyFor(kind);
  let attempts = 0;
  let deferrals = 0;
  const waits = [];
  const bound = options.maxAttempts + policy.maxDeferrals + 2;
  for (let claim = 1; claim <= bound + 5; claim += 1) {
    attempts += 1;
    // Every failure of one job is of one nature in a run of this test, so the wait is the policy's alone.
    const retry = next() < options.retryOdds;
    const refundAttempt = retry && next() < options.refundOdds;
    const decision = decideJobFailure({ kind, attempts, maxAttempts: options.maxAttempts, deferrals, retry, refundAttempt, delayMs: options.delayMs });
    attempts = decision.attempts;
    deferrals = decision.deferrals;
    if (decision.status === "failed") return { claims: claim, waits, terminalCode: decision.terminalCode, bound };
    waits.push({ ms: decision.delayMs, refund: refundAttempt });
  }
  return { claims: Infinity, waits, terminalCode: null, bound };
}

test("F-SRV2-3 pinned: a job that is deferred for ever (a busy project, 27 personal-skill applies) ends failed with a named code", () => {
  let attempts = 0;
  let deferrals = 0;
  let last = null;
  for (let claim = 1; claim <= 1000; claim += 1) {
    attempts += 1;
    last = decideJobFailure({ kind: "personal-skill-apply", attempts, maxAttempts: 3, deferrals, retry: true, refundAttempt: true, delayMs: 5_000 });
    attempts = last.attempts; deferrals = last.deferrals;
    if (last.status === "failed") break;
  }
  assert.equal(last?.status, "failed");
  assert.equal(last?.terminalCode, "product_job_deferrals_exhausted");
  assert.equal(deferrals, JOB_RETRY_BY_KIND["personal-skill-apply"].maxDeferrals);
});

test("F-SRV2-3 pinned: a controller time-out under load is a retry with a longer wait, then a named terminal failure — not an instant failure", () => {
  assert.equal(isTransientJobFailure("runtime_controller_timeout"), true);
  const waits = [];
  let attempts = 0;
  let end = null;
  for (let claim = 1; claim <= 10; claim += 1) {
    attempts += 1;
    end = decideJobFailure({ kind: "plugin-apply", attempts, maxAttempts: 3, deferrals: 0, retry: isTransientJobFailure("runtime_controller_timeout"), refundAttempt: false, delayMs: 30_000 });
    if (end.status === "failed") break;
    waits.push(end.delayMs);
  }
  assert.equal(attempts, 3, "all three attempts are made");
  assert.equal(end?.status, "failed");
  assert.deepEqual(waits, [30_000, 30_000], "the least wait the caller named, growing once the doubling passes it");
});

test("F-SRV2-3 property: for every job kind, any sequence of failures reaches a terminal state within the stated number of claims, and the wait never shrinks", () => {
  assert.ok(PRODUCT_JOB_KINDS.length > 10, "the kinds are read from the ledger's own list");
  for (const kind of PRODUCT_JOB_KINDS) {
    for (let seed = 1; seed <= 12; seed += 1) {
      const next = prng(seed * 7919 + kind.length);
      const options = { retryOdds: 0.5 + next() * 0.5, refundOdds: next(), delayMs: Math.floor(next() * 60_000), maxAttempts: 1 + Math.floor(next() * 10) };
      const ended = drive(kind, next, options);
      assert.ok(ended.claims <= ended.bound, `${kind} seed ${seed}: ended after ${ended.claims} claims, bound ${ended.bound}`);
      // The two kinds of wait are each non-decreasing (attempts and deferrals are different clocks).
      for (const refund of [false, true]) {
        const mine = ended.waits.filter(wait => wait.refund === refund).map(wait => wait.ms);
        for (let at = 1; at < mine.length; at += 1) assert.ok(mine[at] >= mine[at - 1], `${kind} seed ${seed}: the wait shrank (${mine[at - 1]} → ${mine[at]})`);
      }
    }
  }
});

test("F-SRV2-3 property: a job that is only ever retried for a transient code ends in at most max_attempts claims, and every wait is bounded", () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = prng(seed);
    const kind = PRODUCT_JOB_KINDS[Math.floor(next() * PRODUCT_JOB_KINDS.length)];
    const maxAttempts = 1 + Math.floor(next() * 10);
    const delayMs = Math.floor(next() * 120_000);
    let attempts = 0;
    let previous = 0;
    let end;
    do {
      attempts += 1;
      end = decideJobFailure({ kind, attempts, maxAttempts, deferrals: 0, retry: true, refundAttempt: false, delayMs });
      if (end.status === "queued") {
        assert.ok(end.delayMs >= previous, `seed ${seed}: the wait shrank`);
        assert.ok(end.delayMs <= Math.max(delayMs, jobRetryPolicyFor(kind).capMs), `seed ${seed}: the wait is bounded`);
        previous = end.delayMs;
      }
    } while (end.status === "queued" && attempts < 100);
    assert.equal(end.status, "failed", `seed ${seed}`);
    assert.equal(attempts, maxAttempts, `seed ${seed}: exactly max_attempts claims, never one more`);
  }
});

test("F-SRV2-3 property: the growing wait doubles from its base, is capped, and never decreases", () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = prng(seed);
    const policy = { baseMs: 1 + Math.floor(next() * 60_000), capMs: 1 + Math.floor(next() * 10_000_000) };
    let previous = 0;
    for (let n = 0; n < 60; n += 1) {
      const wait = growingWaitMs(n, policy);
      assert.ok(wait >= previous && wait <= policy.capMs, `seed ${seed} n ${n}`);
      previous = wait;
    }
  }
  assert.deepEqual(TRANSIENT_JOB_FAILURE_CODES.filter(code => !/^[a-z0-9_]+$/.test(code)), [], "a closed vocabulary of codes, never a message");
  assert.ok(JOB_RETRY_DEFAULT.capMs <= 24 * 3_600_000);
});

/** A ledger over an in-memory row: it answers only the statements `ProductJobs.fail` makes. */
function ledgerWith(/** @type {Record<string, any>} */ row) {
  const writes = [];
  const client = {
    query: async (/** @type {string} */ sql, /** @type {any[]} */ params = []) => {
      if (/^SELECT kind,attempts,max_attempts,deferrals/.test(sql)) return { rows: [{ ...row }], rowCount: 1 };
      if (/FOR UPDATE/.test(sql) || /lease_token=\$3 AND status='running' AND lease_expires_at>clock_timestamp\(\)$/.test(sql.trim())) return { rows: [{ id: row.id }], rowCount: 1 };
      if (/^UPDATE evimed_product.jobs SET status=\$4/.test(sql.trim())) {
        const [, , , status, attempts, deferrals, delay, error] = params;
        writes.push({ status, attempts, deferrals, delay, error: JSON.parse(error) });
        Object.assign(row, { status, attempts, deferrals });
        return { rows: [{ ...row, status, attempts, deferrals, error: JSON.parse(error) }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const database = { transaction: async (/** @type {any} */ work) => work(client), query: client.query, withTransactionClient: async (/** @type {any} */ _client, /** @type {any} */ work) => work() };
  return { jobs: new ProductJobs(database), writes };
}

test("F-SRV2-3: the ledger's fail applies the pure decision and tells whoever watches when a job ends failed", async () => {
  const row = { id: "job-1", kind: "plugin-apply", attempts: 3, max_attempts: 3, deferrals: 0, status: "running" };
  const { jobs, writes } = ledgerWith(row);
  const before = productJobTerminalCounts().find(entry => entry.kind === "plugin-apply" && entry.code === "runtime_controller_timeout")?.count ?? 0;
  const ended = await jobs.fail("user-1", "job-1", "lease-1", { code: "runtime_controller_timeout", message: "x" }, { retry: true, delayMs: 30_000 });
  assert.equal(ended.status, "failed", "the third attempt was the last");
  assert.equal(writes[0].error.code, "runtime_controller_timeout", "the failure names its own cause");
  const after = productJobTerminalCounts().find(entry => entry.kind === "plugin-apply" && entry.code === "runtime_controller_timeout")?.count ?? 0;
  assert.equal(after, before + 1);
  const retried = ledgerWith({ id: "job-2", kind: "plugin-apply", attempts: 1, max_attempts: 3, deferrals: 0, status: "running" });
  const again = await retried.jobs.fail("user-1", "job-2", "lease-1", { code: "runtime_controller_timeout", message: "x" }, { retry: true, delayMs: 30_000 });
  assert.equal(again.status, "queued");
  assert.equal(retried.writes[0].delay, 30_000);
  const deferred = ledgerWith({ id: "job-3", kind: "personal-skill-apply", attempts: 1, max_attempts: 3, deferrals: JOB_RETRY_BY_KIND["personal-skill-apply"].maxDeferrals, status: "running" });
  const gone = await deferred.jobs.fail("user-1", "job-3", "lease-1", { code: "plugin_runtime_busy", message: "x" }, { retry: true, refundAttempt: true });
  assert.equal(gone.status, "failed");
  assert.equal(deferred.writes[0].error.code, "product_job_deferrals_exhausted");
  assert.equal(deferred.writes[0].error.cause, "plugin_runtime_busy");
});
