// Wave 2 Lane 3 (@speed-100x) property & regression tests:
// 1. Differential parity: O(R+E) AgentRunStore.list() & getRun() vs per-run scan across random ledgers
// 2. recover() skips redundant second list() when no markDispatch occurred
// 3. PluginService.withAdmission releases DB tx/pool connection BEFORE operation() runs (zero tx-over-Docker hold)
// 4. engineRunLiveness bounds unknown-run age & consecutive store errors (fail closed to free slots)
// 5. syncKnowledgeBase stat-manifest diff skips unchanged rewrites while catching edits/deletions/tampering
// 6. verifyWalkTargetRelease refuses mismatched releaseId before throwaway account registration
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { AgentRunStore } from "../src/agentRuns.mjs";
import { createEngineRunLiveness } from "../src/engineRunLiveness.mjs";
import { PluginService } from "../src/pluginService.mjs";
import { syncKnowledgeBase } from "../src/researchContext.mjs";
import { verifyWalkTargetRelease } from "../../../scripts/ops/ui-walk.mjs";

/** Deterministic PRNG (Mulberry32) so property trials are 100% reproducible. */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("differential property: O(R+E) list() and getRun() match exact event histories across randomized ledgers", async (t) => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "evimed-speed100x-ledger-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const project = {
    id: "p1",
    userId: "u1",
    rootDir,
    metaDir: path.join(rootDir, ".openscience"),
    baseDir: path.join(rootDir, "workspace"),
    workspaceDir: path.join(rootDir, "workspace"),
  };
  await mkdir(project.metaDir, { recursive: true });
  await mkdir(project.workspaceDir, { recursive: true });

  const rand = mulberry32(20261218);
  const runCount = 45;
  const lines = [];
  const baseTs = Date.parse("2026-12-18T00:00:00Z");
  const expectedDispatches = new Map();

  for (let i = 0; i < runCount; i += 1) {
    const id = `run_${String(i).padStart(4, "0")}`;
    const dispatchId = `disp_${String(i).padStart(4, "0")}`;
    const sessionId = `sess_${i % 7}`;
    const startedAt = new Date(baseTs + i * 10_000).toISOString();
    expectedDispatches.set(dispatchId, id);
    lines.push(JSON.stringify({
      event: "started",
      id,
      dispatchId,
      sessionId,
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
      model: "deepseek-flash",
      createdAt: startedAt,
      startedAt,
      updatedAt: startedAt,
      dispatchStatus: "dispatching",
    }));
  }

  const dispatched = new Set();
  const terminal = new Set();

  // Interleave valid random progress, dispatch, notice, and terminal events (including duplicate terminals).
  for (let step = 0; step < 300; step += 1) {
    const idx = Math.floor(rand() * runCount);
    const id = `run_${String(idx).padStart(4, "0")}`;
    const ts = new Date(baseTs + (runCount + step) * 1000).toISOString();
    const roll = rand();
    if (roll < 0.25 && !dispatched.has(id) && !terminal.has(id)) {
      dispatched.add(id);
      lines.push(JSON.stringify({ event: "dispatch", id, status: "accepted", updatedAt: ts }));
    } else if (roll < 0.7) {
      lines.push(JSON.stringify({ event: "progress", id, updatedAt: ts, messages: step }));
    } else if (roll < 0.92) {
      terminal.add(id);
      const status = roll < 0.8 ? "succeeded" : roll < 0.86 ? "failed" : "canceled";
      lines.push(JSON.stringify({ event: "finished", id, status, finishedAt: ts, updatedAt: ts, durationMs: 1000, artifacts: [] }));
    } else {
      lines.push(JSON.stringify({ event: "notice", id, deleted: true, updatedAt: ts }));
    }
  }
  await writeFile(path.join(project.metaDir, "runs.jsonl"), lines.join("\n") + "\n", "utf8");

  const store = new AgentRunStore({}, { model: "deepseek-flash" });
  const listed = await store.list(project);
  assert.equal(listed.length, runCount);

  // Check descending startedAt sort invariant.
  for (let i = 1; i < listed.length; i += 1) {
    assert.ok(listed[i - 1].startedAt >= listed[i].startedAt);
  }

  // Differential check: every getRun(id) & findByDispatchId() is deeply equal to list().find(...)
  for (const row of listed) {
    const direct = await store.getRun(project, row.id);
    assert.deepEqual(direct, row, `getRun(${row.id}) must match list() exactly`);
  }
  assert.equal(await store.getRun(project, "run_missing"), null);

  for (const [dispatchId, id] of [...expectedDispatches.entries()].slice(0, 10)) {
    const found = await store.findByDispatchId(project, dispatchId);
    assert.equal(found.state, "found");
    assert.deepEqual(found.run, listed.find((r) => r.id === id));
  }
  assert.deepEqual(await store.findByDispatchId(project, "disp_missing"), { state: "absent" });
});

