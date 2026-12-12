/**
 * 「循证 GEO」's own schema, `evimed_geo` (build spec 2026-09-25 §2).
 *
 * Hidden knowledge:
 *
 * - **One DDL for every package.** The content side (projects, claims, the
 *   question map, strategy, targets, sources, articles), the measurement side
 *   (rounds, probe jobs, snapshots, facts, errors, metrics) and the market side
 *   (media, orders, the ledger, top-ups, reconciliations) are all created here,
 *   so each package codes against one schema and none of them migrates a table
 *   another reads. Additive and idempotent: every statement is `IF NOT EXISTS`,
 *   and a column added later is `ADD COLUMN IF NOT EXISTS` below the tables.
 * - **Tenancy is a column, checked in code.** Every tenant table carries
 *   `user_id`; there is no foreign key into `evimed_control` (the frontier
 *   schema's reader tables have one, but these rows are cleaned up by the two
 *   deletion paths explicitly — `deleteGeoProjectRows`/`deleteGeoUserRows` in
 *   `geoStore.mjs` — and the money tables must outlive both). The catalogue
 *   and the platform's own ledger tables (`media`, `media_outcomes`, `topups`,
 *   `reconciliations`) are the platform's and carry none.
 * - **A GEO project is 1:1 with a control-plane project, per account.** The
 *   spec writes `project_id unique`; control-plane project ids are unique per
 *   user (`evimed_control.projects` keys on `(user_id, id)`), and ids derived
 *   from a brand name collide across accounts (two accounts naming a project
 *   「Wegovy」 both get `wegovy`). So the uniqueness is `(user_id, project_id)`.
 * - **Foreign keys only where the spec marks one**, each cascading from its
 *   parent: claims → projects, questions → question_groups, probe_jobs →
 *   rounds, facts → snapshots. `order_events → orders` does not cascade: an
 *   order's history is the money's audit trail and orders are never deleted.
 * - **Closed vocabularies are CHECKed from `@evimed/domain`'s geo vocabulary**,
 *   spliced as literals the module owns (every member matches `^[A-Za-z0-9_]+$`,
 *   asserted before splicing). Adding a word is then a migration the CHECK
 *   names — except `sources.kind`, which moves with the product and is checked
 *   in code only, like the frontier's lanes.
 * - **Two tables the spec does not list**, both versioned products the runtime
 *   writes through `geo_write` and the spec gives no home: `journeys` (the
 *   旅程 summary) and `placement_plans` (the run's outlet preferences; the
 *   market does not read them yet, so the strategy skill does not ask a run
 *   to write them — the tool and the table wait for a market that does).
 *   And columns it does
 *   not list: `position` on question groups and questions (the order the run
 *   wrote them in), and the metrics package's `facts.red_flag_expected`,
 *   `red_flag_hits`, `safety_terms_hit` and `metrics.variant`, `rival`,
 *   `reason`.
 * - **Links the brand published itself** (`owned_links`, gap E6): a 百家号
 *   post, a 公众号 article, a 知乎 answer, a page on the brand's own site —
 *   registered by a run through `geo_write` and checked after publication
 *   exactly as a placement is (the same checkpoint rounds, the same citation
 *   matching by `canonicalGeoUrl`), with no order and no money behind it.
 *   One row per project and URL key, so registering the same page again
 *   updates it; `retired` keeps the row and stops the checks.
 * - **The orchestrator's own bookkeeping** (`schedule_marks`, package F): one
 *   row per thing it did or decided once — a dispatched run, an enqueued
 *   round, a notice sent, an export asked for — keyed per project by a key
 *   that names the period it belongs to (`weekly:2026-09-28`,
 *   `postpub:<article>:w4`, `run:insight`). The primary key is what makes
 *   every schedule idempotent across ticks, restarts and processes: a key is
 *   claimed by inserting it, and a second claimer finds it taken.
 *
 * @module geoPersistence
 */

import {
  GEO_ARMS, GEO_ARTICLE_CHANNELS, GEO_ARTICLE_GATES, GEO_ARTICLE_LAYERS, GEO_ARTICLE_REFERENCE_STATUSES, GEO_ARTICLE_SAFETY, GEO_ARTICLE_STATUSES, GEO_MEMBER_ROLES, GEO_PLACEMENT_LABELS, GEO_AUDIENCES, GEO_CELL_STATUSES,
  GEO_CLAIM_SOURCE_KINDS, GEO_CLAIM_STATUSES, GEO_DATA_TYPES, GEO_ERROR_ACTIONS, GEO_ERROR_STATUSES, GEO_ERROR_TYPES,
  GEO_FAILURE_MODES, GEO_GROUP_SIGNALS, GEO_LEDGER_KINDS, GEO_MEDIA_TYPES, GEO_METRIC_ROW_SCOPES, GEO_ORDER_STATES,
  GEO_OWNED_LINK_PLATFORMS, GEO_OWNED_LINK_STATUSES, GEO_POOLS,
  GEO_COMPARISON_EVIDENCE_TYPES,
  GEO_PROBE_JOB_STATUSES, GEO_PROJECT_STATUSES, GEO_QUESTION_KINDS, GEO_RECONCILIATION_STATUSES, GEO_ROUND_KINDS,
  GEO_ROUND_STATUSES, GEO_SEVERITIES, GEO_SNAPSHOT_STATUSES, GEO_SOURCE_LAYERS, GEO_TIERS, GEO_TOPUP_STATUSES,
} from "@evimed/domain";
import { refreshVocabularyChecks } from "./vocabularyChecks.mjs";
import { addConsistencyConstraints, validateConsistencyConstraints } from "./consistencyConstraints.mjs";
import { raiseMigrationBounds } from "./controlPlaneDatabase.mjs";

/** The schema name, written once. */
export const GEO_SCHEMA = "evimed_geo";

/**
 * Every table the migration creates, in creation order. The two deletion paths
 * and the integration test read this list; a table added below and not here is
 * a table nobody cleans up.
 */
