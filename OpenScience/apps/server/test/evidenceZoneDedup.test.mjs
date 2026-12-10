import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { EvidenceZoneCreation } from "../src/evidenceZoneCreation.mjs";
import {
  bigramSimilarity,
  cosineSimilarity,
  createEvidenceZoneDedup,
  sanitizeLegacyTopicTitle,
} from "../src/evidenceZoneDedup.mjs";
import {
  EVIDENCE_ZONE_DEDUP_INTERNAL_PATH,
  createEvidenceZoneDedupRoutes,
} from "../src/evidenceZoneDedupRoutes.mjs";

function mockJsonRequest({ method = "POST", url = EVIDENCE_ZONE_DEDUP_INTERNAL_PATH, headers = {}, body = undefined }) {
  const payload = body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))];
  const req = Readable.from(payload);
  /** @type {any} */ (req).method = method;
  /** @type {any} */ (req).url = url;
  /** @type {any} */ (req).headers = headers;
  return req;
}

function mockResponse() {
  /** @type {Record<string, string>} */
  const headers = {};
  let statusCode = 0;
  let rawBody = "";
  return {
    setHeader(name, value) { headers[String(name).toLowerCase()] = String(value); },
    writeHead(status, extra = {}) {
      statusCode = status;
      for (const [k, v] of Object.entries(extra)) headers[k.toLowerCase()] = String(v);
    },
    end(chunk = "") { rawBody += String(chunk); },
    get statusCode() { return statusCode; },
    get headers() { return headers; },
    json() { return JSON.parse(rawBody); },
  };
}

test("sanitizeLegacyTopicTitle, cosineSimilarity and bigramSimilarity handle edge cases cleanly", () => {
  assert.equal(sanitizeLegacyTopicTitle("GLP-1 与肥胖管理（2026）！"), "GLP1与肥胖管理2026");
  assert.equal(sanitizeLegacyTopicTitle("a".repeat(50)).length, 32);
  assert.equal(sanitizeLegacyTopicTitle("   ---   "), "");
  assert.equal(Math.round(cosineSimilarity([1, 0], [1, 0]) * 1000) / 1000, 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1], [1, 2]), 0);
  assert.equal(bigramSimilarity("glp1肥胖管理", "glp1肥胖管理"), 1);
  assert.ok(bigramSimilarity("glp1肥胖管理", "glp1肥胖管理临床") > 0.7);
});

test("createEvidenceZoneDedup detects Layer 1 exact matches across PG, MySQL and synced pairs", async () => {
  const database = {
    async query() {
      return {
        rows: [
          { id: "ez_pg_1", title: "GLP-1 与肥胖管理", definition: { keywords: [{ label: "GLP-1" }, { label: "肥胖" }] } },
          { id: "ez_pg_2", title: "ADC 治疗乳腺癌", definition: { keywords: [{ label: "ADC" }, { label: "乳腺癌" }] } },
        ],
      };
    },
  };
  const syncStore = {
    async listActiveMappings() {
      return [{ pgZoneId: "ez_pg_2", mysqlTopicId: "502", canonicalKey: "adc治疗乳腺癌", syncState: "synced" }];
    },
  };
  const mysqlAdapter = {
    async listPublicTopics() {
      return [
        { id: "502", title: "ADC治疗乳腺癌", description: "乳腺癌 ADC 循证" },
        { id: "929", title: "PD1肺癌免疫治疗", description: "非小细胞肺癌免疫治疗" },
      ];
    },
  };
  const dedup = createEvidenceZoneDedup({ database, syncStore: /** @type {any} */ (syncStore), mysqlAdapter });

  const pgHit = await dedup.check({ title: "glp-1 与 肥胖管理！" });
  assert.equal(pgHit.duplicated, true);
  assert.equal(pgHit.level, "exact");
  assert.equal(pgHit.exactMatch?.source, "pg");
  assert.equal(pgHit.exactMatch?.pgZoneId, "ez_pg_1");

  const bothHit = await dedup.check({ title: "ADC 治疗乳腺癌" });
  assert.equal(bothHit.duplicated, true);
  assert.equal(bothHit.exactMatch?.source, "both");
  assert.equal(bothHit.exactMatch?.mysqlTopicId, "502");

  const mysqlHit = await dedup.check({ title: "PD-1 肺癌免疫治疗" });
  assert.equal(mysqlHit.duplicated, true);
  assert.equal(mysqlHit.level, "exact");
  assert.equal(mysqlHit.exactMatch?.source, "mysql");
  assert.equal(mysqlHit.exactMatch?.pgZoneId, null);
  assert.equal(mysqlHit.exactMatch?.mysqlTopicId, "929");

  const selfExcluded = await dedup.check({ title: "PD-1 肺癌免疫治疗", excludeMysqlTopicId: "929" });
  assert.equal(selfExcluded.duplicated, false);
  assert.equal(selfExcluded.level, "none");
});

