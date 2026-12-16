import assert from "node:assert/strict";
import { before, after, beforeEach, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { ProductDocuments } from "../src/productStore.mjs";
import { migrateProductStore } from "../src/productPersistence.mjs";
import { migrateFrontier } from "../src/frontierPersistence.mjs";
import { createEvidenceZoneReads } from "../src/evidenceZoneReads.mjs";
import { EvidenceZoneLinks, EVIDENCE_ZONE_LINKS_DOCUMENT } from "../src/evidenceZoneLinks.mjs";
import { createWebApiApp } from "../src/server.mjs";
import { HttpError } from "../src/security.mjs";
import { createGeoTestDatabase } from "./helpers/geoTestDatabase.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL;
const options = { skip: !url && "local test PostgreSQL required" };
const alice = { id: "link-alice" }, bob = { id: "link-bob" };
const guard = async () => {};
let isolated, db, documents, zones, service;
const state = { expired: false, calls: 0 };
const external = {
  account: {
    async session(req) { if (state.expired) throw new HttpError(403, "evimed_search_credential_expired", "Expired."); return { userId: req.userId }; },
    async confirmSession() { if (state.expired) throw new HttpError(403, "evimed_search_credential_expired", "Expired."); },
  },
  async execute(_req, _res, operation, body) { assert.equal(operation, "info"); state.calls += 1; return { id: body.id, title: `Topic ${body.id}`, token: "synthetic-secret-never-saved" }; },
};
const compose = () => new EvidenceZoneLinks({ documents: new ProductDocuments(db), zones, external });
const put = (user, ref, topicId, target = service) => target.put(user, ref, topicId, { req: { userId: user.id }, res: {}, guard });

before(async () => {
  if (!url) return;
  isolated = await createGeoTestDatabase(url, "zone_links");
  db = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 6, databaseConnectionTimeoutMs: 2000 });
  await migrateProductStore(db);
  await migrateFrontier(db, { dimension: 1024 });
  await db.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES ('link-alice','Link Alice','development'),('link-bob','Link Bob','development')");
  for (const [id, stateValue, lifecycle, slug] of [["ez_link_a", "published", "active", "link-a"], ["ez_link_b", "published", "active", "link-b"], ["ez_link_private", "draft", "active", null], ["ez_link_legacy", "published", "none", null]]) {
    await db.query(`INSERT INTO evimed_frontier.evidence_zones (id,user_id,title,state,kind,slug,lifecycle,definition,definition_version)
      VALUES ($1,$2,$1,$3,'user',$4,$5,$6::jsonb,1)`, [id, alice.id, stateValue, slug, lifecycle, lifecycle === "none" ? null : { type: "policy", keywords: [{ label: "Policy", terms: ["policy"] }] }]);
  }
  documents = new ProductDocuments(db);
  zones = createEvidenceZoneReads({ database: db, service: { hydrate: async () => new Map() }, config: {} });
  service = compose();
});
beforeEach(async () => {
  if (!db) return;
  state.expired = false; state.calls = 0;
  await db.query("DELETE FROM evimed_product.documents WHERE kind='preferences' AND id=$1", [EVIDENCE_ZONE_LINKS_DOCUMENT]);
  await db.query("UPDATE evimed_frontier.evidence_zones SET state='published' WHERE id IN ('ez_link_a','ez_link_b')");
});
after(async () => { await db?.close(); await isolated?.drop(); });

test("Postgres persistence survives composition and isolates readers; external authorization is not required to read or unlink", options, async () => {
  await put(alice, "link-a", "926");
  const restarted = compose();
  assert.equal((await restarted.get(alice, "ez_link_a", guard)).topicId, "926");
  assert.deepEqual(await restarted.list(bob, guard), []);
  await put(bob, "ez_link_b", "926", restarted);
  state.expired = true;
  assert.equal((await restarted.list(alice, guard)).length, 1);
  assert.equal((await restarted.get(alice, "link-a", guard)).topicId, "926");
  await assert.rejects(put(alice, "ez_link_b", "927"), { code: "evimed_search_credential_expired" });
  await restarted.remove(alice, "ez_link_a", guard);
  assert.equal(await restarted.get(alice, "ez_link_a", guard), null);
  assert.equal((await restarted.get(bob, "ez_link_b", guard)).topicId, "926");
  const payloads = (await db.query("SELECT payload FROM evimed_product.revisions WHERE kind='preferences' AND id=$1", [EVIDENCE_ZONE_LINKS_DOCUMENT])).rows;
  assert.equal(JSON.stringify(payloads).includes("synthetic-secret"), false);
  assert.ok(payloads.length >= 3, "association updates use the revision ledger");
  assert.equal(state.calls, 2);
});

test("Postgres CAS prevents duplicate provider topics across service instances and retains concurrent independent updates", options, async () => {
  const competing = compose();
  const outcomes = await Promise.allSettled([put(alice, "ez_link_a", "926"), put(alice, "ez_link_b", "926", competing)]);
  assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
  assert.equal(outcomes.find(outcome => outcome.status === "rejected").reason.code, "evidence_zone_link_conflict");
  const [winner] = await service.list(alice, guard);
  await service.remove(alice, winner.zoneId, guard);
  await Promise.all([put(alice, "ez_link_a", "927"), put(alice, "ez_link_b", "928", competing)]);
  assert.deepEqual((await service.list(alice, guard)).map(link => link.topicId).sort(), ["927", "928"]);
});

