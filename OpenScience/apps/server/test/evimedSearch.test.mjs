import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { InMemoryStore, PostgresStore } from "../src/store.mjs";
import { EvimedAuthService } from "../src/evimedAuthService.mjs";
import { EvimedSearchService, evimedSearchFailureDetail } from "../src/evimedSearchService.mjs";
import { createEvimedSearchRoutes } from "../src/evimedSearchRoutes.mjs";
import { openEvimedSessionCredential, sealEvimedSessionCredential, sealEvimedSearchReference } from "../src/evimedSessionCredentials.mjs";
import { sendJson } from "../src/security.mjs";

const credential = "synthetic-private-search-account-token-7cde92";
const secret = "synthetic-stable-search-encryption-secret-725c14";
const user = { id: "evimed_search_reader", name: "Search Reader", authType: "evimed", tenantId: "evimed_search_reader" };
function configOf(dataDir, extra = {}) {
  return { dataDir, usersFile: path.join(dataDir, "users.json"), sessionsFile: path.join(dataDir, "sessions.json"),
    sessionCookieName: "os_session", sessionTtlMs: 60_000, devAuth: false, production: false,
    modelGatewaySigningSecret: secret, evimedAuthEnabled: true,
    evimedAccountApiBaseUrl: "https://accounts.evimed.test/api-evimed",
    evimedUserIntrospectUrl: "https://accounts.evimed.test/api-evimed/system/profile",
    evimedIntrospectTimeoutMs: 1000, evimedIntrospectCacheTtlMs: 0, ...extra };
}
function responseHeaders() {
  const headers = new Map();
  return { getHeader: name => headers.get(name), setHeader: (name, value) => headers.set(name, value), headers };
}
async function signIn(store, value = credential) {
  const res = responseHeaders();
  const session = await store.createSession(user, { headers: { host: "localhost" }, socket: {} }, res, { evimedCredential: value });
  const cookie = String(res.headers.get("Set-Cookie")).split(";", 1)[0];
  return { cookie, session, req: { method: "POST", headers: { cookie, "x-open-science-csrf": session.csrfToken } } };
}
async function fixture(body, extra = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "evimed-search-"));
  try {
    const config = configOf(dir, extra);
    const store = new InMemoryStore(config);
    await store.upsertEvimedUser(user.id, user.name, "synthetic-subject");
    const signed = await signIn(store);
    await body({ dir, config, store, signed });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const json = (data, code = 200, status = 200) => new Response(JSON.stringify({ code, data }), { status });
function provider() {
  const calls = [];
  let reply = null;
  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), init, body: init.body ? JSON.parse(init.body) : null });
    if (reply) return reply(calls.at(-1));
    if (parsed.pathname.endsWith("/screen")) return json({ screenId: "synthetic-search-context" });
    return json({ total: 9, list: [{ id: "paper-1", title: "<b>Study</b>", genericNames: "<b>Study</b>", summary: "Evidence", year: 2026, authorAndStatus: [{ name: "Reader" }],
      journal: "Journal", doi: "10.1234/test", url: "https://journal.example/study", pdfName: "label.pdf", source: "FDA",
      studyType: "干预性研究", studyPhase: "其它", recruitmentStatus: "尚未开始" }] });
  };
  return { calls, fetchImpl, answerWith: next => { reply = next; } };
}

test("session credential ciphertext survives file restart and stays bound to one user, session and expiry", async () => {
  await fixture(async ({ dir, config, store, signed }) => {
    const other = await signIn(store, `${credential}-other`);
    const persisted = await readFile(config.sessionsFile, "utf8");
    assert.equal(persisted.includes(credential), false);
    assert.equal(JSON.stringify(signed.session).includes("evimedCredential"), false);
    const restarted = new InMemoryStore(config);
    assert.equal((await restarted.evimedSearchSession(signed.req, responseHeaders())).credential, credential);
    await restarted.clearEvimedSearchCredential(signed.req);
    assert.equal((await restarted.evimedSearchSession(signed.req, responseHeaders())).credential, null);
    assert.equal((await restarted.evimedSearchSession(other.req, responseHeaders())).credential, `${credential}-other`);
    await restarted.logout(other.req);
    await assert.rejects(restarted.evimedSearchSession(other.req, responseHeaders()), { code: "unauthorized" });
    const expiresAt = Date.now() + 10_000;
    const packed = sealEvimedSessionCredential(config, "session-a", user.id, expiresAt, credential);
    assert.equal(openEvimedSessionCredential(config, "session-a", user.id, expiresAt, packed), credential);
    for (const [binding, owner, expiry] of [["session-b", user.id, expiresAt], ["session-a", "another", expiresAt], ["session-a", user.id, expiresAt + 1]]) {
      assert.equal(openEvimedSessionCredential(config, binding, owner, expiry, packed), null);
    }
    assert.equal(openEvimedSessionCredential({ ...config, modelGatewaySigningSecret: `${secret}-rotated` }, "session-a", user.id, expiresAt, packed), null);
    assert.equal((await readFile(path.join(dir, "users.json"), "utf8")).includes(credential), false);
  });
});

test("Postgres session ciphertext survives a new store instance and is removed with that session", async () => {
  const rows = new Map();
  const database = { query: async (sql, values) => {
    const id = values[0];
    if (sql.includes("INSERT INTO")) {
      rows.set(id, { user_id: values[1], csrf_token: values[2], created_at: new Date(values[3]), expires_at: new Date(values[4]), evimed_search_credential: values[5] });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("DELETE FROM")) return { rows: [], rowCount: rows.delete(id) ? 1 : 0 };
    if (sql.includes("UPDATE")) { if (rows.has(id)) rows.get(id).evimed_search_credential = null; return { rows: [], rowCount: 1 }; }
    const row = rows.get(id);
    const valid = row && row.expires_at.getTime() > Date.now() && (!sql.includes("user_id = $2") || row.user_id === values[1]);
    return { rows: valid ? [{ ...row, id: user.id, name: user.name, auth_type: "evimed" }] : [], rowCount: valid ? 1 : 0 };
  } };
  const config = configOf("/tmp/synthetic-search-store");
  // A PostgreSQL store whose database is the fake above. Built through the base constructor, not from the bare prototype: the
  // per-instance state a real store carries (the per-request session admission map of 2026-12-11 among it) is then present, and
  // only the database connection is replaced.
  const makeStore = () => Object.setPrototypeOf(Object.assign(new InMemoryStore(config), { database, stateStoreKind: "postgres", expiredSessionsPurged: 0 }), PostgresStore.prototype);
  const store = makeStore();
  const first = await signIn(store);
  const second = await signIn(store, `${credential}-second`);
  assert.equal(JSON.stringify([...rows.values()]).includes(credential), false);
  const restarted = makeStore();
  assert.equal((await restarted.evimedSearchSession(first.req, responseHeaders())).credential, credential);
  await restarted.clearEvimedSearchCredential(first.req);
  assert.equal((await restarted.evimedSearchSession(first.req, responseHeaders())).credential, null);
  assert.equal((await restarted.evimedSearchSession(second.req, responseHeaders())).credential, `${credential}-second`);
  await restarted.logout(second.req);
  await assert.rejects(restarted.evimedSearchSession(second.req, responseHeaders()), { code: "unauthorized" });
});

test("introspection success preserves only the current session ciphertext and missing encryption does not prevent login", async () => {
  await fixture(async ({ config, store, signed }) => {
    const auth = new EvimedAuthService(config, store, { fetchImpl: async () => json({ userId: "synthetic-subject", nickName: "Reader" }) });
    const res = responseHeaders();
    const result = await auth.createSession({ headers: {}, socket: {} }, res, { token: credential });
    assert.equal(JSON.stringify(result).includes(credential), false);
    const cookie = String(res.headers.get("Set-Cookie")).split(";", 1)[0];
    assert.equal((await store.evimedSearchSession({ headers: { cookie } }, responseHeaders())).credential, credential);
    const unavailable = new EvimedSearchService({ ...config, modelGatewaySigningSecret: "" }, store);
    assert.equal(unavailable.enabled, false);
    const oldSession = await store.createSession(user, { headers: {}, socket: {} }, responseHeaders());
    assert.ok(oldSession.csrfToken);
    assert.ok((await store.ensureSessionUser(signed.req, responseHeaders())).user);
  });
  await fixture(async ({ config, store, signed }) => {
    assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, null);
    assert.ok(signed.session.csrfToken);
    assert.equal((await readFile(config.sessionsFile, "utf8")).includes(credential), false);
  }, { modelGatewaySigningSecret: "" });
});

test("four searches use the Vue screen and category contracts with bounded normalized output", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider();
    const service = new EvimedSearchService(config, store, upstream);
    const cases = [
      ["literature", { language: "en", startYear: 2020, sort: "newest" }, "/FineScreenController/search", "paper"],
      ["guidelines", { language: "zh", sort: "relevance" }, "/archive-api/guide/search", "guide"],
      ["drugs", { source: "FDA" }, "/drug-api/instructions/pages", "instruction"],
      ["trials", { source: "1", startYear: 2020 }, "/clinical-api/getClinical", ""],
    ];
    for (const [category, filters, suffix, searchType] of cases) {
      const result = await service.search(signed.req, responseHeaders(), category, { query: "  aspirin  ", page: 2, pageSize: 10, filters });
      assert.equal(result.query, "aspirin"); assert.equal(result.total, 9); assert.equal(result.items[0].title, "Study");
      assert.deepEqual(result.items[0].authors, ["Reader"]);
      assert.equal(result.items[0].url, "https://journal.example/study");
      assert.equal(JSON.stringify(result).includes(credential), false);
      assert.equal(category === "trials" ? result.items[0].detailRef : Boolean(result.items[0].detailRef), category === "trials" ? null : true);
      const [screen, search] = upstream.calls.slice(-2);
      assert.equal(screen.body.searchType, searchType); assert.equal(screen.body.queryStr, "aspirin");
      assert.ok(search.path.endsWith(suffix)); assert.equal(search.init.headers.token, credential);
      assert.equal(search.init.headers.cookie, undefined); assert.equal(search.init.redirect, "error");
      if (category === "literature") { assert.equal(search.body.type, 3); assert.deepEqual(search.body.language, [2]); assert.equal(search.body.sortBasis, 2); assert.equal(search.body.startYear, "2020"); }
      if (category === "guidelines") { assert.equal(search.body.sortBy, 0); assert.equal(search.body.sort, 2); }
      if (category === "drugs") { assert.equal(search.init.method, "GET"); assert.equal(search.query.source, "FDA"); assert.equal(search.query.queryStr, "aspirin"); }
      if (category === "trials") {
        assert.deepEqual(search.body.change, [1]); assert.equal(search.body.startRegistrationTime, "2020");
        assert.deepEqual(result.items[0].tags, ["研究类型：干预性研究", "研究阶段：其它", "招募状态：尚未开始"]);
      }
    }
    await service.search(signed.req, responseHeaders(), "guidelines", { query: "aspirin", filters: { sort: "newest" } });
    assert.equal(upstream.calls.at(-1).body.sortBy, 1); assert.equal(upstream.calls.at(-1).body.sort, 0);
    assert.equal(upstream.calls.at(-1).body.language, "all");
    for (const [sort, sortBasis] of [[undefined, 0], ["comprehensive", 0], ["relevance", 5]]) {
      await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin", filters: sort ? { sort } : {} });
      assert.equal(upstream.calls.at(-1).body.sortBasis, sortBasis);
      assert.equal(upstream.calls.at(-1).body.sortDirection, sort === "relevance" ? 2 : null);
    }
    const before = upstream.calls.length;
    for (const [category, body] of [["drugs", { query: "x", filters: { source: "other" } }], ["trials", { query: "x", filters: { source: "3" } }], ["literature", { query: "x", pageSize: 51 }], ["literature", { query: "x", url: "https://evil.invalid" }], ["literature", { query: "x", filters: { startYear: 2026, endYear: 2020 } }]]) {
      await assert.rejects(service.search(signed.req, responseHeaders(), category, body), { code: "evimed_search_invalid_input" });
    }
    assert.equal(upstream.calls.length, before);
  });
});

