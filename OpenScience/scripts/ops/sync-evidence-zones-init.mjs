#!/usr/bin/env node
/**
 * One-time initial alignment between existing PostgreSQL public topic zones
 * (`evimed_frontier.evidence_zones`) and legacy MySQL public topics (`evidence_topic`).
 *
 * Safe by default (dry-run writes nothing):
 *   node scripts/ops/sync-evidence-zones-init.mjs [--semantic-threshold 0.85] [--out report.json]
 *   node scripts/ops/sync-evidence-zones-init.mjs --apply [--approve-file approved.json] [--out report.json]
 *
 * Required environment:
 *   - OPEN_SCIENCE_DATABASE_URL / DATABASE_URL / OPEN_SCIENCE_DATABASE_URL_FILE: PostgreSQL connection string (or file)
 *   - OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_CREDENTIALS_FILE or OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_HOST/USER/PASSWORD/DATABASE
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { ControlPlaneDatabase } from "../../apps/server/src/controlPlaneDatabase.mjs";
import { createEvidenceMysqlProvider } from "../../apps/server/src/evidenceMysqlProvider.mjs";
import { bigramSimilarity, sanitizeLegacyTopicTitle } from "../../apps/server/src/evidenceZoneDedup.mjs";
import { migrateEvidenceZones } from "../../apps/server/src/evidenceZonePersistence.mjs";
import { canonicalZoneKey, createEvidenceZoneSyncStore, normalizeMysqlTopicId } from "../../apps/server/src/evidenceZoneSyncStore.mjs";

/**
 * Pure alignment planner so initial matching can be dry-run inspected and unit-tested offline.
 *
 * @param {{
 *   pgZones: Array<{ id: string, title: string, kind: string }>,
 *   mysqlTopics: Array<{ id: string, title: string, description?: string }>,
 *   existingMappings?: Array<{ pgZoneId: string | null, mysqlTopicId: string | null }>,
 *   semanticThreshold?: number,
 * }} input
 */
