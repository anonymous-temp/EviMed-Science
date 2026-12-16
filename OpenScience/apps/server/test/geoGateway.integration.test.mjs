// The runtime's GEO tools end to end against the real DDL: what a run writes
// through `/internal/geo/v1/write` is what it — and the project's pages — read
// back, answer text is cut at 4,000 characters, and a read pages at 50.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { GEO_GATEWAY_PATH, createGeoGatewayHandler } from "../src/geoGateway.mjs";
import { GeoMeasureStore } from "../src/geoMeasureStore.mjs";
import { GEO_ANSWER_TEXT_LIMIT, GeoService } from "../src/geoService.mjs";
import { GeoStore } from "../src/geoStore.mjs";
import { createGeoTestDatabase } from "./helpers/geoTestDatabase.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
const run = randomBytes(4).toString("hex");
const USER = `runtime-${run}`;
const PROJECT = `p-gw-${run}`;
const config = { geoEnabled: true, geoAudience: "all", operatorUsers: [], geoPreviewUsers: [], geoTimeZone: "Asia/Shanghai", geoSocialTimeoutMs: 5_000 };

/** @type {any} */
let database = null;
/** @type {http.Server | null} */
let server = null;
let base = "";
let workspace = "";
/** @type {Awaited<ReturnType<typeof createGeoTestDatabase>> | null} */
let isolated = null;
/** What the run ledger answers for an article's deliverable, as the composition's `articleGate` does. */
const ledgerAsked = /** @type {any[]} */ ([]);
/** @type {GeoStore} */
let store;
/** @type {any} */
let project = null;

before(async () => {
  if (!databaseUrl) return;
  isolated = await createGeoTestDatabase(databaseUrl, "geogateway");
  database = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 4, databaseConnectionTimeoutMs: 2_000 });
  store = new GeoStore({ database });
  const service = new GeoService({ store, config });
  await service.ready();
  project = await store.createProject({ userId: USER, projectId: PROJECT, engines: ["deepseek", "doubao"], coverageDays: 90 });
  const runtimeManager = { assertActiveModelGatewayToken: (/** @type {string} */ token) => {
    if (token !== "runtime-token") throw new Error("inactive");
    return { userId: USER, projectId: PROJECT };
  } };
  const articleGate = async (/** @type {any} */ target, /** @type {any} */ ref) => { ledgerAsked.push([target.id, ref.path]); return "passed"; };
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), "evimed-geo-gateway-"));
  await fs.mkdir(path.join(workspace, "deliverables/geo-content"), { recursive: true });
  await fs.writeFile(path.join(workspace, "deliverables/geo-content/qa-1.md"), "# Evidence-backed draft\n");
  const articleExists = async (/** @type {any} */ target, /** @type {string} */ relative) => {
    assert.equal(target.id, project.id);
    const file = path.resolve(workspace, relative);
    if (!file.startsWith(workspace + path.sep)) return false;
    const stat = await fs.lstat(file).catch(() => null);
    return Boolean(stat?.isFile() && !stat.isSymbolicLink() && stat.size > 0);
  };
  const handler = createGeoGatewayHandler(config, runtimeManager, { geo: { store, service, social: null, articleGate, articleExists } });
  server = http.createServer((req, res) => { void handler(req, res); });
  await new Promise((resolve) => server?.listen(0, "127.0.0.1", () => resolve(undefined)));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server?.close(() => resolve(undefined)));
  if (database) await database.close();
  await isolated?.drop();
  if (workspace) await fs.rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** @param {string} operation @param {unknown} body */
