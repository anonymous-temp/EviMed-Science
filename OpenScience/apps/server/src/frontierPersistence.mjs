import { readFileSync } from "node:fs";
import { EVIDENCE_ZONE_SQL, EVIDENCE_ZONE_TOPICS_SQL } from "./evidenceZonePersistence.mjs";
import { EVIDENCE_CARD_MATCHES_SQL } from "./evidenceCardMatchPersistence.mjs";
import { FRONTIER_EVENT_READING_SQL } from "./frontierEventReading.mjs";
import { FRONTIER_INTERACTIONS_SQL } from "./frontierInteractions.mjs";
import { frontierTagSeedRows, tagKey } from "./frontierTags.mjs";
import { refreshVocabularyChecks } from "./vocabularyChecks.mjs";
import { raiseMigrationBounds } from "./controlPlaneDatabase.mjs";

/**
 * The frontier feed's own schema, `evimed_frontier` (「前沿动态」, plan §10.4).
 *
 * Hidden knowledge:
 *
 * - Two databases, zero coupling. Everything between the outside world and a
 *   normalised entry — the registry's runtime state, the fetch log, the dedupe
 *   memory, the raw texts — lives in the knowledge-source plugin's own database
 *   (`evimed_knowledge`). This schema holds what the platform received from the
 *   plugin and everything it made of it. There is no foreign key and no shared
 *   connection between the two; the HTTP contract is the only link.
 * - The DDL is the design draft `tools/frontier-schema.sql` (22 tables),
 *   validated twice on PostgreSQL 16 before it was moved here, plus one
 *   index the draft did not have (`frontier_items_visible_idx`, below) and
 *   columns it did not have (`hot_snapshots.heats`, and 与我相关's freshness
 *   columns on `user_profiles` and `user_prefs`), each added in place by
 *   `ADD COLUMN IF NOT EXISTS`, so a deployed schema takes it on the next
 *   start. It runs the way
 *   `kbPersistence.mjs` does: one transaction behind an advisory lock, every
 *   statement idempotent, the extension-backed pieces created only where the
 *   extension exists. Closed vocabularies that move with the product (lane,
 *   source type, evidence type, specialty) are checked in code from
 *   `@evimed/domain`'s frontier vocabulary, not by CHECK, so adding a lane is
 *   not a migration.
 * - Two pieces depend on extensions this database may not have. The trigram
 *   index on titles needs `pg_trgm` (production has it; the local development
 *   server does not), and the vectors need pgvector. `halfvec` — half the
 *   bytes, a recall difference nobody can measure — exists from pgvector 0.7;
 *   production runs 0.8.6, this box's development server 0.6.2, and the
 *   migration falls back to `vector` there. Without pgvector there is no
 *   `item_vectors` table at all and search says it ran without its vector leg.
 * - `item_vectors` is derived and rebuildable. A column of another width than
 *   the embedding pin's is emptied and re-created: vectors of two widths — or
 *   two models — are not comparable, and a search that mixed them would rank
 *   noise.
 * - The reader-side tables are the only ones that carry a user id, and each
 *   cascades from `evimed_control.users`, so the control-plane schema must exist
 *   first. `database.transaction` migrates it before it opens, which is why this
 *   runs inside one.
 * - `meta` holds a handful of rows whose values are JSON numbers: the content
 *   version every list ETag and cursor is built from, the hot and daily view
 *   versions, and the plugin cursor. They are seeded here, because an UPDATE of
 *   a key that was never inserted changes nothing and says nothing — and a
 *   content version that never moves serves a stale 304 for ever.
 *
 * @module frontierPersistence
 */

const migrations = new WeakMap();
/** @type {WeakMap<object, Promise<void>>} the reader-ready backfill started by this process, per database */
const readerReadyBackfills = new WeakMap();

/** The schema name, written once. */
export const FRONTIER_SCHEMA = "evimed_frontier";

/** The zone the feed's days and clocks are read in: Beijing time, everywhere (owner, 2026-10-26). The web reads the same zone. */
export const FRONTIER_FEED_TIME_ZONE = "Asia/Shanghai";

/**
 * The version of the rule that decides `items.timeline_at` (`frontierTimelineAt` in `frontierPipeline.mjs`): 1 was "our publication
 * instant unless the source is more than 72 hours older", 2 is the source's own time. The migration writes it once the published
 * items have been given the rule (`backfillTimelineRule`).
 */
export const FRONTIER_TIMELINE_RULE = 2;

/**
 * The `meta` keys this module seeds, and what each counts. Values are JSON
 * numbers; `bumpFrontierVersion` is the one way a version moves.
 */
export const FRONTIER_META_KEYS = Object.freeze({
  /** Bumped by every change a reader can see: publish, select, withdraw, flag, re-edit. */
  contentVersion: "content_version",
  /** Bumped when the hot ranking is recomputed (wave 2). */
  hotVersion: "hot_version",
  /** Bumped when a daily issue is finalized (wave 2). */
  dailyVersion: "daily_version",
  /** The last plugin `seq` stored; the next pull asks for entries after it. */
  pluginCursor: "plugin_cursor",
  /** The last manifest the plugin served, with its compatibility verdict. */
  pluginManifest: "plugin_manifest",
  /** Bumped by every change of the tag tree (a promotion, a merge, a sleep): the in-memory vocabulary reloads on it. */
  tagsVersion: "tags_version",
  /** The rule `timeline_at` was last given by (`FRONTIER_TIMELINE_RULE`); not a version, nothing bumps it. */
  timelineRule: "timeline_rule",
  /** The rule a crawl post's text was last swept by (`FRONTIER_POST_SWEEP`, rd-server 2026-10-31): the thin posts taken out and the 导读 of the posts and thin texts written again. */
  postSweep: "post_sweep",
});

/** The keys `bumpFrontierVersion` moves; the cursor and the manifest are not versions.
 *  @type {ReadonlySet<string>} */
const VERSION_KEYS = new Set([FRONTIER_META_KEYS.contentVersion, FRONTIER_META_KEYS.hotVersion, FRONTIER_META_KEYS.dailyVersion, FRONTIER_META_KEYS.tagsVersion]);

/** The tables every deployment has. The trigram index and the vector table
 *  follow below, only where their extension exists. */