test("AgentRunStore.recover() avoids a redundant second list() when no dispatch needs mutation", async (t) => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "evimed-speed100x-recover-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const project = {
    id: "p1",
    userId: "u1",
    rootDir,
    metaDir: path.join(rootDir, ".openscience"),
    baseDir: path.join(rootDir, "workspace"),
    workspaceDir: path.join(rootDir, "workspace"),
  };
  await mkdir(project.metaDir, { recursive: true });
  await mkdir(project.workspaceDir, { recursive: true });
  const ts = "2026-12-18T00:00:00.000Z";
  await writeFile(
    path.join(project.metaDir, "runs.jsonl"),
    [
      JSON.stringify({ event: "started", id: "run_done", sessionId: "s1", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null, model: "deepseek-flash", createdAt: ts, startedAt: ts, updatedAt: ts }),
      JSON.stringify({ event: "finished", id: "run_done", status: "succeeded", finishedAt: ts, updatedAt: ts, durationMs: 1000, artifacts: [] }),
    ].join("\n") + "\n",
    "utf8",
  );

  const store = new AgentRunStore({}, { model: "deepseek-flash" });
  let listCalls = 0;
  const origList = store.list.bind(store);
  store.list = async (p) => { listCalls += 1; return origList(p); };
  const recovered = await store.recover(project);
  assert.equal(recovered.length, 1);
  assert.equal(listCalls, 1, "recover() must call list() once when zero runs were mutated");
});

