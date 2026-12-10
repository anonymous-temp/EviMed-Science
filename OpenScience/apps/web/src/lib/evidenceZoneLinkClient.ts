import { productRequest } from "@/lib/productClient";
import { assertSessionGeneration, sessionGeneration } from "@/lib/sessionLifecycle";

/** An explicit, account-scoped association; the two provider identities remain separate. */
export interface EvidenceZoneLink {
  zoneId: string;
  zoneTitle: string;
  topicId: string;
  topicTitle: string;
  updatedAt: string;
}
async function linkRequest<T>(path: string, method: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const generation = sessionGeneration();
  signal?.throwIfAborted();
  const result = await productRequest<T>(`/evidence-zone-links${path}`, method, body, { signal });
  signal?.throwIfAborted();
  assertSessionGeneration(generation);
  return result;
}
export function fetchEvidenceZoneLinks(signal?: AbortSignal): Promise<{ links: EvidenceZoneLink[] }> {
  return linkRequest("", "GET", undefined, signal);
}
export function fetchEvidenceZoneLink(zoneId: string, signal?: AbortSignal): Promise<{ link: EvidenceZoneLink | null }> {
  return linkRequest(`/${encodeURIComponent(zoneId)}`, "GET", undefined, signal);
}
export function setEvidenceZoneLink(zoneId: string, topicId: string, signal?: AbortSignal): Promise<{ link: EvidenceZoneLink }> {
  return linkRequest(`/${encodeURIComponent(zoneId)}`, "PUT", { topicId }, signal);
}
export function removeEvidenceZoneLink(zoneId: string, signal?: AbortSignal): Promise<{ link: null }> {
  return linkRequest(`/${encodeURIComponent(zoneId)}`, "DELETE", undefined, signal);
}
