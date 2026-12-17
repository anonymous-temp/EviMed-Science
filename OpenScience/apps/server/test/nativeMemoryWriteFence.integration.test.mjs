import test from 'node:test';
import assert from 'node:assert/strict';
import { ControlPlaneDatabase } from '../src/controlPlaneDatabase.mjs';
import { withNativeMemoryWrite, NATIVE_WRITER_LEASE_MS } from '../src/nativeMemoryWriteFence.mjs';
import { createGeoTestDatabase } from './helpers/geoTestDatabase.mjs';

const options = { skip: !process.env.OPEN_SCIENCE_TEST_POSTGRES_URL && 'Disposable PostgreSQL required' };
async function fixture(t) {
  const isolated = await createGeoTestDatabase(process.env.OPEN_SCIENCE_TEST_POSTGRES_URL, 'nativememoryfence');
  let database;
  t.after(async () => { await database?.close(); await isolated.drop(); });
  database = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 3, databaseConnectionTimeoutMs: 2000 });
  await database.migrate();
  for (const id of ['fence-a', 'fence-b']) await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'Fence','development')", [id]);
  return { database, url: isolated.url };
}
const gate = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };

test('a writer holds no connection and no transaction while its operation runs', options, async t => {
  const { database } = await fixture(t);
  const started = gate(), finish = gate();
  const writer = withNativeMemoryWrite(database, 'fence-a', async () => { started.open(); await finish.promise; return 'done'; });
  await started.promise;
  assert.equal(database.pool.totalCount - database.pool.idleCount, 0, 'every pooled connection is back in the pool');
  const open = await database.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state LIKE 'idle in transaction%'");
  assert.equal(open.rows[0].n, 0);
  finish.open();
  assert.equal(await writer, 'done');
  assert.equal((await database.query('SELECT count(*)::int AS n FROM evimed_memory.native_writer_leases')).rows[0].n, 0, 'the lease is released');
});

test('cleanup is refused while a writer is active, and a writer while cleanup holds the account', options, async t => {
  const { database } = await fixture(t);
  const started = gate(), finish = gate();
  const writer = withNativeMemoryWrite(database, 'fence-a', async () => { started.open(); await finish.promise; });
  await started.promise;
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 'x', { exclusive: true }), { status: 409, code: 'memory_source_cleanup_busy' });
  await withNativeMemoryWrite(database, 'fence-a', async () => 'second shared writer is fine');
  assert.equal(await withNativeMemoryWrite(database, 'fence-b', async () => 'other account', { exclusive: true }), 'other account');
  finish.open(); await writer;
  const cleanupStarted = gate(), cleanupDone = gate();
  const cleanup = withNativeMemoryWrite(database, 'fence-a', async () => { cleanupStarted.open(); await cleanupDone.promise; }, { exclusive: true });
  await cleanupStarted.promise;
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 'x'), { status: 409, code: 'memory_source_cleanup_busy' });
  assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'nested', { exclusive: false }).catch(error => error.code), 'memory_source_cleanup_busy');
  cleanupDone.open(); await cleanup;
  assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'after'), 'after');
});

test('a write inside an active write of the same account is one holder, and an operation error passes through and releases', options, async t => {
  const { database } = await fixture(t);
  await withNativeMemoryWrite(database, 'fence-a', async () => {
    assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'inner'), 'inner');
  }, { exclusive: true });
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => { throw new Error('operation failed'); }), /operation failed/);
  assert.equal((await database.query('SELECT count(*)::int AS n FROM evimed_memory.native_writer_leases')).rows[0].n, 0);
});