test("account collections use fixed paged GETs and preserve legacy display fields without creating a search", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const cases = [
      ["literature", "/FineScreenController/getCollection", { articleId: "paper-legacy", wzbt: "<b>Original title</b>", abstractText: "Evidence", authorList: [{ authorName: "Reader" }], ysar: 2025, periodical: "Journal", articleType: "Review" }],
      ["guidelines", "/archive-api/collectionGuides/get", { archiveId: "guide-legacy", guideName: "Original title", description: "Evidence", publishOrg: "Society", publishDate: "2025", documentType: "Guideline" }],
      ["drugs", "/archive-api/collectionInstructions/get", { file_name: "label-legacy.pdf", title: "Original title", indications: "Evidence", database: "FDA", tradeName: "Trade name", updateTime: "2025" }],
    ];
    for (const [category, suffix, row] of cases) {
      upstream.answerWith(() => json({ records: [{ ...row, collectionMark: 0, token: credential }, { id: "off-page", title: "Off page" }], total: "12" }));
      const result = await service.collections(signed.req, responseHeaders(), category, { page: 2, pageSize: 1 });
      assert.deepEqual({ category: result.category, query: result.query, page: result.page, pageSize: result.pageSize, total: result.total }, { category, query: "", page: 2, pageSize: 1, total: 12 });
      assert.equal(result.items.length, 1); assert.equal(result.items[0].title, "Original title");
      assert.equal(result.items[0].summary, "Evidence"); assert.equal(result.items[0].publishedAt, "2025");
      assert.equal(result.items[0].collected, true); assert.ok(result.items[0].detailRef); assert.ok(result.items[0].actionRef);
      if (category === "literature") {
        assert.deepEqual(result.items[0].authors, ["Reader"]); assert.equal(result.items[0].subtitle, "Journal"); assert.deepEqual(result.items[0].tags, ["文献类型：Review"]);
        assert.deepEqual(result.items[0].fieldLabels, { source: "期刊", subtitle: "期刊", publishedAt: "发表年份", summary: "摘要" });
      }
      if (category === "guidelines") {
        assert.equal(result.items[0].subtitle, "Society"); assert.deepEqual(result.items[0].tags, ["指南类型：Guideline"]);
        assert.deepEqual(result.items[0].fieldLabels, { subtitle: "发布机构", publishedAt: "发布日期", summary: "描述" });
      }
      if (category === "drugs") {
        assert.equal(result.items[0].source, "FDA"); assert.equal(result.items[0].subtitle, "Trade name"); assert.deepEqual(result.items[0].tags, []);
        assert.deepEqual(result.items[0].fieldLabels, { source: "数据库", subtitle: "商品名", publishedAt: "更新日期", summary: "适应症" });
      }
      const sent = upstream.calls.at(-1);
      assert.ok(sent.path.endsWith(suffix)); assert.equal(sent.init.method, "GET"); assert.equal(sent.body, null);
      assert.deepEqual(sent.query, { pageNum: "2", pageSize: "1" });
      assert.equal(sent.init.headers.token, credential); assert.equal(sent.init.headers.client, "pc");
      assert.equal(sent.init.headers.cookie, undefined); assert.equal(sent.init.redirect, "error");
      assert.equal(JSON.stringify(result).includes(credential), false);
    }
    assert.equal(upstream.calls.length, cases.length);
    upstream.answerWith(() => json({ list: [{ id: "echo", title: credential, url: `https://journal.example/${credential}` }], total: 1 }));
    const redacted = await service.collections(signed.req, responseHeaders(), "literature", {});
    assert.equal(redacted.items[0].title, "[redacted]"); assert.equal(redacted.items[0].url, null);
    assert.deepEqual(upstream.calls.at(-1).query, { pageNum: "1", pageSize: "10" });
    assert.equal(JSON.stringify(redacted).includes(credential), false);
  });
});

test("result metadata follows selected fallback fields without turning registrations or revisions into publications", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const cases = [
      ["literature", { journal: "Journal", year: 2026, abstract: "Evidence", typeShow: ["Review", "SCI"] },
        { source: "期刊", subtitle: "期刊", publishedAt: "发表年份", summary: "摘要" }, ["标签：Review", "标签：SCI"], "2026"],
      ["guidelines", { zdz: "Society", fbdate: "2026-02-01", nrjs: "Evidence", sourceType: "Consensus" },
        { subtitle: "发布机构", publishedAt: "发布日期", summary: "内容简介" }, ["来源类型：Consensus"], "2026-02-01"],
      ["drugs", { database: "FDA", tradeNames: " ", enterpriseName: "<b>Manufacturer</b>", year: 0, revisionDate: "2026-03-01", indication: "Evidence" },
        { source: "数据库", subtitle: "生产企业", publishedAt: "修订日期", summary: "适应症" }, [], "2026-03-01"],
      ["drugs", { country: "Japan", year: "0", approveDate: "2026-04-01" },
        { subtitle: "国家/地区", publishedAt: "批准日期" }, [], "2026-04-01"],
      ["trials", { registerNo: "ChiCTR-SYNTHETIC", registerDate: "2026-05-01", condition: "Evidence", recruitmentStatus: "尚未开始" },
        { source: "注册号", subtitle: "注册号", publishedAt: "注册日期", summary: "相关疾病" }, ["招募状态：尚未开始"], "2026-05-01"],
      ["trials", { primarySponsor: "Sponsor", date: "2026-06-01", studyType: "干预性研究" },
        { subtitle: "主要申办方", publishedAt: "日期" }, ["研究类型：干预性研究"], "2026-06-01"],
      ["literature", {}, {}, [], ""],
    ];
    for (const [category, row, labels, tags, date] of cases) {
      upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" })
        : json({ list: [{ id: "record", title: "Original title", ...row }], total: 1 }));
      const result = await service.search(signed.req, responseHeaders(), category, { query: "evidence" });
      const item = result.items[0];
      assert.equal(item.title, "Original title"); assert.equal(item.publishedAt, date);
      assert.deepEqual(item.fieldLabels, labels); assert.deepEqual(item.tags, tags);
      if (row.enterpriseName) assert.equal(item.subtitle, "Manufacturer");
      if (row.condition) assert.equal(item.summary, "Evidence");
    }
  });
});

test("collection pagination admits only bounded pages and rejects missing totals or malformed lists", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    for (const body of [null, [], { query: "x" }, { filters: {} }, { url: "https://other.invalid" }, { page: 0 }, { page: 1001 }, { page: "1" }, { page: 1.5 }, { pageSize: 0 }, { pageSize: 51 }, { pageSize: null }]) {
      await assert.rejects(service.collections(signed.req, responseHeaders(), "literature", body), { code: "evimed_search_invalid_input" });
    }
    for (const category of ["trials", "other"]) await assert.rejects(service.collections(signed.req, responseHeaders(), category, {}), { status: 404, code: "evimed_search_collection_unavailable" });
    assert.equal(upstream.calls.length, 0);
    for (const data of [null, [], {}, { list: [] }, { list: [], total: null }, { list: [], total: "" }, { list: [], total: true }, { list: [], total: -1 }, { list: [], total: 1.5 }, { list: [], total: 1_000_000_001 }, { list: {}, total: 0 }, { list: [null], total: 1 }]) {
      upstream.answerWith(() => json(data));
      await assert.rejects(service.collections(signed.req, responseHeaders(), "literature", {}), { code: "evimed_search_response_invalid" });
    }
    for (const data of [{ list: [], total: 0 }, { records: [], totalCount: "0" }]) {
      upstream.answerWith(() => json(data));
      const result = await service.collections(signed.req, responseHeaders(), "literature", { page: 1000, pageSize: 50 });
      assert.equal(result.total, 0); assert.deepEqual(result.items, []);
    }
  });
});

