import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { createWebApiApp } from "../src/server.mjs";
import { createGeoTestDatabase } from "./helpers/geoTestDatabase.mjs";
import { authSessionPageOptions } from "../src/authSessionRecords.mjs";

const PASSWORD = "test-only-original-password";
const ROOT = "/api/account/sessions";
const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL;

async function fixture(t, mode) {
  const isolated = mode === "postgres" ? await createGeoTestDatabase(databaseUrl, "authsessions") : null;
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-auth-sessions-"));
  const apps = [];
  t.after(async () => {
    for (const app of apps.reverse()) await app.close();
    await isolated?.drop();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const start = async () => {
    const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local",
      bootstrapUser: "alice", bootstrapPassword: PASSWORD, stateStore: mode, evolutionEnabled: false,
      ...(isolated ? { databaseUrl: isolated.url, requireSharedStateStore: true } : {}) });
    apps.push(app);
    const address = await app.listen(0, "127.0.0.1");
    return { app, base: `http://127.0.0.1:${address.port}` };
  };
  const stop = async app => {
    await app.close();
    apps.splice(apps.indexOf(app), 1);
  };
  return { ...await start(), start, stop, dataDir };
}

async function login(base, username = "alice", password = PASSWORD) {
  const response = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }) });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return { Cookie: response.headers.get("set-cookie").split(";")[0], "X-Open-Science-CSRF": body.data.csrfToken };
}

async function list(base, headers, query = "") {
  const response = await fetch(`${base}${ROOT}${query}`, { headers });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return body.data;
}

