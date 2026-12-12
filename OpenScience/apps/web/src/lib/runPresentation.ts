import { errorCodeMessage, runOutcomeKind, runStatusWord, workStateLabel } from "@evimed/domain";
import type { WebAgentRun } from "@/lib/apiClient";
import { formatDate, formatDay, formatRelativeTime } from "@/lib/format";
import { capabilityTitle } from "@/lib/researchAgentUi";

/**
 * The five states a run is shown in, and the one rule that picks them.
 *
 * The sidebar and the ledger used to carry a rule each and disagreed about the
 * same run: amber in the sidebar (delivered, verdict still open), grey or green
 * in the ledger, which had no amber branch at all (2026-09-18 review, B §3d).
 * Both now read this function and render its answer through `RunStatusDot`.
 *
 * `review` is a phase and not a status: the run delivered, and something in
 * the gate's verdict is still open. It is its own state because an accepted
 * run and one waiting on a person are not the same result.
 */
export type RunStateKey = "running" | "done" | "review" | "failed" | "canceled";

export interface RunStatePresentation {
  key: RunStateKey;
  /** The word that always travels with the dot — colour is never the only carrier. */
  label: string;
}

export const RUN_STATE_LABEL: Record<RunStateKey, string> = {
  running: workStateLabel("running"),
  done: workStateLabel("done"),
  // 「待核对」 keeps one meaning only: a run that delivered with a verdict still open. The inbox's own wait is
  // 「待你核对」, a report's open claims are 「未核对」, and a payment under confirmation is the GEO agent's word.
  review: "待核对",
  // Not 「失败」: a run the stall detector stopped, one refused for a missing credential and one whose package the gate could not
  // read all land here, and none of those says the science failed.
  failed: workStateLabel("failed"),
  canceled: workStateLabel("stopped"),
};

export function runState(run: WebAgentRun): RunStatePresentation {
  // One function for every surface that names a run's state (UX-5): the sidebar here and the inbox's
  // notice on the server read the same words from the domain. 「待核对」 is a delivered run with something
  // still open — a verification mark, a degraded phase or claims not yet checked; 「未完成」 is a run that
  // did not deliver, including one whose analysis never ran.
  return runStatusWord(run);
}

/**
 * The template every capability-card brief starts with
 * (`capabilityBrief` in `@evimed/domain`: 「请以「X」能力完成以下任务：」).
 *
 * Stripped where a title is made, never where the brief is made — the brief
 * stays byte-identical because the gate reads it as the expectation. This is a
 * closed, product-owned template matched by its exact shape, not a pattern
 * over open prose: twelve runs of one capability all began with the same
 * twenty characters, and a truncated row showed nothing else.
 */
const CAPABILITY_BRIEF_PREAMBLE = /^请以「[^」\n]{1,40}」能力完成以下任务[:：]\s*/;

/** The question as a reader asked it, without the capability-card preamble. */
export function runQuestion(run: Pick<WebAgentRun, "question">): string | null {
  const question = run.question?.replace(CAPABILITY_BRIEF_PREAMBLE, "").trim();
  return question ? question : null;
}

/**
 * What to call a run in a list: the title the ledger holds, else its question,
 * else the capability's product name, else a sentence saying the brief was not
 * recorded.
 *
 * The ledger's `title` comes first because it is the one a researcher may have
 * set by hand (`titleSource: "user"`, locked against every automatic rename),
 * and otherwise the server's own reading of the question.
 *
 * It used to end `return run.id`, and a ledger row whose brief predates the
 * `question` column is exactly the row that reaches that line: the run list a
 * new account opens on was twelve identical `clinical-evidence-synthesis`
 * entries and a `run_c657a9e0…` used as a title. An id is not a name — it is
 * the absence of one — and saying so is more use to a reader than printing it.
 * The id stays reachable in the run's own detail, where it is labelled.
 */
export function runTitle(run: WebAgentRun): string {
  const title = run.title?.trim();
  if (title) return title;
  const question = runQuestion(run);
  if (question) return question;
  const agent = run.effectiveAgentId ?? run.agentId;
  const named = runAgentName(agent);
  if (named) return named;
  if (agent) return agent;
  return "未记录题面的运行";
}

