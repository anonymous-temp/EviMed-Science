// What a distillation is shown of a run, and what it may keep of what it was shown (2026-10-23).
//
// The input used to be `slice(-limit)` of the stored transcript — for a delegating run the last child's submit, repair and summary — and the
// seventy methods learnt from it were all about the platform's own bookkeeping. These are the cases the rectification names: the first request and
// the intervention survive however long the run was, the platform's choreography is gone before any model sees the run, a routine carries digests,
// the related methods are the nearest by meaning, and a method rests only on quotations that are in what the model was shown.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { METHOD_SKILL_SCHEMA, SOCKET_TOOL_NAME_LIST } from "@evimed/domain";

import { researchGoalPrompt } from "../src/researchGoal.mjs";
import { LEARNING_PROJECT_ID } from "../src/internalProjects.mjs";
import {
  MethodDistillationRuns, buildDistillationInput, evidenceCorpus, lessonQueryText, reactionCorpus, reactionsOf, unionEvidence, verifiedEvidence,
} from "../src/methodDistillationRuns.mjs";
import { TRANSCRIPT_DIR_NAME, transcriptPath } from "../src/runTranscripts.mjs";

const ROOT = "ses_root";
const CHILD = "ses_child";

test('distillation excerpts exclude other root turns even when the saved raw history contains them', () => {
  const saved = { header: { runId: 'current', completeness: 'complete', sessions: [{ sessionId: ROOT, parentSessionId: null, seedEndSeq: -1 }] }, messages: [
    { sessionId: ROOT, role: 'user', source: 'user', sourceRequestId: 'old', seq: 1, turnStartSeq: 0, parts: [{ type: 'text', text: 'Previous private task' }] },
    { sessionId: ROOT, role: 'assistant', seq: 2, turnStartSeq: 0, parts: [{ type: 'text', text: 'Previous answer must not teach this run' }] },
    { sessionId: ROOT, role: 'user', source: 'user', sourceRequestId: 'now', seq: 11, turnStartSeq: 10, parts: [{ type: 'text', text: 'Summarize this new task' }] },
    { sessionId: ROOT, role: 'assistant', seq: 12, turnStartSeq: 10, parts: [{ type: 'text', text: 'Current answer' }] },
  ] };
  const input = buildDistillationInput({ run: { id: 'current', sessionId: ROOT, kernelRequestIds: ['now'] }, trigger: 'edit_diff', transcript: saved });
  assert.ok(!JSON.stringify(input).includes('Previous'));
  assert.ok(JSON.stringify(input.transcriptExcerpts).includes('Current answer'));
  const legacy = buildDistillationInput({ run: { id: 'legacy', sessionId: ROOT }, trigger: 'edit_diff', transcript: saved });
  assert.deepEqual(legacy.transcriptExcerpts, []);
  assert.equal(saved.messages.length, 4);
});

/** @param {number} seq @param {string} text @param {Record<string, any>} [extra] */
const user = (seq, text, extra = {}) => ({ sessionId: ROOT, role: "user", source: "user", seq, turn: 1, turnStartSeq: 1, sourceRequestId: "req_1", parts: [{ type: "text", text }], ...extra });
/** @param {number} seq @param {string} text @param {string} [sessionId] */
const said = (seq, text, sessionId = ROOT) => ({ sessionId, role: "assistant", source: "user", seq, turn: 1, turnStartSeq: 1, parts: [{ type: "text", text }] });
/** @param {number} seq @param {string} tool @param {string} [sessionId] */
const call = (seq, tool, sessionId = ROOT) => ({ sessionId, role: "assistant", source: "user", seq, turn: 1, turnStartSeq: 1,
  parts: [{ type: "tool", tool, callId: `c${seq}`, status: "completed", input: {}, output: "ok" }] });

/** A delegated run's stored shape: the root's lines, then the child's, the work in the middle, the platform's submit and repair at the end. */
function delegatedRun() {
  const messages = [
    user(2, "帮我把本周随访数据整理成周报，按科室分三节，每节三行"),
    call(3, "evimed_plan"),
    call(4, "evimed_delegate"),
    said(5, "已委派。"),
    user(6, "每节不要超过三行，数字都带单位", { sourceRequestId: "req_2" }),
    call(7, "evimed_await"),
    said(8, "完成。"),
  ];
  // The child's side: a long stretch of work, then the platform's own checks.
  for (let seq = 10; seq < 130; seq += 1) messages.push(seq % 3 ? call(seq, "read", CHILD) : said(seq, `整理第 ${seq} 条记录`, CHILD));
  messages.push(call(130, "evimed_submit_deliverable", CHILD), call(131, "evimed_package_check", CHILD), call(132, "evimed_revise_deliverable", CHILD),
    call(133, "evimed_render_report", CHILD), call(134, "present", CHILD), said(135, "已提交，锚点与回执已更新。", CHILD));
  return {
    transcript: { header: { completeness: "complete", runChildSessionIds: [CHILD], sessions: [{ sessionId: ROOT, parentSessionId: null, seedEndSeq: -1 }, { sessionId: CHILD, parentSessionId: ROOT, seedEndSeq: -1, runTurnOwnership: { schema: "child-run-turns/1", runId: "run_1", turnStartSeqs: [1] } }] }, messages },
    run: { id: "run_1", sessionId: ROOT, kernelRequestIds: ["req_1"], status: "succeeded", effectiveAgentId: "clinical-evidence-synthesis", artifacts: ["report/weekly.md"] },
  };
}

