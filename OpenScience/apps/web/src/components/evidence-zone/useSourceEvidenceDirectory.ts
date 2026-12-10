import { useMemo } from "react";
import { fetchEvidenceZoneLinks } from "@/lib/evidenceZoneLinkClient";
import {
  evidenceZoneRequest,
  normalizeEvidenceZones,
  readEvidenceZoneMembershipIds,
  type EvidenceZone,
} from "@/lib/evimedEvidenceZoneClient";
import { SOURCE_ZONE_CACHE, SOURCE_ZONE_LINKS_KEY } from "./evidenceZoneCacheKeys";
import { useEvidenceZoneData } from "./useEvidenceZoneData";

const RANKINGS = new Set(["recommend", "active", "like", "comment", "score"]);

export type SourceEvidenceDirectoryRow = EvidenceZone & { followStatus: boolean | undefined };

/** Source discovery shares the legacy hub's account-scoped reads and mutation invalidation. */
export function useSourceEvidenceDirectory({ query, rank: selectedRank = "recommend", enabled = true }: {
  query: string;
  rank?: string;
  enabled?: boolean;
}) {
  const rank = RANKINGS.has(selectedRank) ? selectedRank : "recommend";
  const search = query.trim();
  const key = JSON.stringify([true, "discover", rank, "", search]);
  const options = { sharedScope: SOURCE_ZONE_CACHE, enabled };
  const directory = useEvidenceZoneData(`directory:hub:${key}`, async signal =>
    normalizeEvidenceZones(await evidenceZoneRequest(search ? "search" : rank, search ? { title: search } : {}, signal)), options);
  const ownership = useEvidenceZoneData("directory:owned", async signal => {
    const response = await evidenceZoneRequest("mine", {}, signal);
    // An invalid response cannot confirm that every discovered topic belongs to somebody else.
    readEvidenceZoneMembershipIds(response);
    return normalizeEvidenceZones(response);
  }, options);
  const membership = useEvidenceZoneData("directory:followed-ids", async signal =>
    readEvidenceZoneMembershipIds(await evidenceZoneRequest("following", {}, signal)), options);
  const associations = useEvidenceZoneData(SOURCE_ZONE_LINKS_KEY, fetchEvidenceZoneLinks, options);
  const ownershipReady = ownership.data !== undefined;
  const rows = useMemo<SourceEvidenceDirectoryRow[]>(() => {
    if (!ownership.data) return [];
    const ownIds = new Set(ownership.data.map(zone => zone.id));
    return (directory.data ?? []).filter(zone => !zone.mine && !ownIds.has(zone.id))
      .map(zone => ({ ...zone, followStatus: membership.data?.has(zone.id) }));
  }, [directory.data, ownership.data, membership.data]);
  const links = associations.data?.links;
  const linkByTopic = useMemo(() => new Map((links ?? []).map(link => [link.topicId, link])), [links]);

  return {
    rows,
    links: links ?? [],
    linkByTopic,
    ready: directory.data !== undefined && ownershipReady,
    ownershipReady,
    loading: directory.loading || ownership.loading,
    refreshing: directory.loading || membership.loading,
    reads: { directory, ownership, membership, links: associations },
    reload: () => { directory.reload(); ownership.reload(); membership.reload(); associations.reload(); },
  };
}
