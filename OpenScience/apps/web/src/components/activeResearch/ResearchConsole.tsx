import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { workStateLabel } from "@evimed/domain";
import { listWebAgentRuns, type WebAgentRun } from "@/lib/apiClient";
import { useResearchObservation, ROOT_AGENT, type ObservedCall, type Observation } from "@/lib/researchObservation";
import type { ResearchTeamDetail, ResearchTeamSummary } from "@/lib/researchTeamClient";
import { ResearchPresentation } from "./ResearchPresentation";
import { previewScene, researchScene, type NotebookFacts } from "./haloflux/haloFluxScene";
import type { ObservedRun } from "./researchRunState";

const RUN_WORD: Record<string, string> = {
  running: workStateLabel("running"), succeeded: workStateLabel("done"), failed: workStateLabel("failed"), canceled: workStateLabel("stopped"), cancelled: workStateLabel("stopped"),
};
/** How long a round may be silent, with nothing under way, before the console says it is waiting on the model. */
export const QUIET_MS = 20_000;

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);

/** 228:28:33 — hours keep counting past a day, the way a long study is read. */
export function elapsedClock(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "--:--:--";
  const total = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

async function readRun(runId: string): Promise<WebAgentRun | null> {
  const runs = await listWebAgentRuns();
  return runs.find(item => item.id === runId) ?? (await listWebAgentRuns({ archived: true })).find(item => item.id === runId) ?? null;
}

/** One round of a 课题 as it is followed: its stream folded (`useResearchObservation`), its record, and a clock while it runs. */
export interface ResearchRound {
  runId: string | null;
  model: Observation;
  connected: boolean;
  run: WebAgentRun | null;
  /** The round's state: the stream's while it is open, else the record's. */
  state: string | null;
  live: boolean;
  now: number;
}

/**
 * Follows the 课题's latest round. The page holds one, so the console and the 过程 tab read the same stream; `onObserved` is the
 * page's one account of whether the round is going (`runLive`).
 */
export function useResearchRound(runId: string | null, onObserved?: (observed: ObservedRun | null) => void, ticking = false): ResearchRound {
  const [run, setRun] = useState<WebAgentRun | null>(null);
  const { model, connected } = useResearchObservation(runId, run?.progress ?? null);
  const report = useRef(onObserved); report.current = onObserved;
  useEffect(() => { if (runId) report.current?.({ runId, state: model.state ?? null, connected }); }, [runId, model.state, connected]);
  useEffect(() => () => report.current?.(null), [runId]);
  // Only the latest read lands: an initial read that answers after the terminal refresh must not put back a running record.
  const reads = useRef(0);
  useEffect(() => {
    setRun(null);
    if (!runId) return undefined;
    let active = true; const request = ++reads.current;
    void readRun(runId).then(record => { if (active && request === reads.current) setRun(record); }).catch(() => {});
    return () => { active = false; };
  }, [runId]);
  // The record carries the round's totals once it ends: read it again when the stream says so.
  useEffect(() => {
    if (!runId || !model.state || model.state === "running") return undefined;
    let active = true; const request = ++reads.current;
    void readRun(runId).then(record => { if (active && request === reads.current && record) setRun(record); }).catch(() => {});
    return () => { active = false; };
  }, [runId, model.state]);
  const state = runId ? model.state ?? run?.status ?? null : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (state !== "running" && !ticking) return undefined;
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, [state, ticking]);
  return { runId, model, connected, run, state, live: state === "running", now };
}

/** What the notebook says, for the console's checks and counters. */
export function notebookFacts(detail: ResearchTeamDetail | null): NotebookFacts | null {
  if (!detail) return null;
  const { counts, deliverables, reviews, plan } = detail.notebook;
  const latest = deliverables.at(-1) ?? null;
  return {
    findings: counts.findings, verified: counts.verified, analyses: counts.analyses ?? counts.runs, reproduced: counts.reproduced ?? 0,
    report: latest?.numbers ? { stated: latest.numbers.stated, untraced: latest.numbers.untraced, version: latest.versions ?? 1 } : null,
    reviews: reviews.length, issues: reviews.at(-1)?.issues ?? null, amendments: plan?.amendments.length ?? 0, planned: Boolean(plan),
  };
}

/**
 * Anatomy: the research console of the 课题 on show — the light ring drawing the real round and six instrument panels
 * (`HaloFluxConsole`), with 「全屏观测」. With no 课题 it is the console switched on with no signal, and `footer` carries the recipe.
 * States: no 课题; starting (a runtime coming up); a round going (an operation under way, or the model silent); between rounds or
 * closed (still, dimmed).
 * Verification: ResearchConsole.test.tsx, haloFluxScene.test.ts.
 */
export function ResearchConsole({ team, detail, round, footer }: {
  team: ResearchTeamSummary | null; detail: ResearchTeamDetail | null; round: ResearchRound; footer?: ReactNode;
}) {
  const { model, run, state, live, connected, now } = round;
  const progress = model.progress;
  const starting = team?.status === "starting" || Boolean(team && team.status === "active" && !team.latestRun);
  const started = progress?.startedAt ?? run?.startedAt ?? (starting ? team?.statusAt ?? null : null);
  const startedMs = started ? Date.parse(started) : Number.NaN;
  const finishedMs = run?.finishedAt ? Date.parse(run.finishedAt) : Number.NaN;
  const elapsed = number(run?.durationMs) ?? (Number.isFinite(startedMs) && Number.isFinite(finishedMs) ? finishedMs - startedMs
    : Number.isFinite(startedMs) && (live || starting) ? Math.max(0, now - startedMs) : null);
  // The raw aggregate, so an absent token count stays unknown rather than zero.
  const usage = obj((progress as { usage?: unknown } | null)?.usage) ?? obj(run?.usage) ?? obj(run?.progress?.usage);
  const toolTotal = Math.max(model.callCount, Object.values(progress?.phaseCounts ?? {}).reduce((sum, value) => sum + value, 0));
  const running = model.calls.some(call => call.state === "running");
  const lastAt = model.lastEventAt ?? (Number.isFinite(startedMs) ? startedMs : null);
  const quietSince = live && !running && lastAt !== null && now - lastAt >= QUIET_MS ? lastAt : null;
  const status = starting && !live ? "正在启动" : live ? (connected ? (quietSince !== null ? "等待模型" : "实时") : "重新连接") : state ? RUN_WORD[state] ?? "已结束" : "等待开始";
  const sessionLabel = (call: ObservedCall) => (call.agent === ROOT_AGENT ? null : model.agents.get(call.agent)?.label ?? null);
  const facts = useMemo(() => notebookFacts(detail), [detail]);
  const scene = !team ? previewScene() : researchScene({
    title: team.name ?? team.title, status, clock: elapsedClock(elapsed), live, starting: starting && !live, active: live && connected && running, quietSince,
    model, stage: detail?.stage ?? team.stage, steps: detail?.steps ?? team.steps ?? [], sessionLabel,
    metrics: { requests: number(usage?.requests), tokensIn: number(usage?.inputTokens), tokensOut: number(usage?.outputTokens), toolTotal, cost: number(usage?.costCny) },
    notebook: facts, pinned: null, startedMs: Number.isFinite(startedMs) ? startedMs : null, endedMs: Number.isFinite(finishedMs) ? finishedMs : null, now,
  });
  return <section aria-label="研究光环" data-observatory={!team ? "empty" : live ? "live" : starting ? "starting" : "ended"}>
    <ResearchPresentation scene={scene} footer={footer} />
  </section>;
}
