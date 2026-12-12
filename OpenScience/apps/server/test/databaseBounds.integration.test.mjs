// The control plane's pool bounds against a real PostgreSQL (2026-12-11, E2 no-deadlock 1, E8 15): a statement waiting behind a
// slow holder errors with 55P03 within lock_timeout, a long statement with 57014 within statement_timeout, both are counted by
// call site, and a transaction that legitimately needs longer raises its own bounds.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { processCounterFamilies } from "../src/isolatedFailure.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) {
  const parsed = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
const LOCK_TIMEOUT_MS = 300;
/** @type {any} */ let database;
/** @type {any} */ let holder;

before(async () => {
  if (!url) return;
  database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 4, databaseConnectionTimeoutMs: 5_000,
    databaseLockTimeoutMs: LOCK_TIMEOUT_MS, databaseStatementTimeoutMs: 400,
    databaseMaintenanceLockTimeoutMs: 5_000, databaseMaintenanceStatementTimeoutMs: 5_000 });
  holder = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 2, databaseConnectionTimeoutMs: 5_000 });
  await database.migrate();
});

after(async () => {
  await database?.close();
  await holder?.close();
});

/** @param {string} name */
const total = (name) => processCounterFamilies().find((family) => family.name === name).samples.reduce((sum, sample) => sum + sample.value, 0);
const sites = (/** @type {string} */ name) => processCounterFamilies().find((family) => family.name === name).samples.map((sample) => sample.labels.site);

test("E2-no-deadlock-1: a lock waiter errors with 55P03 within lock_timeout while another session holds the lock, and is counted by call site", options, async () => {
  const key = `evimed-test-lock-${process.pid}`;
  const held = await holder.pool.connect();
  try {
    await held.query("SELECT pg_advisory_lock(hashtext($1))", [key]);
    const before = total("open_science_database_lock_timeouts_total");
    for (const via of ["transaction", "query"]) {
      const started = Date.now();
      const attempt = via === "transaction"
        ? database.transaction((client) => client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]))
        : database.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
      await assert.rejects(attempt, { code: "55P03" });
      const waited = Date.now() - started;
      assert.ok(waited >= LOCK_TIMEOUT_MS - 50 && waited < LOCK_TIMEOUT_MS + 2_000, `${via} waited ${waited} ms for a ${LOCK_TIMEOUT_MS} ms bound`);
    }
    assert.equal(total("open_science_database_lock_timeouts_total") - before, 2);
    assert.ok(sites("open_science_database_lock_timeouts_total").some((site) => site.startsWith("databaseBounds.integration.test.mjs")),
      "the count names the call site that waited");
    // A transaction that legitimately needs longer raises its own bound and outlasts a holder that lets go.
    const release = setTimeout(() => { void held.query("SELECT pg_advisory_unlock(hashtext($1))", [key]); }, LOCK_TIMEOUT_MS * 3);
    try {
      await database.transaction(async (client) => {
        await database.raiseMaintenanceBounds(client);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
      });
    } finally { clearTimeout(release); }
  } finally {
    await held.query("SELECT pg_advisory_unlock_all()").catch(() => {});
    held.release();
  }
});

test("E2-no-deadlock-1: a statement past statement_timeout is cancelled with 57014 and counted; the maintenance bounds let it run", options, async () => {
  const before = total("open_science_database_statement_timeouts_total");
  await assert.rejects(database.query("SELECT pg_sleep(1)"), { code: "57014" });
  assert.equal(total("open_science_database_statement_timeouts_total") - before, 1);
  const rows = await database.transaction(async (client) => {
    await database.raiseMaintenanceBounds(client);
    return (await client.query("SELECT pg_sleep(0.6), current_setting('statement_timeout') AS bound")).rows;
  });
  assert.equal(rows[0].bound, "5s");
  const after = (await database.query("SELECT current_setting('lock_timeout') AS lock, current_setting('statement_timeout') AS statement")).rows[0];
  assert.deepEqual(after, { lock: "300ms", statement: "400ms" }, "the raise ended with its transaction");
});
