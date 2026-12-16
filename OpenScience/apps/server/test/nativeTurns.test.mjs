import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRunStore, nativeTurnStartedDelivery, scheduledInstruction } from "../src/agentRuns.mjs";
import { normalizeTranscript, transcriptToLedgerMessages } from "../src/dshRuntimeAdapter.mjs";
import { receiptFileFor } from "@evimed/domain";
import { kernelToolText } from "./helpers/kernelToolText.mjs";
import { noticeTexts } from "./helpers/noticeTexts.mjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/dsh/native-turn-frames.json", import.meta.url), "utf8"));
const question = (event) => event.data.content.map((part) => part.text ?? "").join(" ");
const inputs = fixture.events.filter((event) => event.type === "user/message" && event.data.source.kind === "user");

test("LoopX continuation inherits the research contract and replay never creates a duplicate or human question", async t => {
  const events = structuredClone(fixture.events);
  const second = events.filter(event => event.type === "user/message" && event.data.source.kind === "user")[1];
  second.data.source = { kind: "loopx-continuation", goalId: "goal-1", agentId: "agent-1", turnInstanceId: "dsh-loopx-turn-2" };
  const f = await setup(t, events);
  let routes = 0;
  await f.adopt(async () => { routes++; return { effectiveAgentId: "open-domain-answer", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-open-domain-answer" }; });
  const runs = await f.runs();
  assert.equal(runs.length, 2); assert.equal(routes, 1);
  const automatic = runs.find(run => run.automated);
  assert.ok(automatic);
  assert.deepEqual(automatic.kernelRequestIds, ["loopx:dsh-loopx-turn-2"]);
  assert.equal(automatic.effectiveAgentId, "open-domain-answer");
  assert.equal(automatic.question, runs.find(run => !run.automated).question);
  f.restart(); await f.adopt();
  assert.deepEqual((await f.runs()).map(run => run.id).sort(), runs.map(run => run.id).sort());
  const transcript = normalizeTranscript(fixture.sessionId, events);
  assert.equal(transcript.messages.find(message => message.sourceRequestId === "loopx:dsh-loopx-turn-2").source, "loopx-continuation");
});

/** One more turn shaped like the fixture's second, `shift` sequence numbers later, asking `text` from `source`. */
function anotherTurn(turn, shift, text, source) {
  const frames = structuredClone(fixture.events.slice(6));
  for (const frame of frames) {
    frame.seq += shift;
    frame.time += shift * 1000;
    if (frame.data.turn !== undefined) frame.data.turn = turn;
  }
  const input = frames.find((frame) => frame.type === "user/message");
  input.data.content = [{ type: "text", text }];
  input.data.source = source;
  return frames;
}

/** Routes A and B to different capabilities, so a continuation shows whose contract it kept. */
const routeByQuestion = async (text) => text.startsWith("Goal A")
  ? { effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis" }
  : { effectiveAgentId: "open-domain-answer", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-open-domain-answer" };

test("an automatic turn after an unrelated question keeps the goal's first question and contract, found by the goal's id", async (t) => {
  const events = structuredClone(fixture.events);
  events[1].data.content = [{ type: "text", text: "Goal A: complete the longitudinal study protocol." }];
  // The turn that set the goal ran the `loopx` command, whose answer names the goal.
  events[4].data.message.content.push({ type: "text", text: '{"ok":true,"goal_id":"goal-A1"}' });
  events[7].data.content = [{ type: "text", text: "Unrelated question B: explain a gene expression plot." }];
  events.push(...anotherTurn(3, 200, "Continue the goal.", { kind: "loopx-continuation", goalId: "goal-A1", agentId: "agent-1", turnInstanceId: "loopx-turn-3" }));
  const f = await setup(t, events);
  await f.adopt(routeByQuestion);
  const runs = await f.runs();
  const goal = runs.find((run) => run.question?.startsWith("Goal A") && !run.automated);
  const automatic = runs.find((run) => run.automated);
  assert.equal(runs.length, 3);
  assert.equal(automatic.question, goal.question);
  assert.equal(automatic.effectiveAgentId, "clinical-evidence-synthesis");
  assert.deepEqual(automatic.goal, { id: "goal-A1", runId: goal.id });
  assert.equal(automatic.effectiveRouteReason, "adopted:runtime-ui:loopx-continuation");
});

test("a later automatic turn of the same goal finds the goal's run through the one before it, not through the last question", async (t) => {
  const events = structuredClone(fixture.events);
  events[1].data.content = [{ type: "text", text: "Goal A: complete the longitudinal study protocol." }];
  events[7].data.content = [{ type: "text", text: "Continue the goal." }];
  events[7].data.source = { kind: "loopx-continuation", goalId: "goal-A1", agentId: "agent-1", turnInstanceId: "loopx-turn-2" };
  events.push(...anotherTurn(3, 200, "Unrelated question B: explain a gene expression plot.", { kind: "user", rpcId: "b-question" }));
  events.push(...anotherTurn(4, 400, "Continue the goal.", { kind: "loopx-continuation", goalId: "goal-A1", agentId: "agent-1", turnInstanceId: "loopx-turn-4" }));
  const f = await setup(t, events);
  await f.adopt(routeByQuestion);
  const runs = await f.runs();
  const goal = runs.find((run) => run.question?.startsWith("Goal A") && !run.automated);
  const automatic = runs.filter((run) => run.automated);
  assert.equal(runs.length, 4);
  assert.equal(automatic.length, 2);
  for (const run of automatic) {
    assert.equal(run.question, goal.question);
    assert.equal(run.effectiveAgentId, "clinical-evidence-synthesis");
    assert.deepEqual(run.goal, { id: "goal-A1", runId: goal.id });
  }
  // Replay finds the same rows.
  f.restart(); await f.adopt(routeByQuestion);
  assert.deepEqual((await f.runs()).map((run) => run.id).sort(), runs.map((run) => run.id).sort());
});

/** The question turn 1 left pending, as a timed `ask_user_question` records it: a call, and a result that is not an answer. */
function pendingQuestionFrames(callId, turn = 1) {
  const at = fixture.events[4].time;
  return [
    { type: "tool/call", seq: 120, time: at - 20, data: { turn, step: 1, callId, name: "ask_user_question",
      arguments: JSON.stringify({ questions: [{ id: "lang", question: "Which language should the final report be in?", options: [{ label: "中文" }, { label: "English" }] }] }) } },
    { type: "tool/result", seq: 121, time: at - 10, data: { turn, step: 1, toolCallId: callId,
      message: { toolCallId: callId, source: { callId }, content: [{ type: "text", text: JSON.stringify({ pending: true, callId, message: "No answer batch arrived before the timeout." }) }] } } },
  ];
}

const lateAnswer = (callId) => JSON.stringify({ kind: "answer_to_pending_question", tool: "ask_user_question", callId,
  questions: [{ id: "lang", question: "Which language should the final report be in?" }], answers: [{ id: "lang", selected: ["中文"] }] });

test("a late answer to a pending question continues under the turn that asked it, found by the call's id", async (t) => {
  const callId = "call_ask_late_1";
  const events = structuredClone(fixture.events);
  events[1].data.content = [{ type: "text", text: "Goal A: complete the longitudinal study protocol." }];
  events.splice(4, 0, ...pendingQuestionFrames(callId));
  // An unrelated question lands between the ask and the answer, so "the latest earlier turn" would be the wrong anchor.
  events[events.findIndex((event) => event.type === "user/message" && event.data.source.kind === "user" && event.seq === 140)].data.content
    = [{ type: "text", text: "Unrelated question B: explain a gene expression plot." }];
  events.push(...anotherTurn(3, 200, lateAnswer(callId), { kind: "user-question-reply", callId, outcome: "answered" }));
  const f = await setup(t, events);
  const routes = [];
  await f.adopt(async (text) => { routes.push(text); return routeByQuestion(text); });
  const runs = await f.runs();
  const asker = runs.find((run) => run.kernelRequestIds?.includes(events[1].data.source.rpcId));
  const reply = runs.find((run) => run.kernelRequestIds?.includes(`reply:${callId}`));
  assert.equal(runs.length, 3, "the ask, the unrelated question and the work the answer started are three runs");
  assert.ok(asker && reply && reply.id !== asker.id);
  assert.equal(reply.question, asker.question, "the answer is no question of its own");
  assert.equal(reply.effectiveAgentId, "clinical-evidence-synthesis", "it works under the contract of the turn that asked");
  assert.equal(reply.effectiveRouteReason, "adopted:runtime-ui:ask-user-reply");
  assert.ok(!reply.automated, "a person answered; this is not an automatic turn");
  assert.equal(routes.length, 2, "the two questions are routed; the answer is not");
  assert.ok(!routes.some((text) => text.includes("answer_to_pending_question")));
  const transcript = normalizeTranscript(fixture.sessionId, events);
  const message = transcript.messages.find((item) => item.sourceRequestId === `reply:${callId}`);
  assert.equal(message.source, "user-question-reply");
  assert.equal(message.answeredCallId, callId);
  // Replay and a restart find the same rows.
  f.restart(); await f.adopt(routeByQuestion);
  assert.deepEqual((await f.runs()).map((run) => run.id).sort(), runs.map((run) => run.id).sort());
});

test("a late answer whose asking turn is not in the ledger borrows the latest earlier question, or is named by what the person chose, never by the payload", async (t) => {
  const callId = "call_ask_orphan";
  const withEarlier = structuredClone(fixture.events);
  withEarlier.push(...anotherTurn(3, 200, lateAnswer(callId), { kind: "user-question-reply", callId, outcome: "answered" }));
  const f = await setup(t, withEarlier);
  await f.adopt();
  const reply = (await f.runs()).find((run) => run.kernelRequestIds?.includes(`reply:${callId}`));
  assert.ok(reply && !reply.automated);
  assert.equal(reply.question, question(inputs[1]), "the call is not in the transcript, so the researcher's latest earlier question is the anchor");

  const alone = await setup(t, anotherTurn(1, 0, lateAnswer(callId), { kind: "user-question-reply", callId, outcome: "answered" }).map((frame) => ({ ...frame, seq: frame.seq, data: frame.data })));
  await alone.adopt();
  const only = (await alone.runs()).find((run) => run.kernelRequestIds?.includes(`reply:${callId}`));
  assert.ok(only, "an answer that is the first thing the ledger sees still starts a run");
  assert.equal(only.question, "中文", "named by the labels the person chose, not by the JSON the kernel wrote");
});

test("a late answer steered into a turn that is still working extends that run's ownership and starts no run", async (t) => {
  const callId = "call_ask_busy";
  const events = structuredClone(fixture.events);
  // The answer lands inside turn 2, after its user input and before the assistant's closing message.
  events.splice(8, 0, { type: "user/message", seq: 150, time: events[8].time - 5, data: { turn: 2, step: 1,
    content: [{ type: "text", text: lateAnswer(callId) }], source: { kind: "user-question-reply", callId, outcome: "answered" }, role: "user", id: "steered-reply" } });
  const f = await setup(t, events);
  await f.adopt();
  const runs = await f.runs();
  assert.equal(runs.length, 2, "an answer inside a turn is steering, not a turn");
  assert.ok(runs.some((run) => run.kernelRequestIds?.includes(`reply:${callId}`)));
});

async function setup(t, initial = fixture.events) {
  const root = await mkdtemp(path.join(tmpdir(), "native-turns-"));
  const project = { id: "p1", userId: "u1", rootDir: root, metaDir: path.join(root, ".openscience"), workspaceDir: path.join(root, "workspace") };
  await mkdir(project.metaDir, { recursive: true });
  await mkdir(project.workspaceDir, { recursive: true });
  let events = structuredClone(initial);
  const bindings = new Map();
  const routed = [];
  const makeStore = () => {
    const store = new AgentRunStore({ get: async (_project, id) => bindings.get(id) ?? null }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => transcriptToLedgerMessages(normalizeTranscript(fixture.sessionId, events)),
      readSessionStatus: async () => events.at(-1)?.type === "turn/end" ? "idle" : "busy",
    });
    // These tests drive reconciliation explicitly so the assertions have one writer.
    store.scheduleMonitor = () => {};
    return store;
  };
  let store = makeStore();
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return {
    project, bindings, routed,
    get store() { return store; },
    setEvents(value) { events = structuredClone(value); },
    restart() { store = makeStore(); },
    async adopt(routeTurn = async (text) => { routed.push(text); return {}; }) {
      return store.adoptRuntimeSession(project, fixture.sessionId, {
        transcript: normalizeTranscript(fixture.sessionId, events), routeTurn,
      });
    },
    runs: () => store.list(project),
  };
}

test("the captured native conversation produces two independent runs and replay preserves them", async (t) => {
  const f = await setup(t);
  await f.adopt();
  const first = await f.runs();
  assert.equal(first.length, 2);
  assert.deepEqual(first.map((run) => run.question).sort(), inputs.map(question).sort());
  assert.ok(first.every((run) => run.status === "succeeded"));
  assert.equal(first.find((run) => run.question === question(inputs[0])).startedAt, new Date(fixture.events[0].time).toISOString());
  assert.equal(first.find((run) => run.question === question(inputs[1])).finishedAt, new Date(fixture.events.at(-1).time).toISOString());
  assert.deepEqual(f.routed, inputs.map(question));
  await Promise.all([f.adopt(), f.adopt()]);
  f.restart();
  await f.adopt();
  assert.deepEqual((await f.runs()).map((run) => run.id).sort(), first.map((run) => run.id).sort());
});

test("session migration rebinds request identities when new sequences collide with old turns", async (t) => {
  const f = await setup(t);
  await f.adopt();
  const before = await f.runs();
  const starts = fixture.events.filter((event) => event.type === "turn/start");
  const secondIndex = fixture.events.findIndex((event) => event === starts[1]);
  const migrated = fixture.events.map((event, index) => ({
    ...structuredClone(event),
    seq: index < secondIndex ? index : starts[0].seq + index - secondIndex,
  }));
  f.setEvents(migrated);
  await f.adopt();
  const after = await f.runs();
  assert.deepEqual(after.map((run) => run.id).sort(), before.map((run) => run.id).sort());
  for (const run of after) {
    const input = migrated.find((event) => event.type === "user/message" && run.kernelRequestIds.includes(event.data.source?.rpcId));
    assert.equal(run.nativeTurn.userSeq, input.seq);
    assert.equal(run.question, question(input));
  }
  assert.equal(f.routed.length, 2, "migrated historical requests must not be dispatched as new work");
});

test("the second native input cannot finish from the first answer", async (t) => {
  const f = await setup(t, fixture.events.filter((event) => event.seq <= 140));
  await f.adopt();
  const runs = await f.runs();
  assert.equal(runs.length, 2);
  assert.equal(runs.find((run) => run.question === question(inputs[0])).status, "succeeded");
  assert.equal(runs.find((run) => run.question === question(inputs[1])).status, "running");
});

test("late adoption keeps the first failure separate from the second success", async (t) => {
  const events = structuredClone(fixture.events);
  events.find((event) => event.seq === 135).data.reason = { kind: "failed", error: { message: "synthetic first-turn failure" } };
  const f = await setup(t, events);
  await f.adopt();
  const runs = await f.runs();
  assert.equal(runs.length, 2);
  assert.equal(runs.find((run) => run.question === question(inputs[0])).status, "failed");
  assert.equal(runs.find((run) => run.question === question(inputs[1])).status, "succeeded");
});

test("the adapter preserves actual user request identities and per-turn endings", () => {
  const transcript = normalizeTranscript(fixture.sessionId, fixture.events);
  const users = transcript.messages.filter((message) => message.source === "user");
  assert.deepEqual(users.map((message) => message.turn), [1, 2]);
  assert.deepEqual(users.map((message) => message.sourceRequestId), inputs.map((event) => event.data.source.rpcId));
  const history = transcriptToLedgerMessages(transcript);
  assert.equal(history.find((message) => message.info.id === "seq_133").info.turnEnd.kind, "completed");
  assert.equal(history.find((message) => message.info.id === "seq_226").info.turnEnd.kind, "completed");
});

test("steering within one actual turn stays one run and injected messages create none", async (t) => {
  const events = structuredClone(fixture.events.filter((event) => event.seq <= 135));
  const steer = structuredClone(inputs[1]);
  steer.seq = 100;
  events.splice(events.findIndex((event) => event.seq === 133), 0, steer);
  const f = await setup(t, events);
  await f.adopt();
  assert.equal((await f.runs()).length, 1);
  f.setEvents(fixture.events.filter((event) => event.type !== "user/message" || event.data.source.kind !== "user"));
  const before = (await f.runs()).length;
  await f.adopt();
  assert.equal((await f.runs()).length, before);
});

test("an old first-turn adoption is bound rather than duplicated", async (t) => {
  const f = await setup(t);
  const legacy = await f.store.adoptRuntimeSession(f.project, fixture.sessionId, { question: question(inputs[0]) });
  await f.store.finishInternal(f.project, legacy.id, { status: "succeeded", artifacts: [] });
  await f.adopt();
  const runs = await f.runs();
  assert.equal(runs.length, 2);
  assert.ok(runs.some((run) => run.id === legacy.id));
});

test("the previous turn's receipt cannot deliver a new native run after runtime exit", async (t) => {
  const f = await setup(t, fixture.events.filter((event) => event.seq <= 140));
  await f.adopt();
  const run = (await f.runs()).find((item) => item.question === question(inputs[1]));
  assert.ok(run);
  await writeFile(path.join(f.project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
    formatVersion: 1, runId: "some-previous-run", bundleVersion: "test", domainVersion: "1", entries: [],
  }));
  const finished = await f.store.finishFromDurableRecord(f.project, run);
  assert.equal(finished.status, "failed");
});

test("ordinary dispatch and repair requests retain their owner while a native follow-up gets a new run", async (t) => {
  const f = await setup(t, []);
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  f.bindings.set(fixture.sessionId, binding);
  const events = structuredClone(fixture.events);
  let sends = 0;
  const run = await f.store.dispatch(f.project, { sessionId: fixture.sessionId, dispatchId: "ordinary-first", question: question(inputs[0]) }, async (_binding, record, repair) => {
    sends++;
    events.find((event) => event.seq === (repair ? 140 : 7)).data.source.rpcId = record.kernelRequestIds.at(-1);
    f.setEvents(events.filter((event) => event.seq <= (repair ? 228 : 135)));
    return { accepted: true };
  });
  await f.store.clinicalRepairSenders.get(run.id)("synthetic repair input");
  await f.adopt();
  assert.equal((await f.runs()).length, 1);
  assert.equal(sends, 2);
  const third = structuredClone(fixture.events.filter((event) => event.seq >= 137));
  for (const event of third) { event.seq += 300; if (event.data.turn) event.data.turn = 3; }
  third.find((event) => event.type === "user/message").data.source.rpcId = "native-followup";
  f.setEvents([...events, ...third]);
  await f.adopt();
  assert.equal((await f.runs()).length, 2);
  assert.deepEqual(f.routed, [question(inputs[1])]);
});

test("concurrent first scans atomically reserve each actual turn once", async (t) => {
  const f = await setup(t);
  await Promise.all([f.adopt(), f.adopt(), f.adopt()]);
  assert.equal((await f.runs()).length, 2);
});

test("the second native question selects its own capability", async (t) => {
  const f = await setup(t);
  await f.adopt(async (text) => {
    const agent = text === question(inputs[0]) ? "open-domain-answer" : "meta-analysis";
    return { effectiveAgentId: agent, effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: `evimed-${agent}`, effectiveRouteReason: `matched:${agent}` };
  });
  const runs = await f.runs();
  assert.equal(runs.find((run) => run.question === question(inputs[0])).effectiveAgentId, "open-domain-answer");
  assert.equal(runs.find((run) => run.question === question(inputs[1])).effectiveAgentId, "meta-analysis");
});

test("a previous output file is not evidence that this native turn produced a deliverable", async (t) => {
  const f = await setup(t, fixture.events.filter((event) => event.seq >= 137));
  await writeFile(path.join(f.project.workspaceDir, "old-report.md"), "Previous turn's report.");
  f.store.agentRegistry = Promise.resolve(new Map([["meta-analysis", {
    id: "meta-analysis", version: "1.0.0", runtimeAgent: "evimed-meta-analysis",
    completionChecks: ["requiredOutputsExist"], outputs: [{ path: "old-report.md", required: true }],
  }]]));
  await f.adopt(async () => ({ effectiveAgentId: "meta-analysis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-meta-analysis" }));
  const run = (await f.runs())[0];
  assert.deepEqual(run.artifacts, [], "the old file is not this turn's");
  // And a turn that started no delivery is an answer, not a failed delivery:
  // the route was the classifier's guess (see the next test).
  assert.equal(run.status, "succeeded");
});

test("a conversation-window follow-up the classifier routed to a capability, answered without starting a delivery, is an answer", async (t) => {
  // 2026-09-19: a follow-up in a finished aspirin conversation was routed to
  // clinical-evidence-synthesis, answered in two sentences pointing at the
  // report already delivered, and recorded as 「失败：运行时未载入能力方法」.
  const f = await setup(t, fixture.events.filter((event) => event.seq >= 137));
  f.store.agentRegistry = Promise.resolve(new Map([["clinical-evidence-synthesis", {
    id: "clinical-evidence-synthesis", version: "2.0.0", runtimeAgent: "evimed-clinical-evidence-synthesis",
    skill: "clinical-evidence-synthesis", companionSkills: ["deep-research"],
    completionChecks: ["requiredOutputsExist", "skillsLoaded"], outputs: [{ path: "clinical-evidence-report.md", required: true }],
  }]]));
  await f.adopt(async () => ({
    effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "2.0.0",
    effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis", effectiveRouteReason: "llm:0.76",
  }));
  const run = (await f.runs())[0];
  assert.equal(run.status, "succeeded");
  assert.equal(run.errorCode ?? null, null);
  assert.deepEqual(run.artifacts, []);
});

test("a plan that names no deliverable has not started a delivery", () => {
  // 2026-09-25: a follow-up in a GEO content conversation re-registered the
  // targets and the rivals, wrote an empty plan on the way, and was recorded as
  // a failed geo-content delivery (specialist_required_output_stale).
  const plan = (/** @type {any[]} */ items) => ({ revision: 1, written: true, items, start: 1, end: 2, callId: "c", messageId: "seq_1" });
  assert.equal(nativeTurnStartedDelivery({ nativeWorkflow: { plan: plan([]), delegates: [], submissions: [] } }), false);
  assert.equal(nativeTurnStartedDelivery({ nativeWorkflow: { plan: plan([{ id: "geo-content-b6", contractKind: "geo-content", capability: "geo-content" }]),
    delegates: [], submissions: [] } }), true);
  assert.equal(nativeTurnStartedDelivery({ nativeWorkflow: { plan: null, delegates: ["d"], submissions: [] } }), true);
  assert.equal(nativeTurnStartedDelivery({ nativeWorkflow: null }), false);
});

test("an unknown ordinary dispatch cannot consume an unrelated native answer", async (t) => {
  const f = await setup(t, []);
  f.bindings.set(fixture.sessionId, { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
  await assert.rejects(f.store.dispatch(f.project, { sessionId: fixture.sessionId, dispatchId: "unknown-send" }, async () => { throw new Error("lost acceptance"); }));
  f.setEvents(fixture.events.filter((event) => event.seq <= 135));
  await f.adopt();
  await f.store.reconcileSession(f.project, fixture.sessionId);
  const runs = await f.runs();
  assert.equal(runs.find((run) => run.dispatchId === "unknown-send").status, "running");
  assert.equal(runs.find((run) => run.nativeTurn).status, "succeeded");
});

test("a native turn that fails before an assistant message still gets a terminal run", async (t) => {
  const events = structuredClone(fixture.events.filter((event) => event.seq <= 135 && event.type !== "assistant/message"));
  events.at(-1).data.reason = { kind: "failed", error: { message: "synthetic failure before generation" } };
  const f = await setup(t, events);
  await f.adopt();
  assert.equal((await f.runs())[0].status, "failed");
});

test("native script outputs are graded in the actual turn interval and old root files cannot shadow them", async (t) => {
  const f = await setup(t, fixture.events.filter((event) => event.seq >= 137));
  await mkdir(path.join(f.project.workspaceDir, "deliverables", "current"), { recursive: true });
  const old = path.join(f.project.workspaceDir, "report.md");
  const current = path.join(f.project.workspaceDir, "deliverables", "current", "report.md");
  await writeFile(old, "Older output.");
  await writeFile(current, "Current output from a script.");
  await utimes(old, new Date(inputs[0].time), new Date(inputs[0].time));
  await utimes(current, new Date(inputs[1].time + 100), new Date(inputs[1].time + 100));
  f.store.agentRegistry = Promise.resolve(new Map([["meta-analysis", {
    id: "meta-analysis", version: "1.0.0", runtimeAgent: "evimed-meta-analysis",
    completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }],
  }]]));
  await f.adopt(async () => ({ effectiveAgentId: "meta-analysis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-meta-analysis" }));
  const run = (await f.runs())[0];
  assert.equal(run.status, "succeeded");
  assert.deepEqual(run.artifacts, ["deliverables/current/report.md"]);
});

test("a persisted repair awaiting consumption cannot finish on the preceding answer", async (t) => {
  const f = await setup(t, []);
  f.bindings.set(fixture.sessionId, { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
  const events = structuredClone(fixture.events.filter((event) => event.seq <= 135));
  const run = await f.store.dispatch(f.project, { sessionId: fixture.sessionId, dispatchId: "repair-pending" }, async (_session, record) => {
    events.find((event) => event.seq === 7).data.source.rpcId = record.kernelRequestIds[0];
    f.setEvents(events);
    return { accepted: true };
  });
  await f.store.recordKernelRequest(f.project, run.id, "req_repair_not_yet_consumed");
  await f.store.reconcileSession(f.project, fixture.sessionId, run.id);
  assert.equal((await f.runs())[0].status, "running");
});

test("the same text submitted in a new native turn is a new run", async (t) => {
  const events = structuredClone(fixture.events);
  events.find((event) => event.seq === 140).data.content = structuredClone(inputs[0].data.content);
  const f = await setup(t, events);
  await f.adopt();
  const runs = await f.runs();
  assert.equal(runs.length, 2);
  assert.ok(runs.every((run) => run.question === question(inputs[0])));
  assert.deepEqual(runs.map((run) => run.nativeTurn.userSeq).sort((a, b) => a - b), [7, 140]);
});

test("a session containing only injected user-role messages creates no user run", async (t) => {
  const f = await setup(t, fixture.events.filter((event) => event.type !== "user/message" || event.data.source.kind !== "user"));
  await f.adopt();
  assert.deepEqual(await f.runs(), []);
});

test("a file overwritten in the second turn cannot be delivered by the first turn", async (t) => {
  const f = await setup(t);
  const file = path.join(f.project.workspaceDir, "report.md");
  await writeFile(file, "Second turn's output.");
  await utimes(file, new Date(inputs[1].time + 100), new Date(inputs[1].time + 100));
  f.store.agentRegistry = Promise.resolve(new Map([["meta-analysis", {
    id: "meta-analysis", version: "1.0.0", runtimeAgent: "evimed-meta-analysis",
    completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }],
  }]]));
  await f.adopt(async () => ({ effectiveAgentId: "meta-analysis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-meta-analysis" }));
  const runs = await f.runs();
  const first = runs.find((run) => run.nativeTurn.startSeq === 4);
  assert.deepEqual(first.artifacts, [], "the first turn cannot deliver the second turn's file");
  // It started no delivery of its own, so it is an answer rather than a
  // failed delivery (a conversation-window route is the classifier's guess).
  assert.equal(first.status, "succeeded");
  assert.equal(runs.find((run) => run.nativeTurn.startSeq === 137).status, "succeeded");
});

test("a failed or unknown ending after a late steering input is never a successful answer", async (t) => {
  for (const kind of ["failed", "future-unknown-ending"]) {
    const events = structuredClone(fixture.events.filter((event) => event.seq <= 135));
    const steer = structuredClone(inputs[1]);
    steer.seq = 134;
    events.splice(events.length - 1, 0, steer);
    events.at(-1).data.reason = { kind };
    const f = await setup(t, events);
    await f.adopt();
    assert.equal((await f.runs())[0].status, "failed", kind);
  }
});

test("a plugin spoofing a reserved request id cannot consume an ordinary dispatch", async (t) => {
  const f = await setup(t, []);
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  f.bindings.set(fixture.sessionId, binding);
  const events = structuredClone(fixture.events.filter((event) => event.seq <= 135));
  const run = await f.store.dispatch(f.project, { sessionId: fixture.sessionId, dispatchId: "plugin-spoof" }, async (_session, record) => {
    const input = events.find((event) => event.seq === 7);
    input.data.source = { kind: "plugin", rpcId: record.kernelRequestIds[0] };
    f.setEvents(events);
    return { accepted: true };
  });
  await f.adopt();
  await f.store.reconcileSession(f.project, fixture.sessionId, run.id);
  assert.equal((await f.runs()).length, 1);
  assert.equal((await f.runs())[0].status, "running");
});

test("a legacy ordinary first turn without request ids is not replayed as native work", async (t) => {
  const f = await setup(t, fixture.events.filter((event) => event.seq <= 135));
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const { run } = await f.store.reserveRun(f.project, binding, { dispatchId: "legacy-dispatch", baselineCursor: null, kernelRequestIds: [] });
  await f.store.finishInternal(f.project, run.id, { status: "succeeded", artifacts: [] });
  await f.adopt();
  f.restart();
  await f.adopt();
  assert.deepEqual((await f.runs()).map((item) => item.id), [run.id]);
});

test("a legacy numeric cursor missing from the transcript is explicitly unattributed, not guessed", async (t) => {
  const f = await setup(t, fixture.events.filter((event) => event.seq <= 135));
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const { run } = await f.store.reserveRun(f.project, binding, { dispatchId: "legacy-missing-cursor", baselineCursor: "seq_999", kernelRequestIds: [] });
  await f.store.finishInternal(f.project, run.id, { status: "succeeded", artifacts: [] });
  await f.adopt();
  const runs = await f.runs();
  assert.equal(runs.length, 1);
  assert.ok(noticeTexts(runs[0]).some((notice) => notice.includes("no unique verifiable input boundary")));
});

function workflowEvents(accepted, planRunId = null) {
  const events = structuredClone(fixture.events.filter((event) => event.seq >= 137));
  const start = inputs[1].time;
  const item = { id: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", title: "Current report", dependsOn: [] };
  const pairs = [];
  const add = (seq, name, args, result, at) => {
    const callId = `call_${seq}`;
    pairs.push({ type: "tool/call", seq, time: at, data: { turn: 2, step: 1, callId, name, arguments: args } });
    pairs.push({ type: "tool/result", seq: seq + 1, time: at + 5, data: { turn: 2, step: 1,
      message: { source: { callId }, content: [{ type: "tool-result", content: [{ type: "text", text: kernelToolText(result) }] }] },
    } });
  };
  add(145, "evimed_plan", { action: "write", clarifications: ["Synthetic current-turn plan"], deliverables: [item] },
    { ok: true, data: { revision: 2, ...(planRunId ? { runId: planRunId } : {}), deliverables: [{ ...item, status: "planned", attempts: 0 }] } }, start + 10);
  for (let i = 0; i < (accepted ? 1 : 7); i++) {
    add(150 + i * 2, "evimed_submit_deliverable", { deliverableId: "d1" }, accepted
      ? { ok: true, data: { deliverableId: "d1", contractKind: item.contractKind, notices: ["Current native gate note"] } }
      : { ok: false, code: "clinical_evidence_invalid", issues: [{ code: "synthetic_rejection", severity: "required", message: "Current native gate rejection" }] }, start + 100 + i * 10);
  }
  return { events: [...events, ...pairs].sort((a, b) => a.seq - b.seq), item, acceptedAt: start + 103 };
}

/** @param {any} t @param {boolean} accepted @param {boolean} [complete] @param {Record<string, string> | null} [binding] the conversation's capability, when not the planned one
 *  @param {string} [receiptAt] where the run left its receipt: the project-wide file, or `receiptFileFor(run)` */
async function setupWorkflow(t, accepted, complete = true, binding = null, receiptAt = "delivery-receipt.json") {
  // A binding other than the planned capability needs the plan itself on record: the kernel names its workflow on the plan reply.
  const data = workflowEvents(accepted, binding ? "ordinary_kernel_owner" : null);
  const f = await setup(t, complete ? data.events : data.events.filter((event) => event.type !== "turn/end"));
  const report = "Current native report generated by Python.\n";
  await writeFile(path.join(f.project.workspaceDir, "report.md"), report);
  await utimes(path.join(f.project.workspaceDir, "report.md"), new Date(inputs[1].time + 50), new Date(inputs[1].time + 50));
  f.store.agentRegistry = Promise.resolve(new Map([["clinical-evidence-synthesis", {
    id: "clinical-evidence-synthesis", version: "1.0.0", runtimeAgent: "evimed-clinical-evidence-synthesis",
    completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }],
  }]]));
  await mkdir(path.join(f.project.workspaceDir, ".evimed-run"), { recursive: true });
  await writeFile(path.join(f.project.workspaceDir, ".evimed-run", "state.json"), JSON.stringify({
    formatVersion: 1, runId: "ordinary_kernel_owner", sessionId: fixture.sessionId,
    plan: { revision: 2, items: [{ ...data.item, status: accepted ? "accepted" : "submitted", attempts: accepted ? 1 : 7 }] },
    qualityNotices: ["Current native gate note"], gateRuns: [], subagents: [],
  }));
  const receipt = { formatVersion: 1, runId: "ordinary_kernel_owner", bundleVersion: "1", domainVersion: "1", entries: [{
    deliverableId: "d1", contractKind: data.item.contractKind, capability: data.item.capability,
    files: [{ path: "report.md", sha256: createHash("sha256").update(report).digest("hex"), bytes: Buffer.byteLength(report) }],
    acceptedAt: new Date(data.acceptedAt).toISOString(), attempt: 1, notices: ["Current native gate note"],
  }] };
  if (accepted) {
    await mkdir(path.dirname(path.join(f.project.workspaceDir, receiptAt)), { recursive: true });
    await writeFile(path.join(f.project.workspaceDir, receiptAt), JSON.stringify(receipt));
  }
  return { ...f, get store() { return f.store; }, adopt: () => f.adopt(async () => (binding ?? {
    effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
  })), receipt };
}

test("a turn that planned another capability's deliverable is judged by that deliverable's contract, not the conversation's binding", async (t) => {
  // Production, 2026-09-25 (信尔美, run_3fca60b67487): a follow-up asking to
  // fill two journey columns landed in the conversation the GEO orchestrator
  // had opened for geo-content, planned a geo-insight deliverable, had it
  // accepted by its own contract — and was failed for the geo-content.md it
  // never promised, with its four files on disk.
  const geoContent = { effectiveAgentId: "geo-content", effectiveAgentVersion: "2.0.1", effectiveRuntimeAgent: "evimed-geo-content" };
  const f = await setupWorkflow(t, true, true, geoContent);
  f.store.agentRegistry = Promise.resolve(new Map([
    ["clinical-evidence-synthesis", { id: "clinical-evidence-synthesis", version: "1.0.0", runtimeAgent: "evimed-clinical-evidence-synthesis",
      completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }] }],
    ["geo-content", { id: "geo-content", version: "2.0.1", runtimeAgent: "evimed-geo-content",
      completionChecks: ["requiredOutputsExist"], outputs: [{ path: "geo-content.md", required: true }, { path: "articles.json", required: true }] }],
  ]));
  await f.adopt();
  const run = (await f.runs())[0];
  assert.equal(run.effectiveAgentId, "geo-content", "the binding is recorded as it was");
  assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
  assert.equal(run.errorCode ?? null, null);
  assert.equal(run.verification ?? null, null, "accepted by its own contract and matching its receipt is a verified delivery");
  assert.ok(!noticeTexts(run).some((notice) => notice.includes("geo-content.md")), "the binding's files are not demanded");
  assert.ok(noticeTexts(run).some((notice) => notice.includes("「clinical-evidence-synthesis」") && notice.includes("「geo-content」")),
    `the record says which contract it was judged by: ${noticeTexts(run).join(" | ")}`);
});

