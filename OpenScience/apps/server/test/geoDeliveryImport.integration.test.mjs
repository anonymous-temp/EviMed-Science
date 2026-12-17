// The claim library of a finished geo-insight run is registered from its
// delivered claims.json (geoDeliveryImport.mjs) — the production run of
// 2026-09-25 delivered 80 claims and registered 3.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { claimChunks, competitorForWrite, createGeoDeliveryImport, geoRunInsightFolders, readWorkspaceFile } from "../src/geoDeliveryImport.mjs";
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
const USER = `importer-${run}`;

/** @type {any} */
let database = null;
/** @type {GeoStore} */
let store;
/** @type {Awaited<ReturnType<typeof createGeoTestDatabase>> | null} */
let isolated = null;

before(async () => {
  if (!databaseUrl) return;
  isolated = await createGeoTestDatabase(databaseUrl, "geoimport");
  database = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 4, databaseConnectionTimeoutMs: 2_000 });
  store = new GeoStore({ database });
  await store.ready();
});

after(async () => {
  if (database) await database.close();
  await isolated?.drop();
});

/** A method-shaped claim record: the table's fields and many it does not keep. */
const claim = (/** @type {number} */ index) => ({
  claimKey: `MAZ-${index}`, statement: `主张 ${index}`, quote: `原文 ${index}。`, sourceRef: "web-page:e1edc04a1ac28750", sourceKind: "label",
  evidenceLevel: "说明书", inLabel: true, verifiedAt: "2026-09-25", three_screen: { label: true }, expiry_triggers: ["说明书改版"],
  reviewer: "药师", allowed_layers: ["card", "popular"], claim_id: `C${index}`,
});

test("a finished insight run's claims.json is registered in full, once, through the tool's own validation", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `p-${run}`, engines: ["deepseek"], coverageDays: 90 });
  const files = new Map([["deliverables/geo-insight/claims.json", JSON.stringify({ schema: "x", claims: [...Array.from({ length: 80 }, (_u, i) => claim(i)),
    { claimKey: "bad", statement: "s", sourceRef: "r" }] })]]);
  const reports = /** @type {string[]} */ ([]);
  const importDelivery = createGeoDeliveryImport({ store, report: (code) => reports.push(code),
    readFile: async (_root, file) => { if (!files.has(file)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return files.get(file) ?? ""; } });
  const project = { id: `p-${run}`, userId: USER, workspaceDir: "/nowhere" };

  assert.equal(await importDelivery(project, { id: "run_1", status: "running", deliverables: [{ id: "geo-insight", capability: "geo-insight" }] }), null,
    "a run still going is not imported");
  const result = await importDelivery(project, { id: "run_1", status: "succeeded", deliverables: [{ id: "geo-insight", capability: "geo-insight" },
    { id: "other", capability: "clinical-evidence-synthesis" }] });
  assert.deepEqual(result, { imported: 80, issues: 1, located: 0, gated: 0 }, "every valid claim, extra fields dropped; the one without a quote refused alone");
  assert.equal((await store.listClaims(created.id)).length, 80);

  // A second finished run that delivered the same file: no new versions.
  const again = await importDelivery(project, { id: "run_2", status: "failed", progress: { deliverables: [{ id: "geo-insight" }] } });
  assert.equal(again?.imported, 80);
  assert.ok((await store.listClaims(created.id)).every((row) => row.version === 1), "an unchanged statement is not a new version");
  assert.equal(await importDelivery(project, { id: "run_2", status: "failed" }), null, "a run is imported once per process");
  assert.equal(await importDelivery({ ...project, id: "not-geo" }, { id: "run_3", status: "succeeded" }), null, "not a GEO project");
});