function change(base, headers, suffix, method = "DELETE", body) {
  return fetch(`${base}${ROOT}/${suffix}`, { method, headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

for (const mode of ["file", "postgres"]) {
  const options = { skip: mode === "postgres" && !databaseUrl ? "local PostgreSQL required" : false };

  test(`${mode}: login sessions are private, survive restart and revoke only their owner`, options, async t => {
    const { app, base, start, stop } = await fixture(t, mode);
    const first = await login(base);
    const second = await login(base);
    await app.store.createUser("bob", PASSWORD, "Bob");
    const bob = await login(base, "bob");
    const alicePage = await list(base, first);
    assert.equal(alicePage.items.length, 2);
    assert.equal(alicePage.nextCursor, null);
    const own = alicePage.items.find(row => row.current);
    const other = alicePage.items.find(row => !row.current);
    assert.match(own.id, /^login_[a-f0-9]{64}$/);
    for (const row of alicePage.items) {
      assert.deepEqual(Object.keys(row).sort(), ["createdAt", "current", "expiresAt", "id"]);
      assert.ok(Date.parse(row.expiresAt) > Date.parse(row.createdAt));
    }
    const serialized = JSON.stringify(alicePage);
    for (const sensitive of [first.Cookie.split("=")[1], first["X-Open-Science-CSRF"], second["X-Open-Science-CSRF"], "id_hash", "userId"]) {
      assert.equal(serialized.includes(sensitive), false);
    }
    const storedHashes = mode === "file" ? [...app.store.sessions.keys()]
      : (await app.store.database.query("SELECT id_hash FROM evimed_control.auth_sessions")).rows.map(row => row.id_hash);
    for (const digest of storedHashes) assert.equal(serialized.includes(digest), false, "stored authentication digests stay private");
    const foreign = (await list(base, bob)).items[0];
    for (const id of [foreign.id, `login_${"0".repeat(64)}`]) {
      const denied = await change(base, first, id);
      assert.equal(denied.status, 404);
      assert.equal((await denied.json()).code, "auth_session_not_found");
    }
    assert.equal((await fetch(`${base}/api/me`, { headers: bob })).status, 200);
    const revoked = await change(base, first, other.id);
    assert.equal(revoked.status, 200);
    assert.deepEqual((await revoked.json()).data, { revoked: 1, current: false });
    assert.equal((await fetch(`${base}/api/me`, { headers: second })).status, 401);
    assert.equal((await fetch(`${base}/api/me`, { headers: first })).status, 200);
    if (mode === "file") await stop(app);
    const restarted = await start();
    assert.equal((await fetch(`${restarted.base}/api/me`, { headers: second })).status, 401);
    assert.equal((await fetch(`${restarted.base}/api/me`, { headers: first })).status, 200);
    assert.deepEqual((await list(restarted.base, first)).items.map(row => row.id), [own.id]);
    const self = await change(restarted.base, first, own.id);
    assert.equal(self.status, 200);
    assert.deepEqual((await self.json()).data, { revoked: 1, current: true });
    assert.match(self.headers.get("set-cookie"), /Max-Age=0/);
    assert.equal((await fetch(`${restarted.base}/api/me`, { headers: first })).status, 401);
    if (mode === "postgres") assert.equal((await fetch(`${base}/api/me`, { headers: first })).status, 401);
  });

  test(`${mode}: bulk sign-out keeps the caller, excludes expired sessions and is idempotent`, options, async t => {
    const { app, base } = await fixture(t, mode);
    const first = await login(base);
    const second = await login(base);
    const expired = await login(base);
    if (mode === "file") {
      for (const session of app.store.sessions.values()) {
        if (session.csrfToken === expired["X-Open-Science-CSRF"]) session.expiresAt = Date.now() - 1000;
      }
      await app.store.saveSessions();
    } else await app.store.database.query("UPDATE evimed_control.auth_sessions SET expires_at = now() - interval '1 second' WHERE csrf_token=$1", [expired["X-Open-Science-CSRF"]]);
    assert.equal((await list(base, first)).items.length, 2);
    const revoked = await change(base, first, "revoke-others", "POST", {});
    assert.equal(revoked.status, 200);
    assert.deepEqual((await revoked.json()).data, { revoked: 1, current: false });
    assert.equal(revoked.headers.has("set-cookie"), false);
    assert.equal((await fetch(`${base}/api/me`, { headers: second })).status, 401);
    assert.equal((await fetch(`${base}/api/me`, { headers: expired })).status, 401);
    assert.equal((await fetch(`${base}/api/me`, { headers: first })).status, 200);
    assert.deepEqual((await (await change(base, first, "revoke-others", "POST")).json()).data, { revoked: 0, current: false });
    const audit = await readFile(path.join(app.config.dataDir, ".openscience", "security.jsonl"), "utf8");
    assert.ok(audit.includes("auth.sessions.revoke_others"));
    const revocations = audit.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.action === "auth.sessions.revoke_others");
    assert.deepEqual(revocations.map(row => [row.revoked, row.current]), [[1, false], [0, false]]);
    for (const credential of [first.Cookie.split("=")[1], first["X-Open-Science-CSRF"], second["X-Open-Science-CSRF"]]) {
      assert.equal(audit.includes(credential), false);
    }
  });

  test(`${mode}: cursor pages handle timestamp ties and a revoked cursor without gaps or duplicates`, options, async t => {
    const { app, base } = await fixture(t, mode);
    const owner = await login(base);
    for (let i = 0; i < 4; i++) await login(base);
    const sameTime = Date.now() - 10_000;
    if (mode === "file") {
      for (const session of app.store.sessions.values()) session.createdAt = sameTime
        + (session.csrfToken === owner["X-Open-Science-CSRF"] ? 1000 : 0);
      await app.store.saveSessions();
    } else await app.store.database.query("UPDATE evimed_control.auth_sessions SET created_at=to_timestamp(($1::bigint + CASE WHEN csrf_token=$2 THEN 1000 ELSE 0 END) / 1000.0)",
      [sameTime, owner["X-Open-Science-CSRF"]]);
    const all = await list(base, owner);
    const first = await list(base, owner, "?limit=2");
    assert.equal(first.items.length, 2);
    assert.ok(first.nextCursor);
    assert.deepEqual(first.items, all.items.slice(0, 2));
    // A session deleted after reading it still makes a usable cursor.
    const cursorRow = first.items.at(-1);
    assert.equal(cursorRow.current, false);
    assert.equal((await change(base, owner, cursorRow.id)).status, 200);
    const ids = first.items.map(row => row.id);
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await list(base, owner, `?limit=2&cursor=${cursor}`);
      ids.push(...page.items.map(row => row.id));
      cursor = page.nextCursor;
    }
    assert.deepEqual(ids, all.items.map(row => row.id));
    assert.equal(new Set(ids).size, 5);
    for (const query of ["?limit=0", "?limit=101", "?limit=1&limit=2", "?cursor=", "?cursor=garbled", "?userId=bob"]) {
      const invalid = await fetch(`${base}${ROOT}${query}`, { headers: owner });
      assert.equal(invalid.status, 400, query);
      assert.equal((await invalid.json()).code, "auth_session_page_invalid");
    }
  });

  test(`${mode}: auth, CSRF, methods and payload validity guard revocation independently of a project`, options, async t => {
    const { base } = await fixture(t, mode);
    const owner = await login(base);
    const id = (await list(base, owner)).items[0].id;
    assert.equal((await fetch(`${base}${ROOT}`)).status, 401);
    for (const headers of [{ Cookie: owner.Cookie }, { ...owner, "X-Open-Science-CSRF": "test-only-wrong" }]) {
      const response = await change(base, headers, id);
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, "csrf_required");
    }
    for (const [method, suffix, expected] of [["POST", id, "DELETE"], ["DELETE", "revoke-others", "POST"]]) {
      const response = await change(base, owner, suffix, method);
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("allow"), expected);
    }
    for (const input of [{ userId: "bob" }, { current: true }]) {
      const response = await change(base, owner, "revoke-others", "POST", input);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, "auth_session_request_invalid");
    }
    assert.equal((await change(base, owner, id + "?userId=bob")).status, 400);
    assert.equal((await change(base, owner, "revoke-others", "POST", { extra: "x".repeat(2000) })).status, 413);
    assert.equal((await change(base, owner, "../not-a-session")).status, 404);
    const noProject = { ...owner, "X-Open-Science-Project": "deleted-project" };
    assert.equal((await list(base, noProject)).items.length, 1);
    assert.equal((await change(base, noProject, "revoke-others", "POST")).status, 200);
    assert.equal((await list(base, owner)).items.length, 1);
  });

  test(`${mode}: external identities manage their local sessions without a local password`, options, async t => {
    const { app, base } = await fixture(t, mode);
    for (const kind of ["oidc", "evimed"]) {
      const user = await app.store.upsertExternalUser(`${kind}-user`, "External researcher", kind);
      let cookie;
      const session = await app.store.createSession(user, { headers: {}, socket: {} }, {
        getHeader() {}, setHeader(_name, value) { cookie = String(value).split(";")[0]; },
      });
      const headers = { Cookie: cookie, "X-Open-Science-CSRF": session.csrfToken };
      const page = await list(base, headers);
      assert.equal(page.items.length, 1);
      assert.equal(page.items[0].current, true);
      assert.deepEqual((await (await change(base, headers, "revoke-others", "POST")).json()).data, { revoked: 0, current: false });
      assert.equal((await change(base, headers, page.items[0].id)).status, 200);
      assert.equal((await fetch(`${base}/api/me`, { headers })).status, 401);
    }
  });
}