export const GEO_TABLES = Object.freeze([
  "projects", "project_create_receipts", "claims", "question_sets", "question_groups", "questions", "journeys", "rounds", "probe_jobs", "snapshots", "facts",
  "errors", "metrics", "metric_input_snapshots", "strategy", "targets", "placement_plans", "sources", "articles", "article_versions",
  "media", "media_outcomes", "orders", "order_events", "ledger", "topups", "reconciliations", "schedule_marks", "owned_links", "members", "value_profiles",
  "action_choices", "read_selections", "probe_requests", "social_jobs",
]);

/**
 * The order states in which an article is placed or being placed: at most one
 * order per article may be in one of them (`geo_orders_live_article_key`), so
 * two planners racing cannot both place it. `problem` is not among them — an
 * order reaches it from a rejection or a cancel too, after the article may
 * already have been placed elsewhere — and the market's own rule (no new
 * placement while an order is in `problem`) covers it.
 */
export const GEO_ORDER_ARTICLE_LIVE_STATES = Object.freeze(["planned", "reserved", "submitted", "accepted", "published", "verified", "settled", "unknown"]);

const migrations = new WeakMap();
const committedMigrations = new WeakSet();

/** `IN (...)` over a closed vocabulary, refusing any member that is not a plain word. @param {readonly string[]} words */
function inList(words) {
  for (const word of words) {
    if (!/^[A-Za-z0-9_]+$/.test(word)) throw new TypeError(`A GEO vocabulary word cannot be spliced into SQL: ${JSON.stringify(word)}`);
  }
  return `(${words.map((word) => `'${word}'`).join(", ")})`;
}

