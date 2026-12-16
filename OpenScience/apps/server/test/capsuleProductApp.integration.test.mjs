import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../src/server.mjs";
import { issueEviMedWorkloadToken } from "../src/runtimeManager.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(url.hostname));
  assert.match(url.pathname, /evimed_test/);
}

test("the actual app makes the person's one capsule on first use, lists what is written into it, and the runtime recalls and notes through it", {
  skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured",
}, async () => {
  const dataDir = await mkdtemp(path.join("/tmp", "evimed-capsule-app-"));
  const secret = randomBytes(32).toString("hex");
  const app = createWebApiApp({ evimedWorkloadSigningSecret: secret, dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local",
    bootstrapUser: "", bootstrapPassword: "", stateStore: "postgres", requireSharedStateStore: true, databaseUrl });
  const username = `capsule${randomUUID().slice(0, 8)}`;
  let user;
  try {
    user = await app.store.createUser(username, "test-only-capsule-password", "Capsule fixture");
    const address = await app.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password: "test-only-capsule-password" }) });
    assert.equal(login.status, 200);
    const auth = await login.json();
    const headers = { "content-type": "application/json", cookie: login.headers.get("set-cookie").split(";")[0], "x-open-science-csrf": auth.data.csrfToken };
    // The capsule is made when the person first needs it, and is the same one every time after.
    const create = await fetch(`${base}/api/capsules/mine`, { method: "POST", headers, body: "{}" });
    assert.equal(create.status, 200);
    const capsule = (await create.json()).data;
    assert.equal((await (await fetch(`${base}/api/capsules/mine`, { method: "POST", headers, body: "{}" })).json()).data.id, capsule.id);
    // What the person wrote into it (no page writes an entry by hand now; a statement reaches it as a note), listed with their own words.
    await app.capsuleService.addEntry(user.id, capsule.id, { factKind: "method_preference", layer: "methods", content: "Preserve confidence intervals.",
      origin: "explicit", provenance: [{ type: "user", id: user.id }] });
    const listed = (await (await fetch(`${base}/api/capsules/mine`, { headers })).json()).data;
    assert.equal(listed.capsule.id, capsule.id);
    assert.deepEqual(listed.entries.map((entry) => entry.payload.content), ["Preserve confidence intervals."]);
    const recalled = await app.capsuleService.recall(user.id, { query: "confidence" });
    assert.equal(recalled.items.length, 1);
    assert.equal(recalled.items[0].contextOnly, true);
    const project = await app.store.defaultProject(await app.store.userById(user.id));
    const token = issueEviMedWorkloadToken({ secret, userId: user.id, projectId: project.id });
    const workloadTokenFile = path.join(dataDir, "test-workload.token");
    await writeFile(workloadTokenFile, token, { mode: 0o600 });
    app.runtimeManager.runtimes.set(app.runtimeManager.key(project), { workloadTokenFile });
    try {
      const runtimeHeaders = { "content-type": "application/json", authorization: `Bearer ${token}` };
      const recalledByRuntime = await fetch(`${base}/internal/capsules/v1/recall`, { method: "POST", headers: runtimeHeaders, body: JSON.stringify({ query: "confidence" }) });
      assert.equal(recalledByRuntime.status, 200);
      assert.equal((await recalledByRuntime.json()).items[0].capsuleId, capsule.id);
      const note = await fetch(`${base}/internal/capsules/v1/note`, { method: "POST", headers: runtimeHeaders,
        body: JSON.stringify({ factKind: "preference", content: "Preserve study assumptions.", origin: "explicit" }) });
      assert.equal(note.status, 200);
      // In force at once, as the assistant's note (owner ruling 2026-09-19).
      const noted = await note.json();
      assert.equal(noted.entry.payload.status, "approved");
      assert.equal(noted.entry.payload.origin, "inferred");
      assert.equal(noted.reviewRequired, false);
    } finally { app.runtimeManager.runtimes.clear(); }
    assert.equal((await fetch(`${base}/api/capsules/mine`)).status, 401);
  } finally {
    if (user) await app.store.database.query("DELETE FROM evimed_control.users WHERE id=$1", [user.id]);
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the actual app takes the capsule store's limits from its configuration: the snapshot cap of an account and the password gate (review C4e)", {
  skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured",
}, async () => {
  const container = await import("../src/capsuleContainer.mjs");
  const { KDF_GATE_DEFAULTS } = await import("../src/capsuleKdfGate.mjs");
  const dataDir = await mkdtemp(path.join("/tmp", "evimed-capsule-limits-"));
  const app = createWebApiApp({ evimedWorkloadSigningSecret: randomBytes(32).toString("hex"), dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local",
    bootstrapUser: "", bootstrapPassword: "", stateStore: "postgres", requireSharedStateStore: true, databaseUrl,
    capsuleMaxLiveSnapshots: 1, capsuleKdfConcurrency: 2, capsuleKdfMaxWaiting: 3, capsuleKdfMaxWaitMs: 1234 });
  const username = `limits${randomUUID().slice(0, 8)}`;
  let user;
  try {
    user = await app.store.createUser(username, "test-only-limits-password", "Limits fixture");
    const address = await app.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password: "test-only-limits-password" }) });
    assert.equal(login.status, 200);
    const auth = await login.json();
    const headers = { "content-type": "application/json", cookie: login.headers.get("set-cookie").split(";")[0], "x-open-science-csrf": auth.data.csrfToken };
    const capsule = (await (await fetch(`${base}/api/capsules/mine`, { method: "POST", headers, body: "{}" })).json()).data;
    await app.capsuleService.addEntry(user.id, capsule.id, { factKind: "method_preference", layer: "methods", content: "Preserve confidence intervals.",
      origin: "explicit", provenance: [{ type: "user", id: user.id }] });
    const exportOnce = () => fetch(`${base}/api/capsules/${capsule.id}/exports`, { method: "POST", headers, body: JSON.stringify({ password: "test-only-export-password" }) });
    assert.equal((await exportOnce()).status, 201, "the first live snapshot is within the cap the configuration set");
    const refused = await exportOnce();
    assert.equal(refused.status, 409, "the second is past a cap of one — the shipped 300 would have taken it");
    assert.equal((await refused.json()).code, "capsule_snapshots_limit");
    // Revoking one makes room again, as it always did.
    const live = (await (await fetch(`${base}/api/capsules/${capsule.id}/exports`, { headers })).json()).data.items[0];
    assert.equal((await fetch(`${base}/api/capsules/${capsule.id}/exports/${live.id}`, { method: "DELETE", headers, body: JSON.stringify({ expectedRevision: live.revision }) })).status, 200);
    assert.equal((await exportOnce()).status, 201);
    assert.deepEqual(container.passwordKdfGateLimits(), { concurrency: 2, maxWaiting: 3, maxWaitMs: 1234 }, "and the password gate runs on the configured limits");
  } finally {
    container.configurePasswordKdfGate?.(KDF_GATE_DEFAULTS);
    if (user) await app.store.database.query("DELETE FROM evimed_control.users WHERE id=$1", [user.id]);
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the actual app puts the platform's starter packs on an ordinary account's shelf, apart from the eight in force, and the person can switch one off", {
  skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured",
}, async () => {
  const dataDir = await mkdtemp(path.join("/tmp", "evimed-official-app-"));
  const packs = path.join(dataDir, "official");
  await mkdir(path.join(packs, "daily"), { recursive: true });
  await writeFile(path.join(packs, "daily", "pack.json"), JSON.stringify({ title: "日常文稿", summary: "日常文稿的写法。" }));
  await writeFile(path.join(packs, "daily", "weekly.md"), "---\nscope: conversation\nwhenToUse: 写周报时。\n---\n# 周报：事实只用你给的\n\n没给的栏留空。\n");
  const app = createWebApiApp({ evimedWorkloadSigningSecret: randomBytes(32).toString("hex"), dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local",
    bootstrapUser: "", bootstrapPassword: "", stateStore: "postgres", requireSharedStateStore: true, databaseUrl, officialPacksDir: packs });
  const username = `official${randomUUID().slice(0, 8)}`;
  let user;
  try {
    user = await app.store.createUser(username, "test-only-official-password", "Official fixture");
    const address = await app.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    // Published at start; asking again is the same answer.
    assert.ok((await app.officialPacks.publishAll()).every((result) => ["published", "unchanged"].includes(result.state)));
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password: "test-only-official-password" }) });
    const auth = await login.json();
    const headers = { "content-type": "application/json", cookie: login.headers.get("set-cookie").split(";")[0], "x-open-science-csrf": auth.data.csrfToken };
    const shelf = (await (await fetch(`${base}/api/capsules/received`, { headers })).json()).data;
    const daily = shelf.find((pack) => pack.official?.packId === "daily");
    assert.ok(daily, "the account's first read of its shelf brings the pack");
    assert.equal(daily.enabled, true);
    assert.equal(daily.card.author, "EviMed 证据中心");
    assert.equal(JSON.stringify(shelf).includes("evimed-evidence-center"), false, "the publisher's account id is nobody's to read");
    assert.deepEqual((await app.capsuleService.active(user.id)).items, [], "a starter pack is not one of the eight in force");
    assert.equal((await fetch(`${base}/api/capsules/${encodeURIComponent(daily.id)}/disable`, { method: "POST", headers, body: "{}" })).status, 200);
    assert.equal((await (await fetch(`${base}/api/capsules/received`, { headers })).json()).data.find((pack) => pack.id === daily.id).enabled, false);
    assert.equal((await fetch(`${base}/api/capsules/${encodeURIComponent(daily.id)}/enable`, { method: "POST", headers, body: "{}" })).status, 200);
    assert.equal((await (await fetch(`${base}/api/capsules/received`, { headers })).json()).data.find((pack) => pack.id === daily.id).enabled, true);
  } finally {
    if (user) await app.store.database.query("DELETE FROM evimed_control.users WHERE id=$1", [user.id]);
    await app.store.database.query("DELETE FROM evimed_product.documents WHERE user_id='evimed-evidence-center' AND kind='preferences' AND payload->>'recordType' IN ('official-pack','official-method','capsule-snapshot')");
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
