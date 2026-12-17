// Research workflow review of 2026-12-12: a run's research outcome is read end to end, and its timing is measured honestly.
//   - engineRunRecord: an engine that was running, queued, cancelled or timed out, or that says it computed nothing, is never a
//     success; a JSON file that records no execution (an input manifest) is no engine record, whatever its `status` word says.
//   - runResearchOutcome: lifecycle, research completion, verification and delivery stay four distinct facts; partial work is kept.
//   - the first useful file a reader held is recorded on the finished run; the first assistant text is not a useful result.
//   - run-stage-timing: missing telemetry is `unobserved`, never "all other"; call intervals are clipped to the run; empty
//     samples are null; P50 / P95 / P99 are nearest-rank percentiles with their n.
// Properties over generated inputs, and the whole path once through the real run store, ledger, notice and timing report.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import fc from "fast-check";

import { ANALYSIS_NOT_RUN_CODE, runStatusWord } from "@evimed/domain";
import { AgentRunStore, decideRunResearchOutcome } from "../src/agentRuns.mjs";
import { engineRecordNotRun, engineRecordState, engineRunRecords, isRunRecordPath, topicJobOmitted, worstEngineRecord } from "../src/engineRunRecord.mjs";
import { runFinishedInboxItem, runFinishedNotice } from "../src/notificationService.mjs";
import {
  RESEARCH_COMPLETION_STATES, RESEARCH_DELIVERY_STATES, RESEARCH_VERIFICATION_STATES,
  firstUsefulFile, normalizeStoredResearchOutcome, researchOutcome,
} from "../src/runResearchOutcome.mjs";
import { clipInterval, distribution, percentile, readLedgerDirectory, stageTiming, unionMs } from "../../../scripts/ops/run-stage-timing.mjs";

const FIELDS = ["terminalStatus", "terminalState", "jobStatus", "status"];
const NOT_RUN = ["failed", "failed_at_source_resolution", "not_started_missing_input", "no_input", "missing_input", "error", "cancelled", "canceled",
  "aborted", "timeout", "timed_out", "killed", "skipped", "not_computed"];
const INCOMPLETE = ["running", "queued", "pending", "in_progress", "submitted", "processing", "waiting"];
const DONE = ["succeeded", "completed", "success", "done", "finished", "ready", "ready_with_warnings"];
const PARTIAL = ["partial", "degraded", "completed_with_errors"];
const PROSE = ["the analysis failed", "nothing was computed", "still running", "ok", ""];

// -- engine records -----------------------------------------------------------------------------------------------------

test("engine record: running, queued, cancelled and timeout are never read as an analysis that ran (the audit probe's five)", () => {
  assert.deepEqual(engineRecordState({ jobStatus: "running" }), { engineRecord: true, state: "incomplete", code: "incomplete_running" });
  assert.deepEqual(engineRecordState({ terminalStatus: "queued" }), { engineRecord: true, state: "incomplete", code: "incomplete_queued" });
  assert.deepEqual(engineRecordState({ status: "timeout" }), { engineRecord: true, state: "not_run", code: "timeout" });
  assert.deepEqual(engineRecordState({ status: "cancelled" }), { engineRecord: true, state: "not_run", code: "cancelled" });
  assert.deepEqual(engineRecordState({ terminalStatus: "completed", results: { computed: false } }), { engineRecord: true, state: "not_run", code: "not_computed" },
    "a completed job that says it computed nothing did not analyse anything");
  for (const status of ["running", "queued", "cancelled", "timeout"]) assert.notEqual(engineRecordNotRun({ status }), null, status);
  assert.equal(engineRecordNotRun({ status: "succeeded" }), null);
});

test("engine record: a JSON file that records no execution is no engine record, whatever its status word (property)", () => {
  const inputPaths = ["mendelian-randomization-inputs.json", "gene-expression-request.json", "method-candidate.json", "research-portfolio.json"];
  fc.assert(fc.property(
    fc.constantFrom(...inputPaths),
    fc.constantFrom(...NOT_RUN, ...INCOMPLETE, ...DONE),
    fc.dictionary(fc.constantFrom("files", "mapping", "accession", "groups", "note", "items"), fc.oneof(fc.string(), fc.integer(), fc.array(fc.string(), { maxLength: 3 }))),
    (file, status, rest) => {
      const found = engineRecordState({ ...rest, status }, { path: file });
      assert.equal(found.engineRecord, false);
      assert.equal(found.state, "unknown");
      assert.deepEqual(engineRunRecords([{ path: file, role: "work" }], new Map([[file, JSON.stringify({ ...rest, status })]])), []);
    },
  ), { numRuns: 300 });
  // The same word at a run record's name, or beside an engine's own field, is read.
  assert.equal(engineRecordState({ status: "error" }, { path: "deliverables/mr/mendelian-randomization-run.json" }).state, "not_run");
  assert.equal(engineRecordState({ status: "error", jobId: null }, { path: "mendelian-randomization-inputs.json" }).state, "not_run");
  assert.ok(isRunRecordPath("analysis-run.json") && isRunRecordPath("x/gene-expression-receipt.json") && !isRunRecordPath("run-notes.json.md"));
  // A report is never a record, and an array or unreadable text is no evidence either way.
  assert.equal(engineRecordState("[1,2]").engineRecord, false);
  assert.equal(engineRecordState("{not json").engineRecord, false);
});

test("engine record: the state is a total function of the machine fields, and a computed result is never not-run (property)", () => {
  fc.assert(fc.property(
    fc.record({
      terminalStatus: fc.option(fc.constantFrom(...NOT_RUN, ...INCOMPLETE, ...DONE, ...PARTIAL), { nil: undefined }),
      terminalState: fc.option(fc.constantFrom(...NOT_RUN, ...INCOMPLETE, ...DONE), { nil: undefined }),
      jobStatus: fc.option(fc.constantFrom(...NOT_RUN, ...INCOMPLETE, ...DONE), { nil: undefined }),
      status: fc.option(fc.constantFrom(...NOT_RUN, ...INCOMPLETE, ...DONE, ...PARTIAL), { nil: undefined }),
      engineStarted: fc.option(fc.boolean(), { nil: undefined }),
      computed: fc.option(fc.boolean(), { nil: undefined }),
      prose: fc.constantFrom(...PROSE),
    }, { requiredKeys: ["prose"] }),
    (shape) => {
      /** @type {Record<string, any>} */
      const record = { summary: shape.prose };
      for (const field of FIELDS) if (shape[field] !== undefined) record[field] = shape[field];
      if (shape.engineStarted !== undefined) record.engineStarted = shape.engineStarted;
      if (shape.computed !== undefined) record.results = { computed: shape.computed };
      const found = engineRecordState(record, { path: "meta-analysis-run.json" });
      const tokens = FIELDS.map((field) => record[field]).filter(Boolean);
      const anyNotRun = tokens.some((token) => NOT_RUN.includes(token));
      const anyIncomplete = tokens.some((token) => INCOMPLETE.includes(token));
      if (shape.computed === true) {
        assert.ok(found.state === "computed" || found.state === "partial", JSON.stringify(record));
        assert.equal(found.state === "partial", anyNotRun || anyIncomplete || tokens.some((token) => PARTIAL.includes(token)));
      } else if (anyNotRun || shape.engineStarted === false || shape.computed === false) {
        assert.equal(found.state, "not_run", JSON.stringify(record));
      } else if (anyIncomplete) {
        assert.equal(found.state, "incomplete", JSON.stringify(record));
      } else {
        assert.notEqual(found.state, "not_run");
        assert.notEqual(found.state, "incomplete");
      }
      // The negative detector answers exactly when the state says nothing usable was analysed.
      assert.equal(engineRecordNotRun(record) !== null, found.state === "not_run" || found.state === "incomplete");
      if (found.code) assert.match(found.code, /^[a-z][a-z0-9_]{0,63}$/);
      // Prose never moves the state.
      assert.deepEqual(engineRecordState({ ...record, summary: "nothing was computed" }, { path: "meta-analysis-run.json" }), found);
    },
  ), { numRuns: 500 });
});

