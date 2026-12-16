#!/usr/bin/env node
/**
 * Where a research tool's time goes, per run and per capability, read from records that already exist.
 *
 * The 2026-12-11 audit (note E3 §H) could say how long a run took but not why: no report joined the run ledger to the model
 * calls it paid for. Both are recorded already —
 *
 *   - the run ledger (`runs.jsonl` and its segments in a project's meta directory): each run's `started` event (start time,
 *     the capability it was bound to), its `progress` snapshots (`firstServerTextAt`, when the first assistant text reached
 *     the server) and its `finished` event (end time, status);
 *   - the usage ledger (`evimed_usage.model_requests`): one row per model call with `run_id`, `purpose` (`kernel` for the
 *     conversation's own steps, `engine` for a specialist engine's calls), `created_at`, `settled_at` and its tokens.
 *
 * Per run it prints the model turns (conversation calls), the conversation's model time and the engine's model time (each
 * the union of its calls' intervals clipped to the run's own window, so parallel calls are not counted twice and a call that
 * settled after the run is not charged to it), the wall time, the time to the first useful file (`firstUsefulFileAt` on the
 * finished event: a non-empty deliverable a reader holds), the time to the first assistant text (which is not a useful result
 * and is kept apart), what the engine record said (`research.execution`), and the dominant term: model, engine, or other (wall
 * time covered by neither — tool execution, waiting, the platform's own steps). A run with no settled call inside its window is
 * `unobserved`: its terms are null and it votes for nothing, because missing telemetry cannot identify a bottleneck. Tokens are
 * the cost of every call of the run, wherever it fell (`costSpanMinutes` is that separate cost timeline).
 *
 * Per capability, and for the whole sample, it prints P50 / P95 / P99 by the nearest-rank method with each measure's own `n`;
 * an empty sample is null, never 0.
 *
 * Not recorded, so not printed: an engine's own stage timestamps (its job state keeps the current `progress.stage` and
 * `createdAt` / `updatedAt` / `finishedAt`, not a transition log).
 *
 * Read-only: it never migrates or writes the database.
 *
 * Usage:
 *   node scripts/ops/run-stage-timing.mjs --ledger <project meta dir> [--ledger <dir> …] [--usage <rows.jsonl>] [--json]
 *     --ledger  a directory holding a project's runs.jsonl (repeatable)
 *     --usage   model-call rows as JSON lines (run_id, purpose, created_at, settled_at, cache_hit_tokens, cache_miss_tokens,
 *               output_tokens); without it the rows are read from the database named by OPEN_SCIENCE_DATABASE_URL or its file
 *     --json    the per-run and per-capability rows as JSON
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** A run ledger file: the active file, its numbered segments, and rotated archives. */
const LEDGER_FILE = /^runs(?:\.\d{6})?\.jsonl(?:\.[1-9]\d*)?$/;

/**
 * @typedef {{ id: string, capability: string, startedAt: string, finishedAt: string | null, status: string, firstTextAt: string | null,
 *   firstUsefulFileAt?: string | null, execution?: string | null, completion?: string | null }} LedgerRun
 * @typedef {{ run_id: string, purpose: string, created_at: string | Date, settled_at: string | Date | null, cache_hit_tokens?: number | string | null, cache_miss_tokens?: number | string | null, output_tokens?: number | string | null }} ModelCall
 */

/**
 * The runs a ledger's events describe: first `started` per id, earliest `finished` (with what it recorded of the research outcome
 * and the first useful file), first recorded first-text time.
 * @param {Iterable<Record<string, any>>} events
 * @returns {LedgerRun[]}
 */
export function runsFromLedgerEvents(events) {
  /** @type {Map<string, LedgerRun>} */
  const runs = new Map();
  for (const event of events) {
    const id = typeof event?.id === "string" ? event.id : null;
    if (!id) continue;
    if (event.event === "started" && !runs.has(id) && validTime(event.startedAt)) {
      runs.set(id, {
        id,
        capability: String(event.effectiveAgentId ?? event.agentId ?? "") || "conversation",
        startedAt: event.startedAt,
        finishedAt: null,
        status: "running",
        firstTextAt: null,
        firstUsefulFileAt: null,
        execution: null,
        completion: null,
      });
      continue;
    }
    const run = runs.get(id);
    if (!run) continue;
    if (event.event === "progress") {
      const first = event.snapshot?.firstServerTextAt;
      if (validTime(first) && (!run.firstTextAt || Date.parse(first) < Date.parse(run.firstTextAt))) run.firstTextAt = first;
    } else if (event.event === "finished" && validTime(event.finishedAt)) {
      if (!run.finishedAt || Date.parse(event.finishedAt) < Date.parse(run.finishedAt)) {
        run.finishedAt = event.finishedAt;
        run.status = String(event.status ?? "finished");
        run.firstUsefulFileAt = validTime(event.firstUsefulFileAt) ? event.firstUsefulFileAt : null;
        run.execution = typeof event.research?.execution === "string" ? event.research.execution : null;
        run.completion = typeof event.research?.completion === "string" ? event.research.completion : null;
      }
    }
  }
  return [...runs.values()];
}