function sql() {
  return `
CREATE SCHEMA IF NOT EXISTS evimed_frontier;

CREATE TABLE IF NOT EXISTS evimed_frontier.sources (
  id                 text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 120),
  name               text NOT NULL,
  homepage           text,
  lane               text NOT NULL,
  source_type        text NOT NULL,
  access             text NOT NULL,
  egress             text NOT NULL,
  authority          smallint NOT NULL DEFAULT 2 CHECK (authority BETWEEN 1 AND 5),
  safety_feed        boolean NOT NULL DEFAULT false,
  owner_entity       text NOT NULL,
  launch_tier        text NOT NULL,
  language           text,
  region             text,
  enabled            boolean NOT NULL DEFAULT true,
  retired_at         timestamptz(3),
  plugin_health      text NOT NULL DEFAULT 'new',
  last_ok_at         timestamptz(3),
  last_new_entry_at  timestamptz(3),
  entries_7d         integer NOT NULL DEFAULT 0,
  selected_30d       integer NOT NULL DEFAULT 0,
  registry_sha256    text,
  mirrored_at        timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS frontier_sources_lane_idx ON evimed_frontier.sources (lane) WHERE retired_at IS NULL;
-- Contract 1.3.0 (flywheel F09, 2026-10-05): the source's content is the platform's own. A label the cards show and the
-- reason an item of such a source is never independent corroboration of another's; scoring never reads it.
ALTER TABLE evimed_frontier.sources ADD COLUMN IF NOT EXISTS platform_produced boolean NOT NULL DEFAULT false;
-- Publisher geography is source metadata. Existing items read it through their source join.
ALTER TABLE evimed_frontier.sources ADD COLUMN IF NOT EXISTS province text;
CREATE INDEX IF NOT EXISTS frontier_sources_province_idx ON evimed_frontier.sources (province) WHERE region = 'CN' AND province IS NOT NULL;
-- fr-sources 2026-10-22
-- The plugin's own switch as the mirror last read it (frontierIngest.mirrorSources): enabled takes it whenever it
-- changes and keeps the platform's display switch otherwise; null until the first mirror that reads it.
ALTER TABLE evimed_frontier.sources ADD COLUMN IF NOT EXISTS plugin_enabled boolean;

CREATE TABLE IF NOT EXISTS evimed_frontier.entries (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plugin_entry_id text NOT NULL CHECK (char_length(plugin_entry_id) BETWEEN 3 AND 200),
  plugin_seq      bigint NOT NULL,
  revision        integer NOT NULL DEFAULT 1,
  source_id       text NOT NULL REFERENCES evimed_frontier.sources(id),
  identity_key    text NOT NULL,
  url             text NOT NULL CHECK (char_length(url) <= 2048),
  canonical_url   text NOT NULL CHECK (char_length(canonical_url) <= 2048),
  doi             text,
  pmid            text,
  registry_ids    text[] NOT NULL DEFAULT '{}',
  title_raw       text NOT NULL CHECK (char_length(title_raw) BETWEEN 1 AND 1000),
  summary_raw     text CHECK (char_length(summary_raw) <= 20000),
  facts           jsonb NOT NULL DEFAULT '{}'::jsonb,
  lang            text NOT NULL DEFAULT 'und',
  lane_hint       text,
  published_at    timestamptz(3),
  date_precision  text NOT NULL DEFAULT 'instant' CHECK (date_precision IN ('instant', 'day', 'inferred')),
  first_seen_at   timestamptz(3) NOT NULL,
  received_at     timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  content_sha256  text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  backfill        boolean NOT NULL DEFAULT false,
  defects         text[] NOT NULL DEFAULT '{}',
  state           text NOT NULL DEFAULT 'received' CHECK (state IN
                    ('received', 'held', 'merged', 'screened-out', 'promoted', 'dropped', 'backfill', 'failed')),
  state_reason    text,
  hold_until      timestamptz(3),
  attempts        smallint NOT NULL DEFAULT 0,
  lease_owner     text,
  lease_until     timestamptz(3),
  item_id         bigint,
  UNIQUE (plugin_entry_id, revision)
);
CREATE INDEX IF NOT EXISTS frontier_entries_queue_idx
  ON evimed_frontier.entries (state, hold_until, id) WHERE state IN ('received', 'held');
CREATE INDEX IF NOT EXISTS frontier_entries_identity_idx ON evimed_frontier.entries (identity_key);
CREATE INDEX IF NOT EXISTS frontier_entries_retention_idx
  ON evimed_frontier.entries (received_at) WHERE state IN ('screened-out', 'dropped', 'backfill', 'failed');
-- fr-social 2026-10-22
-- Knowledge plugin contract 1.5.0: what a social post carries (an X post, a WeChat article, a post on one of six Chinese
-- platforms), and every entry's channel. As the plugin delivered it, whitelisted again by the ingest; NULL when absent.
ALTER TABLE evimed_frontier.entries ADD COLUMN IF NOT EXISTS channel text;
ALTER TABLE evimed_frontier.entries ADD COLUMN IF NOT EXISTS platform text;
ALTER TABLE evimed_frontier.entries ADD COLUMN IF NOT EXISTS author jsonb;
ALTER TABLE evimed_frontier.entries ADD COLUMN IF NOT EXISTS media jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_frontier.entries ADD COLUMN IF NOT EXISTS quoted jsonb;
ALTER TABLE evimed_frontier.entries ADD COLUMN IF NOT EXISTS metrics jsonb;

CREATE TABLE IF NOT EXISTS evimed_frontier.items (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id         text NOT NULL UNIQUE CHECK (public_id ~ '^[a-z0-9]{12,32}$'),
  primary_source_id text NOT NULL REFERENCES evimed_frontier.sources(id),
  canonical_url     text NOT NULL,
  identity_key      text NOT NULL,
  doi               text,
  pmid              text,
  registry_ids      text[] NOT NULL DEFAULT '{}',
  title_raw         text NOT NULL,
  title_zh          text CHECK (char_length(title_zh) <= 200),
  summary_zh        text CHECK (char_length(summary_zh) <= 600),
  reason_zh         text CHECK (char_length(reason_zh) <= 200),
  lang              text NOT NULL,
  lane              text NOT NULL,
  source_type       text NOT NULL,
  evidence_type     text,
  evidence_basis    text CHECK (evidence_basis IN ('pubmed-types', 'registry', 'model')),
  specialties       text[] NOT NULL DEFAULT '{}',
  entities          jsonb NOT NULL DEFAULT '{}'::jsonb,
  entity_keys       text[] NOT NULL DEFAULT '{}',
  flags             text[] NOT NULL DEFAULT '{}',
  score_authority   smallint CHECK (score_authority BETWEEN 0 AND 30),
  score_impact      smallint CHECK (score_impact BETWEEN 0 AND 30),
  score_novelty     smallint CHECK (score_novelty BETWEEN 0 AND 20),
  score_relevance   smallint CHECK (score_relevance BETWEEN 0 AND 20),
  score_total       smallint CHECK (score_total BETWEEN 0 AND 100),
  selected          boolean NOT NULL DEFAULT false,
  selected_at       timestamptz(3),
  selected_rule     text,
  safety_alert      boolean NOT NULL DEFAULT false,
  verification      text NOT NULL DEFAULT 'pending'
                    CHECK (verification IN ('pending', 'passed', 'repaired', 'title-only')),
  published_at      timestamptz(3),
  date_precision    text NOT NULL DEFAULT 'instant',
  first_seen_at     timestamptz(3) NOT NULL,
  timeline_at       timestamptz(3) NOT NULL,
  state             text NOT NULL DEFAULT 'screened'
                    CHECK (state IN ('screened', 'scored', 'published', 'withdrawn', 'failed')),
  visible_at        timestamptz(3),
  rescored_at       timestamptz(3),
  withdrawn_at      timestamptz(3),
  withdrawn_reason  text,
  editor_version    text,
  editor_model      text,
  lexemes           tsvector NOT NULL DEFAULT ''::tsvector,
  event_id          bigint,
  attempts          smallint NOT NULL DEFAULT 0,
  lease_owner       text,
  lease_until       timestamptz(3),
  updated_at        timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS editor_diagnostics jsonb NOT NULL DEFAULT '{}'::jsonb;
-- fr-events 2026-10-22: one selected item per event. The grouping call judges whether a report tells a reader anything the
-- event's selected report did not; an item that does not names that report here (its 「同一事件」 link) and is published
-- unselected. event_selection is the verdict as given, for operators: {addsValue, reason, decidedAt}.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS same_event_item_id bigint REFERENCES evimed_frontier.items(id) ON DELETE SET NULL;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS event_selection jsonb;
CREATE INDEX IF NOT EXISTS frontier_items_same_event_idx ON evimed_frontier.items (same_event_item_id) WHERE same_event_item_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS frontier_items_doi_key ON evimed_frontier.items (lower(doi)) WHERE doi IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS frontier_items_identity_key ON evimed_frontier.items (identity_key);
CREATE INDEX IF NOT EXISTS frontier_items_url_idx ON evimed_frontier.items (md5(canonical_url));
CREATE INDEX IF NOT EXISTS frontier_items_timeline_idx
  ON evimed_frontier.items (timeline_at DESC, id DESC) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS frontier_items_selected_idx
  ON evimed_frontier.items (timeline_at DESC, id DESC) WHERE state = 'published' AND selected;
CREATE INDEX IF NOT EXISTS frontier_items_lane_idx
  ON evimed_frontier.items (lane, timeline_at DESC, id DESC) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS frontier_items_safety_idx
  ON evimed_frontier.items (timeline_at DESC) WHERE state = 'published' AND safety_alert;
CREATE INDEX IF NOT EXISTS frontier_items_specialties_idx ON evimed_frontier.items USING gin (specialties);
CREATE INDEX IF NOT EXISTS frontier_items_entity_keys_idx ON evimed_frontier.items USING gin (entity_keys);
-- Both the event clusterer's trial lookup and the shared entity vocabulary's
-- identifier lookup (entityVocabulary.mjs, frontierItemsMatching) ask which
-- items state a registry number; without it each is a scan of every item.
CREATE INDEX IF NOT EXISTS frontier_items_registry_ids_idx ON evimed_frontier.items USING gin (registry_ids);
CREATE INDEX IF NOT EXISTS frontier_items_lexemes_idx ON evimed_frontier.items USING gin (lexemes);
CREATE INDEX IF NOT EXISTS frontier_items_event_idx ON evimed_frontier.items (event_id) WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS frontier_items_published_idx
  ON evimed_frontier.items (published_at DESC, id DESC) WHERE state = 'published' AND published_at IS NOT NULL;
-- Not in the draft: the status route and the metrics count what was published
-- today and when the last item went up, by visible_at, and without this index
-- each of those is a scan of every item ever published.
CREATE INDEX IF NOT EXISTS frontier_items_visible_idx
  ON evimed_frontier.items (visible_at DESC) WHERE state = 'published';
-- fr-social 2026-10-22
-- The six contract 1.5.0 fields, copied from the item's primary entry when the item is made and when that entry is revised.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS channel text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS platform text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS author jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS media jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS quoted jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS metrics jsonb;
-- fr-edit 2026-10-22
-- The editor's tags (at most seven; the reader adds the evidence type).
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
-- The media proxy serves an id only while a published item names it: one containment lookup per picture.
CREATE INDEX IF NOT EXISTS frontier_items_media_idx ON evimed_frontier.items USING gin (media jsonb_path_ops) WHERE media <> '[]'::jsonb;
-- ct-write 2026-10-24: the reader's 「AI 要点」 (frontierBrief.mjs) — the genre's typed fields as served ({genre, points, quote}), the
-- basis it was written on (the settled reader text's hash, a colon, the genre), when, and which instructions wrote it; and which
-- instructions wrote the 导读 (lead_version) and the 推荐理由 (reason_version), so the backfill (scripts/ops/frontier-rewrite.mjs)
-- rewrites only what an older prompt wrote.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS brief jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS brief_basis text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS brief_at timestamptz(3);
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS brief_version text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS lead_version text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS reason_version text;

CREATE TABLE IF NOT EXISTS evimed_frontier.item_keys (
  key     text PRIMARY KEY,
  item_id bigint NOT NULL REFERENCES evimed_frontier.items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS frontier_item_keys_item_idx ON evimed_frontier.item_keys (item_id);
CREATE INDEX IF NOT EXISTS frontier_items_queue_idx
  ON evimed_frontier.items (state, lease_until, id) WHERE state IN ('screened', 'scored');

CREATE TABLE IF NOT EXISTS evimed_frontier.item_texts (
  item_id            bigint PRIMARY KEY REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
  abstract_raw       text,
  body_excerpt       text CHECK (char_length(body_excerpt) <= 12000),
  model_input        text NOT NULL,
  model_input_sha256 text NOT NULL CHECK (model_input_sha256 ~ '^[a-f0-9]{64}$'),
  abstract_zh        text,
  abstract_zh_at     timestamptz(3),
  publication_types  text[] NOT NULL DEFAULT '{}',
  mesh               text[] NOT NULL DEFAULT '{}',
  journal            text,
  authors_short      text,
  open_access        text,
  enrichment         jsonb NOT NULL DEFAULT '{}'::jsonb
);
-- fr-social 2026-10-22
-- The full text (the plugin text answer's body_text, contract 1.5.0): a post or article as it arrived, or a page's readable
-- text, and whether the plugin delivered it whole (body_text_complete).
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_text text CHECK (char_length(body_text) <= 100000);
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_text_complete boolean;
-- fr-edit 2026-10-22
-- The Chinese reading of it is the edit stage's: a translation whose paragraphs all came back (body_complete), or the
-- source's own Chinese (original-zh, with body_zh left null: the original is the Chinese text); which text it was read from
-- (body_zh_source: the full text, the abstract or the page excerpt, best first); and the translation of a quoted post.
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_zh text CHECK (char_length(body_zh) <= 150000);
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_zh_kind text CHECK (body_zh_kind IN ('translation', 'original-zh'));
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_zh_at timestamptz(3);
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_complete boolean;
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_zh_source text CHECK (body_zh_source IN ('body', 'abstract', 'excerpt'));
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS quoted_zh text;
-- reader-text 2026-10-22 (frontierReaderTidy.mjs): the verdict on the reader's text — which text (source), the hash of it as
-- stored (sha), the paragraphs that are not the article's (drop), and why an answer was refused — null until settled, and
-- set back to null whenever a text column changes. The translation step waits for it.
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS reader_tidy jsonb;
CREATE INDEX IF NOT EXISTS item_texts_reader_tidy_due ON evimed_frontier.item_texts (item_id)
  WHERE reader_tidy IS NULL AND (body_text IS NOT NULL OR abstract_raw IS NOT NULL OR body_excerpt IS NOT NULL);
-- reader-text 2026-10-22 (frontierLead.mjs): the reader's 导读 paragraph, written from the settled reader text
-- and kept with the hash of the text it was written from (lead_basis = reader_tidy->>'sha'); the insight columns below are the retired
-- 「AI 解读」 (owner, 2026-10-27: the reader keeps the 导读 and the 要点 and nothing writes or reads them; no destructive DDL, they stay
-- on the rows they hold); and when a published item's text last changed, so a late abstract is edited even after the owed-edit window. A full text the platform read itself (an open-access PDF
-- through the document parser) says so in item_texts.body_text_origin; the plugin's says nothing (null).
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS lead_zh text CHECK (char_length(lead_zh) <= 800);
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS lead_basis text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS lead_at timestamptz(3);
-- RETIRED 2026-10-27 (owner): insight_zh, insight_refs, insight_basis and insight_at are no longer written or read.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS insight_zh text CHECK (char_length(insight_zh) <= 800);
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS insight_refs jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS insight_basis text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS insight_at timestamptz(3);
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS text_arrived_at timestamptz(3);
-- ct-base 2026-10-24: what the item is as a reader names it (@evimed/domain FRONTIER_GENRES; null until written)
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS genre text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS genre_basis text CHECK (genre_basis IN ('code', 'model'));
-- c5-biz 2026-10-26: what a piece of 行业动态 is about (@evimed/domain FRONTIER_INDUSTRY_KINDS: deal, financing, people, operations,
-- pipeline, other). Written only for an item whose genre is industry and null for every other genre and until the model names it; the
-- vocabulary is checked in code, as the genre is, so a new kind needs no change here. The list filter reads it through the index.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS industry_kind text;
CREATE INDEX IF NOT EXISTS frontier_items_industry_kind_idx ON evimed_frontier.items (industry_kind, timeline_at DESC, id DESC)
  WHERE industry_kind IS NOT NULL AND state = 'published';
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS body_text_origin text CHECK (body_text_origin IN ('oa-pdf'));
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS oa_pdf_tried_at timestamptz(3);
-- rd-server 2026-10-31: the words in the pictures of a post that says nothing in its text (a crawl post of Xiaohongshu or Weibo), read once
-- through the document parser (picture_tried_at is the try, picture_text the words, an empty string when the pictures held none). They are
-- what the model writes the post's 导读 from and never the reader's text.
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS picture_text text CHECK (char_length(picture_text) <= 12000);
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS picture_tried_at timestamptz(3);
-- rev-1101: a parser that failed in a way that may be the service's and not the picture's (a timeout, a gateway error) delays a post and
-- does not decide it: picture_attempts counts those delays and picture_retry_at is when the post may be looked at again. Past the cap the
-- post is decided by what its pictures gave, so one poison post never holds the queue.
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS picture_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS picture_retry_at timestamptz(3);
-- rt2 2026-10-22: a full text read from an open-access PDF is the paper to its references, up to 100,000 characters, and its
-- translation with it — the lengths the two columns were first declared with (40,000 and 60,000, contract 1.5.0) are widened on a
-- database that already has them (ADD COLUMN IF NOT EXISTS changes nothing there); a constraint already as declared is left.
-- Found on production: the 40,000 check refused every longer paper, which stayed first in the full-text queue.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'evimed_frontier.item_texts'::regclass AND conname = 'item_texts_body_text_check'
      AND pg_get_constraintdef(oid) = 'CHECK ((char_length(body_text) <= 100000))') THEN
    ALTER TABLE evimed_frontier.item_texts DROP CONSTRAINT IF EXISTS item_texts_body_text_check;
    ALTER TABLE evimed_frontier.item_texts ADD CONSTRAINT item_texts_body_text_check CHECK (char_length(body_text) <= 100000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'evimed_frontier.item_texts'::regclass AND conname = 'item_texts_body_zh_check'
      AND pg_get_constraintdef(oid) = 'CHECK ((char_length(body_zh) <= 150000))') THEN
    ALTER TABLE evimed_frontier.item_texts DROP CONSTRAINT IF EXISTS item_texts_body_zh_check;
    ALTER TABLE evimed_frontier.item_texts ADD CONSTRAINT item_texts_body_zh_check CHECK (char_length(body_zh) <= 150000);
  END IF;
END $$;
-- c2-gaps 2026-10-25 (G2): the reader's fourth text — the entry's usable summary and the record's facts, as the plugin delivered
-- them, for an item that has no full text, abstract or page excerpt (a registry record, a regulator's database row, a safety notice,
-- a feed's own summary). Written with the other text columns (frontierSummaryText), NULL until looked at, '' when there is nothing
-- to read; the entry's own columns and the content hash are untouched. The 导读 and 要点 of such an item are written from it.
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS reader_summary text CHECK (char_length(reader_summary) <= 12000);

CREATE TABLE IF NOT EXISTS evimed_frontier.item_mentions (
  item_id      bigint NOT NULL REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
  entry_id     bigint NOT NULL REFERENCES evimed_frontier.entries(id) ON DELETE CASCADE,
  source_id    text NOT NULL,
  url          text NOT NULL,
  published_at timestamptz(3),
  PRIMARY KEY (item_id, entry_id)
);

CREATE TABLE IF NOT EXISTS evimed_frontier.item_links (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('retraction', 'correction', 'expression-of-concern', 'withdrawal',
                 'preprint-of', 'new-version')),
  from_doi     text NOT NULL,
  to_doi       text NOT NULL,
  from_item_id bigint REFERENCES evimed_frontier.items(id) ON DELETE SET NULL,
  to_item_id   bigint REFERENCES evimed_frontier.items(id) ON DELETE SET NULL,
  asserted_by  text NOT NULL CHECK (asserted_by IN ('crossref', 'pubmed', 'europepmc', 'retraction-watch')),
  noticed_at   timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (kind, from_doi, to_doi)
);
CREATE INDEX IF NOT EXISTS frontier_item_links_to_idx ON evimed_frontier.item_links (lower(to_doi));

CREATE TABLE IF NOT EXISTS evimed_frontier.glossary (
  kind          text NOT NULL CHECK (kind IN ('drug', 'disease', 'org', 'trial', 'method', 'other')),
  term_en       text NOT NULL CHECK (char_length(term_en) BETWEEN 2 AND 200),
  term_zh       text NOT NULL,
  keep_original boolean NOT NULL DEFAULT false,
  origin        text NOT NULL,
  updated_at    timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kind, term_en)
);
CREATE INDEX IF NOT EXISTS frontier_glossary_lower_idx ON evimed_frontier.glossary (lower(term_en));

CREATE TABLE IF NOT EXISTS evimed_frontier.events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       text NOT NULL UNIQUE,
  title_zh        text NOT NULL,
  digest_zh       text,
  latest_zh       text,
  lane            text NOT NULL,
  status          text NOT NULL DEFAULT 'developing' CHECK (status IN ('developing', 'settled')),
  entity_keys     text[] NOT NULL DEFAULT '{}',
  source_count_72h integer NOT NULL DEFAULT 1,
  report_count    integer NOT NULL DEFAULT 1,
  entity_count    integer NOT NULL DEFAULT 1,
  has_primary     boolean NOT NULL DEFAULT false,
  heat            double precision NOT NULL DEFAULT 0,
  heat_updated_at timestamptz(3),
  first_at        timestamptz(3) NOT NULL,
  last_at         timestamptz(3) NOT NULL,
  digest_state    text NOT NULL DEFAULT 'none' CHECK (digest_state IN ('none', 'written', 'stale')),
  digest_revision integer NOT NULL DEFAULT 0,
  merged_into     bigint REFERENCES evimed_frontier.events(id) ON DELETE SET NULL,
  merged_at       timestamptz(3),
  updated_at      timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS frontier_events_recent_idx ON evimed_frontier.events (last_at DESC) WHERE merged_into IS NULL;
CREATE INDEX IF NOT EXISTS frontier_events_hot_idx ON evimed_frontier.events (heat DESC) WHERE merged_into IS NULL AND status = 'developing';
-- fr-events 2026-10-22: the overview's own title (AIHOT story-digest: it names the whole event, never only its latest
-- report); the event is called by it once written, else by its first primary source's title.
ALTER TABLE evimed_frontier.events ADD COLUMN IF NOT EXISTS digest_title_zh text CHECK (char_length(digest_title_zh) <= 60);

CREATE TABLE IF NOT EXISTS evimed_frontier.event_aliases (
  public_id text PRIMARY KEY,
  event_id  bigint NOT NULL REFERENCES evimed_frontier.events(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS evimed_frontier.event_links (
  from_event_id bigint NOT NULL REFERENCES evimed_frontier.events(id) ON DELETE CASCADE,
  to_event_id   bigint NOT NULL REFERENCES evimed_frontier.events(id) ON DELETE CASCADE,
  relation      text NOT NULL CHECK (relation IN ('follows', 'supersedes', 'preprint-of', 'retracted-by', 'corrected-by', 'related')),
  asserted_by   text NOT NULL CHECK (asserted_by IN ('identifier', 'model', 'operator')),
  linked_at     timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (from_event_id, to_event_id, relation),
  CHECK (from_event_id <> to_event_id)
);
CREATE INDEX IF NOT EXISTS frontier_event_links_to_idx ON evimed_frontier.event_links (to_event_id);
CREATE INDEX IF NOT EXISTS frontier_events_entity_idx ON evimed_frontier.events USING gin (entity_keys);

CREATE TABLE IF NOT EXISTS evimed_frontier.event_items (
  event_id  bigint NOT NULL REFERENCES evimed_frontier.events(id) ON DELETE CASCADE,
  item_id   bigint NOT NULL REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
  role      text NOT NULL CHECK (role IN ('primary', 'report', 'background')),
  joined_by text NOT NULL CHECK (joined_by IN ('identifier', 'vector', 'model', 'operator')),
  joined_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event_id, item_id),
  UNIQUE (item_id)
);

CREATE TABLE IF NOT EXISTS evimed_frontier.event_revisions (
  event_id   bigint NOT NULL REFERENCES evimed_frontier.events(id) ON DELETE CASCADE,
  revision   integer NOT NULL,
  digest_zh  text NOT NULL,
  cause      text NOT NULL,
  written_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event_id, revision)
);

CREATE TABLE IF NOT EXISTS evimed_frontier.hot_snapshots (
  taken_at timestamptz(3) PRIMARY KEY,
  ranking  jsonb NOT NULL
);
-- Not in the draft (2026-09-24, plan 2026-09-23 §6.5 #2): each snapshot also
-- records the heat of every event that could be on the list — public id →
-- heat — so the hot list can draw a 24-hour trend from what was measured then.
-- Snapshots taken before it hold '{}', which reads as no history.
ALTER TABLE evimed_frontier.hot_snapshots ADD COLUMN IF NOT EXISTS heats jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS evimed_frontier.dailies (
  day          date PRIMARY KEY,
  window_start timestamptz(3) NOT NULL,
  window_end   timestamptz(3) NOT NULL,
  lead         jsonb NOT NULL,
  sections     jsonb NOT NULL,
  safety       jsonb NOT NULL DEFAULT '[]'::jsonb,
  ai_minute    text,
  markdown     text NOT NULL,
  item_ids     bigint[] NOT NULL,
  model        text NOT NULL,
  cost_cny     numeric(10, 4),
  generated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  finalized_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS evimed_frontier.weeklies (
  week_start date PRIMARY KEY,
  window_start timestamptz(3) NOT NULL,
  window_end timestamptz(3) NOT NULL,
  lead jsonb NOT NULL,
  sections jsonb NOT NULL,
  safety jsonb NOT NULL,
  markdown text NOT NULL,
  item_ids bigint[] NOT NULL,
  generated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);

-- fr-edit 2026-10-22
-- The monthly report (frontierMonthly.mjs): compiled from the month's dailies, one row per month, written once.
CREATE TABLE IF NOT EXISTS evimed_frontier.monthlies (
  month        text PRIMARY KEY CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  window_start timestamptz(3) NOT NULL,
  window_end   timestamptz(3) NOT NULL,
  lead         jsonb NOT NULL,
  overview     text,
  sections     jsonb NOT NULL,
  markdown     text NOT NULL,
  item_ids     bigint[] NOT NULL,
  model        text NOT NULL,
  written      boolean NOT NULL DEFAULT false,
  generated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS evimed_frontier.item_changes (
  seq        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id    bigint NOT NULL,
  op         text NOT NULL CHECK (op IN ('upsert', 'remove')),
  reason     text NOT NULL,
  changed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS frontier_item_changes_retention_idx ON evimed_frontier.item_changes (changed_at);

CREATE TABLE IF NOT EXISTS evimed_frontier.meta (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO evimed_frontier.meta(key, value) VALUES
  ('content_version', '0'::jsonb), ('hot_version', '0'::jsonb), ('daily_version', '0'::jsonb), ('plugin_cursor', '0'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS evimed_frontier.exposure_snapshots (
  token uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  surface text NOT NULL,
  policy_revision_id text NOT NULL,
  candidate_ids jsonb NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS frontier_exposure_snapshots_time_idx ON evimed_frontier.exposure_snapshots(created_at);
CREATE TABLE IF NOT EXISTS evimed_frontier.exposures (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  surface text NOT NULL,
  policy_revision_id text NOT NULL,
  items jsonb NOT NULL,
  candidate_ids jsonb NOT NULL,
  exposed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS frontier_exposure_user_time_idx ON evimed_frontier.exposures(user_id, exposed_at);
-- The retention pass deletes by age across readers (frontierWorker.cleanup).
CREATE INDEX IF NOT EXISTS frontier_exposure_retention_idx ON evimed_frontier.exposures(exposed_at);

CREATE TABLE IF NOT EXISTS evimed_frontier.user_state (
  user_id    text NOT NULL REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  item_id    bigint NOT NULL REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
  starred_at timestamptz(3),
  hidden_at  timestamptz(3),
  read_at    timestamptz(3),
  PRIMARY KEY (user_id, item_id)
);
CREATE INDEX IF NOT EXISTS frontier_user_state_starred_idx
  ON evimed_frontier.user_state (user_id, starred_at DESC) WHERE starred_at IS NOT NULL;

${FRONTIER_EVENT_READING_SQL}

CREATE TABLE IF NOT EXISTS evimed_frontier.user_follows (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    text NOT NULL REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('topic', 'specialty', 'drug', 'source', 'event', 'tag', 'query')),
  key        text NOT NULL,
  label      text NOT NULL,
  muted      boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (user_id, kind, key)
);

CREATE TABLE IF NOT EXISTS evimed_frontier.user_profiles (
  user_id     text PRIMARY KEY REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  specialties text[] NOT NULL DEFAULT '{}',
  phrases     jsonb NOT NULL DEFAULT '[]'::jsonb,
  for_you     jsonb,
  computed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  for_you_at  timestamptz(3)
);

CREATE TABLE IF NOT EXISTS evimed_frontier.user_prefs (
  user_id       text PRIMARY KEY REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  state_version bigint NOT NULL DEFAULT 0,
  last_seen_at  timestamptz(3),
  last_push_day date
);
-- Not in the draft (2026-09-24): what keeps 与我相关 fresh. A reader's action
-- or a new question moves inputs_version; a profile records the version it
-- was computed from and a mark of the memory it read (count, versions, latest
-- change), so a change of either makes it due at the next round instead of
-- the next day. for_you_seen_at is when the reader last opened the block:
-- those waiting on it are computed first.
ALTER TABLE evimed_frontier.user_profiles ADD COLUMN IF NOT EXISTS inputs_version bigint NOT NULL DEFAULT 0;
ALTER TABLE evimed_frontier.user_profiles ADD COLUMN IF NOT EXISTS computed_inputs_version bigint NOT NULL DEFAULT 0;
ALTER TABLE evimed_frontier.user_profiles ADD COLUMN IF NOT EXISTS memory_mark text;
ALTER TABLE evimed_frontier.user_prefs ADD COLUMN IF NOT EXISTS for_you_seen_at timestamptz(3);
-- ct-track 2026-10-24: the onboarding answer of 与我相关 — the reader's role, one to three specialties, up to ten interests (tag
-- slugs or entity keys) — and when it was given or skipped (frontierProfiles.mjs prefs). Roles, specialties and interests are
-- checked in code against @evimed/domain, as the schema's other closed words are.
ALTER TABLE evimed_frontier.user_prefs ADD COLUMN IF NOT EXISTS role text;
ALTER TABLE evimed_frontier.user_prefs ADD COLUMN IF NOT EXISTS specialties text[] NOT NULL DEFAULT '{}';
ALTER TABLE evimed_frontier.user_prefs ADD COLUMN IF NOT EXISTS interests text[] NOT NULL DEFAULT '{}';
ALTER TABLE evimed_frontier.user_prefs ADD COLUMN IF NOT EXISTS onboarded_at timestamptz(3);
ALTER TABLE evimed_frontier.user_prefs ADD COLUMN IF NOT EXISTS onboarding_skipped_at timestamptz(3);

-- 2026-10-23: a reader may follow a tag. The kind list was an inline CHECK, which ADD/CREATE ... IF NOT EXISTS never changes on
-- a deployed database: it is replaced where it does not name the new kind yet.
DO $frontier_follow_kinds$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'evimed_frontier.user_follows'::regclass AND conname = 'user_follows_kind_check'
             AND pg_get_constraintdef(oid) NOT LIKE '%''tag''%') THEN
    ALTER TABLE evimed_frontier.user_follows DROP CONSTRAINT user_follows_kind_check;
    ALTER TABLE evimed_frontier.user_follows ADD CONSTRAINT user_follows_kind_check
      CHECK (kind IN ('topic', 'specialty', 'drug', 'source', 'event', 'tag'));
  END IF;
END
$frontier_follow_kinds$;

-- The tag tree (frontierTags.mjs, owner 2026-10-23). A merged tag keeps its rows and links; merged_into names the tag that stands
-- for it. Kinds and states are closed here because nothing outside this module writes them.
CREATE TABLE IF NOT EXISTS evimed_frontier.tags (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug         text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  name_en      text CHECK (name_en IS NULL OR char_length(name_en) <= 200),
  kind         text CHECK (kind IS NULL OR kind IN ('disease', 'drug', 'drug-class', 'therapy', 'technology', 'method', 'concept', 'population', 'policy')),
  specialties  text[] NOT NULL DEFAULT '{}',
  broader_id   bigint REFERENCES evimed_frontier.tags(id) ON DELETE SET NULL,
  mesh_ui      text,
  state        text NOT NULL CHECK (state IN ('candidate', 'active', 'dormant', 'merged', 'rejected')),
  merged_into  bigint REFERENCES evimed_frontier.tags(id) ON DELETE SET NULL,
  origin       text NOT NULL CHECK (origin IN ('seed', 'model', 'split')),
  created_at   timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  state_at     timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  judged_at    timestamptz(3)
);
CREATE INDEX IF NOT EXISTS frontier_tags_state_idx ON evimed_frontier.tags (state);
CREATE INDEX IF NOT EXISTS frontier_tags_merged_idx ON evimed_frontier.tags (merged_into) WHERE merged_into IS NOT NULL;
CREATE TABLE IF NOT EXISTS evimed_frontier.tag_aliases (
  key     text PRIMARY KEY,
  tag_id  bigint NOT NULL REFERENCES evimed_frontier.tags(id) ON DELETE CASCADE,
  alias   text NOT NULL CHECK (char_length(alias) <= 200),
  origin  text NOT NULL CHECK (origin IN ('seed', 'model', 'mesh', 'merge', 'judge'))
);
CREATE INDEX IF NOT EXISTS frontier_tag_aliases_tag_idx ON evimed_frontier.tag_aliases (tag_id);
CREATE TABLE IF NOT EXISTS evimed_frontier.item_tags (
  item_id  bigint NOT NULL REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
  tag_id   bigint NOT NULL REFERENCES evimed_frontier.tags(id) ON DELETE CASCADE,
  rank     smallint NOT NULL,
  origin   text NOT NULL CHECK (origin IN ('edit', 'retag', 'split')),
  PRIMARY KEY (item_id, tag_id)
);
CREATE INDEX IF NOT EXISTS frontier_item_tags_tag_idx ON evimed_frontier.item_tags (tag_id, item_id);
CREATE TABLE IF NOT EXISTS evimed_frontier.tag_changes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  action     text NOT NULL CHECK (action IN ('promote', 'merge', 'reject', 'dormant', 'wake', 'split', 'undo')),
  tag_id     bigint NOT NULL REFERENCES evimed_frontier.tags(id) ON DELETE CASCADE,
  other_id   bigint REFERENCES evimed_frontier.tags(id) ON DELETE SET NULL,
  before     jsonb,
  after      jsonb,
  reason     text,
  undone_at  timestamptz(3)
);
CREATE INDEX IF NOT EXISTS frontier_tag_changes_at_idx ON evimed_frontier.tag_changes (at DESC);
-- tag_version: the tagging the item has (frontierTags FRONTIER_TAG_VERSION); null = tagged before the tree, so tagged again.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS tag_version smallint;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS tag_claim_until timestamptz(3);
CREATE INDEX IF NOT EXISTS frontier_items_untagged_idx ON evimed_frontier.items (timeline_at DESC)
  WHERE state = 'published' AND tag_version IS NULL;

-- 2026-10-23: thirty specialties. A retired key is read as its successor or as nothing (@evimed/domain FRONTIER_SPECIALTY_RETIRED);
-- what is stored is moved once, so no reader, filter or follow meets one.
UPDATE evimed_frontier.items SET specialties = array_remove(array_remove(array_replace(specialties, 'surgery-anesthesia', 'general-surgery'), 'geriatrics'), 'public-health')
  WHERE specialties && ARRAY['surgery-anesthesia', 'geriatrics', 'public-health']::text[];
UPDATE evimed_frontier.user_profiles SET specialties = array_remove(array_remove(array_replace(specialties, 'surgery-anesthesia', 'general-surgery'), 'geriatrics'), 'public-health')
  WHERE specialties && ARRAY['surgery-anesthesia', 'geriatrics', 'public-health']::text[];
DELETE FROM evimed_frontier.user_follows f WHERE f.kind = 'specialty' AND f.key = 'surgery-anesthesia'
  AND EXISTS (SELECT 1 FROM evimed_frontier.user_follows g WHERE g.user_id = f.user_id AND g.kind = 'specialty' AND g.key = 'general-surgery');
UPDATE evimed_frontier.user_follows SET key = 'general-surgery', label = '普通外科' WHERE kind = 'specialty' AND key = 'surgery-anesthesia';
DELETE FROM evimed_frontier.user_follows WHERE kind = 'specialty' AND key IN ('geriatrics', 'public-health');

-- c2-base 2026-10-25: hot-event topics (@evimed/domain frontierTopics.mjs) — a public hot event's general medical question,
-- written as the question; the event as one attributed line; the reports and evidence the lead triggers found for it, and its
-- overview. group_key is the normalised key a re-sighting of the same event is recognised by; subject_names are the people
-- or bodies the event names, kept so code can hold them out of evidence queries and titles, and never served to a reader.
CREATE TABLE IF NOT EXISTS evimed_frontier.topics (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id         text NOT NULL UNIQUE CHECK (public_id ~ '^[a-z0-9]{12,32}$'),
  group_key         text NOT NULL UNIQUE CHECK (char_length(group_key) BETWEEN 1 AND 200),
  title_zh          text NOT NULL CHECK (char_length(title_zh) BETWEEN 1 AND 60),
  question_zh       text NOT NULL CHECK (char_length(question_zh) BETWEEN 1 AND 160),
  peg_zh            text CHECK (char_length(peg_zh) <= 200),
  peg_source        jsonb,
  domain            text NOT NULL,
  entity_keys       text[] NOT NULL DEFAULT '{}',
  subject_names     text[] NOT NULL DEFAULT '{}',
  boards            jsonb NOT NULL DEFAULT '[]'::jsonb,
  surge             boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  first_seen_at     timestamptz(3) NOT NULL,
  accepted_at       timestamptz(3) NOT NULL,
  closed_at         timestamptz(3),
  queries           jsonb NOT NULL DEFAULT '{}'::jsonb,
  waves             jsonb NOT NULL DEFAULT '[]'::jsonb,
  overview_zh       text CHECK (char_length(overview_zh) <= 800),
  overview_refs     jsonb,
  overview_basis    text,
  overview_at       timestamptz(3),
  programme_state   text CHECK (programme_state IN ('queued', 'taken', 'card', 'skipped')),
  programme_card_id text,
  programme_at      timestamptz(3),
  updated_at        timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS frontier_topics_recent_idx ON evimed_frontier.topics (status, accepted_at DESC);
CREATE TABLE IF NOT EXISTS evimed_frontier.topic_items (
  topic_id  bigint NOT NULL REFERENCES evimed_frontier.topics(id) ON DELETE CASCADE,
  item_id   bigint NOT NULL REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
  role      text NOT NULL CHECK (role IN ('report', 'evidence', 'background')),
  via       text NOT NULL CHECK (via IN ('lead', 'corpus')),
  added_at  timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (topic_id, item_id)
);
CREATE INDEX IF NOT EXISTS frontier_topic_items_item_idx ON evimed_frontier.topic_items (item_id);
-- c2-base 2026-10-25: why a reader hid an item, when they said (@evimed/domain FRONTIER_HIDE_REASONS); null = no reason given.
ALTER TABLE evimed_frontier.user_state ADD COLUMN IF NOT EXISTS hidden_reason text
  CHECK (hidden_reason IN ('not-relevant', 'already-seen', 'low-quality', 'promotional', 'not-my-specialty', 'source'));
-- c3-base 2026-10-25: 精选 calibration, study facts, ask questions, trackers, typed watches, congress recaps (round c3).
-- A rare practice-changing label with its one-line reason, admitted in code (c3-select).
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS practice_changing boolean NOT NULL DEFAULT false;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS practice_zh text CHECK (char_length(practice_zh) <= 200);
-- What a study item's source says (design, size, population, comparator, primary endpoint and its direction), each field anchored
-- by a verbatim quote that code found in the source (c3-faith); read by the faithfulness check and the score ceilings.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS study_facts jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS study_facts_version text;
-- Up to three questions a reader may ask about the item, each opening the conversation with the item as its origin (c3-ask).
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS ask_zh jsonb;
-- The tracker record of an approval or a guideline (agency, drug, indication, kind; body, key recommendations), anchored like
-- study_facts (c3-track).
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS track_facts jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS track_facts_version text;
-- When the re-clustering sweep last compared an event with its neighbours (c3-cluster).
ALTER TABLE evimed_frontier.events ADD COLUMN IF NOT EXISTS recluster_checked_at timestamptz(3);
-- A reader may follow something they typed (a drug, a trial, a question): kind query, its parsed form in query, and when the
-- reader last opened that follow, which the new-item counts are counted from (c3-watch).
ALTER TABLE evimed_frontier.user_follows ADD COLUMN IF NOT EXISTS query jsonb;
ALTER TABLE evimed_frontier.user_follows ADD COLUMN IF NOT EXISTS seen_at timestamptz(3);
DO $frontier_follow_kinds_query$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'evimed_frontier.user_follows'::regclass AND conname = 'user_follows_kind_check'
             AND pg_get_constraintdef(oid) NOT LIKE '%''query''%') THEN
    ALTER TABLE evimed_frontier.user_follows DROP CONSTRAINT user_follows_kind_check;
    ALTER TABLE evimed_frontier.user_follows ADD CONSTRAINT user_follows_kind_check
      CHECK (kind IN ('topic', 'specialty', 'drug', 'source', 'event', 'tag', 'query'));
  END IF;
END
$frontier_follow_kinds_query$;
-- The published items a typed follow matched, once each, with the score that matched them (c3-watch).
CREATE TABLE IF NOT EXISTS evimed_frontier.follow_matches (
  follow_id  bigint NOT NULL REFERENCES evimed_frontier.user_follows(id) ON DELETE CASCADE,
  item_id    bigint NOT NULL REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
  score      real,
  matched_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (follow_id, item_id)
);
CREATE INDEX IF NOT EXISTS frontier_follow_matches_follow_idx ON evimed_frontier.follow_matches (follow_id, matched_at DESC);
CREATE INDEX IF NOT EXISTS frontier_follow_matches_item_idx ON evimed_frontier.follow_matches (item_id);
-- c3-watch 2026-10-25
-- How far a typed follow's items have been looked at (a scan starts a little before it), and when a daily notice named a match.
ALTER TABLE evimed_frontier.user_follows ADD COLUMN IF NOT EXISTS matched_through timestamptz(3);
ALTER TABLE evimed_frontier.follow_matches ADD COLUMN IF NOT EXISTS notified_at timestamptz(3);
CREATE INDEX IF NOT EXISTS frontier_user_follows_query_idx ON evimed_frontier.user_follows (matched_through NULLS FIRST) WHERE kind = 'query';
-- One congress day's recap (@evimed/domain frontier-congresses.json ids), written from that day's items with numbers checked (c3-track).
CREATE TABLE IF NOT EXISTS evimed_frontier.congress_recaps (
  congress_id  text NOT NULL CHECK (congress_id ~ '^[a-z0-9-]{3,80}$'),
  day          date NOT NULL,
  recap_zh     text CHECK (char_length(recap_zh) <= 2000),
  refs         jsonb NOT NULL DEFAULT '[]'::jsonb,
  item_ids     bigint[] NOT NULL DEFAULT '{}',
  model        text,
  cost_cny     numeric(10, 4),
  generated_at timestamptz(3),
  PRIMARY KEY (congress_id, day)
);
-- c3-primary 2026-10-25: a top journal's research paper with no text of its own is read through the published reports of it. The text
-- is the reports' words under their source names (item_texts.reader_reports, the last of the reader texts), the reports it was made
-- from are listed in reader_reports_refs, and items.primary_checked_at is when the paper was last looked at for reports.
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS reader_reports text CHECK (char_length(reader_reports) <= 12000);
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS reader_reports_refs jsonb;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS primary_checked_at timestamptz(3);

-- c3-ask 2026-10-25: the text (its settled hash) and the instructions the questions were written from, and when, so a changed text
-- or a changed prompt writes them again and an item with no good question is not asked about twice.
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS ask_basis text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS ask_version text;
ALTER TABLE evimed_frontier.items ADD COLUMN IF NOT EXISTS ask_at timestamptz(3);

-- db-load 2026-11-12: the pipeline's claim queries asked, every five seconds and per worker, which items' settled reader text is
-- the best text they hold. Answering from item_texts meant reading its 500 MB of TOAST (body_text, reader_tidy) for every row, six
-- queries over: the host's CPU. The answer is now two small columns kept by a trigger whenever one of the six inputs is written:
-- reader_ready_source is reader_tidy->>'source' when that is the best reader text (frontierReaderText's order), else NULL, and
-- reader_ready_sha is reader_tidy->>'sha' under the same condition; a row with a tidy that is not for its best text holds '' there, so
-- the start-up backfill (rows that predate the trigger: reader_tidy set, reader_ready_sha NULL) never takes it again. No query writes them.
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS reader_ready_source text;
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS reader_ready_sha text;
-- reader_best_source is the best text the row holds, whether or not it was tidied: 'body', 'abstract', 'excerpt', 'summary',
-- 'reports', or '' for none (never NULL once the trigger has seen the row). The claims that asked whether a text is empty
-- (btrim over body_text, abstract_raw, body_excerpt: the TOAST again) read it instead (production 2026-11-12: the reader-summary
-- claim, every batch, 1-2 s with two parallel workers).
ALTER TABLE evimed_frontier.item_texts ADD COLUMN IF NOT EXISTS reader_best_source text;
CREATE OR REPLACE FUNCTION evimed_frontier.item_texts_reader_ready() RETURNS trigger AS $fn$
DECLARE best text;
BEGIN
  best := CASE WHEN btrim(coalesce(NEW.body_text, '')) <> '' THEN 'body' WHEN btrim(coalesce(NEW.abstract_raw, '')) <> '' THEN 'abstract'
    WHEN btrim(coalesce(NEW.body_excerpt, '')) <> '' THEN 'excerpt' WHEN btrim(coalesce(NEW.reader_summary, '')) <> '' THEN 'summary'
    WHEN btrim(coalesce(NEW.reader_reports, '')) <> '' THEN 'reports' END;
  NEW.reader_best_source := coalesce(best, '');
  IF NEW.reader_tidy IS NOT NULL AND NEW.reader_tidy->>'source' = best THEN
    NEW.reader_ready_source := best;
    NEW.reader_ready_sha := NEW.reader_tidy->>'sha';
  ELSE
    NEW.reader_ready_source := NULL;
    NEW.reader_ready_sha := CASE WHEN NEW.reader_tidy IS NULL THEN NULL ELSE '' END;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DO $fn$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'item_texts_reader_ready' AND tgrelid = 'evimed_frontier.item_texts'::regclass) THEN
    CREATE TRIGGER item_texts_reader_ready BEFORE INSERT OR UPDATE OF body_text, abstract_raw, body_excerpt, reader_summary, reader_reports, reader_tidy
      ON evimed_frontier.item_texts FOR EACH ROW EXECUTE FUNCTION evimed_frontier.item_texts_reader_ready();
  END IF;
END $fn$;
-- The tidy step's claim looks for texts with no verdict; the older partial index above never matched its predicate.
CREATE INDEX IF NOT EXISTS frontier_item_texts_untidied_idx ON evimed_frontier.item_texts (item_id) WHERE reader_tidy IS NULL;
-- The reader-summary step's few rows: no summary yet and no full text, abstract or excerpt.
CREATE INDEX IF NOT EXISTS frontier_item_texts_summary_owed_idx ON evimed_frontier.item_texts (item_id)
  WHERE reader_summary IS NULL AND reader_best_source IN ('reports', '');
-- Every item's text and genre is read through its entry (the pipeline's item context, once per processing step): an item's newest entry.
CREATE INDEX IF NOT EXISTS frontier_entries_item_idx ON evimed_frontier.entries (item_id, revision DESC, id DESC) WHERE item_id IS NOT NULL;
-- The owed-edit claim: the few published items no edit has been written for.
CREATE INDEX IF NOT EXISTS frontier_items_owed_edit_idx ON evimed_frontier.items (id) WHERE state = 'published' AND editor_version IS NULL;
-- The zones' incremental scan admits an item that became visible OR changed since its last look; the second leg had no index.
CREATE INDEX IF NOT EXISTS frontier_items_updated_idx ON evimed_frontier.items (updated_at) WHERE state = 'published';
-- Polling queries of the pipeline, measured on production 2026-12-11 (six of them held two of the host's four CPUs all day). Each index
-- matches the predicate of the query it is named after, so the query reads the few rows that can match and no more.
-- #reviveDroppedPrimaries: a dropped no-text entry is 1,764 of 308,893 rows; the parallel bitmap scan read 38,737 buffers to return none.
CREATE INDEX IF NOT EXISTS frontier_entries_revive_primary_idx ON evimed_frontier.entries (first_seen_at DESC)
  WHERE state = 'dropped' AND state_reason = 'no-text' AND item_id IS NOT NULL;
-- #primaryReports claim: the three states it takes with a DOI (the queue index covers only screened and scored, so failed forced a scan).
CREATE INDEX IF NOT EXISTS frontier_items_primary_claim_idx ON evimed_frontier.items (first_seen_at DESC)
  WHERE state IN ('screened', 'scored', 'failed') AND doi IS NOT NULL;
-- #postPictures claim: a post with pictures, newest first; the expressions are those of the query, so its predicate implies this one.
CREATE INDEX IF NOT EXISTS frontier_items_post_pictures_idx ON evimed_frontier.items ((coalesce(visible_at, first_seen_at)) DESC, id DESC)
  WHERE jsonb_typeof(media) = 'array' AND jsonb_array_length(media) > 0;
-- metricsSnapshot: entries by state, answered from the index alone.
CREATE INDEX IF NOT EXISTS frontier_entries_state_idx ON evimed_frontier.entries (state);

${FRONTIER_INTERACTIONS_SQL}
`;
}