test("collection references retain category-specific detail and removal identities from returned rows", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const cases = [
      ["literature", { literatureId: "paper", wzbt: "Paper", screen_id: "saved-screen" }, { id: "paper", screenId: "saved-screen" }, { ids: ["paper"], status: 0 }],
      ["guidelines", { documentId: "guide", name: "Guide name", screenId: "saved-screen" }, { id: "guide", screenId: "saved-screen", name: "Guide name" }, { excIds: ["Guide name"], exclude: 3, screenId: "saved-screen", starMark: 0, type: "" }],
      ["guidelines", { name: "Guide name only" }, { id: "", screenId: "", name: "Guide name only" }, { excIds: ["Guide name only"], exclude: 3, screenId: "", starMark: 0, type: "" }],
      ["drugs", { id: "saved-drug-row", pdf_name: "label.pdf", genericNames: "Medicine", database: "EMA", screen_id: "saved-screen" }, { source: "ema", pdfName: "label.pdf" }, { drugName: "", excId: "label.pdf", exclude: 3, instructionName: "Medicine", screenId: "saved-screen", source: "EMA", starMark: 0, type: "" }],
      ["drugs", { id: "domestic.pdf", commonName: "Domestic medicine" }, { source: "nmpa", pdfName: "domestic.pdf" }, { drugName: "", excId: "domestic.pdf", exclude: 3, instructionName: "Domestic medicine", screenId: "", source: "NMPA", starMark: 0, type: "" }],
    ];
    for (const [category, row, detailParameters, removeParameters] of cases) {
      upstream.answerWith(() => json({ list: [row], total: 1 }));
      const item = (await service.collections(signed.req, responseHeaders(), category, {})).items[0];
      upstream.answerWith(() => json({ title: "Detail" }));
      const detail = await service.detail(signed.req, responseHeaders(), category, { detailRef: item.detailRef });
      assert.equal(detail.id, item.id);
      assert.deepEqual(upstream.calls.at(-1).query, detailParameters);
      upstream.answerWith(() => json(null));
      assert.deepEqual(await service.action(signed.req, responseHeaders(), category, "collection", { actionRef: item.actionRef, collected: false }), { collected: false });
      assert.deepEqual(upstream.calls.at(-1).body, removeParameters);
      assert.equal(upstream.calls.at(-1).init.method, category === "literature" ? "POST" : "PUT");
    }
    upstream.answerWith(() => json({ list: [{ title: "Missing identity" }], total: 1 }));
    const missing = (await service.collections(signed.req, responseHeaders(), "literature", {})).items[0];
    assert.equal(missing.detailRef, null); assert.equal(missing.actionRef, null);
    upstream.answerWith(() => json({ list: [{ pdfName: "unknown.pdf", source: "unrecognized" }], total: 1 }));
    const unknown = (await service.collections(signed.req, responseHeaders(), "drugs", {})).items[0];
    assert.equal(unknown.detailRef, null); assert.equal(unknown.actionRef, null);
  });
});

test("collection detail and action references remain bound to session, category and expiry", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const item = (await service.collections(signed.req, responseHeaders(), "literature", {})).items[0];
    const other = await signIn(store);
    const session = await store.evimedSearchSession(signed.req, responseHeaders());
    const expired = sealEvimedSearchReference(config, { ...session, expiresAt: Date.now() - 1 }, "literature", { id: "paper-1" });
    const before = upstream.calls.length;
    for (const [req, category, detailRef, actionRef] of [
      [other.req, "literature", item.detailRef, item.actionRef], [signed.req, "guidelines", item.detailRef, item.actionRef],
      [signed.req, "literature", `${item.detailRef}bad`, `${item.actionRef}bad`], [signed.req, "literature", expired, expired],
    ]) {
      await assert.rejects(service.detail(req, responseHeaders(), category, { detailRef }), { code: "evimed_search_reference_invalid" });
      await assert.rejects(service.action(req, responseHeaders(), category, "collection", { actionRef, collected: false }), { code: "evimed_search_reference_invalid" });
    }
    assert.equal(upstream.calls.length, before);
  });
});

test("collections preserve permission refusals, revoke expired credentials and stop delivery after in-flight revocation", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    for (const reply of [() => new Response("{}", { status: 403 }), () => json(null, 403)]) {
      upstream.answerWith(reply);
      const refused = await service.collections(signed.req, responseHeaders(), "guidelines", {}).then(() => null, error => error);
      assert.equal(refused.code, "evimed_search_forbidden");
      assert.match(evimedSearchFailureDetail(refused), /"stage":"guidelines-collections"/);
      assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, credential);
    }
    upstream.answerWith(() => json(null, 401));
    await assert.rejects(service.collections(signed.req, responseHeaders(), "literature", {}), { code: "evimed_search_credential_expired" });
    const before = upstream.calls.length;
    await assert.rejects(service.collections(signed.req, responseHeaders(), "literature", {}), { code: "evimed_search_login_required" });
    assert.equal(upstream.calls.length, before);
    assert.equal((await store.ensureSessionUser(signed.req, responseHeaders())).user.id, user.id);
  });
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    let release; let ready;
    const started = new Promise(resolve => { ready = resolve; });
    upstream.answerWith(() => new Promise(resolve => { release = () => resolve(json({ list: [{ id: "paper", title: "Paper" }], total: 1 })); ready(); }));
    const pending = service.collections(signed.req, responseHeaders(), "literature", {});
    await started;
    await store.clearEvimedSearchCredential(signed.req);
    release();
    await assert.rejects(pending, { code: "evimed_search_credential_expired" });
  });
});

test("adding a record to account materials re-reads its signed detail and saves a stable scoped excerpt without paid requests", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const saved = [];
    const service = new EvimedSearchService(config, store, { ...upstream, addLibraryNote: async note => {
      saved.push(note); return { source: { id: "src_excerpt" }, reused: saved.length > 1, changed: saved.length === 1 };
    } });
    const item = (await service.collections(signed.req, responseHeaders(), "literature", {})).items[0];
    upstream.answerWith(() => json({ title: "Study original title", source: "Journal", doi: "10.1234/study", url: "https://journal.example/study", abstract: "Only the abstract. HbA1c < 7%.", token: credential }));
    const result = await service.library(signed.req, responseHeaders(), "literature", { detailRef: item.detailRef });
    assert.deepEqual(result, { source: { id: "src_excerpt" }, reused: false, changed: true });
    assert.equal(saved[0].user.id, user.id); assert.equal(saved[0].title, "Study original title");
    for (const text of ["Original title: Study original title", "Record category: Literature", "Source: Journal", "DOI: 10.1234/study", "Source URL: https://journal.example/study", "Only the abstract", "may not include the complete original"]) assert.ok(saved[0].body.includes(text), text);
    assert.doesNotMatch(saved[0].body, /requested|purchased|Record category: literature/);
    assert.ok(saved[0].body.includes("HbA1c \\< 7%"));
    assert.equal(saved[0].body.includes(item.detailRef), false); assert.equal(saved[0].body.includes(item.actionRef), false);
    assert.equal(saved[0].body.includes(credential), false);
    await service.library(signed.req, responseHeaders(), "literature", { detailRef: item.detailRef });
    assert.equal(saved[1].stableKey, saved[0].stableKey); assert.equal(saved[1].body, saved[0].body);
    upstream.answerWith(() => json({ title: "Renamed study", abstract: "Updated abstract", url: `https://journal.example/?token=${credential}` }));
    await service.library(signed.req, responseHeaders(), "literature", { detailRef: item.detailRef });
    assert.equal(saved[2].stableKey, saved[0].stableKey); assert.notEqual(saved[2].body, saved[0].body);
    assert.equal(saved[2].body.includes("Source URL:"), false);
    const longTitle = `${"Long literature title ".repeat(22)}ending`;
    upstream.answerWith(() => json({ title: longTitle, abstract: "Current abstract" }));
    await service.library(signed.req, responseHeaders(), "literature", { detailRef: item.detailRef });
    assert.equal(saved[3].title, longTitle); assert.ok(saved[3].body.includes(`Original title: ${longTitle}`));
    assert.equal(saved[3].stableKey, saved[0].stableKey);
    assert.ok(upstream.calls.slice(1).every(call => call.path.endsWith("/selectLiteratureDetails")));
    assert.ok(upstream.calls.every(call => call.init.method === "GET"));
  });
});

test("a material save admits only one owned unexpired detail reference and cannot substitute browser text or identity", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); let writes = 0;
    const service = new EvimedSearchService(config, store, { ...upstream, addLibraryNote: async () => { writes++; } });
    const item = (await service.collections(signed.req, responseHeaders(), "literature", {})).items[0];
    const other = await signIn(store);
    const session = await store.evimedSearchSession(signed.req, responseHeaders());
    const expired = sealEvimedSearchReference(config, { ...session, expiresAt: Date.now() - 1 }, "literature", { id: "paper" });
    const before = upstream.calls.length;
    for (const body of [{}, { detailRef: "" }, { detailRef: item.detailRef, body: "Forged content" }, { detailRef: item.detailRef, projectId: "other" }, { detailRef: item.detailRef, stableKey: "forged" }]) await assert.rejects(service.library(signed.req, responseHeaders(), "literature", body), { code: "evimed_search_invalid_input" });
    for (const [req, category, detailRef] of [[other.req, "literature", item.detailRef], [signed.req, "guidelines", item.detailRef], [signed.req, "literature", `${item.detailRef}bad`], [signed.req, "literature", expired]]) await assert.rejects(service.library(req, responseHeaders(), category, { detailRef }), { code: "evimed_search_reference_invalid" });
    await assert.rejects(service.library(signed.req, responseHeaders(), "trials", { detailRef: item.detailRef }), { status: 404 });
    assert.equal(upstream.calls.length, before); assert.equal(writes, 0);
    const unavailable = new EvimedSearchService(config, store, upstream);
    await assert.rejects(unavailable.library(signed.req, responseHeaders(), "literature", { detailRef: item.detailRef }), { code: "library_unavailable" });
  });
});

test("a material save stops before intake when the account authorization expires during the detail read", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); let writes = 0;
    const service = new EvimedSearchService(config, store, { ...upstream, addLibraryNote: async () => { writes++; } });
    const item = (await service.collections(signed.req, responseHeaders(), "literature", {})).items[0];
    upstream.answerWith(async () => { await store.clearEvimedSearchCredential(signed.req); return json({ title: "Old account's detail", abstract: "Private content" }); });
    await assert.rejects(service.library(signed.req, responseHeaders(), "literature", { detailRef: item.detailRef }), { code: "evimed_search_credential_expired" });
    assert.equal(writes, 0);
    assert.equal((await store.ensureSessionUser(signed.req, responseHeaders())).user.id, user.id);
  });
});

