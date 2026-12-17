// A run past its deadline is ended by the clock only after the kernel's own record had its say, and the kernel turn of a run the
// platform ends is stopped at once, not after its finishing steps (2026-12-11).
//
// E2-liveness-1-record-first: the monitor and the lifecycle sweep checked the deadline before reconciling, so a run past it was
// recorded `runtime_monitor_timeout` (and its session sent a stop) even when the kernel's record said what really happened: a prompt
// that never landed (`runtime_prompt_not_seen`, the run never existed in the kernel), or a runtime gone with the run's record on disk.
// R5: `endOverdue` awaited the finished hooks (settlement, transcript, memory: up to two minutes) before stopping the kernel turn,
// which went on calling the model meanwhile, and a turn started in the kernel in that window could be the one stopped.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import fc from "fast-check";

import { AgentRunStore } from "../src/agentRuns.mjs";
import { awaitBackgroundMonitor } from "./helpers/awaitBackgroundMonitor.mjs";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-11T03:00:00.000Z");

/** One `started` run of the ledger, with its dispatch answer. @param {string} id @param {string} sessionId @param {string} dispatchStatus */
const startedRun = (id, sessionId, dispatchStatus) => [
  { event: "started", id, dispatchId: `d-${id}`, dispatchStatus: "dispatching", kernelRequestIds: [`req_${id}`], sessionId, mode: "open-domain", agentId: null,
    agentVersion: null, runtimeAgent: null, effectiveAgentId: null, effectiveAgentVersion: null, effectiveRuntimeAgent: null,
    effectiveRouteReason: "open-domain", model: "deepseek/deepseek-flash", question: "q", createdAt: new Date(T0).toISOString(),
    startedAt: new Date(T0).toISOString(), baselineCursor: null },
  { event: "dispatch", id, status: dispatchStatus },
];

/** A project whose ledger holds `lines`, and a store over it with the clock two hours on and a one-hour deadline. */
async function seeded(root, name, lines, options) {
  const project = { id: name, userId: "u", rootDir: path.join(root, name), metaDir: path.join(root, name, ".openscience"),
    workspaceDir: path.join(root, name, "workspace"), baseDir: path.join(root, name) };
  await mkdir(project.metaDir, { recursive: true });
  await mkdir(project.workspaceDir, { recursive: true });
  await writeFile(path.join(project.metaDir, "runs.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
  const store = new AgentRunStore({ get: async () => null }, {
    model: "deepseek/deepseek-flash", monitorIntervalMs: 1, monitorMaxPolls: 40, monitorStallPolls: 0, runDeadlineMs: HOUR,
    now: () => new Date(T0 + 2 * HOUR), runtimeWorkspaceRoot: () => project.workspaceDir, readSessionStatus: async () => "busy",
    ...options,
  });
  return { project, store };
}

const RECORDS = {
  // The acceptance never came and the kernel's log holds none of the run's requests: there was no run in the kernel.
  "prompt-not-seen": { dispatchStatus: "unknown", readSessionHistory: async () => [] },
  // The runtime is gone: the durable record decides, not the clock.
  "runtime-gone": { dispatchStatus: "accepted", readSessionHistory: async () => { throw Object.assign(new Error("gone"), { code: "runtime_not_running" }); } },
  // The kernel has the run and nothing says it ended.
  "still-running": { dispatchStatus: "accepted", readSessionHistory: async () => [] },
  // The record cannot be read: no verdict either way, so the clock decides.
  unreadable: { dispatchStatus: "accepted", readSessionHistory: async () => { throw Object.assign(new Error("timeout"), { code: "runtime_history_unavailable" }); } },
};

test("E2-liveness-1-record-first a run past its deadline is settled by the kernel's record when it has one, and ended by the clock, with its turn stopped, only when it does not (fast-check, monitor and sweep)", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "record-first-"));
  const seen = new Set();
  let index = 0;
  try {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom(.../** @type {(keyof typeof RECORDS)[]} */ (Object.keys(RECORDS))),
      fc.constantFrom("monitor", "sweep"),
      async (record, via) => {
        index += 1;
        seen.add(`${record}/${via}`);
        const { dispatchStatus, readSessionHistory } = RECORDS[record];
        /** @type {string[]} */ const stops = [];
        const { project, store } = await seeded(root, `p${index}`, startedRun("run_late", "ses_late", dispatchStatus), {
          readSessionHistory, stopKernelTurn: async (/** @type {any} */ _project, /** @type {string} */ sessionId) => { stops.push(sessionId); },
        });
        try {
          if (via === "monitor") {
            store.scheduleMonitor(project, "run_late");
            await awaitBackgroundMonitor(store.monitors.get("run_late")?.promise);
          } else {
            await store.sweepLifecycle([project]);
          }
          const [run] = await store.list(project);
          assert.notEqual(run.status, "running", `${record}/${via}: past its deadline the run is over`);
          const byClock = record === "still-running" || record === "unreadable";
          if (record === "prompt-not-seen") assert.equal(run.errorCode, "runtime_prompt_not_seen");
          assert.equal(run.errorCode === "runtime_monitor_timeout", byClock, `${record}/${via}: ${run.errorCode}`);
          assert.deepEqual(stops, byClock ? ["ses_late"] : [], `${record}/${via}: a stop only for a turn the record shows going on`);
          assert.equal(store.lifecycle.deadlineEnded, byClock ? 1 : 0);
        } finally { await store.closeAll(); }
      },
    ), { numRuns: 200 });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  assert.equal(seen.size, 8, "every record was met on both paths");
});

