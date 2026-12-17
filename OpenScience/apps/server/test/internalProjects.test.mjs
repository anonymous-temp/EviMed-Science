import assert from "node:assert/strict";
import test from "node:test";

import { EVIDENCE_PROJECT_ID, FRONTIER_PROJECT_ID, LEARNING_PROJECT_ID, SOURCES_PROJECT_ID, backgroundRuntimeLimit, isInternalProject, isInternalProjectOf, isMeasurementAccount, isReservedProjectId } from "../src/internalProjects.mjs";
import { createLearningRuntime } from "../src/learningRuntime.mjs";
import { RuntimeManager } from "../src/runtimeManager.mjs";

// 2026-09-21: a learning step ran in the researcher's own project, held its
// runtime, and the conversation answered 423 for the minutes it took — and,
// because nothing released it, until the container was stopped by hand.

test("the platform's background projects are named, and nothing else is", () => {
  assert.equal(isInternalProject(LEARNING_PROJECT_ID), true);
  assert.equal(isInternalProject(SOURCES_PROJECT_ID), true, "where uploaded documents are understood");
  assert.equal(isInternalProject(FRONTIER_PROJECT_ID), true, "where the frontier feed's model calls are billed");
  assert.equal(isInternalProject(EVIDENCE_PROJECT_ID), true, "where the evidence programme works and bills");
  assert.equal(isInternalProject("eval-method-release"), true, "the paired evaluation's own project");
  assert.equal(isInternalProject(`methodeval-${"0a".repeat(12)}`), true, "one evaluation cell's project");
  assert.equal(isInternalProject("acceptance-meta-analysis"), true, "the capability acceptance battery measures the platform");
  assert.equal(isInternalProject("acceptance-mr-0928h"), true, "a dated acceptance project");
  assert.equal(isInternalProject("audit-worker-probe"), true, "the standing integration audit");
  for (const id of ["default", "0921a", "evimed-learning-notes", "evimed-frontier-notes", "evimed-evidence-notes", "my-evimed-evidence", "eval-methods", "my-eval-method-release", "methodeval-notes",
    "acceptance", "audit", "my-acceptance-notes", "audit_2026"]) {
    assert.equal(isInternalProject(id), false, id);
  }
});

test("a background runtime never takes one of the researcher's runtime slots", () => {
  // `u1` owns a self-measurement project, so it must be an account that may: an operator.
  const manager = new RuntimeManager({ maxRunningRuntimesPerUser: 2, maxRunningRuntimes: 8, operatorUsers: ["u1"] });
  manager.runtimes.set(`u1:${LEARNING_PROJECT_ID}`, {});
  manager.runtimes.set("u1:eval-method-release", {});
  manager.runtimes.set("u1:default", {});
  assert.equal(manager.runtimeCountForUser("u1"), 1, "only the researcher's own project counts");
  assert.doesNotThrow(() => manager.enforceRuntimeCapacity({ userId: "u1", id: "second" }), "a second project still opens");
  assert.equal(manager.runtimeCount(), 3, "the global ceiling still counts them");
});

test("background work is not held to a researcher's ceiling, and never stops their idle runtime to start", async () => {
  const manager = new RuntimeManager({ maxRunningRuntimesPerUser: 2, maxRunningRuntimes: 8 });
  const idle = { project: { userId: "u1", id: "paper1" } };
  manager.runtimes.set("u1:paper1", idle);
  manager.runtimes.set("u1:paper2", { project: { userId: "u1", id: "paper2" } });
  assert.throws(() => manager.enforceRuntimeCapacity({ userId: "u1", id: "paper3" }), { code: "runtime_limit_exceeded" });
  assert.doesNotThrow(() => manager.enforceRuntimeCapacity({ userId: "u1", id: SOURCES_PROJECT_ID }));
  /** @type {string[]} */
  const stopped = [];
  manager.stopIdleRuntime = async (project) => { stopped.push(project.id); };
  manager.runtimeBusy = async () => false;
  manager.hasRunningRuns = async () => false;
  await manager.makeRoomFor({ userId: "u1", id: SOURCES_PROJECT_ID });
  assert.deepEqual(stopped, [], "a document's understanding waits for room rather than taking a researcher's runtime");
});