/**
 * The installed version of an extension, installing it first when this role
 * may. A role without CREATE on the database cannot, and that is the host
 * migration's job: until then the leg that needs it is skipped, not failed.
 * @param {any} client @param {"vector" | "pg_trgm"} name
 * @returns {Promise<string | null>}
 */
async function ensureExtension(client, name) {
  const found = await client.query("SELECT default_version, installed_version FROM pg_available_extensions WHERE name=$1", [name]);
  const row = found.rows[0];
  if (!row) return null;
  if (!row.installed_version) {
    await client.query("SAVEPOINT frontier_extension");
    try {
      await client.query(`CREATE EXTENSION IF NOT EXISTS ${name === "vector" ? "vector" : "pg_trgm"}`);
      await client.query("RELEASE SAVEPOINT frontier_extension");
    } catch {
      // Refused for want of privilege: the leg waits for the host migration.
      await client.query("ROLLBACK TO SAVEPOINT frontier_extension");
      return null;
    }
  }
  const installed = await client.query("SELECT extversion FROM pg_extension WHERE extname=$1", [name]);
  return installed.rows[0]?.extversion ?? null;
}

/** `0.8.6` → [0, 8, 6]; a version this cannot read compares lowest.
 * @param {string | null} version */
function versionParts(version) {
  return String(version ?? "").split(".").map((part) => Number.parseInt(part, 10) || 0);
}

