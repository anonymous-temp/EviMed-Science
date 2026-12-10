/**
 * Two-layer cross-database deduplication between PostgreSQL topic zones (`evimed_frontier.evidence_zones`)
 * and legacy MySQL evidence topics (`evidence_topic`).
 *
 * Layer 1 (exact): normalized `canonicalZoneKey(title)` match across PG zones, global sync map, and read-only MySQL topics.
 * Layer 2 (semantic): embedding cosine similarity (when embedder is available) + keyword-set & bigram Dice similarity fallback.
 *
 * @module evidenceZoneDedup
 */

import { canonicalZoneKey, normalizeMysqlTopicId } from "./evidenceZoneSyncStore.mjs";

const DEFAULT_SEMANTIC_THRESHOLD = 0.88;
const DEFAULT_MYSQL_CACHE_TTL_MS = 60_000;
const MAX_SEMANTIC_RESULTS = 5;
const LEGACY_TITLE_MAX = 32;

/**
 * @typedef {{
 *   pgZoneId: string | null,
 *   mysqlTopicId: string | null,
 *   title: string,
 *   canonicalKey: string,
 *   score: number,
 *   source: "pg" | "mysql" | "both",
 * }} DedupMatch
 */

/**
 * @typedef {{
 *   duplicated: boolean,
 *   level: "none" | "exact" | "semantic",
 *   canonicalKey: string,
 *   exactMatch: DedupMatch | null,
 *   semanticMatches: DedupMatch[],
 * }} DedupResult
 */

/**
 * Convert an arbitrary zone title into a valid legacy Java `topic/create` title:
 * only Chinese/Latin letters, digits and underscores, up to 32 characters.
 * @param {unknown} title
 * @returns {string}
 */
export function sanitizeLegacyTopicTitle(title) {
  if (typeof title !== "string") return "";
  return title
    .normalize("NFKC")
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9_]+/gu, "")
    .slice(0, LEGACY_TITLE_MAX);
}

/**
 * Cosine similarity between two numeric vectors.
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 * @returns {number}
 */
export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Character-bigram Dice coefficient over canonical keys (fast, language-agnostic lexical similarity fallback).
 * @param {string} leftKey
 * @param {string} rightKey
 * @returns {number}
 */
export function bigramSimilarity(leftKey, rightKey) {
  if (!leftKey || !rightKey) return 0;
  if (leftKey === rightKey) return 1;
  if (leftKey.length < 2 || rightKey.length < 2) return 0;
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (let i = 0; i < leftKey.length - 1; i += 1) {
    const gram = leftKey.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < rightKey.length - 1; i += 1) {
    const gram = rightKey.slice(i, i + 2);
    const held = counts.get(gram) ?? 0;
    if (held > 0) {
      overlap += 1;
      counts.set(gram, held - 1);
    }
  }
  return (2 * overlap) / (leftKey.length - 1 + rightKey.length - 1);
}

/** @param {unknown} keywords @returns {Set<string>} */
function foldedKeywordSet(keywords) {
  /** @type {Set<string>} */
  const out = new Set();
  if (!Array.isArray(keywords)) return out;
  for (const item of keywords) {
    const raw = typeof item === "string" ? item : item && typeof item === "object" ? item.label : "";
    const key = canonicalZoneKey(raw);
    if (key) out.add(key);
  }
  return out;
}

