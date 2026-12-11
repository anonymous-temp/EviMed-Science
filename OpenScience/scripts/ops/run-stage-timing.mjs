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
 * the union of its calls' intervals, so parallel calls are not counted twice), the wall time, the time to the first
 * assistant text, and the dominant term: model, engine, or other (wall time covered by neither — tool execution, waiting,
 * the platform's own steps). Per capability it prints the medians and the term that dominates most runs.
 *
 * Not recorded, so not printed: an engine's own stage timestamps (its job state keeps the current `progress.stage` and
 * `createdAt` / `updatedAt` / `finishedAt`, not a transition log), and when the first file was handed over.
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
 * @typedef {{ id: string, capability: string, startedAt: string, finishedAt: string | null, status: string, firstTextAt: string | null }} LedgerRun
 * @typedef {{ run_id: string, purpose: string, created_at: string | Date, settled_at: string | Date | null, cache_hit_tokens?: number | string | null, cache_miss_tokens?: number | string | null, output_tokens?: number | string | null }} ModelCall
 */

/**
 * The runs a ledger's events describe: first `started` per id, earliest `finished`, first recorded first-text time.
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

/** @param {number[]} values */
function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const minutes = (/** @type {number | null} */ ms) => (ms == null ? null : Math.round(ms / 600) / 100);
const ms = (/** @type {string | Date | null | undefined} */ value) => (value == null ? NaN : (value instanceof Date ? value.getTime() : Date.parse(String(value))));

/**
 * Per-run stage timing and per-capability medians.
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
  const perRun = runs.filter((run) => run.finishedAt).map((run) => {
    const own = byRun.get(run.id) ?? [];
    const interval = (/** @type {ModelCall} */ call) => /** @type {[number, number]} */ ([ms(call.created_at), ms(call.settled_at)]);
    const kernel = own.filter((call) => call.purpose === "kernel");
    const engine = own.filter((call) => call.purpose === "engine");
    const wallMs = Date.parse(/** @type {string} */ (run.finishedAt)) - Date.parse(run.startedAt);
    const modelMs = unionMs(kernel.map(interval));
    const engineMs = unionMs(engine.map(interval));
    const otherMs = Math.max(0, wallMs - unionMs([...kernel, ...engine].map(interval)));
    const terms = /** @type {const} */ ([["model", modelMs], ["engine", engineMs], ["other", otherMs]]);
    const dominant = terms.reduce((best, term) => (term[1] > best[1] ? term : best))[0];
    const tokens = (/** @type {keyof ModelCall} */ key) => own.reduce((sum, call) => sum + (Number(call[key]) || 0), 0);
    return {
      runId: run.id,
      capability: run.capability,
      status: run.status,
      turns: kernel.length,
      engineCalls: engine.length,
      modelMinutes: minutes(modelMs),
      engineMinutes: minutes(engineMs),
      otherMinutes: minutes(otherMs),
      wallMinutes: minutes(wallMs),
      firstTextMinutes: run.firstTextAt ? minutes(Date.parse(run.firstTextAt) - Date.parse(run.startedAt)) : null,
      inputTokens: tokens("cache_hit_tokens") + tokens("cache_miss_tokens"),
      outputTokens: tokens("output_tokens"),
      dominant,
      calls: own.length,
    };
  });
  /** @type {Map<string, typeof perRun>} */
  const groups = new Map();
  for (const row of perRun) groups.set(row.capability, [...(groups.get(row.capability) ?? []), row]);
  const perCapability = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, "en")).map(([capability, rows]) => {
    /** @type {Record<string, number>} */
    const votes = {};
    for (const row of rows) votes[row.dominant] = (votes[row.dominant] ?? 0) + 1;
    const pick = (/** @type {(row: any) => number | null} */ field) => median(rows.map(field).filter((value) => value != null));
    return {
      capability,
      runs: rows.length,
      turns: pick((row) => row.turns),
      modelMinutes: pick((row) => row.modelMinutes),
      engineMinutes: pick((row) => row.engineMinutes),
      wallMinutes: pick((row) => row.wallMinutes),
      firstTextMinutes: pick((row) => row.firstTextMinutes),
      dominant: Object.entries(votes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"))[0][0],
      runsWithoutModelCalls: rows.filter((row) => row.calls === 0).length,
    };
  });
  return { perRun, perCapability };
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
  process.stdout.write(table(report.perCapability, ["capability", "runs", "turns", "modelMinutes", "engineMinutes", "wallMinutes", "firstTextMinutes", "dominant", "runsWithoutModelCalls"]));
  process.stdout.write("\n");
  process.stdout.write(table(report.perRun, ["runId", "capability", "status", "turns", "engineCalls", "modelMinutes", "engineMinutes", "otherMinutes", "wallMinutes", "firstTextMinutes", "dominant"]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`run_stage_timing_failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
