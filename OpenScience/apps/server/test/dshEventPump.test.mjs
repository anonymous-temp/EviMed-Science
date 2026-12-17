import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { DshMux } from "../src/dshMux.mjs";
import { callRuntimeUnary, openRuntimeMux, RUNTIME_DOWNLINK_RECONNECT_MS, RuntimeEventPump, UNCLASSIFIED_TYPE_LIMIT } from "../src/dshEventPump.mjs";
import { KERNEL_PLUMBING_EVENT_TYPES } from "../src/dshRuntimeAdapter.mjs";
import { startMockDshRuntime } from "../src/mockDshRuntime.mjs";
import { RunEventHub } from "../src/runEventStream.mjs";

async function waitFor(predicate, what, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Timed out waiting for ${what}.`);
}

/**
 * A mux whose logical streams a test drives by hand.
 *
 * It is the whole 0.1.2 change in miniature: `open()` is called once per
 * logical stream, the caller says which session it wants in the arguments, and
 * nothing that comes back afterwards carries a session id. A fake that answered
 * one shared stream — as the 0.1.1 downlink did — would let a pump that never
 * opened a second one look correct.
 */
class FakeMux {
  constructor() {
    /** @type {{ endpoint: string, sessionId: string | null, address: Record<string, any> | null, push: (value: any) => void, finish: () => void, ended: boolean }[]} */
    this.streams = [];
    this.closeCount = 0;
  }

  /** @param {string} endpoint @param {Record<string, any>} args @param {{ signal: AbortSignal }} options */
  async *open(endpoint, args, { signal }) {
    // A subagent is followed at `{kind:'subagent', parentSessionId,
    // childSessionId, mode}`, which names the child as `childSessionId`.
    const address = args?.request?.address ?? null;
    const sessionId = address?.sessionId ?? address?.childSessionId ?? null;
    /** @type {any[]} */
    const queue = [];
    /** @type {(() => void) | null} */
    let wake = null;
    let done = false;
    const nudge = () => { const w = wake; wake = null; w?.(); };
    const entry = {
      endpoint,
      sessionId,
      address,
      ended: false,
      push: (value) => { queue.push(value); nudge(); },
      finish: () => { done = true; nudge(); },
    };
    this.streams.push(entry);
    const onAbort = () => { done = true; nudge(); };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        while (queue.length > 0) yield queue.shift();
        if (done || signal.aborted) return;
        await new Promise((resolve) => { wake = resolve; });
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      entry.ended = true;
    }
  }

  close() { this.closeCount += 1; }

  /** @param {string} sessionId */
  follow(sessionId) {
    return this.streams.find((stream) => stream.endpoint === "session/follow" && stream.sessionId === sessionId && !stream.ended) ?? null;
  }

  get followedSessions() {
    return this.streams.filter((stream) => stream.endpoint === "session/follow" && !stream.ended).map((stream) => stream.sessionId);
  }
}

/** One `session/follow` frame, in the wire's own shape: no session id inside it. */
const sessionEvent = (event) => ({ type: "event", event });

/**
 * Attaches a pump backed by one FakeMux and gives the test the mux back.
 * @param {{ reconnectDelayMs?: number, onOpen?: (mux: FakeMux, attempt: number) => void, onRunActivity?: (project: any, runId: string, activity: {sessionId: string, seq: number}) => void, callUnary?: (runtime: any, method: string, payload: any) => Promise<any>, onRunEvent?: (project: any, runId: string, observed: any) => void }} [options]
 */
function pumpOnFakeMux(options = {}) {
  const runEvents = new RunEventHub();
  /** @type {FakeMux[]} */
  const muxes = [];
  let attempts = 0;
  const openMux = async () => {
    attempts += 1;
    const mux = new FakeMux();
    options.onOpen?.(mux, attempts);
    muxes.push(mux);
    return mux;
  };
  const pump = new RuntimeEventPump({
    runEvents,
    isDshKernel: true,
    openMux,
    ...(options.onRunActivity === undefined ? {} : { onRunActivity: options.onRunActivity }),
    ...(options.reconnectDelayMs === undefined ? {} : { reconnectDelayMs: options.reconnectDelayMs }),
    ...(options.callUnary === undefined ? {} : { callUnary: options.callUnary }),
    ...(options.onRunEvent === undefined ? {} : { onRunEvent: options.onRunEvent }),
  });
  // Unless a test supplies an older cursor, these manually created sessions
  // have an explicitly empty baseline, as a real fresh dispatch does.
  const noteRun = pump.noteRun.bind(pump);
  pump.noteRun = (project, run) => noteRun(project, { baselineCursor: null, ...run });
  return { runEvents, pump, muxes, attemptCount: () => attempts };
}

const eventsOf = (runEvents, runId) => runEvents.channel(runId).buffer.filter((entry) => entry.type === "run/event").map((entry) => entry.data.event);

/* ---------------------------------------------------------------- routing */

test("a decoded run/event reaches the run whose session's stream it arrived on", async () => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  const project = { userId: "alice", id: "paper-1" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-1", sessionId: "s-1", status: "running" });

  await waitFor(() => muxes[0]?.follow("s-1"), "a follow stream for the run's session");
  // The host stream is opened too, on the same mux, and it is the only stream
  // that is not a session's.
  assert.ok(muxes[0].streams.some((stream) => stream.endpoint === "$events"));

  muxes[0].follow("s-1").push(sessionEvent({ type: "turn/start", seq: 1, time: 1, data: { turn: 1 } }));
  await waitFor(() => eventsOf(runEvents, "run-1").length > 0, "the published run/event");
  assert.deepEqual(eventsOf(runEvents, "run-1")[0], { type: "turn/start", seq: 1, turn: 1 });
  pump.detach(project);
});

test("a compaction is reported with the conversation it happened in, and a delegated child's is marked as one", async () => {
  // Review M6: a compaction takes the resident profile out of the history it was written into, so the control plane notes it
  // against the conversation (`onCompaction` -> `MemorySettingsStore.noteCompaction`). The conversation's own, not its child's.
  const compactions = [];
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  pump.onCompaction = (project, runId, record) => compactions.push({ project: project.id, runId, ...record });
  const project = { userId: "alice", id: "paper-compact" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-c", sessionId: "s-c", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-c"), "a follow stream for the run's session");
  muxes[0].follow("s-c").push(sessionEvent({ type: "compaction/end", seq: 9, time: 1, data: { replaced: 14, tokens: 52000 } }));
  await waitFor(() => compactions.length === 1, "the compaction record");
  assert.deepEqual(compactions[0], { project: "paper-compact", runId: "run-c", seq: 9, replaced: 14, tokens: 52000, sessionId: "s-c", child: false });
  assert.equal(eventsOf(runEvents, "run-c").some((event) => event.type === "compaction"), true, "and it is still published to the run's stream");
  pump.detach(project);
});

