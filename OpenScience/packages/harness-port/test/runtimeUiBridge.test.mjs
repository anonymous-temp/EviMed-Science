/* global setImmediate */
import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../src/runtimeUiBridge.mjs';

/**
 * A 0.1.7 session-list snapshot: the session the main view shows is the row it
 * retains (`retainedBy.mainView`), as the kernel's own plugins read it.
 * @param {string | null} id @param {Record<string, any>} [rows]
 */
function mainView(id, rows = {}) {
  const byId = Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, { id: key, retainedBy: {}, ...row }]));
  if (id) byId[id] = { id, ...(rows[id] ?? {}), retainedBy: { mainView: 1 } };
  return { ids: Object.keys(byId), byId, phase: 'ready', projectionsBySession: {} };
}

function fixture() {
  /** @type {any[]} */ const sent = [];
  /** @type {any[]} */ const calls = [];
  const listeners = new Map();
  let generation = {}; let current = "session-a";
  /** The main-view pages the kernel has registered so far. */
  const panels = new Set(['schedules']);
  let layoutPresent = true;
  /** @type {() => void} */ let generationListener = () => {};
  const parent = { postMessage: (/** @type {any} */ message, /** @type {string} */ origin) => sent.push({ message, origin }) };
  /** @type {{version:number, frameId:string, projectId:string, shellOrigin:string, cwd:unknown, access?:unknown}} */
  const frame = { version: 1, frameId: 'frame-a', projectId: 'project-a', shellOrigin: 'https://app.example', cwd: '/workspace/project-a' };
  const target = { __EVIMED_FRAME__: frame, parent, setTimeout, clearTimeout,
    addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => listeners.set(type, fn), removeEventListener: (/** @type {string} */ type) => listeners.delete(type) };
  /** @type {any} */ const ctx = {
    loader: { await: async () => {} },
    connection: { generation: { getSnapshot: () => generation, subscribe: (/** @type {() => void} */ listener) => { generationListener = listener; return () => {}; } } },
    workspaces: {
      create: async () => ({ workspaceId: 'workspace-a', path: '/workspace/project-a', sessionIds: ['session-new', 'session-canonical'] }),
      list: { getSnapshot: () => ({ items: [] }) },
    },
    sessions: {
      refresh: async () => {}, create: async (/** @type {{sessionId:string}} */ { sessionId }) => { calls.push(['create', sessionId]); return sessionId; },
      scope: (/** @type {string} */ id) => ({ id }),
      list: { getSnapshot: () => mainView(current), subscribe: () => () => {} },
    },
    uiWorkspace: { openSession: (/** @type {string} */ id) => { current = id; calls.push(['open', id]); } },
    // The layout service is optional to the bridge: delivered through `inject` when the kernel has it, absent otherwise.
    inject: (/** @type {string[]} */ names, /** @type {(scope: any) => void} */ deliver) => {
      if (names.includes('layout') && layoutPresent) deliver({ layout: { hasMainPanel: (/** @type {string} */ id) => panels.has(id), selectPanel: (/** @type {string} */ id) => calls.push(['panel', id]) } });
    },
    conversation: { input: { for: (/** @type {any} */ scope) => ({ setDraft: (/** @type {string} */ text) => calls.push(['draft', scope.id, text]) }) } },
    effect: (/** @type {any} */ setup) => { ctx.dispose = setup(); },
  };
  const navigate = (overrides = {}, event = {}) => listeners.get('message')({ origin: frame.shellOrigin, source: parent,
    data: { type: 'evimed.runtime-ui.navigate', version: 1, frameId: frame.frameId, projectId: frame.projectId,
      requestId: 'request-a', seq: 1, intent: { kind: 'create', sessionId: 'session-new', draft: 'Review this evidence' }, ...overrides }, ...event });
  return { ctx, target, sent, calls, listeners, navigate, panels, withoutLayout() { layoutPresent = false; }, replaceGeneration() { generation = {}; generationListener(); } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
/** Long enough for a navigation that opens an existing session: it refreshes the list first. */
const settled = async () => { for (let turn = 0; turn < 10; turn += 1) await settle(); };

test('plugin apply returns synchronously before loader readiness and navigates with native sessions and scoped input', async () => {
  const f = fixture();
  /** @type {any} */ let ready;
  f.ctx.loader.await = () => new Promise(resolve => { ready = resolve; });
  assert.equal(apply(f.ctx, {}, f.target), undefined);
  // Only the announcement goes out before the kernel is ready: the shell
  // answers it with its theme, which is the difference between a first paint
  // that follows the reader's choice and one that follows the default.
  assert.deepEqual(f.sent.map(row => row.message.type), ['evimed.runtime-ui.booted']);
  ready(); await settle(); assert.equal(f.sent[1].message.type, 'evimed.runtime-ui.ready');
  f.navigate(); await settle();
  assert.deepEqual(f.calls, [['create', 'session-new'], ['open', 'session-new'], ['draft', 'session-new', 'Review this evidence']]);
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true));
  assert.ok(f.sent.every(row => row.origin === 'https://app.example'));
  f.ctx.dispose();
});

test('the shell receives the maintenance code only for a definitive native create refusal', async () => {
  for (const code of ['memory_source_cleanup_busy', 'plugin_apply_in_progress', 'runtime_session_create_failed']) {
    const f = fixture();
    f.ctx.sessions.create = async () => { throw Object.assign(new Error('internal failure message'), { code }); };
    apply(f.ctx, {}, f.target);
    await settle();
    f.navigate();
    await settle();
    const ack = f.sent.find(row => row.message.type === 'evimed.runtime-ui.ack')?.message;
    assert.equal(ack?.ok, false);
    assert.equal(ack?.error, code === 'runtime_session_create_failed' ? 'NAVIGATION_FAILED' : code);
    assert.deepEqual(f.calls, []);
    f.ctx.dispose();
  }
});

test('the scheduled-task page is shown over the session once it is open, before the draft, and only that page may be asked for', async () => {
  const f = fixture(); apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', draft: 'Plan it', panel: 'schedules' } }); await settle();
  // After the open, which clears the main view's panel; before the draft, which needs the session's composer.
  assert.deepEqual(f.calls, [['create', 'session-new'], ['open', 'session-new'], ['panel', 'schedules'], ['draft', 'session-new', 'Plan it']]);
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true));
  f.calls.length = 0;
  f.navigate({ requestId: 'request-b', seq: 2, intent: { kind: 'open', sessionId: 'session-new', panel: 'schedules' } }); await settled();
  assert.deepEqual(f.calls, [['open', 'session-new'], ['panel', 'schedules']], 'an open takes the same page');
  // A navigation without the field leaves the main view where the open put it.
  f.calls.length = 0;
  f.navigate({ requestId: 'request-c', seq: 3, intent: { kind: 'open', sessionId: 'session-new' } }); await settled();
  assert.deepEqual(f.calls, [['open', 'session-new']]);
  // Any other page name, or a field of another type, is another origin's payload and does nothing at all.
  for (const [index, panel] of ['settings', 'files', 'Schedules', 'schedules ', '', null, 1, {}, ['schedules']].entries()) {
    f.navigate({ requestId: `request-x${index}`, seq: 10 + index, intent: { kind: 'create', sessionId: `session-x${index}`, panel } }); await settled();
  }
  assert.deepEqual(f.calls, [['open', 'session-new']], 'nothing was created, opened or selected for a page the shell may not ask for');
  assert.ok(!f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && /^request-x/.test(row.message.requestId)));
  f.ctx.dispose();
});

test('ack for schedules panel waits until TaskManagerPage renders and paints a frame', async () => {
  const f = fixture();
  /** @type {Array<(time: number) => void>} */
  const rafQueue = [];
  let mountedPanel = false;
  /** @type {any} */ (f.target).requestAnimationFrame = (/** @type {(time: number) => void} */ cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  /** @type {any} */ (f.target).document = {
    querySelector: (/** @type {string} */ sel) => (mountedPanel && sel === '[data-testid="task-manager-page"]' ? {} : null),
  };
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', panel: 'schedules' } }); await settled();
  assert.deepEqual(f.calls, [['create', 'session-new'], ['open', 'session-new'], ['panel', 'schedules']]);
  assert.equal(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack'), false, 'ack waits until panel paints');

  mountedPanel = true;
  while (rafQueue.length > 0 && !f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack')) {
    const next = rafQueue.shift();
    next?.(0);
    await settle();
  }
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true));
  f.ctx.dispose();
});