test("a finished insight run whose claims.json is not one of its declared deliverables is read from the files its record lists", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `q-${run}`, engines: ["deepseek"], coverageDays: 90 });
  const importDelivery = createGeoDeliveryImport({ store,
    readFile: async (_root, file) => { if (file !== "deliverables/geo-insight/claims.json") throw new Error("missing"); return JSON.stringify({ claims: [claim(1), claim(2)] }); } });
  const project = { id: `q-${run}`, userId: USER, workspaceDir: "/nowhere" };
  assert.deepEqual(await importDelivery(project, { id: "chat", status: "succeeded", deliverables: [] }), { imported: 0, issues: 0, located: 0, gated: 0 },
    "a run that wrote no claim library imports none, whatever folders the workspace holds");
  const result = await importDelivery(project, { id: "undeclared", status: "succeeded", deliverables: [{ id: "geo-insight-report", capability: "geo-insight" }],
    outputFiles: ["deliverables/geo-insight/claims.json", "deliverables/geo-insight/question-map.json"] });
  assert.deepEqual(result, { imported: 2, issues: 0, located: 0, gated: 0 });
  assert.equal((await store.listClaims(created.id)).length, 2);
});

test("the folders a run wrote its claim library into are its insight deliverables and the claims.json files its record lists", () => {
  assert.deepEqual(geoRunInsightFolders({ deliverables: [{ id: "a", capability: "geo-insight" }, { id: "b" }, { id: "c", capability: "geo-content" }],
    artifacts: ["deliverables/d/claims.json", "deliverables/c/claims.json", "deliverables/e/notes/claims.json"], unverifiedArtifacts: ["deliverables/f/claims.json"],
    outputFiles: ["deliverables/a/claims.json", "claims.json"], presentedFiles: ["deliverables/g/claims.json"] }), ["a", "b", "d", "f", "g"],
  "another capability's deliverable, a nested file and a file outside the deliverables are not an insight library");
  assert.deepEqual(geoRunInsightFolders({ progress: { deliverables: [{ id: "p" }] } }), ["p"]);
  assert.deepEqual(geoRunInsightFolders({}), []);
});

// Production, 2026-10-25: every run's end read every insight folder of the workspace again, so an older library was laid over a
// claim a later insight run had corrected — or two versions were minted a run — depending on the order the folders were listed in.
test("an older insight folder is never read over a newer claim, at another run's end or at a late second ask", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `older-${run}`, engines: ["deepseek"], coverageDays: 90 });
  const workspace = await mkdtemp(path.join(os.tmpdir(), "geo-import-older-"));
  try {
    const statement = (/** @type {string} */ text) => ({ ...claim(7), statement: text });
    /** An insight pack on disk, last changed at `at`. @param {string} folder @param {string} text @param {number} at */
    const pack = async (folder, text, at) => {
      const directory = path.join(workspace, "deliverables", folder);
      await mkdir(directory, { recursive: true });
      for (const [name, body] of [["claims.json", JSON.stringify({ claims: [statement(text)] })], ["question-map.json", JSON.stringify({ groups: [] })]]) {
        await writeFile(path.join(directory, name), body);
        await utimes(path.join(directory, name), at / 1000, at / 1000);
      }
    };
    await pack("insight-old", "旧的说法", Date.now() - 86_400_000);
    const project = { id: `older-${run}`, userId: USER, workspaceDir: workspace };
    const first = createGeoDeliveryImport({ store });
    await first(project, { id: "insight_old", status: "succeeded", deliverables: [{ id: "insight-old", capability: "geo-insight" }] });
    await pack("insight-new", "更正后的说法", Date.now() + 60_000);
    await first(project, { id: "insight_new", status: "succeeded", deliverables: [{ id: "insight-new", capability: "geo-insight" }] });
    const latest = async () => (await store.listClaims(created.id)).find((row) => row.claimKey === "MAZ-7");
    assert.deepEqual([(await latest())?.statement, (await latest())?.version], ["更正后的说法", 2]);
    // A chat turn and a content run end: neither wrote a library, and neither reads the two in the workspace again.
    await first(project, { id: "chat", status: "succeeded", deliverables: [] });
    await first(project, { id: "content", status: "succeeded", deliverables: [{ id: "geo-content", capability: "geo-content" }] });
    assert.deepEqual([(await latest())?.statement, (await latest())?.version], ["更正后的说法", 2], "no version minted, nothing written back");
    // After a restart the orchestrator's fold asks for the old run again: its file is older than the version the project holds.
    /** @type {string[]} */
    const reports = [];
    const restarted = createGeoDeliveryImport({ store, report: (code) => reports.push(code) });
    const again = await restarted(project, { id: "insight_old", status: "succeeded", deliverables: [{ id: "insight-old", capability: "geo-insight" }] });
    assert.equal(again?.imported, 0);
    assert.deepEqual([(await latest())?.statement, (await latest())?.version], ["更正后的说法", 2]);
    assert.ok(reports.some((line) => line.startsWith("claims kept as stored 1")));
    // A run that corrects a claim through geo_write after writing its file keeps the correction: the file is the older of the two.
    await pack("insight-new", "更正后的说法", Date.now() - 1_000);
    await store.upsertClaims(USER, created.id, [{ ...statement("运行里再改的说法"), quote: "原文 7。", sourceRef: "web-page:e1edc04a1ac28750" }]);
    await restarted(project, { id: "insight_new_2", status: "succeeded", deliverables: [{ id: "insight-new", capability: "geo-insight" }] });
    assert.equal((await latest())?.statement, "运行里再改的说法");
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("claims are sent in chunks the write accepts", () => {
  const big = Array.from({ length: 450 }, (_u, i) => ({ claimKey: `k${i}`, statement: "x".repeat(600) }));
  const chunks = claimChunks(big);
  assert.equal(chunks.flat().length, 450);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 200);
    assert.ok(Buffer.byteLength(JSON.stringify({ items: chunk })) < 256 * 1024);
  }
});

