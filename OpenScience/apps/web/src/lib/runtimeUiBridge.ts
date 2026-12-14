import type { GeoConversationScope } from "./geoNativeClient";
/**
 * The shell's half of what the kernel's page shows about a run: the run bound
 * to the conversation on screen, folded from the run's own event stream into
 * the one state the frame's cards and panels draw (C9 `run-state`), and the
 * claims and sources of its report (`evidence`).
 *
 * Why the shell and not the frame: the page on the runtime origin has no
 * session of the control plane's and must not get one. The run ledger, the
 * event stream and the file boundary are the shell's, so the shell reads them
 * and hands the frame values — never a path it could fetch, never a token.
 *
 * Hidden knowledge:
 *
 *  - A conversation is bound to the most recent run whose `sessionId` is its
 *    root session. A child's view (a delegated subagent) is the same run, which
 *    is why the caller passes the root session, not the one on screen.
 *  - The stream sends `run/state` first on every attach, so a finished run
 *    speaks at once; `run/progress` is the aggregate every progress surface
 *    renders (C5) and `deliverable/update` carries each planned item and, once
 *    accepted, its receipt — the files the gate took, which are artifacts
 *    before the ledger's own artifact list is final.
 *  - The frame redraws on every message, so the state is sent at most twice a
 *    second (the latest one always arrives), and the evidence — a matrix of up
 *    to hundreds of claims — only when the report it comes from changed.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { listWebAgentRuns, type WebAgentRun } from "./apiClient";
import { runDidNotDeliver } from "./runPresentation";
import { subscribeRunEvents, type RunStreamEvent } from "./runEvents";
import type { SourceRecord } from "./sourceClient";
import { listAllSources } from "./sourceList";

/** One deliverable as the frame reads it (C3 `deliverables[]`). */
export interface FrameDeliverable {
  id: string;
  title: string;
  capability?: string;
  status: string;
  attempts: number;
  lastVerdict?: "pass" | "issues" | "unverified";
  mustFixCount?: number;
  childSessionId?: string;
}

/** The run state the frame receives (C9 `run-state`, plus the run's files and its session). */
export interface FrameRunState {
  stepActions?: Record<string, import("@evimed/domain").RunAction[]>;
  artifactRoles?: Record<string, import("@evimed/domain").ArtifactRole>;
  availableActions?: import("@evimed/domain").RunAction[];
  stalled?: boolean;
  /** The run ended without handing over an analysis (`runDidNotDeliver`): the frame titles its files 「已写出的文件」 (UX-21). */
  didNotDeliver?: boolean;
  partialResearch?: boolean;
  firstFileSeconds?: number;
  errorCode?: string | null;
  runId: string | null;
  sessionId?: string;
  state?: string;
  phase?: string | null;
  verification?: string | null;
  mustFix?: string[];
  title?: string | null;
  progress?: Record<string, unknown> | null;
  claimSummary?: Record<string, unknown> | null;
  artifacts?: string[];
  unverifiedArtifacts?: string[];
  /** The files the run handed over with the kernel's `present` tool, which the kernel's own page draws as cards. */
  presentedFiles?: string[];
  updatedAt?: string;
}

/**
 * The claims and sources behind a run's report (the frame's `evidence`).
 *
 * The sources carry what a source card draws (融合方案 §8.3): the study-type
 * badge's kind, the identifier a reader copies, the quotation the claim rests
 * on and the verdict `claim_verification` reached on it, and any retraction or
 * correction notice Crossref returned. `journal`, `year` and `funding` are
 * optional because the matrix contract does not require them — a card shows
 * what the package recorded and invents nothing.
 */