test('the scheduled-task page is waited for while the kernel registers it, and a page that never comes leaves the conversation open', async () => {
  const f = fixture(); apply(f.ctx, {}, f.target); await settle();
  f.panels.clear();
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', draft: 'Plan it', panel: 'schedules' } }); await settle();
  assert.deepEqual(f.calls, [['create', 'session-new'], ['open', 'session-new']], 'asking for a page that does not exist yet selects nothing');
  f.panels.add('schedules');
  for (let waited = 0; waited < 2000 && !f.calls.some(call => call[0] === 'draft'); waited += 20) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(f.calls.filter(call => call[0] === 'panel'), [['panel', 'schedules']], 'selected once, when its row registered');
  assert.deepEqual(f.calls.at(-1), ['draft', 'session-new', 'Plan it']);
  f.ctx.dispose();

  // A page that never registers: the wait is bounded, the navigation still completes and the draft is still put in.
  const g = fixture(); /** @type {any} */ (g.target).setTimeout = (/** @type {() => void} */ fn) => { setImmediate(fn); return 0; };
  apply(g.ctx, {}, g.target); await settle();
  g.panels.clear();
  g.navigate({ intent: { kind: 'create', sessionId: 'session-new', draft: 'Plan it', panel: 'schedules' } });
  for (let turn = 0; turn < 80; turn += 1) await settle();
  assert.deepEqual(g.calls, [['create', 'session-new'], ['open', 'session-new'], ['draft', 'session-new', 'Plan it']]);
  assert.ok(g.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true), 'the shell is told it worked');
  g.ctx.dispose();
});

test('a kernel with no layout service opens the conversation and ignores the page it was asked to show', async () => {
  // The page is waited for in a bounded loop, as when it never registers; the clock is the test's.
  const f = fixture(); f.withoutLayout(); /** @type {any} */ (f.target).setTimeout = (/** @type {() => void} */ fn) => { setImmediate(fn); return 0; };
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', draft: 'Plan it', panel: 'schedules' } });
  for (let turn = 0; turn < 80; turn += 1) await settle();
  assert.deepEqual(f.calls, [['create', 'session-new'], ['open', 'session-new'], ['draft', 'session-new', 'Plan it']]);
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true));
  f.ctx.dispose();
});

test('wrong source, origin, frame, project, sequence and replayed request cannot create or overwrite drafts', async () => {
  const f = fixture(); apply(f.ctx, {}, f.target); await settle();
  f.navigate({}, { origin: 'https://evil.example' }); f.navigate({}, { source: {} });
  f.navigate({ frameId: 'frame-b' }); f.navigate({ projectId: 'project-b' }); f.navigate({ seq: 0 });
  await settle(); assert.equal(f.calls.length, 0);
  f.navigate(); await settle(); f.navigate({ seq: 2 }); await settle();
  assert.equal(f.calls.filter((/** @type {any} */ call) => call[0] === 'create').length, 1);
  assert.equal(f.calls.filter((/** @type {any} */ call) => call[0] === 'draft').length, 1);
  f.navigate({ requestId: 'request-b', seq: 1 }); await settle(); assert.equal(f.calls.length, 3);
  f.navigate({ seq: 3, intent: { kind: 'create', sessionId: 'session-new', draft: 'Plan it', panel: 'schedules' } }); await settle();
  assert.equal(f.calls.length, 3, 'replaying the same requestId with a different panel never passes deduplication');
  f.ctx.dispose();
});

test('native creation errors produce a correlated negative acknowledgement', async () => {
  const f = fixture(); f.ctx.sessions.create = async () => { throw new Error('private upstream details'); };
  apply(f.ctx, {}, f.target); await settle(); f.navigate(); await settle();
  const ack = f.sent.find(row => row.message.type === 'evimed.runtime-ui.ack').message;
  assert.equal(ack.requestId, 'request-a'); assert.equal(ack.ok, false);
  assert.equal(ack.error, 'NAVIGATION_FAILED'); assert.ok(!JSON.stringify(ack).includes('private'));
  f.ctx.dispose();
});

test('a native session creation may return its actual canonical identity', async () => {
  const f = fixture(); f.ctx.sessions.create = async () => 'session-canonical';
  apply(f.ctx, {}, f.target); await settle(); f.navigate(); await settle();
  assert.ok(f.calls.some(row => row[0] === 'open' && row[1] === 'session-canonical'));
  assert.ok(f.calls.some(row => row[0] === 'draft' && row[1] === 'session-canonical'));
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.sessionId === 'session-canonical'));
  f.ctx.dispose();
});

test('a new chat never mirrors the previous session while the main view changes its retain', async () => {
  const f = fixture();
  /** @type {() => void} */ let changed = () => {};
  let snapshot = mainView('session-a');
  f.ctx.sessions.list = {
    getSnapshot: () => snapshot,
    subscribe: (/** @type {() => void} */ listener) => { changed = listener; return () => {}; },
  };
  f.ctx.uiWorkspace.openSession = (/** @type {string} */ id) => { f.calls.push(['open', id]); };
  apply(f.ctx, {}, f.target);
  await settle();
  f.navigate({ intent: { kind: 'open', sessionId: 'session-a' } });
  await settle();
  f.navigate({ requestId: 'request-b', seq: 2, intent: { kind: 'create', sessionId: 'session-new' } });
  await settle();
  const sessions = () => f.sent.filter(row => row.message.type === 'evimed.runtime-ui.session').map(row => row.message.sessionId);
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.requestId === 'request-b'
    && row.message.ok && row.message.sessionId === 'session-new'));
  assert.deepEqual(sessions(), [], 'a snapshot containing only the stale retain cannot undo the acknowledgement');

  snapshot = mainView('session-new', { 'session-a': { retainedBy: { mainView: 1 } } });
  changed();
  changed();
  snapshot = mainView('session-new', { 'session-a': {} });
  changed();
  assert.deepEqual(sessions(), [], 'the same retain overlap cannot undo the switch');

  snapshot = mainView('session-a', { 'session-new': { retainedBy: { mainView: 1 } } });
  changed();
  changed();
  snapshot = mainView('session-a');
  changed();
  snapshot = mainView(null, { 'session-a': {} });
  changed();
  assert.deepEqual(sessions(), ['session-a', null], 'a later native selection and clear still reach the shell');
  f.ctx.dispose();
});

test('a generation replaced during refresh becomes ready and restores the chosen native session', async () => {
  const f = fixture();
  /** @type {any} */ let release;
  let calls = 0;
  f.ctx.sessions.refresh = () => ++calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
  apply(f.ctx, {}, f.target); await settle();
  f.replaceGeneration(); release(); await settle();
  assert.equal(calls, 2);
  assert.equal(f.sent.filter(row => row.message.type === 'evimed.runtime-ui.ready').length, 1);
  assert.equal(f.sent.filter(row => row.message.type === 'evimed.runtime-ui.session').length, 0);
  f.navigate(); await settle(); f.replaceGeneration(); await settle();
  assert.equal(f.calls.filter(row => row[0] === 'create').length, 1);
  assert.equal(f.calls.filter(row => row[0] === 'open' && row[1] === 'session-new').length, 2);
  assert.equal(f.calls.filter(row => row[0] === 'draft').length, 1);
  f.ctx.dispose();
});

test('a stale readiness read cannot block the new carrier or release its in-flight read', async () => {
  const f = fixture(); apply(f.ctx, {}, f.target); await settle();
  f.navigate(); await settle();
  const readyCount = () => f.sent.filter(row => row.message.type === 'evimed.runtime-ui.ready').length;
  const wasReady = readyCount();
  /** @type {{ resolve: () => void, reject: (error: Error) => void }[]} */ const reads = [];
  f.ctx.sessions.refresh = () => new Promise((resolve, reject) => reads.push({ resolve: () => resolve(undefined), reject }));
  f.replaceGeneration();
  f.replaceGeneration();
  assert.equal(reads.length, 2, 'read the live generation while the old carrier is still pending');
  reads[0].reject(new Error('old carrier closed'));
  await settle();
  const resume = { type: 'evimed.runtime-ui.resume', seq: 2 };
  f.navigate(resume);
  assert.equal(reads.length, 2, 'the obsolete rejection did not clear the new read');
  assert.equal(readyCount(), wasReady);
  assert.ok(!f.sent.some(row => row.message.type === 'evimed.runtime-ui.error'));
  reads[1].resolve(); await settle();
  assert.equal(readyCount(), wasReady + 1);
  assert.equal(f.calls.filter(row => row[0] === 'open').length, 2);
  assert.equal(f.calls.filter(row => row[0] === 'create').length, 1);
  assert.equal(f.calls.filter(row => row[0] === 'draft').length, 1);
  f.ctx.dispose();
});

