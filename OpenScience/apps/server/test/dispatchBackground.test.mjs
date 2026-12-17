// A dispatch answered before its runtime is up (R-PERF A1, 2026-12-10): the run is recorded, the call returns, and the runtime's wake, the
// prompt and everything behind it go on in the run's own task. Properties, not examples: whatever the wake and the prompt do, the run is
// never left starting, a cancel before the prompt stops the prompt, and the baseline cursor is on the ledger before the prompt goes out.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { AgentRunStore, orphanedNativeTurn } from "../src/agentRuns.mjs";
import { HttpError } from "../src/security.mjs";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";

// The deadlines under test are unreferenced timers (`deadline.mjs`: a pending deadline must not keep a stopping server alive), and a
// test that waits only for one holds nothing else: on Node 22 the event loop then ends mid-test ("Promise resolution is still pending
// but the event loop has already resolved", the whole file cancelled, CI 2026-12-11; Node 24's runner happened to hold the loop).
// The file keeps one referenced handle for as long as its tests run.
const eventLoopHold = setInterval(() => {}, 60_000);
after(() => clearInterval(eventLoopHold));

/** A small deterministic generator (mulberry32): the same seed, the same cases. @param {number} seed */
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
/** @template T @param {() => number} random @param {readonly T[]} items @returns {T} */
const pick = (random, items) => items[Math.floor(random() * items.length)];

const never = () => new Promise(() => {});

/**
 * @param {Record<string, any>} options store options
 * @param {(context: { store: AgentRunStore, project: any, ledger: () => Promise<any[]> }) => Promise<void>} fn
 */
