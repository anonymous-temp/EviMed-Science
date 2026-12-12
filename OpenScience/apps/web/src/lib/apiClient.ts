/**
 * The command boundary: `POST /api/commands/:command` on the control plane.
 *
 * There used to be a second one — Tauri IPC into a packaged desktop shell —
 * and every caller branched on which was present. The shell is gone, so the
 * branch is gone with it rather than staying as a constant that is always
 * false and a code path nothing can reach.
 */
import { assertSessionGeneration, sessionGeneration, StaleSessionError, subscribeSessionBoundary, WEB_SESSION_EXTERNAL_EVENT, WEB_SESSION_SYNC_STORAGE_KEY, WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT } from "./sessionLifecycle";
export { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT } from "./sessionLifecycle";
import { formatDuration } from "./format";
import { ERROR_DETAIL_FIELDS, knownErrorCodeMessage, personAvailability, safeAppReturnPath } from "@evimed/domain";
import { rememberConversationTitles } from "./conversationTitles";
import { canWarmRuntimeOnHost } from "./runtimeUiOrigins";
import {
  archiveShowcaseRecord, getShowcaseProfile, isMemoryShowcaseActive, searchShowcaseMemories, updateShowcaseRecord,
} from "./memoryShowcase";

// The development server proxies the hosted API on the page's own origin.
const rawWebApiBase = import.meta.env.VITE_OPEN_SCIENCE_API_URL?.trim()
  ?? (import.meta.env.MODE === "development" ? "/api" : "");

export const webApiBase = rawWebApiBase.replace(/\/+$/, "");
const PROJECT_KEY = "openScience.projectId";
const CSRF_HEADER = "X-Open-Science-CSRF";
/** Cross-tab invalidation signal only; never a stored session or account identity. */
export { WEB_SESSION_SYNC_STORAGE_KEY } from "./sessionLifecycle";
let webCsrfToken: string | null = null;
let webCsrfRefresh: Promise<string | null> | null = null;

export const hasWebApi = webApiBase.length > 0;

export class BackendUnavailableError extends Error {
  constructor(command: string) {
    super(`No backend is configured for command "${command}".`);
    this.name = "BackendUnavailableError";
  }
}

/** The three ceilings the usage ledger enforces. They are not interchangeable:
 *  the two account ceilings are rolling windows over the last 24 hours and the
 *  last 7 days (`openCostWindows` in usageLedger.mjs, measured in SQL as
 *  `created_at >= now - interval`), so spend ages out continuously instead of
 *  resetting at midnight; a run ceiling is about this one task. Which one
 *  refused decides what the researcher can do next, so it is named. */
export type WebUsageBudgetWindow = "day" | "week" | "run";

/** The currencies the ledger prices in. A closed set, mirroring the control
 *  plane's declaration: a currency outside it is not renamed to CNY here — the
 *  whole bag is dropped, because an amount shown under the wrong currency is
 *  worse than no amount at all. */
export type WebUsageBudgetCurrency = "CNY";

/** What a 402 `usage_budget_exceeded` refusal carries.
 *  `requested` is absent when the ceiling refused admission before pricing. */
export interface WebUsageBudgetDetails {
  window: WebUsageBudgetWindow;
  limit: number;
  committed: number;
  requested?: number;
  currency: WebUsageBudgetCurrency;
  /** How long until this ceiling starts freeing itself. Declared for the two
   *  `credits_*` codes only; `usage_budget_exceeded` states it in a header
   *  instead, which `WebApiError.retryAfterSeconds` reads either way. */
  retryAfterSeconds?: number;
}

export interface WebUsageBudgetRefusal extends WebUsageBudgetDetails {
  /** When this browser saw the refusal. */
  observedAt: string;
}

/** The Chinese name of each ceiling. The two account ceilings say the window
 *  they measure, not a calendar period: nothing resets at midnight or on
 *  Monday. */
export const webUsageBudgetWindowLabels: Record<WebUsageBudgetWindow, string> = {
  day: "近 24 小时额度",
  week: "近 7 天额度",
  run: "单次任务额度",
};

/**
 * The declared specifics of a refusal, or null.
 *
 * Driven by `@evimed/domain`'s `ERROR_DETAIL_FIELDS`, which is the same table
 * the control plane filters the outgoing body against. It used to be restated
 * here — one code, `usage_budget_exceeded`, with its window and currency sets
 * spelled out a second time — and the copies disagreed: the two codes this
 * deployment actually raises (`credits_daily_limit_reached`,
 * `credits_weekly_limit_reached`) reached the browser with the ceiling, the
 * amount and the reset moment computed and then dropped, leaving 「请重试」 as
 * the advice for a ceiling retrying cannot clear.
 *
 * Anything the wire holds beyond the declared keys is dropped rather than
 * handed to a component to interpret, and a value outside a declared closed set
 * is dropped rather than substituted — an amount printed under a currency
 * nobody said it was in is worse than no amount at all.
 */
function parseWebApiErrorDetails(code: string | null, value: unknown): WebUsageBudgetDetails | null {
  const table = ERROR_DETAIL_FIELDS as unknown as Record<string, Record<string, "number" | readonly string[]> | undefined>;
  const shape = code ? table[code] : undefined;
  if (!shape || !value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const accepted: Record<string, number | string> = {};
  for (const [key, rule] of Object.entries(shape)) {
    const candidate = raw[key];
    if (rule === "number") {
      if (typeof candidate === "number" && Number.isFinite(candidate)) accepted[key] = candidate;
    } else if (typeof candidate === "string" && rule.includes(candidate)) {
      accepted[key] = candidate;
    }
  }
  // Every declared shape names these four. A bag missing one is dropped whole
  // rather than rendered with a hole: 「上限 undefined」 is not a sentence, and
  // the registry's own sentence for the code is a better answer than a broken
  // one. The two casts are what the loop above already proved — the value came
  // out of the closed set the domain declared for this key.
  const window = accepted.window;
  const currency = accepted.currency;
  if (typeof window !== "string" || typeof currency !== "string"
    || typeof accepted.limit !== "number" || typeof accepted.committed !== "number") return null;
  return {
    window: window as WebUsageBudgetWindow,
    limit: accepted.limit,
    committed: accepted.committed,
    currency: currency as WebUsageBudgetCurrency,
    ...(typeof accepted.requested === "number" ? { requested: accepted.requested } : {}),
    ...(typeof accepted.retryAfterSeconds === "number" ? { retryAfterSeconds: accepted.retryAfterSeconds } : {}),
  };
}

/**
 * The declared reason of a refusal (`ERROR_DETAIL_FIELDS[code].reason`), or null. Only a value of the closed set the domain declared
 * for the code is kept: a string the wire holds beyond it is dropped rather than shown.
 */
function parseWebApiErrorReason(code: string | null, value: unknown): string | null {
  const table = ERROR_DETAIL_FIELDS as unknown as Record<string, Record<string, "number" | readonly string[]> | undefined>;
  const rule = code ? table[code]?.reason : undefined;
  if (!rule || rule === "number" || !value || typeof value !== "object") return null;
  const candidate = (value as Record<string, unknown>).reason;
  return typeof candidate === "string" && rule.includes(candidate) ? candidate : null;
}

/**
 * How long the control plane says this refusal will keep refusing, in seconds.
 *
 * `Retry-After` is a header (`sendError` in `apps/server/src/security.mjs`) and
 * every client path here read only the JSON body, so a 402 that had already
 * computed the moment the ceiling frees up arrived carrying nothing but
 * "please retry" — advice that provably cannot work while the window is full.
 * Both forms RFC 9110 allows are read: delta-seconds, which is what the control
 * plane sends, and an HTTP-date, because an intermediary may rewrite the first
 * into the second.
 *
 * CROSS-ORIGIN: `Retry-After` is not a CORS-safelisted response header. A
 * deployment serving this bundle from an origin other than the API must name it
 * in `Access-Control-Expose-Headers` or this reads null — which is not an
 * error, the hint is simply omitted and the sentence stands on its own.
 */
export function webRetryAfterSeconds(headers: Headers): number | null {
  const raw = headers.get("Retry-After");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed), 30 * 24 * 60 * 60);
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.round((at - Date.now()) / 1000));
}

let lastUsageBudgetRefusal: WebUsageBudgetRefusal | null = null;

/** The last budget refusal this page load saw, anywhere in the app. The
 *  refusal is raised on whichever page tried to spend and is read on the
 *  account page, which is where a researcher goes to find out what happened.
 *
 *  In memory only, and deliberately not presented as more than that: a reload
 *  or a second tab starts blank, and a refusal raised inside a server-side
 *  worker (a source-understanding job) never passes
 *  through a browser at all. The durable answer is for `/api/account/usage` to
 *  report the configured ceilings and the current rolling committed spend, so
 *  the account page can state the position without a remembered exception;
 *  that endpoint carries neither today. */
export function lastWebUsageBudgetRefusal(): WebUsageBudgetRefusal | null {
  return lastUsageBudgetRefusal;
}

/** One Chinese sentence naming the ceiling and the amounts behind it. */
export function describeWebUsageBudget(details: WebUsageBudgetDetails): string {
  const money = (value: number) => `${value.toFixed(2)} ${details.currency}`;
  const spent = `上限 ${money(details.limit)}，已占用 ${money(details.committed)}`;
  const asked = details.requested === undefined ? "" : `，本次请求还需 ${money(details.requested)}`;
  return `${webUsageBudgetWindowLabels[details.window]}已达上限：${spent}${asked}。`;
}

export class WebApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly requestId: string | null;
  /** The machine-readable specifics the control plane declared for this code,
   *  or null for the codes that declare none — see `ERROR_DETAIL_FIELDS`. */
  readonly details: WebUsageBudgetDetails | null;
  /**
   * Why the refusal happened, when the code declares a closed set of reasons (`ERROR_DETAIL_FIELDS`): a held runtime says
   * `scheduled-task`, `module-step` or `platform-task`, and the sentence a person reads says which. Null for every other refusal; a
   * reason outside the declared set is dropped, never passed on.
   */
  readonly reason: string | null;
  /** Seconds until this refusal is worth attempting again, from the
   *  `Retry-After` header or from the declared details, or null when the
   *  control plane said nothing about time. Never invented: a hint nobody sent
   *  would be a promise this client cannot keep. */
  readonly retryAfterSeconds: number | null;

  constructor(
    message: string,
    envelope: {
      status: number; code?: string | null; requestId?: string | null; details?: unknown;
      retryAfterSeconds?: number | null;
    },
  ) {
    super(message);
    this.name = "WebApiError";
    this.status = envelope.status;
    this.code = envelope.code ?? null;
    this.requestId = envelope.requestId ?? null;
    this.details = parseWebApiErrorDetails(this.code, envelope.details);
    this.reason = parseWebApiErrorReason(this.code, envelope.details);
    // The header first: it is what every refusal with a retryAfterSeconds
    // carries today, across all sixteen status classes, while the body detail
    // exists only for the two credits codes that declare it.
    this.retryAfterSeconds = typeof envelope.retryAfterSeconds === "number" && Number.isFinite(envelope.retryAfterSeconds)
      ? Math.max(0, envelope.retryAfterSeconds)
      : this.details?.retryAfterSeconds ?? null;
    // Remembered here, at the one place every client path constructs the
    // error, rather than at each catch site: "every caller remembers it" is
    // how this detail was lost in the first place.
    if (this.details) lastUsageBudgetRefusal = { ...this.details, observedAt: new Date().toISOString() };
  }
}

/**
 * A wait in the units a person thinks in.
 *
 * Rounded up, always: a sentence that promises the ceiling frees earlier than
 * it does sends the researcher back to be refused a second time, which is the
 * retry loop this whole change exists to stop.
 */
export function describeWebRetryAfter(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds));
  // A wait is rounded up to the minute past the first one — a promise to be
  // early is the one this sentence must not break — and then written the way
  // every duration is (spec §14.4: 「10 分钟」, 「3 小时 12 分」).
  const shown = total < 60 ? total : Math.ceil(total / 60) * 60;
  return `约 ${formatDuration(shown * 1000)}`;
}

/**
 * What the refusal's own clock adds to its sentence, or null.
 *
 * A spend ceiling gets different words from a rate limit because it *is* a
 * different fact. Both account ceilings are rolling windows (`spendAdmission`
 * in `usageMetering.mjs` measures the last 24 hours and the last 7 days), and
 * the moment it reports is when the oldest charge inside the window ages out —
 * the earliest the refusal can lift, freeing that one charge's worth and no
 * more. Saying 「N 分钟后恢复」 would be a promise the ledger never made;
 * naming it as the start of a gradual release is what the number actually
 * means, and it also rules out the reading that budgets reset at midnight.
 */
export function webRetryAfterHint(error: WebApiError): string | null {
  if (error.retryAfterSeconds === null) return null;
  const wait = describeWebRetryAfter(error.retryAfterSeconds);
  const code = error.code ?? "";
  // A spend ceiling only: a runtime hold or a rate limit does free completely
  // at its stated time, and telling someone their 额度 is releasing when the
  // a bounded run merely holds the runtime would be a different false claim.
  const spendCeiling = error.details !== null || code === "usage_budget_exceeded" || /^credits_/.test(code);
  if (spendCeiling) return `${wait}后额度开始释放（按滚动窗口逐笔释放，不是整点清零）。`;
  return `请在${wait}后重试。`;
}

/**
 * What an HTTP status alone can honestly say.
 *
 * The last resort, reached only when the registry has no sentence for the code
 * and the surface offered no wording of its own. It exists because the previous
 * last resort was 「操作未完成，请重试。」 for all sixteen status classes the
 * control plane raises — including 413 (a file over the size ceiling) and 503
 * (a connector the deployment has not configured), where retrying is advice
 * that provably cannot work and, per the over-refusal research, costs more
 * trust than the refusal itself.
 */
function webStatusMessage(status: number): string {
  if (status === 401) return "登录已失效，请重新登录。";
  if (status === 402) return "额度上限已到，这次请求没有开始。";
  if (status === 403) return "当前账号没有执行这项操作的权限。";
  if (status === 404) return "这条记录已不存在，请刷新后再试。";
  if (status === 409) return "内容已发生变化，请刷新后再试。";
  if (status === 413) return "内容超过了本次请求的大小上限，请拆分后再试。";
  if (status === 423) return "所需资源正被占用，暂时无法执行。";
  if (status === 429) return "请求过于频繁，已被暂时限流。";
  if (status === 400 || status === 422) return "这次请求没有被接受，请检查填写的内容。";
  if (status >= 500) return "服务暂时不可用，请稍后重试。";
  return "操作未完成，请重试。";
}

/** What a surface may say instead of the shared wording, when it knows more. */
export interface WebErrorMessageOverrides {
  /** By error code, for codes the registry has no sentence for. Delete an entry
   *  the day the registry gains that code: the registry wins here on purpose. */
  codes?: Record<string, string>;
  /** By HTTP status, for facts no error code expresses — a revision conflict is
   *  the only real one, and it reads differently on a document than on a
   *  notification. */
  statuses?: Record<number, string>;
  /** For a failure that never reached the control plane at all: a dropped
   *  connection, an invalid response. */
  fallback?: string;
}