/** @param {string | null} version @param {number} major @param {number} minor */
function atLeast(version, major, minor) {
  const [have, haveMinor] = versionParts(version);
  return have > major || (have === major && haveMinor >= minor);
}

/**
 * The vector table, in the element type this pgvector supports best.
 *
 * An existing column of the pin's width keeps its type whatever it is — a
 * pgvector upgraded under a populated `vector` column must not strand the rows
 * in it, and the index is always built with the operator class of the column
 * actually there. A column of another width is emptied and replaced.
 * @param {any} client @param {number} dimension @param {boolean} halfvecSupported
 * @returns {Promise<"halfvec" | "vector">}
 */
async function ensureVectorTable(client, dimension, halfvecSupported) {
  const preferred = /** @type {"halfvec" | "vector"} */ (halfvecSupported ? "halfvec" : "vector");
  await client.query(`CREATE TABLE IF NOT EXISTS evimed_frontier.item_vectors (
    item_id     bigint PRIMARY KEY REFERENCES evimed_frontier.items(id) ON DELETE CASCADE,
    model_key   text NOT NULL,
    embedding   ${preferred}(${dimension}) NOT NULL,
    embedded_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
  )`);
  const column = await client.query(`SELECT t.typname, a.atttypmod FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
    WHERE a.attrelid='evimed_frontier.item_vectors'::regclass AND a.attname='embedding' AND NOT a.attisdropped`);
  /** @type {"halfvec" | "vector"} */
  let type = column.rows[0]?.typname === "halfvec" ? "halfvec" : "vector";
  if (!column.rowCount || column.rows[0].atttypmod !== dimension) {
    // Vectors of another width cannot be compared with a new query's; they are
    // derived, so they are dropped and the worker embeds again.
    await client.query("DROP INDEX IF EXISTS evimed_frontier.frontier_item_vectors_hnsw_idx");
    await client.query("DELETE FROM evimed_frontier.item_vectors");
    await client.query("ALTER TABLE evimed_frontier.item_vectors DROP COLUMN IF EXISTS embedding");
    await client.query(`ALTER TABLE evimed_frontier.item_vectors ADD COLUMN embedding ${preferred}(${dimension}) NOT NULL`);
    type = preferred;
  }
  await client.query(`CREATE INDEX IF NOT EXISTS frontier_item_vectors_hnsw_idx
    ON evimed_frontier.item_vectors USING hnsw (embedding ${type}_cosine_ops)`);
  return type;
}

