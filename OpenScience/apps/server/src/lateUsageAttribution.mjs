/**
 * Naming the run of the model calls a native conversation made before its run
 * was known.
 *
 * Hidden knowledge: a turn typed into the kernel's own window has no run until
 * the control plane adopts it, and a subagent's session is unknown until the
 * progress tracker hears of it, so the gateway booked their first calls with no
 * run — a native run's cost read below the ledger's sum for the same session
 * and window (2026-10-04). Each such call kept its kernel session
 * (`UsageLedger.reserveModel`); this fills the run on exactly those rows, for
 * the conversation's own session and every subagent's, since the run began.
 *
 * It runs when the run is adopted and again when it ends — the second catches a
 * call that was reserved while the first sweep ran. A call that belongs to no
 * run (memory extraction, any control-plane call) carries no session and stays
 * where it was, in the account's unattributed group.
 *
 * Isolated by construction: a sweep that did not land costs the run's cost
 * report some calls, never the run, its adoption or its delivery.
 *
 * @module lateUsageAttribution
 */

import { noteIsolatedFailure } from "./isolatedFailure.mjs";

/** How far before a run's recorded start a call still belongs to it: the kernel
 *  stamps the turn's start a moment after the first request leaves. */
export const LATE_ATTRIBUTION_LEAD_MS = 2_000;

/**
 * The run that was a session's active run at instant `t` (C-04, C-20): the latest-started run whose lifetime `[start, end)` holds it;
 * when none does, the earliest run that begins within the lead after it (its first calls leave a moment before its recorded start).
 * Null when neither: a call booked after a run ended and before the next began belongs to nobody.
 * @param {number} t epoch ms @param {readonly { id: string, start: number, end: number }[]} runs
 * @returns {string | null}
 */
export function activeRunAt(t, runs) {
  let owner = null;
  for (const run of runs) {
    if (run.start <= t && t < run.end && (!owner || run.start > owner.start || (run.start === owner.start && run.id > owner.id))) owner = run;
  }
  if (owner) return owner.id;
  for (const run of runs) {
    if (run.start - LATE_ATTRIBUTION_LEAD_MS <= t && t < run.start && (!owner || run.start < owner.start || (run.start === owner.start && run.id < owner.id))) owner = run;
  }
  return owner?.id ?? null;
}

/**
 * The intervals of model calls on a session that belong to one run: where it is `activeRunAt`, as half-open `[since, until)` epoch-ms
 * intervals (`until` is `Infinity` for a running run with nothing after it). Overlapping runs cut each other: a later run takes the
 * session while it lives, and an earlier run still running takes it back when the later one ends.
 * @param {{ id: string, startedAt?: string | null, finishedAt?: string | null }} run
 * @param {readonly { id: string, startedAt?: string | null, finishedAt?: string | null }[]} sessionRuns every run of the run's session
 * @returns {{ since: number, until: number }[]}
 */
export function lateAttributionIntervals(run, sessionRuns) {
  const runs = [...new Map([...sessionRuns, run].map((item) => {
    const start = Date.parse(String(item?.startedAt ?? ""));
    const finished = Date.parse(String(item?.finishedAt ?? ""));
    return /** @type {[string, { id: string, start: number, end: number }]} */ ([String(item.id), { id: String(item.id), start, end: Number.isFinite(finished) ? Math.max(start, finished) : Infinity }]);
  }).filter(([, item]) => Number.isFinite(item.start))).values()];
  if (!runs.some((item) => item.id === run.id)) return [];
  // The owner changes only at these instants; between two of them it is the owner at the first.
  const points = [...new Set(runs.flatMap((item) => [item.start - LATE_ATTRIBUTION_LEAD_MS, item.start, item.end]).filter(Number.isFinite))].sort((a, b) => a - b);
  /** @type {{ since: number, until: number }[]} */
  const intervals = [];
  for (let index = 0; index < points.length; index += 1) {
    const since = points[index];
    const until = index + 1 < points.length ? points[index + 1] : Infinity;
    if (activeRunAt(since, runs) !== run.id) continue;
    const last = intervals.at(-1);
    if (last && last.until === since) last.until = until;
    else intervals.push({ since, until });
  }
  return intervals;
}

/**
 * `dependencies` is read at call time, not copied: the run store is assigned
 * after the composition root builds this.
 * @param {{ usageLedger: { attributeSession?: (input: any) => Promise<number> } | null,
 *           agentRuns: { childSessionsOf: (project: any, run: any) => Promise<{ sessionId: string }[]>, list?: (project: any) => Promise<any[]> } }} dependencies
 * @returns {(project: any, run: any) => Promise<number>} the sweep: how many calls it named a run for
 */
export function createLateUsageAttribution(dependencies) {
  return async function attributeLateCalls(project, run) {
    const { usageLedger, agentRuns } = dependencies;
    if (!usageLedger || typeof usageLedger.attributeSession !== "function" || !run?.id || !run.sessionId) return 0;
    try {
      // The other runs of the conversation decide where this run's intervals stop (`lateAttributionIntervals`). A ledger that cannot be
      // read leaves the run's own lifetime as the interval: never wider than the run, so no other run's calls are taken.
      const sessionRuns = typeof agentRuns.list === "function"
        ? (await agentRuns.list(project).catch(() => [])).filter((item) => item?.sessionId === run.sessionId)
        : [];
      const intervals = lateAttributionIntervals(run, sessionRuns);
      if (!intervals.length) return 0;
      const children = await agentRuns.childSessionsOf(project, run).catch(() => []);
      let attributed = 0;
      for (const sessionId of new Set([run.sessionId, ...children.map((child) => child.sessionId)])) {
        for (const [index, interval] of intervals.entries()) {
          attributed += await usageLedger.attributeSession({ userId: project.userId, projectId: project.id, sessionId, runId: run.id,
            since: new Date(interval.since), ...(Number.isFinite(interval.until) ? { until: new Date(interval.until) } : {}),
            // What was booked after the run's last interval, once the run is over, is counted as nobody's.
            ended: run.status !== "running" && index === intervals.length - 1 });
        }
      }
      return attributed;
    } catch (error) {
      noteIsolatedFailure("evimed_usage_late_attribution_failures_total", error);
      return 0;
    }
  };
}
