// The frontier schema against a real PostgreSQL: created once, created again as
// a no-op, and falling back from `halfvec` to `vector` where pgvector is older
// than 0.7 (this box's development server runs 0.6.2 and has no pg_trgm).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ControlPlaneDatabase } from "../src/controlPlaneDatabase.mjs";
import {
  FRONTIER_META_KEYS,
  bumpFrontierVersion,
  metaNumber,
  migrateFrontier,
  frontierReaderReadyBackfilled,
} from "../src/frontierPersistence.mjs";
import {
  PRODUCT_JOB_KINDS,
  migrateProductStore,
} from "../src/productPersistence.mjs";

const databaseUrl = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "::1"].includes(parsed.hostname));
  assert.match(parsed.pathname, /evimed_test/);
}
const options = {
  skip: !databaseUrl && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured",
};

/** @type {ControlPlaneDatabase[]} */
const opened = [];
const open = () => {
  const database = new ControlPlaneDatabase({
    databaseUrl,
    databasePoolMax: 4,
    databaseConnectionTimeoutMs: 2_000,
  });
  opened.push(database);
  return database;
};

/** Every table and index of the schema, with the definitions PostgreSQL holds. */
async function inventory(database) {
  const tables = await database.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema='evimed_frontier' ORDER BY 1`,
  );
  const indexes = await database.query(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='evimed_frontier' ORDER BY 1`,
  );
  const constraints =
    await database.query(`SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
    WHERE n.nspname='evimed_frontier' ORDER BY 1`);
  return {
    tables: tables.rows.map((row) => row.table_name),
    indexes: indexes.rows,
    constraints: constraints.rows.map((row) => row.conname),
  };
}

let extensions = { vector: null, trigram: null };
before(async () => {
  if (!databaseUrl) return;
  const database = open();
  const found = await database.query(
    `SELECT name, default_version FROM pg_available_extensions WHERE name IN ('vector','pg_trgm')`,
  );
  extensions = {
    vector:
      found.rows.find((row) => row.name === "vector")?.default_version ?? null,
    trigram:
      found.rows.find((row) => row.name === "pg_trgm")?.default_version ?? null,
  };
});

after(async () => {
  for (const database of opened) await database.close();
});

test(
  "the migration creates the whole schema and a second run changes nothing",
  options,
  async () => {
    const first = open();
    const capabilities = await migrateFrontier(first, { dimension: 1024 });
    const created = await inventory(first);
    // 24 feed/reader tables (the monthlies of 2026-10-22 among them), twelve native evidence tables (the editor's
    // automation and job tables and the public topic requests' three were dropped on 2026-10-29), two exposure attribution tables, the tag tree's four (2026-10-23) and what each
    // reader was served and did (interactions, list_serves; ct-track 2026-10-24), the hot-event topics and their items (c2-base
    // 2026-10-25), a typed follow's matches and the congress recaps (c3-base 2026-10-25), the topic zones' items and changes
    // (2026-10-29), what a reader's daily notice named of their zones (zone_notice_claims), the evidence-card matching cache,
    // the zone sync map (evidence_page_reads is counted among the twelve evidence tables above; zone_items and zone_changes
    // are counted above), and the optional vector table. (The topics' sightings and boards are frontierTopics.mjs's own
    // migration, and leads/lead_urls are frontierLeads.mjs's own migration, not this one.)
    assert.equal(
      created.tables.length,
      capabilities.vector ? 54 : 53,
      created.tables.join(),
    );
    for (const table of [
      "exposure_snapshots",
      "exposures",
      "interactions",
      "list_serves",
      "sources",
      "entries",
      "items",
      "item_keys",
      "item_texts",
      "item_mentions",
      "item_links",
      "glossary",
      "events",
      "event_aliases",
      "event_links",
      "event_items",
      "event_revisions",
      "hot_snapshots",
      "dailies",
      "item_changes",
      "meta",
      "user_state",
      "event_reads",
      "user_follows",
      "user_profiles",
      "user_prefs",
      "weeklies",
      "monthlies",
      "evidence_zones",
      "evidence_cards",
      "evidence_card_matches",
      "evidence_zone_follows",
      "evidence_comments",
      "evidence_reviews",
      "evidence_zone_feedback",
      "evidence_zone_meta",
      "evidence_card_revisions",
      "evidence_change_log",
      "evidence_challenges",
      "evidence_upkeep_state",
      "tags",
      "tag_aliases",
      "item_tags",
      "tag_changes",
      "topics",
      "topic_items",
      "follow_matches",
      "zone_notice_claims",
      "congress_recaps",
      "evidence_page_reads",
      "evidence_zone_sync_map",
    ]) {
      assert.ok(created.tables.includes(table), `${table} was not created`);
    }
    for (const table of ["evidence_topic_requests", "evidence_topic_request_votes", "evidence_topic_request_links"]) {
      assert.equal(created.tables.includes(table), false, `${table} was retired and must not be created`);
    }
    for (const index of [
      "frontier_items_timeline_idx",
      "frontier_items_selected_idx",
      "frontier_items_lane_idx",
      "frontier_items_published_idx",
      "frontier_items_media_idx",
      "frontier_items_lexemes_idx",
      "frontier_entries_queue_idx",
      "frontier_items_doi_key",
    ]) {
      assert.ok(
        created.indexes.some((row) => row.indexname === index),
        `${index} was not created`,
      );
    }

    // A second process — a new database object, so no cache answers for it —
    // runs the same migration and finds nothing to do.
    const second = open();
    const again = await migrateFrontier(second, { dimension: 1024 });
    assert.deepEqual(again, capabilities);
    assert.deepEqual(await inventory(second), created);

    // And the same object asked twice answers from its cache.
    assert.equal(
      await migrateFrontier(first, { dimension: 1024 }),
      capabilities,
    );
  },
);

