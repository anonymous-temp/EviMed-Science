import { awaitBackgroundMonitor } from "./helpers/awaitBackgroundMonitor.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { carriesPlatformContext, receiptFileFor } from "@evimed/domain";
import { UNCAPPED_CNY } from "../src/boundedRunBudget.mjs";
import { createSourceUnderstandingRuntime, sourceUnderstandingBudget, sourceRunProject } from "../src/sourceUnderstandingRuntime.mjs";
import { AgentRunStore } from "../src/agentRuns.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "source-runtime-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const project = { id: "project-one", userId: "user-one", rootDir: root, baseDir: root,
    workspaceDir: root, metaDir: path.join(root, ".openscience"), activeWorkspace: "initial" };
  // The account's sources project, where every understanding run happens.
  const homeRoot = path.join(root, "evimed-sources");
  const home = { id: "evimed-sources", userId: project.userId, rootDir: homeRoot, baseDir: path.join(homeRoot, "workspace"),
    workspaceDir: path.join(homeRoot, "workspace"), metaDir: path.join(homeRoot, ".openscience"), activeWorkspace: "" };
  await mkdir(home.baseDir, { recursive: true });
  const job = { id: "job-one", userId: project.userId, projectId: project.id, leaseToken: "lease-one",
    payload: { sourceId: `src_${"a".repeat(32)}`, sourceGeneration: 1, accountCreatedAt: "account-one" } };
  const source = { id: job.payload.sourceId, projectId: project.id, payload: { generation: 1, status: "parsing", analysis: {} } };
  const input = { sourceId: source.id, generation: 1, text: "Preserved source text", depth: "structured" };
  const request = { userId: project.userId, projectId: project.id, dispatchId: `source-understanding-${"b".repeat(32)}`,
    job, input, question: "Read source-understanding-input.json and deliver source-understanding.json." };
  const calls = [];
  const state = { current: true, bound: null, scope: null, runs: [], owner: true };
  const config = { sourceUnderstandingRunLimitCny: 3, sourceUnderstandingDailyLimitCny: 10,
    sourceUnderstandingWeeklyLimitCny: 50, userDailySpendLimit: 2, userWeeklySpendLimit: 20,
    deepseekModel: "deepseek-v4-pro", modelGatewaySigningSecret: "fixture-signing-secret-at-least-32-characters" };
  const dependencies = {
    config,
    store: { userById: async () => ({ id: project.userId }),
      requireProject: async (_user, id) => (id === home.id ? home : project), createProject: async () => {} },
    sources: {
      get: async () => source,
      withAttemptCleanup: async (_job, operation) => operation(),
      withIngestionLease: async (_job, operation) => {
        calls.push("lease");
        if (!state.current) throw Object.assign(new Error("stale source lease"), { code: "source_generation_stale" });
        const result = await operation();
        if (!state.current) throw Object.assign(new Error("stale source lease"), { code: "source_generation_stale" });
        return result;
      },
      bindUnderstandingRun: async (_job, binding) => {
        calls.push("bind");
        state.bound = { ...binding, id: binding.runId };
        source.payload.analysis.run = state.bound;
        return source;
      },
      bindUnderstandingLaunch: async (_job, launch) => { calls.push("launch"); source.payload.analysis.launch = launch; },
      understandingLaunchForDispatch: async (_userId, _projectId, dispatchId) => state.owner
        && source.payload.analysis.launch?.dispatchId === dispatchId ? source.payload.analysis.launch : null,
      understandingRunForRun: async (_userId, _projectId, runId) => state.owner && state.bound?.id === runId ? state.bound : null,
    },
    agentRuns: {
      list: async () => state.runs,
      existingDispatch: async (_project, run) => { calls.push("recover"); return run; },
      scheduleMonitor: () => calls.push("monitor"),
      dispatch: async (scoped, args, send) => {
        calls.push("dispatch");
        state.dispatchStartedAt = Date.now();
        const run = { id: "run-one", sessionId: args.sessionId, dispatchId: args.dispatchId,
          status: "running", dispatchStatus: "dispatching", artifacts: [], kernelRequestIds: ["request-one"] };
        state.runs.push(run);
        try {
          await send({ sessionId: args.sessionId }, run);
          run.dispatchStatus = "accepted";
        } catch (error) {
          run.status = error.definitivelyRejected ? "failed" : "running";
          run.dispatchStatus = error.definitivelyRejected ? "rejected" : "unknown";
          throw error;
        }
        assert.equal(scoped.id, home.id, "the run is dispatched in the sources project");
        assert.equal(scoped.workspaceDir, sourceRunProject(home, state.bound).workspaceDir);
        return run;
      },
      cancelSession: async (_project, sessionId) => { calls.push(`cancel-ledger:${sessionId}`); },
    },
    runtimeManager: {
      reserveBoundedRuntimeSession: async (_project, scope) => {
        calls.push("reserve"); state.scope = scope;
        return { id: "session-one" };
      },
      dispatchPrompt: async (_project, _session, args) => {
        calls.push("prompt");
        assert.equal(args.allowBounded, true);
        assert.equal(args.model, "deepseek/deepseek-v4-pro");
        assert.ok(!args.text.includes(input.text));
        // The brief is the platform's, and says so by its own tag — not only
        // by the budget marker (2026-09-26 audit, M-2).
        assert.match(args.text, new RegExp(`<evimed-source-understanding>${request.dispatchId}</evimed-source-understanding>`));
        assert.equal(carriesPlatformContext(args.text.replace(/<evimed-budget-scope>[^<]*<\/evimed-budget-scope>/, "")), true);
        return { accepted: true };
      },
      boundedRuntimeScope: () => state.scope,
      endBoundedRuntime: async (_project, id) => {
        calls.push(`release:${id}`);
        if (state.scope?.runId === id) state.scope = null;
      },
      cancelRuntimeSession: async (_project, id) => calls.push(`cancel-kernel:${id}`),
    },
    researchSessions: { put: async () => calls.push("session") },
    registry: Promise.resolve({ get: () => ({ id: "source-understanding", version: "1.0.0", runtimeAgent: "evimed-source-understanding", skill: "source-understanding" }) }),
    usageLedger: {
      assertWithinLimits: async () => calls.push("budget"),
      summaryRun: async (_userId, runId) => {
        assert.equal(runId, request.dispatchId);
        return { currency: "CNY", providerId: "deepseek", modelId: "deepseek-v4-pro", actualCost: 0.031,
          inputTokens: 130, outputTokens: 47, settledCalls: 1, reservedCalls: 0, uncertain: 0 };
      },
    },
    prepareContext: async scoped => {
      calls.push("prepare"); assert.equal(scoped.baseDir, scoped.workspaceDir);
      return { system: "managed context" };
    },
    cleanup: async () => calls.push("cleanup"),
  };
  return { project, home, job, request, input, source, state, dependencies, calls,
    runtime: createSourceUnderstandingRuntime(dependencies) };
}