test("R5 a run ended as overdue has its kernel turn stopped before its finishing steps end, and never the turn another running run holds (fast-check)", async () => {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "overdue-stop-"));
  const seen = new Set();
  let index = 0;
  try {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom("blocks", "resolves", "throws"),
      fc.boolean(),
      fc.constantFrom(/** @type {const} */ ("deadline"), "monitor"),
      async (hook, otherRunning, cause) => {
        index += 1;
        seen.add(`${hook}/${otherRunning}`);
        /** @type {string[]} */ const order = [];
        /** @type {() => void} */ let release = () => {};
        const gate = new Promise((resolve) => { release = () => resolve(undefined); });
        const lines = [...startedRun("run_over", "ses_shared", "accepted"), ...(otherRunning ? startedRun("run_next", "ses_shared", "accepted") : [])];
        const { project, store } = await seeded(root, `q${index}`, lines, {
          readSessionHistory: async () => [],
          stopKernelTurn: async (/** @type {any} */ _project, /** @type {string} */ sessionId) => { order.push(`stop:${sessionId}`); },
          onRunFinished: async (/** @type {any} */ _project, /** @type {any} */ run) => {
            order.push(`hook-start:${run.id}`);
            if (hook === "blocks") await gate;
            if (hook === "throws") throw new Error("a finishing step failed");
            order.push(`hook-done:${run.id}`);
          },
        });
        try {
          // Bounded here, so a stop that waits for a blocked finishing step fails at once rather than after the hooks' own deadline.
          /** @type {ReturnType<typeof setTimeout> | undefined} */ let timer;
          const ended = await Promise.race([
            store.endOverdue(project, "run_over", cause),
            new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("endOverdue waited for the finishing steps")), 10_000); }),
          ]).finally(() => clearTimeout(timer));
          assert.deepEqual([ended.status, ended.errorCode], ["failed", "runtime_monitor_timeout"]);
          // endOverdue has returned while a blocked hook is still waiting: the stop did not wait for it.
          assert.equal(order.includes("stop:ses_shared"), !otherRunning, `${hook}/${otherRunning}: ${order.join(",")}`);
          if (hook === "blocks") assert.equal(order.includes("hook-done:run_over"), false, "the finishing steps are still running");
          release();
          for (const pending of [...store.backgroundLabels]) await pending;
          assert.ok(order.includes("hook-start:run_over"), "the finishing steps ran, behind the stop");
          // Ordered by construction, not by timing: the terminal write, the stop, and only then the finishing steps, so no turn a step
          // starts in the session (a programme's next step, say) can be the one stopped.
          if (!otherRunning) assert.ok(order.indexOf("stop:ses_shared") < order.indexOf("hook-start:run_over"), `${hook}: ${order.join(",")}`);
          assert.equal((await store.list(project)).find((run) => run.id === "run_next")?.status ?? "running", "running", "the other run is untouched");
        } finally { release(); await store.closeAll(); }
      },
    ), { numRuns: 200 });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  assert.equal(seen.size, 6, "every hook outcome was met with and without another running run");
});
