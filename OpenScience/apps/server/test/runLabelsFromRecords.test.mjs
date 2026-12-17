// D4-5 / D5-1 / W4-19 / B2-1 / B1-8c / B2-9 / W4-17 (round 2, 2026-12-10): what a run is called follows what its own record says.
// Properties over generated records and inputs, with the observed cases pinned.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { runStatusWord } from "@evimed/domain";
import { loadConfig } from "../src/config.mjs";
import { AgentRunStore, startedDeliveryInMessages } from "../src/agentRuns.mjs";
import { engineRecordNotRun, engineRunNotRun } from "../src/engineRunRecord.mjs";
import { evidenceAnswerOffered } from "../src/publicSourceGateway.mjs";
import { runFinishedNotice } from "../src/notificationService.mjs";
import { claimSummaryOf } from "../src/runProgress.mjs";
import { UserFeedbackMailer } from "../src/userFeedbackMailer.mjs";
import { kernelToolText } from "./helpers/kernelToolText.mjs";

/** @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** @template T @param {() => number} random @param {readonly T[]} items @returns {T} */
const pick = (random, items) => items[Math.floor(random() * items.length)];

const DONE = ["succeeded", "completed", "success", "done", "partial", "degraded"];
// An engine that was still running or queued when the run ended, timed out or was cancelled analysed nothing a reader can use
// (2026-12-12 review: these used to read as "no evidence", and the run as a success).
const NOT_RUN = ["failed", "failed_at_source_resolution", "not_started", "not_started_missing_input", "no_input", "no_input_missing_manuscript", "error", "error_timeout",
  "running", "queued", "timeout", "timed_out", "cancelled", "canceled", "missing_input"];
const FIELDS = ["terminalStatus", "terminalState", "jobStatus", "status"];

// -- D4-5 / D5-1: the label is read from the record's machine fields ---------------------------------------------------

test("D5-1: the MR record of 2026-12-10 - failed at its source, nothing computed - is an analysis that did not run", () => {
  const record = { deliverable: "mr-bmi-cad", jobId: "mr-20261210195237-cb607a8cf9a6", jobStatus: "failed", status: "failed",
    terminalState: "failed_at_source_resolution", results: { computed: false, instruments: null, mr_results: [] } };
  assert.deepEqual(engineRecordNotRun(record), { code: "failed_at_source_resolution" });
});

test("D4-5: the peer-review record with no manuscript - job never started - is an analysis that did not run", () => {
  const record = { capability: "peer-review", jobId: null, terminalStatus: "not_started_missing_input", engineStarted: false,
    recommendation: { decision: "withheld" } };
  assert.deepEqual(engineRecordNotRun(JSON.stringify(record)), { code: "not_started_missing_input" });
});

test("D4-5 / D5-1: a record that says something was analysed, or says nothing machine-readable, is never labelled not-run (generated records)", () => {
  const random = prng(1210);
  for (let count = 0; count < 400; count += 1) {
    /** @type {Record<string, any>} */
    const record = { prose: pick(random, ["the analysis failed", "nothing was computed", "ok", ""]) };
    let expectNotRun = false;
    for (const field of FIELDS) {
      const roll = random();
      if (roll < 0.35) record[field] = pick(random, DONE);
      else if (roll < 0.6) { record[field] = pick(random, NOT_RUN); expectNotRun = true; }
    }
    const started = pick(random, [undefined, true, false]);
    if (started !== undefined) { record.engineStarted = started; if (started === false) expectNotRun = true; }
    const computed = pick(random, [undefined, true, false]);
    if (computed !== undefined) { record.results = { computed }; if (computed === false) expectNotRun = true; }
    // Whatever else the record says, a computed result is an analysis to read.
    if (computed === true) expectNotRun = false;
    const found = engineRecordNotRun(record);
    assert.equal(found !== null, expectNotRun, JSON.stringify(record));
    if (found) assert.match(found.code, /^[a-z][a-z0-9_]{0,63}$/, "the engine's code is a ledger-safe code");
  }
});

