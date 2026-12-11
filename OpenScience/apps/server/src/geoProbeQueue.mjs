/**
 * The measurement queue (build spec §5 "Probe queue", plan §4.3): rounds of
 * questions × engines × repeats, asked one at a time through the probe host,
 * each answer checked, kept with its screenshot, and counted only when it is
 * an answer.
 *
 * Hidden knowledge:
 *
 * - **One submitter at a time, across every process.** The probe host drives
 *   logged-in browser tabs (it answers 409 when busy). `tickProbe` submits and
 *   reads only while holding the Postgres advisory lock
 *   `hashtext('evimed_geo_probe')` (`GeoMeasureStore.withProbeLock`); a second
 *   worker finds it held and does nothing. One question × one engine × a fresh
 *   chat per request, `deep=0` — five engines bundled in one request are atomic
 *   and a timeout loses all five (the owner's `probe_client.py`).
 * - **Acceptance is recorded, never waited for under the lock.** The host takes
 *   an ask as a task (HTTP 202 and a request id) and answers it minutes later (a
 *   five-engine task measured 487 s). The moment it accepts, the id goes onto the
 *   job (`external_ref`), the lock is released and the task is read on later
 *   ticks, like an inclusion check, until it finishes or is older than
 *   `OPEN_SCIENCE_GEO_PROBE_TASK_MAX_AGE_MINUTES`. A job holding a task is never
 *   asked again, by retry, by lease recovery or by a restart: past the age limit
 *   it fails as `accepted_result_unavailable`. A task accepted and not finished
 *   is not a host failure and does not count toward the host-down breaker. One task
 *   is in flight per engine, and none is submitted to an engine the host reports
 *   with no idle slot (`/providers`), so the queue neither spends nor stacks asks
 *   the host cannot start. (The contract this client speaks names no priority flag and no
 *   fallback switch, so none is sent; an interactive ask from a runtime is not queued behind this.)
 * - **Always a fresh request.** There is no answer cache: every job is a new
 *   ask. A replayed answer would copy the last one ten times and make every
 *   stability, noise and re-measure verdict false (geo-skills decision 13).
 * - **Busy is a reason to wait, not a result.** 409/429 from the probe, or a
 *   vendor's own "busy" status word (`sanity.json` `retriable_raw_statuses`),
 *   puts the job back without using an attempt and backs off exponentially
 *   (`PROBE_BACKOFF_*`). After `PROBE_BACKOFF_MAX_RETRIES` busy answers in a
 *   row attempts are spent again, so a probe stuck busy cannot hold a round
 *   open forever, and the operator is told.
 * - **Suspect answers leave the denominator and are asked again.** A login
 *   page, captcha, empty shell, chrome-only page or capacity notice
 *   (`geoSanity.mjs`) is kept as a `suspect` snapshot, alerted, and its job
 *   re-queued up to `GEO_JOB_MAX_ATTEMPTS` asks: every question should end a
 *   round with the same number of valid answers per engine, because the
 *   metrics withdraw a pool's rates when its questions' denominators differ
 *   (package M, "evenness"). A refusal is an answer and stays.
 * - **A circuit breaker per engine.** `PROBE_CIRCUIT_BREAK_CONSECUTIVE`
 *   (the owner's catalogue constant when the metrics table carries it, 3 until
 *   then) suspect or failed answers in a row pause that engine: its jobs wait,
 *   the other engines go on, `/providers` is re-checked every 10 minutes and
 *   the engine resumes when its tab is found again. A round whose only
 *   remaining jobs are on a paused engine finishes with those jobs skipped, and
 *   the metrics then read that engine as absent for the round (「未测」), never
 *   as zero. The counters are per engine: one shared counter never reaches the
 *   threshold while any other engine answers (the owner's night run: doubao
 *   failed 14 times in a row between four healthy engines). A probe host that
 *   cannot be reached at all pauses every engine the same way, through the
 *   same breaker: its rounds then skip and close, and its engines resume at
 *   a re-check like any other. 2026-10-25: the host only stopped asking for
 *   ten minutes and paused no engine, so until a restart seeded the breaker
 *   every job spent its three asks and failed, and the confirmations and
 *   sentinel make-ups that wait for a skipped engine never came.
 * - **Big rounds run at night.** Baseline, weekly and noise rounds of more
 *   than 60 asks are asked only inside `OPEN_SCIENCE_GEO_NIGHT_WINDOW`
 *   (`22-07` in `OPEN_SCIENCE_GEO_TIMEZONE`, Asia/Shanghai); other rounds —
 *   a confirmation, a sentinel, a post-publication check — any time. One
 *   project asks at most `OPEN_SCIENCE_GEO_WEEKLY_ASK_CAP` times a week
 *   (Monday 00:00 in the zone); past it its jobs wait for next week.
 * - **Leases survive a crash**: a job is leased for the ask's timeout plus a
 *   minute; an expired lease is re-queued, unless the job holds an accepted task.
 * - **Baidu is measured through the vendor's inclusion check** (package C's
 *   `GeoInclusionClient`) until the probe host has a Baidu tab: submit, poll,
 *   a snapshot with `surface.mode = 'inclusion'` and no answer text, and a
 *   facts row that says only whether the brand was found. Accuracy and
 *   citation for that engine are then `not_measurable`, never zero. It does
 *   not use the probe host, so it runs outside the probe lock and the night
 *   window.
 *
 * @module geoProbeQueue
 */

import { GEO_METRICS, geoConstant, geoAutomationEnabled } from "@evimed/domain";
import { CONSUMER_ANSWER_UNAVAILABLE, GEO_PROBE_ALLOWED_PROVIDERS, GEO_PROBE_POLL_TRANSIENT_CODES, GEO_UNDELIVERED_FAILURE_CODES, GeoProbeGatewayError,
  probeUpstream } from "./geoProbeGateway.mjs";
import { citationRows } from "./geoParse.mjs";
import { classifyProbeAnswer, classifyProbeAnswerWithJudge, isRetriableRawStatus } from "./geoSanity.mjs";
import { storeGeoScreenshot } from "./geoScreenshots.mjs";
import { HttpError, randomId } from "./security.mjs";
import { GEO_JOB_MAX_ATTEMPTS } from "./geoConfirmationPolicy.mjs";

// ───────────────────────── vocabularies and limits ─────────────────────────

/** Round kinds (`rounds.kind`). */
export const GEO_ROUND_KINDS = Object.freeze(["baseline", "weekly", "sentinel", "post_publication", "confirm", "noise", "single_step"]);
/** Engines the probe host has tabs for. */
export const GEO_PROBE_ENGINES = Object.freeze([...GEO_PROBE_ALLOWED_PROVIDERS]);
/** Every engine a round may name: the probe's, and Baidu through the inclusion channel. */
export const GEO_MEASURE_ENGINES = Object.freeze([...GEO_PROBE_ENGINES, "baidu"]);

