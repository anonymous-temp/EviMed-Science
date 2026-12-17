import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRunStore } from "../src/agentRuns.mjs";
import { createModelGatewayHandler } from "../src/modelGateway.mjs";
import { createVcrCloudEgress, createVcrSessionResolver } from "../src/vcrCloudEgress.mjs";
import { cloudPermission, deploymentCloudPermission, projectionHash } from "../src/vcrCloudProjection.mjs";
import { canonicalScenarioJson } from "@evimed/domain";

// The privacy hook sits on every model call of every project. It must cost a project that never touched clinical data
// nothing it can fail on: the session used to be resolved first, from the whole run ledger, so a damaged or oversized
// ledger refused the model call of a project with no study (`agent_runs_corrupt`, `agent_runs_too_large`) -- and
// every call parsed that ledger twice. Here: the cheap question comes first, the production resolver is pinned, and a
// project that does hold a study is still checked and still fails closed.

const origin = "https://api.example.org";
const caller = { userId: "alice", projectId: "paper-1", sessionId: "kernel-session" };

/** A store that knows nothing but what these tests tell it. @param {{ study?: boolean, rows?: any[] }} [options] */
function storeDouble({ study = false, rows = [] } = {}) {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    async holdsStudy(userId, projectId) { calls.push(`holdsStudy:${userId}:${projectId}`); return study; },
    async cloudDependencies(userId, projectId, sessionId, ids) { calls.push(`cloudDependencies:${sessionId}:${ids.length}`); return rows; },
    async inheritCloudDependency() { calls.push("inherit"); },
  };
}

/** A dependency whose source permission was revoked after the conversation read it. */
const revokedRow = { id: "prj_" + "a".repeat(48), study_id: "study-1", deleted_at: null, permission_hash: "x", cloud_permission: { schema: 1, status: "revoked" } };

test("a project that holds no study is allowed before its session or its dependencies are looked at", async () => {
  const store = storeDouble({ study: false });
  let resolved = 0;
  const egress = createVcrCloudEgress({ store, resolveSession: async () => { resolved += 1; return "never"; }, destinations: () => [origin] });
  await egress(caller, { messages: [{ role: "user", content: "an ordinary research question" }] });
  assert.equal(resolved, 0, "the ledger is not read for a project with nothing to revalidate");
  assert.deepEqual(store.calls, ["holdsStudy:alice:paper-1"]);
});

test("a project that holds a study resolves the conversation and revalidates what it read", async () => {
  const store = storeDouble({ study: true, rows: [revokedRow] });
  /** @type {any[]} */
  const resolvedFor = [];
  const egress = createVcrCloudEgress({ store, resolveSession: async (who) => { resolvedFor.push(who); return "ledger-session"; }, destinations: () => [origin] });
  await assert.rejects(egress(caller, { messages: ["cached clinical context"] }), { code: "vcr_cloud_processing_not_authorized" });
  assert.deepEqual(resolvedFor, [caller]);
  assert.deepEqual(store.calls, ["holdsStudy:alice:paper-1", "cloudDependencies:ledger-session:0"], "the dependencies are asked for under the resolved conversation");

  // The control: with nothing recorded against the conversation the same project's call goes through.
  const clean = storeDouble({ study: true, rows: [] });
  await createVcrCloudEgress({ store: clean, resolveSession: async () => "ledger-session", destinations: () => [origin] })(caller, { messages: ["an unrelated question"] });
  assert.deepEqual(clean.calls, ["holdsStudy:alice:paper-1", "cloudDependencies:ledger-session:0"]);
});

