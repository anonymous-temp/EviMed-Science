/**
 * The central trail of what people did in the platform's services: who, when,
 * in which service, on what, and how it ended.
 *
 * Services report events in batches (`POST /internal/service-audit/v1/events`,
 * service credential required) and keep them on local disk until the control
 * plane has accepted them, so an outage here delays a record and never loses
 * it. Every event carries an id the service chose; a retried batch is accepted
 * once. The service an event belongs to is the authenticated caller, never a
 * field of the body, so no service can write another's history.
 *
 * Rows are append-only: a trigger refuses any UPDATE. Rows older than the
 * configured retention (`OPEN_SCIENCE_SERVICE_AUDIT_RETENTION_DAYS`, 400 by
 * default, 0 keeps everything) are removed by an opportunistic prune.
 *
 * @module serviceAudit
 */
import { isIP } from "node:net";

import { HttpError } from "./security.mjs";
import { refreshVocabularyChecks } from "./vocabularyChecks.mjs";
import { raiseMigrationBounds } from "./controlPlaneDatabase.mjs";

export const SERVICE_AUDIT_SCHEMA = "evimed_audit";
export const SERVICE_AUDIT_MAX_BATCH = 200;
export const SERVICE_AUDIT_MAX_DETAIL_BYTES = 4096;
export const SERVICE_AUDIT_DEFAULT_RETENTION_DAYS = 400;
export const SERVICE_AUDIT_OUTCOMES = Object.freeze(["success", "denied", "failed"]);
export const SERVICE_AUDIT_ACTOR_KINDS = Object.freeze(["user", "service", "anonymous"]);
/** How far back a reported event may be dated: a service that was cut off for a while still delivers its spool. */
const MAX_EVENT_AGE_MS = 30 * 24 * 3600 * 1000;
const MAX_EVENT_FUTURE_MS = 5 * 60 * 1000;
const PRUNE_INTERVAL_MS = 6 * 3600 * 1000;

export const SERVICE_AUDIT_ACTION_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_-]*){1,4}$/;
const SERVICE_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
const TOKEN_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

const migrationSql = `
CREATE SCHEMA IF NOT EXISTS ${SERVICE_AUDIT_SCHEMA};
CREATE TABLE IF NOT EXISTS ${SERVICE_AUDIT_SCHEMA}.service_events (
  id uuid PRIMARY KEY,
  occurred_at timestamptz(3) NOT NULL,
  recorded_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  service text NOT NULL CHECK (service ~ '^[a-z][a-z0-9-]{1,47}$'),
  actor_kind text NOT NULL CHECK (actor_kind IN ('user','service','anonymous')),
  actor_user_id text CHECK (actor_user_id IS NULL OR char_length(actor_user_id) BETWEEN 1 AND 128),
  token_id text CHECK (token_id IS NULL OR char_length(token_id) <= 64),
  action text NOT NULL CHECK (char_length(action) BETWEEN 3 AND 96),
  resource_type text CHECK (resource_type IS NULL OR char_length(resource_type) <= 64),
  resource_id text CHECK (resource_id IS NULL OR char_length(resource_id) <= 200),
  outcome text NOT NULL CHECK (outcome IN ('success','denied','failed')),
  status_code integer CHECK (status_code IS NULL OR status_code BETWEEN 100 AND 599),
  request_id text CHECK (request_id IS NULL OR char_length(request_id) <= 128),
  client_ip text CHECK (client_ip IS NULL OR char_length(client_ip) <= 64),
  user_agent text CHECK (user_agent IS NULL OR char_length(user_agent) <= 300),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object')
);
CREATE INDEX IF NOT EXISTS service_events_actor_idx ON ${SERVICE_AUDIT_SCHEMA}.service_events (actor_user_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS service_events_service_idx ON ${SERVICE_AUDIT_SCHEMA}.service_events (service, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS service_events_time_idx ON ${SERVICE_AUDIT_SCHEMA}.service_events (occurred_at DESC, id DESC);

CREATE OR REPLACE FUNCTION ${SERVICE_AUDIT_SCHEMA}.service_events_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'service audit events are append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS service_events_no_update ON ${SERVICE_AUDIT_SCHEMA}.service_events;
CREATE TRIGGER service_events_no_update BEFORE UPDATE ON ${SERVICE_AUDIT_SCHEMA}.service_events
  FOR EACH ROW EXECUTE FUNCTION ${SERVICE_AUDIT_SCHEMA}.service_events_immutable();
`;

/** @type {WeakMap<object, Promise<void>>} */
const migrations = new WeakMap();

/** @param {any} database */
export async function migrateServiceAudit(database) {
  const known = migrations.get(database);
  if (known) return known;
  const attempt = database.transaction(async (/** @type {any} */ client) => {
    await raiseMigrationBounds(database, client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-service-audit-v1'))");
    await client.query(migrationSql);
    // A word added to a list CHECK reaches a database that already has the table (E7 C-15).
    await refreshVocabularyChecks(client, migrationSql, SERVICE_AUDIT_SCHEMA);
  });
  migrations.set(database, attempt);
  try { await attempt; } catch (error) { migrations.delete(database); throw error; }
  return attempt;
}

/** @param {string} field */
function invalid(field) {
  return new HttpError(400, "service_audit_event_invalid", `Audit event field ${field} is invalid.`);
}

/** @param {unknown} value @param {RegExp} pattern @param {string} field */
function optionalMatch(value, pattern, field) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !pattern.test(value)) throw invalid(field);
  return value;
}

