import { randomUUID, createHash } from "node:crypto";
import { canonicalJson, doiOf } from "@evimed/domain";
import { identifierKeys } from "@evimed/domain/entity-keys";
import { HttpError } from "./security.mjs";
import { productId, productPayload } from "./productPersistence.mjs";

export const EVIDENCE_ZONE_PACKAGE_KIND = "evidence-zone-package";
export const EVIDENCE_ZONE_PACKAGE_LIMITS = Object.freeze({ itemIds: 100, cardIds: 50, collectedItems: 500, collectedCards: 100, summaryChars: 1000 });
const KIND = EVIDENCE_ZONE_PACKAGE_KIND;
const selectionMethod = Object.freeze({ id: "zone-material-selection", version: 1 });
// Only identifiers supplied in Frontier's registry field participate in the index.
/** @param {unknown} values @returns {string[]} */
function suppliedRegistrations(values) {
  if (!Array.isArray(values)) return [];
  const registryIds = values.filter(value => typeof value === "string");
  return identifierKeys({ registryIds }).map(key => key.slice(4).replace(/^CHICTR/, "ChiCTR"));
}
const invalid = (message) => new HttpError(400, "evidence_package_invalid", message);
const missing = () => new HttpError(404, "evidence_package_not_found", "The evidence package is not available.");
// JSONB preserves values and array order, but not object insertion order.
const snapshotDigest = snapshot => createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
/** @param {unknown} value @returns {value is Record<string,any>} */
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
/** @param {unknown} value @param {number} max */
const text = (value, max) => typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max) : "";
/** @param {unknown} value */
function userId(value) {
  if (!record(value) || typeof value.id !== "string" || !value.id.trim()) throw new HttpError(401, "unauthorized", "Sign in to read evidence packages.");
  return productId(value.id, "user");
}
/** @param {unknown} value @param {string} field @param {number} max */
function requiredText(value, field, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw invalid(`${field} is required and must be at most ${max} characters.`);
  return text(value, max);
}
/** @param {unknown} value @param {string} field @param {number} max */
function ids(value, field, max) {
  if (!Array.isArray(value) || value.length > max) throw invalid(`${field} must be an explicit list of at most ${max} identifiers.`);
  return [...new Set(value.map(id => productId(id, field)))];
}
/** @param {unknown} value */
function moment(value) { return typeof value === "string" && value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null; }
/** @param {unknown} value */
function count(value) { return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null; }
/** @param {unknown} value */
function externalUrl(value) {
  if (typeof value !== "string" || value.length > 4096 || /[\p{Cc}\s\\]/u.test(value)) return null;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}
/** @param {unknown} value */
function readerHref(value) {
  if (typeof value !== "string" || !value.startsWith("/app/") || /[\p{Cc}\s\\]/u.test(value) || value.length > 4096) return null;
  try { const url = new URL(value, "https://evimed.invalid"); return url.origin === "https://evimed.invalid" && url.pathname.startsWith("/app/") ? url.pathname + url.search + url.hash : null; } catch { return null; }
}
/** @param {any} row @param {string} zoneId */
function checkZone(row, zoneId) {
  if (!record(row) || (row.zoneId != null && row.zoneId !== zoneId)
    || (Array.isArray(row.zones) && row.zones.length && !row.zones.some(zone => zone?.id === zoneId))) {
    throw invalid("The supplied material does not belong to the authorized zone.");
  }
}
/** @param {any} card */
export function evidenceZonePackageCardKey(card) { return `${productId(card?.provider, "card provider")}:${productId(card?.id, "card id")}`; }

/** Validate the selection against one authorized collection before generating or persisting metadata.
 * @param {any} user @param {{zone:any,items:any[],cards:any[]}} material @param {any} selection
 * @param {{allowEmpty?:boolean}} [options] */