test("two runs on one mux never receive each other's events", async () => {
  // The attribution is the pump's now: the frame does not say which session it
  // came from, only which stream did.
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  const project = { userId: "alice", id: "paper-2" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-a", sessionId: "s-a", status: "running" });
  pump.noteRun(project, { id: "run-b", sessionId: "s-b", status: "running" });

  await waitFor(() => muxes[0]?.follow("s-a") && muxes[0]?.follow("s-b"), "a follow stream for each run");
  muxes[0].follow("s-a").push(sessionEvent({ type: "turn/start", seq: 1, data: { turn: 7 } }));
  muxes[0].follow("s-b").push(sessionEvent({ type: "turn/start", seq: 1, data: { turn: 9 } }));

  await waitFor(() => eventsOf(runEvents, "run-a").length && eventsOf(runEvents, "run-b").length, "both runs' events");
  assert.equal(eventsOf(runEvents, "run-a")[0].turn, 7);
  assert.equal(eventsOf(runEvents, "run-b")[0].turn, 9);
  assert.equal(eventsOf(runEvents, "run-a").length, 1, "one run's channel must not also carry the other's");
  assert.equal(eventsOf(runEvents, "run-b").length, 1);
  pump.detach(project);
});

test("a run the ledger notes after the mux is already up gets its own follow stream", async () => {
  // The reconciliation, which is new in 0.1.2 and has no 0.1.1 equivalent.
  // Before, one stream carried every session and the map was only a routing
  // table, so a run that started after the connection was made needed nothing.
  // Now a stream has to be opened per session, and a pump that only followed
  // what existed at connect time would publish **nothing at all** for every run
  // started afterwards — which is every run, on a long-lived runtime.
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  const project = { userId: "alice", id: "paper-3" };
  pump.attach(project, { url: "http://127.0.0.1:1" });

  // Wait for the connection to be fully up with no session known to it.
  await waitFor(() => muxes[0]?.streams.some((stream) => stream.endpoint === "$events"), "the host stream");
  assert.deepEqual(muxes[0].followedSessions, [], "nothing to follow yet, which is the state this test starts from");

  pump.noteRun(project, { id: "run-late", sessionId: "s-late", status: "running" });
  await waitFor(() => muxes[0].follow("s-late"), "a follow stream opened for the run noted mid-connection");
  assert.deepEqual(muxes[0].followedSessions, ["s-late"]);

  muxes[0].follow("s-late").push(sessionEvent({ type: "assistant/message", seq: 4, data: { message: { content: [{ type: "text", text: "迟到但在" }] } } }));
  await waitFor(() => eventsOf(runEvents, "run-late").length > 0, "the late run's first event");
  assert.equal(eventsOf(runEvents, "run-late")[0].text, "迟到但在");

  // And the reverse edge of the same reconciliation: a run that stops is
  // unfollowed, rather than leaving a stream open on a session id a later,
  // unrelated run might reuse.
  const stream = muxes[0].follow("s-late");
  pump.noteRun(project, { id: "run-late", sessionId: "s-late", status: "succeeded" });
  await waitFor(() => stream.ended, "the follow stream to be closed when the run stops");
  assert.deepEqual(muxes[0].followedSessions, []);
  pump.detach(project);
});

test("a run noted from inside a caller's async context is followed in the pump's own context", async () => {
  // The dispatch route notes its run from inside its admission transaction.
  // The follow stream opened by that call used to inherit the transaction's
  // AsyncLocalStorage store for its whole life, so every result capture made
  // from that stream found the scope closed and was refused with
  // product_revision_conflict: on the pilot (2026-10-03) a dispatched run
  // recorded 63 failed captures and no result version, while a turn typed in
  // the kernel's own frame, adopted from the pump's context, recorded all of its.
  const scope = new AsyncLocalStorage();
  /** @type {unknown[]} */
  const seen = [];
  const { pump, muxes } = pumpOnFakeMux({ onRunEvent: () => { seen.push(scope.getStore() ?? null); } });
  const project = { userId: "alice", id: "paper-context" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  await waitFor(() => muxes[0]?.streams.some((stream) => stream.endpoint === "$events"), "the host stream");

  scope.run({ transaction: "the dispatch's, long since committed" }, () => {
    pump.noteRun(project, { id: "run-context", sessionId: "s-context", status: "running" });
  });
  await waitFor(() => muxes[0].follow("s-context"), "a follow stream for the run noted inside the scope");
  muxes[0].follow("s-context").push(sessionEvent({ type: "assistant/message", seq: 1, data: { message: { content: [{ type: "text", text: "在自己的上下文里" }] } } }));
  await waitFor(() => seen.length > 0, "the event to be handled");
  assert.deepEqual(seen, [null], "the stream's handler saw the caller's store: work it starts would use a transaction that has ended");
  pump.detach(project);
});

test("a subagent discovered mid-run is followed at its parent address, and its own turn ending becomes a subagent/update", async () => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  const project = { userId: "alice", id: "paper-4" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-4", sessionId: "s-root", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-root"), "the root session's stream");

  // The parent log's own fact, in the shape the live golden recording holds
  // (`golden-frames.json`, `session[18]`): the kernel appends it when a child
  // is established, and it is the only announcement of a child that reaches
  // the parent's stream at this pin.
  muxes[0].follow("s-root").push(sessionEvent({
    type: "subagent/catalog",
    seq: 1,
    time: 1,
    data: { version: 0, childId: "s-child", childCreatedAt: 1, mode: "one-shot", label: "ADR 分析" },
  }));
  // The subagent's session is not in the ledger; it is discovered on the
  // parent's stream, so only this reconciliation can ever open a stream for it.
  await waitFor(() => muxes[0].follow("s-child"), "a follow stream for the subagent's own session");
  // …and at the one address the kernel accepts for a child. Asked for at its
  // own id, the kernel refuses a subagent's stream.
  assert.deepEqual(muxes[0].follow("s-child").address, {
    kind: "subagent", parentSessionId: "s-root", childSessionId: "s-child", mode: "one-shot",
  });

  // The root session's own turn ending must not be mistaken for a subagent update.
  muxes[0].follow("s-root").push(sessionEvent({ type: "turn/end", seq: 2, data: { reason: { kind: "completed" } } }));
  await waitFor(() => eventsOf(runEvents, "run-4").some((event) => event.type === "turn/end"), "the root turn/end");
  assert.equal(runEvents.channel("run-4").buffer.some((entry) => entry.type === "subagent/update"), false);

  // A child's tool call reaches the run's channel, labelled with the session
  // it came from and the activity phase it belongs to.
  muxes[0].follow("s-child").push(sessionEvent({
    type: "tool/call", seq: 2, data: { callId: "c-1", name: "mcp__evimed__literature_search", arguments: "{\"query\":\"aspirin\"}" },
  }));
  await waitFor(() => runEvents.channel("run-4").buffer.some((entry) => entry.type === "run/event" && entry.data.sessionId === "s-child"), "the child's tool call on the run channel");
  const childCall = runEvents.channel("run-4").buffer.find((entry) => entry.type === "run/event" && entry.data.sessionId === "s-child");
  assert.equal(childCall.data.child, true);
  assert.equal(childCall.data.event.phase, "search");

  muxes[0].follow("s-child").push(sessionEvent({ type: "turn/end", seq: 3, data: { reason: { kind: "completed" } } }));
  await waitFor(() => runEvents.channel("run-4").buffer.some((entry) => entry.type === "subagent/update"), "the subagent update");
  const update = runEvents.channel("run-4").buffer.find((entry) => entry.type === "subagent/update");
  assert.deepEqual(update.data, { childSessionId: "s-child", label: "ADR 分析", capability: "", status: "completed" });
  pump.detach(project);
});