test("createEvidenceZoneDedup uses embedDocuments for Layer 2 semantic matching and respects configured=false", async () => {
  const database = {
    async query() {
      return { rows: [{ id: "ez_pg_1", title: "胰高血糖素样肽1减重", definition: { keywords: [{ label: "司美格鲁肽" }] } }] };
    },
  };
  const syncStore = { async listActiveMappings() { return []; } };

  let embedCalls = 0;
  const embedder = {
    configured: true,
    async embedDocuments(texts) {
      embedCalls += 1;
      return texts.map((text) => (text.includes("减重") || text.includes("肥胖") ? [0.99, 0.14] : [0, 1]));
    },
  };
  const dedup = createEvidenceZoneDedup({ database, syncStore: /** @type {any} */ (syncStore), embedder });
  const semantic = await dedup.check({ title: "GLP-1 肥胖干预" });
  assert.equal(embedCalls, 1);
  assert.equal(semantic.duplicated, true);
  assert.equal(semantic.level, "semantic");
  assert.equal(semantic.semanticMatches[0]?.pgZoneId, "ez_pg_1");
  assert.ok((semantic.semanticMatches[0]?.score ?? 0) >= 0.95);

  let unconfiguredCalls = 0;
  const unconfiguredDedup = createEvidenceZoneDedup({
    database,
    syncStore: /** @type {any} */ (syncStore),
    embedder: { configured: false, async embedDocuments() { unconfiguredCalls += 1; return []; } },
  });
  const noEmbed = await unconfiguredDedup.check({ title: "完全无关的新课题" });
  assert.equal(unconfiguredCalls, 0);
  assert.equal(noEmbed.duplicated, false);
});

test("createEvidenceZoneDedupRoutes enforces Bearer token auth and returns 200 on valid check", async () => {
  const dedup = createEvidenceZoneDedup({
    database: { async query() { return { rows: [{ id: "ez_1", title: "糖尿病肾病", definition: {} }] }; } },
    syncStore: /** @type {any} */ ({ async listActiveMappings() { return []; } }),
  });

  const disabledRoute = createEvidenceZoneDedupRoutes({ dedup, token: "" });
  assert.equal(await disabledRoute(mockJsonRequest({ url: "/api/other" }), mockResponse()), false);
  await assert.rejects(
    () => disabledRoute(mockJsonRequest({ body: { title: "糖尿病肾病" } }), mockResponse()),
    (err) => err.status === 404 && err.code === "not_found",
  );

  const route = createEvidenceZoneDedupRoutes({ dedup, token: "secret-internal-token" });
  await assert.rejects(
    () => route(mockJsonRequest({ method: "GET", headers: { authorization: "Bearer secret-internal-token" } }), mockResponse()),
    (err) => err.status === 405,
  );
  await assert.rejects(
    () => route(mockJsonRequest({ headers: { authorization: "Bearer wrong-token" }, body: { title: "糖尿病肾病" } }), mockResponse()),
    (err) => err.status === 401 && err.code === "unauthorized",
  );
  await assert.rejects(
    () => route(mockJsonRequest({ headers: { authorization: "Bearer secret-internal-token" }, body: { title: "   " } }), mockResponse()),
    (err) => err.status === 400 && err.code === "evidence_invalid",
  );

  const res = mockResponse();
  const handled = await route(
    mockJsonRequest({
      headers: { authorization: "Bearer secret-internal-token", "content-type": "application/json" },
      body: { title: "糖尿病肾病" },
    }),
    res,
  );
  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().data.duplicated, true);
  assert.equal(res.json().data.level, "exact");
  assert.equal(res.json().data.exactMatch.pgZoneId, "ez_1");
});

