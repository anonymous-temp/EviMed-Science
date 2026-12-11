#!/usr/bin/env node
/**
 * The cross-table invariants no single write can make true by construction, checked against the control-plane database
 * (2026-12-11, E7 D(5); `packages/domain/src/consistency.json` names the data class each one holds).
 *
 *   node scripts/ops/reconcile-invariants.mjs [--json]
 *
 * Each check is one read-only query. A `violation` check that finds rows prints them (ids, counts and amounts only, never a person's
 * text) and makes the exit status 1; a `watch` check prints what it saw and never fails the run (its rows are a trend to read, not a
 * broken rule). A check whose tables this deployment does not have is `absent`, said as such — never a pass. Exit status: 0 nothing
 * violated, 1 a violation, 2 the database could not be read.
 *
 * Two of E7 D(5)'s ten need the run ledger (a file per project) or the engine, which this script does not read; each is checked here by
 * its database half and says so: "finished run ⇒ settlement" as usage-settled runs with no credits settlement, and "the knowledge
 * mirror equals the engine" as compile leases left behind by a dead holder. "The oldest running run" is the run ledger's gauge.
 */
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { CONSISTENCY_CONSTRAINTS } from "../../apps/server/src/consistencyConstraints.mjs";

/**
 * @typedef {{ id: string, holds: string, severity: "violation" | "watch", tables: string[], sql: string }} ReconciliationCheck
 */

/** @type {readonly ReconciliationCheck[]} */
export const RECONCILIATION_CHECKS = Object.freeze([
  { id: "wallet_equals_lots", severity: "violation", holds: "credits-wallet", tables: ["evimed_credits.simulated_wallets", "evimed_credits.simulated_lots"],
    sql: `SELECT w.payer, w.balance::text AS balance, coalesce(l.remaining, 0)::text AS lots
      FROM evimed_credits.simulated_wallets w
      LEFT JOIN (SELECT payer, sum(remaining) AS remaining FROM evimed_credits.simulated_lots GROUP BY payer) l USING (payer)
      WHERE w.balance <> coalesce(l.remaining, 0) ORDER BY w.payer LIMIT 50` },
  { id: "holds_within_wallet", severity: "violation", holds: "credits-wallet", tables: ["evimed_credits.simulated_holds", "evimed_credits.simulated_wallets"],
    sql: `SELECT h.payer, sum(h.amount)::text AS held, w.balance::text AS balance
      FROM evimed_credits.simulated_holds h JOIN evimed_credits.simulated_wallets w USING (payer)
      WHERE h.status = 'open' GROUP BY h.payer, w.balance HAVING sum(h.amount) > w.balance ORDER BY h.payer LIMIT 50` },
  { id: "usage_settled_run_has_settlement", severity: "watch", holds: "credits-settlement",
    tables: ["evimed_usage.model_requests", "evimed_credits.settlements"],
    sql: `SELECT r.run_id, r.user_id, count(*)::int AS requests, sum(r.actual_cost)::text AS cost_cny, max(r.settled_at) AS last_settled_at
      FROM evimed_usage.model_requests r
      WHERE r.run_id IS NOT NULL AND r.status = 'settled' AND r.actual_cost > 0
        AND r.settled_at < now() - interval '1 hour' AND r.settled_at > now() - interval '7 days'
        AND NOT EXISTS (SELECT 1 FROM evimed_credits.settlements s WHERE s.run_id = r.run_id)
      GROUP BY r.run_id, r.user_id ORDER BY max(r.settled_at) LIMIT 50` },
  { id: "vcr_running_mark_stale", severity: "watch", holds: "vcr-plans-seals", tables: ["evimed_vcr.schedule_marks"],
    sql: `SELECT study_id, key, run_id, updated_at FROM evimed_vcr.schedule_marks
      WHERE kind = 'run' AND state = 'running' AND updated_at < now() - interval '1 hour' ORDER BY updated_at LIMIT 50` },
  { id: "usage_unattributed", severity: "watch", holds: "usage-ledger", tables: ["evimed_usage.model_requests"],
    sql: `SELECT count(*)::int AS requests, min(created_at) AS oldest FROM evimed_usage.model_requests
      WHERE run_id IS NULL AND session_id IS NOT NULL AND purpose = 'kernel' AND created_at < now() - interval '1 day'
      HAVING count(*) > 0` },
  { id: "geo_reconciliation_mismatch", severity: "violation", holds: "geo-orders-budgets", tables: ["evimed_geo.reconciliations"],
    sql: `SELECT day::text AS day, status FROM evimed_geo.reconciliations
      WHERE day = (SELECT max(day) FROM evimed_geo.reconciliations) AND status = 'mismatch'` },
  { id: "geo_unknown_order_old", severity: "watch", holds: "geo-orders-budgets", tables: ["evimed_geo.orders"],
    sql: `SELECT id, geo_project_id, updated_at FROM evimed_geo.orders WHERE state = 'unknown' AND updated_at < now() - interval '1 day'
      ORDER BY updated_at LIMIT 50` },
  { id: "native_commit_stuck", severity: "violation", holds: "memory-overlay", tables: ["evimed_memory.native_commits"],
    sql: `SELECT state, count(*)::int AS commits, min(created_at) AS oldest FROM evimed_memory.native_commits
      WHERE state IN ('pending', 'failed') GROUP BY state HAVING min(created_at) < now() - interval '1 day'` },
  { id: "knowledge_lease_dead_holder", severity: "watch", holds: "knowledge-mirror", tables: ["evimed_product.knowledge_target_leases"],
    sql: `SELECT owner, kind, expires_at FROM evimed_product.knowledge_target_leases WHERE expires_at < now() - interval '1 hour'
      ORDER BY expires_at LIMIT 50` },
  { id: "credits_month_entries_vs_settlements", severity: "watch", holds: "credits-settlement",
    tables: ["evimed_credits.simulated_entries", "evimed_credits.settlements"],
    sql: `WITH e AS (SELECT date_trunc('month', created_at) AS month, sum(credits) AS credits FROM evimed_credits.simulated_entries
                       WHERE kind = 'deduct' GROUP BY 1),
               s AS (SELECT date_trunc('month', settled_at) AS month, sum(credits) AS credits FROM evimed_credits.settlements
                       WHERE status = 'settled' AND wallet = 'simulated' GROUP BY 1)
      SELECT coalesce(e.month, s.month)::date::text AS month, coalesce(e.credits, 0)::text AS entries, coalesce(s.credits, 0)::text AS settlements
      FROM e FULL JOIN s USING (month) WHERE abs(coalesce(e.credits, 0) - coalesce(s.credits, 0)) >= 1 ORDER BY 1 LIMIT 24` },
  // The row invariants the migrations add NOT VALID: the rows that break them before their validation (consistencyConstraints.mjs).
  ...CONSISTENCY_CONSTRAINTS.map((constraint) => ({
    // A watch-only invariant (`enforced: false`) is a measurement: its rows are printed, they do not fail the run.
    id: `row_${constraint.name}`, severity: /** @type {"violation" | "watch"} */ (constraint.enforced === false ? "watch" : "violation"), holds: `constraint:${constraint.name}`,
    tables: [`${constraint.schema}.${constraint.table}`],
    sql: `SELECT ctid::text AS row FROM ${constraint.schema}.${constraint.table} WHERE NOT (${constraint.check}) LIMIT 50`,
  })),
]);