/**
 * One Chinese sentence for any refusal, from the one dictionary.
 *
 * The order is most-specific-first and every step is a fact rather than a
 * guess: the declared numbers, then the registry's sentence for the code, then
 * whatever the surface knows about that code or status, then the status alone.
 *
 * This function exists because four independent tables of Chinese error strings
 * shipped in this bundle at once and disagreed — `runtime_canceled` had two
 * different sentences — while the registry that holds them all rendered zero
 * pixels. A surface that needs different words supplies them through
 * `overrides` and stays one caller of one dictionary.
 */
export function webErrorMessage(error: unknown, overrides: WebErrorMessageOverrides = {}): string {
  if (!(error instanceof WebApiError)) return overrides.fallback ?? "操作未完成，请重试。";
  const code = error.code ?? "";
  if (code === "request_timeout") return "网络超时，请重试。";
  const head = error.details
    ? describeWebUsageBudget(error.details)
    : knownErrorCodeMessage(code)
      ?? overrides.codes?.[code]
      ?? overrides.statuses?.[error.status]
      ?? webStatusMessage(error.status);
  const hint = webRetryAfterHint(error);
  return hint ? `${head}${hint}` : head;
}

export type WebTaskStatus =
  | "queued"
  | "running"
  | "canceling"
  | "succeeded"
  | "failed"
  | "canceled"
  | "timed_out";

export interface WebTask {
  id: string;
  command: string;
  status: WebTaskStatus;
  userId: string;
  projectId: string;
  createdAt: string;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: { code: string; message: string } | null;
}

export interface WebAuditRecord {
  createdAt: string;
  userId: string;
  projectId: string;
  action?: string;
  command: string | null;
  status: "started" | "completed" | "failed";
  target?: string | null;
  bytes?: number | null;
  error: string | null;
}

export interface WebTaskEvent {
  taskId: string;
  command: string;
  userId: string;
  projectId: string;
  status: WebTaskStatus;
  event: string;
  error: { code: string; message: string } | null;
  createdAt: string;
}

export interface WebRuntimeEvent {
  createdAt: string;
  userId: string;
  projectId: string;
  event: string;
  method?: string;
  target?: string;
  status?: number | null;
  durationMs?: number;
  streaming?: boolean;
  kind?: string;
  sandboxMode?: string;
  networkMode?: string;
  cpuLimit?: string;
  memoryLimit?: string;
  pid?: number | null;
  error?: string;
}

export interface WebErrorEvent {
  createdAt: string;
  requestId: string | null;
  method: string | null;
  route: string;
  status: number;
  code: string;
  projectId: string | null;
}

export interface WebSecurityEvent {
  createdAt: string;
  action: string;
  status: "completed" | "failed";
  username: string | null;
  userId: string | null;
  code: string | null;
}

/**
 * A project: its own workspace, run ledger, runtime container and memory
 * scope. The name is the researcher's, in any language; the id is derived
 * by the server and never needs to be seen (contract C4).
 */
export interface WebProject {
  id: string;
  name: string;
  /** How many runs the project holds, when the server counts them. */
  runCount?: number;
  /** The latest run's start in this project, or null for none yet. */
  lastActivityAt?: string | null;
  /**
   * When anything last happened in the project: the latest of its run ledger, its conversations' own last moments and the moment it was
   * made. What the sidebar orders by — a project made a minute ago sorts above one worked in last week. Absent from an older server.
   */
  lastActiveAt?: string | null;
  /** When the project was made, when the control plane keeps it: what tells two projects of one name apart. */
  createdAt?: string | null;
  /** When the project was put away, or null/absent while it is live: an archived project is no place to send a document to. */
  archivedAt?: string | null;
}

export interface WebPluginConfiguration {
  revision: number;
  enabled: boolean;
  /** Whatever the plugin's own schema declares; empty for a plugin with no settings. */
  settings: Record<string, number>;
  /** When this configuration was saved; present on a history row. */
  recordedAt?: string | null;
}

export interface WebPluginState {
  id: string;
  binaryVersion: string;
  /** The tools this bundle registers, as the compatibility record lists them. */
  tools: string[];
  /** The settings this build accepts, with the deployment's own ceilings applied. */
  settingsSchema: Record<string, { min: number; max: number }>;
  desired: WebPluginConfiguration | null;
  effective: WebPluginConfiguration | null;
  phase: "saved" | "pending" | "applying" | "effective" | "rolled_back" | "unavailable" | "failed";
  error: string | null;
  /** The saved configuration is exactly the removal state: disabled, defaults. */
  removed: boolean;
  limits: { minTimeoutMs: number; maxTimeoutMs: number };
}

export interface WebResearchAgentOutput {
  path: string;
  required: boolean;
}

/**
 * What this deployment can truthfully say about one capability, from
 * `GET /api/agents` (or `GET /api/availability`): a label, never a gate.
 * `label` and `text` are the product's own Chinese; the codes are for tests
 * and operators and are never shown.
 */
export type WebAvailabilityState = "source-planned" | "installed" | "executable" | "limited" | "unavailable" | "unverified";

/**
 * What a card or a panel may say about an availability: decided by the REASON, not by the state (R19, plan §5.6 / S4).
 *
 * It was decided by state — 「受限」, 「不可用」 and 「规划中」 were drawn — and a state is not a reason: a tool is `limited` for
 * nine reasons and one of them is the reader's to mend. A deployment whose last run of Meta analysis failed stamped
 * 「受限」 and the sentence of that run (gate, workspace and all) on the card every account opened. Now only a reason a reader
 * can act on is drawn (`personAvailability`: a connector they have not given their own key for, a catalogue item they have
 * not installed, a module their account is not offered, and for a skill they brought the software its own package needs),
 * with the sentence of a small table written for them; everything else stays in the API for operators and in nobody's page.
 * Still a label, never a gate: a card opens the same conversation whatever it says.
 */
export function drawnAvailability(
  availability: Pick<WebCapabilityAvailability, "state" | "reason" | "label" | "text"> | null | undefined,
  surface: "capability" | "skill" = "capability",
): { label: string; text: string } | null {
  return availability ? personAvailability({ ...availability, kind: surface }, surface) : null;
}

export const availabilityIsDrawn = (
  availability: Pick<WebCapabilityAvailability, "state" | "reason" | "label" | "text"> | null | undefined,
  surface: "capability" | "skill" = "capability",
): boolean => drawnAvailability(availability, surface) !== null;

export interface WebCapabilityAvailability {
  kind: "capability" | "tool" | "skill" | "extension";
  id: string;
  /** The exact version the state is about; null for a tool. */
  version: string | null;
  state: WebAvailabilityState;
  label: string;
  text: string;
  reason: { code: string; detail?: string; source: string };
}

export interface WebResearchAgent {
  id: string;
  version: string;
  title: string;
  category: string;
  description: string;
  skill: string;
  estimatedMinutes: [number, number];
  starterPrompts: string[];
  requiredInputs: string[];
  optionalInputs: string[];
  requiredTools: string[];
  optionalTools: string[];
  dataSources: string[];
  outputs: WebResearchAgentOutput[];
  completionChecks: string[];
  runtimeAgent: string;
  /** Absent from a control plane that predates it, and null when it could not be computed: the catalogue is the same either way. */
  availability?: WebCapabilityAvailability | null;
}

export type WebResearchSessionSelection =
  | { mode: "open-domain" }
  | { mode: "specialist"; agentId: string; agentVersion: string };

