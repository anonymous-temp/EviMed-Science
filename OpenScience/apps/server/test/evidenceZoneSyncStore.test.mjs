import assert from "node:assert/strict";
import test from "node:test";
import { EVIDENCE_ZONE_SQL } from "../src/evidenceZonePersistence.mjs";
import { declaredVocabularyChecks } from "../src/vocabularyChecks.mjs";
import {
  canonicalZoneKey,
  createEvidenceZoneSyncStore,
  normalizeMysqlTopicId,
} from "../src/evidenceZoneSyncStore.mjs";

test("canonicalZoneKey normalizes punctuation, whitespace, width and case consistently", () => {
  assert.equal(canonicalZoneKey("GLP-1 与肥胖管理"), canonicalZoneKey("glp1与肥胖管理"));
  assert.equal(canonicalZoneKey("ＧＬＰ－１：肥胖管理（临床）"), "glp1肥胖管理临床");
  assert.equal(canonicalZoneKey("   "), "");
  assert.equal(canonicalZoneKey(null), "");
});

test("normalizeMysqlTopicId accepts only positive safe decimal identifiers", () => {
  assert.equal(normalizeMysqlTopicId(929), "929");
  assert.equal(normalizeMysqlTopicId(" 9007199254740997 "), "9007199254740997");
  for (const invalid of [0, -1, Number.MAX_SAFE_INTEGER + 2, "", "0", "-5", "1 OR 1=1", null]) {
    assert.equal(normalizeMysqlTopicId(invalid), null);
  }
});

test("evidence_zone_sync_map DDL declares vocabulary CHECKs recognized by refreshVocabularyChecks", () => {
  assert.match(EVIDENCE_ZONE_SQL, /CREATE TABLE IF NOT EXISTS evimed_frontier\.evidence_zone_sync_map/);
  assert.match(EVIDENCE_ZONE_SQL, /evidence_zone_sync_canonical_active_idx/);
  const checks = declaredVocabularyChecks(EVIDENCE_ZONE_SQL, "evimed_frontier");
  const originCheck = checks.find(item => item.table === "evidence_zone_sync_map" && item.column === "origin");
  const stateCheck = checks.find(item => item.table === "evidence_zone_sync_map" && item.column === "sync_state");
  assert.deepEqual(originCheck?.words, ["pg_planner", "pg_user", "mysql_legacy"]);
  assert.deepEqual(stateCheck?.words, ["synced", "pending_mysql", "pending_pg", "publishing_mysql", "disabled", "conflict"]);
});

function createInMemorySyncFixture() {
  let seq = 0;
  /** @type {any[]} */
  const rows = [];
  const activeStates = new Set(["synced", "pending_mysql", "pending_pg", "publishing_mysql"]);

  const client = {
    async query(sql, params = []) {
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (sql.includes("SELECT mysql_topic_id::text")) {
        const found = rows.find(r => r.pg_zone_id === params[0] && r.sync_state === "synced" && r.mysql_topic_id != null);
        return { rows: found ? [{ mysql_topic_id: String(found.mysql_topic_id) }] : [] };
      }
      if (sql.startsWith("SELECT") && sql.includes("WHERE pg_zone_id = $1")) {
        const found = rows.find(r => r.pg_zone_id === params[0]);
        return { rows: found ? [{ ...found }] : [] };
      }
      if (sql.startsWith("SELECT") && sql.includes("WHERE mysql_topic_id = $1::bigint")) {
        const found = rows.find(r => r.mysql_topic_id != null && String(r.mysql_topic_id) === String(params[0]));
        return { rows: found ? [{ ...found }] : [] };
      }
      if (sql.startsWith("SELECT") && sql.includes("WHERE canonical_key = $1 AND sync_state = ANY")) {
        const wanted = new Set(params[1]);
        const found = rows.find(r => r.canonical_key === params[0] && wanted.has(r.sync_state));
        return { rows: found ? [{ ...found }] : [] };
      }
      if (sql.startsWith("INSERT INTO evimed_frontier.evidence_zone_sync_map") && sql.includes("'synced'")) {
        const row = {
          id: ++seq, pg_zone_id: params[0], mysql_topic_id: params[1], canonical_key: params[2],
          pg_title: params[3], mysql_title: params[4], origin: params[5], sync_state: "synced",
          retry_count: 0, last_error: null, synced_at: params[6], created_at: params[6], updated_at: params[6],
        };
        rows.push(row);
        return { rows: [{ ...row }] };
      }
      if (sql.startsWith("INSERT INTO evimed_frontier.evidence_zone_sync_map") && sql.includes("'pending_mysql'")) {
        const row = {
          id: ++seq, pg_zone_id: params[0], mysql_topic_id: null, canonical_key: params[1],
          pg_title: params[2], mysql_title: "", origin: params[3], sync_state: "pending_mysql",
          retry_count: 0, last_error: null, synced_at: null, created_at: params[4], updated_at: params[4],
        };
        rows.push(row);
        return { rows: [{ ...row }] };
      }
      if (sql.includes("WITH picked AS")) {
        const picked = rows
          .filter(r => r.sync_state === "pending_mysql" && r.mysql_topic_id == null)
          .slice(0, params[0]);
        for (const row of picked) {
          row.sync_state = "publishing_mysql";
          row.updated_at = params[1];
        }
        return { rows: picked.map(r => ({ ...r })) };
      }
      if (sql.includes("WHERE sync_state = 'publishing_mysql' AND updated_at <=")) {
        const matched = rows
          .filter(r => r.sync_state === "publishing_mysql" && String(r.updated_at) <= String(params[0]))
          .slice(0, params[1]);
        return { rows: matched.map(r => ({ ...r })) };
      }
      if (sql.includes("SET sync_state = 'disabled'")) {
        const target = sql.includes("WHERE pg_zone_id = $1")
          ? rows.find(r => r.pg_zone_id === params[0])
          : rows.find(r => r.mysql_topic_id != null && String(r.mysql_topic_id) === String(params[0]));
        if (!target) return { rows: [] };
        target.sync_state = "disabled";
        if (params[1]) target.last_error = params[1];
        target.updated_at = params[2];
        return { rows: [{ ...target }] };
      }
      if (sql.includes("SET retry_count = retry_count + 1")) {
        const target = rows.find(r => String(r.id) === String(params[0]));
        if (!target) return { rows: [] };
        target.retry_count += 1;
        target.last_error = params[1];
        target.sync_state = params[2] && target.retry_count < params[3] ? "pending_mysql" : "conflict";
        target.updated_at = params[4];
        return { rows: [{ ...target }] };
      }
      if (sql.includes("SET mysql_topic_id = $2::bigint")) {
        const target = rows.find(r => String(r.id) === String(params[0]));
        if (!target) return { rows: [] };
        target.mysql_topic_id = params[1];
        if (params[2]) target.mysql_title = params[2];
        target.sync_state = "synced";
        target.last_error = null;
        target.synced_at = params[3];
        target.updated_at = params[3];
        return { rows: [{ ...target }] };
      }
      if (sql.includes("SET pg_zone_id = $2")) {
        const target = rows.find(r => String(r.id) === String(params[0]));
        if (!target) return { rows: [] };
        target.pg_zone_id = params[1];
        target.mysql_topic_id = params[2];
        target.canonical_key = params[3];
        target.pg_title = params[4];
        target.mysql_title = params[5];
        target.sync_state = "synced";
        target.last_error = null;
        target.synced_at = params[6];
        target.updated_at = params[6];
        return { rows: [{ ...target }] };
      }
      if (sql.includes("WHERE sync_state = ANY($1::text[])")) {
        const wanted = new Set(params[0]);
        return { rows: rows.filter(r => wanted.has(r.sync_state)).map(r => ({ ...r })) };
      }
      throw new Error(`Unexpected SQL in fixture: ${sql}`);
    },
  };

  let clock = Date.parse("2026-12-04T10:00:00.000Z");
  const database = {
    query: (sql, params) => client.query(sql, params),
    transaction: async (fn) => fn(client),
  };
  const store = createEvidenceZoneSyncStore({ database, now: () => new Date(clock) });
  return { store, rows, activeStates, advance: (ms) => { clock += ms; } };
}

