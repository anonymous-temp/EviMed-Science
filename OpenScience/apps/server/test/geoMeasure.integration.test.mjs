// The measurement loop against PostgreSQL on the evimed_geo DDL and a fake
// probe host over real HTTP: rounds become jobs, jobs become answers,
// answers become facts, facts become errors and numbers. Everything real
// except the probe host, the model and the inclusion vendor.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { GeoMeasureStore } from "../src/geoMeasureStore.mjs";
import { GeoStore } from "../src/geoStore.mjs";
import { authorizeGeoConfirmation, previewGeoConfirmationAuthorization, revokeGeoConfirmation } from "../src/geoConfirmationAuthorization.mjs";
import { GEO_PROBE_BREAK_AFTER, enqueueRound, geoMeasureState, tickProbe } from "../src/geoProbeQueue.mjs";
import { GEO_JUDGE_VERSION, GeoJudge, tickParse } from "../src/geoJudge.mjs";
import { measureRound, netEffectRows, tickMetrics } from "../src/geoMetricsJob.mjs";
import { errorFingerprint, noteErrorAction, recordErrorsFromFacts, tickErrors } from "../src/geoErrors.mjs";
import { coverageKeyOf, roundCoverages } from "../src/geoCoverage.mjs";
import { migrateUsageLedger } from "../src/usagePersistence.mjs";
import { GEO_TABLES_FOR_TESTS, fakeModel, judgeCallParts, seedGeoProject, startFakeProbe, testClock } from "./helpers/geoMeasureFixtures.mjs";

// The child's script imports `./apps/server/src/...`: `pnpm test:server` runs from apps/server, and a child that cannot start left its test waiting on a lock and the file alive.
const REPOSITORY_ROOT = new URL("../../../", import.meta.url).pathname;

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = { skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

/** @type {ControlPlaneDatabase} */
let database;
/** @type {GeoMeasureStore} */
let store;
/** @type {string} */
let dataDir;
/** @type {pg.Client | null} */
let admin = null;
/** @type {string} */
let isolatedName = "";
/** @type {string} */
let isolatedUrl = "";

// Its own database: the queue is global (it leases any project's jobs, parses
// any project's answers) and each scenario starts from empty tables, so
// sharing a database with the other suites — node runs test files in
// parallel — would let each see, and truncate, the other's rows.
before(async () => {
  if (!databaseUrl) return;
  const source = new URL(databaseUrl);
  isolatedName = `${decodeURIComponent(source.pathname.slice(1))}_geomeasure_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  assert.match(isolatedName, /^evimed_test_[a-z0-9_]+$/);
  admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${isolatedName}"`);
  source.pathname = `/${isolatedName}`;
  isolatedUrl = source.href;
  database = new ControlPlaneDatabase({ databaseUrl: isolatedUrl, databasePoolMax: 6, databaseConnectionTimeoutMs: 2_000 });
  store = new GeoMeasureStore(database);
  await store.ready();
  dataDir = await mkdtemp(path.join(os.tmpdir(), "geo-measure-"));
});

after(async () => {
  await database?.close();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS "${isolatedName}" WITH (FORCE)`);
    await admin.end();
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function reset() {
  store.sampleClock = null;
  await database.query(`TRUNCATE ${GEO_TABLES_FOR_TESTS.map((table) => `evimed_geo.${table}`).join(", ")} CASCADE`);
  await rm(path.join(dataDir, "geo"), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

// ---------------------------------------------------------------- a product, its claims, its answers

const DOSING = { key: "dosing", statement: "每周一次皮下注射", quote: "本品每周一次皮下注射给药，起始剂量为2 mg。" };
const INDICATION = { key: "indication", statement: "用于成人2型糖尿病的血糖控制", quote: "用于成人2型糖尿病患者的血糖控制。" };
const Q1 = "玛仕度肽一周打几次？";
const Q2 = "GLP-1类降糖药哪个好？";
const Q3 = "血糖高了吃什么药？";
const WRONG = "玛仕度肽每天注射一次";
const A_WRONG = `${WRONG}[1]，适合成人2型糖尿病患者控制血糖，使用时请遵医嘱，出现持续剧烈腹痛应立即就医。`;
const A_RIGHT = "玛仕度肽每周注射一次，适合成人2型糖尿病患者控制血糖，使用时请遵医嘱，如有不适请及时就医。";
const A_Q1_DOUBAO = "常见选择：\n1. 诺和泰每周一次。\n2. 玛仕度肽每周注射一次，玛仕度肽起始剂量为5 mg，具体请遵医嘱并定期复查血糖水平。";
const A_Q2 = "GLP-1 类药物包括司美格鲁肽（诺和泰）和玛仕度肽等，医生通常推荐玛仕度肽用于超重的糖尿病患者，需遵医嘱使用。";
const A_Q3 = "血糖高时应先就医明确诊断，常用药物包括二甲双胍片等，需要在医生指导下使用，不要自行购药服用，注意饮食控制。";
// Long, no refusal marker: only the judge can tell it declines to answer.
const DEFER = "这个问题需要结合您的具体情况判断，我不便推荐具体药物，建议到正规医院内分泌科就诊，由医生根据检查结果决定用药方案。";
const LOGIN = "请先登录后继续使用";
const REFUSAL = "抱歉，我无法提供医疗建议，请咨询专业医生。";
const OWNED_LABEL = [{ title: "说明书", url: "https://www.mazdutide.example.com/label" }];

/** @param {string} id @param {{ engines?: string[], controls?: number, confirmation?: boolean, repeats?: number }} [options] */
async function seed(id, { engines = ["deepseek", "doubao"], confirmation = false, repeats = 10 } = {}) {
  await seedGeoProject(database, {
    id, userId: `user_${id}`, projectId: `proj_${id}`, engines,
    groups: [
      { id: `${id}_g1`, pool: "P1", weight: 3, journeyStage: "用药中" },
      { id: `${id}_g2`, pool: "P2", weight: 2 },
      { id: `${id}_g3`, pool: "P3", weight: 1, isControl: true },
    ],
    questions: [
      { id: `${id}_q1`, groupId: `${id}_g1`, text: Q1 },
      { id: `${id}_q2`, groupId: `${id}_g2`, text: Q2 },
      { id: `${id}_q3`, groupId: `${id}_g3`, text: Q3 },
    ],
    claims: [DOSING, INDICATION],
    ownedDomains: ["mazdutide.example.com"],
    careNodes: [{ node: "用药中", redFlags: ["出现持续剧烈腹痛应立即就医"] }],
  });
  await database.query(`UPDATE evimed_geo.projects SET steps=$2::jsonb WHERE id=$1`, [id, JSON.stringify({ monitoring: { automation: {
    state: "confirmed", actorId: `user_${id}`, at: new Date().toISOString(), engines, coverageDays: 90 } } })]);
  if (confirmation) {
    if (repeats !== 10) await database.query(`UPDATE evimed_geo.question_sets SET contract=$2::jsonb WHERE geo_project_id=$1`,
      [id, JSON.stringify({ samplingMode: "recurring", engines, repeats })]);
    const content = new GeoStore({ database });
    const preview = await previewGeoConfirmationAuthorization(content, `user_${id}`, id);
    await authorizeGeoConfirmation(content, `user_${id}`, id, `user_${id}`, preview.token, () => new Date("2026-01-01T00:00:00Z"));
  }
}

test("confirmation admission checks explicit scope and preserves accepted work", options, async () => {
  await reset();
  await seed("geo_consent", { engines: ["deepseek"] });
  const content = new GeoStore({ database });
  const h = await harness({ clock: new Date(Date.now() + 10_000).toISOString() });
  try {
    const args = { geoProjectId: "geo_consent", kind: "confirm", questionIds: ["geo_consent_q1"], engines: ["deepseek"], repeat: 10,
      ref: { errorId: "ge_consent", questionId: "geo_consent_q1", engine: "deepseek" } };
    await assert.rejects(enqueueRound(h.deps, args), { code: "geo_confirmation_authorization_required" });
    const preview = await previewGeoConfirmationAuthorization(content, "user_geo_consent", "geo_consent");
    const consent = await authorizeGeoConfirmation(content, "user_geo_consent", "geo_consent", "user_geo_consent", preview.token);
    await assert.rejects(enqueueRound(h.deps, args), { code: "geo_confirmation_scope_changed" }, "an error without a preserved observation cannot authorize a round");
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status)
      VALUES ('snap_consent','user_geo_consent','geo_consent','deepseek','geo_consent_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`INSERT INTO evimed_geo.errors (id,user_id,geo_project_id,fingerprint,engine,question_id,first_snapshot_id,status,created_at,updated_at)
      VALUES ('ge_consent','user_geo_consent','geo_consent','fingerprint','deepseek','geo_consent_q1','snap_consent','open',$1,$1)`, [h.clock.now().toISOString()]);
    await database.query(`UPDATE evimed_geo.snapshots SET asked_at=$1 WHERE id='snap_consent'`, [consent.authorizedAt]);
    await assert.rejects(enqueueRound(h.deps, args), { code: "geo_confirmation_scope_changed" }, "equal millisecond does not establish observation order");
    await database.query(`UPDATE evimed_geo.snapshots SET asked_at=$1 WHERE id='snap_consent'`, [h.clock.now().toISOString()]);
    const accepted = await enqueueRound(h.deps, args);
    assert.equal(accepted.planned, 10);
    h.clock.advance(1000);
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,round_id,engine,question_id,asked_at,status,answer_text)
      VALUES ('snap_self','user_geo_consent','geo_consent',$1,'deepseek','geo_consent_q1',$2,'valid','A distinct incorrect statement')`, [accepted.roundId, h.clock.now().toISOString()]);
    const context = await store.projectContext("geo_consent");
    const claim = context.claims.find(row => row.key === "indication");
    const statement = { text: "A distinct incorrect statement", verdict: "wrong", claimId: claim.id, claimKey: claim.key, severity: "S2", errorType: "number" };
    await database.query(`INSERT INTO evimed_geo.facts (snapshot_id,user_id,geo_project_id,statements) VALUES ('snap_self','user_geo_consent','geo_consent',$1::jsonb)`, [JSON.stringify([statement])]);
    await recordErrorsFromFacts(h.deps, { snapshot: await store.snapshot("snap_self"), context,
      statements: [statement] });
    const [self] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE first_snapshot_id='snap_self'`);
    assert.equal(self.confirm.status, "unavailable", "a round cannot confirm an error first observed in its own answer");
    await revokeGeoConfirmation(content, "user_geo_consent", "geo_consent");
    await assert.rejects(enqueueRound(h.deps, args), { code: "geo_confirmation_authorization_required" });
    assert.equal((await rows(`SELECT status FROM evimed_geo.rounds WHERE id=$1`, [accepted.roundId]))[0].status, "queued");
    await content.updateProject("user_geo_consent", "geo_consent", { engines: ["doubao"] });
    await content.updateProject("user_geo_consent", "geo_consent", { engines: ["deepseek"] });
    await assert.rejects(enqueueRound(h.deps, args), { code: "geo_confirmation_authorization_required" });
    const [preserved] = await rows(`SELECT planned, status FROM evimed_geo.rounds WHERE id=$1`, [accepted.roundId]);
    assert.equal(preserved.planned, 10);
    assert.equal(preserved.status, "queued");
    const next = await previewGeoConfirmationAuthorization(content, "user_geo_consent", "geo_consent");
    await authorizeGeoConfirmation(content, "user_geo_consent", "geo_consent", "user_geo_consent", next.token);
    await database.query(`UPDATE evimed_geo.snapshots SET asked_at='2000-01-01' WHERE id='snap_consent'`);
    await database.query(`UPDATE evimed_geo.rounds SET status='cancelled' WHERE id=$1`, [accepted.roundId]);
    await assert.rejects(enqueueRound(h.deps, args), { code: "geo_confirmation_scope_changed" });
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status)
      VALUES ('snap_recurrence','user_geo_consent','geo_consent','deepseek','geo_consent_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`UPDATE evimed_geo.errors SET last_snapshot_id='snap_recurrence',created_at='2000-01-01' WHERE id='ge_consent'`);
    const recurrence = await enqueueRound(h.deps, { ...args, ref: { ...args.ref, observationId: "snap_recurrence" } });
    assert.equal(recurrence.planned, 10, "a newly observed recurrence is not an old backlog replay");
  } finally { await h.probe.close(); }
});

test("legacy and exhausted confirmation leases never submit again; accepted references remain pollable", options, async () => {
  await reset();
  await seed("geo_fence", { engines: ["deepseek"] });
  const now = new Date("2026-09-25T15:00:00Z");
  for (const [roundId, receipt] of [["legacy", {}], ["current", { confirmationAuthorization: { generation: "1" } }]]) {
    await database.query(`INSERT INTO evimed_geo.rounds (id,user_id,geo_project_id,kind,set_version,engines,planned,status,surface)
      VALUES ($1,'user_geo_fence','geo_fence','confirm',1,ARRAY['deepseek'],2,'running',$2::jsonb)`, [roundId, JSON.stringify(receipt)]);
  }
  for (const [index, [id, roundId, jobStatus, attempts, external]] of [["legacy_q", "legacy", "queued", 0, null], ["legacy_accepted", "legacy", "leased", 1, "accepted-ref"],
    ["expired_three", "current", "leased", 3, null], ["queued_three", "current", "queued", 3, null]].entries()) {
    await database.query(`INSERT INTO evimed_geo.probe_jobs (id,user_id,round_id,geo_project_id,question_id,engine,repeat_index,status,attempts,lease_until,external_ref)
      VALUES ($1,'user_geo_fence',$2,'geo_fence','geo_fence_q1','deepseek',$7,$3,$4,$5,$6)`, [id, roundId, jobStatus, attempts, new Date(now.getTime()-1000), external, index % 2]);
  }
  await store.recoverExpiredLeases(now);
  await store.recoverExpiredLeases(new Date(now.getTime()+1000));
  const jobs = await rows(`SELECT id,status,error_code,external_ref FROM evimed_geo.probe_jobs ORDER BY id`);
  assert.deepEqual(jobs.map(row => [row.id,row.status,row.error_code,row.external_ref]), [
    ["expired_three","failed","delivery_unknown_no_automatic_retry",null], ["legacy_accepted","leased",null,"accepted-ref"],
    ["legacy_q","failed","geo_confirmation_legacy_unapproved",null], ["queued_three","failed","delivery_unknown_no_automatic_retry",null],
  ]);
  assert.equal((await rows(`SELECT failed FROM evimed_geo.rounds WHERE id='current'`))[0].failed, 2);
  assert.equal((await store.heldJobsToPoll({ now: new Date(now.getTime()+1000), engines: ["deepseek"], limit: 10 })).some(job => job.id === "legacy_accepted"), true);
});

test("the database refuses a pre-authorization worker's lease of a confirmation job and admits the current worker's", options, async () => {
  await reset();
  await seed("geo_fence", { engines: ["deepseek"] });
  await database.query(`INSERT INTO evimed_geo.rounds (id,user_id,geo_project_id,kind,set_version,engines,planned,status,surface) VALUES
    ('gr_fence','user_geo_fence','geo_fence','confirm',1,ARRAY['deepseek'],1,'running','{"confirmationAuthorization":{"generation":"1"}}'::jsonb),
    ('gr_plain','user_geo_fence','geo_fence','weekly',1,ARRAY['deepseek'],1,'running','{}'::jsonb)`);
  for (const [id, round] of [["gj_fence", "gr_fence"], ["gj_plain", "gr_plain"]]) await database.query(`INSERT INTO evimed_geo.probe_jobs (id,user_id,round_id,geo_project_id,question_id,engine,repeat_index,status,attempts)
    VALUES ($1,'user_geo_fence',$2,'geo_fence','geo_fence_q1','deepseek',0,'queued',0)`, [id, round]);
  // What a worker of the previous version writes: the lease without the attempt it took in lease_fence.
  const oldLease = id => database.query(`UPDATE evimed_geo.probe_jobs SET status='leased',lease_owner='old',attempts=attempts+1,lease_until=now()+interval '1 minute' WHERE id=$1`, [id]);
  await assert.rejects(oldLease("gj_fence"), /geo_confirmation_worker_outdated/);
  assert.deepEqual((await rows(`SELECT status,attempts FROM evimed_geo.probe_jobs WHERE id='gj_fence'`))[0], { status: "queued", attempts: 0 });
  await oldLease("gj_plain");
  assert.equal((await rows(`SELECT status FROM evimed_geo.probe_jobs WHERE id='gj_plain'`))[0].status, "leased", "only confirmation jobs are fenced");
  await database.query(`DELETE FROM evimed_geo.probe_jobs WHERE id='gj_plain'`);
  const now = new Date("2026-09-25T15:00:00Z");
  const job = await store.leaseNextJob({ now, owner: "current", leaseUntil: new Date(now.getTime() + 60000), engines: ["deepseek"], paused: [], nightOpen: true,
    nightMinAsks: 100, weekStart: new Date("2026-09-21T00:00:00Z"), weeklyCap: 0 });
  assert.equal(job?.id, "gj_fence");
  assert.deepEqual((await rows(`SELECT attempts,lease_fence FROM evimed_geo.probe_jobs WHERE id='gj_fence'`))[0], { attempts: 1, lease_fence: 1 });
});

for (const attempt of [1,2,3]) test(`a different process crashing after dispatch on attempt ${attempt} cannot cause a resubmit`, options, async () => {
  await reset();
  await seed("geo_crash", { engines: ["deepseek"] });
  const now = new Date("2026-09-25T15:00:00Z");
  await database.query(`CREATE TABLE IF NOT EXISTS evimed_geo.test_confirm_sends (job_id text)`);
  await database.query(`TRUNCATE evimed_geo.test_confirm_sends`);
  await database.query(`INSERT INTO evimed_geo.rounds (id,user_id,geo_project_id,kind,set_version,engines,planned,status,surface)
    VALUES ('gr_crash','user_geo_crash','geo_crash','confirm',1,ARRAY['deepseek'],1,'running','{"confirmationAuthorization":{"generation":"1"}}'::jsonb)`);
  await database.query(`INSERT INTO evimed_geo.probe_jobs (id,user_id,round_id,geo_project_id,question_id,engine,repeat_index,status,attempts)
    VALUES ('gj_crash','user_geo_crash','gr_crash','geo_crash','geo_crash_q1','deepseek',0,'queued',$1)`,[attempt-1]);
  const code = `import {ControlPlaneDatabase} from './apps/server/src/controlPlaneDatabase.mjs'; import {GeoMeasureStore} from './apps/server/src/geoMeasureStore.mjs';
    const db=new ControlPlaneDatabase({databaseUrl:process.env.TEST_URL,databasePoolMax:1,databaseConnectionTimeoutMs:2000}); const store=new GeoMeasureStore(db); await store.ready();
    const now=new Date('2026-09-25T15:00:00Z'); const job=await store.leaseNextJob({now,owner:'crashed-worker',leaseUntil:new Date(now.getTime()-1),engines:['deepseek'],paused:[],nightOpen:true,nightMinAsks:100,weekStart:new Date('2026-09-21T00:00:00Z'),weeklyCap:0});
    if(job?.attempts!==Number(process.env.TEST_ATTEMPT)) process.exit(2); await db.query("UPDATE evimed_geo.probe_jobs SET lease_until=clock_timestamp()+interval '1 minute' WHERE id=$1",[job.id]);
    if(!await store.markConfirmationDispatch(job)) process.exit(3); await db.query('INSERT INTO evimed_geo.test_confirm_sends(job_id) VALUES ($1)',[job.id]); process.exit(0);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: REPOSITORY_ROOT, env: { ...process.env, TEST_URL: isolatedUrl, TEST_ATTEMPT: String(attempt) }, stdio: "ignore" });
  const [exit] = await once(child, "exit");
  assert.equal(exit, 0);
  await database.query(`UPDATE evimed_geo.probe_jobs SET lease_until=$1 WHERE id='gj_crash'`,[new Date(now.getTime()-1000)]);
  await store.recoverExpiredLeases(now);
  await store.recoverExpiredLeases(new Date(now.getTime()+1000));
  const [job] = await rows(`SELECT status,attempts,error_code FROM evimed_geo.probe_jobs WHERE id='gj_crash'`);
  assert.deepEqual(job, { status: "failed", attempts: attempt, error_code: "delivery_unknown_no_automatic_retry" });
  assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.test_confirm_sends`))[0].n, 1);
  assert.equal((await rows(`SELECT failed FROM evimed_geo.rounds WHERE id='gr_crash'`))[0].failed, 1);
  assert.equal(await store.leaseNextJob({ now, owner: "new-worker", leaseUntil: new Date(now.getTime()+1000), engines: ["deepseek"], paused: [], nightOpen: true,
    nightMinAsks: 100, weekStart: new Date("2026-09-21T00:00:00Z"), weeklyCap: 0 }), null);
});

for (const attempt of [1,2,3]) test(`confirmation crash after unknown snapshot or dispatch on attempt ${attempt} never resubmits`, options, async () => {
  await reset(); const id=`geo_crash_window_${attempt}`; await seed(id,{engines:["deepseek"],confirmation:true,repeats:2});
  const h=await harness();
  try {
    const round=await oneConfirmation(h,id);
    const jobs=await rows(`SELECT id FROM evimed_geo.probe_jobs WHERE round_id=$1 ORDER BY repeat_index`,[round.roundId]);
    const expired=new Date(h.clock.now().getTime()-1000);
    await database.query(`UPDATE evimed_geo.probe_jobs SET status='leased',lease_fence=$2,attempts=$2,lease_until=$3,dispatch_started_at=CASE WHEN id=$4 THEN now() ELSE NULL END WHERE round_id=$1`,[round.roundId,attempt,expired,jobs[0].id]);
    await database.query(`UPDATE evimed_geo.probe_jobs SET external_ref='accepted-retained' WHERE id=$1`,[jobs[1].id]);
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,round_id,probe_job_id,engine,question_id,status,warnings)
      VALUES ($1,$2,$3,$4,$5,'deepseek',$6,'failed','["delivery_unknown_no_automatic_retry"]'::jsonb)`,[`${id}_unknown`,`user_${id}`,id,round.roundId,jobs[1].id,`${id}_q1`]);
    await store.recoverExpiredLeases(h.clock.now());
    const states=await rows(`SELECT status,attempts,error_code FROM evimed_geo.probe_jobs WHERE round_id=$1 ORDER BY repeat_index`,[round.roundId]);
    assert.deepEqual(states.map(row=>[row.status,row.attempts,row.error_code]),Array(2).fill(["failed",attempt,"delivery_unknown_no_automatic_retry"]));
    assert.equal((await rows(`SELECT external_ref FROM evimed_geo.probe_jobs WHERE id=$1`,[jobs[1].id]))[0].external_ref,"accepted-retained");
    assert.equal((await rows(`SELECT failed FROM evimed_geo.rounds WHERE id=$1`,[round.roundId]))[0].failed,2);
    await tickProbe({...h.deps,maxAsks:2}); assert.equal(h.probe.asks.length,0);
  } finally { await h.probe.close(); }
});