test("background work holds at most all but one researcher's share of the runtimes", () => {
  assert.equal(backgroundRuntimeLimit(4, 2), 2);
  assert.equal(backgroundRuntimeLimit(2, 2), 1, "never fewer than one");
  assert.equal(backgroundRuntimeLimit(null, 2), null, "no ceiling, no share");
  const manager = new RuntimeManager({ maxRunningRuntimesPerUser: 2, maxRunningRuntimes: 4 });
  manager.runtimes.set(`u1:${LEARNING_PROJECT_ID}`, {});
  manager.runtimes.set(`u2:methodeval-${"ab".repeat(12)}`, {});
  assert.throws(() => manager.enforceRuntimeCapacity({ userId: "u3", id: SOURCES_PROJECT_ID }), { code: "runtime_capacity_full" },
    "a third background runtime waits");
  assert.doesNotThrow(() => manager.enforceRuntimeCapacity({ userId: "u3", id: "paper1" }), "a researcher still opens a project");
});

test("a learning step runs in the account's learning project, made on first use, never the lesson's own project", async () => {
  /** @type {string[]} */
  const created = [];
  const projects = new Map([["default", { id: "default", userId: "u1", baseDir: "/tmp/p/default", workspaceDir: "/tmp/p/default/ws" }]]);
  const store = {
    async userById(id) { return { id }; },
    async requireProject(_user, id) {
      const project = projects.get(id);
      if (!project) throw Object.assign(new Error("missing"), { code: "project_not_found", status: 404 });
      return project;
    },
    async createProject(_user, id) {
      created.push(id);
      projects.set(id, { id, userId: "u1", baseDir: `/tmp/p/${id}`, workspaceDir: `/tmp/p/${id}/ws` });
    },
  };
  /** @type {any[]} */
  const listed = [];
  const runtime = createLearningRuntime({
    config: {}, store, runtimeManager: {}, researchSessions: {}, registry: Promise.resolve(new Map()), usageLedger: null,
    prepareContext: async () => ({}),
    agentRuns: {
      async list(project) { listed.push(project.id); return [{ id: "run_1", sessionId: "s1", dispatchId: "method-distillation-abc", status: "running" }]; },
      async existingDispatch() {},
      scheduleMonitor() {},
    },
  });
  const identity = await runtime.dispatch({
    job: { userId: "u1", projectId: "default", payload: {} }, userId: "u1", projectId: "default",
    dispatchId: "method-distillation-abc", capabilityId: "method-distillation", contractKind: "method-candidate", input: {}, question: "q",
  });
  assert.equal(identity.runId, "run_1");
  assert.deepEqual(created, [LEARNING_PROJECT_ID]);
  assert.deepEqual(listed, [LEARNING_PROJECT_ID], "the ledger read is the learning project's, not the lesson's project");
});

test("the gateway marker of a learning step names the project its runtime belongs to", async () => {
  // The first learning runs in the learning project failed in a second: the
  // marker named the lesson's project, the runtime belonged to the learning
  // project, and the gateway refused every call (model_gateway_budget_scope_invalid).
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/learningRuntime.mjs", import.meta.url), "utf8");
  const marker = source.slice(source.indexOf("issueModelGatewayBudgetMarker({"), source.indexOf("issueModelGatewayBudgetMarker({") + 400);
  assert.match(marker, /projectId: project\.id/);
  assert.doesNotMatch(marker, /projectId: job\.projectId/);
});