test("the default reader finds a deliverable by its path in the workspace, from any working directory", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "geo-import-ws-"));
  try {
    await mkdir(path.join(workspace, "deliverables", "geo-insight"), { recursive: true });
    await writeFile(path.join(workspace, "deliverables", "geo-insight", "claims.json"), JSON.stringify({ claims: [claim(1)] }));
    const text = String(await readWorkspaceFile(workspace, "deliverables/geo-insight/claims.json"));
    assert.equal(JSON.parse(text).claims.length, 1);
    await assert.rejects(readWorkspaceFile(workspace, "../outside.json"), { code: "path_forbidden" });
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the run's competitors come with its claims when the project has none", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `r-${run}`, engines: ["deepseek"], coverageDays: 90 });
  const importDelivery = createGeoDeliveryImport({ store,
    readFile: async () => JSON.stringify({ competitors: [{ brandName: "诺和盈", genericName: "司美格鲁肽注射液", reason: "同适应证", tier: "A" }], claims: [claim(1)] }) });
  await importDelivery({ id: `r-${run}`, userId: USER, workspaceDir: "/nowhere" }, { id: "with-rivals", status: "succeeded", deliverables: [{ id: "geo-insight", capability: "geo-insight" }] });
  const saved = await store.getProject(USER, created.id);
  assert.deepEqual(saved?.competitors.map((/** @type {any} */ entry) => entry.brandName), ["诺和盈"]);
});

test("an article registered before its deliverable was submitted takes the gate's verdict when the run ends", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `s-${run}`, engines: ["deepseek"], coverageDays: 90 });
  await database.query(`INSERT INTO evimed_geo.question_groups (id, user_id, geo_project_id, set_version, pool, name) VALUES ($1, $2, $3, 1, 'P2', 'g')`,
    [`gg-${run}`, USER, created.id]);
  const [articleId] = await store.registerArticles(USER, created.id, [{ path: "deliverables/geo-content/articles/a.md", layer: "card", title: "t",
    groupId: `gg-${run}`, claimIds: [], gate: "unverified", safety: "clear", contentSha256: "a".repeat(64), runId: "run_c", deliverableId: "geo-content" }]);
  const asked = /** @type {any[]} */ ([]);
  const importDelivery = createGeoDeliveryImport({ store, readFile: async () => { throw new Error("none"); },
    articleGate: async (_project, ref) => { asked.push(ref); return ref.deliverableId === "geo-content" ? "passed" : "unverified"; } });
  const result = await importDelivery({ id: `s-${run}`, userId: USER, workspaceDir: "/nowhere" }, { id: "run_c", status: "succeeded", deliverables: [] });
  assert.equal(result?.gated, 1);
  assert.equal(asked[0].contentSha256, "a".repeat(64), "the gate is asked for the bytes the run declared, so a pass can be held to them (M-10)");
  const article = await store.getArticle(created.id, articleId);
  assert.deepEqual([article?.gate, article?.status], ["passed", "publishable"]);
});

