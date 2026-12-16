// Restart the control plane against an older list vocabulary, using a separate pool.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ControlPlaneDatabase } from "../../src/controlPlaneDatabase.mjs";
import { createGeoTestDatabase } from "../helpers/geoTestDatabase.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
const options = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };
/** @type {Awaited<ReturnType<typeof createGeoTestDatabase>> | null} */
let isolated = null;

before(async () => {
  if (!url) return;
  isolated = await createGeoTestDatabase(url, "invctl");
});
after(async () => { if (isolated) await isolated.drop(); });

/** Single-column CHECKs of evimed_control that list at least two words (the query vocabularyUpgradeClass uses). @param {any} db */
async function listChecks(db) {
  const { rows } = await db.query(
    `SELECT r.relname AS table_name, c.conname AS name, a.attname AS column_name, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
       JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum = c.conkey[1]
      WHERE n.nspname = 'evimed_control' AND c.contype = 'c' AND array_length(c.conkey, 1) = 1 ORDER BY r.relname, c.conname`);
  return rows.map((/** @type {any} */ row) => ({ ...row, words: [...new Set([...String(row.definition).matchAll(/'([^']*)'::text/g)].map((match) => match[1]))] }))
    .filter((/** @type {any} */ row) => /= ANY \(ARRAY\[/.test(row.definition) && row.words.length >= 2);
}

test("E7-S4 a restarted control plane restores every narrowed list including research session mode", options, async () => {
  const first = new ControlPlaneDatabase({ databaseUrl: /** @type {any} */ (isolated).url, databasePoolMax: 2, databaseConnectionTimeoutMs: 5_000 });
  const checks = await (async () => { await first.migrate(); return listChecks(first); })();
  try {
    assert.ok(checks.length >= 1, "evimed_control holds no list CHECK: the property would be vacuous");
    for (const check of checks) {
      await first.query(`ALTER TABLE evimed_control.${check.table_name} DROP CONSTRAINT "${check.name}";
        ALTER TABLE evimed_control.${check.table_name} ADD CONSTRAINT "${check.name}"
          CHECK (${check.column_name} IN (${check.words.slice(1).map((/** @type {string} */ word) => `'${word}'`).join(",")})) NOT VALID`);
    }
  } finally { await first.close(); }
  // A new process: its own pool, its own migration memo.
  const second = new ControlPlaneDatabase({ databaseUrl: /** @type {any} */ (isolated).url, databasePoolMax: 2, databaseConnectionTimeoutMs: 5_000 });
  try {
    await second.migrate();
    const held = new Map((await listChecks(second)).map((/** @type {any} */ row) => [`${row.table_name}.${row.name}`, row.definition]));
    const restored = checks.filter((/** @type {any} */ check) => held.get(`${check.table_name}.${check.name}`) === check.definition);
    const narrowed = checks.filter((/** @type {any} */ check) => held.get(`${check.table_name}.${check.name}`) !== check.definition)
      .map((/** @type {any} */ check) => `${check.table_name}.${check.column_name}`);
    // The witness: when the control plane's migration refreshes its lists, this fails — promote E7-S4 and delete it.
    process.stdout.write(`# E7-S4 evimed_control list CHECKs: restored ${restored.map((check) => `${check.table_name}.${check.column_name}`).join(", ")}; left narrowed ${narrowed.join(", ")}\n`);
    assert.ok(checks.some((/** @type {any} */ row) => row.table_name === "research_sessions" && row.column_name === "mode"));
    assert.deepEqual(narrowed, []);
    assert.ok(restored.length >= 1, "control: the comparison can see a restored constraint");
  } finally { await second.close(); }
});
