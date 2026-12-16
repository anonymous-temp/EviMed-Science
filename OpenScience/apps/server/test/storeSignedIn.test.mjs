import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { InMemoryStore } from "../src/store.mjs";
import { MEMORY_IMPORT_INVITATION } from "../src/notificationService.mjs";

// 2026-11-30, cold start: a sign-in is told to the composition root (`store.onSignedIn`), which sends a new account's inbox the one memory
// invitation. Whatever the listener does, the sign-in stands.

function response() {
  /** @type {Record<string, unknown>} */
  const headers = {};
  return { headers, setHeader(name, value) { headers[name.toLowerCase()] = value; }, getHeader(name) { return headers[name.toLowerCase()]; } };
}

test("a sign-in is told to the listener once, after the session exists, and a failing listener never fails it", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-store-signed-in-"));
  try {
    const store = new InMemoryStore({
      dataDir, usersFile: path.join(dataDir, "users.json"), sessionsFile: path.join(dataDir, ".openscience", "sessions.json"),
      sessionCookieName: "open_science_session", sessionTtlMs: 60_000,
    });
    await store.createUser("reader-a", "secret123");
    const user = await store.userById("reader-a");
    /** @type {string[]} */
    const told = [];
    store.onSignedIn = async (/** @type {any} */ who) => { told.push(who.id); };
    const res = response();
    const session = await store.createSession(user, { headers: {}, socket: {} }, res);
    assert.equal(session.userId, "reader-a");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(told, ["reader-a"]);
    assert.ok(res.getHeader("set-cookie"), "the cookie was written before the listener heard of it");

    store.onSignedIn = async () => { throw new Error("inbox down"); };
    assert.equal((await store.createSession(user, { headers: {}, socket: {} }, response())).userId, "reader-a", "a refused listener is not the sign-in's failure");
    store.onSignedIn = () => { throw new Error("thrown at once"); };
    assert.equal((await store.createSession(user, { headers: {}, socket: {} }, response())).userId, "reader-a");
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the memory invitation is a plain notice that opens the import and is sent once per account", () => {
  assert.equal(MEMORY_IMPORT_INVITATION.noticeType, "notify");
  assert.equal(MEMORY_IMPORT_INVITATION.severity, "info");
  assert.equal(MEMORY_IMPORT_INVITATION.idempotencyKey, "memory-import-invitation", "one key, so a second sign-in finds the same item");
  assert.deepEqual(MEMORY_IMPORT_INVITATION.source, { type: "memory", id: "import" });
  assert.deepEqual(MEMORY_IMPORT_INVITATION.actions.map((action) => action.id), ["open"]);
  assert.ok(MEMORY_IMPORT_INVITATION.title.length <= 150 && MEMORY_IMPORT_INVITATION.body.length <= 8000);
});