test('boot completing after the carrier is ready does not announce a false reconnection', async () => {
  const f = fixture();
  let finishBoot = () => {};
  const boot = new Promise(resolve => { finishBoot = () => resolve(undefined); });
  f.ctx.loader.await = () => boot;
  let reads = 0;
  f.ctx.sessions.refresh = async () => { reads++; };
  apply(f.ctx, {}, f.target);
  f.replaceGeneration(); await settle();
  assert.equal(f.sent.at(-1).message.type, 'evimed.runtime-ui.ready');
  finishBoot(); await settle();
  assert.equal(reads, 1);
  assert.ok(!f.sent.some(row => row.message.type === 'evimed.runtime-ui.connecting'));
  f.ctx.dispose();
});

test('a bound resume retries failed readiness on the same generation without recreating a session or its draft', async () => {
  const f = fixture(); apply(f.ctx, {}, f.target); await settle();
  f.navigate(); await settle();
  let refreshes = 0;
  f.ctx.sessions.refresh = async () => { if (++refreshes === 1) throw new Error('temporary HTTP failure'); };
  f.replaceGeneration(); await settle();
  assert.equal(f.sent.at(-1).message.error, 'NATIVE_NOT_READY');
  const resume = { type: 'evimed.runtime-ui.resume', requestId: undefined, intent: undefined, seq: 2 };
  f.navigate(resume, { origin: 'https://foreign.example' });
  f.navigate(resume, { source: {} });
  f.navigate({ ...resume, frameId: 'different-frame' });
  f.navigate({ ...resume, projectId: 'different-project' });
  f.navigate({ ...resume, seq: 1 });
  await settle(); assert.equal(refreshes, 1);
  f.navigate(resume); await settle();
  assert.equal(refreshes, 2);
  assert.equal(f.sent.at(-1).message.type, 'evimed.runtime-ui.ready');
  f.navigate({ ...resume, seq: 3 }); await settle();
  assert.equal(refreshes, 2, 'an already ready bridge needs no refresh');
  assert.equal(f.calls.filter(row => row[0] === 'create').length, 1);
  assert.equal(f.calls.filter(row => row[0] === 'draft').length, 1);
  f.ctx.dispose();
});

test('navigation to an existing session during delayed reconnect is retained until the generation is ready', async () => {
  const f = fixture(); const known = new Set(['session-a', 'session-b']);
  f.ctx.sessions.list.getSnapshot = () => mainView('session-a', { 'session-a': {}, 'session-b': {} });
  f.ctx.uiWorkspace.openSession = (/** @type {string} */ id) => { assert.ok(known.has(id)); f.calls.push(['open', id]); };
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'open', sessionId: 'session-a' } }); await settle();
  /** @type {any} */ let release;
  let refreshes = 0;
  f.ctx.sessions.refresh = () => ++refreshes === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
  f.replaceGeneration();
  f.navigate({ requestId: 'request-b', seq: 2, intent: { kind: 'open', sessionId: 'session-b' } });
  assert.ok(!f.calls.some(row => row[0] === 'open' && row[1] === 'session-b'));
  release(); await settle();
  assert.ok(f.calls.some(row => row[0] === 'open' && row[1] === 'session-b'));
  assert.ok(f.sent.some(row => row.message.requestId === 'request-b' && row.message.ok));
  f.ctx.dispose();
});

test('the latest reconnect create intent is idempotent across ready-triggered retransmission', async () => {
  const f = fixture(); const created = new Set();
  f.ctx.sessions.create = async (/** @type {{sessionId:string}} */ { sessionId }) => {
    assert.ok(!created.has(sessionId), 'the bridge executed one native create more than once');
    created.add(sessionId); f.calls.push(['create', sessionId]); return sessionId;
  };
  apply(f.ctx, {}, f.target); await settle();
  /** @type {any} */ let release;
  f.ctx.sessions.refresh = () => new Promise(resolve => { release = resolve; });
  f.replaceGeneration();
  f.navigate({ requestId: 'superseded', seq: 1, intent: { kind: 'open', sessionId: 'session-a' } });
  const intent = { kind: 'create', sessionId: 'session-new', draft: 'Review this evidence' };
  f.navigate({ requestId: 'retained', seq: 2, intent });
  release(); await settle();
  f.navigate({ requestId: 'retained', seq: 3, intent }); await settle();
  assert.deepEqual([...created], ['session-new']);
  assert.equal(f.calls.filter(row => row[0] === 'draft').length, 1);
  assert.equal(f.calls.filter(row => row[0] === 'open' && row[1] === 'session-a').length, 0);
  assert.equal(f.sent.filter(row => row.message.requestId === 'retained' && row.message.ok).length, 2);
  f.ctx.dispose();
});

test('retransmission while native create is already in flight joins that request', async () => {
  const f = fixture();
  /** @type {any} */ let releaseCreate;
  let creates = 0;
  f.ctx.sessions.create = (/** @type {{sessionId:string}} */ { sessionId }) => {
    creates++;
    return new Promise(resolve => { releaseCreate = () => resolve(sessionId); });
  };
  apply(f.ctx, {}, f.target); await settle();
  f.navigate(); await settle();
  f.replaceGeneration(); await settle();
  f.navigate({ seq: 2 }); await settle();
  assert.equal(creates, 1);
  releaseCreate(); await settle();
  f.navigate({ seq: 3 }); await settle();
  assert.equal(creates, 1);
  assert.equal(f.calls.filter(row => row[0] === 'draft').length, 1);
  assert.equal(f.sent.filter(row => row.message.requestId === 'request-a' && row.message.ok).length, 2);
  f.ctx.dispose();
});


test('create uses the server-bound working directory and ignores command-provided paths', async () => {
  const f = fixture();
  /** @type {any[]} */ const requests = [];
  f.ctx.sessions.create = async (/** @type {any} */ request) => { requests.push(request); return 'session-canonical'; };
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', cwd: '/untrusted/path', draft: 'Review this evidence' } });
  await settle();
  assert.deepEqual(requests, [{ sessionId: 'session-new', workspaceId: 'workspace-a' }]);
  assert.ok(f.calls.some(row => row[0] === 'open' && row[1] === 'session-canonical'));
  assert.ok(f.calls.some(row => row[0] === 'draft' && row[1] === 'session-canonical'));
  assert.ok(f.sent.some(row => row.message.ok && row.message.sessionId === 'session-canonical'));
  f.ctx.dispose();
});

test('missing or invalid bound directories cannot create an unbound native session or acknowledge success', async () => {
  for (const cwd of [undefined, null, '', 'relative/workspace', '/workspace/../other', '//other/workspace', '/workspace\0bad', '/workspace\nbad', 42]) {
    const f = fixture(); f.target.__EVIMED_FRAME__.cwd = cwd;
    apply(f.ctx, {}, f.target); await settle(); f.navigate(); await settle();
    assert.equal(f.calls.length, 0, 'an invalid bound cwd reached native session mutation');
    assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.requestId === 'request-a' && row.message.ok === false));
    assert.ok(!f.sent.some(row => row.message.ok === true));
    f.ctx.dispose();
  }
});

test('opening an existing native session does not require or overwrite its workspace binding', async () => {
  const f = fixture(); f.target.__EVIMED_FRAME__.cwd = undefined;
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'open', sessionId: 'session-a' } }); await settle();
  assert.deepEqual(f.calls, [['open', 'session-a']]);
  assert.ok(f.sent.some(row => row.message.ok && row.message.sessionId === 'session-a'));
  f.ctx.dispose();
});

test('a scoped frame waits for its exact session to arrive rather than creating another', async () => {
  const f = fixture(); f.target.__EVIMED_FRAME__.access = { type: 'baseline', owner: false, grants: [] };
  /** @type {any} */ (f.target).setTimeout = (/** @type {() => void} */ callback) => { setImmediate(callback); return 0; };
  let visible = false, refreshes = 0;
  f.ctx.sessions.list.getSnapshot = () => mainView('session-a', visible ? { 'session-scoped': {} } : {});
  apply(f.ctx, {}, f.target); await settle();
  f.ctx.sessions.refresh = async () => { if (++refreshes === 2) visible = true; };
  f.navigate({ intent: { kind: 'open', sessionId: 'session-scoped', draft: 'Keep this draft' } });
  for (let i = 0; i < 5; i++) await settle();
  assert.deepEqual(f.calls, [['open', 'session-scoped'], ['draft', 'session-scoped', 'Keep this draft']]);
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true && row.message.sessionId === 'session-scoped'));
  f.ctx.dispose();
});

