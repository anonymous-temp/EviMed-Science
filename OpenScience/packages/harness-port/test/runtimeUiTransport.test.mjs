/* global EventTarget, Event, MessageEvent, Response, AbortController, Blob, setImmediate */
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { RUNTIME_UI_MUX_RESPONSE_MAX_BYTES } from '@evimed/domain';
import { installRuntimeUiPolyfills, installRuntimeUiTransport } from '../src/runtimeUiTransport.mjs';

test('scoped bootstrap retains its non-owner hint through the pinned index assignment', () => {
  const { target } = browser();
  const access = { type: 'baseline', owner: false, grants: [{ resource: { kind: 'session', id: 'root' }, actions: ['session/prompt'] }] };
  installRuntimeUiTransport({ ...frame, access }, target);
  target.__DSH_REMOTE_ACCESS__ = { type: 'baseline', owner: true };
  assert.deepEqual(target.__DSH_REMOTE_ACCESS__, access);
  assert.throws(() => target.__DSH_REMOTE_ACCESS__.grants[0].actions.push('session/selectModel'));
  assert.throws(() => installRuntimeUiTransport({ ...frame, access: { ...access, owner: true } }, browser().target), /Invalid scoped runtime access/);
});

const frame = { version: 1, frameId: 'frame-a', projectId: 'project-a', shellOrigin: 'https://app.example', prefix: '/__evimed/f/frame-a/', muxResponseMaxBytes: RUNTIME_UI_MUX_RESPONSE_MAX_BYTES };
function browser() {
  /** @type {any[]} */ const sockets = [];
  /** @type {any[]} */ const calls = [];
  class Socket extends EventTarget {
    readyState = 0;
    bufferedAmount = 0;
    /** @type {any[]} */ sent = [];
    constructor(/** @type {string} */ url) { super(); this.url = url; sockets.push(this); }
    send(/** @type {string} */ value) { this.sent.push(JSON.parse(value)); }
    open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
    message(/** @type {any} */ value) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  }
  /** @type {any} */ const target = {
    location: { origin: 'https://app.example:8443' }, WebSocket: Socket,
    crypto: { randomUUID: () => `id-${Math.random()}` },
    fetch: async (/** @type {any[]} */ ...args) => { calls.push(args); return new Response('{}'); },
    setTimeout, clearTimeout, addEventListener() {},
    document: { createElement: () => ({}), head: { appendChild(/** @type {any} */ script) { calls.push(script); script.onload(); } } },
  };
  return { target, sockets, calls };
}

test('official hooks rebase only the owned frame without replacing browser fetch or claiming Host ownership', async () => {
  const { target, calls } = browser(); const original = target.fetch;
  const hooks = installRuntimeUiTransport(frame, target);
  assert.equal(target.fetch, original);
  assert.equal(target.__DSH_TRANSPORT__, hooks);
  assert.notEqual(Object.hasOwn(hooks, 'ownsHost') && Reflect.get(hooks, 'ownsHost'), true);
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/list'), { method: 'POST' });
  assert.equal(calls[0][0], 'https://app.example:8443/__evimed/f/frame-a/api/remote/session/list');
  await hooks.loadBundle('/plugins/??one/client.js,two/client.js&rev=a');
  assert.equal(calls[1].src, 'https://app.example:8443/__evimed/f/frame-a/plugins/??one/client.js,two/client.js&rev=a');
  await assert.rejects(hooks.fetch(new URL('https://evil.example/api/test'), {}));
  await assert.rejects(hooks.loadBundle('/__evimed/f/frame-b/plugins/one.js'));
});

test('a revisioned bundle loads from the path every frame shares; anything else stays with the frame', async () => {
  // The document's preload of the same bundle is rewritten the same way
  // (rebaseRuntimeUiDocument); if the two disagree the browser downloads it twice.
  const { target, calls } = browser();
  const hooks = installRuntimeUiTransport({ ...frame, assets: '/__evimed/k/' }, target);
  await hooks.loadBundle('/plugins/??one/client.js,two/client.js&rev=0123456789ab');
  assert.equal(calls[0].src, 'https://app.example:8443/__evimed/k/plugins/??one/client.js,two/client.js&rev=0123456789ab');
  await hooks.loadBundle('/plugins/??one/client.js');
  assert.equal(calls[1].src, 'https://app.example:8443/__evimed/f/frame-a/plugins/??one/client.js', 'no revision, no shared copy');
  await hooks.fetch(new URL('https://app.example:8443/api/session/list'), {});
  assert.equal(calls[2][0], 'https://app.example:8443/__evimed/f/frame-a/api/session/list', 'methods never leave the frame');
  assert.throws(() => installRuntimeUiTransport({ ...frame, assets: '/elsewhere/' }, browser().target), /Invalid runtime frame/);
});

test('a composer attachment is carried to this frame, and the carrier takes nothing else', async () => {
  // dsh-client-file-upload posts from a Worker of its own to the origin's root
  // unless `__DSH_FILE_UPLOAD__` names a carrier before boot; unscoped, the
  // request reaches no project and the file is lost.
  const { target, calls } = browser();
  const hooks = installRuntimeUiTransport(frame, target);
  const carrier = target.__DSH_FILE_UPLOAD__;
  assert.equal(typeof carrier.fetch, 'function');
  const body = new Blob(['%PDF-1.7']);
  await carrier.fetch(new URL('https://app.example:8443/api/session/uploadFileBinary'), { method: 'POST', body, headers: { 'x-session': 's1' } });
  assert.equal(calls[0][0], 'https://app.example:8443/__evimed/f/frame-a/api/session/uploadFileBinary');
  assert.equal(calls[0][1].body, body, 'the bytes are passed through, not read on the page');
  assert.equal(calls[0][1].credentials, 'same-origin');
  assert.equal(calls[0][1].redirect, 'error');
  await assert.rejects(carrier.fetch(new URL('https://app.example:8443/api/session/list'), {}), /Unscoped runtime URL/);
  await assert.rejects(carrier.fetch(new URL('https://evil.example/api/session/uploadFileBinary'), {}), /Foreign runtime URL/);
  hooks.dispose();
  await assert.rejects(carrier.fetch(new URL('https://app.example:8443/api/session/uploadFileBinary'), {}), /Runtime frame disposed/);
  assert.equal(calls.length, 1);
});

