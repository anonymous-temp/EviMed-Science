/**
 * Read-only projection of the team's published evidence into topic zones.
 * Both source topics must remain public; status checks run again on every detail read.
 * Matching is deliberately limited to the source's primary titles and the zone's explicit
 * keyword groups. A passing match is an association, never a quality or certainty rating.
 * The source owns all records. No card is copied into the retired native card producer.
 *
 * @module evidenceMysqlCards
 */
import { createHash } from "node:crypto";
import { EVIDENCE_ZONE_LIMITS } from "@evimed/domain";
import { EVIDENCE_ZONE_CARDS_MAX } from "./evidenceZoneCards.mjs";
import { normalizeEvidenceZoneLogoUrl } from "./evimedEvidenceZoneMedia.mjs";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_PARAGRAPHS = 500;
const MAX_REFERENCES = 500;
const SECTIONS = [
  ["coreConclusion", "核心结论"], ["guide", "指南与建议"],
  ["clinicalPoint", "临床要点"], ["practicalPoint", "实践要点"],
  ["dataSupport", "数据支持"], ["followUp", "随访"], ["evidenceBoundary", "证据边界"],
];
const PRIMARY_TEXT = "LOWER(CONCAT_WS(' ', c.title, i.name))";
const PUBLIC_JOINS = `FROM evidence_card c
  JOIN evidence_topic ct ON ct.id = c.topic_id
  JOIN (
    SELECT card_id, info_id FROM evidence_card_info_relation
    UNION
    SELECT id AS card_id, info_id FROM evidence_card WHERE info_id IS NOT NULL
  ) links ON links.card_id = c.id
  JOIN evidence_info i ON i.id = links.info_id
  JOIN evidence_topic it ON it.id = i.topic_id`;
const PUBLIC_FILTER = `c.status = 1 AND ct.is_pub = 0 AND ct.status = 1 AND ct.is_deleted = 0
  AND i.status = 1 AND i.is_deleted = 0
  AND it.is_pub = 0 AND it.status = 1 AND it.is_deleted = 0`;

/** @typedef {{ id: string, title: string, definition?: unknown }} CardZone */
/** @typedef {{ text: string, url: string | null }} CardParagraph */
/** @typedef {{ key: string, title: string, paragraphs: CardParagraph[] }} CardSection */
/** @typedef {{ query: (sql: string, values?: unknown[]) => Promise<any>, release: () => void }} ReadConnection */
/** @typedef {{ getConnection: () => Promise<ReadConnection>, end: () => Promise<void> }} ReadPool */

