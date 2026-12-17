// Every run of the run ledger reaches an end by its wall-clock deadline, whatever restarts happen; a platform-written end stops the
// kernel turn; a superseded placeholder ends through the one finishing function; terminal states are absorbing (2026-12-11, lane L1).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { isTerminalRunPhase, runPhase } from "../../../packages/domain/src/states.mjs";
import { AgentRunStore, pendingQuestionCall } from "../src/agentRuns.mjs";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-11T03:00:00.000Z");

/** A process that dies: its monitors stop, its ledger is left as it is (a shutdown's `closeAll` would cancel the running runs). */
async function crash(/** @type {any} */ store) {
  store.closing = true;
  const monitors = [...store.monitors.values()];
  for (const monitor of monitors) monitor.cancel();
  await Promise.allSettled(monitors.map((monitor) => monitor.promise));
}

/** A temporary project and a run store over it, whose clock and kernel the test drives. */
async function fixture(root, name, { deadlineMs = 24 * HOUR, sessions = null } = {}) {
  const project = { id: name, userId: "lane-l1", rootDir: path.join(root, name), workspaceDir: path.join(root, name, "workspace"), metaDir: path.join(root, name, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const binding = { sessionId: "ses_deadline", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  return { project, binding, make: (/** @type {{ now: () => Date, stops: string[], status?: () => string, finished?: any[], extra?: Record<string, any> }} */ io) => new AgentRunStore(sessions ?? { get: async () => binding }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: HOUR, monitorMaxPolls: 3600, runDeadlineMs: deadlineMs,
    now: io.now, stopKernelTurn: async (_project, sessionId) => { io.stops.push(sessionId); },
    readSessionStatus: async () => io.status?.() ?? "idle",
    onRunFinished: async (_project, run) => { io.finished?.push(run); },
    ...(io.extra ?? {}),
  }) };
}

test("E2-liveness-1 C-05 for any run and any number of restarts, the run is terminal by its deadline plus one sweep, and its kernel turn is stopped (fast-check)", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-deadline-"));
  let checked = 0;
  let attempts = 0;
  try {
    await fc.assert(fc.asyncProperty(
      fc.integer({ min: 1, max: 48 }), // the bound, in hours
      fc.array(fc.double({ min: 0, max: 0.999, noNaN: true }), { maxLength: 6 }), // restart instants, as fractions of the bound
      fc.integer({ min: 0, max: 10 * 60_000 }), // how far past the deadline the last sweep is
      async (hours, restarts, overshoot) => {
        attempts += 1;
        const name = `p${attempts}`;
        const deadlineMs = hours * HOUR;
        const f = await fixture(root, name, { deadlineMs });
        let clock = T0;
        const stops = /** @type {string[]} */ ([]);
        let store = f.make({ now: () => new Date(clock), stops });
        const run = await store.dispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: `d-${name}` }, async () => ({ accepted: true }));
        assert.equal(Date.parse(run.deadlineAt), T0 + deadlineMs, "the deadline is written at reservation, from the start");
        // Restarts before the deadline: each a new process over the same ledger, adopting the run as a restart does.
        for (const fraction of [...restarts].sort((a, b) => a - b)) {
          await crash(store);
          clock = T0 + Math.floor(fraction * deadlineMs);
          store = f.make({ now: () => new Date(clock), stops });
          await store.adoptRunningRuns([f.project]);
          assert.equal((await store.list(f.project)).find((item) => item.id === run.id)?.status, "running", "before its deadline a run is not ended");
        }
        // One sweep after the deadline, in whatever process is alive then: the poll count it restarted means nothing.
        clock = T0 + deadlineMs + overshoot;
        await store.sweepLifecycle([f.project]);
        const ended = (await store.list(f.project)).find((item) => item.id === run.id);
        assert.equal(ended.status, "failed");
        assert.equal(ended.errorCode, "runtime_monitor_timeout");
        assert.ok(stops.includes(f.binding.sessionId), "the kernel turn of a run ended by its deadline is stopped");
        assert.equal(store.lifecycle.deadlineEnded, 1);
        await crash(store);
        checked += 1;
      },
    ), { numRuns: 200 });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  assert.equal(checked, 200, "the property ran its cases");
});

