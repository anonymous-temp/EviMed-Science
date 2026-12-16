import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer, request as requestHttp } from "node:http";
import { connect as connectSocket } from "node:net";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket, { WebSocketServer } from "ws";
import { allowanceRefusalSentence } from "@evimed/domain";
import { FRAME_VOCABULARY } from "@evimed/harness-port/runtime-ui-frame";
import { HttpError } from "../src/security.mjs";
import { PluginService } from '../src/pluginService.mjs';
import { ConversationSourceDeletionService } from '../src/conversationSourceDeletionService.mjs';
import { AgentRunStore } from "../src/agentRuns.mjs";
import { loadConfig } from "../src/config.mjs";
import { MODEL_REASONING_EFFORTS } from "../src/modelReasoningPolicy.mjs";
import { RuntimeManager } from "../src/runtimeManager.mjs";
import { GeoNativeFramePolicy, createGeoFrameResolver } from "../src/geoNativeFramePolicy.mjs";
import { createRuntimeUiServer } from "../src/runtimeUiServer.mjs";
import { issueRuntimeUiFrame, renewRuntimeUiFrame } from "../src/runtimeUiFrames.mjs";
import { InMemoryStore, PostgresStore } from "../src/store.mjs";
import { isDeniedRuntimeUiMethod, RUNTIME_UI_DENIED_METHODS, RUNTIME_UI_DENIED_NAMESPACES, RUNTIME_UI_READABLE_SETTINGS, RUNTIME_UI_SETTINGS_READ, runtimeUiSettingsAnswer } from "@evimed/domain";
import { CHAT_PRESENTATION } from "../src/dshProfilePatch.mjs";

const UI_ORIGIN = "https://science.example:8443";
const SHELL_ORIGIN = "https://science.example";

/** Wait for a condition that takes seconds (a recheck runs once a second), failing instead of spinning past the test. */
async function within(milliseconds, predicate, message) {
  const deadline = Date.now() + milliseconds;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, message);
    await delay(50);
  }
}

async function eventually(predicate) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.ok(predicate(), "condition did not become true within 500ms");
}

async function fixture(t, overrides = {}, muxOptions = {}, { authorizePrompt = null, preparePrompt = null, recordPromptActor = null, recordPromptAttendance = null, agentRuns = null, audit = undefined, managedBrowser = null, balanceGate = null, recordUploadAttempt = null, recordUploadSuccess = null, recordUploadOwnership = null, noteFileRead = null, beforeDataCleanup = null, shared = null, sourceDeletion = null } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "evimed-ui-policy-"));
  const peers = new Set(), clients = new Set();
  let upstream, wss, ui;
  t.after(async () => {
    const errors = [];
    const attempt = async operation => { try { await operation(); } catch (error) { errors.push(error); } };
    if (beforeDataCleanup) await attempt(beforeDataCleanup);
    for (const client of clients) await attempt(() => client.terminate());
    for (const peer of peers) await attempt(() => peer.terminate());
    if (ui) await attempt(() => ui.close());
    if (wss) await attempt(() => new Promise(resolve => wss.close(resolve)));
    if (upstream?.listening) await attempt(() => new Promise(resolve => upstream.close(resolve)));
    await attempt(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Runtime UI fixture cleanup failed");
  });
  const config = loadConfig({
    dataDir, devAuth: true, runtimeMode: "mock", runtimeUiProxyEnabled: true,
    runtimeUiPublicOrigin: UI_ORIGIN, publicUrl: SHELL_ORIGIN, ...overrides,
  });
  const store = new InMemoryStore(config);
  const user = await store.devUser();
  let cookie;
  const req = { headers: {}, socket: {} };
  const res = { getHeader() { return undefined; }, setHeader(_name, value) { cookie = String(value).split(";")[0]; } };
  const session = await store.createSession(user, req, res);
  const loginCookie = cookie;
  if (shared) await store.createUser('geo-owner', 'local-fixture-password', 'Owner');
  const owner = shared ? await store.userById('geo-owner') : user;
  const project = await store.requireProject(owner, 'default');
  const delegation = shared ? { kind: 'geo', actorId: user.id, ownerId: owner.id, controlProjectId: project.id, geoProjectId: 'geo-shared', rootSessionId: 'shared-root',
    actorCreatedAt: '2026-01-01', ownerCreatedAt: '2026-01-01', projectCreatedAt: '2026-01-01', geoCreatedAt: '2026-01-01', membershipEpoch: 'a'.repeat(64) } : null;
  const frame = issueRuntimeUiFrame({ config, req: { headers: { cookie } }, user, session, project, delegation });
  cookie += `; ${frame.cookie.split(";")[0]}`;
  const received = [];
  const handshakes = [];
  upstream = createServer();
  wss = new WebSocketServer({ server: upstream });
  wss.on("connection", (peer, request) => {
    peers.add(peer);
    handshakes.push(request.headers);
    peer.on("close", () => peers.delete(peer));
    peer.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      received.push(frame);
      if (frame.type === "open") {
        peer.send(JSON.stringify({ type: "item", streamId: frame.streamId, value: { reached: frame.endpoint } }));
        // A prompt is controlled explicitly by each test; cancellation is a
        // short RPC whose acknowledgement ends immediately in the real kernel.
        if(frame.endpoint==='session/cancel') peer.send(JSON.stringify({type:'end',streamId:frame.streamId}));
      }
      else if (frame.type === "cancel") peer.send(JSON.stringify({ type: "end", streamId: frame.streamId }));
    });
  });
  const socketPath = process.platform === "win32"
    ? `\\\\.\\pipe\\${path.basename(dataDir)}-mux` : path.join(dataDir, "mux.sock");
  await new Promise((resolve) => upstream.listen(socketPath, resolve));
  const manager = new RuntimeManager(config);
  const proxyUpgrade = manager.proxyUpgrade.bind(manager);
  manager.proxyUpgrade = (req, socket, head, project, suffix, policy) =>
    proxyUpgrade(req, socket, head, project, suffix, { ...policy, ...muxOptions });
  const started = [];
  manager.start = async (project) => {
    started.push(project.id);
    return { url: "http://kernel.local", socketPath, cookie: "kernel_auth=internal-only" };
  };
  manager.proxy = async (_req, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"ok":true}');
  };
  const resolveDelegatedFrame = shared ? async (actor, principal, options = undefined) => {
    shared.resolutions?.push(options ?? null);
    if (!shared.allowed || actor.id !== user.id || JSON.stringify(principal) !== JSON.stringify(delegation)) throw new HttpError(403, 'geo_member_forbidden', 'Membership changed');
    return { project, principal };
  } : null;
  if (shared) { manager.subagentCatalogue = async () => shared.children ?? []; manager.runtimeGeneration = () => 'generation'; }
  ui = createRuntimeUiServer({ config, store, runtimeManager: manager, sourceDeletion, authorizePrompt, preparePrompt, recordPromptActor, recordPromptAttendance, agentRuns, audit, managedBrowser, balanceGate, recordUploadAttempt, recordUploadSuccess, recordUploadOwnership, noteFileRead,
    resolveDelegatedFrame,
    createDelegatedPolicy: shared ? async identity => new GeoNativeFramePolicy({ ...identity, config, runtimeManager: manager,
      authority: { withFrame: async (actor, claims, operation) => {
        await shared.beforeAuthority?.();
        const resolved = await resolveDelegatedFrame(actor, claims);
        shared.locked = true;
        try { return await operation(resolved); } finally { shared.locked = false; }
      } },
      acceptInput: async (actor, owned, _principal, request) => {
        assert.equal(shared.locked, true, 'shared attribution belongs to admitted operation');
        shared.inputs.push({ actor: actor.id, owner: owned.userId, sessionId: request.sessionId, requestId: request.requestId });
      },
    }) : null,
  });
  const address = await ui.listen(0, "127.0.0.1");
  const origin = `http://127.0.0.1:${address.port}`;
  const base = `${origin}${frame.prefix.slice(0, -1)}`;
  function connect(headers = {}, suffix = "/api/remote.mux", options = {}) {
    const target = suffix.startsWith("/__evimed/") ? `${origin}${suffix}` : `${base}${suffix}`;
    const ws = new WebSocket(target.replace("http", "ws"), {
      ...options,
      headers: { Cookie: cookie, Origin: UI_ORIGIN, ...headers },
    });
    clients.add(ws);
    const messages = [];
    const waiters = [];
    ws.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      if (waiters.length) waiters.shift()(frame);
      else messages.push(frame);
    });
    ws.on("error", () => {});
    return {
      ws,
      opened: new Promise((resolve, reject) => {
        ws.once("open", () => resolve(101));
        ws.once("unexpected-response", (_request, response) => { response.resume(); resolve(response.statusCode); ws.terminate(); });
        ws.once("error", reject);
      }),
      next: () => messages.length ? Promise.resolve(messages.shift()) : new Promise((resolve) => waiters.push(resolve)),
      send: (frame) => ws.send(JSON.stringify(frame)),
    };
  }
  return { config, store, user, owner, project, session, cookie, loginCookie, frame, origin, received, peers, handshakes, connect, base, dataDir, started, ui, manager, upstream, socketPath };
}

const open = (streamId, endpoint, args = {}) => ({ type: "open", streamId, endpoint, payload: { args } });

test('signed shared native HTTP keeps owner workspace and actor admission while projecting unrelated sessions', { timeout: 10000 }, async t => {
  const shared = { allowed: true, inputs: [], locked: false };
  const f = await fixture(t, {}, {}, { shared });
  const reached = [];
  f.manager.proxy = RuntimeManager.prototype.proxy.bind(f.manager);
  f.upstream.on('request', (req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('private owner event'); return; }
    const parts = []; req.on('data', part => parts.push(part));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(parts).toString()); reached.push(body.method);
      assert.equal(shared.locked, true);
      const value = body.method === 'session/list' ? { items: [{ sessionId: 'shared-root', agentAvailable: true, updatedAt: 1, running: false, blank: false }, { sessionId: 'private-owner', agentAvailable: true, updatedAt: 1, running: false, blank: false }] } : { accepted: true };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value } }));
    });
  });
  const rpc = (method, args) => fetch(`${f.base}/api/${method}`, { method: 'POST', headers: { cookie: f.cookie, Origin: UI_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: `rpc-${reached.length}`, method, payload: { args } }) });
  const list = await rpc('session/list', { _request: {} });
  assert.equal(list.status, 200); assert.deepEqual((await list.json()).result.value.items.map(item => item.sessionId), ['shared-root']);
  for (const [method, args] of [['session/page', { request: { address: { kind: 'session', sessionId: 'private-owner' } } }], ['session/selectModel', { request: { sessionId: 'shared-root', provider: 'deepseek-official', model: f.config.deepseekModel } }]]) {
    assert.equal((await rpc(method, args)).status, 403);
  }
  assert.equal(reached.length, 1);
  const prompt = await rpc('session/prompt', { request: { sessionId: 'shared-root', requestId: 'request-shared', mode: 'queue', content: [{ type: 'text', text: 'Revise the project draft.' }] } });
  assert.equal(prompt.status, 200);
  assert.deepEqual(shared.inputs, [{ actor: f.user.id, owner: f.owner.id, sessionId: 'shared-root', requestId: 'request-shared' }]);
  assert.equal(f.project.userId, f.owner.id); assert.notEqual(f.owner.id, f.user.id);
  const bootstrap = await fetch(`${f.base}/__evimed_bootstrap.js`, { headers: { cookie: f.cookie } });
  const source = await bootstrap.text(); assert.equal(bootstrap.status, 200);
  assert.ok(source.includes('"owner":false')); assert.equal(source.includes('"assets":"/__evimed/k/"'), false);
  const hiddenStream = await fetch(`${f.base}/plugins/events?rev=abcdef12`, { headers: { cookie: f.cookie } });
  assert.equal(hiddenStream.status, 403); assert.equal((await hiddenStream.text()).includes('private owner event'), false);
  assert.equal((await fetch(`${f.base}/assets/fixture-abcdefgh.js`, { method: 'POST', headers: { cookie: f.cookie, Origin: UI_ORIGIN } })).status, 403);
  shared.allowed = false;
  assert.equal((await rpc('session/list', { _request: {} })).status, 403);
  assert.equal(reached.length, 2);
});

test('shared native question answers correlate to delivered carrier and stop after cancellation or replacement', { timeout: 10000 }, async t => {
  const shared = { allowed: true, inputs: [], locked: false };
  const f = await fixture(t, {}, {}, { shared });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const peer = [...f.peers][0]; peer.removeAllListeners('message');
  peer.on('message', raw => {
    const call = JSON.parse(raw.toString());
    if (call.type === 'open' && call.endpoint === '$events') peer.send(JSON.stringify({ type: 'item', streamId: call.streamId, value: { type: 'ready', clientId: 'native-client', host: { home: '/private' } } }));
  });
  c.send(open('events', '$events')); assert.equal((await c.next()).value.host.home, f.manager.runtimeWorkspaceRoot(f.project));
  f.manager.proxy = RuntimeManager.prototype.proxy.bind(f.manager);
  let answered = 0;
  f.upstream.on('request', (req, res) => { const chunks = []; req.on('data', part => chunks.push(part)); req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString()); answered++;
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true } }));
  }); });
  const answer = id => fetch(`${f.base}/api/$events/result`, { method: 'POST', headers: { cookie: f.cookie, Origin: UI_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'answer', method: '$events/result', payload: { args: { clientId: 'native-client', eventId: id, outcome: { kind: 'result', value: { answers: [] } } } } }) });
  assert.equal((await answer('not-delivered')).status, 403);
  const question = { type: 'waterfall', event: 'user-questions/request', eventId: 'question', agentId: 'shared-root', request: { questions: [] } };
  peer.send(JSON.stringify({ type: 'item', streamId: 'events', value: question })); assert.equal((await c.next()).value.eventId, 'question');
  assert.equal((await answer('question')).status, 200); assert.equal(answered, 1);
  c.send({ type: 'cancel', streamId: 'events' }); await delay(30);
  assert.equal((await answer('question')).status, 403);
  c.send(open('events-again', '$events')); await c.next();
  peer.send(JSON.stringify({ type: 'item', streamId: 'events-again', value: { ...question, eventId: 'question-two' } })); await c.next();
  const next = f.connect(); assert.equal(await next.opened, 101);
  assert.equal((await answer('question-two')).status, 403);
  assert.equal(answered, 1);
});

test('successful shared MUX question answers release their correlation slots and a refusal retains the question', { timeout: 10000 }, async t => {
  const shared = { allowed: true, inputs: [], locked: false };
  const f = await fixture(t, {}, {}, { shared });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const peer = [...f.peers][0]; peer.removeAllListeners('message');
  peer.on('message', raw => {
    const call = JSON.parse(raw.toString());
    if (call.type !== 'open') return;
    if (call.endpoint === '$events') peer.send(JSON.stringify({ type: 'item', streamId: call.streamId, value: { type: 'ready', clientId: 'native-client', host: { home: '/private' } } }));
    else if (call.streamId === 'refused') peer.send(JSON.stringify({ type: 'error', streamId: call.streamId, error: { code: 'fixture_refused', message: 'Try again', details: {} } }));
    else {
      peer.send(JSON.stringify({ type: 'item', streamId: call.streamId }));
      peer.send(JSON.stringify({ type: 'end', streamId: call.streamId }));
    }
  });
  c.send(open('events', '$events')); await c.next();
  let lastArgs;
  for (let index = 0; index < 140; index++) {
    const eventId = `question-${index}`, callId = `call-${index}`;
    peer.send(JSON.stringify({ type: 'item', streamId: 'events', value: { type: 'waterfall', event: 'user-questions/request', eventId,
      agentId: 'shared-root', request: { wait: { callId }, questions: [] } } }));
    assert.equal((await c.next()).value.eventId, eventId);
    const method = 'userQuestions/answer';
    const args = { agentId: 'shared-root', callId, answers: [] };
    if (index === 0) {
      c.send(open('refused', method, args)); const refusal = await c.next();
      assert.equal(refusal.type, 'error'); assert.equal(refusal.error.code, 'fixture_refused');
    }
    c.send(open(`answer-${index}`, method, args));
    assert.equal((await c.next()).type, 'item'); assert.equal((await c.next()).type, 'end');
    if (index === 0) {
      c.send(open('duplicate-initial', method, args)); const duplicate = await c.next();
      assert.equal(duplicate.type, 'error'); assert.equal(duplicate.error.code, 'runtime_ui_method_denied');
      assert.equal((await c.next()).type, 'end');
    }
    lastArgs = args;
  }
  c.send(open('duplicate-answer', 'userQuestions/answer', lastArgs));
  const denied = await c.next(); assert.equal(denied.type, 'error'); assert.equal(denied.error.code, 'runtime_ui_method_denied');
});

test('a still-valid older HTTP ticket cannot roll a renewed shared carrier expiry backward', { timeout: 5000 }, async t => {
  const shared = { allowed: true, inputs: [], locked: false };
  const f = await fixture(t, { runtimeUiFrameTtlMs: 1000 }, {}, { shared });
  const issuedAt = f.frame.claims.issuedAt;
  let now = issuedAt + 100;
  t.mock.method(Date, 'now', () => now);
  const c = f.connect(); assert.equal(await c.opened, 101);
  const follow = id => open(id, 'session/follow', { request: { address: { kind: 'session', sessionId: 'shared-root' }, assistantStream: true } });
  c.send(follow('before-renewal')); assert.equal((await c.next()).value.reached, 'session/follow');
  now = issuedAt + 500;
  const renewed = renewRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.cookie } }, user: f.user, session: f.session,
    frameId: f.frame.frameId, renewalToken: f.frame.renewalToken, now });
  assert.equal(f.ui.refreshFrameBinding(renewed), 1);
  now = issuedAt + 600;
  const oldRequest = await fetch(`${f.base}/__evimed_bootstrap.js`, { headers: { cookie: f.cookie } });
  assert.equal(oldRequest.status, 200); await oldRequest.text();
  now = issuedAt + 1100;
  let closed = false; c.ws.once('close', () => { closed = true; });
  c.send(follow('after-old-expiry'));
  const response = await Promise.race([c.next(), once(c.ws, 'close').then(() => null)]);
  assert.equal(closed, false, 'the renewed carrier must retain its existing policy and interactions');
  assert.equal(response?.value?.reached, 'session/follow');
});

test('scoped response projections retain their original stream identity and native error/end ordering', { timeout: 5000 }, async t => {
  const projected = [], ended = [];
  const f = await fixture(t, {}, { projectItem: async (endpoint, payload, value) => {
    projected.push([endpoint, payload]);
    return value.hide ? { forward: false } : { forward: true, value: { ...value, scoped: payload.args.sessionId } };
  }, onStreamClosed: endpoint => ended.push(endpoint) });
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('one', 'session/page', { sessionId: 'root' }));
  assert.equal((await c.next()).value.scoped, 'root');
  const peer = [...f.peers][0];
  peer.send(JSON.stringify({ type: 'item', streamId: 'one', value: { hide: true } }));
  peer.send(JSON.stringify({ type: 'item', streamId: 'one', value: { next: true } }));
  assert.equal((await c.next()).value.next, true);
  peer.send(JSON.stringify({ type: 'error', streamId: 'one', error: { code: 'fixture', message: 'Expected end', details: {} } }));
  peer.send(JSON.stringify({ type: 'end', streamId: 'one' }));
  assert.equal((await c.next()).type, 'error'); assert.equal((await c.next()).type, 'end');
  assert.deepEqual(ended, ['session/page'], 'native error/end closes the scope only once');
  assert.ok(projected.every(([endpoint, payload]) => endpoint === 'session/page' && payload.args.sessionId === 'root'));
  c.send(open('two', 'session/page', { sessionId: 'root' })); await c.next();
  c.send({ type: 'cancel', streamId: 'two' });
  assert.equal((await c.next()).type, 'end');
  assert.deepEqual(ended, ['session/page', 'session/page']);
  const closed = once(c.ws, 'close');
  peer.send(JSON.stringify({ type: 'item', streamId: 'never-authorized', value: { private: true } }));
  assert.equal((await closed)[0], 1008);
});

test('HTTP scoped response projection is buffered, bounded and refuses unprojected SSE', { timeout: 5000 }, async t => {
  const f = await fixture(t, { maxJsonBytes: 1024 });
  let mode = 'normal', calls = 0;
  f.upstream.on('request', (_req, res) => {
    res.writeHead(200, { 'content-type': mode === 'sse' ? 'text/event-stream' : 'application/json' });
    res.end(JSON.stringify({ own: 'visible', foreign: 'private' }));
  });
  f.manager.proxy = (req, res, project, suffix, options) => RuntimeManager.prototype.proxy.call(f.manager, req, res, project, suffix, {
    ...options, transformResponse: async ({ body, contentType, status }) => {
      calls++;
      assert.equal(status, 200); assert.match(contentType, /application\/json/);
      return mode === 'oversized' ? Buffer.alloc(1025) : Buffer.from(JSON.stringify({ own: JSON.parse(body).own }));
    },
  });
  const fetchResult = () => fetch(`${f.base}/api/session/list`, { method: 'POST', headers: { cookie: f.cookie, Origin: UI_ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'read', method: 'session/list', payload: { args: { _request: {} } } }) });
  const normal = await fetchResult();
  assert.equal(normal.status, 200); const text = await normal.text();
  assert.equal(text, '{"own":"visible"}'); assert.equal(Number(normal.headers.get('content-length')), Buffer.byteLength(text));
  mode = 'sse'; const streaming = await fetchResult();
  assert.equal(streaming.status, 403); assert.equal(calls, 1, 'SSE is never passed to a whole JSON response transform');
  assert.equal((await streaming.text()).includes('private'), false);
  mode = 'oversized'; const oversized = await fetchResult();
  assert.equal(oversized.status, 413); assert.equal(calls, 2);
  assert.equal((await oversized.text()).includes('private'), false);
});

test('native cancel without end and failure without end release scoped active capacity', { timeout: 10000 }, async t => {
  const ended = [];
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value) => ({ forward: true, value }), onStreamClosed: endpoint => ended.push(endpoint) });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const peer = [...f.peers][0]; peer.removeAllListeners('message');
  peer.on('message', raw => {
    const request = JSON.parse(raw.toString());
    if (request.type === 'open') peer.send(JSON.stringify(request.streamId.startsWith('failed')
      ? { type: 'error', streamId: request.streamId, error: { code: 'fixture', message: 'Expected failure', details: {} } }
      : { type: 'item', streamId: request.streamId, value: { id: request.streamId } }));
    // The pinned gateway emits nothing for a cancellation. A frame already
    // queued on the transport may still arrive and must not revive its scope.
    if (request.type === 'cancel') peer.send(JSON.stringify({ type: 'item', streamId: request.streamId, value: { late: true } }));
  });
  for (let index = 0; index < 300; index++) {
    c.send(open(`cancelled-${index}`, 'session/page')); assert.equal((await c.next()).value.id, `cancelled-${index}`);
    c.send({ type: 'cancel', streamId: `cancelled-${index}` });
    c.send(open(`failed-${index}`, 'session/page')); assert.equal((await c.next()).type, 'error');
  }
  c.send(open('still-available', 'session/page'));
  assert.equal((await c.next()).value.id, 'still-available');
  assert.equal(ended.length, 600);
});

test('a queued normal terminal cannot transfer its stream id to a new endpoint', { timeout: 5000 }, async t => {
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value) => { enter(); await barrier; return { forward: true, value }; } });
  t.after(() => release());
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('same-id', 'session/page')); await entered;
  const peer = [...f.peers][0];
  peer.send(JSON.stringify({ type: 'end', streamId: 'same-id' })); await delay(20);
  const closed = once(c.ws, 'close'); c.send(open('same-id', 'models/catalog'));
  assert.equal((await closed)[0], 1008);
  assert.equal(f.received.filter(item => item.type === 'open').length, 1);
  release();
});