/** The seed of the tag tree (frontierTags.mjs), read once per process when the table is empty. */
let tagSeed = /** @type {ReturnType<typeof frontierTagSeedRows> | null} */ (null);

/**
 * Load the tag tree's seed into an empty `tags` table, in the migration's transaction: once, on the first start of a release that
 * has the tree — a table with any row (a seed already loaded, or tags grown since) is never touched again.
 * @param {any} client
 */
async function seedFrontierTags(client) {
  const present = await client.query("SELECT EXISTS (SELECT 1 FROM evimed_frontier.tags) AS present");
  if (present.rows[0]?.present) return;
  tagSeed ??= frontierTagSeedRows(JSON.parse(readFileSync(new URL("./frontierTagSeed.json", import.meta.url), "utf8")));
  const rows = tagSeed;
  await client.query(`INSERT INTO evimed_frontier.tags (slug, name, name_en, kind, specialties, mesh_ui, state, origin)
    SELECT r.slug, r.name, r.name_en, r.kind, r.specialties, r.mesh_ui, r.state, 'seed'
    FROM jsonb_to_recordset($1::jsonb) AS r(slug text, name text, name_en text, kind text, specialties text[], mesh_ui text, state text)`,
  [JSON.stringify(rows.map((row) => ({ slug: row.slug, name: row.name, name_en: row.nameEn, kind: row.kind, specialties: row.specialties,
    mesh_ui: row.meshUi, state: row.state })))]);
  await client.query(`UPDATE evimed_frontier.tags t SET broader_id = b.id
    FROM jsonb_to_recordset($1::jsonb) AS r(slug text, broader text) JOIN evimed_frontier.tags b ON b.slug = r.broader
    WHERE t.slug = r.slug`, [JSON.stringify(rows.filter((row) => row.broader).map((row) => ({ slug: row.slug, broader: row.broader })))]);
  // Every spelling once: the name, the English name, then the aliases; the first tag to claim a key keeps it.
  const aliases = new Map();
  for (const row of rows) {
    for (const [alias, origin] of /** @type {Array<[string | null, string]>} */ ([[row.name, "seed"], [row.nameEn, "mesh"], ...row.aliases.map((spelling) => /** @type {[string, string]} */ ([spelling, /[\p{Script=Han}]/u.test(spelling) ? "seed" : "mesh"]))])) {
      if (!alias) continue;
      const key = tagKey(alias);
      if (key && !aliases.has(key)) aliases.set(key, { key, slug: row.slug, alias: alias.slice(0, 200), origin });
    }
  }
  await client.query(`INSERT INTO evimed_frontier.tag_aliases (key, tag_id, alias, origin)
    SELECT r.key, t.id, r.alias, r.origin FROM jsonb_to_recordset($1::jsonb) AS r(key text, slug text, alias text, origin text)
    JOIN evimed_frontier.tags t ON t.slug = r.slug ON CONFLICT (key) DO NOTHING`, [JSON.stringify([...aliases.values()])]);
  // The tree moved: every process's vocabulary reloads (written without reading the answer back, as the rest of the migration is).
  await client.query(`INSERT INTO evimed_frontier.meta (key, value, updated_at) VALUES ($1, '1'::jsonb, clock_timestamp())
    ON CONFLICT (key) DO UPDATE SET value = to_jsonb(CASE WHEN jsonb_typeof(evimed_frontier.meta.value) = 'number'
      THEN (evimed_frontier.meta.value #>> '{}')::bigint ELSE 0 END + 1), updated_at = clock_timestamp()`, [FRONTIER_META_KEYS.tagsVersion]);
}

