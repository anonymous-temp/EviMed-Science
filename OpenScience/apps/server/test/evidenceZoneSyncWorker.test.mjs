import assert from "node:assert/strict";
import test from "node:test";
import { planInitialAlignment } from "../../../scripts/ops/sync-evidence-zones-init.mjs";
import { createEvidenceZoneDedup } from "../src/evidenceZoneDedup.mjs";
import {
  EvidenceZoneSyncApiError,
  createEvidenceZoneSyncClient,
} from "../src/evidenceZoneSyncClient.mjs";
import { canonicalZoneKey } from "../src/evidenceZoneSyncStore.mjs";
import { createEvidenceZoneSyncWorker } from "../src/evidenceZoneSyncWorker.mjs";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("createEvidenceZoneSyncClient runs auth + moderation gates, refreshes on 401, and calls topic/create with type=2", async () => {
  const unconfigured = createEvidenceZoneSyncClient({ config: {} });
  assert.equal(unconfigured.configured, false);
  await assert.rejects(() => unconfigured.createLegacyTopic({ title: "测试" }), (err) => err.code === "evidence_zone_sync_unconfigured");

  /** @type {Array<{ url: string, method: string, token: string, formEntries?: Record<string, string> }>} */
  const calls = [];
  let authAttempts = 0;

  /** @type {typeof fetch} */
  const fakeFetch = async (input, init = {}) => {
    const url = String(input);
    const method = String(init.method ?? "GET");
    const headers = /** @type {Record<string, string>} */ (init.headers ?? {});
    /** @type {Record<string, string> | undefined} */
    let formEntries;
    if (init.body instanceof FormData) {
      formEntries = {};
      for (const [k, v] of init.body.entries()) {
        formEntries[k] = typeof v === "string" ? v : `<blob:${v.type}:${v.size}>`;
      }
    }
    calls.push({ url, method, token: headers.token ?? "", formEntries });

    if (url.endsWith("/login")) {
      return jsonResponse({ code: 200, data: { token: "fresh-token" } });
    }
    if (url.includes("topic/auth")) {
      authAttempts += 1;
      if (authAttempts === 1) return jsonResponse({ code: 401, msg: "expired" }, 401);
      return jsonResponse({ code: 200, data: 1 });
    }
    if (url.includes("sensitive/text")) {
      return jsonResponse({ code: 200, data: { outcome: true } });
    }
    if (url.includes("sensitive/img")) {
      return jsonResponse({ code: 200, data: { msg: "合规" } });
    }
    if (url.includes("topic/create")) {
      return jsonResponse({ code: 200, data: { id: 1042 } });
    }
    return jsonResponse({ code: 404 }, 404);
  };

  const client = createEvidenceZoneSyncClient({
    credentials: {
      apiBaseUrl: "https://legacy.evimed.test/",
      token: "stale-token",
      loginUrl: "https://legacy.evimed.test/login",
      username: "sync_bot",
      password: "secret",
    },
    fetchImpl: fakeFetch,
  });

  assert.equal(client.configured, true);
  const created = await client.createLegacyTopic({ title: "GLP-1 与肥胖管理", describe: "临床循证证据" });
  assert.deepEqual(created, { mysqlTopicId: "1042", mysqlTitle: "GLP1与肥胖管理" });

  const createCall = calls.find((c) => c.url.includes("topic/create"));
  assert.ok(createCall);
  assert.equal(createCall.method, "POST");
  assert.equal(createCall.token, "fresh-token");
  assert.equal(createCall.formEntries?.title, "GLP1与肥胖管理");
  assert.equal(createCall.formEntries?.type, "2");
  assert.equal(createCall.formEntries?.isPub, "0");
  assert.equal(createCall.formEntries?.publishAuth, "0");
  assert.equal(createCall.formEntries?.cardCorrelation, "0");
  assert.match(createCall.formEntries?.image ?? "", /^<blob:image\/png:/);
});