test('a stream asked of a disposed frame says the frame is gone, not that capacity ran out', async () => {
  const { target } = browser();
  const hooks = installRuntimeUiTransport(frame, target);
  hooks.dispose();
  const stream = hooks.openStream('session/follow', { args: {} }, new AbortController().signal)[Symbol.asyncIterator]();
  await assert.rejects(stream.next(), /Runtime frame disposed/);
});

test('the synchronous bootstrap is self-contained after function serialization', () => {
  const { target } = browser();
  const install = vm.runInNewContext(`(${installRuntimeUiTransport.toString()})`, { URL, Error, Map, Set, Promise, Object, JSON });
  assert.equal(typeof install(frame, target).openStream, 'function');
});

test('logical streams share one carrier, cancel independently and retain upstream failure markers', async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const firstAbort = new AbortController(); const secondAbort = new AbortController();
  const first = hooks.openStream('workspace/follow', { args: {} }, firstAbort.signal)[Symbol.asyncIterator]();
  const second = hooks.openStream('session/follow', { args: { id: 'session-b' } }, secondAbort.signal)[Symbol.asyncIterator]();
  const pendingA = first.next(); const pendingB = second.next();
  assert.equal(sockets.length, 1); const socket = sockets[0]; socket.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(socket.url, 'wss://app.example:8443/__evimed/f/frame-a/api/remote.mux');
  const [openA, openB] = socket.sent;
  socket.message({ type: 'item', streamId: openA.streamId, value: { type: 'ready' } });
  assert.deepEqual(await pendingA, { done: false, value: { type: 'ready' } });
  firstAbort.abort(); await first.return();
  assert.ok(socket.sent.some((/** @type {any} */ item) => item.type === 'cancel' && item.streamId === openA.streamId));
  socket.message({ type: 'error', streamId: openB.streamId, error: { code: 'gateway/forbidden', message: 'Denied', details: {} } });
  await assert.rejects(pendingB, (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'remote' && error.dshRemoteStreamFailure.code === 'gateway/forbidden');
  hooks.dispose();
});