test('the lease of a crashed writer stops blocking once it expires', options, async t => {
  const { database } = await fixture(t);
  await withNativeMemoryWrite(database, 'fence-a', async () => 1);
  await database.query("INSERT INTO evimed_memory.native_writer_leases(user_id,lease_id,kind,expires_at) VALUES('fence-a','crashed','exclusive', clock_timestamp()+interval '1 hour')");
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 1), { code: 'memory_source_cleanup_busy' });
  await database.query("UPDATE evimed_memory.native_writer_leases SET expires_at=clock_timestamp()-interval '1 second' WHERE lease_id='crashed'");
  assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'ok', { exclusive: true }), 'ok');
  assert.equal((await database.query("SELECT count(*)::int AS n FROM evimed_memory.native_writer_leases WHERE lease_id='crashed'")).rows[0].n, 0, 'swept');
});

test('a nested exclusive inside a shared write is refused, and work detached from a released lease takes a fence of its own', options, async t => {
  const { database } = await fixture(t);
  await withNativeMemoryWrite(database, 'fence-a', async () => {
    await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 'x', { exclusive: true }), { code: 'memory_source_cleanup_busy' }, 'never silently run shared');
  });
  const gateOpen = gate(); let detached;
  await withNativeMemoryWrite(database, 'fence-a', async () => {
    detached = (async () => { await gateOpen.promise; return withNativeMemoryWrite(database, 'fence-a', async () => (await database.query("SELECT count(*)::int AS n FROM evimed_memory.native_writer_leases WHERE user_id='fence-a'")).rows[0].n); })();
  });
  gateOpen.open();
  assert.equal(await detached, 1, 'the detached call holds a lease of its own');
  assert.equal((await database.query('SELECT count(*)::int AS n FROM evimed_memory.native_writer_leases')).rows[0].n, 0);
  assert.equal(NATIVE_WRITER_LEASE_MS, 120_000);
});

test('a lease that was swept while its operation runs is taken again by the renewal', options, async t => {
  const { database } = await fixture(t);
  const finish = gate(), started = gate();
  const writer = withNativeMemoryWrite(database, 'fence-a', async () => { started.open(); await finish.promise; }, { leaseMs: 4000 });
  await started.promise;
  await database.query("DELETE FROM evimed_memory.native_writer_leases WHERE user_id='fence-a'");
  await new Promise(resolve => setTimeout(resolve, 1300));
  assert.equal((await database.query("SELECT count(*)::int AS n FROM evimed_memory.native_writer_leases WHERE user_id='fence-a'")).rows[0].n, 1, 'renewal found no row and re-admitted it');
  finish.open(); await writer;
});

test('admission never waits on a lock another transaction holds: a held lease mutex answers the retry code within the lock timeout', options, async t => {
  const { database } = await fixture(t);
  await withNativeMemoryWrite(database, 'fence-a', async () => 1);
  const held = gate(), inside = gate();
  const holder = database.transaction(async client => { await client.query("SELECT pg_advisory_xact_lock(hashtextextended('native-memory-lease:fence-a',0))"); inside.open(); await held.promise; });
  await inside.promise;
  const started = Date.now();
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 1), { status: 409, code: 'memory_source_cleanup_busy' });
  assert.ok(Date.now() - started < 6000, 'bounded by lock_timeout, not by the holder');
  held.open(); await holder;
});

test('the native migration runs outside a caller\'s transaction and the stamp backfill leaves a marker', options, async t => {
  const isolated = await createGeoTestDatabase(process.env.OPEN_SCIENCE_TEST_POSTGRES_URL, 'nativememorymigr');
  let database;
  t.after(async () => { await database?.close(); await isolated.drop(); });
  database = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 3, databaseConnectionTimeoutMs: 2000 });
  await database.migrate();
  const { migrateNativeMemory } = await import('../src/nativeMemoryPersistence.mjs');
  const { migrateMemorySettings } = await import('../src/memorySettingsPersistence.mjs');
  await assert.rejects(database.transaction(async () => { await migrateMemorySettings(database); await migrateNativeMemory(database); throw new Error('caller rolls back'); }), /caller rolls back/);
  const present = await database.query("SELECT to_regclass('evimed_memory.native_markers') IS NOT NULL AS ok, to_regclass('evimed_memory.native_writer_leases') IS NOT NULL AS leases");
  assert.deepEqual(present.rows[0], { ok: true, leases: true }, 'the memoised DDL survives the caller\'s rollback');
  assert.equal((await database.query("SELECT count(*)::int AS n FROM evimed_memory.native_markers WHERE name='project-stamps-v1'")).rows[0].n, 1);
});