test('a scoped startup releases workspace only after the authorized root is retained', async () => {
  const f = fixture();
  f.target.__EVIMED_FRAME__.access = { type: 'baseline', owner: false, grants: [] };
  /** @type {string[]} */ const released = [];
  /** @type {any} */ (f.target).__EVIMED_SCOPED_STARTUP__ = { sessionId: 'session-scoped', release: (/** @type {string} */ id) => { released.push(id); return true; } };
  let visible = false, retained = false;
  /** @type {() => void} */ let changed = () => {};
  f.ctx.sessions.list.getSnapshot = () => mainView(retained ? 'session-scoped' : null, visible ? { 'session-scoped': {} } : {});
  f.ctx.sessions.list.subscribe = (/** @type {() => void} */ callback) => { changed = callback; return () => {}; };
  f.ctx.uiWorkspace.openSession = (/** @type {string} */ id) => { assert.equal(id, 'session-scoped'); retained = true; f.calls.push(['open', id]); };
  apply(f.ctx, {}, f.target); await settle();
  assert.deepEqual(released, []); assert.deepEqual(f.calls, []);
  visible = true; changed(); await settle();
  assert.deepEqual(f.calls, [['open', 'session-scoped']]);
  assert.deepEqual(released, ['session-scoped']);
  f.ctx.dispose();
});

test('a scoped startup does not release workspace after native root retention fails', async () => {
  const f = fixture();
  f.target.__EVIMED_FRAME__.access = { type: 'baseline', owner: false, grants: [] };
  /** @type {string[]} */ const released = [];
  /** @type {any} */ (f.target).__EVIMED_SCOPED_STARTUP__ = { sessionId: 'session-scoped', release: (/** @type {string} */ id) => released.push(id) };
  f.ctx.sessions.list.getSnapshot = () => mainView(null, { 'session-scoped': {} });
  f.ctx.uiWorkspace.openSession = () => { throw new Error('not yet retained'); };
  apply(f.ctx, {}, f.target); await settle();
  assert.deepEqual(released, []);
  f.ctx.dispose();
});

test('a scoped frame never creates a missing session or opens a different one', async () => {
  for (const kind of ['open', 'create']) {
    const f = fixture(); f.target.__EVIMED_FRAME__.access = { type: 'baseline', owner: false, grants: [] };
    /** @type {any} */ (f.target).setTimeout = (/** @type {() => void} */ callback) => { setImmediate(callback); return 0; };
    apply(f.ctx, {}, f.target); await settle();
    f.navigate({ intent: { kind, sessionId: 'session-missing' } });
    for (let i = 0; i < 8; i++) await settle();
    assert.deepEqual(f.calls, []);
    assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === false));
    assert.ok(!f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true));
    f.ctx.dispose();
  }
});

test('a superseded scoped navigation cannot open late or replace the newer session', async () => {
  const f = fixture(); f.target.__EVIMED_FRAME__.access = { type: 'baseline', owner: false, grants: [] };
  apply(f.ctx, {}, f.target); await settle();
  /** @type {() => void} */ let release = () => {};
  f.ctx.sessions.refresh = () => new Promise(resolve => { release = () => resolve(undefined); });
  f.navigate({ requestId: 'older', intent: { kind: 'open', sessionId: 'session-a' } }); await settle();
  f.ctx.sessions.refresh = async () => {};
  f.navigate({ requestId: 'newer', seq: 2, intent: { kind: 'open', sessionId: 'session-a', draft: 'Current' } });
  release(); for (let i = 0; i < 5; i++) await settle();
  assert.ok(f.sent.some(row => row.message.requestId === 'older' && row.message.ok === false));
  assert.ok(f.sent.some(row => row.message.requestId === 'newer' && row.message.ok === true));
  assert.deepEqual(f.calls, [['open', 'session-a'], ['draft', 'session-a', 'Current']]);
  f.ctx.dispose();
});

test('a scoped navigation does not open after its native connection generation changes', async () => {
  const f = fixture(); f.target.__EVIMED_FRAME__.access = { type: 'baseline', owner: false, grants: [] };
  apply(f.ctx, {}, f.target); await settle();
  /** @type {() => void} */ let release = () => {};
  f.ctx.sessions.refresh = () => new Promise(resolve => { release = () => resolve(undefined); });
  f.navigate({ intent: { kind: 'open', sessionId: 'session-a' } }); await settle();
  f.ctx.sessions.refresh = async () => {};
  f.replaceGeneration(); await settle(); release();
  for (let i = 0; i < 5; i++) await settle();
  assert.deepEqual(f.calls, []);
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === false));
  f.ctx.dispose();
});

test('new sessions join the native workspace registry before composer readiness is acknowledged', async () => {
  const f = fixture();
  /** @type {any[]} */ const registrations = [];
  /** @type {any[]} */ const requests = [];
  let attached = false;
  f.ctx.workspaces = {
    create: async (/** @type {any} */ input) => { registrations.push(input); return { workspaceId: 'workspace-a', path: '/workspace/project-a', title: 'Project A', sessionIds: attached ? ['session-new'] : [] }; },
    list: { getSnapshot: () => ({ items: [] }) },
  };
  f.ctx.sessions.create = async (/** @type {any} */ request) => { requests.push(request); attached = request.workspaceId === 'workspace-a'; return request.sessionId; };
  apply(f.ctx, {}, f.target); await settle(); f.navigate(); await settle();
  assert.deepEqual(requests, [{ sessionId: 'session-new', workspaceId: 'workspace-a' }]);
  assert.ok(registrations.every(value => value.path === '/workspace/project-a'));
  assert.ok(attached);
  assert.ok(f.sent.some(row => row.message.ok === true));
  f.ctx.dispose();
});


test('missing registry membership cannot produce a successful native readiness ack', async () => {
  const f = fixture();
  f.ctx.workspaces.create = async () => ({ workspaceId: 'workspace-a', sessionIds: [] });
  apply(f.ctx, {}, f.target); await settle(); f.navigate(); await settle();
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === false));
  assert.ok(!f.calls.some(row => row[0] === 'open' || row[0] === 'draft'));
  f.ctx.dispose();
});

/**
 * The 0.2.1 kernel's `session/create` for a named session (dsh-api-session-controller lib/index.js:755-772 and `claim`, :416-470): the
 * name is reused only when the session is accounted in the requested workspace and has no turn; anything else is a new session.
 * @param {any} f @param {{ accounted?: string[], blank?: string[] }} state
 */
function kernel021Create(f, { accounted = [], blank = [] }) {
  return async (/** @type {{ sessionId?: string, workspaceId?: string }} */ request) => {
    f.calls.push(['create', request.sessionId]);
    return request.sessionId && accounted.includes(request.sessionId) && blank.includes(request.sessionId) ? request.sessionId : 'session-minted-by-kernel';
  };
}

test('a session the control plane made opens under its own identity, whether or not the registry accounts it (0.2.1 mints a new one on create)', async () => {
  for (const { label, row, accounted } of [
    { label: 'a conversation with a history, not accounted', row: { blank: false, cwd: '/workspace/project-a' }, accounted: false },
    { label: 'a blank conversation, not accounted', row: { blank: true, cwd: '/workspace/project-a' }, accounted: false },
    { label: 'a conversation with a history, accounted', row: { blank: false, cwd: '/workspace/project-a' }, accounted: true },
  ]) {
    const f = fixture();
    f.ctx.sessions.list.getSnapshot = () => mainView('session-a', { 'session-a': row });
    f.ctx.workspaces.list.getSnapshot = () => ({ items: accounted ? [{ workspaceId: 'workspace-a', sessionIds: ['session-a'] }] : [] });
    f.ctx.sessions.create = kernel021Create(f, { accounted: accounted ? ['session-a'] : [], blank: row.blank ? ['session-a'] : [] });
    apply(f.ctx, {}, f.target); await settle();
    f.navigate({ intent: { kind: 'open', sessionId: 'session-a' } }); await settle();
    assert.deepEqual(f.calls, [['open', 'session-a']], `${label}: opening must not create`);
    assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true && row.message.sessionId === 'session-a'), label);
    assert.ok(!f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === false), label);
    f.ctx.dispose();
  }
});

