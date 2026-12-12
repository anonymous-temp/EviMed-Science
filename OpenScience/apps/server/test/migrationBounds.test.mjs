// R7 (2026-12-11): every migration transaction raises the maintenance bounds before it takes its advisory lock.
//
// The pool's connections start with lock_timeout 60 s and statement_timeout 15 min (controlPlaneDatabase.mjs). A migration waits on
// its advisory lock for another process's migration and takes ACCESS EXCLUSIVE locks for its DDL; under the connection's own bound a
// long transaction holding one of its tables turned a start into 55P03. Only the control-plane and withdrawal migrations raised the
// bounds; the product, usage, GEO, VCR and knowledge-lease migrations (and every other) did not. A migration transaction is the one
// convention this codebase has for it: a transaction that takes a schema-version lock, `pg_advisory_xact_lock(hashtext('evimed-…-vN'))`.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { raiseMigrationBounds } from "../src/controlPlaneDatabase.mjs";
import { migrateGeo } from "../src/geoPersistence.mjs";
import { migrateKnowledgeTargetLeases } from "../src/knowledgeTargetLeases.mjs";
import { migrateNotifications } from "../src/notificationPersistence.mjs";
import { migrateProductStore } from "../src/productPersistence.mjs";
import { migrateUsageLedger } from "../src/usagePersistence.mjs";
import { migrateVcr } from "../src/vcrPersistence.mjs";

const srcDir = new URL("../src/", import.meta.url);
const MIGRATION_LOCK = /pg_advisory_xact_lock\(hashtext\('(evimed-[a-z0-9-]+-v\d+)'\)\)/g;
const RAISE = /raise(?:Migration|Maintenance)Bounds\(/g;
// A schema lock taken inside a transaction the module does not open, whose bounds are its owner's. Keyed by file and enclosing function.
const NOT_OPENED_HERE = new Map([
  ["evimedCreditsPersistence.mjs#prepareResearchBillingAccountDeletion",
    "the account deletion's own transaction brings an old billing schema up to date in passing; its bounds are the deletion's"],
]);

/** Every schema-version lock in the server's modules, with what stands just before it. */
async function migrationLocks() {
  const found = [];
  for (const name of (await readdir(srcDir)).filter((file) => file.endsWith(".mjs")).sort()) {
    const source = await readFile(new URL(name, srcDir), "utf8");
    for (const match of source.matchAll(MIGRATION_LOCK)) {
      const before = source.slice(0, match.index);
      const enclosing = [...before.matchAll(/function\s+(\w+)\s*\(/g)].at(-1)?.[1] ?? "";
      const raises = [...before.matchAll(RAISE)];
      const raisedAt = raises.at(-1)?.index ?? -1;
      found.push({ file: name, lock: match[1], enclosing, between: raisedAt < 0 ? null : before.slice(raisedAt) });
    }
  }
  return found;
}

test("R7 every migration transaction raises the maintenance bounds as the statement just before its schema lock (static scan)", async () => {
  const locks = await migrationLocks();
  assert.ok(locks.length >= 30, `the scan found ${locks.length} migration locks`);
  const files = new Set(locks.map((entry) => entry.file));
  for (const named of ["productPersistence.mjs", "usagePersistence.mjs", "geoPersistence.mjs", "vcrPersistence.mjs", "knowledgeTargetLeases.mjs",
    "notificationPersistence.mjs", "controlPlaneDatabase.mjs", "memoryIndexWithdrawals.mjs"]) {
    assert.ok(files.has(named), `the scan reached ${named}`);
  }
  let exempt = 0;
  for (const entry of locks) {
    const where = `${entry.file} (${entry.lock}, in ${entry.enclosing || "a callback"})`;
    if (NOT_OPENED_HERE.has(`${entry.file}#${entry.enclosing}`)) { exempt += 1; continue; }
    assert.ok(entry.between, `${where} takes its lock under the connection's bounds`);
    // The raise is the statement just before the lock: one `await` between them (the lock's own), and no transaction opened in between.
    assert.equal((entry.between.match(/\bawait\s/g) ?? []).length, 1, `${where}: the raise must be the statement just before the lock`);
    assert.ok(!/\.transaction\(/.test(entry.between) && entry.between.length < 300, `${where}: the raise belongs to another transaction`);
  }
  assert.equal(exempt, NOT_OPENED_HERE.size, "every exemption names a lock that still exists");
});

/** A database that records each transaction's statements, the maintenance bounds as `RAISE`, and answers every read with nothing. */
function boundedDatabase() {
  /** @type {string[][]} */ const transactions = [];
  return {
    transactions,
    /** @param {any} client */
    async raiseMaintenanceBounds(client) { client.log.push("RAISE"); },
    async query() { return { rows: [], rowCount: 0 }; },
    /** @param {(client: any) => Promise<any>} work */
    async transaction(work) {
      /** @type {string[]} */ const log = [];
      transactions.push(log);
      return work({ log, async query(/** @type {string} */ sql) { log.push(String(sql)); return { rows: [], rowCount: 0 }; } });
    },
  };
}

test("R7 the product, usage, GEO, VCR, knowledge-lease and inbox migrations open with the maintenance bounds, before their lock", async () => {
  for (const [lock, migrate] of /** @type {[string, (database: any) => Promise<unknown>][]} */ ([
    ["evimed-product-v1", migrateProductStore], ["evimed-usage-v1", migrateUsageLedger], ["evimed-geo-v1", migrateGeo],
    ["evimed-vcr-v1", migrateVcr], ["evimed-knowledge-target-leases-v1", migrateKnowledgeTargetLeases], ["evimed-inbox-v1", migrateNotifications],
  ])) {
    const database = boundedDatabase();
    await migrate(database);
    const migration = database.transactions.filter((log) => log.some((sql) => sql.includes(`hashtext('${lock}')`)));
    assert.equal(migration.length, 1, `${lock}: one migration transaction`);
    assert.equal(migration[0][0], "RAISE", `${lock}: the bounds are the transaction's first statement`);
    assert.match(migration[0][1], new RegExp(`pg_advisory_xact_lock\\(hashtext\\('${lock}'\\)\\)`), `${lock}: the lock follows at once`);
  }
});

test("R7 the helper raises through the database that handed out the client, and leaves a database without bounds as it is", async () => {
  const raised = [];
  const client = { query: async () => { throw new Error("the helper itself sends nothing"); } };
  await raiseMigrationBounds({ raiseMaintenanceBounds: async (/** @type {any} */ handed) => { raised.push(handed); } }, client);
  assert.deepEqual(raised, [client]);
  await raiseMigrationBounds({}, client);
  await raiseMigrationBounds(null, client);
  assert.equal(raised.length, 1);
});
