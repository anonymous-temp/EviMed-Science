// Billing invariants the register held by convention (E7-L7, E7-L8), closed on 2026-12-12 as far as execution reaches: the platform
// wallet's `settle` on a real PostgreSQL (what every exact settlement writes into `credits`/`absorbed`), and the hold's lifetime against
// the run's deadline computed by the real configuration, credits service and run store. What stays a reading is said in the register.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import fc from "fast-check";
import { researchMoneyUnits } from "@evimed/domain";
import { loadConfig } from "../../src/config.mjs";
import { CONSISTENCY_CONSTRAINTS } from "../../src/consistencyConstraints.mjs";
import { ControlPlaneDatabase } from "../../src/controlPlaneDatabase.mjs";
import { AgentRunStore } from "../../src/agentRuns.mjs";
import { EvimedCreditsService } from "../../src/evimedCreditsService.mjs";
import { SimulatedWallet } from "../../src/evimedCreditsSimulator.mjs";
import { clock, databaseOptions as options, databaseUrl, freshPayer, removeWallet } from "../helpers/creditWalletFixture.mjs";

/** @type {ControlPlaneDatabase} */
let database;
const payers = /** @type {string[]} */ ([]);
before(async () => {
  if (!databaseUrl) return;
  database = new ControlPlaneDatabase({ databaseUrl, databasePoolMax: 4, databaseConnectionTimeoutMs: 3_000 });
  await database.migrate();
});
after(async () => {
  if (!databaseUrl) return;
  for (const payer of payers) await removeWallet(database, payer);
  await database.close?.();
});

const units = (/** @type {string} */ value) => researchMoneyUnits(value);
const money = fc.integer({ min: 0, max: 600 }).map((cents) => (cents / 100).toFixed(2));

test("E7-L7 the wallet's settle always splits the requested amount exactly: taken + absorbed = requested, taken never exceeds what was usable (real PostgreSQL, fast-check)", options, async () => {
  let shortfalls = 0;
  let full = 0;
  await fc.assert(fc.asyncProperty(fc.array(money, { maxLength: 3 }), money, async (grants, requested) => {
    const wallet = new SimulatedWallet({ database, startCredits: 0, signupGiftDays: 30, monthlyGift: 0, now: clock("2026-12-11T03:00:00.000Z").now });
    const payer = freshPayer("l7");
    payers.push(payer);
    for (const amount of grants.filter((item) => units(item) > 0n)) {
      await wallet.grant({ payer, requestId: `grant_${randomUUID().slice(0, 12)}`, source: "campaign", amount, days: 30 });
    }
    const usable = grants.reduce((sum, item) => sum + units(item), 0n);
    const outcome = await wallet.settle({ payer, requestId: `run_${randomUUID()}`, amount: requested });
    assert.equal(units(outcome.taken) + units(outcome.shortfall), units(requested), `${outcome.taken} + ${outcome.shortfall} ≠ ${requested}`);
    assert.ok(units(outcome.taken) <= usable && units(outcome.shortfall) >= 0n);
    assert.equal(units(outcome.taken), units(requested) < usable ? units(requested) : usable, "it takes what it can, no more");
    if (units(outcome.shortfall) > 0n) shortfalls += 1; else full += 1;
  }), { numRuns: 30 });
  assert.ok(shortfalls > 0 && full > 0, `shortfall ${shortfalls}, full ${full}: both branches ran`);
});

