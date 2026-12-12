import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { EvidenceZoneCreation } from "../src/evidenceZoneCreation.mjs";
import { createEvidenceZoneCreationRoutes } from "../src/evidenceZoneCreationRoutes.mjs";
import { zoneIdFor } from "../src/evidenceZoneWrites.mjs";
import { HttpError } from "../src/security.mjs";

const user = { id: "alice" }, noop = async () => {};
const zone = { title: "心力衰竭", definition: { type: "drug-indication", keywords: [{ label: "心力衰竭", terms: ["heart failure"] }], excludeTerms: [], scope: "心力衰竭的新进展" }, published: false };
const publication = { title: zone.title, describe: "专区发布简介", type: 2, image: { name: "avatar.png", type: "image/png", base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]).toString("base64") } };
const input = () => structuredClone({ requestId: "create-request-1", zone, publication });

function fixture() {
  const records = new Map(), zones = new Map(), associations = new Map();
  const state = { createCalls: 0, nativeCalls: 0, linkCalls: 0, permission: 1, createError: null, linkError: null, createResult: { id: 321 },
    nativeErrorBefore: null, nativeErrorAfter: null, readError: null, failedStage: null,
    time: Date.parse("2026-11-09T06:00:00Z"), beforeCreate: noop, beforeNative: noop, beforePermission: noop };
  const documents = {
    async get(userId, kind, id) { return structuredClone(records.get(`${userId}:${kind}:${id}`) ?? null); },
    async put(userId, kind, id, payload, { expectedRevision }) {
      if (state.failedStage === payload.stage) throw new Error("Receipt storage unavailable");
      const key = `${userId}:${kind}:${id}`;
      if ((records.get(key)?.revision ?? 0) !== expectedRevision) throw new HttpError(409, "product_revision_conflict", "Changed.");
      const record = { payload: structuredClone(payload), revision: expectedRevision + 1 };
      records.set(key, record); return structuredClone(record);
    },
  };
  const writes = { async create(actor, body) {
    state.nativeCalls++; await state.beforeNative();
    if (state.nativeErrorBefore) throw state.nativeErrorBefore;
    const id = zoneIdFor(actor.id, body.requestId);
    if (!zones.has(id)) zones.set(id, { id, title: body.title, userId: actor.id, definition: body.definition, canEdit: true });
    if (state.nativeErrorAfter) throw state.nativeErrorAfter;
    return { zone: zones.get(id) };
  } };
  const reads = { async detail(actor, id) { if (state.readError) throw state.readError; const row = zones.get(id); return row?.userId === actor.id ? { zone: row } : null; } };
  const external = {
    account: { async session() { return { userId: user.id }; }, confirmSession: noop },
    async execute(_req, _res, operation) {
      if (operation === "create-permission") { await state.beforePermission(); return state.permission; }
      assert.equal(operation, "create"); state.createCalls++; await state.beforeCreate();
      if (state.createError) throw state.createError;
      return state.createResult;
    },
  };
  const links = {
    async get(actor, id) { return associations.get(`${actor.id}:${id}`) ?? null; },
    async put(actor, zoneId, topicId, { guard }) {
      state.linkCalls++; await guard();
      if (state.linkError) throw state.linkError;
      const link = { zoneId, topicId, zoneTitle: zone.title, topicTitle: publication.title, updatedAt: new Date(state.time).toISOString() };
      associations.set(`${actor.id}:${zoneId}`, link); return link;
    },
  };
  const deps = { documents, writes, reads, external, links, now: () => new Date(state.time) };
  const service = new EvidenceZoneCreation(deps), context = { req: {}, res: {}, guard: noop };
  return { service, deps, context, records, zones, state };
}

test("one create publishes and links; replay and restart retain exactly one provider call and no private form data", async () => {
  const f = fixture();
  const made = await f.service.create(user, input(), f.context);
  assert.equal(made.publication.state, "complete"); assert.equal(made.link.topicId, "321");
  assert.equal(made.zone.id, zoneIdFor(user.id, input().requestId));
  const restarted = new EvidenceZoneCreation(f.deps);
  assert.deepEqual(await restarted.create(user, input(), f.context), made);
  assert.deepEqual(await restarted.get(user, input().requestId, noop), made);
  assert.equal(f.state.createCalls, 1); assert.equal(f.zones.size, 1);
  const persisted = JSON.stringify([...f.records.values()]);
  for (const secret of [publication.image.base64, publication.describe, "avatar.png"]) assert.equal(persisted.includes(secret), false);
  assert.equal([...f.records.values()][0].payload.nativeDraft.definition.scope, zone.definition.scope);
});