test(
  "pgvector below 0.7 gets vector(1024) and cosine HNSW; no pg_trgm means no trigram leg",
  options,
  async (t) => {
    const database = open();
    const capabilities = await migrateFrontier(database, { dimension: 1024 });
    assert.equal(capabilities.trigram, Boolean(extensions.trigram));
    if (!capabilities.trigram) {
      const trigram = await database.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname='evimed_frontier' AND indexname='frontier_items_title_trgm_idx'`,
      );
      assert.equal(
        trigram.rowCount,
        0,
        "a trigram index was created without the extension",
      );
    }
    if (!capabilities.vector) {
      t.skip(
        "this database has no pgvector; the vector table is exercised where the extension exists",
      );
      return;
    }
    const column =
      await database.query(`SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute
    WHERE attrelid='evimed_frontier.item_vectors'::regclass AND attname='embedding' AND NOT attisdropped`);
    const index = await database.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname='evimed_frontier' AND indexname='frontier_item_vectors_hnsw_idx'`,
    );
    if (capabilities.halfvec) {
      assert.equal(column.rows[0].type, "halfvec(1024)");
      assert.match(index.rows[0].indexdef, /halfvec_cosine_ops/);
    } else {
      // The path this box takes: pgvector 0.6.2.
      assert.match(String(capabilities.vectorVersion), /^0\.[0-6]\./);
      assert.equal(column.rows[0].type, "vector(1024)");
      assert.match(
        index.rows[0].indexdef,
        /USING hnsw \(embedding vector_cosine_ops\)/,
      );
      assert.equal(capabilities.iterativeScan, false);
    }
  },
);

test(
  "a new embedding width empties and re-creates the vector column, and the pin's width comes back the same way",
  options,
  async (t) => {
    const probe = open();
    if (!(await migrateFrontier(probe, { dimension: 1024 })).vector) {
      t.skip("this database has no pgvector");
      return;
    }
    const narrow = open();
    await migrateFrontier(narrow, { dimension: 8 });
    const type = async (database) =>
      (
        await database.query(`SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute
    WHERE attrelid='evimed_frontier.item_vectors'::regclass AND attname='embedding' AND NOT attisdropped`)
      ).rows[0].type;
    assert.match(await type(narrow), /\(8\)$/);
    const restored = open();
    await migrateFrontier(restored, { dimension: 1024 });
    assert.match(await type(restored), /\(1024\)$/);
  },
);

test(
  "the meta versions are seeded as numbers and move by one inside the caller's transaction",
  options,
  async () => {
    const database = open();
    await migrateFrontier(database, { dimension: 1024 });
    const seeded = await database.query(
      `SELECT key, value FROM evimed_frontier.meta WHERE key = ANY($1::text[]) ORDER BY key`,
      [
        [
          FRONTIER_META_KEYS.contentVersion,
          FRONTIER_META_KEYS.hotVersion,
          FRONTIER_META_KEYS.dailyVersion,
          FRONTIER_META_KEYS.pluginCursor,
        ],
      ],
    );
    assert.equal(seeded.rowCount, 4);
    for (const row of seeded.rows)
      assert.equal(typeof row.value, "number", row.key);

    const before = metaNumber(
      (
        await database.query(
          `SELECT value FROM evimed_frontier.meta WHERE key='content_version'`,
        )
      ).rows[0].value,
    );
    const bumped = await database.transaction((client) =>
      bumpFrontierVersion(client),
    );
    assert.equal(bumped, before + 1);
    // A rolled-back change leaves the version where it was.
    await assert.rejects(
      database.transaction(async (client) => {
        await bumpFrontierVersion(client);
        throw new Error("rolled back");
      }),
      /rolled back/,
    );
    const after = metaNumber(
      (
        await database.query(
          `SELECT value FROM evimed_frontier.meta WHERE key='content_version'`,
        )
      ).rows[0].value,
    );
    assert.equal(after, before + 1);
    await assert.rejects(
      database.transaction((client) =>
        bumpFrontierVersion(client, "plugin_cursor"),
      ),
      /Unknown frontier version key/,
    );
  },
);

