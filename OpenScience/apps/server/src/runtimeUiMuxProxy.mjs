/** Policy-aware bridge for DSH's native open/cancel/item/error/end mux wire. */
import { RUNTIME_UI_MUX_RESPONSE_MAX_BYTES, knownErrorCodeMessage } from "@evimed/domain";
import WebSocket, { WebSocketServer } from "ws";
import { connect } from "node:net";
import { HttpError } from "./security.mjs";

const MAX_STREAMS = 256;
// A single follow may replay hundreds of small messages. Bound retained frame
// objects independently of active operations and the 32 MiB wire-byte budget.
const MAX_RESPONSE_QUEUE_FRAMES = 1024;
const RESPONSE_HIGH_WATER_FRAMES = 128;
const RESPONSE_LOW_WATER_FRAMES = 64;
// The kernel pings every two seconds on the same socket as data. A reader
// under pressure periodically admits a short batch to reach those pings.
const RESPONSE_PROBE_FRAMES = 64;
const RESPONSE_PAUSE_MS = 125;
const REVALIDATE_MS = 1000;
/** Consecutive standing rechecks a carrier may fail for want of the data its authority is read from (a database or a kernel
 * inventory that does not answer) before it closes: the browser reconnects, and the reconnect runs the full handshake check
 * instead of the carrier streaming on unverified. At one recheck a second, about half a minute. */
const REVALIDATE_UNAVAILABLE_LIMIT = 30;
/** A refusal the authority returned (a 4xx verdict) revokes the carrier; any other failure says only that it could not be checked. */
const authorizationVerdict = (error) => error instanceof HttpError && error.status >= 400 && error.status < 500;
/** Stream identities one scoped carrier admits in its lifetime (see `closedStreams`). */
const MAX_LIFETIME_STREAMS = 4096;

// Exact rc.1 native key sets. Validate the whole message before touching a
// stream registry; a malformed error must not terminate someone else's ID.
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validId = (value) => typeof value === "string" && value.length > 0 && value.length <= 128;
function nativeClientFrame(frame) {
  return validId(frame?.streamId) && (
    (frame.type === "cancel" && exactKeys(frame, ["type", "streamId"]))
    || (frame.type === "open" && exactKeys(frame, ["type", "streamId", "endpoint", "payload"])
      && typeof frame.endpoint === "string" && frame.endpoint.length > 0)
  );
}
function nativeServerFrame(frame) {
  return validId(frame?.streamId) && (
    (frame.type === "item" && (exactKeys(frame, ["type", "streamId"]) || exactKeys(frame, ["type", "streamId", "value"])))
    || (frame.type === "end" && exactKeys(frame, ["type", "streamId"]))
    || (frame.type === "error" && exactKeys(frame, ["type", "streamId", "error"])
      && exactKeys(frame.error, ["code", "message", "details"])
      && typeof frame.error.code === "string" && typeof frame.error.message === "string" && record(frame.error.details))
  );
}

/** @param {WebSocket} peer @param {string | Buffer} data */
function send(peer, data) {
  return new Promise((resolve, reject) => {
    if (peer.readyState !== WebSocket.OPEN) return reject(new Error("Mux peer closed."));
    peer.send(data, { binary: false }, (error) => error ? reject(error) : resolve(undefined));
  });
}

