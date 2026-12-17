import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { PostgresStore } from "../src/store.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const url = new URL(databaseUrl);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(url.hostname));
  assert.match(url.pathname, /evimed_test/);
}
const options = { timeout: 30_000, skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
const request = () => ({ headers: {}, socket: {} });
const response = () => ({ cookie: undefined, getHeader() { return this.cookie; }, setHeader(_name, value) { this.cookie = value; } });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-existing-session-"));
  const store = new PostgresStore({ dataDir, databaseUrl, databasePoolMax: 6, databaseConnectionTimeoutMs: 5000,
    sessionCookieName: "session", sessionTtlMs: 60_000 });
  const id = `evimed_${randomUUID().replaceAll("-", "").slice(0, 30)}`;
  await store.upsertEvimedUser(id, "Doctor", "1234567890123456789");
  t.after(async () => { await store.database.query("DELETE FROM evimed_control.users WHERE id=$1", [id]); await store.database.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { store, id, dataDir };
}

for (const lock of ["share", "advisory"]) {
  test(`unchanged EviMed sign-in passes an occupied ${lock} lock which blocks the old upsert`, options, async t => {
    const { store, id } = await fixture(t);
    const blocker = await store.database.pool.connect();
    const hold = async () => {
      await blocker.query("BEGIN");
      if (lock === "share") await blocker.query("SELECT id FROM evimed_control.users WHERE id=$1 FOR SHARE", [id]);
      else await blocker.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-user:${id}`]);
    };
    try {
    await hold();
    let settled = false;
    const old = store.upsertEvimedUser(id, "Doctor", "1234567890123456789").finally(() => { settled = true; });
    await wait(250);
    assert.equal(settled, false, "the production upsert waits on the held lock");
    await blocker.query("ROLLBACK");
    await old;
    const before = (await store.database.query("SELECT updated_at::text FROM evimed_control.users WHERE id=$1", [id])).rows[0].updated_at;
    await hold();
    try {
      const res = response();
      const result = await Promise.race([
        store.createExistingEvimedSession(id, "Doctor", "1234567890123456789", request(), res, undefined, undefined),
        wait(2000).then(() => { throw new Error("fast sign-in blocked on the held lock"); }),
      ]);
      assert.equal(result.user.id, id);
      assert.ok(res.cookie, "cookie is emitted after successful commit");
      assert.equal((await store.database.query("SELECT count(*)::int AS count FROM evimed_control.auth_sessions WHERE user_id=$1", [id])).rows[0].count, 1);
      assert.equal((await store.database.query("SELECT updated_at::text FROM evimed_control.users WHERE id=$1", [id])).rows[0].updated_at, before);
    } finally { await blocker.query("ROLLBACK"); }
    } finally { await blocker.query("ROLLBACK").catch(() => {}); blocker.release(); }
  });
}

for (const change of ["rename", "delete-and-recreate"]) {
  test(`account ${change} between optimistic check and row lock cannot mint a session`, options, async t => {
    const { store, id } = await fixture(t);
    let release, reached;
    const gate = new Promise(resolve => { release = resolve; });
    const entered = new Promise(resolve => { reached = resolve; });
    const query = store.database.query.bind(store.database);
    store.database.query = async (sql, values) => {
      const result = await query(sql, values);
      if (sql.includes("AS generation FROM evimed_control.users")) { reached(); await gate; }
      return result;
    };
    const res = response();
    const login = store.createExistingEvimedSession(id, "Doctor", "1234567890123456789", request(), res, undefined, undefined);
    await entered;
    try {
      if (change === "rename") await query("UPDATE evimed_control.users SET name='Changed' WHERE id=$1", [id]);
      else {
        await query("DELETE FROM evimed_control.users WHERE id=$1", [id]);
        await query("INSERT INTO evimed_control.users(id,name,auth_type,evimed_user_id,created_at) VALUES ($1,'Doctor','evimed',$2,clock_timestamp()+interval '1 second')", [id, "1234567890123456789"]);
      }
    } finally { release(); }
    await assert.rejects(login, { status: 409, code: "evimed_identity_changed" });
    assert.equal(res.cookie, undefined);
    assert.equal((await query("SELECT count(*)::int AS count FROM evimed_control.auth_sessions WHERE user_id=$1", [id])).rows[0].count, 0);
  });
}

test("mismatched identities, missing or tombstoned accounts never use the fast path", options, async t => {
  const { store, id } = await fixture(t);
  const res = response();
  const attempt = (account, name, subject) => store.createExistingEvimedSession(account, name, subject, request(), res, undefined, undefined);
  assert.equal(await attempt(id, "Someone else", "1234567890123456789"), null);
  assert.equal(await attempt(id, "Doctor", "1234567890123456790"), null);
  assert.equal(await attempt(`missing_${id}`, "Doctor", "1234567890123456789"), null);
  await store.database.query("INSERT INTO evimed_control.deleted_users(id) VALUES($1)", [id]);
  assert.equal(await attempt(id, "Doctor", "1234567890123456789"), null);
  assert.equal(res.cookie, undefined);
  await store.database.query("DELETE FROM evimed_control.deleted_users WHERE id=$1", [id]);
  await store.database.query("UPDATE evimed_control.users SET auth_type='oidc', evimed_user_id=NULL WHERE id=$1", [id]);
  assert.equal(await attempt(id, "Doctor", "1234567890123456789"), null);
  await assert.rejects(store.upsertEvimedUser(id, "Doctor", "1234567890123456789"), { code: "identity_collision" });
});

test("a transaction failure after session insertion sends no cookie and rolls the row back", options, async t => {
  const { store, id } = await fixture(t);
  const transaction = store.database.transaction.bind(store.database);
  store.database.transaction = (operation, options) => transaction(async client => {
    await operation(client);
    throw new Error("simulated commit failure");
  }, options);
  const res = response();
  await assert.rejects(store.createExistingEvimedSession(id, "Doctor", "1234567890123456789", request(), res, undefined, undefined), /simulated commit failure/);
  assert.equal(res.cookie, undefined);
  assert.equal((await store.database.query("SELECT count(*)::int AS count FROM evimed_control.auth_sessions WHERE user_id=$1", [id])).rows[0].count, 0);
});

test("directory verification still refuses a symlink before issuing a session", { ...options, skip: options.skip || process.platform === "win32" && "POSIX symlink test" }, async t => {
  const { store, id, dataDir } = await fixture(t);
  const outside = await mkdtemp(path.join(tmpdir(), "evimed-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const userRoot = path.join(dataDir, "users", id);
  await rm(userRoot, { recursive: true });
  await symlink(outside, userRoot, "dir");
  const res = response();
  await assert.rejects(store.createExistingEvimedSession(id, "Doctor", "1234567890123456789", request(), res, undefined, undefined));
  assert.equal(res.cookie, undefined);
  assert.equal((await store.database.query("SELECT count(*)::int AS count FROM evimed_control.auth_sessions WHERE user_id=$1", [id])).rows[0].count, 0);
});