/** @param {unknown} value @returns {value is string} */
function validTime(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/**
 * Milliseconds covered by the union of intervals (overlapping calls count once).
 * @param {Array<[number, number]>} intervals
 */
export function unionMs(intervals) {
  const sorted = intervals.filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let open = -Infinity;
  let close = -Infinity;
  for (const [start, end] of sorted) {
    if (start > close) {
      if (close > open) total += close - open;
      open = start;
      close = end;
    } else if (end > close) close = end;
  }
  if (close > open) total += close - open;
  return total;
}

/**
 * An interval cut to a window: the part of a call that falls inside its run. A call that settled after its run ended, or began
 * before it started, is attributed only for the time the run was open; a call wholly outside it is attributed nothing.
 * @param {[number, number]} interval @param {number} from @param {number} to
 * @returns {[number, number] | null}
 */
export function clipInterval([start, end], from, to) {
  if (![start, end, from, to].every(Number.isFinite) || end <= start || to <= from) return null;
  const clipped = /** @type {[number, number]} */ ([Math.max(start, from), Math.min(end, to)]);
  return clipped[1] > clipped[0] ? clipped : null;
}

/** @param {number[]} values */
function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * A percentile by the nearest-rank method: the smallest observed value with at least `p` of the sample at or below it. Always an
 * observed value; null for an empty sample, never 0. With fewer than 20 values P95 is the maximum, and with fewer than 100 so is
 * P99 — which is why every percentile row carries its `n`.
 * @param {readonly (number | null | undefined)[]} values @param {number} p in (0, 1]
 * @returns {number | null}
 */
export function percentile(values, p) {
  if (!(p > 0 && p <= 1)) throw new RangeError("percentile must be in (0, 1]");
  const sorted = values.filter((value) => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return /** @type {number} */ (sorted[Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length))) - 1]);
}

/**
 * The sample size and P50 / P95 / P99 of one measure.
 * @param {readonly (number | null | undefined)[]} values
 * @returns {{ n: number, p50: number | null, p95: number | null, p99: number | null }}
 */
export function distribution(values) {
  const observed = values.filter((value) => typeof value === "number" && Number.isFinite(value));
  return { n: observed.length, p50: percentile(observed, 0.5), p95: percentile(observed, 0.95), p99: percentile(observed, 0.99) };
}

const minutes = (/** @type {number | null} */ ms) => (ms == null ? null : Math.round(ms / 600) / 100);
const ms = (/** @type {string | Date | null | undefined} */ value) => (value == null ? NaN : (value instanceof Date ? value.getTime() : Date.parse(String(value))));

/** An instant as minutes after the run began, or null when it is not inside the run. @param {string | null} at @param {number} from @param {number} to */
function offsetMinutes(at, from, to) {
  const instant = at ? Date.parse(at) : NaN;
  return Number.isFinite(instant) && instant >= from && instant <= to ? minutes(instant - from) : null;
}

/** The measures `perCapability` and `overall` give a distribution of. */
const DISTRIBUTED = /** @type {const} */ (["wallMinutes", "firstFileMinutes", "firstTextMinutes", "modelMinutes", "engineMinutes", "otherMinutes"]);

/**
 * Per-run stage timing, per-capability distributions and the whole sample's.
 *
 * A run is attributed only from calls it has telemetry for. A run with no settled call in its window is `unobserved`: its model,
 * engine and other time are null, never "all other", and it votes for no dominant term. Call intervals are clipped to the run's
 * own window; the tokens of every call stay on the run (cost is a separate timeline, `costSpanMinutes`).
 * @param {{ runs: LedgerRun[], calls: ModelCall[] }} input
 */