/** A project on disk with a run ledger, as the control plane keeps one. */
async function ledgerFixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "vcr-egress-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const project = { id: "paper-1", userId: "alice", rootDir: root, baseDir: root, metaDir: path.join(root, ".openscience"), workspaceDir: path.join(root, "workspace") };
  await mkdir(project.metaDir, { recursive: true });
  await mkdir(project.workspaceDir, { recursive: true });
  const bindings = new Map();
  const runs = new AgentRunStore({ get: async (_project, id) => bindings.get(id) ?? null }, { model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000 });
  runs.scheduleMonitor = () => {};
  /** A run that is running in this conversation. @param {string} sessionId */
  const start = async (sessionId) => {
    bindings.set(sessionId, { sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
    return (await runs.reserveRun(project, bindings.get(sessionId), { dispatchId: `dispatch-${sessionId}`, baselineCursor: null })).run;
  };
  const damage = () => writeFile(path.join(project.metaDir, "runs.jsonl"), "this is not a run ledger\n");
  const resolver = createVcrSessionResolver({ sourceProject: async (who) => {
    assert.deepEqual([who.userId, who.projectId], ["alice", "paper-1"]);
    return project;
  }, agentRuns: runs });
  return { project, runs, start, damage, resolver };
}

test("the production resolver files a call under the conversation its run records", async (t) => {
  const f = await ledgerFixture(t);
  const root = await f.start("conversation-a");
  await f.start("conversation-b");

  assert.equal(await f.resolver({ ...caller, sessionId: "conversation-a" }), "conversation-a");
  assert.equal(await f.resolver({ ...caller, sessionId: "unknown-session" }), "unknown-session", "a session no run owns is its own conversation");
  assert.equal(await f.resolver({ ...caller, sessionId: null }), null);

  // A subagent's session is its parent's conversation: the live progress tracker is what knows it.
  f.runs.progressTracker(root.id).children.add("child-session");
  assert.equal(await f.resolver({ ...caller, sessionId: "child-session" }), "conversation-a", "a child inherits the dependencies of its parent's conversation");

  // A call that names its run is filed under that run's conversation, the session it carries notwithstanding.
  assert.equal(await f.resolver({ ...caller, runId: root.id, sessionId: "somewhere-else" }), "conversation-a");

  // And a run that has finished is still found when it is named: a review of a delivered run is a model call too.
  await f.runs.finishInternal(f.project, root.id, { status: "succeeded", artifacts: [] });
  assert.equal(await f.resolver({ ...caller, runId: root.id }), "conversation-a");
  assert.equal(await f.resolver({ ...caller, sessionId: "conversation-a" }), "conversation-a", "its conversation is still its own once nothing is running in it");
});

/** The model gateway in front of a provider that records what reached it, with the privacy hook the server wires. */
async function gatewayFixture(t, { store, resolver }) {
  let sent = 0;
  const provider = async () => { sent += 1; return new Response(JSON.stringify({ id: "chatcmpl-1", model: "deepseek-v4-pro", choices: [{ message: { role: "assistant", content: "ok" } }] }), { headers: { "content-type": "application/json" } }); };
  const runtimeManager = { assertActiveModelGatewayToken: (token) => {
    if (token !== "runtime-token") throw Object.assign(new Error("invalid"), { status: 401, code: "model_gateway_token_invalid" });
    return { userId: "alice", projectId: "paper-1", jti: "runtime-1" };
  } };
  const gateway = createServer(createModelGatewayHandler({
    deepseekProviderEnabled: true, deepseekApiKey: "server-only-test-secret", deepseekBaseUrl: "https://provider.invalid",
    deepseekModel: "deepseek-v4-pro", modelGatewayMaxBodyBytes: 32 * 1024, modelGatewayTimeoutMs: 1_000, modelGatewayMaxResponseBytes: 32 * 1024 * 1024,
  }, runtimeManager, { fetchImpl: provider, assertModelAccess: createVcrCloudEgress({ store, resolveSession: resolver, destinations: () => [origin] }) }));
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(async () => { gateway.close(); await once(gateway, "close"); });
  const base = `http://127.0.0.1:${/** @type {any} */ (gateway.address()).port}`;
  const ask = async () => {
    const response = await fetch(`${base}/internal/model/v1/chat/completions`, {
      method: "POST", headers: { authorization: "Bearer runtime-token", "content-type": "application/json", "x-deepseek-harness-session-id": "conversation-a" },
      body: JSON.stringify({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "an ordinary question" }] }),
    });
    return { status: response.status, body: await response.text() };
  };
  return { ask, sent: () => sent };
}

