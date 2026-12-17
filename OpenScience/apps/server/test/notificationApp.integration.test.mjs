import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../src/server.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";

test("the real app exposes an account-scoped inbox decision journey", {
  skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured",
}, async () => {
  const dataDir = await mkdtemp(path.join("/tmp", "evimed-inbox-app-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local",
    bootstrapUser: "", bootstrapPassword: "", stateStore: "postgres", requireSharedStateStore: true,
    databaseUrl });
  const username = `inbox${randomUUID().slice(0, 8)}`;
  let user;
  let listening = false;
  try {
    user = await app.store.createUser(username, "test-only-inbox-password", "Inbox fixture");
    const item = await app.notificationService.create(user.id, { noticeType: "review", title: "Review evidence",
      body: "Choose whether to keep this candidate.", actions: [{ id: "adopt", label: "Adopt" }] });
    const address = await app.listen(0, "127.0.0.1");
    listening = true;
    const base = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password: "test-only-inbox-password" }) });
    const auth = await login.json();
    const headers = { "content-type": "application/json", cookie: login.headers.get("set-cookie").split(";")[0],
      "x-open-science-csrf": auth.data.csrfToken };
    const inbox = await fetch(`${base}/api/inbox?unresolved=true`, { headers });
    assert.equal(inbox.status, 200);
    assert.deepEqual((await inbox.json()).data.items.map((entry) => entry.id), [item.id]);
    const resolved = await fetch(`${base}/api/inbox/${item.id}/resolve`, { method: "POST", headers,
      body: JSON.stringify({ actionId: "adopt", expectedRevision: item.revision }) });
    assert.equal(resolved.status, 200);
    assert.equal((await resolved.json()).data.resolution.actionId, "adopt");
    // C1: the bell's two integers, the list's total, and read-all.
    await app.notificationService.create(user.id, { noticeType: "notify", title: "研究已交付，待你复核",
      body: "已交付。1 项自证未通过，其中 1 项涉及临床安全。", severity: "safety", actions: [{ id: "open", label: "打开对话" }] });
    const count = await fetch(`${base}/api/inbox/unread-count`, { headers });
    assert.equal(count.status, 200);
    assert.deepEqual((await count.json()).data, { unreadTotal: 1, safetyUnread: 1 });
    const page = await (await fetch(`${base}/api/inbox?unread=true&limit=1`, { headers })).json();
    assert.equal(page.data.unreadTotal, 1);
    assert.equal(page.data.items[0].severity, "safety");
    const named = await (await fetch(`${base}/api/inbox?unread=true&severity=safety`, { headers })).json();
    assert.deepEqual([named.data.items.length, named.data.unreadTotal], [1, 1]);
    assert.equal((await fetch(`${base}/api/inbox?severity=urgent`, { headers })).status, 400);
    assert.equal((await fetch(`${base}/api/inbox/read-all`, { method: "POST", headers, body: JSON.stringify({ everything: true }) })).status, 400);
    const cleared = await fetch(`${base}/api/inbox/read-all`, { method: "POST", headers, body: "{}" });
    // A sweep leaves the clinical-safety finding unread, and says so.
    assert.deepEqual((await cleared.json()).data, { updated: 0, safetyKept: 1 });
    assert.deepEqual((await (await fetch(`${base}/api/inbox/unread-count`, { headers })).json()).data, { unreadTotal: 1, safetyUnread: 1 });
    assert.equal((await fetch(`${base}/api/inbox`)).status, 401);
  } finally {
    if (user) await app.store.database.query("DELETE FROM evimed_control.users WHERE id=$1", [user.id]);
    if (listening) await app.close();
    else await app.store.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
