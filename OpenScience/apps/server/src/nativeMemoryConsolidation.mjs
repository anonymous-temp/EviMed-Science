import { MEMORY_EXTRACTION_V2_REVIEW_TEXT } from '@evimed/domain';
import { withNativeMemoryWrite } from './nativeMemoryWriteFence.mjs';
import { createHash } from "node:crypto";
import { recordNativeConsolidatedFiles, recordNativeConsolidation } from "./nativeMemoryMetrics.mjs";
import { nativeMemoryFile } from "./openVikingSessions.mjs";
import { NativeMemoryVerification } from './nativeMemoryVerification.mjs';
import { parseNativeMemoryConsolidationMode } from './config.mjs';
import { HttpError } from './security.mjs';

/**
 * 重读旧记忆 on the native engine: OpenViking's own memory consolidation, run for an account now and then (2026-10-23, rectification
 * T1.10 / I6).
 *
 * The legacy engine had a reader that went back over an account's old memories under the current rules (`MemoryReview`); the native one
 * had nothing: files written by extractions that ran under earlier wording of the templates, duplicates from different batches, one
 * entity under two names, stayed as they were. The engine does this itself — `ov compile --skill memory` over the account's memories
 * root deduplicates, merges, splits and compacts in place under each type's own schema, conservatively (only clearly the same object),
 * with every distinct fact kept and nothing invented (v0.5.0, `docs/en/context-compilation/06-memory-consolidation.md`). It runs inside
 * the engine, and its model calls reach the model through the platform's gateway as `memory-extraction`, on the OpenViking module's daily
 * budget. So this is the narrowest adapter: when to ask, and what to do with the answer.
 *
 *  - **When.** At most once an interval (a week) per account, only after the account's files changed since the last consolidation left
 *    them (a fingerprint of the files' names, times and sizes, taken when the last one was read in), and only when there are enough files
 *    to have duplicates. The files are looked at no more often than hourly. Held back, and counted, while the account's learning is
 *    paused, an extraction is still working, or the last commit is under ten minutes old: a consolidation and an extraction must not
 *    rewrite the same file at once. One account is asked for by one worker at a time (a lease on the account's row, which runs out by
 *    itself).
 *  - **What comes back.** The task answers with the URIs it added, updated and deleted and no content. Each is read as it is now and
 *    entered as a revision by the engine with the text before (what the overlay held) and after — which is what the memory page's
 *    undo restores from, so no consolidation is a change the person cannot take back in one step — and held to the same checks after
 *    the fact as any other write of the engine (`NativeMemoryWorker.ingestConsolidation`). A task the engine reports with errors and
 *    no change is a failure; one with errors and some change keeps the change and counts as completed (the errors are in the log).
 *  - **One memory type at a time** (v0.5.3). The engine refuses a consolidation of the memories root itself
 *    (`MEMORY_CONSOLIDATION_FAILED: memory write target must be inside a memory type directory`, measured 2026-11-05: an upstream defect
 *    at the tag, where the runner accepts the root and its own write check refuses it), and completes one of a type directory. A pass
 *    therefore walks the directories that hold files, one task at a time: a task that ends starts the next directory (sorted, those with at
 *    least two files), and the last one closes the pass. The interval, the fingerprint and the lease count per account. A directory that
 *    fails is reported and counted and the others still run. `profile.md` (one file at the root) and `observations/` are never asked for:
 *    the first has nothing to merge, and the second is the notes `nativeMemoryObservations.mjs` counts one conversation to a line, which a
 *    merge would turn into one; neither is a file `nativeMemoryFile` answers for. A root consolidation can return when upstream fixes it.
 *  - **Never blocking.** A task runs for minutes; the pass that submits it returns, and the passes after it ask the task how it is
 *    doing. One that outlives `TASK_TIMEOUT_MS` is cancelled and counted as failed; one the engine no longer holds is lost.
 *
 * On by default; `OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_ENABLED=false` disables it. The default mode is the original merge path.
 *
 * Build to delete: when the engine runs this on its own schedule (it has a Compile auto-update on `main`), the timer goes and the
 * ingestion of its result stays.
 *
 * @module nativeMemoryConsolidation
 */