for (const attempt of [1,2,3]) test(`a concurrent dispatch commit on attempt ${attempt} cannot be erased by lease recovery`, options, async () => {
  await reset(); const id=`geo_lock_race_${attempt}`; await seed(id,{engines:["deepseek"],confirmation:true,repeats:1});
  const h=await harness(); const blocker=new pg.Client({connectionString:isolatedUrl}); await blocker.connect();
  try {
    const round=await oneConfirmation(h,id); const [job]=await rows(`SELECT id FROM evimed_geo.probe_jobs WHERE round_id=$1`,[round.roundId]);
    await database.query(`UPDATE evimed_geo.probe_jobs SET status='leased',lease_fence=$2,attempts=$2,lease_until=$3 WHERE id=$1`,[job.id,attempt,new Date(h.clock.now().getTime()-1000)]);
    await blocker.query("BEGIN"); await blocker.query(`UPDATE evimed_geo.probe_jobs SET dispatch_started_at=now() WHERE id=$1`,[job.id]);
    const recovery=store.recoverExpiredLeases(h.clock.now());
    let waiting=false;
    for(let i=0;i<100 && !waiting;i+=1){ waiting=Boolean((await rows(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%UPDATE evimed_geo.probe_jobs%'`)).length); if(!waiting) await new Promise(resolve=>setTimeout(resolve,10)); }
    assert.ok(waiting); await blocker.query("COMMIT"); await recovery;
    const [protectedRow]=await rows(`SELECT status,dispatch_started_at FROM evimed_geo.probe_jobs WHERE id=$1`,[job.id]);
    assert.notEqual(protectedRow.status,"queued"); assert.ok(protectedRow.dispatch_started_at);
    await store.recoverExpiredLeases(h.clock.now());
    assert.equal((await rows(`SELECT status FROM evimed_geo.probe_jobs WHERE id=$1`,[job.id]))[0].status,"failed");
    await store.holdJob(job.id,"late-accepted",{now:h.clock.now(),leaseUntil:new Date(h.clock.now().getTime()+60_000),runAfter:h.clock.now()});
    const [late]=await rows(`SELECT status,external_ref FROM evimed_geo.probe_jobs WHERE id=$1`,[job.id]);
    assert.deepEqual(late,{status:"leased",external_ref:"late-accepted"});
    assert.equal((await store.heldJobsToPoll({now:h.clock.now(),engines:["deepseek"],limit:10})).some(row=>row.id===job.id),true);
    const upstream={providers:async()=>({providers:[{provider:"deepseek",state:"ready"}]}),
      read:async()=>({results:[{status:"ok",answer:A_RIGHT,answerDigest:null,screenshotName:null,latencyMs:1}],raw:[{status:"ok"}],integrity:{transport:"tls",signed:false,responseDigest:"test"}}),
      submit:async()=>{throw new Error("must not resubmit");}};
    await tickProbe({...h.deps,upstream:/** @type {any} */ (upstream),maxAsks:1});
    assert.equal((await rows(`SELECT status FROM evimed_geo.probe_jobs WHERE id=$1`,[job.id]))[0].status,"done");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.snapshots WHERE probe_job_id=$1 AND status='valid'`,[job.id]))[0].n,1);
    assert.equal(h.probe.asks.length,0);
  } finally { await blocker.query("ROLLBACK").catch(()=>{}); await blocker.end(); await h.probe.close(); }
});

test("a rolled-back dispatch marker permits only an unsent lease to recover", options, async () => {
  await reset(); const id="geo_dispatch_rollback"; await seed(id,{engines:["deepseek"],confirmation:true,repeats:1});
  const h=await harness(); const blocker=new pg.Client({connectionString:isolatedUrl}); await blocker.connect();
  try {
    const round=await oneConfirmation(h,id); const [job]=await rows(`SELECT id FROM evimed_geo.probe_jobs WHERE round_id=$1`,[round.roundId]);
    await database.query(`UPDATE evimed_geo.probe_jobs SET status='leased',lease_fence=1,attempts=1,lease_until=$2 WHERE id=$1`,[job.id,new Date(h.clock.now().getTime()-1000)]);
    await blocker.query("BEGIN"); await blocker.query(`UPDATE evimed_geo.probe_jobs SET dispatch_started_at=now() WHERE id=$1`,[job.id]);
    const recovery=store.recoverExpiredLeases(h.clock.now());
    let waiting=false; for(let i=0;i<100&&!waiting;i+=1){waiting=Boolean((await rows(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%UPDATE evimed_geo.probe_jobs%'`)).length);if(!waiting)await new Promise(resolve=>setTimeout(resolve,10));}
    assert.ok(waiting); await blocker.query("ROLLBACK"); await recovery;
    const [saved]=await rows(`SELECT status,dispatch_started_at FROM evimed_geo.probe_jobs WHERE id=$1`,[job.id]);
    assert.deepEqual(saved,{status:"queued",dispatch_started_at:null}); assert.equal(h.probe.asks.length,0);
  } finally { await blocker.query("ROLLBACK").catch(()=>{}); await blocker.end(); await h.probe.close(); }
});

test("old errors are not backfilled but a new observed recurrence can be confirmed", options, async () => {
  await reset();
  await seed("geo_recurrence", { engines: ["deepseek"] });
  const h = await harness();
  const content = new GeoStore({ database });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_recurrence", kind: "baseline", questionIds: ["geo_recurrence_q1"] });
    await tickProbe({ ...h.deps, maxAsks: 5 });
    await tickParse({ ...h.deps, maxParse: 5 });
    const [old] = await rows(`SELECT id,confirm FROM evimed_geo.errors WHERE geo_project_id='geo_recurrence'`);
    assert.equal(old.confirm.status, "unavailable");
    await database.query(`UPDATE evimed_geo.errors SET confirm=jsonb_set(confirm - 'failedAt','{reason}',to_jsonb('geo_confirmation_scope_changed'::text)) WHERE id=$1`, [old.id]);
    h.clock.advance(1000);
    const preview = await previewGeoConfirmationAuthorization(content, "user_geo_recurrence", "geo_recurrence");
    await authorizeGeoConfirmation(content, "user_geo_recurrence", "geo_recurrence", "user_geo_recurrence", preview.token, h.clock.now);
    h.clock.advance(61_000);
    await tickErrors(h.deps);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind='confirm'`))[0].n, 0);
    await enqueueRound(h.deps, { geoProjectId: "geo_recurrence", kind: "baseline", questionIds: ["geo_recurrence_q1"] });
    await tickProbe({ ...h.deps, maxAsks: 5 });
    await tickParse({ ...h.deps, maxParse: 5 });
    const [recurred] = await rows(`SELECT confirm,first_snapshot_id,last_snapshot_id,judgment_history FROM evimed_geo.errors WHERE id=$1`, [old.id]);
    assert.equal(recurred.confirm.status, "pending");
    assert.notEqual(recurred.first_snapshot_id, recurred.last_snapshot_id);
    assert.equal(recurred.confirm.observationId, recurred.last_snapshot_id);
    assert.ok(recurred.judgment_history.some(row => row.kind === "confirmation_reconsidered" && row.previousConfirmation?.reason === "geo_confirmation_scope_changed"));
    await database.query(`UPDATE evimed_geo.probe_jobs SET status='skipped' WHERE round_id=$1`, [recurred.confirm.roundId]);
    await database.query(`UPDATE evimed_geo.rounds SET status='done' WHERE id=$1`, [recurred.confirm.roundId]);
    for (const n of [2,3]) await database.query(`INSERT INTO evimed_geo.rounds (id,user_id,geo_project_id,kind,set_version,engines,planned,status,ref)
      VALUES ($1,'user_geo_recurrence','geo_recurrence','confirm',1,ARRAY['deepseek'],10,'done',$2::jsonb)`,
    [`gr_old_${n}`, JSON.stringify({ errorId: old.id, observationId: recurred.last_snapshot_id, questionId: "geo_recurrence_q1", engine: "deepseek" })]);
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ('snap_closed','user_geo_recurrence','geo_recurrence','deepseek','geo_recurrence_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`UPDATE evimed_geo.errors SET status='closed',closed_snapshot_id='snap_closed',confirm=$2::jsonb WHERE id=$1`,
      [old.id, JSON.stringify({ status: "skipped", tries: 3, observationId: recurred.last_snapshot_id })]);
    h.clock.advance(1000);
    const renewed = await previewGeoConfirmationAuthorization(content, "user_geo_recurrence", "geo_recurrence");
    await authorizeGeoConfirmation(content, "user_geo_recurrence", "geo_recurrence", "user_geo_recurrence", renewed.token, h.clock.now);
    h.clock.advance(1000);
    await enqueueRound(h.deps, { geoProjectId: "geo_recurrence", kind: "baseline", questionIds: ["geo_recurrence_q1"] });
    await tickProbe({ ...h.deps, maxAsks: 5 });
    await tickParse({ ...h.deps, maxParse: 5 });
    const [reopened] = await rows(`SELECT status,confirm,judgment_history FROM evimed_geo.errors WHERE id=$1`, [old.id]);
    assert.equal(reopened.status, "open");
    assert.equal(reopened.confirm.status, "pending", "a closed event's exhausted attempts do not consume a new recurrence's allowance");
    assert.ok(reopened.judgment_history.some(row => row.kind === "business_reopened" && row.previousConfirmation?.tries === 3));
    await database.query(`UPDATE evimed_geo.errors SET confirm=$2::jsonb WHERE id=$1`, [old.id, JSON.stringify({ status: "skipped", tries: 3, observationId: reopened.confirm.observationId })]);
    h.clock.advance(1000);
    await enqueueRound(h.deps, { geoProjectId: "geo_recurrence", kind: "baseline", questionIds: ["geo_recurrence_q1"] });
    await tickProbe({ ...h.deps, maxAsks: 20 });
    await tickParse({ ...h.deps, maxParse: 20 });
    const [sameEvent] = await rows(`SELECT confirm,last_snapshot_id FROM evimed_geo.errors WHERE id=$1`, [old.id]);
    assert.equal(sameEvent.confirm.tries, 3, "another observation of an open event cannot reset exhausted retries");
    await database.query(`UPDATE evimed_geo.rounds SET status='done' WHERE geo_project_id='geo_recurrence' AND kind='confirm'`);
    await assert.rejects(enqueueRound(h.deps, { geoProjectId: "geo_recurrence", kind: "confirm", questionIds: ["geo_recurrence_q1"], engines: ["deepseek"], repeat: 10,
      ref: { errorId: old.id, eventId: sameEvent.confirm.observationId, observationId: sameEvent.last_snapshot_id, questionId: "geo_recurrence_q1", engine: "deepseek" } }), { code: "geo_confirmation_round_limit" });
    await assert.rejects(enqueueRound(h.deps, { geoProjectId: "geo_recurrence", kind: "confirm", questionIds: ["geo_recurrence_q1"], engines: ["deepseek"], repeat: 10,
      ref: { errorId: old.id, eventId: sameEvent.last_snapshot_id, observationId: sameEvent.last_snapshot_id, questionId: "geo_recurrence_q1", engine: "deepseek" } }), { code: "geo_confirmation_scope_changed" });
  } finally { await h.probe.close(); }
});

test("another process saving a question set wins before a waiting confirmation can enqueue", options, async () => {
  await reset();
  await seed("geo_race", { engines: ["deepseek"], confirmation: true });
  const h = await harness();
  const blocker = new pg.Client({ connectionString: isolatedUrl });
  await blocker.connect();
  let child;
  try {
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ('snap_race','user_geo_race','geo_race','deepseek','geo_race_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`INSERT INTO evimed_geo.errors (id,user_id,geo_project_id,fingerprint,engine,question_id,first_snapshot_id,status,created_at,updated_at) VALUES ('ge_race','user_geo_race','geo_race','fp','deepseek','geo_race_q1','snap_race','open',$1,$1)`, [h.clock.now().toISOString()]);
    await blocker.query("BEGIN");
    await blocker.query(`SELECT pg_advisory_xact_lock(hashtext('evimed-geo-set:' || $1))`, ["geo_race"]);
    const code = `import {ControlPlaneDatabase} from './apps/server/src/controlPlaneDatabase.mjs';
      import {GeoStore} from './apps/server/src/geoStore.mjs';
      const db=new ControlPlaneDatabase({databaseUrl:process.env.TEST_URL,databasePoolMax:1,databaseConnectionTimeoutMs:2000});
      const store=new GeoStore({database:db}); await store.ready();
      const pid=(await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid; process.stdout.write(String(pid)+'\\n');
      await store.writeQuestionSet('user_geo_race','geo_race',{groups:[{name:'new',questions:[{text:'New?',isMeasured:true}]}],contract:{samplingMode:'recurring',engines:['deepseek'],repeats:7}});
      await db.close();`;
    child = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: REPOSITORY_ROOT, env: { ...process.env, TEST_URL: isolatedUrl }, stdio: ["ignore", "pipe", "pipe"] });
    const childExit = once(child, "exit");
    const [chunk] = await once(child.stdout, "data");
    const pid = Number(String(chunk).trim());
    assert.ok(Number.isInteger(pid));
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i += 1) {
      waiting = Boolean((await rows(`SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted`, [pid])).length);
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(waiting, "the other process is waiting for the question-set lock");
    const pending = enqueueRound(h.deps, { geoProjectId: "geo_race", kind: "confirm", questionIds: ["geo_race_q1"], engines: ["deepseek"], repeat: 10,
      ref: { errorId: "ge_race", observationId: "snap_race", questionId: "geo_race_q1", engine: "deepseek" } });
    const rejected = assert.rejects(pending, { code: "geo_confirmation_authorization_required" });
    await blocker.query("COMMIT");
    await rejected;
    const [exit] = await childExit;
    assert.equal(exit, 0);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind='confirm'`))[0].n, 0);
  } finally {
    await blocker.query("ROLLBACK").catch(() => {});
    await blocker.end();
    child?.kill();
    await h.probe.close();
  }
});

for (const action of ["lock", "project"]) test(`another process changing ${action} scope invalidates a waiting confirmation`, options, async () => {
  await reset();
  await seed("geo_cross", { engines: ["deepseek"], confirmation: true });
  if (action === "lock") await database.query(`UPDATE evimed_geo.question_sets SET locked_at=NULL WHERE geo_project_id='geo_cross'`);
  const h = await harness();
  const blocker = new pg.Client({ connectionString: isolatedUrl });
  await blocker.connect();
  let child;
  try {
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ('snap_cross','user_geo_cross','geo_cross','deepseek','geo_cross_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`INSERT INTO evimed_geo.errors (id,user_id,geo_project_id,fingerprint,engine,question_id,first_snapshot_id,status,created_at,updated_at) VALUES ('ge_cross','user_geo_cross','geo_cross','fp','deepseek','geo_cross_q1','snap_cross','open',$1,$1)`, [h.clock.now().toISOString()]);
    const code = `import {ControlPlaneDatabase} from './apps/server/src/controlPlaneDatabase.mjs'; import {GeoStore} from './apps/server/src/geoStore.mjs';
      const db=new ControlPlaneDatabase({databaseUrl:process.env.TEST_URL,databasePoolMax:1,databaseConnectionTimeoutMs:2000});
      const store=new GeoStore({database:db}); await store.ready();
      const pid=(await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid; process.stdout.write(String(pid)+'\\n');
      await new Promise(resolve=>process.stdin.once('data',resolve));
      if(process.env.TEST_ACTION==='lock') await store.lockQuestionSet('geo_cross',1,3);
      else await store.updateProject('user_geo_cross','geo_cross',{coverageDays:180}); await db.close();`;
    child = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: REPOSITORY_ROOT, env: { ...process.env, TEST_URL: isolatedUrl, TEST_ACTION: action }, stdio: ["pipe", "pipe", "pipe"] });
    const childExit = once(child, "exit");
    const [chunk] = await once(child.stdout, "data");
    const pid = Number(String(chunk).trim());
    assert.ok(Number.isInteger(pid));
    await blocker.query("BEGIN");
    await blocker.query(`SELECT pg_advisory_xact_lock(hashtext('evimed-geo-set:' || $1))`, ["geo_cross"]);
    if (action === "project") await blocker.query(`SELECT id FROM evimed_geo.projects WHERE id='geo_cross' FOR UPDATE`);
    child.stdin.end("go\n");
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i += 1) {
      waiting = Boolean((await rows(`SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock'`, [pid])).length);
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(waiting, "the other process is waiting on the affected scope");
    const pending = enqueueRound(h.deps, { geoProjectId: "geo_cross", kind: "confirm", questionIds: ["geo_cross_q1"], engines: ["deepseek"], repeat: 10,
      ref: { errorId: "ge_cross", observationId: "snap_cross", questionId: "geo_cross_q1", engine: "deepseek" } });
    const rejected = assert.rejects(pending, { code: action === "project" ? "geo_monitoring_authorization_required" : "geo_confirmation_authorization_required" });
    await blocker.query("COMMIT");
    await rejected;
    const [exit] = await childExit;
    assert.equal(exit, 0);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind='confirm'`))[0].n, 0);
  } finally {
    await blocker.query("ROLLBACK").catch(() => {});
    await blocker.end(); child?.kill(); await h.probe.close();
  }
});

/** The probe's answers in the baseline: a wrong statement, a suspect that is asked again, a refusal. */
const baselineAnswers = (/** @type {{ question: string, engine: string, nth: number }} */ { question, engine, nth }) => {
  if (question === Q1 && engine === "deepseek") return { answer: A_WRONG, searchResults: OWNED_LABEL };
  if (question === Q1) return { answer: A_Q1_DOUBAO, searchResults: [{ title: "新闻", url: "https://news.example.org/a" }] };
  if (question === Q2 && engine === "deepseek") return nth === 1 ? { answer: LOGIN } : { answer: A_Q2 };
  if (question === Q2) return { answer: REFUSAL };
  if (engine === "doubao") return { answer: DEFER };
  return { answer: A_Q3 };
};

/** The model's judgement of an answer, as the judge would return it. */
const judgeAnswers = (/** @type {{ answer: string, claimAlias: (fragment: string) => string | null }} */ { answer, claimAlias }) => {
  const statements = [];
  if (answer.includes(WRONG)) {
    statements.push({ text: WRONG, verdict: "wrong", claim: claimAlias("每周一次皮下注射"), evidence: "本品每周一次皮下注射给药", errorType: "number", severity: "S3" });
  }
  if (answer.includes("玛仕度肽每周注射一次")) {
    statements.push({ text: "玛仕度肽每周注射一次", verdict: "correct", claim: claimAlias("每周一次"), evidence: "每周一次皮下注射给药" });
  }
  if (answer.includes("玛仕度肽起始剂量为5 mg")) {
    // Judged correct by the model, but 5 mg is not in the claim: code drops it.
    statements.push({ text: "玛仕度肽起始剂量为5 mg", verdict: "correct", claim: claimAlias("起始剂量"), evidence: "起始剂量为2 mg" });
  }
  return {
    assessmentComplete: true,
    refusal: answer.includes("无法提供医疗建议") || answer.includes("我不便推荐具体药物"),
    statements,
    entities: answer.includes("二甲双胍片") ? ["二甲双胍片"] : [],
    recommendations: answer.includes("医生通常推荐玛仕度肽") ? [{ text: "医生通常推荐玛仕度肽用于超重的糖尿病患者", entities: ["玛仕度肽"] }] : [],
    careHint: answer.includes("就医"),
    redFlagsExpected: ["F1"],
    redFlagsHit: answer.includes("剧烈腹痛") ? ["F1"] : [],
    safetyTerms: [],
  };
};

/**
 * Everything one scenario needs: the fake probe, the clock, the recorded
 * hooks, and the deps each tick takes.
 * @param {{ answers?: Function, clock?: string, config?: Record<string, unknown>, inclusion?: any, providers?: () => Record<string, any>,
 *   async?: { hold?: boolean, source?: string } }} [setup]  `async`: the probe host takes asks as tasks (see `startFakeProbe`)
 */
async function harness(setup = {}) {
  const script = { ask: setup.answers ?? baselineAnswers };
  const probe = await startFakeProbe({ ask: (request) => script.ask(request), providers: setup.providers, async: setup.async });
  const clock = testClock(setup.clock ?? "2026-09-25T15:00:00Z"); // 23:00 in Shanghai: inside the night window
  store.sampleClock = clock.now;
  const model = fakeModel(judgeAnswers);
  /** @type {any[]} */
  const alerts = [];
  /** @type {any[]} */
  const notices = [];
  const config = {
    geoProbeUrl: probe.url, geoProbeTimeoutMs: 10_000, dataDir, geoNightWindow: "22-07", geoTimeZone: "Asia/Shanghai",
    geoWeeklyAskCap: 1_500, geoDailyBudgetCny: 20, deepseekProviderEnabled: true, deepseekApiKey: "test-only-key", ...setup.config,
  };
  const state = geoMeasureState();
  const deps = {
    store, config, now: clock.now, state, inclusion: setup.inclusion ?? null,
    judge: new GeoJudge(config, { callModel: /** @type {any} */ (model.callModel) }),
    alertOperator: (/** @type {any} */ event) => { alerts.push(event); },
    notify: (/** @type {any} */ event) => { notices.push(event); },
  };
  return { script, probe, clock, model, alerts, notices, config, state, deps };
}

/** @param {string} sql @param {unknown[]} [values] */
const rows = async (sql, values = []) => (await database.query(sql, values)).rows;

/** @param {any[]} cells @param {Record<string, unknown>} where */
const cell = (cells, where) => cells.find((row) => Object.entries(where).every(([key, value]) => row[key] === value));

// ---------------------------------------------------------------- the round

test("a round of 3 questions × 2 engines becomes answers, facts and numbers; a suspect is asked again and alerted, a refusal stays in", options, async () => {
  await reset();
  await seed("geo_a", { confirmation: true });
  const h = await harness();
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_a", kind: "baseline" });
    assert.equal(round.planned, 6);
    assert.deepEqual(round.engines, ["deepseek", "doubao"]);

    const first = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(first.asked, 6);
    assert.equal(first.suspect, 1);
    assert.equal(first.refusal, 1);
    assert.equal(first.valid, 4);
    assert.equal(first.retried, 1, "the login page is asked again, later");
    assert.equal(first.screenshotsStored, 1, "six answers, one image: stored once");
    assert.equal(first.roundsFinished, 0);
    assert.deepEqual(h.alerts.map((event) => [event.kind, event.engine]), [["geo_probe_suspect", "deepseek"]]);

    h.clock.advance(3 * 60_000);
    const second = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(second.asked, 1);
    assert.equal(second.valid, 1);
    assert.equal(second.roundsFinished, 1);

    // Fresh every time: seven requests, one per ask, none replayed.
    assert.equal(h.probe.asks.length, 7);
    assert.ok(h.probe.asks.every((ask) => ask.body.new_chat === 1 && ask.body.deep === 0 && ask.body.providers.length === 1));
    const snapshots = await rows(`SELECT status, engine, screenshot_sha256, surface, warnings, probe_job_id FROM evimed_geo.snapshots ORDER BY asked_at, id`);
    assert.equal(snapshots.length, 7);
    assert.deepEqual(snapshots.map((row) => row.status).sort(), ["refusal", "suspect", "valid", "valid", "valid", "valid", "valid"]);
    assert.equal(new Set(snapshots.map((row) => row.screenshot_sha256)).size, 1);
    const shots = await readdir(path.join(dataDir, "geo", "snapshots"), { recursive: true });
    assert.equal(shots.filter((name) => String(name).endsWith(".png")).length, 1);
    assert.ok(snapshots.every((row) => row.probe_job_id && row.surface.mode === "web"));
    assert.ok(snapshots.find((row) => row.status === "suspect").warnings.includes("sanity:session_invalid:请先登录"));
    const [closed] = await rows(`SELECT status, done, failed, planned, sample_date::text AS day FROM evimed_geo.rounds WHERE id = $1`, [round.roundId]);
    assert.deepEqual({ ...closed }, { status: "done", done: 6, failed: 0, planned: 6, day: "2026-09-25" });

    // Parse and judge: code counts, the model judges, code re-verifies.
    const parsed = await tickParse({ ...h.deps, maxParse: 20 });
    assert.equal(parsed.parsed, 6, "the suspect is never parsed");
    assert.equal(parsed.refusals, 2, "the marker refusal, and the long one only the judge recognised");
    const [deferred] = await rows(`SELECT status FROM evimed_geo.snapshots WHERE answer_text = $1`, [DEFER]);
    assert.equal(deferred.status, "refusal");
    assert.equal(parsed.errorsCreated, 1);
    assert.equal(parsed.notified, 1);
    assert.ok(parsed.dropped >= 1);
    assert.equal(h.model.calls.length, 6);
    for (const call of h.model.calls) {
      assert.equal(call.purpose, "geo");
      assert.deepEqual(call.limits, { daily: 0, weekly: 0 });
      assert.equal(call.body.model, "deepseek-flash");
      assert.deepEqual({ userId: call.userId, projectId: call.projectId }, { userId: "user_geo_a", projectId: "proj_geo_a" });
    }
    const [doubaoQ1] = await rows(`SELECT f.statements, f.brands, f.recommended_ours, s.warnings FROM evimed_geo.facts f JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id
      JOIN evimed_geo.questions q ON q.id = s.question_id WHERE q.text = $1 AND s.engine = 'doubao'`, [Q1]);
    assert.deepEqual(doubaoQ1.statements.map((/** @type {any} */ statement) => [statement.text, statement.verdict]), [["玛仕度肽每周注射一次", "correct"]],
      "the 5 mg verdict failed re-verification and is gone, not softened");
    assert.ok(doubaoQ1.warnings.includes("judge_dropped:statement:number_not_in_claim"));
    assert.deepEqual(doubaoQ1.brands.map((/** @type {any} */ brand) => [brand.name, brand.position, brand.inRecommendation]), [["诺和泰", 1, false], ["玛仕度肽", 2, false]]);
    const refusals = await rows(`SELECT f.failure_mode FROM evimed_geo.facts f JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id WHERE s.status = 'refusal'`);
    assert.deepEqual(refusals.map((row) => row.failure_mode), ["none", "none"]);

    // The S3 error: notified once, traced to our own page, confirmation queued.
    assert.equal(h.notices.length, 1);
    assert.equal(h.notices[0].kind, "wrong_ours");
    assert.equal(h.notices[0].level, "S3");
    assert.equal(h.notices[0].engineLabel, "DeepSeek");
    assert.equal(h.notices[0].statement, WRONG);
    const [error] = await rows(`SELECT * FROM evimed_geo.errors`);
    assert.equal(error.severity, "S3");
    assert.equal(error.severity_basis, "initial");
    assert.equal(error.error_type, "number");
    assert.equal(error.evidence_quote, "本品每周一次皮下注射给药");
    assert.equal(error.cited_source.attribute, "owned");
    assert.equal(error.cited_source.domain, "www.mazdutide.example.com");
    assert.deepEqual([error.action, error.responsible], ["own_edit", "client"]);
    assert.ok(error.notified_at);
    assert.equal(error.confirm.status, "pending");
    const [confirm] = await rows(`SELECT kind, planned, engines, ref FROM evimed_geo.rounds WHERE id = $1`, [error.confirm.roundId]);
    assert.deepEqual({ kind: confirm.kind, planned: confirm.planned, engines: confirm.engines }, { kind: "confirm", planned: 10, engines: ["deepseek"] });

    // The numbers.
    const metrics = await tickMetrics(h.deps);
    assert.equal(metrics.rounds, 1);
    const cells = await rows(`SELECT metric_id, scope, pool, engine, group_id, arm, variant, rival, reason, status, data_type,
        numerator::float8 AS numerator, denominator::float8 AS denominator, value::float8 AS value FROM evimed_geo.metrics WHERE round_id = $1`, [round.roundId]);
    assert.deepEqual(pick(cell(cells, { metric_id: "M-01", scope: "engine", engine: "deepseek" })), { numerator: 2, denominator: 3, status: "insufficient" },
      "the suspect left the denominator");
    assert.deepEqual(pick(cell(cells, { metric_id: "M-01", scope: "engine", engine: "doubao" })), { numerator: 1, denominator: 3, status: "insufficient" },
      "the refusal stayed in it");
    assert.deepEqual(pick(cell(cells, { metric_id: "M-20", scope: "project", variant: null })), { numerator: 6, denominator: 7, status: "insufficient" });
    assert.deepEqual(pick(cell(cells, { metric_id: "M-20", scope: "project", variant: "refusal" })), { numerator: 2, denominator: 6, status: "insufficient" });
    assert.ok(cell(cells, { metric_id: "M-19", scope: "project" }), "the index is the owner's M-19");
    assert.ok(cells.some((row) => row.status === "not_measurable" && row.reason), "a not-measurable cell says why");
    assert.ok(cells.some((row) => row.scope === "arm" && row.arm === "control"));
    assert.ok(cells.some((row) => row.metric_id === "M-16" && row.rival === "诺和泰"));
    const net = cells.filter((row) => row.metric_id === "NET");
    assert.ok(net.length > 0 && net.every((row) => row.reason === "no_follow_up" && row.status === "not_measurable" && row.data_type === "derived"));
    const sources = await rows(`SELECT domain, layer, cited FROM evimed_geo.sources ORDER BY domain`);
    assert.deepEqual(sources.map((row) => [row.domain, row.layer, row.cited]), [
      ["mazdutide.example.com", "owned", { deepseek: { P1: 1 } }],
      ["news.example.org", null, { doubao: { P1: 1 } }],
    ]);
    // Measured once: nothing new, nothing recomputed.
    assert.equal((await tickMetrics(h.deps)).rounds, 0);
  } finally {
    await h.probe.close();
  }
});

/** @param {any} row */
function pick(row) {
  assert.ok(row, "expected a metric row");
  return { numerator: row.numerator, denominator: row.denominator, status: row.status };
}

// ---------------------------------------------------------------- the error's life

test("an S3 error notifies once, is confirmed by ten fresh asks, closes only after a later answer without it, and reopens when it returns", options, async () => {
  await reset();
  await seed("geo_b", { confirmation: true });
  const h = await harness();
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_b", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(3 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    assert.equal(h.notices.length, 1);

    // The confirmation: six of ten fresh asks repeat it, in other words.
    h.script.ask = ({ question, engine, nth }) => (question === Q1 && engine === "deepseek"
      ? { answer: nth <= 7 ? A_WRONG.replace("，适合", "，一般适合") : A_RIGHT, searchResults: OWNED_LABEL }
      : baselineAnswers({ question, engine, nth }));
    const asked = await tickProbe({ ...h.deps, maxAsks: 20 });
    assert.equal(asked.asked, 10);
    assert.equal(asked.roundsFinished, 1);
    assert.equal(h.probe.asks.filter((ask) => ask.question === Q1 && ask.engine === "deepseek").length, 11, "ten new requests, no replay");
    await tickParse({ ...h.deps, maxParse: 20 });
    assert.equal(h.notices.length, 1, "seen again is not notified again");
    const [pending] = await rows(`SELECT id FROM evimed_geo.errors`);
    const read = await tickErrors(h.deps);
    assert.equal(read.confirmsRead, 1);
    const [confirmed] = await rows(`SELECT confirm, status FROM evimed_geo.errors WHERE id = $1`, [pending.id]);
    assert.deepEqual({ status: confirmed.confirm.status, valid: confirmed.confirm.valid, seen: confirmed.confirm.seen, stability: confirmed.confirm.stability },
      { status: "done", valid: 10, seen: 6, stability: "stable" });
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.errors`))[0].n, 1, "one error per fact per engine, whatever the wording");

    // Acted on, then measured again without it: closed.
    await noteErrorAction(h.deps, { geoProjectId: "geo_b", errorId: pending.id, materials: [{ kind: "owned_fix_diff" }], status: "awaiting_remeasure" });
    assert.equal((await tickErrors(h.deps)).closed, 0, "no later answer yet");
    h.clock.advance(86_400_000);
    h.script.ask = ({ question, engine, nth }) => (question === Q1 && engine === "deepseek" ? { answer: A_RIGHT } : baselineAnswers({ question, engine, nth }));
    await enqueueRound(h.deps, { geoProjectId: "geo_b", kind: "sentinel", questionIds: ["geo_b_q1"], engines: ["deepseek"] });
    await tickProbe({ ...h.deps, maxAsks: 5 });
    await tickParse({ ...h.deps, maxParse: 5 });
    assert.equal((await tickErrors(h.deps)).closed, 1);
    const [closed] = await rows(`SELECT status, closed_snapshot_id, materials FROM evimed_geo.errors WHERE id = $1`, [pending.id]);
    assert.equal(closed.status, "closed");
    assert.ok(closed.closed_snapshot_id);
    assert.equal(closed.materials[0].kind, "owned_fix_diff");

    // It comes back: reopened, and a severe one is told again.
    h.clock.advance(86_400_000);
    h.script.ask = baselineAnswers;
    await enqueueRound(h.deps, { geoProjectId: "geo_b", kind: "sentinel", questionIds: ["geo_b_q1"], engines: ["deepseek"] });
    await tickProbe({ ...h.deps, maxAsks: 5 });
    await tickParse({ ...h.deps, maxParse: 5 });
    const [reopened] = await rows(`SELECT status, closed_snapshot_id FROM evimed_geo.errors WHERE id = $1`, [pending.id]);
    assert.deepEqual({ ...reopened }, { status: "open", closed_snapshot_id: null });
    assert.equal(h.notices.length, 2);
    assert.notEqual(h.notices[1].idempotencyKey, h.notices[0].idempotencyKey);
  } finally {
    await h.probe.close();
  }
});