for (const [language, providerLanguage, expectedTitles] of [
  ["zh", [1], ["《2024年 ESC 心房颤动管理指南》更新解读"]],
  ["en", [2], ["Atrial fibrillation management in clinical practice"]],
  ["", [], ["《2024年 ESC 心房颤动管理指南》更新解读", "Atrial fibrillation management in clinical practice"]],
  [undefined, [], ["《2024年 ESC 心房颤动管理指南》更新解读", "Atrial fibrillation management in clinical practice"]],
]) {
  test(`literature ${language === undefined ? "omitted" : language || "unrestricted"} language retains original titles across search and facets`, async () => {
    await fixture(async ({ config, store, signed }) => {
      const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
      const chinese = { id: "paper-zh", title: "《2024年 ESC 心房颤动管理指南》更新解读", language: false };
      const english = { id: "paper-en", title: "Atrial fibrillation management in clinical practice", language: true };
      upstream.answerWith(call => {
        if (call.path.endsWith("/screen")) return json({ screenId: "screen" });
        const selected = !call.body.language.length ? [chinese, english] : call.body.language[0] === 1 ? [chinese] : [english];
        // Mode 1 reproduces English output for a Chinese scope; mode 3 is the verified result-page contract.
        const rows = call.body.type === 3 ? selected : [{ id: "mode-one-result", title: "Atrial low voltage areas", language: false }];
        if (call.path.endsWith("/search")) return json({ total: rows.length, list: rows });
        if (call.path.endsWith("/chart")) return json({ name: ["2024"], value: [rows.length] });
        const key = { leftSidebarMiddle: "middle", leftSidebarJournal: "journal", leftSidebarBottom: "bottom", leftSidebarP: "p", leftSidebarIc: "ic", leftSidebarJcr: "jcr" }[call.path.split("/").at(-1)];
        if (key) return json({ [key]: { [rows[0].title]: rows.length } });
        throw new Error("Unexpected upstream path");
      });
      const body = { query: "心房颤动", filters: language === undefined ? {} : { language } };
      const result = await service.search(signed.req, responseHeaders(), "literature", body);
      assert.deepEqual(result.items.map(item => item.title), expectedTitles);
      assert.deepEqual(result.items.map(item => item.id), language === "zh" ? ["paper-zh"] : language === "en" ? ["paper-en"] : ["paper-zh", "paper-en"]);
      assert.equal(result.total, expectedTitles.length);
      const facets = await service.facets(signed.req, responseHeaders(), "literature", body);
      assert.deepEqual(facets.unavailable, []);
      assert.deepEqual(facets.timeline, [{ year: 2024, count: expectedTitles.length }]);
      const parameters = upstream.calls.filter(call => !call.path.endsWith("/screen"));
      assert.deepEqual(parameters.map(call => call.path.split("/").at(-1)).sort(), ["search", "chart", "leftSidebarMiddle", "leftSidebarJournal", "leftSidebarBottom", "leftSidebarP", "leftSidebarIc", ...(language === "en" ? ["leftSidebarJcr"] : [])].sort());
      for (const call of parameters) {
        assert.equal(call.body.type, 3, call.path);
        assert.deepEqual(call.body.language, providerLanguage, call.path);
      }
      const screens = upstream.calls.filter(call => call.path.endsWith("/screen"));
      assert.equal(screens.length, 2);
      for (const call of screens) { assert.equal(call.body.type, 1); assert.equal(call.body.searchType, "paper"); }
    });
  });
}

for (const [language, providerLanguage] of [["zh", "zh"], ["en", "en"], ["", "all"], [undefined, "all"]]) {
  test(`guidelines ${language === undefined ? "omitted" : language || "unrestricted"} language keeps the string contract across search and facets`, async () => {
    await fixture(async ({ config, store, signed }) => {
      const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
      upstream.answerWith(call => {
        if (call.path.endsWith("/screen")) return json({ screenId: "screen" });
        if (call.path.endsWith("/search")) return json({ total: 1, list: [{ id: "guide", title: "Guideline" }] });
        if (call.path.endsWith("/ysar/get")) return json({ name: ["2024"], value: [1] });
        if (call.path.endsWith("/filter/get")) return json({ sType: { Guideline: 0 }, zdzs: [], keywords: [] });
        if (call.path.endsWith("/department/")) return json({ department: [] });
        throw new Error("Unexpected upstream path");
      });
      const body = { query: "atrial fibrillation", filters: language === undefined ? {} : { language } };
      await service.search(signed.req, responseHeaders(), "guidelines", body);
      const facets = await service.facets(signed.req, responseHeaders(), "guidelines", body);
      assert.deepEqual(facets.unavailable, []);
      const parameters = upstream.calls.filter(call => call.body && !call.path.endsWith("/screen"));
      assert.equal(parameters.length, 3);
      for (const call of parameters) {
        assert.equal(call.body.language, providerLanguage, call.path);
        assert.equal(Object.hasOwn(call.body, "type"), false, call.path);
      }
      for (const call of upstream.calls.filter(call => call.path.endsWith("/screen"))) assert.equal(call.body.type, 1);
    });
  });
}

test("Vue extended filters and sorting retain the provider's exact field types", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin", filters: { language: "en", words: "adults", articleType: ["2"], keyWords: ["diabetes"], p: ["adults"], ic: ["aspirin"], jcrPartition: ["Q1"], journalPartition: ["SCI"], smallJcr: 2.5, bidJcr: 8, startYear: 2020, endYear: 2026, sort: "impact-high" } });
    let sent = upstream.calls.at(-1).body;
    assert.deepEqual(sent.articleType, ["2"]); assert.deepEqual(sent.keyWords, ["diabetes"]);
    assert.deepEqual(sent.jcrPartition, ["Q1"]); assert.deepEqual(sent.journalPartition, ["SCI"]);
    assert.deepEqual(sent.searchDomain, { searchRange: [1, 2, 3, 4], searchWord: "adults" });
    assert.equal(sent.smallJcr, "2.5"); assert.equal(sent.bidJcr, "8"); assert.equal(sent.endYear, "2026");
    assert.equal(sent.sortBasis, 1); assert.equal(sent.sortDirection, 2);
    for (const [sort, basis, direction] of [["oldest", 2, 1], ["impact-low", 1, 1], ["relevance", 5, 2]]) {
      await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin", filters: { language: "en", sort } });
      assert.equal(upstream.calls.at(-1).body.sortBasis, basis); assert.equal(upstream.calls.at(-1).body.sortDirection, direction);
    }
    await service.search(signed.req, responseHeaders(), "guidelines", { query: "aspirin", filters: { words: "adults", zdzs: ["Society"], keywords: ["diabetes"], sType: ["0"], firstLevelDepartment: ["Medicine"], secondLevelDepartment: ["Cardiology"], sort: "oldest" } });
    sent = upstream.calls.at(-1).body;
    assert.deepEqual(sent.sType, [0]); assert.deepEqual(sent.zdzs, ["Society"]); assert.equal(sent.words, "adults");
    assert.equal(sent.firstLevelDepartment, "Medicine"); assert.equal(sent.secondLevelDepartment, "Cardiology");
    assert.equal(sent.sortBy, 1); assert.equal(sent.sort, 1);
    await service.search(signed.req, responseHeaders(), "drugs", { query: "aspirin", filters: { words: "tablets", source: "NMPA" } });
    assert.equal(upstream.calls.at(-1).query.words, "tablets");
    await service.search(signed.req, responseHeaders(), "trials", { query: "aspirin", filters: { source: "1", words: "adult", startYear: 2020, endYear: 2026, minSampleSize: 0, maxSampleSize: 500, testPhase: ["Phase 2/2期临床试验"], associatedArticles: ["0"], recruitmentStatus: ["Recruiting/招募中"] } });
    sent = upstream.calls.at(-1).body;
    assert.deepEqual(sent.associatedArticles, [0]); assert.equal(sent.minSampleSize, "0"); assert.equal(sent.maxSampleSize, "500");
    assert.equal(sent.searchData, "adult"); assert.equal(sent.startRegistrationTime, "2020"); assert.equal(sent.endRegistrationTime, "2026");
    assert.deepEqual(sent.recruitmentStatus, ["Recruiting/招募中"]);
    await service.search(signed.req, responseHeaders(), "trials", { query: "aspirin", filters: { source: "0", studyType: ["干预性研究"] } });
    assert.deepEqual(upstream.calls.at(-1).body.studyType, ["干预性研究"]);
    await service.search(signed.req, responseHeaders(), "trials", { query: "aspirin", filters: { source: "2", clinicalSourceDb: "MEDLINE", startYear: 2020 } });
    assert.equal(upstream.calls.at(-1).body.source, "MEDLINE"); assert.equal(upstream.calls.at(-1).body.startYear, "2020");
    const before = upstream.calls.length;
    for (const [category, filters] of [["literature", { articleType: [1] }], ["literature", { smallJcr: 10, bidJcr: 1 }], ["literature", { sort: "impact-high", language: "zh" }], ["guidelines", { sType: ["not-a-type"] }], ["drugs", { words: "x".repeat(201) }], ["trials", { minSampleSize: 1.5 }], ["trials", { associatedArticles: ["2"] }], ["trials", { studyType: Array(51).fill("type") }]]) {
      await assert.rejects(service.search(signed.req, responseHeaders(), category, { query: "aspirin", filters }), { code: "evimed_search_invalid_input" });
    }
    assert.equal(upstream.calls.length, before);
  });
});

test("literature facets preserve real full-query counts and explicit option identifiers", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(call => {
      if (call.path.endsWith("/screen")) return json({ screenId: "screen" });
      if (call.path.endsWith("/chart")) return json({ name: ["2026", "2020", "bad"], value: [12000, "45", 99] });
      if (call.path.endsWith("/leftSidebarMiddle")) return json({ middle: { "Randomized trial": 2, "Review": 1 } });
      if (call.path.endsWith("/leftSidebarJournal")) return json({ journal: { SCI: 120 } });
      if (call.path.endsWith("/leftSidebarBottom")) return json({ bottom: [{ name: "Diabetes", value: 2000 }] });
      if (call.path.endsWith("/leftSidebarP")) return json({ p: { Adults: 20 } });
      if (call.path.endsWith("/leftSidebarIc")) return json({ ic: { Aspirin: 25 } });
      if (call.path.endsWith("/leftSidebarJcr")) return json({ jcr: { Q1: 40 } });
      throw new Error("Unexpected upstream path");
    });
    const result = await service.facets(signed.req, responseHeaders(), "literature", { query: "aspirin", filters: { language: "en", words: "adults" } });
    assert.deepEqual(result.timeline, [{ year: 2020, count: 45 }, { year: 2026, count: 12000 }]);
    assert.deepEqual(result.unavailable, []);
    assert.deepEqual(result.groups.find(group => group.key === "articleType").options, [{ value: "2", label: "Randomized trial" }, { value: "1", label: "Review" }]);
    assert.deepEqual(result.groups.find(group => group.key === "keyWords").options, [{ value: "Diabetes", label: "Diabetes", count: 2000 }]);
    assert.deepEqual(result.groups.find(group => group.key === "jcrPartition").options, [{ value: "Q1", label: "Q1", count: 40 }]);
    assert.equal(upstream.calls.length, 8);
    assert.equal(upstream.calls.some(call => call.path.endsWith("/search")), false);
    assert.equal(upstream.calls.find(call => call.path.endsWith("/chart")).body.searchDomain.searchWord, "adults");
    assert.equal(JSON.stringify(result).includes(credential), false);
  });
});