/**
 * Give every published item the current rule of `timeline_at` (`frontierTimelineAt`, written here in SQL), once: the `meta` key
 * `timeline_rule` says which rule the stored values were last decided by, and a value that is not `FRONTIER_TIMELINE_RULE` means
 * they were decided by an older one. One UPDATE moves only the rows whose value changes, the key is stored, and the content
 * version moves once when a row did — an empty database, or one the rule already ran on, changes nothing. No `item_changes` row
 * is written: the feed's notices and the evolution reader take one per item as news, and a moved axis is not news.
 *
 * - `instant`: the source's instant, or `visible_at` when the source's is later (`LEAST` ignores a missing date, which
 *   leaves `visible_at`, as the rule says for no usable date).
 * - `day`: `LEAST(visible_at, the last millisecond of the stated day in the feed's zone)`, the stated day being the UTC date
 *   of `published_at` (every such date is stored at UTC midnight).
 * - anything else (`inferred`): `visible_at`.
 * @param {any} client
 */
export async function backfillTimelineRule(client) {
  const stored = (await client.query("SELECT value FROM evimed_frontier.meta WHERE key = $1", [FRONTIER_META_KEYS.timelineRule])).rows[0]?.value;
  if (metaNumber(stored) === FRONTIER_TIMELINE_RULE) return;
  const moved = await client.query(`UPDATE evimed_frontier.items i SET timeline_at = r.at
    FROM (SELECT id, CASE date_precision
        WHEN 'instant' THEN LEAST(published_at, visible_at)
        WHEN 'day' THEN LEAST(visible_at, (((published_at AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE $1::text) - interval '1 millisecond')
        ELSE visible_at END AS at
      FROM evimed_frontier.items WHERE state = 'published' AND visible_at IS NOT NULL) r
    WHERE i.id = r.id AND r.at IS NOT NULL AND i.timeline_at IS DISTINCT FROM r.at`, [FRONTIER_FEED_TIME_ZONE]);
  // An event's span is its visible members' first and last `timeline_at` (`FrontierEvents#refresh`), which only a joining report
  // recomputes: the moved axis is given to every event here, or a settled one would keep a first report its own reports contradict.
  if ((moved.rowCount ?? 0) > 0) {
    await client.query(`UPDATE evimed_frontier.events e SET first_at = m.first_at, last_at = m.last_at, updated_at = clock_timestamp()
      FROM (SELECT ei.event_id, min(i.timeline_at) AS first_at, max(i.timeline_at) AS last_at
          FROM evimed_frontier.event_items ei
          JOIN evimed_frontier.items i ON i.id = ei.item_id AND i.state = 'published'
          JOIN evimed_frontier.sources s ON s.id = i.primary_source_id AND s.enabled
          GROUP BY ei.event_id) m
      WHERE e.id = m.event_id AND (e.first_at IS DISTINCT FROM m.first_at OR e.last_at IS DISTINCT FROM m.last_at)`);
  }
  await client.query(`INSERT INTO evimed_frontier.meta (key, value, updated_at) VALUES ($1, to_jsonb($2::integer), clock_timestamp())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`, [FRONTIER_META_KEYS.timelineRule, FRONTIER_TIMELINE_RULE]);
  if ((moved.rowCount ?? 0) > 0) await bumpFrontierVersion(client);
}

