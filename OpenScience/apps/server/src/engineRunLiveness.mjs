// Whether an engine job's conversation still has work that can read its result (repair list 2026-12-16 #11).
//
// A specialist job is started by a run, and the skills wait for it inside that run. When the run ends without waiting
// (a turn that stopped, a runtime that was reclaimed, an account that was deleted) the job used to go on for up to its
// three-hour wall clock: it held the engine's slot, so every later run of that engine waited `queued` through its whole
// budget, and it kept spending model calls nobody would read (a meta-analysis job: 836 requests, CNY 15.35, no text).
// Every engine's model calls go through the gateway under a credential that names the run that started the job, so the
// gateway asks this before each one and refuses a job whose conversation is over. The engines fail fast on an
// authentication refusal, which ends the job and frees the slot without any change inside them.
//
// Live: the run is unknown to the ledger (an attributed or older run, never refused), any run of the same conversation is
// not terminal (a continuation of an interrupted run polls the same job under a new run id), or the conversation's last
// run ended less than `graceMs` ago. Ended: the account or project is gone, the conversation was removed, or every run
// of it ended longer ago than that. A store that cannot answer stops nothing.
import { runUsageKeys } from "./runUsage.mjs";

export const ENGINE_RUN_GRACE_MS = 10 * 60_000;
const LIVE_RECHECK_MS = 60_000;
const CACHE_LIMIT = 5_000;
const TERMINAL = new Set(["succeeded", "failed", "canceled"]);

/**
 * @param {{ store: { userById(id: string): Promise<any>, requireProject(user: any, projectId: string): Promise<any> },
 *   agentRuns: { list(project: any): Promise<any[]> }, now?: () => number, graceMs?: number }} deps
 * @returns {(caller: { userId: string, projectId: string, runId?: string | null }) => Promise<boolean>}
 */
export function createEngineRunLiveness({ store, agentRuns, now = Date.now, graceMs = ENGINE_RUN_GRACE_MS }) {
  /** @type {Map<string, true>} a conversation that is over stays over */
  const ended = new Map();
  /** @type {Map<string, number>} when a live answer was read, so a job's many calls read the ledger once a minute */
  const live = new Map();
  /** @param {Map<string, any>} map @param {string} key @param {any} value */
  const remember = (map, key, value) => {
    map.set(key, value);
    if (map.size > CACHE_LIMIT) map.delete(map.keys().next().value);
  };

  /** @param {{ userId: string, projectId: string, runId: string }} caller @returns {Promise<boolean>} */
  async function read({ userId, projectId, runId }) {
    const user = await store.userById(userId);
    if (!user) return false;
    let project;
    try {
      project = await store.requireProject(user, projectId);
    } catch (error) {
      if (error?.status === 404) return false;
      throw error;
    }
    const runs = await agentRuns.list(project);
    const run = runs.find((item) => runUsageKeys(item).includes(runId));
    if (!run) return true;
    const conversation = typeof run.sessionId === "string" && run.sessionId
      ? runs.filter((item) => item.sessionId === run.sessionId)
      : [run];
    const kept = conversation.filter((item) => item.deleted !== true);
    if (!kept.length) return false;
    if (kept.some((item) => !TERMINAL.has(item.status))) return true;
    const lastEnd = Math.max(...kept.map((item) => Date.parse(item.finishedAt ?? item.updatedAt ?? "")).filter(Number.isFinite));
    return Number.isFinite(lastEnd) && now() - lastEnd < graceMs;
  }

  return async function engineRunLive({ userId, projectId, runId = null }) {
    if (typeof runId !== "string" || !runId) return true;
    const key = `${userId}\u0000${projectId}\u0000${runId}`;
    if (ended.has(key)) return false;
    const checked = live.get(key);
    if (checked !== undefined && now() - checked < LIVE_RECHECK_MS) return true;
    let verdict;
    try {
      verdict = await read({ userId, projectId, runId });
    } catch {
      return true;
    }
    if (verdict) remember(live, key, now());
    else {
      live.delete(key);
      remember(ended, key, true);
    }
    return verdict;
  };
}
