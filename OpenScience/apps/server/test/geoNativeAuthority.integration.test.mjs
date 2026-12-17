import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { PostgresStore } from '../src/store.mjs';
import { ProductDocuments } from '../src/productStore.mjs';
import { GeoStore } from '../src/geoStore.mjs';
import { GeoService } from '../src/geoService.mjs';
import { GeoNativeAuthority } from '../src/geoNativeAuthority.mjs';
import { createGeoTestDatabase } from './helpers/geoTestDatabase.mjs';
const options = { skip: !process.env.OPEN_SCIENCE_TEST_POSTGRES_URL && 'Disposable PostgreSQL required' };

const absent = () => Object.assign(new Error('The current native session is unavailable.'), { status: 404, code: 'runtime_session_not_found' });

async function setup(t, poolMax = 4, { adopt = undefined, kernel = null } = {}) {
  const isolated = await createGeoTestDatabase(process.env.OPEN_SCIENCE_TEST_POSTGRES_URL, 'geonativeauth');
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'geo-native-authority-'));
  const config = loadConfig({ dataDir, databaseUrl: isolated.url, stateStore: 'postgres', devAuth: true, geoEnabled: true, geoAudience: 'all', databasePoolMax: poolMax, databaseConnectionTimeoutMs: 500 });
  const accounts = new PostgresStore(config);
  t.after(async () => { await accounts.database.close(); await isolated.drop(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  for (const id of ['owner', 'editor', 'viewer', 'reviewer']) await accounts.createUser(id, 'local-fixture-password', id);
  const users = Object.fromEntries(await Promise.all(['owner', 'editor', 'viewer', 'reviewer'].map(async id => [id, await accounts.userById(id)])));
  const control = await accounts.requireProject(users.owner, 'default'), personal = await accounts.requireProject(users.editor, 'default');
  const store = new GeoStore({ database: accounts.database }); await store.ready();
  const geo = await store.createProject({ userId: users.owner.id, projectId: control.id, engines: ['deepseek'], coverageDays: 90 });
  for (const [id, role] of [['editor', 'editor'], ['viewer', 'viewer'], ['reviewer', 'medical_reviewer']]) await store.addMember({ geoId: geo.id, userId: id, role, invitedBy: users.owner.id });
  const documents = new ProductDocuments(accounts.database), service = new GeoService({ store, config });
  const calls = [], runs = [];
  // `kernel`, when given, is the runtime's session inventory: a session outside it is absent, as `session/list` says.
  const inventory = kernel ? new Set(kernel) : null;
  let created = 0;
  const authority = new GeoNativeAuthority({ store, accounts, service, documents,
    results: { scope: async () => { throw Object.assign(new Error('No bound proof'), { status: 404 }); } },
    runs: async () => runs,
    createSession: async project => {
      calls.push(['create', project.userId, project.id]); created += 1;
      const id = created === 1 ? 'server-created-session' : `server-created-session-${created}`;
      inventory?.add(id); return { id };
    },
    ensureSession: async (project, sessionId) => {
      calls.push(['ensure', project.userId, project.id, sessionId]);
      if (inventory && !inventory.has(sessionId)) throw absent();
    },
    ...(adopt === undefined ? {} : { adoptSession: async identity => { calls.push(['adopt', identity.project.userId]); return typeof adopt === 'function' ? adopt(identity) : adopt; } }),
    ...(inventory ? { sessionListed: async (_project, sessionId) => inventory.has(sessionId) } : {}),
  });
  return { accounts, store, documents, service, users, control, personal, geo, authority, calls, runs, inventory };
}

test('shared native authority derives the owner despite an equal personal project id and rejects non-run roles', options, async t => {
  const f = await setup(t);
  await f.authority.registerPrimary(f.geo, 'shared-root');
  const scope = { kind: 'geo', geoProjectId: f.geo.id, sessionId: 'shared-root' };
  const resolved = await f.authority.resolve(f.users.editor, scope);
  assert.equal(resolved.project.id, f.personal.id); assert.notEqual(resolved.project.userId, f.personal.userId);
  assert.equal(resolved.project.userId, f.users.owner.id); assert.equal(resolved.principal.actorId, f.users.editor.id);
  assert.ok(resolved.principal.membershipEpoch);
  assert.equal((await f.authority.resolve(f.users.owner, scope)).principal.membershipEpoch, null);
  for (const user of [f.users.viewer, f.users.reviewer]) await assert.rejects(f.authority.resolve(user, scope), error => error.status === 403);
  await assert.rejects(f.authority.resolve({ id: 'stranger' }, scope), error => error.status === 404);
  await assert.rejects(f.authority.resolve(f.users.editor, { ...scope, ownerId: 'editor' }), error => error.status === 404);
  const readOnly = await f.authority.identity(f.users.viewer, f.geo.id, { ability: 'read' });
  assert.equal(await f.authority.primary(readOnly), 'shared-root'); assert.equal(f.calls.length, 0);
  await assert.rejects(f.authority.resolve(f.users.editor, { ...scope, sessionId: 'ordinary-owner-chat' }), error => error.status === 404);
  f.runs.push({ id: 'background', sessionId: 'background-step' });
  f.authority.results.scope = async () => ({ context: null });
  await assert.rejects(f.authority.resolve(f.users.editor, { ...scope, sessionId: 'background-step' }), error => error.status === 404);
});

test('membership revoke and re-add never revive old authority; other scope or account incarnation also fails', options, async t => {
  const f = await setup(t); await f.authority.registerPrimary(f.geo, 'shared-root');
  const scope = { kind: 'geo', geoProjectId: f.geo.id, sessionId: 'shared-root' };
  const first = await f.authority.resolve(f.users.editor, scope);
  await f.store.removeMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor' });
  await assert.rejects(f.authority.resolve(f.users.editor, scope, { claims: first.principal }), error => [403, 404].includes(error.status));
  await f.store.addMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor', invitedBy: f.users.owner.id });
  const fresh = await f.authority.resolve(f.users.editor, scope);
  assert.notEqual(fresh.principal.membershipEpoch, first.principal.membershipEpoch);
  await assert.rejects(f.authority.resolve(f.users.editor, scope, { claims: first.principal }), error => error.status === 403);
  await assert.rejects(f.authority.resolve(f.users.editor, scope, { claims: { ...fresh.principal, actorCreatedAt: 'recreated' } }), error => error.status === 403);
  f.service.config.geoEnabled = false;
  await assert.rejects(f.authority.resolve(f.users.editor, scope), error => error.status === 404);
});

test('opening a legacy primary initializes once without adopting an arbitrary owner conversation', options, async t => {
  const f = await setup(t);
  assert.equal(await f.authority.primary(await f.authority.identity(f.users.editor, f.geo.id)), null);
  await assert.rejects(f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'session', sessionId: 'ordinary-chat' }), error => error.status === 404);
  const values = await Promise.all([f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' }), f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' })]);
  assert.deepEqual(values[0], values[1]); assert.equal(values[0].scope.geoProjectId, f.geo.id);
  assert.equal(values[0].sessionId, 'server-created-session');
  assert.equal(f.calls.filter(([kind]) => kind === 'create').length, 1);
  assert.ok(f.calls.every(([, owner, project]) => owner === f.users.owner.id && project === f.control.id));
  assert.equal((await f.documents.list(f.users.owner.id, 'geo-plan-context', { projectId: f.control.id })).items.length, 2);
});