export interface FrameEvidence {
  runId: string;
  reportPath: string;
  matrixPath: string;
  claims: Array<{ claimId: string; claim: string; claimType: string; status: string; sourceTitle?: string; identifier?: string; url?: string; sourceType?: string }>;
  sources: Array<{
    title: string; identifier?: string; url?: string; sourceType?: string; claims: number;
    journal?: string; year?: string; funding?: string;
    /** The source's own words this report rests on, and whether they were found in it. */
    quote?: string; status?: string; claimId?: string;
    updates?: Array<{ kind: string; noticeDoi: string | null; date: string | null; source: string | null }>;
  }>;
  /**
   * The answer-level evidence grade (§5.8 答案级), computed in code by
   * `@evimed/domain`'s `gradeAnswerEvidence` from the decidable items — the
   * design of each source, how many there are, whether they agree, whether
   * the interval crosses no effect. `U` when they cannot decide, never a
   * guess, and the frame draws no badge for a letter it has no word for.
   */
  grade?: { letter: string; reasons: string[] };
  /**
   * The assumptions the answer holds under (「按：成人 · 肾功能正常 · 非妊娠」).
   * Nothing writes them yet: the plan's clarifications are the run's own notes
   * and reach no surface today, so this stays absent and the row does not
   * draw. It is the seam that lights up when they do.
   */
  premises?: string[];
}

const REPORT_NAME = "clinical-evidence-report.md";

/** The run bound to a conversation: the most recent one on its root session. */
/** On `window`, when a conversation's turn ends: `detail.sessionId`. A module page beside the conversation reads itself again. */
export const CONVERSATION_SETTLED_EVENT = "evimed:conversation-settled";

export function boundRunFor(runs: readonly WebAgentRun[], sessionId: string | null | undefined): WebAgentRun | null {
  if (!sessionId) return null;
  const mine = runs.filter((run) => run.sessionId === sessionId);
  if (!mine.length) return null;
  const at = (run: WebAgentRun) => Date.parse(run.startedAt || run.createdAt) || 0;
  return mine.reduce((latest, run) => (at(run) > at(latest) ? run : latest));
}

/** Plan items of a running run, where the ledger has no deliverables of its own yet. */
function deliverablesFromPlan(run: WebAgentRun): FrameDeliverable[] {
  return (run.planItems ?? []).map((item) => ({ id: item.id, title: item.title, status: item.status, attempts: item.attempts }));
}

function fileTiming(run: WebAgentRun): { firstFileSeconds?: number } {
  if (!run.firstUsefulFileAt || !run.startedAt || !run.finishedAt) return {};
  const start = Date.parse(run.startedAt);
  const file = Date.parse(run.firstUsefulFileAt);
  return file >= start && file <= Date.parse(run.finishedAt) ? { firstFileSeconds: Math.ceil((file - start) / 1000) } : {};
}

/** The frame's state as the ledger record gives it, before any event. */
export function runStateFromRecord(run: WebAgentRun): FrameRunState {
  const record = run as WebAgentRun & { title?: string | null; progress?: Record<string, unknown> | null;
    claimSummary?: Record<string, unknown> | null; deliverables?: FrameDeliverable[]; updatedAt?: string };
  // A successful turn alone says nothing about verification. Only the research record can supply a clean mark.
  const mark = run.verification ?? run.research?.verification ?? null;
  const mustFix = (run.qualityNotices ?? []).flatMap(item =>
    typeof item === "object" && item?.severity === "must-fix"
      ? [[item.title, item.detail].filter(Boolean).join(" · ")] : []);
  const progress = record.progress && typeof record.progress === "object"
    ? record.progress
    : { deliverables: record.deliverables ?? deliverablesFromPlan(run), startedAt: run.startedAt ?? null, updatedAt: run.finishedAt ?? run.startedAt ?? null };
  return {
    runId: run.id,
    stepActions: run.stepActions ?? {}, availableActions: run.availableActions ?? [], stalled: run.stalled === true,
    ...(run.research?.completion === "partial" ? { partialResearch: true } : {}),
    ...fileTiming(run),
    didNotDeliver: runDidNotDeliver(run), errorCode: run.errorCode ?? null,
    sessionId: run.sessionId,
    state: run.status,
    phase: run.phase ?? null,
    verification: mark === "clean" && mustFix.length ? "unverified" : mark,
    mustFix,
    title: record.title ?? run.question ?? null,
    progress,
    claimSummary: record.claimSummary ?? null,
    artifacts: [...(run.artifacts ?? [])],
    artifactRoles: run.artifactRoles ?? {},
    unverifiedArtifacts: [...(run.unverifiedArtifacts ?? [])],
    // A `present` call behind these is drawn by the kernel as a card in the turn, and the run card leaves those to it. A run that
    // was stopped (cancelled, or a runtime that died) has its main document named by the control plane
    // (`terminalPresentation.mjs`): no card exists for it, and leaving it out of the run card as "already drawn" would hide the
    // report it was chosen to point at.
    ...(run.presentedFiles?.length && run.status !== "canceled" && run.status !== "failed" ? { presentedFiles: [...run.presentedFiles] } : {}),
    updatedAt: run.finishedAt ?? run.lastProgressAt ?? run.startedAt,
  };
}