/** @param {unknown} value @returns {Record<string, any>} */
function object(value) { return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
/** @param {unknown} value @param {number} [max] */
function text(value, max = 20000) {
  return typeof value === "string" ? value.replace(/<\/?[a-zA-Z][^>]*>/g, "").trim().slice(0, max) : "";
}
/** @param {unknown} value */
function sourceUrl(value) {
  if (typeof value !== "string" || value.length > 4096 || [...value].some(character => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
/** Escape literal terms for MySQL's ICU regexp, with Latin identifier boundaries. @param {string} term */
function termPattern(term) {
  const literal = term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `${/^[a-z0-9]/i.test(term) ? "(^|[^a-z0-9_])" : ""}${literal}${/[a-z0-9]$/i.test(term) ? "($|[^a-z0-9_])" : ""}`;
}
/** @param {unknown} value @returns {string[]} */
function terms(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(item => text(item, EVIDENCE_ZONE_LIMITS.termChars)).filter(Boolean))];
}
/** @param {CardZone} zone */
function matchSpec(zone) {
  const definition = object(zone?.definition);
  if (!Array.isArray(definition.keywords) || !definition.keywords.length || definition.keywords.length > EVIDENCE_ZONE_LIMITS.keywordsMax) return null;
  const groups = definition.keywords.map(value => {
    const entry = object(value), label = text(entry.label, EVIDENCE_ZONE_LIMITS.termChars);
    const alternatives = terms([label, ...(Array.isArray(entry.terms) ? entry.terms : [])]);
    return { label, alternatives };
  });
  if (groups.some(group => !group.label || !group.alternatives.length || group.alternatives.length > EVIDENCE_ZONE_LIMITS.termsPerKeyword)) return null;
  const exclusions = terms(definition.excludeTerms);
  if (exclusions.length > EVIDENCE_ZONE_LIMITS.excludeTerms) return null;
  const conditions = groups.map(() => `REGEXP_LIKE(${PRIMARY_TEXT}, ?, 'c')`);
  const parameters = groups.map(group => group.alternatives.map(termPattern).map(pattern => `(${pattern})`).join("|"));
  if (exclusions.length) {
    conditions.push(`NOT REGEXP_LIKE(${PRIMARY_TEXT}, ?, 'c')`);
    parameters.push(exclusions.map(termPattern).map(pattern => `(${pattern})`).join("|"));
  }
  return { sql: conditions.join(" AND "), parameters, labels: groups.map(group => group.label) };
}

/** Only display fields enter the projection; PDF extracts, chart code, questions and identities never do. @param {unknown} raw */
function contentProjection(raw) {
  /** @type {CardSection[]} */ const sections = [];
  /** @type {Map<string, {url: string, label: string}>} */ const sources = new Map();
  let body = {}, available = false;
  const serialized = typeof raw === "string" ? raw : "";
  if (serialized && Buffer.byteLength(serialized, "utf8") <= MAX_BODY_BYTES) {
    try { body = object(JSON.parse(serialized)); available = Object.keys(body).length > 0; }
    catch {
      // Plain legacy prose remains readable; a malformed JSON envelope is not rendered as source text.
      if (!/^\s*[{[]/u.test(serialized)) {
        const value = text(serialized);
        if (value) sections.push({ key: "content", title: "证据内容", paragraphs: [{ text: value, url: null }] });
        available = Boolean(value);
      }
    }
  }
  const remember = (/** @type {string | null} */ url, /** @type {string} */ label = "") => {
    if (!url) return;
    const previous = sources.get(url);
    if (previous && label) previous.label = label;
    else if (!previous && sources.size < MAX_REFERENCES) sources.set(url, { url, label: label || `来源 ${sources.size + 1}` });
  };
  let remaining = MAX_PARAGRAPHS;
  for (const [key, label] of SECTIONS) {
    const values = body[key];
    if (!Array.isArray(values)) continue;
    /** @type {CardParagraph[]} */ const paragraphs = [];
    for (const value of values) {
      if (remaining <= 0) break;
      const entry = object(value);
      if (Array.isArray(entry.item)) {
        const subtitle = text(entry.subtitle, 500);
        if (subtitle) { paragraphs.push({ text: subtitle, url: null }); remaining -= 1; }
        for (const nested of entry.item) {
          if (remaining <= 0) break;
          const item = object(nested), valueText = text(item.content);
          if (valueText) {
            const url = sourceUrl(item.url);
            paragraphs.push({ text: valueText, url }); remember(url); remaining -= 1;
          }
        }
      } else {
        const valueText = text(entry.content);
        if (valueText) {
          const url = sourceUrl(entry.url);
          paragraphs.push({ text: valueText, url }); remember(url); remaining -= 1;
        }
      }
    }
    if (paragraphs.length) sections.push({ key, title: label, paragraphs });
  }
  for (const value of Array.isArray(body.reference) ? body.reference.slice(0, MAX_REFERENCES) : []) {
    const entry = object(value);
    remember(sourceUrl(entry.url), text(entry.title, 500));
  }
  return { sections, sources: [...sources.values()], contentAvailable: available && (sections.length > 0 || sources.size > 0) };
}

/** The source DATETIME is read as a string; do not pretend its unspecified zone is UTC. @param {unknown} value */
function dateValue(value) {
  if (value instanceof Date) return value.toISOString();
  const string = typeof value === "string" ? value : "";
  return /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(string) ? string.replace(" ", "T") : null;
}
/** @param {any} row @param {CardZone} zone @param {string[]} labels */
function project(row, zone, labels) {
  if (typeof row.id === "number" && !Number.isSafeInteger(row.id)) return null;
  const id = String(row.id ?? ""), title = text(row.title, 512);
  if (!/^\d{1,20}$/.test(id) || !title) return null;
  const content = contentProjection(row.info);
  const suppliedConclusion = text(row.core_conclusion);
  const conclusion = suppliedConclusion || content.sections.find(section => section.key === "coreConclusion")?.paragraphs.map(paragraph => paragraph.text).join("\n") || "";
  if (!content.sections.length && conclusion) content.sections.push({ key: "coreConclusion", title: "核心结论", paragraphs: [{ text: conclusion, url: null }] });
  const version = createHash("sha256").update(JSON.stringify([id, title, suppliedConclusion, row.info ?? null, row.info_updated_at ?? null])).digest("hex");
  /** @type {import('./evidenceZoneCards.mjs').TopicCard} */ const card = {
    provider: "evimed-mysql", id, version, updatedAt: dateValue(row.info_updated_at ?? row.create_time),
    status: "current", title, conclusion, certainty: null,
    producer: { name: "EviMed 证据库", kind: "external" }, sourceCount: content.sources.length,
    detail: { kind: "inline", href: `/app/frontier/zones/${encodeURIComponent(zone.id)}/source-cards/${id}` },
  };
  return { card, ...content, matchedTerms: labels };
}

const MAX_TOPICS_PAGE = 1000;
const POSITIVE_INT_ID = /^[1-9]\d{0,19}$/;
const NON_NEGATIVE_INT_ID = /^\d{1,20}$/;

/** @param {unknown} value @returns {string | null} */
function positiveId(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return POSITIVE_INT_ID.test(trimmed) ? trimmed : null;
}

/** @param {unknown} value @returns {string} */
function nonNegativeId(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? String(value) : "0";
  if (typeof value === "string" && NON_NEGATIVE_INT_ID.test(value.trim())) return value.trim();
  return "0";
}

/**
 * @param {{pool: ReadPool}} options
 * @returns {{
 *   list: (zone: CardZone, options?: {limit?: number}) => Promise<import('./evidenceZoneCards.mjs').TopicCard[]>,
 *   detail: (zone: CardZone, id: string) => Promise<ReturnType<typeof project>>,
 *   listByTopicId: (zone: CardZone, mysqlTopicId: string | number, options?: {limit?: number}) => Promise<import('./evidenceZoneCards.mjs').TopicCard[]>,
 *   detailByTopicId: (zone: CardZone, mysqlTopicId: string | number, id: string) => Promise<ReturnType<typeof project>>,
 *   listPublicTopics: (options?: {afterId?: string | number, limit?: number}) => Promise<Array<{id: string, title: string, description: string, createdAt: string | null, updatedAt: string | null}>>,
 *   close: () => Promise<void>
 * }}
 */
export function createEvidenceMysqlCards({ pool }) {
  /** @template T @param {(connection: ReadConnection) => Promise<T>} work @returns {Promise<T>} */
  async function withReadOnlyConnection(work) {
    const connection = await pool.getConnection();
    try {
      await connection.query("SET SESSION TRANSACTION READ ONLY");
      await connection.query("SET SESSION MAX_EXECUTION_TIME=5000");
      return await work(connection);
    } finally { connection.release(); }
  }

  /** @param {unknown} limit @param {number} fallback @param {number} [max] */
  function boundedLimit(limit, fallback, max = EVIDENCE_ZONE_CARDS_MAX) {
    const parsed = Math.trunc(Number(limit));
    return Math.max(1, Math.min(max, Number.isNaN(parsed) || parsed === 0 ? fallback : parsed));
  }

  async function read(/** @type {CardZone} */ zone, /** @type {number} */ limit, /** @type {string | null} */ id = null) {
    const spec = matchSpec(zone);
    if (!spec) return [];
    return withReadOnlyConnection(async (connection) => {
      const [rows] = await connection.query(`SELECT CAST(c.id AS CHAR) AS id, c.title,
        CASE WHEN OCTET_LENGTH(c.info) <= ${MAX_BODY_BYTES} THEN c.info ELSE NULL END AS info,
        LEFT(c.core_conclusion, 20000) AS core_conclusion, c.create_time, MAX(i.update_time) AS info_updated_at
        ${PUBLIC_JOINS}
        WHERE ${PUBLIC_FILTER} AND ${spec.sql}${id ? " AND c.id = ?" : ""}
        GROUP BY c.id ORDER BY c.create_time DESC, c.id DESC LIMIT ?`, [...spec.parameters, ...(id ? [id] : []), limit]);
      const projected = (Array.isArray(rows) ? rows : []).map(row => project(row, zone, spec.labels)).filter(Boolean);
      // SQL groups at the source; retaining this check protects the public identity if a driver fixture duplicates a row.
      return [...new Map(projected.map(value => [value.card.id, value])).values()];
    });
  }

  async function readByTopicId(
    /** @type {CardZone} */ zone,
    /** @type {string} */ mysqlTopicId,
    /** @type {number} */ limit,
    /** @type {string | null} */ id = null,
  ) {
    return withReadOnlyConnection(async (connection) => {
      const [rows] = await connection.query(`SELECT CAST(c.id AS CHAR) AS id, c.title,
        CASE WHEN OCTET_LENGTH(c.info) <= ${MAX_BODY_BYTES} THEN c.info ELSE NULL END AS info,
        LEFT(c.core_conclusion, 20000) AS core_conclusion, c.create_time, MAX(i.update_time) AS info_updated_at
        ${PUBLIC_JOINS}
        WHERE ${PUBLIC_FILTER} AND (c.topic_id = ? OR i.topic_id = ?)${id ? " AND c.id = ?" : ""}
        GROUP BY c.id ORDER BY c.create_time DESC, c.id DESC LIMIT ?`, [mysqlTopicId, mysqlTopicId, ...(id ? [id] : []), limit]);
      const projected = (Array.isArray(rows) ? rows : []).map(row => project(row, zone, [])).filter(Boolean);
      return [...new Map(projected.map(value => [value.card.id, value])).values()];
    });
  }

  return {
    async list(zone, { limit = 3 } = {}) {
      const bound = boundedLimit(limit, 3);
      return (await read(zone, bound)).slice(0, bound).map(value => value.card);
    },
    async detail(zone, id) {
      if (!/^\d{1,20}$/.test(id)) return null;
      return (await read(zone, 1, id))[0] ?? null;
    },
    async listByTopicId(zone, mysqlTopicId, { limit = 20 } = {}) {
      const topicId = positiveId(mysqlTopicId);
      if (!topicId) return [];
      const bound = boundedLimit(limit, 20);
      return (await readByTopicId(zone, topicId, bound)).slice(0, bound).map(value => value.card);
    },
    async detailByTopicId(zone, mysqlTopicId, id) {
      const topicId = positiveId(mysqlTopicId);
      if (!topicId || typeof id !== "string" || !/^\d{1,20}$/.test(id)) return null;
      return (await readByTopicId(zone, topicId, 1, id))[0] ?? null;
    },
    async listPublicTopics({ afterId = 0, limit = 500 } = {}) {
      const cursor = nonNegativeId(afterId);
      const bound = boundedLimit(limit, 500, MAX_TOPICS_PAGE);
      return withReadOnlyConnection(async (connection) => {
        const [rows] = await connection.query(`SELECT CAST(id AS CHAR) AS id, title, \`describe\` AS description, logo,
          create_time, update_time
          FROM evidence_topic
          WHERE id != 1 AND id > ? AND is_deleted = 0 AND status = 1 AND is_pub = 0
            AND title IS NOT NULL AND title <> ''
          ORDER BY id ASC LIMIT ?`, [cursor, bound]);
        const topics = [];
        for (const row of Array.isArray(rows) ? rows : []) {
          if (typeof row?.id === "number" && !Number.isSafeInteger(row.id)) continue;
          const topicId = positiveId(row?.id);
          const title = text(row?.title, 512);
          if (!topicId || !title) continue;
          const logoUrl = normalizeEvidenceZoneLogoUrl(row?.logo);
          topics.push({
            id: topicId,
            title,
            description: text(row?.description, 2000),
            ...(logoUrl ? { logoUrl } : {}),
            createdAt: dateValue(row?.create_time),
            updatedAt: dateValue(row?.update_time),
          });
        }
        return topics;
      });
    },
    async close() { await pool.end(); },
  };
}