async function withStore(options, fn) {
  const root = await mkdtemp(path.join(tmpdir(), "os-dispatch-bg-"));
  const project = { id: "p1", userId: "u1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const store = new AgentRunStore({ get: async (/** @type {any} */ _project, /** @type {string} */ sessionId) => ({ sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null }) }, {
    model: "deepseek/deepseek-v4-flash", monitorIntervalMs: 60_000, ...options,
  });
  try {
    await fn({ store, project, ledger: async () => (await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line)) });
  } finally {
    await store.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

const BASELINES = /** @type {const} */ (["ok", "throws", "hangs"]);
const PROMPTS = /** @type {const} */ (["ok", "definitive", "transport", "hangs", "not-accepted"]);
const CANCELS = /** @type {const} */ (["none", "at-once", "after-baseline"]);

/** One dispatch under a generated scenario; the final state is checked against what the scenario must produce. */
async function runScenario(/** @type {any} */ { store, project, ledger }, /** @type {number} */ index, /** @type {{ baseline: string, prompt: string, cancel: string }} */ scenario) {
  const sessionId = `ses_${index}`;
  /** @type {string[]} */ const order = [];
  let releaseBaseline = () => {};
  const gate = new Promise((resolve) => { releaseBaseline = () => resolve(undefined); });
  store.readSessionHistory = async (/** @type {any} */ _project, /** @type {string} */ _session, /** @type {any} */ options) => {
    if (options?.wake !== true) return [];
    order.push("baseline");
    if (scenario.baseline === "throws") throw new HttpError(503, "runtime_unavailable", "down");
    if (scenario.baseline === "hangs") return never();
    if (scenario.cancel === "after-baseline") await gate;
    return [];
  };
  let prompts = 0;
  const run = await store.dispatch(project, { sessionId, dispatchId: `d_${index}`, question: "q", waitForRoom: true }, async () => {
    prompts += 1;
    order.push("prompt");
    const written = (await ledger()).filter((event) => event.event === "baseline" && event.id === run.id);
    assert.equal(written.length, 1, "the baseline cursor is on the ledger before the prompt goes out");
    if (scenario.prompt === "hangs") return never();
    if (scenario.prompt === "definitive") throw Object.assign(new HttpError(409, "runtime_context_pending", "pending"), { definitivelyRejected: true });
    if (scenario.prompt === "transport") throw new HttpError(503, "runtime_unavailable", "dropped");
    if (scenario.prompt === "not-accepted") return { accepted: false };
    return { accepted: true };
  }, { background: true });
  // Answered before anything of the start has happened.
  assert.equal(run.status, "running");
  assert.equal(run.dispatchStatus, "dispatching");
  if (scenario.cancel === "at-once") await store.cancelRun(project, run.id, { by: "user" });
  if (scenario.cancel === "after-baseline") {
    await store.cancelRun(project, run.id, { by: "user" });
    releaseBaseline();
  }
  await store.dispatchTails.get(run.id)?.promise;
  const final = (await store.list(project)).find((item) => item.id === run.id);
  assert.ok(final, "the run is on the ledger");
  const tag = JSON.stringify({ index, ...scenario, status: final.status, dispatchStatus: final.dispatchStatus, errorCode: final.errorCode });
  // Never left starting.
  assert.ok(final.status !== "running" || final.dispatchStatus !== "dispatching", `left starting: ${tag}`);
  assert.equal(final.baselinePending === true && final.status === "running", false, `baseline never recorded for a live run: ${tag}`);
  if (scenario.cancel !== "none") {
    assert.equal(final.status, "canceled", tag);
    assert.equal(prompts, 0, `a cancel before the prompt stops the prompt: ${tag}`);
    return;
  }
  if (scenario.baseline === "hangs") { assert.equal(final.errorCode, "dispatch_timeout", tag); assert.equal(final.errorSubCode, "runtime_never_started", tag); assert.equal(prompts, 0, tag); return; }
  if (scenario.baseline === "throws") { assert.equal(final.errorCode, "runtime_unavailable", tag); assert.equal(prompts, 0, tag); return; }
  assert.deepEqual(order.slice(0, 2), ["baseline", "prompt"], tag);
  if (scenario.prompt === "ok") { assert.equal(final.status, "running", tag); assert.equal(final.dispatchStatus, "accepted", tag); }
  if (scenario.prompt === "hangs") { assert.equal(final.errorCode, "dispatch_timeout", tag); assert.equal(final.errorSubCode, undefined, tag); assert.equal(final.status, "failed", tag); }
  if (scenario.prompt === "definitive") { assert.equal(final.errorCode, "runtime_context_pending", tag); assert.equal(final.status, "failed", tag); }
  if (scenario.prompt === "not-accepted") { assert.equal(final.errorCode, "runtime_prompt_rejected", tag); assert.equal(final.status, "failed", tag); }
  // A lost connection after the prompt may have gone out: not failed, handed to the monitor.
  if (scenario.prompt === "transport") { assert.equal(final.status, "running", tag); assert.equal(final.dispatchStatus, "unknown", tag); }
}

test("R-PERF A1: whatever the wake and the prompt do, a dispatched run is never left starting (generated scenarios)", async () => {
  await withStore({ dispatchStepTimeoutMs: 20 }, async (context) => {
    const random = prng(1210);
    // The cases pinned from production: a start that hangs, a prompt that is refused, a prompt that goes through.
    const pinned = [
      { baseline: "hangs", prompt: "ok", cancel: "none" },
      { baseline: "ok", prompt: "definitive", cancel: "none" },
      { baseline: "ok", prompt: "ok", cancel: "none" },
    ];
    let index = 0;
    for (const scenario of pinned) await runScenario(context, index++, scenario);
    for (let count = 0; count < 200; count += 1) {
      await runScenario(context, index++, { baseline: pick(random, BASELINES), prompt: pick(random, PROMPTS), cancel: pick(random, CANCELS) });
    }
  });
});

test("R-PERF A1: the dispatch is answered while the runtime is still waking, and a repeat of its id is the run that exists", async () => {
  await withStore({ dispatchStepTimeoutMs: 5_000 }, async ({ store, project }) => {
    let wake = () => {};
    store.readSessionHistory = async (/** @type {any} */ _project, /** @type {string} */ _session, /** @type {any} */ options) => {
      if (options?.wake === true) await new Promise((resolve) => { wake = () => resolve(undefined); });
      return [];
    };
    let prompts = 0;
    const send = async () => { prompts += 1; return { accepted: true }; };
    const started = Date.now();
    const first = await store.dispatch(project, { sessionId: "ses_a", dispatchId: "d_a", question: "q", waitForRoom: true }, send, { background: true });
    assert.ok(Date.now() - started < 1_000, "answered without waiting for the runtime");
    assert.equal(first.dispatchStatus, "dispatching");
    // UX-19: the repeat is recognised before routing, spend and credits.
    const again = await store.replayDispatch(project, { sessionId: "ses_a", dispatchId: "d_a" });
    assert.equal(again?.id, first.id);
    assert.equal(await store.replayDispatch(project, { sessionId: "ses_a", dispatchId: "never_seen" }), null);
    await assert.rejects(store.replayDispatch(project, { sessionId: "ses_other", dispatchId: "d_a" }), (/** @type {any} */ error) => error.status === 409 && error.code === "agent_run_dispatch_conflict");
    assert.equal(prompts, 0, "nothing is sent while the runtime is not up");
    wake();
    await store.dispatchTails.get(first.id)?.promise;
    assert.equal(prompts, 1, "the prompt is sent once, by the run's own task");
    assert.equal((await store.list(project)).filter((run) => run.dispatchId === "d_a").length, 1);
  });
});

test("R-PERF A1: a run whose task is gone before its baseline was read - the process restarted - is settled, not left starting", async () => {
  await withStore({}, async ({ store, project }) => {
    store.readSessionHistory = (/** @type {any} */ _project, /** @type {string} */ _session, /** @type {any} */ options) => (options?.wake === true ? never() : Promise.resolve([]));
    const run = await store.dispatch(project, { sessionId: "ses_orphan", dispatchId: "d_orphan", question: "q" }, async () => ({ accepted: true }), { background: true });
    // A second store over the same ledger is what a restart sees: a started run with no baseline and no task.
    const restarted = new AgentRunStore({ get: async () => ({ sessionId: "ses_orphan", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null }) }, { model: "deepseek/deepseek-v4-flash", monitorIntervalMs: 60_000, readSessionHistory: async () => [] });
    try {
      const settled = await restarted.reconcileSession(project, "ses_orphan", run.id);
      assert.equal(settled?.status, "failed");
      assert.equal(settled?.errorCode, "dispatch_interrupted");
    } finally {
      await restarted.closeProject(project);
    }
  });
});

test("B2-5: a native turn with no end is settled only when the runtime it began in is gone (generated observations)", () => {
  const random = prng(205);
  const ids = [null, "startup_a", "startup_b"];
  const check = (/** @type {any} */ bornIn, /** @type {any} */ now, /** @type {number} */ silentMs) => {
    const settled = orphanedNativeTurn({ bornIn, now, silentMs });
    const gone = bornIn !== null && now !== null && bornIn !== now && silentMs >= 60_000;
    assert.equal(settled, gone, JSON.stringify({ bornIn, now, silentMs }));
  };
  // The pinned case of the finding: idle and silent for ten minutes in the same runtime (an attended question waiting for its answer).
  check("startup_a", "startup_a", 10 * 60_000);
  for (let count = 0; count < 300; count += 1) check(pick(random, ids), pick(random, ids), Math.floor(random() * 4 * 60_000));
});

test("a silent startup cannot hold a reservation through admission, baseline or admission drain", { timeout: 6000 }, async () => {
  let cases = 0;
  for (const wait of ["admission", "baseline", "drain"]) {
    for (const end of ["expire", "sweep", "cancel", "close"]) {
      const timeout = end === "expire" || end === "sweep";
      let clock = Date.parse("2026-12-14T02:41:00Z");
      await withStore({ now: () => new Date(clock), dispatchStepTimeoutMs: end === "expire" ? 150 : 600_000 }, async ({ store, project, ledger }) => {
        let release, reached;
        const gate = new Promise(resolve => { release = resolve; });
        const waiting = new Promise(resolve => { reached = resolve; });
        let prompts = 0;
        const input = { sessionId: "ses_silent", dispatchId: "d_silent", question: "q", automated: true };
        store.readSessionHistory = async (_p, _s, { wake }) => {
          if (!wake) throw new HttpError(409, "runtime_not_running", "not running");
          reached();
          await gate;
          return [];
        };
        const admit = async work => {
          if (wait === "admission") { reached(); await gate; }
          try { await work(); }
          finally { if (wait === "drain") await never(); }
        };
        const run = await store.dispatch(project, input, async () => { prompts++; }, { background: true, admit });
        const tail = store.dispatchTails.get(run.id).promise;
        try {
          await waiting;
          const [pending] = await store.list(project);
          assert.equal(pending.phase, "reserved");
          assert.equal(await store.recordProgress(project, pending), null);
          if (end === "sweep") {
            clock += 35 * 60_000;
            await store.sweepLifecycle([project]);
          }
          if (end === "cancel") await store.cancelRun(project, run.id, { by: "user" });
          if (end === "close") await store.closeProject(project);
          await tail;
          const replay = await store.replayDispatch(project, input);
          assert.equal(replay.id, run.id);
          assert.equal(replay.status, timeout ? "failed" : "canceled");
          assert.equal(replay.errorCode, timeout ? "dispatch_timeout" : "runtime_canceled");
          if (timeout) assert.equal(replay.errorSubCode, "runtime_never_started");
          assert.equal(store.dispatchOwners.has(run.id) || store.dispatchTails.has(run.id), false);
          assert.equal((await store.activeRuns(project)).length, 0);
        } finally { release(); }
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(prompts, 0, "even late admission cannot send");
        assert.equal((await ledger()).filter(row => row.event === "finished").length, 1);
        cases++;
      });
    }
  }
  assert.equal(cases, 12);
});

test("the startup failure is written outside the returned request's closed transaction", async () => {
  const db = new ControlPlaneDatabase({ databasePoolMax: 1, databaseConnectionTimeoutMs: 500 }, { pool: new EventEmitter() });
  const client = {};
  db.checkedOutClients.add(client);
  await withStore({ dispatchStepTimeoutMs: 60, independentWork: work => db.withoutTransactionClient(work) }, async ({ store, project }) => {
    store.sourceDeletion = { ledger: { deletedIds: async () => { db.transactionScope(); return []; } } };
    store.readSessionHistory = never;
    const run = await db.withTransactionClient(client, () => store.dispatch(project,
      { sessionId: "ses_scope", dispatchId: "d_scope", question: "q", automated: true }, never,
      { background: true, admit: work => db.withoutTransactionClient(work) }));
    await store.dispatchTails.get(run.id).promise;
    const [ended] = await store.list(project);
    assert.equal(ended.status, "failed");
    assert.equal(ended.errorSubCode, "runtime_never_started");
  });
});

test("startup recovery at the budget boundary is absorbing, even with a late wake and repeated sweeps", async () => {
  const began = Date.parse("2026-12-14T02:41:00Z");
  const budget = 600_000;
  for (const elapsed of [budget - 1, budget, 35 * 60_000]) {
    let clock = began;
    let finishes = 0, prompts = 0, release;
    const options = { dispatchStepTimeoutMs: budget, now: () => new Date(clock), onRunFinished: async () => { finishes++; } };
    await withStore(options, async ({ store, project, ledger }) => {
      const wake = new Promise(resolve => { release = resolve; });
      store.readSessionHistory = () => wake;
      const input = { sessionId: "ses_restart", dispatchId: "d_restart", question: "q", automated: true };
      const run = await store.dispatch(project, input, async () => { prompts++; }, { background: true });
      const tail = store.dispatchTails.get(run.id).promise;
      clock += elapsed;
      const restarted = new AgentRunStore(store.researchSessions, { ...options, model: store.model });
      try {
        await Promise.all([restarted.reconcileSession(project, input.sessionId, run.id), restarted.sweepLifecycle([project])]);
        release([]);
        await tail;
        await restarted.sweepLifecycle([project]);
        const ended = await restarted.replayDispatch(project, input);
        assert.equal(ended.status, "failed");
        assert.equal(ended.errorCode, elapsed < budget ? "dispatch_interrupted" : "dispatch_timeout");
        if (elapsed >= budget) assert.equal(ended.errorSubCode, "runtime_never_started");
        assert.equal(finishes, 1);
        assert.equal(prompts, 0);
        assert.equal((await ledger()).filter(row => row.event === "finished").length, 1);
      } finally { release([]); await restarted.closeAll(); }
    });
  }
});

test("normal and slow starts with an owned event keep their turn past the startup budget", async () => {
  const budget = 600_000;
  for (const elapsed of [0, budget - 1]) {
    let clock = Date.parse("2026-12-14T02:41:00Z");
    const history = [];
    await withStore({ dispatchStepTimeoutMs: budget, now: () => new Date(clock), readSessionHistory: async (_p, _s, { wake }) => {
      if (wake) clock += elapsed;
      return history;
    } }, async ({ store, project }) => {
      const input = { sessionId: "ses_live", dispatchId: "d_live", question: "q", automated: true };
      const run = await store.dispatch(project, input, async (_session, record) => {
        history.push({ info: { id: "message", role: "user", source: "user", sourceRequestId: record.kernelRequestIds[0], turnStartSeq: 1 }, parts: [] });
        await store.recordProgress(project, record);
        clock += budget;
        await store.sweepLifecycle([project]);
        return { accepted: true };
      }, { background: true });
      await store.dispatchTails.get(run.id).promise;
      await store.sweepLifecycle([project]);
      const live = await store.reconcileSession(project, input.sessionId, run.id);
      assert.equal(live.status, "running");
      assert.equal(live.dispatchStatus, "accepted");
      assert.equal(live.observedMessages, 1);
    });
  }
});
