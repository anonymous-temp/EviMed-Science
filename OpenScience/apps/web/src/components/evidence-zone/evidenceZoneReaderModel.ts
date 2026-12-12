import { zoneRecord, zoneRows, zoneText, type ZoneRecord } from "@/lib/evimedEvidenceZoneClient";

export function evidenceBody(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(evidenceBody).filter(Boolean).join("\n\n");
  if (!value || typeof value !== "object") return "";
  const row = zoneRecord(value);
  const heading = zoneText(row.subtitle, row.heading);
  const body = zoneText(row.content, row.text, row.description, row.summary);
  return [heading ? `### ${heading}` : "", body, evidenceBody(row.item)].filter(Boolean).join("\n\n");
}

function parsedRecord(value: unknown): ZoneRecord {
  if (typeof value !== "string") return zoneRecord(value);
  try { return zoneRecord(JSON.parse(value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""))); } catch { return {}; }
}

export function evidenceQuestion(value: unknown): ZoneRecord {
  const candidate = Array.isArray(value) ? value[0] : value;
  const outer = typeof candidate === "string" ? { question: candidate } : zoneRecord(candidate);
  const embedded = parsedRecord(outer.question);
  return { ...embedded, ...outer, question: zoneText(embedded.question, outer.question) };
}

export function evidenceCharts(value: unknown): ZoneRecord[] {
  if (Array.isArray(value)) return value.flatMap(evidenceCharts);
  if (!value || typeof value !== "object") return [];
  const item = zoneRecord(value);
  const option = parsedRecord(item.echarts_option ?? item.echartsOption ?? item["echarts\\_option"]);
  return [...(Object.keys(option).length ? [option] : []), ...evidenceCharts(item.item)];
}

export function evidenceReferences(detail: ZoneRecord): ZoneRecord[] {
  return zoneRows(detail.reference ?? detail.references).map(item => ({ ...zoneRecord(item.fields), ...item }));
}

export function evidenceReplies(comment: ZoneRecord): ZoneRecord[] {
  return zoneRows(comment.answerCommentList ?? comment.replies ?? comment.children);
}