test(
  "a schema migrated before snapshots recorded heat takes the heats column on the next start; its old rows read as no history",
  options,
  async () => {
    const first = open();
    await migrateFrontier(first, { dimension: 1024 });
    // The table as a deployment of 2026-09-22 holds it.
    await first.query(
      "ALTER TABLE evimed_frontier.hot_snapshots DROP COLUMN IF EXISTS heats",
    );
    await first.query(
      "INSERT INTO evimed_frontier.hot_snapshots (taken_at, ranking) VALUES ('2001-01-01T00:00:00Z', '[]'::jsonb) ON CONFLICT DO NOTHING",
    );
    const next = open();
    await migrateFrontier(next, { dimension: 1024 });
    const column = (
      await next.query(`SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'evimed_frontier' AND table_name = 'hot_snapshots' AND column_name = 'heats'`)
    ).rows[0];
    assert.deepEqual([column?.data_type, column?.is_nullable], ["jsonb", "NO"]);
    const old = (
      await next.query(
        "SELECT heats FROM evimed_frontier.hot_snapshots WHERE taken_at = '2001-01-01T00:00:00Z'",
      )
    ).rows[0];
    assert.deepEqual(old.heats, {});
    await next.query(
      "DELETE FROM evimed_frontier.hot_snapshots WHERE taken_at = '2001-01-01T00:00:00Z'",
    );
  },
);

test(
  "an item's settled reader text is kept in two columns by the database, and rows from before are filled at the next start",
  options,
  async () => {
    const database = open();
    await migrateFrontier(database, { dimension: 1024 });
    const suffix = `${process.pid}${Date.now()}`;
    await database.query(`INSERT INTO evimed_frontier.sources (id, name, lane, source_type, access, egress, owner_entity, launch_tier)
      VALUES ('ready-src', 'S', 'academic', 'journal', 'open', 'direct', 'o', 'a') ON CONFLICT DO NOTHING`);
    const ids = [];
    for (const [index, texts] of [["abstract_raw", "abstract"], ["body_text", "body"]].entries()) {
      const item = await database.query(`INSERT INTO evimed_frontier.items (public_id, primary_source_id, canonical_url, identity_key, title_raw, lang, lane, source_type, first_seen_at, timeline_at)
        VALUES ($1, 'ready-src', $2, $3, 'T', 'en', 'academic', 'journal', now(), now()) RETURNING id`,
      [`ready${index}${suffix}`.slice(0, 32).padEnd(12, "0"), `https://example.org/ready/${suffix}/${index}`, `ready-${suffix}-${index}`]);
      ids.push(item.rows[0].id);
      await database.query(`INSERT INTO evimed_frontier.item_texts (item_id, model_input, model_input_sha256, ${texts[0]}, reader_tidy)
        VALUES ($1, 'm', repeat('a', 64), 'some text', $2::jsonb)`, [item.rows[0].id, JSON.stringify({ source: texts[1], sha: `sha-${index}` })]);
    }
    const read = async () => (await database.query(`SELECT item_id, reader_ready_source AS source, reader_ready_sha AS sha, reader_best_source AS best FROM evimed_frontier.item_texts
      WHERE item_id = ANY($1::bigint[]) ORDER BY item_id`, [ids])).rows;
    assert.deepEqual((await read()).map((row) => [row.source, row.sha]), [["abstract", "sha-0"], ["body", "sha-1"]]);
    assert.deepEqual((await read()).map((row) => row.best), ["abstract", "body"], "the best text is kept whether or not it was tidied");
    // A longer text arrives: the settled text is no longer the best one, so the item reads as not ready until it is settled again.
    await database.query("UPDATE evimed_frontier.item_texts SET body_text = 'the full text' WHERE item_id = $1", [ids[0]]);
    assert.deepEqual((await read()).map((row) => [row.source, row.sha]), [[null, ""], ["body", "sha-1"]]);
    assert.equal((await read())[0].best, "body");
    // Only reports, then nothing at all: the best text is 'reports', then '' (never NULL once seen).
    await database.query("UPDATE evimed_frontier.item_texts SET body_text = NULL, abstract_raw = '  ', reader_reports = 'r' WHERE item_id = $1", [ids[0]]);
    assert.equal((await read())[0].best, "reports");
    await database.query("UPDATE evimed_frontier.item_texts SET reader_reports = NULL WHERE item_id = $1", [ids[0]]);
    assert.equal((await read())[0].best, "");
    await database.query("UPDATE evimed_frontier.item_texts SET body_text = 'the full text' WHERE item_id = $1", [ids[0]]);
    // A row the trigger computed is never rewritten by a later start, whether or not its settled text is the best one.
    const versions = async () => (await database.query("SELECT xmin::text AS v FROM evimed_frontier.item_texts WHERE item_id = ANY($1::bigint[]) ORDER BY item_id", [ids])).rows.map((row) => row.v);
    const before = await versions();
    const restarted = open();
    await migrateFrontier(restarted, { dimension: 1024 });
    await frontierReaderReadyBackfilled(restarted);
    assert.deepEqual(await versions(), before);
    await database.query("UPDATE evimed_frontier.item_texts SET reader_tidy = jsonb_build_object('source', 'body', 'sha', 'sha-2') WHERE item_id = $1", [ids[0]]);
    assert.deepEqual((await read()).map((row) => [row.source, row.sha]), [["body", "sha-2"], ["body", "sha-1"]]);
    // Rows that predate the trigger (its columns unset): a fresh start fills them.
    await database.query("UPDATE evimed_frontier.item_texts SET reader_ready_source = NULL, reader_ready_sha = NULL, reader_best_source = NULL WHERE item_id = ANY($1::bigint[])", [ids]);
    const later = open();
    await migrateFrontier(later, { dimension: 1024 });
    await frontierReaderReadyBackfilled(later);
    assert.deepEqual((await read()).map((row) => [row.source, row.sha, row.best]), [["body", "sha-2", "body"], ["body", "sha-1", "body"]]);
    await database.query("DELETE FROM evimed_frontier.items WHERE id = ANY($1::bigint[])", [ids]);
  },
);