test("source understanding's own caps count its own spend; the account's caps cover everything", () => {
  const config = { sourceUnderstandingRunLimitCny: 3, sourceUnderstandingDailyLimitCny: 10,
    sourceUnderstandingWeeklyLimitCny: 50, userDailySpendLimit: 2, userWeeklySpendLimit: 20 };
  assert.deepEqual(sourceUnderstandingBudget(config), {
    own: { dailyLimit: 10, weeklyLimit: 50, purposes: ["source-understanding"] },
    account: { dailyLimit: 2, weeklyLimit: 20 },
    scope: { dailyLimit: 2, weeklyLimit: 20, runLimit: 3 },
  });
  // Zero is no cap — the default since 2026-09-21 — and crosses the signed
  // boundary as a figure no run reaches.
  const open = sourceUnderstandingBudget({});
  assert.deepEqual(open.own, { dailyLimit: 0, weeklyLimit: 0, purposes: ["source-understanding"] });
  assert.deepEqual(open.account, { dailyLimit: 0, weeklyLimit: 0 });
  assert.deepEqual(open.scope, { dailyLimit: UNCAPPED_CNY, weeklyLimit: UNCAPPED_CNY, runLimit: UNCAPPED_CNY });
  for (const value of [-1, NaN, Infinity, "3"]) assert.throws(() => sourceUnderstandingBudget({ ...config, sourceUnderstandingRunLimitCny: value }), { code: "source_understanding_budget_invalid" });
});