test("real native topic resolution rejects legacy and private topics, hides withdrawn access, and frees an inaccessible mapping", options, async () => {
  for (const id of ["ez_link_private", "ez_link_legacy"]) {
    await assert.rejects(put(bob, id, "926"), { status: 404 });
    await assert.rejects(service.get(bob, id, guard), { status: 404 });
  }
  assert.equal(state.calls, 0);
  await put(bob, "ez_link_a", "926");
  await db.query("UPDATE evimed_frontier.evidence_zones SET state='draft' WHERE id='ez_link_a'");
  assert.deepEqual(await service.list(bob, guard), []);
  await assert.rejects(service.get(bob, "ez_link_a", guard), { status: 404 });
  await put(bob, "ez_link_b", "926");
  assert.deepEqual((await documents.get(bob.id, "preferences", EVIDENCE_ZONE_LINKS_DOCUMENT)).payload.links.map(link => link.zoneId), ["ez_link_b"]);
});

test("the composed app exposes link reads for a signed-in reader without provider credentials and fences writes with CSRF", options, async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evidence-zone-links-app-"));
  const token = "synthetic-zone-link-account-token";
  const json = data => new Response(JSON.stringify({ code: 200, data }));
  const app = createWebApiApp({ dataDir, databaseUrl: isolated.url, stateStore: "postgres", requireSharedStateStore: true,
    port: 0, localAutoConfig: false, runtimeMode: "mock", authMode: "local", bootstrapUser: "", bootstrapPassword: "",
    frontierEnabled: true, frontierAudience: "all", operatorUsers: [], evidenceZonePlannerEnabled: false,
    evimedAuthEnabled: true, evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
    evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/v2/profile/info", evimedApiKey: "", evimedApiKeyFile: "",
    modelGatewaySigningSecret: "synthetic-zone-link-encryption-secret",
    evimedAccountFetch: async () => json({ token }),
    evimedIntrospectFetch: async () => json({ userId: "provider-link-reader", nickName: "Link Reader" }),
    evimedSearchFetch: async (target, init) => {
      assert.equal(new URL(target).pathname, "/api-evimed/news-api/evidenceWindowController/topic/info");
      assert.equal(new Headers(init.headers).get("token"), token);
      return json({ id: new URL(target).searchParams.get("id"), title: "Account evidence", token });
    },
    frontierEmbedder: { configured: false, modelKey: "none@1024", counters: {} } });
  try {
    await app.store.createUser("links-http-reader", "synthetic-zone-links-password", "Links Reader");
    const address = await app.listen(0, "127.0.0.1");
    await app.frontierWorker.close();
    const base = `http://127.0.0.1:${address.port}`;
    const endpoint = `${base}/api/evidence-zone-links`;
    assert.equal((await fetch(endpoint)).status, 401);
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "links-http-reader", password: "synthetic-zone-links-password" }) });
    assert.equal(login.status, 200);
    const signed = await login.json();
    const headers = { cookie: login.headers.getSetCookie().find(value => value.startsWith("os_session="))?.split(";")[0], "content-type": "application/json", "x-open-science-csrf": signed.data.csrfToken };
    const list = await fetch(endpoint, { headers });
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await list.json(), { data: { links: [] } });
    assert.deepEqual(await (await fetch(`${endpoint}/link-a`, { headers })).json(), { data: { link: null } });
    const denied = await fetch(`${endpoint}/ez_link_a`, { method: "PUT", headers: { cookie: headers.cookie, "content-type": "application/json" }, body: JSON.stringify({ topicId: "926" }) });
    assert.equal(denied.status, 403);
    const unavailable = await fetch(`${endpoint}/ez_link_a`, { method: "PUT", headers, body: JSON.stringify({ topicId: "926" }) });
    assert.equal(unavailable.status, 403);
    assert.equal((await unavailable.json()).code, "evimed_search_login_required");
    const removed = await fetch(`${endpoint}/ez_link_a`, { method: "DELETE", headers });
    assert.deepEqual(await removed.json(), { data: { link: null } });
    const accountLogin = await fetch(`${base}/api/auth/evimed/password-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "link-reader", password: "SyntheticPassword123" }) });
    assert.equal(accountLogin.status, 200);
    const accountSigned = await accountLogin.json();
    const accountHeaders = { cookie: accountLogin.headers.getSetCookie().find(value => value.startsWith("os_session="))?.split(";")[0], "content-type": "application/json", "x-open-science-csrf": accountSigned.data.csrfToken };
    const linked = await fetch(`${endpoint}/link-a`, { method: "PUT", headers: accountHeaders, body: JSON.stringify({ topicId: "926" }) });
    assert.equal(linked.status, 200);
    const linkedBody = await linked.json();
    assert.equal(linkedBody.data.link.zoneId, "ez_link_a");
    assert.equal(linkedBody.data.link.topicTitle, "Account evidence");
    assert.equal(JSON.stringify(linkedBody).includes(token), false);
    assert.deepEqual(await (await fetch(endpoint, { headers })).json(), { data: { links: [] } }, "the other platform account does not see the link");
    const conflict = await fetch(`${endpoint}/ez_link_b`, { method: "PUT", headers: accountHeaders, body: JSON.stringify({ topicId: "926" }) });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "evidence_zone_link_conflict");
    await app.store.clearEvimedSearchCredential({ headers: { cookie: accountHeaders.cookie } });
    const retained = await fetch(`${endpoint}/ez_link_a`, { headers: accountHeaders });
    assert.equal(retained.status, 200);
    assert.equal((await retained.json()).data.link.topicId, "926");
    const expired = await fetch(`${endpoint}/ez_link_b`, { method: "PUT", headers: accountHeaders, body: JSON.stringify({ topicId: "927" }) });
    assert.equal(expired.status, 403);
    assert.equal((await expired.json()).code, "evimed_search_login_required");
    assert.deepEqual(await (await fetch(`${endpoint}/ez_link_a`, { method: "DELETE", headers: accountHeaders })).json(), { data: { link: null } });
  } finally { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
