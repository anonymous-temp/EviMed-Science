/**
 * The central audit trail without a database: what an event may hold, how a
 * batch is written, and how a page is read. The SQL itself is proved against
 * PostgreSQL in serviceAudit.integration.test.mjs.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import {
  SERVICE_AUDIT_MAX_BATCH,
  ServiceAuditLog,
  decodeAuditCursor,
  encodeAuditCursor,
  normalizeServiceAuditEvent,
} from "../src/serviceAudit.mjs";

const NOW = Date.parse("2026-12-04T05:00:00Z");
const event = (overrides = {}) => ({
  id: randomUUID(),
  occurredAt: new Date(NOW - 1000).toISOString(),
  action: "peer-review.job.submit",
  outcome: "success",
  userId: "alice",
  ...overrides,
});

function fakeDatabase() {
  const calls = [];
  const database = {
    calls,
    seen: new Set(),
    async transaction(fn) { return fn({ query: async (sql) => { calls.push({ sql }); return { rowCount: 0, rows: [] }; } }); },
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO")) {
        const rows = JSON.parse(params[0]);
        let inserted = 0;
        for (const row of rows) if (!database.seen.has(row.id)) { database.seen.add(row.id); inserted += 1; }
        return { rowCount: inserted, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
  };
  return database;
}

test("the service is the caller's, never the event's", () => {
  const row = normalizeServiceAuditEvent("peer-review", event(), NOW);
  assert.equal(row.service, "peer-review");
  assert.equal(row.actor_kind, "user");
  assert.throws(() => normalizeServiceAuditEvent("peer-review", event({ service: "drug-safety" }), NOW), { code: "service_audit_event_invalid" });
});

test("every field is checked: shape, vocabulary, size and time", () => {
  const bad = [
    { id: "not-a-uuid" },
    { occurredAt: "yesterday" },
    { occurredAt: new Date(NOW + 10 * 60_000).toISOString() },
    { occurredAt: new Date(NOW - 31 * 24 * 3600_000).toISOString() },
    { action: "Submit" },
    { action: "single" },
    { outcome: "maybe" },
    { userId: "bad id with spaces" },
    { actorKind: "user", userId: null },
    { statusCode: 99 },
    { clientIp: "not-an-ip" },
    { resourceId: "x".repeat(201) },
    { userAgent: "line\nbreak" },
    { detail: [1, 2] },
    { detail: { blob: "x".repeat(5000) } },
  ];
  for (const fields of bad) {
    assert.throws(() => normalizeServiceAuditEvent("peer-review", event(fields), NOW), { code: "service_audit_event_invalid" }, JSON.stringify(fields).slice(0, 60));
  }
  const anonymous = normalizeServiceAuditEvent("peer-review", event({ userId: null, outcome: "denied", statusCode: 401, clientIp: "203.0.113.9" }), NOW);
  assert.equal(anonymous.actor_kind, "anonymous");
  assert.equal(anonymous.client_ip, "203.0.113.9");
});

test("a batch is all or nothing, and a retried event is written once", async () => {
  const database = fakeDatabase();
  const log = new ServiceAuditLog({ database, now: () => NOW });
  const first = event();
  assert.deepEqual(await log.ingest("peer-review", [first, event()]), { accepted: 2, duplicates: 0 });
  assert.deepEqual(await log.ingest("peer-review", [first]), { accepted: 0, duplicates: 1 });
  const inserts = database.calls.filter((call) => call.sql?.includes("INSERT INTO"));
  await assert.rejects(log.ingest("peer-review", [event(), event({ outcome: "nope" })]), { code: "service_audit_event_invalid" });
  assert.equal(database.calls.filter((call) => call.sql?.includes("INSERT INTO")).length, inserts.length, "nothing of a refused batch is written");
  await assert.rejects(log.ingest("peer-review", []), { code: "service_audit_batch_invalid" });
  await assert.rejects(log.ingest("peer-review", Array.from({ length: SERVICE_AUDIT_MAX_BATCH + 1 }, () => event())), { code: "service_audit_batch_invalid" });
});

test("without the product database the trail says so by name", async () => {
  const log = new ServiceAuditLog({ database: null });
  assert.equal(log.available, false);
  await assert.rejects(log.ingest("peer-review", [event()]), { code: "service_audit_unavailable" });
  await assert.rejects(log.list({}), { code: "service_audit_unavailable" });
  assert.equal(await log.record("control-plane", event()), false);
});

test("a page cursor round-trips and a forged one is refused", () => {
  const position = { at: "2026-12-04T04:59:59.000Z", id: randomUUID() };
  assert.deepEqual(decodeAuditCursor(encodeAuditCursor(position)), position);
  assert.throws(() => decodeAuditCursor("bm9wZQ"), { code: "service_audit_cursor_invalid" });
});

test("old rows are pruned at most once per interval, never when retention is 0", async () => {
  const database = fakeDatabase();
  let now = NOW;
  const log = new ServiceAuditLog({ database, retentionDays: 30, now: () => now });
  await log.ingest("peer-review", [event()]);
  await log.ingest("peer-review", [event()]);
  assert.equal(database.calls.filter((call) => call.sql?.startsWith("DELETE")).length, 1);
  now += 7 * 3600_000;
  await log.ingest("peer-review", [event({ occurredAt: new Date(now - 1000).toISOString() })]);
  assert.equal(database.calls.filter((call) => call.sql?.startsWith("DELETE")).length, 2);
  const keepAll = fakeDatabase();
  await new ServiceAuditLog({ database: keepAll, retentionDays: 0, now: () => NOW }).ingest("peer-review", [event()]);
  assert.equal(keepAll.calls.filter((call) => call.sql?.startsWith("DELETE")).length, 0);
});
