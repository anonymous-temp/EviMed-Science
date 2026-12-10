import type { EvidenceZoneLink } from "./evidenceZoneLinkClient";

export const EVIDENCE_ZONE_DIRECTORY = "/app/frontier?view=zones";
export const EVIDENCE_ZONE_LIBRARY = `${EVIDENCE_ZONE_DIRECTORY}&scope=recommended`;
export const EVIDENCE_FACTORY = `${EVIDENCE_ZONE_DIRECTORY}&scope=factory`;

/** Resolve legacy public and personal directories, retaining only controls supported at that destination. */
export function evidenceLibraryLocation(params: URLSearchParams) {
  const view = params.get("libraryView") ?? params.get("view");
  const scope = params.get("scope");
  const personal = scope === "owned" || scope === "mine" || scope === "following" || view === "mine" || view === "following";
  const next = new URLSearchParams({ view: "zones", scope: personal ? "mine" : "recommended" });
  for (const name of personal ? ["q"] : ["rank", "q"]) {
    const value = params.get(name);
    if (value) next.set(name, value);
  }
  return `/app/frontier?${next}`;
}

/** A source card retains its kind as well as its id; provider ids never become native evidence ids. */
export function linkedEvidenceLocation(link: EvidenceZoneLink, params = new URLSearchParams()) {
  const next = new URLSearchParams({ tab: "cards" });
  for (const name of ["cardId", "cardType"]) {
    const value = params.get(name);
    if (value) next.set(name, value);
  }
  return `/app/frontier/zones/${encodeURIComponent(link.zoneId)}?${next}`;
}