export interface WebResearchSession {
  originReference?: NonNullable<ReturnType<typeof import("@evimed/domain").conversationReference>> | null;
  sessionId: string;
  mode: "open-domain" | "specialist";
  agentId: string | null;
  agentVersion: string | null;
  runtimeAgent: string | null;
  sourceScope?: string[] | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * The researcher's own switches over their memory. Pausing deletes nothing;
 * `resetMemory` is the separate, explicit act that does.
 */
export interface WebMemorySettings {
  /** No run writes a new memory. */
  learningPaused: boolean;
  /** No run is handed a memory. */
  recallPaused: boolean;
  /** Projects where memory is neither written nor used. */
  pausedProjects: string[];
  updatedAt: string | null;
}

export type WebStructuredMemoryKind =
  | "profile"
  | "preference"
  | "behavior"
  | "project_fact"
  | "analysis"
  | "decision"
  | "correction"
  | "follow_up"
  | "person"
  | "note"
  | "run_summary";

export type WebForgetStatus = "requested" | "executed" | "pending_verification" | "not_executed";

export interface WebForgetRequest {
  id: string;
  text: string;
  at: string;
  status: WebForgetStatus;
}

export interface WebStructuredMemory {
  id: string;
  scope: "user" | "project" | "session" | "organization";
  scopeId: string;
  kind: WebStructuredMemoryKind;
  key: string;
  value: string;
  summary: string;
  origin: "explicit" | "inferred" | "system" | "manual" | "engine" | "unknown" | "imported" | "mixed" | "assistant" | "document" | "opinion";
  attribution?: { schemaVersion: 1; origins: string[]; confirmed: boolean };
  sourcePrivacy?: { schemaVersion: 1; classification: "private" | "unclassified" | "ordinary"; reasons: string[] };
  status: "active" | "pending" | "superseded" | "archived";
  confidence: number | null;
  importance: number;
  sensitive: boolean;
  evidenceCount: number;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
  lastConfirmedAt: string | null;
  /** When a conversation was last handed it, and how bright the map draws it for that: 0 to 1. It decides nothing about recall. */
  lastRecalledAt?: string | null;
  freshness?: number;
  expiresAt: string | null;
  /** Who it came from and how established it is, counted from its evidence
   *  (`recordProvenance` in memorySettings.mjs). Absent from a control plane
   *  older than it. */
  provenance?: WebMemoryProvenance;
  /** The record that replaced this one, and since when it stopped holding —
   *  the timeline's 「曾经如此」. */
  supersededBy?: string | null;
  invalidSince?: string | null;
  /** What the page labels this memory by; absent when there is nothing to say
   *  (and from a control plane older than it). */
  relations?: WebMemoryRelations;
  evidence: Array<{
    sourceType: string;
    sourceRef: string;
    quote: string;
    observedAt: string | null;
    weight: number;
    fingerprint: string;
    /** The project the conversation was held in, when the control plane knows it (a memory of the native engine names the
     *  conversation it came out of this way; it keeps no quotation, so `quote` is empty there). */
    projectId?: string | null;
    /** Exact title correlation for native provenance; absent on older records. */
    conversationTitleKey?: string;
    /** What a memory the platform itself wrote was written from, in the person's words (「从其他 AI 导入」, 「你在两次对话里都这样做」): the
     *  control plane names it for an import and for a choice two conversations made, where there is no conversation to link to. */
    label?: string;
    externalSource?: { operation?: 'ingest'; client: string; sessionId: string; messageId?: string; saidAt: string };
  }>;
  revisions: Array<{
    version: number;
    value: string;
    summary: string;
    status: "active" | "pending" | "superseded" | "archived";
    changedAt: string | null;
    reason: string;
    /** Who made the change and in which run (absent before 2026-09-20). */
    by?: "extraction" | "user" | "system";
    runId?: string;
  }>;
  /**
   * A memory is a file of the engine (`memoryNative.ts` reads it): a topic as its `summary` and the file's text as its `value`;
   * a line of the profile document has the line as its `value`. The server also sends the file's address and hash; the page has
   * no use for them and the type leaves them out so nothing can show them.
   */
  nativeType?: string;
  forgetStatus?: WebForgetStatus;
  /** Present on a line of the profile document: the document the line belongs to. */
  document?: { id: string };
  /** Name-only suggestions for a person card; identity still requires the person's explicit confirmation. */
  possibleSamePerson?: Array<{ id: string; label: string }>;
  /** Older values of a judged profile/preference pair; the newer record is linked when unambiguous. */
  earlierValues?: string[];
  currentPreferenceId?: string;
}

/** Why a memory in force is uncertain, as the control plane names it (`MEMORY_CAVEATS`). */
export type WebMemoryCaveat = "conflict" | "source_retracted" | "source_expired" | "source_changed" | "not_yet_valid";

/** One statement a memory disagrees with. A sensitive one is named and has no text. */
export interface WebMemoryConflictSide {
  id: string;
  status: "active" | "pending";
  scope: string;
  scopeId: string;
  origin: string;
  sensitive: boolean;
  text: string;
  createdAt: string | null;
}

/** The interval a memory holds over, its open disagreements, and the sources it rests on that have changed. */
export interface WebMemoryRelations {
  validity: { from: string | null; until: string | null };
  caveats: WebMemoryCaveat[];
  conflicts: WebMemoryConflictSide[];
  sources: Array<{ type: string; id: string; state: "retracted" | "expired" | "changed" }>;
}

/** The provenance label a memory keeps for good, and its counted strength. */
export interface WebMemoryProvenance {
  basis: "stated" | "confirmed" | "edited" | "inferred" | "tool" | "assistant";
  observations: number;
  runs: number;
  conversations: number;
}

/** How often one memory has been handed to a run, and when it last was. */
export interface WebMemoryUsage {
  count: number;
  lastUsedAt: string | null;
}

export interface WebMemoryProfile {
  /** The authenticated recipient/owner, separate from imported issuer provenance. */
  holder?: { id: string; name: string };
  records: WebStructuredMemory[];
  groups: Record<WebStructuredMemoryKind, WebStructuredMemory[]>;
  /** Memories in force, run summaries not included. */
  activeCount: number;
  pendingCount: number;
  /** What each conversation was about, by its id: the 《…》 in 「来自 9月12日《…》」. */
  conversations?: Record<string, string>;
  /** Per record id. A record with no entry has never been used. */
  usage?: Record<string, WebMemoryUsage>;
  /** What 「记住这一条」 asked and the engine has not written yet. */
  pending?: WebPendingMemory[];
  forgetRequests?: WebForgetRequest[];
}

/** One thing the person asked the page to remember that is not in the list yet (about twelve seconds). */
export interface WebPendingMemory {
  /** A held attribution finding is not a write in progress. */
  reason?: "instruction_origin_uncertain";
  id: string;
  text: string;
  at: string;
  state: "pending" | "retrying" | "confirmation";
  choices?: Array<{ index: number; text: string }>;
}

/** The memory page's search: keyword over everything stored, unioned with the
 *  engine's semantic hits, each read back from its file. */
export interface WebMemorySearch {
  items: WebStructuredMemory[];
  query: string;
  /** How many of the items only the index found. */
  semantic: number;
  conversations?: Record<string, string>;
  usage?: Record<string, WebMemoryUsage>;
}

export type WebAgentRunStatus = "running" | "succeeded" | "failed" | "canceled";

/**
 * A read derived from `status` (plus dispatch/verification/progress), never a
 * second status of its own — the control plane computes it fresh on every
 * read and nothing assigns it directly (§7.1.1, decision 2026-08-24 #20).
 * `degraded` is the one this page groups by: delivered, but with something —
 * unresolved verification, or a partial delivery — a person should look at.
 */
export type WebRunPhase =
  | "reserved" | "dispatched" | "running" | "delivering" | "repairing"
  | "accepted" | "degraded" | "failed" | "canceled";

/**
 * One finding the delivery gate attached to a run (2026-09-18, contract C2).
 *
 * It used to be a flattened English sentence written for the agent that had to
 * repair it, and the ledger and the inbox showed it verbatim. Now the gate's
 * own `code` travels with it and the Chinese `title`/`detail` come from one
 * domain table (`gateIssueText.mjs`). `text` is the old sentence, kept only
 * for old readers: it is never the primary text on screen.
 */
export type WebQualityNoticeSeverity = "safety" | "must-fix" | "advice";

export interface WebQualityNotice {
  code: string;
  check?: string;
  severity: WebQualityNoticeSeverity;
  title: string;
  detail?: string;
  claimId?: string;
  file?: string;
  text: string;
}

/** What one run cost, attributed to it (contract C3). */
export interface WebRunUsage {
  requests: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costCny: number;
}

/** A planned deliverable's state, kept after the run ends (contract C3). */
export type WebRunDeliverableStatus =
  | "planned" | "delegated" | "submitted" | "rejected" | "accepted" | "delivered" | "failed";

export interface WebRunDeliverable {
  id: string;
  title: string;
  capability?: string;
  status: WebRunDeliverableStatus;
  /** Submissions so far; above one means the gate sent it back at least once. */
  attempts: number;
  lastVerdict?: "pass" | "issues" | "unverified";
  mustFixCount?: number;
  childSessionId?: string;
}

/** The medical activity a tool call belongs to (`RUN_ACTIVITY_PHASES`). */
export type WebRunActivityPhase = "search" | "screen" | "fulltext" | "claims" | "write" | "deliver";

/**
 * The one aggregate every progress surface renders (contract C5): published on
 * the run's event stream as `run/progress` and stored on the record as
 * `progress`. Every count is a count of something observed — tool calls,
 * preserved sources, checked claims — never an estimate.
 */
export interface WebRunProgress {
  deliverables: WebRunDeliverable[];
  phaseCounts: Record<WebRunActivityPhase, number>;
  currentPhase: WebRunActivityPhase | null;
  sources: { searched: number; included: number; fullText: number };
  claims: { total: number; verified: number };
  children: Array<{
    childSessionId: string;
    deliverableId?: string;
    state: "running" | "idle" | "done" | "failed";
    lastActivityAt: string | null;
  }>;
  usage?: WebRunUsage;
  startedAt: string | null;
  updatedAt: string;
}

export interface WebAgentRun {
  /** Present on an adopted automatic LoopX continuation; not a goal lifecycle status. */
  automated?: boolean;
  goal?: { id: string; runId: string | null } | null;
  stepActions?: Record<string, import("@evimed/domain").RunAction[]>;
  artifactRoles?: Record<string, import("@evimed/domain").ArtifactRole>;
  availableActions?: import("@evimed/domain").RunAction[];
  stalled?: boolean;
  id: string;
  dispatchId: string | null;
  /**
   * The run's name in every list (contract C3). `titleSource` says where it
   * came from: `user` means a researcher typed it and nothing automatic may
   * overwrite it; `question` and `auto` are the server's reading.
   */
  title?: string | null;
  titleSource?: "auto" | "question" | "user";
  // The question as asked, truncated. A run list keyed only by id is a list of
  // hashes.
  question?: string | null;
  /** How long this capability usually takes, as a range in minutes. */
  estimatedMinutes?: { min: number; max: number } | null;
  usage?: WebRunUsage | null;
  /** The plan, per deliverable, kept after the run ends. */
  deliverables?: WebRunDeliverable[];
  /** Set when this run's session was forked from another session. */
  forkedFrom?: string | null;
  /** The evidence card this conversation was started from (「用这张卡继续研究」). */
  originCardId?: string | null;
  /** How many of the report's claims were checked against a preserved source. */
  research?: {
    execution: "computed" | "partial" | "not_run" | "incomplete" | "unknown" | "unrecorded";
    completion: "complete" | "partial" | "none";
    verification: "clean" | "unverified" | "unchecked" | "not_reached";
    delivery: "delivered" | "partial" | "none";
    usefulFiles: number;
  };
  firstUsefulFileAt?: string;
  claimSummary?: { total: number; verified: number; unverified: number } | null;
  progress?: WebRunProgress | null;
  /** The finer code under `errorCode`, when the ledger recorded one. */
  errorSubCode?: string | null;
  /** For a run whose analysis did not run: the engine's own word (`not_started_missing_input`, …). */
  errorDetail?: string | null;
  /**
   * The data sources a finished run went without — nobody had configured them
   * for this researcher — as registry ids (`CONNECTOR_CREDENTIALS`). The run went
   * on with the sources it had; this is what the conversation offers a form for.
   * Absent when it left nothing out.
   */
  connectorNeeds?: string[];
  dispatchStatus: "dispatching" | "accepted" | "unknown" | "rejected";
  /**
   * What the platform's own bookkeeping calls this run, when it is not the person's conversation (`runRoleOf` in the domain, derived by the
   * server from the route reason it wrote at dispatch): `verification` is the independent re-check of a scheduled task's claim,
   * `programme` a step a module's programme dispatched (虚拟临床研究, 循证 GEO). A list of conversations leaves such a run out
   * (`isConversationRun`); the ledger, the task's page and the module's 「后台步骤记录」 record still hold it. Absent on an ordinary run.
   */
  role?: "verification" | "programme";
  /** Put away by the researcher; the lists leave it out. */
  archived?: boolean;
  /** Removed by the researcher; nothing lists it again. */
  deleted?: boolean;
  sessionId: string;
  mode: "open-domain" | "specialist";
  agentId: string | null;
  agentVersion: string | null;
  runtimeAgent: string | null;
  effectiveAgentId?: string | null;
  effectiveAgentVersion?: string | null;
  effectiveRuntimeAgent?: string | null;
  // Which rule chose that agent: `matched:<id>`, `llm:<confidence>`,
  // `unrouted:open-domain`, or `session-binding`.
  effectiveRouteReason?: string | null;
  model: string;
  status: WebAgentRunStatus;
  phase?: WebRunPhase;
  createdAt: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  errorCode: string | null;
  /** Files the delivery gate accepted. Only these are graded output, and the
   *  control plane reads verification results out of this
   *  list — which is why ungraded files are a separate field rather than a
   *  wider meaning for this one. */
  artifacts: string[];
  /** Files the run wrote under `deliverables/` that no gate accepted. Present
   *  on every run this build records; `[]` means none were written. Older
   *  ledger rows omit it, which is why `undeliveredFiles` distinguishes an
   *  absent field from an empty one. */
  unverifiedArtifacts?: string[];
  /** The files an ordinary conversation handed over with the kernel's `present` tool, which the kernel's own page draws as
   *  cards (the run card leaves those to it). Absent where the run presented none. */
  presentedFiles?: string[];
  /** An ordinary conversation's own files, in the order a reader looks for them; absent on a run a capability took. */
  outputFiles?: string[];
  // "unverified" when a clinical package finished with only process-documentation
  // or presentation gaps and was delivered rather than discarded.
  // "unchecked" when a layer of the gate did not run at all — most often the
  // per-question coverage comparison, whose brief lives in server memory and is
  // lost on restart. Null means every layer ran and none of them objected, so
  // "not checked" must never be reported as null.
  verification?: "unverified" | "unchecked" | null;
  // The gate's findings on a failed or unverified run. Structured since
  // 2026-09-18 (`WebQualityNotice`); a record written before that holds the
  // flattened sentences, which is why both shapes are read.
  qualityNotices?: Array<string | WebQualityNotice>;
  // Liveness for a run that legitimately takes tens of minutes.
  observedMessages?: number;
  observedToolCalls?: number;
  lastProgressAt?: string | null;
  /** How many repair rounds the delivery gate and the run went through, and
   *  the same number split by what was repaired. Both are folded from the
   *  ledger's `learning` event (`normalizeRepairRounds`, agentRuns.mjs) and
   *  have been on the wire since the repair loop shipped. */
  attempts?: number;
  repairRounds?: { content: number; structural: number };
  /** How many times the researcher steered this run mid-flight. */
  corrections?: number;
  /**
   * The durable memories this dispatch recalled — ids, kinds and scopes, never
   * values.
   *
   * Until 2026-09-16 the recall existed only as a file inside the run's
   * container, so a researcher reading an answer could not see what the
   * platform had used about them, and "why did it assume that?" was answerable
   * only by reading a filesystem. Absent on older ledger rows; `[]` never
   * appears, because a dispatch that recalled nothing writes no field.
   */
  memoryRecall?: {
    version: 1;
    state: "not_searched" | "empty" | "hit" | "incomplete" | "unknown";
    partial: boolean;
    operations: { id: string; entry: string; at: string; queryHash: string | null; refs: number[]; coverage: Record<string, string> }[];
    references: { uri: string; contentHash: string; entry: string; source: string; action: "delivered" | "read"; at: string }[];
    turn: { complete: boolean; questionHash: string | null; searchCalls: number; answer: { seq: number; contentHash: string } | null } | null;
  };
  recalledMemories?: { id: string; kind: string; scope: string }[];
  /**
   * The web pages the run read through `web_read`, from its transcripts at the
   * end of the run (contract X5). Absent on a run that read none and on every
   * row written before the field existed. Capped at 24; `pagesReadTotal` says
   * how many it read in all when the list is shorter.
   */
  pagesRead?: WebReadPage[];
  pagesReadTotal?: number;
  /**
   * The phase projection's own diagnostics, attached by `AgentRuns.list()`
   * (agentRuns.mjs:2593). Typed here because the server already sends them and
   * an untyped field is invisible to `tsc` — a later reader would otherwise
   * need a second wire change to see what is already arriving.
   *
   * NOT researcher-facing, and a surface that renders them verbatim is a new
   * defect of exactly the kind this change removes: `phaseNotices` entries are
   * internal state-machine diagnostics in English of the form
   * `illegal_state_transition: running -> succeeded` (agentRuns.mjs:643). They
   * belong in a support affordance — a title attribute, a diagnostics drawer —
   * beside the run id, never in the outcome sentence.
   */
  phaseIllegalTransitions?: number;
  phaseNotices?: string[];
  /**
   * The deliverables a running run is working through, from its own plan
   * projection. Sent for running runs only; a finished run's outcome is its
   * artifacts.
   */
  planItems?: WebRunPlanItem[];
}

/**
 * One web page a run read: where it asked, where the bytes came from, when,
 * whether a browser drew it, the preserved snapshot and its receipt. `official`
 * is the control plane's label for an authority's page (regulator, guideline
 * body, registry), decided from the page's own address.
 */
export interface WebReadPage {
  url: string;
  finalUrl: string;
  title: string;
  site: string;
  fetchedAt: string;
  official: boolean;
  rendered: boolean;
  snapshotPath?: string;
  sha256: string;
  /** The text is DeepSeek Fetch's rendition of the page, not its own bytes (2026-10-17). */
  via?: "deepseek-fetch";
}

export type WebRunPlanItemStatus = "planned" | "queued" | "delegated" | "submitted" | "accepted" | "rejected" | "failed";

export interface WebRunPlanItem {
  id: string;
  title: string;
  status: WebRunPlanItemStatus;
  /** Submissions so far; above one means the gate sent it back at least once. */
  attempts: number;
}


/**
 * What a client can report about a deliverable it produced.
 *
 * Two facts, and only these two: the researcher kept this file, and the
 * researcher revised it. The pair of them is what the control plane distils
 * into a candidate method — an edit with no adoption behind it is somebody
 * rewriting work they rejected, and there is no lesson in that.
 */
export type WebDeliverableFeedbackTrigger = "deliverable-adopted" | "deliverable-edited";

export interface WebDeliverableFeedback {
  trigger: WebDeliverableFeedbackTrigger;
  /** The run that produced the file. The server refuses an id no run in the
   * current project answers to, because the id is copied into the lesson. */
  runId: string;
  /** Workspace-relative path of the deliverable. */
  path: string;
  /** What the researcher changed and why. Only an edit carries one, and it is
   * the whole readable content of the lesson — without it the candidate method
   * says so and asks for it. */
  summary?: string;
}

export interface WebFeedbackEvent {
  id: string;
  projectId: string | null;
  runId: string | null;
  trigger: string;
  subject: { type: string; id: string };
  detail: Record<string, unknown>;
  occurredAt: string;
  recordedAt: string;
}

export interface WebFeedbackRecord {
  event: WebFeedbackEvent;
  /** The distillation job the event completed the evidence for, when it did. */
  distillJobId: string | null;
}

export type WebFileRoot = "workspace" | "base";

export interface WebMetrics {
  createdAt: string;
  server: {
    pid: number;
    uptimeSeconds: number;
    memory: {
      rssBytes: number;
      heapUsedBytes: number;
      heapTotalBytes: number;
      externalBytes: number;
    };
    cpu: {
      userMicros: number;
      systemMicros: number;
    };
    loadAverage: number[];
  };
  project: {
    id: string;
    name: string;
    storage: {
      usedBytes: number;
      maxBytes: number | null;
    };
  };
  tasks: {
    total: number;
    active: number;
    queued: number;
    byStatus: Record<WebTaskStatus, number>;
  };
  runtime: {
    running: boolean;
    kind: string | null;
    startedAt: string | null;
    pid: number | null;
    exitedAt: string | null;
    sandboxMode?: string;
    networkMode?: string | null;
    containerName?: string | null;
    stale?: boolean;
    lastEvent?: string | null;
    lastUpdatedAt?: string | null;
    error?: string | null;
  };
}

export interface WebReadinessCheck {
  ok: boolean;
  code?: string;
  skipped?: boolean;
  required?: boolean;
  mode?: string;
  origin?: string;
  secure?: boolean;
  users?: number;
  sandboxMode?: string;
  networkMode?: string;
  networkEgress?: string;
  networkPolicy?: string;
  explicit?: boolean;
  securityHeaders?: boolean;
  corsOriginCount?: number;
  maxFileBytes?: number;
  maxProjectBytes?: number;
  maxConcurrentTasks?: number;
  maxQueuedTasks?: number;
  maxRuntimeProxyConnections?: number;
  runtimeQuotaCheckIntervalMs?: number;
  retentionDays?: number;
  encrypted?: boolean;
  restoreDrill?: boolean;
  tracked?: boolean;
  releaseId?: string;
  appVersion?: string;
  revision?: string;
  createdAt?: string;
  skills?: number;
  images?: number;
  [key: string]: unknown;
}

export interface WebReadiness {
  ok: boolean;
  checks: Record<string, WebReadinessCheck>;
}

export interface WebAuthMethods {
  mode: "development" | "local" | "oidc" | "evimed";
  /** Whether this deployment accepts new accounts. Only ever true for `local`. */
  selfRegistration?: boolean;
  oidc?: {
    label: string;
    startUrl: string;
  };
  evimed?: {
    sessionUrl: string;
    logoutUrl: string;
    account?: {
      captchaUrl: string;
      sendCodeUrl: string;
      passwordLoginUrl: string;
      smsLoginUrl: string;
      registerUrl: string;
      verifyCodeUrl: string;
      resetPasswordUrl: string;
    };
  };
}

export interface EvimedCaptcha {
  canvasSrc: string;
  blockSrc: string;
  blockX: number;
  blockY: number;
  canvasWidth: number;
  canvasHeight: number;
  blockWidth: number;
  blockHeight: number;
}

let volatileProjectId: string | null = null;

export function getWebProjectId(): string {
  if (typeof window === "undefined") return "default";
  if (volatileProjectId) return volatileProjectId;
  try {
  const bound = window.sessionStorage.getItem(PROJECT_KEY);
  if (bound) return bound;
  // The remembered default initializes a new tab once. Another tab's project
  // switch cannot retarget this tab's API headers or native frame.
  const selected = window.localStorage.getItem(PROJECT_KEY) || "default";
  window.sessionStorage.setItem(PROJECT_KEY, selected);
  return selected;
  } catch { return "default"; }
}

export function setWebProjectId(projectId: string): void {
  if (typeof window === "undefined") return;
  try { window.sessionStorage.setItem(PROJECT_KEY, projectId); window.localStorage.setItem(PROJECT_KEY, projectId); volatileProjectId = null; } catch { volatileProjectId = projectId; }
}

function clearWebSessionState(): void {
  volatileProjectId = null;
  webMeShared = null;
  verifiedWebActor = null;
  webCsrfToken = null;
  webCsrfRefresh = null;
  // A ceiling belongs to the account that hit it, so it leaves with the session.
  lastUsageBudgetRefusal = null;
  if (typeof window !== "undefined") {
    try { window.sessionStorage.removeItem(PROJECT_KEY); } catch { volatileProjectId = "default"; }
    try { window.localStorage.removeItem(PROJECT_KEY); } catch { volatileProjectId = "default"; }
  }
}

if (typeof window !== "undefined") window.addEventListener(WEB_SESSION_EXTERNAL_EVENT, () => { clearWebSessionState(); runtimeProfile = { uiOrigin: "" }; });

/** Notify other tabs to forget private caches, without publishing a session or its owner. */
function signalWebSessionChange(kind: "started" | "ended"): void {
  if (typeof window === "undefined") return;
  try {
    const nonce = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
    window.localStorage.setItem(WEB_SESSION_SYNC_STORAGE_KEY, JSON.stringify({ at: Date.now(), nonce, kind }));
  } catch { /* A blocked storage area must not prevent signing in or notifying this tab. */ }
}

/**
 * `deliberate`: the person ended it (signing out, deleting the account), so
 * the login page they land on is not asked to bring them back to the page they
 * left; a session that merely expired is (`detail.deliberate` is false).
 */
function notifyWebSessionEnded(deliberate = false): void {
  clearWebSessionState();
  signalWebSessionChange("ended");
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(WEB_SESSION_ENDED_EVENT, { detail: { deliberate } }));
}