test("createEvidenceZoneSyncClient marks post-send topic/create transport failure as uncertain (never blindly retried)", async () => {
  /** @type {typeof fetch} */
  const fakeFetch = async (input) => {
    const url = String(input);
    if (url.includes("topic/auth")) return jsonResponse({ code: 200, data: 1 });
    if (url.includes("sensitive/text")) return jsonResponse({ code: 200, data: { outcome: true } });
    if (url.includes("sensitive/img")) return jsonResponse({ code: 200, data: { msg: "合规" } });
    if (url.includes("topic/create")) throw new Error("socket hang up");
    return jsonResponse({ code: 404 }, 404);
  };

  const client = createEvidenceZoneSyncClient({
    credentials: { apiBaseUrl: "https://legacy.evimed.test/", token: "tok" },
    fetchImpl: fakeFetch,
  });

  await assert.rejects(
    () => client.createLegacyTopic({ title: "心脏瓣膜病" }),
    (err) => err instanceof EvidenceZoneSyncApiError && err.uncertain === true && err.retryable === false,
  );
});

test("createEvidenceZoneSyncClient generates cover via createPicture?title= and falls back to default PNG if moderation rejects it", async () => {
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  /** @type {Array<{ url: string, imageMime?: string, imageName?: string }>} */
  const uploaded = [];
  let rejectGeneratedImg = false;

  /** @type {typeof fetch} */
  const fakeFetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("topic/auth")) return jsonResponse({ code: 200, data: 1 });
    if (url.includes("sensitive/text")) return jsonResponse({ code: 200, data: { outcome: true } });
    if (url.includes("knowledge-card/createPicture")) {
      assert.equal(new URL(url).searchParams.get("title"), "SGLT2 抑制剂治疗心衰");
      return new Response("https://oss.example.test/generated-512.jpg\n", { status: 200 });
    }
    if (url.includes("sensitive/img")) {
      const img = init.body instanceof FormData ? init.body.get("img") : null;
      const isJpeg = img instanceof File && img.type === "image/jpeg";
      if (rejectGeneratedImg && isJpeg) return jsonResponse({ code: 200, data: { msg: "违规" } });
      return jsonResponse({ code: 200, data: { msg: "合规" } });
    }
    if (url.includes("topic/create")) {
      const img = init.body instanceof FormData ? init.body.get("img") ?? init.body.get("image") : null;
      uploaded.push({
        url,
        imageMime: img instanceof Blob ? img.type : "",
        imageName: img instanceof File ? img.name : "",
      });
      return jsonResponse({ code: 200, data: { id: 2088 } });
    }
    return jsonResponse({ code: 404 }, 404);
  };

  const client = createEvidenceZoneSyncClient({
    credentials: { apiBaseUrl: "https://legacy.evimed.test/api-evimed/", token: "tok" },
    fetchImpl: fakeFetch,
    imageTransport: async ({ url, maxBytes }) => {
      assert.equal(url.href, "https://oss.example.test/generated-512.jpg");
      assert.equal(maxBytes, 5 * 1024 * 1024);
      return { status: 200, headers: {}, body: fakeJpeg };
    },
  });

  // 1. Happy path: generated JPEG passes moderation and is uploaded as cover_image.jpg
  const first = await client.createLegacyTopic({ title: "SGLT2 抑制剂治疗心衰" });
  assert.deepEqual(first, { mysqlTopicId: "2088", mysqlTitle: "SGLT2抑制剂治疗心衰" });
  assert.equal(uploaded[0]?.imageMime, "image/jpeg");
  assert.equal(uploaded[0]?.imageName, "cover_image.jpg");

  // 2. Fallback path: generated JPEG fails moderation -> automatically falls back to default PNG
  rejectGeneratedImg = true;
  const second = await client.createLegacyTopic({ title: "SGLT2 抑制剂治疗心衰" });
  assert.deepEqual(second, { mysqlTopicId: "2088", mysqlTitle: "SGLT2抑制剂治疗心衰" });
  assert.equal(uploaded[1]?.imageMime, "image/png");
  assert.equal(uploaded[1]?.imageName, "cover_image.png");

  // 3. Direct env/config mode (no JSON account file required)
  const envClient = createEvidenceZoneSyncClient({
    config: {
      evidenceZoneSyncApiBaseUrl: "https://legacy.evimed.test/api-evimed/",
      evidenceZoneSyncToken: "direct-env-token",
      evidenceZoneSyncGeneratePicture: false,
    },
    fetchImpl: fakeFetch,
  });
  assert.equal(envClient.configured, true);
  assert.equal(envClient.error, null);
  const third = await envClient.createLegacyTopic({ title: "SGLT2 抑制剂治疗心衰" });
  assert.deepEqual(third, { mysqlTopicId: "2088", mysqlTitle: "SGLT2抑制剂治疗心衰" });
});

