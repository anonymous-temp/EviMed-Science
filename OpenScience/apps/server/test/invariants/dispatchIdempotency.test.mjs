// Dispatch idempotency and run liveness (R-INV, INV-7 … INV-9).
//
// INV-7/INV-8: one dispatch id never makes two runs, and a replay is the first run. The check that decides it is the
// duplicate scan inside `reserveRun`'s critical section (agentRuns.mjs `reserveRun`: `const duplicate = … run.dispatchId
// === dispatchId` under `withProjectStorageMutation`); the earlier unlocked reads (`replayDispatch`, the `existing`
// lookup at the top of `dispatch`) are only short cuts. Proved by model checking over every interleaving of three
// requests and exercised on the real store.
//
// INV-9: every run the ledger holds as `running` has a timer that ends it. Refuted for a run adopted from the
// runtime's own window with no first message: no monitor is scheduled (agentRuns.mjs `adoptRuntimeSession`, the
// `else` branch that appends `run_adopted_unchecked`), so the run stays `running` until something else happens to
// list the project or restart the process. The test below is the one that passes once that run is given the same
// monitor every other running run has.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRunStore } from "../../src/agentRuns.mjs";
import { check, lockedStep, rng } from "./modelChecker.mjs";

async function fixture({ sessions = null } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "inv-dispatch-"));
  const project = { id: "inv-dispatch", userId: "inv-researcher", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = { sessionId: "ses_dispatch", mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0", runtimeAgent: "evimed-adr-analysis" };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const store = new AgentRunStore(sessions ?? { get: async () => binding }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 3_600_000,
    now: () => new Date("2026-12-11T03:00:00.000Z"),
  });
  return { project, binding, store, close: async () => { await store.closeProject(project); await rm(root, { recursive: true, force: true }); } };
}

test("INV-7 one dispatch id makes one run and sends one prompt, under concurrent repeats (real store, 30 seeded schedules)", async () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const f = await fixture();
    try {
      const random = rng(seed);
      let prompts = 0;
      const route = { sessionId: f.binding.sessionId, effectiveAgentId: f.binding.agentId, effectiveAgentVersion: f.binding.agentVersion, effectiveRuntimeAgent: f.binding.runtimeAgent };
      const repeats = 2 + Math.floor(random() * 3);
      const results = await Promise.all(Array.from({ length: repeats }, async () => {
        await new Promise((resolve) => setTimeout(resolve, Math.floor(random() * 3)));
        return f.store.dispatch(f.project, { ...route, dispatchId: `same-${seed}` }, async () => {
          prompts += 1;
          await new Promise((resolve) => setTimeout(resolve, Math.floor(random() * 3)));
          return { accepted: true };
        });
      }));
      const started = (await f.store.readLedger(f.project)).events.filter((event) => event.event === "started" && event.dispatchId === `same-${seed}`);
      assert.equal(started.length, 1, `seed ${seed}: ${started.length} runs for one dispatch id`);
      assert.equal(prompts, 1, `seed ${seed}: ${prompts} prompts sent`);
      assert.deepEqual(new Set(results.map((run) => run.id)), new Set([started[0].id]), `seed ${seed}: a repeat was answered with another run`);
      // A later replay is the first run.
      assert.equal((await f.store.replayDispatch(f.project, { sessionId: f.binding.sessionId, dispatchId: `same-${seed}` })).id, started[0].id);
    } finally { await f.close(); }
  }
});

test("INV-8 model: three requests with one dispatch id, every interleaving of their awaited steps, give one run and one prompt", () => {
  // Per request (server.mjs dispatch route → agentRuns.mjs dispatch → reserveRun → sendDispatch):
  //   1 replayDispatch: list, find by dispatchId (unlocked)            server.mjs `agentRuns.replayDispatch(ctx.project, body)`
  //   2 dispatch: list, find by dispatchId (unlocked)                  agentRuns.mjs dispatch `const existing = …`
  //   3 reserveRun: read+fold, duplicate scan, write `started` (lock)  agentRuns.mjs reserveRun `const duplicate = …`
  //   4 owner only: sendPrompt                                          agentRuns.mjs sendDispatch `sendPrompt(session, record)`
  const request = (/** @type {number} */ id) => ({
    name: `request-${id}`,
    steps: [
      { label: "replayDispatch reads the ledger", source: "server.mjs replayDispatch", apply: (s, pid) => { s.answer[pid] = s.run; if (s.run !== null) s.done[pid] = true; return s; } },
      { label: "dispatch reads the ledger", source: "agentRuns.mjs dispatch: existing", enabled: (s, pid) => !s.done[pid], apply: (s, pid) => { if (s.run !== null) { s.answer[pid] = s.run; s.done[pid] = true; } return s; } },
      lockedStep("project", {
        label: "reserveRun: duplicate scan or write started", source: "agentRuns.mjs reserveRun: duplicate", enabled: (s, pid) => !s.done[pid],
        apply: (s, pid) => {
          if (s.run !== null) { s.answer[pid] = s.run; s.done[pid] = true; return s; }
          s.started += 1; s.run = `run-of-${pid}`; s.answer[pid] = s.run; s.owner[pid] = true; return s;
        },
      }),
      { label: "owner sends the prompt", source: "agentRuns.mjs sendDispatch", enabled: (s, pid) => s.owner[pid] === true && !s.sent[pid], apply: (s, pid) => { s.prompts += 1; s.sent[pid] = true; return s; } },
    ],
  });
  const result = check({
    initial: { run: null, started: 0, prompts: 0, answer: [null, null, null], done: [false, false, false], owner: [false, false, false], sent: [false, false, false], locks: {} },
    processes: [request(0), request(1), request(2)],
    invariant: (s) => (s.started > 1 ? `${s.started} runs` : s.prompts > 1 ? `${s.prompts} prompts` : null),
    final: (s) => (s.started !== 1 ? `${s.started} runs at the end`
      : s.prompts !== 1 ? `${s.prompts} prompts at the end`
        : s.answer.some((answer) => answer !== s.run) ? `answers ${s.answer.join(",")} differ from ${s.run}` : null),
  });
  assert.ok(result.ok, `${result.violation}\n${result.trace.join("\n")}`);
  assert.ok(result.finals > 1, "the model must have more than one ending to have explored interleavings");
});

test("INV-9 every running run has a timer that ends it: a run adopted with no first message is monitored (currently fails: no monitor is scheduled)", async () => {
  const f = await fixture({ sessions: { get: async () => null } });
  try {
    const run = await f.store.adoptRuntimeSession(f.project, "ses_typed_in_kernel_window", {});
    assert.equal(run.status, "running");
    // Every other path that leaves a run `running` calls `scheduleMonitor` (dispatch, recover, adoptRunningRuns,
    // adoptRuntimeTurns, the routed branch of this very function); the monitor's poll ceiling is what ends a run.
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(f.store.monitors.has(run.id), "an adopted run without a routed agent stays `running` with no timer that ends it");
  } finally { await f.close(); }
});