test('an admitted frame holds current membership through its existing transaction', options, async t => {
  const f = await setup(t); await f.authority.registerPrimary(f.geo, 'shared-root');
  const { principal } = await f.authority.resolve(f.users.editor, { kind: 'geo', geoProjectId: f.geo.id, sessionId: 'shared-root' });
  await f.authority.withFrame(f.users.editor, principal, async resolved => {
    assert.equal(resolved.project.userId, f.users.owner.id);
    const client = await f.accounts.database.pool.connect();
    try {
      await client.query("SET statement_timeout='50ms'");
      await assert.rejects(client.query("DELETE FROM evimed_geo.members WHERE geo_project_id=$1 AND user_id='editor'", [f.geo.id]), error => error.code === '57014');
    } finally { await client.query('RESET statement_timeout'); client.release(); }
  });
  assert.equal(await f.store.removeMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor' }), true);
  await assert.rejects(f.authority.withFrame(f.users.editor, principal, () => { throw new Error('Must not enter'); }), error => [403, 404].includes(error.status));
});

test('primary initialization and nested document reads reuse one actual database connection', options, async t => {
  const f = await setup(t, 1);
  const descriptor = await f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' });
  const identity = await f.authority.resolve(f.users.editor, descriptor.scope);
  await f.authority.withFrame(f.users.editor, identity.principal, async () => {
    assert.equal(await f.authority.primary(identity), descriptor.sessionId);
    assert.equal(f.accounts.database.pool.totalCount, 1);
  });
});

test('a member\'s first open begins a new conversation and never publishes the owner\'s own one', options, async t => {
  const f = await setup(t, 4, { adopt: 'owner-private-chat', kernel: ['owner-private-chat'] });
  const opened = await f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' });
  assert.equal(opened.sessionId, 'server-created-session');
  assert.equal(f.calls.filter(([kind]) => kind === 'adopt').length, 0, 'a member\'s open never asks for the owner\'s conversation');
  await assert.rejects(f.authority.resolve(f.users.editor, { kind: 'geo', geoProjectId: f.geo.id, sessionId: 'owner-private-chat' }), error => error.status === 404);
  assert.equal(await f.authority.readPrimary(f.users.owner, f.geo.id), 'server-created-session', 'the owner\'s later read keeps the shared primary');
});

test('the owner\'s first open keeps the conversation the project was worked in', options, async t => {
  const f = await setup(t, 4, { adopt: 'owner-private-chat', kernel: ['owner-private-chat'] });
  assert.equal((await f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'primary' })).sessionId, 'owner-private-chat');
  assert.equal(f.calls.filter(([kind]) => kind === 'create').length, 0);
  assert.equal((await f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' })).sessionId, 'owner-private-chat');
});

test('an adopted conversation the kernel no longer has never becomes the primary', options, async t => {
  const f = await setup(t, 4, { adopt: 'deleted-chat', kernel: [] });
  assert.equal((await f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'primary' })).sessionId, 'server-created-session');
  await assert.rejects(f.authority.resolve(f.users.owner, { kind: 'geo', geoProjectId: f.geo.id, sessionId: 'deleted-chat' }), error => error.status === 404);
});