test("private tracking needs no provider permission and cannot be changed to a publication under the same receipt", async () => {
  const f = fixture(); f.state.permission = 0;
  const body = { requestId: input().requestId, zone };
  assert.equal((await f.service.create(user, body, f.context)).publication.state, "skipped");
  assert.equal(f.state.createCalls, 0);
  await assert.rejects(f.service.create(user, input(), f.context), { code: "evidence_request_conflict" });
});

test("permission and invalid forms fail before creating native records", async () => {
  const f = fixture(); f.state.permission = 0;
  await assert.rejects(f.service.create(user, input(), f.context), { code: "evimed_evidence_zone_creation_forbidden" });
  assert.equal(f.records.size, 0); assert.equal(f.zones.size, 0);
  for (const bad of [{ ...input(), publication: { ...publication, title: "不同名称" } }, { ...input(), zone: { ...zone, definition: {} } }]) {
    await assert.rejects(f.service.create(user, bad, f.context), { status: 400 });
  }
  assert.equal(f.state.nativeCalls, 0);
});

test("concurrent requests serialize the unsafe publication with a durable CAS claim", async () => {
  const f = fixture();
  let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  f.state.beforeCreate = () => new Promise(resolve => { release = resolve; entered(); });
  const first = f.service.create(user, input(), f.context); await ready;
  const second = await new EvidenceZoneCreation(f.deps).create(user, input(), f.context);
  assert.equal(second.publication.state, "pending"); assert.equal(f.state.createCalls, 1);
  release(); assert.equal((await first).publication.state, "complete");
});

test("provider timeout or success without an id stays unknown and never republishes", async () => {
  for (const response of ["timeout", "no-id"]) {
    const f = fixture();
    if (response === "timeout") f.state.createError = new Error("Socket reset with sensitive provider detail");
    else f.state.createResult = { success: true };
    assert.equal((await f.service.create(user, input(), f.context)).publication.state, "unknown");
    assert.equal((await new EvidenceZoneCreation(f.deps).create(user, input(), f.context)).publication.state, "unknown");
    assert.equal((await f.service.resume(user, input().requestId, f.context)).publication.state, "unknown");
    assert.equal(f.state.createCalls, 1); assert.equal(f.zones.size, 1);
    assert.equal(JSON.stringify([...f.records.values()]).includes("sensitive"), false);
  }
});

test("an in-flight claim surviving restart becomes unknown, never eligible for republishing", async () => {
  const f = fixture(); let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  f.state.beforeCreate = () => new Promise(resolve => { release = resolve; entered(); });
  const running = f.service.create(user, input(), f.context); await ready;
  f.state.time += 91_000;
  assert.equal((await new EvidenceZoneCreation(f.deps).get(user, input().requestId, noop)).publication.state, "unknown");
  assert.equal((await f.service.create(user, input(), f.context)).publication.state, "unknown");
  assert.equal(f.state.createCalls, 1); release(); await running;
});

test("a known pre-write rejection can correct publication and reuse its existing native topic", async () => {
  const f = fixture(); f.state.createError = new HttpError(422, "evimed_evidence_zone_content_rejected", "Rejected.");
  assert.equal((await f.service.create(user, input(), f.context)).publication.state, "failed");
  f.state.createError = null;
  const corrected = input(); corrected.publication.describe = "修改后的简介";
  assert.equal((await f.service.create(user, corrected, f.context)).publication.state, "complete");
  assert.equal(f.state.nativeCalls, 1); assert.equal(f.zones.size, 1);
});

test("native rejection returns failed with no zone and the same request safely retries", async () => {
  const f = fixture(); f.state.nativeErrorBefore = new HttpError(409, "evidence_user_zone_limit", "Limit reached.");
  const failed = await f.service.create(user, input(), f.context);
  assert.deepEqual(failed.publication, { state: "failed", code: "evidence_user_zone_limit" });
  assert.equal(failed.zone, null); assert.equal(f.zones.size, 0); assert.equal(f.state.createCalls, 0);
  assert.deepEqual(await new EvidenceZoneCreation(f.deps).get(user, input().requestId, noop), failed);
  f.state.nativeErrorBefore = null;
  const retried = await f.service.create(user, input(), f.context);
  assert.equal(retried.publication.state, "complete"); assert.equal(f.zones.size, 1); assert.equal(f.state.createCalls, 1);
});