function notifyWebSessionStarted(): void {
  invalidateWebMe();
  signalWebSessionChange("started");
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
}

function rememberCsrfToken(value: unknown): void {
  if (value && typeof value === "object" && "csrfToken" in value) {
    const token = (value as { csrfToken?: unknown }).csrfToken;
    if (typeof token === "string" && token.length > 0) webCsrfToken = token;
  }
}

async function ensureWebCsrfToken(): Promise<string | null> {
  if (!hasWebApi || webCsrfToken) return webCsrfToken;
  if (!webCsrfRefresh) {
    const owner = sessionGeneration();
    const refresh = fetch(apiUrl("/me"), {
      credentials: "include",
      headers: { "X-Open-Science-Project": getWebProjectId() },
    })
      .then(async (res) => {
        assertSessionGeneration(owner);
        if (!res.ok) return null;
        const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
        assertSessionGeneration(owner);
        rememberCsrfToken(body?.data);
        return webCsrfToken;
      })
      .finally(() => {
        if (webCsrfRefresh === refresh) webCsrfRefresh = null;
      });
    webCsrfRefresh = refresh;
  }
  return webCsrfRefresh;
}

export function getWebApiRequestHeaders(): Record<string, string> {
  return {
    "X-Open-Science-Project": getWebProjectId(),
    ...(webCsrfToken ? { [CSRF_HEADER]: webCsrfToken } : {}),
  };
}

const responseOwners = new WeakMap<Response, number>();

/**
 * How long a request may wait for the control plane's answer (its status line and headers) before
 * the person is told it timed out. A reading is quick (20 s); a write may take a moment longer (30 s);
 * a body that is a file or a stream is an upload or a transfer and keeps its own pace. A call that
 * knows better says so with `timeoutMs` (a number, or `null` for none). Once the answer has begun
 * to arrive the deadline is over: a download or an event stream is not cut off by it.
 */
export const WEB_READ_TIMEOUT_MS = 20_000;
export const WEB_WRITE_TIMEOUT_MS = 30_000;

function defaultWebTimeoutMs(method: string, body: BodyInit | null | undefined): number | null {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return WEB_READ_TIMEOUT_MS;
  if (body === undefined || body === null || typeof body === "string" || body instanceof URLSearchParams) return WEB_WRITE_TIMEOUT_MS;
  return null;
}

/** A named timeout the caller can show: `webErrorMessage` says 「网络超时，请重试。」. */
export function webRequestTimeout(): WebApiError {
  return new WebApiError("request_timeout", { status: 0, code: "request_timeout" });
}

export async function fetchWithWebAuth(
  input: RequestInfo | URL,
  init: RequestInit = {},
  isCurrent?: () => boolean,
  silentUnauthorized = false,
  options: { timeoutMs?: number | null } = {},
): Promise<Response> {
  const owner = sessionGeneration();
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (!headers.has("X-Open-Science-Project")) {
    headers.set("X-Open-Science-Project", getWebProjectId());
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    await ensureWebCsrfToken();
    assertSessionGeneration(owner);
    if (webCsrfToken && !headers.has(CSRF_HEADER)) headers.set(CSRF_HEADER, webCsrfToken);
  }
  if (isCurrent && !isCurrent()) throw new StaleSessionError();
  const timeoutMs = options.timeoutMs === undefined ? defaultWebTimeoutMs(method, init.body) : options.timeoutMs;
  // One controller ends the request on whichever comes first: the caller's own abort, or the deadline.
  const controller = timeoutMs === null ? null : new AbortController();
  let timedOut = false;
  const timer = controller && timeoutMs !== null
    ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs)
    : null;
  const forward = () => controller?.abort(init.signal?.reason);
  if (controller && init.signal) {
    if (init.signal.aborted) forward(); else init.signal.addEventListener("abort", forward, { once: true });
  }
  const signal = controller?.signal ?? init.signal ?? undefined;
  let response: Response;
  try {
    response = await fetch(input, {
      ...init,
      credentials: init.credentials ?? "include",
      headers,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    assertSessionGeneration(owner);
    if (timedOut && !init.signal?.aborted) throw webRequestTimeout();
    throw error;
  } finally {
    // The deadline ends with the answer's head; the caller's abort stays wired, so it still stops a stream.
    if (timer) clearTimeout(timer);
  }
  assertSessionGeneration(owner);
  if (response.status === 401) {
    const failure = await response.clone().json().catch(() => null) as { code?: unknown } | null;
    assertSessionGeneration(owner);
    if (failure?.code !== "invalid_credentials") {
      if (silentUnauthorized) clearWebSessionState(); else notifyWebSessionEnded();
    }
  } else responseOwners.set(response, owner);
  return response;
}

function commandUrl(command: string): string {
  return apiUrl(`/commands/${encodeURIComponent(command)}`);
}

function apiUrl(path: string): string {
  const apiRoot = webApiBase.endsWith("/api") ? webApiBase : `${webApiBase}/api`;
  return `${apiRoot}${path.startsWith("/") ? path : `/${path}`}`;
}

async function parseApiResponse<T>(res: Response, { sessionBound = true }: { sessionBound?: boolean } = {}): Promise<T> {
  const owner = responseOwners.get(res) ?? sessionGeneration();
  const contentType = res.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json")
    ? await res.json()
    : await res.text();

  if (sessionBound) assertSessionGeneration(owner);
  if (!res.ok) {
    const envelope = body && typeof body === "object" ? body as Record<string, unknown> : null;
    const message = envelope && typeof envelope.error === "string"
      ? envelope.error
      : typeof body === "string" && body
        ? body
        : `HTTP ${res.status}`;
    throw new WebApiError(message, {
      status: res.status,
      code: envelope && typeof envelope.code === "string" ? envelope.code : null,
      requestId: envelope && typeof envelope.requestId === "string" ? envelope.requestId : null,
      details: envelope?.details,
      // The body is not the whole refusal: the reset moment travels as a
      // header, and reading only the JSON is how "近 3 小时后额度开始释放"
      // became "请重试" on the one surface where retrying cannot work.
      retryAfterSeconds: webRetryAfterSeconds(res.headers),
    });
  }

  if (body && typeof body === "object" && "data" in body) {
    rememberCsrfToken((body as { data: unknown }).data);
    return (body as { data: T }).data;
  }
  return body as T;
}

async function invokeWebCommand<T>(
  command: string,
  args?: Record<string, unknown>,
  projectId: string = getWebProjectId(),
  isCurrent?: () => boolean,
): Promise<T> {
  const res = await fetchWithWebAuth(commandUrl(command), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Open-Science-Project": projectId,
    },
    body: JSON.stringify(args ?? {}),
  }, isCurrent);
  return parseApiResponse<T>(res);
}

export async function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
  /** `projectId`: the project the command runs in, when it is not the tab's (the knowledge base page reading another project's file). */
  options?: { projectId?: string; isCurrent?: () => boolean },
): Promise<T> {
  if (hasWebApi) {
    return invokeWebCommand<T>(command, args, options?.projectId, options?.isCurrent);
  }
  throw new BackendUnavailableError(command);
}

export async function loginWeb(username: string, password: string): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.login");
  const res = await fetch(apiUrl("/auth/login"), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    // `warm`: start the last-used project's runtime while the shell loads.
    // Only a person at the shell benefits, so only the shell asks.
    body: JSON.stringify({ username, password, warm: true }),
  });
  await parseApiResponse<{ user: { id: string; name: string }; csrfToken?: string }>(res);
  notifyWebSessionStarted();
}

/** Exchange the browser's existing EviMed cookie for the hosted session. */
export async function loginEvimedWeb(options: { reauthenticate?: boolean } = {}): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.evimed.session");
  const res = await fetch(apiUrl("/auth/evimed/session"), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options.reauthenticate ? { reauthenticate: true } : {}),
  });
  requireEvimedSession(await parseApiResponse<unknown>(res));
  notifyWebSessionStarted();
}

function requireEvimedSession(value: unknown): void {
  const session = value && typeof value === "object" ? value as Record<string, unknown> : null;
  const user = session?.user && typeof session.user === "object" ? session.user as Record<string, unknown> : null;
  if (typeof user?.id !== "string" || !user.id.trim()
    || typeof session?.csrfToken !== "string" || !session.csrfToken.trim()) {
    webCsrfToken = null;
    throw new WebApiError("The account service returned an invalid session.", { status: 502, code: "evimed_account_failed" });
  }
}

async function requireEvimedAccountSuccess(path: string, body: Record<string, string>): Promise<void> {
  if (await evimedAccountRequest<unknown>(path, body) !== true) {
    throw new WebApiError("The account service returned an invalid result.", { status: 502, code: "evimed_account_failed" });
  }
}

/** Account credentials terminate at the control plane, which returns its own session. */
async function evimedAccountRequest<T>(path: string, body?: Record<string, string>): Promise<T> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.evimed.account");
  const res = await fetch(apiUrl(`/auth/evimed/${path}`), {
    method: body ? "POST" : "GET",
    credentials: "include",
    cache: "no-store",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return parseApiResponse<T>(res);
}

export function fetchEvimedCaptcha(phone: string): Promise<EvimedCaptcha> {
  // A POST: the number is in the body, not in a URL that proxies and access logs keep.
  return evimedAccountRequest("captcha", { phone });
}

export async function sendEvimedCode(purpose: "login" | "register" | "reset", phone: string, xcode?: string): Promise<void> {
  await requireEvimedAccountSuccess("send-code", { purpose, phone, ...(xcode === undefined ? {} : { xcode }) });
}

export async function loginEvimedPassword(username: string, password: string): Promise<void> {
  requireEvimedSession(await evimedAccountRequest("password-login", { username, password }));
  notifyWebSessionStarted();
}

export async function loginEvimedSms(phone: string, code: string): Promise<void> {
  requireEvimedSession(await evimedAccountRequest("sms-login", { phone, code }));
  notifyWebSessionStarted();
}

export async function registerEvimedAccount(phone: string, code: string, password: string): Promise<void> {
  await requireEvimedAccountSuccess("register", { phone, code, password });
}

export async function verifyEvimedCode(phone: string, code: string): Promise<void> {
  await requireEvimedAccountSuccess("verify-code", { phone, code });
}

export async function resetEvimedPassword(phone: string, code: string, password: string): Promise<void> {
  await requireEvimedAccountSuccess("reset-password", { phone, code, password });
}

/**
 * Create an account and sign in with it, in one call.
 *
 * The server signs the new account in itself, so this settles the same way a
 * login does — including the session-started event the shell listens for.
 */
export async function registerWeb(username: string, password: string, name?: string): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.register");
  const res = await fetch(apiUrl("/auth/register"), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, ...(name ? { name } : {}), warm: true }),
  });
  await parseApiResponse<{ user: { id: string; name: string }; csrfToken?: string }>(res);
  notifyWebSessionStarted();
}

export async function loginDevelopmentWeb(): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.devLogin");
  const res = await fetch(apiUrl("/auth/dev-login"), {
    method: "POST",
    credentials: "include",
  });
  await parseApiResponse<{ user: { id: string; name: string } }>(res);
  notifyWebSessionStarted();
}

export async function logoutWeb(): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.logout");
  const res = await fetchWithWebAuth(apiUrl("/auth/logout"), { method: "POST" });
  await parseApiResponse<boolean>(res);
  notifyWebSessionEnded(true);
}

/**
 * The account's own password, changed by the account. Refused with
 * `invalid_credentials` when the current one is wrong, `weak_password` under
 * six characters, and `auth_method_disabled` for an account that signs in
 * another way. The session making the change stays signed in.
 */