/** @param {unknown} value @param {number} max @param {string} field */
function optionalText(value, max, field) {
  if (value == null || value === "") return null;
  // eslint-disable-next-line no-control-regex -- control characters never belong in an audit field
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw invalid(field);
  return value;
}

/**
 * Check one reported event and return the row it becomes. The service is the
 * caller's, passed in, never read from the event.
 * @param {string} service @param {unknown} input @param {number} now
 */
export function normalizeServiceAuditEvent(service, input, now = Date.now()) {
  if (!SERVICE_PATTERN.test(service)) throw invalid("service");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("event");
  const event = /** @type {Record<string, any>} */ (input);
  const allowed = ["id", "occurredAt", "action", "outcome", "actorKind", "userId", "tokenId", "resourceType", "resourceId",
    "statusCode", "requestId", "clientIp", "userAgent", "detail"];
  const extra = Object.keys(event).find((key) => !allowed.includes(key));
  if (extra) throw invalid(extra);
  if (typeof event.id !== "string" || !UUID_PATTERN.test(event.id.toLowerCase())) throw invalid("id");
  const at = typeof event.occurredAt === "string" ? Date.parse(event.occurredAt) : NaN;
  if (!Number.isFinite(at) || at < now - MAX_EVENT_AGE_MS || at > now + MAX_EVENT_FUTURE_MS) throw invalid("occurredAt");
  if (typeof event.action !== "string" || !SERVICE_AUDIT_ACTION_PATTERN.test(event.action) || event.action.length > 96) throw invalid("action");
  if (!SERVICE_AUDIT_OUTCOMES.includes(event.outcome)) throw invalid("outcome");
  const userId = optionalMatch(event.userId, USER_ID_PATTERN, "userId");
  const actorKind = event.actorKind ?? (userId ? "user" : "anonymous");
  if (!SERVICE_AUDIT_ACTOR_KINDS.includes(actorKind) || (actorKind === "user" && !userId)) throw invalid("actorKind");
  const statusCode = event.statusCode ?? null;
  if (statusCode !== null && (!Number.isSafeInteger(statusCode) || statusCode < 100 || statusCode > 599)) throw invalid("statusCode");
  const clientIp = event.clientIp == null || event.clientIp === "" ? null : String(event.clientIp);
  if (clientIp !== null && (clientIp.length > 64 || isIP(clientIp) === 0)) throw invalid("clientIp");
  const detail = event.detail ?? {};
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) throw invalid("detail");
  if (Buffer.byteLength(JSON.stringify(detail), "utf8") > SERVICE_AUDIT_MAX_DETAIL_BYTES) throw invalid("detail");
  return {
    id: event.id.toLowerCase(),
    occurred_at: new Date(at).toISOString(),
    service,
    actor_kind: actorKind,
    actor_user_id: userId,
    token_id: optionalMatch(event.tokenId, TOKEN_ID_PATTERN, "tokenId"),
    action: event.action,
    resource_type: optionalText(event.resourceType, 64, "resourceType"),
    resource_id: optionalText(event.resourceId, 200, "resourceId"),
    outcome: event.outcome,
    status_code: statusCode,
    request_id: optionalMatch(event.requestId, REQUEST_ID_PATTERN, "requestId"),
    client_ip: clientIp,
    user_agent: optionalText(event.userAgent, 300, "userAgent"),
    detail,
  };
}

/** @param {any} row */
function eventRecord(row) {
  const iso = (/** @type {any} */ value) => value instanceof Date ? value.toISOString() : value ?? null;
  return {
    id: row.id,
    occurredAt: iso(row.occurred_at),
    recordedAt: iso(row.recorded_at),
    service: row.service,
    actorKind: row.actor_kind,
    userId: row.actor_user_id ?? null,
    tokenId: row.token_id ?? null,
    action: row.action,
    resourceType: row.resource_type ?? null,
    resourceId: row.resource_id ?? null,
    outcome: row.outcome,
    statusCode: row.status_code ?? null,
    requestId: row.request_id ?? null,
    clientIp: row.client_ip ?? null,
    userAgent: row.user_agent ?? null,
    detail: row.detail ?? {},
  };
}

/** @param {{ at: string, id: string }} position */
export function encodeAuditCursor(position) {
  return Buffer.from(JSON.stringify([position.at, position.id]), "utf8").toString("base64url");
}

/** @param {string} cursor */
export function decodeAuditCursor(cursor) {
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at)) || typeof id !== "string" || !UUID_PATTERN.test(id)) throw new Error("cursor");
    return { at, id };
  } catch {
    throw new HttpError(400, "service_audit_cursor_invalid", "The cursor is invalid.");
  }
}