/**
 * Rows written before the `item_texts_reader_ready` trigger computed them: every row whose `reader_best_source` is still NULL, a
 * thousand at a time, each its own statement. Every row it touches leaves with a best source ('' for none), so a later start finds none.
 * @param {any} database
 */
async function backfillReaderReady(database) {
  let after = 0;
  for (;;) {
    const done = await database.query(`WITH batch AS (
        SELECT item_id FROM evimed_frontier.item_texts
        WHERE item_id > $1 AND reader_best_source IS NULL
        ORDER BY item_id LIMIT 1000)
      UPDATE evimed_frontier.item_texts t SET reader_tidy = t.reader_tidy FROM batch WHERE t.item_id = batch.item_id
      RETURNING t.item_id`, [after]);
    if (!done.rows.length) return;
    after = done.rows.reduce((/** @type {number} */ top, /** @type {any} */ row) => Math.max(top, Number(row.item_id)), after);
  }
}

/**
 * Create or bring up to date the frontier schema, and say which search legs it
 * supports.
 *
 * Idempotent and serialized by an advisory lock, like every other schema this
 * control plane owns; cached per database and dimension, so every caller may
 * call it before its first query.
 *
 * @param {any} database a `ControlPlaneDatabase`
 * @param {{ dimension: number }} options the embedding width (the pin's)
 * @returns {Promise<{ vector: boolean, halfvec: boolean, vectorVersion: string | null, iterativeScan: boolean, trigram: boolean }>}
 */
