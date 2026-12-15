/**
 * The live wire from a project's kernel to the browser's SSE stream.
 *
 * Hidden knowledge: nothing in this control plane used to open the kernel's
 * downlink. `DshRuntimeAdapter` decoded it and was tested against a scripted
 * transport, but no production code ever constructed a real one — so
 * `run/event`, and everything a browser reads that only rides `run/event`
 * (the live transcript, tool calls, subagent starts), had no publisher.
 * `run/state` alone kept working because it is published from the ledger's own
 * state machine, not from the kernel's stream.
 *
 * DSH 0.1.2 changed the shape of that wire. There is no all-sessions stream
 * any more: one WebSocket carries independently cancellable logical streams,
 * and a session's events arrive on the stream opened for that session. So this
 * pump now owns a pairing it never had to hold before — which session each
 * open stream belongs to — and opening one is a decision rather than a
 * subscription. It follows exactly the sessions the ledger says are running,
 * plus the subagent sessions those runs spawn.
 *
 * A dropped mux reconnects rather than failing the run: `session/prompt` and
 * `session/page` are unary calls this pump never touches, so a run keeps
 * working from the request/response side even while this side is between
 * connections. What is lost during a gap is made whole again by the transcript
 * endpoint any (re)connecting tab reads first — this pump is the addition for
 * a tab that is already open, never the source of truth.
 *
 * @module dshEventPump
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { DshRuntimeAdapter, KERNEL_PLUMBING_EVENT_TYPES, decodeHostInteraction, delegatedChildrenOf, sessionListItems, subagentAddress } from "./dshRuntimeAdapter.mjs";
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { phaseOfToolCall } from "@evimed/domain";

import { DshMux } from "./dshMux.mjs";
import { defineProcessCounter, incrementProcessCounter, noteIsolatedFailure } from "./isolatedFailure.mjs";
import { growingWaitMs } from "./productJobRetry.mjs";
import { readRuntimeResponseBody, requestRuntime, runtimeCallDeadline } from "./runtimeManager.mjs";
import { HttpError } from "./security.mjs";

/** A `$events/result` acknowledgement is a fixed, tiny envelope; anything
 *  larger is not a reply this path should be reading into memory. */
const MAX_UNARY_REPLY_BYTES = 64 * 1024;
/** Catalogue and session queries (`session/list`, `session/projections`,
 *  `session/page`) scale with a project's conversation history, so they share
 *  the control plane's 12 MiB JSON ceiling (`config.maxJsonBytes`) rather than
 *  the 64 KiB acknowledgement cap. */
const MAX_CATALOGUE_REPLY_BYTES = 12 * 1024 * 1024;
const LARGE_UNARY_METHODS = new Set(["session/list", "session/projections", "session/page"]);
/** Maximum concurrent session adoptions in one sweep, so a backlog of old
 *  conversations does not open dozens of simultaneous transcript reads against
 *  a single runtime container. */
const ADOPTION_CONCURRENCY = 4;

/** How long to wait before retrying a dropped or refused mux connection: the first wait, doubled for each further refusal in a
 *  row up to `RUNTIME_DOWNLINK_RECONNECT_MAX_MS` (`OPEN_SCIENCE_RUNTIME_DOWNLINK_RECONNECT_MAX_MS`), and back to the first once a
 *  connection was made. A constant two seconds for ever dialled a runtime that was gone 1,800 times an hour. */
export const RUNTIME_DOWNLINK_RECONNECT_MS = 2_000;
export const RUNTIME_DOWNLINK_RECONNECT_MAX_MS = 30_000;
/** The supervisor's first wait before restarting a pump loop that exited, doubled for each further exit in a row up to the cap
 *  (`OPEN_SCIENCE_RUNTIME_EVENT_PUMP_RESTART_BASE_MS` / `_MAX_MS`). A loop that ran at least the cap before it exited starts the
 *  count again. */
export const EVENT_PUMP_RESTART_BASE_MS = 1_000;
export const EVENT_PUMP_RESTART_MAX_MS = 60_000;
const PUMP_RESTARTS = defineProcessCounter("open_science_runtime_event_pump_restarts_total",
  "Event pump loops the supervisor restarted after they exited, by loop (downlink, adoption).", ["loop"]);
// How often the kernel is asked which sessions it holds. Fast enough that a
// person who starts a conversation in the browser application sees it in the
// ledger while they are still in it; slow enough to be one small call.
export const ADOPTION_SWEEP_MS = 15_000;
/**
 * How many distinct unclassified record types are counted under their own
 * name. The kernel's register is about sixty types and a plugin may write more,
 * so the series is bounded rather than trusted: past this, the rest are `other`.
 */
export const UNCLASSIFIED_TYPE_LIMIT = 64;

/**
 * @param {number} ms
 * @param {AbortSignal} signal
 * @returns {Promise<void>}
 */