test("actual dispatch freezes input, binds before preparation, rechecks lease and uses the bounded gateway", async t => {
  const f = await fixture(t);
  const result = await f.runtime.dispatch(f.request);
  assert.equal(result.runId, "run-one");
  assert.equal(f.calls.filter(value => value === "prompt").length, 1);
  assert.ok(f.calls.indexOf("bind") < f.calls.indexOf("prepare"));
  assert.ok(f.calls.slice(f.calls.indexOf("prepare") + 1, f.calls.indexOf("prompt")).includes("lease"));
  const scoped = sourceRunProject(f.home, f.state.bound);
  assert.deepEqual(JSON.parse(await readFile(path.join(scoped.workspaceDir, "source-understanding-input.json"), "utf8")), f.input);
  // One named workspace directly under the sources project's root — the only
  // depth the runtime controller mounts — and nothing in the researcher's own
  // project (2026-09-21: the old three-deep scope was never mounted).
  assert.equal(path.dirname(scoped.workspaceDir), f.home.baseDir);
  assert.equal(scoped.activeWorkspace, path.basename(scoped.workspaceDir));
  assert.match(scoped.activeWorkspace, /^[a-zA-Z0-9][a-zA-Z0-9_. -]{0,127}$/);
  await assert.rejects(readFile(path.join(f.project.baseDir, "knowledge-base", ".evimed-derived")), { code: "ENOENT" });
  assert.equal(f.state.scope.runId, f.request.dispatchId);
  // The run's own cap, and the account's daily cap beside it: the gateway
  // applies both to every request, so neither is folded into the other.
  assert.equal(f.state.scope.runLimit, 3);
  assert.equal(f.state.scope.dailyLimit, 2);
});

test("reclaimed and unknown dispatches never reserve or send a second request", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  f.state.runs[0].dispatchStatus = "unknown";
  f.project.activeWorkspace = "new-workspace";
  f.job.leaseToken = "replacement-lease";
  f.calls.length = 0;
  assert.equal((await f.runtime.dispatch(f.request)).runId, "run-one");
  assert.equal(f.calls.includes("reserve"), false);
  assert.equal(f.calls.includes("budget"), false);
  assert.equal(f.calls.includes("prompt"), false);
  assert.equal(f.state.bound.workspaceName, "initial");
  f.state.bound = null;
  f.source.payload.analysis.run = null;
  assert.equal((await f.runtime.dispatch(f.request)).runId, "run-one");
  const result = await f.runtime.readResult({ ...f.request, runId: "run-one", sessionId: "session-one" });
  assert.equal(result.status, "pending");
  assert.equal(f.calls.includes("reserve"), false);
  f.state.bound = null;
  f.source.payload.analysis.run = null;
  f.source.payload.analysis.launch = null;
  await assert.rejects(f.runtime.dispatch(f.request), { code: "source_understanding_run_failed" });
});

test("budget rejection and oversized input spend nothing", async t => {
  const f = await fixture(t);
  f.dependencies.usageLedger.assertWithinLimits = async () => { throw Object.assign(new Error("no budget"), { code: "usage_budget_exceeded" }); };
  await assert.rejects(f.runtime.dispatch(f.request), { code: "usage_budget_exceeded" });
  assert.equal(f.calls.includes("reserve"), false);
  await assert.rejects(f.runtime.dispatch({ ...f.request, input: { text: "x".repeat(8 * 1024 * 1024) } }), { code: "source_understanding_input_too_large" });
  assert.equal(f.calls.includes("prompt"), false);
});

test("source supersession during slow context preparation cannot send a model prompt", async t => {
  const f = await fixture(t);
  f.dependencies.prepareContext = async () => { f.state.current = false; return { system: "stale" }; };
  const runtime = createSourceUnderstandingRuntime(f.dependencies);
  const result = await runtime.dispatch(f.request);
  assert.equal(result.runId, "run-one");
  assert.equal(f.state.runs[0].status, "failed");
  assert.equal(f.calls.includes("prompt"), false);
  assert.ok(f.calls.includes(`release:${f.request.dispatchId}`));
});