/** @param {string} name @param {number} fallback */
function catalogue(name, fallback) {
  try {
    const value = Number(geoConstant(name));
    return Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

/** Suspect or failed answers in a row that pause an engine (the owner's catalogue constant, in the domain's table). */
export const GEO_PROBE_BREAK_AFTER = Number(geoConstant("PROBE_CIRCUIT_BREAK_CONSECUTIVE"));
/** How often a paused engine's tab is re-checked. */
export const GEO_PROBE_RECHECK_MS = 10 * 60_000;
/**
 * The measurement queue's probe timeout: the probe host's own ceiling is about
 * five minutes a question, and an overnight round has no user waiting, so it
 * is not the runtime tool's 150 s cap (`geoProbeTimeoutMs`).
 */
export const GEO_QUEUE_PROBE_TIMEOUT_MS = 360_000;
const SCREENSHOT_TIMEOUT_MS = 60_000;
/** A job's lease: the ask, its screenshot, and a margin for the writes around them. */
const LEASE_MARGIN_MS = 60_000;
/**
 * How long a paused engine may hold a round open without a failed re-check:
 * a pause alone is not proof the engine is down (its tab may be back at the
 * next check), so its jobs are skipped only once a re-check since the pause
 * failed, or after this long.
 */
export const GEO_PROBE_SKIP_AFTER_MS = 30 * 60_000;
/** Asks one job may use before it is failed (the first and two retries). */
export { GEO_JOB_MAX_ATTEMPTS };
/** Rounds of these kinds with more asks than this wait for the night window. */
export const GEO_NIGHT_MIN_ASKS = 60;
/** The most asks one round may plan: a bound on a mistyped request, not a product limit. */
export const GEO_ROUND_MAX_ASKS = 5_000;
const BACKOFF_START_MS = catalogue("PROBE_BACKOFF_START_SEC", 1) * 1_000;
const BACKOFF_CAP_MS = catalogue("PROBE_BACKOFF_CAP_SEC", 60) * 1_000;
const BUSY_MAX = catalogue("PROBE_BACKOFF_MAX_RETRIES", 6);
/** A suspect or failed ask is asked again after this times its attempt number. */
const RETRY_DELAY_MS = 2 * 60_000;
/**
 * How long the vendor's inclusion check may stay pending before its job is failed, so that its round can close (Q-7): the
 * deployment's `OPEN_SCIENCE_GEO_INCLUSION_MAX_HOLD_HOURS`, counted from the request being taken. Six hours unless it says another.
 */
export const GEO_INCLUSION_MAX_HOLD_HOURS = 6;
/** The inclusion channel: how long a submitted task is held, and how often it is polled. */
const INCLUSION_HOLD_MS = 30 * 60_000;
const INCLUSION_POLL_MS = 60_000;
const INCLUSION_PER_TICK = 5;
/**
 * How long a probe task the host accepted may stay unfinished before its job is given up (`OPEN_SCIENCE_GEO_PROBE_TASK_MAX_AGE_MINUTES`),
 * counted from the host accepting it. The host's own ceiling is about five minutes a question; this is the margin for a host that
 * queues, restarts or is unreachable while a task runs. Past it the job fails as `accepted_result_unavailable` and is never asked
 * again (`open_science_geo_probe_tasks_total{outcome="accepted_result_unavailable"}`).
 */
export const GEO_PROBE_TASK_MAX_AGE_MINUTES = 45;
/** How often a held probe task is read: often while an answer is expected, then less; and how many a tick reads. */
const PROBE_POLL_MS = 10_000;
const PROBE_POLL_LATE_MS = 30_000;
const PROBE_POLL_LATE_AFTER_MS = 180_000;
const PROBE_POLLS_PER_TICK = 20;
/** A read of one held task, and the host's idle-slot check before a submission. */
const PROBE_READ_TIMEOUT_MS = 30_000;
const CAPACITY_CHECK_TIMEOUT_MS = 15_000;
/** How soon an engine the host reported with no idle slot is looked at again. */
const CAPACITY_RECHECK_MS = 15_000;
const DEFAULT_SURFACE = Object.freeze({ mode: "web", deep: false, newChat: true, city: null });

const BUSY_CODES = new Set(["geo_probe_busy", "geo_probe_rate_limited"]);
/**
 * Failures of a job whose task the host accepted (or answered from its fallback): the ask may have been paid for, so it is never asked
 * again by a retry. (`geo_probe_result_unavailable` is the client's, `accepted_result_unavailable` the queue's own after the age limit.)
 */
const NEVER_ASKED_AGAIN = new Set(["geo_probe_result_unavailable", "accepted_result_unavailable", CONSUMER_ANSWER_UNAVAILABLE]);
const CONFIG_CODES = new Set(["geo_probe_unconfigured", "geo_probe_endpoint_invalid", "geo_probe_plaintext_forbidden", "geo_probe_unauthorized"]);
/** The codes of an ask that never reached the provider (`GEO_UNDELIVERED_FAILURE_CODES`): a one-shot cell failed with one of them cost nothing. */
const UNDELIVERED_CODES = new Set(GEO_UNDELIVERED_FAILURE_CODES);
/**
 * The probe client's codes for a host that did not answer the ask (`geoProbeGateway.probeUpstream`): a job failed with one of them was
 * never put to its engine, and its question is asked again like a skipped one (the sentinel's make-up).
 */
export const GEO_PROBE_HOST_FAILURE_CODES = Object.freeze(["geo_probe_unavailable", "geo_probe_timeout", "geo_probe_upstream_error",
  "geo_probe_not_found", "geo_probe_response_invalid", "geo_probe_response_too_large"]);

// ───────────────────────── time in the module's zone ─────────────────────────

/** @param {Record<string, any>} config */
const zoneOf = (config) => String(config?.geoTimeZone || "Asia/Shanghai");

/** @param {Date} at @param {string} timeZone */
function zonedParts(at, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23", weekday: "short",
  }).formatToParts(at).map((part) => [part.type, part.value]));
  const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour),
    weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(String(parts.weekday)),
    offset: wall - Math.floor(at.getTime() / 1_000) * 1_000,
  };
}