export function planInitialAlignment({
  pgZones,
  mysqlTopics,
  existingMappings = [],
  semanticThreshold = 0.85,
}) {
  const mappedPg = new Set(existingMappings.map((m) => m.pgZoneId).filter(Boolean));
  const mappedMysql = new Set(existingMappings.map((m) => m.mysqlTopicId).filter(Boolean));

  const freePg = pgZones.filter((z) => !mappedPg.has(z.id)).map((z) => ({
    ...z,
    canonicalKey: canonicalZoneKey(z.title),
    legacyKey: canonicalZoneKey(sanitizeLegacyTopicTitle(z.title)),
  })).filter((z) => z.canonicalKey);

  const freeMysql = mysqlTopics.filter((t) => !mappedMysql.has(String(t.id))).map((t) => ({
    ...t,
    id: String(t.id),
    canonicalKey: canonicalZoneKey(t.title),
  })).filter((t) => t.canonicalKey);

  /** @type {Map<string, typeof freeMysql[number]>} */
  const mysqlByKey = new Map();
  for (const topic of freeMysql) {
    if (!mysqlByKey.has(topic.canonicalKey)) mysqlByKey.set(topic.canonicalKey, topic);
  }

  /** @type {Array<{ pgZoneId: string, pgTitle: string, pgKind: string, mysqlTopicId: string, mysqlTitle: string, canonicalKey: string }>} */
  const exactMatches = [];
  /** @type {Set<string>} */
  const matchedPgIds = new Set();
  /** @type {Set<string>} */
  const matchedMysqlIds = new Set();

  for (const zone of freePg) {
    const hit = mysqlByKey.get(zone.canonicalKey) ?? (zone.legacyKey ? mysqlByKey.get(zone.legacyKey) : undefined);
    if (hit && !matchedMysqlIds.has(hit.id)) {
      exactMatches.push({
        pgZoneId: zone.id,
        pgTitle: zone.title,
        pgKind: zone.kind,
        mysqlTopicId: hit.id,
        mysqlTitle: hit.title,
        canonicalKey: zone.canonicalKey,
      });
      matchedPgIds.add(zone.id);
      matchedMysqlIds.add(hit.id);
    }
  }

  const remainingPg = freePg.filter((z) => !matchedPgIds.has(z.id));
  const remainingMysql = freeMysql.filter((t) => !matchedMysqlIds.has(t.id));

  /** @type {Array<{ pgZoneId: string, pgTitle: string, mysqlTopicId: string, mysqlTitle: string, score: number }>} */
  const semanticCandidates = [];
  for (const zone of remainingPg) {
    let best = null;
    let bestScore = 0;
    for (const topic of remainingMysql) {
      const score = bigramSimilarity(zone.canonicalKey, topic.canonicalKey);
      if (score >= semanticThreshold && score > bestScore) {
        best = topic;
        bestScore = score;
      }
    }
    if (best) {
      semanticCandidates.push({
        pgZoneId: zone.id,
        pgTitle: zone.title,
        mysqlTopicId: best.id,
        mysqlTitle: best.title,
        score: Math.round(bestScore * 1000) / 1000,
      });
    }
  }
  semanticCandidates.sort((a, b) => b.score - a.score);

  return {
    alreadyMappedCount: existingMappings.length,
    exactMatches,
    semanticCandidates,
    pgOnly: remainingPg.map((z) => ({ pgZoneId: z.id, pgTitle: z.title, pgKind: z.kind })),
    mysqlOnly: remainingMysql.map((t) => ({ mysqlTopicId: t.id, mysqlTitle: t.title })),
  };
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { apply: false, semanticThreshold: 0.85, approveFile: "", outFile: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.apply = false;
    else if (arg === "--semantic-threshold") {
      opts.semanticThreshold = Number(argv[++i]);
      if (!Number.isFinite(opts.semanticThreshold) || opts.semanticThreshold <= 0 || opts.semanticThreshold > 1) {
        throw new Error("--semantic-threshold must be in (0, 1].");
      }
    } else if (arg === "--approve-file") opts.approveFile = String(argv[++i] ?? "");
    else if (arg === "--out") opts.outFile = String(argv[++i] ?? "");
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

/** @param {any} adapter */
async function loadAllMysqlTopics(adapter) {
  /** @type {Array<{ id: string, title: string, description: string }>} */
  const topics = [];
  let afterId = "0";
  for (let page = 0; page < 20; page += 1) {
    const batch = await adapter.listPublicTopics({ afterId, limit: 500 });
    if (!Array.isArray(batch) || !batch.length) break;
    topics.push(...batch);
    const last = batch[batch.length - 1];
    if (!last || String(last.id) === afterId || batch.length < 500) break;
    afterId = String(last.id);
  }
  return topics;
}

function resolveDatabaseUrl() {
  const direct = (process.env.OPEN_SCIENCE_DATABASE_URL || process.env.DATABASE_URL || "").trim();
  if (direct) return direct;
  const file = (process.env.OPEN_SCIENCE_DATABASE_URL_FILE || process.env.OPEN_SCIENCE_DATABASE_URL_HOST_FILE || "").trim();
  if (!file) return "";
  const stat = fs.statSync(file);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
    throw new Error("OPEN_SCIENCE_DATABASE_URL_FILE must be an owner-only regular file.");
  }
  return fs.readFileSync(file, "utf8").trim();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pgUrl = resolveDatabaseUrl();
  const mysqlFile = process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_CREDENTIALS_FILE || "";
  const mysqlHost = process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_HOST || "";
  if (!pgUrl) throw new Error("Missing OPEN_SCIENCE_DATABASE_URL (or DATABASE_URL / OPEN_SCIENCE_DATABASE_URL_FILE).");
  if (!mysqlFile && !mysqlHost) {
    throw new Error("Missing OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_CREDENTIALS_FILE or OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_HOST/USER/PASSWORD/DATABASE.");
  }

  const mysqlProvider = createEvidenceMysqlProvider({
    evidenceCardProvider: "external",
    evidenceCardMysqlCredentialsFile: mysqlFile,
    evidenceCardMysqlHost: mysqlHost,
    evidenceCardMysqlPort: process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_PORT || 3306,
    evidenceCardMysqlUser: process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_USER || "",
    evidenceCardMysqlPassword: process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_PASSWORD || "",
    evidenceCardMysqlDatabase: process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_DATABASE || "",
  });
  if (!mysqlProvider.adapter) {
    throw new Error(`Failed to open read-only MySQL adapter: ${mysqlProvider.error ?? "unknown"}`);
  }

  const database = new ControlPlaneDatabase({
    databaseUrl: pgUrl,
    databasePoolMax: 4,
    databaseConnectionTimeoutMs: 10_000,
    databaseIdleInTransactionMs: 30_000,
  });
  try {
    if (opts.apply) {
      await migrateEvidenceZones(database);
    }
    const syncStore = createEvidenceZoneSyncStore({ database });
    const [pgRows, mysqlTopics, existingMappings] = await Promise.all([
      database.query(
        `SELECT id, title, kind
           FROM evimed_frontier.evidence_zones
          WHERE kind IN ('official', 'user') AND state = 'published' AND lifecycle = 'active'
          ORDER BY created_at ASC, id ASC`,
      ).then((res) => res.rows ?? []),
      loadAllMysqlTopics(mysqlProvider.adapter),
      syncStore.listActiveMappings().catch((err) => {
        if (!opts.apply && err?.code === "42P01") return [];
        throw err;
      }),
    ]);

    const plan = planInitialAlignment({
      pgZones: pgRows.map((r) => ({ id: String(r.id), title: String(r.title), kind: String(r.kind) })),
      mysqlTopics,
      existingMappings,
      semanticThreshold: opts.semanticThreshold,
    });

    /** @type {Array<{ pgZoneId: string, mysqlTopicId: string, pgTitle: string, mysqlTitle: string, origin: "pg_planner" | "pg_user" | "mysql_legacy" }>} */
    const approved = [];
    if (opts.approveFile) {
      const parsed = JSON.parse(fs.readFileSync(path.resolve(opts.approveFile), "utf8"));
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.approved) ? parsed.approved : [];
      for (const item of items) {
        const mysqlTopicId = normalizeMysqlTopicId(item?.mysqlTopicId);
        const pgZoneId = typeof item?.pgZoneId === "string" ? item.pgZoneId.trim() : "";
        if (pgZoneId && mysqlTopicId) {
          approved.push({
            pgZoneId,
            mysqlTopicId,
            pgTitle: String(item.pgTitle ?? ""),
            mysqlTitle: String(item.mysqlTitle ?? item.pgTitle ?? ""),
            origin: "mysql_legacy",
          });
        }
      }
    }

    const applied = { synced: 0, conflicts: /** @type {any[]} */ ([]) };
    if (opts.apply) {
      const toBind = [
        ...plan.exactMatches.map((m) => ({
          pgZoneId: m.pgZoneId,
          mysqlTopicId: m.mysqlTopicId,
          pgTitle: m.pgTitle,
          mysqlTitle: m.mysqlTitle,
          origin: /** @type {"pg_planner" | "pg_user"} */ (m.pgKind === "official" ? "pg_planner" : "pg_user"),
        })),
        ...approved,
      ];
      const mysqlLogoById = new Map(mysqlTopics.map((t) => [String(t.id), String(t.logoUrl ?? "")]));
      for (const pair of toBind) {
        const res = await syncStore.upsertSyncedPair(pair);
        if (res.status === "synced") {
          applied.synced += 1;
          const logoUrl = mysqlLogoById.get(String(pair.mysqlTopicId)) ?? "";
          if (logoUrl) {
            await database.query("UPDATE evimed_frontier.evidence_zones SET logo_url = $2 WHERE id = $1 AND logo_url <> $2", [pair.pgZoneId, logoUrl]).catch(() => {});
            await database.query("UPDATE evimed_frontier.evidence_zone_sync_map SET logo_url = $2 WHERE pg_zone_id = $1 AND logo_url <> $2", [pair.pgZoneId, logoUrl]).catch(() => {});
          }
        } else {
          applied.conflicts.push({ pair, reason: res.reason ?? "conflict" });
        }
      }
    }

    const output = {
      mode: opts.apply ? "apply" : "dry-run",
      summary: {
        pgPublicZones: pgRows.length,
        mysqlPublicTopics: mysqlTopics.length,
        alreadyMapped: plan.alreadyMappedCount,
        exactMatches: plan.exactMatches.length,
        semanticCandidates: plan.semanticCandidates.length,
        pgOnly: plan.pgOnly.length,
        mysqlOnly: plan.mysqlOnly.length,
        ...(opts.apply ? { appliedSynced: applied.synced, appliedConflicts: applied.conflicts.length } : {}),
      },
      ...plan,
      ...(opts.apply ? { applied } : {}),
    };

    const json = JSON.stringify(output, null, 2);
    if (opts.outFile) {
      fs.writeFileSync(path.resolve(opts.outFile), `${json}\n`, "utf8");
    }
    process.stdout.write(`${json}\n`);
  } finally {
    await mysqlProvider.adapter.close().catch(() => {});
    await database.close?.().catch(() => {});
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((error) => {
    process.stderr.write(`sync-evidence-zones-init failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