export function validateEvidenceZonePackageSelection(user, { zone, items, cards }, selection, { allowEmpty = false } = {}) {
  userId(user);
  const zoneId = productId(zone?.id, "zone");
  if (!record(selection)) throw invalid("An explicit material selection is required.");
  const itemIds = ids(selection.itemIds, "itemIds", EVIDENCE_ZONE_PACKAGE_LIMITS.itemIds);
  const cardIds = ids(selection.cardIds, "cardIds", EVIDENCE_ZONE_PACKAGE_LIMITS.cardIds);
  if (!allowEmpty && !itemIds.length && !cardIds.length) throw invalid("Select at least one readable item or card.");
  if (!Array.isArray(items) || items.length > EVIDENCE_ZONE_PACKAGE_LIMITS.collectedItems || !Array.isArray(cards) || cards.length > EVIDENCE_ZONE_PACKAGE_LIMITS.collectedCards) throw invalid("The collected material exceeds the package boundary.");
  for (const row of [...items, ...cards]) checkZone(row, zoneId);
  const itemMap = new Map(items.map(item => [productId(item.id, "item"), item]));
  const cardMap = new Map(cards.map(card => [evidenceZonePackageCardKey(card), card]));
  if (itemIds.some(id => !itemMap.has(id)) || cardIds.some(id => !cardMap.has(id))) throw invalid("The selection contains material outside the readable collection.");
  return { itemIds, cardIds, itemMap, cardMap };
}
/** @param {any} item */
function itemSnapshot(item) {
  const id = productId(item.id, "item");
  const doi = typeof item.doi === "string" && !/\p{Cc}/u.test(item.doi) ? doiOf(item.doi) : null;
  const pmid = typeof item.pmid === "string" ? item.pmid.trim() : "";
  return {
    id, title: requiredText(item.title, "item title", 2000), summary: text(item.summary, EVIDENCE_ZONE_PACKAGE_LIMITS.summaryChars),
    summaryTruncated: typeof item.summary === "string" && item.summary.length > EVIDENCE_ZONE_PACKAGE_LIMITS.summaryChars,
    readerHref: `/app/frontier/items/${encodeURIComponent(id)}`,
    source: { id: text(item.source?.id, 200), name: text(item.source?.name, 300), homepage: externalUrl(item.source?.homepage), url: externalUrl(item.url) },
    doi, pmid: /^[1-9]\d{0,9}$/.test(pmid) ? pmid : null, registryIds: suppliedRegistrations(item.registryIds),
    publishedAt: moment(item.publishedAt),
  };
}
/** Index the mentions in selected reports only. One report can mention several registrations.
 * @param {ReturnType<typeof itemSnapshot>[]} items */