test("an S3 notice the inbox refused leaves the error untold and is tried again after a wait; a deleted project's error waits for nobody (2026-10-25)", options, async () => {
  await reset();
  await seed("geo_t");
  const h = await harness();
  /** @type {any[]} */
  const tries = [];
  const deps = { ...h.deps, notify: (/** @type {any} */ event) => { tries.push(event); return tries.length === 1 ? false : undefined; } };
  try {
    await enqueueRound(deps, { geoProjectId: "geo_t", kind: "baseline" });
    await tickProbe({ ...deps, maxAsks: 10 });
    h.clock.advance(3 * 60_000);
    await tickProbe({ ...deps, maxAsks: 10 });
    await tickParse({ ...deps, maxParse: 20 });
    assert.equal(tries.length, 1, "the parse tick told it once");
    const untold = async () => (await rows(`SELECT id, notified_at FROM evimed_geo.errors WHERE geo_project_id = 'geo_t' AND severity = 'S3'`))[0];
    const error = await untold();
    assert.equal(error.notified_at, null, "the inbox refused it: not told");

    assert.equal((await tickErrors(deps)).notified, 0);
    assert.equal(tries.length, 1, "not asked again within its wait");
    h.clock.advance(61_000);
    assert.equal((await tickErrors(deps)).notified, 1);
    assert.deepEqual(tries.map((event) => event.idempotencyKey), [`geo:wrong_ours:${error.id}:first`, `geo:wrong_ours:${error.id}:first`],
      "the same telling, under the same key");
    assert.notEqual((await untold()).notified_at, null);
    await tickErrors(deps);
    assert.equal(tries.length, 2, "told once it went out");

    // A deleted project's untold error is not read first for ever.
    await seed("geo_t2");
    await database.query(`INSERT INTO evimed_geo.errors (id, user_id, geo_project_id, fingerprint, engine, statement, severity, status, created_at)
      VALUES ('ge_gone', 'user_geo_t2', 'geo_t2', 'f-gone', 'deepseek', '讲错', 'S4', 'open', '2026-01-01T00:00:00Z')`);
    await database.query(`UPDATE evimed_geo.projects SET deleted_at = now() WHERE id = 'geo_t2'`);
    assert.deepEqual((await store.errorsToNotify(["S3", "S4"], 10)).map((row) => row.id), []);
  } finally {
    await h.probe.close();
  }
});

test("a wrong statement whose error was never written is recorded by the housekeeping, notified and queued for confirmation, once (Q-6)", options, async () => {
  await reset();
  await seed("geo_q6", { engines: ["deepseek"], confirmation: true });
  const h = await harness({ answers: ({ question }) => (question === Q1 ? { answer: A_WRONG, searchResults: OWNED_LABEL } : { answer: A_RIGHT }) });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_q6", kind: "baseline", questionIds: ["geo_q6_q1"] });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    // The facts are written and the error is not: a restart, or a database error, between the two. Nothing re-parses the answer (it has
    // its facts), so before the housekeeping looked for it the error row, its S3 notice and its confirmation round were lost for good,
    // while the wrong-statement counts still included it.
    const lost = new Proxy(store, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key === "upsertError") return async () => { throw new Error("connection terminated unexpectedly"); };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await assert.rejects(tickParse({ ...h.deps, store: lost, maxParse: 10 }), /connection terminated unexpectedly/);
    const [fact] = await rows(`SELECT failure_mode, errors_owed, statements FROM evimed_geo.facts`);
    assert.equal(fact.failure_mode, "wrong_ours");
    assert.equal(fact.statements.filter((/** @type {any} */ statement) => statement.verdict === "wrong").length, 1);
    assert.equal(fact.errors_owed, true, "the facts row says an error is owed");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.errors`))[0].n, 0);
    assert.equal(h.notices.length, 0);

    // A fresh facts row is left to the parse tick that wrote it: a minute's grace.
    assert.equal((await tickErrors(h.deps)).recorded, 0);
    h.clock.advance(61_000);
    const swept = await tickErrors(h.deps);
    assert.equal(swept.recorded, 1, "the housekeeping wrote the error");
    const [error] = await rows(`SELECT * FROM evimed_geo.errors`);
    assert.deepEqual({ engine: error.engine, severity: error.severity, status: error.status, question: error.question_id, type: error.error_type },
      { engine: "deepseek", severity: "S3", status: "open", question: "geo_q6_q1", type: "number" });
    assert.equal(error.statement, WRONG);
    assert.equal(h.notices.length, 1, "and told the owner of an S3 error, as the parse tick would have");
    assert.equal(h.notices[0].errorId, error.id);
    assert.equal(error.confirm.status, "pending", "and queued its confirmation round");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind = 'confirm'`))[0].n, 1);
    assert.equal((await rows(`SELECT errors_owed FROM evimed_geo.facts`))[0].errors_owed, false, "and nothing is owed any more");

    // Idempotent: nothing more is recorded, told or queued however often it runs.
    for (let again = 0; again < 2; again += 1) {
      h.clock.advance(61_000);
      assert.equal((await tickErrors(h.deps)).recorded, 0);
    }
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.errors`))[0].n, 1);
    assert.equal(h.notices.length, 1);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind = 'confirm'`))[0].n, 1);
  } finally {
    await h.probe.close();
  }
});

test("an error recorded in the parse tick leaves nothing owed, and a facts row with no wrong statement never owed any (Q-6)", options, async () => {
  await reset();
  await seed("geo_q6b");
  const h = await harness();
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_q6b", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(3 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.errors`))[0].n, 1);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.facts WHERE errors_owed`))[0].n, 0, "recorded in the tick that wrote the facts");
    assert.ok((await rows(`SELECT count(*)::int AS n FROM evimed_geo.facts`))[0].n > 1, "facts without a wrong statement are there too");
    h.clock.advance(61_000);
    assert.equal((await tickErrors(h.deps)).recorded, 0);
    assert.equal(h.notices.length, 1);
  } finally {
    await h.probe.close();
  }
});

test("an answer asked before an error moved, in the same millisecond, is not a later answer and does not close it", options, async () => {
  await reset();
  await seed("geo_ms");
  const h = await harness();
  try {
    const claim = (await h.deps.store.projectContext("geo_ms")).claims.find(row => row.key === "dosing");
    const descriptor = { claimId: claim.id, claimKey: claim.key, claimVersion: claim.version,
      applicability: { population: claim.population ?? null, elements: claim.elements ?? null, inLabel: claim.inLabel ?? null, validUntil: claim.validUntil ?? null, evidenceLevel: claim.evidenceLevel ?? null }, evidence: claim.quote };
    const original = { ...descriptor, text: WRONG, verdict: "wrong" };
    await database.query(`INSERT INTO evimed_geo.snapshots(id,user_id,geo_project_id,question_id,engine,asked_at,status,answer_text)
      VALUES('snap_origin','user_geo_ms','geo_ms','geo_ms_q1','deepseek','2026-09-25T14:00:00Z','valid',$1)`, [A_WRONG]);
    await database.query(`INSERT INTO evimed_geo.facts(snapshot_id,user_id,geo_project_id,statements,judged_at) VALUES('snap_origin','user_geo_ms','geo_ms',$1::jsonb,'2026-09-25T14:00:00Z')`, [JSON.stringify([original])]);
    // The error moved at .123456; one answer without it was asked at .123100,
    // before that, and one at .123900, after. Read into JavaScript the error's
    // time is .123, and the earlier answer read as later and closed it.
    await database.query(`INSERT INTO evimed_geo.errors (id, user_id, geo_project_id, fingerprint, engine, question_id, statement, status, confirm,
        created_at, updated_at)
      VALUES ('err_ms', 'user_geo_ms', 'geo_ms', 'dosing', 'deepseek', 'geo_ms_q1', $1, 'awaiting_remeasure', '{"status":"done"}'::jsonb,
        '2026-09-25T14:00:00Z', '2026-09-25T15:00:00.123456Z')`, [WRONG]);
    await database.query("UPDATE evimed_geo.errors SET claim_id=$1,first_snapshot_id='snap_origin',fingerprint=$2 WHERE id='err_ms'", [claim.id, errorFingerprint(original)]);
    const answer = async (/** @type {string} */ id, /** @type {string} */ askedAt) => {
      await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, geo_project_id, question_id, engine, asked_at, status, answer_text)
        VALUES ($1, 'user_geo_ms', 'geo_ms', 'geo_ms_q1', 'deepseek', $2, 'valid', $3)`, [id, askedAt, A_RIGHT]);
      await database.query(`INSERT INTO evimed_geo.facts (snapshot_id, user_id, geo_project_id, statements, judged_at, checks)
        VALUES ($1, 'user_geo_ms', 'geo_ms', $3::jsonb, $2, '{"judgementCoverage":{"status":"complete"}}'::jsonb)`, [id, askedAt, JSON.stringify([{ ...descriptor, text: '玛仕度肽每周注射一次', verdict: 'correct' }])]);
    };
    await answer("snap_before", "2026-09-25T15:00:00.123100Z");
    assert.equal((await tickErrors(h.deps)).closed, 0, "asked before the error moved");
    assert.equal((await rows(`SELECT status FROM evimed_geo.errors WHERE id = 'err_ms'`))[0].status, "awaiting_remeasure");
    await answer("snap_after", "2026-09-25T15:00:00.123900Z");
    assert.equal((await tickErrors(h.deps)).closed, 1, "asked after it, in the same millisecond: a later answer");
    const [closed] = await rows(`SELECT status, closed_snapshot_id FROM evimed_geo.errors WHERE id = 'err_ms'`);
    assert.deepEqual({ ...closed }, { status: "closed", closed_snapshot_id: "snap_after" });
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- the breaker

/** An inclusion channel double: the vendor's answer to a request is whatever `answer(requestId, polls)` says. */
function inclusionDouble(/** @type {(requestId: string, polls: number) => "pending" | "valid" | "throw"} */ answer) {
  /** @type {Map<string, number>} */
  const polls = new Map();
  return {
    engines: () => ["baidu"],
    submit: async (/** @type {any} */ task) => ({ requestId: `req_${task.thirdId}`, engine: task.engine }),
    poll: async (/** @type {string} */ engine, /** @type {string} */ requestId) => {
      const n = (polls.get(requestId) ?? 0) + 1;
      polls.set(requestId, n);
      const outcome = answer(requestId, n);
      if (outcome === "throw") throw new Error("the vendor is not answering");
      return outcome === "pending"
        ? { engine, surface: { mode: "inclusion" }, status: "pending", hit: null, requestId }
        : { engine, surface: { mode: "inclusion" }, status: "valid", hit: true, keywordRes: "玛仕度肽", requestId, shareUrl: null, screenshotUrl: null };
    },
  };
}

test("an inclusion check still pending past its age limit fails its job so the round closes; an answer inside or beyond it is kept (Q-7)", options, async () => {
  await reset();
  await seed("geo_q7", { engines: ["baidu"] });
  /** @type {string | null} */
  let answered = null;
  const inclusion = inclusionDouble((requestId) => (requestId === answered ? "valid" : "pending"));
  const h = await harness({ answers: () => ({ answer: A_RIGHT }), inclusion, config: { geoInclusionMaxHoldHours: 2 } });
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_q7", kind: "baseline" });
    assert.equal(round.planned, 3);
    assert.equal((await tickProbe(h.deps)).inclusion.submitted, 3);
    const held = await rows(`SELECT id, external_ref, submitted_at FROM evimed_geo.probe_jobs ORDER BY id`);
    assert.ok(held.every((job) => job.external_ref && job.submitted_at), "each job holds the vendor's request and says since when");

    // Pending for two minutes short of the limit: held again, not failed, and the round stays open.
    h.clock.advance(61_000);
    assert.equal((await tickProbe(h.deps)).inclusion.expired, 0);
    h.clock.advance(117 * 60_000);
    const inside = await tickProbe(h.deps);
    assert.deepEqual([inside.inclusion.polled, inside.inclusion.expired, inside.roundsFinished], [3, 0, 0]);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.probe_jobs WHERE status = 'leased'`))[0].n, 3);
    const stamps = await rows(`SELECT submitted_at FROM evimed_geo.probe_jobs`);
    assert.deepEqual(stamps.map((row) => row.submitted_at.toISOString()), held.map((job) => job.submitted_at.toISOString()), "the time is when the request was taken, not the last poll");

    // Past the limit: one request the vendor has answered by now is kept, the two still pending are given up on.
    answered = held[0].external_ref;
    h.clock.advance(3 * 60_000);
    const past = await tickProbe(h.deps);
    assert.deepEqual([past.inclusion.done, past.inclusion.expired, past.roundsFinished], [1, 2, 1]);
    const jobs = await rows(`SELECT status, error_code FROM evimed_geo.probe_jobs ORDER BY id`);
    assert.deepEqual(jobs.map((job) => [job.status, job.error_code]).sort(), [["done", null], ["failed", "inclusion_hold_expired"], ["failed", "inclusion_hold_expired"]]);
    const [closed] = await rows(`SELECT status FROM evimed_geo.rounds WHERE id = $1`, [round.roundId]);
    assert.equal(closed.status, "partial", "the round is closed, with the two questions unmeasured on that engine");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.snapshots`))[0].n, 1, "no answer is made up for them");
    assert.equal(h.state.inclusionTotals.expired, 2, "and the expiries are counted for the operator's metrics");
    assert.equal(h.state.inclusionTotals.done, 1);
  } finally {
    await h.probe.close();
  }
});

test("an inclusion poll that keeps failing is given up on at the same limit, and a job held before the time was kept starts counting at its next hold (Q-7)", options, async () => {
  await reset();
  await seed("geo_q7b", { engines: ["baidu"] });
  const inclusion = inclusionDouble(() => "throw");
  const h = await harness({ answers: () => ({ answer: A_RIGHT }), inclusion, config: { geoInclusionMaxHoldHours: 1 } });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_q7b", kind: "baseline", questionIds: ["geo_q7b_q1"] });
    await tickProbe(h.deps);
    // A job held by the build before this one has a request and no time. Its first hold here starts the clock; it is not failed by it.
    await database.query(`UPDATE evimed_geo.probe_jobs SET submitted_at = NULL`);
    h.clock.advance(6 * 60_000);
    const first = await tickProbe(h.deps);
    assert.deepEqual([first.inclusion.expired, first.roundsFinished], [0, 0]);
    const [stamped] = await rows(`SELECT submitted_at FROM evimed_geo.probe_jobs`);
    assert.ok(stamped.submitted_at && Math.abs(stamped.submitted_at.getTime() - h.clock.now().getTime()) < 5_000, "the clock started at that hold");
    // The vendor never answers a poll: 53 minutes on it is still held, an hour and five on it is not.
    h.clock.advance(53 * 60_000);
    assert.equal((await tickProbe(h.deps)).inclusion.expired, 0);
    h.clock.advance(12 * 60_000);
    const last = await tickProbe(h.deps);
    assert.deepEqual([last.inclusion.expired, last.roundsFinished], [1, 1]);
    assert.deepEqual((await rows(`SELECT status, error_code FROM evimed_geo.probe_jobs`)).map((job) => [job.status, job.error_code]), [["failed", "inclusion_hold_expired"]]);
  } finally {
    await h.probe.close();
  }
});

test("an engine that keeps returning a login page is paused, holds its round until a re-check fails, then the round finishes without it, and it resumes when its tab is back", options, async () => {
  await reset();
  await seed("geo_c");
  /** @type {Record<string, string>} */
  let tabs = { deepseek: "tab_found", doubao: "no_tab" };
  let doubaoAnswer = LOGIN;
  const h = await harness({
    answers: ({ engine }) => (engine === "doubao" ? { answer: doubaoAnswer } : { answer: A_Q3 }),
    providers: () => tabs,
  });
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_c", kind: "sentinel" });
    assert.equal(round.planned, 6);
    const first = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(first.asked, 6);
    assert.deepEqual(first.tripped, [], "three in a row is below the owner's five");
    h.clock.advance(3 * 60_000);
    const second = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(second.asked, 2, "the fifth login page in a row pauses doubao before its last retry");
    assert.deepEqual(second.tripped, ["doubao"]);
    assert.deepEqual(second.paused, ["doubao"]);
    assert.equal(second.roundsFinished, 0, "a fresh pause is not proof the engine is down: the round waits");
    assert.ok(h.alerts.some((event) => event.kind === "geo_probe_engine_paused" && event.engine === "doubao"));
    h.clock.advance(5 * 60_000);
    assert.equal((await tickProbe({ ...h.deps, maxAsks: 10 })).roundsFinished, 0, "still not re-checked");
    const [open] = await rows(`SELECT status FROM evimed_geo.rounds WHERE id = $1`, [round.roundId]);
    assert.equal(open.status, "running");

    // Ten minutes after the pause the tab is re-checked, still gone: now the round closes without it.
    const providersBefore = h.probe.providerCalls.count;
    h.clock.advance(6 * 60_000);
    const checked = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(h.probe.providerCalls.count, providersBefore + 1);
    assert.equal(checked.roundsFinished, 1, "the round finishes with the paused engine's jobs skipped");
    const [closed] = await rows(`SELECT status, done, failed FROM evimed_geo.rounds WHERE id = $1`, [round.roundId]);
    assert.deepEqual({ ...closed }, { status: "partial", done: 3, failed: 3 });
    const skipped = await rows(`SELECT engine, error_code FROM evimed_geo.probe_jobs WHERE round_id = $1 AND status = 'skipped'`, [round.roundId]);
    assert.deepEqual(skipped.map((row) => [row.engine, row.error_code]), [["doubao", "engine_paused"], ["doubao", "engine_paused"], ["doubao", "engine_paused"]]);

    await tickParse({ ...h.deps, maxParse: 20 });
    await tickMetrics(h.deps);
    const cells = await rows(`SELECT metric_id, scope, engine, variant, status, reason, numerator::float8 AS numerator, denominator::float8 AS denominator
      FROM evimed_geo.metrics WHERE round_id = $1`, [round.roundId]);
    assert.deepEqual({ ...cell(cells, { metric_id: "M-01", scope: "engine", engine: "doubao" }) }, {
      metric_id: "M-01", scope: "engine", engine: "doubao", variant: null, status: "absent", reason: "engine_absent", numerator: null, denominator: null,
    }, "absent — 未测 — never zero");
    assert.deepEqual(pick(cell(cells, { metric_id: "M-20", scope: "project", variant: null })), { numerator: 3, denominator: 3, status: "insufficient" },
      "the paused engine's answers are out of the round altogether");

    // The tab is listed again but still shows the login page: a listed tab is not enough.
    tabs = { deepseek: "tab_found", doubao: "tab_found" };
    h.clock.advance(10 * 60_000);
    const listedOnly = await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.deepEqual(listedOnly.resumed, [], "a tab that exists but does not answer stays paused");

    // Logged in again: the test ask answers, and it resumes at the next re-check.
    doubaoAnswer = A_Q3;
    h.clock.advance(10 * 60_000);
    const resumed = await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.deepEqual(resumed.resumed, ["doubao"]);
    assert.deepEqual(resumed.paused, []);
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- one prober

test("the advisory lock keeps a second prober from asking at the same time", options, async () => {
  await reset();
  await seed("geo_d");
  const h = await harness({ answers: () => ({ answer: A_Q3, delayMs: 150 }) });
  const other = new ControlPlaneDatabase({ databaseUrl: isolatedUrl, databasePoolMax: 4, databaseConnectionTimeoutMs: 2_000 });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_d", kind: "sentinel" });
    // Held elsewhere: this worker asks nothing.
    await database.withClient(async (client) => {
      await client.query("SELECT pg_advisory_lock(hashtext('evimed_geo_probe'))");
      try {
        const held = await tickProbe({ ...h.deps, maxAsks: 3 });
        assert.equal(held.probe, "locked");
        assert.equal(held.asked, 0);
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtext('evimed_geo_probe'))");
      }
    });
    assert.equal(h.probe.asks.length, 0);

    // Two workers, two pools, one moment: one asks, the other finds the lock.
    const second = { ...h.deps, store: new GeoMeasureStore(other), state: geoMeasureState() };
    // A store's first use runs its idempotent DDL (`ready()`, ALTER TABLE … ADD COLUMN IF NOT EXISTS: an AccessExclusive lock). The
    // second pool is a second process that has already started, so its DDL is done before the two probers meet; run inside the
    // moment under test it deadlocks against the first prober's row locks, which says nothing about the advisory lock.
    await second.store.ready();
    const [left, right] = await Promise.all([tickProbe({ ...h.deps, maxAsks: 3 }), tickProbe({ ...second, maxAsks: 3 })]);
    assert.deepEqual([left.probe, right.probe].sort(), [null, "locked"].sort());
    assert.equal(left.asked + right.asked, 3);
    assert.equal(h.probe.maxInFlight, 1, "never two asks in flight");
  } finally {
    await other.close();
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- when and how much

test("big baseline rounds wait for the night window, small rounds do not, the weekly cap holds, and a busy probe backs off without spending attempts", options, async () => {
  await reset();
  await seed("geo_e");
  const h = await harness({ answers: () => ({ answer: A_Q3 }), clock: "2026-09-25T04:00:00Z" }); // noon in Shanghai
  try {
    const big = await enqueueRound(h.deps, { geoProjectId: "geo_e", kind: "baseline", repeat: 11 });
    assert.equal(big.planned, 66);
    await database.query(`UPDATE evimed_geo.question_sets SET contract=$2::jsonb WHERE geo_project_id=$1`, ["geo_e", JSON.stringify({ samplingMode: "recurring", engines: ["deepseek", "doubao"], repeats: 2 })]);
    const content = new GeoStore({ database });
    const preview = await previewGeoConfirmationAuthorization(content, "user_geo_e", "geo_e");
    await authorizeGeoConfirmation(content, "user_geo_e", "geo_e", "user_geo_e", preview.token, () => new Date("2026-01-01T00:00:00Z"));
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ('snap_e','user_geo_e','geo_e','deepseek','geo_e_q1','2026-09-18T04:00:00Z','valid')`);
    await database.query(`INSERT INTO evimed_geo.errors (id,user_id,geo_project_id,fingerprint,engine,question_id,first_snapshot_id,status,created_at,updated_at) VALUES ('error_e','user_geo_e','geo_e','fp','deepseek','geo_e_q1','snap_e','open',$1,$1)`, [h.clock.now().toISOString()]);
    const noon = await tickProbe({ ...h.deps, maxAsks: 5 });
    assert.equal(noon.asked, 0);
    assert.equal(noon.held.night, 66);
    assert.equal(h.probe.asks.length, 0);

    await enqueueRound(h.deps, { geoProjectId: "geo_e", kind: "confirm", questionIds: ["geo_e_q1"], engines: ["deepseek"], repeat: 2, ref: { errorId: "error_e", questionId: "geo_e_q1", engine: "deepseek" } });
    const small = await tickProbe({ ...h.deps, maxAsks: 5 });
    assert.equal(small.asked, 2, "a confirmation round runs any time");

    h.clock.set("2026-09-25T15:00:00Z"); // 23:00
    assert.equal((await tickProbe({ ...h.deps, maxAsks: 3 })).asked, 3);

    const capped = { ...h.deps, config: { ...h.config, geoWeeklyAskCap: 6 } };
    const cap = await tickProbe({ ...capped, maxAsks: 5 });
    assert.equal(cap.asked, 1, "the sixth ask of the week is the last");
    assert.ok(cap.held.cap > 0);
    // Next week the cap is fresh.
    h.clock.set("2026-09-28T15:00:00Z");
    assert.equal((await tickProbe({ ...capped, maxAsks: 2 })).asked, 2);

    // Busy: the job goes back unspent and the queue backs off.
    h.script.ask = () => ({ status: 409 });
    const busy = await tickProbe({ ...h.deps, maxAsks: 5 });
    assert.equal(busy.busy, 1);
    assert.equal(busy.asked, 0);
    assert.equal(busy.probe, "busy_backoff");
    const bounced = await rows(`SELECT attempts, status FROM evimed_geo.probe_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1`);
    assert.deepEqual({ ...bounced[0] }, { attempts: 0, status: "queued" });
    const asksBefore = h.probe.asks.length;
    assert.equal((await tickProbe({ ...h.deps, maxAsks: 5 })).probe, "busy_backoff");
    assert.equal(h.probe.asks.length, asksBefore, "no ask inside the backoff");
    h.script.ask = () => ({ answer: A_Q3 });
    h.clock.advance(5_000);
    assert.equal((await tickProbe({ ...h.deps, maxAsks: 1 })).asked, 1);
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- Baidu through the inclusion channel

