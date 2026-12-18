import { isAmbiguousMutationError } from "./mutationOutcome";

/**
 * One submit primitive for writes (2026-12-11, owner's four interaction principles).
 *
 * A write ends in one of three ways, and the page must tell them apart:
 *
 * - `succeeded` — the server confirmed it;
 * - `refused`   — the server positively refused it before applying it (a 4xx other than 408, a missing backend);
 * - `unknown`   — anything else: a timeout, a dropped connection, a 5xx. The write may have been applied, so the page never says
 *                 it failed and never rolls back as if it had; it keeps what it showed and says the result is not yet known.
 *
 * How the page orders its own change against the request is decided by the operation's grade (`WRITE_GRADES`), as data:
 *
 * - `optimistic`   reversible and usually accepted: change the page first, take the change back with a visible notice on refusal;
 * - `confirmFirst` irreversible: wait for the server, then change the list;
 * - `keyed`        money or outward-facing (others see it): wait, and carry one request id per intent, reused on a retry, so the
 *                  server can recognise a repeat and do the work once.
 */
export type WriteOutcome<T> =
  | { kind: "succeeded"; value: T }
  | { kind: "refused"; error: unknown }
  | { kind: "unknown"; error: unknown };

export type WriteGrade = "optimistic" | "confirmFirst" | "keyed";

/** Every graded write of the web app, by operation. A new write names its row here; `writeOutcome.test.ts` reads the table. */
export const WRITE_GRADES = Object.freeze({
  "conversation.rename": "optimistic",
  "conversation.archive": "optimistic",
  "conversation.delete": "confirmFirst",
  "project.rename": "optimistic",
  "project.delete": "confirmFirst",
  "frontier.star": "optimistic",
  "frontier.follow": "optimistic",
  // Optimistic only because 「忘记」 is an archive PATCH carrying `expectedVersion` (`archiveMemoryRecord`): the record stays in
  // 已忘记的内容 and `undoMemoryRecord` brings it back, so a dropped answer can neither lose the memory nor be mistaken for a
  // refusal. The page re-reads after every outcome and an unknown one says 没有收到结果, never 已忘记. If forgetting ever becomes a
  // hard delete, regrade this row to `confirmFirst`.
  "memory.forget": "optimistic",
  "memory.reject": "confirmFirst",
  "researchTeam.note": "optimistic",
  "capsule.share.send": "keyed",
  "membership.order": "keyed",
  // Starts of billed research work (2026-12-18): the server confirms, nothing is drawn as started before it did, and one request id
  // per intent is reused on a retry so a lost answer can never start the run twice.
  "dispatch.start": "keyed",
  "engineJob.start": "keyed",
  "researchCalculate.start": "keyed",
} as const satisfies Record<string, WriteGrade>);

export type GradedOperation = keyof typeof WRITE_GRADES;

export function writeGrade(operation: GradedOperation): WriteGrade {
  return WRITE_GRADES[operation];
}

/** Run a write and classify how it ended. Never throws for the write's own failure. */
export async function submitWrite<T>(write: () => Promise<T>): Promise<WriteOutcome<T>> {
  try {
    return { kind: "succeeded", value: await write() };
  } catch (error) {
    return isAmbiguousMutationError(error) ? { kind: "unknown", error } : { kind: "refused", error };
  }
}

/**
 * Run a write in the order its grade asks for.
 *
 * `apply` is the page's own change (hide the row, fill the star, show the note); `rollback` takes it back. An optimistic write
 * applies first and rolls back only on a refusal — an unknown outcome keeps the change, because the write may have been applied.
 * Any other grade applies only after the server confirmed.
 */
export async function performWrite<T>(operation: GradedOperation, { write, apply, rollback }: {
  write: () => Promise<T>;
  apply?: () => void;
  rollback?: () => void;
}): Promise<WriteOutcome<T>> {
  const optimistic = writeGrade(operation) === "optimistic";
  if (optimistic) apply?.();
  const outcome = await submitWrite(write);
  if (optimistic && outcome.kind === "refused") rollback?.();
  if (!optimistic && outcome.kind === "succeeded") apply?.();
  return outcome;
}

/** The plain sentence for a write whose outcome is unknown: what was asked, and that the page will show the truth after a refresh. */
export function unknownOutcomeMessage(what: string): string {
  return `没有收到${what}的结果，刷新后可以看到是否已完成。`;
}

/** A fresh request id for one intent of a `keyed` write. */
export function newWriteRequestId(): string {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `req_${random.replaceAll("-", "")}`;
}

/**
 * One request id per intent: the same id until the write is confirmed or refused, so a retry after an unknown outcome is
 * recognised by the server as the same act. `settle` with the outcome; a new intent (changed input) calls `reset`.
 */
export function createRequestKey() {
  let current: string | null = null;
  return {
    current(): string { current ??= newWriteRequestId(); return current; },
    settle(outcome: WriteOutcome<unknown>): void { if (outcome.kind !== "unknown") current = null; },
    reset(): void { current = null; },
  };
}