test("the first request and the intervention survive a long delegated run, and no choreography tool name reaches the model", () => {
  const { transcript, run } = delegatedRun();
  const input = buildDistillationInput({ run, trigger: "correction", transcript });
  assert.equal(input.trajectory.requests[0].text, "帮我把本周随访数据整理成周报，按科室分三节，每节三行", "the opening request, which a tail window loses first");
  assert.deepEqual(input.trajectory.interventions.map((entry) => [entry.kind, entry.seq, entry.text]), [["steer", 6, "每节不要超过三行，数字都带单位"]]);
  assert.deepEqual(input.trajectory.tools, ["read"], "the work's tools, in order, without the platform's");
  assert.deepEqual(input.trajectory.outcome, { status: "succeeded", repaired: false });
  assert.deepEqual(input.corrections.map((entry) => entry.text), ["每节不要超过三行，数字都带单位"]);

  // An excerpt anchored on the steer, twelve messages either side, in the root session — not the child's tail.
  assert.equal(input.transcriptExcerpts.length, 1);
  const [excerpt] = input.transcriptExcerpts;
  assert.equal(excerpt.sessionId, ROOT);
  assert.deepEqual(excerpt.anchor, { kind: "intervention", seq: 6 });
  assert.ok(excerpt.seqRange[0] <= 6 && excerpt.seqRange[1] >= 6 && excerpt.seqRange[1] <= 18);
  assert.ok(excerpt.messages.every((message) => message.sessionId === ROOT));

  const text = JSON.stringify(input);
  for (const name of [...SOCKET_TOOL_NAME_LIST, "present"]) assert.ok(!text.includes(`"${name}"`), `${name} is not in what the model reads`);
  assert.ok(!text.includes("锚点与回执"), "the closing summary of the platform's submit is not in it either");
});

test("REVIEWFIX 9 the excerpts of a research goal's run show the person's sentence, without the gesture that started it, and no other run's message is touched", () => {
  const goal = "评估心衰队列的再入院风险";
  const messages = [user(2, researchGoalPrompt(goal)), said(3, "我先看已有资料。"), user(4, "只看近五年的", { sourceRequestId: "req_2" }), said(5, "好的。")];
  const transcript = { header: { completeness: "complete", sessions: [{ sessionId: ROOT, parentSessionId: null, seedEndSeq: -1 }] }, messages };
  const started = { id: "run_g", sessionId: ROOT, kernelRequestIds: ["req_1"], status: "succeeded", effectiveRouteReason: "research-goal" };
  const input = buildDistillationInput({ run: started, trigger: "correction", transcript });
  const shown = input.transcriptExcerpts.flatMap((excerpt) => excerpt.messages).filter((message) => message.role === "user").map((message) => message.parts[0].text);
  assert.deepEqual(shown, [goal, "只看近五年的"], "the person's sentence and their correction");
  assert.ok(!JSON.stringify(input.transcriptExcerpts).includes("/loopx"), "the gesture is nowhere in what the model reads of the excerpts");
  assert.equal(JSON.stringify(input.corrections).includes("/loopx"), false);
  assert.ok(![...evidenceCorpus(input).values()].some((text) => text.includes("/loopx")), "and the quotations the model may give are held against the same text");
  // the transcript the caller holds is not edited
  assert.equal(messages[0].parts[0].text, researchGoalPrompt(goal));
  // a person who types /loopx into a conversation of their own said it
  const own = buildDistillationInput({ run: { ...started, effectiveRouteReason: "choice:answer" }, trigger: "correction", transcript });
  assert.ok(JSON.stringify(own.transcriptExcerpts).includes(researchGoalPrompt(goal)));
});

test("a trigger that points at an edit still reads a tail, without the choreography in it", () => {
  const { transcript, run } = delegatedRun();
  const input = buildDistillationInput({ run, trigger: "edit_diff", transcript });
  assert.ok(input.transcriptExcerpts.length >= 1);
  assert.ok(input.transcriptExcerpts.every((excerpt) => excerpt.anchor.kind === "tail"));
  const text = JSON.stringify(input.transcriptExcerpts);
  for (const name of SOCKET_TOOL_NAME_LIST) assert.ok(!text.includes(`"${name}"`), name);
});

test("a follow-up and a corrected result are interventions with no place in the run, read through the closing window", () => {
  const { transcript, run } = delegatedRun();
  const feedback = [
    { id: "fe_1", trigger: "learning-evidence", detail: { evidence: "follow-up", verdict: "correction", rule: "周报每节只写三行", quote: "不对，每节只要三行" } },
    { id: "fe_2", trigger: "result-corrected", detail: { instruction: "把第二节删掉" } },
  ];
  assert.deepEqual(reactionsOf(feedback).map((entry) => [entry.kind, entry.text, entry.rule ?? null]), [
    ["follow-up", "不对，每节只要三行", "周报每节只写三行"], ["result-corrected", "把第二节删掉", null],
  ]);
  const input = buildDistillationInput({ run: { ...run, kernelRequestIds: ["req_1", "req_2"] }, trigger: "correction", transcript, feedback });
  assert.deepEqual(input.trajectory.interventions.map((entry) => [entry.kind, entry.seq]), [["steer", 6], ["follow-up", null], ["result-corrected", null]]);
  assert.deepEqual(input.transcriptExcerpts.map((excerpt) => excerpt.anchor.kind), ["intervention", "closing"]);
  assert.equal(input.signal, "researcher");
});