test('a scoped workspace waits for its authorized session without holding other streams', async () => {
  const { target, sockets } = browser();
  const access = { type: 'baseline', owner: false, grants: [{ resource: { kind: 'session', id: 'root' }, actions: ['session/page', 'session/prompt'] }] };
  const hooks = installRuntimeUiTransport({ ...frame, access }, target);
  const workspace = hooks.openStream('workspace/follow', { args: {} }, new AbortController().signal)[Symbol.asyncIterator]();
  const session = hooks.openStream('session/follow', { args: {} }, new AbortController().signal)[Symbol.asyncIterator]();
  let workspaceDelivered = false;
  const workspaceNext = workspace.next().then(value => { workspaceDelivered = true; return value; });
  const sessionNext = session.next();
  sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const [workspaceOpen, sessionOpen] = sockets[0].sent;
  sockets[0].message({ type: 'item', streamId: workspaceOpen.streamId, value: { type: 'baseline', value: { items: [] } } });
  sockets[0].message({ type: 'item', streamId: sessionOpen.streamId, value: { type: 'ready' } });
  assert.deepEqual(await sessionNext, { done: false, value: { type: 'ready' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(workspaceDelivered, false);
  assert.equal(target.__EVIMED_SCOPED_STARTUP__.release('other'), false);
  assert.equal(target.__EVIMED_SCOPED_STARTUP__.release('root'), true);
  assert.deepEqual(await workspaceNext, { done: false, value: { type: 'baseline', value: { items: [] } } });
  await workspace.return(); await session.return(); hooks.dispose();
});

test('a held scoped workspace stream releases its resources when cancelled', async () => {
  const { target, sockets } = browser();
  const access = { type: 'baseline', owner: false, grants: [{ resource: { kind: 'session', id: 'root' }, actions: ['session/page', 'session/prompt'] }] };
  const hooks = installRuntimeUiTransport({ ...frame, access }, target);
  const abort = new AbortController();
  const workspace = hooks.openStream('workspace/follow', { args: {} }, abort.signal)[Symbol.asyncIterator]();
  const next = workspace.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const id = sockets[0].sent[0].streamId;
  sockets[0].message({ type: 'item', streamId: id, value: { type: 'baseline', value: { items: [] } } });
  await new Promise(resolve => setImmediate(resolve)); abort.abort();
  await assert.rejects(next);
  assert.ok(sockets[0].sent.some((/** @type {any} */ item) => item.type === 'cancel' && item.streamId === id));
  hooks.dispose();
});

test('a scoped startup timeout fails visibly and cannot release a stale workspace', async () => {
  const { target, sockets } = browser();
  const access = { type: 'baseline', owner: false, grants: [{ resource: { kind: 'session', id: 'root' }, actions: ['session/page', 'session/prompt'] }] };
  /** @type {() => void} */ let deadline = () => {};
  const timerId = {};
  target.setTimeout = (/** @type {() => void} */ fn, /** @type {number} */ ms) => ms === 15_000 ? (deadline = fn, timerId) : setTimeout(fn, ms);
  target.clearTimeout = (/** @type {any} */ id) => { if (id !== timerId) clearTimeout(id); };
  const hooks = installRuntimeUiTransport({ ...frame, access }, target);
  let failureCount = 0;
  target.__EVIMED_SCOPED_STARTUP__.onFailure(() => { failureCount++; });
  const workspace = hooks.openStream('workspace/follow', { args: {} }, new AbortController().signal)[Symbol.asyncIterator]();
  const next = workspace.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  sockets[0].message({ type: 'item', streamId: sockets[0].sent[0].streamId, value: { type: 'baseline', value: { items: [] } } });
  await new Promise(resolve => setImmediate(resolve)); deadline();
  await assert.rejects(next, /Scoped session initialization failed/);
  assert.equal(failureCount, 1);
  assert.equal(target.__EVIMED_SCOPED_STARTUP__.release('root'), false);
  hooks.dispose();
});

test('carrier loss interrupts a held scoped workspace stream', async () => {
  const { target, sockets } = browser();
  const access = { type: 'baseline', owner: false, grants: [{ resource: { kind: 'session', id: 'root' }, actions: ['session/page', 'session/prompt'] }] };
  const hooks = installRuntimeUiTransport({ ...frame, access }, target);
  const workspace = hooks.openStream('workspace/follow', { args: {} }, new AbortController().signal)[Symbol.asyncIterator]();
  const next = workspace.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  sockets[0].message({ type: 'item', streamId: sockets[0].sent[0].streamId, value: { type: 'baseline', value: { items: [] } } });
  await new Promise(resolve => setImmediate(resolve)); sockets[0].close();
  await assert.rejects(next, (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'carrier');
  hooks.dispose();
});

test('a held workspace still obeys the shared receive queue bound', async () => {
  const { target, sockets } = browser();
  const access = { type: 'baseline', owner: false, grants: [{ resource: { kind: 'session', id: 'root' }, actions: ['session/page', 'session/prompt'] }] };
  const hooks = installRuntimeUiTransport({ ...frame, access }, target);
  const workspace = hooks.openStream('workspace/follow', { args: {} }, new AbortController().signal)[Symbol.asyncIterator]();
  const next = workspace.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const id = sockets[0].sent[0].streamId;
  sockets[0].message({ type: 'item', streamId: id, value: 0 });
  await new Promise(resolve => setImmediate(resolve));
  for (let n = 0; n < 140; n++) sockets[0].message({ type: 'item', streamId: id, value: n });
  await assert.rejects(next, (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'carrier');
  hooks.dispose();
});

test('carrier closure fails every active stream and the next generation can open one fresh carrier', async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const stream = hooks.openStream('$events', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const next = stream.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  sockets[0].close();
  await assert.rejects(next, (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'carrier');
  const fresh = hooks.openStream('$events', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const freshNext = fresh.next(); assert.equal(sockets.length, 2); sockets[1].open();
  await new Promise(resolve => setImmediate(resolve)); sockets[1].close();
  await assert.rejects(freshNext); hooks.dispose();
});

test('a recovering conversation follows its own fresh baseline and later deltas without replaying the prompt', async t => {
  const { target, sockets } = browser();
  const hooks = installRuntimeUiTransport(frame, target);
  t.after(() => hooks.dispose());
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const open = (/** @type {string} */ endpoint, /** @type {any} */ payload = {}, signal = new AbortController().signal) =>
    hooks.openStream(endpoint, payload, signal)[Symbol.asyncIterator]();
  const follow = (/** @type {string} */ sessionId, signal = new AbortController().signal) =>
    open('session/follow', { args: { request: { address: { kind: 'session', sessionId }, activate: true, assistantStream: true } } }, signal);
  const snapshot = (/** @type {string[]} */ chunks) => ({
    type: 'snapshot', cursor: -1, records: [], hasMore: false,
    assistantStream: { revision: chunks.length, activeAttempt: {
      attemptId: 'a', startedAfterSeq: -1, nextIndex: chunks.length,
      stream: chunks.map((text, index) => ({ index, chunk: { type: 'text-delta', text } })),
    } },
  });
  const ready = { type: 'ready', clientId: 'client', host: { home: '/workspace' } };
  const message = (/** @type {any} */ socket, /** @type {string} */ endpoint, /** @type {any} */ value) =>
    socket.message({ type: 'item', streamId: socket.sent.find((/** @type {any} */ row) => row.endpoint === endpoint).streamId, value });

  const events = open('$events');
  const conversation = follow('kept');
  const prompt = open('session/prompt', { args: { request: { sessionId: 'kept', requestId: 'original' } } });
  const initial = Promise.all([events.next(), conversation.next(), prompt.next()]);
  const first = sockets[0];
  first.open(); await tick();
  message(first, '$events', ready);
  message(first, 'session/follow', snapshot(['first ']));
  message(first, 'session/prompt', { accepted: true });
  await initial;
  const interrupted = Promise.all([events, conversation, prompt].map(stream => assert.rejects(stream.next(), /carrier closed/)));
  first.close(); await interrupted;

  // Gateway's read-only retry can start while the old Host generation is still present.
  const abandoned = new AbortController();
  const stale = follow('left', abandoned.signal);
  const staleRead = assert.rejects(stale.next(), /abort/i);
  const resumed = follow('kept');
  const baselineRead = resumed.next();
  await tick();
  assert.equal(sockets.length, 1, 'the journal must not spend its retry on the broken generation');
  abandoned.abort(); await staleRead;
  const failedEvents = open('$events');
  const refused = assert.rejects(failedEvents.next(), /carrier closed/);
  sockets[1].close(); await refused;
  const freshEvents = open('$events');
  const opening = freshEvents.next();
  const last = sockets[2]; last.open(); await tick();
  assert.deepEqual(last.sent.map((/** @type {any} */ row) => row.endpoint), ['$events']);
  message(last, '$events', ready); await opening;
  const closedEvents = assert.rejects(freshEvents.next(), /disposed/);
  await tick();
  const read = last.sent.find((/** @type {any} */ row) => row.endpoint === 'session/follow');
  assert.equal(read.payload.args.request.address.sessionId, 'kept');
  const baseline = snapshot(['first ', 'missed ']);
  message(last, 'session/follow', baseline);
  assert.deepEqual((await baselineRead).value, baseline);
  const delta = { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a', revision: 3, index: 2, chunk: { type: 'text-delta', text: 'next' } } };
  const next = resumed.next(); message(last, 'session/follow', delta);
  assert.deepEqual((await next).value, delta);
  assert.deepEqual(last.sent.map((/** @type {any} */ row) => row.endpoint), ['$events', 'session/follow']);
  await resumed.return(); hooks.dispose(); await closedEvents;
});

test('waiting journals leave room for the Host generation and are released on frame disposal', async () => {
  const { target, sockets } = browser();
  const hooks = installRuntimeUiTransport(frame, target);
  const open = (/** @type {string} */ name) => hooks.openStream(name, {}, new AbortController().signal);
  const events = open('$events');
  const ready = events.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  sockets[0].message({ type: 'item', streamId: sockets[0].sent[0].streamId,
    value: { type: 'ready', clientId: 'client', host: { home: '/workspace' } } });
  await ready;
  const closed = assert.rejects(events.next(), /carrier closed/); sockets[0].close(); await closed;
  const waiting = Array.from({ length: 127 }, () => assert.rejects(open('session/follow').next(), /disposed/));
  await assert.rejects(open('workspace/follow').next(), /stream capacity/);
  const replacement = assert.rejects(open('$events').next(), /disposed|carrier closed/);
  assert.equal(sockets.length, 2);
  hooks.dispose();
  await Promise.all([...waiting, replacement]);
});

test('a slow reader cannot buffer unbounded stream items', async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const stream = hooks.openStream('$events', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const next = stream.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const id = sockets[0].sent[0].streamId;
  sockets[0].message({ type: 'item', streamId: id, value: 0 }); await next;
  for (let index = 0; index < 300; index++) sockets[0].message({ type: 'item', streamId: id, value: index });
  await assert.rejects(stream.next(), (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'carrier'); hooks.dispose();
});

test('ending the event generation closes its carrier and fails sibling streams', async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const events = hooks.openStream('$events', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const sibling = hooks.openStream('workspace/follow', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const eventNext = events.next(); const siblingNext = sibling.next();
  sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  sockets[0].message({ type: 'end', streamId: sockets[0].sent[0].streamId });
  assert.equal((await eventNext).done, true);
  assert.equal(sockets[0].readyState, 3);
  await assert.rejects(siblingNext, (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'carrier');
  hooks.dispose();
});

test('only the native HMR EventSource URL is rebased and native class semantics survive', () => {
  const { target } = browser();
  class NativeEventSource {
    static CLOSED = 2;
    constructor(/** @type {any} */ url, /** @type {any} */ options) { this.url = url; this.options = options; }
  }
  target.EventSource = NativeEventSource; installRuntimeUiTransport(frame, target);
  const events = new target.EventSource('/plugins/events', { withCredentials: true });
  assert.equal(events.url, 'https://app.example:8443/__evimed/f/frame-a/plugins/events');
  assert.deepEqual(events.options, { withCredentials: true });
  assert.ok(events instanceof NativeEventSource); assert.equal(target.EventSource.CLOSED, 2);
  assert.equal(new target.EventSource('https://other.example/plugins/events').url, 'https://other.example/plugins/events');
  assert.equal(new target.EventSource('/other/events').url, '/other/events');
});

test('malformed frames fail with carrier markers and aborted event streams end their generation', async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const controller = new AbortController();
  const events = hooks.openStream('$events', {}, controller.signal)[Symbol.asyncIterator]();
  const next = events.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  sockets[0].dispatchEvent(new MessageEvent('message', { data: '{broken' }));
  await assert.rejects(next, (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'carrier');
  const generation = hooks.openStream('$events', {}, controller.signal)[Symbol.asyncIterator]();
  const nextGeneration = generation.next(); sockets[1].open(); await new Promise(resolve => setImmediate(resolve));
  controller.abort(); await assert.rejects(nextGeneration); assert.equal(sockets[1].readyState, 3);
  hooks.dispose();
});

test('aborting an event generation while connecting releases its candidate carrier', async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const abort = new AbortController();
  const events = hooks.openStream('$events', {}, abort.signal)[Symbol.asyncIterator]();
  const next = events.next(); abort.abort(); await assert.rejects(next);
  assert.equal(sockets[0].readyState, 3);
  const fresh = hooks.openStream('$events', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const nextFresh = fresh.next(); assert.equal(sockets.length, 2); sockets[1].open();
  await new Promise(resolve => setImmediate(resolve)); sockets[1].close(); await assert.rejects(nextFresh);
  hooks.dispose();
});

test('native wire corruption rejects extra keys, empty identities and non-record failure details', { timeout: 1000 }, async () => {
  const corruptions = [
    { type: 'item', streamId: '', value: 1 },
    { type: 'item', streamId: 'unknown', value: 1, extra: true },
    { type: 'end', streamId: 'unknown', value: 1 },
    { type: 'error', streamId: 'unknown', error: { code: 'gateway/denied', message: 'Denied', details: [] } },
    { type: 'error', streamId: 'unknown', error: { code: 'gateway/denied', message: 'Denied', details: {}, extra: true } },
  ];
  for (const corruption of corruptions) {
    const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
    const stream = hooks.openStream('$events', {}, new AbortController().signal)[Symbol.asyncIterator]();
    const next = stream.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
    sockets[0].message(corruption);
    await assert.rejects(next, (/** @type {any} */ error) => error.dshRemoteStreamFailure?.kind === 'carrier');
    hooks.dispose();
  }
});


test('a 17 MiB UTF-8 session follow snapshot and subsequent small streams share the serialized carrier', { timeout: 3000 }, async () => {
  const { target, sockets } = browser();
  const install = vm.runInNewContext(`(${installRuntimeUiTransport.toString()})`, { URL, Error, Map, Set, Promise, Object, JSON, TextEncoder });
  const hooks = install(frame, target);
  const follow = hooks.openStream('session/follow', { args: { sessionId: 'large-session', limit: 500, minTurns: 2 } }, new AbortController().signal)[Symbol.asyncIterator]();
  const pending = follow.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const socket = sockets[0];
  const snapshot = { type: 'snapshot', records: Array.from({ length: 2900 }, (_, index) => ({ id: `record-${index}`, content: '研'.repeat(2050) })) };
  const response = { type: 'item', streamId: socket.sent[0].streamId, value: snapshot };
  assert.ok(Buffer.byteLength(JSON.stringify(response)) > 17 * 1024 * 1024);
  socket.message(response);
  assert.equal(JSON.stringify((await pending).value), JSON.stringify(snapshot));
  socket.message({ type: 'item', streamId: response.streamId, value: { type: 'update', sequence: 1 } });
  assert.equal(JSON.stringify((await follow.next()).value), JSON.stringify({ type: 'update', sequence: 1 }));
  socket.message({ type: 'end', streamId: response.streamId });
  assert.equal((await follow.next()).done, true);
  const small = hooks.openStream('workspace/follow', { args: {} }, new AbortController().signal)[Symbol.asyncIterator]();
  const next = small.next(); await new Promise(resolve => setImmediate(resolve));
  socket.message({ type: 'item', streamId: socket.sent.at(-1).streamId, value: 'still connected' });
  assert.equal((await next).value, 'still connected');
  assert.equal(sockets.length, 1); assert.equal(socket.readyState, 1);
  await small.return(); hooks.dispose();
});

test('receive limits count UTF-8 bytes and name an oversized frame', { timeout: 3000 }, async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const stream = hooks.openStream('session/follow', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const pending = stream.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const response = { type: 'item', streamId: sockets[0].sent[0].streamId, value: '研'.repeat(Math.ceil(frame.muxResponseMaxBytes / 3)) };
  assert.ok(JSON.stringify(response).length < frame.muxResponseMaxBytes);
  assert.ok(Buffer.byteLength(JSON.stringify(response)) > frame.muxResponseMaxBytes);
  sockets[0].message(response);
  await assert.rejects(pending, /Runtime carrier frame limit/);
  assert.equal(sockets[0].readyState, 3); hooks.dispose();
});

test('outbound requests retain their 2 MiB bound in UTF-8 bytes', { timeout: 3000 }, async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const request = { content: '研'.repeat(800_000) };
  assert.ok(JSON.stringify(request).length < 2 * 1024 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(request)) > 2 * 1024 * 1024);
  const stream = hooks.openStream('session/prompt', request, new AbortController().signal)[Symbol.asyncIterator]();
  const pending = stream.next();
  const rejected = assert.rejects(pending, /Runtime carrier send limit/);
  sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  // Terminate the old implementation so its missing send rejection fails without a hanging test.
  if (sockets[0].sent.length) sockets[0].close();
  await rejected;
  assert.equal(sockets[0].sent.length, 0); hooks.dispose();
});

test('receive queues share a finite byte budget across sibling streams', { timeout: 3000 }, async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const streams = ['session/follow', 'workspace/follow'].map(endpoint => hooks.openStream(endpoint, {}, new AbortController().signal)[Symbol.asyncIterator]());
  const pending = streams.map(stream => stream.next()); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const socket = sockets[0]; const ids = socket.sent.map((/** @type {any} */ item) => item.streamId);
  ids.forEach((/** @type {string} */ streamId) => socket.message({ type: 'item', streamId, value: 0 })); await Promise.all(pending);
  // Each slow reader stays below its own byte and item limits; together they exceed 32 MiB.
  const value = '研'.repeat(1024 * 1024 / 3 | 0);
  for (let index = 0; index < 33; index++) socket.message({ type: 'item', streamId: ids[index % 2], value });
  assert.equal(socket.readyState, 3, 'aggregate queued bytes must close the carrier');
  for (const stream of streams) await assert.rejects(stream.next(), /Runtime stream receive limit/);
  hooks.dispose();
});

test('releasing a slow stream returns its receive budget to sibling streams', { timeout: 3000 }, async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const follow = hooks.openStream('session/follow', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const pending = follow.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const socket = sockets[0]; const id = socket.sent[0].streamId;
  socket.message({ type: 'item', streamId: id, value: 0 }); await pending;
  socket.message({ type: 'item', streamId: id, value: '研'.repeat(6 * 1024 * 1024) });
  assert.equal(socket.readyState, 1, 'the queued response fits the receive budget');
  await follow.return();
  const sibling = hooks.openStream('session/follow', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const next = sibling.next(); await new Promise(resolve => setImmediate(resolve));
  socket.message({ type: 'item', streamId: socket.sent.at(-1).streamId, value: '研'.repeat(6 * 1024 * 1024) });
  assert.equal((await next).value.length, 6 * 1024 * 1024);
  assert.equal(sockets.length, 1); assert.equal(socket.readyState, 1);
  await sibling.return(); hooks.dispose();
});


test('a response at the shared UTF-8 byte ceiling is accepted exactly', async () => {
  const { target, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const stream = hooks.openStream('session/follow', {}, new AbortController().signal)[Symbol.asyncIterator]();
  const pending = stream.next(); sockets[0].open(); await new Promise(resolve => setImmediate(resolve));
  const response = { type: 'item', streamId: sockets[0].sent[0].streamId, value: '' };
  const remaining = frame.muxResponseMaxBytes - Buffer.byteLength(JSON.stringify(response));
  response.value = '研'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
  assert.equal(Buffer.byteLength(JSON.stringify(response)), frame.muxResponseMaxBytes);
  sockets[0].message(response);
  assert.equal((await pending).value, response.value);
  assert.equal(sockets[0].readyState, 1);
  await stream.return(); hooks.dispose();
});

test('a staged immutable revision travels only on its actual submitted prompt, with HTTP and mux parity', async () => {
  const { target, calls, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const referenceId = `rr_${'a'.repeat(64)}`;
  const request = { sessionId: 'session-a', requestId: 'request-a', content: [{ type: 'text', text: 'Revise selected result:\nUse shorter paragraphs.' }] };
  target.__EVIMED_RESULT_REVISION__.stage({ sessionId: 'session-a', referenceId, draft: 'Revise selected result:\n' });
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { method: 'POST', body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request } } }) });
  assert.deepEqual(JSON.parse(calls[0][1].body).payload.args.request.evimedResultRevision, { referenceId });
  assert.equal(Reflect.get(request, 'evimedResultRevision'), undefined, 'upstream caller input remains unchanged');
  const stream = hooks.openStream('session/prompt', { args: { request } }, new AbortController().signal)[Symbol.asyncIterator]();
  const pending = stream.next(); sockets[0].open(); await settleTransport();
  const open = sockets[0].sent[0]; assert.deepEqual(open.payload.args.request.evimedResultRevision, { referenceId }, 'retry of the same owned request retains its reference');
  sockets[0].message({ type: 'end', streamId: open.streamId }); await pending;
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request: { ...request, requestId: 'request-b' } } } }) });
  assert.equal(JSON.parse(calls[1][1].body).payload.args.request.evimedResultRevision, undefined, 'the next request never reuses consumed selection');
  hooks.dispose();
});