/** An event's own fields, without its envelope. */
function payloadOf(event: RunStreamEvent): Record<string, unknown> {
  return Object.fromEntries(Object.entries(event).filter(([key]) => key !== "seq" && key !== "time" && key !== "type"));
}

/** Whether the run did not deliver, as the state's own status, code and verification say — never guessed from the files. */
function foldDelivery(state: FrameRunState, event: RunStreamEvent): Pick<FrameRunState, "didNotDeliver" | "errorCode"> {
  const status = typeof event.state === "string" ? event.state : state.state;
  const errorCode = typeof event.errorCode === "string" ? event.errorCode : state.errorCode ?? null;
  const verification = typeof event.verification === "string" ? event.verification : state.verification ?? null;
  return { errorCode, didNotDeliver: runDidNotDeliver({ status, errorCode, verification } as unknown as WebAgentRun) };
}

/** Folds one stream event into the frame's state; events it does not read leave the state as it was. */
export function foldRunEvent(state: FrameRunState, event: RunStreamEvent): FrameRunState {
  const at = event.time || state.updatedAt;
  if (event.type === "run/state") {
    return {
      ...state,
      state: typeof event.state === "string" ? event.state : state.state,
      artifactRoles: event.artifactRoles && typeof event.artifactRoles === "object" ? event.artifactRoles as FrameRunState["artifactRoles"] : state.artifactRoles,
      stepActions: event.stepActions && typeof event.stepActions === "object" ? event.stepActions as FrameRunState["stepActions"] : state.stepActions,
      availableActions: Array.isArray(event.availableActions) ? event.availableActions as import("@evimed/domain").RunAction[] : state.availableActions,
      stalled: event.stalled === true,
      phase: typeof event.phase === "string" ? event.phase : state.phase ?? null,
      verification: typeof event.verification === "string" ? event.verification : state.verification ?? null,
      ...foldDelivery(state, event),
      updatedAt: at,
    };
  }
  if (event.type === "run/progress") {
    const progress = payloadOf(event);
    // A progress frame without deliverables keeps the ones the item frames gave.
    const deliverables = Array.isArray(progress.deliverables) ? progress.deliverables : state.progress?.deliverables;
    return { ...state, progress: { ...progress, ...(deliverables ? { deliverables } : {}) }, updatedAt: at };
  }
  if (event.type === "deliverable/update" && typeof event.id === "string" && event.id) {
    const previous = Array.isArray(state.progress?.deliverables) ? (state.progress?.deliverables as FrameDeliverable[]) : [];
    const current = previous.find((item) => item.id === event.id);
    const receipt = event.receipt && typeof event.receipt === "object" ? event.receipt as { files?: Array<{ path?: unknown }>; attempt?: unknown } : null;
    const next: FrameDeliverable = {
      ...current,
      id: event.id,
      title: typeof event.title === "string" && event.title ? event.title : current?.title ?? event.id,
      ...(typeof event.capability === "string" && event.capability ? { capability: event.capability } : {}),
      status: typeof event.status === "string" ? event.status : current?.status ?? "planned",
      attempts: Math.max(current?.attempts ?? 0, typeof receipt?.attempt === "number" ? receipt.attempt : 0),
      ...(typeof event.childSessionId === "string" && event.childSessionId ? { childSessionId: event.childSessionId } : {}),
    };
    const deliverables = current ? previous.map((item) => (item.id === event.id ? next : item)) : [...previous, next];
    // The files a receipt names were accepted by the gate: they are the
    // run's artifacts already, whatever the ledger's list says so far.
    const accepted = (receipt?.files ?? []).map((file) => file?.path).filter((path): path is string => typeof path === "string" && path.length > 0);
    const artifacts = accepted.length ? [...new Set([...(state.artifacts ?? []), ...accepted])] : state.artifacts;
    return { ...state, progress: { ...(state.progress ?? {}), deliverables }, artifacts, updatedAt: at };
  }
  return state;
}

