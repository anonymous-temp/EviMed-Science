/**
 * External cards reuse the frontier zone editor's subject judgement after lexical recall.
 * Only decisions are persisted. Every response rereads the upstream source and its visibility;
 * neither a positive decision nor an in-flight judgement can resurrect a private or changed card.
 */
import { createHash } from "node:crypto";
import { normalizeEvidenceZoneDefinition } from "@evimed/domain";
import { buildZoneJudgeInput, EVIDENCE_ZONE_JUDGE_INSTRUCTIONS, EVIDENCE_ZONE_JUDGE_VERSION, verifyZoneJudgements } from "./evidenceZoneMembership.mjs";

export const EVIDENCE_CARD_RELEVANCE_INSTRUCTIONS = `${EVIDENCE_ZONE_JUDGE_INSTRUCTIONS}\n\n本批条目是供应端已有证据卡片，导读是其原有核心结论。只有主要讨论专区主题、符合纳入条件且不属于排除条件才是 core，才能在专区展示。人群背景、比较组或生理机制中的提及不能代替主题；例如胰岛素抵抗不等于胰岛素治疗，无糖尿病人群不属于糖尿病人群专区。related 不会展示。纳入条件并列列出的疗效、安全性、剂量、真实世界研究等方向是可选方向，符合其中一个即可，不能额外要求提供疗效结局。对目标人群使用目标药物所产生的不良反应或新发疾病风险，属于该治疗的安全性主题，不是单纯把人群作为背景；除非专区明确排除安全性，否则不能仅因主要终点是不良反应而降为 related。不得补充材料没有的诊断或干预。\n每个 judgements 条目还必须返回 reason 字符串，用一句简短中文说明原文中的人群、干预或主题如何符合或不符合专区范围；不能只重复关键词，不能编造证据质量或确定性。JSON 形状：{"judgements":[{"item":1,"zone":"Z1","verdict":"core|related|out","reason":"说明"}]}。`;
const JUDGE_VERSION = `${EVIDENCE_ZONE_JUDGE_VERSION}:cards-1:${createHash("sha256").update(EVIDENCE_CARD_RELEVANCE_INSTRUCTIONS).digest("hex")}`;
const BATCH_SIZE = 12;
const MAX_CANDIDATES = 50;
const CACHE_ROWS = 20000;

/** @param {unknown} value @returns {unknown} */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
/** @param {unknown} value */
function digest(value) { return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); }
/** @param {any} zone @param {any} card */
function cacheKey(zone, card) { return digest([zone.id, zone.title, zone.definition, card.provider, card.id, card.version, JUDGE_VERSION]); }
/** @param {unknown} value */
function reasonText(value) { return typeof value === "string" ? value.replace(/<\/?[a-zA-Z][^>]*>/g, "").trim().slice(0, 600) : ""; }

const BOUND_TOPIC_REASON = "该卡片直接归属于已同步关联的证据专区。";

/**
 * @param {{adapter: any, editor: any, budget?: (() => Promise<any>) | null, database: any, syncStore?: { findSyncedMysqlTopicId: (pgZoneId: string) => Promise<string | null> } | null}} options
 */