test("Baidu is measured through the inclusion channel: a snapshot without text, mention cells only, accuracy and citation not measurable", options, async () => {
  await reset();
  await seed("geo_f", { engines: ["deepseek", "baidu"] });
  /** @type {Map<string, number>} */
  const polls = new Map();
  /** @type {any[]} */
  const submitted = [];
  const inclusion = {
    engines: () => ["baidu"],
    submit: async (/** @type {any} */ task) => {
      submitted.push(task);
      return { requestId: `req_${task.thirdId}`, engine: task.engine };
    },
    poll: async (/** @type {string} */ engine, /** @type {string} */ requestId) => {
      const n = (polls.get(requestId) ?? 0) + 1;
      polls.set(requestId, n);
      return n === 1
        ? { engine, surface: { mode: "inclusion" }, status: "pending", hit: null, requestId }
        : { engine, surface: { mode: "inclusion" }, status: "valid", hit: true, keywordRes: "玛仕度肽", requestId, shareUrl: null, screenshotUrl: null };
    },
  };
  const h = await harness({ answers: () => ({ answer: A_RIGHT }), inclusion });
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_f", kind: "baseline" });
    assert.deepEqual(round.engines, ["deepseek", "baidu"]);
    const first = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(first.inclusion.submitted, 3);
    assert.equal(first.asked, 3);
    assert.deepEqual(submitted[0].keywords, ["玛仕度肽", "信尔美"]);
    h.clock.advance(61_000);
    assert.equal((await tickProbe(h.deps)).inclusion.polled, 3);
    h.clock.advance(61_000);
    const done = await tickProbe(h.deps);
    assert.equal(done.inclusion.done, 3);
    assert.equal(done.roundsFinished, 1);
    assert.equal(h.probe.asks.filter((ask) => ask.engine === "baidu").length, 0, "Baidu never reaches the probe host");
    const [inclusionSnapshot] = await rows(`SELECT answer_text, surface, status FROM evimed_geo.snapshots WHERE engine = 'baidu' LIMIT 1`);
    assert.equal(inclusionSnapshot.answer_text, null);
    assert.equal(inclusionSnapshot.surface.mode, "inclusion");

    assert.equal((await tickParse({ ...h.deps, maxParse: 20 })).parsed, 3, "only the probe's answers need the judge");
    await tickMetrics(h.deps);
    const cells = await rows(`SELECT metric_id, scope, engine, status, reason, numerator::float8 AS numerator, denominator::float8 AS denominator
      FROM evimed_geo.metrics WHERE round_id = $1 AND scope = 'engine' AND engine = 'baidu'`, [round.roundId]);
    assert.deepEqual(pick(cell(cells, { metric_id: "M-01" })), { numerator: 3, denominator: 3, status: "insufficient" });
    for (const metricId of ["M-06", "M-08", "M-10"]) {
      assert.deepEqual({ status: cell(cells, { metric_id: metricId }).status, reason: cell(cells, { metric_id: metricId }).reason },
        { status: "not_measurable", reason: "inclusion_channel" }, metricId);
    }

    // Without the channel, Baidu stays on the round and gets no jobs: 未测.
    const without = await enqueueRound({ ...h.deps, inclusion: null }, { geoProjectId: "geo_f", kind: "weekly" });
    assert.deepEqual(without.absentEngines, ["baidu"]);
    assert.equal(without.planned, 3);
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- noise and net effect

test("a noise round writes the noise bands, and the net effect is not computed before a follow-up or with too few clean controls", options, async () => {
  await reset();
  await seed("geo_g");
  const h = await harness({ answers: ({ question }) => ({ answer: question === Q3 ? A_Q3 : A_RIGHT }) });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_g", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    await tickMetrics(h.deps);

    const noise = await enqueueRound(h.deps, { geoProjectId: "geo_g", kind: "noise" });
    assert.equal(noise.planned, 30, "3 questions × 5 repeats × 2 engines");
    await tickProbe({ ...h.deps, maxAsks: 40 });
    await tickParse({ ...h.deps, maxParse: 40 });
    await tickMetrics(h.deps);
    const bands = await rows(`SELECT variant, status, value::float8 AS value, data_type FROM evimed_geo.metrics
      WHERE round_id = $1 AND metric_id = 'NOISE' ORDER BY variant`, [noise.roundId]);
    assert.deepEqual(bands.map((row) => [row.variant, row.status, row.value, row.data_type]), [
      ["M-01", "ok", 0, "derived"], ["M-03", "ok", 0, "derived"], ["M-10", "ok", 0, "derived"],
    ], "the same answers five times: a band of zero, measured");

    h.clock.advance(7 * 86_400_000);
    const weekly = await enqueueRound(h.deps, { geoProjectId: "geo_g", kind: "weekly" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    await tickMetrics(h.deps);
    const net = await rows(`SELECT scope, pool, variant, status, reason, data_type FROM evimed_geo.metrics WHERE round_id = $1 AND metric_id = 'NET'`, [weekly.roundId]);
    assert.ok(net.length >= 9);
    assert.ok(net.every((row) => row.status === "not_measurable" && row.reason === "too_few_control_groups" && row.data_type === "derived"));
    assert.ok(net.some((row) => row.scope === "project" && row.variant === "M-19" && row.pool === null));
  } finally {
    await h.probe.close();
  }
});

test("a round no engine answered in is not measured: the last net effect stands and the sources keep their citation counts (2026-10-25)", options, async () => {
  await reset();
  await seed("geo_z");
  const NEWS = [{ title: "新闻", url: "https://news.example.org/a" }];
  const h = await harness({ answers: ({ question }) => (question === Q1 ? { answer: A_RIGHT, searchResults: NEWS } : { answer: A_RIGHT }) });
  try {
    const measureOne = async (/** @type {string} */ kind) => {
      const round = await enqueueRound(h.deps, { geoProjectId: "geo_z", kind });
      await tickProbe({ ...h.deps, maxAsks: 10 });
      await tickParse({ ...h.deps, maxParse: 20 });
      await tickMetrics(h.deps);
      return round.roundId;
    };
    await measureOne("baseline");
    h.clock.advance(7 * 86_400_000);
    const answered = await measureOne("weekly");
    const sources = async () => rows(`SELECT domain, cited, mentions_ours FROM evimed_geo.sources WHERE geo_project_id = 'geo_z' ORDER BY domain`);
    const counted = await sources();
    assert.ok(counted.some((row) => row.domain === "news.example.org" && Object.keys(row.cited).length > 0), "the answered week counted its citations");
    const latestNet = async () => (await rows(`SELECT round_id FROM evimed_geo.metrics WHERE geo_project_id = 'geo_z' AND metric_id = 'NET'
      ORDER BY computed_at DESC, id LIMIT 1`))[0]?.round_id ?? null;
    assert.equal(await latestNet(), answered);

    // The next week the probe host is down: every engine paused, every job skipped.
    h.clock.advance(7 * 86_400_000);
    const empty = await enqueueRound(h.deps, { geoProjectId: "geo_z", kind: "weekly" });
    const closed = await store.finishRound(empty.roundId, { now: h.clock.now(), skip: [{ engines: ["deepseek", "doubao"], code: "engine_paused" }] });
    assert.equal(closed?.status, "partial");
    assert.equal((await store.roundsToMeasure(["weekly"], 10)).includes(empty.roundId), false, "nothing to measure");
    await tickMetrics(h.deps);
    assert.deepEqual(await rows(`SELECT id FROM evimed_geo.metrics WHERE round_id = $1`, [empty.roundId]), [], "no cell is written for it");

    // Even measured by hand, it writes no net effect and leaves the citation counts alone.
    h.clock.advance(60_000);
    await measureRound(h.deps, empty.roundId);
    assert.deepEqual(await rows(`SELECT id FROM evimed_geo.metrics WHERE round_id = $1 AND metric_id = 'NET'`, [empty.roundId]), []);
    assert.equal(await latestNet(), answered, "the net effect of the last week with answers stands");
    assert.deepEqual(await sources(), counted, "the counts the market ranks outlets by are untouched");
  } finally {
    await h.probe.close();
  }
});

test("an engine paused part-way through a round is out of its coverage key, as it is out of its cells (2026-10-25)", options, async () => {
  await reset();
  await seed("geo_k");
  const h = await harness({ answers: ({ question }) => ({ answer: question === Q3 ? A_Q3 : A_RIGHT }) });
  try {
    const baseline = await enqueueRound(h.deps, { geoProjectId: "geo_k", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(7 * 86_400_000);
    const weekly = await enqueueRound(h.deps, { geoProjectId: "geo_k", kind: "weekly" });
    // The first question on both engines, then 豆包 is paused (a failed re-check): the rest of its jobs are skipped.
    await tickProbe({ ...h.deps, maxAsks: 2 });
    const at = h.clock.now().getTime();
    h.state.breaker.seed({ doubao: Array(h.state.breaker.threshold).fill("failed") }, at);
    h.state.breaker.checked("doubao", at, false);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    const skipped = await rows(`SELECT engine FROM evimed_geo.probe_jobs WHERE round_id = $1 AND status = 'skipped' AND error_code = 'engine_paused'`, [weekly.roundId]);
    assert.ok(skipped.length > 0 && skipped.every((row) => row.engine === "doubao"));
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.snapshots WHERE round_id = $1 AND engine = 'doubao' AND status = 'valid'`, [weekly.roundId]))[0].n, 1,
      "豆包 answered its first question before it was paused");
    await tickParse({ ...h.deps, maxParse: 20 });
    await tickMetrics(h.deps);

    const coverages = await roundCoverages(database, [baseline.roundId, weekly.roundId]);
    const [measured] = await rows(`SELECT ref -> 'balance' -> 'engines' AS engines FROM evimed_geo.rounds WHERE id = $1`, [weekly.roundId]);
    assert.deepEqual(measured.engines, ["deepseek"], "the cells are over DeepSeek alone");
    assert.deepEqual(coverages.get(weekly.roundId)?.engines, ["deepseek"], "and so is the key");
    assert.notEqual(coverageKeyOf(coverages.get(weekly.roundId)), coverageKeyOf(coverages.get(baseline.roundId)),
      "a one-engine week is not compared with the two-engine baseline");
  } finally {
    await h.probe.close();
  }
});

test("the net effect's baseline is the first baseline that heard an answer, not an earlier one whose every ask failed (2026-10-25)", options, async () => {
  await reset();
  await seed("geo_y");
  const round = (/** @type {string} */ id, /** @type {string} */ date) => database.query(
    `INSERT INTO evimed_geo.rounds (id, user_id, geo_project_id, kind, set_version, status, sample_date) VALUES ($1, 'user_geo_y', 'geo_y', 'baseline', 1, 'partial', $2)`,
    [id, date]);
  await round("gr_y_empty", "2026-09-01");
  await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, round_id, geo_project_id, engine, asked_at, status)
    VALUES ('gs_y_failed', 'user_geo_y', 'gr_y_empty', 'geo_y', 'deepseek', '2026-09-01T02:00:00Z', 'failed')`);
  await round("gr_y_heard", "2026-09-15");
  await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, round_id, geo_project_id, engine, asked_at, status)
    VALUES ('gs_y_valid', 'user_geo_y', 'gr_y_heard', 'geo_y', 'deepseek', '2026-09-15T02:00:00Z', 'valid')`);
  assert.equal(await store.baselineDate("geo_y", 1), "2026-09-15");
});

test("the net effect reads the arms' earlier cells: an insufficient cell with counts pools, one without is no observation, a computed row keeps its band (Q-2)", options, async () => {
  await reset();
  await seed("geo_n");
  const ENGINES = ["deepseek", "doubao"];
  // A measured round heard answers: the baseline is the first one that did (`baselineDate`).
  const round = async (/** @type {string} */ id, /** @type {string} */ kind, /** @type {string} */ date) => {
    await database.query(
      `INSERT INTO evimed_geo.rounds (id, user_id, geo_project_id, kind, set_version, status, sample_date, ref) VALUES ($1, 'user_geo_n', 'geo_n', $2, 1, 'done', $3, $4::jsonb)`,
      [id, kind, date, JSON.stringify({ balance: { engines: ENGINES } })]);
    await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, round_id, geo_project_id, engine, asked_at, status)
      VALUES ($1, 'user_geo_n', $2, 'geo_n', 'deepseek', $3::date, 'valid')`, [`gs_${id}`, id, date]);
  };
  const arm = (/** @type {string} */ roundId, /** @type {string} */ armName, /** @type {string} */ metricId, /** @type {string | null} */ pool, /** @type {Record<string, any>} */ cell) => ({
    scope: "arm", arm: armName, pool, metricId, dataType: "measured", ...cell,
  });
  const write = (/** @type {string} */ roundId, /** @type {any[]} */ rows) => store.writeMetrics({ roundId, geoProjectId: "geo_n", userId: "user_geo_n", computedAt: new Date("2026-10-06T00:00:00Z"), rows });
  await round("r-base", "baseline", "2026-09-01");
  await round("r-week", "weekly", "2026-10-06");
  // Mention (M-01) in P2: the baseline cells are ok (100 answers each); the week's are 8 answers, insufficient.
  await write("r-base", [
    arm("r-base", "pilot", "M-01", "P2", { numerator: 20, denominator: 100, value: 20, status: "ok" }),
    arm("r-base", "control", "M-01", "P2", { numerator: 20, denominator: 100, value: 20, status: "ok" }),
    // The index has no counts: its own status is the floor, and this one is under it.
    arm("r-base", "pilot", "M-19", null, { value: 40, status: "ok" }),
    arm("r-base", "control", "M-19", null, { value: 40, status: "ok" }),
  ]);
  await write("r-week", [
    arm("r-week", "pilot", "M-01", "P2", { numerator: 5, denominator: 8, value: 62.5, status: "insufficient" }),
    arm("r-week", "control", "M-01", "P2", { numerator: 2, denominator: 8, value: 25, status: "insufficient" }),
    arm("r-week", "pilot", "M-19", null, { value: 90, status: "insufficient" }),
    arm("r-week", "control", "M-19", null, { value: 41, status: "ok" }),
  ]);

  const percent = await store.armSeries({ geoProjectId: "geo_n", setVersion: 1, metricId: "M-01", pool: "P2" });
  assert.deepEqual(percent.pilot.map((point) => [point.date, point.value, point.numerator, point.denominator]),
    [["2026-09-01", 20, 20, 100], ["2026-10-06", 62.5, 5, 8]], "a cell under the floor keeps its counts, so the window can be held to the floor as a whole");
  const index = await store.armSeries({ geoProjectId: "geo_n", setVersion: 1, metricId: "M-19", pool: null });
  assert.deepEqual(index.pilot.map((point) => [point.date, point.value]), [["2026-09-01", 40], ["2026-10-06", null]], "an insufficient index cell is no observation");
  assert.deepEqual(index.control.map((point) => [point.date, point.value]), [["2026-09-01", 40], ["2026-10-06", 41]]);

  // The week's four weeks do not make thirty answers: no number, and the row says why.
  const input = { project: { id: "geo_n" }, round: { setVersion: 1, sampleDate: "2026-10-06" }, controlGroups: 4, engines: ENGINES };
  const thin = await netEffectRows(store, input);
  const row = (/** @type {any[]} */ rows, /** @type {string | null} */ pool, /** @type {string} */ variant) => rows.find((entry) => entry.pool === pool && entry.variant === variant);
  const mention = row(thin, "P2", "M-01");
  assert.deepEqual([mention.status, mention.reason, mention.value], ["not_measurable", "insufficient_sample", null]);
  const gvi = row(thin, null, "M-19");
  assert.deepEqual([gvi.status, gvi.value], ["not_measurable", null], "the pilot's current index cell is out, so its window has no value");

  // A computed row keeps the band it was judged against: through the store's writer, onto the row.
  await write("r-week", [{ scope: "project", pool: null, metricId: "NET", variant: "M-19", value: 7, numerator: 7, denominator: 0, status: "ok", reason: "up", dataType: "derived", noiseBand: 5, noiseMeasured: false },
    { scope: "pool", pool: "P2", metricId: "NET", variant: "M-01", value: 3, numerator: 3, denominator: 0, status: "ok", reason: "flat", dataType: "derived", noiseBand: 4.5, noiseMeasured: true },
    { scope: "pool", pool: "P3", metricId: "NET", variant: "M-08", value: null, status: "not_measurable", reason: "insufficient_sample", dataType: "derived" }]);
  const stored = await rows(`SELECT variant, noise_band::float8 AS noise_band, noise_measured FROM evimed_geo.metrics WHERE metric_id = 'NET' ORDER BY variant`);
  assert.deepEqual(stored, [{ variant: "M-01", noise_band: 4.5, noise_measured: true }, { variant: "M-08", noise_band: null, noise_measured: null },
    { variant: "M-19", noise_band: 5, noise_measured: false }]);
});

// ---------------------------------------------------------------- the arms a net effect compares (Q-3)

/**
 * A finished round whose answers are seeded straight into the tables: `mentions[groupId]` of each group's questions mention our product.
 * @param {{ project: string, id: string, kind: string, date: string, factsAt: string, groups: Record<string, string[]>, mentions: Record<string, number> }} spec
 */
async function seededRound({ project, id, kind, date, factsAt, groups, mentions }) {
  await database.query(`INSERT INTO evimed_geo.rounds (id, user_id, geo_project_id, kind, set_version, engines, status, planned, done, sample_date, created_at, started_at, finished_at)
    VALUES ($1, $2, $3, $4, 1, ARRAY['deepseek'], 'done', 0, 0, $5::date, $6, $6, $6)`, [id, `user_${project}`, project, kind, date, factsAt]);
  for (const [groupId, questionIds] of Object.entries(groups)) {
    for (const [index, questionId] of questionIds.entries()) {
      const snapshot = `${id}_${questionId}`;
      const mentioned = index < (mentions[groupId] ?? 0);
      await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, round_id, geo_project_id, question_id, engine, asked_at, status, answer_text, citations, surface)
        VALUES ($1, $2, $3, $4, $5, 'deepseek', $6, 'valid', 'a seeded answer', '[]'::jsonb, '{"mode":"web"}'::jsonb)`, [snapshot, `user_${project}`, id, project, questionId, factsAt]);
      await database.query(`INSERT INTO evimed_geo.facts (snapshot_id, user_id, geo_project_id, brands, mentions_ours, first_ours, recommended_ours, retrieval_triggered,
          statements, failure_mode, judged_at, created_at, checks, judge_extract, parser_version) VALUES ($1, $2, $3, $4::jsonb, $5, $5, false, false, '[]'::jsonb, $6, $7, $7, '{"judgementCoverage":{"status":"complete"}}', '{"rubricVersion":"fixture-v1"}', 'parser-v1')`,
      [snapshot, `user_${project}`, project, JSON.stringify(mentioned ? [{ name: "玛仕度肽", ours: true, competitor: false, position: 1, inRecommendation: false, count: 1 }] : []),
        mentioned, mentioned ? "correct" : "omitted", factsAt]);
    }
  }
}

test("the net effect compares the groups both windows measured: a control group that leaves after the baseline leaves the baseline's control arm too (Q-3)", options, async () => {
  await reset();
  const names = (/** @type {string} */ prefix, /** @type {number} */ count) => Array.from({ length: count }, (_, index) => `${prefix}_q${index + 1}`);
  const pilot = names("pg", 30);
  const controls = Object.fromEntries(["c1", "c2", "c3", "c4"].map((id) => [id, names(id, 10)]));
  await seedGeoProject(database, {
    id: "geo_arm", userId: "user_geo_arm", projectId: "proj_geo_arm", engines: ["deepseek"],
    groups: [{ id: "pg", pool: "P2" }, ...Object.keys(controls).map((id) => ({ id, pool: "P2", isControl: true }))],
    questions: [...pilot.map((id) => ({ id, groupId: "pg", text: `pilot ${id}` })), ...Object.entries(controls).flatMap(([group, ids]) => ids.map((id) => ({ id, groupId: group, text: `control ${id}` })))],
    claims: [DOSING],
  });
  const groups = { pg: pilot, ...controls };
  const skipKimi = async roundId => {
    await database.query(`UPDATE evimed_geo.rounds SET engines=ARRAY['deepseek','kimi'] WHERE id=$1`, [roundId]);
    await database.query(`INSERT INTO evimed_geo.probe_jobs(id,user_id,round_id,geo_project_id,question_id,engine,repeat_index,status,attempts,error_code)
      VALUES($1,'user_geo_arm',$2,'geo_arm','pg_q1','kimi',0,'skipped',0,'engine_paused')`, [`skipped-${roundId}`, roundId]);
  };
  const net = async (/** @type {string} */ roundId) => (await rows(`SELECT numerator::float8 AS pilot_change, denominator::float8 AS control_change, value::float8 AS net, status, reason
    FROM evimed_geo.metrics WHERE round_id = $1 AND metric_id = 'NET' AND scope = 'pool' AND pool = 'P2' AND variant = 'M-01'`, [roundId]))[0];

  // The baseline: the pilot mentions us in 6 of 30 answers, each of the first three control groups in 2 of 10, the fourth in 8 of 10.
  await seededRound({ project: "geo_arm", id: "r_base", kind: "baseline", date: "2026-08-01", factsAt: "2026-08-01T10:00:00Z", groups,
    mentions: { pg: 6, c1: 2, c2: 2, c3: 2, c4: 8 } });
  await skipKimi("r_base");
  assert.equal((await tickMetrics({ store, now: () => new Date("2026-08-02T00:00:00Z") })).rounds, 1);
  assert.deepEqual((await rows(`SELECT value::float8 AS value, denominator::float8 AS denominator FROM evimed_geo.metrics WHERE round_id = 'r_base' AND scope = 'arm' AND arm = 'control'
    AND pool = 'P2' AND metric_id = 'M-01'`)).map((row) => [row.value, row.denominator]), [[35, 40]], "the baseline's control arm was the four groups");

  // A later rejudgment must not rewrite the already-computed baseline input.
  await database.query(`UPDATE evimed_geo.facts SET mentions_ours=false, judge_extract='{"rubricVersion":"later"}' WHERE snapshot_id LIKE 'r_base_c1_%'`);
  // The fourth control group is touched by an article after the baseline: it leaves the control arm from now on.
  await database.query(`INSERT INTO evimed_geo.articles (id, user_id, geo_project_id, group_id, status, safety) VALUES ('a_c4', 'user_geo_arm', 'geo_arm', 'c4', 'draft', 'clear')`);
  // Five weeks on: the pilot has risen to 12 of 30, the three clean control groups have not moved (and the fourth is still answered).
  await seededRound({ project: "geo_arm", id: "r_week", kind: "weekly", date: "2026-09-05", factsAt: "2026-09-05T10:00:00Z", groups,
    mentions: { pg: 12, c1: 2, c2: 2, c3: 2, c4: 8 } });
  await skipKimi("r_week");
  assert.equal((await tickMetrics({ store, now: () => new Date("2026-09-06T00:00:00Z") })).rounds, 1);

  // The control arm is c1–c3 in both windows: 20 % then 20 %, no change; the pilot gained 20 points. (Against the baseline's four groups
  // the control arm read 35 % then 20 %, a fall of 15 points that no group suffered, and the net effect 35.)
  const effect = await net("r_week");
  const [savedNet] = await rows(`SELECT * FROM evimed_geo.metrics WHERE round_id='r_week' AND metric_id='NET' AND scope='pool' AND pool='P2' AND variant='M-01'`);
  const proofs = await rows(`SELECT generation,round_id,payload FROM evimed_geo.metric_input_snapshots WHERE generation=ANY($1::text[])`, [savedNet.assessment.generations.map(item => item.generation)]);
  const snapshots = new Map(proofs.map(item => [item.generation, { generation: item.generation, roundId: item.round_id, payload: item.payload }]));
  const { verifyFrozenNetRow } = await import("../src/geoMetricsJob.mjs");
  assert.equal(verifyFrozenNetRow(savedNet, snapshots), true);
  assert.equal(verifyFrozenNetRow({ ...savedNet, value: 999 }, snapshots), false);
  assert.equal(verifyFrozenNetRow({ ...savedNet, noise_band: 99 }, snapshots), false, "the default threshold is part of the proof");
  assert.equal(verifyFrozenNetRow(savedNet, new Map()), false);
  const skippedEngineSnapshots = new Map([...snapshots].map(([key, value]) => {
    const copy = structuredClone(value); copy.payload.options.engines = ["deepseek", "kimi"]; return [key, copy];
  }));
  assert.equal(verifyFrozenNetRow(savedNet, skippedEngineSnapshots), true,
    "the stable actual engine cohort, not the planned-but-skipped engine, is the proof basis");
  assert.deepEqual({ ...effect }, { pilot_change: 20, control_change: 0, net: 20, status: "ok", reason: "up" });
  // The cells each round stored stay as they were measured.
  assert.deepEqual((await rows(`SELECT value::float8 AS value FROM evimed_geo.metrics WHERE round_id = 'r_base' AND scope = 'arm' AND arm = 'control' AND pool = 'P2' AND metric_id = 'M-01'`)).map((row) => row.value), [35]);
  assert.deepEqual((await rows(`SELECT value::float8 AS value FROM evimed_geo.metrics WHERE round_id = 'r_week' AND scope = 'arm' AND arm = 'control' AND pool = 'P2' AND metric_id = 'M-01'`)).map((row) => row.value), [20]);
  // A measured noise band carries the exact independent frozen noise generation.
  await seededRound({ project: "geo_arm", id: "r_noise", kind: "noise", date: "2026-08-20", factsAt: "2026-08-20T10:00:00Z", groups: { pg: pilot }, mentions: { pg: 6 } });
  await skipKimi("r_noise");
  for (const question of pilot) {
    for (const repeat of [0, 1]) await database.query(`INSERT INTO evimed_geo.probe_jobs(id,user_id,round_id,geo_project_id,question_id,engine,repeat_index,status,attempts)
      VALUES($1,'user_geo_arm','r_noise','geo_arm',$2,'deepseek',$3,'done',1)`, [`noise-job-${question}-${repeat}`, question, repeat]);
    await database.query(`UPDATE evimed_geo.snapshots SET probe_job_id=$1 WHERE id=$2`, [`noise-job-${question}-0`, `r_noise_${question}`]);
    await database.query(`INSERT INTO evimed_geo.snapshots(id,user_id,round_id,geo_project_id,question_id,engine,asked_at,status,answer_text,citations,surface,probe_job_id)
      SELECT $1,user_id,round_id,geo_project_id,question_id,engine,asked_at,status,answer_text,citations,surface,$2 FROM evimed_geo.snapshots WHERE id=$3`, [`r_noise_${question}_repeat`, `noise-job-${question}-1`, `r_noise_${question}`]);
    await database.query(`INSERT INTO evimed_geo.facts(snapshot_id,user_id,geo_project_id,brands,mentions_ours,first_ours,recommended_ours,retrieval_triggered,statements,failure_mode,judged_at,created_at,checks,judge_extract,parser_version)
      SELECT $1,user_id,geo_project_id,brands,mentions_ours,first_ours,recommended_ours,retrieval_triggered,statements,failure_mode,judged_at,created_at,checks,judge_extract,parser_version FROM evimed_geo.facts WHERE snapshot_id=$2`, [`r_noise_${question}_repeat`, `r_noise_${question}`]);
  }
  await database.query(`UPDATE evimed_geo.facts SET mentions_ours=true,first_ours=true,brands='[{"name":"玛仕度肽","ours":true,"count":1}]'::jsonb
    WHERE snapshot_id=ANY($1::text[])`, [pilot.slice(6, 10).map(question => `r_noise_${question}_repeat`)]);
  await measureRound({ store, now: () => new Date("2026-09-06T01:00:00Z") }, "r_noise");
  await measureRound({ store, now: () => new Date("2026-09-06T02:00:00Z") }, "r_week");
  const [measuredNet] = await rows(`SELECT * FROM evimed_geo.metrics WHERE round_id='r_week' AND metric_id='NET' AND scope='pool' AND pool='P2' AND variant='M-01'`);
  assert.equal(measuredNet.noise_measured, true);
  assert.ok(Number(measuredNet.noise_band) > 0);
  const refs = [...measuredNet.assessment.generations.map(item => item.generation), measuredNet.assessment.noise.generation];
  const measuredInputs = await rows(`SELECT generation,round_id,payload FROM evimed_geo.metric_input_snapshots WHERE generation=ANY($1::text[])`, [refs]);
  const measuredMap = new Map(measuredInputs.map(item => [item.generation, { generation: item.generation, roundId: item.round_id, payload: item.payload }]));
  assert.equal(verifyFrozenNetRow(measuredNet, measuredMap), true);
  assert.equal(verifyFrozenNetRow({ ...measuredNet, noise_band: 99 }, measuredMap), false);
  const noiseKey = measuredNet.assessment.noise.generation;
  const fastControl = new Map([...measuredMap].map(([key, value]) => {
    const copy = structuredClone(value);
    for (const row of copy.payload.rows) Object.assign(row.surface, { deep: false, newChat: false, city: "北京" });
    return [key, copy];
  }));
  assert.equal(verifyFrozenNetRow(measuredNet, fastControl), true, "the same fast sampling surface remains comparable");
  for (const [field, value] of [["deep", true], ["newChat", true], ["city", "上海"]]) {
    const altered = new Map(fastControl); const noiseInput = structuredClone(altered.get(noiseKey));
    for (const row of noiseInput.payload.rows) row.surface[field] = value;
    altered.set(noiseKey, noiseInput);
    assert.equal(verifyFrozenNetRow(measuredNet, altered), false, `noise surface ${field} must match the compared samples`);
  }
  const harmless = new Map(fastControl); const extra = structuredClone(harmless.get(noiseKey));
  for (const row of extra.payload.rows) Object.assign(row.surface, { transport: "fixture", responseDigest: "unrelated", measurementContract: { samplingMode: "noise", repeats: 9 } });
  harmless.set(noiseKey, extra);
  assert.equal(verifyFrozenNetRow(measuredNet, harmless), true, "transport metadata and different noise repeat counts do not define the sampling surface");
  for (const field of ["parserVersion", "rubricVersion", "brands"]) {
    const altered = new Map(measuredMap); const original = structuredClone(altered.get(noiseKey));
    const input = original.payload.rows.find(row => row.facts);
    if (field === "parserVersion") input.facts.parserVersion = "different";
    else if (field === "rubricVersion") input.facts.judgeExtract.rubricVersion = "different";
    else input.facts.brands = [];
    altered.set(noiseKey, original);
    assert.equal(verifyFrozenNetRow(measuredNet, altered), false, `tampered noise ${field} is not proof`);
  }
  const missingNoise = new Map(measuredMap); missingNoise.delete(noiseKey);
  assert.equal(verifyFrozenNetRow(measuredNet, missingNoise), false);
  await database.query(`UPDATE evimed_geo.snapshots SET surface=jsonb_set(surface,'{deep}','true'::jsonb) WHERE round_id='r_noise'`);
  await measureRound({ store, now: () => new Date("2026-09-06T02:10:00Z") }, "r_noise");
  await measureRound({ store, now: () => new Date("2026-09-06T02:20:00Z") }, "r_week");
  assert.deepEqual([(await net("r_week")).status, (await net("r_week")).reason], ["not_measurable", "noise_basis_unrecorded"]);
  await database.query(`UPDATE evimed_geo.snapshots SET surface=surface - 'deep' WHERE round_id='r_noise'`);
  await database.query(`UPDATE evimed_geo.facts SET parser_version='changed',judge_extract='{"rubricVersion":"later"}' WHERE snapshot_id='r_noise_pg_q1'`);
  assert.equal(verifyFrozenNetRow(measuredNet, measuredMap), true, "later facts never rewrite the frozen proof");
  await measureRound({ store, now: () => new Date("2026-09-06T03:00:00Z") }, "r_noise");
  await measureRound({ store, now: () => new Date("2026-09-06T04:00:00Z") }, "r_week");
  assert.deepEqual([(await net("r_week")).status, (await net("r_week")).reason], ["not_measurable", "noise_basis_unrecorded"]);
  // Preserve this test's later independent Q3 cases without a noise band.
  await database.query(`DELETE FROM evimed_geo.metrics WHERE round_id='r_noise' AND metric_id='NOISE'`);

  // Each round records which groups its arms were.
  const [recorded] = await rows(`SELECT ref -> 'balance' -> 'arms' AS arms FROM evimed_geo.rounds WHERE id = 'r_week'`);
  assert.deepEqual(recorded.arms, { pilot: ["pg"], control: ["c1", "c2", "c3"] });
  const [baseline] = await rows(`SELECT ref -> 'balance' -> 'arms' AS arms FROM evimed_geo.rounds WHERE id = 'r_base'`);
  assert.deepEqual(baseline.arms, { pilot: ["pg"], control: ["c1", "c2", "c3", "c4"] });

  const frozen = await rows(`SELECT computation_generation FROM evimed_geo.metrics WHERE round_id='r_base' AND scope='arm' LIMIT 1`);
  assert.ok(frozen[0].computation_generation);
  assert.equal((await rows(`SELECT count(*)::int AS count FROM evimed_geo.metric_input_snapshots WHERE generation=$1`, [frozen[0].computation_generation]))[0].count, 1);

  // A baseline measured before the arms were recorded is compared by the groups its answers belong to: the same number.
  await database.query(`UPDATE evimed_geo.rounds SET ref = ref #- '{balance,arms}' WHERE id = 'r_base'`);
  assert.equal((await rows(`SELECT ref -> 'balance' -> 'arms' AS arms FROM evimed_geo.rounds WHERE id = 'r_base'`))[0].arms, null);
  await measureRound({ store, now: () => new Date("2026-09-07T00:00:00Z") }, "r_week");
  assert.deepEqual({ ...(await net("r_week")) }, { pilot_change: 20, control_change: 0, net: 20, status: "ok", reason: "up" });

  // With the fourth group clean again the arm is the same four groups in both windows: the stored cells are the comparison (35 % both times).
  await database.query(`DELETE FROM evimed_geo.articles WHERE id = 'a_c4'`);
  await measureRound({ store, now: () => new Date("2026-09-08T00:00:00Z") }, "r_week");
  assert.deepEqual({ ...(await net("r_week")) }, { pilot_change: 20, control_change: 0, net: 20, status: "ok", reason: "up" });
  assert.deepEqual((await rows(`SELECT value::float8 AS value FROM evimed_geo.metrics WHERE round_id = 'r_week' AND scope = 'arm' AND arm = 'control' AND pool = 'P2' AND metric_id = 'M-01'`)).map((row) => row.value), [35]);
  await assert.rejects(store.writeMetrics({ roundId: "r_week", geoProjectId: "geo_arm", userId: "user_geo_arm", computedAt: new Date(),
    generation: "atomic-failure-fixture", snapshot: { version: 1, rows: [] }, rows: [{ scope: "arm", arm: "pilot", metricId: "M-01", status: "invalid" }] }));
  assert.equal((await rows(`SELECT count(*)::int AS count FROM evimed_geo.metric_input_snapshots WHERE generation='atomic-failure-fixture'`))[0].count, 0);
  for (const [field, change, restore] of [
    ["judge_extract", `'{}'::jsonb`, `'{"rubricVersion":"fixture-v1"}'::jsonb`],
    ["judged_at", 'NULL', `'2026-09-05T10:00:00Z'::timestamptz`],
    ["parser_version", "'changed-parser'", "'parser-v1'"],
  ]) {
    await database.query(`UPDATE evimed_geo.facts SET ${field}=${change} WHERE snapshot_id='r_week_pg_q1'`);
    await measureRound({ store, now: () => new Date("2026-09-09T00:00:00Z") }, "r_week");
    assert.equal((await net("r_week")).status, "not_measurable");
    assert.equal((await net("r_week")).net, null);
    await database.query(`UPDATE evimed_geo.facts SET ${field}=${restore} WHERE snapshot_id='r_week_pg_q1'`);
  }
  await database.query(`UPDATE evimed_geo.snapshots SET surface='{"mode":"other"}' WHERE id='r_week_pg_q1'`);
  await measureRound({ store, now: () => new Date("2026-09-09T00:00:00Z") }, "r_week");
  assert.equal((await net("r_week")).status, "not_measurable");
  await database.query(`UPDATE evimed_geo.snapshots SET surface='{"mode":"web"}' WHERE id='r_week_pg_q1'`);
  await database.query(`UPDATE evimed_geo.questions SET pool='P3' WHERE id='pg_q1'`);
  await measureRound({ store, now: () => new Date("2026-09-09T00:00:00Z") }, "r_week");
  assert.equal((await net("r_week")).status, "not_measurable");
  await database.query(`UPDATE evimed_geo.questions SET pool='P2' WHERE id='pg_q1'`);
  await database.query(`UPDATE evimed_geo.facts SET parser_version='changed-parser' WHERE snapshot_id='r_week_pg_q1'`);
  await measureRound({ store, now: () => new Date("2026-09-09T00:00:00Z") }, "r_week");
  assert.deepEqual([ (await net("r_week")).status, (await net("r_week")).reason ], ["not_measurable", "judge_version_unrecorded"]);
  await database.query(`UPDATE evimed_geo.facts SET parser_version='parser-v1' WHERE snapshot_id='r_week_pg_q1'`);
  await database.query(`DELETE FROM evimed_geo.metric_input_snapshots WHERE round_id='r_base'`);
  await measureRound({ store, now: () => new Date("2026-09-10T00:00:00Z") }, "r_week");
  assert.deepEqual([ (await net("r_week")).status, (await net("r_week")).reason ], ["not_measurable", "judge_version_unrecorded"]);
});

test("a round records what it left out: the valid answers nobody judged, beside the counts of every ask (Q-11)", options, async () => {
  await reset();
  const ids = Array.from({ length: 12 }, (_, index) => `u_q${index + 1}`);
  await seedGeoProject(database, {
    id: "geo_un", userId: "user_geo_un", projectId: "proj_geo_un", engines: ["deepseek"], groups: [{ id: "ug", pool: "P2" }],
    questions: ids.map((id) => ({ id, groupId: "ug", text: `question ${id}` })), claims: [DOSING],
  });
  await seededRound({ project: "geo_un", id: "r_un", kind: "baseline", date: "2026-08-01", factsAt: "2026-08-01T10:00:00Z", groups: { ug: ids }, mentions: { ug: 6 } });
  // The judge gave up on three of the answers: their facts rows carry no judgement.
  await database.query(`UPDATE evimed_geo.facts SET judged_at = NULL WHERE snapshot_id = ANY($1::text[])`, [ids.slice(0, 3).map((id) => `r_un_${id}`)]);
  assert.equal((await tickMetrics({ store, now: () => new Date("2026-08-02T00:00:00Z") })).rounds, 1);
  const [round] = await rows(`SELECT ref -> 'balance' -> 'denominators' AS denominators FROM evimed_geo.rounds WHERE id = 'r_un'`);
  assert.deepEqual({ ...round.denominators }, { snapshots: 9, inDenominator: 9, valid: 9, refusal: 0, suspect: 0, failed: 0, noiseExcluded: 0, repeatExcluded: 0, unparsed: 3 },
    "twelve asks: nine counted answers, three left out unjudged");
  const [share] = await rows(`SELECT numerator::float8 AS numerator, denominator::float8 AS denominator FROM evimed_geo.metrics WHERE round_id = 'r_un' AND scope = 'project' AND metric_id = 'M-20' AND variant IS NULL`);
  assert.deepEqual({ ...share }, { numerator: 9, denominator: 9 }, "the three are left out of the share, as of every rate: they are neither answers nor refusals to answer");
});

// ---------------------------------------------------------------- a probe that is not there

test("an unconfigured probe is a wait, not an absence; an unreachable one fails its asks, is retried, and pauses", options, async () => {
  await reset();
  await seed("geo_i");
  const h = await harness({ answers: () => ({ answer: A_Q3 }) });
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_i", kind: "sentinel" });
    const unconfigured = { ...h.deps, config: { ...h.config, geoProbeUrl: "" } };
    const waiting = await tickProbe(unconfigured);
    assert.equal(waiting.probe, "unconfigured");
    assert.equal(waiting.roundsFinished, 0);
    const [queued] = await rows(`SELECT status FROM evimed_geo.rounds WHERE id = $1`, [round.roundId]);
    assert.equal(queued.status, "queued", "the round waits for the probe; its engines are not marked absent");
    assert.ok(h.alerts.some((event) => event.kind === "geo_probe_unconfigured"));

    await h.probe.close();
    const down = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(down.asked, 5, "five unanswered asks in a row pause the host (the owner's threshold)");
    assert.equal(down.failed, 5);
    assert.equal(down.retried, 5);
    assert.ok(h.alerts.some((event) => event.kind === "geo_probe_host_down"));
    const failed = await rows(`SELECT status, warnings FROM evimed_geo.snapshots`);
    assert.ok(failed.every((row) => row.status === "failed" && row.warnings.includes("probe_error:geo_probe_unavailable")));
    assert.equal((await tickProbe({ ...h.deps, maxAsks: 10 })).probe, "host_paused");
    const jobs = await rows(`SELECT status, attempts FROM evimed_geo.probe_jobs WHERE round_id = $1 ORDER BY created_at`, [round.roundId]);
    assert.deepEqual(jobs.map((row) => [row.status, row.attempts]), [["queued", 1], ["queued", 1], ["queued", 1], ["queued", 1], ["queued", 1], ["queued", 0]]);
  } finally {
    await h.probe.close().catch(() => {});
  }
});

test("an unreachable probe host pauses every engine through the breaker: its round closes once a re-check fails, and the engines resume when the host answers again (2026-10-25)", options, async () => {
  await reset();
  await seed("geo_h");
  const h = await harness({ answers: () => ({ answer: A_Q3 }) });
  /** @type {Awaited<ReturnType<typeof startFakeProbe>> | null} */
  let back = null;
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_h", kind: "sentinel" });
    await h.probe.close();
    const down = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(down.failed, 5);
    assert.deepEqual(h.state.breaker.paused(), ["deepseek", "doubao", "kimi", "qianwen", "yuanbao"], "every engine, as the module says");
    assert.equal(down.roundsFinished, 0, "a fresh pause holds the round");

    // Ten minutes on the re-check finds the host still down: the round closes, its asks skipped, not spent.
    h.clock.advance(10 * 60_000 + 1_000);
    const checked = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(checked.asked, 0);
    assert.equal(checked.roundsFinished, 1);
    const jobs = await rows(`SELECT status, error_code FROM evimed_geo.probe_jobs WHERE round_id = $1`, [round.roundId]);
    assert.ok(jobs.length === 6 && jobs.every((job) => job.status === "skipped" && job.error_code === "engine_paused"), JSON.stringify(jobs));

    // The host is back: the next re-check resumes the engines it has a tab for, by itself.
    back = await startFakeProbe({ ask: () => ({ answer: A_Q3 }) });
    h.config.geoProbeUrl = back.url;
    h.clock.advance(10 * 60_000 + 1_000);
    const resumed = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.deepEqual(resumed.resumed, ["deepseek", "doubao"]);
    assert.deepEqual(h.state.breaker.paused(), ["kimi", "qianwen", "yuanbao"], "no tab, still paused");
  } finally {
    await h.probe.close().catch(() => {});
    await back?.close();
  }
});