/**
 * The caller reserves capacity and authenticates before dialing. No browser
 * headers are copied: the kernel receives only its own authority and cookie.
 *
 * @param {{ req: any, socket: any, head: Buffer, runtime: any, maxPayload: number,
 * onDisconnect?: (info:{source:string,code:number,reason:string,peerCode:number|null,durationMs:number,
 * queue?:{direction:string,limit:string,bytes:number,frames:number}})=>void,
 * heartbeat?: { intervalMs: number, timeoutMs: number }, acceptanceTimeoutMs?: number,
 * admit?: (endpoint:string,operation:()=>Promise<void>,payload?:any) => Promise<void>,
 * submit?: (endpoint:string,operation:(signal?:AbortSignal)=>Promise<void>,payload?:any) => Promise<void>,
 * observe?: (endpoint: string, payload?: any) => Promise<void>,
 * beforeSend?: (endpoint:string,payload:any)=>Promise<void>,
 * observeOutcome?: (endpoint:string,payload:any,outcome:any)=>void,
 * prepare?: (endpoint: string, payload?: any) => Promise<void>,
 * projectItem?: ((endpoint:string,payload:any,value:any,context?:{streamId:string,signal:AbortSignal})=>Promise<{forward:boolean,value?:any}>)|null,
 * onStreamClosed?: ((endpoint:string,streamId?:string)=>void)|null,
 * onProjectionDiscarded?: ((endpoint:string,streamId?:string)=>void)|null,
 * lifetimeStreams?: number, unavailableRechecks?: number,
 * revalidate: () => Promise<void>, authorize: (endpoint: string, payload?:any,context?:{streamId:string,signal:AbortSignal}) => Promise<void> }} options
 * `observe` sees an admitted prompt, and a `session/cancel` stop, immediately before it goes upstream; it
 * records, it never refuses. `lifetimeStreams` is a scoped carrier's identity budget and `unavailableRechecks` the number of
 * standing rechecks that may fail to be made in a row; only a test lowers them.
 */