export async function migrateFrontier(database, { dimension }) {
  if (!Number.isSafeInteger(dimension) || dimension < 1 || dimension > 4000) throw new TypeError("The embedding dimension is invalid.");
  const cached = migrations.get(database);
  if (cached?.dimension === dimension) return cached.attempt;
  const attempt = database.transaction(async (/** @type {any} */ client) => {
    await raiseMigrationBounds(database, client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-frontier-v1'))");
    const ddl = sql();
    await client.query(ddl);
    await seedFrontierTags(client);
    await backfillTimelineRule(client);
    await client.query(EVIDENCE_ZONE_SQL);
    await client.query(EVIDENCE_ZONE_TOPICS_SQL);
    await client.query(EVIDENCE_CARD_MATCHES_SQL);
    // A word added to one of the feed's list CHECKs reaches a database that already has the table (E7 C-15); the evidence zones' own
    // tables are refreshed by their module, and the zone topics this migration runs are refreshed here.
    await refreshVocabularyChecks(client, ddl, "evimed_frontier");
    await refreshVocabularyChecks(client, EVIDENCE_CARD_MATCHES_SQL, "evimed_frontier");
    await refreshVocabularyChecks(client, EVIDENCE_ZONE_TOPICS_SQL, "evimed_frontier");
    const trigramVersion = await ensureExtension(client, "pg_trgm");
    if (trigramVersion) {
      await client.query(`CREATE INDEX IF NOT EXISTS frontier_items_title_trgm_idx
        ON evimed_frontier.items USING gin ((title_raw || ' ' || coalesce(title_zh, '')) gin_trgm_ops)`);
    }
    const vectorVersion = await ensureExtension(client, "vector");
    // HNSW itself arrived in 0.5; below that there is no index to search by,
    // and a sequential cosine scan over a year of items is not a search leg.
    const vectorUsable = Boolean(vectorVersion) && atLeast(vectorVersion, 0, 5);
    const type = vectorUsable ? await ensureVectorTable(client, dimension, atLeast(vectorVersion, 0, 7)) : null;
    return {
      vector: vectorUsable,
      halfvec: type === "halfvec",
      vectorVersion,
      // 0.8 added iterative index scans, which is what keeps a filtered
      // nearest-neighbour search from returning fewer rows than asked for.
      iterativeScan: vectorUsable && atLeast(vectorVersion, 0, 8),
      trigram: Boolean(trigramVersion),
    };
  });
  migrations.set(database, { dimension, attempt });
  let capabilities;
  try { capabilities = await attempt; }
  catch (error) { migrations.delete(database); throw error; }
  // The backfill runs after the schema transaction (which holds item_texts exclusively) and behind it: the first start after the trigger
  // reads the settled texts once (tens of seconds on production's 500 MB), and no page waits for that. Until a row is filled the
  // pipeline's claims pass it by, as they pass by an item whose text is not settled; a failed backfill is retried at the next start.
  if (!readerReadyBackfills.has(database)) {
    readerReadyBackfills.set(database, backfillReaderReady(database).catch((/** @type {any} */ error) => {
      process.stderr.write(`frontier reader-ready backfill: ${String(error?.code ?? error?.message ?? error).slice(0, 120)}\n`);
    }));
  }
  return capabilities;
}

/** The start-up backfill of the reader-ready columns for this database, once it has settled (for tests and operators).
 * @param {any} database */
export async function frontierReaderReadyBackfilled(database) { await readerReadyBackfills.get(database); }

/**
 * A `meta` counter as a number, whatever shape an older writer left it in: a
 * JSON number, a numeric string, or nothing. Anything else reads as 0 rather
 * than failing the read that asked.
 * @param {unknown} value
 */
export function metaNumber(value) {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d{1,19}$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}

/**
 * Move one of the view versions by one and return the new value, inside the
 * caller's transaction — so the version moves exactly when the change it
 * describes commits, and a reader's ETag can never name a state the table is
 * not in.
 * @param {any} client a client inside an open transaction
 * @param {string} [key] one of `FRONTIER_META_KEYS`' version keys
 * @returns {Promise<number>}
 */
export async function bumpFrontierVersion(client, key = FRONTIER_META_KEYS.contentVersion) {
  if (!VERSION_KEYS.has(key)) {
    throw new TypeError("Unknown frontier version key.");
  }
  const result = await client.query(`INSERT INTO evimed_frontier.meta(key, value, updated_at) VALUES ($1, '1'::jsonb, clock_timestamp())
    ON CONFLICT (key) DO UPDATE SET
      value = to_jsonb(CASE WHEN jsonb_typeof(evimed_frontier.meta.value) = 'number'
        THEN (evimed_frontier.meta.value #>> '{}')::bigint ELSE 0 END + 1),
      updated_at = clock_timestamp()
    RETURNING (value #>> '{}')::bigint AS version`, [key]);
  return Number(result.rows[0].version);
}