async function call(operation, body) {
  const response = await fetch(`${base}${GEO_GATEWAY_PATH}/${operation}`, {
    method: "POST", headers: { authorization: "Bearer runtime-token", "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("what a run writes through the gateway is what it reads back, in the pages' shapes", options, async () => {
  const claims = await call("write", { what: "claims", items: [
    { claimKey: "dose", statement: "每周一次", quote: "每周一次皮下注射。", sourceRef: "说明书", sourceKind: "label" },
    { claimKey: "bad", statement: "s" },
  ] });
  assert.equal(claims.status, 200);
  assert.deepEqual([claims.body.data.ok, claims.body.data.ids.length, claims.body.data.issues.length], [true, 1, 2]);
  const read = await call("read", { what: "claims" });
  assert.deepEqual(read.body.data.claims.map((/** @type {any} */ claim) => claim.statement), ["每周一次"]);
  assert.equal(read.body.data.what, "claims");

  const groups = ["P1", "P2", "P3", "P4"].map((pool) => ({ pool, name: `${pool} 群`, questions: [{ text: `${pool} 问`, isMeasured: true }] }));
  const map = await call("write", { what: "questions", data: { groups } });
  assert.equal(map.body.data.version, 1);
  const pool = await call("read", { what: "questions", filter: { pool: "P3" } });
  assert.deepEqual(pool.body.data.groups.map((/** @type {any} */ group) => group.name), ["P3 群"]);
  const page = await call("read", { what: "project" });
  assert.deepEqual(Object.keys(page.body.data).sort(), ["comparison", "overview", "project", "scope", "selection", "what"]);
  assert.equal(page.body.data.project.id, project.id);
});

test("answer text is cut at 4,000 characters, and a long list pages at fifty", options, async () => {
  const roundId = `r-${run}`;
  await database.query(`INSERT INTO evimed_geo.rounds (id, user_id, geo_project_id, kind, status) VALUES ($1, $2, $3, 'baseline', 'done')`,
    [roundId, USER, project.id]);
  const long = "长".repeat(GEO_ANSWER_TEXT_LIMIT + 500);
  await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, round_id, geo_project_id, engine, asked_at, status, answer_text)
    VALUES ($1, $2, $3, $4, 'deepseek', now(), 'valid', $5)`, [`s-${run}`, USER, roundId, project.id, long]);
  const snapshots = await call("read", { what: "snapshots", filter: { round: roundId } });
  const [item] = snapshots.body.data.items;
  assert.equal(item.answerText.length, GEO_ANSWER_TEXT_LIMIT);
  assert.equal(item.answerTruncated, true);
  assert.equal(item.facts, null, "no facts row yet reads as none, not as zeros");

  const values = [];
  for (let index = 0; index < 60; index += 1) {
    values.push(`('m-${run}-${index}', '${USER}', '${project.id}', '${roundId}', 'engine', 'deepseek', 'M-${String(index).padStart(2, "0")}', 'ok')`);
  }
  await database.query(`INSERT INTO evimed_geo.metrics (id, user_id, geo_project_id, round_id, scope, engine, metric_id, status) VALUES ${values.join(", ")}`);
  const first = await call("read", { what: "metrics", filter: { round: roundId, limit: 50 } });
  assert.equal(first.body.data.items.length, 50);
  assert.equal(first.body.data.more, true);
  const second = await call("read", { what: "metrics", filter: { round: roundId, limit: 50, offset: 50 } });
  assert.equal(second.body.data.items.length, 10);
  assert.equal(second.body.data.more, false);
  assert.deepEqual(Object.keys(first.body.data.items[0]).sort(), ["arm", "cell", "computedAt", "engine", "groupId", "metricId", "name", "pool", "rival",
    "roundId", "scope", "variant"]);
  const unknownRound = await call("read", { what: "diagnosis", filter: { round: `r-nope-${run}` } });
  assert.deepEqual([unknownRound.status, unknownRound.body.code], [400, "geo_read_filter_invalid"]);
});

test("an article written through the gateway takes its gate from the platform's ledger, not from the run", options, async () => {
  const map = await call("write", { what: "questions", data: { groups: [{ pool: "P2", name: "群", questions: [{ text: "问", isMeasured: true }] }] } });
  const written = await call("write", { what: "articles", items: [
    { path: "deliverables/geo-content/qa-1.md", layer: "qa", groupId: map.body.data.ids[0],
      claimIds: [], safety: "clear", contentSha256: "c".repeat(64), gate: "failed" },
    { path: "deliverables/geo-content/missing.md", layer: "qa", groupId: map.body.data.ids[0],
      claimIds: [], safety: "clear", contentSha256: "d".repeat(64), gate: "passed" },
  ] });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.deepEqual(written.body.data.articles.map((/** @type {any} */ entry) => entry.gate), ["passed"], "the run's own 'failed' is not what counts either");
  assert.deepEqual(ledgerAsked, [[project.id, "deliverables/geo-content/qa-1.md"]]);
  assert.ok(written.body.data.issues.some((/** @type {any} */ issue) => issue.field === "path" && issue.code === "not_found"),
    "a nonexistent article is refused while the real file is registered");
  const read = await call("read", { what: "articles" });
  assert.deepEqual(read.body.data.articles.map((/** @type {any} */ article) => [article.gate, article.status]), [["passed", "publishable"]]);
});

test("a page the brand published itself is registered and read back through the gateway with the engines that cite it, and counts as ours", options, async () => {
  const service = new GeoService({ store, config });
  const map = await call("write", { what: "questions", data: { groups: [{ pool: "P1", name: "自有群", questions: [{ text: "自有问", isMeasured: true }] }] } });
  await database.query(`INSERT INTO evimed_geo.articles (id, user_id, geo_project_id, title, group_id, safety, status) VALUES ($1, $2, $3, '十问', $4, 'clear', 'publishable')`,
    [`art-own-${run}`, USER, project.id, map.body.data.ids[0]]);
  const written = await call("write", { what: "owned_links", items: [
    { url: `https://baijiahao.baidu.com/s?id=${run}1`, platform: "baijiahao", title: "百家号十问", publishedAt: "2026-09-26", articleId: `art-own-${run}` },
    { url: `https://www.zhihu.com/question/${run}/answer/2`, platform: "zhihu", title: "知乎回答", publishedAt: "2026-09-26", groupId: map.body.data.ids[0] },
  ] });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(written.body.data.registered.length, 2);
  // Engines cite the 百家号 post with Baidu's own parameters, and another
  // 百家号 post that is not ours; DeepSeek cites the 知乎 answer as a variant.
  const cite = (/** @type {string} */ id, /** @type {string} */ engine, /** @type {string} */ askedAt, /** @type {string[]} */ urls) => database.query(`INSERT INTO
    evimed_geo.snapshots (id, user_id, geo_project_id, engine, asked_at, status, citations) VALUES ($1, $2, $3, $4, $5, 'valid', $6::jsonb)`,
  [id, USER, project.id, engine, askedAt, JSON.stringify(urls.map((url) => ({ url, domain: new URL(url).hostname, title: "t" })))]);
  await cite(`s-own-a-${run}`, "doubao", "2026-09-28T01:00:00Z", [`https://baijiahao.baidu.com/s?id=${run}1&wfr=spider&for=pc`]);
  await cite(`s-own-b-${run}`, "kimi", "2026-09-27T01:00:00Z", [`https://baijiahao.baidu.com/s?id=${run}9`]);
  await cite(`s-own-c-${run}`, "deepseek", "2026-09-27T03:00:00Z", [`http://zhihu.com/question/${run}/answer/2/`]);
  const read = await call("read", { what: "owned_links" });
  assert.equal(read.status, 200);
  const byPlatform = Object.fromEntries(read.body.data.links.map((/** @type {any} */ link) => [link.platform, link]));
  assert.deepEqual(byPlatform.baijiahao.citedBy, [{ engine: "doubao", firstSeen: "2026-09-28T01:00:00.000Z" }], "another 百家号 post is not this one");
  assert.deepEqual(byPlatform.zhihu.citedBy, [{ engine: "deepseek", firstSeen: "2026-09-27T03:00:00.000Z" }]);
  assert.equal(byPlatform.baijiahao.articleId, `art-own-${run}`);

  // The page lists them beside the orders, and the article they carry reads as cited.
  const distribution = await service.distributionOf(project);
  assert.deepEqual(distribution.ownedLinks.map((/** @type {any} */ link) => link.id).sort(), [...written.body.data.registered].sort());
  const cited = await store.citedArticles(project.id);
  assert.deepEqual(cited.map((row) => [row.articleId, row.engine]), [[`art-own-${run}`, "doubao"]]);

  // Ours for the parser: the 知乎 answer by its address; the 百家号 post,
  // named by its query, not — under the owner's key it would be every post.
  const context = await new GeoMeasureStore(database).projectContext(project.id);
  assert.ok(context?.owned.urls.includes(`https://www.zhihu.com/question/${run}/answer/2`));
  assert.equal(context?.owned.urls.some((url) => url.includes("baijiahao")), false);
  await call("write", { what: "owned_links", items: [{ url: `https://www.zhihu.com/question/${run}/answer/2`, status: "retired" }] });
  const after = await new GeoMeasureStore(database).projectContext(project.id);
  assert.equal(after?.owned.urls.some((url) => url.includes("zhihu")), false, "a retired page is no longer ours");
});
