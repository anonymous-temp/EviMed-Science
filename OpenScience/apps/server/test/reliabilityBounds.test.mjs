// Bounded retries, bounded waits, supervised loops and counted isolated failures (2026-12-11, lane L2a of the adoption round;
// audit notes E2 A5/A7/B/D3/E, E7 C-14, E8 15/16 and X1).
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { ControlPlaneDatabase, databaseCallSite, noteDatabaseTimeout } from "../src/controlPlaneDatabase.mjs";
import { callRuntimeUnary, RuntimeEventPump, superviseLoop } from "../src/dshEventPump.mjs";
import { ISOLATED_FAILURE_METRICS, noteIsolatedFailure, processCounterFamilies, processCounterValue } from "../src/isolatedFailure.mjs";
import { OpenVikingSourceSyncWorker, SOURCE_SYNC_JOB_KIND } from "../src/openVikingSourceSync.mjs";
import { configureJobRetryPolicy, decideJobFailure, jobRetryPolicyFor } from "../src/productJobRetry.mjs";
import { configureRuntimeCallDeadline, requestRuntime, runtimeCallDeadline } from "../src/runtimeManager.mjs";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

/** Every `.mjs` under src, with its text. */
async function sources() {
  /** @type {Array<{ file: string, text: string }>} */
  const found = [];
  const walk = async (/** @type {string} */ dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".mjs")) found.push({ file: path.relative(SRC, full), text: await readFile(full, "utf8") });
    }
  };
  await walk(SRC);
  return found;
}

// ---------------------------------------------------------------------------------------------------------------------------
// C-14 / E2-liveness-3: queue rows are claimed a bounded number of times and always end or stay claimable within their cap.

/**
 * One queue row driven through the ledger's own decision. `outcomes` is what each claim meets; the row is claimable while queued
 * with attempts below max (the claim SQL's own condition). Returns the claim count, the final status and every wait.
 * @param {{ kind: string, maxAttempts: number, outcomes: Array<"deferral" | "transient" | "terminal" | "success"> }} input
 */
function driveRow({ kind, maxAttempts, outcomes }) {
  let row = { status: "queued", attempts: 0, deferrals: 0 };
  let claims = 0;
  const waits = [];
  for (const outcome of outcomes) {
    if (row.status !== "queued" || row.attempts >= maxAttempts) break;
    claims += 1;
    const attempts = row.attempts + 1;
    if (outcome === "success") { row = { ...row, status: "succeeded", attempts }; break; }
    const decision = decideJobFailure({ kind, attempts, maxAttempts, deferrals: row.deferrals,
      retry: outcome !== "terminal", refundAttempt: outcome === "deferral", delayMs: 5000 });
    waits.push(decision.delayMs);
    row = { status: decision.status, attempts: decision.attempts, deferrals: decision.deferrals };
  }
  return { claims, row, waits };
}

test("C-14 property: for every queue row the claims are at most max attempts plus max deferrals, and every row ends or stays claimable within its cap", () => {
  fc.assert(fc.property(
    fc.integer({ min: 1, max: 40 }), fc.integer({ min: 5_000, max: 600_000 }), fc.integer({ min: 1, max: 10 }),
    fc.array(fc.constantFrom("deferral", "transient", "terminal", "success"), { minLength: 0, maxLength: 400 }),
    (maxDeferrals, capMs, maxAttempts, prefix) => {
      configureJobRetryPolicy(SOURCE_SYNC_JOB_KIND, { capMs, maxDeferrals });
      const policy = jobRetryPolicyFor(SOURCE_SYNC_JOB_KIND);
      assert.equal(policy.maxDeferrals, maxDeferrals);
      // Any prefix, then the worst case for ever: the replica never arrives.
      const outcomes = [...prefix, ...Array(maxAttempts + maxDeferrals + 5).fill("deferral")];
      const { claims, row, waits } = driveRow({ kind: SOURCE_SYNC_JOB_KIND, maxAttempts, outcomes });
      assert.ok(claims <= maxAttempts + maxDeferrals, `claims ${claims} > ${maxAttempts} + ${maxDeferrals}`);
      assert.ok(["succeeded", "failed"].includes(row.status), `a row stuck ${row.status}`);
      for (const wait of waits) assert.ok(wait <= Math.max(5000, capMs), `a wait ${wait} above the cap ${capMs}`);
    },
  ), { numRuns: 200 });
  configureJobRetryPolicy(SOURCE_SYNC_JOB_KIND, { capMs: 3_600_000, maxDeferrals: 400 });
});