test("an article registered by its path inside the deliverable folder is found there, takes its run and its gate", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `t-${run}`, engines: ["deepseek"], coverageDays: 90 });
  await database.query(`INSERT INTO evimed_geo.question_groups (id, user_id, geo_project_id, set_version, pool, name) VALUES ($1, $2, $3, 1, 'P2', 'g')`,
    [`gt-${run}`, USER, created.id]);
  const body = "# 卡片\n";
  const files = new Map([
    ["deliverables/geo-content-b2/articles/b.md", body],
    ["deliverables/geo-content/articles/same.md", "one"],
    ["deliverables/geo-content-b2/articles/same.md", "two"],
  ]);
  const article = (/** @type {string} */ name, /** @type {string} */ sha) => ({ path: `articles/${name}`, layer: "card", title: name, groupId: `gt-${run}`,
    claimIds: [], gate: "unverified", safety: "clear", contentSha256: sha });
  const [found, ambiguous, placed] = await store.registerArticles(USER, created.id, [
    article("b.md", createHash("sha256").update(body).digest("hex")), article("same.md", "f".repeat(64)),
    { ...article("c.md", "c".repeat(64)), path: "deliverables/geo-content-b2/articles/c.md", deliverableId: "geo-content-b2" }]);
  /** @type {string[]} */
  const reports = [];
  const importDelivery = createGeoDeliveryImport({ store, report: (code) => reports.push(code),
    listDeliverableFolders: async () => ["geo-content", "geo-content-b2", "geo-insight"],
    readFile: async (_root, file) => { const text = files.get(file); if (text == null) throw new Error("absent"); return Buffer.from(text); },
    articleRunId: async (_project, deliverableId) => (deliverableId === "geo-content-b2" ? "run_b2" : null),
    articleGate: async (_project, ref) => (ref.runId === "run_b2" && ref.deliverableId === "geo-content-b2" ? "passed" : "unverified") });
  const result = await importDelivery({ id: `t-${run}`, userId: USER, workspaceDir: "/nowhere" }, { id: "run_later", status: "succeeded", deliverables: [] });
  assert.deepEqual([result?.located, result?.gated], [2, 2]);
  assert.equal((await store.getArticle(created.id, placed))?.runId, "run_b2", "at its workspace path, it is given its run");
  const moved = await store.getArticle(created.id, found);
  assert.deepEqual([moved?.path, moved?.deliverableId, moved?.runId, moved?.gate, moved?.status],
    ["deliverables/geo-content-b2/articles/b.md", "geo-content-b2", "run_b2", "passed", "publishable"]);
  const left = await store.getArticle(created.id, ambiguous);
  assert.equal(left?.path, "articles/same.md", "two folders hold it and neither has its hash: left where it was");
  assert.ok(reports.includes("geo_article_location_ambiguous"));
});

test("a competitor delivered as one label is read as generic name, brand and aliases; one in the tool's shape passes", () => {
  assert.deepEqual(competitorForWrite({ name: "司美格鲁肽注射液（诺和盈/Wegovy）", manufacturer: "丹麦诺和诺德公司", approvalNumber: "国药准字SJ20240022",
    indication: "长期体重管理", role: "同适应症的主要竞品" }), {
    genericName: "司美格鲁肽注射液", brandName: "诺和盈", aliases: ["Wegovy"], holder: "丹麦诺和诺德公司", indication: "长期体重管理", reason: "同适应症的主要竞品",
  });
  assert.deepEqual(competitorForWrite({ name: "奥利司他" }), { genericName: "奥利司他", brandName: null, aliases: [], holder: null, indication: null, reason: null });
  const shaped = { brandName: "穆峰达", genericName: "替尔泊肽注射液" };
  assert.equal(competitorForWrite(shaped), shaped);
});

