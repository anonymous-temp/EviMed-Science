// 循证 GEO in the real hosted app over HTTP, against a real PostgreSQL:
// creating a GEO project makes a real control-plane project (the same path as
// `POST /api/projects`), a brand written by the run names it, the audience
// decides who sees the module, readiness and metrics report it, and deleting
// the control-plane project or the account takes the GEO rows with it.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { geoScreenshotFile } from "../src/geoScreenshots.mjs";
import { RECEIPT_FORMAT_VERSION, receiptFileFor } from "@evimed/domain";
import { geoRuntimeWrite } from "../src/geoWrites.mjs";
import { issueModelGatewayRuntimeToken } from "../src/runtimeManager.mjs";
import { createWebApiApp } from "../src/server.mjs";
import { createGeoTestDatabase } from "./helpers/geoTestDatabase.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

const suffix = randomUUID().slice(0, 8);
const accounts = { operator: `ops${suffix}`, preview: `preview${suffix}`, reader: `reader${suffix}`, leaver: `leaver${suffix}`,
  lastLeaver: `lastleaver${suffix}` };
const PASSWORD = "test-only-geo-password";
/** @type {any} */
let context = null;
/** @type {Awaited<ReturnType<typeof createGeoTestDatabase>> | null} */
let isolated = null;

before(async () => {
  if (!databaseUrl) return;
  isolated = await createGeoTestDatabase(databaseUrl, "geoapp");
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-geo-app-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local", bootstrapUser: "", bootstrapPassword: "",
    stateStore: "postgres", requireSharedStateStore: true, databaseUrl: isolated.url,
    modelGatewaySigningSecret: "test-geo-app-signing-secret-0123456789abcdef", operatorMetricsToken: "test-only-metrics-token",
    operatorUsers: [accounts.operator], geoEnabled: true, geoAudience: "operators", geoPreviewUsers: [accounts.preview, accounts.leaver, accounts.lastLeaver] });
  for (const id of Object.values(accounts)) await app.store.createUser(id, PASSWORD, id);
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  /** @type {Record<string, Record<string, string>>} */
  const sessions = {};
  for (const [role, id] of Object.entries(accounts)) {
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: id, password: PASSWORD }) });
    const body = await login.json();
    sessions[role] = { "content-type": "application/json", cookie: String(login.headers.get("set-cookie")).split(";")[0],
      "x-open-science-csrf": body.data.csrfToken };
  }
  context = { app, base, sessions, dataDir };
});