test('carrier closure aborts and cleans a pending authorization before it settles', { timeout: 5000 }, async t => {
  let enter, release, signal, revoked = false;
  const entered = new Promise(resolve => { enter = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const ended = [];
  const f = await fixture(t, {}, { revalidate: async () => { if (revoked) throw new HttpError(403, 'geo_member_forbidden', 'Revoked'); }, authorize: async (_endpoint, _payload, context) => { signal = context.signal; enter(); await barrier; }, onStreamClosed: (_endpoint, id) => ended.push(id) });
  t.after(() => release());
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('pending', 'session/page')); await entered;
  const closed = once(c.ws, 'close'); revoked = true; await closed;
  await eventually(() => signal.aborted);
  assert.deepEqual(ended, ['pending']);
  release(); await delay(20);
  assert.deepEqual(ended, ['pending']); assert.equal(f.received.length, 0);
});

test('a scoped carrier retires at its lifetime identity budget without evicting old bindings', { timeout: 30000 }, async t => {
  // The rule is the same at any budget. At the production one (4096) every identity is a full frame revalidation against the
  // file-backed store double, about 50 s on a loaded host, so the carrier is given a small one.
  const budget = 64;
  let wake;
  const f = await fixture(t, {}, { lifetimeStreams: budget, projectItem: async (_endpoint, _payload, value) => ({ forward: true, value }), onStreamClosed: () => wake?.() });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const peer = [...f.peers][0]; peer.removeAllListeners('message');
  const sent = [];
  peer.on('message', raw => sent.push(JSON.parse(raw.toString())));
  let closeCode = null; c.ws.on('close', code => { closeCode = code; wake?.(); });
  for (let index = 0; index < budget + 4 && closeCode === null; index++) {
    const done = new Promise(resolve => { wake = resolve; });
    c.send(open(`lifetime-${index}`, 'session/page'));
    c.send({ type: 'cancel', streamId: `lifetime-${index}` });
    await done; wake = null;
  }
  assert.equal(closeCode, 1001, 'a fresh carrier starts before any retired identity can be reused');
  assert.equal(sent.filter(item => item.type === 'open').length, budget);
  const next = f.connect(); assert.equal(await next.opened, 101, 'rotation does not disable new native reading');
});

test('an unavailable standing recheck keeps the carrier and retries; only an authorization verdict revokes it', { timeout: 15000 }, async t => {
  let mode = 'ok', checks = 0;
  const f = await fixture(t, {}, { revalidate: async () => {
    checks += 1;
    if (mode === 'unavailable') throw new HttpError(503, 'product_state_unavailable', 'The native session inventory is unavailable.');
    if (mode === 'database') throw new Error('Connection terminated unexpectedly');
    if (mode === 'revoked') throw new HttpError(403, 'geo_member_forbidden', 'Membership changed.');
  } });
  const c = f.connect(); assert.equal(await c.opened, 101);
  let closed = null; c.ws.on('close', (code, reason) => { closed = { code, reason: String(reason) }; });
  for (const failure of ['unavailable', 'database']) {
    mode = failure; const before = checks;
    await within(5000, () => checks >= before + 2 || closed !== null, 'the recheck keeps running');
    assert.equal(closed, null, `a ${failure} recheck is retried, not a revocation`);
    c.send(open(`during-${failure}`, 'session/page'));
    const refused = await c.next();
    assert.equal(refused.type, 'error'); assert.equal((await c.next()).type, 'end');
    assert.equal(closed, null, 'one refused operation leaves the carrier open');
  }
  mode = 'ok';
  c.send(open('after', 'session/page')); assert.equal((await c.next()).value.reached, 'session/page');
  mode = 'revoked';
  await within(5000, () => closed !== null, 'a revoked carrier closes');
  assert.deepEqual(closed, { code: 1008, reason: 'runtime_ui_authorization_revoked' });
});

test('a carrier whose authority stays unreadable closes for a fresh handshake instead of streaming on', { timeout: 15000 }, async t => {
  let unavailable = false;
  const f = await fixture(t, {}, { unavailableRechecks: 2, revalidate: async () => {
    if (unavailable) throw new HttpError(503, 'product_state_unavailable', 'The native session inventory is unavailable.');
  } });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const closed = once(c.ws, 'close'); unavailable = true;
  const [code, reason] = await closed;
  assert.equal(code, 1013); assert.equal(String(reason), 'runtime_ui_authorization_unavailable');
});

test('a shared carrier repeats its standing check with a memo of its own; the handshake and HTTP reads check in full', { timeout: 10000 }, async t => {
  const shared = { allowed: true, inputs: [], locked: false, resolutions: [] };
  const f = await fixture(t, {}, {}, { shared });
  const c = f.connect(); assert.equal(await c.opened, 101);
  await within(5000, () => shared.resolutions.filter(options => options?.recheck).length >= 2, 'the standing recheck carries a memo');
  const memos = new Set(shared.resolutions.filter(options => options?.recheck).map(options => options.recheck));
  assert.equal(memos.size, 1, 'every standing recheck of one carrier shares its memo');
  assert.equal(shared.resolutions[0]?.recheck ?? null, null, 'the upgrade itself resolves the frame in full');
  const second = f.connect(); assert.equal(await second.opened, 101);
  await within(5000, () => new Set(shared.resolutions.filter(options => options?.recheck).map(options => options.recheck)).size >= 2, 'another carrier has its own memo');
  shared.allowed = false;
  const [code] = await once(c.ws, 'close'); assert.equal(code, 1008, 'membership is still checked on every recheck');
});

test('a delegated frame re-verifies its runtime context only when the runtime generation or the context policy changes', async () => {
  let stamp = 'generation-1/policy-1', resolutions = 0, verifications = 0, failing = false, moveDuringVerification = false;
  const resolve = createGeoFrameResolver({
    resolve: async () => { resolutions += 1; return { project: { id: 'project' }, principal: { rootSessionId: 'root' } }; },
    contextStamp: async () => stamp,
    verifyContext: async () => {
      verifications += 1;
      if (moveDuringVerification) { stamp = 'generation-3/policy-2'; moveDuringVerification = false; }
      if (failing) throw new HttpError(409, 'runtime_context_unverified', 'The runtime has no current shared context launch proof.');
    },
  });
  const scope = { kind: 'geo', geoProjectId: 'geo', sessionId: 'root' }, recheck = {};
  for (let tick = 0; tick < 5; tick++) await resolve({ id: 'editor' }, scope, null, { recheck });
  assert.equal(resolutions, 5, 'membership and claims are resolved on every recheck');
  assert.equal(verifications, 1, 'an unchanged generation and policy are not re-verified');
  await resolve({ id: 'editor' }, scope); await resolve({ id: 'editor' }, scope);
  assert.equal(verifications, 3, 'a resolution without a memo verifies in full');
  stamp = 'generation-2/policy-1';
  await resolve({ id: 'editor' }, scope, null, { recheck }); await resolve({ id: 'editor' }, scope, null, { recheck });
  assert.equal(verifications, 4, 'a new runtime generation is verified once');
  stamp = 'generation-3/policy-1'; moveDuringVerification = true;
  for (let tick = 0; tick < 3; tick++) await resolve({ id: 'editor' }, scope, null, { recheck });
  assert.equal(verifications, 6, 'a stamp that moved during verification is verified again, then remembered');
  stamp = 'generation-4/policy-2'; failing = true;
  await assert.rejects(resolve({ id: 'editor' }, scope, null, { recheck }), error => error.code === 'runtime_context_unverified');
  failing = false;
  await resolve({ id: 'editor' }, scope, null, { recheck });
  assert.equal(verifications, 8, 'a failed verification is never remembered as a pass');
});

test("LoopX GoalBar uses the authenticated project, preserves its protocol, and spends only on start", async t => {
  const checked = [], charged = [], forwarded = [],stopped=[];
  const f = await fixture(t, {}, {}, {
    authorizePrompt: async (_project, sessionId) => {
      checked.push(sessionId);
      if (sessionId === "source-private") throw new HttpError(403, "agent_background_only", "Internal session.");
    },
    balanceGate: async (_project, payload) => { charged.push(payload.args.request.sessionId); },
    agentRuns:{recordSteeredInput:async()=>{},noteStopRequest:async(_project,target)=>{stopped.push(target.sessionId);return null;}},
  });
  f.manager.proxy = async (req, res) => { forwarded.push(JSON.parse(req.__openScienceProxyBody)); res.writeHead(200); res.end("{}"); };
  const request = (op, sessionId = "public-session") => ({ type: "client-request", rpcId: `rpc-${op}`, method: "loopx.goalbar",
    payload: { v: "loopx_goalbar_request_v2", op, sessionId, ...(op === "start" || op === "pause" ? { expected: { goalId: "goal", loopxAgentId: "agent" } } : {}) } });
  const send = body => fetch(`${f.base}/api/loopx.goalbar`, { method: "POST",
    headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const op of ["read", "watch", "pause", "start"]) {
    const body = request(op); assert.equal((await send(body)).status, 200); assert.deepEqual(forwarded.at(-1), body);
  }
  assert.deepEqual(charged, ["public-session"]);
  assert.deepEqual(stopped,["public-session"]);
  assert.equal(checked.length, 4);
  assert.equal((await send(request("start", "source-private"))).status, 403);
  assert.equal(forwarded.length, 4);
  assert.equal((await send({ ...request("read"), method: "session/prompt" })).status, 400);
  f.config.loopxEnabled = false;
  assert.equal((await send(request("start"))).status, 403);
});

test("LoopX GoalBar: a pause may take longer than a prompt's admission, because the bar's own CLI calls are what it waits for", async t => {
  const f = await fixture(t, {}, {}, { agentRuns: { recordSteeredInput: async () => {}, noteStopRequest: async () => null } });
  f.config.runtimeGoalBarActionTimeoutMs = 2000;
  f.manager.config = { ...f.manager.config, runtimePromptAdmissionTimeoutMs: 40 };
  f.manager.proxy = async (_req, res, _project, _suffix, options) => {
    await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 200); options.admissionSignal?.addEventListener("abort", () => { clearTimeout(timer); reject(options.admissionSignal.reason); }); });
    res.writeHead(200); res.end("{}");
  };
  const send = body => fetch(`${f.base}/api/${body.method}`, { method: "POST", headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) });
  const pause = await send({ type: "client-request", rpcId: "rpc-pause", method: "loopx.goalbar",
    payload: { v: "loopx_goalbar_request_v2", op: "pause", sessionId: "public-session", expected: { goalId: "goal", loopxAgentId: "agent" } } });
  assert.equal(pause.status, 200);
  // The deadline it was given is still one: the same fence, and an acknowledgement that never comes is still an answer.
  f.config.runtimeGoalBarActionTimeoutMs = 60;
  const late = await send({ type: "client-request", rpcId: "rpc-pause-2", method: "loopx.goalbar",
    payload: { v: "loopx_goalbar_request_v2", op: "pause", sessionId: "public-session", expected: { goalId: "goal", loopxAgentId: "agent" } } });
  assert.notEqual(late.status, 200);
});

test("a disconnected GoalBar watch releases its slot even while startup is pending", async t => {
  const f = await fixture(t);
  const started = Promise.withResolvers();
  const startup = Promise.withResolvers();
  f.manager.start = () => { started.resolve(); return startup.promise; };
  const req = Object.assign(new EventEmitter(), { method: "POST", headers: {}, __openScienceProxyBody: Buffer.from("{}") });
  const res = Object.assign(new EventEmitter(), { destroyed: false });
  const watch = () => RuntimeManager.prototype.proxy.call(f.manager, req, res, f.project, "/api/loopx.goalbar",
    { surface: "ui", goalBarRead: "watch" });
  const pending = watch();
  await started.promise;
  assert.equal(f.manager.activeProxyCountForProject(f.project), 1);
  res.destroyed = true;
  res.emit("close");
  assert.equal(f.manager.activeProxyCountForProject(f.project), 0);
  // A replacement connection owns the slot now. Late cleanup must not release it again.
  f.manager.beginProxy(f.project);
  try {
    startup.resolve(null);
    await pending;
    await watch(); // The browser closed before the authorized handler reached the proxy.
    assert.equal(f.manager.activeProxyCountForProject(f.project), 1);
  } finally { f.manager.endProxy(f.project); }
});

test("LoopX GoalBar: the first read on a cold kernel is asked again while the kernel takes the session up, and only that read", async t => {
  const f = await fixture(t);
  const envelope = (result) => ({ v: "loopx_goalbar_response_v2", op: "read", sessionId: "public-session", result });
  const coldFault = envelope({ kind: "fault", code: "session_unavailable" });
  const present = envelope({ kind: "present", snapshot: { goalId: "goal" } });
  let first = coldFault;
  let later = [coldFault, present];
  const asked = [];
  f.manager.goalBar = async (_project, payload) => { asked.push(payload.op); return later.shift() ?? coldFault; };
  f.manager.proxy = async (req, res, _project, _suffix, options) => {
    const body = Buffer.from(JSON.stringify({ type: "server-response", rpcId: JSON.parse(req.__openScienceProxyBody).rpcId, result: { ok: true, value: first } }));
    const served = options.transformResponse ? await options.transformResponse({ body, status: 200, contentType: "application/json" }) : body;
    res.writeHead(200, { "content-type": "application/json" }); res.end(served);
  };
  const read = async (op = "read") => (await fetch(`${f.base}/api/loopx.goalbar`, { method: "POST", headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: `rpc-${op}`, method: "loopx.goalbar", payload: { v: "loopx_goalbar_request_v2", op, sessionId: "public-session" } }) })).json();

  f.config.runtimeGoalBarReadWaitMs = 5000;
  const settled = await read();
  assert.equal(settled.rpcId, "rpc-read", "the client's own call");
  assert.equal(settled.result.value.result.kind, "present");
  assert.deepEqual(asked, ["read", "read"]);

  // The wait budget includes the retry RPC itself (its ordinary kernel timeout is much longer).
  let retrySignal;
  f.config.runtimeGoalBarReadWaitMs = 1500;
  f.manager.goalBar = (_project, _payload, signal) => {
    retrySignal = signal;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  assert.equal((await read()).result.value.result.code, "session_unavailable");
  assert.equal(retrySignal?.aborted, true);

  // An answer that says anything else is the client's at once.
  asked.length = 0; first = envelope({ kind: "hidden", reason: "no_goal" });
  assert.equal((await read()).result.value.result.kind, "hidden");
  assert.deepEqual(asked, []);

  // A session that never opens answers as it did, inside the wait; a watch is not asked again; a wait of 0 asks nothing.
  first = coldFault; later = []; f.config.runtimeGoalBarReadWaitMs = 30;
  assert.equal((await read()).result.value.result.code, "session_unavailable");
  asked.length = 0; f.config.runtimeGoalBarReadWaitMs = 0;
  assert.equal((await read()).result.value.result.code, "session_unavailable");
  assert.equal((await read("watch")).result.value.result.code, "session_unavailable");
  assert.deepEqual(asked, []);

  // What the runtime manager answers when it cannot say (no version on it) never reaches a client that would call it a protocol error.
  f.config.runtimeGoalBarReadWaitMs = 40; later = [{ result: { kind: "fault", code: "runtime_not_running" } }];
  assert.equal((await read()).result.value.result.code, "session_unavailable");
});

test("native HTTP prompts check the bound session before forwarding while source history stays readable", async t => {
  const checked = [];
  const f = await fixture(t, {}, {}, { authorizePrompt: async (project, sessionId) => {
    checked.push({ userId: project.userId, projectId: project.id, sessionId });
    if (sessionId === "source-private") throw new HttpError(403, "agent_background_only", "Use Sources to adjust or retry this source.");
  } });
  const forwarded = [];
  f.manager.proxy = async (req, res) => { forwarded.push(req.__openScienceProxyBody?.toString("utf8") ?? "read"); res.writeHead(200); res.end("{}"); };
  const request = sessionId => JSON.stringify({ type: "client-request", rpcId: `rpc-${sessionId}`, method: "session/prompt",
    payload: { args: { request: { requestId: `req-${sessionId}`, sessionId, mode: "queue", content: [{ type: "text", text: "An ordinary follow-up" }] } } } });
  const send = body => fetch(`${f.base}/api/session/prompt`, { method: "POST",
    headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" }, body });
  const denied = await send(request("source-private"));
  assert.equal(denied.status, 403); assert.ok((await denied.text()).includes("请在知识库中处理这份资料")); assert.equal(forwarded.length, 0);
  const publicRequest = request("public-session");
  assert.equal((await send(publicRequest)).status, 200); assert.deepEqual(forwarded, [publicRequest]);
  assert.equal(checked[0].userId, f.user.id); assert.equal(checked[0].projectId, "default");
  const history = await fetch(`${f.base}/api/session/page`, { method: "POST",
    headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ sessionId: "source-private" }) });
  assert.equal(history.status, 200); assert.equal(checked.length, 2);
});

test("native mux denies internal-session prompts before upstream and preserves public frames", async t => {
  const f = await fixture(t, {}, {}, { authorizePrompt: async (_project, sessionId) => {
    if (sessionId === "source-private") throw new HttpError(403, "agent_background_only", "Use Sources to adjust or retry this source.");
  } });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const prompt = (id, sessionId) => open(id, "session/prompt", { request: { requestId: id, sessionId, mode: "queue", content: [{ type: "text", text: "A follow-up" }] } });
  c.send(prompt("blocked", "source-private"));
  const denied = await c.next(); assert.equal(denied.type, "error"); assert.equal(denied.error.code, "agent_background_only");
  assert.equal((await c.next()).type, "end");
  assert.equal(f.received.length, 0);
  const ordinary = prompt("ordinary", "public-session"); c.send(ordinary);
  assert.equal((await c.next()).type, "item"); assert.deepEqual(f.received, [ordinary]);
  // End the accepted prompt before sending another stream, as the native
  // admission owner waits for its explicit terminal acknowledgement.
  for (const peer of f.peers) peer.send(JSON.stringify({ type: "end", streamId: "ordinary" }));
  await c.next();
  c.send(open("history", "session/page", { request: { sessionId: "source-private" } }));
  assert.equal((await c.next()).type, "item"); assert.equal(f.received.at(-1).endpoint, "session/page");
});

test("a message steered into a running turn from the kernel's window is counted on that run, on both transports", async t => {
  // The learning loop's correction trigger read `corrections` and nothing in
  // the hosted surface ever moved it: the composer's steer is a plain
  // `session/prompt` over this proxy, and only `/api/agent-runs/:id/steer`
  // (which the page never calls) counted.
  const ledger = new AgentRunStore({ get: async () => null }, { model: "deepseek/deepseek-v4-pro", readSessionHistory: async () => [] });
  ledger.scheduleMonitor = () => {};
  const f = await fixture(t, {}, {}, { agentRuns: ledger });
  const project = await f.store.requireProject(f.user, "default");
  const binding = (sessionId) => ({ sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
  const { run } = await ledger.reserveRun(project, binding("s-working"), { baselineCursor: null, kernelRequestIds: ["req-question"] });
  const counted = async () => (await ledger.list(project)).find((item) => item.id === run.id);
  const prompt = (streamId, sessionId, mode, requestId = streamId) => open(streamId, "session/prompt",
    { request: { requestId, sessionId, mode, content: [{ type: "text", text: "只纳入随机对照试验" }] } });

  const c = f.connect(); assert.equal(await c.opened, 101);
  /** Send one prompt, answer it as the kernel does, and wait for the browser to see the end. */
  const send = async (frame) => {
    c.send(frame);
    assert.equal((await c.next()).type, "item");
    for (const peer of f.peers) peer.send(JSON.stringify({ type: "end", streamId: frame.streamId }));
    assert.equal((await c.next()).type, "end");
  };
  // Queued: the kernel makes it a turn of its own, so it is a run of its own.
  await send(prompt("queued", "s-working", "queue"));
  assert.equal((await counted()).corrections ?? 0, 0);
  // Steered into the running turn: counted, and forwarded exactly as sent.
  const steer = prompt("steer-1", "s-working", "steer");
  await send(steer);
  assert.deepEqual(f.received.at(-1), steer);
  assert.equal((await counted()).corrections, 1);
  assert.deepEqual((await counted()).kernelRequestIds, ["req-question"], "counted, not bound: the transcript decides which turn a message is in");
  // The same submission twice is one message.
  await send(prompt("steer-1-again", "s-working", "steer", "steer-1"));
  assert.equal((await counted()).corrections, 1);
  // A session with nothing running has nothing to steer.
  await send(prompt("steer-idle", "s-idle", "steer"));
  assert.equal((await ledger.list(project)).length, 1);

  // The HTTP RPC counts at the same point.
  const http = (requestId) => fetch(`${f.base}/api/session/prompt`, { method: "POST",
    headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: requestId, method: "session/prompt",
      payload: { args: { request: { requestId, sessionId: "s-working", mode: "steer", content: [{ type: "text", text: "再加一条" }] } } } }) });
  assert.equal((await http("steer-http")).status, 200);
  assert.equal((await counted()).corrections, 2);
  // Saturates at the per-run bound, and never refuses the message.
  assert.equal((await http("steer-http-2")).status, 200);
  assert.equal((await http("steer-http-3")).status, 200);
  assert.equal((await counted()).corrections, 3);

  // A finished run is not steered.
  await ledger.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  await send(prompt("steer-late", "s-working", "steer"));
  assert.equal((await counted()).corrections, 3);
});

