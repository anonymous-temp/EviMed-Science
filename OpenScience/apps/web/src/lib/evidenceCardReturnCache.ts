import type { EvidenceCardDetail, EvidenceCardSummary, GeneratedCardStyle } from "./evimedEvidenceCardsClient";
import { subscribeSessionBoundary } from "./sessionLifecycle";

export interface EvidenceCardReturnSnapshot {
  taskId: string;
  card: EvidenceCardSummary;
  detail: EvidenceCardDetail;
  style: GeneratedCardStyle["key"];
  imageIndex: number;
  scrollTop: number;
}

// One navigation snapshot, never durable storage or an account-crossing cache.
let saved: EvidenceCardReturnSnapshot | null = null;
subscribeSessionBoundary(() => { saved = null; });
export function saveEvidenceCardReturn(value: EvidenceCardReturnSnapshot) {
  saved = value;
}
export function peekEvidenceCardReturn(taskId: string): EvidenceCardReturnSnapshot | null {
  return saved?.taskId === taskId ? saved : null;
}
export function takeEvidenceCardReturn(taskId: string, cardId: string): EvidenceCardReturnSnapshot | null {
  const value = peekEvidenceCardReturn(taskId);
  if (!value || value.card.id !== cardId) return null;
  saved = null;
  return value;
}