test("failure cleanup cannot use an old account's path or scope after replacement", async t => {
  const f = await fixture(t);
  f.dependencies.prepareContext = async () => { f.state.current = false; return { system: "stale" }; };
  f.dependencies.sources.withAttemptCleanup = async () => {
    throw Object.assign(new Error("account replaced"), { code: "source_account_changed" });
  };
  await assert.rejects(createSourceUnderstandingRuntime(f.dependencies).dispatch(f.request), { code: "source_account_changed" });
  assert.equal(f.calls.some(value => value.startsWith("release:") || value === "cleanup" || value === "prompt"), false);
});

test("a late source completion or cancellation cannot release a newer scope", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  f.state.scope = { runId: "new-bounded-run" };
  f.calls.length = 0;
  assert.equal(await f.runtime.complete(f.home, f.state.runs[0]), true);
  await f.runtime.cancel({ ...f.request, runId: "run-one", sessionId: "session-one" });
  assert.equal(f.calls.some(value => value.startsWith("release:") || value.startsWith("cancel-kernel:")), false);
  assert.ok(f.calls.includes("cancel-ledger:session-one"));
  f.state.owner = false;
  f.calls.length = 0;
  // A run in a researcher's project is never an understanding run to release.
  assert.equal(await f.runtime.complete(f.project, f.state.runs[0]), false);
  assert.equal(await f.runtime.cancel({ ...f.request, runId: "run-one", sessionId: "session-one" }), false);
  assert.deepEqual(f.calls, []);
  // The sources project's own run releases the runtime it holds, and only its own.
  f.state.scope = { runId: f.request.dispatchId };
  assert.equal(await f.runtime.complete(f.home, f.state.runs[0]), true);
  assert.deepEqual(f.calls, [`release:${f.request.dispatchId}`]);
});

test("a protected launch without a run stops explicitly instead of spending again or waiting forever", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  f.state.runs = [];
  f.state.bound = null;
  f.source.payload.analysis.run = null;
  f.calls.length = 0;
  await assert.rejects(f.runtime.dispatch(f.request), { code: "source_understanding_run_failed" });
  assert.ok(f.calls.includes(`release:${f.request.dispatchId}`));
  assert.ok(f.calls.includes("cleanup"));
  assert.equal(f.calls.includes("prompt"), false);
  assert.equal(f.calls.includes("reserve"), false);
});

test("a run a researcher's start ended reads as yielded, whatever status it was closed with, and an ordinary end does not", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const identity = { ...f.request, runId: "run-one", sessionId: "session-one" };
  f.state.runs[0].status = "canceled";
  f.state.runs[0].errorCode = "runtime_yielded";
  assert.deepEqual(await f.runtime.readResult(identity), { status: "canceled", yielded: true });
  f.state.runs[0].status = "failed";
  assert.deepEqual(await f.runtime.readResult(identity), { status: "failed", yielded: true });
  f.state.runs[0].errorCode = "runtime_canceled";
  assert.deepEqual(await f.runtime.readResult(identity), { status: "failed" });
});

test("a launch that failed behind a retirement releases its intent and waits; behind anything else it fails as before", async t => {
  for (const yielded of [true, false]) {
    const f = await fixture(t);
    const released = [];
    f.dependencies.sources.releaseYieldedUnderstanding = async (_job, run) => { released.push(run.dispatchId); };
    f.dependencies.runtimeManager.wasYielded = () => yielded;
    // The launch is bound and the run was never recorded: the session write fails.
    f.dependencies.researchSessions.put = async () => { throw Object.assign(new Error("the runtime went away"), { code: "runtime_session_error" }); };
    await assert.rejects(createSourceUnderstandingRuntime(f.dependencies).dispatch(f.request),
      { code: yielded ? "runtime_yielded" : "runtime_session_error" });
    assert.deepEqual(released, yielded ? [f.request.dispatchId] : []);
  }
});