test("a stop pressed in the kernel's own window is noted on the run before it reaches the kernel, on both transports, and is forwarded exactly as sent (review F4)", async t => {
  // The frame stops a turn with `session/cancel`: nothing recorded who asked, so the monitor, reading the
  // aborted turn, wrote a cancel nobody was named for, and the user's own stop on the primary conversation surface
  // was free. The stop is recorded where it passes, before it goes upstream.
  const ledger = new AgentRunStore({ get: async () => null }, { model: "deepseek/deepseek-v4-pro", readSessionHistory: async () => [] });
  ledger.scheduleMonitor = () => {};
  const f = await fixture(t, {}, {}, { agentRuns: ledger });
  const project = await f.store.requireProject(f.user, "default");
  const binding = (sessionId) => ({ sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
  const noted = async (id) => ledger.stopRequests.has(id);
  const c = f.connect(); assert.equal(await c.opened, 101);
  const cancel = (streamId, sessionId) => open(streamId, "session/cancel", { request: { sessionId } });

  const first = await ledger.reserveRun(project, binding("s-mux"), { baselineCursor: null, kernelRequestIds: ["req-mux"] });
  assert.equal(await noted(first.run.id), false);
  const frame = cancel("stop-mux", "s-mux");
  c.send(frame);
  assert.equal((await c.next()).value.reached, "session/cancel");
  assert.equal((await c.next()).type,"end");
  assert.deepEqual(f.received.at(-1), frame, "the kernel receives the frame exactly as it was sent");
  assert.equal(await noted(first.run.id), true, "the user's intent is on the run by the time the kernel has the cancel");
  // The monitor reads the aborted turn and writes a cancel naming nobody: it is the user's.
  await ledger.finishInternal(project, first.run.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [] });
  assert.equal((await ledger.list(project)).find((item) => item.id === first.run.id)?.canceledBy, "user");

  // A stop for a session with nothing running notes nothing, and still reaches the kernel.
  c.send(cancel("stop-idle", "s-idle"));
  assert.equal((await c.next()).value.reached, "session/cancel");
  assert.equal((await c.next()).type,"end");
  assert.equal(ledger.stopRequests.size, 0);

  // The HTTP RPC records at the same point.
  const second = await ledger.reserveRun(project, binding("s-http"), { baselineCursor: null, kernelRequestIds: ["req-http"] });
  const http = await fetch(`${f.base}/api/session/cancel`, { method: "POST",
    headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "rpc-stop", method: "session/cancel", payload: { args: { request: { sessionId: "s-http" } } } }) });
  assert.equal(http.status, 200);
  assert.equal(await noted(second.run.id), true);
  // A cancel the proxy cannot read is still forwarded, and notes nothing.
  const odd = await fetch(`${f.base}/api/session/cancel`, { method: "POST",
    headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" }, body: "not json" });
  assert.equal(odd.status, 200);
});

test("a steer the ledger cannot count still reaches the kernel, and the failure is audited", async t => {
  const audits = [];
  const f = await fixture(t, {}, {}, {
    agentRuns: { recordSteeredInput: async () => { throw Object.assign(new Error("full"), { code: "agent_runs_too_large" }); } },
    audit: async (event, detail) => { audits.push({ event, ...detail }); },
  });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const steer = open("steer", "session/prompt", { request: { requestId: "steer", sessionId: "s-working", mode: "steer", content: [{ type: "text", text: "改一下" }] } });
  c.send(steer);
  assert.equal((await c.next()).type, "item");
  assert.deepEqual(f.received, [steer]);
  assert.deepEqual(audits.map((entry) => [entry.event, entry.code, entry.projectId]), [["run.correction.observe", "agent_runs_too_large", "default"]]);
});

test("real HTTP and mux startup cannot replace a bounded source workspace and history opens after release", async t => {
  const f = await fixture(t, { runtimeIdleTimeoutMs: 0 });
  const project = await f.store.requireProject(f.user, "default");
  const sourceProject = { ...project, workspaceDir: path.join(project.baseDir, "knowledge-base/.evimed-derived/source-job") };
  await mkdir(sourceProject.workspaceDir, { recursive: true });
  const calls = { stop: 0, spawn: 0, close: 0, http: 0 };
  const bounded = { kind: "mock", url: "http://kernel.local", socketPath: f.socketPath, cookie: "kernel_auth=fixture",
    project: sourceProject, workspaceDir: sourceProject.workspaceDir, startedAt: new Date().toISOString(), pid: null, exitedAt: null,
    modelGatewayScope: { runId: "source_reserved", dailyLimit: 20, weeklyLimit: 80, runLimit: 8 },
    close: async () => { calls.close++; } };
  // Exercise real admission/startup/proxy methods. Only the external process
  // launcher and the upstream kernel protocol are fixtures.
  f.manager.start = RuntimeManager.prototype.start.bind(f.manager);
  f.manager.proxy = RuntimeManager.prototype.proxy.bind(f.manager);
  f.manager.config.runtimeMode = "kernel";
  f.manager.startKernel = async (selected, scope) => {
    calls.spawn++;
    return { ...bounded, project: selected, workspaceDir: selected.workspaceDir, modelGatewayScope: scope,
      closedByManager: false, close: async () => {} };
  };
  const stop = f.manager.stop.bind(f.manager);
  f.manager.stop = async selected => { calls.stop++; return stop(selected); };
  f.manager.runtimes.set(f.manager.key(project), bounded);
  t.after(() => f.manager.closeAll());
  f.upstream.on("request", (_req, res) => { calls.http++; res.writeHead(200, { "content-type": "application/json" }); res.end('{"history":true}'); });

  assert.equal(await f.manager.start(sourceProject), bounded, "same-workspace read startup must reuse its runtime");
  const denied = await fetch(`${f.base}/`, { headers: { cookie: f.cookie } });
  assert.equal(denied.status, 423);
  assert.ok((await denied.text()).includes("项目正忙，请稍后再试"));
  const socketDenied = f.connect(); assert.equal(await socketDenied.opened, 423);
  assert.deepEqual(calls, { stop: 0, spawn: 0, close: 0, http: 0 });
  assert.equal(f.manager.runtimes.get(f.manager.key(project)), bounded);
  assert.equal(f.manager.boundedRuntimeScope(project).runId, "source_reserved");

  assert.equal(await f.manager.endBoundedRuntime(sourceProject, "source_reserved"), true);
  assert.equal(calls.stop, 1); assert.equal(calls.close, 1);
  const history = await fetch(`${f.base}/`, { headers: { cookie: f.cookie } });
  assert.equal(history.status, 200); assert.deepEqual(await history.json(), { history: true });
  const socket = f.connect(); assert.equal(await socket.opened, 101);
  socket.send(open("history-after-release", "session/page", { request: { sessionId: "source-session" } }));
  assert.equal((await socket.next()).type, "item");
  assert.equal(calls.spawn, 1, "the HTTP and mux readers reuse one ordinary runtime after release");
  assert.equal(calls.stop, 1);
});

// Source-derived contract: @deepseek-ai/dsh-api-gateway@0.1.5-rc.2,
// lib/client.js:105-146. Its native parser requires these exact keys and a
// record for details; a malformed error closes the shared carrier with 4002.
function assertNativeError(frame, streamId, code) {
  assert.deepEqual(Object.keys(frame).sort(), ["error", "streamId", "type"]);
  assert.equal(frame.type, "error");
  assert.equal(frame.streamId, streamId);
  assert.deepEqual(Object.keys(frame.error).sort(), ["code", "details", "message"]);
  assert.equal(frame.error.code, code);
  assert.equal(typeof frame.error.message, "string");
  assert.deepEqual(frame.error.details, {});
}

function pauseUpgradeRevalidation(t, f) {
  let resume;
  let entered;
  const paused = new Promise((resolve) => { entered = resolve; });
  const proceed = new Promise((resolve) => { resume = resolve; });
  const ensureSessionUser = f.store.ensureSessionUser.bind(f.store);
  let calls = 0;
  f.store.ensureSessionUser = async (...args) => {
    if (++calls === 2) { entered(); await proceed; }
    return ensureSessionUser(...args);
  };
  t.after(() => resume());
  return { paused, resume };
}

test("mux rejects unauthenticated, forged/expired cookies and foreign or missing Origins", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  for (const [headers, status] of [
    [{ Cookie: "" }, 401], [{ Cookie: `${f.config.sessionCookieName}=forged` }, 401],
    [{ Origin: "https://foreign.example" }, 403], [{ Origin: "null" }, 403], [{ Origin: "" }, 403],
  ]) assert.equal(await f.connect(headers).opened, status);
  f.session.expiresAt = Date.now() - 1;
  assert.equal(await f.connect().opened, 401);
  assert.equal(f.handshakes.length, 0);
});

test("HTTP mutation accepts only the exact UI or shell Origin", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  for (const origin of ["https://foreign.example", "null", "", `${UI_ORIGIN}/path`, "https://science.example:8444"]) {
    const response = await fetch(`${f.base}/api/session/create`, { method: "POST", headers: { Cookie: f.cookie, Origin: origin } });
    assert.equal(response.status, 403, origin);
  }
  for (const origin of [UI_ORIGIN, SHELL_ORIGIN]) {
    const response = await fetch(`${f.base}/api/session/create`, { method: "POST", headers: { Cookie: f.cookie, Origin: origin } });
    assert.equal(response.status, 200);
  }
});

test("mux denies forbidden logical methods per stream while allowing native read and cancel frames", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect({ Authorization: "Bearer browser-secret", "x-api-key": "browser-secret" });
  assert.equal(await c.opened, 101);
  const subscription = open("events", "$events");
  c.send(subscription);
  assert.equal((await c.next()).value.reached, "$events");
  c.send(open("denied", "settings/update"));
  assertNativeError(await c.next(), "denied", "runtime_ui_method_denied");
  assert.deepEqual(await c.next(), { type: "end", streamId: "denied" });
  const event = { type: "item", streamId: "events", value: { sequence: 1 } };
  [...f.peers][0].send(JSON.stringify(event));
  assert.deepEqual(await c.next(), event);
  const pong = once(c.ws, "pong");
  c.ws.ping("after-policy-error");
  assert.equal(String((await pong)[0]), "after-policy-error");
  const allowed = open("read", "session/page", { sessionId: "s1" });
  c.send(allowed);
  assert.deepEqual(await c.next(), { type: "item", streamId: "read", value: { reached: "session/page" } });
  const cancel = { type: "cancel", streamId: "read" };
  c.send(cancel);
  assert.deepEqual(await c.next(), { type: "end", streamId: "read" });
  const control = open("control", "session/cancel", { sessionId: "s1" });
  c.send(control);
  assert.equal((await c.next()).value.reached, "session/cancel");
  assert.deepEqual(f.received, [subscription, allowed, cancel, control]);
  assert.equal(c.ws.readyState, WebSocket.OPEN);
  assert.equal(f.handshakes[0].cookie, "kernel_auth=internal-only");
  assert.equal(f.handshakes[0].host, "kernel.local");
  assert.equal(f.handshakes[0].authorization, undefined);
  assert.equal(f.handshakes[0]["x-api-key"], undefined);
});

test("mux refuses spending at admission and preserves already available reads", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { userDailySpendLimit: 10 });
  await mkdir(path.join(f.dataDir, ".openscience"), { recursive: true });
  await writeFile(path.join(f.dataDir, ".openscience", "usage.jsonl"), `${JSON.stringify({
    at: new Date().toISOString(), resourceType: "model", userId: "dev", projectId: "default", cost: 40, currency: "CNY", priced: true,
  })}\n`);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  c.send(open("read", "session/page"));
  assert.equal((await c.next()).type, "item");
  c.send(open("spend", "session/prompt", { sessionId: "s1", prompt: "no model may run" }));
  assertNativeError(await c.next(), "spend", "credits_daily_limit_reached");
  assert.deepEqual(await c.next(), { type: "end", streamId: "spend" });
  const page = { type: "item", streamId: "read", value: { sequence: 2 } };
  [...f.peers][0].send(JSON.stringify(page));
  assert.deepEqual(await c.next(), page);
  c.send({ type: "cancel", streamId: "read" });
  assert.deepEqual(await c.next(), { type: "end", streamId: "read" });
  assert.deepEqual(f.received.map((frame) => frame.type), ["open", "cancel"]);
  assert.equal(f.received[0].endpoint, "session/page");
  assert.equal(c.ws.readyState, WebSocket.OPEN);
});

test("a turn typed into the kernel's own window asks the research allowance before it begins, on both transports, and a steer is never refused for it", { timeout: 5000 }, async (t) => {
  // A turn begun here never passes through the dispatch route, so the allowance
  // is asked at the one method that begins a turn. Work already under way is
  // not cut off for a balance: a steer is that turn's own message.
  /** @type {{ sessionId: string, mode: string | undefined }[]} */
  const asked = [];
  let allowance = false;
  const balanceGate = async (/** @type {any} */ project, /** @type {any} */ payload) => {
    asked.push({ sessionId: payload?.args?.request?.sessionId, mode: payload?.args?.request?.mode });
    assert.equal(project.id, "default", "the gate is told whose project the turn is in");
    if (!allowance) {
      const refusal = new HttpError(402, "simulated_credits_exhausted", "The simulated allowance is too low.");
      refusal.readerMessage = allowanceRefusalSentence({ simulated: true, balanceCny: 3.5, estimateCny: 6 });
      throw refusal;
    }
  };
  const f = await fixture(t, {}, {}, { balanceGate });
  const prompt = (streamId, mode) => open(streamId, "session/prompt",
    { request: { requestId: streamId, sessionId: "s-allowance", ...(mode ? { mode } : {}), content: [{ type: "text", text: "做一个系统综述" }] } });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  // A turn that begins — plain, or queued as a turn of its own — is asked, and refused with the code that says 模拟.
  for (const [streamId, mode] of [["begin", undefined], ["queued", "queue"]]) {
    c.send(prompt(streamId, mode));
    const refused = await c.next();
    assertNativeError(refused, streamId, "simulated_credits_exhausted");
    // What the kernel's window prints: Chinese, says the allowance is simulated and too low, by how much, and where to top up.
    assert.equal(refused.error.message, "模拟额度不足，这次没有开始：可用模拟额度 3.50 灵豆，这件事预计至少需要 6.00 灵豆。到“设置 → 额度”做一次模拟充值后即可继续。");
    assert.deepEqual(await c.next(), { type: "end", streamId });
  }
  assert.deepEqual(f.received, [], "nothing reached the kernel");
  // The kernel answers a prompt it accepted with an end; until then the proxy holds that prompt's admission.
  const answered = async (/** @type {string} */ streamId) => {
    for (const peer of f.peers) peer.send(JSON.stringify({ type: "end", streamId }));
    assert.equal((await c.next()).type, "end");
  };
  // A steer into a running turn is not asked, and reaches the kernel exactly as sent.
  const steer = prompt("steer", "steer");
  c.send(steer);
  assert.equal((await c.next()).type, "item");
  await answered("steer");
  assert.deepEqual(f.received, [steer]);
  assert.deepEqual(asked.map((entry) => entry.mode), [undefined, "queue"], "the steer was never asked");
  // Reading is not spending.
  c.send(open("read", "session/page"));
  assert.equal((await c.next()).type, "item");
  assert.equal(asked.length, 2);
  // HTTP: the same method, the same refusal, and a steer passes.
  const http = (requestId, mode) => fetch(`${f.base}/api/session/prompt`, { method: "POST",
    headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: requestId, method: "session/prompt",
      payload: { args: { request: { requestId, sessionId: "s-allowance", ...(mode ? { mode } : {}), content: [{ type: "text", text: "再做一个" }] } } } }) });
  const httpRefusal = await http("http-begin");
  assert.equal(httpRefusal.status, 402);
  assert.match(await httpRefusal.text(), /可用模拟额度 3\.50 灵豆/, "the page-served refusal says the same words");
  assert.equal((await http("http-steer", "steer")).status, 200);
  assert.deepEqual(asked.map((entry) => entry.mode), [undefined, "queue", undefined], "only the turn that begins was asked, on HTTP too");
  // With an allowance the same turn begins.
  allowance = true;
  const begin = prompt("funded");
  c.send(begin);
  assert.equal((await c.next()).type, "item");
  await answered("funded");
  assert.deepEqual(f.received.at(-1), begin);
  assert.equal((await http("http-funded")).status, 200);
});

test("a revoked session terminates both mux peers before another operation", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  await f.store.logout({ headers: { cookie: f.cookie } });
  const closed = once(c.ws, "close");
  c.send(open("revoked", "session/page"));
  assert.equal((await c.next()).error?.code, "unauthorized");
  assert.equal((await closed)[0], 1008);
  assert.deepEqual(f.received, []);
});

for (const operation of ["selected", "other-sessions"]) {
  test(`account ${operation} revocation stops an already-open native socket and new frame requests`, { timeout: 5000 }, async t => {
    const f = await fixture(t);
    const c = f.connect();
    assert.equal(await c.opened, 101);
    let otherCookie;
    await f.store.createSession(f.user, { headers: {}, socket: {} }, {
      getHeader() {}, setHeader(_name, value) { otherCookie = String(value).split(";")[0]; },
    });
    const otherRequest = { headers: { cookie: otherCookie } };
    const page = await f.store.listAuthSessions(f.user.id, { headers: { cookie: f.loginCookie } }, { limit: 25, before: null });
    if (operation === "selected") await f.store.revokeAuthSession(f.user.id, otherRequest, page.items.find(row => row.current).id);
    else assert.equal((await f.store.revokeOtherAuthSessions(f.user.id, otherRequest)).revoked, 1);
    const closed = once(c.ws, "close");
    c.send(open("revoked-by-account", "session/page"));
    assert.equal((await c.next()).error?.code, "unauthorized");
    assert.equal((await closed)[0], 1008);
    assert.deepEqual(f.received, []);
    const frameRequest = await fetch(`${f.base}/api/session/list`, {
      method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN }, body: "{}",
    });
    assert.equal(frameRequest.status, 401);
    assert.equal((await f.store.ensureSessionUser(otherRequest, {}, { allowDevAuth: false })).user.id, f.user.id);
  });
}

test("oversized mux messages terminate without reaching the kernel", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { maxJsonBytes: 1024 });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  const closed = once(c.ws, "close");
  c.send(open("large", "session/prompt", { prompt: "x".repeat(2048) }));
  assert.equal((await closed)[0], 1009);
  assert.deepEqual(f.received, []);
});

test("native follow responses have an independent 32 MiB budget and preserve later streams", { timeout: 10000 }, async (t) => {
  const f = await fixture(t, { maxJsonBytes: 2 * 1024 * 1024 });
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open("follow", "session/follow", { sessionId: "large-session", limit: 500, minTurns: 2 }));
  await c.next();
  const snapshot = { type: "snapshot", records: Array.from({ length: 2900 }, (_, index) => ({ id: `record-${index}`, content: "研".repeat(2050) })) };
  const large = { type: "item", streamId: "follow", value: snapshot };
  const wire = JSON.stringify(large);
  assert.ok(Buffer.byteLength(wire) > 17 * 1024 * 1024);
  const result = Promise.race([c.next(), once(c.ws, "close").then(([code, reason]) => ({ closed: code, reason: String(reason) }))]);
  [...f.peers][0].send(wire);
  const received = await result;
  assert.equal(received.type, "item", `follow failed: ${received.closed} ${received.reason}`);
  assert.deepEqual(received.value, snapshot);
  c.send({ type: "cancel", streamId: "follow" });
  assert.equal((await c.next()).type, "end");
  c.send(open("small", "session/page", { sessionId: "other-session" }));
  assert.equal((await c.next()).value.reached, "session/page");
  assert.equal(c.ws.readyState, WebSocket.OPEN);
});

test("upstream UTF-8 payload overflow closes with the named 1009 limit", { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open("follow", "session/follow")); await c.next();
  const limit = 32 * 1024 * 1024;
  const wire = JSON.stringify({ type: "item", streamId: "follow", value: "研".repeat(Math.ceil(limit / 3)) });
  assert.ok(wire.length < limit); assert.ok(Buffer.byteLength(wire) > limit);
  const closed = once(c.ws, "close");
  [...f.peers][0].send(wire);
  const [code, reason] = await closed;
  assert.equal(code, 1009); assert.equal(String(reason), "runtime_ui_response_limit");
  await eventually(() => f.peers.size === 0 && f.manager.activeProxyCount() === 0);
});

test("mux connection quotas are held until close and then released", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { maxRuntimeProxyConnections: 1, maxRuntimeProxyConnectionsPerProject: 1 });
  const first = f.connect();
  assert.equal(await first.opened, 101);
  assert.equal(await f.connect().opened, 429);
  const closed = once(first.ws, "close");
  first.ws.close();
  await closed;
  assert.equal(await f.connect().opened, 101);
});

test("disabling business limits admits multiple authenticated muxes and still enforces frame policy", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { businessRateLimitsEnabled: false, maxRuntimeProxyConnections: 1, maxRuntimeProxyConnectionsPerProject: 1 });
  const first = f.connect();
  assert.equal(await first.opened, 101);
  const second = f.connect();
  assert.equal(await second.opened, 101);
  assert.equal(f.manager.activeProxyCountForProject(f.project), 2);
  assert.deepEqual(f.manager.statsAll().proxy.limits, { maxGlobal: null, maxPerProject: null });
  assert.equal(await f.connect({ Cookie: "" }).opened, 401);
  second.send(open("denied", "workspace/initializeDefault"));
  assert.equal((await second.next()).error?.code, "runtime_ui_method_denied");
  assert.deepEqual(f.received, []);
});

test("every deployment method uses the same denial policy on HTTP and mux", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect({ Origin: SHELL_ORIGIN });
  assert.equal(await c.opened, 101);
  const methods = [...RUNTIME_UI_DENIED_METHODS, ...RUNTIME_UI_DENIED_NAMESPACES.map((namespace) => `${namespace}/update`)];
  for (const [index, endpoint] of methods.entries()) {
    const response = await fetch(`${f.base}/api/${endpoint}`, { method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
    assert.equal((await response.json()).error?.code, "runtime_ui_method_denied", endpoint);
    c.send(open(String(index), endpoint));
    assert.equal((await c.next()).error?.code, "runtime_ui_method_denied", endpoint);
    assert.equal((await c.next()).type, "end");
  }
  assert.deepEqual(f.received, []);
});

test("a new project's first open is told there is no default workspace to make, not refused", { timeout: 5000 }, async (t) => {
  // 0.1.7's page asks for a default workspace under the host's Documents
  // directory when the runtime has no workspace and no session. The kernel
  // never sees it; the page gets the kernel's own "ineligible" reply.
  const f = await fixture(t);
  const call = { type: "client-request", rpcId: "rpc-1", method: "workspace/initializeDefault", payload: { args: {} } };
  const response = await fetch(`${f.base}/api/workspace/initializeDefault`, {
    method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN, "content-type": "application/json" }, body: JSON.stringify(call),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { type: "server-response", rpcId: "rpc-1", result: { ok: true } });
  assert.ok(isDeniedRuntimeUiMethod("workspace/initializeDefault"), "still never forwarded");
  assert.deepEqual(f.started, [], "the kernel was not reached, nor started");
  for (const body of ["", "{", JSON.stringify({ ...call, method: "workspace/create" }), JSON.stringify({ ...call, rpcId: "" })]) {
    const refused = await fetch(`${f.base}/api/workspace/initializeDefault`, { method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN }, body });
    assert.equal((await refused.json()).error?.code, "runtime_ui_method_denied", body);
  }
});

/**
 * A fake kernel for the settings read: every request it sees is recorded, and it answers with `answer(call)`.
 * @param {any} f @param {(call: any) => { status?: number, contentType?: string, body: string }} answer
 */
function settingsKernel(f, answer) {
  const seen = [];
  f.manager.proxy = RuntimeManager.prototype.proxy.bind(f.manager);
  f.upstream.on("request", (req, res) => {
    const parts = [];
    req.on("data", (part) => parts.push(part));
    req.on("end", () => {
      const call = JSON.parse(Buffer.concat(parts).toString("utf8") || "null");
      seen.push({ path: req.url, call });
      const { status = 200, contentType = "application/json", body } = answer(call);
      res.writeHead(status, { "content-type": contentType });
      res.end(body);
    });
  });
  return seen;
}

/** @param {any} f @param {string} method @param {string} body */
const postSettings = (f, method, body) => fetch(`${f.base}/api/${method}`, {
  method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN, "content-type": "application/json" }, body,
});

const settingsRead = (rpcId = "r1") => ({ type: "client-request", rpcId, method: RUNTIME_UI_SETTINGS_READ, payload: { args: {} } });

test("a scoped frame receives only fixed read-only chat presentation, without forwarding settings", { timeout: 10000 }, async (t) => {
  const shared = { allowed: true, inputs: [], locked: false, resolutions: [] };
  const f = await fixture(t, {}, {}, { shared });
  let forwarded = 0;
  f.manager.proxy = async () => { forwarded += 1; throw new Error("settings must not reach the kernel"); };
  const answer = await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify(settingsRead("scoped")));
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get("cache-control"), "private, no-store");
  assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
  const body = await answer.json();
  assert.equal(body.rpcId, "scoped");
  assert.deepEqual(body.result.value.namespaces.map(view => view.ns), ["ui-chat"]);
  assert.deepEqual(body.result.value.namespaces[0].value, CHAT_PRESENTATION);
  assert.equal(body.result.value.writable, false);
  assert.equal(body.result.value.hasDocument, false);
  assert.deepEqual(Object.keys(body.result.value).sort(), ["hasDocument", "namespaces", "writable"]);
  assert.deepEqual(Object.keys(body.result.value.namespaces[0]).sort(), ["applies", "autoGenerate", "ns", "revision", "schema", "secrets", "value"]);
  assert.equal(forwarded, 0);
  for (const call of [
    { ...settingsRead(), payload: { args: { ns: "llm-deepseek" } } },
    { ...settingsRead(), extra: true },
    { ...settingsRead(), rpcId: "" },
  ]) assert.equal((await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify(call))).status, 403);
  assert.equal((await postSettings(f, `${RUNTIME_UI_SETTINGS_READ}?ignored=1`, JSON.stringify(settingsRead()))).status, 403);
  assert.equal((await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify({ ...settingsRead(), extra: "x".repeat(17000) }))).status, 413);
  assert.equal((await fetch(`${f.base}/api/${RUNTIME_UI_SETTINGS_READ}`, { headers: { Cookie: f.cookie, Origin: UI_ORIGIN } })).status, 403);
  assert.equal((await fetch(`${f.base}/api/${RUNTIME_UI_SETTINGS_READ}`, { method: "POST", headers: { Cookie: f.cookie, Origin: "https://other.example" }, body: JSON.stringify(settingsRead()) })).status, 403);
  assert.equal((await postSettings(f, "settings/mutate", JSON.stringify({ type: "client-request", rpcId: "w", method: "settings/mutate", payload: { args: {} } }))).status, 403);
  f.manager.runtimeGeneration = () => null;
  assert.equal((await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify(settingsRead()))).status, 403, "a missing runtime generation is not silently accepted");
  f.manager.runtimeGeneration = () => "generation";
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open("settings", RUNTIME_UI_SETTINGS_READ));
  assert.equal((await c.next()).error?.code, "runtime_ui_method_denied");
  assert.equal((await c.next()).type, "end");
  shared.allowed = false;
  assert.equal((await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify(settingsRead()))).status, 403);
  assert.equal(forwarded, 0);
});

test("scoped settings performs its final authority check after the second frame resolution", { timeout: 10000 }, async (t) => {
  for (const change of ["membership", "generation"]) {
    const shared = { allowed: true, inputs: [], locked: false, resolutions: [], beforeAuthority: null };
    const f = await fixture(t, {}, {}, { shared });
    let generation = "before";
    f.manager.runtimeGeneration = () => generation;
    shared.beforeAuthority = async () => { if (change === "membership") shared.allowed = false; else generation = "after"; };
    assert.equal((await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify(settingsRead(change)))).status, 403, change);
    assert.ok(shared.resolutions.length >= 2, "the final check happens after full frame revalidation");
  }
});