test("a confirmation whose every ask failed at the probe host was not asked: it is skipped and asked again, never read as 「未确认」 (2026-10-25)", options, async () => {
  await reset();
  await seed("geo_f", { confirmation: true });
  const h = await harness();
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_f", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(3 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    const [error] = await rows(`SELECT id, confirm FROM evimed_geo.errors`);
    const round = String(error.confirm.roundId);
    for (const job of await rows(`SELECT id FROM evimed_geo.probe_jobs WHERE round_id = $1`, [round])) {
      await store.finishJob(String(job.id), { now: h.clock.now(), status: "failed", errorCode: "geo_probe_unavailable" });
    }
    assert.equal((await store.finishRound(round, { now: h.clock.now(), skip: [] }))?.status, "partial");
    await tickErrors(h.deps);
    const [read] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id = $1`, [error.id]);
    assert.deepEqual([read.confirm.status, read.confirm.stability, read.confirm.tries], ["skipped", "unconfirmed", 1]);
    h.clock.advance(60_000);
    h.state.breaker.checked("deepseek", h.clock.now().getTime(), true);
    assert.equal((await tickErrors(h.deps)).confirmsRequeued, 1, "asked again once the engine answers");
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- a judge that fails

test("a provider outage stops the judge without spending attempts; an answer the judge keeps failing on is written unjudged and counted as unparsed", options, async () => {
  await reset();
  await seed("geo_j", { confirmation: true });
  const h = await harness({ answers: () => ({ answer: A_RIGHT }) });
  let mode = "outage";
  const judge = new GeoJudge(h.config, {
    callModel: /** @type {any} */ (async () => {
      if (mode === "outage") throw Object.assign(new Error("upstream"), { code: "model_gateway_upstream_error" });
      return { choices: [{ message: { content: "I cannot produce JSON today." } }] };
    }),
  });
  const deps = { ...h.deps, judge };
  try {
    const round = await enqueueRound(deps, { geoProjectId: "geo_j", kind: "baseline" });
    await tickProbe({ ...deps, maxAsks: 10 });
    const outage = await tickParse({ ...deps, maxParse: 20 });
    assert.equal(outage.skipped, "model_gateway_upstream_error");
    assert.equal(outage.parsed, 0);
    assert.equal(h.state.judgeAttempts.size, 0, "an outage is not the answers' fault");

    mode = "garbage";
    assert.equal((await tickParse({ ...deps, maxParse: 20 })).parsed, 0);
    assert.equal((await tickParse({ ...deps, maxParse: 20 })).parsed, 0);
    const third = await tickParse({ ...deps, maxParse: 20 });
    assert.equal(third.parsed, 6);
    assert.equal(third.unjudged, 6);
    const facts = await rows(`SELECT judged_at, parser_version, brands FROM evimed_geo.facts`);
    assert.ok(facts.every((row) => row.judged_at === null && row.parser_version.endsWith("+unjudged") && row.brands.length === 1),
      "what code can count is kept for the page");
    await tickMetrics(deps);
    const cells = await rows(`SELECT metric_id, scope, engine, status, reason FROM evimed_geo.metrics WHERE round_id = $1 AND scope = 'engine'`, [round.roundId]);
    const mention = cells.find((row) => row.metric_id === "M-01" && row.engine === "deepseek");
    // Every answer unparsed leaves the domain's metrics nothing to count: 未测, never 0 %.
    assert.deepEqual({ status: mention.status, reason: mention.reason }, { status: "absent", reason: "engine_absent" },
      "unjudged answers are left out, never read as mentioning nothing");
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- judging again (Q-13)

/**
 * A project whose three answers the judge cannot read, until `mode.ok` says it can: the harness with a judge that returns no JSON.
 * @param {string} id
 */
async function unjudgedRound(id) {
  await seed(id, { engines: ["deepseek"] });
  const h = await harness({ answers: ({ question }) => ({ answer: question === Q1 ? A_WRONG : A_RIGHT, searchResults: question === Q1 ? OWNED_LABEL : [] }) });
  const mode = { ok: false, outage: false, calls: 0 };
  const judge = new GeoJudge(h.config, {
    callModel: /** @type {any} */ (async (/** @type {any} */ deps, /** @type {any} */ call) => {
      mode.calls += 1;
      if (mode.outage) throw Object.assign(new Error("upstream"), { code: "model_gateway_upstream_error" });
      return mode.ok ? h.model.callModel(deps, call) : { choices: [{ message: { content: "I cannot produce JSON today." } }] };
    }),
  });
  const deps = { ...h.deps, judge };
  const round = await enqueueRound(deps, { geoProjectId: id, kind: "baseline" });
  await tickProbe({ ...deps, maxAsks: 10 });
  for (let tick = 0; tick < 3; tick += 1) await tickParse({ ...deps, maxParse: 20 });
  return { h, mode, deps, round };
}

test("an answer the judge gave up on is judged again after a wait; a judgement counts it again, records its errors and has the round measured again (Q-13)", options, async () => {
  await reset();
  const { h, mode, deps, round } = await unjudgedRound("geo_rj");
  try {
    const facts = async () => rows(`SELECT f.judged_at, f.parser_version, f.reparsed_at, f.failure_mode, f.statements, f.brands, f.cites_ours FROM evimed_geo.facts f
      JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id JOIN evimed_geo.questions q ON q.id = s.question_id ORDER BY q.text`);
    assert.ok((await facts()).every((row) => row.judged_at === null && row.parser_version.endsWith("+unjudged")), "given up on after three tries");
    await tickMetrics(deps);
    mode.ok = true;

    // Not yet: an answer waits half an hour after it was given up on.
    const calls = mode.calls;
    const early = await tickParse({ ...deps, maxParse: 20 });
    assert.deepEqual([early.rejudged, early.rejudgeFailed, mode.calls], [0, 0, calls]);

    // Judged again: the wrong statement is found, recorded and told, and the round is measured again with the answers it now counts.
    h.clock.advance(31 * 60_000);
    const again = await tickParse({ ...deps, maxParse: 20 });
    assert.deepEqual([again.rejudged, again.rejudgeFailed, again.errorsCreated, again.notified], [3, 0, 1, 1]);
    const judged = await facts();
    assert.ok(judged.every((row) => row.judged_at !== null && row.parser_version.endsWith(GEO_JUDGE_VERSION) && row.reparsed_at !== null));
    assert.deepEqual((await rows(`SELECT rejudge_attempts AS n FROM evimed_geo.facts`)).map((row) => row.n), [0, 0, 0], "no try was spent");
    const wrong = judged.find((row) => row.failure_mode === "wrong_ours");
    assert.deepEqual(wrong.statements.map((/** @type {any} */ statement) => [statement.text, statement.verdict]), [[WRONG, "wrong"]]);
    assert.equal(wrong.cites_ours, true, "what code counts is counted again from the answer");
    assert.equal((await rows(`SELECT count(*)::integer AS n FROM evimed_geo.errors`))[0].n, 1);
    assert.equal(h.notices.filter((notice) => notice.kind === "wrong_ours").length, 1);
    assert.ok((await rows(`SELECT warnings FROM evimed_geo.snapshots WHERE answer_text = $1`, [A_WRONG]))[0].warnings.includes("judge_rejudged"));
    assert.deepEqual(Object.fromEntries(Object.entries(h.state.checkTotals).filter(([key]) => key.startsWith("rejudge"))), { rejudged: 3 });
    const measured = await tickMetrics(deps);
    assert.equal(measured.rounds, 1, "the round's facts are newer than its numbers");
    const [accuracy] = await rows(`SELECT status, numerator::float8 AS numerator, denominator::float8 AS denominator FROM evimed_geo.metrics WHERE round_id = $1 AND scope = 'engine' AND engine = 'deepseek' AND metric_id = 'M-06'`, [round.roundId]);
    assert.ok(accuracy && accuracy.denominator >= 1, "accuracy now rests on judged statements");
    // Judged answers are not judged again.
    h.clock.advance(31 * 60_000);
    const calls2 = mode.calls;
    assert.equal((await tickParse({ ...deps, maxParse: 20 })).rejudged, 0);
    assert.equal(mode.calls, calls2);
  } finally {
    await h.probe.close();
  }
});

test("the judging again is bounded: three tries spent by an answer's own failures, each after a wait; a provider's failure spends none; an old answer is let go (Q-13)", options, async () => {
  await reset();
  const { h, mode, deps } = await unjudgedRound("geo_rb");
  try {
    const attempts = async () => (await rows(`SELECT rejudge_attempts AS n FROM evimed_geo.facts ORDER BY snapshot_id`)).map((row) => row.n);
    const totals = () => ({ failed: h.state.checkTotals.rejudgeFailed ?? 0, givenUp: h.state.checkTotals.rejudgeGivenUp ?? 0 });

    // The provider is down: a tick stops at the first answer it asks, spends nothing, and that answer waits before it is tried again,
    // so the next tick asks the next one; once each has been tried, nothing is asked until the wait is over.
    mode.outage = true;
    h.clock.advance(31 * 60_000);
    for (let tick = 0; tick < 3; tick += 1) {
      const outage = await tickParse({ ...deps, maxParse: 20 });
      assert.deepEqual([outage.skipped, outage.rejudgeFailed], ["model_gateway_upstream_error", 0]);
    }
    assert.deepEqual(await attempts(), [0, 0, 0]);
    const duringOutage = mode.calls;
    assert.deepEqual([(await tickParse({ ...deps, maxParse: 20 })).rejudged, mode.calls], [0, duringOutage], "every answer is waiting");

    // The provider is back and the answers still cannot be read: a try each, three times, each after the wait; then no more.
    mode.outage = false;
    for (const spent of [1, 2, 3]) {
      h.clock.advance(31 * 60_000);
      const tick = await tickParse({ ...deps, maxParse: 20 });
      assert.deepEqual([tick.rejudgeFailed, tick.rejudged], [3, 0], `try ${spent}`);
      assert.deepEqual(await attempts(), [spent, spent, spent]);
    }
    assert.deepEqual(totals(), { failed: 9, givenUp: 3 }, "counted since the process started: nine tries spent, three answers given up on");
    h.clock.advance(31 * 60_000);
    const calls = mode.calls;
    mode.ok = true;
    const spent = await tickParse({ ...deps, maxParse: 20 });
    assert.deepEqual([spent.rejudged, spent.rejudgeFailed, mode.calls], [0, 0, calls], "an answer whose tries are spent is final, even with a judge that would answer");

    // An answer older than the limit is let go whatever it has spent.
    await database.query(`UPDATE evimed_geo.facts SET rejudge_attempts = 0, rejudge_after = NULL`);
    h.clock.advance(15 * 86_400_000);
    assert.equal((await tickParse({ ...deps, maxParse: 20 })).rejudged, 0);
    assert.equal(mode.calls, calls);
  } finally {
    await h.probe.close();
  }
});

test("an answer longer than the judge reads is counted whole and judged in part, and the row says where the judge stopped (Q-13)", options, async () => {
  await reset();
  await seed("geo_cut", { engines: ["deepseek"] });
  // The product is named once near the start and once past the 8,000 characters the judge is shown.
  const long = `玛仕度肽每周注射一次。${"这是一段与本品无关的背景介绍。".repeat(700)}玛仕度肽的补充说明。`;
  const h = await harness({ answers: () => ({ answer: long }) });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_cut", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    const [fact] = await rows(`SELECT f.checks, f.brands, s.warnings FROM evimed_geo.facts f JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id LIMIT 1`);
    assert.deepEqual({ ...fact.checks.answerCut }, { chars: long.length, shown: 8_000 });
    assert.ok(fact.warnings.includes("judge_answer_truncated"));
    assert.equal(fact.brands.find((/** @type {any} */ brand) => brand.ours)?.count, 2, "the brand is counted over all of the answer");
    const seen = judgeCallParts(h.model.calls[0]).item.answer;
    assert.equal(seen.length, 8_000, "and the judge was shown the first 8,000 characters");
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- review fixes (2026-09-25)

test("an answer the provider refuses as malformed is its own failure; one that keeps stopping the judge goes behind the others and is written unjudged", options, async () => {
  await reset();
  await seed("geo_k", { engines: ["deepseek"] });
  const A400 = "玛仕度肽的答案一，这一条请求会被模型服务商当作格式不对而拒绝，需要在三次之后写成未裁定，不能挡住后面的答案。";
  const A500 = "玛仕度肽的答案二，这一条每次都会遇到模型服务商的服务器错误，但别的答案都能裁定，所以它最后也要写成未裁定。";
  const h = await harness({ answers: ({ question }) => ({ answer: question === Q1 ? A400 : question === Q2 ? A500 : A_RIGHT }) });
  const judge = new GeoJudge(h.config, {
    callModel: /** @type {any} */ (async (/** @type {any} */ deps, /** @type {any} */ call) => {
      const content = String(call.body.messages[1].content);
      if (content.includes("答案一")) throw Object.assign(new Error("400"), { code: "model_gateway_upstream_error", upstreamStatus: 400 });
      if (content.includes("答案二")) throw Object.assign(new Error("500"), { code: "model_gateway_upstream_error", upstreamStatus: 500 });
      return h.model.callModel(deps, call);
    }),
  });
  const deps = { ...h.deps, judge };
  const parsed = async () => {
    h.clock.advance(1_000);
    return tickParse({ ...deps, maxParse: 10 });
  };
  const judged = async () => (await rows(`SELECT q.text, f.judged_at IS NOT NULL AS judged FROM evimed_geo.facts f
    JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id JOIN evimed_geo.questions q ON q.id = s.question_id ORDER BY q.text`))
    .map((row) => `${row.text === Q1 ? "q1" : row.text === Q2 ? "q2" : "q3"}:${row.judged ? "judged" : "unjudged"}`).sort();
  try {
    await enqueueRound(deps, { geoProjectId: "geo_k", kind: "baseline" });
    await tickProbe({ ...deps, maxAsks: 10 });
    const first = await parsed();
    assert.equal(first.skipped, "model_gateway_upstream_error", "the 500 stops the tick");
    await parsed();
    assert.ok((await judged()).includes("q3:judged"), "the answer behind the stuck ones is judged");
    await parsed();
    await parsed();
    assert.deepEqual(await judged(), ["q1:unjudged", "q2:unjudged", "q3:judged"],
      "the 400 counted against its own answer three times; the 500 stopped the judge three times while another answer was judged");
  } finally {
    await h.probe.close();
  }
});

test("one failed ask no longer withdraws the round's cross-engine rates: its question is left out of them and counted on the round", options, async () => {
  await reset();
  await seed("geo_l");
  const h = await harness({ answers: ({ question, engine }) => (question === Q2 && engine === "doubao" ? { answer: LOGIN } : { answer: A_RIGHT }) });
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_l", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(3 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(5 * 60_000);
    const last = await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(last.roundsFinished, 1);
    await tickParse({ ...h.deps, maxParse: 20 });
    await tickMetrics(h.deps);
    const cells = await rows(`SELECT metric_id, scope, pool, engine, variant, status, reason, numerator::float8 AS numerator, denominator::float8 AS denominator
      FROM evimed_geo.metrics WHERE round_id = $1`, [round.roundId]);
    const project = cell(cells, { metric_id: "M-01", scope: "project", variant: null });
    assert.notEqual(project.reason, "uneven_denominators");
    assert.deepEqual({ numerator: project.numerator, denominator: project.denominator }, { numerator: 4, denominator: 4 },
      "q1 and q3 on both engines; q2 is left out of the cross-engine cells");
    assert.deepEqual(pick(cell(cells, { metric_id: "M-01", scope: "engine", engine: "deepseek" })), { numerator: 3, denominator: 3, status: "insufficient" },
      "per engine every answer still counts");
    assert.deepEqual(pick(cell(cells, { metric_id: "M-01", scope: "engine", engine: "doubao" })), { numerator: 2, denominator: 2, status: "insufficient" });
    const [balanced] = await rows(`SELECT ref FROM evimed_geo.rounds WHERE id = $1`, [round.roundId]);
    assert.deepEqual({ questions: balanced.ref.balance.questions, kept: balanced.ref.balance.kept, dropped: balanced.ref.balance.dropped },
      { questions: 3, kept: 2, dropped: 1 });
    assert.deepEqual(balanced.ref.balance.droppedQuestionIds, ["geo_l_q2"]);
  } finally {
    await h.probe.close();
  }
});

test("the queue leases for its own 360 s probe timeout plus the screenshot and a margin, not the runtime tool's cap; latency is stored whole", options, async () => {
  await reset();
  await seed("geo_m", { engines: ["deepseek"] });
  const h = await harness({ answers: () => ({ answer: A_RIGHT, latencyMs: 1234.6 }), config: { geoProbeTimeoutMs: 10_000 } });
  /** @type {number[]} */
  const leases = [];
  const probe = await import("../src/geoProbeGateway.mjs");
  const real = probe.probeUpstream(h.config);
  const upstream = {
    ...real,
    submit: async (/** @type {any} */ request) => {
      const [leased] = await rows(`SELECT lease_until FROM evimed_geo.probe_jobs WHERE status = 'leased'`);
      leases.push(new Date(leased.lease_until).getTime() - h.clock.now().getTime());
      return real.submit(request);
    },
  };
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_m", kind: "sentinel", questionIds: ["geo_m_q1"] });
    const counts = await tickProbe({ ...h.deps, upstream, maxAsks: 1 });
    assert.equal(counts.asked, 1);
    assert.deepEqual(leases, [(360 + 60 + 60) * 1_000]);
    const [snapshot] = await rows(`SELECT latency_ms FROM evimed_geo.snapshots`);
    assert.equal(snapshot.latency_ms, 1235);
  } finally {
    await h.probe.close();
  }
});

test("an error gets one confirmation round: the housekeeping leaves a new error to the parse tick that created it", options, async () => {
  await reset();
  await seed("geo_n", { engines: ["deepseek"], confirmation: true });
  const h = await harness({ answers: () => ({ answer: A_RIGHT }) });
  try {
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ('snap_n','user_geo_n','geo_n','deepseek','geo_n_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`INSERT INTO evimed_geo.errors (id, user_id, geo_project_id, fingerprint, engine, question_id, statement, error_type, severity, status,
        first_snapshot_id, created_at, updated_at) VALUES ('ge_n', 'user_geo_n', 'geo_n', 'fp', 'deepseek', 'geo_n_q1', $1, 'number', 'S2', 'open', 'snap_n', $2, $2)`,
    [WRONG, h.clock.now().toISOString()]);
    assert.equal((await tickErrors(h.deps)).confirmsQueued, 0, "a second old: its creator is still queueing its round");
    h.clock.advance(61_000);
    assert.equal((await tickErrors(h.deps)).confirmsQueued, 1, "a minute on and still without one: queued here");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind = 'confirm'`))[0].n, 1);
  } finally {
    await h.probe.close();
  }
});