test("engine record: an execution receipt is read by exit code and observed write", () => {
  const attempt = (/** @type {number} */ exitCode, /** @type {boolean} */ observedWrite) => ({ id: "a", exitCode, output: { observedWrite } });
  const receipt = (/** @type {any[]} */ executions) => ({ schemaVersion: 1, executions });
  assert.deepEqual(engineRecordState(receipt([]), { path: "analysis-run.json" }), { engineRecord: true, state: "not_run", code: "no_execution" });
  assert.equal(engineRecordState(receipt([attempt(1, false)]), { path: "analysis-run.json" }).code, "execution_failed");
  assert.equal(engineRecordState(receipt([attempt(0, false)]), { path: "analysis-run.json" }).code, "no_results_written");
  assert.equal(engineRecordState(receipt([attempt(1, false), attempt(0, true)]), { path: "analysis-run.json" }).state, "computed");
});

test("engine record: the run's state is the worst any record states, in any order (property)", () => {
  const states = /** @type {const} */ (["computed", "partial", "not_run", "incomplete", "unknown"]);
  const rank = { not_run: 4, incomplete: 3, partial: 2, computed: 1, unknown: 0 };
  fc.assert(fc.property(fc.array(fc.constantFrom(...states), { minLength: 1, maxLength: 6 }), (list) => {
    const records = list.map((state, index) => ({ path: `r${index}-run.json`, state, code: state === "computed" ? null : state }));
    const worst = worstEngineRecord(records);
    assert.equal(rank[/** @type {keyof typeof rank} */ (worst?.state)], Math.max(...list.map((state) => rank[state])));
    assert.equal(worstEngineRecord([...records].reverse())?.state, worst?.state, "order does not change the state");
  }), { numRuns: 200 });
  assert.equal(worstEngineRecord([]), null);
});

// -- the research outcome -------------------------------------------------------------------------------------------------

test("research outcome: lifecycle, completion, verification and delivery stay distinct, and partial work is never 'none' (property)", () => {
  fc.assert(fc.property(
    fc.constantFrom("succeeded", "failed", "canceled"),
    fc.constantFrom(null, "unverified", "unchecked"),
    fc.option(fc.constantFrom("computed", "partial", "not_run", "incomplete", "unknown"), { nil: null }),
    fc.integer({ min: 0, max: 5 }),
    (status, verification, state, usefulFiles) => {
      const engine = state ? { path: "deliverables/x/meta-analysis-run.json", state, code: state === "computed" ? null : `${state}_code` } : null;
      const outcome = researchOutcome({ status, verification, engine, usefulFiles });
      assert.ok(RESEARCH_COMPLETION_STATES.includes(outcome.completion) && RESEARCH_DELIVERY_STATES.includes(outcome.delivery)
        && RESEARCH_VERIFICATION_STATES.includes(outcome.verification));
      // A run that did not finish, or whose engine did not analyse, is never complete.
      if (status !== "succeeded" || state === "not_run" || state === "incomplete" || state === "partial" || state === "unknown" || (!state && !usefulFiles)) assert.notEqual(outcome.completion, "complete");
      // What exists is kept and said: files or a computation make the run at least partial.
      if (usefulFiles > 0 || state === "computed" || state === "partial") assert.notEqual(outcome.completion, "none");
      assert.equal(outcome.delivery === "none", usefulFiles === 0);
      if (outcome.delivery === "delivered") assert.equal(outcome.completion, "complete");
      if (status !== "succeeded" && verification === null) assert.equal(outcome.verification, "not_reached");
      if (verification) assert.equal(outcome.verification, verification, "the gate's mark is carried, never softened");
      // The ledger reads back what was written.
      assert.deepEqual(normalizeStoredResearchOutcome(JSON.parse(JSON.stringify(outcome))), outcome);
    },
  ), { numRuns: 400 });
  assert.equal(normalizeStoredResearchOutcome({ execution: "ran", completion: "complete", verification: "clean", delivery: "delivered" }), undefined);
  assert.equal(normalizeStoredResearchOutcome(null), undefined);
});

test("first useful file: inside the run, from a useful non-empty file, the earliest moment, in any order (property)", () => {
  const start = Date.UTC(2026, 11, 12, 1, 0);
  const end = start + 60 * 60_000;
  fc.assert(fc.property(
    fc.array(fc.record({
      name: fc.constantFrom("report.md", "table.csv", "meta-analysis-run.json", "scratch/a.py", "figure.png", "notes.md"),
      size: fc.integer({ min: 0, max: 3 }),
      offset: fc.integer({ min: -30, max: 90 }),
      handed: fc.option(fc.integer({ min: -10, max: 70 }), { nil: undefined }),
    }), { maxLength: 8 }),
    (rows) => {
      const unique = [...new Map(rows.map((row) => [row.name, row])).values()];
      const files = unique.map((row) => ({ path: row.name, size: row.size, mtimeMs: start + row.offset * 60_000 }));
      const presentedAt = new Map(unique.filter((row) => row.handed !== undefined).map((row) => [row.name, start + /** @type {number} */ (row.handed) * 60_000]));
      const useful = (/** @type {string} */ file) => !file.endsWith("-run.json") && !file.startsWith("scratch/");
      const found = firstUsefulFile({ files, useful, presentedAt, startedMs: start, endMs: end });
      const again = firstUsefulFile({ files: [...files].reverse(), useful, presentedAt, startedMs: start, endMs: end });
      assert.deepEqual(again, found, "order does not matter");
      if (!found) {
        for (const file of files) {
          if (file.size > 0 && useful(file.path)) {
            assert.ok([file.mtimeMs, presentedAt.get(file.path)].every(ms => ms === undefined || ms < start || ms > end), "no usable timestamp falls inside the run");
          }
        }
        return;
      }
      const at = Date.parse(found.at);
      assert.ok(at >= start && at <= end, "inside the run");
      const file = files.find((item) => item.path === found.path);
      assert.ok(file && file.size > 0 && useful(file.path), "a useful, non-empty file");
      assert.ok([file.mtimeMs, presentedAt.get(file.path)].includes(at), "the timestamp was observed, never clipped");
      for (const other of files) {
        if (!(other.size > 0) || !useful(other.path)) continue;
        for (const ms of [other.mtimeMs, presentedAt.get(other.path)]) {
          if (ms !== undefined && ms >= start && ms <= end) assert.ok(at <= ms, "nothing usable came earlier");
        }
      }
    },
  ), { numRuns: 400 });
});

// -- the timing report ------------------------------------------------------------------------------------------------------

const at = (/** @type {number} */ minute) => new Date(Date.UTC(2026, 11, 12, 1, 0) + minute * 60_000).toISOString();
const run = (/** @type {Record<string, any>} */ fields) => ({ id: "r", capability: "meta-analysis", startedAt: at(0), finishedAt: at(10), status: "succeeded", firstTextAt: null, ...fields });