test("the first production run's competitor labels become registered rivals", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `u-${run}`, engines: ["deepseek"], coverageDays: 90 });
  /** @type {string[]} */
  const reports = [];
  const importDelivery = createGeoDeliveryImport({ store, report: (code) => reports.push(code),
    listDeliverableFolders: async () => [],
    readFile: async () => JSON.stringify({ competitors: [
      { name: "司美格鲁肽注射液（诺和盈/Wegovy）", manufacturer: "丹麦诺和诺德公司", role: "同适应症、同给药途径的主要竞品" },
      { name: "替尔泊肽注射液（穆峰达/MOUNJARO）", manufacturer: "美国ELI LILLY AND COMPANY", role: "BMI 门槛与本品相同" }], claims: [] }) });
  await importDelivery({ id: `u-${run}`, userId: USER, workspaceDir: "/nowhere" }, { id: "legacy-rivals", status: "succeeded", deliverables: [{ id: "geo-insight" }] });
  const saved = await store.getProject(USER, created.id);
  assert.deepEqual(saved?.competitors.map((/** @type {any} */ entry) => [entry.brandName, entry.aliases]), [["诺和盈", ["Wegovy"]], ["穆峰达", ["MOUNJARO"]]]);
  assert.ok(reports.includes("competitors imported 2 of 2"));
});

test("the imported claims are offered to the card writer once, and a refusal there is one reported code that ends nothing", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `cards-${run}`, engines: ["deepseek"], coverageDays: 90 });
  const seen = /** @type {Array<{ geo: string, workspace: string }>} */ ([]);
  const reports = /** @type {string[]} */ ([]);
  let answer = /** @type {() => Promise<any>} */ (async () => ({ cards: [{}, {}], held: [{}], failed: [] }));
  const importDelivery = createGeoDeliveryImport({ store, report: (code) => reports.push(code),
    readFile: async () => JSON.stringify({ claims: [claim(1), claim(2)] }),
    refreshCards: async (geoProject, controlProject) => { seen.push({ geo: geoProject.id, workspace: controlProject.workspaceDir }); return answer(); } });
  const project = { id: `cards-${run}`, userId: USER, workspaceDir: "/the-workspace" };
  const insight = [{ id: "geo-insight", capability: "geo-insight" }];
  const result = await importDelivery(project, { id: "run_a", status: "succeeded", deliverables: insight });
  assert.deepEqual(result, { imported: 2, issues: 0, located: 0, gated: 0, carded: 2 });
  assert.deepEqual(seen, [{ geo: created.id, workspace: "/the-workspace" }], "the card writer is given the GEO project and the workspace the sources are in");
  assert.ok(reports.some((line) => line.startsWith("cards written 2, claims held 1")));
  // The next run: the card writer refuses by name; the claims were imported all the same.
  answer = async () => { throw Object.assign(new Error("no reviewer"), { code: "geo_card_reviewer_required" }); };
  const next = await importDelivery(project, { id: "run_b", status: "succeeded", deliverables: insight });
  assert.equal(next?.imported, 2);
  assert.equal(next?.carded, 0);
  assert.ok(reports.includes("geo_card_reviewer_required"));
  assert.equal((await store.listClaims(created.id)).length, 2);
});