export function stageTiming({ runs, calls }) {
  /** @type {Map<string, ModelCall[]>} */
  const byRun = new Map();
  for (const call of calls) {
    if (!call?.run_id) continue;
    const list = byRun.get(call.run_id) ?? [];
    list.push(call);
    byRun.set(call.run_id, list);
  }
  /** @type {{ runId: string, reason: string }[]} */
  const excluded = [];
  const perRun = runs.filter((run) => run.finishedAt).flatMap((run) => {
    const from = Date.parse(run.startedAt);
    const to = Date.parse(/** @type {string} */ (run.finishedAt));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
      excluded.push({ runId: run.id, reason: "finished_before_started" });
      return [];
    }
    const own = byRun.get(run.id) ?? [];
    const interval = (/** @type {ModelCall} */ call) => /** @type {[number, number]} */ ([ms(call.created_at), ms(call.settled_at)]);
    const settled = own.filter((call) => { const [start, end] = interval(call); return Number.isFinite(start) && Number.isFinite(end) && end > start; });
    const inside = (/** @type {ModelCall[]} */ list) => /** @type {Array<[number, number]>} */ (list.map((call) => clipInterval(interval(call), from, to)).filter(Boolean));
    const kernel = own.filter((call) => call.purpose === "kernel");
    const engine = own.filter((call) => call.purpose === "engine");
    const wallMs = to - from;
    const attributed = inside(settled);
    const observed = attributed.length > 0;
    const modelMs = observed ? unionMs(inside(kernel)) : null;
    const engineMs = observed ? unionMs(inside(engine)) : null;
    const otherMs = observed ? Math.max(0, wallMs - unionMs(attributed)) : null;
    /** @type {string} */
    let dominant = "unobserved";
    if (observed) {
      const terms = /** @type {const} */ ([["model", /** @type {number} */ (modelMs)], ["engine", /** @type {number} */ (engineMs)], ["other", /** @type {number} */ (otherMs)]]);
      dominant = terms.reduce((best, term) => (term[1] > best[1] ? term : best))[0];
    }
    const tokens = (/** @type {keyof ModelCall} */ key) => own.reduce((sum, call) => sum + (Number(call[key]) || 0), 0);
    return [{
      runId: run.id,
      capability: run.capability,
      status: run.status,
      execution: run.execution ?? null,
      completion: run.completion ?? null,
      turns: kernel.length,
      engineCalls: engine.length,
      modelMinutes: minutes(modelMs),
      engineMinutes: minutes(engineMs),
      otherMinutes: minutes(otherMs),
      wallMinutes: minutes(wallMs),
      firstTextMinutes: offsetMinutes(run.firstTextAt, from, to),
      firstFileMinutes: offsetMinutes(run.firstUsefulFileAt ?? null, from, to),
      inputTokens: tokens("cache_hit_tokens") + tokens("cache_miss_tokens"),
      outputTokens: tokens("output_tokens"),
      costSpanMinutes: minutes(unionMs(settled.map(interval))),
      dominant,
      calls: own.length,
      unsettledCalls: own.length - settled.length,
      callsOutsideRun: settled.length - attributed.length,
    }];
  });
  /** @param {typeof perRun} rows */
  const summarize = (rows) => {
    /** @type {Record<string, number>} */
    const votes = {};
    for (const row of rows) if (row.dominant !== "unobserved") votes[row.dominant] = (votes[row.dominant] ?? 0) + 1;
    const pick = (/** @type {(row: any) => number | null} */ field) => median(rows.map(field).filter((value) => value != null));
    const leading = Object.entries(votes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"))[0];
    return {
      runs: rows.length,
      turns: pick((row) => row.turns),
      modelMinutes: pick((row) => row.modelMinutes),
      engineMinutes: pick((row) => row.engineMinutes),
      wallMinutes: pick((row) => row.wallMinutes),
      firstTextMinutes: pick((row) => row.firstTextMinutes),
      firstFileMinutes: pick((row) => row.firstFileMinutes),
      dominant: leading ? leading[0] : "unobserved",
      runsWithoutModelCalls: rows.filter((row) => row.calls === 0).length,
      runsUnobserved: rows.filter((row) => row.dominant === "unobserved").length,
      runsWithoutUsefulFile: rows.filter((row) => row.firstFileMinutes == null).length,
      analysisNotRun: rows.filter((row) => row.execution === "not_run" || row.execution === "incomplete").length,
      distributions: Object.fromEntries(DISTRIBUTED.map((key) => [key, distribution(rows.map((row) => row[key]))])),
    };
  };
  /** @type {Map<string, typeof perRun>} */
  const groups = new Map();
  for (const row of perRun) groups.set(row.capability, [...(groups.get(row.capability) ?? []), row]);
  const perCapability = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, "en")).map(([capability, rows]) => ({ capability, ...summarize(rows) }));
  return { perRun, perCapability, overall: summarize(perRun), excluded };
}

