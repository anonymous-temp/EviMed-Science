// What a run is called (C3, 2026-09-18).
//
// Runs were listed by their question, and a run started from a capability card
// stored the card's naming line as the first thing its question said, so a
// ledger of twelve runs of one capability read as twelve copies of one
// sentence. A run now has a title: what it asked until the kernel names the
// conversation (its own title row, N6 — the control plane no longer makes a
// second call of its own), and the researcher's own name once they give one —
// which nothing automatic may replace.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { capabilityBrief } from "@evimed/domain";
import { AgentRunStore, normalizeRunTitle } from "../src/agentRuns.mjs";
import { kernelRunTitle } from "../src/kernelRunTitle.mjs";
import { createWebApiApp } from "../src/server.mjs";

async function withStore(fn, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-titles-"));
  const project = { id: "p1", userId: "u1", rootDir: root, workspaceDir: root, metaDir: path.join(root, ".openscience") };
  await mkdir(project.metaDir, { recursive: true });
  const binding = { sessionId: options.sessionId ?? "ses_title", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const states = [];
  const store = new AgentRunStore({ get: async () => (options.unbound ? null : binding) }, {
    model: "deepseek/deepseek-flash", monitorIntervalMs: 60_000, monitorMaxPolls: 1,
    readSessionHistory: options.readSessionHistory ?? (async () => []), readSessionStatus: async () => "idle",
    onRunStateChanged: (_project, run) => states.push(run),
  });
  store.scheduleMonitor = () => {};
  try {
    await fn({ store, project, binding, states });
  } finally {
    await store.closeAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("N6: a run takes the kernel's provider title for its conversation, and nothing else the pump sees names it", async () => {
  const fc = (await import("fast-check")).default;
  const titled = (overrides = {}) => ({ child: false, replay: false, event: { type: "session/title", seq: 3, title: "二甲双胍的肾功能界限", source: "provider" }, ...overrides });
  assert.equal(kernelRunTitle(titled()), "二甲双胍的肾功能界限");
  // The first-prompt stand-in, a delegated child's title, a replayed record and every other event name nothing.
  assert.equal(kernelRunTitle(titled({ event: { type: "session/title", seq: 2, title: "帮我看看这个", source: "fallback" } })), null);
  assert.equal(kernelRunTitle(titled({ child: true })), null);
  assert.equal(kernelRunTitle(titled({ replay: true })), null);
  fc.assert(fc.property(fc.string({ maxLength: 20 }), fc.string({ maxLength: 120 }), (type, title) => {
    if (type === "session/title") return;
    assert.equal(kernelRunTitle({ child: false, replay: false, event: { type, title, source: "provider" } }), null);
  }), { numRuns: 200 });
  // Whatever the kernel sends, what is recorded is a title the ledger accepts, or nothing.
  fc.assert(fc.property(fc.string({ maxLength: 120 }), (title) => {
    const recorded = kernelRunTitle(titled({ event: { type: "session/title", seq: 4, title, source: "provider" } }));
    assert.equal(recorded, normalizeRunTitle(title));
  }), { numRuns: 200 });
});

test("N6: the kernel's title reaches the run through the ledger, and a researcher's own title stays", async () => {
  await withStore(async ({ store, project, binding }) => {
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "kernel_title_1", question: "二甲双胍在 eGFR 30 以下能不能用" }, async () => ({ accepted: true }));
    assert.equal(run.titleSource, "question");
    const title = kernelRunTitle({ child: false, replay: false, event: { type: "session/title", seq: 5, title: "二甲双胍的肾功能界限", source: "provider" } });
    assert.ok(title);
    const named = await store.recordRunLabels(project, run.id, { title, titleSource: "auto" });
    assert.equal(named.title, "二甲双胍的肾功能界限");
    assert.equal(named.titleSource, "auto");
    await store.recordRunLabels(project, run.id, { title: "我的肾功能问题", titleSource: "user" });
    const kept = await store.recordRunLabels(project, run.id, { title, titleSource: "auto" });
    assert.equal(kept.title, "我的肾功能问题", "a researcher's title is never replaced by the kernel's");
  });
});

test("a card's naming line never reaches the question, and every run has a title", async () => {
  await withStore(async ({ store, project, binding }) => {
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId, dispatchId: "card_1",
      question: capabilityBrief("临床证据深度分析", "≥70 岁人群阿司匹林一级预防的获益与出血风险"),
    }, async () => ({ accepted: true }));
    assert.equal(run.question, "≥70 岁人群阿司匹林一级预防的获益与出血风险");
    assert.equal(run.title, "≥70 岁人群阿司匹林一级预防的获益与出血风险");
    assert.equal(run.titleSource, "question");
  });
  // A ledger written before the rule reads the same way.
  await withStore(async ({ store, project }) => {
    const { writeFile } = await import("node:fs/promises");
    const started = (id, question, extra = {}) => JSON.stringify({
      event: "started", id, dispatchId: null, dispatchStatus: "accepted", kernelRequestIds: [], sessionId: `ses_${id}`,
      mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null, effectiveAgentId: null, effectiveAgentVersion: null,
      effectiveRuntimeAgent: null, effectiveRouteReason: null, model: "deepseek/deepseek-flash", question,
      createdAt: "2026-09-01T00:00:00.000Z", startedAt: "2026-09-01T00:00:00.000Z", baselineCursor: null, ...extra,
    });
    await writeFile(path.join(project.metaDir, "runs.jsonl"), [
      started("run_old", "请以「临床证据深度分析」能力完成以下任务： 原来的问题"),
      started("run_long", "长".repeat(60)),
      started("run_routed", null, { effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "2.0.0", effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis" }),
      started("run_blank", null),
    ].join("\n") + "\n", "utf8");
    const runs = new Map((await store.list(project)).map((run) => [run.id, run]));
    assert.equal(runs.get("run_old").question, "原来的问题");
    assert.equal(runs.get("run_long").title, `${"长".repeat(39)}…`);
    assert.equal(runs.get("run_routed").title, "文献综述", "no question: the capability it was routed to");
    assert.equal(runs.get("run_blank").title, "未命名的任务");
    for (const run of runs.values()) assert.equal(run.titleSource, "question");
  });
});

test("a researcher's title is locked against automatic ones, and a question is filled once", async () => {
  await withStore(async ({ store, project, binding, states }) => {
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "lock_1", question: "二甲双胍与乳酸酸中毒" }, async () => ({ accepted: true }));
    const auto = await store.recordRunLabels(project, run.id, { title: "二甲双胍的乳酸酸中毒风险", titleSource: "auto" });
    assert.deepEqual([auto.title, auto.titleSource], ["二甲双胍的乳酸酸中毒风险", "auto"]);
    assert.equal(states.at(-1).title, "二甲双胍的乳酸酸中毒风险", "a rename is published like any state change");
    const mine = await store.recordRunLabels(project, run.id, { title: "我的二甲双胍问题", titleSource: "user" });
    assert.deepEqual([mine.title, mine.titleSource], ["我的二甲双胍问题", "user"]);
    const ignored = await store.recordRunLabels(project, run.id, { title: "自动标题", titleSource: "auto" });
    assert.deepEqual([ignored.title, ignored.titleSource], ["我的二甲双胍问题", "user"], "no automatic title replaces the researcher's");
    const renamed = await store.recordRunLabels(project, run.id, { title: "改过的名字", titleSource: "user" });
    assert.equal(renamed.title, "改过的名字", "the researcher's next rename does");
    const kept = await store.recordRunLabels(project, run.id, { question: "另一个问题" });
    assert.equal(kept.question, "二甲双胍与乳酸酸中毒", "a question is never rewritten");
    // Refused shapes, and a run that does not exist.
    await assert.rejects(store.recordRunLabels(project, run.id, { title: "   ", titleSource: "user" }), { code: "invalid_payload" });
    await assert.rejects(store.recordRunLabels(project, run.id, { title: "x".repeat(81), titleSource: "user" }), { code: "invalid_payload" });
    await assert.rejects(store.recordRunLabels(project, "run_missing", { title: "名字", titleSource: "user" }), { code: "agent_run_not_found" });
    // What survives a fold of the ledger is what was written.
    const listed = (await store.list(project)).find((item) => item.id === run.id);
    assert.deepEqual([listed.title, listed.titleSource, listed.question], ["改过的名字", "user", "二甲双胍与乳酸酸中毒"]);
  });
});