/** The fewest memory files an account holds before consolidating them is worth a model call. */
export const MIN_FILES = 4;
/** How long the account's files are left unlooked-at after a look that found nothing to do. */
const CHECK_EVERY_MS = 60 * 60_000;
/** How long after its last commit an account is left alone: an extraction may still be writing. */
const QUIET_AFTER_COMMIT_MS = 10 * 60_000;
/** How long a task may run before it is cancelled. */
export const TASK_TIMEOUT_MS = 2 * 60 * 60_000;
/** The lease on an account while a pass looks at it and submits. */
const LEASE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** @param {string|Date|null|undefined} timestamp @param {number} duration @param {Date} now */
function remainingMs(timestamp, duration, now) {
  const at = timestamp instanceof Date ? timestamp.getTime() : timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(at) ? Math.max(0, at + duration - now.getTime()) : 0;
}

/**
 * The memory directories of an account that hold at least two files, sorted: the first path segment of each file the platform reads
 * (`nativeMemoryFile` leaves out `evimed/`, `observations/` and the scaffolding; `profile.md` has no directory).
 * @param {readonly { uri: string }[]} files @param {string} root
 */
export function consolidationDirectories(files, root) {
  return consolidationFileCounts(files, root).filter(({ types }) => types.some(type => type.files >= 2)).map(({ directory }) => directory);
}

/** @param {readonly { uri: string }[]} files @param {string} root */
function consolidationFileCounts(files, root) {
  /** @type {Map<string, Map<string, number>>} */
  const directories = new Map();
  for (const file of files) {
    const memory = nativeMemoryFile(file.uri, root);
    if (!memory?.relPath.includes("/")) continue;
    const directory = memory.relPath.split("/")[0];
    const types = directories.get(directory) ?? new Map();
    types.set(memory.type, (types.get(memory.type) ?? 0) + 1);
    directories.set(directory, types);
  }
  return [...directories].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([directory, counts]) => ({
    directory, types: [...counts].map(([type, count]) => ({ type, files: count })).sort((a, b) => a.type.localeCompare(b.type)),
  }));
}

/** The soft hint the engine is given: what to keep, and what never to do. */
export const CONSOLIDATION_INSTRUCTION = [
  "Consolidate this person's existing memories without losing any fact: merge entries that are clearly the same thing, keep distinct things separate,",
  "and tighten repetitive wording. Do not add anything that is not already in the memories.",
].join(" ");

const digest = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");

/**
 * The shape of an account's memory files: their addresses, modification times and sizes, hashed. The next consolidation waits until this
 * is not what the last one left.
 * @param {readonly { uri: string, modTime: string | null, size: number }[]} nodes
 */
export function filesFingerprint(nodes) {
  return digest(nodes.map((node) => `${node.uri}\n${node.modTime ?? ""}\n${node.size}`).sort().join("\n"));
}

export class NativeMemoryConsolidation {
  /**
   * @param {{
   *   config: any,
   *   memorySettings: { settings: (userId: string) => Promise<any> },
   *   sessions: import("./openVikingSessions.mjs").OpenVikingSessions,
   *   resources: import("./openVikingResources.mjs").OpenVikingResources,
   *   overlay: import("./nativeMemoryOverlay.mjs").NativeMemoryOverlay,
   *   ingest: (userId: string, task: { taskId: string, adds: readonly string[], updates: readonly string[], deletes: readonly string[], mode?: string }) => Promise<{ added: number, updated: number, deleted: number }>,
   *   verification?: NativeMemoryVerification,
   *   now?: () => Date, report?: (line: string) => void,
   * }} dependencies
   */
  constructor({ config, memorySettings, sessions, resources, overlay, ingest, verification = null, now = () => new Date(), report = () => {} }) {
    this.config = config ?? {};
    this.memorySettings = memorySettings;
    this.sessions = sessions;
    this.resources = resources;
    this.overlay = overlay;
    this.ingest = ingest;
    this.now = now;
    this.report = report;
    this.verification = verification ?? new NativeMemoryVerification({ config: this.config, sessions, overlay });
    this.modes = new Map();
    this.intervalMs = Math.max(1, Number(this.config.nativeMemoryConsolidationIntervalDays ?? 7)) * DAY_MS;
  }