test("a routine carries each member's digest and no raw lines, and a lesson with nothing to anchor on reads none", () => {
  const { transcript, run } = delegatedRun();
  const peer = { runId: "run_0", transcript: { ...transcript, header: { completeness: "complete", sessions: transcript.header.sessions.map(row => ({ ...row, ...(row.runTurnOwnership ? { runTurnOwnership: { ...row.runTurnOwnership, runId: "run_0" } } : {}) })), runChildSessionIds: [CHILD] } }, run: { ...run, id: "run_0", kernelRequestIds: ["req_1"] },
    shapes: { "report/weekly.md": { format: "md", labels: ["Summary", "Findings"] } } };
  const input = buildDistillationInput({ run, trigger: "routine", transcript, peerRuns: [peer] });
  assert.deepEqual(input.transcriptExcerpts, []);
  assert.equal(input.peerRuns[0].trajectory.requests[0].text, "帮我把本周随访数据整理成周报，按科室分三节，每节三行");
  assert.deepEqual(input.peerRuns[0].trajectory.artifacts[0].shape?.labels, ["summary", "findings"]);
  assert.deepEqual(input.peerRuns[0].trajectory.tools, ["read"]);
  assert.equal(input.scope, "clinical-evidence-synthesis");
  assert.equal(buildDistillationInput({ run: { ...run, effectiveAgentId: "open-domain-answer" }, trigger: "routine", transcript }).scope, "conversation");
});

test("a stored quotation must be in what the distillation was shown, from the run it names, between 8 and 600 characters, at most twenty, once each", () => {
  const { transcript, run } = delegatedRun();
  const input = buildDistillationInput({ run, trigger: "correction", transcript });
  const corpus = evidenceCorpus(input);
  const entry = (quote, runId = "run_1", seqRange = [6, 6]) => ({ runId, seqRange, quote });
  const { kept, dropped } = verifiedEvidence([
    entry("每节不要超过三行，数字都带单位"),
    entry("每节不要超过   三行，数字都带单位"),
    entry("每节只要两行，数字不用单位"),
    entry("帮我把本周随访数据整理成周报"),
    entry("每节不要超过三行", "run_other"),
    entry("三行"),
    entry("每节不要超过三行，数字都带单位", "run_1", [6]),
    entry("x".repeat(601)),
  ], corpus);
  assert.deepEqual(kept.map((item) => item.quote), ["每节不要超过三行，数字都带单位", "帮我把本周随访数据整理成周报"]);
  assert.equal(dropped, 6, "a paraphrase, another run's text, a quotation too short or long and one with no span are dropped, never repaired");
  const many = Array.from({ length: 30 }, (_, index) => `第 ${index} 次整理周报时的做法说明`);
  const big = new Map([["run_1", many.join("\n")]]);
  assert.equal(verifiedEvidence(many.map((quote) => entry(quote)), big).kept.length, 20);
  assert.deepEqual(unionEvidence([{ runId: "a", seqRange: [1, 2], quote: "第一条引用的内容" }], [{ runId: "b", seqRange: [3, 4], quote: "第一条引用的内容" }, "第二条引用的内容"]).length, 2);
  assert.equal(unionEvidence(many.map((quote) => ({ quote })), [{ quote: "最新的一条引用内容" }]).at(-1).quote, "最新的一条引用内容", "past twenty the oldest give way");
});

test("a quotation of two characters is evidence when it is the researcher's own reaction, and is not when it is only in some text: 「太长了」 is a person saying so, 「周报」 is a word in a request", () => {
  const { transcript, run } = delegatedRun();
  const feedback = [
    { id: "fe_1", trigger: "learning-evidence", detail: { evidence: "follow-up", verdict: "correction", rule: "回答写得更短", quote: "太长了" } },
    { id: "fe_2", trigger: "learning-evidence", detail: { evidence: "steer", verdict: "correction", rule: "写得更短", quote: "短点" } },
    { id: "fe_3", trigger: "result-corrected", detail: { instruction: "删掉第二节" } },
  ];
  const input = buildDistillationInput({ run, trigger: "correction", transcript, feedback });
  const corpus = evidenceCorpus(input);
  const reactions = reactionCorpus(input);
  assert.ok(reactions.get("run_1")?.includes("太长了") && reactions.get("run_1")?.includes("短点") && reactions.get("run_1")?.includes("删掉第二节"), "what the person said of the run, by their own words");
  assert.ok(!reactions.get("run_1")?.some((text) => text.includes("回答写得更短")), "the judge's rule is not the person's words");
  const entry = (quote, runId = "run_1") => ({ runId, seqRange: [6, 6], quote });
  const { kept, dropped } = verifiedEvidence([entry("太长了"), entry("短点"), entry("周报"), entry("回答写得更短"), entry("太长了", "run_other"), entry("短")], corpus, reactions);
  assert.deepEqual(kept.map((item) => item.quote), ["太长了", "短点"]);
  assert.equal(dropped, 4, "a short quotation of a request, of the judge's rule, of another run's words, and one character are dropped, never repaired");
  // Without the reactions a short quotation proves nothing; eight characters or more are checked against everything shown, as before.
  assert.deepEqual(verifiedEvidence([entry("太长了"), entry("帮我把本周随访数据整理成周报")], corpus).kept.map((item) => item.quote), ["帮我把本周随访数据整理成周报"]);
  // A method keeps them: a union holds short quotations once, and the newest of twenty stay.
  assert.deepEqual(unionEvidence([{ runId: "a", seqRange: [1, 2], quote: "太长了" }], [{ runId: "b", seqRange: [3, 4], quote: "太长了" }, { quote: "短点" }]).map((item) => item.quote), ["太长了", "短点"]);
});

// ---------------------------------------------------------------------------------------------------- applyCandidate

const BODY = ["## Purpose", "P.", "", "## When to Use", "W.", "", "## Inputs", "I.", "", "## Workflow", "1. Do.", "", "## Verification", "- Checked.", "",
  "## Constraints", "- Never.", "", "## Output", "O."].join("\n");
const SKILL = ["---", 'name: "weekly-report-three-lines"', 'description: "Writes the weekly report with three lines a section when the researcher asks for a weekly report."',
  'whenToUse: "When a weekly report is asked for."', "metadata:", '  role: "functional"', '  applies_when: "A weekly report is asked for."', '  not_when: "Another report."',
  '  derived_from: "run:run_1"', `  evimed_schema: "${METHOD_SKILL_SCHEMA}"`, "---", "", BODY, ""].join("\n");

