/**
 * The retry policy of the leased jobs (`evimed_product.jobs`), decided in one place (2026-12-11, the jobs-that-never-end audit).
 *
 * Production on 2026-12-10 held 27 personal-skill apply jobs retrying and failed 15 of 16 patient-matching apply jobs on one controller
 * time-out under load. The two faults had one root: each worker decided for itself — a constant five-second wait forever, or no retry
 * at all — and the ledger held no rule. The rule here is the ledger's, so every kind has it:
 *
 *   - a failure that was the job's own ends it (`retry: false`): a named terminal `failed`;
 *   - a failure that was the environment's (`TRANSIENT_JOB_FAILURE_CODES`: a controller time-out, a full host, a busy project) is a
 *     retry — at most `max_attempts` times, each after a longer wait, then a terminal `failed` that keeps the code that caused it;
 *   - a deferral (the job never started its work: `refundAttempt`) does not use an attempt, so it has its own bound — `maxDeferrals` —
 *     and a wait that grows; past it the job ends `failed` with `product_job_deferrals_exhausted`.
 *
 * Liveness: every wait has a bound (`capMs`), every retry a count, every end a named code; a wait never shrinks as a job goes on.
 */

/**
 * Failures that say nothing about the job and everything about the moment: the controller or the host did not answer in time or has no
 * room, or the project's own work is not finished. A closed vocabulary of codes (never a reading of a message): a worker that gets one
 * retries the job, and one that gets any other code ends it.
 */
export const TRANSIENT_JOB_FAILURE_CODES = Object.freeze([
  "runtime_controller_timeout", "runtime_controller_unavailable", "runtime_capacity_full", "runtime_limit_exceeded",
  "runtime_start_timeout", "runtime_spawn_timeout", "runtime_status_unavailable", "runtime_mount_inspect_timeout", "plugin_runtime_busy",
]);

/** @param {unknown} code */
export function isTransientJobFailure(code) {
  return typeof code === "string" && TRANSIENT_JOB_FAILURE_CODES.includes(code);
}

/**
 * Per-kind bounds. `baseMs` is the first wait, doubled for each further retry up to `capMs`; `maxDeferrals` bounds the deferrals
 * (a project that is busy, has no runtime yet or is waiting for a round). Kinds not named have the default.
 */
export const JOB_RETRY_DEFAULT = Object.freeze({ baseMs: 5_000, capMs: 900_000, maxDeferrals: 300 });
/** A personal-skill generation waits for a project to be opened, which can be days: a longer wait between looks, the same bounded count. */
export const JOB_RETRY_BY_KIND = Object.freeze({
  "personal-skill-apply": Object.freeze({ baseMs: 5_000, capMs: 6 * 3_600_000, maxDeferrals: 400 }),
  // A plugin configuration waits for its project's runtime to be opened (days, `NO_RUNTIME_RECHECK_SECONDS`), like a personal skill.
  "plugin-apply": Object.freeze({ baseMs: 5_000, capMs: 6 * 3_600_000, maxDeferrals: 400 }),
  // A source's runtime replica waits for its project's runtime to be opened (2026-12-11, E7 C-14: it was re-armed with a fresh
  // attempt budget every fifteen minutes, for ever). Configured by `OPEN_SCIENCE_OV_SOURCE_SYNC_REPLICA_*`.
  "ov-resource-sync": Object.freeze({ baseMs: 5_000, capMs: 3_600_000, maxDeferrals: 400 }),
});

/** Bounds a deployment's configuration sets for a kind (`configureJobRetryPolicy`), over the table above. @type {Map<string, Record<string, number>>} */
const configuredPolicies = new Map();

/**
 * Let a worker's configuration bound its kind (a config key per limit, principle 15): the wait cap and the deferral count. Only
 * positive integers are taken; anything else leaves the table's value.
 * @param {string} kind @param {{ baseMs?: number, capMs?: number, maxDeferrals?: number }} bounds
 */
export function configureJobRetryPolicy(kind, bounds) {
  /** @type {Record<string, number>} */
  const taken = {};
  for (const key of /** @type {const} */ (["baseMs", "capMs", "maxDeferrals"])) {
    const value = Number(bounds?.[key]);
    if (Number.isSafeInteger(value) && value > 0) taken[key] = value;
  }
  configuredPolicies.set(kind, { ...(configuredPolicies.get(kind) ?? {}), ...taken });
}

/** @param {string} kind */
export function jobRetryPolicyFor(kind) {
  return { ...JOB_RETRY_DEFAULT, ...(/** @type {Record<string, any>} */ (JOB_RETRY_BY_KIND)[kind] ?? {}), ...(configuredPolicies.get(kind) ?? {}) };
}

/**
 * The wait before the n-th retry (n ≥ 0): doubling from `baseMs`, never above `capMs`, never shrinking as n grows.
 * @param {number} n @param {{ baseMs: number, capMs: number }} policy
 */
export function growingWaitMs(n, { baseMs, capMs }) {
  return Math.min(capMs, baseMs * 2 ** Math.min(Math.max(0, Math.trunc(n)), 30));
}

/**
 * What one failed claim of a job becomes. Pure: the ledger reads the row under its lock and writes what this says.
 * @param {{ kind: string, attempts: number, maxAttempts: number, deferrals: number,
 *   retry: boolean, refundAttempt: boolean, delayMs: number }} input `attempts` counts the claim that just failed
 * @returns {{ status: "queued" | "failed", attempts: number, deferrals: number, delayMs: number, terminalCode: string | null }}
 */
export function decideJobFailure({ kind, attempts, maxAttempts, deferrals, retry, refundAttempt, delayMs }) {
  const policy = jobRetryPolicyFor(kind);
  if (retry && refundAttempt) {
    const taken = deferrals + 1;
    if (taken > policy.maxDeferrals) return { status: "failed", attempts, deferrals, delayMs: 0, terminalCode: "product_job_deferrals_exhausted" };
    return { status: "queued", attempts: Math.max(0, attempts - 1), deferrals: taken, delayMs: Math.max(delayMs, growingWaitMs(deferrals, policy)), terminalCode: null };
  }
  if (retry && attempts < maxAttempts) {
    return { status: "queued", attempts, deferrals, delayMs: Math.max(delayMs, growingWaitMs(attempts - 1, policy)), terminalCode: null };
  }
  return { status: "failed", attempts, deferrals, delayMs: 0, terminalCode: null };
}

/** @type {Map<string, number>} terminal failures since this process started, by `kind|code` */
const terminalCounts = new Map();

/**
 * A job that ended `failed` is told: one line on the process's error stream with its kind and code (the operator's log), and a count by
 * kind and code for the metrics (`productJobTerminalCounts`). Never throws: telling someone must not fail the ledger write that ends the job.
 * @param {{ id: string, kind: string, attempts: number, code: string }} ended
 */
export function noteJobTerminal({ id, kind, attempts, code }) {
  try {
    const key = `${kind}|${code}`;
    terminalCounts.set(key, (terminalCounts.get(key) ?? 0) + 1);
    process.stderr.write(`product job failed: kind=${kind} code=${code} attempts=${attempts} id=${id}\n`);
  } catch { /* telling is best-effort */ }
}

/** @returns {Array<{ kind: string, code: string, count: number }>} */
export function productJobTerminalCounts() {
  return [...terminalCounts].map(([key, count]) => { const [kind, code] = key.split("|"); return { kind, code, count }; });
}