test("a scoped settings response rechecks membership, runtime generation and frame release after a slow body", { timeout: 10000 }, async (t) => {
  for (const change of ["membership", "generation", "release"]) {
    const shared = { allowed: true, inputs: [], locked: false, resolutions: [] };
    const f = await fixture(t, {}, {}, { shared });
    let generation = "before", generationReads = 0, bodyAccepted = false;
    f.manager.runtimeGeneration = () => { generationReads += 1; return generation; };
    let forwarded = 0;
    f.manager.proxy = async () => { forwarded += 1; };
    const body = JSON.stringify(settingsRead(change));
    const outcome = new Promise((resolve) => {
      const request = requestHttp(`${f.base}/api/${RUNTIME_UI_SETTINGS_READ}`, { method: "POST", headers: {
        Cookie: f.cookie, Origin: UI_ORIGIN, "content-type": "application/json", "content-length": Buffer.byteLength(body),
      } }, response => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
      request.on("error", () => resolve("closed"));
      request.write(body.slice(0, 4));
      void (async () => {
        await within(3000, () => generationReads >= 2, "the authorized request did not begin reading its body");
        bodyAccepted = true;
        if (change === "membership") shared.allowed = false;
        if (change === "generation") generation = "after";
        if (change === "release") await f.ui.releaseFrame(f.frame.frameId, f.user.id);
        request.end(body.slice(4));
      })().catch(() => request.destroy());
    });
    assert.notEqual(await outcome, 200, change);
    assert.equal(bodyAccepted, true, change);
    assert.equal(forwarded, 0, change);
  }
});

test("the chat's presentation reaches the page through the one settings read, and the rest of the kernel's document does not", { timeout: 5000 }, async (t) => {
  // A hosted conversation drew the web client's default work details (`detailed`: every step flat while the turn runs)
  // because the page's only settings read was denied with the namespace (2026-10-28). The kernel's answer is the recorded
  // one (packages/contracts/dsh/fixtures, a live 0.2.2-rc.1 with the profile's `ui-chat` values in its patch): 21 views,
  // among them the model provider, the web tools' endpoints, the sandbox and the permission table.
  const recorded = await readFile(new URL("../../../packages/contracts/dsh/fixtures/settings-describe.json", import.meta.url), "utf8");
  const views = JSON.parse(recorded).result.value.namespaces;
  assert.ok(views.length > 1 && views.some((view) => view.ns === "llm-deepseek"), "the recording is the whole document");
  const f = await fixture(t);
  const seen = settingsKernel(f, () => ({ body: recorded }));
  const response = await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify(settingsRead("r1")));
  assert.equal(response.status, 200);
  const text = await response.text();
  const answer = JSON.parse(text);
  assert.deepEqual(answer, {
    type: "server-response", rpcId: "r1",
    result: { ok: true, value: { writable: false, hasDocument: false, namespaces: views.filter((view) => ["ui-chat", "ui-settings"].includes(view.ns)) } },
  });
  // `ui-settings` is the developer-tools boolean the page reads for the trajectory tab: absent, the page reads false.
  assert.deepEqual(answer.result.value.namespaces.find((/** @type {any} */ view) => view.ns === "ui-settings").value, { enabled: true });
  // What the chat adopts is `value`, and it is the profile's.
  const chatView = answer.result.value.namespaces.find((/** @type {any} */ view) => view.ns === "ui-chat");
  assert.deepEqual(
    { transcriptView: chatView.value.transcriptView, linkOpening: chatView.value.linkOpening },
    CHAT_PRESENTATION,
  );
  for (const leaked of ["llm-deepseek", "bash-sandbox", "permission", "api.deepseek.com", "DEEPSEEK_API_KEY"]) {
    assert.equal(text.includes(leaked), false, `${leaked} is not the page's to read`);
  }
  assert.deepEqual(seen, [{ path: "/api/settings/describe", call: settingsRead("r1") }], "the kernel got the page's call as it was sent");
  assert.ok(isDeniedRuntimeUiMethod(RUNTIME_UI_SETTINGS_READ), "the namespace stays denied: this is an exception on one transport, not an opening");
  assert.deepEqual(RUNTIME_UI_READABLE_SETTINGS, ["ui-chat", "ui-settings"]);
});

test("anything but the exact settings read is refused before the kernel, and every settings write stays refused", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const seen = settingsKernel(f, () => ({ body: "{}" }));
  const call = settingsRead();
  for (const body of ["", "{", "null", JSON.stringify({ ...call, payload: {} }), JSON.stringify({ ...call, payload: { args: { ns: "llm-deepseek" } } }),
    JSON.stringify({ ...call, rpcId: "" }), JSON.stringify({ ...call, rpcId: "r".repeat(129) }), JSON.stringify({ ...call, method: "settings/mutate" }),
    JSON.stringify({ ...call, extra: true }), JSON.stringify({ ...call, payload: { args: {}, more: 1 } })]) {
    const refused = await postSettings(f, RUNTIME_UI_SETTINGS_READ, body);
    assert.equal(refused.status, 403, body);
    assert.equal((await refused.json()).error?.code, "runtime_ui_method_denied", body);
  }
  const fetched = await fetch(`${f.base}/api/${RUNTIME_UI_SETTINGS_READ}`, { headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
  assert.equal(fetched.status, 403, "a GET is not the read");
  for (const [method, args] of [["settings/mutate", { ns: "ui-chat", ops: [{ op: "set", path: ["transcriptView"], value: "detailed" }] }],
    ["settings/update", { ns: "ui-chat", patch: { transcriptView: "detailed" } }], ["settings/replace", { ns: "ui-chat", section: {} }], ["settings/openSettingsDocument", {}]]) {
    const refused = await postSettings(f, method, JSON.stringify({ type: "client-request", rpcId: "w", method, payload: { args } }));
    assert.equal(refused.status, 403, method);
    assert.equal((await refused.json()).error?.code, "runtime_ui_method_denied", method);
  }
  assert.deepEqual(seen, [], "the kernel was asked nothing");
});

test("a kernel answer the projection does not recognise is refused, never forwarded", { timeout: 5000 }, async (t) => {
  const view = { ns: "ui-chat", autoGenerate: false, schema: { uid: 1, refs: {} }, value: { transcriptView: "standard" }, applies: "live", secrets: [], revision: 0 };
  const document = (namespaces, rpcId = "r1") => JSON.stringify({ type: "server-response", rpcId, result: { ok: true, value: { writable: true, hasDocument: true, namespaces } } });
  const cases = {
    failure: { body: JSON.stringify({ type: "server-response", rpcId: "r1", result: { ok: false, error: { code: "gateway/internal", message: "settings service is absent", details: {} } } }) },
    "another call's answer": { body: document([view], "r2") },
    "not JSON": { contentType: "text/html", body: document([view]) },
    "not a success status": { status: 500, body: document([view]) },
    "no namespace list": { body: JSON.stringify({ type: "server-response", rpcId: "r1", result: { ok: true, value: { writable: true } } }) },
    "a readable view without its value": { body: document([{ ...view, value: undefined }]) },
    "a readable view twice": { body: document([view, view]) },
    "a secret slot of another shape": { body: document([{ ...view, secrets: [{ path: "apiKey", set: true }] }]) },
  };
  const f = await fixture(t);
  let current = "";
  const seen = settingsKernel(f, () => cases[current]);
  for (const name of Object.keys(cases)) {
    current = name;
    const refused = await postSettings(f, RUNTIME_UI_SETTINGS_READ, JSON.stringify(settingsRead("r1")));
    assert.equal(refused.status, 403, name);
    const text = await refused.text();
    assert.equal(JSON.parse(text).error?.code, "runtime_ui_method_denied", name);
    assert.equal(text.includes("settings service is absent") || text.includes("standard"), false, name);
  }
  assert.equal(seen.length, Object.keys(cases).length, "each was asked of the kernel once and refused on the way back");
  // A document with no readable namespace is still an answer: the page keeps its own default.
  assert.equal(runtimeUiSettingsAnswer({ rpcId: "r1" }, { status: 200, contentType: "application/json; charset=utf-8", body: document([{ ...view, ns: "llm-deepseek" }]) }),
    JSON.stringify({ type: "server-response", rpcId: "r1", result: { ok: true, value: { writable: false, hasDocument: false, namespaces: [] } } }));
});

test("the multiplexed socket keeps refusing the settings read: the page makes it over HTTP", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect({ Origin: SHELL_ORIGIN });
  assert.equal(await c.opened, 101);
  c.send({ type: "open", streamId: "s1", endpoint: RUNTIME_UI_SETTINGS_READ, payload: { args: {} } });
  assert.equal((await c.next()).error?.code, "runtime_ui_method_denied");
  assert.equal((await c.next()).type, "end");
  assert.deepEqual(f.received, []);
});

test("the page's question whether the host has a desktop is answered here, and the routes that would act on a yes stay refused", { timeout: 5000 }, async (t) => {
  // The kernel's page asks `GET /api/present.host` before it draws the cards of
  // the files a turn handed over with `present`. It is not a
  // `<namespace>/<method>` path, so the method gate refused it as malformed and
  // every reply with a handed-over file carried 「无法读取主机桌面信息 · 重试」
  // (seen on a real kernel behind this proxy, 2026-10-12). The answer is this
  // surface's and it is the true one: no desktop, so the card previews the file
  // in the page's own sidebar. The kernel is not asked — its answer names the
  // runtime container's host.
  const f = await fixture(t);
  const forwarded = [];
  f.manager.proxy = async (req, res) => { forwarded.push(new URL(req.url, "http://ui.local").pathname); res.writeHead(200); res.end("{}"); };
  const host = await fetch(`${f.base}/api/present.host`, { headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
  assert.equal(host.status, 200);
  assert.deepEqual(await host.json(), { name: "EviMed", available: false, fileManager: null });
  // Opening a file or a folder with an application of the serving host is the
  // `open-in-app` class of action: still not a method, still refused.
  for (const [method, route] of [["POST", "/api/present.open"], ["POST", "/api/changes.open"], ["POST", "/api/present.host"], ["GET", "/api/present%2Ehost"]]) {
    const response = await fetch(`${f.base}${route}`, { method, headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
    assert.equal(response.status, 400, `${method} ${route} answered ${response.status}`);
    // A call is told the named refusal; a page navigation is shown a notice document instead.
    if (method === "POST") assert.match(await response.text(), /runtime_ui_endpoint_invalid/, `${method} ${route}`);
  }
  assert.deepEqual(forwarded, [], "nothing reached the runtime");
  assert.deepEqual(f.started, [], "and nothing started one");
});

test("a kernel route that is not a method is refused by path, and ordinary assets still pass", { timeout: 5000 }, async (t) => {
  // 0.1.5 mounted `/open-in-app/{apps,icon,open}` on the kernel's web server.
  // They are not `/api/<namespace>/<name>`, so the method gate never sees them,
  // and `open` launches an application on the machine running the kernel --
  // here, this project's container. Probed against a live 0.1.5-rc.2 kernel:
  // unpatched it answers 401 (the route exists); with the hosted profile's
  // `open-in-app` row disabled it answers 404.
  const f = await fixture(t);
  const forwarded = [];
  f.manager.proxy = async (req, res) => { forwarded.push(new URL(req.url, "http://ui.local").pathname); res.writeHead(200); res.end("{}"); };
  for (const route of ["/open-in-app/apps", "/open-in-app/icon", "/open-in-app/open", "/open-in-app/", "/open-in-app"]) {
    const response = await fetch(`${f.base}${route}`, { method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
    assert.equal(response.status, 403, route);
    assert.equal((await response.json()).error?.code, "runtime_ui_method_denied", route);
  }
  // The disguise the `/api/` check already decodes for, applied to this half.
  const escaped = await fetch(`${f.base}/%6Fpen-in-app/open`, { method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
  assert.equal(escaped.status, 403, "a percent-escaped spelling is the same route");
  assert.deepEqual(forwarded, [], "nothing reached the runtime");

  // The control, and the reason this is a prefix list rather than a blanket
  // refusal of everything outside `/api/`: the application's own document,
  // assets and plugin bundles are non-API paths and must still be forwarded. A
  // rule that took those down would pass the assertions above and ship a blank
  // page.
  const assets = ["/", "/assets/index-4f2a.js", "/plugins/??@deepseek-ai/dsh-client-ui-chat"];
  for (const asset of assets) {
    const response = await fetch(`${f.base}${asset}`, { headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
    assert.equal(response.status, 200, asset);
  }
  // The recorded paths still carry this frame's prefix, which is what the proxy
  // forwards; the assertion is that all three arrived and none was the route.
  assert.equal(forwarded.length, assets.length);
  for (const [index, asset] of assets.entries()) {
    assert.ok(forwarded[index].startsWith(f.frame.prefix), forwarded[index]);
    assert.ok(asset === "/" || forwarded[index].includes(asset.split("?")[0].slice(1)), `${forwarded[index]} is not ${asset}`);
  }
});

test("a workspace-file read is held to the workspace on both transports, and the feedback namespace stays refused", { timeout: 5000 }, async (t) => {
  // `workspaceFiles/{read,readAll,readBytes,stat,readRelated}` resolve a path
  // against the workspace as cwd and never confine it -- upstream's own
  // parameter docs say "files outside it are allowed". Until 2026-09-22 the
  // whole namespace was refused, which took the kernel's file tree and
  // previews with it; now the proxy refuses the path, not the method
  // (`runtimeUiWorkspacePathRefusal`). `sessionFeedback/record` is
  // `messageFeedback` under its session-scoped name and stays refused.
  const f = await fixture(t);
  const c = f.connect({ Origin: SHELL_ORIGIN });
  assert.equal(await c.opened, 101);
  const arrived = [];
  f.manager.proxy = async (req, res) => { arrived.push([new URL(req.url, "http://ui.local").pathname, req.__openScienceProxyBody?.toString("utf8") ?? null]); res.writeHead(200); res.end("{}"); };
  const project = await f.store.requireProject(f.user, "default");
  // Kernel paths are POSIX even when the control-plane fixture runs on Windows.
  const root = "/workspace";
  f.manager.runtimeWorkspaceRoot = () => root;
  assert.ok(root.startsWith("/"), "the fixture's workspace root is absolute");
  for (const file of ["deliverables/report.md", "a.html", "img/b.png", "reports/report.html", "images/chart.png", "reports/chart.png"]) {
    await mkdir(path.dirname(path.join(project.workspaceDir, file)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, file), "workspace content");
  }
  const escaped = path.join(f.dataDir, "private-files");
  await mkdir(escaped);
  await writeFile(path.join(escaped, "image.png"), "private bytes");
  await writeFile(path.join(escaped, "report.html"), "private document");
  await symlink(escaped, path.join(project.workspaceDir, "linked"), process.platform === "win32" ? "junction" : "dir");
  const call = (endpoint, args) => fetch(`${f.base}/api/${endpoint}`, {
    method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "r1", method: endpoint, payload: { args } }),
  });
  const inside = [
    ["officeKit/render", { workspaceFileScopeId: "s", path: "deliverables/report.docx", priority: "foreground" }],
    ["workspaceFiles/read", { workspaceFileScopeId: "s", path: `${root}/deliverables/report.md`, range: {} }],
    ["workspaceFiles/readAll", { workspaceFileScopeId: "s", path: "deliverables/report.md" }],
    ["workspaceFiles/list", { workspaceFileScopeId: "s", path: root }],
    ["workspaceFiles/readRelated", { workspaceFileScopeId: "s", path: `${root}/a.html`, relativePath: "img/b.png" }],
    ["workspaceFiles/readBytes", { sessionId: "s", path: "../images/chart.png", options: { baseFile: `${root}/reports/report.html` } }],
    ["workspaceFiles/readBytes", { sessionId: "s", path: "./chart.png", options: { baseFile: "reports/report.html" } }],
  ];
  for (const [index, [endpoint, args]] of inside.entries()) {
    assert.equal((await call(endpoint, args)).status, 200, `${endpoint} inside the workspace is forwarded`);
    c.send(open(`in${index}`, endpoint, args));
    assert.deepEqual((await c.next()).value, { reached: endpoint });
  }
  assert.equal(arrived.length, inside.length);
  assert.ok(arrived.every(([, body], index) => body && body.includes(inside[index][0])), "the body read for the check is the body forwarded");
  const outside = [
    ["officeKit/render", { workspaceFileScopeId: "s", path: "../outside.docx" }],
    ["officeKit/render", { workspaceFileScopeId: "s", path: `${root}/linked/report.docx` }],
    ["workspaceFiles/read", { workspaceFileScopeId: "s", path: "/etc/passwd" }],
    ["workspaceFiles/readBytes", { workspaceFileScopeId: "s", path: `${root}/../secret` }],
    ["workspaceFiles/stat", { workspaceFileScopeId: "s", path: `${root}2/x` }],
    ["workspaceFiles/readRelated", { workspaceFileScopeId: "s", path: `${root}/a.html`, relativePath: "/etc/hosts" }],
    ["workspaceFiles/read", {}],
    ["workspaceFiles/read", { workspaceFileScopeId: "s", path: `${root}/a\\b` }],
    ["workspaceFiles/readBytes", { sessionId: "s", path: "image.png", options: { baseFile: "/etc/report.html" } }],
    ["workspaceFiles/readBytes", { sessionId: "s", path: "../private.png", options: { baseFile: `${root}/report.html` } }],
    ["workspaceFiles/readBytes", { sessionId: "s", path: "%2e%2e/private.png", options: { baseFile: `${root}/reports/report.html` } }],
    ["workspaceFiles/readBytes", { sessionId: "s", path: "image.png", options: [] }],
    ["workspaceFiles/readBytes", { sessionId: "s", path: "image.png", options: { baseFile: `${root}/linked/report.html` } }],
    ["workspaceFiles/readAll", { sessionId: "s", path: `${root}/linked/report.html` }],
  ];
  for (const [index, [endpoint, args]] of outside.entries()) {
    const response = await call(endpoint, args);
    assert.equal(response.status, 403, `${endpoint} ${JSON.stringify(args)}`);
    assert.equal((await response.json()).error?.code, "runtime_ui_method_denied", endpoint);
    c.send(open(`out${index}`, endpoint, args));
    assert.equal((await c.next()).error?.code, "runtime_ui_method_denied", endpoint);
    assert.equal((await c.next()).type, "end");
  }
  const feedback = await fetch(`${f.base}/api/sessionFeedback/record`, { method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN } });
  assert.equal((await feedback.json()).error?.code, "runtime_ui_method_denied");
  c.send(open("fb", "sessionFeedback/record"));
  assert.equal((await c.next()).error?.code, "runtime_ui_method_denied");
  assert.equal((await c.next()).type, "end");
  assert.equal(arrived.length, inside.length, "nothing outside the workspace reached the runtime");
  assert.equal(f.received.filter((frame) => frame.type === "open").length, inside.length);
});

test("a scheduled task from the page is forwarded, and one that would open its conversations outside this project is refused, on both transports", { timeout: 5000 }, async (t) => {
  // The kernel's automation tasks are the product's scheduled tasks (2026-11-04), so `schedule/*` reaches the runtime. `target.create`
  // names where a task's conversations open; the proxy holds it to this workspace and this composition (`runtimeUiScheduleRefusal`).
  const f = await fixture(t);
  const c = f.connect({ Origin: SHELL_ORIGIN });
  assert.equal(await c.opened, 101);
  const arrived = [];
  f.manager.proxy = async (req, res) => { arrived.push([new URL(req.url, "http://ui.local").pathname, req.__openScienceProxyBody?.toString("utf8") ?? null]); res.writeHead(200); res.end("{}"); };
  const root = f.manager.runtimeWorkspaceRoot(await f.store.requireProject(f.user, "default"));
  const call = (endpoint, args) => fetch(`${f.base}/api/${endpoint}`, {
    method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "r1", method: endpoint, payload: { args } }),
  });
  const task = (target) => ({ request: { title: "t", prompt: "p", timing: { kind: "rrule", rrule: "FREQ=DAILY" }, ...(target ? { target } : {}) } });
  const inside = [
    ["schedule/list", { request: { limit: 500 } }],
    ["schedule/create", task()],
    ["schedule/create", task({ kind: "new", create: {} })],
    ["schedule/create", task({ kind: "new_once", create: { cwd: root, agentPreset: "evimed-universal" } })],
    ["schedule/create", task({ kind: "new", create: { cwd: "analysis" } })],
    ["schedule/edit", { request: { id: "sch_1", action: "update", patch: { active: false } } }],
    ["schedule/edit", { request: { id: "sch_1", action: "delete" } }],
  ];
  for (const [index, [endpoint, args]] of inside.entries()) {
    assert.equal((await call(endpoint, args)).status, 200, `${endpoint} ${JSON.stringify(args)} is forwarded`);
    c.send(open(`in${index}`, endpoint, args));
    assert.deepEqual((await c.next()).value, { reached: endpoint });
  }
  assert.equal(arrived.length, inside.length);
  assert.ok(arrived.filter(([pathname]) => /schedule\/(create|edit)$/.test(pathname)).every(([, body]) => body && body.includes("request")), "the body read for the check is the body forwarded");
  const outside = [
    ["schedule/create", task({ kind: "new", create: { cwd: "/etc" } })],
    ["schedule/create", task({ kind: "new", create: { cwd: `${root}/../other` } })],
    ["schedule/create", task({ kind: "new_once", create: { agentPreset: "default" } })],
    ["schedule/create", task({ kind: "new", create: { cwd: root, agentPreset: "other" } })],
    ["schedule/edit", { request: { id: "sch_1", action: "update", patch: { target: { kind: "new", create: { cwd: "/" } } } } }],
    ["schedule/edit", { request: { id: "sch_1", action: "update", patch: { target: { kind: "new", create: { agentPreset: "default" } } } } }],
    ["schedule/create", {}],
    ["schedule/edit", { request: "not an object" }],
  ];
  for (const [index, [endpoint, args]] of outside.entries()) {
    const response = await call(endpoint, args);
    assert.equal(response.status, 403, `${endpoint} ${JSON.stringify(args)}`);
    assert.equal((await response.json()).error?.code, "runtime_ui_method_denied", endpoint);
    c.send(open(`out${index}`, endpoint, args));
    assert.equal((await c.next()).error?.code, "runtime_ui_method_denied", endpoint);
    assert.equal((await c.next()).type, "end");
  }
  assert.equal(arrived.length, inside.length, "nothing that names a destination outside the project reached the runtime");
});

test("a file opened in the kernel's own file panel is noted as opened, on both transports, with a workspace-relative path; a listing, a stat, an embedded asset and a refused path are not", { timeout: 5000 }, async (t) => {
  // The use signal of the learning loop (`LearningEvidence.noteFileUse`): the researcher reading a file a run delivered. An observation, never a check.
  const noted = [];
  const f = await fixture(t, {}, {}, { noteFileRead: async (project, opened) => { noted.push([project.id, opened.path]); } });
  const c = f.connect({ Origin: SHELL_ORIGIN });
  assert.equal(await c.opened, 101);
  f.manager.proxy = async (_req, res) => { res.writeHead(200); res.end("{}"); };
  const root = f.manager.runtimeWorkspaceRoot(await f.store.requireProject(f.user, "default"));
  for (const file of ["deliverables/report.md", "deliverables/report.docx", "reports/report.html", "images/chart.png"]) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), "workspace content");
  }
  const call = (endpoint, args) => fetch(`${f.base}/api/${endpoint}`, {
    method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "r1", method: endpoint, payload: { args } }),
  });
  await call("workspaceFiles/read", { workspaceFileScopeId: "s", path: `${root}/deliverables/report.md`, range: {} });
  await call("workspaceFiles/readAll", { workspaceFileScopeId: "s", path: "deliverables/report.md" });
  await call("officeKit/render", { workspaceFileScopeId: "s", path: "deliverables/report.docx", priority: "foreground" });
  await call("workspaceFiles/readBytes", { sessionId: "s", path: `${root}/reports/report.html` });
  await call("workspaceFiles/list", { workspaceFileScopeId: "s", path: root });
  await call("workspaceFiles/stat", { workspaceFileScopeId: "s", path: `${root}/deliverables/report.md` });
  await call("workspaceFiles/readRelated", { workspaceFileScopeId: "s", path: `${root}/reports/report.html`, relativePath: "../images/chart.png" });
  await call("workspaceFiles/readBytes", { sessionId: "s", path: "../images/chart.png", options: { baseFile: `${root}/reports/report.html` } });
  assert.equal((await call("workspaceFiles/read", { workspaceFileScopeId: "s", path: "/etc/passwd" })).status, 403);
  assert.deepEqual(noted, [["default", "deliverables/report.md"], ["default", "deliverables/report.md"], ["default", "deliverables/report.docx"], ["default", "reports/report.html"]],
    "the files opened, relative to the workspace; not the listing, the stat, the sibling asset, the preview's embedded image or the refused path");
  noted.length = 0;
  c.send(open("m1", "workspaceFiles/read", { workspaceFileScopeId: "s", path: `${root}/deliverables/report.md`, range: {} }));
  assert.deepEqual((await c.next()).value, { reached: "workspaceFiles/read" });
  c.send(open("m2", "workspaceFiles/list", { workspaceFileScopeId: "s", path: root }));
  assert.deepEqual((await c.next()).value, { reached: "workspaceFiles/list" });
  c.send(open("m3", "workspaceFiles/read", { workspaceFileScopeId: "s", path: "/etc/passwd" }));
  assert.equal((await c.next()).error?.code, "runtime_ui_method_denied");
  assert.deepEqual(noted, [["default", "deliverables/report.md"]]);
});