test('an exclusive lease that lapsed is lost whatever re-admission answers, and a lost shared holder stops before its next write', options, async t => {
  const { database } = await fixture(t);
  const lapse = "UPDATE evimed_memory.native_writer_leases SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id='fence-a'";
  // Expired but not yet swept: the renewal does not count it as renewed, and the cleanup cannot complete.
  const started = gate(), finish = gate();
  const cleanup = withNativeMemoryWrite(database, 'fence-a', async () => { started.open(); await finish.promise; return 'done'; }, { exclusive: true, leaseMs: 4000 });
  await started.promise; await database.query(lapse);
  await new Promise(resolve => setTimeout(resolve, 1300));
  finish.open();
  await assert.rejects(cleanup, { status: 409, code: 'memory_source_cleanup_busy' }, 'a cleanup whose lease lapsed is retried later, not completed');
  // A shared holder whose lease was lost (re-admission refused by a cleanup that came in) stops at its next engine write.
  const inside = gate(), proceed = gate(); let afterLoss;
  const writer = withNativeMemoryWrite(database, 'fence-a', async () => {
    inside.open(); await proceed.promise;
    afterLoss = await withNativeMemoryWrite(database, 'fence-a', async () => 'wrote').catch(error => error.code);
  }, { leaseMs: 4000 });
  await inside.promise;
  await database.query("DELETE FROM evimed_memory.native_writer_leases WHERE user_id='fence-a'");
  await database.query("INSERT INTO evimed_memory.native_writer_leases(user_id,lease_id,kind,expires_at) VALUES('fence-a','cleanup','exclusive',clock_timestamp()+interval '1 minute')");
  await new Promise(resolve => setTimeout(resolve, 1300));
  proceed.open(); await writer;
  assert.equal(afterLoss, 'memory_source_cleanup_busy');
});

test('the stamp backfill reports that it did nothing when the project table is missing, so no marker is written for it', async () => {
  const { backfillProjectStamps } = await import('../src/nativeMemoryPersistence.mjs');
  assert.equal(await backfillProjectStamps({ query: async () => ({ rows: [{ ok: false }] }) }), false);
});

test('a shared writer inside a caller\'s transaction keeps a cleanup out until that transaction ends, and a cleanup turns such a writer away', options, async t => {
  const { database } = await fixture(t);
  const inside = gate(), finish = gate();
  // the caller (a prompt admission, a source-sync epoch) holds one pooled connection in a transaction for its whole length
  const caller = database.transaction(async (client) => database.withTransactionClient(client, async () => {
    const answer = await withNativeMemoryWrite(database, 'fence-a', async () => { inside.open(); await finish.promise; return 'scoped write'; });
    return answer;
  }));
  await inside.promise;
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 'x', { exclusive: true }), { status: 409, code: 'memory_source_cleanup_busy' },
    'a cleanup is refused while a scoped shared writer\'s transaction is open');
  finish.open();
  assert.equal(await caller, 'scoped write');
  assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'cleaned', { exclusive: true }), 'cleaned', 'the cleanup runs once the caller committed');
  // and the other way round: while a cleanup holds the account, a scoped writer is turned away
  const cleaning = gate(), done = gate();
  const cleanup = withNativeMemoryWrite(database, 'fence-a', async () => { cleaning.open(); await done.promise; }, { exclusive: true });
  await cleaning.promise;
  await assert.rejects(database.transaction(async (client) => database.withTransactionClient(client, () => withNativeMemoryWrite(database, 'fence-a', async () => 'y'))),
    { status: 409, code: 'memory_source_cleanup_busy' });
  done.open(); await cleanup;
});