test("a turn that planned the bound capability is still held to the bound capability's files", async (t) => {
  // The negative control: the rule above is about a plan that names only other
  // capabilities, not a way around the binding's contract.
  const f = await setupWorkflow(t, true);
  f.store.agentRegistry = Promise.resolve(new Map([["clinical-evidence-synthesis", {
    id: "clinical-evidence-synthesis", version: "1.0.0", runtimeAgent: "evimed-clinical-evidence-synthesis",
    completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }, { path: "matrix.json", required: true }],
  }]]));
  await f.adopt();
  const run = (await f.runs())[0];
  assert.equal(run.status, "succeeded", "report.md is on disk, so the package goes out");
  assert.equal(run.verification, "unverified", "marked, because matrix.json is missing");
  assert.ok(noticeTexts(run).some((notice) => /matrix\.json is not in the workspace/.test(notice)), noticeTexts(run).join(" | "));
});

test("a current native plan rejected seven times is not hidden by a different kernel workflow id", async (t) => {
  const f = await setupWorkflow(t, false);
  await f.adopt();
  const run = (await f.runs())[0];
  // Not hidden is the point, and since 2026-09-17 it is made by the mark and
  // the notice rather than by withholding the file: the report is on disk, so
  // it is delivered, and nothing about the record lets it pass for verified.
  assert.equal(run.status, "succeeded");
  assert.equal(run.verification, "unverified");
  assert.deepEqual(run.artifacts, ["report.md"]);
  assert.ok(noticeTexts(run).some((notice) => notice.includes("Current native gate rejection")));
});