test('a failed adoption read registers nothing, so a later open still finds the conversation', options, async t => {
  let failing = true;
  const f = await setup(t, 4, { adopt: () => { if (failing) throw new Error('transient read failure'); return 'owner-private-chat'; }, kernel: ['owner-private-chat'] });
  await assert.rejects(f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'primary' }), /transient read failure/);
  assert.equal(await f.authority.primary(await f.authority.identity(f.users.owner, f.geo.id)), null);
  failing = false;
  assert.equal((await f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'primary' })).sessionId, 'owner-private-chat');
});

test('a primary the kernel no longer has is replaced once, by its owner only', options, async t => {
  const f = await setup(t, 4, { kernel: [] });
  await f.authority.registerPrimary(f.geo, 'dead-root');
  await assert.rejects(f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' }), error => error.code === 'runtime_session_not_found');
  assert.equal(await f.authority.primary(await f.authority.identity(f.users.editor, f.geo.id)), 'dead-root', 'a member never moves the pointer');
  const [left, right] = await Promise.all([0, 1].map(() => f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'primary' })));
  assert.equal(left.sessionId, 'server-created-session'); assert.equal(right.sessionId, left.sessionId);
  assert.equal(f.calls.filter(([kind]) => kind === 'create').length, 1);
  assert.equal((await f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' })).sessionId, left.sessionId);
  const pointer = await f.documents.get(f.users.owner.id, 'geo-plan-context', f.authority.primaryKey(await f.authority.identity(f.users.owner, f.geo.id)));
  assert.equal(pointer.revision, 2); assert.equal(pointer.payload.replaces, 'dead-root');
});

// OPEN-01: the page used to ask for the project's own conversation by name, which this branch only proves and never repairs. The web now
// asks for it as the primary (`useOpenGeoConversation`); this holds both halves of the contract the page relies on.
test('a conversation named exactly is never swapped for another, while the primary open repairs a lost primary and the session that stands opens by name', options, async t => {
  const f = await setup(t, 4, { kernel: [] });
  await f.authority.registerPrimary(f.geo, 'dead-root');
  for (const user of [f.users.owner, f.users.editor]) {
    await assert.rejects(f.authority.descriptor(user, f.geo.id, { kind: 'session', sessionId: 'dead-root' }), error => error.status === 404 && error.code === 'runtime_session_not_found');
  }
  assert.equal(f.calls.filter(([kind]) => kind === 'create').length, 0, 'an exact open never begins a conversation');
  const identity = await f.authority.identity(f.users.owner, f.geo.id);
  assert.equal(await f.authority.primary(identity), 'dead-root', 'and never moves the pointer');

  const repaired = await f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'primary' });
  assert.equal(repaired.sessionId, 'server-created-session');
  assert.deepEqual(repaired.scope, { kind: 'geo', geoProjectId: f.geo.id, sessionId: 'server-created-session' });
  const pointer = await f.documents.get(f.users.owner.id, 'geo-plan-context', f.authority.primaryKey(identity));
  assert.equal(pointer.payload.sessionId, 'server-created-session'); assert.equal(pointer.payload.replaces, 'dead-root');

  assert.equal((await f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'session', sessionId: 'server-created-session' })).sessionId, 'server-created-session');
  assert.equal((await f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'session', sessionId: 'server-created-session' })).sessionId, 'server-created-session');
  await assert.rejects(f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'session', sessionId: 'dead-root' }), error => error.code === 'runtime_session_not_found');
  await assert.rejects(f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'session', sessionId: 'a-foreign-chat' }), error => error.status === 404, 'a session the project never registered stays refused');
  assert.equal(f.calls.filter(([kind]) => kind === 'create').length, 1);
});