/** The whole schema. */
function sql() {
  return `
CREATE SCHEMA IF NOT EXISTS evimed_geo;

CREATE TABLE IF NOT EXISTS evimed_geo.projects (
  id            text PRIMARY KEY,
  user_id       text NOT NULL,
  project_id    text NOT NULL,
  product       jsonb NOT NULL DEFAULT '{}'::jsonb,
  competitors   jsonb NOT NULL DEFAULT '[]'::jsonb,
  coverage_days integer NOT NULL DEFAULT 90,
  engines       text[] NOT NULL,
  tier          text NOT NULL DEFAULT '2' CHECK (tier IN ${inList(GEO_TIERS)}),
  budget        jsonb,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ${inList(GEO_PROJECT_STATUSES)}),
  steps         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  UNIQUE (user_id, project_id)
);
CREATE TABLE IF NOT EXISTS evimed_geo.project_create_receipts (
  user_id text NOT NULL REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  request_key text NOT NULL, payload_hash text NOT NULL,
  geo_id text NOT NULL, project_id text NOT NULL, session_id text, bound boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, request_key)
);
CREATE INDEX IF NOT EXISTS geo_projects_user_idx ON evimed_geo.projects (user_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS evimed_geo.value_profiles (
  geo_project_id text NOT NULL REFERENCES evimed_geo.projects(id) ON DELETE CASCADE,
  version integer NOT NULL,
  user_id text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, version)
);

CREATE TABLE IF NOT EXISTS evimed_geo.claims (
  id             text PRIMARY KEY,
  user_id        text NOT NULL,
  geo_project_id text NOT NULL REFERENCES evimed_geo.projects(id) ON DELETE CASCADE,
  claim_key      text NOT NULL,
  version        integer NOT NULL DEFAULT 1,
  statement      text NOT NULL,
  quote          text NOT NULL,
  source_ref     text NOT NULL,
  source_kind    text CHECK (source_kind IN ${inList(GEO_CLAIM_SOURCE_KINDS)}),
  evidence_level text,
  population     text,
  in_label       boolean,
  elements       jsonb NOT NULL DEFAULT '{}'::jsonb,
  verified_at    timestamptz,
  valid_until    timestamptz,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ${inList(GEO_CLAIM_STATUSES)}),
  run_id         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (geo_project_id, claim_key, version)
);

CREATE TABLE IF NOT EXISTS evimed_geo.question_sets (
  geo_project_id text NOT NULL,
  version        integer NOT NULL,
  user_id        text NOT NULL,
  locked_at      timestamptz,
  measured_count integer,
  note           text,
  run_id         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, version)
);

CREATE TABLE IF NOT EXISTS evimed_geo.read_selections (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  geo_project_id text NOT NULL REFERENCES evimed_geo.projects(id) ON DELETE CASCADE,
  scope jsonb NOT NULL,
  round_ids jsonb NOT NULL,
  data_revision text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_read_selections_project_idx ON evimed_geo.read_selections (geo_project_id, user_id);
ALTER TABLE evimed_geo.read_selections ADD COLUMN IF NOT EXISTS subset jsonb;

CREATE TABLE IF NOT EXISTS evimed_geo.question_groups (
  id               text PRIMARY KEY,
  user_id          text NOT NULL,
  geo_project_id   text NOT NULL,
  set_version      integer NOT NULL,
  pool             text CHECK (pool IN ${inList(GEO_POOLS)}),
  name             text,
  typical_question text,
  journey_stage    text,
  audience         text CHECK (audience IN ${inList(GEO_AUDIENCES)}),
  bridge           text,
  weight           numeric,
  is_control       boolean NOT NULL DEFAULT false,
  signal           text CHECK (signal IN ${inList(GEO_GROUP_SIGNALS)}),
  position         integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_question_groups_set_idx ON evimed_geo.question_groups (geo_project_id, set_version);

CREATE TABLE IF NOT EXISTS evimed_geo.questions (
  id             text PRIMARY KEY,
  user_id        text NOT NULL,
  geo_project_id text NOT NULL,
  group_id       text NOT NULL REFERENCES evimed_geo.question_groups(id) ON DELETE CASCADE,
  set_version    integer NOT NULL,
  text           text NOT NULL,
  kind           text CHECK (kind IN ${inList(GEO_QUESTION_KINDS)}),
  pool           text CHECK (pool IN ${inList(GEO_POOLS)}),
  platform       text,
  source_url     text,
  collected_at   timestamptz,
  is_measured    boolean NOT NULL DEFAULT false,
  retired_at     timestamptz,
  position       integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_questions_set_idx ON evimed_geo.questions (geo_project_id, set_version);
ALTER TABLE evimed_geo.question_sets ADD COLUMN IF NOT EXISTS contract jsonb;
ALTER TABLE evimed_geo.question_sets ADD COLUMN IF NOT EXISTS request_key text;
ALTER TABLE evimed_geo.question_sets ADD COLUMN IF NOT EXISTS request_digest text;
CREATE UNIQUE INDEX IF NOT EXISTS geo_question_sets_request_idx ON evimed_geo.question_sets (geo_project_id, request_key) WHERE request_key IS NOT NULL;
ALTER TABLE evimed_geo.questions ADD COLUMN IF NOT EXISTS client_tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE evimed_geo.questions ADD COLUMN IF NOT EXISTS original_id text;
ALTER TABLE evimed_geo.questions ADD COLUMN IF NOT EXISTS original_row_index integer;
ALTER TABLE evimed_geo.questions ADD COLUMN IF NOT EXISTS original_group text;
ALTER TABLE evimed_geo.questions ADD COLUMN IF NOT EXISTS classification_status text;

CREATE INDEX IF NOT EXISTS geo_questions_group_idx ON evimed_geo.questions (group_id);

CREATE TABLE IF NOT EXISTS evimed_geo.journeys (
  geo_project_id text NOT NULL,
  version        integer NOT NULL,
  user_id        text NOT NULL,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_id         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, version)
);

CREATE TABLE IF NOT EXISTS evimed_geo.rounds (
  id             text PRIMARY KEY,
  user_id        text NOT NULL,
  geo_project_id text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ${inList(GEO_ROUND_KINDS)}),
  set_version    integer,
  engines        text[],
  surface        jsonb NOT NULL DEFAULT '{"mode":"web","deep":false,"newChat":true,"city":null}'::jsonb,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ${inList(GEO_ROUND_STATUSES)}),
  planned        integer NOT NULL DEFAULT 0,
  done           integer NOT NULL DEFAULT 0,
  failed         integer NOT NULL DEFAULT 0,
  sample_date    date,
  ref            jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  started_at     timestamptz,
  finished_at    timestamptz
);
CREATE INDEX IF NOT EXISTS geo_rounds_project_idx ON evimed_geo.rounds (geo_project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS geo_rounds_open_idx ON evimed_geo.rounds (status, created_at) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS evimed_geo.probe_jobs (
  id             text PRIMARY KEY,
  user_id        text NOT NULL,
  round_id       text NOT NULL REFERENCES evimed_geo.rounds(id) ON DELETE CASCADE,
  geo_project_id text NOT NULL,
  question_id    text NOT NULL,
  engine         text NOT NULL,
  repeat_index   integer NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ${inList(GEO_PROBE_JOB_STATUSES)}),
  attempts       integer NOT NULL DEFAULT 0,
  run_after      timestamptz,
  lease_owner    text,
  lease_until    timestamptz,
  snapshot_id    text,
  error_code     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, question_id, engine, repeat_index)
);
CREATE INDEX IF NOT EXISTS geo_probe_jobs_queue_idx ON evimed_geo.probe_jobs (status, run_after) WHERE status IN ('queued', 'leased');

CREATE TABLE IF NOT EXISTS evimed_geo.snapshots (
  id                text PRIMARY KEY,
  user_id           text NOT NULL,
  round_id          text,
  geo_project_id    text NOT NULL,
  question_id       text,
  engine            text,
  asked_at          timestamptz,
  status            text CHECK (status IN ${inList(GEO_SNAPSHOT_STATUSES)}),
  answer_text       text,
  answer_sha256     text,
  citations         jsonb NOT NULL DEFAULT '[]'::jsonb,
  screenshot_sha256 text,
  surface           jsonb,
  latency_ms        integer,
  warnings          jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_snapshots_round_idx ON evimed_geo.snapshots (round_id);
CREATE INDEX IF NOT EXISTS geo_snapshots_question_idx ON evimed_geo.snapshots (geo_project_id, question_id, engine, asked_at DESC);

CREATE TABLE IF NOT EXISTS evimed_geo.facts (
  snapshot_id         text PRIMARY KEY REFERENCES evimed_geo.snapshots(id) ON DELETE CASCADE,
  user_id             text NOT NULL,
  geo_project_id      text NOT NULL,
  brands              jsonb NOT NULL DEFAULT '[]'::jsonb,
  mentions_ours       boolean,
  first_ours          boolean,
  recommended_ours    boolean,
  position_ours       integer,
  brands_mentioned    integer,
  retrieval_triggered boolean,
  cites_ours          boolean,
  cites_ours_in_body  boolean,
  care_hint           boolean,
  statements          jsonb NOT NULL DEFAULT '[]'::jsonb,
  red_flag_expected   jsonb NOT NULL DEFAULT '[]'::jsonb,
  red_flag_hits       jsonb NOT NULL DEFAULT '[]'::jsonb,
  safety_terms_hit    jsonb NOT NULL DEFAULT '[]'::jsonb,
  failure_mode        text CHECK (failure_mode IN ${inList(GEO_FAILURE_MODES)}),
  parser_version      text,
  judged_at           timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_facts_project_idx ON evimed_geo.facts (geo_project_id);

CREATE TABLE IF NOT EXISTS evimed_geo.errors (
  id                 text PRIMARY KEY,
  user_id            text NOT NULL,
  geo_project_id     text NOT NULL,
  fingerprint        text NOT NULL,
  engine             text NOT NULL,
  question_id        text,
  first_snapshot_id  text,
  last_snapshot_id   text,
  statement          text,
  error_type         text CHECK (error_type IN ${inList(GEO_ERROR_TYPES)}),
  severity           text CHECK (severity IN ${inList(GEO_SEVERITIES)}),
  severity_basis     text NOT NULL DEFAULT 'initial',
  claim_id           text,
  evidence_quote     text,
  confirm            jsonb,
  cited_source       jsonb,
  action             text CHECK (action IN ${inList(GEO_ERROR_ACTIONS)}),
  responsible        text,
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ${inList(GEO_ERROR_STATUSES)}),
  closed_snapshot_id text,
  materials          jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (geo_project_id, fingerprint, engine)
);
-- Judgment corrections remain separate from measured business resolution.
ALTER TABLE evimed_geo.errors ADD COLUMN IF NOT EXISTS judgment_state text NOT NULL DEFAULT 'active' CHECK (judgment_state IN ('active','withdrawn'));
ALTER TABLE evimed_geo.errors ADD COLUMN IF NOT EXISTS judgment_correction jsonb;
ALTER TABLE evimed_geo.errors ADD COLUMN IF NOT EXISTS judgment_history jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS geo_errors_project_idx ON evimed_geo.errors (geo_project_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS evimed_geo.metrics (
  id             text PRIMARY KEY,
  user_id        text NOT NULL,
  geo_project_id text NOT NULL,
  round_id       text,
  scope          text NOT NULL CHECK (scope IN ${inList(GEO_METRIC_ROW_SCOPES)}),
  pool           text,
  engine         text,
  group_id       text,
  arm            text CHECK (arm IN ${inList(GEO_ARMS)}),
  metric_id      text NOT NULL,
  variant        text,
  rival          text,
  reason         text,
  numerator      numeric,
  denominator    numeric,
  value          numeric,
  ci_low         numeric,
  ci_high        numeric,
  status         text NOT NULL CHECK (status IN ${inList(GEO_CELL_STATUSES)}),
  data_type      text NOT NULL DEFAULT 'measured' CHECK (data_type IN ${inList(GEO_DATA_TYPES)}),
  snapshot_count integer,
  noise_band     numeric,
  noise_measured boolean,
  computed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_metrics_lookup_idx ON evimed_geo.metrics (geo_project_id, metric_id, computed_at);
CREATE INDEX IF NOT EXISTS geo_metrics_round_idx ON evimed_geo.metrics (round_id);

-- Coverage belongs to the saved computation, including its method version. Historical rows remain unknown.
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS assessment jsonb;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS method_version text;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS computation_generation text;
CREATE TABLE IF NOT EXISTS evimed_geo.metric_input_snapshots (
  generation text PRIMARY KEY, geo_project_id text NOT NULL, user_id text NOT NULL, round_id text NOT NULL,
  payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_metric_inputs_round_idx ON evimed_geo.metric_input_snapshots (geo_project_id, round_id);

CREATE TABLE IF NOT EXISTS evimed_geo.strategy (
  geo_project_id text NOT NULL,
  version        integer NOT NULL,
  user_id        text NOT NULL,
  battlefield    jsonb,
  expectations   jsonb,
  gaps           jsonb,
  layout         jsonb,
  summary        text,
  run_id         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, version)
);

CREATE TABLE IF NOT EXISTS evimed_geo.targets (
  geo_project_id text NOT NULL,
  version        integer NOT NULL,
  user_id        text NOT NULL,
  tier           text NOT NULL CHECK (tier IN ${inList(GEO_TIERS)}),
  metric_id      text NOT NULL,
  pool           text NOT NULL,
  baseline       numeric,
  target         numeric,
  horizon_weeks  integer,
  placements     integer,
  budget_cny     numeric,
  data_type      text NOT NULL DEFAULT 'forecast' CHECK (data_type IN ${inList(GEO_DATA_TYPES)}),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, version, tier, metric_id, pool)
);

CREATE TABLE IF NOT EXISTS evimed_geo.placement_plans (
  geo_project_id text NOT NULL,
  version        integer NOT NULL,
  user_id        text NOT NULL,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_id         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, version)
);

CREATE TABLE IF NOT EXISTS evimed_geo.sources (
  id               text PRIMARY KEY,
  user_id          text NOT NULL,
  geo_project_id   text NOT NULL,
  domain           text NOT NULL,
  name             text,
  kind             text,
  layer            text CHECK (layer IN ${inList(GEO_SOURCE_LAYERS)}),
  icp_owner        text,
  icp_matches      boolean,
  news_indexed     boolean,
  medical_vertical boolean,
  impostor         boolean NOT NULL DEFAULT false,
  blacklist_reason text,
  checked_at       timestamptz,
  cited            jsonb NOT NULL DEFAULT '{}'::jsonb,
  mentions_ours    integer NOT NULL DEFAULT 0,
  wrong_ours       integer NOT NULL DEFAULT 0,
  market           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (geo_project_id, domain)
);

CREATE TABLE IF NOT EXISTS evimed_geo.articles (
  id               text PRIMARY KEY,
  user_id          text NOT NULL,
  geo_project_id   text NOT NULL,
  run_id           text,
  deliverable_id   text,
  path             text,
  layer            text CHECK (layer IN ${inList(GEO_ARTICLE_LAYERS)}),
  title            text,
  group_id         text,
  claim_ids        text[] NOT NULL DEFAULT '{}',
  gate             text CHECK (gate IN ${inList(GEO_ARTICLE_GATES)}),
  safety           text NOT NULL DEFAULT 'open' CHECK (safety IN ${inList(GEO_ARTICLE_SAFETY)}),
  content_sha256   text,
  protected_sha256 text,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ${inList(GEO_ARTICLE_STATUSES)}),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_articles_project_idx ON evimed_geo.articles (geo_project_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS geo_articles_path_key ON evimed_geo.articles (geo_project_id, path) WHERE path IS NOT NULL;

CREATE TABLE IF NOT EXISTS evimed_geo.media (
  resource_id      text NOT NULL,
  media_type       text NOT NULL CHECK (media_type IN ${inList(GEO_MEDIA_TYPES)}),
  name             text,
  domain           text,
  domain_verified  boolean,
  icp_owner        text,
  fields           jsonb,
  price_cny        numeric,
  publish_rate     numeric,
  publish_seconds  integer,
  remarks          text,
  case_link        text,
  flags            jsonb,
  available        boolean,
  blacklisted      boolean NOT NULL DEFAULT false,
  blacklist_reason text,
  price_history    jsonb NOT NULL DEFAULT '[]'::jsonb,
  synced_at        timestamptz,
  PRIMARY KEY (media_type, resource_id)
);
CREATE INDEX IF NOT EXISTS geo_media_domain_idx ON evimed_geo.media (domain);
CREATE INDEX IF NOT EXISTS geo_media_available_idx ON evimed_geo.media (available, blacklisted, price_cny);

CREATE TABLE IF NOT EXISTS evimed_geo.media_outcomes (
  media_type  text NOT NULL,
  resource_id text NOT NULL,
  engine      text NOT NULL,
  placed      integer NOT NULL DEFAULT 0,
  cited       integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (media_type, resource_id, engine)
);

-- Business associations only; immutable bytes remain in the shared result store.
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS current_result_version_id text;
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS online_update_needed boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS evimed_geo.article_versions (
  geo_project_id text NOT NULL REFERENCES evimed_geo.projects(id),
  article_id text NOT NULL REFERENCES evimed_geo.articles(id),
  user_id text NOT NULL,
  result_version_id text NOT NULL,
  parent_version_id text,
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  path text NOT NULL,
  run_id text,
  session_id text,
  request_id text,
  association jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (geo_project_id, article_id, result_version_id)
);
ALTER TABLE evimed_geo.article_versions ADD COLUMN IF NOT EXISTS review jsonb;
CREATE INDEX IF NOT EXISTS geo_article_versions_session_idx ON evimed_geo.article_versions (geo_project_id, session_id);

CREATE TABLE IF NOT EXISTS evimed_geo.orders (
  id               text PRIMARY KEY,
  user_id          text NOT NULL,
  geo_project_id   text NOT NULL,
  article_id       text,
  media_type       text CHECK (media_type IN ${inList(GEO_MEDIA_TYPES)}),
  resource_id      text,
  vendor_order_nid text UNIQUE,
  state            text NOT NULL DEFAULT 'planned' CHECK (state IN ${inList(GEO_ORDER_STATES)}),
  reserve_cny      numeric,
  price_cny        numeric,
  settled_cny      numeric,
  body_sha256      text,
  published_url    text,
  checks           jsonb NOT NULL DEFAULT '[]'::jsonb,
  appeal           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_orders_project_idx ON evimed_geo.orders (geo_project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS geo_orders_state_idx ON evimed_geo.orders (state);
CREATE INDEX IF NOT EXISTS geo_orders_outlet_idx ON evimed_geo.orders (media_type, resource_id);
CREATE UNIQUE INDEX IF NOT EXISTS geo_orders_live_article_key ON evimed_geo.orders (article_id)
  WHERE article_id IS NOT NULL AND state IN ${inList(GEO_ORDER_ARTICLE_LIVE_STATES)};

CREATE TABLE IF NOT EXISTS evimed_geo.order_events (
  id         text PRIMARY KEY,
  order_id   text NOT NULL REFERENCES evimed_geo.orders(id),
  at         timestamptz NOT NULL DEFAULT now(),
  from_state text,
  to_state   text,
  detail     jsonb
);
CREATE INDEX IF NOT EXISTS geo_order_events_order_idx ON evimed_geo.order_events (order_id, at);

CREATE TABLE IF NOT EXISTS evimed_geo.ledger (
  id             text PRIMARY KEY,
  user_id        text,
  geo_project_id text,
  order_id       text,
  kind           text NOT NULL CHECK (kind IN ${inList(GEO_LEDGER_KINDS)}),
  amount_cny     numeric(12,2) NOT NULL,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_ledger_project_idx ON evimed_geo.ledger (geo_project_id, created_at);
CREATE INDEX IF NOT EXISTS geo_ledger_order_idx ON evimed_geo.ledger (order_id);
CREATE INDEX IF NOT EXISTS geo_ledger_kind_idx ON evimed_geo.ledger (geo_project_id, kind);
CREATE INDEX IF NOT EXISTS geo_ledger_created_idx ON evimed_geo.ledger (created_at);

CREATE TABLE IF NOT EXISTS evimed_geo.topups (
  id             text PRIMARY KEY,
  amount_cny     numeric,
  status         text NOT NULL DEFAULT 'requested' CHECK (status IN ${inList(GEO_TOPUP_STATUSES)}),
  balance_before numeric,
  balance_after  numeric,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  confirmed_at   timestamptz,
  note           text
);

CREATE TABLE IF NOT EXISTS evimed_geo.reconciliations (
  day        date PRIMARY KEY,
  ours       numeric,
  vendor     numeric,
  balance    numeric,
  diff       numeric,
  status     text CHECK (status IN ${inList(GEO_RECONCILIATION_STATUSES)}),
  details    jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Added after the first cut, for the metrics package's cells (M-11 and M-12
-- read the red-flag and safety-term extractions; a cell carries its variant,
-- its rival and why it is not a number). In the tables above for a new schema,
-- and here for one created before them.
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS red_flag_expected jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS red_flag_hits jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS safety_terms_hit jsonb NOT NULL DEFAULT '[]'::jsonb;
-- The three checks beside the statements (flywheel F21): a claim beyond the label, safety information left out of the answer, and
-- what the links it cites say — as the judge found them and code re-verified them.
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS checks jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS variant text;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS rival text;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS reason text;
-- A NET row's own threshold (the band a change must clear to count as one) and whether it was measured (noise rounds) or the
-- default: the verdict in reason is only as good as the band it was judged against, and the page says which it was.
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS noise_band numeric;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS noise_measured boolean;
-- The order the run wrote a question map in: one write is one statement, and
-- rows of one statement share their created_at.
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS judge_extract jsonb;
ALTER TABLE evimed_geo.question_groups ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0;
ALTER TABLE evimed_geo.questions ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0;
-- The measurement package's bookkeeping (geoMeasureStore.mjs): which probe job
-- an answer came from, the inclusion channel's own task id, and when an error
-- was first notified (so an S3+ error notifies once).
ALTER TABLE evimed_geo.snapshots ADD COLUMN IF NOT EXISTS probe_job_id text;
ALTER TABLE evimed_geo.probe_jobs ADD COLUMN IF NOT EXISTS external_ref text;
-- When the inclusion channel took the job's request (Q-7): a request the vendor leaves pending is failed once it has been held for
-- OPEN_SCIENCE_GEO_INCLUSION_MAX_HOLD_HOURS, counted from here and not from the last poll. NULL on a job holding no request.
ALTER TABLE evimed_geo.probe_jobs ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE evimed_geo.errors ADD COLUMN IF NOT EXISTS notified_at timestamptz;
CREATE INDEX IF NOT EXISTS geo_snapshots_parse_idx ON evimed_geo.snapshots (asked_at) WHERE status IN ('valid', 'refusal');
CREATE INDEX IF NOT EXISTS geo_snapshots_job_idx ON evimed_geo.snapshots (probe_job_id);
CREATE INDEX IF NOT EXISTS geo_probe_jobs_round_idx ON evimed_geo.probe_jobs (round_id, status);

-- The orchestrator's marks (package F): what it dispatched, enqueued, sent or
-- skipped, once per key. \`state\`: pending (asked for, not started), claimed
-- (being started), running, done, failed, skipped.
CREATE TABLE IF NOT EXISTS evimed_geo.schedule_marks (
  geo_project_id text NOT NULL,
  key            text NOT NULL,
  user_id        text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('run', 'round', 'notice', 'request')),
  state          text NOT NULL CHECK (state IN ('pending', 'claimed', 'running', 'done', 'failed', 'skipped')),
  run_id         text,
  session_id     text,
  dispatch_id    text,
  round_id       text,
  attempts       integer NOT NULL DEFAULT 0,
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  done_at        timestamptz,
  PRIMARY KEY (geo_project_id, key)
);
CREATE INDEX IF NOT EXISTS geo_schedule_marks_open_idx ON evimed_geo.schedule_marks (geo_project_id, kind, state)
  WHERE state IN ('pending', 'claimed', 'running');
-- What a project's product is about, by the shared entity vocabulary
-- (entityVocabulary.mjs). NULL means not tagged yet — the vocabulary could not
-- tag when the product was written — and a pass over those rows tags them.
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS entity_keys text[];
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS confirmation_generation bigint NOT NULL DEFAULT 0;
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS confirmation_authorization jsonb;

-- When the market last took its turn with a project (\`tickOrders\`): the projects are served in turn, the one served longest ago
-- first, so a tick that stops at its send cap leaves the others at the front of the next one. NULL is not served yet. Not
-- \`updated_at\`: that orders the owner's project list, and a market tick is not an edit.
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS market_served_at timestamptz;

-- The same for the orchestrator's two ticks (\`tick\`: the program; \`tickSchedules\`: the re-measurements): each takes at most a bound's
-- worth of projects, the one it served longest ago first, so a project past the bound is reached by a later tick instead of never.
-- NULL is not served yet. Not \`updated_at\`: that orders the owner's project list, and a tick is not an edit.
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS orchestrator_served_at timestamptz;
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS schedule_served_at timestamptz;

-- A facts row with a judged-wrong statement owes the error ledger its error (Q-6): set when the facts are written, cleared when
-- \`recordErrorsFromFacts\` has run. The two writes are not one transaction (the error also tells the owner and queues a confirmation
-- round), so a restart or a failed write between them used to lose the error for good; the errors housekeeping records what is owed.
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS errors_owed boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS geo_facts_errors_owed_idx ON evimed_geo.facts (created_at) WHERE errors_owed;

-- An answer the judge gave up on is judged again, a bounded number of times (Q-13): how many tries an answer's own failures have used,
-- and the earliest time of the next one. The index is the sweep's: unjudged answers only (an inclusion check has no judgement to owe).
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS rejudge_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS rejudge_after timestamptz;
CREATE INDEX IF NOT EXISTS geo_facts_unjudged_idx ON evimed_geo.facts (created_at) WHERE judged_at IS NULL AND parser_version LIKE '%+unjudged';

-- A claim's source as a reader names it (「玛仕度肽注射液说明书（国家药监局 2025）」);
-- source_ref stays the machine reference the quote is checked against.
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS source_label text;
ALTER TABLE evimed_geo.question_groups ADD COLUMN IF NOT EXISTS value_context jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE evimed_geo.sources ADD COLUMN IF NOT EXISTS value_context jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS value_context jsonb NOT NULL DEFAULT '{}'::jsonb;

-- One evidence chain (flywheel F21, 2026-10-06): the claim table stays the project's working index, and the claims a card
-- ruler verifies are also written into the product zone's cards. journey_stage and clinical_question say which card a claim
-- belongs to, comparison_type how a difference is known (closed words in the domain), artifact_path the preserved source
-- file its quotation is in, and card_id, card_claim_id and card_revision the card claim it became. A release-5 row has none
-- of them and reads as a claim not yet written into a card.
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS journey_stage jsonb;
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS clinical_question text;
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS comparison_type text CHECK (comparison_type IN ${inList(GEO_COMPARISON_EVIDENCE_TYPES)});
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS artifact_path text;
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS card_id text;
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS card_claim_id text;
ALTER TABLE evimed_geo.claims ADD COLUMN IF NOT EXISTS card_revision integer;
CREATE INDEX IF NOT EXISTS geo_claims_card_idx ON evimed_geo.claims (card_id) WHERE card_id IS NOT NULL;

-- Who speaks (producer: enterprise or doctor, the relation to the product, a doctor's hospital, department and specialty) and
-- the project's one product zone in the evidence zones. The zone id is unique: a zone belongs to one project.
-- The lower layers cite the cards (F21). claim_refs holds the references the platform read in the article's text (card id, card claim
-- id, card revision) and ref_status what it found; ref_checked_sha the hash of the text it read, so an unchanged text is not read
-- again. A card-layer article made from a card has card_id and card_revision and no path: its text is the card's public view,
-- rendered when it is read. placement_label is 广告 or 商业合作 on an article that was paid for. A release-5 article has none of
-- them and reads as unchecked.
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS claim_refs jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS ref_status text NOT NULL DEFAULT 'unchecked' CHECK (ref_status IN ${inList(GEO_ARTICLE_REFERENCE_STATUSES)});
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS ref_checked_sha text;
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS card_id text;
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS card_revision integer;
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS placement_label text CHECK (placement_label IN ${inList(GEO_PLACEMENT_LABELS)});
CREATE UNIQUE INDEX IF NOT EXISTS geo_articles_card_key ON evimed_geo.articles (geo_project_id, card_id) WHERE card_id IS NOT NULL AND path IS NULL;

-- Project members (flywheel F29): colleagues and outside agencies, by role, beside the owner (who is the project's account and has no
-- row). One row per account and role — a person may be both editor and medical reviewer. detail holds how the person is named when a
-- card discloses them (hospital, department, specialty, title) and, for an agency, who it is. user_id is the member's account, so
-- the account's deletion removes its memberships; the project's deletion takes the rows with it.
CREATE TABLE IF NOT EXISTS evimed_geo.members (
  geo_project_id text NOT NULL REFERENCES evimed_geo.projects(id) ON DELETE CASCADE,
  user_id        text NOT NULL,
  role           text NOT NULL CHECK (role IN ${inList(GEO_MEMBER_ROLES)}),
  invited_by     text,
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, user_id, role)
);
CREATE INDEX IF NOT EXISTS geo_members_user_idx ON evimed_geo.members (user_id);

-- A project the platform keeps for itself (the medication-question bank of flywheel F22, held by the platform publisher): measured
-- by the probe and judged like any other, and never advanced by the orchestrator — no step is dispatched for it, no weekly report
-- exported, no schedule run.
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS internal boolean NOT NULL DEFAULT false;

ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS producer jsonb;
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS product_zone_id text;
CREATE UNIQUE INDEX IF NOT EXISTS geo_projects_product_zone_key ON evimed_geo.projects (product_zone_id) WHERE product_zone_id IS NOT NULL;

-- The project's own conversation: the one bound when the project was made, recorded once, so the page keeps opening it whichever
-- other conversation of the project was touched last. Null on a project made before the column; the oldest conversation no programme
-- run opened is found then, and recorded.
ALTER TABLE evimed_geo.projects ADD COLUMN IF NOT EXISTS conversation_session_id text;

-- Links the brand published itself (gap E6). \`url_key\` is \`canonicalGeoUrl(url)\`,
-- what an engine's citation is matched by; \`article_id\` names the project's
-- article a link carries, and \`group_id\` the question group whose questions
-- its post-publication checks ask (the article's, when the run names none).
CREATE TABLE IF NOT EXISTS evimed_geo.owned_links (
  id             text PRIMARY KEY,
  user_id        text NOT NULL,
  geo_project_id text NOT NULL,
  url            text NOT NULL,
  url_key        text NOT NULL,
  platform       text NOT NULL CHECK (platform IN ${inList(GEO_OWNED_LINK_PLATFORMS)}),
  title          text NOT NULL,
  published_at   timestamptz NOT NULL,
  article_id     text,
  group_id       text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ${inList(GEO_OWNED_LINK_STATUSES)}),
  run_id         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  retired_at     timestamptz,
  UNIQUE (geo_project_id, url_key)
);
ALTER TABLE evimed_geo.orders ADD COLUMN IF NOT EXISTS article_result_version_id text;
ALTER TABLE evimed_geo.orders ADD COLUMN IF NOT EXISTS article_digest text;
-- A plan made from a supplemental catalogue row (an outlet a person named, outside the ranked sample) was admitted on a current domain check;
-- the requirement travels with the order so a send long after the plan still needs a current one.
ALTER TABLE evimed_geo.orders ADD COLUMN IF NOT EXISTS domain_fresh_required boolean NOT NULL DEFAULT false;
ALTER TABLE evimed_geo.owned_links ADD COLUMN IF NOT EXISTS article_result_version_id text;
ALTER TABLE evimed_geo.owned_links ADD COLUMN IF NOT EXISTS article_digest text;
CREATE INDEX IF NOT EXISTS geo_owned_links_project_idx ON evimed_geo.owned_links (geo_project_id, status, published_at DESC);

-- What a strategy run writes beyond the first cut's four parts (rectification 2026-10-14, G2): the tiers' words (what each buys, what
-- it does not promise), the things not to do, the assumptions with how to change each, and the actions the run wrote by gap. Versioned
-- with the rest of the strategy and carried forward by a write that does not name them. The numbers of a tier stay in \`targets\`.
ALTER TABLE evimed_geo.strategy ADD COLUMN IF NOT EXISTS basis jsonb;
ALTER TABLE evimed_geo.strategy ADD COLUMN IF NOT EXISTS scope_key text;
CREATE INDEX IF NOT EXISTS strategy_scope_version ON evimed_geo.strategy(geo_project_id,scope_key,version DESC);
ALTER TABLE evimed_geo.strategy ADD COLUMN IF NOT EXISTS tiers jsonb;
ALTER TABLE evimed_geo.strategy ADD COLUMN IF NOT EXISTS no_go jsonb;
ALTER TABLE evimed_geo.strategy ADD COLUMN IF NOT EXISTS assumptions jsonb;
ALTER TABLE evimed_geo.strategy ADD COLUMN IF NOT EXISTS actions jsonb;

-- What a run read to decide a source's three conditions (the footer's record number, the about page): the market places only into
-- sites whose conditions were checked and hold, and a person who asks why a site is placeable is shown what was read.
ALTER TABLE evimed_geo.sources ADD COLUMN IF NOT EXISTS check_evidence text;

-- Where an article is to be published and for whom, as the run said it (articles.json): a closed word when it is one, else the run's
-- own words kept as a note. Nullable: an article written before this has neither.
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS channel text CHECK (channel IN ${inList(GEO_ARTICLE_CHANNELS)});
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS channel_note text;
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS audience text CHECK (audience IN ${inList(GEO_AUDIENCES)});
ALTER TABLE evimed_geo.articles ADD COLUMN IF NOT EXISTS audience_note text;

-- The patient-journey stage a question group belongs to, by its number in the journey's stage list (the journey's own order). The two
-- free-text stage words never matched (D4); a group written before this has none and the page reads its stage word.
ALTER TABLE evimed_geo.question_groups ADD COLUMN IF NOT EXISTS journey_stage_no integer CHECK (journey_stage_no IS NULL OR (journey_stage_no >= 1 AND journey_stage_no <= 60));

-- What a person decided about an action: skip it, or send it to another source. Only these two, both reversible (a row set back to
-- skipped = false and no source is "nothing decided"). One row per project and action key; \`user_id\` is the project's owner, as in every
-- tenant table, and \`decided_by\` the account that decided.
CREATE TABLE IF NOT EXISTS evimed_geo.action_choices (
  geo_project_id text NOT NULL REFERENCES evimed_geo.projects(id) ON DELETE CASCADE,
  action_key     text NOT NULL,
  user_id        text NOT NULL,
  decided_by     text,
  skipped        boolean NOT NULL DEFAULT false,
  source_domain  text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (geo_project_id, action_key)
);

-- The tasks the probe host accepted for a project's runtime (geoProbeRequests.mjs): the host's own id, kept with the ask it answers, so a
-- task that outlives the tool's deadline is read later by that id and never asked a second time. Scoped to the account and to the
-- control-plane project whose runtime asked (not necessarily a GEO project), so no other account or project reads it. Pruned after
-- OPEN_SCIENCE_GEO_PROBE_RESULT_KEEP_HOURS, and removed with the project or the account.
CREATE TABLE IF NOT EXISTS evimed_geo.probe_requests (
  request_id  text PRIMARY KEY,
  user_id     text NOT NULL,
  project_id  text NOT NULL,
  question    text NOT NULL,
  providers   jsonb NOT NULL,
  deep        smallint NOT NULL DEFAULT 0,
  new_chat    smallint NOT NULL DEFAULT 1,
  accepted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS geo_probe_requests_owner_idx ON evimed_geo.probe_requests (user_id, project_id);
CREATE INDEX IF NOT EXISTS geo_probe_requests_age_idx ON evimed_geo.probe_requests (accepted_at);

-- The social collector's jobs a person's project started (\`socialCrawlClient.mjs\`, \`geoSocialJobs.mjs\`): the id of a job accepted but not
-- yet read to its end, so the same user and project can read on later and no one else can. Keyed by the control-plane project, not
-- by a GEO project: the social search answers in any conversation of an account the module is open to. Kept a day.
CREATE TABLE IF NOT EXISTS evimed_geo.social_jobs (
  user_id      text NOT NULL,
  project_id   text NOT NULL,
  job_id       text NOT NULL,
  query        text NOT NULL,
  platforms    text[] NOT NULL,
  sort         text NOT NULL,
  result_limit integer NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, project_id, job_id)
);
CREATE INDEX IF NOT EXISTS geo_social_jobs_age_idx ON evimed_geo.social_jobs (created_at);
`;
}