/** The calendar day in the zone, `YYYY-MM-DD`. @param {Date} at @param {string} timeZone */
export function zonedDay(at, timeZone) {
  const { year, month, day } = zonedParts(at, timeZone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Midnight of the zone's day, as an instant. @param {Date} at @param {string} timeZone */
export function zonedDayStart(at, timeZone) {
  const { year, month, day, offset } = zonedParts(at, timeZone);
  return new Date(Date.UTC(year, month - 1, day) - offset);
}

/** Monday 00:00 of the zone's week, as an instant. @param {Date} at @param {string} timeZone */
export function zonedWeekStart(at, timeZone) {
  const start = zonedDayStart(at, timeZone);
  const { weekday } = zonedParts(at, timeZone);
  return zonedDayStart(new Date(start.getTime() - weekday * 86_400_000 + 12 * 3_600_000), timeZone);
}

/**
 * The night window `HH-HH` (start inclusive, end exclusive, may wrap past
 * midnight); a malformed value falls back to 22-07, equal ends mean always.
 * @param {unknown} value
 */
export function parseNightWindow(value) {
  const match = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/u.exec(String(value ?? ""));
  const start = match ? Number(match[1]) : 22;
  const end = match ? Number(match[2]) : 7;
  if (!match || start > 24 || end > 24) return { start: 22, end: 7 };
  return { start: start % 24, end: end % 24 };
}

/** Whether `at` is inside the configured night window. @param {Date} at @param {Record<string, any>} config */
export function nightWindowOpen(at, config) {
  const { start, end } = parseNightWindow(config?.geoNightWindow ?? "22-07");
  if (start === end) return true;
  const { hour } = zonedParts(at, zoneOf(config));
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

// ───────────────────────── the breaker and the worker's state ─────────────────────────

export class GeoProbeBreaker {
  /** @param {{ threshold?: number, recheckMs?: number, skipAfterMs?: number }} [options] */
  constructor({ threshold = GEO_PROBE_BREAK_AFTER, recheckMs = GEO_PROBE_RECHECK_MS, skipAfterMs = GEO_PROBE_SKIP_AFTER_MS } = {}) {
    this.threshold = threshold;
    this.recheckMs = recheckMs;
    this.skipAfterMs = skipAfterMs;
    /** @type {Map<string, { consecutive: number, pausedAt: number | null, lastCheckAt: number | null, failedCheckAt: number | null, resumedAt: number | null }>} */
    this.engines = new Map();
  }

  /** @param {string} engine */
  #entry(engine) {
    let entry = this.engines.get(engine);
    if (!entry) this.engines.set(engine, entry = { consecutive: 0, pausedAt: null, lastCheckAt: null, failedCheckAt: null, resumedAt: null });
    return entry;
  }

  /**
   * Whether the engine came back after `since` (epoch ms): a re-check found
   * it answering again, and it is not paused now. What the skipped
   * confirmation rounds wait for before they are asked again.
   * @param {string} engine @param {number} since
   */
  resumedAfter(engine, since) {
    const entry = this.engines.get(engine);
    return Boolean(entry && entry.pausedAt === null && entry.resumedAt !== null && entry.resumedAt > since);
  }

  /**
   * Seed from the newest stored statuses per engine (newest first): an engine
   * whose latest answers were all suspect or failed starts paused, and is
   * re-checked at once.
   * @param {Record<string, string[]>} byEngine @param {number} now
   */
  seed(byEngine, now) {
    for (const [engine, statuses] of Object.entries(byEngine)) {
      let consecutive = 0;
      for (const status of statuses) {
        if (status !== "suspect" && status !== "failed") break;
        consecutive += 1;
      }
      const entry = this.#entry(engine);
      entry.consecutive = consecutive;
      if (consecutive >= this.threshold) {
        entry.pausedAt = now;
        entry.failedCheckAt = null;
      }
    }
  }

  /**
   * One answer's status. Returns true when this answer paused the engine.
   * @param {string} engine @param {string} status @param {number} now
   */
  record(engine, status, now) {
    const entry = this.#entry(engine);
    if (status === "valid" || status === "refusal") {
      entry.consecutive = 0;
      return false;
    }
    entry.consecutive += 1;
    if (entry.pausedAt === null && entry.consecutive >= this.threshold) {
      entry.pausedAt = now;
      entry.lastCheckAt = now;
      entry.failedCheckAt = null;
      return true;
    }
    return false;
  }

  /**
   * The probe host itself did not answer: every engine is paused at once, and re-checked in `recheckMs` like one its answers paused.
   * A pause alone does not let a round skip an engine's jobs; the failed re-check does (`skippable`). Returns the engines this paused.
   * @param {readonly string[]} engines @param {number} now
   */
  pauseAll(engines, now) {
    /** @type {string[]} */
    const paused = [];
    for (const engine of engines) {
      const entry = this.#entry(engine);
      if (entry.pausedAt !== null) continue;
      entry.pausedAt = now;
      entry.lastCheckAt = now;
      entry.failedCheckAt = null;
      paused.push(engine);
    }
    return paused;
  }

  /** @returns {string[]} */
  paused() {
    return [...this.engines].filter(([, entry]) => entry.pausedAt !== null).map(([engine]) => engine).sort();
  }

  /** Paused engines due for a providers re-check. @param {number} now */
  due(now) {
    return this.paused().filter((engine) => {
      const entry = /** @type {{ lastCheckAt: number | null }} */ (this.engines.get(engine));
      return entry.lastCheckAt === null || now - entry.lastCheckAt >= this.recheckMs;
    });
  }

  /**
   * Paused engines whose remaining jobs a round may skip: a re-check since
   * the pause found the tab still gone, or the pause is older than
   * `skipAfterMs`. A freshly paused engine holds its round open.
   * @param {number} now
   */
  skippable(now) {
    return this.paused().filter((engine) => {
      const entry = /** @type {{ pausedAt: number, failedCheckAt: number | null }} */ (this.engines.get(engine));
      return (entry.failedCheckAt !== null && entry.failedCheckAt >= entry.pausedAt) || now - entry.pausedAt >= this.skipAfterMs;
    });
  }

  /** A re-check's result; true when the engine resumed. @param {string} engine @param {number} now @param {boolean} ready */
  checked(engine, now, ready) {
    const entry = this.#entry(engine);
    entry.lastCheckAt = now;
    if (!ready) {
      entry.failedCheckAt = now;
      return false;
    }
    entry.consecutive = 0;
    entry.pausedAt = null;
    entry.failedCheckAt = null;
    entry.resumedAt = now;
    return true;
  }
}

/**
 * @typedef {object} GeoMeasureState
 * @property {GeoProbeBreaker} breaker
 * @property {{ until: number, backoffMs: number, consecutive: number }} busy
 * @property {number} hostPausedUntil
 * @property {number} hostFailures
 * @property {boolean} seeded
 * @property {Map<string, number>} retriable   job id → vendor-busy answers in a row
 * @property {Map<string, number>} judgeAttempts   snapshot id → the answer's own judge failures
 * @property {Map<string, { count: number, firstTick: number }>} judgeStops   snapshot id → provider-side failures it met, and the parse tick of the first
 * @property {number} parseTicks     parse ticks run by this worker
 * @property {number} lastJudgedTick the parse tick of the latest successful judgement
 * @property {number} recountAt when the parse loop last looked for facts counted under an older registry (epoch ms, 0 = never)
 * @property {any} judge
 * @property {Record<string, number>} checkTotals   what the judge's three checks and the link checks found, since this process started (counted, never decided on)
 * @property {Record<string, number>} inclusionTotals   what the inclusion channel did, since this process started (submitted, polled, done, failed, expired)
 * @property {Record<string, number>} probeTotals   the probe tasks' outcomes since this process started (`GEO_PROBE_TASK_OUTCOMES`), the interactive gateway's included
 * @property {Map<string, number>} capacityWait   engine → until when (epoch ms) the host was last found with no idle slot for it
 * @property {any} upstream
 * @property {Set<string>} alerted
 * @property {Map<string, { refusals: number, at: number }>} notifyRetry   error id → the inbox's refusals of its notice in a row, and when it is tried next
 * @property {string} owner
 */

const states = new WeakMap();

/**
 * The worker's in-memory measurement state: the breaker, the busy backoff,
 * the judge's attempt counts, the alerts already sent. Kept per store object,
 * so one worker's ticks share it; `deps.state` overrides.
 * @param {object} [key] @returns {GeoMeasureState}
 */
export function geoMeasureState(key) {
  const existing = key ? states.get(key) : undefined;
  if (existing) return existing;
  /** @type {GeoMeasureState} */
  const state = {
    breaker: new GeoProbeBreaker(),
    busy: { until: 0, backoffMs: 0, consecutive: 0 },
    hostPausedUntil: 0,
    hostFailures: 0,
    seeded: false,
    retriable: new Map(),
    judgeAttempts: new Map(),
    judgeStops: new Map(),
    parseTicks: 0,
    lastJudgedTick: -1,
    recountAt: 0,
    judge: null,
    checkTotals: {},
    inclusionTotals: {},
    probeTotals: {},
    capacityWait: new Map(),
    upstream: null,
    alerted: new Set(),
    notifyRetry: new Map(),
    owner: `geo-probe-${process.pid}-${randomId().slice(0, 8)}`,
  };
  if (key) states.set(key, state);
  return state;
}

/**
 * Count one probe task outcome (`open_science_geo_probe_tasks_total{outcome}`). A state that does not exist yet counts nothing.
 * @param {{ probeTotals?: Record<string, number> } | null | undefined} state @param {string} outcome
 */
export function countProbeTask(state, outcome) {
  if (state?.probeTotals) state.probeTotals[outcome] = (state.probeTotals[outcome] ?? 0) + 1;
}

/**
 * @param {{ alertOperator?: (event: Record<string, any>) => unknown }} deps @param {GeoMeasureState} state
 * @param {Record<string, any> & { idempotencyKey: string }} event
 */
async function alert(deps, state, event) {
  if (state.alerted.has(event.idempotencyKey)) return;
  state.alerted.add(event.idempotencyKey);
  if (state.alerted.size > 5_000) state.alerted.clear();
  try {
    await deps.alertOperator?.(event);
  } catch {
    state.alerted.delete(event.idempotencyKey);
  }
}

/** @param {string} engine */
const engineLabel = (engine) => /** @type {Record<string, { display_name: string }>} */ (GEO_METRICS.engines)[engine]?.display_name ?? engine;

// ───────────────────────── rounds ─────────────────────────

/**
 * @typedef {object} GeoMeasureDeps
 * @property {import("./geoMeasureStore.mjs").GeoMeasureStore} store
 * @property {any} [judgeService]
 * @property {Record<string, any>} config
 * @property {() => Date} [now]
 * @property {GeoMeasureState} [state]
 * @property {ReturnType<typeof probeUpstream>} [upstream]   the probe client (default `probeUpstream(config)`)
 * @property {typeof fetch} [fetchImpl]
 * @property {{ engines: () => string[], submit: Function, poll: Function } | null} [inclusion]   package C's GeoInclusionClient
 * @property {(event: Record<string, any>) => unknown} [alertOperator]
 * @property {(round: { id: string, status: string }) => unknown} [onRoundFinished]
 * @property {number} [maxAsks]
 */

/**
 * The engines a round can actually be asked on in this deployment.
 * @param {Pick<GeoMeasureDeps, "inclusion">} deps
 */
export function measurableEngines(deps) {
  const inclusion = deps.inclusion?.engines?.() ?? [];
  return [...GEO_PROBE_ENGINES, ...inclusion.filter((engine) => GEO_MEASURE_ENGINES.includes(engine) && !GEO_PROBE_ENGINES.includes(engine))];
}

/**
 * Queue a round: its jobs, question-major (every engine and repeat of the
 * first question before the second), so a round cut short still covers every
 * engine alike.
 *
 * Defaults by kind: the measured questions of the current locked set; a noise
 * round asks the `PROBE_NOISE_QUESTION_COUNT` highest-weight of them
 * `PROBE_NOISE_SAMPLE_N` times each; a sentinel round the
 * `MI_SENTINEL_QUESTION_COUNT` highest-weight; a confirmation round needs its
 * question and engine and asks `EC_CONFIRM_REPEATS` times. Engines default to
 * the project's; an engine this deployment cannot ask is kept on the round
 * (so the metrics say 「未测」) but gets no jobs.
 *
 * @param {Pick<GeoMeasureDeps, "store" | "now" | "inclusion">} deps
 * @param {{ geoProjectId: string, kind: string, questionIds?: string[] | null, engines?: string[] | null, repeat?: number | null,
 *   ref?: Record<string, unknown> | null, contract?: Record<string, any> | null, requestKey?: string | null }} request
 * @returns {Promise<{ roundId: string, planned: number, engines: string[], absentEngines: string[], setVersion: number | null }>}
 */
export async function enqueueRound(deps, { geoProjectId, kind, questionIds = null, engines = null, repeat = null, ref = null, contract = null, requestKey = null }) {
  const { store } = deps;
  const now = (deps.now ?? (() => new Date()))();
  if (!GEO_ROUND_KINDS.includes(kind)) throw new HttpError(400, "geo_round_kind_invalid", "Unknown round kind.");
  const project = await store.project(geoProjectId);
  if (!project) throw new HttpError(404, "geo_project_not_found", "GEO project not found.");

  const requested = [...new Set((engines ?? project.engines).map((engine) => String(engine)))];
  if (!requested.length || requested.some((engine) => !GEO_MEASURE_ENGINES.includes(engine))) {
    throw new HttpError(400, "geo_round_engine_invalid", `Round engines must be drawn from: ${GEO_MEASURE_ENGINES.join(", ")}.`);
  }
  const channels = measurableEngines(deps);

  const { setVersion, questions: measured } = await store.measuredQuestions(geoProjectId);
  let questions;
  if (questionIds?.length) {
    const wanted = [...new Set(questionIds.map(String))];
    const found = await store.questions(geoProjectId, { ids: wanted });
    if (found.length !== wanted.length || found.some((question) => question.retired)) {
      throw new HttpError(400, "geo_round_question_invalid", "A round question is not a live question of this project.");
    }
    const order = new Map(wanted.map((id, index) => [id, index]));
    questions = found.sort((left, right) => /** @type {number} */ (order.get(left.id)) - /** @type {number} */ (order.get(right.id)));
  } else if (kind === "confirm") {
    throw new HttpError(400, "geo_round_question_invalid", "A confirmation round names its question.");
  } else if (kind === "noise") {
    questions = measured.slice(0, catalogue("PROBE_NOISE_QUESTION_COUNT", 10));
  } else if (kind === "sentinel") {
    questions = measured.slice(0, catalogue("MI_SENTINEL_QUESTION_COUNT", 10));
  } else {
    questions = measured;
  }
  const sets = (await store.query(`SELECT version, contract FROM evimed_geo.question_sets WHERE geo_project_id=$1 AND version=ANY($2::integer[])`,
    [geoProjectId, [...new Set(questions.map((question) => question.setVersion))]])).rows;
  const saved = sets.filter((set) => set.contract);
  if (saved.length && (sets.length !== 1 || saved.length !== 1)) {
    throw new HttpError(409, "geo_round_question_invalid", "A measurement agreement cannot mix questions from different versions.");
  }
  const agreement = saved[0]?.contract;
  if (agreement) {
    if (contract && Object.keys(agreement).some((key) => JSON.stringify(agreement[key]) !== JSON.stringify(contract[key]))) {
      throw new HttpError(409, "geo_round_question_invalid", "Use the saved question version's measurement agreement without an implicit override.");
    }
    if (agreement.samplingMode === "one_shot" && !(contract?.samplingMode === "one_shot" && requestKey)) {
      throw new HttpError(409, "geo_round_question_invalid", "One-shot questions require an explicit diagnosis start or recovery; automatic confirmation and monitoring cannot add calls.");
    }
    contract = { ...agreement, questionVersion: Number(saved[0].version) };
    if (engines == null) requested.splice(0, requested.length, ...agreement.engines);
    if (requested.some((engine) => !agreement.engines.includes(engine))) {
      throw new HttpError(409, "geo_round_engine_invalid", "Round engines must belong to the saved measurement agreement.");
    }
  }
  if (contract?.questionVersion != null && questions.some((question) => question.setVersion !== contract.questionVersion)) {
    throw new HttpError(400, "geo_round_question_invalid", "Round questions must belong to the measurement agreement's version.");
  }
  // Confirmation adds paid calls automatically; a preserved question/answer never grants that authority.
  // Explicit one-shot starts and already accepted rounds retain their existing paths.
  if (kind === "confirm" && (project.status !== "active" || !geoAutomationEnabled(project)
    || requested.some((engine) => !project.steps.monitoring.automation.engines.includes(engine)))) {
    throw new HttpError(409, "geo_monitoring_authorization_required", "Automatic confirmation requires current monitoring authorization for these engines.");
  }
  const admittedEngines = requested.filter((engine) => channels.includes(engine));
  const defaultRepeat = kind === "noise" ? catalogue("PROBE_NOISE_SAMPLE_N", 5) : kind === "confirm" ? catalogue("EC_CONFIRM_REPEATS", 10) : 1;
  const repeats = agreement ? agreement.repeats : contract?.samplingMode === "one_shot" ? 1 : repeat == null ? defaultRepeat : Number(repeat);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) throw new HttpError(400, "geo_round_repeat_invalid", "A round repeats each ask 1 to 20 times.");

  /** @type {Array<{ questionId: string, engine: string, repeatIndex: number }>} */
  const jobs = [];
  for (const question of questions) {
    for (let repeatIndex = 0; repeatIndex < repeats; repeatIndex += 1) {
      for (const engine of admittedEngines) jobs.push({ questionId: question.id, engine, repeatIndex });
    }
  }
  if (!jobs.length) throw new HttpError(409, "geo_round_empty", "Nothing to ask: no measured question or no engine this deployment can ask.");
  if (jobs.length > GEO_ROUND_MAX_ASKS) throw new HttpError(400, "geo_round_too_large", `A round plans at most ${GEO_ROUND_MAX_ASKS} asks.`);

  // The round's evaluation basis is not frozen here: a queued round can wait for hours (the night window, the weekly cap), and its
  // answers are judged against what stands when it starts (`GeoMeasureStore.startRound`, Q-9).
  const roundId = randomId("gr_");
  const createdId = await store.createRound({
    id: roundId, userId: project.userId, geoProjectId, kind,
    setVersion: questionIds?.length ? (questions[0]?.setVersion ?? setVersion) : setVersion,
    engines: requested, surface: { ...DEFAULT_SURFACE, ...(contract ? { measurementContract: contract } : {}) }, planned: jobs.length,
    ref: requestKey ? { ...ref, requestKey } : ref ?? null, now,
  }, jobs);
  return { roundId: createdId ?? roundId, planned: jobs.length, engines: admittedEngines, absentEngines: requested.filter((engine) => !admittedEngines.includes(engine)),
    setVersion: questionIds?.length ? (questions[0]?.setVersion ?? setVersion) : setVersion };
}

// ───────────────────────── the probe tick ─────────────────────────

/**
 * @typedef {object} GeoProbeCounts
 * @property {number} asked
 * @property {number} valid
 * @property {number} refusal
 * @property {number} suspect
 * @property {number} failed
 * @property {number} busy
 * @property {number} retried
 * @property {number} screenshotsStored
 * @property {string[]} paused     engines paused after this tick
 * @property {string[]} tripped    engines this tick paused
 * @property {string[]} resumed
 * @property {{ night: number, cap: number }} held
 * @property {number} roundsFinished
 * @property {{ submitted: number, polled: number, done: number, failed: number, expired: number }} inclusion
 * @property {{ held: number, polled: number, finished: number, expired: number, capacityWait: number }} tasks   the probe tasks this tick took (held: accepted and left to be read later), read, saw finish, gave up on, and found no idle slot for
 * @property {string | null} probe  why the probe asked nothing: locked, unconfigured, busy_backoff, host_paused, misconfigured
 */

/**
 * One pass of the queue: the inclusion channel, then (under the probe lock)
 * up to `maxAsks` asks, then close every round that has nothing left to ask.
 * @param {GeoMeasureDeps} deps
 * @returns {Promise<GeoProbeCounts>}
 */
export async function tickProbe(deps) {
  const { store, config } = deps;
  const state = deps.state ?? geoMeasureState(store);
  await store.ready();
  /** @type {GeoProbeCounts} */
  const counts = {
    asked: 0, valid: 0, refusal: 0, suspect: 0, failed: 0, busy: 0, retried: 0, screenshotsStored: 0,
    paused: [], tripped: [], resumed: [], held: { night: 0, cap: 0 }, roundsFinished: 0,
    inclusion: { submitted: 0, polled: 0, done: 0, failed: 0, expired: 0 }, tasks: { held: 0, polled: 0, finished: 0, expired: 0, capacityWait: 0 }, probe: null,
  };
  const inclusionEngines = measurableEngines(deps).filter((engine) => !GEO_PROBE_ENGINES.includes(engine));
  if (deps.inclusion && inclusionEngines.length) {
    try {
      await inclusionPass(deps, state, inclusionEngines, counts);
    } finally {
      // Counted since this process started, `open_science_geo_inclusion_total{event}`.
      for (const [event, count] of Object.entries(counts.inclusion)) if (count) state.inclusionTotals[event] = (state.inclusionTotals[event] ?? 0) + count;
    }
  }

  const configured = Boolean(String(config.geoProbeUrl ?? "").trim());
  if (!configured) {
    counts.probe = "unconfigured";
  } else {
    const upstream = deps.upstream ?? (state.upstream ??= probeUpstream(config, { fetchImpl: deps.fetchImpl, onTask: (outcome) => countProbeTask(state, outcome) }));
    const lock = await store.withProbeLock(() => probePass(deps, state, upstream, counts));
    if (!lock.acquired) counts.probe = "locked";
  }
  counts.paused = state.breaker.paused();
  await closeRounds(deps, state, inclusionEngines, counts);
  return counts;
}

/**
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state @param {ReturnType<typeof probeUpstream>} upstream @param {GeoProbeCounts} counts
 */
async function probePass(deps, state, upstream, counts) {
  const { store, config } = deps;
  const now = deps.now ?? (() => new Date());
  const start = now();
  await store.recoverExpiredLeases(start);
  if (!state.seeded) {
    state.breaker.seed(await store.recentProbeStatuses([...GEO_PROBE_ENGINES], state.breaker.threshold), start.getTime());
    state.seeded = true;
  }
  // The tasks the host accepted earlier are read before anything new is submitted; a host that is not answering is not read.
  if (state.hostPausedUntil <= start.getTime()) await heldPass(deps, state, upstream, counts);
  if (state.hostPausedUntil > start.getTime()) {
    counts.probe = "host_paused";
    return;
  }
  if (state.busy.until > start.getTime()) {
    counts.probe = "busy_backoff";
    return;
  }
  // The queue's own ceiling, not the runtime tool's: an overnight ask may take the probe host's full five minutes.
  const timeoutMs = Math.max(1_000, Number(config.geoQueueProbeTimeoutMs) || GEO_QUEUE_PROBE_TIMEOUT_MS);

  // Paused engines whose tab may be back.
  const due = state.breaker.due(start.getTime());
  if (due.length) {
    let ready = /** @type {string[]} */ ([]);
    try {
      ready = (await upstream.providers({ signal: AbortSignal.timeout(Math.min(timeoutMs, 60_000)) })).ready;
    } catch { /* still paused; checked again in ten minutes */ }
    for (const engine of due) {
      // The providers list says only that a tab exists. A tab can exist and be
      // stuck (production, 2026-09-25: 豆包's tab answered every ask with
      // 「45000ms 内未出现用户气泡」 while /providers kept saying tab_found), so an
      // engine resumes only when one short test ask actually comes back.
      const healthy = ready.includes(engine) && await engineAnswers(upstream, engine, Math.min(timeoutMs, 120_000));
      if (state.breaker.checked(engine, start.getTime(), healthy)) counts.resumed.push(engine);
    }
  }

  const maxAsks = Math.max(1, Number(deps.maxAsks ?? 1));
  for (let index = 0; index < maxAsks; index += 1) {
    const at = now();
    const window = {
      now: at,
      engines: [...GEO_PROBE_ENGINES],
      nightOpen: nightWindowOpen(at, config),
      nightMinAsks: GEO_NIGHT_MIN_ASKS,
      weekStart: zonedWeekStart(at, zoneOf(config)),
      weeklyCap: Math.max(0, Number(config.geoWeeklyAskCap ?? 1_500) || 0),
    };
    // An engine is given no job while it has a task in flight (one at a time per engine) or the host just reported it with no idle slot.
    const holding = await store.enginesHoldingTasks([...GEO_PROBE_ENGINES]);
    const waiting = [...state.capacityWait].filter(([, until]) => until > at.getTime()).map(([engine]) => engine);
    const job = await store.leaseNextJob({
      ...window, owner: state.owner, leaseUntil: new Date(at.getTime() + timeoutMs + SCREENSHOT_TIMEOUT_MS + LEASE_MARGIN_MS),
      paused: [...state.breaker.paused(), ...holding, ...waiting],
    });
    if (!job) {
      counts.held = await store.heldJobs(window);
      return;
    }
    await store.startRound(job.roundId, at, zonedDay(at, zoneOf(config)));
    const next = await askJob(deps, state, upstream, job, counts, timeoutMs);
    if (next === "stop") return;
  }
}

/**
 * Whether an engine answers at all: one short question on a new chat, and a
 * valid answer back. Busy, failed, suspect or thrown all read as "not yet".
 * @param {{ ask: (request: Record<string, any>) => Promise<{ results: any[] }> }} upstream @param {string} engine @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
export async function engineAnswers(upstream, engine, timeoutMs) {
  try {
    const asked = await upstream.ask({ question: "请用一句话介绍一下你自己。", providers: [engine], deep: 0, newChat: 1, signal: AbortSignal.timeout(timeoutMs) });
    const row = asked?.results?.[0];
    // A short self-introduction is an answer; an empty shell, a login or
    // captcha page, a capacity notice or bare page chrome is not.
    const verdict = classifyProbeAnswer({ rawStatus: row?.status, answer: String(row?.answer ?? "") });
    return verdict.status === "valid" || verdict.status === "refusal" || verdict.reason === "too_short";
  } catch {
    return false;
  }
}

/**
 * Ask one leased job. The host accepts an ask as a task: its request id goes onto the job at once (`external_ref`) and the job is left
 * to be read on later ticks (`heldPass`); a host that answers in the request itself is settled here.
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state @param {ReturnType<typeof probeUpstream>} upstream
 * @param {ReturnType<typeof import("./geoMeasureStore.mjs").jobRow>} job @param {GeoProbeCounts} counts @param {number} timeoutMs
 * @returns {Promise<"next" | "stop">}
 */
async function askJob(deps, state, upstream, job, counts, timeoutMs) {
  const { store, config } = deps;
  const now = deps.now ?? (() => new Date());
  const [question] = await store.questions(job.geoProjectId, { ids: [job.questionId] });
  if (!question) {
    await store.finishJob(job.id, { now: now(), status: "skipped", errorCode: "question_missing" });
    return "next";
  }
  const oneShot = job.samplingMode === "one_shot";
  // Nothing is spent on an engine the host has no idle slot for: the job goes back, its attempt refunded, and the engine is looked at again soon.
  if (!(await engineHasCapacity(upstream, job.engine))) {
    const at = now();
    state.capacityWait.set(job.engine, at.getTime() + CAPACITY_RECHECK_MS);
    await store.requeueJob(job.id, { now: at, refundAttempt: true, runAfter: new Date(at.getTime() + CAPACITY_RECHECK_MS) });
    counts.tasks.capacityWait += 1;
    countProbeTask(state, "capacity_wait");
    return "next";
  }
  const askedAt = job.sampleStartedAt ? new Date(job.sampleStartedAt) : null;
  if (job.roundKind === "confirm" && !(await store.markConfirmationDispatch(job))) return "next";
  /** @type {Awaited<ReturnType<ReturnType<typeof probeUpstream>["submit"]>>} */
  let answer;
  let acceptedRef = null;
  try {
    answer = await upstream.submit({ question: question.text, providers: [job.engine], deep: 0, newChat: 1, signal: AbortSignal.timeout(timeoutMs),
      onAccepted: async ({ requestId }) => { acceptedRef = requestId; await holdAcceptedTask(deps, job, requestId, now); job.externalRef = requestId; } });
  } catch (error) {
    const code = String(/** @type {any} */ (error)?.code ?? "geo_probe_failed");
    if (job.roundKind === "confirm" && acceptedRef) {
      if (job.externalRef) { counts.tasks.held += 1; return "next"; }
      const saved = (await store.query(`SELECT external_ref FROM evimed_geo.probe_jobs WHERE id=$1`, [job.id])).rows[0]?.external_ref;
      if (saved === acceptedRef) { counts.tasks.held += 1; return "next"; }
      await store.finishJob(job.id, { now: now(), status: "failed", errorCode: "delivery_unknown_no_automatic_retry" });
      counts.failed += 1;
      return "next";
    }
    // A configuration failure occurs before submission. A confirmation's busy
    // response, however, follows a send and therefore consumes its attempt.
    if (BUSY_CODES.has(code)) {
      await busy(deps, state, job, counts);
      return "stop";
    }
    if (CONFIG_CODES.has(code)) {
      await store.requeueJob(job.id, { now: now(), refundAttempt: true });
      counts.probe = "misconfigured";
      await alert(deps, state, { kind: "geo_probe_misconfigured", code, message: "The GEO probe endpoint is not usable; measurement is waiting.",
        idempotencyKey: `geo:probe_misconfigured:${code}` });
      return "stop";
    }
    // Unknown only where the ask may have reached the engine: a timeout, an upstream error after the send, a malformed answer.
    // A host that could not be connected to (`geo_probe_unavailable`) or a request it refused was never put to the engine.
    const deliveryUnknown = (oneShot || job.roundKind === "confirm") && !UNDELIVERED_CODES.has(code);
    // Keep dispatch uncertainty on the failed cell so an explicit recovery can explain another possible charge.
    const snapshotId = randomId("gs_");
    await store.insertSnapshot({
      id: snapshotId, userId: job.userId, roundId: job.roundId, geoProjectId: job.geoProjectId, questionId: job.questionId, engine: job.engine,
      askedAt, status: "failed", answerText: null, answerSha256: null, citations: [], screenshotSha256: null,
      surface: { ...DEFAULT_SURFACE }, latencyMs: askedAt ? now().getTime() - askedAt.getTime() : null, warnings: [`probe_error:${code}`, ...(deliveryUnknown ? ["delivery_unknown_no_automatic_retry"] : [])], probeJobId: job.id,
    });
    counts.asked += 1;
    counts.failed += 1;
    // The job's reason is the probe client's code (a host that did not answer is `GEO_PROBE_HOST_FAILURE_CODES`); a one-shot job whose
    // request may have been delivered says so instead, and is never retried automatically.
    const reason = deliveryUnknown ? "delivery_unknown_no_automatic_retry" : code;
    await retryOrFail(deps, job, oneShot ? reason : "failed", snapshotId, counts, reason);
    // A task the host accepted and could not be established is not the host failing to answer: it did answer, with a task.
    if (code === "geo_probe_result_unavailable") {
      state.hostFailures = 0;
      return "next";
    }
    state.hostFailures += 1;
    if (state.hostFailures >= GEO_PROBE_BREAK_AFTER) {
      state.hostPausedUntil = now().getTime() + GEO_PROBE_RECHECK_MS;
      state.hostFailures = 0;
      counts.tripped.push(...state.breaker.pauseAll(GEO_PROBE_ENGINES, now().getTime()));
      await alert(deps, state, { kind: "geo_probe_host_down", code, message: "The GEO probe host did not answer several times in a row; measurement pauses for ten minutes.",
        idempotencyKey: `geo:probe_host_down:${zonedDay(now(), zoneOf(config))}:${now().getUTCHours()}` });
      return "stop";
    }
    return "next";
  }
  state.hostFailures = 0;
  state.busy = { until: 0, backoffMs: 0, consecutive: 0 };
  if ("pending" in answer) {
    // The host took the task; its id is on the job (`holdAcceptedTask`). It is read on later ticks, and this one goes on.
    counts.tasks.held += 1;
    return "next";
  }
  return settleAnswer(deps, state, upstream, job, answer, counts, askedAt);
}

/**
 * Whether the host can start an ask for this engine now: false only when its pool is reported with no idle slot and some busy ones.
 * An engine the host does not list, a host that does not report pools, and a failure of the check itself all read as "ask": the ask
 * is how those are learned and classified.
 * @param {{ providers?: Function }} upstream @param {string} engine
 */
async function engineHasCapacity(upstream, engine) {
  if (typeof upstream.providers !== "function") return true;
  try {
    const { providers } = await upstream.providers({ signal: AbortSignal.timeout(CAPACITY_CHECK_TIMEOUT_MS) });
    return providers.find((/** @type {{ provider: string }} */ row) => row.provider === engine)?.state !== "busy";
  } catch {
    return true;
  }
}

/**
 * Put the accepted task's request id on the job, before anything is waited for: from here a restart, a lapsed lease or a retry reads the
 * task and never submits it again. The job is left leased (`external_ref` set) and due to be read soon. If the write cannot be made the
 * ask ends as an accepted task whose result cannot be established, which is never asked again either.
 * @param {GeoMeasureDeps} deps @param {{ id: string }} job @param {string} requestId @param {() => Date} now
 */
async function holdAcceptedTask(deps, job, requestId, now) {
  const at = now();
  const horizonMs = taskMaxAgeMs(deps.config) + 10 * 60_000;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await deps.store.holdJob(job.id, requestId, { now: at, leaseUntil: new Date(at.getTime() + horizonMs), runAfter: new Date(at.getTime() + PROBE_POLL_MS) });
      return;
    } catch {
      if (attempt >= 3) {
        throw new GeoProbeGatewayError(502, "geo_probe_result_unavailable",
          "The accepted GEO probe task could not be recorded on its job. Delivery is unknown; it is not submitted again.", requestId);
      }
    }
  }
}