test("a witnessed current native receipt survives kernel loss and a control-plane restart", async (t) => {
  const f = await setupWorkflow(t, true, false);
  await f.adopt();
  f.restart();
  const run = (await f.runs())[0];
  const finished = await f.store.finishFromDurableRecord(f.project, run);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(finished.artifacts, ["report.md"]);
  assert.ok(noticeTexts(finished).includes("Current native gate note"));
});

test("a native turn's receipt is the file of the run its workflow was named, not the project's one file", async (t) => {
  // The receipt is one file per run (`receiptFileFor`): a conversation turn is
  // filed under the id the kernel gave its workflow, which the control plane
  // learns from the session's projection or the plan's reply. Nothing is left
  // at the project-wide path, so reading only that path would find no delivery.
  const f = await setupWorkflow(t, true, false, null, receiptFileFor("ordinary_kernel_owner"));
  await f.adopt();
  f.restart();
  const run = (await f.runs())[0];
  const finished = await f.store.finishFromDurableRecord(f.project, run);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(finished.artifacts, ["report.md"]);
  assert.ok(noticeTexts(finished).includes("Current native gate note"));
  assert.equal(finished.verification ?? null, null);

  // The negative control: the same receipt filed under another run's id is that
  // run's, and delivers nothing here.
  const other = await setupWorkflow(t, true, false, null, receiptFileFor("native_some_other_session"));
  await other.adopt();
  other.restart();
  const unfiled = await other.store.finishFromDurableRecord(other.project, (await other.runs())[0]);
  assert.deepEqual([unfiled.status, unfiled.errorCode, unfiled.artifacts], ["failed", "runtime_stopped", []], "a receipt of another run delivers nothing here");
});