test("timing: a run with no call telemetry is unobserved, never 'other', and votes for nothing", () => {
  const report = stageTiming({ runs: [run({ id: "quiet" }), run({ id: "seen" })], calls: [{ run_id: "seen", purpose: "engine", created_at: at(1), settled_at: at(9) }] });
  const quiet = /** @type {any} */ (report.perRun.find((row) => row.runId === "quiet"));
  assert.equal(quiet.dominant, "unobserved");
  assert.equal(quiet.otherMinutes, null);
  assert.equal(quiet.modelMinutes, null);
  assert.equal(report.perCapability[0].dominant, "engine", "only the observed run votes");
  assert.equal(report.perCapability[0].runsUnobserved, 1);
  // An unsettled call and a call wholly outside the run attribute nothing either.
  const lone = stageTiming({ runs: [run({})], calls: [
    { run_id: "r", purpose: "kernel", created_at: at(2), settled_at: null },
    { run_id: "r", purpose: "kernel", created_at: at(20), settled_at: at(25) },
  ] }).perRun[0];
  assert.equal(lone.dominant, "unobserved");
  assert.equal(lone.unsettledCalls, 1);
  assert.equal(lone.callsOutsideRun, 1);
  assert.equal(lone.costSpanMinutes, 5, "the cost timeline keeps the call the attribution left out");
});

test("timing: a call is attributed only inside its run, and the terms add up to the wall time (property)", () => {
  fc.assert(fc.property(
    fc.integer({ min: 1, max: 120 }),
    fc.array(fc.record({ purpose: fc.constantFrom("kernel", "engine"), from: fc.integer({ min: -60, max: 180 }), length: fc.integer({ min: 0, max: 90 }) }), { maxLength: 10 }),
    (wall, specs) => {
      const calls = specs.map((spec) => ({ run_id: "r", purpose: spec.purpose, created_at: at(spec.from), settled_at: at(spec.from + spec.length) }));
      const row = stageTiming({ runs: [run({ finishedAt: at(wall) })], calls }).perRun[0];
      if (row.dominant === "unobserved") {
        assert.equal(row.otherMinutes, null);
        assert.ok(specs.every((spec) => spec.length === 0 || spec.from >= wall || spec.from + spec.length <= 0));
        return;
      }
      const union = unionMs(specs.map((spec) => clipInterval([Date.parse(at(spec.from)), Date.parse(at(spec.from + spec.length))], Date.parse(at(0)), Date.parse(at(wall))))
        .filter((interval) => interval !== null).map((interval) => /** @type {[number, number]} */ (interval))) / 60_000;
      assert.ok(Number(row.modelMinutes) <= wall + 1e-9 && Number(row.engineMinutes) <= wall + 1e-9, "no term exceeds the run");
      assert.ok(Math.abs(Number(row.otherMinutes) + union - wall) < 0.02, "attributed + other = wall");
    },
  ), { numRuns: 300 });
});

test("timing: percentiles are nearest-rank observed values, ordered, and null for an empty sample (property)", () => {
  assert.equal(percentile([], 0.5), null);
  assert.deepEqual(distribution([null, undefined]), { n: 0, p50: null, p95: null, p99: null });
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
  assert.equal(percentile([5], 0.99), 5);
  assert.throws(() => percentile([1], 0));
  fc.assert(fc.property(fc.array(fc.double({ min: 0, max: 1e4, noNaN: true }), { minLength: 1, maxLength: 60 }), (values) => {
    const { n, p50, p95, p99 } = distribution(values);
    assert.equal(n, values.length);
    for (const value of [p50, p95, p99]) assert.ok(values.includes(/** @type {number} */ (value)), "an observed value");
    assert.ok(/** @type {number} */ (p50) <= /** @type {number} */ (p95) && /** @type {number} */ (p95) <= /** @type {number} */ (p99));
    assert.equal(p99, percentile([...values].reverse(), 0.99));
  }), { numRuns: 300 });
});

test("timing: first text and first useful file are separate, each read only inside the run; a run that ends before it starts is excluded", () => {
  const report = stageTiming({ runs: [
    run({ id: "a", firstTextAt: at(1), firstUsefulFileAt: at(6) }),
    run({ id: "b", firstTextAt: at(-3), firstUsefulFileAt: at(30) }),
    run({ id: "c", startedAt: at(5), finishedAt: at(4) }),
  ], calls: [] });
  const a = /** @type {any} */ (report.perRun.find((row) => row.runId === "a"));
  assert.equal(a.firstTextMinutes, 1);
  assert.equal(a.firstFileMinutes, 6, "the first file, not the first word");
  const b = /** @type {any} */ (report.perRun.find((row) => row.runId === "b"));
  assert.equal(b.firstTextMinutes, null);
  assert.equal(b.firstFileMinutes, null);
  assert.deepEqual(report.excluded, [{ runId: "c", reason: "finished_before_started" }]);
  assert.deepEqual(report.overall.distributions.firstFileMinutes, { n: 1, p50: 6, p95: 6, p99: 6 });
  assert.equal(report.overall.runsWithoutUsefulFile, 1);
});

// -- end to end: the run store, its ledger, the notice and the timing report ---------------------------------------------------

const MR_OUTPUTS = [
  { path: "mendelian-randomization-report.md", role: "report", required: true },
  { path: "mendelian-randomization-run.json", role: "work", required: true },
  { path: "mendelian-randomization-inputs.json", role: "work", required: false },
];

/** One bound-capability run whose workspace holds the files a test writes. */
async function withBoundRun(/** @type {(context: any) => Promise<void>} */ fn, agentId = "mendelian-randomization", replyOnly = false) {
  const root = await mkdtemp(path.join(tmpdir(), "os-research-outcome-"));
  const project = { id: "p1", userId: "u1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const binding = { sessionId: "ses_mr", mode: "specialist", agentId, agentVersion: "1.0.0", runtimeAgent: `evimed-${agentId}` };
  /** @type {any[]} */ let history = [];
  const store = new AgentRunStore({ get: async () => binding }, {
    agentRegistry: { get: () => ({ id: agentId, version: "1.0.0", runtimeAgent: binding.runtimeAgent, skill: agentId,
      companionSkills: [], outputs: agentId === "research-topic-selection" ? [
        { path: "research-topic-report.md", role: "report", required: true },
        { path: "research-topic-run.json", role: "work", required: true },
        { path: "evidence-map.md", role: "document", required: true },
        { path: "research-portfolio.json", role: "data", required: true },
        { path: "evidence-records.json", role: "data", required: true },
      ] : MR_OUTPUTS.map(output => ({ ...output, path: output.path.replace("mendelian-randomization", agentId) })), completionChecks: replyOnly ? [] : ["requiredOutputsExist"] }) },
    model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000, monitorMaxPolls: 20,
    readSessionHistory: async () => history, readSessionStatus: async () => "idle",
  });
  store.scheduleMonitor = () => {};
  const append = (/** @type {any[]} */ parts) => { history = [...history, { info: { id: `msg_${history.length}`, role: "assistant", time: { completed: Date.now() + 10 } }, parts }]; };
  const write = async (/** @type {string} */ name, /** @type {string} */ text, /** @type {number | undefined} */ mtimeMs) => {
    await writeFile(path.join(project.workspaceDir, name), text);
    if (mtimeMs !== undefined) await utimes(path.join(project.workspaceDir, name), new Date(mtimeMs), new Date(mtimeMs));
  };
  try {
    const dispatched = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_1" }, async () => ({ accepted: true }));
    await fn({ project, binding, store, dispatched, append, write });
  } finally {
    await store.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("end to end: an engine still running when the turn ended is an analysis that did not finish, its report kept and timed", async () => {
  await withBoundRun(async ({ project, binding, store, dispatched, append, write }) => {
    await write("mendelian-randomization-report.md", "# Interim\nThe job had not finished.\n");
    await write("mendelian-randomization-run.json", JSON.stringify({ jobId: "mr-1", jobStatus: "running", results: { computed: false } }));
    append([{ type: "text", text: "done" }]);
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, dispatched.id);
    assert.equal(finished.status, "failed", "never a success");
    assert.equal(finished.errorCode, ANALYSIS_NOT_RUN_CODE);
    assert.equal(finished.errorSubCode, "not_computed", "the record says nothing was computed");
    assert.equal(finished.research.execution, "not_run");
    assert.equal(finished.research.completion, "partial", "the interim report stays a partial result");
    assert.equal(finished.research.delivery, "partial");
    assert.equal(finished.research.verification, "not_reached");
    assert.equal(finished.research.usefulFiles, 1, "the engine's own record is not a useful file");
    assert.equal(finished.firstUsefulFile, "mendelian-randomization-report.md");
    assert.ok(Date.parse(finished.firstUsefulFileAt) >= Date.parse(finished.startedAt));
    assert.deepEqual([...finished.artifacts].sort(), ["mendelian-randomization-report.md", "mendelian-randomization-run.json"], "the files are handed over");
    // The ledger reads back the same facts, and the timing report reads them from the ledger directory.
    const listed = (await store.list(project)).find((/** @type {any} */ item) => item.id === finished.id);
    assert.deepEqual(listed.research, finished.research);
    const timing = stageTiming({ runs: readLedgerDirectory(project.metaDir), calls: [] });
    const row = /** @type {any} */ (timing.perRun.find((item) => item.runId === finished.id));
    assert.equal(row.execution, "not_run");
    assert.ok(row.firstFileMinutes !== null && row.firstFileMinutes >= 0);
    assert.equal(row.dominant, "unobserved", "no call telemetry was given");
    const notice = runFinishedNotice({ ...finished, title: "孟德尔随机化" });
    assert.equal(notice.title, "孟德尔随机化 未完成");
    assert.match(notice.body, /已写出的文件仍在对话里/);
  });
});

test("end to end: a job status of 'running' alone, with a report, is labelled incomplete, never succeeded", async () => {
  await withBoundRun(async ({ project, binding, store, append, write }) => {
    await write("mendelian-randomization-report.md", "# Interim\n");
    await write("mendelian-randomization-run.json", JSON.stringify({ jobId: "mr-2", jobStatus: "running" }));
    append([{ type: "text", text: "done" }]);
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "failed");
    assert.equal(finished.errorSubCode, "incomplete_running");
    assert.equal(finished.research.execution, "incomplete");
  });
});

test("end to end: an input manifest's status word does not label a computed analysis", async () => {
  await withBoundRun(async ({ project, binding, store, append, write }) => {
    await write("mendelian-randomization-report.md", "# MR\nIVW estimate reported from the engine.\n");
    await write("mendelian-randomization-run.json", JSON.stringify({ jobId: "mr-3", terminalStatus: "completed", results: { computed: true } }));
    await write("mendelian-randomization-inputs.json", JSON.stringify({ status: "error", files: [{ path: "exposure.csv" }] }));
    append([{ type: "text", text: "done" }]);
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode ?? null, null);
    assert.deepEqual({ execution: finished.research.execution, completion: finished.research.completion, delivery: finished.research.delivery },
      { execution: "computed", completion: "complete", delivery: "delivered" });
    const notice = runFinishedNotice({ ...finished, title: "孟德尔随机化" });
    assert.doesNotMatch(notice.body, /只完成了一部分/);
  });
});