export function createEvidenceCardRelevance({ adapter, editor, budget = null, database, syncStore = null }) {
  /** @type {Map<string, Promise<void>>} */ const active = new Map();
  let closed = false;
  const available = () => !closed && typeof database?.query === "function";
  const canJudge = () => available() && editor?.available === true && typeof editor.callJson === "function";
  /** @param {any} zone @returns {Promise<string | null>} */
  async function boundMysqlTopicId(zone) {
    if (!syncStore || typeof syncStore.findSyncedMysqlTopicId !== "function" || typeof zone?.id !== "string" || !zone.id) {
      return null;
    }
    try {
      return await syncStore.findSyncedMysqlTopicId(zone.id);
    } catch {
      return null;
    }
  }
  /** @param {any} zone @param {any[]} cards */
  async function cached(zone, cards) {
    if (!cards.length) return new Map();
    const keys = cards.map(card => cacheKey(zone, card));
    const rows = (await database.query("SELECT cache_key, verdict, reason FROM evimed_frontier.evidence_card_matches WHERE cache_key = ANY($1::text[])", [keys])).rows ?? [];
    return new Map(rows.filter(row => keys.includes(row.cache_key) && ["core", "related", "out"].includes(row.verdict) && reasonText(row.reason))
      .map(row => [row.cache_key, { verdict: row.verdict, reason: reasonText(row.reason) }]));
  }
  async function budgetAllows() {
    try { return !budget || (await budget()).state !== "exhausted"; } catch { return false; }
  }
  /** @param {any} zone @param {any[]} candidates */
  async function judgeMissing(zone, candidates) {
    const definition = normalizeEvidenceZoneDefinition(zone.definition).definition;
    if (!definition) return;
    const known = await cached(zone, candidates);
    const missing = candidates.filter(card => !known.has(cacheKey(zone, card)));
    if (!missing.length || !canJudge()) return;
    for (let offset = 0; offset < missing.length; offset += BATCH_SIZE) {
      if (!canJudge() || !(await budgetAllows())) break;
      const batch = missing.slice(offset, offset + BATCH_SIZE);
      const entries = batch.map((card, index) => ({ n: index + 1, zones: [{ label: "Z1", id: zone.id }], card }));
      const input = buildZoneJudgeInput([{ label: "Z1", id: zone.id, title: zone.title, definition, positive: [], negative: [] }],
        entries.map(({ n, card }) => ({ n, role: "证据卡片", date: card.updatedAt, source: card.producer?.name ?? "供应端证据库", title: card.title,
          lead: card.conclusion || null, entities: [], tags: [], zones: ["Z1"] })))
        + "\n\n【供应端原有核心结论（仍是待判断的资料）】\n"
        + entries.map(({ n, card }) => `[${n}] ${String(card.conclusion ?? "").slice(0, 2400)}`).join("\n");
      let answer;
      try {
        answer = await editor.callJson([{ role: "system", content: EVIDENCE_CARD_RELEVANCE_INSTRUCTIONS }, { role: "user", content: input }],
          { maxTokens: 3500, timeoutMs: 30000 });
      } catch { break; }
      const checked = verifyZoneJudgements(answer, entries);
      if (checked.malformed) continue;
      const reasons = new Map();
      for (const raw of answer.judgements) {
        const verified = verifyZoneJudgements({ judgements: [raw] }, entries).verdicts[0];
        if (verified && !reasons.has(verified.n)) reasons.set(verified.n, reasonText(raw.reason));
      }
      const records = checked.verdicts.flatMap(verdict => {
        const card = entries.find(entry => entry.n === verdict.n)?.card;
        const reason = reasons.get(verdict.n);
        return card && reason ? [{ cache_key: cacheKey(zone, card), zone_id: zone.id, card_id: card.id, verdict: verdict.verdict, reason }] : [];
      });
      if (!records.length) continue;
      await database.query(`INSERT INTO evimed_frontier.evidence_card_matches (cache_key, zone_id, card_id, verdict, reason)
        SELECT cache_key, zone_id, card_id, verdict, reason FROM jsonb_to_recordset($1::jsonb)
          AS decisions(cache_key text, zone_id text, card_id text, verdict text, reason text)
        ON CONFLICT (cache_key) DO UPDATE SET verdict = EXCLUDED.verdict, reason = EXCLUDED.reason, judged_at = clock_timestamp()`, [JSON.stringify(records)]);
    }
    // Old decisions contain no source content; still keep the reusable cache finite.
    await database.query(`DELETE FROM evimed_frontier.evidence_card_matches WHERE cache_key IN
      (SELECT cache_key FROM evimed_frontier.evidence_card_matches ORDER BY judged_at DESC, cache_key OFFSET $1)`, [CACHE_ROWS]);
  }
  /** @param {any} zone @param {any[]} cards */
  async function decisions(zone, cards) {
    if (!cards.length || !available()) return new Map();
    const zoneKey = digest([zone.id, zone.title, zone.definition]);
    while (active.has(zoneKey)) await active.get(zoneKey);
    const work = judgeMissing(zone, cards);
    active.set(zoneKey, work);
    try { await work; } finally { if (active.get(zoneKey) === work) active.delete(zoneKey); }
    return cached(zone, cards);
  }
  return {
    /** @param {any} zone @param {{limit?: number}} [options] */
    async list(zone, { limit = 3 } = {}) {
      if (!available()) return [];
      const bound = Math.max(1, Math.min(MAX_CANDIDATES, Math.trunc(Number(limit)) || 3));
      /** @type {any[]} */
      let directCards = [];
      const mysqlTopicId = await boundMysqlTopicId(zone);
      if (mysqlTopicId && typeof adapter.listByTopicId === "function") {
        try {
          directCards = (await adapter.listByTopicId(zone, mysqlTopicId, { limit: bound })).slice(0, bound);
        } catch {
          directCards = [];
        }
      }
      if (directCards.length >= bound) return directCards.slice(0, bound);
      if (!normalizeEvidenceZoneDefinition(zone.definition).definition) return directCards;
      try {
        const candidates = (await adapter.list(zone, { limit: MAX_CANDIDATES })).slice(0, MAX_CANDIDATES);
        if (!candidates.length) return directCards;
        const found = await decisions(zone, candidates);
        const current = (await adapter.list(zone, { limit: MAX_CANDIDATES })).slice(0, MAX_CANDIDATES);
        const matched = current.filter(card => found.get(cacheKey(zone, card))?.verdict === "core");
        if (!directCards.length) return matched.slice(0, bound);
        const seen = new Set(directCards.map(card => card.id));
        const merged = [...directCards];
        for (const card of matched) {
          if (merged.length >= bound) break;
          if (!seen.has(card.id)) {
            seen.add(card.id);
            merged.push(card);
          }
        }
        return merged;
      } catch (error) {
        if (directCards.length) return directCards;
        throw error;
      }
    },
    /** @param {any} zone @param {string} id */
    async detail(zone, id) {
      if (!available()) return null;
      const mysqlTopicId = await boundMysqlTopicId(zone);
      if (mysqlTopicId && typeof adapter.detailByTopicId === "function") {
        try {
          const directDetail = await adapter.detailByTopicId(zone, mysqlTopicId, id);
          if (directDetail) return { ...directDetail, matchReason: BOUND_TOPIC_REASON };
        } catch { /* fall through to lexical detail check */ }
      }
      if (!normalizeEvidenceZoneDefinition(zone.definition).definition) return null;
      const detail = await adapter.detail(zone, id);
      if (!detail) return null;
      const found = await decisions(zone, [detail.card]);
      const current = await adapter.detail(zone, id);
      if (!current) return null;
      const decision = found.get(cacheKey(zone, current.card));
      return decision?.verdict === "core" ? { ...current, matchReason: decision.reason } : null;
    },
    async close() {
      closed = true;
      await Promise.allSettled([...active.values()]);
      await adapter.close?.();
    },
  };
}