test('a conversation the platform named and the kernel never held is created under that name, and a different id back is refused', async () => {
  // The id is the platform's own (`vcr-…`): the kernel's `claim` creates a session it cannot find with the id asked for.
  const f = fixture();
  f.ctx.sessions.list.getSnapshot = () => mainView('session-a', { 'session-a': { blank: false, cwd: '/workspace/project-a' } });
  f.ctx.workspaces.create = async () => ({ workspaceId: 'workspace-a', path: '/workspace/project-a', sessionIds: ['session-a', 'vcr-study-1'] });
  f.ctx.sessions.create = async (/** @type {{ sessionId?: string }} */ request) => { f.calls.push(['create', request.sessionId]); return request.sessionId; };
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'open', sessionId: 'vcr-study-1' } }); await settle();
  assert.deepEqual(f.calls, [['create', 'vcr-study-1'], ['open', 'vcr-study-1']]);
  assert.ok(f.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === true && row.message.sessionId === 'vcr-study-1'));
  f.ctx.dispose();
  // A kernel that answers with another id (a name it could not honour) is an identity change: no open, no ack of success.
  const g = fixture();
  g.ctx.workspaces.create = async () => ({ workspaceId: 'workspace-a', path: '/workspace/project-a', sessionIds: ['session-minted'] });
  g.ctx.sessions.create = async () => 'session-minted';
  apply(g.ctx, {}, g.target); await settle();
  g.navigate({ intent: { kind: 'open', sessionId: 'vcr-study-2' } }); await settle();
  assert.ok(!g.calls.some(row => row[0] === 'open'));
  assert.ok(g.sent.some(row => row.message.type === 'evimed.runtime-ui.ack' && row.message.ok === false));
  assert.ok(!g.sent.some(row => row.message.ok === true));
  g.ctx.dispose();
});

test('opening a session carries the draft to the session that was asked for, never to one the kernel would have minted', async () => {
  const f = fixture();
  f.ctx.sessions.list.getSnapshot = () => mainView('session-a', { 'session-a': { blank: false, cwd: '/workspace/project-a' } });
  f.ctx.sessions.create = kernel021Create(f, {});
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'open', sessionId: 'session-a', draft: 'Continue here' } }); await settle();
  assert.deepEqual(f.calls, [['open', 'session-a'], ['draft', 'session-a', 'Continue here']]);
  assert.ok(f.sent.some(row => row.message.ok === true && row.message.sessionId === 'session-a'));
  f.ctx.dispose();
});

test('the shell shortcuts pressed inside the frame are forwarded, and only those the application left unhandled', async () => {
  // 2026-09-16 review, U8: with focus in this cross-origin document the shell's
  // own listeners hear nothing.
  const f = fixture();
  apply(f.ctx, {}, f.target); await settle();
  const keydown = f.listeners.get('keydown');
  assert.equal(typeof keydown, 'function', 'the bridge must listen for keys');
  const press = (/** @type {Record<string, unknown>} */ fields) => {
    const event = { key: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false,
      target: { tagName: 'DIV', isContentEditable: false }, prevented: false, preventDefault() { this.prevented = true; }, ...fields };
    keydown(event);
    return event;
  };
  const forwarded = () => f.sent.filter(row => row.message.type === 'evimed.runtime-ui.shell-shortcut').map(row => row.message.shortcut);

  // Ctrl K opened the shell's palette until 2026-09-22; it is the kernel's now.
  assert.equal(press({ key: 'k', metaKey: true }).prevented, false);
  assert.equal(press({ key: 'B', ctrlKey: true }).prevented, true);
  press({ key: '?' });
  assert.deepEqual(forwarded(), ['sidebar', 'shortcuts']);

  press({ key: 'k', metaKey: true, defaultPrevented: true });
  press({ key: '?', target: { tagName: 'TEXTAREA', isContentEditable: false } });
  press({ key: '?', target: { tagName: 'DIV', isContentEditable: true } });
  press({ key: 'k', metaKey: true, shiftKey: true });
  press({ key: 'b', altKey: true, metaKey: true });
  press({ key: 'x', metaKey: true });
  assert.deepEqual(forwarded(), ['sidebar', 'shortcuts'], 'a handled key, typed text and other chords stay in the frame');
  assert.ok(f.sent.every(row => row.origin === 'https://app.example'));

  f.ctx.dispose();
  assert.equal(f.listeners.get('keydown'), undefined, 'the listener leaves with the bridge');
});

// ---------------------------------------------------------------------------
// The channel the other frame bodies use (2026-09-18 plan, C9).
// ---------------------------------------------------------------------------

import { createHub } from '../src/runtimeUiKit.mjs';
import { VCR_TABS } from '@evimed/domain';

/** @param {ReturnType<typeof fixture>} f @param {Record<string, any>} data @param {Record<string, any>} [event] */
function shellSends(f, data, event = {}) {
  f.listeners.get('message')({ origin: 'https://app.example', source: f.target.parent,
    data: { version: 1, frameId: 'frame-a', projectId: 'project-a', ...data }, ...event });
}

test('what the shell sends in is validated once and handed to the bodies through the hub', async () => {
  const f = fixture(); const hub = createHub(f.target);
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  shellSends(f, { type: 'evimed.runtime-ui.theme', seq: 1, preference: 'dark', resolved: 'dark' });
  assert.deepEqual(hub.getState().theme, { preference: 'dark', resolved: 'dark' });
  // A preference the kernel does not have, a replayed sequence, another origin: dropped.
  shellSends(f, { type: 'evimed.runtime-ui.theme', seq: 2, preference: 'sepia', resolved: 'dark' });
  shellSends(f, { type: 'evimed.runtime-ui.theme', seq: 1, preference: 'light', resolved: 'light' });
  shellSends(f, { type: 'evimed.runtime-ui.theme', seq: 3, preference: 'light', resolved: 'light' }, { origin: 'https://evil.example' });
  assert.deepEqual(hub.getState().theme, { preference: 'dark', resolved: 'dark' });

  shellSends(f, { type: 'evimed.runtime-ui.run-state', seq: 4, runId: 'run_abc', state: 'running', title: '阿司匹林', progress: { deliverables: [] } });
  assert.deepEqual(hub.getState().runState, { runId: 'run_abc', state: 'running', title: '阿司匹林', progress: { deliverables: [] } });
  shellSends(f, { type: 'evimed.runtime-ui.run-state', seq: 5, runId: '../etc', state: 'running' });
  assert.equal(hub.getState().runState.runId, 'run_abc', 'a run id that is not an id is not delivered');
  shellSends(f, { type: 'evimed.runtime-ui.run-state', seq: 6, runId: null });
  assert.equal(hub.getState().runState.runId, null, 'the shell can say the session has no run');

  const answer = hub.request('kb-query', { query: '阿司匹林' });
  const query = /** @type {any} */ (f.sent.find(row => row.message.type === 'evimed.runtime-ui.kb-query')).message;
  assert.equal(query.query, '阿司匹林');
  shellSends(f, { type: 'evimed.runtime-ui.kb-result', seq: 7, requestId: query.requestId,
    items: [{ id: 'src_0123abcd', title: 'ASPREE', detail: 'NEJM 2018' }, { id: 'not-a-source', title: 'x' }] });
  assert.deepEqual((await answer).items, [{ id: 'src_0123abcd', title: 'ASPREE', detail: 'NEJM 2018' }]);
  f.ctx.dispose();
});

test("a reply check is rebuilt from a closed shape, keeping the source's own words and only an https link", async () => {
  const f = fixture(); const hub = createHub(f.target);
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  shellSends(f, { type: 'evimed.runtime-ui.reply-check', seq: 1, sessionId: 'session-a', checks: [{
    id: 'rc-1', runId: 'run-1', turnSeq: 12, status: 'done', counts: { unsupported: 1 }, medicines: ['华法林'],
    verdicts: [{ sentence: '华法林与布洛芬合用无妨 [2]。', verdict: 'unsupported', warning: true, reason: '来源说增加出血',
      evidence: 'NSAIDs increased the risk of major bleeding'.repeat(20), safety: 'contradicted', source: { number: 2, title: 'Warfarin', url: 'javascript:alert(1)' }, extra: 'x' }],
    cautions: [{ ruleId: 'r1', title: '华法林：出血风险', message: '合用 NSAID 增加出血。' }],
  }] });
  const [check] = hub.getState().replyChecks.checks;
  assert.deepEqual(Object.keys(check).sort(), ['cautions', 'status', 'turnSeq', 'verdicts']);
  const [verdict] = check.verdicts;
  assert.deepEqual(Object.keys(verdict).sort(), ['evidence', 'reason', 'safety', 'sentence', 'source', 'verdict']);
  assert.equal(verdict.evidence.length, 600, 'the quotation is kept, bounded');
  assert.ok(verdict.evidence.startsWith('NSAIDs increased the risk of major bleeding'));
  assert.equal(verdict.source.url, '', 'never a script link');
  shellSends(f, { type: 'evimed.runtime-ui.reply-check', seq: 2, sessionId: '../x', checks: [] });
  assert.equal(hub.getState().replyChecks.sessionId, 'session-a', 'a session id that is not an id is not delivered');
  f.ctx.dispose();
});