test("cover downloads reject private and redirected URLs and use the configured remote fallback", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
  let generatedUrl = "http://127.0.0.1/metadata";
  /** @type {string[]} */
  const downloaded = [];
  /** @type {string[]} */
  const uploaded = [];
  /** @type {typeof fetch} */
  const fakeFetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("topic/auth")) return jsonResponse({ code: 200, data: 1 });
    if (url.includes("sensitive/text")) return jsonResponse({ code: 200, data: { outcome: true } });
    if (url.includes("createPicture")) return new Response(generatedUrl);
    if (url.includes("sensitive/img")) return jsonResponse({ code: 200, data: { msg: "合规" } });
    if (url.includes("topic/create")) {
      const image = init.body instanceof FormData ? init.body.get("image") : null;
      uploaded.push(image instanceof Blob ? image.type : "");
      return jsonResponse({ code: 200, data: { id: 1 } });
    }
    return jsonResponse({ code: 404 }, 404);
  };
  const client = createEvidenceZoneSyncClient({
    credentials: { apiBaseUrl: "https://legacy.evimed.test/", token: "tok", defaultImagePath: "https://images.example.test/default.jpg" },
    fetchImpl: fakeFetch,
    imageTransport: async ({ url }) => {
      downloaded.push(url.href);
      return url.pathname === "/redirect.jpg"
        ? { status: 302, headers: { location: "http://127.0.0.1/metadata" }, body: Buffer.alloc(0) }
        : { status: 200, headers: {}, body: jpeg };
    },
  });
  await client.createLegacyTopic({ title: "测试" });
  assert.deepEqual(downloaded, ["https://images.example.test/default.jpg"]);
  assert.deepEqual(uploaded, ["image/jpeg"]);
  generatedUrl = "https://images.example.test/redirect.jpg";
  await client.createLegacyTopic({ title: "测试" });
  assert.deepEqual(downloaded, ["https://images.example.test/default.jpg", "https://images.example.test/redirect.jpg"]);
  assert.deepEqual(uploaded, ["image/jpeg", "image/jpeg"]);
});

