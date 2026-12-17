// Run lifecycle invariants (R-INV, INV-1 … INV-6), proved against the real tables and the real run ledger.
//
// INV-1..INV-3 are exhaustive over the domain's own finite tables (`states.mjs`). INV-4..INV-6 drive the real
// `AgentRunStore` on a temporary project: every settlement path funnels through `finishInternal`, whose terminal
// write is one critical section of `withProjectStorageMutation` (security.mjs:152) guarded by
// `current.status !== "running"` (agentRuns.mjs `finishInternal`); the model at the end of this file checks the same
// guard over every interleaving of three concurrent settlements.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  RUN_PHASES, TERMINAL_RUN_PHASES, VERIFICATION_STATES, canTransition, isTerminalRunPhase, runPhase, transition, transitionEvents,
} from "../../../../packages/domain/src/states.mjs";
import { AgentRunStore } from "../../src/agentRuns.mjs";
import { check, lockedStep, rng } from "./modelChecker.mjs";

const LEDGER_STATUSES = ["running", "succeeded", "failed", "canceled"];
const TERMINAL_LEDGER = ["succeeded", "failed", "canceled"];
const allRunEvents = [...new Set(RUN_PHASES.flatMap((phase) => transitionEvents("run", phase)))];

test("INV-1 no run-phase transition leaves a terminal phase (exhaustive over every phase × every event the table names)", () => {
  assert.ok(allRunEvents.length > 0, "the table names no events: a vacuous proof is a failed one");
  for (const phase of TERMINAL_RUN_PHASES) {
    for (const event of allRunEvents) assert.equal(canTransition("run", phase, event), false, `${phase} --${event}-->`);
    assert.deepEqual([...transitionEvents("run", phase)], [], `${phase} has outgoing events`);
  }
});

test("INV-2 every non-terminal run phase has a path to a terminal phase, and the table names only phases of RUN_PHASES", () => {
  for (const phase of RUN_PHASES) {
    for (const event of transitionEvents("run", phase)) {
      // `transition` is what every writer calls; read the target through it.
      assert.ok(RUN_PHASES.includes(transition("run", phase, event)), `${phase} --${event}--> leads outside RUN_PHASES`);
    }
  }
  for (const phase of RUN_PHASES.filter((item) => !isTerminalRunPhase(item))) {
    const seen = new Set([phase]);
    const queue = [phase];
    let reaches = false;
    while (queue.length) {
      const current = /** @type {string} */ (queue.shift());
      if (isTerminalRunPhase(current)) { reaches = true; break; }
      for (const event of transitionEvents("run", current)) {
        const next = transition("run", current, event);
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    assert.ok(reaches, `${phase} cannot reach a terminal phase`);
  }
});

test("INV-3 runPhase is total over the ledger's records and a ledger status is terminal exactly when its phase is", () => {
  let cases = 0;
  for (const status of LEDGER_STATUSES) {
    for (const dispatchStatus of [undefined, "dispatching", "accepted", "unknown", "rejected"]) {
      for (const verification of [undefined, null, ...VERIFICATION_STATES]) {
        for (const partial of [undefined, false, true]) {
          for (const hasProgressEvent of [false, true]) {
            for (const turnEnded of [undefined, false, true]) {
              for (const awaitingRepairDispatch of [undefined, false, true]) {
                const phase = runPhase({ status: /** @type {any} */ (status), dispatchStatus: /** @type {any} */ (dispatchStatus), verification, partial, hasProgressEvent, turnEnded, awaitingRepairDispatch });
                cases += 1;
                assert.ok(RUN_PHASES.includes(phase), `${phase} is not a phase`);
                assert.equal(isTerminalRunPhase(phase), TERMINAL_LEDGER.includes(status), `${status} → ${phase}`);
                if (status === "succeeded") {
                  const clean = !partial && verification !== "unverified" && verification !== "unchecked";
                  assert.equal(phase, clean ? "accepted" : "degraded", "a qualified success is never shown as accepted");
                }
              }
            }
          }
        }
      }
    }
  }
  assert.equal(cases, 4 * 5 * 5 * 3 * 2 * 3 * 3);
  assert.throws(() => runPhase(/** @type {any} */ ({ status: "paused", hasProgressEvent: false })), TypeError, "an unknown status is refused, never read as reserved");
});

/** A real run store on a temporary project (the shape `agentRunStopAttribution.test.mjs` uses). */
async function fixture() {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "inv-run-"));
  const project = { id: "inv-project", userId: "inv-researcher", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  const binding = { sessionId: "ses_inv", mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0", runtimeAgent: "evimed-adr-analysis" };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  let prompts = 0;
  const store = new AgentRunStore({ get: async () => binding }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 3_600_000,
    now: () => new Date("2026-12-11T03:00:00.000Z"),
  });
  const route = { sessionId: binding.sessionId, effectiveAgentId: binding.agentId, effectiveAgentVersion: binding.agentVersion, effectiveRuntimeAgent: binding.runtimeAgent };
  return {
    project, store, route,
    prompts: () => prompts,
    dispatch: (/** @type {string} */ dispatchId, delay = 0) => store.dispatch(project, { ...route, dispatchId }, async () => {
      prompts += 1;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return { accepted: true };
    }),
    finished: async () => (await store.readLedger(project)).events.filter((event) => event.event === "finished"),
    close: async () => { await store.closeProject(project); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); },
  };
}

