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

import { ANALYSIS_NOT_RUN_CODE } from "@evimed/domain";
import { AgentRunStore } from "../src/agentRuns.mjs";
import { engineRecordNotRun, engineRecordState, engineRunRecords, isRunRecordPath, topicJobOmitted, worstEngineRecord } from "../src/engineRunRecord.mjs";
import { runFinishedNotice } from "../src/notificationService.mjs";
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
    await rm(root, { recursive: true, force: true });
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
