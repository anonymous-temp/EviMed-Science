import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { EvimedSearchService } from "../src/evimedSearchService.mjs";
import { EvimedEvidenceZoneService, evidenceZoneInput, safeEvidenceZoneResponse } from "../src/evimedEvidenceZoneService.mjs";
import { createEvimedEvidenceZoneRoutes } from "../src/evimedEvidenceZoneRoutes.mjs";
import { HttpError, sendJson } from "../src/security.mjs";
import { openEvimedSearchReference } from "../src/evimedSessionCredentials.mjs";
import { evidenceFactoryReviewReferences } from "../src/evimedEvidenceFactory.mjs";

const credential = "synthetic-evidence-zone-private-token";
const config = {
  evimedAuthEnabled: true, production: false,
  evimedAccountApiBaseUrl: "https://accounts.example.test/api-evimed",
  evimedUserIntrospectUrl: "https://accounts.example.test/api-evimed/system/profile",
  evimedIntrospectTimeoutMs: 1000, evimedIntrospectCacheTtlMs: 0,
  modelGatewaySigningSecret: "synthetic-evidence-zone-encryption-secret-for-tests",
};
const json = (data, code = 200, status = 200) => new Response(JSON.stringify({ code, data }), { status });
const validImage = { name: "avatar.png", type: "image/png", base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString("base64") };
const creation = { type: 3, title: "Evidence", describe: "Research evidence", institution: "Hospital", jobTitle: "Professor", image: validImage };
function fixture() {
  let session = { userId: "reader", binding: "session-1", expiresAt: Date.now() + 60_000, credential, available: true };
  let answer = async () => json({ list: [] });
  const calls = [];
  const store = {
    evimedSearchSession: async () => ({ ...session }),
    clearEvimedSearchCredential: async () => { session = { ...session, credential: null }; },
    evimedUserIdOf: async () => "upstream-reader",
    ensureSessionUser: async req => { if (req.headers.cookie !== "session=reader") throw new HttpError(401, "unauthorized", "Sign in."); return { user: { id: "reader" } }; },
    assertCsrf: async req => { if (req.headers["x-open-science-csrf"] !== "csrf") throw new HttpError(403, "csrf_invalid", "Invalid CSRF."); },
  };
  const account = new EvimedSearchService(config, store, { fetchImpl: async (url, init) => {
    const request = { url: new URL(url), init, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
    calls.push(request);
    assert.equal(new Headers(init.headers).get("token"), credential);
    assert.equal(new Headers(init.headers).get("cookie"), null);
    return answer(request);
  } });
  const service = new EvimedEvidenceZoneService(account);
  return { service, store, calls, account, session: () => session, revoke: () => { session = { ...session, credential: null }; }, reply: fn => { answer = fn; } };
}

test("zone reads keep the fixed provider path, GET query, pagination and original data shape", async () => {
  const f = fixture();
  f.reply(async () => json({ list: { list: [{ id: 2, title: "Evidence", token: "never expose", nested: [{ value: credential }] }], pages: 3, total: 21 } }));
  const result = await f.service.execute({}, {}, "cards", { id: "topic/123", sort: "score", pageNum: 2, pageSize: 10 });
  assert.equal(f.calls[0].url.origin, "https://accounts.example.test");
  assert.equal(f.calls[0].url.pathname, "/api-evimed/news-api/evidenceWindowController/topic/evidenceList");
  assert.deepEqual(Object.fromEntries(f.calls[0].url.searchParams), { id: "topic/123", sort: "score", pageNum: "2", pageSize: "10" });
  assert.equal(f.calls[0].init.method, "GET");
  assert.equal(result.list.pages, 3);
  assert.equal(result.list.list[0].title, "Evidence");
  assert.equal(JSON.stringify(result).includes(credential), false);
  assert.equal(result.list.list[0].token, undefined);
});

test("all parameters are bounded and provider URLs, identity injection and unknown operations are refused before fetch", async () => {
  const f = fixture();
  for (const [operation, input] of [
    ["recommend", { url: "https://other.example" }], ["../follow", {}], ["cards", { id: "a", pageSize: 101 }],
    ["cards", { id: "a", sort: "arbitrary" }], ["follow", { id: "a", userId: "other" }],
    ["create-comment", { evidenceId: "a", content: "text", type: 1 }], ["reaction", { dataId: "a", type: 9 }],
    ["point-question", { id: "a", question: "Question", answers: [] }],
  ]) await assert.rejects(f.service.execute({}, {}, operation, input), error => [400, 404].includes(error.status));
  assert.equal(f.calls.length, 0);
});

test("owned zones use the account's self-topic endpoint instead of filtering followed recommendations", async () => {
  const f = fixture();
  f.reply(async () => json([{ id: "owned-private-zone", title: "Own zone" }]));
  assert.deepEqual(await f.service.execute({}, {}, "mine", {}), [{ id: "owned-private-zone", title: "Own zone" }]);
  assert.equal(f.calls[0].url.pathname, "/api-evimed/news-api/knowledge-card/self-topic");
  assert.equal(f.calls[0].init.method, "GET");
  assert.equal(f.calls[0].url.search, "");
  await assert.rejects(f.service.execute({}, {}, "mine", { userId: "another" }), { code: "evimed_evidence_zone_invalid_input" });
  assert.equal(f.calls.length, 1);
});

test("upstream authorization expiry clears only the account credential and revocation stops delivery", async () => {
  const f = fixture();
  f.reply(async () => json(null, 401));
  await assert.rejects(f.service.execute({}, {}, "recommend", {}), { code: "evimed_search_credential_expired" });
  assert.equal(f.session().credential, null);
  const next = fixture();
  next.reply(async () => { next.revoke(); return json([{ id: "private" }]); });
  await assert.rejects(next.service.execute({}, {}, "recommend", {}), { code: "evimed_search_credential_expired" });
});

test("comments retain reply and reaction semantics, and refused moderation cannot submit", async () => {
  const f = fixture();
  f.reply(async request => request.url.pathname.endsWith("sensitive/text") ? json({ outcome: false }) : json({ id: "new" }));
  await assert.rejects(f.service.execute({}, {}, "create-comment", { evidenceId: "paper", content: "Comment", type: 0 }), { code: "evimed_evidence_zone_content_rejected" });
  assert.equal(f.calls.length, 1);
  f.reply(async request => request.url.pathname.endsWith("sensitive/text") ? json({ outcome: true }) : json({ id: "new" }));
  const reply = { evidenceId: "paper", content: "Reply", type: 1, rootId: "root", toUserId: "upstream-user", toUserName: "Reader", toCommentId: "comment" };
  await f.service.execute({}, {}, "create-comment", reply);
  assert.deepEqual(f.calls.at(-1).body, reply);
  assert.equal(f.calls.at(-1).init.method, "POST");
  await f.service.execute({}, {}, "reaction", { dataId: "comment", type: "2" });
  assert.deepEqual(Object.fromEntries(f.calls.at(-1).url.searchParams), { dataId: "comment", type: "2" });
});

test("the documented already-followed refusal resolves only after the same zone confirms its current follow state", async () => {
  const f = fixture();
  const refused = (code = 402, msg = "请勿重复操作") => new Response(JSON.stringify({ code, msg }));
  f.reply(async request => request.url.pathname.endsWith("topic/info") ? json({ id: "zone", isFollow: 1 }) : refused());
  assert.deepEqual(await f.service.execute({}, {}, "follow", { id: "zone" }), { alreadyFollowed: true });
  assert.deepEqual(f.calls.map(request => request.url.pathname.split("/").at(-1)), ["following", "info"]);
  for (const current of [{ id: "zone", isFollow: 0 }, { id: "other", isFollow: 1 }, null]) {
    const unconfirmed = fixture();
    unconfirmed.reply(async request => request.url.pathname.endsWith("topic/info") ? json(current) : refused());
    await assert.rejects(unconfirmed.service.execute({}, {}, "follow", { id: "zone" }), { code: "evimed_evidence_zone_follow_conflict" });
  }
  for (const [operation, code, message] of [["follow", 402, "Payment needed"], ["follow", 500, "请勿重复操作"], ["unfollow", 402, "请勿重复操作"]]) {
    const failure = fixture(); failure.reply(async () => refused(code, message));
    await assert.rejects(failure.service.execute({}, {}, operation, { id: "zone" }), { code: "evimed_search_upstream_unavailable" });
    assert.equal(failure.calls.length, 1);
  }
});

test("staff permission, text and image checks precede multipart creation, keeping uploads out of JSON provider requests", async () => {
  const f = fixture();
  f.reply(async request => {
    if (request.url.pathname.endsWith("topic/auth")) return json(1);
    if (request.url.pathname.endsWith("sensitive/text")) return json({ outcome: true });
    if (request.url.pathname.endsWith("sensitive/img")) return json({ msg: "合规" });
    return json({ id: "created-zone" });
  });
  assert.equal((await f.service.execute({}, {}, "create", creation)).id, "created-zone");
  assert.deepEqual(f.calls.map(call => call.url.pathname.split("/").at(-1)), ["auth", "text", "img", "create"]);
  const request = f.calls.at(-1);
  assert.ok(request.body instanceof FormData);
  assert.equal(request.body.get("title"), "Evidence");
  assert.equal(request.body.get("image").type, "image/png");
  assert.equal(request.body.get("image").name, "image.png");
  assert.equal(new Headers(request.init.headers).has("content-type"), false);
  const denied = fixture();
  denied.reply(async () => json(true));
  await assert.rejects(denied.service.execute({}, {}, "create", creation), { code: "evimed_evidence_zone_creation_forbidden" });
  assert.equal(denied.calls.length, 1);
});

test("file size, extension, media bytes and role-specific required fields are checked before moderation", () => {
  for (const image of [
    { ...validImage, name: "avatar.svg" }, { ...validImage, type: "image/jpeg", name: "avatar.jpg" },
    { ...validImage, base64: Buffer.from("<svg/>").toString("base64") },
    { ...validImage, base64: "A".repeat(7 * 1024 * 1024) },
  ]) assert.throws(() => evidenceZoneInput("create", { ...creation, image }), { code: "evimed_evidence_zone_invalid_input" });
  assert.throws(() => evidenceZoneInput("create", { ...creation, institution: "" }), { code: "evimed_evidence_zone_invalid_input" });
  assert.throws(() => evidenceZoneInput("create", { ...creation, type: 4 }), { code: "evimed_evidence_zone_invalid_input" });
  assert.equal(evidenceZoneInput("create", { ...creation, type: 2, isPub: 1, users: "13800000000;13800000000" }).users, "13800000000");
});

test("approval preserves the legacy POST-query contract and review scores cannot be coerced outside their scale", async () => {
  const f = fixture();
  f.reply(async request => json(request.url.pathname.endsWith("topic/auth") ? 1 : {}));
  const [{ reviewRef }] = evidenceFactoryReviewReferences(config, f.session(), [{ infoId: "item", evidenceId: "card", reviewUserId: "reviewer" }]);
  await f.service.execute({}, {}, "process-review", { infoId: "item", reviewUserId: "reviewer", action: "approve", reviewRef });
  assert.equal(f.calls.at(-1).init.method, "POST");
  assert.equal(f.calls.at(-1).body, undefined);
  assert.deepEqual(Object.fromEntries(f.calls.at(-1).url.searchParams), { infoId: "item", action: "approve", reviewUserId: "reviewer" });
  const input = { evidenceId: "item", totalScore: 5, innovativeness: 4.5, rigor: 4, practicality: 3, academic: 5, text1: "One", text2: "Two", text3: "Three" };
  assert.equal(evidenceZoneInput("submit-review", input).text4, "");
  for (const totalScore of [0, 6, 1.1]) assert.throws(() => evidenceZoneInput("submit-review", { ...input, totalScore }), { code: "evimed_evidence_zone_invalid_input" });
});

test("provider references reuse existing signed detail readers, never a browser-chosen reference signer", async () => {
  const f = fixture();
  f.reply(async () => json({ reference: [{ fields: { id: "paper-1", referenceType: "paper", title: "Study" } }, { id: "guide-2", type: "guide" }], files: [{ type: 4, instructionInfo: "source=fda&name=label.pdf" }] }));
  const detail = await f.service.execute({}, {}, "knowledge-detail", { id: "card" });
  assert.equal(detail.reference[0].searchCategory, "literature");
  assert.equal(openEvimedSearchReference(config, f.session(), "literature", detail.reference[0].detailRef).id, "paper-1");
  assert.equal(openEvimedSearchReference(config, f.session(), "guidelines", detail.reference[1].detailRef).id, "guide-2");
  assert.equal(openEvimedSearchReference(config, f.session(), "drugs", detail.files[0].detailRef).pdfName, "label.pdf");
  assert.equal(openEvimedSearchReference(config, { ...f.session(), binding: "other-session" }, "literature", detail.reference[0].detailRef), null);
});

test("credentials in nested values, encoded values and keys are redacted, with bounded traversal", () => {
  const secret = "private/test-token";
  const value = { token: "other-token", [secret]: { title: secret, url: `https://example.test/?value=${encodeURIComponent(secret)}`, child: [{ password: "hidden", title: "Readable" }] } };
  const safe = safeEvidenceZoneResponse(value, secret);
  assert.equal(JSON.stringify(safe).includes(secret), false);
  assert.equal(JSON.stringify(safe).includes(encodeURIComponent(secret)), false);
  assert.equal(safe["[redacted]"].child[0].title, "Readable");
  assert.equal(safe.token, undefined);
  let nested = {}; for (let i = 0; i < 30; i++) nested = { nested };
  assert.throws(() => safeEvidenceZoneResponse(nested, secret), { code: "evimed_evidence_zone_invalid_response" });
});

test("comment ownership uses the stored upstream subject and never the platform user id", async () => {
  const f = fixture();
  f.reply(async () => json([{ id: "own", content: "Own", userId: "upstream-reader", answerCommentList: [{ id: "other", content: "Other", userId: "reader" }] }, { id: "flagged", content: "Own", isMine: 1 }]));
  const comments = await f.service.execute({}, {}, "comments", { id: "evidence" });
  assert.equal(comments[0].canDelete, true);
  assert.equal(comments[0].answerCommentList[0].canDelete, false);
  assert.equal(comments[1].canDelete, true);
});

test("hosted route requires session, CSRF and POST even for follow and other legacy GET mutations", async () => {
  const f = fixture();
  const handler = createEvimedEvidenceZoneRoutes({ store: f.store, service: f.service, maxJsonBytes: 12 * 1024 * 1024 });
  const server = createServer(async (req, res) => {
    try { if (!await handler(req, res)) sendJson(res, 404, { code: "not_found" }); }
    catch (error) { sendJson(res, error.status ?? 500, { code: error.code }); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/evimed-evidence-zone`;
    const headers = { "content-type": "application/json", cookie: "session=reader", "x-open-science-csrf": "csrf" };
    for (const [operation, init, status] of [
      ["follow", { headers }, 405],
      ["follow", { method: "POST", headers: { "content-type": "application/json" }, body: '{"id":"zone"}' }, 401],
      ["follow", { method: "POST", headers: { "content-type": "application/json", cookie: "session=reader" }, body: '{"id":"zone"}' }, 403],
      ["follow?url=elsewhere", { method: "POST", headers, body: '{"id":"zone"}' }, 404],
      ["arbitrary", { method: "POST", headers, body: "{}" }, 404],
    ]) assert.equal((await fetch(`${base}/${operation}`, init)).status, status);
    assert.equal(f.calls.length, 0);
    const response = await fetch(`${base}/follow`, { method: "POST", headers, body: '{"id":"zone"}' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(f.calls.length, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