test('a body leaves only through a closed vocabulary, and an artifact path cannot climb out', async () => {
  const f = fixture(); const hub = createHub(f.target);
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  hub.send('open-artifact', { runId: 'run_abc', path: 'deliverables/clinical-evidence-synthesis/clinical-evidence-report.md', anchor: 'CLM-001' });
  hub.send('open-artifact', { runId: 'run_abc', path: '../secrets/key' });
  hub.send('open-artifact', { runId: 'run_abc', path: '/etc/passwd' });
  hub.send('open-artifact', { runId: 'bad id', path: 'deliverables/x.md' });
  hub.send('shell-navigate', { destination: 'anywhere' });
  hub.send('home-visibility', { visible: true, unrelated: 'discard' });
  hub.send('home-visibility', { visible: 'true' });
  hub.send('home-visibility', { visible: false });
  const visibility = f.sent.map(row => row.message).filter(message => message.type === 'evimed.runtime-ui.home-visibility');
  assert.deepEqual(visibility.map(message => message.visible), [true, false]);
  assert.ok(visibility.every(message => !Object.hasOwn(message, 'unrelated')));
  const opened = f.sent.filter(row => row.message.type === 'evimed.runtime-ui.open-artifact').map(row => row.message);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].path, 'deliverables/clinical-evidence-synthesis/clinical-evidence-report.md');
  assert.equal(opened[0].anchor, 'CLM-001');
  assert.ok(!f.sent.some(row => row.message.type === 'evimed.runtime-ui.shell-navigate'), 'the hub is not a way around the navigation vocabulary');
  f.ctx.dispose();
  assert.equal(hub.send('open-artifact', { runId: 'run_abc', path: 'a.md' }), false, 'the channel closes with the bridge');
});

test('a conversation opened from an event or an item says so, and the chip opens that event or item and nothing else', async () => {
  const f = fixture(); const hub = createHub(f.target);
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  /** @type {any[]} */
  const delivered = [];
  hub.on('source-scope-result', (/** @type {any} */ data) => delivered.push(data));
  const send = (/** @type {number} */ seq, /** @type {any} */ originReference) => shellSends(f, { type: 'evimed.runtime-ui.source-scope-result', seq,
    requestId: 'req-1', ok: true, sessionId: 'session-a', sourceScopeMode: 'project', sourceIds: [], originReference });
  send(1, { kind: 'frontier-item', id: 'k7q2m9x4t1b8', title: 'x'.repeat(400), extra: 'dropped' });
  send(2, { kind: 'frontier-event', id: 'e0123456789abcde', title: '一个事件' });
  send(3, { kind: 'frontier-topic', id: 'k7q2m9x4t1b8', title: 'not an origin' });
  send(4, { kind: 'frontier-item', id: '../../x', title: 'not an id' });
  assert.deepEqual(delivered.map((data) => data.originReference), [
    { kind: 'frontier-item', id: 'k7q2m9x4t1b8', title: 'x'.repeat(300) },
    { kind: 'frontier-event', id: 'e0123456789abcde', title: '一个事件' },
    null,
    null,
  ]);
  hub.send('open-item', { itemId: 'k7q2m9x4t1b8' });
  hub.send('open-item', { itemId: '../../x' });
  hub.send('open-item', { eventId: 'k7q2m9x4t1b8' });
  hub.send('open-event', { eventId: 'e0123456789abcde' });
  const opened = f.sent.map((row) => row.message).filter((message) => /open-(item|event)$/.test(message.type));
  assert.deepEqual(opened.map((message) => [message.type.split('.').pop(), message.itemId ?? message.eventId]),
    [['open-item', 'k7q2m9x4t1b8'], ['open-event', 'e0123456789abcde']]);
  f.ctx.dispose();
});

test('a 虚拟临床研究 result is opened by naming a study id and one of the seven tabs, and nothing else', async () => {
  const f = fixture(); const hub = createHub(f.target);
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  // The seven tabs are the domain's: a tab added there and not here would be a result the frame could not open.
  for (const tab of VCR_TABS) hub.send('open-vcr-result', { studyId: 'std_1', tab, path: '/elsewhere', url: 'https://evil.example', projectId: 'other' });
  for (const fields of [
    { studyId: 'std_1', tab: 'chat' }, { studyId: 'std_1', tab: 'models' }, { studyId: 'std_1', tab: '../matching' }, { studyId: 'std_1', tab: 'Matching' },
    { studyId: 'std_1' }, { tab: 'matching' }, { studyId: '', tab: 'matching' }, { studyId: 'a/b', tab: 'matching' }, { studyId: '../x', tab: 'matching' },
    { studyId: 'x'.repeat(161), tab: 'matching' }, { studyId: 5, tab: 'matching' }, { studyId: 'std_1', tab: ['matching'] },
  ]) hub.send('open-vcr-result', fields);
  const opened = f.sent.filter((row) => row.message.type === 'evimed.runtime-ui.open-vcr-result').map((row) => row.message);
  assert.deepEqual(opened.map((message) => [message.studyId, message.tab]), VCR_TABS.map((tab) => ['std_1', tab]));
  // The comparison tab, and only it, may name which saved comparison it opens on; an id that is not an application id is dropped, not the message.
  hub.send('open-vcr-result', { studyId: 'std_1', tab: 'comparator', object: 'cmp_1' });
  hub.send('open-vcr-result', { studyId: 'std_1', tab: 'trial', object: 'cmp_1' });
  hub.send('open-vcr-result', { studyId: 'std_1', tab: 'comparator', object: '../x' });
  const named = f.sent.filter((row) => row.message.type === 'evimed.runtime-ui.open-vcr-result').map((row) => row.message).slice(VCR_TABS.length);
  assert.deepEqual(named.map((message) => [message.tab, message.object ?? null]), [['comparator', 'cmp_1'], ['trial', null], ['comparator', null]]);
  // Only the two fields travel: the frame names a place, never an address.
  for (const message of opened) assert.deepEqual(Object.keys(message).sort(), ['frameId', 'projectId', 'seq', 'studyId', 'tab', 'type', 'version'].sort());
  assert.equal(opened[0].projectId, f.sent[0].message.projectId, 'the frame\'s own project, not the one the body named');
  f.ctx.dispose();
});

test('a delivered file is saved into the knowledge base by naming the run and a path that climbs nowhere, and nothing else', async () => {
  const f = fixture(); const hub = createHub(f.target);
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  hub.send('save-to-knowledge-base', { runId: 'run_abc', path: 'deliverables/evidence/clinical-evidence-report.md', anchor: 'CLM-001', destination: 'knowledge-base/../x', projectId: 'other' });
  for (const path of ['../secrets/key', '/etc/passwd', 'a\\b.md', '', 'a/./b.md', 'x'.repeat(1025)]) hub.send('save-to-knowledge-base', { runId: 'run_abc', path });
  hub.send('save-to-knowledge-base', { runId: 'bad id', path: 'deliverables/x.md' });
  hub.send('save-to-knowledge-base', { path: 'deliverables/x.md' });
  const saved = f.sent.filter(row => row.message.type === 'evimed.runtime-ui.save-to-knowledge-base').map(row => row.message);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].runId, 'run_abc');
  assert.equal(saved[0].path, 'deliverables/evidence/clinical-evidence-report.md');
  // The frame names a file of a run; it names no anchor, destination or project.
  assert.deepEqual(Object.keys(saved[0]).filter(key => !['type', 'version', 'frameId', 'projectId', 'seq'].includes(key)).sort(), ['path', 'runId']);
  assert.notEqual(saved[0].projectId, 'other');
  f.ctx.dispose();
});

// The tool chip's × and `/工具` send `bind-capability`; until 2026-09-25 it was
// not in the closed list and every one of them was dropped at this exit.
test('choosing or leaving a tool reaches the shell, validated', async () => {
  const f = fixture(); const hub = createHub(f.target);
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  hub.send('bind-capability', { capabilityId: 'clinical-evidence-synthesis', sessionId: 'session-a', draft: '老年房颤该不该抗凝？' });
  hub.send('bind-capability', { capabilityId: null, sessionId: 'session-a', draft: 'x'.repeat(100_001) });
  hub.send('bind-capability', { capabilityId: '../admin', sessionId: 'session-a' });
  hub.send('bind-capability', { capabilityId: 'geo-insight', sessionId: 'bad id' });
  const bound = f.sent.filter(row => row.message.type === 'evimed.runtime-ui.bind-capability').map(row => row.message);
  assert.deepEqual(bound.map(message => [message.capabilityId, message.sessionId, message.draft]), [
    ['clinical-evidence-synthesis', 'session-a', '老年房颤该不该抗凝？'],
    [null, 'session-a', ''],
    ['geo-insight', null, ''],
  ]);
  f.ctx.dispose();
});