function delay(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/**
 * Keep a loop running for as long as `signal` is live (2026-12-11, E2 liveness 5). A loop that returns or throws while the signal
 * is live is restarted after a wait that grows with the exits in a row — `growingWaitMs(n, { baseMs, capMs: maxMs })` — and starts
 * again from `baseMs` once a run lasted `maxMs` or longer, so a pump never stays dead and never restarts faster than once per
 * `baseMs`. Each restart is counted (`onRestart`) and each throw is told (`onExit`).
 *
 * @param {{ run: () => Promise<unknown>, signal: AbortSignal, baseMs: number, maxMs: number,
 *   onRestart?: (restart: { exits: number, waitMs: number, error: unknown }) => void,
 *   sleep?: (ms: number, signal: AbortSignal) => Promise<void>, now?: () => number }} options
 * @returns {Promise<void>} settles once the signal is aborted
 */
export async function superviseLoop({ run, signal, baseMs, maxMs, onRestart = () => {}, sleep = delay, now = Date.now }) {
  let exits = 0;
  while (!signal.aborted) {
    const started = now();
    /** @type {unknown} */
    let error = undefined;
    try { await run(); } catch (caught) { error = caught; }
    if (signal.aborted) return;
    exits = now() - started >= maxMs ? 1 : exits + 1;
    const waitMs = growingWaitMs(exits - 1, { baseMs, capMs: maxMs });
    try { onRestart({ exits, waitMs, error }); } catch { /* telling never stops the supervisor */ }
    await sleep(waitMs, signal);
  }
}

/**
 * Opens one multiplexed connection to a runtime's kernel.
 *
 * Separate from the pump so a test can hand in a scripted mux, and so the one
 * place that knows how to dial a kernel stays one place.
 *
 * @param {{ url: string, socketPath?: string|null, cookie?: string|null, authority?: string|null }} runtime
 * @param {{ signal: AbortSignal }} options
 * @returns {Promise<DshMux>}
 */
export async function openRuntimeMux(runtime, { signal }) {
  const mux = new DshMux(runtime);
  await mux.connect({ signal });
  return mux;
}

/**
 * One unary kernel call over the same runtime the mux is dialled on.
 *
 * Deliberately not routed through `RuntimeManager.callKernel`: that method
 * belongs to the request/response side, which owns a runtime's lifecycle and
 * will wake a stopped container to serve a call. This path must not — it exists
 * to answer a question a *running* kernel asked, and waking a runtime to reply
 * to a question it can no longer be holding is worse than failing.
 *
 * @param {{ url: string, socketPath?: string|null, cookie?: string|null, authority?: string|null }} runtime
 * @param {string} method
 * @param {Record<string, any>} payload
 * @param {{ signal?: AbortSignal, maxBytes?: number, timeoutMs?: number | null }} [options] `timeoutMs`: the whole call's deadline,
 *   request and reply (default `runtimeCallDeadline.defaultMs`, `OPEN_SCIENCE_RUNTIME_CALL_TIMEOUT_MS`; `null` for none). The pump's
 *   own signal ends only with its connection, so without a deadline a kernel that accepted the request and never answered held the
 *   caller for ever.
 * @returns {Promise<{ ok: boolean, value?: any, error?: any }>}
 */
export async function callRuntimeUnary(runtime, method, payload, options = {}) {
  const timeoutMs = options.timeoutMs === undefined ? runtimeCallDeadline.defaultMs : options.timeoutMs;
  const deadline = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : null;
  const signal = deadline && options.signal ? AbortSignal.any([options.signal, deadline]) : deadline ?? options.signal;
  const target = new URL(`${runtime.url}/api/${method}`);
  const body = Buffer.from(JSON.stringify({
    type: "client-request",
    rpcId: `pump-${randomBytes(6).toString("hex")}`,
    method,
    payload: { args: payload ?? {} },
  }), "utf8");
  const response = await requestRuntime(runtime, target, {
    method: "POST",
    headers: { ...(runtime.cookie ? { cookie: runtime.cookie } : {}), "content-type": "application/json" },
    body,
    timeoutMs: null,
    ...(signal ? { signal } : {}),
  });
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel?.().catch(() => {});
    return { ok: false, error: { code: "gateway/internal", message: `Kernel answered HTTP ${response.status} for ${method}.` } };
  }
  const maxBytes = typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : LARGE_UNARY_METHODS.has(method)
      ? MAX_CATALOGUE_REPLY_BYTES
      : MAX_UNARY_REPLY_BYTES;
  /** @type {Buffer} */
  let raw;
  try {
    raw = await readRuntimeResponseBody(response.body, maxBytes);
  } catch (error) {
    if (error instanceof HttpError && error.code === "runtime_proxy_response_too_large") {
      return { ok: false, error: { code: "gateway/response_too_large", message: `Kernel reply for ${method} exceeded ${maxBytes} bytes.` } };
    }
    throw error;
  }
  let parsed = null;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    // A body that is not JSON is not an outcome. Reported as a named failure
    // rather than parsed into `undefined`, which the adapter would map onto a
    // protocol mismatch and blame the wire for a proxy's error page.
    return { ok: false, error: { code: "gateway/internal", message: "Kernel reply was not JSON." } };
  }
  return parsed?.result ?? { ok: false, error: { code: "gateway/internal", message: "Kernel reply carried no result." } };
}

/**
 * @typedef {object} PumpProjectState
 * @property {{ userId: string, id: string }} project
 * @property {AbortController} controller
 * @property {Map<string, string>} rootSessions - kernel sessionId -> run id, for a run's own top-level session
 * @property {Map<string, {parentSessionId:string|null,branchId:string|null}>} runLineage - fork identity from the owned run ledger
 * @property {Map<string, { runId: string, label: string, capability: string, parentSessionId?: string, mode?: string, modeLookups?: number }>} childSessions - kernel sessionId -> owning run, for a subagent's session; `parentSessionId` and `mode` make its durable follow address
 * @property {Set<string>} resolvingModes - children whose address mode is being read from the parent's catalogue
 * @property {Map<string, Map<string, string | null>>} callPhases - per session, the phase each open tool call was labelled with, so its result carries the same label
 * @property {Map<string, string>} childOwners - first run that owned a child session, retained until the runtime detaches
 * @property {Map<string, { summary: Record<string, any>, runId: string|null }>} childAnnouncements - live HOST announcements bound to the run active when they arrived
 * @property {Map<string, number>} sessionHeads - highest trusted event sequence observed for each followed session
 * @property {Map<string, AbortController>} follows - kernel sessionId -> the follow stream open for it
 * @property {(() => void) | null} resync - wakes the follow reconciler when the session maps change
 * @property {Map<string, { runId: string, kind: 'approval'|'question', adapter: DshRuntimeAdapter }>} pending - kernel eventId -> the question awaiting a person
 * @property {Set<string>} adopting - sessions whose adoption is in flight, so a burst announces one run and not several
 * @property {Map<string, number>} adoptionHeads - successfully scanned log heads
 * @property {Map<string, number>} rootTurnSeqs - current native turn's start sequence
 * @property {Map<string, number>} rootTurnEnds - last sequence belonging to the mapped native turn
 * @property {Map<string, { runId: string, baseline: number|null, requests: Set<string>, active: boolean, admitted: boolean, pending: import('@evimed/domain').RunEvent|null }>} rootInputs - ordinary dispatch and repair input ownership
 */

/**
 * Subscribes to each attached project's kernel downlink and republishes what
 * it decodes onto that run's SSE channel.
 *
 * One instance is shared across every project a server process serves, the
 * same way `RunEventHub` is: `attach`/`detach` mirror a runtime's own start
 * and stop, and `noteRun` mirrors the ledger's own state-change notification
 * — this class adds no lifecycle a caller does not already have a hook for.
 */
export class RuntimeEventPump {
  /**
   * @param {{ runEvents: import("./runEventStream.mjs").RunEventHub, isDshKernel: boolean, openMux?: typeof openRuntimeMux, callUnary?: typeof callRuntimeUnary, reconnectDelayMs?: number, reconnectMaxDelayMs?: number, restartBaseMs?: number, restartMaxMs?: number, callTimeoutMs?: number | null, adoptSession?: (project: any, sessionId: string, summary?: Record<string, any>) => Promise<any>, adoptIntervalMs?: number, maxListBytes?: number, onRunActivity?: (project: any, runId: string, activity: { sessionId: string, seq: number, stream?: {attemptId: string, index: number} }) => void, onCompaction?: (project: any, runId: string, record: { seq: number, replaced: number, tokens: number, sessionId: string, child: boolean }) => void, onRunEvent?: (project: any, runId: string, observed: { sessionId: string, child: boolean, replay: boolean, parentSessionId:string|null, branchId:string|null, event: import('@evimed/domain').RunEvent }) => void }} options
   */
  constructor({
    runEvents,
    isDshKernel,
    openMux = openRuntimeMux,
    callUnary = callRuntimeUnary,
    reconnectDelayMs = RUNTIME_DOWNLINK_RECONNECT_MS,
    reconnectMaxDelayMs = RUNTIME_DOWNLINK_RECONNECT_MAX_MS,
    restartBaseMs = EVENT_PUMP_RESTART_BASE_MS,
    restartMaxMs = EVENT_PUMP_RESTART_MAX_MS,
    // The deadline of each unary call this pump makes (`undefined`: `runtimeCallDeadline.defaultMs`, read at call time).
    callTimeoutMs = undefined,
    // Called with a session the kernel announced that no run owns. Default is
    // to ignore it, which is what this pump did before the runtime's own
    // browser application could create one.
    adoptSession = async () => null,
    adoptIntervalMs = ADOPTION_SWEEP_MS,
    maxListBytes = MAX_CATALOGUE_REPLY_BYTES,
    onRunActivity = () => {},
    // The kernel is the only thing that knows a compaction happened, and this
    // pump is the only thing that hears the kernel. Nothing recorded it before,
    // which is why the compaction policy has never been measurable: the control
    // plane declares a 1,000,000-token context window while a run's budget is
    // 400,000, so pressure compaction is unreachable inside the budget and
    // nobody could tell that from "it happens and we do not log it".
    onCompaction = () => {},
    // Every event this pump routed to a run, root and child alike, for the
    // run's progress aggregate. The browser's stream is one consumer of these
    // events; the ledger's `run/progress` is the other, and it cannot read the
    // browser's channel.
    onRunEvent = () => {},
  }) {
    this.adoptSession = adoptSession;
    this.runEvents = runEvents;
    this.isDshKernel = isDshKernel;
    this.openMux = openMux;
    // Injected for the same reason `openMux` is: the reply to a kernel
    // question is a call, so "did not answer" is only observable in a test if
    // the call is. A decline that is dropped rather than sent looks exactly
    // like a question that was handled.
    this.callUnary = callUnary;
    this.reconnectDelayMs = reconnectDelayMs;
    this.reconnectMaxDelayMs = Math.max(reconnectDelayMs, reconnectMaxDelayMs);
    this.restartBaseMs = restartBaseMs;
    this.restartMaxMs = Math.max(restartBaseMs, restartMaxMs);
    this.callTimeoutMs = callTimeoutMs;
    this.adoptIntervalMs = adoptIntervalMs;
    this.maxListBytes = maxListBytes;
    this.onRunActivity = onRunActivity;
    this.onCompaction = onCompaction;
    this.onRunEvent = onRunEvent;
    /** @type {Map<string, PumpProjectState>} */
    this.projects = new Map();
    /** Adoptions still writing, so `closeAll` can wait for them. @type {Set<Promise<void>>} */
    this.inFlightAdoptions = new Set();
    /** Kernel session records nobody has classified, by raw type, since this process started. @type {Map<string, number>} */
    this.unclassified = new Map();
  }