test("E8-13 a run whose monitor runs out of polls is ended and its kernel turn is stopped, so ledger and kernel agree", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-timeout-"));
  try {
    const f = await fixture(root, "timeout");
    const stops = /** @type {string[]} */ ([]);
    const store = f.make({ now: () => new Date(T0), stops, extra: { monitorMaxPolls: 2, monitorWait: async () => {} } });
    const run = await store.dispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: "d-timeout" }, async () => ({ accepted: true }));
    await store.monitors.get(run.id)?.promise;
    const ended = (await store.list(f.project)).find((item) => item.id === run.id);
    assert.deepEqual([ended.status, ended.errorCode], ["failed", "runtime_monitor_timeout"]);
    assert.deepEqual(stops, [f.binding.sessionId]);
    assert.equal(store.lifecycle.monitorTimeouts, 1);
    await store.closeAll();
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("E2-liveness-1 the monitor itself ends a run past its stored deadline on its next poll, whatever polls it has left", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-monitor-deadline-"));
  try {
    const f = await fixture(root, "monitor", { deadlineMs: HOUR });
    let clock = T0;
    const stops = /** @type {string[]} */ ([]);
    /** @type {(() => void) | null} */
    let wake = null;
    const store = f.make({ now: () => new Date(clock), stops, extra: { monitorWait: (/** @type {number} */ _ms, /** @type {any} */ onWake) => new Promise((resolve) => { wake = () => resolve(undefined); onWake(wake); }) } });
    const run = await store.dispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: "d-monitor" }, async () => ({ accepted: true }));
    for (let tries = 0; tries < 3000 && !wake; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(wake, "the monitor reached its wait");
    clock = T0 + HOUR + 1;
    /** @type {any} */ (wake)();
    await store.monitors.get(run.id)?.promise;
    const ended = (await store.list(f.project)).find((item) => item.id === run.id);
    assert.deepEqual([ended.status, ended.errorCode], ["failed", "runtime_monitor_timeout"]);
    assert.equal(store.lifecycle.deadlineEnded, 1);
    assert.deepEqual(stops, [f.binding.sessionId]);
    await store.closeAll();
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("C-03 a dispatch that takes over an adopted placeholder ends it through the finishing function: hooks run, its busy kernel turn is stopped first", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-supersede-"));
  try {
    /** @type {Map<string, any>} */
    const bound = new Map();
    const f = await fixture(root, "supersede", { sessions: { get: async (_project, id) => bound.get(id) ?? null } });
    const stops = /** @type {string[]} */ ([]);
    const finished = /** @type {any[]} */ ([]);
    const order = /** @type {string[]} */ ([]);
    const store = f.make({ now: () => new Date(T0), stops, status: () => "busy", finished, extra: {
      stopKernelTurn: async (/** @type {any} */ _project, /** @type {string} */ sessionId) => { stops.push(sessionId); order.push("stop"); },
    } });
    const placeholder = await store.adoptRuntimeSession(f.project, "ses_shared", {});
    assert.equal(placeholder.status, "running");
    bound.set("ses_shared", { ...f.binding, sessionId: "ses_shared" });
    const run = await store.dispatch(f.project, { sessionId: "ses_shared", dispatchId: "d-take" }, async () => { order.push("prompt"); return { accepted: true }; });
    const runs = await store.list(f.project);
    const old = runs.find((item) => item.id === placeholder.id);
    assert.deepEqual([old.status, old.errorCode], ["canceled", "superseded_by_dispatch"]);
    assert.equal(runs.find((item) => item.id === run.id).status, "running");
    for (const pending of [...store.backgroundLabels]) await pending;
    assert.ok(finished.some((item) => item.id === placeholder.id), "the superseded run's finished hooks ran (settlement, transcript, memory)");
    assert.deepEqual(order, ["stop", "prompt"], "the placeholder's busy turn is stopped before the new prompt goes out");
    assert.equal(store.lifecycle.superseded, 1);
    // The ledger holds one `finished` for the placeholder, written by the funnel.
    const ledger = (await store.readLedger(f.project)).events.filter((event) => event.event === "finished" && event.id === placeholder.id);
    assert.equal(ledger.length, 1);
    await store.closeAll();
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("C-24 a project whose ledger cannot be read at adoption is counted and retried by the next sweep, which gives its running run a monitor", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-adopt-"));
  try {
    const f = await fixture(root, "adopt");
    const stops = /** @type {string[]} */ ([]);
    const first = f.make({ now: () => new Date(T0), stops });
    const run = await first.dispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: "d-adopt" }, async () => ({ accepted: true }));
    await crash(first);
    const store = f.make({ now: () => new Date(T0 + 60_000), stops });
    const list = store.list.bind(store);
    let failing = true;
    store.list = async (/** @type {any} */ project) => { if (failing) throw Object.assign(new Error("EMFILE"), { code: "EMFILE" }); return list(project); };
    const outcome = await store.adoptRunningRuns([f.project]);
    assert.deepEqual([outcome.adopted, outcome.unreadable], [0, 1]);
    assert.equal(store.lifecycle.adoptionLedgerUnreadable, 1);
    assert.equal(store.monitors.has(run.id), false);
    failing = false;
    // The sweep is handed no projects at all here: the unreadable one is remembered and read again.
    const swept = await store.sweepLifecycle([]);
    assert.equal(swept.adopted, 1);
    assert.equal(swept.unreadable, 0);
    assert.equal(store.monitors.has(run.id), true);
    await store.closeAll();
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("C-06 a dispatch lookup is three-valued: found, absent, or unknown when the ledger cannot be read", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-lookup-"));
  try {
    const f = await fixture(root, "lookup");
    const store = f.make({ now: () => new Date(T0), stops: [] });
    const run = await store.dispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: "d-look" }, async () => ({ accepted: true }));
    assert.deepEqual(await store.findByDispatchId(f.project, "d-look"), { state: "found", run: (await store.list(f.project)).find((item) => item.id === run.id) });
    assert.deepEqual(await store.findByDispatchId(f.project, "d-none"), { state: "absent" });
    store.list = async () => { throw Object.assign(new Error("corrupt"), { code: "agent_runs_corrupt" }); };
    assert.equal((await store.findByDispatchId(f.project, "d-look")).state, "unknown");
    await store.closeAll();
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("C-06 the dispatch-failure paths and the learning evidence read never take a destructive or learning step on a failed ledger read", async () => {
  const source = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/server.mjs"), "utf8");
  const ends = [...source.matchAll(/endBoundedRuntime\(project, dispatchId\)/g)];
  assert.ok(ends.length >= 2, "the two dispatch error paths were found");
  for (const match of ends) {
    const line = source.slice(source.lastIndexOf("\n", match.index), match.index);
    assert.match(line, /lookup\.state === "absent"/, "the runtime is ended only on a definite absence");
  }
  assert.doesNotMatch(source, /\(await agentRuns\.list\(project\)\.catch\(\(\) => \[\]\)\)\.find\(\(run\) => run\.dispatchId === dispatchId\)/);
  assert.match(source, /if \(lookup\.state === "absent"\) await learningEvidence\?\.onNewTurn/);
});

test("INV-terminal-absorbing for any sequence of lifecycle operations after a run ends, its status, code, finish time and terminal phase do not move (fast-check)", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-absorb-"));
  let index = 0;
  try {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom("failed", "canceled", "succeeded"),
      fc.array(fc.constantFrom("sweep-past-deadline", "end-overdue", "finish-again", "mark-dispatch", "notice", "adopt", "supersede", "progress"), { minLength: 1, maxLength: 8 }),
      async (status, operations) => {
        const name = `a${index}`;
        index += 1;
        const f = await fixture(root, name, { deadlineMs: HOUR });
        let clock = T0;
        const store = f.make({ now: () => new Date(clock), stops: [] });
        const run = await store.dispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: `d-${name}` }, async () => ({ accepted: true }));
        const settled = await store.finishInternal(f.project, run.id, { status, errorCode: status === "succeeded" ? null : "runtime_stopped", artifacts: [], verification: "unchecked" });
        for (const operation of operations) {
          clock += HOUR;
          if (operation === "sweep-past-deadline") await store.sweepLifecycle([f.project]);
          if (operation === "end-overdue") await store.endOverdue(f.project, run.id, "deadline");
          if (operation === "finish-again") await store.finishInternal(f.project, run.id, { status: "failed", errorCode: "runtime_monitor_timeout", artifacts: [] });
          if (operation === "mark-dispatch") await store.markDispatch(f.project, run.id, "unknown").catch(() => null);
          if (operation === "notice") await store.appendQualityNotices(f.project, run.id, [{ code: "run_stall_observed", severity: "advice", text: "x", detail: "x" }]);
          if (operation === "adopt") await store.adoptRunningRuns([f.project]);
          if (operation === "supersede") await store.supersedeRun(f.project, (await store.list(f.project)).find((item) => item.id === run.id));
          if (operation === "progress") await store.recordProgress(f.project, (await store.list(f.project)).find((item) => item.id === run.id)).catch(() => null);
        }
        const now = (await store.list(f.project)).find((item) => item.id === run.id);
        assert.deepEqual([now.status, now.errorCode, now.finishedAt], [settled.status, settled.errorCode, settled.finishedAt]);
        assert.ok(isTerminalRunPhase(runPhase({ status: now.status, dispatchStatus: now.dispatchStatus, verification: now.verification, hasProgressEvent: true })));
        assert.equal((await store.readLedger(f.project)).events.filter((event) => event.event === "finished" && event.id === run.id).length, 1);
        await crash(store);
      },
    ), { numRuns: 200 });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  assert.ok(index >= 200);
});