test("循证 GEO's options come in rebuilt from a closed shape, and a change goes out validated", async () => {
  const f = fixture(); const hub = createHub(f.target);
  /** @type {any[]} */ const delivered = [];
  hub.on('geo', (data) => delivered.push(data));
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  shellSends(f, { type: 'evimed.runtime-ui.geo', seq: 1, sessionId: 'session-a', controls: true, coverageDays: 90,
    coverageOptions: [30, 60, 90, 180, -1, 1.5], engines: ['doubao', 'kimi', 'EVIL', 'baidu'],
    offered: [{ id: 'doubao', name: '豆包' }, { id: 'kimi', name: 'Kimi' }, { id: '<b>', name: 'x' }, { id: 'qianwen' }],
    starters: [{ label: '完整方案', draft: '做一套完整的循证 GEO 方案'.repeat(40) }, { label: '', draft: 'x' }], extra: 'dropped' });
  assert.deepEqual(delivered[0], {
    sessionId: 'session-a', controls: true, coverageDays: 90, coverageOptions: [30, 60, 90, 180],
    engines: ['doubao', 'kimi'], offered: [{ id: 'doubao', name: '豆包' }, { id: 'kimi', name: 'Kimi' }],
    starters: [{ label: '完整方案', draft: '做一套完整的循证 GEO 方案'.repeat(40).slice(0, 400) }],
  });
  shellSends(f, { type: 'evimed.runtime-ui.geo', seq: 2, sessionId: 'session-a', clear: true });
  assert.deepEqual(delivered[1], { sessionId: 'session-a', starters: null });

  hub.send('geo-options', { sessionId: 'session-a', coverageDays: 180 });
  hub.send('geo-options', { sessionId: 'session-a', engines: ['doubao', 'DROP', 'kimi'] });
  hub.send('geo-options', { sessionId: 'session-a', coverageDays: 0 });
  hub.send('geo-options', { sessionId: 'session-a', engines: [] });
  const changes = f.sent.filter(row => row.message.type === 'evimed.runtime-ui.geo-options').map(row => row.message);
  assert.deepEqual(changes.map(({ sessionId, coverageDays, engines }) => ({ sessionId, coverageDays, engines })), [
    { sessionId: 'session-a', coverageDays: 180, engines: undefined },
    { sessionId: 'session-a', coverageDays: undefined, engines: ['doubao', 'kimi'] },
  ], 'a change that says nothing valid is not sent');
  f.ctx.dispose();
});

test("虚拟临床研究's options come in rebuilt from a closed shape, and a change goes out validated", async () => {
  const f = fixture(); const hub = createHub(f.target);
  /** @type {any[]} */ const delivered = [];
  hub.on('vcr', (data) => delivered.push(data));
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  shellSends(f, { type: 'evimed.runtime-ui.vcr', seq: 1, sessionId: 'session-a', controls: true, canSetUse: true,
    start: 'trial', startOptions: [{ id: 'auto', label: '自动' }, { id: 'trial', label: '试验' }, { id: '../x', label: 'no' }, { id: 'cohort' }, { id: 'patients', label: '' }],
    intendedUse: 'exploratory', useOptions: [{ id: 'exploratory', label: '探索' }, { id: 'design_support', label: '研究设计支持' }, { id: 'Bad Id', label: 'x' }],
    starters: [{ label: '估算样本量', draft: '帮我估算样本量：'.repeat(60), requirement: '文献参数可开始', minimumFields: '终点、效应与变异度', inputLabel: '可先用文献' }, { label: '', draft: 'x' }, { label: 'y', draft: '' }], extra: 'dropped' });
  assert.deepEqual(delivered[0], {
    sessionId: 'session-a', controls: true, canSetUse: true, start: 'trial',
    startOptions: [{ id: 'auto', label: '自动' }, { id: 'trial', label: '试验' }],
    intendedUse: 'exploratory', useOptions: [{ id: 'exploratory', label: '探索' }, { id: 'design_support', label: '研究设计支持' }],
    starters: [{ label: '估算样本量', draft: '帮我估算样本量：'.repeat(60).slice(0, 400), requirement: '文献参数可开始', minimumFields: '终点、效应与变异度', inputLabel: '可先用文献' }],
  });
  // A value that is not among the choices on offer is not carried.
  shellSends(f, { type: 'evimed.runtime-ui.vcr', seq: 2, sessionId: 'session-a', controls: true, start: 'anything',
    startOptions: [{ id: 'auto', label: '自动' }], intendedUse: 'exploratory', useOptions: [], starters: [] });
  assert.equal(delivered[1].start, null);
  assert.equal(delivered[1].intendedUse, null);
  assert.equal(delivered[1].canSetUse, false, 'the lead\'s control is offered only when the shell says so');
  shellSends(f, { type: 'evimed.runtime-ui.vcr', seq: 3, sessionId: 'session-a', clear: true });
  assert.deepEqual(delivered[2], { sessionId: 'session-a', starters: null });

  hub.send('vcr-options', { sessionId: 'session-a', start: 'cohort' });
  hub.send('vcr-options', { sessionId: 'session-a', intendedUse: 'design_support' });
  hub.send('vcr-options', { sessionId: 'session-a', start: '../admin', intendedUse: 'Not Valid' });
  hub.send('vcr-options', { sessionId: 'session-a' });
  hub.send('vcr-options', { sessionId: 'bad id', start: 'trial' });
  const changes = f.sent.filter(row => row.message.type === 'evimed.runtime-ui.vcr-options').map(row => row.message);
  assert.deepEqual(changes.map(({ sessionId, start, intendedUse }) => ({ sessionId, start, intendedUse })), [
    { sessionId: 'session-a', start: 'cohort', intendedUse: undefined },
    { sessionId: 'session-a', start: undefined, intendedUse: 'design_support' },
    { sessionId: null, start: 'trial', intendedUse: undefined },
  ], 'a change that says nothing valid is not sent, and a session that is not an id is not addressed');
  f.ctx.dispose();
});

test('the frame can send the reader to 循证 GEO, at a tab named from a closed list', async () => {
  const f = fixture(); apply(f.ctx, {}, f.target); await settle();
  const shell = /** @type {any} */ (f.target).__EVIMED_SHELL__;
  shell.navigate('geo', undefined, { tab: 'diagnosis' });
  shell.navigate('geo', undefined, { tab: '../../admin' });
  shell.navigate('geo');
  shell.navigate('knowledge', undefined, { tab: 'diagnosis' });
  const moves = f.sent.filter(row => row.message.type === 'evimed.runtime-ui.shell-navigate')
    .map(row => ({ destination: row.message.destination, tab: row.message.tab }));
  assert.deepEqual(moves, [
    { destination: 'geo', tab: 'diagnosis' }, { destination: 'geo', tab: undefined },
    { destination: 'geo', tab: undefined }, { destination: 'knowledge', tab: undefined },
  ]);
  f.ctx.dispose();
});

test('the frame can send the reader to the scheduled tasks, and the destination list is the shell\'s', async () => {
  const f = fixture(); apply(f.ctx, {}, f.target); await settle();
  const shell = /** @type {any} */ (f.target).__EVIMED_SHELL__;
  shell.navigate('autopilot');
  // The tab is GEO's alone.
  shell.navigate('knowledge', undefined, { tab: 'sources' });
  // `runs` was a destination nothing sent and the shell ignored; the ledger page it named was deleted on 2026-09-20.
  shell.navigate('runs');
  const moves = f.sent.filter(row => row.message.type === 'evimed.runtime-ui.shell-navigate')
    .map(row => ({ destination: row.message.destination, tab: row.message.tab }));
  assert.deepEqual(moves, [{ destination: 'autopilot', tab: undefined }, { destination: 'knowledge', tab: undefined }]);
  f.ctx.dispose();
});

