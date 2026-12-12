import { useSyncExternalStore } from "react";
import { subscribeZoneCreate, zoneCreateAllowed } from "@/lib/evidenceTopicClient";
import { useEvidenceZoneCreatePermission } from "@/components/evidence-zone/useEvidenceZoneCreatePermission";

/**
 * Card and reader creation entries require a confirmed publisher grant and respect a disabled native topic directory.
 * Pending, failed or denied permission reads expose no creation entry.
 */
export function useZoneCreate(): boolean {
  const topicEnabled = useSyncExternalStore(subscribeZoneCreate, () => zoneCreateAllowed() !== false, () => false);
  return useEvidenceZoneCreatePermission(topicEnabled).allowed;
}
