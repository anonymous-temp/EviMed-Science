/**
 * The per-target lease a knowledge-page write-back and a Compile share (2026-12-11, E7 C-11, E2 consistency-3).
 *
 * Since OpenViking v0.5.3 the engine has no conditional write: `batch-write` forbids `expected_sha256` (packages/contracts/openviking
 * README), so a write-back is a download, a hash compare and a write in two requests. A Compile landing between them was overwritten
 * by text built on the older page, and the only thing keeping them apart was the page worker's habit of queueing a save while a round
 * runs. This makes it a rule held where both requests are made (`OpenVikingResources`):
 *
 * - a Compile takes a lease on its target (`to`) before it is submitted and keeps it until a read of its task finds it ended, it is
 *   cancelled, or the lease expires (`compileMs`, longer than the page worker's task timeout);
 * - a write-back takes a lease on its page for the download, the compare and the write, and gives it back after;
 * - either is refused (`knowledge_target_busy`, 409, retryable — the save stays queued, the round asks again) while the other holds a
 *   lease that covers it: a compile lease covers every page under its target, a write lease covers its page.
 *
 * A compile is re-submitted under the same idempotency key after a restart (`compileIdempotencyKey`); that key is its lease's token
 * (`reentry`), so the same compile takes its own lease again instead of finding its target busy for an hour.
 *
 * No database lock is held across a network call: a lease is a row (or a map entry) with an expiry, taken and given back in short
 * statements. A holder that died is taken over once its lease has expired, and counted (`expired_taken`).
 *
 * Two implementations of one port: `createTargetLeases()` in this process (the default, enough for one control plane and lost on
 * restart — the next compile poll re-takes it), and `createPgTargetLeases(database)` over `evimed_product.knowledge_target_leases`,
 * which survives a restart and excludes a second process.
 *
 * @module knowledgeTargetLeases
 */
import { randomUUID } from "node:crypto";

import { recordKnowledgeWritebackLease } from "./consistencyMetrics.mjs";
import { refreshVocabularyChecks } from "./vocabularyChecks.mjs";
import { raiseMigrationBounds } from "./controlPlaneDatabase.mjs";

/** How long a write-back holds its page: the download, the compare and a write that waits for the engine's processing. */
export const WRITE_LEASE_MS = 5 * 60_000;
/** How long a compile holds its target when nothing reads its task: twice the page worker's default task timeout (30 min). */
export const COMPILE_LEASE_MS = 60 * 60_000;

/** @typedef {"compile" | "write"} LeaseKind */
/** @typedef {{ owner: string, target: string, kind: LeaseKind, token: string, expiresAt: number }} Lease */
/**
 * @typedef {{
 *   acquire: (owner: string, target: string, kind: LeaseKind, ttlMs: number, reentry?: string | null) => Promise<string | null>,
 *   release: (owner: string, target: string, token: string) => Promise<void>,
 * }} TargetLeases
 */

/** Whether a lease on `held` of kind `heldKind` stands in the way of one on `wanted` of kind `wantedKind`. @param {string} held @param {LeaseKind} heldKind @param {string} wanted @param {LeaseKind} wantedKind */
export function leasesConflict(held, heldKind, wanted, wantedKind) {
  if (held === wanted) return true;
  // A compile covers every page under its target; two compiles of nested targets cover each other's pages too.
  if (heldKind === "compile" && wanted.startsWith(`${held}/`)) return true;
  if (wantedKind === "compile" && held.startsWith(`${wanted}/`)) return true;
  return false;
}

