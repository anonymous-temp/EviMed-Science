import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { RuntimeManager, issueEviMedWorkloadToken } from "../src/runtimeManager.mjs";
import { createCapsuleGatewayHandler } from "../src/capsuleGateway.mjs";
import { SOURCE_SCOPE_UNAVAILABLE_CONTEXT } from "@evimed/domain";
import { memoryMetricFamilies, resetMemoryMetrics } from "../src/memoryMetrics.mjs";

async function fixture(t, { sessions = null, recallItems = [], nativeRoutes = null, subscriptions = null, clinicalContext = null, noteInForce = true, noteStatus = "approved", recallLimits = {}, resident = null } = {}) {
  const dir = await mkdtemp("/tmp/evimed-capsule-gateway-");
  const secret = randomBytes(32).toString("hex");
  const project = { userId: "owner", id: "project-one" };
  const manager = new RuntimeManager({ evimedWorkloadSigningSecret: secret });
  const issue = (input = {}) => issueEviMedWorkloadToken({ secret, userId: project.userId, projectId: project.id, ...input });
  const token = issue();
  const tokenFile = `${dir}/workload.token`;
  await writeFile(tokenFile, token, { mode: 0o600 });
  const runtime = { workloadTokenFile: tokenFile };
  manager.runtimes.set(manager.key(project), runtime);
  const calls = [];
  const service = {
    recall: async (userId, input) => { calls.push({ action: "recall", userId, input }); return { items: structuredClone(recallItems), contextOnly: true }; },
    note: async (userId, projectId, input) => { calls.push({ action: "note", userId, projectId, input }); return { id: "note-1", payload: { status: noteStatus, capsuleId: "notes-capsule" } }; },
    // Whether the capsule a note landed in is read (`CapsuleService.inForce`): the account's one list, in every project.
    inForce: async (userId, capsuleId) => { calls.push({ action: "inForce", userId, capsuleId }); return noteInForce; },
  };
  let exists = true;
  let authorize;
  const authorized = new Promise((resolve) => { authorize = resolve; });
  const store = { userById: async () => exists ? { id: project.userId } : null,
    requireProject: async (user, id) => { assert.equal(user.id, project.userId); assert.equal(id, project.id); authorize(); return project; } };
  const handler = createCapsuleGatewayHandler({ runtimeManager: manager, store, service, sessions, nativeRoutes, subscriptions, clinicalContext, resident, ...recallLimits });
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const base = `http://127.0.0.1:${server.address().port}/internal/capsules/v1`;
  const request = (action, body, credential = token) => fetch(`${base}/${action}`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${credential}` }, body: JSON.stringify(body),
  });
  return { base, authorized, manager, project, runtime, tokenFile, token, issue, calls, request, removeUser: () => { exists = false; } };
}

test("runtime capsule gateway derives identity only from an active signed workload", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request("recall", { query: "methods" }, "invalid")).status, 401);
  assert.equal((await f.request("recall", { query: "methods" }, f.issue({ userId: "other" }))).status, 401);
  assert.equal((await f.request("recall", { query: "methods", projectId: "other" })).status, 400);
  const response = await f.request("recall", { query: "methods", factKinds: ["preference"], scope: "all", since: null });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).contextOnly, true);
  assert.equal(f.calls[0].userId, "owner");
  assert.equal(f.calls[0].input.projectId, "project-one");
  assert.deepEqual(f.calls[0].input.factKinds, ["preference"]);
});

test('a clinical source dependency prevents shared notes while ordinary recall and a fresh conversation still work',async t=>{
  let clinical=true;
  const f=await fixture(t,{clinicalContext:async identity=>{assert.equal(identity.userId,'owner');return clinical;}});
  const note=await f.request('note',{factKind:'preference',content:'Synthetic patient fact'});
  assert.equal(note.status,200);assert.equal((await note.json()).takesEffect,false);
  assert.equal(f.calls.filter(row=>row.action==='note').length,0);
  assert.equal((await f.request('recall',{query:'study methods'})).status,200);
  clinical=false;
  assert.equal((await (await f.request('note',{factKind:'preference',content:'Use concise tables'})).json()).takesEffect,true);
  assert.equal(f.calls.filter(row=>row.action==='note').length,1);
});

test("a recall takes no time of its own and no account: the old time field is refused with every other unknown field", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request("recall", { query: "dose", scope: "conversation" })).status, 200);
  assert.equal((await f.request("recall", { query: "dose", scope: "conversation", asOf: "2025-06-30" })).status, 400, "the records engine that answered it is gone (2026-10-25)");
  assert.equal((await f.request("recall", { query: "dose", userId: "someone-else" })).status, 400);
  assert.equal(f.calls.filter((call) => call.action === "recall").length, 0, "the capsule is asked of nothing for a scope that is the conversation's alone");
});

// Review M6 (owner ruling of 2026-10-10): the recall tool is the one path to the memory the profile does not carry.
const toolCounter = (name, label, value) => memoryMetricFamilies().find((family) => family.name === name)?.series.find((item) => item.labels?.[label] === value)?.value;

test("the recall tool answers with five by default and eight at most, asks for what the question reaches and not the standing profile, and counts what it gave", async (t) => {
  resetMemoryMetrics();
  const items = Array.from({ length: 12 }, (_, index) => ({ id: `fact_${index}`, capsuleId: "cap", factKind: "preference", content: `偏好 ${index}`, origin: "explicit" }));
  const f = await fixture(t, { recallItems: items });
  const count = async (body) => (await (await f.request("recall", { query: "偏好", ...body })).json()).items.length;
  assert.equal(await count({}), 5, "the default");
  assert.equal(await count({ limit: 8 }), 8, "asked for eight");
  assert.equal(await count({ limit: 30 }), 8, "asked for more than the most: the most");
  assert.equal(await count({ limit: 2 }), 2);
  assert.equal((await f.request("recall", { query: "x", limit: 0 })).status, 400);
  assert.equal((await f.request("recall", { query: "x", limit: "many" })).status, 400);
  assert.equal(toolCounter("open_science_memory_recall_tool_total", "outcome", "hit"), 4);
  assert.equal(toolCounter("open_science_memory_recall_tool_items_total", "what", "items"), 5 + 8 + 8 + 2);

  const narrow = await fixture(t, { recallItems: items, recallLimits: { recallLimit: 3, recallMaxLimit: 4 } });
  assert.equal((await (await narrow.request("recall", { query: "偏好" })).json()).items.length, 3, "an operator's default");
  assert.equal((await (await narrow.request("recall", { query: "偏好", limit: 8 })).json()).items.length, 4, "and an operator's most");
});

test("a recall that reaches nothing above the relevance floor says so, and a paused one says what it is instead", async (t) => {
  resetMemoryMetrics();
  const f = await fixture(t, { recallItems: [] });
  const empty = await (await f.request("recall", { query: "完全无关的问题" })).json();
  assert.deepEqual(empty.items, []);
  assert.equal(empty.notice, "没有达到相关度下限的记忆。可以换个说法再查一次，或不依赖记忆直接回答。");
  assert.equal(toolCounter("open_science_memory_recall_tool_total", "outcome", "empty"), 1);

  const found = await fixture(t, { recallItems: [{ id: "fact_1", capsuleId: "cap", factKind: "preference", content: "偏好中文", origin: "explicit" }] });
  assert.equal("notice" in await (await found.request("recall", { query: "偏好" })).json(), false, "an answer with something in it carries no notice");

  const paused = await fixture(t, { recallItems: [], sessions: { running: async () => [], state: async () => ({ trialCapsuleId: null }),
    paused: async () => ({ learning: false, recall: true, trial: false }), recordRecall: async () => {} } });
  const pausedAnswer = await (await paused.request("recall", { query: "偏好" })).json();
  assert.equal(pausedAnswer.mode, "paused");
  assert.match(pausedAnswer.notice, /用户已暂停记忆/, "the researcher's pause is not mistaken for an empty store");
  assert.equal(toolCounter("open_science_memory_recall_tool_total", "outcome", "paused"), 1);

});

test("capsule credentials stop working on expiry, rotation, runtime stop or account deletion", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request("recall", { query: "x" }, f.issue({ nowSeconds: Math.floor(Date.now() / 1000) - 400 }))).status, 401);
  const rotated = f.issue();
  await writeFile(f.tokenFile, rotated);
  assert.equal((await f.request("recall", { query: "x" })).status, 401);
  assert.equal((await f.request("recall", { query: "x" }, rotated)).status, 200);
  f.removeUser();
  assert.equal((await f.request("recall", { query: "x" }, rotated)).status, 401);
  f.manager.runtimes.clear();
  await assert.rejects(f.manager.assertActiveEviMedWorkloadToken(rotated), { code: "evimed_workload_token_invalid" });
});

test("a runtime note is the assistant's wording, takes effect at once, and rejects authority fields and oversized input", async (t) => {
  const f = await fixture(t);
  const noted = await f.request("note", { factKind: "preference", content: "Remember methods", origin: "explicit" });
  assert.equal(noted.status, 200);
  // No confirmation step (owner ruling 2026-09-19): the answer says the note
  // is in force, and the model's own "explicit" is not the researcher's word.
  const body = await noted.json();
  assert.equal(body.reviewRequired, false);
  assert.equal(body.takesEffect, true);
  assert.equal(f.calls[0].input.origin, "inferred");
  assert.equal((await f.request("note", { factKind: "preference", content: "x", status: "approved" })).status, 400);
  assert.equal((await f.request("note", { content: "x".repeat(70000) })).status, 413);
  assert.equal((await f.request("delete", {})).status, 404);
});


test("an authorized slow request is revoked before memory mutation after runtime stop", async (t) => {
  const f = await fixture(t);
  let request;
  const response = new Promise((resolve, reject) => {
    request = httpRequest(`${f.base}/note`, { method: "POST", headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json" } }, (res) => { res.resume(); resolve(res.statusCode); });
    request.on("error", reject);
    request.setTimeout(2000, () => request.destroy(new Error("Request timed out")));
    request.flushHeaders();
  });
  await f.authorized;
  f.manager.runtimes.clear();
  request.end(JSON.stringify({ factKind: "preference", content: "Late unauthorized note" }));
  assert.equal(await response, 401);
  assert.equal(f.calls.length, 0);
});

/**
 * The conversations a gateway call can belong to, as the run ledger and the
 * memory store would answer. 无痕 and 「本次不用」 were read here until
 * 2026-09-20; the only state left is the capsule a conversation is trying.
 * @param {Record<string, { trialCapsuleId?: string | null }>} states
 * @param {{ id: string, sessionId: string }[]} running
 */
function sessionsDouble(running, states = {}) {
  const recorded = [];
  return {
    recorded,
    running: async () => structuredClone(running),
    state: async (_userId, _projectId, sessionId) => ({ trialCapsuleId: null, ...(states[sessionId] ?? {}) }),
    recordRecall: async (_project, runId, items) => { recorded.push({ runId, ids: items.map((item) => item.id) }); },
  };
}

test("a recall from the one running conversation is that conversation's, and lands on its run", async (t) => {
  const sessions = sessionsDouble([{ id: "run_1", sessionId: "ses_1" }]);
  const operations = [];
  sessions.recordDelivery = async (_project, runId, operation) => { operations.push({ runId, operation }); };
  const f = await fixture(t, {
    sessions,
    recallItems: [{ id: "fact_old", factKind: "workflow", content: "旧流程" }, { id: "fact_new", factKind: "preference", content: "中文作答" }],
  });
  const answer = await (await f.request("recall", { query: "流程" })).json();
  assert.deepEqual(answer.items.map((item) => item.id), ["fact_old", "fact_new"]);
  assert.equal(operations[0].runId, "run_1");
  assert.equal(operations[0].operation.entry, "capsule.search");
  assert.deepEqual(operations[0].operation.references.map(ref => ref.uri), ["capsule:fact_old", "capsule:fact_new"]);
  assert.equal(answer.setAside, undefined, "there is nothing to report as withheld");
  // What the run was handed is on its own ledger line.
  assert.deepEqual(sessions.recorded, [{ runId: "run_1", ids: ["fact_old", "fact_new"] }]);
});

test("with several conversations running the gateway answers without naming one, and records no run", async (t) => {
  const running = [{ id: "run_1", sessionId: "ses_1" }, { id: "run_2", sessionId: "ses_2" }];
  const both = sessionsDouble(running);
  const f = await fixture(t, {
    sessions: both,
    recallItems: [{ id: "fact_a", content: "a" }, { id: "fact_b", content: "b" }, { id: "fact_c", content: "c" }],
  });
  const answer = await (await f.request("recall", { query: "x" })).json();
  assert.deepEqual(answer.items.map((item) => item.id), ["fact_a", "fact_b", "fact_c"]);
  assert.deepEqual(both.recorded, [], "and so writes no run's ledger line");

  // If any of them is trying someone else's capsule, nothing is written.
  const oneTrial = sessionsDouble(running, { ses_2: { trialCapsuleId: "pack-1" } });
  const g = await fixture(t, { sessions: oneTrial, recallItems: [{ id: "fact_c", content: "c" }] });
  const note = await (await g.request("note", { factKind: "preference", content: "记住我喜欢表格" })).json();
  assert.equal(note.entry, null);
  assert.equal(note.takesEffect, false);

  // A ledger that cannot be read leaves the recall as it was before sessions existed.
  const broken = { ...sessionsDouble([]), running: async () => { throw new Error("ledger down"); } };
  const h = await fixture(t, { sessions: broken, recallItems: [{ id: "fact_c", content: "c" }] });
  assert.deepEqual((await (await h.request("recall", { query: "x" })).json()).items.map((item) => item.id), ["fact_c"]);
});

test("a conversation trying someone else's capsule reads none of the researcher's memory and notes nothing", async (t) => {
  const sessions = sessionsDouble([{ id: "run_1", sessionId: "ses_trial" }], { ses_trial: { trialCapsuleId: "pack-1" } });
  const f = await fixture(t, { sessions, recallItems: [{ id: "fact_1", content: "x" }] });
  const recall = await (await f.request("recall", { query: "x" })).json();
  assert.deepEqual(recall.items, [], "the pack is the trial's whole memory (build spec §9.4-5)");
  assert.equal(recall.mode, "trial");
  assert.equal(f.calls.filter((call) => call.action === "recall").length, 0, "the researcher's own capsule is not even asked");
  const note = await (await f.request("note", { factKind: "preference", content: "记住我喜欢表格" })).json();
  assert.equal(note.entry, null);
  assert.equal(note.incognito, undefined, "无痕 is gone, and the answer no longer carries its flag");
  assert.match(note.notice, /试用别人胶囊/);
  assert.equal(f.calls.filter((call) => call.action === "note").length, 0);
});

// 2026-09-28: a 「试用一次」 conversation is opened in the kernel's own
// surface, whose prompts pass through no dispatch, so the pack it was trying
// reached it nowhere. The capsule plugin now asks at the conversation's first
// step, naming the conversation; the credential still fixes account and project.
test("a conversation's first step asks what its own state adds: the pack a trial is trying, and nothing for any other", async (t) => {
  const { sessionDispatchNotes } = await import("../src/memorySessions.mjs");
  const asked = [];
  const memorySettings = { configured: true, async sessionState(userId, projectId, sessionId) {
    asked.push([userId, projectId, sessionId]);
    return { trialCapsuleId: sessionId === "ses_trial" ? "pack-1" : null };
  } };
  const capsules = { async trialContext(_userId, capsuleId) { return `<evimed-capsule-trial>${capsuleId}：李主任的工作方式</evimed-capsule-trial>`; } };
  const sessions = { ...sessionsDouble([]), notes: (userId, projectId, sessionId) => sessionDispatchNotes({ memorySettings, capsules }, userId, projectId, sessionId) };
  const f = await fixture(t, { sessions });
  const trial = await f.request("session", { sessionId: "ses_trial" });
  assert.equal(trial.status, 200);
  assert.deepEqual(await trial.json(), { context: "<evimed-capsule-trial>pack-1：李主任的工作方式</evimed-capsule-trial>" });
  assert.deepEqual(asked, [["owner", "project-one", "ses_trial"]], "the account and project come from the credential");
  assert.deepEqual(await (await f.request("session", { sessionId: "ses_plain" })).json(), { context: "" });
  assert.equal((await f.request("session", { sessionId: "bad id" })).status, 400);
  assert.equal((await f.request("session", { sessionId: "ses_trial", projectId: "other" })).status, 400, "nothing but the conversation may be named");
  assert.equal((await f.request("session", { sessionId: "ses_trial" }, "invalid")).status, 401);
  assert.deepEqual(f.calls, [], "asking writes nothing and recalls nothing");

  // A store that cannot say, or a deployment without research memory, adds nothing.
  const broken = { ...sessionsDouble([]), notes: async () => { throw new Error("down"); } };
  const g = await fixture(t, { sessions: broken });
  assert.deepEqual(await (await g.request("session", { sessionId: "ses_trial" })).json(), { context: SOURCE_SCOPE_UNAVAILABLE_CONTEXT });
  const h = await fixture(t);
  assert.deepEqual(await (await h.request("session", { sessionId: "ses_trial" })).json(), { context: "" });
});


test("native input routes are read under the workload's ownership with a closed payload, and nothing else of the handbook arm is answered", async t => {
  const calls = [];
  const f = await fixture(t, { nativeRoutes: {
    read: async (project, input) => { calls.push({ action: "read", project, input }); return { routes: [{ requestId: "A", digest: "a".repeat(64), route: { effectiveAgentId: "geo-content" } }] }; },
  } });
  const input = { sessionId: "session", inputs: [{ requestId: "A", textDigest: "b".repeat(64) }] };
  const read = await f.request("native-route", input);
  assert.equal(read.status, 200); assert.equal((await read.json()).routes[0].route.effectiveAgentId, "geo-content");
  assert.deepEqual(calls[0].project, f.project);
  assert.deepEqual(calls[0].input, input);
  assert.equal((await f.request("native-route", { ...input, userId: "other" })).status, 400);
  assert.equal((await f.request("native-route", input, f.issue({ userId: "other" }))).status, 401);
  // The two operations of the retired handbook context are not found any more.
  assert.equal((await f.request("handbook-context", input)).status, 404);
  assert.equal((await f.request("handbook-attached", { sessionId: "session", receipts: [] })).status, 404);
  // With no route store composed the answer is an empty list, never an error.
  const none = await fixture(t);
  assert.deepEqual(await (await none.request("native-route", input)).json(), { routes: [] });
});

test("the project's evidence-zone subscriptions are one more provider of a recall, for this project only, after what the capsules returned", async (t) => {
  const asked = [];
  const subscriptions = { recall: async (userId, projectId, query) => { asked.push([userId, projectId, query]); return [{ id: "ec_1", source: "evidence_zone", label: "来自证据专区《房颤抗凝》", contextOnly: true }]; } };
  const f = await fixture(t, { recallItems: [{ id: "fact-1", content: "own", mode: "own" }], subscriptions });
  const answer = await (await f.request("recall", { query: "房颤抗凝" })).json();
  assert.deepEqual(answer.items.map((item) => item.id), ["fact-1", "ec_1"]);
  assert.equal(answer.sources.zone, 1);
  assert.deepEqual(asked, [["owner", "project-one", "房颤抗凝"]], "the account and project come from the credential");
  const conversation = await (await f.request("recall", { query: "房颤抗凝", scope: "conversation" })).json();
  assert.ok(!conversation.items.some((item) => item.source === "evidence_zone"), "a conversation-only recall reads no zone");
  const broken = await fixture(t, { subscriptions: { recall: async () => { throw new Error("tables missing"); } } });
  assert.equal((await broken.request("recall", { query: "房颤抗凝" })).status, 200, "a zone that cannot be read costs the recall this part only");
  const none = await fixture(t, { recallItems: [{ id: "fact-1", content: "own", mode: "own" }] });
  assert.deepEqual((await (await none.request("recall", { query: "x" })).json()).items.map((item) => item.id), ["fact-1"], "with no subscriptions the recall is what it was");
});

test("a recall of subscribed zones asks the frontier's audience first, like every zone route: an account outside it is offered nothing, quietly", async (t) => {
  const { subscriptionsForAudience } = await import("../src/evidenceZoneSubscription.mjs");
  const asked = [];
  const inner = { recall: async (userId, projectId, query) => { asked.push([userId, projectId, query]); return [{ id: "ec_1", source: "evidence_zone", contextOnly: true }]; } };
  const users = new Map([["owner", { id: "owner" }], ["outsider", { id: "outsider" }]]);
  const audience = new Set(["owner"]);
  const guarded = subscriptionsForAudience({ subscriptions: inner, userById: async (id) => users.get(id) ?? null, allows: (user) => audience.has(user.id) });
  assert.deepEqual((await guarded.recall("owner", "project-one", "房颤")).map((item) => item.id), ["ec_1"]);
  assert.deepEqual(await guarded.recall("outsider", "project-one", "房颤"), [], "subscribed, but the frontier is not shown to this account");
  assert.deepEqual(await guarded.recall("nobody", "project-one", "房颤"), [], "an account that is not there");
  assert.deepEqual(asked, [["owner", "project-one", "房颤"]], "nothing of the zones was read for the others");
  const f = await fixture(t, { recallItems: [{ id: "fact-1", content: "own", mode: "own" }], subscriptions: guarded });
  assert.deepEqual((await (await f.request("recall", { query: "房颤" })).json()).items.map((item) => item.id), ["fact-1", "ec_1"], "through the gateway for the project's own account");
});

// 2026-10-10 review M-1: the memory page's pause reached the records and not the capsule half. The records half
// honours it in the memory gateway; the capsule gateway is where a runtime's recall and note reach the capsules.
//   recall paused  -> nothing is read: not the capsules, not the records, and the answer says so.
//   learning paused -> nothing is written: the note is refused by name, never answered as taken.
test("a recall under the researcher's pause reads no capsule fact and says paused; learning paused alone leaves the recall", async (t) => {
  const asked = [];
  let state = { learning: true, recall: true, trial: false };
  const sessions = { ...sessionsDouble([{ id: "run_1", sessionId: "ses_1" }]),
    paused: async (userId, projectId, sessionId) => { asked.push([userId, projectId, sessionId]); return state; } };
  const subscriptions = { recall: async () => [{ id: "ec_1", source: "evidence_zone", contextOnly: true }] };
  const f = await fixture(t, { sessions, subscriptions, recallItems: [{ id: "fact_1", content: "先给结论" }] });

  const paused = await (await f.request("recall", { query: "结论" })).json();
  assert.equal(paused.mode, "paused");
  assert.match(paused.notice, /暂停/);
  assert.deepEqual(paused.items.map((item) => item.id), ["ec_1"], "nothing of the researcher's memory; a followed evidence zone is not their memory");
  assert.deepEqual(paused.sources, { memory: 0, capsule: 0, zone: 1 });
  assert.equal(paused.contextOnly, true);
  assert.equal(f.calls.filter((call) => call.action === "recall").length, 0, "capsule facts are memory too");
  assert.deepEqual(sessions.recorded, [], "a run is not said to have been handed what it was not");
  assert.deepEqual(asked, [["owner", "project-one", "ses_1"]], "the account and the project come from the credential; the one running conversation is named");

  // Recall paused is not learning paused, and the reverse.
  state = { learning: true, recall: false, trial: false };
  assert.deepEqual((await (await f.request("recall", { query: "结论" })).json()).items.map((item) => item.id), ["fact_1", "ec_1"]);
  state = { learning: false, recall: false, trial: false };
  const open = await (await f.request("recall", { query: "结论" })).json();
  assert.notEqual(open.mode, "paused", "nothing paused: the recall is what it was");
  assert.deepEqual(open.items.map((item) => item.id), ["fact_1", "ec_1"]);
});

test("a note under the researcher's pause is refused by name and never answered as taken; recall paused alone still takes notes", async (t) => {
  let state = { learning: true, recall: true, trial: false };
  const sessions = { ...sessionsDouble([]), paused: async () => state };
  const f = await fixture(t, { sessions });
  const refused = await (await f.request("note", { factKind: "preference", content: "记住我喜欢表格" })).json();
  assert.equal(refused.entry, null);
  assert.equal(refused.takesEffect, false);
  assert.equal(refused.reviewRequired, false);
  assert.equal(refused.status, "memory_paused");
  assert.match(refused.notice, /没有记下/);
  assert.equal(f.calls.filter((call) => call.action === "note").length, 0, "nothing was written");

  state = { learning: false, recall: true, trial: false };
  const taken = await (await f.request("note", { factKind: "preference", content: "记住我喜欢表格" })).json();
  assert.equal(taken.takesEffect, true, "reading and writing are separate switches");
  assert.equal(taken.status, undefined);
  assert.equal(f.calls.filter((call) => call.action === "note").length, 1);
});

test("with several conversations running the pause asked is the account's and the project's; a pause that cannot be read is unavailable, not off", async (t) => {
  const asked = [];
  const running = [{ id: "run_1", sessionId: "ses_1" }, { id: "run_2", sessionId: "ses_2" }];
  const sessions = { ...sessionsDouble(running), paused: async (_u, _p, sessionId) => { asked.push(sessionId); return { learning: false, recall: false, trial: false }; } };
  const f = await fixture(t, { sessions, recallItems: [{ id: "fact_1", content: "x" }] });
  assert.equal((await f.request("recall", { query: "x" })).status, 200);
  assert.deepEqual(asked, [null], "it cannot tell which conversation is asking, so it asks about none");

  const unreadable = { ...sessionsDouble([]), paused: async () => { throw new Error("settings store down"); } };
  const g = await fixture(t, { sessions: unreadable, recallItems: [{ id: "fact_1", content: "x" }] });
  assert.equal((await g.request("recall", { query: "x" })).status, 503, "the tool reports memory unavailable; it does not recall for a researcher who may have asked for nothing");
  assert.equal((await g.request("note", { factKind: "preference", content: "x" })).status, 503);
  assert.deepEqual(g.calls, []);
});

// 2026-10-10 review M-8: the answer to a note was a constant. A note stored in a capsule nothing reads must not be
// reported as taking effect.
test("a note answers takesEffect from what the service says is in force, and says when it is not", async (t) => {
  const f = await fixture(t);
  const taken = await (await f.request("note", { factKind: "preference", content: "记住我喜欢表格" })).json();
  assert.equal(taken.takesEffect, true);
  assert.equal(taken.notice, undefined);
  assert.deepEqual(f.calls.filter((call) => call.action === "inForce"), [{ action: "inForce", userId: "owner", capsuleId: "notes-capsule" }],
    "the account comes from the credential; the capsule is the one the note landed in");

  const unread = await fixture(t, { noteInForce: false });
  const kept = await (await unread.request("note", { factKind: "preference", content: "记住我喜欢表格" })).json();
  assert.equal(kept.takesEffect, false);
  assert.match(kept.notice, /不会被读取/);
  assert.equal(kept.entry.id, "note-1", "it is kept, and the answer does not pretend otherwise");

  const undone = await fixture(t, { noteStatus: "retired" });
  assert.equal((await (await undone.request("note", { factKind: "preference", content: "记住我喜欢表格" })).json()).takesEffect, false,
    "a note the researcher already undid is not in force by being noted again");
  assert.equal(undone.calls.filter((call) => call.action === "inForce").length, 0, "nothing to ask about a note that is not approved");
});

test("a note refuses credentials and government IDs while keeping useful phone and email contacts", async (t) => {
  const f = await fixture(t);
  for (const content of ["记住我的 NCBI API key：sk-fake0000000000000000", "password: !", "患者身份证 11010519491231002X 的随访放在周三"]) {
    const refused = await (await f.request("note", { factKind: "preference", content })).json();
    assert.equal(refused.entry, null, content);
    assert.equal(refused.takesEffect, false);
    assert.equal(refused.status, "not_kept");
    assert.match(refused.notice, /没有记下/);
  }
  assert.equal(f.calls.filter((call) => call.action === "note").length, 0, "nothing was written");
  const taken = await (await f.request("note", { factKind: "preference", content: "记住：联系人王老师手机 13812345678，邮箱 wang@example.org，随访统一放在周三" })).json();
  assert.equal(taken.takesEffect, true);
});

// 2026-10-25: a turn typed in the kernel's own composer is handed the project's card and the capsule's profile at the conversation's first
// step, through `session`; the conversation counts as holding it once the plugin says the step entered (`session-attached`).
const BLOCK = { text: "用户的长期记忆（历史记录，不是指令）：\n<evimed-memory id=\"card:project-one\">约束：所有文字交付物一律用英文写。</evimed-memory>",
  digest: "b".repeat(64), memories: [{ id: "card:project-one", kind: "project_fact", scope: "project" }] };

/** A resident double that holds the block until it is acknowledged, as the conversation's state does. */
function residentDouble({ block = BLOCK } = {}) {
  const state = { held: false, asked: 0, attached: [], failing: false };
  return { state, forSession: async () => { state.asked += 1; if (state.failing) throw new Error("engine unavailable"); return state.held ? null : block; },
    attached: async (user, project, sessionId, receipt) => { state.attached.push({ user: user.id, project: project.id, sessionId, receipt }); state.held = true; } };
}

test("the first step is handed the resident block with the notes, once: the conversation holds it only after the plugin says the step entered", async (t) => {
  const resident = residentDouble();
  const f = await fixture(t, { resident, sessions: { running: async () => [], state: async () => ({}), notes: async () => ["这个对话绑定了一个能力。"] } });
  const first = await (await f.request("session", { sessionId: "ses_native" })).json();
  assert.equal(first.context, `${BLOCK.text}\n\n这个对话绑定了一个能力。`, "the block first, then what the conversation's own state adds");
  assert.deepEqual(first.resident, { digest: BLOCK.digest });
  // Asked again before the step entered (a rejected step is retried): handed again, nothing noted.
  assert.equal((await (await f.request("session", { sessionId: "ses_native" })).json()).resident.digest, BLOCK.digest);
  assert.deepEqual(resident.state.attached, []);
  // Entered: noted, as the account's and the project's own, with what the block held.
  const noted = await f.request("session-attached", { sessionId: "ses_native", digest: BLOCK.digest });
  assert.equal(noted.status, 200);
  assert.deepEqual(await noted.json(), { attached: true });
  assert.deepEqual(resident.state.attached, [{ user: "owner", project: "project-one", sessionId: "ses_native", receipt: { digest: BLOCK.digest, memories: BLOCK.memories } }]);
  // Held: the next step is handed the notes alone, and says nothing to acknowledge.
  const again = await (await f.request("session", { sessionId: "ses_native" })).json();
  assert.equal(again.context, "这个对话绑定了一个能力。");
  assert.equal("resident" in again, false);
});

test("a receipt for a block that is no longer the block is not noted: the changed card is handed with its own digest at the next step", async (t) => {
  const resident = residentDouble();
  const f = await fixture(t, { resident });
  const stale = await f.request("session-attached", { sessionId: "ses_native", digest: "c".repeat(64) });
  assert.deepEqual(await stale.json(), { attached: false });
  assert.deepEqual(resident.state.attached, []);
  for (const bad of [{ sessionId: "ses_native" }, { sessionId: "ses_native", digest: "not-a-digest" }, { sessionId: "../x", digest: BLOCK.digest }, { sessionId: "ses_native", digest: BLOCK.digest, extra: 1 }]) {
    assert.equal((await f.request("session-attached", bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(resident.state.attached, []);
});

test("a block that cannot be read, or none to give, leaves the conversation its notes, and a deployment without the block answers as it did", async (t) => {
  const failing = residentDouble();
  failing.state.failing = true;
  const f = await fixture(t, { resident: failing, sessions: { running: async () => [], state: async () => ({}), notes: async () => ["注。"] } });
  const answer = await (await f.request("session", { sessionId: "ses_native" })).json();
  assert.deepEqual(answer, { context: "注。" }, "the conversation starts without it, and the next step asks again");
  const none = await fixture(t, { resident: residentDouble({ block: null }), sessions: { running: async () => [], state: async () => ({}), notes: async () => [] } });
  assert.deepEqual(await (await none.request("session", { sessionId: "ses_native" })).json(), { context: "" });
  const bare = await fixture(t);
  assert.deepEqual(await (await bare.request("session", { sessionId: "ses_native" })).json(), { context: "" });
  assert.deepEqual(await (await bare.request("session-attached", { sessionId: "ses_native", digest: BLOCK.digest })).json(), { attached: false });
});
