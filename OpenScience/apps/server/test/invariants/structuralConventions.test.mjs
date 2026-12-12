// Structural invariants the register held by convention (E7-S5, E7-S6, E7-L11), 2026-12-12. Each is answered by executing what the
// code holds — imported constants, the installed database constraint, the domain's tables — not by searching its text. Two of the
// three are witnesses or measurements, not passes: the register row says which.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { CLINICAL_CHECK_TIERS, clinicalCheckTier } from "../../../../packages/domain/src/clinicalEvidence.mjs";
import { states } from "../../../../packages/domain/src/states.mjs";
import { ACTIVE_CAPSULE_LIMIT as LIMIT_IN_ACTIVATION } from "../../src/capsuleActivation.mjs";
import { ACTIVE_CAPSULE_LIMIT as LIMIT_IN_SERVICE } from "../../src/capsuleService.mjs";
import { CONSISTENCY_CONSTRAINTS } from "../../src/consistencyConstraints.mjs";
import { ControlPlaneDatabase } from "../../src/controlPlaneDatabase.mjs";
import { NATIVE_COMMIT_STATES } from "../../src/nativeMemoryPersistence.mjs";
import { migrateProductStore } from "../../src/productPersistence.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) { const parsed = new URL(url); assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)); assert.match(parsed.pathname, /evimed_test/); }
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
/** @type {ControlPlaneDatabase} */
let database;
const users = /** @type {string[]} */ ([]);
before(async () => {
  if (!url) return;
  database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 2, databaseConnectionTimeoutMs: 5_000 });
  await database.migrate();
  await migrateProductStore(database);
});
after(async () => {
  if (!url) return;
  for (const id of users) await database.query("DELETE FROM evimed_control.users WHERE id=$1", [id]);
  await database.close();
});

test("E7-S5 the capsule cap is one value everywhere it is enforced: the module constant, its re-export, and the installed database CHECK accept exactly that many packs and refuse one more (real PostgreSQL)", options, async () => {
  assert.equal(LIMIT_IN_SERVICE, LIMIT_IN_ACTIVATION, "capsuleService re-exports the one constant");
  const constraint = CONSISTENCY_CONSTRAINTS.find((item) => item.name === "capsule_activation_packs_at_most_eight");
  assert.ok(constraint && constraint.enforced !== false, "the cap is enforced by the database");
  const installed = (await database.query(`SELECT pg_get_constraintdef(c.oid) AS definition, c.convalidated FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = 'evimed_product' AND r.relname = 'documents' AND c.conname = $1`, [constraint.name])).rows;
  assert.equal(installed.length, 1, "the constraint is on the table");
  const userId = `inv_s5_${randomUUID().slice(0, 8)}`;
  users.push(userId);
  await database.query("INSERT INTO evimed_control.users(id,name,auth_type) VALUES($1,'Invariant capsule cap','development')", [userId]);
  const write = (/** @type {number} */ packs) => database.query(
    `INSERT INTO evimed_product.documents(user_id,kind,id,payload) VALUES($1,'preferences','active-capsules:account',$2::jsonb)
     ON CONFLICT (user_id,kind,id) DO UPDATE SET payload=EXCLUDED.payload, revision=evimed_product.documents.revision+1`,
    [userId, JSON.stringify({ items: [{ capsuleId: "own", mode: "own" }, ...Array.from({ length: packs }, (_, index) => ({ capsuleId: `pack_${index}`, mode: "pack" }))] })]);
  await write(LIMIT_IN_ACTIVATION);
  await assert.rejects(write(LIMIT_IN_ACTIVATION + 1), { code: "23514" }, "the database accepts one pack more than the module allows");
  // What stays open (E7-S5 "written once"): the SQL carries its own literal and name, not the constant; this test is what keeps them equal.
  assert.match(constraint.check, new RegExp(`<= ${LIMIT_IN_ACTIVATION}$`));
});

test("E7-S6 counterexample (open C-16): status machines live outside states.mjs — the native commit states are written by SQL in the overlay and have no table in `states`", () => {
  const tables = Object.keys(states);
  assert.ok(tables.includes("run"), "the run phase table is there");
  // nativeCommitStates.test.mjs executes the overlay's four writers of these states; none of them goes through `transition`.
  const covered = tables.some((table) => NATIVE_COMMIT_STATES.every((state) => Object.hasOwn(/** @type {any} */ (states)[table], state)));
  assert.equal(covered, false, "a table for the native commit states now exists in states.mjs: re-check whether it is their single writer");
});

test("E7-L11 the withholding checks are counted from the tier table (measurement, not a proof of six): 12 blocking and 6 safety check names in clinical evidence; growth fails here", () => {
  const tiers = Object.entries(CLINICAL_CHECK_TIERS);
  const blocking = tiers.filter(([, tier]) => tier === "blocking").map(([check]) => check).sort();
  const safety = tiers.filter(([, tier]) => tier === "safety").map(([check]) => check).sort();
  // The table names the withholding tiers; a check it does not name is advice (the default), so this count is the whole budget.
  assert.equal(clinicalCheckTier("a-check-the-table-does-not-name"), "advisory");
  assert.equal(tiers.length, blocking.length + safety.length + tiers.filter(([, tier]) => tier === "advisory").length);
  assert.deepEqual([blocking.length, safety.length], [12, 6], `blocking: ${blocking.join(", ")}; safety: ${safety.join(", ")}`);
});
