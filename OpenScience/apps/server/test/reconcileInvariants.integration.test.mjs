// E7 D(5) / D(2): the reconciliation script's queries run against a real migrated schema (a column or table a query names that the
// schema does not have fails here, not on production), a clean database violates nothing, and a broken row is found and fails the
// run. The row invariants the migrations add NOT VALID are present and validated on a fresh database.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { CONSISTENCY_CONSTRAINTS } from "../src/consistencyConstraints.mjs";
import { migrateEvimedCredits } from "../src/evimedCreditsPersistence.mjs";
import { migrateSimulatedWallet } from "../src/evimedCreditsWallet.mjs";
import { migrateGeo } from "../src/geoPersistence.mjs";
import { migrateKnowledgeTargetLeases } from "../src/knowledgeTargetLeases.mjs";
import { migrateMemorySettings } from "../src/memorySettingsPersistence.mjs";
import { migrateNativeMemory } from "../src/nativeMemoryPersistence.mjs";
import { migrateProductStore } from "../src/productPersistence.mjs";
import { migrateUsageLedger } from "../src/usagePersistence.mjs";
import { migrateVcr } from "../src/vcrPersistence.mjs";
import { RECONCILIATION_CHECKS, reconcileInvariants } from "../../../scripts/ops/reconcile-invariants.mjs";
import { createGeoTestDatabase } from "./helpers/geoTestDatabase.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
/** @type {any} */ let database;
/** @type {any} */ let isolated = null;

before(async () => {
  if (!url) return;
  isolated = await createGeoTestDatabase(url, "reconcile");
  database = new ControlPlaneDatabase({ databaseUrl: isolated.url, databasePoolMax: 4, databaseConnectionTimeoutMs: 2_000 });
  await database.migrate();
  await migrateProductStore(database);
  await migrateUsageLedger(database);
  await migrateEvimedCredits(database);
  await migrateSimulatedWallet(database);
  await migrateGeo(database);
  await migrateMemorySettings(database);
  await migrateNativeMemory(database);
  await migrateVcr(database);
  await migrateKnowledgeTargetLeases(database);
});

after(async () => {
  if (database) await database.close?.();
  if (isolated) await isolated.drop();
});

test("INV-E7-D5: every reconciliation query runs on the migrated schema, and a clean database violates nothing", options, async () => {
  const report = await reconcileInvariants(database);
  assert.equal(report.results.length, RECONCILIATION_CHECKS.length);
  assert.ok(report.results.length >= 16, `ran ${report.results.length} checks`);
  assert.deepEqual(report.results.filter((result) => result.status === "absent").map((result) => result.id), [], "every table the checks name exists");
  assert.deepEqual(report.results.filter((result) => result.status === "found").map((result) => result.id), []);
  assert.equal(report.violations, 0);
});

test("INV-E7-D2: the enforced row invariants are on their tables and validated on a fresh database; the watch-only ones are not", options, async () => {
  const enforced = CONSISTENCY_CONSTRAINTS.filter((constraint) => constraint.enforced !== false);
  assert.ok(enforced.length >= 3 && enforced.length < CONSISTENCY_CONSTRAINTS.length, "both kinds are walked");
  for (const constraint of CONSISTENCY_CONSTRAINTS.filter((item) => item.enforced === false)) {
    const { rows } = await database.query(`SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = $1 AND r.relname = $2 AND c.conname = $3`, [constraint.schema, constraint.table, constraint.name]);
    assert.deepEqual(rows, [], `${constraint.name} is watch-only: the reconciliation lists its rows, no write is refused`);
  }
  for (const constraint of enforced) {
    const { rows } = await database.query(`SELECT c.convalidated FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = $1 AND r.relname = $2 AND c.conname = $3`, [constraint.schema, constraint.table, constraint.name]);
    assert.deepEqual(rows.map((row) => row.convalidated), [true], `${constraint.name} is present and validated`);
  }
  // A new row is held by it: a ledger amount below zero is refused unless it is an adjustment.
  await assert.rejects(database.query(`INSERT INTO evimed_geo.ledger (id, kind, amount_cny, created_at) VALUES ('gl_bad', 'release', -1, now())`), { code: "23514" });
  // The capsule list's bound counts packs, not the own capsule: eight packs and the own capsule are allowed, nine packs are not.
  const items = (/** @type {number} */ packs) => JSON.stringify({ items: [{ capsuleId: "own", mode: "own" }, ...Array.from({ length: packs }, (_, i) => ({ capsuleId: `p${i}`, mode: "guest" }))] });
  const check = CONSISTENCY_CONSTRAINTS.find((constraint) => constraint.name === "capsule_activation_packs_at_most_eight")?.check ?? "";
  const holds = async (/** @type {number} */ packs) => (await database.query(`SELECT (${check}) AS ok FROM (SELECT 'preferences'::text AS kind, 'active-capsules:account'::text AS id, $1::jsonb AS payload) d`, [items(packs)])).rows[0].ok;
  assert.deepEqual([await holds(8), await holds(9)], [true, false]);
});

test("INV-E7-D5: a broken invariant is found and fails the run", options, async () => {
  await database.query(`INSERT INTO evimed_geo.reconciliations (day, status) VALUES ('2026-12-10', 'ok'), ('2026-12-11', 'mismatch')`);
  // A row written before its constraint existed (the constraint taken off, the row written, the constraint put back NOT VALID).
  await database.query(`ALTER TABLE evimed_geo.ledger DROP CONSTRAINT geo_ledger_magnitude`);
  await database.query(`INSERT INTO evimed_geo.ledger (id, kind, amount_cny, created_at) VALUES ('gl_old', 'refund', -5, now())`);
  await database.query(`ALTER TABLE evimed_geo.ledger ADD CONSTRAINT geo_ledger_magnitude CHECK (kind = 'adjustment' OR amount_cny >= 0) NOT VALID`);
  const report = await reconcileInvariants(database);
  const found = report.results.filter((result) => result.status === "found").map((result) => result.id).sort();
  assert.deepEqual(found, ["geo_reconciliation_mismatch", "row_geo_ledger_magnitude"]);
  assert.equal(report.violations, 2);
  // The next migration tries the validation again, cannot (the old row), says so and leaves the constraint guarding new rows.
  const { validateConsistencyConstraints } = await import("../src/consistencyConstraints.mjs");
  const lines = [];
  const outcome = await validateConsistencyConstraints(database, "evimed_geo", { log: (line) => lines.push(line) });
  assert.deepEqual(outcome.pending, ["geo_ledger_magnitude"]);
  assert.match(lines[0], /^consistency: geo_ledger_magnitude_unvalidated 23514$/);
});