/**
 * Run every check. Read-only.
 * @param {{ query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> }} database
 * @param {{ checks?: readonly ReconciliationCheck[] }} [options]
 * @returns {Promise<{ results: Array<{ id: string, severity: string, holds: string, status: "ok" | "found" | "absent", rows: any[] }>, violations: number }>}
 */
export async function reconcileInvariants(database, { checks = RECONCILIATION_CHECKS } = {}) {
  const results = [];
  let violations = 0;
  for (const check of checks) {
    const present = await database.query("SELECT bool_and(to_regclass(name) IS NOT NULL) AS present FROM unnest($1::text[]) AS name", [check.tables]);
    if (!present.rows[0]?.present) { results.push({ id: check.id, severity: check.severity, holds: check.holds, status: /** @type {const} */ ("absent"), rows: [] }); continue; }
    const { rows } = await database.query(check.sql);
    const status = rows.length ? /** @type {const} */ ("found") : /** @type {const} */ ("ok");
    if (status === "found" && check.severity === "violation") violations += 1;
    results.push({ id: check.id, severity: check.severity, holds: check.holds, status, rows });
  }
  return { results, violations };
}

/** @param {Awaited<ReturnType<typeof reconcileInvariants>>} report */
function renderText(report) {
  return report.results.map((result) => {
    const head = `${result.status === "found" ? (result.severity === "violation" ? "VIOLATION" : "watch") : result.status}\t${result.id}\t(${result.holds})`;
    return result.rows.length ? `${head}\n${result.rows.map((row) => `  ${JSON.stringify(row)}`).join("\n")}` : head;
  }).join("\n");
}

async function main() {
  const json = process.argv.includes("--json");
  const [{ loadConfig }, { createStore }] = await Promise.all([import("../../apps/server/src/config.mjs"), import("../../apps/server/src/store.mjs")]);
  const store = createStore(loadConfig());
  const database = "database" in store ? /** @type {any} */ (store).database : null;
  try {
    if (!database) { process.stderr.write("reconcile_invariants_failed: no control-plane database is configured\n"); process.exitCode = 2; return; }
    const report = await reconcileInvariants(database);
    process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : `${renderText(report)}\n`);
    if (report.violations) process.exitCode = 1;
  } finally {
    await store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`reconcile_invariants_failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
