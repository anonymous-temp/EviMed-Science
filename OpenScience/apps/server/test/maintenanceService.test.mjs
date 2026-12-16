import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { MaintenanceService } from "../src/maintenanceService.mjs";
import { TaskManager } from "../src/taskManager.mjs";

const EMPTY_ACTIVITY = Object.freeze({
  activeCommands: 0,
  activeTasks: 0,
  backgroundOperations: 0,
  runningAgentRuns: 0,
  runtimes: { busy: 0, idle: 0, unknown: 0 },
});

class FakeDatabase {
  constructor(now) {
    this.now = now;
    this.lease = null;
    this.runningJobs = 0;
    this.pendingPrompts = 0;
    this.activeDatabaseSessions = 0;
    this.trace = [];
    this.isolation = "read committed";
  }

  async transaction(operation) {
    this.trace.push("begin");
    try {
      const result = await operation({ query: (text, values = []) => this.query(text, values) });
      this.trace.push("commit");
      return result;
    } catch (error) {
      this.trace.push("rollback");
      throw error;
    }
  }

  async query(text, values = []) {
    const sql = typeof text === "string" ? text : text.text;
    this.trace.push(sql.replace(/\s+/g, " ").trim());
    if (/current_setting\('transaction_isolation'\)/.test(sql)) return { rows: [{ isolation: this.isolation }] };
    if (/pg_advisory_xact_lock_shared/.test(sql)) return { rows: [{ locked: true }] };
    if (/pg_advisory_xact_lock/.test(sql)) return { rows: [{ locked: true }] };
    if (/INSERT INTO evimed_product\.maintenance_lease/.test(sql)) {
      const [requestId, ttlSeconds] = values;
      if (this.lease && (this.lease.durableHold || this.lease.expiresAt > this.now()) && this.lease.requestId !== requestId) return { rows: [] };
      const requestedAt = new Date(this.now());
      this.lease = {
        requestId,
        requestedAt,
        expiresAt: new Date(this.now() + ttlSeconds * 1000),
        durableHold: this.lease?.durableHold ?? false,
      };
      return { rows: [this.row()] };
    }
    if (/UPDATE evimed_product\.maintenance_lease SET durable_hold=true/.test(sql)) {
      if (!this.lease || this.lease.requestId !== values[0] || (!this.lease.durableHold && this.lease.expiresAt <= this.now())) return { rows: [] };
      this.lease.durableHold = true;
      return { rows: [this.row()] };
    }
    if (/DELETE FROM evimed_product\.maintenance_lease/.test(sql)) {
      if (!this.lease || this.lease.requestId !== values[0]) return { rows: [] };
      const row = this.row();
      this.lease = null;
      return { rows: [row] };
    }
    if (/FROM evimed_product\.maintenance_lease/.test(sql)) {
      return { rows: this.lease && (this.lease.expiresAt > this.now() || (sql.includes('durable_hold') && this.lease.durableHold)) ? [this.row()] : [] };
    }
    if (/FROM evimed_product\.jobs/.test(sql)) return { rows: [{
      running_jobs: String(this.runningJobs),
      pending_prompts: String(this.pendingPrompts),
      active_sessions: String(this.activeDatabaseSessions),
    }] };
    throw new Error(`Unexpected query: ${sql}`);
  }

  row() {
    return {
      request_id: this.lease.requestId,
      requested_at: this.lease.requestedAt,
      expires_at: this.lease.expiresAt,
      durable_hold: this.lease.durableHold ?? false,
    };
  }
}

