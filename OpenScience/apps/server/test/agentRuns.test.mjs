import { awaitBackgroundMonitor } from "./helpers/awaitBackgroundMonitor.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, constants as fsConstants } from "node:fs";
import fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRunStore, createWebApiApp } from "./helpers/runLedgerFixture.mjs";
import {
  artifactCandidatesForTest,
  clinicalEvidenceRepairPromptForTest,
  consumeRepairAuthorizationForTest,
  delegatedDocumentReadsForTest,
  ledgerTextForTest,
  loadedOrInjectedSkillsForTest,
  readDelegatedAssistantMessagesForTest,
  requiredSpecialistArtifactsForTest,
  MAX_RUN_CORRECTIONS,
  nativeWorkflowEvidenceForTest,
  scopeNativeProjectionForTest, scopeNativeReceiptForTest,
  snapshotAcceptedPackageForRepairForTest,
  recoverableEvidenceSourceErrorCodes,
  repairableEvidencePackageErrorCodes,
  runPhaseHistory,
  terminalEvidenceSourceErrorCodes,
} from "../src/agentRuns.mjs";
import { CONNECTOR_MISSING_CODES, runStateFileFor, workspaceLayout } from "@evimed/domain";
import { loadAgentRegistry } from "../src/agentRegistry.mjs";
import { deepResearchPackage, researchBrief } from "./fixtures/clinicalEvidencePackage.mjs";
import { validateClinicalEvidencePackage } from "../src/clinicalEvidenceQuality.mjs";
import { HttpError } from "../src/security.mjs";
import { kernelToolText } from "./helpers/kernelToolText.mjs";
import { noticeTexts } from "./helpers/noticeTexts.mjs";
import { learningRefusal, learningTriggersFor } from "../src/learningTriggers.mjs";
import { persistRunTranscript } from "../src/runTranscripts.mjs";

/** Bind synthetic legacy fixture state to the actual platform-created run, never an inferred owner. */
async function bindLegacyFixtureState(project, runId) {
  const file=path.join(project.workspaceDir,workspaceLayout.runStateFile);
  try {
    const value=JSON.parse(await readFile(file,'utf8'));
    await writeFile(file,JSON.stringify({...value,runId}),'utf8');
  } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
}

test("run start persists exact trusted account incarnation and restores it after restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-account-incarnation-"));
  const incarnation = "2026-10-03 04:01:02.123456+00";
  const project = { id: "billing-provenance", userId: "researcher", rootDir: root,
    accountCreatedAt: incarnation, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = { sessionId: "ses_billing", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const createStore = () => new AgentRunStore({ get: async () => binding }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 60_000,
  });
  const store = createStore();
  const restarted = createStore();
  try {
    await assert.rejects(store.start(project, { sessionId: binding.sessionId, accountCreatedAt: "2099-01-01T00:00:00Z" }),
      (error) => error instanceof HttpError && error.status === 400);
    const started = await store.start(project, { sessionId: binding.sessionId });
    assert.equal(started.accountCreatedAt, incarnation);
    const ledger = path.join(project.metaDir, "runs.jsonl");
    const events = (await readFile(ledger, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events.find((event) => event.event === "started").accountCreatedAt, incarnation);
    await store.closeProject(project);
    const replacementProject = { ...project, accountCreatedAt: "2099-01-01 00:00:00.654321+00" };
    const restored = (await restarted.list(replacementProject)).find((run) => run.id === started.id);
    assert.equal(restored.accountCreatedAt, incarnation, "restart must not adopt the current account generation");
    // Older ledgers lack this provenance. The current project is not evidence
    // of who owned work recorded before this field was introduced.
    for (const event of events) delete event.accountCreatedAt;
    await writeFile(ledger, events.map((event) => JSON.stringify(event)).join("\n") + "\n");
    assert.equal((await restarted.list(replacementProject)).find((run) => run.id === started.id).accountCreatedAt, null);
  } finally {
    await store.closeProject(project);
    await restarted.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("specialist dispatch preserves managed GEO provenance for learning and relevance", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-managed-geo-provenance-"));
  const project = { id: "brand-research", userId: "researcher", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = { sessionId: "ses_geo", mode: "specialist", agentId: "geo-content",
    agentVersion: "2.0.0", runtimeAgent: "evimed-geo-content" };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const store = new AgentRunStore({ get: async () => binding }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 60_000,
  });
  try {
    const started = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "geo-owned",
      automated: true, effectiveRouteReason: "geo:content", effectiveAgentId: binding.agentId,
      effectiveAgentVersion: binding.agentVersion, effectiveRuntimeAgent: binding.runtimeAgent },
    async () => ({ accepted: true }));
    const persisted = (await store.list(project)).find((run) => run.id === started.id);
    assert.equal(persisted.effectiveRouteReason, "geo:content");
    assert.equal(persisted.effectiveAgentId, binding.agentId, "the session still owns the capability binding");
    assert.equal((await store.researcherRuns(project, { includeManaged: true })).length, 1);
    assert.deepEqual(await store.researcherRuns(project), []);
    assert.equal(await store.lastSessionId(project), null, "background work does not take over the last open conversation");
    const completed = { ...persisted, status: "succeeded", artifacts: ["report.md"], transcript: { completeness: "complete" } };
    // Researcher-owned: no gate refuses it, so what the researcher corrects in it is a lesson (a clean delivery is read when the run is settled).
    assert.equal(learningRefusal({ run: completed, runs: [completed], project }), null);
    assert.deepEqual(learningTriggersFor({ run: { ...completed, corrections: 1 }, runs: [{ ...completed, corrections: 1 }], project }).map((lesson) => lesson.trigger), ["correction"]);
  } finally {
    await store.cancelSession(project, binding.sessionId);
    await store.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a dispatch names the products its run is sent for, the ledger keeps them, and a dispatch that names none leaves the record as it was", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-products-"));
  const project = { id: "vcr-products", userId: "researcher", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = { sessionId: "ses_vcr", mode: "specialist", agentId: "vcr-analysis", agentVersion: "1.0.0", runtimeAgent: "evimed-vcr-analysis" };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const createStore = () => new AgentRunStore({ get: async () => binding }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 60_000,
  });
  const store = createStore();
  const restarted = createStore();
  const route = { sessionId: binding.sessionId, automated: true, effectiveRouteReason: "vcr:patients", effectiveAgentId: binding.agentId,
    effectiveAgentVersion: binding.agentVersion, effectiveRuntimeAgent: binding.runtimeAgent };
  try {
    // A name that is not a contract kind, a list that is not a list, and products with no specialist to belong to are refused.
    for (const effectiveProducts of ["vcr-cohort-snapshot", [7], ["Not A Kind"], Array.from({ length: 9 }, (_, index) => `kind-${index}`)]) {
      await assert.rejects(store.dispatch(project, { ...route, dispatchId: "vcr-bad", effectiveProducts }, async () => ({ accepted: true })),
        (error) => error instanceof HttpError && error.status === 400 && /products/i.test(error.message), JSON.stringify(effectiveProducts));
    }
    await assert.rejects(store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "vcr-orphan", effectiveProducts: ["vcr-cohort-snapshot"] }, async () => ({ accepted: true })),
      (error) => error instanceof HttpError && error.status === 400 && /specialist/i.test(error.message));

    const scoped = await store.dispatch(project, { ...route, dispatchId: "vcr-scoped", effectiveProducts: ["vcr-cohort-snapshot", "vcr-cohort-snapshot", "vcr-simulation-report"] }, async () => ({ accepted: true }));
    assert.deepEqual(scoped.effectiveProducts, ["vcr-cohort-snapshot", "vcr-simulation-report"], "named once each");
    const ledger = path.join(project.metaDir, "runs.jsonl");
    const events = (await readFile(ledger, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(events.find((event) => event.event === "started").effectiveProducts, ["vcr-cohort-snapshot", "vcr-simulation-report"]);
    await store.cancelSession(project, binding.sessionId);
    await store.closeProject(project);
    assert.deepEqual((await restarted.list(project)).find((run) => run.id === scoped.id).effectiveProducts, ["vcr-cohort-snapshot", "vcr-simulation-report"], "a restart reads them back");

    // No products named: the run record has no such key, so every older reader and every older run is unchanged.
    const plain = await restarted.dispatch(project, { ...route, dispatchId: "vcr-plain" }, async () => ({ accepted: true }));
    assert.equal(Object.hasOwn(plain, "effectiveProducts"), false);
    const text = await readFile(ledger, "utf8");
    assert.equal(text.trim().split("\n").map((line) => JSON.parse(line)).filter((event) => event.event === "started" && Object.hasOwn(event, "effectiveProducts")).length, 1);
    // A ledger line that carries them badly reads as naming none rather than making the run unreadable.
    const damaged = text.trim().split("\n").map((line) => JSON.parse(line)).map((event) => (event.event === "started" && event.dispatchId === "vcr-scoped" ? { ...event, effectiveProducts: "all" } : event));
    await writeFile(ledger, damaged.map((event) => JSON.stringify(event)).join("\n") + "\n");
    await restarted.closeProject(project);
    const reread = createStore();
    try {
      const run = (await reread.list(project)).find((item) => item.id === scoped.id);
      assert.equal(run.id, scoped.id);
      assert.equal(Object.hasOwn(run, "effectiveProducts"), false);
    } finally { await reread.closeProject(project); }
  } finally {
    await store.closeProject(project);
    await restarted.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the delivery gate holds a run to the products it was dispatched for: a retry for the patients alone does not owe the comparability table or the simulation report", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-product-gate-"));
  const project = { id: "vcr-product-gate", userId: "researcher", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const registry = await loadAgentRegistry({ packageDirs: [new URL("../../../runtime/skills/evimed", import.meta.url).pathname], capabilityDirs: [new URL("../../../capabilities", import.meta.url).pathname], capabilitySkillsDir: new URL("../../../capability-skills", import.meta.url).pathname });
  const analysis = registry.get("vcr-analysis");
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  /** @param {string[] | undefined} products */
  const run = (products) => ({ id: "run_x", sessionId: "ses_x", effectiveAgentId: analysis.id, effectiveAgentVersion: analysis.version, effectiveRuntimeAgent: analysis.runtimeAgent,
    startedAt, mountedSkills: [analysis.skill, ...analysis.companionSkills], ...(products ? { effectiveProducts: products } : {}) });
  /** @param {string[]} files @param {number} [ageMs] */
  const write = async (files, ageMs = 0) => {
    for (const file of files) {
      const target = path.join(project.workspaceDir, file);
      await writeFile(target, `# ${file}\n内容。\n`);
      const when = new Date(Date.now() - ageMs);
      await utimes(target, when, when);
    }
  };
  try {
    // The live acceptance, as it was: comparability.md is the previous run's file, and this run (sent for the patients) wrote its own report and results.
    await write(["comparability.md"], 3_600_000);
    await write(["analysis-report.md", "results.json"]);
    const held = await requiredSpecialistArtifactsForTest(project, run(undefined), registry);
    assert.equal(held.errorCode, "specialist_required_output_stale", "unscoped: held to every product's files");
    assert.match(held.qualityIssues.join("\n"), /comparability\.md predates this run/);

    const patients = await requiredSpecialistArtifactsForTest(project, run(["vcr-cohort-snapshot"]), registry);
    assert.equal(patients.errorCode, null, "scoped to the cohort snapshot: its two files are all it owes");
    assert.deepEqual([...patients.artifacts].sort(), ["analysis-report.md", "results.json"]);
    assert.equal(patients.qualityUnverified, undefined);

    // A product the run was not sent for is not a reason to withhold what it did write; one it was sent for still is.
    await rm(path.join(project.workspaceDir, "analysis-report.md"));
    const missing = await requiredSpecialistArtifactsForTest(project, run(["vcr-cohort-snapshot"]), registry);
    assert.equal(missing.errorCode, "specialist_required_output_missing");
    assert.match(missing.qualityIssues.join("\n"), /analysis-report\.md/);
    assert.deepEqual(missing.artifacts, ["results.json"], "what it wrote is delivered and marked, as before");

    // Sent for the trial alone: simulation.json, nothing else.
    await write(["simulation.json"]);
    const trial = await requiredSpecialistArtifactsForTest(project, run(["vcr-simulation-report"]), registry);
    assert.equal(trial.errorCode, null);
    assert.deepEqual(trial.artifacts, ["simulation.json"]);
    // Names that are not this capability's change nothing: the run is held to all of it, as it was.
    assert.equal((await requiredSpecialistArtifactsForTest(project, run(["vcr-study-package"]), registry)).errorCode, "specialist_required_output_missing");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a turn typed into a conversation bound to a multi-product capability is held to the products its plan declared, and to all of it when the plan declares none", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-native-products-"));
  const project = { id: "vcr-native-products", userId: "researcher", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const registry = await loadAgentRegistry({ packageDirs: [new URL("../../../runtime/skills/evimed", import.meta.url).pathname], capabilityDirs: [new URL("../../../capabilities", import.meta.url).pathname], capabilitySkillsDir: new URL("../../../capability-skills", import.meta.url).pathname });
  const analysis = registry.get("vcr-analysis");
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  /** The turn as the ledger holds it: no dispatch named products, and the plan it wrote is the native workflow's evidence. @param {any[] | undefined} items @param {Record<string, any>} [extra] */
  const turn = (items, extra = {}) => ({ id: "run_native", sessionId: "ses_native", effectiveAgentId: analysis.id, effectiveAgentVersion: analysis.version,
    effectiveRuntimeAgent: analysis.runtimeAgent, startedAt, mountedSkills: [analysis.skill, ...analysis.companionSkills],
    nativeTurn: { startSeq: 1 }, nativeWorkflow: items ? { turnStartSeq: 1, plan: { revision: 1, written: true, items }, submissions: [], delegates: [] } : null, ...extra });
  const item = (/** @type {string} */ id, /** @type {string} */ contractKind, capability = analysis.id) => ({ id, contractKind, capability });
  /** @param {string[]} files */
  const write = async (files) => { for (const file of files) await writeFile(path.join(project.workspaceDir, file), `# ${file}\n内容。\n`); };
  try {
    // The turn planned the cohort alone and wrote its two files: that is all it owes.
    await write(["analysis-report.md", "results.json"]);
    const patients = await requiredSpecialistArtifactsForTest(project, turn([item("cohort", "vcr-cohort-snapshot")]), registry);
    assert.equal(patients.errorCode, null, "held to the product it declared");
    assert.deepEqual([...patients.artifacts].sort(), ["analysis-report.md", "results.json"]);
    // The same files with no plan, or an empty one, are held to every product, as before. (A plan of another capability's
    // deliverables only is a different rule: the turn is judged by those, not by this binding.)
    for (const items of [undefined, []]) {
      const held = await requiredSpecialistArtifactsForTest(project, turn(items), registry);
      assert.notEqual(held.errorCode, null, `${JSON.stringify(items)}: nothing declared, nothing narrowed`);
      assert.match(held.qualityIssues.join("\n"), /comparability\.md|simulation\.json/);
    }
    // A product it declared and did not write is still owed; one it did not declare is not.
    await rm(path.join(project.workspaceDir, "analysis-report.md"));
    const missing = await requiredSpecialistArtifactsForTest(project, turn([item("cohort", "vcr-cohort-snapshot")]), registry);
    assert.equal(missing.errorCode, "specialist_required_output_missing");
    assert.match(missing.qualityIssues.join("\n"), /analysis-report\.md/);
    // Two declared products are two products' files, and a kind this capability does not produce narrows nothing.
    await write(["analysis-report.md", "simulation.json"]);
    const two = await requiredSpecialistArtifactsForTest(project, turn([item("cohort", "vcr-cohort-snapshot"), item("trial", "vcr-simulation-report")]), registry);
    assert.equal(two.errorCode, null);
    assert.deepEqual([...two.artifacts].sort(), ["analysis-report.md", "results.json", "simulation.json"]);
    const alien = await requiredSpecialistArtifactsForTest(project, turn([item("x", "vcr-study-package")]), registry);
    assert.notEqual(alien.errorCode, null);
    // A dispatched run's own products are never replaced by a plan.
    const dispatched = await requiredSpecialistArtifactsForTest(project, turn([item("trial", "vcr-simulation-report")], { effectiveProducts: ["vcr-cohort-snapshot"] }), registry);
    assert.equal(dispatched.errorCode, null);
    assert.deepEqual([...dispatched.artifacts].sort(), ["analysis-report.md", "results.json"]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/**
 * The version a capability ships at, read from its generated manifest: a
 * capability's version bump is a release fact, not a test edit.
 * @param {string} id
 */
const shippedVersion = (id) => JSON.parse(readFileSync(new URL(`../../../deploy/runtime-dsh/capabilities/${id}.json`, import.meta.url), "utf8")).version;
/** The default conversation package is a skill-root manifest, not a capability manifest. */
const shippedAnswerVersion = /^version:\s*"?([0-9.]+)"?\s*$/m.exec(
  readFileSync(new URL("../../../runtime/skills/evimed/open-domain-answer/agent.yaml", import.meta.url), "utf8"),
)?.[1];

/**
 * A completed `skill` tool call as the kernel reports one: the result is the
 * rendered `<skill_content>` block for the name that was asked for. The
 * block's first line is the shape `dsh-skill` renders on every successful path.
 * @param {string} name
 */
function skillToolPart(name) {
  return {
    type: "tool",
    tool: "skill",
    state: {
      status: "completed",
      input: { name },
      output: `<skill_content name="${name}">\n<skill_resources>\nBase directory for this skill: /opt/evimed/socket/presets/evimed-universal/skills/core/${name}\n</skill_resources>\n\n<skill_instructions>\n# ${name}\n</skill_instructions>\n</skill_content>`,
    },
  };
}

async function withApp(fn, overrides = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-agent-runs-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true, ...overrides });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ app, base, dataDir });
  } finally {
    await app.close();
    // Retried: a dispatch whose browser response was dropped finishes its
    // ledger write in the background, and a write landing mid-removal made the
    // removal fail with ENOTEMPTY under a loaded test run (2026-09-22).
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("real kernel dispatch fails explicitly when the managed DeepSeek provider is disabled", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-agent-runs-provider-disabled-"));
  const app = createWebApiApp({
    dataDir,
    port: 0,
    runtimeMode: "kernel",
    deepseekProviderEnabled: false,
    devAuth: true,
  });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await bind(base, "ses_provider_missing", { mode: "open-domain" })).status, 200);
    const result = await startRun(base, "ses_provider_missing");
    assert.equal(result.response.status, 503);
    assert.equal(result.body.code, "model_provider_not_configured");
    // Model-agnostic: this named "DeepSeek V4 Pro" while the deployment ran
    // Flash, telling the reader to configure something under the wrong name.
    assert.match(result.body.error, /research model provider is not configured/i);
    assert.doesNotMatch(result.body.error, /Pro\b/);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const projectHeaders = (projectId = "default", json = false) => ({
  "X-Open-Science-Project": projectId,
  ...(json ? { "Content-Type": "application/json" } : {}),
});

async function bind(base, sessionId, body, projectId = "default") {
  return fetch(`${base}/api/research-sessions/${encodeURIComponent(sessionId)}`, {
    method: "PUT",
    headers: projectHeaders(projectId, true),
    body: JSON.stringify(body),
  });
}

async function startRun(base, sessionId, projectId = "default", extra = {}) {
  const response = await fetch(`${base}/api/agent-runs/dispatch`, {
    method: "POST",
    headers: projectHeaders(projectId, true),
    body: JSON.stringify({
      sessionId,
      dispatchId: `turn_${sessionId}_${Math.random().toString(16).slice(2, 10)}`,
      text: "research this question",
      ...extra,
    }),
  });
  return { response, body: await response.json() };
}

async function finishRun(base, runId, body, projectId = "default", method = "PATCH") {
  const response = await fetch(`${base}/api/agent-runs/${encodeURIComponent(runId)}`, {
    method,
    headers: projectHeaders(projectId, true),
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
}

async function listRuns(base, projectId = "default") {
  const response = await fetch(`${base}/api/agent-runs`, {
    headers: projectHeaders(projectId),
  });
  return { response, body: await response.json() };
}

/** The dispatch route answers once the run is recorded (R-PERF A1); what follows - the runtime's wake, the prompt - is read from the run.
 *  Resolves with the run once its start has left `dispatching` (accepted, handed to the monitor, or failed). */
async function untilDispatched(base, runId, projectId = "default") {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const run = (await listRuns(base, projectId)).body.data.find((item) => item.id === runId);
    // `rejected` is the moment between the refusal being written and the run being settled failed.
    if (run && (run.status !== "running" || !["dispatching", "rejected"].includes(run.dispatchStatus))) return run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`run ${runId} never left starting`);
}

async function dispatchRun(base, sessionId, dispatchId, text = "research this question", projectId = "default") {
  const response = await fetch(`${base}/api/agent-runs/dispatch`, {
    method: "POST",
    headers: projectHeaders(projectId, true),
    body: JSON.stringify({ sessionId, dispatchId, text }),
  });
  return { response, body: await response.json() };
}

/** The memory settings store at the interface, for the two cases a dispatch has to tell apart: a deployment that has none, and one whose
 *  store is broken (the researcher's pauses are read from it at every dispatch, and a pause that cannot be read is no licence to read). */
function memoryStoreDouble({ configured = true, fail = null } = {}) {
  const refuse = () => { if (fail) throw fail; };
  return {
    configured,
    async status() {
      return fail ? { configured, connected: false, code: "memory_unavailable" } : { configured, connected: configured, code: null };
    },
    async settings() { refuse(); return { learningPaused: false, recallPaused: false, pausedProjects: [] }; },
    async sessionState() { refuse(); return { trialCapsuleId: null }; },
    async residentState() { refuse(); return { digest: null, deliveredAt: null, compactedAt: null, compactedSince: false }; },
    async noteResidentDelivered() { refuse(); },
  };
}

// A deployment with no control-plane database has no research memory, and that
// is a configuration rather than a fault: the researcher gets an answer without
// recalled memories, which is what every local development run has always got.
test("a deployment with no research memory store still dispatches", async () => {
  await withApp(async ({ base }) => {
    assert.equal((await bind(base, "ses_memory_absent", { mode: "open-domain" })).status, 200);
    const result = await startRun(base, "ses_memory_absent");
    assert.equal(result.response.status, 202, JSON.stringify(result.body));
    assert.equal(result.body.data.status, "running");
  }, { memorySettings: memoryStoreDouble({ configured: false }) });
});

// A store that exists and cannot answer is the opposite case. Continuing would
// answer as if the researcher had never told the product anything, and nothing
// in the answer would say so — so the dispatch fails, terminally, and the run
// ledger carries the reason.
test("a research memory store that cannot answer fails the dispatch and records why", async () => {
  const offline = new Error("the control-plane database is unreachable");
  /** @type {any} */ (offline).code = "memory_unavailable";
  await withApp(async ({ base }) => {
    assert.equal((await bind(base, "ses_memory_offline", { mode: "open-domain" })).status, 200);
    const result = await startRun(base, "ses_memory_offline");
    // Answered once the run is recorded (R-PERF A1); the profile is read in the run's own task, and a store that cannot answer settles
    // the run failed with its code - the person is told through the run, as for every start that fails after the answer.
    assert.equal(result.response.status, 202, JSON.stringify(result.body));
    const run = await untilDispatched(base, result.body.data.id);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "memory_unavailable");
  }, { memorySettings: memoryStoreDouble({ fail: offline }) });
});

test("starts immutable open-domain and specialist run identities from research-session bindings", async () => {
  await withApp(async ({ base, dataDir }) => {
    assert.equal((await bind(base, "ses_open", { mode: "open-domain" })).status, 200);
    assert.equal((await bind(base, "ses_adr", {
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: shippedVersion("adr-analysis"),
    })).status, 200);

    const open = await startRun(base, "ses_open");
    const specialist = await startRun(base, "ses_adr");
    assert.equal(open.response.status, 202);
    assert.equal(specialist.response.status, 202);
    await untilDispatched(base, open.body.data.id);
    await untilDispatched(base, specialist.body.data.id);
    assert.deepEqual(
      {
        sessionId: open.body.data.sessionId,
        mode: open.body.data.mode,
        agentId: open.body.data.agentId,
        agentVersion: open.body.data.agentVersion,
        runtimeAgent: open.body.data.runtimeAgent,
        effectiveAgentId: open.body.data.effectiveAgentId,
        effectiveAgentVersion: open.body.data.effectiveAgentVersion,
        effectiveRuntimeAgent: open.body.data.effectiveRuntimeAgent,
        model: open.body.data.model,
        status: open.body.data.status,
      },
      {
        sessionId: "ses_open",
        mode: "open-domain",
        agentId: null,
        agentVersion: null,
        runtimeAgent: null,
        // An unrouted turn is recorded under the default conversation package: a general
        // work assistant whose evidence method is a skill the model loads when the question
        // is medical. Its version is the shipped manifest's, read rather than repeated.
        effectiveAgentId: "open-domain-answer",
        effectiveAgentVersion: shippedAnswerVersion,
        effectiveRuntimeAgent: "evimed-open-domain-answer",
        model: "deepseek/deepseek-flash",
        status: "running",
      },
    );
    assert.deepEqual(
      {
        sessionId: specialist.body.data.sessionId,
        agentId: specialist.body.data.agentId,
        agentVersion: specialist.body.data.agentVersion,
        runtimeAgent: specialist.body.data.runtimeAgent,
        effectiveAgentId: specialist.body.data.effectiveAgentId,
        effectiveAgentVersion: specialist.body.data.effectiveAgentVersion,
        effectiveRuntimeAgent: specialist.body.data.effectiveRuntimeAgent,
      },
      {
        sessionId: "ses_adr",
        agentId: "adr-analysis",
        agentVersion: shippedVersion("adr-analysis"),
        runtimeAgent: "evimed-adr-analysis",
        effectiveAgentId: "adr-analysis",
        effectiveAgentVersion: shippedVersion("adr-analysis"),
        effectiveRuntimeAgent: "evimed-adr-analysis",
      },
    );
    assert.match(open.body.data.id, /^run_[a-f0-9]{32}$/);
    assert.equal(open.body.data.createdAt, open.body.data.startedAt);
    assert.equal(open.body.data.finishedAt, null);
    assert.equal(open.body.data.durationMs, null);
    assert.equal(open.body.data.errorCode, null);
    assert.deepEqual(open.body.data.artifacts, []);

    const ledger = await readFile(
      path.join(dataDir, "users", "dev", "projects", "default", ".openscience", "runs.jsonl"),
      "utf8",
    );
    const events = ledger.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal((await stat(
      path.join(dataDir, "users", "dev", "projects", "default", ".openscience", "runs.jsonl"),
    )).mode & 0o077, 0);
    // Progress events are timing-dependent — the fake kernel now records a real
    // session log, so a monitor poll between the two dispatches legitimately
    // observes one. What this test is about is run identity and the absence of
    // prompt content, so it asserts the identity events in order and that no
    // event outside the known vocabulary appears.
    // Each run: started, then the baseline its own task read, then the dispatch settled (the two runs' tasks may interleave).
    const identity = events.filter((event) => event.event === "started" || event.event === "dispatch");
    assert.deepEqual(identity.map((event) => event.event).sort(), ["dispatch", "dispatch", "started", "started"]);
    for (const run of [open.body.data, specialist.body.data]) {
      const own = events.filter((event) => event.id === run.id && ["started", "baseline", "dispatch"].includes(event.event)).map((event) => event.event);
      assert.deepEqual(own, ["started", "baseline", "dispatch"], "the baseline cursor is recorded before the prompt is accepted");
    }
    for (const event of events) {
      // `learning` joined the vocabulary when a finished run began writing its
      // transcript down: the receipt is folded onto the run record, so every
      // run that produced a readable session leaves one.
      assert.ok(["started", "baseline", "dispatch", "progress", "notice", "finished", "learning"].includes(event.event), `unknown ledger event ${event.event}`);
    }
    assert.equal(ledger.includes("prompt"), false);
    // A recall receipt can carry a SHA-256 contentHash. All other occurrences still fail.
    assert.equal(ledger.replace(/"contentHash":"[a-f0-9]{64}"/g, "").includes("content"), false);
    assert.equal(ledger.includes("token"), false);
  });
});

test("open-domain clinical evidence questions record and dispatch the selected specialist identity", async () => {
  // The classifier decides (R-CLASS CL-53: no phrase rule beside it): it commissions the report line for the explicit request for a
  // report and says none to the other wording of the same question.
  const specialistClassifierFetch = async (_url, init) => ({
    ok: true,
    headers: { get: () => null },
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(String(init?.body ?? "").includes("生成一份证据报告")
      ? { agentId: "clinical-evidence-synthesis", confidence: 0.93 } : { agentId: "none", confidence: 0.9 }) } }] }),
  });
  await withApp(async ({ base, dataDir }) => {
    assert.equal((await bind(base, "ses_routed_clinical", { mode: "open-domain" })).status, 200);
    const result = await dispatchRun(
      base,
      "ses_routed_clinical",
      "turn_routed_clinical",
      "胸口发闷发紧，是心绞痛还是胃病？请结合速效救心丸生成一份证据报告",
    );
    assert.equal(result.response.status, 202);
    assert.deepEqual({
      mode: result.body.data.mode,
      agentId: result.body.data.agentId,
      runtimeAgent: result.body.data.runtimeAgent,
      effectiveAgentId: result.body.data.effectiveAgentId,
      effectiveAgentVersion: result.body.data.effectiveAgentVersion,
      effectiveRuntimeAgent: result.body.data.effectiveRuntimeAgent,
    }, {
      mode: "open-domain",
      agentId: null,
      runtimeAgent: null,
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: shippedVersion("clinical-evidence-synthesis"),
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    });
    await untilDispatched(base, result.body.data.id);
    const workspace = path.join(dataDir, "users", "dev", "projects", "default", "workspace");
    const routedContext = await readFile(
      path.join(workspace, ".evimed-brief", "sessions", "ses_routed_clinical", "context.md"),
      "utf8",
    );
    assert.match(
      routedContext,
      /clinical-evidence-synthesis、deep-research、biomedical-database-search、citation-integrity、manuscript-humanize/,
      "the exact completion-gate skill set must reach this dispatched session",
    );
    const routedIndex = JSON.parse(await readFile(
      path.join(workspace, ".evimed-brief", "sessions", "ses_routed_clinical", "index.json"),
      "utf8",
    ));
    assert.equal(routedIndex.runId, result.body.data.id);
    assert.match(routedIndex.contextRevision, /^req_/);
    assert.equal(routedIndex.capability, "clinical-evidence-synthesis", "the route is stated in the index, where the runtime reads it");

    // The same chest-pain question WITHOUT an explicit report request stays on
    // the default answer agent instead of being dragged into the report line.
    assert.equal((await bind(base, "ses_unrouted_clinical", { mode: "open-domain" })).status, 200);
    const plain = await dispatchRun(
      base,
      "ses_unrouted_clinical",
      "turn_unrouted_clinical",
      "胸口发闷发紧，是心绞痛还是胃病？结合速效救心丸形成学术分析",
    );
    assert.equal(plain.response.status, 202);
    await untilDispatched(base, plain.body.data.id);
    assert.equal(plain.body.data.effectiveAgentId, "open-domain-answer");
    assert.equal(plain.body.data.effectiveRuntimeAgent, "evimed-open-domain-answer");
    // An open conversation's context carries the turn's own facts and nothing
    // else: no routing sentence, no second catalogue of the capabilities, no
    // rule of evidence work — and, a person having sent it, no word that
    // nobody is waiting (2026-10-12).
    const openContext = await readFile(path.join(workspace, ".evimed-brief", "sessions", "ses_unrouted_clinical", "context.md"), "utf8");
    assert.match(openContext, /自主判断回答深度/);
    assert.doesNotMatch(openContext, /evimed-specialist|确定性路由到专项能力|必须加载对应 Skill|黑框警告|没有人值守/);
    assert.equal("capability" in JSON.parse(await readFile(path.join(workspace, ".evimed-brief", "sessions", "ses_unrouted_clinical", "index.json"), "utf8")), false,
      "an answer-line dispatch was routed nowhere");
    await assert.rejects(
      () => readFile(path.join(workspace, ".evimed-brief", "context.md"), "utf8"),
      { code: "ENOENT" },
      "interactive sessions must not share one mutable project context",
    );
  }, { llmRoutingEnabled: true, deepseekProviderEnabled: true, deepseekApiKey: "sk-test", specialistClassifierFetch });
});

// Which rule chose the agent, not just which agent. A run routed by a regex on a
// stray word and one the classifier answered at 0.76 are the same record without
// it, and they need different fixes.
test("the ledger records why each run was routed where it was", async () => {
  const specialistClassifierFetch = async (_url, init) => {
    // "none" is the verdict a real classifier returns for a plain question; the
    // stub has to give it, or every query reaches a specialist and the answer
    // line is never exercised.
    const plain = String(init?.body ?? "").includes("阿司匹林是什么药");
    return {
      ok: true,
      headers: { get: () => null },
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify(plain
              ? { agentId: "none", confidence: 0.95 }
              : { agentId: "meta-analysis", confidence: 0.91 }),
          },
        }],
      }),
    };
  };
  await withApp(async ({ base }) => {
    for (const id of ["ses_reason_regex", "ses_reason_llm", "ses_reason_answer"]) {
      assert.equal((await bind(base, id, { mode: "open-domain" })).status, 200);
    }
    // The classifier answers first now, so its confidence is the reason on a
    // route it made; the medicine rule's reason appears only where it acted under it.
    const regex = await dispatchRun(base, "ses_reason_regex", "turn_reason_regex", "分析奥希替尼的 FAERS 药物警戒信号");
    assert.equal(regex.body.data.effectiveRouteReason, "llm:0.91");

    const classified = await dispatchRun(
      base,
      "ses_reason_llm",
      "turn_reason_llm",
      "帮我把这个研究方向整理成一个可执行的分析计划",
    );
    assert.equal(classified.body.data.effectiveRouteReason, "llm:0.91");

    // Falling through to the answer line is a routing outcome, and the one most
    // often misread as a failure to route.
    const answered = await dispatchRun(base, "ses_reason_answer", "turn_reason_answer", "阿司匹林是什么药");
    assert.equal(answered.body.data.effectiveAgentId, "open-domain-answer");
    assert.equal(answered.body.data.effectiveRouteReason, "unrouted:open-domain");

    // It survives a reload: the reason is in the ledger, not only in the response.
    const listed = await listRuns(base);
    const reasons = new Map(listed.body.data.map((run) => [run.dispatchId, run.effectiveRouteReason]));
    assert.equal(reasons.get("turn_reason_regex"), "llm:0.91");
    assert.equal(reasons.get("turn_reason_llm"), "llm:0.91");
    assert.equal(reasons.get("turn_reason_answer"), "unrouted:open-domain");
  }, {
    llmRoutingEnabled: true,
    deepseekProviderEnabled: true,
    deepseekApiKey: "sk-test",
    specialistClassifierFetch,
  });
});

test("the classifier decides and its answer is final; only a slash command acts without it", async () => {
  // The old order was regex-first, and a rule that matched ended the decision.
  // Six real requests for a clinical evidence review went elsewhere because
  // they mentioned meta-analyses, adverse reactions or a dataset — the
  // classifier was never asked. Then the rules became a net under the model,
  // and a sales spreadsheet, "什么是同行评审" and a pull request went to medical
  // pipelines over its clean none (2026-10-13). Now the model's answer is final.
  const calls = [];
  const specialistClassifierFetch = async (_url, init) => {
    calls.push(String(init?.body ?? ""));
    const body = calls.at(-1);
    // A request the classifier reads as an analysis of reported signals is none here, and it must stay none.
    const declines = body.includes("奥希替尼") || body.includes("sales.xlsx") || body.includes("速效救心丸");
    return {
      ok: true,
      headers: { get: () => null },
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify(declines
              ? { agentId: "none", confidence: 0.9 }
              : { agentId: "meta-analysis", confidence: 0.95 }),
          },
        }],
      }),
    };
  };
  await withApp(async ({ base }) => {
    for (const id of ["ses_llm_a", "ses_llm_b", "ses_llm_c", "ses_llm_d"]) await bind(base, id, { mode: "open-domain" });

    // The model said none: the ordinary line, with no rule to take it elsewhere.
    const declined = await dispatchRun(base, "ses_llm_a", "turn_llm_a", "分析奥希替尼的 FAERS 药物警戒信号");
    assert.equal(calls.length, 1, "the model was asked once");
    assert.equal(declined.body.data.effectiveAgentId, "open-domain-answer");
    assert.equal(declined.body.data.effectiveRouteReason, "unrouted:open-domain");
    const sheet = await dispatchRun(base, "ses_llm_c", "turn_llm_c", "分析一下这份数据 sales.xlsx，告诉我哪个地区卖得最好");
    assert.equal(sheet.body.data.effectiveAgentId, "open-domain-answer");
    assert.equal(sheet.body.data.effectiveRouteReason, "unrouted:open-domain");

    const classified = await dispatchRun(
      base,
      "ses_llm_b",
      "turn_llm_b",
      "帮我把这个研究方向整理成一个可执行的分析计划",
    );
    assert.equal(classified.body.data.effectiveAgentId, "meta-analysis");
    assert.equal(classified.body.data.effectiveRouteReason, "llm:0.95");

    // A high-risk medicine from the pharmacists' list is a fact the model is handed, and its answer (none, here) stands.
    const medicine = await dispatchRun(base, "ses_llm_d", "turn_llm_d", "速效救心丸的有效性与安全性，请写一份报告");
    assert.equal(medicine.body.data.effectiveAgentId, "open-domain-answer");
    assert.equal(medicine.body.data.effectiveRouteReason, "unrouted:open-domain");
    assert.match(calls.at(-1), /safetyMedicineNamed\\*":true/);
  }, {
    llmRoutingEnabled: true,
    deepseekProviderEnabled: true,
    deepseekApiKey: "sk-test",
    specialistClassifierFetch,
  });
});

test("a slash command is an instruction and needs no classification; a name inside the sentence is only a word of it", async () => {
  let asked = 0;
  const specialistClassifierFetch = async () => {
    asked += 1;
    return {
      ok: true,
      headers: { get: () => null },
      text: async () => JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ agentId: "none", confidence: 0.99 }) } }],
      }),
    };
  };
  await withApp(async ({ base }) => {
    await bind(base, "ses_named", { mode: "open-domain" });
    const named = await dispatchRun(
      base,
      "ses_named",
      "turn_named",
      "/adr-analysis 出一份分析报告",
    );
    assert.equal(named.body.data.effectiveAgentId, "adr-analysis");
    assert.equal(named.body.data.effectiveRouteReason, "command:adr-analysis");
    assert.equal(asked, 0, "an explicit command needs no classification");

    await bind(base, "ses_word", { mode: "open-domain" });
    const word = await dispatchRun(base, "ses_word", "turn_word", "Can you peer-review my pull request description?");
    assert.equal(asked, 1, "the name inside the sentence went to the model");
    assert.equal(word.body.data.effectiveAgentId, "open-domain-answer");
  }, {
    llmRoutingEnabled: true,
    deepseekProviderEnabled: true,
    deepseekApiKey: "sk-test",
    specialistClassifierFetch,
  });
});

test("canceling a runtime session records the active AgentRun as canceled", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-session-abort-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_abort",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const finished = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
      monitorIntervalMs: 60_000,
      onRunFinished: async (finishedProject, run) => {
        finished.push({ projectId: finishedProject.id, runId: run.id, status: run.status });
      },
    });
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    const canceled = await store.cancelSession(project, binding.sessionId);
    assert.equal(canceled.id, started.id);
    assert.equal(canceled.status, "canceled");
    assert.equal(canceled.errorCode, "runtime_canceled");
    assert.equal(await store.cancelSession(project, binding.sessionId), null);
    assert.deepEqual(finished, [{ projectId: "project-1", runId: started.id, status: "canceled" }]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("canceling waits for the observer even when the terminal ledger write fails", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-cancel-failure-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_cancel_failure",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
    });
    store.scheduleMonitor = () => {};
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    let observerExited = false;
    let releaseObserver;
    const observer = new Promise((resolve) => { releaseObserver = resolve; });
    store.monitors.set(started.id, {
      cancel: () => setTimeout(() => {
        observerExited = true;
        releaseObserver();
      }, 20),
      promise: observer,
    });
    const persistenceError = new Error("terminal ledger write failed");
    store.finishInternal = async () => { throw persistenceError; };

    await assert.rejects(() => store.cancelSession(project, binding.sessionId), (error) => error === persistenceError);
    assert.equal(observerExited, true, "cancel returned before the observer stopped after a persistence failure");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a specialist turn cannot succeed without every declared required output", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-required-output-"));
  let project, store;
  try {
    project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_required_output",
      mode: "specialist",
      agentId: "meta-analysis",
      agentVersion: "1.0.0",
      runtimeAgent: "evimed-meta-analysis",
    };
    let reads = 0;
    store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "meta-analysis",
          version: "1.0.0",
          runtimeAgent: "evimed-meta-analysis",
          outputs: [
            { path: "meta-analysis-report.md", required: true },
            { path: "meta-analysis-run.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "citationsResolvable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1,
      monitorMaxPolls: 20,
      readSessionHistory: async () => {
        reads += 1;
        if (reads === 1) return [];
        // Exceed the former 100 ms polling window without changing the terminal outcome.
        if (reads === 2) await new Promise((resolve) => setTimeout(resolve, 150));
        return [{
          info: { id: "msg_meta_early", role: "assistant", time: { completed: Date.now() } },
          parts: [{ type: "text", text: "The managed job is still running." }],
        }];
      },
    });

    await store.start(project, { sessionId: binding.sessionId });
    const observedRun = (await store.list(project))[0];
    const monitor = store.monitors.get(observedRun.id);
    if (monitor) await awaitBackgroundMonitor(monitor.promise);
    const run = (await store.list(project))[0];
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "specialist_required_output_missing");
    assert.deepEqual(run.artifacts, []);
  } finally {
    if (store && project) await store.closeProject(project, "canceled");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a deep clinical evidence run fails closed unless every companion skill is actually loaded", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-required-skills-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_required_skills",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "2.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          skill: "clinical-evidence-synthesis",
          companionSkills: ["deep-research", "biomedical-database-search", "citation-integrity"],
          outputs: [{ path: "clinical-evidence-report.md", required: true }],
          completionChecks: ["requiredOutputsExist", "skillsLoaded"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const dispatch = (dispatchId) => store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId,
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "2.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));

    await dispatch("turn_required_skills_missing");
    history = [{
      info: { id: "msg_skills_missing", role: "assistant", time: { completed: Date.now() + 10 } },
      parts: [{ type: "text", text: "Completed without loading the research skills." }],
    }];
    const missing = await store.reconcileSession(project, binding.sessionId);
    assert.equal(missing.status, "failed");
    assert.equal(missing.errorCode, "specialist_required_skill_missing");

    await dispatch("turn_required_skills_loaded");
    history = [...history, {
      info: { id: "msg_skills_loaded", role: "assistant", time: { completed: Date.now() + 10 } },
      parts: [
        "deep-research",
        "biomedical-database-search",
        "citation-integrity",
        "clinical-evidence-synthesis",
      ].map((name) => skillToolPart(name)),
    }];
    const loaded = await store.reconcileSession(project, binding.sessionId);
    assert.equal(loaded.status, "failed");
    assert.equal(loaded.errorCode, "specialist_required_output_missing");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function withAnswerModeRun(fn) {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-answer-mode-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_answer_mode",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    /** Browser-facing frames, in the order they were published. */
    const frames = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      onRunProjection: (_project, _run, type, data) => frames.push({ type, data }),
      onRunStateChanged: (_project, run) => frames.push({ type: "run/state", data: { state: run.status } }),
      agentRegistry: {
        get: () => ({
          id: "open-domain-answer",
          version: "1.0.0",
          runtimeAgent: "evimed-open-domain-answer",
          skill: "open-domain-answer",
          companionSkills: [],
          outputs: [],
          completionChecks: ["skillsLoaded", "citationsResolvable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const dispatch = async (dispatchId) => {
      const result = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId,
      effectiveAgentId: "open-domain-answer",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-open-domain-answer",
    }, async () => ({ accepted: true }));
      await bindLegacyFixtureState(project,result.id);
      return result;
    };
    const appendHistory = (parts) => {
      history = [...history, {
        info: { id: `msg_answer_${Math.random().toString(16).slice(2, 10)}`, role: "assistant", time: { completed: Date.now() + 10 } },
        parts,
      }];
    };
    const skillLoadedPart = skillToolPart("open-domain-answer");
    await fn({ project, binding, dispatch, appendHistory, skillLoadedPart, store, frames });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("every fact the durable finish path reads, the live one reads too", async () => {
  // Three asymmetries were found by hand in one day, all the same shape: a fact
  // the receipt carries, read by `finishFromDurableRecord` and not by the path
  // that runs every time — the digest verification, the not-accepted verdict,
  // and the acceptance notices. Each silently changed the ledger depending on
  // whether the container happened to outlive the run.
  //
  // A fourth would be found the same way, by a person reading two functions
  // side by side, unless something asserts the property. Reading the source is
  // crude and it is exactly what the last three needed.
  const source = await readFile(new URL("../src/agentRuns.mjs", import.meta.url), "utf8");
  const durableStart = source.indexOf("async finishFromDurableRecord(");
  const durableEnd = source.indexOf("async finishInternal(", durableStart);
  assert.ok(durableStart > 0 && durableEnd > durableStart, "could not locate finishFromDurableRecord");
  const durable = source.slice(durableStart, durableEnd);
  const receiptRead = source.indexOf("const finalReceipt = await readDeliveryReceipt(project, run);");
  assert.ok(receiptRead > 0, "the live path no longer reads the receipt at all");
  const liveStart = source.lastIndexOf("async reconcileSession(", receiptRead);
  const liveEnd = source.indexOf("/** Append what is observably happening", receiptRead);
  assert.ok(liveStart > 0 && liveEnd > receiptRead, "could not bound the live path");
  const live = source.slice(liveStart, liveEnd);

  for (const [fact, marker] of [
    ["receipt digests", "verifiedReceiptArtifacts"],
    // Read through `receiptNotices` on both paths, which is where
    // `entry.notices` is opened now: the call is the marker.
    ["acceptance notices", "receiptNotices("],
    // Nothing on disk is the one thing left that fails a delivery for want of a
    // receipt, and both paths name it by the same code (2026-10-04): the files
    // are what is missing, not an acceptance.
    ["nothing on disk", "specialist_required_output_missing"],
    ["the run-state projection", "readRunStateProjection"],
  ]) {
    assert.ok(durable.includes(marker), `the durable path stopped reading ${fact} (${marker})`);
    assert.ok(live.includes(marker), `the live path does not read ${fact} (${marker}) — the durable path does, and they must agree`);
  }
});

test("the notices a package was accepted with reach the ledger on both paths", async () => {
  // `finishFromDurableRecord` has carried `receipt.entries[].notices` since it
  // was written. The live path never opened the receipt, so the advisory
  // findings the gate recorded at acceptance were reported only when the
  // container had already died: a package accepted with twenty-five advisory
  // notes reached the ledger with zero. Third asymmetry of this shape today —
  // a fact carried on the rare path and dropped on the ordinary one.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    const body = "# graded and unchanged\n";
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), body, "utf8");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_notices",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [{
          path: "deliverables/d1/clinical-evidence-report.md",
          sha256: createHash("sha256").update(body).digest("hex"),
          bytes: Buffer.byteLength(body),
        }],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 4,
        notices: ["资料与方法声明了 GRADE，但结果与讨论中没有一处用它给出评级", "重复的一条"],
      }],
    }, null, 2), "utf8");

    const dispatched = await dispatch("turn_accepted_notices");
    await relabelReceipt(project, dispatched.id);
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.ok(
      noticeTexts(run).some((line) => /GRADE/.test(String(line))),
      `the acceptance notices must travel: ${JSON.stringify(run.qualityNotices)}`,
    );
    // Deduplicated: a notice already admitted while the run was alive is the
    // same notice, and reporting it twice is the noise this whole area is about.
    const repeated = noticeTexts(run).filter((line) => String(line) === "重复的一条");
    assert.equal(repeated.length, 1, "one notice, once");
  });
});

test("a deliverable no gate accepted is never a clean success: failed with nothing on disk, delivered marked otherwise", async () => {
  // RQ-03 spent all seven attempts and its last submission was still two
  // required issues short. It wrote 「部分交付」 in its own summary and produced
  // no receipt — and the ledger recorded `succeeded` with 16 artifacts. The
  // digest check above cannot see this: there is nothing to compare against.
  // An absent durable record read as nothing to check rather than as nothing
  // accepted.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await mkdir(path.join(project.workspaceDir, ".evimed-run"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, ".evimed-run", "state.json"), JSON.stringify({
      formatVersion: 1,
      plan: { revision: 1, items: [{ id: "d1", status: "submitted", attempts: 7 }] },
      budget: { steps: 57, tokens: 1, children: 1, limits: {} },
      evidence: { total: 0, byStatus: {} },
      gateRuns: [],
      subagents: [],
      qualityNotices: [],
      degraded: [],
    }, null, 2), "utf8");

    await dispatch("turn_never_accepted");
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "failed", "seven rejections and nothing on disk is not a success");
    // The files are what is missing, and the code says so: it is not a verdict
    // about a receipt, and it does not claim the package was written.
    assert.equal(run.errorCode, "specialist_required_output_missing");
    assert.notEqual(run.errorCode, "specialist_deliverable_not_accepted");
    assert.ok(
      noticeTexts(run).some((line) => /没有一件通过契约校验/.test(String(line))),
      "the verdict must say why",
    );

    // The same seven rejections with the report on disk. What RQ-03's defect
    // was is a success nobody could tell from a verified one, not that its
    // files reached a reader: this rule turned seven of twelve finished v9
    // packages, judged 3.1/5 useful, into 失败 (2026-09-16). So the files are
    // delivered, and the record cannot be mistaken for a clean one.
    const relative = "deliverables/d1/clinical-evidence-report.md";
    await mkdir(path.join(project.workspaceDir, "deliverables", "d1"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, relative), "# 二甲双胍的证据综述\n", "utf8");
    await dispatch("turn_never_accepted_with_files");
    appendHistory([
      skillLoadedPart,
      { type: "tool", tool: "write", state: { status: "completed", input: { filePath: relative } } },
      { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" },
    ]);
    const delivered = await store.reconcileSession(project, binding.sessionId);
    assert.equal(delivered.status, "succeeded", JSON.stringify(delivered.qualityNotices));
    assert.equal(delivered.verification, "unverified", "and never a clean success");
    assert.deepEqual(delivered.artifacts, [relative]);
    assert.ok(noticeTexts(delivered).some((line) => /没有通过运行内的契约校验，文件按「未核验」交付/.test(String(line))));
  });
});

test("files on disk that the transcript never names are delivered unverified when no receipt came back", async () => {
  // The transcript is one witness of what a run wrote, not the only one: a
  // child's shell, or a tool result that named nothing, leaves files the
  // transcript never lists. Reading only it made `artifacts` empty and failed
  // a run over files that were on disk — a missing receipt says nothing about
  // files that exist (2026-10-04), so the host copy of the workspace decides.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await mkdir(path.join(project.workspaceDir, ".evimed-run"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, ".evimed-run", "state.json"), JSON.stringify({
      formatVersion: 1,
      plan: { revision: 1, items: [{ id: "d1", status: "submitted", attempts: 7 }] },
      budget: { steps: 57, tokens: 1, children: 1, limits: {} },
      evidence: { total: 0, byStatus: {} },
      gateRuns: [],
      subagents: [],
      qualityNotices: [],
      degraded: [],
    }, null, 2), "utf8");

    await dispatch("turn_files_the_transcript_never_names");
    const relative = "deliverables/d1/clinical-evidence-report.md";
    await mkdir(path.join(project.workspaceDir, "deliverables", "d1"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, relative), "# 二甲双胍的证据综述\n", "utf8");
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.equal(run.errorCode, null);
    assert.equal(run.verification, "unverified");
    assert.deepEqual(run.artifacts, [relative]);
    assert.ok(noticeTexts(run).some((line) => /没有通过运行内的契约校验，文件按「未核验」交付/.test(String(line))));
  });
});

test("a run that failed for a reason of its own keeps it when its receipt also drifted", async () => {
  // The digest-mismatch branch answered `failed / specialist_receipt_digest_mismatch`
  // for every run that was not `succeeded with artifacts`, which replaced the
  // reason the run really had — a session error here — with a verdict about
  // our own record. The receipt adds a label; the run's own verdict stands.
  await withAnswerModeRun(async ({ project, binding, dispatch, store }) => {
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), "# edited after grading\n", "utf8");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_own_failure",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [{ path: "deliverables/d1/clinical-evidence-report.md", sha256: "0".repeat(64), bytes: 1 }],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 2,
        notices: [],
      }],
    }, null, 2), "utf8");
    const dispatched = await dispatch("turn_own_failure");
    await relabelReceipt(project, dispatched.id);
    store.readSessionHistory = async () => [{
      info: { id: "msg_session_error", role: "assistant", time: { completed: Date.now() + 10 }, error: { name: "UnknownError", code: "provider_unavailable" } },
      parts: [{ type: "text", text: "请求没有完成。" }],
    }];
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "runtime_session_error", "the run's own reason stands");
    assert.notEqual(run.errorCode, "specialist_receipt_digest_mismatch");
    assert.ok(noticeTexts(run).some((line) => /digest the file no longer matches/.test(String(line))), "and the drift is said");
    assert.deepEqual(run.unverifiedArtifacts, ["deliverables/d1/clinical-evidence-report.md"], "the file is still listed");
  });
});

test("an accepted deliverable and an answer-line turn are both still successes", async () => {
  // Two negative controls in one, because the rule above must not fire on a run
  // that passed, nor on one that never planned a deliverable at all — the
  // answer line plans none and produces no projection.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await mkdir(path.join(project.workspaceDir, ".evimed-run"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, ".evimed-run", "state.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_accepted",
      plan: { revision: 1, items: [{ id: "d1", status: "accepted", attempts: 4 }] },
      budget: { steps: 30, tokens: 1, children: 1, limits: {} },
      evidence: { total: 0, byStatus: {} },
      gateRuns: [],
      subagents: [],
      qualityNotices: [],
      degraded: [],
    }, null, 2), "utf8");
    await dispatch("turn_accepted_item");
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const passed = await store.reconcileSession(project, binding.sessionId);
    assert.equal(passed.status, "succeeded", noticeTexts(passed).join(" | "));
  });

  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_answer_only");
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const answered = await store.reconcileSession(project, binding.sessionId);
    assert.equal(answered.status, "succeeded", "an answer-line turn plans no deliverable and must be unaffected");
  });
});

test("a run whose files drifted from its receipt ships the files as they are, marked unverified, container alive or not", async () => {
  // The digest check was written for the container-gone path and only reached
  // there. With the container alive, reconciliation finished from the transcript
  // and never opened the receipt — so a run that kept editing after its package
  // was accepted was recorded `succeeded` with 16 artifacts while six of its
  // eight files differed from the digests they were accepted under. Nothing had
  // graded the bytes that shipped.
  //
  // The first answer to that was to refuse the package (`failed /
  // specialist_receipt_digest_mismatch`, `artifacts: []`). A receipt is our own
  // record of what was graded, and it labels a delivery; it does not decide
  // whether there is one (the owner's ruling of 2026-10-04). So the files that
  // are on disk now ship, said to be unverified, with which of them moved.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), "# edited after grading\n", "utf8");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_live",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [{ path: "deliverables/d1/clinical-evidence-report.md", sha256: "0".repeat(64), bytes: 1 }],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 6,
        notices: [],
      }],
    }, null, 2), "utf8");

    const dispatched = await dispatch("turn_receipt_drift");
    await relabelReceipt(project, dispatched.id);
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.equal(run.errorCode, null);
    assert.equal(run.verification, "unverified", "bytes no gate has seen are never a clean success");
    assert.deepEqual(run.artifacts, ["deliverables/d1/clinical-evidence-report.md"],
      "the file as it is on disk now is what ships, never an empty list");
    assert.deepEqual(run.unverifiedArtifacts, []);
    assert.ok(
      noticeTexts(run).some((line) => /digest the file no longer matches/.test(String(line))),
      "the delivery must say which file drifted",
    );
    assert.ok(noticeTexts(run).some((line) => /as it is now/.test(String(line))),
      "and that what ships is the file as it is now, not the graded one");
  });
});

test("a run stopped after its files drifted from the receipt stays a stopped run and keeps its accepted files", async () => {
  // Production, 2026-09-25 (信尔美, geo-insight): the child's package was
  // accepted at 10:20:17, it appended a section to revision-notes.md at
  // 10:20:30, and the conversation was stopped from the kernel frame at
  // 10:30:47. A stopped turn never reaches run-policy's end-of-turn receipt
  // refresh, so the receipt still named the older notes — and the ledger turned
  // the cancel into `failed / specialist_receipt_digest_mismatch` with no
  // artifacts, dropping the four files that still matched their digests.
  await withAnswerModeRun(async ({ project, binding, dispatch, store }) => {
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    const report = "# accepted and unchanged\n";
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), report, "utf8");
    await writeFile(path.join(deliverableDir, "revision-notes.md"), "# notes appended after acceptance\n", "utf8");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_stopped",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [
          { path: "deliverables/d1/clinical-evidence-report.md", sha256: createHash("sha256").update(report).digest("hex"), bytes: Buffer.byteLength(report) },
          { path: "deliverables/d1/revision-notes.md", sha256: "0".repeat(64), bytes: 1 },
        ],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 2,
        notices: [],
      }],
    }, null, 2), "utf8");

    const dispatched = await dispatch("turn_stopped_after_drift");
    await relabelReceipt(project, dispatched.id);
    // The history of a stopped turn: its last message carries the kernel's
    // `aborted` ending, mapped the way dshRuntimeAdapter maps it.
    const stoppedHistory = [{
      info: { id: "msg_stopped", role: "assistant", time: { completed: Date.now() + 10 }, turnEnd: { kind: "aborted", code: "runtime_canceled" } },
      parts: [{ type: "text", text: "正在核对第 4–5 步。" }],
    }];
    store.readSessionHistory = async () => stoppedHistory;
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "canceled", `a stop is the reason the run ended: ${noticeTexts(run).join(" | ")}`);
    assert.equal(run.errorCode, "runtime_canceled");
    assert.deepEqual(run.artifacts, ["deliverables/d1/clinical-evidence-report.md"],
      "the file still matching its receipt is the accepted bytes and stays listed");
    assert.deepEqual(run.unverifiedArtifacts, ["deliverables/d1/revision-notes.md"],
      "the file that moved is listed as never judged");
    assert.ok(
      noticeTexts(run).some((line) => /revision-notes\.md with a digest the file no longer matches, and the run was stopped/.test(String(line))),
      `the ledger must say which file moved and why nothing judged it: ${noticeTexts(run).join(" | ")}`,
    );
  });
});

test("a receipt whose digests still match does not block an ordinary success", async () => {
  // Negative control: the check must bite only on drift. Without it this pair
  // would pass with the verification stubbed out entirely.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store, frames }) => {
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    const body = "# graded and unchanged\n";
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), body, "utf8");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_live_ok",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [{
          path: "deliverables/d1/clinical-evidence-report.md",
          sha256: createHash("sha256").update(body).digest("hex"),
          bytes: Buffer.byteLength(body),
        }],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 6,
        notices: [],
      }],
    }, null, 2), "utf8");

    const dispatched = await dispatch("turn_receipt_intact");
    await relabelReceipt(project, dispatched.id);
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.equal(run.errorCode, null);

    // The path that runs every time publishes the receipt too, and before the
    // terminal state. This run writes no `.evimed-run/state.json` at all —
    // guarding the publish on a readable projection meant the receipt reached
    // the browser only when the container had also written one.
    const deliverable = frames.find((frame) => frame.type === "deliverable/update");
    assert.ok(deliverable, `no deliverable/update on the live path: ${JSON.stringify(frames)}`);
    assert.equal(deliverable.data.id, "d1");
    assert.equal(deliverable.data.status, "accepted");
    assert.equal(deliverable.data.receipt?.attempt, 6);
    assert.ok(
      frames.indexOf(deliverable) < frames.findIndex((frame) => frame.type === "run/state" && frame.data.state === "succeeded"),
      "a settled run closes its own stream, so a frame after the terminal state reaches nobody",
    );
  });
});

test("a valid, matching receipt makes its files the artifacts even when the transcript names no write", async () => {
  // A delegated deliverable's files are written, and its receipt is submitted,
  // by a child whose tool results never reach the parent's transcript, so what
  // the transcript names is nothing. A receipt whose digests match the files on
  // disk is our own record of exactly which files were delivered: it is the one
  // witness that cannot be wrong about them. This path used to read the receipt
  // only to look for drift, so a package that matched came back `succeeded`
  // with `artifacts: []` and the run page said 暂无交付物 over nine files.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    const files = { "clinical-evidence-report.md": "# graded and unchanged\n", "clinical-evidence-matrix.json": "{\"claims\":[]}\n" };
    for (const [name, body] of Object.entries(files)) await writeFile(path.join(deliverableDir, name), body, "utf8");
    await writeFile(path.join(deliverableDir, "scratch.txt"), "left beside the package, named by no receipt\n", "utf8");
    // This preexisting sibling is outside this run; keep its mtime unambiguously before millisecond run timestamps.
    const earlier = new Date(Date.now() - 5000);
    await utimes(path.join(deliverableDir, "scratch.txt"), earlier, earlier);
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_live_valid",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: Object.entries(files).map(([name, body]) => ({
          path: `deliverables/d1/${name}`, sha256: createHash("sha256").update(body).digest("hex"), bytes: Buffer.byteLength(body),
        })),
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 2,
        notices: [],
      }],
    }, null, 2), "utf8");

    const dispatched = await dispatch("turn_receipt_valid_no_transcript_write");
    await relabelReceipt(project, dispatched.id);
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.equal(run.errorCode, null);
    assert.deepEqual(run.artifacts, ["deliverables/d1/clinical-evidence-matrix.json", "deliverables/d1/clinical-evidence-report.md"],
      "the receipt's files are the artifacts, and only the files it names");
    assert.deepEqual(run.unverifiedArtifacts, []);
    assert.equal(run.verification ?? null, null, "the receipt's own files matched, so nothing is marked down for naming them");
  });
});

test("an answer-mode turn succeeds with zero citations once its skill is loaded", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_answer_zero_citation");
    appendHistory([
      skillLoadedPart,
      { type: "text", text: "二甲双胍主要通过抑制肝糖输出、改善外周胰岛素敏感性发挥作用。" },
    ]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded");
    assert.equal(run.errorCode, null);
  });
});

test("a general answer that never loaded the evidence method is delivered as it stands, never unverified for not loading it", async () => {
  // The conversation is a general one (2026-10-12): an e-mail, a script, a
  // look-up. Until then the evidence method was every conversation's persona
  // and a reply written without it was delivered 未核验 with 「本轮没有加载
  // 「open-domain-answer」方法」 — a correct answer marked for not reading a
  // medical persona it had no reason to read (review GA20).
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_answer_skill_missing");
    appendHistory([{ type: "text", text: "直接回答，没有加载任何 skill。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded");
    assert.equal(run.errorCode, null);
    assert.notEqual(run.verification, "unverified");
    assert.deepEqual(noticeTexts(run), []);

    // The method's citation floor is the method's. An address in a coding
    // answer is not a citation that points inside this deployment.
    await dispatch("turn_answer_local_address");
    appendHistory([{ type: "text", text: "脚本已写好。启动后在浏览器打开 http://127.0.0.1:3000 查看。\n\n参考\n1. http://localhost:3000/docs" }]);
    const coding = await store.reconcileSession(project, binding.sessionId);
    assert.equal(coding.status, "succeeded");
    assert.notEqual(coding.verification, "unverified");
    assert.deepEqual(noticeTexts(coding), []);

    // The same address under the method is the defect it always was: the floor
    // did not move, only whom it is asked of.
    await dispatch("turn_answer_local_address_under_method");
    appendHistory([
      skillLoadedPart,
      { type: "text", text: "本地证据 [1]。\n\n参考文献\n1. http://127.0.0.1:3000/doc/42" },
    ]);
    const evidence = await store.reconcileSession(project, binding.sessionId);
    assert.equal(evidence.verification, "unverified");
    assert.match(noticeTexts(evidence).join("\n"), /points inside this deployment/);
  });
});

test("a turn that ended with no reply and no file is a failure, not a success, and only a round of LoopX's own is exempt", async () => {
  // 2026-11-03: the provider answered 503 for a quarter of an hour, the kernel took one reasoning token for a finished turn, and a research
  // goal that had never begun read 本轮完成.
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, store }) => {
    await dispatch("turn_empty_reply");
    appendHistory([{ type: "reasoning", text: "Run" }]);
    const empty = await store.reconcileSession(project, binding.sessionId);
    assert.equal(empty.status, "failed");
    assert.equal(empty.errorCode, "model_empty_reply");

    await dispatch("turn_after_empty");
    appendHistory([{ type: "text", text: "这次有回复。" }]);
    const answered = await store.reconcileSession(project, binding.sessionId);
    assert.equal(answered.status, "succeeded");
    assert.equal(answered.errorCode, null);

    // A turn that did something with no words about it did something.
    await dispatch("turn_tool_only");
    appendHistory([{ type: "tool", tool: "bash", state: { status: "completed", input: { command: "true" }, output: "" } }]);
    const toolOnly = await store.reconcileSession(project, binding.sessionId);
    assert.equal(toolOnly.status, "succeeded");
  });
});

test("a citation a reader can open is delivered; one they cannot is marked unverified", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    // Plain HTTP is not an integrity defect. The reader opens the link and
    // reads the source, so the answer stands and the scheme is a remark on it.
    // Requiring HTTPS as a condition of delivery discarded two complete
    // production reports, one of them over a purl.obolibrary.org identifier
    // whose canonical form is http.
    await dispatch("turn_answer_insecure_citation");
    appendHistory([
      skillLoadedPart,
      { type: "text", text: "有证据支持该结论 [1]。\n\n参考文献\n1. http://insecure.example.org/paper" },
    ]);
    const insecure = await store.reconcileSession(project, binding.sessionId);
    assert.equal(insecure.status, "succeeded");
    assert.equal(insecure.errorCode, null);
    assert.notEqual(insecure.verification, "unverified");
    assert.match(noticeTexts(insecure).join("\n"), /plain HTTP/);

    // A fragment is how a citation points at the passage it means.
    await dispatch("turn_answer_fragment_citation");
    appendHistory([
      skillLoadedPart,
      { type: "text", text: "见该节 [1]。\n\n参考文献\n1. https://www.nice.org.uk/guidance/ng185#section-3" },
    ]);
    const fragment = await store.reconcileSession(project, binding.sessionId);
    assert.equal(fragment.status, "succeeded");
    assert.equal(fragment.errorCode, null);
    assert.deepEqual(noticeTexts(fragment), []);

    // An address outside this deployment cannot resolve — that a reader cannot
    // work around, so it is named and the reply is marked unverified.
    await dispatch("turn_answer_internal_citation");
    appendHistory([
      skillLoadedPart,
      { type: "text", text: "内部证据 [1]。\n\n参考文献\n1. https://www.evimed.com/api-evimed/medicine-api/ai-api/search" },
    ]);
    const internal = await store.reconcileSession(project, binding.sessionId);
    assert.equal(internal.status, "succeeded");
    assert.equal(internal.verification, "unverified");
    assert.match(noticeTexts(internal).join("\n"), /points inside this deployment/);

    // The same defect wearing a different address.
    await dispatch("turn_answer_loopback_citation");
    appendHistory([
      skillLoadedPart,
      { type: "text", text: "本地证据 [1]。\n\n参考文献\n1. https://127.0.0.1:8787/doc/42" },
    ]);
    const loopback = await store.reconcileSession(project, binding.sessionId);
    assert.equal(loopback.verification, "unverified");
    assert.match(noticeTexts(loopback).join("\n"), /points inside this deployment/);

    // Credentials in a citation must never ship, whatever the scheme.
    await dispatch("turn_answer_credentialed_citation");
    appendHistory([
      skillLoadedPart,
      { type: "text", text: "见此 [1]。\n\n参考文献\n1. https://reader:placeholder-token@journals.example.org/article/9" },
    ]);
    const credentialed = await store.reconcileSession(project, binding.sessionId);
    assert.equal(credentialed.verification, "unverified");
    assert.match(noticeTexts(credentialed).join("\n"), /carries credentials/);
    // The notice names the host and never repeats the credential it found.
    assert.doesNotMatch(noticeTexts(credentialed).join("\n"), /placeholder-token/);
  });
});

test("an answer-mode turn succeeds with well-formed HTTPS citations", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_answer_good_citation");
    appendHistory([
      skillLoadedPart,
      {
        type: "text",
        text: "GLP-1 受体激动剂在合并心血管疾病的 2 型糖尿病患者中可降低主要心血管事件风险 [1]。\n\n参考文献\n1. Marso SP, et al. N Engl J Med. https://pubmed.ncbi.nlm.nih.gov/27295427/",
      },
    ]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded");
    assert.equal(run.errorCode, null);
  });
});

test("a routed clinical evidence turn honors a configured bounded repair limit", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-clinical-quality-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_clinical_quality",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
      maxClinicalRepairAttempts: 1,
    });
    store.scheduleMonitor = () => {};
    const prompts = [];
    const sendPrompt = async (_session, _run, repairText) => {
      prompts.push(repairText ?? null);
      return { accepted: true };
    };
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_clinical_quality",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, sendPrompt);
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), "# Too short\nUnsupported claim [claim:CLM-999]", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), JSON.stringify({ claims: [] }), "utf8");
    history = [{
      info: { id: "msg_clinical_bad", role: "assistant", time: { completed: Date.now() } },
      parts: [
        { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "clinical-evidence-report.md" } } },
        { type: "text", text: "Completed." },
      ],
    }];
    const repairing = await store.reconcileSession(project, binding.sessionId);
    assert.equal(repairing.id, run.id);
    assert.equal(repairing.status, "running");
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /server-side clinical evidence gate rejected/);
    assert.match(prompts[1], /evidence matrix must contain the report's material claims/i);
    // Repairing traceability must send the run back to the sources, not invite
    // it to delete the claim: two runs of one question differed only in repair
    // rounds, and the repaired one came back 43% shorter.
    assert.match(prompts[1], /retrieve one with the approved evidence tools/i);
    assert.match(prompts[1], /last resort, not the first/i);
    assert.match(prompts[1], /must not leave the report thinner/i);
    // The determinant is the tool. A whole-file write regenerates the report
    // from a compressed recollection and silently loses content; two production
    // repairs cost 1,863 and 4,125 characters that way.
    assert.match(prompts[1], /Patch clinical-evidence-report\.md with the edit tool/i);
    assert.match(prompts[1], /Do not rewrite it with the write tool/i);
    assert.doesNotMatch(prompts[1], /at least (?:8|12|18|30)|10000/);
    // The package is the report and the matrix. A repair told to revise a file
    // the package no longer has spends a bounded attempt finding that out.
    assert.match(prompts[1], /in place: clinical-evidence-report\.md or clinical-evidence-matrix\.json\./);
    assert.doesNotMatch(
      prompts[1],
      /clinical-evidence-search\.json|clinical-evidence-run\.json|question-coverage\.json|citation-ledger\.csv|citation-audit\.md|references\.bib|search log/i,
    );
    const stillRepairing = await store.reconcileSession(project, binding.sessionId);
    assert.equal(stillRepairing.status, "running");
    history.push({
      info: { id: "msg_clinical_repair_bad", role: "assistant", time: { completed: Date.now() } },
      parts: [
        { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "clinical-evidence-report.md" } } },
        { type: "text", text: "Repair completed." },
      ],
    });
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    // Repairs are exhausted and issues remain, but every required deliverable
    // was written. Withholding returned an error code and nothing else: across
    // seven production runs the report was written every time and delivered
    // none of them. Deliver it, mark it unverified, and lead the notices with
    // what a reader cannot check for themselves.
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    assert.equal(finished.verification, "unverified");
    assert.ok(finished.artifacts.length > 0, "the deliverables must reach the reader");
    assert.ok(finished.qualityNotices.length > 0);
    assert.match(noticeTexts(finished)[0], /^MUST FIX — /, "an unverifiable claim leads the notices");
    assert.match(noticeTexts(finished).join("\n"), /evidence matrix must contain the report's material claims/i);

    const malformed = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_clinical_malformed_json",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, sendPrompt);
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), '{"claims":[{"claim":"unescaped "quote""}]}', "utf8");
    history.push({
      info: { id: "msg_clinical_malformed_json", role: "assistant", time: { completed: Date.now() } },
      parts: [
        { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "clinical-evidence-matrix.json" } } },
        { type: "text", text: "Completed with malformed JSON." },
      ],
    });
    const malformedRepair = await store.reconcileSession(project, binding.sessionId);
    assert.equal(malformedRepair.id, malformed.id);
    assert.equal(malformedRepair.status, "running");
    assert.equal(prompts.length, 4);
    assert.match(prompts[3], /clinical-evidence-matrix\.json must contain strict valid JSON/);
    assert.match(prompts[3], /escape quotation marks correctly/i);
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

for (const scenario of ["missing", "valid", "tampered", "old-missing", "reused", "old-tampered", "prior-turn-only", "guideline-warning", "undigested"]) {
  test(`clinical evidence source artifacts must come from successful retrieval tools in the same turn: ${scenario}`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), `os-agent-run-clinical-provenance-${scenario}-`));
    try {
      const project = {
        id: "project-1",
        userId: "user-1",
        rootDir: root,
        workspaceDir: path.join(root, "workspace"),
        metaDir: path.join(root, ".openscience"),
      };
      await mkdir(project.workspaceDir, { recursive: true });
      await mkdir(project.metaDir, { recursive: true });
      const sourceA = ".evimed-sources/official-pages/source-a/page.md";
      const sourceB = ".evimed-sources/official-pages/source-b/page.md";
      const quotes = [
        "Patients with acute pressure-like chest discomfort require prompt emergency evaluation for acute coronary syndrome.",
        "Serial high-sensitivity cardiac troponin measurements support rapid diagnostic assessment in acute chest pain.",
        "The evidence review included fifteen trials with a total of 1776 participants and found important study limitations.",
        "The available trials were generally of poor methodological quality, which limits confidence in treatment effects.",
      ];
      const sourceContents = new Map([
        [sourceA, quotes.slice(0, 2).join("\n")],
        [sourceB, quotes.slice(2).join("\n")],
      ]);
      const retrieval = {
        // A guideline search answers `warning` for every result — its caveat is
        // "verify the version" — while the text it preserved is real bytes with
        // their digests. Refused as "no evidence tool reported preserving that
        // file" in nine of twelve v8 ablation cells (2026-09-16).
        "guideline-warning": { tool: "mcp__evimed__guideline_search", status: "warning", digests: true },
        // What guideline preservation reported until then: a path, no digest.
        undigested: { tool: "mcp__evimed__guideline_search", status: "warning", digests: false },
      }[scenario] ?? { tool: "mcp__evimed__web_read", status: "success", digests: true };
      const retrievalParts = !["missing", "old-missing"].includes(scenario)
        ? [sourceA, sourceB].map((source) => ({
            type: "tool",
            tool: retrieval.tool,
            state: {
              status: "completed",
              output: JSON.stringify({
                status: retrieval.status,
                artifacts: [source],
                ...(retrieval.digests ? { data: { artifactSha256s: {
                  [source]: createHash("sha256").update(sourceContents.get(source), "utf8").digest("hex"),
                } } } : {}),
              }),
            },
          }))
        : [];
      const previousHistory = scenario === "prior-turn-only" ? [{
        info: { id: "prior_turn_source_receipt", role: "assistant", time: { completed: Date.now() - 86_400_000 } },
        parts: retrievalParts,
      }] : [];
      const binding = {
        sessionId: `ses_clinical_provenance_${scenario}`,
        mode: "open-domain",
        agentId: null,
        agentVersion: null,
        runtimeAgent: null,
      };
      let history = [...previousHistory];
      const store = new AgentRunStore({ get: async () => binding }, {
        agentRegistry: {
          get: () => ({
            id: "clinical-evidence-synthesis",
            version: "1.0.0",
            runtimeAgent: "evimed-clinical-evidence-synthesis",
            outputs: [
              { path: "clinical-evidence-report.md", required: true },
              { path: "clinical-evidence-matrix.json", required: true },
            ],
            completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
          }),
        },
        model: "deepseek/deepseek-v4-pro",
        monitorIntervalMs: 60_000,
        monitorMaxPolls: 20,
        // What this test pins is the gate's verdict. Provenance and integrity
        // rejections are now repairable, so leaving repair on would have the
        // run come back for another turn instead of settling, which the repair
        // loop's own tests cover.
        maxClinicalRepairAttempts: 0,
        readSessionHistory: async () => history,
        readSessionStatus: async () => "idle",
      });
      const run = await store.dispatch(project, {
        sessionId: binding.sessionId,
        dispatchId: `turn_clinical_provenance_${scenario}`,
        // Held by the dispatcher, as on every production dispatch, so the
        // question-scoped safety rule runs. The question names the medicine the
        // report discusses, which leaves that rule nothing to object to.
        question: "突发压迫性胸闷，是心绞痛还是胃病？能不能先含服速效救心丸？",
        effectiveAgentId: "clinical-evidence-synthesis",
        effectiveAgentVersion: "1.0.0",
        effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
      }, async () => ({ accepted: true }));

      const claims = quotes.map((supportQuote, index) => ({
        claimId: `CLM-00${index + 1}`,
        claim: supportQuote,
        sourceUrl: index < 2
          ? "https://www.acc.org/latest-in-cardiology/ten-points-to-remember/2022/10/10/23/15/2022-acc-expert-consensus-on-chest-pain"
          : "https://www.cochrane.org/evidence/CD004473_chinese-herbal-medicine-suxiao-jiuxin-wan-angina-pectoris",
        sourceTitle: index < 2 ? "ACC acute chest pain pathway" : "Cochrane Suxiao Jiuxin Wan evidence review",
        artifactPath: index < 2 ? sourceA : sourceB,
        identifier: index < 2 ? "ACC-2022-ECDP" : "CD004473",
        accessLevel: "official_page",
        supportQuote,
        applicability: "Directly informs the acute chest-pain evidence question.",
        uncertainty: index < 2 ? "Jurisdiction and pathway implementation may vary." : "The included studies had important risk of bias.",
      }));
      const report = [
        "# 突发压迫性胸闷与速效救心丸的临床判断",
        "",
        "## 摘要",
        `急性压迫性胸部不适需要优先排查急性冠脉综合征 [claim:CLM-001](https://www.acc.org/latest-in-cardiology/ten-points-to-remember/2022/10/10/23/15/2022-acc-expert-consensus-on-chest-pain)。${"该判断基于时间敏感性和漏诊风险，不能仅凭症状自行归因为胃病。".repeat(8)}`,
        "",
        "## 临床证据分析",
        `序贯高敏肌钙蛋白支持急诊快速评估 [claim:CLM-002](https://www.acc.org/latest-in-cardiology/ten-points-to-remember/2022/10/10/23/15/2022-acc-expert-consensus-on-chest-pain)。${"诊断路径仍需结合心电图、症状时间和临床风险，单次结果不足以覆盖所有情形。".repeat(8)}`,
        `速效救心丸证据页纳入十五项试验和一千七百七十六名参与者 [claim:CLM-003](https://www.cochrane.org/evidence/CD004473_chinese-herbal-medicine-suxiao-jiuxin-wan-angina-pectoris)。${"药物讨论不能替代急救评估，也不能以症状缓解作为病因鉴别试验。".repeat(8)}`,
        "",
        "## 科学局限",
        `现有试验方法学质量较差 [claim:CLM-004](https://www.cochrane.org/evidence/CD004473_chinese-herbal-medicine-suxiao-jiuxin-wan-angina-pectoris)。证据存在偏倚、间接性、不精确性以及人群和司法辖区适用性限制。`,
        "",
        "## 实用处置结论",
        "出现新发压迫性胸部不适时应立即呼叫急救并接受规范评估 [claim:CLM-001]；不得因服用速效救心丸而延误呼救或急诊评估 [claim:CLM-004]。",
      ].join("\n");
      await mkdir(path.join(project.workspaceDir, path.dirname(sourceA)), { recursive: true });
      await mkdir(path.join(project.workspaceDir, path.dirname(sourceB)), { recursive: true });
      await writeFile(path.join(project.workspaceDir, sourceA), sourceContents.get(sourceA), "utf8");
      await writeFile(path.join(project.workspaceDir, sourceB), sourceContents.get(sourceB), "utf8");
      await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), report, "utf8");
      await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), JSON.stringify({ claims }), "utf8");
      if (["tampered", "old-tampered"].includes(scenario)) {
        await writeFile(path.join(project.workspaceDir, sourceA), `${sourceContents.get(sourceA)}\nAuthored replacement.`, "utf8");
      }
      if (["old-missing", "reused", "old-tampered", "prior-turn-only"].includes(scenario)) {
        const old = new Date(Date.parse(run.startedAt) - 86_400_000);
        await Promise.all([sourceA, sourceB].map((source) => utimes(path.join(project.workspaceDir, source), old, old)));
      }
      history = [...previousHistory, {
        info: { id: `msg_clinical_provenance_${scenario}`, role: "assistant", time: { completed: Date.now() } },
        parts: [
          ...(scenario === "prior-turn-only" ? [] : retrievalParts),
          ...["clinical-evidence-report.md", "clinical-evidence-matrix.json"].map((filePath) => ({
            type: "tool",
            tool: "write",
            state: { status: "completed", input: { filePath } },
          })),
          { type: "text", text: "Completed." },
        ],
      }];
      const finished = await store.reconcileSession(project, binding.sessionId);
      assert.equal(finished.id, run.id);
      // Three outcomes since 2026-09-17. Sources a tool vouched for: delivered
      // clean. Sources nobody vouched for in this run: still delivered — the
      // report is on disk — and marked, with each unvouched path named, because
      // that is a gap a reader can be told about. Sources whose bytes changed
      // after a tool preserved them: withheld, the one case a reader cannot be
      // warned out of, since every quotation in the package rests on them.
      const tampered = ["tampered", "old-tampered"].includes(scenario);
      const vouched = ["valid", "reused", "guideline-warning"].includes(scenario);
      assert.equal(finished.status, tampered ? "failed" : "succeeded");
      assert.equal(finished.errorCode, tampered ? "specialist_evidence_integrity_failed" : null);
      assert.equal(finished.verification ?? null, tampered || vouched ? null : "unverified");
      if (!tampered && !vouched) {
        // The paths read are the ones the claims cite, so each is named as the
        // matrix's citation.
        for (const source of [sourceA, sourceB]) {
          assert.ok(
            noticeTexts(finished).some((notice) => notice.includes(`The evidence matrix cites ${source}, but no evidence tool reported preserving that file`)),
            JSON.stringify(finished.qualityNotices),
          );
        }
        assert.ok(finished.artifacts.includes("clinical-evidence-report.md"), JSON.stringify(finished.artifacts));
      }
      await store.closeProject(project, "canceled");
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
}

test("rejects browser-forged identity/model fields and unknown research sessions", async () => {
  await withApp(async ({ base }) => {
    await bind(base, "ses_open", { mode: "open-domain" });
    for (const field of ["mode", "agentId", "agentVersion", "runtimeAgent", "effectiveAgentId", "effectiveRuntimeAgent", "model", "prompt", "tokens"]) {
      const attempt = await startRun(base, "ses_open", "default", { [field]: "forged" });
      assert.equal(attempt.response.status, 400, field);
      assert.equal(attempt.body.code, "invalid_agent_run", field);
    }
    const missing = await startRun(base, "ses_missing");
    assert.equal(missing.response.status, 404);
    assert.equal(missing.body.code, "research_session_not_found");
  });
});

test("rejects every browser terminal-state mutation", async () => {
  await withApp(async ({ base }) => {
    await bind(base, "ses_open", { mode: "open-domain" });
    const started = await startRun(base, "ses_open");
    const startOnly = await fetch(`${base}/api/agent-runs`, {
      method: "POST",
      headers: projectHeaders("default", true),
      body: JSON.stringify({ sessionId: "ses_open" }),
    });
    assert.equal(startOnly.status, 404);
    const put = await finishRun(base, started.body.data.id, { status: "succeeded", artifacts: ["forged.md"] }, "default", "PUT");
    assert.equal(put.response.status, 404);
    assert.equal(put.body.code, "not_found");
    // PATCH names a run (C3) and takes a title and nothing else, so a status
    // or an artifact list is refused by name rather than folded in.
    const patch = await finishRun(base, started.body.data.id, { status: "succeeded", artifacts: ["forged.md"] }, "default", "PATCH");
    assert.equal(patch.response.status, 400);
    assert.equal(patch.body.code, "invalid_payload");
    const smuggled = await finishRun(base, started.body.data.id, { title: "改名", status: "succeeded" }, "default", "PATCH");
    assert.equal(smuggled.response.status, 400);
    const [run] = (await listRuns(base)).body.data;
    assert.equal(run.artifacts.includes("forged.md"), false);
    assert.notEqual(run.title, "改名");
  });
});

test("enforces bounded run count and ledger bytes without partial mutation", async () => {
  await withApp(async ({ app, base, dataDir }) => {
    // This fixture separately tests the count ceiling with a large unsegmented input.
    app.agentRuns.maxBytes = 1024 * 1024;
    await bind(base, "ses_open", { mode: "open-domain" });
    const ledgerDir = path.join(
      dataDir,
      "users",
      "dev",
      "projects",
      "default",
      ".openscience",
    );
    const ledgerFile = path.join(ledgerDir, "runs.jsonl");
    await mkdir(ledgerDir, { recursive: true });
    const timestamp = "2026-07-16T00:00:00.000Z";
    const events = Array.from({ length: 1000 }, (_, index) => ({
      event: "started",
      id: `run_${String(index).padStart(4, "0")}`,
      sessionId: `ses_${String(index).padStart(4, "0")}`,
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
      model: "deepseek/deepseek-v4-pro",
      createdAt: timestamp,
      startedAt: timestamp,
    }));
    await writeFile(ledgerFile, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");
    const before = await readFile(ledgerFile, "utf8");
    const result = await startRun(base, "ses_open");
    assert.equal(result.response.status, 409);
    assert.equal(result.body.code, "agent_run_limit_reached");
    assert.equal(await readFile(ledgerFile, "utf8"), before);

    await writeFile(ledgerFile, "x".repeat(1024 * 1024 + 1), "utf8");
    const listed = await listRuns(base);
    assert.equal(listed.response.status, 413);
    assert.equal(listed.body.code, "agent_runs_too_large");
  });
});

/**
 * The monitor's polls, driven by the test (`AgentRunStore`'s `monitorWait`).
 *
 * These tests assert what the monitor publishes *between* polls. Racing a
 * one-millisecond timer against the event loop failed them under IO pressure in
 * both directions: a poll that had not happened by a two-second wall-clock
 * deadline, and a monitor that ran out of `maxPolls` before the test wrote what
 * it was waiting for. Here a poll happens exactly when the test says so.
 */
function manualPolls() {
  /** @type {(() => void) | null} */
  let release = null;
  /** @type {(() => void)[]} */
  let parkedWaiters = [];
  return {
    /** @param {number} _ms @param {(wake: () => void) => void} onWake */
    wait(_ms, onWake) {
      return new Promise((resolve) => {
        release = () => resolve(undefined);
        onWake(release);
        const waiters = parkedWaiters;
        parkedWaiters = [];
        for (const waiter of waiters) waiter();
      });
    },
    /** Resolves once the monitor has finished the poll it is in and is waiting for the next. */
    parked() {
      return release ? Promise.resolve() : new Promise((resolve) => { parkedWaiters.push(() => resolve(undefined)); });
    },
    /** Let the monitor run `count` more polls, each to completion. */
    async step(count = 1) {
      for (let polled = 0; polled < count; polled++) {
        await this.parked();
        const next = release;
        release = null;
        next?.();
      }
      await this.parked();
    },
  };
}

/** A run fixture whose root history and run-side projection are both scriptable. */
async function delegatingRunFixture(t, { stallPolls = 3, maxPolls = 40, readChildSessionActivity = async () => [], readSessionHistory = null, progressPublishIntervalMs = 2_000, manual = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-projection-"));
  let store;
  t.after(async () => {
    await store?.closeAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const project = {
    id: "project-1", userId: "user-1", rootDir: root,
    metaDir: path.join(root, ".openscience"), workspaceDir: root,
  };
  await mkdir(project.metaDir, { recursive: true });
  await mkdir(path.join(root, ".evimed-run"), { recursive: true });
  const frames = [];
  // `run/progress` rides the same forwarder; kept apart so a test about the
  // projection's own frames counts only those.
  const progress = [];
  const polls = manualPolls();
  store = new AgentRunStore({ get: async () => ({ sessionId: "ses_deleg", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null }) }, {
    model: "deepseek/deepseek-v4-pro",
    monitorIntervalMs: 1,
    ...(manual ? { monitorWait: (/** @type {number} */ ms, /** @type {(wake: () => void) => void} */ onWake) => polls.wait(ms, onWake) } : {}),
    monitorMaxPolls: maxPolls,
    monitorStallPolls: stallPolls,
    progressPublishIntervalMs,
    // The root session never moves again after this: it delegated and is waiting.
    readSessionHistory: readSessionHistory ?? (async () => [{ info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "go" }] }]),
    readSessionStatus: async () => "running",
    readChildSessionActivity,
    runtimeWorkspaceRoot: () => root,
    onRunProjection: (_project, _run, type, data) => (type === "run/progress" ? progress : frames).push({ type, data }),
  });
  let currentRunId = "";
  const start = store.start.bind(store);
  store.start = async (...args) => { const run = await start(...args); currentRunId = run.id; await bindLegacyFixtureState(project,run.id); return run; };
  let projectionWrites = 0;
  const writeProjection = async (value) => {
    const target = path.join(root, ".evimed-run", "state.json");
    const temporary = `${target}.${projectionWrites += 1}.tmp`;
    await writeFile(temporary, typeof value === "string" ? value : JSON.stringify(currentRunId ? {...value,runId:currentRunId} : value), "utf8");
    await rename(temporary, target);
  };
  return { root, project, store, frames, progress, writeProjection, polls };
}

test("a run whose subagents are working is not judged stalled because its root session went quiet", async (t) => {
  // The stall threshold reads the root session's message and tool-call counts,
  // and a delegated stretch is exactly when those stop moving on purpose: the
  // orchestrator hands work to children and waits. Before the run's own
  // projection was read, that was indistinguishable from a run that had died,
  // and the real clinical questions — the ones that delegate most — were the
  // ones most likely to be killed by it.
  const { project, store, writeProjection } = await delegatingRunFixture(t);
  await writeProjection({ evidence: { total: 1, byStatus: { ready: 1 } }, budget: { children: 2 } });
  const run = await store.start(project, { sessionId: "ses_deleg" });

  // The authenticated event pump keeps seeing the child's session advance
  // while the root says nothing at all.
  let seq = 1;
  const ticking = setInterval(() => {
    store.noteKernelActivity(project, run.id, { sessionId: "ses_child", seq });
    seq += 1;
  }, 2);
  try {
    await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);
  } finally {
    clearInterval(ticking);
  }

  const [finished] = await store.list(project);
  assert.equal(finished.errorCode, "runtime_monitor_timeout", "it should run out the window, not be judged dead");
  // The stall signal must not even have fired: a delegating run whose children
  // are working has observable progress, and telling the researcher it looks
  // stuck would be as wrong as ending it was.
  assert.doesNotMatch(noticeTexts(finished).join("\n"), /没有可观测的进展/);
});

test("a running-subagent label without child activity does not keep a stalled run alive", async (t) => {
  // The workspace projection is model-writable. Its claim that a child is
  // running may explain a quiet root, but it cannot be the heartbeat that
  // keeps the run alive forever. Only changing kernel-owned child activity is
  // mirrored into the budget counters used by the stall signal.
  const { project, store, writeProjection } = await delegatingRunFixture(t, { stallPolls: 3, maxPolls: 40 });
  await writeProjection({
    evidence: { total: 0, byStatus: {} },
    budget: { steps: 4, tokens: 100, children: 1 },
    subagents: [{ deliverableId: "d1", capability: "research-brief", status: "running" }],
  });
  const run = await store.start(project, { sessionId: "ses_deleg" });
  store.noteKernelActivity({ ...project, id: "another-project" }, run.id, { sessionId: "ses_child", seq: 1 });
  await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);

  const [finished] = await store.list(project);
  // The judgement is unchanged and still exactly this precise — a
  // model-written "running" label is not a heartbeat. What changed is what the
  // judgement does: it says so and the run carries on to the global clock,
  // because a threshold is a guess about liveness and ending a run on a guess
  // is what left finished work undelivered.
  assert.match(noticeTexts(finished).join("\n"), /没有可观测的进展/, "a silent child must still reach the stall threshold");
  assert.equal(finished.errorCode, "runtime_monitor_timeout", "the stall threshold must not end the run any more");
});

test("a kernel-confirmed child sequence keeps a delegated run alive", async (t) => {
  let head = 10;
  const calls = [];
  const { project, store, writeProjection } = await delegatingRunFixture(t, {
    stallPolls: 3,
    maxPolls: 8,
    readChildSessionActivity: async (_project, parentSessionId, childSessionIds) => {
      calls.push({ parentSessionId, childSessionIds });
      head += 1;
      return [{ sessionId: "child-live", asOfSeq: head, running: true }];
    },
  });
  await writeProjection({
    evidence: { total: 0, byStatus: {} },
    budget: { children: 1 },
    subagents: [{ deliverableId: "d1", capability: "research-brief", status: "running", childSessionId: "child-live" }],
  });
  const run = await store.start(project, { sessionId: "ses_deleg" });
  await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);
  const [finished] = await store.list(project);
  assert.equal(finished.errorCode, "runtime_monitor_timeout", "changing authenticated child heads must prevent a false stall");
  assert.ok(calls.length >= 3);
  assert.deepEqual(calls[0], { parentSessionId: "ses_deleg", childSessionIds: ["child-live"] });
});

test("a child named only on its plan item, or only by a delegation receipt, is asked about", async (t) => {
  // Since 2026-09-18 a plan item carries its child's session id from the
  // moment the child exists, and the non-blocking delegate answers with it at
  // once. Neither the kernel's catalogue fact nor the `subagents` row is
  // needed any more for the kernel to be asked about a child — and a child
  // one of them names is still only a candidate the kernel has to confirm.
  const asked = new Set();
  const { project, store, writeProjection, polls } = await delegatingRunFixture(t, {
    stallPolls: 1_000,
    maxPolls: 400,
    manual: true,
    readChildSessionActivity: async (_project, parentSessionId, childSessionIds) => {
      assert.equal(parentSessionId, "ses_deleg");
      for (const id of childSessionIds) asked.add(id);
      return [];
    },
  });
  await writeProjection({
    plan: { items: [
      { id: "d1", title: "证据综述", status: "delegated", attempts: 0, childSessionId: "child-plan" },
      { id: "d2", title: "证据矩阵", status: "accepted", attempts: 1, childSessionId: "child-settled" },
    ] },
    evidence: {}, budget: { children: 2 },
  });
  const run = await store.start(project, { sessionId: "ses_deleg" });
  store.noteRunEvent(project, run.id, {
    sessionId: "ses_deleg",
    event: {
      type: "tool/result", seq: 7, callId: "c-7", tool: "evimed_delegate", status: "completed", narration: "",
      output: kernelToolText({ ok: true, data: { handle: "h-2", deliverableId: "d3", childSessionId: "child-receipt", status: "started" } }),
    },
  });
  // Polls are bounded by count, not by a wall-clock deadline: the receipt may
  // land before or after the first poll, and the next one reads it.
  for (let polled = 0; polled < 10 && !(asked.has("child-plan") && asked.has("child-receipt")); polled++) await polls.step();
  assert.ok(asked.has("child-plan") && asked.has("child-receipt"), `the monitor never asked about both children: ${JSON.stringify([...asked])}`);
  assert.equal(asked.has("child-settled"), false, "an accepted item's child is not a candidate");
  await store.closeAll();
});

test("a retry child's authenticated head replaces the failed child's stall signal", async (t) => {
  let retryHead = 20;
  let calls = 0;
  const seen = [];
  let publishRetry = async () => {};
  const { project, store, writeProjection } = await delegatingRunFixture(t, {
    stallPolls: 3,
    maxPolls: 8,
    readChildSessionActivity: async (_project, _parentSessionId, childSessionIds) => {
      calls += 1;
      seen.push([...childSessionIds]);
      const id = childSessionIds[0];
      if (id === "child-first" && calls === 3) await publishRetry();
      return id === "child-retry"
        ? [{ sessionId: id, asOfSeq: retryHead += 1, running: true }]
        : [{ sessionId: "child-first", asOfSeq: 10, running: true }];
    },
  });
  await writeProjection({
    subagents: [{ deliverableId: "d1", status: "running", childSessionId: "child-first" }],
    evidence: {}, budget: { children: 1 },
  });
  const run = await store.start(project, { sessionId: "ses_deleg" });
  publishRetry = () => writeProjection({
    subagents: [{ deliverableId: "d1", status: "running", childSessionId: "child-retry", retried: true }],
    evidence: {}, budget: { children: 2 },
  });
  await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);
  const [finished] = await store.list(project);
  assert.equal(finished.errorCode, "runtime_monitor_timeout");
  assert.ok(seen.some((ids) => ids[0] === "child-retry"), "the monitor never switched to the retry child");
});

test("candidate and running-state churn cannot replace per-child sequence progress", async (t) => {
  let calls = 0;
  let mutate = async () => {};
  const projection = (childSessionId, running) => ({
    subagents: [{ deliverableId: "d1", status: "running", childSessionId }],
    evidence: {}, budget: { children: 1 }, running,
  });
  const { project, store, writeProjection } = await delegatingRunFixture(t, {
    stallPolls: 3,
    maxPolls: 40,
    readChildSessionActivity: async (_project, _parentSessionId, childSessionIds) => {
      calls += 1;
      const id = childSessionIds[0];
      await mutate();
      return [{ sessionId: id, asOfSeq: 10, running: calls % 2 === 0 }];
    },
  });
  let next = "child-b";
  mutate = async () => {
    await writeProjection(projection(next, next === "child-a"));
    next = next === "child-a" ? "child-b" : "child-a";
  };
  await writeProjection(projection("child-a", true));
  const run = await store.start(project, { sessionId: "ses_deleg" });
  await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);
  const [finished] = await store.list(project);
  assert.match(noticeTexts(finished).join("\n"), /没有可观测的进展/);
  assert.equal(finished.errorCode, "runtime_monitor_timeout");
  assert.ok(calls >= 3, "the fixture did not exercise repeated candidate churn");
});

test("changing model-writable projection counters cannot keep a stalled run alive", async (t) => {
  const { project, store, writeProjection } = await delegatingRunFixture(t, { stallPolls: 3, maxPolls: 80 });
  let step = 1;
  await writeProjection({ evidence: { total: step, byStatus: { ready: step } }, budget: { steps: step, children: 1 } });
  const run = await store.start(project, { sessionId: "ses_deleg" });
  const pendingWrites = new Set();
  let projectionWriteError;
  const ticking = setInterval(() => {
    step += 1;
    const pending = writeProjection({ evidence: { total: step, byStatus: { ready: step } }, budget: { steps: step, children: 1 } });
    pendingWrites.add(pending);
    void pending.then(() => pendingWrites.delete(pending), (error) => {
      projectionWriteError = error;
      pendingWrites.delete(pending);
    });
  }, 2);
  try {
    await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);
  } finally {
    clearInterval(ticking);
    await Promise.all(pendingWrites);
  }
  if (projectionWriteError) throw projectionWriteError;

  const [finished] = await store.list(project);
  assert.match(noticeTexts(finished).join("\n"), /没有可观测的进展/, "workspace counters are display data, not a trusted heartbeat");
  assert.equal(finished.errorCode, "runtime_monitor_timeout");
});

test("a run-side projection that will not parse is a named notice, never evidence of a stall", async (t) => {
  // §14 rule 18. Counting an unreadable file as "did not move" would mean the
  // fix for stall misjudgement introduced a fresh source of it.
  const { project, store, writeProjection } = await delegatingRunFixture(t, { stallPolls: 2 });
  await writeProjection("{ this is not json");
  const run = await store.start(project, { sessionId: "ses_deleg" });
  await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);

  const [finished] = await store.list(project);
  assert.notEqual(finished.errorCode, "runtime_monitor_stalled", "an unreadable projection fed the stall counter");
  assert.ok(
    noticeTexts(finished).some((line) => /state\.json/.test(line)),
    `the unreadable projection was never said out loud: ${JSON.stringify(noticeTexts(finished))}`,
  );
  // Said once, not once per poll: the monitor woke many times over the same file.
  assert.equal(noticeTexts(finished).filter((line) => /state\.json/.test(line)).length, 1);
});

test("projection frames are sent when the projection changes and not on every poll", async (t) => {
  // Keep the observer alive for the full timing window. A low poll count made
  // this test depend on incidental ledger I/O being slow enough to prevent the
  // monitor from reaching its timeout before the final projection update.
  const { project, store, frames, writeProjection, polls } = await delegatingRunFixture(t, { stallPolls: 0, maxPolls: 400, manual: true });
  await writeProjection({ evidence: { total: 1, byStatus: { ready: 1 } }, budget: { steps: 3, tokens: 10, children: 1, limits: { maxSteps: 100 } } });
  const run = await store.start(project, { sessionId: "ses_deleg" });
  await polls.parked();
  const afterFirst = frames.length;
  assert.ok(afterFirst >= 2, `the first read must send both frames, got ${JSON.stringify(frames)}`);
  assert.deepEqual(frames.filter((frame) => frame.type === "evidence/update")[0].data, { total: 1, byStatus: { ready: 1 } });
  assert.deepEqual(frames.filter((frame) => frame.type === "budget/update")[0].data, { steps: 3, tokens: 10, children: 1, limits: { maxSteps: 100 } });

  // Many more polls over an unchanged file must add nothing.
  await polls.step(20);
  assert.equal(frames.length, afterFirst, "an unchanged projection was republished");

  // Only what changed goes out again.
  await writeProjection({ evidence: { total: 2, byStatus: { ready: 2 } }, budget: { steps: 3, tokens: 10, children: 1, limits: { maxSteps: 100 } } });
  await polls.step();
  assert.ok(frames.length > afterFirst, "a changed projection was not published");
  const added = frames.slice(afterFirst);
  assert.ok(added.length >= 1, "a changed projection was not published");
  assert.ok(added.every((frame) => frame.type === "evidence/update"), `the budget was unchanged and must not be resent: ${JSON.stringify(added)}`);
  store.monitors.get(run.id)?.cancel();
});

test("a deliverable's verdict reaches the browser while the run is still repairing", async (t) => {
  // The stream has declared `deliverable/update` since it was written, the
  // browser has had the listener, the fold case and the `deliverables` array
  // since then, and nothing anywhere sent one — so the panel that shows why a
  // package was sent back was empty on every run that ever produced one.
  //
  // Published on the monitor's existing cycle, from the run's own plan index,
  // and debounced per deliverable: the index is rewritten whenever any item
  // moves, so digesting the whole list would resend every item every time one
  // of them was graded.
  const { project, store, frames, writeProjection, polls } = await delegatingRunFixture(t, { stallPolls: 0, maxPolls: 400, manual: true });
  const plan = (items) => ({ plan: { revision: 1, items }, evidence: { total: 0, byStatus: {} }, budget: {} });
  await writeProjection(plan([
    { id: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", title: "证据综述", status: "submitted", childSessionId: "child-1", attempts: 1, lastIssues: [] },
    { id: "d2", contractKind: "research-brief", capability: "research-brief", title: "简报", status: "planned", childSessionId: null, attempts: 0, lastIssues: [] },
  ]));
  const run = await store.start(project, { sessionId: "ses_deleg" });
  await polls.parked();

  const first = frames.filter((frame) => frame.type === "deliverable/update");
  assert.equal(first.length, 2, `both planned deliverables must be published once: ${JSON.stringify(first)}`);
  assert.deepEqual(first[0].data, {
    id: "d1",
    contractKind: "clinical-evidence-report",
    capability: "clinical-evidence-synthesis",
    title: "证据综述",
    status: "submitted",
    attempts: 1,
    childSessionId: "child-1",
    issues: [],
    mustFixCount: 0,
  });
  assert.equal(first[1].data.childSessionId, null, "an undelegated item names no child rather than a made-up one");

  // Many more polls over an unchanged plan must add nothing.
  await polls.step(20);
  assert.equal(frames.filter((frame) => frame.type === "deliverable/update").length, 2, "an unchanged plan was republished");

  // Only the item that moved goes out again, and it carries the gate's own
  // issue list — which is exactly what the repair loop sends back to the run.
  await writeProjection(plan([
    {
      id: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", title: "证据综述",
      status: "rejected", childSessionId: "child-1", attempts: 1,
      lastIssues: [
        { code: "claim_unquoted", message: "第 3 条结论没有逐字引用支撑", severity: "required", path: "clinical-evidence-report.md", line: 42 },
        { code: "section_share", message: "背景章节占比偏高", severity: "made-up-severity" },
      ],
    },
    { id: "d2", contractKind: "research-brief", capability: "research-brief", title: "简报", status: "planned", childSessionId: null, attempts: 0, lastIssues: [] },
  ]));
  await polls.step();
  const after = frames.filter((frame) => frame.type === "deliverable/update").slice(2);
  assert.equal(after.length, 1, `only the deliverable that moved must be resent: ${JSON.stringify(after)}`);
  assert.equal(after[0].data.status, "rejected");
  assert.deepEqual(after[0].data.issues, [
    { code: "claim_unquoted", message: "第 3 条结论没有逐字引用支撑", severity: "required", path: "clinical-evidence-report.md", line: 42 },
    // A severity the browser has no label for is shown as advisory rather than
    // dropped: losing the sentence is worse than mislabelling its urgency.
    { code: "section_share", message: "背景章节占比偏高", severity: "advisory" },
  ]);
  store.monitors.get(run.id)?.cancel();
});

test("a deliverable a run wrote under an unknown contract kind is published without a label it cannot render", async (t) => {
  // The plan index is a file the container wrote, so its contract kind is
  // input. A kind `@evimed/domain` does not know travels as an empty string —
  // the browser then says 契约种类未知 rather than printing an identifier at a
  // Chinese-reading researcher.
  const { project, store, frames, writeProjection, polls } = await delegatingRunFixture(t, { stallPolls: 0, maxPolls: 400, manual: true });
  await writeProjection({
    plan: { revision: 1, items: [{ id: "d1", contractKind: "not-a-contract-kind", status: "not-a-status", capability: "x", title: "" }] },
  });
  const run = await store.start(project, { sessionId: "ses_deleg" });
  await polls.parked();
  const published = frames.filter((frame) => frame.type === "deliverable/update");
  assert.equal(published.length, 1);
  assert.equal(published[0].data.contractKind, "");
  assert.equal(published[0].data.status, "planned", "a status outside PLAN_ITEM_STATES must not travel as one");
  assert.equal(published[0].data.title, "d1", "a titleless item falls back to its id rather than rendering blank");
  store.monitors.get(run.id)?.cancel();
});

test("a run that stops making progress is told so, and is not ended on that guess", async () => {
  // start/dispatch/finish cannot distinguish a long run from a dead one, so
  // progress is recorded and a quiet stretch is detected. What that detection
  // is allowed to do is the part that changed: it reports, and the global clock
  // decides. Ending a run because a counter stopped moving is an inference
  // about liveness, and the runs it was wrong about — the delegating clinical
  // ones — were the ones with finished work in the workspace.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-stall-"));
  try {
    const project = {
      id: "project-1", userId: "user-1", rootDir: root,
      metaDir: path.join(root, ".openscience"), workspaceDir: root,
    };
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_stall", mode: "open-domain",
      agentId: null, agentVersion: null, runtimeAgent: null,
    };
    let history = [{ info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "go" }] }];
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1,
      monitorMaxPolls: 500,
      monitorStallPolls: 3,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "running",
      runtimeWorkspaceRoot: () => root,
    });
    const run = await store.start(project, { sessionId: "ses_stall" });

    // Move once, then go quiet.
    history = [...history, { info: { id: "m2", role: "assistant" }, parts: [{ type: "tool", tool: "health" }] }];
    await awaitBackgroundMonitor(store.monitors.get(run.id)?.promise);

    const [finished] = await store.list(project);
    assert.match(noticeTexts(finished).join("\n"), /没有可观测的进展/, "the quiet stretch must still be detected and reported");
    assert.equal(finished.errorCode, "runtime_monitor_timeout", "only the global clock ends a run");
    assert.ok(finished.observedToolCalls >= 1, "the progress it did make is recorded");
    // Said once. A notice repeated every poll is a log, and the run row caps
    // notices, so a chatty one would push the real findings off the end.
    assert.equal(noticeTexts(finished).filter((notice) => /没有可观测的进展/.test(notice)).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("keeps identical session and run ids project-scoped", async () => {
  await withApp(async ({ base }) => {
    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "second", name: "Second" }),
    });
    assert.equal(created.status, 200);
    await bind(base, "ses_shared", { mode: "open-domain" });
    await bind(base, "ses_shared", { mode: "open-domain" }, "second");
    const first = await startRun(base, "ses_shared");
    const second = await startRun(base, "ses_shared", "second");
    assert.equal(first.response.status, 202);
    assert.equal(second.response.status, 202);

    // The name of this test is the assertion: both projects must really be
    // holding the same session id, and each must see only its own run. Without
    // checking the ids the test passes even when the collision never happens,
    // which is the case it exists to cover.
    assert.equal(first.body.data.sessionId, "ses_shared");
    assert.equal(second.body.data.sessionId, "ses_shared");

    const firstRuns = (await listRuns(base)).body.data;
    const secondRuns = (await listRuns(base, "second")).body.data;
    assert.equal(firstRuns.length, 1);
    assert.equal(secondRuns.length, 1);
    assert.equal(firstRuns[0].id, first.body.data.id);
    assert.equal(secondRuns[0].id, second.body.data.id);
    assert.notEqual(firstRuns[0].id, secondRuns[0].id);
  });
});

test("refuses a symlinked run ledger", async () => {
  await withApp(async ({ base, dataDir }) => {
    await bind(base, "ses_open", { mode: "open-domain" });
    const ledgerDir = path.join(
      dataDir,
      "users",
      "dev",
      "projects",
      "default",
      ".openscience",
    );
    await mkdir(ledgerDir, { recursive: true });
    const outside = path.join(dataDir, "outside-runs.jsonl");
    await writeFile(outside, "", "utf8");
    await symlink(outside, path.join(ledgerDir, "runs.jsonl"));
    const result = await startRun(base, "ses_open");
    assert.equal(result.response.status, 403);
    assert.equal(result.body.code, "path_forbidden");
  });
});

test("server monitor owns terminal state and records only existing structured artifacts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-monitor-"));
  let project, store;
  try {
    project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, "reports"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await writeFile(path.join(project.workspaceDir, "reports", "real.md"), "real", "utf8");
    const binding = {
      sessionId: "ses_monitored",
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: "1.2.2",
      runtimeAgent: "evimed-adr-analysis",
    };
    let reads = 0;
    store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "adr-analysis",
          version: "1.2.2",
          runtimeAgent: "evimed-adr-analysis",
          outputs: [{ path: "reports/real.md", required: true }],
          completionChecks: ["requiredOutputsExist"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1,
      monitorMaxPolls: 20,
      readSessionHistory: async () => {
        reads += 1;
        if (reads === 1) return [];
        await writeFile(path.join(project.workspaceDir, "reports", "real.md"), "updated this turn", "utf8");
        return [{
          info: { id: "msg_monitored", role: "assistant", time: { completed: Date.now() } },
          parts: [
            { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "reports/real.md" } } },
            { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "reports/missing.md" } } },
            { type: "text", text: "done" },
          ],
        }];
      },
    });

    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    assert.equal(started.status, "running");
    const observedRun = (await store.list(project))[0];
    const monitor = store.monitors.get(observedRun.id);
    if (monitor) await awaitBackgroundMonitor(monitor.promise);
    const finished = (await store.list(project))[0];
    assert.equal(finished.status, "succeeded");
    assert.deepEqual(finished.artifacts, ["reports/real.md"]);
    assert.equal((await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8")).includes("missing.md"), false);

    await store.start(project, { sessionId: binding.sessionId });
    assert.equal((await store.list(project)).length, 2);
    await store.closeProject(project, "canceled");
    assert.equal((await store.list(project))[0].status, "canceled");
  } finally {
    if (store && project) await store.closeProject(project, "canceled");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a completed tool step cannot finish a busy multi-step run and artifacts are collected across the whole turn", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-multistep-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, "reports"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await writeFile(path.join(project.workspaceDir, "reports", "final.md"), "final", "utf8");
    const binding = {
      sessionId: "ses_multistep",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    let sessionStatus = "busy";
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => history,
      readSessionStatus: async () => sessionStatus,
    });

    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    history = [{
      info: { id: "msg_tool_step", role: "assistant", time: { completed: Date.now() } },
      parts: [
        { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "reports/final.md" } } },
        { type: "tool", tool: "evimed-research_evimed_literature_search", state: { status: "error", input: {} } },
      ],
    }];
    const whileBusy = await store.reconcileSession(project, binding.sessionId);
    assert.equal(whileBusy.status, "running");
    assert.equal((await store.list(project))[0].finishedAt, null);

    history.push({
      info: { id: "msg_final_answer", role: "assistant", time: { completed: Date.now() + 1 } },
      parts: [{ type: "text", text: "Research completed." }],
    });
    sessionStatus = "idle";
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, started.id);
    // The research call that never answered is said, and decides nothing: the
    // turn ended on its own with a file written and an answer given.
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    assert.deepEqual(finished.artifacts, ["reports/final.md"]);
    assert.ok(
      noticeTexts(finished).some((line) => line.startsWith("Research tool literature_search failed 1 time(s)")),
      `the failed search is a notice: ${JSON.stringify(finished.qualityNotices)}`,
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// A research tool that failed and that nothing later got through never ends a
// run that ended on its own (2026-10-04). Until then this table pinned the
// opposite for the calls it called "invalid": two of its rows ended `failed /
// runtime_tool_error` over a package the run had delivered. What it asserts now
// is the one rule — every uncorrected failure is a notice naming its tool and
// its code, a corrected one and a source nobody configured are not — whatever
// the code says, because a list of codes always lags the codes.
test("no research tool failure fails a run that ended on its own, and each one the run never got past is said once per tool", async (t) => {
  const scenarios = [
    {
      name: "unavailable open-access source",
      notice: { tool: "open_access_full_text", code: "full_text_not_available" },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_open_access_full_text",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              error: { code: "full_text_not_available" },
            }),
          },
        },
      ],
    },
    {
      // A deployment with no Unpaywall address configured cannot read closed
      // sources. That is a host gap the agent is told to record and work
      // around, and it was failing otherwise complete runs.
      name: "unpaywall credential missing on the host",
      notice: null,
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_open_access_full_text",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              error: { code: "public_source_unpaywall_credential_missing" },
            }),
          },
        },
      ],
    },
    {
      name: "source that is simply not open access",
      notice: { tool: "open_access_full_text", code: "public_source_pdf_not_open_access" },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_open_access_full_text",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              error: { code: "public_source_pdf_not_open_access" },
            }),
          },
        },
      ],
    },
    {
      // A downstream specialist service that crashed. The production run that
      // exposed this wrote all seven deliverables, then was failed because the
      // research-topic service died on a PubMed 429 and a missing plotting
      // library — an outage in a helper container and an upstream rate limit,
      // neither a defect in the analysis it was helping with.
      name: "downstream specialist service that could not complete",
      notice: { tool: "research_topic_selection", code: "specialist_execution_failed" },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_research_topic_selection",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              summary: "PubMed 限流(429) … matplotlib not available",
              error: { code: "specialist_execution_failed" },
            }),
          },
        },
      ],
    },
    {
      // The refusal that failed a production run. The agent asked for a page
      // outside the approved official-document set, the gateway said no, and
      // the agent obeyed and went elsewhere — then the run was failed for
      // having asked. A guardrail the agent respected is the guardrail working.
      // Since `web_read` reads any public page, the refusals left are the
      // site's own: its robots.txt, or a page no browser could open.
      name: "a web page the gateway refused to read",
      notice: { tool: "web_read", code: "web_read_robots_disallowed" },
      parts: [
        {
          type: "tool",
          tool: "mcp__evimed__web_read",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              summary: "closed.example.org's robots.txt does not allow reading this page; use another source for it.",
              error: { code: "web_read_robots_disallowed" },
            }),
          },
        },
      ],
    },
    {
      // Transport died before either side said anything. The MCP client
      // reports it as a bare string with no JSON envelope, so no code parses
      // out and it fell through to terminal — the most recoverable class of
      // failure treated as the least. In production it survived only because a
      // later call to the same tool happened to succeed.
      name: "MCP transport timeout with no structured error code",
      notice: { tool: "open_access_full_text", code: null },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_open_access_full_text",
          state: { status: "error", error: "MCP error -32001: Request timed out" },
        },
      ],
    },
    {
      // The gateway could not parse what the run sent it — the run's own
      // defect rather than a source declining to be read, and the gateway draws
      // that line itself: 403 refuses, 400 rejects. It was the one row besides
      // the dedup input that failed a run; it is a notice like the rest.
      name: "malformed request the gateway could not parse",
      notice: { tool: "biomedical_source_search", code: "public_source_gateway_url_invalid" },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_biomedical_source_search",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              error: { code: "public_source_gateway_url_invalid" },
            }),
          },
        },
      ],
    },
    {
      // The tolerance used to require the tool to be on a hand-written list of
      // "evidence source" tools. openFDA answering 400 is the same unreachable
      // source whether literature search or an adverse-event query asked it,
      // and a run that produced every deliverable failed over the difference.
      name: "adverse-event query whose public source was unreachable",
      notice: { tool: "adr_case_query", code: "public_source_http_error" },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_adr_case_query",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              error: { code: "public_source_http_error" },
            }),
          },
        },
      ],
    },
    {
      name: "uncorrected invalid deduplication input",
      notice: { tool: "evidence_deduplicate", code: "invalid_input" },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_evidence_deduplicate",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              error: { code: "invalid_input" },
            }),
          },
        },
      ],
    },
    {
      name: "corrected invalid deduplication input",
      notice: null,
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_evidence_deduplicate",
          state: {
            status: "error",
            error: JSON.stringify({
              status: "error",
              error: { code: "invalid_input" },
            }),
          },
        },
        {
          type: "tool",
          tool: "evimed-research_evimed_evidence_deduplicate",
          state: {
            status: "completed",
            output: JSON.stringify({ status: "success", data: { records: [] } }),
          },
        },
      ],
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-research-recovery-"));
      try {
        const project = {
          id: "project-1",
          userId: "user-1",
          rootDir: root,
          workspaceDir: path.join(root, "workspace"),
          metaDir: path.join(root, ".openscience"),
        };
        await mkdir(project.workspaceDir, { recursive: true });
        await mkdir(project.metaDir, { recursive: true });
        const binding = {
          sessionId: `ses_${scenario.name.replace(/\W+/g, "_")}`,
          mode: "open-domain",
          agentId: null,
          agentVersion: null,
          runtimeAgent: null,
        };
        let history = [];
        const store = new AgentRunStore({ get: async () => binding }, {
          model: "deepseek/deepseek-v4-pro",
          readSessionHistory: async () => history,
          readSessionStatus: async () => "idle",
        });
        store.scheduleMonitor = () => {};
        await store.start(project, { sessionId: binding.sessionId });
        history = [{
          info: { id: "msg_research_recovery", role: "assistant", time: { completed: Date.now() + 10 } },
          parts: [...scenario.parts, { type: "text", text: "Research completed." }],
        }];
        const result = await store.reconcileSession(project, binding.sessionId);
        assert.equal(result.status, "succeeded");
        assert.equal(result.errorCode, null);
        const said = result.qualityNotices.filter((notice) => notice.code === "run_tool_failed");
        if (scenario.notice === null) {
          assert.deepEqual(said, [], "nothing to say about a call that was corrected or that named a source nobody configured");
        } else {
          assert.equal(said.length, 1, "one notice for the tool");
          const { tool, code } = scenario.notice;
          assert.equal(said[0].text, `Research tool ${tool} failed 1 time(s)${code ? ` (${code})` : ""} and no later call of it succeeded.`);
          assert.match(said[0].detail, /有 1 次没有成功，之后也没有成功的同类调用；成果照常交付/);
          assert.doesNotMatch(said[0].detail, new RegExp(tool), "the reader is told what was attempted, never a tool's name");
        }
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    });
  }
});

test("one running run per session is enforced and workspace files cannot forge meta ledger", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-single-"));
  let project, recovered;
  try {
    project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, ".evimed"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await writeFile(path.join(project.workspaceDir, ".evimed", "runs.jsonl"), "forged\n", "utf8");
    const binding = { sessionId: "ses_one", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
    });
    await store.start(project, { sessionId: binding.sessionId });
    await assert.rejects(
      () => store.start(project, { sessionId: binding.sessionId }),
      (error) => error?.code === "agent_run_active",
    );
    assert.equal((await store.list(project)).length, 1);
    recovered = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1,
      monitorMaxPolls: 20,
      readSessionHistory: async () => [{
        info: { id: "msg_recovered", role: "assistant", time: { completed: Date.now() } },
        parts: [{ type: "text", text: "recovered" }],
      }],
    });
    await recovered.recover(project);
    const observedRun = (await recovered.list(project))[0];
    const monitor = recovered.monitors.get(observedRun.id);
    if (monitor) await awaitBackgroundMonitor(monitor.promise);
    assert.equal((await recovered.list(project))[0].status, "succeeded");
    await recovered.start(project, { sessionId: binding.sessionId });
    assert.equal((await recovered.list(project)).length, 2);
    await recovered.closeProject(project, "canceled");
  } finally {
    if (recovered && project) await recovered.closeProject(project, "canceled");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("maps runtime-visible absolute artifacts to the host workspace and rejects unsafe files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-runtime-path-"));
  let project, store;
  try {
    project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, "reports"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await writeFile(path.join(project.workspaceDir, "reports", "real.md"), "real", "utf8");
    const outside = path.join(root, "outside.md");
    await writeFile(outside, "outside", "utf8");
    await symlink(outside, path.join(project.workspaceDir, "reports", "linked.md"));
    const binding = {
      sessionId: "ses_runtime_paths",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let reads = 0;
    store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1,
      monitorMaxPolls: 20,
      runtimeWorkspaceRoot: async () => "/workspace",
      readSessionHistory: async () => {
        reads += 1;
        if (reads === 1) return [];
        return [{
          info: { id: "msg_new", role: "assistant", time: { completed: Date.now() } },
          parts: [
            { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "/workspace/reports/real.md" } } },
            { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "/workspace/reports/missing.md" } } },
            { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "/workspace/reports/linked.md" } } },
            { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "/workspace/../outside.md" } } },
          ],
        }];
      },
    });

    await store.start(project, { sessionId: binding.sessionId });
    const observedRun = (await store.list(project))[0];
    const monitor = store.monitors.get(observedRun.id);
    if (monitor) await awaitBackgroundMonitor(monitor.promise);
    const run = (await store.list(project))[0];
    assert.equal(run.status, "succeeded");
    assert.deepEqual(run.artifacts, ["reports/real.md"]);
  } finally {
    if (store && project) await store.closeProject(project, "canceled");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("fails baseline history closed and uses a persisted message cursor instead of old assistant history", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-cursor-"));
  let project, store;
  try {
    project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_cursor",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const oldAssistant = {
      info: { id: "msg_old", role: "assistant", time: { completed: Date.now() - 1000 } },
      parts: [{ type: "text", text: "old answer" }],
    };
    let baselineFails = true;
    let history = [oldAssistant];
    store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1,
      monitorMaxPolls: 100,
      readSessionHistory: async () => {
        if (baselineFails) throw new Error("transient history outage");
        return history;
      },
    });

    await assert.rejects(
      () => store.start(project, { sessionId: binding.sessionId }),
      (error) => error?.code === "runtime_history_unavailable",
    );
    assert.deepEqual(await store.list(project), []);

    baselineFails = false;
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal((await store.list(project))[0].status, "running");
    // The ledger is JSONL and now carries progress events too, so take the
    // start event rather than parsing the whole file as one object.
    const startedEvent = (await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line)).find((event) => event.event === "started");
    assert.equal(startedEvent.baselineCursor, "msg_old");

    history = [
      oldAssistant,
      {
        info: { id: "msg_new", role: "assistant", time: { completed: Date.now() } },
        parts: [{ type: "text", text: "new answer" }],
      },
    ];
    const observedRun = (await store.list(project))[0];
    const monitor = store.monitors.get(observedRun.id);
    if (monitor) await awaitBackgroundMonitor(monitor.promise);
    assert.equal((await store.list(project))[0].status, "succeeded");
    assert.equal((await store.list(project))[0].id, started.id);
  } finally {
    if (store && project) await store.closeProject(project, "canceled");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("records what was asked, bounded, so a run list is not a list of hashes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-question-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    // One session per dispatch: a session may only have one run in flight.
    const store = new AgentRunStore({
      get: async (_project, sessionId) => ({
        sessionId,
        mode: "open-domain",
        agentId: null,
        agentVersion: null,
        runtimeAgent: null,
      }),
    }, {
      model: "deepseek/deepseek-v4-flash",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
    });
    store.scheduleMonitor = () => {};

    const run = await store.dispatch(project, {
      sessionId: "ses_question",
      dispatchId: "turn_question",
      question: "  速效救心丸开封后\n  多久失效？  ",
    }, async () => ({ accepted: true }));
    // Whitespace collapsed: the prompt arrives with the newlines the composer
    // put in it, and a run row is one line.
    assert.equal(run.question, "速效救心丸开封后 多久失效？");

    const long = await store.dispatch(project, {
      sessionId: "ses_long",
      dispatchId: "turn_long",
      question: "问".repeat(400),
    }, async () => ({ accepted: true }));
    assert.ok(long.question.length <= 161, `preview was ${long.question.length} characters`);
    assert.ok(long.question.endsWith("…"));

    // A dispatch that names no question still works; the row falls back to the id.
    const plain = await store.dispatch(project, {
      sessionId: "ses_plain",
      dispatchId: "turn_plain",
    }, async () => ({ accepted: true }));
    assert.equal(plain.question, null);

    // It survives a reload, because the row is read back from the ledger.
    const reloaded = (await store.list(project)).find((item) => item.dispatchId === "turn_question");
    assert.equal(reloaded.question, "速效救心丸开封后 多久失效？");
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("atomically reserves one dispatch and rejects a different active turn", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-dispatch-conflict-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_dispatch",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
    });
    let release;
    let promptCalls = 0;
    const gate = new Promise((resolve) => { release = resolve; });
    const first = store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_first",
    }, async () => {
      promptCalls += 1;
      await gate;
      return { accepted: true };
    });
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await store.list(project)).length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await assert.rejects(
      () => store.dispatch(project, {
        sessionId: binding.sessionId,
        dispatchId: "turn_second",
      }, async () => ({ accepted: true })),
      (error) => error?.code === "agent_run_active",
    );
    const duplicate = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_first",
    }, async () => {
      promptCalls += 1;
      return { accepted: true };
    });
    assert.equal(duplicate.dispatchId, "turn_first");
    assert.equal(promptCalls, 1);
    release();
    const accepted = await first;
    assert.equal(accepted.dispatchStatus, "accepted");
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("concurrent identical dispatch ids elect exactly one prompt sender", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-dispatch-owner-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_same_dispatch",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let baselineCalls = 0;
    let releaseBaselines;
    const baselineBarrier = new Promise((resolve) => { releaseBaselines = resolve; });
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => {
        baselineCalls += 1;
        if (baselineCalls === 2) releaseBaselines();
        await baselineBarrier;
        return [];
      },
    });
    const senderEntered = Promise.withResolvers();
    let senderCalls = 0;
    let releaseSender;
    const senderBarrier = new Promise((resolve) => { releaseSender = resolve; });
    const sender = async () => {
      senderCalls += 1;
      senderEntered.resolve();
      await senderBarrier;
      return { accepted: true };
    };

    const dispatches = [
      store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_same" }, sender),
      store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_same" }, sender),
    ];
    const concurrent = Promise.all(dispatches);
    let senderDeadline;
    try {
      await Promise.race([
        senderEntered.promise,
        new Promise((_, reject) => {
          senderDeadline = setTimeout(() => reject(new Error("Prompt sender did not start")), 5_000);
        }),
        concurrent.then(() => { throw new Error("Dispatches settled without a blocked prompt sender"); }),
      ]);
      assert.equal(senderCalls, 1);
      releaseSender();
      const [first, second] = await concurrent;
      assert.equal(first.id, second.id);
      assert.equal(senderCalls, 1);
      assert.equal((await store.list(project)).length, 1);
    } finally {
      clearTimeout(senderDeadline);
      releaseBaselines();
      releaseSender();
      await Promise.allSettled(dispatches);
      await store.closeProject(project, "canceled");
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("restart recovery converts an orphaned dispatching run to unknown and never replays it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-dispatch-restart-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_restart_dispatch",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const beforeRestart = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
    });
    const orphaned = await beforeRestart.createRun(project, binding, {
      baselineCursor: null,
      dispatchId: "turn_restart",
    });
    assert.equal(orphaned.dispatchStatus, "dispatching");

    const recovered = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
    });
    await recovered.recover(project);
    const [unknown] = await recovered.list(project);
    assert.equal(unknown.dispatchStatus, "unknown");
    let senderCalls = 0;
    const repeated = await recovered.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_restart",
    }, async () => {
      senderCalls += 1;
      return { accepted: true };
    });
    assert.equal(repeated.dispatchStatus, "unknown");
    assert.equal(senderCalls, 0);
    await recovered.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a definitively rejected prompt terminally fails its reserved run", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-dispatch-rejected-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_rejected",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
    });
    await assert.rejects(
      () => store.dispatch(project, {
        sessionId: binding.sessionId,
        dispatchId: "turn_rejected",
      }, async () => ({ accepted: false })),
      (error) => error?.code === "runtime_prompt_rejected",
    );
    const [run] = await store.list(project);
    assert.equal(run.status, "failed");
    assert.equal(run.errorCode, "runtime_prompt_rejected");
    assert.equal(run.dispatchStatus, "rejected");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("hosted dispatch survives a lost browser response and an idempotent repeat never resends the prompt", async () => {
  await withApp(async ({ base }) => {
    // The browser asks the control plane for a session; it never asks a kernel.
    const createdResponse = await fetch(`${base}/api/runtime/sessions`, {
      method: "POST",
      headers: projectHeaders("default", true),
      body: "{}",
    });
    const session = (await createdResponse.json()).data;
    assert.equal(createdResponse.status, 200);
    assert.equal((await bind(base, session.id, { mode: "open-domain" })).status, 200);
    const dispatchId = "turn_lost_response";
    const target = new URL("/api/agent-runs/dispatch", base);
    await new Promise((resolve, reject) => {
      const req = httpRequest(target, {
        method: "POST",
        headers: {
          ...projectHeaders("default", true),
          "Content-Length": Buffer.byteLength(JSON.stringify({ sessionId: session.id, dispatchId, text: "only once" })),
        },
      }, (res) => {
        res.destroy();
        resolve();
      });
      req.once("error", reject);
      req.end(JSON.stringify({ sessionId: session.id, dispatchId, text: "only once" }));
    });

    const repeated = await dispatchRun(base, session.id, dispatchId, "only once");
    assert.ok([200, 202].includes(repeated.response.status));
    assert.equal(repeated.body.data.dispatchId, dispatchId);
    await untilDispatched(base, repeated.body.data.id);
    const historyResponse = await fetch(
      `${base}/api/runtime/sessions/${encodeURIComponent(session.id)}/transcript`,
      { headers: projectHeaders() },
    );
    const transcript = (await historyResponse.json()).data;
    assert.equal(transcript.messages.filter((message) => message.role === "user").length, 1);
  });
});

test("requires an evidence agent's cited sources to all be recorded in its snapshot", async () => {
  for (const scenario of ["recorded", "unrecorded"]) {
    /** @type {string[]} */
    const repairs = [];
    const root = await mkdtemp(path.join(tmpdir(), `os-agent-run-snapshot-${scenario}-`));
    try {
      const project = {
        id: "project-1",
        userId: "user-1",
        rootDir: root,
        workspaceDir: path.join(root, "workspace"),
        metaDir: path.join(root, ".openscience"),
      };
      await mkdir(project.workspaceDir, { recursive: true });
      await mkdir(project.metaDir, { recursive: true });
      const binding = {
        sessionId: `ses_snapshot_${scenario}`,
        mode: "open-domain",
        agentId: null,
        agentVersion: null,
        runtimeAgent: null,
      };
      let history = [];
      const store = new AgentRunStore({ get: async () => binding }, {
        agentRegistry: {
          get: () => ({
            id: "comprehensive-drug-evaluation",
            version: "1.0.0",
            runtimeAgent: "evimed-comprehensive-drug-evaluation",
            outputs: [
              { path: "comprehensive-evaluation-report.md", required: true },
              { path: "evidence-snapshot.json", required: true },
            ],
            completionChecks: ["requiredOutputsExist", "citationsResolvable", "citedSourcesRecorded"],
          }),
        },
        model: "deepseek/deepseek-v4-pro",
        monitorIntervalMs: 60_000,
        monitorMaxPolls: 20,
        // Server-side repair rounds are off by default since 2026-09-17; this
        // case is about what such a round says when a deployment turns them on.
        maxClinicalRepairAttempts: 2,
        readSessionHistory: async () => history,
        readSessionStatus: async () => "idle",
      });
      store.scheduleMonitor = () => {};
      const run = await store.dispatch(project, {
        sessionId: binding.sessionId,
        dispatchId: `turn_snapshot_${scenario}`,
        effectiveAgentId: "comprehensive-drug-evaluation",
        effectiveAgentVersion: "1.0.0",
        effectiveRuntimeAgent: "evimed-comprehensive-drug-evaluation",
      }, async (_session, _record, repairText) => { if (repairText) repairs.push(repairText); return { accepted: true }; });

      const citedUrl = "https://www.nmpa.gov.cn/label/example-a";
      const recordedUrl = scenario === "recorded" ? citedUrl : "https://www.nmpa.gov.cn/label/example-b";
      await writeFile(
        path.join(project.workspaceDir, "comprehensive-evaluation-report.md"),
        // Bare URL in Chinese prose with a trailing full-width period, so the
        // check must strip 。 to match the URL recorded in the snapshot JSON.
        `# 综合评价\n\n标签证据参见 ${citedUrl}。`,
        "utf8",
      );
      await writeFile(
        path.join(project.workspaceDir, "evidence-snapshot.json"),
        JSON.stringify({ sources: [{ url: recordedUrl, identifier: "NMPA-A" }] }),
        "utf8",
      );
      history = [{
        info: { id: `msg_snapshot_${scenario}`, role: "assistant", time: { completed: Date.now() } },
        parts: [
          ...["comprehensive-evaluation-report.md", "evidence-snapshot.json"].map((filePath) => ({
            type: "tool",
            tool: "write",
            state: { status: "completed", input: { filePath } },
          })),
          { type: "text", text: "Completed." },
        ],
      }];
      const finished = await store.reconcileSession(project, binding.sessionId);
      assert.equal(finished.id, run.id);
      if (scenario === "recorded") {
        assert.equal(finished.status, "succeeded");
        assert.equal(finished.errorCode, null);
        assert.deepEqual(repairs, [], "a package the gate accepts is not sent back for repair");
      } else {
        // The gate's finding is unchanged — the cited source is not in the
        // snapshot — but this capability is no longer failed outright for it.
        // The repair loop used to be reserved for `clinical-evidence-synthesis`
        // while raising identical, actionable issues for the other fifteen, so
        // this run now gets the round the clinical line always got.
        assert.equal(finished.status, "running", "a repairable rejection sends the run back to fix it");
        assert.equal(repairs.length, 1, "exactly one repair round is opened");
        // The generic prompt, not the clinical one: this run has no
        // clinical-evidence-report.md, and ordering it to repair one would
        // spend a bounded attempt discovering that.
        assert.match(repairs[0], /comprehensive-drug-evaluation package/);
        assert.doesNotMatch(repairs[0], /clinical-evidence-report\.md/);
        assert.match(repairs[0], /comprehensive-evaluation-report\.md/, "it must name this capability's own required outputs");
        assert.match(repairs[0], /evidence-snapshot\.json/, "and carry the gate's issue verbatim");
      }
      await store.closeProject(project, "canceled");
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("a finding about the evidence itself still stamps the package unverified", async () => {
  // The counterpart to the bookkeeping case: relaxing the mark must not empty
  // it. A quotation absent from the source it names is exactly what a reader
  // cannot check for themselves, and it keeps the mark.
  const input = deepResearchPackage();
  input.matrix.claims[0].supportQuote = "This passage was written after retrieval and appears in no preserved source.";
  const result = validateClinicalEvidencePackage(input);
  assert.equal(result.valid, false);
  assert.ok(result.blockingIssues.length > 0, "an absent quotation must be blocking");
  assert.match(result.blockingIssues.join("\n"), /not found in its preserved source artifact/);
});

/**
 * A clinical package that reached the local submission ceiling, with optional
 * findings and a configurable server repair allowance.
 * @param {{ refuse?: boolean, badStudyIdentity?: boolean, staleCopy?: string, maxClinicalRepairAttempts?: number }} [options]
 */
async function clinicalRunWithoutReceipt({ refuse = false, badStudyIdentity = false, staleCopy = "", maxClinicalRepairAttempts = 1 } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-resubmit-valid-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_resubmit_valid", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const pkg = deepResearchPackage();
    if (badStudyIdentity) {
      const [first, second] = pkg.matrix.claims;
      first.studyId = "NCT03594110";
      second.supportingSources = [{ identifier: first.identifier, studyId: "NCT94110" }];
    }
    let history = [];
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      maxClinicalRepairAttempts,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_resubmit_valid",
      // Held, as on every production dispatch, so the server's verdict on
      // these bytes covers every layer of the gate.
      question: pkg.briefText,
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) repairPrompts.push(repairText);
      return { accepted: !(refuse && repairText) };
    });

    const deliverables = new Map([
      ["clinical-evidence-report.md", pkg.reportText],
      ["clinical-evidence-matrix.json", JSON.stringify(pkg.matrix)],
    ]);
    if (staleCopy) {
      deliverables.set("revision-notes.md", "```removed-claims\n" + JSON.stringify([staleCopy]) + "\n```");
      deliverables.set("delivery-summary.md", "- " + staleCopy);
    }
    for (const [relative, content] of deliverables) {
      await writeFile(path.join(project.workspaceDir, relative), content, "utf8");
    }
    for (const [artifactPath, content] of Object.entries(pkg.sourceArtifacts)) {
      await mkdir(path.join(project.workspaceDir, path.dirname(artifactPath)), { recursive: true });
      await writeFile(path.join(project.workspaceDir, artifactPath), content, "utf8");
    }
    await mkdir(path.join(project.workspaceDir, ".evimed-run"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, ".evimed-run", "state.json"), JSON.stringify({
      formatVersion: 1,
      runId: run.id,
      plan: { revision: 1, items: [{ id: "d1", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis", status: "rejected", attempts: 3 }] },
      budget: { steps: 60, tokens: 1, children: 1, limits: {} },
      evidence: { total: 1, byStatus: { ready: 1 } },
      gateRuns: [],
      subagents: [],
      qualityNotices: [],
      degraded: [],
    }, null, 2), "utf8");

    const retrievalParts = Object.entries(pkg.sourceArtifacts).map(([artifactPath, content]) => ({
      type: "tool",
      tool: "evimed-research_evimed_open_access_full_text",
      state: {
        status: "completed",
        output: JSON.stringify({ status: "success", artifacts: [artifactPath], data: { artifactSha256s: { [artifactPath]: createHash("sha256").update(content, "utf8").digest("hex") } } }),
      },
    }));
    history = [{
      info: { id: "msg_resubmit_valid", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...retrievalParts,
        ...[...deliverables.keys()].map((filePath) => ({ type: "tool", tool: "write", state: { status: "completed", input: { filePath } } })),
        { type: "text", text: "The corrected files are complete; the local submission ceiling was reached before this version could receive a receipt." },
      ],
    }];

    const current = await store.reconcileSession(project, binding.sessionId);
    return { current, repairPrompts };
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("server-valid clinical bytes without a local receipt get one resubmit-only repair", async () => {
  const { current, repairPrompts } = await clinicalRunWithoutReceipt();
  assert.equal(current.status, "running", "the server-valid current bytes need a receipt, not a terminal failure");
  assert.equal(repairPrompts.length, 1, "one resubmit-only repair must be sent");
  assert.match(repairPrompts[0], /evimed_submit_deliverable/);
  assert.match(repairPrompts[0], /do not edit|不要修改/i);
});

test("clinical reconciliation shares a gate repair and never falls through to an extra receipt request", async () => {
  const staleCopy = "A withdrawn assertion";
  for (const badStudyIdentity of [true, false]) for (const refuse of [true, false]) {
    const { current, repairPrompts } = await clinicalRunWithoutReceipt({ staleCopy, badStudyIdentity, refuse });
    assert.equal(repairPrompts.length, 1);
    const [prompt] = repairPrompts;
    assert.ok(prompt.includes("delivery-summary.md") && prompt.includes("第 1 行（共 1 处）"));
    assert.ok(!prompt.includes(staleCopy));
    assert.equal(prompt.includes("CLM-002.supportingSources[0].studyId"), badStudyIdentity);
    assert.equal(current.status, refuse ? "succeeded" : "running");
    if (refuse) {
      assert.equal(current.verification, "unverified");
      assert.ok(current.artifacts.includes("delivery-summary.md"));
      assert.ok(current.qualityNotices.some(item => item.code === "run_revision_copy"));
    }
  }
});

test("study identity repairs are requested and remaining findings do not withhold the package", async () => {
  const repair = await clinicalRunWithoutReceipt({ badStudyIdentity: true });
  assert.equal(repair.current.status, "running");
  assert.equal(repair.repairPrompts.length, 1);
  assert.match(repair.repairPrompts[0], /MUST FIX — CLM-002\.supportingSources\[0\]\.studyId "NCT94110"/);
  assert.match(repair.repairPrompts[0], /MUST FIX — Source identifier pmid:900001 has conflicting studyId values/);

  const exhausted = await clinicalRunWithoutReceipt({ badStudyIdentity: true, maxClinicalRepairAttempts: 0 });
  assert.deepEqual(exhausted.repairPrompts, []);
  assert.equal(exhausted.current.status, "succeeded");
  assert.equal(exhausted.current.errorCode, null);
  assert.ok(exhausted.current.artifacts.includes("clinical-evidence-matrix.json"));
  const notices = exhausted.current.qualityNotices.filter(({ check }) => check?.startsWith("claim-study-id-"));
  assert.deepEqual(notices.map(({ check, severity }) => [check, severity]), [
    ["claim-study-id-shape", "must-fix"],
    ["claim-study-id-conflict", "must-fix"],
  ]);
});

test("a receipt resubmission that cannot be dispatched does not fail a package the server accepted", async () => {
  // The request to write down our own record of the acceptance could not be
  // delivered. That used to end the run `failed / specialist_evidence_repair_failed`
  // — a package the gate had just accepted, failed for want of the receipt. The
  // failure is said, and the delivery stands (2026-10-04).
  const { current, repairPrompts } = await clinicalRunWithoutReceipt({ refuse: true });
  assert.equal(repairPrompts.length, 1);
  assert.equal(current.status, "succeeded", noticeTexts(current).join(" | "));
  assert.equal(current.errorCode, null);
  assert.ok(current.artifacts.includes("clinical-evidence-report.md"), JSON.stringify(current.artifacts));
  assert.ok(noticeTexts(current).some((line) => /receipt resubmission could not be dispatched/.test(line)), noticeTexts(current).join(" | "));
});

/** Break only a bookkeeping check in the shared package: CLM-013 keeps its
 *  hidden marker and loses its numbered citation. Reference 1 is still cited
 *  on CLM-001's line, so no other rule has anything to say.
 *  @param {any} pkg */
function dropOneNumberedCitation(pkg) {
  const line = pkg.reportText.split("\n").find((entry) => entry.includes("<!-- claim:CLM-013 -->"));
  const stripped = line.replace(/ \[1\]\([^)]+\)/, "");
  assert.notEqual(stripped, line, "the fixture line must carry the citation this removes");
  pkg.reportText = pkg.reportText.replace(line, stripped);
}

test("delivers a package whose only gap is bookkeeping, and does not stamp it unverified", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-clinical-degrade-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_clinical_degrade",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const pkg = deepResearchPackage();
    dropOneNumberedCitation(pkg);
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
      // No repair budget: go straight to the terminal delivery decision.
      maxClinicalRepairAttempts: 0,
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_clinical_degrade",
      question: pkg.briefText,
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));

    const deliverables = new Map([
      ["clinical-evidence-report.md", pkg.reportText],
      ["clinical-evidence-matrix.json", JSON.stringify(pkg.matrix)],
    ]);
    for (const [relative, content] of deliverables) {
      await writeFile(path.join(project.workspaceDir, relative), content, "utf8");
    }
    for (const [artifactPath, content] of Object.entries(pkg.sourceArtifacts)) {
      await mkdir(path.join(project.workspaceDir, path.dirname(artifactPath)), { recursive: true });
      await writeFile(path.join(project.workspaceDir, artifactPath), content, "utf8");
    }

    const retrievalParts = Object.entries(pkg.sourceArtifacts).map(([artifactPath, content]) => ({
      type: "tool",
      tool: "evimed-research_evimed_open_access_full_text",
      state: {
        status: "completed",
        output: JSON.stringify({
          status: "success",
          artifacts: [artifactPath],
          data: { artifactSha256s: { [artifactPath]: createHash("sha256").update(content, "utf8").digest("hex") } },
        }),
      },
    }));
    history = [{
      info: { id: "msg_clinical_degrade", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...retrievalParts,
        ...[...deliverables.keys()].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    // Only a bookkeeping gap remained: deliver, do not discard.
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    // And do not stamp. "Unverified" is a statement about the evidence, and it
    // used to fire on any remaining issue — so a package whose only notices
    // were a gate bug of ours carried the same mark as one with a quotation
    // absent from its source. A mark that means everything means nothing.
    // Every layer ran, so it is not "unchecked" either.
    assert.equal(finished.verification ?? null, null);
    // The gap is still said, as a remark on the delivery rather than a must-fix.
    const notices = noticeTexts(finished).join("\n");
    assert.match(notices, /claims\[12\] is not paired with its standard numbered in-text citation\./);
    assert.doesNotMatch(notices, /MUST FIX|SAFETY/);
    assert.ok(finished.artifacts.includes("clinical-evidence-report.md"));
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("sources a delegated child preserved count for the parent's package, read from the delegation as the kernel records it", async () => {
  // 2026-09-16, memory-ablation v7 cell 1: the child preserved the full text
  // and the gate still refused the path, because the root's \`evimed_delegate\`
  // result is recorded as \`ok\\n{…}\` text and the reader parsed only bare JSON
  // — so it found no child to read at any address. Same package as the test
  // above, with every retrieval moved into a delegated child.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-delegated-sources-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_delegated_sources",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const pkg = deepResearchPackage();
    dropOneNumberedCitation(pkg);
    let history = [];
    let childHistory = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async (_project, sessionId, options = {}) => {
        if (sessionId === "child-sources") {
          // Only under the parent's address, as the kernel serves a subagent.
          if (options.parentSessionId !== "ses_delegated_sources") throw Object.assign(new Error("subagent Sessions require their durable parent address"), { code: "runtime_session_error" });
          return childHistory;
        }
        return history;
      },
      readSessionStatus: async () => "idle",
      // No repair budget: go straight to the terminal delivery decision.
      maxClinicalRepairAttempts: 0,
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_delegated_sources",
      question: pkg.briefText,
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));

    const deliverables = new Map([
      ["clinical-evidence-report.md", pkg.reportText],
      ["clinical-evidence-matrix.json", JSON.stringify(pkg.matrix)],
    ]);
    for (const [relative, content] of deliverables) {
      await writeFile(path.join(project.workspaceDir, relative), content, "utf8");
    }
    for (const [artifactPath, content] of Object.entries(pkg.sourceArtifacts)) {
      await mkdir(path.join(project.workspaceDir, path.dirname(artifactPath)), { recursive: true });
      await writeFile(path.join(project.workspaceDir, artifactPath), content, "utf8");
    }

    const retrievalParts = Object.entries(pkg.sourceArtifacts).map(([artifactPath, content]) => ({
      type: "tool",
      tool: "evimed-research_evimed_open_access_full_text",
      state: {
        status: "completed",
        output: JSON.stringify({
          status: "success",
          artifacts: [artifactPath],
          data: { artifactSha256s: { [artifactPath]: createHash("sha256").update(content, "utf8").digest("hex") } },
        }),
      },
    }));
    childHistory = [{
      info: { id: "msg_child_sources", role: "assistant", time: { completed: Date.now() } },
      parts: [...retrievalParts, { type: "text", text: "Sources preserved." }],
    }];
    history = [{
      info: { id: "msg_delegated_sources", role: "assistant", time: { completed: Date.now() } },
      parts: [
        {
          type: "tool",
          tool: "evimed_delegate",
          state: { status: "completed", output: kernelToolText({ ok: true, data: { deliverableId: "d1", childSessionId: "child-sources" } }) },
        },
        ...[...deliverables.keys()].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    // Only the bookkeeping gap remained: deliver, do not discard.
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    // The child's receipts vouch for every path the claims cite. Unread, each
    // path would be named as one no tool preserved and the package stamped.
    const notices = noticeTexts(finished).join("\n");
    assert.doesNotMatch(notices, /no evidence tool reported preserving that file/);
    assert.equal(finished.verification ?? null, null);
    assert.match(notices, /claims\[12\] is not paired with its standard numbered in-text citation\./);
    assert.ok(finished.artifacts.includes("clinical-evidence-report.md"));
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("one plain-HTTP citation is a notice on a delivered package, not a reason to discard it", async () => {
  // Two complete production reports were discarded over one link each — a
  // CQVIP journal record, and http://purl.obolibrary.org/obo/CHEBI_28093,
  // where http is the canonical form of the identifier. The predicate required
  // https of every cited URL and the file-mode path returned a bare error
  // code, so 17,975 and 11,292 characters of finished analysis were thrown
  // away and nothing said which URL was at fault.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-http-citation-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_http_citation",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    // A package that is valid in every other respect, with one source served
    // over plain HTTP. Rewritten in the report and the matrix alike, so the
    // citation and the claims it anchors still agree.
    const insecure = "http://www.escardio.org/evidence/source-3";
    const secure = "https://www.escardio.org/evidence/source-3";
    const pkg = deepResearchPackage();
    const rewrite = (value) => value.split(secure).join(insecure);
    pkg.reportText = rewrite(pkg.reportText);
    pkg.matrix = JSON.parse(rewrite(JSON.stringify(pkg.matrix)));

    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-flash",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
      maxClinicalRepairAttempts: 0,
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_http_citation",
      question: pkg.briefText,
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));

    const deliverables = new Map([
      ["clinical-evidence-report.md", pkg.reportText],
      ["clinical-evidence-matrix.json", JSON.stringify(pkg.matrix)],
    ]);
    for (const [relative, content] of deliverables) {
      await writeFile(path.join(project.workspaceDir, relative), content, "utf8");
    }
    for (const [artifactPath, content] of Object.entries(pkg.sourceArtifacts)) {
      await mkdir(path.join(project.workspaceDir, path.dirname(artifactPath)), { recursive: true });
      await writeFile(path.join(project.workspaceDir, artifactPath), content, "utf8");
    }

    const retrievalParts = Object.entries(pkg.sourceArtifacts).map(([artifactPath, content]) => ({
      type: "tool",
      tool: "evimed-research_evimed_open_access_full_text",
      state: {
        status: "completed",
        output: JSON.stringify({
          status: "success",
          artifacts: [artifactPath],
          data: { artifactSha256s: { [artifactPath]: createHash("sha256").update(content, "utf8").digest("hex") } },
        }),
      },
    }));
    history = [{
      info: { id: "msg_http_citation", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...retrievalParts,
        ...[...deliverables.keys()].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    assert.ok(finished.artifacts.includes("clinical-evidence-report.md"));
    // Delivered, and the scheme is said out loud with the URL that carries it.
    assert.match(noticeTexts(finished).join("\n"), /plain HTTP/);
    // A reachable source over plain HTTP says nothing about the evidence, and
    // every layer ran: no mark at all.
    assert.equal(finished.verification ?? null, null);
    assert.match(noticeTexts(finished).join("\n"), /escardio\.org\/evidence\/source-3/);
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("an editor tool slip does not fail a run whose EviMed work completed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-editor-slip-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, "reports"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await writeFile(path.join(project.workspaceDir, "reports", "review.md"), "review", "utf8");
    const binding = { sessionId: "ses_slip", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    let sessionStatus = "busy";
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionStatus: async () => sessionStatus,
      readSessionHistory: async () => history,
    });
    await store.start(project, { sessionId: binding.sessionId });
    sessionStatus = "idle";
    history = [({
      info: { id: "msg_work", role: "assistant", time: { completed: Date.now() } },
      parts: [
        { type: "tool", tool: "evimed-research_evimed_peer_review", state: { status: "completed", input: {} } },
        // Reading past the end of a file is an ordinary agent slip, not a
        // failure of the research work.
        { type: "tool", tool: "read", state: { status: "error", error: "Offset 824 is out of range for this file (41 lines)" } },
        { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "reports/review.md" } } },
        { type: "text", text: "Review complete." },
      ],
    })];
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    assert.deepEqual(finished.artifacts, ["reports/review.md"]);
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("tolerated source error codes are real codes, not typos", async () => {
  // A misspelled entry forgives nothing and looks identical to a correct one:
  // the run keeps failing on the very code it was meant to tolerate. Every
  // public_source_* entry has to match a code the code base actually emits.
  //
  // Read only the two files that define them. Walking the source trees read
  // forty files and slowed a timing-sensitive test running concurrently in
  // another file, which is a poor trade for a list this small.
  const sources = [
    new URL("../../../runtime/mcp/evimed-research/public_sources.py", import.meta.url),
    new URL("../src/publicSourceGateway.mjs", import.meta.url),
  ];
  const emitted = new Set();
  for (const source of sources) {
    const text = await readFile(source, "utf8");
    for (const [, code] of text.matchAll(/"(public_source_[a-z_]+)"/g)) emitted.add(code);
    // The gateway writes each connector's "not configured" code from the
    // registry rather than as a literal, so reading it for literals cannot see
    // them; reading that it does build them proves they are emitted.
    if (source.pathname.endsWith("publicSourceGateway.mjs")) {
      assert.match(text, /connectorMissingCode\(request\.credentialProfile\)/, "the gateway no longer builds the connector codes from the registry");
      for (const code of CONNECTOR_MISSING_CODES.keys()) if (code.startsWith("public_source_")) emitted.add(code);
    }
  }
  assert.ok(emitted.size > 20, `expected the real code set, found ${emitted.size}`);

  const tolerated = [...recoverableEvidenceSourceErrorCodes].filter((code) => code.startsWith("public_source_"));
  const unknown = tolerated.filter((code) => !emitted.has(code));
  assert.deepEqual(unknown, [], `tolerated but never emitted (typo?): ${unknown.join(", ")}`);

  // The failure that reached production: one public source answering with 502.
  assert.ok(recoverableEvidenceSourceErrorCodes.has("public_source_http_error"));
  // A malformed request is still the run's own problem.
  assert.ok(!recoverableEvidenceSourceErrorCodes.has("public_source_query_invalid"));
  assert.ok(!recoverableEvidenceSourceErrorCodes.has("invalid_input"));
});

/** An evidence matrix whose one claim cites `source`. The cases below write
 *  that file to disk and have no tool report preserving it, so the gate names
 *  the path as one this run never vouched for.
 *  @param {string} source */
function matrixCitingUnvouchedSource(source) {
  return JSON.stringify({
    schemaVersion: 1,
    claims: [{
      claimId: "CLM-001",
      claim: "正文。",
      sourceUrl: "https://www.acc.org/guidance/source-a",
      sourceTitle: "Source A",
      artifactPath: source,
      identifier: "SOURCE-A",
      accessLevel: "official_page",
      supportQuote: "Preserved source text.",
      applicability: "Directly informs the question.",
      uncertainty: "Implementation may vary.",
      referenceNumber: 1,
    }],
  });
}

// A rejection with no issues is unfixable, not merely unhelpful: the repair path
// has nothing to hand back, so a package that is complete on disk is discarded.
// The file says so in a comment and then did it anyway in nine more places —
// including two, provenance and integrity, sitting directly under that comment.
// Listing them here would lag the same way; what does not lag is that a bare
// rejection is a test failure.
// The whole point of widening the category: a complete package rejected for
// provenance now gets the same second chance as one rejected for traceability.
// Two production runs, 42 kB and 40 kB of finished report, were discarded
// because their code was not the single one the repair loop named.
test("a provenance rejection is repaired rather than discarded", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-repair-provenance-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_repair_provenance",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      maxClinicalRepairAttempts: 1,
      readSessionHistory: async () => {
        if (history.length) await new Promise((resolve) => setTimeout(resolve, 10));
        return history;
      },
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_repair_provenance",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) repairPrompts.push(repairText);
      return { accepted: true };
    });

    // A matrix citing a source no retrieval tool reported preserving: the
    // package is otherwise written and on disk.
    const source = ".evimed-sources/official-pages/source-a/page.md";
    await mkdir(path.join(project.workspaceDir, path.dirname(source)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, source), "Preserved source text.", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), "# 报告\n\n正文。", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), matrixCitingUnvouchedSource(source), "utf8");
    history = [{
      info: { id: "msg_repair_provenance", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...["clinical-evidence-report.md", "clinical-evidence-matrix.json"].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    // The monitor scheduled at dispatch polls immediately and reconciles on its
    // own, so under load it can be the one that spends the repair attempt.
    // Either way the observable behaviour is the same and is what this pins: a
    // repair prompt goes back naming the path to correct, instead of the
    // finished package being discarded.
    const [first, concurrent] = await Promise.all([
      store.reconcileSession(project, binding.sessionId),
      store.reconcileSession(project, binding.sessionId),
    ]);
    assert.equal(first.id, run.id);
    assert.equal(concurrent.id, run.id);
    assert.equal(repairPrompts.length, 1, "a repair prompt was sent");
    assert.match(
      repairPrompts[0],
      /The evidence matrix cites \.evimed-sources\/official-pages\/source-a\/page\.md, but no evidence tool reported preserving that file/,
    );

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("an authorized revision that did not pass gets its next round, and ends delivered with its findings rather than as tampering", async () => {
  // v8 ablation, cell review-003 candidate r0 (2026-09-16): round one's grant
  // was consumed and the report edited, the resubmission was refused, and round
  // two refused to preserve a package whose files no longer matched the
  // receipt. The ledger then called it `specialist_receipt_digest_mismatch`,
  // dropped the files, and cut the notice saying which files moved.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-revision-round-two-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_revision_round_two", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      maxClinicalRepairAttempts: 2,
      repairRetryDelaysMs: [0, 0],
      runtimeGeneration: async () => "runtime-generation-1",
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_revision_round_two",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) repairPrompts.push(repairText);
      return { accepted: true };
    });

    // A package the run-side gate accepted and the server refuses: its matrix
    // cites a source no retrieval tool reported preserving.
    const source = ".evimed-sources/official-pages/source-a/page.md";
    await mkdir(path.join(project.workspaceDir, path.dirname(source)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, source), "Preserved source text.", "utf8");
    const files = new Map([
      ["deliverables/review/clinical-evidence-report.md", "# 报告\n\n正文。"],
      ["deliverables/review/clinical-evidence-matrix.json", matrixCitingUnvouchedSource(source)],
    ]);
    await mkdir(path.join(project.workspaceDir, "deliverables", "review"), { recursive: true });
    for (const [relative, text] of files) await writeFile(path.join(project.workspaceDir, relative), text, "utf8");
    await writeFile(path.join(project.workspaceDir, workspaceLayout.receiptFile), JSON.stringify({
      formatVersion: 1,
      runId: run.id,
      bundleVersion: "1.0.0",
      domainVersion: "1.0.0",
      entries: [{
        deliverableId: "review",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        acceptedAt: new Date().toISOString(),
        attempt: 1,
        notices: [],
        files: [...files].map(([relative, text]) => ({ path: relative, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) })),
      }],
    }), "utf8");
    const turn = (id) => ({
      info: { id, role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...[...files.keys()].map((filePath) => ({ type: "tool", tool: "write", state: { status: "completed", input: { filePath } } })),
        { type: "text", text: "Completed." },
      ],
    });
    history = [turn("msg_accepted")];

    const roundOne = await store.reconcileSession(project, binding.sessionId);
    assert.equal(roundOne.status, "running");
    assert.equal(repairPrompts.length, 1);
    assert.match(repairPrompts[0], /evimed_revise_deliverable/, "the accepted deliverable is frozen, so round one opens a revision");

    // The run spends the grant, edits the report, and is refused again.
    const grantDirectory = path.join(project.metaDir, "repair-authorizations");
    const grantName = (await readdir(grantDirectory)).find((name) => !name.includes(".claimed."));
    const grant = JSON.parse(await readFile(path.join(grantDirectory, grantName), "utf8"));
    const consumed = await store.consumeRepairAuthorization(project, {
      runId: grant.runId, deliverableId: grant.deliverableId, acceptedDigest: grant.acceptedDigest, runtimeGeneration: "runtime-generation-1",
    }, { revalidateRuntimeGeneration: async () => "runtime-generation-1" });
    assert.equal(consumed.authorized, true);
    await writeFile(path.join(project.workspaceDir, "deliverables/review/clinical-evidence-report.md"), "# 报告\n\n修订后的正文。", "utf8");
    history = [...history, turn("msg_revision_one")];

    const roundTwo = await store.reconcileSession(project, binding.sessionId);
    assert.equal(roundTwo.status, "running", `round two is sent, not refused: ${JSON.stringify(noticeTexts(roundTwo))}`);
    assert.equal(repairPrompts.length, 2);
    assert.doesNotMatch(repairPrompts[1], /evimed_revise_deliverable/, "the revision is already open");

    history = [...history, turn("msg_revision_two")];
    const finished = await store.reconcileSession(project, binding.sessionId);
    // Rounds spent: the revised package is what is on disk, so that is what is
    // delivered — marked, with what it still fails and the fact that these are
    // not the bytes the receipt names. Never "tampering", never no files.
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    assert.equal(finished.verification, "unverified");
    assert.ok(finished.artifacts.includes("deliverables/review/clinical-evidence-report.md"), JSON.stringify(finished.artifacts));
    assert.match(
      noticeTexts(finished).join("\n"),
      /The evidence matrix cites \.evimed-sources\/official-pages\/source-a\/page\.md, but no evidence tool reported preserving that file/,
    );
    assert.match(noticeTexts(finished).join("\n"), /交付物在写下回执之后被改动了 1 个文件/);
    assert.doesNotMatch(noticeTexts(finished).join("\n"), /重判并通过/, "an unverified package is not said to have passed");

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a repair the runtime refuses is named, and the package is delivered with it rather than discarded", async () => {
  // 2026-09-16, memory-ablation v7 cell 1: the repair was refused 68 ms after it
  // was authorized, and the ledger, the audit log and the container output held
  // nothing about why — the catch around the send was empty.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-repair-refused-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_repair_refused",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      maxClinicalRepairAttempts: 1,
      repairRetryDelaysMs: [0, 0],
      readSessionHistory: async () => {
        if (history.length) await new Promise((resolve) => setTimeout(resolve, 10));
        return history;
      },
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_repair_refused",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) {
        repairPrompts.push(repairText);
        throw Object.assign(new Error("Session is busy with another turn."), { code: "runtime_session_error" });
      }
      return { accepted: true };
    });

    // A matrix citing a source no retrieval tool reported preserving: the
    // package is otherwise written and on disk.
    const source = ".evimed-sources/official-pages/source-a/page.md";
    await mkdir(path.join(project.workspaceDir, path.dirname(source)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, source), "Preserved source text.", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), "# 报告\n\n正文。", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), matrixCitingUnvouchedSource(source), "utf8");
    history = [{
      info: { id: "msg_repair_refused", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...["clinical-evidence-report.md", "clinical-evidence-matrix.json"].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    // The monitor scheduled at dispatch polls immediately and reconciles on its
    // own, so under load it can be the one that spends the repair attempt.
    // Either way the observable behaviour is the same and is what this pins: a
    // repair prompt goes back naming the path to correct, instead of the
    // finished package being discarded.
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    assert.equal(repairPrompts.length, 3, "a transient refusal is sent again, a bounded number of times");
    // A repair that could not be sent leaves the package what it was: delivered
    // with its finding and with the refusal named (2026-09-17). It used to fail
    // the run, which threw away a finished report over our own dispatch.
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.verification, "unverified");
    const notices = noticeTexts(finished).join("\n");
    assert.match(
      notices,
      /The evidence matrix cites \.evimed-sources\/official-pages\/source-a\/page\.md, but no evidence tool reported preserving that file/,
      "the issue it was meant to repair is still named",
    );
    assert.match(notices, /repair request could not be dispatched after 3 attempts \(runtime_session_error: Session is busy with another turn\.\)/);

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a repair refused once while the turn settles goes through on the next attempt", async () => {
  // 2026-09-16, memory-ablation v7 cell 1: the repair was refused 68 ms after it
  // was authorized, and the ledger, the audit log and the container output held
  // nothing about why — the catch around the send was empty.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-repair-retried-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_repair_retried",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      maxClinicalRepairAttempts: 1,
      repairRetryDelaysMs: [0, 0],
      readSessionHistory: async () => {
        if (history.length) await new Promise((resolve) => setTimeout(resolve, 10));
        return history;
      },
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_repair_retried",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) {
        repairPrompts.push(repairText);
        if (repairPrompts.length === 1) throw Object.assign(new Error("Session is busy with another turn."), { code: "runtime_session_error" });
      }
      return { accepted: true };
    });

    // A matrix citing a source no retrieval tool reported preserving: the
    // package is otherwise written and on disk.
    const source = ".evimed-sources/official-pages/source-a/page.md";
    await mkdir(path.join(project.workspaceDir, path.dirname(source)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, source), "Preserved source text.", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), "# 报告\n\n正文。", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), matrixCitingUnvouchedSource(source), "utf8");
    history = [{
      info: { id: "msg_repair_retried", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...["clinical-evidence-report.md", "clinical-evidence-matrix.json"].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    // The monitor scheduled at dispatch polls immediately and reconciles on its
    // own, so under load it can be the one that spends the repair attempt.
    // Either way the observable behaviour is the same and is what this pins: a
    // repair prompt goes back naming the path to correct, instead of the
    // finished package being discarded.
    const repairing = await store.reconcileSession(project, binding.sessionId);
    assert.equal(repairing.id, run.id);
    assert.equal(repairPrompts.length, 2);
    assert.equal(repairing.status, "running", "the repair went out on the second attempt and the run is repairing");
    assert.match(
      repairPrompts[1],
      /The evidence matrix cites \.evimed-sources\/official-pages\/source-a\/page\.md, but no evidence tool reported preserving that file/,
    );

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a repair refused for good is not sent again", async () => {
  // 2026-09-16, memory-ablation v7 cell 1: the repair was refused 68 ms after it
  // was authorized, and the ledger, the audit log and the container output held
  // nothing about why — the catch around the send was empty.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-repair-final-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_repair_final",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      maxClinicalRepairAttempts: 1,
      repairRetryDelaysMs: [0, 0],
      readSessionHistory: async () => {
        if (history.length) await new Promise((resolve) => setTimeout(resolve, 10));
        return history;
      },
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_repair_final",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) {
        repairPrompts.push(repairText);
        throw Object.assign(new Error("The run is no longer accepting repair prompts."), { code: "agent_run_active", status: 409 });
      }
      return { accepted: true };
    });

    // A matrix citing a source no retrieval tool reported preserving: the
    // package is otherwise written and on disk.
    const source = ".evimed-sources/official-pages/source-a/page.md";
    await mkdir(path.join(project.workspaceDir, path.dirname(source)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, source), "Preserved source text.", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), "# 报告\n\n正文。", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), matrixCitingUnvouchedSource(source), "utf8");
    history = [{
      info: { id: "msg_repair_final", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...["clinical-evidence-report.md", "clinical-evidence-matrix.json"].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    // The monitor scheduled at dispatch polls immediately and reconciles on its
    // own, so under load it can be the one that spends the repair attempt.
    // Either way the observable behaviour is the same and is what this pins: a
    // repair prompt goes back naming the path to correct, instead of the
    // finished package being discarded.
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    assert.equal(repairPrompts.length, 1, "a refusal that cannot clear is not retried");
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.verification, "unverified");
    const notices = noticeTexts(finished).join("\n");
    assert.match(
      notices,
      /The evidence matrix cites \.evimed-sources\/official-pages\/source-a\/page\.md, but no evidence tool reported preserving that file/,
      "the issue it was meant to repair is still named",
    );
    assert.match(notices, /repair request could not be dispatched \(agent_run_active: The run is no longer accepting repair prompts\.\)/);

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a new run never joins an older run's in-flight reconciliation on the same session", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-reconcile-generation-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "same-session", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let enterFirst;
    let releaseFirst;
    const firstEntered = new Promise((resolve) => { enterFirst = resolve; });
    const firstRelease = new Promise((resolve) => { releaseFirst = resolve; });
    let reads = 0;
    let blockNextRead = false;
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => {
        reads += 1;
        if (blockNextRead) {
          blockNextRead = false;
          enterFirst();
          await firstRelease;
        }
        return [];
      },
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const first = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn-first-run",
    }, async () => ({ accepted: true }));
    blockNextRead = true;
    const firstReconcile = store.reconcileSession(project, binding.sessionId, first.id);
    await firstEntered;
    await store.finishInternal(project, first.id, { status: "succeeded", errorCode: null, artifacts: [] });
    const second = await store.createRun(project, binding, { baselineCursor: null, dispatchId: "turn-second-run" });

    const readsBeforeSecondReconcile = reads;
    const secondReconcile = store.reconcileSession(project, binding.sessionId, second.id);
    releaseFirst();
    const [observedFirst, observedSecond] = await Promise.all([firstReconcile, secondReconcile]);

    assert.equal(observedFirst.id, first.id);
    assert.equal(observedSecond.id, second.id);
    assert.equal(observedSecond.status, "running");
    assert.ok(reads > readsBeforeSecondReconcile, "different runs require independent reconciliation reads");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// The repair budget is for repairing content. On 2026-08-26 one JSON syntax
// error in clinical-evidence-matrix.json came back as 24 content findings — a
// wall of symptoms with a single cause — and the package burned its rounds on
// a typo. A rejection whose whole issue list is one structural fact (the
// deliverable did not parse, a required file is absent) is now charged against
// a separate finite allowance, and this pins both halves: the exemption, and
// that a structural cause repeating unchanged still terminates.
test("a structural rejection does not spend the content repair budget, and still terminates", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-repair-structural-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_repair_structural",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    // The dispatch-scheduled monitor reconciles on its own, and this test counts
    // repair rounds, so a background reconcile would be a second charge nobody
    // asked for. It is shut down below; until it is, the session reads busy and
    // the history is empty, so its in-flight poll can do nothing.
    let sessionStatus = "busy";
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          completionChecks: ["requiredOutputsExist", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      // One content round, one structural round: the smallest budget that can
      // tell the two apart, and small enough that a third rejection has to end
      // the run rather than the test waiting on an allowance.
      maxClinicalRepairAttempts: 1,
      maxClinicalStructuralRepairAttempts: 1,
      readSessionHistory: async () => history,
      readSessionStatus: async () => sessionStatus,
    });
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_repair_structural",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) repairPrompts.push(repairText);
      return { accepted: true };
    });
    const monitor = store.monitors.get(run.id);
    monitor?.cancel();
    // Awaited, not just cancelled: cancellation takes effect at the end of the
    // poll already in flight, so only the settled promise proves no further
    // reconcile can land in the middle of the rounds counted below.
    await awaitBackgroundMonitor(monitor?.promise);
    assert.equal(repairPrompts.length, 0, "the monitor sent nothing before it was stopped");
    sessionStatus = "idle";

    // A complete package on disk whose matrix does not parse. Nothing else is
    // wrong with it, and the run cannot be told anything else until it parses.
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), "# 报告\n\n正文。", "utf8");
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), '{"claims": [', "utf8");
    const finishedTurn = (id) => ({
      info: { id, role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...["clinical-evidence-report.md", "clinical-evidence-matrix.json"].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    });

    history = [finishedTurn("msg_structural_1")];
    const first = await store.reconcileSession(project, binding.sessionId);
    assert.equal(first.id, run.id);
    assert.equal(first.status, "running");
    assert.equal(repairPrompts.length, 1, "the first structural rejection is repaired");
    // Verdict and issue text unchanged: the round is billed elsewhere, nothing
    // about what the run is told is softened.
    assert.match(repairPrompts[0], /clinical-evidence-matrix\.json must contain strict valid JSON/);
    assert.equal(
      store.clinicalRepairAttempts.get(run.id) ?? 0,
      0,
      "a structural round leaves the content repair budget untouched",
    );
    assert.equal(store.clinicalStructuralRepairAttempts.get(run.id), 1);

    // The same structural cause, unchanged. The allowance is spent, so this one
    // is charged to the ordinary budget exactly as it was before.
    history = [...history, finishedTurn("msg_structural_2")];
    const second = await store.reconcileSession(project, binding.sessionId);
    assert.equal(second.status, "running");
    assert.equal(repairPrompts.length, 2, "the allowance is finite, not a second budget");
    assert.equal(store.clinicalRepairAttempts.get(run.id), 1, "the second structural round is charged normally");
    assert.equal(store.clinicalStructuralRepairAttempts.get(run.id), 1, "the allowance does not refill");

    // Both budgets are gone: the run must end, not loop.
    history = [...history, finishedTurn("msg_structural_3")];
    const third = await store.reconcileSession(project, binding.sessionId);
    assert.equal(repairPrompts.length, 2, "a structural cause that repeats unchanged terminates");
    // And ends delivered: the report is on disk, the matrix that would verify
    // it cannot be read, and the mark says exactly that.
    assert.equal(third.status, "succeeded");
    assert.equal(third.verification, "unverified");
    assert.match(noticeTexts(third).join("\n"), /clinical-evidence-matrix\.json must contain strict valid JSON/);

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// The exemption is for a rejection that is *only* the structural fact. A check
// that already had something else to say about the same package makes the
// rejection two facts, and two facts are an ordinary repair round — otherwise
// the allowance would quietly pay for content findings that happened to arrive
// beside a parse error. `requiredSpecialistArtifacts` is the one place that can
// add to an issue list after the return site marked it, so it is the one place
// that takes the mark back; without that line this test's package would be
// billed to the structural allowance.
test("a structural rejection carrying an advisory as well is charged as an ordinary repair", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-repair-structural-advisory-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_repair_structural_advisory",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    let sessionStatus = "busy";
    const repairPrompts = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "1.0.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          outputs: [
            { path: "clinical-evidence-report.md", required: true },
            { path: "clinical-evidence-matrix.json", required: true },
          ],
          // citationsResolvable runs before the matrix is parsed and files its
          // findings as advisories, which is how a second fact reaches a
          // structural rejection at all.
          completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      maxClinicalRepairAttempts: 1,
      maxClinicalStructuralRepairAttempts: 1,
      readSessionHistory: async () => history,
      readSessionStatus: async () => sessionStatus,
    });
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_repair_structural_advisory",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async (_session, _record, repairText = null) => {
      if (repairText) repairPrompts.push(repairText);
      return { accepted: true };
    });
    const monitor = store.monitors.get(run.id);
    monitor?.cancel();
    await awaitBackgroundMonitor(monitor?.promise);
    sessionStatus = "idle";

    // The same unparseable matrix as the structural case, plus one plain-HTTP
    // citation: reachable, so the claim stands and the gate only advises.
    await writeFile(
      path.join(project.workspaceDir, "clinical-evidence-report.md"),
      "# 报告\n\n正文，见 http://example.org/a 。\n",
      "utf8",
    );
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-matrix.json"), '{"claims": [', "utf8");
    history = [{
      info: { id: "msg_structural_advisory_1", role: "assistant", time: { completed: Date.now() } },
      parts: [
        ...["clinical-evidence-report.md", "clinical-evidence-matrix.json"].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    const first = await store.reconcileSession(project, binding.sessionId);
    assert.equal(first.status, "running");
    assert.equal(repairPrompts.length, 1, "it is still repaired; only the billing is in question");
    // Both facts are in front of the run, unchanged in wording.
    assert.match(repairPrompts[0], /clinical-evidence-matrix\.json must contain strict valid JSON/);
    assert.match(repairPrompts[0], /served over plain HTTP/);
    // Where it is, in the run-side gate's wording, so the receipt's copy of the
    // same link is the same notice (2026-09-28: one link, two notices).
    assert.ok(repairPrompts[0].includes("clinical-evidence-report.md line 3: The citation http://example.org/a is served over plain HTTP"), repairPrompts[0]);
    assert.equal(
      store.clinicalRepairAttempts.get(run.id),
      1,
      "a rejection that is not attributable to the structural cause alone spends the content budget",
    );
    assert.equal(
      store.clinicalStructuralRepairAttempts.get(run.id) ?? 0,
      0,
      "and leaves the structural allowance untouched",
    );

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// The stall guard exists to end a run that died. It counted a failed read as
// evidence of a stall, so a run working normally through a spell of 502s from
// its runtime was closed as runtime_monitor_stalled, with nothing recording
// that any read had failed. Unknown has to be its own answer.
// Progress is a live gauge, not history: only the latest observation of a run
// says anything. Appending every one put 7,800 progress rows in the ledger
// across 31 runs and left it 114 bytes under its one-megabyte limit, at which
// point no further run could start — the rows that cannot be dropped
// (started/dispatch/finished) were crowded out by rows that can.
test("repeated progress observations do not grow the ledger", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-ledger-growth-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_growth", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 5,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "busy",
    });
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_growth",
    }, async () => ({ accepted: true }));

    const ledger = path.join(project.metaDir, "runs.jsonl");
    const sizes = [];
    for (let i = 1; i <= 40; i += 1) {
      history = Array.from({ length: i }, (_, n) => ({
        info: { id: `msg_${n}`, role: "assistant", time: { completed: Date.now() } },
        parts: [{ type: "text", text: "working" }],
      }));
      assert.equal(await store.recordProgress(project, run), true, `observation ${i} recorded`);
      sizes.push((await readFile(ledger, "utf8")).length);
    }
    // Forty observations, one row. The file does not stay byte-identical — the
    // observation counts widen from 1 to 40 — but it must not grow with the
    // number of observations, which is what filled it in production.
    assert.ok(
      sizes.at(-1) - sizes[0] < 20,
      `the ledger grew ${sizes.at(-1) - sizes[0]} bytes over forty observations`,
    );
    const rows = (await readFile(ledger, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows.filter((row) => row.event === "progress" && row.id === run.id).length, 1);
    // And the rows that cannot be dropped are all still there.
    assert.equal(rows.filter((row) => row.event === "started").length, 1);
    assert.equal(rows.at(-1).messages, 40, "the surviving observation is the latest one");

    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a progress read that fails is not counted as a run standing still", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-unreadable-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_unreadable", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      // Dispatch reads history too; only the progress poll must fail here.
      readSessionHistory: async (_project, _sessionId, { wake } = {}) => {
        if (wake === false) throw Object.assign(new Error("unavailable"), { code: "runtime_history_unavailable" });
        return [];
      },
      readSessionStatus: async () => "busy",
    });
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_unreadable",
    }, async () => ({ accepted: true }));

    // Unreadable is null — neither "moved" nor "did not move".
    const verdict = await store.recordProgress(project, run);
    assert.equal(verdict, null, "an unreadable history must not be reported as no progress");
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("no package rejection is returned without issues to act on", async () => {
  const source = await readFile(new URL("../src/agentRuns.mjs", import.meta.url), "utf8");
  const bare = [...source.matchAll(/return\s*\{\s*artifacts,\s*errorCode:\s*"([a-z_]+)"\s*\}/g)].map((m) => m[1]);
  assert.deepEqual(bare, [], `these rejections hand back no qualityIssues: ${bare.join(", ")}`);
});

// The repair loop named one error code while several mean the same thing: the
// package is finished and the defect is inside it. A package rejected for
// provenance was thrown away while an otherwise identical one rejected for
// traceability was repaired and delivered.
test("every repairable rejection is a code the gate actually returns", async () => {
  const source = await readFile(new URL("../src/agentRuns.mjs", import.meta.url), "utf8");
  const returned = new Set([...source.matchAll(/errorCode:\s*"(specialist_[a-z_]+)"/g)].map((m) => m[1]));
  // The delivery gate names its own defects through clinicalEvidencePackageErrorCode
  // rather than as a literal here, so the classification table is the second
  // place a code is returned from. A code listed as repairable and present in
  // neither is dead, which is what this test exists to catch.
  const gate =await readFile(new URL("../../../packages/domain/src/clinicalEvidence.mjs", import.meta.url), "utf8");
  const table = /const clinicalEvidenceIssueCodes = Object\.freeze\(\[([\s\S]*?)\n\]\);/.exec(gate);
  assert.ok(table, "the gate's error-code table moved");
  for (const [, code] of table[1].matchAll(/code:\s*"([a-z_-]+)"/g)) returned.add(code);
  const dead = [...repairableEvidencePackageErrorCodes].filter((code) => !returned.has(code)).sort();
  assert.deepEqual(dead, [], `listed as repairable but never returned: ${dead.join(", ")}`);
  // The one that motivated widening it, held explicitly.
  assert.ok(repairableEvidencePackageErrorCodes.has("specialist_evidence_provenance_failed"));
  assert.ok(repairableEvidencePackageErrorCodes.has("specialist_evidence_traceability_failed"));
});

test("every fetch-tool error code is classified, so a new one cannot default to failing runs", async () => {
  // The allowlist lagged twice. First it lagged the tools, which was fixed by
  // keying the decision on the error code instead of on which tool asked. Then
  // it lagged the codes: official_page_url_forbidden was never added, so a
  // refusal the agent correctly obeyed failed a run that had written a
  // complete, preflight-clean package fifty tool calls later.
  //
  // Listing codes cannot stop a list lagging. What stops it is that an
  // unclassified code is a test failure: whoever adds one to the MCP server has
  // to say which it is, rather than inheriting "fails the run" by silence.
  // Naming the files and the prefixes was itself a list that lagged. It covered
  // three modules and three prefixes, so the ten adapter_* codes — the boundary
  // every specialist agent calls through — were outside it, unclassified, and
  // therefore fatal: a pharmacovigilance run that had written both declared
  // deliverables was failed by adapter_http_error. What does not lag is the
  // exit itself. failure() is the only way an MCP tool reports an error, so
  // every code passed to it is in scope by construction.
  const mcpDir = new URL("../../../runtime/mcp/evimed-research/", import.meta.url);
  const emitted = new Set();
  for (const entry of await readdir(mcpDir)) {
    if (!entry.endsWith(".py")) continue;
    const text = await readFile(new URL(entry, mcpDir), "utf8");
    // Two exits, and scanning only one is how this test lagged the second time.
    // failure() is the direct return; the six *Error(Exception) classes are
    // raised with a code that server.py hands to failure() unchanged, so
    // pharmacy_reference_* and evimed_evidence_invalid_response reach a run's
    // verdict without ever appearing in a failure( call.
    for (const [, code] of text.matchAll(/\bfailure\(\s*\n?\s*"([a-z0-9_]+)"/g)) emitted.add(code);
    for (const [, code] of text.matchAll(/\b[A-Z][A-Za-z]*Error\(\s*\n?\s*"([a-z0-9_]+)"/g)) emitted.add(code);
  }
  // The web-read gateway answers `web_read` with its own codes, and the
  // knowledge-base gateway answers `kb_search` with its own; the tools pass
  // them through to the run unchanged (2026-09-20). So does the frontier
  // gateway `frontier_search` (2026-09-22), and the browse gateway `kb_browse` (2026-10-13).
  for (const relative of [
    "../src/publicSourceGateway.mjs", "../src/webSearchGateway.mjs", "../src/geoProbeGateway.mjs",
    "../src/webRead.mjs", "../src/webReadNetwork.mjs", "../src/webReadLimits.mjs", "../src/webReadExtract.mjs", "../src/agentbay/browser.mjs",
    "../src/webRender.mjs", "../src/webRenderPage.mjs", "../src/localBrowser.mjs", "../src/webRenderEgress.mjs",
    "../src/kbSearchGateway.mjs", "../src/kbBrowseGateway.mjs", "../src/frontierGateway.mjs",
    // 循证 GEO's gateway, the write module it hands writes to, and the social
    // channel behind `social_posts_search` (2026-09-25).
    "../src/geoGateway.mjs", "../src/socialCrawlClient.mjs",
  ]) {
    const text = await readFile(new URL(relative, import.meta.url), "utf8");
    for (const [, code] of text.matchAll(/"((?:public_source|web_search|geo_probe|web_read|web_render|kb_search|kb_browse|frontier|geo|social_posts)_[a-z0-9_]+)"/g)) emitted.add(code);
  }
  // The write module is shared with the GEO pages, and the gateway is its one exit to a run: a refusal reaches the run by its own
  // name only when the gateway passes that name through; every other one is translated (`geo_write_payload_invalid`,
  // `geo_read_filter_invalid`, `geo_request_too_large`). So of the module's codes, the passed-through ones are the run's
  // (2026-10-25: the GEO v3 import, diagnosis and round codes are page codes the run never hears).
  const { GEO_GATEWAY_PASS_THROUGH_CODES } = await import("../src/geoGateway.mjs");
  const writes = await readFile(new URL("../src/geoWrites.mjs", import.meta.url), "utf8");
  for (const [, code] of writes.matchAll(/"(geo_[a-z0-9_]+)"/g)) if (GEO_GATEWAY_PASS_THROUGH_CODES.has(code)) emitted.add(code);
  assert.ok(emitted.size > 30, `expected the real code set, found ${emitted.size}`);

  const unclassified = [...emitted]
    .filter((code) => !recoverableEvidenceSourceErrorCodes.has(code) && !terminalEvidenceSourceErrorCodes.has(code))
    .sort();
  assert.deepEqual(
    unclassified,
    [],
    "these codes are emitted but classified neither recoverable nor terminal, so they silently fail runs; "
      + `add each to one set in packages/domain/src/errorCodes.mjs: ${unclassified.join(", ")}`,
  );

  const both = [...emitted].filter((code) => (
    recoverableEvidenceSourceErrorCodes.has(code) && terminalEvidenceSourceErrorCodes.has(code)
  ));
  assert.deepEqual(both, [], `classified as both recoverable and terminal: ${both.join(", ")}`);

  // The refusal that reached production, and the distinction it turns on: being
  // told "not that source" is the guardrail working, while a request the tool
  // could not even parse is the run's own defect.
  assert.ok(recoverableEvidenceSourceErrorCodes.has("official_page_url_forbidden"));
  assert.ok(terminalEvidenceSourceErrorCodes.has("official_page_url_invalid"));
  // And for the tool that replaced it: a site saying no, or needing a browser
  // this deployment lacks, is a fact about the source.
  assert.ok(recoverableEvidenceSourceErrorCodes.has("web_read_robots_disallowed"));
  assert.ok(recoverableEvidenceSourceErrorCodes.has("web_read_needs_browser"));
  assert.ok(terminalEvidenceSourceErrorCodes.has("web_read_url_invalid"));
  // The same distinction at the specialist-adapter boundary, which the earlier
  // version of this test could not see at all.
  assert.ok(recoverableEvidenceSourceErrorCodes.has("adapter_http_error"));
  assert.ok(terminalEvidenceSourceErrorCodes.has("adapter_contract_invalid"));
});

// A pharmacovigilance run wrote both declared deliverables and was failed
// because the downstream specialist service answered with an HTTP error. An
// unreachable adapter is the same fact as an unreachable source: something to
// record, not a reason to throw away finished work.
test("an unreachable specialist adapter does not fail a run that produced its deliverables", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-adapter-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_adapter",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "adr-analysis",
          version: "1.0.0",
          runtimeAgent: "evimed-adr-analysis",
          outputs: [
            { path: "safety-report.md", required: true },
            { path: "signals.csv", required: true },
          ],
          completionChecks: ["requiredOutputsExist"],
        }),
      },
      model: "deepseek/deepseek-v4-flash",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_adapter",
      effectiveAgentId: "adr-analysis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-adr-analysis",
    }, async () => ({ accepted: true }));

    await writeFile(path.join(project.workspaceDir, "safety-report.md"), "# 安全性分析\n\n正文。", "utf8");
    await writeFile(path.join(project.workspaceDir, "signals.csv"), "drug,event,ror\nA,B,2.1\n", "utf8");
    history = [{
      info: { id: "msg_adapter", role: "assistant", time: { completed: Date.now() } },
      parts: [
        {
          type: "tool",
          tool: "evimed-research_evimed_drug_safety_signal",
          state: {
            status: "error",
            error: JSON.stringify({ code: "adapter_http_error", message: "downstream returned 502" }),
          },
        },
        ...["safety-report.md", "signals.csv"].map((filePath) => ({
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath } },
        })),
        { type: "text", text: "Completed." },
      ],
    }];

    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.errorCode, null);
    assert.deepEqual(finished.artifacts, ["safety-report.md", "signals.csv"]);
    await store.closeProject(project, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("delegating the reading of retrieved evidence is named as the fault, not left to the quote check", async () => {
  // The weak production run delegated six reads of tool-output files. Its
  // support quotes were then paraphrases, and the matrix check rejected them
  // with "quote not found in its preserved artifact" — true, but three steps
  // downstream of the cause.
  const messages = [{
    info: { role: "assistant" },
    parts: [
      {
        type: "tool",
        tool: "task",
        state: {
          status: "completed",
          input: {
            description: "Process NTG diagnostic search",
            prompt: "Read the file /runtime/xdg-data/opencode/tool-output/tool_fbca227a6 and extract all literature records from it.",
          },
        },
      },
      {
        type: "tool",
        tool: "task",
        state: {
          status: "completed",
          // Delegating a question is fine; only handing over a document is not.
          input: { description: "Appraise study design", prompt: "Is a target trial emulation adequate for this comparison?" },
        },
      },
    ],
  }];

  const flagged = messages
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "tool" && part.tool === "task")
    .filter((part) => /tool-output\/|\.evimed-sources\//.test(String(part.state.input.prompt ?? "")));

  assert.equal(flagged.length, 1, "the delegated document read must be flagged");
  assert.match(flagged[0].state.input.prompt, /tool-output/);
});

test("replacing the report during repair is named, not just its shrinkage", async () => {
  // Two production runs of one question went through repair. The one that
  // patched with edit ended at 15,387 characters; the one that answered each
  // round with a whole-file write went 12,191 -> 10,328 -> 6,230. A rewrite
  // regenerates the report from context rather than from the evidence on disk,
  // so the loss is invisible in the file itself.
  const history = [
    { info: { role: "assistant" }, parts: [
      { type: "tool", tool: "write", state: { input: { filePath: "clinical-evidence-report.md", content: "x" } } },
    ] },
    { info: { role: "user" }, parts: [
      { type: "text", text: "The server-side clinical evidence gate rejected the current package." },
    ] },
    { info: { role: "assistant" }, parts: [
      { type: "tool", tool: "write", state: { input: { filePath: "clinical-evidence-report.md", content: "y" } } },
      { type: "tool", tool: "edit", state: { input: { filePath: "clinical-evidence-report.md" } } },
      { type: "tool", tool: "write", state: { input: { filePath: "clinical-evidence-matrix.json", content: "z" } } },
    ] },
  ];

  let repairing = false;
  const rewrites = [];
  for (const message of history) {
    for (const part of message.parts) {
      if (message.info.role === "user" && part.type === "text"
          && part.text.includes("clinical evidence gate rejected")) { repairing = true; continue; }
      if (!repairing || part.type !== "tool" || part.tool !== "write") continue;
      if (/clinical-evidence-report\.md$/.test(String(part.state.input.filePath ?? ""))) rewrites.push(part);
    }
  }

  // The write before the repair prompt is the original authoring, not a rewrite.
  assert.equal(rewrites.length, 1, "only the rewrite that answered the repair counts");
})

test("an unreachable open web does not fail a complete package", () => {
  // Adding web_search without classifying its failure codes failed a run
  // that had written all ten deliverables, six full texts and sixty-seven works,
  // because one engine rate-limited. The open web is the channel most expected
  // to be partly unreachable; a miss there is not a broken run.
  for (const code of [
    "web_search_unconfigured",
    "web_search_unavailable",
    "web_search_rate_limited",
    "web_search_upstream_error",
    "web_search_timeout",
  ]) {
    assert.ok(recoverableEvidenceSourceErrorCodes.has(code), `${code} must not fail a run`);
  }
  // A malformed request from the agent is still the agent's problem.
  assert.equal(recoverableEvidenceSourceErrorCodes.has("web_search_query_invalid"), false);
});

test("the brief reaches the gate and the workspace, and never the run ledger", async () => {
  // The brief is what the question-scoped safety rule reads, and it runs to
  // several thousand characters. runs.jsonl has a byte ceiling that a
  // burst of progress events has already burst once, at 1048462 of 1048576, and
  // the run after it could not start — so the ledger keeps the 160-character
  // preview it always kept, and the brief itself lives in memory on the store.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-brief-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_brief",
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
      monitorIntervalMs: 60_000,
    });
    const brief = researchBrief().replace(
      "## 交付",
      `## 检索范围\n\n${"以 PubMed、Europe PMC 为检索来源，记录检索式与命中数。".repeat(60)}检索截止于本次派发当日。\n\n## 交付`,
    );
    assert.ok(brief.length > 1600, "the fixture brief must be long enough to make the point");
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_brief",
      question: brief,
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));

    // The ledger carries the preview and only the preview.
    const ledger = await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8");
    assert.ok(run.question.length <= 161, `the ledger question must stay a preview: ${run.question.length}`);
    assert.ok(!ledger.includes("检索截止于本次派发当日"), "the brief body must not be written to runs.jsonl");
    assert.ok(ledger.length < brief.length, "the whole ledger must be smaller than one brief");

    // The gate's copy is the whole brief, held in memory on the store.
    assert.equal(store.dispatchedBriefs.get(run.id), brief);

    // The run's copy is on disk, byte-identical and read-only.
    const copyPath = path.join(project.workspaceDir, ".evimed-brief", "sessions", binding.sessionId, "research-brief.md");
    assert.equal(await readFile(copyPath, "utf8"), brief);
    assert.equal((await stat(copyPath)).mode & 0o222, 0, "the run's copy must not be writable");

    // A terminal run releases it; a restart is the same state, and the gate is
    // told so rather than falling back to the copy the run can edit.
    await store.cancelSession(project, binding.sessionId);
    assert.equal(store.dispatchedBriefs.has(run.id), false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a dispatch whose brief is more than the question lists the run by the question and gives the gate and the workspace the whole brief", async () => {
  // A scheduled task's execution (2026-10-08): the researcher's instruction is what the run is listed and titled by, and the episode's
  // brief — id, budget, planned focus, progress — is what the gate reads and the run is injected with.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-brief-field-"));
  try {
    const project = { id: "project-1", userId: "user-1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_brief_field", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, { model: "deepseek/deepseek-v4-pro", readSessionHistory: async () => [], monitorIntervalMs: 60_000 });
    const instruction = "每周检索 SGLT2 抑制剂心衰再入院的新证据。";
    const brief = `Run the literature-sentinel proactive research episode for agenda "心衰证据追踪".\nEpisode ID: episode-1.\n${instruction}\nMaximum episode budget: CNY 6.00.`;
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId, dispatchId: "turn_brief_field", question: instruction, brief,
      effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));
    assert.equal(run.question, instruction, "listed by what the researcher wrote");
    assert.equal(store.dispatchedBriefs.get(run.id), brief, "the gate reads the whole brief");
    assert.equal(await readFile(path.join(project.workspaceDir, ".evimed-brief", "sessions", binding.sessionId, "research-brief.md"), "utf8"), brief, "and so does the run");
    const ledger = await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8");
    assert.ok(!ledger.includes("Maximum episode budget"), "the brief still never reaches the ledger");
    await store.cancelSession(project, binding.sessionId);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// --- the delivery decision on the shared package -----------------------------

/** Deliver the shared fixture package through the store and return the terminal
 *  run.
 *
 *  `finished` is the delivery decision as reconcileSession returned it.
 *  `delivered` is what a later reader of /api/agent-runs sees.
 *  `forgetBrief: "memory"` drops the server's in-memory copy of the brief
 *  before the gate runs — the state a restart leaves a run in, which the copy
 *  kept beside the ledger now survives. `forgetBrief: true` drops that copy
 *  too: a run dispatched before briefs were kept, or whose copy is unreadable.
 *  @param {string} label @param {Record<string, any>} options */
async function deliverClinicalPackage(label, {
  mutate = null,
  forgetBrief = false,
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), `os-agent-run-${label}-`));
  const project = {
    id: "project-1",
    userId: "user-1",
    rootDir: root,
    workspaceDir: path.join(root, "workspace"),
    metaDir: path.join(root, ".openscience"),
  };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const binding = {
    sessionId: `ses_${label}`,
    mode: "open-domain",
    agentId: null,
    agentVersion: null,
    runtimeAgent: null,
  };
  const pkg = deepResearchPackage();
  mutate?.(pkg);
  let history = [];
  const store = new AgentRunStore({ get: async () => binding }, {
    agentRegistry: {
      get: () => ({
        id: "clinical-evidence-synthesis",
        version: "1.0.0",
        runtimeAgent: "evimed-clinical-evidence-synthesis",
        outputs: [
          { path: "clinical-evidence-report.md", required: true },
          { path: "clinical-evidence-matrix.json", required: true },
        ],
        completionChecks: ["requiredOutputsExist", "citationsResolvable", "evidenceClaimsTraceable"],
      }),
    },
    model: "deepseek/deepseek-v4-pro",
    monitorIntervalMs: 60_000,
    monitorMaxPolls: 20,
    readSessionHistory: async () => history,
    readSessionStatus: async () => "idle",
    maxClinicalRepairAttempts: 0,
  });
  store.scheduleMonitor = () => {};
  const run = await store.dispatch(project, {
    sessionId: binding.sessionId,
    dispatchId: `turn_${label}`,
    question: pkg.briefText,
    effectiveAgentId: "clinical-evidence-synthesis",
    effectiveAgentVersion: "1.0.0",
    effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
  }, async () => ({ accepted: true }));

  const deliverables = new Map([
    ["clinical-evidence-report.md", pkg.reportText],
    ["clinical-evidence-matrix.json", JSON.stringify(pkg.matrix)],
  ]);
  for (const [relative, content] of deliverables) {
    await writeFile(path.join(project.workspaceDir, relative), content, "utf8");
  }
  for (const [artifactPath, content] of Object.entries(pkg.sourceArtifacts)) {
    await mkdir(path.join(project.workspaceDir, path.dirname(artifactPath)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, artifactPath), content, "utf8");
  }
  const retrievalParts = Object.entries(pkg.sourceArtifacts).map(([artifactPath, content]) => ({
    type: "tool",
    tool: "evimed-research_evimed_open_access_full_text",
    state: {
      status: "completed",
      output: JSON.stringify({
        status: "success",
        artifacts: [artifactPath],
        data: { artifactSha256s: { [artifactPath]: createHash("sha256").update(content, "utf8").digest("hex") } },
      }),
    },
  }));
  history = [{
    info: { id: `msg_${label}`, role: "assistant", time: { completed: Date.now() } },
    parts: [
      ...retrievalParts,
      ...[...deliverables.keys()].map((filePath) => ({
        type: "tool",
        tool: "write",
        state: { status: "completed", input: { filePath } },
      })),
      { type: "text", text: "Completed." },
    ],
  }];
  if (forgetBrief) store.dispatchedBriefs.delete(run.id);
  if (forgetBrief === true) await rm(store.briefFile(project, run.id), { force: true });
  const finished = await store.reconcileSession(project, binding.sessionId);
  assert.equal(finished.id, run.id);
  const delivered = (await store.list(project)).find((item) => item.id === run.id);
  await store.closeProject(project, "canceled");
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  return { finished, delivered };
}

// --- "not checked" is not "checked and clean" --------------------------------

test("a notice that arrives before the run finishes is not overwritten by the terminal event", async () => {
  // A notice can land while a run is still working — the monitor's stall
  // notice, an unreadable run-side projection — and folding is meant to be
  // order-independent: the terminal event must not erase it, nor the
  // admission it carried.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-notice-early-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const store = new AgentRunStore({ get: async () => null }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
    });
    store.scheduleMonitor = () => {};
    const binding = { sessionId: "ses_early", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const { run } = await store.reserveRun(project, binding, { baselineCursor: null });
    await store.appendQualityNotices(project, run.id, ["某一层没有运行：早到的说明。"], { unchecked: true });
    const running = (await store.list(project)).find((item) => item.id === run.id);
    assert.equal(running.status, "running", "a notice must not finish a run");
    assert.deepEqual(noticeTexts(running), ["某一层没有运行：早到的说明。"]);

    const finished = await store.finishInternal(project, run.id, {
      status: "succeeded",
      errorCode: null,
      artifacts: [],
      qualityNotices: ["门禁自己的说明。"],
    });
    // The gate's own notices lead; the early notice survives behind them.
    assert.deepEqual(noticeTexts(finished), ["门禁自己的说明。", "某一层没有运行：早到的说明。"]);
    // And so does the admission it carried: a terminal event that says nothing
    // about verification must not silently overwrite one that already did.
    assert.equal(finished.verification, "unchecked");
    assert.equal((await store.list(project)).find((item) => item.id === run.id).verification, "unchecked");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a run whose brief the server no longer holds is delivered unchecked, and says which rule did not run", async () => {
  // A run whose brief is gone — dispatched before briefs were kept beside the
  // ledger, or its kept copy unreadable — reaches the gate without it, and the
  // question-scoped safety rule — does the report bring in a medicine the
  // question never named? — cannot run. The same package with its brief in
  // hand is delivered with no mark at all (next test); without it, it must not
  // read as the same thing.
  const { finished, delivered } = await deliverClinicalPackage("brief-lost", { forgetBrief: true });
  assert.equal(finished.status, "succeeded", "a lost brief is not the run's fault");
  assert.equal(finished.errorCode, null);
  assert.ok(finished.artifacts.includes("clinical-evidence-report.md"), JSON.stringify(finished.artifacts));
  assert.equal(finished.verification, "unchecked");
  // Said once, in the reader's language, naming the rule that did not run.
  assert.equal(finished.qualityNotices.length, 1, JSON.stringify(finished.qualityNotices));
  assert.match(noticeTexts(finished)[0], /^本次交付没有按原始题面核对「报告是否引入了题面没有提到的药品」/);
  // And what /api/agent-runs serves afterwards says the same.
  assert.equal(delivered.verification, "unchecked");
  assert.deepEqual(delivered.qualityNotices, finished.qualityNotices);
  // Structured for the reader (C2): a code, a severity and a Chinese title.
  assert.equal(finished.qualityNotices[0].code, "run_brief_lost");
  assert.equal(finished.qualityNotices[0].title, "未按原始题面核对药品范围");
});

test("a clean package with every layer run stays null, and a finding still outranks an admission", async () => {
  // Null must keep meaning "checked, nothing to report", or the third value
  // buys nothing.
  const clean = await deliverClinicalPackage("brief-held");
  assert.equal(clean.finished.status, "succeeded");
  assert.equal(clean.finished.verification, null);
  assert.deepEqual(noticeTexts(clean.finished), []);

  // A restart no longer costs the safety layer: the process lost its memory,
  // the brief kept beside the ledger did not (E §9.1).
  const restarted = await deliverClinicalPackage("brief-restarted", { forgetBrief: "memory" });
  assert.equal(restarted.finished.verification, null, JSON.stringify(restarted.finished.qualityNotices));
  assert.deepEqual(noticeTexts(restarted.finished), []);

  // Brief lost AND a blocking finding of another kind: "we checked and it did
  // not hold up" is the more serious statement and is the one shown.
  const both = await deliverClinicalPackage("brief-lost-and-finding", {
    forgetBrief: true,
    mutate: (pkg) => { pkg.matrix.claims[0].supportQuote = "这句话在它所引的来源里并不存在。"; },
  });
  assert.equal(both.finished.verification, "unverified");
  assert.match(noticeTexts(both.finished)[0], /^MUST FIX — .*supportQuote was not found in its preserved source artifact/);
  // The admission is still said, behind the finding.
  assert.match(noticeTexts(both.finished).at(-1), /^本次交付没有按原始题面核对/);
});

test("GET /api/agent-runs serves the unchecked verdict and the notice that landed after delivery", async () => {
  // The whole point of a machine-readable third value is that the machines
  // reading it get it. This is the route operations and the UI actually read.
  await withApp(async ({ base, dataDir }) => {
    const ledgerDir = path.join(dataDir, "users", "dev", "projects", "default", ".openscience");
    await mkdir(ledgerDir, { recursive: true });
    const timestamp = "2026-08-16T00:00:00.000Z";
    const events = [
      {
        event: "started",
        id: "run_0001",
        sessionId: "ses_0001",
        mode: "open-domain",
        agentId: null,
        agentVersion: null,
        runtimeAgent: null,
        model: "deepseek/deepseek-v4-pro",
        createdAt: timestamp,
        startedAt: timestamp,
      },
      {
        event: "finished",
        id: "run_0001",
        status: "succeeded",
        errorCode: null,
        artifacts: [],
        verification: "unchecked",
        qualityNotices: ["本次交付没有按原始题面核对「报告是否引入了题面没有提到的药品」。"],
        finishedAt: timestamp,
        durationMs: 1,
      },
      {
        event: "notice",
        id: "run_0001",
        at: timestamp,
        qualityNotices: ["记忆已记录但暂缓生效 1 条：1 条因来源待确认。"],
      },
    ];
    await writeFile(
      path.join(ledgerDir, "runs.jsonl"),
      `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8",
    );
    const listed = await listRuns(base);
    assert.equal(listed.response.status, 200);
    const run = listed.body.data.find((item) => item.id === "run_0001");
    assert.equal(run.status, "succeeded");
    assert.equal(run.verification, "unchecked");
    assert.deepEqual(noticeTexts(run), [
      "本次交付没有按原始题面核对「报告是否引入了题面没有提到的药品」。",
      "记忆已记录但暂缓生效 1 条：1 条因来源待确认。",
    ]);
  });
});

test("a stored verification value outside the three is read as null", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-verification-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const store = new AgentRunStore({ get: async () => null }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
    });
    store.scheduleMonitor = () => {};
    const binding = { sessionId: "ses_v", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const { run } = await store.reserveRun(project, binding, { baselineCursor: null });
    const finished = await store.finishInternal(project, run.id, {
      status: "succeeded",
      errorCode: null,
      artifacts: [],
      verification: "definitely-fine",
    });
    assert.equal(finished.verification, null);
    const unchecked = await store.reserveRun(project, { ...binding, sessionId: "ses_v2" }, { baselineCursor: null });
    const second = await store.finishInternal(project, unchecked.run.id, {
      status: "succeeded",
      errorCode: null,
      artifacts: [],
      verification: "unchecked",
    });
    assert.equal(second.verification, "unchecked", "the third value survives a round trip through the ledger");
    assert.equal(
      (await store.list(project)).find((item) => item.id === unchecked.run.id).verification,
      "unchecked",
    );
    // An admission may not overwrite a finding, whichever order they arrive in.
    const found = await store.reserveRun(project, { ...binding, sessionId: "ses_v3" }, { baselineCursor: null });
    await store.finishInternal(project, found.run.id, {
      status: "succeeded",
      errorCode: null,
      artifacts: [],
      verification: "unverified",
    });
    const after = await store.appendQualityNotices(project, found.run.id, ["某一层没跑。"], { unchecked: true });
    assert.equal(after.verification, "unverified");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// Shutdown used to cancel a monitor and return immediately. A monitor reads its
// cancel flag between polls, so one that was mid-poll kept going: it wrote to a
// project directory the caller had already finished with, and the failure
// surfaced as "agent run not found" somewhere unrelated. It only reproduced
// under load, which is the worst kind of true.
test("closing all recovered projects waits for a terminal monitor's remaining writes", { timeout: 5_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-terminal-close-"));
  const project = { id: "default", userId: "alice", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let entered;
  const terminalWrite = new Promise((resolve) => { entered = resolve; });
  const store = new AgentRunStore({}, {
    model: "deepseek/deepseek-v4-flash",
    readSessionHistory: async () => { throw new HttpError(409, "runtime_not_running", "Runtime is stopped."); },
    onRunFinished: async () => {
      entered();
      await held;
      await writeFile(path.join(project.metaDir, "terminal-tail.json"), "finished");
    },
  });
  let closing;
  let monitor;
  try {
    const run = await store.createRun(project, { sessionId: "ses_terminal", mode: "open-domain",
      agentId: null, agentVersion: null, runtimeAgent: null });
    await store.recover(project);
    await terminalWrite;
    const terminalSnapshot = await store.list(project);
    assert.equal(terminalSnapshot.find((item) => item.id === run.id).status, "failed");
    assert.equal(store.monitors.has(run.id), true);
    monitor = store.monitors.get(run.id).promise;
    // Use the actual terminal ledger snapshot, without unrelated disk I/O
    // delaying close enough to hide a missing await on the held monitor.
    store.list = async () => terminalSnapshot;
    let closed = false;
    closing = store.closeAll().then(() => { closed = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closed, false, "the terminal ledger row does not mean its monitor has stopped writing");
    release();
    await closing;
    assert.equal(store.monitors.has(run.id), false);
    assert.equal(await readFile(path.join(project.metaDir, "terminal-tail.json"), "utf8"), "finished");
  } finally {
    release();
    await closing;
    await monitor;
    await store.closeAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a terminal monitor can close its bounded runtime project without awaiting itself", { timeout: 5_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-terminal-stop-"));
  const project = { id: "bounded", userId: "alice", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  let completed = false;
  const store = new AgentRunStore({}, {
    model: "deepseek/deepseek-v4-flash",
    readSessionHistory: async () => { throw new HttpError(409, "runtime_not_running", "Runtime is stopped."); },
    onRunFinished: async () => {
      // The server's bounded-runtime completion stops the runtime, which
      // awaits onRuntimeStop -> closeProject before this callback can finish.
      await store.closeProject(project, "failed");
      await writeFile(path.join(project.metaDir, "bounded-complete.json"), "finished");
      completed = true;
    },
  });
  try {
    const run = await store.createRun(project, { sessionId: "ses_bounded", mode: "open-domain",
      agentId: null, agentVersion: null, runtimeAgent: null });
    await store.recover(project);
    const monitor = store.monitors.get(run.id).promise;
    await awaitBackgroundMonitor(monitor);
    assert.equal(completed, true);
    assert.equal(store.monitors.has(run.id), false);
    assert.equal(await readFile(path.join(project.metaDir, "bounded-complete.json"), "utf8"), "finished");
  } finally {
    await store.closeAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("closing a project waits for its monitor instead of only asking it to stop", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-close-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_close", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let reads = 0;
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      // An interval far longer than this test may take, so a close that waited
      // out the sleep instead of interrupting it would time the test out rather
      // than pass slowly and unnoticed.
      monitorIntervalMs: 10 * 60_000,
      monitorMaxPolls: 50,
      readSessionHistory: async () => {
        reads += 1;
        return [];
      },
      readSessionStatus: async () => "busy",
    });
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_close" }, async () => ({ accepted: true }));

    const startedAt = Date.now();
    await store.closeProject(project, "canceled");
    const elapsed = Date.now() - startedAt;

    assert.ok(elapsed < 30_000, `closeProject took ${elapsed} ms; a cancel must interrupt the sleep, not wait it out`);
    assert.equal(store.monitors.has(run.id), false, "a closed project leaves no monitor behind");

    // And nothing touches the project's storage afterwards. The read counter is
    // the observable proxy: a monitor still alive would keep polling.
    const after = reads;
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(reads, after, "a monitor kept polling after its project was closed");

    const runs = await store.list(project);
    assert.equal(runs.find((item) => item.id === run.id)?.status, "canceled");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// §7.1.1 (decision 2026-08-24 #20): `phase` is what `list()` adds beside the
// ledger's own four-value `status` — computed, never stored, and reachable
// from an ordinary dispatch → progress → finish sequence without needing
// anything the ledger does not already record today.
test("list() exposes the phase projection beside the ledger's own status", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-phase-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_phase", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "busy",
    });
    store.scheduleMonitor = () => {};

    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_phase" }, async () => ({ accepted: true }));

    // Freshly dispatched, no progress observed yet: `dispatched`, not `reserved`
    // — this store always accepts a dispatch synchronously (`dispatchStatus`
    // never lingers at `dispatching` once the sender has been awaited).
    const beforeProgress = (await store.list(project)).find((item) => item.id === run.id);
    assert.equal(beforeProgress.status, "running");
    assert.equal(beforeProgress.phase, "dispatched");
    assert.equal(beforeProgress.phaseIllegalTransitions, 0);
    assert.equal("phaseNotices" in beforeProgress, false, "a clean sequence carries no notices at all");

    history = [{ info: { id: "msg_1", role: "assistant" }, parts: [{ type: "text", text: "working" }] }];
    assert.equal(await store.recordProgress(project, run), true);
    const whileRunning = (await store.list(project)).find((item) => item.id === run.id);
    assert.equal(whileRunning.phase, "running");

    await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
    const succeededClean = (await store.list(project)).find((item) => item.id === run.id);
    assert.equal(succeededClean.status, "succeeded");
    assert.equal(succeededClean.phase, "accepted", "no verification concern and not partial: accepted, not degraded");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a run degraded by unverified content projects the degraded phase, and canceled/failed project straight across", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-phase-degraded-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const store = new AgentRunStore({ get: async (_p, sessionId) => ({ sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null }) }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
      readSessionStatus: async () => "busy",
    });
    store.scheduleMonitor = () => {};

    const degraded = await store.dispatch(project, { sessionId: "ses_degraded", dispatchId: "turn_degraded" }, async () => ({ accepted: true }));
    await store.finishInternal(project, degraded.id, { status: "succeeded", artifacts: [], verification: "unverified" });

    const canceled = await store.dispatch(project, { sessionId: "ses_canceled", dispatchId: "turn_canceled" }, async () => ({ accepted: true }));
    await store.finishInternal(project, canceled.id, { status: "canceled", artifacts: [] });

    const failed = await store.dispatch(project, { sessionId: "ses_failed", dispatchId: "turn_failed" }, async () => ({ accepted: true }));
    await store.finishInternal(project, failed.id, { status: "failed", artifacts: [], errorCode: "runtime_session_error" });

    const byId = new Map((await store.list(project)).map((item) => [item.id, item]));
    assert.equal(byId.get(degraded.id).phase, "degraded");
    assert.equal(byId.get(canceled.id).phase, "canceled");
    assert.equal(byId.get(failed.id).phase, "failed");
    // Terminal phases are exactly the ledger's four terminal statuses read
    // straight across, none of them flagged as an illegal sequence.
    for (const record of byId.values()) assert.equal(record.phaseIllegalTransitions, 0);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// The adjacency check itself, direct: a sequence `foldEvents` accepts (a
// terminal event only ever requires `status === "running"`, never checking
// `dispatchStatus` for consistency) but that the *phase* table calls illegal —
// finishing a run while it is still formally awaiting dispatch acknowledgment,
// with no `dispatch` event ever landing in between. Not reachable through
// `AgentRunStore`'s public API (which is exactly why this mechanism exists as
// a read-time diagnostic rather than a write-time gate: the ledger is allowed
// to contain sequences nothing written after this design existed would ever
// produce).
test("runPhaseHistory counts and names an illegal phase sequence instead of throwing", () => {
  const events = [
    { event: "started", id: "run_1", dispatchId: "turn_1", sessionId: "ses_1", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null, model: "deepseek/deepseek-v4-pro", createdAt: "2026-08-24T00:00:00.000Z", startedAt: "2026-08-24T00:00:00.000Z" },
    { event: "finished", id: "run_1", status: "succeeded", finishedAt: "2026-08-24T00:00:01.000Z", durationMs: 1000, artifacts: [] },
  ];
  const result = runPhaseHistory(events, "run_1");
  assert.equal(result.phase, "accepted", "the final phase is still reported — a diagnostic, not a refusal to answer");
  assert.equal(result.illegalTransitions, 1);
  assert.deepEqual(result.notices, ["illegal_state_transition: reserved -> accepted"]);

  // The ordinary path — dispatch acknowledged before the run finishes — is not
  // flagged, whatever order the acknowledgment and the terminal event actually
  // reach the ledger's ordinary shape in.
  const ordinary = runPhaseHistory([
    events[0],
    { event: "dispatch", id: "run_1", status: "accepted" },
    events[1],
  ], "run_1");
  assert.equal(ordinary.illegalTransitions, 0);
  assert.deepEqual(ordinary.notices, []);
});

// The SSE `run/state` frame's `phase` field and the HTTP `/api/agent-runs`
// list's `phase` field both trace back to this one call site: every push
// notification passes through `notifyState`, which is the choke point that has
// to attach `phase` so `onRunStateChanged` — server.mjs's callback that
// publishes the SSE frame — never sees a record without it.
test("every state-change notification carries the phase projection", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-notify-phase-"));
  try {
    const project = { id: "project-1", userId: "user-1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const seen = [];
    const store = new AgentRunStore({ get: async (_p, sessionId) => ({ sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null }) }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
      onRunStateChanged: (_project, run) => seen.push(run.phase),
    });
    store.scheduleMonitor = () => {};

    const run = await store.dispatch(project, { sessionId: "ses_notify", dispatchId: "turn_notify" }, async () => ({ accepted: true }));
    assert.equal(seen.at(-1), "dispatched", "the dispatch notification itself carries the phase, not just list() later");

    await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
    assert.equal(seen.at(-1), "accepted");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a run whose container is already gone is judged from its receipt, not failed for being gone", async () => {
  // The timing this pins: the kernel ends its turn, the container exits, and
  // the control plane reconciles a moment later. Reading the transcript is
  // impossible by then — it lives only inside the container — and the ledger
  // recorded `failed / artifacts 0` for a run that had written a complete,
  // valid deliverable set. The durable receipt is what decides now.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-durable-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const body = "# report\n";
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), body, "utf8");
    const sha256 = createHash("sha256").update(body, "utf8").digest("hex");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_x",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [{ path: "deliverables/d1/clinical-evidence-report.md", sha256, bytes: Buffer.byteLength(body) }],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 1,
        notices: ["one advisory"],
      }],
    }, null, 2), "utf8");

    const binding = { sessionId: "ses_gone", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let alive = true;
    // Both browser-facing hooks, on one list, so their relative order is
    // observable rather than assumed.
    const frames = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      onRunProjection: (_project, _run, type, data) => frames.push({ type, data }),
      onRunStateChanged: (_project, run) => frames.push({ type: "run/state", data: { state: run.status } }),
      // The real sequence: the container is alive when the run starts (the
      // baseline is captured from it) and gone by the time anything reconciles.
      readSessionHistory: async () => {
        if (alive) { alive = false; return []; }
        const error = new Error("gone");
        error.code = "runtime_not_running";
        throw error;
      },
      monitorIntervalMs: 60_000,
    });
    // This fixture owns the reconciliation boundary: no monitor may observe
    // disappearance before the new receipt names this run.
    store.scheduleMonitor = () => {};
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    // Assert the durable outcome that the rest of the system reads, after
    // reconciling against the receipt bound above.
    await store.reconcileSession(project, binding.sessionId).catch(() => {});
    const finished = (await store.list(project)).find((item) => item.id === started.id);

    assert.equal(finished?.status, "succeeded", "a receipt that verifies is a delivered run, whatever became of the container");
    assert.deepEqual(finished?.artifacts, ["deliverables/d1/clinical-evidence-report.md"]);
    assert.deepEqual(finished?.unverifiedArtifacts, [], "a delivered package has nothing ungraded to report");
    assert.deepEqual(noticeTexts(finished), ["one advisory"]);

    // And the receipt reaches the browser, ahead of the terminal state.
    //
    // Order is the assertion, not a detail: a settled run closes its own stream
    // client-side (`runIsSettled`), so a deliverable frame published after the
    // terminal `run/state` arrives at nobody. That is the same
    // looks-like-nothing-happened failure the panel was built to end.
    const deliverable = frames.find((frame) => frame.type === "deliverable/update");
    assert.ok(deliverable, `no deliverable/update was published: ${JSON.stringify(frames)}`);
    assert.equal(deliverable.data.id, "d1");
    assert.equal(deliverable.data.receipt?.attempt, 1);
    assert.deepEqual(deliverable.data.receipt?.files, [
      { path: "deliverables/d1/clinical-evidence-report.md", sha256, bytes: Buffer.byteLength(body) },
    ]);
    assert.deepEqual(deliverable.data.receipt?.notices, ["one advisory"]);
    assert.ok(
      frames.indexOf(deliverable) < frames.findIndex((frame) => frame.type === "run/state" && frame.data.state === "succeeded"),
      "the receipt must be published before the terminal state a watching tab closes on",
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a pre-injected skill counts as loaded, because the model is never asked to load it", async () => {
  // `skillsLoaded` was judged by scanning the transcript for `tool/call{skill}`.
  // Delegation puts the capability's skill bodies inside the child's prompt —
  // that is what `skills[]` in a capability manifest is for — so the model has
  // no reason to call that tool and the scan concludes "missing" for every run
  // that worked exactly as designed.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-skills-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    const write = async (subagents) => writeFile(
      path.join(project.workspaceDir, workspaceLayout.runStateFile),
      JSON.stringify({ formatVersion: 1, runId: "run_x", subagents }),
      "utf8",
    );

    // A run whose child was delegated with the skill injected.
    await write([{ deliverableId: "d1", capability: "clinical-evidence-synthesis", skills: ["clinical-evidence-synthesis"], status: "completed" }]);
    const injected = await loadedOrInjectedSkillsForTest(project, []);
    assert.ok(injected.has("clinical-evidence-synthesis"), "the injection receipt is what makes this answerable");

    // Negative control: an empty receipt must still read as "not loaded", or
    // the check would pass for a run that never had the skill at all.
    await write([{ deliverableId: "d1", capability: "clinical-evidence-synthesis", skills: [], status: "completed" }]);
    const bare = await loadedOrInjectedSkillsForTest(project, []);
    assert.equal(bare.has("clinical-evidence-synthesis"), false, "no injection recorded must not be mistaken for one");

    // And the transcript route still works on its own, for an agent that does
    // call the tool.
    await rm(path.join(project.workspaceDir, workspaceLayout.runStateFile));
    const viaTool = await loadedOrInjectedSkillsForTest(project, [
      { parts: [skillToolPart("open-domain-answer")] },
    ]);
    assert.ok(viaTool.has("open-domain-answer"));

    // The kernel renders a lookup failure as the text result of a call the
    // session reports as completed. An evidence-appraisal run passed the gate
    // on 2026-09-09 with exactly one such call for its own capability —
    // `skill "evidence-appraisal" is unknown or no longer available` — so a
    // completed call is a load only when the skill block for that name came back.
    const refused = await loadedOrInjectedSkillsForTest(project, [
      { parts: [{ type: "tool", tool: "skill", state: { status: "completed", input: { name: "evidence-appraisal" }, output: 'Error: skill "evidence-appraisal" is unknown or no longer available' } }] },
      { parts: [{ type: "tool", tool: "skill", state: { status: "completed", input: { name: "geo-content" } } }] },
      { parts: [{ type: "tool", tool: "skill", state: { status: "completed", input: { name: "deep-research" }, output: skillToolPart("citation-integrity").state.output } }] },
    ]);
    assert.deepEqual([...refused], [], "an error text, no output, or another skill's block is not a load");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("one run's injected skills cannot satisfy a later run's completion gate", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-skill-scope-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    await writeFile(path.join(project.workspaceDir, workspaceLayout.runStateFile), JSON.stringify({
      formatVersion: 1,
      runId: "run_a",
      subagents: [{ runId: "run_a", skills: ["clinical-evidence-synthesis"] }],
    }), "utf8");

    // Missing per-run state falls back to the legacy file only to reject its
    // foreign run id; it must not inherit Run A's receipt.
    const absent = await loadedOrInjectedSkillsForTest(project, [], { id: "run_b" });
    assert.equal(absent.has("clinical-evidence-synthesis"), false);

    const runBFile = path.join(project.workspaceDir, runStateFileFor("run_b"));
    await mkdir(path.dirname(runBFile), { recursive: true });
    await writeFile(runBFile, JSON.stringify({ formatVersion: 1, runId: "run_b", subagents: [] }), "utf8");
    const isolated = await loadedOrInjectedSkillsForTest(project, [], { id: "run_b" });
    assert.equal(isolated.has("clinical-evidence-synthesis"), false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the container exiting judges from the durable record too, not just a later reconcile", async () => {
  // The timing regression. The container exit and the unreadable transcript are
  // one event with two exits from it: `notifyRuntimeStop(..., "failed")` →
  // `closeProject`, and `reconcileSession` catching `runtime_not_running`. Only
  // the second consulted the durable record — and the first is the one that
  // fires, because it is driven by the exit itself rather than by the next read
  // that happens to notice it. `finishInternal` no-ops on an already-terminal
  // run, so whichever lands first decides, and the bridge was unreachable in
  // exactly the case it was built for.
  //
  // Observed in production run 6: a graded package, a 47 KB state projection on
  // disk, and a ledger entry reading `failed / runtime_stopped / artifacts 0`.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-exit-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const body = "# report\n";
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), body, "utf8");
    const sha256 = createHash("sha256").update(body, "utf8").digest("hex");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_x",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [{ path: "deliverables/d1/clinical-evidence-report.md", sha256, bytes: Buffer.byteLength(body) }],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 1,
        notices: ["one advisory"],
      }],
    }, null, 2), "utf8");

    const binding = { sessionId: "ses_exit", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
      monitorIntervalMs: 60_000,
    });
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    // The container exits. This, not a reconcile, is what the runtime reports.
    await store.closeProject(project, "failed");
    const finished = (await store.list(project)).find((item) => item.id === started.id);

    assert.equal(finished?.status, "succeeded", "the exit path must consult the receipt, not assume the run died undelivered");
    assert.deepEqual(finished?.artifacts, ["deliverables/d1/clinical-evidence-report.md"]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a container that exits with nothing durable still says what the run last knew", async () => {
  // The bridge's own behaviour, called directly. Driving this through
  // `closeProject` proved nothing: the monitor's live projection path puts the
  // same lines on the ledger, so the assertion passed with the bridge disabled
  // — a test green for a reason other than the one it names.
  //
  // What matters here is the run that dies before any poll. Then the live path
  // never ran, and the projection's account of the run exists only in the file
  // the bridge reads. "The bridge ran and found no receipt" and "the bridge
  // never ran" both write `failed / runtime_stopped / artifacts 0`; the
  // notices are the only externally visible difference.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-exit-bare-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const admitted = "evidence ingest found no source in a completed literature_search result (structured=object)";
    const fresh = "capsule recall disabled: no endpoint configured";

    const binding = { sessionId: "ses_bare", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
      monitorIntervalMs: 60_000,
    });
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    // The projection is written only now, and the monitor is quiesced first.
    //
    // This assertion is about what the BRIDGE contributes, but it reads the
    // ledger — which the monitor's live projection path also writes to. That
    // path was reading the container's `/workspace` on the host, so it never
    // fired and the race did not exist; fixing that made it real and this test
    // began failing about one run in fifteen. It had been passing for a reason
    // that had just stopped being true. With nothing on disk while the monitor
    // could poll, only the bridge can have written what the verdict carries.
    const monitor = store.monitors.get(started.id);
    monitor?.cancel();
    await awaitBackgroundMonitor(monitor?.promise?.catch(() => {}));
    await writeFile(path.join(project.workspaceDir, workspaceLayout.runStateFile), JSON.stringify({
      formatVersion: 1,
      runId: started.id,
      degraded: [admitted, fresh],
      qualityNotices: [],
    }), "utf8");
    // Exactly what the live path would have recorded for the first line, so the
    // dedup has something real to be measured against.
    store.projectionAdmissions.set(started.id, new Set([admitted]));
    await store.finishFromDurableRecord(project, { id: started.id, sessionId: binding.sessionId });
    const finished = (await store.list(project)).find((item) => item.id === started.id);

    assert.equal(finished?.status, "failed");
    assert.equal(finished?.errorCode, "runtime_stopped");
    assert.deepEqual(finished?.artifacts, []);
    assert.ok(noticeTexts(finished).includes(fresh), "a line the run admitted only in its final state must still reach the verdict");
    assert.equal(
      noticeTexts(finished).filter((line) => line === admitted).length,
      0,
      "a line already on the ledger must not be repeated by the verdict that closes the run",
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a runtime that stopped after its turn's answer leaves an answered run, and only then", async () => {
  // An answer-line turn never has a receipt, so with the container gone it
  // always landed on `runtime_stopped` — however finished its answer was. The
  // event pump had carried that answer past the control plane already; what it
  // keeps is whether the root session's last message had text and how its turn
  // ended, and those two facts are what an answered turn is made of. Everything
  // else stays what it was: a turn that did not finish is a stopped runtime.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-answered-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_answered", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const makeStore = () => new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
      monitorIntervalMs: 60_000,
      agentRegistry: { get: (id) => (id === "note-writer"
        ? { id, version: "1.0.0", runtimeAgent: "evimed-note-writer", skill: "note-writer", companionSkills: [],
          outputs: [{ path: "note.md", required: true }], completionChecks: ["requiredOutputsExist"] }
        : undefined) },
    });
    /** One run, the events the pump carried for it, and the container's exit. */
    const stopAfter = async (events, { writeState = null, dispatched = null } = {}) => {
      const store = makeStore();
      const started = dispatched
        ? await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: `d_${Math.random().toString(16).slice(2, 10)}`, ...dispatched }, async () => ({ accepted: true }))
        : await store.start(project, { sessionId: binding.sessionId });
      await relabelReceipt(project, started.id);
      if (writeState) await writeFile(path.join(project.workspaceDir, workspaceLayout.runStateFile), JSON.stringify({...writeState,runId:started.id}), "utf8");
      store.scheduleMonitor = () => {};
      let seq = 1;
      for (const event of events) store.noteRunEvent(project, started.id, { sessionId: binding.sessionId, child: false, replay: false, event: { seq: (seq += 1), ...event } });
      await store.closeProject(project, "failed");
      const finished = (await store.list(project)).find((item) => item.id === started.id);
      await store.closeAll();
      return finished;
    };
    const turn = { type: "turn/start", turn: 1 };
    const answer = { type: "message/assistant", text: "二甲双胍主要通过抑制肝糖输出发挥作用。", reasoning: "", usage: null, interrupted: false };
    const completed = { type: "turn/end", turn: 1, endKind: "completed" };

    const answered = await stopAfter([turn, answer, completed]);
    assert.equal(answered?.status, "succeeded", JSON.stringify(answered?.qualityNotices));
    assert.equal(answered?.errorCode, null);
    assert.equal(answered?.verification, "unchecked", "the checks that follow an answer did not run, and that is said");
    assert.deepEqual(answered?.artifacts, []);
    assert.ok(answered?.qualityNotices?.some((notice) => notice.code === "run_stopped_after_answer"), JSON.stringify(answered?.qualityNotices));

    // Controls: each fact the verdict rests on, withdrawn on its own.
    assert.equal((await stopAfter([]))?.errorCode, "runtime_stopped", "no turn on record: the turn had not finished");
    assert.equal((await stopAfter([turn, answer]))?.errorCode, "runtime_stopped", "an answer with no end is a turn cut off");
    assert.equal((await stopAfter([turn, { ...answer, text: "  " }, completed]))?.errorCode, "runtime_stopped", "an empty last message is no answer");
    assert.equal((await stopAfter([turn, answer, { ...completed, endKind: "aborted" }]))?.errorCode, "runtime_stopped", "a turn that was aborted did not finish");
    assert.equal((await stopAfter([turn, answer, completed, turn]))?.errorCode, "runtime_stopped", "a later turn that began and never ended is not finished");
    // A dispatched run's `turn/start` never reaches the store, so the reset a
    // later turn needs has to come from whatever else it does.
    assert.equal((await stopAfter([answer, completed, { type: "tool/call", callId: "c1", tool: "read", input: {}, narration: "" }]))?.errorCode, "runtime_stopped",
      "a tool call after a turn's end is a later turn's, which has not ended");
    assert.equal((await stopAfter([answer, completed, { ...answer, text: "" }]))?.errorCode, "runtime_stopped", "nor is a later turn that has said nothing");
    const forward = await stopAfter([answer, completed]);
    assert.equal(forward?.status, "succeeded", "without a turn/start the end still counts");
    // A reply is not what was owed when a deliverable was planned, and the run
    // is not called stopped either: its turn finished, and what is missing is
    // the files the plan named...
    const planned = await stopAfter([turn, answer, completed], {
      writeState: { formatVersion: 1, plan: { revision: 1, items: [{ id: "d1", status: "planned", attempts: 0 }] }, degraded: [] },
    });
    assert.equal(planned?.status, "failed");
    assert.equal(planned?.errorCode, "specialist_required_output_missing");
    // ...nor when the run is bound to a capability whose contract is files.
    const bound = await stopAfter([turn, answer, completed], {
      dispatched: { effectiveAgentId: "note-writer", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-note-writer" },
    });
    assert.equal(bound?.errorCode, "specialist_required_output_missing");
    // The same plan with its turn cut off is the stopped runtime it always was.
    const cutOff = await stopAfter([turn, answer], {
      writeState: { formatVersion: 1, plan: { revision: 1, items: [{ id: "d1", status: "planned", attempts: 0 }] }, degraded: [] },
    });
    assert.equal(cutOff?.errorCode, "runtime_stopped");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the run's own projection is read from the host, not from the container's view of it", () => {
  // `runtimeWorkspaceRoot()` answers "what are the model's absolute paths
  // relative to". Under docker that is `/workspace` — inside the container —
  // and reading the projection through it asked THIS host for
  // `/workspace/.evimed-run/state.json`, which is not a path on this host. The
  // projection therefore read `missing` for the whole life of every
  // containerised run: no evidence or budget frames to the browser, nothing
  // for the stall signal to read, and the run's own degraded lines never
  // reaching the ledger. Two production runs showed
  // `observedRunSideActivity: null` end to end with the file present the whole
  // time.
  //
  // Asserted on the source because the alternative is standing up a container:
  // what matters is which of the two roots this call site names, and the two
  // are indistinguishable in any single-machine test where they are equal.
  const source = readFileSync(new URL("../src/agentRuns.mjs", import.meta.url), "utf8");
  // Comments stripped before matching. The first version of this check matched
  // the comment above the fix, which names the very thing it forbids — the
  // same "a mention is not an instruction" mistake this audit has now made
  // three times, in a Dockerfile check, an image-label check, and here.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const body = code.slice(code.indexOf("async readRunSideActivity("));
  const call = body.slice(0, body.indexOf("readRunStateProjection(") + 60);
  assert.match(call, /readRunStateProjection\(project, project\.workspaceDir, run\)/, "the projection must be read from the host path and scoped to this run");
  assert.equal(
    /runtimeWorkspaceRoot\(/.test(call),
    false,
    "the container's view of the workspace is not a path this process can open",
  );

  // Negative control: the two call sites that DO need the container root must
  // keep it, or fixing this would break the paths the model actually wrote.
  assert.match(code, /artifactCandidates\(message, runtimeWorkspaceRoot\)/);
  assert.match(code, /successfulEvidenceSourceArtifacts\(allRunAssistants, runtimeWorkspaceRoot\)/);
});

test("a repair instruction names a check the run can actually run", () => {
  // It used to open with `$XDG_CONFIG_HOME/opencode/skills/.../preflight.py` —
  // an OpenCode path, for a script this repository no longer contains. Every
  // clinical repair therefore began by ordering the run to execute something
  // that is not there, and spent one of its bounded attempts discovering that.
  // The run-side gate is what preflight became: submitting IS the check.
  // Strings, which is what `completion.qualityIssues` is at the one real call
  // site. The first version of this test passed issue OBJECTS, which the
  // function filters out — so it reported the issues missing when the code was
  // right and the fixture was wrong.
  const prompt = clinicalEvidenceRepairPromptForTest([
    "RoB 2 named in the methods but never applied to any study",
  ]);

  assert.match(prompt, /evimed_submit_deliverable/, "the repair must name the check that exists");
  assert.match(prompt, /evimed_revise_deliverable/, "an accepted package needs an explicit new revision before its files can change");
  assert.match(prompt, /authenticated repair successor/, "a resumed root must know it owns the repair without delegating the package again");
  assert.match(prompt, /do not delegate any file or source to another child/);
  const unaccepted = clinicalEvidenceRepairPromptForTest([
    "clinical-evidence-matrix.json is malformed",
  ], null, false);
  assert.equal(/evimed_revise_deliverable|local gate already accepted|protected kernel storage/.test(unaccepted), false,
    "a package with no accepted receipt must be repaired directly without inventing revision authority");
  assert.equal(/preflight\.py/.test(prompt), false, "no run can execute a script that is not shipped");
  assert.equal(/opencode/i.test(prompt), false, "and the path named must not belong to the other kernel");
  // The issue itself has to travel, or the run is told to fix something without
  // being told what.
  assert.match(prompt, /RoB 2 named in the methods but never applied/);
  // And an issue shape the function drops must not silently produce a prompt
  // that says "fix every issue" while listing none.
  const dropped = clinicalEvidenceRepairPromptForTest([{ message: "an object, not a string" }]);
  assert.equal(/an object, not a string/.test(dropped), false, "the filter is real, which is why the fixture above must match the call site");

  // Negative control: the assertions must be able to fail. A prompt that named
  // the deleted script would match the pattern this test forbids.
  const stale = "Run python $XDG_CONFIG_HOME/opencode/skills/clinical-evidence-synthesis/scripts/preflight.py first.";
  assert.equal(/preflight\.py/.test(stale), true);
  assert.equal(/evimed_submit_deliverable/.test(stale), false);
});

test("the preserved accepted bytes can be read back, and only by their own digest", async () => {
  // The writer above has existed since the repair loop was built and had no
  // reader at all. That is the second half of the aripiprazole failure: the run
  // kept editing after its package was accepted, the receipt stopped matching,
  // and the version that had passed the gate sat in `.openscience/repair-revisions/`
  // with no route to it. A snapshot nobody can open is a backup that does not
  // exist, so this test is the reader.
  const root = await mkdtemp(path.join(tmpdir(), "os-repair-readback-"));
  try {
    const project = {
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const relative = "deliverables/review/clinical-evidence-report.md";
    const accepted = "# Accepted review\n二甲双胍的原始已核验版本。\n";
    await mkdir(path.dirname(path.join(project.workspaceDir, relative)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, relative), accepted);
    await writeFile(path.join(project.workspaceDir, workspaceLayout.receiptFile), JSON.stringify({
      formatVersion: 1,
      runId: "run_control",
      bundleVersion: "1.0.0",
      domainVersion: "1.0.0",
      entries: [{
        deliverableId: "review",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        acceptedAt: "2026-09-06T00:00:00Z",
        attempt: 1,
        notices: [],
        files: [{ path: relative, sha256: createHash("sha256").update(accepted).digest("hex"), bytes: Buffer.byteLength(accepted) }],
      }],
    }));
    await snapshotAcceptedPackageForRepairForTest(project, { id: "run_control", nativeTurn: null }, "runtime-generation-1");

    const store = new AgentRunStore({ get: async () => null }, { model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000 });

    const revisions = await store.listRepairRevisions(project, "run_control");
    assert.equal(revisions.length, 1, "the snapshot the writer just made must be listable");
    assert.match(revisions[0].acceptedDigest, /^[0-9a-f]{64}$/);
    // Metadata only. A package is a dozen files of report prose, and a list
    // endpoint that inlined all of them is the endpoint nobody calls.
    assert.deepEqual(revisions[0].files.map((file) => file.path), [relative]);
    assert.equal(Object.hasOwn(revisions[0].files[0], "text"), false, "the list must not carry file bodies");

    const file = await store.readRepairRevisionFile(project, "run_control", revisions[0].acceptedDigest, relative);
    assert.equal(file.text, accepted, "the bytes handed back must be the bytes the gate accepted");
    assert.equal(file.sha256, createHash("sha256").update(accepted).digest("hex"));

    // Another run cannot read this run's revisions, whatever digest it names.
    assert.deepEqual(await store.listRepairRevisions(project, "run_other"), []);
    await assert.rejects(
      store.readRepairRevisionFile(project, "run_other", revisions[0].acceptedDigest, relative),
      (error) => error.code === "repair_revision_not_found",
    );
    // And a file that is not in the revision is not served out of it.
    await assert.rejects(
      store.readRepairRevisionFile(project, "run_control", revisions[0].acceptedDigest, "deliverables/review/other.md"),
      (error) => error.code === "repair_revision_file_not_found",
    );

    // The digest is re-derived from the text rather than trusted: the whole
    // point of handing this back is that it is the version that passed, so
    // "this is what passed" has to be provable here.
    const snapshotName = (await readdir(path.join(project.metaDir, "repair-revisions")))
      .find((name) => name.startsWith("run_control-"));
    const snapshotPath = path.join(project.metaDir, "repair-revisions", snapshotName);
    const tampered = JSON.parse(await readFile(snapshotPath, "utf8"));
    tampered.files[0].text = "# 被改过的内容\n";
    await writeFile(snapshotPath, JSON.stringify(tampered));
    await assert.rejects(
      store.readRepairRevisionFile(project, "run_control", revisions[0].acceptedDigest, relative),
      (error) => error.code === "repair_revision_digest_mismatch",
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A workspace holding one accepted clinical report and the receipt naming it. */
async function acceptedReportWorkspace(prefix, runId = "run_control") {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const project = { rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.metaDir, { recursive: true });
  const relative = "deliverables/review/clinical-evidence-report.md";
  const accepted = "# Accepted review\nThe bytes the local gate accepted.\n";
  await mkdir(path.dirname(path.join(project.workspaceDir, relative)), { recursive: true });
  await writeFile(path.join(project.workspaceDir, relative), accepted);
  await writeFile(path.join(project.workspaceDir, workspaceLayout.receiptFile), JSON.stringify({
    formatVersion: 1,
    runId,
    bundleVersion: "1.0.0",
    domainVersion: "1.0.0",
    entries: [{
      deliverableId: "review",
      contractKind: "clinical-evidence-report",
      capability: "clinical-evidence-synthesis",
      acceptedAt: "2026-09-16T20:42:53.842Z",
      attempt: 2,
      notices: [],
      files: [{ path: relative, sha256: createHash("sha256").update(accepted).digest("hex"), bytes: Buffer.byteLength(accepted) }],
    }],
  }));
  const lifecycle = (generation = "runtime-generation-1") => ({
    runtimeGeneration: generation,
    controlRunRepairing: async () => true,
    revalidateRuntimeGeneration: async () => generation,
  });
  return { root, project, relative, accepted, lifecycle };
}

test("a second repair round after an authorized revision that did not pass needs no second grant", async () => {
  // v8 ablation, 2026-09-16: round one's grant was consumed, the run edited the
  // report, and its resubmission was refused, so the receipt still named the
  // accepted bytes. Round two refused to preserve a package whose files no
  // longer matched it, and the run ended `specialist_receipt_digest_mismatch`
  // after a single repair, with no files.
  const { root, project, relative, accepted, lifecycle } = await acceptedReportWorkspace("os-repair-round-two-");
  try {
    const run = { id: "run_control", nativeTurn: null };
    const first = await snapshotAcceptedPackageForRepairForTest(project, run, "runtime-generation-1");
    assert.equal(first.revisionRequired, true);
    assert.equal((await consumeRepairAuthorizationForTest(project, first.authorizations[0], lifecycle())).authorized, true);
    await writeFile(path.join(project.workspaceDir, relative), "# Revised review\nA repair that did not pass.\n");

    const second = await snapshotAcceptedPackageForRepairForTest(project, run, "runtime-generation-1");
    assert.equal(second.revisionRequired, false, "the revision is already open");
    assert.deepEqual(second.authorizations, []);
    assert.equal(second.snapshotPath, first.snapshotPath);
    const preserved = JSON.parse(await readFile(first.snapshotPath, "utf8"));
    assert.equal(preserved.files[0].text, accepted, "the accepted bytes stay preserved, not overwritten by the revision");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("files that changed without a consumed grant are still refused before repair", async () => {
  // The control for the case above. Unauthorized edits, and edits made while a
  // grant sat unused, are not a revision.
  const { root, project, relative } = await acceptedReportWorkspace("os-repair-unauthorized-drift-");
  try {
    const run = { id: "run_control", nativeTurn: null };
    await writeFile(path.join(project.workspaceDir, relative), "# Edited with no revision\n");
    await assert.rejects(snapshotAcceptedPackageForRepairForTest(project, run, "runtime-generation-1"), /accepted receipt drifted before repair/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  const minted = await acceptedReportWorkspace("os-repair-unused-grant-drift-");
  try {
    const run = { id: "run_control", nativeTurn: null };
    const first = await snapshotAcceptedPackageForRepairForTest(minted.project, run, "runtime-generation-1");
    assert.equal(first.revisionRequired, true);
    await writeFile(path.join(minted.project.workspaceDir, minted.relative), "# Edited while the grant sat unused\n");
    await assert.rejects(snapshotAcceptedPackageForRepairForTest(minted.project, run, "runtime-generation-1"), /accepted receipt drifted before repair/);
  } finally {
    await rm(minted.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a grant that can no longer be consumed is replaced for the next round", async () => {
  const { root, project, lifecycle } = await acceptedReportWorkspace("os-repair-stale-grant-");
  try {
    const run = { id: "run_control", nativeTurn: null };
    const first = await snapshotAcceptedPackageForRepairForTest(project, run, "runtime-generation-1");
    // The runtime was replaced before the run used it.
    const replaced = await snapshotAcceptedPackageForRepairForTest(project, run, "runtime-generation-2");
    assert.equal(replaced.revisionRequired, true);
    assert.equal((await consumeRepairAuthorizationForTest(project, first.authorizations[0], lifecycle("runtime-generation-1"))).authorized, false,
      "the replaced runtime's grant is gone");
    // And one left unused past its window.
    const grants = (await readdir(path.join(project.metaDir, "repair-authorizations"))).filter((name) => !name.includes(".claimed."));
    const grantPath = path.join(project.metaDir, "repair-authorizations", grants[0]);
    const grant = JSON.parse(await readFile(grantPath, "utf8"));
    await writeFile(grantPath, JSON.stringify({ ...grant, expiresAt: new Date(Date.now() - 1000).toISOString() }));
    const renewed = await snapshotAcceptedPackageForRepairForTest(project, run, "runtime-generation-2");
    assert.equal(renewed.revisionRequired, true);
    assert.equal((await consumeRepairAuthorizationForTest(project, renewed.authorizations[0], lifecycle("runtime-generation-2"))).authorized, true);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("server repair preserves accepted bytes outside the runtime workspace", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-repair-revision-"));
  try {
    const project = {
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const relative = "deliverables/review/clinical-evidence-report.md";
    const accepted = "# Accepted review\nOriginal accepted bytes.\n";
    const unrelatedRelative = "deliverables/brief/brief.md";
    const unrelated = "# Unrelated accepted brief\n";
    await mkdir(path.dirname(path.join(project.workspaceDir, relative)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, relative), accepted);
    await mkdir(path.dirname(path.join(project.workspaceDir, unrelatedRelative)), { recursive: true });
    await writeFile(path.join(project.workspaceDir, unrelatedRelative), unrelated);
    const receipt = {
      formatVersion: 1,
      runId: "run_control",
      bundleVersion: "1.0.0",
      domainVersion: "1.0.0",
      entries: [{
        deliverableId: "review",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        acceptedAt: "2026-09-06T00:00:00Z",
        attempt: 1,
        notices: [],
        files: [{ path: relative, sha256: createHash("sha256").update(accepted).digest("hex"), bytes: Buffer.byteLength(accepted) }],
      }, {
        deliverableId: "brief",
        contractKind: "research-brief",
        capability: "research-brief",
        acceptedAt: "2026-09-06T00:00:00Z",
        attempt: 1,
        notices: [],
        files: [{ path: unrelatedRelative, sha256: createHash("sha256").update(unrelated).digest("hex"), bytes: Buffer.byteLength(unrelated) }],
      }],
    };
    await writeFile(path.join(project.workspaceDir, workspaceLayout.receiptFile), JSON.stringify(receipt));

    const result = await snapshotAcceptedPackageForRepairForTest(project, { id: "run_control", nativeTurn: null }, "runtime-generation-1");

    assert.equal(result.revisionRequired, true);
    assert.equal(result.authorizations.length, 1);
    const authorization = result.authorizations[0];
    assert.deepEqual(
      { runId: authorization.runId, deliverableId: authorization.deliverableId },
      { runId: "run_control", deliverableId: "review" },
    );
    assert.match(authorization.acceptedDigest, /^[0-9a-f]{64}$/);
    const lifecycle = {
      runtimeGeneration: "runtime-generation-1",
      controlRunRepairing: async () => true,
      revalidateRuntimeGeneration: async () => "runtime-generation-1",
    };
    assert.equal((await consumeRepairAuthorizationForTest(project, authorization, { ...lifecycle, runtimeGeneration: "replacement-runtime" })).authorized, false,
      "a replacement runtime cannot consume the prior generation's grant");
    assert.equal((await consumeRepairAuthorizationForTest(project, authorization, { ...lifecycle, controlRunRepairing: async () => false })).authorized, false,
      "a canceled or terminal control-plane run invalidates its outstanding grant");
    assert.equal((await consumeRepairAuthorizationForTest(project, authorization, { ...lifecycle, revalidateRuntimeGeneration: async () => "runtime-generation-2" })).authorized, false,
      "a runtime replaced while the consume waits for storage cannot cross the claim linearization point");
    const barrier = path.join(root, "cross-process-consume-barrier");
    await mkdir(barrier, { recursive: true });
    const childScript = `
      import { readdir, writeFile } from "node:fs/promises";
      import path from "node:path";
      const { consumeRepairAuthorizationForTest } = await import(process.env.AGENT_RUNS_MODULE);
      const project = JSON.parse(process.env.PROJECT);
      const input = JSON.parse(process.env.AUTHORIZATION);
      const result = await consumeRepairAuthorizationForTest(project, input, {
        runtimeGeneration: "runtime-generation-1",
        revalidateRuntimeGeneration: async () => "runtime-generation-1",
        controlRunRepairing: async () => {
          await writeFile(path.join(process.env.BARRIER, String(process.pid)), "ready");
          for (let attempt = 0; attempt < 1000; attempt += 1) {
            if ((await readdir(process.env.BARRIER)).length >= 2) return true;
            await new Promise((resolve) => setTimeout(resolve, 2));
          }
          throw new Error("consume barrier timeout");
        },
      });
      process.stdout.write(JSON.stringify(result));
    `;
    const runConsumer = () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "--eval", childScript], {
        env: {
          ...process.env,
          AGENT_RUNS_MODULE: new URL("../src/agentRuns.mjs", import.meta.url).href,
          PROJECT: JSON.stringify(project),
          AUTHORIZATION: JSON.stringify(authorization),
          BARRIER: barrier,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("error", reject);
      child.once("exit", (code) => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr || `consumer exited ${code}`)));
    });
    const crossProcess = await Promise.all([runConsumer(), runConsumer()]);
    assert.deepEqual(crossProcess.map((result) => result.authorized).sort(), [false, true],
      "the filesystem claim must allow only one consumer across Node processes");
    assert.equal((await consumeRepairAuthorizationForTest(project, authorization, lifecycle)).authorized, false, "the authorization must be one-time");
    assert.equal((await consumeRepairAuthorizationForTest(project, { ...authorization, acceptedDigest: "f".repeat(64) }, lifecycle)).authorized, false);
    // A later round for the same accepted digest finds the revision open: it
    // mints nothing, and the consumed grant stays consumed.
    const again = await snapshotAcceptedPackageForRepairForTest(project, { id: "run_control", nativeTurn: null }, "runtime-generation-1");
    assert.equal(again.revisionRequired, false);
    assert.deepEqual(again.authorizations, []);
    assert.equal((await consumeRepairAuthorizationForTest(project, authorization, lifecycle)).authorized, false,
      "reissuing the same accepted digest must not reset consumedAt");
    assert.ok(result.snapshotPath.startsWith(project.metaDir + path.sep));
    await writeFile(path.join(project.workspaceDir, relative), "changed workspace bytes");
    const snapshot = JSON.parse(await readFile(result.snapshotPath, "utf8"));
    assert.equal(snapshot.files.find((file) => file.path === relative)?.text, accepted);
    assert.equal(snapshot.acceptedReceipt.entries[0].files[0].sha256, createHash("sha256").update(accepted).digest("hex"));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a delegation that read evidence is recognised under both kernels and both argument keys", () => {
  // `task` is OpenCode's delegation tool and no tool of that name exists under
  // DSH: the preset registers `subagent`, the socket registers
  // `evimed_delegate`, and the adapter passes the kernel's name through
  // verbatim. This returned [] for every DSH run, which made three things
  // unreachable without a throw or a log: the delegated-evidence-read verdict,
  // one of the two triggers for `qualityUnverified`, and the "MUST FIX" lead
  // line that gives a repair loop the cause instead of only the symptom.
  const part = (tool, input) => ({
    info: { role: "assistant", time: { created: 1, completed: 1 } },
    parts: [{ type: "tool", tool, state: { status: "completed", input } }],
  });
  const read = (messages) => delegatedDocumentReadsForTest(messages).length;

  assert.equal(read([part("subagent", { prompt: "read tool-output/abc" })]), 1, "the DSH kernel's own delegation tool");
  assert.equal(read([part("evimed_delegate", { brief: "quote from .evimed-sources/x/fulltext.md" })]), 1, "the socket's delegation, whose key is `brief`");
  assert.equal(read([part("task", { prompt: "read tool-output/abc" })]), 1, "the kernel on its way out still counts");

  // Negative controls — each is a way the widening could be wrong.
  // Widening the name alone leaves every socket delegation reading "", which
  // is the same silence with a shorter list of causes.
  assert.equal(read([part("evimed_delegate", { prompt: undefined, brief: "no evidence path here" })]), 0);
  // A delegation that read nothing evidential is not a delegated evidence read.
  assert.equal(read([part("subagent", { prompt: "summarise the plan" })]), 0);
  // And an unrelated tool must not be counted just because its input mentions a path.
  assert.equal(read([part("write", { file_path: ".evimed-sources/x/fulltext.md" })]), 0, "writing is not delegating");
});

test("an artifact is recognised from the spelling the model actually sends", () => {
  // DSH's `write` and `edit` declare `{ file_path, ... }` and camel-case it
  // internally; the transcript records the raw model-facing arguments. Reading
  // `filePath` alone therefore recognised no artifact from any DSH write —
  // indistinguishable from a run that wrote nothing, and invisible on top of
  // the projection defect that was hiding these messages from the gate
  // entirely. Two links, each silent, and fixing either one alone changes
  // nothing observable.
  const toolMessage = (input) => ({
    info: { role: "assistant", time: { created: 1, completed: 1 } },
    parts: [{ type: "tool", tool: "write", state: { status: "completed", input } }],
  });

  assert.deepEqual(artifactCandidatesForTest(toolMessage({ file_path: "deliverables/d1/report.md" }), "/w"), ["deliverables/d1/report.md"]);
  // The kernel on its way out still spells it the old ways.
  assert.deepEqual(artifactCandidatesForTest(toolMessage({ filePath: "a.md" }), "/w"), ["a.md"]);
  assert.deepEqual(artifactCandidatesForTest(toolMessage({ path: "b.md" }), "/w"), ["b.md"]);
  // An absolute path inside the runtime workspace is relativised.
  assert.deepEqual(artifactCandidatesForTest(toolMessage({ file_path: "/w/deliverables/d1/x.md" }), "/w"), ["deliverables/d1/x.md"]);

  // Negative controls. The containment assertions below hold through two
  // independent layers — the explicit `../`/absolute check here and
  // `normalizeWorkspaceRelativePath`, which throws into this function\'s catch —
  // so deleting either one alone leaves them green. That is defence in depth
  // working, not a check that bites; recorded here rather than left to look
  // like a control that proves the first layer.
  assert.deepEqual(artifactCandidatesForTest(toolMessage({ file_path: "/etc/passwd" }), "/w"), [], "outside the workspace is not an artifact");
  assert.deepEqual(artifactCandidatesForTest(toolMessage({ file_path: "../escape.md" }), "/w"), []);
  assert.deepEqual(artifactCandidatesForTest(toolMessage({ file_path: 42 }), "/w"), [], "a non-string is not a path");
  assert.deepEqual(artifactCandidatesForTest({
    info: { role: "assistant", time: { created: 1, completed: 1 } },
    parts: [{ type: "tool", tool: "write", state: { status: "pending", input: { file_path: "half.md" } } }],
  }, "/w"), [], "an unfinished write has not produced a file");
  assert.deepEqual(artifactCandidatesForTest({
    info: { role: "assistant", time: { created: 1, completed: 1 } },
    parts: [{ type: "tool", tool: "read", state: { status: "completed", input: { file_path: "r.md" } } }],
  }, "/w"), [], "reading a file does not produce one");
});

test("a package written and never submitted is delivered unverified, not reported as a stopped runtime", async () => {
  // Run 7, exactly: seven deliverable files on disk, the plan item still
  // `planned` with `attempts: 0`, no gate run, no receipt — and a ledger entry
  // reading `runtime_stopped`. A run cut off mid-flight and a run that wrote
  // its whole contract and never asked for a verdict both end with a gone
  // container and no receipt. The first fix told them apart by code
  // (`runtime_deliverable_never_submitted`) and still ended both `failed`; the
  // second said what the files are — delivered, unverified — because a receipt
  // that is missing says nothing about files that are there (2026-10-04).
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-unsubmitted-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.metaDir, { recursive: true });
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    await mkdir(path.join(project.workspaceDir, workspaceLayout.deliverablesDir, "d1"), { recursive: true });
    const report = path.join(project.workspaceDir, workspaceLayout.deliverablesDir, "d1", "clinical-evidence-report.md");
    const writeState = (items) => writeFile(
      path.join(project.workspaceDir, workspaceLayout.runStateFile),
      JSON.stringify({ formatVersion: 1, plan: { revision: 1, items }, degraded: [] }),
      "utf8",
    );
    /** The run's own report is written while it runs, so it is always newer than the run: nothing here depends on how long the machine took. */
    const finish = async ({ writes = true } = {}) => {
      const binding = { sessionId: "ses_u", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
      const store = new AgentRunStore({ get: async () => binding }, {
        model: "deepseek/deepseek-v4-pro",
        readSessionHistory: async () => [],
        monitorIntervalMs: 60_000,
      });
      const started = await store.start(project, { sessionId: binding.sessionId });
      await relabelReceipt(project, started.id);
      await bindLegacyFixtureState(project,started.id);
      if (writes) await writeFile(report, "# report\n", "utf8");
      else await rm(report, { force: true });
      await store.closeProject(project, "failed");
      return (await store.list(project)).find((item) => item.id === started.id);
    };

    await writeState([{ id: "d1", status: "planned", attempts: 0 }]);
    const abandoned = await finish();
    // Ungraded is a label on the files, not a reason to hide them.
    //
    // This asserted `artifacts: []` — "ungraded files are still not
    // deliverables" — and that was the whole defect, stated as an invariant. In
    // production 28 of 179 finished runs ended here, at p90 58 minutes, with a
    // complete package on disk and 「暂无交付物。」 on the screen. Then it
    // asserted `failed / runtime_deliverable_never_submitted` with the files
    // listed apart; they are the run's artifacts, marked, and the run delivered.
    assert.equal(abandoned?.status, "succeeded", JSON.stringify(abandoned?.qualityNotices));
    assert.equal(abandoned?.errorCode, null);
    assert.equal(abandoned?.verification, "unverified");
    assert.deepEqual(abandoned?.artifacts, ["deliverables/d1/clinical-evidence-report.md"]);
    assert.deepEqual(abandoned?.unverifiedArtifacts, []);
    assert.ok(
      noticeTexts(abandoned).some((line) => line.includes("d1") && line.includes("从未提交")),
      `the outcome must name the deliverable and that it was never submitted: ${JSON.stringify(abandoned?.qualityNotices)}`,
    );
    assert.ok(noticeTexts(abandoned).some((line) => line.includes("未经核验")),
      `the files must be labelled unverified rather than passed off as graded: ${JSON.stringify(abandoned?.qualityNotices)}`);
    assert.ok(noticeTexts(abandoned).some((line) => line.includes("运行时在核验之前已经停止")),
      "and the delivery says why nothing could grade them: the runtime had stopped");

    // Negative controls — the three ways this could lie.
    // 1. An item that was submitted and rejected wrote files too. It is a
    //    delivery as well, and its label says what happened: rejected every
    //    time, which is neither abandoned nor infrastructure trouble.
    await writeState([{ id: "d1", status: "rejected", attempts: 2 }]);
    const graded = await finish();
    assert.equal(graded?.status, "succeeded");
    assert.equal(graded?.verification, "unverified");
    assert.ok(
      noticeTexts(graded).some((line) => line.includes("d1") && line.includes("2 次") && line.includes("拒绝")),
      `the outcome must name the deliverable and how many times it was rejected: ${JSON.stringify(graded?.qualityNotices)}`,
    );
    assert.equal(noticeTexts(graded).some((line) => line.includes("从未提交")), false, "a rejected item must never read as abandoned");
    // With the files gone nothing is delivered, and what remains is a run that
    // stopped. The two controls below need exactly that: a package left on disk
    // would deliver, which is the rule above and proves nothing about them.
    // 2. An item never started is a run that stopped, not a package left
    //    ungraded. The directory must EXIST and be EMPTY: a missing directory
    //    is rejected one line earlier, so using one proves nothing about the
    //    file count this control is aimed at — the first version of this case
    //    stayed green with the count deleted.
    await mkdir(path.join(project.workspaceDir, workspaceLayout.deliverablesDir, "d-empty"), { recursive: true });
    await writeState([{ id: "d-empty", status: "planned", attempts: 0 }]);
    const stopped = await finish({ writes: false });
    assert.equal(stopped?.status, "failed");
    assert.equal(stopped?.errorCode, "runtime_stopped");
    assert.deepEqual(stopped?.artifacts, []);
    // 3. An id from the projection is input, not a name we chose. The traversal
    //    has to lead somewhere real for the guard to be under test: pointed at
    //    a path that does not exist, the read throws and the case passes with
    //    the guard deleted — which is how the first version of this one lied.
    await mkdir(path.join(root, "outside"), { recursive: true });
    await writeFile(path.join(root, "outside", "secret.txt"), "not a deliverable\n", "utf8");
    await writeState([{ id: "../../outside", status: "planned", attempts: 0 }]);
    assert.equal((await finish({ writes: false }))?.errorCode, "runtime_stopped", "a traversing id must not be read at all");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a receipt naming a file that no longer matches its digest still ships the file, marked unverified", async () => {
  // The receipt's value is the label it puts on what ships: it proves the
  // fetched artifacts are the graded artifacts, and says so when they are not.
  // A file edited after grading is not the graded file — it is still the file
  // the run produced, and with the runtime gone nothing can grade it now. It
  // used to be refused (`failed / specialist_receipt_digest_mismatch`,
  // `artifacts: []`), which put 「暂无交付物」 over a report on disk
  // (2026-10-04). It ships as it is, and the run says which file moved.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-digest-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    const deliverableDir = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(deliverableDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await writeFile(path.join(deliverableDir, "clinical-evidence-report.md"), "# edited after grading\n", "utf8");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_x",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [
          { path: "deliverables/d1/clinical-evidence-report.md", sha256: "0".repeat(64), bytes: 1 },
          { path: "deliverables/d1/revision-notes.md", sha256: "1".repeat(64), bytes: 1 },
        ],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 1,
        notices: [],
      }],
    }, null, 2), "utf8");

    const binding = { sessionId: "ses_digest", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    /** A store whose container is alive for the run's first read and gone after it. */
    const goneAfterStart = () => {
      let alive = true;
      const store = new AgentRunStore({ get: async () => binding }, {
        model: "deepseek/deepseek-v4-pro",
        readSessionHistory: async () => {
          if (alive) { alive = false; return []; }
          const error = new Error("gone");
          error.code = "runtime_not_running";
          throw error;
        },
        monitorIntervalMs: 60_000,
      });
      // These cases drive reconcile/close explicitly, once their owned receipt
      // is prepared. Automatic first polls would race relabelReceipt below.
      store.scheduleMonitor = () => {};
      return store;
    };
    const store = goneAfterStart();
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    await store.reconcileSession(project, binding.sessionId).catch(() => {});
    const finished = (await store.list(project)).find((item) => item.id === started.id);
    assert.equal(finished?.status, "succeeded", noticeTexts(finished).join(" | "));
    assert.equal(finished?.errorCode, null);
    assert.equal(finished?.verification, "unverified");
    // The file that is there ships; the one the receipt names that is gone is
    // only said to be gone.
    assert.deepEqual(finished?.artifacts, ["deliverables/d1/clinical-evidence-report.md"]);
    assert.deepEqual(finished?.unverifiedArtifacts, []);
    const notices = noticeTexts(finished);
    assert.ok(notices.some((line) => /clinical-evidence-report\.md with a digest the file no longer matches/.test(line)), notices.join(" | "));
    assert.ok(notices.some((line) => /revision-notes\.md, which is no longer in the workspace/.test(line)), notices.join(" | "));
    assert.ok(notices.some((line) => line.includes("未经核验")));

    // Negative control: when every file the receipt names is gone there is
    // nothing to deliver, and it is called that rather than a digest mismatch.
    await rm(path.join(deliverableDir, "clinical-evidence-report.md"));
    const later = goneAfterStart();
    const second = await later.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, second.id);
    await later.closeProject(project, "failed");
    const gone = (await later.list(project)).find((item) => item.id === second.id);
    assert.equal(gone?.status, "failed");
    assert.equal(gone?.errorCode, "specialist_required_output_missing");
    assert.deepEqual(gone?.artifacts, []);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("with the runtime gone, files moved by an authorized revision ship as they are, said to be a revision not accepted, not as tampering", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-revision-gone-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    const relative = "deliverables/d1/clinical-evidence-report.md";
    const accepted = "# accepted report\n";
    await mkdir(path.join(project.workspaceDir, "deliverables", "d1"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await writeFile(path.join(project.workspaceDir, relative), accepted, "utf8");
    await writeFile(path.join(project.workspaceDir, "delivery-receipt.json"), JSON.stringify({
      formatVersion: 1,
      runId: "run_x",
      bundleVersion: "0.1.0",
      domainVersion: "0.1.0",
      entries: [{
        deliverableId: "d1",
        contractKind: "clinical-evidence-report",
        capability: "clinical-evidence-synthesis",
        files: [{ path: relative, sha256: createHash("sha256").update(accepted).digest("hex"), bytes: Buffer.byteLength(accepted) }],
        acceptedAt: "2026-01-01T00:00:00.000Z",
        attempt: 1,
        notices: [],
      }],
    }, null, 2), "utf8");

    const binding = { sessionId: "ses_revision_gone", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let alive = true;
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => {
        if (alive) { alive = false; return []; }
        const error = new Error("gone");
        error.code = "runtime_not_running";
        throw error;
      },
      monitorIntervalMs: 60_000,
    });
    // Reconciled by hand below, once the revision is in place.
    store.scheduleMonitor = () => {};
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    const lifecycle = { runtimeGeneration: "runtime-generation-1", controlRunRepairing: async () => true, revalidateRuntimeGeneration: async () => "runtime-generation-1" };
    const revision = await snapshotAcceptedPackageForRepairForTest(project, started, "runtime-generation-1");
    assert.equal((await consumeRepairAuthorizationForTest(project, revision.authorizations[0], lifecycle)).authorized, true);
    await writeFile(path.join(project.workspaceDir, relative), "# revised, never accepted\n", "utf8");

    await store.reconcileSession(project, binding.sessionId).catch(() => {});
    const finished = (await store.list(project)).find((item) => item.id === started.id);
    // The revision did not pass, and that is the label on what ships: the
    // revised file, as it is on disk now. The accepted version stays preserved
    // in the control plane (`snapshotAcceptedPackageForRepair`).
    assert.equal(finished?.status, "succeeded", noticeTexts(finished).join(" | "));
    assert.equal(finished?.verification, "unverified");
    assert.deepEqual(finished?.artifacts, [relative]);
    assert.match(String(noticeTexts(finished)[0]), /交付物「d1」按服务端门禁的要求开启了修订/);
    assert.equal(noticeTexts(finished).some((line) => /digest the file no longer matches/.test(line)), false,
      "an authorized revision is not described as tampering");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a required deliverable is found under deliverables/<id>/, not only at the workspace root", async () => {
  // A capability declares bare output names, and the two kernels put them in
  // different places: the OpenCode composition at the workspace root, the DSH
  // composition inside `deliverables/<deliverableId>/`, which §9.5 makes the
  // only directory its validator accepts. A gate that knows only the first
  // reports every DSH package as missing — which is what the first real
  // end-to-end run produced, with eight complete files on disk.
  const { readRequiredFileForTest } = await import("../src/agentRuns.mjs");
  const root = await mkdtemp(path.join(tmpdir(), "os-required-output-"));
  try {
    const project = { workspaceDir: path.join(root, "workspace") };
    await mkdir(path.join(project.workspaceDir, "deliverables", "d1"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, "deliverables", "d1", "clinical-evidence-report.md"), "# nested\n", "utf8");

    const nested = await readRequiredFileForTest(project, "clinical-evidence-report.md");
    assert.ok(nested, "the package written by the DSH composition must be found");
    assert.match(nested.text, /nested/);

    // The root still wins when both exist: a run that wrote the declared path
    // literally is not made ambiguous by a directory that happens to exist.
    await writeFile(path.join(project.workspaceDir, "clinical-evidence-report.md"), "# root\n", "utf8");
    const rooted = await readRequiredFileForTest(project, "clinical-evidence-report.md");
    assert.match(rooted.text, /root/);

    assert.equal(await readRequiredFileForTest(project, "absent.md"), null);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a restarted control plane adopts runs a previous process left running", async () => {
  // Observed live: the startup orphan sweep reaped a finished run's container
  // at 14:18:40, and because nothing re-armed a monitor, the run's last ledger
  // event stayed a progress row from 12:42 — "running" forever, container
  // gone, deliverables on disk.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-adopt-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      metaDir: path.join(root, ".openscience"),
      workspaceDir: path.join(root, "workspace"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "session-adopt-1", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const finished = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => [],
      monitorIntervalMs: 60_000,
      onRunFinished: async () => {},
    });
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);

    // A second store over the same directory is the restarted process. The
    // ledger says running; the container is not there to answer.
    const restarted = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      readSessionHistory: async () => {
        throw Object.assign(new Error("gone"), { status: 409, code: "runtime_not_running" });
      },
      monitorIntervalMs: 60_000,
      onRunFinished: async (finishedProject, run) => {
        finished.push({ runId: run.id, status: run.status, errorCode: run.errorCode });
      },
    });
    const adoption = await restarted.adoptRunningRuns([project]);
    assert.equal(adoption.adopted, 1);
    await awaitBackgroundMonitor(restarted.monitors.get(started.id)?.promise);

    const runs = await restarted.list(project);
    const run = runs.find((item) => item.id === started.id);
    assert.equal(run?.status, "failed", "the durable bridge decided, not a timeout four hours out");
    assert.equal(run?.errorCode, "runtime_stopped");

    // Idempotence and scope: a terminal run is not adopted again.
    const again = await restarted.adoptRunningRuns([project]);
    assert.equal(again.adopted, 0, "a finished run must not get a second monitor");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function withSpecialistRun(fn, maxClinicalRepairAttempts = 0) {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-specialist-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = {
      sessionId: "ses_specialist",
      mode: "specialist",
      agentId: "note-writer",
      agentVersion: "1.0.0",
      runtimeAgent: "evimed-note-writer",
    };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      maxClinicalRepairAttempts,
      repairRetryDelaysMs: [],
      agentRegistry: {
        get: () => ({
          id: "note-writer",
          version: "1.0.0",
          runtimeAgent: "evimed-note-writer",
          skill: "note-writer",
          companionSkills: [],
          outputs: [{ path: "note.md", required: true }],
          completionChecks: ["requiredOutputsExist"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const dispatch = (dispatchId, send = async () => ({ accepted: true })) => store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId,
      effectiveAgentId: "note-writer",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-note-writer",
    }, send);
    const appendHistory = (parts) => {
      history = [...history, {
        info: { id: `msg_spec_${Math.random().toString(16).slice(2, 10)}`, role: "assistant", time: { completed: Date.now() + 10 } },
        parts,
      }];
    };
    await fn({ project, binding, dispatch, appendHistory, store });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/** @param {string} workspaceDir @param {string} digest */
/**
 * Re-label the workspace receipt as `runId`'s own.
 *
 * A receipt is written by the run that owns it and carries that run's id: every
 * control-plane dispatch writes the ledger id into the run index the runtime
 * reads, and the runtime stamps it on the receipt. These fixtures used to write
 * a receipt under a made-up id before the run existed, which only worked while
 * the reader never compared the two — and that is exactly the gap that let one
 * run be credited with another run's accepted package.
 */
async function relabelReceipt(project, runId) {
  const file = path.join(project.workspaceDir, "delivery-receipt.json");
  let receipt;
  try {
    receipt = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return; // no receipt in this fixture: nothing to relabel
  }
  await writeFile(file, JSON.stringify({ ...receipt, runId }, null, 2), "utf8");
}

async function writeReceiptNaming(workspaceDir, digest, runId = "run_live") {
  await writeFile(path.join(workspaceDir, "delivery-receipt.json"), JSON.stringify({
    formatVersion: 1,
    runId,
    bundleVersion: "0.1.0",
    domainVersion: "0.1.0",
    entries: [{
      deliverableId: "d1",
      contractKind: "clinical-evidence-report",
      capability: "clinical-evidence-synthesis",
      files: [{ path: "note.md", sha256: digest, bytes: 1 }],
      acceptedAt: "2026-01-01T00:00:00.000Z",
      attempt: 3,
      notices: [],
    }],
  }, null, 2), "utf8");
}

test("a package edited after its receipt is re-judged, not destroyed", async () => {
  // 2026-08-31: a run submitted, was told by evimed_complete_run what to fix,
  // fixed exactly that in clinical-evidence-report.md, and finished. The files
  // no longer matched the receipt, so the run was recorded failed with zero
  // artifacts — 38 minutes of work discarded over bytes that were, at that
  // moment, gate-clean.
  //
  // Changed is not broken. On this path the server has already run the same
  // domain gate over the bytes on disk, so the honest answer is to amend and
  // say which files moved.
  await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
    const dispatched = await dispatch("turn_amend");
    await writeFile(path.join(project.workspaceDir, "note.md"), "# repaired after the verdict\n", "utf8");
    await writeReceiptNaming(project.workspaceDir, "0".repeat(64), dispatched.id);
    appendHistory([{ type: "text", text: "done" }]);

    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.deepEqual(run.artifacts, ["note.md"], "the bytes the server itself verified are what ships");
    assert.ok(
      noticeTexts(run).some((line) => /回执之后被改动/.test(String(line))),
      "an amended delivery must say so, and name what moved",
    );
  });
});

test("a package edited after its receipt into something that fails is still refused", async () => {
  // The negative control that makes the test above mean anything: amendment is
  // conditional on the current bytes passing. Remove the required output and
  // the same drift must still be refused, with nothing shipped.
  await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
    const dispatched = await dispatch("turn_amend_fail");
    await writeReceiptNaming(project.workspaceDir, "0".repeat(64), dispatched.id);
    appendHistory([{ type: "text", text: "done" }]);

    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "failed");
    assert.deepEqual(run.artifacts, []);
    // Nothing is on disk, and the code says what is missing rather than
    // blaming the receipt: the required file is not there.
    assert.equal(run.errorCode, "specialist_required_output_missing");
    assert.notEqual(run.errorCode, "specialist_receipt_digest_mismatch");
    // With server repair rounds off (the default) the drifted receipt never
    // reaches the repair grant's own refusal — no snapshot, no grant, and no
    // claim that a repair was due and not sent.
    assert.equal(noticeTexts(run).some((line) => /repair/i.test(String(line))), false, noticeTexts(run).join(" | "));
    const meta = await readdir(project.metaDir);
    assert.equal(meta.includes("repair-authorizations") || meta.includes("repair-revisions"), false, meta.join(", "));
  });
});


test("a missing first required file beside the rest of the package is delivered unverified, not failed", async () => {
  // 2026-09-17: a gate verdict never withholds a delivery; `failed` is for a
  // run with nothing on disk. The first-required-output rule still returned
  // `failed` when that one file was absent, whatever else the run had written.
  await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
    store.agentRegistry = {
      get: () => ({
        id: "note-writer", version: "1.0.0", runtimeAgent: "evimed-note-writer", skill: "note-writer", companionSkills: [],
        outputs: [{ path: "summary.md", required: true }, { path: "note.md", required: true }, { path: "revision-notes.md", required: false }],
        completionChecks: ["requiredOutputsExist"],
      }),
    };
    await dispatch("turn_first_missing");
    await mkdir(path.join(project.workspaceDir, "deliverables", "d1"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, "deliverables", "d1", "note.md"), "# the note\n", "utf8");
    appendHistory([{ type: "text", text: "done" }]);

    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.equal(run.verification, "unverified", "a package missing a required file is never a clean success");
    assert.deepEqual(run.artifacts, ["deliverables/d1/note.md"]);
    assert.ok(noticeTexts(run).some((line) => /summary\.md is not in the workspace/.test(String(line))), "the finding names the missing file");
  });

  // Negative controls: notes alone are not a package, and nothing on disk is nothing to deliver.
  for (const written of [["revision-notes.md"], []]) {
    await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
      store.agentRegistry = {
        get: () => ({
          id: "note-writer", version: "1.0.0", runtimeAgent: "evimed-note-writer", skill: "note-writer", companionSkills: [],
          outputs: [{ path: "summary.md", required: true }, { path: "note.md", required: true }, { path: "revision-notes.md", required: false }],
          completionChecks: ["requiredOutputsExist"],
        }),
      };
      await dispatch(`turn_nothing_${written.length}`);
      for (const file of written) await writeFile(path.join(project.workspaceDir, file), "# notes\n", "utf8");
      appendHistory([{ type: "text", text: "done" }]);
      const run = await store.reconcileSession(project, binding.sessionId);
      assert.equal(run.status, "failed", `${JSON.stringify(written)}: ${noticeTexts(run).join(" | ")}`);
      assert.equal(run.errorCode, "specialist_required_output_missing");
    });
  }
});

test("a bound capability's missing output does not fail a run that delivered other deliverables this turn", async () => {
  // A second planned item accepted under its own contract, or any deliverable
  // file the run wrote: what is on disk is delivered, marked, with the missing
  // file named — not a failed run listing the files it did write.
  await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
    await dispatch("turn_other_deliverable");
    const relative = "deliverables/other-item/other.md";
    await mkdir(path.join(project.workspaceDir, "deliverables", "other-item"), { recursive: true });
    await writeFile(path.join(project.workspaceDir, relative), "# another deliverable\n", "utf8");
    appendHistory([
      { type: "tool", tool: "write", state: { status: "completed", input: { filePath: relative } } },
      { type: "text", text: "done" },
    ]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.equal(run.verification, "unverified");
    assert.deepEqual(run.artifacts, [relative]);
    assert.ok(noticeTexts(run).some((line) => /note\.md is not in the workspace/.test(String(line))));
  });
});

test("a terminal row still fits when the ledger is full of other runs' progress", async () => {
  // Production wedge, reproduced. A project reached 7,800 progress rows across
  // 31 runs and stopped 114 bytes under the cap. Progress kept writing, because
  // that call site dropped its own superseded rows first; `finished` could not,
  // because it did not -- so a run that had completed could never record it and
  // its monitor retried once a minute forever. The rule now lives in the single
  // function every append goes through, so the run that has to end can end.
  const maxBytes = 1024 * 1024;
  const events = [{ event: "started", id: "run_live", at: "2026-09-04T00:00:00.000Z" }];
  const size = () => Buffer.byteLength(`${events.map((item) => JSON.stringify(item)).join("\n")}\n`, "utf8");
  // Grown to the cap rather than to a magic count, so the fixture keeps
  // reproducing the wedge when the row shape changes.
  for (let index = 0; size() < maxBytes - 512; index += 1) {
    events.push({
      event: "progress",
      id: `run_other_${index % 30}`,
      at: "2026-09-04T00:00:00.000Z",
      messages: index,
      toolCalls: index,
    });
  }
  const wedged = size();
  assert.ok(
    wedged > maxBytes - 1024 && wedged < maxBytes,
    `the fixture is ${wedged} bytes; it must sit just under the cap to reproduce the wedge`,
  );

  const text = ledgerTextForTest(events, { event: "finished", id: "run_live", status: "succeeded" }, maxBytes);
  const rows = text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

  assert.ok(rows.some((row) => row.event === "finished" && row.id === "run_live"), "the terminal row was refused");
  assert.ok(rows.some((row) => row.event === "started" && row.id === "run_live"), "history was dropped with the gauge");
  const progress = rows.filter((row) => row.event === "progress");
  assert.equal(progress.length, 30, "one progress row per run should survive, and only the latest");
  assert.deepEqual(
    progress.map((row) => row.messages),
    events.filter((item) => item.event === "progress").slice(-30).map((item) => item.messages),
    "the surviving progress row must be the newest, not the first",
  );
});

test("an individual ledger segment that is too large is still refused", () => {
  // Serialization still enforces the per-segment cap. The shared writer
  // rotates history rather than increasing this bound.
  const history = [];
  for (let index = 0; index < 40_000; index += 1) {
    history.push({ event: "started", id: `run_${index}`, at: "2026-09-04T00:00:00.000Z" });
  }
  assert.throws(
    () => ledgerTextForTest(history, { event: "finished", id: "run_0", status: "succeeded" }, 1024 * 1024),
    /agent run ledger exceeds its size limit/i,
  );
});

for (const ending of ["succeeded", "canceled"]) test(`a full history rotates for ${ending}, preserving readers and source erasure`, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-ledger-rotation-"));
  const project = { id: "long-lived", userId: "researcher", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = sessionId => ({ sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
  const completed = [];
  const createStore = () => new AgentRunStore({ get: async (_project, sessionId) => binding(sessionId) }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [],
    onRunFinished: async (_project, run) => completed.push(run.id), ledgerRotationEnabled: true,
  });
  const store = createStore();
  const restarted = createStore();
  const limit = store.maxBytes;
  const fill = async (file, id) => {
    const text = await readFile(file, "utf8");
    const padding = { event: "notice", id, qualityNotices: [], padding: "" };
    padding.padding = "x".repeat(limit - Buffer.byteLength(text + JSON.stringify(padding) + "\n"));
    await writeFile(file, text + JSON.stringify(padding) + "\n");
    assert.equal((await stat(file)).size, limit);
  };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  try {
    assert.deepEqual(await store.removeConversationSource(project, ["ses_missing"]), []);
    const first = (await store.reserveRun(project, binding("ses_end"))).run;
    const second = (await store.reserveRun(project, binding("ses_cancel"))).run;
    const base = path.join(project.metaDir, "runs.jsonl");
    await fill(base, first.id);
    const before = await readFile(base, "utf8");
    const finish = () => ending === "canceled" ? store.cancelRun(project, first.id, { by: "user" })
      : store.finishInternal(project, first.id, { status: "succeeded", artifacts: [] });
    assert.equal((await finish()).status, ending);
    assert.equal(await readFile(base, "utf8"), before, "rotation must preserve the full prefix, including unsettled runs");
    assert.deepEqual((await restarted.activeRuns(project)).map(run => run.id), [second.id]);
    const tail = path.join(project.metaDir, "runs.000001.jsonl");
    await fill(tail, second.id);
    assert.equal((await store.cancelRun(project, second.id, { by: "user" })).status, "canceled");
    const next = (await store.reserveRun(project, binding("ses_end"))).run;
    await store.cancelRun(project, next.id);

    const runs = await restarted.list(project);
    assert.equal(runs.find(run => run.id === first.id).status, ending);
    assert.equal(runs.find(run => run.id === second.id).canceledBy, "user");
    assert.equal((await restarted.conversationRuns(project, "ses_end")).length, 2);
    assert.equal((await restarted.conversationIndex(project)).size, 2);
    assert.equal((await restarted.activitySummary(project)).runCount, 3);
    assert.equal((await restarted.researcherRuns(project)).length, 3);
    assert.deepEqual(await restarted.activeRuns(project), []);
    assert.ok(await restarted.lastSessionId(project));
    assert.deepEqual(new Set(completed), new Set([first.id, second.id, next.id]), "terminal hooks must run after rollover");
    await restarted.recordRunLabels(project, first.id, { title: "A preserved title", titleSource: "user" });
    assert.equal((await store.list(project)).find(run => run.id === first.id).title, "A preserved title");
    await restarted.removeConversationSource(project, ["ses_end"]);
    assert.equal((await store.list(project)).find(run => run.id === first.id).deleted, true);
    assert.equal((await store.list(project)).find(run => run.id === second.id).status, "canceled");
    for (const name of (await readdir(project.metaDir)).filter(name => /^runs(?:\.\d{6})?\.jsonl$/.test(name))) {
      assert.ok((await stat(path.join(project.metaDir, name))).size <= limit, name);
    }
  } finally {
    await Promise.allSettled([store.closeProject(project), restarted.closeProject(project)]);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// Keep separate lock keys over the same files to model independent server processes.
async function rotationFixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-ledger-follow-up-"));
  const project = { id: "rotation", userId: "researcher", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = sessionId => ({ sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
  const stores = [];
  const createStore = (overrides = {}) => {
    const store = new AgentRunStore({ get: async (_project, id) => binding(id) }, {
      model: "deepseek/deepseek-v4-flash", maxBytes: 4096, ledgerRotationEnabled: true,
      readSessionHistory: async () => [], ...options, ...overrides,
    });
    stores.push(store);
    return store;
  };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  t.after(async () => {
    t.mock.restoreAll();
    for (const store of stores) await store.closeProject(project).catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const file = (index = 0) => path.join(project.metaDir, index ? `runs.${String(index).padStart(6, "0")}.jsonl` : "runs.jsonl");
  const fill = async (index, id) => {
    const text = await readFile(file(index), "utf8");
    const padding = { event: "notice", id, qualityNotices: [], padding: "" };
    padding.padding = "x".repeat(4096 - Buffer.byteLength(text + JSON.stringify(padding) + "\n"));
    await writeFile(file(index), text + JSON.stringify(padding) + "\n");
  };
  return { project, binding, createStore, file, fill };
}

test("tombstones replay across rotation without using the live run quota", async t => {
  const receipts = [];
  const { project, binding, createStore, file, fill } = await rotationFixture(t, {
    maxRuns: 2, onLedgerRotation: (_project, receipt) => receipts.push(receipt),
  });
  const store = createStore();
  const archived = await store.createRun(project, binding("archived"));
  await store.finishInternal(project, archived.id, { status: "succeeded", artifacts: [] });
  await store.recordRunLabels(project, archived.id, { archived: true });
  const removed = await store.createRun(project, binding("removed"));
  await store.cancelRun(project, removed.id, { by: "user" });
  await fill(0, removed.id);
  await store.recordRunLabels(project, removed.id, { deleted: true });
  assert.deepEqual(receipts, [{
    sealed: { name: "runs.jsonl", bytes: (await stat(file())).size },
    opened: { name: "runs.000001.jsonl", bytes: (await stat(file(1))).size },
  }]);
  const restarted = createStore();
  assert.equal((await restarted.list(project)).find(run => run.id === removed.id).deleted, true);
  await restarted.createRun(project, binding("replacement"));
  await restarted.recordRunLabels(project, archived.id, { archived: false });
  assert.equal((await restarted.list(project)).find(run => run.id === archived.id).archived, false);
  await assert.rejects(restarted.createRun(project, binding("over-quota")), { code: "agent_run_limit_reached" });
  assert.equal((await restarted.list(project)).length, 3);
});

test("a run's startup receipt id survives replay without changing older ledger rows", async t => {
  const { project, binding, createStore } = await rotationFixture(t);
  const before = await createStore().createRun(project, binding("older"));
  const recorded = await createStore({ runtimeStartupId: () => "startup_probe" }).createRun(project, binding("newer"));
  const replayed = await createStore().list(project);
  assert.equal(replayed.find(run => run.id === recorded.id).runtimeStartupId, "startup_probe");
  assert.equal(Object.hasOwn(replayed.find(run => run.id === before.id), "runtimeStartupId"), false);
});

// Count actual file-body reads and JSONL parsing, independently of cache internals.
function observeLedgerIO(t) {
  const reads = [], parsed = [];
  const open = fsPromises.open, parse = JSON.parse;
  t.mock.method(fsPromises, "open", async (...args) => {
    const handle = await open(...args);
    if (/runs(?:\.\d{6})?\.jsonl$/.test(String(args[0]))) {
      const read = handle.readFile.bind(handle);
      handle.readFile = async (...readArgs) => {
        const text = await read(...readArgs);
        reads.push({ file: path.basename(String(args[0])), bytes: Buffer.byteLength(text) });
        return text;
      };
    }
    return handle;
  });
  t.mock.method(JSON, "parse", (text, ...args) => {
    const value = parse(text, ...args);
    if (value?.event && value?.id) parsed.push(Buffer.byteLength(text) + 1);
    return value;
  });
  return { reads, parsed, reset() { reads.length = 0; parsed.length = 0; } };
}

async function assertLedgerReadersEqual(warm, cold, project, sessionId) {
  assert.equal(warm.ledgerRotationEnabled, true, "the warm control must enable caching");
  const first = await warm.readLedger(project);
  assert.ok(first.prefix, "the equality check needs a segmented prefix");
  assert.equal((await warm.readLedger(project)).prefix, first.prefix, "the warm reader must reuse the cached entry");
  for (const method of ["list", "activeRuns", "conversationIndex", "researcherRuns", "lastSessionId", "activitySummary"]) {
    assert.deepEqual(await warm[method](project), await cold[method](project), method);
  }
  assert.deepEqual(await warm.researcherRuns(project, { includeManaged: true }), await cold.researcherRuns(project, { includeManaged: true }));
  assert.deepEqual(await warm.conversationRuns(project, sessionId), await cold.conversationRuns(project, sessionId));
  assert.equal(warm.runIdForSession(sessionId, await warm.activeRuns(project)), cold.runIdForSession(sessionId, await cold.activeRuns(project)));
}

test("LG3 warm progress and list read and parse only the tail after seven full segments", async t => {
  let messages = 1;
  const { project, binding, createStore, file, fill } = await rotationFixture(t, {
    readSessionHistory: async () => Array.from({ length: messages }, (_, i) => ({ info: { id: `m${i}`, role: "assistant" }, parts: [] })),
  });
  const store = createStore();
  const run = (await store.reserveRun(project, binding("cache-hot"))).run;
  for (let i = 0; i < 7; i++) {
    await fill(i, run.id);
    await writeFile(file(i + 1), JSON.stringify({ event: "notice", id: run.id, qualityNotices: [] }) + "\n");
  }
  const warm = (await store.list(project))[0];
  const io = observeLedgerIO(t);
  await store.list(project);
  assert.deepEqual(io.reads.map(row => row.file), [path.basename(file(7))]);
  assert.equal(io.parsed.reduce((a, b) => a + b, 0), io.reads[0].bytes);
  io.reset(); messages = 2;
  await store.recordProgress(project, warm);
  assert.ok(io.reads.length > 0);
  assert.ok(io.reads.every(row => row.file === path.basename(file(7))), JSON.stringify(io.reads));
  assert.ok(io.parsed.reduce((a, b) => a + b, 0) <= io.reads.reduce((n, row) => n + row.bytes, 0), "tail race validation reads bytes without parsing twice");
  await assertLedgerReadersEqual(store, createStore(), project, "cache-hot");
});

test("LG3 every reader agrees warm and cold across rotations, duplicate terminals and erasure", async t => {
  let messages = 1;
  const { project, binding, createStore, file, fill } = await rotationFixture(t, {
    readSessionHistory: async () => Array.from({ length: messages }, (_, i) => ({ info: { id: `m${i}`, role: "assistant" }, parts: [] })),
  });
  const warm = createStore(), other = createStore();
  const run = (await warm.reserveRun(project, binding("cache-equality"), { question: "Private words", baselineCursor: "baseline" })).run;
  const check = async () => {
    await assertLedgerReadersEqual(warm, createStore(), project, run.sessionId);
    await assertLedgerReadersEqual(warm, createStore({ ledgerRotationEnabled: false }), project, run.sessionId);
  };
  await fill(0, run.id);
  await warm.appendQualityNotices(project, run.id, ["First notice"]);
  await check();
  await fill(1, run.id); messages = 2;
  await warm.recordProgress(project, (await warm.list(project))[0]);
  await check();
  await fill(2, run.id);
  await other.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  assert.deepEqual(await warm.activeRuns(project), [], "another writer's terminal must end the cached active run");
  await check();
  const terminal = JSON.parse((await readFile(file(3), "utf8")).trim());
  await writeFile(file(3), JSON.stringify(terminal) + "\n" + JSON.stringify({ ...terminal, status: "failed" }) + "\n");
  await check();
  await fill(3, run.id);
  await other.appendQualityNotices(project, run.id, ["Second writer"]);
  await check();
  await warm.removeConversationSource(project, [run.sessionId]);
  await check();
  assert.equal((await warm.list(project))[0].question, null);
  assert.equal((await warm.list(project))[0].terminalConflict, true);
});

test("LG3 same-size prefix rewrites, inode replacements and gaps never reuse stale state", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("cache-stat"), { question: "Before" })).run;
  await writeFile(file(1), "");
  await store.list(project);
  const before = await readFile(file(), "utf8"), prior = await stat(file());
  await writeFile(file(), before.replace('"Before"', '"After!"'));
  // Restored mtime cannot hide a rewrite: ctime is part of the signature too.
  await utimes(file(), prior.atime, prior.mtime);
  assert.equal((await store.list(project))[0].question, "After!");
  const replacement = path.join(project.metaDir, "replacement.jsonl");
  await writeFile(replacement, before.replace('"Before"', '"Newest"'));
  await utimes(replacement, prior.atime, prior.mtime);
  await rename(replacement, file());
  assert.equal((await store.list(project))[0].question, "Newest");
  await rename(file(1), file(2));
  await assert.rejects(store.list(project), error => error.code === "agent_runs_corrupt");
  await rename(file(2), file(1));
  await assertLedgerReadersEqual(store, createStore(), project, run.sessionId);
});

test("LG3 a metadata error drops the cache and a rotation during the tail read uses a full read", async t => {
  const { project, binding, createStore, fill } = await rotationFixture(t);
  const store = createStore(), other = createStore();
  const run = (await store.reserveRun(project, binding("cache-race"))).run;
  await fill(0, run.id);
  await store.appendQualityNotices(project, run.id, ["First notice"]);
  await store.list(project);
  const open = fsPromises.open;
  let failStat = true, rotate = false;
  t.mock.method(fsPromises, "open", async (...args) => {
    const handle = await open(...args);
    const originalStat = handle.stat.bind(handle), read = handle.readFile.bind(handle);
    handle.stat = async (...statArgs) => {
      if (failStat && statArgs[0]?.bigint && String(args[0]).endsWith("runs.jsonl")) {
        failStat = false;
        throw Object.assign(new Error("injected metadata error"), { code: "EIO" });
      }
      return originalStat(...statArgs);
    };
    handle.readFile = async (...readArgs) => {
      const text = await read(...readArgs);
      if (rotate && String(args[0]).endsWith("runs.000001.jsonl")) {
        rotate = false;
        await other.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
      }
      return text;
    };
    return handle;
  });
  const io = observeLedgerIO(t);
  await store.list(project);
  assert.equal(failStat, false);
  assert.deepEqual(io.reads.map(row => row.file), ["runs.jsonl", "runs.000001.jsonl"]);
  io.reset();
  await store.list(project);
  assert.ok(io.reads.some(row => row.file === "runs.jsonl"), "metadata failure must discard the old entry");
  await fill(1, run.id);
  rotate = true;
  assert.deepEqual(await store.activeRuns(project), []);
  assert.equal(rotate, false);
  await assertLedgerReadersEqual(store, createStore({ ledgerRotationEnabled: false }), project, run.sessionId);
});

test("LG3 phase diagnostics, correction deduplication and multiple run indexes resume across a prefix", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  const store = createStore();
  const first = (await store.reserveRun(project, binding("cache-human"), { dispatchId: "dispatch-cache", baselineCursor: "baseline" })).run;
  await store.finishInternal(project, first.id, { status: "succeeded", artifacts: [] });
  const current = (await store.reserveRun(project, binding("cache-human"), { nativeTurn: { startSeq: 10, userSeq: 11 } })).run;
  await store.recordSteeredInput(project, current.sessionId, "request-cache", "Use the new input");
  await store.recordCorrection(project, current.id, "request-legacy", "Use the updated table");
  await fill(0, first.id);
  await store.reserveRun(project, binding("cache-automated"), { automated: true });
  const snapshot = await store.list(project);
  assert.equal(snapshot.find(row => row.id === first.id).phaseIllegalTransitions, 1);
  assert.equal(snapshot.find(row => row.id === current.id).corrections, 2);
  assert.equal((await store.recordSteeredInput(project, current.sessionId, "request-cache", "Duplicate")).corrections, 2);
  assert.equal((await store.recordSteeredInput(project, current.sessionId, "request-legacy", "Duplicate")).corrections, 2);
  await assertLedgerReadersEqual(store, createStore({ ledgerRotationEnabled: false }), project, current.sessionId);
  assert.equal(JSON.stringify(await store.list(project)), JSON.stringify(await createStore({ ledgerRotationEnabled: false }).list(project)), "serialized public rows stay byte-identical");
  assert.equal((await store.conversationIndex(project)).get(current.sessionId).length, 2);
  assert.equal((await store.conversationRuns(project, current.sessionId)).find(row => row.id === first.id).baselineCursor, "baseline");
  // The prior raw-event deduplication must survive cache eviction and restart too.
  assert.equal((await createStore().recordSteeredInput(project, current.sessionId, "request-cache", "Duplicate")).corrections, 2);
  assert.ok((await readFile(file(1), "utf8")).includes("cache-automated"));
});

test("LG3 LRU evicts old projects and returned rows cannot mutate the cached prefix", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("cache-lru"))).run;
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: ["report.md"] });
  await writeFile(file(1), "");
  const original = await store.list(project);
  original[0].artifacts.push("caller-only.md");
  assert.deepEqual((await store.list(project))[0].artifacts, ["report.md"]);
  const base = await readFile(file(), "utf8");
  const projectAt = i => ({ ...project, id: `project-${i}`, metaDir: path.join(project.rootDir, `project-${i}`) });
  const add = async i => {
    const next = projectAt(i);
    await mkdir(next.metaDir);
    await writeFile(path.join(next.metaDir, "runs.jsonl"), base);
    await writeFile(path.join(next.metaDir, "runs.000001.jsonl"), "");
    await store.list(next);
  };
  for (let i = 0; i < 7; i++) await add(i);
  await store.list(project); // Touch the original: project-0 is now least recently used.
  await add(7);
  const io = observeLedgerIO(t);
  await store.list(project);
  assert.deepEqual(io.reads.map(row => row.file), ["runs.000001.jsonl"], "a recently used project must survive eviction");
  io.reset();
  await store.list(projectAt(0));
  assert.ok(io.reads.some(row => row.file === "runs.jsonl"), "the least recently used prefix must have been evicted");
  io.reset();
  await store.list(projectAt(0));
  assert.deepEqual(io.reads.map(row => row.file), ["runs.000001.jsonl"]);
  await assertLedgerReadersEqual(store, createStore(), project, run.sessionId);
  await assertLedgerReadersEqual(store, createStore(), projectAt(0), run.sessionId);
});

test("LG3 the byte estimate evicts a large prefix before the project capacity is reached", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t, { maxBytes: 2 * 1024 * 1024 });
  const store = createStore();
  const run = (await store.reserveRun(project, binding("cache-bytes"), { nativeTurn: { startSeq: 10, userSeq: 11 } })).run;
  const base = await readFile(file(), "utf8") + JSON.stringify({ event: "native-workflow", id: run.id,
    evidence: { turnStartSeq: 10, detail: "x".repeat(1536 * 1024) } }) + "\n";
  await writeFile(file(), base);
  await writeFile(file(1), "");
  await store.list(project);
  // Six projects fit the eight-project cap, but their retained estimates exceed 16 MiB.
  for (let i = 0; i < 5; i++) {
    const next = { ...project, id: `large-${i}`, metaDir: path.join(project.rootDir, `large-${i}`) };
    await mkdir(next.metaDir);
    await writeFile(path.join(next.metaDir, "runs.jsonl"), base);
    await writeFile(path.join(next.metaDir, "runs.000001.jsonl"), "");
    await store.list(next);
  }
  const io = observeLedgerIO(t);
  const rows = await store.list(project);
  assert.ok(io.reads.some(row => row.file === "runs.jsonl"), "byte pressure must evict before eight projects");
  assert.deepEqual(rows, await createStore({ ledgerRotationEnabled: false }).list(project));
});

test("LG3 consumed-input attribution and deduplication survive a cached prefix", async t => {
  const { project, binding, createStore, fill } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("cache-input"), { nativeTurn: { startSeq: 10, userSeq: 11 } })).run;
  const text = "Use the supplied measurements";
  const input = { referenceId: `gni_${"a".repeat(64)}`, sourceRequestId: "request-consumed", originalParts: 1,
    originalTextDigest: createHash("sha256").update(JSON.stringify(text)).digest("hex"), inputSeq: 11,
    actor: { kind: "human", id: "researcher", createdAt: "2026-11-12T00:00:00.000Z" } };
  await store.recordLearning(project, run.id, { inputAttribution: { version: 1, namespaceId: "ordinary", policyRef: "test",
    count: 1, throughSeq: 11, digest: "b".repeat(64), inputs: [input], complete: true } });
  assert.equal((await store.recordConsumedInput(project, run.id, input, [{ type: "text", text }])).corrections, 1);
  await fill(0, run.id);
  await store.appendQualityNotices(project, run.id, ["After attribution"]);
  await store.list(project);
  assert.equal((await store.recordConsumedInput(project, run.id, input, [{ type: "text", text }])).corrections, 1);
  await assertLedgerReadersEqual(store, createStore({ ledgerRotationEnabled: false }), project, run.sessionId);
});

test("LG3 rotation disabled or a lone base ledger keeps the uncached read path", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  await store.reserveRun(project, binding("cache-off"));
  const io = observeLedgerIO(t);
  await store.list(project); await store.list(project);
  assert.deepEqual(io.reads.map(row => row.file), ["runs.jsonl", "runs.jsonl"]);
  await writeFile(file(1), "");
  const disabled = createStore({ ledgerRotationEnabled: false });
  await disabled.list(project);
  io.reset();
  await disabled.list(project);
  assert.deepEqual(io.reads.map(row => row.file), ["runs.jsonl", "runs.000001.jsonl"]);
});

test("independent writers retry an exclusive rotation conflict without losing either terminal", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  const left = createStore(), right = createStore();
  const first = (await left.reserveRun(project, binding("left"))).run;
  const second = (await right.reserveRun(project, binding("right"))).run;
  await fill(0, first.id);
  const prefix = await readFile(file(), "utf8");
  let arrivals = 0, conflicts = 0, release;
  const both = new Promise(resolve => { release = resolve; });
  const open = fsPromises.open;
  t.mock.method(fsPromises, "open", async (...args) => {
    let handle;
    try { handle = await open(...args); }
    catch (error) { if (error.code === "EEXIST") conflicts++; throw error; }
    if (String(args[0]).endsWith("/runs.jsonl")) {
      const read = handle.readFile.bind(handle);
      handle.readFile = async (...readArgs) => {
        const text = await read(...readArgs);
        if (arrivals < 2) { if (++arrivals === 2) release(); await both; }
        return text;
      };
    }
    return handle;
  });
  const terminal = (id, status) => ({ event: "finished", id, status, artifacts: [], errorCode: null,
    finishedAt: "2026-11-12T01:00:00.000Z", durationMs: 1000 });
  await Promise.all([
    left.writeLedger(project, terminal(first.id, "succeeded")),
    right.writeLedger({ ...project, id: "independent-process-lock" }, terminal(second.id, "failed")),
  ]);
  assert.equal(conflicts, 1, "one exclusive create must conflict and retry after rereading the tail");
  assert.equal(await readFile(file(), "utf8"), prefix);
  const runs = await left.list(project);
  assert.equal(runs.find(run => run.id === first.id).status, "succeeded");
  assert.equal(runs.find(run => run.id === second.id).status, "failed");
});

for (const ledgerRotationEnabled of [false, true]) for (const segmented of [false, true]) {
  test(`source erasure is byte and write idempotent (rotation=${ledgerRotationEnabled}, segmented=${segmented})`, async t => {
    const { project, binding, createStore, file } = await rotationFixture(t);
    const store = createStore({ ledgerRotationEnabled });
    const run = (await store.reserveRun(project, binding("erase-once"), { question: "Private words" })).run;
    await store.finishInternal(project, run.id, { status: "succeeded", artifacts: ["report.txt"] });
    if (segmented) {
      await writeFile(file(1), JSON.stringify({ event: "notice", id: run.id, qualityNotices: ["Private middle notice"] }) + "\n");
      await writeFile(file(2), JSON.stringify({ event: "notice", id: run.id, qualityNotices: ["Private tail notice"] }) + "\n");
    }
    const files = segmented ? [file(), file(1), file(2)] : [file()];
    await store.removeConversationSource(project, [run.sessionId]);
    const once = await Promise.all(files.map(name => readFile(name, "utf8")));
    assert.doesNotMatch(once.join(""), /Private/);
    const notices = once.join("").trim().split("\n").map(JSON.parse).filter(row => row.deleted === true);
    assert.equal(notices.length, 1);
    assert.deepEqual((await store.list(project))[0].qualityNotices, []);
    let writes = 0;
    const renameFile = fsPromises.rename;
    t.mock.method(fsPromises, "rename", async (...args) => { writes++; return renameFile(...args); });
    await store.removeConversationSource(project, [run.sessionId]);
    assert.deepEqual(await Promise.all(files.map(name => readFile(name, "utf8"))), once);
    assert.equal(writes, 0, "an erased source does not rewrite even unchanged segment bytes");
    assert.equal((await store.list(project))[0].deleted, true);
    assert.deepEqual((await store.list(project))[0].artifacts, ["report.txt"]);
  });
}

for (const ledgerRotationEnabled of [false, true]) for (const tombstoneSegment of [0, 1]) test(`source erasure retains an earlier deletion after a segment rewrite fails (${tombstoneSegment}, rotation=${ledgerRotationEnabled})`, async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore({ ledgerRotationEnabled });
  const run = (await store.reserveRun(project, binding("deleted-session"), { question: "Private words" })).run;
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  const notice = { event: "notice", id: run.id, at: "2026-11-01T00:00:00.000Z", deleted: true, question: "Private notice", qualityNotices: [] };
  const base = await readFile(file(), "utf8");
  await writeFile(file(), base + (tombstoneSegment === 0 ? JSON.stringify(notice) + "\n" : ""));
  await writeFile(file(1), JSON.stringify(tombstoneSegment === 1 ? notice : { ...notice, deleted: false }) + "\n");
  const originals = await Promise.all([file(), file(1)].map(name => readFile(name)));
  await store.removeConversationSource(project, ["deleted-session"]);
  const uninterrupted = await Promise.all([file(), file(1)].map(name => readFile(name)));
  for (const [index, bytes] of originals.entries()) await writeFile(file(index), bytes);
  await store.list(project);
  const renameFile = fsPromises.rename;
  t.mock.method(fsPromises, "rename", async (source, target) => {
    await renameFile(source, target);
    if (target.endsWith("/runs.jsonl")) throw new Error("injected crash after first rewrite");
  });
  await assert.rejects(store.removeConversationSource(project, ["deleted-session"]), /injected crash/);
  assert.equal((await store.list(project)).find(item => item.id === run.id).deleted, true);
  const retained = (await readFile(file(tombstoneSegment), "utf8")).trim().split("\n").map(JSON.parse)
    .find(event => event.id === run.id && event.deleted === true);
  assert.equal(retained.at, notice.at, "the original deletion timestamp survives the interrupted rewrite");
  if (tombstoneSegment === 0) assert.doesNotMatch(await readFile(file(), "utf8"), /Private/);
  t.mock.restoreAll();
  await createStore({ ledgerRotationEnabled }).removeConversationSource(project, ["deleted-session"]);
  const resumed = await Promise.all([file(), file(1)].map(name => readFile(name)));
  assert.deepEqual(resumed, uninterrupted, "retry must rewrite the later segment and converge byte for byte");
  assert.doesNotMatch(Buffer.concat(resumed).toString(), /Private/);
});

test("explicitly disabled rotation still reads continuation segments", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  const store = createStore({ ledgerRotationEnabled: false });
  const run = (await store.reserveRun(project, binding("default-off"))).run;
  await fill(0, run.id);
  await assert.rejects(store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] }), error => error.code === "agent_runs_too_large");
  assert.equal((await store.list(project))[0].status, "running");
  assert.equal((await readdir(project.metaDir)).includes("runs.000001.jsonl"), false);
  await createStore().finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  assert.equal((await store.list(project))[0].status, "succeeded", "readers always fold continuations");
  await fill(1, run.id);
  await assert.rejects(store.reserveRun(project, binding("another")), error => error.code === "agent_runs_too_large");
  assert.equal((await stat(file(1))).size, 4096);
});

test("a conflicting terminal with the same timestamp retains file order and flags the run", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("mixed-version"))).run;
  await fill(0, run.id);
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  const originalPhase = (await store.list(project))[0].phase;
  const terminal = JSON.parse((await readFile(file(1), "utf8")).trim());
  await writeFile(file(1), JSON.stringify(terminal) + "\n" + JSON.stringify({ ...terminal, status: "failed", errorCode: "runtime_error" }) + "\n");
  const folded = (await store.list(project))[0];
  assert.equal(folded.status, "succeeded");
  assert.equal(folded.errorCode, null);
  assert.equal(folded.terminalConflict, true);
  assert.equal(folded.phase, originalPhase);
  assert.deepEqual(await store.activeRuns(project), []);
  await store.reserveRun(project, binding("next"));
});

test("progress rotates a full tail and its terminal can rotate the following tail", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  let at = "2026-11-12T01:00:00.000Z";
  let messages = 1;
  const store = createStore({ now: () => new Date(at), readSessionHistory: async () => Array.from({ length: messages }, (_, i) => ({ info: { id: `m${i}`, role: "assistant" }, parts: [{ type: "text", text: `message ${i}` }] })) });
  const run = (await store.reserveRun(project, binding("progress-rotation"))).run;
  await fill(0, run.id);
  at = "2026-11-12T01:01:00.000Z"; messages = 2;
  await store.recordProgress(project, (await store.list(project))[0]);
  assert.equal((await store.list(project))[0].lastProgressAt, at);
  assert.equal(JSON.parse((await readFile(file(1), "utf8")).trim()).event, "progress");
  await fill(1, run.id);
  at = "2026-11-12T01:02:00.000Z";
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  const folded = (await createStore({ ledgerRotationEnabled: false }).list(project))[0];
  assert.equal(folded.status, "succeeded");
  assert.equal(folded.lastProgressAt, "2026-11-12T01:01:00.000Z");
  assert.equal(JSON.parse((await readFile(file(2), "utf8")).trim()).event, "finished");
});

test("a run spanning three segments restores its newest progress time", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  let at = "2026-11-12T02:00:00.000Z", messages = 1;
  const store = createStore({ now: () => new Date(at), readSessionHistory: async () => Array.from({ length: messages }, (_, i) => ({ info: { id: `m${i}`, role: "assistant" }, parts: [] })) });
  const run = (await store.reserveRun(project, binding("three-segments"))).run;
  await fill(0, run.id);
  await store.recordProgress(project, run);
  assert.equal((await store.list(project))[0].lastProgressAt, at);
  await fill(1, run.id);
  // The next observation is larger than the gauge it supersedes in this full
  // tail, so both observations survive in different segments.
  at = "2026-11-12T02:01:00.000Z"; messages = 10;
  await store.recordProgress(project, (await store.list(project))[0]);
  assert.equal(JSON.parse((await readFile(file(2), "utf8")).trim()).event, "progress");
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  const restored = (await createStore({ ledgerRotationEnabled: false }).list(project))[0];
  assert.equal(restored.lastProgressAt, at);
  assert.equal(restored.observedMessages, 10);
  assert.equal(restored.status, "succeeded");
});

test("rotation commits an adopted cancellation and replacement together and tolerates a prefix without a final newline", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-ledger-batch-"));
  const project = { id: "adopted", userId: "researcher", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = { sessionId: "ses_adopted", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const store = new AgentRunStore({ get: async () => binding }, { model: "deepseek/deepseek-v4-flash", maxBytes: 4096, ledgerRotationEnabled: true });
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  try {
    const adopted = (await store.reserveRun(project, binding, { effectiveRouteReason: "adopted:runtime-ui" })).run;
    const file = path.join(project.metaDir, "runs.jsonl");
    const text = await readFile(file, "utf8");
    const filler = { event: "notice", id: adopted.id, qualityNotices: [], padding: "" };
    filler.padding = "x".repeat(4096 - Buffer.byteLength(text + JSON.stringify(filler)));
    await writeFile(file, text + JSON.stringify(filler));
    const replacement = (await store.reserveRun(project, binding)).run;
    const runs = await store.list(project);
    assert.equal(runs.find(run => run.id === adopted.id).errorCode, "superseded_by_dispatch");
    assert.equal(runs.find(run => run.id === replacement.id).status, "running");
    const tail = await readFile(path.join(project.metaDir, "runs.000001.jsonl"), "utf8");
    assert.deepEqual(tail.trim().split("\n").map(line => JSON.parse(line).event), ["finished", "started"]);
    await store.cancelRun(project, replacement.id);
    await writeFile(path.join(project.metaDir, "runs.000003.jsonl"), "");
    await assert.rejects(store.list(project), error => error.code === "agent_runs_corrupt");
    await rm(path.join(project.metaDir, "runs.000003.jsonl"));
    const link = path.join(project.metaDir, "runs.000002.jsonl");
    await symlink(file, link);
    await assert.rejects(store.list(project), /symlink|symbolic/i);
    await rm(link);
  } finally {
    await store.closeProject(project).catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});


test("an adopted run is marked unchecked and a dispatch may take its session over", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-adopt-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });

    const bindings = new Map();
    const store = new AgentRunStore({
      get: async (_project, sessionId) => bindings.get(sessionId) ?? null,
    }, {
      model: "deepseek/deepseek-v4-pro",
      agentRegistry: { list: async () => [] },
    });

    const adopted = await store.adoptRuntimeSession(project, "ses_from_the_browser");
    assert.equal(adopted.mode, "open-domain");
    assert.equal(adopted.effectiveRouteReason, "adopted:runtime-ui");
    assert.equal(adopted.effectiveRuntimeAgent, null);
    // Nothing to grade against, because no question was supplied to route on.
    // The one machine-readable field that separates ungated work from work that
    // passed has to say so.
    assert.equal(adopted.verification, "unchecked");

    // With a question, the same routing a dispatch gets, and then it is graded
    // like any other run rather than labelled ungradable.
    const routed = await store.adoptRuntimeSession(project, "ses_routed", {
      question: "run a meta-analysis of SGLT2 inhibitors",
      effectiveAgentId: "meta-analysis",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-meta-analysis",
      effectiveRouteReason: "matched:meta-analysis",
    });
    assert.equal(routed.effectiveRuntimeAgent, "evimed-meta-analysis");
    assert.equal(routed.effectiveRouteReason, "adopted:runtime-ui:matched:meta-analysis");
    assert.equal(routed.question, "run a meta-analysis of SGLT2 inhibitors");
    assert.equal(routed.verification, null, "a routed adoption has a contract, so it is not unchecked");

    // Adopting twice is the same run: a burst of announcements must not file
    // the same session repeatedly.
    const again = await store.adoptRuntimeSession(project, "ses_from_the_browser");
    assert.equal(again.id, adopted.id);

    // A session the control plane owns is never adopted, however it is announced.
    bindings.set("ses_dispatched", { sessionId: "ses_dispatched", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
    assert.equal(await store.adoptRuntimeSession(project, "ses_dispatched"), null);

    // And a dispatch on the adopted session takes it over rather than being
    // refused by the placeholder that only exists because nothing else did.
    bindings.set("ses_from_the_browser", { sessionId: "ses_from_the_browser", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
    const claimed = await store.createRun(project, bindings.get("ses_from_the_browser"), { baselineCursor: null });
    assert.notEqual(claimed.id, adopted.id);
    const all = await store.list(project);
    const placeholder = all.find((run) => run.id === adopted.id);
    assert.equal(placeholder.status, "canceled");
    assert.equal(placeholder.errorCode, "superseded_by_dispatch");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
test("delegated evidence comes from kernel-owned child histories named by completed tool receipts", async () => {
  const toolMessage = (childSessionId, ok = true) => ({
    info: { id: `m-${childSessionId}`, role: "assistant", time: { created: 1, completed: 2 } },
    parts: [{
      type: "tool",
      tool: "evimed_delegate",
      state: { status: "completed", output: ok
        ? kernelToolText({ ok: true, data: { deliverableId: "d1", childSessionId } })
        : kernelToolText({ ok: false, code: "delegation_failed", issues: [{ code: "delegation_failed", message: "The child did not start." }] }) },
    }],
  });
  const childEvidence = {
    info: { id: "child-evidence", role: "assistant", time: { created: 3, completed: 4 } },
    parts: [{ type: "tool", tool: "mcp__evimed__open_access_full_text", state: { status: "completed", output: "{}" } }],
  };
  const reads = [];
  const { assistants: messages } = await readDelegatedAssistantMessagesForTest(
    {},
    [toolMessage("child-session-1"), toolMessage("failed-child", false), {
      info: { id: "forged", role: "assistant", time: { created: 1, completed: 2 } },
      parts: [{ type: "text", text: "childSessionId: forged-child" }],
    }],
    async (_project, sessionId) => {
      reads.push(sessionId);
      return sessionId === "child-session-1" ? [childEvidence] : [];
    },
  );

  assert.deepEqual(reads, ["child-session-1"]);
  assert.deepEqual(messages, [childEvidence]);
});

test("a delegated child is read under its parent's address, and one that cannot be read is named", async () => {
  // The kernel refuses a subagent session read at its own id. This reader used
  // to ask at the bare id and swallow the refusal, so the delivery gate built
  // its source-provenance map from the root session alone — and refused a
  // clinical-evidence run for "a path no evidence tool reported preserving"
  // about a file its child had preserved. On 2026-09-16 that failed ten of the
  // twelve runs of a paired evaluation, the first of them in a fresh project.
  const delegation = (childSessionId) => ({
    info: { id: `delegate-${childSessionId}`, role: "assistant", time: { created: 1, completed: 2 } },
    parts: [{
      type: "tool", tool: "evimed_delegate",
      state: { status: "completed", output: kernelToolText({ ok: true, data: { childSessionId } }) },
    }],
  });
  const fetched = {
    info: { id: "child-fetch", role: "assistant", time: { created: 3, completed: 4 } },
    parts: [delegation("grandchild-1").parts[0], { type: "tool", tool: "mcp__evimed__open_access_full_text", state: { status: "completed", output: "{}" } }],
  };
  const reads = [];
  const { assistants, unreadable } = await readDelegatedAssistantMessagesForTest(
    {},
    [delegation("child-1"), delegation("child-gone")],
    async (_project, sessionId, options) => {
      reads.push({ sessionId, parentSessionId: options.parentSessionId });
      if (!options.parentSessionId) throw Object.assign(new Error("subagent Sessions require their durable parent address"), { code: "runtime_session_error" });
      if (sessionId === "child-gone") throw Object.assign(new Error("session is gone"), { code: "runtime_session_not_found" });
      return sessionId === "child-1" ? [fetched] : [];
    },
    "root-session",
  );

  assert.deepEqual(reads, [
    { sessionId: "child-1", parentSessionId: "root-session" },
    { sessionId: "child-gone", parentSessionId: "root-session" },
    { sessionId: "grandchild-1", parentSessionId: "child-1" },
  ], "a nested child is addressed under the child that delegated it, not under the root");
  assert.ok(assistants.includes(fetched), "the child's own preserving tool call reaches the gate");
  assert.deepEqual(unreadable, ["child-gone"], "a child that cannot be read is named, not skipped in silence");
});

test("a finished conversation-window task counts what its children got accepted, on the receipt's evidence", () => {
  // 2026-09-19 live walk: both deliverables of an aspirin task asked in the
  // conversation window were accepted at their first submission, and the task
  // still read 「已交付，但有核验没有通过」 with nothing to show — the children
  // submitted, and a child's submission never reaches the parent's transcript.
  const clinical = { id: "review", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis" };
  const safety = { id: "safety", contractKind: "drug-safety-report", capability: "adr-analysis" };
  const run = {
    sessionId: "root",
    status: "succeeded",
    nativeWorkflow: {
      kernelRunId: "native_1",
      plan: { revision: 1, written: true, items: [clinical, safety], start: 1_000, end: 1_100 },
      submissions: [],
      delegates: ["review", "safety"],
      endTime: 9_000,
    },
  };
  const entry = (item, acceptedAt) => ({ deliverableId: item.id, contractKind: item.contractKind, capability: item.capability, acceptedAt: new Date(acceptedAt).toISOString() });
  const receipt = { runId: "native_1", entries: [entry(clinical, 5_000), entry(safety, 6_000)] };
  assert.deepEqual(scopeNativeReceiptForTest(receipt, run)?.entries.map((item) => item.deliverableId), ["review", "safety"]);

  // Not another run's receipt, not an item this turn did not delegate, not an
  // acceptance after the turn ended.
  assert.equal(scopeNativeReceiptForTest({ ...receipt, runId: "native_0" }, run), null);
  assert.equal(scopeNativeReceiptForTest(receipt, { ...run, nativeWorkflow: { ...run.nativeWorkflow, delegates: [] } }), null);
  assert.deepEqual(scopeNativeReceiptForTest({ runId: "native_1", entries: [entry(clinical, 10_000)] }, run), null);

  // The finished projection reads those items as accepted only on the
  // receipt's word; without it they stay delegated.
  const projection = { sessionId: "root", runId: "native_1", plan: { revision: 1, items: [{ ...clinical, status: "accepted", attempts: 1 }, { ...safety, status: "accepted", attempts: 1 }] } };
  const received = scopeNativeProjectionForTest(projection, run, { receiptAccepted: new Set(["review", "safety"]) });
  assert.deepEqual(received?.plan.items.map((item) => `${item.id}:${item.status}:${item.attempts}`), ["review:accepted:1", "safety:accepted:1"]);
  const unproven = scopeNativeProjectionForTest(projection, run, { receiptAccepted: new Set() });
  assert.deepEqual(unproven?.plan.items.map((item) => item.status), ["delegated", "delegated"]);
});

test("a prior run projection in the same session cannot prove current-run sources", () => {
  const item = { id: "review", contractKind: "clinical-evidence-report", capability: "clinical-evidence-synthesis" };
  const run = {
    sessionId: "same-session",
    nativeWorkflow: {
      kernelRunId: "current-run",
      plan: { revision: 1, written: true, items: [item] },
      submissions: [],
      delegates: ["review"],
    },
  };
  const projection = {
    sessionId: "same-session",
    runId: "prior-run",
    plan: { revision: 1, items: [{ ...item, status: "accepted" }] },
    evidence: { preservedSources: [{ artifactPath: ".evimed-sources/old/fulltext.md", digest: "a".repeat(64) }] },
  };

  assert.equal(scopeNativeProjectionForTest(projection, run), null);
  assert.equal(scopeNativeProjectionForTest({ ...projection, runId: "current-run" }, run)?.runId, "current-run");
});

/* ------------------------------------------------ a correction to a run already going */

// The design question this settles: a researcher who realises part-way through
// that the question was wrong. The obvious move is to let a second dispatch
// through on a session that already has a running run, and it is the wrong one
// — a dispatch creates a run, a run binds a deliverable contract, and one
// session with two runs is one conversation with two verdicts. Every published
// implementation of mid-run steering reaches the same conclusion from the other
// side: a steered message belongs to the response it steers, not to a turn of
// its own, because splitting it off is what lets a later compaction summarise
// away one half of a modified instruction.
//
// So `agent_run_active` stays exactly as it is — the test above at
// "a session may hold one active run" still holds it — and a correction is a
// different operation on the run that is already going.
/** A throwaway project directory, in the shape the run store expects. */
async function withProject(body) {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-correct-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(path.join(project.workspaceDir, ".evimed"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    await body(project);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("a correction belongs to the run it corrects, and is counted on it", async () => {
  await withProject(async (project) => {
    const binding = { sessionId: "ses_correct", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
    });
    const run = await store.start(project, { sessionId: binding.sessionId });
    assert.equal(run.status, "running");
    assert.equal(run.corrections ?? 0, 0);

    const first = await store.recordCorrection(project, run.id, "req_correction_1");
    assert.equal(first.corrections, 1);
    assert.ok(first.kernelRequestIds.includes("req_correction_1"),
      "the request id is on the run before the kernel is told, or nothing can match the reply to it");
    assert.equal((await store.list(project)).length, 1, "a correction must not create a run");

    // A repair's request is recorded through the same event and is not a
    // correction: the gate asking for a fix and a researcher changing their
    // mind are different facts about a run.
    const repaired = await store.recordKernelRequest(project, run.id, "req_repair_1");
    assert.equal(repaired.corrections, 1);
    assert.ok(repaired.kernelRequestIds.includes("req_repair_1"));
  });
});

test("corrections are bounded, and a run that is not running takes none", async () => {
  await withProject(async (project) => {
    const binding = { sessionId: "ses_correct_cap", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 1000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
    });
    const run = await store.start(project, { sessionId: binding.sessionId });

    for (let index = 1; index <= MAX_RUN_CORRECTIONS; index += 1) {
      assert.equal((await store.recordCorrection(project, run.id, `req_c_${index}`)).corrections, index);
    }
    // An unbounded stream of corrections keeps a run alive for as long as
    // somebody keeps typing, which is a budget the dispatch-time limits cannot
    // see.
    await assert.rejects(
      () => store.recordCorrection(project, run.id, "req_c_over"),
      (error) => error?.code === "agent_run_correction_limit",
    );
    await assert.rejects(
      () => store.recordCorrection(project, "run_missing", "req_c_x"),
      (error) => error?.code === "agent_run_not_running",
    );

    // Once the run is over there is nothing left to correct, and saying so by
    // name is what stops a late correction from looking like it landed.
    await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
    await assert.rejects(
      () => store.recordCorrection(project, run.id, "req_c_late"),
      (error) => error?.code === "agent_run_not_running",
    );
  });
});

test("the correction route takes a text and nothing else, and names what it cannot find", async () => {
  await withApp(async ({ base }) => {
    const missing = await fetch(`${base}/api/agent-runs/run_does_not_exist/steer`, {
      method: "POST", headers: projectHeaders("default", true), body: JSON.stringify({ text: "只看随机对照试验" }),
    });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, "agent_run_not_found");

    for (const [label, body] of [
      ["empty text", { text: "   " }],
      // The delivery mode is the control plane's decision, not the client's: a
      // caller that could choose `queue` here would be dispatching a second
      // turn through a route that promises not to.
      ["a chosen mode", { text: "x", mode: "queue" }],
      ["no text at all", {}],
    ]) {
      const response = await fetch(`${base}/api/agent-runs/run_x/steer`, {
        method: "POST", headers: projectHeaders("default", true), body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, label);
    }
  });
});

// Whether the evidence method was in front of the model has three answers: a
// `skill` tool call, a body a delegation injected, or a body the control plane
// mounted and recorded. These assert the gate reads the control plane's own
// record of a mount, and that the method's floor follows the method: a reply
// the method was mounted for is held to it, and one it was not is not.
test("the method's floor is asked of a reply the method was mounted for, and of no other", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-mounted-skill-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_mounted", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "open-domain-answer",
          version: "1.0.0",
          runtimeAgent: "evimed-open-domain-answer",
          skill: "open-domain-answer",
          companionSkills: [],
          outputs: [],
          completionChecks: ["citationsResolvable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const dispatch = (dispatchId) => store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId,
      effectiveAgentId: "open-domain-answer",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-open-domain-answer",
    }, async () => ({ accepted: true }));

    const reply = "内部证据 [1]。\n\n参考文献\n1. https://www.evimed.com/api-evimed/medicine-api/ai-api/search";
    // No mount and no tool call: a general conversation. Nothing is owed to a
    // method the run never had — this is the reply that was delivered 未核验
    // for a persona on 11 of 17 production answer-line runs.
    const first = await dispatch("turn_unmounted");
    history = [{
      info: { id: "msg_unmounted", role: "assistant", time: { completed: Date.now() + 10 } },
      parts: [{ type: "text", text: reply }],
    }];
    const unmounted = await store.reconcileSession(project, binding.sessionId);
    assert.equal(unmounted.status, "succeeded");
    assert.equal(unmounted.verification, null);
    assert.deepEqual(noticeTexts(unmounted), []);
    assert.equal(first.id, unmounted.id);

    // The same reply, with the control plane having mounted the method: the
    // floor is the method's, read from the ledger's own record of the mount.
    const second = await dispatch("turn_mounted");
    await store.recordLearning(project, second.id, { mountedSkills: ["open-domain-answer"] });
    history = [...history, {
      info: { id: "msg_mounted", role: "assistant", time: { completed: Date.now() + 20 } },
      parts: [{ type: "text", text: reply }],
    }];
    const mounted = await store.reconcileSession(project, binding.sessionId);
    assert.equal(mounted.status, "succeeded");
    assert.equal(mounted.errorCode, null);
    assert.equal(mounted.verification, "unverified");
    assert.match(noticeTexts(mounted).join("\n"), /points inside this deployment/);
    assert.deepEqual(mounted.mountedSkills, ["open-domain-answer"]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("another skill being mounted is not the method being mounted", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-mounted-other-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_mounted_other", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "open-domain-answer",
          version: "1.0.0",
          runtimeAgent: "evimed-open-domain-answer",
          skill: "open-domain-answer",
          companionSkills: [],
          outputs: [],
          completionChecks: ["citationsResolvable"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_wrong_mount",
      effectiveAgentId: "open-domain-answer",
      effectiveAgentVersion: "1.0.0",
      effectiveRuntimeAgent: "evimed-open-domain-answer",
    }, async () => ({ accepted: true }));
    // Some other skill was mounted. The record must not be read as "a skill
    // was mounted, therefore this is an evidence answer": the method's floor is
    // asked only where the method itself was.
    await store.recordLearning(project, run.id, { mountedSkills: ["citation-integrity"] });
    history = [{
      info: { id: "msg_wrong_mount", role: "assistant", time: { completed: Date.now() + 10 } },
      parts: [{ type: "text", text: "见此 [1]。\n\n参考文献\n1. https://www.evimed.com/api-evimed/medicine-api/ai-api/search" }],
    }];
    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.verification, null);
    assert.deepEqual(noticeTexts(finished), []);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a run superseded days later records how long it ran, not how long the record sat", async () => {
  // `durationMs` was `now - startedAt` at the moment of supersession. A run the
  // control plane lost track of — restarted, abandoned, left from an earlier
  // day — is superseded by the next dispatch into that session, and the
  // difference to now describes the ledger rather than the work. It feeds the
  // run list and every duration statistic read off it, where a three-day run is
  // not an outlier to explain, it is a wrong number.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-superseded-"));
  try {
    const project = {
      id: "project-1", userId: "user-1", rootDir: root,
      metaDir: path.join(root, ".openscience"), workspaceDir: path.join(root, "workspace"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_stale", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let clock = Date.parse("2026-09-01T00:00:00.000Z");
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      now: () => new Date(clock),
      // Four hours, the production shape: 500ms polls to a 28,800-poll ceiling.
      monitorIntervalMs: 500,
      monitorMaxPolls: 28_800,
      readSessionHistory: async () => [],
      readSessionStatus: async () => "running",
    });
    store.scheduleMonitor = () => {};

    // The superseded path is for an adopted placeholder — the run the control
    // plane creates when the browser application opens a session nobody has
    // claimed. That is exactly the run most likely to be left behind, which is
    // why its duration is the one that goes wrong.
    const first = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_one",
      effectiveRouteReason: "adopted:runtime-ui",
    }, async () => ({ accepted: true }));

    // Five days pass with the control plane none the wiser, then someone asks
    // the same session something else.
    clock += 5 * 24 * 60 * 60 * 1000;
    await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_two" },
      async () => ({ accepted: true }));

    const superseded = (await store.list(project)).find((run) => run.id === first.id);
    assert.equal(superseded?.errorCode, "superseded_by_dispatch");
    // Capped at the monitor's own ceiling: past four hours this run would have
    // been ended, so it cannot have been working longer than that.
    assert.ok(superseded.durationMs <= 500 * 28_800,
      `recorded ${superseded.durationMs}ms, which is longer than the platform would ever let a run go`);
    assert.ok(superseded.durationMs < 24 * 60 * 60 * 1000, "five days of wall clock reached the ledger");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a stale root file does not shadow the package this run wrote into deliverables/", async () => {
  // Reproduces the 2026-09-08 clinical acceptance failure exactly.
  //
  // A 70-minute run produced a complete synthesis at
  // `deliverables/<id>/clinical-evidence-report.md`. A file of the same name,
  // left at the workspace root by a run in July, was found first — because
  // `readRequiredFile` returns the root hit before it looks anywhere else — and
  // the run was failed `specialist_required_output_stale` for a file it had not
  // written, while its own package sat one directory away untouched.
  //
  // The native-turn path already iterated candidates and took the fresh one,
  // with a comment saying "a root file from yesterday must not hide today's
  // nested deliverable". The rule existed; only one of the two paths had it.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-stale-root-"));
  try {
    const project = {
      id: "project-1", userId: "user-1", rootDir: root,
      metaDir: path.join(root, ".openscience"), workspaceDir: path.join(root, "workspace"),
    };
    await mkdir(path.join(project.workspaceDir, "deliverables", "empa-kidney"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });

    // July's leftover, at the root.
    const stale = path.join(project.workspaceDir, "clinical-evidence-report.md");
    await writeFile(stale, "# an old report from a previous run\n", "utf8");
    const july = Date.parse("2026-07-23T16:02:37.000Z");
    await utimes(stale, july / 1000, july / 1000);

    const binding = { sessionId: "ses_stale_root", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis",
          version: "2.11.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          skill: "clinical-evidence-synthesis",
          companionSkills: [],
          outputs: [{ path: "clinical-evidence-report.md", required: true }],
          completionChecks: ["requiredOutputsExist"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, {
      sessionId: binding.sessionId,
      dispatchId: "turn_stale_root",
      effectiveAgentId: "clinical-evidence-synthesis",
      effectiveAgentVersion: "2.11.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));

    // Today's real package, written after the run started.
    const fresh = path.join(project.workspaceDir, "deliverables", "empa-kidney", "clinical-evidence-report.md");
    await writeFile(fresh, "# 恩格列净对成人慢性肾脏病的证据综合\n", "utf8");
    history = [{
      info: { id: "msg_done", role: "assistant", time: { completed: Date.now() + 10 } },
      parts: [{ type: "text", text: "报告已写入。" }],
    }];

    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.id, run.id);
    assert.notEqual(finished.errorCode, "specialist_required_output_stale",
      "a July file at the root failed a run whose own package was written today");
    assert.equal(finished.status, "succeeded");
    assert.deepEqual(finished.artifacts, ["deliverables/empa-kidney/clinical-evidence-report.md"]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("with nothing fresh anywhere, a stale package is still reported stale", async () => {
  // Freshness picks which candidate, never whether one exists. A run that
  // really did write nothing must still get the staleness verdict, or this
  // becomes a way to pass by leaving an old file lying around.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-stale-only-"));
  try {
    const project = {
      id: "project-1", userId: "user-1", rootDir: root,
      metaDir: path.join(root, ".openscience"), workspaceDir: path.join(root, "workspace"),
    };
    await mkdir(path.join(project.workspaceDir, "deliverables", "old"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const july = Date.parse("2026-07-23T16:02:37.000Z") / 1000;
    for (const file of [
      path.join(project.workspaceDir, "clinical-evidence-report.md"),
      path.join(project.workspaceDir, "deliverables", "old", "clinical-evidence-report.md"),
    ]) {
      await writeFile(file, "# old\n", "utf8");
      await utimes(file, july, july);
    }

    const binding = { sessionId: "ses_stale_only", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis", version: "2.11.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          skill: "clinical-evidence-synthesis", companionSkills: [],
          outputs: [{ path: "clinical-evidence-report.md", required: true }],
          completionChecks: ["requiredOutputsExist"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000, monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    await store.dispatch(project, {
      sessionId: binding.sessionId, dispatchId: "turn_stale_only",
      effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "2.11.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));
    history = [{
      info: { id: "msg_done", role: "assistant", time: { completed: Date.now() + 10 } },
      parts: [{ type: "text", text: "done" }],
    }];

    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.equal(finished.errorCode, "specialist_required_output_stale");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a package with one previous-run file among fresh ones is delivered marked, not failed", async () => {
  // 2026-09-29, geo-insight into a project that held the last run's
  // question-map.json: four fresh files and one stale one read `failed`, the
  // ruling of 2026-09-17 says the package that exists is delivered.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-stale-among-fresh-"));
  try {
    const project = {
      id: "project-1", userId: "user-1", rootDir: root,
      metaDir: path.join(root, ".openscience"), workspaceDir: path.join(root, "workspace"),
    };
    await mkdir(path.join(project.workspaceDir, "deliverables", "d"), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const july = Date.parse("2026-07-23T16:02:37.000Z") / 1000;
    const previous = path.join(project.workspaceDir, "deliverables", "d", "second.md");
    await writeFile(previous, "# last run's\n", "utf8");
    await utimes(previous, july, july);

    const binding = { sessionId: "ses_stale_among_fresh", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    let history = [];
    const store = new AgentRunStore({ get: async () => binding }, {
      agentRegistry: {
        get: () => ({
          id: "clinical-evidence-synthesis", version: "2.11.0",
          runtimeAgent: "evimed-clinical-evidence-synthesis",
          skill: "clinical-evidence-synthesis", companionSkills: [],
          outputs: [{ path: "first.md", required: true }, { path: "second.md", required: true }, { path: "third.md", required: true }],
          completionChecks: ["requiredOutputsExist"],
        }),
      },
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000, monitorMaxPolls: 20,
      readSessionHistory: async () => history,
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    await store.dispatch(project, {
      sessionId: binding.sessionId, dispatchId: "turn_stale_among_fresh",
      effectiveAgentId: "clinical-evidence-synthesis", effectiveAgentVersion: "2.11.0",
      effectiveRuntimeAgent: "evimed-clinical-evidence-synthesis",
    }, async () => ({ accepted: true }));
    await writeFile(path.join(project.workspaceDir, "deliverables", "d", "first.md"), "# first\n", "utf8");
    await writeFile(path.join(project.workspaceDir, "deliverables", "d", "third.md"), "# third\n", "utf8");
    history = [{
      info: { id: "msg_done", role: "assistant", time: { completed: Date.now() + 10 } },
      parts: [{ type: "text", text: "done" }],
    }];

    const finished = await store.reconcileSession(project, binding.sessionId);
    assert.notEqual(finished.status, "failed", "the package this run wrote is delivered");
    assert.deepEqual([...finished.artifacts].sort(), ["deliverables/d/first.md", "deliverables/d/third.md"]);
    assert.equal(finished.verification, "unverified");
    assert.ok((finished.qualityNotices ?? []).some((notice) => /predates this run/.test(String(notice.text ?? notice.detail ?? ""))),
      "the reader is told which file is the previous run's");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a dispatch's recalled memories are on the run, as ids and kinds and never as values", async () => {
  // The recall existed only as `memory.md` inside the run's container: a
  // researcher reading an answer could not see what the platform had used about
  // them, and "why did it assume that?" was answerable only by reading a
  // filesystem (2026-09-16 review, M4③).
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-recall-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_recall", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 20,
      readSessionHistory: async () => [],
      readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_recall" },
      async () => ({ accepted: true }));

    await store.recordLearning(project, run.id, {
      recalledMemories: [
        { id: "mem_a", kind: "preference", scope: "user", value: "PRIVATE VALUE" },
        { id: "mem_b", kind: "behavior", scope: "user" },
        { id: "", kind: "preference", scope: "user" },
      ],
    });
    const [stored] = await store.list(project);
    assert.deepEqual(stored.recalledMemories, [
      { id: "mem_a", kind: "preference", scope: "user" },
      { id: "mem_b", kind: "behavior", scope: "user" },
    ], "an id-less row is dropped, and no value is carried");

    // The ledger is a file in the project workspace; a memory's content belongs
    // in the memory store, where deleting it deletes it.
    const text = await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8");
    assert.ok(!text.includes("PRIVATE VALUE"), "a memory's value reached the run ledger");

    // What the run pulled in through the recall tool is added, not swapped
    // in: the 「本次用到的背景」 panel lists both, each once.
    await store.recordLearning(project, run.id, {
      appendRecalledMemories: [
        { id: "mem_b", kind: "behavior", scope: "user" },
        { id: "capsule:fact_1", kind: "workflow", scope: "capsule", value: "PRIVATE FACT" },
      ],
    });
    const [appended] = await store.list(project);
    assert.deepEqual(appended.recalledMemories.map((item) => item.id), ["mem_a", "mem_b", "capsule:fact_1"]);
    assert.ok(!(await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8")).includes("PRIVATE FACT"));
    // A later write that says nothing about memories keeps them.
    await store.recordLearning(project, run.id, { mountedSkills: ["open-domain-answer"] });
    assert.equal((await store.list(project))[0].recalledMemories.length, 3);

    const { recallOperation } = await import('../src/memoryRecallReceipt.mjs');
    const operation = recallOperation({ id: 'lookup', entry: 'mcp.search', items: [{uri:'memory:a', text:'PRIVATE VALUE', source:'memory-file'}] });
    await Promise.all([store.recordLearning(project, run.id, { recallOperations: [operation] }),
      store.recordLearning(project, run.id, { mountedSkills: ['open-domain-answer'] })]);
    await store.recordLearning(project, run.id, { recallOperations: [operation] });
    const folded = (await store.list(project))[0].memoryRecall;
    assert.equal(folded.operations.length, 1);
    assert.equal(folded.references.length, 1);
    assert.equal(folded.state, 'hit');
    assert.ok(!(await readFile(path.join(project.metaDir, 'runs.jsonl'), 'utf8')).includes('PRIVATE VALUE'));

    // A different project's withdrawal takes every older aggregate receipt out of views and raw archive segments.
    store.recallCutoff = async userId => { assert.equal(userId, project.userId); return Date.parse(run.startedAt); };
    assert.equal((await store.list(project))[0].memoryRecall, undefined);
    await store.recordLearning(project, run.id, { recallOperations: [operation] });
    const archived = path.join(project.metaDir, 'runs.jsonl.1');
    await writeFile(archived, await readFile(path.join(project.metaDir, 'runs.jsonl')));
    await store.scrubWithdrawnRecall(project);
    assert.doesNotMatch(await readFile(archived, 'utf8'), /memoryRecall|memory:a/);
    assert.doesNotMatch(await readFile(path.join(project.metaDir, 'runs.jsonl'), 'utf8'), /memoryRecall|memory:a/);
    assert.deepEqual((await store.list(project))[0].recalledMemories, appended.recalledMemories);

    // Receipts for a run that starts after the cutoff remain usable.
    store.recallCutoff = async () => Date.parse(run.startedAt) - 1;
    const fresh = { ...operation, id:'fresh' };
    await store.recordLearning(project, run.id, { recallOperations: [fresh] });
    assert.deepEqual((await store.list(project))[0].memoryRecall.operations.map(op => op.id), ['fresh']);

    // Whose conversation a gateway call is: the running runs, with their session.
    assert.deepEqual(await store.activeRuns(project), [{ id: run.id, sessionId: "ses_recall" }]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a partial transcript says which session is missing and why, on the run itself", async () => {
  // `persistRunTranscript` always returned the gaps; the ledger's receipt
  // normalizer dropped them, so a run said `partial` and nothing else. The
  // reason lived only in a header line inside the project's data volume —
  // diagnosing the kernel refusing a subagent addressed at its own id needed an
  // ssh session, and a paired evaluation excluding a cell as
  // `transcript_partial` could not say which child or why.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-gaps-"));
  try {
    const project = {
      id: "project-1", userId: "user-1", rootDir: root,
      workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_gaps", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000, monitorMaxPolls: 20,
      readSessionHistory: async () => [], readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_gaps" }, async () => ({ accepted: true }));

    const refusal = "runtime_session_error: subagent Sessions require their durable parent address";
    await store.recordLearning(project, run.id, {
      transcript: {
        path: ".openscience/transcripts/run.jsonl", completeness: "partial", bytes: 10,
        sha256: "a".repeat(64), messages: 27,
        missing: [
          { sessionId: "4c80d30a-cc9f-4c69-8fce-ea8239180993", fromSeq: 0, reason: "child_unreadable", detail: refusal },
          { sessionId: "", fromSeq: 0, reason: "child_unreadable" },
          { sessionId: "x", reason: "" },
        ],
      },
    });
    const [stored] = await store.list(project);
    assert.equal(stored.transcript.completeness, "partial");
    assert.deepEqual(stored.transcript.missing, [
      { sessionId: "4c80d30a-cc9f-4c69-8fce-ea8239180993", fromSeq: 0, reason: "child_unreadable", detail: refusal },
    ], "a gap without a session or a reason is dropped; the kernel's own sentence survives");

    // Bounded: the ledger is a file, and a run with a hundred unreadable
    // children must not write a hundred gap rows into it.
    const many = Array.from({ length: 40 }, (_, index) => ({ sessionId: `child-${index}`, fromSeq: 0, reason: "child_unreadable", detail: "x".repeat(900) }));
    await store.recordLearning(project, run.id, {
      transcript: { path: ".openscience/transcripts/run.jsonl", completeness: "partial", bytes: 10, sha256: "b".repeat(64), messages: 1, missing: many },
    });
    const [bounded] = await store.list(project);
    assert.equal(bounded.transcript.missing.length, 16);
    assert.equal(bounded.transcript.missing[0].detail.length, 200);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a running run carries the deliverables it is working through, and a finished one does not", async () => {
  // 2026-09-16 review, P2 #14: the runs page's step list reads these.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-plan-progress-"));
  try {
    const project = {
      id: "project-1", userId: "user-1", rootDir: root,
      workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_plan_progress", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, { model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000, monitorMaxPolls: 1 });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_plan_progress" }, async () => ({ accepted: true }));

    const stateDir = path.join(project.workspaceDir, ".evimed-run", "runs", run.id);
    await mkdir(stateDir, { recursive: true });
    await writeFile(path.join(stateDir, "state.json"), JSON.stringify({
      formatVersion: 1, runId: run.id,
      plan: { revision: 1, items: [
        { id: "d1", title: "证据综述", status: "accepted", attempts: 1 },
        { id: "d2", title: "x".repeat(400), status: "delegated", attempts: 0 },
        { id: "d3", status: "not-a-state" },
      ] },
    }));

    const [withPlan] = await store.withPlanProgress(project, await store.list(project));
    assert.deepEqual(withPlan.planItems.map((item) => [item.id, item.status, item.attempts]), [["d1", "accepted", 1], ["d2", "delegated", 0], ["d3", "planned", 0]]);
    assert.equal(withPlan.planItems[1].title.length, 160, "a title is bounded");
    assert.equal(withPlan.planItems[2].title, "d3", "an untitled deliverable is named by its id");

    await store.finishInternal(project, run.id, { status: "failed", errorCode: "runtime_canceled", artifacts: [] });
    const [finished] = await store.withPlanProgress(project, await store.list(project));
    assert.equal(finished.planItems, undefined, "a finished run's outcome is its artifacts, not a step list");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a harness's dispatch is recorded as automated, and nothing but a boolean says so", async (t) => {
  // The inbox records an automated run's completion without notifying anyone
  // (C1); the ledger is where it learns which runs those are.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-automated-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const project = { id: "project-1", userId: "user-1", rootDir: root, workspaceDir: root, metaDir: path.join(root, ".openscience") };
  await mkdir(project.metaDir, { recursive: true });
  const binding = { sessionId: "ses_auto", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const store = new AgentRunStore({ get: async () => binding }, {
    model: "deepseek/deepseek-flash", monitorIntervalMs: 60_000, monitorMaxPolls: 1,
    readSessionHistory: async () => [], readSessionStatus: async () => "idle",
  });
  store.scheduleMonitor = () => {};
  const run = await store.dispatch(project, { sessionId: "ses_auto", dispatchId: "eval_cell_1", automated: true }, async () => ({ accepted: true }));
  assert.equal(run.automated, true);
  assert.equal((await store.list(project)).find((item) => item.id === run.id).automated, true, "the flag survives a fold of the ledger");
  await assert.rejects(store.dispatch(project, { sessionId: "ses_auto", dispatchId: "eval_cell_2", automated: "yes" }, async () => ({ accepted: true })),
    { code: "invalid_agent_run" });
  await store.closeAll();
  const person = new AgentRunStore({ get: async () => ({ ...binding, sessionId: "ses_person" }) }, {
    model: "deepseek/deepseek-flash", monitorIntervalMs: 60_000, monitorMaxPolls: 1,
    readSessionHistory: async () => [], readSessionStatus: async () => "idle",
  });
  person.scheduleMonitor = () => {};
  const typed = await person.dispatch(project, { sessionId: "ses_person", dispatchId: "typed_1" }, async () => ({ accepted: true }));
  assert.equal(Object.hasOwn(typed, "automated"), false, "a person's run carries no flag at all");
  await person.closeAll();
});

test("a run that ends without a verdict recovers only the files it wrote, not an earlier run's", async () => {
  // Cancelled on 2026-09-19 two minutes in, a metformin run listed 34 files an
  // aspirin run had written two days before in the same workspace as its own
  // 「未核验」 delivery, and counted their 284 claims as its claim summary.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-recovered-"));
  try {
    const project = {
      id: "project-1",
      userId: "user-1",
      rootDir: root,
      workspaceDir: path.join(root, "workspace"),
      metaDir: path.join(root, ".openscience"),
    };
    await mkdir(project.metaDir, { recursive: true });
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    const earlier = path.join(project.workspaceDir, workspaceLayout.deliverablesDir, "adr-analysis");
    await mkdir(earlier, { recursive: true });
    await writeFile(path.join(earlier, "safety-report.md"), "# an earlier run's report\n", "utf8");
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
    await utimes(path.join(earlier, "safety-report.md"), twoDaysAgo, twoDaysAgo);
    await writeFile(
      path.join(project.workspaceDir, workspaceLayout.runStateFile),
      JSON.stringify({ formatVersion: 1, plan: { revision: 1, items: [{ id: "d1", status: "planned", attempts: 0 }] }, degraded: [] }),
      "utf8",
    );
    const binding = { sessionId: "ses_r", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-flash",
      readSessionHistory: async () => [],
      monitorIntervalMs: 60_000,
    });
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    const mine = path.join(project.workspaceDir, workspaceLayout.deliverablesDir, "d1");
    await mkdir(mine, { recursive: true });
    await writeFile(path.join(mine, "clinical-evidence-report.md"), "# this run's report\n", "utf8");
    await store.closeProject(project, "failed");
    const finished = (await store.list(project)).find((item) => item.id === started.id);
    // What this run wrote ships, marked; what an earlier run wrote is not
    // claimed — by either list.
    assert.equal(finished?.status, "succeeded", noticeTexts(finished).join(" | "));
    assert.equal(finished?.verification, "unverified");
    assert.deepEqual(finished?.artifacts, ["deliverables/d1/clinical-evidence-report.md"],
      "what this run wrote is said; what an earlier run wrote is not claimed");
    assert.deepEqual(finished?.unverifiedArtifacts, []);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a plain answer typed into the kernel's page counts the persona its session was given", async () => {
  // No plan, so nothing for the native-projection scope to admit; the answer
  // persona was still injected into the session and the run's index says so.
  // Every such answer was delivered 未核验 until 2026-09-19.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-persona-"));
  try {
    const project = { id: "project-1", userId: "user-1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    const writeIndex = (sessionId) => writeFile(
      path.join(project.workspaceDir, workspaceLayout.runStateFile),
      JSON.stringify({ formatVersion: 1, runId: "native_1", sessionId, injectedSkills: ["open-domain-answer"], plan: { revision: 0, items: [] }, degraded: [] }),
      "utf8",
    );
    const run = { id: "run_plain", sessionId: "ses_plain", status: "succeeded", nativeTurn: { startSeq: 1, userSeq: 2 } };
    await writeIndex("ses_plain");
    assert.ok((await loadedOrInjectedSkillsForTest(project, [], run)).has("open-domain-answer"), "the session's own persona counts");
    await writeIndex("ses_other");
    assert.equal((await loadedOrInjectedSkillsForTest(project, [], run)).has("open-domain-answer"), false, "another session's record does not");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("only a dispatch a person is waiting on asks the runtime to wait for a free slot; a worker's dispatch does not", async () => {
  // 2026-10-05: with every runtime slot taken a researcher's dispatch is a place in line. A worker (autopilot,
  // GEO, 虚拟临床研究) defers on its own backoff and must not hold its lease for minutes behind the same wait.
  const root = await mkdtemp(path.join(tmpdir(), "os-run-wait-for-room-"));
  const projectAt = async (id) => {
    const rootDir = path.join(root, id);
    await mkdir(path.join(rootDir, "workspace"), { recursive: true });
    await mkdir(path.join(rootDir, ".openscience"), { recursive: true });
    return { id, userId: "researcher", rootDir, workspaceDir: path.join(rootDir, "workspace"), metaDir: path.join(rootDir, ".openscience") };
  };
  const person = await projectAt("person");
  const worker = await projectAt("worker");
  const binding = { sessionId: "ses_room", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  const reads = [];
  const store = new AgentRunStore({ get: async () => binding }, {
    model: "deepseek/deepseek-v4-flash", monitorIntervalMs: 60_000,
    readSessionHistory: async (_project, _session, options) => { reads.push(options); return []; },
  });
  try {
    await store.dispatch(person, { sessionId: "ses_room", dispatchId: "person-1", question: "q", waitForRoom: true }, async () => ({ accepted: true }));
    await store.dispatch(worker, { sessionId: "ses_room", dispatchId: "worker-1", question: "q" }, async () => ({ accepted: true }));
    // The baseline read is the one that wakes the runtime; the monitor's reads never do.
    const waking = reads.filter((options) => options.wake === true);
    assert.deepEqual(waking.map((options) => options.waitForRoom === true), [true, false]);
    await assert.rejects(store.dispatch(await projectAt("bad"), { sessionId: "ses_room", dispatchId: "bad-1", question: "q", waitForRoom: "yes" }, async () => ({ accepted: true })),
      (error) => error instanceof HttpError && error.status === 400);
  } finally {
    await store.closeProject(person);
    await store.closeProject(worker);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('a notice the run already carries is neither written again nor folded twice', async t => {
  const { runNotice } = await import('../src/runNotices.mjs');
  const { project, store, polls } = await delegatingRunFixture(t, { manual: true, stallPolls: 0 });
  let time = Date.parse('2026-10-27T09:26:00Z');
  store.now = () => new Date(time);
  const started = await store.start(project, { sessionId: 'ses_deleg' });
  await polls.parked();
  const ledger = path.join(project.rootDir, '.openscience', 'runs.jsonl');
  const notice = runNotice('run_input_attribution_incomplete', 'Some native inputs could not be attributed.');
  await store.appendQualityNotices(project, started.id, [notice], { unchecked: true });
  const written = (await readFile(ledger, 'utf8')).split('\n').filter(Boolean).length;
  for (let cycle = 0; cycle < 5; cycle += 1) {
    time += 15_000;
    await store.appendQualityNotices(project, started.id, [notice], { unchecked: true });
  }
  assert.equal((await readFile(ledger, 'utf8')).split('\n').filter(Boolean).length, written, 'five unchanged cycles write nothing');
  // A ledger written before the refusal still folds to one copy.
  const event = { event: 'notice', id: started.id, at: new Date(time).toISOString(), qualityNotices: [notice], verification: 'unchecked' };
  await writeFile(ledger, `${await readFile(ledger, 'utf8')}${JSON.stringify(event)}\n${JSON.stringify(event)}\n`);
  const run = (await store.list(project)).find((item) => item.id === started.id);
  assert.equal(run.qualityNotices.filter((item) => item.code === 'run_input_attribution_incomplete').length, 1);
  store.monitors.get(started.id)?.cancel();
});

test('a stall notice survives workspace-only movement and clears live after authenticated kernel activity', async t => {
  const { runNotice } = await import('../src/runNotices.mjs');
  const { project, store, writeProjection, polls } = await delegatingRunFixture(t, { manual: true, stallPolls: 0 });
  let time = Date.parse('2026-10-09T01:00:00Z');
  store.now = () => new Date(time);
  const states = [];
  store.onRunStateChanged = (_project, run) => states.push(run);
  const started = await store.start(project, { sessionId: 'ses_deleg' });
  await polls.parked();
  time += 1000;
  await store.appendQualityNotices(project, started.id, [runNotice('run_stall_observed', 'No new progress.')]);
  assert.equal((await store.list(project))[0].stalled, true);
  time += 1000;
  await writeProjection({ evidence: { total: 4, byStatus: { ready: 4 } }, budget: {} });
  await polls.step();
  assert.equal((await store.list(project))[0].stalled, true, 'a model-controlled file cannot clear the stall');
  time += 1000;
  store.noteKernelActivity(project, started.id, { sessionId: 'ses_deleg', seq: 42 });
  await polls.step();
  assert.equal((await store.list(project))[0].stalled, false);
  assert.equal(states.at(-1).stalled, false, 'the already connected browser receives the resumed state');
  store.monitors.get(started.id)?.cancel();
});

/* ----------------------------------------- an ordinary conversation's files */

// Course correction 2026-10-12, GA16: a run's files were only those a `write` or `edit` tool call named, so a Word file built
// by a Python script the model started with `bash` (the office skills' way), a file a shell redirect wrote and everything a
// script printed to disk had left no trace in the ledger, and what was recorded was classed as the run's scratch. An ordinary
// conversation's files are what is new or changed in the workspace during the run, whichever tool wrote them.

/** A minimal Word package: the zip directory lists the two parts the format cannot open without. */
function wordPackageBytes(parts = ["[Content_Types].xml", "word/document.xml"]) {
  const encoder = new TextEncoder();
  const u16 = (value) => [value & 0xff, (value >> 8) & 0xff];
  const u32 = (value) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
  const local = [];
  const central = [];
  for (const name of parts) {
    const nameBytes = [...encoder.encode(name)];
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(0), ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(local.length), ...nameBytes);
    local.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(0), ...u16(nameBytes.length), ...u16(0), ...nameBytes);
  }
  return Buffer.from([...local, ...central, ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(parts.length), ...u16(parts.length), ...u32(central.length), ...u32(local.length), ...u16(0)]);
}

/** A `bash` call as the ledger reads it: the command text is never parsed, so what it says is beside the point. */
const bashPart = (command) => ({ type: "tool", tool: "bash", state: { status: "completed", input: { command }, output: "" } });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("finished artifact refresh recovers a presented CSV and preserves the original unverified outcome", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, store }) => {
    const started = await dispatch("refresh-files");
    const current = started?.id ? started : (await store.list(project))[0];
    const files = ["report.md", "matrix.json", "agenda.json", "corrected.csv"];
    await mkdir(path.join(project.workspaceDir, "deliverables", "refresh"), { recursive: true });
    for (const name of files) await writeFile(path.join(project.workspaceDir, "deliverables", "refresh", name), name);
    const finished = await store.finishInternal(project, current.id, { status: "succeeded", verification: "unverified",
      artifacts: files.slice(0, 3).map(name => `deliverables/refresh/${name}`), qualityNotices: ["Original finding"] });
    const transcript = { messages: [
      { seq: 1, role: "tool", time: Date.parse(finished.finishedAt), parts: [{ type: "tool", tool: "present", status: "completed", input: { files: files.map(name => ({ path: `deliverables/refresh/${name}` })) }, output: "Presented" }] },
      { seq: 2, role: "tool", time: Date.parse(finished.finishedAt), parts: [{ type: "tool", tool: "present", status: "completed", input: { files: [{ path: "bad.csv" }] }, output: '{"status":"error"}' }] },
    ] };
    const receipt = await persistRunTranscript({ project, run: finished, sessions: [{ sessionId: binding.sessionId, parentSessionId: null, label: "root", capability: null, transcript, error: null }] });
    await store.recordLearning(project, current.id, { transcript: receipt });
    const before = (await store.list(project))[0];
    await assert.rejects(store.refreshArtifacts(project, current.id, { expectedTranscriptSha256: "0".repeat(64) }), { code: "run_transcript_changed" });
    const refreshed = await store.refreshArtifacts(project, current.id, { expectedTranscriptSha256: receipt.sha256 });
    assert.deepEqual(refreshed.artifacts, files.map(name => `deliverables/refresh/${name}`).sort());
    for (const field of ["status", "finishedAt", "durationMs", "verification", "qualityNotices", "attempts"]) assert.deepEqual(refreshed[field], before[field], field);
    const ledger = await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8");
    const replay = await store.refreshArtifacts(project, current.id, { expectedTranscriptSha256: receipt.sha256 });
    assert.deepEqual(replay.artifacts, refreshed.artifacts);
    assert.equal(await readFile(path.join(project.metaDir, "runs.jsonl"), "utf8"), ledger, "replay appends nothing");
    const transcriptPath = path.join(project.rootDir, receipt.path);
    const original = await readFile(transcriptPath, "utf8");
    await writeFile(transcriptPath, `${original} `);
    await assert.rejects(store.refreshArtifacts(project, current.id, { expectedTranscriptSha256: receipt.sha256 }), { code: "run_transcript_changed" });
    const lines = original.trim().split("\n");
    lines[0] = JSON.stringify({ ...JSON.parse(lines[0]), runId: "foreign-run" });
    const foreign = `${lines.join("\n")}\n`;
    await writeFile(transcriptPath, foreign);
    const foreignSha = createHash("sha256").update(foreign).digest("hex");
    await store.recordLearning(project, current.id, { transcript: { ...receipt, sha256: foreignSha, bytes: Buffer.byteLength(foreign) } });
    await assert.rejects(store.refreshArtifacts(project, current.id, { expectedTranscriptSha256: foreignSha }), { code: "run_transcript_scope_invalid" });
    await writeFile(transcriptPath, original);
    await store.recordLearning(project, current.id, { transcript: receipt });
    await rename(transcriptPath, `${transcriptPath}.saved`);
    await symlink(`${transcriptPath}.saved`, transcriptPath);
    await assert.rejects(store.refreshArtifacts(project, current.id, { expectedTranscriptSha256: receipt.sha256 }), { code: "path_forbidden" });
  });
});

test("a specialist's successful present and newly written deliverables join its partial inventory, including a shell CSV", async () => {
  await withSpecialistRun(async ({ project, binding, dispatch, appendHistory, store }) => {
    await dispatch("specialist-present-union");
    await wait(10);
    const directory = path.join(project.workspaceDir, "deliverables", "d1");
    await mkdir(directory, { recursive: true });
    for (const name of ["note.md", "report.md", "agenda.json", "table.csv"]) await writeFile(path.join(directory, name), name);
    await writeFile(path.join(project.workspaceDir, "failed.csv"), "an existing file a failed call cannot present");
    appendHistory([
      { type: "tool", tool: "write", state: { status: "completed", input: { file_path: "deliverables/d1/note.md" }, output: "ok" } },
      bashPart("python3 tool.py"),
      { type: "tool", tool: "present", state: { status: "completed", input: { files: ["deliverables/d1/report.md", "deliverables/d1/agenda.json", "deliverables/d1/table.csv"] }, output: "Presented" } },
      { type: "tool", tool: "present", state: { status: "completed", input: { files: ["failed.csv"] }, output: '{"ok":false,"code":"failed"}' } },
    ]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.deepEqual(run.artifacts, ["agenda.json", "note.md", "report.md", "table.csv"].map(name => `deliverables/d1/${name}`));
    assert.ok(!run.artifacts.includes("failed.csv"));
    assert.ok(run.presentedFiles.includes("deliverables/d1/table.csv"));
  });
});

test("artifact refresh keeps full existing inventories when a lexically earlier presentation arrives and the ledger stays readable", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, store }) => {
    const started = await dispatch("full-refresh");
    const artifacts = Array.from({ length: 64 }, (_, index) => `z-${String(index).padStart(2, "0")}.md`);
    const presentedFiles = Array.from({ length: 64 }, (_, index) => `zz-presented-${String(index).padStart(2, "0")}.md`);
    for (const file of artifacts) await writeFile(path.join(project.workspaceDir, file), file);
    await writeFile(path.join(project.workspaceDir, "a-new.csv"), "value\n1\n");
    const finished = await store.finishInternal(project, started.id, { status: "succeeded", artifacts, presentedFiles, outputFiles: presentedFiles, verification: "unverified" });
    const transcript = { messages: [{ seq: 1, role: "tool", time: Date.parse(finished.finishedAt), parts: [{ type: "tool", tool: "present", status: "completed",
      input: { files: ["z-00.md", "a-new.csv"] }, output: "Presented" }] }] };
    const receipt = await persistRunTranscript({ project, run: finished, sessions: [{ sessionId: binding.sessionId, parentSessionId: null, label: "root", capability: null, transcript, error: null }] });
    await store.recordLearning(project, started.id, { transcript: receipt });
    const refreshed = await store.refreshArtifacts(project, started.id, { expectedTranscriptSha256: receipt.sha256 });
    assert.deepEqual(refreshed.artifacts, artifacts);
    assert.deepEqual(refreshed.presentedFiles, presentedFiles);
    assert.deepEqual(refreshed.outputFiles, presentedFiles);
    const reread = (await store.list(project)).find(run => run.id === started.id);
    assert.deepEqual(reread.artifacts, artifacts);
    assert.equal(reread.verification, "unverified");
  });
});

test("a Word file a script wrote through bash, and a file a redirect wrote, are the run's files — and its outputs, not its scratch", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_ordinary_files");
    await wait(20);
    const workspace = project.workspaceDir;
    await mkdir(path.join(workspace, "output"), { recursive: true });
    await writeFile(path.join(workspace, "道歉邮件.docx"), wordPackageBytes());
    await writeFile(path.join(workspace, "output", "sales-summary.xlsx"), Buffer.from("not read: this one is a stub"));
    await writeFile(path.join(workspace, "rename.py"), "import sys\nprint(sys.argv)\n");
    appendHistory([
      skillLoadedPart,
      bashPart("python3 make_docx.py  # writes 道歉邮件.docx"),
      bashPart("cat > rename.py <<'PY'\nimport sys\nPY"),
      { type: "text", text: "邮件已写好，见 道歉邮件.docx。" },
    ]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", noticeTexts(run).join(" | "));
    assert.deepEqual(run.artifacts, ["output/sales-summary.xlsx", "rename.py", "道歉邮件.docx"]);

    const described = store.withArtifactKinds(run);
    assert.deepEqual(described.artifactCounts, { deliverable: 3, revisionNotes: 0, work: 0, superseded: 0 });
    // The order a reader looks for them (`compareArtifacts`): documents, workbooks, then the script that may have built them.
    assert.deepEqual(described.outputFiles, ["道歉邮件.docx", "output/sales-summary.xlsx", "rename.py"]);
    // The script is shown to the person who asked for it; a capability's scripts are not.
    assert.equal(described.artifactRoles["rename.py"], "draft");
    assert.equal(described.artifactRoles["output/sales-summary.xlsx"], "data");
    assert.equal(described.artifactRoles["道歉邮件.docx"], "document");
  });
});

test("scratch, dependencies, the data mount, the library and the platform's own files are not a conversation's outputs", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_ordinary_scratch");
    await wait(20);
    const workspace = project.workspaceDir;
    const put = async (relative, text = "x") => {
      await mkdir(path.dirname(path.join(workspace, relative)), { recursive: true });
      await writeFile(path.join(workspace, relative), text);
    };
    await put("summary.md", "# 摘要\n");
    // Ignored, each for its own reason.
    for (const relative of [
      "tmp/step.py", "work/draft-1.md", "scratch/a.txt", "__pycache__/m.cpython-312.pyc", "node_modules/pkg/index.js", "venv/bin/python",
      ".hidden/a.md", ".cache/b", `${workspaceLayout.runStateDir}/state.json`, `${workspaceLayout.briefDir}/research-brief.md`,
      `${workspaceLayout.sourcesDir}/pubmed/1.json`, "data/ukb.csv", "knowledge-base/policy.md", workspaceLayout.receiptFile, workspaceLayout.planFile,
      "deep/a/b/c/d/e/f/g/too-deep.md",
    ]) await put(relative);
    appendHistory([skillLoadedPart, bashPart("python3 run.py"), { type: "text", text: "完成。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded");
    assert.deepEqual(run.artifacts, ["summary.md"]);
  });
});

test("a file the run did not touch is not its output, however visible; one it only edited in place is", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    const workspace = project.workspaceDir;
    await writeFile(path.join(workspace, "contract.docx"), wordPackageBytes());
    await writeFile(path.join(workspace, "earlier-run.xlsx"), "an earlier conversation's");
    const longAgo = new Date(Date.now() - 3_600_000);
    await utimes(path.join(workspace, "contract.docx"), longAgo, longAgo);
    await utimes(path.join(workspace, "earlier-run.xlsx"), longAgo, longAgo);
    await dispatch("turn_ordinary_edit");
    await wait(20);
    // G03 / G07: the person's own file, changed in place.
    await writeFile(path.join(workspace, "contract.docx"), wordPackageBytes());
    appendHistory([skillLoadedPart, bashPart("python3 edit.py"), { type: "text", text: "已把付款期限改为 45 天。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.deepEqual(run.artifacts, ["contract.docx"]);
  });
});

test("a file handed over with present is the run's output whatever its age, and the kernel's own spelling of the call is read", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    const workspace = project.workspaceDir;
    await mkdir(path.join(workspace, "reports"), { recursive: true });
    await writeFile(path.join(workspace, "reports", "q3.pdf"), "%PDF-1.7\n%%EOF\n");
    const longAgo = new Date(Date.now() - 3_600_000);
    await utimes(path.join(workspace, "reports", "q3.pdf"), longAgo, longAgo);
    await dispatch("turn_ordinary_present");
    // A render directory is how the run looked at its own file, not what it was asked for — unless it hands a page over.
    await mkdir(path.join(workspace, "preview"), { recursive: true });
    await writeFile(path.join(workspace, "preview", "page-0001.png"), "png");
    await writeFile(path.join(workspace, "preview", "page-0002.png"), "png");
    appendHistory([
      skillLoadedPart,
      { type: "tool", tool: "present", state: { status: "completed", input: { files: [
        { path: path.join(workspace, "reports", "q3.pdf"), description: "上季度报告" },
        { path: "preview/page-0001.png", description: "封面" },
        { path: "/etc/passwd", description: "outside the workspace is not an output" },
        { path: "reports/missing.pdf" },
      ] }, output: "Presented" } },
      { type: "text", text: "报告在上面。" },
    ]);
    // The control plane reads the kernel's paths against the root the model sees; the harness runs without a container.
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.deepEqual(run.artifacts, ["preview/page-0001.png", "reports/q3.pdf"], "page-0002 was only looked at; page-0001 was handed over");
    // The kernel draws a card for it, so the record says which files it drew, and the run card leaves those alone.
    assert.deepEqual(run.presentedFiles, ["preview/page-0001.png", "reports/q3.pdf"]);
    assert.deepEqual((await store.list(project)).find((item) => item.id === run.id)?.presentedFiles, ["preview/page-0001.png", "reports/q3.pdf"], "it survives the ledger's fold");
  });
});

test("an output that does not open as its format is said once and still delivered", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_ordinary_broken");
    await wait(20);
    await writeFile(path.join(project.workspaceDir, "minutes.docx"), wordPackageBytes(["[Content_Types].xml"]));
    await writeFile(path.join(project.workspaceDir, "notes.json"), "{ this is not json");
    await writeFile(path.join(project.workspaceDir, "fine.md"), "# 好的\n");
    appendHistory([skillLoadedPart, bashPart("python3 make.py"), { type: "text", text: "做好了。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.equal(run.status, "succeeded", "a file that does not open never fails the run");
    assert.deepEqual(run.artifacts, ["fine.md", "minutes.docx", "notes.json"]);
    const unreadable = (run.qualityNotices ?? []).filter((notice) => notice.code === "file_unreadable");
    assert.deepEqual(unreadable.map((notice) => notice.file).sort(), ["minutes.docx", "notes.json"]);
    assert.ok(unreadable.every((notice) => notice.severity === "advice" && notice.check === "file-format"));
    assert.match(unreadable.find((notice) => notice.file === "minutes.docx")?.detail ?? "", /word\/document\.xml/);
  });
});

test("a conversation that wrote nothing has no outputs, and says so by saying nothing", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_ordinary_none");
    appendHistory([skillLoadedPart, { type: "text", text: "二甲双胍主要通过抑制肝糖输出发挥作用。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.deepEqual(run.artifacts, []);
    const described = store.withArtifactKinds(run);
    assert.equal(described.outputFiles, undefined);
    assert.equal(run.presentedFiles, undefined);
  });
});

test("a runtime that stopped after its answer keeps the file the conversation wrote, and a conversation stopped halfway keeps what it had", async () => {
  // GA16 (2026-10-12): the durable path and the stop path never read the transcript for files, and the only workspace read
  // they did was `deliverables/`. A person who asked for a rename script and whose container was reaped a moment after the
  // answer was told the run left nothing; one who stopped a long task saw an empty card over a file on the disk.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-ordinary-stop-"));
  try {
    const project = { id: "project-1", userId: "user-1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_ordinary_stop", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const owing = { id: "note-writer", version: "1.0.0", runtimeAgent: "evimed-note-writer", skill: "note-writer", companionSkills: [],
      outputs: [{ path: "note.md", required: true }], completionChecks: ["requiredOutputsExist"] };
    const makeStore = () => new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro", readSessionHistory: async () => [], monitorIntervalMs: 60_000,
      agentRegistry: { get: (id) => (id === "note-writer" ? owing : undefined) },
    });
    const turn = { type: "turn/start", turn: 1 };
    const answer = { type: "message/assistant", text: "脚本写好了。", reasoning: "", usage: null, interrupted: false };
    const completed = { type: "turn/end", turn: 1, endKind: "completed" };

    /** One run that writes `files` after it started, and ends the way `end` says. */
    const run = async (end, { files = {}, dispatched = null } = {}) => {
      const store = makeStore();
      store.scheduleMonitor = () => {};
      const started = dispatched
        ? await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: `d_${Math.random().toString(16).slice(2, 10)}`, ...dispatched }, async () => ({ accepted: true }))
        : await store.start(project, { sessionId: binding.sessionId });
      await relabelReceipt(project, started.id);
      await new Promise((resolve) => setTimeout(resolve, 25));
      for (const [name, text] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(project.workspaceDir, name)), { recursive: true });
        await writeFile(path.join(project.workspaceDir, name), text);
      }
      await end(store, started);
      const finished = (await store.list(project)).find((item) => item.id === started.id);
      await store.closeAll();
      return { finished, store };
    };
    const runtimeStopsAfterAnswer = async (store, started) => {
      let seq = 1;
      for (const event of [turn, answer, completed]) store.noteRunEvent(project, started.id, { sessionId: binding.sessionId, child: false, replay: false, event: { seq: (seq += 1), ...event } });
      await store.closeProject(project, "failed");
    };

    // The runtime is gone after the answer: the files are the run's, and the answer is still unchecked.
    const gone = await run(runtimeStopsAfterAnswer, { files: { "rename.py": "print(1)\n", "tmp/scratch.py": "x = 1\n" } });
    assert.equal(gone.finished?.status, "succeeded");
    assert.deepEqual(gone.finished?.artifacts, ["rename.py"]);
    assert.deepEqual(gone.finished?.outputFiles, ["rename.py"], "recorded on the run, so the reader does not depend on the registry of the day");
    assert.equal(gone.finished?.verification, "unchecked");

    // Stopped by the person halfway: what it had written stays, as unchecked files, with no 「未经核验」 said about it.
    const stopped = await run(async (store, started) => {
      await store.finishInternal(project, started.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [], canceledBy: "user" });
    }, { files: { "budget.xlsx": "not read", "notes/part-1.md": "# 一\n" } });
    assert.equal(stopped.finished?.status, "canceled");
    assert.deepEqual(stopped.finished?.artifacts, []);
    assert.deepEqual(stopped.finished?.unverifiedArtifacts, ["budget.xlsx", "notes/part-1.md"]);
    assert.deepEqual([...(stopped.finished?.outputFiles ?? [])].sort(), ["budget.xlsx", "notes/part-1.md"]);
    assert.ok(!(stopped.finished?.qualityNotices ?? []).some((notice) => notice.code === "run_unverified_delivery"), "an ordinary file is not a package no gate accepted");
    // …and it is not a work of the project: a run that did not finish delivered nothing.
    const described = stopped.store.withArtifactKinds(stopped.finished);
    assert.deepEqual(described.artifactCounts.deliverable, 2);

    // A run that owes a capability's files keeps its scratch to itself, however it ends.
    const owed = await run(async (store, started) => {
      await store.finishInternal(project, started.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [], canceledBy: "user" });
    }, { files: { "scratch.py": "x = 1\n" }, dispatched: { effectiveAgentId: "note-writer", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-note-writer" } });
    assert.deepEqual(owed.finished?.unverifiedArtifacts, [], "a capability's turn is judged by its contract, and its scratch is not a file of the person's");
    assert.equal(owed.finished?.outputFiles, undefined);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a conversation stopped halfway keeps the job files and loop output it wrote, since nothing shows they are another run's", async () => {
  // REVIEWFIX2 8: the stop path reads no transcript, and the filter that drops another run's job files took a cancelled conversation's own
  // `research-topic-runs/<job>/…` and a loop-written `cv-runs/fold3/x.csv` as foreign.
  const root = await mkdtemp(path.join(tmpdir(), "os-agent-run-stop-jobs-"));
  try {
    const project = { id: "project-1", userId: "user-1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
    await mkdir(path.join(project.workspaceDir, workspaceLayout.runStateDir), { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_stop_jobs", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, { model: "deepseek/deepseek-v4-pro", readSessionHistory: async () => [], monitorIntervalMs: 60_000 });
    store.scheduleMonitor = () => {};
    const started = await store.start(project, { sessionId: binding.sessionId });
    await relabelReceipt(project, started.id);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const files = { "research-topic-runs/topic-20261102010101-a1b2c3d4e5f6/output/request.json": "{}", "cv-runs/fold3/x.csv": "a,b\n1,2\n", "notes.md": "# 一\n" };
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(project.workspaceDir, name)), { recursive: true });
      await writeFile(path.join(project.workspaceDir, name), text);
    }
    await store.finishInternal(project, started.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [], canceledBy: "user" });
    const finished = (await store.list(project)).find((item) => item.id === started.id);
    await store.closeAll();
    assert.deepEqual([...(finished?.unverifiedArtifacts ?? [])].sort(), Object.keys(files).sort());
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("what a run recorded as its outputs is what a reader is shown, whatever the registry says on the day it is read", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, skillLoadedPart, store }) => {
    await dispatch("turn_recorded_outputs");
    await wait(25);
    await writeFile(path.join(project.workspaceDir, "weekly.docx"), wordPackageBytes());
    await writeFile(path.join(project.workspaceDir, "helper.py"), "print(1)\n");
    appendHistory([skillLoadedPart, bashPart("python3 make.py"), { type: "text", text: "周报做好了。" }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.deepEqual(run.outputFiles?.slice().sort(), ["helper.py", "weekly.docx"]);
    // The capability's manifest grows an output list later: the run's own record still decides.
    const later = { get: () => ({ id: "open-domain-answer", outputs: [{ path: "answer.md", required: true }] }) };
    const described = store.withArtifactKinds(run, later);
    assert.equal(described.artifactKinds["weekly.docx"], "deliverable");
    assert.deepEqual(described.outputFiles, ["weekly.docx", "helper.py"]);
    // An older record that never named its outputs is classified as it always was: by the registry.
    const { outputFiles: _recorded, ...old } = run;
    assert.equal(store.withArtifactKinds(old, later).artifactKinds["weekly.docx"], "work");
    assert.equal(store.withArtifactKinds(old).artifactKinds["weekly.docx"], "deliverable", "and as an answer-line run it was ordinary");
  });
});


test("a run's ledger row keeps why each learned method's card was there, from a closed list, and nothing else about a receipt", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-reasons-"));
  try {
    const project = { id: "p", userId: "u", rootDir: root, baseDir: path.join(root, "workspace"), workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    const binding = { sessionId: "ses_reasons", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
    const store = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro", monitorIntervalMs: 60_000, monitorMaxPolls: 20, readSessionHistory: async () => [], readSessionStatus: async () => "idle",
    });
    store.scheduleMonitor = () => {};
    const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "turn_reasons" }, async () => ({ accepted: true }));
    const digest = (letter) => `sha256:${letter.repeat(64)}`;
    await store.recordLearning(project, run.id, { methodsLoaded: [
      { name: "a", digest: digest("a"), reason: "similarity" },
      { name: "b", digest: digest("b"), reason: "explore", secret: "never kept" },
      { name: "c", digest: digest("c"), reason: "because I said so" },
      { name: "d", digest: digest("d") },
    ] });
    const [stored] = await store.list(project);
    assert.deepEqual(stored.methodsLoaded, [
      { name: "a", digest: digest("a"), reason: "similarity" },
      { name: "b", digest: digest("b"), reason: "explore" },
      { name: "c", digest: digest("c") },
      { name: "d", digest: digest("d") },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a steer typed into a running turn keeps its words unless they carry a credential or an identifier by SHAPE: a message that mentions a password column is kept", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-steer-words-"));
  const project = { id: "steer-words", userId: "researcher", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = { sessionId: "ses_steer", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const store = new AgentRunStore({ get: async () => binding }, { model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 60_000 });
  try {
    await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: "steered" }, async () => ({ accepted: true }));
    await store.recordSteeredInput(project, binding.sessionId, "req_a", "把密码列去掉，token 也不要");
    await store.recordSteeredInput(project, binding.sessionId, "req_b", "我的手机号 13800138000，发给我");
    await store.recordSteeredInput(project, binding.sessionId, "req_c", "密码是 hunter2hunter2，登录用");
    const [run] = await store.list(project);
    assert.equal(run.corrections, 3, "every steer is counted, whatever it says");
    assert.deepEqual(run.steers.map((steer) => steer.text), ["把密码列去掉，token 也不要"], "words that are language are kept; a phone number and a secret assigned to a name are shapes, and the count says it happened");
  } finally {
    await store.cancelSession(project, binding.sessionId);
    await store.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('the final continuation guard runs under the same project lock before any reservation or prompt',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'os-continuation-guard-'));const project={id:'guard',userId:'owner',rootDir:root,workspaceDir:path.join(root,'workspace'),metaDir:path.join(root,'.openscience')};
 const session={sessionId:'original',mode:'open-domain',agentId:null,agentVersion:null,runtimeAgent:null};
 await mkdir(project.workspaceDir,{recursive:true});await mkdir(project.metaDir,{recursive:true});
 const store=new AgentRunStore({get:async()=>session},{model:'deepseek/deepseek-v4-flash',readSessionHistory:async()=>[],monitorIntervalMs:60000});
 let sent=0,guarded=0,concurrent=false,pending;
 try{
  await assert.rejects(store.dispatch(project,{sessionId:'original',dispatchId:'continuation',automated:true},async()=>{sent++;return{accepted:true};},{beforeReserve:async({runs})=>{
   guarded++;assert.deepEqual(runs,[]);
   const {withProjectStorageMutation}=await import('../src/security.mjs');pending=withProjectStorageMutation(project,async()=>{concurrent=true;});
   await new Promise(resolve=>setImmediate(resolve));assert.equal(concurrent,false,'a second project mutation remains excluded until the guard finishes');
   throw new HttpError(409,'vcr_completion_observed','The original result was read.');
  }}),{code:'vcr_completion_observed'});
  await pending;assert.equal(concurrent,true);assert.equal(guarded,1);assert.equal(sent,0);assert.deepEqual(await store.list(project),[]);
 }finally{await store.closeProject(project);await rm(root,{ recursive: true, force: true, maxRetries: 5, retryDelay: 50 });}
});

test('a later native human turn that settles after reservation is read from the real ledger before an old completion can send',async()=>{
 const {VcrConversationCompletions}=await import('../src/vcrConversationCompletions.mjs');const root=await mkdtemp(path.join(tmpdir(),'os-late-human-'));
 const project={id:'latehuman',userId:'owner',rootDir:root,workspaceDir:path.join(root,'workspace'),metaDir:path.join(root,'.openscience')};const session={sessionId:'root',mode:'open-domain',agentId:null,agentVersion:null,runtimeAgent:null};
 await mkdir(project.workspaceDir,{recursive:true});await mkdir(project.metaDir,{recursive:true});const now=Date.now();let clock=now-20000,paid=0,notices=0;
 const ledger=new AgentRunStore({get:async()=>session},{model:'deepseek/deepseek-v4-flash',readSessionHistory:async()=>[],monitorIntervalMs:60000,now:()=>new Date(clock)});ledger.scheduleMonitor=()=>{};
 try{
  const original=(await ledger.reserveRun(project,session,{baselineCursor:null})).run;clock=now-10000;await ledger.finishInternal(project,original.id,{status:'succeeded',artifacts:[]});
  const row={id:'completion',job_id:'job',user_id:'owner',project_id:project.id,root_session_id:'root',state:'pending',dispatch_id:'late_human_completion',fingerprint:'a'.repeat(64),attempts:1,created_at:new Date(now).toISOString(),payload:{state:'succeeded',runId:original.id,completedAt:new Date(now-5000).toISOString()}};
  const completion=new VcrConversationCompletions({store:{rows:async()=>row.state==='pending'?[row]:[],query:async(_sql,values)=>{row.state=values[1];}},readRuns:()=>ledger.list(project),readAcknowledgment:async()=>({observed:false}),resolve:async()=>({user:{id:'owner'},project,session}),inbox:async()=>({running:false,queued:0}),notify:async()=>{notices++;},
   dispatch:async(_u,_p,_sid,id,_text,options)=>ledger.dispatch(project,{sessionId:'root',dispatchId:id,automated:true},async()=>{
    clock=now-2000;const human=(await ledger.reserveRun(project,session,{baselineCursor:null,nativeTurn:{startSeq:200,userSeq:201},kernelRequestIds:['req_later_human']})).run;clock=now-1000;await ledger.finishInternal(project,human.id,{status:'succeeded',artifacts:[]});
    try{await options.beforePrompt();}catch(error){error.definitivelyRejected=true;throw error;}paid++;return{accepted:true};
   },{beforeReserve:options.beforeReserve})});
  await completion.deliver();assert.equal(paid,0);assert.equal(notices,1);assert.equal(row.state,'delivered');
  assert.ok((await ledger.list(project)).some(run=>run.nativeTurn?.startSeq===200 && run.status==='succeeded'));
 }finally{await ledger.closeProject(project);await rm(root,{ recursive: true, force: true, maxRetries: 5, retryDelay: 50 });}
});

test('durable stop intent invalidates existing work across restart and leaves a future human request independent',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'os-durable-stop-'));const project={id:'stops',userId:'owner',rootDir:root,workspaceDir:path.join(root,'workspace'),metaDir:path.join(root,'.openscience')};const session={sessionId:'root',mode:'open-domain',agentId:null,agentVersion:null,runtimeAgent:null};
 await mkdir(project.workspaceDir,{recursive:true});await mkdir(project.metaDir,{recursive:true});const create=()=>new AgentRunStore({get:async()=>session},{model:'deepseek/deepseek-v4-flash',readSessionHistory:async()=>[],monitorIntervalMs:60000});const first=create(),restarted=create();
 try{
  const original=(await first.reserveRun(project,session,{baselineCursor:null})).run;await first.finishInternal(project,original.id,{status:'succeeded',artifacts:[]});
  assert.equal(await first.noteStopRequest(project,{sessionId:'root'}),null,'intent does not claim an idle kernel turn canceled');assert.equal(first.stopRequests.size,0);
  assert.equal(await restarted.promptStopRequested(project,'root',original.id),true);
  await restarted.recordLearning(project,original.id,{repairRounds:{content:0,structural:0}});assert.equal(await restarted.promptStopRequested(project,'root',original.id),true,'a learning gauge cannot overwrite intent');
  const human=(await restarted.reserveRun(project,session,{baselineCursor:null,nativeTurn:{startSeq:300,userSeq:301},kernelRequestIds:['req_new_human']})).run;
  assert.equal(await restarted.promptStopRequested(project,'root',human.id),false);assert.equal(await restarted.promptStopRequested(project,'other',original.id),false);
 }finally{await first.closeProject(project);await restarted.closeProject(project);await rm(root,{ recursive: true, force: true, maxRetries: 5, retryDelay: 50 });}
});

test("concurrent deliverables with independent ownership are not attributed to the other run", async () => {
  await withAnswerModeRun(async ({ project, binding, dispatch, appendHistory, store }) => {
    const started = await dispatch("concurrent-artifacts");
    const originalList = store.list.bind(store);
    const peer = { id: "peer-run", sessionId: "other-session", startedAt: started.startedAt, finishedAt: null,
      nativeWorkflow: { plan: { written: true, items: [{ id: "peer" }] }, submissions: [], delegates: [] } };
    store.list = async (projectArg) => [...await originalList(projectArg), peer];
    for (const id of ["own", "peer"]) {
      await mkdir(path.join(project.workspaceDir, "deliverables", id), { recursive: true });
      await writeFile(path.join(project.workspaceDir, "deliverables", id, "report.md"), id);
    }
    appendHistory([bashPart("python3 report.py"), { type: "text", text: "Done." }]);
    const run = await store.reconcileSession(project, binding.sessionId);
    assert.ok(run.artifacts.includes("deliverables/own/report.md"));
    assert.ok(!run.artifacts.includes("deliverables/peer/report.md"));
    assert.ok(run.qualityNotices.some((notice) => notice.code === "run_concurrent_attribution_uncertain"));
  });
});

test("a canceled run retains its own partial files but not a concurrent run's files", async () => {
  await withAnswerModeRun(async ({ project, dispatch, store }) => {
    const started = await dispatch("concurrent-cancel");
    const originalList = store.list.bind(store);
    const peer = { id: "peer-run", sessionId: "other-session", startedAt: started.startedAt, finishedAt: null,
      nativeWorkflow: { plan: { written: true, items: [{ id: "peer" }] }, submissions: [], delegates: [] } };
    store.list = async (projectArg) => [...await originalList(projectArg), peer];
    for (const id of ["own", "peer"]) {
      await mkdir(path.join(project.workspaceDir, "deliverables", id), { recursive: true });
      await writeFile(path.join(project.workspaceDir, "deliverables", id, "partial.md"), id);
    }
    const run = await store.finishInternal(project, started.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [] });
    assert.ok(run.unverifiedArtifacts.includes("deliverables/own/partial.md"));
    assert.ok(!run.unverifiedArtifacts.includes("deliverables/peer/partial.md"));
    assert.ok(run.qualityNotices.some((notice) => notice.code === "run_concurrent_attribution_uncertain"));
  });
});


test("a later plan status does not erase this turn's witnessed plan write", () => {
  const item = { id: "adr", contractKind: "adr-analysis-report", capability: "adr-analysis" };
  const message = (id, action, data, input) => ({ info: { id, role: "assistant", time: { created: 100 } },
    parts: [{ type: "tool", tool: "evimed_plan", state: { status: "completed", completedAt: 120,
      input: { action, ...input }, output: kernelToolText({ ok: true, data }) } }] });
  const history = [message("seq_2", "write", { runId: "native-1", revision: 1, deliverables: [item] }, { deliverables: [item] }),
    message("seq_3", "status", { runId: "native-1", revision: 1, items: [item] }, {})];
  const evidence = nativeWorkflowEvidenceForTest({ nativeTurn: { startSeq: 1 } }, history);
  assert.equal(evidence.plan.written, false, "status remains a read for projection scoping");
  assert.deepEqual(evidence.writtenPlanIds, ["adr"], "the earlier write remains ownership evidence");
});

test("two independently ledgered overlapping runs retain only their own planned folders on cancellation", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-concurrent-run-provenance-"));
  const project = { id: "project-1", userId: "user-1", rootDir: root,
    workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const store = new AgentRunStore({ get: async () => null }, { model: "deepseek/deepseek-v4-flash", monitorIntervalMs: 60_000 });
  store.scheduleMonitor = () => {};
  const binding = (id) => ({ sessionId: id, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null });
  const startedAt = new Date(Date.now() - 1000).toISOString();
  const planHistory = (id, kind, capability, nativeId) => {
    const item = { id, contractKind: kind, capability };
    const part = (action, data, input) => ({ type: "tool", tool: "evimed_plan", state: { status: "completed", completedAt: 120,
      input: { action, ...input }, output: kernelToolText({ ok: true, data }) } });
    return [{ info: { id: "seq_2", role: "assistant", time: { created: 100 } }, parts: [
      part("write", { runId: nativeId, revision: 1, deliverables: [item] }, { deliverables: [item] }),
      part("status", { runId: nativeId, revision: 1, items: [item] }, {}),
    ] }];
  };
  try {
    const a = (await store.reserveRun(project, binding("session-a"), { baselineCursor: null, nativeTurn: { startSeq: 1, userSeq: 2 }, startedAt })).run;
    const b = (await store.reserveRun(project, binding("session-b"), { baselineCursor: null, nativeTurn: { startSeq: 1, userSeq: 2 }, startedAt })).run;
    await store.recordNativeWorkflow(project, a, planHistory("statistics", "statistical-analysis-package", "statistical-analysis", "native-a"));
    await store.recordNativeWorkflow(project, b, planHistory("adr", "adr-analysis-report", "adr-analysis", "native-b"));
    await Promise.all(["statistics", "adr"].map(async (id) => {
      const dir = path.join(project.workspaceDir, "deliverables", id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "report.md"), id);
    }));
    const first = await store.finishInternal(project, a.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [] });
    const second = await store.finishInternal(project, b.id, { status: "canceled", errorCode: "runtime_canceled", artifacts: [] });
    assert.deepEqual(first.unverifiedArtifacts, ["deliverables/statistics/report.md"]);
    assert.deepEqual(second.unverifiedArtifacts, ["deliverables/adr/report.md"]);
    assert.ok(first.qualityNotices.some((notice) => notice.code === "run_concurrent_attribution_uncertain"));
    assert.ok(second.qualityNotices.some((notice) => notice.code === "run_concurrent_attribution_uncertain"));
  } finally {
    await store.closeProject(project);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("LG4 publication stays readable before its atomic commit and recovers abandoned temp files", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("publication"))).run;
  await fill(0, run.id);
  const link = fsPromises.link, renameFile = fsPromises.rename;
  let observed = false;
  for (const [method, original] of [["link", link], ["rename", renameFile]]) {
    t.mock.method(fsPromises, method, async (source, target) => {
      if (path.basename(target) !== "runs.000001.jsonl") return original(source, target);
      if (method === "link") await original(source, target);
      observed = true;
      assert.equal((await store.list(project))[0].status, "running");
      assert.equal((await store.activeRuns(project)).length, 1);
      assert.equal((await stat(file(1))).nlink, 1);
      if (method === "rename") return original(source, target);
    });
  }
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
  assert.equal(observed, true);
  assert.equal((await store.list(project))[0].status, "succeeded");
  await writeFile(file(2), ""); // A crash after the exclusive empty claim.
  const abandoned = path.join(project.metaDir, `.runs.000002.jsonl.123.${Date.now() - 600_000}.tmp_example`);
  await writeFile(abandoned, "partial bytes");
  assert.equal((await createStore().list(project))[0].status, "succeeded");
  await createStore().appendQualityNotices(project, run.id, ["Recovered"]);
  assert.equal((await readdir(project.metaDir)).some(name => name.startsWith(".runs.")), false);
});

test("LG4 earliest terminal wins across segments with both conflicting outcomes retained", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("terminal-conflict"))).run;
  const base = await readFile(file(), "utf8");
  const canceled = { event: "finished", id: run.id, status: "canceled", errorCode: "runtime_stopped",
    finishedAt: "2026-11-12T02:00:00.000Z", durationMs: 2000, artifacts: [], canceledBy: "platform" };
  const succeeded = { ...canceled, status: "succeeded", errorCode: null, finishedAt: "2026-11-12T01:00:00.000Z",
    artifacts: ["report.md"], canceledBy: undefined, deliverables: [{ id: "report", title: "Report", status: "accepted", path: "report.md" }] };
  await writeFile(file(), base + JSON.stringify(canceled) + "\n");
  await writeFile(file(1), JSON.stringify(succeeded) + "\n");
  const row = (await store.list(project))[0];
  assert.equal(row.status, "succeeded");
  assert.equal(row.terminalConflict, true);
  assert.deepEqual(row.terminalOutcomes, [canceled, succeeded].map(({ status, errorCode, finishedAt }) => ({ status, errorCode, finishedAt })));
  assert.deepEqual(row.artifacts, ["report.md"]);
  assert.equal(row.canceledBy, undefined);
  assert.equal(row.deliverables[0].id, "report");
  await writeFile(file(1), [succeeded, canceled, succeeded].map(event => JSON.stringify(event) + "\n").join(""));
  assert.equal((await store.list(project))[0].terminalOutcomes.length, 2, "duplicates of either outcome remain silent");
  await assertLedgerReadersEqual(store, createStore({ ledgerRotationEnabled: false }), project, run.sessionId);
  await writeFile(file(), base + JSON.stringify(succeeded) + "\n");
  await writeFile(file(1), JSON.stringify(succeeded) + "\n");
  const duplicate = (await store.list(project))[0];
  assert.equal(duplicate.terminalConflict, undefined);
  assert.equal(duplicate.ignoredTerminalEvents, undefined);
});

test("LG4 concurrent cold readers share a prefix fold and cache rows are deeply frozen", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("single-flight"))).run;
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: ["report.md"] });
  await writeFile(file(1), "");
  const io = observeLedgerIO(t);
  await Promise.all([store.list(project), store.list(project), store.activeRuns(project)]);
  assert.equal(io.reads.filter(row => row.file === "runs.jsonl").length, 1);
  const prefix = [...store.ledgerPrefixes.values()][0];
  assert.throws(() => prefix.runs.get(run.id).artifacts.push("mutated.md"), TypeError);
  const [left, right] = await Promise.all([store.readLedger(project), store.readLedger(project)]);
  assert.notEqual(left.events, right.events);
  left.events.push({ event: "pending", id: run.id });
  assert.equal(right.events.length, 0, "single-flight callers own their pending event arrays");
  io.reset();
  await store.list(project);
  assert.deepEqual(io.reads.map(row => row.file), ["runs.000001.jsonl"], "equality must exercise a real hit");
});

test("LG4 ctime alone invalidates a same-inode same-size prefix with exact restored mtimeNs", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  await store.reserveRun(project, binding("ctime-only"), { question: "Before" });
  await writeFile(file(1), "");
  // Integer seconds are exactly representable through fs.utimes on both calls.
  const seconds = 1_700_000_000;
  await utimes(file(), seconds, seconds);
  const prior = await stat(file(), { bigint: true });
  await store.list(project);
  const io = observeLedgerIO(t);
  await store.list(project);
  assert.deepEqual(io.reads.map(row => row.file), ["runs.000001.jsonl"]);
  const before = await readFile(file(), "utf8");
  await writeFile(file(), before.replace('"Before"', '"After!"'));
  await utimes(file(), seconds, seconds);
  const after = await stat(file(), { bigint: true });
  for (const key of ["size", "ino", "dev", "mtimeNs"]) assert.equal(after[key], prior[key], key);
  assert.notEqual(after.ctimeNs, prior.ctimeNs);
  io.reset();
  assert.equal((await store.list(project))[0].question, "After!");
  assert.ok(io.reads.some(row => row.file === "runs.jsonl"));
});

test("LG4 one oversized entry is retained and alternating large misses do no extra body work", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t, { maxBytes: 2 * 1024 * 1024 });
  const warm = createStore(), cold = createStore({ ledgerRotationEnabled: false });
  const run = (await warm.reserveRun(project, binding("oversized"), { nativeTurn: { startSeq: 10, userSeq: 11 } })).run;
  const base = await readFile(file(), "utf8");
  const large = JSON.stringify({ event: "native-workflow", id: run.id,
    evidence: { turnStartSeq: 10, detail: "x".repeat(1536 * 1024) } }) + "\n";
  for (let i = 0; i < 3; i++) await writeFile(file(i), (i ? "" : base) + large);
  await writeFile(file(3), "");
  const other = { ...project, id: "other-large", metaDir: path.join(project.rootDir, "other-large") };
  await mkdir(other.metaDir);
  for (let i = 0; i < 4; i++) await writeFile(path.join(other.metaDir, path.basename(file(i))), await readFile(file(i)));
  const io = observeLedgerIO(t);
  let stringifies = 0, clones = 0;
  const stringify = JSON.stringify, clone = globalThis.structuredClone;
  t.mock.method(JSON, "stringify", (...args) => { stringifies++; return stringify(...args); });
  t.mock.method(globalThis, "structuredClone", (...args) => { clones++; return clone(...args); });
  const measure = async (store, target) => {
    io.reset(); stringifies = 0; clones = 0;
    const rows = await store.list(target);
    return { rows, reads: io.reads.length, parses: io.parsed.length, stringifies, clones };
  };
  for (const target of [project, project, other, project, other]) {
    const cached = await measure(warm, target), baseline = await measure(cold, target);
    assert.deepEqual(cached.rows, baseline.rows);
    for (const key of ["reads", "parses", "stringifies", "clones"]) assert.ok(cached[key] <= baseline[key], `${key}: ${cached[key]} > ${baseline[key]}`);
    assert.equal(warm.ledgerPrefixes.size, 1);
    assert.ok(warm.ledgerPrefixBytes > 16 * 1024 * 1024);
    const hit = await measure(warm, target);
    assert.equal(hit.reads, 1, "an oversized project must actually hit on its next call");
    assert.equal(hit.parses, 0);
  }
});

for (const stage of ["claim", "rename", "cleanup"]) test(`LG4 publication failure at ${stage} leaves a readable ledger and recovers on write`, async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding(`failure-${stage}`))).run;
  await fill(0, run.id);
  const open = fsPromises.open, renameFile = fsPromises.rename, remove = fsPromises.rm;
  let failed = false;
  t.mock.method(fsPromises, "open", async (...args) => {
    const handle = await open(...args);
    if (stage === "claim" && String(args[0]).endsWith("/runs.000001.jsonl") && (Number(args[1]) & fsConstants.O_EXCL)) {
      handle.sync = async () => { failed = true; throw new Error("injected claim crash"); };
    }
    return handle;
  });
  t.mock.method(fsPromises, "rename", async (source, target) => {
    if (!failed && stage !== "claim" && path.basename(target) === "runs.000001.jsonl") {
      failed = true;
      if (stage === "cleanup") await renameFile(source, target);
      throw new Error("injected publication crash");
    }
    return renameFile(source, target);
  });
  t.mock.method(fsPromises, "rm", async (target, ...args) => {
    if (String(target).includes(".runs.000001.jsonl.")) throw new Error("injected unlink failure");
    return remove(target, ...args);
  });
  await assert.rejects(store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] }), /injected/);
  assert.equal(failed, true);
  assert.equal((await stat(file(1))).nlink, 1);
  const rows = await createStore().list(project);
  assert.equal(rows.length, 1);
  t.mock.restoreAll();
  await createStore().appendQualityNotices(project, run.id, ["Recovered after crash"]);
  assert.equal((await readdir(project.metaDir)).some(name => name.startsWith(".runs.")), false);
  assert.equal((await createStore().list(project))[0].qualityNotices.length, 1);
});


for (const earlierFirst of [false, true]) for (const laterVerification of [null, "unverified", "unchecked"]) test(`LG6 terminal displacement keeps unchecked admissions and only the winning notices (earlierFirst=${earlierFirst}, laterVerification=${laterVerification})`, async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("displacement"))).run;
  await store.appendQualityNotices(project, run.id, ["Before terminal"]);
  const base = await readFile(file(), "utf8");
  const later = { event: "finished", id: run.id, status: "canceled", errorCode: "runtime_stopped",
    finishedAt: "2026-11-12T02:00:00.000Z", durationMs: 2000, artifacts: [], verification: laterVerification, qualityNotices: ["Displaced finding"] };
  const earlier = { ...later, status: "succeeded", errorCode: null, finishedAt: "2026-11-12T01:00:00.000Z",
    verification: null, qualityNotices: ["Winning finding"] };
  const admission = { event: "notice", id: run.id, at: "2026-11-12T03:00:00.000Z",
    verification: "unchecked", qualityNotices: ["After first terminal"] };
  await writeFile(file(), base + JSON.stringify(earlierFirst ? earlier : later) + "\n");
  await writeFile(file(1), JSON.stringify(admission) + "\n");
  await writeFile(file(2), JSON.stringify(earlierFirst ? later : earlier) + "\n");
  // Warm the prefix, then repeat to cover the cached and uncached folds.
  for (const reader of [store, store, createStore({ ledgerRotationEnabled: false })]) {
    const row = (await reader.list(project))[0];
    assert.equal(row.status, "succeeded");
    assert.equal(row.verification, "unchecked");
    assert.deepEqual(noticeTexts(row), ["Winning finding", "Before terminal", "After first terminal"]);
  }
  store.sourceDeletion = { ledger: { deletedIds: async () => [run.sessionId] } };
  const deleted = (await store.list(project))[0];
  assert.equal(Object.hasOwn(deleted, "terminalOutcomes"), false);
  assert.deepEqual(deleted.qualityNotices, []);
  store.sourceDeletion = null;
  await store.removeConversationSource(project, [run.sessionId]);
  assert.equal(Object.hasOwn((await store.list(project))[0], "terminalOutcomes"), false, "the durable deletion notice also strips the diagnostic");
});

test("LG6 sweeping recovers own or stale temps while preserving a recent foreign writer", async t => {
  const { project, binding, createStore } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("temp-owners"))).run;
  const foreignPid = process.pid + 1;
  const names = [
    `.runs.000001.jsonl.${process.pid}.${Date.now()}.tmp_own`,
    `.runs.000001.jsonl.${foreignPid}.${Date.now() - 600_000}.tmp_stale`,
    `.runs.000001.jsonl.${foreignPid}.${Date.now()}.tmp_live`,
  ];
  for (const name of names) await writeFile(path.join(project.metaDir, name), "partial bytes");
  await store.appendQualityNotices(project, run.id, ["Trigger sweep"]);
  const remaining = await readdir(project.metaDir);
  assert.equal(remaining.includes(names[0]), false);
  assert.equal(remaining.includes(names[1]), false);
  assert.equal(remaining.includes(names[2]), true);
});

test("LG6 test folds freeze nested rows before and after rotation and detach public results", async t => {
  const { project, binding, createStore, file } = await rotationFixture(t);
  const store = createStore();
  const run = (await store.reserveRun(project, binding("frozen"))).run;
  await store.finishInternal(project, run.id, { status: "succeeded", artifacts: ["report.md"] });
  for (const segmented of [false, true]) {
    if (segmented) await writeFile(file(1), JSON.stringify({ event: "notice", id: run.id, qualityNotices: ["Tail finding"] }) + "\n");
    const folded = (await store.readRuns(project)).get(run.id);
    assert.throws(() => folded.artifacts.push("mutated.md"), TypeError);
    assert.throws(() => folded.qualityNotices.push("mutation"), TypeError);
    const visible = (await store.list(project))[0];
    visible.artifacts.push("reader-owned.md");
    assert.deepEqual((await store.list(project))[0].artifacts, ["report.md"]);
  }
});

test("LG6 startup adoption settles a run stranded at the ledger ceiling by rotating", async t => {
  const { project, binding, createStore, file, fill } = await rotationFixture(t);
  const beforeRestart = createStore({ ledgerRotationEnabled: false });
  const run = (await beforeRestart.reserveRun(project, binding("at-ceiling"))).run;
  await fill(0, run.id);
  const full = await readFile(file());
  await assert.rejects(beforeRestart.finishInternal(project, run.id, { status: "failed", errorCode: "runtime_stopped", artifacts: [] }),
    error => error.code === "agent_runs_too_large");
  const completed = [];
  const restarted = createStore({
    readSessionHistory: async () => { throw Object.assign(new Error("gone"), { code: "runtime_not_running" }); },
    onRunFinished: async (_project, finished) => { completed.push(finished.id); },
  });
  assert.deepEqual(await restarted.adoptRunningRuns([project]), { adopted: 1, unreadable: 0 }, "C-24: adoption also says how many projects it could not read");
  await awaitBackgroundMonitor(restarted.monitors.get(run.id)?.promise);
  const settled = (await restarted.list(project))[0];
  assert.equal(settled.status, "failed");
  assert.equal(settled.errorCode, "runtime_stopped");
  assert.deepEqual(completed, [run.id]);
  assert.deepEqual(await readFile(file()), full);
  assert.ok((await stat(file(1))).size > 0);
  assert.deepEqual(await restarted.adoptRunningRuns([project]), { adopted: 0, unreadable: 0 });
});

test("a completed report edit marks each retained copy on the delivered bytes without withholding files", async () => {
  const old = "国家医保乙类身份有公开资料支持";
  const revised = "医保身份尚未核实";
  const prefix = "deliverables/drug/";
  const paths = ["evaluation-summary.json", "evidence-snapshot.json", "evidence-table.csv", "delivery-summary.md"];
  for (const mask of [0, 1, 2, 4, 7, 8, 15]) {
    await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
      await dispatch("turn_revision");
      const value = (bit) => mask & bit ? old : revised;
      const documents = {
        "note.md": revised,
        [paths[0]]: JSON.stringify({ decision: value(1) }),
        [paths[1]]: JSON.stringify({ gaps: [value(2)] }),
        [paths[2]]: `key,claim\r\n"trial,1","${value(4)}"\r\n`,
        [paths[3]]: `# Summary\n- ${value(8)}\n`,
        "revision-notes.md": old,
      };
      await mkdir(path.join(project.workspaceDir, prefix), { recursive: true });
      for (const [name, body] of Object.entries(documents)) await writeFile(path.join(project.workspaceDir, prefix, name), body);
      appendHistory([
        { type: "tool", tool: "edit", state: { status: "completed", input: { file_path: prefix + "note.md", old_string: old, new_string: revised } } },
        { type: "text", text: "All checks passed." },
      ]);
      const result = await store.reconcileSession(project, binding.sessionId);
      assert.equal(result.status, "succeeded");
      for (const name of Object.keys(documents)) assert.ok(result.artifacts.includes(prefix + name), name);
      const expected = paths.filter((_, index) => mask & (1 << index)).map(name => prefix + name).sort();
      const notices = result.qualityNotices.filter(item => item.code === "run_revision_copy");
      assert.deepEqual(notices.map(item => item.file).sort(), expected);
      assert.equal(result.verification, mask ? "unverified" : null);
      assert.equal(result.research.verification, mask ? "unverified" : "clean");
      for (const item of notices) {
        assert.equal(item.severity, "must-fix");
        assert.ok(item.detail.includes(path.basename(item.file)));
        assert.ok(!JSON.stringify(item).includes(old));
      }
    });
  }
});

test("revision evidence is local to a professional package and unreadable checks remain unchecked", async () => {
  const old = "A withdrawn assertion";
  for (const mode of ["foreign", "ordinary", "malformed", "withdrawn", "failed-edit"]) {
    const fixture = mode === "ordinary" ? withAnswerModeRun : withSpecialistRun;
    await fixture(async ({ project, dispatch, appendHistory, binding, store }) => {
      if (mode === "ordinary") store.maxClinicalRepairAttempts = 1;
      await dispatch("revision_scope");
      for (const folder of ["a", "b"]) await mkdir(path.join(project.workspaceDir, "deliverables", folder), { recursive: true });
      const report = "deliverables/a/note.md";
      const summary = `deliverables/${mode === "foreign" ? "b" : "a"}/summary.json`;
      await writeFile(path.join(project.workspaceDir, report), "Revised report");
      await writeFile(path.join(project.workspaceDir, summary), mode === "malformed" ? "{" : JSON.stringify({ decision: old }));
      const record = mode === "withdrawn" ? "\n```removed-claims\n" + JSON.stringify([old]) + "\n```" : "";
      await writeFile(path.join(project.workspaceDir, "deliverables/a/revision-notes.md"), old + record);
      appendHistory([
        { type: "tool", tool: "edit", state: { status: ["failed-edit", "withdrawn"].includes(mode) ? "error" : "completed",
          input: { file_path: report, old_string: old, new_string: "Revised report" } } },
        { type: "text", text: "Done." },
      ]);
      const result = await store.reconcileSession(project, binding.sessionId);
      assert.equal(result.status, "succeeded", mode);
      assert.ok(result.artifacts.includes(summary), mode);
      assert.equal(result.verification, mode === "malformed" ? "unchecked" : mode === "withdrawn" ? "unverified" : null, mode);
      assert.equal(result.qualityNotices.some(item => item.code === "run_revision_copy"), mode === "withdrawn", mode);
      assert.equal(result.qualityNotices.some(item => item.code === "run_revision_unchecked"), mode === "malformed", mode);
    });
  }
});

test("companion reconciliation spends only available content rounds and grades the final bytes", async () => {
  const old = "国家医保乙类身份有公开资料支持";
  const revised = "医保身份尚未核实";
  const prefix = "deliverables/drug/";
  const report = prefix + "note.md";
  const summary = prefix + "evaluation-summary.json";
  let cases = 0;
  for (const budget of [1, 0, 2]) for (const outcome of ["corrected", "consistent", "unchanged", "refused"]) {
    await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
      const prompts = [];
      await dispatch("turn_reconcile", async (_session, _run, prompt) => {
        if (prompt) prompts.push(prompt);
        return { accepted: !prompt || outcome !== "refused" };
      });
      await mkdir(path.join(project.workspaceDir, prefix), { recursive: true });
      await writeFile(path.join(project.workspaceDir, report), revised);
      const writeSummary = (value) => writeFile(path.join(project.workspaceDir, summary), JSON.stringify({
        id: "NCT01234567", decision: value, gaps: [value],
      }));
      // The summary is visible only on disk, outside the required output list.
      await writeSummary(outcome === "consistent" ? revised : old);
      appendHistory([
        { type: "tool", tool: "edit", state: { status: "completed", input: { file_path: report, old_string: old, new_string: revised } } },
        { type: "text", text: "Done." },
      ]);
      let run = await store.reconcileSession(project, binding.sessionId);
      const expectedRounds = outcome === "consistent" ? 0 : outcome === "unchanged" ? budget : Math.min(budget, 1);
      for (let round = 0; round < expectedRounds && outcome !== "refused"; round++) {
        assert.equal(run.status, "running", outcome);
        assert.equal(prompts.length, round + 1);
        if (outcome === "corrected") await writeSummary(revised);
        appendHistory([{ type: "text", text: "Reviewed." }]);
        run = await store.reconcileSession(project, binding.sessionId);
      }
      assert.equal(prompts.length, expectedRounds, outcome);
      for (const prompt of prompts) {
        assert.ok(prompt.includes(summary));
        assert.ok(prompt.includes("第 2 个文本值") && prompt.includes("2 处"));
        assert.ok(!prompt.includes(old) && !prompt.includes("NCT01234567"));
      }
      const clean = outcome === "consistent" || (outcome === "corrected" && budget > 0);
      assert.equal(run.status, "succeeded", outcome);
      assert.deepEqual(run.artifacts, [summary, report]);
      assert.equal(run.verification, clean ? null : "unverified", outcome);
      assert.equal(run.research.verification, clean ? "clean" : "unverified", outcome);
      assert.equal(run.qualityNotices.filter(item => item.code === "run_revision_copy").length, clean ? 0 : 1);
      assert.equal(run.qualityNotices.some(item => item.code === "run_repair_not_dispatched"), outcome === "refused" && budget > 0);
      cases++;
    }, budget);
  }
  assert.equal(cases, 12);
});

test("only this run's digest-matched receipt can add an otherwise invisible companion to repair", async () => {
  for (const mode of ["own", "foreign", "drift"]) {
    await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
      store.runtimeGeneration = async () => "runtime-generation-1";
      const prompts = [];
      const run = await dispatch("turn_receipt_copy", async (_session, _run, prompt) => {
        if (prompt) prompts.push(prompt);
        return { accepted: true };
      });
      const old = "A withdrawn assertion";
      const summary = JSON.stringify({ decision: old });
      await writeFile(path.join(project.workspaceDir, "note.md"), "Corrected report");
      await writeFile(path.join(project.workspaceDir, "summary.json"), summary);
      const digest = mode === "drift" ? "0".repeat(64) : createHash("sha256").update(summary).digest("hex");
      await writeReceiptNaming(project.workspaceDir, digest, mode === "foreign" ? "run_other" : run.id);
      const file = path.join(project.workspaceDir, "delivery-receipt.json");
      const receipt = JSON.parse(await readFile(file, "utf8"));
      receipt.entries[0].files = [{ path: "summary.json", bytes: Buffer.byteLength(summary), sha256: digest }];
      await writeFile(file, JSON.stringify(receipt));
      appendHistory([
        { type: "tool", tool: "edit", state: { status: "completed", input: { file_path: "note.md", old_string: old } } },
        { type: "text", text: "Done." },
      ]);
      const current = await store.reconcileSession(project, binding.sessionId);
      assert.equal(prompts.length, mode === "own" ? 1 : 0, mode);
      if (mode === "own") {
        assert.equal(current.status, "running");
        assert.ok(prompts[0].includes("summary.json") && prompts[0].includes("evimed_revise_deliverable"));
        assert.ok(!prompts[0].includes(old));
      } else {
        assert.equal(current.status, "succeeded", mode);
        assert.ok(!current.qualityNotices.some(item => item.code === "run_repair_not_dispatched"));
      }
    }, 1);
  }
});

test("a mixed structural and companion repair cannot spend the structural-only allowance", async () => {
  for (const initiallyStale of [true, false]) {
    await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
      const agent = (await store.agentRegistry).get("note-writer");
      store.agentRegistry = { get: () => ({
        ...agent, outputs: [...agent.outputs, { path: "evidence-snapshot.json", required: true }],
        completionChecks: [...agent.completionChecks, "citedSourcesRecorded"],
      }) };
      const prompts = [];
      await dispatch("turn_mixed_copy", async (_session, _run, prompt) => {
        if (prompt) prompts.push(prompt);
        return { accepted: true };
      });
      const old = "A withdrawn assertion";
      const directory = path.join(project.workspaceDir, "deliverables", "pkg");
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, "note.md"), "Corrected report");
      const snapshot = path.join(directory, "evidence-snapshot.json");
      await writeFile(snapshot, "{");
      const summary = (value) => writeFile(path.join(directory, "summary.json"), JSON.stringify([value]));
      await summary(initiallyStale ? old : "Corrected report");
      appendHistory([
        { type: "tool", tool: "edit", state: { status: "completed", input: { file_path: "deliverables/pkg/note.md", old_string: old } } },
        { type: "text", text: "Done." },
      ]);
      let run = await store.reconcileSession(project, binding.sessionId);
      assert.equal(run.status, "running");
      assert.ok(prompts[0].includes("evidence-snapshot.json"));
      assert.equal(prompts[0].includes("summary.json"), initiallyStale);
      await writeFile(snapshot, JSON.stringify({ sources: [{ url: "https://example.org/source" }] }));
      await summary(old);
      appendHistory([{ type: "text", text: "Repaired the snapshot." }]);
      run = await store.reconcileSession(project, binding.sessionId);
      if (!initiallyStale) {
        // The first round was purely structural. One content round remains.
        assert.equal(run.status, "running");
        assert.ok(prompts[1].includes("summary.json"));
        await summary("Corrected report");
        appendHistory([{ type: "text", text: "Reconciled." }]);
        run = await store.reconcileSession(project, binding.sessionId);
      }
      assert.equal(prompts.length, initiallyStale ? 1 : 2);
      assert.equal(run.status, "succeeded");
      assert.equal(run.verification, initiallyStale ? "unverified" : null);
      assert.ok(run.artifacts.includes("deliverables/pkg/summary.json"));
    }, 1);
  }
});

test("declared outputs follow the planned package across repair budgets and directory order", async () => {
  for (const id of ["alpha", "zulu"]) for (const budget of [0, 1]) {
    await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
      const prompts = [];
      const run = await dispatch("copies", async (_session, _run, prompt) => {
        if (prompt) prompts.push(prompt);
        return { accepted: true };
      });
      const other = id === "alpha" ? "zulu" : "alpha";
      const canonical = `deliverables/${id}/note.md`;
      const extra = `deliverables/${other}/note.md`;
      const items = [{ id, capability: binding.agentId, status: "submitted", attempts: 1 }];
      const state = path.join(project.workspaceDir, workspaceLayout.runStateFile);
      await mkdir(path.dirname(state), { recursive: true });
      await writeFile(state, JSON.stringify({ formatVersion: 1, runId: run.id, plan: { items, revision: 1 } }));
      for (const file of [canonical, extra, "note.md", `deliverables/${other}/figures/data.csv`]) {
        const absolute = path.join(project.workspaceDir, file);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, file);
      }
      appendHistory([{ type: "tool", tool: "write", state: { status: "completed", input: { file_path: "note.md" } } },
        { type: "text", text: "Done." }]);
      let result = await store.reconcileSession(project, binding.sessionId);
      if (budget) {
        assert.equal(result.status, "running");
        assert.ok(prompts[0].includes(canonical) && prompts[0].includes(extra));
        appendHistory([{ type: "text", text: "Reviewed." }]);
        result = await store.reconcileSession(project, binding.sessionId);
      }
      assert.equal(prompts.length, budget);
      assert.deepEqual(result.artifacts, [canonical, `deliverables/${other}/figures/data.csv`].sort());
      assert.equal(await readFile(path.join(project.workspaceDir, extra), "utf8"), extra);
    }, budget);
  }
});

test("a root mirror collapses only byte-identical declared outputs without a unique plan", async () => {
  for (const same of [true, false]) {
    await withSpecialistRun(async ({ project, dispatch, appendHistory, binding, store }) => {
      await dispatch("mirrors");
      const files = ["note.md", "deliverables/a/note.md", "deliverables/b/note.md"];
      for (const file of files) {
        const absolute = path.join(project.workspaceDir, file);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, same ? "same" : file);
      }
      appendHistory([{ type: "text", text: "Done." }]);
      const result = await store.reconcileSession(project, binding.sessionId);
      assert.deepEqual(result.artifacts, same ? ["note.md"] : files.sort());
    });
  }
});