/** A learning service holding methods by id, recording what it is asked to write. @param {Record<string, any>} [held] */
function ledger(held = {}) {
  /** @type {any[]} */ const created = [];
  /** @type {any[]} */ const amended = [];
  return {
    created, amended,
    async createCandidate(userId, input) { created.push({ userId, ...input }); return { id: "method:learned:weekly-report-three-lines", revision: 1 }; },
    async amendMethod(userId, methodId, input) { amended.push({ userId, methodId, ...input }); return { id: methodId, revision: 5 }; },
    async getMethod(_userId, methodId) {
      if (!held[methodId]) throw Object.assign(new Error("not found"), { code: "method_not_found" });
      return { id: methodId, revision: 3, ...held[methodId] };
    },
  };
}
const distillationOver = (learning) => new MethodDistillationRuns({
  learning, dispatch: async () => { throw new Error("no dispatch"); }, readResult: async () => { throw new Error("no result"); },
  jobs: { enqueue: async () => ({ id: "job" }) },
});
const job = { id: "job_9", userId: "u1", projectId: "p1", payload: { feedbackEventIds: ["fe_1"], trigger: "correction" } };

test("a created method stores the quotations that are in the input, the scope it was learnt in, and nothing a model only claimed", async () => {
  const { transcript, run } = delegatedRun();
  const input = buildDistillationInput({ run, trigger: "correction", transcript });
  const learning = ledger();
  const counted = [];
  const distillation = new MethodDistillationRuns({
    learning, dispatch: async () => { throw new Error("no dispatch"); }, readResult: async () => { throw new Error("no result"); }, jobs: { enqueue: async () => ({ id: "job" }) },
    onEvidence: (counts) => counted.push(counts),
  });
  await distillation.applyCandidate(job, run, { skill: SKILL, candidate: { operation: "create", evidence: [
    { runId: "run_1", seqRange: [6, 6], quote: "每节不要超过三行，数字都带单位" },
    { runId: "run_1", seqRange: [6, 6], quote: "用户说过以后都用英文写" },
  ] } }, { signal: "researcher", evidence: evidenceCorpus(input) });
  assert.deepEqual(learning.created[0].provenance.evidence, [{ runId: "run_1", seqRange: [6, 6], quote: "每节不要超过三行，数字都带单位" }]);
  assert.equal(learning.created[0].provenance.scope, "clinical-evidence-synthesis");
  assert.deepEqual(counted, [{ kept: 1, dropped: 1 }]);

  // Applied with no corpus (nothing says what the model was shown), none are stored.
  const bare = ledger();
  await distillationOver(bare).applyCandidate(job, run, { skill: SKILL, candidate: { operation: "create", evidence: [{ runId: "run_1", seqRange: [6, 6], quote: "每节不要超过三行，数字都带单位" }] } });
  assert.equal(bare.created[0].provenance.evidence, undefined);
  // The ordinary conversation's scope.
  const talk = ledger();
  await distillationOver(talk).applyCandidate(job, { id: "run_2", effectiveAgentId: "open-domain-answer" }, { skill: SKILL, candidate: { operation: "create" } }, { signal: "run" });
  assert.equal(talk.created[0].provenance.scope, "conversation");
});

test("a created method stores a researcher's two-character reaction as evidence when it is handed the reactions it was shown", async () => {
  const { transcript, run } = delegatedRun();
  const feedback = [{ id: "fe_1", trigger: "learning-evidence", detail: { evidence: "follow-up", verdict: "correction", rule: "回答写得更短", quote: "太长了" } }];
  const input = buildDistillationInput({ run, trigger: "correction", transcript, feedback });
  const learning = ledger();
  const candidate = { operation: "create", evidence: [{ runId: "run_1", seqRange: [6, 6], quote: "太长了" }, { runId: "run_1", seqRange: [6, 6], quote: "周报" }] };
  await distillationOver(learning).applyCandidate(job, run, { skill: SKILL, candidate }, { signal: "researcher", evidence: evidenceCorpus(input), reactions: reactionCorpus(input) });
  assert.deepEqual(learning.created[0].provenance.evidence, [{ runId: "run_1", seqRange: [6, 6], quote: "太长了" }]);
  const without = ledger();
  await distillationOver(without).applyCandidate(job, run, { skill: SKILL, candidate }, { signal: "researcher", evidence: evidenceCorpus(input) });
  assert.equal(without.created[0].provenance.evidence, undefined, "no reactions, no short quotation");
});

test("an amendment keeps the quotations the method stood on and its scope; a lesson from another scope widens it to none, and never narrows one that had none", async () => {
  const id = "method:learned:weekly-report-three-lines";
  const corpus = new Map([["run_1", "新的一条引用 每节只要三行 在这里"]]);
  const quote = "新的一条引用 每节只要三行 在这里";
  const held = (provenance) => ({ [id]: { payload: { dependencies: [], contentDigest: "sha256:old", status: "approved", provenance } } });
  const lesson = { skill: SKILL, candidate: { operation: "amend", targetMethodId: id, evidence: [{ runId: "run_1", seqRange: [1, 2], quote }] } };

  const same = ledger(held({ scope: "clinical-evidence-synthesis", evidence: [{ runId: "run_0", seqRange: [4, 5], quote: "先前的一条引用内容" }] }));
  await distillationOver(same).applyCandidate(job, { id: "run_1", effectiveAgentId: "clinical-evidence-synthesis" }, lesson, { signal: "researcher", evidence: corpus });
  assert.deepEqual(same.amended[0].provenance.evidence.map((entry) => entry.quote), ["先前的一条引用内容", quote]);
  assert.equal(same.amended[0].provenance.scope, "clinical-evidence-synthesis");

  const wider = ledger(held({ scope: "clinical-evidence-synthesis" }));
  await distillationOver(wider).applyCandidate(job, { id: "run_1", effectiveAgentId: "open-domain-answer" }, lesson, { signal: "researcher", evidence: corpus });
  assert.equal(wider.amended[0].provenance.scope, undefined, "evidence from two scopes is evidence for both");

  const unscoped = ledger(held({}));
  await distillationOver(unscoped).applyCandidate(job, { id: "run_1", effectiveAgentId: "clinical-evidence-synthesis" }, lesson, { signal: "researcher", evidence: corpus });
  assert.equal(unscoped.amended[0].provenance.scope, undefined, "a method learnt before scopes existed is not narrowed by one lesson");
});