/** @param {Set<string>} a @param {Set<string>} b */
function keywordOverlap(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

/**
 * @param {{
 *   database: any,
 *   syncStore: ReturnType<import("./evidenceZoneSyncStore.mjs").createEvidenceZoneSyncStore>,
 *   mysqlAdapter?: { listPublicTopics?: (options?: { afterId?: string | number, limit?: number }) => Promise<Array<{ id: string, title: string, description?: string }>> } | null,
 *   embedder?: { configured?: boolean, embedDocuments?: (texts: string[]) => Promise<number[][]>, embed?: (texts: string[]) => Promise<number[][]>, embedTexts?: (texts: string[]) => Promise<number[][]>, embedQuery?: (text: string) => Promise<number[] | null> } | null,
 *   semanticThreshold?: number,
 *   cacheTtlMs?: number,
 *   now?: () => Date,
 * }} options
 */
export function createEvidenceZoneDedup({
  database,
  syncStore,
  mysqlAdapter = null,
  embedder = null,
  semanticThreshold = DEFAULT_SEMANTIC_THRESHOLD,
  cacheTtlMs = DEFAULT_MYSQL_CACHE_TTL_MS,
  now = () => new Date(),
}) {
  /** @type {{ loadedAt: number, topics: Array<{ id: string, title: string, canonicalKey: string }> }} */
  let mysqlCache = { loadedAt: 0, topics: [] };
  /** @type {Map<string, number[]>} */
  const vectorCache = new Map();

  function invalidateCache() {
    mysqlCache = { loadedAt: 0, topics: [] };
  }

  /** @returns {Promise<Array<{ id: string, title: string, canonicalKey: string }>>} */
  async function loadMysqlTopics() {
    if (!mysqlAdapter || typeof mysqlAdapter.listPublicTopics !== "function") return [];
    const ts = now().getTime();
    if (mysqlCache.loadedAt && ts - mysqlCache.loadedAt < cacheTtlMs) return mysqlCache.topics;
    /** @type {Array<{ id: string, title: string, canonicalKey: string }>} */
    const collected = [];
    let afterId = "0";
    try {
      for (let page = 0; page < 20; page += 1) {
        const batch = await mysqlAdapter.listPublicTopics({ afterId, limit: 500 });
        if (!Array.isArray(batch) || !batch.length) break;
        for (const item of batch) {
          const key = canonicalZoneKey(item.title);
          if (key) collected.push({ id: String(item.id), title: item.title, canonicalKey: key });
        }
        const last = batch[batch.length - 1];
        if (!last || String(last.id) === afterId || batch.length < 500) break;
        afterId = String(last.id);
      }
      mysqlCache = { loadedAt: ts, topics: collected };
      return collected;
    } catch {
      return mysqlCache.topics;
    }
  }

  /** @param {string[]} texts @returns {Promise<Map<string, number[]>>} */
  async function vectorsFor(texts) {
    /** @type {Map<string, number[]>} */
    const result = new Map();
    if (!embedder || embedder.configured === false) return result;
    const missing = [...new Set(texts.filter(Boolean))].filter((text) => !vectorCache.has(text));
    if (missing.length) {
      try {
        /** @type {number[][] | null} */
        let vectors = null;
        if (typeof embedder.embedDocuments === "function") vectors = await embedder.embedDocuments(missing);
        else if (typeof embedder.embed === "function") vectors = await embedder.embed(missing);
        else if (typeof embedder.embedTexts === "function") vectors = await embedder.embedTexts(missing);
        else if (typeof embedder.embedQuery === "function") {
          vectors = [];
          for (const text of missing) {
            const vec = await embedder.embedQuery(text);
            vectors.push(Array.isArray(vec) ? vec : []);
          }
        }
        if (Array.isArray(vectors)) {
          for (let i = 0; i < missing.length; i += 1) {
            if (Array.isArray(vectors[i]) && vectors[i].length) {
              vectorCache.set(missing[i], vectors[i]);
            }
          }
          // Bound in-memory vector cache size.
          if (vectorCache.size > 4000) {
            const drop = vectorCache.size - 3000;
            let removed = 0;
            for (const key of vectorCache.keys()) {
              vectorCache.delete(key);
              removed += 1;
              if (removed >= drop) break;
            }
          }
        }
      } catch {
        /* semantic embedding is best-effort; exact & lexical checks always run */
      }
    }
    for (const text of texts) {
      const vec = vectorCache.get(text);
      if (vec) result.set(text, vec);
    }
    return result;
  }

  /**
   * Build the unified candidate pool across PG published zones, global sync mappings, and legacy MySQL public topics.
   * @returns {Promise<Array<{ pgZoneId: string | null, mysqlTopicId: string | null, title: string, canonicalKey: string, keywords: Set<string>, source: "pg" | "mysql" | "both" }>>}
   */
  async function loadUnifiedPool() {
    const [pgRows, activeMappings, mysqlTopics] = await Promise.all([
      database.query(
        `SELECT id, title, definition
           FROM evimed_frontier.evidence_zones
          WHERE lifecycle <> 'none' AND state = 'published'`,
      ).then((/** @type {any} */ res) => res?.rows ?? []),
      syncStore ? syncStore.listActiveMappings().catch(() => []) : Promise.resolve([]),
      loadMysqlTopics(),
    ]);

    /** @type {Map<string, string>} */
    const pgToMysql = new Map();
    /** @type {Map<string, string>} */
    const mysqlToPg = new Map();
    for (const mapping of activeMappings) {
      if (mapping.pgZoneId && mapping.mysqlTopicId) {
        pgToMysql.set(mapping.pgZoneId, mapping.mysqlTopicId);
        mysqlToPg.set(mapping.mysqlTopicId, mapping.pgZoneId);
      }
    }

    /** @type {Array<{ pgZoneId: string | null, mysqlTopicId: string | null, title: string, canonicalKey: string, keywords: Set<string>, source: "pg" | "mysql" | "both" }>} */
    const pool = [];
    /** @type {Set<string>} */
    const seenMysql = new Set();

    for (const row of pgRows) {
      const key = canonicalZoneKey(row.title);
      if (!key) continue;
      const boundMysql = pgToMysql.get(row.id) ?? null;
      if (boundMysql) seenMysql.add(boundMysql);
      pool.push({
        pgZoneId: String(row.id),
        mysqlTopicId: boundMysql,
        title: String(row.title),
        canonicalKey: key,
        keywords: foldedKeywordSet(row.definition?.keywords),
        source: boundMysql ? "both" : "pg",
      });
    }

    for (const topic of mysqlTopics) {
      if (seenMysql.has(topic.id)) continue;
      const boundPg = mysqlToPg.get(topic.id) ?? null;
      pool.push({
        pgZoneId: boundPg,
        mysqlTopicId: topic.id,
        title: topic.title,
        canonicalKey: topic.canonicalKey,
        keywords: new Set(),
        source: boundPg ? "both" : "mysql",
      });
    }

    return pool;
  }

  /**
   * Check whether a proposed zone duplicates an existing PG or legacy MySQL public zone.
   *
   * @param {{
   *   title: string,
   *   keywords?: unknown[],
   *   excludePgZoneId?: string | null,
   *   excludeMysqlTopicId?: string | number | null,
   * }} input
   * @returns {Promise<DedupResult>}
   */
  async function check({ title, keywords = [], excludePgZoneId = null, excludeMysqlTopicId = null }) {
    const cleanTitle = typeof title === "string" ? title.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
    const key = canonicalZoneKey(cleanTitle);
    const legacyKey = canonicalZoneKey(sanitizeLegacyTopicTitle(cleanTitle));
    if (!key) {
      return { duplicated: false, level: "none", canonicalKey: "", exactMatch: null, semanticMatches: [] };
    }
    const skipPg = typeof excludePgZoneId === "string" ? excludePgZoneId.trim() : "";
    const skipMysql = normalizeMysqlTopicId(excludeMysqlTopicId);
    const pool = (await loadUnifiedPool()).filter((entry) => (
      !(skipPg && entry.pgZoneId === skipPg) && !(skipMysql && entry.mysqlTopicId === skipMysql)
    ));

    // Layer 1: Exact canonical-title match (checks both full canonical key and sanitized legacy key).
    const exactEntry = pool.find((entry) => entry.canonicalKey === key || (legacyKey && entry.canonicalKey === legacyKey));
    if (exactEntry) {
      const exactMatch = {
        pgZoneId: exactEntry.pgZoneId,
        mysqlTopicId: exactEntry.mysqlTopicId,
        title: exactEntry.title,
        canonicalKey: exactEntry.canonicalKey,
        score: 1,
        source: exactEntry.source,
      };
      return { duplicated: true, level: "exact", canonicalKey: key, exactMatch, semanticMatches: [exactMatch] };
    }

    // Layer 2: Semantic similarity (vector cosine when embedder exists + keyword/bigram similarity).
    const inputKeywords = foldedKeywordSet(keywords);
    const vectors = await vectorsFor([cleanTitle, ...pool.map((entry) => entry.title)]);
    const queryVec = vectors.get(cleanTitle) ?? null;

    /** @type {DedupMatch[]} */
    const semanticMatches = [];
    for (const entry of pool) {
      let score = bigramSimilarity(key, entry.canonicalKey);
      if (queryVec && vectors.has(entry.title)) {
        score = Math.max(score, cosineSimilarity(queryVec, /** @type {number[]} */ (vectors.get(entry.title))));
      }
      if (inputKeywords.size && entry.keywords.size) {
        const kwScore = keywordOverlap(inputKeywords, entry.keywords);
        if (kwScore >= 0.8) score = Math.max(score, kwScore);
      }
      if (score >= semanticThreshold) {
        semanticMatches.push({
          pgZoneId: entry.pgZoneId,
          mysqlTopicId: entry.mysqlTopicId,
          title: entry.title,
          canonicalKey: entry.canonicalKey,
          score: Math.round(score * 1000) / 1000,
          source: entry.source,
        });
      }
    }

    semanticMatches.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    const topSemantic = semanticMatches.slice(0, MAX_SEMANTIC_RESULTS);
    return {
      duplicated: topSemantic.length > 0,
      level: topSemantic.length > 0 ? "semantic" : "none",
      canonicalKey: key,
      exactMatch: null,
      semanticMatches: topSemantic,
    };
  }

  return { check, invalidateCache, loadMysqlTopics };
}