function registrationSources(items) {
  /** @type {Map<string, string[]>} */
  const byId = new Map();
  for (const item of items) {
    for (const id of item.registryIds) {
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(item.id);
    }
  }
  return Array.from(byId, ([registryId, itemIds]) => ({ registryId, itemIds })).filter(row => row.itemIds.length > 1);
}
/** @param {any} card */
function cardSnapshot(card) {
  return {
    key: evidenceZonePackageCardKey(card), provider: card.provider, id: card.id,
    title: requiredText(card.title, "card title", 2000), summary: text(card.conclusion, EVIDENCE_ZONE_PACKAGE_LIMITS.summaryChars),
    summaryTruncated: typeof card.conclusion === "string" && card.conclusion.length > EVIDENCE_ZONE_PACKAGE_LIMITS.summaryChars,
    version: text(card.version, 200), updatedAt: moment(card.updatedAt), status: text(card.status, 100),
    producer: { name: text(card.producer?.name, 300), kind: text(card.producer?.kind, 100) }, sourceCount: count(card.sourceCount),
    certainty: record(card.certainty) ? { scheme: text(card.certainty.scheme, 100), level: text(card.certainty.level, 100), labelZh: text(card.certainty.labelZh, 100) } : null,
    readerHref: card.detail?.kind === "inline" ? readerHref(card.detail.href) : null,
    url: card.detail?.kind === "link" ? externalUrl(card.detail.url) : null,
  };
}
/** Escaped prose cannot manufacture headings, links, HTML or an image in an export. @param {unknown} value */
function md(value) { return text(value, 10_000).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\\`*_{}[\]()#+.!|~-]/g, "\\$&"); }
/** @param {string | null} href @param {string} label */
const mdLink = (href, label) => href ? `[${label}](<${href.replace(/[<>()"`\s]/g, value => encodeURIComponent(value))}>)` : "";
/** @param {any} snapshot */
function markdown(snapshot) {
  const lines = [
    `# ${md(snapshot.zone.title)} · 证据包`, "", `- 版本：${md(snapshot.version)}`, `- 生成时间：${snapshot.generatedAt}`,
    `- 数据截至：${snapshot.dataCutoff}`, `- 用途：${md(snapshot.purpose)}`, `- 范围：${md(snapshot.scope)}`,
    ...(snapshot.method ? [`- 整理方法：所选材料的摘要与来源（v${snapshot.method.version}）`] : []), "",
    "仅包含本次有权读取的专区材料中明确选中的记录与摘要。不是完整检索或系统评价；证据卡片不替代原始研究。", "",
    `收集范围：${md(snapshot.coverage.window)}；资讯 ${snapshot.coverage.items.selected}/${snapshot.coverage.items.available} 条，证据卡片 ${snapshot.coverage.cards.selected}/${snapshot.coverage.cards.available} 张。`,
    snapshot.coverage.truncated ? "收集存在数量上限、未读取续页或未知完整性；未纳入材料不代表不存在。" : "本次收集范围已读取完毕，不表示覆盖专区之外的证据。",
    `未选择的已收集资讯：${snapshot.selection.excludedItemIds.map(md).join("、") || "无"}。`,
    `未选择的已收集卡片：${snapshot.selection.excludedCardIds.map(md).join("、") || "无"}。`, "",
  ];
  if (snapshot.registrationSources?.length) {
    const itemNumbers = new Map(snapshot.items.map((item, index) => [item.id, index + 1]));
    lines.push("## 多条资讯提及的登记号", "");
    for (const entry of snapshot.registrationSources) {
      const reports = entry.itemIds.map(id => `资讯 ${itemNumbers.get(id)}`);
      lines.push(`- ${md(entry.registryId)}：${reports.join("、")}`);
    }
    lines.push("");
  }
  lines.push("## 资讯", "");
  for (const [index, item] of snapshot.items.entries()) {
    lines.push(`### ${index + 1}. ${md(item.title)}`, "", md(item.summary) || "暂无摘要。", "",
      `来源：${md(item.source.name) || "未提供"}；发布日期：${item.publishedAt ?? "未提供"}。`,
      [mdLink(item.readerHref, "查看资讯"), mdLink(item.source.url, "来源页面")].filter(Boolean).join(" · "), "");
    if (item.doi || item.pmid) lines.push(`DOI：${md(item.doi) || "未提供"}；PMID：${md(item.pmid) || "未提供"}。`, "");
    if (snapshot.method && item.registryIds.length) lines.push(`登记号：${item.registryIds.map(md).join("、")}。`, "");
    if (item.summaryTruncated) lines.push("摘要已按导出长度上限截取。", "");
  }
  lines.push("## 证据卡片", "");
  for (const [index, card] of snapshot.cards.entries()) {
    lines.push(`### ${index + 1}. ${md(card.title)}`, "", md(card.summary) || "暂无摘要。", "",
      `提供方：${md(card.producer.name) || md(card.provider)}；卡片版本：${md(card.version) || "未提供"}；更新时间：${card.updatedAt ?? "未提供"}。`,
      [mdLink(card.readerHref, "查看卡片"), mdLink(card.url, "提供方页面")].filter(Boolean).join(" · "), "");
    if (card.summaryTruncated) lines.push("摘要已按导出长度上限截取。", "");
  }
  return `${lines.join("\n").trim()}\n`;
}
/** @param {any} snapshot */
function header(snapshot) {
  return { id: snapshot.id, version: snapshot.version, zoneId: snapshot.zone.id, zoneTitle: snapshot.zone.title, purpose: snapshot.purpose,
    scope: snapshot.scope, generatedAt: snapshot.generatedAt, dataCutoff: snapshot.dataCutoff,
    itemCount: snapshot.items.length, cardCount: snapshot.cards.length, truncated: snapshot.coverage.truncated };
}

/** Immutable, account-owned selections of already-authorized material. Routes recheck current zone visibility before every call.
 * No method here fetches sources, interprets the purpose as an instruction or estimates study identity.
 * @param {{documents: any, now?: () => Date}} options
 */
export function createEvidenceZonePackages({ documents, now = () => new Date() }) {
  /** @param {any} user @param {string} zoneId */
  async function list(user, zoneId) {
    const ownerId = userId(user); productId(zoneId, "zone");
    const page = await documents.list(ownerId, KIND, { limit: 100, filter: { ownerId, zoneId }, fields: { ownerId: true, zoneId: true, header: true } });
    return { zoneId, versions: page.items.filter(row => row.payload?.ownerId === ownerId && row.payload?.zoneId === zoneId && row.payload?.header?.zoneId === zoneId)
      .map(row => structuredClone(row.payload.header)), nextCursor: page.nextCursor ?? null };
  }
  /** @param {any} user @param {any} snapshot */
  async function response(user, snapshot) {
    const versions = await list(user, snapshot.zone.id);
    return { package: structuredClone(snapshot), exports: { markdown: markdown(snapshot), json: `${JSON.stringify(snapshot, null, 2)}\n` }, versions: versions.versions, nextCursor: versions.nextCursor };
  }
  /** @param {any} user @param {{zone: any, items: any[], cards: any[], coverage?: any}} material @param {unknown} selection */
  async function create(user, { zone, items, cards, coverage = {} }, selection) {
    const ownerId = userId(user); const zoneId = productId(zone?.id, "zone");
    if (!record(selection) || Object.keys(selection).some(key => !["purpose", "scope", "itemIds", "cardIds"].includes(key))) throw invalid("An explicit purpose, scope and material selection are required.");
    const purpose = requiredText(selection.purpose, "purpose", 500), scope = requiredText(selection.scope, "scope", 2000);
    const { itemIds, cardIds, itemMap, cardMap } = validateEvidenceZonePackageSelection(user, { zone, items, cards }, selection);
    const generatedAt = now().toISOString();
    const dataCutoff = moment(coverage?.dataCutoff) ?? generatedAt;
    if (dataCutoff > generatedAt) throw invalid("The collection cutoff cannot be after package creation.");
    const packageId = `ezpkg_${randomUUID()}`;
    const selectedItems = itemIds.map(id => itemSnapshot(itemMap.get(id))), selectedCards = cardIds.map(id => cardSnapshot(cardMap.get(id)));
    const itemLimit = count(coverage?.itemLimit), cardLimit = count(coverage?.cardLimit), itemTotal = count(coverage?.itemTotal);
    const itemHasMore = typeof coverage?.itemHasMore === "boolean" ? coverage.itemHasMore : null;
    const cardHasMore = typeof coverage?.cardHasMore === "boolean" ? coverage.cardHasMore : null;
    const snapshot = {
      schemaVersion: 2, method: selectionMethod, id: packageId, version: `${generatedAt}/${packageId.slice(-12)}`, generatedAt, dataCutoff,
      zone: { id: zoneId, title: requiredText(zone.title, "zone title", 2000), slug: text(zone.slug, 200) || null, readerHref: `/app/frontier/zones/${encodeURIComponent(zoneId)}` },
      purpose, scope,
      coverage: { basis: "authorized-zone-collection", window: text(coverage?.window, 100) || "current-collection",
        items: { available: itemMap.size, selected: selectedItems.length, limit: itemLimit, total: itemTotal, hasMore: itemHasMore },
        cards: { available: cardMap.size, selected: selectedCards.length, limit: cardLimit, hasMore: cardHasMore },
        truncated: itemHasMore !== false || cardHasMore !== false || (itemTotal !== null && itemTotal > itemMap.size),
      },
      selection: { itemIds, cardIds, excludedItemIds: [...itemMap.keys()].filter(id => !itemIds.includes(id)), excludedCardIds: [...cardMap.keys()].filter(id => !cardIds.includes(id)) },
      items: selectedItems, cards: selectedCards, registrationSources: registrationSources(selectedItems),
    };
    const digest = snapshotDigest(snapshot);
    const payload = { ownerId, zoneId, header: header(snapshot), snapshot, digest };
    productPayload(payload);
    // Zero is an atomic create, never an overwrite. UUID identities do not race on a mutable per-zone version counter.
    await documents.put(ownerId, KIND, packageId, payload, { expectedRevision: 0 });
    return response(user, snapshot);
  }
  /** @param {any} user @param {string} zoneId @param {string} packageId */
  async function read(user, zoneId, packageId) {
    const ownerId = userId(user); productId(zoneId, "zone"); productId(packageId, "package");
    const held = await documents.get(ownerId, KIND, packageId);
    const payload = held?.payload;
    if (!payload || payload.ownerId !== ownerId || payload.zoneId !== zoneId || payload.snapshot?.id !== packageId || payload.snapshot?.zone?.id !== zoneId) throw missing();
    if (snapshotDigest(payload.snapshot) !== payload.digest) throw new HttpError(409, "evidence_package_changed", "The stored evidence package no longer matches its immutable snapshot.");
    return response(user, payload.snapshot);
  }
  return { list, create, read };
}