test("end to end: a partly computed analysis is delivered and said to be partial", async () => {
  await withBoundRun(async ({ project, binding, store, append, write }) => {
    await write("mendelian-randomization-report.md", "# MR\nTwo of three outcomes estimated.\n");
    await write("mendelian-randomization-run.json", JSON.stringify({ jobId: "mr-4", terminalStatus: "failed_at_outcome_three", results: { computed: true } }));
    append([{ type: "text", text: "done" }]);
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "succeeded", "there is an analysis to read");
    assert.equal(finished.research.execution, "partial");
    assert.equal(finished.research.completion, "partial");
    const notice = runFinishedNotice({ ...finished, title: "孟德尔随机化" });
    assert.match(notice.body, /分析只完成了一部分/);
    assert.equal(notice.severity, "attention");
  });
});

test("end to end: a run stopped by a timeout keeps what it wrote, labelled partial, and the notice counts it", async () => {
  await withBoundRun(async ({ project, dispatched, store, write }) => {
    await write("mendelian-randomization-report.md", "# Draft\n");
    const finished = await store.finishInternal(project, dispatched.id, { status: "failed", errorCode: "runtime_monitor_timeout" });
    assert.equal(finished.status, "failed");
    assert.deepEqual(finished.unverifiedArtifacts, ["mendelian-randomization-report.md"], "the partial file is kept");
    assert.equal(finished.research.completion, "partial");
    assert.equal(finished.research.execution, "unrecorded", "no engine record was written");
    assert.equal(finished.research.verification, "not_reached");
    const notice = runFinishedNotice({ ...finished, title: "孟德尔随机化" });
    assert.match(notice.body, /已写出的 1 个文件仍在对话里/);
  });
});

test("end to end: a run that wrote nothing has no first useful file and completion none", async () => {
  await withBoundRun(async ({ project, dispatched, store }) => {
    const finished = await store.finishInternal(project, dispatched.id, { status: "canceled", canceledBy: "user" });
    assert.equal(finished.research.completion, "none");
    assert.equal(finished.research.delivery, "none");
    assert.equal(finished.firstUsefulFileAt, undefined);
  });
});

test("a peer review still queued at handover retains its file without claiming a completed review", async () => {
  await withBoundRun(async ({ project, binding, store, append, write }) => {
    await write("peer-review-report.md", "# Interim review\n");
    await write("peer-review-run.json", JSON.stringify({ engineStarted: true, jobId: "test-review", terminalStatus: "queued" }));
    append([{ type: "text", text: "done" }]);
    const result = await store.reconcileSession(project, binding.sessionId);
    assert.equal(result.errorCode, ANALYSIS_NOT_RUN_CODE);
    assert.equal(result.errorSubCode, "incomplete_queued");
    assert.equal(result.research.execution, "incomplete");
    assert.equal(result.research.delivery, "partial");
    assert.ok(result.artifacts.includes("peer-review-report.md"));
    const notice = runFinishedNotice({ ...result, title: "同行评议" });
    assert.equal(notice.title, "同行评议 未完成");
    assert.match(notice.body, /仍在排队/);
  }, "peer-review");
});

test("a successful ordinary reply needs no research package", async () => {
  await withBoundRun(async ({ project, store, dispatched }) => {
    const finished = await store.finishInternal(project, dispatched.id, { status: "succeeded", artifacts: [] });
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.research, undefined);
  }, "open-domain-answer", true);
});

test("an absent or unreadable required execution record cannot certify a report", async () => {
  for (const content of [null, "", "{", "{}"]) {
    await withBoundRun(async ({ project, store, dispatched, write }) => {
      const report = "mendelian-randomization-report.md";
      const path = "mendelian-randomization-run.json";
      if (content !== null) await write(path, content);
      await write(report, "# Report");
      const finished = await store.finishInternal(project, dispatched.id, { status: "succeeded", artifacts: content === null ? [report] : [report, path] });
      assert.equal(finished.research.execution, "unknown");
      assert.equal(finished.research.completion, "partial");
      assert.match(runFinishedNotice(finished).body, /无法核实/);
    });
  }
  const notice = runFinishedNotice({ status: "succeeded", research: { completion: "none" } });
  assert.doesNotMatch(notice.body, /结果已在/);
  assert.equal(notice.severity, "attention");
});