test("a merge folds the methods it names through the builder's pending-retirement path, read from the ledger and never from the candidate's word", async () => {
  const target = "method:learned:weekly-report-three-lines";
  const folded = "method:learned:weekly-report-short";
  const retired = "method:learned:weekly-report-old";
  const learning = ledger({
    [target]: { payload: { dependencies: [], contentDigest: "sha256:t", status: "approved", provenance: { scope: "conversation", evidence: [{ runId: "r0", seqRange: [1, 2], quote: "目标方法的引用内容" }] } } },
    [folded]: { payload: { dependencies: [], contentDigest: "sha256:f", status: "approved", provenance: { scope: "conversation", evidence: [{ runId: "r0", seqRange: [3, 4], quote: "被并入方法的引用内容" }] } } },
    [retired]: { payload: { dependencies: [], contentDigest: "sha256:r", status: "retired", provenance: {} } },
  });
  const outcome = await distillationOver(learning).applyCandidate(job, { id: "run_1", effectiveAgentId: "open-domain-answer" }, {
    skill: SKILL, candidate: { operation: "merge", targetMethodId: target, mergedMethodIds: [target, folded, retired, "method:learned:made-up"] },
  }, { signal: "researcher", evidence: new Map() });
  assert.deepEqual([outcome.operation, outcome.methodId], ["merge", target]);
  const { provenance } = learning.amended[0];
  assert.deepEqual(provenance.pendingRetirements, [{ methodId: folded, baseDigest: "sha256:f", assignment: "distill:run_1" }], "a retired method and an invented one are not folded");
  assert.deepEqual(provenance.mergedFrom, [{ methodId: folded, digest: "sha256:f" }]);
  assert.equal(provenance.consolidatedBy, "consolidate:distill:job_9", "the builder's pass retires the folded one once the merged method has cleared the harm test");
  assert.equal(provenance.scope, "conversation");
  assert.deepEqual(provenance.evidence.map((entry) => entry.quote), ["目标方法的引用内容", "被并入方法的引用内容"]);
  assert.equal(provenance.runId, "run_1", "still a method a run taught, so it is never read as an unproven merge");
});

// ---------------------------------------------------------------------------------------------------- execute

/** A project directory holding one run's stored transcript and a file it left. @param {string} root */
async function projectWith(root) {
  const rootDir = path.join(root, "p");
  const project = { id: "p", userId: "u1", rootDir, metaDir: path.join(rootDir, ".openscience"), workspaceDir: path.join(rootDir, "workspace") };
  await mkdir(path.join(project.metaDir, TRANSCRIPT_DIR_NAME), { recursive: true });
  await mkdir(path.join(project.workspaceDir, "report"), { recursive: true });
  await writeFile(path.join(project.workspaceDir, "report/weekly.md"), "# 周报\n## 总览\n## 下周计划\n");
  const { transcript, run } = delegatedRun();
  const header = { schemaVersion: 1, runId: run.id, capturedAt: "2026-10-23T00:00:00.000Z", completeness: "complete", runChildSessionIds: [CHILD], sessions: transcript.header.sessions, missing: [] };
  await writeFile(transcriptPath(project, run.id), `${[JSON.stringify(header), ...transcript.messages.map((message) => JSON.stringify(message))].join("\n")}\n`);
  return { project, run };
}

const method = (id, name, description) => ({ id, payload: { status: "approved", contentDigest: `sha256:${name}`, frontmatter: { name, description, whenToUse: description }, body: `body of ${name}` } });

test("the related methods are the nearest to what the lesson is about, the files are read for their shape, and a similarity that fails leaves the most recent", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-distill-input-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { project, run } = await projectWith(root);
  const library = Array.from({ length: 12 }, (_, index) => method(`method:learned:m${index}`, `m${index}`, `method number ${index}`));
  /** @type {any[]} */ const dispatched = [];
  /** @type {string[]} */ const queries = [];
  const similarity = { nearest: async (query, methods, options) => { queries.push(query); return [methods[9], methods[3], methods[7]].map((found, score) => ({ method: found, score: 1 - score / 10 })).slice(0, options.limit); } };
  const make = (extra) => new MethodDistillationRuns({
    learning: { async listMethods() { return { items: library }; } },
    dispatch: async (request) => { dispatched.push(request); return { runId: "lr_1", sessionId: "ls_1", dispatchId: request.dispatchId }; },
    readResult: async () => ({ status: "running" }),
    ...extra,
  });
  const lesson = { userId: "u1", projectId: "p", payload: { runId: run.id, trigger: "correction", steeredCorrections: 1 } };

  await make({ similarity }).execute({ project, run, job: lesson });
  assert.deepEqual(dispatched[0].input.relatedMethods.map((entry) => entry.id), ["method:learned:m9", "method:learned:m3", "method:learned:m7"]);
  assert.ok(queries[0].includes("每节不要超过三行，数字都带单位") && queries[0].includes("帮我把本周随访数据整理成周报"), "what the person said and first asked");
  assert.ok(queries[0].includes("总览") && queries[0].includes("md"), "and the shape of what was left");
  assert.deepEqual(dispatched[0].input.trajectory.artifacts[0].shape?.labels, ["周报", "总览", "下周计划"], "the digest says what kind of thing the run left");
  assert.equal(dispatched[0].input.extractorVersion, "10");

  await make({ similarity: { nearest: async () => { throw new Error("embedder down"); } } }).execute({ project, run, job: lesson });
  assert.deepEqual(dispatched[1].input.relatedMethods.map((entry) => entry.id), library.slice(0, 8).map((entry) => entry.id), "the most recently written, as before");
  await make({}).execute({ project, run, job: lesson });
  assert.equal(dispatched[2].input.relatedMethods.length, 8);
  assert.equal(lessonQueryText({ run: { id: "x" }, trigger: "correction", transcript: null, shapes: null }), "", "nothing to be near, nothing to rank by");
});