test("a finished run's citing articles are read for their claim references once per text, and the other layers are not read", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `refs-${run}`, engines: ["deepseek"], coverageDays: 90 });
  const popular = "deliverables/geo-content/articles/p.md";
  const deep = "deliverables/geo-content/articles/d.md";
  await store.registerArticles(USER, created.id, [
    { path: popular, layer: "popular", title: "科普", groupId: null, claimIds: [], gate: "passed", safety: "clear", contentSha256: "a".repeat(64), deliverableId: "geo-content" },
    { path: deep, layer: "deep", title: "深度", groupId: null, claimIds: [], gate: "passed", safety: "clear", contentSha256: "b".repeat(64), deliverableId: "geo-content" },
  ]);
  const text = "起始剂量为每周一次 2.5 mg。[[ref:ec_AbCd1234Ef/dose@1]]\n";
  const read = /** @type {string[]} */ ([]);
  const checked = /** @type {Array<{ article: string, text: string }>} */ ([]);
  const importDelivery = createGeoDeliveryImport({ store, listDeliverableFolders: async () => [],
    readFile: async (_root, file) => { read.push(file); return text; },
    checkReferences: async (geoProject, article, body) => {
      checked.push({ article: article.layer, text: body });
      await store.setArticleReferences(geoProject.id, article.id, { refs: [{ cardId: "ec_AbCd1234Ef", claimId: "dose", revision: 1 }], status: "resolved",
        sha256: createHash("sha256").update(body).digest("hex") });
    } });
  const project = { id: `refs-${run}`, userId: USER, workspaceDir: "/the-workspace" };
  await importDelivery(project, { id: "run_refs_1", status: "succeeded", deliverables: [] });
  assert.deepEqual(checked.map((entry) => entry.article), ["popular"], "the deep analysis is the clinical layer's own prose and cites nothing sentence by sentence");
  assert.equal((await store.listArticles(created.id)).find((row) => row.path === popular)?.refStatus, "resolved");
  // Another finished run, the same text: not checked again. A changed text is.
  await importDelivery(project, { id: "run_refs_2", status: "succeeded", deliverables: [] });
  assert.equal(checked.length, 1);
  const changed = createGeoDeliveryImport({ store, listDeliverableFolders: async () => [],
    readFile: async () => `${text}另一句。`, checkReferences: async (_geo, article, body) => { checked.push({ article: article.layer, text: body }); } });
  await changed(project, { id: "run_refs_3", status: "succeeded", deliverables: [] });
  assert.equal(checked.length, 2);
  // A text that cannot be read is left unchecked, not failed.
  const unreadable = createGeoDeliveryImport({ store, report: () => {}, listDeliverableFolders: async () => [],
    readFile: async () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); }, checkReferences: async () => { throw new Error("must not be reached"); } });
  assert.ok(await unreadable(project, { id: "run_refs_4", status: "succeeded", deliverables: [] }));
});

test('automatic import completeness is scoped to business inputs, not an unread report', options, async () => {
  const created=await store.createProject({userId:USER,projectId:`receipt-${run}`,engines:['deepseek'],coverageDays:90});
  const project={id:`receipt-${run}`,userId:USER,workspaceDir:'/not-read'},reads=[];
  const importer=createGeoDeliveryImport({store,planningContext:async()=>({mode:'strategy',scopeKey:'test',basis:{groups:[]}}),
    readRunFile:async (_project,_run,path)=>{reads.push(path);if(path!=='deliverables/d/strategy.json')throw new Error('unexpected read');return JSON.stringify({summary:'Preserved strategy'});}});
  const result=await importer(project,{id:'receipt-run',status:'succeeded',effectiveAgentId:'geo-strategy',artifacts:['deliverables/d/strategy.json','deliverables/d/report.md']});
  assert.deepEqual(reads,['deliverables/d/strategy.json']);
  assert.equal(result.completeness.scope,'business_import_candidates');assert.equal(result.completeness.recordedInventoryByteVerification,'unknown');
  assert.equal(result.completeness.upstreamComplete,null);assert.equal(result.completeness.complete,true);
  assert.equal((await store.latestStrategy(created.id,{scopeKey:'test'})).summary,'Preserved strategy');
});