test("C-03 one terminal funnel: the ledger's `finished` event is written in exactly one place, after the running guard", async () => {
  const source = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/agentRuns.mjs"), "utf8");
  const writes = [...source.matchAll(/event: "finished"/g)];
  assert.equal(writes.length, 1, `the terminal event is built in ${writes.length} places`);
  const funnel = source.indexOf("async finishWithOutcome(");
  const next = source.indexOf("\n  async ", funnel + 10);
  assert.ok(writes[0].index > funnel && writes[0].index < next, "the one write is inside finishWithOutcome");
  assert.ok(source.lastIndexOf('if (current.status !== "running") return { run: current, transitioned: false };', writes[0].index) > funnel);
});

test("E2-A2 a run waiting on the person's answer is seen from its history: the last ask_user_question call with no result", () => {
  const ask = (/** @type {string} */ id, /** @type {string} */ status) => ({ info: { id: `seq_${id}` }, parts: [{ type: "tool", tool: "ask_user_question", callID: id, state: { status } }] });
  assert.equal(pendingQuestionCall([]), null);
  assert.equal(pendingQuestionCall([ask("q1", "pending")]), "q1");
  assert.equal(pendingQuestionCall([ask("q1", "pending"), ask("q1", "completed")]), null, "an answered question is no longer waiting");
  assert.equal(pendingQuestionCall([ask("q1", "completed"), ask("q2", "pending")]), "q2");
  assert.equal(pendingQuestionCall([{ parts: [{ type: "tool", tool: "bash", callID: "b", state: { status: "pending" } }] }]), null, "only the ask-user tool");
});

