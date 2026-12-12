import { prepareGeoLegacyError, resolveGeoErrorIds } from "./geoLegacyErrorIdentity.mjs";
import { validateGeoConfirmationRound } from "./geoConfirmationAuthorization.mjs";
import { GEO_JOB_MAX_ATTEMPTS } from "./geoConfirmationPolicy.mjs";
import { createHash } from "node:crypto";
import { geoValueCanonical, geoAutomationEnabled } from "@evimed/domain";
import { createModuleEvolutionPolicies } from "./moduleEvolutionPolicies.mjs";
import { GEO_MEASUREMENT_METHOD_VERSION, geoValueJudged } from "@evimed/domain";
import { migrateProductStore } from "./productPersistence.mjs";
import { preserveGeoAssessment, geoAssessmentId } from "./geoLearningSignals.mjs";
/**
 * SQL for 「循证 GEO」's measurement tables (build spec §2): rounds, probe
 * jobs, snapshots, facts, errors and metrics, plus the reads of the content
 * tables the measurement needs (projects, questions, claims, sources, the
 * journey's care nodes, published order URLs).
 *
 * Hidden knowledge:
 *
 * - **The DDL is package A's** (`geoPersistence.mjs`, `migrateGeo`). `ready()`
 *   runs it and then adds, `IF NOT EXISTS`, the columns this package writes
 *   that the build spec's table list does not name — so the measurement works
 *   on A's DDL whether or not it has caught up: `facts.red_flag_expected`,
 *   `red_flag_hits`, `safety_terms_hit` (M-11, M-12), `metrics.variant`,
 *   `rival`, `reason` (a cell's variant, competitor and not-measurable reason),
 *   `snapshots.probe_job_id` (which job — so which repeat — asked),
 *   `probe_jobs.external_ref` (the request id of the task the inclusion vendor or the probe host accepted),
 *   `errors.notified_at` (an urgent error is notified exactly once), and
 *   `facts.registry_key`, `reparsed_at` and `judge_extract` (which names and
 *   owned sources a row was counted under, when it was counted again, and the
 *   judge's recommendation sentences and entity names it was counted with).
 * - **One prober at a time, across processes.** The probe host serves one
 *   request at a time; `withProbeLock` holds the session advisory lock
 *   `hashtext('evimed_geo_probe')` on a dedicated connection for the length of
 *   the work and releases it in `finally` (a dropped connection releases it
 *   too). A second process gets `{ acquired: false }` and asks nothing.
 * - **Leases survive crashes.** A job is leased with an owner and an expiry;
 *   an expired lease goes back to the queue, except a job that already holds
 *   a task a vendor or the probe host accepted (its request id in
 *   `external_ref`), which is polled rather than resubmitted (each submission
 *   costs the platform's account).
 * - **Every read is scoped by the GEO project**, and every row written carries
 *   the project's `user_id`.
 *
 * @module geoMeasureStore
 */

import { migrateGeo } from "./geoPersistence.mjs";
import { roundAnswers, tallySources } from "./geoSourceAnswers.mjs";
import { geoOwnedLinkKey } from "./geoStore.mjs";
import { GEO_UNDELIVERED_FAILURE_CODES } from "./geoProbeGateway.mjs";
import { HttpError, randomId } from "./security.mjs";
import { OPEN_COST_VALUE } from "./usageLedger.mjs";
import { raiseMigrationBounds } from "./controlPlaneDatabase.mjs";

/** The complete interference identity of a round, in its existing JSON surface.
 * Unknown engine versions are explicit strata, never guessed from an assistant's name.
 * @param {any} surface @param {string[]} engines */
export function geoInterventionIdentity(surface, engines) {
  const input = surface?.intervention ?? {};
  return {
    policyRevisionId: input.policyRevisionId ?? null, contentRevision: input.contentRevision ?? null, strategyRevision: input.strategyRevision ?? null,
    questionSetVersion: input.questionSetVersion ?? null,
    engines: engines.map((engine) => ({ engine, observedVersion: input.engineVersions?.[engine] ?? "unknown" })),
    placements: Array.isArray(input.placements) ? input.placements : [], channels: Array.isArray(input.channels) ? input.channels : [],
    sourceRevision: input.sourceRevision ?? null,
  };
}

/** The advisory lock key text; `hashtext` of it is the lock. */
export const GEO_PROBE_LOCK_KEY = "evimed_geo_probe";

/** Rounds whose big versions wait for the night window. */
export const GEO_NIGHT_ROUND_KINDS = Object.freeze(["baseline", "weekly", "noise"]);

/**
 * The original cells of a one-shot diagnosis an earlier recovery still holds: its job for the same question and engine is queued,
 * leased, answered, or failed in a way that may have reached the provider. A recovery whose job provably never reached it (skipped,
 * or failed with `GEO_UNDELIVERED_FAILURE_CODES` and no vendor task taken) holds nothing: the cell may be recovered again
 * (2026-10-25: one generation was the limit, so a recovery asked while the probe host was down used the cell's only chance).
 * @param {{ query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> }} db
 * @param {string} geoProjectId @param {string} originalRoundId @param {string[]} jobIds the original round's job ids
 * @returns {Promise<Set<string>>}
 */
export async function geoRecoveryHeldCells(db, geoProjectId, originalRoundId, jobIds) {
  if (!jobIds.length) return new Set();
  const rows = (await db.query(`SELECT DISTINCT original.id FROM evimed_geo.probe_jobs original
      JOIN evimed_geo.rounds prior ON prior.geo_project_id = $1 AND prior.ref ->> 'recoveryOf' = $2 AND (prior.ref -> 'recoveredJobIds') ? original.id
      LEFT JOIN evimed_geo.probe_jobs again ON again.round_id = prior.id AND again.question_id = original.question_id AND again.engine = original.engine
    WHERE original.round_id = $2 AND original.id = ANY($3::text[])
      AND (again.id IS NULL OR NOT (again.status IN ('failed', 'skipped') AND again.external_ref IS NULL
        AND (again.status = 'skipped' OR again.error_code = ANY($4::text[]))
        AND NOT EXISTS (SELECT 1 FROM evimed_geo.snapshots answered WHERE answered.probe_job_id = again.id AND answered.status IN ('valid', 'refusal'))))`,
  [geoProjectId, originalRoundId, jobIds, [...GEO_UNDELIVERED_FAILURE_CODES]])).rows;
  return new Set(rows.map((row) => String(row.id)));
}

/**
 * The question set recurring measurement reads (a baseline, a weekly re-measure, a sentinel, a noise round): the newest set saved
 * under a recurring agreement, else the newest locked set saved without one, else (none locked yet) the newest version any live
 * measured question carries. A set imported under a one-shot agreement is measured only through its explicit start
 * (`geoStartDiagnosis`), so it never replaces the set monitoring reads: importing one silently stopped every recurring round
 * (2026-10-25). `oneShot` names the one-shot versions; `version` is null when nothing else is left to measure; `locked` says the
 * set is one the programme measures (saved under a recurring agreement, or locked), not the newest draft.
 * @param {{ query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> }} db @param {string} geoProjectId
 * @returns {Promise<{ version: number | null, contract: Record<string, any> | null, locked: boolean, oneShot: number[] }>}
 */
export async function geoMonitoringSet(db, geoProjectId) {
  const sets = (await db.query(`SELECT version, contract, locked_at FROM evimed_geo.question_sets WHERE geo_project_id = $1 ORDER BY version DESC`,
    [geoProjectId])).rows;
  const oneShot = sets.filter((set) => set.contract?.samplingMode === "one_shot").map((set) => Number(set.version));
  const chosen = sets.find((set) => set.contract && set.contract.samplingMode !== "one_shot") ?? sets.find((set) => !set.contract && set.locked_at);
  if (chosen) return { version: Number(chosen.version), contract: chosen.contract ?? null, locked: true, oneShot };
  const latest = (await db.query(`SELECT max(set_version) AS version FROM evimed_geo.questions WHERE geo_project_id = $1 AND is_measured
      AND retired_at IS NULL AND NOT (set_version = ANY($2::integer[]))`, [geoProjectId, oneShot])).rows[0]?.version;
  return { version: latest == null ? null : Number(latest), contract: null, locked: false, oneShot };
}

/**
 * The SQL test that a round heard an answer: one valid or refused snapshot. A round that closed with its engines paused or the
 * probe host down (2026-10-25) heard none, and is never "the latest", the baseline, a week or a source count's round.
 * @param {string} alias the rounds alias of the query it goes into (a literal of the caller's own SQL, never input)
 */
export const GEO_ROUND_ANSWERED = (alias) => `EXISTS (SELECT 1 FROM evimed_geo.snapshots answered WHERE answered.round_id = ${alias}.id
  AND answered.status IN ('valid', 'refusal'))`;

const ENSURE_COLUMNS = `
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS red_flag_expected jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS red_flag_hits jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS safety_terms_hit jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS variant text;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS rival text;
ALTER TABLE evimed_geo.metrics ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE evimed_geo.snapshots ADD COLUMN IF NOT EXISTS probe_job_id text;
ALTER TABLE evimed_geo.probe_jobs ADD COLUMN IF NOT EXISTS external_ref text;
ALTER TABLE evimed_geo.probe_jobs ADD COLUMN IF NOT EXISTS sample_started_at timestamptz;
ALTER TABLE evimed_geo.probe_jobs ADD COLUMN IF NOT EXISTS dispatch_started_at timestamptz;
-- The version fence (docs/GEO_CONFIRMATION_ROLLOUT.md). A worker of this version writes the attempt number it just took into
-- lease_fence when it leases a job; one that predates the confirmation authorization and the three-attempt limit does not, and the
-- database refuses its lease of a confirmation job. Only the queued -> leased step is fenced: recovery of a late receipt is not a lease.
ALTER TABLE evimed_geo.probe_jobs ADD COLUMN IF NOT EXISTS lease_fence integer;
CREATE OR REPLACE FUNCTION evimed_geo.probe_jobs_confirm_fence() RETURNS trigger AS $fence$
BEGIN
  IF OLD.status = 'queued' AND NEW.status = 'leased' AND NEW.lease_fence IS DISTINCT FROM NEW.attempts
     AND EXISTS (SELECT 1 FROM evimed_geo.rounds r WHERE r.id = NEW.round_id AND r.kind = 'confirm') THEN
    RAISE EXCEPTION 'geo_confirmation_worker_outdated: stop this worker and start the current version' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fence$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS probe_jobs_confirm_fence ON evimed_geo.probe_jobs;
CREATE TRIGGER probe_jobs_confirm_fence BEFORE UPDATE OF status ON evimed_geo.probe_jobs
  FOR EACH ROW EXECUTE FUNCTION evimed_geo.probe_jobs_confirm_fence();
ALTER TABLE evimed_geo.errors ADD COLUMN IF NOT EXISTS notified_at timestamptz;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS registry_key text;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS reparsed_at timestamptz;
ALTER TABLE evimed_geo.facts ADD COLUMN IF NOT EXISTS judge_extract jsonb;
CREATE INDEX IF NOT EXISTS geo_snapshots_parse_idx ON evimed_geo.snapshots (asked_at) WHERE status IN ('valid', 'refusal');
CREATE INDEX IF NOT EXISTS geo_snapshots_job_idx ON evimed_geo.snapshots (probe_job_id);
CREATE INDEX IF NOT EXISTS geo_probe_jobs_round_idx ON evimed_geo.probe_jobs (round_id, status);
`;

const ready = new WeakMap();

/** @param {unknown} value */
const iso = (value) => (value == null ? null : new Date(/** @type {any} */ (value)).toISOString());
/** @param {unknown} value */
const num = (value) => (value == null ? null : Number(value));
/** @param {unknown} value @returns {any[]} */
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * @typedef {object} GeoProjectRow
 * @property {string} id
 * @property {string} userId
 * @property {string} projectId
 * @property {Record<string, any>} product
 * @property {Array<Record<string, any>>} competitors
 * @property {string[]} engines
 * @property {string} status
 * @property {Record<string, any>} steps
 * @property {number} coverageDays
 * @property {string[]} entityKeys
 */

/** @param {any} row @returns {GeoProjectRow} */
function projectRow(row) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    projectId: String(row.project_id),
    product: row.product && typeof row.product === "object" ? row.product : {},
    competitors: list(row.competitors),
    engines: list(row.engines).map(String),
    status: String(row.status),
    steps: row.steps ?? {},
    coverageDays: Number(row.coverage_days),
    entityKeys: list(row.entity_keys).map(String),
  };
}

/** @param {any} row */
export function jobRow(row) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    roundId: String(row.round_id),
    geoProjectId: String(row.geo_project_id),
    questionId: String(row.question_id),
    engine: String(row.engine),
    repeatIndex: Number(row.repeat_index ?? 0),
    status: String(row.status),
    attempts: Number(row.attempts ?? 0),
    roundKind: row.round_kind ?? null,
    samplingMode: row.measurement_contract?.samplingMode ?? null,
    runAfter: iso(row.run_after),
    leaseOwner: row.lease_owner ?? null,
    leaseUntil: iso(row.lease_until),
    snapshotId: row.snapshot_id ?? null,
    errorCode: row.error_code ?? null,
    externalRef: row.external_ref ?? null,
    submittedAt: iso(row.submitted_at),
    sampleStartedAt: iso(row.sample_started_at),
  };
}

/** @param {any} row */
export function snapshotRow(row) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    roundId: row.round_id ?? null,
    geoProjectId: String(row.geo_project_id),
    questionId: row.question_id ?? null,
    engine: String(row.engine ?? ""),
    askedAt: iso(row.asked_at),
    status: String(row.status),
    answerText: row.answer_text ?? null,
    answerSha256: row.answer_sha256 ?? null,
    citations: list(row.citations),
    screenshotSha256: row.screenshot_sha256 ?? null,
    surface: row.surface && typeof row.surface === "object" ? row.surface : null,
    latencyMs: num(row.latency_ms),
    warnings: list(row.warnings),
    probeJobId: row.probe_job_id ?? null,
  };
}