test('a primary is replaced only when the kernel says it is absent, never on an unavailable inventory', options, async t => {
  const f = await setup(t, 4, { kernel: [] });
  await f.authority.registerPrimary(f.geo, 'shared-root');
  f.authority.ensureSession = async () => { throw Object.assign(new Error('The native session inventory is unavailable.'), { status: 503, code: 'product_state_unavailable' }); };
  await assert.rejects(f.authority.descriptor(f.users.owner, f.geo.id, { kind: 'primary' }), error => error.status === 503);
  assert.equal(await f.authority.primary(await f.authority.identity(f.users.owner, f.geo.id)), 'shared-root');
  assert.equal(f.calls.filter(([kind]) => kind === 'create').length, 0);
});

test('the owner\'s read registers a kept conversation only while the running kernel lists it, under the open\'s lock', options, async t => {
  const f = await setup(t, 4, { adopt: 'owner-private-chat', kernel: [] });
  assert.equal(await f.authority.readPrimary(f.users.owner, f.geo.id), null, 'an unlisted conversation is not registered on a read');
  assert.equal(await f.authority.readPrimary(f.users.editor, f.geo.id), null);
  assert.equal(f.calls.filter(([kind]) => kind === 'adopt').length, 1, 'a member\'s read never asks for the owner\'s conversation');
  f.inventory.add('owner-private-chat');
  // A member's open holds the lock while it registers; the owner's read waits for it and then reads the same primary.
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; }), barrier = new Promise(resolve => { release = resolve; });
  const createBatch = f.documents.createBatch.bind(f.documents);
  let paused = false;
  f.documents.createBatch = async (...args) => { if (!paused) { paused = true; enter(); await barrier; } return createBatch(...args); };
  const opening = f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'primary' });
  await entered;
  const reading = f.authority.readPrimary(f.users.owner, f.geo.id);
  await new Promise(resolve => setTimeout(resolve, 200));
  release();
  const [opened, read] = await Promise.all([opening, reading]);
  assert.equal(opened.sessionId, 'server-created-session'); assert.equal(read, opened.sessionId);
});

test('explicit conversations are idempotent, scoped, paginated and respect membership', options, async t => {
  const f = await setup(t);
  await f.authority.registerPrimary(f.geo, 'shared-root');
  const target = { kind: 'new', requestId: 'request_1234567890' };
  const [first, second] = await Promise.all([f.authority.descriptor(f.users.editor, f.geo.id, target), f.authority.descriptor(f.users.editor, f.geo.id, target)]);
  assert.equal(first.sessionId, second.sessionId);
  assert.equal(f.calls.filter(([kind]) => kind === 'create').length, 1);
  assert.equal(await f.authority.primary(await f.authority.identity(f.users.owner, f.geo.id)), 'shared-root');
  await assert.rejects(f.authority.descriptor(f.users.viewer, f.geo.id, { kind: 'new', requestId: 'viewer_request_1234' }), error => [403, 404].includes(error.status));
  f.runs.push({ sessionId: 'shared-root', title: 'Human', createdAt: '2026-01-02T00:00:00Z' },
    { sessionId: 'shared-root', title: 'Again', createdAt: '2026-01-03T00:00:00Z' },
    { sessionId: 'ordinary-secret', title: 'Private', createdAt: '2026-01-04T00:00:00Z' },
    { sessionId: 'programme', effectiveRouteReason: 'geo:evidence', createdAt: '2026-01-05T00:00:00Z' });
  const page = await f.authority.listConversations(f.users.viewer, f.geo.id, { limit: 1 });
  assert.equal(page.items.length, 1); assert.ok(page.nextCursor);
  const next = await f.authority.listConversations(f.users.viewer, f.geo.id, { limit: 1, cursor: page.nextCursor });
  assert.notEqual(page.items[0].sessionId, next.items[0].sessionId);
  assert.deepEqual(new Set([...page.items, ...next.items].map(item => item.sessionId)), new Set(['shared-root', first.sessionId]));
  await f.store.removeMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor' });
  await assert.rejects(f.authority.listConversations(f.users.editor, f.geo.id), error => [403, 404].includes(error.status));
});