test("a file the ledger cannot note as opened is still read: the observation never refuses", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, {}, {}, { noteFileRead: async () => { throw Object.assign(new Error("down"), { code: "evidence_unavailable" }); } });
  const c = f.connect({ Origin: SHELL_ORIGIN });
  assert.equal(await c.opened, 101);
  f.manager.proxy = async (_req, res) => { res.writeHead(200); res.end("{}"); };
  const root = f.manager.runtimeWorkspaceRoot(await f.store.requireProject(f.user, "default"));
  await mkdir(path.join(root, "deliverables"), { recursive: true });
  await writeFile(path.join(root, "deliverables/report.md"), "x");
  const response = await fetch(`${f.base}/api/workspaceFiles/read`, { method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "r1", method: "workspaceFiles/read", payload: { args: { workspaceFileScopeId: "s", path: `${root}/deliverables/report.md` } } }) });
  assert.equal(response.status, 200);
  c.send(open("m1", "workspaceFiles/read", { workspaceFileScopeId: "s", path: "deliverables/report.md" }));
  assert.deepEqual((await c.next()).value, { reached: "workspaceFiles/read" });
});

test("native Markdown media uses authenticated bounded workspace reads with inert content", async (t) => {
  const f = await fixture(t, { maxFileBytes: 16 });
  const project = await f.store.requireProject(f.user, "default");
  await mkdir(path.join(project.workspaceDir, "figures"), { recursive: true });
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await writeFile(path.join(project.workspaceDir, "figures", "图 表.png"), bytes);
  await writeFile(path.join(project.workspaceDir, "large.png"), Buffer.alloc(32));
  await writeFile(path.join(project.workspaceDir, "page.html"), "<h1>hello</h1>");
  f.manager.runtimeWorkspaceRoot = () => "/workspace";
  f.manager.proxy = async () => assert.fail("raw kernel file reads must not bypass the host's file boundary");
  const media = (file, options = {}) => fetch(`${f.base}/api/file?path=${encodeURIComponent(file)}`, {
    headers: { Cookie: f.cookie }, ...options,
  });
  const image = await media("/workspace/figures/图 表.png");
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(image.headers.get("content-security-policy"), "sandbox; default-src 'none'");
  assert.equal(image.headers.get("x-content-type-options"), "nosniff");
  assert.equal(image.headers.get("cache-control"), "private, no-store");
  const head = await media("/workspace/figures/图 表.png", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(bytes.length));
  assert.equal(await head.text(), "");
  assert.equal((await media("/workspace/page.html")).headers.get("content-security-policy"), "sandbox; default-src 'none'");
  assert.equal((await media("/workspace/large.png")).status, 413);
  assert.equal((await media("/workspace/figures/图 表.png", { headers: {} })).status, 401);
  assert.equal((await media("/etc/passwd")).status, 403);
  assert.equal((await media("/workspace/../outside.png")).status, 403);
  assert.equal((await fetch(`${f.base}/api/file?path=/workspace/page.html&path=/etc/passwd`, { headers: { Cookie: f.cookie } })).status, 400);
  const outside = path.join(f.dataDir, "outside");
  await mkdir(outside);
  await writeFile(path.join(outside, "private.png"), "private");
  await symlink(outside, path.join(project.workspaceDir, "linked"), process.platform === "win32" ? "junction" : "dir");
  // Windows can make directory junctions without file-symlink privilege: an
  // intermediate junction is refused, and a final directory is not a file.
  // Unix additionally exercises O_NOFOLLOW on a final file symlink.
  await symlink(process.platform === "win32" ? outside : path.join(outside, "private.png"),
    path.join(project.workspaceDir, "final.png"), process.platform === "win32" ? "junction" : "file");
  for (const file of ["/workspace/linked/private.png", "/workspace/final.png"]) {
    const rejected = await media(file);
    assert.equal(rejected.status, process.platform === "win32" && file === "/workspace/final.png" ? 400 : 403);
    assert.doesNotMatch(await rejected.text(), /private<|>private/);
  }
});

test("a composer attachment reaches the kernel on both transports, held to the file ceiling", { timeout: 5000 }, async (t) => {
  // The paperclip (2026-09-22): the raw-byte route the upload Worker posts to,
  // and the Remote fallback the client uses for exact bytes. Both were refused
  // until then, which left the conversation with no way to hand over a file.
  const attempts = [];
  const f = await fixture(t, { maxJsonBytes: 1024, maxFileBytes: 4096 }, {}, { recordUploadAttempt: async (project) => { attempts.push(project.id); } });
  const c = f.connect({ Origin: SHELL_ORIGIN });
  assert.equal(await c.opened, 101);
  const arrived = [];
  f.manager.proxy = async (req, res, _project, suffix, options) => {
    arrived.push({ path: new URL(req.url, "http://ui.local").pathname, suffix, fileBody: options?.fileBody ?? false });
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}');
  };
  const response = await fetch(`${f.base}/api/session/uploadFileBinary`, {
    method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN, "content-type": "application/octet-stream" }, body: Buffer.alloc(2048, 1),
  });
  assert.equal(response.status, 200);
  assert.equal(arrived.length, 1);
  assert.equal(arrived[0].suffix, "/api/session/uploadFileBinary");
  assert.equal(arrived[0].fileBody, true, "a file is forwarded as a file, not as an RPC");
  // Every other method stays an RPC.
  await fetch(`${f.base}/api/session/list`, { method: "POST", headers: { Cookie: f.cookie, Origin: UI_ORIGIN }, body: "{}" });
  assert.equal(arrived[1].fileBody, false);
  c.send(open("upload", "fileUploads/upload", { request: { sessionId: "s1" } }));
  assert.deepEqual((await c.next()).value, { reached: "fileUploads/upload" });
  assert.deepEqual(attempts, ["default"], "mux records the authenticated project before forwarding");
});

test("an attachment's bytes reach the kernel as they are, and one past the file ceiling reaches nothing", { timeout: 5000 }, async (t) => {
  // Every POST used to be parsed as a JSON RPC before it was forwarded, so the
  // first file anyone attached was refused as invalid_runtime_proxy_payload
  // (production, 2026-09-22). A file is bytes: ceilinged, never parsed.
  const requests = [];
  let kernel, server, manager;
  let releaseWriters;
  const writersReleased = new Promise(resolve => { releaseWriters = resolve; });
  let auditWriters = 0, quotaWriters = 0;
  const cleanup = async () => {
    const errors = [];
    const attempt = async operation => { try { await operation(); } catch (error) { errors.push(error); } };
    if (server?.listening) await attempt(() => new Promise(resolve => server.close(resolve)));
    releaseWriters();
    errors.push(...(await Promise.all(requests)).filter(Boolean));
    // All handlers have now admitted their POST quota checks; only now take
    // the snapshot, so response completion cannot race a later admission.
    if (manager) {
      const quotas = await Promise.allSettled([...manager.backgroundQuotaChecks.values()]);
      errors.push(...quotas.filter(row => row.status === "rejected").map(row => row.reason));
    }
    if (kernel?.listening) await attempt(() => new Promise(resolve => kernel.close(resolve)));
    if (manager) await attempt(() => manager.closeAll());
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Attachment proxy cleanup failed");
  };
  const f = await fixture(t, { maxJsonBytes: 1024, maxFileBytes: 4096 }, {}, { beforeDataCleanup: cleanup });
  const received = [];
  const attempts = [];
  kernel = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      received.push({ path: req.url, type: req.headers["content-type"], body: Buffer.concat(chunks) });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true,"receipt":"r1"}');
    });
  });
  await new Promise((resolve) => kernel.listen(0, "127.0.0.1", resolve));
  manager = new RuntimeManager(f.config);
  const project = await f.store.requireProject(f.user, "default");
  const started = [];
  manager.start = async () => { started.push(true); return { url: `http://127.0.0.1:${kernel.address().port}`, cookie: "k=1" }; };
  const quotaCheck = manager.stopRuntimeIfProjectQuotaExceeded.bind(manager);
  manager.stopRuntimeIfProjectQuotaExceeded = async project => {
    await writersReleased;
    await quotaCheck(project);
    await writeFile(path.join(project.metaDir, "held-quota-writer"), "drained");
    quotaWriters++;
  };
  server = createServer((req, res) => {
    const handled = manager.proxy(req, res, project, "/api/session/uploadFileBinary?sessionId=s1&name=a.docx", { surface: "ui", fileBody: true, beforeForward: async () => { attempts.push({ userId: project.userId, projectId: project.id, state: "attempted" }); } })
      .catch((error) => { res.writeHead(error.status ?? 500, { "content-type": "application/json" }); res.end(JSON.stringify({ code: error.code })); });
    const writer = handled.then(async () => {
      await writersReleased;
      await writeFile(path.join(project.metaDir, "held-audit-writer"), "drained");
      auditWriters++;
    });
    requests.push(writer.then(() => null, error => error));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  // A .docx is a zip: not JSON, and past the JSON ceiling.
  const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(2000, 7)]);
  const ok = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: docx });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(received.length, 1);
  assert.equal(received[0].path, "/api/session/uploadFileBinary?sessionId=s1&name=a.docx");
  assert.ok(received[0].body.equals(docx), "the bytes arrive unchanged");
  const tooBig = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: Buffer.alloc(5000, 1) });
  assert.equal(tooBig.status, 413);
  assert.equal((await tooBig.json()).code, "runtime_proxy_body_too_large");
  assert.equal(received.length, 1, "refused before a byte reached the kernel");
  assert.equal(started.length, 1, "and before the runtime was even asked for");
  assert.deepEqual(attempts, [{ userId: project.userId, projectId: project.id, state: "attempted" }], "only the authorized, size-checked attempt is recorded");
  assert.equal(auditWriters, 0, "response completion does not drain held metadata writers");
  assert.equal(quotaWriters, 0, "POST quota checks still own the project after response completion");
  await cleanup();
  assert.equal(auditWriters, 2);
  assert.equal(quotaWriters, 1);
  assert.equal(manager.backgroundQuotaChecks.size, 0);
});

test("a failed owned proxy cleanup still closes shared servers and removes its data directory", async t => {
  let cleanup;
  const failure = new Error("deliberate attachment handler failure");
  const f = await fixture({ after: operation => { cleanup = operation; } }, {}, {}, {
    beforeDataCleanup: async () => { throw failure; },
  });
  let attempted = false;
  t.after(async () => { if (!attempted) await cleanup(); });
  attempted = true;
  await assert.rejects(cleanup(), error => error === failure);
  assert.equal(f.upstream.listening, false);
  await assert.rejects(stat(f.dataDir), { code: "ENOENT" });
});

test("HTTP rejects revoked and malformed session cookies without dev-session minting", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  await f.store.logout({ headers: { cookie: f.cookie } });
  for (const cookie of [f.cookie, `${f.config.sessionCookieName}=forged`, `${f.config.sessionCookieName}=%ZZ`]) {
    const response = await fetch(`${f.base}/api/session/page`, { method: "POST", headers: { Cookie: cookie, Origin: UI_ORIGIN } });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.equal(f.store.sessions.size, 0);
});

test("strict PostgreSQL session lookup rejects missing sessions while preserving default dev auth", async () => {
  const store = Object.create(PostgresStore.prototype);
  store.config = { devAuth: true, production: false, sessionCookieName: "session" };
  store.database = { async query() { return { rowCount: 0, rows: [] }; } };
  // The constructor's per-request admission map (2026-12-11): a store built from the prototype has to carry it too.
  store.admittedHttpSessions = new WeakMap();
  let minted = 0;
  store.devUser = async () => ({ id: "dev" });
  store.createSession = async () => { minted++; return { userId: "dev" }; };
  const req = { headers: { cookie: "session=revoked" } };
  await assert.rejects(store.ensureSessionUser(req, null, { allowDevAuth: false }), (error) => error.code === "unauthorized");
  assert.equal(minted, 0);
  assert.equal((await store.ensureSessionUser(req, null)).user.id, "dev");
  assert.equal(minted, 1);
});

test("idle session expiration closes both peers without waiting for another browser request", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  const serverPeer = [...f.peers][0];
  const upstreamClosed = once(serverPeer, "close");
  const browserClosed = once(c.ws, "close");
  f.session.expiresAt = Date.now() - 1;
  assert.equal((await browserClosed)[0], 1008);
  await upstreamClosed;
  await eventually(() => f.manager.activeProxyCount() === 0);
});

test("renewing a frame keeps its existing mux alive beyond the original expiry and still honors logout", { timeout: 5000 }, async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await fixture(t, { runtimeUiFrameTtlMs: 5000, sessionTtlMs: 60000 });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  const other = issueRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session,
    project: await f.store.requireProject(f.user, "default") });
  const unrenewed = f.connect({ Cookie: `${f.loginCookie}; ${other.cookie.split(";")[0]}` }, `${other.prefix}api/remote.mux`);
  assert.equal(await unrenewed.opened, 101);
  c.send(open("active-work", "session/follow", { request: { address: { kind: "session", sessionId: "s1" } } }));
  await c.next();
  now += 4000;
  const renewed = renewRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session,
    frameId: f.frame.frameId, renewalToken: f.frame.renewalToken });
  assert.equal(f.ui.refreshFrameBinding(renewed), 1);
  now += 2000;
  c.send(open("after-old-expiry", "session/page"));
  assert.equal((await c.next()).value.reached, "session/page");
  assert.equal(c.ws.readyState, WebSocket.OPEN);
  assert.equal(f.handshakes.length, 2, "renewal must not cancel work or replace either mux");
  assert.equal(f.received.filter((item) => item.type === "cancel").length, 0);
  const otherClosed = once(unrenewed.ws, "close");
  unrenewed.send(open("still-expired", "session/page"));
  assertNativeError(await unrenewed.next(), "still-expired", "runtime_ui_frame_expired");
  assert.equal((await otherClosed)[0], 1008, "renewing one frame must not extend a different frame");
  assert.equal((await fetch(`${f.base}/api/session/page`, { headers: { cookie: f.cookie } })).status, 401, "the expired original cookie must remain expired");
  const freshCookie = `${f.loginCookie}; ${renewed.cookie.split(";")[0]}`;
  assert.equal((await fetch(`${f.base}/api/session/page`, { headers: { cookie: freshCookie } })).status, 200);
  const closed = once(c.ws, "close");
  await f.store.logout({ headers: { cookie: f.loginCookie } });
  assert.equal((await closed)[0], 1008);
  await eventually(() => f.manager.activeProxyCount() === 0);
  assert.equal(f.ui.refreshFrameBinding(renewed), 0, "closed sockets must leave the renewal registry");
});

test("a suspended frame can reconnect with a renewed cookie while project deletion still revokes it", { timeout: 5000 }, async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await fixture(t, { runtimeUiFrameTtlMs: 5000, sessionTtlMs: 60000 });
  await f.store.createProject(f.user, "resumable", "Resumable");
  const project = await f.store.requireProject(f.user, "resumable");
  const issued = issueRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session, project });
  now += 6000;
  const renewed = renewRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session,
    frameId: issued.frameId, renewalToken: issued.renewalToken });
  const c = f.connect({ Cookie: `${f.loginCookie}; ${renewed.cookie.split(";")[0]}` }, `${issued.prefix}api/remote.mux`);
  assert.equal(await c.opened, 101);
  const closed = once(c.ws, "close");
  await f.store.deleteProject(f.user, "resumable");
  assert.equal((await closed)[0], 1008);
  await eventually(() => f.manager.activeProxyCount() === 0);
});

test("renewal preserves an admitted unary prompt response across the old expiry without replay", { timeout: 5000 }, async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await fixture(t, { runtimeUiFrameTtlMs: 5000, sessionTtlMs: 60000 });
  f.manager.proxy = RuntimeManager.prototype.proxy.bind(f.manager);
  let respond;
  let entered;
  const admitted = new Promise((resolve) => { entered = resolve; });
  const requests = [];
  f.upstream.on("request", async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString());
    respond = () => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"accepted":true}'); };
    entered();
  });
  const payload = JSON.stringify({ type: "client-request", rpcId: "original-prompt", method: "session/prompt", payload: { args: { request:{requestId:"original-prompt",sessionId:"renewed-session",mode:"queue",content:[{type:"text",text:"native draft"}]} } } });
  const response = fetch(`${f.base}/api/session/prompt`, { method: "POST", headers: { cookie: f.cookie, Origin: UI_ORIGIN, "content-type": "application/json" }, body: payload });
  await admitted;
  now += 4000;
  const renewed = renewRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session,
    frameId: f.frame.frameId, renewalToken: f.frame.renewalToken });
  f.ui.refreshFrameBinding(renewed);
  now += 2000;
  respond();
  const result = await response;
  assert.equal(result.status, 200, "an accepted response must validate the renewed ticket");
  assert.deepEqual(await result.json(), { accepted: true });
  assert.deepEqual(requests, [payload]);
  await eventually(() => f.manager.activeProxyCount() === 0);
  const next = renewRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session,
    frameId: f.frame.frameId, renewalToken: f.frame.renewalToken });
  assert.equal(f.ui.refreshFrameBinding(next), 0, "finished responses must leave the renewal registry");
});

test("interleaved frame assets, unary calls and reconnects retain independent project bindings", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  await f.store.createProject(f.user, "second", "Second");
  const second = await f.store.requireProject(f.user, "second");
  const secondFrame = issueRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session, project: second });
  const secondCookie = `${f.loginCookie}; ${secondFrame.cookie.split(";")[0]}`;
  const routed = [];
  f.manager.proxy = async (_req, res, project, suffix) => { routed.push([project.id, suffix]); res.end("ok"); };
  // One socket at a time: `f.started` below is read in order, and two upgrades sent together reach the server in
  // whichever order the loop takes them (in CI the second arrived first, 2026-10-04). What interleaves is the
  // traffic after both are open, which is what the bindings are tested against.
  const first = f.connect();
  assert.equal(await first.opened, 101);
  const other = f.connect({ Cookie: secondCookie }, `${secondFrame.prefix}api/remote.mux`);
  assert.equal(await other.opened, 101);
  for (const [base, cookie, suffix] of [
    [f.base, f.cookie, "/assets/a.js"],
    [`${f.origin}${secondFrame.prefix.slice(0, -1)}`, secondCookie, "/plugins/??app&rev=b"],
    [f.base, f.cookie, "/api/session/page"],
    [`${f.origin}${secondFrame.prefix.slice(0, -1)}`, secondCookie, "/api/session/page"],
  ]) assert.equal((await fetch(`${base}${suffix}`, { headers: { cookie } })).status, 200);
  assert.deepEqual(routed, [["default", "/assets/a.js"], ["second", "/plugins/??app&rev=b"], ["default", "/api/session/page"], ["second", "/api/session/page"]]);
  const closed = once(first.ws, "close");
  first.ws.close(); await closed;
  assert.equal(await f.connect().opened, 101);
  assert.deepEqual(f.started, ["default", "second", "default"]);
  const mismatched = await fetch(`${f.base}/assets/a.js`, { headers: { cookie: secondCookie } });
  assert.equal(mismatched.status, 401);
  assert.equal(routed.length, 4);
  for (const suffix of ["/", "/?project=second", "/api/session/page", "/plugins/??app&rev=a"]) {
    assert.equal((await fetch(`${f.origin}${suffix}`, { headers: { cookie: `${f.cookie}; evimed_ui_project=second` } })).status, 401);
  }
});

test("deleting the pinned project revokes a live socket before its next operation", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  await f.store.createProject(f.user, "second", "Second");
  const second = await f.store.requireProject(f.user, "second");
  const frame = issueRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session, project: second });
  const c = f.connect({ Cookie: `${f.loginCookie}; ${frame.cookie.split(";")[0]}` }, `${frame.prefix}api/remote.mux`);
  assert.equal(await c.opened, 101);
  await f.store.deleteProject(f.user, "second");
  const closed = once(c.ws, "close");
  c.send(open("read", "session/page"));
  assert.equal((await c.next()).error?.code, "project_not_found");
  assert.equal((await closed)[0], 1008);
  assert.deepEqual(f.received, []);
});

test("fragmented native text and ping controls preserve read, host events and cancel streams", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  const text = JSON.stringify(open("read", "session/page"));
  const pong = once(c.ws, "pong");
  c.ws.send(text.slice(0, 20), { fin: false });
  c.ws.ping("still-alive");
  c.ws.send(text.slice(20), { fin: true });
  assert.equal((await c.next()).type, "item");
  assert.equal(String((await pong)[0]), "still-alive");
  const upstream = [...f.peers][0];
  const upstreamPong = once(upstream, "pong");
  upstream.ping("kernel-heartbeat");
  assert.equal(String((await upstreamPong)[0]), "kernel-heartbeat");
  c.send(open("events", "$events"));
  assert.equal((await c.next()).value.reached, "$events");
  c.send({ type: "cancel", streamId: "events" });
  assert.equal((await c.next()).type, "end");
});

test("invalid endpoints receive isolated named errors and unknown upgrade paths are refused", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  assert.equal(await f.connect({}, "/api/settings/update").opened, 403);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  for (const endpoint of ["settings/update/", "/session/prompt", "session/%70rompt"]) {
    c.send(open("bad", endpoint));
    assert.equal((await c.next()).error?.code, "runtime_ui_endpoint_invalid");
    assert.equal((await c.next()).type, "end");
  }
  c.send(open("read", "session/page"));
  assert.equal((await c.next()).type, "item");
});

test("active streams are bounded without disrupting a previously accepted read", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  for (let index = 0; index < 256; index++) {
    c.send(open(String(index), "session/page"));
    assert.equal((await c.next()).type, "item");
  }
  c.send(open("overflow", "session/page"));
  assert.equal((await c.next()).error?.code, "runtime_ui_stream_limit");
  assert.equal((await c.next()).type, "end");
  c.send({ type: "cancel", streamId: "0" });
  assert.equal((await c.next()).type, "end");
  c.send(open("replacement", "session/page"));
  assert.equal((await c.next()).type, "item");
});

test("closing either peer closes the other and releases its proxy capacity", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  const peerClosed = once([...f.peers][0], "close");
  c.ws.terminate();
  await peerClosed;
  await eventually(() => f.manager.activeProxyCount() === 0);
  const next = f.connect();
  assert.equal(await next.opened, 101);
  const clientClosed = once(next.ws, "close");
  [...f.peers][0].close();
  await clientClosed;
  await eventually(() => f.manager.activeProxyCount() === 0);
});