test("launch-only cancellation requires its protected session and cannot stop a newer scope", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  f.state.bound = null;
  f.source.payload.analysis.run = null;
  f.state.runs = [];
  f.calls.length = 0;
  assert.equal(await f.runtime.cancel({ ...f.request, runId: null, sessionId: "wrong-session" }), false);
  assert.deepEqual(f.calls, []);
  assert.equal(await f.runtime.cancel({ ...f.request, runId: null, sessionId: "session-one" }), true);
  assert.ok(f.calls.includes(`release:${f.request.dispatchId}`));
});

/** @param {any} f @param {string} [receiptAt] where the run left its receipt: the project-wide file older runs wrote, or its own */
async function acceptedFiles(f, receiptAt = "delivery-receipt.json") {
  const scoped = sourceRunProject(f.home, f.state.bound);
  const directory = path.join(scoped.workspaceDir, "deliverables", "source-package");
  await mkdir(directory, { recursive: true });
  const output = { summary: "Actual accepted source result" };
  const files = [];
  for (const [name, value] of [["source-understanding-input.json", f.input], ["source-understanding.json", output]]) {
    const content = Buffer.from(JSON.stringify(value));
    const relative = `deliverables/source-package/${name}`;
    await writeFile(path.join(scoped.workspaceDir, relative), content);
    files.push({ path: relative, bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") });
  }
  await mkdir(path.dirname(path.join(scoped.workspaceDir, receiptAt)), { recursive: true });
  await writeFile(path.join(scoped.workspaceDir, receiptAt), JSON.stringify({ formatVersion: 1,
    runId: "kernel-run-one", bundleVersion: "1.0.0", domainVersion: "1.0.0", entries: [{
      deliverableId: "source-package", contractKind: "source-understanding", capability: "source-understanding",
      files, acceptedAt: new Date().toISOString(), attempt: 1, notices: [],
    }] }));
  f.state.runs[0].status = "succeeded";
  f.state.runs[0].artifacts = files.map(file => file.path);
  return { scoped, output, outputFile: path.join(directory, "source-understanding.json") };
}

test("result reads the owned accepted bytes and actual usage after active workspace changes", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const { output } = await acceptedFiles(f);
  f.project.workspaceDir = path.join(f.project.baseDir, "different-active-workspace");
  const result = await f.runtime.readResult({ ...f.request, runId: "run-one", sessionId: "session-one" });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.output, output);
  assert.equal(result.usage.inputTokens, 130);
  assert.equal(result.usage.modelId, "deepseek-v4-pro");
});

test("the receipt a run filed under its own id vouches for the understanding; another run's does not", async t => {
  // A run's receipt is its own file (`receiptFileFor`), not the project-wide
  // file every run of a workspace used to share.
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const identity = { ...f.request, runId: "run-one", sessionId: "session-one" };
  await acceptedFiles(f, receiptFileFor("run-two"));
  const strangers = await f.runtime.readResult(identity);
  assert.equal(strangers.status, "succeeded");
  assert.equal(strangers.verification, "unverified", "the other run's receipt vouches for nothing here, and the understanding is still read");
  await acceptedFiles(f, receiptFileFor("run-one"));
  const own = await f.runtime.readResult(identity);
  assert.equal(own.status, "succeeded");
  assert.equal(own.verification, undefined);
});