function fixture(activity = async () => EMPTY_ACTIVITY) {
  let now = Date.parse("2026-09-07T02:00:00.000Z");
  const database = new FakeDatabase(() => now);
  const timers = [];
  const service = new MaintenanceService(database, {
    inspectActivity: activity,
    now: () => new Date(now),
    setTimer: (callback, delay) => {
      const timer = { callback, delay, canceled: false, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => { timer.canceled = true; },
    migrate: async () => {},
  });
  return { database, service, timers, advance(ms) { now += ms; } };
}

test("maintenance admission closes atomically while admitted work is allowed to finish", async () => {
  const { database, service } = fixture();
  await service.initialize();
  let finishMutation;
  const mutationFinished = new Promise((resolve) => { finishMutation = resolve; });
  const mutation = service.withMutation(async () => {
    database.trace.push("operation");
    await mutationFinished;
  });
  while (!database.trace.includes("operation")) await new Promise((resolve) => setImmediate(resolve));

  const requested = await service.request({ requestId: "recovery-set-1", ttlSeconds: 30 });
  assert.equal(requested.state, "draining");
  assert.equal(requested.blockers.activeMutations, 1);
  await assert.rejects(service.withMutation(async () => assert.fail("must not enter")), {
    code: "maintenance_active",
    status: 503,
  });

  finishMutation();
  await mutation;
  assert.equal((await service.status()).state, "idle");
  const commit = database.trace.indexOf("commit");
  const operation = database.trace.indexOf("operation");
  assert.ok(commit >= 0 && commit < operation, "customer work must run after the shared advisory-lock transaction has ended");
  assert.equal(database.trace.some((row) => row.includes("pg_advisory_xact_lock_shared")), true);
  assert.equal(database.trace.some((row) => row.includes("pg_advisory_xact_lock") && !row.includes("_shared")), true);
});

test("unknown activity fails closed and a competing owner cannot replace or release the lease", async () => {
  const { service } = fixture(async () => { throw new Error("synthetic inspector failure"); });
  await service.initialize();
  await service.request({ requestId: "recovery-set-owner", ttlSeconds: 30 });
  const status = await service.status();
  assert.equal(status.state, "draining");
  assert.equal(status.blockers.unknown, 1);
  assert.equal(JSON.stringify(status).includes("synthetic inspector failure"), false);
  await assert.rejects(service.request({ requestId: "another-owner", ttlSeconds: 30 }), {
    code: "maintenance_conflict",
    status: 409,
  });
  await assert.rejects(service.release({ requestId: "another-owner" }), {
    code: "maintenance_conflict",
    status: 409,
  });
});

test("lease expiry automatically reopens admission without a release request", async () => {
  const { service, timers, advance } = fixture();
  await service.initialize();
  await service.request({ requestId: "expiring-owner", ttlSeconds: 30 });
  assert.equal(service.claimingAllowed(), false);
  const activeTimers = timers.filter((timer) => !timer.canceled);
  assert.equal(activeTimers.length, 1);
  assert.ok(activeTimers[0].delay > 0 && activeTimers[0].delay <= 30_000);
  advance(30_001);
  await activeTimers[0].callback();
  assert.equal(service.claimingAllowed(), true);
  assert.equal((await service.status()).state, "open");
});

test('a protective hold survives expiry and restart, same-owner renewal cannot clear it, and only its owner releases it', async () => {
  const { service, database, timers, advance } = fixture();
  await service.initialize();
  await service.request({ requestId: 'held-backup', ttlSeconds: 30 });
  await assert.rejects(service.hold({ requestId: 'other-owner' }), { code: 'maintenance_conflict' });
  const held = await service.hold({ requestId: 'held-backup' });
  assert.equal(held.lease.durableHold, true);
  assert.equal(timers.filter(timer => !timer.canceled).length, 1);
  assert.equal(timers.filter(timer => !timer.canceled)[0].delay, 1000);
  advance(3_600_001);
  assert.equal((await service.status()).lease.durableHold, true);
  await assert.rejects(service.withMutation(async () => assert.fail('must remain fenced')), { code: 'maintenance_active' });
  const restarted = new MaintenanceService(database, { migrate: async () => {}, inspectActivity: async () => EMPTY_ACTIVITY });
  await restarted.initialize();
  assert.equal(restarted.claimingAllowed(), false);
  const renewed = await restarted.request({ requestId: 'held-backup', ttlSeconds: 5 });
  assert.equal(renewed.lease.durableHold, true);
  await assert.rejects(restarted.request({ requestId: 'other-owner', ttlSeconds: 30 }), { code: 'maintenance_conflict' });
  await assert.rejects(restarted.release({ requestId: 'other-owner' }), { code: 'maintenance_conflict' });
  await restarted.release({ requestId: 'held-backup' });
  assert.equal(restarted.claimingAllowed(), true);
  await restarted.close(); await service.close();
});

test("running jobs, tasks, background work and runtime unknowns all prevent idle", async () => {
  const activity = async () => ({
    activeCommands: 1,
    activeTasks: 2,
    backgroundOperations: 3,
    runningAgentRuns: 4,
    runtimes: { busy: 5, idle: 6, unknown: 7 },
  });
  const { database, service } = fixture(activity);
  database.runningJobs = 8;
  database.pendingPrompts = 9;
  database.activeDatabaseSessions = 10;
  await service.initialize();
  const result = await service.request({ requestId: "busy-owner", ttlSeconds: 30 });
  assert.equal(result.state, "draining");
  assert.deepEqual(result.blockers, {
    activeMutations: 0,
    activeCommands: 1,
    activeTasks: 2,
    backgroundOperations: 3,
    runningAgentRuns: 4,
    runningProductJobs: 8,
    pendingPromptAdmissions: 9,
    activeDatabaseSessions: 10,
    busyRuntimes: 5,
    unknownRuntimes: 7,
    unknown: 0,
  });
});

test("activity is readable without a lease, and reading it drains nothing", async () => {
  const activity = async () => ({
    activeCommands: 0,
    activeTasks: 0,
    backgroundOperations: 0,
    runningAgentRuns: 2,
    runtimes: { busy: 1, idle: 3, unknown: 0 },
  });
  const { service } = fixture(activity);
  await service.initialize();
  const seen = await service.activity();
  assert.equal(seen.runningAgentRuns, 2, "the release switch reads the runs a switch would reap");
  assert.equal(seen.busyRuntimes, 1);
  assert.equal((await service.status()).state, "open", "no lease was taken");
  assert.equal(service.claimingAllowed(), true);
});

test("TaskManager keeps already queued work intact while maintenance pauses claims", async (t) => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "maintenance-task-"));
  const metaDir = path.join(root, "meta");
  await mkdir(metaDir);
  let allowed = false;
  let invoked = 0;
  const manager = new TaskManager({
    commandTimeoutMs: 1000,
    maxConcurrentTasks: 1,
    maxConcurrentTasksPerProject: 1,
    maxLogFileBytes: 1024 * 1024,
    maxQueuedTasks: 10,
    maxQueuedTasksPerProject: 10,
  }, async () => { invoked += 1; }, { claimAllowed: () => allowed });
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const project = { id: "project", userId: "user", rootDir: root, metaDir };
  const ctx = { config: {}, store: {}, runtimeManager: {}, commands: {}, req: { url: "/api/tasks", headers: {}, socket: {} },
    res: null, user: { id: "user" }, project };
  const queued = await manager.enqueue("synthetic", {}, ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(invoked, 0);
  assert.equal((await manager.get(ctx, queued.id)).status, "queued");

  allowed = true;
  manager.resumeClaims();
  // Admission starts the owned run synchronously, but the command follows
  // persisted state/event I/O. Await completion instead of 100 ms of CI time.
  const resumed = manager.tasks.get(queued.id)?.runPromise;
  assert.ok(resumed, "resuming claims must admit the retained queued task");
  await resumed;
  assert.equal(invoked, 1);
  assert.equal((await manager.get(ctx, queued.id)).status, "succeeded");
});