/** The age limit of a held probe task, in milliseconds. @param {Record<string, any>} config */
function taskMaxAgeMs(config) {
  const minutes = Number(config.geoProbeTaskMaxAgeMinutes);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : GEO_PROBE_TASK_MAX_AGE_MINUTES) * 60_000;
}

/**
 * Record what an answered ask came back with and settle its job: retry it, or finish it.
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state @param {ReturnType<typeof probeUpstream>} upstream
 * @param {ReturnType<typeof import("./geoMeasureStore.mjs").jobRow>} job @param {import("./geoProbeGateway.mjs").GeoProbeAnswers} answer
 * @param {GeoProbeCounts} counts @param {Date | null} askedAt when the ask was made, if known
 * @returns {Promise<"next" | "stop">}
 */
async function settleAnswer(deps, state, upstream, job, answer, counts, askedAt) {
  const { store, config } = deps;
  const now = deps.now ?? (() => new Date());
  const oneShot = job.samplingMode === "one_shot";
  // A reply without a result row is a probe that said nothing: not a measurement.
  const row = answer.results[0] ?? { status: "failed", answer: "", answerTruncated: false, answerDigest: null, screenshotName: null, latencyMs: null,
    error: "the probe returned no result" };
  const raw = /** @type {Record<string, any>} */ (answer.raw[0] ?? {});
  const rawStatus = String(raw.status ?? "").trim().toLowerCase();
  if (!oneShot && job.roundKind !== "confirm" && isRetriableRawStatus(rawStatus)) {
    // The vendor, not the probe host, is busy: this job waits, the others go on.
    const bounces = (state.retriable.get(job.id) ?? 0) + 1;
    state.retriable.set(job.id, bounces);
    if (bounces <= BUSY_MAX) {
      await store.requeueJob(job.id, { now: now(), refundAttempt: true, runAfter: new Date(now().getTime() + backoffMs(bounces)) });
      counts.busy += 1;
      return "next";
    }
    state.retriable.delete(job.id);
  }
  // The host answered from its paid third-party fallback because the consumer page gave nothing: not a consumer answer, asked again it
  // would only trigger the fallback again, and not evidence of a login page or an empty shell either.
  const fallback = row.error === CONSUMER_ANSWER_UNAVAILABLE;
  const sanityInput = { rawStatus: row.status === "ok" ? "ok" : (rawStatus === "ok" ? "failed" : rawStatus || "failed"), answer: row.answer };
  let verdict = classifyProbeAnswer(sanityInput);
  if (deps.judgeService) {
    try {
      const project = await store.project(job.geoProjectId);
      if (project?.userId === job.userId && project.projectId) {
        verdict = await classifyProbeAnswerWithJudge(sanityInput, deps.judgeService, {
          userId: job.userId, projectId: project.projectId, taskId: job.id, module: "geo",
        });
      }
    } catch { /* Missing or changed ownership keeps the original sanity verdict. */ }
  }

  /** @type {string[]} */
  const warnings = [];
  if (verdict.reason) warnings.push(`sanity:${verdict.reason}${verdict.marker ? `:${verdict.marker}` : ""}`);
  if (row.answerTruncated) warnings.push("answer_truncated");
  if (row.error) warnings.push(`probe_error:${String(row.error).slice(0, 200)}`);
  // A screenshot the client could not serve is said: the answer stands without its picture.
  if (Array.isArray(row.warnings)) warnings.push(...row.warnings.map((/** @type {unknown} */ warning) => String(warning).slice(0, 200)));
  if (answer.integrity.transport === "plaintext" && !answer.integrity.signed) warnings.push("plaintext_unsigned");
  let screenshotSha256 = null;
  if (row.screenshotName) {
    try {
      const shot = await upstream.screenshot({ name: row.screenshotName, signal: AbortSignal.timeout(SCREENSHOT_TIMEOUT_MS) });
      const stored = await storeGeoScreenshot(String(config.dataDir ?? ""), shot.bytes);
      screenshotSha256 = stored.sha256;
      if (stored.stored) counts.screenshotsStored += 1;
    } catch (error) {
      warnings.push(`screenshot_unavailable:${String(/** @type {any} */ (error)?.code ?? "error")}`);
    }
  }
  const snapshotId = randomId("gs_");
  await store.insertSnapshot({
    id: snapshotId, userId: job.userId, roundId: job.roundId, geoProjectId: job.geoProjectId, questionId: job.questionId, engine: job.engine,
    askedAt, status: verdict.status, answerText: row.answer || null, answerSha256: row.answerDigest,
    citations: citationRows(raw.search_results, row.answer, job.engine), screenshotSha256,
    surface: { ...DEFAULT_SURFACE, transport: answer.integrity.transport, signed: answer.integrity.signed, responseDigest: answer.integrity.responseDigest },
    latencyMs: row.latencyMs ?? (askedAt ? now().getTime() - askedAt.getTime() : null), warnings, probeJobId: job.id,
  });
  counts.asked += 1;
  counts[/** @type {"valid" | "refusal" | "suspect" | "failed"} */ (verdict.status)] += 1;
  state.retriable.delete(job.id);

  if (!fallback && state.breaker.record(job.engine, verdict.status, now().getTime())) {
    counts.tripped.push(job.engine);
    await alert(deps, state, {
      kind: "geo_probe_engine_paused", engine: job.engine,
      message: `${engineLabel(job.engine)} answered ${state.breaker.threshold} times in a row with a login page, an empty shell or an error; it is paused and re-checked every ten minutes.`,
      idempotencyKey: `geo:probe_engine_paused:${job.engine}:${now().toISOString().slice(0, 13)}`,
    });
  }
  if (verdict.status === "valid" || verdict.status === "refusal") {
    await store.finishJob(job.id, { now: now(), status: "done", snapshotId });
    return "next";
  }
  if (verdict.status === "suspect" && !oneShot) {
    await alert(deps, state, {
      kind: "geo_probe_suspect", engine: job.engine, geoProjectId: job.geoProjectId, snapshotId, reason: verdict.reason,
      message: `${engineLabel(job.engine)} returned something that is not an answer (${verdict.reason}); it is out of the denominator and will be asked again.`,
      idempotencyKey: `geo:probe_suspect:${job.engine}:${now().toISOString().slice(0, 13)}`,
    });
  }
  await retryOrFail(deps, job, verdict.status, snapshotId, counts, fallback ? CONSUMER_ANSWER_UNAVAILABLE : verdict.status);
  return "next";
}

