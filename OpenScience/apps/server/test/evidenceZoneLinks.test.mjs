import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { EvidenceZoneLinks, EVIDENCE_ZONE_LINKS_DOCUMENT } from "../src/evidenceZoneLinks.mjs";
import { createEvidenceZoneLinkRoutes } from "../src/evidenceZoneLinkRoutes.mjs";
import { HttpError } from "../src/security.mjs";

const alice = { id: "alice" }, bob = { id: "bob" };
const noop = async () => {};

function fixture() {
  const records = new Map(), visibility = new Map([["ez_first", null], ["ez_second", null], ["ez_private", "alice"]]);
  const state = { credential: "synthetic-account-token", unavailable: false, info: null, reads: 0, afterInfo: noop, titles: new Map(), writes: 0 };
  const documents = {
    async get(userId, kind, id) { return structuredClone(records.get(`${userId}:${kind}:${id}`) ?? null); },
    async put(userId, kind, id, payload, { expectedRevision }) {
      const key = `${userId}:${kind}:${id}`;
      if ((records.get(key)?.revision ?? 0) !== expectedRevision) throw new HttpError(409, "product_revision_conflict", "Changed.");
      const record = { payload: structuredClone(payload), revision: expectedRevision + 1 };
      records.set(key, record); state.writes += 1; return record;
    },
  };
  const zones = { async resolveZone(user, ref) {
    const id = ref === "first-slug" ? "ez_first" : ref;
    if (!visibility.has(id) || (visibility.get(id) && visibility.get(id) !== user.id)) return null;
    return { id, title: state.titles.get(id) ?? id };
  } };
  const external = {
    account: {
      async session(req) {
        if (state.unavailable || !state.credential) throw new HttpError(403, "evimed_search_login_required", "Login required.");
        return { userId: req.userId, binding: req.userId, credential: state.credential };
      },
      async confirmSession(req, _res, expected) {
        if (expected.credential !== state.credential || expected.userId !== req.userId) throw new HttpError(403, "evimed_search_credential_expired", "Changed.");
      },
    },
    async execute(_req, _res, operation, body) {
      assert.equal(operation, "info"); state.reads += 1;
      await state.afterInfo();
      return state.info ?? { id: body.id, title: `Provider ${body.id}`, token: state.credential, privateContent: "Not persisted" };
    },
  };
  const service = new EvidenceZoneLinks({ documents, zones, external, now: () => new Date("2026-11-04T08:00:00Z") });
  const put = (user, zone, topic, guard = noop) => service.put(user, zone, topic, { req: { userId: user.id }, res: {}, guard });
  return { service, documents, state, records, visibility, zones, put };
}

test("links persist only bounded association fields, use canonical ids, and survive account token expiry", async () => {
  const { put, service, records, state } = fixture();
  const link = await put(alice, "first-slug", "926");
  assert.deepEqual(link, { zoneId: "ez_first", zoneTitle: "ez_first", topicId: "926", topicTitle: "Provider 926", updatedAt: "2026-11-04T08:00:00.000Z" });
  assert.deepEqual([...records.keys()], [`alice:preferences:${EVIDENCE_ZONE_LINKS_DOCUMENT}`]);
  assert.equal(JSON.stringify([...records.values()]).includes("synthetic-account-token"), false);
  assert.equal(JSON.stringify([...records.values()]).includes("privateContent"), false);
  state.unavailable = true; state.credential = "";
  state.titles.set("ez_first", "Renamed native topic");
  assert.equal((await service.get(alice, "first-slug", noop)).zoneTitle, "Renamed native topic");
  assert.equal((await service.list(alice, noop)).length, 1);
  assert.equal(state.reads, 1, "reading associations does not call the account provider");
  await service.remove(alice, "ez_first", noop);
  assert.equal(await service.get(alice, "ez_first", noop), null);
});

