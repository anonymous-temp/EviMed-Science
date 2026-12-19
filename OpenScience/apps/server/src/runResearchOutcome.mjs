/**
 * What a finished run came to as research, as one record (2026-12-12 research-workflow review).
 *
 * The run ledger said whether a run `succeeded`; it did not say whether an analysis took place, how much of the asked work exists,
 * whether the delivery gate looked at it, or whether a reader received a file they could open. "A recorded success is not proof that
 * an analysis took place" (review README). Four facts, each from something the control plane observed, never from prose:
 *
 *   execution     the capability's own engine record (`engineRunRecord.mjs`): computed, partial, not_run, incomplete — or
 *                 `unrecorded` when the run left no engine record (a literature review has none; that is not a failure);
 *   completion    complete / partial / none: the run's terminal status read together with the engine's state and the files that
 *                 exist. A stopped or failed run that left files is `partial`, never `none` (principle 19: the partial result stays);
 *   verification  the delivery gate's mark (`unverified` / `unchecked`), `clean` for a succeeded run the gate left unmarked, and
 *                 `not_reached` for a run that ended before delivery;
 *   delivery      delivered / partial / none: whether a reader holds useful files (non-empty, a deliverable rather than the run's own
 *                 work record or scratch), and whether they are the whole of the work.
 *
 * And the time a reader first held a useful file (`firstUsefulFileAt`): the earlier of the moment the run handed a file over with the
 * kernel's `present` tool and the moment a delivered file last changed, for files that still exist, are non-empty and are useful.
 * The first assistant text is not a useful result; a file is. The last-changed time is an upper bound on when that file became
 * usable — it is never earlier than the content the reader received.
 *
 * Pure functions only. A label for the record: nothing here decides whether a file is delivered.
 *
 * @module runResearchOutcome
 */

import { normalizeWorkspacePath } from "@evimed/domain";
import { CHECK_STATES, normalizeCheckState } from "@evimed/domain/check-state";

export const RESEARCH_EXECUTION_STATES = Object.freeze(/** @type {const} */ (["computed", "partial", "not_run", "incomplete", "unknown", "unrecorded"]));
export const RESEARCH_COMPLETION_STATES = Object.freeze(/** @type {const} */ (["complete", "partial", "none"]));
export const RESEARCH_VERIFICATION_STATES = Object.freeze(/** @type {const} */ (["clean", "unverified", "unchecked", "not_reached"]));
export const RESEARCH_DELIVERY_STATES = Object.freeze(/** @type {const} */ (["delivered", "partial", "none"]));

/**
 * @typedef {{ execution: typeof RESEARCH_EXECUTION_STATES[number], engineRecord?: string, engineCode?: string,
 *   completion: typeof RESEARCH_COMPLETION_STATES[number], verification: typeof RESEARCH_VERIFICATION_STATES[number],
 *   delivery: typeof RESEARCH_DELIVERY_STATES[number], usefulFiles: number }} ResearchOutcome
 */

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The record of one finished run.
 * Never labels a 0-file, 0-claim, or explicitly ungated succeeded run as `clean` (L2 anti-vacuous-truth).
 * @param {{ status: string, verification?: string | null,
 *   engine?: { path: string, state: string, code: string | null } | null, usefulFiles: number,
 *   claims?: number | null, checkedClaims?: number | null, gateChecked?: boolean | null }} input
 * @returns {ResearchOutcome}
 */
export function researchOutcome({ status, verification = null, engine = null, usefulFiles, claims = undefined, checkedClaims = undefined, gateChecked = undefined }) {
  const files = Number.isSafeInteger(usefulFiles) && usefulFiles > 0 ? usefulFiles : 0;
  const state = engine && RESEARCH_EXECUTION_STATES.includes(/** @type {any} */ (engine.state)) ? /** @type {ResearchOutcome['execution']} */ (engine.state) : "unrecorded";
  const succeeded = status === "succeeded";
  /** @type {ResearchOutcome['completion']} */
  let completion;
  if (succeeded && (state === "computed" || (state === "unrecorded" && files > 0))) completion = "complete";
  // A record that says the analysis did not run or had not finished is never complete, whatever the run's status says; what
  // was computed or written stays a partial result.
  else if (state === "computed" || state === "partial" || files > 0) completion = "partial";
  else completion = "none";
  const mark = verification === "unverified" || verification === "unchecked" ? verification : null;
  const claimCount = typeof checkedClaims === "number" && Number.isFinite(checkedClaims)
    ? checkedClaims
    : (typeof claims === "number" && Number.isFinite(claims) ? claims : undefined);
  const vacuousClean = files === 0 || gateChecked === false || (claimCount !== undefined && claimCount <= 0);
  /** @type {ResearchOutcome['verification']} */
  const verified = mark ?? (succeeded ? (vacuousClean ? "unchecked" : "clean") : "not_reached");
  /** @type {ResearchOutcome['delivery']} */
  const delivery = files === 0 ? "none" : completion === "complete" ? "delivered" : "partial";
  return {
    execution: state,
    ...(engine && state !== "unrecorded" && typeof engine.path === "string" && engine.path ? { engineRecord: engine.path.slice(0, 300) } : {}),
    ...(engine?.code && CODE.test(engine.code) ? { engineCode: engine.code } : {}),
    completion,
    verification: verified,
    delivery,
    usefulFiles: files,
  };
}