function createZoneCreationHarness({ dedupResult = null } = {}) {
  /** @type {Map<string, { revision: number, payload: any }>} */
  const docs = new Map();
  /** @type {Map<string, any>} */
  const zones = new Map();
  /** @type {string[]} */
  const externalCalls = [];
  /** @type {any[]} */
  const dedupCalls = [];
  /** @type {any[]} */
  const syncedPairs = [];
  /** @type {any[]} */
  const enqueuedPending = [];

  const documents = {
    async get(userId, kind, key) { return docs.get(`${userId}:${kind}:${key}`) ?? null; },
    async put(userId, kind, key, payload, { expectedRevision }) {
      const k = `${userId}:${kind}:${key}`;
      const existing = docs.get(k);
      const rev = existing?.revision ?? 0;
      if (rev !== expectedRevision) throw new Error("unexpected_revision");
      const next = { revision: rev + 1, payload: structuredClone(payload) };
      docs.set(k, next);
      return next;
    },
  };
  const writes = {
    async create(_user, draft) {
      const id = `ez_created_${draft.requestId}`;
      zones.set(id, { id, title: draft.title, canEdit: true, state: draft.published ? "published" : "draft" });
      return { id };
    },
  };
  const reads = {
    async detail(_user, zoneId) {
      const zone = [...zones.values()][0] ?? null;
      return zone ? { zone: { ...zone, id: zoneId } } : null;
    },
  };
  const external = {
    account: {
      async session() { return { userId: "u_1" }; },
      async confirmSession() {},
    },
    async execute(_req, _res, action) {
      externalCalls.push(action);
      if (action === "create-permission") return 1;
      if (action === "create") return { id: "8888" };
      return null;
    },
  };
  const links = {
    async get() { return null; },
    async put(_user, zoneId, topicId) { return { zoneId, topicId, zoneTitle: "测试专区", topicTitle: "测试专区" }; },
  };
  const syncStore = {
    async upsertSyncedPair(pair) { syncedPairs.push(pair); return { status: "synced" }; },
    async enqueuePendingMysql(item) { enqueuedPending.push(item); return { status: "queued" }; },
  };
  const dedup = {
    async check(input) {
      dedupCalls.push(input);
      return dedupResult ?? { duplicated: false, level: "none", canonicalKey: "k", exactMatch: null, semanticMatches: [] };
    },
  };

  const service = new EvidenceZoneCreation({ documents, writes, reads, external, links, syncStore, dedup });
  return { service, externalCalls, dedupCalls, syncedPairs, enqueuedPending };
}

const VALID_ZONE_DEF = {
  type: "disease-strategy",
  keywords: [{ label: "肥胖", terms: ["肥胖", "obesity"] }],
  perspective: null,
  scope: "肥胖临床管理",
  include: "",
  exclude: "",
  excludeTerms: [],
  specialties: [],
  group: "肥胖",
};

test("EvidenceZoneCreation skips dedup and sync for private drafts, blocks PG dupes, and reuses MySQL exact match", async () => {
  const ctx = { req: {}, res: {}, guard: async () => {} };
  const user = { id: "u_1" };

  // 1. Private draft: never touches dedup or syncStore
  const privateHarness = createZoneCreationHarness({
    dedupResult: { duplicated: true, level: "exact", canonicalKey: "x", exactMatch: { pgZoneId: "ez_existing", mysqlTopicId: null, title: "私有草稿", canonicalKey: "x", score: 1, source: "pg" }, semanticMatches: [] },
  });
  await privateHarness.service.create(user, {
    requestId: "req_private_001",
    zone: { title: "私有草稿", definition: VALID_ZONE_DEF, published: false },
  }, ctx);
  assert.equal(privateHarness.dedupCalls.length, 0);
  assert.equal(privateHarness.syncedPairs.length, 0);
  assert.equal(privateHarness.enqueuedPending.length, 0);

  // 2. Public zone duplicating existing PG zone -> 409 evidence_zone_duplicate
  const pgDupHarness = createZoneCreationHarness({
    dedupResult: { duplicated: true, level: "exact", canonicalKey: "x", exactMatch: { pgZoneId: "ez_existing", mysqlTopicId: "100", title: "GLP-1 减重", canonicalKey: "x", score: 1, source: "both" }, semanticMatches: [] },
  });
  await assert.rejects(
    () => pgDupHarness.service.create(user, {
      requestId: "req_public_dup_002",
      zone: { title: "GLP-1 减重", definition: VALID_ZONE_DEF, published: true },
    }, ctx),
    (err) => err.status === 409 && err.code === "evidence_zone_duplicate",
  );

  // 3. Public zone matching existing legacy MySQL topic -> binds directly without calling external create
  const mysqlReuseHarness = createZoneCreationHarness({
    dedupResult: { duplicated: true, level: "exact", canonicalKey: "x", exactMatch: { pgZoneId: null, mysqlTopicId: "929", title: "旧站同名专区", canonicalKey: "x", score: 1, source: "mysql" }, semanticMatches: [] },
  });
  await mysqlReuseHarness.service.create(user, {
    requestId: "req_mysql_reuse_003",
    zone: { title: "旧站同名专区", definition: VALID_ZONE_DEF, published: true },
  }, ctx);
  assert.equal(mysqlReuseHarness.externalCalls.includes("create"), false);
  assert.equal(mysqlReuseHarness.syncedPairs.length, 1);
  assert.equal(mysqlReuseHarness.syncedPairs[0].mysqlTopicId, "929");

  // 4. Brand-new public native-only zone -> enqueues pending_mysql
  const freshPublicHarness = createZoneCreationHarness();
  await freshPublicHarness.service.create(user, {
    requestId: "req_public_new_004",
    zone: { title: "全新公开专区", definition: VALID_ZONE_DEF, published: true },
  }, ctx);
  assert.equal(freshPublicHarness.enqueuedPending.length, 1);
  assert.equal(freshPublicHarness.enqueuedPending[0].pgTitle, "全新公开专区");
});