export async function changeWebPassword(currentPassword: string, newPassword: string): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.password");
  const res = await fetchWithWebAuth(apiUrl("/auth/password"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  await parseApiResponse<boolean>(res);
}

export interface WebLoginSession {
  id: string;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

export interface WebLoginSessionPage {
  items: WebLoginSession[];
  nextCursor: string | null;
}

export interface WebLoginSessionRevocation {
  revoked: number;
  current: boolean;
}

/** Account-scoped even when a tab still names a deleted project. */
export async function listWebLoginSessions({ limit, cursor, signal }: { limit?: number; cursor?: string; signal?: AbortSignal } = {}): Promise<WebLoginSessionPage> {
  if (!hasWebApi) throw new BackendUnavailableError("account.sessions");
  const query = new URLSearchParams();
  if (limit !== undefined) query.set("limit", String(limit));
  if (cursor !== undefined) query.set("cursor", cursor);
  return parseApiResponse<WebLoginSessionPage>(await fetchWithWebAuth(apiUrl(`/account/sessions${query.size ? `?${query}` : ""}`), { signal }));
}

export async function revokeWebLoginSession(id: string, signal?: AbortSignal): Promise<WebLoginSessionRevocation> {
  if (!hasWebApi) throw new BackendUnavailableError("account.sessions.revoke");
  // In particular, a dot-segment must never turn a DELETE into /api/account.
  if (!/^login_[a-f0-9]{64}$/.test(id)) throw new Error("Invalid login-session reference.");
  const result = await parseApiResponse<WebLoginSessionRevocation>(await fetchWithWebAuth(apiUrl(`/account/sessions/${id}`), { method: "DELETE", signal }));
  if (result.current) notifyWebSessionEnded(true);
  return result;
}

export async function revokeOtherWebLoginSessions(signal?: AbortSignal): Promise<WebLoginSessionRevocation> {
  if (!hasWebApi) throw new BackendUnavailableError("account.sessions.revokeOthers");
  return parseApiResponse<WebLoginSessionRevocation>(await fetchWithWebAuth(apiUrl("/account/sessions/revoke-others"), { method: "POST", signal }));
}

export interface WebKnowledgeSearchRequest {
  query: string;
  limit?: number;
  sourceIds?: string[] | null;
  sessionId?: string | null;
}

export interface WebKnowledgeSearchHit {
  sourceId: string;
  title: string;
  snippet: string;
  /** UTF-16 offsets in captured text, not PDF byte offsets. */
  start: number;
  end: number;
  score: number;
  origin: "project" | "library";
  page?: number;
  section?: string;
  compiled?: boolean;
}

export interface WebKnowledgeSearchResult {
  projectId: string;
  mode: "empty" | "indexing" | "keyword" | "hybrid";
  query: string;
  library: { documents: number; searchable: number };
  hits: WebKnowledgeSearchHit[];
  waiting: Array<{ sourceId: string; title: string; status: string }>;
  reranked?: boolean;
}

export async function searchWebKnowledgeBase(projectId: string, request: WebKnowledgeSearchRequest, signal?: AbortSignal): Promise<WebKnowledgeSearchResult> {
  if (!hasWebApi) throw new BackendUnavailableError("kb.search");
  const { query, limit, sourceIds, sessionId } = request;
  return parseApiResponse<WebKnowledgeSearchResult>(await fetchWithWebAuth(apiUrl("/kb/search"), {
    method: "POST", headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId }, signal,
    body: JSON.stringify({ query, ...(limit !== undefined ? { limit } : {}),
      ...(sourceIds !== undefined ? { sourceIds } : {}), ...(sessionId !== undefined ? { sessionId } : {}) }),
  }));
}

export async function fetchWebAuthMethods(): Promise<WebAuthMethods> {
  if (!hasWebApi) throw new BackendUnavailableError("auth.methods");
  const res = await fetch(apiUrl("/auth/methods"), {
    credentials: "include",
  });
  // The methods describe the deployment, not a session. A first visit asks for them beside `/me`, whose 401 ends the session it
  // finds: fenced like a session's answer, the body still being read became a rejection, and the page said the sign-in service
  // was unavailable (about one first visit in ten, 2026-11-05).
  return parseApiResponse<WebAuthMethods>(res, { sessionBound: false });
}

/**
 * The identity provider's start route, asking to come back to `returnTo` after
 * the sign-in — an address inside the app, by the domain's one rule (the server
 * applies the same rule again to what it is sent and to what the flow cookie
 * carried back). Anything else asks for the front door.
 */
export function getWebOidcStartUrl(returnTo = "/app/chat"): string {
  const safeReturnTo = safeAppReturnPath(returnTo) ?? "/app/chat";
  return `${apiUrl("/auth/oidc/start")}?returnTo=${encodeURIComponent(safeReturnTo)}`;
}

/**
 * What this deployment serves as its session surface.
 *
 * A deployment decision, not a build flag. It carries no kernel name: `/api/me`
 * still reports one and the browser deliberately ignores it, because the
 * frontend knowing which kernel is running is how a kernel change became a
 * frontend change (AGENTS.md: the browser never reaches a kernel).
 */
export interface WebRuntimeProfile {
  /** Separate native application origin; each frame pins one authenticated project. */
  uiOrigin: string;
}

/**
 * The deployment's runtime profile, remembered from the last `/api/me`.
 *
 * Empty until the control plane answers. A missing native origin displays an
 * explicit unavailable state rather than selecting another prompt path.
 */
let runtimeProfile: WebRuntimeProfile = { uiOrigin: "" };

function rememberRuntimeProfile(profile: (WebRuntimeProfile & { sessionView?: string }) | undefined): void {
  if (!profile) return;
  // `sessionView` used to gate this whole assignment, from when it chose
  // between two views. There is one view now, and a field nothing reads must
  // not decide whether a field everything reads is kept — the server dropping
  // it would have silently taken `uiOrigin` with it, and the session surface
  // would have quietly reverted with nothing to point at.
  //
  // A missing origin is an unavailable native surface, represented explicitly.
  runtimeProfile = { uiOrigin: typeof profile.uiOrigin === "string" ? profile.uiOrigin : "" };
}

/** @returns what this deployment serves as its session surface */
export function webRuntimeProfile(): WebRuntimeProfile {
  return runtimeProfile;
}

export interface WebRuntimeUiFrame {
  frameId: string;
  frameUrl: string;
  expiresAt: number;
  renewalToken: string;
}

/** Create one immutable native frame through the authenticated control plane. */
export async function createWebRuntimeUiFrame(projectId: string, scope?: {kind:"geo";geoProjectId:string;sessionId:string}): Promise<WebRuntimeUiFrame> {
  const res = await fetchWithWebAuth(apiUrl("/runtime-ui/frames"), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, ...(scope ? {scope} : {}) }),
  });
  return parseApiResponse<WebRuntimeUiFrame>(res);
}

/** Renew the original login/project binding; the proof never travels into the native document. */
export async function renewWebRuntimeUiFrame(frame: WebRuntimeUiFrame): Promise<WebRuntimeUiFrame> {
  const res = await fetchWithWebAuth(apiUrl(`/runtime-ui/frames/${encodeURIComponent(frame.frameId)}/renew`), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ renewalToken: frame.renewalToken }),
  });
  return parseApiResponse<WebRuntimeUiFrame>(res);
}

/** Release only this frame's browser cookie; logout owns authority revocation. */
export async function releaseWebRuntimeUiFrame(frameId: string): Promise<void> {
  const res = await fetchWithWebAuth(apiUrl(`/runtime-ui/frames/${encodeURIComponent(frameId)}`), {
    method: "DELETE", keepalive: true,
  });
  await parseApiResponse(res);
}

export interface WebMe {
  user: { id: string; name: string; tenantId?: string; accountGeneration?: string; authType?: "local" | "evimed" | "oidc" | "development" };
  features?: Record<string, boolean>;
  tenant?: { id: string; model: "individual-account"; role: "owner" };
  /** Whether this deployment offers this account the operations page. The
   *  server decides from an id allowlist; a browser that flips this gains a
   *  menu entry, not access — every route behind it authorizes itself. */
  operator?: boolean;
  project: WebProject;
  projects: WebProject[];
  csrfToken?: string;
  runtime?: WebRuntimeProfile;
  /** The newest addressable session in the current project (contract C4). */
  lastSessionId?: string | null;
}

/** In-memory identity established by a successful /me for this document's cookie session. */
export type VerifiedWebActor = Readonly<{ generation: number; userId: string; tenantId: string; csrf: string }>;
let verifiedWebActor: VerifiedWebActor | null = null;
let webMeRead = 0;
let latestPublishedMeRead = 0;
subscribeSessionBoundary(() => { verifiedWebActor = null; });

export function getVerifiedWebActor(): VerifiedWebActor | null {
  return verifiedWebActor?.generation === sessionGeneration() && verifiedWebActor.csrf === webCsrfToken ? verifiedWebActor : null;
}

/** How long one answer to `/api/me` serves every caller that asks for the same project. */
const WEB_ME_REUSE_MS = 2_000;
let webMeShared: { projectId: string; at: number; value: Promise<WebMe | null> } | null = null;

/** Forget the shared `/api/me` answer: the account, its session or its projects changed. */
export function invalidateWebMe(): void {
  webMeShared = null;
}

/**
 * The signed-in account and the project it resolved.
 *
 * Shared, briefly (2026-09-16 review, D2): one navigation asked `/api/me` up to
 * four times — the shell's auth gate, the chat route, the account page and the
 * project store each on their own. Callers asking for the same project within
 * two seconds share one request (and one in-flight promise); a failure is never
 * shared, and a login, logout or project change forgets the answer at once.
 *
 * `projectId` asks about another project than the tab's own, on this request
 * only: a project switch proves its target resolves before the tab moves, so
 * the page still on screen never sends the new project's header meanwhile.
 */
export async function fetchWebMe({ projectId: requested, silentUnauthorized = false }: { projectId?: string; silentUnauthorized?: boolean } = {}): Promise<WebMe | null> {
  if (!hasWebApi) return null;
  const projectId = requested ?? getWebProjectId();
  if (silentUnauthorized) return readWebMe(projectId, true);
  const now = Date.now();
  if (webMeShared && webMeShared.projectId === projectId && now - webMeShared.at < WEB_ME_REUSE_MS) {
    return webMeShared.value;
  }
  const value = readWebMe(projectId);
  const entry = { projectId, at: now, value };
  webMeShared = entry;
  value.catch(() => { if (webMeShared === entry) webMeShared = null; });
  return value;
}

async function readWebMe(projectId: string, silentUnauthorized = false): Promise<WebMe | null> {
  const owner = sessionGeneration();
  const read = ++webMeRead;
  const res = await fetchWithWebAuth(apiUrl("/me"), {
    credentials: "include",
    headers: { "X-Open-Science-Project": projectId },
  }, undefined, silentUnauthorized);
  // fetchWithWebAuth fenced and ended the session for its own 401 before returning.
  if (res.status === 401) return null;
  assertSessionGeneration(owner);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { data: WebMe };
  assertSessionGeneration(owner);
  if (read > latestPublishedMeRead) {
    latestPublishedMeRead = read;
    const me = body.data;
    const userId = me.user?.id;
    const tenantId = me.tenant?.id ?? me.user?.tenantId;
    const csrf = me.csrfToken;
    verifiedWebActor = typeof userId === "string" && userId && typeof tenantId === "string" && tenantId
      && typeof csrf === "string" && csrf && (me.user.tenantId === undefined || me.user.tenantId === tenantId)
      ? Object.freeze({ generation: owner, userId, tenantId, csrf }) : null;
    rememberCsrfToken(me);
    rememberRuntimeProfile(me.runtime);
  }
  return body.data;
}

export async function listWebProjects(): Promise<WebProject[]> {
  if (!hasWebApi) throw new BackendUnavailableError("projects.list");
  const res = await fetchWithWebAuth(apiUrl("/projects"));
  return parseApiResponse<WebProject[]>(res);
}

/** Both the path and header keep an in-flight operation bound to its original project. */
async function webPluginRequest<T>(projectId: string, suffix: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetchWithWebAuth(apiUrl(`/projects/${encodeURIComponent(projectId)}/plugins${suffix}`), {
    method,
    signal,
    headers: {
      "X-Open-Science-Project": projectId,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return parseApiResponse<T>(res);
}

/** The plugin id is a path segment, so it is encoded like one. */
const pluginPath = (pluginId: string, suffix = "") => `/${encodeURIComponent(pluginId)}${suffix}`;

export async function listWebPlugins(projectId: string, signal?: AbortSignal): Promise<WebPluginState[]> {
  return (await webPluginRequest<{ plugins: WebPluginState[] }>(projectId, "", "GET", undefined, signal)).plugins;
}

export function saveWebPlugin(projectId: string, pluginId: string, input: { expectedRevision: number; enabled: boolean; settings: Record<string, number> }, signal?: AbortSignal): Promise<WebPluginState> {
  // Named fields, not the caller's object: the server refuses a request body
  // carrying anything outside the three it declares, so what is sent is built
  // from what this signature promises. `settings` passes through whole because
  // its keys are the plugin's own schema, which this layer does not know.
  return webPluginRequest(projectId, pluginPath(pluginId), "PUT", {
    expectedRevision: input.expectedRevision, enabled: input.enabled, settings: input.settings,
  }, signal);
}

export async function listWebPluginRevisions(projectId: string, pluginId: string, signal?: AbortSignal): Promise<WebPluginConfiguration[]> {
  return (await webPluginRequest<{ items: WebPluginConfiguration[] }>(projectId, pluginPath(pluginId, "/revisions"), "GET", undefined, signal)).items;
}

export function rollbackWebPlugin(projectId: string, pluginId: string, input: { expectedRevision: number; targetRevision: number }, signal?: AbortSignal): Promise<WebPluginState> {
  return webPluginRequest(projectId, pluginPath(pluginId, "/rollback"), "POST", {
    expectedRevision: input.expectedRevision, targetRevision: input.targetRevision,
  }, signal);
}

export function retryWebPlugin(projectId: string, pluginId: string, signal?: AbortSignal): Promise<WebPluginState> {
  return webPluginRequest(projectId, pluginPath(pluginId, "/retry"), "POST", {}, signal);
}

/**
 * Stop this project using a plugin.
 *
 * Not a deletion: the binary ships inside the runtime image, so what this
 * removes is the project's use of it — disabled, configuration back to its
 * defaults, recorded as a revision the history keeps.
 */
export function removeWebPlugin(projectId: string, pluginId: string, input: { expectedRevision: number }, signal?: AbortSignal): Promise<WebPluginState> {
  return webPluginRequest(projectId, pluginPath(pluginId), "DELETE", { expectedRevision: input.expectedRevision }, signal);
}

/**
 * Creates a project from its name, in any language (contract C4). The server
 * derives the id — an ASCII slug, or `p-<8 hex>` for a name with no Latin
 * letters — so a researcher is never asked for one. The old form asked for a
 * 「新项目名」 and then refused every Chinese character in it, because it was
 * really asking for an id (review B §2c).
 */
export async function createWebProject(name: string, options: { id?: string } = {}): Promise<WebProject> {
  if (!hasWebApi) throw new BackendUnavailableError("projects.create");
  const res = await fetchWithWebAuth(apiUrl("/projects"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, ...(options.id ? { id: options.id } : {}) }),
  });
  const created = await parseApiResponse<WebProject>(res);
  invalidateWebMe();
  return created;
}

/** Renames a project (`PATCH /api/projects/:id`). The id never changes: it is
 *  a path segment under the workspace root, and renaming it would move one. */
export async function renameWebProject(projectId: string, name: string): Promise<WebProject> {
  if (!hasWebApi) throw new BackendUnavailableError("projects.rename");
  const res = await fetchWithWebAuth(apiUrl(`/projects/${encodeURIComponent(projectId)}`), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const renamed = await parseApiResponse<WebProject>(res);
  invalidateWebMe();
  return renamed;
}

/**
 * Answers one question the kernel raised during a run.
 *
 * The id is the kernel's `eventId`, carried through the stream untouched: the
 * control plane proves the run belongs to the caller's project before it will
 * route an answer, and the event id alone would otherwise let a reply address
 * a question asked in a project the caller cannot see.
 *
 * A `deny` and a failed send are not the same outcome. This throws on failure
 * so the card can say the run is still waiting, rather than clearing itself on
 * a reply that never arrived.
 * @param runId @param eventId @param decision @param answer text, for `answer`
 */
export async function answerRunInteraction(
  runId: string,
  eventId: string,
  decision: "allow" | "deny" | "answer",
  answer?: string,
): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("runs.interactions.answer");
  const res = await fetchWithWebAuth(
    apiUrl(`/runs/${encodeURIComponent(runId)}/interactions/${encodeURIComponent(eventId)}`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, ...(answer ? { answer } : {}) }),
    },
  );
  await parseApiResponse<{ eventId: string; accepted: boolean }>(res);
}