function createWorkerFixture({ pgZones = [], mysqlTopics = [], mappings = [], javaCreateImpl = null, zoneDraft = null } = {}) {
  let nextMapId = mappings.length + 1;
  /** @type {any[]} */
  const syncRows = mappings.map((m, idx) => ({
    id: idx + 1,
    pgZoneId: m.pgZoneId ?? null,
    mysqlTopicId: m.mysqlTopicId ?? null,
    canonicalKey: m.canonicalKey ?? canonicalZoneKey(m.pgTitle || m.mysqlTitle || ""),
    pgTitle: m.pgTitle ?? "",
    mysqlTitle: m.mysqlTitle ?? "",
    origin: m.origin ?? "pg_planner",
    syncState: m.syncState ?? "synced",
    retryCount: m.retryCount ?? 0,
    lastError: m.lastError ?? null,
    updatedAt: m.updatedAt ?? new Date().toISOString(),
  }));
  /** @type {any[]} */
  const pgTable = pgZones.map((z) => ({
    id: z.id,
    title: z.title,
    kind: z.kind ?? "official",
    state: z.state ?? "published",
    lifecycle: z.lifecycle ?? "active",
    scope_zh: z.scope_zh ?? z.title,
    description: z.description ?? z.title,
    definition: z.definition ?? { keywords: [{ label: z.title }] },
  }));
  let bumped = 0;

  const database = {
    async query(sql, params = []) {
      if (sql.includes("FROM evimed_frontier.evidence_zones z") && sql.includes("NOT EXISTS")) {
        const mappedPg = new Set(syncRows.map((r) => r.pgZoneId).filter(Boolean));
        return {
          rows: pgTable.filter((z) => ["official", "user"].includes(z.kind) && z.state === "published" && z.lifecycle === "active" && !mappedPg.has(z.id)),
        };
      }
      if (sql.includes("SELECT id, title, scope_zh, description, state, lifecycle")) {
        const found = pgTable.find((z) => z.id === params[0]);
        return { rows: found ? [found] : [] };
      }
      if (sql.includes("SELECT id FROM evimed_frontier.evidence_zones") && sql.includes("ANY($1::text[])")) {
        const wanted = new Set(params[0]);
        return { rows: pgTable.filter((z) => wanted.has(z.id) && z.state === "published" && z.lifecycle === "active").map((z) => ({ id: z.id })) };
      }
      if (sql.includes("SELECT id, title, definition")) {
        return { rows: pgTable.filter((z) => z.lifecycle !== "none" && z.state === "published") };
      }
      if (sql.startsWith("INSERT INTO evimed_frontier.evidence_zones")) {
        if (pgTable.some((z) => z.id === params[0])) return { rowCount: 0, rows: [] };
        pgTable.push({
          id: params[0],
          kind: params[2],
          title: params[3],
          description: params[4],
          state: params[5],
          lifecycle: "active",
          scope_zh: params[11],
          definition: JSON.parse(params[12]),
          logo_url: "",
        });
        return { rowCount: 1, rows: [{ id: params[0] }] };
      }
      if (sql.includes("UPDATE evimed_frontier.evidence_zones") && sql.includes("SET logo_url")) {
        const target = pgTable.find((z) => z.id === params[0]);
        if (target) target.logo_url = params[1];
        return { rowCount: target ? 1 : 0, rows: [] };
      }
      if (sql.includes("UPDATE evimed_frontier.evidence_zone_sync_map") && sql.includes("SET logo_url")) {
        const target = syncRows.find((r) => r.pgZoneId === params[0]);
        if (target) target.logoUrl = params[1];
        return { rowCount: target ? 1 : 0, rows: [] };
      }
      if (sql.startsWith("INSERT INTO evimed_frontier.zone_changes")) return { rowCount: 1, rows: [] };
      return { rows: [] };
    },
    async transaction(fn) { return fn(database); },
  };

  const syncStore = {
    async listActiveMappings({ states } = {}) {
      const allowed = new Set(states ?? ["synced", "pending_mysql", "pending_pg", "publishing_mysql"]);
      return syncRows.filter((r) => allowed.has(r.syncState)).map((r) => ({ ...r }));
    },
    async listStalePublishingMysql() {
      return syncRows.filter((r) => r.syncState === "publishing_mysql").map((r) => ({ ...r }));
    },
    async findByMysqlTopicId(mysqlTopicId) {
      return syncRows.find((r) => r.mysqlTopicId === String(mysqlTopicId)) ?? null;
    },
    async upsertSyncedPair({ pgZoneId, mysqlTopicId, pgTitle, mysqlTitle, origin }) {
      const existing = syncRows.find((r) => r.pgZoneId === pgZoneId || r.mysqlTopicId === String(mysqlTopicId));
      if (existing) {
        existing.pgZoneId = pgZoneId;
        existing.mysqlTopicId = String(mysqlTopicId);
        existing.pgTitle = pgTitle;
        existing.mysqlTitle = mysqlTitle;
        existing.syncState = "synced";
        return { status: "synced", row: { ...existing } };
      }
      const row = {
        id: nextMapId++,
        pgZoneId,
        mysqlTopicId: String(mysqlTopicId),
        canonicalKey: canonicalZoneKey(pgTitle || mysqlTitle),
        pgTitle,
        mysqlTitle,
        origin,
        syncState: "synced",
        retryCount: 0,
        lastError: null,
      };
      syncRows.push(row);
      return { status: "synced", row: { ...row } };
    },
    async enqueuePendingMysql({ pgZoneId, pgTitle, origin }) {
      if (syncRows.some((r) => r.pgZoneId === pgZoneId)) return { status: "exists" };
      const row = {
        id: nextMapId++,
        pgZoneId,
        mysqlTopicId: null,
        canonicalKey: canonicalZoneKey(pgTitle),
        pgTitle,
        mysqlTitle: "",
        origin,
        syncState: "pending_mysql",
        retryCount: 0,
        lastError: null,
      };
      syncRows.push(row);
      return { status: "queued", row: { ...row } };
    },
    async claimPendingForMysql({ limit = 5 } = {}) {
      const picked = syncRows.filter((r) => r.syncState === "pending_mysql").slice(0, limit);
      for (const r of picked) r.syncState = "publishing_mysql";
      return picked.map((r) => ({ ...r }));
    },
    async markSynced(id, { mysqlTopicId, mysqlTitle }) {
      const row = syncRows.find((r) => r.id === id);
      if (row) {
        row.mysqlTopicId = String(mysqlTopicId);
        row.mysqlTitle = mysqlTitle;
        row.syncState = "synced";
        row.lastError = null;
      }
      return row ?? null;
    },
    async markFailed(id, errorCode, { retryable = true } = {}) {
      const row = syncRows.find((r) => r.id === id);
      if (row) {
        row.retryCount += 1;
        row.lastError = errorCode;
        row.syncState = retryable ? "pending_mysql" : "conflict";
      }
      return row ?? null;
    },
    async markDisabled({ pgZoneId = null, mysqlTopicId = null, reason = "disabled" }) {
      for (const row of syncRows) {
        if ((pgZoneId && row.pgZoneId === pgZoneId) || (mysqlTopicId && row.mysqlTopicId === String(mysqlTopicId))) {
          row.syncState = "disabled";
          row.lastError = reason;
        }
      }
    },
  };

  const mysqlAdapter = {
    async listPublicTopics({ afterId = "0" } = {}) {
      return mysqlTopics.filter((t) => BigInt(t.id) > BigInt(afterId));
    },
  };
  const dedup = createEvidenceZoneDedup({ database, syncStore: /** @type {any} */ (syncStore), mysqlAdapter });
  const javaClient = {
    configured: Boolean(javaCreateImpl),
    error: null,
    createLegacyTopic: javaCreateImpl ?? (async () => { throw new Error("unconfigured"); }),
  };
  const zones = {
    async ready() {},
    async bump() { bumped += 1; },
  };
  const worker = createEvidenceZoneSyncWorker({
    database,
    syncStore: /** @type {any} */ (syncStore),
    mysqlAdapter,
    javaClient,
    dedup,
    zoneDraft,
    zones,
    publisherUserId: "platform_pub",
  });
  return { worker, syncRows, pgTable, getBumped: () => bumped };
}