test('draft replacement, another session, cancellation and navigation clearing cannot retarget a staged revision', async () => {
  const { target, calls } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const stage = () => target.__EVIMED_RESULT_REVISION__.stage({ sessionId: 'session-a', referenceId: `rr_${'b'.repeat(64)}`, draft: 'Frozen selection:\n' });
  const submit = async (/** @type {string} */ sessionId, /** @type {string} */ text) => hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request: { sessionId, requestId: Math.random().toString(), content: [{ type: 'text', text }] } } } }) });
  stage(); await submit('session-a', 'Unrelated replacement');
  stage(); await submit('session-b', 'Frozen selection:\nInstruction');
  stage(); await hooks.fetch(new URL('https://app.example:8443/api/remote/session/cancel'), {}); await submit('session-a', 'Frozen selection:\nInstruction');
  stage(); target.__EVIMED_RESULT_REVISION__.clear(); await submit('session-a', 'Frozen selection:\nInstruction');
  for (const call of calls.filter(call => typeof call[1]?.body === 'string')) assert.equal(JSON.parse(call[1].body).payload.args.request.evimedResultRevision, undefined);
  assert.throws(() => target.__EVIMED_RESULT_REVISION__.stage({ sessionId: 'session-a', referenceId: 'forged', draft: 'x' }), /Invalid result/);
  hooks.dispose();
});
function settleTransport() { return new Promise(resolve => setImmediate(resolve)); }