test("E2-A2 a waiting question is told once each way: published when first seen, settled when answered and when the run ends", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "l1-question-"));
  try {
    const f = await fixture(root, "question");
    /** @type {any[]} */
    let history = [];
    const told = /** @type {string[]} */ ([]);
    const store = f.make({ now: () => new Date(T0), stops: [], extra: {
      readSessionHistory: async () => history,
      onQuestionPending: async (/** @type {any} */ _project, /** @type {any} */ _run, /** @type {any} */ question) => { told.push(`${question.waiting ? "wait" : "done"}:${question.callId}`); },
    } });
    const run = await store.dispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: "d-question" }, async () => ({ accepted: true }));
    const current = async () => (await store.list(f.project)).find((item) => item.id === run.id);
    history = [{ info: { id: "seq_1", role: "assistant" }, parts: [{ type: "tool", tool: "ask_user_question", callID: "q1", state: { status: "pending" } }] }];
    await store.recordProgress(f.project, await current());
    await store.recordProgress(f.project, await current());
    history = [{ info: { id: "seq_1", role: "assistant" }, parts: [{ type: "tool", tool: "ask_user_question", callID: "q1", state: { status: "completed" } }] },
      { info: { id: "seq_2", role: "assistant" }, parts: [{ type: "tool", tool: "ask_user_question", callID: "q2", state: { status: "pending" } }] }];
    await store.recordProgress(f.project, await current());
    await store.finishInternal(f.project, run.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [] });
    assert.deepEqual(told, ["wait:q1", "done:q1", "wait:q2", "done:q2"]);
    await store.closeAll();
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
