/**
 * The central audit trail against a real PostgreSQL: the migration, idempotent
 * delivery, the append-only rule, filtering and keyset paging.
 * Runs only with OPEN_SCIENCE_TEST_POSTGRES_URL (see scripts/test/runServerTests.mjs).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import { SERVICE_AUDIT_SCHEMA, ServiceAuditLog } from "../src/serviceAudit.mjs";

const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (url) {
  const parsed = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const user = `audit_${randomUUID()}`;
const other = `audit_${randomUUID()}`;
/** @type {any} */
let database;
/** @type {ServiceAuditLog} */
let log;

before(async () => {
  if (!url) return;
  database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 4, databaseConnectionTimeoutMs: 2000 });
  log = new ServiceAuditLog({ database, retentionDays: 0 });
});
after(async () => {
  if (!database) return;
  await database.query(`DELETE FROM ${SERVICE_AUDIT_SCHEMA}.service_events WHERE actor_user_id = ANY($1::text[])`, [[user, other]]);
  await database.close();
});

const event = (overrides = {}) => ({
  id: randomUUID(),
  occurredAt: new Date().toISOString(),
  action: "peer-review.job.submit",
  outcome: "success",
  userId: user,
  resourceType: "job",
  resourceId: "job-1",
  statusCode: 202,
  ...overrides,
});

test("delivery is idempotent and rows cannot be rewritten", { skip: !url }, async () => {
  const first = event();
  assert.deepEqual(await log.ingest("peer-review", [first, event({ outcome: "denied", statusCode: 403 })]), { accepted: 2, duplicates: 0 });
  assert.deepEqual(await log.ingest("peer-review", [first]), { accepted: 0, duplicates: 1 });
  await assert.rejects(
    database.query(`UPDATE ${SERVICE_AUDIT_SCHEMA}.service_events SET outcome = 'failed' WHERE id = $1`, [first.id]),
    /append-only/,
  );
});

test("an event delivered by one service is never taken over by another", { skip: !url }, async () => {
  const shared = event();
  await log.ingest("peer-review", [shared]);
  assert.deepEqual(await log.ingest("drug-safety", [shared]), { accepted: 0, duplicates: 1 });
  const { rows } = await database.query(`SELECT service FROM ${SERVICE_AUDIT_SCHEMA}.service_events WHERE id = $1`, [shared.id]);
  assert.equal(rows[0].service, "peer-review");
});

test("filters and keyset pages walk the trail newest first without gaps", { skip: !url }, async () => {
  const base = Date.now() - 60_000;
  const batch = Array.from({ length: 7 }, (_, index) => event({ userId: other, occurredAt: new Date(base + index * 1000).toISOString() }));
  await log.ingest("drug-safety", batch);
  const seen = [];
  let cursor = null;
  do {
    const page = await log.list({ userId: other, service: "drug-safety", limit: 3, cursor });
    seen.push(...page.events.map((row) => row.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, batch.map((row) => row.id).reverse());
  const denied = await log.list({ userId: user, outcome: "denied", limit: 10 });
  assert.ok(denied.events.every((row) => row.outcome === "denied"));
  assert.ok(denied.events.length >= 1);
});