/** The lease port in this process. @param {{ now?: () => number }} [options] @returns {TargetLeases & { held: () => Lease[] }} */
export function createTargetLeases({ now = () => Date.now() } = {}) {
  /** @type {Map<string, Lease>} */
  const leases = new Map();
  const key = (/** @type {string} */ owner, /** @type {string} */ target) => `${owner}\u0000${target}`;
  return {
    async acquire(owner, target, kind, ttlMs, reentry = null) {
      const at = now();
      for (const [name, lease] of leases) {
        if (lease.owner !== owner || !leasesConflict(lease.target, lease.kind, target, kind)) continue;
        if (reentry && lease.token === reentry && lease.target === target && lease.kind === kind) continue;
        if (lease.expiresAt > at) { recordKnowledgeWritebackLease("busy"); return null; }
        leases.delete(name);
        recordKnowledgeWritebackLease("expired_taken");
      }
      const token = reentry || randomUUID();
      leases.set(key(owner, target), { owner, target, kind, token, expiresAt: at + Math.max(1, ttlMs) });
      recordKnowledgeWritebackLease("acquired");
      return token;
    },
    async release(owner, target, token) {
      const lease = leases.get(key(owner, target));
      if (lease?.token !== token) return;
      leases.delete(key(owner, target));
      recordKnowledgeWritebackLease("released");
    },
    held: () => [...leases.values()],
  };
}

const LEASE_SQL = `
CREATE SCHEMA IF NOT EXISTS evimed_product;
CREATE TABLE IF NOT EXISTS evimed_product.knowledge_target_leases (
  owner text NOT NULL,
  target text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('compile', 'write')),
  token text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, target)
);
`;

/** @type {WeakMap<object, Promise<void>>} */
const migrations = new WeakMap();

/** Create the lease table: idempotent, once per database object per process. @param {any} database */
export async function migrateKnowledgeTargetLeases(database) {
  if (migrations.has(database)) return migrations.get(database);
  const attempt = database.transaction(async (/** @type {any} */ client) => {
    await raiseMigrationBounds(database, client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-knowledge-target-leases-v1'))");
    await client.query(LEASE_SQL);
    await refreshVocabularyChecks(client, LEASE_SQL, "evimed_product");
  });
  migrations.set(database, attempt);
  try { await attempt; } catch (error) { migrations.delete(database); throw error; }
}

/**
 * The lease port over PostgreSQL: one short transaction per acquire under an advisory lock of the owner, so two processes deciding
 * one owner's targets see each other; nothing is held while the engine is called.
 * @param {any} database `ControlPlaneDatabase` (its `transaction`) @returns {TargetLeases}
 */
export function createPgTargetLeases(database) {
  return {
    async acquire(owner, target, kind, ttlMs, reentry = null) {
      await migrateKnowledgeTargetLeases(database);
      return database.transaction(async (/** @type {any} */ client) => {
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-knowledge-target:' || $1))", [owner]);
        const held = await client.query(`SELECT target, kind, token, expires_at > now() AS live FROM evimed_product.knowledge_target_leases
          WHERE owner = $1 AND (target = $2 OR starts_with($2, target || '/') OR starts_with(target, $2 || '/'))`, [owner, target]);
        for (const row of held.rows) {
          if (!leasesConflict(row.target, row.kind, target, kind)) continue;
          if (reentry && row.token === reentry && row.target === target && row.kind === kind) continue;
          if (row.live) { recordKnowledgeWritebackLease("busy"); return null; }
          await client.query("DELETE FROM evimed_product.knowledge_target_leases WHERE owner = $1 AND target = $2", [owner, row.target]);
          recordKnowledgeWritebackLease("expired_taken");
        }
        const token = reentry || randomUUID();
        await client.query(`INSERT INTO evimed_product.knowledge_target_leases (owner, target, kind, token, expires_at)
          VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5::double precision / 1000))
          ON CONFLICT (owner, target) DO UPDATE SET kind = EXCLUDED.kind, token = EXCLUDED.token, expires_at = EXCLUDED.expires_at, created_at = now()`,
        [owner, target, kind, token, Math.max(1, ttlMs)]);
        recordKnowledgeWritebackLease("acquired");
        return token;
      });
    },
    async release(owner, target, token) {
      await migrateKnowledgeTargetLeases(database);
      const result = await database.query("DELETE FROM evimed_product.knowledge_target_leases WHERE owner = $1 AND target = $2 AND token = $3", [owner, target, token]);
      if (result.rowCount) recordKnowledgeWritebackLease("released");
    },
  };
}