test('the shell can search this project\'s sessions through the frame', async () => {
  const f = fixture();
  /** @type {any[]} */ const queries = [];
  f.ctx.sessions.search = async (/** @type {string} */ query) => { queries.push(query); return { ok: true, value: { items: [{ sessionId: 'session-a', snippet: '……阿司匹林一级预防……' }, { sessionId: 'bad id', snippet: 'x' }], hasMore: true } }; };
  f.ctx.sessions.list.getSnapshot = () => mainView('session-a', { 'session-a': { displayTitle: '70 岁以上阿司匹林' } });
  apply(f.ctx, {}, f.target); await settle();
  shellSends(f, { type: 'evimed.runtime-ui.search', seq: 1, requestId: 'q1', query: ' 阿司匹林 ' });
  await settle();
  assert.deepEqual(queries, ['阿司匹林']);
  const result = /** @type {any} */ (f.sent.find(row => row.message.type === 'evimed.runtime-ui.search-result')).message;
  assert.equal(result.requestId, 'q1');
  assert.equal(result.ok, true);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.items, [{ sessionId: 'session-a', snippet: '……阿司匹林一级预防……', title: '70 岁以上阿司匹林' }]);

  f.ctx.sessions.search = async () => ({ ok: false, error: { code: 'session/search-unavailable', message: 'private details' } });
  shellSends(f, { type: 'evimed.runtime-ui.search', seq: 2, requestId: 'q2', query: 'x' });
  await settle();
  const failed = /** @type {any} */ (f.sent.findLast(row => row.message.type === 'evimed.runtime-ui.search-result')).message;
  assert.deepEqual({ ok: failed.ok, error: failed.error }, { ok: false, error: 'session/search-unavailable' });
  assert.ok(!JSON.stringify(failed).includes('private'));
  // An empty or oversized query is not a search.
  shellSends(f, { type: 'evimed.runtime-ui.search', seq: 3, requestId: 'q3', query: '   ' });
  shellSends(f, { type: 'evimed.runtime-ui.search', seq: 4, requestId: 'q4', query: 'x'.repeat(201) });
  await settle();
  assert.equal(f.sent.filter(row => row.message.type === 'evimed.runtime-ui.search-result').length, 2);
  f.ctx.dispose();
});

test('a session change says whether the session is a fork or a delegated child, and of what', async () => {
  const f = fixture(); const hub = createHub(f.target);
  /** @type {() => void} */ let changed = () => {};
  /** @type {any} */ let snapshot = mainView('session-new');
  f.ctx.sessions.list = { getSnapshot: () => snapshot, subscribe: (/** @type {() => void} */ listener) => { changed = listener; return () => {}; } };
  apply(f.ctx, {}, f.target, undefined, { hub }); await settle();
  f.navigate(); await settle();
  const sessions = () => f.sent.filter(row => row.message.type === 'evimed.runtime-ui.session').map(row => row.message);

  // A branch of a finished turn: the kernel's fork, same parent field, no
  // subagent origin. The shell takes it into the ledger.
  snapshot = mainView('session-fork', { 'session-fork': { parentId: 'session-new' } });
  changed();
  assert.equal(sessions().at(-1).forkedFrom, 'session-new');
  assert.equal(sessions().at(-1).subagent, undefined);

  // A delegated child, opened from the catalogue: at 0.1.7 the controller
  // projects a retained child as a row of its own, addressed by its parent,
  // and its root is the session the researcher started.
  snapshot = mainView('child-2', {
    'child-2': { origin: 'subagent', parentId: 'child-1' },
    'child-1': { origin: 'subagent', parentId: 'session-new' },
  });
  changed();
  assert.deepEqual({ subagent: sessions().at(-1).subagent, root: sessions().at(-1).rootSessionId, forkedFrom: sessions().at(-1).forkedFrom },
    { subagent: true, root: 'session-new', forkedFrom: undefined });
  assert.equal(hub.getState().session.rootSessionId, 'session-new', 'the bodies learn it too');

  // An ordinary session carries neither.
  snapshot = mainView('session-plain', { 'session-plain': {} });
  changed();
  assert.deepEqual(Object.keys(sessions().at(-1)).filter(key => ['forkedFrom', 'subagent', 'rootSessionId'].includes(key)), []);

  // Switching views, 0.1.7 retains the next session before it releases the
  // last, so one notification sees both rows retained by the main view. The
  // shell hears the one being switched to, once.
  const before = sessions().length;
  snapshot = mainView('session-next', { 'session-plain': { retainedBy: { mainView: 1 } } });
  changed();
  snapshot = mainView('session-next');
  changed();
  assert.deepEqual(sessions().slice(before).map(row => row.sessionId), ['session-next']);
  f.ctx.dispose();
});

test('immutable revision references are staged only after their native draft and cleared on plain navigation', async () => {
  const f = fixture();
  /** @type {any[]} */
  const lifecycle = [];
  /** @type {any} */ (f.target).__EVIMED_RESULT_REVISION__ = { clear: () => lifecycle.push('clear'), stage: (/** @type {any} */ value) => lifecycle.push(value) };
  apply(f.ctx, {}, f.target); await settle();
  const referenceId = `rr_${'a'.repeat(64)}`;
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', draft: 'Frozen selection:\n', resultRevision: { referenceId } } }); await settle();
  assert.deepEqual(lifecycle, ['clear', { sessionId: 'session-new', referenceId, draft: 'Frozen selection:\n' }]);
  f.navigate({ requestId: 'request-b', seq: 2, intent: { kind: 'open', sessionId: 'session-new' } }); await settle();
  assert.equal(lifecycle.at(-1), 'clear');
  f.ctx.dispose();
});

test('malformed or altered revision references cannot reuse a navigation acknowledgement', async () => {
  const f = fixture();
  /** @type {any[]} */
  const staged = [];
  /** @type {any} */ (f.target).__EVIMED_RESULT_REVISION__ = { clear() {}, stage: (/** @type {any} */ value) => staged.push(value) };
  apply(f.ctx, {}, f.target); await settle();
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', draft: 'x', resultRevision: { referenceId: 'forged' } } }); await settle();
  assert.equal(f.calls.length, 0);
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', draft: 'x', resultRevision: { referenceId: `rr_${'a'.repeat(64)}` } } }); await settle();
  f.navigate({ seq: 2, intent: { kind: 'create', sessionId: 'session-new', draft: 'x', resultRevision: { referenceId: `rr_${'b'.repeat(64)}` } } }); await settle();
  assert.equal(staged.length, 1); f.ctx.dispose();
});

test('legacy draft restoration never overwrites existing or unreadable native draft state', async () => {
  for (const draft of ['Existing unsent work', undefined, '']) {
    const f = fixture();
    f.ctx.conversation.input.for = () => ({ state: { getSnapshot: () => ({ draft }) }, setDraft: (/** @type {string} */ text) => f.calls.push(['restored', text]) });
    apply(f.ctx, {}, f.target); await settle();
    f.navigate({ intent: { kind: 'open', sessionId: 'session-a', draft: '  Original legacy question\n', restoreDraft: true } });
    await settle();
    const ack = f.sent.find(row => row.message.type === 'evimed.runtime-ui.ack').message;
    assert.equal(ack.ok, true);
    assert.equal(ack.draftRestored, draft === '');
    assert.deepEqual(f.calls.filter(row => row[0] === 'restored'), draft === '' ? [['restored', '  Original legacy question\n']] : []);
    f.ctx.dispose();
  }
});

test('whole-file conversation context leaves the existing native draft intact', async () => {
  const f = fixture();
  /** @type {any[]} */ const stages = [];
  /** @type {any} */ (f.target).__EVIMED_RESULT_REVISION__ = { clear() {}, stage: (/** @type {any} */ value) => stages.push(value) };
  apply(f.ctx, {}, f.target); await settle();
  const referenceId = `rr_${'c'.repeat(64)}`;
  f.navigate({ intent: { kind: 'create', sessionId: 'session-new', resultRevision: { referenceId } } }); await settle();
  assert.deepEqual(stages, [{ sessionId: 'session-new', referenceId, draft: '' }]);
  assert.equal(f.calls.some(call => call[0] === 'draft'), false);
  f.ctx.dispose();
});

test('the frame takes no account of where a GEO project stands: the page beside it says that',async()=>{
  const f=fixture();const hub=createHub(f.target);
  /** @type {any[]} */
  const delivered=[];
  hub.on('geo',data=>delivered.push(data));apply(f.ctx,{},f.target,undefined,{hub});await settle();
  shellSends(f,{type:'evimed.runtime-ui.geo',seq:1,sessionId:'session-a',journey:{title:'t',nextStep:'https://evil.test'}});
  assert.equal(delivered[0].journey,undefined);
});

test('the same native session announces a settled turn only after observed host running', async () => {
  const f = fixture();
  let running = false;
  let changed = () => {};
  f.ctx.sessions.list.getSnapshot = () => mainView('session-new', { 'session-new': { running } });
  f.ctx.sessions.list.subscribe = (/** @type {() => void} */ listener) => { changed = listener; return () => {}; };
  apply(f.ctx, {}, f.target);
  await settle(); f.navigate(); await settle();
  const notifications = () => f.sent.filter(row => row.message.type === 'evimed.runtime-ui.turn-settled');
  assert.equal(notifications().length, 0);
  running = true; changed();
  assert.equal(notifications().length, 0);
  running = false; changed(); changed();
  assert.equal(notifications().length, 1);
  assert.equal(notifications()[0].message.sessionId, 'session-new');
  f.ctx.dispose();
});
