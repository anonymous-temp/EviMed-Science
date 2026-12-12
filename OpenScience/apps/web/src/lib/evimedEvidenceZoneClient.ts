import { productRequest } from "@/lib/productClient";
import { assertSessionGeneration, sessionGeneration } from "@/lib/sessionLifecycle";

export type ZoneRecord = Record<string, unknown>;
export function zoneRecord(value: unknown): ZoneRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ZoneRecord : {};
}
export function zoneRows(value: unknown): ZoneRecord[] {
  if (Array.isArray(value)) return value.filter(item => item && typeof item === "object").map(zoneRecord);
  const source = zoneRecord(value);
  for (const key of ["list", "records", "rows"]) if (source[key] != null) return zoneRows(source[key]);
  return [];
}
export function zoneText(...values: unknown[]): string {
  for (const value of values) if ((typeof value === "string" || typeof value === "number") && String(value).trim()) return String(value).trim();
  return "";
}
export function zoneNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value !== "number" && typeof value !== "string") continue;
    if (typeof value === "string" && !value.trim()) continue;
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return number;
  }
  return null;
}
export const zoneFlag = (value: unknown) => value === true || value === 1 || ["1", "true", "yes", "followed"].includes(String(value).toLowerCase());
export async function evidenceZoneRequest<T = unknown>(operation: string, body: ZoneRecord = {}, signal?: AbortSignal): Promise<T> {
  const generation = sessionGeneration();
  signal?.throwIfAborted();
  const result = await productRequest<T>(`/evimed-evidence-zone/${operation}`, "POST", body, { signal });
  signal?.throwIfAborted();
  assertSessionGeneration(generation);
  return result;
}
export interface EvidenceZone {
  id: string; title: string; description: string; logo: string; followed: boolean; mine: boolean;
  evidenceCount: number | null; followers: number | null; tags: string[]; raw: ZoneRecord;
}
export interface EvidenceZoneCard {
  id: string; title: string; summary: string; kind: "knowledge" | "academic"; source: string; publishedAt: string;
  score: number | null; commentCount: number | null; raw: ZoneRecord;
}
/** Only server-issued, session-bound references reach the same-origin image route. */
export function evidenceZoneLogoUrl(value: unknown): string {
  return typeof value === "string" && value.length <= 20_000 && /^[A-Za-z0-9_-]+$/.test(value)
    ? `/api/evimed-evidence-zone/logo/${value}` : "";
}
export function normalizeEvidenceZone(value: unknown): EvidenceZone {
  const raw = zoneRecord(value);
  const mine = zoneFlag(raw.isMyTopic ?? raw.isSelf ?? raw.selfOwned ?? raw.isMine);
  return {
    id: zoneText(raw.id), title: zoneText(raw.title, raw.name) || "未命名专区", description: zoneText(raw.describe, raw.description), logo: evidenceZoneLogoUrl(raw.logoRef), mine,
    followed: mine || zoneFlag(raw.isFollow ?? raw.isFollowing ?? raw.follow ?? raw.followStatus ?? raw.following),
    evidenceCount: zoneNumber(raw.evidenceCount, raw.cardCount, raw.evidenceTotal),
    followers: zoneNumber(raw.followingCount, raw.followers, raw.followCount, raw.fansCount),
    tags: (Array.isArray(raw.topTags) ? raw.topTags : []).map(tag => typeof tag === "string" ? tag : zoneText(zoneRecord(tag).tagName, zoneRecord(tag).name)).filter(Boolean), raw,
  };
}
export function readEvidenceZoneInfo(value: unknown, id: string): EvidenceZone {
  const source = zoneRecord(value);
  if (source.id == null || String(source.id) !== id) throw new Error("The zone response does not match the requested record.");
  return normalizeEvidenceZone(source);
}
export const normalizeEvidenceZones = (value: unknown) => zoneRows(value).filter(item => item.id != null).map(normalizeEvidenceZone);
/** Only a well-formed membership list can confirm that an account does not follow a zone. */
export function readEvidenceZoneMembershipIds(value: unknown): Set<string> {
  if (!Array.isArray(value)) {
    const source = zoneRecord(value);
    for (const key of ["list", "records", "rows"]) if (source[key] != null) return readEvidenceZoneMembershipIds(source[key]);
    throw new Error("The zone membership list is unavailable.");
  }
  const ids = value.map(row => zoneText(zoneRecord(row).id));
  if (ids.some(id => !id)) throw new Error("The zone membership list is unavailable.");
  return new Set(ids);
}