export async function listWebResearchAgents(): Promise<WebResearchAgent[]> {
  if (!hasWebApi) throw new BackendUnavailableError("agents.list");
  const res = await fetchWithWebAuth(apiUrl("/agents"));
  return parseApiResponse<WebResearchAgent[]>(res);
}

export async function fetchMemorySettings(): Promise<WebMemorySettings> {
  if (!hasWebApi) throw new BackendUnavailableError("memory.settings");
  const res = await fetchWithWebAuth(apiUrl("/memory/settings"));
  return parseApiResponse<WebMemorySettings>(res);
}

export async function updateMemorySettings(
  patch: Partial<Pick<WebMemorySettings, "learningPaused" | "recallPaused" | "pausedProjects">>,
): Promise<WebMemorySettings> {
  if (!hasWebApi) throw new BackendUnavailableError("memory.settings.update");
  const res = await fetchWithWebAuth(apiUrl("/memory/settings"), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return parseApiResponse<WebMemorySettings>(res);
}

/** Deletes every memory this account holds; the switches stay. */
export async function resetMemory(): Promise<{ methods: number; entries: number }> {
  if (!hasWebApi) throw new BackendUnavailableError("memory.reset");
  const res = await fetchWithWebAuth(apiUrl("/memory/reset"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: "reset" }),
  });
  return parseApiResponse<{ methods: number; entries: number }>(res);
}

/**
 * The memory page's search box. Keyword and semantic, unioned by the server:
 * the box used to be a `toLowerCase().includes` over the rows already on
 * screen, so 「阿司匹林」 found nothing unless its row happened to be loaded.
 */
export async function searchMemories(query: string): Promise<WebMemorySearch> {
  if (isMemoryShowcaseActive()) return searchShowcaseMemories(query);
  if (!hasWebApi) throw new BackendUnavailableError("memory.search");
  const res = await fetchWithWebAuth(apiUrl(`/memory/search?q=${encodeURIComponent(query)}`));
  return parseApiResponse<WebMemorySearch>(res);
}

export async function fetchMemoryProfile(): Promise<WebMemoryProfile> {
  if (isMemoryShowcaseActive()) return getShowcaseProfile();
  if (!hasWebApi) throw new BackendUnavailableError("memory.profile");
  const res = await fetchWithWebAuth(apiUrl("/memory/profile"));
  return parseApiResponse<WebMemoryProfile>(res);
}

export async function updateStructuredMemory(
  record: WebStructuredMemory,
  update: Partial<Pick<WebStructuredMemory, "value" | "summary" | "status" | "importance" | "sensitive">>,
): Promise<WebStructuredMemory> {
  if (isMemoryShowcaseActive()) {
    const next = updateShowcaseRecord(record.id, update);
    if (next) return next;
  }
  if (!hasWebApi) throw new BackendUnavailableError("memory.record.update");
  // A memory kept as a file has no summary and no importance of its own: the control plane refuses them by name, so they are not sent.
  const fields = { ...update };
  delete fields.summary;
  delete fields.importance;
  const res = await fetchWithWebAuth(apiUrl(`/memory/records/${encodeURIComponent(record.id)}`), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...fields, expectedVersion: record.version }),
  });
  return parseApiResponse<WebStructuredMemory>(res);
}

export async function deleteStructuredMemory(id: string): Promise<void> {
  if (isMemoryShowcaseActive()) {
    archiveShowcaseRecord(id);
    return;
  }
  if (!hasWebApi) throw new BackendUnavailableError("memory.record.delete");
  const res = await fetchWithWebAuth(apiUrl(`/memory/records/${encodeURIComponent(id)}`), { method: "DELETE" });
  await parseApiResponse<boolean>(res);
}

/** Take one of a memory's old statements out of its history for good; what the memory says now stays. */
export async function forgetReplacedStatement(recordId: string, statementId: string): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("memory.record.replaced.delete");
  const res = await fetchWithWebAuth(apiUrl(`/memory/records/${encodeURIComponent(recordId)}/replaced/${encodeURIComponent(statementId)}`), { method: "DELETE" });
  await parseApiResponse<boolean>(res);
}

export async function listWebResearchSessions(): Promise<WebResearchSession[]> {
  if (!hasWebApi) throw new BackendUnavailableError("researchSessions.list");
  const res = await fetchWithWebAuth(apiUrl("/research-sessions"));
  return parseApiResponse<WebResearchSession[]>(res);
}

/**
 * One conversation's binding: the session, or null when it is bound to nothing yet. A failed read
 * rejects — a conversation that could not be read is not an unbound one (UX-8).
 */
export async function getWebResearchSession(sessionId: string): Promise<WebResearchSession | null> {
  if (!hasWebApi) throw new BackendUnavailableError("researchSessions.get");
  const res = await fetchWithWebAuth(apiUrl(`/research-sessions/${encodeURIComponent(sessionId)}`));
  return parseApiResponse<WebResearchSession | null>(res);
}

export async function putWebResearchSession(
  sessionId: string,
  selection: WebResearchSessionSelection,
  projectId = getWebProjectId(),
): Promise<WebResearchSession> {
  if (!hasWebApi) throw new BackendUnavailableError("researchSessions.put");
  const res = await fetchWithWebAuth(apiUrl(`/research-sessions/${encodeURIComponent(sessionId)}`), {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId },
    body: JSON.stringify(selection),
  });
  return parseApiResponse<WebResearchSession>(res);
}

/** Persist the native composer's document selection before it submits its message. */
export async function putWebSessionSourceScope(sessionId: string, sourceIds: string[], projectId: string, sourceScopeMode?: "project" | "selected"): Promise<WebResearchSession> {
  if (sourceScopeMode !== undefined && sourceScopeMode !== "project" && sourceScopeMode !== "selected") throw new TypeError("Invalid source scope mode");
  const res = await fetchWithWebAuth(apiUrl(`/research-sessions/${encodeURIComponent(sessionId)}/source-scope`), {
    method: "PUT", headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId },
    body: JSON.stringify({ sourceIds, ...(sourceScopeMode === undefined ? {} : { sourceScopeMode }) }),
  });
  return parseApiResponse<WebResearchSession>(res);
}

export async function getWebSessionSourceScope(sessionId: string, projectId: string): Promise<{ sourceScope: string[] | null; originReference?: NonNullable<ReturnType<typeof import("@evimed/domain").conversationReference>> | null }> {
  const res = await fetchWithWebAuth(apiUrl(`/research-sessions/${encodeURIComponent(sessionId)}/source-scope`), {
    headers: { "X-Open-Science-Project": projectId },
  });
  return parseApiResponse<{ sourceScope: string[] | null; originReference?: NonNullable<ReturnType<typeof import("@evimed/domain").conversationReference>> | null }>(res);
}

export interface PreservedConversationHistory {
  sessionId: string; capturedAt: string | null; partial: boolean;
  messages: Array<{ seq: number; role: "user" | "assistant"; text: string }>;
}
export async function getWebConversationHistory(sessionId: string, projectId: string, runId?: string): Promise<PreservedConversationHistory> {
  const res = await fetchWithWebAuth(apiUrl(`/research-sessions/${encodeURIComponent(sessionId)}/history${runId ? `?runId=${encodeURIComponent(runId)}` : ''}`), {
    headers: { "X-Open-Science-Project": projectId },
  });
  return parseApiResponse<PreservedConversationHistory>(res);
}

/**
 * A project's run ledger: the tab's own project, or `projectId`'s. The sidebar
 * lists other projects' tasks beside the current one's, and the header is how
 * the control plane picks a project — so the override names it on this one
 * request and leaves the tab's selection where it is.
 */
export async function listWebAgentRuns({ projectId, archived = false }: { projectId?: string; archived?: boolean } = {}): Promise<WebAgentRun[]> {
  if (!hasWebApi) throw new BackendUnavailableError("agentRuns.list");
  // The shelf (`archived=1`) instead of the desk: what the researcher put away.
  const res = await fetchWithWebAuth(apiUrl(archived ? "/agent-runs?archived=1" : "/agent-runs"), projectId ? { headers: { "X-Open-Science-Project": projectId } } : {});
  const runs = await parseApiResponse<WebAgentRun[]>(res);
  // What the conversation surface names a conversation it is opening.
  rememberConversationTitles(runs);
  return runs;
}

/**
 * Stops a run: the root session and every child session the ledger knows
 * about (contract C3). The researcher's own ■ in the conversation already
 * reached the kernel; the runs page had no way to stop a run at all.
 */