  /**
   * The session records this pump met that are neither decoded nor classified as
   * the kernel's own bookkeeping (`sessionEventPlumbing`), by raw type. The page
   * is shown none of them; this is where an operator sees which to classify
   * next (`open_science_runtime_session_records_unclassified_total`).
   * @returns {[string, number][]}
   */
  unclassifiedCounts() {
    return [...this.unclassified].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  }

  /** @param {string} rawType */
  #countUnclassified(rawType) {
    const key = /^[A-Za-z0-9][A-Za-z0-9/_.:-]{0,79}$/.test(rawType) ? rawType : "other";
    const name = this.unclassified.has(key) || this.unclassified.size < UNCLASSIFIED_TYPE_LIMIT ? key : "other";
    this.unclassified.set(name, (this.unclassified.get(name) ?? 0) + 1);
  }

  /** @param {{ userId: string, id: string }} project @returns {string} */
  #key(project) {
    return `${project.userId}:${project.id}`;
  }

  /**
   * Starts watching a project's runtime, once. A second attach for a project
   * already attached is a no-op — the runtime that is up is the runtime this
   * pump is already reading.
   * @param {{ userId: string, id: string }} project
   * @param {{ url: string, socketPath?: string|null, password?: string|null }} runtime
   */
  attach(project, runtime) {
    // The downlink and `decodeMuxFrame` are DSH's wire shapes. A runtime that
    // publishes no such stream must not be dialled: the loop below retries
    // forever and silently, so the failure would never surface and no reader
    // would ever be served. The hosted server passes true — DSH is the only
    // kernel — and this stays a parameter so the refusal is testable without
    // standing up a runtime that lacks the stream.
    if (!this.isDshKernel) return;
    const key = this.#key(project);
    if (this.projects.has(key)) return;
    const controller = new AbortController();
    /** @type {PumpProjectState} */
    const state = { project, controller, rootSessions: new Map(), runLineage: new Map(), childSessions: new Map(), childOwners: new Map(), childAnnouncements: new Map(), sessionHeads: new Map(), follows: new Map(), resync: null, pending: new Map(), adopting: new Set(), adoptionHeads: new Map(), rootTurnSeqs: new Map(), rootTurnEnds: new Map(), rootInputs: new Map(), resolvingModes: new Set(), callPhases: new Map() };
    this.projects.set(key, state);
    // On the project's own lifetime, not the mux's: a reconnect must not reset
    // the sweep's clock, and the kernel is reachable for `session/list` whether
    // or not the stream happens to be up.
    //
    // Supervised, both of them (2026-12-11, E8 X1): a loop that exited used to stay exited — the project stayed in `projects`, so
    // no later attach could start it again, and the browser's live stream for that project was dead until the process restarted.
    // Neither the run's own state stream nor its request/response calls depend on this pump, so an exit is counted and the loop
    // restarted after a bounded, growing wait.
    const supervise = (/** @type {string} */ loop, /** @type {string} */ fatal, /** @type {() => Promise<unknown>} */ run) => superviseLoop({
      run, signal: controller.signal, baseMs: this.restartBaseMs, maxMs: this.restartMaxMs,
      onRestart: ({ error }) => {
        incrementProcessCounter(PUMP_RESTARTS, { loop });
        if (error !== undefined) noteIsolatedFailure(fatal, error);
      },
    });
    void supervise("adoption", "evimed_runtime_event_pump_adoption_sweep_fatal_total", () => this.#adoptUnownedSessions(state, runtime, controller.signal));
    void supervise("downlink", "evimed_runtime_event_pump_fatal_total", () => this.#run(project, runtime, state, controller.signal));
  }

  /** Current ownership comes from the authenticated pump, never tool arguments.
   * @param {{userId:string,id:string}} project @param {string} sessionId */
  sessionOwner(project, sessionId) {
    const state = this.projects.get(this.#key(project));
    if (!state) return null;
    const child = state.childSessions.get(sessionId);
    const runId = state.rootSessions.get(sessionId) ?? child?.runId;
    if (!runId) return null;
    const lineage = state.runLineage.get(runId);
    return { runId, child: Boolean(child), parentSessionId: child?.parentSessionId ?? lineage?.parentSessionId ?? null,
      branchId: lineage?.branchId ?? null };
  }

  /**
   * Stops watching every project.
   *
   * Needed because this pump now holds a real socket per attached project. It
   * did not before: `watchSessions` was decoded and unit-tested, but no
   * production code ever opened a downlink, so there was nothing to leak and
   * nothing to close. The first thing that changed when this pump got a
   * transport was that a test process stopped exiting — every assertion
   * passed and the runner then sat on an open mux until it was killed, which
   * reads as "the suite hangs" and says nothing about a socket.
   */
  async closeAll() {
    for (const project of [...this.projects.keys()]) {
      const state = this.projects.get(project);
      state?.controller.abort();
      this.projects.delete(project);
    }
    // Aborting stops the streams; it does not stop an adoption already writing
    // to a project's ledger. Waiting is what makes "closed" mean the pump has
    // stopped touching the data directory.
    await Promise.allSettled([...this.inFlightAdoptions]);
  }

  /** Stops watching a project's runtime and forgets its session map. @param {{ userId: string, id: string }} project */
  detach(project) {
    const key = this.#key(project);
    const state = this.projects.get(key);
    if (!state) return;
    state.controller.abort();
    this.projects.delete(key);
  }

  /**
   * Keeps a project's session map current. Called from the same hook that
   * already publishes `run/state` on every run transition, so a fresh run's
   * session becomes routable the moment the ledger knows it, and a finished
   * run's stops being routed rather than silently accepting a kernel session
   * id a later, unrelated run might reuse.
   * @param {{ userId: string, id: string }} project
   * @param {{ id: string, sessionId?: string, status: string, forkedFrom?:string|null, nativeTurn?: { startSeq: number }, baselineCursor?: string|null, kernelRequestIds?: string[] }} run
   */
  noteRun(project, run) {
    const state = this.projects.get(this.#key(project));
    if (!state || !run?.sessionId) return;
    if (run.status === "running") {
      const seq = run.nativeTurn?.startSeq;
      const previousSeq = state.rootTurnSeqs.get(run.sessionId);
      const sameRun = state.rootSessions.get(run.sessionId) === run.id;
      if (seq != null && seq < (previousSeq ?? -1) && !sameRun) return;
      // The ledger can rebase a stable request identity after a kernel log
      // migration. Its new sequence must replace the same run's old boundary,
      // including activity watermarks; unrelated older runs still lose above.
      if (sameRun && seq != null && previousSeq != null && seq !== previousSeq) {
        state.sessionHeads.delete(run.sessionId);
        for (const [sessionId, child] of state.childSessions) {
          if (child.runId === run.id) state.sessionHeads.delete(sessionId);
        }
      }
      if (seq == null) {
        state.rootTurnSeqs.delete(run.sessionId);
        state.rootTurnEnds.delete(run.sessionId);
        const requests = new Set(run.kernelRequestIds ?? []);
        const existing = state.rootInputs.get(run.sessionId);
        if (existing?.runId === run.id) existing.requests = requests;
        else {
          const match = typeof run.baselineCursor === "string" ? /^seq_(\d+)$/.exec(run.baselineCursor) : null;
          const baseline = run.baselineCursor === null ? -1 : match ? Number(match[1]) : null;
          state.rootInputs.set(run.sessionId, { runId: run.id, baseline, requests,
            active: requests.size === 0 && baseline === -1, admitted: false, pending: null,
          });
        }
      } else {
        state.rootInputs.delete(run.sessionId);
      }
      if (seq != null && seq !== state.rootTurnSeqs.get(run.sessionId)) state.rootTurnEnds.delete(run.sessionId);
      state.rootSessions.set(run.sessionId, run.id);
      state.runLineage.set(run.id, { parentSessionId: run.forkedFrom ?? null, branchId: run.forkedFrom ? run.sessionId : null });
      if (seq != null) state.rootTurnSeqs.set(run.sessionId, seq);
    } else if (state.rootSessions.get(run.sessionId) === run.id) {
      state.rootSessions.delete(run.sessionId);
      state.runLineage.delete(run.id);
      state.sessionHeads.delete(run.sessionId);
      state.callPhases.delete(run.sessionId);
      for (const [sessionId, child] of state.childSessions) {
        if (child.runId === run.id) {
          state.childSessions.delete(sessionId);
          state.sessionHeads.delete(sessionId);
          state.callPhases.delete(sessionId);
        }
      }
      for (const [sessionId, announcement] of state.childAnnouncements) {
        if (announcement.runId === run.id) state.childAnnouncements.delete(sessionId);
      }
    }
    // A session added to the map is not followed until something opens a
    // stream for it. Before 0.1.2 the map was only a routing table over one
    // stream that already carried every session; now it decides what is
    // listened to at all, so every edit has to reach the reconciler.
    state.resync?.();
  }

  /**
   * @param {{ userId: string, id: string }} project
   * @param {{ url: string, socketPath?: string|null, password?: string|null }} runtime
   * @param {PumpProjectState} state
   * @param {AbortSignal} signal
   */
  async #run(project, runtime, state, signal) {
    let refusals = 0;
    while (!signal.aborted) {
      /** @type {DshMux | null} */
      let mux = null;
      try {
        mux = await this.openMux(runtime, { signal });
        refusals = 0;
        // The mux carries streams; a unary call is an ordinary HTTP POST to
        // the same runtime. This transport used to refuse `call` outright,
        // which was true while the pump only listened. It answers now — the
        // kernel asks questions on the host stream and waits for the reply on
        // this path — so refusing would have made every approval unanswerable
        // for a reason no message would have named.
        const transport = {
          call: (method, payload, options) => this.callUnary(
            runtime,
            method,
            payload,
            { ...(this.callTimeoutMs !== undefined ? { timeoutMs: this.callTimeoutMs } : {}), ...options,
              ...(LARGE_UNARY_METHODS.has(method) ? { maxBytes: this.maxListBytes } : {}) },
          ),
          stream: (endpoint, args, options) => /** @type {DshMux} */ (mux).open(endpoint, args, options),
        };
        const adapter = new DshRuntimeAdapter(transport);
        const generation = new AbortController();
        const stopGeneration = () => generation.abort();
        signal.addEventListener("abort", stopGeneration, { once: true });
        try {
          // The host stream and the per-session follows share one socket and
          // one generation: if the socket dies, both end, and the outer loop
          // rebuilds the whole set rather than leaving half of it attached to
          // a connection that is gone.
          await Promise.race([
            adapter
              .watchHost({
                signal: generation.signal,
                onEvent: (frame) => this.#handleHostFrame(state, adapter, frame),
              })
              .catch(() => {}),
            this.#followSessions(state, adapter, generation.signal),
          ]);
        } finally {
          signal.removeEventListener("abort", stopGeneration);
          generation.abort();
          for (const controller of state.follows.values()) controller.abort();
          state.follows.clear();
          // Every pending question belonged to the connection that just ended,
          // and the kernel drops its side with it. Keeping them would let a
          // later answer address an event id the kernel has forgotten, and the
          // browser would be told its click worked.
          for (const [eventId, entry] of state.pending) {
            this.runEvents.publish(entry.runId, `${entry.kind}/requested`, { eventId, status: "withdrawn", reason: "runtime_disconnected" });
          }
          state.pending.clear();
        }
        if (signal.aborted) return;
      } catch (error) {
        // A dropped mux reconnects; it never fails the run, which does not read through this pump for anything the
        // request/response path needs.
        if (!signal.aborted) noteIsolatedFailure("evimed_runtime_event_pump_reconnect_total", error);
      } finally {
        mux?.close();
      }
      await delay(growingWaitMs(refusals, { baseMs: this.reconnectDelayMs, capMs: this.reconnectMaxDelayMs }), signal);
      refusals += 1;
    }
  }

  /**
   * Keeps one follow stream open per session this project cares about, for as
   * long as the mux generation lasts.
   *
   * Reconciled rather than opened once: a run's session appears when the
   * ledger notes it and a subagent's appears mid-run, so the set this pump
   * must listen to is not knowable when the connection is made. It resolves
   * only when the generation ends, which is what makes it a peer of
   * `watchHost` in the race above.
   *
   * @param {PumpProjectState} state
   * @param {DshRuntimeAdapter} adapter
   * @param {AbortSignal} signal
   * @returns {Promise<void>}
   */
  async #followSessions(state, adapter, signal) {
    await new Promise((resolve) => {
      const reconcile = () => {
        if (signal.aborted) return;
        const wanted = new Set([...state.rootSessions.keys(), ...state.childSessions.keys()]);
        for (const sessionId of wanted) {
          if (state.follows.has(sessionId)) continue;
          // A child is followed at its parent's durable address or not at all:
          // asked for at its own id the kernel refuses the stream, and that
          // refusal was swallowed below, so no child was ever heard. The mode
          // cannot be guessed — the kernel checks it against the child's own
          // descriptor — so a child announced without one waits until the
          // parent's catalogue names it.
          const child = state.childSessions.get(sessionId);
          let address = null;
          if (child) {
            address = child.parentSessionId && child.mode
              ? subagentAddress(child.parentSessionId, { id: sessionId, mode: child.mode })
              : null;
            if (!address) {
              this.#resolveChildMode(state, adapter, sessionId, signal);
              continue;
            }
          }
          const controller = new AbortController();
          state.follows.set(sessionId, controller);
          const stop = () => controller.abort();
          signal.addEventListener("abort", stop, { once: true });
          (async () => {
            try {
              for await (const { event, replay } of adapter.watchSession({ sessionId, signal: controller.signal, address })) {
                this.#handle(state, sessionId, event, { replay });
              }
            } catch (error) {
              // One session's stream ending must not take the others with it; the mux itself dying is what ends the generation.
              if (!controller.signal.aborted) noteIsolatedFailure("evimed_runtime_session_follow_failures_total", error);
            } finally {
              signal.removeEventListener("abort", stop);
              // Deleted only if this controller is still the registered one,
              // so a reconnect that already replaced it is not undone here.
              if (state.follows.get(sessionId) === controller) state.follows.delete(sessionId);
            }
          })();
        }
        for (const [sessionId, controller] of state.follows) {
          if (!wanted.has(sessionId)) {
            controller.abort();
            state.follows.delete(sessionId);
          }
        }
      };
      // Whoever wakes the reconciler, the streams it opens belong to this
      // loop. `noteRun` is called from the dispatch route inside its admission
      // transaction, and a stream started there kept that request's
      // AsyncLocalStorage store for its whole life: every result capture made
      // from it found the transaction scope closed and was refused.
      const inOwnContext = AsyncLocalStorage.snapshot();
      state.resync = () => inOwnContext(reconcile);
      signal.addEventListener("abort", () => {
        state.resync = null;
        resolve(undefined);
      }, { once: true });
      reconcile();
    });
  }

  /**
   * The event with its activity phase, for the two tool events; any other
   * event is returned as it came.
   *
   * A result is labelled with the phase its call was labelled with, because
   * `write` depends on the call's path argument and a result carries none.
   * A result whose call this pump did not see — the follow reconnected in
   * between — is labelled from the tool name alone, which is exact for every
   * phase but that one.
   *
   * @param {PumpProjectState} state @param {string} sessionId
   * @param {import('@evimed/domain').RunEvent} event
   * @returns {import('@evimed/domain').RunEvent}
   */
  #withPhase(state, sessionId, event) {
    if (event.type === "tool/call") {
      const phase = phaseOfToolCall(event.tool, event.input ?? null);
      let calls = state.callPhases.get(sessionId);
      if (!calls) {
        calls = new Map();
        state.callPhases.set(sessionId, calls);
      }
      if (event.callId) {
        calls.set(event.callId, phase);
        // Bounded: a call whose result never arrives must not keep its label
        // for the life of the process.
        if (calls.size > 512) calls.delete(/** @type {string} */ (calls.keys().next().value));
      }
      return { ...event, phase };
    }
    if (event.type === "tool/result") {
      const calls = state.callPhases.get(sessionId);
      const known = event.callId && calls?.has(event.callId) ? calls.get(event.callId) : undefined;
      if (known !== undefined) calls?.delete(event.callId);
      return { ...event, phase: known !== undefined ? /** @type {any} */ (known) : phaseOfToolCall(event.tool, null) };
    }
    return event;
  }

  /**
   * Reads one child's address mode out of its parent's child catalogue (`session/projections`).
   *
   * Needed only for a child the host announced (`api-session/added`) before
   * the parent's `subagent/catalog` fact reached this pump: the announcement
   * names the parent and not the mode, and the mode is the one part of the
   * address the kernel refuses to have guessed. Bounded twice — a few tries
   * per round and a few rounds per child — because a catalogue that never
   * lists the child must not become a loop; the parent's own catalog event,
   * when it arrives, still sets the mode and starts the follow.
   *
   * @param {PumpProjectState} state @param {DshRuntimeAdapter} adapter
   * @param {string} sessionId @param {AbortSignal} signal
   */
  #resolveChildMode(state, adapter, sessionId, signal) {
    const child = state.childSessions.get(sessionId);
    if (!child?.parentSessionId || state.resolvingModes.has(sessionId) || signal.aborted) return;
    const rounds = Number(child.modeLookups ?? 0);
    if (rounds >= 3) {
      // Counted once per child, when it is given up on, not on every reconcile that finds it still unresolved.
      if (rounds === 3) {
        state.childSessions.set(sessionId, { ...child, modeLookups: rounds + 1 });
        noteIsolatedFailure("evimed_runtime_child_mode_unresolved_total");
      }
      return;
    }
    state.childSessions.set(sessionId, { ...child, modeLookups: rounds + 1 });
    state.resolvingModes.add(sessionId);
    const parentSessionId = child.parentSessionId;
    (async () => {
      for (let attempt = 0; attempt < 3 && !signal.aborted; attempt += 1) {
        try {
          const rows = await adapter.subagents({ sessionId: parentSessionId, signal });
          const row = rows.find((item) => (item?.id ?? item?.childSessionId) === sessionId);
          const mode = subagentAddress(parentSessionId, row)?.mode;
          if (mode === "one-shot" || mode === "continuable") {
            const current = state.childSessions.get(sessionId);
            if (current?.parentSessionId === parentSessionId && current.runId === child.runId) state.childSessions.set(sessionId, { ...current, mode });
            return;
          }
        } catch {
          // A catalogue read that fails is retried below and then given up
          // on; the follow simply does not start for this child.
        }
        await delay(this.reconnectDelayMs, signal);
      }
    })().finally(() => {
      state.resolvingModes.delete(sessionId);
      if (state.childSessions.get(sessionId)?.mode) state.resync?.();
    });
  }

  /**
   * Handles one frame from the host stream.
   *
   * Only the two waterfall events reach a person; everything else on this
   * stream is an `emit` the adapter has already folded into running state.
   *
   * The rule that shapes this method: **a question we do not surface must be
   * declined, never dropped.** The kernel holds the tool call open until every
   * client it delivered to answers, so a frame this control plane cannot route
   * — an unknown event, a session belonging to no live run, a run that ended
   * while the model was still asking — stalls the run for as long as it is
   * ignored. Declining hands the decision back to the kernel's own default,
   * which fails closed to `unavailable` and lets the run continue and report
   * why. That is the difference between a refused action and a hung one.
   *
   * @param {PumpProjectState} state
   * @param {DshRuntimeAdapter} adapter
   * @param {Record<string, any>} frame
   */
  /**
   * Committed user turns, including follow-ups in existing sessions, scanned on a sweep.
   *
   * Not driven by an announcement. `api-session/added` was the obvious trigger
   * and the mock runtime emits it, so the tests went green -- but alpha.5
   * announces nothing when a session is created through the unary
   * `session/create` the browser application uses: the `$events` stream carries
   * one `ready` frame and then silence. Nothing was ever adopted in production.
   * Asking the kernel what it holds is what it actually supports.
   *
   * Blank sessions are left alone. Opening the application creates one before
   * the person has said anything, and a ledger entry for a conversation that
   * does not exist is noise shaped like work.
   *
   * Tied to the project's attachment rather than to a mux generation. It lived
   * inside the generation's `Promise.race` first, which meant every reconnect
   * -- and the mux reconnects on its own schedule -- aborted the signal the
   * sweep's timer was waiting on. The interval never elapsed, so in production
   * the sweep ran exactly never while its unit test, whose fake mux never
   * reconnects, passed.
   *
   * @param {PumpProjectState} state
   * @param {{ url: string, socketPath?: string|null, cookie?: string|null }} runtime
   * @param {AbortSignal} signal
   */
  async #adoptUnownedSessions(state, runtime, signal) {
    while (!signal.aborted) {
      await delay(this.adoptIntervalMs, signal);
      if (signal.aborted) return;
      const reply = await this.callUnary(runtime, "session/list", { _request: {} },
        { signal, maxBytes: this.maxListBytes, ...(this.callTimeoutMs !== undefined ? { timeoutMs: this.callTimeoutMs } : {}) }).catch(() => null);
      const sessions = sessionListItems(reply?.ok ? reply.value : null);
      /** @type {Array<{ sessionId: string, summary: Record<string, any> }>} */
      const candidates = [];
      for (const summary of sessions) {
        if (signal.aborted) return;
        if (summary && typeof summary === "object" && this.#considerChildSession(state, summary)) {
          continue;
        }
        if (summary && typeof summary === "object" && !summary.blank) {
          const sessionId = String(summary.sessionId ?? summary.id ?? "");
          if (sessionId) candidates.push({ sessionId, summary });
        }
      }
      const queue = [...candidates];
      const workers = Array.from({ length: Math.min(ADOPTION_CONCURRENCY, queue.length) }, async () => {
        while (!signal.aborted) {
          const next = queue.shift();
          if (!next) return;
          await this.#adopt(state, next.sessionId, next.summary);
        }
      });
      await Promise.all(workers);
    }
  }

  /**
   * Binds a kernel-owned child session to the currently active root run.
   * The host's `api-session/added` summary is the live path; `session/list`
   * supplies the same ancestry on reconnect. A completed historical child is
   * never rebound merely because its session remains in the catalogue.
   * @param {PumpProjectState} state
   * @param {Record<string, any>} summary
   * @param {{ liveRunId?: string }} [options]
   * @returns {boolean} whether the summary describes a child session
   */
  #considerChildSession(state, summary, options = {}) {
    const sessionId = String(summary?.sessionId ?? summary?.id ?? "");
    const parentSessionId = String(summary?.parentSessionId ?? summary?.parentSession ?? summary?.header?.parentSession ?? "");
    const origin = String(summary?.origin ?? summary?.header?.origin ?? "");
    // A child is what the kernel says is one: `origin: 'subagent'`. A session
    // with a parent and no such origin is a fork — `session/fork` records the
    // source as its parent — and a fork is a researcher's own new line of
    // work, adopted as a run of its own (2026-09-18 decision 6), never bound
    // as a child of the run it branched from.
    if (origin !== "subagent") return false;
    if (!sessionId || !parentSessionId) return true;
    const parentChild = state.childSessions.get(parentSessionId);
    const rootRunId = state.rootSessions.get(parentSessionId);
    const currentRunId = parentChild?.runId ?? rootRunId;
    const liveRunId = String(options.liveRunId ?? "");
    const firstOwner = state.childOwners.get(sessionId);
    // A catalogue is recovery, not authority. An unknown child in
    // `session/list` may belong to an earlier run on the same root session, so
    // only a live HOST announcement or a parent-session descriptor may create
    // its first ownership record.
    const runId = liveRunId || firstOwner || "";
    if (!runId || currentRunId !== runId) return true;
    if (!liveRunId && summary?.running === false) return true;
    if (firstOwner && firstOwner !== runId) return true;
    if (rootRunId) {
      const input = state.rootInputs.get(parentSessionId);
      if (input && !input.active) return true;
    }
    const existing = state.childSessions.get(sessionId);
    if (existing && existing.runId !== runId) return true;
    if (!firstOwner) state.childOwners.set(sessionId, runId);
    state.childSessions.set(sessionId, {
      runId,
      label: String(summary?.label ?? existing?.label ?? ""),
      capability: String(summary?.capability ?? existing?.capability ?? ""),
      // The address half a summary does carry. The mode it does not carry
      // comes from the parent's catalogue (see `#resolveChildMode`).
      parentSessionId,
      ...(existing?.mode ? { mode: existing.mode } : {}),
      ...(existing?.modeLookups ? { modeLookups: existing.modeLookups } : {}),
    });
    const head = Number(summary?.projections?.asOfSeq ?? summary?.asOfSeq ?? NaN);
    // The catalogue/opening summary describes history. It seeds replay
    // suppression once; only a later session/follow event is fresh activity.
    if (Number.isSafeInteger(head) && head >= 0 && !state.sessionHeads.has(sessionId)) state.sessionHeads.set(sessionId, head);
    state.resync?.();
    return true;
  }

  /** Replays live HOST announcements only into the run they named at arrival. */
  #activateChildAnnouncements(state, parentSessionId, runId) {
    for (const announcement of state.childAnnouncements.values()) {
      const parent = String(
        announcement.summary?.parentSessionId
        ?? announcement.summary?.parentSession
        ?? announcement.summary?.header?.parentSession
        ?? "",
      );
      if (parent === parentSessionId && announcement.runId === runId) {
        this.#considerChildSession(state, announcement.summary, { liveRunId: runId });
      }
    }
  }

  /**
   * Advances only on a new sequence from a session the pump already mapped to
   * this run. Opening snapshots and reconnect replays stop at the stored high
   * water mark and therefore cannot keep a stalled child alive.
   * @param {PumpProjectState} state @param {string} sessionId @param {string} runId @param {number} seq
   * @returns {boolean} whether the sequence was new
   */
  #noteRunActivity(state, sessionId, runId, seq) {
    if (!Number.isSafeInteger(seq) || seq < 0 || seq <= (state.sessionHeads.get(sessionId) ?? -1)) return false;
    state.sessionHeads.set(sessionId, seq);
    this.onRunActivity(state.project, runId, { sessionId, seq });
    return true;
  }

  /**
   * Scans a changed root session for user turns not yet owned by the ledger.
   *
   * Serialised per session so a sweep landing on the previous one cannot create
   * two runs for it, and failures are swallowed: an adoption that cannot be
   * written is not a reason to drop the mux everything else rides on.
   * @param {PumpProjectState} state @param {string} sessionId @param {any} summary
   */
  #adopt(state, sessionId, summary) {
    if (!sessionId) return Promise.resolve();
    if (state.childSessions.has(sessionId)) return Promise.resolve();
    // A minted session can later be opened in the native UI. Its committed
    // input's request identity, not who created the session, decides ownership.
    // A subagent's session is already owned by its parent's run; adopting it
    // would file the same work twice. A fork has a parent too and is adopted:
    // see `#considerChildSession`.
    if (summary?.origin === "subagent") return Promise.resolve();
    const head = summary?.projections?.asOfSeq ?? summary?.asOfSeq;
    if (Number.isSafeInteger(head) && state.adoptionHeads.get(sessionId) === head) return Promise.resolve();
    if (state.adopting.has(sessionId)) return Promise.resolve();
    state.adopting.add(sessionId);
    // Tracked, not fired and forgotten. An adoption writes to the project's
    // ledger, and a pump that closed without waiting for it left a write
    // landing in a directory the caller had already started removing.
    const inFlight = Promise.resolve(this.adoptSession(state.project, sessionId, summary))
      .then((run) => {
        if (state.controller.signal.aborted) return;
        if (Number.isSafeInteger(head)) state.adoptionHeads.set(sessionId, head);
        if (run?.id) this.noteRun(state.project, run);
      })
      .catch((error) => {
        noteIsolatedFailure("evimed_runtime_session_adoption_failed_total", error);
      })
      .finally(() => {
        state.adopting.delete(sessionId);
        this.inFlightAdoptions.delete(inFlight);
      });
    this.inFlightAdoptions.add(inFlight);
    return inFlight;
  }

  #handleHostFrame(state, adapter, frame) {
    if (frame?.type === "emit" && frame.event === "api-session/added") {
      const summary = Array.isArray(frame.args) && frame.args[0] && typeof frame.args[0] === "object" ? frame.args[0] : null;
      if (summary) {
        const sessionId = String(summary.sessionId ?? summary.id ?? "");
        const parentSessionId = String(summary.parentSessionId ?? summary.parentSession ?? summary.header?.parentSession ?? "");
        const origin = String(summary.origin ?? summary.header?.origin ?? "");
        // Only a subagent is announced as a child; a fork is adopted by the
        // sweep as a run of its own.
        if (origin !== "subagent") return;
        const parentChild = state.childSessions.get(parentSessionId);
        const rootRunId = state.rootSessions.get(parentSessionId);
        const runId = parentChild?.runId ?? rootRunId ?? null;
        let active = true;
        if (rootRunId) {
          const input = state.rootInputs.get(parentSessionId);
          if (input && !input.active) active = false;
        }
        if (sessionId) state.childAnnouncements.set(sessionId, { summary, runId });
        if (runId && active) this.#considerChildSession(state, summary, { liveRunId: runId });
      }
    }
    if (frame?.type === "emit" && frame.event === "api-session/status") {
      const [rawSessionId, running] = Array.isArray(frame.args) ? frame.args : [];
      const sessionId = String(rawSessionId ?? "");
      const announced = state.childAnnouncements.get(sessionId);
      if (running === true && announced?.runId) {
        announced.summary = { ...announced.summary, running: true };
        this.#considerChildSession(state, announced.summary, { liveRunId: announced.runId });
      }
    }
    if (frame?.type === "emit" && frame.event === "api-session/removed") {
      const sessionId = String(Array.isArray(frame.args) ? frame.args[0] ?? "" : "");
      const removed = state.childSessions.delete(sessionId);
      const forgotten = state.childOwners.delete(sessionId);
      state.childAnnouncements.delete(sessionId);
      if (removed || forgotten) {
        state.sessionHeads.delete(sessionId);
        state.resync?.();
      }
    }
    const decoded = decodeHostInteraction(frame);
    if (!decoded) {
      if (frame?.type === "waterfall" && frame?.eventId) this.#decline(adapter, String(frame.eventId));
      return;
    }
    if (decoded.kind === "withdrawn") {
      const entry = state.pending.get(decoded.eventId);
      if (!entry) return;
      state.pending.delete(decoded.eventId);
      // The kernel gave up on its own — timed out, cancelled, or the agent's
      // context was released. The browser has a prompt on screen for a
      // decision that can no longer be delivered, so it is told, rather than
      // left with a button that will fail when pressed.
      this.runEvents.publish(entry.runId, `${entry.kind}/requested`, { eventId: decoded.eventId, status: "withdrawn", reason: "kernel_cancelled" });
      return;
    }
    // A question is the kernel's own page's to answer, and it is handed back
    // at once. This control plane is one client of the kernel among others: the
    // person reads the conversation in the kernel's page, which draws the
    // question and sends the answer itself, while nothing in the browser reads
    // a run's stream any more (`streamTypesReachTheBrowser.test.mjs`). Held
    // here, a question had no reader at all — with the ask-user tool on, the
    // first `ask_user_question` of a dispatched run waited until the run was
    // cancelled (reproduced on a real kernel, 2026-10-12). Declined, the kernel
    // goes on to its other answerers: the page when one is attached, and with
    // none an error the model reads (`no user-questions answerer accepted the
    // request`) and works from — a turn nobody is watching never waits.
    if (decoded.kind === "question") {
      noteIsolatedFailure("evimed_runtime_interaction_unrouted_total");
      this.#decline(adapter, decoded.eventId);
      return;
    }
    const runId = state.rootSessions.get(decoded.sessionId) ?? state.childSessions.get(decoded.sessionId)?.runId;
    if (!runId) {
      noteIsolatedFailure("evimed_runtime_interaction_unrouted_total");
      this.#decline(adapter, decoded.eventId);
      return;
    }
    state.pending.set(decoded.eventId, { runId, kind: decoded.kind, adapter });
    this.runEvents.publish(runId, `${decoded.kind}/requested`, {
      eventId: decoded.eventId,
      status: "pending",
      sessionId: decoded.sessionId,
      request: decoded.request,
    });
  }

  /**
   * Hands one question back to the kernel unanswered.
   * @param {DshRuntimeAdapter} adapter
   * @param {string} eventId
   */
  #decline(adapter, eventId) {
    // Bounded like every unary call of this pump (`callTimeoutMs`): the transport adds the deadline.
    adapter.answerHostEvent({ eventId, outcome: { kind: "next" } }).catch((error) => {
      // The reply races the connection that carried the question, and a decline that arrives after the mux dropped is refused
      // by a gateway that has already forgotten the event. Nothing is owed to the caller here.
      noteIsolatedFailure("evimed_runtime_interaction_decline_failures_total", error);
    });
  }

  /**
   * Delivers a person's answer to the kernel question it belongs to.
   *
   * Routed through the pump rather than straight to an adapter because the
   * pump is what holds the pairing: which connection delivered this event,
   * which run it belongs to, and whether it is still open. A route that
   * called the adapter directly would answer on whatever connection happened
   * to be current, which after a reconnect is a different one.
   *
   * @param {{ userId: string, id: string }} project
   * @param {{ runId: string, eventId: string, outcome: { kind: 'result', value?: unknown } | { kind: 'next' } | { kind: 'rejected', error: unknown } }} input
   * @returns {Promise<void>}
   */
  async answerInteraction(project, { runId, eventId, outcome }) {
    const state = this.projects.get(this.#key(project));
    const entry = state?.pending.get(String(eventId));
    if (!state || !entry) {
      throw new HttpError(404, "interaction_not_pending", "That question is no longer waiting for an answer.");
    }
    if (entry.runId !== String(runId)) {
      // The event id is the kernel's, not ours, so a caller could name a real
      // pending question that belongs to someone else's run. Checked here
      // because the route can only prove the run, not the question.
      throw new HttpError(404, "interaction_not_pending", "That question does not belong to this run.");
    }
    await entry.adapter.answerHostEvent({ eventId: String(eventId), outcome });
    state.pending.delete(String(eventId));
    this.runEvents.publish(entry.runId, `${entry.kind}/requested`, { eventId: String(eventId), status: "answered" });
  }

  /**
   * @param {PumpProjectState} state
   * @param {string} sessionId
   * @param {import('@evimed/domain').RunEvent} event
   * @param {{ replay?: boolean }} [options]
   */
  #handle(state, sessionId, event, options = {}) {
    const input = state.rootInputs.get(sessionId);
    if (input && !state.childSessions.has(sessionId)) {
      if (input.baseline != null && event.seq <= input.baseline) return;
      if (event.type === "turn/start") {
        input.pending = event;
        input.active = false;
        // A pre-request-id ledger can safely follow its first new turn after
        // a numeric baseline. Unknown legacy cursors cannot identify a turn.
        if (!input.requests.size && input.baseline != null && !input.admitted) {
          input.active = true;
          input.admitted = true;
          input.pending = null;
          this.#activateChildAnnouncements(state, sessionId, input.runId);
        }
      }
      if (event.type === "message/user" && event.source === "user" && input.requests.has(event.sourceRequestId)) {
        input.active = true;
        this.#activateChildAnnouncements(state, sessionId, input.runId);
        if (input.pending) this.runEvents.publish(input.runId, "run/event", { event: input.pending });
        input.pending = null;
      }
      if (!input.active) return;
      if (event.type === "turn/end") input.active = false;
    }
    const start = state.rootTurnSeqs.get(sessionId);
    if (start != null && !state.childSessions.has(sessionId)) {
      if (event.type === "turn/start" && event.seq > start) state.rootTurnEnds.set(sessionId, event.seq - 1);
      if (event.seq < start || event.seq > (state.rootTurnEnds.get(sessionId) ?? Infinity)) return;
      if (event.type === "turn/end") state.rootTurnEnds.set(sessionId, event.seq);
    }
    const runId = state.rootSessions.get(sessionId) ?? state.childSessions.get(sessionId)?.runId;
    if (event.type === "subagent/started" && runId) {
      // Registered under the parent's run, one hop at a time: a
      // grandchild's own `subagent/started` arrives on the child's session,
      // which by then is already in this map, so nesting resolves without
      // the ledger ever having to enumerate it.
      const firstOwner = state.childOwners.get(event.childSessionId);
      if (event.childSessionId && (!firstOwner || firstOwner === runId)) {
        const existing = state.childSessions.get(event.childSessionId);
        state.childOwners.set(event.childSessionId, runId);
        // The event carries the parent and the mode when it is the parent's
        // own `subagent/catalog` fact (the path that works at this pin). A
        // descriptor-derived start arrives on the child's own stream, names
        // the child itself, and carries neither: it refreshes the label and
        // keeps the address already known.
        const parentSessionId = event.parentSessionId || existing?.parentSessionId
          || (event.childSessionId !== sessionId ? sessionId : "");
        const mode = event.mode ?? existing?.mode;
        state.childSessions.set(event.childSessionId, {
          runId,
          label: event.label || existing?.label || "",
          capability: event.capability || existing?.capability || "",
          ...(parentSessionId ? { parentSessionId } : {}),
          ...(mode ? { mode } : {}),
          ...(existing?.modeLookups ? { modeLookups: existing.modeLookups } : {}),
        });
        state.resync?.();
      }
    }
    if (event.type === "tool/result" && runId) {
      // The delegation's own receipt names its child too, the moment the child
      // exists. A third way in, beside the parent's `subagent/catalog` fact and
      // the session list's parentage, so following a child never rests on one
      // kernel fact. The session that made the call is the child's parent; the
      // mode is not in the receipt and is looked up like any other child's.
      for (const found of delegatedChildrenOf(event.tool, event.output)) {
        const firstOwner = state.childOwners.get(found.childSessionId);
        if (found.childSessionId === sessionId || state.childSessions.has(found.childSessionId)
          || (firstOwner && firstOwner !== runId)) continue;
        state.childOwners.set(found.childSessionId, runId);
        state.childSessions.set(found.childSessionId, {
          runId,
          label: found.deliverableId ?? "",
          capability: "",
          parentSessionId: sessionId,
        });
        state.resync?.();
      }
    }
    if (!runId) {
      noteIsolatedFailure("evimed_runtime_event_pump_unrouted_total");
      return;
    }
    let fresh = false;
    if (!options.replay) {
      if (event.type === "assistant/delta" && event.stream) {
        // A stream index is not a durable log sequence. Keep the anchor and
        // attempt identity separate; reconnect baselines never reach this path.
        this.onRunActivity(state.project, runId, { sessionId, seq: event.seq, stream: event.stream });
      } else fresh = this.#noteRunActivity(state, sessionId, runId, event.seq);
    }
    // What kind of research work a tool call is, labelled here once so the
    // browser, the frame and the ledger's progress count the same calls the
    // same way. A label on an observed call, never a stage the run was told
    // to enter (principle 12); a call that is none of them carries null.
    const labelled = this.#withPhase(state, sessionId, event);
    const fromChild = state.childSessions.has(sessionId);
    const lineage = state.runLineage.get(runId);
    try {
      this.onRunEvent(state.project, runId, { sessionId, child: fromChild, replay: options.replay === true,
        parentSessionId: fromChild ? state.childSessions.get(sessionId)?.parentSessionId ?? null : lineage?.parentSessionId ?? null,
        branchId: lineage?.branchId ?? null, event: labelled });
    } catch (error) {
      // The progress aggregate is a reader of this stream, never a reason to stop it.
      noteIsolatedFailure("evimed_runtime_event_pump_progress_feed_failures_total", error);
    }
    // What reaches a run's stream, and what is only counted. A record with no
    // variant (`unknown`) says nothing a reader can use — the kernel's own
    // bookkeeping, or a type nobody has classified yet — and a page that drew a
    // card for one drew a blank one (2026-10-04: 30 of them in one conversation,
    // `compaction/prune` ×18, `request/header` ×6, …). So none is published.
    // The log's sequence above has already counted it as the kernel being
    // alive; what is left is telling the two kinds apart, and only the
    // unclassified kind is for an operator to look at.
    if (event.type === "unknown") {
      if (fresh && !KERNEL_PLUMBING_EVENT_TYPES.has(event.rawType)) this.#countUnclassified(event.rawType);
    } else {
      // Which session said it. A delegated child's tool calls now reach the
      // run's channel too, and a reader that could not tell them from the
      // orchestrator's would draw one conversation out of two.
      this.runEvents.publish(runId, "run/event", { event: labelled, sessionId, ...(fromChild ? { child: true } : {}) });
    }
    if (event.type === "compaction" && !options.replay) {
      try {
        this.onCompaction(state.project, runId, { seq: event.seq, replaced: event.replaced, tokens: event.estimatedTokens, sessionId, child: fromChild });
      } catch (error) {
        noteIsolatedFailure("evimed_runtime_event_pump_compaction_record_failed_total", error);
      }
    }
    if (event.type === "turn/end") {
      // The one lifecycle fact the mux stream carries that `run/event` alone
      // does not surface as a status: nothing else marks a subagent's own
      // session as finished, running or otherwise.
      const child = state.childSessions.get(sessionId);
      if (child) {
        this.runEvents.publish(runId, "subagent/update", {
          childSessionId: sessionId,
          label: child.label,
          capability: child.capability,
          status: event.endKind,
        });
      }
    }
  }
}
