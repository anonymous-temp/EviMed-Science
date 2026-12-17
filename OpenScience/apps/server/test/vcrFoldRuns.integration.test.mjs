// A VCR study's running run mark leaves `running` within one pass after its run is terminal in the ledger, whether or not the finished
// hook ever came (E7 C-01): every pass folds the marks against the ledger, as GEO's orchestrator does; a hook that arrives after the
// fold changes nothing.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import fc from "fast-check";
import pg from "pg";
import { VCR_STEPS } from "@evimed/domain";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { VcrStore } from "../src/vcrStore.mjs";
import { VcrJobs } from "../src/vcrJobs.mjs";
import { VcrOrchestrator } from "../src/vcrOrchestrator.mjs";
import { seedVcrCatalogue } from "../src/vcrService.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

/** @type {ControlPlaneDatabase} */
let database;
/** @type {VcrStore} */
let store;
/** @type {pg.Client | null} */
let admin = null;
let isolatedName = "";
let scratch = "";

before(async () => {
  if (!databaseUrl) return;
  // Its own database: the VCR schema is shared state, and this suite creates studies freely.
  const source = new URL(databaseUrl);
  isolatedName = `${decodeURIComponent(source.pathname.slice(1))}_vcrfold_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${isolatedName}"`);
  source.pathname = `/${isolatedName}`;
  database = new ControlPlaneDatabase({ databaseUrl: source.href, databasePoolMax: 4, databaseConnectionTimeoutMs: 5_000 });
  store = new VcrStore({ database });
  await store.ready();
  await seedVcrCatalogue({ store });
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "vcr-fold-"));
});

after(async () => {
  await database?.close().catch(() => {});
  if (scratch) await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS "${isolatedName}" WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
});

const config = () => ({ vcrEnabled: true, vcrAudience: "all", vcrJobCpuSeconds: 600, vcrStudyCpuBudget: 1_000_000, vcrMaxConcurrentJobs: 4, vcrLeaseMs: 900_000, vcrDataPlaneDir: scratch });

/** The orchestrator with the ledger it reads: `ledger` maps a run id to its record. */
function compose(/** @type {Map<string, any>} */ ledger) {
  const dispatched = /** @type {any[]} */ ([]);
  const engine = { configured: () => false };
  const jobs = new VcrJobs({ store, config: config(), engine });
  const orchestrator = new VcrOrchestrator({
    store, jobs, config: config(),
    dispatchRun: async (/** @type {any} */ input) => {
      dispatched.push(input);
      const runId = `run_${randomUUID().slice(0, 8)}`;
      ledger.set(runId, { id: runId, dispatchId: input.dispatchId, status: "running", dispatchStatus: "accepted" });
      return { runId, sessionId: `ses_${dispatched.length}` };
    },
    runStatus: async ({ runId }) => ledger.get(runId) ?? null,
  });
  return { orchestrator, dispatched };
}

test("C-01 for any terminal outcome, a running mark whose run ended without a hook leaves running within one pass, and a late hook changes nothing (fast-check)", options, async () => {
  let cases = 0;
  await fc.assert(fc.asyncProperty(fc.constantFrom("succeeded", "failed", "canceled"), fc.boolean(), async (status, lateHook) => {
    cases += 1;
    const ledger = new Map();
    const { orchestrator, dispatched } = compose(ledger);
    const study = await store.createStudy({ userId: `u_fold_${cases}`, projectId: `prj_fold_${cases}`, name: `Fold ${cases}`,
      question: "单臂 II 期能不能用外部对照？", dataTier: "T0" });
    for (const step of VCR_STEPS) await store.setStep(study.id, step, { requested: true });
    await orchestrator.advance(study.id);
    assert.equal(dispatched.length, 1, "the definition run went out");
    const [mark] = await store.rows(`SELECT * FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND kind = 'run'`, [study.id]);
    assert.equal(mark.state, "running");
    // The run ends; the process that would have run the hook is gone.
    ledger.set(mark.run_id, { ...ledger.get(mark.run_id), status });
    await orchestrator.advance(study.id);
    const [folded] = await store.rows(`SELECT state, run_id, detail FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND key = $2`, [study.id, mark.key]);
    // Folded in this pass: the ended run no longer holds the mark. The same pass may send the step again (a definition run that wrote
    // no definition is tried again), which is a new run on the mark, not the old one left running.
    assert.ok(!(folded.state === "running" && folded.run_id === mark.run_id), "one pass folds the mark against the ledger");
    assert.equal(folded.detail.runStatus, status);
    assert.ok(folded.state !== "running" || dispatched.length === 2, "a mark still running holds the run the same pass sent again");
    if (lateHook) {
      await orchestrator.onRunFinished({ userId: study.userId, id: study.projectId }, { id: mark.run_id, dispatchId: mark.dispatch_id, status });
      const [again] = await store.rows(`SELECT state, run_id FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND key = $2`, [study.id, mark.key]);
      assert.deepEqual([again.state, again.run_id], [folded.state, folded.run_id], "a late hook for the folded run changes nothing");
    }
    assert.equal(orchestrator.counters.runsFolded, 1);
    // Each case is a study on PostgreSQL through two passes of the real orchestrator; 60 cover every outcome with and without a late hook.
  }), { numRuns: 60 });
  assert.equal(cases, 60);
});

test("C-01 a mark whose run the ledger still has running, or cannot read, stays running", options, async () => {
  const ledger = new Map();
  const { orchestrator } = compose(ledger);
  const study = await store.createStudy({ userId: "u_fold_open", projectId: "prj_fold_open", name: "Fold open", question: "外部对照可行吗？", dataTier: "T0" });
  for (const step of VCR_STEPS) await store.setStep(study.id, step, { requested: true });
  await orchestrator.advance(study.id);
  const [mark] = await store.rows(`SELECT * FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND kind = 'run'`, [study.id]);
  await orchestrator.advance(study.id);
  assert.equal((await store.rows(`SELECT state FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND key = $2`, [study.id, mark.key]))[0].state, "running");
  ledger.delete(mark.run_id);
  await orchestrator.advance(study.id);
  assert.equal((await store.rows(`SELECT state FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND key = $2`, [study.id, mark.key]))[0].state, "running");
});