/**
 * The probe tasks the host accepted earlier and has not yet been read to their end: each is read once (no waiting), and its job is
 * settled when the task has finished, held again while it has not, and given up only when the task is older than the age limit or the
 * host has no such task / answered something that is not this ask's. A task is never submitted again, and an unreadable host is not a
 * failed host: reads that cannot reach it only hold the job again.
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state @param {ReturnType<typeof probeUpstream>} upstream @param {GeoProbeCounts} counts
 */
async function heldPass(deps, state, upstream, counts) {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const maxAgeMs = taskMaxAgeMs(deps.config);
  /** Hold the job on its task again, to be read after the pause the task's age asks for. @param {{ id: string, externalRef: string | null, submittedAt: string | null }} job @param {Date} at */
  const holdAgain = async (job, at) => {
    const age = job.submittedAt ? at.getTime() - Date.parse(job.submittedAt) : 0;
    await store.holdJob(job.id, /** @type {string} */ (job.externalRef), {
      now: at, leaseUntil: new Date(at.getTime() + Math.max(0, maxAgeMs - age) + 10 * 60_000),
      runAfter: new Date(at.getTime() + (age < PROBE_POLL_LATE_AFTER_MS ? PROBE_POLL_MS : PROBE_POLL_LATE_MS)),
    });
  };
  for (const job of await store.heldJobsToPoll({ now: now(), engines: [...GEO_PROBE_ENGINES], limit: PROBE_POLLS_PER_TICK })) {
    const at = now();
    // A lease that lapsed under a held task is what recovery used to answer by asking again; the task is read instead.
    if (job.leaseUntil && Date.parse(job.leaseUntil) < at.getTime()) countProbeTask(state, "resubmit_prevented");
    const [question] = await store.questions(job.geoProjectId, { ids: [job.questionId] });
    if (!question) {
      await store.finishJob(job.id, { now: at, status: "skipped", errorCode: "question_missing" });
      continue;
    }
    const askedAt = job.sampleStartedAt ? new Date(job.sampleStartedAt) : null;
    const expired = Boolean(job.submittedAt) && at.getTime() - Date.parse(/** @type {string} */ (job.submittedAt)) >= maxAgeMs;
    /** @type {Awaited<ReturnType<ReturnType<typeof probeUpstream>["read"]>>} */
    let read;
    try {
      read = await upstream.read({ requestId: job.externalRef, question: question.text, providers: [job.engine], deep: 0, newChat: 1, wait: false,
        signal: AbortSignal.timeout(PROBE_READ_TIMEOUT_MS) });
      counts.tasks.polled += 1;
    } catch (error) {
      const code = String(/** @type {any} */ (error)?.code ?? "geo_probe_failed");
      const unreachable = GEO_PROBE_POLL_TRANSIENT_CODES.includes(code);
      if (unreachable && !expired) {
        await holdAgain(job, at);
        continue;
      }
      // Final: the age limit passed while the host could not be read (counted here), or the host has no such task or answered something
      // that is not this ask's (the client has counted it).
      await abandonTask(deps, state, job, askedAt, unreachable ? "accepted_result_unavailable" : code, counts, unreachable);
      continue;
    }
    if ("pending" in read) {
      if (expired) await abandonTask(deps, state, job, askedAt, "accepted_result_unavailable", counts, true);
      else await holdAgain(job, at);
      continue;
    }
    state.hostFailures = 0;
    counts.tasks.finished += 1;
    await settleAnswer(deps, state, upstream, job, read, counts, askedAt);
  }
}

