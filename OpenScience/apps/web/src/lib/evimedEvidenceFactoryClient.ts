import { evidenceZoneRequest, zoneNumber, zoneRecord, zoneText, type EvidenceZoneCard, type ZoneRecord } from "./evimedEvidenceZoneClient";

/** Review-row identity is distinct from the evidence displayed by the reader. */
export interface EvidenceFactoryReview {
  infoId: string; evidenceId: string; reviewUserId: string; reviewRef: string;
  title: string; summary: string; topicId: string; topicName: string; author: string; createdAt: string;
  regenerating: boolean; card: EvidenceZoneCard; raw: ZoneRecord;
}
export interface EvidenceFactoryPage { items: EvidenceFactoryReview[]; total: number | null; hasMore: boolean; page: number }
const textOnly = (value: unknown) => zoneText(value).replace(/<[^>]*>/g, " ").replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim();

export function normalizeFactoryReview(value: unknown): EvidenceFactoryReview | null {
  const raw = zoneRecord(value), infoId = zoneText(raw.infoId, raw.evidenceInfoId, raw.id);
  const evidenceId = zoneText(raw.evidenceId, raw.dataId, raw.cardId, raw.id, raw.infoId);
  if (!infoId || !evidenceId) return null;
  const title = zoneText(raw.name, raw.title, raw.evidenceName) || "未命名证据卡片";
  const summary = textOnly(raw.summary), author = zoneText(raw.createBy, raw.userName, raw.creatorName), createdAt = zoneText(raw.createTime);
  return { infoId, evidenceId, reviewUserId: zoneText(raw.reviewUserId), reviewRef: zoneText(raw.reviewRef), title, summary,
    topicId: zoneText(raw.topicId, raw.zoneId), topicName: zoneText(raw.topicName, raw.zoneName), author, createdAt, regenerating: Number(raw.infoStatus) === 3, raw,
    card: { id: evidenceId, title, summary, kind: raw.card === "学术证据" ? "academic" : "knowledge", source: author, publishedAt: createdAt, score: null, commentCount: null, raw },
  };
}

export function factoryReviewPage(value: unknown, page: number, pageSize: number): EvidenceFactoryPage {
  const outer = zoneRecord(value), nested = zoneRecord(outer.data);
  const candidates = [outer.list, outer.records, outer.rows, outer.contentReviews, outer.pendingList, nested.list, nested.records, value];
  const rows = candidates.find(Array.isArray);
  if (!rows) throw new Error("审核列表暂时无法读取，请重新加载。");
  const items = rows.map(normalizeFactoryReview).filter((row): row is EvidenceFactoryReview => row !== null);
  const total = zoneNumber(outer.total, nested.total), pages = zoneNumber(outer.pages, nested.pages);
  const hasMore = rows.length > 0 && (pages !== null ? page < pages : total !== null ? page * pageSize < total : rows.length >= pageSize);
  return { items, total, hasMore, page };
}

export async function fetchFactoryReviews({ topicId, topicName, page }: { topicId?: string; topicName: string; page: number }, signal?: AbortSignal) {
  const pageSize = 10;
  return factoryReviewPage(await evidenceZoneRequest("pending-review", { sort: "new", pageNum: page, pageSize,
    ...(topicId ? { topicId } : {}), ...(topicName ? { topicName } : {}) }, signal), page, pageSize);
}
export const canProcessFactoryReview = (review: EvidenceFactoryReview) => Boolean(review.reviewRef && review.reviewUserId && !review.regenerating);
export const canRegenerateFactoryReview = (review: EvidenceFactoryReview) => Boolean(review.reviewRef && review.evidenceId && !review.regenerating);
export async function approveFactoryReview(review: EvidenceFactoryReview, signal?: AbortSignal) {
  if (!canProcessFactoryReview(review)) throw new Error("暂时无法确认审核权限，请刷新列表后重试。");
  return evidenceZoneRequest("process-review", { infoId: review.infoId, action: "approve", reviewUserId: review.reviewUserId, reviewRef: review.reviewRef }, signal);
}
export async function regenerateFactoryReview(review: EvidenceFactoryReview, suggestion: string, signal?: AbortSignal) {
  if (!canRegenerateFactoryReview(review)) throw new Error("暂时无法确认审核权限，请刷新列表后重试。");
  const evidence_focus = suggestion.trim();
  if (!evidence_focus || evidence_focus.length > 300) throw new Error("请填写 1–300 字的具体改进建议。");
  return evidenceZoneRequest("regenerate-card", { card_id: review.evidenceId, evidence_focus, reviewRef: review.reviewRef }, signal);
}
