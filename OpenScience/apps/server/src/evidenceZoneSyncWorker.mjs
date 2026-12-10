/**
 * Bidirectional incremental synchronization worker between PostgreSQL public topic zones
 * (`evimed_frontier.evidence_zones`) and legacy MySQL public topics (`evidence_topic`).
 *
 * Core invariants:
 *   1. MySQL is strictly read-only here; creating a legacy topic ALWAYS goes through `javaClient.createLegacyTopic`
 *      (calling the legacy Java `topic/create` API).
 *   2. Only PUBLIC active zones are synchronized; private user drafts never leave PostgreSQL.
 *   3. Cross-DB dedup runs before creating on either side, and uncertain Java create failures are reconciled
 *      against read-only MySQL rather than blindly retried.
 *
 * @module evidenceZoneSyncWorker
 */

import { createHash } from "node:crypto";
import { normalizeEvidenceZoneDefinition } from "@evimed/domain";
import { EvidenceZoneSyncApiError } from "./evidenceZoneSyncClient.mjs";
import { sanitizeLegacyTopicTitle } from "./evidenceZoneDedup.mjs";
import { normalizeEvidenceZoneLogoUrl } from "./evimedEvidenceZoneMedia.mjs";
import { canonicalZoneKey } from "./evidenceZoneSyncStore.mjs";
import { insertTopicZone, recordZoneChange } from "./evidenceZoneWrites.mjs";

const DEFAULT_PUSH_BATCH = 5;
const DEFAULT_PULL_BATCH = 10;
const DEFAULT_STALE_MS = 120_000;

/**
 * Deterministic fallback definition when drafting a PG zone from a legacy MySQL topic without LLM availability.
 * @param {{ id: string, title: string, description?: string }} topic
 */
function fallbackDefinitionForLegacyTopic(topic) {
  const cleanTitle = topic.title.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 60);
  const scope = (topic.description || cleanTitle).normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 240);
  const { definition } = normalizeEvidenceZoneDefinition({
    type: "disease-strategy",
    keywords: [{ label: cleanTitle.slice(0, 24), terms: [cleanTitle] }],
    perspective: null,
    scope,
    include: "",
    exclude: "",
    excludeTerms: [],
    specialties: [],
    group: "",
  });
  return definition;
}

/** @param {string} mysqlTopicId */
function legacyZoneId(mysqlTopicId) {
  return `ez_${createHash("sha256").update(`mysql-legacy:${mysqlTopicId}`).digest("hex").slice(0, 32)}`;
}

/** @param {string} mysqlTopicId */
function legacyZoneSlug(mysqlTopicId) {
  return `legacy-topic-${mysqlTopicId}`;
}

/**
 * @param {{
 *   database: any,
 *   syncStore: ReturnType<import("./evidenceZoneSyncStore.mjs").createEvidenceZoneSyncStore>,
 *   mysqlAdapter: { listPublicTopics?: (options?: { afterId?: string | number, limit?: number }) => Promise<Array<{ id: string, title: string, description?: string, logoUrl?: string }>> } | null,
 *   javaClient?: ReturnType<import("./evidenceZoneSyncClient.mjs").createEvidenceZoneSyncClient> | null,
 *   dedup: ReturnType<import("./evidenceZoneDedup.mjs").createEvidenceZoneDedup>,
 *   zoneDraft?: { draft?: (input: { user: any, text?: string }) => Promise<any> } | null,
 *   zones: { ready: () => Promise<void>, bump: (client: any) => Promise<void> },
 *   membership?: { resolveKeywords?: (def: any) => Promise<any>, afterSave?: (zoneId: string) => Promise<any> } | null,
 *   publisherUserId: string,
 *   pushBatchSize?: number,
 *   pullBatchSize?: number,
 *   staleMs?: number,
 *   now?: () => Date,
 * }} options
 */