test("native error after a committed row is recovered by its stable id before publication", async () => {
  const f = fixture(); f.state.nativeErrorAfter = new Error("Detail hydration failed after commit");
  assert.equal((await f.service.create(user, input(), f.context)).publication.state, "complete");
  assert.equal(f.zones.size, 1); assert.equal(f.state.nativeCalls, 1); assert.equal(f.state.createCalls, 1);
  assert.equal((await f.service.create(user, input(), f.context)).publication.state, "complete");
  assert.equal(f.state.nativeCalls, 1);
});

test("read failure after native error never claims absence; a stale native claim becomes safely retryable", async () => {
  const f = fixture(); f.state.nativeErrorBefore = new Error("Native store unavailable"); f.state.readError = new Error("Read unavailable");
  await assert.rejects(f.service.create(user, input(), f.context), /Read unavailable/);
  assert.equal([...f.records.values()][0].payload.stage, "native-pending");
  f.state.readError = null; f.state.time += 91_000;
  const recovered = await new EvidenceZoneCreation(f.deps).get(user, input().requestId, noop);
  assert.equal(recovered.zone, null); assert.equal(recovered.publication.state, "failed");
  assert.equal(recovered.publication.code, "evidence_zone_creation_incomplete");
  const calls = f.state.nativeCalls;
  await f.service.get(user, input().requestId, noop);
  assert.equal(f.state.nativeCalls, calls, "readback never creates a missing native zone");
  f.state.nativeErrorBefore = null;
  assert.equal((await f.service.create(user, input(), f.context)).publication.state, "complete");
});

test("a crash between native commit and receipt update has write-free readback and idempotent recovery", async () => {
  for (const publish of [false, true]) {
    const f = fixture(), body = publish ? input() : { requestId: input().requestId, zone };
    f.state.failedStage = publish ? "ready" : "skipped";
    await assert.rejects(f.service.create(user, body, f.context), /Receipt storage unavailable/);
    assert.equal(f.zones.size, 1); assert.equal(f.state.createCalls, 0);
    f.state.failedStage = null; f.state.time += 91_000;
    const before = structuredClone([...f.records.values()]);
    const recovered = await new EvidenceZoneCreation(f.deps).get(user, body.requestId, noop);
    assert.equal(recovered.zone.id, zoneIdFor(user.id, body.requestId));
    assert.equal(recovered.publication.state, publish ? "failed" : "skipped");
    assert.deepEqual([...f.records.values()], before, "GET does not repair receipts or start publication");
    assert.equal((await f.service.create(user, body, f.context)).publication.state, publish ? "complete" : "skipped");
    assert.equal(f.zones.size, 1); assert.equal(f.state.createCalls, publish ? 1 : 0);
  }
});

test("concurrent corrections cannot publish a body different from the durable winning digest", async () => {
  const f = fixture(); f.state.createError = new HttpError(422, "evimed_evidence_zone_content_rejected", "Rejected.");
  await f.service.create(user, input(), f.context); f.state.createError = null;
  const firstBody = input(), secondBody = input();
  firstBody.publication.describe = "First correction"; secondBody.publication.describe = "Second correction";
  let entered, release, block = true;
  const ready = new Promise(resolve => { entered = resolve; });
  f.state.beforePermission = async () => { if (block) { block = false; await new Promise(resolve => { release = resolve; entered(); }); } };
  const first = f.service.create(user, firstBody, f.context); await ready;
  assert.equal((await f.service.create(user, secondBody, f.context)).publication.state, "complete");
  release();
  await assert.rejects(first, { code: "evidence_request_conflict" });
  assert.equal(f.state.createCalls, 2, "one rejected attempt and one corrected publication");
  assert.equal(f.zones.size, 1);
});

test("link failure resumes from a durable topic id with no form body and no second publication", async () => {
  const f = fixture(); f.state.linkError = new Error("Association temporarily unavailable");
  const partial = await f.service.create(user, input(), f.context);
  assert.equal(partial.publication.state, "pending"); assert.equal(partial.publication.topicId, "321");
  f.state.linkError = null;
  assert.equal((await new EvidenceZoneCreation(f.deps).resume(user, input().requestId, f.context)).publication.state, "complete");
  assert.equal(f.state.createCalls, 1); assert.equal(f.state.nativeCalls, 1);
});

test("after restart publication can be corrected without reconstructing native fields or creating a native row again", async () => {
  const f = fixture(); f.state.createError = new HttpError(422, "evimed_evidence_zone_content_rejected", "Rejected.");
  await f.service.create(user, input(), f.context); f.state.createError = null;
  const restarted = new EvidenceZoneCreation(f.deps);
  const result = await restarted.retryPublication(user, input().requestId, { publication: { ...publication, describe: "Reentered publication after reload" } }, f.context);
  assert.equal(result.publication.state, "complete"); assert.equal(result.zone.id, zoneIdFor(user.id, input().requestId));
  assert.equal(f.state.nativeCalls, 1); assert.equal(f.state.createCalls, 2);
  assert.equal(JSON.stringify([...f.records.values()]).includes("Reentered publication"), false);
});