test('a research object remains hidden metadata on the exact native request over HTTP and mux', async () => {
  const { target, calls, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const reference = { studyId: 'std_a', kind: 'population', objectId: 'pop_a', version: 2, resultId: 'res_a' };
  const request = { sessionId: 'session-a', requestId: 'request-a', content: [{ type: 'text', text: 'Compare saved population versions.' }] };
  target.__EVIMED_VCR_SELECTION__.stage({ sessionId: 'session-a', reference, draft: 'Compare saved population versions.' });
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request } } }) });
  assert.deepEqual(JSON.parse(calls[0][1].body).payload.args.request.evimedVcrReference, reference);
  assert.equal(request.content[0].text, 'Compare saved population versions.');
  const stream = hooks.openStream('session/prompt', { args: { request } }, new AbortController().signal)[Symbol.asyncIterator]();
  const pending = stream.next(); sockets[0].open(); await settleTransport();
  const open = sockets[0].sent[0]; assert.deepEqual(open.payload.args.request.evimedVcrReference, reference);
  sockets[0].message({ type: 'end', streamId: open.streamId }); await pending;
  target.__EVIMED_VCR_SELECTION__.stage({ sessionId: 'session-a', reference, draft: 'Selected version' });
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request: { ...request, requestId: 'other', content: [{ type: 'text', text: 'Unrelated message' }] } } } }) });
  assert.deepEqual(JSON.parse(calls[1][1].body).payload.args.request.evimedVcrReference, reference, 'the explicit selection is context even when the researcher rewrites the whole instruction');
  hooks.dispose();
});