test("topic selection accounts for a deliberate engine bypass without claiming computation", async () => {
  const skip = { jobStarted: false, reason: "A review question." };
  for (const completion of ["reconcile", "finish"]) {
    await withBoundRun(async ({ project, binding, dispatched, store, append, write }) => {
      const files = {
        "research-topic-report.md": "# Topics", "research-topic-run.json": JSON.stringify(skip),
        "evidence-map.md": "| Study |", "research-portfolio.json": '{"schemaVersion":"1.0.0","candidates":[]}',
        "evidence-records.json": "[]",
      };
      for (const [name, content] of Object.entries(files)) await write(name, content);
      append([{ type: "text", text: "done" }]);
      const result = completion === "reconcile" ? await store.reconcileSession(project, binding.sessionId)
        : await store.finishInternal(project, dispatched.id, { status: "succeeded", artifacts: Object.keys(files) });
      assert.equal(result.research.execution, "unrecorded");
      assert.equal(result.research.completion, "complete");
      assert.equal(runFinishedNotice(result).status, "已完成");
      assert.doesNotMatch(runFinishedNotice(result).body, /无法核实/);
    }, "research-topic-selection");
  }
  for (const [agent, file, record, expected] of /** @type {const} */ ([
    ["research-topic-selection", "research-topic", { jobStarted: false }, "unknown"],
    ["research-topic-selection", "research-topic", { ...skip, reason: "   " }, "unknown"],
    ["research-topic-selection", "research-topic", { ...skip, jobStatus: "queued" }, "incomplete"],
    ["research-topic-selection", "research-topic", { ...skip, terminalStatus: "failed" }, "not_run"],
    ["peer-review", "peer-review", skip, "unknown"],
  ])) {
    await withBoundRun(async ({ project, store, dispatched, write }) => {
      const artifacts = [file + "-report.md", file + "-run.json"];
      await write(artifacts[0], "# Partial");
      await write(artifacts[1], JSON.stringify(record));
      const result = await store.finishInternal(project, dispatched.id, { status: "succeeded", artifacts });
      assert.equal(result.research.execution, expected);
      assert.equal(result.research.completion, "partial");
      assert.ok(result.artifacts.includes(artifacts[0]));
    }, agent);
  }
});

test("a direct finish cannot call a queued or failed analysis successful", async () => {
  for (const [status, code] of [["queued", "incomplete_queued"], ["failed", "failed"]]) {
    await withBoundRun(async ({ project, dispatched, store, write }) => {
      const artifacts = ["peer-review-report.md", "peer-review-run.json"];
      await write(artifacts[0], "# Work saved");
      await write(artifacts[1], JSON.stringify({ jobStatus: status }));
      const result = await store.finishInternal(project, dispatched.id, { status: "succeeded", artifacts });
      assert.equal(result.status, "failed");
      assert.equal(result.errorCode, ANALYSIS_NOT_RUN_CODE);
      assert.equal(result.errorSubCode, code);
      assert.equal(result.research.delivery, "partial");
      assert.ok(result.artifacts.includes(artifacts[0]));
      const notice = runFinishedNotice(result);
      assert.equal(notice.status, "未完成");
      if (status === "queued") assert.match(notice.body, /仍在排队/);
      assert.doesNotMatch(notice.body, /分析只完成了一部分/);
    }, "peer-review");
  }
});

test("only a unique explicit no-job receipt accounts for the topic record (property)", () => {
  const name = "research-topic-run.json";
  const skill = "research-topic-selection";
  fc.assert(fc.property(fc.string(), fc.boolean(), fc.boolean(), (reason, jobStarted, nested) => {
    const key = nested ? `deliverables/question/${name}` : name;
    const record = JSON.stringify({ jobStarted, reason });
    const files = new Map([[key, record]]);
    assert.equal(topicJobOmitted(skill, name, files), !jobStarted && !!reason.trim());
    assert.equal(topicJobOmitted("peer-review", name, files), false);
    assert.equal(topicJobOmitted(skill, "peer-review-run.json", files), false);
    files.set(`other/${name}`, record);
    assert.equal(topicJobOmitted(skill, name, files), false);
  }));
});

// -- L4: unified research outcome decision, announcement order, answered turns & statistical-analysis -------------------

const STATS_OUTPUTS = [
  { path: "statistical-report.md", role: "report", required: false },
  { path: "analysis-results.json", role: "data", required: false },
  { path: "analysis-run.json", role: "work", required: false },
  { path: "analysis.py", role: "work", required: false },
];

const CLINICAL_OUTPUTS = [
  { path: "clinical-evidence-report.md", role: "report", required: true },
];

const GEO_INSIGHT_OUTPUTS = [
  { path: "geo-insight-report.md", role: "report", required: true },
];

/**
 * Flexible fixture for L4 settlement tests: supports multiple capabilities, prior turns, native turns,
 * and captures every announcement (`run/progress` and `run/state`) before and at terminal write.
 */