test("a conversation is put away or removed by a flag on the ledger, and the lists leave it out", async () => {
  await withStore(async ({ store, project, binding, states }) => {
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "shelf_1", question: "他汀与肌病" }, async () => ({ accepted: true }));
    const shelved = await store.recordRunLabels(project, run.id, { archived: true });
    assert.equal(shelved.archived, true);
    assert.equal(states.at(-1).archived, true, "putting a run away is published like any state change");
    // Everything else about the run stays as it was.
    assert.deepEqual([shelved.id, shelved.question, shelved.status], [run.id, "他汀与肌病", run.status]);
    const back = await store.recordRunLabels(project, run.id, { archived: false });
    assert.equal(back.archived, false, "archiving is undone by the same flag");
    const removed = await store.recordRunLabels(project, run.id, { deleted: true });
    assert.equal(removed.deleted, true);
    // The ledger still has the run: what it spent, wrote and was told stays readable by id.
    const listed = (await store.list(project)).find((item) => item.id === run.id);
    assert.deepEqual([listed.deleted, listed.archived], [true, false]);
    await assert.rejects(store.recordRunLabels(project, run.id, { archived: "yes" }), { code: "invalid_payload" });
    await assert.rejects(store.recordRunLabels(project, run.id, { deleted: false }), { code: "invalid_payload" });
  });
});