test("readers cannot see or delete another reader's links and may link the same external topic independently", async () => {
  const { put, service } = fixture();
  await put(alice, "ez_first", "926");
  assert.deepEqual(await service.list(bob, noop), []);
  assert.equal(await service.get(bob, "ez_first", noop), null);
  await service.remove(bob, "ez_first", noop);
  assert.equal((await service.get(alice, "ez_first", noop)).topicId, "926");
  await put(bob, "ez_second", "926");
  assert.equal((await service.list(bob, noop))[0].zoneId, "ez_second");
});

test("native visibility applies before provider access, hides deleted/private links and rejects legacy ids", async () => {
  const { put, service, visibility, state } = fixture();
  for (const ref of ["ez_private", "ez_legacy", "ez_missing"]) {
    await assert.rejects(put(bob, ref, "926"), { status: 404 });
    await assert.rejects(service.get(bob, ref, noop), { status: 404 });
    await assert.rejects(service.remove(bob, ref, noop), { status: 404 });
  }
  assert.equal(state.reads, 0);
  await put(alice, "ez_first", "926");
  await put(alice, "ez_second", "927");
  visibility.set("ez_first", "bob");
  assert.deepEqual((await service.list(alice, noop)).map(link => link.zoneId), ["ez_second"]);
  await assert.rejects(service.get(alice, "ez_first", noop), { status: 404 });
  visibility.delete("ez_second");
  assert.deepEqual(await service.list(alice, noop), []);
});

test("concurrent links to one external topic have one winner; unrelated concurrent links preserve both", async () => {
  const { put, service } = fixture();
  const outcomes = await Promise.allSettled([put(alice, "ez_first", "926"), put(alice, "ez_second", "926")]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  const refused = outcomes.find(result => result.status === "rejected");
  assert.equal(refused.reason.code, "evidence_zone_link_conflict");
  const winner = (await service.list(alice, noop))[0].zoneId;
  await service.remove(alice, winner, noop);
  await Promise.all([put(alice, "ez_first", "927"), put(alice, "ez_second", "928")]);
  assert.deepEqual((await service.list(alice, noop)).map(link => link.topicId).sort(), ["927", "928"]);
  await put(alice, "ez_first", "929");
  assert.equal((await service.list(alice, noop)).length, 2, "replacing a link does not duplicate the native topic");
});

test("an inaccessible old native topic does not permanently reserve its external topic", async () => {
  const { put, service, visibility } = fixture();
  await put(alice, "ez_first", "926");
  await assert.rejects(put(alice, "ez_second", "926"), { status: 409, code: "evidence_zone_link_conflict" });
  visibility.set("ez_first", "bob");
  await put(alice, "ez_second", "926");
  visibility.set("ez_first", null);
  assert.equal(await service.get(alice, "ez_first", noop), null);
  assert.equal((await service.get(alice, "ez_second", noop)).topicId, "926");
});

test("provider denial, unexpected info, revocation and visibility changes leave the existing link untouched", async () => {
  const { put, service, state, visibility } = fixture();
  await put(alice, "ez_first", "926");
  for (const invalid of [{ id: "wrong", title: "Wrong" }, { id: "927", title: " " }, [], { id: "927", title: "x".repeat(1001) }]) {
    state.info = invalid;
    await assert.rejects(put(alice, "ez_first", "927"), { code: "evimed_evidence_zone_invalid_response" });
  }
  state.info = null;
  state.afterInfo = async () => { state.credential = "changed"; };
  await assert.rejects(put(alice, "ez_first", "927"), { code: "evimed_search_credential_expired" });
  state.afterInfo = async () => { visibility.set("ez_first", "bob"); };
  await assert.rejects(put(alice, "ez_first", "927"), { status: 404 });
  visibility.set("ez_first", null);
  state.afterInfo = noop;
  state.unavailable = true;
  await assert.rejects(put(alice, "ez_first", "927"), { code: "evimed_search_login_required" });
  assert.equal((await service.get(alice, "ez_first", noop)).topicId, "926");
  assert.equal(state.writes, 1);
});

test("a mismatched provider session or a revoked platform session cannot write a link", async () => {
  const { service, state, put } = fixture();
  await assert.rejects(service.put(alice, "ez_first", "926", { req: { userId: "bob" }, res: {}, guard: noop }), { status: 401 });
  let calls = 0;
  await assert.rejects(put(alice, "ez_first", "926", async () => { if (++calls > 1) throw new HttpError(401, "unauthorized", "Revoked."); }), { status: 401 });
  assert.equal(state.writes, 0);
});

function request(method, url, body) {
  return Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url, headers: { "content-type": "application/json" } });
}
function response() {
  return { status: 0, headers: {}, body: "", setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); }, end(body) { this.body = String(body); }, json() { return JSON.parse(this.body); } };
}
function routeFixture() {
  const fixtureValue = fixture();
  const session = { user: alice, session: { csrfToken: "synthetic-csrf" } };
  const state = { allowed: true, auth: true, csrf: true, checks: 0 };
  const store = {
    async ensureSessionUser(req, _res, options) { assert.equal(options.allowDevAuth, false); if (!state.auth) throw new HttpError(401, "unauthorized", "Sign in."); req.userId = session.user.id; return structuredClone(session); },
    async assertCsrf() { state.checks += 1; if (!state.csrf) throw new HttpError(403, "csrf_invalid", "Missing CSRF."); },
  };
  const options = { store, service: fixtureValue.service, allows: () => state.allowed, maxJsonBytes: 10_000 };
  return { ...fixtureValue, options, state, routes: createEvidenceZoneLinkRoutes(options) };
}