/**
 * The moment a list should date a run by: when it ended, or when it started if
 * it has not. Epoch milliseconds; 0 when the ledger carries neither.
 */
export function runMoment(run: Pick<WebAgentRun, "startedAt" | "finishedAt">): number {
  const at = Date.parse(run.finishedAt ?? run.startedAt ?? "");
  return Number.isNaN(at) ? 0 : at;
}

/** Legacy call boundary; display policy is owned by formatRelativeTime. */
export function relativeTime(ms: number, now = Date.now()): string {
  return ms ? formatRelativeTime(ms, new Date(now)) : "";
}

/**
 * The time of a narrow column, in Beijing time: the elapsed time under a day (`ago` adds the 「前」), then the calendar day —
 * `9月25日` this year, `2025-09-25` before. A column of 64–96 px has no room for the long stamp `relativeTime` writes after a
 * day; the exact instant belongs in the cell's tooltip (`formatDateTime`).
 */
function elapsedOrDay(ms: number, now: number, ago: "" | "前"): string {
  if (!ms) return "";
  const seconds = Math.max(0, Math.floor((now - ms) / 1000));
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟${ago}`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} 小时${ago}`;
  return formatDay(formatDate(ms, "iso"), new Date(now));
}

/** A one-line list's time column (the sidebar): 刚刚 / N 分钟 / N 小时, then the day. */
export function compactTime(ms: number, now = Date.now()): string {
  return elapsedOrDay(ms, now, "");
}

/** A fixed-width time column (a table of steps): 刚刚 / N 分钟前 / N 小时前, then the day. */
export function columnTime(ms: number, now = Date.now()): string {
  return elapsedOrDay(ms, now, "前");
}

/**
 * The second line of a run row: when, and how it came out. Twelve runs of one
 * capability are told apart by this line, not by a longer first one.
 */
export function runMetaLine(run: WebAgentRun, now = Date.now()): string {
  const when = relativeTime(runMoment(run), now);
  // A run the control plane has not yet handed to a runtime says what it is waiting for (R-PERF A2).
  const { label } = run.status === "running" && run.dispatchStatus === "dispatching" ? { label: "正在启动环境" } : runState(run);
  return when ? `${when} · ${label}` : label;
}

/**
 * A run's record changed on this page (renamed, cancelled). The sidebar's
 * recent list reads the same ledger on its own timer; this tells it now.
 */
export const RUNS_CHANGED_EVENT = "evimed:runs-changed";

export function announceRunsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(RUNS_CHANGED_EVENT));
}

/** The answer line every unrouted open-domain question runs on (server:
 *  `OPEN_DOMAIN_ANSWER_AGENT_ID`). It is not a catalog capability, so the
 *  catalog has no title for it and the ledger printed its id (seen in the
 *  2026-09-16 scripted walk). */
export const OPEN_DOMAIN_ANSWER_AGENT_ID = "open-domain-answer";

/** What produced a run, in the product's words, or null for an id with no name. */
export function runAgentName(agent: string | null | undefined): string | null {
  if (agent === OPEN_DOMAIN_ANSWER_AGENT_ID) return "普通问答";
  return capabilityTitle(agent);
}

/* ------------------------------------------------------------------ */
/* What happened to this run, said once                                */
/* ------------------------------------------------------------------ */

/**
 * The outcome classes `@evimed/domain`'s `runOutcomeKind` sorts a run into.
 *
 * Mirrored here because `RUN_OUTCOME_KINDS` is a frozen array of strings and
 * therefore widens to `string` on the way through JSDoc. The domain's own test
 * is what keeps the two lists equal; this one only lets the surfaces switch on
 * the value without a cast at every call site.
 */
export type RunOutcomeKind =
  | "delivered"
  | "qualified"
  | "gated"
  | "stopped"
  | "capped"
  | "upstream"
  | "unknown";

/** One reader-facing verdict on one run: what happened, and whatever the
 *  ledger's own counters can add to it. */
export interface RunOutcome {
  kind: RunOutcomeKind;
  /** The raw ledger code, kept for support — never shown as the message. */
  code: string | null;
  headline: string;
  detail: string | null;
}