test("D4-5: only the capability's own `work` records are read, and an unreadable one is no evidence", () => {
  const outputs = [{ path: "report.md", role: "report", required: true }, { path: "peer-review-run.json", role: "work", required: true }];
  assert.equal(engineRunNotRun(outputs, new Map([["report.md", '{"status":"failed"}']])), null, "a report is not a record");
  assert.equal(engineRunNotRun(outputs, new Map([["peer-review-run.json", "{not json"]])), null);
  assert.deepEqual(engineRunNotRun(outputs, new Map([["peer-review-run.json", '{"terminalStatus":"not_started_missing_input"}']])),
    { path: "peer-review-run.json", code: "not_started_missing_input" });
});

/** One bound-capability run whose workspace holds the files `write` names. */
async function withBoundRun(/** @type {{ outputs: any[], prior?: boolean }} */ options, /** @type {(context: any) => Promise<void>} */ fn) {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-labels-"));
  const project = { id: "p1", userId: "u1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const binding = { sessionId: "ses_bound", mode: "specialist", agentId: "peer-review", agentVersion: "1.0.0", runtimeAgent: "evimed-peer-review" };
  /** @type {any[]} */ let history = [];
  const store = new AgentRunStore({ get: async () => binding }, {
    agentRegistry: { get: () => ({ id: "peer-review", version: "1.0.0", runtimeAgent: "evimed-peer-review", skill: "peer-review", companionSkills: [],
      outputs: options.outputs, completionChecks: ["requiredOutputsExist"] }) },
    model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000, monitorMaxPolls: 20,
    readSessionHistory: async () => history, readSessionStatus: async () => "idle",
  });
  store.scheduleMonitor = () => {};
  try {
    if (options.prior) {
      const first = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "first" }, async () => ({ accepted: true }));
      await store.finishInternal(project, first.id, { status: "succeeded", artifacts: [] });
    }
    const dispatch = (/** @type {string} */ dispatchId) => store.dispatch(project, { sessionId: binding.sessionId, dispatchId }, async () => ({ accepted: true }));
    const append = (/** @type {any[]} */ parts) => { history = [...history, { info: { id: `msg_${history.length}`, role: "assistant", time: { completed: Date.now() + 10 } }, parts }]; };
    await fn({ project, binding, store, dispatch, append });
  } finally {
    await store.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

const PEER_REVIEW_OUTPUTS = [{ path: "peer-review-report.md", role: "report", required: true }, { path: "peer-review-run.json", role: "work", required: true }];

test("D4-5: a peer review with no manuscript is recorded as an analysis that did not run, with its files still handed over", async () => {
  await withBoundRun({ outputs: PEER_REVIEW_OUTPUTS }, async ({ project, binding, store, dispatch, append }) => {
    await dispatch("turn_no_manuscript");
    await writeFile(path.join(project.workspaceDir, "peer-review-report.md"), "# Not reviewed: no manuscript reached the reviewer.\n");
    await writeFile(path.join(project.workspaceDir, "peer-review-run.json"), JSON.stringify({ jobId: null, terminalStatus: "not_started_missing_input", engineStarted: false }));
    append([{ type: "text", text: "done" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "failed", "never 'succeeded'");
    assert.equal(run.errorCode, "specialist_analysis_not_run");
    assert.equal(run.errorSubCode, "not_started_missing_input", "the engine's own code rides with it");
    assert.deepEqual([...run.artifacts].sort(), ["peer-review-report.md", "peer-review-run.json"], "the files are still handed over");
    assert.equal(run.errorDetail, "not_started_missing_input", "the sentence for the code reads the engine's word as the detail");
    // The inbox says why, in the one word every surface reads this record by.
    const notice = runFinishedNotice({ ...run, title: "审稿" });
    assert.equal(notice.title, "审稿 未完成");
    assert.match(notice.body, /这次没有完成分析：没有拿到需要的输入文件。已写出的文件仍在对话里。/);
  });
});

test("D4-5: the same files with a record that says the analysis ran stay a success", async () => {
  await withBoundRun({ outputs: PEER_REVIEW_OUTPUTS }, async ({ project, binding, store, dispatch, append }) => {
    await dispatch("turn_reviewed");
    await writeFile(path.join(project.workspaceDir, "peer-review-report.md"), "# Review\n");
    await writeFile(path.join(project.workspaceDir, "peer-review-run.json"), JSON.stringify({ jobId: "review-20261210-abcdef", terminalStatus: "completed", engineStarted: true }));
    append([{ type: "text", text: "done" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded");
    assert.equal(run.errorCode ?? null, null);
  });
});

// -- W4-19: a plain follow-up in a bound conversation is an answer ---------------------------------------------------

test("W4-19: a follow-up that began no delivery is an answer; the turn that commissions the work still owes its files", async () => {
  await withBoundRun({ outputs: PEER_REVIEW_OUTPUTS, prior: true }, async ({ project, binding, store, dispatch, append }) => {
    await dispatch("turn_followup");
    append([{ type: "text", text: "第三条意见的意思是：样本量理由没有说明。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", "a two-sentence answer is not a failed delivery");
    assert.notEqual(run.errorCode, "specialist_required_output_missing");
    assert.equal(run.research, undefined, "an answered follow-up is not stamped as empty research");
    assert.deepEqual(runStatusWord(run), { key: "done", label: "已完成" });
    const notice = runFinishedNotice({ ...run, title: "审稿" });
    assert.equal(notice.status, "已完成");
    assert.equal(notice.severity, "info");
    assert.doesNotMatch(notice.body, /没有可交付/);
  });
  await withBoundRun({ outputs: PEER_REVIEW_OUTPUTS }, async ({ project, binding, store, dispatch, append }) => {
    await dispatch("turn_commission");
    append([{ type: "text", text: "I need the manuscript first." }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "failed", "the commissioning turn of a conversation is held to its contract");
    assert.equal(run.errorCode, "specialist_required_output_missing");
    assert.equal(run.research?.completion, "none");
    assert.equal(runStatusWord(run).label, "未完成");
  });
});

test("W4-19: a transcript that planned, delegated or submitted began a delivery; one that only talked did not (generated transcripts)", () => {
  const random = prng(419);
  const item = { id: "d1", contractKind: "peer-review-report", capability: "peer-review" };
  const call = (/** @type {string} */ tool, /** @type {any} */ input, /** @type {any} */ result) => ({ info: { id: "m", role: "assistant", time: { created: 100 } },
    parts: [{ type: "tool", tool, callID: `c_${tool}`, state: { status: "completed", completedAt: 120, input, output: kernelToolText(result) } }] });
  const moves = [
    { began: true, message: call("evimed_plan", { action: "write", deliverables: [item] }, { ok: true, data: { runId: "r1", revision: 1, deliverables: [item] } }) },
    { began: true, message: call("evimed_delegate", { deliverableId: "d1" }, { ok: true, data: { deliverableId: "d1", childSessionId: "c1" } }) },
    { began: false, message: { info: { id: "t", role: "assistant", time: { created: 100 } }, parts: [{ type: "text", text: "plain answer" }] } },
    { began: false, message: call("web_search", { query: "x" }, { ok: true, data: {} }) },
  ];
  for (let count = 0; count < 300; count += 1) {
    const chosen = Array.from({ length: Math.floor(random() * 4) }, () => pick(random, moves));
    assert.equal(startedDeliveryInMessages(chosen.map((move) => move.message)), chosen.some((move) => move.began), JSON.stringify(chosen.map((move) => move.began)));
  }
});

// -- B2-1: a tool is not listed against a gateway that will refuse it ------------------------------------------------------

test("B2-1: the managed evidence answer is offered exactly when its switch is on and its credential is held (generated configs)", () => {
  for (const switchOn of [true, false, undefined]) for (const credentials of [undefined, {}, { evimedEvidence: "" }, { evimedEvidence: "key" }]) {
    assert.equal(evidenceAnswerOffered({ aiReactEvidenceEnabled: switchOn, publicSourceCredentials: credentials }), switchOn === true && credentials?.evimedEvidence === "key");
  }
});

// -- B1-8c / B2-9 --------------------------------------------------------------------------------------------------------

test("B1-8c: the idle timeout default is two hours (the compose default is the ops lane's row B1-8b)", async () => {
  const saved = process.env.OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS;
  delete process.env.OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS;
  try {
    const config = loadConfig({ rootDir: path.resolve(import.meta.dirname, "..", "..", "..") });
    assert.equal(config.runtimeIdleTimeoutMs, 2 * 60 * 60_000);
  } finally {
    if (saved !== undefined) process.env.OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS = saved;
  }
});

test("B2-9: no feedback recipient is built in: with none set the mailer is unconfigured, and a set one is used as given (generated)", () => {
  const random = prng(29);
  const mailbox = () => `${pick(random, ["a", "ops", "qa-team"])}@${pick(random, ["example.org", "mail.example.test"])}`;
  assert.equal(new UserFeedbackMailer({ smtpHost: "smtp.example.test", smtpUser: "noreply@example.test" }).configured, false, "no recipient, no mail");
  assert.equal(new UserFeedbackMailer({}).toEmail, "");
  for (let count = 0; count < 100; count += 1) {
    const to = mailbox();
    const mailer = new UserFeedbackMailer({ toEmail: to, smtpHost: "smtp.example.test", smtpUser: "noreply@example.test" });
    assert.equal(mailer.toEmail, to);
    assert.equal(mailer.configured, true);
  }
});

// -- W4-17: the classifier is told the distinction, and the cases name real capabilities ----------------------------------

test("W4-17: the routing cases for manuscript sections name capabilities that exist, and the instruction names the same two", async () => {
  const { readFile } = await import("node:fs/promises");
  const root = path.resolve(import.meta.dirname, "..", "..", "..");
  const { cases } = JSON.parse(await readFile(path.join(root, "evals/routing/cases.json"), "utf8"));
  const mine = cases.filter((/** @type {any} */ item) => item.source === "W4-17");
  assert.ok(mine.length >= 8);
  const ids = new Set((await (await import("node:fs/promises")).readdir(path.join(root, "capabilities"))));
  for (const item of mine) for (const expected of [item.expect].flat()) assert.ok(expected === "none" || ids.has(expected), `${item.id} expects ${expected}`);
  const source = await readFile(path.join(root, "apps/server/src/specialistClassifier.mjs"), "utf8");
  assert.match(source, /manuscript-support specialist/);
  assert.match(source, /evidence-appraisal specialist/);
  assert.ok(mine.some((/** @type {any} */ item) => item.expect === "manuscript-support"), "one case expects the specialist outright");
  assert.ok(mine.some((/** @type {any} */ item) => item.expect === "none"), "ordinary writing stays none");
});

// -- the claim counts the domain's new status joins (F-DOMAIN's server need) --------------------------------------------

test("a claim whose quotation lacks a quantity it states is counted for the reader to check, so total = verified + unverified + derived (generated)", () => {
  const random = prng(2573);
  const KINDS = ["verified", "quote_not_found", "source_unavailable", "no_quote", "number_not_in_quote"];
  for (let count = 0; count < 200; count += 1) {
    /** @type {Record<string, number>} */ const counts = {};
    for (const kind of [...KINDS, "derived"]) if (random() < 0.6) counts[kind] = Math.floor(random() * 6);
    const summary = claimSummaryOf({ counts });
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
    if (!total) { assert.equal(summary, null); continue; }
    assert.equal(summary?.total, total);
    assert.equal((summary?.verified ?? 0) + (summary?.unverified ?? 0) + (counts.derived ?? 0), total, JSON.stringify(counts));
  }
  assert.deepEqual(claimSummaryOf({ counts: { verified: 3, number_not_in_quote: 1 } }), { total: 4, verified: 3, unverified: 1 });
});
