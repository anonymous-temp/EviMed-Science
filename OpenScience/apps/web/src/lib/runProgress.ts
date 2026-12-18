import { RUN_ACTIVITY_PHASE_LABELS_ZH, workStateLabel } from "@evimed/domain";
import type {
  WebAgentRun,
  WebRunActivityPhase,
  WebRunDeliverable,
  WebRunDeliverableStatus,
  WebRunProgress,
  WebRunUsage,
} from "@/lib/apiClient";
import type { RunStreamEvent } from "@/lib/runEvents";
import { formatLingdou } from "@/lib/format";

/**
 * A run's progress, from whichever source is freshest.
 *
 * The ledger stores the last `RunProgress` on the record (contract C5) and the
 * run's event stream publishes each change as `run/progress`. The page used to
 * poll `planItems` every 20 s, only for three running runs, and only while
 * they ran — so a finished run's plan vanished and a delegated one read
 * 「待开始 ×3」 for 25 minutes (review B §4g). Everything here is a count of
 * something observed; nothing is an estimate or a percentage (appendix D §6.1:
 * an agent run has an odometer, never a fuel gauge).
 */

const PHASES: readonly WebRunActivityPhase[] = ["search", "screen", "fulltext", "claims", "write", "deliver"];
const DELIVERABLE_STATES: readonly WebRunDeliverableStatus[] = [
  "planned", "delegated", "submitted", "rejected", "accepted", "delivered", "failed",
];

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function parseDeliverable(value: unknown): WebRunDeliverable | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const id = text(item.id);
  if (!id) return null;
  const status = DELIVERABLE_STATES.includes(item.status as WebRunDeliverableStatus)
    ? item.status as WebRunDeliverableStatus
    // `queued` is the plan index's word for planned-and-waiting; an unknown
    // word is read as planned rather than invented into a state.
    : "planned";
  const verdict = item.lastVerdict;
  return {
    id,
    title: text(item.title) ?? id,
    capability: text(item.capability),
    status,
    attempts: count(item.attempts),
    lastVerdict: verdict === "pass" || verdict === "issues" || verdict === "unverified" ? verdict : undefined,
    mustFixCount: typeof item.mustFixCount === "number" ? count(item.mustFixCount) : undefined,
    childSessionId: text(item.childSessionId),
  };
}

function parseUsage(value: unknown): WebRunUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const usage = value as Record<string, unknown>;
  if (typeof usage.costCny !== "number" || !Number.isFinite(usage.costCny)) return undefined;
  return {
    requests: count(usage.requests),
    inputTokens: count(usage.inputTokens),
    cachedInputTokens: count(usage.cachedInputTokens),
    outputTokens: count(usage.outputTokens),
    costCny: Math.max(0, usage.costCny),
  };
}

/** A `RunProgress` from the wire or the record, or null when it is not one. */
export function parseRunProgress(value: unknown): WebRunProgress | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.deliverables) || !raw.phaseCounts || typeof raw.phaseCounts !== "object") return null;
  const phaseCounts = Object.fromEntries(
    PHASES.map((phase) => [phase, count((raw.phaseCounts as Record<string, unknown>)[phase])]),
  ) as Record<WebRunActivityPhase, number>;
  const sources = (raw.sources ?? {}) as Record<string, unknown>;
  const claims = (raw.claims ?? {}) as Record<string, unknown>;
  return {
    deliverables: raw.deliverables.map(parseDeliverable).filter((item): item is WebRunDeliverable => item !== null),
    phaseCounts,
    currentPhase: PHASES.includes(raw.currentPhase as WebRunActivityPhase) ? raw.currentPhase as WebRunActivityPhase : null,
    sources: { searched: count(sources.searched), included: count(sources.included), fullText: count(sources.fullText) },
    claims: { total: count(claims.total), verified: Math.min(count(claims.verified), count(claims.total) || count(claims.verified)) },
    children: (Array.isArray(raw.children) ? raw.children : [])
      .filter((child): child is Record<string, unknown> => Boolean(child) && typeof child === "object" && typeof (child as Record<string, unknown>).childSessionId === "string")
      .map((child) => ({
        childSessionId: String(child.childSessionId),
        deliverableId: text(child.deliverableId),
        state: (["running", "idle", "done", "failed"] as const).find((state) => state === child.state) ?? "idle",
        lastActivityAt: text(child.lastActivityAt) ?? null,
      })),
    usage: parseUsage(raw.usage),
    startedAt: text(raw.startedAt) ?? null,
    updatedAt: text(raw.updatedAt) ?? "",
  };
}

/**
 * What the event stream has said since the page opened, folded.
 *
 * `run/progress` is the aggregate and wins. Until the first one arrives, the
 * per-item `deliverable/update` frames the stream has published since the
 * kernel migration still move each deliverable's state, so a running run is
 * correct within a second either way. `run/state` carries the terminal state.
 */
export interface LiveRunFold {
  progress: WebRunProgress | null;
  deliverables: Map<string, Partial<WebRunDeliverable> & { id: string }>;
  state: string | null;
}

export function foldRunEvents(events: readonly RunStreamEvent[]): LiveRunFold {
  const fold: LiveRunFold = { progress: null, deliverables: new Map(), state: null };
  for (const event of events) {
    if (event.type === "run/progress") {
      const progress = parseRunProgress(event.progress ?? event);
      if (progress) fold.progress = progress;
    } else if (event.type === "deliverable/update") {
      const item = parseDeliverable(event);
      if (item) fold.deliverables.set(item.id, { ...fold.deliverables.get(item.id), ...item });
    } else if (event.type === "run/state" && typeof event.state === "string") {
      fold.state = event.state;
    }
  }
  return fold;
}