test("a legacy basename receipt resolves only within its named deliverable and verifies the digest", async (t) => {
  const f = await setup(t, []);
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const { run } = await f.store.reserveRun(f.project, binding, { dispatchId: "legacy-receipt", baselineCursor: null });
  const report = "A verified nested report.\n";
  await mkdir(path.join(f.project.workspaceDir, "deliverables", "d1"), { recursive: true });
  await writeFile(path.join(f.project.workspaceDir, "deliverables", "d1", "report.md"), report);
  await writeFile(path.join(f.project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
    formatVersion: 1, runId: run.id, bundleVersion: "1", domainVersion: "1", entries: [{
      deliverableId: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", acceptedAt: new Date().toISOString(), attempt: 1, notices: [],
      files: [{ path: "report.md", sha256: createHash("sha256").update(report).digest("hex"), bytes: Buffer.byteLength(report) }],
    }],
  }));
  const finished = await f.store.finishFromDurableRecord(f.project, run);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(finished.artifacts, ["deliverables/d1/report.md"]);
});

test("a receipt cannot borrow a different deliverable's path even with a matching digest", async (t) => {
  const f = await setup(t, []);
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const { run } = await f.store.reserveRun(f.project, binding, { dispatchId: "cross-receipt", baselineCursor: null });
  const report = "Another deliverable.\n";
  await mkdir(path.join(f.project.workspaceDir, "deliverables", "other"), { recursive: true });
  await writeFile(path.join(f.project.workspaceDir, "deliverables", "other", "report.md"), report);
  await writeFile(path.join(f.project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
    formatVersion: 1, runId: run.id, bundleVersion: "1", domainVersion: "1", entries: [{
      deliverableId: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", acceptedAt: new Date().toISOString(), attempt: 1, notices: [],
      files: [{ path: "deliverables/other/report.md", sha256: createHash("sha256").update(report).digest("hex"), bytes: Buffer.byteLength(report) }],
    }],
  }));
  const finished = await f.store.finishFromDurableRecord(f.project, run);
  assert.equal(finished.status, "failed");
  assert.deepEqual(finished.artifacts, []);
});