/**
 * Project a stored or computed research outcome into the shared four-state check vocabulary.
 * Strictly requires positive check evidence (`checkedClaims > 0` or `gateChecked === true`) before answering `checked_clean`.
 * @param {Pick<ResearchOutcome, "verification" | "usefulFiles"> | null | undefined} outcome
 * @param {{ checkedClaims?: number | null, gateChecked?: boolean | null, unavailable?: boolean }} [evidence]
 * @returns {import("@evimed/domain/check-state").CheckState}
 */
export function researchOutcomeCheckState(outcome, evidence = {}) {
  if (evidence?.unavailable === true) return CHECK_STATES.UNAVAILABLE;
  if (!outcome) return CHECK_STATES.UNCHECKED;
  if (outcome.usefulFiles === 0 && outcome.verification !== "unverified") return CHECK_STATES.EMPTY;
  if (outcome.verification !== "clean") return CHECK_STATES.UNCHECKED;
  const count = typeof evidence?.checkedClaims === "number" && Number.isFinite(evidence.checkedClaims)
    ? evidence.checkedClaims
    : undefined;
  const scope = evidence?.gateChecked === true ? "gate" : undefined;
  return normalizeCheckState(CHECK_STATES.CHECKED_CLEAN, { checkedCount: count, scope });
}

/**
 * A stored research outcome read back from the ledger; undefined on any shape it does not recognise, so an odd line degrades to
 * "not recorded", never to an unreadable ledger.
 * @param {unknown} value @returns {ResearchOutcome | undefined}
 */
export function normalizeStoredResearchOutcome(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = /** @type {Record<string, any>} */ (value);
  if (!RESEARCH_EXECUTION_STATES.includes(raw.execution) || !RESEARCH_COMPLETION_STATES.includes(raw.completion)
    || !RESEARCH_VERIFICATION_STATES.includes(raw.verification) || !RESEARCH_DELIVERY_STATES.includes(raw.delivery)) return undefined;
  const files = Number(raw.usefulFiles);
  const record = typeof raw.engineRecord === "string" ? normalizeWorkspacePath(raw.engineRecord) : null;
  return {
    execution: raw.execution,
    ...(record ? { engineRecord: record } : {}),
    ...(typeof raw.engineCode === "string" && CODE.test(raw.engineCode) ? { engineCode: raw.engineCode } : {}),
    completion: raw.completion,
    verification: raw.verification,
    delivery: raw.delivery,
    usefulFiles: Number.isSafeInteger(files) && files >= 0 ? files : 0,
  };
}

/**
 * The first useful file a reader held, and when.
 *
 * @param {{
 *   files: ReadonlyArray<{ path: string, size: number, mtimeMs: number }>,
 *   useful: (path: string) => boolean,
 *   presentedAt?: ReadonlyMap<string, number>,
 *   startedMs: number,
 *   endMs: number,
 * }} input `files` are the run's files as they exist at its end; `presentedAt` the moment each was handed over with `present`
 * @returns {{ path: string, at: string } | null} null when the run left no useful file, or none falls inside the run
 */
export function firstUsefulFile({ files, useful, presentedAt = new Map(), startedMs, endMs }) {
  if (!Number.isFinite(startedMs) || !Number.isFinite(endMs) || endMs < startedMs) return null;
  /** @type {{ path: string, ms: number } | null} */
  let first = null;
  for (const file of files) {
    if (!file || typeof file.path !== "string" || !(Number(file.size) > 0) || !useful(file.path)) continue;
    const handed = presentedAt.get(file.path);
    // A file changed before the run began is an earlier run's; one the run handed over counts from the handover.
    const candidates = [file.mtimeMs, handed].filter((ms) => Number.isFinite(ms) && /** @type {number} */ (ms) >= startedMs && /** @type {number} */ (ms) <= endMs);
    if (candidates.length === 0) continue;
    const ms = Math.min(...(/** @type {number[]} */ (candidates)));
    if (!first || ms < first.ms || (ms === first.ms && file.path < first.path)) first = { path: file.path, ms };
  }
  return first ? { path: first.path, at: new Date(first.ms).toISOString() } : null;
}
