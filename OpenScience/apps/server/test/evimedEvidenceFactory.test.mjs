import assert from "node:assert/strict";
import test from "node:test";
import { EvimedSearchService } from "../src/evimedSearchService.mjs";
import { EvimedEvidenceZoneService, evidenceZoneInput } from "../src/evimedEvidenceZoneService.mjs";
import { evidenceFactoryEndpoint, evidenceFactoryReviewReferences } from "../src/evimedEvidenceFactory.mjs";

const token = "synthetic-factory-account-credential";
const json = (data, code = 200) => new Response(JSON.stringify({ code, data }));
const row = { infoId: "review-1", evidenceId: "card-1", reviewUserId: "reviewer-1", topicId: "topic-1", infoStatus: 1 };
const config = {
  evimedAuthEnabled: true, production: false,
  evimedAccountApiBaseUrl: "https://account.example.test/api-evimed",
  evimedUserIntrospectUrl: "https://account.example.test/api-evimed/profile",
  evimedIntrospectTimeoutMs: 1000, evimedIntrospectCacheTtlMs: 0,
  evimedEvidenceFactoryApiBaseUrl: "https://factory.example.test:8443/api",
  modelGatewaySigningSecret: "synthetic-evidence-factory-signing-secret-for-tests",
};

function fixture(overrides = {}) {
  let session = { userId: "platform-user", binding: "browser-session", credential: token, available: true, expiresAt: Date.now() + 60_000 };
  const calls = [];
  let cleared = 0;
  let intercept = async () => undefined;
  const store = {
    evimedSearchSession: async () => ({ ...session }),
    clearEvimedSearchCredential: async () => { cleared++; session = { ...session, credential: null }; },
  };
  const account = new EvimedSearchService({ ...config, ...overrides }, store, { fetchImpl: async (url, init) => {
    const call = { url: new URL(url), init };
    calls.push(call);
    assert.equal(new Headers(init.headers).get("token"), token);
    assert.equal(new Headers(init.headers).get("cookie"), null);
    const response = await intercept(call);
    if (response) return response;
    if (call.url.pathname.endsWith("topic/auth")) return json(1);
    if (call.url.pathname.endsWith("pendingEvidenceList")) return json({ list: { records: [row], total: 1, pageNum: 1, pageSize: 10, pages: 1 } });
    if (call.url.pathname.endsWith("questions/sensitive")) return json({ outcome: true });
    if (call.url.pathname.endsWith("process-batch")) return new Response(JSON.stringify({ code: 202, status: "accepted", token }), { status: 202 });
    return json({});
  } });
  const service = new EvimedEvidenceZoneService(account);
  const execute = (operation, body = {}) => service.execute({}, {}, operation, body);
  const pending = async () => (await execute("pending-review", { pageSize: 10 })).list.records[0];
  return { account, calls, execute, pending, cleared: () => cleared, session: () => session,
    change: changes => { session = { ...session, ...changes }; }, intercept: fn => { intercept = fn; } };
}

test("pending reviews preserve pagination and issue session-bound mutation references, never provider references", async () => {
  const f = fixture();
  const result = await f.execute("pending-review", { pageNum: 2, pageSize: 10, topicName: "Clinical", topicId: "topic-1" });
  assert.equal(result.list.total, 1);
  assert.ok(result.list.records[0].reviewRef);
  assert.equal(JSON.stringify(result).includes(token), false);
  const request = f.calls.at(-1);
  assert.deepEqual(Object.fromEntries(request.url.searchParams), { sort: "new", pageNum: "2", pageSize: "10", topicName: "Clinical", topicId: "topic-1" });
  const variants = evidenceFactoryReviewReferences(config, f.session(), { data: { pendingList: [
    { ...row, infoStatus: 3, reviewRef: "untrusted" }, { ...row, id: "fallback" }, { title: "Malformed", reviewRef: "untrusted" },
  ] } });
  assert.equal(variants.data.pendingList[0].reviewRef, undefined);
  assert.ok(variants.data.pendingList[1].reviewRef);
  assert.equal(variants.data.pendingList[2].reviewRef, undefined);
});