test("a cumulative receipt contributes only entries witnessed in the current native submission", async (t) => {
  const f = await setupWorkflow(t, true, false);
  const previous = { ...f.receipt.entries[0], deliverableId: "old-deliverable", acceptedAt: new Date(inputs[0].time).toISOString(), notices: ["Old unrelated notice"] };
  await writeFile(path.join(f.project.workspaceDir, "delivery-receipt.json"), JSON.stringify({ ...f.receipt, entries: [previous, ...f.receipt.entries] }));
  await f.adopt();
  f.restart();
  const finished = await f.store.finishFromDurableRecord(f.project, (await f.runs())[0]);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(finished.artifacts, ["report.md"]);
  assert.ok(!noticeTexts(finished).includes("Old unrelated notice"));
});

test("fresh files without witnessed workflow tools cannot silently bypass an unattributed rejection", async (t) => {
  const f = await setupWorkflow(t, false);
  f.setEvents(fixture.events.filter((event) => event.seq >= 137));
  await f.adopt();
  const run = (await f.runs())[0];
  // "Silently" is what this forbids: the files go out marked, with the reason.
  assert.equal(run.status, "succeeded");
  assert.equal(run.verification, "unverified");
  assert.ok(noticeTexts(run).some((notice) => notice.includes("无法确认交付是否通过验收")),
    "the one gate notice a researcher could see is Chinese now (2026-09-16 walk, U4)");
});

