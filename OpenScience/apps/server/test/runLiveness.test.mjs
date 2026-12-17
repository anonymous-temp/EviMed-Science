// Liveness (owner principle, 2026-12-10): every wait has a deadline, every retry a bound and a growing pause, and a run can never stay
// non-terminal for ever. Two kinds of proof here: properties over generated inputs for the deadline helpers, and exhaustive enumeration over
// the status vocabulary - the domain's transition tables and every short sequence of run-ledger events.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { RUN_PHASES, TERMINAL_RUN_PHASES, canTransition, transitionEvents } from "@evimed/domain";

import { AgentRunStore } from "../src/agentRuns.mjs";
import { DeadlineError, backoffSchedule, retryWithBackoff, withDeadline } from "../src/deadline.mjs";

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

// -- the deadline helpers --------------------------------------------------------------------------------------------

test("a deadline settles every wait: work that is quicker keeps its own outcome, work that is not is a DeadlineError (generated)", async () => {
  const random = prng(3);
  for (let count = 0; count < 200; count += 1) {
    const slow = random() < 0.5;
    const fails = random() < 0.3;
    const work = new Promise((resolve, reject) => setTimeout(() => (fails ? reject(new Error("boom")) : resolve("ok")), slow ? 60 : 1));
    // Well-separated from the deadline, so the case is not a race.
    const outcome = await withDeadline(work, 25, "test_deadline").then((value) => ({ value }), (error) => ({ error }));
    if (slow) {
      assert.ok(outcome.error instanceof DeadlineError, "a wait past its deadline ends in a DeadlineError");
      assert.equal(/** @type {any} */ (outcome.error).code, "test_deadline");
    } else if (fails) {
      assert.equal(/** @type {any} */ (outcome.error)?.message, "boom", "work that failed in time keeps its own error");
    } else {
      assert.equal(outcome.value, "ok");
    }
  }
  assert.throws(() => withDeadline(Promise.resolve(), 0), RangeError, "a deadline of nothing is a mistake, not a wait without an end");
});

test("a work function is told when its deadline passes, so a request that supports it is cancelled", async () => {
  let aborted = false;
  await assert.rejects(withDeadline((signal) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }); }), 20, "x"), DeadlineError);
  assert.equal(aborted, true);
});

test("a retry has a bound and a growing pause, and a non-retryable error is not retried (generated)", async () => {
  const random = prng(5);
  for (let count = 0; count < 300; count += 1) {
    const attempts = 1 + Math.floor(random() * 5);
    const failures = Math.floor(random() * 7);
    const retryableError = random() < 0.8;
    /** @type {number[]} */ const pauses = [];
    let calls = 0;
    const outcome = await retryWithBackoff(async () => {
      calls += 1;
      if (calls <= failures) throw Object.assign(new Error("again"), { retryable: retryableError });
      return "done";
    }, { attempts, baseMs: 100, maxMs: 800, retryable: (error) => /** @type {any} */ (error).retryable === true, sleep: async (ms) => { pauses.push(ms); } })
      .then((value) => ({ value }), (error) => ({ error }));
    assert.ok(calls <= attempts, "never more tries than the bound");
    const succeeds = retryableError ? failures < attempts : failures === 0;
    assert.equal("value" in outcome, succeeds, JSON.stringify({ attempts, failures, retryableError }));
    for (let index = 1; index < pauses.length; index += 1) assert.ok(pauses[index] >= pauses[index - 1], "the pauses do not shrink");
    assert.ok(pauses.every((ms) => ms <= 800), "and are bounded");
    if (!retryableError) assert.equal(pauses.length, 0, "a refusal is not slept on");
  }
  assert.deepEqual(backoffSchedule(5, { baseMs: 500, maxMs: 2000 }), [500, 1000, 2000, 2000]);
  assert.deepEqual(backoffSchedule(1), []);
});

// -- the status vocabulary, enumerated --------------------------------------------------------------------------------

const TABLES = /** @type {const} */ (["run", "planItem", "evidence"]);
/** Every state a table names, from or to. @param {"run" | "planItem" | "evidence"} table */
function statesOf(table) {
  const states = new Set(table === "run" ? RUN_PHASES : []);
  const frontier = table === "run" ? [...RUN_PHASES] : table === "planItem" ? ["planned"] : ["queued"];
  while (frontier.length) {
    const from = /** @type {string} */ (frontier.pop());
    states.add(from);
    for (const event of transitionEvents(table, from)) {
      const next = nextOf(table, from, event);
      if (!states.has(next)) { states.add(next); frontier.push(next); }
    }
  }
  return [...states];
}
/** @param {"run" | "planItem" | "evidence"} table @param {string} from @param {string} event */
function nextOf(table, from, event) {
  // `transition` throws on an illegal move; here every event came from `transitionEvents`, so it is legal.
  assert.ok(canTransition(table, from, event));
  return transitionOf(table, from, event);
}
import { transition as transitionOf } from "@evimed/domain";

