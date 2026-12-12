import { getWebResearchSession, putWebResearchSession, WebApiError } from "@/lib/apiClient";

/**
 * A session id the control plane and the frame both accept: the server's
 * `safeId` (`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`) and the frame intent's own
 * pattern. The kernel creates the session under this id on the first prompt.
 */
export function newResearchSessionId(): string {
  return `web-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

/**
 * Which research tool a conversation runs, as the control plane holds it.
 *
 * The frame shows it above the composer and offers the way out of it, but the
 * binding is the control plane's: `session-binding` is what makes the router
 * skip its classifier, and a page that only claimed a tool would be a page
 * whose promise the run does not keep.
 */
export async function conversationCapability(sessionId: string): Promise<string | null> {
  // One session, not the whole list; and a read that failed rejects — a conversation that could not
  // be read is "not known", never "bound to nothing" (UX-8).
  const bound = await getWebResearchSession(sessionId);
  return bound && bound.mode === "specialist" ? bound.agentId ?? null : null;
}

/**
 * Binds a conversation to a tool, and says which conversation it ended up on.
 *
 * A binding cannot change once its session exists
 * (`research_session_identity_conflict`), so choosing a different tool — or
 * dropping one — is a fresh conversation rather than an edit. The caller
 * carries the draft across, because the researcher may have typed the question
 * before picking the tool.
 *
 * `known` is what the caller already confirmed for `sessionId` (null: bound to nothing): the control
 * plane is then not asked again, so a pick in a blank conversation is one write (UX-6c). A stale
 * value costs nothing — the write itself answers 409 for a conversation that already runs another
 * tool, and that opens a fresh one below.
 */
export async function bindConversationCapability(
  sessionId: string | null,
  agent: { agentId: string; agentVersion: string } | null,
  known?: { capabilityId: string | null },
): Promise<{ sessionId: string; rebound: boolean }> {
  const current = sessionId && /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(sessionId) ? sessionId : null;
  const bound = !current ? null : known ? known.capabilityId : await conversationCapability(current);
  const wanted = agent?.agentId ?? null;
  if (bound === wanted && current) return { sessionId: current, rebound: false };
  // Clearing a specialist opens an unrecorded blank conversation (matching a
  // fresh home) instead of locking the new session to `open-domain`, so picking
  // another workflow next binds in-place without a 409 identity conflict.
  if (!agent) return { sessionId: newResearchSessionId(), rebound: true };
  const target = current && bound === null ? current : newResearchSessionId();
  try {
    await putWebResearchSession(
      target,
      { mode: "specialist", agentId: agent.agentId, agentVersion: agent.agentVersion },
    );
    return { sessionId: target, rebound: target !== current };
  } catch (error) {
    // An identity conflict means this conversation already ran under another
    // tool; the next one starts clean rather than refusing the choice.
    if (!(error instanceof WebApiError && error.status === 409)) throw error;
    const fresh = newResearchSessionId();
    await putWebResearchSession(
      fresh,
      { mode: "specialist", agentId: agent.agentId, agentVersion: agent.agentVersion },
    );
    return { sessionId: fresh, rebound: true };
  }
}
