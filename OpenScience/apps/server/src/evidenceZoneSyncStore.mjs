/**
 * Global synchronization mapping store between PostgreSQL topic zones (`evimed_frontier.evidence_zones`)
 * and legacy MySQL evidence topics (`evidence_topic`).
 *
 * Only public zones participate in this table; private user drafts remain exclusively in PostgreSQL.
 * Active mappings hold a unique `canonical_key` so neither side can concurrently register duplicate public zones.
 *
 * @module evidenceZoneSyncStore
 */

import {
  EVIDENCE_ZONE_SYNC_ACTIVE_STATES,
  EVIDENCE_ZONE_SYNC_ORIGINS,
  EVIDENCE_ZONE_SYNC_STATES,
} from "./evidenceZonePersistence.mjs";

const SYNC_LOCK_KEY = "evimed-evidence-zone-sync-v1";
const POSITIVE_INT_ID = /^[1-9]\d{0,19}$/;
const MAX_CANONICAL_LEN = 200;
const MAX_TITLE_LEN = 512;
const MAX_ERROR_LEN = 1000;
const VALID_ORIGINS = new Set(/** @type {readonly string[]} */ (EVIDENCE_ZONE_SYNC_ORIGINS));
const VALID_STATES = new Set(/** @type {readonly string[]} */ (EVIDENCE_ZONE_SYNC_STATES));

/**
 * @typedef {{
 *   id: string,
 *   pgZoneId: string | null,
 *   mysqlTopicId: string | null,
 *   canonicalKey: string,
 *   pgTitle: string,
 *   mysqlTitle: string,
 *   logoUrl: string,
 *   origin: "pg_planner" | "pg_user" | "mysql_legacy",
 *   syncState: "synced" | "pending_mysql" | "pending_pg" | "publishing_mysql" | "disabled" | "conflict",
 *   retryCount: number,
 *   lastError: string | null,
 *   syncedAt: string | null,
 *   createdAt: string | null,
 *   updatedAt: string | null,
 * }} EvidenceZoneSyncRecord
 */

/**
 * Deterministic cross-system canonical key for title deduplication (NFKC, lowercase, letters & digits only).
 * Matches `fold()` in `evidenceZonePlanner.mjs` so planner dedup and cross-DB dedup never disagree.
 * @param {unknown} title
 * @returns {string}
 */
export function canonicalZoneKey(title) {
  if (typeof title !== "string") return "";
  return title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, MAX_CANONICAL_LEN);
}

