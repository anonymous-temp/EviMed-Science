import { WebApiError } from "./apiClient";
import { productRequest } from "./productClient";
import { parseZoneDetail, type ZoneCreateInput, type ZoneDetail } from "./evidenceTopicClient";
import type { EvidenceZoneLink } from "./evidenceZoneLinkClient";
import type { ZoneRecord } from "./evimedEvidenceZoneClient";
import { assertSessionGeneration, sessionGeneration } from "./sessionLifecycle";

export interface EvidenceZoneCreationInput {
  requestId: string;
  zone: Omit<ZoneCreateInput, "requestId">;
  publication?: ZoneRecord;
}
export interface EvidenceZoneCreationResult {
  requestId: string;
  zone: ZoneDetail | null;
  link: EvidenceZoneLink | null;
  publication: { state: "skipped" | "complete" | "pending" | "unknown" | "failed"; topicId?: string; code?: string };
}

async function request(path: string, method: string, body?: EvidenceZoneCreationInput | { publication: ZoneRecord }, signal?: AbortSignal): Promise<EvidenceZoneCreationResult> {
  const generation = sessionGeneration();
  const result = await productRequest<EvidenceZoneCreationResult>(`/evidence-zone-create${path}`, method, body, { signal });
  signal?.throwIfAborted();
  assertSessionGeneration(generation);
  const zone = result?.zone ? parseZoneDetail(result.zone) : null;
  if (!result || typeof result.requestId !== "string" || !["skipped", "complete", "pending", "unknown", "failed"].includes(result.publication?.state)
    || (result.zone && !zone)) throw new WebApiError("The creation response was unavailable.", { status: 502 });
  return { ...result, zone };
}
export const createEvidenceZone = (input: EvidenceZoneCreationInput, signal?: AbortSignal) => request("", "POST", input, signal);
export const readEvidenceZoneCreation = (requestId: string, signal?: AbortSignal) => request(`/${encodeURIComponent(requestId)}`, "GET", undefined, signal);
export const resumeEvidenceZoneCreation = (requestId: string, signal?: AbortSignal) => request(`/${encodeURIComponent(requestId)}/resume`, "POST", undefined, signal);
export const retryEvidenceZonePublication = (requestId: string, publication: ZoneRecord, signal?: AbortSignal) => request(`/${encodeURIComponent(requestId)}/publication`, "POST", { publication }, signal);

const PENDING_KEY = "evimed.evidence-zone-create.pending";
/** Only an opaque attempt id survives a reload; profile fields and image bytes never enter browser storage. */
export function pendingEvidenceZoneCreation(): string | null {
  try { return sessionStorage.getItem(PENDING_KEY); } catch { return null; }
}
export function rememberEvidenceZoneCreation(requestId: string | null) {
  try { if (requestId) sessionStorage.setItem(PENDING_KEY, requestId); else sessionStorage.removeItem(PENDING_KEY); } catch { /* Storage is optional. */ }
}