  /** Whether this deployment consolidates at all: the lever, the native engine, and what it needs to reach it. */
  get applicable() {
    return this.config.nativeMemoryConsolidationEnabled === true && this.config.memoryEngineEnabled === true
      && Boolean(this.sessions?.configured && this.resources?.configured && this.overlay?.configured);
  }

  /**
   * One pass over one native account: ask for a consolidation when one is due, or look after the one in flight. Never throws.
   * @param {string} userId @param {{force?:boolean,mode?:string}} [options] @returns {Promise<string>} what became of it, one of `NATIVE_CONSOLIDATION_OUTCOMES`, or "off"
   */
  async tick(userId, { force = false, mode = this.modes.get(userId) ?? this.config.nativeMemoryConsolidationMode ?? 'merge' } = {}) {
    mode = parseNativeMemoryConsolidationMode(mode);
    // Check applicability, schedule and quiet/activity gates outside the writer fence: every worker pass
    // ticks every account, and an off, not-due or held-back account must not take a native writer lease
    // (especially an exclusive one) that turns concurrent writes or cleanups away with 409 busy.
    if (!this.applicable) return "off";
    try {
      const state = await this.overlay.consolidationState(userId);
      if (!state.task) {
        const now = this.now();
        const timing = this.#timing(state, now);
        if (!force && (timing.intervalRemainingMs || timing.recheckRemainingMs)) {
          recordNativeConsolidation("not_due");
          return "not_due";
        }
        const activity = await this.#activity(userId, now);
        if (activity.learningPaused || activity.sourceCleanupPending || activity.summaryCleanupPending
          || activity.extractionPending || (!force && activity.quietRemainingMs)) {
          recordNativeConsolidation("held_back");
          return "held_back";
        }
      }
    } catch (error) {
      this.report(`native memory consolidation: ${userId.slice(0, 8)}… ${String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? error).slice(0, 120)}`);
      recordNativeConsolidation("failed");
      return "failed";
    }
    return withNativeMemoryWrite(this.overlay.database,userId,()=>this.#tickOwned(userId, { force, mode }),
      { exclusive: this.config.memoryProfileNameDedupeEnabled === true || this.config.memoryPreferenceReconcileEnabled === true });
  }

  /** Explicit experiment entry: advances the same asynchronous engine task without interval/quiet gates.
   * Poll this method until completed/failed; force never bypasses off, pause, extraction or deletion fences.
   * @param {string} userId @param {{mode?:string,force?:boolean}} [options] */
  async consolidate(userId, { mode = this.config.nativeMemoryConsolidationMode ?? 'merge', force = true } = {}) {
    return this.tick(userId, { mode, force });
  }

  /** An explicit verification needs no engine merge or scheduler. @param {string} userId @param {{limit?:number,directories?:string[],mode?:string}} [options] */
  async verifyExisting(userId, options = {}) { return this.verification.verifyExisting(userId, options); }