test("C-14: a source waiting for its runtime replica is a deferral of the ledger, never a fresh attempt budget", async () => {
  const failed = [];
  const queries = [];
  let claims = 0;
  const jobs = {
    database: { async query(sql, values) { queries.push([sql, values]); return { rowCount: 0, rows: [] }; } },
    async claim() { claims += 1; return { id: `job-${claims}`, userId: "owner", leaseToken: "lease", attempts: 1, payload: { action: "lifecycle", scope: "source" } }; },
    async fail(...args) { failed.push(args); },
    async finish() { throw new Error("a waiting replica is not finished"); },
  };
  const service = { enabled: true, lifecycle: true, config: { knowledgeSourceReplicaMaxDeferrals: 7, knowledgeSourceReplicaDeferCapMs: 60_000 },
    counters: { failed: 0 }, async runJob() { return { runtimeReplica: { state: "deferred" } }; } };
  const worker = new OpenVikingSourceSyncWorker({ jobs, service });
  assert.equal(jobRetryPolicyFor(SOURCE_SYNC_JOB_KIND).maxDeferrals, 7, "the bound is the configuration's");
  assert.equal(jobRetryPolicyFor(SOURCE_SYNC_JOB_KIND).capMs, 60_000);
  for (let tick = 0; tick < 5; tick += 1) await worker.tick();
  assert.equal(failed.length, 5);
  for (const call of failed) {
    assert.equal(call[3].code, "source_runtime_replica_pending");
    assert.deepEqual(call[4], { retry: true, refundAttempt: true, delayMs: 5000 });
  }
  // The one-shot adoption of what an earlier build left failed: once per worker, and it never resets attempts to zero.
  assert.equal(queries.length, 1, "no timer re-arms the failed jobs");
  assert.doesNotMatch(queries[0][0], /attempts\s*=\s*0/);
  assert.match(queries[0][0], /LEAST\(attempts,max_attempts-1\)/);
  configureJobRetryPolicy(SOURCE_SYNC_JOB_KIND, { capMs: 3_600_000, maxDeferrals: 400 });
});

/**
 * Every SQL `attempts = 0` in the server, with why it is not a timer re-arming a failed row (E2 liveness 3). A new one fails this
 * test until it is either a deferral or named here with its reason. The reasons are this lane's reading of each site.
 */
const ATTEMPT_RESETS = Object.freeze({
  "pluginService.mjs": [1, "a person's explicit retry of a plugin apply"],
  "evidenceZoneMembership.mjs": [3, "a judged decision, or a new zone definition version (a person's save)"],
  "memoryHistoryPersistence.mjs": [1, "a history archive moved to a new phase (secret review requested): new work, not a retry"],
  "frontierPipeline.mjs": [7, "a new sighting, or a text that arrived late: the item takes its place again as new input"],
  "sourceService.mjs": [2, "a person's re-upload or replacement re-queues the ingest"],
  "vcrJobs.mjs": [1, "a job yielding a checkpointed turn: progress, so the per-turn death count starts again"],
  "productJobs.mjs": [1, "`rearm`, age-bounded by `createdWithinMs` (INV-17)"],
});