export function createEvidenceZoneSyncWorker({
  database,
  syncStore,
  mysqlAdapter,
  javaClient = null,
  dedup,
  zoneDraft = null,
  zones,
  membership = null,
  publisherUserId,
  pushBatchSize = DEFAULT_PUSH_BATCH,
  pullBatchSize = DEFAULT_PULL_BATCH,
  staleMs = DEFAULT_STALE_MS,
  now = () => new Date(),
}) {
  const counters = {
    ticks: 0,
    reconciled: 0,
    enqueued: 0,
    pushedToJava: 0,
    pushBoundExisting: 0,
    pushFailed: 0,
    pulledToPg: 0,
    pullMergedExisting: 0,
    disabled: 0,
  };
  /** @type {string | null} */
  let lastError = null;
  let running = false;

  /** @param {string | null | undefined} pgZoneId @param {unknown} rawLogoUrl */
  async function syncZoneLogoUrl(pgZoneId, rawLogoUrl) {
    const cleanLogo = normalizeEvidenceZoneLogoUrl(rawLogoUrl);
    if (!pgZoneId || !cleanLogo) return;
    await database.query(
      `UPDATE evimed_frontier.evidence_zones
          SET logo_url = $2
        WHERE id = $1 AND logo_url <> $2`,
      [pgZoneId, cleanLogo],
    ).catch(() => {});
    await database.query(
      `UPDATE evimed_frontier.evidence_zone_sync_map
          SET logo_url = $2
        WHERE pg_zone_id = $1 AND logo_url <> $2`,
      [pgZoneId, cleanLogo],
    ).catch(() => {});
  }

  /** @returns {Promise<Array<{ id: string, title: string, description: string, logoUrl: string, canonicalKey: string }>>} */
  async function loadAllMysqlPublicTopics() {
    if (!mysqlAdapter || typeof mysqlAdapter.listPublicTopics !== "function") return [];
    /** @type {Array<{ id: string, title: string, description: string, logoUrl: string, canonicalKey: string }>} */
    const all = [];
    let afterId = "0";
    for (let page = 0; page < 20; page += 1) {
      const batch = await mysqlAdapter.listPublicTopics({ afterId, limit: 500 });
      if (!Array.isArray(batch) || !batch.length) break;
      for (const item of batch) {
        const key = canonicalZoneKey(item.title);
        if (key) {
          all.push({
            id: String(item.id),
            title: item.title,
            description: String(item.description ?? ""),
            logoUrl: normalizeEvidenceZoneLogoUrl(item.logoUrl),
            canonicalKey: key,
          });
        }
      }
      const last = batch[batch.length - 1];
      if (!last || String(last.id) === afterId || batch.length < 500) break;
      afterId = String(last.id);
    }
    return all;
  }

  /**
   * Pass 1: Reconcile rows stuck in `publishing_mysql` against read-only MySQL before flagging `conflict`.
   * @param {Map<string, { id: string, title: string, logoUrl?: string }>} mysqlByKey
   */
  async function reconcileStalePublishing(mysqlByKey) {
    const staleRows = await syncStore.listStalePublishingMysql({ staleMs, limit: 20 });
    for (const row of staleRows) {
      const legacyKey = canonicalZoneKey(sanitizeLegacyTopicTitle(row.pgTitle));
      const matched = mysqlByKey.get(row.canonicalKey) ?? (legacyKey ? mysqlByKey.get(legacyKey) : undefined);
      if (matched) {
        await syncStore.markSynced(row.id, { mysqlTopicId: matched.id, mysqlTitle: matched.title });
        await syncZoneLogoUrl(row.pgZoneId, matched.logoUrl);
        counters.reconciled += 1;
      } else {
        await syncStore.markFailed(row.id, "publishing_mysql_uncertain_timeout", { retryable: false });
        counters.pushFailed += 1;
      }
    }
  }

  /**
   * Pass 2: Discover published active PG zones not yet registered in `evidence_zone_sync_map`.
   * Strictly skips private drafts (`state <> 'published'`) and retired/archived zones (`lifecycle <> 'active'`).
   * @param {Map<string, { id: string, title: string, logoUrl?: string }>} mysqlByKey
   */
  async function enqueueUnmappedPgPublicZones(mysqlByKey) {
    const rows = (await database.query(
      `SELECT z.id, z.title, z.kind
         FROM evimed_frontier.evidence_zones z
        WHERE z.kind IN ('official', 'user')
          AND z.state = 'published'
          AND z.lifecycle = 'active'
          AND NOT EXISTS (
            SELECT 1 FROM evimed_frontier.evidence_zone_sync_map m WHERE m.pg_zone_id = z.id
          )
        ORDER BY z.created_at ASC, z.id ASC
        LIMIT 50`,
    )).rows ?? [];

    for (const row of rows) {
      const origin = row.kind === "official" ? "pg_planner" : "pg_user";
      const key = canonicalZoneKey(row.title);
      const legacyKey = canonicalZoneKey(sanitizeLegacyTopicTitle(row.title));
      const existingMysql = mysqlByKey.get(key) ?? (legacyKey ? mysqlByKey.get(legacyKey) : undefined);
      if (existingMysql) {
        const res = await syncStore.upsertSyncedPair({
          pgZoneId: String(row.id),
          mysqlTopicId: existingMysql.id,
          pgTitle: String(row.title),
          mysqlTitle: existingMysql.title,
          origin,
        });
        if (res.status === "synced") {
          await syncZoneLogoUrl(String(row.id), existingMysql.logoUrl);
          counters.pushBoundExisting += 1;
        }
      } else {
        const res = await syncStore.enqueuePendingMysql({
          pgZoneId: String(row.id),
          pgTitle: String(row.title),
          origin,
        });
        if (res.status === "queued") counters.enqueued += 1;
      }
    }
  }

  /**
   * Pass 3: Claim `pending_mysql` rows and create legacy topics strictly via the official Java API.
   * @param {Map<string, { id: string, title: string, logoUrl?: string }>} mysqlByKey
   * @param {Set<string>} liveMysqlIds
   */
  async function pushPendingToLegacyJava(mysqlByKey, liveMysqlIds) {
    if (!javaClient?.configured) return;
    const claimed = await syncStore.claimPendingForMysql({ limit: pushBatchSize });
    for (const row of claimed) {
      if (!row.pgZoneId) {
        await syncStore.markFailed(row.id, "missing_pg_zone_id", { retryable: false });
        continue;
      }
      // Re-verify PG zone is still published & active right before calling legacy API.
      const pgRow = (await database.query(
        `SELECT id, title, scope_zh, description, state, lifecycle
           FROM evimed_frontier.evidence_zones
          WHERE id = $1 LIMIT 1`,
        [row.pgZoneId],
      )).rows?.[0];
      if (!pgRow || pgRow.state !== "published" || pgRow.lifecycle !== "active") {
        await syncStore.markDisabled({ pgZoneId: row.pgZoneId, reason: "pg_zone_not_public_active" });
        counters.disabled += 1;
        continue;
      }

      // Final pre-write check against read-only MySQL snapshot to prevent duplicate legacy creation.
      const key = canonicalZoneKey(pgRow.title);
      const legacyKey = canonicalZoneKey(sanitizeLegacyTopicTitle(pgRow.title));
      const existingMysql = mysqlByKey.get(key) ?? (legacyKey ? mysqlByKey.get(legacyKey) : undefined);
      if (existingMysql) {
        await syncStore.markSynced(row.id, { mysqlTopicId: existingMysql.id, mysqlTitle: existingMysql.title });
        await syncZoneLogoUrl(row.pgZoneId, existingMysql.logoUrl);
        counters.pushBoundExisting += 1;
        continue;
      }

      try {
        const created = await javaClient.createLegacyTopic({
          title: String(pgRow.title),
          describe: String(pgRow.scope_zh || pgRow.description || pgRow.title),
        });
        await syncStore.markSynced(row.id, {
          mysqlTopicId: created.mysqlTopicId,
          mysqlTitle: created.mysqlTitle,
        });
        if (created.logoUrl) await syncZoneLogoUrl(row.pgZoneId, created.logoUrl);
        mysqlByKey.set(canonicalZoneKey(created.mysqlTitle), { id: created.mysqlTopicId, title: created.mysqlTitle, logoUrl: created.logoUrl ?? "" });
        liveMysqlIds.add(created.mysqlTopicId);
        dedup.invalidateCache();
        counters.pushedToJava += 1;
      } catch (error) {
        const apiError = error instanceof EvidenceZoneSyncApiError ? error : null;
        const code = apiError?.code ?? "evidence_zone_sync_java_error";
        const retryable = Boolean(apiError?.retryable && !apiError?.uncertain);
        await syncStore.markFailed(row.id, code, { retryable });
        counters.pushFailed += 1;
        lastError = code;
      }
    }
  }

  /**
   * Pass 4: Pull unmapped public legacy MySQL topics into PG.
   * If a matching PG public zone already exists (exact or semantic >= threshold), bind them without creating a duplicate.
   * @param {Array<{ id: string, title: string, description: string, logoUrl: string, canonicalKey: string }>} mysqlTopics
   */
  async function pullLegacyMysqlToPg(mysqlTopics) {
    let pulled = 0;
    for (const topic of mysqlTopics) {
      if (pulled >= pullBatchSize) break;
      const existing = await syncStore.findByMysqlTopicId(topic.id);
      if (existing) continue;

      const dup = await dedup.check({ title: topic.title, excludeMysqlTopicId: topic.id });
      const matchedPg = dup.exactMatch?.pgZoneId
        ? dup.exactMatch
        : dup.semanticMatches.find((item) => Boolean(item.pgZoneId)) ?? null;

      if (matchedPg?.pgZoneId) {
        const bound = await syncStore.upsertSyncedPair({
          pgZoneId: matchedPg.pgZoneId,
          mysqlTopicId: topic.id,
          pgTitle: matchedPg.title,
          mysqlTitle: topic.title,
          origin: "mysql_legacy",
        });
        if (bound.status === "synced") {
          await syncZoneLogoUrl(matchedPg.pgZoneId, topic.logoUrl);
          counters.pullMergedExisting += 1;
          pulled += 1;
        }
        continue;
      }

      // No matching PG zone exists: build a structured definition (AI draft if available, else deterministic fallback).
      let definition = null;
      if (zoneDraft?.draft) {
        try {
          const drafted = await zoneDraft.draft({
            user: { id: publisherUserId },
            text: `${topic.title}${topic.description ? `：${topic.description.slice(0, 120)}` : ""}`,
          });
          if (drafted?.draft?.definition) {
            definition = normalizeEvidenceZoneDefinition(drafted.draft.definition).definition;
          }
        } catch { /* fall back to deterministic definition */ }
      }
      definition ??= fallbackDefinitionForLegacyTopic(topic);
      if (!definition) continue;
      if (membership?.resolveKeywords) {
        try { definition = (await membership.resolveKeywords(definition)) ?? definition; } catch { /* keep lexical terms */ }
      }

      const zoneId = legacyZoneId(topic.id);
      const slug = legacyZoneSlug(topic.id);
      const inserted = await database.transaction(async (/** @type {any} */ client) => {
        const ok = await insertTopicZone(client, {
          id: zoneId,
          userId: publisherUserId,
          kind: "official",
          state: "published",
          visibility: "platform",
          title: topic.title.slice(0, 60),
          definition,
          slug,
        });
        if (ok) {
          await recordZoneChange(client, zoneId, "created", "migration", {
            title: topic.title,
            mysqlTopicId: topic.id,
            reason: "mysql_legacy_sync",
          });
          await zones.bump(client);
        }
        return ok;
      });

      const bound = await syncStore.upsertSyncedPair({
        pgZoneId: zoneId,
        mysqlTopicId: topic.id,
        pgTitle: topic.title.slice(0, 60),
        mysqlTitle: topic.title,
        origin: "mysql_legacy",
      });
      await syncZoneLogoUrl(zoneId, topic.logoUrl);
      if (inserted && membership?.afterSave) {
        Promise.resolve().then(() => membership.afterSave?.(zoneId)).catch(() => {});
      }
      if (bound.status === "synced") {
        counters.pulledToPg += 1;
        pulled += 1;
      }
    }
    if (pulled > 0) dedup.invalidateCache();
  }

  /**
   * Pass 5: Detect archived/deleted/unpublished zones on either side and mark mappings `disabled`,
   * and backfill `logo_url` on live synced zones from MySQL `evidence_topic.logo`.
   * @param {Set<string>} liveMysqlIds
   * @param {Map<string, { id: string, title: string, logoUrl: string }>} mysqlById
   */
  async function reconcileDisabledStates(liveMysqlIds, mysqlById) {
    const syncedRows = await syncStore.listActiveMappings({ states: ["synced"] });
    if (!syncedRows.length) return;
    const pgIds = syncedRows.map((row) => row.pgZoneId).filter(Boolean);
    const livePgRows = pgIds.length
      ? (await database.query(
        `SELECT id FROM evimed_frontier.evidence_zones
          WHERE id = ANY($1::text[]) AND state = 'published' AND lifecycle = 'active'`,
        [pgIds],
      )).rows ?? []
      : [];
    const livePgIds = new Set(livePgRows.map((/** @type {any} */ row) => String(row.id)));

    for (const row of syncedRows) {
      if (row.pgZoneId && !livePgIds.has(row.pgZoneId)) {
        await syncStore.markDisabled({ pgZoneId: row.pgZoneId, reason: "pg_zone_inactive_or_deleted" });
        counters.disabled += 1;
        continue;
      }
      if (row.mysqlTopicId && liveMysqlIds.size > 0 && !liveMysqlIds.has(row.mysqlTopicId)) {
        await syncStore.markDisabled({ mysqlTopicId: row.mysqlTopicId, reason: "mysql_topic_inactive_or_deleted" });
        counters.disabled += 1;
        continue;
      }
      const mysqlTopic = row.mysqlTopicId ? mysqlById.get(row.mysqlTopicId) : null;
      if (row.pgZoneId && mysqlTopic?.logoUrl && mysqlTopic.logoUrl !== (row.logoUrl ?? "")) {
        await syncZoneLogoUrl(row.pgZoneId, mysqlTopic.logoUrl);
      }
    }
  }

  /** Run one complete bidirectional sync cycle. */
  async function tick() {
    if (running) return { skipped: "running" };
    running = true;
    counters.ticks += 1;
    try {
      await zones.ready();
      const mysqlTopics = await loadAllMysqlPublicTopics();
      const mysqlByKey = new Map(mysqlTopics.map((topic) => [topic.canonicalKey, topic]));
      const mysqlById = new Map(mysqlTopics.map((topic) => [topic.id, topic]));
      const liveMysqlIds = new Set(mysqlTopics.map((topic) => topic.id));

      await reconcileStalePublishing(mysqlByKey);
      await enqueueUnmappedPgPublicZones(mysqlByKey);
      await pushPendingToLegacyJava(mysqlByKey, liveMysqlIds);
      if (mysqlTopics.length > 0) {
        await pullLegacyMysqlToPg(mysqlTopics);
      }
      await reconcileDisabledStates(liveMysqlIds, mysqlById);
      lastError = null;
      return { ok: true, at: now().toISOString(), counters: { ...counters } };
    } catch (error) {
      lastError = typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "evidence_zone_sync_failed";
      throw error;
    } finally {
      running = false;
    }
  }

  function status() {
    return {
      running,
      javaConfigured: Boolean(javaClient?.configured),
      mysqlConfigured: Boolean(mysqlAdapter && typeof mysqlAdapter.listPublicTopics === "function"),
      lastError,
      counters: { ...counters },
    };
  }

  return { tick, status };
}
