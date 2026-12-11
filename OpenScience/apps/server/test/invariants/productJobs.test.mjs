// Leased job invariants (R-INV, INV-15 … INV-18): the retry policy, the lease, and the re-arm that undoes both.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { JOB_RETRY_BY_KIND, decideJobFailure, growingWaitMs, jobRetryPolicyFor } from "../../src/productJobRetry.mjs";
import { check, lockedStep } from "./modelChecker.mjs";

test("INV-15 every job ends: under any adversarial sequence of failures, attempts never exceed max_attempts and a terminal state is reached within a bound (exhaustive, real decideJobFailure)", () => {
  // State after a claim: `claim` adds one attempt (productJobs.mjs claim: attempts=attempts+1); `fail` asks
  // `decideJobFailure` with the attempts that include that claim. A lost lease is reclaimed the same way, and a
  // reclaim of an expired lease with attempts >= max_attempts ends the job (productJobs.mjs claim: `exhausted`).
  for (const kind of ["default-kind", ...Object.keys(JOB_RETRY_BY_KIND)]) {
    const policy = jobRetryPolicyFor(kind);
    for (let maxAttempts = 1; maxAttempts <= 10; maxAttempts += 1) { // CHECK (max_attempts BETWEEN 1 AND 10)
      /** queued states: attempts before the next claim, deferrals so far */
      const seen = new Set();
      const queue = [{ attempts: 0, deferrals: 0, depth: 0 }];
      let longest = 0;
      while (queue.length) {
        const job = /** @type {{ attempts: number, deferrals: number, depth: number }} */ (queue.shift());
        const key = `${job.attempts}:${job.deferrals}`;
        if (seen.has(key)) continue;
        seen.add(key);
        longest = Math.max(longest, job.depth);
        if (job.attempts >= maxAttempts) continue; // not claimable (claim requires attempts < max_attempts); the sweep ends it
        const attempts = job.attempts + 1;
        assert.ok(attempts <= maxAttempts, `${kind}/${maxAttempts}: a claim exceeded max_attempts`);
        for (const retry of [false, true]) for (const refundAttempt of [false, true]) {
          const decision = decideJobFailure({ kind, attempts, maxAttempts, deferrals: job.deferrals, retry, refundAttempt, delayMs: 0 });
          assert.ok(decision.attempts <= maxAttempts, `${kind}: attempts ${decision.attempts} > ${maxAttempts}`);
          assert.ok(decision.deferrals <= policy.maxDeferrals, `${kind}: deferrals ${decision.deferrals} > ${policy.maxDeferrals}`);
          assert.ok(decision.delayMs <= policy.capMs, `${kind}: a wait above its cap`);
          if (decision.status === "queued") {
            // The ranking function strictly decreases on every requeue: (max - attempts) * (D + 2) + (D - deferrals).
            const rank = (/** @type {number} */ a, /** @type {number} */ d) => (maxAttempts - a) * (policy.maxDeferrals + 2) + (policy.maxDeferrals - d);
            assert.ok(rank(decision.attempts, decision.deferrals) < rank(job.attempts, job.deferrals), `${kind}: a requeue that does not progress`);
            queue.push({ attempts: decision.attempts, deferrals: decision.deferrals, depth: job.depth + 1 });
          } else assert.equal(decision.status, "failed");
        }
      }
      assert.ok(longest <= maxAttempts * (policy.maxDeferrals + 1), `${kind}/${maxAttempts}: ${longest} requeues`);
    }
  }
  // Waits never shrink as a job goes on.
  for (const policy of [jobRetryPolicyFor("x"), ...Object.values(JOB_RETRY_BY_KIND)]) {
    for (let n = 0; n < 64; n += 1) assert.ok(growingWaitMs(n + 1, policy) >= growingWaitMs(n, policy));
  }
});

test("INV-16 model: at most one worker's lease-guarded write takes effect per job, through lease expiry and reclaim, in every interleaving", () => {
  // claim: one UPDATE … FOR UPDATE SKIP LOCKED that takes a queued job or an expired lease (productJobs.mjs claim);
  // finish/fail/renew: `withLease` locks the row, then checks `lease_token=$3 AND lease_expires_at > clock_timestamp()`
  // and writes in the same transaction (productJobs.mjs withLease, finishWithLease). The clock advances by ticks;
  // a lease lasts 2 ticks. Two workers each claim once, maybe stall past the lease, then finish.
  const L = 2;
  const worker = (/** @type {string} */ name) => ({
    name,
    steps: [
      lockedStep("row", {
        label: "claim", source: "productJobs.mjs claim (FOR UPDATE SKIP LOCKED)",
        enabled: (s) => s.status === "queued" || (s.status === "running" && s.expires <= s.now && s.attempts < s.max),
        apply: (s, pid) => { s.status = "running"; s.token = pid; s.expires = s.now + L; s.attempts += 1; s.mine[pid] = pid; return s; },
      }),
      lockedStep("row", {
        label: "finish under withLease", source: "productJobs.mjs finishWithLease",
        apply: (s, pid) => {
          if (s.status === "running" && s.token === s.mine[pid] && s.expires > s.now) { s.status = "succeeded"; s.effects += 1; s.token = null; }
          return s;
        },
      }),
    ],
  });
  const clock = { name: "clock", steps: Array.from({ length: 4 }, () => ({ label: "tick", source: "clock_timestamp()", apply: (/** @type {any} */ s) => { s.now += 1; return s; } })) };
  const result = check({
    initial: { status: "queued", token: null, expires: 0, now: 0, attempts: 0, max: 3, effects: 0, mine: [null, null, null], locks: {} },
    processes: [worker("worker-A"), worker("worker-B"), clock],
    invariant: (s) => (s.effects > 1 ? "two lease-guarded completions" : s.attempts > s.max ? "attempts above max_attempts" : null),
  });
  assert.ok(result.ok, `${result.violation}\n${result.trace.join("\n")}`);
  assert.ok(result.states > 50);
});

/** @param {string} dir @returns {Promise<string[]>} */
async function sourceFiles(dir) {
  return (await readdir(dir)).filter((name) => name.endsWith(".mjs")).map((name) => path.join(dir, name));
}

test("INV-17 a re-arm is bounded: every caller of ProductJobs.rearm states how old a job may be to be retried again (currently fails: availabilityModule re-arms every failed sweep job each hour, for ever)", async () => {
  // `rearm` resets attempts and deferrals to 0 (productJobs.mjs rearm), which undoes INV-15's bound. A caller that passes no
  // `createdWithinMs` re-arms a job that can never succeed on every sweep: the job never reaches a terminal state.
  const src = path.resolve(import.meta.dirname, "../../src");
  const unbounded = [];
  let callers = 0;
  for (const file of await sourceFiles(src)) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/\.rearm\(([^)]*\{[^}]*\}[^)]*|[^)]*)\)/g)) {
      callers += 1;
      if (!/createdWithinMs/.test(match[1])) {
        const line = text.slice(0, match.index).split("\n").length;
        unbounded.push(`${path.basename(file)}:${line} ${match[0]}`);
      }
    }
  }
  assert.ok(callers > 0, "no caller found: the scan proves nothing");
  assert.deepEqual(unbounded, [], `re-armed with no age bound:\n${unbounded.join("\n")}`);
});