test("browser heartbeat releases capacity for a missing pong despite active upstream pings", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { maxRuntimeProxyConnections: 1, maxRuntimeProxyConnectionsPerProject: 1 }, {
    heartbeat: { intervalMs: 50, timeoutMs: 70 },
  });
  const c = f.connect({}, "/api/remote.mux", { autoPong: false });
  assert.equal(await c.opened, 101);
  const upstream = [...f.peers][0];
  let browserPings = 0;
  let upstreamPongs = 0;
  c.ws.on("ping", () => { browserPings++; });
  upstream.on("pong", () => { upstreamPongs++; });
  const upstreamPingTimer = setInterval(() => {
    if (upstream.readyState === WebSocket.OPEN) upstream.ping("kernel-is-alive");
  }, 10);
  t.after(() => clearInterval(upstreamPingTimer));
  const clientClosed = once(c.ws, "close");
  const upstreamClosed = once(upstream, "close");
  await eventually(() => c.ws.readyState === WebSocket.CLOSED);
  const [code, reason] = await clientClosed;
  assert.equal(code, 1001);
  assert.equal(String(reason), "runtime_ui_heartbeat_timeout");
  await upstreamClosed;
  assert.ok(browserPings > 0, "the proxy must probe the browser independently");
  assert.ok(upstreamPongs > 1, "upstream auto-pongs cannot establish browser liveness");
  await eventually(() => f.peers.size === 0 && f.manager.activeProxyCount() === 0);
  const replacement = f.connect();
  assert.equal(await replacement.opened, 101);
  replacement.send(open("read", "session/page"));
  assert.equal((await replacement.next()).value.reached, "session/page");
});

test("browser heartbeat preserves a healthy mux through repeated pong deadlines", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, {}, { heartbeat: { intervalMs: 50, timeoutMs: 70 } });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  let pings = 0;
  c.ws.on("ping", () => { pings++; });
  await eventually(() => pings >= 4);
  assert.equal(c.ws.readyState, WebSocket.OPEN);
  assert.equal(f.manager.activeProxyCount(), 1);
  c.send(open("read", "session/page"));
  assert.equal((await c.next()).value.reached, "session/page");
  const closed = once(c.ws, "close");
  c.ws.close();
  await closed;
  await eventually(() => f.peers.size === 0 && f.manager.activeProxyCount() === 0);
});

test("browser heartbeat stays readable while consecutive native requests wait for authorization", { timeout: 5000 }, async t => {
  let entered;
  const authorizing = new Promise(resolve => { entered = resolve; });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, {}, { heartbeat: { intervalMs: 35, timeoutMs: 70 }, authorize: async () => { entered(); await gate; } });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  let pings = 0;
  c.ws.on("ping", () => { pings++; });
  c.send(open("first", "session/page"));
  c.send(open("second", "session/page"));
  try {
    await authorizing;
    let closure = null;
    c.ws.once("close", (code, reason) => { closure = [code, String(reason)]; });
    await within(1600, () => pings >= 4 || closure, "heartbeat stalled");
    assert.equal(closure, null, "a healthy browser answered the heartbeat during slow admission");
    assert.equal(f.received.length, 0);
  } finally { release(); }
  assert.equal((await c.next()).streamId, "first");
  assert.equal((await c.next()).streamId, "second");
});

test("browser heartbeat still reclaims an unresponsive peer during stalled authorization", { timeout: 5000 }, async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, {}, { heartbeat: { intervalMs: 35, timeoutMs: 70 }, authorize: () => gate });
  const c = f.connect({}, "/api/remote.mux", { autoPong: false });
  assert.equal(await c.opened, 101);
  const closed = once(c.ws, "close");
  c.send(open("slow", "session/page"));
  try {
    const [code, reason] = await closed;
    assert.equal(code, 1001);
    assert.equal(String(reason), "runtime_ui_heartbeat_timeout");
  } finally { release(); }
});

test("kernel heartbeat stays readable throughout a stalled response projection", { timeout: 8000 }, async t => {
  const entered = Promise.withResolvers();
  const projection = Promise.withResolvers();
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value) => {
    entered.resolve(); await projection.promise; return { forward: true, value };
  } });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  c.send(open("read", "session/page"));
  await entered.promise;
  const kernel = [...f.peers][0];
  const pongs = [];
  kernel.on("pong", data => pongs.push(String(data)));
  try {
    for (let index = 0; index < 140; index++) kernel.send(JSON.stringify({ type: "item", streamId: "read", value: index }));
    for (const challenge of ["one", "two"]) {
      kernel.ping(challenge);
      await within(1600, () => pongs.includes(challenge), "kernel heartbeat was starved by response projection");
    }
    assert.equal(c.ws.readyState, WebSocket.OPEN);
  } finally { projection.resolve(); }
  assert.equal((await c.next()).value.reached, "session/page");
  for (let index = 0; index < 140; index++) assert.equal((await c.next()).value, index);
});

test("one active follow carries a 257-frame replay across a slow projection without reconnecting", { timeout: 8000 }, async t => {
  const gate = Promise.withResolvers();
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value) => {
    if (value?.seq === 0) await gate.promise;
    if (Number.isInteger(value?.seq) && value.seq % 32 === 0) await delay(2);
    return { forward: true, value };
  } });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  c.send(open("follow", "session/follow"));
  await c.next();
  const kernel = [...f.peers][0];
  const closed = once(c.ws, "close").then(([code, reason]) => `closed ${code} ${reason}`);
  const pong = once(kernel, "pong").then(([value]) => value.toString());
  const count = 257, totalBytes = 73481;
  let wireBytes = 0;
  for (let seq = 0; seq < count; seq++) {
    const chunk = { type: "text-delta", text: "" };
    const item = { type: "item", streamId: "follow", value: { seq, frame: { type: "assistant-stream", chunk } } };
    const targetBytes = Math.floor(totalBytes / count) + (seq < totalBytes % count ? 1 : 0);
    chunk.text = "x".repeat(targetBytes - Buffer.byteLength(JSON.stringify(item)));
    const wire = JSON.stringify(item);
    wireBytes += Buffer.byteLength(wire);
    kernel.send(wire);
  }
  assert.equal(wireBytes, totalBytes);
  // The ping follows the whole burst. Its pong proves the proxy read past
  // those messages while the first item's policy check was still pending.
  kernel.ping("after-replay");
  try { assert.equal(await Promise.race([pong, closed]), "after-replay"); }
  finally { gate.resolve(); }
  const read = async () => {
    for (let seq = 0; seq < count; seq++) assert.equal((await c.next()).value.seq, seq);
    return "delivered";
  };
  assert.equal(await Promise.race([read(), closed]), "delivered");
  assert.equal(c.ws.readyState, WebSocket.OPEN);
});

test("a response projection with no progress releases the carrier even below its memory limit", { timeout: 5000 }, async t => {
  const entered = Promise.withResolvers();
  const projection = Promise.withResolvers();
  const f = await fixture(t, {}, { responseStallMs: 400, projectItem: async (_endpoint, _payload, value) => {
    entered.resolve(); await projection.promise; return { forward: true, value };
  } });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  c.send(open("read", "session/page"));
  await entered.promise;
  const kernel = [...f.peers][0];
  const closed = once(c.ws, "close");
  try {
    for (let index = 0; index < 9; index++) kernel.send(JSON.stringify({ type: "item", streamId: "read", value: index }));
    const [code, reason] = await closed;
    assert.equal(code, 1011);
    assert.equal(String(reason), "runtime_ui_response_stalled");
    await eventually(() => f.manager.activeProxyCount() === 0);
  } finally { projection.resolve(); }
});

test("a sustained native follow remains live through a slow sibling and variable per-delta fence reads", { timeout: 17000 }, async t => {
  const hold = Promise.withResolvers();
  let reads = 0;
  const deletion = new ConversationSourceDeletionService({ ledger: { hasProjectFences: async () => {
    reads++;
    if (reads % 16 === 0) await delay(12);
    return false;
  } } });
  const project = { userId: 'owner', id: 'project', accountCreatedAt: '2026-01-01', projectCreatedAt: '2026-02-01' };
  const f = await fixture(t, {}, { projectItem: async (endpoint, payload, value) => {
    if (value?.slow) await hold.promise;
    if (value?.type === 'assistant-stream') return deletion.projectValue(project, endpoint, payload, value);
    return { forward: true, value };
  } });
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('watch', 'session/follow', { request: { address: { kind: 'session', sessionId: 'qa' } } }));
  c.send(open('control', 'session/control')); await c.next(); await c.next();
  const kernel = [...f.peers][0];
  const closed = once(c.ws, 'close').then(([code, reason]) => `closed ${code} ${reason}`);
  const sent = [], observed = [];
  let producerDone = false, firstTextDuringGeneration = false, queuedBytes = 0;
  c.ws.on('message', raw => {
    const msg = JSON.parse(raw.toString());
    observed.push(msg);
    if (!firstTextDuringGeneration && msg.value?.frame?.chunk.type === 'text-delta' && !producerDone) {
      firstTextDuringGeneration = true;
    }
  });
  function write(item) { sent.push(item); kernel.send(JSON.stringify(item)); }
  function delta(index, size = 368) {
    const chunk = { type: index === 0 || index % 5 === 3 ? 'reasoning-delta' : 'text-delta', text: '' };
    const item = { type: 'item', streamId: 'watch', value: { type: 'assistant-stream',
      frame: { type: 'chunk', revision: index + 1, attemptId: 'qa-attempt', index, chunk } } };
    chunk.text = 'x'.repeat(size - Buffer.byteLength(JSON.stringify(item)));
    return item;
  }
  try {
    write(delta(0));
    assert.equal((await c.next()).value.frame.chunk.type, 'reasoning-delta');
    const control = { type: 'item', streamId: 'control', value: { slow: true } };
    write(control); queuedBytes += Buffer.byteLength(JSON.stringify(control));
    // Match the observed high-water sample, including the sibling at the head.
    const remaining = 376359 - queuedBytes;
    for (let index = 1; index <= 1024; index++) {
      const item = delta(index, Math.floor(remaining / 1024) + (index <= remaining % 1024 ? 1 : 0));
      queuedBytes += Buffer.byteLength(JSON.stringify(item)); write(item);
      if (index % 8 === 0) await delay(12);
    }
    assert.equal(queuedBytes, 376359);
    const pong = once(kernel, 'pong').then(([data]) => data.toString());
    kernel.ping('behind-1025');
    assert.equal(await Promise.race([pong, closed]), 'behind-1025');
    hold.resolve();
    for (let index = 1025; index < 2304; index++) {
      write(delta(index));
      if (index % 37 === 0) write({ type: 'item', streamId: 'control', value: { tick: index } });
      if (index % 8 === 0) await delay(12);
    }
    producerDone = true;
    assert.equal(firstTextDuringGeneration, true, 'the first visible text must follow the slow sibling before generation finishes');
    write({ type: 'end', streamId: 'control' }); write({ type: 'end', streamId: 'watch' });
    await within(7000, () => observed.length === sent.length || c.ws.readyState !== WebSocket.OPEN, 'follow did not drain');
    assert.deepEqual(observed, sent);
    assert.equal(reads, 2304, 'every native delta must cross the live deletion check');
    assert.equal(c.ws.readyState, WebSocket.OPEN);
  } finally { hold.resolve(); }
});

test("a full-size single response fits while multiple records must fit their wire bytes and metadata", { timeout: 12000 }, async t => {
  const limit = 32 * 1024 * 1024;
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  let hold = false;
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value) => {
    if (hold) { entered.resolve(); await gate.promise; }
    return { forward: true, value };
  } });
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('watch', 'session/follow')); await c.next();
  const kernel = [...f.peers][0];
  const item = { type: 'item', streamId: 'watch', value: '' };
  const header = Buffer.byteLength(JSON.stringify(item));
  const wire = size => JSON.stringify({ ...item, value: 'x'.repeat(size - header) });
  kernel.send(wire(limit));
  assert.equal((await c.next()).value.length, limit - header);
  hold = true;
  const close = once(c.ws, 'close');
  try {
    kernel.send(wire(limit / 2)); await entered.promise;
    kernel.send(wire(limit / 2 - 32));
    const [code, reason] = await close;
    assert.equal(code, 1009); assert.equal(String(reason), 'runtime_ui_queue_limit');
  } finally { gate.resolve(); }
});

test("a browser cancel after a raw terminal still discards the retiring stream's projected and queued items", { timeout: 5000 }, async t => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers(), ended = [], discarded = [], projected = [];
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value, context) => {
    if (value?.seq) { projected.push(value.seq); entered.resolve(context.signal); await gate.promise; }
    return { forward: true, value };
  }, onStreamClosed: (_method, id) => ended.push(id), onProjectionDiscarded: (_method, id) => discarded.push(id) });
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('watch', 'session/follow')); await c.next();
  const kernel = [...f.peers][0];
  // The native peer has finished the operation, so cancel has no reply.
  kernel.removeAllListeners('message');
  try {
    for (const seq of [1, 2]) kernel.send(JSON.stringify({ type: 'item', streamId: 'watch', value: { seq } }));
    const signal = await entered.promise;
    kernel.send(JSON.stringify({ type: 'end', streamId: 'watch' }));
    const pong = once(kernel, 'pong'); kernel.ping('past-terminal'); await pong;
    c.send({ type: 'cancel', streamId: 'watch' });
    await eventually(() => signal.aborted);
  } finally { gate.resolve(); }
  assert.deepEqual(await c.next(), { type: 'end', streamId: 'watch' });
  assert.deepEqual(projected, [1]); assert.deepEqual(ended, ['watch']); assert.deepEqual(discarded, ['watch']);
});

test("a queued sibling cannot hold a prompt admission after its raw acceptance and terminal", { timeout: 5000 }, async t => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers(), released = Promise.withResolvers();
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value) => {
    if (value?.hold) { entered.resolve(); await gate.promise; }
    return { forward: true, value };
  } });
  f.manager.pluginService = { withAdmission: async (_project, operation) => {
    try { return await operation(); } finally { released.resolve(); }
  } };
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('sibling', 'session/control')); await c.next();
  const kernel = [...f.peers][0];
  kernel.send(JSON.stringify({ type: 'item', streamId: 'sibling', value: { hold: true } })); await entered.promise;
  try {
    c.send(open('prompt', 'session/prompt', { request: { requestId: 'request', sessionId: 'test', mode: 'queue',
      content: [{ type: 'text', text: 'fixture' }] } }));
    await eventually(() => f.received.some(frame => frame.streamId === 'prompt'));
    kernel.send(JSON.stringify({ type: 'item', streamId: 'prompt', value: { accepted: true } }));
    kernel.send(JSON.stringify({ type: 'end', streamId: 'prompt' }));
    await released.promise;
  } finally { gate.resolve(); }
  assert.deepEqual((await c.next()).value, { hold: true });
  assert.equal((await c.next()).value.reached, 'session/prompt');
  assert.equal((await c.next()).value.accepted, true);
  assert.equal((await c.next()).type, 'end');
  assert.equal(f.received.filter(frame => frame.streamId === 'prompt').length, 1);
});

test('normal mux closure reports bounded stage timings and the same first live text through the socket write', { timeout: 5000 }, async t => {
  const marker = 'private-fixture-marker';
  const reports = [];
  const stderr = process.stderr.write;
  t.mock.method(process.stderr, 'write', function (value, ...args) {
    if (typeof value === 'string' && value.startsWith('{"event":"ui_mux_closed"')) {
      reports.push(JSON.parse(value)); return true;
    }
    return stderr.call(this, value, ...args);
  });
  const hold = Promise.withResolvers(), entered = Promise.withResolvers();
  let hideFirst = false;
  const f = await fixture(t, {}, { projectItem: async (_endpoint, _payload, value) => {
    if (value?.hold) { entered.resolve(); await hold.promise; }
    if (hideFirst && _endpoint === 'session/follow' && value?.frame?.chunk?.type === 'text-delta'
      && value.frame.chunk.text === marker) return { forward: false };
    return { forward: true, value };
  } });
  const delta = (type, text) => ({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: marker, chunk: { type, text } } });
  for (const code of [1000, 1001]) {
    const c = f.connect(); assert.equal(await c.opened, 101);
    c.send(open(marker, 'session/follow')); c.send(open('control', 'session/control')); await c.next(); await c.next();
    const kernel = [...f.peers].find(peer => peer.readyState === WebSocket.OPEN);
    const emit = (streamId, value) => kernel.send(JSON.stringify({ type: 'item', streamId, value }));
    emit(marker, { type: 'snapshot', assistantStream: delta('text-delta', marker) }); await c.next();
    emit('control', delta('text-delta', marker)); await c.next();
    emit(marker, delta('reasoning-delta', marker)); await c.next();
    emit(marker, delta('text-delta', '  ')); await c.next();
    if (!hideFirst) { emit('control', { hold: true }); await entered.promise; }
    const before = Date.now();
    emit(marker, delta('text-delta', marker));
    emit(marker, delta('text-delta', 'next'));
    const pong = once(kernel, 'pong'); kernel.ping('after-text'); await pong;
    if (!hideFirst) {
      await delay(65); hold.resolve();
      await c.next(); await c.next();
    }
    await c.next();
    const closing = once(c.ws, 'close'); c.ws.close(code, marker); await closing;
    await eventually(() => reports.length === (hideFirst ? 2 : 1));
    const { delivery } = reports.at(-1);
    assert.doesNotMatch(JSON.stringify(reports.at(-1)), /private-fixture-marker/);
    assert.deepEqual(Object.keys(delivery.stages).sort(), ['followReasoning', 'followText', 'other']);
    const { firstUpstreamText: first } = delivery;
    assert.ok(Date.parse(first.receivedAt) >= before && Date.parse(first.receivedAt) <= Date.now());
    assert.equal(delivery.textForwarded, hideFirst ? 1 : 2);
    assert.equal(delivery.received, hideFirst ? 8 : 9);
    assert.equal(delivery.forwarded, hideFirst ? 7 : 9);
    assert.equal(delivery.stages.followText.project.count, 3);
    assert.equal(delivery.stages.followReasoning.send.count, 1);
    assert.ok(delivery.peakFrames > 0 && delivery.peakBytes > 0);
    for (const stage of Object.values(delivery.stages)) for (const meter of Object.values(stage)) {
      for (const n of Object.values(meter)) assert.ok(Number.isInteger(n) && n >= 0);
      assert.ok(meter.maxMs <= meter.totalMs);
    }
    if (hideFirst) assert.equal(first.socketWrittenAfterMs, null, 'a later allowed item must not stand in for a withheld first text');
    else {
      assert.ok(delivery.peakFrames >= 3);
      assert.ok(delivery.stages.other.project.maxMs >= 50);
      assert.ok(first.projectStartedAfterMs >= 50 && first.socketWrittenAfterMs >= first.projectStartedAfterMs);
    }
    hideFirst = true;
  }
});

test("a reading browser receives a long answer replay in order on the same connection", { timeout: 12000 }, async t => {
  const f = await fixture(t);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  c.send(open("follow", "session/follow"));
  await c.next();
  const kernel = [...f.peers][0];
  const observed = [];
  const complete = Promise.withResolvers();
  c.ws.on("message", raw => {
    const item = JSON.parse(raw.toString());
    if (item.streamId !== "follow") return;
    if (item.type === "end") complete.resolve();
    else observed.push(item.value);
  });
  c.ws.once("close", () => complete.reject(new Error("Answer replay disconnected before completion")));
  const chunks = Array.from({ length: 640 }, (_, i) => `word ${i} `);
  for (const value of chunks) kernel.send(JSON.stringify({ type: "item", streamId: "follow", value }));
  kernel.send(JSON.stringify({ type: "end", streamId: "follow" }));
  await complete.promise;
  assert.deepEqual(observed, chunks);
});

test("slow browser delivery resumes without losing or reordering native frames", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { maxJsonBytes: 256 * 1024 });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  c.send(open("read", "session/page"));
  await c.next();
  c.ws.pause();
  const upstream = [...f.peers][0];
  for (let index = 0; index < 40; index++) {
    upstream.send(JSON.stringify({ type: "item", streamId: "read", value: { index, text: "x".repeat(128 * 1024) } }));
  }
  c.ws.resume();
  for (let index = 0; index < 40; index++) assert.equal((await c.next()).value.index, index);
});

test("malformed browser messages and duplicate IDs cannot alias existing streams", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  for (const data of [Buffer.from("binary"), "not json", JSON.stringify({ type: "other", streamId: "x" }), JSON.stringify(open(2, "session/page"))]) {
    const c = f.connect();
    assert.equal(await c.opened, 101);
    const closed = once(c.ws, "close");
    c.ws.send(data);
    assert.equal((await closed)[0], 1008);
  }
  const c = f.connect();
  assert.equal(await c.opened, 101);
  c.send(open("same", "session/page"));
  await c.next();
  const closed = once(c.ws, "close");
  c.send(open("same", "session/prompt"));
  assert.equal((await closed)[0], 1008);
  assert.deepEqual(f.received.map((frame) => frame.endpoint), ["session/page"]);
});

test("malformed upstream messages close the connection instead of reaching the browser", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  for (const [data, code] of [[Buffer.from("binary"), 1003], ["not json", 1008]]) {
    const c = f.connect();
    assert.equal(await c.opened, 101);
    const upstream = [...f.peers].at(-1);
    const closed = once(c.ws, "close");
    upstream.send(data);
    assert.equal((await closed)[0], code);
  }
});

test("a burst cannot grow the asynchronous authorization queue without a bound", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { maxJsonBytes: 1024 });
  const c = f.connect();
  assert.equal(await c.opened, 101);
  const closed = once(c.ws, "close");
  for (let index = 0; index < 300; index++) c.send(open(String(index), "session/page", { text: "x".repeat(700) }));
  assert.equal((await closed)[0], 1009);
});

test("expired auth during runtime startup never completes the browser upgrade", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const start = f.manager.start.bind(f.manager);
  f.manager.start = async (project) => {
    const runtime = await start(project);
    f.session.expiresAt = Date.now() - 1;
    return runtime;
  };
  assert.equal(await f.connect().opened, 401);
  await eventually(() => f.peers.size === 0 && f.manager.activeProxyCount() === 0);
});

test("upstream handshake refusal releases capacity and returns a named HTTP error", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  f.upstream.removeAllListeners("upgrade");
  f.upstream.on("upgrade", (_request, socket) => socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));
  assert.equal(await f.connect().opened, 502);
  await eventually(() => f.manager.activeProxyCount() === 0);
});

test("upstream close during revalidation cannot complete a late browser upgrade or retain capacity", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { maxRuntimeProxyConnections: 1, maxRuntimeProxyConnectionsPerProject: 1 });
  const gate = pauseUpgradeRevalidation(t, f);
  const c = f.connect();
  await gate.paused;
  assert.equal(c.ws.readyState, WebSocket.CONNECTING);
  assert.equal(f.manager.activeProxyCount(), 1);
  const upstream = [...f.peers][0];
  const closed = once(upstream, "close");
  upstream.close();
  await closed;
  // Outlast shutdown's forced-close timer while no browser WebSocket exists.
  await delay(1100);
  gate.resume();
  assert.equal(await c.opened, 502);
  await eventually(() => f.peers.size === 0 && f.manager.activeProxyCount() === 0);
  assert.equal(await f.connect().opened, 101);
});

test("raw client close during revalidation cannot upgrade or retain proxy capacity", { timeout: 5000 }, async (t) => {
  const f = await fixture(t, { maxRuntimeProxyConnections: 1, maxRuntimeProxyConnectionsPerProject: 1 });
  const gate = pauseUpgradeRevalidation(t, f);
  const client = connectSocket({ host: "127.0.0.1", port: Number(new URL(f.base).port) });
  t.after(() => client.destroy());
  let response = "";
  client.on("data", (data) => { response += data.toString(); });
  await once(client, "connect");
  client.write(`GET ${f.frame.prefix}api/remote.mux HTTP/1.1\r\nHost: ${new URL(f.base).host}\r\n`
    + `Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n`
    + `Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==\r\nCookie: ${f.cookie}\r\nOrigin: ${UI_ORIGIN}\r\n\r\n`);
  await gate.paused;
  assert.equal(f.manager.activeProxyCount(), 1);
  const closed = once(client, "close");
  client.destroy();
  await closed;
  gate.resume();
  await eventually(() => f.peers.size === 0 && f.manager.activeProxyCount() === 0);
  assert.doesNotMatch(response, /^HTTP\/1\.1 101/m);
  assert.equal(await f.connect().opened, 101);
});

test("server shutdown terminates active mux sockets without holding close open", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  const c = f.connect();
  assert.equal(await c.opened, 101);
  const closed = once(c.ws, "close");
  await f.ui.close();
  await closed;
  await eventually(() => f.peers.size === 0 && f.manager.activeProxyCount() === 0);
});