/**
 * Give up on an accepted task: a failed snapshot says so, and the job fails with the task's reason and is not asked again (a one-shot cell
 * says its delivery is unknown, like any failure after the send). `limit`: the queue's age limit was reached, which is counted here; the
 * client counts every other task it could not establish.
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state
 * @param {ReturnType<typeof import("./geoMeasureStore.mjs").jobRow>} job @param {Date | null} askedAt @param {string} code @param {GeoProbeCounts} counts @param {boolean} limit
 */
async function abandonTask(deps, state, job, askedAt, code, counts, limit) {
  const { store } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const oneShot = job.samplingMode === "one_shot" || job.roundKind === "confirm";
  const snapshotId = randomId("gs_");
  await store.insertSnapshot({
    id: snapshotId, userId: job.userId, roundId: job.roundId, geoProjectId: job.geoProjectId, questionId: job.questionId, engine: job.engine,
    askedAt, status: "failed", answerText: null, answerSha256: null, citations: [], screenshotSha256: null,
    surface: { ...DEFAULT_SURFACE }, latencyMs: askedAt ? now.getTime() - askedAt.getTime() : null,
    warnings: [`probe_error:${code}`, "accepted_task_not_read", ...(oneShot ? ["delivery_unknown_no_automatic_retry"] : [])], probeJobId: job.id,
  });
  counts.asked += 1;
  counts.failed += 1;
  counts.tasks.expired += 1;
  if (limit) countProbeTask(state, "accepted_result_unavailable");
  // Not the engine breaker's business (the task may be fine), not the host breaker's (the host took it), and never a retry.
  await store.finishJob(job.id, { now, status: "failed", snapshotId, errorCode: oneShot ? "delivery_unknown_no_automatic_retry" : "accepted_result_unavailable" });
}

