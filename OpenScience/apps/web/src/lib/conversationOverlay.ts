import type { WebAgentRun } from "@/lib/apiClient";

/**
 * What the person has just done to a conversation, drawn before the server has answered (UX-14).
 *
 * Rename and archive are reversible and almost always succeed, so the list shows them at once and takes
 * them back with a visible message if the server refuses; delete, after its confirmation, leaves the list
 * at once and is put back the same way. One overlay for every list that draws runs (the sidebar today),
 * so what the person did reads the same everywhere. An entry leaves when the ledger has caught up
 * (`reconcile`) or when the act failed (`restore…`).
 */
const CHANGED_EVENT = "evimed:conversation-overlay-changed";

const hidden = new Set<string>();
const titles = new Map<string, string>();

function changed(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED_EVENT));
}

export function onConversationOverlayChanged(listener: () => void): () => void {
  window.addEventListener(CHANGED_EVENT, listener);
  return () => window.removeEventListener(CHANGED_EVENT, listener);
}

export function hideConversation(sessionId: string): void {
  hidden.add(sessionId);
  changed();
}

export function showConversation(sessionId: string): void {
  if (hidden.delete(sessionId)) changed();
}

export function overrideRunTitle(runId: string, title: string): void {
  titles.set(runId, title);
  changed();
}

export function clearRunTitle(runId: string): void {
  if (titles.delete(runId)) changed();
}

/** The runs as the person has left them: hidden conversations out, new names in. */
export function applyConversationOverlay(runs: readonly WebAgentRun[]): WebAgentRun[] {
  if (hidden.size === 0 && titles.size === 0) return runs as WebAgentRun[];
  return runs
    .filter((run) => !hidden.has(run.sessionId))
    .map((run) => (titles.has(run.id) ? { ...run, title: titles.get(run.id), titleSource: "user" as const } : run));
}

/**
 * A fresh ledger read is the truth: a hidden conversation that is no longer in it, and a name the
 * ledger now carries, are caught up and leave the overlay.
 */
export function reconcileConversationOverlay(runs: readonly WebAgentRun[]): void {
  const sessions = new Set(runs.map((run) => run.sessionId));
  let moved = false;
  for (const sessionId of [...hidden]) if (!sessions.has(sessionId)) { hidden.delete(sessionId); moved = true; }
  for (const run of runs) if (titles.get(run.id) === run.title) { titles.delete(run.id); moved = true; }
  if (moved) changed();
}

export function resetConversationOverlay(): void {
  hidden.clear();
  titles.clear();
}