test("createEvidenceZoneSyncWorker executes all 5 passes: reconcile, enqueue/skip drafts, push Java, pull MySQL, disable stale", async () => {
  /** @type {string[]} */
  const javaCreatedTitles = [];
  const fixture = createWorkerFixture({
    pgZones: [
      { id: "ez_stale_found", title: "已存在旧站超时专区", kind: "official", state: "published", lifecycle: "active" },
      { id: "ez_private_draft", title: "用户私有草稿", kind: "user", state: "draft", lifecycle: "active" },
      { id: "ez_new_public", title: "GLP-1 与肥胖管理", kind: "official", state: "published", lifecycle: "active" },
      { id: "ez_retired", title: "已归档专区", kind: "official", state: "published", lifecycle: "archived" },
    ],
    mysqlTopics: [
      { id: "301", title: "已存在旧站超时专区", description: "来自旧站" },
      { id: "777", title: "心脏淀粉样变性", description: "ATTR-CM 循证专区", logoUrl: "https://image.evimed.com/oss/knowledge/evidence/logo/abc123.png" },
    ],
    mappings: [
      { pgZoneId: "ez_stale_found", pgTitle: "已存在旧站超时专区", syncState: "publishing_mysql" },
      { pgZoneId: "ez_retired", mysqlTopicId: "404", pgTitle: "已归档专区", mysqlTitle: "已归档专区", syncState: "synced" },
    ],
    javaCreateImpl: async ({ title }) => {
      javaCreatedTitles.push(title);
      return { mysqlTopicId: "9001", mysqlTitle: "GLP1与肥胖管理" };
    },
  });

  const res = await fixture.worker.tick();
  assert.equal(res.ok, true);

  // Pass 1: stale publishing_mysql reconciled to existing MySQL 301
  const reconciled = fixture.syncRows.find((r) => r.pgZoneId === "ez_stale_found");
  assert.equal(reconciled?.syncState, "synced");
  assert.equal(reconciled?.mysqlTopicId, "301");

  // Pass 2: private draft NEVER entered sync_map
  assert.equal(fixture.syncRows.some((r) => r.pgZoneId === "ez_private_draft"), false);

  // Pass 3: new PG public zone pushed via Java API and marked synced
  assert.deepEqual(javaCreatedTitles, ["GLP-1 与肥胖管理"]);
  const pushed = fixture.syncRows.find((r) => r.pgZoneId === "ez_new_public");
  assert.equal(pushed?.syncState, "synced");
  assert.equal(pushed?.mysqlTopicId, "9001");

  // Pass 4: unmapped legacy MySQL topic 777 pulled into PG and bound (with logo_url synced)
  const pulledMap = fixture.syncRows.find((r) => r.mysqlTopicId === "777");
  assert.equal(pulledMap?.syncState, "synced");
  assert.equal(pulledMap?.logoUrl, "https://image.evimed.com/oss/knowledge/evidence/logo/abc123.png");
  assert.ok(pulledMap?.pgZoneId?.startsWith("ez_"));
  assert.ok(fixture.pgTable.some((z) => z.id === pulledMap?.pgZoneId && z.title === "心脏淀粉样变性" && z.logo_url === "https://image.evimed.com/oss/knowledge/evidence/logo/abc123.png"));
  assert.equal(fixture.getBumped(), 1);

  // Pass 5: archived PG zone marked disabled
  const disabled = fixture.syncRows.find((r) => r.pgZoneId === "ez_retired");
  assert.equal(disabled?.syncState, "disabled");
});

