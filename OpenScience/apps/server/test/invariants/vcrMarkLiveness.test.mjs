// A VCR running mark leaves `running` without any in-process hook (E7-SM-VCR-MARK) and names a running run up to one worker pass
// (E7-X5): the worker's own `tick()` folds every active study's marks against the run ledger (C-01), and the active-study cursor
// reaches every study within ⌈studies / page⌉ + 1 pages, so no study waits forever behind others. Real `VcrStore` and
// `VcrOrchestrator` on a PostgreSQL database of this suite's own (the shape `vcrFoldRuns.integration.test.mjs` uses), 2026-12-12.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import fc from "fast-check";
import pg from "pg";
import { VCR_STEPS } from "@evimed/domain";
import { ControlPlaneDatabase } from "../../src/controlPlaneDatabase.mjs";
import { VcrStore } from "../../src/vcrStore.mjs";
import { VcrJobs } from "../../src/vcrJobs.mjs";
import { VcrOrchestrator } from "../../src/vcrOrchestrator.mjs";
import { seedVcrCatalogue } from "../../src/vcrService.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) { const parsed = new URL(databaseUrl); assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)); assert.match(parsed.pathname, /evimed_test/); }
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
  const source = new URL(databaseUrl);
  isolatedName = `${decodeURIComponent(source.pathname.slice(1))}_invmark_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${isolatedName}"`);
  source.pathname = `/${isolatedName}`;
  database = new ControlPlaneDatabase({ databaseUrl: source.href, databasePoolMax: 4, databaseConnectionTimeoutMs: 5_000 });
  store = new VcrStore({ database });
  await store.ready();
  await seedVcrCatalogue({ store });
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "inv-vcr-mark-"));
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
let studies = 0;
const newStudy = async () => {
  studies += 1;
  const study = await store.createStudy({ userId: `u_mark_${studies}`, projectId: `prj_mark_${studies}`, name: `Mark ${studies}`, question: "单臂 II 期能不能用外部对照？", dataTier: "T0" });
  for (const step of VCR_STEPS) await store.setStep(study.id, step, { requested: true });
  return study;
};

test("E7-SM-VCR-MARK/E7-X5 the worker's tick alone, with no finished hook, takes every ended run off its running mark in one pass, for any mix of outcomes across studies (real PostgreSQL, fast-check)", options, async () => {
  let marks = 0;
  let endedBefore = 0;
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom("succeeded", "failed", "canceled", "running"), { minLength: 1, maxLength: 4 }), async (outcomes) => {
    const ledger = new Map();
    let sent = 0;
    const orchestrator = new VcrOrchestrator({
      store, jobs: new VcrJobs({ store, config: config(), engine: { configured: () => false } }), config: config(),
      dispatchRun: async (/** @type {any} */ input) => {
        sent += 1;
        const runId = `run_${randomUUID().slice(0, 8)}`;
        ledger.set(runId, { id: runId, dispatchId: input.dispatchId, status: "running", dispatchStatus: "accepted" });
        return { runId, sessionId: `ses_${sent}` };
      },
      runStatus: async ({ runId }) => ledger.get(runId) ?? null,
    });
    const created = [];
    for (const outcome of outcomes) {
      const study = await newStudy();
      await orchestrator.advance(study.id);
      const [mark] = await store.rows(`SELECT * FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND kind = 'run' AND state = 'running'`, [study.id]);
      assert.ok(mark, "a run went out and holds a running mark");
      created.push({ study, mark, outcome });
      if (outcome !== "running") ledger.set(mark.run_id, { ...ledger.get(mark.run_id), status: outcome });
    }
    // Control: before the pass, every ended run is still held by a running mark — the state the property must repair.
    for (const { study, mark, outcome } of created.filter((item) => item.outcome !== "running")) {
      const [held] = await store.rows(`SELECT state, run_id FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND key = $2`, [study.id, mark.key]);
      assert.deepEqual([held.state, held.run_id, ledger.get(held.run_id).status], ["running", mark.run_id, outcome]);
      endedBefore += 1;
    }
    // No hook is called. Only the worker's loop runs.
    await orchestrator.tick();
    for (const { study, mark, outcome } of created) {
      const [now] = await store.rows(`SELECT state, run_id FROM evimed_vcr.schedule_marks WHERE study_id = $1 AND key = $2`, [study.id, mark.key]);
      if (now.state === "running") {
        const named = ledger.get(now.run_id);
        assert.equal(named?.status, "running", `study ${study.id}: a running mark names a ${named?.status ?? "missing"} run after the pass (outcome ${outcome})`);
      }
      if (outcome === "running") assert.deepEqual([now.state, now.run_id], ["running", mark.run_id], "a mark whose run still runs is left alone");
      marks += 1;
    }
  }), { numRuns: 12 });
  assert.ok(marks >= 12 && endedBefore > 0, `${marks} marks, ${endedBefore} held an ended run before the pass`);
});

test("E7-SM-VCR-MARK the active-study cursor reaches every active study within ⌈n / page⌉ + 1 consecutive pages, from wherever it stands (real PostgreSQL)", options, async () => {
  const before = (await store.rows(`SELECT id FROM evimed_vcr.studies WHERE deleted_at IS NULL AND status = 'active'`)).length;
  for (let index = 0; index < 5; index += 1) await newStudy();
  const active = new Set((await store.rows(`SELECT id FROM evimed_vcr.studies WHERE deleted_at IS NULL AND status = 'active'`)).map((row) => String(row.id)));
  assert.ok(active.size >= before + 5);
  for (const page of [1, 2, 3, 4]) {
    for (let offset = 0; offset < 3; offset += 1) {
      for (let index = 0; index < offset; index += 1) await store.activeStudies(page);
      const seen = new Set();
      const bound = Math.ceil(active.size / page) + 1;
      for (let call = 0; call < bound; call += 1) for (const study of await store.activeStudies(page)) seen.add(String(study.id));
      assert.deepEqual([...active].filter((id) => !seen.has(id)), [], `page ${page}, offset ${offset}: a study was not reached in ${bound} pages`);
    }
  }
});