test("a receipt that no longer vouches for the package labels the understanding unverified; it never withholds it", async t => {
  // 2026-10-04: a receipt is our own record of what was graded. It used to
  // refuse an understanding for every way it could disagree with the files —
  // changed bytes, no listing, no receipt — and the uploaded document then had
  // none. What guards what a document is understood to say is the contract
  // validator against the frozen input; the receipt only labels.
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const { scoped, outputFile, output } = await acceptedFiles(f);
  const identity = { ...f.request, runId: "run-one", sessionId: "session-one" };
  // Vouched for: no label at all.
  const graded = await f.runtime.readResult(identity);
  assert.equal(graded.status, "succeeded");
  assert.equal(graded.verification, undefined);

  // The bytes changed after acceptance: the file as it is now is what is read.
  await writeFile(outputFile, '{"summary":"changed"}');
  const changed = await f.runtime.readResult(identity);
  assert.equal(changed.status, "succeeded");
  assert.deepEqual(changed.output, { summary: "changed" });
  assert.equal(changed.verification, "unverified");

  // The run's record lists nothing: the files are on disk all the same.
  await writeFile(outputFile, JSON.stringify(output));
  f.state.runs[0].artifacts = [];
  const unlisted = await f.runtime.readResult(identity);
  assert.equal(unlisted.status, "succeeded");
  assert.deepEqual(unlisted.output, output);
  assert.equal(unlisted.verification, undefined, "the receipt still vouches for the bytes, wherever they are listed");

  // No receipt at all, or one that cannot be read, or one that names another package.
  const receipt = path.join(scoped.workspaceDir, "delivery-receipt.json");
  const kept = await readFile(receipt, "utf8");
  await rm(receipt);
  assert.equal((await f.runtime.readResult(identity)).verification, "unverified");
  await writeFile(receipt, "{ not json");
  assert.equal((await f.runtime.readResult(identity)).verification, "unverified");
  const other = JSON.parse(kept);
  other.entries[0].capability = "another-capability";
  other.entries[0].contractKind = "another-contract";
  await writeFile(receipt, JSON.stringify(other));
  const named = await f.runtime.readResult(identity);
  assert.equal(named.status, "succeeded");
  assert.equal(named.verification, "unverified");
  assert.deepEqual(named.output, output);
});

test("only an understanding that is not there fails, and a link out of the run's workspace never passes the path guard", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const { outputFile } = await acceptedFiles(f);
  const identity = { ...f.request, runId: "run-one", sessionId: "session-one" };
  await rm(outputFile);
  await assert.rejects(f.runtime.readResult(identity), { code: "source_understanding_output_missing" });
  // The preserved copy of the input is bookkeeping: the control plane judges
  // the output against its own frozen input, so a package without the copy is
  // an unverified understanding, not a failure.
  const scoped = sourceRunProject(f.home, f.state.bound);
  await writeFile(outputFile, JSON.stringify({ summary: "Actual accepted source result" }));
  await rm(path.join(scoped.workspaceDir, "deliverables/source-package/source-understanding-input.json"));
  const withoutInput = await f.runtime.readResult(identity);
  assert.equal(withoutInput.status, "succeeded");
  assert.equal(withoutInput.verification, "unverified");
  // A symlink is not the file: the guard refuses it whatever the receipt says.
  await rm(outputFile);
  const outside = path.join(f.project.rootDir, "outside.json");
  await writeFile(outside, '{}');
  await symlink(outside, outputFile);
  await assert.rejects(f.runtime.readResult(identity));
});

test("a settled receipt with missing token accounting is recorded as usage not known, never refused or invented", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const { output } = await acceptedFiles(f);
  const identity = { ...f.request, runId: "run-one", sessionId: "session-one" };
  const summary = f.dependencies.usageLedger.summaryRun;
  f.dependencies.usageLedger.summaryRun = async (...args) => ({ ...await summary(...args), incompleteUsageCalls: 1 });
  const incomplete = await f.runtime.readResult(identity);
  assert.equal(incomplete.status, "succeeded");
  assert.deepEqual(incomplete.output, output);
  assert.equal(incomplete.usage, null);
  f.dependencies.usageLedger.summaryRun = async () => ({ settledCalls: 0, reservedCalls: 0 });
  assert.equal((await f.runtime.readResult(identity)).usage, null, "no settled call at all is not known either");
  // A request still in flight is waited for, as before.
  f.dependencies.usageLedger.summaryRun = async () => ({ settledCalls: 1, reservedCalls: 1, modelId: "m" });
  assert.deepEqual(await f.runtime.readResult(identity), { status: "pending", reason: "source_usage_unsettled" });
});