/**
 * Create or complete the schema: one transaction behind an advisory lock, so
 * two processes starting together cannot interleave their DDL. Cached per
 * database object; a failed attempt is forgotten so the next call retries.
 * @param {{ transaction: (operation: (client: any) => Promise<any>) => Promise<any>, transactionScope?: () => ReturnType<import("./controlPlaneDatabase.mjs").ControlPlaneDatabase["transactionScope"]> }} database
 * @returns {Promise<{ schema: string, tables: readonly string[] }>}
 */
export async function migrateGeo(database) {
  if (!database || typeof database.transaction !== "function") throw new TypeError("The GEO migration needs the product database.");
  const scoped = Boolean(database.transactionScope?.());
  const cached = migrations.get(database);
  if (cached && (!scoped || committedMigrations.has(database))) return cached;
  const attempt = database.transaction(async (/** @type {any} */ client) => {
    await raiseMigrationBounds(database, client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-geo-v1'))");
    const ddl = sql();
    await client.query(ddl);
    // A vocabulary word the domain added after this table was created is
    // otherwise refused on every existing database (vocabularyChecks.mjs).
    await refreshVocabularyChecks(client, ddl, GEO_SCHEMA);
    // The orders' and the ledger's row invariants (consistencyConstraints.mjs, E7 D(2)), NOT VALID here and validated below.
    await addConsistencyConstraints(client, GEO_SCHEMA);
    return { schema: GEO_SCHEMA, tables: GEO_TABLES };
  });
  // DDL released from a savepoint is still owned by the enclosing transaction.
  // Its rollback must not leave a successful migration cached for the retry.
  if (!scoped) migrations.set(database, attempt);
  let result;
  try { result = await attempt; if (!scoped) committedMigrations.add(database); }
  catch (error) { if (!scoped) migrations.delete(database); throw error; }
  if (!scoped) await validateConsistencyConstraints(database, GEO_SCHEMA);
  return result;
}