test("E7-L7 replayed settlements (exact and legacy NULL-requested rows) preserve credits = requested − absorbed, and settlement_arithmetic is registered watch-only (real PostgreSQL, fast-check)", options, async () => {
  const constraint = CONSISTENCY_CONSTRAINTS.find((item) => item.name === "settlement_arithmetic");
  assert.ok(constraint, "settlement_arithmetic must be registered in CONSISTENCY_CONSTRAINTS");
  assert.equal(constraint.enforced, false, "new DB check starts watch-only (principle 4 / 9)");
  assert.match(constraint.check, /credits\s*=\s*requested\s*-\s*absorbed/);

  let replaysWithShortfall = 0;
  let legacyReplays = 0;
  await fc.assert(fc.asyncProperty(money, money, fc.boolean(), async (grant, requested, simulateLegacyNullRequested) => {
    if (units(requested) === 0n) return;
    const wallet = new SimulatedWallet({ database, startCredits: 0, signupGiftDays: 30, monthlyGift: 0, now: clock("2026-12-11T03:00:00.000Z").now });
    const payer = freshPayer("l7rep");
    payers.push(payer);
    if (units(grant) > 0n) {
      await wallet.grant({ payer, requestId: `grant_${randomUUID().slice(0, 12)}`, source: "campaign", amount: grant, days: 30 });
    }
    const requestId = `run_${randomUUID()}`;
    const first = await wallet.settle({ payer, requestId, amount: requested });
    assert.equal(units(first.taken) + units(first.shortfall), units(requested));

    if (simulateLegacyNullRequested && units(first.taken) > 0n) {
      // Simulate a deduct entry written before the requested/shortfall columns existed.
      await database.query("UPDATE evimed_credits.simulated_entries SET requested = NULL, shortfall = 0 WHERE request_id = $1", [requestId]);
      legacyReplays += 1;
    }
    const replay = await wallet.settle({ payer, requestId, amount: requested });
    if (units(first.taken) > 0n) assert.equal(replay.replay, true);
    assert.equal(units(replay.taken), units(first.taken), "replay never double-charges");
    assert.equal(units(replay.taken) + units(replay.shortfall), units(requested),
      `replay broke E7-L7: taken=${replay.taken} shortfall=${replay.shortfall} requested=${requested}`);
    if (units(replay.shortfall) > 0n) replaysWithShortfall += 1;
  }), { numRuns: 30 });
  assert.ok(replaysWithShortfall > 0 && legacyReplays > 0, `exercised ${replaysWithShortfall} shortfall replays and ${legacyReplays} legacy replays`);
});

test("E7-L8 a hold covers the deadline and one full configured sweep plus processing time", async () => {
  // Facts executed here: the hold's TTL (EvimedCreditsService.holdTtlMs), the stored deadline of a dispatched run (AgentRunStore with
  // the deadline the composition root passes, config.agentRunMonitorTimeoutMs), and the configured sweep's bounds. Facts taken from
  // other tests: a run is terminal by its deadline plus one sweep (runDeadline.test.mjs, E2-liveness-1 C-05). A hold is placed after
  // the run's start (holdForRun reads the run's startedAt), so its expiry is at least startedAt + TTL.
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "inv-l8-"));
  try {
    const project = { id: "inv-l8", userId: "inv-l8", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
    await mkdir(project.workspaceDir, { recursive: true });
    await mkdir(project.metaDir, { recursive: true });
    let checked = 0;
    // Every minute of the configurable range (5 s … 1 h) and the points either side of the margin, each read through loadConfig.
    const sweeps = [...new Set([5_000, 595_000, 600_000, 605_000, 3_600_000, ...Array.from({ length: 60 }, (_, index) => (index + 1) * 60_000)])]
      .map((value) => loadConfig({ agentRunLifecycleSweepMs: value }).agentRunLifecycleSweepMs);
    assert.ok(sweeps.includes(605_000) && sweeps.includes(3_600_000), "every value in the bounds is accepted as given");
    for (const monitorMs of [60_000, 3_600_000, 86_400_000]) {
      const config = loadConfig({ agentRunMonitorTimeoutMs: monitorMs });
      const binding = { sessionId: `ses_${monitorMs}`, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
      const store = new AgentRunStore({ get: async () => binding }, { model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [],
        monitorIntervalMs: 3_600_000, runDeadlineMs: config.agentRunMonitorTimeoutMs, now: () => new Date("2026-12-11T03:00:00.000Z") });
      const run = await store.dispatch(project, { sessionId: binding.sessionId, dispatchId: `l8-${monitorMs}` }, async () => ({ accepted: true }));
      const deadlineMs = Date.parse(run.deadlineAt) - Date.parse(run.startedAt);
      assert.equal(deadlineMs, monitorMs, "the stored deadline is the configured monitor timeout");
      await store.closeAll();
      for (const swept of sweeps) {
        const { holdTtlMs } = new EvimedCreditsService({ config: { ...config, agentRunLifecycleSweepMs: swept }, database: null, client: null });
        assert.equal(holdTtlMs, deadlineMs + swept + 600_000);
        checked += 1;
      }
    }
    assert.equal(checked, 3 * sweeps.length);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