test("with the official tier in the loop, official methods join the related methods read-only, and a proposal to change one changes nothing", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-distill-official-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { project, run } = await projectWith(root);
  const library = [method("method:learned:m0", "m0", "method number 0")];
  const official = { key: "official:daily:weekly", packId: "daily", methodId: "weekly", name: "official-daily-weekly", description: "周报", whenToUse: "写周报时",
    scope: ["conversation"], body: "没给的栏留空。", sha: "f".repeat(64), entryId: "fact-1", capsuleId: "official-copy:daily" };
  /** @type {any[]} */ const dispatched = [];
  const make = (/** @type {any} */ extra) => new MethodDistillationRuns({
    learning: { async listMethods() { return { items: library }; } },
    dispatch: async (request) => { dispatched.push(request); return { runId: "lr_1", sessionId: "ls_1", dispatchId: request.dispatchId }; },
    readResult: async () => ({ status: "running" }),
    ...extra,
  });
  const lesson = { userId: "u1", projectId: "p", payload: { runId: run.id, trigger: "correction", steeredCorrections: 1 } };
  await make({}).execute({ project, run, job: lesson });
  assert.deepEqual(dispatched[0].input.relatedMethods.map((/** @type {any} */ entry) => entry.id), ["method:learned:m0"], "off: the person's library only");
  assert.doesNotMatch(dispatched[0].question, /readOnly/);
  await make({ officialMethods: async () => [official] }).execute({ project, run, job: lesson });
  const related = dispatched[1].input.relatedMethods;
  assert.deepEqual(related.map((/** @type {any} */ entry) => entry.id), ["method:learned:m0", "official:daily:weekly"]);
  assert.deepEqual({ ...related[1], frontmatter: undefined, body: undefined },
    { id: "official:daily:weekly", digest: `sha256:${"f".repeat(64)}`, status: "approved", official: true, readOnly: true, frontmatter: undefined, body: undefined });
  assert.equal(related[0].official, undefined, "the person's own method is not marked");
  assert.match(dispatched[1].question, /readOnly is the platform's own/);

  // A proposal aimed at an official method is no change while the switch is on; with it off the target is simply not one of the person's.
  const on = new MethodDistillationRuns({ learning: ledger(), dispatch: async () => { throw new Error("no dispatch"); }, readResult: async () => { throw new Error("no result"); },
    jobs: { enqueue: async () => ({ id: "job" }) }, officialMethods: async () => [official] });
  const amendOfficial = { skill: SKILL, candidate: { operation: "amend", targetMethodId: "official:daily:weekly" } };
  assert.deepEqual(await on.applyCandidate(job, { id: "run_1" }, amendOfficial, { signal: "researcher" }),
    { operation: "no_change", methodId: undefined, skipped: "official_read_only" });
  await assert.rejects(distillationOver(ledger()).applyCandidate(job, { id: "run_1" }, amendOfficial, { signal: "researcher" }), (error) => /** @type {any} */ (error).status === 409);
});