test("encoded or malformed native API paths cannot bypass the HTTP method and spend policy", async (t) => {
  const f = await fixture(t);
  let reached = 0;
  f.manager.proxy = async (_req, res) => { reached++; res.end("bad"); };
  for (const suffix of ["/api/session/%70rompt", "/a%70i/session/prompt", "/api/settings/%75pdate", "/api/session/prompt/extra", "/api//session/prompt", "/api/session/prompt/"]) {
    const response = await fetch(`${f.base}${suffix}`, { method: "POST", headers: { cookie: f.cookie, Origin: UI_ORIGIN } });
    assert.equal(response.status, 400, suffix);
  }
  assert.equal(reached, 0);
});

test("the session-log ZIP route is refused, which is why the hosted profile does not mount /export", async (t) => {
  // `/export` and the session header's 「下载 Session 日志」 both fetch this
  // route, HEAD first and then the download. Its name has no `/`, so it is not
  // a method, and the `/api/` rule above refuses it: hosted, both affordances
  // ended in a failed-export dialog, and `session-log-download` is on the
  // profile's disabled list instead (dshProfilePatch.mjs).
  const f = await fixture(t);
  let reached = 0;
  f.manager.proxy = async (_req, res) => { reached++; res.end("zip"); };
  for (const method of ["HEAD", "GET"]) {
    const response = await fetch(`${f.base}/api/session.export?sessionId=session-1&includeDescendants=true`, { method, headers: { cookie: f.cookie, Origin: UI_ORIGIN } });
    assert.equal(response.status, 400, method);
  }
  assert.equal(reached, 0);
});

test("the exact native host-event result endpoint remains available for user-question replies", async (t) => {
  const f = await fixture(t);
  const reached = [];
  f.manager.proxy = async (_req, res, project, suffix) => { reached.push([project.id, suffix]); res.end("ok"); };
  for (const [suffix, status] of [["/api/$events/result", 200], ["/api/%24events/result", 400], ["/api/$events/other", 400]]) {
    const response = await fetch(`${f.base}${suffix}`, { method: "POST", headers: { cookie: f.cookie, Origin: UI_ORIGIN } });
    assert.equal(response.status, status);
  }
  assert.deepEqual(reached, [["default", "/api/$events/result"]]);
});

test("the relay rejects non-native request keys before they reach a live kernel stream", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  for (const invalid of [
    { type: "cancel", streamId: "read", payload: {} },
    { ...open("other", "session/page"), extra: true },
    { type: "open", streamId: "other", endpoint: "session/page" },
    { ...open("other", "session/page"), endpoint: null },
    { ...open("other", "session/page"), endpoint: "" },
  ]) {
    const c = f.connect();
    assert.equal(await c.opened, 101);
    c.send(open("read", "session/page"));
    assert.equal((await c.next()).value.reached, "session/page");
    const before = f.received.length;
    const closed = once(c.ws, "close");
    c.send(invalid);
    assert.equal((await closed)[0], 1008);
    assert.equal(f.received.length, before, "malformed frame must not mutate the existing stream");
  }
});

test("the relay rejects malformed upstream native frames instead of forwarding corrupted errors", { timeout: 5000 }, async (t) => {
  const f = await fixture(t);
  for (const invalid of [
    { type: "error", streamId: "read", error: { code: "bad", message: "bad", details: [] } },
    { type: "error", streamId: "read", error: { code: "bad", message: "bad", details: {}, extra: true } },
    { type: "end", streamId: "read", extra: true },
    { type: "item", streamId: "read", value: 1, extra: true },
    { type: "item", streamId: "" },
    { type: "other", streamId: "read" },
  ]) {
    const c = f.connect();
    assert.equal(await c.opened, 101);
    c.send(open("read", "session/page"));
    await c.next();
    const received = [];
    c.ws.on("message", raw => received.push(raw.toString()));
    const closed = once(c.ws, "close");
    [...f.peers].at(-1).send(JSON.stringify(invalid));
    assert.equal((await closed)[0], 1008);
    assert.deepEqual(received, []);
  }
});

test("native workspace registration is limited to the bound project's exact runtime directory", async (t) => {
  const f = await fixture(t);
  f.manager.runtimeWorkspaceRoot = () => "/workspace";
  const request = { type: "client-request", rpcId: "workspace-bind", method: "workspace/create", payload: { args: { request: { path: "/workspace" } } } };
  const post = body => fetch(`${f.base}/api/workspace/create`, { method: "POST", headers: { cookie: f.cookie, Origin: UI_ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post(request)).status, 200);
  for (const change of [{ path: "/other" }, { path: "/workspace", extra: true }, { path: "/workspace/../other" }]) {
    assert.equal((await post({ ...request, payload: { args: { request: change } } })).status, 403);
  }
  assert.equal((await post({ ...request, method: "workspace/delete" })).status, 403);
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open("workspace", "workspace/create", { request: { path: "/workspace" } }));
  assertNativeError(await c.next(), "workspace", "runtime_ui_method_denied");
});

test("bound workspace registration is rechecked when runtime startup changes its directory", async (t) => {
  const f = await fixture(t);
  f.manager.runtimeWorkspaceRoot = () => "/workspace";
  let reached = false;
  f.manager.proxy = async (_req, _res, _project, _suffix, policy) => {
    f.manager.runtimeWorkspaceRoot = () => "/different-workspace";
    await policy.revalidate(); reached = true;
  };
  const response = await fetch(`${f.base}/api/workspace/create`, { method: "POST", headers: { cookie: f.cookie, Origin: UI_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "workspace-bind", method: "workspace/create", payload: { args: { request: { path: "/workspace" } } } }) });
  assert.equal(response.status, 403); assert.equal(reached, false);
});

test("plugin apply admission covers native HTTP prompt forwarding and refuses a concurrent apply", async t => {
  const f = await fixture(t);
  let applying = true;
  let admissions = 0;
  f.manager.pluginService = {
    withAdmission: async (_project, operation) => {
      admissions++;
      if (applying) throw new HttpError(423, "plugin_apply_in_progress", "Applying plugin settings.");
      return operation();
    },
  };
  const request = () => fetch(`${f.base}/api/session/prompt`, { method: "POST", headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "prompt", method: "session/prompt", payload: { args: { request: {requestId:"prompt",sessionId:"plugin-session",mode:"queue",content:[{type:"text",text:"Native question"}]} } } }) });
  assert.equal((await request()).status, 423);
  applying = false;
  assert.equal((await request()).status, 200);
  assert.equal(admissions, 2);
});

test("PostgreSQL plugin fence holds native mux admission through kernel ACK and retains an unknown disconnect", {
  skip: !process.env.OPEN_SCIENCE_TEST_POSTGRES_URL, timeout: 10000,
}, async t => {
  const { ControlPlaneDatabase } = await import("../src/controlPlaneDatabase.mjs");
  const { PluginService } = await import("../src/pluginService.mjs");
  const f = await fixture(t);
  const url = new URL(process.env.OPEN_SCIENCE_TEST_POSTGRES_URL);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname)); assert.match(url.pathname, /evimed_test/);
  const db = new ControlPlaneDatabase({ databaseUrl: url.href, databasePoolMax: 6, databaseConnectionTimeoutMs: 2000 });
  const project = await f.store.requireProject(f.user, "default");
  await db.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Native admission','development')", [f.user.id]);
  await db.query("INSERT INTO evimed_control.projects(user_id,id,name,quota_bytes) VALUES ($1,$2,'Native',1000000)", [f.user.id, project.id]);
  t.after(async () => { await db.query("DELETE FROM evimed_control.users WHERE id=$1", [f.user.id]); await db.close(); });
  // An admission waits for an apply up to `admissionWaitMs` (20 s by default, since 2026-10-04) before it is refused with
  // `plugin_apply_in_progress`; the test holds the apply's lock only until it has seen that refusal, so the wait is short here.
  const service = new PluginService(db, { admissionWaitMs: 300 }); f.manager.pluginService = service;f.manager.promptAdmissionDatabase=db;
  const connection = f.connect(); await connection.opened;
  connection.send(open("plugin-prompt", "session/prompt",{request:{requestId:"plugin-prompt",sessionId:"plugin-session",mode:"queue",content:[{type:"text",text:"Question"}]}}));
  assert.equal((await connection.next()).type, "item");
  const lockKey = `plugin-project:${f.user.id}:${project.id}`;
  const claim = () => db.transaction(client => client.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired", [lockKey]));
  assert.equal((await claim()).rows[0].acquired, false, "the item is not the terminal ACK");
  for (const peer of f.peers) peer.send(JSON.stringify({ type: "end", streamId: "plugin-prompt" }));
  assert.equal((await connection.next()).type, "end");
  for (let n = 0; n < 50; n++) { if ((await claim()).rows[0].acquired) break; await delay(10); }
  assert.equal((await claim()).rows[0].acquired, true);
  await db.transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [lockKey]);
    const before = f.received.length; connection.send(open("during-apply", "session/prompt",{request:{requestId:"during-apply",sessionId:"plugin-session",mode:"queue",content:[{type:"text",text:"Question"}]}}));
    assertNativeError(await connection.next(), "during-apply", "plugin_apply_in_progress");
    await connection.next(); assert.equal(f.received.length, before);
  });
  connection.send(open("unknown-prompt", "session/prompt",{request:{requestId:"unknown-prompt",sessionId:"plugin-session",mode:"queue",content:[{type:"text",text:"Question"}]}})); await connection.next();
  connection.ws.terminate();
  for (let n = 0; n < 50; n++) { if (await service.hasPendingPrompts(project)) break; await delay(10); }
  assert.equal(await service.hasPendingPrompts(project), true);
});

test("releasing a frame closes its own connections before it answers, and nobody else's", { timeout: 5000 }, async (t) => {
  // The shell waits on this release before it starts another project's
  // runtime (2026-09-23 UI plan §2.2): a connection still counted when it
  // answers is a slot `makeRoomFor` will not give away.
  const f = await fixture(t);
  const project = await f.store.requireProject(f.user, "default");
  const released = f.connect();
  assert.equal(await released.opened, 101);
  const other = issueRuntimeUiFrame({ config: f.config, req: { headers: { cookie: f.loginCookie } }, user: f.user, session: f.session, project });
  const kept = f.connect({ Cookie: `${f.loginCookie}; ${other.cookie.split(";")[0]}` }, `${other.prefix}api/remote.mux`);
  assert.equal(await kept.opened, 101);
  await eventually(() => f.manager.activeProxyCountForProject(project) === 2);

  assert.equal(await f.ui.releaseFrame(f.frame.frameId, "another-user"), 0, "a frame id alone closes no one's connection");
  assert.equal(released.ws.readyState, WebSocket.OPEN);

  const closed = once(released.ws, "close");
  assert.equal(await f.ui.releaseFrame(f.frame.frameId, f.user.id), 1);
  assert.equal(f.manager.activeProxyCountForProject(project), 1, "counted as released by the time the release answers");
  await closed;
  assert.equal(kept.ws.readyState, WebSocket.OPEN, "the other frame keeps its connection");
  assert.equal(await f.ui.releaseFrame(f.frame.frameId, f.user.id), 0, "a second release has nothing left to close");
});

test("a notice page says what stopped the conversation in the shell's own words, and never names the kernel", async (t) => {
  const f = await fixture(t);
  f.manager.proxy = async () => { throw new HttpError(429, "runtime_limit_exceeded", "Too many running runtimes for this user; limit is 2."); };
  const capped = await fetch(`${f.base}/`, { headers: { cookie: f.cookie } });
  assert.equal(capped.status, 429);
  const cappedPage = await capped.text();
  f.manager.proxy = async () => { throw new HttpError(409, "memory_source_cleanup_busy", "Maintenance in progress."); };
  const maintenance = await fetch(`${f.base}/`, { headers: { cookie: f.cookie } });
  assert.equal(maintenance.status, 409);
  assert.equal(maintenance.headers.get("retry-after"), null);
  const waiting = await maintenance.text();
  assert.match(waiting, /正在整理记忆/);
  assert.match(waiting, /"memory_source_cleanup_busy"/);
  assert.doesNotMatch(waiting, /对话暂时打不开|稍后重试/);
  assert.ok(cappedPage.includes("你同时进行的研究已达上限，先结束一个再试。"), cappedPage);
  assert.ok(cappedPage.includes('"runtime_limit_exceeded"'), "the shell is told the code");
  // The deployment's full house is a different sentence and a different code: the shell waits it out by itself.
  f.manager.proxy = async () => { throw new HttpError(429, "runtime_capacity_full", "Every runtime slot of the server is taken; limit is 4.", { retryAfterSeconds: 5 }); };
  const full = await fetch(`${f.base}/`, { headers: { cookie: f.cookie } });
  assert.equal(full.status, 429);
  const fullPage = await full.text();
  assert.ok(fullPage.includes("所有研究环境都在使用中，空出后会自动开始。"), fullPage);
  assert.ok(fullPage.includes('"runtime_capacity_full"'), "the shell is told the code");
  assert.ok(!fullPage.includes("limit is 4"), "and never the English reason");
  f.config.runtimeUiProxyEnabled = false;
  const off = await fetch(`${f.base}/`, { headers: { cookie: f.cookie } });
  assert.equal(off.status, 404);
  const offPage = await off.text();
  assert.ok(offPage.includes("对话暂不可用"), offPage);
  for (const page of [cappedPage, offPage]) assert.ok(!page.includes("内核"), page);
});

test('native model selection permits only the certified Flash route and closed reasoning choices', async t => {
  const f = await fixture(t);
  const request = selected => fetch(`${f.base}/api/session/selectModel`, { method: 'POST', headers: {
    cookie: f.cookie, origin: UI_ORIGIN, 'content-type': 'application/json',
  }, body: JSON.stringify({ type: 'client-request', rpcId: 'select-effort', method: 'session/selectModel',
    payload: { args: { request: { sessionId: 's-one', provider: 'deepseek-official', model: f.config.deepseekModel, ...selected } } } }) });
  assert.equal((await request({})).status, 200, 'native selection may omit an explicit effort');
  for (const reasoningEffort of ['off', 'low', 'high', 'max']) assert.equal((await request({ reasoningEffort })).status, 200);
  for (const invalid of [{ model: 'deepseek-v4-pro' }, { provider: 'other-provider' }, { reasoningEffort: 'unbounded' }, { apiKey: 'not-an-allowed-setting' }]) {
    assert.equal((await request(invalid)).status, 403);
  }
  assert.equal(isDeniedRuntimeUiMethod('models/catalog'), false);
  assert.equal(isDeniedRuntimeUiMethod('models/initializeDefaultModel'), true);
  assert.equal(isDeniedRuntimeUiMethod('credentials/set'), true);
});

test('every thinking intensity the composer offers is one the proxy admits, and every one it admits has a word there', async t => {
  // The researcher's model seat (「思考强度」, packages/harness-port) names each level in Chinese and sends the kernel's own selection for it. A level
  // on one side and not the other is a choice the page offers and the proxy refuses, or one the proxy admits and the page cannot name.
  const offered = Object.keys(FRAME_VOCABULARY.reasoningEffortLabels);
  assert.deepEqual(offered, [...MODEL_REASONING_EFFORTS]);
  assert.ok(Object.values(FRAME_VOCABULARY.reasoningEffortLabels).every(word => /^[\u4e00-\u9fff]+$/.test(word)), 'each in Chinese, with no English effort name');
  const f = await fixture(t);
  for (const reasoningEffort of offered) {
    const response = await fetch(`${f.base}/api/session/selectModel`, { method: 'POST', headers: {
      cookie: f.cookie, origin: UI_ORIGIN, 'content-type': 'application/json',
    }, body: JSON.stringify({ type: 'client-request', rpcId: `offered-${reasoningEffort}`, method: 'session/selectModel',
      payload: { args: { request: { sessionId: 's-one', provider: 'deepseek-official', model: f.config.deepseekModel, reasoningEffort } } } }) });
    assert.equal(response.status, 200, `${reasoningEffort} is offered by the page and refused by the proxy`);
  }
});

test('native mux selection preserves the effort and rejects provider or metadata changes before forwarding', async t => {
  const checked = [];
  const f = await fixture(t, {}, {}, { authorizePrompt: async (_project, sessionId) => {
    checked.push(sessionId);
    if (sessionId === 'private-source') throw new HttpError(403, 'agent_background_only', 'Private source session.');
  } });
  const connection = f.connect();
  assert.equal(await connection.opened, 101);
  const selected = { sessionId: 's-one', provider: 'deepseek-official', model: f.config.deepseekModel };
  for (const reasoningEffort of ['off', 'low', 'high', 'max']) {
    connection.send(open(`effort-${reasoningEffort}`, 'session/selectModel', { request: { ...selected, reasoningEffort } }));
    assert.equal((await connection.next()).type, 'item');
    assert.equal(f.received.at(-1).payload.args.request.reasoningEffort, reasoningEffort);
  }
  const before = f.received.length;
  for (const [index, invalid] of [{ provider: 'other' }, { model: 'deepseek-v4-pro' }, { reasoningEffort: 'medium' },
    { providerSettings: {} }, { sessionId: 'private-source' }].entries()) {
    const streamId = `invalid-${index}`;
    connection.send(open(streamId, 'session/selectModel', { request: { ...selected, ...invalid } }));
    assertNativeError(await connection.next(), streamId, index === 4 ? 'agent_background_only' : 'runtime_ui_model_selection_forbidden');
    assert.equal((await connection.next()).type, 'end');
  }
  assert.equal(f.received.length, before);
  assert.deepEqual(checked, ['s-one', 's-one', 's-one', 's-one', 'private-source']);
});


test("native HTTP and mux freeze context only for admitted prompts without rewriting identity or queue mode", async t => {
  const frozen = [];
  const f = await fixture(t, {}, {}, {
    authorizePrompt: async (_project, sessionId) => { if (sessionId === "private") throw new HttpError(403, "agent_background_only", "Internal"); },
    preparePrompt: async (project, request) => { frozen.push({ userId: project.userId, projectId: project.id, request: structuredClone(request) }); },
  });
  const forwarded = [];
  f.manager.proxy = async (req, res) => { forwarded.push(req.__openScienceProxyBody.toString("utf8")); res.writeHead(200); res.end("{}"); };
  const request = { requestId: "actual-request-A", sessionId: "ordinary", mode: "queue", content: [{ type: "text", text: "Current A" }] };
  const rpc = JSON.stringify({ type: "client-request", rpcId: "transport-only-id", method: "session/prompt", payload: { args: { request } } });
  const post = body => fetch(`${f.base}/api/session/prompt`, { method: "POST", headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" }, body });
  assert.equal((await post(rpc)).status, 200);
  assert.deepEqual(forwarded, [rpc]);
  assert.deepEqual(frozen, [{ userId: f.user.id, projectId: "default", request }]);
  const denied = JSON.stringify({ type: "client-request", rpcId: "denied", method: "session/prompt", payload: { args: { request: { ...request, sessionId: "private" } } } });
  assert.equal((await post(denied)).status, 403);
  assert.equal(frozen.length, 1);
  const c = f.connect(); assert.equal(await c.opened, 101);
  const steer = open("transport-B", "session/prompt", { request: { ...request, requestId: "actual-request-B", mode: "steer" } });
  c.send(steer); assert.equal((await c.next()).type, "item");
  assert.deepEqual(f.received.at(-1), steer);
  assert.deepEqual(frozen[1].request, steer.payload.args.request);
});

test("native attendance is committed before HTTP or mux forwarding, and a receipt that cannot be written never refuses the prompt", async t => {
  let unavailable = true;
  const receipts = [], forwarded = [];
  const f = await fixture(t, {}, {}, {
    recordPromptAttendance: async (user, project, request) => {
      assert.equal(user.id, f.user.id); assert.equal(project.id, 'default');
      if (unavailable) throw new HttpError(503, 'runtime_prompt_rejected', 'Attendance receipt could not be mirrored.');
      receipts.push({ requestId: request.requestId, forwardedBefore: forwarded.length + f.received.length });
    },
    preparePrompt: async () => { throw new Error('Optional enrichment unavailable'); },
    recordPromptActor: async () => { throw new Error('Optional extension binding unavailable'); },
  });
  f.manager.proxy = async (req, res) => { forwarded.push(req.__openScienceProxyBody.toString('utf8')); res.writeHead(200); res.end('{}'); };
  const request = { requestId: 'attendance-http', sessionId: 'ordinary', mode: 'queue', content: [{ type: 'text', text: 'Question' }] };
  const post = (body = request) => fetch(`${f.base}/api/session/prompt`, { method: 'POST', headers: { cookie: f.cookie, origin: UI_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'transport', method: 'session/prompt', payload: { args: { request: body } } }) });
  // A disk or mirror that cannot take the receipt costs the turn its proof of a person, never the person's message (review F5).
  assert.equal((await post()).status, 200);
  assert.equal(forwarded.length, 1);
  const c = f.connect(); assert.equal(await c.opened, 101);
  c.send(open('attendance-failed', 'session/prompt', { request: { ...request, requestId: 'attendance-mux-failed' } }));
  assert.equal((await c.next()).type, 'item');
  assert.equal(f.received.length, 1);
  unavailable = false;
  assert.equal((await post({ ...request, requestId: 'attendance-http-ok' })).status, 200);
  const d = f.connect(); assert.equal(await d.opened, 101);
  d.send(open('attendance-ok', 'session/prompt', { request: { ...request, requestId: 'attendance-mux' } }));
  assert.equal((await d.next()).type, 'item');
  // Written before forwarding whenever it can be written.
  assert.deepEqual(receipts, [{ requestId: 'attendance-http-ok', forwardedBefore: 2 }, { requestId: 'attendance-mux', forwardedBefore: 3 }]);
  assert.equal(forwarded.length, 2); assert.equal(f.received.length, 2);
});

test("failed native supplemental context never refuses an otherwise authorized prompt", async t => {
  const audits = [];
  const f = await fixture(t, {}, {}, { preparePrompt: async () => { throw new HttpError(503, "handbook_context_timeout", "Context timed out"); },
    audit: async (event, detail) => audits.push({ event, ...detail }) });
  const request = { type: "client-request", rpcId: "transport", method: "session/prompt",
    payload: { args: { request: { requestId: "input", sessionId: "ordinary", mode: "queue", content: [{ type: "text", text: "Question" }] } } } };
  const response = await fetch(`${f.base}/api/session/prompt`, { method: "POST", headers: { cookie: f.cookie, origin: UI_ORIGIN, "content-type": "application/json" }, body: JSON.stringify(request) });
  assert.equal(response.status, 200);
  assert.ok(audits.some(item => item.code === "handbook_context_timeout"));
});

test('HTTP and mux personal-generation barriers refuse stale new turns before context/observation, while running native steer remains usable', { timeout: 10000 }, async t => {
  let prepared = 0
  const f = await fixture(t, {}, {}, { authorizePrompt: async () => {}, preparePrompt: async () => { prepared++ } })
  const project = await f.store.requireProject(f.user, 'default')
  const pin = { skillId: 'removed-skill', revision: 1, digest: `sha256:${'a'.repeat(64)}` }
  f.manager.runtimes.set(f.manager.key(project), { personalSkillGeneration: { pins: [pin] } })
  f.manager.personalSkillGenerations = { current: async () => ({ payload: { desired: { pins: [] } } }) }
  let running = true
  let admitted = false
  f.manager.pluginService = { withAdmission: async (_project, work) => { admitted = true; try { return await work() } finally { admitted = false } } }
  f.manager.callKernel = async (_runtime, _project, method) => {
    assert.equal(admitted, true)
    assert.equal(method, 'session/list')
    return { items: [{ sessionId: 'existing-turn', running }] }
  }
  let httpForwarded = 0
  f.manager.proxy = async (_req, res) => { httpForwarded++; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}') }
  const httpPrompt = request => fetch(`${f.base}/api/session/prompt`, { method: 'POST', headers: {
    cookie: f.cookie, origin: UI_ORIGIN, 'content-type': 'application/json',
  }, body: JSON.stringify({ type: 'client-request', rpcId: 'personal-prompt', method: 'session/prompt', payload: { args: { request } } }) })
  const queue = { sessionId: 'existing-turn', requestId: 'queue-new', mode: 'queue', content: [{ type: 'text', text: '/removed-method' }] }
  assert.equal((await httpPrompt(queue)).status, 409)
  assert.equal(prepared, 0)
  assert.equal(httpForwarded, 0)
  const steer = { ...queue, requestId: 'steer-old', mode: 'steer' }
  assert.equal((await httpPrompt(steer)).status, 200)
  assert.equal(prepared, 1)
  const connection = f.connect(); await connection.opened
  connection.send(open('stale-queue', 'session/prompt', { request: queue }))
  assertNativeError(await connection.next(), 'stale-queue', 'extension_contract_invalid')
  assert.deepEqual(await connection.next(), { type: 'end', streamId: 'stale-queue' })
  assert.equal(f.received.length, 0)
  assert.equal(prepared, 1)
  connection.send(open('active-steer', 'session/prompt', { request: steer }))
  assert.equal((await connection.next()).type, 'item')
  assert.equal(f.received.length, 1)
  for (const peer of f.peers) peer.send(JSON.stringify({ type: 'end', streamId: 'active-steer' }))
  assert.equal((await connection.next()).type, 'end')
  running = false
  connection.send(open('idle-steer', 'session/prompt', { request: steer }))
  assertNativeError(await connection.next(), 'idle-steer', 'extension_contract_invalid')
  await connection.next()
  assert.equal(f.received.length, 1)
  f.manager.runtimes.get(f.manager.key(project)).personalSkillGeneration = { pins: [] }
  assert.equal((await httpPrompt(queue)).status, 200, 'safe baseline preserves ordinary research')
})


test('HTTP and mux bind only the authenticated actor after generation admission, and binding failure leaves core forwarding usable',async t=>{
  const bindings=[],audits=[];let fail=false;
  const f=await fixture(t,{}, {}, {recordPromptActor:async(user,project,request)=>{assert.equal(user.id,f.user.id);assert.equal(project.id,'default');if(fail)throw new HttpError(503,'product_state_unavailable','Fixture binding failure');bindings.push({actor:user.id,request:structuredClone(request)});},audit:async(event,detail)=>audits.push({event,...detail})});
  const request={requestId:'actual-actor-http',sessionId:'ordinary',mode:'queue',content:[{type:'text',text:'Question'}]};
  const post=body=>fetch(`${f.base}/api/session/prompt`,{method:'POST',headers:{cookie:f.cookie,origin:UI_ORIGIN,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'transport',method:'session/prompt',payload:{args:{request:body}}})});
  assert.equal((await post(request)).status,200);assert.deepEqual(bindings[0],{actor:f.user.id,request});
  f.manager.assertPersonalSkillPromptGeneration=async()=>{throw Object.assign(new HttpError(409,'extension_contract_invalid','Stale'),{definitivelyRejected:true});};
  assert.equal((await post({...request,requestId:'refused'})).status,409);assert.equal(bindings.length,1);
  const connection=f.connect();await connection.opened;connection.send(open('actor-stale-mux','session/prompt',{request:{...request,requestId:'refused-mux'}}));
  assertNativeError(await connection.next(),'actor-stale-mux','extension_contract_invalid');await connection.next();assert.equal(bindings.length,1);
  f.manager.assertPersonalSkillPromptGeneration=async()=>{};
  const frame=open('actor-mux','session/prompt',{request:{...request,requestId:'actual-actor-mux'}});connection.send(frame);assert.equal((await connection.next()).type,'item');assert.deepEqual(bindings[1],{actor:f.user.id,request:frame.payload.args.request});
  for(const peer of f.peers)peer.send(JSON.stringify({type:'end',streamId:'actor-mux'}));assert.equal((await connection.next()).type,'end');
  fail=true;assert.equal((await post({...request,requestId:'unbound-core'})).status,200);assert(audits.some(item=>item.event==='extension.actor.bind'&&item.userId===f.user.id));assert.equal(bindings.length,2);
});