test('a creation whose outcome was lost is finished by the retry, from any authority instance, and is never two sessions', options, async t => {
  const f = await setup(t, 4, { kernel: [] }); let creates = 0; const asked = [];
  const make = createSession => new GeoNativeAuthority({ store: f.store, accounts: f.accounts, service: f.service, documents: f.documents, results: f.authority.results,
    createSession, ensureSession: f.authority.ensureSession, runs: f.authority.runs, sessionListed: async (_project, sessionId) => f.inventory.has(sessionId) });
  // The first attempt fails before the kernel has the session; the retry asks for the same id and completes.
  const failing = make(async () => { creates++; throw new Error('kernel response lost'); });
  const target = { kind: 'new', requestId: 'uncertain_request_123' };
  await assert.rejects(failing.descriptor(f.users.editor, f.geo.id, target), /kernel response lost/);
  const working = make(async (_project, options) => { creates++; asked.push(options?.sessionId); f.inventory.add(options.sessionId); return { id: options.sessionId }; });
  const done = await working.descriptor(f.users.editor, f.geo.id, target);
  assert.equal(creates, 2); assert.ok(done.sessionId.startsWith('gnc_'));
  assert.deepEqual((await working.descriptor(f.users.editor, f.geo.id, target)).sessionId, done.sessionId);
  assert.equal(creates, 2, 'a completed request is answered from its receipt');
  // The first attempt reached the kernel and only its answer was lost: the retry finds the session and does not ask again.
  const lost = make(async (_project, options) => { creates++; f.inventory.add(options.sessionId); throw new Error('response lost after creation'); });
  const second = { kind: 'new', requestId: 'lost_answer_request_1' };
  await assert.rejects(lost.descriptor(f.users.editor, f.geo.id, second), /response lost after creation/);
  const before = creates;
  const found = await working.descriptor(f.users.editor, f.geo.id, second);
  assert.equal(creates, before, 'the session already existed, so nothing was created');
  assert.notEqual(found.sessionId, done.sessionId); assert.equal(f.inventory.size, 2);
});

test('list reads a practical ledger snapshot once and excludes unrelated sessions', options, async t => {
  const f = await setup(t); await f.authority.registerPrimary(f.geo, 'shared-root');
  f.runs.push(...Array.from({ length: 250 }, (_, i) => ({ sessionId: i % 2 ? 'shared-root' : `unrelated-${i}`, startedAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z` })));
  let reads = 0; f.authority.runs = async () => { reads++; return f.runs; };
  const start = performance.now();
  const result = await f.authority.listConversations(f.users.editor, f.geo.id);
  assert.equal(reads, 1); assert.deepEqual(result.items.map(item => item.sessionId), ['shared-root']);
  t.diagnostic(`250 ledger runs, ${Math.round(performance.now() - start)} ms; storage and environment dependent`);
});


test('a registered primary without any runs remains visible', options, async t => {
  const f = await setup(t); await f.authority.registerPrimary(f.geo, 'empty-primary');
  const listed = await f.authority.listConversations(f.users.viewer, f.geo.id);
  assert.deepEqual(listed.items.map(item => item.sessionId), ['empty-primary']);
});


test('revoked and re-added editor cannot settle an earlier creation', options, async t => {
  const f = await setup(t); let proceed; let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { proceed = resolve; });
  f.authority.createSession = async () => { entered(); await gate; return { id: 'late-session' }; };
  const pending = f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'new', requestId: 'revoke_request_12345' });
  await ready;
  await f.store.removeMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor' });
  await f.store.addMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor', invitedBy: f.users.owner.id });
  proceed(); await assert.rejects(pending, error => error.status === 403);
  await assert.rejects(f.authority.descriptor(f.users.editor, f.geo.id, { kind: 'session', sessionId: 'late-session' }), error => error.status === 404);
});

test('a list started before revoke and re-add cannot return under a new membership', options, async t => {
  const f = await setup(t); await f.authority.registerPrimary(f.geo, 'shared-root');
  let entered, proceed; const ready = new Promise(resolve => { entered = resolve; }); const gate = new Promise(resolve => { proceed = resolve; });
  f.authority.runs = async () => { entered(); await gate; return []; };
  const pending = f.authority.listConversations(f.users.editor, f.geo.id);
  await ready;
  await f.store.removeMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor' });
  await f.store.addMember({ geoId: f.geo.id, userId: f.users.editor.id, role: 'editor', invitedBy: f.users.owner.id });
  proceed(); await assert.rejects(pending, error => error.status === 403);
});
