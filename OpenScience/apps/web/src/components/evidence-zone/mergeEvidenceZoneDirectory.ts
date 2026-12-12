import type { ZoneSummary } from "@/lib/evidenceTopicClient";
import type { EvidenceZone } from "@/lib/evimedEvidenceZoneClient";
import type { EvidenceZoneLink } from "@/lib/evidenceZoneLinkClient";

export type EvidenceDirectoryEntry =
  | { kind: "native"; zone: ZoneSummary }
  | { kind: "source"; zone: EvidenceZone & { followStatus: boolean | undefined }; link?: EvidenceZoneLink };

/** Deduplicate by explicit associations, never by a title or coincident provider id. */
export function mergeEvidenceZoneDirectory(native: ZoneSummary[], source: Array<EvidenceZone & { followStatus: boolean | undefined }>, links: Map<string, EvidenceZoneLink>): EvidenceDirectoryEntry[] {
  const nativeRows = [...new Map(native.map(zone => [zone.id, zone])).values()];
  const represented = new Set(nativeRows.map(zone => zone.id));
  const sourceRows = [...new Map(source.map(zone => [zone.id, zone])).values()].flatMap(zone => {
    const link = links.get(zone.id);
    if (link && represented.has(link.zoneId)) return [];
    if (link) represented.add(link.zoneId);
    return [{ kind: "source" as const, zone, link }];
  });
  // Keep each directory's ordering while making both kinds discoverable on the first page.
  const entries: EvidenceDirectoryEntry[] = [];
  for (let index = 0; index < Math.max(nativeRows.length, sourceRows.length); index++) {
    if (nativeRows[index]) entries.push({ kind: "native", zone: nativeRows[index] });
    if (sourceRows[index]) entries.push(sourceRows[index]);
  }
  return entries;
}