async function withOutcomeFixture(/** @type {Record<string, any>} */ options, /** @type {(ctx: any) => Promise<void>} */ fn) {
  const root = await mkdtemp(path.join(tmpdir(), "os-l4-outcome-"));
  const project = { id: "p1", userId: "u1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const agentId = options.agentId ?? "peer-review";
  const specs = {
    "peer-review": {
      id: "peer-review", version: "1.0.0", runtimeAgent: "evimed-peer-review", skill: "peer-review", companionSkills: [],
      outputs: MR_OUTPUTS.map((o) => ({ ...o, path: o.path.replace("mendelian-randomization", "peer-review") })),
      completionChecks: ["requiredOutputsExist"],
    },
    "clinical-evidence-synthesis": {
      id: "clinical-evidence-synthesis", version: "1.0.0", runtimeAgent: "evimed-clinical-evidence-synthesis",
      skill: "clinical-evidence-synthesis", companionSkills: [], outputs: CLINICAL_OUTPUTS, completionChecks: ["requiredOutputsExist"],
    },
    "statistical-analysis": {
      id: "statistical-analysis", version: "1.6.1", runtimeAgent: "evimed-statistical-analysis",
      skill: "statistical-analysis", companionSkills: [], outputs: STATS_OUTPUTS, completionChecks: ["skillsLoaded"],
    },
    "geo-insight": {
      id: "geo-insight", version: "1.0.0", runtimeAgent: "evimed-geo-insight",
      skill: "geo-insight", companionSkills: [], outputs: GEO_INSIGHT_OUTPUTS, completionChecks: ["requiredOutputsExist"],
    },
  };
  const spec = specs[/** @type {keyof typeof specs} */ (agentId)];
  const binding = { sessionId: "ses_l4", mode: "specialist", agentId: spec.id, agentVersion: spec.version, runtimeAgent: spec.runtimeAgent };
  /** @type {any[]} */ let history = [];
  /** @type {Array<{ kind: string, payload: any }>} */ const announcements = [];
  const store = new AgentRunStore({ get: async () => binding }, {
    agentRegistry: { get: (/** @type {string} */ id) => specs[/** @type {keyof typeof specs} */ (id)] ?? null },
    model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000, monitorMaxPolls: 20,
    readSessionHistory: async () => history, readSessionStatus: async () => "idle",
    stopKernelTurn: async () => {},
    onRunProjection: (_project, _run, kind, payload) => announcements.push({ kind, payload: structuredClone(payload) }),
    onRunStateChanged: (_project, run) => announcements.push({ kind: "run/state", payload: structuredClone(run) }),
  });
  store.scheduleMonitor = () => {};
  const append = (/** @type {any[]} */ parts, /** @type {Record<string, any>} */ info = {}) => {
    history = [...history, { info: { id: `msg_${history.length}`, role: "assistant", time: { completed: Date.now() + 10 }, ...info }, parts }];
  };
  const write = async (/** @type {string} */ relative, /** @type {string} */ text, /** @type {number | undefined} */ mtimeMs) => {
    const full = path.join(project.workspaceDir, relative);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, text);
    if (mtimeMs !== undefined) await utimes(full, new Date(mtimeMs), new Date(mtimeMs));
  };
  try {
    if (options.prior) {
      const prior = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "prior_turn" }, async () => ({ accepted: true }));
      await store.finishInternal(project, prior.id, { status: "succeeded", artifacts: [], answered: true });
      announcements.length = 0;
    }
    const start = async (/** @type {Record<string, any>} */ extra = {}) => {
      if (options.nativeTurn) {
        const reserved = await store.reserveRun(project, binding, {
          baselineCursor: null,
          nativeTurn: { startSeq: 1, userSeq: 2, ...(extra.nativeTurn ?? {}) },
          kernelRequestIds: ["req_native_1"],
        });
        return reserved.run;
      }
      return store.dispatch(project, { sessionId: binding.sessionId, dispatchId: extra.dispatchId ?? "turn_l4" }, async () => ({ accepted: true }));
    };
    await fn({ project, binding, store, start, append, write, announcements });
  } finally {
    await store.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("L4 counterexample (finding 1): W4-19 follow-up and routed medical Q&A end succeeded, never 未完成 or 没有可交付", async () => {
  // 1a. Prose-only follow-up in a bound engine-backed capability (peer-review) and a non-engine capability (clinical-evidence-synthesis).
  for (const agentId of ["peer-review", "clinical-evidence-synthesis"]) {
    await withOutcomeFixture({ agentId, prior: true }, async ({ project, binding, store, start, append, write, announcements }) => {
      // Even when a stale run record from turn 1 sits on disk, an answered follow-up does not treat it as this turn's failure.
      if (agentId === "peer-review") {
        const past = Date.now() - 60_000;
        await write("peer-review-run.json", JSON.stringify({ terminalStatus: "failed" }), past);
      }
      await start();
      append([{ type: "text", text: "第三条意见主要指样本量计算依据不足，可以在方法部分补充功效分析。" }]);
      const finished = await store.reconcileSession(project, binding.sessionId);
      assert.equal(finished.status, "succeeded", `${agentId} follow-up must succeed`);
      assert.equal(finished.research, undefined, `${agentId} answered follow-up must not stamp research.completion = 'none'`);
      assert.deepEqual(runStatusWord(finished), { key: "done", label: "已完成" });
      const notice = runFinishedNotice({ ...finished, title: "随访答疑" });
      assert.equal(notice.status, "已完成");
      assert.equal(notice.severity, "info");
      assert.doesNotMatch(notice.body, /没有可交付/);
      const ledger = (await store.list(project)).find((item) => item.id === finished.id);
      assert.deepEqual(runStatusWord(ledger), runStatusWord(finished));
      assert.deepEqual(runFinishedNotice({ ...ledger, title: "随访答疑" }), notice);
      const terminalState = announcements.filter((a) => a.kind === "run/state").at(-1)?.payload;
      assert.equal(terminalState?.status, "succeeded");
      assert.equal(terminalState?.research, undefined);
    });
  }

  // 1b. Plain medical question routed by the classifier to clinical-evidence-synthesis (nativeTurn) answered cleanly in prose.
  await withOutcomeFixture({ agentId: "clinical-evidence-synthesis", nativeTurn: true }, async ({ project, binding, store, start, append }) => {
    await start();
    append([{ type: "text", text: "阿司匹林一级预防需结合出血风险个体化评估。" }], { turnEnd: { kind: "completed", time: Date.now() + 20 } });
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.research, undefined);
    assert.deepEqual(runStatusWord(finished), { key: "done", label: "已完成" });
    const notice = runFinishedNotice({ ...finished, title: "阿司匹林一级预防" });
    assert.equal(notice.status, "已完成");
    assert.doesNotMatch(notice.body, /没有可交付/);
  });

  // 1c. run_other_capability_delivered: another capability delivered under its own contract, even when not in presentedFiles/outputFiles.
  await withOutcomeFixture({ agentId: "peer-review" }, async ({ project, store, start }) => {
    const dispatched = await start();
    const finished = await store.finishInternal(project, dispatched.id, {
      status: "succeeded",
      artifacts: [],
      otherCapabilityDelivered: true,
      qualityNotices: [{ code: "run_other_capability_delivered", text: "delivered under geo-insight", detail: "delivered under geo-insight" }],
    });
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.research, undefined);
    assert.deepEqual(runStatusWord(finished), { key: "done", label: "已完成" });
    const notice = runFinishedNotice({ ...finished, title: "跨能力交付" });
    assert.equal(notice.status, "已完成");
    assert.doesNotMatch(notice.body, /没有可交付/);
  });
});

test("L4 counterexample (finding 7): direct finishInternal decides status ONCE before announcing run/progress to the browser", async () => {
  for (const [jobStatus, expectedCode] of [["queued", "incomplete_queued"], ["failed", "failed"]]) {
    await withOutcomeFixture({ agentId: "peer-review" }, async ({ project, store, start, write, announcements }) => {
      const dispatched = await start();
      const artifacts = ["peer-review-report.md", "peer-review-run.json"];
      await write(artifacts[0], "# Interim");
      await write(artifacts[1], JSON.stringify({ jobId: "pr-7", jobStatus }));
      // Seed an active child on the progress tracker so finalRunFacts closes it according to the decided terminal status.
      const tracker = store.progressTracker(dispatched.id);
      tracker.project = project;
      tracker.startedAt = dispatched.startedAt;
      tracker.kernelChildren.push({ sessionId: "child_1", label: "peer-review", startedAt: dispatched.startedAt });
      // Seed a projection with an accepted deliverable so runDeliverables distinguishes 'delivered' (succeeded) vs 'accepted' (failed).
      await write(".evimed-run/state.json", JSON.stringify({
        runId: dispatched.id,
        plan: { items: [{ id: "pr-1", title: "审稿", capability: "peer-review", status: "accepted", attempts: 1 }] },
        subagents: [],
      }));
      announcements.length = 0;

      const finished = await store.finishInternal(project, dispatched.id, { status: "succeeded", artifacts });
      assert.equal(finished.status, "failed");
      assert.equal(finished.errorCode, ANALYSIS_NOT_RUN_CODE);
      assert.equal(finished.errorSubCode, expectedCode);

      const progressFrames = announcements.filter((event) => event.kind === "run/progress").map((event) => event.payload);
      assert.ok(progressFrames.length >= 1, "final progress frame was published");
      const lastProgress = progressFrames.at(-1);
      assert.equal(lastProgress.children?.[0]?.state, "failed", "browser progress must NEVER announce 'done' before recording 'failed'");
      assert.notEqual(lastProgress.deliverables?.[0]?.status, "delivered", "browser progress must NEVER announce 'delivered' on a failed run");
      const stateFrame = announcements.filter((event) => event.kind === "run/state").at(-1)?.payload;
      assert.equal(stateFrame?.status, "failed");
      assert.equal(stateFrame?.errorCode, ANALYSIS_NOT_RUN_CODE);
      const ledger = (await store.list(project)).find((item) => item.id === dispatched.id);
      assert.equal(ledger.status, "failed");
      assert.equal(runStatusWord(ledger).label, "未完成");
      assert.equal(runFinishedNotice(ledger).status, "未完成");
    });
  }
});