test('ordinary edits preserve exact selected versions without interpreting the new instruction', async () => {
  const selection = { studyId: 'std_a', kind: 'population', objectId: 'pop_a', version: 2, resultId: 'res_a', compareTo: { objectId: 'pop_b', version: 1, resultId: 'res_b' } };
  for (const text of ['Please focus on inclusion criteria. Compare saved versions.', 'Compare their inclusion criteria and explain unknown fields.', 'Do not compare or run anything; explain the first selected population.']) {
    const { target, calls, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
    target.__EVIMED_VCR_SELECTION__.stage({ sessionId: 'session-a', reference: selection, draft: 'Compare saved versions.' });
    const request = { sessionId: 'session-a', requestId: 'edited', content: [{ type: 'text', text }] };
    await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request } } }) });
    const forwarded = JSON.parse(calls[0][1].body).payload.args.request;
    assert.equal(forwarded.content[0].text, text);
    assert.deepEqual(forwarded.evimedVcrReference, selection);
    const stream = hooks.openStream('session/prompt', { args: { request } }, new AbortController().signal)[Symbol.asyncIterator]();
    const pending = stream.next(); sockets[0].open(); await settleTransport();
    const open = sockets[0].sent[0]; assert.deepEqual(open.payload.args.request.evimedVcrReference, selection);
    sockets[0].message({ type: 'end', streamId: open.streamId }); await pending;
    hooks.dispose();
  }
});