export async function cancelWebAgentRun(runId: string): Promise<WebAgentRun> {
  if (!hasWebApi) throw new BackendUnavailableError("agentRuns.cancel");
  const res = await fetchWithWebAuth(apiUrl(`/agent-runs/${encodeURIComponent(runId)}/cancel`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  return (await parseApiResponse<{ run: WebAgentRun }>(res)).run;
}

/**
 * Put a whole conversation away, take it back, or remove it for good: one request for every run of the
 * session, all or none on the control plane, so a failure in the middle can never leave it half done.
 * Setting the same state twice is a no-op, which is what makes a retry safe. A put-away conversation is
 * out of the lists and still in the ledger — what it spent and wrote stays readable by id; a deleted one
 * is not undone, and a running turn is stopped first.
 */
export async function setWebConversationState(
  sessionId: string,
  change: { archived: boolean } | { deleted: true },
): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("agentRuns.conversation");
  const res = await fetchWithWebAuth(apiUrl(`/agent-runs?${new URLSearchParams({ sessionId })}`), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  await parseApiResponse<unknown>(res);
}

/**
 * Names a run by hand. The server records it as `titleSource: "user"`, and no
 * automatic title may overwrite it afterwards — the lesson of every product
 * whose auto-rename kept undoing its users (appendix C, A3).
 */
export async function renameWebAgentRun(runId: string, title: string): Promise<WebAgentRun> {
  if (!hasWebApi) throw new BackendUnavailableError("agentRuns.rename");
  const res = await fetchWithWebAuth(apiUrl(`/agent-runs/${encodeURIComponent(runId)}`), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  return parseApiResponse<WebAgentRun>(res);
}

/**
 * A correction to a run that is still going: same run, same contract, same
 * gate, one more input (`POST /api/agent-runs/:id/steer`, `{ text }` of at most
 * 4 000 characters, answered 202 with the run's correction count). The route
 * existed with no way to reach it from the page.
 */
export async function steerWebAgentRun(runId: string, text: string): Promise<{ id: string; corrections: number }> {
  if (!hasWebApi) throw new BackendUnavailableError("agentRuns.steer");
  const res = await fetchWithWebAuth(apiUrl(`/agent-runs/${encodeURIComponent(runId)}/steer`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  return parseApiResponse<{ id: string; corrections: number }>(res);
}

/**
 * What the researcher already reported about one deliverable — the newest
 * adoption and the newest edit, if any. The subject id is the server's own
 * `deliverableSubjectId(runId, path)`: `<runId>:<path>`.
 */
export async function listWebDeliverableFeedback(runId: string, path: string): Promise<WebFeedbackEvent[]> {
  if (!hasWebApi) throw new BackendUnavailableError("feedback.list");
  const query = new URLSearchParams({ subjectType: "deliverable", subjectId: `${runId}:${path}`, limit: "20" });
  const res = await fetchWithWebAuth(apiUrl(`/feedback/events?${query}`));
  return (await parseApiResponse<{ items: WebFeedbackEvent[]; nextCursor: string | null }>(res)).items;
}

/**
 * `line` keeps a turn on the line a conversation already runs on: "answer" for
 * the answer line, or a capability id. The control plane accepts it only in an
 * open conversation (a session bound to a capability stays with it), and it
 * replaces the router outright — which is what a continuation wants, since the
 * part it asks for was skipped on that line.
 */
export async function dispatchWebAgentRun(
  sessionId: string,
  text: string,
  dispatchId: string,
  line?: string,
  projectId = getWebProjectId(),
): Promise<WebAgentRun> {
  if (!hasWebApi) throw new BackendUnavailableError("agentRuns.dispatch");
  const res = await fetchWithWebAuth(apiUrl("/agent-runs/dispatch"), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId },
    body: JSON.stringify({ sessionId, dispatchId, text, ...(line ? { line } : {}) }),
  });
  return parseApiResponse<WebAgentRun>(res);
}


/**
 * Report what the researcher did with a deliverable.
 *
 * The other half of the feedback ledger. The memory routes record their own
 * events server-side, but nothing can observe an adoption or an edit from the
 * server: only the page that shows the file knows the researcher kept it or
 * revised it, so this call is the only way those two facts are ever recorded —
 * and they are the only two this producer reads. A correction made through the
 * anchored revision needs no page: the platform records it itself, with the
 * pair of result versions it produced (`result-corrected`).
 *
 * The body is exactly the four fields the route accepts; it refuses any other
 * with 400. The content digest is not among them and must not be: the server
 * reads the deliverable out of the workspace and digests it there, so an edit
 * that changed nothing cannot be reported as one.
 */
export async function reportWebDeliverableFeedback(input: WebDeliverableFeedback): Promise<WebFeedbackRecord> {
  if (!hasWebApi) throw new BackendUnavailableError("feedback.record");
  const summary = input.summary?.trim() ?? "";
  const res = await fetchWithWebAuth(apiUrl("/feedback/events"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      trigger: input.trigger,
      runId: input.runId,
      path: input.path,
      ...(summary ? { summary } : {}),
    }),
  });
  return parseApiResponse<WebFeedbackRecord>(res);
}

export async function exportWebProject(projectId: string): Promise<Blob> {
  if (!hasWebApi) throw new BackendUnavailableError("projects.export");
  const res = await fetchWithWebAuth(apiUrl(`/projects/${encodeURIComponent(projectId)}/export`));
  if (!res.ok) await parseApiResponse<never>(res);
  return res.blob();
}

/**
 * Customer-facing allowance; supplier costs are never customer charges.
 *
 * The fields the simulated wallet added (2026-10-04) are optional because a
 * control plane older than it answers without them, and an answer without them
 * means what it always did: a wallet that is not simulated, with no threshold.
 */
/**
 * An amount of 灵豆 as the control plane sends it: an exact decimal string from
 * the platform's own wallet (`"12.30000000"`, 8 decimals), a number from EviMed's.
 * It is only ever drawn, with `formatCredits`; nothing in the browser adds or
 * compares one.
 */
export type WebAmount = string | number;

export interface WebResearchAllowance {
  enabled: boolean;
  /** The wallet behind this allowance is simulated: no amount it carries is money. Absent reads as false. */
  simulated?: boolean;
  status: "ready" | "unavailable" | "unlinked" | "disabled";
  currency: "CNY";
  /** 可用 = 充值 + 赠送 − 冻结. */
  available: WebAmount | null;
  /** 冻结: what the runs under way have frozen. Part of the balance, not available. Null where the wallet does not say. */
  held: WebAmount | null;
  /** What is held in each kind. The platform's wallet only; null, or absent, where there is none. */
  balances?: { purchased: WebAmount; gifted: WebAmount } | null;
  /** The next gift to end — how much of it is left, and when it ends. The platform's wallet only. */
  nextExpiry?: { amount: WebAmount; at: string } | null;
  /** Whether the allowance is low, decided by the control plane in exact units. Absent from an older one. */
  low?: boolean | null;
  /** At or below this the allowance reads as low. A simulated wallet's only; null, or absent, where there is none. */
  lowThreshold?: number | null;
  /** The month's confirmed and pending charges (the Asia/Shanghai month), or null when the ledger could not be read — unknown, never zero. */
  month: { since: string; paid: number; pending: number } | null;
  membership?: { name: string; status: string; expiresAt: string | null } | null;
  /** An app path (the simulated wallet's own pages) or a configured HTTPS page; null where there is none. */
  commerce: { rechargeUrl: string | null; membershipUrl: string | null; ordersUrl: string | null; refundsUrl: string | null };
}

export interface WebResearchStatement {
  id: string;
  runId: string | null;
  title: string | null;
  at: string | null;
  /**
   * `waived` is a run that was not charged (its reason is `notChargedReason`);
   * `absorbed` one whose balance could not cover it, the platform carrying the rest.
   */
  status: "pending" | "settled" | "failed" | "waived" | "absorbed";
  amount: WebAmount | null;
  /**
   * What the row is: a research task charged against the allowance, or credits
   * going in (a top-up, a gift) or out (a gift's expiry, an adjustment). Absent on a
   * row from a control plane older than the simulated wallet, where every row is a charge.
   */
  kind?: "charge" | "topup" | "grant" | "expire" | "adjust";
  /** The row belongs to a simulated wallet. Absent reads as the list's own answer. */
  simulated?: boolean;
  waivedCny?: string;
  pricingVersion?: string;
  settlementPrecision?: "legacy-integer-floor" | "legacy-integer" | "precision-v1";
  /** A charge: what the run cost in full (the amount taken, plus what the platform carried). */
  requestedAmount?: WebAmount;
  /** A charge: the part the platform carried because the balance could not cover it. */
  absorbed?: string | null;
  /** A charge: which kind of 灵豆 paid for it. */
  paidBy?: { gifted: string; purchased: string } | null;
  /** The balance after this line. */
  balanceAfter?: string | null;
  /** A run that was not charged: why, in words. */
  notChargedReason?: string | null;
  /** A gift's source (`signup`, `monthly`, `compensation`, `campaign`), in words, and when it ends. */
  source?: string | null;
  sourceLabel?: string | null;
  expiresAt?: string | null;
}

/** A charge in full, on request: what it is made of, so it can be checked by multiplication. */
export interface WebResearchStatementDetail extends WebResearchStatement {
  detail: {
    /** Model calls billed; null for a charge from before the detail was kept. */
    calls: number | null;
    cacheHitTokens: string | null;
    cacheMissTokens: string | null;
    outputTokens: string | null;
    priceVersions: string[];
    pricingVersion: string | null;
    walletContract: string | null;
    /** The amount taken, to the full 8 decimals. */
    amount: string;
    requestedAmount: string;
    absorbed: string;
    lots: Array<{ kind: "gifted" | "purchased"; source: string; expiresAt: string | null; amount: string }>;
  };
}

export interface WebResearchStatements {
  /** The wallet these rows belong to is simulated. Absent reads as false. */
  simulated?: boolean;
  items: WebResearchStatement[];
  nextCursor: string | null;
}

/**
 * What one research tool usually costs before it starts: a range in whole
 * credits (one credit is one CNY), or no range at all where nothing supports
 * one (`basis: "none"`). A statistical estimate, never a reservation or a cap
 * (`binding: false`).
 */
export interface WebResearchEstimate {
  capabilityId: string;
  basis: "history" | "manifest" | "none";
  low: number | null;
  high: number | null;
  samples: number;
  binding: false;
}

export interface WebResearchEstimates {
  currency: "CNY";
  simulated: boolean;
  items: WebResearchEstimate[];
}

/** One top-up of the simulated wallet. Its amount is whole credits and was never money. */
export interface WebSimulatedOrder {
  id: string;
  packageId: string;
  title: string;
  amount: number;
  at: string;
  status: "paid";
}

export interface WebSimulatedOrders {
  simulated: true;
  currency: "CNY";
  items: WebSimulatedOrder[];
  nextCursor: string | null;
}

export interface WebSimulatedTopUp {
  simulated: true;
  order: WebSimulatedOrder;
  /** The allowance after this top-up. */
  available: WebAmount;
  /** The same request had already been applied: nothing was added a second time. */
  duplicate: boolean;
}

export async function fetchWebResearchAllowance(): Promise<WebResearchAllowance> {
  if (!hasWebApi) throw new BackendUnavailableError("account.allowance");
  return parseApiResponse<WebResearchAllowance>(await fetchWithWebAuth(apiUrl("/account/allowance")));
}

/** One charge in full — the calls, the tokens, the price list and the amount to 8 decimals behind it. */
export async function fetchWebResearchStatementDetail(id: string): Promise<WebResearchStatementDetail> {
  if (!hasWebApi) throw new BackendUnavailableError("account.allowance.statements");
  return parseApiResponse<WebResearchStatementDetail>(await fetchWithWebAuth(apiUrl(`/account/allowance/statements/${encodeURIComponent(id)}`)));
}

export async function fetchWebResearchStatements(cursor?: string): Promise<WebResearchStatements> {
  if (!hasWebApi) throw new BackendUnavailableError("account.allowance.statements");
  const query = new URLSearchParams({ limit: "20" });
  if (cursor) query.set("cursor", cursor);
  return parseApiResponse<WebResearchStatements>(await fetchWithWebAuth(apiUrl(`/account/allowance/statements?${query}`)));
}

/** How many tools one estimates read may ask about: the route refuses a longer list whole. */
const RESEARCH_ESTIMATES_LIMIT = 40;

/**
 * The estimate of every tool named, in one read (`capabilities=<id>,<id>,…`).
 *
 * The route answers the list as a whole and refuses it as a whole — a repeated
 * id, or more than its limit — so the list is made unique and cut to the limit
 * here: a tool past the limit goes without an estimate, rather than every tool
 * going without one.
 */
export async function fetchWebResearchEstimates(ids: string[]): Promise<WebResearchEstimates> {
  if (!hasWebApi) throw new BackendUnavailableError("account.allowance.estimates");
  const query = new URLSearchParams({ capabilities: [...new Set(ids)].slice(0, RESEARCH_ESTIMATES_LIMIT).join(",") });
  return parseApiResponse<WebResearchEstimates>(await fetchWithWebAuth(apiUrl(`/account/allowance/estimates?${query}`)));
}

/** The simulated wallet's top-ups, newest first. A deployment whose wallet is not simulated answers 404 `simulated_wallet_not_enabled`. */
export async function fetchWebSimulatedOrders(cursor?: string): Promise<WebSimulatedOrders> {
  if (!hasWebApi) throw new BackendUnavailableError("simulatedWallet.orders");
  const query = new URLSearchParams({ limit: "20" });
  if (cursor) query.set("cursor", cursor);
  return parseApiResponse<WebSimulatedOrders>(await fetchWithWebAuth(apiUrl(`/simulated-wallet/orders?${query}`)));
}

/**
 * Add one package of simulated credits to the allowance.
 *
 * `requestId` is the top-up's identity: the control plane applies a request id
 * once, and answers a repeat of it with `duplicate: true` and the same order.
 * So the caller makes one id per top-up the reader asked for and sends that
 * same id again on a retry — a second click, or an answer that was lost on the
 * way back, can then never add the credits twice.
 */
export async function topUpWebSimulatedWallet(packageId: string, requestId: string): Promise<WebSimulatedTopUp> {
  if (!hasWebApi) throw new BackendUnavailableError("simulatedWallet.topUp");
  const res = await fetchWithWebAuth(apiUrl("/simulated-wallet/topups"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ packageId, requestId }),
  });
  return parseApiResponse<WebSimulatedTopUp>(res);
}

export interface WebUsageSummary {
  /** Start of the period the totals cover: 00:00 on the first of the current month in Asia/Shanghai. */
  since: string;
  calls: number;
  cost: number;
  currency: string;
  promptTokens: number;
  completionTokens: number;
  /** Calls whose model the price list did not know — counted, not priced. */
  unpricedCalls: number;
  byModel: { model: string; calls: number; cost: number }[];
  reservedCalls?: number;
  uncertainCalls?: number;
  reservedCost?: number;
  /** The reserved ceilings of the uncertain calls alone. */
  uncertainCost?: number;
  priceVersions?: string[];
}

/**
 * What the source said when a researcher's credential was saved: it accepted it
 * (`verified`), refused it (`rejected`), could not be asked (`unreachable`), or
 * has no cheap authenticated endpoint to ask (`unchecked`). Advice, never a
 * reason a credential is not kept.
 */
export type WebConnectorCheck = "verified" | "rejected" | "unreachable" | "unchecked";

/** One external data source, with where its credential comes from for this
 *  account. The credential itself is never read back. */
export interface WebConnector {
  id: string;
  title: string;
  kind: "api-key" | "jwt" | "email";
  unlocks: string;
  obtainUrl: string;
  capabilities: string[];
  keyless: boolean;
  validityDays: number | null;
  source: "deployment" | "user" | "none";
  own: { updatedAt: string; expiresAt: string | null; expired: boolean; check: { state: WebConnectorCheck; checkedAt: string | null } | null } | null;
  needsAttention: boolean;
}

export async function fetchWebConnectors(): Promise<WebConnector[]> {
  if (!hasWebApi) throw new BackendUnavailableError("connectors.list");
  const res = await fetchWithWebAuth(apiUrl("/connectors"));
  return parseApiResponse<WebConnector[]>(res);
}

/** The credential is kept in every case but a malformed one; `check` is what the source said about it. */
export async function saveWebConnectorCredential(connector: string, value: string): Promise<{ expiresAt: string | null; check: WebConnectorCheck }> {
  if (!hasWebApi) throw new BackendUnavailableError("connectors.save");
  const res = await fetchWithWebAuth(apiUrl(`/connectors/${encodeURIComponent(connector)}`), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  });
  const saved = await parseApiResponse<{ connector: string; source: "user"; expiresAt: string | null; check?: WebConnectorCheck }>(res);
  // A control plane that predates the check answers without one.
  return { expiresAt: saved.expiresAt, check: saved.check ?? "unchecked" };
}

export async function removeWebConnectorCredential(connector: string): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("connectors.remove");
  const res = await fetchWithWebAuth(apiUrl(`/connectors/${encodeURIComponent(connector)}`), { method: "DELETE" });
  await parseApiResponse<{ connector: string; removed: boolean }>(res);
}

export async function fetchWebAccountUsage(): Promise<WebUsageSummary> {
  if (!hasWebApi) throw new BackendUnavailableError("account.usage");
  const res = await fetchWithWebAuth(apiUrl("/account/usage"));
  return parseApiResponse<WebUsageSummary>(res);
}

/** One research run of the month in the usage 明细: date, conversation, cost. */
export interface WebUsageRun {
  runId: string;
  projectId: string;
  /** The conversation's title or question; null when it has neither. */
  title: string | null;
  at: string | null;
  cost: number;
  calls: number;
  /** For an operator's view; a researcher's shows the money only. */
  inputTokens: number;
  outputTokens: number;
}

/** The month's spend, one row per research run, and `other` for what no conversation can show. */
export interface WebUsageRuns {
  since: string;
  currency: string;
  items: WebUsageRun[];
  other: { calls: number; cost: number };
}

export async function fetchWebAccountUsageRuns(): Promise<WebUsageRuns> {
  if (!hasWebApi) throw new BackendUnavailableError("account.usage.runs");
  const res = await fetchWithWebAuth(apiUrl("/account/usage/runs"));
  return parseApiResponse<WebUsageRuns>(res);
}

export async function exportWebAccount(): Promise<Blob> {
  if (!hasWebApi) throw new BackendUnavailableError("account.export");
  const res = await fetchWithWebAuth(apiUrl("/account/export"));
  if (!res.ok) await parseApiResponse<never>(res);
  return res.blob();
}

export function webFileDownloadUrl(path: string, root?: WebFileRoot, projectId?: string): string {
  if (!hasWebApi) throw new BackendUnavailableError("files.download");
  const params = new URLSearchParams({
    root: root === "base" ? "base" : "workspace",
    projectId: projectId ?? getWebProjectId(),
  });
  return apiUrl(`/files/download/${encodeURIComponent(path.replace(/\\/g, "/"))}?${params.toString()}`);
}

export async function downloadWebFile(path: string, root?: WebFileRoot): Promise<Blob> {
  const res = await fetchWithWebAuth(webFileDownloadUrl(path, root));
  if (!res.ok) await parseApiResponse<never>(res);
  return res.blob();
}

/**
 * A project's instructions: what every conversation of the project starts with. The kernel's own instruction row reads
 * them from the runtime's home, where the server writes them; a save reaches the conversations that start after it.
 */
export interface WebProjectInstructions {
  text: string;
  updatedAt: string | null;
  maxBytes: number;
}

export async function getWebProjectInstructions(projectId: string): Promise<WebProjectInstructions> {
  if (!hasWebApi) throw new BackendUnavailableError("projects.instructions");
  const res = await fetchWithWebAuth(apiUrl(`/projects/${encodeURIComponent(projectId)}/instructions`));
  return parseApiResponse<WebProjectInstructions>(res);
}