test("syncStore enforces canonical uniqueness, idempotent binding, CAS claiming, failure backoff and disabling", async () => {
  const { store, advance } = createInMemorySyncFixture();

  // Enqueue a public PG zone and claim it atomically.
  const q1 = await store.enqueuePendingMysql({ pgZoneId: "ez_glp1", pgTitle: "GLP-1 与肥胖管理", origin: "pg_planner" });
  assert.equal(q1.status, "queued");
  assert.equal(q1.record?.syncState, "pending_mysql");
  assert.equal(await store.findSyncedMysqlTopicId("ez_glp1"), null, "pending rows are not treated as synced");

  // Duplicate canonical title under another PG zone is rejected as conflict.
  const dup = await store.enqueuePendingMysql({ pgZoneId: "ez_glp1_dup", pgTitle: "glp1 与 肥胖管理！", origin: "pg_user" });
  assert.equal(dup.status, "conflict");
  assert.equal(dup.record?.pgZoneId, "ez_glp1");

  // Claim moves pending_mysql -> publishing_mysql.
  const claimed = await store.claimPendingForMysql({ limit: 5 });
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].syncState, "publishing_mysql");
  assert.equal((await store.claimPendingForMysql({ limit: 5 })).length, 0);

  // Stale publishing detection flags rows stuck past threshold.
  advance(180_000);
  const stale = await store.listStalePublishingMysql({ staleMs: 120_000 });
  assert.equal(stale.length, 1);
  assert.equal(stale[0].pgZoneId, "ez_glp1");

  // Retryable pre-write failure moves back to pending_mysql; non-retryable moves to conflict.
  const retried = await store.markFailed(claimed[0].id, "moderation_unavailable", { retryable: true, maxRetries: 3 });
  assert.equal(retried?.syncState, "pending_mysql");
  assert.equal(retried?.retryCount, 1);

  const synced = await store.markSynced(claimed[0].id, { mysqlTopicId: "929", mysqlTitle: "GLP1与肥胖管理" });
  assert.equal(synced?.syncState, "synced");
  assert.equal(await store.findSyncedMysqlTopicId("ez_glp1"), "929");
  assert.equal((await store.findByMysqlTopicId("929"))?.pgZoneId, "ez_glp1");

  // Binding same pair again is idempotent; binding conflicting mysqlTopicId reports conflict.
  const idemp = await store.upsertSyncedPair({ pgZoneId: "ez_glp1", mysqlTopicId: 929, pgTitle: "GLP-1 与肥胖管理", origin: "pg_planner" });
  assert.equal(idemp.status, "synced");
  const conflict = await store.upsertSyncedPair({ pgZoneId: "ez_glp1", mysqlTopicId: 930, pgTitle: "GLP-1 与肥胖管理", origin: "pg_planner" });
  assert.equal(conflict.status, "conflict");

  // Disabling releases the active canonical key slot.
  const disabled = await store.markDisabled({ pgZoneId: "ez_glp1", reason: "archived" });
  assert.equal(disabled?.syncState, "disabled");
  assert.equal(await store.findSyncedMysqlTopicId("ez_glp1"), null);
  assert.equal(await store.findActiveByCanonicalKey("GLP-1 与肥胖管理"), null);
});