test("an ordinary turn that wrote a file is not told its acceptance cannot be confirmed because the session holds another turn's projection", async (t) => {
  // GA16 (2026-10-12): the second turn of a conversation found the first turn's run-state projection, could not attribute it
  // to itself, and — having written a file with the write tool — went out 「未核验」 with 「无法确认交付是否通过验收」. That is
  // the rule for a turn that planned a deliverable. This one planned nothing: its file is what it was asked for.
  const events = structuredClone(fixture.events.filter((event) => event.seq >= 137));
  const start = inputs[1].time;
  const written = "# 周报\n";
  events.push({ type: "tool/call", seq: 145, time: start + 10, data: { turn: 2, step: 1, callId: "call_145", name: "write", arguments: { file_path: "weekly.md", content: written } } });
  events.push({ type: "tool/result", seq: 146, time: start + 15, data: { turn: 2, step: 1,
    message: { source: { callId: "call_145" }, content: [{ type: "tool-result", content: [{ type: "text", text: kernelToolText({ ok: true }) }] }] } } });
  const f = await setup(t, events.sort((a, b) => a.seq - b.seq));
  await writeFile(path.join(f.project.workspaceDir, "weekly.md"), written);
  await utimes(path.join(f.project.workspaceDir, "weekly.md"), new Date(start + 50), new Date(start + 50));
  const answerLine = { id: "open-domain-answer", version: "1.0.0", runtimeAgent: "evimed-open-domain-answer", completionChecks: ["skillsLoaded"], outputs: [] };
  f.store.agentRegistry = Promise.resolve(new Map([["open-domain-answer", answerLine]]));
  await mkdir(path.join(f.project.workspaceDir, ".evimed-run", "sessions"), { recursive: true });
  await mkdir(path.join(f.project.workspaceDir, ".evimed-run", "sessions", fixture.sessionId), { recursive: true });
  await writeFile(path.join(f.project.workspaceDir, ".evimed-run", "sessions", fixture.sessionId, "state.json"), JSON.stringify({
    formatVersion: 1, runId: "native_an_earlier_turn_of_this_session", sessionId: fixture.sessionId,
    plan: { revision: 1, items: [{ id: "old", status: "accepted", attempts: 1 }] }, qualityNotices: [], gateRuns: [], subagents: [],
  }));
  await f.adopt(async () => ({ effectiveAgentId: "open-domain-answer", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-open-domain-answer" }));
  const run = (await f.runs())[0];
  assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
  assert.deepEqual(run.artifacts, ["weekly.md"]);
  assert.equal(run.verification ?? null, null, "a file nobody planned is not an unaccepted package");
  assert.ok(!noticeTexts(run).some((notice) => notice.includes("无法确认交付是否通过验收")), noticeTexts(run).join(" | "));
  // The control: a turn a capability owes files to is still held to it (the test above this one's neighbour).
  const owed = await setup(t, events.sort((a, b) => a.seq - b.seq));
  await writeFile(path.join(owed.project.workspaceDir, "weekly.md"), written);
  await utimes(path.join(owed.project.workspaceDir, "weekly.md"), new Date(start + 50), new Date(start + 50));
  owed.store.agentRegistry = Promise.resolve(new Map([["clinical-evidence-synthesis", { id: "clinical-evidence-synthesis", version: "1.0.0", runtimeAgent: "evimed-clinical-evidence-synthesis",
    completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }] }]]));
  await mkdir(path.join(owed.project.workspaceDir, ".evimed-run", "sessions", fixture.sessionId), { recursive: true });
  await writeFile(path.join(owed.project.workspaceDir, ".evimed-run", "sessions", fixture.sessionId, "state.json"), JSON.stringify({
    formatVersion: 1, runId: "native_an_earlier_turn_of_this_session", sessionId: fixture.sessionId, plan: { revision: 1, items: [{ id: "old", status: "accepted", attempts: 1 }] }, qualityNotices: [], gateRuns: [], subagents: [],
  }));
  await owed.adopt(async () => ({ effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis" }));
  const held = (await owed.runs())[0];
  assert.ok(noticeTexts(held).some((notice) => notice.includes("无法确认交付是否通过验收")) || held.verification === "unverified" || held.status === "failed",
    `a capability's turn is judged as before: ${held.status} ${held.verification} ${noticeTexts(held).join(" | ")}`);
});

/**
 * The turn of the fixture's second input as it goes when the model plans an ordinary file with `file-deliverable` and submits it:
 * the plan names no capability and no clarification, and the run-side gate accepted it.
 */
function ordinaryFilePlanEvents({ submit = true } = {}) {
  const events = structuredClone(fixture.events.filter((event) => event.seq >= 137));
  const start = inputs[1].time;
  const item = { id: "rename-script", contractKind: "file-deliverable", capability: "", title: "rename.py", dependsOn: [] };
  const pairs = [];
  const add = (seq, name, args, result, at) => {
    const callId = `call_${seq}`;
    pairs.push({ type: "tool/call", seq, time: at, data: { turn: 2, step: 1, callId, name, arguments: args } });
    pairs.push({ type: "tool/result", seq: seq + 1, time: at + 5, data: { turn: 2, step: 1,
      message: { source: { callId }, content: [{ type: "tool-result", content: [{ type: "text", text: kernelToolText(result) }] }] },
    } });
  };
  add(145, "evimed_plan", { action: "write", clarifications: [], deliverables: [{ id: item.id, contractKind: item.contractKind, title: item.title }] },
    { ok: true, data: { revision: 1, runId: "ordinary_kernel_owner", deliverables: [{ ...item, status: "planned", attempts: 0 }] } }, start + 10);
  if (submit) {
    add(150, "evimed_submit_deliverable", { deliverableId: item.id },
      { ok: true, data: { deliverableId: item.id, contractKind: "file-deliverable", notices: [] } }, start + 100);
  }
  return [...events, ...pairs].sort((a, b) => a.seq - b.seq);
}

test("an ordinary file planned with file-deliverable is no plan to the ledger: no acceptance is owed, nothing is marked, and a bound conversation is not asked for its capability's files", async (t) => {
  // GA02 / GA16 (2026-10-12): the plan of a rename script used to be unwritable; once it can be written, the control plane
  // must not read it as a professional workflow — a turn "planned and never submitted" is marked unverified, and in a
  // conversation bound to a capability the plan used to make the turn owe that capability's required files.
  for (const submit of [true, false]) {
    const f = await setup(t, ordinaryFilePlanEvents({ submit }));
    const start = inputs[1].time;
    await mkdir(path.join(f.project.workspaceDir, "deliverables", "rename-script"), { recursive: true });
    const script = path.join(f.project.workspaceDir, "deliverables", "rename-script", "rename.py");
    await writeFile(script, "import sys\nprint(sys.argv)\n");
    await utimes(script, new Date(start + 50), new Date(start + 50));
    f.store.agentRegistry = Promise.resolve(new Map([
      ["open-domain-answer", { id: "open-domain-answer", version: "1.0.0", runtimeAgent: "evimed-open-domain-answer", completionChecks: [], outputs: [] }],
      ["clinical-evidence-synthesis", { id: "clinical-evidence-synthesis", version: "1.0.0", runtimeAgent: "evimed-clinical-evidence-synthesis",
        completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }] }],
    ]));
    await f.adopt(async () => ({ effectiveAgentId: "open-domain-answer", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-open-domain-answer" }));
    const ordinary = (await f.runs()).find((item) => item.nativeTurn?.userSeq === inputs[1].seq);
    assert.ok(ordinary, "the turn was adopted");
    assert.equal(ordinary.status, "succeeded", noticeTexts(ordinary).join(" | "));
    assert.equal(ordinary.verification ?? null, null, `a file nobody asked to have verified is not marked (submitted: ${submit})`);
    assert.deepEqual(ordinary.artifacts, ["deliverables/rename-script/rename.py"]);
    assert.deepEqual(ordinary.outputFiles, ["deliverables/rename-script/rename.py"]);
    assert.equal(ordinary.nativeWorkflow?.plan?.items?.length ?? 0, 0, "the proof holds no ordinary file as a workflow item");
    assert.deepEqual(ordinary.nativeWorkflow?.submissions ?? [], []);
    assert.ok(!noticeTexts(ordinary).some((notice) => /无法确认交付|从未提交|没有一件通过/.test(notice)), noticeTexts(ordinary).join(" | "));
  }

  // The same turn in a conversation bound to a capability that owes files: an answer, and the person's file is theirs.
  const bound = await setup(t, ordinaryFilePlanEvents({ submit: false }));
  const start = inputs[1].time;
  const file = path.join(bound.project.workspaceDir, "weekly.md");
  await writeFile(file, "# 周报\n");
  await utimes(file, new Date(start + 50), new Date(start + 50));
  bound.store.agentRegistry = Promise.resolve(new Map([["clinical-evidence-synthesis", { id: "clinical-evidence-synthesis", version: "1.0.0",
    runtimeAgent: "evimed-clinical-evidence-synthesis", completionChecks: ["requiredOutputsExist"], outputs: [{ path: "report.md", required: true }] }]]));
  await bound.adopt(async () => ({ effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis" }));
  const turn = (await bound.runs()).find((item) => item.nativeTurn?.userSeq === inputs[1].seq);
  assert.ok(turn, "the turn was adopted");
  assert.equal(turn.status, "succeeded", `the capability's required files are not owed for a plan of files: ${turn.errorCode} ${noticeTexts(turn).join(" | ")}`);
  assert.equal(turn.errorCode ?? null, null);
  assert.deepEqual(turn.outputFiles, ["weekly.md"], "what it wrote is the person's own file");
});

test("a current native receipt with a legacy basename survives offline recovery from the actual nested path", async (t) => {
  const f = await setupWorkflow(t, true, false);
  const rootFile = path.join(f.project.workspaceDir, "report.md");
  const nested = path.join(f.project.workspaceDir, "deliverables", "d1", "report.md");
  await mkdir(path.dirname(nested), { recursive: true });
  await writeFile(nested, await readFile(rootFile));
  await utimes(nested, new Date(inputs[1].time + 50), new Date(inputs[1].time + 50));
  await rm(rootFile);
  await f.adopt();
  f.restart();
  const finished = await f.store.finishFromDurableRecord(f.project, (await f.runs())[0]);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(finished.artifacts, ["deliverables/d1/report.md"]);
});

test("an old acceptance is not reused after the current native submissions are rejected", async (t) => {
  const f = await setupWorkflow(t, false);
  const oldReceipt = { ...f.receipt, entries: f.receipt.entries.map((entry) => ({ ...entry, acceptedAt: new Date(inputs[0].time).toISOString(), notices: ["Old acceptance"] })) };
  await writeFile(path.join(f.project.workspaceDir, "delivery-receipt.json"), JSON.stringify(oldReceipt));
  await f.adopt();
  const run = (await f.runs())[0];
  // The old receipt neither vouches for this turn's files nor lends its notes.
  assert.equal(run.verification, "unverified");
  assert.ok(!noticeTexts(run).includes("Old acceptance"));
});

test("a late older native snapshot cannot erase a persisted acceptance", async (t) => {
  const f = await setupWorkflow(t, true, false);
  await f.adopt();
  f.setEvents(workflowEvents(true).events.filter((event) => event.seq <= 146));
  await f.adopt();
  f.restart();
  const run = (await f.runs())[0];
  assert.equal(run.nativeWorkflow.submissions.length, 1);
  const finished = await f.store.finishFromDurableRecord(f.project, run);
  assert.equal(finished.status, "succeeded");
});

function completeFrames(seq, ok) {
  const at = fixture.events.at(-1).time + seq;
  const callId = `complete_${seq}`;
  return [
    { type: "tool/call", seq, time: at, data: { turn: 2, step: 2, callId, name: "evimed_complete_run", arguments: {} } },
    { type: "tool/result", seq: seq + 1, time: at + 1, data: { turn: 2, step: 2, message: { source: { callId }, content: [{ type: "tool-result", content: [{ type: "text", text: JSON.stringify(ok
      ? { ok: true, data: { partial: false, issues: [] } }
      : { ok: false, code: "run_incomplete", issues: [{ severity: "required", code: "unsafe_final_reply", message: "Current completion safety rejection" }] }) }] }] } } },
  ];
}

test("a native turn is judged by its receipt, not by a completion tool that no longer exists", async (t) => {
  // `evimed_complete_run` was deleted on 2026-09-20: a conversation turn ending
  // is the run ending, and nothing the model calls may be able to refuse it.
  // Transcripts recorded before then still carry its rows — including the
  // refusal that ended the GEO run with three tool calls after its answer — and
  // a run holding an accepted receipt must not be failed by one.
  const f = await setupWorkflow(t, true, false);
  f.setEvents([...workflowEvents(true).events.filter((event) => event.type !== "turn/end"), ...completeFrames(240, false)]);
  await f.adopt();
  f.restart();
  const finished = await f.store.finishFromDurableRecord(f.project, (await f.runs())[0]);
  assert.equal(finished.status, "succeeded");
  assert.ok(!noticeTexts(finished).includes("Current completion safety rejection"), "the deleted tool's verdict is not a verdict");
});

test("a dispatched run is not credited with a receipt another run of the project wrote", async (t) => {
  // The receipt is one file at the workspace root, shared by every run of the
  // project. Read on production 2026-09-16: one receipt holding five entries
  // accepted by five different runs, all filed under the last run's id — and a
  // dispatched run trusted whatever it found there, so the control plane
  // snapshotted a previous run's package as this run's accepted work.
  const f = await setup(t, []);
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  // A previous run's package is older than this run: the freshness rule is what
  // keeps the files a run did not write out of its delivery (a receipt only
  // labels it, 2026-10-04).
  const report = "A package a previous run delivered.\n";
  await mkdir(path.join(f.project.workspaceDir, "deliverables", "d1"), { recursive: true });
  await writeFile(path.join(f.project.workspaceDir, "deliverables", "d1", "report.md"), report);
  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
  await utimes(path.join(f.project.workspaceDir, "deliverables", "d1", "report.md"), twoDaysAgo, twoDaysAgo);
  const { run } = await f.store.reserveRun(f.project, binding, { dispatchId: "someone-elses-receipt", baselineCursor: null });
  const receiptFor = (runId) => JSON.stringify({
    formatVersion: 1, runId, bundleVersion: "1", domainVersion: "1", entries: [{
      deliverableId: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", acceptedAt: new Date().toISOString(), attempt: 1, notices: [],
      files: [{ path: "deliverables/d1/report.md", sha256: createHash("sha256").update(report).digest("hex"), bytes: Buffer.byteLength(report) }],
    }],
  });

  await writeFile(path.join(f.project.workspaceDir, "delivery-receipt.json"), receiptFor("run_a_previous_run"));
  const credited = await f.store.finishFromDurableRecord(f.project, run);
  assert.notEqual(credited.status, "succeeded", "a previous run's accepted package is not this run's delivery");
  assert.deepEqual(credited.artifacts, []);
  assert.deepEqual(credited.unverifiedArtifacts, [], "nor is it claimed as a file this run wrote");
});

test("the same receipt, written by this run, is its delivery", async (t) => {
  // The negative control: the check refuses a stranger's receipt, not receipts.
  const f = await setup(t, []);
  const binding = { sessionId: fixture.sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const { run } = await f.store.reserveRun(f.project, binding, { dispatchId: "own-receipt", baselineCursor: null });
  const report = "This run's package.\n";
  await mkdir(path.join(f.project.workspaceDir, "deliverables", "d1"), { recursive: true });
  await writeFile(path.join(f.project.workspaceDir, "deliverables", "d1", "report.md"), report);
  await writeFile(path.join(f.project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
    formatVersion: 1, runId: run.id, bundleVersion: "1", domainVersion: "1", entries: [{
      deliverableId: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", acceptedAt: new Date().toISOString(), attempt: 1, notices: [],
      files: [{ path: "deliverables/d1/report.md", sha256: createHash("sha256").update(report).digest("hex"), bytes: Buffer.byteLength(report) }],
    }],
  }));
  const finished = await f.store.finishFromDurableRecord(f.project, run);
  assert.equal(finished.status, "succeeded");
  assert.deepEqual(finished.artifacts, ["deliverables/d1/report.md"]);
});

test("a fork is adopted as its own run, named after the line it branched from, and its copied turns stay with the source", async (t) => {
  // `session/fork` seeds the new session with the source's events and marks
  // the cut with `session/end-seed`. The copied turns are the source's runs
  // already; only what the researcher does after the cut is new work, and it
  // is filed with the session it came from (2026-09-18 decision 6).
  const f = await setup(t);
  await f.adopt();
  const sourceRuns = await f.runs();
  const sourceTitle = sourceRuns.sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0].title;
  const forkId = "session-fork-1";
  const last = fixture.events.at(-1);
  const forkEvents = [
    ...structuredClone(fixture.events),
    { type: "session/end-seed", seq: last.seq + 1, time: last.time + 1, data: { inherited: true } },
    { type: "turn/start", seq: last.seq + 2, time: last.time + 2, data: { turn: 3 } },
    { type: "user/message", seq: last.seq + 3, time: last.time + 3, data: {
      content: [{ type: "text", text: "换一个角度：只看随机对照试验的证据。" }],
      source: { kind: "user", rpcId: "fork-request-1", clientTimeZone: "Asia/Shanghai" }, role: "user", id: "fork-message-1",
    } },
  ];
  const transcript = normalizeTranscript(forkId, forkEvents);
  assert.equal(transcript.seedEndSeq, last.seq + 1, "the cut is read from the kernel's own marker");
  await f.store.adoptRuntimeSession(f.project, forkId, { transcript, routeTurn: async () => ({}), forkedFrom: fixture.sessionId });
  const all = await f.runs();
  const branch = all.filter((run) => run.sessionId === forkId);
  assert.equal(branch.length, 1, `the copied turns became runs of the fork: ${JSON.stringify(branch.map((run) => run.question))}`);
  assert.equal(branch[0].question, "换一个角度：只看随机对照试验的证据。");
  assert.equal(branch[0].forkedFrom, fixture.sessionId);
  assert.equal(branch[0].title, `分支：${sourceTitle}`);
  assert.equal(branch[0].titleSource, "auto", "a system name the researcher can replace, and an automatic title will not");
  assert.equal(all.length, sourceRuns.length + 1, "the source's runs are untouched");
  // Adopting the same fork again files nothing twice.
  await f.store.adoptRuntimeSession(f.project, forkId, { transcript, routeTurn: async () => ({}), forkedFrom: fixture.sessionId });
  assert.equal((await f.runs()).length, sourceRuns.length + 1);
});

test("a later observed steer joins the existing native turn's request identities without creating a run", async t => {
  const initial = fixture.events.filter(event => event.seq <= inputs[0].seq);
  const f = await setup(t, initial);
  await f.adopt();
  const [before] = await f.runs();
  const steered = structuredClone(inputs[1]);
  steered.seq = inputs[0].seq + 1;
  steered.time = inputs[0].time + 1;
  steered.data.turn = 1;
  f.setEvents([...initial, steered]);
  await f.adopt();
  const [after] = await f.runs();
  assert.equal(after.id, before.id);
  assert.equal((await f.runs()).length, 1);
  assert.deepEqual(after.kernelRequestIds, [inputs[0].data.source.rpcId, inputs[1].data.source.rpcId]);
  await f.adopt();
  assert.deepEqual((await f.runs())[0].kernelRequestIds, after.kernelRequestIds);
});


test("native adoption keeps specialist stickiness unless the trusted route callback marks the request-local operation", async t => {
  const binding = {sessionId:fixture.sessionId,mode:"specialist",agentId:"geo-insight",agentVersion:"1.0.0",runtimeAgent:"evimed-geo-insight"};
  for (const qualified of [false,true]) {
    const f=await setup(t);
    f.bindings.set(fixture.sessionId,binding);
    await f.adopt(async()=>({effectiveAgentId:"geo-strategy",effectiveAgentVersion:"1.2.0",effectiveRuntimeAgent:"evimed-geo-strategy",effectiveRouteReason:"llm:0.95",geoContextRef:"gpc_"+"a".repeat(64),...(qualified?{routedOverBinding:true}:{})}));
    const runs=await f.runs();
    assert.ok(runs.every(run=>run.effectiveAgentId===(qualified?"geo-strategy":"geo-insight")),"a context-shaped field or route reason alone cannot change a bound native run");
    assert.ok(runs.every(run=>run.agentId===run.effectiveAgentId),"the run pin stays foldable under its actual effective identity");
    assert.equal(f.bindings.get(fixture.sessionId),binding,"the persistent session binding is unchanged");
    f.restart();assert.equal((await f.runs()).length,2,"restarted ledger reads the same pins");
  }
});

test('canonical consumed-input callback survives folding and uses only the proved original human prefix',async t=>{
  const events=[{type:'turn/start',seq:1,time:1000,data:{turn:1}},
    {type:'user/message',seq:2,time:1001,data:{source:{kind:'user',rpcId:'initial'},content:[{type:'text',text:'Explain the study.'}]}},
    {type:'user/message',seq:3,time:1002,data:{source:{kind:'user',rpcId:'editor-steer'},content:[{type:'text',text:'Use plain language.'},{type:'text',text:'<evimed_geo_plan_context>Platform context never human</evimed_geo_plan_context>'}]}},
    {type:'turn/end',seq:4,time:1003,data:{reason:{kind:'completed'}}}];
  const f=await setup(t,events);let called=0;
  f.store.nativeInputs={reconcileTurn:async(project,transcript,turn,run)=>{
    called++;assert.equal(project.userId,'u1');assert.equal(transcript.sessionId,fixture.sessionId);assert.equal(turn.startSeq,1);assert.equal(run.nativeTurn.userSeq,2);
    return {version:1,namespaceId:'native-namespace',policyRef:'policy',count:2,throughSeq:3,digest:'d'.repeat(64),complete:true,
      inputs:turn.inputs.map((message,index)=>({referenceId:`gni_${String(index).padStart(64,'0')}`,sourceRequestId:message.sourceRequestId,inputSeq:message.seq,
        originalParts:1,originalTextDigest:createHash('sha256').update(JSON.stringify(message.parts[0].text)).digest('hex'),
        actor:{kind:'human',id:index?'editor':'owner',createdAt:'2026-01-01'}}))};
  }};
  await f.adopt();const run=(await f.runs())[0];
  assert.equal(called,1);assert.equal(run.inputAttribution.complete,true);assert.equal(run.inputAttribution.inputs[1].actor.id,'editor');
  assert.equal(run.steers[0].text,'Use plain language.');assert.equal(run.steers[0].inputReceipt.actor.id,'editor');
  assert.equal(run.steers[0].inputReceipt.inputSeq,3);assert.equal(run.corrections,1);
  await f.adopt();assert.equal((await f.runs())[0].corrections,1);
  f.restart();assert.equal((await f.runs())[0].steers[0].inputReceipt.actor.id,'editor');
});

/** What the kernel's schedule plugin hands the agent for one due task: a wrapper, then the person's instruction as one JSON string. */
const reminder = (prompt, id = "sch_1") => [
  "[SCHEDULE REMINDER]", "This is a scheduled message from the user", `schedule_id_json: ${JSON.stringify(id)}`,
  "occurrence_at: 2026-11-05T01:00:00.000Z", `reminder_prompt_json: ${JSON.stringify(prompt)}`,
].join("\n");

/** The fixture with its second turn delivered by a scheduled task instead of typed. */
function scheduledSecondTurn(prompt) {
  const events = structuredClone(fixture.events);
  const second = events.filter((event) => event.type === "user/message" && event.data.source.kind === "user")[1];
  second.data.content = [{ type: "text", text: reminder(prompt) }];
  second.data.source = { kind: "schedule" };
  return events;
}

test("a scheduled task's delivery is an automated run named by its instruction, never routed as the person's words, and replay adds none", async (t) => {
  const f = await setup(t, scheduledSecondTurn("每天整理新增的随机对照试验"));
  const routed = [];
  const route = async (text) => { routed.push(text); return { effectiveAgentId: "open-domain-answer", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-open-domain-answer" }; };
  await f.adopt(route);
  const runs = await f.runs();
  assert.equal(runs.length, 2);
  assert.deepEqual(routed, [question(inputs[0])], "only the typed turn went to the classifier");
  const scheduled = runs.find((run) => run.automated);
  assert.ok(scheduled);
  assert.equal(scheduled.question, "每天整理新增的随机对照试验", "the instruction, not the kernel's wrapper");
  assert.match(scheduled.effectiveRouteReason, /:schedule$/);
  assert.equal(scheduled.effectiveAgentId, null, "no capability was chosen for words the person did not type");
  assert.deepEqual(scheduled.kernelRequestIds, [], "the kernel gives a scheduled message no request identity");
  assert.equal(runs.filter((run) => !run.automated).length, 1);
  // Adoption finds the same turn again by where it started in the transcript.
  await f.adopt(route);
  f.restart(); await f.adopt(route);
  assert.deepEqual((await f.runs()).map((run) => run.id).sort(), runs.map((run) => run.id).sort());
  assert.equal(routed.length, 1);
  assert.equal(normalizeTranscript(fixture.sessionId, scheduledSecondTurn("x")).messages.filter((message) => message.source === "schedule").length, 1);
});

test("the instruction is read out of the kernel's wrapper as one JSON string, whatever it holds", () => {
  assert.equal(scheduledInstruction(reminder("整理文献")), "整理文献");
  // Quotes, line breaks and a line that looks like the wrapper's own are JSON-escaped inside the one line, so they stay the instruction.
  const awkward = 'say "done"\nreminder_prompt_json: "not the wrapper\'s"';
  assert.equal(scheduledInstruction(reminder(awkward)), awkward);
  assert.equal(scheduledInstruction(reminder("")), "");
  // Anything that is not that line is the text as it came, and malformed JSON is not an exception.
  assert.equal(scheduledInstruction("请整理文献"), "请整理文献");
  assert.equal(scheduledInstruction('[SCHEDULE REMINDER]\nreminder_prompt_json: "unterminated'), '[SCHEDULE REMINDER]\nreminder_prompt_json: "unterminated');
  assert.equal(scheduledInstruction('reminder_prompt_json: 42'), 'reminder_prompt_json: 42');
});

test("a scheduled delivery that is not in the kernel's one-line wrapper is shown as it came", async (t) => {
  const events = scheduledSecondTurn("unused");
  const unwrapped = "[SCHEDULE REMINDER]\nThis is a scheduled message from the user\nschedule_id_json: \"sch_2\"\nsomething else entirely";
  events.filter((event) => event.type === "user/message" && event.data.source.kind === "schedule")[0].data.content = [{ type: "text", text: unwrapped }];
  const f = await setup(t, events);
  await f.adopt();
  const scheduled = (await f.runs()).find((run) => run.automated);
  assert.match(scheduled.question, /^\[SCHEDULE REMINDER\] This is a scheduled message from the user schedule_id_json:/u);
});

test("a scheduled delivery into a conversation bound to a specialist keeps its schedule route, as a goal's turn and a late answer keep theirs", async (t) => {
  const f = await setup(t, scheduledSecondTurn("每天整理新增的随机对照试验"));
  f.bindings.set(fixture.sessionId, { sessionId: fixture.sessionId, mode: "specialist", agentId: "geo-insight", agentVersion: "1.0.0", runtimeAgent: "evimed-geo-insight" });
  await f.adopt(async () => ({ effectiveRouteReason: "llm:0.95" }));
  const scheduled = (await f.runs()).find((run) => run.automated);
  assert.ok(scheduled);
  assert.match(scheduled.effectiveRouteReason, /:schedule$/, "the route is what tells the inbox that nobody watched this turn finish");
});

test("an orphaned historical native turn without turn/end settles as runtime_stopped only once the runtime it began in is gone (B2-5)", async (t) => {
  const nowMs = Date.parse("2026-12-07T08:30:00.000Z");
  const oldTurnMs = Date.parse("2026-12-05T04:31:04.000Z");
  const oldToolMs = Date.parse("2026-12-05T04:31:07.000Z");
  const orphanedEvents = [
    { type: "turn/start", seq: 1, time: oldTurnMs, data: { turn: 1 } },
    { type: "user/message", seq: 2, time: oldTurnMs, data: { source: { kind: "user", rpcId: "orphan-req-1" }, content: [{ type: "text", text: "a's'p'l" }] } },
    { type: "assistant/message", seq: 3, time: oldToolMs, data: { turn: 1, step: 1, message: { role: "assistant", content: [{ type: "reasoning", text: "Clarify." }] } } },
    { type: "tool/call", seq: 4, time: oldToolMs, data: { turn: 1, step: 1, callId: "call_orphan_1", name: "ask_user_question", arguments: "{\"questions\":[]}" } },
  ];
  // The run is adopted while the runtime `start-1` is up (it is recorded on the run), then the control plane meets the turn again
  // under `startup`, with the kernel reporting `status`.
  const meet = async (events, { startup, status }) => {
    const f = await setup(t, events);
    f.store.runtimeStartupId = () => "start-1";
    await f.adopt();
    f.restart();
    f.store.now = () => new Date(nowMs);
    f.store.runtimeStartupId = () => startup;
    f.store.readSessionStatus = async () => status;
    await f.adopt();
    return (await f.runs())[0];
  };

  // Case 1: the runtime the turn began in was replaced, the turn is older than the grace window, the live session is idle.
  const settled = await meet(orphanedEvents, { startup: "start-2", status: "idle" });
  assert.equal(settled.status, "failed");
  assert.equal(settled.errorCode, "runtime_stopped");
  assert.equal(settled.finishedAt, new Date(oldToolMs).toISOString());

  // Case 2: idle and silent alone prove nothing — the same runtime, an attended question may be waiting for its answer.
  assert.equal((await meet(orphanedEvents, { startup: "start-1", status: "idle" })).status, "running");

  // Case 3: a live busy turn without turn/end stays running even if its runtime was replaced and it is older than the grace window.
  assert.equal((await meet(orphanedEvents, { startup: "start-2", status: "busy" })).status, "running");

  // Case 4: a brand-new turn inside the 60 s grace window stays running even if the status momentarily reads idle.
  const freshTurnMs = nowMs - 10_000;
  const freshEvents = orphanedEvents.map((event) => ({ ...event, time: freshTurnMs }));
  assert.equal((await meet(freshEvents, { startup: "start-2", status: "idle" })).status, "running");
});