test("facet failures keep other groups, never synthesize a year distribution, and enforce session revocation", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(call => {
      if (call.path.endsWith("/screen")) return json({ screenId: "screen" });
      if (call.path.endsWith("/chart")) return json({ name: [2026], value: [] });
      if (call.path.endsWith("/leftSidebarP")) return json(null, 500);
      if (call.path.endsWith("/leftSidebarMiddle")) return json({ middle: [{ name: "Trial", value: "2" }] });
      return json({ journal: { [credential]: 10 }, bottom: {}, ic: {} });
    });
    const result = await service.facets(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    assert.deepEqual(result.timeline, []); assert.deepEqual(result.unavailable, ["timeline", "p"]);
    assert.deepEqual(result.groups.find(group => group.key === "articleType").options, [{ value: "2", label: "Trial" }]);
    assert.equal(JSON.stringify(result).includes(credential), false);
    assert.equal(upstream.calls.some(call => call.path.endsWith("/leftSidebarJcr")), false);
    upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : json(null, 401));
    await assert.rejects(service.facets(signed.req, responseHeaders(), "literature", { query: "aspirin" }), { code: "evimed_search_credential_expired" });
    assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, null);
    assert.equal((await store.ensureSessionUser(signed.req, responseHeaders())).user.id, user.id);
  });
});

test("guide facets retain department parents and search derives missing parent selections", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(call => {
      if (call.path.endsWith("/screen")) return json({ screenId: "screen" });
      if (call.path.endsWith("/ysar/get")) return json({ name: ["2025"], value: [100] });
      if (call.path.endsWith("/filter/get")) return json({ sType: { Guideline: 0 }, zdzs: [{ name: "Society", count: 10 }], keywords: ["Heart"] });
      if (call.path.endsWith("/department/")) return json({ department: [{ Medicine: ["Cardiology", "Neurology"] }], administrativeTwo: ["Cardiology", "Neurology"] });
      return json({ list: [], total: 0 });
    });
    const result = await service.facets(signed.req, responseHeaders(), "guidelines", { query: "aspirin" });
    assert.deepEqual(result.groups.find(group => group.key === "sType").options, [{ value: "0", label: "Guideline" }]);
    assert.deepEqual(result.groups.find(group => group.key === "secondLevelDepartment").options[0], { value: "Cardiology", label: "Cardiology", parent: "Medicine" });
    await service.search(signed.req, responseHeaders(), "guidelines", { query: "aspirin", filters: { secondLevelDepartment: ["Cardiology"] } });
    assert.equal(upstream.calls.at(-1).body.firstLevelDepartment, "Medicine");
    assert.equal(upstream.calls.at(-1).body.secondLevelDepartment, "Cardiology");
  });
});

test("drug and registry facets use real source availability and uncounted documented enums", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : call.path.endsWith("/countrys/list") ? json(["nmpa", "FDA", "unknown", "FDA"]) : json([{ name: "MEDLINE", count: 4 }]));
    const drugs = await service.facets(signed.req, responseHeaders(), "drugs", { query: "aspirin" });
    assert.deepEqual(drugs.groups[0].options.map(option => option.value), ["NMPA", "FDA"]);
    assert.equal(upstream.calls.at(-1).query.queryStr, "aspirin");
    const before = upstream.calls.length;
    const trials = await service.facets(signed.req, responseHeaders(), "trials", { query: "aspirin", filters: { source: "1" } });
    assert.equal(upstream.calls.length, before);
    assert.deepEqual(trials.groups.find(group => group.key === "associatedArticles").options, [{ value: "1", label: "有" }, { value: "0", label: "无" }]);
    assert.equal(trials.groups.some(group => group.key === "studyType"), false);
    const central = await service.facets(signed.req, responseHeaders(), "trials", { query: "aspirin", filters: { source: "2" } });
    assert.deepEqual(central.groups.find(group => group.key === "clinicalSourceDb").options, [{ value: "MEDLINE", label: "MEDLINE", count: 4 }]);
    assert.deepEqual(central.timeline, []);
  });
});

test("Vue alternative identifiers and all NMPA section fields remain readable", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    for (const [category, idKey] of [["literature", "paperId"], ["guidelines", "guideId"]]) {
      upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : json({ list: [{ [idKey]: "alternate-id", title: "Title" }] }));
      const result = await service.search(signed.req, responseHeaders(), category, { query: "aspirin" });
      assert.equal(result.items[0].id, "alternate-id"); assert.ok(result.items[0].detailRef);
      upstream.answerWith(() => json({ title: "Title", abstract: "Guide abstract" }));
      const detail = await service.detail(signed.req, responseHeaders(), category, { detailRef: result.items[0].detailRef });
      assert.equal(upstream.calls.at(-1).query.id, "alternate-id");
      if (category === "guidelines") assert.ok(detail.sections.some(section => section.text === "Guide abstract"));
    }
    upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : json({ list: [{ pdfName: "nmpa.pdf", commonName: "Medicine", source: "NMPA" }] }));
    const result = await service.search(signed.req, responseHeaders(), "drugs", { query: "medicine" });
    const fields = ["vaccineRecipients", "pharmacologyAndIndication", "immunizationProgramesAndDose", "introduction", "toxicological", "poison", "pharmacological", "mechanismAction", "radioactivityAndTime", "radiationAbsorbedDose"];
    upstream.answerWith(() => json({ list: { commonName: "Medicine", ...Object.fromEntries(fields.map(field => [field, [{ tag: "text", content: `Content ${field}` }]])) } }));
    const detail = await service.detail(signed.req, responseHeaders(), "drugs", { detailRef: result.items[0].detailRef });
    for (const field of fields) assert.ok(detail.sections.some(section => section.text.includes(`Content ${field}`)), field);
  });
});

test("paid categories keep public reading links and suppress originals and aliases in lists and details", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const original = "https://files.example/original";
    const landing = "https://journal.example/public-summary.pdf";
    const record = { id: "row", name: "Record", title: "Record", pdfName: "label.pdf", source: "FDA", doi: "10.1234/example" };
    for (const category of ["literature", "guidelines", "drugs", "trials"]) {
      const rows = [
        { ...record, pdfUrl: original, url: original + "#page=2", link: original, sourceUrl: landing },
        { ...record, fullTextUrl: original, url: original },
        { ...record, fullTextUrl: original },
      ];
      upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : json({ list: rows }));
      const result = await service.search(signed.req, responseHeaders(), category, { query: "study" });
      if (category === "trials") {
        assert.deepEqual(result.items.map(item => item.url), [original + "#page=2", original, original]);
        continue;
      }
      assert.deepEqual(result.items.map(item => item.url), [landing, null, null]);
      assert.equal(result.items[0].doi, record.doi);
      upstream.answerWith(() => json(category === "drugs"
        ? { url: original, info: { ...record, pdfUrl: original, sourceUrl: landing } }
        : { ...record, fullTextUrl: original, url: original, link: landing }));
      const detail = await service.detail(signed.req, responseHeaders(), category, { detailRef: result.items[0].detailRef });
      assert.equal(detail.url, landing);
      assert.equal(detail.doi, record.doi);
    }
  });
});

test("detail references reject another session/category, tampering and expiry without calling upstream", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const detailRef = list.items[0].detailRef;
    const other = await signIn(store);
    const session = await store.evimedSearchSession(signed.req, responseHeaders());
    const expired = sealEvimedSearchReference(config, { ...session, expiresAt: Date.now() - 1 }, "literature", { id: "paper-1" });
    const before = upstream.calls.length;
    for (const [req, category, reference] of [[other.req, "literature", detailRef], [signed.req, "guidelines", detailRef], [signed.req, "literature", `${detailRef.slice(0, -3)}bad`], [signed.req, "literature", expired]]) {
      await assert.rejects(service.detail(req, responseHeaders(), category, { detailRef: reference }), { code: "evimed_search_reference_invalid" });
    }
    assert.equal(upstream.calls.length, before);
    upstream.answerWith(() => json({ title: "Paper", abstract: "<b>Clinical evidence</b>", objective: "Objective", token: credential, url: "https://x.example/?token=private" }));
    const detail = await service.detail(signed.req, responseHeaders(), "literature", { detailRef });
    assert.equal(detail.title, "Paper"); assert.equal(detail.url, null);
    assert.deepEqual(detail.sections[0], { title: "摘要", text: "Clinical evidence" });
    assert.deepEqual(upstream.calls.at(-1).query, { id: "paper-1", screenId: "synthetic-search-context" });
    assert.equal(JSON.stringify(detail).includes(credential), false);
  });
});

test("detail prose preserves paragraphs and list breaks while stripping active HTML", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "heart" });
    upstream.answerWith(() => json({ title: "A\n title", abstract: '<p>Methods: n=170.</p><p>Results: P<0.05; 95% CI 1.299–1.467.<br>Second line.</p><ul><li>First item</li><li>Second item</li></ul><script>private()</script><style>body{display:none}</style>' }));
    const detail = await service.detail(signed.req, responseHeaders(), "literature", { detailRef: list.items[0].detailRef });
    assert.equal(detail.title, "A title");
    assert.equal(detail.sections[0].text, "Methods: n=170.\n\nResults: P<0.05; 95% CI 1.299–1.467.\nSecond line.\n\nFirst item\n\nSecond item");
    assert.equal(detail.sections[0].text.includes("private"), false);
  });
});