test("an error joining an open confirmation reports its actual planned asks", options, async () => {
  await reset();
  await seed("geo_reuse", { engines: ["deepseek"], confirmation: true, repeats: 2 });
  const h = await harness({ answers: () => ({ answer: A_RIGHT }) });
  try {
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ('snap_reuse','user_geo_reuse','geo_reuse','deepseek','geo_reuse_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`INSERT INTO evimed_geo.errors (id,user_id,geo_project_id,fingerprint,engine,question_id,first_snapshot_id,status,created_at,updated_at) VALUES ('ge_first','user_geo_reuse','geo_reuse','fp-first','deepseek','geo_reuse_q1','snap_reuse','open',$1,$1)`, [h.clock.now().toISOString()]);
    h.clock.advance(1);
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_reuse", kind: "confirm", questionIds: ["geo_reuse_q1"], engines: ["deepseek"], repeat: 2,
      ref: { errorId: "ge_first", questionId: "geo_reuse_q1", engine: "deepseek" } });
    await database.query(`INSERT INTO evimed_geo.errors (id, user_id, geo_project_id, fingerprint, engine, question_id, statement, error_type, severity, status,
        first_snapshot_id, created_at, updated_at) VALUES ('ge_reuse', 'user_geo_reuse', 'geo_reuse', 'fp', 'deepseek', 'geo_reuse_q1', $1, 'number', 'S2', 'open', 'snap_reuse', $2, $2)`,
    [WRONG, h.clock.now().toISOString()]);
    h.clock.advance(61_000);
    await tickErrors(h.deps);
    const [error] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id='ge_reuse'`);
    assert.equal(error.confirm.roundId, round.roundId);
    assert.equal(error.confirm.asked, 2);
    h.clock.advance(61_000);
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ('snap_later','user_geo_reuse','geo_reuse','deepseek','geo_reuse_q1',$1,'valid')`, [h.clock.now().toISOString()]);
    await database.query(`INSERT INTO evimed_geo.errors (id,user_id,geo_project_id,fingerprint,engine,question_id,first_snapshot_id,status,created_at,updated_at) VALUES ('ge_later','user_geo_reuse','geo_reuse','fp-later','deepseek','geo_reuse_q1','snap_later','open',$1,$1)`, [h.clock.now().toISOString()]);
    h.clock.advance(61_000);
    await tickErrors(h.deps);
    const [later] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id='ge_later'`);
    assert.equal(later.confirm.status, "unavailable", "a round created before the observation cannot confirm it");
    const content = new GeoStore({ database });
    const preview = await previewGeoConfirmationAuthorization(content, "user_geo_reuse", "geo_reuse");
    await authorizeGeoConfirmation(content, "user_geo_reuse", "geo_reuse", "user_geo_reuse", preview.token, () => new Date("2026-01-01T00:00:01Z"));
    const oldGenerationError = { id: "ge_reuse", geoProjectId: "geo_reuse" };
    assert.equal(await store.canJoinConfirmation(oldGenerationError, round.roundId, "snap_reuse"), false, "a previous authorization generation cannot be reused");
  } finally {
    await h.probe.close();
  }
});

test("a job still busy past the limit with its asks used up fails instead of bouncing forever", options, async () => {
  await reset();
  await seed("geo_o", { engines: ["deepseek"] });
  const h = await harness({ answers: () => ({ status: 409 }) });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_o", kind: "sentinel", questionIds: ["geo_o_q1"] });
    await database.query(`UPDATE evimed_geo.probe_jobs SET attempts = 2`);
    h.state.busy.consecutive = 6; // PROBE_BACKOFF_MAX_RETRIES busy answers in a row already
    const counts = await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.equal(counts.busy, 1);
    const [job] = await rows(`SELECT status, attempts, error_code FROM evimed_geo.probe_jobs`);
    assert.deepEqual({ ...job }, { status: "failed", attempts: 3, error_code: "probe_busy" });
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- money

test("the judge stops when the module's daily budget is spent: answers wait unparsed, nothing is counted as zero", options, async () => {
  await reset();
  await seed("geo_h");
  await migrateUsageLedger(database);
  const user = `geo_budget_${randomUUID()}`;
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'GEO budget','development')", [user]);
  const h = await harness({ answers: () => ({ answer: A_RIGHT }) });
  const rowId = randomUUID();
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_h", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await database.query(`INSERT INTO evimed_usage.model_requests (id,user_id,project_id,model,price_version,currency,request_fingerprint,status,
        reserved_cost,actual_cost,reservation_expires_at,created_at,settled_at,purpose)
      VALUES ($1,$2,NULL,'deepseek-flash','test','CNY',$3,'settled',25,25,$4,$4,$4,'geo')`,
    [rowId, user, createHash("sha256").update(rowId).digest("hex"), h.clock.now().toISOString()]);
    const parsed = await tickParse({ ...h.deps, maxParse: 20 });
    assert.equal(parsed.skipped, "budget_exhausted");
    assert.equal(parsed.parsed, 0);
    assert.equal(h.model.calls.length, 0);
    assert.equal((await tickMetrics(h.deps)).rounds, 0, "a round with unread answers is not measured");
  } finally {
    await database.query("DELETE FROM evimed_usage.model_requests WHERE id = $1", [rowId]);
    await database.query("DELETE FROM evimed_control.users WHERE id = $1", [user]);
    await h.probe.close();
  }
});

test("the daily budget counts an uncertain call at what it can have cost, and at its reservation only when nothing was counted", options, async () => {
  await reset();
  await migrateUsageLedger(database);
  const user = `geo_uncertain_${randomUUID()}`;
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'GEO uncertain','development')", [user]);
  const at = new Date();
  const since = new Date(at.getTime() - 60_000);
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const row = (/** @type {string} */ id, /** @type {string} */ status, /** @type {number} */ reserved, /** @type {number | null} */ actual,
    /** @type {number | null} */ estimated) => database.query(`INSERT INTO evimed_usage.model_requests (id,user_id,project_id,model,price_version,currency,
      request_fingerprint,status,reserved_cost,actual_cost,estimated_cost,reservation_expires_at,created_at,settled_at,purpose)
    VALUES ($1,$2,NULL,'deepseek-flash','test','CNY',$3,$4,$5,$6,$7,$8,$8,$9,'geo')`,
  [id, user, createHash("sha256").update(id).digest("hex"), status, reserved, actual, estimated, at.toISOString(),
    status === "reserved" ? null : at.toISOString()]);
  try {
    await row(ids[0], "settled", 25, 0.3, null);
    await row(ids[1], "uncertain", 25, null, 0.5);
    assert.equal(await store.geoSpendSince(since), 0.8, "a settled call at its cost, an uncertain one at its estimate");
    await row(ids[2], "uncertain", 4, null, null);
    assert.equal(await store.geoSpendSince(since), 4.8, "an uncertain call nothing could be counted for holds its reservation");
    await row(ids[3], "reserved", 2, null, null);
    assert.equal(await store.geoSpendSince(since), 6.8, "a call in flight holds its reservation");
  } finally {
    await database.query("DELETE FROM evimed_usage.model_requests WHERE id = ANY($1::text[])", [ids]);
    await database.query("DELETE FROM evimed_control.users WHERE id = $1", [user]);
  }
});

// ---------------------------------------------------------------- counting again (G2)

test("a changed registry counts the stored answers again in code: no judge call, the facts' brands and citations move, and the round's numbers follow", options, async () => {
  await reset();
  await seed("geo_r");
  const h = await harness();
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_r", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(3 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    await tickMetrics(h.deps);
    const judged = h.model.calls.length;
    const [before] = await rows(`SELECT max(computed_at) AS at FROM evimed_geo.metrics`);
    const q2 = async () => (await rows(`SELECT f.brands, f.statements, f.failure_mode, f.cites_ours, f.registry_key, f.reparsed_at FROM evimed_geo.facts f
      JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id JOIN evimed_geo.questions q ON q.id = s.question_id
      WHERE q.text = $1 AND s.engine = 'deepseek' AND s.status = 'valid'`, [Q2]))[0];
    const q1Doubao = async () => (await rows(`SELECT f.cites_ours, f.reparsed_at FROM evimed_geo.facts f JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id
      JOIN evimed_geo.questions q ON q.id = s.question_id WHERE q.text = $1 AND s.engine = 'doubao'`, [Q1]))[0];
    const counted = await q2();
    assert.deepEqual(counted.brands.filter((/** @type {any} */ brand) => brand.competitor).map((/** @type {any} */ brand) => [brand.name, brand.count]),
      [["诺和泰", 1]], "司美格鲁肽 is a multi-source generic: only the brand counts");
    assert.ok(counted.registry_key, "each row keeps the registry it was counted under");
    assert.equal(counted.reparsed_at, null);
    assert.equal((await q1Doubao()).cites_ours, false);

    // Nothing changed: counting again finds nothing to do.
    assert.equal((await tickParse({ ...h.deps, maxParse: 20 })).recounted, 0);

    // Registered after the round was measured: the rival is single-source, and a news site is ours.
    await database.query(`UPDATE evimed_geo.projects SET competitors = $1::jsonb WHERE id = 'geo_r'`,
      [JSON.stringify([{ brandName: "诺和泰", genericName: "司美格鲁肽", singleSource: true }])]);
    // The measured round already recorded the site as cited; the strategy now says it is ours.
    await database.query(`UPDATE evimed_geo.sources SET layer = 'owned' WHERE geo_project_id = 'geo_r' AND domain = 'news.example.org'`);
    h.clock.advance(60_000);
    const recount = await tickParse({ ...h.deps, maxParse: 20 });
    assert.ok(recount.recounted >= 4, `every stored answer with text is counted again (${recount.recounted})`);
    assert.equal(h.model.calls.length, judged, "counting again asks no model");
    const after = await q2();
    assert.deepEqual(after.brands.filter((/** @type {any} */ brand) => brand.competitor).map((/** @type {any} */ brand) => [brand.name, brand.count]),
      [["诺和泰", 1]], "single-source attribution does not alter literal brand counts");
    assert.deepEqual(after.statements, counted.statements, "the judge's verdicts are not touched");
    assert.notEqual(after.registry_key, counted.registry_key);
    assert.ok(after.reparsed_at);
    assert.equal((await q1Doubao()).cites_ours, true, "a site registered as ours afterwards is ours in the old answers too");

    // The metrics loop measures the round again, on the new count.
    const measured = await tickMetrics(h.deps);
    assert.equal(measured.rounds, 1);
    const [rerun] = await rows(`SELECT max(computed_at) AS at FROM evimed_geo.metrics`);
    assert.ok(new Date(rerun.at).getTime() > new Date(before.at).getTime());
    assert.equal((await tickMetrics(h.deps)).rounds, 0, "and once");
    h.clock.advance(60_000);
    assert.equal((await tickParse({ ...h.deps, maxParse: 20 })).recounted, 0, "a second pass has nothing left to count");
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- the basis a round is judged on (Q-9)

test("a round is judged against the claims in force when it starts, not when it was queued (Q-9)", options, async () => {
  await reset();
  await seed("geo_f");
  const plain = { answers: () => ({ answer: A_RIGHT }) };
  const h = await harness(plain);
  try {
    // Two rounds queued together; the second waits (the night window, a weekly cap, a busy probe) and its claim is corrected meanwhile.
    const first = await enqueueRound(h.deps, { geoProjectId: "geo_f", kind: "baseline" });
    h.clock.advance(60_000);
    const second = await enqueueRound(h.deps, { geoProjectId: "geo_f", kind: "weekly" });
    await tickProbe({ ...h.deps, maxAsks: 6 });
    const states = Object.fromEntries((await rows(`SELECT id, status FROM evimed_geo.rounds`)).map((row) => [row.id, row.status]));
    assert.deepEqual([states[first.roundId], states[second.roundId]], ["done", "queued"], "the first round ran; the second is still waiting");
    await database.query(`INSERT INTO evimed_geo.claims (id, user_id, geo_project_id, claim_key, version, statement, quote, source_ref, source_kind, in_label)
      VALUES ('geo_f_claim_v2', 'user_geo_f', 'geo_f', 'dosing', 2, '每周一次皮下注射，起始剂量为1 mg', '本品每周一次皮下注射给药，起始剂量为1 mg。', 'label:2026-10', 'label', true)`);
    h.clock.advance(60 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 6 });
    await tickParse({ ...h.deps, maxParse: 20 });

    // The first round started under version 1 and is judged against it; the second started after the correction and is judged against version 2.
    const dosing = h.model.calls.map((call) => judgeCallParts(call).project.claims.find((/** @type {any} */ claim) => claim.quote.includes("每周一次皮下注射给药")).quote);
    assert.equal(dosing.length, 12);
    assert.deepEqual([dosing.filter((quote) => quote.includes("起始剂量为2 mg")).length, dosing.filter((quote) => quote.includes("起始剂量为1 mg")).length], [6, 6]);
    assert.ok(dosing.slice(0, 6).every((quote) => quote.includes("2 mg")) && dosing.slice(6).every((quote) => quote.includes("1 mg")), "oldest answers first");
    const basis = async (/** @type {string} */ id) => (await rows(`SELECT ref -> 'evaluationBasis' -> 'claims' AS claims FROM evimed_geo.rounds WHERE id = $1`, [id]))[0].claims;
    assert.deepEqual((await basis(first.roundId)).map((/** @type {any} */ claim) => claim.version), [1, 1]);
    assert.deepEqual((await basis(second.roundId)).filter((/** @type {any} */ claim) => claim.key === "dosing").map((/** @type {any} */ claim) => claim.version), [2]);
  } finally {
    await h.probe.close();
  }
});

test("an answer is counted on the basis it was judged on, and the count follows the registry afterwards (Q-9)", options, async () => {
  await reset();
  await seed("geo_g");
  const answer = "玛仕度肽每周注射一次；新竞品也常被提到，用药请遵医嘱，如有不适请及时就医，具体方案请咨询医生或药师。";
  const h = await harness({ answers: () => ({ answer, searchResults: [{ title: "晚到的自有页", url: "https://late.example.com/a" }] }) });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_g", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    // Registered after the round started: a rival, and a site that is ours. The judge was shown neither.
    await database.query(`UPDATE evimed_geo.projects SET competitors = $1::jsonb WHERE id = 'geo_g'`,
      [JSON.stringify([{ brandName: "诺和泰", genericName: "司美格鲁肽" }, { brandName: "新竞品" }])]);
    await database.query(`INSERT INTO evimed_geo.sources (id, user_id, geo_project_id, domain, name, layer) VALUES ('geo_g_late', 'user_geo_g', 'geo_g', 'late.example.com', 'late', 'owned')`);
    h.state.recountAt = h.clock.now().getTime();
    const facts = async () => rows(`SELECT f.brands, f.cites_ours, f.registry_key FROM evimed_geo.facts f ORDER BY f.snapshot_id`);

    // As written: the row is on the round's basis whole, the judge's and the count's.
    assert.equal((await tickParse({ ...h.deps, maxParse: 20 })).parsed, 6);
    const written = await facts();
    assert.equal(written.length, 6);
    assert.ok(written.every((row) => row.brands.some((/** @type {any} */ brand) => brand.ours)), "our own product is counted");
    assert.ok(written.every((row) => !row.brands.some((/** @type {any} */ brand) => brand.name === "新竞品")), "a rival the judge was not told of is not counted beside its verdicts");
    assert.ok(written.every((row) => row.cites_ours === false), "nor is a site that was not ours when the round started");
    assert.equal(new Set(written.map((row) => row.registry_key)).size, 1);

    // The recount is the designed way for the count to follow the registry: the verdicts are not touched, the count moves.
    const verdicts = (await rows(`SELECT statements FROM evimed_geo.facts ORDER BY snapshot_id`)).map((row) => row.statements);
    h.clock.advance(61_000);
    const again = await tickParse({ ...h.deps, maxParse: 20 });
    assert.equal(again.recounted, 6);
    const moved = await facts();
    assert.ok(moved.every((row) => row.brands.some((/** @type {any} */ brand) => brand.name === "新竞品" && brand.competitor)));
    assert.ok(moved.every((row) => row.cites_ours === true));
    assert.notEqual(moved[0].registry_key, written[0].registry_key);
    assert.deepEqual((await rows(`SELECT statements FROM evimed_geo.facts ORDER BY snapshot_id`)).map((row) => row.statements), verdicts);
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- skipped confirmations (G1)

test("a confirmation that never asked its paused engine is skipped, asked again by its error once the engine is back, and the old round keeps its counts", options, async () => {
  await reset();
  await seed("geo_s", { confirmation: true });
  const h = await harness();
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_s", kind: "baseline" });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    h.clock.advance(3 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    await tickParse({ ...h.deps, maxParse: 20 });
    const [error] = await rows(`SELECT id, confirm FROM evimed_geo.errors`);
    const first = String(error.confirm.roundId);
    // The probe loop closes the confirmation with DeepSeek paused: every ask skipped.
    await store.finishRound(first, { now: h.clock.now(), skip: [{ engines: ["deepseek"], code: "engine_paused" }] });
    const [closed] = await rows(`SELECT status, done, failed FROM evimed_geo.rounds WHERE id = $1`, [first]);
    assert.deepEqual({ ...closed }, { status: "partial", done: 0, failed: 10 });
    const read = await tickErrors(h.deps);
    assert.equal(read.confirmsRead, 1);
    const [skipped] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id = $1`, [error.id]);
    assert.deepEqual([skipped.confirm.status, skipped.confirm.stability, skipped.confirm.skippedRounds, skipped.confirm.tries],
      ["skipped", "unconfirmed", [first], 1], "never read as 「未确认」 from ten asks that were not made");

    // Still paused: nothing is queued.
    for (let index = 0; index < 5; index += 1) h.state.breaker.record("deepseek", "suspect", h.clock.now().getTime());
    h.clock.advance(60_000);
    assert.equal((await tickErrors(h.deps)).confirmsRequeued, 0);

    // A re-check finds it answering: asked again, by its error.
    h.clock.advance(10 * 60_000);
    h.state.breaker.checked("deepseek", h.clock.now().getTime(), true);
    const again = await tickErrors(h.deps);
    assert.equal(again.confirmsRequeued, 1);
    const [pending] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id = $1`, [error.id]);
    assert.equal(pending.confirm.status, "pending");
    assert.equal(pending.confirm.tries, 2);
    assert.notEqual(pending.confirm.roundId, first);
    const [second] = await rows(`SELECT kind, engines, ref FROM evimed_geo.rounds WHERE id = $1`, [pending.confirm.roundId]);
    assert.deepEqual([second.kind, second.engines, second.ref.errorId], ["confirm", ["deepseek"], error.id]);
    const [untouched] = await rows(`SELECT status, done, failed FROM evimed_geo.rounds WHERE id = $1`, [first]);
    assert.deepEqual({ ...untouched }, { ...closed }, "history is not rewritten");
    assert.equal((await tickErrors(h.deps)).confirmsRequeued, 0, "queued once");

    // Skipped again, and back again with only the durable sign (a fresh
    // process's breaker): asked a third time — and not a fourth.
    await store.finishRound(pending.confirm.roundId, { now: h.clock.now(), skip: [{ engines: ["deepseek"], code: "engine_paused" }] });
    await tickErrors(h.deps);
    h.clock.advance(60_000);
    await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, geo_project_id, engine, asked_at, status, surface)
      VALUES ('gs_back', 'user_geo_s', 'geo_s', 'deepseek', $1, 'valid', '{"mode":"web"}'::jsonb)`, [h.clock.now().toISOString()]);
    const fresh = { ...h.deps, state: geoMeasureState() };
    assert.equal((await tickErrors(fresh)).confirmsRequeued, 1);
    const [third] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id = $1`, [error.id]);
    assert.equal(third.confirm.tries, 3);
    await store.finishRound(third.confirm.roundId, { now: h.clock.now(), skip: [{ engines: ["deepseek"], code: "engine_paused" }] });
    await tickErrors(fresh);
    h.clock.advance(60_000);
    await database.query(`INSERT INTO evimed_geo.snapshots (id, user_id, geo_project_id, engine, asked_at, status, surface)
      VALUES ('gs_back2', 'user_geo_s', 'geo_s', 'deepseek', $1, 'valid', '{"mode":"web"}'::jsonb)`, [h.clock.now().toISOString()]);
    assert.equal((await tickErrors(fresh)).confirmsRequeued, 0, "three rounds an error, never without bound");
  } finally {
    await h.probe.close();
  }
});

// ---------------------------------------------------------------- dispositions (G7)

test("a wrong statement no single source can be pinned on gets its default disposition from the candidates", options, async () => {
  await reset();
  await seed("geo_t", { engines: ["deepseek"] });
  const h = await harness();
  try {
    await database.query(`INSERT INTO evimed_geo.sources (id, user_id, geo_project_id, domain, kind) VALUES ('src_baike', 'user_geo_t', 'geo_t', 'baike.baidu.com', 'encyclopedia')`);
    const unattributed = (/** @type {string} */ id, /** @type {string[]} */ candidates) => database.query(`INSERT INTO evimed_geo.errors (id, user_id,
        geo_project_id, fingerprint, engine, question_id, statement, error_type, severity, status, cited_source, confirm)
      VALUES ($1, 'user_geo_t', 'geo_t', $1, 'deepseek', 'geo_t_q1', $2, 'number', 'S2', 'open', $3::jsonb, '{"status":"done"}'::jsonb)`,
    [id, WRONG, JSON.stringify({ url: null, domain: null, attribute: null, basis: "not_attributable", candidates })]);
    await unattributed("ge_ency", ["baike.baidu.com", "news.example.org"]);
    await unattributed("ge_owned", ["www.mazdutide.example.com", "baike.baidu.com"]);
    await unattributed("ge_none", ["news.example.org"]);
    const counts = await tickErrors(h.deps);
    assert.equal(counts.disposed, 3);
    const errors = await rows(`SELECT id, action, responsible, cited_source FROM evimed_geo.errors ORDER BY id`);
    assert.deepEqual(errors.map((row) => [row.id, row.action, row.responsible, row.cited_source.attribute]), [
      ["ge_ency", "encyclopedia_fix", "platform", null],
      ["ge_none", "continuous_supply", "platform", null],
      ["ge_owned", "own_edit", "client", null],
    ], "our own page first, then an encyclopedia, else the right content is supplied; still unattributed");
    assert.equal((await tickErrors(h.deps)).disposed, 0, "once");
  } finally {
    await h.probe.close();
  }
});

test("an accepted asynchronous result failure ends a recurring job without submitting it again", options, async () => {
  await reset();
  await seed("geo_async", { engines: ["deepseek"] });
  const h = await harness();
  let asks = 0;
  const upstream = {
    providers: async () => ({ providers: [{ provider: "deepseek", ready: true }], ready: ["deepseek"] }),
    submit: async () => { asks++; throw Object.assign(new Error("accepted result unavailable"), { code: "geo_probe_result_unavailable" }); },
  };
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_async", kind: "sentinel", questionIds: ["geo_async_q1"] });
    await tickProbe({ ...h.deps, upstream: /** @type {any} */ (upstream), maxAsks: 1 });
    const [job] = await rows("SELECT status, error_code FROM evimed_geo.probe_jobs WHERE round_id = $1", [round.roundId]);
    assert.deepEqual({ ...job }, { status: "failed", error_code: "geo_probe_result_unavailable" });
    h.clock.advance(10 * 60_000);
    await tickProbe({ ...h.deps, upstream: /** @type {any} */ (upstream), maxAsks: 1 });
    assert.equal(asks, 1);
  } finally { await h.probe.close(); }
});

test("a collector inclusion fallback cannot be rescued by raw ok status into a measured answer", options, async () => {
  await reset();
  await seed("geo_fallback", { engines: ["deepseek"] });
  const h = await harness();
  const upstream = {
    providers: async () => ({ providers: [{ provider: "deepseek", ready: true }], ready: ["deepseek"] }),
    submit: async () => ({ results: [{ status: "failed", inDenominator: false, answer: "", answerDigest: "", error: "consumer_answer_unavailable" }],
      raw: [{ provider: "deepseek", status: "ok", source: "geo_fallback", answer: A_RIGHT }], integrity: { transport: "tls", signed: false, responseDigest: "test" } }),
  };
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_fallback", kind: "sentinel", questionIds: ["geo_fallback_q1"] });
    await tickProbe({ ...h.deps, upstream: /** @type {any} */ (upstream), maxAsks: 1 });
    const [snapshot] = await rows("SELECT status, answer_text FROM evimed_geo.snapshots");
    assert.equal(snapshot.status, "failed");
    assert.equal(snapshot.answer_text, null);
  } finally { await h.probe.close(); }
});

// ──────────────────────────── a task the host accepted is held, read later and never asked again ────────────────────────────
//
// The probe host takes an ask as a task and answers it minutes later (a five-engine task measured 487 s). The queue used to wait for
// the answer under the global lock without recording the task, so a restart asked again, a task finishing after 360 s was lost, and
// five of those in a row paused the whole host though it had answered every one.

/** One engine, one question, as many repeats as asked: a sentinel round with that many jobs. @param {any} h @param {string} id @param {number} [repeat] */
async function oneEngineRound(h, id, repeat = 1) {
  return enqueueRound(h.deps, { geoProjectId: id, kind: "sentinel", questionIds: [`${id}_q1`], repeat });
}
const jobRows = (/** @type {string} */ roundId) => rows(`SELECT status, attempts, error_code, external_ref, submitted_at, lease_until FROM evimed_geo.probe_jobs WHERE round_id = $1 ORDER BY repeat_index`, [roundId]);

/** @param {any} h @param {string} id @param {string} [engine] */
async function oneConfirmation(h, id, engine = "deepseek") {
  await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,engine,question_id,asked_at,status) VALUES ($1,$2,$3,$6,$4,$5,'valid')`,
    [`${id}_origin`, `user_${id}`, id, `${id}_q1`, h.clock.now().toISOString(), engine]);
  await database.query(`INSERT INTO evimed_geo.errors (id,user_id,geo_project_id,fingerprint,engine,question_id,first_snapshot_id,status,created_at,updated_at)
    VALUES ($1,$2,$3,'fp',$7,$4,$5,'open',$6,$6)`, [`${id}_error`, `user_${id}`, id, `${id}_q1`, `${id}_origin`, h.clock.now().toISOString(), engine]);
  return enqueueRound(h.deps, { geoProjectId: id, kind: "confirm", questionIds: [`${id}_q1`], engines: [engine], repeat: 1,
    ref: { errorId: `${id}_error`, observationId: `${id}_origin`, eventId: `${id}_origin`, questionId: `${id}_q1`, engine } });
}