test("a notice that carries a kind of work from the retired classifier still reads, and the label is no longer kept", async () => {
  await withStore(async ({ store, project, binding }) => {
    const { appendFile } = await import("node:fs/promises");
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "typed_1", question: "整理一份周报" }, async () => ({ accepted: true }));
    await appendFile(path.join(project.metaDir, "runs.jsonl"), `${JSON.stringify({ event: "notice", id: run.id, at: "2026-10-13T08:00:00.000Z", qualityNotices: [], taskType: "writing" })}\n`, "utf8");
    const listed = (await store.list(project)).find((item) => item.id === run.id);
    assert.deepEqual([listed.id, listed.question, listed.title], [run.id, "整理一份周报", run.title]);
    assert.equal("taskType" in listed, false);
    // The run is still labelled the ordinary ways after such a row, and a task type is no label any more.
    assert.equal((await store.recordRunLabels(project, run.id, { title: "周报", titleSource: "user" })).title, "周报");
    assert.equal((await store.recordRunLabels(project, run.id, { taskType: "code" })).taskType, undefined);
  });
});

test("the run routes take archived or deleted one at a time, and the desk and the shelf list different runs", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-run-shelf-route-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { "X-Open-Science-Project": "default", "Content-Type": "application/json" };
  const ids = async (query = "") => ((await (await fetch(`${base}/api/agent-runs${query}`, { headers })).json()).data).map((run) => run.id);
  try {
    for (const [session, dispatch] of [["ses_desk", "shelf_a"], ["ses_shelf", "shelf_b"]]) {
      assert.equal((await fetch(`${base}/api/research-sessions/${session}`, { method: "PUT", headers, body: JSON.stringify({ mode: "open-domain" }) })).status, 200);
      const dispatched = await fetch(`${base}/api/agent-runs/dispatch`, { method: "POST", headers, body: JSON.stringify({ sessionId: session, dispatchId: dispatch, text: `问题 ${dispatch}` }) });
      assert.equal(dispatched.status, 202);
    }
    const [first, second] = await ids();
    const archived = await fetch(`${base}/api/agent-runs/${second}`, { method: "PATCH", headers, body: JSON.stringify({ archived: true }) });
    assert.equal(archived.status, 200);
    assert.equal((await archived.json()).data.archived, true);
    assert.deepEqual(await ids(), [first], "the desk no longer lists it");
    assert.deepEqual(await ids("?archived=1"), [second], "the shelf does");
    for (const [label, payload, status] of [
      ["two fields at once", { title: "x", archived: true }, 400],
      ["a non-boolean archived", { archived: "yes" }, 400],
      ["deleted set to false", { deleted: false }, 400],
    ]) {
      const response = await fetch(`${base}/api/agent-runs/${second}`, { method: "PATCH", headers, body: JSON.stringify(payload) });
      assert.equal(response.status, status, label);
    }
    const restored = await fetch(`${base}/api/agent-runs/${second}`, { method: "PATCH", headers, body: JSON.stringify({ archived: false }) });
    assert.equal((await restored.json()).data.archived, false);
    assert.deepEqual(await ids(), [first, second]);
    const removed = await fetch(`${base}/api/agent-runs/${first}`, { method: "PATCH", headers, body: JSON.stringify({ deleted: true }) });
    assert.equal(removed.status, 200);
    assert.deepEqual(await ids(), [second], "a deleted run is on no list");
    assert.deepEqual(await ids("?archived=1"), [], "not even the shelf");
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a run adopted before its first message could be read learns what it asked, from the person's message only", async () => {
  const history = [
    // Injected context is a user-role message too; the sender is what counts.
    { info: { id: "m0", role: "user", source: "system" }, parts: [{ type: "text", text: "<evimed-memory>过去的偏好</evimed-memory>" }] },
    { info: { id: "m1", role: "user", source: "user" }, parts: [{ type: "text", text: "阿司匹林对 70 岁以上人群一级预防" }, { type: "text", text: "有没有净获益？" }] },
    { info: { id: "m2", role: "assistant" }, parts: [{ type: "text", text: "……" }] },
  ];
  const reads = [];
  await withStore(async ({ store, project }) => {
    const adopted = await store.adoptRuntimeSession(project, "ses_kernel_ui");
    assert.equal(adopted.question, null);
    assert.equal(adopted.title, "未命名的任务");
    store.backfillQuestions(project, [adopted]);
    store.backfillQuestions(project, [adopted]);
    await Promise.allSettled([...store.backgroundLabels]);
    const filled = (await store.list(project)).find((run) => run.id === adopted.id);
    assert.equal(filled.question, "阿司匹林对 70 岁以上人群一级预防 有没有净获益？");
    assert.equal(filled.title, "阿司匹林对 70 岁以上人群一级预防 有没有净获益？");
    assert.equal(reads.length, 1, "a run is looked up once per interval, however often the list is read");
    assert.deepEqual(reads[0], { sessionId: "ses_kernel_ui", wake: false }, "a list read never wakes a stopped runtime");
  }, {
    unbound: true,
    readSessionHistory: async (_project, sessionId, options) => { reads.push({ sessionId, wake: options?.wake }); return history; },
  });
});

