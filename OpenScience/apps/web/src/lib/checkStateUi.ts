/**
 * What a check on screen may say, in the four words every surface shares (Wave 2, 2026-12-18).
 *
 * A check ends in exactly one of four states, and a screen never lets one stand in for another:
 *
 * - `checked_clean` — the check ran, over something, and found nothing wrong. It always names its denominator.
 * - `empty`         — there was nothing to look at (no data yet); not a pass and not a failure.
 * - `unchecked`     — the check did not run, or does not apply here. Never drawn as a pass.
 * - `unavailable`   — the check could not be read or completed just now; it may be tried again.
 *
 * The delivery gate leaves a succeeded run's mark `clean` when it found nothing to object to, which is also what a run with no
 * claims, or a capability the gate does not apply to, looks like (Wave 1 V1). The run's `claimSummary` is what tells them
 * apart: 「引文已核对 N/N」 is said only over a denominator above zero; anything else is 「未核对」, in a neutral tone.
 *
 * The same mapping lives in the frame (`runVerdictLabel` in `packages/harness-port/src/runtimeUiPanels.mjs`), which cannot import
 * this module; `checkStateUi.test.ts` holds the two equal over a grid of inputs. When `packages/domain/src/checkState.mjs`
 * lands, the four state names are imported from it here and in the frame's parts.
 */

import { CHECK_STATE_VALUES } from "@evimed/domain";

export const CHECK_STATES = CHECK_STATE_VALUES;
export type CheckState = (typeof CHECK_STATE_VALUES)[number];

/** The default words for a state, for a surface that has nothing more specific to say. */
export const CHECK_STATE_WORDS: Readonly<Record<CheckState, string>> = Object.freeze({
  checked_clean: "已检查未发现问题",
  empty: "暂无数据",
  unchecked: "未检查",
  unavailable: "服务暂不可用",
});

/** The delivery gate's marks on a run (`runResearchOutcome`), as the frame state carries them. */
export type RunVerification = "clean" | "unverified" | "unchecked" | "not_reached" | null | undefined | string;

export interface ClaimCounts { total?: unknown; verified?: unknown; unverified?: unknown }

export interface RunVerdict {
  /** The shared state; `issues` is the one outcome that is none of the four: the check ran and objected. */
  state: CheckState | "issues";
  /** The tag text. Empty when the run carries no mark at all, in which case nothing is drawn. */
  label: string;
}

const whole = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);

/**
 * The verdict tag of a finished run. `clean` becomes 「引文已核对 N/N」 only when every one of N > 0 claims was checked; a clean mark over
 * no claims, or over claims some of which were not checked, is never green.
 */
export function runVerdict(verification: RunVerification, claimSummary?: ClaimCounts | null): RunVerdict {
  if (verification === "unverified") return { state: "issues", label: "引文核对未通过" };
  if (verification === "unchecked") return { state: "unavailable", label: "引文核对未完成" };
  if (verification === "not_reached") return { state: "unchecked", label: "未核对" };
  if (verification !== "clean") return { state: "unchecked", label: "" };
  const total = whole(claimSummary?.total);
  if (total <= 0) return { state: "unchecked", label: "未核对" };
  const verified = Math.min(whole(claimSummary?.verified), total);
  // `unverified` is the ledger's own count when it has one; a total that does not add up is not a pass either.
  const open = claimSummary?.unverified === undefined ? total - verified : whole(claimSummary.unverified);
  return open > 0 || verified < total
    ? { state: "unchecked", label: `引文已核对 ${verified}/${total}` }
    : { state: "checked_clean", label: `引文已核对 ${total}/${total}` };
}

/** What reading a report's matrix and its checks came to (`useClaimMatrix`). */
export type ReportMatrixRead = "loading" | "read" | "absent" | "empty" | "failed";
export type ReportChecksRead = "loading" | "ready" | "unavailable" | "failed";

export interface ReportCheckNotice {
  state: CheckState;
  text: string;
  /** Whether the read can be asked again. */
  retry: boolean;
}

/**
 * The one sentence above a live report when its sentence-by-sentence checks are not there to lean on (Wave 1 V2). Silent while they
 * are still being read, and silent when they were read: what passed is never tallied (2026-09-23 ruling), and what did not is said by
 * the report's own 「⚠ N 条未核对」 line. Each way of there being nothing is its own sentence: nothing was written (`unchecked`), the
 * matrix has no claims (`empty`), and a read that failed and may be asked again (`unavailable`, with 重试).
 */
export function reportCheckNotice(matrix: ReportMatrixRead, checks: ReportChecksRead): ReportCheckNotice | null {
  if (matrix === "loading") return null;
  if (matrix === "failed") return { state: "unavailable", text: "逐句证据记录暂时读取不到。", retry: true };
  if (matrix === "absent") return { state: "unchecked", text: "这份报告没有逐句证据记录，没有做逐句核对。", retry: false };
  if (matrix === "empty") return { state: "empty", text: "证据记录里没有逐句结论，没有可核对的内容。", retry: false };
  if (checks === "failed") return { state: "unavailable", text: "核对结果暂时读取不到。", retry: true };
  if (checks === "unavailable") return { state: "unchecked", text: "这份报告没有逐句核对记录，正文里不会出现 ✓ 或 ⚠。", retry: false };
  return null;
}
