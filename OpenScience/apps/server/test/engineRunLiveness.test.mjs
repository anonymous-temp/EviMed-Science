// Whether an engine job's conversation can still read its result (repair list 2026-12-16 #11): the gateway refuses the
// job's model calls when it cannot, which ends the job and frees the engine's slot.
import assert from "node:assert/strict";
import test from "node:test";
import { createEngineRunLiveness, ENGINE_RUN_GRACE_MS } from "../src/engineRunLiveness.mjs";

const NOW = Date.parse("2026-12-16T17:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();

function fixture({ runs = [], user = { id: "user-1" }, projectError = null, listError = null } = {}) {
  const reads = { users: 0, lists: 0 };
  let clock = NOW;
  const store = {
    async userById(id) { reads.users += 1; return id === "user-1" ? user : null; },
    async requireProject(_user, projectId) {
      if (projectError) throw projectError;
      return { id: projectId };
    },
  };
  const agentRuns = { async list() { reads.lists += 1; if (listError) throw listError; return runs; } };
  const live = createEngineRunLiveness({ store, agentRuns, now: () => clock });
  return { live, reads, runs, advance(ms) { clock += ms; } };
}
const caller = (runId = "run_a") => ({ userId: "user-1", projectId: "project-1", runId });

test("a running run, an unknown run and a credential without a run are live; the store is not asked without a run", async () => {
  const f = fixture({ runs: [{ id: "run_a", sessionId: "s1", status: "running" }] });
  assert.equal(await f.live(caller()), true);
  assert.equal(await f.live(caller("run_unknown")), true, "an attributed or older run the ledger does not hold is never refused");
  const lists = f.reads.lists;
  assert.equal(await f.live({ userId: "user-1", projectId: "project-1", runId: null }), true);
  assert.equal(f.reads.lists, lists);
});

test("a finished run is live for the grace window and ended after it; ended stays ended", async () => {
  const runs = [{ id: "run_a", sessionId: "s1", status: "failed", finishedAt: ago(ENGINE_RUN_GRACE_MS - 60_000) }];
  const f = fixture({ runs });
  assert.equal(await f.live(caller()), true, "inside the grace window");
  f.advance(2 * 60_000);
  assert.equal(await f.live(caller()), false, "past it");
  runs[0].status = "running";
  assert.equal(await f.live(caller()), false, "a conversation that was over is not revived for this job");
});

test("the dispatch id names the run too, as the usage ledger does", async () => {
  const f = fixture({ runs: [{ id: "run_a", dispatchId: "dispatch_a", sessionId: "s1", status: "succeeded", finishedAt: ago(3 * ENGINE_RUN_GRACE_MS) }] });
  assert.equal(await f.live(caller("dispatch_a")), false);
});

test("a continuation keeps the job: another run of the same conversation that is running (an interrupted run continued)", async () => {
  const f = fixture({ runs: [
    { id: "run_a", sessionId: "s1", status: "failed", finishedAt: ago(3 * ENGINE_RUN_GRACE_MS) },
    { id: "run_b", sessionId: "s1", status: "running" },
    { id: "run_c", sessionId: "s2", status: "running" },
  ] });
  assert.equal(await f.live(caller("run_a")), true);
});

test("another conversation's live run does not keep a job whose own conversation is over", async () => {
  const f = fixture({ runs: [
    { id: "run_a", sessionId: "s1", status: "canceled", finishedAt: ago(3 * ENGINE_RUN_GRACE_MS) },
    { id: "run_c", sessionId: "s2", status: "running" },
  ] });
  assert.equal(await f.live(caller("run_a")), false);
});

test("a deleted account, a deleted project and a removed conversation end the job", async () => {
  assert.equal(await fixture({ user: null }).live(caller()), false);
  const missing = Object.assign(new Error("Project not found."), { status: 404 });
  assert.equal(await fixture({ projectError: missing }).live(caller()), false);
  const removed = fixture({ runs: [{ id: "run_a", sessionId: "s1", status: "running", deleted: true }] });
  assert.equal(await removed.live(caller()), false);
});

test("a store that cannot answer stops nothing (counterexample to failing closed)", async () => {
  assert.equal(await fixture({ projectError: Object.assign(new Error("disk"), { status: 500 }) }).live(caller()), true);
  assert.equal(await fixture({ listError: new Error("ledger unreadable") }).live(caller()), true);
});

test("a live answer is read once a minute, not on each of a job's model calls", async () => {
  const f = fixture({ runs: [{ id: "run_a", sessionId: "s1", status: "running" }] });
  for (let i = 0; i < 20; i += 1) assert.equal(await f.live(caller()), true);
  assert.equal(f.reads.lists, 1);
  f.advance(61_000);
  await f.live(caller());
  assert.equal(f.reads.lists, 2);
});
