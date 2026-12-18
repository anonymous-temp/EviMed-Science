/**
 * Row invariants of the strong data classes, held by the database (2026-12-11, E7 D(2); `packages/domain/src/consistency.json` names
 * which class each one holds).
 *
 * Each is added by its schema's own migration, NOT VALID (the brief lock of ADD CONSTRAINT, no scan of the existing rows), and then
 * validated in a transaction of its own, which blocks no read or write — the convention of `productPersistence.mjs`'s job-kind CHECK.
 * A validation that fails (an old row that breaks the rule, a lock not had in time) leaves the constraint guarding every new row, is
 * said once on stderr (`consistency: <name>_unvalidated <code>`) and is tried again by the next process; `scripts/ops/reconcile-
 * invariants.mjs` lists the rows. Every writer of these columns was read before the rule was written (E7 D(2)); a constraint that a
 * writer could break is not here (the report of lane L2b says which and why).
 *
 * `enforced: false` keeps an invariant watch-only: the reconciliation lists the rows that break it and nothing refuses a write
 * (principle 4: a new check is a measurement before it may block). Three are watch-only because the real-PostgreSQL suite
 * (PR #37, 2026-12-11) found writers the reading had missed — settled usage rows written without a settlement time, a reservation
 * row carrying one, settled GEO orders without an amount — so on a database they would have refused live writes.
 *
 * @module consistencyConstraints
 */

/** @typedef {{ schema: string, table: string, name: string, check: string, holds: string, enforced?: boolean }} ConsistencyConstraint */

/** @type {readonly ConsistencyConstraint[]} */
export const CONSISTENCY_CONSTRAINTS = Object.freeze([
  { schema: "evimed_usage", table: "model_requests", name: "usage_settled_has_cost",
    check: "status <> 'settled' OR (actual_cost IS NOT NULL AND settled_at IS NOT NULL)",
    holds: "a settled model request carries what it cost and when (usageLedger settleModel / recordSettled)", enforced: false },
  { schema: "evimed_usage", table: "model_requests", name: "usage_reserved_unsettled",
    check: "status <> 'reserved' OR settled_at IS NULL",
    holds: "a reservation still open has no settlement time", enforced: false },
  { schema: "evimed_geo", table: "orders", name: "geo_order_planned_unsent",
    check: "state <> 'planned' OR vendor_order_nid IS NULL",
    holds: "a planned order was never sent: it has no vendor order number" },
  { schema: "evimed_geo", table: "orders", name: "geo_order_settled_amount",
    check: "state <> 'settled' OR settled_cny IS NOT NULL",
    holds: "a settled order says what it cost", enforced: false },
  { schema: "evimed_geo", table: "ledger", name: "geo_ledger_magnitude",
    check: "kind = 'adjustment' OR amount_cny >= 0",
    holds: "ledger amounts are magnitudes, the kind carries the sign; only an adjustment may be negative" },
  { schema: "evimed_credits", table: "settlements", name: "settlement_arithmetic",
    check: "status <> 'settled' OR requested IS NULL OR credits = requested - absorbed",
    holds: "a settled exact-wallet row satisfies credits = requested - absorbed (E7-L7; whole-credit rows carry requested NULL)", enforced: false },
  { schema: "evimed_product", table: "documents", name: "capsule_activation_packs_at_most_eight",
    check: "kind <> 'preferences' OR id <> 'active-capsules:account' OR jsonb_array_length(jsonb_path_query_array(coalesce(payload->'items', '[]'::jsonb), '$[*] ? (@.mode != \"own\")')) <= 8",
    holds: "the account's capsules in force hold at most eight packs beside the own capsule (capsuleActivation.mjs, E7 C-21)" },
]);

/** The constraints of one schema that the database holds (watch-only invariants are the reconciliation's alone). @param {string} schema */
export const consistencyConstraintsOf = (schema) => CONSISTENCY_CONSTRAINTS.filter((constraint) => constraint.schema === schema && constraint.enforced !== false);

/**
 * Add each of a schema's constraints that is not there yet, NOT VALID. Runs inside the module's migration transaction.
 * @param {any} client @param {string} schema @returns {Promise<string[]>} the names added
 */
export async function addConsistencyConstraints(client, schema) {
  /** @type {string[]} */
  const added = [];
  for (const constraint of consistencyConstraintsOf(schema)) {
    const held = await client.query(`SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = $1 AND r.relname = $2 AND c.conname = $3`, [constraint.schema, constraint.table, constraint.name]);
    if (held.rows.length) continue;
    await client.query(`ALTER TABLE ${constraint.schema}.${constraint.table} ADD CONSTRAINT ${constraint.name} CHECK (${constraint.check}) NOT VALID`);
    added.push(constraint.name);
  }
  return added;
}

/**
 * Validate each of a schema's constraints still NOT VALID, one transaction each (VALIDATE takes SHARE UPDATE EXCLUSIVE: reads and writes
 * go on). Idempotent; a failure is said once and left for the next process.
 * @param {any} database `ControlPlaneDatabase` @param {string} schema @param {{ log?: (line: string) => void }} [options]
 * @returns {Promise<{ validated: string[], pending: string[] }>}
 */
export async function validateConsistencyConstraints(database, schema, { log = (line) => process.stderr.write(`${line}\n`) } = {}) {
  /** @type {string[]} */ const validated = [];
  /** @type {string[]} */ const pending = [];
  for (const constraint of consistencyConstraintsOf(schema)) {
    try {
      const done = await database.transaction(async (/** @type {any} */ client) => {
        const open = await client.query(`SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
          WHERE n.nspname = $1 AND r.relname = $2 AND c.conname = $3 AND NOT c.convalidated`, [constraint.schema, constraint.table, constraint.name]);
        if (!open.rows.length) return false;
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query(`ALTER TABLE ${constraint.schema}.${constraint.table} VALIDATE CONSTRAINT ${constraint.name}`);
        return true;
      });
      if (done) validated.push(constraint.name);
    } catch (error) {
      pending.push(constraint.name);
      log(`consistency: ${constraint.name}_unvalidated ${/** @type {any} */ (error)?.code ?? "unknown"}`);
    }
  }
  return { validated, pending };
}