export function readEvidenceZoneRelationship(id: string, owned: unknown, followed: unknown): { mine: boolean; followed: boolean } {
  const mine = readEvidenceZoneMembershipIds(owned).has(id);
  const following = readEvidenceZoneMembershipIds(followed).has(id);
  return { mine, followed: mine || following };
}
export function normalizeEvidenceCards(value: unknown): EvidenceZoneCard[] {
  return zoneRows(value).filter(item => item.id != null).map(raw => ({
    id: zoneText(raw.id), title: zoneText(raw.name, raw.cardName, raw.title) || "未命名证据", summary: zoneText(raw.summary, raw.coreConclusion),
    kind: raw.card === "证据卡片" ? "knowledge" : "academic", source: zoneText(raw.journal, raw.source, raw.createBy, raw.institution),
    publishedAt: zoneText(raw.reviewTime, raw.createTime, raw.publishTime), score: zoneNumber(raw.score, raw.totalScore, raw.evidenceScore, raw.qualityScore, raw.mark),
    commentCount: zoneNumber(raw.commentCount, raw.commentNum, raw.discussionCount, raw.commentTotal), raw,
  }));
}
/** The profile endpoint uses evidenceId/evidenceName and publishes academic records only. */
export function normalizePublishedEvidence(value: unknown): EvidenceZoneCard[] {
  return normalizeEvidenceCards(zoneRows(value).filter(row => row.evidenceId != null).map(row => ({ ...row, id: row.evidenceId, name: row.evidenceName, card: "学术证据" })));
}
export function evidenceCardsPage(value: unknown, page: number, pageSize: number) {
  const outer = zoneRecord(value), source = Array.isArray(outer.list) ? outer : zoneRecord(outer.list);
  if (!Array.isArray(source.list)) throw new Error("The evidence page response is unavailable.");
  const rowCount = source.list.length;
  const consistentCount = (values: unknown[], minimum: number) => values.map(value => zoneNumber(value))
    .find(count => count !== null && Number.isSafeInteger(count) && count >= minimum) ?? null;
  // Provider defaults such as a zero total cannot describe a page with returned rows.
  const total = consistentCount([source.total, outer.total], rowCount);
  const pages = consistentCount([source.pages, outer.pages], rowCount ? page : 0);
  const items = normalizeEvidenceCards(value);
  const hasMore = pages !== null ? page < pages : total !== null ? page * pageSize < total : rowCount >= pageSize;
  return { items, total, hasMore };
}
export function normalizeZoneClassifications(value: unknown): { id: string; title: string; parentId: string }[] {
  return zoneRows(value).flatMap(root => [
    { id: zoneText(root.id), title: zoneText(root.title, root.name, root.label), parentId: "" },
    ...zoneRows(root.children).map(child => ({ id: zoneText(child.id), title: zoneText(child.title, child.name, child.label), parentId: zoneText(root.id) })),
  ]).filter(item => item.id && item.title);
}
function parseBackground(value: unknown): ZoneRecord {
  let parsed = value;
  for (let i = 0; i < 3 && typeof parsed === "string"; i++) {
    try { parsed = JSON.parse(parsed.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); } catch { return {}; }
  }
  return zoneRecord(parsed);
}
export function normalizeZoneBackground(value: unknown, zoneId: string) {
  const source = parseBackground(value), zones = zoneRows(source.zones);
  const zone = zones.find(item => String(item.zone_id) === zoneId) ?? zones[0] ?? source;
  const background = parseBackground(zone.app_background ?? zone.background ?? source.app_background ?? source.background ?? source);
  const sections = (Array.isArray(background.sections) ? background.sections : []).map((item, index) => ({
    title: zoneText(zoneRecord(item).title, zoneRecord(item).name) || `维度 ${index + 1}`,
    text: typeof item === "string" ? item : zoneText(zoneRecord(item).content, zoneRecord(item).text, zoneRecord(item).description),
  })).filter(item => item.text);
  const references = [source.quote, source.references, zone.quote, zone.references, background.quote, background.references].find(Array.isArray);
  return { title: zoneText(background.title) || "领域背景", lead: zoneText(background.lead, background.introduction), sections, references: zoneRows(references) };
}
export function safeEvidenceUrl(value: unknown): string | undefined {
  try { const url = new URL(String(value)); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
}