test("regeneration checks staff and text before the fixed Python path, and reports only task acceptance", async () => {
  const f = fixture();
  const pending = await f.pending();
  f.calls.length = 0;
  const answer = await f.execute("regenerate-card", { card_id: row.evidenceId, evidence_focus: "  Clarify references  ", reviewRef: pending.reviewRef });
  assert.deepEqual(answer, { accepted: true });
  assert.deepEqual(f.calls.map(call => call.url.pathname), [
    "/api-evimed/news-api/evidenceWindowController/topic/auth", "/api-evimed/medicine-api/questions/sensitive", "/api/process-batch",
  ]);
  assert.equal(f.calls[1].url.searchParams.get("input"), "Clarify references");
  const last = f.calls.at(-1);
  assert.equal(last.url.origin, "https://factory.example.test:8443");
  assert.equal(last.init.method, "POST");
  assert.equal(last.init.redirect, "error");
  assert.deepEqual(JSON.parse(last.init.body), { card_id: row.evidenceId, evidence_focus: "Clarify references" });
});

test("staff permission is rechecked for list and both mutations; boolean true is not the provider's permission value", async () => {
  const f = fixture();
  const pending = await f.pending();
  f.calls.length = 0;
  f.intercept(async () => json(true));
  for (const [operation, body] of [
    ["pending-review", {}],
    ["process-review", { infoId: row.infoId, reviewUserId: row.reviewUserId, action: "approve", reviewRef: pending.reviewRef }],
    ["regenerate-card", { card_id: row.evidenceId, evidence_focus: "Improve references", reviewRef: pending.reviewRef }],
  ]) await assert.rejects(f.execute(operation, body), { code: "evimed_search_forbidden" });
  assert.ok(f.calls.every(call => call.url.pathname.endsWith("topic/auth")));
});

test("reviewer/card substitution, cross-account, cross-session and expired references fail before upstream writes", async () => {
  const f = fixture();
  const { reviewRef } = await f.pending();
  const approval = { infoId: row.infoId, reviewUserId: row.reviewUserId, action: "approve", reviewRef };
  f.calls.length = 0;
  for (const body of [{ ...approval, infoId: "another" }, { ...approval, reviewUserId: "another" }, { ...approval, reviewRef: `${reviewRef}tampered` }]) {
    await assert.rejects(f.execute("process-review", body), { code: "evimed_evidence_factory_review_expired" });
  }
  await assert.rejects(f.execute("regenerate-card", { card_id: "another", evidence_focus: "Improve", reviewRef }), { code: "evimed_evidence_factory_review_expired" });
  for (const changed of [{ userId: "other" }, { userId: "platform-user", binding: "other-session" }]) {
    f.change(changed);
    await assert.rejects(f.execute("process-review", approval), { code: "evimed_evidence_factory_review_expired" });
  }
  f.change({ binding: "browser-session", expiresAt: Date.now() - 1 });
  const [expired] = evidenceFactoryReviewReferences(config, f.session(), [row]);
  await assert.rejects(f.execute("process-review", { ...approval, reviewRef: expired.reviewRef }), { code: "evimed_evidence_factory_review_expired" });
  assert.equal(f.calls.length, 0);
});