test('explicit selection clear, cancel and other-session isolation remove selected context', async () => {
  const { target, calls } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const reference = { kind: 'model', objectId: 'model_a', version: '1.0.0' };
  const stage = () => target.__EVIMED_VCR_SELECTION__.stage({ sessionId: 'session-a', reference, draft: 'Use this model.' });
  const submit = (/** @type {string} */ sessionId) => hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request: { sessionId, requestId: Math.random().toString(), content: [{ type: 'text', text: 'Edited request' }] } } } }) });
  stage(); target.__EVIMED_VCR_SELECTION__.clear(); await submit('session-a');
  stage(); await hooks.fetch(new URL('https://app.example:8443/api/remote/session/cancel'), {}); await submit('session-a');
  stage(); await submit('session-b');
  for (const call of calls.filter(row => typeof row[1]?.body === 'string')) assert.equal(JSON.parse(call[1].body).payload.args.request.evimedVcrReference, undefined);
  hooks.dispose();
});

test('whole-file optional context uses the native words with no required draft prefix', async () => {
  const { target, calls } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const referenceId = `rr_${'c'.repeat(64)}`;
  target.__EVIMED_RESULT_REVISION__.stage({ sessionId: 'session-a', referenceId, draft: '' });
  const request = { sessionId: 'session-a', requestId: 'request-a', content: [{ type: 'text', text: 'Make the second paragraph clearer.' }] };
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { method: 'POST', body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request } } }) });
  const forwarded = JSON.parse(calls[0][1].body).payload.args.request;
  assert.deepEqual(forwarded.evimedResultRevision, { referenceId }); assert.deepEqual(forwarded.content, request.content);
  hooks.dispose();
});

test('a GEO context and artifact revision coexist only on the matching request, and retries retain both', async () => {
  const { target, calls, sockets } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const referenceId = `gpc_${'b'.repeat(64)}`, revisionId = `rr_${'a'.repeat(64)}`;
  target.__EVIMED_GEO_PLAN__.stage({ sessionId: 's', referenceId, draft: 'Selected plan: ' });
  target.__EVIMED_RESULT_REVISION__.stage({ sessionId: 's', referenceId: revisionId, draft: 'Selected plan: ' });
  const request = { sessionId:'s',requestId:'r',content:[{type:'text',text:'Selected plan: revise this file'}] };
  const body = JSON.stringify({type:'client-request',method:'session/prompt',payload:{args:{request}}});
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'),{method:'POST',body});
  const sent = JSON.parse(calls[0][1].body).payload.args.request;
  assert.deepEqual(sent.geoPlanContext,{referenceId}); assert.deepEqual(sent.evimedResultRevision,{referenceId:revisionId});
  const stream = hooks.openStream('session/prompt',{args:{request}},new AbortController().signal)[Symbol.asyncIterator]();
  const pending = stream.next(); sockets[0].open(); await settleTransport();
  assert.deepEqual(sockets[0].sent[0].payload.args.request.geoPlanContext,{referenceId});
  sockets[0].message({type:'end',streamId:sockets[0].sent[0].streamId}); await pending;
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'),{method:'POST',body:body.replace('"r"','"next"')});
  assert.equal(JSON.parse(calls[1][1].body).payload.args.request.geoPlanContext,undefined);
  target.__EVIMED_GEO_PLAN__.stage({sessionId:'s',referenceId,draft:'Selected plan: '});
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'),{method:'POST',body:body.replace('Selected plan: revise this file','An unrelated draft')});
  assert.deepEqual(JSON.parse(calls[2][1].body).payload.args.request.geoPlanContext,{referenceId},'editing the native draft retains the explicitly selected input');
  hooks.dispose();
});

test('GEO selection survives normal draft edits but clears on cancellation, explicit removal and another session', async () => {
  const { target, calls } = browser(); const hooks = installRuntimeUiTransport(frame, target);
  const referenceId = `gpc_${'c'.repeat(64)}`;
  const stage = () => target.__EVIMED_GEO_PLAN__.stage({ sessionId: 's', referenceId, draft: 'Use the selected plan.' });
  let requestIndex = 0;
  const submit = async (/** @type {string} */ text, sessionId = 's') => {
    await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { method: 'POST', body: JSON.stringify({ type: 'client-request', method: 'session/prompt', payload: { args: { request: { sessionId, requestId: `edited-${requestIndex++}`, content: [{ type: 'text', text }] } } } }) });
    return JSON.parse(calls.at(-1)[1].body).payload.args.request;
  };
  for (const text of ['Please focus on adults. Use the selected plan.', 'Use the selected evidence to compare options.']) {
    stage(); const sent = await submit(text);
    assert.deepEqual(sent.geoPlanContext, { referenceId }); assert.equal(sent.content[0].text, text);
    assert.equal((await submit(text)).geoPlanContext, undefined, 'the next request cannot reuse a consumed selection');
  }
  stage(); target.__EVIMED_GEO_PLAN__.clear(); assert.equal((await submit('Use the selected plan.')).geoPlanContext, undefined);
  stage(); await hooks.fetch(new URL('https://app.example:8443/api/remote/session/cancel'), {});
  assert.equal((await submit('Use the selected plan.')).geoPlanContext, undefined);
  stage(); assert.equal((await submit('Use the selected plan.', 'other')).geoPlanContext, undefined);
  assert.equal((await submit('Use the selected plan.')).geoPlanContext, undefined);
  hooks.dispose();
});