test("drug details retain multilingual elements, nested text and tables as plain text", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "drugs", { query: "aspirin", filters: { source: "FDA" } });
    upstream.answerWith(() => json({ info: { genericNames: "Aspirin", companyName: "Manufacturer" }, list: [{ title: "Usage", elements: [
      { type: "text", content_zh: "", content_na: "<p>Give with water.</p>" },
      { type: "text", content_en: "Do not exceed the prescribed dose.", elements: [{ type: "text", content: "Nested note" }] },
      { type: "table", content: { headers: ["Age", "Dose"], rows: [["Adults", "One tablet"], { header: "Children", value: { content: "Consult a clinician" } }] } },
      { type: "image", content: { url: "https://image.example/image.png" } },
    ] }] }));
    const detail = await service.detail(signed.req, responseHeaders(), "drugs", { detailRef: list.items[0].detailRef });
    assert.equal(detail.title, "Aspirin");
    for (const expected of ["Give with water.", "prescribed dose", "Nested note", "Age", "Adults", "One tablet", "Children", "Consult a clinician"]) assert.ok(detail.sections[0].text.includes(expected), expected);
    assert.equal(detail.sections[0].text.includes("<p>"), false);
    assert.deepEqual(upstream.calls.at(-1).query, { source: "fda", pdfName: "label.pdf" });
  });
});

test("an upstream refusal revokes only this session's search credential and keeps the platform session", async () => {
  await fixture(async ({ config, store, signed }) => {
    const other = await signIn(store, `${credential}-other`);
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(() => json(null, 401));
    await assert.rejects(service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" }), { status: 403, code: "evimed_search_credential_expired" });
    assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, null);
    assert.equal((await store.ensureSessionUser(signed.req, responseHeaders())).user.id, user.id);
    assert.equal((await store.evimedSearchSession(other.req, responseHeaders())).credential, `${credential}-other`);
    await assert.rejects(service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" }), { status: 403, code: "evimed_search_login_required" });
  });
});

test("a search cannot deliver after its session authorization is revoked in flight", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    let release;
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : new Promise(resolve => {
      release = () => resolve(json({ list: [{ id: "1", title: "Result" }] })); ready();
    }));
    const pending = service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    await started;
    await store.clearEvimedSearchCredential(signed.req);
    release();
    await assert.rejects(pending, { status: 403, code: "evimed_search_credential_expired" });
    assert.equal((await store.ensureSessionUser(signed.req, responseHeaders())).user.id, user.id);
  });
});

test("provider errors, body timeouts, oversized JSON and echoed credentials remain bounded", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    for (const [reply, code] of [
      [() => json(null, 429), "evimed_search_rate_limited"],
      [() => new Response("invalid JSON"), "evimed_search_response_invalid"],
      [() => new Response("x".repeat(2 * 1024 * 1024 + 1)), "evimed_search_response_invalid"],
      [() => { throw new DOMException(credential, "TimeoutError"); }, "evimed_search_timeout"],
      [() => new Response(new ReadableStream({ start(controller) { controller.error(new DOMException(credential, "AbortError")); } })), "evimed_search_timeout"],
      [() => { throw new Error(credential); }, "evimed_search_upstream_unavailable"],
    ]) {
      upstream.answerWith(reply);
      await assert.rejects(service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" }), error => error.code === code && !error.message.includes(credential));
    }
    upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : json({ list: [{ id: "1", title: credential, summary: credential, url: "javascript:alert(1)" }] }));
    const result = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    assert.equal(JSON.stringify(result).includes(credential), false); assert.equal(result.items[0].url, null);
  });
});

test("private refusal diagnostics retain only a stage enum, statuses and a generated reason", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" })
      : new Response(JSON.stringify({ code: 500, msg: `请求参数无效 ${credential} private-provider-message` })));
    let failure;
    try { await service.search(signed.req, responseHeaders(), "literature", { query: "private-user-query" }); }
    catch (error) { failure = error; }
    const detail = evimedSearchFailureDetail(failure);
    assert.deepEqual(JSON.parse(detail), { stage: "literature-search", httpStatus: 200, businessCode: 500, success: "missing", reason: "invalid_input" });
    for (const privateValue of [credential, "private-provider-message", "private-user-query", "screen"]) assert.equal(detail.includes(privateValue), false);
    assert.equal(evimedSearchFailureDetail(new Error("untrusted")), "");
  });
});

test("plain clinical thresholds retain comparison symbols while markup is removed", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : json({ list: [
      { id: "threshold", title: '<span title="x > y">Thresholds</span>', summary: "HbA1c < 7%; eGFR > 30 mL/min; p<0.05" },
    ] }));
    const result = await service.search(signed.req, responseHeaders(), "literature", { query: "diabetes" });
    assert.equal(result.items[0].title, "Thresholds");
    assert.equal(result.items[0].summary, "HbA1c < 7%; eGFR > 30 mL/min; p<0.05");
  });
});

test("HTTP routes require an actual session and CSRF, reject arbitrary paths and return no-store", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const notes = [];
    const service = new EvimedSearchService(config, store, { ...upstream, addLibraryNote: async note => { notes.push(note); return { source: { id: "src_note" }, reused: false, changed: true }; } });
    const routes = createEvimedSearchRoutes({ store, service, maxJsonBytes: 16_384 });
    const server = createServer(async (req, res) => {
      try { if (!await routes(req, res)) sendJson(res, 404, { code: "not_found" }); }
      catch (error) { sendJson(res, error.status ?? 500, { code: error.code ?? "internal_error" }); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/evimed-search`;
    const post = (route, headers = {}, body = { query: "aspirin" }) => fetch(`${base}/${route}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    try {
      assert.equal((await post("literature/search")).status, 401);
      assert.equal((await post("literature/search", { Cookie: signed.cookie })).status, 403);
      assert.equal((await post("literature/facets")).status, 401);
      assert.equal((await post("literature/facets", { Cookie: signed.cookie })).status, 403);
      assert.equal((await post("literature/collections", {}, {})).status, 401);
      assert.equal((await post("literature/collections", { Cookie: signed.cookie }, {})).status, 403);
      assert.equal((await post("literature/library", {}, {})).status, 401);
      assert.equal((await post("literature/library", { Cookie: signed.cookie }, {})).status, 403);
      assert.equal((await post("literature/collection")).status, 401);
      assert.equal((await post("literature/fulltext-confirm", { Cookie: signed.cookie })).status, 403);
      assert.equal(upstream.calls.length, 0);
      const headers = { Cookie: signed.cookie, "X-Open-Science-CSRF": signed.session.csrfToken, token: "synthetic-unrelated-browser-token" };
      const response = await post("literature/search", headers);
      assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal((await response.text()).includes(credential), false);
      const collections = await post("literature/collections", headers, {});
      assert.equal(collections.status, 200); assert.equal(collections.headers.get("cache-control"), "no-store");
      const collectionData = (await collections.json()).data;
      assert.equal(collectionData.items[0].collected, true);
      const material = await post("literature/library", headers, { detailRef: collectionData.items[0].detailRef });
      assert.equal(material.status, 200); assert.equal(material.headers.get("cache-control"), "no-store");
      assert.equal((await material.json()).data.source.id, "src_note"); assert.equal(notes[0].user.id, user.id);
      const before = upstream.calls.length;
      assert.equal((await post("trials/collections", headers, {})).status, 404);
      assert.equal((await post("literature/collections", headers, { query: "not a collection filter" })).status, 400);
      assert.equal((await post("literature/collections?token=browser-token", headers, {})).status, 404);
      assert.equal((await fetch(`${base}/literature/collections`, { method: "POST", headers: { ...headers, "content-type": "text/plain" }, body: "{}" })).status, 400);
      assert.equal((await fetch(`${base}/literature/collections`, { headers })).status, 405);
      assert.equal(upstream.calls.length, before);
      const facets = await post("trials/facets", headers, { query: "aspirin", filters: { source: "1" } });
      assert.equal(facets.status, 200); assert.equal(facets.headers.get("cache-control"), "no-store");
      assert.equal((await facets.json()).data.groups[0].key, "source");
      assert.equal((await post("arbitrary/search", headers)).status, 404);
      assert.equal((await post("literature/search?url=https://evil.invalid", headers)).status, 404);
      assert.equal((await fetch(`${base}/literature/search`)).status, 405);
      await store.logout(signed.req);
      assert.equal((await post("literature/search", headers)).status, 401);
      assert.equal((await post("literature/collections", headers, {})).status, 401);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});

test("search actions use session-bound references and the Vue collection methods without guessing missing state", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    for (const category of ["literature", "guidelines", "drugs"]) {
      upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : json({ list: [{ id: "record", pdfName: "label.pdf", source: "FDA", title: "Title", name: "Guide title", genericNames: "Medicine", collectionMark: 0 }] }));
      const list = await service.search(signed.req, responseHeaders(), category, { query: "aspirin" });
      const item = list.items[0];
      assert.equal(item.collected, false); assert.ok(item.actionRef);
      upstream.answerWith(() => json(null));
      const result = await service.action(signed.req, responseHeaders(), category, "collection", { actionRef: item.actionRef, collected: true });
      assert.equal(result.collected, true);
      const sent = upstream.calls.at(-1);
      assert.equal(sent.init.method, category === "literature" ? "POST" : "PUT");
      assert.equal(sent.init.headers.token, credential); assert.equal(sent.init.redirect, "error");
      if (category === "literature") assert.deepEqual(sent.body, { ids: ["record"], status: 1 });
      if (category === "guidelines") assert.deepEqual(sent.body, { excIds: ["Guide title"], exclude: 3, screenId: "screen", starMark: 1, type: "" });
      if (category === "drugs") assert.deepEqual(sent.body, { drugName: "", excId: "label.pdf", exclude: 3, instructionName: "Medicine", screenId: "screen", source: "FDA", starMark: 1, type: "" });
      const other = await signIn(store);
      const before = upstream.calls.length;
      await assert.rejects(service.action(other.req, responseHeaders(), category, "collection", { actionRef: item.actionRef, collected: true }), { code: "evimed_search_reference_invalid" });
      await assert.rejects(service.action(signed.req, responseHeaders(), category, "collection", { actionRef: `${item.actionRef}bad`, collected: true }), { code: "evimed_search_reference_invalid" });
      await assert.rejects(service.action(signed.req, responseHeaders(), category, "collection", { actionRef: item.actionRef, collected: true, url: "https://untrusted.example/" }), { code: "evimed_search_invalid_input" });
      assert.equal(upstream.calls.length, before);
      upstream.answerWith(() => json({ title: "Title" }));
      const detail = await service.detail(signed.req, responseHeaders(), category, { detailRef: item.detailRef });
      assert.equal(detail.collected, null); assert.ok(detail.actionRef); assert.ok(detail.id);
    }
  });
});