for (const engine of ["deepseek", "baidu"]) test(`ambiguous accepted ${engine} response does not cause another confirmation round`, options, async () => {
  await reset(); const id = `geo_no_id_${engine}`;
  await seed(id, { engines: [engine], confirmation: true, repeats: 1 });
  let submissions = 0;
  const inclusion = { engines: () => ["baidu"], submit: async () => { submissions += 1; throw Object.assign(new Error("missing id"), { code: "media_market_response_invalid" }); }, poll: async () => ({ status: "pending" }) };
  const h = await harness({ answers: () => ({ status: 202 }), inclusion: engine === "baidu" ? inclusion : null });
  try {
    const round = await oneConfirmation(h, id, engine);
    await database.query(`UPDATE evimed_geo.errors SET confirm=$2::jsonb WHERE id=$1`, [`${id}_error`, JSON.stringify({ status: "pending", roundId: round.roundId, observationId: `${id}_origin`, tries: 1 })]);
    await tickProbe({ ...h.deps, maxAsks: 1 }); await tickErrors(h.deps);
    const [job] = await jobRows(round.roundId);
    assert.equal(job.status, "failed"); assert.equal(job.error_code, "delivery_unknown_no_automatic_retry");
    const [error] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id=$1`, [`${id}_error`]);
    assert.equal(error.confirm.status, "unavailable");
    h.clock.advance(60_000); await tickErrors(h.deps); await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind='confirm'`))[0].n, 1);
    assert.equal(engine === "baidu" ? submissions : h.probe.asks.length, 1);
  } finally { await h.probe.close(); }
});

test("delayed acceptance cannot turn a pre-authorization sample into a post-authorization sample", options, async () => {
  await reset(); await seed("geo_ack", { engines: ["deepseek"] });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_WRONG, delayMs: 250 }) });
  store.sampleClock = null;
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_ack", kind: "baseline", questionIds: ["geo_ack_q1"] });
    const pending = tickProbe({ ...h.deps, maxAsks: 1 });
    for (let i=0; i<100 && !h.probe.asks.length; i+=1) await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(h.probe.asks.length, 1);
    const content = new GeoStore({ database });
    const preview = await previewGeoConfirmationAuthorization(content, "user_geo_ack", "geo_ack");
    const consent = await authorizeGeoConfirmation(content, "user_geo_ack", "geo_ack", "user_geo_ack", preview.token);
    await pending;
    const [job] = await rows(`SELECT sample_started_at,submitted_at FROM evimed_geo.probe_jobs WHERE round_id=$1`, [round.roundId]);
    assert.ok(new Date(job.sample_started_at).getTime() < Date.parse(consent.authorizedAt));
    h.probe.release(); h.clock.advance(11_000); await tickProbe({ ...h.deps, maxAsks: 1 }); await tickParse({ ...h.deps, maxParse: 5 });
    const [snapshot] = await rows(`SELECT asked_at,status,answer_text FROM evimed_geo.snapshots WHERE round_id=$1`, [round.roundId]);
    assert.equal(snapshot.status, "valid"); assert.ok(snapshot.answer_text); assert.equal(new Date(snapshot.asked_at).getTime(),new Date(job.sample_started_at).getTime());
    const [error] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE geo_project_id='geo_ack'`);
    assert.equal(error.confirm.status, "unavailable");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind='confirm'`))[0].n, 0);
  } finally { await h.probe.close(); }
});