test('native Date display uses Shanghai by default, honours an explicit zone and leaves UTC storage alone', () => {
  /** @type {{result?: {displayed: string, inherited: string, midnight: string, explicit: string, stored: string}}} */
  const sandbox = {};
  vm.runInNewContext(`globalThis.target = { Date, Math };
    (${installRuntimeUiPolyfills.toString()})(target);
    (${installRuntimeUiPolyfills.toString()})(target, 'Asia/Shanghai');
    const at = new target.Date('2026-11-21T01:23:00.000Z');
    globalThis.result = {
      displayed: at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }),
      inherited: at.toLocaleTimeString('zh-CN', Object.create({ hour: '2-digit', minute: '2-digit', hour12: false })),
      midnight: new target.Date('2026-01-01T17:01:00+01:00').toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
      explicit: at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }),
      stored: at.toISOString(),
    };`, sandbox);
  assert.ok(sandbox.result);
  assert.equal(sandbox.result.displayed, '09:23');
  assert.equal(sandbox.result.explicit, '01:23');
  assert.equal(sandbox.result.inherited, '09:23');
  assert.match(sandbox.result.midnight, /01\/02.*00:01/);
  assert.equal(sandbox.result.stored, '2026-11-21T01:23:00.000Z');
});

test('serialized frame bootstrap supplies secure UUIDs on HTTP LAN', () => {
  /** @type {any} */ const target = { Math: Object.create(Math), crypto: { getRandomValues(/** @type {Uint8Array} */ bytes) { bytes.fill(0xab); return bytes; } } };
  vm.runInNewContext(`(${installRuntimeUiPolyfills.toString()})(target);`, { target });
  assert.equal(target.crypto.randomUUID(), 'abababab-abab-4bab-abab-abababababab');
  /** @type {any} */ const noRandomness = { Math: Object.create(Math), crypto: {} };
  installRuntimeUiPolyfills(noRandomness);
  assert.equal(noRandomness.crypto.randomUUID, undefined);
});

test('Math.sumPrecise is supplied to the PDF viewer, in the page and in its worker source, and to nothing else', async () => {
  // Without it the kernel's pdf.js draws every CJK font with a substitute (live, Chromium 145, 2026-11-05).
  const math = Object.create(Math);
  const target = { Math: math, Blob };
  installRuntimeUiPolyfills(target);
  assert.equal(math.sumPrecise([1, 2, 3.5]), 6.5);
  assert.equal(math.sumPrecise([]), 0);
  const worker = await new target.Blob(['/* pdfjsVersion = 6.3.289 */ Math.sumPrecise(widths)']).text();
  assert.match(worker, /^if\(typeof Math\.sumPrecise!=="function"\)/);
  assert.match(worker, /Math\.sumPrecise\(widths\)$/);
  assert.equal(await new target.Blob(['plain text with pdfjsVersion only']).text(), 'plain text with pdfjsVersion only');
  assert.equal(await new target.Blob(['unrelated Math.sumPrecise()']).text(), 'unrelated Math.sumPrecise()');
  // A browser that has it keeps its own, and installing twice wraps nothing twice.
  const own = () => 42;
  const native = { Math: { sumPrecise: own }, Blob };
  installRuntimeUiPolyfills(native);
  installRuntimeUiPolyfills(native);
  assert.equal(native.Math.sumPrecise, own);
  assert.equal(await new native.Blob(['pdfjsVersion Math.sumPrecise']).text().then((t) => (t.match(/typeof Math/g) ?? []).length), 1);
});

test('a surviving paste range accompanies the native HTTP prompt and keeps its text intact', async () => {
  const { target, calls } = browser();
  const listeners = new Map();
  target.addEventListener = (/** @type {string} */ type, /** @type {any} */ fn) => listeners.set(type, fn);
  target.removeEventListener = (/** @type {string} */ type) => listeners.delete(type);
  const hooks = installRuntimeUiTransport({ ...frame, sourceEnvelope: true }, target);
  const node = { tagName: 'TEXTAREA', value: 'Review: ', selectionStart: 8, selectionEnd: 8 };
  listeners.get('beforeinput')({ target: node, isTrusted: true, inputType: 'insertFromPaste' });
  node.value += 'sample record';
  listeners.get('input')({ target: node });
  const content = [{ type: 'text', text: node.value }];
  node.value = ''; // A controlled composer resets the textarea after submission.
  const body = { type: 'client-request', method: 'session/prompt', payload: { args: { request: { sessionId: 's', content } } } };
  await hooks.fetch(new URL('https://app.example:8443/api/remote/session/prompt'), { method: 'POST', body: JSON.stringify(body) });
  const request = JSON.parse(calls[0][1].body).payload.args.request;
  assert.deepEqual(request.content, content);
  assert.deepEqual(request.evimedPasteRanges, [{ part: 0, spans: [[8, 21]] }]);
  hooks.dispose();
});
