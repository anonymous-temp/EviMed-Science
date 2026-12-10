import { FRONTIER_CONGRESSES, frontierCongressItemWindow } from "@evimed/domain";
import type { ZoneDetail } from "@/lib/evidenceTopicClient";
import type { FrontierItem } from "@/lib/frontierClient";

const comparable = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/[‐‑–—−]/g, "-").replace(/\s+/g, "");

export type FrontierCongressEntry = (typeof FRONTIER_CONGRESSES)[number];

/**
 * Shared congress matcher used by both ⑦ 学术会议动态 and ② 产品 360° linkage.
 * First attempts exact title / all-keyword-group / dated-report matching; if none match,
 * falls back to same-specialty + any-keyword matching so domain zones surface relevant congresses.
 */
export function matchZoneCongresses(
  zone: Pick<ZoneDetail, "title" | "keywords" | "definition" | "specialties">,
  reportItems: readonly FrontierItem[] = [],
  calendar: readonly FrontierCongressEntry[] = FRONTIER_CONGRESSES,
): FrontierCongressEntry[] {
  const specialties = new Set(zone.specialties.map((entry) => entry.key));
  const title = comparable(zone.title);
  const groups = (zone.definition?.keywords ?? zone.keywords.map((label) => ({ label, terms: [] })))
    .map(({ label, terms }) => [label, ...terms].map(comparable).filter(Boolean))
    .filter((terms) => terms.length > 0);
  const reports = reportItems.map((item) => ({
    day: (item.publishedAt || item.timelineAt).slice(0, 10),
    names: [item.title, item.titleRaw].map(comparable).join("\n"),
  }));

  const exact = calendar.filter((congress) => {
    const names = [congress.name_zh, congress.name_en, ...congress.keywords_zh, ...congress.keywords_en]
      .map(comparable)
      .filter(Boolean);
    const indexedNames = names.join("\n");
    if (title && indexedNames.includes(title)) return true;
    if (groups.length > 0 && groups.every((terms) => terms.some((term) => indexedNames.includes(term)))) return true;

    const dates = frontierCongressItemWindow(congress);
    return reports.some(
      (report) =>
        report.day >= dates.from &&
        report.day <= dates.to &&
        names.some((name) => name.length >= 4 && report.names.includes(name)),
    );
  });

  if (exact.length > 0) return exact;

  return calendar.filter((congress) => {
    if (congress.specialty && specialties.size > 0 && !specialties.has(congress.specialty)) return false;
    const indexedNames = [congress.name_zh, congress.name_en, ...congress.keywords_zh, ...congress.keywords_en]
      .map(comparable)
      .filter(Boolean)
      .join("\n");
    return groups.some((terms) => terms.some((term) => term.length >= 2 && indexedNames.includes(term)));
  });
}