test("a child announced without its mode is followed once the parent's catalogue names the mode", async () => {
  /** @type {string[]} */
  const lookups = [];
  const { pump, muxes } = pumpOnFakeMux({
    reconnectDelayMs: 10,
    // Since 0.1.7 the catalogue is the parent's `subagentCatalog` projection,
    // read with `session/projections` (recorded live 2026-09-28: rows keyed on
    // `id`, with `createdAt`, `mode` and the delegation's `label`).
    callUnary: async (_runtime, method, payload) => {
      if (method !== "session/projections") return { ok: true, value: {} };
      lookups.push(payload.request.sessionId);
      if (lookups.length === 1) return { ok: true, value: { asOfSeq: 8, values: { subagentCatalog: [
        { id: "s-child", parentSessionId: "other", name: "agent-1", mode: "continuable" },
      ] } } };
      return { ok: true, value: { asOfSeq: 9, values: { subagentCatalog: [{ id: "s-child", createdAt: 1790564989642, mode: "one-shot", label: "ADR 分析" }] } } };
    },
  });
  const project = { userId: "alice", id: "paper-4b" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-4b", sessionId: "s-root", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-root"), "the root session's stream");
  // A descriptor-shaped start names the child and not its mode.
  muxes[0].follow("s-root").push(sessionEvent({
    type: "subagent/descriptor",
    seq: 1,
    data: { sessionId: "s-child", capability: "adr-analysis", label: "ADR 分析" },
  }));
  await waitFor(() => muxes[0].follow("s-child"), "a follow opened after the catalogue named the mode");
  assert.deepEqual(lookups, ["s-root", "s-root"], "a conflicting parent cannot grant a mode");
  assert.equal(muxes[0].follow("s-child").address.mode, "one-shot");
  pump.detach(project);
});