test("publication-only recovery requires the current owned name and permission, and never edits completed or unknown operations", async () => {
  for (const stage of ["complete", "unknown", "skipped"]) {
    const f = fixture();
    if (stage === "unknown") f.state.createError = new Error("Lost answer");
    await f.service.create(user, stage === "skipped" ? { requestId: input().requestId, zone } : input(), f.context);
    const before = structuredClone([...f.records.values()]), calls = f.state.createCalls;
    assert.equal((await f.service.retryPublication(user, input().requestId, { publication: { ...publication, describe: "New fields" } }, f.context)).publication.state, stage);
    assert.deepEqual([...f.records.values()], before); assert.equal(f.state.createCalls, calls);
  }
  const f = fixture(); f.state.createError = new HttpError(422, "evimed_evidence_zone_content_rejected", "Rejected.");
  await f.service.create(user, input(), f.context); f.state.createError = null;
  await assert.rejects(f.service.retryPublication(user, input().requestId, { publication: { ...publication, title: "别的名称" } }, f.context), { status: 400 });
  f.state.permission = 0;
  await assert.rejects(f.service.retryPublication(user, input().requestId, { publication }, f.context), { code: "evimed_evidence_zone_creation_forbidden" });
  f.state.permission = 1; f.zones.get(zoneIdFor(user.id, input().requestId)).canEdit = false;
  await assert.rejects(f.service.retryPublication(user, input().requestId, { publication }, f.context), { status: 404 });
  assert.equal(f.state.createCalls, 1);
});

test("publication-only retries serialize with each other and stop on a changed session", async () => {
  const f = fixture(); f.state.createError = new HttpError(422, "evimed_evidence_zone_content_rejected", "Rejected.");
  await f.service.create(user, input(), f.context); f.state.createError = null;
  let entered, release;
  const ready = new Promise(resolve => { entered = resolve; });
  f.state.beforeCreate = () => new Promise(resolve => { release = resolve; entered(); });
  const body = { publication: { ...publication, describe: "Corrected" } };
  const first = f.service.retryPublication(user, input().requestId, body, f.context); await ready;
  assert.equal((await new EvidenceZoneCreation(f.deps).retryPublication(user, input().requestId, body, f.context)).publication.state, "pending");
  assert.equal(f.state.createCalls, 2); release(); await first;
  const second = fixture(); second.state.createError = new HttpError(422, "evimed_evidence_zone_content_rejected", "Rejected.");
  await second.service.create(user, input(), second.context); second.state.createError = null;
  let changed = false;
  second.context.guard = async () => { if (changed) throw new HttpError(401, "unauthorized", "Changed."); };
  second.state.beforePermission = async () => { changed = true; };
  await assert.rejects(second.service.retryPublication(user, input().requestId, body, second.context), { status: 401 });
  assert.equal(second.state.createCalls, 1);
});

test("restart resumes a sanitized native draft without a body; optional publication waits for fresh external fields", async () => {
  for (const publish of [false, true]) {
    const f = fixture(); f.state.nativeErrorBefore = new Error("Temporary native outage");
    const body = publish ? input() : { requestId: input().requestId, zone: structuredClone(zone) };
    body.zone.definition.untrustedExtra = "must-not-be-stored";
    body.zone.definition.keywords[0].credential = "must-not-be-stored";
    body.zone.seeds = { positive: ["abc123abc123", "invalid seed"], negative: [] };
    assert.equal((await f.service.create(user, body, f.context)).publication.state, "failed");
    assert.equal(JSON.stringify([...f.records.values()]).includes("must-not-be-stored"), false);
    const nativeDraft = [...f.records.values()][0].payload.nativeDraft;
    assert.deepEqual(nativeDraft.seeds, { positive: ["abc123abc123"], negative: [] });
    f.state.nativeErrorBefore = null;
    const restarted = new EvidenceZoneCreation(f.deps);
    const recovered = await restarted.resume(user, body.requestId, f.context);
    assert.equal(recovered.zone.id, zoneIdFor(user.id, body.requestId));
    assert.equal(recovered.publication.state, publish ? "failed" : "skipped");
    assert.equal(f.state.createCalls, 0, "native resume never initiates provider publication");
    if (publish) assert.equal((await restarted.retryPublication(user, body.requestId, { publication }, f.context)).publication.state, "complete");
    assert.equal(f.zones.size, 1);
  }
});