after(async () => {
  if (context) {
    await context.app.close();
    await rm(context.dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  await isolated?.drop();
});

/** @param {string} role @param {string} method @param {string} route @param {unknown} [body] */
async function call(role, method, route, body) {
  const response = await fetch(`${context.base}${route}`, { method, headers: context.sessions[role], body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

/** @param {string} sql @param {unknown[]} values */
const rows = async (sql, values) => (await context.app.store.database.query(sql, values)).rows;

test("a new GEO project is a real control-plane project with no conversation until it is opened, then keeps the one it opened, and is listed", options, async () => {
  const created = await call("preview", "POST", "/api/geo/projects", { brandName: "Wegovy", coverageDays: 60 });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id, projectId, sessionId, bound } = created.body.data;
  const [control] = await rows("SELECT id, name FROM evimed_control.projects WHERE user_id = $1 AND id = $2", [accounts.preview, projectId]);
  assert.deepEqual(control, { id: projectId, name: "Wegovy" });
  assert.equal(projectId, "wegovy", "derived from the name the way POST /api/projects derives it");
  // Creating the project begins no conversation and starts no runtime: the primary is made when the person opens it.
  assert.deepEqual([sessionId, bound], [null, false]);
  const project = await context.app.store.requireProject(await context.app.store.userById(accounts.preview), projectId);
  assert.equal(context.app.runtimeManager.runtimes.has(context.app.runtimeManager.key(project)), false, "creation never starts a runtime");
  assert.deepEqual(await context.app.researchSessions.list(project), [], "and binds no session");
  const page = await call("preview", "GET", `/api/geo/projects/${id}`);
  assert.equal(page.body.data.sessionId, null, "none yet: the page's read never begins one");
  assert.equal(page.body.data.coverageDays, 60);
  // The owner's explicit open begins the project's conversation (in the mock kernel); the page and every later open keep that one.
  // The native inventory is proven against the runtime's generation, which a real runtime gets with its model-gateway token and the
  // mock one does not: the runtime this test starts carries one, as the composition fixtures' do.
  const manager = context.app.runtimeManager, start = manager.start;
  manager.start = async (/** @type {any[]} */ ...args) => {
    const runtime = await start.apply(manager, args);
    if (typeof runtime.modelGatewayTokenJti !== "string") runtime.modelGatewayTokenJti = "geo-app-generation";
    return runtime;
  };
  try {
    const opened = await call("preview", "POST", `/api/geo/projects/${id}/conversation/open`, { target: { kind: "primary" } });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.data.projectId, projectId);
    assert.deepEqual(opened.body.data.scope, { kind: "geo", geoProjectId: id, sessionId: opened.body.data.sessionId });
    assert.match(opened.body.data.sessionId, /^[A-Za-z0-9_-]{1,128}$/);
    assert.equal((await call("preview", "GET", `/api/geo/projects/${id}`)).body.data.sessionId, opened.body.data.sessionId);
    assert.equal((await call("preview", "POST", `/api/geo/projects/${id}/conversation/open`, { target: { kind: "primary" } })).body.data.sessionId,
      opened.body.data.sessionId, "a second open keeps the project's conversation");
    // Another account that sees the module opens nothing of it, and begins no conversation in it.
    const foreign = await call("operator", "POST", `/api/geo/projects/${id}/conversation/open`, { target: { kind: "primary" } });
    assert.deepEqual([foreign.status, foreign.body.code], [404, "geo_project_not_found"], JSON.stringify(foreign.body));
    assert.equal((await call("preview", "GET", `/api/geo/projects/${id}`)).body.data.sessionId, opened.body.data.sessionId);
  } finally {
    manager.start = start;
  }
  // The same account naming a second project alike gets its own id.
  const second = await call("preview", "POST", "/api/geo/projects", { brandName: "Wegovy" });
  assert.equal(second.body.data.projectId, "wegovy-2");
  const listed = await call("preview", "GET", "/api/geo/projects");
  assert.deepEqual(listed.body.data.projects.map((/** @type {any} */ row) => row.name).sort(), ["Wegovy", "Wegovy"]);
  assert.equal(listed.body.data.projects.some((/** @type {any} */ row) => row.id === id), true);
});

test("a project made before its brand is known is named by the brand the run writes; a chosen name is kept", options, async () => {
  const created = await call("preview", "POST", "/api/geo/projects", {});
  const { id, projectId } = created.body.data;
  assert.deepEqual((await rows("SELECT name FROM evimed_control.projects WHERE user_id = $1 AND id = $2", [accounts.preview, projectId]))[0], { name: "新循证 GEO 项目" });
  const geo = context.app.geo;
  const project = await geo.store.getProject(accounts.preview, id);
  const written = await geoRuntimeWrite({ store: geo.store, project, what: "product", body: { data: { brandName: "玛仕度肽" } }, renameProject: geo.renameProject });
  assert.equal(written.ok, true);
  assert.deepEqual((await rows("SELECT name FROM evimed_control.projects WHERE user_id = $1 AND id = $2", [accounts.preview, projectId]))[0], { name: "玛仕度肽" });
  const named = await call("preview", "POST", "/api/geo/projects", { brandName: "司美格鲁肽" });
  const namedProject = await geo.store.getProject(accounts.preview, named.body.data.id);
  await geoRuntimeWrite({ store: geo.store, project: namedProject, what: "product", body: { data: { brandName: "诺和盈" } }, renameProject: geo.renameProject });
  assert.deepEqual((await rows("SELECT name FROM evimed_control.projects WHERE user_id = $1 AND id = $2", [accounts.preview, named.body.data.projectId]))[0],
    { name: "司美格鲁肽" });
  const page = await call("preview", "GET", `/api/geo/projects/${named.body.data.id}`);
  assert.equal(page.body.data.name, "司美格鲁肽", "the project's own name, not the brand written after it");
  // A researcher's rename of the project is what 循证 GEO calls it from then on.
  const renamed = await call("preview", "PATCH", `/api/projects/${named.body.data.projectId}`, { name: "司美格鲁肽 2026 H1" });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal((await call("preview", "GET", `/api/geo/projects/${named.body.data.id}`)).body.data.name, "司美格鲁肽 2026 H1");
});

test("under the operators audience a reader sees nothing of it; operators and the preview list do", options, async () => {
  const reader = await call("reader", "GET", "/api/geo/projects");
  assert.deepEqual([reader.status, reader.body.code], [404, "geo_not_enabled"]);
  assert.equal((await call("reader", "GET", "/api/me")).body.data.features.geo, false);
  for (const role of ["operator", "preview"]) {
    assert.equal((await call(role, "GET", "/api/geo/projects")).status, 200, role);
    assert.equal((await call(role, "GET", "/api/me")).body.data.features.geo, true, role);
  }
  const anonymous = await fetch(`${context.base}/api/geo/projects`);
  assert.equal(anonymous.status, 401);
});

test("readiness names the module and what it is waiting for; the metrics say it is on", options, async () => {
  const ready = await (await fetch(`${context.base}/api/ready`)).json();
  const geo = ready.data.checks.geo;
  assert.equal(geo.ok, true, JSON.stringify(geo));
  assert.equal(geo.audience, "operators");
  assert.equal(geo.warnings.includes("geo_worker_missing"), false, "the worker is composed with the module");
  assert.deepEqual(geo.worker.missing, [], "every loop of the worker has its function");
  assert.ok(geo.warnings.includes("geo_market_unconfigured"), "what lives outside the platform is still a warning");
  const text = await (await fetch(`${context.base}/api/ops/metrics`, { headers: { authorization: "Bearer test-only-metrics-token" } })).text();
  assert.match(text, /^open_science_geo_enabled 1$/m);
  assert.match(text, /^open_science_geo_tables_readable 1$/m);
});

test('market capacity project identifiers are restricted to operator metrics',options,async()=>{
  const worker=context.app.geo.worker,previous=worker.marketCapacityDiagnostics,geoId=`geo_${'a'.repeat(32)}`;
  worker.marketCapacityDiagnostics=()=>({projectIds:[geoId],truncated:true,at:new Date().toISOString()});
  try {
    const ready=await (await fetch(`${context.base}/api/ready`)).text();assert.equal(ready.includes(geoId),false);
    const unauth=await fetch(`${context.base}/api/ops/metrics`);assert.equal(unauth.status,401);assert.equal((await unauth.text()).includes(geoId),false);
    const metrics=await fetch(`${context.base}/api/ops/metrics`,{headers:{authorization:'Bearer test-only-metrics-token'}});
    assert.equal(metrics.status,200);const text=await metrics.text();
    assert.match(text,new RegExp(`open_science_geo_market_incomplete_project\\{geo_project_id="${geoId}"\\} 1`));
    assert.match(text,/open_science_geo_market_incomplete_projects_truncated 1/);
  } finally {worker.marketCapacityDiagnostics=previous;}
});

test("deleting the control-plane project takes its GEO rows; deleting the account takes the account's", options, async () => {
  const created = await call("preview", "POST", "/api/geo/projects", { brandName: "Deleted Brand" });
  const { id, projectId } = created.body.data;
  const geo = context.app.geo;
  const project = await geo.store.getProject(accounts.preview, id);
  await geoRuntimeWrite({ store: geo.store, project, what: "claims", body: { items: [{ claimKey: "c", statement: "s", quote: "q", sourceRef: "r" }] } });
  const deleted = await call("preview", "DELETE", `/api/projects/${projectId}`, { confirm: projectId });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.deepEqual(await rows("SELECT id FROM evimed_geo.projects WHERE id = $1", [id]), []);
  assert.deepEqual(await rows("SELECT id FROM evimed_geo.claims WHERE geo_project_id = $1", [id]), []);

  const leaving = await call("leaver", "POST", "/api/geo/projects", { brandName: "Leaving" });
  assert.equal(leaving.status, 201);
  const gone = await call("leaver", "DELETE", "/api/account", { confirm: accounts.leaver, password: PASSWORD });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.deepEqual(await rows("SELECT id FROM evimed_geo.projects WHERE user_id = $1", [accounts.leaver]), []);
});

test("an article's gate is read from the project's run ledger: the newest run holding its deliverable", options, async () => {
  const created = await call("preview", "POST", "/api/geo/projects", { brandName: "Ledger Brand" });
  const geo = context.app.geo;
  const project = await geo.store.getProject(accounts.preview, created.body.data.id);
  const map = await geoRuntimeWrite({ store: geo.store, project, what: "questions",
    body: { data: { groups: [{ pool: "P1", name: "g", questions: [{ text: "q", isMeasured: true }] }] } } });
  const item = (/** @type {string} */ deliverable) => ({ path: `deliverables/${deliverable}/card.md`, layer: "card", groupId: map.ids[0], claimIds: [],
    safety: "clear", contentSha256: "d".repeat(64), gate: "passed" });
  const listed = /** @type {any[]} */ ([]);
  // The gate graded the file `run_old` delivered at the bytes the run declares for it (a pass counts for those bytes alone, M-10).
  const owner = await context.app.store.userById(accounts.preview);
  const control = await context.app.store.requireProject(owner, project.projectId);
  const receipt = { formatVersion: RECEIPT_FORMAT_VERSION, runId: "run_old", bundleVersion: "1", domainVersion: "1", entries: [{
    deliverableId: "geo-content", contractKind: "geo-content-pack", capability: "geo-content", attempt: 1, acceptedAt: "2026-09-24T01:00:00.000Z", notices: [],
    files: [{ path: "deliverables/geo-content/card-2.md", sha256: "d".repeat(64), bytes: 1 }] }] };
  await mkdir(path.dirname(path.join(control.workspaceDir, receiptFileFor("run_old"))), { recursive: true });
  await writeFile(path.join(control.workspaceDir, receiptFileFor("run_old")), JSON.stringify(receipt));
  const original = context.app.agentRuns.list;
  context.app.agentRuns.list = async (/** @type {any} */ controlProject) => {
    listed.push(controlProject.id);
    return [
      { id: "run_old", status: "succeeded", startedAt: "2026-09-24T01:00:00.000Z", deliverables: [{ id: "geo-content", status: "delivered", lastVerdict: "pass" }] },
      { id: "run_new", status: "succeeded", startedAt: "2026-09-25T01:00:00.000Z", deliverables: [{ id: "geo-content", status: "delivered", lastVerdict: "unverified" }] },
      { id: "run_other", status: "failed", startedAt: "2026-09-25T02:00:00.000Z", deliverables: [{ id: "geo-other", status: "failed" }] },
    ];
  };
  try {
    const written = await geoRuntimeWrite({ store: geo.store, project, what: "articles", body: { items: [item("geo-content"), item("geo-other"), item("geo-missing")] },
      articleGate: geo.articleGate });
    assert.deepEqual(written.articles.map((/** @type {any} */ entry) => entry.gate), ["unverified", "failed", "unverified"],
      "the newest run's verdict, a failed run's, and a deliverable no run holds — never the run's own 'passed'");
    const named = await geoRuntimeWrite({ store: geo.store, project, what: "articles",
      body: { items: [{ ...item("geo-content"), path: "deliverables/geo-content/card-2.md", runId: "run_old" }] }, articleGate: geo.articleGate });
    assert.deepEqual(named.articles.map((/** @type {any} */ entry) => entry.gate), ["passed"], "a named run is the one asked");
    // The skill's `articles/<id>.md` is relative to the deliverable folder:
    // the same file name in two batches is two articles, at workspace paths.
    const relative = await geoRuntimeWrite({ store: geo.store, project, what: "articles", articleGate: geo.articleGate,
      body: { items: [{ ...item("geo-content"), path: "articles/card.md", deliverableId: "geo-content" },
        { ...item("geo-other"), path: "articles/card.md", deliverableId: "geo-other" }] } });
    assert.deepEqual(relative.articles.map((/** @type {any} */ entry) => [entry.path, entry.gate]),
      [["deliverables/geo-content/articles/card.md", "unverified"], ["deliverables/geo-other/articles/card.md", "failed"]]);
    assert.equal(new Set(relative.ids).size, 2);
    assert.equal(await geo.articleRunId(project, "geo-content"), "run_new", "the newest run holding the deliverable");
    assert.ok(listed.every((id) => id === created.body.data.projectId), "the ledger read is the GEO project's own");
  } finally {
    context.app.agentRuns.list = original;
  }
});

test("a pass counts for an article only when the receipt graded the very bytes the run declares for it (M-10)", options, async () => {
  const created = await call("preview", "POST", "/api/geo/projects", { brandName: "Graded Brand" });
  const geo = context.app.geo;
  const project = await geo.store.getProject(accounts.preview, created.body.data.id);
  const control = await context.app.store.requireProject(await context.app.store.userById(accounts.preview), project.projectId);
  const sha = (/** @type {string} */ value) => createHash("sha256").update(value).digest("hex");
  // Two articles of one deliverable. The gate graded `good` as it is now, and `edited` as another text: the run changed it afterwards.
  const text = { good: "# 好稿\n每周一次。\n", edited: "# 改过的稿\n每周两次。\n" };
  const graded = { good: text.good, edited: "# 评审时的稿\n每周一次。\n" };
  const folder = path.join(control.workspaceDir, "deliverables", "geo-content", "articles");
  await mkdir(folder, { recursive: true });
  for (const [name, body] of Object.entries(text)) await writeFile(path.join(folder, `${name}.md`), body);
  const receipt = { formatVersion: RECEIPT_FORMAT_VERSION, runId: "run_graded", bundleVersion: "1", domainVersion: "1", entries: [{
    deliverableId: "geo-content", contractKind: "geo-content-pack", capability: "geo-content", attempt: 1, acceptedAt: "2026-10-10T01:00:00.000Z", notices: [],
    files: Object.entries(graded).map(([name, body]) => ({ path: `deliverables/geo-content/articles/${name}.md`, sha256: sha(body), bytes: Buffer.byteLength(body) })) }] };
  await mkdir(path.dirname(path.join(control.workspaceDir, receiptFileFor("run_graded"))), { recursive: true });
  await writeFile(path.join(control.workspaceDir, receiptFileFor("run_graded")), JSON.stringify(receipt));
  const original = context.app.agentRuns.list;
  context.app.agentRuns.list = async () => [{ id: "run_graded", status: "succeeded", startedAt: "2026-10-10T00:00:00.000Z",
    deliverables: [{ id: "geo-content", status: "delivered", lastVerdict: "pass" }] }];
  try {
    const gate = (/** @type {string} */ name, /** @type {string | null} */ contentSha256) => geo.articleGate(project,
      { runId: "run_graded", deliverableId: "geo-content", path: `deliverables/geo-content/articles/${name}.md`, contentSha256 });
    assert.equal(await gate("good", sha(text.good)), "passed", "the declared bytes are the graded bytes");
    assert.equal(await gate("good", sha("another text")), "unverified", "a declaration of other bytes is not covered by the pass");
    assert.equal(await gate("edited", sha(text.edited)), "unverified", "the file was changed after grading and declared again: those bytes were never graded");
    assert.equal(await gate("unnamed", sha("x")), "unverified", "a file the receipt does not name was not graded");
    assert.equal(await gate("good", null), "unverified", "no declared bytes, nothing for the pass to be about");
    // What a send is held to is the same record: the receipt's hash for the file, or null where it names none.
    const graded = (/** @type {string} */ name) => geo.gradedSha256(project, { runId: "run_graded", deliverableId: "geo-content", path: `deliverables/geo-content/articles/${name}.md` });
    assert.equal(await graded("good"), sha(text.good));
    assert.equal(await graded("edited"), sha("# 评审时的稿\n每周一次。\n"), "the bytes the gate saw, not the ones at rest now");
    assert.equal(await graded("unnamed"), null);
    assert.equal(await geo.gradedSha256(project, { runId: null, deliverableId: "geo-other", path: "deliverables/geo-other/articles/x.md" }), null, "a deliverable no run holds");
    // Through the registration the run makes: the stored verdict is the bound one.
    const map = await geoRuntimeWrite({ store: geo.store, project, what: "questions",
      body: { data: { groups: [{ pool: "P1", name: "g", questions: [{ text: "q", isMeasured: true }] }] } } });
    const item = (/** @type {string} */ name) => ({ path: `deliverables/geo-content/articles/${name}.md`, layer: "card", groupId: map.ids[0], claimIds: [],
      safety: "clear", contentSha256: sha(/** @type {Record<string, string>} */ (text)[name]), runId: "run_graded", deliverableId: "geo-content" });
    const written = await geoRuntimeWrite({ store: geo.store, project, what: "articles", body: { items: [item("good"), item("edited")] }, articleGate: geo.articleGate });
    assert.deepEqual(written.articles.map((/** @type {any} */ entry) => entry.gate), ["passed", "unverified"]);
    const stored = await geo.store.listArticles(project.id);
    assert.deepEqual(["good", "edited"].map((name) => stored.find((/** @type {any} */ article) => article.path.endsWith(`${name}.md`)).status), ["publishable", "draft"],
      "only the article whose bytes were graded is publishable");
  } finally {
    context.app.agentRuns.list = original;
  }
});

test("deleting a project or an account removes the screenshots only its answers showed", options, async () => {
  const { dataDir } = context;
  const own = "1".repeat(56) + suffix;
  const shared = "2".repeat(56) + suffix;
  const leaverOwn = "3".repeat(56) + suffix;
  for (const sha of [own, shared, leaverOwn]) {
    await mkdir(path.dirname(geoScreenshotFile(dataDir, sha)), { recursive: true });
    await writeFile(geoScreenshotFile(dataDir, sha), "png");
  }
  const snapshot = async (/** @type {string} */ user, /** @type {string} */ geoId, /** @type {string} */ sha) => context.app.store.database.query(
    `INSERT INTO evimed_geo.snapshots (id, user_id, geo_project_id, status, screenshot_sha256) VALUES ($1, $2, $3, 'valid', $4)`,
    [`s-${randomUUID()}`, user, geoId, sha]);
  const first = (await call("preview", "POST", "/api/geo/projects", { brandName: "Shots One" })).body.data;
  const second = (await call("preview", "POST", "/api/geo/projects", { brandName: "Shots Two" })).body.data;
  await snapshot(accounts.preview, first.id, own);
  await snapshot(accounts.preview, first.id, shared);
  await snapshot(accounts.preview, second.id, shared);
  const deleted = await call("preview", "DELETE", `/api/projects/${first.projectId}`, { confirm: first.projectId });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  await assert.rejects(stat(geoScreenshotFile(dataDir, own)), { code: "ENOENT" }, "a screenshot only the deleted project showed is gone");
  assert.ok(await stat(geoScreenshotFile(dataDir, shared)), "one another project still shows is kept");

  const leaving = await call("lastLeaver", "POST", "/api/geo/projects", { brandName: "Leaving Shots" });
  assert.equal(leaving.status, 201, JSON.stringify(leaving.body));
  await snapshot(accounts.lastLeaver, leaving.body.data.id, leaverOwn);
  const gone = await call("lastLeaver", "DELETE", "/api/account", { confirm: accounts.lastLeaver, password: PASSWORD });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  await assert.rejects(stat(geoScreenshotFile(dataDir, leaverOwn)), { code: "ENOENT" });
});


test("the real runtime gateway registers existing unverified drafts and refuses missing, empty or symlink files itemwise", options, async () => {
  const created = await call("preview", "POST", "/api/geo/projects", { brandName: "Artifact Wiring" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id, projectId } = created.body.data;
  const owner = await context.app.store.userById(accounts.preview);
  const project = await context.app.store.requireProject(owner, projectId);
  const jti = `fixture_${randomUUID()}`;
  const token = issueModelGatewayRuntimeToken({ secret: context.app.config.modelGatewaySigningSecret,
    userId: owner.id, projectId, jti });
  const runtime = { modelGatewayToken: token, modelGatewayTokenJti: jti };
  context.app.runtimeManager.activateModelGatewayRuntime(project, runtime);
  const internal = async (/** @type {string} */ what, /** @type {any} */ payload) => {
    const response = await fetch(`${context.base}/internal/geo/v1/write`, { method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ what, ...payload }) });
    const envelope = await response.json();
    return { status: response.status, body: envelope.data ?? envelope };
  };
  try {
    const group = await internal("questions", { data: { groups: [{ pool: "P1", name: "Partial safety explanation",
      questions: [{ text: "What does a reporting signal establish?", isMeasured: false }] }] } });
    assert.equal(group.status, 200, JSON.stringify(group.body));
    assert.equal(group.body.ok, true, JSON.stringify(group.body));
    const folder = "deliverables/geo-content-file-wiring/articles";
    await mkdir(path.join(project.workspaceDir, folder), { recursive: true });
    const draft = "An unverified partial draft: a reporting signal does not establish incidence or causality.\n";
    await writeFile(path.join(project.workspaceDir, folder, "present.md"), draft);
    await writeFile(path.join(project.workspaceDir, folder, "empty.md"), "");
    await symlink("present.md", path.join(project.workspaceDir, folder, "symlink.md"));
    const written = await internal("articles", { items: ["missing", "present", "empty", "symlink"].map(name => ({
      path: `${folder}/${name}.md`, layer: "popular", groupId: group.body.ids[0], claimIds: [], safety: "clear",
      contentSha256: createHash("sha256").update(name === "empty" ? "" : draft).digest("hex"), gate: "passed",
    })) });
    assert.equal(written.status, 200, JSON.stringify(written.body));
    assert.equal(written.body.ok, true, JSON.stringify(written.body));
    assert.equal(written.body.ids.length, 1);
    assert.deepEqual(written.body.articles.map((/** @type {any} */ row) => ({ path: row.path, gate: row.gate })),
      [{ path: `${folder}/present.md`, gate: "unverified" }], "a useful partial draft stays accepted without a verified card or run verdict");
    assert.equal(written.body.issues.filter((/** @type {any} */ issue) => issue.code === "not_found").length, 2);
    assert.ok(written.body.issues.some((/** @type {any} */ issue) => issue.code === "unavailable"));
    assert.deepEqual(await rows("SELECT path, gate FROM evimed_geo.articles WHERE geo_project_id=$1", [id]),
      [{ path: `${folder}/present.md`, gate: "unverified" }], "the real database has only the file that exists safely in the full owner's workspace");
  } finally {
    context.app.runtimeManager.deactivateModelGatewayRuntime(runtime);
  }
});