test("a child named only by the delegation's own receipts is followed, the retried one included", async () => {
  // 2026-09-18: `evimed_delegate` answers the moment its child exists, and a
  // preset change removed four subagent rows in the same release. Whether the
  // parent's `subagent/catalog` fact survives that is the kernel's business;
  // the delegation receipt is ours, so a child it names is followed even when
  // no catalogue event ever arrives.
  /** @type {any[]} */
  const observed = [];
  const { pump, muxes } = pumpOnFakeMux({
    reconnectDelayMs: 10,
    callUnary: async (_runtime, method, payload) => {
      if (method !== "session/projections" || payload.request.sessionId !== "s-root") return { ok: true, value: {} };
      return { ok: true, value: { asOfSeq: 12, values: { subagentCatalog: [
        { id: "s-child", createdAt: 1790564989642, mode: "one-shot", label: "证据评价表" },
        { id: "s-retry", createdAt: 1790564989847, mode: "one-shot", label: "证据评价表" },
      ] } } };
    },
    onRunEvent: (_project, runId, event) => observed.push({ runId, ...event }),
  });
  const project = { userId: "alice", id: "paper-4c" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-4c", sessionId: "s-root", status: "running", forkedFrom: "s-original" });
  await waitFor(() => muxes[0]?.follow("s-root"), "the root session's stream");
  const receipt = (seq, name, value) => sessionEvent({
    type: "tool/result",
    seq,
    // The kernel renders a socket tool's structured result to text (see
    // `socketToolResult`): `ok`, then the data as JSON.
    data: { message: { name, callId: `c-${seq}`, content: [{ type: "text", text: `ok\n${JSON.stringify(value, null, 2)}` }] } },
  });
  muxes[0].follow("s-root").push(receipt(1, "evimed_delegate", { handle: "h-1", deliverableId: "review", childSessionId: "s-child", status: "started" }));
  await waitFor(() => muxes[0].follow("s-child"), "a follow for the child the delegate receipt named");
  assert.deepEqual(muxes[0].follow("s-child").address, {
    kind: "subagent", parentSessionId: "s-root", childSessionId: "s-child", mode: "one-shot",
  });
  // A retry starts after the delegate call returned; only the collecting
  // call's answer names that child.
  muxes[0].follow("s-root").push(receipt(2, "evimed_await", { results: [
    { handle: "h-1", deliverableId: "review", childSessionId: "s-retry", status: "running" },
  ] }));
  await waitFor(() => muxes[0].follow("s-retry"), "a follow for the retried child only evimed_await named");
  muxes[0].follow("s-retry").push(sessionEvent({
    type: "tool/call", seq: 1, data: { callId: "r-1", name: "mcp__evimed__literature_search", arguments: "{\"query\":\"x\"}" },
  }));
  await waitFor(() => observed.some((entry) => entry.sessionId === "s-retry" && entry.child === true), "the retried child's call reaching the run's progress feed");
  const childObservation = observed.find(entry => entry.sessionId === "s-retry");
  assert.equal(childObservation.parentSessionId, "s-root");
  assert.equal(childObservation.branchId, "s-root");
  assert.deepEqual(pump.sessionOwner(project, "s-retry"), { runId: "run-4c", child: true, parentSessionId: "s-root", branchId: "s-root" });
  assert.equal(pump.sessionOwner({ ...project, userId: "other" }, "s-retry"), null);
  // A failed receipt names nothing, and a tool that is not a delegation is not read.
  muxes[0].follow("s-root").push(sessionEvent({
    type: "tool/result", seq: 3, data: { message: { name: "evimed_delegate", callId: "c-3", content: [{ type: "text", text: "failed: dependency_unmet\n- (required) dependency_unmet wait for h-1" }] } },
  }));
  muxes[0].follow("s-root").push(receipt(4, "evimed_plan", { childSessionId: "s-not-a-child" }));
  await waitFor(() => observed.some((entry) => entry.sessionId === "s-root" && entry.event.seq === 4), "the last root event");
  const rootObservation = observed.find(entry => entry.sessionId === "s-root");
  assert.equal(rootObservation.parentSessionId, "s-original");
  assert.equal(rootObservation.branchId, "s-root");
  assert.equal(muxes[0].follow("s-not-a-child"), null);
  pump.detach(project);
});

test("the authenticated host child announcement drives replay-safe run activity", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/dsh/evidence/alpha5-subagent-run.json", import.meta.url), "utf8"));
  const added = fixture.events.find((event) => event.event === "api-session/added" && event.args?.[0]?.origin === "subagent");
  const childSessionId = added.args[0].sessionId;
  const rootSessionId = added.args[0].parentSessionId;
  const started = fixture.events.find((event) => event.event === "api-session/status" && event.args?.[0] === childSessionId && event.args?.[1] === true);
  assert.equal(added.args[0].running, false, "the recorded rc.1 creation summary starts idle");
  assert.ok(started);
  const activity = [];
  const { pump, muxes } = pumpOnFakeMux({
    onRunActivity: (project, runId, value) => {
      if (value.sessionId === childSessionId) activity.push({ project: project.id, runId, ...value });
    },
    reconnectDelayMs: 10,
    // The announcement names the parent, not the address mode; the parent's
    // catalogue supplies it, in the kernel's own `SubagentCatalog` shape.
    callUnary: async (_runtime, method, payload) => method === "session/projections" && payload.request.sessionId === rootSessionId
      ? { ok: true, value: { asOfSeq: 5, values: { subagentCatalog: [{ id: childSessionId, createdAt: 1790564989642, mode: "one-shot", label: "子任务" }] } } }
      : { ok: true, value: {} },
  });
  const project = { userId: "alice", id: "paper-child-activity" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, {
    id: "run-child",
    sessionId: rootSessionId,
    status: "running",
    baselineCursor: "seq_1",
    kernelRequestIds: ["req-current"],
  });
  await waitFor(() => muxes[0]?.streams.some((stream) => stream.endpoint === "$events"), "the authenticated host stream");
  await waitFor(() => muxes[0].follow(rootSessionId), "the root follow stream");
  const host = muxes[0].streams.find((stream) => stream.endpoint === "$events");
  assert.ok(host);

  host.push(added);
  host.push(started);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(muxes[0].follow(childSessionId), null, "the independent HOST stream may announce a child before root input is admitted");

  muxes[0].follow(rootSessionId).push(sessionEvent({ type: "turn/start", seq: 2, data: { turn: 1 } }));
  muxes[0].follow(rootSessionId).push(sessionEvent({
    type: "user/message",
    seq: 3,
    data: { content: [{ type: "text", text: "current" }], source: { kind: "user", rpcId: "req-current" } },
  }));
  await waitFor(() => muxes[0].follow(childSessionId), "a child follow opened from the recorded host announcement");
  assert.deepEqual(activity, [], "the opening catalogue head is history, not fresh activity");

  // The follow opens with a snapshot through the advertised head. It is
  // history, not fresh work, and must not reset a stall counter on reconnect.
  muxes[0].follow(childSessionId).push(sessionEvent({ type: "assistant/message", seq: 2, data: { message: { content: [] } } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(activity.length, 0);

  muxes[0].follow(childSessionId).push(sessionEvent({ type: "tool/call", seq: 3, data: { message: { content: [] } } }));
  await waitFor(() => activity.length === 1, "fresh child activity after the opening snapshot");
  assert.deepEqual(activity[0], { project: project.id, runId: "run-child", sessionId: childSessionId, seq: 3 });

  pump.noteRun(project, { id: "run-child", sessionId: rootSessionId, status: "canceled" });
  await waitFor(() => muxes[0].follow(childSessionId) === null, "the child follow to close with its owning run");

  pump.noteRun(project, { id: "run-next", sessionId: rootSessionId, status: "running" });
  host.push(added);
  host.push(started);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(muxes[0].follow(childSessionId), null, "an old child id must not be rebound to a later run on the same root session");
  assert.equal(activity.length, 1, "a late old-epoch announcement must not keep the next run alive");
  pump.detach(project);
});

test("the session catalogue cannot assign an unknown child to the current run", async () => {
  const mux = new FakeMux();
  const activity = [];
  const pump = new RuntimeEventPump({
    runEvents: new RunEventHub(),
    isDshKernel: true,
    openMux: async () => mux,
    adoptIntervalMs: 10,
    callUnary: async (_runtime, method) => method === "session/list"
      ? { ok: true, value: { items: [{
        sessionId: "s-child",
        parentSessionId: "s-root",
        origin: "subagent",
        running: true,
        projections: { asOfSeq: 12 },
      }] } }
      : { ok: true, value: {} },
    onRunActivity: (project, runId, value) => activity.push({ project: project.id, runId, ...value }),
  });
  const project = { userId: "alice", id: "paper-child-reconnect" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-child", sessionId: "s-root", status: "running", baselineCursor: null });

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(mux.follow("s-child"), null, "catalogue ancestry alone carries no run epoch authority");
  assert.deepEqual(activity, [], "an old catalogue head must not become current-run activity");
  await pump.closeAll();
});

test("a session the pump was never told about is not followed, and its events go nowhere", async () => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  const project = { userId: "alice", id: "paper-5" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  await waitFor(() => muxes[0]?.streams.some((stream) => stream.endpoint === "$events"), "the host stream");
  // Deliberately no noteRun(): nothing opens a stream for "s-unknown" at all,
  // which in 0.1.2 is what "not routable" means.
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(muxes[0].follow("s-unknown"), null);
  assert.equal(runEvents.channel("run-5").buffer.length, 0);
  pump.detach(project);
});

test("detaching a project ends every stream on its mux and closes the socket", async () => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  const project = { userId: "alice", id: "paper-6" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-6", sessionId: "s-1", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-1"), "the follow stream");
  const stream = muxes[0].follow("s-1");
  stream.push(sessionEvent({ type: "turn/start", seq: 1, data: { turn: 1 } }));
  await waitFor(() => eventsOf(runEvents, "run-6").length > 0, "the first event");

  pump.detach(project);
  await waitFor(() => stream.ended, "the follow stream to end");
  await waitFor(() => muxes[0].closeCount > 0, "the mux to be closed");

  const before = runEvents.channel("run-6").buffer.length;
  stream.push(sessionEvent({ type: "turn/start", seq: 2, data: { turn: 2 } }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(runEvents.channel("run-6").buffer.length, before, "a detached project publishes nothing further");
});

test("a dropped mux reconnects and reopens a stream for every session still wanted", async () => {
  // A run does not fail because this side dropped: `session/prompt` and
  // `session/page` are unary calls this pump never touches. What it does have
  // to do is come back with the same set of follows, since the sessions did not
  // go anywhere while the socket was down.
  const { runEvents, pump, muxes, attemptCount } = pumpOnFakeMux({
    reconnectDelayMs: 10,
    onOpen: (_mux, attempt) => {
      if (attempt === 1) throw new Error("simulated first-connection failure");
    },
  });
  const project = { userId: "alice", id: "paper-7" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-7", sessionId: "s-1", status: "running" });

  await waitFor(() => muxes[0]?.follow("s-1"), "a follow stream on the second attempt");
  assert.ok(attemptCount() >= 2, "the second attempt is what actually opened the stream");
  muxes[0].follow("s-1").push(sessionEvent({ type: "turn/start", seq: 1, data: { turn: 1 } }));
  await waitFor(() => eventsOf(runEvents, "run-7").length === 1, "the first event");

  // Kill the connection under it: every stream on that generation ends.
  for (const stream of muxes[0].streams) stream.finish();
  await waitFor(() => muxes.length >= 2 && muxes[1].follow("s-1"), "a rebuilt follow stream after the drop");
  muxes[1].follow("s-1").push(sessionEvent({ type: "step/start", seq: 2, data: { turn: 1, step: 1 } }));
  await waitFor(() => eventsOf(runEvents, "run-7").length === 2, "an event over the rebuilt connection");
  assert.deepEqual(eventsOf(runEvents, "run-7").map((event) => event.seq), [1, 2]);
  pump.detach(project);
});

test("the pump never dials when the OpenCode kernel is selected", async () => {
  const runEvents = new RunEventHub();
  let called = false;
  const pump = new RuntimeEventPump({
    runEvents,
    isDshKernel: false,
    openMux: async () => { called = true; return new FakeMux(); },
  });
  pump.attach({ userId: "alice", id: "paper-8" }, { url: "http://127.0.0.1:1" });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(called, false, "the OpenCode kernel publishes no such stream; dialling it is a permanent retry for no reader");
});

test("attaching a project twice does not open a second mux", async () => {
  const { pump, muxes, attemptCount } = pumpOnFakeMux();
  const project = { userId: "alice", id: "paper-9" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.attach(project, { url: "http://127.0.0.1:1" });
  await waitFor(() => muxes.length >= 1, "the first mux");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(attemptCount(), 1);
  pump.detach(project);
});

test("the reconnect delay is a named constant, not a number in a loop", () => {
  assert.equal(RUNTIME_DOWNLINK_RECONNECT_MS, 2_000);
});

/* -------------------------------------------- end to end, via the mock kernel */

test("a real turn through the mock DSH kernel reaches the SSE channel as run/event", async (t) => {
  // Everything above this line runs on a fake mux. This one runs on a real
  // WebSocket to a kernel that speaks 0.1.2 and refuses an unauthenticated
  // connection — so the cookie, the handshake, the frame codec, the stream
  // multiplexing, the per-session attribution and the decode are all in the
  // path exactly once.
  const rootDir = await mkdtemp(path.join(tmpdir(), "dsh-event-pump-e2e-"));
  const mock = await startMockDshRuntime();
  t.after(async () => {
    await mock.close();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  /** @param {string} method @param {Record<string, any>} args */
  const callKernel = async (method, args) => {
    const response = await fetch(`${mock.url}/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mock.cookie },
      body: JSON.stringify({ type: "client-request", rpcId: `e2e_${method}`, method, payload: { args } }),
    });
    assert.equal(response.status, 200, `${method} answered HTTP ${response.status}`);
    const envelope = await response.json();
    assert.equal(envelope.result.ok, true, JSON.stringify(envelope));
    return envelope.result.value;
  };

  const workspaceDir = path.join(rootDir, "workspace");
  await callKernel("session/create", { request: { sessionId: "s-e2e", cwd: workspaceDir, agentPreset: "evimed-universal" } });

  const runEvents = new RunEventHub();
  const pump = new RuntimeEventPump({ runEvents, isDshKernel: true, reconnectDelayMs: 20 });
  const project = { userId: "alice", id: "paper-e2e" };
  t.after(() => pump.detach(project));

  pump.attach(project, { url: mock.url, authority: mock.authority, cookie: mock.cookie });
  pump.noteRun(project, { id: "run-e2e", sessionId: "s-e2e", status: "running", baselineCursor: null, kernelRequestIds: ["req-e2e"] });

  await callKernel("session/prompt", {
    request: { requestId: "req-e2e", sessionId: "s-e2e", mode: "queue", content: [{ type: "text", text: "hello from the pump test" }] },
  });

  await waitFor(
    () => eventsOf(runEvents, "run-e2e").some((event) => event.type === "message/assistant"),
    "the assistant message to arrive over the real mux",
  );
  const kinds = eventsOf(runEvents, "run-e2e").map((event) => event.type);
  for (const expected of ["turn/start", "message/user", "tool/call", "tool/result", "turn/end"]) {
    assert.ok(kinds.includes(expected), `${expected} missing from ${kinds.join(",")}`);
  }
  const toolResult = eventsOf(runEvents, "run-e2e").find((event) => event.type === "tool/result");
  assert.equal(toolResult.status, "completed");
  assert.match(toolResult.output, /mock-agent-artifact\.md/);
});

test("the pump refuses to publish anything when its cookie is wrong, rather than reconnecting in silence", async (t) => {
  // A pump whose credential is wrong looks, from the browser, exactly like a
  // run that produced nothing. The assertion here is narrow and deliberate: no
  // events, and the mux never upgraded — so the reconnect loop is doing its
  // job and the fix is a credential, not a decoder.
  const mock = await startMockDshRuntime();
  t.after(() => mock.close());
  const runEvents = new RunEventHub();
  const pump = new RuntimeEventPump({ runEvents, isDshKernel: true, reconnectDelayMs: 20 });
  const project = { userId: "alice", id: "paper-401" };
  t.after(() => pump.detach(project));

  pump.attach(project, { url: mock.url, authority: mock.authority, cookie: null });
  pump.noteRun(project, { id: "run-401", sessionId: "s-401", status: "running" });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(runEvents.channel("run-401").buffer.length, 0);

  // Negative control on the same setup: with the cookie, the dial succeeds.
  const mux = await openRuntimeMux({ url: mock.url, authority: mock.authority, cookie: mock.cookie }, { signal: AbortSignal.timeout(5_000) });
  assert.equal(mux.closed, false);
  mux.close();
});

test("the mock refuses the arguments the live kernel refuses on workspace/follow", async (t) => {
  // 0.1.2-alpha.5 answers `gateway/arguments-invalid: unexpected "request"` and
  // kills the stream; through alpha.3 the same call was accepted. This mock
  // ignored args entirely, so the old spelling passed here and died on frame
  // one against a real kernel — the recorder found it, not the suite.
  const mock = await startMockDshRuntime();
  t.after(() => mock.close());
  const mux = new DshMux({ url: mock.url, cookie: mock.cookie ?? null });
  const controller = new AbortController();
  t.after(() => { controller.abort(); mux.close(); });
  await mux.connect({ signal: controller.signal });

  // Bounded by its own signal, so "the mock accepted it" fails as a red
  // assertion rather than as a test that waits for a frame nobody will send.
  const probe = new AbortController();
  const giveUp = setTimeout(() => probe.abort(), 2_000);
  let refusal = null;
  try {
    for await (const value of mux.open("workspace/follow", { request: { cwd: "/workspace" } }, { signal: probe.signal })) {
      void value;
    }
  } catch (error) {
    refusal = /** @type {any} */ (error)?.code ?? null;
  } finally {
    clearTimeout(giveUp);
  }
  assert.equal(
    refusal,
    "gateway/arguments-invalid",
    "an argument the descriptor does not have must fail here, not only in production",
  );

  /** @type {any[]} */
  const accepted = [];
  for await (const value of mux.open("workspace/follow", {}, { signal: controller.signal })) {
    accepted.push(value);
    break;
  }
  assert.equal(accepted[0]?.type, "baseline", "the call the descriptor does accept still yields its baseline");
});


test("a session the kernel holds and no run owns is adopted on the sweep", async () => {
  // The trigger is a sweep because the kernel announces nothing: alpha.5 emits
  // no `api-session/added` for a session created through the unary
  // `session/create` the browser application uses, so the announcement-driven
  // version adopted exactly nothing in production while its tests stayed green
  // against a mock that did emit one.
  const runEvents = new RunEventHub();
  const adopted = [];
  const listed = [
    { sessionId: "s-blank", blank: true },
    { sessionId: "s-typed", blank: false, projections: { asOfSeq: 12 } },
    // A child is what the kernel marks as one; a parent alone is a fork
    // (`session/fork` records its source as the parent), and a fork is the
    // researcher's own branch, adopted as a run of its own.
    { sessionId: "s-child", blank: false, parentSessionId: "s-typed", origin: "subagent" },
    { sessionId: "s-origin-child", blank: false, origin: "subagent" },
    { sessionId: "s-fork", blank: false, parentSessionId: "s-typed", projections: { asOfSeq: 14 } },
    { sessionId: "s-minted", blank: false, projections: { asOfSeq: 15 } },
  ];
  const pump = new RuntimeEventPump({
    runEvents,
    isDshKernel: true,
    openMux: async () => new FakeMux(),
    reconnectDelayMs: 20,
    adoptIntervalMs: 10,
    callUnary: async (_runtime, method) => (
      method === "session/list" ? { ok: true, value: listed } : { ok: true, value: {} }
    ),
    adoptSession: async (_project, sessionId, summary) => {
      adopted.push(sessionId);
      summaries.set(sessionId, summary);
      return { id: `run-for-${sessionId}`, sessionId, status: "running" };
    },
  });
  const summaries = new Map();
  const project = { userId: "alice", id: "paper-1" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  // Minting does not exempt later committed native inputs from observation.

  await waitFor(() => adopted.includes("s-typed"), "the unowned session to be adopted");
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.deepEqual(adopted, ["s-typed", "s-fork", "s-minted"], `adopted ${JSON.stringify(adopted)}`);
  // The adopter is handed the kernel's summary, which is where a fork's
  // parent — the session it branched from — is read.
  assert.equal(summaries.get("s-fork").parentSessionId, "s-typed");
  await pump.closeAll();
});

test("the sweep survives the mux reconnecting", async () => {
  // It was started inside the mux generation's `Promise.race`, so every
  // reconnect aborted the signal its interval was waiting on. The interval
  // never elapsed and the sweep ran exactly never in production, while this
  // suite's fake mux -- which does not reconnect on its own -- stayed green.
  const runEvents = new RunEventHub();
  const adopted = [];
  let opens = 0;
  const pump = new RuntimeEventPump({
    runEvents,
    isDshKernel: true,
    openMux: async () => {
      opens += 1;
      const mux = new FakeMux();
      // Every connection ends its streams immediately, which drops the
      // generation and makes the pump reconnect. That churn is what the sweep
      // has to outlive.
      setTimeout(() => { for (const stream of mux.streams) stream.finish(); }, 5);
      return mux;
    },
    reconnectDelayMs: 5,
    adoptIntervalMs: 40,
    callUnary: async (_runtime, method) => (
      method === "session/list" ? { ok: true, value: { items: [{ sessionId: "s-typed", blank: false }] } } : { ok: true, value: {} }
    ),
    adoptSession: async (_project, sessionId) => {
      adopted.push(sessionId);
      return { id: `run-for-${sessionId}` };
    },
  });
  pump.attach({ userId: "alice", id: "paper-1" }, { url: "http://127.0.0.1:1" });

  await waitFor(() => adopted.length > 0, "an adoption despite the reconnect churn");
  assert.ok(opens > 1, `the mux should have reconnected; it opened ${opens} time(s)`);
  await pump.closeAll();
});

test("a prior terminal callback does not unmap a newer turn and its replay excludes old events", async (t) => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "native-turns" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-second", sessionId: "same", status: "running", nativeTurn: { startSeq: 137 } });
  pump.noteRun(project, { id: "run-first", sessionId: "same", status: "succeeded", nativeTurn: { startSeq: 4 } });
  await waitFor(() => muxes[0]?.follow("same"), "the second turn's follow");
  const stream = muxes[0].follow("same");
  stream.push(sessionEvent({ type: "assistant/message", seq: 133, data: { message: { content: [{ type: "text", text: "old answer" }] } } }));
  stream.push(sessionEvent({ type: "assistant/message", seq: 226, data: { message: { content: [{ type: "text", text: "current answer" }] } } }));
  await waitFor(() => eventsOf(runEvents, "run-second").length > 0, "the current answer");
  assert.deepEqual(eventsOf(runEvents, "run-second").map((event) => event.text), ["current answer"]);
});

test("a migrated native turn resets the same run's sequence boundary and activity watermark", async (t) => {
  const activity = [];
  const { runEvents, pump, muxes } = pumpOnFakeMux({ onRunActivity: (_project, runId, cursor) => activity.push({ runId, ...cursor }) });
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "migrated-turn" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  const run = { id: "same-run", sessionId: "same", status: "running", kernelRequestIds: ["stable-request"] };
  pump.noteRun(project, { ...run, nativeTurn: { startSeq: 100 } });
  await waitFor(() => muxes[0]?.follow("same"), "native follow");
  const stream = muxes[0].follow("same");
  stream.push(sessionEvent({ type: "assistant/message", seq: 110, data: { message: { content: [{ type: "text", text: "old sequence" }] } } }));
  await waitFor(() => activity.length > 0, "old watermark");
  pump.noteRun(project, { ...run, nativeTurn: { startSeq: 10 } });
  pump.noteRun(project, { id: "older-run", sessionId: "same", status: "running", nativeTurn: { startSeq: 4 } });
  stream.push(sessionEvent({ type: "assistant/message", seq: 11, data: { message: { content: [{ type: "text", text: "migrated answer" }] } } }));
  await waitFor(() => eventsOf(runEvents, "same-run").some((event) => event.text === "migrated answer"), "migrated answer");
  assert.equal(activity.at(-1).seq, 11);
  assert.deepEqual(eventsOf(runEvents, "older-run"), []);
});

test("a sweep returning a terminal run never turns it into a live stream owner", async (t) => {
  const runEvents = new RunEventHub();
  const mux = new FakeMux();
  let calls = 0;
  let head = 135;
  const pump = new RuntimeEventPump({ runEvents, isDshKernel: true, openMux: async () => mux, adoptIntervalMs: 10,
    callUnary: async () => ({ ok: true, value: [{ sessionId: "same", blank: false, projections: { asOfSeq: head } }] }),
    adoptSession: async () => { calls++; return { id: "run-old", sessionId: "same", status: "succeeded" }; },
  });
  t.after(() => pump.closeAll());
  pump.attach({ userId: "alice", id: "p1" }, { url: "http://127.0.0.1:1" });
  await waitFor(() => calls === 1, "first sweep");
  head = 228;
  await waitFor(() => calls === 2, "second input's sweep");
  assert.deepEqual(mux.followedSessions, []);
});

test("an ordinary dispatch after a native turn receives events beyond the old native boundary", async (t) => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "native-to-ordinary" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "native-first", sessionId: "same", status: "running", nativeTurn: { startSeq: 4 } });
  await waitFor(() => muxes[0]?.follow("same"), "native follow");
  muxes[0].follow("same").push(sessionEvent({ type: "turn/end", seq: 135, data: { turn: 1, reason: { kind: "completed" } } }));
  await waitFor(() => eventsOf(runEvents, "native-first").length > 0, "native completion");
  pump.noteRun(project, { id: "native-first", sessionId: "same", status: "succeeded", nativeTurn: { startSeq: 4 } });
  pump.noteRun(project, { id: "ordinary-next", sessionId: "same", status: "running" });
  await waitFor(() => muxes[0]?.follow("same"), "ordinary follow");
  muxes[0].follow("same").push(sessionEvent({ type: "assistant/message", seq: 226, data: { message: { content: [{ type: "text", text: "ordinary answer" }] } } }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(eventsOf(runEvents, "ordinary-next").map((event) => event.text), ["ordinary answer"]);
});

test("an ordinary run's complete opening snapshot excludes the preceding native turn", async (t) => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/dsh/native-turn-frames.json", import.meta.url), "utf8"));
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "native-snapshot" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "native-first", sessionId: "same", status: "running", nativeTurn: { startSeq: 4 } });
  pump.noteRun(project, { id: "ordinary-next", sessionId: "same", status: "running", baselineCursor: "seq_133",
    kernelRequestIds: [fixture.events.find((event) => event.seq === 140).data.source.rpcId],
  });
  await waitFor(() => muxes[0]?.follow("same"), "ordinary follow");
  muxes[0].follow("same").push({ type: "snapshot", records: fixture.events.map(sessionEvent) });
  await waitFor(() => eventsOf(runEvents, "ordinary-next").some((event) => event.seq === 228), "the new turn's ending");
  assert.deepEqual(eventsOf(runEvents, "ordinary-next").map((event) => event.seq), [137, 140, 226, 228]);
});

test("repair request ownership reopens the same ordinary run after its first turn ends", async (t) => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/dsh/native-turn-frames.json", import.meta.url), "utf8"));
  const ids = fixture.events.filter((event) => event.type === "user/message" && event.data.source.kind === "user").map((event) => event.data.source.rpcId);
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "repair-inputs" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  const run = { id: "repair-owner", sessionId: "same", status: "running", baselineCursor: null };
  pump.noteRun(project, { ...run, kernelRequestIds: [ids[0]] });
  await waitFor(() => muxes[0]?.follow("same"), "ordinary follow");
  const stream = muxes[0].follow("same");
  stream.push({ type: "snapshot", records: fixture.events.filter((event) => event.seq <= 135).map(sessionEvent) });
  await waitFor(() => eventsOf(runEvents, run.id).some((event) => event.seq === 135), "first ending");
  pump.noteRun(project, { ...run, kernelRequestIds: ids });
  for (const event of fixture.events.filter((event) => event.seq >= 137)) stream.push(sessionEvent(event));
  await waitFor(() => eventsOf(runEvents, run.id).some((event) => event.seq === 228), "repair ending");
  assert.deepEqual(eventsOf(runEvents, run.id).filter((event) => event.type === "turn/start").map((event) => event.seq), [4, 137]);
});

test("an unknown legacy cursor cannot claim an unowned opening snapshot", async (t) => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/dsh/native-turn-frames.json", import.meta.url), "utf8"));
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "unknown-cursor" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "legacy-unknown", sessionId: "same", status: "running", baselineCursor: "opaque-cursor" });
  await waitFor(() => muxes[0]?.follow("same"), "legacy follow");
  muxes[0].follow("same").push({ type: "snapshot", records: fixture.events.map(sessionEvent) });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(eventsOf(runEvents, "legacy-unknown"), []);
});

/* ------------------------------------------------- what reaches the page */

test("the kernel's own bookkeeping reaches no run's stream, and still counts as the kernel being alive", async (t) => {
  /** @type {{ runId: string, seq: number }[]} */
  const activity = [];
  const { runEvents, pump, muxes } = pumpOnFakeMux({ onRunActivity: (_project, runId, note) => activity.push({ runId, seq: note.seq }) });
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "bookkeeping" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-1", sessionId: "s-1", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-1"), "a follow stream");
  const stream = muxes[0].follow("s-1");
  stream.push(sessionEvent({ type: "turn/start", seq: 1, time: 1, data: { turn: 1 } }));
  // The names the live conversation of 2026-10-04 carried, each as the log writes it.
  ["compaction/start", "compaction/summary", "compaction/prune", "request/header", "request/context", "session/title-llm-request"]
    .forEach((type, index) => stream.push(sessionEvent({ type, seq: 2 + index, time: 1, data: {} })));
  stream.push(sessionEvent({ type: "turn/end", seq: 8, time: 1, data: { turn: 1, reason: { kind: "completed" } } }));
  await waitFor(() => eventsOf(runEvents, "run-1").length >= 2, "the two events a reader is given");

  assert.deepEqual(eventsOf(runEvents, "run-1").map((event) => event.type), ["turn/start", "turn/end"]);
  assert.deepEqual(activity.map((note) => note.seq), [1, 2, 3, 4, 5, 6, 7, 8], "every record moved the log, so every one is a heartbeat");
  assert.deepEqual(pump.unclassifiedCounts(), [], "bookkeeping is classified, so there is nothing for an operator to chase");
});

test("a record nobody has classified is counted by type for operators and shown to no one", async (t) => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "unclassified" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-1", sessionId: "s-1", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-1"), "a follow stream");
  const stream = muxes[0].follow("s-1");
  // The opening snapshot is history: it is not counted, and not a record this process met.
  stream.push({ type: "snapshot", records: [sessionEvent({ type: "goal/change", seq: 0, time: 1, data: {} })] });
  stream.push(sessionEvent({ type: "turn/start", seq: 1, time: 1, data: { turn: 1 } }));
  stream.push(sessionEvent({ type: "hook/invoked", seq: 2, time: 1, data: {} }));
  stream.push(sessionEvent({ type: "hook/invoked", seq: 3, time: 1, data: {} }));
  stream.push(sessionEvent({ type: "goal/change", seq: 4, time: 1, data: {} }));
  // The same record delivered twice is one record.
  stream.push(sessionEvent({ type: "goal/change", seq: 4, time: 1, data: {} }));
  // A record that is plumbing is not counted, wherever it sits among them.
  stream.push(sessionEvent({ type: "request/header", seq: 5, time: 1, data: {} }));
  stream.push(sessionEvent({ type: "turn/end", seq: 6, time: 1, data: { turn: 1, reason: { kind: "completed" } } }));
  await waitFor(() => eventsOf(runEvents, "run-1").length >= 2, "the two events a reader is given");

  assert.deepEqual(eventsOf(runEvents, "run-1").map((event) => event.type), ["turn/start", "turn/end"]);
  assert.deepEqual(pump.unclassifiedCounts(), [["hook/invoked", 2], ["goal/change", 1]]);
});

test("the unclassified count is bounded: past the limit the rest are one series, and a malformed name is never a label", async (t) => {
  const { pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "bounded" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-1", sessionId: "s-1", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-1"), "a follow stream");
  const stream = muxes[0].follow("s-1");
  stream.push(sessionEvent({ type: "turn/start", seq: 1, time: 1, data: { turn: 1 } }));
  const total = UNCLASSIFIED_TYPE_LIMIT + 5;
  for (let index = 0; index < total; index += 1) stream.push(sessionEvent({ type: `plugin/kind-${index}`, seq: 2 + index, time: 1, data: {} }));
  stream.push(sessionEvent({ type: 'has "quotes"\nand a newline', seq: 2 + total, time: 1, data: {} }));
  await waitFor(() => pump.unclassifiedCounts().reduce((sum, [, count]) => sum + count, 0) === total + 1, "every record counted once");
  const counts = new Map(pump.unclassifiedCounts());
  assert.equal(counts.size, UNCLASSIFIED_TYPE_LIMIT + 1, "the limit's worth of names, and `other`");
  assert.equal(counts.get("other"), 6);
});

test("a title the kernel wrote is a title event on the run's stream, with who wrote it", async (t) => {
  const { runEvents, pump, muxes } = pumpOnFakeMux();
  t.after(() => pump.closeAll());
  const project = { userId: "alice", id: "titles" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-1", sessionId: "s-1", status: "running" });
  await waitFor(() => muxes[0]?.follow("s-1"), "a follow stream");
  const stream = muxes[0].follow("s-1");
  stream.push(sessionEvent({ type: "turn/start", seq: 1, time: 1, data: { turn: 1 } }));
  stream.push(sessionEvent({ type: "session/title", seq: 2, time: 1, data: { title: "二甲双胍与肾功能", messageSeqs: [1], source: { kind: "fallback" } } }));
  stream.push(sessionEvent({ type: "session/title", seq: 3, time: 1, data: { title: "二甲双胍的肾功能界限", messageSeqs: [1], source: { kind: "provider", provider: "session-title-first-prompt-llm" } } }));
  await waitFor(() => eventsOf(runEvents, "run-1").filter((event) => event.type === "session/title").length === 2, "both titles");
  assert.deepEqual(eventsOf(runEvents, "run-1").filter((event) => event.type === "session/title"), [
    { type: "session/title", seq: 2, title: "二甲双胍与肾功能", source: "fallback" },
    { type: "session/title", seq: 3, title: "二甲双胍的肾功能界限", source: "provider" },
  ]);
});

test("a conversation recorded from the pinned kernel puts bookkeeping nowhere on the stream and leaves nothing unclassified", async (t) => {
  // Frames recorded from a live kernel (the pinned one, see the fixture's `dsh`), not written here: the first
  // turn of the golden recording, as its session/follow stream delivered it.
  const golden = JSON.parse(await readFile(new URL("./fixtures/dsh/golden-frames.json", import.meta.url), "utf8"));
  const sessionId = golden.unary.find((entry) => entry.method === "session/create").response.result.value.sessionId;
  /** @type {number[]} */
  const activity = [];
  const { runEvents, pump, muxes } = pumpOnFakeMux({ onRunActivity: (_project, _runId, note) => activity.push(note.seq) });
  t.after(() => pump.closeAll());
  // Every event the pump published, not the channel's replay buffer: that keeps the last 500, and the 0.2.1-rc.2
  // recording (a real model delegating and waiting in one turn) streams more than that before its turn ends.
  /** @type {any[]} */
  const published = [];
  const publish = runEvents.publish.bind(runEvents);
  runEvents.publish = (/** @type {string} */ runId, /** @type {string} */ type, /** @type {any} */ data) => {
    if (runId === "run-1" && type === "run/event") published.push(data.event);
    return publish(runId, type, data);
  };
  const project = { userId: "alice", id: "recorded" };
  pump.attach(project, { url: "http://127.0.0.1:1" });
  pump.noteRun(project, { id: "run-1", sessionId, status: "running" });
  await waitFor(() => muxes[0]?.follow(sessionId), "the recorded session's follow stream");
  const stream = muxes[0].follow(sessionId);
  for (const frame of golden.session) stream.push(frame);
  const firstTurnEnd = golden.session.find((frame) => frame?.event?.type === "turn/end").event.seq;
  await waitFor(() => published.some((event) => event.type === "turn/end" && event.seq === firstTurnEnd), "the first turn's end");

  assert.ok(published.length > 10, "the recording must publish something, or this proves nothing");
  assert.equal(published.filter((event) => event.type === "unknown").length, 0, "no record without a variant is a card");
  assert.deepEqual(published.filter((event) => event.type === "session/title").map((event) => event.source), ["fallback", "provider"]);
  assert.deepEqual(pump.unclassifiedCounts(), [], "the pinned kernel writes nothing the manifest has not classified");
  // Every bookkeeping record of that turn still moved the log, and so was a heartbeat.
  const bookkeeping = golden.session
    .filter((frame) => frame?.type === "event" && frame.event.seq <= firstTurnEnd && KERNEL_PLUMBING_EVENT_TYPES.has(frame.event.type))
    .map((frame) => frame.event.seq);
  // A floor on the fixture, so the loop below cannot pass over an empty list; it is not a property of the kernel. The
  // scripted-model recording of 0.1.7-rc.2 delegated an evidence appraisal and the run policy nudged the parent on
  // every step (18 records); a real model's conversation, which is what 0.2.0-rc.2's was recorded with, writes the
  // kernel's own bookkeeping only (7: header, context, system message, two titles, two inbox splices); 0.2.1-rc.2's
  // adds the background-job ledger beside each shell call and the inbox splices that carry a child's settlement.
  assert.ok(bookkeeping.length >= 5, "the first turn of the recording carries bookkeeping");
  for (const seq of bookkeeping) assert.ok(activity.includes(seq), `record ${seq} was a heartbeat`);
});

test("callRuntimeUnary accepts a session/list reply larger than 64 KiB while keeping small acks bounded", async (t) => {
  const largeItems = Array.from({ length: 180 }, (_, index) => ({
    sessionId: `web-${String(index).padStart(4, "0")}`,
    blank: false,
    title: `Historical research workflow session ${index} ${"x".repeat(450)}`,
    projections: { asOfSeq: index + 1 },
  }));
  const largePayload = JSON.stringify({ result: { ok: true, value: { items: largeItems } } });
  assert.ok(Buffer.byteLength(largePayload, "utf8") > 90 * 1024, "fixture must exceed the 64 KiB acknowledgement cap");

  const oversizedAck = JSON.stringify({ result: { ok: true, value: { pad: "y".repeat(70 * 1024) } } });
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/session/list") {
      res.end(largePayload);
      return;
    }
    res.end(oversizedAck);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  const runtime = { url: `http://127.0.0.1:${address.port}` };

  const listed = await callRuntimeUnary(runtime, "session/list", { _request: {} });
  assert.equal(listed.ok, true, "large session/list catalogue must not be dropped at 64 KiB");
  assert.equal(listed.value.items.length, largeItems.length);

  const ack = await callRuntimeUnary(runtime, "$events/result", { eventId: "e-1" });
  assert.equal(ack.ok, false, "small acknowledgement methods still enforce the 64 KiB bound");
  assert.equal(ack.error.code, "gateway/response_too_large");

  const cappedList = await callRuntimeUnary(runtime, "session/list", { _request: {} }, { maxBytes: 1024 });
  assert.equal(cappedList.ok, false, "explicit maxBytes overrides the catalogue default");
  assert.equal(cappedList.error.code, "gateway/response_too_large");
});

test("the adoption sweep bounds concurrency across a backlog and accepts summaries keyed by id", async (t) => {
  const runEvents = new RunEventHub();
  const listed = Array.from({ length: 10 }, (_, index) => (
    index === 0
      ? { id: "s-id-only", blank: false, projections: { asOfSeq: 5 } }
      : { sessionId: `s-backlog-${index}`, blank: false, projections: { asOfSeq: index + 10 } }
  ));
  let active = 0;
  let peak = 0;
  const adopted = [];
  const pump = new RuntimeEventPump({
    runEvents,
    isDshKernel: true,
    openMux: async () => new FakeMux(),
    adoptIntervalMs: 10,
    callUnary: async (_runtime, method) => (
      method === "session/list" ? { ok: true, value: { items: listed } } : { ok: true, value: {} }
    ),
    adoptSession: async (_project, sessionId) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      adopted.push(sessionId);
      active -= 1;
      return { id: `run-for-${sessionId}`, sessionId, status: "succeeded" };
    },
  });
  t.after(() => pump.closeAll());
  pump.attach({ userId: "alice", id: "backlog-project" }, { url: "http://127.0.0.1:1" });

  await waitFor(() => adopted.length === listed.length, "every backlog session to be adopted");
  assert.ok(peak <= 4, `expected bounded adoption concurrency <= 4, got ${peak}`);
  assert.ok(adopted.includes("s-id-only"), "summaries keyed by id are adopted too");
});