test("metaNumber reads what a writer may have left and never throws", () => {
  assert.equal(metaNumber(7), 7);
  assert.equal(metaNumber("12"), 12);
  assert.equal(metaNumber(null), 0);
  assert.equal(metaNumber({ version: 3 }), 0);
  assert.equal(metaNumber(-1), 0);
  assert.equal(metaNumber(1.5), 0);
});

test(
  "a ledger migrated before the frontier existed accepts its two job kinds after the next migration",
  options,
  async () => {
    const first = open();
    await migrateProductStore(first);
    // The constraint as a deployment that ran every earlier block holds it.
    const older = PRODUCT_JOB_KINDS.filter(
      (kind) => !kind.startsWith("frontier-"),
    );
    await first.query(
      "ALTER TABLE evimed_product.jobs DROP CONSTRAINT product_jobs_kind_check",
    );
    await first.query(
      `ALTER TABLE evimed_product.jobs ADD CONSTRAINT product_jobs_kind_check CHECK (kind IN (${older.map((kind) => `'${kind}'`).join(",")}))`,
    );
    const user = `frontier_jobs_${Date.now()}`;
    await first.query(
      "INSERT INTO evimed_control.users(id,name,auth_type) VALUES ($1,'Jobs','development')",
      [user],
    );
    try {
      const insert = (database, kind) =>
        database.query(
          `INSERT INTO evimed_product.jobs(id,user_id,kind,idempotency_key,payload)
      VALUES ($1,$2,$3,$4,'{}'::jsonb)`,
          [`${kind}-${user}`, user, kind, `${kind}:${user}`],
        );
      await assert.rejects(
        insert(first, "frontier-daily"),
        /product_jobs_kind_check/,
      );
      const next = open();
      await migrateProductStore(next);
      await insert(next, "frontier-daily");
      await insert(next, "frontier-rebuild");
      const kinds = (
        await next.query(
          "SELECT kind FROM evimed_product.jobs WHERE user_id=$1 ORDER BY kind",
          [user],
        )
      ).rows.map((row) => row.kind);
      assert.deepEqual(kinds, ["frontier-daily", "frontier-rebuild"]);
    } finally {
      await first.query("DELETE FROM evimed_control.users WHERE id=$1", [user]);
    }
  },
);