test("run lifecycle: nothing leaves a terminal phase, and every phase reaches one in a bounded number of events (exhaustive)", () => {
  for (const table of TABLES) {
    const states = statesOf(table);
    const sinks = states.filter((state) => transitionEvents(table, state).length === 0);
    assert.ok(sinks.length > 0, `${table}: a lifecycle with no end has no liveness`);
    if (table === "run") assert.deepEqual([...sinks].sort(), [...TERMINAL_RUN_PHASES].sort(), "the run table's sinks are exactly the terminal phases");
    for (const sink of sinks) for (const event of ["progress", "deliver", "accept", "fail", "cancel", "degrade", "repair", "submit", "ready", "verify"]) {
      assert.equal(canTransition(table, sink, event), false, `${table}: ${sink} --${event}--> leaves a terminal state`);
    }
    // Breadth-first: the shortest way from each state to a sink, at most as long as the table has states.
    for (const start of states) {
      let layer = new Set([start]);
      let steps = 0;
      const seen = new Set(layer);
      while (![...layer].some((state) => sinks.includes(state))) {
        const next = new Set();
        for (const state of layer) for (const event of transitionEvents(table, state)) {
          const to = nextOf(table, state, event);
          if (!seen.has(to)) { seen.add(to); next.add(to); }
        }
        assert.ok(next.size > 0, `${table}: ${start} cannot reach a terminal state`);
        layer = next;
        steps += 1;
        assert.ok(steps <= states.length, `${table}: ${start} takes more events than the table has states`);
      }
    }
  }
});

// -- the ledger's own fold, every short sequence of events ---------------------------------------------------------------

const AT = "2026-12-10T10:00:00.000Z";
const LATER = "2026-12-10T10:05:00.000Z";
const started = (/** @type {boolean} */ pending) => ({
  event: "started", id: "run_a", dispatchId: "d_a", dispatchStatus: "dispatching", kernelRequestIds: ["req_a"], sessionId: "ses_a", mode: "open-domain",
  agentId: null, agentVersion: null, runtimeAgent: null, effectiveAgentId: null, effectiveAgentVersion: null, effectiveRuntimeAgent: null,
  effectiveRouteReason: null, model: "deepseek/deepseek-v4-flash", question: "q", createdAt: AT, accountCreatedAt: null, startedAt: AT,
  ...(pending ? { baselinePending: true } : { baselineCursor: null }),
});
const ALPHABET = /** @type {Record<string, any>} */ ({
  accepted: { event: "dispatch", id: "run_a", status: "accepted" },
  unknown: { event: "dispatch", id: "run_a", status: "unknown" },
  rejected: { event: "dispatch", id: "run_a", status: "rejected" },
  baseline: { event: "baseline", id: "run_a", baselineCursor: null },
  progress: { event: "progress", id: "run_a", messages: 1, toolCalls: 0, at: LATER },
  notice: { event: "notice", id: "run_a", qualityNotices: [] },
  succeeded: { event: "finished", id: "run_a", status: "succeeded", errorCode: null, artifacts: [], finishedAt: LATER, durationMs: 300000 },
  failed: { event: "finished", id: "run_a", status: "failed", errorCode: "dispatch_timeout", artifacts: [], finishedAt: LATER, durationMs: 300000 },
  canceled: { event: "finished", id: "run_a", status: "canceled", errorCode: "runtime_canceled", artifacts: [], finishedAt: LATER, durationMs: 300000 },
});
const NAMES = Object.keys(ALPHABET);
const TERMINAL = new Set(["succeeded", "failed", "canceled"]);

test("run ledger: over every sequence of up to three events after a start, a terminal run never becomes running again, and one `finished` ends any run (exhaustive)", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-run-liveness-"));
  const project = { id: "p1", userId: "u1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const ledger = path.join(project.metaDir, "runs.jsonl");
  /** Folds one sequence the way a reader does, or null where the ledger refuses it as corrupt. @param {any[]} events */
  const fold = async (events) => {
    await writeFile(ledger, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
    const store = new AgentRunStore({ get: async () => null }, { model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 60_000 });
    try { return (await store.list(project)).find((run) => run.id === "run_a") ?? null; } catch { return null; }
  };
  let folded = 0;
  let reachedTerminal = 0;
  try {
    for (const pending of [false, true]) {
      /** @param {string[]} names */
      const visit = async (names) => {
        const events = [started(pending), ...names.map((name) => ALPHABET[name])];
        const run = await fold(events);
        if (run) {
          folded += 1;
          // From any state a run reaches by these events, one more `finished` ends it.
          const ended = await fold([...events, ALPHABET.canceled]);
          assert.ok(ended && ended.status !== "running", `${names.join(",")}: a cancel ends the run`);
          reachedTerminal += 1;
          // A terminal run stays terminal under every further event that the ledger accepts.
          if (TERMINAL.has(run.status)) for (const more of NAMES) {
            const after = await fold([...events, ALPHABET[more]]);
            if (after) assert.ok(TERMINAL.has(after.status), `${names.join(",")} then ${more}: a terminal run is running again`);
          }
        }
        if (names.length < 3) for (const name of NAMES) await visit([...names, name]);
      };
      await visit([]);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  // No vacuous truth: sequences were folded, and they ended.
  assert.ok(folded > 100, `only ${folded} sequences folded`);
  assert.equal(reachedTerminal, folded);
});