test("a project with no study still has its model calls answered when its run ledger is damaged", async (t) => {
  const f = await ledgerFixture(t);
  await f.start("conversation-a");
  const store = storeDouble({ study: false });
  const gateway = await gatewayFixture(t, { store, resolver: f.resolver });
  assert.equal((await gateway.ask()).status, 200);

  await f.damage();
  const answered = await gateway.ask();
  assert.equal(answered.status, 200, answered.body);
  assert.equal(gateway.sent(), 2, "the provider was reached both times");
  assert.deepEqual(store.calls.filter((call) => call.startsWith("cloudDependencies")), [], "no dependency was looked up for a project that holds none");
});

test("a project that holds a study is still checked, and refused when its conversation cannot be read", async (t) => {
  const f = await ledgerFixture(t);
  await f.start("conversation-a");
  const revoked = storeDouble({ study: true, rows: [revokedRow] });
  const refused = await (await gatewayFixture(t, { store: revoked, resolver: f.resolver })).ask();
  assert.equal(refused.status, 403);
  assert.match(refused.body, /vcr_cloud_processing_not_authorized/);

  const clean = storeDouble({ study: true, rows: [] });
  const gateway = await gatewayFixture(t, { store: clean, resolver: f.resolver });
  assert.equal((await gateway.ask()).status, 200, "a conversation with nothing recorded against it goes through");
  assert.ok(clean.calls.some((call) => call.startsWith("cloudDependencies:conversation-a")), "and was looked up under its own conversation");

  // Fail closed: for this project an unreadable ledger is a conversation nobody can name, and nothing is sent.
  await f.damage();
  const unreadable = await gateway.ask();
  assert.equal(unreadable.status, 500);
  assert.match(unreadable.body, /agent_runs_corrupt/);
  assert.equal(gateway.sent(), 1, "the provider saw only the call made before the ledger was damaged");
});