/**
 * What to tell the reader about this run — from the one dictionary.
 *
 * This is the only door the two routed run surfaces walk through to reach the
 * error registry, and it exists because there used to be no door at all.
 * RunsPage carried its own 20-key table whose default sentence was
 * "运行未通过核验。", so a run killed by the 15-minute stall detector, a run
 * the researcher cancelled and a run superseded by their own next message were
 * each told their science had failed quality control. A map keyed on the code
 * alone cannot tell those apart, and neither surface had any business owning
 * one.
 *
 * There is deliberately no third field for "what you can do next": every
 * sentence in `ERROR_CODE_MESSAGES` is written to the registry's own rule,
 * "what happened + what you can do", and a per-kind advice line here would be
 * a second dictionary competing with the first — which is the defect being
 * removed, not a feature. `detail` carries only facts the ledger measured, so
 * it is true whatever the code turns out to be.
 */
export function webRunOutcome(run: WebAgentRun): RunOutcome {
  // A cancel is written to the ledger as `runtime_canceled`, but the status
  // alone is enough to name it — and reading the status here means an older
  // record that recorded the cancel without the code still gets the sentence
  // instead of the "no reason recorded" fallback.
  const code = run.errorCode ?? (run.status === "canceled" ? "runtime_canceled" : null);
  return {
    kind: runOutcomeKind({ status: run.status, errorCode: code, verification: run.verification ?? null }) as RunOutcomeKind,
    code: run.errorCode,
    // The finer code is what says why an analysis did not run (UX-4); no other code reads it.
    headline: errorCodeMessage(code ?? "", run.errorDetail ?? run.errorSubCode ?? null),
    detail: livenessDetail(run),
  };
}

/**
 * What the run had done by the time it ended.
 *
 * These counters are already on the wire and both surfaces rendered them only
 * while `status === "running"` — hidden at exactly the moment they explain
 * something. A researcher told their 58-minute run "failed" has no way to
 * tell it apart from one that died in its first minute, and that is the
 * difference between "resume it" and "it never started".
 */
function livenessDetail(run: WebAgentRun): string | null {
  if (run.status === "running") return null;
  const calls = run.observedToolCalls ?? 0;
  if (calls <= 0) return null;
  return `结束前已完成 ${calls} 次检索与工具调用。`;
}

/**
 * Whether this run owes the reader an explanation.
 *
 * A run that delivered explains itself with its files; a run that did not has
 * to say so in words. Keyed on the domain's outcome vocabulary so there is one
 * definition of "delivered" and the surfaces do not each invent theirs.
 */
export function runDidNotDeliver(run: WebAgentRun): boolean {
  // A run still working owes nothing yet. `runOutcomeKind` classifies a
  // `running` record with no code as `unknown` — correctly, since it is not an
  // outcome at all — and without this line the ledger would put
  // 「这次没有完成，系统没有记下原因。」 on top of a 40-minute analysis that is
  // busy succeeding.
  if (run.status === "running") return false;
  const kind = runOutcomeKind({
    status: run.status,
    errorCode: run.errorCode,
    verification: run.verification ?? null,
  }) as RunOutcomeKind;
  return kind !== "delivered" && kind !== "qualified";
}

/* ------------------------------------------------------------------ */
/* Files the run wrote that the gate did not accept                    */
/* ------------------------------------------------------------------ */

/**
 * The ledger field that lists them.
 *
 * This read two candidate names while the server side was landing in parallel,
 * because picking one and being wrong makes the whole affordance render nothing
 * and look exactly like it was never built. The field shipped as
 * `unverifiedArtifacts`; the alternative is gone.
 */
const UNDELIVERED_FILE_KEYS = ["unverifiedArtifacts"] as const;

/**
 * Files this run wrote that no gate accepted.
 *
 * Returns `null` when the ledger does not carry the field at all — which is
 * *not* the same as "there are none", and the surfaces must not say "没有留下
 * 任何文件" on the strength of a field that was never sent. Twenty-eight of
 * 179 finished runs on the host were refused with `artifacts: []` while a
 * complete package sat on disk; nothing deleted those files, they were only
 * unreachable, so an absent field means unknown and an empty array means none.
 */
export function undeliveredFiles(run: WebAgentRun): string[] | null {
  const record = run as unknown as Record<string, unknown>;
  for (const key of UNDELIVERED_FILE_KEYS) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === "string" && item.length > 0);
    }
  }
  return null;
}