test("E2-liveness-3: no timer path resets a queue's attempts to zero — every SQL reset is named with its reason, and the item-1 queues have none", async () => {
  const files = await sources();
  /** @type {Record<string, number>} */
  const found = {};
  for (const { file, text } of files) {
    for (const literal of text.match(/`[^`]*`/gs) ?? []) {
      if (!/\b(UPDATE|INSERT|SET)\b/.test(literal)) continue;
      const hits = literal.match(/(?<![a-z_])attempts\s*=\s*0\b/g);
      if (hits) found[file] = (found[file] ?? 0) + hits.length;
    }
  }
  const scanned = new Set(files.map(({ file }) => file));
  for (const queue of ["openVikingSourceSync.mjs", "memoryIndexWithdrawals.mjs", "productJobs.mjs"]) assert.ok(scanned.has(queue), `the scan must reach ${queue}`);
  const claimSql = files.filter(({ file, text }) => ["openVikingSourceSync.mjs", "memoryIndexWithdrawals.mjs"].includes(file) && /attempts/.test(text));
  assert.equal(claimSql.length, 2, "both item-1 queues carry attempt SQL the scan read");
  assert.equal(found["openVikingSourceSync.mjs"] ?? 0, 0);
  assert.equal(found["memoryIndexWithdrawals.mjs"] ?? 0, 0);
  assert.ok(Object.keys(found).length > 0, "the scan found the known resets, so it is reading SQL at all");
  assert.deepEqual(Object.fromEntries(Object.entries(found).sort()),
    Object.fromEntries(Object.entries(ATTEMPT_RESETS).map(([file, [count]]) => [file, count]).sort()),
    "a new `attempts = 0` must be a deferral of the ledger, or named in ATTEMPT_RESETS with its reason");
});

// ---------------------------------------------------------------------------------------------------------------------------
// E2-vacuous-truth-1 / D3: every failure the code calls isolated is counted.

test("E2-D3: every isolated failure in src calls the counter by a registered name, and no comment-only site is left", async () => {
  const files = await sources();
  const used = new Map();
  const commentOnly = [];
  for (const { file, text } of files) {
    if (file === "isolatedFailure.mjs") continue;
    for (const match of text.matchAll(/noteIsolatedFailure\(\s*"([a-z0-9_]+)"/g)) used.set(match[1], [...(used.get(match[1]) ?? []), file]);
    for (const match of text.matchAll(/isolated:\s*((?:evimed|open_science)_[a-z0-9_]+)/g)) commentOnly.push(`${file}: ${match[1]}`);
  }
  assert.ok(used.size >= 35, `the scan found ${used.size} counted names; it must find the sites it scans`);
  const sites = [...used.values()].flat().length;
  assert.ok(sites >= 40, `the scan found ${sites} sites`);
  assert.deepEqual([...used.keys()].filter((name) => !Object.hasOwn(ISOLATED_FAILURE_METRICS, name)), [], "every name used is registered");
  assert.deepEqual(commentOnly, [], "a failure named only in a comment is counted by nobody");
  const exported = new Set(processCounterFamilies().map((family) => family.name));
  for (const name of Object.keys(ISOLATED_FAILURE_METRICS)) assert.ok(exported.has(name), `${name} is exported`);
});

test("E2-D3: an isolated failure is counted every time, logged once, never throws, and an unknown name is still counted", () => {
  const name = "evimed_run_stream_heartbeat_failures_total";
  const before = processCounterValue(name);
  const written = [];
  const original = process.stderr.write;
  process.stderr.write = /** @type {any} */ ((chunk) => { written.push(String(chunk)); return true; });
  try {
    for (let index = 0; index < 5; index += 1) noteIsolatedFailure(name, Object.assign(new Error("socket"), { code: "EPIPE" }));
    noteIsolatedFailure("evimed_not_registered_total", new Error("x"));
    noteIsolatedFailure("evimed_im_events_total", null, { kind: "notice_hook_failed" });
  } finally { process.stderr.write = original; }
  assert.equal(processCounterValue(name) - before, 5);
  assert.ok(written.filter((line) => line.includes(name)).length <= 1, "logged at most once per name");
  assert.ok(processCounterValue("open_science_isolated_failures_unregistered_total", { name: "evimed_not_registered_total" }) >= 1);
  assert.ok(processCounterValue("evimed_im_events_total", { kind: "notice_hook_failed" }) >= 1);
  const family = processCounterFamilies().find((item) => item.name === name);
  assert.ok(family && family.samples[0].value >= 5);
});

// ---------------------------------------------------------------------------------------------------------------------------
// E2-liveness-5 / E8-X1: a dead pump comes back; waits on the kernel are bounded.

test("E2-liveness-5 property: for any sequence of pump deaths the supervisor restarts within one backoff and never faster than its base", async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 1, max: 1_000 }), fc.integer({ min: 1, max: 64 }),
    fc.array(fc.record({ ranMs: fc.integer({ min: 0, max: 200_000 }), threw: fc.boolean() }), { minLength: 1, maxLength: 60 }),
    async (baseMs, factor, deaths) => {
      const maxMs = baseMs * factor;
      let clock = 0;
      const controller = new AbortController();
      const waits = [];
      const restarts = [];
      let index = 0;
      await superviseLoop({
        signal: controller.signal, baseMs, maxMs, now: () => clock,
        run: async () => {
          const death = deaths[index];
          index += 1;
          clock += death.ranMs;
          if (index >= deaths.length) controller.abort();
          if (death.threw) throw new Error("pump died");
        },
        sleep: async (ms) => { waits.push(ms); clock += ms; },
        onRestart: (restart) => restarts.push(restart),
      });
      assert.equal(restarts.length, deaths.length - 1, "every death but the one that came with the stop is restarted");
      let streak = 0;
      for (let at = 0; at < waits.length; at += 1) {
        streak = deaths[at].ranMs >= maxMs ? 1 : streak + 1;
        const expected = Math.min(maxMs, baseMs * 2 ** Math.min(streak - 1, 30));
        assert.equal(waits[at], expected, "the wait is the growing backoff, reset by a healthy run");
        assert.ok(waits[at] >= baseMs && waits[at] <= maxMs, "within [base, cap]: never dead longer than one cap, never faster than the base");
      }
      assert.equal(restarts.filter((restart) => restart.error !== undefined).length, deaths.slice(0, -1).filter((death) => death.threw).length);
    },
  ), { numRuns: 200 });
});

test("E8-X1: a downlink loop that exits is restarted by the supervisor and counted, instead of staying dead for the life of the process", async () => {
  let opened = 0;
  const pump = new RuntimeEventPump({
    runEvents: /** @type {any} */ ({ publish() {} }), isDshKernel: true, adoptIntervalMs: 60_000,
    restartBaseMs: 5, restartMaxMs: 20, reconnectDelayMs: 5, reconnectMaxDelayMs: 20,
    // A mux whose streams fail at once and whose close throws: the throw escapes the reconnect loop, which used to end it for good.
    openMux: async () => { opened += 1; return /** @type {any} */ ({ open() { throw new Error("stream refused"); }, close() { throw new Error("close failed"); } }); },
  });
  const before = processCounterValue("open_science_runtime_event_pump_restarts_total", { loop: "downlink" });
  pump.attach({ userId: "owner", id: "project" }, { url: "http://127.0.0.1:1" });
  const deadline = Date.now() + 3_000;
  while (opened < 4 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  await pump.closeAll();
  assert.ok(opened >= 4, `the loop was dialled ${opened} times; a dead loop dials once`);
  assert.ok(processCounterValue("open_science_runtime_event_pump_restarts_total", { loop: "downlink" }) - before >= 3);
});

test("E2-liveness-5: the reconnect wait grows with refusals up to its cap instead of a constant two seconds", async () => {
  const at = [];
  const pump = new RuntimeEventPump({
    runEvents: /** @type {any} */ ({ publish() {} }), isDshKernel: true, adoptIntervalMs: 60_000,
    reconnectDelayMs: 20, reconnectMaxDelayMs: 80,
    openMux: async () => { at.push(Date.now()); throw new Error("refused"); },
  });
  pump.attach({ userId: "owner", id: "project-reconnect" }, { url: "http://127.0.0.1:1" });
  const deadline = Date.now() + 3_000;
  while (at.length < 6 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  await pump.closeAll();
  assert.ok(at.length >= 6, `dialled ${at.length} times`);
  const gaps = at.slice(1).map((time, index) => time - at[index]);
  assert.ok(gaps[0] >= 15 && gaps[0] < 70, `first wait ${gaps[0]} is the base`);
  assert.ok(gaps[3] >= 70, `the fourth wait ${gaps[3]} reached the cap`);
  assert.ok(gaps.every((gap) => gap < 80 + 150), "never above the cap (plus scheduling slack)");
});

/** A kernel that accepts a request and never answers. */
async function silentKernel(t) {
  const sockets = new Set();
  const server = http.createServer(() => { /* never answers */ });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  return { url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}` };
}

test("E2-liveness-5: a pump unary call to a kernel that never answers settles within its deadline", async (t) => {
  const runtime = await silentKernel(t);
  const started = Date.now();
  await assert.rejects(callRuntimeUnary(runtime, "session/list", { _request: {} }, { timeoutMs: 200 }));
  assert.ok(Date.now() - started < 2_000, "settled within its deadline");
  // The pump's own long-lived signal does not lift the deadline.
  const live = new AbortController();
  const again = Date.now();
  await assert.rejects(callRuntimeUnary(runtime, "session/list", { _request: {} }, { timeoutMs: 200, signal: live.signal }));
  assert.ok(Date.now() - again < 2_000);
});

test("E2-liveness-5: a requestRuntime with no signal of its own has the configured default deadline; one with a signal keeps its own", async (t) => {
  const runtime = await silentKernel(t);
  const previous = runtimeCallDeadline.defaultMs;
  configureRuntimeCallDeadline(1_000);
  try {
    assert.equal(runtimeCallDeadline.defaultMs, 1_000);
    configureRuntimeCallDeadline("nonsense");
    assert.equal(runtimeCallDeadline.defaultMs, 1_000, "an invalid value leaves the deadline alone");
    const started = Date.now();
    await assert.rejects(requestRuntime(runtime, new URL(`${runtime.url}/api/session/list`), { method: "POST", body: "{}" }));
    assert.ok(Date.now() - started < 3_000, "the default deadline ended the call");
    const own = Date.now();
    await assert.rejects(requestRuntime(runtime, new URL(`${runtime.url}/api/x`), { method: "GET", timeoutMs: 150 }));
    assert.ok(Date.now() - own < 1_000, "a per-call deadline overrides the default");
  } finally { configureRuntimeCallDeadline(previous); }
});

// ---------------------------------------------------------------------------------------------------------------------------
// E2-no-deadlock-1: the pool's bounds.

test("E2-no-deadlock-1: every pool connection starts with lock_timeout and statement_timeout; invalid bounds are refused", () => {
  const database = new ControlPlaneDatabase({ databaseUrl: "postgres://u@127.0.0.1:1/evimed_test_x", databasePoolMax: 4, databaseConnectionTimeoutMs: 1_000,
    databaseLockTimeoutMs: 60_000, databaseStatementTimeoutMs: 900_000, databaseMaintenanceLockTimeoutMs: 600_000, databaseMaintenanceStatementTimeoutMs: 0 });
  assert.equal(database.pool.options.lock_timeout, 60_000);
  assert.equal(database.pool.options.statement_timeout, 900_000);
  assert.deepEqual(database.maintenanceBounds, { lockTimeoutMs: 600_000, statementTimeoutMs: 0 });
  const unbounded = new ControlPlaneDatabase({ databaseUrl: "postgres://u@127.0.0.1:1/evimed_test_x", databasePoolMax: 4, databaseConnectionTimeoutMs: 1_000 });
  assert.equal(unbounded.pool.options.lock_timeout, undefined, "0 or unset: no startup bound");
  assert.throws(() => new ControlPlaneDatabase({ databaseUrl: "postgres://u@127.0.0.1:1/evimed_test_x", databasePoolMax: 4, databaseConnectionTimeoutMs: 1_000,
    databaseLockTimeoutMs: 5 }), { code: "database_timeout_invalid" });
  void database.pool.end(); void unbounded.pool.end();
});

test("E2-no-deadlock-1: lock and statement time-outs are counted once each, by the call site that met them", async () => {
  assert.equal(databaseCallSite("Error\n    at noteDatabaseTimeout (file:///s/src/controlPlaneDatabase.mjs:9:1)\n    at async MemoryIndexing.rebuild (file:///s/src/memoryIndexing.mjs:270:7)"),
    "memoryIndexing.mjs:MemoryIndexing.rebuild");
  assert.equal(databaseCallSite("Error\n    at x (node:internal/a:1:1)"), "unknown");
  const lockBefore = processCounterFamilies().find((family) => family.name === "open_science_database_lock_timeouts_total").samples.reduce((sum, sample) => sum + sample.value, 0);
  const error = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
  noteDatabaseTimeout(error);
  noteDatabaseTimeout(error);
  noteDatabaseTimeout(Object.assign(new Error("other"), { code: "23505" }));
  const lockAfter = processCounterFamilies().find((family) => family.name === "open_science_database_lock_timeouts_total").samples.reduce((sum, sample) => sum + sample.value, 0);
  assert.equal(lockAfter - lockBefore, 1, "one error, one count, whichever wrapper saw it first");
});