test("receipts are owner-scoped; deleted native zones are not recreated; mismatched body is refused", async () => {
  const f = fixture(); await f.service.create(user, input(), f.context);
  await assert.rejects(f.service.get({ id: "bob" }, input().requestId, noop), { status: 404 });
  await assert.rejects(f.service.create(user, { ...input(), zone: { ...zone, title: "不同" }, publication: { ...publication, title: "不同" } }, f.context), { code: "evidence_request_conflict" });
  f.zones.clear();
  await assert.rejects(f.service.create(user, input(), f.context), { status: 404 });
  assert.equal(f.state.nativeCalls, 1); assert.equal(f.state.createCalls, 1);
});

test("session change after native creation stops publication and allows a later authenticated retry", async () => {
  const f = fixture(); let changed = false;
  f.context.guard = async () => { if (changed) throw new HttpError(401, "unauthorized", "Changed."); };
  f.state.beforeNative = async () => { changed = true; };
  await assert.rejects(f.service.create(user, input(), f.context), { status: 401 });
  assert.equal(f.state.createCalls, 0); assert.equal(f.zones.size, 1);
  changed = false; f.state.beforeNative = noop;
  assert.equal((await f.service.create(user, input(), f.context)).publication.state, "complete");
  assert.equal(f.state.nativeCalls, 1);
});

test("session change after provider success preserves topic id but does not link or deliver to the changed session", async () => {
  const f = fixture(); let changed = false;
  f.context.guard = async () => { if (changed) throw new HttpError(401, "unauthorized", "Changed."); };
  f.state.beforeCreate = async () => { changed = true; };
  await assert.rejects(f.service.create(user, input(), f.context), { status: 401 });
  assert.equal(f.state.linkCalls, 0);
  changed = false;
  assert.equal((await f.service.resume(user, input().requestId, f.context)).publication.state, "complete");
  assert.equal(f.state.createCalls, 1);
});

test("routes guard CSRF and account capability and expose only addressed readback and explicit resume", async () => {
  const f = fixture(); let allowed = true, csrf = true, currentId = "alice";
  const route = createEvidenceZoneCreationRoutes({ service: f.service, maxJsonBytes: 8 * 1024 * 1024,
    store: { async ensureSessionUser() { return { user: { id: currentId }, session: { csrfToken: "session" } }; }, async assertCsrf() { if (!csrf) throw new HttpError(403, "forbidden", "CSRF."); } }, allows: () => allowed });
  const call = async (method, path, body) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: path, headers: { "content-type": "application/json" } });
    let value;
    const res = { setHeader() {}, writeHead() {}, end(data) { value = JSON.parse(data); } };
    return { handled: await route(req, res), value };
  };
  assert.equal((await call("GET", "/unrelated")).handled, false);
  allowed = false; await assert.rejects(call("POST", "/api/evidence-zone-create", input()), { status: 404 });
  allowed = true; csrf = false; await assert.rejects(call("POST", "/api/evidence-zone-create", input()), { status: 403 });
  csrf = true;
  assert.equal((await call("POST", "/api/evidence-zone-create", input())).value.data.publication.state, "complete");
  assert.equal((await call("GET", `/api/evidence-zone-create/${input().requestId}`)).value.data.zone.title, zone.title);
  currentId = "bob"; await assert.rejects(call("GET", `/api/evidence-zone-create/${input().requestId}`), { status: 404 });
  currentId = "alice";
  const retryBody = { ...input(), requestId: "route-publication-retry" };
  f.state.createError = new HttpError(422, "evimed_evidence_zone_content_rejected", "Rejected.");
  assert.equal((await call("POST", "/api/evidence-zone-create", retryBody)).value.data.publication.state, "failed");
  f.state.createError = null;
  const nativeCalls = f.state.nativeCalls;
  const retryPath = `/api/evidence-zone-create/${retryBody.requestId}/publication`;
  await assert.rejects(call("POST", retryPath, { publication, native: zone }), { status: 400 });
  assert.equal((await call("POST", retryPath, { publication: { ...publication, describe: "Retry through HTTP" } })).value.data.publication.state, "complete");
  assert.equal(f.state.nativeCalls, nativeCalls);
  await assert.rejects(call("GET", retryPath), { status: 405 });
  await assert.rejects(call("GET", `/api/evidence-zone-create/${input().requestId}?other=1`), { status: 400 });
  await assert.rejects(call("DELETE", `/api/evidence-zone-create/${input().requestId}`), { status: 405 });
});