test("a routine's peer is digested from its own ledger record, and the lesson's own project is never asked for", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-distill-peers-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { project, run } = await projectWith(root);
  const peerRun = { ...run, id: "run_0", outputFiles: ["report/weekly.md"], artifacts: [] };
  const originalLines = (await (await import("node:fs/promises")).readFile(transcriptPath(project, run.id), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  originalLines[0].runId = 'run_0';
  for (const session of originalLines[0].sessions) if (session.runTurnOwnership) session.runTurnOwnership.runId = 'run_0';
  await writeFile(transcriptPath(project, "run_0"), originalLines.map(row => JSON.stringify(row)).join('\n') + '\n');
  /** @type {any[]} */ const dispatched = [];
  const asked = [];
  const distillation = new MethodDistillationRuns({
    learning: { async listMethods() { return { items: [] }; } },
    dispatch: async (request) => { dispatched.push(request); return { runId: "lr_1", sessionId: "ls_1", dispatchId: request.dispatchId }; },
    readResult: async () => ({ status: "running" }),
    resolveRun: async (resolved, runId) => { asked.push([resolved.id, runId]); return runId === "run_0" ? peerRun : null; },
  });
  await distillation.execute({ project, run, job: { userId: "u1", projectId: "p", payload: { runId: run.id, trigger: "routine", scope: "clinical-evidence-synthesis",
    peers: [{ runId: "run_0", projectId: "p" }, { runId: "run_missing", projectId: LEARNING_PROJECT_ID }] } } });
  assert.deepEqual(asked, [["p", "run_0"]], "an internal project is never resolved, whatever the payload says");
  const [first, second] = dispatched[0].input.peerRuns;
  assert.equal(first.trajectory.requests[0].text, "帮我把本周随访数据整理成周报，按科室分三节，每节三行");
  assert.deepEqual(first.trajectory.artifacts.map((artifact) => [artifact.path, artifact.shape?.labels]), [["report/weekly.md", ["周报", "总览", "下周计划"]]]);
  assert.equal(second.trajectory, null);
});

test("the tool order the distillation is shown is the run's executed trace when it has one, and the peer's is its own", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-distill-traces-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { project, run } = await projectWith(root);
  const { persistToolTraces } = await import("../src/toolExecutionEdges.mjs");
  const completed = (/** @type {string} */ tool, /** @type {number} */ turn) => ({ role: "tool", turn, turnStartSeq: 1, seq: turn + 3, parts: [{ type: "tool", tool, status: "completed", input: {}, output: "ok" }] });
  await persistToolTraces({ project, run, sessions: [{ sessionId: ROOT, capability: null, transcript: { messages: [user(2, "Current analysis"), completed("web_search", 0), completed("evimed_plan", 0), completed("bash", 1)] } }] });
  // A peer with its own transcript and no trace of its own: the transcript's calls, as before.
  const originalLines = (await (await import("node:fs/promises")).readFile(transcriptPath(project, run.id), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  originalLines[0].runId = 'run_0';
  for (const session of originalLines[0].sessions) if (session.runTurnOwnership) session.runTurnOwnership.runId = 'run_0';
  await writeFile(transcriptPath(project, "run_0"), originalLines.map(row => JSON.stringify(row)).join('\n') + '\n');
  /** @type {any[]} */ const dispatched = [];
  const distillation = new MethodDistillationRuns({
    learning: { async listMethods() { return { items: [] }; } },
    dispatch: async (request) => { dispatched.push(request); return { runId: "lr_1", sessionId: "ls_1", dispatchId: request.dispatchId }; },
    readResult: async () => ({ status: "running" }),
    resolveRun: async (_resolved, runId) => ({ ...run, id: runId }),
  });
  await distillation.execute({ project, run, job: { userId: "u1", projectId: "p", payload: { runId: run.id, trigger: "routine", scope: "clinical-evidence-synthesis", peers: [{ runId: "run_0", projectId: "p" }] } } });
  assert.deepEqual(dispatched[0].input.trajectory.tools, ["web_search", "bash"], "what completed, the platform's own calls out");
  assert.deepEqual(dispatched[0].input.peerRuns[0].trajectory.tools, ["read"], "a run with no trace reads the transcript's own calls");
});

test("a script lesson is shown the program that recurred, with how often and the sources of its occurrences; no other lesson carries one", async (t) => {
  const { transcript, run } = delegatedRun();
  const scripts = { hash: "a".repeat(32), runs: 3, conversations: 2, exemplars: [{ runId: "run_1", at: "2026-10-25T00:00:00.000Z", source: "print(1)" }, { runId: "run_2", source: "x".repeat(20_000) }] };
  const plain = { header: { completeness: "complete", sessions: [{ sessionId: ROOT, parentSessionId: null, seedEndSeq: -1 }] }, messages: [user(2, "把本周的导出清理一下")] };
  const input = buildDistillationInput({ run, trigger: "script", transcript: plain, scripts });
  assert.equal(input.trigger, "script");
  assert.equal(input.signal, "run", "nobody corrected a program that recurred");
  assert.deepEqual([input.scripts.hash, input.scripts.runs, input.scripts.conversations], ["a".repeat(32), 3, 2]);
  assert.equal(input.scripts.exemplars[0].source, "print(1)");
  assert.equal(input.scripts.exemplars[1].source.length, 16_000, "bounded like every other text the distillation reads");
  assert.deepEqual(input.transcriptExcerpts, [], "no intervention to anchor on");
  assert.equal(Object.hasOwn(buildDistillationInput({ run, trigger: "routine", transcript, scripts }), "scripts"), false, "only a script lesson carries the program");
  assert.equal(Object.hasOwn(buildDistillationInput({ run, trigger: "correction", transcript }), "scripts"), false);

  // Through execute: the sources are read from the account's occurrences, and a lesson whose occurrences are gone is not retried.
  const root = await mkdtemp(path.join(tmpdir(), "evimed-distill-script-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { project, run: stored } = await projectWith(root);
  /** @type {any[]} */ const dispatched = [];
  const make = (/** @type {any[]} */ exemplars) => new MethodDistillationRuns({
    learning: { async listMethods() { return { items: [] }; } },
    scriptUses: { lesson: async () => ({ runs: 3, conversations: 2, exemplars }) },
    dispatch: async (request) => { dispatched.push(request); return { runId: "lr_1", sessionId: "ls_1", dispatchId: request.dispatchId }; },
    readResult: async () => ({ status: "running" }),
  });
  const payload = { runId: stored.id, trigger: "script", scriptEvidenceGeneration: "scoped-v1", scope: "conversation", scriptHash: "a".repeat(32), runs: 3, conversations: 2, dispatchKey: "a".repeat(32) };
  await make(scripts.exemplars).execute({ project, run: stored, job: { userId: "u1", projectId: "p", payload } });
  assert.equal(dispatched[0].input.scripts.exemplars.length, 2);
  assert.match(dispatched[0].question, /Distil at most one reusable method/);
  await assert.rejects(() => make([]).execute({ project, run: stored, job: { userId: "u1", projectId: "p", payload } }), { code: "distillation_run_unavailable" });
  await assert.rejects(() => make(scripts.exemplars).execute({ project, run: stored, job: { userId: "u1", projectId: "p", payload: { ...payload, scriptHash: "not-a-hash" } } }), { code: "distillation_run_unavailable" });
  // Two scripts that complete their count in one run are two lessons: their dispatch identities differ.
  const second = { ...payload, scriptHash: "b".repeat(32), dispatchKey: "b".repeat(32) };
  await make(scripts.exemplars).execute({ project, run: stored, job: { userId: "u1", projectId: "p", payload: second } });
  assert.notEqual(dispatched[0].dispatchId, dispatched.at(-1).dispatchId);
});

test('distillation exposes excluded child work and unavailable turn identity as incomplete learning evidence', () => {
  const run = { id: 'current', sessionId: ROOT, kernelRequestIds: ['now'] };
  const transcript = { header: { runId: run.id, completeness: 'complete', runChildSessionIds: [CHILD], sessions: [
    { sessionId: ROOT, parentSessionId: null, seedEndSeq: -1 }, { sessionId: CHILD, parentSessionId: ROOT, seedEndSeq: -1 },
  ] }, messages: [{ ...user(11, 'Current task'), sourceRequestId: 'now', turnStartSeq: 10 }, { ...call(2, 'child_tool', CHILD), turnStartSeq: 0 }] };
  const input = buildDistillationInput({ run, trigger: 'routine', transcript, peerRuns: [{ runId: run.id, run, transcript }] });
  assert.equal(input.transcriptCompleteness, 'partial');
  assert.equal(input.trajectory.runScope.partial, true);
  assert.deepEqual(input.trajectory.runScope.unverifiedChildSessionIds, [CHILD]);
  assert.equal(input.peerRuns[0].transcriptCompleteness, 'partial');
  const unknown = buildDistillationInput({ run: { ...run, kernelRequestIds: [] }, trigger: 'routine', transcript });
  assert.equal(unknown.transcriptCompleteness, 'unavailable');
  assert.equal(unknown.trajectory.runScope.available, false);
});

test('a queued script lesson rechecks proven recurrence rather than trusting old payload counts', async () => {
  let dispatched = 0;
  const distiller = new MethodDistillationRuns({ learning: { listMethods: async () => ({ items: [] }) },
    scriptUses: { lesson: async () => ({ runs: 1, conversations: 1, exemplars: [{ runId: 'r', source: 'print(1)' }] }) },
    dispatch: async () => { dispatched++; return { runId: 'generated', sessionId: 'generated' }; }, readResult: async () => ({ status: 'running' }) });
  await assert.rejects(() => distiller.execute({ project: { id: 'p', userId: 'u', rootDir: '/nonexistent', metaDir: '/nonexistent' },
    run: { id: 'r' }, job: { userId: 'u', projectId: 'p', payload: { trigger: 'script', scriptEvidenceGeneration: 'scoped-v1', scriptHash: 'a'.repeat(32), runs: 50, conversations: 20 } } }), { code: 'distillation_run_unavailable' });
  assert.equal(dispatched, 0);
});

test('pre-generation script jobs cannot adopt newer proven occurrences of the same hash', async () => {
  let dispatched = 0;
  const distiller = new MethodDistillationRuns({ learning: { listMethods: async () => ({ items: [] }) },
    scriptUses: { lesson: async () => ({ runs: 3, conversations: 2, exemplars: [{ runId: 'new', source: 'print(1)' }] }) },
    dispatch: async () => { dispatched++; return { runId: 'generated', sessionId: 'generated' }; }, readResult: async () => ({ status: 'running' }) });
  await assert.rejects(() => distiller.execute({ project: { id: 'p', userId: 'u', rootDir: '/nonexistent', metaDir: '/nonexistent' },
    run: { id: 'old' }, job: { userId: 'u', projectId: 'p', payload: { trigger: 'script', runId: 'old', scriptHash: 'a'.repeat(32), runs: 3, conversations: 2 } } }), { code: 'distillation_run_unavailable' });
  assert.equal(dispatched, 0);
});

test('a pending lesson checks the retained transcript and feedback before sending any text to a model', async t => {
  const root = await mkdtemp(path.join(tmpdir(),'evimed-forget-input-'));
  t.after(()=>rm(root,{ recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const {project,run} = await projectWith(root);
  const distillation = new MethodDistillationRuns({learning:{documents:{memoryForgetReader:async()=>false},listMethods:async()=>({items:[]})},
    dispatch:async()=>assert.fail('withdrawn evidence reached dispatch'),readResult:async()=>({status:'running'})});
  await assert.rejects(distillation.execute({project,run,job:{userId:'u1',projectId:'p',payload:{trigger:'correction'}}}),{code:'distillation_run_unavailable'});
});

test("renaming an official procedure cannot copy it into the personal library", async () => {
  const service = ledger();
  const official = { name: "official-weekly", body: BODY };
  const distil = new MethodDistillationRuns({ learning: service, officialMethods: async () => [official],
    dispatch: async () => assert.fail(), readResult: async () => assert.fail() });
  const result = await distil.applyCandidate(job, { id: "run_1" }, { skill: SKILL, candidate: { operation: "create" } });
  assert.equal(result.skipped, "official_read_only");
  assert.equal(service.created.length, 0);
});

test("confirmed redo supplies just the version-bound correction context and rechecks it before applying", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-distill-redo-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { project, run } = await projectWith(root);
  const proof = { replacementRunId: "redo", original: { versionId: "old", digest: "old-digest" },
    replacement: { versionId: "new", digest: "new-digest" }, useEventId: "export-event", source: "export" };
  let reads = 0;
  const requests = [];
  const distillation = new MethodDistillationRuns({ learning: { listMethods: async () => ({ items: [] }) },
    readConfirmedRedo: async () => ++reads === 1 ? proof : null,
    dispatch: async request => { requests.push(request); return { runId: "l_run", sessionId: "l_session" }; },
    readResult: async () => ({ status: "succeeded", output: { candidate: { operation: "no_change" } } }),
  });
  await assert.rejects(distillation.execute({ project, run, job: { userId: "u1", projectId: "p", payload: {
    runId: run.id, trigger: "correction", confirmedRedo: { replacementRunId: "redo", correctionEventId: "correction-event" },
  } } }), { code: "distillation_run_unavailable" });
  assert.equal(reads, 2);
  assert.deepEqual(requests[0].input.confirmedRedo, proof);
  assert.deepEqual(requests[0].input.peerRuns, []);
  assert.match(requests[0].question, /Learn only the specific change grounded in that correction/);
});