test("the rename route takes a title and nothing else, and the list names every run", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-run-title-route-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { "X-Open-Science-Project": "default", "Content-Type": "application/json" };
  try {
    assert.equal((await fetch(`${base}/api/research-sessions/ses_route`, { method: "PUT", headers, body: JSON.stringify({ mode: "open-domain" }) })).status, 200);
    const dispatched = await fetch(`${base}/api/agent-runs/dispatch`, {
      method: "POST", headers,
      body: JSON.stringify({ sessionId: "ses_route", dispatchId: "route_1", text: capabilityBrief("药品安全性分析", "奥希替尼的心脏安全性信号") }),
    });
    assert.equal(dispatched.status, 202);
    const runId = (await dispatched.json()).data.id;
    const renamed = await fetch(`${base}/api/agent-runs/${runId}`, { method: "PATCH", headers, body: JSON.stringify({ title: "奥希替尼心脏安全性" }) });
    assert.equal(renamed.status, 200);
    const body = (await renamed.json()).data;
    assert.deepEqual([body.id, body.title, body.titleSource], [runId, "奥希替尼心脏安全性", "user"]);
    for (const [label, payload, status] of [
      ["an unknown field", { title: "x", status: "succeeded" }, 400],
      ["no title", {}, 400],
      ["a non-string title", { title: 7 }, 400],
      ["a blank title", { title: "  " }, 400],
    ]) {
      const response = await fetch(`${base}/api/agent-runs/${runId}`, { method: "PATCH", headers, body: JSON.stringify(payload) });
      assert.equal(response.status, status, label);
    }
    const missing = await fetch(`${base}/api/agent-runs/run_missing`, { method: "PATCH", headers, body: JSON.stringify({ title: "名字" }) });
    assert.equal(missing.status, 404);
    const [listed] = (await (await fetch(`${base}/api/agent-runs`, { headers })).json()).data;
    assert.equal(listed.question, "奥希替尼的心脏安全性信号", "the card's naming line is not part of what was asked");
    assert.equal(listed.title, "奥希替尼心脏安全性");
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