/** @param {any} row */
export function errorRow(row) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    geoProjectId: String(row.geo_project_id),
    fingerprint: String(row.fingerprint),
    errorRevision: row.error_revision ?? null,
    judgmentState: row.judgment_state ?? "active", judgmentCorrection: row.judgment_correction ?? null, judgmentHistory: list(row.judgment_history),
    engine: String(row.engine),
    questionId: row.question_id ?? null,
    firstSnapshotId: row.first_snapshot_id ?? null,
    lastSnapshotId: row.last_snapshot_id ?? null,
    statement: row.statement ?? null,
    errorType: row.error_type ?? null,
    severity: row.severity ?? null,
    severityBasis: row.severity_basis ?? "initial",
    claimId: row.claim_id ?? null,
    evidenceQuote: row.evidence_quote ?? null,
    confirm: row.confirm && typeof row.confirm === "object" ? row.confirm : null,
    citedSource: row.cited_source && typeof row.cited_source === "object" ? row.cited_source : null,
    action: row.action ?? null,
    responsible: row.responsible ?? null,
    status: String(row.status),
    closedSnapshotId: row.closed_snapshot_id ?? null,
    materials: list(row.materials),
    notifiedAt: iso(row.notified_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export class GeoMeasureStore {
  /** @param {{ query: (text: string, values?: unknown[]) => Promise<any>, transaction: (operation: (client: any) => Promise<any>) => Promise<any>, withClient: (operation: (client: any) => Promise<any>) => Promise<any> }} database  a ControlPlaneDatabase
   * @param {{policies?: any, sampleClock?: (() => Date) | null}} [options] */
  constructor(database, { policies = createModuleEvolutionPolicies(), sampleClock = null } = {}) {
    if (!database || typeof database.query !== "function" || typeof database.transaction !== "function") {
      throw new TypeError("The GEO measurement store needs the control-plane database.");
    }
    this.policies = policies;
    this.database = database;
    this.sampleClock = sampleClock;
  }

  /** The schema, and the columns this package writes. Once per database object. */
  async ready() {
    const cached = ready.get(this.database);
    if (cached) return cached;
    const attempt = (async () => {
      await migrateGeo(this.database);
      await migrateProductStore(this.database);
      await this.database.transaction(async (/** @type {any} */ client) => {
        await raiseMigrationBounds(this.database, client);
        await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-geo-measure-v1'))");
        await client.query(ENSURE_COLUMNS);
      });
      return true;
    })();
    ready.set(this.database, attempt);
    try { return await attempt; }
    catch (error) { ready.delete(this.database); throw error; }
  }

  /** @param {string} text @param {unknown[]} [values] */
  async query(text, values = []) {
    await this.ready();
    return this.database.query(text, values);
  }

  /** @template T @param {(client: any) => Promise<T>} operation @returns {Promise<T>} */
  async transaction(operation) {
    await this.ready();
    return this.database.transaction(operation);
  }

  /**
   * Run `operation` while holding the probe lock; `{ acquired: false }` when
   * another process holds it.
   * @template T @param {() => Promise<T>} operation
   * @returns {Promise<{ acquired: false } | { acquired: true, value: T }>}
   */
  async withProbeLock(operation) {
    await this.ready();
    return this.database.withClient(async (/** @type {any} */ client) => {
      const locked = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [GEO_PROBE_LOCK_KEY]);
      if (!locked.rows[0]?.ok) return { acquired: /** @type {const} */ (false) };
      try {
        return { acquired: /** @type {const} */ (true), value: await operation() };
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtext($1))", [GEO_PROBE_LOCK_KEY]).catch(() => {});
      }
    });
  }

  // ───────────────────────── projects and context ─────────────────────────

  /** @param {string} geoProjectId @returns {Promise<GeoProjectRow | null>} */
  async project(geoProjectId) {
    const result = await this.query("SELECT * FROM evimed_geo.projects WHERE id = $1 AND deleted_at IS NULL", [geoProjectId]);
    return result.rows[0] ? projectRow(result.rows[0]) : null;
  }

  /**
   * Everything the parser and the judge read about a project: the product and
   * competitors, the active claims (latest version of each), the care red
   * flags of the latest journey, and what counts as our source. With a
   * `roundId` the judge's part (`judgeProduct`, `judgeCompetitors`, `judgeOwned`,
   * `value`, `claims`, `careFlags`) is the basis the round froze when it
   * started, when it has one.
   * @param {string} geoProjectId @param {string | null} [roundId]
   */
  async projectContext(geoProjectId, roundId = null) {
    const project = await this.project(geoProjectId);
    if (!project) return null;
    const [claims, journey, owned, published, ownedLinks, profile] = await Promise.all([
      this.query(`SELECT * FROM (SELECT DISTINCT ON (claim_key) *
        FROM evimed_geo.claims WHERE geo_project_id = $1 ORDER BY claim_key, version DESC) latest
        WHERE status = 'active' LIMIT 400`, [geoProjectId]),
      this.query(`SELECT data FROM evimed_geo.journeys WHERE geo_project_id = $1 ORDER BY version DESC LIMIT 1`, [geoProjectId]),
      this.query(`SELECT domain FROM evimed_geo.sources WHERE geo_project_id = $1 AND layer = 'owned'`, [geoProjectId]),
      this.query(`SELECT DISTINCT published_url FROM evimed_geo.orders WHERE geo_project_id = $1 AND published_url IS NOT NULL
        AND state IN ('published', 'verified', 'settled')`, [geoProjectId]),
      // What the brand published itself and has not retired (gap E6). The
      // parser and the metrics compare by `canonicalGeoUrl`, which drops the
      // query, so a page named by its query (a 百家号 post, …/s?id=…) would
      // stand for every page of its host there: it is left out, and its
      // citations are matched on the page by the link's own key instead.
      this.query(`SELECT url FROM evimed_geo.owned_links WHERE geo_project_id = $1 AND status = 'active'`, [geoProjectId]),
      this.query(`SELECT version, data FROM evimed_geo.value_profiles WHERE geo_project_id = $1 ORDER BY version DESC LIMIT 1`, [geoProjectId]),
    ]);
    /** @type {Array<{ id: string, text: string, node: string | null }>} */
    const careFlags = [];
    for (const node of list(journey.rows[0]?.data?.careNodes)) {
      for (const flag of list(node?.redFlags)) {
        const text = String(flag ?? "").trim();
        if (text && careFlags.length < 40 && !careFlags.some((entry) => entry.text === text)) {
          careFlags.push({ id: `F${careFlags.length + 1}`, text, node: node?.node ? String(node.node) : null });
        }
      }
    }
    const claimRows = claims.rows.map((row) => ({
      id: String(row.id), key: String(row.claim_key), statement: String(row.statement), quote: String(row.quote),
      version: Number(row.version), population: row.population ?? null, elements: row.elements ?? {},
      evidenceLevel: row.evidence_level ?? null, validUntil: iso(row.valid_until),
      sourceRef: String(row.source_ref ?? ""), sourceKind: row.source_kind ?? null, inLabel: row.in_label ?? null,
      cardId: row.card_id ?? null, cardClaimId: row.card_claim_id ?? null, cardRevision: row.card_revision == null ? null : Number(row.card_revision),
    }));
    // The cards are the ground truth: a project with verified claims in its product-zone cards is judged against those and nothing
    // else (a claim its card ruler marked ⚠ never reached a card). A project with no cards yet is judged against its claim table.
    // A card the zone has taken back stands for nothing it said (C-3): its claims are out of both, the cards' and the table's - the
    // owner took them back, and an answer is not right or wrong against them.
    const frozen = roundId ? (await this.round(roundId))?.ref?.evaluationBasis : null;
    const withdrawn = frozen?.claims ? new Set() : await this.#withdrawnCards(claimRows.map((claim) => claim.cardId).filter(Boolean));
    const standing = claimRows.filter((claim) => !claim.cardId || !withdrawn.has(claim.cardId));
    const carded = standing.filter((claim) => claim.cardId);
    const liveOwned = {
      domains: owned.rows.map((row) => String(row.domain).toLowerCase()).filter(Boolean),
      urls: [...published.rows.map((row) => String(row.published_url)),
        ...ownedLinks.rows.map((row) => String(row.url)).filter((url) => !geoOwnedLinkKey(url).named)].filter(Boolean),
    };
    return {
      project,
      // The round's basis (Q-9): what a verdict is judged against and what a count is made of, as they stood when the round started.
      // `owned` and `project` stay the current ones (error tracing, the metrics and counting again read those).
      judgeProduct: frozen?.product ?? project.product, judgeCompetitors: frozen?.competitors ?? project.competitors,
      judgeOwned: frozen?.owned ?? liveOwned,
      // What the judge reads of the profile (scope, summary, findings) and nothing it does not: the round freezes this, row by row.
      value: frozen?.value ?? { version: Number(profile.rows[0]?.version ?? 0), data: geoValueJudged(profile.rows[0]?.data) },
      claims: frozen?.claims ?? (carded.length ? carded : standing),
      careFlags: frozen?.careFlags ?? careFlags,
      owned: liveOwned,
    };
  }

  /**
   * What a round that starts now is judged and counted against, whole: the product and competitors the judge is told and the brands
   * are counted by, the sites that are ours, the value profile's scope, summary and findings, the claims, the care red flags. A round
   * freezes this when it starts (`startRound`), so every answer of the round is held to one basis.
   * @param {string} geoProjectId
   */
  async evaluationBasis(geoProjectId) {
    const context = await this.projectContext(geoProjectId);
    if (!context) return null;
    return { product: context.project.product, competitors: context.project.competitors, owned: context.owned, value: context.value,
      claims: context.claims, careFlags: context.careFlags };
  }

  /**
   * Which of these cards the evidence zone has taken back (`evidence_cards.withdrawn`). The zone's tables are another module's: a
   * deployment without them has no card to have taken back, and a card id nobody holds is not withdrawn.
   * @param {string[]} cardIds @returns {Promise<Set<string>>}
   */
  async #withdrawnCards(cardIds) {
    const ids = [...new Set(cardIds.map(String))];
    if (!ids.length) return new Set();
    const present = (await this.query(`SELECT to_regclass('evimed_frontier.evidence_cards') IS NOT NULL AS present`)).rows[0]?.present === true;
    if (!present) return new Set();
    const rows = await this.query(`SELECT id FROM evimed_frontier.evidence_cards WHERE id = ANY($1::text[]) AND withdrawn IS NOT NULL`, [ids]);
    return new Set(rows.rows.map((/** @type {any} */ row) => String(row.id)));
  }

  /**
   * Questions of a project with their pool, group and weight.
   * @param {string} geoProjectId @param {{ ids?: string[] | null, measuredOnly?: boolean }} [options]
   */
  async questions(geoProjectId, { ids = null, measuredOnly = false } = {}) {
    const result = await this.query(`SELECT q.id, q.text, q.set_version, q.is_measured, q.retired_at, coalesce(q.pool, g.pool) AS pool,
        q.group_id, g.weight, g.is_control, g.journey_stage, g.audience
      FROM evimed_geo.questions q JOIN evimed_geo.question_groups g ON g.id = q.group_id
      WHERE q.geo_project_id = $1 AND ($2::text[] IS NULL OR q.id = ANY($2::text[]))
        AND (NOT $3::boolean OR (q.is_measured AND q.retired_at IS NULL))
      ORDER BY g.weight DESC NULLS LAST, q.created_at, q.id`, [geoProjectId, ids, measuredOnly]);
    return result.rows.map((row) => ({
      id: String(row.id), text: String(row.text), setVersion: Number(row.set_version), measured: Boolean(row.is_measured),
      retired: row.retired_at != null, pool: row.pool ?? null, groupId: String(row.group_id), weight: num(row.weight),
      isControl: Boolean(row.is_control), journeyStage: row.journey_stage ?? null, audience: row.audience ?? null,
    }));
  }

  /**
   * The measured questions of the set recurring measurement reads (`geoMonitoringSet`).
   * @param {string} geoProjectId
   */
  async measuredQuestions(geoProjectId) {
    const rows = await this.questions(geoProjectId, { measuredOnly: true });
    if (!rows.length) return { setVersion: null, questions: [] };
    const { version } = await geoMonitoringSet(this, geoProjectId);
    return version == null ? { setVersion: null, questions: [] } : { setVersion: version, questions: rows.filter((row) => row.setVersion === version) };
  }

  // ───────────────────────── rounds and jobs ─────────────────────────

  /**
   * Write a round and its jobs in one transaction. Jobs are stamped a
   * millisecond apart in the order given, which is the order they are asked.
   * @param {{ id: string, userId: string, geoProjectId: string, kind: string, setVersion: number | null, engines: string[],
   *   surface: Record<string, unknown>, planned: number, ref: Record<string, unknown> | null, now: Date }} round
   * @param {Array<{ questionId: string, engine: string, repeatIndex: number }>} jobs
   */
  async createRound(round, jobs) {
    const [strategy, content, placements, sources] = await Promise.all([
      this.query("SELECT max(version) AS version FROM evimed_geo.strategy WHERE geo_project_id=$1", [round.geoProjectId]),
      this.query("SELECT id, content_sha256, status FROM evimed_geo.articles WHERE geo_project_id=$1 ORDER BY id", [round.geoProjectId]),
      this.query("SELECT id, media_type, resource_id, state, body_sha256 FROM evimed_geo.orders WHERE geo_project_id=$1 ORDER BY id", [round.geoProjectId]),
      this.query("SELECT id, version, status FROM evimed_geo.claims WHERE geo_project_id=$1 ORDER BY id", [round.geoProjectId]),
    ]);
    const policy = await this.policies.resolve("geo", {supplements: []});
    const intervention = geoInterventionIdentity({ intervention: {
      .../** @type {any} */ (round.surface?.intervention ?? {}), policyRevisionId: policy.revisionId, questionSetVersion: round.setVersion,
      strategyRevision: strategy.rows[0]?.version ?? null, contentRevision: content.rows,
      placements: placements.rows, channels: [...new Set(placements.rows.map((row) => row.media_type))], sourceRevision: sources.rows,
    } }, round.engines);
    const requestDigest = createHash("sha256").update(geoValueCanonical({ setVersion: round.setVersion, engines: round.engines,
      contract: round.surface.measurementContract ?? null, jobs, recoveryOf: round.ref?.recoveryOf ?? null })).digest("hex");
    return this.transaction(async (client) => {
      let confirmationAuthorization = null;
      if (round.ref?.requestKey) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('evimed-geo-diagnosis:' || $1))`, [round.geoProjectId]);
        const existing = (await client.query(`SELECT id, set_version, surface, ref FROM evimed_geo.rounds WHERE geo_project_id=$1 AND user_id=$2 AND ref->>'requestKey'=$3`, [round.geoProjectId, round.userId, round.ref.requestKey])).rows[0];
        if (existing) {
          if (existing.ref?.requestDigest !== requestDigest) throw new HttpError(409, "geo_request_key_conflict", "This request key already names a different diagnosis.");
          return String(existing.id);
        }
      }
      if (round.kind === "confirm") {
        // Serialize automatic acceptance with scope edits and consent withdrawal on the same project row.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('evimed-geo-set:' || $1))`, [round.geoProjectId]);
        const current = (await client.query(`SELECT * FROM evimed_geo.projects WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [round.geoProjectId])).rows[0];
        const authorized = current ? projectRow(current) : null;
        if (!authorized || authorized.status !== "active" || !geoAutomationEnabled(authorized)
          || round.engines.some((engine) => !authorized.steps.monitoring.automation.engines.includes(engine))) {
          throw new HttpError(409, "geo_monitoring_authorization_required", "Automatic confirmation requires current monitoring authorization for these engines.");
        }
        confirmationAuthorization = await validateGeoConfirmationRound(client, current, round, jobs);
      }
      if (round.ref?.recoveryOf) {
        // Under the diagnosis lock above: two recoveries of one cell cannot both pass.
        const held = await geoRecoveryHeldCells(client, round.geoProjectId, String(round.ref.recoveryOf), /** @type {string[]} */ (round.ref.recoveredJobIds));
        if (held.size) throw new HttpError(409, "geo_recovery_exhausted", "An earlier recovery of these cells is running, answered, or may have reached the provider; inspect it first.");
      }
      await client.query(`INSERT INTO evimed_geo.rounds (id, user_id, geo_project_id, kind, set_version, engines, surface, status, planned, done, failed, ref, created_at)
        VALUES ($1, $2, $3, $4, $5, $6::text[], $7::jsonb, 'queued', $8, 0, 0, $9::jsonb, $10)`,
      [round.id, round.userId, round.geoProjectId, round.kind, round.setVersion, round.engines, JSON.stringify({ ...round.surface, intervention, ...(confirmationAuthorization ? { confirmationAuthorization } : {}) }), round.planned,
        round.ref ? JSON.stringify({ ...round.ref, requestDigest }) : null, round.now.toISOString()]);
      const base = round.now.getTime();
      for (let offset = 0; offset < jobs.length; offset += 200) {
        const batch = jobs.slice(offset, offset + 200);
        /** @type {unknown[]} */
        const values = [];
        const tuples = batch.map((job, index) => {
          const at = new Date(base + offset + index).toISOString();
          values.push(randomId("gj_"), round.userId, round.id, round.geoProjectId, job.questionId, job.engine, job.repeatIndex, at);
          const n = values.length;
          return `($${n - 7}, $${n - 6}, $${n - 5}, $${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, 'queued', 0, $${n}, $${n})`;
        });
        await client.query(`INSERT INTO evimed_geo.probe_jobs (id, user_id, round_id, geo_project_id, question_id, engine, repeat_index, status, attempts, created_at, updated_at)
          VALUES ${tuples.join(", ")}`, values);
      }
      return round.id;
    });
  }

  /** @param {string} roundId */
  async round(roundId) {
    const result = await this.query("SELECT *, sample_date::text AS sample_date_text FROM evimed_geo.rounds WHERE id = $1", [roundId]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id), userId: String(row.user_id), geoProjectId: String(row.geo_project_id), kind: String(row.kind),
      setVersion: num(row.set_version), engines: list(row.engines).map(String), surface: row.surface ?? {}, status: String(row.status),
      planned: Number(row.planned), done: Number(row.done), failed: Number(row.failed),
      sampleDate: row.sample_date_text ?? null,
      ref: row.ref ?? null, createdAt: iso(row.created_at), startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
    };
  }

  /**
   * An open round of this kind for this project whose `ref` contains `ref`.
   * @param {string} geoProjectId @param {string} kind @param {Record<string, unknown>} ref
   */
  async openRoundWithRef(geoProjectId, kind, ref) {
    const result = await this.query(`SELECT id FROM evimed_geo.rounds WHERE geo_project_id = $1 AND kind = $2 AND status IN ('queued', 'running')
      AND ref @> $3::jsonb ORDER BY created_at LIMIT 1`, [geoProjectId, kind, JSON.stringify(ref)]);
    return result.rows[0] ? String(result.rows[0].id) : null;
  }

  /** Existing work may be shared only with an error inside the current consent. @param {any} error @param {string} roundId @param {string | null} observationId */
  async canJoinConfirmation(error, roundId, observationId) {
    try {
      return await this.transaction(async client => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('evimed-geo-set:' || $1))`, [error.geoProjectId]);
        const project = (await client.query(`SELECT * FROM evimed_geo.projects WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [error.geoProjectId])).rows[0];
        if (!project || project.status !== "active" || !geoAutomationEnabled(projectRow(project))) return false;
        const row = (await client.query(`SELECT * FROM evimed_geo.rounds WHERE id=$1 AND geo_project_id=$2 AND kind='confirm' AND status IN ('queued','running')`, [roundId, error.geoProjectId])).rows[0];
        if (!row) return false;
        const jobs = (await client.query(`SELECT question_id AS "questionId", engine, repeat_index AS "repeatIndex" FROM evimed_geo.probe_jobs WHERE round_id=$1 ORDER BY repeat_index`, [roundId])).rows;
        await validateGeoConfirmationRound(client, project, { setVersion: Number(row.set_version), engines: row.engines, planned: Number(row.planned),
          acceptedGeneration: row.surface?.confirmationAuthorization?.generation, createdAt: row.created_at,
          ref: { errorId: error.id, observationId, eventId: error.confirm?.eventId ?? error.confirm?.observationId ?? observationId } }, jobs, { joining: true });
        return true;
      });
    } catch (cause) {
      if (cause instanceof HttpError) return false;
      throw cause;
    }
  }

  /**
   * Leases whose holder died go back to the queue. A job that holds the request id of an accepted task (an inclusion vendor's or the
   * probe host's) keeps its lease and is polled instead: the task is paid for, and asking again would pay twice.
   * @param {Date} now
   */
  async recoverExpiredLeases(now) {
    // A crash between inclusion snapshot preservation and fact writing must not lose the purchased hit or ask again.
    await this.query(`INSERT INTO evimed_geo.facts (snapshot_id,user_id,geo_project_id,brands,mentions_ours,brands_mentioned,parser_version,failure_mode,created_at)
      SELECT s.id,s.user_id,s.geo_project_id,
        CASE WHEN s.surface->'hit'='true'::jsonb THEN jsonb_build_array(jsonb_build_object('name',CASE WHEN r.ref#>'{evaluationBasis,product}' IS NOT NULL THEN coalesce(nullif(btrim(r.ref#>>'{evaluationBasis,product,brandName}'),''),'本品') ELSE coalesce(nullif(btrim(p.product->>'brandName'),''),'本品') END,
          'ours',true,'competitor',false,'position',NULL,'inRecommendation',false,'count',1)) ELSE '[]'::jsonb END,
        s.surface->'hit'='true'::jsonb, CASE WHEN s.surface->'hit'='true'::jsonb THEN 1 ELSE 0 END, 'inclusion-1',
        CASE WHEN s.surface->'hit'='true'::jsonb THEN NULL ELSE 'omitted' END, $1
      FROM evimed_geo.snapshots s JOIN evimed_geo.rounds r ON r.id=s.round_id AND r.geo_project_id=s.geo_project_id AND r.user_id=s.user_id
        JOIN evimed_geo.projects p ON p.id=s.geo_project_id AND p.user_id=s.user_id
      WHERE s.status='valid' AND s.surface->>'mode'='inclusion' AND s.surface->'hit' IN ('true'::jsonb,'false'::jsonb)
        AND r.surface->'measurementContract'->>'samplingMode'='one_shot' AND NOT EXISTS (SELECT 1 FROM evimed_geo.facts f WHERE f.snapshot_id=s.id)
      ON CONFLICT (snapshot_id) DO NOTHING`, [now.toISOString()]);
    const completed = await this.query(`UPDATE evimed_geo.probe_jobs j SET status='done', lease_owner=NULL, lease_until=NULL,
      snapshot_id=(SELECT s.id FROM evimed_geo.snapshots s WHERE s.probe_job_id=j.id AND s.status IN ('valid','refusal') ORDER BY s.asked_at DESC NULLS LAST,s.id DESC LIMIT 1), updated_at=$1
      FROM evimed_geo.rounds r WHERE r.id=j.round_id AND (r.surface->'measurementContract'->>'samplingMode'='one_shot' OR r.kind='confirm')
      AND j.status='leased' AND j.lease_until<$1 AND EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.probe_job_id=j.id AND s.status IN ('valid','refusal')) RETURNING j.id, j.round_id`, [now.toISOString()]);
    for (const roundId of new Set(completed.rows.map(row => String(row.round_id)))) await this.transaction(client => recount(client, roundId));
    await this.transaction(async client => {
      const unknown = await client.query(`UPDATE evimed_geo.probe_jobs j SET status='failed', error_code='delivery_unknown_no_automatic_retry',
        snapshot_id=(SELECT s.id FROM evimed_geo.snapshots s WHERE s.probe_job_id=j.id AND s.warnings @> '["delivery_unknown_no_automatic_retry"]'::jsonb ORDER BY s.id DESC LIMIT 1),
        lease_owner=NULL, lease_until=NULL, updated_at=$1 FROM evimed_geo.rounds r
        WHERE r.id=j.round_id AND r.kind='confirm' AND (j.status='queued' OR (j.status='leased' AND j.lease_until<$1))
          AND EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.probe_job_id=j.id AND s.warnings @> '["delivery_unknown_no_automatic_retry"]'::jsonb)
        RETURNING j.round_id`, [now.toISOString()]);
      for (const roundId of new Set(unknown.rows.map(row => String(row.round_id)))) await recount(client, roundId);
    });
    // Never submit a legacy confirmation without its acceptance receipt, or
    // repeat an uncertain delivery after the final permitted attempt. Tasks
    // with an external ref were accepted upstream and remain pollable.
    await this.transaction(async client => {
      const stopped = await client.query(`UPDATE evimed_geo.probe_jobs j SET status='failed',
        error_code=CASE WHEN j.status='leased' THEN 'delivery_unknown_no_automatic_retry'
          WHEN r.surface->'confirmationAuthorization'->>'generation' IS NULL THEN 'geo_confirmation_legacy_unapproved'
          ELSE 'delivery_unknown_no_automatic_retry' END,
        lease_owner=NULL, lease_until=NULL, updated_at=$1
        FROM evimed_geo.rounds r WHERE r.id=j.round_id AND r.kind='confirm' AND j.external_ref IS NULL
          AND (j.status='queued' OR (j.status='leased' AND j.lease_until < $1))
          AND (r.surface->'confirmationAuthorization'->>'generation' IS NULL OR j.attempts >= $2 OR j.dispatch_started_at IS NOT NULL
            OR EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.probe_job_id=j.id AND s.warnings @> '["delivery_unknown_no_automatic_retry"]'::jsonb))
        RETURNING j.round_id`, [now.toISOString(), GEO_JOB_MAX_ATTEMPTS]);
      for (const roundId of new Set(stopped.rows.map(row => String(row.round_id)))) await recount(client, roundId);
    });
    const result = await this.query(`UPDATE evimed_geo.probe_jobs j SET status = CASE WHEN r.surface->'measurementContract'->>'samplingMode' = 'one_shot' THEN 'failed' ELSE 'queued' END,
        error_code = CASE WHEN r.surface->'measurementContract'->>'samplingMode' = 'one_shot' THEN 'delivery_unknown_no_automatic_retry' ELSE j.error_code END,
        lease_owner = NULL, lease_until = NULL, updated_at = $1
      FROM evimed_geo.rounds r WHERE r.id=j.round_id AND j.status = 'leased' AND j.lease_until < $1 AND j.external_ref IS NULL
        AND (r.kind <> 'confirm' OR (j.dispatch_started_at IS NULL AND j.attempts < $2
          AND r.surface->'confirmationAuthorization'->>'generation' IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.probe_job_id=j.id AND s.warnings @> '["delivery_unknown_no_automatic_retry"]'::jsonb)))
      RETURNING j.id`, [now.toISOString(), GEO_JOB_MAX_ATTEMPTS]);
    return (result.rowCount ?? result.rows.length) + (completed.rowCount ?? completed.rows.length);
  }

  /**
   * Lease the next job the probe may ask now: queued and due, on an engine
   * this channel serves and that is not paused, in an open round of an active
   * project, inside the night window when the round is a big baseline, weekly
   * or noise round, and not past the project's weekly ask cap.
   * @param {{ now: Date, owner: string, leaseUntil: Date, engines: string[], paused: string[], nightOpen: boolean,
   *   nightMinAsks: number, weekStart: Date, weeklyCap: number }} options
   */
  async leaseNextJob({ now, owner, leaseUntil, engines, paused, nightOpen, nightMinAsks, weekStart, weeklyCap }) {
    const result = await this.query(`WITH candidate AS (
        SELECT j.id FROM evimed_geo.probe_jobs j
          JOIN evimed_geo.rounds r ON r.id = j.round_id
          JOIN evimed_geo.projects p ON p.id = j.geo_project_id
        WHERE j.status = 'queued' AND (j.run_after IS NULL OR j.run_after <= $1)
          AND (r.kind <> 'confirm' OR (r.surface->'confirmationAuthorization'->>'generation' IS NOT NULL AND j.attempts < $11
            AND j.dispatch_started_at IS NULL AND NOT EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.probe_job_id=j.id
              AND s.warnings @> '["delivery_unknown_no_automatic_retry"]'::jsonb)))
          AND j.engine = ANY($2::text[]) AND NOT (j.engine = ANY($3::text[]))
          AND r.status IN ('queued', 'running') AND p.status = 'active' AND p.deleted_at IS NULL
          AND ($4::boolean OR r.surface->'measurementContract'->>'samplingMode' = 'one_shot' OR NOT (r.kind = ANY($5::text[])) OR r.planned <= $6)
          AND ($7::integer <= 0 OR (SELECT count(*) FROM evimed_geo.snapshots s
                WHERE s.geo_project_id = j.geo_project_id AND s.asked_at >= $8) < $7)
        ORDER BY r.created_at, j.created_at, j.id
        LIMIT 1
        FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE evimed_geo.probe_jobs j SET status = 'leased', lease_owner = $9, lease_until = $10, attempts = j.attempts + 1, lease_fence = j.attempts + 1, updated_at = $1,
        sample_started_at = coalesce($12::timestamptz, clock_timestamp()), dispatch_started_at=NULL
      FROM candidate WHERE j.id = candidate.id RETURNING j.*, (SELECT surface->'measurementContract' FROM evimed_geo.rounds WHERE id=j.round_id) AS measurement_contract,
        (SELECT kind FROM evimed_geo.rounds WHERE id=j.round_id) AS round_kind`,
    [now.toISOString(), engines, paused, nightOpen, [...GEO_NIGHT_ROUND_KINDS], nightMinAsks, weeklyCap, weekStart.toISOString(),
      owner, leaseUntil.toISOString(), GEO_JOB_MAX_ATTEMPTS, this.sampleClock?.().toISOString() ?? null]);
    return result.rows[0] ? jobRow(result.rows[0]) : null;
  }

  /**
   * Why nothing was leased, for the tick's counters: queued jobs held by the
   * night window and by the weekly cap right now.
   * @param {{ now: Date, engines: string[], nightOpen: boolean, nightMinAsks: number, weekStart: Date, weeklyCap: number }} options
   */
  async heldJobs({ now, engines, nightOpen, nightMinAsks, weekStart, weeklyCap }) {
    const result = await this.query(`SELECT
        count(*) FILTER (WHERE NOT $3::boolean AND r.kind = ANY($4::text[]) AND r.planned > $5)::integer AS night,
        count(*) FILTER (WHERE $6::integer > 0 AND (SELECT count(*) FROM evimed_geo.snapshots s
          WHERE s.geo_project_id = j.geo_project_id AND s.asked_at >= $7) >= $6)::integer AS cap
      FROM evimed_geo.probe_jobs j JOIN evimed_geo.rounds r ON r.id = j.round_id
      WHERE j.status = 'queued' AND (j.run_after IS NULL OR j.run_after <= $1) AND j.engine = ANY($2::text[]) AND r.status IN ('queued', 'running')`,
    [now.toISOString(), engines, nightOpen, [...GEO_NIGHT_ROUND_KINDS], nightMinAsks, weeklyCap, weekStart.toISOString()]);
    return { night: Number(result.rows[0]?.night ?? 0), cap: Number(result.rows[0]?.cap ?? 0) };
  }

  /**
   * Jobs that hold an accepted task (the inclusion vendor's, or the probe host's) and are due to be polled.
   * @param {{ now: Date, engines: string[], limit: number }} options
   */
  async heldJobsToPoll({ now, engines, limit }) {
    const result = await this.query(`SELECT j.*, r.kind AS round_kind, r.surface->'measurementContract' AS measurement_contract FROM evimed_geo.probe_jobs j JOIN evimed_geo.rounds r ON r.id=j.round_id WHERE j.status = 'leased' AND j.external_ref IS NOT NULL
      AND j.engine = ANY($2::text[]) AND (j.run_after IS NULL OR j.run_after <= $1) ORDER BY j.run_after NULLS FIRST, j.id LIMIT $3`,
    [now.toISOString(), engines, limit]);
    return result.rows.map(jobRow);
  }

  /**
   * The engines that have a job holding an accepted task: the probe queue keeps one task in flight per engine, so none of these is
   * given another job until the task has been read to its end.
   * @param {string[]} engines
   * @returns {Promise<string[]>}
   */
  async enginesHoldingTasks(engines) {
    const result = await this.query(`SELECT DISTINCT engine FROM evimed_geo.probe_jobs WHERE status = 'leased' AND external_ref IS NOT NULL AND engine = ANY($1::text[])`,
      [engines]);
    return result.rows.map((row) => String(row.engine));
  }

  /**
   * Hold the job on the request id of the task that was accepted for it. `submitted_at` is when the request was first held: a hold of
   * the same request keeps it (a job held before the column existed starts counting at its next hold).
   * @param {string} jobId @param {string} externalRef @param {{ now: Date, leaseUntil: Date, runAfter: Date }} at
   */
  async holdJob(jobId, externalRef, { now, leaseUntil, runAfter }) {
    await this.transaction(async client => {
    const result = await client.query(`UPDATE evimed_geo.probe_jobs j SET external_ref = $2, lease_until = $3, run_after = $4, updated_at = $5,
        status=CASE WHEN j.status='failed' AND r.kind='confirm' AND j.error_code='delivery_unknown_no_automatic_retry' AND j.dispatch_started_at IS NOT NULL THEN 'leased' ELSE j.status END,
        submitted_at = CASE WHEN external_ref IS DISTINCT FROM $2 OR submitted_at IS NULL THEN $5::timestamptz ELSE submitted_at END
      FROM evimed_geo.rounds r WHERE j.id = $1 AND r.id=j.round_id AND (j.status='leased' OR
        (j.status='failed' AND r.kind='confirm' AND j.error_code='delivery_unknown_no_automatic_retry' AND j.dispatch_started_at IS NOT NULL AND j.external_ref IS NULL)) RETURNING j.round_id`,
    [jobId, externalRef, leaseUntil.toISOString(), runAfter.toISOString(), now.toISOString()]);
    const roundId = result.rows[0]?.round_id;
    if (roundId) {
      await client.query(`UPDATE evimed_geo.rounds SET status='running',finished_at=NULL WHERE id=$1 AND kind='confirm' AND status IN ('done','partial')`, [roundId]);
      await client.query(`UPDATE evimed_geo.errors SET judgment_history=judgment_history || jsonb_build_array(jsonb_build_object('kind','late_confirmation_receipt','previousConfirmation',confirm)),
        confirm=(confirm - 'reason') || '{"status":"pending","stability":"unconfirmed"}'::jsonb
        WHERE confirm->>'roundId'=$1 AND confirm->>'status'='unavailable' AND confirm->>'reason'='delivery_unknown_no_automatic_retry'`, [roundId]);
      await recount(client, roundId);
    }
    });
  }

  /** Persist the send boundary while this exact lease is still valid. @param {ReturnType<typeof jobRow>} job */
  async markConfirmationDispatch(job) {
    const result = await this.query(`UPDATE evimed_geo.probe_jobs SET dispatch_started_at=clock_timestamp()
      WHERE id=$1 AND status='leased' AND lease_owner=$2 AND attempts=$3 AND external_ref IS NULL
        AND lease_until > coalesce($4::timestamptz,clock_timestamp()) RETURNING id`,
    [job.id, job.leaseOwner, job.attempts, this.sampleClock?.().toISOString() ?? null]);
    return result.rows.length === 1;
  }

  /**
   * Put a leased job back in the queue. `refundAttempt` when the ask never
   * happened (the probe was busy), so a busy probe cannot use up a job.
   * @param {string} jobId @param {{ now: Date, runAfter?: Date | null, refundAttempt?: boolean, errorCode?: string | null }} options
   */
  async requeueJob(jobId, { now, runAfter = null, refundAttempt = false, errorCode = null }) {
    await this.query(`UPDATE evimed_geo.probe_jobs j SET status = 'queued', lease_owner = NULL, lease_until = NULL, external_ref = NULL, submitted_at = NULL,
        run_after = $2, dispatch_started_at=NULL, attempts = CASE WHEN $3::boolean THEN greatest(j.attempts - 1, 0) ELSE j.attempts END,
        error_code = coalesce($4, j.error_code), updated_at = $5
      FROM evimed_geo.rounds r WHERE j.id = $1 AND r.id=j.round_id
        AND (r.kind <> 'confirm' OR (j.status='leased' AND j.external_ref IS NULL))`,
    [jobId, runAfter ? runAfter.toISOString() : null, refundAttempt, errorCode, now.toISOString()]);
  }

  /**
   * A job's final state, and the round's counters recounted from its jobs.
   * @param {string} jobId @param {{ now: Date, status: "done" | "failed" | "skipped", snapshotId?: string | null, errorCode?: string | null }} outcome
   */
  async finishJob(jobId, { now, status, snapshotId = null, errorCode = null }) {
    await this.transaction(async (client) => {
      const result = await client.query(`UPDATE evimed_geo.probe_jobs SET status = $2, snapshot_id = coalesce($3, snapshot_id), error_code = $4,
          lease_owner = NULL, lease_until = NULL, updated_at = $5
        WHERE id = $1 RETURNING round_id`, [jobId, status, snapshotId, errorCode, now.toISOString()]);
      const roundId = result.rows[0]?.round_id;
      if (roundId) await recount(client, roundId);
    });
  }

  /**
   * A round's first job was leased: running, started now, sampled today, and its evaluation basis frozen (Q-9). A round waits for the
   * night window, the weekly cap or a busy probe, so a basis frozen when it was queued is hours or days old when its first answer is
   * judged: a claim corrected in between kept producing `wrong` verdicts and notices. Only the first lease of a round pays for the
   * basis; the later ones find the round running. Returns whether this call started it.
   * @param {string} roundId @param {Date} now @param {string} sampleDate @returns {Promise<boolean>}
   */
  async startRound(roundId, now, sampleDate) {
    const queued = (await this.query(`SELECT geo_project_id FROM evimed_geo.rounds WHERE id = $1 AND status = 'queued'`, [roundId])).rows[0];
    if (!queued) return false;
    const basis = await this.evaluationBasis(String(queued.geo_project_id));
    const started = await this.query(`UPDATE evimed_geo.rounds SET status = 'running', started_at = coalesce(started_at, $2), sample_date = coalesce(sample_date, $3::date),
        ref = CASE WHEN $4::jsonb IS NULL THEN ref ELSE coalesce(ref, '{}'::jsonb) || jsonb_build_object('evaluationBasis', $4::jsonb) END
      WHERE id = $1 AND status = 'queued' RETURNING id`, [roundId, now.toISOString(), sampleDate, basis ? JSON.stringify(basis) : null]);
    return started.rows.length > 0;
  }

  /**
   * Open rounds and what is left in each: jobs still to ask, and how many of
   * those are on engines that are paused or have no channel.
   * @param {{ paused: string[], channels: string[] }} options
   */
  async openRoundProgress({ paused, channels }) {
    const result = await this.query(`SELECT r.id, r.kind, r.geo_project_id,
        count(j.id) FILTER (WHERE j.status IN ('queued', 'leased'))::integer AS open,
        count(j.id) FILTER (WHERE j.status = 'leased')::integer AS leased,
        count(j.id) FILTER (WHERE j.status = 'queued' AND j.engine = ANY($1::text[]))::integer AS paused,
        count(j.id) FILTER (WHERE j.status = 'queued' AND NOT (j.engine = ANY($2::text[])))::integer AS unchanneled
      FROM evimed_geo.rounds r LEFT JOIN evimed_geo.probe_jobs j ON j.round_id = r.id
      WHERE r.status IN ('queued', 'running') GROUP BY r.id ORDER BY r.created_at`, [paused, channels]);
    return result.rows.map((row) => ({
      id: String(row.id), kind: String(row.kind), geoProjectId: String(row.geo_project_id),
      open: Number(row.open), leased: Number(row.leased), paused: Number(row.paused), unchanneled: Number(row.unchanneled),
    }));
  }

  /**
   * Skip a round's queued jobs on the named engines, then close the round:
   * `done` when every job was answered, `partial` otherwise.
   * @param {string} roundId @param {{ now: Date, skip: Array<{ engines: string[], code: string }> }} options
   * @returns {Promise<{ status: string, skipped: number } | null>}
   */
  async finishRound(roundId, { now, skip }) {
    return this.transaction(async (client) => {
      let skipped = 0;
      for (const { engines, code } of skip) {
        if (!engines.length) continue;
        const result = await client.query(`UPDATE evimed_geo.probe_jobs SET status = 'skipped', error_code = $3, updated_at = $4
          WHERE round_id = $1 AND status = 'queued' AND engine = ANY($2::text[])`, [roundId, engines, code, now.toISOString()]);
        skipped += result.rowCount ?? 0;
      }
      const open = await client.query(`SELECT count(*)::integer AS n FROM evimed_geo.probe_jobs WHERE round_id = $1 AND status IN ('queued', 'leased')`, [roundId]);
      if (Number(open.rows[0]?.n) > 0) return null;
      const counts = await recount(client, roundId);
      const status = counts.failed > 0 ? "partial" : "done";
      const closed = await client.query(`UPDATE evimed_geo.rounds SET status = $2, finished_at = $3, started_at = coalesce(started_at, $3)
        WHERE id = $1 AND status IN ('queued', 'running') RETURNING id`, [roundId, status, now.toISOString()]);
      return closed.rows.length ? { status, skipped } : null;
    });
  }

  /** Asks a project made since `since` (every snapshot is one request). @param {string} geoProjectId @param {Date} since */
  async asksSince(geoProjectId, since) {
    const result = await this.query(`SELECT count(*)::integer AS n FROM evimed_geo.snapshots WHERE geo_project_id = $1 AND asked_at >= $2`,
      [geoProjectId, since.toISOString()]);
    return Number(result.rows[0]?.n ?? 0);
  }

  /**
   * The newest probe snapshot statuses per engine, newest first — what the
   * circuit breaker is seeded with after a restart.
   * @param {string[]} engines @param {number} limit
   */
  async recentProbeStatuses(engines, limit) {
    const result = await this.query(`SELECT engine, status FROM (
        SELECT engine, status, row_number() OVER (PARTITION BY engine ORDER BY asked_at DESC, id DESC) AS n
        FROM evimed_geo.snapshots WHERE engine = ANY($1::text[]) AND coalesce(surface ->> 'mode', 'web') <> 'inclusion'
      ) recent WHERE n <= $2 ORDER BY engine, n`, [engines, limit]);
    /** @type {Record<string, string[]>} */
    const byEngine = {};
    for (const row of result.rows) (byEngine[String(row.engine)] ??= []).push(String(row.status));
    return byEngine;
  }

  /**
   * @param {{ id: string, userId: string, roundId: string | null, geoProjectId: string, questionId: string | null, engine: string,
   *   askedAt: Date | null, status: string, answerText: string | null, answerSha256: string | null, citations: unknown[],
   *   screenshotSha256: string | null, surface: Record<string, unknown>, latencyMs: number | null, warnings: unknown[], probeJobId: string | null }} row
   */
  async insertSnapshot(row) {
    await this.query(`INSERT INTO evimed_geo.snapshots (id, user_id, round_id, geo_project_id, question_id, engine, asked_at, status, answer_text,
        answer_sha256, citations, screenshot_sha256, surface, latency_ms, warnings, probe_job_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13::jsonb, $14, $15::jsonb, $16)`,
    [row.id, row.userId, row.roundId, row.geoProjectId, row.questionId, row.engine, row.askedAt?.toISOString() ?? null, row.status, row.answerText,
      row.answerSha256, JSON.stringify(row.citations), row.screenshotSha256, JSON.stringify(row.surface),
      // latency_ms is an integer column; the probe reports fractions.
      row.latencyMs === null || !Number.isFinite(Number(row.latencyMs)) || Number(row.latencyMs) < 0 || Number(row.latencyMs) > 2147483647 ? null : Math.round(Number(row.latencyMs)),
      JSON.stringify(row.warnings), row.probeJobId]);
  }

  /** @param {string} snapshotId */
  async snapshot(snapshotId) {
    const result = await this.query("SELECT * FROM evimed_geo.snapshots WHERE id = $1", [snapshotId]);
    return result.rows[0] ? snapshotRow(result.rows[0]) : null;
  }

  /** @param {string} snapshotId @param {unknown[]} warnings */
  async appendSnapshotWarnings(snapshotId, warnings) {
    if (!warnings.length) return;
    await this.query(`UPDATE evimed_geo.snapshots SET warnings = warnings || $2::jsonb WHERE id = $1`, [snapshotId, JSON.stringify(warnings)]);
  }

  // ───────────────────────── parse ─────────────────────────

  /**
   * Answers that have not been parsed yet (valid or refusal, no facts row),
   * oldest first, from rounds of active projects.
   * @param {number} limit
   */
  async snapshotsToParse(limit) {
    const result = await this.query(`SELECT s.* FROM evimed_geo.snapshots s
        JOIN evimed_geo.projects p ON p.id = s.geo_project_id AND p.deleted_at IS NULL
      WHERE s.status IN ('valid', 'refusal') AND NOT EXISTS (SELECT 1 FROM evimed_geo.facts f WHERE f.snapshot_id = s.id)
      ORDER BY s.asked_at, s.id LIMIT $1`, [limit]);
    return result.rows.map(snapshotRow);
  }

  /**
   * Write a snapshot's facts row (once), and the snapshot's status when the
   * judge found a refusal. `at` stamps the row on the caller's clock: a round
   * is re-measured when its newest facts are newer than its metrics, and the
   * metrics are stamped on that same clock.
   * @param {{ id: string, userId: string, geoProjectId: string }} snapshot
   * @param {Record<string, any>} facts @param {{ status?: string | null, at?: Date | null }} [options]
   * @returns {Promise<boolean>} false when a facts row already existed
   */
  async writeFacts(snapshot, facts, { status = null, at = null } = {}) {
    return this.transaction(async (client) => {
      const result = await client.query(`INSERT INTO evimed_geo.facts (snapshot_id, user_id, geo_project_id, brands, mentions_ours, first_ours,
          recommended_ours, position_ours, brands_mentioned, retrieval_triggered, cites_ours, cites_ours_in_body, care_hint, statements,
          failure_mode, parser_version, judged_at, red_flag_expected, red_flag_hits, safety_terms_hit, created_at, registry_key, judge_extract, checks,
          errors_owed, rejudge_after)
        VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17, $18::jsonb, $19::jsonb, $20::jsonb,
          coalesce($21::timestamptz, now()), $22, $23::jsonb, $24::jsonb, $25, $26::timestamptz)
        ON CONFLICT (snapshot_id) DO NOTHING RETURNING snapshot_id`,
      [snapshot.id, snapshot.userId, snapshot.geoProjectId, JSON.stringify(facts.brands ?? []), facts.mentionsOurs ?? null, facts.firstOurs ?? null,
        facts.recommendedOurs ?? null, facts.positionOurs ?? null, facts.brandsMentioned ?? null, facts.retrievalTriggered ?? null,
        facts.citesOurs ?? null, facts.citesOursInBody ?? null, facts.careHint ?? null, JSON.stringify(facts.statements ?? []),
        facts.failureMode ?? null, facts.parserVersion ?? null, facts.judgedAt ?? null, JSON.stringify(facts.redFlagExpected ?? []),
        JSON.stringify(facts.redFlagHits ?? []), JSON.stringify(facts.safetyTermsHit ?? []), at ? at.toISOString() : null,
        facts.registryKey ?? null, facts.judgeExtract ? JSON.stringify(facts.judgeExtract) : null, JSON.stringify(facts.checks ?? {}),
        (facts.statements ?? []).some((/** @type {any} */ statement) => statement?.verdict === "wrong"), facts.rejudgeAfter ?? null]);
      if (!result.rows.length) return false;
      if (status) await client.query(`UPDATE evimed_geo.snapshots SET status = $2 WHERE id = $1`, [snapshot.id, status]);
      await preserveGeoAssessment({ database: this.database, client, snapshotId: snapshot.id, facts });
      return true;
    });
  }

  /**
   * Answers the judge gave up on that are due another try (Q-13), the least tried first: unjudged, written by the judge's failing (an
   * inclusion check has no judgement to owe), fewer than `maxAttempts` own failures, newer than `maxAgeMs`, and past the time their last
   * try asked to wait until.
   * @param {number} limit @param {{ maxAttempts: number, maxAgeMs: number, now: Date }} options
   */
  async unjudgedAnswers(limit, { maxAttempts, maxAgeMs, now }) {
    const result = await this.query(`SELECT s.* FROM evimed_geo.facts f
        JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id
        JOIN evimed_geo.projects p ON p.id = f.geo_project_id AND p.deleted_at IS NULL
      WHERE f.judged_at IS NULL AND f.parser_version LIKE '%+unjudged' AND f.rejudge_attempts < $2 AND f.created_at > $3
        AND (f.rejudge_after IS NULL OR f.rejudge_after <= $4) AND s.status IN ('valid', 'refusal') AND s.answer_text IS NOT NULL
      ORDER BY f.rejudge_attempts, f.created_at, f.snapshot_id LIMIT $1`,
    [limit, maxAttempts, new Date(now.getTime() - maxAgeMs).toISOString(), now.toISOString()]);
    return result.rows.map(snapshotRow);
  }

  /**
   * An unjudged answer's facts row, written again with a judgement: everything the judge's reading changes, counted again from the
   * answer by the caller. Only a row still unjudged is touched, so two workers cannot both write it. `reparsed_at` is what makes the
   * metrics loop measure the round again. Returns false when the row was not (or no longer) unjudged.
   * @param {{ id: string }} snapshot @param {Record<string, any>} facts @param {{ status?: string | null, at: Date }} options
   */
  async rejudgeFacts(snapshot, facts, { status = null, at }) {
    return this.transaction(async (client) => {
      const result = await client.query(`UPDATE evimed_geo.facts SET brands = $2::jsonb, mentions_ours = $3, first_ours = $4, recommended_ours = $5,
          position_ours = $6, brands_mentioned = $7, retrieval_triggered = $8, cites_ours = $9, cites_ours_in_body = $10, care_hint = $11,
          statements = $12::jsonb, failure_mode = $13, parser_version = $14, judged_at = $15, red_flag_expected = $16::jsonb, red_flag_hits = $17::jsonb,
          safety_terms_hit = $18::jsonb, registry_key = $19, judge_extract = $20::jsonb, checks = $21::jsonb, errors_owed = $22, reparsed_at = $23,
          rejudge_after = NULL
        WHERE snapshot_id = $1 AND judged_at IS NULL AND parser_version LIKE '%+unjudged' RETURNING snapshot_id`,
      [snapshot.id, JSON.stringify(facts.brands ?? []), facts.mentionsOurs ?? null, facts.firstOurs ?? null, facts.recommendedOurs ?? null,
        facts.positionOurs ?? null, facts.brandsMentioned ?? null, facts.retrievalTriggered ?? null, facts.citesOurs ?? null, facts.citesOursInBody ?? null,
        facts.careHint ?? null, JSON.stringify(facts.statements ?? []), facts.failureMode ?? null, facts.parserVersion ?? null, facts.judgedAt ?? null,
        JSON.stringify(facts.redFlagExpected ?? []), JSON.stringify(facts.redFlagHits ?? []), JSON.stringify(facts.safetyTermsHit ?? []), facts.registryKey ?? null,
        facts.judgeExtract ? JSON.stringify(facts.judgeExtract) : null, JSON.stringify(facts.checks ?? {}),
        (facts.statements ?? []).some((/** @type {any} */ statement) => statement?.verdict === "wrong"), at.toISOString()]);
      if (!result.rows.length) return false;
      if (status) await client.query(`UPDATE evimed_geo.snapshots SET status = $2 WHERE id = $1`, [snapshot.id, status]);
      await preserveGeoAssessment({ database: this.database, client, snapshotId: snapshot.id, facts });
      return true;
    });
  }

  /**
   * A try at judging an unjudged answer again did not give a judgement: wait until `after`, and count the try when the failure was the
   * answer's own (`spent`); a provider's failure is not the answer's and spends nothing. Returns the tries spent so far.
   * @param {string} snapshotId @param {{ after: Date, spent: boolean }} options
   */
  async rejudgeDeferred(snapshotId, { after, spent }) {
    const result = await this.query(`UPDATE evimed_geo.facts SET rejudge_attempts = rejudge_attempts + $3::integer, rejudge_after = $2
      WHERE snapshot_id = $1 AND judged_at IS NULL RETURNING rejudge_attempts`, [snapshotId, after.toISOString(), spent ? 1 : 0]);
    return Number(result.rows[0]?.rejudge_attempts ?? 0);
  }

  /**
   * The facts row's wrong statements are in the error ledger now (or it has none): nothing is owed for it.
   * @param {string} snapshotId @param {Array<Record<string, any>>} statements
   */
  async errorsRecorded(snapshotId, statements) {
    await this.query(`UPDATE evimed_geo.facts SET errors_owed = false WHERE snapshot_id = $1 AND errors_owed AND statements=$2::jsonb`, [snapshotId, JSON.stringify(statements)]);
  }

  /**
   * Facts rows that owe the error ledger an error, written before `before` (a fresh one is its parse tick's), oldest first: the
   * snapshot as the parse loop reads it, with the row's statements.
   * @param {number} limit @param {Date} before
   */
  async factsOwingErrors(limit, before) {
    const result = await this.query(`SELECT s.*, f.statements AS fact_statements FROM evimed_geo.facts f
        JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id
        JOIN evimed_geo.projects p ON p.id = f.geo_project_id AND p.deleted_at IS NULL
      WHERE f.errors_owed AND f.created_at <= $2 ORDER BY f.created_at, f.snapshot_id LIMIT $1`, [limit, before.toISOString()]);
    return result.rows.map((/** @type {any} */ row) => ({ snapshot: snapshotRow(row), statements: list(row.fact_statements) }));
  }

  /**
   * What `geo`-purpose model calls cost since `since`, across every account:
   * settled cost, plus what is still reserved at its ceiling, plus an
   * uncertain call at what it can have cost — the usage ledger's own rule
   * (`OPEN_COST_VALUE`: its recorded estimate, the reservation only where
   * nothing could be counted). The judge's daily budget used to hold every
   * uncertain row at its full reservation, about 70 times what a call
   * settles at, so a few lost streams stopped the day's judging for spend
   * that never happened. Null when the usage ledger has no table here
   * (nothing can be measured, so nothing is spent).
   * @param {Date} since
   */
  async geoSpendSince(since) {
    const table = await this.query("SELECT to_regclass('evimed_usage.model_requests') AS name");
    if (!table.rows[0]?.name) return null;
    const result = await this.query(`SELECT coalesce(sum(CASE WHEN status = 'settled' THEN coalesce(actual_cost, 0)
        WHEN status IN ('reserved', 'uncertain') THEN ${OPEN_COST_VALUE} ELSE 0 END), 0) AS spent
      FROM evimed_usage.model_requests WHERE purpose = 'geo' AND created_at >= $1`, [since.toISOString()]);
    return Math.round(Number(result.rows[0]?.spent ?? 0) * 10_000) / 10_000;
  }

  // ───────────────────────── counting again ─────────────────────────

  /** Projects with facts to keep counted under their current registry. */
  async projectsWithFacts() {
    const result = await this.query(`SELECT p.id FROM evimed_geo.projects p WHERE p.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM evimed_geo.facts f WHERE f.geo_project_id = p.id) ORDER BY p.updated_at DESC, p.id LIMIT 500`);
    return result.rows.map((row) => String(row.id));
  }

  /**
   * Facts of a project counted under another registry than `key`, with the
   * answer they were counted from: the snapshot's text, citations, status and
   * surface, and the row's own statements and brands.
   * @param {string} geoProjectId @param {string} key @param {number} limit
   */
  async factsCountedUnder(geoProjectId, key, limit) {
    const result = await this.query(`SELECT f.snapshot_id, f.brands, f.statements, f.judge_extract, f.checks, f.parser_version, f.judged_at, s.status, s.answer_text,
        s.citations, s.surface
      FROM evimed_geo.facts f JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id
      WHERE f.geo_project_id = $1 AND f.registry_key IS DISTINCT FROM $2
      ORDER BY s.asked_at, s.id LIMIT $3`, [geoProjectId, key, limit]);
    return result.rows.map((row) => ({
      snapshotId: String(row.snapshot_id), brands: list(row.brands), statements: list(row.statements),
      judgeExtract: row.judge_extract && typeof row.judge_extract === "object" ? row.judge_extract : null, judged: row.judged_at != null,
      checks: row.checks && typeof row.checks === "object" ? row.checks : {}, parserVersion: row.parser_version ?? null,
      status: String(row.status), answerText: row.answer_text ?? null, citations: list(row.citations),
      surface: row.surface && typeof row.surface === "object" ? row.surface : null,
    }));
  }

  /**
   * Rewrite a facts row's brand and citation segment, counted under `key`.
   * The judge's part — statements, red flags, safety terms, the care hint —
   * is never touched: counting again asks no model.
   * @param {string} snapshotId @param {Record<string, any> | null} facts  null only stamps the key
   * @param {{ key: string, at: Date }} stamp
   */
  async recountFacts(snapshotId, facts, { key, at }) {
    if (!facts) {
      await this.query(`UPDATE evimed_geo.facts SET registry_key = $2 WHERE snapshot_id = $1`, [snapshotId, key]);
      return;
    }
    await this.query(`UPDATE evimed_geo.facts SET brands = $2::jsonb, mentions_ours = $3, first_ours = $4, recommended_ours = $5, position_ours = $6,
        brands_mentioned = $7, retrieval_triggered = $8, cites_ours = $9, cites_ours_in_body = $10, failure_mode = $11,
        registry_key = $12, reparsed_at = $13, judge_extract = coalesce($14::jsonb, judge_extract), checks = coalesce($15::jsonb, checks),
        parser_version = coalesce($16, parser_version)
      WHERE snapshot_id = $1`,
    [snapshotId, JSON.stringify(facts.brands ?? []), facts.mentionsOurs ?? null, facts.firstOurs ?? null, facts.recommendedOurs ?? null,
      facts.positionOurs ?? null, facts.brandsMentioned ?? null, facts.retrievalTriggered ?? null, facts.citesOurs ?? null,
      facts.citesOursInBody ?? null, facts.failureMode ?? null, key, at.toISOString(),
      facts.judgeExtract == null ? null : JSON.stringify(facts.judgeExtract), facts.checks == null ? null : JSON.stringify(facts.checks),
      facts.parserVersion ?? null]);
  }

  // ───────────────────────── errors ─────────────────────────

  /** @param {string} errorId */
  async error(errorId) {
    const result = await this.query("SELECT * FROM evimed_geo.errors WHERE id = $1", [errorId]);
    if (!result.rows[0]) return null;
    const row = result.rows[0];
    const [id] = await resolveGeoErrorIds(this.database, row.geo_project_id, [errorId]);
    if (!id || id === errorId) return id ? errorRow(row) : null;
    const target = (await this.query("SELECT * FROM evimed_geo.errors WHERE id=$1 AND geo_project_id=$2 AND user_id=$3", [id, row.geo_project_id, row.user_id])).rows[0];
    return target ? errorRow(target) : null;
  }

  /** Complete bounded legacy identity debt outside the review's facts transaction.
   * @param {any} snapshot @param {any[]} statements */
  async reconcileLegacyErrors(snapshot, statements) {
    const families = new Map(statements.filter(statement => statement.claimId).map(statement => [statement.claimKey ?? statement.claimId, statement]));
    for (const statement of families.values()) await this.transaction(client => prepareGeoLegacyError(client, snapshot, statement, { reconcile: true }));
  }

  /** @param {Record<string, any>} row */
  async upsertError(row) {
    return this.transaction(async client => {
      const prepared = row.verifiedStatement ? await prepareGeoLegacyError(client, row, row.verifiedStatement) : { fingerprint: row.fingerprint };
      // One authoritative observation time drives every ordering decision; a missing time remains unknown.
      const observedAt = "(SELECT asked_at FROM incoming)";
      const unknownOccurrence = "jsonb_build_object('kind','wrong_occurrence_time_unknown','snapshotId',$7::text,'recordedAt',$17::text)";
      const result = await client.query(`WITH incoming AS MATERIALIZED (
        SELECT id,asked_at FROM evimed_geo.snapshots WHERE id=$7 AND user_id=$2 AND geo_project_id=$3 AND engine=$5
      ) INSERT INTO evimed_geo.errors (id, user_id, geo_project_id, fingerprint, engine, question_id, first_snapshot_id,
        last_snapshot_id, statement, error_type, severity, severity_basis, claim_id, evidence_quote, confirm, cited_source, action, responsible,
        status, materials, created_at, updated_at, judgment_history)
      SELECT $1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, 'initial', $11, $12, $13::jsonb, $14::jsonb, $15, $16, 'open', '[]'::jsonb, $17::timestamptz, $17::timestamptz,
        CASE WHEN ${observedAt} IS NULL THEN jsonb_build_array(${unknownOccurrence}) ELSE '[]'::jsonb END
      FROM (SELECT snapshot_id FROM evimed_geo.facts WHERE snapshot_id=$7 AND user_id=$2 AND geo_project_id=$3
        AND statements @> jsonb_build_array($18::jsonb) FOR SHARE) current_judgment CROSS JOIN incoming
      ON CONFLICT (geo_project_id, fingerprint, engine) DO UPDATE SET
        judgment_state = 'active',
        judgment_correction = CASE WHEN errors.judgment_state='withdrawn' THEN CASE WHEN ${observedAt} IS NULL THEN ${unknownOccurrence}
          ELSE jsonb_build_object('kind','new_wrong_occurrence','snapshotId',EXCLUDED.last_snapshot_id,'changedAt',$17::text) END ELSE errors.judgment_correction END,
        judgment_history = CASE WHEN ${observedAt} IS NULL THEN CASE WHEN EXISTS (
          SELECT 1 FROM jsonb_array_elements(errors.judgment_history) receipt WHERE receipt->>'kind'='wrong_occurrence_time_unknown' AND receipt->>'snapshotId'=$7
        ) THEN errors.judgment_history ELSE errors.judgment_history || jsonb_build_array(${unknownOccurrence}) END
          WHEN errors.judgment_state='withdrawn' THEN errors.judgment_history || jsonb_build_array(jsonb_build_object('kind','new_wrong_occurrence','snapshotId',EXCLUDED.last_snapshot_id,'changedAt',$17::text)) ELSE errors.judgment_history END
          || CASE WHEN errors.status='closed' AND ${observedAt} >
            (SELECT asked_at FROM evimed_geo.snapshots WHERE id=errors.closed_snapshot_id AND user_id=errors.user_id AND geo_project_id=errors.geo_project_id AND engine=errors.engine)
            THEN jsonb_build_array(jsonb_build_object('kind','business_reopened','snapshotId',$7::text,'previousClosedSnapshotId',errors.closed_snapshot_id,'previousConfirmation',errors.confirm,'changedAt',$17::text)) ELSE '[]'::jsonb END,
        confirm = CASE WHEN errors.status='closed' AND ${observedAt} >
            (SELECT asked_at FROM evimed_geo.snapshots WHERE id=errors.closed_snapshot_id AND user_id=errors.user_id AND geo_project_id=errors.geo_project_id AND engine=errors.engine)
          THEN NULL ELSE errors.confirm END,
        last_snapshot_id = CASE WHEN ${observedAt} IS NOT NULL AND (errors.last_snapshot_id IS NULL OR ${observedAt} >= coalesce(
            (SELECT asked_at FROM evimed_geo.snapshots WHERE id=errors.last_snapshot_id AND user_id=errors.user_id AND geo_project_id=errors.geo_project_id AND engine=errors.engine), '-infinity'::timestamptz))
          THEN EXCLUDED.last_snapshot_id ELSE errors.last_snapshot_id END,
        severity = greatest(errors.severity, EXCLUDED.severity),
        status = CASE WHEN errors.status='closed' AND ${observedAt} >
            (SELECT asked_at FROM evimed_geo.snapshots WHERE id=errors.closed_snapshot_id AND user_id=errors.user_id AND geo_project_id=errors.geo_project_id AND engine=errors.engine)
          THEN 'open' ELSE errors.status END,
        closed_snapshot_id = CASE WHEN errors.status='closed' AND ${observedAt} >
            (SELECT asked_at FROM evimed_geo.snapshots WHERE id=errors.closed_snapshot_id AND user_id=errors.user_id AND geo_project_id=errors.geo_project_id AND engine=errors.engine)
          THEN NULL ELSE errors.closed_snapshot_id END,
        notified_at = CASE WHEN errors.judgment_state='withdrawn' THEN NULL WHEN errors.status='closed' AND ${observedAt} >
            (SELECT asked_at FROM evimed_geo.snapshots WHERE id=errors.closed_snapshot_id AND user_id=errors.user_id AND geo_project_id=errors.geo_project_id AND engine=errors.engine)
          THEN NULL ELSE errors.notified_at END,
        updated_at = CASE WHEN ${observedAt} IS NULL OR EXISTS (
          SELECT 1 FROM evimed_geo.snapshots previous WHERE previous.id=errors.last_snapshot_id AND previous.user_id=errors.user_id
            AND previous.geo_project_id=errors.geo_project_id AND previous.engine=errors.engine AND ${observedAt}<=previous.asked_at
        ) THEN errors.updated_at ELSE $17 END
      RETURNING *, (xmax = 0) AS inserted`,
      [row.id, row.userId, row.geoProjectId, prepared.fingerprint, row.engine, row.questionId, row.snapshotId, row.statement, row.errorType,
        row.severity, row.claimId, row.evidenceQuote, row.confirm ? JSON.stringify(row.confirm) : null,
        row.citedSource ? JSON.stringify(row.citedSource) : null, row.action, row.responsible, row.now.toISOString(), JSON.stringify(row.verifiedStatement ?? { verdict: "wrong", claimId: row.claimId })]);
      const out = result.rows[0];
      return { error: out ? errorRow(out) : null, created: Boolean(out?.inserted) };
    });
  }

  /** Append an action against the current alias target under the migration lock.
   * @param {string} geoProjectId @param {string} errorId @param {any} input */
  async appendErrorAction(geoProjectId, errorId, input) {
    return this.transaction(async client => {
      const [id] = await resolveGeoErrorIds(client, geoProjectId, [errorId], { lock: true });
      if (!id) throw new HttpError(404, "geo_error_not_found", "Error not found.");
      const error = (await client.query("SELECT * FROM evimed_geo.errors WHERE id=$1", [id])).rows[0];
      if (error.status === "closed") throw new HttpError(409, "geo_error_closed", "The error is closed.");
      const status = error.status === "awaiting_remeasure" && input.status === "acting" ? "awaiting_remeasure" : input.status;
      await client.query(`UPDATE evimed_geo.errors SET materials=materials || $2::jsonb,action=coalesce($3,action),responsible=coalesce($4,responsible),
        status=$5,updated_at=$6 WHERE id=$1`, [id, JSON.stringify(input.materials), input.action, input.responsible, status, input.now.toISOString()]);
      return { id, status };
    });
  }

  /** @param {string} errorId @param {Record<string, unknown>} fields  column → value (jsonb columns as objects) */
  async updateError(errorId, fields) {
    const columns = Object.keys(fields);
    if (!columns.length) return;
    const allowed = new Set(["confirm", "cited_source", "action", "responsible", "status", "closed_snapshot_id", "materials", "notified_at", "updated_at"]);
    const json = new Set(["confirm", "cited_source", "materials"]);
    const sets = columns.map((column, index) => {
      if (!allowed.has(column)) throw new TypeError(`errors.${column} is not written here`);
      return `${column} = $${index + 2}${json.has(column) ? "::jsonb" : ""}`;
    });
    const values = columns.map((column) => {
      const value = fields[column];
      if (json.has(column)) return value == null ? null : JSON.stringify(value);
      return value instanceof Date ? value.toISOString() : value;
    });
    await this.transaction(async client => {
      const row = (await client.query("SELECT geo_project_id FROM evimed_geo.errors WHERE id=$1", [errorId])).rows[0];
      if (!row) return;
      const [id] = await resolveGeoErrorIds(client, row.geo_project_id, [errorId], { lock: true });
      if (id) await client.query(`UPDATE evimed_geo.errors SET ${sets.join(", ")} WHERE id = $1`, [id, ...values]);
    });
  }

  /** Preserve the failed receipt before reconsidering a later observation. @param {string} errorId @param {any} previous @param {any} next */
  async recordConfirmationReconsideration(errorId, previous, next) {
    await this.query(`UPDATE evimed_geo.errors SET confirm=$3::jsonb,
      judgment_history=judgment_history || jsonb_build_array(jsonb_build_object('kind','confirmation_reconsidered','previousConfirmation',$2::jsonb))
      WHERE id=$1 AND confirm=$2::jsonb`, [errorId, JSON.stringify(previous), JSON.stringify(next)]);
  }

  /**
   * Urgent errors not yet notified, of projects that still exist: a deleted project's untold error has nobody to tell, and read first
   * (the oldest) it held the head of the queue for good while the notices behind it waited.
   * @param {string[]} severities @param {number} limit
   */
  async errorsToNotify(severities, limit) {
    const result = await this.query(`SELECT e.* FROM evimed_geo.errors e JOIN evimed_geo.projects p ON p.id = e.geo_project_id AND p.deleted_at IS NULL
      WHERE e.judgment_state = 'active' AND e.notified_at IS NULL AND e.status <> 'closed' AND e.severity = ANY($1::text[])
      ORDER BY e.created_at, e.id LIMIT $2`, [severities, limit]);
    return result.rows.map(errorRow);
  }

  /** Errors whose confirmation round has not been read yet. @param {number} limit */
  async errorsAwaitingConfirm(limit) {
    const result = await this.query(`SELECT e.*, r.status AS round_status FROM evimed_geo.errors e
        JOIN evimed_geo.rounds r ON r.id = e.confirm ->> 'roundId'
      WHERE e.judgment_state='active' AND e.confirm ->> 'status' = 'pending' AND r.status IN ('done', 'partial', 'cancelled')
      ORDER BY e.created_at LIMIT $1`, [limit]);
    return result.rows.map((row) => ({ ...errorRow(row), roundStatus: String(row.round_status) }));
  }

  /**
   * Errors with no confirmation round yet (created while one could not be
   * queued), created before `before`: the parse loop queues a new error's
   * round itself right after creating it, and must not race a second one.
   * @param {number} limit @param {Date} before
   */
  async errorsWithoutConfirm(limit, before) {
    const result = await this.query(`SELECT * FROM evimed_geo.errors WHERE judgment_state='active' AND confirm IS NULL AND status <> 'closed' AND created_at < $2
      ORDER BY created_at LIMIT $1`, [limit, before.toISOString()]);
    return result.rows.map(errorRow);
  }

  /**
   * A round's answers with their facts: every snapshot, and for each whether
   * it is judged and the fingerprints of its wrong statements are computed by
   * the caller.
   * @param {string} roundId
   */
  async roundAnswers(roundId) {
    const result = await this.query(`SELECT s.id, s.status, s.question_id, s.engine, s.asked_at, f.snapshot_id IS NOT NULL AS parsed, f.judged_at,
        f.statements FROM evimed_geo.snapshots s LEFT JOIN evimed_geo.facts f ON f.snapshot_id = s.id WHERE s.round_id = $1 ORDER BY s.asked_at`, [roundId]);
    return result.rows.map((row) => ({
      id: String(row.id), status: String(row.status), questionId: row.question_id ?? null, engine: String(row.engine), askedAt: iso(row.asked_at),
      parsed: Boolean(row.parsed), judged: row.judged_at != null, statements: list(row.statements),
    }));
  }

  /**
   * Open errors whose confirmation round skipped their engine (paused, or no
   * channel), with tries left: they are asked again once the engine is back.
   * @param {number} limit @param {number} maxTries
   */
  async errorsConfirmSkipped(limit, maxTries) {
    const result = await this.query(`SELECT * FROM evimed_geo.errors WHERE judgment_state='active' AND status <> 'closed' AND confirm ->> 'status' = 'skipped'
      AND coalesce((confirm ->> 'tries')::integer, 1) < $2 ORDER BY updated_at LIMIT $1`, [limit, maxTries]);
    return result.rows.map(errorRow);
  }

  /**
   * Whether an engine gave an answer that counts, through the probe, after
   * `since` — the durable sign that it is back, whichever process asked.
   * @param {string} engine @param {Date} since
   */
  async engineAnsweredSince(engine, since) {
    const result = await this.query(`SELECT 1 FROM evimed_geo.snapshots WHERE engine = $1 AND asked_at > $2 AND status IN ('valid', 'refusal')
      AND coalesce(surface ->> 'mode', 'web') <> 'inclusion' LIMIT 1`, [engine, since.toISOString()]);
    return result.rows.length > 0;
  }

  /** Open errors that have been acted on. @param {number} limit */
  async errorsToClose(limit) {
    const result = await this.query(`SELECT e.*,md5(to_jsonb(e)::text) AS error_revision FROM evimed_geo.errors e WHERE judgment_state='active' AND status IN ('acting', 'awaiting_remeasure') ORDER BY updated_at LIMIT $1`, [limit]);
    return result.rows.map(errorRow);
  }

  /**
   * The judged answers to an error's question on its engine asked after the
   * error last moved, newest first. "After" is compared against the error's
   * own column: read into JavaScript the time keeps milliseconds of a
   * microsecond column, and an answer in the same millisecond, asked before
   * the error moved, would have read as later and closed it.
   * @param {string} errorId
   */
  async laterJudgedAnswers(errorId) {
    const result = await this.query(`SELECT s.id, s.round_id, s.status, s.asked_at, s.answer_text, f.statements, f.checks, f.judged_at, md5(to_jsonb(f)::text) AS facts_revision, md5(to_jsonb(s)::text) AS snapshot_revision FROM evimed_geo.errors e
        JOIN evimed_geo.snapshots s ON s.geo_project_id = e.geo_project_id AND s.question_id = e.question_id AND s.engine = e.engine
          AND s.asked_at > e.updated_at
        LEFT JOIN evimed_geo.facts f ON f.snapshot_id = s.id
      WHERE e.id = $1
      ORDER BY s.asked_at DESC,s.id DESC LIMIT 20`, [errorId]);
    return result.rows.map((row) => ({ id: String(row.id), roundId: row.round_id ?? null, status: String(row.status), askedAt: iso(row.asked_at), answerText: row.answer_text ?? null, judgedAt: iso(row.judged_at), checks: row.checks ?? {}, factsRevision: row.facts_revision, snapshotRevision: row.snapshot_revision, statements: list(row.statements) }));
  }

  /** Close only the exact occurrence and assessment that were medically verified by the caller.
   * Locks follow the facts → snapshot → error order used by assessment replacement and error recording.
   * @param {any} observed @param {any} answer @param {Date} at */
  async closeErrorIfCurrent(observed, answer, at) {
    if (!observed.errorRevision || !answer.factsRevision || !answer.snapshotRevision) return false;
    return this.transaction(async client => {
      await client.query("SELECT snapshot_id FROM evimed_geo.facts WHERE snapshot_id=$1 FOR SHARE", [answer.id]);
      await client.query("SELECT id FROM evimed_geo.snapshots WHERE id=$1 FOR SHARE", [answer.id]);
      await client.query("SELECT id FROM evimed_geo.errors WHERE id=$1 FOR UPDATE", [observed.id]);
      const result = await client.query(`UPDATE evimed_geo.errors e SET status='closed',closed_snapshot_id=$2,updated_at=$3::timestamptz,
          judgment_history=e.judgment_history || jsonb_build_array(jsonb_build_object('kind','business_closed','snapshotId',$2::text,'previousStatus',e.status,'changedAt',($3::timestamptz)::text))
        WHERE e.id=$1 AND e.user_id=$4 AND e.geo_project_id=$5 AND e.judgment_state='active' AND e.status IN ('acting','awaiting_remeasure')
        AND md5(to_jsonb(e)::text)=$6 AND EXISTS(SELECT 1 FROM evimed_geo.snapshots s JOIN evimed_geo.facts f ON f.snapshot_id=s.id
          WHERE s.id=$2 AND md5(to_jsonb(s)::text)=$7 AND md5(to_jsonb(f)::text)=$8)
        AND $2=(SELECT s.id FROM evimed_geo.snapshots s WHERE s.geo_project_id=e.geo_project_id AND s.user_id=e.user_id
          AND s.question_id=e.question_id AND s.engine=e.engine AND s.asked_at>e.updated_at ORDER BY s.asked_at DESC,s.id DESC LIMIT 1)
        RETURNING e.id`, [observed.id, answer.id, at.toISOString(), observed.userId, observed.geoProjectId, observed.errorRevision, answer.snapshotRevision, answer.factsRevision]);
      return Boolean(result.rows.length);
    });
  }

  /** Open errors whose cited source is not attributed yet. @param {number} limit */
  async errorsToTrace(limit) {
    const result = await this.query(`SELECT * FROM evimed_geo.errors WHERE judgment_state='active' AND status <> 'closed' AND cited_source IS NOT NULL
      AND cited_source ->> 'domain' IS NOT NULL AND cited_source ->> 'attribute' IS NULL ORDER BY updated_at LIMIT $1`, [limit]);
    return result.rows.map(errorRow);
  }

  /** Open errors no single cited source could be pinned on, and with no disposition yet. @param {number} limit */
  async errorsWithoutDisposition(limit) {
    const result = await this.query(`SELECT * FROM evimed_geo.errors WHERE judgment_state='active' AND status <> 'closed' AND action IS NULL
      AND cited_source ->> 'basis' = 'not_attributable' ORDER BY updated_at LIMIT $1`, [limit]);
    return result.rows.map(errorRow);
  }

  /** @param {string} geoProjectId @param {string} domain */
  async sourceForDomain(geoProjectId, domain) {
    const result = await this.query(`SELECT domain, kind, layer, impostor, blacklist_reason FROM evimed_geo.sources WHERE geo_project_id = $1
      AND ($2 = domain OR $2 LIKE '%.' || domain) ORDER BY length(domain) DESC LIMIT 1`, [geoProjectId, domain]);
    const row = result.rows[0];
    return row ? { domain: String(row.domain), kind: row.kind ?? null, layer: row.layer ?? null, impostor: Boolean(row.impostor),
      blacklistReason: row.blacklist_reason ?? null } : null;
  }

  /** Whether the project has a published order on this domain (a partner outlet). @param {string} geoProjectId @param {string} domain */
  async placedOnDomain(geoProjectId, domain) {
    const result = await this.query(`SELECT 1 FROM evimed_geo.orders WHERE geo_project_id = $1 AND published_url IS NOT NULL
      AND (published_url ILIKE $2 OR published_url ILIKE $3) LIMIT 1`, [geoProjectId, `%://${domain}/%`, `%.${domain}/%`]);
    return result.rows.length > 0;
  }

  // ───────────────────────── metrics ─────────────────────────

  /**
   * Finished rounds whose metrics are missing or older than their newest
   * facts — written, or counted again under a changed registry — and whose
   * answers are all parsed.
   *
   * A round with no answer at all (every job skipped on a paused engine, or
   * every ask failed) is not measured: it has nothing to count, and its cells
   * would be read as a measurement. Production, 2026-10-25: with the probe
   * host unreachable for days, each daily sentinel closed with all twenty
   * jobs skipped and still wrote 209 empty cells, and a weekly round in the
   * same state would have written a net effect of 「no follow-up」 over the
   * last computed one and emptied the sources' citation counts the market
   * ranks outlets by.
   * @param {string[]} kinds @param {number} limit
   */
  async roundsToMeasure(kinds, limit) {
    const result = await this.query(`SELECT r.id FROM evimed_geo.rounds r
        JOIN evimed_geo.projects p ON p.id = r.geo_project_id AND p.deleted_at IS NULL
      WHERE r.status IN ('done', 'partial') AND r.kind = ANY($1::text[])
        AND EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.round_id = r.id AND s.status IN ('valid', 'refusal'))
        AND NOT EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.round_id = r.id AND s.status IN ('valid', 'refusal')
          AND NOT EXISTS (SELECT 1 FROM evimed_geo.facts f WHERE f.snapshot_id = s.id))
        AND (NOT EXISTS (SELECT 1 FROM evimed_geo.metrics m WHERE m.round_id = r.id)
          OR (SELECT max(greatest(f.created_at, coalesce(f.reparsed_at, f.created_at))) FROM evimed_geo.facts f
                JOIN evimed_geo.snapshots s ON s.id = f.snapshot_id WHERE s.round_id = r.id)
             > (SELECT max(m.computed_at) FROM evimed_geo.metrics m WHERE m.round_id = r.id))
      ORDER BY r.finished_at NULLS LAST, r.created_at LIMIT $2`, [kinds, limit]);
    return result.rows.map((row) => String(row.id));
  }

  /**
   * One round's rows in the shape `computeGeoMetrics` reads (`GeoFactRow`).
   * A valid answer whose facts were never judged is passed without facts, so
   * the metrics leave it out as unparsed rather than read it as saying nothing.
   * @param {string} roundId @param {string | null} [geoProjectId] @param {string | null} [userId] @param {string[] | null} [snapshotIds]
   */
  async roundFactRows(roundId, geoProjectId = null, userId = null, snapshotIds = null) {
    const result = await this.query(`SELECT s.id, s.question_id, s.engine, s.round_id, s.asked_at, s.status, s.surface, s.citations,
        r.kind AS round_kind, r.surface->'measurementContract' AS measurement_contract, coalesce(j.repeat_index, 0) AS repeat_index, coalesce(q.pool, g.pool) AS pool, q.group_id, g.is_control,
        f.snapshot_id IS NOT NULL AS has_facts, f.judged_at, f.brands, f.first_ours, f.position_ours, f.recommended_ours, f.retrieval_triggered,
        f.statements, f.red_flag_expected, f.red_flag_hits, f.safety_terms_hit, f.failure_mode, f.mentions_ours,
        f.checks, f.judge_extract, f.parser_version, f.registry_key, q.set_version AS question_version
      FROM evimed_geo.snapshots s
        JOIN evimed_geo.rounds r ON r.id = s.round_id AND r.geo_project_id = s.geo_project_id AND r.user_id = s.user_id
        LEFT JOIN evimed_geo.probe_jobs j ON j.id = s.probe_job_id AND j.round_id = s.round_id AND j.geo_project_id = s.geo_project_id AND j.user_id = s.user_id
        LEFT JOIN evimed_geo.questions q ON q.id = s.question_id AND q.geo_project_id = s.geo_project_id AND q.user_id = s.user_id
        LEFT JOIN evimed_geo.question_groups g ON g.id = q.group_id AND g.geo_project_id = s.geo_project_id AND g.user_id = s.user_id
        LEFT JOIN evimed_geo.facts f ON f.snapshot_id = s.id AND f.geo_project_id = s.geo_project_id AND f.user_id = s.user_id
      WHERE s.round_id = $1 AND ($2::text IS NULL OR s.geo_project_id = $2) AND ($3::text IS NULL OR s.user_id = $3)
        AND ($4::text[] IS NULL OR s.id = ANY($4::text[])) ORDER BY s.asked_at, s.id`, [roundId, geoProjectId, userId, snapshotIds]);
    const assessments = result.rows.length ? (await this.query(`SELECT d.id,d.payload FROM evimed_product.documents d
      JOIN evimed_geo.projects p ON p.id=d.payload->>'geoProjectId' AND p.user_id=d.user_id AND p.project_id=d.project_id
      JOIN evimed_geo.snapshots s ON s.id=d.payload->>'snapshotId' AND s.user_id=p.user_id AND s.geo_project_id=p.id
      WHERE d.kind='knowledge' AND d.deleted_at IS NULL AND d.payload->>'recordType'='geo-assessment'
      AND d.payload->>'projectId'=p.project_id AND p.deleted_at IS NULL
      AND d.id=ANY($1::text[]) AND ($2::text IS NULL OR d.user_id=$2) AND ($3::text IS NULL OR p.id=$3)`,
      [result.rows.map(row => geoAssessmentId(String(row.id))), userId, geoProjectId])).rows : [];
    const assessmentBySnapshot = new Map(assessments.filter(row => row.id === geoAssessmentId(row.payload.snapshotId)).map(row => [row.payload.snapshotId, row.payload]));
    return result.rows.map((row) => {
      const inclusion = row.surface?.mode === "inclusion";
      const usable = row.has_facts && (row.judged_at != null || inclusion);
      return {
        snapshotId: String(row.id), questionId: row.question_id ?? null, engine: String(row.engine), roundId: String(row.round_id),
        roundKind: String(row.round_kind), repeatIndex: Number(row.repeat_index ?? 0), askedAt: iso(row.asked_at), status: String(row.status),
        surface: { ...(row.surface ?? { mode: "web" }), ...(row.measurement_contract ? { measurementContract: row.measurement_contract } : {}) }, citations: list(row.citations), pool: row.pool ?? null, groupId: row.group_id ?? null,
        isControl: Boolean(row.is_control),
        facts: usable ? {
          checks: row.checks && typeof row.checks === "object" ? row.checks : {},
          judgeExtract: row.judge_extract && typeof row.judge_extract === "object" ? row.judge_extract : null,
          judgedAt: iso(row.judged_at), genericMentions: list(row.judge_extract?.genericMentions), parserVersion: row.parser_version ?? null, registryKey: row.registry_key ?? null, judged: row.judged_at != null,
          brands: list(row.brands), firstOurs: row.first_ours ?? null, positionOurs: num(row.position_ours),
          recommendedOurs: row.recommended_ours ?? null, retrievalTriggered: row.retrieval_triggered ?? null, statements: list(row.statements),
          redFlagExpected: list(row.red_flag_expected), redFlagHits: list(row.red_flag_hits),
          // An inclusion answer has no text to read safety terms from: not extracted, never "none".
          ...(inclusion ? {} : { safetyTermsHit: list(row.safety_terms_hit) }),
        } : null,
        observedBrands: list(row.brands), assessmentFacts: row.has_facts ? {
          statements: list(row.statements), checks: row.checks ?? {}, judgedAt: iso(row.judged_at),
          judgeExtract: row.judge_extract ?? null, registryKey: row.registry_key ?? null, parserVersion: row.parser_version ?? null,
          questionVersion: row.question_version ?? null,
          ...(assessmentBySnapshot.get(String(row.id))?.assessment ?? {}),
          assessmentVersion: assessmentBySnapshot.get(String(row.id))?.assessmentVersion ?? null,
        } : null,
        failureMode: row.failure_mode ?? null,
        mentionsOurs: row.mentions_ours ?? null,
      };
    });
  }

  /**
   * Record on the round how its cross-engine cells were balanced: questions
   * asked, questions kept (answered on every engine), and those dropped.
   * @param {string} roundId @param {Record<string, unknown>} balance
   */
  async noteRoundBalance(roundId, balance) {
    await this.query(`UPDATE evimed_geo.rounds SET ref = coalesce(ref, '{}'::jsonb) || jsonb_build_object('balance', $2::jsonb) WHERE id = $1`,
      [roundId, JSON.stringify({ ...balance, methodVersion: GEO_MEASUREMENT_METHOD_VERSION })]);
  }

  /** Engines whose jobs a round skipped because the engine was paused or unreachable (not a single missing question). @param {string} roundId */
  async roundSkippedEngines(roundId) {
    const result = await this.query(`SELECT DISTINCT engine FROM evimed_geo.probe_jobs WHERE round_id = $1 AND status = 'skipped'
      AND error_code IN ('engine_paused', 'engine_unavailable')`, [roundId]);
    return result.rows.map((row) => String(row.engine));
  }

  /**
   * Control groups that articles, plans or orders have touched: they leave the
   * control arm (net_effect.control_exclusion).
   * @param {string} geoProjectId
   */
  async contaminatedControlGroups(geoProjectId) {
    const result = await this.query(`SELECT DISTINCT g.id FROM evimed_geo.question_groups g
        JOIN evimed_geo.articles a ON a.group_id = g.id AND a.geo_project_id = g.geo_project_id AND a.status <> 'withdrawn'
      WHERE g.geo_project_id = $1 AND g.is_control`, [geoProjectId]);
    return result.rows.map((row) => String(row.id));
  }

  /**
   * Replace a round's metric rows with a new computation, in one transaction.
   * @param {{ roundId: string | null, geoProjectId: string, userId: string, computedAt: Date, rows: Array<Record<string, any>>,
   *   replace?: { scope?: string, metricId?: string }, snapshot?: any, generation?: string | null }} batch
   */
  async writeMetrics({ roundId, geoProjectId, userId, computedAt, rows, replace = {}, snapshot = null, generation = null }) {
    await this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('geo-metric-round:' || $1))", [String(roundId ?? '')]);
      if (generation && !snapshot) {
        const current = await client.query("SELECT 1 FROM evimed_geo.metrics WHERE geo_project_id=$1 AND round_id=$2 AND scope='arm' AND computation_generation=$3 LIMIT 1", [geoProjectId, roundId, generation]);
        if (!current.rows.length) throw new Error("Metric computation generation was superseded.");
      }
      if (snapshot && generation) await client.query(`INSERT INTO evimed_geo.metric_input_snapshots (generation,geo_project_id,user_id,round_id,payload) VALUES ($1,$2,$3,$4,$5::jsonb)`, [generation, geoProjectId, userId, roundId, JSON.stringify(snapshot)]);
      await client.query(`DELETE FROM evimed_geo.metrics WHERE geo_project_id = $1 AND round_id IS NOT DISTINCT FROM $2
        AND ($3::text IS NULL OR scope = $3) AND ($4::text IS NULL OR metric_id = $4)`,
      [geoProjectId, roundId, replace.scope ?? null, replace.metricId ?? null]);
      for (let offset = 0; offset < rows.length; offset += 100) {
        const batch = rows.slice(offset, offset + 100);
        /** @type {unknown[]} */
        const values = [];
        const tuples = batch.map((row) => {
          values.push(randomId("gm_"), userId, geoProjectId, roundId, row.scope, row.pool ?? null, row.engine ?? null, row.groupId ?? null,
            row.arm ?? null, row.metricId, row.variant ?? null, row.rival ?? null, row.reason ?? null, row.numerator ?? null,
            row.denominator ?? null, row.value ?? null, row.ciLow ?? null, row.ciHigh ?? null, row.status, row.dataType ?? "measured",
            row.snapshotCount ?? null, row.noiseBand ?? null, row.noiseMeasured ?? null, computedAt.toISOString(),
            row.assessment == null ? null : JSON.stringify(row.assessment), GEO_MEASUREMENT_METHOD_VERSION, generation);
          const n = values.length;
          return `(${Array.from({ length: 27 }, (_, index) => `$${n - 26 + index}`).join(", ")})`;
        });
        await client.query(`INSERT INTO evimed_geo.metrics (id, user_id, geo_project_id, round_id, scope, pool, engine, group_id, arm, metric_id,
            variant, rival, reason, numerator, denominator, value, ci_low, ci_high, status, data_type, snapshot_count, noise_band, noise_measured,
            computed_at, assessment, method_version, computation_generation)
          VALUES ${tuples.join(", ")}`, values);
      }
    });
  }

  /**
   * The project's earlier arm-scope cells of one metric, one per round of the
   * same question set version (baseline or weekly), oldest first, each with
   * the engines its cross-engine cells were computed over (the round's
   * balance, `noteRoundBalance`; null for a round measured before it was
   * recorded). Whether two rounds are comparable is the caller's to decide by
   * those engines (metrics.json net_effect.comparability_keys).
   *
   * A cell under the 30-answer floor (`insufficient`) is kept when it carries
   * its counts, so the net effect can pool it with its window's other weeks
   * and hold the pooled window to the floor (`netEffect`); one without counts
   * (the index, whose floor is the cell's own status) cannot be held to
   * anything and is no observation: its value is kept in the table for the
   * record and does not enter a comparison.
   * @param {{ geoProjectId: string, setVersion: number | null, metricId: string, pool: string | null, variant?: string | null }} key
   */
  async armSeries({ geoProjectId, setVersion, metricId, pool, variant = null }) {
    const result = await this.query(`SELECT m.arm, m.value, m.numerator, m.denominator, m.status, r.sample_date::text AS sample_date, r.id AS round_id,
        r.ref -> 'balance' AS balance
      FROM evimed_geo.metrics m JOIN evimed_geo.rounds r ON r.id = m.round_id
      WHERE m.geo_project_id = $1 AND m.scope = 'arm' AND m.metric_id = $2 AND m.pool IS NOT DISTINCT FROM $3
        AND m.variant IS NOT DISTINCT FROM $4 AND m.rival IS NULL AND r.kind IN ('baseline', 'weekly')
        AND r.set_version IS NOT DISTINCT FROM $5 AND r.sample_date IS NOT NULL
      ORDER BY r.sample_date, r.created_at`, [geoProjectId, metricId, pool, variant, setVersion]);
    /** @type {Record<"pilot" | "control", Array<{ roundId: string, date: string, value: number | null, numerator: number | null, denominator: number | null, engines: string[] | null }>>} */
    const series = { pilot: [], control: [] };
    for (const row of result.rows) {
      const arm = row.arm === "control" ? "control" : row.arm === "pilot" ? "pilot" : null;
      if (!arm) continue;
      const measurable = row.status === "ok" || (row.status === "insufficient" && num(row.denominator) !== null);
      const date = row.sample_date;
      const engines = Array.isArray(row.balance?.engines) ? row.balance.engines.map(String).sort() : null;
      series[arm].push({ roundId: String(row.round_id), date, value: measurable ? num(row.value) : null, numerator: measurable ? num(row.numerator) : null,
        denominator: measurable ? num(row.denominator) : null, engines });
    }
    return series;
  }

  /** @param {string} geoProjectId @param {string} roundId @param {string} generation */
  async frozenNoiseInput(geoProjectId, roundId, generation) {
    const result = await this.query(`SELECT payload FROM evimed_geo.metric_input_snapshots WHERE geo_project_id=$1 AND round_id=$2 AND generation=$3`, [geoProjectId, roundId, generation]);
    return result.rows[0]?.payload ?? null;
  }

  /** @param {string} geoProjectId @param {string} roundId */
  async frozenMetricInput(geoProjectId, roundId) {
    const result = await this.query(`SELECT s.generation,s.payload FROM evimed_geo.metric_input_snapshots s
      JOIN evimed_geo.metrics m ON m.computation_generation=s.generation AND m.geo_project_id=s.geo_project_id AND m.round_id=s.round_id
      WHERE s.geo_project_id=$1 AND s.round_id=$2 AND m.scope='arm' ORDER BY m.computed_at DESC LIMIT 1`, [geoProjectId, roundId]);
    return result.rows[0] ? { generation: String(result.rows[0].generation), payload: result.rows[0].payload } : null;
  }

  /**
   * The rounds `armSeries` draws from (baseline or weekly, one question set version, a sample date, arm cells written), oldest
   * first, each with the engines its cross-engine cells were computed over and the groups its two arms were (`noteRoundBalance`; null
   * for a round measured before they were recorded). Two rounds' arm cells compare only over the groups both measured (Q-3).
   * @param {{ geoProjectId: string, setVersion: number | null }} key
   * @returns {Promise<Array<{ roundId: string, date: string, engines: string[] | null, arms: { pilot: string[], control: string[] } | null }>>}
   */
  async armRounds({ geoProjectId, setVersion }) {
    const result = await this.query(`SELECT r.id, r.sample_date::text AS sample_date, r.ref -> 'balance' AS balance FROM evimed_geo.rounds r
      WHERE r.geo_project_id = $1 AND r.kind IN ('baseline', 'weekly') AND r.set_version IS NOT DISTINCT FROM $2 AND r.sample_date IS NOT NULL
        AND EXISTS (SELECT 1 FROM evimed_geo.metrics m WHERE m.round_id = r.id AND m.scope = 'arm')
      ORDER BY r.sample_date, r.created_at, r.id`, [geoProjectId, setVersion]);
    return result.rows.map((row) => {
      const groups = (/** @type {unknown} */ value) => (Array.isArray(value) ? value.map(String) : null);
      const pilot = groups(row.balance?.arms?.pilot);
      const control = groups(row.balance?.arms?.control);
      return {
        roundId: String(row.id),
        date: row.sample_date,
        engines: Array.isArray(row.balance?.engines) ? row.balance.engines.map(String).sort() : null,
        arms: pilot && control ? { pilot, control } : null,
      };
    });
  }

  /** The latest noise band of a metric for the project (a `NOISE` row). @param {string} geoProjectId @param {string} metricId */
  async latestNoiseBand(geoProjectId, metricId) {
    const result = await this.query(`SELECT value, status, round_id, computation_generation FROM evimed_geo.metrics WHERE geo_project_id = $1 AND metric_id = 'NOISE' AND variant = $2
      ORDER BY computed_at DESC LIMIT 1`, [geoProjectId, metricId]);
    const row = result.rows[0];
    return row ? { value: num(row.value), measured: row.status === "ok", roundId: row.round_id ?? null, generation: row.computation_generation ?? null } : null;
  }

  /**
   * The first baseline round's sample date — of a baseline that heard an answer. A baseline whose every ask failed has a sample date
   * and nothing in it; read as the baseline, it put the net effect's baseline window before any measured week, and the net effect
   * of every later round was not computable (2026-10-25).
   * @param {string} geoProjectId @param {number | null} setVersion
   */
  async baselineDate(geoProjectId, setVersion) {
    const result = await this.query(`SELECT r.sample_date::text AS sample_date FROM evimed_geo.rounds r WHERE r.geo_project_id = $1 AND r.kind = 'baseline'
      AND r.status IN ('done', 'partial') AND r.set_version IS NOT DISTINCT FROM $2 AND r.sample_date IS NOT NULL
      AND EXISTS (SELECT 1 FROM evimed_geo.snapshots s WHERE s.round_id = r.id AND s.status IN ('valid', 'refusal'))
      ORDER BY r.sample_date LIMIT 1`, [geoProjectId, setVersion]);
    const value = result.rows[0]?.sample_date;
    return value ?? null;
  }

  /**
   * Refresh `sources.cited`, `mentions_ours` and `wrong_ours` from one round's
   * answers: every cited domain gets a row (the strategy run fills in what it
   * is), and the counts are this round's. The counting is `geoSourceAnswers`'
   * — the sources page and a source's detail read the same tally, so the
   * stored counters are only what the other readers of the table see.
   *
   * A round with no answer says nothing about any site: the counters stay as
   * the last round with answers left them. Clearing "every domain this round
   * did not cite" over an empty round cleared them all (2026-10-25: a round
   * whose engines were all paused would have zeroed the citation counts the
   * market's outlet ranking reads).
   * @param {{ roundId: string, geoProjectId: string, userId: string, now: Date }} input
   */
  async refreshSourceCitations({ roundId, geoProjectId, userId, now }) {
    const answers = await roundAnswers(this, roundId);
    if (!answers.length) return 0;
    const byDomain = tallySources(answers);
    await this.transaction(async (client) => {
      // A domain this round did not cite has no citations in it.
      await client.query(`UPDATE evimed_geo.sources SET cited = '{}'::jsonb, mentions_ours = 0, wrong_ours = 0, updated_at = $2
        WHERE geo_project_id = $1 AND NOT (domain = ANY($3::text[])) AND cited <> '{}'::jsonb`, [geoProjectId, now.toISOString(), [...byDomain.keys()]]);
      for (const [domain, entry] of byDomain) {
        await client.query(`INSERT INTO evimed_geo.sources (id, user_id, geo_project_id, domain, cited, mentions_ours, wrong_ours, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $8)
          ON CONFLICT (geo_project_id, domain) DO UPDATE SET cited = EXCLUDED.cited, mentions_ours = EXCLUDED.mentions_ours,
            wrong_ours = EXCLUDED.wrong_ours, updated_at = EXCLUDED.updated_at`,
        [randomId("gsrc_"), userId, geoProjectId, domain, JSON.stringify(entry.cited), entry.mentionsOurs, entry.wrongOurs, now.toISOString()]);
      }
    });
    return byDomain.size;
  }
}

/**
 * Recount a round's done and failed jobs (skipped counts as not answered).
 * @param {any} client @param {string} roundId
 */
async function recount(client, roundId) {
  const counts = await client.query(`SELECT count(*) FILTER (WHERE status = 'done')::integer AS done,
      count(*) FILTER (WHERE status IN ('failed', 'skipped'))::integer AS failed
    FROM evimed_geo.probe_jobs WHERE round_id = $1`, [roundId]);
  const done = Number(counts.rows[0]?.done ?? 0);
  const failed = Number(counts.rows[0]?.failed ?? 0);
  await client.query("UPDATE evimed_geo.rounds SET done = $2, failed = $3 WHERE id = $1", [roundId, done, failed]);
  return { done, failed };
}