/** The run's progress: the live aggregate, else the one stored on the record. */
export function runProgressOf(run: WebAgentRun, live?: LiveRunFold | null): WebRunProgress | null {
  return live?.progress ?? parseRunProgress(run.progress) ?? null;
}

/**
 * The run's deliverables, kept after the run ends (contract C3), from the
 * freshest source: live progress, the stored progress, the record's own list,
 * and — for a record written before either existed — the old `planItems`.
 */
export function runDeliverables(run: WebAgentRun, live?: LiveRunFold | null): WebRunDeliverable[] {
  const progress = runProgressOf(run, live);
  const base: WebRunDeliverable[] = progress?.deliverables.length
    ? progress.deliverables
    : (run.deliverables ?? []).map(parseDeliverable).filter((item): item is WebRunDeliverable => item !== null);
  const fromPlan: WebRunDeliverable[] = base.length > 0 ? base : (run.planItems ?? []).map((item) => ({
    id: item.id,
    title: item.title,
    status: item.status === "queued" ? "planned" : item.status,
    attempts: item.attempts,
  }));
  if (!live || live.progress || live.deliverables.size === 0) return fromPlan;
  const merged = fromPlan.map((item) => ({ ...item, ...(live.deliverables.get(item.id) ?? {}) }));
  for (const [id, frame] of live.deliverables) {
    if (!merged.some((item) => item.id === id)) merged.push({ title: id, status: "planned", attempts: 0, ...frame } as WebRunDeliverable);
  }
  return merged;
}

/**
 * What each deliverable state is called on screen: the product's work-state words, one map for every page that lists a plan's items.
 * The ledger's gate words (核对中, 需修改, 已通过核对, 已交付) described the system's own check, and 「核对」 is the word for comparing a
 * quotation with its source; a reader of a research plan is told whether an item is waiting, going, done or not finished.
 */
export const DELIVERABLE_STATUS_LABEL: Record<WebRunDeliverableStatus, string> = {
  planned: workStateLabel("todo"),
  delegated: workStateLabel("running"),
  submitted: workStateLabel("running"),
  rejected: workStateLabel("running"),
  accepted: workStateLabel("done"),
  delivered: workStateLabel("done"),
  failed: workStateLabel("failed"),
};

/**
 * The odometer line: 「检索 6 次 · 纳入 23 篇 · 全文 13 篇 · 结论 41/72 已核对」.
 * Only what has been observed is named; a plain question makes no tool call and gets no line at all (principle 12).
 *
 * A zero is a count too (Wave 1 V4): once a run has searched, 「纳入 0 篇」 is what it found, and 「全文 0 篇」 is what it could read once
 * it tried; a counter is left out only while the phase that produces it has not been seen. A run with no observed phase says nothing.
 * The frame draws the same line from the same record (`runOdometer` in `runtimeUiPanels.mjs`); `runProgress.test.ts` holds the two equal.
 */
export function progressCountsLine(progress: WebRunProgress | null): string {
  if (!progress) return "";
  const { phaseCounts, sources, claims } = progress;
  const parts: string[] = [];
  if (phaseCounts.search > 0) parts.push(`检索 ${phaseCounts.search} 次`);
  if (sources.included > 0 || phaseCounts.search > 0) parts.push(`纳入 ${sources.included} 篇`);
  if (sources.fullText > 0 || phaseCounts.fulltext > 0) parts.push(`全文 ${sources.fullText} 篇`);
  if (claims.total > 0) parts.push(`结论 ${claims.verified}/${claims.total} 已核对`);
  else if (phaseCounts.claims > 0) parts.push("结论 0 条");
  return parts.join(" · ");
}

/** 「正在检索」, or null when no labelled call has happened yet. */
export function currentPhaseLabel(progress: WebRunProgress | null): string | null {
  const phase = progress?.currentPhase;
  if (!phase) return null;
  const labels = RUN_ACTIVITY_PHASE_LABELS_ZH as Record<string, string>;
  return labels[phase] ? `正在${labels[phase]}` : null;
}

/** 「子任务 2/3 进行中」, or null when the run delegated nothing. */
export function childrenLine(progress: WebRunProgress | null): string | null {
  const children = progress?.children ?? [];
  if (children.length === 0) return null;
  const running = children.filter((child) => child.state === "running").length;
  return running > 0 ? `子任务 ${running}/${children.length} ${workStateLabel("running")}` : `子任务 ${children.length} 个`;
}

/**
 * The single most useful sentence on a delivered row:
 * 「72 条结论，68 条引文已核对，4 条未核对」 (review B §4e). From the ledger's
 * `claimSummary`. A summary that says there were no claims says so — 「没有逐句结论可核对」, which is not a pass; no summary at all is
 * nothing (unknown).
 */
export function claimSummaryLine(summary: WebAgentRun["claimSummary"]): string | null {
  if (!summary) return null;
  if (!(summary.total > 0)) return "没有逐句结论可核对";
  const unverified = Math.max(0, summary.unverified ?? summary.total - summary.verified);
  return unverified > 0
    ? `${summary.total} 条结论，${summary.verified} 条引文已核对，${unverified} 条未核对`
    : `${summary.total} 条结论，引文全部已核对`;
}

/** 「0.42 灵豆」 — what this run cost, when the ledger attributed it. */
export function runCostText(usage: WebRunUsage | null | undefined): string {
  return usage ? formatLingdou(usage.costCny) : "";
}