export async function saveWebProjectInstructions(projectId: string, text: string): Promise<WebProjectInstructions> {
  if (!hasWebApi) throw new BackendUnavailableError("projects.instructions");
  const res = await fetchWithWebAuth(apiUrl(`/projects/${encodeURIComponent(projectId)}/instructions`), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  return parseApiResponse<WebProjectInstructions>(res);
}

export async function deleteWebProject(projectId: string): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("projects.delete");
  const res = await fetchWithWebAuth(apiUrl(`/projects/${encodeURIComponent(projectId)}`), {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: projectId }),
  });
  await parseApiResponse<{ id: string }>(res);
  invalidateWebMe();
}

export async function deleteWebAccount(confirm: string, password?: string): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("account.delete");
  const res = await fetchWithWebAuth(apiUrl("/account"), {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      confirm,
      ...(password ? { password } : {}),
    }),
  });
  await parseApiResponse<{ id: string }>(res);
  notifyWebSessionEnded(true);
}

export async function createWebTask(
  command: string,
  args?: Record<string, unknown>,
): Promise<WebTask> {
  if (!hasWebApi) throw new BackendUnavailableError("tasks.create");
  const res = await fetchWithWebAuth(apiUrl("/tasks"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Open-Science-Project": getWebProjectId(),
    },
    body: JSON.stringify({ command, args: args ?? {} }),
  });
  return parseApiResponse<WebTask>(res);
}

export async function listWebTasks(): Promise<WebTask[]> {
  if (!hasWebApi) throw new BackendUnavailableError("tasks.list");
  const res = await fetchWithWebAuth(apiUrl("/tasks"));
  return parseApiResponse<WebTask[]>(res);
}

export async function fetchWebTask(id: string): Promise<WebTask> {
  if (!hasWebApi) throw new BackendUnavailableError("tasks.get");
  const res = await fetchWithWebAuth(apiUrl(`/tasks/${encodeURIComponent(id)}`));
  return parseApiResponse<WebTask>(res);
}

export async function cancelWebTask(id: string): Promise<WebTask> {
  if (!hasWebApi) throw new BackendUnavailableError("tasks.cancel");
  const res = await fetchWithWebAuth(apiUrl(`/tasks/${encodeURIComponent(id)}/cancel`), {
    method: "POST",
  });
  return parseApiResponse<WebTask>(res);
}

export async function listWebAuditLog(limit = 100): Promise<WebAuditRecord[]> {
  if (!hasWebApi) throw new BackendUnavailableError("logs.audit");
  const res = await fetchWithWebAuth(apiUrl(`/logs/audit?limit=${encodeURIComponent(String(limit))}`));
  return parseApiResponse<WebAuditRecord[]>(res);
}

export async function listWebTaskEvents(limit = 100): Promise<WebTaskEvent[]> {
  if (!hasWebApi) throw new BackendUnavailableError("logs.tasks");
  const res = await fetchWithWebAuth(apiUrl(`/logs/tasks?limit=${encodeURIComponent(String(limit))}`));
  return parseApiResponse<WebTaskEvent[]>(res);
}

export async function listWebRuntimeEvents(limit = 100): Promise<WebRuntimeEvent[]> {
  if (!hasWebApi) throw new BackendUnavailableError("logs.runtime");
  const res = await fetchWithWebAuth(apiUrl(`/logs/runtime?limit=${encodeURIComponent(String(limit))}`));
  return parseApiResponse<WebRuntimeEvent[]>(res);
}

export async function listWebErrorEvents(limit = 100): Promise<WebErrorEvent[]> {
  if (!hasWebApi) throw new BackendUnavailableError("logs.errors");
  const res = await fetchWithWebAuth(apiUrl(`/logs/errors?limit=${encodeURIComponent(String(limit))}`));
  return parseApiResponse<WebErrorEvent[]>(res);
}

export async function listWebSecurityEvents(limit = 100): Promise<WebSecurityEvent[]> {
  if (!hasWebApi) throw new BackendUnavailableError("logs.security");
  const res = await fetchWithWebAuth(apiUrl(`/logs/security?limit=${encodeURIComponent(String(limit))}`));
  return parseApiResponse<WebSecurityEvent[]>(res);
}

export async function fetchWebMetrics(): Promise<WebMetrics> {
  if (!hasWebApi) throw new BackendUnavailableError("metrics");
  const res = await fetchWithWebAuth(apiUrl("/metrics"));
  return parseApiResponse<WebMetrics>(res);
}

/**
 * Start a project's research runtime: the tab's project unless `projectId`
 * names another.
 *
 * `opening` is the conversation frame starting the runtime it is about to
 * show. It is the one start the control plane lets take the researcher's own
 * idle runtime that a hidden tab still holds (`makeRoomFor`, UI plan §2.2); a
 * warm-up or a button elsewhere never does.
 */
export async function startWebRuntime({ projectId, opening = false }: { projectId?: string; opening?: boolean } = {}): Promise<string> {
  if (!hasWebApi) throw new BackendUnavailableError("runtime.start");
  const res = await fetchWithWebAuth(commandUrl("start_runtime"), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId ?? getWebProjectId() },
    body: JSON.stringify(opening ? { opening: true } : {}),
  });
  return parseApiResponse<string>(res);
}

/** The kernel's application files the control plane holds, as paths on the conversation's origin (`shellPreload.ts`). */
export async function listRuntimeUiPreload(): Promise<{ origin: string; paths: string[] }> {
  if (!hasWebApi) return { origin: "", paths: [] };
  const res = await fetchWithWebAuth(apiUrl("/runtime-ui/preload"));
  return parseApiResponse<{ origin: string; paths: string[] }>(res);
}

/** When each project's runtime was last asked to warm, by project id; guesses apart. */
const warmedAt = new Map<string, number>();
const guessedAt = new Map<string, number>();

/**
 * Start a project's research runtime ahead of the moment it is needed, and
 * forget about it.
 *
 * Opening a task waits for the project's runtime container before anything
 * else can load, and a cold one is most of that wait. The shell knows earlier
 * than the frame that a runtime will be wanted — when it loads, when a
 * researcher points at another project, when they switch to one — so it asks
 * then. At most once a minute per project; a refusal (a runtime ceiling, a
 * held project) is not this call's to report: the frame that opens next
 * meets the same answer and explains it.
 *
 * `afterRelease`: the caller has just released another project's surface to
 * make room, so a warm-up refused earlier in the minute — by the ceiling that
 * release lifted — must not hold this one back.
 *
 * `speculative`: a guess from a pointer over a project the researcher has not
 * opened. The control plane starts it only in free room and stops nothing for
 * it — a guess that retired the runtime of the project they then clicked made
 * that click wait (2026-09-24). A guess does not hold back the warm-up of a
 * real switch.
 */
export function warmWebRuntime(projectId: string = getWebProjectId(), { afterRelease = false, speculative = false }: { afterRelease?: boolean; speculative?: boolean } = {}): void {
  if (!hasWebApi || !projectId || !canWarmRuntimeOnHost(runtimeProfile.uiOrigin)) return;
  const now = Date.now();
  const asked = speculative ? guessedAt : warmedAt;
  if (!afterRelease && now - (asked.get(projectId) ?? 0) < 60_000) return;
  asked.set(projectId, now);
  void fetchWithWebAuth(commandUrl("start_runtime"), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId },
    body: speculative ? JSON.stringify({ speculative: true }) : "{}",
  }).then((res) => res.body?.cancel()).catch(() => {
    // Best effort by design; see above.
  });
}

/** Where the control plane says a project's runtime start is. */
export interface WebRuntimeStartStatus {
  running: boolean;
  /** `docker` or `agentbay`: only a remote session has files to carry over. */
  provider: string | null;
  /** The moment a start under way is in; null when none is. */
  startStage: "environment" | "sync" | "kernel" | null;
  /** The last start of this project that was refused, while it is recent. */
  startError: { code: string; status: number; at: string } | null;
  /** A server admission currently waiting for a plugin apply or memory maintenance. */
  startWait?: "plugin_apply_in_progress" | "memory_source_cleanup_busy";
  /** The previous task's runtime has not been confirmed closed: a start is refused until it is, and the
   *  control plane is retrying it. The opening says so before it has been refused. */
  cleanupPending: boolean;
}

/**
 * The runtime's start status for the current project, read while a frame
 * waits on it. The frame document is what triggers the start, and a start
 * refused into a frame is a page whose status the shell cannot read — so the
 * shell asks the control plane instead of inferring from a clock.
 */
export async function fetchWebRuntimeStatus(projectId = getWebProjectId()): Promise<WebRuntimeStartStatus> {
  if (!hasWebApi) throw new BackendUnavailableError("runtime.status");
  const value = await invokeWebCommand<Partial<WebRuntimeStartStatus> | null>("runtime_status", undefined, projectId);
  return {
    running: value?.running === true,
    provider: typeof value?.provider === "string" ? value.provider : null,
    startStage: value?.startStage === "environment" || value?.startStage === "sync" || value?.startStage === "kernel" ? value.startStage : null,
    startError: value?.startError && typeof value.startError.code === "string" ? value.startError : null,
    ...(value?.startWait === "plugin_apply_in_progress" || value?.startWait === "memory_source_cleanup_busy" ? { startWait: value.startWait } : {}),
    cleanupPending: value?.cleanupPending === true,
  };
}

export async function stopWebRuntime(): Promise<void> {
  if (!hasWebApi) throw new BackendUnavailableError("runtime.stop");
  await invokeWebCommand<null>("stop_runtime");
}

export async function restartWebRuntime(): Promise<string> {
  if (!hasWebApi) throw new BackendUnavailableError("runtime.restart");
  return invokeWebCommand<string>("restart_runtime");
}

/**
 * Creates a run session through the control plane.
 *
 * The browser asks the control plane, never a kernel. That is the property the
 * retired pass-through cost us: with a proxied kernel the page had to know the
 * kernel's protocol, so every kernel change was a frontend change.
 */
export async function createWebRuntimeSession(projectId = getWebProjectId()): Promise<{ id: string; kernel: string }> {
  if (!hasWebApi) throw new BackendUnavailableError("runtime.session.create");
  const res = await fetchWithWebAuth(apiUrl("/runtime/sessions"), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId },
    body: "{}",
  });
  return parseApiResponse<{ id: string; kernel: string }>(res);
}

/** The whole run, in the control plane's vocabulary. */
export async function fetchWebRuntimeTranscript(sessionId: string): Promise<WebRunTranscript> {
  if (!hasWebApi) throw new BackendUnavailableError("runtime.session.transcript");
  const res = await fetchWithWebAuth(apiUrl(`/runtime/sessions/${encodeURIComponent(sessionId)}/transcript`));
  return parseApiResponse<WebRunTranscript>(res);
}

/** The transcript shape the control plane serves; mirrors `@evimed/domain`'s RunTranscript. */
export interface WebRunTranscript {
  sessionId: string;
  messages: {
    role: "user" | "assistant" | "tool";
    source: "user" | "plugin" | "system" | "subagent";
    seq: number;
    time: number;
    turn: number;
    step: number;
    parts: Array<
      | { type: "text" | "reasoning"; text: string }
      | {
        type: "tool";
        tool: string;
        callId: string;
        status: "pending" | "completed" | "error";
        input: Record<string, unknown>;
        output: string;
        error: { name: string; code: string } | null;
      }
    >;
    usage: { input: number; output: number; cacheHit: number; cacheMiss: number } | null;
    interrupted: boolean;
  }[];
  turnEnd: { kind: string; code?: string; subCode?: string } | null;
  subagents: { sessionId: string; parentSessionId: string; label: string; capability: string }[];
  lastSeq: number;
}

export async function fetchWebReadiness(): Promise<WebReadiness> {
  if (!hasWebApi) throw new BackendUnavailableError("ready");
  const res = await fetchWithWebAuth(apiUrl("/ready"));
  const contentType = res.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json")
    ? await res.json()
    : await res.text();
  if (body && typeof body === "object" && "data" in body) {
    return (body as { data: WebReadiness }).data;
  }
  if (!res.ok) {
    const message =
      body && typeof body === "object" && "error" in body
        ? String((body as { error: unknown }).error)
        : typeof body === "string"
          ? body
          : `HTTP ${res.status}`;
    throw new Error(message);
  }
  return body as WebReadiness;
}

/** Anonymous route-family performance samples; no paths, content or stable user identifiers. */
export async function recordWebVital(sample: { route: string; device: string; name: string; id: string; value: number }): Promise<void> {
  if (!hasWebApi) return;
  await fetchWithWebAuth(apiUrl('/web-vitals'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sample), keepalive: true });
}

export async function putConversationReference(sessionId: string, projectId: string, reference: { kind: string; id: string; title: string }): Promise<void> {
  const res = await fetchWithWebAuth(apiUrl(`/research-sessions/${encodeURIComponent(sessionId)}/origin-reference`), {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Open-Science-Project': projectId }, body: JSON.stringify(reference),
  });
  await parseApiResponse(res);
}

/** Validate a selected saved object before placing its native draft. */
export async function stageVcrConversationReference(sessionId: string, projectId: string, reference: import("./runtimeUiNavigation").VcrObjectSelection): Promise<import("./runtimeUiNavigation").VcrObjectSelection> {
  const res = await fetchWithWebAuth(apiUrl(`/research-sessions/${encodeURIComponent(sessionId)}/vcr-reference`), { method: "POST", headers: { "Content-Type": "application/json", "X-Open-Science-Project": projectId }, body: JSON.stringify(reference) });
  return parseApiResponse<import("./runtimeUiNavigation").VcrObjectSelection>(res);
}

/** Account credentials for external agents; secrets exist only in the create response. */
export type WebAgentKeyScope = "memory.read" | "memory.history.read" | "memory.write" | "memory.remember" | "memory.manage" | "memory.observe" | "memory.share" | "learning.signal" | "memory.ingest" | "analysis.read" | "analysis.write";
export interface WebAgentKey {
  id: string;
  name: string;
  scopes: string[];
  projectId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}
export interface WebAgentKeyList { keys: WebAgentKey[]; scopes: string[]; usage?: { keyId: string; settledCalls: number; uncertainCalls: number; costCny: string }[] }
export async function fetchWebAgentKeys(): Promise<WebAgentKeyList> {
  const res = await fetchWithWebAuth(apiUrl("/agent-keys"), { cache: "no-store" });
  return parseApiResponse<WebAgentKeyList>(res);
}
export async function createWebAgentKey(input: { name: string; scopes: WebAgentKeyScope[] }): Promise<WebAgentKey & { key: string }> {
  const res = await fetchWithWebAuth(apiUrl("/agent-keys"), {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  return parseApiResponse<WebAgentKey & { key: string }>(res);
}
export async function revokeWebAgentKey(id: string): Promise<WebAgentKey> {
  const res = await fetchWithWebAuth(apiUrl(`/agent-keys/${encodeURIComponent(id)}`), { method: "DELETE", cache: "no-store" });
  return parseApiResponse<WebAgentKey>(res);
}