test("citations preserve available formats and export only verified files from the fixed provider endpoint", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const actionRefs = [list.items[0].actionRef, list.items[0].actionRef];
    upstream.answerWith(() => json([{ type: "GB/T 7714", content: `<b>A study.</b><br>Next line. ${credential}` }]));
    const citation = await service.action(signed.req, responseHeaders(), "literature", "citations", { actionRefs, format: 0 });
    assert.equal(citation.quotes[0].label, "GB/T 7714"); assert.ok(citation.quotes[0].text.includes("\nNext line."));
    assert.equal(JSON.stringify(citation).includes(credential), false);
    assert.deepEqual(upstream.calls.at(-1).body, { ids: ["paper-1"], type: 0 });
    for (const [format, bytes, mime, extension] of [[1, "PK\u0003\u0004example", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"], [2, "%PDF-1.7\nexample", "application/pdf", "pdf"], [3, "<?xml version=\"1.0\"?><records/>", "application/xml", "xml"]]) {
      upstream.answerWith(() => new Response(bytes, { headers: { "content-type": mime, "content-disposition": "attachment; filename=../../unsafe.exe" } }));
      const result = await service.action(signed.req, responseHeaders(), "literature", "export", { actionRefs, format });
      assert.equal(result.filename, `literature-export.${extension}`); assert.equal(result.contentType, mime);
      assert.equal(Buffer.from(result.base64, "base64").toString(), bytes);
      assert.ok(upstream.calls.at(-1).path.endsWith("/FineScreenController/batchExport"));
    }
    for (const response of [() => new Response("<html>%PDF-1.7</html>", { headers: { "content-type": "text/html" } }), () => new Response(`%PDF-1.7 ${credential}`, { headers: { "content-type": "application/pdf" } }), () => new Response("%PDF-1.7", { headers: { "content-type": "application/pdf", "content-length": String(10 * 1024 * 1024 + 1) } })]) {
      upstream.answerWith(response);
      await assert.rejects(service.action(signed.req, responseHeaders(), "literature", "export", { actionRefs, format: 2 }), { code: "evimed_search_response_invalid" });
    }
    const before = upstream.calls.length;
    await assert.rejects(service.action(signed.req, responseHeaders(), "literature", "export", { actionRefs: Array(21).fill(actionRefs[0]), format: 1 }), { code: "evimed_search_invalid_input" });
    await assert.rejects(service.action(signed.req, responseHeaders(), "guidelines", "citations", { actionRefs, format: 0 }), { code: "evimed_search_invalid_input" });
    assert.equal(upstream.calls.length, before);
  });
});

function fullTextProvider(upstream, state) {
  upstream.answerWith(call => {
    if (call.path.endsWith("/profile/info")) return json({ profileReminderShow: state.profileRequired ?? false });
    if (call.path.endsWith("/fullTextStatus")) return json({ status: state.status ?? 2, url: state.url ?? "https://files.evimed.test/original.pdf" });
    if (call.path.endsWith("/remaining")) return json({ daily: state.daily ?? 1, permanent: 0, unlimited: state.unlimited ?? false });
    if (call.path.endsWith("/getFullText")) { state.status = 1; state.requests = (state.requests ?? 0) + 1; return json(null); }
    if (call.path.endsWith("/addData")) { state.confirmations = (state.confirmations ?? 0) + 1; return state.confirm ? state.confirm() : json(null); }
    throw new Error("Unexpected full text path");
  });
}

test("the signed full-text file route reads only the current public PDF without consuming an allowance", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider();
    const requests = [];
    let response = { status: 200, headers: {}, body: Buffer.from("%PDF-1.7\nsynthetic file\n%%EOF\n") };
    const service = new EvimedSearchService(config, store, { ...upstream, webTransport: async input => { requests.push(input); return response; } });
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const state = { confirmations: 0 };
    fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef: list.items[0].actionRef });
    const read = (req = signed.req, category = "literature", offerRef = offer.offerRef) => service.action(req, responseHeaders(), category, "fulltext-file", { offerRef });
    const staged = await read();
    assert.equal(staged.bytes.length, response.body.length + 28);
    assert.equal(staged.bytes.includes(response.body), false);
    assert.ok(staged.fileRef);
    for (const result of [offer, ...await Promise.all(["fulltext-status", "fulltext-request"].map(action =>
      service.action(signed.req, responseHeaders(), "literature", action, { actionRef: list.items[0].actionRef })))]) {
      assert.equal(result.url, null);
      assert.equal(result.canDownload, true);
      assert.ok(!JSON.stringify(result).includes("files.evimed.test"));
    }
    assert.equal(state.confirmations, 0);
    assert.deepEqual(requests[0].headers, { accept: "application/pdf, application/octet-stream" });
    assert.equal(requests[0].maxBytes, 50 * 1024 * 1024);
    const other = await signIn(store);
    await assert.rejects(read(other.req), { code: "evimed_search_reference_invalid" });
    await assert.rejects(read(signed.req, "guidelines"), { code: "evimed_search_reference_invalid" });
    state.url = "https://files.evimed.test/new.pdf";
    await assert.rejects(read(), { code: "evimed_search_download_cost_changed" });
    state.url = "https://files.evimed.test/original.pdf";
    const session = await store.evimedSearchSession(signed.req, responseHeaders());
    const expired = sealEvimedSearchReference(config, session, "literature:download", { actionRef: list.items[0].actionRef, until: String(Date.now() - 1) });
    await assert.rejects(read(signed.req, "literature", expired), { code: "evimed_search_download_cost_changed" });
    response = { status: 302, headers: { location: "http://127.0.0.1/private" }, body: Buffer.alloc(0) };
    await assert.rejects(read(), { code: "evimed_search_download_unavailable" });
    response = { status: 302, headers: { location: "http://files.evimed.test/original.pdf" }, body: Buffer.alloc(0) };
    await assert.rejects(read(), { code: "evimed_search_download_unavailable" });
    response = { status: 200, headers: {}, body: Buffer.from("<html>not a PDF</html>") };
    await assert.rejects(read(), { code: "evimed_search_download_unavailable" });
    response = { status: 200, headers: {}, body: Buffer.from("%PDF-1.7\ntruncated") };
    await assert.rejects(read(), { code: "evimed_search_download_unavailable" });
    response = { status: 200, headers: { "content-length": "1024" }, body: Buffer.from("%PDF-1.7\n%%EOF") };
    await assert.rejects(read(), { code: "evimed_search_download_unavailable" });
    response = { status: 200, headers: {}, body: Buffer.from(`%PDF-1.7\n${credential}\n%%EOF`) };
    await assert.rejects(read(), { code: "evimed_search_download_unavailable" });
    response = { status: 200, headers: {}, body: Buffer.alloc(50 * 1024 * 1024 + 1) };
    await assert.rejects(read(), { code: "evimed_search_download_too_large" });
    assert.equal(state.confirmations, 0);
  });
});

test("disconnect aborts a full-text file read without consuming the allowance", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider();
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const service = new EvimedSearchService(config, store, { ...upstream, webTransport: async ({ signal }) => {
      started();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    } });
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const state = { confirmations: 0 }; fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef: list.items[0].actionRef });
    const req = Object.assign(new EventEmitter(), signed.req);
    const pending = service.action(req, responseHeaders(), "literature", "fulltext-file", { offerRef: offer.offerRef });
    await ready; req.emit("aborted");
    await assert.rejects(pending, { code: "evimed_search_file_read_failed" });
    assert.equal(state.confirmations, 0);
  });
});