test("HTTP routes keep the exact data envelope, use private no-store, accept aliases and delete idempotently", async () => {
  const { routes, state } = routeFixture();
  const call = async (method, suffix = "", body) => { const res = response(); assert.equal(await routes(request(method, `/api/evidence-zone-links${suffix}`, body), res), true); assert.equal(res.headers["Cache-Control"], "private, no-store"); return res.json().data; };
  assert.deepEqual(await call("GET"), { links: [] });
  assert.deepEqual(await call("GET", "/ez_first"), { link: null });
  assert.equal((await call("PUT", "/first-slug", { topicId: "926" })).link.zoneId, "ez_first");
  assert.equal((await call("GET")).links.length, 1);
  assert.deepEqual(await call("DELETE", "/ez_first"), { link: null });
  assert.deepEqual(await call("DELETE", "/ez_first"), { link: null });
  assert.equal(state.checks, 6);
  assert.equal(await routes(request("GET", "/api/evidence-zone-links-other"), response()), false);
});

test("HTTP routes enforce feature, session, audience, CSRF, bounded input and owned parameter names", async () => {
  const { routes, state, options } = routeFixture();
  state.auth = false;
  await assert.rejects(routes(request("GET", "/api/evidence-zone-links"), response()), { status: 401 });
  state.auth = true; state.allowed = false;
  await assert.rejects(routes(request("GET", "/api/evidence-zone-links"), response()), { code: "frontier_not_enabled" });
  state.allowed = true; state.csrf = false;
  await assert.rejects(routes(request("PUT", "/api/evidence-zone-links/ez_first", { topicId: "926" }), response()), { status: 403 });
  state.csrf = true;
  const disabled = createEvidenceZoneLinkRoutes({ ...options, service: null });
  await assert.rejects(disabled(request("GET", "/api/evidence-zone-links"), response()), { code: "frontier_not_enabled" });
  for (const path of ["/ez_first?userId=bob", "/ez_first/extra", "/%ZZ", "/%2F", "/"]) await assert.rejects(routes(request("GET", `/api/evidence-zone-links${path}`), response()), { status: 400 });
  for (const body of [{}, { topicId: "926", userId: "bob" }, { topicId: "926", title: "Spoofed" }, [], { topicId: "x".repeat(5000) }]) {
    await assert.rejects(routes(request("PUT", "/api/evidence-zone-links/ez_first", body), response()), error => error.status === 400 || error.status === 413);
  }
  await assert.rejects(routes(request("PUT", "/api/evidence-zone-links", { topicId: "926" }), response()), { status: 405 });
  await assert.rejects(routes(request("POST", "/api/evidence-zone-links/ez_first", {}), response()), { status: 405 });
});