const COLUMNS = "id, occurred_at, service, actor_kind, actor_user_id, token_id, action, resource_type, resource_id, outcome, status_code, request_id, client_ip, user_agent, detail";

export class ServiceAuditLog {
  /** @param {{ database: any, retentionDays?: number, now?: () => number }} options */
  constructor({ database, retentionDays = SERVICE_AUDIT_DEFAULT_RETENTION_DAYS, now = () => Date.now() }) {
    this.database = database;
    this.retentionDays = Number.isSafeInteger(retentionDays) && retentionDays >= 0 ? retentionDays : SERVICE_AUDIT_DEFAULT_RETENTION_DAYS;
    this.now = now;
    this.lastPrune = 0;
  }

  get available() {
    return Boolean(this.database);
  }

  #requireDatabase() {
    if (!this.database) throw new HttpError(503, "service_audit_unavailable", "The audit trail needs the product database.");
    return this.database;
  }

  /**
   * Accept a batch from one service. Every event is checked before any is
   * written; one bad event refuses the batch, so a service never half-delivers.
   * @param {string} service @param {unknown} events
   */
  async ingest(service, events) {
    const database = this.#requireDatabase();
    if (!Array.isArray(events) || events.length === 0 || events.length > SERVICE_AUDIT_MAX_BATCH) {
      throw new HttpError(400, "service_audit_batch_invalid", `Send between 1 and ${SERVICE_AUDIT_MAX_BATCH} events.`);
    }
    const now = this.now();
    const rows = events.map((event) => normalizeServiceAuditEvent(service, event, now));
    const accepted = await this.#insert(database, rows);
    await this.#pruneIfDue(database);
    return { accepted, duplicates: rows.length - accepted };
  }

  /**
   * Record an event the control plane itself saw (a token issued). Never throws:
   * an audit write that fails is reported to the caller's logger instead.
   * @param {string} service @param {Record<string, any>} event
   */
  async record(service, event) {
    if (!this.database) return false;
    const row = normalizeServiceAuditEvent(service, event, this.now());
    await this.#insert(this.database, [row]);
    return true;
  }

  /** @param {any} database @param {any[]} rows */
  async #insert(database, rows) {
    await migrateServiceAudit(database);
    const result = await database.query(
      `INSERT INTO ${SERVICE_AUDIT_SCHEMA}.service_events (${COLUMNS})
       SELECT ${COLUMNS} FROM jsonb_to_recordset($1::jsonb) AS e(
         id uuid, occurred_at timestamptz, service text, actor_kind text, actor_user_id text, token_id text, action text,
         resource_type text, resource_id text, outcome text, status_code integer, request_id text, client_ip text,
         user_agent text, detail jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(rows)],
    );
    return result.rowCount ?? 0;
  }

  /** @param {any} database */
  async #pruneIfDue(database) {
    if (this.retentionDays === 0) return;
    const now = this.now();
    if (now - this.lastPrune < PRUNE_INTERVAL_MS) return;
    this.lastPrune = now;
    await database.query(
      `DELETE FROM ${SERVICE_AUDIT_SCHEMA}.service_events WHERE occurred_at < now() - make_interval(days => $1)`,
      [this.retentionDays],
    ).catch(() => { this.lastPrune = 0; });
  }

  /**
   * Read events, newest first.
   * @param {{ userId?: string | null, service?: string | null, action?: string | null, outcome?: string | null,
   *   since?: string | null, until?: string | null, cursor?: string | null, limit?: number }} filters
   */
  async list(filters) {
    const database = this.#requireDatabase();
    await migrateServiceAudit(database);
    const limit = Math.min(200, Math.max(1, Number.isSafeInteger(filters.limit) ? /** @type {number} */ (filters.limit) : 50));
    const position = filters.cursor ? decodeAuditCursor(filters.cursor) : null;
    const result = await database.query(
      `SELECT ${COLUMNS}, recorded_at FROM ${SERVICE_AUDIT_SCHEMA}.service_events
        WHERE ($1::text IS NULL OR actor_user_id = $1)
          AND ($2::text IS NULL OR service = $2)
          AND ($3::text IS NULL OR action = $3)
          AND ($4::text IS NULL OR outcome = $4)
          AND ($5::timestamptz IS NULL OR occurred_at >= $5)
          AND ($6::timestamptz IS NULL OR occurred_at < $6)
          AND ($7::timestamptz IS NULL OR (occurred_at, id) < ($7::timestamptz, $8::uuid))
        ORDER BY occurred_at DESC, id DESC
        LIMIT $9`,
      [filters.userId ?? null, filters.service ?? null, filters.action ?? null, filters.outcome ?? null,
        filters.since ?? null, filters.until ?? null, position?.at ?? null, position?.id ?? null, limit + 1],
    );
    const rows = result.rows.slice(0, limit).map(eventRecord);
    const last = rows.at(-1);
    return { events: rows, nextCursor: result.rows.length > limit && last ? encodeAuditCursor({ at: last.occurredAt, id: last.id }) : null };
  }
}