test("a learning step writes its input at the learning project's root, on a workspace cleared of the last step", async () => {
  // The runtime controller mounts a project's workspace root; a step scoped to
  // a subdirectory never found its own input (2026-09-21).
  const { mkdtemp, mkdir, writeFile, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(tmpdir(), "evimed-learning-"));
  try {
    const workspaceDir = path.join(root, "workspace");
    await mkdir(path.join(workspaceDir, "deliverables", "method-candidate"), { recursive: true });
    await writeFile(path.join(workspaceDir, "deliverables", "method-candidate", "SKILL.md"), "the last step's method");
    await writeFile(path.join(workspaceDir, "distillation-input.json"), "{}");
    const project = { id: LEARNING_PROJECT_ID, userId: "u1", rootDir: root, baseDir: root, workspaceDir, quotaBytes: 10_000_000 };
    const runtime = createLearningRuntime({
      config: { maxProjectBytes: 10_000_000 },
      store: { async userById(id) { return { id }; }, async requireProject() { return project; }, async createProject() {} },
      agentRuns: { async list() { return []; } },
      runtimeManager: { async reserveBoundedRuntimeSession() { throw Object.assign(new Error("stop here"), { code: "fixture_stop" }); } },
      researchSessions: {}, usageLedger: { async assertWithinLimits() { return { allowed: true }; } },
      registry: Promise.resolve(new Map([["method-distillation", { id: "method-distillation", version: "1.0.0", runtimeAgent: "evimed-method-distillation" }]])),
      prepareContext: async () => ({}),
    });
    await assert.rejects(runtime.dispatch({
      job: { userId: "u1", projectId: "default", payload: {} }, userId: "u1", projectId: "default",
      dispatchId: "method-distillation-0123abcd", capabilityId: "method-distillation", contractKind: "method-candidate",
      input: { schemaVersion: 1, trigger: "edit_diff" }, question: "q",
    }), { code: "fixture_stop" });
    assert.deepEqual((await readdir(workspaceDir)).sort(), ["distillation-input.json"], "the last step's files are gone");
    const { readFile } = await import("node:fs/promises");
    assert.match(await readFile(path.join(workspaceDir, "distillation-input.json"), "utf8"), /"trigger":"edit_diff"/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a failed learning dispatch is retried under the next attempt id; a working one is adopted", async () => {
  // Adopting a failed dispatch read the same failure back to every re-queued
  // job: one bad run was a lesson lost for good (2026-09-21).
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(tmpdir(), "evimed-learning-"));
  try {
    const project = { id: LEARNING_PROJECT_ID, userId: "u1", rootDir: root, baseDir: root, workspaceDir: path.join(root, "workspace"), quotaBytes: 10_000_000 };
    /** @param {any[]} ledger */
    const runtimeWith = (ledger) => {
      /** @type {string[]} */
      const reserved = [];
      const runtime = createLearningRuntime({
        config: { maxProjectBytes: 10_000_000 },
        store: { async userById(id) { return { id }; }, async requireProject() { return project; }, async createProject() {} },
        agentRuns: { async list() { return ledger; }, async existingDispatch() {}, scheduleMonitor() {} },
        runtimeManager: {
          async reserveBoundedRuntimeSession(_scoped, scope) { reserved.push(scope.runId); throw Object.assign(new Error("stop"), { code: "fixture_stop" }); },
          boundedRuntimeScope() { return null; },
        },
        researchSessions: {}, usageLedger: { async assertWithinLimits() { return { allowed: true }; } },
        registry: Promise.resolve(new Map([["method-distillation", { id: "method-distillation", version: "1.0.0", runtimeAgent: "evimed-method-distillation" }]])),
        prepareContext: async () => ({}),
      });
      return { runtime, reserved };
    };
    const request = { job: { userId: "u1", projectId: "default", payload: {} }, userId: "u1", projectId: "default",
      dispatchId: "method-distillation-0123abcd", capabilityId: "method-distillation", contractKind: "method-candidate", input: {}, question: "q" };

    const failed = runtimeWith([{ id: "run_old", sessionId: "s0", dispatchId: "method-distillation-0123abcd", status: "failed", startedAt: "2026-09-21T04:00:00Z" }]);
    await assert.rejects(failed.runtime.dispatch(request), { code: "fixture_stop" });
    assert.deepEqual(failed.reserved, ["method-distillation-0123abcd-a2"], "a fresh run under the next attempt id");

    const working = runtimeWith([
      { id: "run_old", sessionId: "s0", dispatchId: "method-distillation-0123abcd", status: "failed", startedAt: "2026-09-21T04:00:00Z" },
      { id: "run_new", sessionId: "s1", dispatchId: "method-distillation-0123abcd-a2", status: "running", startedAt: "2026-09-21T04:10:00Z" },
    ]);
    const adopted = await working.runtime.dispatch(request);
    assert.deepEqual(adopted, { runId: "run_new", sessionId: "s1", dispatchId: "method-distillation-0123abcd-a2" });
    assert.deepEqual(working.reserved, [], "a working attempt is never started twice");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a finished bounded run is not held back by a request whose settlement will never arrive", async () => {
  // The first successful distillation had 48 settled calls and one `uncertain`
  // (its stream was cut); both readers waited for the uncertain one to settle,
  // which it never does, so the lesson could never land (2026-09-21).
  const { readFile } = await import("node:fs/promises");
  for (const file of ["../src/learningRuntime.mjs", "../src/sourceUnderstandingRuntime.mjs"]) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.match(source, /if \(usage\.reservedCalls\) return \{ status: "pending"/, file);
    assert.doesNotMatch(source, /usage\.reservedCalls \|\| usage\.uncertain/, file);
  }
});

test("a finished step's result survives the next step's clear, outside the workspace the next run sees", () => finishedStepResultSurvivesTheNextClear("delivery-receipt.json"));

test("…and so does the result of a run that filed its receipt under its own id", async () => {
  const { receiptFileFor } = await import("@evimed/domain");
  await finishedStepResultSurvivesTheNextClear(receiptFileFor("run_a"));
});

/** @param {string} receiptAt where the finished run left its receipt: the project-wide file older runs wrote, or its own */
async function finishedStepResultSurvivesTheNextClear(receiptAt) {
  // 2026-09-21: a delivered lesson waited for its usage to settle, the next
  // step emptied the one learning workspace, and the lesson was lost to ENOENT.
  const { createHash } = await import("node:crypto");
  const { mkdtemp, mkdir, writeFile, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { RECEIPT_FORMAT_VERSION } = await import("@evimed/domain");
  const root = await mkdtemp(path.join(tmpdir(), "evimed-learning-"));
  try {
    const workspaceDir = path.join(root, "workspace");
    const project = { id: LEARNING_PROJECT_ID, userId: "u1", rootDir: root, baseDir: workspaceDir, workspaceDir,
      metaDir: path.join(root, ".openscience"), quotaBytes: 10_000_000 };
    await mkdir(project.metaDir, { recursive: true });
    await mkdir(path.join(workspaceDir, "deliverables", "lesson"), { recursive: true });
    const files = {
      "deliverables/lesson/SKILL.md": "---\nname: lesson\n---\n\n## Purpose\nA lesson.\n",
      "deliverables/lesson/method-candidate.json": JSON.stringify({ schemaVersion: 1, operation: "no_change", reason: "fixture" }),
    };
    for (const [relative, text] of Object.entries(files)) await writeFile(path.join(workspaceDir, relative), text);
    await mkdir(path.dirname(path.join(workspaceDir, receiptAt)), { recursive: true });
    await writeFile(path.join(workspaceDir, receiptAt), JSON.stringify({
      formatVersion: RECEIPT_FORMAT_VERSION, runId: "run_a", bundleVersion: "b", domainVersion: "d",
      entries: [{ deliverableId: "lesson", contractKind: "method-candidate", capability: "method-distillation",
        files: Object.entries(files).map(([relative, text]) => ({
          path: relative, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"),
        })) }],
    }));
    /** @type {any[]} newest first, as `agentRuns.list` returns it */
    const ledger = [{ id: "run_a", sessionId: "s_a", dispatchId: "method-distillation-aaaa", status: "succeeded",
      startedAt: "2026-09-21T05:00:00Z", artifacts: Object.keys(files) }];
    /** @type {string[]} */
    const reserved = [];
    const runtime = createLearningRuntime({
      config: { maxProjectBytes: 10_000_000 },
      store: { async userById(id) { return { id }; }, async requireProject() { return project; }, async createProject() {} },
      agentRuns: { async list() { return ledger; }, async existingDispatch() {}, scheduleMonitor() {} },
      runtimeManager: {
        async reserveBoundedRuntimeSession(_scoped, scope) { reserved.push(scope.runId); throw Object.assign(new Error("stop"), { code: "fixture_stop" }); },
        boundedRuntimeScope() { return null; },
      },
      researchSessions: {},
      usageLedger: {
        async assertWithinLimits() { return { allowed: true }; },
        async summaryRun() { return { settledCalls: 3, reservedCalls: 0, incompleteUsageCalls: 0, modelId: "deepseek-v4-flash" }; },
      },
      registry: Promise.resolve(new Map([["method-distillation", { id: "method-distillation", version: "1.0.0", runtimeAgent: "evimed-method-distillation" }]])),
      prepareContext: async () => ({}),
    });
    const step = (dispatchId) => ({ job: { userId: "u1", projectId: "default", payload: {} }, userId: "u1", projectId: "default",
      dispatchId, capabilityId: "method-distillation", contractKind: "method-candidate", input: {}, question: "q" });

    await assert.rejects(runtime.dispatch(step("method-distillation-bbbb")), { code: "fixture_stop" });
    assert.deepEqual(await readdir(workspaceDir), ["distillation-input.json"], "the next step starts on an empty workspace");
    const read = await runtime.readResult({ userId: "u1", projectId: "default", runId: "run_a", sessionId: "s_a",
      dispatchId: "method-distillation-aaaa", capabilityId: "method-distillation" });
    assert.equal(read.status, "succeeded", "the lesson is read from its archive");
    assert.equal(read.output.candidate.operation, "no_change");

    // A delivery emptied before the archive existed is run again, not adopted
    // into ENOENT for every retry.
    ledger.unshift({ id: "run_c", sessionId: "s_c", dispatchId: "method-distillation-cccc", status: "succeeded",
      startedAt: "2026-09-21T05:30:00Z", artifacts: [] });
    ledger.unshift({ id: "run_d", sessionId: "s_d", dispatchId: "method-distillation-dddd", status: "failed", startedAt: "2026-09-21T05:40:00Z" });
    await assert.rejects(runtime.readResult({ userId: "u1", projectId: "default", runId: "run_c", sessionId: "s_c",
      dispatchId: "method-distillation-cccc", capabilityId: "method-distillation" }), { code: "learning_result_missing" });
    await assert.rejects(runtime.dispatch(step("method-distillation-cccc")), { code: "fixture_stop" });
    assert.deepEqual(reserved, ["method-distillation-bbbb", "method-distillation-cccc-a2"]);
    // …while one whose archive is there is still adopted, never paid for twice.
    assert.deepEqual(await runtime.dispatch(step("method-distillation-aaaa")),
      { runId: "run_a", sessionId: "s_a", dispatchId: "method-distillation-aaaa" });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

// A name a client chose is never a waiver (follow-up to the review of 「循证进化」, 2026-10-05, B1). `acceptance-*`, `audit-*`
// and `eval-method-*` are typed by the account that makes the project — or derived from the title it gives it — so they
// are the platform's own only for an operator. (A throwaway account an acceptance driver registers is an ordinary account: its
// `acceptance-x` project is charged, counted and takes a runtime slot like any researcher's.)
const accounts = { operatorUsers: ["operator"] };

test("a self-measurement name is internal only for the accounts that may hold one", () => {
  for (const id of ["acceptance-meta-analysis", "audit-worker-probe", "eval-method-release"]) {
    assert.equal(isInternalProjectOf(accounts, "operator", id), true, `${id} for an operator`);
    assert.equal(isInternalProjectOf(accounts, "researcher", id), false, `${id} for anyone else is an ordinary project`);
    assert.equal(isInternalProjectOf({ operatorUsers: [] }, "researcher", id), false);
    assert.equal(isInternalProjectOf({ operatorUsers: [] }, "", id), false, "no owner, no waiver");
    // A throwaway driver account is nobody's waiver, whatever it is called.
    assert.equal(isInternalProjectOf(accounts, "acc-202610250907-ababab", id), false, `${id} for a driver's throwaway account`);
  }
  // With no operator named, nobody matches, not even an empty id.
  assert.equal(isMeasurementAccount({ operatorUsers: [] }, ""), false);
  assert.equal(isMeasurementAccount({}, "operator"), false);
  assert.equal(isMeasurementAccount(accounts, "operator"), true);
  assert.equal(isMeasurementAccount(accounts, "operator2"), false);
  // What the server makes itself stays internal by name for any owner — and cannot be typed.
  for (const id of [LEARNING_PROJECT_ID, SOURCES_PROJECT_ID, FRONTIER_PROJECT_ID, EVIDENCE_PROJECT_ID, `methodeval-${"0a".repeat(12)}`]) {
    assert.equal(isInternalProjectOf(accounts, "researcher", id), true, id);
    assert.equal(isReservedProjectId(id), true, `${id} is refused at creation`);
  }
  for (const id of ["acceptance-x", "audit-x", "eval-method-x", "default"]) assert.equal(isReservedProjectId(id), false, id);
  assert.equal(isInternalProjectOf(accounts, "researcher", "default"), false);
});

test("an ordinary account's acceptance-x project takes its runtime slot like any other; an operator's does not", () => {
  const config = { maxRunningRuntimesPerUser: 2, maxRunningRuntimes: 8, ...accounts };
  const manager = new RuntimeManager(config);
  manager.runtimes.set("researcher:acceptance-x", {});
  manager.runtimes.set("researcher:default", {});
  assert.equal(manager.runtimeCountForUser("researcher"), 2, "both count against the researcher's ceiling");
  assert.throws(() => manager.enforceRuntimeCapacity({ userId: "researcher", id: "third" }), { code: "runtime_limit_exceeded" });
  assert.equal(manager.backgroundRuntimeCount(), 0, "and neither is background work");
  for (const userId of ["operator"]) {
    const own = new RuntimeManager(config);
    own.runtimes.set(`${userId}:acceptance-x`, {});
    own.runtimes.set(`${userId}:default`, {});
    assert.equal(own.runtimeCountForUser(userId), 1, `${userId}: the measurement project takes no slot`);
    assert.equal(own.backgroundRuntimeCount(), 1);
    assert.doesNotThrow(() => own.enforceRuntimeCapacity({ userId, id: "second" }));
  }
});

// 2026-10-05 (evidence-flywheel B7): `evimed-evidence` is the platform programme's project (the publisher account's) and the project an
// account's own zone upkeep is booked to. It must be in every list `evimed-frontier` is in, or one of the exclusions it exists for
// (learning, memory, 「与你相关」, capsule export, a researcher's runtime slot, the project ceiling) silently does not apply.
test("the evidence project is internal in every exclusion list the frontier project is in", async () => {
  const { learnedMethodFamilyForRuntime } = await import("../src/learnedMethodMount.mjs");
  // The platform's own method-free runtimes: no researcher's learned method is mounted into them.
  for (const projectId of [LEARNING_PROJECT_ID, SOURCES_PROJECT_ID, FRONTIER_PROJECT_ID, EVIDENCE_PROJECT_ID]) assert.equal(learnedMethodFamilyForRuntime({ projectId }), null, projectId);
  assert.equal(learnedMethodFamilyForRuntime({ projectId: "default" }), "research");
  // A researcher can never create one by typing it, for the publisher or for themselves.
  assert.equal(isReservedProjectId(EVIDENCE_PROJECT_ID), true);
  // The walk that makes a new list impossible to forget: every source file that names the frontier project as a member of a list
  // names the evidence project too; the files that use it as the feed's own are the only exceptions, and are named.
  const { readdir, readFile } = await import("node:fs/promises");
  const directory = new URL("../src/", import.meta.url);
  const feedOnly = new Set(["frontierService.mjs", "frontierWorker.mjs"]);
  const naming = [];
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".mjs")) continue;
    const text = await readFile(new URL(name, directory), "utf8");
    if (!/\bFRONTIER_PROJECT_ID\b/.test(text)) continue;
    naming.push(name);
    if (!feedOnly.has(name)) assert.match(text, /\bEVIDENCE_PROJECT_ID\b/, `${name} lists the frontier project without the evidence project`);
  }
  assert.ok(naming.length >= 4, `the walk found ${naming.length} files that name the frontier project; it is wrong, not the source`);
});

test("the evidence project's runtime takes no researcher's slot, and background work waits for room instead", async () => {
  const manager = new RuntimeManager({ maxRunningRuntimesPerUser: 2, maxRunningRuntimes: 4 });
  manager.runtimes.set("publisher:default", { project: { userId: "publisher", id: "default" } });
  manager.runtimes.set(`publisher:${EVIDENCE_PROJECT_ID}`, { project: { userId: "publisher", id: EVIDENCE_PROJECT_ID } });
  assert.equal(manager.runtimeCountForUser("publisher"), 1, "only the researcher-shaped project counts against a per-user ceiling");
  assert.equal(manager.backgroundRuntimeCount(), 1);
  assert.equal(manager.isBackgroundProject("anyone", EVIDENCE_PROJECT_ID), true);
  assert.equal(manager.isBackgroundProject("anyone", "evimed-evidence-notes"), false, "a lookalike name is an ordinary project");
  /** @type {string[]} */
  const stopped = [];
  manager.stopIdleRuntime = async (project) => { stopped.push(project.id); };
  manager.runtimeBusy = async () => false;
  manager.hasRunningRuns = async () => false;
  await manager.makeRoomFor({ userId: "publisher", id: EVIDENCE_PROJECT_ID });
  assert.deepEqual(stopped, [], "the programme never stops a researcher's idle runtime to start");
  // The global share background work may hold: all but one researcher's.
  const full = new RuntimeManager({ maxRunningRuntimesPerUser: 2, maxRunningRuntimes: 4 });
  full.runtimes.set(`u1:${LEARNING_PROJECT_ID}`, {});
  full.runtimes.set(`u2:${FRONTIER_PROJECT_ID}`, {});
  assert.throws(() => full.enforceRuntimeCapacity({ userId: "publisher", id: EVIDENCE_PROJECT_ID }), { code: "runtime_capacity_full" }, "a third background runtime waits");
  assert.doesNotThrow(() => full.enforceRuntimeCapacity({ userId: "someone", id: "default" }), "a researcher still opens a project");
});
