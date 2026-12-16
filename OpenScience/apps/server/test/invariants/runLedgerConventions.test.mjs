// Run-ledger invariants the register held by convention (E7-SM-RUN, E7-O2, E7-O3, E7-U3, E7-U10), closed on 2026-12-12 against the
// real `AgentRunStore` on temporary projects. Each test drives the store's public methods and reads the bytes it wrote back; nothing
// here reads source text. Where the register's statement is wider than what the code does, the test pins the exact behaviour and the
// register row says so (`scope`, `counterexample`).
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRunStore } from "../../src/agentRuns.mjs";
import { rng } from "./modelChecker.mjs";

const T0 = Date.parse("2026-12-11T03:00:00.000Z");
const TERMINALS = [
  { status: "succeeded", artifacts: [], verification: "unchecked" },
  { status: "failed", errorCode: "runtime_stopped", artifacts: [] },
  { status: "canceled", errorCode: "runtime_canceled", artifacts: [] },
];
/** Ledger events that are gauges: `serializeNext` keeps only the newest per run within the tail segment (agentRuns.mjs serializeNext). */
const GAUGES = new Set(["progress", "native-workflow", "learning"]);

/** A temporary project and a store factory over it (the shape `runLifecycle.test.mjs` uses). */
async function fixture(name, options = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), `conv-${name}-`));
  const project = { id: `conv-${name}`, userId: "conv-researcher", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const binding = (/** @type {string} */ sessionId) => ({ sessionId, mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0", runtimeAgent: "evimed-adr-analysis" });
  let clock = T0;
  /** @type {AgentRunStore[]} */
  const stores = [];
  const make = () => {
    const store = new AgentRunStore({ get: async (/** @type {any} */ _project, /** @type {string} */ id) => binding(id) }, {
      model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 3_600_000,
      now: () => new Date(clock += 1_000), stopKernelTurn: async () => {}, readSessionStatus: async () => "idle", ...options,
    });
    stores.push(store);
    return store;
  };
  const route = (/** @type {string} */ sessionId) => ({ sessionId, effectiveAgentId: "adr-analysis", effectiveAgentVersion: "1.0.0", effectiveRuntimeAgent: "evimed-adr-analysis" });
  return {
    project, binding, make, route,
    dispatch: (/** @type {AgentRunStore} */ store, /** @type {string} */ sessionId, /** @type {string} */ dispatchId) =>
      store.dispatch(project, { ...route(sessionId), dispatchId }, async () => ({ accepted: true })),
    /** Every segment's events in replay order, and the segment names. */
    segments: async () => {
      const names = (await readdir(project.metaDir)).filter((file) => /^runs(\.\d{6})?\.jsonl$/.test(file)).sort((a, b) => (a === "runs.jsonl" ? -1 : b === "runs.jsonl" ? 1 : a.localeCompare(b)));
      const events = [];
      for (const file of names) {
        const text = await readFile(path.join(project.metaDir, file), "utf8");
        for (const line of text.split("\n").filter(Boolean)) events.push(JSON.parse(line));
      }
      return { names, events };
    },
    close: async () => {
      for (const store of stores) await store.closeAll().catch(() => {});
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test("E7-SM-RUN for any interleaving of dispatches, settlements and a shutdown, every run has exactly one `finished` event once it is terminal and none while it runs (real store, 24 seeded schedules)", async () => {
  let terminalRuns = 0;
  for (let seed = 1; seed <= 24; seed += 1) {
    const f = await fixture(`smrun-${seed}`);
    try {
      const random = rng(7_000 + seed);
      const store = f.make();
      /** @type {string[]} */
      const runIds = [];
      const operations = [];
      for (let step = 0; step < 10; step += 1) {
        const pick = random();
        if (pick < 0.45 || !runIds.length) {
          const session = `ses_${Math.floor(random() * 3)}`;
          operations.push(f.dispatch(store, session, `d-${seed}-${step}`).then((run) => { runIds.push(run.id); }, (error) => {
            // The only refusal a dispatch may meet here: its session already has a running run.
            assert.equal(error.code, "agent_run_active", `seed ${seed}: dispatch refused with ${error.code}`);
          }));
        } else {
          const id = runIds[Math.floor(random() * runIds.length)];
          const terminal = TERMINALS[Math.floor(random() * TERMINALS.length)];
          operations.push(store.finishInternal(f.project, id, terminal));
        }
        if (random() < 0.5) await Promise.all(operations.splice(0));
      }
      await Promise.all(operations);
      const check = async (/** @type {string} */ when) => {
        const { events } = await f.segments();
        const runs = await store.list(f.project);
        for (const run of runs) {
          const finished = events.filter((event) => event.event === "finished" && event.id === run.id).length;
          assert.equal(finished, run.status === "running" ? 0 : 1, `seed ${seed} ${when}: run ${run.id} is ${run.status} with ${finished} finished events`);
        }
        return runs;
      };
      await check("mid-way");
      // A shutdown ends every running run (closeAll), through the same funnel.
      await store.closeAll();
      const runs = await check("after shutdown");
      assert.ok(runs.length > 0 && runs.every((run) => run.status !== "running"), `seed ${seed}: a run is left running after shutdown`);
      terminalRuns += runs.length;
    } finally { await f.close(); }
  }
  assert.ok(terminalRuns >= 24, `only ${terminalRuns} runs were checked`);
});

test("E7-O2 under segment rotation, every write only appends: the non-gauge events before a write are a prefix of those after it, and the segments are runs.jsonl then runs.000001… with no gap (real store, maxBytes 4096)", async () => {
  let writes = 0;
  let rotated = 0;
  for (let seed = 1; seed <= 6; seed += 1) {
    const f = await fixture(`o2-${seed}`, { maxBytes: 4096, ledgerRotationEnabled: true });
    try {
      const random = rng(9_000 + seed);
      const store = f.make();
      /** @type {string[]} */
      const runIds = [];
      let before = (await f.segments()).events;
      for (let step = 0; step < 18; step += 1) {
        const pick = random();
        const running = (await store.list(f.project)).filter((run) => run.status === "running").map((run) => run.id);
        if (pick < 0.4 || !runIds.length) {
          const run = await f.dispatch(store, `ses_${step}`, `o2-${seed}-${step}`);
          runIds.push(run.id);
        } else if (pick < 0.7 && running.length) {
          await store.finishInternal(f.project, running[Math.floor(random() * running.length)], TERMINALS[Math.floor(random() * 3)]);
        } else if (pick < 0.85) {
          await store.recordBaseline(f.project, runIds[Math.floor(random() * runIds.length)], `cursor-${step}`).catch(() => null);
        } else {
          await store.appendQualityNotices(f.project, runIds[Math.floor(random() * runIds.length)], [{ code: "run_stall_observed", text: "x", detail: "x" }], { unchecked: false }).catch(() => null);
        }
        const { names, events: after } = await f.segments();
        assert.equal(names[0], "runs.jsonl");
        names.slice(1).forEach((name, index) => assert.equal(name, `runs.${String(index + 1).padStart(6, "0")}.jsonl`, `seed ${seed}: segments ${names.join(",")}`));
        rotated = Math.max(rotated, names.length - 1);
        const durable = (/** @type {any[]} */ list) => list.filter((event) => !GAUGES.has(event.event));
        const was = durable(before);
        const now = durable(after);
        assert.ok(now.length >= was.length, `seed ${seed} step ${step}: the ledger lost events`);
        assert.deepEqual(now.slice(0, was.length), was, `seed ${seed} step ${step}: a write changed an earlier event`);
        writes += 1;
        before = after;
      }
    } finally { await f.close(); }
  }
  assert.ok(writes >= 100, `${writes} writes`);
  assert.ok(rotated >= 1, "no segment was ever rotated: the density half of the property was not exercised");
});

test("E7-O2 the privacy redactions are the declared exceptions: removing a conversation's source keeps every segment name and every run's lifecycle (status, code, start and finish) (real store)", async () => {
  const f = await fixture("o2-erase", { maxBytes: 4096, ledgerRotationEnabled: true });
  try {
    const store = f.make();
    for (let index = 0; index < 8; index += 1) {
      const run = await f.dispatch(store, `ses_${index % 3}`, `erase-${index}`);
      await store.appendQualityNotices(f.project, run.id, [{ code: "run_stall_observed", text: "source words", detail: "source words" }], { unchecked: false });
      await store.finishInternal(f.project, run.id, TERMINALS[index % 3]);
    }
    const lifecycle = async () => (await store.list(f.project)).map((run) => [run.id, run.status, run.errorCode, run.startedAt, run.finishedAt]);
    const beforeRuns = await lifecycle();
    const { names: beforeNames, events: beforeEvents } = await f.segments();
    assert.ok(beforeNames.length > 1, "the fixture rotated");
    const removed = await store.removeConversationSource(f.project, ["ses_1"]);
    assert.ok(removed.length >= 2, "the redaction touched runs");
    const after = await f.segments();
    assert.deepEqual(after.names, beforeNames, "segment boundaries are kept");
    assert.deepEqual(await lifecycle(), beforeRuns, "no run's lifecycle moved");
    assert.ok(!after.events.some((event) => event.event === "notice" && removed.includes(event.id) && event.deleted !== true), "the source-only notices were removed (the exception is real)");
    // Control: the prefix check of the append-only test fails across this rewrite, so that test can see a rewrite when one happens.
    const durable = (/** @type {any[]} */ list) => list.filter((event) => !GAUGES.has(event.event));
    assert.notDeepEqual(durable(after.events).slice(0, durable(beforeEvents).length), durable(beforeEvents));
  } finally { await f.close(); }
});

test("E7-O3 a ledger holding several terminals for one run folds to the earliest stamped finish (file order breaks ties) and is flagged as a conflict, whatever order they were written in (real store, 40 seeded ledgers)", async () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const f = await fixture(`o3-${seed}`);
    try {
      const random = rng(11_000 + seed);
      const writer = f.make();
      // The writer stays open: closing a project cancels its running runs, which would add a terminal of the store's own.
      const run = await f.dispatch(writer, "ses_o3", `o3-${seed}`);
      // Two to four terminals, as two writers with two clocks would leave them; times may tie.
      const count = 2 + Math.floor(random() * 3);
      const written = Array.from({ length: count }, () => {
        const terminal = TERMINALS[Math.floor(random() * 3)];
        return { event: "finished", id: run.id, status: terminal.status, errorCode: terminal.errorCode ?? null,
          finishedAt: new Date(T0 + 3_600_000 + Math.floor(random() * 4) * 60_000).toISOString(), durationMs: 1, artifacts: [] };
      });
      await appendFile(path.join(f.project.metaDir, "runs.jsonl"), `${written.map((event) => JSON.stringify(event)).join("\n")}\n`);
      const folded = (await f.make().list(f.project)).find((item) => item.id === run.id);
      const earliest = Math.min(...written.map((event) => Date.parse(event.finishedAt)));
      const winner = written.find((event) => Date.parse(event.finishedAt) === earliest);
      assert.deepEqual([folded.status, folded.errorCode ?? null, folded.finishedAt], [winner.status, winner.errorCode, winner.finishedAt], `seed ${seed}`);
      const distinct = new Set(written.map((event) => `${event.status}/${event.errorCode}`)).size;
      assert.equal(Boolean(folded.terminalConflict), distinct > 1, `seed ${seed}: a disagreement is flagged exactly when the outcomes differ`);
    } finally { await f.close(); }
  }
});

test("E7-O3 counterexample to 'first written wins': a terminal written first but stamped later loses to one written second and stamped earlier", async () => {
  const f = await fixture("o3-cx");
  try {
    const writer = f.make();
    const run = await f.dispatch(writer, "ses_cx", "o3-cx");
    await appendFile(path.join(f.project.metaDir, "runs.jsonl"), [
      { event: "finished", id: run.id, status: "failed", errorCode: "runtime_stopped", finishedAt: "2026-12-11T05:00:00.000Z", durationMs: 1, artifacts: [] },
      { event: "finished", id: run.id, status: "succeeded", errorCode: null, finishedAt: "2026-12-11T04:00:00.000Z", durationMs: 1, artifacts: [] },
    ].map((event) => `${JSON.stringify(event)}\n`).join(""));
    const folded = (await f.make().list(f.project)).find((item) => item.id === run.id);
    assert.deepEqual([folded.status, folded.terminalConflict], ["succeeded", true], "the earlier stamp wins; the order of writing does not");
  } finally { await f.close(); }
});

test("E7-U3 concurrent dispatches on one session leave exactly one running run there; the rest are refused agent_run_active (real store, 20 seeded bursts)", async () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const f = await fixture(`u3-${seed}`);
    try {
      const store = f.make();
      const burst = 2 + (seed % 5);
      const results = await Promise.allSettled(Array.from({ length: burst }, (_, index) => f.dispatch(store, "ses_one", `u3-${seed}-${index}`)));
      const accepted = results.filter((result) => result.status === "fulfilled");
      const refused = results.filter((result) => result.status === "rejected");
      assert.equal(accepted.length, 1, `seed ${seed}: ${accepted.length} runs accepted`);
      for (const result of refused) assert.equal(/** @type {any} */ (result).reason.code, "agent_run_active");
      assert.equal((await store.list(f.project)).filter((run) => run.sessionId === "ses_one" && run.status === "running").length, 1);
    } finally { await f.close(); }
  }
});

test("E7-U3 counterexample (open): a native kernel turn reserved on a session whose dispatched run is still running makes a second running run on that session", async () => {
  // `#reserveOnce` refuses a second run only when `!nativeTurn` (agentRuns.mjs: `if (active && !adopted && !nativeTurn) throw …`);
  // `adoptRuntimeTurns` reserves every kernel turn it reads this way. The ledger then holds two running runs on one session until
  // the monitor ends one, which is why late usage is attributed by interval (C-04/C-20) and not by "the" active run.
  // When this assertion fails, the guard has been tightened: promote E7-U3 to enforcement test and delete this witness.
  const f = await fixture("u3-native");
  try {
    const store = f.make();
    await f.dispatch(store, "ses_native", "u3-native");
    const { run } = await store.reserveRun(f.project, f.binding("ses_native"), { baselineCursor: null, nativeTurn: { startSeq: 10, userSeq: 11 }, kernelRequestIds: ["req_native_1"] });
    assert.equal(run?.status, "running");
    const running = (await store.list(f.project)).filter((item) => item.sessionId === "ses_native" && item.status === "running");
    assert.equal(running.length, 2, "the counterexample no longer reproduces: one active run per session now holds for native turns too");
  } finally { await f.close(); }
});

test("E7-U10 concurrent dispatches on distinct sessions never retain more than maxRuns runs in a project (real store, maxRuns 1..4, 12 bursts)", async () => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const maxRuns = 1 + (seed % 4);
    const f = await fixture(`u10-${seed}`, { maxRuns });
    try {
      const store = f.make();
      const burst = maxRuns + 3;
      const results = await Promise.allSettled(Array.from({ length: burst }, (_, index) => f.dispatch(store, `ses_${index}`, `u10-${seed}-${index}`)));
      const accepted = results.filter((result) => result.status === "fulfilled").length;
      assert.equal(accepted, maxRuns, `seed ${seed}: ${accepted} accepted with maxRuns ${maxRuns}`);
      for (const result of results) if (result.status === "rejected") assert.equal(/** @type {any} */ (result).reason.code, "agent_run_limit_reached");
      // A settled run still counts: the limit is on retained runs, not on running ones.
      const [first] = await store.list(f.project);
      await store.finishInternal(f.project, first.id, TERMINALS[1]);
      await assert.rejects(f.dispatch(store, "ses_late", `u10-${seed}-late`), { code: "agent_run_limit_reached" });
      assert.equal((await store.list(f.project)).length, maxRuns);
    } finally { await f.close(); }
  }
});