test("INV-4 a run is settled at most once: concurrent settlements write one terminal event and the first one wins (real store, 40 seeded schedules)", async () => {
  const terminals = [
    { status: "succeeded", artifacts: [], verification: "unchecked" },
    { status: "failed", errorCode: "runtime_stopped", artifacts: [] },
    { status: "canceled", errorCode: "runtime_canceled", artifacts: [] },
  ];
  for (let seed = 1; seed <= 40; seed += 1) {
    const f = await fixture();
    try {
      const random = rng(seed);
      const run = await f.dispatch(`inv4-${seed}`);
      const order = terminals.map((terminal) => ({ terminal, delay: Math.floor(random() * 4) }));
      const results = await Promise.all(order.map(async ({ terminal, delay }) => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return f.store.finishInternal(f.project, run.id, terminal);
      }));
      const written = (await f.finished()).filter((event) => event.id === run.id);
      assert.equal(written.length, 1, `seed ${seed}: ${written.length} terminal events`);
      for (const result of results) assert.equal(result.status, written[0].status, `seed ${seed}: a caller was told another outcome`);
      // A later settlement is a no-op.
      const again = await f.store.finishInternal(f.project, run.id, { status: "failed", errorCode: "runtime_monitor_timeout", artifacts: [] });
      assert.equal(again.status, written[0].status);
      assert.equal((await f.finished()).filter((event) => event.id === run.id).length, 1);
    } finally { await f.close(); }
  }
});

test("INV-5 no public mutator moves a settled run's status, code or finish time (real store, 30 seeded sequences)", async () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const f = await fixture();
    try {
      const random = rng(1000 + seed);
      const run = await f.dispatch(`inv5-${seed}`);
      const settled = await f.store.finishInternal(f.project, run.id, { status: random() < 0.5 ? "failed" : "canceled", errorCode: "runtime_stopped", artifacts: [] });
      const mutators = [
        () => f.store.markDispatch(f.project, run.id, /** @type {any} */ (["accepted", "unknown", "rejected"][Math.floor(random() * 3)])),
        () => f.store.recordBaseline(f.project, run.id, "cursor-x"),
        () => f.store.appendQualityNotices(f.project, run.id, [{ code: "run_stall_observed", text: "x", detail: "x" }], { unchecked: random() < 0.5 }),
        () => f.store.finishInternal(f.project, run.id, { status: "succeeded", artifacts: [] }),
      ];
      for (let step = 0; step < 6; step += 1) await mutators[Math.floor(random() * mutators.length)]().catch(() => null);
      const now = (await f.store.list(f.project)).find((item) => item.id === run.id);
      assert.deepEqual([now.status, now.errorCode, now.finishedAt], [settled.status, settled.errorCode, settled.finishedAt], `seed ${seed}`);
    } finally { await f.close(); }
  }
});

test("INV-6 model: three concurrent settlements of one run under the project storage mutex leave exactly one terminal event, in every interleaving", () => {
  // Steps: each settlement does its slow, unlocked preparation (agentRuns.mjs finishInternal: workspace reads,
  // `finalRunFacts`), then one critical section: read ledger, fold, `if (current.status !== "running") return`,
  // write the `finished` event (agentRuns.mjs `withProjectStorageMutation(project, async () => { … writeLedger … })`).
  const settle = (/** @type {string} */ status) => ({
    name: `settle:${status}`,
    steps: [
      { label: "prepare facts (unlocked)", source: "agentRuns.mjs finishInternal before withProjectStorageMutation", apply: (s) => s },
      lockedStep("project", {
        label: "read+fold+guard+write finished", source: "agentRuns.mjs finishInternal: if (current.status !== \"running\") return",
        apply: (s) => { if (s.status === "running") { s.status = status; s.finished += 1; } return s; },
      }),
    ],
  });
  const result = check({
    initial: { status: "running", finished: 0, locks: {} },
    processes: [settle("succeeded"), settle("failed"), settle("canceled")],
    invariant: (s) => (s.finished > 1 ? `${s.finished} terminal events` : null),
    final: (s) => (s.finished !== 1 ? `ended with ${s.finished} terminal events` : null),
  });
  assert.ok(result.ok, `${result.violation}\n${result.trace.join("\n")}`);
  assert.ok(result.states > 1 && result.finals > 0);
});