test("the HTTP file route stages ciphertext and unlocks it only after session-bound entitlement confirmation", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider();
    const bytes = Buffer.from("%PDF-1.7\nverified file\n%%EOF\n");
    const service = new EvimedSearchService(config, store, { ...upstream, webTransport: async () => ({ status: 200, headers: {}, body: bytes }) });
    const item = (await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" })).items[0];
    const state = { confirmations: 0 }; fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef: item.actionRef });
    const routes = createEvimedSearchRoutes({ store, service, maxJsonBytes: 16_384 });
    const server = createServer(async (req, res) => {
      try { if (!await routes(req, res)) sendJson(res, 404, { code: "not_found" }); }
      catch (error) { sendJson(res, error.status ?? 500, { code: error.code ?? "internal_error" }); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/evimed-search/literature/fulltext-file`;
      const post = headers => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ offerRef: offer.offerRef }) });
      assert.equal((await post({ Cookie: signed.cookie })).status, 403);
      const result = await post({ Cookie: signed.cookie, "X-Open-Science-CSRF": signed.session.csrfToken });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("content-type"), "application/octet-stream");
      assert.equal(result.headers.get("content-length"), String(bytes.length + 28));
      assert.equal(result.headers.get("cache-control"), "no-store");
      const encrypted = Buffer.from(await result.arrayBuffer());
      assert.equal(encrypted.includes(bytes), false);
      const fileRef = result.headers.get("x-evimed-file-ref");
      assert.ok(fileRef);
      const fileSha256 = createHash("sha256").update(encrypted).digest("hex");
      const payload = { offerRef: offer.offerRef, fileRef, fileSha256 };
      const confirm = (req, body) => service.action(req, responseHeaders(), "literature", "fulltext-confirm", body);
      const other = await signIn(store);
      await assert.rejects(confirm(other.req, payload), { code: "evimed_search_reference_invalid" });
      await assert.rejects(confirm(signed.req, { ...payload, fileSha256: "0".repeat(64) }), { code: "evimed_search_invalid_input" });
      const next = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef: item.actionRef });
      await assert.rejects(confirm(signed.req, { ...payload, offerRef: next.offerRef }), { code: "evimed_search_invalid_input" });
      state.daily = 0;
      await assert.rejects(confirm(signed.req, payload), { code: "evimed_search_download_cost_changed" });
      assert.equal(state.confirmations, 0);
      state.daily = 1;
      const [unlocked, retry] = await Promise.all([confirm(signed.req, payload), confirm(signed.req, payload)]);
      assert.deepEqual(unlocked, retry);
      assert.equal(state.confirmations, 1);
      const key = await webcrypto.subtle.importKey("raw", Buffer.from(unlocked.fileKey, "base64"), "AES-GCM", false, ["decrypt"]);
      const plain = await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: encrypted.subarray(0, 12) }, key, encrypted.subarray(12));
      assert.deepEqual(Buffer.from(plain), bytes);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});

test("full text offers are read-only and confirmation alone consumes the disclosed allowance once", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const actionRef = list.items[0].actionRef;
    const state = { daily: 1, status: 2, confirmations: 0 };
    fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef });
    assert.equal(offer.kind, "free"); assert.equal(offer.amount, 0); assert.equal(offer.filename, "Study.pdf");
    assert.ok(offer.offerRef); assert.equal(state.confirmations, 0);
    const before = upstream.calls.length;
    const other = await signIn(store);
    await assert.rejects(service.action(other.req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: offer.offerRef }), { code: "evimed_search_reference_invalid" });
    await assert.rejects(service.action(signed.req, responseHeaders(), "guidelines", "fulltext-confirm", { offerRef: offer.offerRef }), { code: "evimed_search_reference_invalid" });
    assert.equal(upstream.calls.length, before);
    const results = await Promise.all([service.action(signed.req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: offer.offerRef }), service.action(signed.req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: offer.offerRef })]);
    assert.deepEqual(results, [{ approved: true }, { approved: true }]); assert.equal(state.confirmations, 1);
    assert.deepEqual(upstream.calls.find(call => call.path.endsWith("/addData")).query, { dataId: "paper-1", type: "1", name: "Study" });
    assert.equal(upstream.calls.some(call => /download\/(use|consume)|bean\/consume/.test(call.path)), false);
  });
});

test("download confirmation refuses changed terms, identity requirements, cancellation and expired offers before charging", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "guidelines", { query: "aspirin" });
    const actionRef = list.items[0].actionRef;
    const state = { daily: 1, status: 2, confirmations: 0, profileRequired: false, url: "https://files.evimed.test/original.pdf" };
    fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "guidelines", "fulltext-offer", { actionRef });
    state.daily = 0;
    await assert.rejects(service.action(signed.req, responseHeaders(), "guidelines", "fulltext-confirm", { offerRef: offer.offerRef }), { code: "evimed_search_download_cost_changed" });
    const paid = await service.action(signed.req, responseHeaders(), "guidelines", "fulltext-offer", { actionRef });
    assert.equal(paid.amount, 4); assert.equal(paid.kind, "beans");
    state.url = "https://files.evimed.test/changed.pdf";
    await assert.rejects(service.action(signed.req, responseHeaders(), "guidelines", "fulltext-confirm", { offerRef: paid.offerRef }), { code: "evimed_search_download_cost_changed" });
    state.url = offer.url; state.daily = 1; state.profileRequired = true;
    await assert.rejects(service.action(signed.req, responseHeaders(), "guidelines", "fulltext-confirm", { offerRef: offer.offerRef }), { code: "evimed_search_profile_required" });
    state.profileRequired = false;
    await assert.rejects(service.action({ ...signed.req, aborted: true }, responseHeaders(), "guidelines", "fulltext-confirm", { offerRef: offer.offerRef }), { code: "evimed_search_action_cancelled" });
    const session = await store.evimedSearchSession(signed.req, responseHeaders());
    const expired = sealEvimedSearchReference(config, session, "guidelines:download", { actionRef, amount: "0", until: String(Date.now() - 1), fileDigest: "irrelevant" });
    await assert.rejects(service.action(signed.req, responseHeaders(), "guidelines", "fulltext-confirm", { offerRef: expired }), { code: "evimed_search_download_cost_changed" });
    assert.equal(state.confirmations, 0);
    state.status = 5; state.daily = 0;
    const owned = await service.action(signed.req, responseHeaders(), "guidelines", "fulltext-offer", { actionRef });
    assert.equal(owned.kind, "owned"); assert.equal(owned.amount, 0);
    await service.action(signed.req, responseHeaders(), "guidelines", "fulltext-confirm", { offerRef: owned.offerRef });
    assert.equal(state.confirmations, 0);
  });
});

test("full text requests are explicit, status refresh is read-only and unsafe file URLs never leave the boundary", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "drugs", { query: "aspirin", filters: { source: "FDA" } });
    const actionRef = list.items[0].actionRef;
    const state = { status: 0, requests: 0, url: "" };
    fullTextProvider(upstream, state);
    const status = await service.action(signed.req, responseHeaders(), "drugs", "fulltext-status", { actionRef });
    assert.equal(status.canRequest, true); assert.equal(state.requests, 0);
    await service.action(signed.req, responseHeaders(), "drugs", "fulltext-request", { actionRef });
    assert.equal(state.requests, 1);
    assert.deepEqual(upstream.calls.find(call => call.path.endsWith("/getFullText")).query, { dataId: "label.pdf", type: "3", source: "fda" });
    await service.action(signed.req, responseHeaders(), "drugs", "fulltext-request", { actionRef });
    assert.equal(state.requests, 1);
    for (const url of ["http://localhost/private", "http://127.0.0.1/private", "http://10.0.0.1/private", "https://files.evimed.test/file?token=private", "javascript:alert(1)", `https://files.evimed.test/${credential}`]) {
      state.url = url;
      assert.equal((await service.action(signed.req, responseHeaders(), "drugs", "fulltext-status", { actionRef })).url, null);
    }
  });
});

test("an unknown consuming response blocks queued retries until ownership is confirmed", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const actionRef = list.items[0].actionRef;
    const state = { status: 2, daily: 1, confirmations: 0, confirm: () => { throw new Error("Synthetic network loss after the provider consumed the allowance"); } };
    fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef });
    const results = await Promise.allSettled([service.action(signed.req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: offer.offerRef }), service.action(signed.req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: offer.offerRef })]);
    assert.ok(results.every(result => result.status === "rejected" && result.reason.code === "evimed_search_download_confirmation_pending"));
    assert.equal(state.confirmations, 1);
    await assert.rejects(service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef }), { code: "evimed_search_download_confirmation_pending" });
    state.status = 5;
    const owned = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef });
    assert.equal(owned.kind, "owned");
    assert.deepEqual(await service.action(signed.req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: owned.offerRef }), { approved: true });
    assert.equal(state.confirmations, 1);
  });
});

test("a disconnect during the final session check cannot consume an allowance", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const state = { confirmations: 0 };
    fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef: list.items[0].actionRef });
    const req = { ...signed.req, aborted: false };
    const confirmSession = service.confirmSession.bind(service);
    service.confirmSession = async (...args) => { await confirmSession(...args); req.aborted = true; };
    await assert.rejects(service.action(req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: offer.offerRef }), { code: "evimed_search_action_cancelled" });
    assert.equal(state.confirmations, 0);
  });
});

test("an offer that expires during the final authorization check cannot consume an allowance", async context => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const state = { confirmations: 0 };
    fullTextProvider(upstream, state);
    const offer = await service.action(signed.req, responseHeaders(), "literature", "fulltext-offer", { actionRef: list.items[0].actionRef });
    const afterExpiry = Date.now() + 6 * 60_000;
    const confirmSession = service.confirmSession.bind(service);
    service.confirmSession = async (...args) => { await confirmSession(...args); context.mock.method(Date, "now", () => afterExpiry); };
    try {
      await assert.rejects(service.action(signed.req, responseHeaders(), "literature", "fulltext-confirm", { offerRef: offer.offerRef }), { code: "evimed_search_download_cost_changed" });
      assert.equal(state.confirmations, 0);
    } finally { context.mock.restoreAll(); }
  });
});

// ───────────────────────── rev-1101: a 403 is that request's refusal, a 401 is the authorization going ─────────────────────────

const forbiddenReplies = [
  ["HTTP 403", () => new Response("{}", { status: 403 })],
  ["HTTP 200 carrying code 403", () => json(null, 403)],
];

test("an upstream 403 on a search is a permission error of that request and keeps the credential; a 401 still ends it", async () => {
  for (const [label, reply] of forbiddenReplies) {
    await fixture(async ({ config, store, signed }) => {
      const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
      upstream.answerWith(call => call.path.endsWith("/screen") ? json({ screenId: "screen" }) : reply());
      const refused = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" }).then(() => null, error => error);
      assert.equal(refused?.code, "evimed_search_forbidden", label);
      assert.equal(refused.status, 403);
      assert.match(evimedSearchFailureDetail(refused), /"reason":"permission"/, label);
      assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, credential, `${label}: the credential stays`);
      // The same account's next search works: nothing forced a sign-in.
      upstream.answerWith(undefined);
      assert.equal((await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" })).category, "literature", label);
    });
  }
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(() => new Response("{}", { status: 401 }));
    await assert.rejects(service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" }), { status: 403, code: "evimed_search_credential_expired" });
    assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, null);
  });
});

test("one facet the account may not use is unavailable to it and does not end the request or the sign-in", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    upstream.answerWith(call => {
      if (call.path.endsWith("/screen")) return json({ screenId: "screen" });
      if (call.path.endsWith("/chart")) return json({ name: [2026], value: [3] });
      if (call.path.endsWith("/leftSidebarP")) return new Response("{}", { status: 403 });
      if (call.path.endsWith("/leftSidebarIc")) return json(null, 403);
      if (call.path.endsWith("/leftSidebarMiddle")) return json({ middle: [{ name: "Trial", value: "2" }] });
      return json({ journal: { journalA: 10 }, bottom: {}, ic: {} });
    });
    const result = await service.facets(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    assert.deepEqual(result.timeline, [{ year: 2026, count: 3 }]);
    assert.deepEqual(result.unavailable.sort(), ["ic", "p"]);
    assert.ok(result.groups.some(group => group.key === "articleType"), "the other groups are there");
    assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, credential, "the sign-in is kept");
  });
});

test("an export the account may not make is a permission error and keeps the credential; an expired one ends it", async () => {
  await fixture(async ({ config, store, signed }) => {
    const upstream = provider(); const service = new EvimedSearchService(config, store, upstream);
    const list = await service.search(signed.req, responseHeaders(), "literature", { query: "aspirin" });
    const actionRefs = [list.items[0].actionRef];
    for (const reply of [
      () => new Response("{}", { status: 403 }),
      () => new Response(JSON.stringify({ code: 403 }), { headers: { "content-type": "application/json" } }),
    ]) {
      upstream.answerWith(reply);
      await assert.rejects(service.action(signed.req, responseHeaders(), "literature", "export", { actionRefs, format: 2 }), { status: 403, code: "evimed_search_forbidden" });
      assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, credential);
    }
    upstream.answerWith(() => new Response("{}", { status: 401 }));
    await assert.rejects(service.action(signed.req, responseHeaders(), "literature", "export", { actionRefs, format: 2 }), { code: "evimed_search_credential_expired" });
    assert.equal((await store.evimedSearchSession(signed.req, responseHeaders())).credential, null);
  });
});