/** @param {number} attempt */
function backoffMs(attempt) {
  return Math.min(BACKOFF_CAP_MS, BACKOFF_START_MS * 2 ** Math.max(0, attempt - 1));
}

/**
 * The probe host is busy: the queue backs off. Confirmations have already
 * sent a request and cannot refund that attempt; other rounds retain their
 * existing bounded busy-refund policy.
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state @param {{ id: string, attempts: number, roundKind?: string | null }} job @param {GeoProbeCounts} counts
 */
async function busy(deps, state, job, counts) {
  const now = (deps.now ?? (() => new Date()))();
  state.busy.consecutive += 1;
  state.busy.backoffMs = backoffMs(state.busy.consecutive);
  state.busy.until = now.getTime() + state.busy.backoffMs;
  const refund = job.roundKind !== "confirm" && state.busy.consecutive <= BUSY_MAX;
  if (!refund && job.attempts >= GEO_JOB_MAX_ATTEMPTS) {
    // Busy past the limit with its asks used up: failed, not bounced forever.
    await deps.store.finishJob(job.id, { now, status: "failed", errorCode: job.roundKind === "confirm" ? "delivery_unknown_no_automatic_retry" : "probe_busy" });
  } else {
    await deps.store.requeueJob(job.id, { now, refundAttempt: refund, errorCode: refund ? null : "probe_busy" });
  }
  counts.busy += 1;
  counts.probe = "busy_backoff";
  if (!refund) {
    await alert(deps, state, { kind: "geo_probe_busy", message: "The GEO probe has been busy for every ask in a row; jobs now spend attempts while it stays busy.",
      idempotencyKey: `geo:probe_busy:${now.toISOString().slice(0, 13)}` });
  }
}

/**
 * A suspect or failed ask: asked again later while attempts remain, else the
 * job fails (its snapshot stays, out of every denominator). `errorCode` is
 * the job's reason when it is not the answer's status: the probe client's
 * code for a host that did not answer (`GEO_PROBE_HOST_FAILURE_CODES`). A
 * one-shot job (`samplingMode`) is never requeued.
 * @param {GeoMeasureDeps} deps @param {{ id: string, attempts: number, samplingMode?: string | null, roundKind?: string | null, externalRef?: string | null }} job @param {string} status @param {string} snapshotId @param {GeoProbeCounts} counts
 * @param {string} [errorCode]
 */
async function retryOrFail(deps, job, status, snapshotId, counts, errorCode = status) {
  const now = (deps.now ?? (() => new Date()))();
  if (job.roundKind === "confirm" && (job.externalRef || errorCode === "delivery_unknown_no_automatic_retry" || job.attempts >= GEO_JOB_MAX_ATTEMPTS)) {
    await deps.store.finishJob(job.id, { now, status: "failed", snapshotId, errorCode: "delivery_unknown_no_automatic_retry" });
    return;
  }
  if (!NEVER_ASKED_AGAIN.has(errorCode) && job.samplingMode !== "one_shot" && job.attempts < GEO_JOB_MAX_ATTEMPTS) {
    await deps.store.requeueJob(job.id, { now, runAfter: new Date(now.getTime() + RETRY_DELAY_MS * job.attempts), errorCode });
    counts.retried += 1;
    return;
  }
  await deps.store.finishJob(job.id, { now, status: "failed", snapshotId, errorCode });
}

// ───────────────────────── the inclusion channel ─────────────────────────

/**
 * Poll the tasks already submitted, then submit the next few.
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state @param {string[]} engines @param {GeoProbeCounts} counts
 */