/**
 * At most one send per interval, the latest state always arriving: the first
 * send goes at once, anything within the interval is held and the last of it
 * goes at the interval's end.
 */
export function createThrottledSender<T>(send: (value: T) => void, intervalMs = 500) {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { value: T } | null = null;
  const fire = () => {
    timer = null;
    if (!pending) return;
    const { value } = pending;
    pending = null;
    last = Date.now();
    send(value);
  };
  return {
    push(value: T) {
      pending = { value };
      if (timer) return;
      const wait = last + intervalMs - Date.now();
      if (wait <= 0) fire();
      else timer = setTimeout(fire, wait);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}

/** The report a run delivered (accepted first, then written but not accepted). */
export function reportPathOf(state: FrameRunState): string | null {
  const paths = [...(state.artifacts ?? []), ...(state.unverifiedArtifacts ?? [])];
  return paths.find((path) => path.split("/").pop() === REPORT_NAME) ?? null;
}

export interface FrameRunBindingOptions {
  scope?: GeoConversationScope;
  readRuns?: () => Promise<WebAgentRun[]>;
  /** The root session of the conversation on screen; null while none is open. */
  sessionId: string | null;
  /** Off until the frame's bridge is listening. */
  enabled: boolean;
  postRunState: (state: FrameRunState) => void;
  postEvidence: (evidence: FrameEvidence | null) => void;
  /**
   * Told each time the conversation's bound run is read from the ledger — the
   * record itself, or null when it has none. For what the shell shows beside the
   * frame rather than in it (the strip for a data source the run went without),
   * so it need not poll the ledger a second time.
   */
  onRun?: (run: WebAgentRun | null) => void;
  /** How often the ledger is asked for a newer run while none is running. */
  pollMs?: number;
}

/**
 * Keeps the frame's run state current for the conversation on screen: binds
 * the run, follows its stream, re-reads its record when it ends, and looks for
 * a newer run while the bound one is not running (a follow-up question in the
 * same conversation is a new run). Clears the frame's state when the
 * conversation changes or has no run.
 */
export function useFrameRunBinding({ scope, readRuns, sessionId, enabled, postRunState, postEvidence, onRun, pollMs = 20_000 }: FrameRunBindingOptions): void {
  const posts = useRef({ postRunState, postEvidence, onRun });
  posts.current = { postRunState, postEvidence, onRun };

  useEffect(() => {
    if (!enabled || !sessionId) {
      if (enabled) { posts.current.postRunState({ runId: null }); posts.current.postEvidence(null); posts.current.onRun?.(null); }
      return undefined;
    }
    let active = true;
    let state: FrameRunState = { runId: null };
    let unsubscribe: (() => void) | null = null;
    let evidenceKey = "";
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const sender = createThrottledSender<FrameRunState>((value) => posts.current.postRunState(value));

    const refreshEvidence = () => {
      if (scope) { posts.current.postEvidence(null); return; }
      const reportPath = reportPathOf(state);
      const key = reportPath && state.runId ? `${state.runId}:${reportPath}:${state.state}:${(state.artifacts ?? []).length}` : "";
      if (key === evidenceKey) return;
      evidenceKey = key;
      if (!reportPath || !state.runId) { posts.current.postEvidence(null); return; }
      const runId = state.runId;
      // The reader is its own chunk (`frameEvidence.ts`): a report's matrix
      // exists only once a run has delivered, never at the first paint.
      void import("./frameEvidence").then(({ readFrameEvidence }) => readFrameEvidence(runId, reportPath)).then((evidence) => {
        if (active && state.runId === runId) posts.current.postEvidence(evidence);
      }).catch(() => { /* the tabs say there is nothing yet; the next change reads again */ if (active) evidenceKey = ""; });
    };
    const settledRuns = new Set<string>();
    const publish = () => {
      sender.push(state);
      refreshEvidence();
      // A turn that ended may have written to the project the page beside it shows; polling would find out tens of seconds later.
      const terminal = state.state === "succeeded" || state.state === "failed" || state.state === "canceled";
      // A short native turn can finish between ledger reads: observing its
      // terminal record is sufficient, even when its running state was missed.
      if (state.runId && terminal && !settledRuns.has(state.runId)) {
        settledRuns.add(state.runId);
        window.dispatchEvent(new CustomEvent(CONVERSATION_SETTLED_EVENT, { detail: { sessionId } }));
      }
    };

    const bind = (run: WebAgentRun | null) => {
      if (!active) return;
      posts.current.onRun?.(run);
      if (!run) {
        if (state.runId !== null) { state = { runId: null }; publish(); }
        else if (!unsubscribe) { sender.push(state); posts.current.postEvidence(null); }
        return;
      }
      const sameRun = state.runId === run.id;
      state = sameRun ? { ...runStateFromRecord(run), progress: state.progress ?? runStateFromRecord(run).progress } : runStateFromRecord(run);
      publish();
      if (sameRun && unsubscribe) return;
      unsubscribe?.();
      if (scope) return;
      unsubscribe = subscribeRunEvents(run.id, (event) => {
        if (!active || state.runId !== run.id) return;
        const before = state.state;
        state = foldRunEvent(state, event);
        publish();
        // The end of a run is when its record carries the final files and title.
        if (event.type === "run/state" && before === "running" && state.state !== "running") schedule(0);
      });
    };

    const lookup = async () => {
      try {
        const runs = await (readRuns ? readRuns() : listWebAgentRuns());
        bind(boundRunFor(runs, sessionId));
      } catch { /* the ledger is unreachable for now; the next poll asks again */ }
      if (active && (scope || state.state !== "running")) schedule(scope && state.state === "running" ? 3000 : pollMs);
    };
    function schedule(ms: number) {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(() => { pollTimer = null; void lookup(); }, ms);
    }

    void lookup();
    return () => {
      active = false;
      if (pollTimer) clearTimeout(pollTimer);
      unsubscribe?.();
      sender.cancel();
    };
  }, [sessionId, enabled, pollMs, scope, readRuns]);
}

/** One knowledge-base source the frame's `@` menu offers (`kb-result` items). */
export interface FrameKnowledgeItem {
  id: string;
  title: string;
  detail?: string;
}

const KNOWLEDGE_CACHE_MS = 30_000;
const knowledgeCache = new Map<string, { at: number; items: Promise<SourceRecord[]> }>();

/** The project's readable sources, fetched at most every 30 s: the `@` menu asks on every keystroke.
 *  Readable, not understood: a document can be named as soon as its text is read (2026-09-24). */
function parsedSources(projectId: string): Promise<SourceRecord[]> {
  const cached = knowledgeCache.get(projectId);
  if (cached && Date.now() - cached.at < KNOWLEDGE_CACHE_MS) return cached.items;
  const items = listAllSources(projectId, { state: "ready" }).then((records) => records.filter((item) => !item.deletedAt));
  knowledgeCache.set(projectId, { at: Date.now(), items });
  items.catch(() => { if (knowledgeCache.get(projectId)?.items === items) knowledgeCache.delete(projectId); });
  return items;
}

/** A source's name for a reader: its file's name, never its id. */
function sourceTitle(record: SourceRecord): string {
  const path = record.payload.paths?.[0] ?? "";
  return path.slice(path.lastIndexOf("/") + 1) || record.id;
}

/**
 * The `@` menu's answer for one query: the project's parsed sources whose name
 * or summary contains it, at most twenty. Only parsed sources, because the
 * reference points the run at the parsed text, which a queued source does not
 * have yet.
 */
export async function searchKnowledgeSources(projectId: string, query: string): Promise<FrameKnowledgeItem[]> {
  const needle = query.trim().toLowerCase();
  const records = await parsedSources(projectId);
  return records
    .filter((record) => /^src_[A-Za-z0-9_-]{1,120}$/.test(record.id))
    .map((record) => {
      const summary = record.payload.outputs?.summary?.trim();
      return { id: record.id, title: sourceTitle(record), ...(summary ? { detail: summary.length > 80 ? `${summary.slice(0, 79)}…` : summary } : {}) };
    })
    .filter((item) => !needle || item.title.toLowerCase().includes(needle) || (item.detail?.toLowerCase().includes(needle) ?? false))
    .slice(0, 20);
}

/** Forget cached source lists (tests; a project switch refetches anyway). */
export function forgetKnowledgeSources(): void {
  knowledgeCache.clear();
}

/** One conversation the kernel's full-text index found (`search-result` items). */
export interface FrameSessionSearchItem {
  sessionId: string;
  title: string;
  snippet: string;
}

/** What a search over the project's conversations came back with. */
export interface FrameSessionSearchResult {
  ok: boolean;
  items: FrameSessionSearchItem[];
  hasMore: boolean;
  /** A short code when `ok` is false: `search_unavailable`, `search_failed`, `search_timeout`, `aborted`. */
  error?: string;
}

/** A search over the conversations of the project on screen. */
export type FrameSessionSearch = (query: string, signal?: AbortSignal) => Promise<FrameSessionSearchResult>;

let sessionSearch: FrameSessionSearch | null = null;
const sessionSearchListeners = new Set<() => void>();
const announceSessionSearch = () => { for (const listener of [...sessionSearchListeners]) listener(); };

/**
 * Offers the kernel's full-text session search to the rest of the shell. The
 * frame route calls it once its bridge is ready and releases it when the frame
 * goes; only the frame can ask the kernel, because only the frame holds the
 * connection. Returns the release.
 */
export function provideFrameSessionSearch(search: FrameSessionSearch): () => void {
  sessionSearch = search;
  announceSessionSearch();
  return () => {
    if (sessionSearch !== search) return;
    sessionSearch = null;
    announceSessionSearch();
  };
}

const unavailableSearch: FrameSessionSearch = () => Promise.resolve({ ok: false, items: [], hasMore: false, error: "search_unavailable" });

/**
 * The shell's handle on the kernel's conversation search (for the task list's
 * search box): `available` while a research frame is open and ready, and
 * `search(query, signal)` resolving — never rejecting — with the matches, or
 * `ok: false` and a code when the frame is gone, the kernel refused, or eight
 * seconds passed.
 */
export function useRuntimeSessionSearch(): { available: boolean; search: FrameSessionSearch } {
  const current = useSyncExternalStore(
    (listener) => { sessionSearchListeners.add(listener); return () => { sessionSearchListeners.delete(listener); }; },
    () => sessionSearch,
    () => null,
  );
  return { available: current !== null, search: current ?? unavailableSearch };
}