export async function proxyRuntimeUiMux({ req, socket, head, runtime, maxPayload, revalidate, authorize,
  admit = async (_endpoint, operation) => operation(),
  submit = async (_endpoint,operation)=>operation(),
  observe = async () => {},
  prepare = async () => {},
  beforeSend = async () => {},
  observeOutcome = null,
  projectItem = null,
  onStreamClosed = null,
  onProjectionDiscarded = null,
  onDisconnect,
  lifetimeStreams = MAX_LIFETIME_STREAMS,
  unavailableRechecks = REVALIDATE_UNAVAILABLE_LIMIT,
  heartbeat = { intervalMs: 15_000, timeoutMs: 10_000 }, acceptanceTimeoutMs = 30000 }) {
  const target = new URL("/api/remote.mux", runtime.url);
  target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
  const headers = { host: runtime.authority || target.host, ...(runtime.cookie ? { cookie: runtime.cookie } : {}) };
  const upstream = new WebSocket(target, {
    headers,
    createConnection: runtime.socketPath ? () => connect({ path: runtime.socketPath }) : undefined,
    // A session replay can fit hundreds of small text chunks in one socket read.
    // Let completed browser writes release their queue slots between messages.
    allowSynchronousEvents: false,
    maxPayload: RUNTIME_UI_MUX_RESPONSE_MAX_BYTES, perMessageDeflate: false, handshakeTimeout: 10_000,
  });
  /** @type {WebSocket | undefined} */
  let browser;
  const startedAt = Date.now();
  let closed = false;
  const streams = new Map();
  const retiring = new Set();
  const authorizing = new Set();
  // Native cancellation has no terminal response; failure has only an error.
  // Keep small tombstones for in-flight late frames, never payloads or active
  // stream capacity. Never evict an identity on a live carrier: unread native
  // frames could otherwise acquire a different endpoint's projection on reuse.
  // Rotate the carrier before admitting more than its lifetime identity budget.
  const closedStreams = new Map();
  const rememberClosed = (id, cancelled) => {
    closedStreams.set(id, { streamId: id, cancelled, terminalError: !cancelled, finished: true });
  };
  const finishStream = operation => {
    if (!operation || operation.finished) return;
    operation.finished = true;
    operation.controller?.abort();
    retiring.delete(operation);
    authorizing.delete(operation);
    try { onStreamClosed?.(operation.endpoint, operation.streamId); } catch { /* Closing must still release both peers. */ }
  };
  const acknowledgements = new Map();
  /** @type {NodeJS.Timeout | undefined} */
  let validationTimer;
  /** @type {NodeJS.Timeout | undefined} */
  let heartbeatTimer;
  /** @type {NodeJS.Timeout | undefined} */
  let pongTimer;
  /** @type {NodeJS.Timeout | undefined} */
  let responseResumeTimer;
  /** @type {NodeJS.Timeout | undefined} */
  let closeTimer;
  const terminate = () => { browser?.terminate(); upstream.terminate(); };
  /** @type {{direction:string,limit:string,bytes:number,frames:number}|undefined} */
  let overflow;
  const shutdown = (code = 1001, reason = "runtime_ui_closed", source = "proxy", peerCode = /** @type {number|null} */ (null)) => {
    if (closed) return;
    closed = true;
    // Report only this proxy's fixed reasons and numeric close codes. Peer-supplied text may contain private data.
    try { onDisconnect?.({ source, code, reason, peerCode, durationMs: Date.now() - startedAt, ...(overflow ? { queue: overflow } : {}) }); } catch { /* Diagnostics cannot hold a connection open. */ }
    for (const operation of streams.values()) finishStream(operation);
    for (const operation of retiring) finishStream(operation);
    for (const operation of authorizing) finishStream(operation);
    streams.clear();
    closedStreams.clear();
    for (const pending of acknowledgements.values()) {
      if (observeOutcome) pending.resolve(pending.accepted ?? { state: 'unknown', authority: 'native-mux', reasonCode: 'transport_closed' });
      else pending.reject(new Error('Prompt acceptance is unknown.'));
    }
    acknowledgements.clear();
    clearInterval(validationTimer);
    clearInterval(heartbeatTimer);
    clearTimeout(pongTimer);
    clearTimeout(responseResumeTimer);
    // A paused receiver must read the peer's close response as well.
    for (const peer of [browser, upstream]) {
      if (peer?.readyState === WebSocket.OPEN) {
        peer.resume();
        peer.close(code, reason);
      }
      else if (peer?.readyState === WebSocket.CONNECTING) peer.terminate();
    }
    closeTimer = setTimeout(terminate, 1000);
    closeTimer.unref();
  };
  socket.once("close", () => {
    shutdown(1001, "runtime_ui_closed", "downstream_socket");
    upstream.terminate();
    clearTimeout(closeTimer);
  });
  // ws handles protocol errors, including payload overflow, with the correct
  // close code. Preserve that close frame instead of destroying its socket.
  upstream.on("error", (error) => {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") {
      shutdown(1009, "runtime_ui_response_limit");
    } else shutdown(1011, "runtime_unavailable");
  });
  upstream.on("close", (peerCode) => shutdown(1001, "runtime_unavailable", "kernel", peerCode));
  try {
    await new Promise((resolve, reject) => {
      upstream.once("open", () => resolve(undefined));
      upstream.once("error", () => reject(new HttpError(502, "runtime_unavailable", "Runtime mux unavailable.")));
      upstream.once("unexpected-response", (_request, response) => {
        response.resume();
        upstream.terminate();
        reject(new HttpError(502, "runtime_ui_upgrade_refused", "Runtime mux refused the handshake."));
      });
    });
    if (socket.destroyed) { terminate(); return; }
    // Runtime start and handshake can take seconds. Never admit a cookie that
    // expired, was logged out, or lost project access during that wait.
    await revalidate();
    if (socket.destroyed) { terminate(); return; }
    if (closed || upstream.readyState !== WebSocket.OPEN) {
      throw new HttpError(502, "runtime_unavailable", "Runtime mux unavailable.");
    }
    const wss = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload, perMessageDeflate: false });
    wss.handleUpgrade(req, socket, head, (peer) => { browser = peer; });
    if (!browser) { shutdown(); return; }
  } catch (error) {
    shutdown();
    throw error;
  }

  const client = browser;
  let queuedBytes = 0;
  let queuedFrames = 0;
  let responseQueuedBytes = 0;
  let responseQueuedFrames = 0;
  let queue = Promise.resolve();
  let responseQueue = Promise.resolve();
  let validating = false;
  let responseProbeFramesLeft = 0;
  function applyResponseBackpressure() {
    if (closed || acknowledgements.size || responseResumeTimer) return;
    if (responseQueuedFrames < RESPONSE_HIGH_WATER_FRAMES && responseQueuedBytes < RUNTIME_UI_MUX_RESPONSE_MAX_BYTES / 2) return;
    if (responseProbeFramesLeft > 0 && --responseProbeFramesLeft > 0) return;
    upstream.pause();
    responseResumeTimer = setTimeout(() => {
      responseResumeTimer = undefined;
      responseProbeFramesLeft = RESPONSE_PROBE_FRAMES;
      upstream.resume();
    }, RESPONSE_PAUSE_MS);
    responseResumeTimer.unref();
  }
  upstream.on("ping", () => {
    responseProbeFramesLeft = 0;
    applyResponseBackpressure();
  });

  /**
   * What the kernel's own window prints for a refused stream: its `message` is
   * the text a researcher reads, and the window cannot map a code to a sentence
   * the way the shell does. So the refusal is said in Chinese here — the
   * specifics its raiser wrote for a reader (`readerMessage`: how far short the
   * allowance is), else the dictionary's sentence for the code — and the English
   * `message` stays for the codes no sentence exists for (the policy refusals
   * nobody reads), where it is at least the truth.
   * @param {unknown} error
   */
  const readerText = (error) => {
    if (!(error instanceof HttpError)) return "The runtime UI policy could not be verified.";
    return error.readerMessage || knownErrorCodeMessage(error.code) || error.message;
  };
  const rejectStream = async (streamId, error) => {
    const known = error instanceof HttpError;
    await send(client, JSON.stringify({ type: "error", streamId, error: {
      code: known ? error.code : "runtime_ui_policy_failed",
      message: readerText(error),
      details: {},
    } }));
    await send(client, JSON.stringify({ type: "end", streamId }));
  };
  async function dispatch(raw, binary) {
    if (closed) return;
    let frame;
    try { frame = binary ? null : JSON.parse(raw.toString()); } catch { frame = null; }
    if (!nativeClientFrame(frame)) {
      shutdown(1008, "runtime_ui_frame_invalid");
      return;
    }
    try {
      await revalidate();
    } catch (error) {
      if (authorizationVerdict(error)) {
        await rejectStream(frame.streamId, error);
        shutdown(1008, "runtime_ui_authorization_revoked");
        return;
      }
      // The check could not be made: this operation is refused and the carrier stays. Stopping a stream needs no authority.
      if (frame.type === "open") { await rejectStream(frame.streamId, error); return; }
    }
    if (closed) return;
    if (frame.type === "open") {
      // A duplicate ID cannot receive an independent error: it aliases an
      // already active stream, so the malformed connection is refused.
      if (streams.has(frame.streamId) || projectItem && closedStreams.has(frame.streamId)) { shutdown(1008, "runtime_ui_stream_duplicate"); return; }
      if (projectItem && closedStreams.size + streams.size + authorizing.size >= lifetimeStreams) {
        shutdown(1001, 'runtime_ui_generation_complete'); return;
      }
      const operation = { streamId: frame.streamId, endpoint: frame.endpoint, payload: frame.payload, controller: new AbortController(), cancelled: false, terminalError: false, finished: false };
      authorizing.add(operation);
      try {
        if (streams.size >= MAX_STREAMS) throw new HttpError(429, "runtime_ui_stream_limit", "Too many active mux streams.");
        await authorize(frame.endpoint, frame.payload, { streamId: frame.streamId, signal: operation.controller.signal });
      } catch (error) {
        finishStream(operation);
        await rejectStream(frame.streamId, error);
        return;
      }
      if (closed) { finishStream(operation); return; }
      authorizing.delete(operation);
      streams.set(frame.streamId, operation);
    }
    // Preserve endpoint payloads and cancellation semantics byte-for-byte.
    if (frame.type === "open" && (frame.endpoint === 'session/prompt' || observeOutcome && ['userQuestions/answer', '$events/result'].includes(frame.endpoint))) {
      try {
        await admit(frame.endpoint, async () => {
          // Target authorization is part of this operation, and a failure
          // must not silently forward an untargeted or stale prompt.
          await prepare(frame.endpoint, frame.payload);
          await submit(frame.endpoint,async signal=>{
          // An observer that fails is the observer's to report; the prompt
          // is forwarded all the same.
          await Promise.resolve(observe(frame.endpoint, frame.payload)).catch(() => {});
          signal?.throwIfAborted();
          const aborted=()=>shutdown(1011,'runtime_prompt_acceptance_unknown');
          signal?.addEventListener('abort',aborted,{once:true});
          const accepted = new Promise((resolve, reject) => { acknowledgements.set(frame.streamId, { resolve, reject, accepted: null }); });
          void accepted.catch(() => {});
          const deadline = setTimeout(() => shutdown(1011, "runtime_prompt_acceptance_unknown"), acceptanceTimeoutMs);
          try {
            const prepared = Buffer.from(JSON.stringify(frame));
            if (prepared.length > maxPayload) throw new HttpError(413, "runtime_ui_payload_limit", "The prepared native prompt is too large.");
            // Admission must read split item/end frames even while another projection is busy.
            upstream.resume();
            await beforeSend(frame.endpoint, frame.payload);
            try { await send(upstream, prepared); }
            catch (error) { observeOutcome?.(frame.endpoint, frame.payload, acknowledgements.get(frame.streamId)?.accepted ?? { state: 'unknown', authority: 'native-mux' }); throw error; }
            const outcome = await accepted;
            observeOutcome?.(frame.endpoint, frame.payload, outcome);
          }
          finally { clearTimeout(deadline); acknowledgements.delete(frame.streamId);signal?.removeEventListener('abort',aborted); }
          },frame.payload);
        }, frame.payload);
      } catch (error) {
        finishStream(streams.get(frame.streamId));
        streams.delete(frame.streamId);
        if (!closed) await rejectStream(frame.streamId, error);
      }
    } else {
      // A stop pressed in the kernel's own window is seen where it passes, before it goes upstream (review F4): who asked
      // is recorded first, so the run's own monitor reading the aborted turn cannot leave it unattributed. An observer
      // that fails never holds the stop back.
      const forward = async () => { await send(upstream, raw); };
      // Stop submission has its own lane: never wait behind the prompt it cancels.
      // The intent invalidates an unsent continuation even if cancellation fails.
      const stop = async () => {
       let entered = false;
       const cancel = async () => {
        entered = true;
        await beforeSend(frame.endpoint, frame.payload);
        await Promise.resolve(observe(frame.endpoint, frame.payload)).catch(() => {});
        const accepted = new Promise((resolve, reject) => acknowledgements.set(frame.streamId, { resolve, reject, accepted: null }));
        void accepted.catch(() => {});
        const aborted = () => shutdown(1011, 'runtime_prompt_acceptance_unknown');
        const deadline = setTimeout(aborted, acceptanceTimeoutMs);
        try { await send(upstream, raw); await accepted; }
        finally { clearTimeout(deadline); acknowledgements.delete(frame.streamId); }
       };
       try { return await submit(frame.endpoint, cancel, frame.payload); }
       catch (error) {
        // Local admission failure cannot erase an authenticated stop. The same
        // beforeSend authorization still applies; never retry a submitted cancel.
        if (entered) throw error;
        return cancel();
       }
      };
      if (frame.type === 'open' && frame.endpoint === 'session/create') {
        try { await admit(frame.endpoint, forward, frame.payload); }
        catch (error) {
          finishStream(streams.get(frame.streamId));
          streams.delete(frame.streamId);
          if (!closed) await rejectStream(frame.streamId, error);
        }
      } else if (frame.type === 'open') await admit(frame.endpoint, async () => {
        if (frame.endpoint === 'session/cancel') await stop();
        else await forward();
      }, frame.payload);
      else await forward();
    }
    if (frame.type === "cancel") {
      const operation = streams.get(frame.streamId);
      finishStream(operation);
      if (projectItem && operation) { operation.cancelled = true; rememberClosed(frame.streamId, true); }
      streams.delete(frame.streamId);
    }
  }
  client.on("message", (raw, binary) => {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(/** @type {ArrayBuffer} */ (raw));
    queuedBytes += data.length;
    queuedFrames++;
    if (queuedBytes > maxPayload * 2 || queuedFrames > MAX_STREAMS) {
      overflow = { direction: "to-kernel", limit: queuedBytes > maxPayload * 2 ? "bytes" : "frames", bytes: queuedBytes, frames: queuedFrames };
      shutdown(1009, "runtime_ui_queue_limit");
      return;
    }
    // ws pauses control frames together with application frames. Keep reading
    // during a heartbeat probe so a slow authorization cannot hide its pong.
    // Data admitted during that window still obeys the byte and frame limits above.
    if (!pongTimer) client.pause();
    queue = queue.then(() => dispatch(data, binary)).catch(() => shutdown(1011, "runtime_ui_proxy_failed")).finally(() => {
      queuedBytes -= data.length;
      queuedFrames--;
      if (!closed && queuedFrames === 0) client.resume();
    });
  });
  upstream.on("message", (raw, binary) => {
    if (closed) return;
    if (binary) { shutdown(1003, "runtime_ui_frame_invalid"); return; }
    let frame, operation;
    try {
      frame = JSON.parse(raw.toString());
      if (!nativeServerFrame(frame)) { shutdown(1008, "runtime_ui_frame_invalid"); return; }
      operation = streams.get(frame.streamId) ?? (projectItem ? closedStreams.get(frame.streamId) : undefined);
      if (projectItem && !operation) { shutdown(1008, "runtime_ui_stream_unbound"); return; }
      if (projectItem && operation.cancelled && frame.type !== 'end') return;
      if (projectItem && operation.terminalError && frame.type !== 'end') { shutdown(1008, 'runtime_ui_frame_invalid'); return; }
      if (frame.type === 'item' && (operation?.endpoint === 'session/prompt' ? frame.value?.accepted === true : operation?.endpoint === 'userQuestions/answer' ? frame.value === true : operation?.endpoint === '$events/result')) {
        const pending = acknowledgements.get(frame.streamId);
        if (pending) pending.accepted = { state: 'accepted', authority: 'native-mux' };
      }
      if (frame.type === "end" || frame.type === "error") {
        if (projectItem && !operation.finished) retiring.add(operation);
        if (projectItem) rememberClosed(frame.streamId, operation.cancelled);
        if (projectItem && frame.type === 'error') {
          operation.terminalError = true;
        }
        streams.delete(frame.streamId);
        // Raw terminal frames release the operation independently of response
        // projection. Only retained positive item data proves acceptance.
        const pending = acknowledgements.get(frame.streamId);
        pending?.resolve(pending.accepted ?? { state: 'unknown', authority: 'native-mux', reasonCode: 'terminal_without_acceptance' });
      }
    } catch { shutdown(1008, "runtime_ui_frame_invalid"); return; }
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(/** @type {ArrayBuffer} */ (raw));
    // Include the current frame and every outstanding send, not just the
    // socket's last bufferedAmount. Messages can already have been parsed from
    // the current TCP chunk when the carrier pauses.
    if (responseQueuedBytes + data.length > RUNTIME_UI_MUX_RESPONSE_MAX_BYTES || responseQueuedFrames >= MAX_RESPONSE_QUEUE_FRAMES) {
      const bytes = responseQueuedBytes + data.length;
      overflow = { direction: "to-browser", limit: bytes > RUNTIME_UI_MUX_RESPONSE_MAX_BYTES ? "bytes" : "frames", bytes, frames: responseQueuedFrames + 1 };
      shutdown(1009, "runtime_ui_queue_limit"); return;
    }
    responseQueuedBytes += data.length;
    let charge = data.length;
    responseQueuedFrames++;
    applyResponseBackpressure();
    responseQueue = responseQueue.then(async () => {
      if (closed || operation?.cancelled && frame.type === 'item') return;
      if (projectItem && frame.type === 'item') {
        let projected;
        try {
          projected = await projectItem(operation.endpoint, operation.payload, frame.value,
            { streamId: frame.streamId, signal: operation.controller.signal });
        } finally {
          if (closed || operation.cancelled) {
            // Separate post-await reconciliation from the once-only lifecycle
            // event. Legacy cleanup-only callbacks remain fail-closed too.
            try { (onProjectionDiscarded ?? onStreamClosed)?.(operation.endpoint, operation.streamId); } catch { /* Peers are already closing or cancelled. */ }
          }
        }
        if (closed || operation.cancelled) return;
        if (!projected?.forward) return;
        const projectedFrame = Buffer.from(JSON.stringify({ type: 'item', streamId: frame.streamId, ...('value' in projected ? { value: projected.value } : {}) }));
        const projectedBytes = responseQueuedBytes - charge + projectedFrame.length;
        if (projectedBytes > RUNTIME_UI_MUX_RESPONSE_MAX_BYTES) {
          overflow = { direction: "to-browser", limit: "projected-bytes", bytes: projectedBytes, frames: responseQueuedFrames };
          shutdown(1009, 'runtime_ui_queue_limit'); return;
        }
        responseQueuedBytes += projectedFrame.length - charge;
        charge = projectedFrame.length;
        await send(client, projectedFrame);
      } else { if (frame.type !== 'item') finishStream(operation); await send(client, data); }
    }).catch(() => shutdown(1011, "runtime_ui_proxy_failed")).finally(() => {
      responseQueuedBytes -= charge;
      responseQueuedFrames--;
      if (!closed && (responseResumeTimer || responseProbeFramesLeft) && responseQueuedFrames <= RESPONSE_LOW_WATER_FRAMES
        && responseQueuedBytes <= RUNTIME_UI_MUX_RESPONSE_MAX_BYTES / 4) {
        clearTimeout(responseResumeTimer);
        responseResumeTimer = undefined;
        responseProbeFramesLeft = 0;
        upstream.resume();
      }
    });
  });
  client.on("error", () => shutdown(1008, "runtime_ui_frame_invalid"));
  client.on("close", (peerCode) => shutdown(1001, "runtime_ui_closed", "browser", peerCode));
  // Upstream pings stop at this bridge. Only the browser's matching pong
  // proves that it is still reachable and may retain its proxy capacity.
  let heartbeatSequence = 0;
  /** @type {Buffer | undefined} */
  let expectedPong;
  client.on("pong", (data) => {
    if (!expectedPong?.equals(data)) return;
    clearTimeout(pongTimer);
    pongTimer = undefined;
    expectedPong = undefined;
    if (!closed && queuedFrames > 0) client.pause();
  });
  heartbeatTimer = setInterval(() => {
    if (closed || pongTimer) return;
    expectedPong = Buffer.from(String(++heartbeatSequence));
    pongTimer = setTimeout(() => shutdown(1001, "runtime_ui_heartbeat_timeout"), heartbeat.timeoutMs);
    pongTimer.unref();
    // Even while dispatch is backpressured, grant this fresh challenge its
    // full response window. A silent browser still loses its capacity on time.
    client.resume();
    client.ping(expectedPong, false, (error) => { if (error) shutdown(1011, "runtime_ui_proxy_failed"); });
  }, heartbeat.intervalMs);
  heartbeatTimer.unref();
  let unavailableStreak = 0;
  validationTimer = setInterval(() => {
    if (closed || validating) return;
    validating = true;
    void revalidate().then(() => { unavailableStreak = 0; }, (error) => {
      if (authorizationVerdict(error)) shutdown(1008, "runtime_ui_authorization_revoked");
      else if (++unavailableStreak >= unavailableRechecks) shutdown(1013, "runtime_ui_authorization_unavailable");
    }).finally(() => { validating = false; });
  }, REVALIDATE_MS);
  validationTimer.unref();
}