test("planInitialAlignment classifies already-mapped, exact, semantic candidates, pgOnly and mysqlOnly", () => {
  const plan = planInitialAlignment({
    pgZones: [
      { id: "ez_done", title: "已完成映射", kind: "official" },
      { id: "ez_exact", title: "GLP-1 与肥胖管理", kind: "official" },
      { id: "ez_sem", title: "非小细胞肺癌靶向治疗进展", kind: "official" },
      { id: "ez_pg_only", title: "罕见病基因编辑", kind: "user" },
    ],
    mysqlTopics: [
      { id: "1", title: "已完成映射" },
      { id: "2", title: "GLP1与肥胖管理" },
      { id: "3", title: "非小细胞肺癌靶向治疗" },
      { id: "4", title: "中医肿瘤循证" },
    ],
    existingMappings: [{ pgZoneId: "ez_done", mysqlTopicId: "1" }],
    semanticThreshold: 0.85,
  });

  assert.equal(plan.alreadyMappedCount, 1);
  assert.equal(plan.exactMatches.length, 1);
  assert.equal(plan.exactMatches[0].pgZoneId, "ez_exact");
  assert.equal(plan.exactMatches[0].mysqlTopicId, "2");
  assert.equal(plan.semanticCandidates.length, 1);
  assert.equal(plan.semanticCandidates[0].pgZoneId, "ez_sem");
  assert.equal(plan.semanticCandidates[0].mysqlTopicId, "3");
  assert.deepEqual(plan.pgOnly.map((item) => item.pgZoneId), ["ez_sem", "ez_pg_only"]);
  assert.deepEqual(plan.mysqlOnly.map((item) => item.mysqlTopicId), ["3", "4"]);
});

test("createEvidenceZoneSyncClient resolves whitelisted OSS defaultImagePath URL when createPicture is off", async () => {
  const ossFallbackUrl = "https://image.evimed.com/oss/knowledge/evidence/logo/logo.png";
  const fakeJpeg = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);
  let ossFetchCount = 0;
  let uploadedImageSpec = "";

  /** @type {typeof fetch} */
  const fakeFetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("topic/auth")) return jsonResponse({ code: 200, data: 1 });
    if (url.includes("sensitive/text")) return jsonResponse({ code: 200, data: { outcome: true } });
    if (url.includes("sensitive/img")) return jsonResponse({ code: 200, data: { msg: "合规" } });
    if (url.includes("topic/create")) {
      if (init.body instanceof FormData) {
        const img = init.body.get("image");
        if (img instanceof Blob) uploadedImageSpec = `${img.type}:${img.size}`;
      }
      return jsonResponse({ code: 200, data: { id: 1088, logo: ossFallbackUrl } });
    }
    return jsonResponse({ code: 404 }, 404);
  };

  const client = createEvidenceZoneSyncClient({
    credentials: {
      apiBaseUrl: "https://legacy.evimed.test/",
      token: "valid-token",
      defaultImagePath: ossFallbackUrl,
      generatePicture: false,
    },
    fetchImpl: fakeFetch,
    imageTransport: async ({ url }) => {
      assert.equal(url.href, ossFallbackUrl);
      ossFetchCount += 1;
      return { status: 200, headers: {}, body: fakeJpeg };
    },
  });

  const created = await client.createLegacyTopic({ title: "流感疫苗接种", describe: "循证评估" });
  assert.equal(ossFetchCount, 1);
  assert.equal(uploadedImageSpec, `image/jpeg:${fakeJpeg.length}`);
  assert.equal(created.mysqlTopicId, "1088");
  assert.equal(created.logoUrl, ossFallbackUrl);
});