test("expired physical render and compute work remains in the release switch's running-job count", async () => {
  const { service } = fixture(async () => ({ ...EMPTY_ACTIVITY, heavyWorkJobs: 2 }));
  await service.initialize();
  assert.equal((await service.activity()).runningProductJobs, 2);
  const held = await service.request({ requestId: "render-recovery", ttlSeconds: 30 });
  assert.equal(held.state, "draining");
  assert.equal(held.blockers.runningProductJobs, 2);
});

// What a release switch asks about instead of everything (host-release-switch.sh, item 11): the work a researcher started,
// reported apart from the platform's own background work. A drained window never uses it — its blockers are the whole platform.
test("the interactive activity is what a researcher owns, and says nothing when the composition does not", async () => {
  const base = { activeCommands: 0, activeTasks: 0, backgroundOperations: 0, runningAgentRuns: 3, runtimes: { busy: 2, idle: 0, unknown: 0 } };
  const ask = async (activity) => fixture(async () => activity).service.interactiveActivity();
  assert.deepEqual(await ask({ ...base, interactive: { runningAgentRuns: 1, busyRuntimes: 0 } }), { runningAgentRuns: 1, busyRuntimes: 0 });
  assert.equal(await ask(base), null, "an older composition does not say");
  assert.equal(await ask({ ...base, interactive: { runningAgentRuns: -1, busyRuntimes: 0 } }), null);
  assert.equal(await ask({ ...base, interactive: { runningAgentRuns: 1.5, busyRuntimes: 0 } }), null);
  assert.equal(await fixture(async () => { throw new Error("inspection failed"); }).service.interactiveActivity(), null);
  // The blockers a drained window waits on still count everything.
  const { service } = fixture(async () => ({ ...base, interactive: { runningAgentRuns: 0, busyRuntimes: 0 } }));
  await service.initialize();
  assert.equal((await service.activity()).runningAgentRuns, 3);
  assert.equal((await service.activity()).busyRuntimes, 2);
});

test("read-fence failure rolls back the admitted counter and successful release remains idempotent", async () => {
  const { database, service } = fixture();
  database.readFence = async operation => {
    await database.transaction(operation);
    throw new Error('synthetic read-fence cleanup failure');
  };
  await assert.rejects(service.admitMutation(), /synthetic read-fence cleanup failure/);
  assert.equal(service.activeMutations, 0);
  database.readFence = operation => database.transaction(operation);
  const release = await service.admitMutation();
  assert.equal(service.activeMutations, 1);
  release(); release();
  assert.equal(service.activeMutations, 0);
});


test("maintenance admission refuses snapshot isolation before acquiring a lock or incrementing work", async () => {
  for (const isolation of ['repeatable read', 'serializable', undefined]) {
    const { database, service } = fixture();
    database.isolation = isolation;
    await assert.rejects(service.admitMutation(), { code: 'maintenance_state_invalid' });
    assert.equal(service.activeMutations, 0);
    assert.equal(database.trace.some(sql => /pg_advisory_xact_lock_shared/.test(sql)), false);
  }
});