test("PostgreSQL: simultaneous password changes cannot both accept a stale password", {
  skip: !databaseUrl ? "local PostgreSQL required" : false,
}, async t => {
  const { app, base } = await fixture(t, "postgres");
  const owner = await login(base);
  const choices = ["test-only-next-password-a", "test-only-next-password-b"];
  // Queue both operations behind one held user row. The old read-then-write
  // implementation reads the old password twice and queues two successful
  // UPDATEs; the fixed implementation queues the reads and rechecks the loser.
  const guard = new pg.Client({ connectionString: app.config.databaseUrl });
  await guard.connect();
  let pending;
  try {
    await guard.query("BEGIN");
    await guard.query("SELECT id FROM evimed_control.users WHERE id='alice' FOR UPDATE");
    pending = Promise.all(choices.map(newPassword => fetch(`${base}/api/auth/password`, {
      method: "POST", headers: { ...owner, "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: PASSWORD, newPassword }),
    })));
    let waiting = 0;
    const deadline = Date.now() + 10_000;
    while (waiting < 2 && Date.now() < deadline) {
      const result = await app.store.database.query(`SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%users%' AND query LIKE '%password_hash%'`);
      waiting = Number(result.rows[0].n);
      if (waiting < 2) await delay(50);
    }
    assert.equal(waiting, 2, "both competing changes must be queued before the user row is released");
  } finally {
    await guard.query("ROLLBACK");
    await guard.end();
  }
  const results = await pending;
  assert.deepEqual(results.map(row => row.status).sort(), [200, 401]);
  const winner = results.findIndex(row => row.status === 200);
  await login(base, "alice", choices[winner]);
  const loser = await results[1 - winner].json();
  assert.equal(loser.code, "invalid_credentials");
  await assert.rejects(app.store.changePassword("alice", PASSWORD, "test-only-stale-password"), { code: "invalid_credentials" });
  await assert.rejects(app.store.changePassword("alice", choices[winner], "short"), { code: "weak_password" });
  await login(base, "alice", choices[winner]);
  assert.equal((await fetch(`${base}/api/me`, { headers: owner })).status, 200, "changing a password keeps existing sign-ins by design");
});

test("cursor decoding refuses invalid data instead of passing unsafe timestamps into PostgreSQL", () => {
  for (const cursor of [[Number.MAX_SAFE_INTEGER, `login_${"a".repeat(64)}`], [253402300800000, `login_${"a".repeat(64)}`],
    [1, "not-a-reference"], [1, `login_${"a".repeat(64)}\n`], {}, [1], [1, `login_${"a".repeat(64)}`, "extra"]]) {
    const encoded = Buffer.from(JSON.stringify(cursor)).toString("base64url");
    assert.throws(() => authSessionPageOptions(new URL(`http://localhost/?cursor=${encoded}`)), { code: "auth_session_page_invalid" });
  }
});