test("the server wires the privacy hook with the resolver these tests pin, on every model path that asks it", async () => {
  // The resolver was a closure inside `createWebApiApp`, which no test could reach -- every test of the hook stubbed it with
  // `async caller => caller.sessionId`, and the first version of it resolved the project with the wrong identity (fixed
  // after manual acceptance, b4a4d7a5c, without a test). It is a module now; this holds the composition to it.
  const source = await readFile(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.match(source, /createVcrCloudEgress\(\{[^}]*resolveSession: createVcrSessionResolver\(\{ sourceProject, agentRuns \}\)/s);
  assert.doesNotMatch(source, /resolveSession: async caller =>/, "no second, untested resolver beside it");
  // And the one function it makes is the hook of the model gateway, the review model and the reply check alike.
  assert.match(source, /assertModelAccess: assertVcrCloudAccess,/);
  assert.match(source, /assertModelAccess: \(caller, body\) => assertVcrCloudAccess\?\.\(caller, body\)/);
});

// The deployment's provider agreements (2026-10-10): what a dependency that no operator attested may do, and what no agreement reopens.
const agreements = deploymentCloudPermission({ deepseekBaseUrl: origin, vcrProviderAgreements: true });
const documentId = "sfl_" + "c".repeat(22);
/** A dependency on a document of source `src_1`, which has whatever permission record the test gives it. */
const rowWith = (cloud_permission, extra = {}) => ({ id: documentId, study_id: "study-1", deleted_at: null, permission_hash: null, source_id: "src_1", cloud_permission, ...extra });
const hook = (rows, options = {}) => createVcrCloudEgress({ store: storeDouble({ study: true, rows }), resolveSession: async () => "ledger-session", destinations: () => [origin], ...options });

test("under the provider agreements a conversation that read a document nobody attested is not refused", async () => {
  await hook([rowWith(null)], { deployment: () => agreements })(caller, { messages: ["cached clinical context"] });
  await assert.rejects(hook([rowWith(null)])(caller, { messages: ["cached clinical context"] }), { code: "vcr_cloud_processing_not_authorized" },
    "without the agreements the same dependency is refused as before");
});

test("no agreement reopens a revoked source, a source that was deleted, or a study that was hidden", async () => {
  const deployment = () => agreements;
  await assert.rejects(hook([rowWith(cloudPermission({ status: "revoked" }, "operator", "2026-10-10T00:00:00.000Z"))], { deployment })(caller, { messages: ["x"] }),
    { code: "vcr_cloud_processing_not_authorized" });
  await assert.rejects(hook([rowWith(null, { source_id: null })], { deployment })(caller, { messages: ["x"] }), { code: "vcr_cloud_processing_not_authorized" });
  await assert.rejects(hook([rowWith(null, { deleted_at: new Date() })], { deployment })(caller, { messages: ["x"] }), { code: "vcr_cloud_processing_not_authorized" });
});

test("a projection stays bound to the permission an operator recorded for it, and to nothing when the agreements stood for it", async () => {
  const record = cloudPermission({ status: "approved", dataClass: "deidentified", destinations: [origin], purpose: "vcr", reference: "Partner agreement", retention: "none", training: "disabled", humanReview: "disabled" }, "operator", "2026-10-10T00:00:00.000Z");
  const reviewedUnder = projectionHash(canonicalScenarioJson(record));
  const projection = "prj_" + "d".repeat(48);
  const row = (permission_hash) => rowWith(record, { id: projection, permission_hash });
  await hook([row(reviewedUnder)], { deployment: () => agreements })(caller, { messages: ["x"] });
  await hook([row("deployment_agreements")], { deployment: () => agreements })(caller, { messages: ["x"] });
  await assert.rejects(hook([row("f".repeat(64))], { deployment: () => agreements })(caller, { messages: ["x"] }), { code: "vcr_projection_permission_changed" });
  // Its source following the deployment again, the projection reviewed under the earlier record is not retired by that.
  await hook([rowWith(null, { id: projection, permission_hash: "f".repeat(64) })], { deployment: () => agreements })(caller, { messages: ["x"] });
});

test("a document id in a request body is a dependency like a projection id: a copied context inherits it", async () => {
  const store = storeDouble({ study: true, rows: [rowWith(null)] });
  const inherited = [];
  store.inheritCloudDependency = async (...args) => { inherited.push(args); };
  const egress = createVcrCloudEgress({ store, resolveSession: async () => "ledger-session", destinations: () => [origin], deployment: () => agreements });
  await egress(caller, { messages: [`the chart ${documentId} was read earlier`] });
  assert.ok(store.calls.includes("cloudDependencies:ledger-session:1"), "the id was looked up");
  assert.deepEqual(inherited, [["study-1", "ledger-session", "ledger-session", documentId]]);
});

test('a matching algorithm checks its actual destination even when legacy reranking is disabled',async()=>{
 const record=cloudPermission({status:'approved',dataClass:'clinical',destinations:[origin],purpose:'vcr',reference:'DeepSeek-only permission',retention:'none',training:'disabled',humanReview:'disabled'},'operator','2026-11-05T00:00:00.000Z');
 const store=storeDouble({study:true,rows:[rowWith(record)]});
 await createVcrCloudEgress({store,resolveSession:async()=>caller.sessionId,destinations:()=>[origin]})(caller,{input:'patient'});
 await assert.rejects(createVcrCloudEgress({store,resolveSession:async()=>caller.sessionId,destinations:()=>['https://embedding.example.org']})(caller,{input:'patient'}),{code:'vcr_cloud_processing_not_authorized'});
});