  async #tickOwned(userId, { force, mode }) {
    if (!this.applicable) return "off";
    try {
      const state = await this.overlay.consolidationState(userId);
      if (state.task) {
        const outcome = await this.#settle(userId, state, mode);
        if (outcome !== 'submitted') this.modes.delete(userId);
        return outcome;
      }
      const outcome = await this.#maybeSubmit(userId, state, force);
      if (outcome === 'submitted') this.modes.set(userId, mode);
      recordNativeConsolidation(outcome);
      return outcome;
    } catch (error) {
      this.report(`native memory consolidation: ${userId.slice(0, 8)}… ${String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? error).slice(0, 120)}`);
      recordNativeConsolidation("failed");
      return "failed";
    }
  }

  /** @param {string} userId @param {Awaited<ReturnType<import("./nativeMemoryOverlay.mjs").NativeMemoryOverlay["consolidationState"]>>} state */
  async #maybeSubmit(userId, state, force = false) {
    const now = this.now();
    const timing = this.#timing(state, now);
    if (!force && (timing.intervalRemainingMs || timing.recheckRemainingMs)) return "not_due";
    const activity = await this.#activity(userId, now);
    if (activity.learningPaused || activity.sourceCleanupPending || activity.summaryCleanupPending
      || activity.extractionPending || (!force && activity.quietRemainingMs)) return "held_back";
    if (!await this.overlay.claimConsolidation(userId, LEASE_MS)) return "held_back";
    const { root, files } = await this.#memoryFiles(userId);
    if (!force && files.length < MIN_FILES) { await this.overlay.noteConsolidationChecked(userId, this.now()); return "too_few"; }
    const fingerprint = filesFingerprint(files);
    if (!force && state.fingerprint === fingerprint) { await this.overlay.noteConsolidationChecked(userId, this.now()); return "unchanged"; }
    // The same files in the same hour, the same key: asked twice (a restart between the answer and the note) is one task. The engine answers
    // a key it has seen with the task it made — a failed one too — so a retry, which waits at least the hour, is a new key.
    const hour = this.now().toISOString().slice(0, 13).replace(/\D/g, "");
    const [first] = consolidationDirectories(files, root);
    if (!first) { await this.overlay.noteConsolidationChecked(userId, this.now()); return "too_few"; }
    await this.#submitDirectory(userId, root, first, `${fingerprint.slice(0, 24)}-${hour}`);
    return "submitted";
  }

  #timing(state, now) {
    return {
      intervalRemainingMs: remainingMs(state.consolidatedAt, this.intervalMs, now),
      recheckRemainingMs: remainingMs(state.checkedAt, CHECK_EVERY_MS, now),
      leaseRemainingMs: remainingMs(state.leaseUntil, 0, now),
    };
  }

  async #activity(userId, now) {
    const settings = await this.memorySettings.settings(userId);
    const sourceCleanupPending = Boolean((await this.overlay.sourceDeletion?.ledger.recordsForOwner(userId, { pendingOnly: true }))?.length);
    const summaryCleanupPending = this.config.memoryDeferredSummaryRebuildEnabled === true
      && (await this.overlay.pendingSummaryInvalidations(userId)).length > 0;
    // A history-only retry can still be 'pending' after native ingestion. A
    // failed extraction with future backoff, on the other hand, is still unproven.
    const extractionPending = await this.overlay.hasUnprovenNativeWrites(userId);
    const [latest] = await this.overlay.commitsOf(userId, { limit: 1 });
    return { learningPaused: settings.learningPaused === true, sourceCleanupPending, summaryCleanupPending, extractionPending,
      quietRemainingMs: remainingMs(latest?.createdAt, QUIET_AFTER_COMMIT_MS, now) };
  }

  async #memoryFiles(userId) {
    const root = this.sessions.memoryRoot(userId);
    const files = (await this.sessions.tree(userId, root, { levelLimit: 8 })).filter(node => !node.isDir && nativeMemoryFile(node.uri, root));
    return { root, files };
  }

  /** Read metadata on the operator route's read-only client without entering lazy migrations.
   * @param {{query:Function}} client @param {string} userId */
  async diagnosticFacts(client, userId) {
    if (!this.sessions?.configured || !this.overlay?.configured) return null;
    const result = await client.query(`SELECT
      a.consolidated_at, a.consolidation_checked_at, a.consolidation_lease_until, a.consolidation_task, a.consolidation_fingerprint,
      s.learning_paused,
      (SELECT max(created_at) FROM evimed_memory.native_commits WHERE user_id=u.id) AS latest_commit,
      EXISTS (SELECT 1 FROM evimed_memory.native_commits WHERE user_id=u.id AND state IN ('pending','failed')
        AND native_ingested_at IS NULL AND ingested_at IS NULL) AS extraction_pending,
      ${this.config.memoryDeferredSummaryRebuildEnabled === true
        ? "EXISTS (SELECT 1 FROM evimed_memory.native_summary_invalidations WHERE user_id=u.id)" : "false"} AS summary_pending,
      ${this.overlay.sourceDeletion
        ? "EXISTS (SELECT 1 FROM evimed_source_deletion.conversations WHERE user_id=u.id AND account_created_at=u.created_at AND cleanup='pending')" : "false"} AS source_pending
      FROM evimed_control.users u LEFT JOIN evimed_memory.native_accounts a ON a.user_id=u.id
      LEFT JOIN evimed_memory.settings s ON s.user_id=u.id WHERE u.id=$1`, [userId]);
    return result.rows[0] ?? null;
  }

  /** Operator snapshot of eligibility. It never schedules, leases or reads file bodies. */
  async diagnose(userId, facts) {
    if (!this.sessions?.configured || !this.overlay?.configured) return { userId, eligible: false, blockers: ["unavailable"] };
    const now = this.now();
    if (!facts) return { userId, eligible: null, blockers: ["unavailable"] };
    const state = { consolidatedAt: facts.consolidated_at, checkedAt: facts.consolidation_checked_at,
      leaseUntil: facts.consolidation_lease_until, task: facts.consolidation_task, fingerprint: facts.consolidation_fingerprint };
    const timing = this.#timing(state, now);
    const activity = { learningPaused: facts.learning_paused === true, sourceCleanupPending: facts.source_pending === true,
      summaryCleanupPending: facts.summary_pending === true, extractionPending: facts.extraction_pending === true,
      quietRemainingMs: remainingMs(facts.latest_commit, QUIET_AFTER_COMMIT_MS, now) };
    const { root, files } = await this.#memoryFiles(userId);
    const directories = consolidationFileCounts(files, root);
    const missingFiles = Math.max(0, MIN_FILES - files.length);
    const missingSameTypeFiles = Math.max(0, 2 - Math.max(0, ...directories.flatMap(row => row.types.map(type => type.files))));
    const unchanged = state.fingerprint === filesFingerprint(files);
    const blockers = Object.entries({
      off: !this.applicable, task_in_flight: Boolean(state.task), interval: timing.intervalRemainingMs,
      hourly_check: timing.recheckRemainingMs, lease: timing.leaseRemainingMs, learning_paused: activity.learningPaused,
      source_cleanup: activity.sourceCleanupPending, summary_cleanup: activity.summaryCleanupPending,
      extraction_pending: activity.extractionPending, quiet_period: activity.quietRemainingMs,
      too_few_files: missingFiles, too_few_same_type: missingSameTypeFiles, unchanged,
    }).filter(([, blocked]) => blocked).map(([reason]) => reason);
    return { userId, eligible: blockers.length === 0, blockers, files: files.length, missingFiles, missingSameTypeFiles,
      directories, ...timing, ...activity, taskInFlight: Boolean(state.task), unchanged };
  }

  /** @param {string} userId @param {string} root @param {string} segment @param {string} salt */
  async #submitDirectory(userId, root, segment, salt) {
    const task = await this.resources.submitMemoryConsolidation(userId, {
      to: `${root}/${segment}`, instruction: this.config.memoryTemplatesDirectory === 'memory-templates-extraction-v2' ? `${CONSOLIDATION_INSTRUCTION} ${MEMORY_EXTRACTION_V2_REVIEW_TEXT}` : CONSOLIDATION_INSTRUCTION, idempotencyKey: `nm-consolidate-${digest(userId).slice(0, 24)}-${digest(segment).slice(0, 8)}-${salt}`,
    });
    await this.overlay.noteConsolidationSubmitted(userId, task.taskId, this.now());
  }

  /** @param {string} userId @param {Awaited<ReturnType<import("./nativeMemoryOverlay.mjs").NativeMemoryOverlay["consolidationState"]>>} state */
  async #settle(userId, state, mode) {
    const taskId = /** @type {string} */ (state.task);
    const task = await this.resources.memoryConsolidationTask(userId, taskId);
    if (!task) {
      // The engine keeps a task record a day: a consolidation that was not read in by then is not coming.
      await this.overlay.noteConsolidationDone(userId, { succeeded: false, at: this.now() });
      recordNativeConsolidation("lost");
      return "lost";
    }
    if (!task.terminal) {
      if (state.startedAt && this.now().getTime() - Date.parse(state.startedAt) > TASK_TIMEOUT_MS) {
        await this.resources.cancelTask(userId, taskId).catch(() => null);
        recordNativeConsolidation("failed");
        return this.#follow(userId, task.target, false);
      }
      return "submitted";
    }
    const result = task.result;
    const changed = result ? result.adds.length + result.updates.length + result.deletes.length : 0;
    if (task.status !== "completed" || !result || (result.errors.length && !changed)) {
      this.report(`native memory consolidation: ${userId.slice(0, 8)}… ${task.target?.split("/").pop() ?? "?"} ${task.status}: ${(task.error ?? result?.errors?.[0] ?? "no reason given").slice(0, 160)}`);
      recordNativeConsolidation("failed");
      return this.#follow(userId, task.target, false);
    }
    if (result.errors.length) this.report(`native memory consolidation: ${userId.slice(0, 8)}… completed with ${result.errors.length} error(s): ${result.errors[0].slice(0, 160)}`);
    const counts = await this.ingest(userId, { taskId, adds: result.adds, updates: result.updates, deletes: result.deletes,
      ...(mode === 'verify' || this.config.nativeMemoryConsolidationMode === 'verify' ? { mode } : {}) });
    if (mode === 'verify') {
      const root = this.sessions.memoryRoot(userId);
      const directory = task.target?.startsWith(`${root}/`) ? task.target.slice(root.length + 1).split('/')[0] : null;
      try { await this.verifyExisting(userId, { mode, ...(directory ? { directories: [directory] } : {}) }); }
      catch { this.report('native memory verification: unavailable; consolidation retained'); }
    }
    // Verification may have changed a file before its engine maintenance failed.
    // Keep this task on the existing retry ledger until that maintenance completes.
    if ((await this.overlay.pendingSummaryInvalidations(userId)).length) {
      throw new HttpError(503, 'memory_summary_rebuild_failed', 'Native memory directory maintenance is incomplete.');
    }
    recordNativeConsolidatedFiles(counts);
    recordNativeConsolidation("completed");
    return this.#follow(userId, task.target, true);
  }

  /**
   * A directory's task is over: ask for the next directory with files (the one after it in the sorted order), or close the pass. The
   * pass is recorded only when it closes, with the shape of what it left so that the next one waits for the files to change from it;
   * it counts as succeeded when its last task did, and a pass that ended on a failure is asked again at the next due time.
   * @param {string} userId @param {string | null} target the directory the finished task consolidated
   * @param {boolean} succeeded
   */
  async #follow(userId, target, succeeded) {
    const root = this.sessions.memoryRoot(userId);
    const files = (await this.sessions.tree(userId, root, { levelLimit: 8 })).filter((node) => !node.isDir && nativeMemoryFile(node.uri, root));
    const current = target?.startsWith(`${root}/`) ? target.slice(root.length + 1).split("/")[0] : null;
    const next = current === null ? undefined : consolidationDirectories(files, root).find((segment) => segment > current);
    if (next) {
      // The lease only keeps two workers from asking for the same directory; a key seen before answers the task already made.
      if (!await this.overlay.claimConsolidation(userId, LEASE_MS)) return "submitted";
      const hour = this.now().toISOString().slice(0, 13).replace(/\D/g, "");
      await this.#submitDirectory(userId, root, next, `${filesFingerprint(files).slice(0, 24)}-${hour}`);
      return "submitted";
    }
    await this.overlay.noteConsolidationDone(userId, { succeeded, ...(succeeded ? { fingerprint: filesFingerprint(files) } : {}), at: this.now() });
    return succeeded ? "completed" : "failed";
  }
}