test('no-op background maintenance (instruction hold release and idle consolidation) takes no native writer lease, while real work still fences exclusively', options, async t => {
  const { database } = await fixture(t);
  const { NativeMemoryStore } = await import('../src/nativeMemoryStore.mjs');
  const { NativeMemoryConsolidation } = await import('../src/nativeMemoryConsolidation.mjs');
  const { lineFingerprint } = await import('../src/nativeMemoryOverlay.mjs');
  // Seed the native_writer_leases table once so we can count rows directly during each phase.
  await withNativeMemoryWrite(database, 'fence-a', async () => 'migrated');
  const leaseCount = async () => (await database.query("SELECT count(*)::int AS n FROM evimed_memory.native_writer_leases WHERE user_id='fence-a'")).rows[0].n;

  // --- 1. NativeMemoryStore.releaseUnfoundedInstructionHolds ---
  const root = 'viking://user/fence-a/memories', uri = `${root}/profile.md`, text = 'I swim on Wednesday evenings.';
  const makeHoldStore = (revisionsFn, readFn = async () => null) => {
    const files = new Map();
    const sessions = {
      configured: true, userRoot: () => 'viking://user/fence-a', memoryRoot: () => root, engineUser: () => 'fence-a',
      read: async (_user, target) => readFn(target, files), replace: async (_user, target, body) => files.set(target, body),
      remove: async (_user, target) => files.delete(target), rebuildMemoryDirectory: async () => {}, setTags: async () => {},
    };
    const overlay = {
      configured: true, database,
      unfoundedInstructionRevisions: revisionsFn,
      revision: async () => null,
      markUndone: async () => {}, addRevision: async row => row, upsertFile: async () => {}, syncOrigins: async () => {},
      removals: async () => [], removalOrigins: async () => [],
      queueSummaryInvalidation: async () => [], completeSummaryInvalidation: async () => {},
    };
    const store = new NativeMemoryStore({ sessions, overlay });
    store.instructionWriteCheck = async (_user, _file, body) => body;
    return { store, files };
  };

  // Counterexamples: neither empty holds nor ineligible holds (unreceipted heading) may take a lease.
  for (const [label, rows] of [
    ['empty holds', []],
    ['ineligible hold without heading receipt', [{ id: '1', uri, memoryType: 'profile', before: `# Profile\n- ${text}`, after: null, unfoundedFingerprints: new Set([lineFingerprint(text)]) }]],
  ]) {
    const checking = gate(), proceed = gate();
    const { store } = makeHoldStore(async () => { checking.open(); await proceed.promise; return rows; });
    const pass = store.releaseUnfoundedInstructionHolds('fence-a');
    await checking.promise;
    assert.equal(await leaseCount(), 0, `${label}: must not acquire a lease while checking`);
    assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'shared-ok'), 'shared-ok', `${label}: concurrent shared write must succeed`);
    assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'excl-ok', { exclusive: true }), 'excl-ok', `${label}: concurrent exclusive write must succeed`);
    proceed.open();
    await pass;
    assert.equal(await leaseCount(), 0, `${label}: no lease left behind`);
  }

  // Positive control: an eligible unfounded hold DOES hold an exclusive lease while restoring, blocking concurrent writers.
  const restoring = gate(), releaseRestore = gate();
  let calls = 0;
  const eligibleRow = { id: '2', uri, memoryType: 'profile', before: `- ${text}`, after: null, unfoundedFingerprints: new Set([lineFingerprint(text)]) };
  const { store: activeStore, files } = makeHoldStore(
    async () => (calls++ < 2 ? [eligibleRow] : []),
    async (target, map) => { restoring.open(); await releaseRestore.promise; return map.get(target) ?? null; },
  );
  const restoringPass = activeStore.releaseUnfoundedInstructionHolds('fence-a');
  await restoring.promise;
  assert.equal(await leaseCount(), 1, 'eligible hold restoration holds an exclusive writer lease');
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 'blocked'), { status: 409, code: 'memory_source_cleanup_busy' },
    'concurrent shared writer is turned away while eligible hold restoration runs');
  releaseRestore.open();
  await restoringPass;
  assert.match(files.get(uri) ?? '', /Wednesday/);
  assert.equal(await leaseCount(), 0, 'exclusive lease is released after restoration');

  // --- 2. NativeMemoryConsolidation.tick with exclusive mode enabled ---
  const now = new Date('2026-12-17T10:00:00.000Z');
  const makeConsolidation = ({ enabled = true, state, settings = { learningPaused: false }, latestCommitAt = null, onState = null, onTree = null }) => new NativeMemoryConsolidation(/** @type {any} */ ({
    config: { nativeMemoryConsolidationEnabled: enabled, memoryEngineEnabled: true, memoryProfileNameDedupeEnabled: true },
    now: () => now,
    memorySettings: { settings: async () => settings },
    sessions: { configured: true, memoryRoot: () => root, tree: async () => (onTree ? onTree() : []) },
    resources: { configured: true },
    overlay: {
      configured: true, database,
      consolidationState: async () => (onState ? onState(state) : state),
      hasUnprovenNativeWrites: async () => false,
      pendingSummaryInvalidations: async () => [],
      commitsOf: async () => (latestCommitAt ? [{ createdAt: latestCommitAt }] : []),
      claimConsolidation: async () => true,
      noteConsolidationChecked: async () => {},
    },
    ingest: async () => ({ added: 0, updated: 0, deleted: 0 }),
  }));

  // Counterexamples: off, not_due (within 7d interval), and held_back (recent commit quiet window) take no lease.
  assert.equal(await makeConsolidation({ enabled: false, state: {} }).tick('fence-a'), 'off');
  assert.equal(await leaseCount(), 0);
  for (const [label, params, expected] of [
    ['not_due', { state: { consolidatedAt: '2026-12-16T00:00:00.000Z', checkedAt: null, leaseUntil: null, task: null, fingerprint: null } }, 'not_due'],
    ['held_back', { state: { consolidatedAt: null, checkedAt: null, leaseUntil: null, task: null, fingerprint: null }, latestCommitAt: '2026-12-17T09:59:00.000Z' }, 'held_back'],
  ]) {
    const checking = gate(), proceed = gate();
    const consolidation = makeConsolidation({ ...params, onState: async (state) => { checking.open(); await proceed.promise; return state; } });
    const ticked = consolidation.tick('fence-a');
    await checking.promise;
    assert.equal(await leaseCount(), 0, `${label}: idle consolidation must not acquire an exclusive lease`);
    assert.equal(await withNativeMemoryWrite(database, 'fence-a', async () => 'shared-ok'), 'shared-ok', `${label}: concurrent write must succeed`);
    proceed.open();
    assert.equal(await ticked, expected);
    assert.equal(await leaseCount(), 0);
  }

  // Positive control: a due, eligible consolidation tick DOES acquire the exclusive fence while running.
  const scanning = gate(), finishScan = gate();
  const dueConsolidation = makeConsolidation({
    state: { consolidatedAt: null, checkedAt: null, leaseUntil: null, task: null, fingerprint: null },
    onTree: async () => { scanning.open(); await finishScan.promise; return []; },
  });
  const dueTick = dueConsolidation.tick('fence-a');
  await scanning.promise;
  assert.equal(await leaseCount(), 1, 'due consolidation holds the exclusive writer lease while checking/submitting');
  await assert.rejects(withNativeMemoryWrite(database, 'fence-a', async () => 'blocked'), { status: 409, code: 'memory_source_cleanup_busy' },
    'concurrent shared writer is turned away while due exclusive consolidation runs');
  finishScan.open();
  assert.equal(await dueTick, 'too_few');
  assert.equal(await leaseCount(), 0, 'exclusive lease is released after due consolidation finishes');
});
