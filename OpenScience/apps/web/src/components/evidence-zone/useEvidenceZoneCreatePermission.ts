import { evidenceZoneRequest } from "@/lib/evimedEvidenceZoneClient";
import { WebApiError } from "@/lib/apiClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { SOURCE_ZONE_CACHE } from "./evidenceZoneCacheKeys";
import { useEvidenceZoneData } from "./useEvidenceZoneData";

type PermissionRead = { generation: number; controller: AbortController; subscribers: Set<AbortSignal>; promise: Promise<unknown> };
let pending: PermissionRead | null = null;
let missingCredential: WebApiError | null = null;
subscribeSessionBoundary(() => {
  pending?.controller.abort();
  pending = null;
  missingCredential = null;
});

/** Feed cards share the same in-flight read without reusing a settled or previous account's grant. */
function readPermission(signal: AbortSignal): Promise<unknown> {
  if (missingCredential) return Promise.reject(missingCredential);
  const generation = sessionGeneration();
  if (!pending || pending.generation !== generation || pending.controller.signal.aborted) {
    const controller = new AbortController();
    const read: PermissionRead = { generation, controller, subscribers: new Set(), promise: evidenceZoneRequest("create-permission", {}, controller.signal) };
    read.promise = read.promise.catch((error: unknown) => {
      // A missing credential is restored by a new sign-in. Ordinary permission denials must be checked again.
      if (generation === sessionGeneration() && !controller.signal.aborted
        && error instanceof WebApiError && error.code === "evimed_search_login_required") missingCredential = error;
      throw error;
    }).finally(() => { if (pending === read) pending = null; });
    pending = read;
  }
  const read = pending;
  read.subscribers.add(signal);
  const release = () => {
    signal.removeEventListener("abort", release);
    read.subscribers.delete(signal);
    if (read.subscribers.size === 0) {
      read.controller.abort();
      if (pending === read) pending = null;
    }
  };
  signal.addEventListener("abort", release, { once: true });
  return read.promise.finally(release);
}

/** Only a current account's confirmed publisher grant exposes evidence-zone creation. */
export function useEvidenceZoneCreatePermission(enabled = true) {
  const permission = useEvidenceZoneData("create-permission", readPermission, { sharedScope: SOURCE_ZONE_CACHE, enabled });
  const code = permission.error instanceof WebApiError ? permission.error.code : null;
  return {
    allowed: enabled && !permission.loading && !permission.error && (permission.data === 1 || permission.data === "1"),
    needsLogin: code === "evimed_search_credential_expired" || code === "evimed_search_login_required",
    loading: permission.loading,
    error: permission.error,
    reload: permission.reload,
  };
}
