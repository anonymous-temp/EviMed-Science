import { useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { PageShell } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/Button";
import { EvidenceZoneError } from "@/components/evidence-zone/EvidenceZoneStates";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { SOURCE_ZONE_CACHE, SOURCE_ZONE_LINKS_KEY } from "@/components/evidence-zone/evidenceZoneCacheKeys";
import { evidenceFromState } from "@/components/frontier/FrontierBack";
import { sanitizeRuntimeUiHistoryState } from "@/lib/runtimeUiNavigation";
import { useFrontierFeature } from "@/lib/frontierFeature";
import { fetchEvidenceZoneLinks } from "@/lib/evidenceZoneLinkClient";
import { evidenceLibraryLocation, linkedEvidenceLocation } from "@/lib/evidenceZoneNavigation";
import { EvidenceZonePage, EvidenceZonePageSkeleton } from "./EvidenceZonePage";

/**
 * Anatomy: compatibility entry resolves explicit associations before opening a reading surface.
 * Variants: unified directory, linked native topic, or still-independent source zone.
 * States: shared route-shaped loading, recoverable association failure, and reachable original content.
 * Hit area: shared retry and original-zone buttons.
 * Keyboard: native controls, no interception of browser history.
 * Long content: delegated to the existing source and topic readers.
 * Theme: shared page and state primitives.
 * Responsive: shared page width without a second layout shell.
 * Verification: EvidenceZoneEntry tests cover links, aliases, failures and feature availability.
 */
export function EvidenceZoneEntry() {
  const feature = useFrontierFeature();
  const [params] = useSearchParams();
  const id = (params.get("zone") ?? params.get("topicId") ?? params.get("id"))?.trim() ?? "";
  if (feature === "off" || feature === "error") return <EvidenceZonePage />;
  if (feature !== "on") return <EvidenceZonePageSkeleton />;
  if (!id && params.get("cardId") && params.get("cardType")) return <EvidenceZonePage />;
  if (!id) return <Navigate replace to={evidenceLibraryLocation(params)} />;
  return <LinkedEntry key={id} id={id} params={params} />;
}

function LinkedEntry({ id, params }: { id: string; params: URLSearchParams }) {
  const location = useLocation();
  const [original, setOriginal] = useState(false);
  const result = useEvidenceZoneData(SOURCE_ZONE_LINKS_KEY, fetchEvidenceZoneLinks, { sharedScope: SOURCE_ZONE_CACHE });
  if (original) return <EvidenceZonePage />;
  if (result.error) return <PageShell title="证据专区">
    <EvidenceZoneError error={result.error} retry={result.reload} />
    <Button variant="text" onClick={() => setOriginal(true)}>查看原专区</Button>
  </PageShell>;
  if (!result.data) return <EvidenceZonePageSkeleton />;
  const link = result.data.links.find(item => item.topicId === id);
  const from = evidenceFromState(location.state);
  return link ? <Navigate replace to={linkedEvidenceLocation(link, params)} state={from ? sanitizeRuntimeUiHistoryState(location.state) : { evidenceFrom: { to: evidenceLibraryLocation(params), label: "证据专区" }, evidenceReturnExplicit: true }} /> : <EvidenceZonePage />;
}