test("unconfirmed managed browser release cannot keep native frame transports alive", { timeout: 5000 }, async t => {
  const f = await fixture(t, {}, {}, { managedBrowser: {
    releaseFrame: async () => { throw new HttpError(503, "managed_browser_unavailable", "Cleanup unconfirmed"); },
    close: async () => {},
  } });
  const project = await f.store.requireProject(f.user, "default");
  const connection = f.connect();assert.equal(await connection.opened, 101);
  await eventually(() => f.manager.activeProxyCountForProject(project) === 1);
  const closed = once(connection.ws, "close");
  await assert.rejects(f.ui.releaseFrame(f.frame.frameId, f.user.id), { code: "managed_browser_unavailable" });
  await closed;
  assert.equal(f.manager.activeProxyCountForProject(project), 0);
});

test("runtime UI shutdown joins its sockets and listener even when browser cleanup fails", { timeout: 5000 }, async t => {
  let refuse = true;
  const f = await fixture(t, {}, {}, { managedBrowser: {
    releaseFrame: async () => {},
    close: async () => { if (refuse) throw new HttpError(503, "managed_browser_unavailable", "Cleanup unconfirmed"); },
  } });
  const connection = f.connect();assert.equal(await connection.opened, 101);
  const closed = once(connection.ws, "close");
  try { await assert.rejects(f.ui.close(), { code: "managed_browser_unavailable" }); }
  finally { refuse = false; }
  await closed;
  assert.equal(f.ui.address(), null);
});

test("a refused native upload cannot record activity for a foreign project", { timeout: 5000 }, async (t) => {
  const attempts = [];
  const f = await fixture(t, {}, {}, { recordUploadAttempt: async (project) => { attempts.push(project.id); } });
  const response = await fetch(`${f.base}/api/session/uploadFileBinary`, {
    method: "POST", headers: { Origin: UI_ORIGIN, "content-type": "application/octet-stream" }, body: Buffer.from("input"),
  });
  assert.equal(response.status, 401);
  assert.deepEqual(attempts, []);
});

test("maintenance rejects cold native frame GET and WebSocket starts while warm reads remain available", async t => {
  const f = await fixture(t);
  let blocked = true, creations = 0, admissions = 0;
  f.manager.runtimeCreationMutation = async operation => {
    admissions += 1;
    if (blocked) throw new HttpError(503, 'maintenance_active', 'Draining');
    return operation();
  };
  // Exercise the actual shared creation boundary rather than the fixture's start stub.
  f.manager.start = RuntimeManager.prototype.start.bind(f.manager);
  f.manager.proxy = RuntimeManager.prototype.proxy.bind(f.manager);
  f.manager.startKernel = async project => {
    creations += 1;
    return { project, workspaceDir: project.workspaceDir, proxyWorkspaceDir: project.workspaceDir,
      url: 'http://kernel.local', socketPath: path.join(f.dataDir, 'mux.sock'), cookie: 'kernel_auth=internal-only', close: async () => {} };
  };
  f.config.runtimeMode = 'kernel';
  f.upstream.on('request', (_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html><body>fixture</body></html>'); });
  assert.equal((await fetch(`${f.base}/`, { headers: { cookie: f.cookie } })).status, 503);
  assert.equal(await f.connect().opened, 503);
  assert.equal(creations, 0);
  assert.equal(admissions, 2);
  blocked = false;
  const project = await f.store.requireProject(f.user, 'default');
  await f.manager.start(project);
  blocked = true;
  assert.equal((await fetch(`${f.base}/`, { headers: { cookie: f.cookie } })).status, 200);
  assert.equal(await f.connect().opened, 101);
  assert.equal(creations, 1);
  assert.equal(admissions, 3, 'warm GET and WebSocket reads do not request creation admission');
});

test('native HTTP and mux human prompts share the managed continuation proof-to-ack exclusion',async t=>{
 for(const transport of ['http','mux']) await t.test(transport,async t=>{
  let prepared;const preparedPromise=new Promise(resolve=>{prepared=resolve;});const f=await fixture(t,{}, {},{preparePrompt:async()=>{prepared();}});const project=await f.store.requireProject(f.user,'default');
  let entered,releaseProof,wireEntered,releaseAck;const enteredPromise=new Promise(resolve=>{entered=resolve;}),proof=new Promise(resolve=>{releaseProof=resolve;}),wirePromise=new Promise(resolve=>{wireEntered=resolve;}),ack=new Promise(resolve=>{releaseAck=resolve;});let forwarded=0;
  f.manager.proxy=async(_req,res)=>{forwarded++;res.writeHead(200,{'content-type':'application/json'});res.end('{}');};
  f.manager.runtimes.set(f.manager.key(project),await f.manager.start(project));
  f.manager.assertInteractiveRuntimeAvailable=()=>{};f.manager.assertPersonalSkillPromptGeneration=async()=>{};f.manager.refreshCapsuleMethods=async()=>{};f.manager.enforceProjectQuota=async()=>{};
  f.manager.callKernel=async(_runtime,_project,method)=>{if(method==='session/prompt'){wireEntered();await ack;}return{};};
  const completion=f.manager.dispatchPrompt(project,'same_session',{text:'Original managed calculation completion',beforePrompt:async()=>{entered();await proof;}});await enteredPromise;
  let human,c;
  if(transport==='http') human=fetch(`${f.base}/api/session/prompt`,{method:'POST',headers:{Cookie:f.cookie,Origin:UI_ORIGIN,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'rpc-human',method:'session/prompt',payload:{args:{request:{requestId:'human',sessionId:'same_session',mode:'queue',content:[{type:'text',text:'A newer human question'}]}}}})});
  else {c=f.connect();assert.equal(await c.opened,101);c.send(open('human','session/prompt',{request:{requestId:'human',sessionId:'same_session',mode:'queue',content:[{type:'text',text:'A newer human question'}]}}));}
  await preparedPromise;assert.equal(forwarded,0);assert.equal(f.received.length,0);
  releaseProof();await wirePromise;assert.equal(forwarded,0);assert.equal(f.received.length,0,'neither native carrier may submit before managed acceptance');
  releaseAck();await completion;
  if(transport==='http'){const response=await human;assert.equal(response.status,200);await response.json();assert.equal(forwarded,1);}
  else {assert.equal((await c.next()).type,'item');assert.equal(f.received[0].endpoint,'session/prompt');for(const peer of f.peers)peer.send(JSON.stringify({type:'end',streamId:'human'}));assert.equal((await c.next()).type,'end');}
 });
});


test('only successful authenticated native raw uploads retain original byte receipts', { timeout: 5000 }, async t => {
  const successes = [];
  const f = await fixture(t, {}, {}, { recordUploadSuccess: async (project, upload) => { successes.push({ project: project.id, ...upload }); } });
  let responseStatus = 200;
  f.manager.proxy = async (req, res, _project, _suffix, options) => {
    const body = Buffer.from(JSON.stringify(responseStatus === 200 ? { ok: true, value: { receiptId: 'native-success', file: { attachmentId: 'file', name: 'baseline.csv', bytes: bytes.length } } } : { error: 'rejected' }));
    await options.observeResponse?.({ status: responseStatus, body, contentType: 'application/json' });
    res.writeHead(responseStatus, { 'content-type': 'application/json' }); res.end(body);
  };
  const bytes = Buffer.from('original,patient\n1,62\n');
  const upload = () => fetch(`${f.base}/api/session/uploadFileBinary?sessionId=s1&name=baseline.csv`, {
    method: 'POST', headers: { Cookie: f.cookie, Origin: UI_ORIGIN, 'content-type': 'application/octet-stream' }, body: bytes,
  });
  assert.equal((await upload()).status, 200);
  assert.equal(successes.length, 1);
  assert.equal(successes[0].project, 'default'); assert.equal(successes[0].sessionId, 's1');
  assert.deepEqual(successes[0].bytes, bytes);
  responseStatus = 422;
  assert.equal((await upload()).status, 422); assert.equal(successes.length, 1);
});


test('a failed copy of the original bytes leaves the native upload successful and is audited', { timeout: 5000 }, async t => {
  const audits = [];
  const f = await fixture(t, {}, {}, {
    recordUploadSuccess: async () => { throw Object.assign(new Error('full'), { code: 'project_capacity_exceeded' }); },
    audit: async (event, fields) => { audits.push({ event, ...fields }); },
  });
  const bytes = Buffer.from('original,patient\n1,62\n');
  f.manager.proxy = async (req, res, _project, _suffix, options) => {
    const body = Buffer.from(JSON.stringify({ ok: true, value: { receiptId: 'native-success', file: { attachmentId: 'file', name: 'baseline.csv', bytes: bytes.length } } }));
    await options.observeResponse?.({ status: 200, body, contentType: 'application/json' });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(body);
  };
  const response = await fetch(`${f.base}/api/session/uploadFileBinary?sessionId=s1&name=baseline.csv`, {
    method: 'POST', headers: { Cookie: f.cookie, Origin: UI_ORIGIN, 'content-type': 'application/octet-stream' }, body: bytes,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).value.receiptId, 'native-success');
  assert.deepEqual(audits.filter(entry => entry.event === 'vcr.upload_original.record').map(entry => entry.code), ['project_capacity_exceeded']);
});


test('native Remote file-upload fallback retains only upstream-confirmed original bytes', { timeout: 5000 }, async t => {
  const successes = [];
  const f = await fixture(t, {}, {}, { recordUploadSuccess: async (project, upload) => { successes.push({ project: project.id, ...upload }); } });
  const c = f.connect({ Origin: SHELL_ORIGIN }); assert.equal(await c.opened, 101);
  const bytes = Buffer.from('id,case\n01,Original patient\n');
  c.send(open('receipt-upload', 'fileUploads/upload', { agentId: 's1', request: { name: 'cases.csv', data: bytes.toString('base64') } }));
  assert.equal((await c.next()).value.reached, 'fileUploads/upload');
  assert.equal(successes.length, 0, 'an arbitrary upstream item is not a successful upload receipt');
  const request = f.received.find(frame => frame.streamId === 'receipt-upload');
  for (const peer of f.peers) peer.send(JSON.stringify({ type: 'item', streamId: request.streamId,
    value: { receiptId: 'native-receipt', file: { attachmentId: 'native-attachment', name: 'cases.csv', bytes: bytes.length } } }));
  await c.next();
  assert.equal(successes.length, 1); assert.deepEqual(successes[0].bytes, bytes); assert.equal(successes[0].sessionId, 's1');
});

test('a shared native frame reads the skill catalogue and the GoalBar of its own conversation, projected, and nothing of another', { timeout: 10000 }, async t => {
  const shared = { allowed: true, inputs: [], locked: false };
  const f = await fixture(t, {}, {}, { shared });
  const reached = [];
  f.manager.proxy = RuntimeManager.prototype.proxy.bind(f.manager);
  f.upstream.on('request', (req, res) => {
    const parts = []; req.on('data', part => parts.push(part));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(parts).toString()); reached.push(body.method);
      const value = body.method === 'skills/list' ? { skills: [{ name: 'literature', description: 'd', path: '/home/owner/skills/literature/SKILL.md' }, { name: 'personal-owner-only', path: '/x' }] }
        : { v: 'loopx_goalbar_response_v2', op: body.payload.op, sessionId: body.payload.sessionId, result: { kind: 'absent' } };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value } }));
    });
  });
  const rpc = (method, payload) => fetch(`${f.base}/api/${method}`, { method: 'POST', headers: { cookie: f.cookie, Origin: UI_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: `rpc-${reached.length}`, method, payload }) });
  const skills = await rpc('skills/list', { args: { request: { sessionId: 'shared-root' } } });
  assert.equal(skills.status, 200);
  assert.deepEqual((await skills.json()).result.value, { skills: [{ name: 'literature', description: 'd' }] });
  assert.equal((await rpc('skills/list', { args: { request: { sessionId: 'private-owner' } } })).status, 403);
  const bar = (op, sessionId) => ({ v: 'loopx_goalbar_request_v2', op, sessionId, ...(op === 'start' ? { expected: { goalId: 'g', loopxAgentId: 'a' } } : {}) });
  const read = await rpc('loopx.goalbar', bar('read', 'shared-root'));
  assert.equal(read.status, 200); assert.equal((await read.json()).result.value.result.kind, 'absent');
  assert.equal((await rpc('loopx.goalbar', bar('read', 'private-owner'))).status, 403);
  assert.equal((await rpc('loopx.goalbar', bar('start', 'shared-root'))).status, 403);
  assert.deepEqual(reached, ['skills/list', 'loopx.goalbar']);
  shared.allowed = false;
  assert.equal((await rpc('skills/list', { args: { request: { sessionId: 'shared-root' } } })).status, 403);
});

test('ordinary native HTTP and mux fence deleted identities and recheck in-flight output', { timeout: 10000 }, async t => {
  const deleted = new Set();
  const sourceDeletion = {
    async authorize(_project, _method, payload) { if (deleted.has(payload?.args?.sessionId)) throw new HttpError(404, 'runtime_session_not_found', 'Conversation not found.'); },
    async projectValue(project, method, payload, value) {
      await this.authorize(project,method,payload);
      return {forward:true,value:Array.isArray(value)?value.filter(row=>!deleted.has(row.sessionId)):value};
    },
  };
  const f=await fixture(t, {}, {}, {sourceDeletion});
  f.manager.proxy=RuntimeManager.prototype.proxy.bind(f.manager);
  f.upstream.on('request',(req,res)=>{ const chunks=[];req.on('data',part=>chunks.push(part));req.on('end',()=>{
    const call=JSON.parse(Buffer.concat(chunks).toString());
    if(call.method==='session/list') deleted.add('gone');
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({type:'server-response',rpcId:call.rpcId,result:{ok:true,value:[{sessionId:'gone',title:'private'},{sessionId:'keep'}]}}));
  });});
  const rpc=(method,args)=>fetch(`${f.base}/api/${method}`,{method:'POST',headers:{cookie:f.cookie,Origin:UI_ORIGIN,'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'r',method,payload:{args}})});
  const list=await (await rpc('session/list',{_request:{}})).json();
  assert.deepEqual(list.result.value,[{sessionId:'keep'}]);
  assert.equal((await rpc('session/page',{sessionId:'gone'})).status,404);
  const c=f.connect();assert.equal(await c.opened,101);
  c.send(open('deleted-read','session/page',{sessionId:'gone'}));
  assert.equal((await c.next()).type,'error');
  assert.equal(f.received.some(frame=>frame.streamId==='deleted-read'),false);
});

test('raw native upload repeats its source fence after runtime startup even without an upload receipt observer', {timeout:10000}, async t=>{
  let deleted=false;
  const sourceDeletion={authorize:async()=>{},projectValue:async(_p,_m,_a,value)=>({forward:true,value}),assertAvailable:async()=>{if(deleted)throw new HttpError(404,'runtime_session_not_found','Conversation not found.');}};
  const f=await fixture(t,{}, {}, {sourceDeletion});
  f.manager.proxy=RuntimeManager.prototype.proxy.bind(f.manager);
  const start=f.manager.start;f.manager.start=async project=>{deleted=true;return start(project);};
  let reached=0;f.upstream.on('request',(req,res)=>{reached++;req.resume();res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');});
  const response=await fetch(`${f.base}/api/session/uploadFileBinary?sessionId=a&name=test.txt`,{method:'POST',headers:{cookie:f.cookie,Origin:UI_ORIGIN,'content-type':'application/octet-stream'},body:'source bytes'});
  assert.equal(response.status,404);assert.equal(reached,0);
});


test('HTTP and mux stops bypass saturated prompt permits and forward despite receipt failure', { timeout: 5000 }, async t => {
  let intents = 0;
  const f = await fixture(t, { memoryRuntimeLockIsolationEnabled: true, databasePoolMax: 10 }, {}, {
    agentRuns: { noteStopRequest: async () => { intents++; throw new Error('receipt unavailable'); } },
  });
  const c = f.connect(); assert.equal(await c.opened, 101);
  const database = { transactionScope: () => null, withoutTransactionClient: work => work(),
    transaction: async () => { throw new Error('stop must not take a prompt transaction'); } };
  const plugins = new PluginService(database, { runtimeLockIsolation: true, databasePoolMax: 10 });
  f.manager.pluginService = plugins; f.manager.promptAdmissionDatabase = database;
  for (let index = 0; index < plugins.admissionClientLimit; index++) await plugins.acquireAdmissionClient();
  // HTTP cancellation must not call start(), which also takes a plugin permit.
  f.manager.start = async () => { throw new Error('stop tried to start behind pending prompts'); };
  const realProxy = f.manager.proxy;
  f.manager.proxy = (...args) => { assert.equal(args[4].controlOnly, true); return realProxy(...args); };
  try {
    c.send(open('saturated-stop', 'session/cancel', { request: { sessionId: 'pending-prompt' } }));
    const wire = await Promise.race([c.next(), new Promise((_, reject) => setTimeout(() => reject(new Error('cancel waited behind prompt permits')), 250))]);
    assert.equal(wire.value.reached, 'session/cancel'); assert.equal((await c.next()).type, 'end');
    const http = await fetch(`${f.base}/api/session/cancel`, { method: 'POST',
      headers: { cookie: f.cookie, origin: UI_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'stop-http', method: 'session/cancel', payload: { args: { request: { sessionId: 'pending-prompt' } } } }) });
    assert.equal(http.status, 200); assert.equal(intents, 2);
    database.withoutTransactionClient = () => { throw new HttpError(409, 'runtime_prompt_admission_busy', 'Local admission failed'); };
    c.send(open('failed-admission-stop', 'session/cancel', { request: { sessionId: 'pending-prompt' } }));
    assert.equal((await c.next()).value.reached, 'session/cancel'); assert.equal((await c.next()).type, 'end');
    assert.equal(intents, 3, 'admission failure still records the stop and forwards it once');
    assert.equal(plugins.admissionClientWaiters.length, 0);
  } finally { while (plugins.admissionClients) plugins.releaseAdmissionClient(); }
});


test('native attachments bind only after a validated upstream response; ledger failure leaves upload usable', { timeout: 5000 }, async t => {
  const entries = [], audits = [];
  let reject = false, status = 200;
  const f = await fixture(t, {}, {}, {
    recordUploadOwnership: async (project, upload) => {
      if (reject) throw Object.assign(new Error('ledger down'), { code: 'ledger_down' });
      entries.push({ owner: project.userId, project: project.id, ...upload });
    },
    audit: async (event, fields) => audits.push({ event, ...fields }),
  });
  const bytes = Buffer.from('content');
  f.manager.proxy = async (req, res, _project, _suffix, options) => {
    const body = Buffer.from(JSON.stringify({ ok: true, value: { receiptId: 'receipt', file: { attachmentId: 'upstream-id', name: 'a.txt', bytes: bytes.length } } }));
    await options.observeResponse?.({ status, body, contentType: 'application/json' });
    res.writeHead(status, { 'content-type': 'application/json' }); res.end(body);
  };
  const upload = () => fetch(`${f.base}/api/session/uploadFileBinary?sessionId=s1&name=a.txt`, {
    method: 'POST', headers: { Cookie: f.cookie, Origin: UI_ORIGIN, 'content-type': 'application/octet-stream' }, body: bytes,
  });
  assert.equal((await upload()).status, 200);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].project, 'default'); assert.ok(entries[0].owner);
  assert.equal(entries[0].fileId, 'upstream-id'); assert.equal(entries[0].sessionId, 's1');
  status = 422; assert.equal((await upload()).status, 422); assert.equal(entries.length, 1);
  status = 200; reject = true; assert.equal((await upload()).status, 200);
  assert.equal(audits.find(row => row.event === 'file.upload_ownership')?.code, 'ledger_down');
});

test('native websocket upload binds upstream attachment to authenticated project', { timeout: 5000 }, async t => {
  const entries = [];
  const f = await fixture(t, {}, {}, { recordUploadOwnership: async (project, upload) => entries.push({ project: project.id, owner: project.userId, ...upload }) });
  const c = f.connect({ Origin: SHELL_ORIGIN }); assert.equal(await c.opened, 101);
  const bytes = Buffer.from('content');
  c.send(open('owned-upload', 'fileUploads/upload', { agentId: 's1', request: { name: 'x.txt', data: bytes.toString('base64') } }));
  await c.next(); assert.equal(entries.length, 0);
  const request = f.received.find(frame => frame.streamId === 'owned-upload');
  for (const peer of f.peers) peer.send(JSON.stringify({ type: 'item', streamId: request.streamId,
    value: { receiptId: 'receipt', file: { attachmentId: 'trusted-id', name: 'x.txt', bytes: bytes.length } } }));
  await c.next(); assert.equal(entries.length, 1);
  assert.equal(entries[0].fileId, 'trusted-id'); assert.equal(entries[0].sessionId, 's1');
  assert.equal(entries[0].project, 'default'); assert.ok(entries[0].owner);
});
