/**
 * Browser-only official transport hooks. Keep the installer self-contained:
 * the control plane serializes it into the parser-blocking frame bootstrap.
 * No module import, browser fetch replacement, or Host-ownership claim is used.
 * @param {{version:number, frameId:string, projectId:string, prefix:string, shellOrigin:string, assets?:string, access?:{type:string,owner:boolean,grants:any[]}, sourceEnvelope?:boolean, muxResponseMaxBytes:number}} frame
 *   `assets`, when present, is the path every frame shares for the kernel
 *   application's content-addressed files (`/__evimed/k/`): a plugin bundle
 *   named by revision loads from there, so the browser keeps one copy for
 *   every session and project instead of one per frame.
 * @param {any} target Browser global, injectable for the transport contract tests.
 */
export function installRuntimeUiTransport(frame, target = globalThis) {
  if (frame?.version !== 1 || !/^\/__evimed\/f\/[A-Za-z0-9_-]+\/$/.test(frame.prefix)
    || frame.prefix !== `/__evimed/f/${frame.frameId}/`) throw new Error('Invalid runtime frame');
  if (frame.assets !== undefined && frame.assets !== '/__evimed/k/') throw new Error('Invalid runtime frame');
  if (!Number.isSafeInteger(frame.muxResponseMaxBytes) || frame.muxResponseMaxBytes <= 0) throw new Error('Invalid runtime receive limit');
  if (target.__DSH_TRANSPORT__) throw new Error('Runtime transport already installed');
  if (frame.access !== undefined) {
    if (frame.access?.type !== 'baseline' || frame.access.owner !== false || !Array.isArray(frame.access.grants)) throw new Error('Invalid scoped runtime access');
    const access = Object.freeze({ type: 'baseline', owner: false, grants: Object.freeze(frame.access.grants.map(grant => Object.freeze({
      resource: Object.freeze({ ...grant.resource }), actions: Object.freeze([...grant.actions]),
    }))) });
    // The pinned index assigns its owner snapshot after this blocking bootstrap.
    // Keep the scoped snapshot through that assignment without changing bundles
    // or briefly advertising owner controls. This is a UI hint, not authority.
    Object.defineProperty(target, '__DSH_REMOTE_ACCESS__', { get: () => access, set: () => {}, configurable: false });
  }
  const origin = target.location.origin;
  // beforeinput supplies the edit range. No clipboard read, paste interception or
  // visible draft change. Retain only the current draft and exact, surviving ranges.
  let pastedDraft = '';
  /** @type {number[][]} */ let pasteSpans = [];
  /** @type {{ node: any, text: string, start: number, end: number, paste: boolean } | null} */ let beforeEdit = null;
  /** @param {any} event */
  const beforeInput = event => {
    const node = event.target;
    if (!event.isTrusted || node?.tagName !== 'TEXTAREA' || node.value.length > 100000) return;
    if (node.value !== pastedDraft) pasteSpans = [];
    beforeEdit = { node, text: node.value, start: node.selectionStart, end: node.selectionEnd, paste: event.inputType === 'insertFromPaste' };
  };
  /** @param {any} event */
  const afterInput = event => {
    const edit = beforeEdit;
    beforeEdit = null;
    if (!edit || event.target !== edit.node) return;
    const value = edit.node.value, tail = edit.text.slice(edit.end);
    const end = value.length - tail.length;
    if (value.length > 100000 || end < edit.start || !value.startsWith(edit.text.slice(0, edit.start)) || !value.endsWith(tail)) {
      pastedDraft = ''; pasteSpans = []; return;
    }
    pasteSpans = pasteSpans.flatMap(([a,b]) => b <= edit.start ? [[a,b]] : a >= edit.end ? [[a + end - edit.end, b + end - edit.end]] : []);
    if (edit.paste && end > edit.start) pasteSpans.push([edit.start, end]);
    pasteSpans.sort((a,b) => a[0] - b[0]);
    pastedDraft = pasteSpans.length ? value : '';
  };
  if (frame.sourceEnvelope) {
    target.addEventListener('beforeinput', beforeInput, true);
    target.addEventListener('input', afterInput, true);
  }
  /** @param {string} method @param {any} payload */
  function pastePayload(method, payload) {
    if (!pastedDraft || method !== 'session/prompt') return payload;
    const request = payload?.args?.request;
    const part = request?.content?.findIndex((/** @type {any} */ p) => p.type === 'text' && p.text === pastedDraft);
    if (!(part >= 0)) return payload;
    const evimedPasteRanges = [{ part, spans: pasteSpans.slice(0,64) }];
    pastedDraft = ''; pasteSpans = [];
    return { ...payload, args: { ...payload.args, request: { ...request, evimedPasteRanges } } };
  }
  const nativeFetch = target.fetch.bind(target);
  const streams = new Map();
  // Hold only the scoped workspace stream until the bridge has retained the
  // authorized root. Other logical streams keep flowing on the same carrier.
  const roots = frame.access?.grants?.filter(grant => grant.resource?.kind === 'session'
    && grant.actions.includes('session/page') && grant.actions.includes('session/prompt'))
    .map(grant => grant.resource.id).filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id)) ?? [];
  const scopedRoot = new Set(roots).size === 1 ? roots[0] : null;
  /** @type {'pending'|'ready'|'failed'} */ let startupState = scopedRoot ? 'pending' : 'ready';
  /** @type {Set<() => void>} */ const startupWaiters = new Set();
  /** @type {(() => void) | undefined} */ let startupFailure;
  /** @type {any} */ let startupTimer;
  const finishStartup = (/** @type {'ready'|'failed'} */ state) => {
    if (startupState !== 'pending') return false;
    startupState = state;
    if (startupTimer !== undefined) target.clearTimeout(startupTimer);
    startupTimer = undefined;
    for (const waiter of [...startupWaiters]) waiter();
    if (state === 'failed') startupFailure?.();
    return true;
  };
  if (scopedRoot) Object.defineProperty(target, '__EVIMED_SCOPED_STARTUP__', { value: Object.freeze({
    sessionId: scopedRoot,
    release: (/** @type {string} */ id) => id === scopedRoot && finishStartup('ready'),
    onFailure: (/** @type {() => void} */ callback) => { startupFailure = callback; if (startupState === 'failed') callback(); },
  }) });
  const MAX_STREAMS = 128;
  const MAX_ITEMS = 128;
  const MAX_SEND_BYTES = 2 * 1024 * 1024;
  // Injected by the control plane from the same vocabulary as the proxy's
  // response cap. This function reaches the page as source, not an import.
  const MAX_RECEIVE_BYTES = frame.muxResponseMaxBytes;
  let receiveQueuedBytes = 0;
  /** @param {string} value */
  const byteLength = (value) => new TextEncoder().encode(value).byteLength;
  /** @type {any} */ let carrier;
  /** @type {any} */ let hostCarrier;
  let awaitingHost = false;
  /** @type {Set<() => void>} */ const journalWaiters = new Set();
  /** @type {Promise<any> | undefined} */ let connecting;
  /** @type {(() => void) | undefined} */ let cancelConnect;
  let disposed = false;
  /** @type {{sessionId:string,referenceId:string,draft:string} | null} */ let stagedRevision = null;
  /** @type {{sessionId:string,requestId:string,text:string,referenceId:string} | null} */ let sentRevision = null;
  const revisions = {
    /** Bound by the authenticated shell bridge, never by document selection alone.
     * @param {{sessionId:string,referenceId:string,draft:string}} value */
    stage(value) {
      if (!value || !/^[A-Za-z0-9_-]{1,160}$/.test(value.sessionId)
        || !/^rr_[a-f0-9]{64}$/.test(value.referenceId)
        || typeof value.draft !== 'string' || value.draft.length > 100_000) throw failure('Invalid result revision reference');
      stagedRevision = { ...value }; sentRevision = null;
    },
    clear() { stagedRevision = null; sentRevision = null; },
  };
  /** @type {{sessionId:string,reference:any,draft:string} | null} */ let stagedVcr = null;
  /** @type {{sessionId:string,requestId:string,text:string,reference:any} | null} */ let sentVcr = null;
  const vcrSelections = {
    /** @param {{sessionId:string,reference:any,draft:string}} value */
    stage(value) {
      if (!value || !/^[A-Za-z0-9_-]{1,160}$/.test(value.sessionId) || !value.reference || typeof value.reference !== 'object' || JSON.stringify(value.reference).length > 4096 || typeof value.draft !== 'string' || !value.draft) throw failure('Invalid research reference');
      stagedVcr = { ...value }; sentVcr = null;
    },
    clear() { stagedVcr = null; sentVcr = null; },
  };
  /** An explicit selection is session context. Wording edits never change the selected versions.
   * @param {string} method @param {any} payload */
  function researchPayload(method, payload) {
    if (method === 'session/cancel') { vcrSelections.clear(); return payload; }
    if (method !== 'session/prompt') return payload;
    const request = payload?.args?.request;
    if (!request || typeof request.requestId !== 'string') return payload;
    const text = Array.isArray(request.content) ? request.content.filter((/** @type {any} */ part) => part?.type === 'text' && typeof part.text === 'string').map((/** @type {any} */ part) => part.text).join('\n') : '';
    let reference;
    if (sentVcr && sentVcr.sessionId === request.sessionId && sentVcr.requestId === request.requestId && sentVcr.text === text) reference = sentVcr.reference;
    else if (stagedVcr) {
      const staged = stagedVcr; vcrSelections.clear();
      if (staged.sessionId === request.sessionId) {
        reference = staged.reference;
        sentVcr = { sessionId: request.sessionId, requestId: request.requestId, text, reference };
      }
    }
    return reference ? { ...payload, args: { ...payload.args, request: { ...request, evimedVcrReference: reference } } } : payload;
  }
  /** Attach the selected input to the actual submitted words in this session.
   * The control plane strips this envelope before calling the kernel.
   * @param {string} method @param {any} payload */
  function revisionPayload(method, payload) {
    if (method === 'session/cancel') { revisions.clear(); return payload; }
    if (method !== 'session/prompt') return payload;
    const request = payload?.args?.request;
    if (!request || typeof request.sessionId !== 'string' || typeof request.requestId !== 'string') return payload;
    const content = request.content;
    const text = Array.isArray(content) ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : '';
    let referenceId;
    if (sentRevision && sentRevision.sessionId === request.sessionId && sentRevision.requestId === request.requestId && sentRevision.text === text) referenceId = sentRevision.referenceId;
    else if (stagedRevision) {
      const staged = stagedRevision;
      revisions.clear();
      if (staged.sessionId === request.sessionId && text.startsWith(staged.draft)) {
        referenceId = staged.referenceId;
        sentRevision = { sessionId: request.sessionId, requestId: request.requestId, text, referenceId };
      }
    }
    if (!referenceId) return payload;
    return { ...payload, args: { ...payload.args, request: { ...request, evimedResultRevision: { referenceId } } } };
  }

  /** @type {{sessionId:string,referenceId:string,draft:string} | null} */ let stagedGeoPlan = null;
  /** @type {{sessionId:string,requestId:string,text:string,referenceId:string} | null} */ let sentGeoPlan = null;
  const geoPlans = {
    /** Bound by the authenticated shell bridge, never by document selection alone.
     * @param {{sessionId:string,referenceId:string,draft:string}} value */
    stage(value) {
      if (!value || !/^[A-Za-z0-9_-]{1,160}$/.test(value.sessionId)
        || !/^gpc_[a-f0-9]{64}$/.test(value.referenceId)
        || typeof value.draft !== 'string' || value.draft.length > 100_000) throw failure('Invalid GEO plan reference');
      stagedGeoPlan = { ...value }; sentGeoPlan = null;
    },
    clear() { stagedGeoPlan = null; sentGeoPlan = null; },
  };
  /** Attach only to the submitted native request for this session and draft.
   * The control plane strips this envelope before calling the kernel.
   * @param {string} method @param {any} payload */
  function geoPlanPayload(method, payload) {
    if (method === 'session/cancel') { geoPlans.clear(); return payload; }
    if (method !== 'session/prompt') return payload;
    const request = payload?.args?.request;
    if (!request || typeof request.sessionId !== 'string' || typeof request.requestId !== 'string') return payload;
    const content = request.content;
    const text = Array.isArray(content) ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : '';
    let referenceId;
    if (sentGeoPlan && sentGeoPlan.sessionId === request.sessionId && sentGeoPlan.requestId === request.requestId && sentGeoPlan.text === text) referenceId = sentGeoPlan.referenceId;
    else if (stagedGeoPlan) {
      const staged = stagedGeoPlan;
      geoPlans.clear();
      if (staged.sessionId === request.sessionId && text.trim()) {
        referenceId = staged.referenceId;
        sentGeoPlan = { sessionId: request.sessionId, requestId: request.requestId, text, referenceId };
      }
    }
    if (!referenceId) return payload;
    return { ...payload, args: { ...payload.args, request: { ...request, geoPlanContext: { referenceId } } } };
  }


  /** @param {string} message @param {any} [remote] */
  function failure(message, remote) {
    const error = new Error(message);
    Object.defineProperty(error, 'dshRemoteStreamFailure', {
      value: remote ? { kind: 'remote', code: remote.code, details: remote.details } : { kind: 'carrier' },
    });
    return error;
  }
  /** @param {string | URL} input @param {string} root */
  function scopedUrl(input, root) {
    const url = new URL(String(input), `${origin}/`);
    if (url.origin !== origin || url.username || url.password || url.hash) throw failure('Foreign runtime URL');
    const path = url.pathname.startsWith(frame.prefix) ? url.pathname.slice(frame.prefix.length - 1) : url.pathname;
    if (!path.startsWith(root) || /%2f|%5c|%2e|\\/i.test(url.pathname)) throw failure('Unscoped runtime URL');
    url.pathname = `${frame.prefix}${path.slice(1)}`;
    return url.href;
  }
  /** @param {any} error */
  function failAll(error) {
    for (const stream of streams.values()) stream.fail(error);
  }
  /** @param {any} socket @param {any} error */
  function lose(socket, error) {
    if (carrier !== socket) return;
    if (socket === hostCarrier) { hostCarrier = undefined; awaitingHost = true; }
    carrier = undefined;
    connecting = undefined;
    const cancel = cancelConnect;
    cancelConnect = undefined;
    failAll(error);
    socket.close();
    cancel?.();
  }
  /** @param {any} socket @param {any} message */
  function send(socket, message) {
    const bytes = JSON.stringify(message);
    if (byteLength(bytes) > MAX_SEND_BYTES || socket.bufferedAmount > MAX_SEND_BYTES || socket.readyState !== 1) {
      const error = failure('Runtime carrier send limit');
      lose(socket, error);
      throw error;
    }
    try { socket.send(bytes); } catch {
      const error = failure('Runtime carrier send failed'); lose(socket, error); throw error;
    }
  }
  /** @param {any} value */
  function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
  /** @param {any} value @param {string[]} fields */
  function exact(value, fields) {
    return record(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
  }
  function connect() {
    if (disposed) return Promise.reject(failure('Runtime frame disposed'));
    if (carrier?.readyState === 1) return Promise.resolve(carrier);
    if (connecting) return connecting;
    const url = new URL(`${frame.prefix}api/remote.mux`, origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new target.WebSocket(url.href);
    carrier = socket;
    connecting = new Promise((resolve, reject) => {
      const timer = target.setTimeout(() => stop(failure('Runtime carrier connection timeout')), 10_000);
      let opened = false;
      /** @param {any} error */
      function stop(error) {
        target.clearTimeout(timer);
        if (carrier === socket) {
          connecting = undefined;
          cancelConnect = undefined;
          lose(socket, error);
        }
        if (!opened) reject(error);
      }
      cancelConnect = () => stop(failure('Runtime frame disposed'));
      socket.addEventListener('open', () => {
        if (carrier !== socket || disposed) return;
        opened = true;
        target.clearTimeout(timer);
        connecting = undefined;
        cancelConnect = undefined;
        resolve(socket);
      });
      socket.addEventListener('error', () => stop(failure('Runtime carrier connection failed')));
      socket.addEventListener('close', () => stop(failure('Runtime carrier closed')));
      socket.addEventListener('message', (/** @type {any} */ event) => {
        if (carrier !== socket) return;
        if (typeof event.data !== 'string') { stop(failure('Malformed runtime carrier frame')); return; }
        const bytes = byteLength(event.data);
        if (bytes > MAX_RECEIVE_BYTES) { stop(failure('Runtime carrier frame limit')); return; }
        try {
          const message = JSON.parse(event.data);
          const validId = record(message) && typeof message.streamId === 'string' && message.streamId.length > 0;
          const item = message?.type === 'item' && (exact(message, ['type', 'streamId']) || exact(message, ['type', 'streamId', 'value']));
          const end = message?.type === 'end' && exact(message, ['type', 'streamId']);
          const remoteError = message?.type === 'error' && exact(message, ['type', 'streamId', 'error'])
            && exact(message.error, ['code', 'message', 'details'])
            && typeof message.error.code === 'string' && typeof message.error.message === 'string' && record(message.error.details);
          if (!validId || (!item && !end && !remoteError)) throw failure('Malformed runtime carrier frame');
          streams.get(message.streamId)?.push(message, bytes);
        } catch { stop(failure('Malformed runtime carrier frame')); }
      });
    });
    return connecting;
  }
  const NativeEventSource = target.EventSource;
  if (NativeEventSource) {
    target.EventSource = class extends NativeEventSource {
      /** @param {string | URL} input @param {any} options */
      constructor(input, options) {
        const url = new URL(String(input), `${origin}/`);
        super(url.origin === origin && url.pathname === '/plugins/events'
          ? scopedUrl(url, '/plugins/') : input, options);
      }
    };
  }
  const hooks = {
    /** @param {URL} input @param {any} init */
    async fetch(input, init) {
      if (disposed) throw failure('Runtime frame disposed');
      const url = new URL(String(input), origin);
      let outgoing = init;
      if (url.pathname.endsWith('/session/prompt') && typeof init?.body === 'string') {
        let body;
        try { body = JSON.parse(init.body); } catch { /* the server rejects malformed native RPCs */ }
        if (body?.type === 'client-request' && body.method === 'session/prompt') {
          const payload = researchPayload(body.method, geoPlanPayload(body.method, revisionPayload(body.method, pastePayload(body.method, body.payload))));
          if (payload !== body.payload) outgoing = { ...init, body: JSON.stringify({ ...body, payload }) };
        }
      } else if (url.pathname.endsWith('/session/cancel')) { revisions.clear(); geoPlans.clear(); vcrSelections.clear(); }
      return nativeFetch(scopedUrl(input, '/api/'), { ...outgoing, credentials: 'same-origin', redirect: 'error' });
    },
    /** @param {string} input */
    async loadBundle(input) {
      if (disposed) throw failure('Runtime frame disposed');
      let src = scopedUrl(input, '/plugins/');
      // The document's preload of the same bundle was rewritten the same way
      // (`rebaseRuntimeUiDocument`); the two must agree or it downloads twice.
      if (frame.assets) {
        const url = new URL(src);
        if (/(?:^|[?&])rev=[A-Za-z0-9._-]{6,}(?:&|$)/.test(url.search)) {
          url.pathname = `${frame.assets}${url.pathname.slice(frame.prefix.length)}`;
          src = url.href;
        }
      }
      await new Promise((resolve, reject) => {
        const script = target.document.createElement('script');
        const timer = target.setTimeout(() => finish(failure('Runtime bundle timeout')), 15_000);
        /** @param {any} [error] */
        function finish(error) {
          target.clearTimeout(timer); script.onload = null; script.onerror = null;
          if (error) { script.remove?.(); reject(error); } else resolve(undefined);
        }
        script.src = src; script.async = true;
        script.onload = () => finish(); script.onerror = () => finish(failure('Runtime bundle unavailable'));
        target.document.head.appendChild(script);
      });
    },
    /** @param {string} endpoint @param {any} payload @param {AbortSignal} signal */
    async *openStream(endpoint, payload, signal) {
      if (signal.aborted) throw signal.reason;
      // Two causes, two names: a frame being torn down (leaving the session
      // page) used to report its last stream request as a capacity limit, and
      // the console line read like an exhausted connection.
      if (disposed) throw failure('Runtime frame disposed');
      if (!/^(?:\$events|[A-Za-z][A-Za-z0-9-]*\/[A-Za-z][A-Za-z0-9_-]*)$/.test(endpoint)) throw failure('Invalid runtime endpoint');
      // DSH retries a journal once while the old Host generation is still published.
      // The event pump can be draining that generation's callbacks after its socket
      // closed. Let the replacement event pump reconnect; keep the journal's single
      // read retry for its new baseline, including the in-progress assistant text.
      while (endpoint === 'session/follow' && awaitingHost) {
        if (streams.size + journalWaiters.size >= MAX_STREAMS - 1) throw failure('Runtime stream capacity');
        await new Promise(resolve => {
          const wake = () => {
            journalWaiters.delete(wake);
            signal.removeEventListener('abort', wake);
            resolve(undefined);
          };
          journalWaiters.add(wake);
          signal.addEventListener('abort', wake, { once: true });
        });
        if (signal.aborted) throw signal.reason;
        if (disposed) throw failure('Runtime frame disposed');
      }
      const limit = awaitingHost && endpoint !== '$events' ? MAX_STREAMS - 1 : MAX_STREAMS;
      if (streams.size + journalWaiters.size >= limit) throw failure('Runtime stream capacity');
      const id = target.crypto.randomUUID();
      /** @type {any[]} */ const queue = [];
      let queuedBytes = 0;
      /** @type {any} */ let error;
      let failed = false;
      /** @type {(() => void) | undefined} */ let wake;
      /** @type {any} */ let socket;
      let opened = false;
      let terminal = false;
      const clearQueue = () => {
        receiveQueuedBytes -= queuedBytes;
        queue.length = 0; queuedBytes = 0;
      };
      const inbox = {
        /** @param {any} reason */
        fail(reason) { failed = true; error = reason; clearQueue(); wake?.(); },
        /** @param {any} message @param {number} bytes */
        push(message, bytes) {
          if (failed || terminal) return;
          if (queue.length >= MAX_ITEMS || receiveQueuedBytes + bytes > MAX_RECEIVE_BYTES) {
            lose(socket, failure('Runtime stream receive limit')); return;
          }
          queue.push({ message, bytes }); queuedBytes += bytes; receiveQueuedBytes += bytes; wake?.();
        },
      };
      const abort = () => { if (endpoint === 'session/prompt') { revisions.clear(); vcrSelections.clear(); } inbox.fail(signal.reason ?? failure('Runtime stream cancelled')); };
      streams.set(id, inbox);
      signal.addEventListener('abort', abort, { once: true });
      try {
        // Race cancellation against physical connection establishment: an
        // aborted logical request must not wait for the carrier's timeout.
        const opening = connect();
        socket = carrier;
        socket = await new Promise((resolve, reject) => {
          const cancel = () => reject(signal.reason ?? failure('Runtime stream cancelled'));
          signal.addEventListener('abort', cancel, { once: true });
          opening.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
          if (signal.aborted) cancel();
        });
        if (signal.aborted) throw signal.reason;
        send(socket, { type: 'open', streamId: id, endpoint, payload: researchPayload(endpoint, geoPlanPayload(endpoint, revisionPayload(endpoint, pastePayload(endpoint, payload)))) }); opened = true;
        while (true) {
          if (failed) throw error;
          if (!queue.length) await new Promise(resolve => { wake = () => resolve(undefined); });
          wake = undefined;
          if (failed) throw error;
          const { message, bytes } = queue[0];
          if (endpoint === 'workspace/follow' && message.type === 'item' && startupState === 'pending') {
            if (startupTimer === undefined) startupTimer = target.setTimeout(() => finishStartup('failed'), 15_000);
            while (startupState === 'pending' && !failed) await new Promise(resolve => {
              const done = () => { startupWaiters.delete(done); if (wake === done) wake = undefined; resolve(undefined); };
              wake = done; startupWaiters.add(done);
              if (startupState !== 'pending' || failed) done();
            });
          }
          if (failed) throw error;
          if (endpoint === 'workspace/follow' && message.type === 'item' && startupState === 'failed') throw failure('Scoped session initialization failed');
          queue.shift(); queuedBytes -= bytes; receiveQueuedBytes -= bytes;
          if (message.type === 'item') {
            const hostReady = endpoint === '$events' && message.value?.type === 'ready';
            if (hostReady) hostCarrier = socket;
            yield message.value;
            // The native pump validated the opening envelope, published its Host
            // generation, and requested its next item. A stale pump cannot release readers.
            if (hostReady && awaitingHost && !failed && carrier === socket) {
              awaitingHost = false;
              for (const wakeJournal of journalWaiters) wakeJournal();
            }
            continue;
          }
          terminal = true;
          if (message.type === 'error') throw failure(message.error.message, message.error);
          return;
        }
      } finally {
        clearQueue();
        streams.delete(id); signal.removeEventListener('abort', abort);
        if (opened && !terminal && socket?.readyState === 1) send(socket, { type: 'cancel', streamId: id });
        if (endpoint === '$events' && socket) lose(socket, failure('Runtime event generation ended'));
      }
    },
    dispose() {
      if (disposed) return;
      if (frame.sourceEnvelope) {
        target.removeEventListener('beforeinput', beforeInput, true);
        target.removeEventListener('input', afterInput, true);
        pastedDraft = ''; pasteSpans = []; beforeEdit = null;
      }
      disposed = true; finishStartup('failed'); revisions.clear(); vcrSelections.clear(); cancelConnect?.();
      for (const wakeJournal of journalWaiters) wakeJournal();
      if (carrier) lose(carrier, failure('Runtime frame disposed'));
    },
  };
  // The composer's attachments. `dsh-client-file-upload` posts a file to
  // `/api/session/uploadFileBinary` at the page's origin from a Worker of its
  // own -- past this page's `fetch`, so without the frame prefix, which reaches
  // no project -- unless a carrier is named before the client boots. This is
  // that carrier: the same scoping as every other API call, for that one path.
  // Fetch reports no upload progress, so the composer shows the file as sending
  // until it lands rather than a percentage.
  // Inside the function, like everything it uses: the page receives this
  // function as source text (`runtimeUiBootstrapSource`), not the module.
  const UPLOAD_PATH = '/api/session/uploadFileBinary'; // `dsh-client-file-upload`'s FILE_UPLOAD_PATH
  const uploads = {
    /** @param {string | URL} input @param {any} init */
    async fetch(input, init) {
      if (disposed) throw failure('Runtime frame disposed');
      const url = new URL(String(input), `${origin}/`);
      const path = url.pathname.startsWith(frame.prefix) ? url.pathname.slice(frame.prefix.length - 1) : url.pathname;
      if (path !== UPLOAD_PATH) throw failure('Unscoped runtime URL');
      return nativeFetch(scopedUrl(input, '/api/'), { ...init, credentials: 'same-origin', redirect: 'error' });
    },
  };
  Object.defineProperty(target, '__EVIMED_VCR_SELECTION__', { value: Object.freeze(vcrSelections) });
  Object.defineProperty(target, '__EVIMED_RESULT_REVISION__', { value: Object.freeze(revisions) });
  Object.defineProperty(target, '__EVIMED_GEO_PLAN__', { value: Object.freeze(geoPlans) });
  Object.defineProperty(target, '__DSH_TRANSPORT__', { value: Object.freeze(hooks) });
  Object.defineProperty(target, '__DSH_FILE_UPLOAD__', { value: Object.freeze(uploads) });
  target.addEventListener('pagehide', hooks.dispose, { once: true });
  return hooks;
}

/**
 * `Math.sumPrecise` for the document preview's PDF viewer, in the page and in its worker.
 *
 * The kernel's PDF viewer (pdf.js 6.3 in `dsh-client-ui-sidebar-documentpreview`) sums glyph widths with `Math.sumPrecise`,
 * which Chrome ships from version 147. Without it the worker logs `Math.sumPrecise is not a function` and draws every font
 * with a substitute that maps no CJK glyph, so a Chinese PDF, and a Word, Excel or PowerPoint file the kernel converts to PDF
 * for the pane, shows its text as scattered Latin and symbol characters (2026-11-05, Chromium 145: the page rendered
 * correctly with this polyfill and garbled without it). The worker is made from a string, so its source is given the
 * polyfill when it is wrapped in a Blob; no other Blob is touched. A browser that has the function is left alone.
 *
 * Deletable when the browsers the platform serves all ship `Math.sumPrecise`, or when upstream polyfills it itself.
 * Self-contained like the installer above: it is serialized into the frame's bootstrap.
 * The native conversation's Date-localization calls also receive the product's display zone;
 * an explicit zone still wins, and timestamp storage and ISO serialization are untouched.
 * @param {any} target Browser global, injectable for the contract test.
 * @param {string} [timeZone] Display zone shared with the hosted pages.
 */
export function installRuntimeUiPolyfills(target = globalThis, timeZone = 'Asia/Shanghai') {
  // randomUUID is secure-context-only, but getRandomValues also works on HTTP
  // LAN. The frame and upstream client both need cryptographically random IDs.
  const crypto = target.crypto;
  if (crypto && typeof crypto.randomUUID !== 'function' && typeof crypto.getRandomValues === 'function') {
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, writable: true, value: () => {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    } });
  }
  const polyfill = 'if(typeof Math.sumPrecise!=="function"){Object.defineProperty(Math,"sumPrecise",{configurable:true,writable:true,value:function(values){let sum=0,c=0;for(const x of values){const y=Number(x)-c,t=sum+y;c=(t-sum)-y;sum=t}return sum}})}';
  if (typeof target.Math?.sumPrecise !== 'function') {
    Object.defineProperty(target.Math, 'sumPrecise', { configurable: true, writable: true, value: function sumPrecise(/** @type {Iterable<any>} */ values) {
      let sum = 0; let c = 0;
      for (const x of values) { const y = Number(x) - c; const t = sum + y; c = (t - sum) - y; sum = t; }
      return sum;
    } });
  }
  const NativeDate = target.Date;
  if (timeZone && typeof NativeDate === 'function') {
    for (const method of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
      const native = NativeDate.prototype[method];
      if (typeof native !== 'function' || native.__evimedTimeZone) continue;
      const localized = /** @this {Date} @param {any} locales @param {any} options */ function (locales, options) {
        const zoned = options !== null && options?.timeZone === undefined
          ? Object.create(options === undefined ? null : Object(options), { timeZone: { value: timeZone } })
          : options;
        return native.call(this, locales, zoned);
      };
      Object.defineProperty(localized, '__evimedTimeZone', { value: true });
      Object.defineProperty(NativeDate.prototype, method, { configurable: true, writable: true, value: localized });
    }
  }
  const NativeBlob = target.Blob;
  if (typeof NativeBlob !== 'function' || NativeBlob.__evimedSumPrecise) return;
  const Patched = /** @type {any} */ (function Blob(/** @type {any[] | undefined} */ parts, /** @type {any} */ options) {
    const worker = Array.isArray(parts) && typeof parts[0] === 'string' && parts[0].includes('pdfjsVersion')
      && /\bMath\.sumPrecise\b/.test(parts.join(''));
    return new NativeBlob(worker ? [`${polyfill};`, ...parts] : parts, options);
  });
  Patched.prototype = NativeBlob.prototype;
  Object.defineProperty(Patched, '__evimedSumPrecise', { value: true });
  target.Blob = Patched;
}
