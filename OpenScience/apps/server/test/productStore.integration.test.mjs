import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { ProductDocuments, ProductJobs } from "../src/productStore.mjs";
import { migrateProductStore } from "../src/productPersistence.mjs";
import { createGeoTestDatabase } from "./helpers/geoTestDatabase.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(url.hostname));
  assert.match(url.pathname, /evimed_test/);
}
const owner = `product_${randomUUID()}`;
const other = `product_${randomUUID()}`;
let database;
let documents;
let jobs;
before(async () => {
  if (!databaseUrl) return;
  database = new ControlPlaneDatabase({ databaseUrl, databasePoolMax: 4, databaseConnectionTimeoutMs: 2000 });
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Product test','development'),($2,'Other test','development')", [owner, other]);
  documents = new ProductDocuments(database);
  jobs = new ProductJobs(database);
});
after(async () => {
  if (!database) return;
  await database.query("DELETE FROM evimed_control.users WHERE id = ANY($1::text[])", [[owner, other]]);
  await database.close();
});
const options = { skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

test("product documents persist across instances and never cross account scope", options, async () => {
  const id = randomUUID();
  const saved = await documents.put(owner, "capsule", id, { title: "Methods", layers: [] }, { expectedRevision: 0 });
  assert.equal(saved.revision, 1);
  assert.equal((await new ProductDocuments(database).get(owner, "capsule", id)).payload.title, "Methods");
  assert.equal(await documents.get(other, "capsule", id), null);
  assert.equal((await documents.list(other, "capsule")).items.length, 0);
});

test("concurrent document updates accept one writer and retain exact revisions", options, async () => {
  const id = randomUUID();
  await documents.put(owner, "source", id, { name: "first" }, { expectedRevision: 0 });
  const outcomes = await Promise.allSettled([
    documents.put(owner, "source", id, { name: "second" }, { expectedRevision: 1 }),
    documents.put(owner, "source", id, { name: "third" }, { expectedRevision: 1 }),
  ]);
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(outcomes.find((x) => x.status === "rejected").reason.code, "product_revision_conflict");
  const history = await documents.history(owner, "source", id);
  assert.deepEqual(history.map((x) => x.revision), [2, 1]);
  assert.equal(history[1].payload.name, "first");
});

test("document removal is scoped, reversible and revision guarded", options, async () => {
  const id = randomUUID();
  await documents.put(owner, "notification", id, { title: "Ready" }, { expectedRevision: 0 });
  await assert.rejects(documents.remove(other, "notification", id, 1), { code: "product_document_not_found" });
  const removed = await documents.remove(owner, "notification", id, 1);
  assert.equal(removed.revision, 2);
  assert.equal(await documents.get(owner, "notification", id), null);
  const restored = await documents.restore(owner, "notification", id, 2);
  assert.equal(restored.revision, 3);
  assert.equal((await documents.get(owner, "notification", id)).payload.title, "Ready");
});

test("document pagination has bounded distinct pages and validates its vocabulary", options, async () => {
  for (let i = 0; i < 3; i++) await documents.put(owner, "plugin", randomUUID(), { title: `Question ${i}` }, { expectedRevision: 0 });
  const first = await documents.list(owner, "plugin", { limit: 2 });
  assert.equal(first.items.length, 2);
  const second = await documents.list(owner, "plugin", { limit: 2, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.equal(new Set([...first.items, ...second.items].map((x) => x.id)).size, 3);
  await assert.rejects(documents.get(owner, "arbitrary_sql_table", "x"), { code: "product_kind_invalid" });
  await assert.rejects(documents.put(owner, "capsule", randomUUID(), { text: "x".repeat(300_000) }, { expectedRevision: 0 }), { code: "product_document_too_large" });
});

test("a list can read only the fields its caller shows: named keys, texts cut, the page and its cursor unchanged", options, async () => {
  // Security review 2026-09-20: the received-capsule shelf read a hundred
  // payloads of up to 20,000 characters per pack to show a count and a line.
  const capsuleId = `cap_${randomUUID()}`;
  const long = "方".repeat(5_000);
  for (let index = 0; index < 3; index += 1) {
    await documents.put(owner, "fact", `fields_${index}_${randomUUID()}`, { capsuleId, factKind: "method_preference", status: "approved",
      content: `${index}${long}`, provenance: [{ type: "import", id: "x" }], transfer: { note: null } }, { expectedRevision: 0 });
  }
  const whole = await documents.list(owner, "fact", { limit: 2, filter: { capsuleId } });
  const narrow = await documents.list(owner, "fact", { limit: 2, filter: { capsuleId },
    fields: { status: true, factKind: true, content: 120, transfer: true, missing: true } });
  assert.deepEqual(narrow.items.map((item) => [item.id, item.revision]), whole.items.map((item) => [item.id, item.revision]));
  assert.equal(narrow.nextCursor, whole.nextCursor);
  for (const [index, item] of narrow.items.entries()) {
    assert.deepEqual(Object.keys(item.payload).sort(), ["content", "factKind", "missing", "status", "transfer"]);
    assert.equal(item.payload.content, whole.items[index].payload.content.slice(0, 120));
    assert.equal(item.payload.status, "approved");
    assert.deepEqual(item.payload.transfer, { note: null }, "a whole field keeps what it holds");
    assert.equal(item.payload.missing, null);
  }
  const next = await documents.list(owner, "fact", { limit: 2, filter: { capsuleId }, cursor: narrow.nextCursor, fields: { content: 1 } });
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].payload.content.length, 1);
  for (const fields of [{}, { "bad key": true }, { content: 0 }, { content: "120" }, ["content"]]) {
    await assert.rejects(documents.list(owner, "fact", { fields: /** @type {any} */ (fields) }), { code: "product_fields_invalid" });
  }
});

test("job enqueue is idempotent and concurrent claims lease a job only once", options, async () => {
  const key = randomUUID();
  const a = await jobs.enqueue(owner, "ingest", { sourceId: "one" }, { idempotencyKey: key });
  const b = await jobs.enqueue(owner, "ingest", { sourceId: "one" }, { idempotencyKey: key });
  assert.equal(a.id, b.id);
  const leased = await Promise.all([jobs.claim(["ingest"], "worker-a", { leaseMs: 1000 }), jobs.claim(["ingest"], "worker-b", { leaseMs: 1000 })]);
  assert.equal(leased.filter(Boolean).length, 1);
  const job = leased.find(Boolean);
  assert.equal(job.id, a.id);
  assert.equal(job.attempts, 1);
  assert.equal(await jobs.get(other, job.id), null);
  await jobs.finish(owner, job.id, job.leaseToken, { recordCount: 3 });
  assert.equal((await jobs.get(owner, job.id)).status, "succeeded");
});

test("expired leases can be reclaimed but the prior worker cannot complete them", options, async () => {
  const row = await jobs.enqueue(owner, "distill", { sourceId: "two" }, { idempotencyKey: randomUUID() });
  const first = await jobs.claim(["distill"], "worker-a", { leaseMs: 1000 });
  await database.query("UPDATE evimed_product.jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [row.id]);
  const second = await jobs.claim(["distill"], "worker-b", { leaseMs: 1000 });
  assert.equal(second.id, row.id);
  assert.notEqual(first.leaseToken, second.leaseToken);
  await assert.rejects(jobs.finish(owner, row.id, first.leaseToken, {}), { code: "product_job_lease_lost" });
  await jobs.finish(owner, row.id, second.leaseToken, { extracted: 1 });
});

test("canceling a job removes execution authority and records a readable terminal state", options, async () => {
  const row = await jobs.enqueue(owner, "notify", { agendaId: "one" }, { idempotencyKey: randomUUID() });
  const lease = await jobs.claim(["notify"], "worker-a", { leaseMs: 1000 });
  await assert.rejects(jobs.cancel(other, row.id), { code: "product_job_not_found" });
  await jobs.cancel(owner, row.id);
  assert.equal((await jobs.get(owner, row.id)).status, "canceled");
  assert.equal(await jobs.renew(owner, row.id, lease.leaseToken, 1000), false);
  await assert.rejects(jobs.finish(owner, row.id, lease.leaseToken, {}), { code: "product_job_lease_lost" });
});

test("history exposes every retained revision through bounded revision pages", options, async () => {
  const id = randomUUID();
  for (let version = 0; version < 51; version++) {
    await documents.put(owner, "profile", id, { version }, { expectedRevision: version });
  }
  const first = await documents.history(owner, "profile", id, { limit: 50 });
  const second = await documents.history(owner, "profile", id, { beforeRevision: first.at(-1).revision, limit: 50 });
  assert.equal(first.length, 50);
  assert.deepEqual(second.map((x) => x.revision), [1]);
});

test("a write that drops the earlier revisions leaves the record only as it now stands, in its own transaction, and no other record's history", options, async () => {
  const id = randomUUID(), neighbour = randomUUID();
  await documents.put(owner, "profile", neighbour, { version: 0 }, { expectedRevision: 0 });
  await documents.put(owner, "profile", neighbour, { version: 1 }, { expectedRevision: 1 });
  await documents.put(owner, "profile", id, { text: "the method", account: owner }, { expectedRevision: 0 });
  await documents.put(owner, "profile", id, { text: "the method", account: owner, step: 2 }, { expectedRevision: 1 });
  const voided = await documents.put(owner, "profile", id, { text: null, account: null }, { expectedRevision: 2, dropEarlierRevisions: true });
  assert.equal(voided.revision, 3);
  assert.deepEqual((await documents.history(owner, "profile", id)).map((x) => [x.revision, x.payload]), [[3, { text: null, account: null }]]);
  assert.equal(JSON.stringify(await documents.history(owner, "profile", id)).includes(owner), false, "nothing of the earlier contents is left in the history");
  assert.deepEqual((await documents.history(owner, "profile", neighbour)).map((x) => x.revision), [2, 1], "another record's history is its own");
  // The write that loses a race drops nothing: the whole transaction is refused.
  const refused = await documents.put(owner, "profile", neighbour, { version: 9 }, { expectedRevision: 1, dropEarlierRevisions: true }).then(() => null, (error) => error.code);
  assert.equal(refused, "product_revision_conflict");
  assert.deepEqual((await documents.history(owner, "profile", neighbour)).map((x) => x.revision), [2, 1]);
  // A later write keeps history as before.
  await documents.put(owner, "profile", id, { text: null, account: null, note: "again" }, { expectedRevision: 3 });
  assert.deepEqual((await documents.history(owner, "profile", id)).map((x) => x.revision), [4, 3]);
});

test("lease completion, failure and renewal recheck time after waiting for a row lock", options, async () => {
  for (const action of ["finish", "fail", "renew"]) {
    const row = await jobs.enqueue(owner, "notify", { action }, { idempotencyKey: randomUUID() });
    const lease = await jobs.claim(["notify"], "slow-worker", { leaseMs: 1000 });
    const blocker = await database.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM evimed_product.jobs WHERE id=$1 FOR UPDATE", [row.id]);
    const promise = (action === "finish" ? jobs.finish(owner, row.id, lease.leaseToken, {})
      : action === "fail" ? jobs.fail(owner, row.id, lease.leaseToken, { code: "test_failure", message: "Fixture" })
        : jobs.renew(owner, row.id, lease.leaseToken, 1000))
      .then((value) => ({ value, error: null }), (error) => ({ value: null, error }));
    try { await new Promise((resolve) => setTimeout(resolve, 1100)); }
    finally { await blocker.query("COMMIT"); blocker.release(); }
    const outcome = await promise;
    if (action === "renew") assert.equal(outcome.value, false);
    else assert.equal(outcome.error?.code, "product_job_lease_lost");
    await jobs.cancel(owner, row.id);
  }
});

test("an exhausted job locked by another worker does not block independent claims", options, async () => {
  const exhausted = await jobs.enqueue(owner, "notify", {}, { idempotencyKey: randomUUID(), maxAttempts: 1 });
  await jobs.claim(["notify"], "old-worker", { leaseMs: 1000 });
  await database.query("UPDATE evimed_product.jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [exhausted.id]);
  const ready = await jobs.enqueue(owner, "notify", {}, { idempotencyKey: randomUUID() });
  const blocker = await database.pool.connect();
  await blocker.query("BEGIN");
  await blocker.query("SELECT id FROM evimed_product.jobs WHERE id=$1 FOR UPDATE", [exhausted.id]);
  const claim = jobs.claim(["notify"], "new-worker");
  try {
    const outcome = await Promise.race([claim, new Promise((resolve) => setTimeout(() => resolve(null), 400))]);
    assert.equal(outcome?.id, ready.id);
  } finally {
    await blocker.query("COMMIT"); blocker.release();
    await claim;
    await jobs.cancel(owner, ready.id);
  }
});


test("batch creation commits documents and revisions together or rolls back everything", options, async () => {
  const id = randomUUID();
  const capsule = { kind: "capsule", id, payload: { title: "Imported methods" } };
  const entry = { kind: "fact", id: randomUUID(), payload: { capsuleId: id, content: "Method" } };
  const saved = await documents.createBatch(owner, [capsule, entry]);
  assert.equal(saved.length, 2);
  assert.equal((await documents.history(owner, "fact", entry.id)).length, 1);
  const fresh = { ...entry, id: randomUUID() };
  await assert.rejects(documents.createBatch(owner, [fresh, capsule]), { code: "product_revision_conflict" });
  assert.equal(await documents.get(owner, "fact", fresh.id), null);
  assert.deepEqual(await documents.history(owner, "fact", fresh.id), []);
  await assert.rejects(documents.createBatch(owner, [fresh, { ...entry, id: randomUUID(), projectId: "not-owned" }]), { code: "23503" });
  assert.equal(await documents.get(owner, "fact", fresh.id), null);
  assert.equal(await documents.get(other, "capsule", id), null);
  await assert.rejects(documents.createBatch(owner, [fresh, fresh]), { code: "product_batch_invalid" });
});


test("batch imports enforce source status and recipient generation before any write", options, async () => {
  const snapshot = await documents.put(owner, "preferences", randomUUID(), { status: "active", archiveSha256: "fixture-digest" }, { expectedRevision: 0 });
  const guards = [{ userId: owner, kind: "preferences", id: snapshot.id, filter: { status: "active", archiveSha256: "fixture-digest" } }];
  const generation = (await database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [other])).rows[0].generation;
  const first = { kind: "capsule", id: randomUUID(), payload: { title: "Verified import" } };
  assert.equal((await documents.createBatch(other, [first], { guards, accountCreatedAt: generation })).length, 1);
  const afterRevocation = { ...first, id: randomUUID() };
  await documents.put(owner, "preferences", snapshot.id, { ...snapshot.payload, status: "revoked" }, { expectedRevision: 1 });
  await assert.rejects(documents.createBatch(other, [afterRevocation], { guards, accountCreatedAt: generation }), { code: "product_guard_conflict" });
  assert.equal(await documents.get(other, "capsule", afterRevocation.id), null);
  await assert.rejects(documents.createBatch(other, [afterRevocation], { accountCreatedAt: "1990-01-01 00:00:00+00" }), { code: "product_account_changed" });
  assert.equal(await documents.get(other, "capsule", afterRevocation.id), null);
});

test("capsule and fact revisions atomically enqueue generation-bound memory index jobs", options, async () => {
  const capsuleId = randomUUID();
  const factId = randomUUID();
  await documents.put(owner, "capsule", capsuleId, { title: "Indexed capsule" }, { expectedRevision: 0 });
  await documents.put(owner, "fact", factId, { capsuleId, status: "approved", content: "Canonical fact", provenance: [] }, { expectedRevision: 0 });
  const result = await database.query(`SELECT kind,project_id,payload,idempotency_key FROM evimed_product.jobs
    WHERE user_id=$1 AND kind='memory-index' AND payload->>'documentId'=ANY($2::text[]) ORDER BY payload->>'documentKind'`,
  [owner, [capsuleId, factId]]);
  assert.equal(result.rowCount, 2);
  assert.ok(result.rows.every((row) => row.kind === "memory-index" && row.project_id === null));
  assert.ok(result.rows.every((row) => typeof row.payload.accountCreatedAt === "string"));
  assert.equal(new Set(result.rows.map((row) => row.idempotency_key)).size, 2);
  const constraint = await database.query(`SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
    JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='evimed_product' AND t.relname='jobs' AND c.conname='product_jobs_kind_check'`);
  assert.match(constraint.rows[0].definition, /memory-index/);
  assert.equal((await database.query("SELECT count(*)::integer AS count FROM evimed_product.schema_migrations WHERE name='2026-09-05-memory-index-outbox-v1'")).rows[0].count, 1);
});

test("the index ledger loses its engine record ids on a database that has them", options, async () => {
  // `CREATE TABLE IF NOT EXISTS` leaves an existing table alone, so removing
  // the column from the definition is only half the migration — and on a
  // database created by the definition, the missing half looks exactly like the
  // present one. The column is put back and the migration run against it, which
  // is the only shape of this test that can fail when the `DROP COLUMN` is
  // deleted. A fresh handle is what re-runs the DDL: the migration is memoized
  // per database instance.
  const columnNames = async () => (await database.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='evimed_product' AND table_name='memory_index_state'`)).rows.map((row) => row.column_name);
  await database.query(`ALTER TABLE evimed_product.memory_index_state
    ADD COLUMN IF NOT EXISTS engine_memory_ids jsonb NOT NULL DEFAULT '[]'::jsonb`);
  assert.ok((await columnNames()).includes("engine_memory_ids"), "the MemOS-era column must be there for this to prove anything");

  const migrating = new ControlPlaneDatabase({ databaseUrl, databasePoolMax: 2, databaseConnectionTimeoutMs: 2000 });
  try {
    await migrateProductStore(migrating);
  } finally {
    await migrating.close();
  }

  const names = await columnNames();
  assert.ok(names.includes("fingerprint"), "the ledger itself must still be there");
  assert.equal(names.includes("engine_memory_ids"), false, "the index is addressed by path now, and the readback reads those paths");
  assert.equal((await database.query("SELECT count(*)::integer AS count FROM evimed_product.schema_migrations WHERE name='2026-09-11-memory-index-openviking-v1'")).rows[0].count, 1);
});

test("an exhausted reconciliation job can be rearmed without creating a duplicate", options, async () => {
  const key = `memory-index:reconcile:${randomUUID()}`;
  const first = await jobs.enqueue(owner, "memory-index", { capsuleId: "retry", accountCreatedAt: "generation" },
    { idempotencyKey: key, maxAttempts: 10 });
  await database.query(`UPDATE evimed_product.jobs SET status='failed',attempts=max_attempts,
    error='{"code":"fixture"}'::jsonb,finished_at=clock_timestamp() WHERE id=$1`, [first.id]);
  const rearmed = await jobs.enqueue(owner, "memory-index", { capsuleId: "retry", accountCreatedAt: "generation" },
    { idempotencyKey: key, maxAttempts: 10, rearmFailed: true });
  assert.equal(rearmed.id, first.id);
  assert.equal(rearmed.status, "queued");
  assert.equal(rearmed.attempts, 0);
  assert.equal(rearmed.error, null);
});

test("rearm puts a kind's failed jobs back, and with createdWithinMs leaves the older ones failed (D-02)", options, async () => {
  // `rearm` works on a whole kind, whoever owns the jobs, so this test has a database of its own.
  const isolated = await createGeoTestDatabase(databaseUrl, "rearm");
  const own = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 2, databaseConnectionTimeoutMs: 2000 });
  try {
    await migrateProductStore(own);
    await own.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Rearm test','development')", [owner]);
    const ledger = new ProductJobs(own);
    const failed = async (name, { age = "0 seconds", code = "fixture" } = {}) => {
      const row = await ledger.enqueue(owner, "frontier-notify", { name }, { idempotencyKey: name });
      await own.query(`UPDATE evimed_product.jobs SET status='failed',attempts=max_attempts,error=jsonb_build_object('code',$2::text),
        finished_at=clock_timestamp(),created_at=clock_timestamp()-$3::interval WHERE id=$1`, [row.id, code, age]);
      return row.id;
    };
    const status = async (id) => (await ledger.get(owner, id)).status;
    const recent = await failed("recent");
    const old = await failed("old", { age: "3 days" });
    const terminal = await failed("terminal", { code: "never_again" });
    assert.equal(await ledger.rearm("frontier-notify", { createdWithinMs: 86_400_000, terminalCodes: ["never_again"] }), 1, "only the recent one that may be asked again");
    assert.deepEqual([await status(recent), await status(old), await status(terminal)], ["queued", "failed", "failed"]);
    const back = await ledger.get(owner, recent);
    assert.equal(back.attempts, 0);
    assert.equal(back.error, null);
    // A re-arm with no age bound is refused (INV-17): it would give a job that can never succeed a fresh budget for ever.
    await assert.rejects(ledger.rearm("frontier-notify", { terminalCodes: ["never_again"] }), { code: "product_parameter_invalid" });
    assert.equal(await ledger.rearm("frontier-notify", { createdWithinMs: 7 * 86_400_000, terminalCodes: ["never_again"] }), 1);
    assert.equal(await status(old), "queued");
    await assert.rejects(ledger.rearm("frontier-notify", { createdWithinMs: 5 }), { code: "product_parameter_invalid" });
  } finally {
    await own.close();
    await isolated.drop();
  }
});

test("a deferral refunds its attempt, so a job that never started its work is never exhausted by waiting", options, async () => {
  // 2026-09-20/21: a learning job that met a busy project, a reached cap, or a
  // run still working spent an attempt on every look, and was failed as
  // exhausted within a minute while nothing had gone wrong. Since 2026-12-11 the deferrals are counted and the wait between
  // them grows (`productJobRetry.mjs`), so each look here brings the job due first, as the waiting worker's clock would.
  const key = randomUUID();
  const row = await jobs.enqueue(owner, "consolidate", { action: "sleep" }, { idempotencyKey: key, maxAttempts: 2 });
  for (let look = 0; look < 5; look += 1) {
    if (look > 0) assert.equal(await jobs.bringForward(owner, key), true, `after look ${look} the job waits, it is not claimable yet`);
    const claimed = await jobs.claim(["consolidate"], "worker-a", { leaseMs: 5000 });
    assert.equal(claimed?.id, row.id, `look ${look + 1} still claims the job`);
    assert.equal(claimed.attempts, 1, "each claim counts one, and each deferral gives it back");
    assert.equal(claimed.deferrals, look, "each deferral is counted");
    await jobs.fail(owner, row.id, claimed.leaseToken, { code: "runtime_busy", message: "waiting" }, { retry: true, delayMs: 0, refundAttempt: true });
    assert.equal((await jobs.get(owner, row.id)).status, "queued");
  }
  // A real failure still counts, and still ends the job at its limit.
  await jobs.bringForward(owner, key);
  const first = await jobs.claim(["consolidate"], "worker-a", { leaseMs: 5000 });
  await jobs.fail(owner, row.id, first.leaseToken, { code: "learning_job_failed", message: "x" }, { retry: true, delayMs: 0 });
  await jobs.bringForward(owner, key);
  const second = await jobs.claim(["consolidate"], "worker-a", { leaseMs: 5000 });
  await jobs.fail(owner, row.id, second.leaseToken, { code: "learning_job_failed", message: "x" }, { retry: true, delayMs: 0 });
  assert.equal((await jobs.get(owner, row.id)).status, "failed");
});

test("a product job made due now (default, rearm, bringForward) is immediately claimable without timestamptz(3) rounding pushing it past the claim clock", options, async () => {
  const isolated = await createGeoTestDatabase(databaseUrl, "due_rounding");
  const own = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 1, databaseConnectionTimeoutMs: 2000 });
  try {
    await migrateProductStore(own);
    await own.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Due rounding','development')", [owner]);
    await own.transaction(async (client) => {
      const txDb = {
        query: (/** @type {string} */ text, /** @type {unknown[]} */ values = []) => client.query(text, values),
        transaction: async (/** @type {(c: any) => Promise<any>} */ fn) => fn(client),
      };
      const ledger = new ProductJobs(txDb);
      // Warm up migrateProductStore memoization on txDb before the timing loop.
      await ledger.get(owner, "warmup");
      let defaultMisses = 0;
      let bringForwardMisses = 0;
      let rearmMisses = 0;
      const trials = 100;
      for (let i = 0; i < trials; i += 1) {
        // 1. Column DEFAULT (clock_timestamp() stored into timestamptz(3)), as used by outbox triggers and direct inserts.
        const defaultId = `def_${i}_${randomUUID().slice(0, 8)}`;
        await client.query(`INSERT INTO evimed_product.jobs(id,user_id,kind,payload,idempotency_key)
          VALUES ($1,$2,'notify','{}'::jsonb,$3)`, [defaultId, owner, `key_${defaultId}`]);
        const claimedDefault = await ledger.claim(["notify"], "worker-due", { ownerId: owner, admission: async () => true });
        if (claimedDefault?.id !== defaultId) defaultMisses += 1;
        await client.query("DELETE FROM evimed_product.jobs WHERE id=$1", [defaultId]);

        // 2. Positive control: a genuinely future-scheduled job is NOT claimed early.
        const futureKey = `future_${i}_${randomUUID().slice(0, 8)}`;
        const future = await ledger.enqueue(owner, "notify", { trial: i }, {
          idempotencyKey: futureKey,
          runAfter: new Date(Date.now() + 60_000),
        });
        const premature = await ledger.claim(["notify"], "worker-due", { ownerId: owner, admission: async () => true });
        assert.equal(premature, null, "a future-scheduled product job must not be claimed early");

        // 3. bringForward (LEAST(run_after, clock_timestamp())) -> immediate claim (exercises #anythingToClaim + claim).
        assert.equal(await ledger.bringForward(owner, futureKey), true);
        const claimedBrought = await ledger.claim(["notify"], "worker-due", { ownerId: owner, admission: async () => true });
        if (claimedBrought?.id !== future.id) bringForwardMisses += 1;

        // 4. rearm (SET run_after=clock_timestamp()) -> immediate claim.
        await client.query(`UPDATE evimed_product.jobs SET status='failed',attempts=max_attempts,
          error='{"code":"transient"}'::jsonb,finished_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL
          WHERE id=$1`, [future.id]);
        assert.equal(await ledger.rearm("notify", { limit: 10, createdWithinMs: 60_000 }), 1);
        const claimedRearmed = await ledger.claim(["notify"], "worker-due", { ownerId: owner, admission: async () => true });
        if (claimedRearmed?.id !== future.id) rearmMisses += 1;

        await client.query("DELETE FROM evimed_product.jobs WHERE id=$1", [future.id]);
      }
      assert.deepEqual(
        { defaultMisses, bringForwardMisses, rearmMisses },
        { defaultMisses: 0, bringForwardMisses: 0, rearmMisses: 0 },
        `product job immediate claims missed out of ${trials} trials`,
      );
    });
  } finally {
    await own.close();
    await isolated.drop();
  }
});