/**
 * Validate a legacy MySQL `evidence_topic.id` as a positive decimal string.
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeMysqlTopicId(value) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return String(value);
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return POSITIVE_INT_ID.test(trimmed) ? trimmed : null;
}

/** @param {unknown} value @param {number} [max] */
function cleanText(value, max = MAX_TITLE_LEN) {
  return typeof value === "string" ? value.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** @param {unknown} value */
function iso(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : null;
}

/** @param {any} row @returns {EvidenceZoneSyncRecord | null} */
function toRecord(row) {
  if (!row || typeof row !== "object") return null;
  return {
    id: String(row.id),
    pgZoneId: row.pg_zone_id == null ? null : String(row.pg_zone_id),
    mysqlTopicId: row.mysql_topic_id == null ? null : String(row.mysql_topic_id),
    canonicalKey: String(row.canonical_key ?? ""),
    pgTitle: String(row.pg_title ?? ""),
    mysqlTitle: String(row.mysql_title ?? ""),
    logoUrl: String(row.logo_url ?? ""),
    origin: row.origin,
    syncState: row.sync_state,
    retryCount: Number(row.retry_count ?? 0),
    lastError: row.last_error == null ? null : String(row.last_error),
    syncedAt: iso(row.synced_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/**
 * @param {{ database: any, now?: () => Date }} options
 */
export function createEvidenceZoneSyncStore({ database, now = () => new Date() }) {
  const activeStates = [...EVIDENCE_ZONE_SYNC_ACTIVE_STATES];

  /** @param {string} pgZoneId @returns {Promise<EvidenceZoneSyncRecord | null>} */
  async function findByPgZoneId(pgZoneId) {
    if (typeof pgZoneId !== "string" || !pgZoneId.trim()) return null;
    const rows = (await database.query(
      "SELECT * FROM evimed_frontier.evidence_zone_sync_map WHERE pg_zone_id = $1 LIMIT 1",
      [pgZoneId.trim()],
    )).rows ?? [];
    return toRecord(rows[0]);
  }

  /**
   * Fast lookup for the MySQL card adapter: returns the bound `mysql_topic_id` only when the mapping is `synced`.
   * @param {string} pgZoneId
   * @returns {Promise<string | null>}
   */
  async function findSyncedMysqlTopicId(pgZoneId) {
    if (typeof pgZoneId !== "string" || !pgZoneId.trim()) return null;
    const rows = (await database.query(
      `SELECT mysql_topic_id::text AS mysql_topic_id
         FROM evimed_frontier.evidence_zone_sync_map
        WHERE pg_zone_id = $1 AND sync_state = 'synced' AND mysql_topic_id IS NOT NULL
        LIMIT 1`,
      [pgZoneId.trim()],
    )).rows ?? [];
    return normalizeMysqlTopicId(rows[0]?.mysql_topic_id ?? null);
  }

  /** @param {string | number} mysqlTopicId @returns {Promise<EvidenceZoneSyncRecord | null>} */
  async function findByMysqlTopicId(mysqlTopicId) {
    const normalized = normalizeMysqlTopicId(mysqlTopicId);
    if (!normalized) return null;
    const rows = (await database.query(
      "SELECT * FROM evimed_frontier.evidence_zone_sync_map WHERE mysql_topic_id = $1::bigint LIMIT 1",
      [normalized],
    )).rows ?? [];
    return toRecord(rows[0]);
  }

  /** @param {string} titleOrKey @returns {Promise<EvidenceZoneSyncRecord | null>} */
  async function findActiveByCanonicalKey(titleOrKey) {
    const key = canonicalZoneKey(titleOrKey);
    if (!key) return null;
    const rows = (await database.query(
      `SELECT * FROM evimed_frontier.evidence_zone_sync_map
        WHERE canonical_key = $1 AND sync_state = ANY($2::text[])
        LIMIT 1`,
      [key, activeStates],
    )).rows ?? [];
    return toRecord(rows[0]);
  }

  /**
   * @param {{ states?: readonly string[] }} [options]
   * @returns {Promise<EvidenceZoneSyncRecord[]>}
   */
  async function listActiveMappings({ states = activeStates } = {}) {
    const filtered = [...states].filter((state) => VALID_STATES.has(state));
    if (!filtered.length) return [];
    const rows = (await database.query(
      `SELECT * FROM evimed_frontier.evidence_zone_sync_map
        WHERE sync_state = ANY($1::text[])
        ORDER BY id ASC`,
      [filtered],
    )).rows ?? [];
    return /** @type {EvidenceZoneSyncRecord[]} */ (rows.map(toRecord).filter(Boolean));
  }

  /**
   * Idempotently bind a PG zone and a legacy MySQL topic as `synced`.
   * Serialized under a PG transaction advisory lock so concurrent syncs never split or duplicate a pair.
   *
   * @param {{
   *   pgZoneId: string,
   *   mysqlTopicId: string | number,
   *   pgTitle: string,
   *   mysqlTitle?: string,
   *   origin: "pg_planner" | "pg_user" | "mysql_legacy",
   * }} input
   * @returns {Promise<{ status: "synced" | "conflict", record: EvidenceZoneSyncRecord | null, reason?: string }>}
   */
  async function upsertSyncedPair({ pgZoneId, mysqlTopicId, pgTitle, mysqlTitle = "", origin }) {
    const cleanPgZoneId = typeof pgZoneId === "string" ? pgZoneId.trim() : "";
    const cleanMysqlId = normalizeMysqlTopicId(mysqlTopicId);
    const cleanPgTitle = cleanText(pgTitle);
    const cleanMysqlTitle = cleanText(mysqlTitle || pgTitle);
    const key = canonicalZoneKey(cleanPgTitle || cleanMysqlTitle);
    if (!cleanPgZoneId || !cleanMysqlId || !key || !VALID_ORIGINS.has(origin)) {
      throw new Error("Invalid evidence zone sync pair input.");
    }
    const stamp = now().toISOString();
    return database.transaction(async (/** @type {any} */ client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [SYNC_LOCK_KEY]);
      const byPg = toRecord((await client.query(
        "SELECT * FROM evimed_frontier.evidence_zone_sync_map WHERE pg_zone_id = $1 LIMIT 1",
        [cleanPgZoneId],
      )).rows?.[0]);
      const byMysql = toRecord((await client.query(
        "SELECT * FROM evimed_frontier.evidence_zone_sync_map WHERE mysql_topic_id = $1::bigint LIMIT 1",
        [cleanMysqlId],
      )).rows?.[0]);
      const byKey = toRecord((await client.query(
        `SELECT * FROM evimed_frontier.evidence_zone_sync_map
          WHERE canonical_key = $1 AND sync_state = ANY($2::text[]) LIMIT 1`,
        [key, activeStates],
      )).rows?.[0]);

      if (byPg && byPg.mysqlTopicId && byPg.mysqlTopicId !== cleanMysqlId) {
        return { status: "conflict", record: byPg, reason: "pg_zone_already_bound_to_other_mysql_topic" };
      }
      if (byMysql && byMysql.pgZoneId && byMysql.pgZoneId !== cleanPgZoneId) {
        return { status: "conflict", record: byMysql, reason: "mysql_topic_already_bound_to_other_pg_zone" };
      }
      if (byKey && byKey.id !== byPg?.id && byKey.id !== byMysql?.id) {
        return { status: "conflict", record: byKey, reason: "canonical_key_already_claimed" };
      }

      const target = byPg ?? byMysql;
      if (target) {
        const updated = (await client.query(
          `UPDATE evimed_frontier.evidence_zone_sync_map
              SET pg_zone_id = $2,
                  mysql_topic_id = $3::bigint,
                  canonical_key = $4,
                  pg_title = $5,
                  mysql_title = $6,
                  sync_state = 'synced',
                  last_error = NULL,
                  synced_at = $7::timestamptz,
                  updated_at = $7::timestamptz
            WHERE id = $1::bigint
            RETURNING *`,
          [target.id, cleanPgZoneId, cleanMysqlId, key, cleanPgTitle, cleanMysqlTitle, stamp],
        )).rows?.[0];
        return { status: "synced", record: toRecord(updated) };
      }

      const inserted = (await client.query(
        `INSERT INTO evimed_frontier.evidence_zone_sync_map
           (pg_zone_id, mysql_topic_id, canonical_key, pg_title, mysql_title, origin, sync_state, synced_at, created_at, updated_at)
         VALUES ($1, $2::bigint, $3, $4, $5, $6, 'synced', $7::timestamptz, $7::timestamptz, $7::timestamptz)
         RETURNING *`,
        [cleanPgZoneId, cleanMysqlId, key, cleanPgTitle, cleanMysqlTitle, origin, stamp],
      )).rows?.[0];
      return { status: "synced", record: toRecord(inserted) };
    });
  }

  /**
   * Enqueue a public PG zone for asynchronous legacy-API creation (`pending_mysql`).
   * Idempotent when the zone is already registered; reports conflict if another active zone owns the canonical key.
   *
   * @param {{ pgZoneId: string, pgTitle: string, origin: "pg_planner" | "pg_user" }} input
   * @returns {Promise<{ status: "queued" | "exists" | "conflict", record: EvidenceZoneSyncRecord | null }>}
   */
  async function enqueuePendingMysql({ pgZoneId, pgTitle, origin }) {
    const cleanPgZoneId = typeof pgZoneId === "string" ? pgZoneId.trim() : "";
    const cleanTitle = cleanText(pgTitle);
    const key = canonicalZoneKey(cleanTitle);
    if (!cleanPgZoneId || !key || !["pg_planner", "pg_user"].includes(origin)) {
      throw new Error("Invalid pending MySQL sync input.");
    }
    const stamp = now().toISOString();
    return database.transaction(async (/** @type {any} */ client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [SYNC_LOCK_KEY]);
      const existing = toRecord((await client.query(
        "SELECT * FROM evimed_frontier.evidence_zone_sync_map WHERE pg_zone_id = $1 LIMIT 1",
        [cleanPgZoneId],
      )).rows?.[0]);
      if (existing) {
        return { status: "exists", record: existing };
      }
      const claimed = toRecord((await client.query(
        `SELECT * FROM evimed_frontier.evidence_zone_sync_map
          WHERE canonical_key = $1 AND sync_state = ANY($2::text[]) LIMIT 1`,
        [key, activeStates],
      )).rows?.[0]);
      if (claimed) {
        return { status: "conflict", record: claimed };
      }
      const inserted = (await client.query(
        `INSERT INTO evimed_frontier.evidence_zone_sync_map
           (pg_zone_id, canonical_key, pg_title, origin, sync_state, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'pending_mysql', $5::timestamptz, $5::timestamptz)
         RETURNING *`,
        [cleanPgZoneId, key, cleanTitle, origin, stamp],
      )).rows?.[0];
      return { status: "queued", record: toRecord(inserted) };
    });
  }

  /**
   * Atomically claim up to `limit` `pending_mysql` rows and transition them to `publishing_mysql`.
   * Uses `FOR UPDATE SKIP LOCKED` so multiple control-plane replicas never issue duplicate Java `topic/create` calls.
   *
   * @param {{ limit?: number }} [options]
   * @returns {Promise<EvidenceZoneSyncRecord[]>}
   */
  async function claimPendingForMysql({ limit = 5 } = {}) {
    const bound = Math.max(1, Math.min(50, Math.trunc(Number(limit)) || 5));
    const stamp = now().toISOString();
    return database.transaction(async (/** @type {any} */ client) => {
      const rows = (await client.query(
        `WITH picked AS (
           SELECT id FROM evimed_frontier.evidence_zone_sync_map
            WHERE sync_state = 'pending_mysql' AND mysql_topic_id IS NULL
            ORDER BY updated_at ASC, id ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED
         )
         UPDATE evimed_frontier.evidence_zone_sync_map m
            SET sync_state = 'publishing_mysql', updated_at = $2::timestamptz
           FROM picked
          WHERE m.id = picked.id
          RETURNING m.*`,
        [bound, stamp],
      )).rows ?? [];
      return /** @type {EvidenceZoneSyncRecord[]} */ (rows.map(toRecord).filter(Boolean));
    });
  }

  /**
   * List rows stuck in `publishing_mysql` longer than `staleMs` so the worker can verify via read-only MySQL
   * before deciding whether to reconcile or escalate — never blindly replaying non-idempotent Java creation.
   *
   * @param {{ staleMs?: number, limit?: number }} [options]
   * @returns {Promise<EvidenceZoneSyncRecord[]>}
   */
  async function listStalePublishingMysql({ staleMs = 120_000, limit = 20 } = {}) {
    const bound = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 20));
    const cutoff = new Date(now().getTime() - Math.max(1_000, staleMs)).toISOString();
    const rows = (await database.query(
      `SELECT * FROM evimed_frontier.evidence_zone_sync_map
        WHERE sync_state = 'publishing_mysql' AND updated_at <= $1::timestamptz
        ORDER BY updated_at ASC, id ASC
        LIMIT $2`,
      [cutoff, bound],
    )).rows ?? [];
    return /** @type {EvidenceZoneSyncRecord[]} */ (rows.map(toRecord).filter(Boolean));
  }

  /**
   * Mark a claimed row as `synced` after Java `topic/create` returns a `topicId` (or reconciliation finds it in MySQL).
   *
   * @param {string | number} id
   * @param {{ mysqlTopicId: string | number, mysqlTitle?: string }} update
   * @returns {Promise<EvidenceZoneSyncRecord | null>}
   */
  async function markSynced(id, { mysqlTopicId, mysqlTitle = "" }) {
    const cleanId = normalizeMysqlTopicId(id);
    const cleanMysqlId = normalizeMysqlTopicId(mysqlTopicId);
    if (!cleanId || !cleanMysqlId) throw new Error("Invalid sync record or MySQL topic id.");
    const stamp = now().toISOString();
    const rows = (await database.query(
      `UPDATE evimed_frontier.evidence_zone_sync_map
          SET mysql_topic_id = $2::bigint,
              mysql_title = CASE WHEN $3 <> '' THEN $3 ELSE mysql_title END,
              sync_state = 'synced',
              last_error = NULL,
              synced_at = $4::timestamptz,
              updated_at = $4::timestamptz
        WHERE id = $1::bigint
        RETURNING *`,
      [cleanId, cleanMysqlId, cleanText(mysqlTitle), stamp],
    )).rows ?? [];
    return toRecord(rows[0]);
  }

  /**
   * Record a sync failure. Safe pre-write rejections can return to `pending_mysql` up to `maxRetries`;
   * uncertain outcomes or exhausted retries move to `conflict` to prevent duplicate upstream writes.
   *
   * @param {string | number} id
   * @param {string} errorMessage
   * @param {{ retryable?: boolean, maxRetries?: number }} [options]
   * @returns {Promise<EvidenceZoneSyncRecord | null>}
   */
  async function markFailed(id, errorMessage, { retryable = false, maxRetries = 5 } = {}) {
    const cleanId = normalizeMysqlTopicId(id);
    if (!cleanId) throw new Error("Invalid sync record id.");
    const stamp = now().toISOString();
    const rows = (await database.query(
      `UPDATE evimed_frontier.evidence_zone_sync_map
          SET retry_count = retry_count + 1,
              last_error = $2,
              sync_state = CASE WHEN $3::boolean AND retry_count + 1 < $4 THEN 'pending_mysql' ELSE 'conflict' END,
              updated_at = $5::timestamptz
        WHERE id = $1::bigint
        RETURNING *`,
      [cleanId, cleanText(errorMessage, MAX_ERROR_LEN) || "sync_failed", Boolean(retryable), Math.max(1, maxRetries), stamp],
    )).rows ?? [];
    return toRecord(rows[0]);
  }

  /**
   * Disable an active mapping when either side is deleted/archived/unpublished, releasing its active canonical key slot.
   *
   * @param {{ pgZoneId?: string | null, mysqlTopicId?: string | number | null, reason?: string }} input
   * @returns {Promise<EvidenceZoneSyncRecord | null>}
   */
  async function markDisabled({ pgZoneId = null, mysqlTopicId = null, reason = "" }) {
    const cleanPg = typeof pgZoneId === "string" ? pgZoneId.trim() : "";
    const cleanMysql = normalizeMysqlTopicId(mysqlTopicId);
    if (!cleanPg && !cleanMysql) return null;
    const stamp = now().toISOString();
    const rows = cleanPg
      ? (await database.query(
        `UPDATE evimed_frontier.evidence_zone_sync_map
            SET sync_state = 'disabled',
                last_error = CASE WHEN $2 <> '' THEN $2 ELSE last_error END,
                updated_at = $3::timestamptz
          WHERE pg_zone_id = $1
          RETURNING *`,
        [cleanPg, cleanText(reason, MAX_ERROR_LEN), stamp],
      )).rows ?? []
      : (await database.query(
        `UPDATE evimed_frontier.evidence_zone_sync_map
            SET sync_state = 'disabled',
                last_error = CASE WHEN $2 <> '' THEN $2 ELSE last_error END,
                updated_at = $3::timestamptz
          WHERE mysql_topic_id = $1::bigint
          RETURNING *`,
        [cleanMysql, cleanText(reason, MAX_ERROR_LEN), stamp],
      )).rows ?? [];
    return toRecord(rows[0]);
  }

  return {
    findByPgZoneId,
    findSyncedMysqlTopicId,
    findByMysqlTopicId,
    findActiveByCanonicalKey,
    listActiveMappings,
    upsertSyncedPair,
    enqueuePendingMysql,
    claimPendingForMysql,
    listStalePublishingMysql,
    markSynced,
    markFailed,
    markDisabled,
  };
}
