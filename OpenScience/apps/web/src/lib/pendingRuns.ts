import type { WebAgentRun } from "@/lib/apiClient";
import { announceRunsChanged } from "@/lib/runPresentation";

/**
 * Runs the person has just started and the control plane has not answered for yet (R-PERF A2).
 *
 * A paid start waits for the server's admission, but the person sees the row at once: it is added when
 * the request goes out and leaves when the answer arrives (the ledger's own row, keyed by the same
 * `dispatchId`, takes its place on the next read) or when the request fails (rolled back, with the
 * reason shown by the caller). One store for every list that draws runs — the sidebar today — so a
 * start is read back on every screen the same way.
 */
export interface PendingRun {
  dispatchId: string;
  projectId: string;
  sessionId: string;
  question: string;
  startedAt: string;
}

const PENDING_CHANGED_EVENT = "evimed:pending-runs-changed";
const pending = new Map<string, PendingRun>();

function changed(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PENDING_CHANGED_EVENT));
}

export function addPendingRun(entry: Omit<PendingRun, "startedAt">): void {
  pending.set(entry.dispatchId, { ...entry, startedAt: new Date().toISOString() });
  changed();
}

/** The request answered or failed: the row leaves, and every list reads the ledger. */
export function removePendingRun(dispatchId: string): void {
  if (!pending.delete(dispatchId)) return;
  changed();
  announceRunsChanged();
}

export function pendingRunsFor(projectId: string): PendingRun[] {
  return [...pending.values()].filter((entry) => entry.projectId === projectId);
}

export function onPendingRunsChanged(listener: () => void): () => void {
  window.addEventListener(PENDING_CHANGED_EVENT, listener);
  return () => window.removeEventListener(PENDING_CHANGED_EVENT, listener);
}

/**
 * The runs of a list with the pending starts drawn among them. A pending start whose `dispatchId` the
 * ledger already holds is not drawn twice: the ledger's row is the truth and the placeholder is dropped.
 */
export function withPendingRuns(runs: readonly WebAgentRun[], entries: readonly PendingRun[]): WebAgentRun[] {
  const known = new Set(runs.map((run) => run.dispatchId).filter((id): id is string => Boolean(id)));
  const placeholders = entries.filter((entry) => !known.has(entry.dispatchId)).map(placeholderRun);
  return placeholders.length ? [...placeholders, ...runs] : [...runs];
}

/** A row the ledger has not written yet: running, still starting its environment. */
export function placeholderRun(entry: PendingRun): WebAgentRun {
  return {
    id: `pending:${entry.dispatchId}`,
    dispatchId: entry.dispatchId,
    sessionId: entry.sessionId,
    question: entry.question,
    status: "running",
    dispatchStatus: "dispatching",
    mode: "open-domain",
    agentId: null,
    agentVersion: null,
    runtimeAgent: null,
    model: "",
    createdAt: entry.startedAt,
    startedAt: entry.startedAt,
    finishedAt: null,
    durationMs: null,
    artifacts: [],
  } as unknown as WebAgentRun;
}