test("regeneration input limits and unknown targets are rejected before obtaining credentials", () => {
  const valid = { card_id: "card", evidence_focus: "Improve", reviewRef: "reference" };
  for (const body of [{ ...valid, evidence_focus: "" }, { ...valid, evidence_focus: "a".repeat(301) }, { ...valid, url: "https://other.test" }, { ...valid, token: "another" }, { ...valid, reviewUserId: "another" }]) {
    assert.throws(() => evidenceZoneInput("regenerate-card", body), { code: "evimed_evidence_zone_invalid_input" });
  }
  assert.throws(() => evidenceZoneInput("factory-moderation", { input: "text" }), { code: "not_found" });
  for (const base of ["", "file:///api", "https://user:test-only-password@example.test/api", "https://example.test/api?target=x", "https://example.test/api#path"]) {
    assert.throws(() => evidenceFactoryEndpoint({ evimedEvidenceFactoryApiBaseUrl: base }), { code: "evimed_evidence_factory_unavailable" });
  }
  assert.throws(() => evidenceFactoryEndpoint({ production: true, evimedEvidenceFactoryApiBaseUrl: "http://example.test/api" }), { code: "evimed_evidence_factory_unavailable" });
});

test("moderation refusal, malformed moderation and credential revocation during checks prevent regeneration", async () => {
  for (const mode of ["rejected", "malformed", "revoked"]) {
    const f = fixture();
    const { reviewRef } = await f.pending();
    f.intercept(async call => {
      if (!call.url.pathname.endsWith("questions/sensitive")) return undefined;
      if (mode === "revoked") f.change({ credential: null });
      return json(mode === "malformed" ? {} : { outcome: mode !== "rejected" });
    });
    await assert.rejects(f.execute("regenerate-card", { card_id: row.evidenceId, evidence_focus: "Improve", reviewRef }), {
      code: ({ rejected: "evimed_evidence_zone_content_rejected", malformed: "evimed_evidence_zone_moderation_unavailable", revoked: "evimed_search_credential_expired" })[mode],
    });
    assert.equal(f.calls.some(call => call.url.pathname.endsWith("process-batch")), false);
  }
});

test("Python errors cannot leak upstream bodies or become acceptance; an unauthorized response clears only unchanged credentials", async () => {
  for (const response of [
    () => new Response(JSON.stringify({ code: 500, message: token })),
    () => new Response(JSON.stringify({ success: false, token })),
    () => new Response(JSON.stringify({ status: "failed", token })),
    () => new Response("<html>invalid</html>"),
    () => new Response("x".repeat(64 * 1024 + 1)),
    () => new Response(null, { status: 302, headers: { location: "https://other.test" } }),
  ]) {
    const f = fixture(); const { reviewRef } = await f.pending();
    f.intercept(async call => call.url.pathname.endsWith("process-batch") ? response() : undefined);
    await assert.rejects(f.execute("regenerate-card", { card_id: row.evidenceId, evidence_focus: "Improve", reviewRef }), error => {
      assert.equal(error.code, "evimed_evidence_factory_failed"); assert.equal(error.message.includes(token), false); return true;
    });
    assert.equal(f.cleared(), 0);
  }
  for (const changed of [false, true]) {
    const f = fixture(); const { reviewRef } = await f.pending();
    f.intercept(async call => {
      if (!call.url.pathname.endsWith("process-batch")) return undefined;
      if (changed) f.change({ credential: "a-new-login-credential" });
      return new Response(null, { status: 401 });
    });
    await assert.rejects(f.execute("regenerate-card", { card_id: row.evidenceId, evidence_focus: "Improve", reviewRef }), { code: "evimed_search_credential_expired" });
    assert.equal(f.cleared(), changed ? 0 : 1);
  }
});

test("successful response cannot be delivered after logout, while empty HTTP 202 is an accepted task", async () => {
  for (const revoked of [false, true]) {
    const f = fixture(); const { reviewRef } = await f.pending();
    f.intercept(async call => {
      if (!call.url.pathname.endsWith("process-batch")) return undefined;
      if (revoked) f.change({ credential: null });
      return new Response(null, { status: 202 });
    });
    const promise = f.execute("regenerate-card", { card_id: row.evidenceId, evidence_focus: "Improve", reviewRef });
    if (revoked) await assert.rejects(promise, { code: "evimed_search_credential_expired" });
    else assert.deepEqual(await promise, { accepted: true });
  }
});