test("L4 counterexample (finding 8): statistical-analysis reads analysis-run.json and records research outcome on every terminal path", async () => {
  const receiptComputed = JSON.stringify({ schemaVersion: 1, executions: [{ id: "e1", exitCode: 0, output: { observedWrite: true } }] });
  const receiptFailed = JSON.stringify({ schemaVersion: 1, executions: [{ id: "e1", exitCode: 1, output: { observedWrite: false } }] });

  // Stop with report + analysis-run.json (failed execution): reads analysis-run.json, keeps partial report.
  await withOutcomeFixture({ agentId: "statistical-analysis" }, async ({ project, store, start, write }) => {
    const dispatched = await start();
    await write("statistical-report.md", "# Draft stats\n");
    await write("analysis-run.json", receiptFailed);
    const canceled = await store.cancelRunRecord(project, dispatched, { by: "user" });
    assert.equal(canceled.status, "canceled");
    assert.equal(canceled.research?.execution, "not_run");
    assert.equal(canceled.research?.engineCode, "execution_failed");
    assert.equal(canceled.research?.completion, "partial");
    assert.equal(canceled.research?.delivery, "partial");
    assert.equal(canceled.research?.usefulFiles, 1);
  });

  // Stop with nothing written: records absent completion (not research: null).
  await withOutcomeFixture({ agentId: "statistical-analysis" }, async ({ project, store, start }) => {
    const dispatched = await start();
    const canceled = await store.cancelRunRecord(project, dispatched, { by: "user" });
    assert.equal(canceled.status, "canceled");
    assert.deepEqual(canceled.research, { execution: "unrecorded", completion: "none", verification: "not_reached", delivery: "none", usefulFiles: 0 });
  });

  // Time-out with report + computed receipt: preserves partial work and execution state, notice counts kept file.
  await withOutcomeFixture({ agentId: "statistical-analysis" }, async ({ project, store, start, write }) => {
    const dispatched = await start();
    await write("statistical-report.md", "# Interim stats\n");
    await write("analysis-run.json", receiptComputed);
    const timedOut = await store.endOverdue(project, dispatched.id, "monitor");
    assert.equal(timedOut.status, "failed");
    assert.equal(timedOut.errorCode, "runtime_monitor_timeout");
    assert.equal(timedOut.research?.execution, "computed");
    assert.equal(timedOut.research?.completion, "partial");
    assert.equal(timedOut.research?.usefulFiles, 1);
    assert.match(runFinishedNotice({ ...timedOut, title: "统计分析" }).body, /已写出的 1 个文件仍在对话里/);
  });

  // Time-out with nothing written: records absent completion.
  await withOutcomeFixture({ agentId: "statistical-analysis" }, async ({ project, store, start }) => {
    const dispatched = await start();
    const timedOut = await store.endOverdue(project, dispatched.id, "deadline");
    assert.equal(timedOut.status, "failed");
    assert.equal(timedOut.errorCode, "runtime_monitor_timeout");
    assert.deepEqual(timedOut.research, { execution: "unrecorded", completion: "none", verification: "not_reached", delivery: "none", usefulFiles: 0 });
  });

  // Reconcile & direct finish with failed execution receipt: flips to failed / ANALYSIS_NOT_RUN_CODE.
  for (const pathKind of ["reconcile", "direct"]) {
    await withOutcomeFixture({ agentId: "statistical-analysis" }, async ({ project, binding, store, start, append, write }) => {
      const dispatched = await start();
      await write("statistical-report.md", "# Report\n");
      await write("analysis-run.json", receiptFailed);
      append([{ type: "text", text: "done" }]);
      const finished = pathKind === "reconcile"
        ? await store.reconcileSession(project, binding.sessionId)
        : await store.finishInternal(project, dispatched.id, { status: "succeeded", artifacts: ["statistical-report.md", "analysis-run.json"] });
      assert.equal(finished.status, "failed", `${pathKind}: failed analysis-run.json must not succeed`);
      assert.equal(finished.errorCode, ANALYSIS_NOT_RUN_CODE);
      assert.equal(finished.errorSubCode, "execution_failed");
      assert.equal(finished.research?.execution, "not_run");
      assert.equal(finished.research?.completion, "partial");
      assert.equal(runStatusWord(finished).label, "未完成");
    });
  }

  // Reconcile with computed receipt + report: succeeds with execution = computed, completion = complete.
  await withOutcomeFixture({ agentId: "statistical-analysis" }, async ({ project, binding, store, start, append, write }) => {
    await start();
    await write("statistical-report.md", "# Final stats\n");
    await write("analysis-run.json", receiptComputed);
    append([{ type: "text", text: "done" }]);
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.research?.execution, "computed");
    assert.equal(finished.research?.completion, "complete");
    assert.equal(finished.research?.delivery, "delivered");
    assert.deepEqual(runStatusWord(finished), { key: "done", label: "已完成" });
  });

  // Reconcile with prose-only reply (no files, no receipt): succeeds cleanly without unfinished research.
  await withOutcomeFixture({ agentId: "statistical-analysis" }, async ({ project, binding, store, start, append }) => {
    await start();
    append([{ type: "text", text: "请上传数据文件并说明分组变量，我将为您执行统计分析。" }]);
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.research, undefined);
    assert.deepEqual(runStatusWord(finished), { key: "done", label: "已完成" });
    assert.doesNotMatch(runFinishedNotice(finished).body, /没有可交付/);
  });
});