test("a replaced source-directory ancestor cannot redirect a receipt read outside its owned tree", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const { scoped } = await acceptedFiles(f);
  // The run's own directory is the one component a replacement could swap.
  const replacement = path.join(f.home.rootDir, "replacement-source-directory");
  await rename(scoped.workspaceDir, replacement);
  await symlink(replacement, scoped.workspaceDir);
  await assert.rejects(f.runtime.readResult({ ...f.request, runId: "run-one", sessionId: "session-one" }), { code: "path_forbidden" });
});

test("AgentRunStore recovery passes the durable source workspace into the actual monitor after restart", async t => {
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  await mkdir(f.home.metaDir, { recursive: true });
  const session = { sessionId: "session-one", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const sessions = { get: async () => session };
  const first = new AgentRunStore(sessions, { model: "deepseek/deepseek-v4-pro", id: () => "run-one" });
  await first.createRun(f.home, session, { dispatchId: f.request.dispatchId });
  const observed = [];
  const recovered = new AgentRunStore(sessions, { model: "deepseek/deepseek-v4-pro", monitorMaxPolls: 1,
    monitorIntervalMs: 1, resolveRunProject: (project, run) => f.runtime.resolveRunProject(project, run),
    readSessionHistory: async project => { observed.push(project.workspaceDir); return []; },
  });
  const changed = { ...f.home, activeWorkspace: "replacement", workspaceDir: path.join(f.home.baseDir, "replacement") };
  await recovered.recover(changed);
  await awaitBackgroundMonitor(Promise.all([...recovered.monitors.values()].map(monitor => monitor.promise)));
  assert.ok(observed.length > 0);
  assert.ok(observed.every(root => root === sourceRunProject(f.home, f.state.bound).workspaceDir));
  assert.equal(await f.runtime.resolveRunProject(changed, { id: "unbound", agentId: "source-understanding" }), null);
  f.state.bound.sourceStatus = "canceled";
  assert.equal(await f.runtime.resolveRunProject(changed, f.state.runs[0]), null);
  // A researcher's own project resolves to itself: none of its runs are understanding runs.
  const ordinary = { id: "ordinary", agentId: "clinical-evidence-synthesis" };
  assert.equal(await f.runtime.resolveRunProject(f.project, ordinary), f.project);
});

for (const entry of ["adoptRunningRuns", "existingDispatch", "adoptRuntimeTurns"]) {
  for (const denied of [false, true]) test(`${entry} ${denied ? "refuses denied source ownership" : "resumes the saved source workspace"}`, async t => {
    const f = await fixture(t);
    await f.runtime.dispatch(f.request);
    await mkdir(f.home.metaDir, { recursive: true });
    const session = { sessionId: "session-one", mode: "specialist", agentId: "source-understanding",
      agentVersion: "1.0.0", runtimeAgent: "evimed-source-understanding" };
    const sessions = { get: async () => session };
    const creator = new AgentRunStore(sessions, { model: "deepseek/deepseek-v4-pro", id: () => "run-one" });
    await creator.reserveRun(f.home, session, { dispatchId: f.request.dispatchId, kernelRequestIds: ["request-one"] });
    const observed = [];
    let resolutions = 0;
    const restarted = new AgentRunStore(sessions, { model: "deepseek/deepseek-v4-pro", monitorMaxPolls: 1,
      monitorIntervalMs: 1, resolveRunProject: (project, run) => {
        resolutions++;
        return f.runtime.resolveRunProject(project, run);
      },
      readSessionHistory: async project => { observed.push(project.workspaceDir); return []; },
    });
    const changed = { ...f.home, activeWorkspace: "replacement", workspaceDir: path.join(f.home.baseDir, "replacement") };
    if (denied) {
      f.state.bound.sourceStatus = "canceled";
      f.state.bound.recoverable = false;
    }
    if (entry === "adoptRunningRuns") {
      const result = await restarted.adoptRunningRuns([changed]);
      assert.equal(result.adopted, denied ? 0 : 1);
    } else if (entry === "existingDispatch") {
      await restarted.existingDispatch(changed, (await restarted.list(changed))[0]);
    } else {
      await restarted.adoptRuntimeTurns(changed, session.sessionId, {
        sessionId: session.sessionId, turns: [{ turn: 1, startSeq: 1, time: Date.now() }],
        messages: [{ seq: 1, turnStartSeq: 1, role: "user", source: "user", sourceRequestId: "request-one",
          parts: [{ type: "text", text: "Read the frozen source." }] }],
      });
    }
    await awaitBackgroundMonitor(Promise.all([...restarted.monitors.values()].map(monitor => monitor.promise)));
    assert.ok(resolutions > 0, "the actual recovery entry must consult durable ownership");
    if (denied) {
      assert.deepEqual(observed, [], "denied ownership must precede history reads and reconciliation");
      assert.equal(restarted.monitors.size, 0);
      assert.equal((await restarted.list(changed))[0].dispatchStatus, "dispatching");
      assert.equal((await restarted.list(changed))[0].status, "running");
    } else {
      assert.ok(observed.length > 0);
      assert.ok(observed.every(root => root === sourceRunProject(f.home, f.state.bound).workspaceDir));
    }
  });
}

test("the sources project keeps a bounded number of finished runs' workspaces", async t => {
  const f = await fixture(t);
  for (let index = 0; index < 55; index += 1) {
    const name = `src_${"c".repeat(32)}-g${index + 1}-${String(index).padStart(24, "0")}`;
    await mkdir(path.join(f.home.baseDir, name), { recursive: true });
    const at = new Date(Date.UTC(2026, 8, 1) + index * 60_000);
    await utimes(path.join(f.home.baseDir, name), at, at);
  }
  await mkdir(path.join(f.home.baseDir, "unrelated"), { recursive: true });
  await f.runtime.dispatch(f.request);
  const entries = await readdir(f.home.baseDir);
  const kept = entries.filter(name => name.startsWith("src_"));
  assert.equal(kept.length, 50, "the newest finished ones and the run just started");
  assert.ok(kept.includes(sourceRunProject(f.home, f.state.bound).activeWorkspace));
  assert.equal(kept.includes(`src_${"c".repeat(32)}-g1-${"0".repeat(24)}`), false, "the oldest went first");
  assert.ok(entries.includes("unrelated"), "nothing that is not a run workspace is touched");
});

test("the frozen input is written once the run exists, so its preserved copy is this run's own", async t => {
  // 2026-09-21: written before the run began, the verbatim copy the package
  // must carry kept the original's time, and every understanding failed
  // specialist_required_output_stale with byte-identical files.
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const scoped = sourceRunProject(f.home, f.state.bound);
  const written = await stat(path.join(scoped.workspaceDir, "source-understanding-input.json"));
  assert.ok(written.mtimeMs + 5 >= f.state.dispatchStartedAt, `${written.mtimeMs} < ${f.state.dispatchStartedAt}`);
});

test("a preserved input the artifact list names at the root is read there, and bound to the receipt's bytes", async t => {
  // 2026-09-21: the package held deliverables/<id>/source-understanding-input.json,
  // the completion check listed the fresh root copy the control plane froze,
  // and a succeeded understanding was refused "not part of this run".
  const f = await fixture(t);
  await f.runtime.dispatch(f.request);
  const { output } = await acceptedFiles(f);
  const scoped = sourceRunProject(f.home, f.state.bound);
  const inputBytes = await readFile(path.join(scoped.workspaceDir, "deliverables/source-package/source-understanding-input.json"));
  await writeFile(path.join(scoped.workspaceDir, "source-understanding-input.json"), inputBytes);
  f.state.runs[0].artifacts = ["source-understanding-input.json", "deliverables/source-package/source-understanding.json"];
  const identity = { ...f.request, runId: "run-one", sessionId: "session-one" };
  const result = await f.runtime.readResult(identity);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.output, output);
  await writeFile(path.join(scoped.workspaceDir, "source-understanding-input.json"), Buffer.concat([inputBytes, Buffer.from(" ")]));
  // Bound to the receipt's bytes still means a changed copy is not the accepted
  // one — and since 2026-10-04 that is said on the understanding, not a refusal.
  const changed = await f.runtime.readResult(identity);
  assert.equal(changed.status, "succeeded");
  assert.deepEqual(changed.output, output);
  assert.equal(changed.verification, "unverified");
});
