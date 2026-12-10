import type { TopicCard } from "./evidenceTopicClient";
import { productRequest } from "./productClient";

export interface SupplierEvidenceParagraph { text: string; url: string | null }
export interface SupplierEvidenceSection { key: string; title: string; paragraphs: SupplierEvidenceParagraph[] }
export interface SupplierEvidenceDetail {
  zone: { id: string; slug: string | null; title: string };
  card: TopicCard;
  sections: SupplierEvidenceSection[];
  sources: { url: string; label: string }[];
  matchedTerms: string[];
  matchReason?: string;
  contentAvailable?: boolean;
}

/** Supplier content may name an article, never an executable or credential-bearing URL. */
export function supplierSourceUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function parseDetail(value: unknown): SupplierEvidenceDetail {
  const source = record(value), zone = record(source.zone), card = record(source.card);
  const producer = record(card.producer), certainty = record(card.certainty), detail = record(card.detail);
  const status = card.status;
  if (!text(zone.id) || !text(zone.title) || !text(card.id) || !text(card.title)
    || !["current", "updating", "superseded", "withdrawn"].includes(String(status))) {
    throw new Error("The evidence card response is incomplete.");
  }
  const inlinePath = text(detail.href);
  const externalUrl = supplierSourceUrl(detail.url);
  return {
    zone: { id: text(zone.id), slug: text(zone.slug) || null, title: text(zone.title) },
    card: {
      id: text(card.id), provider: text(card.provider), version: text(card.version), title: text(card.title),
      conclusion: text(card.conclusion), status: status as TopicCard["status"],
      updatedAt: text(card.updatedAt) && Number.isFinite(Date.parse(text(card.updatedAt))) ? text(card.updatedAt) : null,
      producer: { name: text(producer.name), kind: text(producer.kind) },
      certainty: text(certainty.scheme) && text(certainty.level) && text(certainty.labelZh)
        ? { scheme: text(certainty.scheme), level: text(certainty.level), labelZh: text(certainty.labelZh) } : null,
      sourceCount: typeof card.sourceCount === "number" && Number.isFinite(card.sourceCount) ? Math.max(0, Math.trunc(card.sourceCount)) : 0,
      detail: detail.kind === "inline" && /^\/app\/[^\s]*$/.test(inlinePath)
        ? { kind: "inline", href: inlinePath } : { kind: "link", url: externalUrl ?? "" },
    },
    sections: rows(source.sections).map((raw, index) => {
      const section = record(raw);
      return {
        key: text(section.key) || `section-${index}`, title: text(section.title),
        paragraphs: rows(section.paragraphs).map(rawParagraph => {
          const paragraph = record(rawParagraph);
          return { text: text(paragraph.text), url: supplierSourceUrl(paragraph.url) };
        }).filter(paragraph => paragraph.text),
      };
    }).filter(section => section.title && section.paragraphs.length > 0),
    sources: rows(source.sources).flatMap(raw => {
      const item = record(raw), url = supplierSourceUrl(item.url);
      return url ? [{ url, label: text(item.label) || new URL(url).hostname }] : [];
    }),
    matchedTerms: rows(source.matchedTerms).map(text).filter(Boolean),
    ...(text(source.matchReason) ? { matchReason: text(source.matchReason) } : {}),
    ...(typeof source.contentAvailable === "boolean" ? { contentAvailable: source.contentAvailable } : {}),
  };
}

/** The authenticated zone route rechecks source publication and zone matching on every read. */
export async function fetchSupplierEvidenceCard(zoneId: string, cardId: string, signal?: AbortSignal): Promise<SupplierEvidenceDetail> {
  signal?.throwIfAborted();
  const value = await productRequest<unknown>(`/frontier/zones/${encodeURIComponent(zoneId)}/source-cards/${encodeURIComponent(cardId)}`, "GET", undefined, { signal });
  signal?.throwIfAborted();
  return parseDetail(value);
}