test("L4 property (pure exhaustive table): decideRunResearchOutcome is total and every reader agrees on status, word and notice", () => {
  const engines = [
    null,
    { path: "r-run.json", state: "computed", code: null },
    { path: "r-run.json", state: "partial", code: "partial" },
    { path: "r-run.json", state: "not_run", code: "failed" },
    { path: "r-run.json", state: "incomplete", code: "incomplete_running" },
    { path: "r-run.json", state: "unknown", code: null },
  ];
  let cases = 0;
  for (const status of /** @type {const} */ (["succeeded", "failed", "canceled"])) {
    for (const answered of [false, true]) {
      for (const otherCapabilityDelivered of [false, true]) {
        for (const usefulFiles of [0, 1]) {
          for (const engine of engines) {
            for (const requiresOutputs of [false, true]) {
              for (const hasRunRecordOutput of [false, true]) {
                for (const requiresRunRecord of [false, true]) {
                  if (requiresRunRecord && !requiresOutputs) continue;
                  const errorCode = status === "failed" ? "runtime_monitor_timeout" : status === "canceled" ? "runtime_canceled" : null;
                  const decision = decideRunResearchOutcome({
                    status, errorCode, errorSubCode: null, verification: null,
                    answered, otherCapabilityDelivered, requiresOutputs, hasRunRecordOutput, requiresRunRecord, usefulFiles, engine,
                  });
                  cases += 1;

                  // Prior failure or cancellation always wins.
                  if (status !== "succeeded") {
                    assert.equal(decision.status, status);
                    assert.equal(decision.errorCode, errorCode);
                  }
                  // Answered prose turn with no engine record is never unfinished research.
                  if (answered && !engine) {
                    assert.equal(decision.research, null);
                    assert.equal(decision.status, status);
                  }
                  // Another capability delivered with no engine record never produces completion: 'none' on succeeded.
                  if (otherCapabilityDelivered && !engine && status === "succeeded") {
                    assert.notEqual(decision.research?.completion, "none");
                    assert.notEqual(decision.research?.engineCode, "missing_execution_record");
                  }
                  // Engine not_run/incomplete on succeeded always becomes failed / ANALYSIS_NOT_RUN_CODE.
                  if (status === "succeeded" && (engine?.state === "not_run" || engine?.state === "incomplete") && engine.code) {
                    assert.equal(decision.status, "failed");
                    assert.equal(decision.errorCode, ANALYSIS_NOT_RUN_CODE);
                    assert.equal(decision.errorSubCode, engine.code);
                  }

                  // Every downstream reader agrees on the one decision.
                  const record = {
                    id: `r-${cases}`,
                    status: decision.status,
                    errorCode: decision.errorCode,
                    errorSubCode: decision.errorSubCode,
                    ...(decision.errorCode === ANALYSIS_NOT_RUN_CODE && decision.errorSubCode ? { errorDetail: decision.errorSubCode } : {}),
                    ...(decision.research ? { research: decision.research } : {}),
                    artifacts: usefulFiles > 0 ? ["report.md"] : [],
                    finishedAt: "2026-12-13T03:00:00.000Z",
                  };
                  const word = runStatusWord(record);
                  const notice = runFinishedNotice(record);
                  assert.equal(notice.status, word.label, `case ${cases}: runFinishedNotice disagrees with runStatusWord`);
                  if (answered && !engine && status === "succeeded") {
                    assert.notEqual(word.key, "failed");
                    assert.doesNotMatch(notice.body, /没有可交付/);
                  }
                  const peer = {
                    id: "peer-ok", status: "succeeded", errorCode: null, verification: null,
                    artifacts: ["deliverables/r/report.md"], finishedAt: "2026-12-13T02:00:00.000Z", startedAt: "2026-12-13T01:00:00.000Z",
                  };
                  const inbox = runFinishedInboxItem({ id: "p1" }, record, { peers: [peer] });
                  if (word.label === "未完成" || word.label === "部分完成") {
                    assert.equal(inbox.groupKey, undefined, `case ${cases}: ${word.label} must never fold into completed group`);
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  assert.ok(cases >= 500, `expected exhaustive table, only ran ${cases} cases`);
});

test("L4 property (end-to-end table through AgentRunStore): answered × files × engine × requiredOutputsExist × terminal path", async () => {
  const enginePayloads = {
    absent: null,
    computed: (/** @type {boolean} */ req) => req
      ? JSON.stringify({ jobId: "j1", terminalStatus: "completed", results: { computed: true } })
      : JSON.stringify({ schemaVersion: 1, executions: [{ id: "e1", exitCode: 0, output: { observedWrite: true } }] }),
    partial: (/** @type {boolean} */ req) => req
      ? JSON.stringify({ jobId: "j2", terminalStatus: "failed_at_step", results: { computed: true } })
      : JSON.stringify({ jobId: "j2", status: "partial" }),
    not_run: (/** @type {boolean} */ req) => req
      ? JSON.stringify({ jobId: null, terminalStatus: "not_started_missing_input", engineStarted: false })
      : JSON.stringify({ schemaVersion: 1, executions: [{ id: "e1", exitCode: 1, output: { observedWrite: false } }] }),
    incomplete: () => JSON.stringify({ jobId: "j3", jobStatus: "queued" }),
  };

  let cases = 0;
  for (const requiresOutputs of [true, false]) {
    const agentId = requiresOutputs ? "peer-review" : "statistical-analysis";
    const reportFile = requiresOutputs ? "peer-review-report.md" : "statistical-report.md";
    const recordFile = requiresOutputs ? "peer-review-run.json" : "analysis-run.json";
    for (const terminalPath of /** @type {const} */ (["reconcile", "direct", "stop", "timeout"])) {
      for (const answered of (terminalPath === "reconcile" || terminalPath === "direct") ? [false, true] : [false]) {
        for (const filesPresent of [false, true]) {
          for (const engineKind of /** @type {const} */ (["absent", "computed", "partial", "not_run", "incomplete"])) {
            // In reconcileSession, answeredTurn is only reachable when the turn wrote no capability files.
            if (terminalPath === "reconcile" && answered && (filesPresent || engineKind !== "absent")) continue;
            // In direct finish, an answered prose turn has no engine record.
            if (terminalPath === "direct" && answered && engineKind !== "absent") continue;

            await withOutcomeFixture({ agentId, prior: answered }, async ({ project, binding, store, start, append, write, announcements }) => {
              const dispatched = await start();
              /** @type {string[]} */
              const written = [];
              if (filesPresent) {
                await write(reportFile, "# Report\n");
                written.push(reportFile);
              }
              const payloadFn = enginePayloads[engineKind];
              if (payloadFn) {
                await write(recordFile, payloadFn(requiresOutputs));
                written.push(recordFile);
              }
              // Attach a live child so we verify the browser progress frame's announced status equals the recorded status.
              const tracker = store.progressTracker(dispatched.id);
              tracker.project = project;
              tracker.startedAt = dispatched.startedAt;
              tracker.kernelChildren.push({ sessionId: "child_tbl", label: agentId, startedAt: dispatched.startedAt });
              announcements.length = 0;

              let returned;
              if (terminalPath === "reconcile") {
                append([{ type: "text", text: "Answer text." }]);
                returned = await store.reconcileSession(project, binding.sessionId);
              } else if (terminalPath === "direct") {
                returned = await store.finishInternal(project, dispatched.id, {
                  status: "succeeded",
                  artifacts: written,
                  ...(answered ? { answered: true } : {}),
                });
              } else if (terminalPath === "stop") {
                returned = await store.cancelRunRecord(project, dispatched, { by: "user" });
              } else {
                returned = await store.endOverdue(project, dispatched.id, "monitor");
              }

              const ledger = (await store.list(project)).find((item) => item.id === dispatched.id);
              const stateEvent = announcements.filter((a) => a.kind === "run/state").at(-1)?.payload;
              const progressEvent = announcements.filter((a) => a.kind === "run/progress").at(-1)?.payload;
              const label = `${agentId}/${terminalPath}/ans=${answered}/file=${filesPresent}/eng=${engineKind}`;

              // 1. One status across return value, ledger, run/state, and browser run/progress announcement.
              assert.equal(returned.status, ledger.status, `${label}: returned vs ledger status`);
              assert.equal(stateEvent?.status, ledger.status, `${label}: run/state vs ledger status`);
              assert.equal(progressEvent?.children?.[0]?.state, ledger.status === "succeeded" ? "done" : "failed",
                `${label}: announced progress status must equal recorded status`);

              // 2. One word and one notice across every reader.
              const word = runStatusWord(ledger);
              const notice = runFinishedNotice({ ...ledger, title: "测试任务" });
              assert.deepEqual(runStatusWord(returned), word, `${label}: word returned vs ledger`);
              assert.deepEqual(runStatusWord(stateEvent), word, `${label}: word stateEvent vs ledger`);
              assert.deepEqual(runFinishedNotice({ ...returned, title: "测试任务" }), notice, `${label}: notice returned vs ledger`);
              assert.equal(notice.status, word.label, `${label}: notice.status vs runStatusWord`);

              // 3. Answered prose turn is never unfinished.
              if (answered) {
                assert.equal(ledger.status, "succeeded", `${label}: answered must succeed`);
                assert.equal(ledger.research, undefined, `${label}: answered must omit research`);
                assert.notEqual(word.key, "failed", `${label}: answered word must not be failed`);
                assert.doesNotMatch(notice.body, /没有可交付/, `${label}: answered must not emit empty-research notice`);
              }

              // 4. Positive control: analysis with not_run / incomplete engine record on reconcile or direct finish is ANALYSIS_NOT_RUN.
              if (!answered && (terminalPath === "reconcile" || terminalPath === "direct")
                && (engineKind === "not_run" || engineKind === "incomplete")) {
                // On reconcile with requiredOutputsExist, a missing required report fails as specialist_required_output_missing first.
                if (terminalPath === "reconcile" && requiresOutputs && !filesPresent) {
                  assert.equal(ledger.status, "failed", `${label}: missing required report must fail`);
                } else {
                  assert.equal(ledger.status, "failed", `${label}: not_run/incomplete must fail`);
                  assert.equal(ledger.errorCode, ANALYSIS_NOT_RUN_CODE, `${label}: must carry ANALYSIS_NOT_RUN_CODE`);
                }
                assert.equal(word.label, "未完成", `${label}: word must be 未完成`);
              }

              // 5. statistical-analysis on stop/timeout always records research outcome from disk + analysis-run.json.
              if (!requiresOutputs && (terminalPath === "stop" || terminalPath === "timeout")) {
                assert.ok(ledger.research, `${label}: statistical-analysis stop/timeout must record research`);
                assert.equal(ledger.research.execution, engineKind === "absent" ? "unrecorded" : engineKind, `${label}: execution state`);
                const expectPartial = filesPresent || engineKind === "computed" || engineKind === "partial";
                assert.equal(ledger.research.completion, expectPartial ? "partial" : "none", `${label}: completion state`);
              }

              cases += 1;
            });
          }
        }
      }
    }
  }
  assert.ok(cases >= 80, `expected broad end-to-end table, only ran ${cases} cases`);
});