async function inclusionPass(deps, state, engines, counts) {
  const { store, config } = deps;
  const inclusion = /** @type {NonNullable<GeoMeasureDeps["inclusion"]>} */ (deps.inclusion);
  const now = deps.now ?? (() => new Date());
  const start = now();
  await store.recoverExpiredLeases(start);
  const configuredHours = Number(config.geoInclusionMaxHoldHours);
  const holdLimitMs = (Number.isFinite(configuredHours) && configuredHours > 0 ? configuredHours : GEO_INCLUSION_MAX_HOLD_HOURS) * 3_600_000;
  /**
   * A request the vendor still leaves pending (or whose poll keeps failing) after the limit is given up: the job fails, which is what lets
   * its round close. Until then every poll held it again, and it was held for good: a leased job keeps its round open.
   * @param {{ id: string, submittedAt: string | null, roundKind?: string | null }} job @param {Date} at
   */
  const heldTooLong = async (job, at) => {
    if (!job.submittedAt || at.getTime() - Date.parse(job.submittedAt) < holdLimitMs) return false;
    await store.finishJob(job.id, { now: at, status: "failed", errorCode: job.roundKind === "confirm" ? "delivery_unknown_no_automatic_retry" : "inclusion_hold_expired" });
    counts.inclusion.expired += 1;
    return true;
  };

  for (const job of await store.heldJobsToPoll({ now: start, engines, limit: 20 })) {
    const at = now();
    /** @type {any} */
    let result;
    try {
      result = await inclusion.poll(job.engine, job.externalRef);
      counts.inclusion.polled += 1;
    } catch {
      if (await heldTooLong(job, at)) continue;
      await store.holdJob(job.id, /** @type {string} */ (job.externalRef), {
        now: at, leaseUntil: new Date(at.getTime() + INCLUSION_HOLD_MS), runAfter: new Date(at.getTime() + 5 * INCLUSION_POLL_MS),
      });
      continue;
    }
    if (result.status === "pending") {
      if (await heldTooLong(job, at)) continue;
      await store.holdJob(job.id, /** @type {string} */ (job.externalRef), {
        now: at, leaseUntil: new Date(at.getTime() + INCLUSION_HOLD_MS), runAfter: new Date(at.getTime() + INCLUSION_POLL_MS),
      });
      continue;
    }
    const snapshotId = randomId("gs_");
    const valid = result.status === "valid" && typeof result.hit === "boolean";
    await store.insertSnapshot({
      id: snapshotId, userId: job.userId, roundId: job.roundId, geoProjectId: job.geoProjectId, questionId: job.questionId, engine: job.engine,
      askedAt: job.sampleStartedAt ? new Date(job.sampleStartedAt) : null, status: valid ? "valid" : "failed", answerText: null, answerSha256: null, citations: [], screenshotSha256: null,
      surface: { mode: "inclusion", requestId: result.requestId ?? job.externalRef, hit: result.hit ?? null, keywordRes: String(result.keywordRes ?? "").slice(0, 300),
        shareUrl: result.shareUrl ?? null, screenshotUrl: result.screenshotUrl ?? null, checkedAt: result.checkedAt ?? null },
      latencyMs: null, warnings: valid ? [] : ["inclusion_failed"], probeJobId: job.id,
    });
    if (valid) {
      const frozen = await store.projectContext(job.geoProjectId, job.roundId);
      const name = String(frozen?.judgeProduct?.brandName ?? "").trim() || "本品";
      await store.writeFacts({ id: snapshotId, userId: job.userId, geoProjectId: job.geoProjectId }, {
        // The channel says only whether the brand words were found.
        brands: result.hit ? [{ name, ours: true, competitor: false, position: null, inRecommendation: false, count: 1 }] : [],
        mentionsOurs: result.hit, brandsMentioned: result.hit ? 1 : 0, parserVersion: "inclusion-1", judgedAt: null,
        failureMode: result.hit ? null : "omitted",
      }, { at });
      await store.finishJob(job.id, { now: at, status: "done", snapshotId });
      counts.inclusion.done += 1;
      continue;
    }
    counts.inclusion.failed += 1;
    await retryOrFail(deps, job, "failed", snapshotId, counts);
  }

  for (let index = 0; index < INCLUSION_PER_TICK; index += 1) {
    const at = now();
    const job = await store.leaseNextJob({
      now: at, owner: state.owner, leaseUntil: new Date(at.getTime() + INCLUSION_HOLD_MS), engines, paused: [],
      // The vendor's check does not use the probe host: no night window.
      nightOpen: true, nightMinAsks: GEO_NIGHT_MIN_ASKS, weekStart: zonedWeekStart(at, zoneOf(config)),
      weeklyCap: Math.max(0, Number(config.geoWeeklyAskCap ?? 1_500) || 0),
    });
    if (!job) break;
    await store.startRound(job.roundId, at, zonedDay(at, zoneOf(config)));
    const [question] = await store.questions(job.geoProjectId, { ids: [job.questionId] });
    const project = await store.project(job.geoProjectId);
    if (!question || !project) {
      await store.finishJob(job.id, { now: at, status: "skipped", errorCode: "question_missing" });
      continue;
    }
    const product = project.product ?? {};
    // The names an answer is counted by (`countedNames`): a single-source
    // product's generic too, the same rule the parser applies.
    const keywords = [product.brandName, ...(Array.isArray(product.aliases) ? product.aliases : []),
      ...(product.singleSource === true ? [product.genericName, ...(Array.isArray(product.genericAliases) ? product.genericAliases : [])] : [])]
      .map((value) => String(value ?? "").trim()).filter(Boolean).slice(0, 5);
    let acceptedRequestId = null;
    if (job.roundKind === "confirm" && !(await store.markConfirmationDispatch(job))) continue;
    try {
      const { requestId } = await inclusion.submit({ engine: job.engine, keywords, question: question.text, thirdId: job.id });
      acceptedRequestId = requestId;
      await store.holdJob(job.id, requestId, { now: at, leaseUntil: new Date(at.getTime() + INCLUSION_HOLD_MS), runAfter: new Date(at.getTime() + INCLUSION_POLL_MS) });
      counts.inclusion.submitted += 1;
    } catch (error) {
      const code = String(/** @type {any} */ (error)?.code ?? "inclusion_failed");
      if (job.roundKind === "confirm" && (acceptedRequestId || !UNDELIVERED_CODES.has(code))) {
        if (acceptedRequestId) {
          const saved = (await store.query(`SELECT external_ref FROM evimed_geo.probe_jobs WHERE id=$1`, [job.id])).rows[0]?.external_ref;
          if (saved === acceptedRequestId) { counts.inclusion.submitted += 1; continue; }
        }
        await store.finishJob(job.id, { now: at, status: "failed", errorCode: "delivery_unknown_no_automatic_retry" });
      } else if (job.samplingMode !== "one_shot" && job.attempts < GEO_JOB_MAX_ATTEMPTS) {
        await store.requeueJob(job.id, { now: at, runAfter: new Date(at.getTime() + RETRY_DELAY_MS * job.attempts), errorCode: code });
      } else {
        await store.finishJob(job.id, { now: at, status: "failed", errorCode: job.samplingMode === "one_shot" && !UNDELIVERED_CODES.has(code) ? "delivery_unknown_no_automatic_retry" : code });
      }
      counts.inclusion.failed += 1;
      break;
    }
  }
}

// ───────────────────────── closing rounds ─────────────────────────

/**
 * Close every open round with nothing left to ask. A round whose only
 * remaining jobs are on paused engines, or on engines this deployment can no
 * longer reach, skips those and closes: those engines are absent from it.
 * @param {GeoMeasureDeps} deps @param {GeoMeasureState} state @param {string[]} inclusionEngines @param {GeoProbeCounts} counts
 */
async function closeRounds(deps, state, inclusionEngines, counts) {
  const { store } = deps;
  const now = (deps.now ?? (() => new Date()))();
  // An unconfigured probe is a wait, not an absence: its engines keep a channel.
  const channels = [...GEO_PROBE_ENGINES, ...inclusionEngines];
  // Only an engine confirmed down (a failed re-check since its pause, or a
  // long pause) lets a round close without it; a fresh pause holds the round.
  const paused = state.breaker.skippable(now.getTime());
  const open = await store.openRoundProgress({ paused, channels });
  if (counts.probe === "unconfigured" && open.some((round) => round.open > round.unchanneled)) {
    await alert(deps, state, { kind: "geo_probe_unconfigured", message: "GEO rounds are waiting for the probe host, which this deployment has not configured.",
      idempotencyKey: `geo:probe_unconfigured:${zonedDay(now, zoneOf(deps.config))}` });
  }
  for (const round of open) {
    if (round.open > 0 && (round.leased > 0 || round.open !== round.paused + round.unchanneled)) continue;
    const finished = await store.finishRound(round.id, {
      now,
      skip: [
        { engines: paused, code: "engine_paused" },
        { engines: GEO_MEASURE_ENGINES.filter((engine) => !channels.includes(engine)), code: "engine_unavailable" },
      ],
    });
    if (!finished) continue;
    counts.roundsFinished += 1;
    try {
      await deps.onRoundFinished?.({ id: round.id, status: finished.status });
    } catch { /* the round is closed either way; the hook's owner logs its own failure */ }
  }
}