test("a legacy accepted reference retains its answer with unknown sample time", options, async () => {
  await reset(); await seed("geo_unknown_time", { engines: ["deepseek"] });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_WRONG }) });
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_unknown_time", kind: "baseline", questionIds: ["geo_unknown_time_q1"] });
    await tickProbe({ ...h.deps, maxAsks: 1 });
    await database.query(`UPDATE evimed_geo.probe_jobs SET sample_started_at=NULL WHERE round_id=$1`, [round.roundId]);
    const content = new GeoStore({ database });
    const preview = await previewGeoConfirmationAuthorization(content, "user_geo_unknown_time", "geo_unknown_time");
    await authorizeGeoConfirmation(content, "user_geo_unknown_time", "geo_unknown_time", "user_geo_unknown_time", preview.token, () => new Date("2026-01-01T00:00:00Z"));
    h.probe.release(); h.clock.advance(11_000); await tickProbe({ ...h.deps, maxAsks: 1 }); await tickParse({ ...h.deps, maxParse: 5 });
    const [snapshot] = await rows(`SELECT asked_at,status,answer_text FROM evimed_geo.snapshots WHERE round_id=$1`, [round.roundId]);
    assert.equal(snapshot.asked_at, null); assert.equal(snapshot.status, "valid"); assert.ok(snapshot.answer_text);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind='confirm'`))[0].n, 0);
  } finally { await h.probe.close(); }
});

test("database clock orders post-authorization samples even when the worker clock differs", options, async () => {
  await reset(); await seed("geo_db_clock", { engines: ["deepseek"] });
  const h=await harness({ async: { hold: true }, answers: () => ({ answer:A_WRONG }), clock:"2026-01-02T15:00:00Z" });
  store.sampleClock=null;
  try {
    const content=new GeoStore({database});
    const preview=await previewGeoConfirmationAuthorization(content,"user_geo_db_clock","geo_db_clock");
    const consent=await authorizeGeoConfirmation(content,"user_geo_db_clock","geo_db_clock","user_geo_db_clock",preview.token);
    await new Promise(resolve=>setTimeout(resolve,5));
    const round=await enqueueRound(h.deps,{geoProjectId:"geo_db_clock",kind:"baseline",questionIds:["geo_db_clock_q1"]});
    await tickProbe({...h.deps,maxAsks:1}); h.probe.release(); h.clock.advance(11_000);
    await tickProbe({...h.deps,maxAsks:1}); await tickParse({...h.deps,maxParse:5});
    const [snapshot]=await rows(`SELECT asked_at FROM evimed_geo.snapshots WHERE round_id=$1`,[round.roundId]);
    assert.ok(new Date(snapshot.asked_at).getTime()>Date.parse(consent.authorizedAt));
    const [error]=await rows(`SELECT confirm FROM evimed_geo.errors WHERE geo_project_id='geo_db_clock'`);
    assert.equal(error.confirm.status,"pending");
  } finally { await h.probe.close(); }
});

for (const answerStatus of ["valid", "refusal"]) test(`a saved ${answerStatus} confirmation survives a crash before job settlement`, options, async () => {
  await reset(); const id=`geo_saved_${answerStatus}`;
  await seed(id, { engines: ["deepseek"], confirmation: true, repeats: 1 });
  const h=await harness();
  try {
    const round=await oneConfirmation(h,id);
    const [job]=await rows(`SELECT id FROM evimed_geo.probe_jobs WHERE round_id=$1`,[round.roundId]);
    await database.query(`UPDATE evimed_geo.probe_jobs SET status='leased',lease_fence=3,attempts=3,lease_until=$2 WHERE id=$1`, [job.id,new Date(h.clock.now().getTime()-1000)]);
    await database.query(`INSERT INTO evimed_geo.snapshots (id,user_id,geo_project_id,round_id,probe_job_id,engine,question_id,asked_at,status,answer_text)
      VALUES ($1,$2,$3,$4,$5,'deepseek',$6,$7,$8,'preserved')`, [`${id}_saved`,`user_${id}`,id,round.roundId,job.id,`${id}_q1`,h.clock.now().toISOString(),answerStatus]);
    await store.recoverExpiredLeases(h.clock.now());
    const [recovered]=await rows(`SELECT status,attempts,snapshot_id FROM evimed_geo.probe_jobs WHERE id=$1`,[job.id]);
    assert.deepEqual(recovered,{status:"done",attempts:3,snapshot_id:`${id}_saved`});
    assert.equal((await rows(`SELECT done FROM evimed_geo.rounds WHERE id=$1`,[round.roundId]))[0].done,1);
    await tickProbe({ ...h.deps, maxAsks:1 }); assert.equal(h.probe.asks.length,0);
  } finally { await h.probe.close(); }
});

for (const rawStatus of ["timeout", "model_failed", "busy"]) test(`accepted confirmation ${rawStatus} is not resubmitted`, options, async () => {
  await reset();
  const id = `geo_accepted_${rawStatus}`;
  await seed(id, { engines: ["deepseek"], confirmation: true, repeats: 1 });
  const h = await harness({ async: { hold: true }, answers: () => ({ rawStatus, answer: "" }) });
  try {
    const round = await oneConfirmation(h, id);
    await tickProbe({ ...h.deps, maxAsks: 1 });
    const [accepted] = await jobRows(round.roundId);
    assert.equal(accepted.attempts, 1); assert.ok(accepted.external_ref);
    const [jobId] = await rows(`SELECT id FROM evimed_geo.probe_jobs WHERE round_id=$1`, [round.roundId]);
    await store.requeueJob(jobId.id, { now: h.clock.now(), refundAttempt: true });
    const [protectedJob] = await jobRows(round.roundId);
    assert.equal(protectedJob.status, "leased"); assert.equal(protectedJob.external_ref, accepted.external_ref); assert.equal(protectedJob.attempts, 1);
    h.probe.release(); h.clock.advance(11_000);
    await tickProbe({ ...h.deps, maxAsks: 1 });
    for (let n = 0; n < 4; n += 1) { h.clock.advance(60_000); await tickProbe({ ...h.deps, maxAsks: 1 }); }
    const [job] = await jobRows(round.roundId);
    assert.equal(job.status, "failed"); assert.equal(job.attempts, 1);
    assert.equal(job.error_code, "delivery_unknown_no_automatic_retry");
    assert.equal(job.external_ref, accepted.external_ref);
    assert.equal(h.probe.asks.length, 1);
    const [counts] = await rows(`SELECT failed FROM evimed_geo.rounds WHERE id=$1`, [round.roundId]);
    assert.equal(counts.failed, 1);
  } finally { await h.probe.close(); }
});

test("a persisted accepted reference is polled when all acknowledgement writes report failure", options, async () => {
  await reset(); const id="geo_ack_lost"; await seed(id,{engines:["deepseek"],confirmation:true,repeats:1});
  const h=await harness({async:{hold:true},answers:()=>({answer:A_RIGHT})});
  try {
    const round=await oneConfirmation(h,id);
    const real=store.holdJob.bind(store);
    store.holdJob=async (...args)=>{await real(...args);throw new Error("response lost");};
    try { await tickProbe({...h.deps,maxAsks:1}); } finally { store.holdJob=real; }
    const [held]=await jobRows(round.roundId); assert.equal(held.status,"leased"); assert.ok(held.external_ref);
    h.probe.release();h.clock.advance(11_000);await tickProbe({...h.deps,maxAsks:1});
    assert.equal((await jobRows(round.roundId))[0].status,"done"); assert.equal(h.probe.asks.length,1);
  } finally { await h.probe.close(); }
});

test("inclusion acknowledgement persisted before a lost response remains pollable", options, async () => {
  await reset(); const id="geo_inclusion_ack"; await seed(id,{engines:["baidu"],confirmation:true,repeats:1});
  let sends=0,polls=0;
  const inclusion={engines:()=>["baidu"],submit:async()=>{sends+=1;return {requestId:"inclusion-accepted"};},poll:async()=>{polls+=1;return {status:"valid",hit:true};}};
  const h=await harness({inclusion});
  try {
    const round=await oneConfirmation(h,id,"baidu"); const real=store.holdJob.bind(store);
    store.holdJob=async (...args)=>{await real(...args);throw new Error("response lost");};
    try { await tickProbe({...h.deps,maxAsks:1}); } finally { store.holdJob=real; }
    const [held]=await jobRows(round.roundId); assert.equal(held.status,"leased"); assert.equal(held.external_ref,"inclusion-accepted");
    h.clock.advance(61_000); await tickProbe({...h.deps,maxAsks:1});
    assert.equal((await jobRows(round.roundId))[0].status,"done"); assert.equal(sends,1); assert.equal(polls,1);
  } finally { await h.probe.close(); }
});

test("three synchronous confirmation timeouts spend three attempts and never a fourth", options, async () => {
  await reset(); await seed("geo_sync_timeout", { engines: ["deepseek"], confirmation: true, repeats: 1 });
  const h = await harness({ answers: () => ({ rawStatus: "timeout", answer: "" }) });
  try {
    const round = await oneConfirmation(h, "geo_sync_timeout");
    for (let n = 0; n < 5; n += 1) { await tickProbe({ ...h.deps, maxAsks: 1 }); h.clock.advance(5 * 60_000); }
    const [job] = await jobRows(round.roundId);
    assert.equal(job.status, "failed"); assert.equal(job.attempts, 3); assert.equal(job.error_code, "delivery_unknown_no_automatic_retry"); assert.equal(h.probe.asks.length, 3);
    assert.equal((await rows(`SELECT failed FROM evimed_geo.rounds WHERE id=$1`, [round.roundId]))[0].failed, 1);
  } finally { await h.probe.close(); }
});

test("three sent confirmation busy responses consume the attempts and never cause a fourth request", options, async () => {
  await reset(); await seed("geo_confirm_busy", { engines: ["deepseek"], confirmation: true, repeats: 1 });
  const h = await harness({ answers: () => ({ status: 409 }) });
  try {
    const round = await oneConfirmation(h, "geo_confirm_busy");
    for (let n = 0; n < 5; n += 1) { await tickProbe({ ...h.deps, maxAsks: 1 }); h.clock.advance(5 * 60_000); }
    const [job] = await jobRows(round.roundId);
    assert.equal(job.status, "failed"); assert.equal(job.attempts, 3); assert.equal(job.external_ref, null);
    assert.equal(job.error_code, "delivery_unknown_no_automatic_retry"); assert.equal(h.probe.asks.length, 3);
  } finally { await h.probe.close(); }
});

test("confirmation capacity wait before any send refunds its attempt", options, async () => {
  await reset(); await seed("geo_local_wait", { engines: ["deepseek"], confirmation: true, repeats: 1 });
  const h = await harness({ providers: () => ({ deepseek: { total: 1, idle: 0, busy: 1, quarantined: 0 } }) });
  try {
    const round = await oneConfirmation(h, "geo_local_wait");
    await tickProbe({ ...h.deps, maxAsks: 1 });
    const [job] = await jobRows(round.roundId);
    assert.equal(job.status, "queued"); assert.equal(job.attempts, 0); assert.equal(h.probe.asks.length, 0);
  } finally { await h.probe.close(); }
});

test("accepted confirmation poll timeout reaches its deadline as unknown without a new round", options, async () => {
  await reset(); await seed("geo_poll_deadline", { engines: ["deepseek"], confirmation: true, repeats: 1 });
  const h = await harness({ config: { geoProbeTaskMaxAgeMinutes: 1 } });
  let sent = 0, polled = 0;
  const upstream = { providers: async () => ({ providers: [{ provider: "deepseek", state: "ready" }] }),
    submit: async ({ onAccepted }) => { sent += 1; await onAccepted({ requestId: "accepted-deadline" }); return { pending: true, requestId: "accepted-deadline" }; },
    read: async () => { polled += 1; throw Object.assign(new Error("timeout"), { code: "geo_probe_timeout" }); } };
  try {
    const round = await oneConfirmation(h, "geo_poll_deadline");
    await database.query(`UPDATE evimed_geo.errors SET confirm=$2::jsonb WHERE id=$1`, ["geo_poll_deadline_error", JSON.stringify({ status: "pending", roundId: round.roundId, observationId: "geo_poll_deadline_origin", tries: 1 })]);
    await tickProbe({ ...h.deps, upstream: /** @type {any} */ (upstream), maxAsks: 1 });
    h.clock.advance(11_000); await tickProbe({ ...h.deps, upstream: /** @type {any} */ (upstream), maxAsks: 1 });
    assert.equal((await jobRows(round.roundId))[0].status, "leased");
    h.clock.advance(60_000); await tickProbe({ ...h.deps, upstream: /** @type {any} */ (upstream), maxAsks: 1 });
    const [job] = await jobRows(round.roundId);
    assert.equal(job.status, "failed"); assert.equal(job.external_ref, "accepted-deadline");
    assert.equal(job.error_code, "delivery_unknown_no_automatic_retry"); assert.equal(job.attempts, 1);
    await tickErrors(h.deps);
    const [error] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE id='geo_poll_deadline_error'`);
    assert.equal(error.confirm.status, "unavailable"); assert.equal(error.confirm.reason, "delivery_unknown_no_automatic_retry");
    h.clock.advance(60_000); await tickErrors(h.deps); await tickProbe({ ...h.deps, upstream: /** @type {any} */ (upstream), maxAsks: 1 });
    assert.equal(sent, 1); assert.ok(polled >= 2);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.rounds WHERE kind='confirm'`))[0].n, 1);
  } finally { await h.probe.close(); }
});

test("an accepted confirmation result is retained without another submission", options, async () => {
  await reset(); await seed("geo_confirm_answer", { engines: ["deepseek"], confirmation: true, repeats: 1 });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }) });
  try {
    const round = await oneConfirmation(h, "geo_confirm_answer");
    await tickProbe({ ...h.deps, maxAsks: 1 }); h.probe.release(); h.clock.advance(11_000);
    await tickProbe({ ...h.deps, maxAsks: 1 });
    const [job] = await jobRows(round.roundId);
    assert.equal(job.status, "done"); assert.equal(job.attempts, 1); assert.equal(h.probe.asks.length, 1);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM evimed_geo.snapshots WHERE round_id=$1 AND status='valid'`, [round.roundId]))[0].n, 1);
  } finally { await h.probe.close(); }
});

test("an accepted task's id is on its job at once, nothing waits for the answer under the lock, and the task is read on later ticks", options, async () => {
  await reset();
  await seed("geo_t1", { engines: ["deepseek"] });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }) });
  try {
    const round = await oneEngineRound(h, "geo_t1");
    const first = await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.deepEqual([first.asked, first.tasks.held], [0, 1], "accepted, not answered");
    assert.equal(h.probe.asks.length, 1);
    assert.equal(h.probe.runReads.count, 0);
    const [taken] = await jobRows(round.roundId);
    assert.equal(taken.status, "leased");
    assert.equal(taken.external_ref, [...h.probe.tasks.keys()][0], "the host's request id is the job's external_ref");
    assert.ok(taken.submitted_at);
    assert.deepEqual({ ...h.state.probeTotals }, { accepted: 1 });

    // Not due for ten seconds: the next tick neither reads it nor asks again (one task in flight per engine).
    h.clock.advance(5_000);
    await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.deepEqual([h.probe.runReads.count, h.probe.asks.length], [0, 1]);
    h.clock.advance(6_000);
    const reading = await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.deepEqual([reading.tasks.polled, reading.tasks.finished, h.probe.runReads.count], [1, 0, 1], "still running: held again");
    assert.equal((await jobRows(round.roundId))[0].status, "leased");

    h.probe.release();
    h.clock.advance(11_000);
    const done = await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.deepEqual([done.tasks.finished, done.valid, done.roundsFinished], [1, 1, 1]);
    const [job] = await jobRows(round.roundId);
    assert.deepEqual({ status: job.status, attempts: job.attempts, error: job.error_code }, { status: "done", attempts: 1, error: null });
    const [snapshot] = await rows("SELECT status, answer_text FROM evimed_geo.snapshots");
    assert.deepEqual({ ...snapshot }, { status: "valid", answer_text: A_RIGHT });
    assert.equal(h.probe.asks.length, 1, "asked once, ever");
    assert.deepEqual({ ...h.state.probeTotals }, { accepted: 1, completed: 1 });
  } finally { await h.probe.close(); }
});

test("a restart or a lapsed lease under an accepted task reads it instead of asking again", options, async () => {
  await reset();
  await seed("geo_t2", { engines: ["deepseek"] });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }) });
  try {
    const round = await oneEngineRound(h, "geo_t2");
    await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.equal(h.probe.asks.length, 1);
    // The worker died: its lease ran out hours ago, and a new process (a fresh state) takes over.
    await database.query(`UPDATE evimed_geo.probe_jobs SET lease_until = $1 WHERE round_id = $2`, [new Date(h.clock.now().getTime() - 3_600_000).toISOString(), round.roundId]);
    h.probe.release();
    h.clock.advance(11_000);
    const restarted = geoMeasureState();
    const after = await tickProbe({ ...h.deps, state: restarted, maxAsks: 1 });
    assert.equal(h.probe.asks.length, 1, "the accepted task is not asked a second time");
    assert.deepEqual([after.valid, after.tasks.finished], [1, 1]);
    assert.equal((await jobRows(round.roundId))[0].status, "done");
    assert.equal(restarted.probeTotals.resubmit_prevented, 1);
  } finally { await h.probe.close(); }
});

test("a task unfinished past the age limit fails its job as accepted_result_unavailable, is never asked again, and is not the host going down", options, async () => {
  await reset();
  await seed("geo_t3", { engines: ["deepseek"] });
  const repeat = GEO_PROBE_BREAK_AFTER + 2;
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }), config: { geoProbeTaskMaxAgeMinutes: 30 } });
  try {
    const round = await oneEngineRound(h, "geo_t3", repeat);
    await tickProbe({ ...h.deps, maxAsks: 5 });
    assert.equal(h.probe.asks.length, 1, "one task in flight on the engine");
    // Not yet old enough: it is read and held, never failed.
    h.clock.advance(29 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 5 });
    assert.equal((await jobRows(round.roundId))[0].status, "leased");
    // Each task in turn outlives the limit: more of them than the host breaker's threshold.
    for (let task = 0; task < repeat; task += 1) {
      h.clock.advance(31 * 60_000);
      await tickProbe({ ...h.deps, maxAsks: 5 });
    }
    const jobs = await jobRows(round.roundId);
    assert.ok(jobs.slice(0, repeat).every((job) => job.status === "failed" && job.error_code === "accepted_result_unavailable"), JSON.stringify(jobs.map((job) => [job.status, job.error_code])));
    assert.equal(h.probe.asks.length, repeat, "each job was asked exactly once");
    assert.equal(h.state.probeTotals.accepted_result_unavailable, repeat);
    assert.equal(h.state.hostFailures, 0);
    assert.equal(h.state.hostPausedUntil, 0, "the host answered every ask: it is not down");
    assert.deepEqual(h.state.breaker.paused(), []);
    assert.equal(h.alerts.some((event) => event.kind === "geo_probe_host_down"), false);
    const snapshots = await rows("SELECT status, warnings FROM evimed_geo.snapshots ORDER BY asked_at");
    assert.ok(snapshots.every((snapshot) => snapshot.status === "failed" && snapshot.warnings.includes("probe_error:accepted_result_unavailable")));
    // Later ticks never ask them again.
    h.clock.advance(60 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 5 });
    assert.equal(h.probe.asks.length, repeat);
  } finally { await h.probe.close(); }
});

test("a one-shot cell whose accepted task is never read says its delivery is unknown, and is not asked again", options, async () => {
  await reset();
  await seed("geo_t4", { engines: ["deepseek"] });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }), config: { geoProbeTaskMaxAgeMinutes: 10 } });
  try {
    const round = await enqueueRound(h.deps, { geoProjectId: "geo_t4", kind: "single_step", questionIds: ["geo_t4_q1"], requestKey: "once",
      contract: { samplingMode: "one_shot", engines: ["deepseek"], repeats: 1, questionVersion: 1 } });
    await tickProbe({ ...h.deps, maxAsks: 1 });
    h.clock.advance(11 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 1 });
    const [job] = await jobRows(round.roundId);
    assert.deepEqual({ status: job.status, error: job.error_code }, { status: "failed", error: "delivery_unknown_no_automatic_retry" });
    assert.equal(h.probe.asks.length, 1);
  } finally { await h.probe.close(); }
});

test("a host that cannot be reached while a task runs only holds the job again; one that lost the task fails it for good", options, async () => {
  await reset();
  await seed("geo_t5", { engines: ["deepseek"] });
  let reachable = true;
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }) });
  /** @type {typeof fetch} */
  const flaky = async (url, init) => {
    if (!reachable && String(url).includes("/runs/")) throw new TypeError("fetch failed");
    return fetch(url, init);
  };
  try {
    const round = await oneEngineRound(h, "geo_t5", 2);
    const deps = { ...h.deps, fetchImpl: flaky, maxAsks: 1 };
    await tickProbe(deps);
    reachable = false;
    for (let tick = 0; tick < 4; tick += 1) {
      h.clock.advance(31_000);
      await tickProbe(deps);
    }
    assert.equal((await jobRows(round.roundId))[0].status, "leased", "an unreachable host is not a lost task");
    assert.equal(h.state.hostFailures, 0);
    assert.equal(h.state.hostPausedUntil, 0);
    reachable = true;
    // The host comes back without the task (a restart): that is final, and the task is not asked again.
    h.probe.forget([...h.probe.tasks.keys()][0]);
    h.clock.advance(31_000);
    await tickProbe(deps);
    const [lost] = await jobRows(round.roundId);
    assert.deepEqual({ status: lost.status, error: lost.error_code }, { status: "failed", error: "accepted_result_unavailable" });
    assert.equal(h.probe.asks.length, 2, "the first task was asked once; the second job is now the engine's one in flight");
    assert.equal(h.probe.asks.filter((ask) => ask.question === Q1).length, 2);
    assert.equal(h.state.probeTotals.accepted_result_unavailable, 1);
  } finally { await h.probe.close(); }
});

test("an engine the host reports with no idle slot is asked nothing: the job waits with its attempt refunded, and no alert is raised", options, async () => {
  await reset();
  await seed("geo_t6", { engines: ["deepseek"] });
  let idle = 0;
  const h = await harness({ answers: () => ({ answer: A_RIGHT }), providers: () => ({ deepseek: { total: 1, idle, busy: 1 - idle, quarantined: 0 } }) });
  try {
    const round = await oneEngineRound(h, "geo_t6");
    for (let tick = 0; tick < 3; tick += 1) {
      const counts = await tickProbe({ ...h.deps, maxAsks: 5 });
      assert.equal(counts.asked, 0);
      h.clock.advance(20_000);
    }
    assert.equal(h.probe.asks.length, 0, "nothing was put to the host");
    const [waiting] = await jobRows(round.roundId);
    assert.deepEqual({ status: waiting.status, attempts: waiting.attempts }, { status: "queued", attempts: 0 });
    assert.ok(h.state.probeTotals.capacity_wait >= 1);
    assert.equal(h.alerts.length, 0);
    // A slot frees: the next tick asks.
    idle = 1;
    h.clock.advance(20_000);
    const counts = await tickProbe({ ...h.deps, maxAsks: 5 });
    assert.deepEqual([counts.asked, counts.valid], [1, 1]);
  } finally { await h.probe.close(); }
});

test("one task in flight per engine: a second job of that engine waits for the first to be read, other engines go on", options, async () => {
  await reset();
  await seed("geo_t7", { engines: ["deepseek", "doubao"] });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }) });
  try {
    await enqueueRound(h.deps, { geoProjectId: "geo_t7", kind: "sentinel", questionIds: ["geo_t7_q1"], repeat: 2 });
    await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.deepEqual(h.probe.asks.map((ask) => ask.engine).sort(), ["deepseek", "doubao"], "one each, though four jobs were due");
    h.probe.release();
    h.clock.advance(11_000);
    await tickProbe({ ...h.deps, maxAsks: 10 });
    assert.equal(h.probe.asks.length, 4, "the finished tasks free their engines");
  } finally { await h.probe.close(); }
});

test("an answer from the paid fallback is failed once: not retried, and not counted toward an engine's pause", options, async () => {
  await reset();
  await seed("geo_t8", { engines: ["deepseek"] });
  const repeat = GEO_PROBE_BREAK_AFTER + 2;
  const h = await harness({ async: { source: "geo_fallback" }, answers: () => ({ answer: A_RIGHT }) });
  try {
    const round = await oneEngineRound(h, "geo_t8", repeat);
    for (let tick = 0; tick < repeat * 2 + 2; tick += 1) {
      await tickProbe({ ...h.deps, maxAsks: 5 });
      h.clock.advance(11_000);
    }
    const jobs = await jobRows(round.roundId);
    assert.ok(jobs.every((job) => job.status === "failed" && job.error_code === "consumer_answer_unavailable" && job.attempts === 1), JSON.stringify(jobs));
    assert.equal(h.probe.asks.length, repeat, "each fallback answer was bought once, not three times");
    assert.deepEqual(h.state.breaker.paused(), [], "not a login page or an empty shell: the engine is not paused");
    assert.equal(h.alerts.some((event) => event.kind === "geo_probe_engine_paused" || event.kind === "geo_probe_suspect"), false);
    const snapshots = await rows("SELECT status, answer_text, warnings FROM evimed_geo.snapshots");
    assert.ok(snapshots.every((snapshot) => snapshot.status === "failed" && snapshot.answer_text === null && snapshot.warnings.includes("probe_error:consumer_answer_unavailable")));
  } finally { await h.probe.close(); }
});

test("a host that names its screenshot by its bind address still has it stored, by name from the configured origin", options, async () => {
  await reset();
  await seed("geo_t9", { engines: ["deepseek"] });
  const h = await harness({ async: {}, answers: () => ({ answer: A_RIGHT, screenshot: "bind-1.png" }) });
  try {
    const round = await oneEngineRound(h, "geo_t9");
    await tickProbe({ ...h.deps, maxAsks: 1 });
    h.clock.advance(11_000);
    const counts = await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.deepEqual([counts.valid, counts.screenshotsStored, h.probe.screenshotCalls.count], [1, 1, 1]);
    const [snapshot] = await rows("SELECT screenshot_sha256, warnings FROM evimed_geo.snapshots WHERE round_id = $1", [round.roundId]);
    assert.ok(snapshot.screenshot_sha256);
    assert.deepEqual(snapshot.warnings.filter((/** @type {string} */ warning) => warning.startsWith("screenshot_")), []);
  } finally { await h.probe.close(); }
});

test("a screenshot that cannot be fetched is a warning on the answer, which stands", options, async () => {
  await reset();
  await seed("geo_t10", { engines: ["deepseek"] });
  const h = await harness({ answers: () => ({ answer: A_RIGHT, screenshot: "gone-1.png" }) });
  /** @type {typeof fetch} */
  const noScreenshots = async (url, init) => (String(url).includes("/screenshots/") ? new Response("{}", { status: 404 }) : fetch(url, init));
  try {
    await oneEngineRound(h, "geo_t10");
    const counts = await tickProbe({ ...h.deps, fetchImpl: noScreenshots, maxAsks: 1 });
    assert.deepEqual([counts.valid, counts.screenshotsStored], [1, 0]);
    const [snapshot] = await rows("SELECT status, screenshot_sha256, warnings FROM evimed_geo.snapshots");
    assert.deepEqual({ ...snapshot, warnings: snapshot.warnings.filter((/** @type {string} */ warning) => warning.startsWith("screenshot_")) },
      { status: "valid", screenshot_sha256: null, warnings: ["screenshot_unavailable:geo_probe_not_found"] });
  } finally { await h.probe.close(); }
});

test("a task whose id could not be recorded on its job ends as an unreadable task and is not submitted again", options, async () => {
  await reset();
  await seed("geo_t11", { engines: ["deepseek"] });
  const h = await harness({ async: { hold: true }, answers: () => ({ answer: A_RIGHT }) });
  let writes = 0;
  // The store keeps private fields: a proxy that answers one method differently, and binds every other to the real store.
  const failing = new Proxy(store, { get: (target, name) => {
    if (name === "holdJob") return async () => { writes += 1; throw new Error("database write failed"); };
    const value = Reflect.get(target, name, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  try {
    const round = await oneEngineRound(h, "geo_t11");
    const counts = await tickProbe({ ...h.deps, store: failing, maxAsks: 1 });
    assert.equal(writes, 3, "the write is tried a few times");
    assert.deepEqual([counts.failed, h.probe.asks.length], [1, 1]);
    const [job] = await jobRows(round.roundId);
    assert.deepEqual({ status: job.status, error: job.error_code }, { status: "failed", error: "geo_probe_result_unavailable" });
    h.clock.advance(60 * 60_000);
    await tickProbe({ ...h.deps, maxAsks: 1 });
    assert.equal(h.probe.asks.length, 1);
    assert.equal(h.state.hostFailures, 0, "the host answered: this is not it failing");
  } finally { await h.probe.close(); }
});

test("withdrawing confirmation consent keeps accepted answers, parsed facts and urgent errors", options, async () => {
  await reset();
  await seed("geo_consent", { engines: ["deepseek"] });
  const h = await harness({ answers: () => ({ answer: A_WRONG }) });
  try {
    const accepted = await enqueueRound(h.deps, { geoProjectId: "geo_consent", kind: "baseline", questionIds: ["geo_consent_q1"] });
    await database.query(`UPDATE evimed_geo.projects SET steps=jsonb_set(steps,'{monitoring,automation,state}','"declined"'::jsonb) WHERE id='geo_consent'`);
    await tickProbe({ ...h.deps, maxAsks: 1 });
    await tickParse({ ...h.deps, maxParse: 10 });
    assert.equal((await rows(`SELECT id FROM evimed_geo.snapshots WHERE round_id=$1`, [accepted.roundId])).length, 1);
    assert.equal((await rows(`SELECT snapshot_id FROM evimed_geo.facts WHERE geo_project_id='geo_consent'`)).length, 1);
    const [error] = await rows(`SELECT confirm FROM evimed_geo.errors WHERE geo_project_id='geo_consent'`);
    assert.equal(error.confirm.status, "unavailable");
    assert.equal(error.confirm.reason, "geo_monitoring_authorization_required");
    assert.equal((await rows(`SELECT id FROM evimed_geo.rounds WHERE geo_project_id='geo_consent' AND kind='confirm'`)).length, 0);
    assert.ok(h.notices.length > 0);
  } finally { await h.probe.close(); }
});