// Fix ledger E6-313aaacf8 (P11, idempotency): a bound (trusted-context) content run whose article is already registered by
// that same run with the same preserved bytes is a successful idempotent reconciliation (`existing`), not
// geo_plan_output_unavailable. Changed preserved bytes, a declared digest that does not match them, or another run naming the
// same path are not reconciliations: they stay refused and leave the stored row untouched.
test("a bound content replay of its own unchanged article reconciles as existing, while changed bytes, a wrong declared digest or another run are refused", options, async () => {
  const created = await store.createProject({ userId: USER, projectId: `recon-${run}`, engines: ["deepseek"], coverageDays: 90 });
  const groupId = `recon-group-${run}`;
  await database.query(`INSERT INTO evimed_geo.question_groups (id, user_id, geo_project_id, set_version, pool, name) VALUES ($1, $2, $3, 1, 'P2', 'g')`, [groupId, USER, created.id]);
  const project = { id: `recon-${run}`, userId: USER, workspaceDir: "/not-read" };
  const manifest = "deliverables/recon/articles.json", articlePath = "deliverables/recon/articles/a.md", body = "# 原样保存的文章\n";
  const sha = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");
  const entry = { path: "articles/a.md", layer: "popular", title: "Preserved", groupId, safety: "clear", channel: "wechat_mp", audience: "patient" };
  const produced = (/** @type {string} */ id) => ({ id, status: "succeeded", sessionId: "recon-session", effectiveAgentId: "geo-content", artifacts: [manifest, articlePath] });
  /** One fresh importer per attempt, reading only the preserved bytes of the run it is asked about. @param {Map<string, string>} preserved */
  const importerFor = (preserved) => createGeoDeliveryImport({ store, planningContext: async (_geo, actual) => ({ mode: "content", runId: actual.id }),
    readRunFile: async (_project, _run, file) => { if (!preserved.has(file)) throw Object.assign(new Error("No preserved bytes"), { code: "geo_plan_output_unavailable" }); return preserved.get(file); },
    readFile: async () => { throw new Error("No workspace reads"); }, listDeliverableFolders: async () => [] });
  const files = (/** @type {Record<string, any>} */ item, text = body) => new Map([[manifest, JSON.stringify({ articles: [item] })], [articlePath, text]]);

  // Positive control: the first import registers the article from the preserved bytes.
  const first = await importerFor(files(entry))(project, produced("recon-run"));
  assert.equal(first?.failed, undefined);
  assert.deepEqual([first?.files?.registered, first?.files?.existing, first?.files?.skipped], [1, 0, 0]);
  const [stored] = await store.listArticles(created.id);
  assert.deepEqual([stored.path, stored.runId, stored.deliverableId, stored.contentSha256], [articlePath, "recon-run", "recon", sha(body)]);
  const snapshot = async () => (await store.listArticles(created.id)).map((article) => [article.id, article.path, article.runId, article.contentSha256, article.channel, article.audience]);
  const before = await snapshot();

  // The defect: an unchanged replay writes nothing new (no strategy, no registration, no enrichment). It must still succeed, counted existing.
  for (const replay of [files(entry), files({ ...entry, contentSha256: sha(body) })]) {
    const again = await importerFor(replay)(project, produced("recon-run"), { recovery: true });
    assert.equal(again?.failed, undefined, "an already registered identical article is a successful idempotent reconciliation");
    assert.deepEqual([again?.files?.existing, again?.files?.registered, again?.files?.enriched, again?.files?.skipped], [1, 0, 0, 0]);
    assert.equal(again?.completeness?.complete, true);
    assert.deepEqual(await snapshot(), before);
  }
  // Positive control on the same path: a reader change on the same bytes is existing and enriched, still one row.
  const enriched = await importerFor(files({ ...entry, audience: "clinician" }))(project, produced("recon-run"), { recovery: true });
  assert.equal(enriched?.failed, undefined); assert.deepEqual([enriched?.files?.existing, enriched?.files?.enriched, enriched?.files?.registered], [1, 1, 0]);
  assert.equal((await store.listArticles(created.id)).length, 1);
  const afterEnrich = await snapshot();

  // Counterexamples: none of these may be counted existing or overwrite the stored row.
  const refusals = [
    ["changed preserved bytes", files(entry, "# 改过的字节\n"), "recon-run"],
    ["declared digest differs from the preserved bytes", files({ ...entry, contentSha256: "0".repeat(64) }), "recon-run"],
    ["another run naming the same path", files(entry), "recon-other-run"],
  ];
  for (const [label, preserved, runId] of refusals) {
    const refused = await importerFor(/** @type {Map<string, string>} */ (preserved))(project, produced(/** @type {string} */ (runId)), { recovery: true });
    assert.ok(refused?.failed?.includes("geo_plan_output_unavailable"), `${label}: refused`);
    assert.deepEqual([refused?.files?.existing, refused?.files?.registered, refused?.files?.skipped], [0, 0, 1], `${label}: not reconciled`);
    assert.equal(refused?.completeness?.complete, false, `${label}: partial`);
    assert.deepEqual(await snapshot(), afterEnrich, `${label}: stored row untouched`);
  }
});