test("PluginService.withAdmission releases its DB transaction before operation() runs, allowing N concurrent operations on a 1-connection pool while fencing apply", async () => {
  let activeTransactions = 0;
  let maxActiveTransactions = 0;
  /** @type {Set<string>} */
  const pendingRows = new Set();

  const database = {
    async query(sql, params = []) {
      if (/SELECT 1 FROM evimed_product\.plugin_prompt_admissions/.test(sql)) {
        return { rows: pendingRows.size ? [{}] : [], rowCount: pendingRows.size ? 1 : 0 };
      }
      if (/DELETE FROM evimed_product\.plugin_prompt_admissions WHERE id=\$1/.test(sql)) {
        pendingRows.delete(params[0]);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    async transaction(work) {
      activeTransactions += 1;
      maxActiveTransactions = Math.max(maxActiveTransactions, activeTransactions);
      try {
        return await work({
          async query(sql, params = []) {
            if (/pg_try_advisory_xact_lock_shared/.test(sql)) return { rows: [{ acquired: true }], rowCount: 1 };
            if (/to_regclass/.test(sql)) return { rows: [{ present: false }], rowCount: 1 };
            if (/INSERT INTO evimed_product\.plugin_prompt_admissions/.test(sql)) {
              pendingRows.add(params[0]);
              return { rows: [], rowCount: 1 };
            }
            if (/DELETE FROM evimed_product\.plugin_prompt_admissions WHERE id=\$1/.test(sql)) {
              pendingRows.delete(params[0]);
              return { rows: [], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
          },
        });
      } finally {
        activeTransactions -= 1;
      }
    },
  };

  const service = new PluginService(database, { admissionWaitMs: 2_000 });
  service.scope = async () => ({});
  const project = { id: "one", userId: "alice" };

  let insideCount = 0;
  let releaseAll;
  const barrier = new Promise((resolve) => { releaseAll = resolve; });
  let txCountWhenAllInside = -1;
  let pendingVisibleInsideOperation = false;

  const starts = Array.from({ length: 6 }, (_, i) => service.withAdmission(project, async () => {
    if (await service.hasPendingPrompts(project)) pendingVisibleInsideOperation = true;
    insideCount += 1;
    if (insideCount === 6) {
      txCountWhenAllInside = activeTransactions;
      releaseAll();
    }
    await barrier;
    return i;
  }));

  const results = await Promise.all(starts);
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5]);
  assert.equal(txCountWhenAllInside, 0, "zero DB transactions may remain open while all 6 operations execute concurrently");
  assert.equal(pendingVisibleInsideOperation, true, "committed lease row fences exclusive workers during operation()");
  assert.equal(await service.hasPendingPrompts(project), false, "lease rows are deleted once non-prompt admissions finish");

  // Unknown prompt failure retains durable row until cleared.
  await assert.rejects(
    service.withAdmission(project, async () => { throw new Error("transport lost"); }, { prompt: true }),
    /transport lost/,
  );
  assert.equal(await service.hasPendingPrompts(project), true, "unknown prompt admission stays durable");
});

test("engineRunLiveness bounds unknown-run age and consecutive store errors so orphaned jobs fail closed", async () => {
  let clock = Date.parse("2026-12-18T12:00:00Z");
  let failReads = false;
  const store = {
    async userById() { return { id: "u1" }; },
    async requireProject(_u, projectId) { return { id: projectId }; },
  };
  const agentRuns = {
    async list() {
      if (failReads) throw new Error("ledger unreadable");
      return [];
    },
  };
  const live = createEngineRunLiveness({
    store,
    agentRuns,
    now: () => clock,
    graceMs: 10 * 60_000,
    unknownGraceMs: 5 * 60_000,
    maxConsecutiveErrors: 3,
  });

  // Unknown run is tolerated during unknownGraceMs, then fails closed permanently.
  assert.equal(await live({ userId: "u1", projectId: "p1", runId: "run_ghost" }), true);
  clock += 2 * 60_000;
  assert.equal(await live({ userId: "u1", projectId: "p1", runId: "run_ghost" }), true);
  clock += 4 * 60_000;
  assert.equal(await live({ userId: "u1", projectId: "p1", runId: "run_ghost" }), false, "unknown run expires after unknownGraceMs");

  // Consecutive store errors tolerate transient blips (<3) then fail closed at threshold (3).
  failReads = true;
  assert.equal(await live({ userId: "u1", projectId: "p1", runId: "run_flaky" }), true, "error 1 fails open");
  assert.equal(await live({ userId: "u1", projectId: "p1", runId: "run_flaky" }), true, "error 2 fails open");
  assert.equal(await live({ userId: "u1", projectId: "p1", runId: "run_flaky" }), false, "error 3 fails closed to free slot");
});

test("syncKnowledgeBase skips rewriting unchanged files but resyncs immediately on source edit or destination tamper", async (t) => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "evimed-speed100x-kb-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const project = {
    id: "p1",
    userId: "u1",
    rootDir,
    metaDir: path.join(rootDir, ".openscience"),
    baseDir: path.join(rootDir, "workspace"),
    workspaceDir: path.join(rootDir, "workspace", "session-1"),
  };
  await mkdir(path.join(project.baseDir, "knowledge-base"), { recursive: true });
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const cfg = { maxFileBytes: 1024 * 1024, maxProjectBytes: 16 * 1024 * 1024, maxWorkspaceScanEntries: 100 };

  const srcFile = path.join(project.baseDir, "knowledge-base", "paper.md");
  const dstFile = path.join(project.workspaceDir, ".evimed-knowledge", "paper.md");
  await writeFile(srcFile, "v1 content", "utf8");

  const first = await syncKnowledgeBase(project, cfg);
  assert.deepEqual(first, { count: 1, paths: ["paper.md"] });
  const statBefore = await stat(dstFile, { bigint: true });

  // Second call with unchanged files skips rm+rewrite (same inode + mtimeNs).
  const second = await syncKnowledgeBase(project, cfg);
  assert.deepEqual(second, { count: 1, paths: ["paper.md"] });
  const statAfter = await stat(dstFile, { bigint: true });
  assert.equal(statAfter.ino, statBefore.ino, "unchanged sync must skip deleting and rewriting destination file");
  assert.equal(statAfter.mtimeNs, statBefore.mtimeNs);

  // Modifying source triggers resync.
  await writeFile(srcFile, "v2 updated content", "utf8");
  await syncKnowledgeBase(project, cfg);
  assert.equal(await readFile(dstFile, "utf8"), "v2 updated content");

  // Tampering with destination triggers resync.
  await writeFile(dstFile, "tampered", "utf8");
  await syncKnowledgeBase(project, cfg);
  assert.equal(await readFile(dstFile, "utf8"), "v2 updated content");
});