/** @param {string} dir @returns {LedgerRun[]} */
export function readLedgerDirectory(dir) {
  const names = fs.readdirSync(dir).filter((name) => LEDGER_FILE.test(name)).sort();
  if (!names.length) throw new Error(`no run ledger file in ${dir}`);
  /** @type {Record<string, any>[]} */
  const events = [];
  for (const name of names) {
    for (const line of fs.readFileSync(path.join(dir, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch { /* a torn last line of a live ledger is skipped, not fatal */ }
    }
  }
  return runsFromLedgerEvents(events);
}

/** @param {any[]} rows @param {string[]} columns */
function table(rows, columns) {
  const lines = [columns, ...rows.map((row) => columns.map((column) => (row[column] == null ? "—" : String(row[column]))))];
  const widths = columns.map((_, index) => Math.max(...lines.map((line) => line[index].length)));
  return `${lines.map((line) => line.map((cell, index) => cell.padEnd(widths[index])).join("  ").trimEnd()).join("\n")}\n`;
}

/** @param {string[]} argv */
function parseArguments(argv) {
  /** @type {{ ledgers: string[], usage: string | null, json: boolean }} */
  const options = { ledgers: [], usage: null, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--ledger") options.ledgers.push(String(argv[++index] ?? ""));
    else if (argument === "--usage") options.usage = String(argv[++index] ?? "");
    else if (argument === "--json") options.json = true;
    else throw new Error(`unknown argument ${argument}`);
  }
  if (!options.ledgers.length || options.ledgers.some((dir) => !dir)) throw new Error("name at least one --ledger <project meta dir>");
  return options;
}

function databaseUrl() {
  const direct = process.env.OPEN_SCIENCE_DATABASE_URL;
  const file = process.env.OPEN_SCIENCE_DATABASE_URL_FILE
    ?? process.env.OPEN_SCIENCE_DATABASE_URL_HOST_FILE
    ?? path.join(repoRoot, "deploy/web/secrets/database-url.txt");
  if (direct) return direct;
  const stat = fs.statSync(file);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error("Database URL file must be an owner-only regular file.");
  return fs.readFileSync(file, "utf8").trim();
}

/** @param {string[]} runIds @returns {Promise<ModelCall[]>} */
async function callsFromDatabase(runIds) {
  if (!runIds.length) return [];
  const { ControlPlaneDatabase } = await import("../../apps/server/src/controlPlaneDatabase.mjs");
  const database = new ControlPlaneDatabase({ databaseUrl: databaseUrl(), databasePoolMax: 1, databaseConnectionTimeoutMs: 5_000 });
  try {
    const result = await database.query(
      `SELECT run_id, purpose, created_at, settled_at, cache_hit_tokens, cache_miss_tokens, output_tokens
         FROM evimed_usage.model_requests WHERE run_id = ANY($1::text[])`,
      [runIds],
    );
    return result.rows;
  } finally {
    await database.close();
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const runs = options.ledgers.flatMap(readLedgerDirectory);
  const calls = options.usage
    ? fs.readFileSync(options.usage, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line))
    : await callsFromDatabase(runs.filter((run) => run.finishedAt).map((run) => run.id));
  const report = stageTiming({ runs, calls });
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const percentiles = (/** @type {any} */ row) => Object.fromEntries(["wallMinutes", "firstFileMinutes"].flatMap((key) => {
    const { n, p50, p95, p99 } = row.distributions[key];
    const short = key === "wallMinutes" ? "wall" : "firstFile";
    return [[`${short}N`, n], [`${short}P50`, p50], [`${short}P95`, p95], [`${short}P99`, p99]];
  }));
  const rows = [...report.perCapability, { capability: "(all)", ...report.overall }].map((row) => ({ ...row, ...percentiles(row) }));
  process.stdout.write(table(rows, ["capability", "runs", "turns", "modelMinutes", "engineMinutes", "wallN", "wallP50", "wallP95", "wallP99",
    "firstFileN", "firstFileP50", "firstFileP95", "firstFileP99", "firstTextMinutes", "dominant", "runsUnobserved", "analysisNotRun"]));
  process.stdout.write("\n");
  process.stdout.write(table(report.perRun, ["runId", "capability", "status", "execution", "completion", "turns", "engineCalls", "modelMinutes", "engineMinutes",
    "otherMinutes", "wallMinutes", "firstFileMinutes", "firstTextMinutes", "dominant", "callsOutsideRun", "unsettledCalls"]));
  if (report.excluded.length) process.stdout.write(`\nexcluded: ${report.excluded.map((row) => `${row.runId} (${row.reason})`).join(", ")}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`run_stage_timing_failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