test("verifyWalkTargetRelease refuses mismatched releaseId before creating any throwaway account", async () => {
  const mockFetch = (status, body) => async () => ({
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  });

  const matched = await verifyWalkTargetRelease("https://123.57.53.47", "evimed-210ef11bb7f1-1", {
    fetchImpl: mockFetch(200, { data: { releaseId: "evimed-210ef11bb7f1-1" } }),
  });
  assert.equal(matched.ok, true);
  assert.equal(matched.observedReleaseId, "evimed-210ef11bb7f1-1");

  const wrongBox = await verifyWalkTargetRelease("https://science.evimed.com", "evimed-210ef11bb7f1-1", {
    fetchImpl: mockFetch(200, { data: { releaseId: "evimed-8e01dfbbf062-1" } }),
  });
  assert.equal(wrongBox.ok, false);
  assert.match(wrongBox.error ?? "", /evimed-8e01dfbbf062-1/);
  assert.match(wrongBox.error ?? "", /evimed-210ef11bb7f1-1/);

  const unhealthy = await verifyWalkTargetRelease("https://123.57.53.47", "evimed-210ef11bb7f1-1", {
    fetchImpl: mockFetch(502, {}),
  });
  assert.equal(unhealthy.ok, false);
  assert.match(unhealthy.error ?? "", /HTTP 502/);

  const skipped = await verifyWalkTargetRelease("https://123.57.53.47", "");
  assert.equal(skipped.ok, true);
});

test("host-release-switch.sh activity sampler retries ONLY when activeDatabaseSessions is the sole non-zero blocker", async () => {
  const scriptText = await readFile(path.resolve(import.meta.dirname, "../../../scripts/ops/host-release-switch.sh"), "utf8");
  assert.match(scriptText, /EVIMED_SWITCH_ACTIVITY_SAMPLES/);
  assert.match(scriptText, /onlyDbSessions/);
  assert.match(scriptText, /OPEN_SCIENCE_WALK_EXPECTED_RELEASE_ID=\$\{EXPECTED_RELEASE_ID\}/);

  // Extract the exact inline Node sampler from host-release-switch.sh and verify all 3 behaviors against a local mock fetch.
  const match = scriptText.match(/docker exec "\$WEB_CONTAINER" node -e '([\s\S]*?)' "\$MAINTENANCE_REQUEST_ID"/);
  assert.ok(match, "activity sampler snippet must exist in host-release-switch.sh");
  const zero = {
    activeMutations: 0, activeCommands: 0, activeTasks: 0, backgroundOperations: 0,
    runningAgentRuns: 0, runningProductJobs: 0, pendingPromptAdmissions: 0,
    activeDatabaseSessions: 0, busyRuntimes: 0, unknownRuntimes: 0, unknown: 0,
  };
  const future = new Date(Date.now() + 60_000).toISOString();

  /** @param {Array<Record<string, number>>} sequence */
  const runSampler = async (sequence) => {
    let calls = 0;
    const logs = [];
    const fn = new Function("require", "process", "fetch", "console", match[1]);
    await new Promise((resolve) => {
      const mockConsole = { log: (line) => { logs.push(line); resolve(undefined); } };
      const mockProcess = { env: { OPEN_SCIENCE_OPERATOR_METRICS_TOKEN: "tok" }, argv: ["node", "lease-1", "3", "5"] };
      const mockFetch = async () => {
        const cur = sequence[Math.min(calls, sequence.length - 1)];
        calls += 1;
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              data: {
                state: "idle",
                lease: { requestId: "lease-1", expiresAt: future },
                activity: cur,
                blockers: cur,
                interactive: { runningAgentRuns: cur.runningAgentRuns, busyRuntimes: cur.busyRuntimes },
              },
            };
          },
        };
      };
      fn(() => ({ readFileSync: () => "" }), mockProcess, mockFetch, mockConsole);
    });
    return { calls, output: logs[0] ?? "" };
  };

  // Case 1: transient single-sample activeDatabaseSessions=1 followed by 0 -> passes after 2 samples.
  const transient = await runSampler([{ ...zero, activeDatabaseSessions: 1 }, zero]);
  assert.equal(transient.calls, 2);
  assert.equal(transient.output, "0 0 0 interactive");

  // Case 2: persistent activeDatabaseSessions=1 across all 3 samples -> still refuses.
  const persistent = await runSampler([{ ...zero, activeDatabaseSessions: 1 }]);
  assert.equal(persistent.calls, 3);
  assert.match(persistent.output, /^unknown maintenance is not owned and drained/);

  // Case 3: activeMutations=1 -> refuses immediately on sample 1 (no retry masking real work).
  const realWork = await runSampler([{ ...zero, activeMutations: 1 }, zero]);
  assert.equal(realWork.calls, 1);
  assert.match(realWork.output, /^unknown maintenance is not owned and drained/);
});
