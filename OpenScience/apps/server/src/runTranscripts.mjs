/**
 * Writing down what a run actually did, so a finished run is still readable
 * after its container is gone.
 *
 * Hidden knowledge: this is the smallest possible change and it is the one the
 * whole learning loop stands on. `onRunFinished` has always read the kernel
 * transcript while the container is still alive — it hands it to
 * the memory side's consumers — and has always thrown it away afterwards.
 * The container exits, `sessionTranscript` starts answering
 * `runtime_not_running`, and the only durable trace of the run is the ledger's
 * counters. Nothing can be distilled from a counter.
 *
 * So: same read, one more consumer, a file per run.
 *
 * Three properties are load-bearing.
 *
 * **The child sessions are part of the run.** A capability run delegates, and
 * the delegate is where the work happened; a transcript with only the parent
 * records an orchestrator saying "delegate" and then "done". `subagents` on the
 * parent transcript names them, one hop at a time, and each is fetched.
 *
 * **Incompleteness is recorded, never inferred.** A partial transcript that
 * does not say it is partial teaches a lesson drawn from evidence the loop
 * cannot see, and the resulting method looks exactly like a correct one. Every
 * gap goes into `missing[]` with a reason, `completeness` degrades to `partial`
 * or `unavailable`, and the evaluation corpus refuses anything but `complete`.
 *
 * **The file is capped and the cap is a failure, not a truncation.** A silently
 * truncated transcript is the same defect wearing a different hat.
 *
 * @module runTranscripts
 */

import { createHash } from "node:crypto";
import { runOwnsRuntimeScope } from "./runUsage.mjs";
import { collectedRunScope } from './runLearningScope.mjs';
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

import { SOCKET_TOOL_NAMES, methodSourceIdentifierShapesIn } from "@evimed/domain";
import { delegatedChildrenOf, socketToolResult } from "./dshRuntimeAdapter.mjs";
import { HttpError, openScopedFileNoFollow, readStableFileHandle, readTextFileNoFollow, safeId, withProjectStorageMutation, writeFileAtomicNoFollow } from "./security.mjs";
import { noteIsolatedFailure } from "./isolatedFailure.mjs";

/** Directory under a project's meta root that holds one file per finished run. */
export const TRANSCRIPT_DIR_NAME = "transcripts";

/** Schema version of the header line, so a reader can refuse a file it predates. */
export const TRANSCRIPT_SCHEMA_VERSION = 1;

/**
 * Ceiling for one run's transcript file.
 *
 * Chosen to sit an order of magnitude under the kernel's own 64 MiB page bound
 * rather than to match it: a transcript that large is a run that went wrong in
 * a way no distillation should learn from, and the honest record of it is
 * `partial(size_bound)` plus the counters, not eight megabytes of loop.
 */
export const TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024;

/** How long a transcript is kept before the sweep removes it. */
export const TRANSCRIPT_RETENTION_DAYS = 90;

/** Every reason a session's messages are not all here. */
export const TRANSCRIPT_MISSING_REASONS = Object.freeze([
  "page_bound", "history_unavailable", "child_unreadable", "size_bound",
  // A delegation the parent made whose child this capture never even got the
  // id of. Distinct from `child_unreadable`, which is a child we knew about and
  // failed to read: this one is the capture not knowing what it missed.
  "child_undiscovered",
]);

/** Completeness of the record, in the order it degrades. */
export const TRANSCRIPT_COMPLETENESS = Object.freeze(["complete", "partial", "unavailable"]);

/**
 * @typedef {object} TranscriptSessionRecord
 * @property {string} sessionId
 * @property {string|null} parentSessionId
 * @property {string} label
 * @property {string|null} capability
 * @property {number} lastSeq
 * @property {number} throughSeq
 * @property {number} messages
 * @property {boolean} truncated
 */

/**
 * @typedef {object} TranscriptGap
 * @property {string} sessionId
 * @property {number} fromSeq
 * @property {string} reason
 * @property {string} [detail] the reader's own words for why, when there are any
 */

/**
 * @typedef {object} TranscriptReceipt
 * @property {string} path        project-relative, so the ledger never carries an absolute path
 * @property {string} completeness
 * @property {number} bytes
 * @property {string} sha256
 * @property {number} messages
 * @property {TranscriptGap[]} missing
 */

/** @param {string} runId @returns {string} */
export function transcriptFileName(runId) {
  return `${safeId(runId, "run id")}.jsonl`;
}

/** @param {{ metaDir: string }} project @param {string} runId @returns {string} */
export function transcriptPath(project, runId) {
  return path.join(project.metaDir, TRANSCRIPT_DIR_NAME, transcriptFileName(runId));
}

/** The path as the ledger records it: relative to the project root, never absolute. */
function relativeTranscriptPath(project, runId) {
  return path.relative(project.rootDir, transcriptPath(project, runId));
}

/**
 * @typedef {object} CollectedSession
 * @property {string} sessionId
 * @property {string|null} parentSessionId
 * @property {string} label
 * @property {string|null} capability
 * @property {import("@evimed/domain").RunTranscript|null} transcript
 * @property {string|null} error
 */

/**
 * Read the run's own session and, one hop at a time, every subagent session it
 * announced.
 *
 * Depth is bounded by `maxSessions` rather than by nesting level: the pump
 * already discovers grandchildren by registering each child's own
 * `subagent/started`, and a bound on *count* is the one that protects the file
 * size this function's output is about to be written into.
 *
 * A child that cannot be read is a recorded gap, never an exception: the parent
 * transcript is worth keeping even when one delegate's session has already been
 * reaped.
 *
 * @param {{ sessionTranscript: (project: any, sessionId: string, options: any) => Promise<any> }} runtimeManager
 * @param {any} project
 * @param {{ sessionId: string }} run
 * @param {{ maxSessions?: number, children?: readonly { sessionId: string, parentSessionId?: string, label?: string, capability?: string|null }[] }} [options]
 * @returns {Promise<CollectedSession[]>}
 */
export async function collectRunTranscripts(runtimeManager, project, run, options = {}) {
  const maxSessions = options.maxSessions ?? 64;
  /** @type {CollectedSession[]} */
  const collected = [];
  // Two independent sources for the children, because the first one has never
  // worked. `transcript.subagents` is filled only from `subagent/descriptor`
  // events in the parent's log, and DSH 0.1.5-rc.2 does not put them there:
  // measured 2026-09-16, all 26 transcripts of one project reported zero
  // children while three of four sampled parents plainly called
  // `evimed_delegate`. The stored record was an orchestrator saying "delegate"
  // and then "done", with the work missing — and it still called itself
  // complete. The caller passes the ids the control plane already holds in the
  // run's own `.evimed-run/state.json` projection; the event path stays because
  // a kernel that starts emitting descriptors should not need a change here.
  const seeded = (Array.isArray(options.children) ? options.children : [])
    .map((child) => ({
      sessionId: String(child?.sessionId ?? "").trim(),
      parentSessionId: String(child?.parentSessionId ?? run.sessionId),
      label: String(child?.label ?? "subagent"),
      capability: child?.capability == null ? null : String(child.capability),
    }))
    .filter((child) => child.sessionId && child.sessionId !== run.sessionId);
  /** @type {{ sessionId: string, parentSessionId: string|null, label: string, capability: string|null }[]} */
  const queue = [{ sessionId: run.sessionId, parentSessionId: null, label: "root", capability: null }, ...seeded];
  const seen = new Set();
  while (queue.length && collected.length < maxSessions) {
    const next = /** @type {{ sessionId: string, parentSessionId: string|null, label: string, capability: string|null }} */ (queue.shift());
    if (!next.sessionId || seen.has(next.sessionId)) continue;
    seen.add(next.sessionId);
    let transcript = null;
    let error = null;
    try {
      // A subagent session is read under its parent's address, which the
      // runtime manager resolves from the kernel's own catalogue — in one place,
      // for every reader. This collector used to resolve it privately, and the
      // delivery gate's reader of the same sessions was left asking at the bare
      // id, so the gate never saw a file a child had preserved.
      //
      // `wake: false` throughout: waking a container to read a run that has
      // already finished would restart the very thing whose exit ended it.
      transcript = await runtimeManager.sessionTranscript(project, next.sessionId, { wake: false, parentSessionId: next.parentSessionId });
    } catch (err) {
      // Both, when there are both. The code alone is what was recorded before,
      // and for the failure that mattered it was `runtime_session_error` —
      // true, generic, and useless: the sentence next to it
      // ("subagent Sessions require their durable parent address") is the one
      // that names the defect.
      const code = String(err?.code ?? "");
      const message = String(err?.message ?? "");
      error = [code, message].filter(Boolean).join(": ") || "unreadable";
    }
    collected.push({ ...next, transcript, error });
    // The kernel's own `subagent/catalog` facts now fill `subagents` (see
    // `normalizeTranscript`), and a native session keeps every turn's children
    // in one parent log. A child the kernel created before this run began
    // belongs to an earlier turn's run, not to this one.
    const runStartedAt = Date.parse(String(/** @type {any} */ (run).startedAt ?? ""));
    for (const child of transcript?.subagents ?? []) {
      const createdAt = Number(/** @type {any} */ (child).createdAt);
      if (Number.isFinite(runStartedAt) && Number.isSafeInteger(createdAt) && createdAt + 1_000 < runStartedAt) continue;
      queue.push({
        sessionId: child.sessionId,
        parentSessionId: child.parentSessionId ?? next.sessionId,
        label: child.label ?? "subagent",
        capability: child.capability ?? null,
      });
    }
    // Every child this session's own delegation receipts name.
    //
    // The seed list comes from the run projection, which keeps one child per
    // deliverable — so when a deliverable is delegated a second time (a repair,
    // or a "don't redo it" continuation after the submission cap), the second
    // child replaces the first, and the first is the one that did the research.
    // On the 2026-09-16 v6 batch that lost the researching child of three of
    // twelve runs, and the gap check then correctly called the transcript
    // partial. The receipts in the conversation itself name every child the
    // kernel actually created, which is also exactly what the gap check counts.
    for (const childSessionId of delegatedChildren(transcript)) {
      queue.push({ sessionId: childSessionId, parentSessionId: next.sessionId, label: "subagent", capability: null });
    }
  }
  return collected;
}

/**
 * Transcripts read while the container was still alive, held until the runs
 * they belong to are finished.
 *
 * Hidden knowledge: `onRunFinished` says "this is the only moment the
 * conversation is still readable", and on the ordinary path it is right — the
 * terminal write has not released the container yet. Every *deliberate* stop
 * broke that assumption in the same shape: `stop()`, `closeAll()`, the
 * workload-token-refresh failure and the quota guard all remove the runtime
 * from the manager's map and close the container, and only then notify, which
 * is what finishes the runs. By the time the capture ran there was nothing to
 * read, so every run finished by a stop recorded `unavailable
 * (history_unavailable)`. Measured 2026-09-16 on the production volume: 6 of 27
 * transcripts, and three of those six were `succeeded` — delivered packages the
 * distillation corpus can never learn from.
 *
 * So the snapshot is taken one step earlier, while the container is alive, and
 * waits here. It is final by construction: the container it was read from is
 * being killed, so the run cannot produce another message.
 *
 * Read-once, and capped. A snapshot is drained by the finish it was taken for,
 * which follows within the same stop; the cap is for the case where that finish
 * never arrives (a ledger that cannot be read mid-loop), so a missed drain
 * costs one eviction rather than holding megabytes for the process's life.
 */
export class PreStopTranscripts {
  /** @param {{ maxRuns?: number }} [options] */
  constructor({ maxRuns = 8 } = {}) {
    /** @type {Map<string, CollectedSession[]>} */
    this.byRun = new Map();
    // A project runs a couple of runs at once, not eight. The cap is the
    // failure bound, not the working set.
    this.maxRuns = Math.max(1, maxRuns);
  }

  /** @param {string} runId @param {CollectedSession[]} sessions */
  put(runId, sessions) {
    if (!runId || !Array.isArray(sessions) || sessions.length === 0) return;
    this.byRun.delete(runId);
    this.byRun.set(runId, sessions);
    // Insertion-ordered, so the first key is the oldest snapshot.
    while (this.byRun.size > this.maxRuns) {
      const oldest = this.byRun.keys().next().value;
      if (oldest === undefined) break;
      this.byRun.delete(oldest);
    }
  }

  /** @param {string} runId @returns {CollectedSession[] | null} */
  take(runId) {
    const sessions = this.byRun.get(runId) ?? null;
    if (sessions) this.byRun.delete(runId);
    return sessions;
  }

  /** @param {string} runId @returns {boolean} */
  has(runId) {
    return this.byRun.has(runId);
  }

  get size() {
    return this.byRun.size;
  }
}

/**
 * The runs whose conversations must be read before a runtime is stopped.
 *
 * Every run still going, as before — and the one run a bounded runtime was
 * reserved for, finished or not, while its transcript has not been written.
 * That second one is the case the first rule missed: a bounded run (a GEO
 * step, a document being understood, a lesson) finishes, and its own finish
 * hook lets the runtime go *before* it writes the transcript down
 * (`endBoundedRuntime` in `onRunFinished`), so the stop found no running run
 * to read, the later read found no container, and the run recorded
 * `history_unavailable` — 5 of 7 successful GEO runs and every source
 * understanding run, each of which the learning loop then skipped as
 * incomplete (audit 2026-09-26, L-G6).
 * @param {readonly any[]} runs the project's ledger
 * @param {{ boundedRunId?: string | null, captured?: (runId: string) => boolean }} [options]
 * @returns {any[]}
 */
export function runsToReadBeforeStop(runs, { boundedRunId = null, captured = () => false } = {}) {
  return (runs ?? []).filter((run) => {
    if (!run?.id) return false;
    if (run.status === "running") return true;
    return runOwnsRuntimeScope(run, boundedRunId) && !run.transcript && !captured(String(run.id));
  });
}

/**
 * @param {CollectedSession} session
 * @returns {{ record: TranscriptSessionRecord, gaps: TranscriptGap[] }}
 */
function describeSession(session) {
  const transcript = session.transcript;
  if (!transcript) {
    return {
      record: {
        sessionId: session.sessionId,
        parentSessionId: session.parentSessionId,
        label: session.label,
        capability: session.capability,
        lastSeq: -1,
        throughSeq: -1,
        messages: 0,
        truncated: true,
      },
      gaps: [{
        sessionId: session.sessionId,
        fromSeq: 0,
        reason: session.parentSessionId ? "child_unreadable" : "history_unavailable",
        // Why, in the kernel's own words.
        //
        // The collector has always recorded the error and this has always
        // dropped it, so every unreadable child read as `child_unreadable` and
        // nothing more. Diagnosing the one that mattered — the kernel refusing
        // a subagent addressed at its own id — took a live probe against a
        // running container, because the stored record could not say it.
        ...(session.error ? { detail: String(session.error).slice(0, 200) } : {}),
      }],
    };
  }
  const messages = transcript.messages ?? [];
  const lastSeq = Number.isSafeInteger(transcript.lastSeq) ? transcript.lastSeq : -1;
  const throughSeq = messages.length ? Math.max(...messages.map((message) => message.seq)) : -1;
  // Whether the kernel's paging reached the start of the session, as the reader
  // reports it.
  //
  // This used to be `throughSeq < lastSeq`, and those two numbers are taken
  // over different populations: `lastSeq` is the highest sequence among ALL
  // events the reader saw, `throughSeq` the highest among the MESSAGES the
  // transcript exposes. A session almost always ends on a turn-end or a tool
  // event rather than a message, so the test was true for essentially every
  // finished run. Measured 2026-09-15 on a complete transcript of 41 messages:
  // lastSeq 107, throughSeq 104, recorded `partial(page_bound)` with a claimed
  // gap "from seq 105" that did not exist. Every run in the ledger carried it,
  // which means the distillation corpus was entirely partial and a paired
  // evaluation excluded all twelve of its cells for `transcript_partial`.
  //
  // The sequence numbers stay in the record: they are useful, and they are the
  // evidence for this paragraph. They are not a truncation test.
  const truncated = transcript.exhausted === false;
  return {
    record: {
      sessionId: session.sessionId,
      parentSessionId: session.parentSessionId,
      label: session.label,
      capability: session.capability,
      lastSeq,
      throughSeq,
      messages: messages.length,
      truncated,
    },
    gaps: truncated ? [{ sessionId: session.sessionId, fromSeq: throughSeq + 1, reason: "page_bound" }] : [],
  };
}

/**
 * Serialize the collected sessions into the on-disk form.
 *
 * Separate from writing so a test can assert the bytes without a filesystem,
 * and so the size cap is applied to the thing that is actually stored.
 * @param {{ runId: string, capturedAt: string, sessions: CollectedSession[], maxBytes?: number, ownedChildSessionIds?:string[], run?:any, childTurnOwnership?:readonly any[] }} input
 * @returns {{ text: string, header: any, messages: number }}
 */
export function serializeRunTranscript({ runId, capturedAt, sessions, maxBytes = TRANSCRIPT_MAX_BYTES, ownedChildSessionIds = undefined, run = undefined, childTurnOwnership = [] }) {
  const learning = run ? collectedRunScope(run, sessions, { ownedChildSessionIds: ownedChildSessionIds ?? [], childTurnOwnership }) : null;
  const claimedChildren = learning?.ownedChildSessionIds ?? ownedChildSessionIds;
  /** @type {TranscriptSessionRecord[]} */
  const records = [];
  /** @type {TranscriptGap[]} */
  const missing = [];
  /** @type {string[]} */
  const lines = [];
  let messages = 0;
  for (const session of sessions) {
    const described = describeSession(session);
    records.push({ ...described.record, ...(learning?.metadata.get(session.sessionId) ?? {}) });
    missing.push(...described.gaps);
    for (const message of session.transcript?.messages ?? []) {
      lines.push(JSON.stringify({ sessionId: session.sessionId, ...message }));
      messages += 1;
    }
  }
  // The claim this file makes about itself, checked against the run's own
  // account of what it did. Every accepted delegation is a child session, so a
  // capture holding fewer children than the parent delegated is missing the
  // work — and until this check existed it said `complete` anyway, because a
  // gap was only ever recorded for a session someone tried to read. A closed
  // vocabulary (one tool name from the domain) rather than a judgement about
  // the text, which is the only kind of scan allowed to reach a verdict here.
  const delegations = countAcceptedDelegations(sessions);
  const children = records.filter((record) => record.parentSessionId != null).length;
  if (delegations > children) {
    missing.push({ sessionId: runId, fromSeq: 0, reason: "child_undiscovered" });
  }
  // Applied to the serialized body, because the number that matters is the one
  // on disk. Dropping trailing sessions rather than trailing messages keeps
  // every session that is present whole; a half-read session is the state this
  // file exists to be able to describe, not to be in.
  let kept = lines.length;
  const headerFor = () => ({
    schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
    ...(claimedChildren === undefined ? {} : { runChildSessionIds: [...new Set(claimedChildren)].slice(0, 64) }),
    runId,
    capturedAt,
    completeness: completenessOf(records, missing),
    sessions: records,
    missing,
  });
  let text = `${[JSON.stringify(headerFor()), ...lines].join("\n")}\n`;
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    while (kept > 0 && Buffer.byteLength(text, "utf8") > maxBytes) {
      kept = Math.floor(kept * 0.8);
      const dropped = lines.slice(0, kept);
      missing.push({ sessionId: runId, fromSeq: kept, reason: "size_bound" });
      missing.splice(0, missing.length, ...dedupeGaps(missing));
      text = `${[JSON.stringify({ ...headerFor(), completeness: "partial" }), ...dropped].join("\n")}\n`;
    }
    messages = kept;
  }
  const header = JSON.parse(text.slice(0, text.indexOf("\n")));
  return { text, header, messages };
}

/**
 * The child session ids a transcript's own completed delegation calls named,
 * in order, without repeats: what `evimed_delegate` returned and what
 * `evimed_await` reported. The second matters since delegation stopped
 * waiting (2026-09-18): a retried child starts after the delegate call has
 * returned, so the collecting call is the only receipt that names it. A call
 * whose output does not parse or names no child proves nothing and is skipped.
 *
 * @param {any} transcript
 * @returns {string[]}
 */
function delegatedChildren(transcript) {
  /** @type {string[]} */
  const ids = [];
  for (const message of transcript?.messages ?? []) {
    for (const part of message?.parts ?? []) {
      if (part?.type !== "tool" || part?.status !== "completed") continue;
      // The kernel's rendered text (`ok` + JSON), not bare JSON: see
      // `socketToolResult`. A structured value is read in its JSON form.
      for (const child of delegatedChildrenOf(part.tool, toolOutputText(part.output))) {
        if (!ids.includes(child.childSessionId)) ids.push(child.childSessionId);
      }
    }
  }
  return ids.slice(0, 64);
}

/** @param {unknown} output */
function toolOutputText(output) {
  return typeof output === "string" ? output : JSON.stringify(output ?? null);
}

/**
 * How many children the parent's delegations started.
 *
 * A delegation the tool refused (an unknown deliverable, an unmet dependency)
 * is a completed call on the live wire whose text is `failed: <code>`, and it
 * started no child. Counting every completed call reported a run whose five
 * children were all collected as missing a sixth, and the paired evaluation
 * excluded it as partial (v8 ablation, 2026-09-16). A call that threw started
 * nothing either. Two calls answered with the same child are one child; an
 * accepted call whose child id cannot be read still counts, because it started
 * work nobody can find.
 *
 * @param {readonly CollectedSession[]} sessions
 * @returns {number}
 */
function countAcceptedDelegations(sessions) {
  const children = new Set();
  let unnamed = 0;
  for (const session of sessions) {
    if (session.parentSessionId != null) continue;
    for (const message of session.transcript?.messages ?? []) {
      for (const part of message?.parts ?? []) {
        if (part?.type !== "tool" || part?.status !== "completed") continue;
        // A collected child counts as started too: a retry's child is named
        // only by the collecting call (see `delegatedChildren`).
        const named = delegatedChildrenOf(part.tool, toolOutputText(part.output));
        for (const child of named) children.add(child.childSessionId);
        if (part.tool !== SOCKET_TOOL_NAMES.delegate || named.length > 0) continue;
        const result = typeof part.output === "string" ? socketToolResult(part.output) : part.output;
        if (result?.ok !== false) unnamed += 1;
      }
    }
  }
  return children.size + unnamed;
}

/** @param {TranscriptGap[]} gaps @returns {TranscriptGap[]} */
function dedupeGaps(gaps) {
  const seen = new Set();
  /** @type {TranscriptGap[]} */
  const out = [];
  for (const gap of gaps) {
    const key = `${gap.sessionId}:${gap.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(gap);
  }
  return out;
}

/**
 * `unavailable` is reserved for "we have nothing", not for "we have some of
 * it": a run whose root session could not be read teaches nothing, while a run
 * missing one delegate's tail is still evidence about everything else it did.
 * @param {TranscriptSessionRecord[]} records
 * @param {TranscriptGap[]} missing
 * @returns {string}
 */
function completenessOf(records, missing) {
  const root = records.find((record) => record.parentSessionId == null);
  if (!records.length || !root || root.messages === 0) return "unavailable";
  return missing.length ? "partial" : "complete";
}

/**
 * Write one run's transcript and return the receipt the ledger records.
 *
 * @param {{ project: any, run: any, sessions: CollectedSession[], now?: Date, maxBytes?: number, ownedChildSessionIds?:string[], childTurnOwnership?:readonly any[] }} input
 * @returns {Promise<TranscriptReceipt>}
 */
export async function persistRunTranscript({ project, run, sessions, now = new Date(), maxBytes = TRANSCRIPT_MAX_BYTES, ownedChildSessionIds = undefined, childTurnOwnership = [] }) {
  const { text, header, messages } = serializeRunTranscript({
    runId: run.id,
    run, childTurnOwnership,
    capturedAt: now.toISOString(),
    ownedChildSessionIds,
    sessions,
    maxBytes,
  });
  const relative = relativeTranscriptPath(project, run.id);
  await withProjectStorageMutation(project, async () => {
    // The scoped writer resolves its target against the process working
    // directory, so the project-relative path the receipt carries would land
    // outside the workspace and be refused as `path_forbidden`. It was, on
    // every finished run: `onRunFinished` swallows the throw into an audit
    // line, so the whole learning loop recorded nothing and said nothing.
    await writeFileAtomicNoFollow(project.rootDir, transcriptPath(project, run.id), text, { encoding: "utf8", mode: 0o600 });
  });
  return {
    path: relative,
    completeness: header.completeness,
    bytes: Buffer.byteLength(text, "utf8"),
    sha256: createHash("sha256").update(text, "utf8").digest("hex"),
    messages,
    missing: header.missing,
  };
}

/**
 * Read a persisted transcript back.
 *
 * Returns `null` rather than throwing when the file is gone: a run older than
 * the retention window is an ordinary state, and the distiller must be able to
 * skip it without an error path.
 * @param {any} project
 * @param {string} runId
 * @returns {Promise<{ header: any, messages: any[] } | null>}
 */
export async function readRunTranscript(project, runId) {
  const text = await readTextFileNoFollow(project.rootDir, transcriptPath(project, runId), "");
  if (!text) return null;
  const lines = text.split("\n").filter(Boolean);
  let header;
  try {
    header = JSON.parse(lines[0]);
  } catch {
    throw new HttpError(500, "run_transcript_corrupt", "The stored run transcript has no readable header.");
  }
  if (header?.schemaVersion !== TRANSCRIPT_SCHEMA_VERSION) {
    throw new HttpError(500, "run_transcript_corrupt", "The stored run transcript is of an unsupported version.");
  }
  /** @type {any[]} */
  const messages = [];
  for (const line of lines.slice(1)) {
    try {
      messages.push(JSON.parse(line));
    } catch {
      // A single unreadable line is a gap in evidence, not a reason to lose the
      // rest of the run. It is counted where the header can be trusted.
      header.missing = [...(header.missing ?? []), { sessionId: header.runId, fromSeq: messages.length, reason: "size_bound" }];
    }
  }
  return { header, messages };
}

/** Repair reads the exact retained bytes, never a live session or a reserialized transcript.
 * @param {any} project @param {any} run @param {string} expectedSha256 */
export async function readVerifiedRunTranscript(project, run, expectedSha256) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256 ?? "") || run.transcript?.sha256 !== expectedSha256) {
    throw new HttpError(409, "run_transcript_changed", "The retained transcript does not match the expected digest.");
  }
  let opened;
  try {
    opened = await openScopedFileNoFollow(project.rootDir, transcriptPath(project, run.id));
    if (opened.stat.size > TRANSCRIPT_MAX_BYTES || opened.stat.size !== run.transcript.bytes) throw new HttpError(409, "run_transcript_changed", "The retained transcript size changed.");
    const bytes = await readStableFileHandle(opened.handle, opened.stat);
    if (createHash("sha256").update(bytes).digest("hex") !== expectedSha256) throw new HttpError(409, "run_transcript_changed", "The retained transcript bytes changed.");
    const rows = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\n").filter(Boolean).map(line => JSON.parse(line));
    const header = rows.shift();
    if (header?.schemaVersion !== TRANSCRIPT_SCHEMA_VERSION || header.runId !== run.id || !Array.isArray(header.sessions)
      || !header.sessions.some(session => session.sessionId === run.sessionId && session.parentSessionId === null)) {
      throw new HttpError(409, "run_transcript_scope_invalid", "The retained transcript does not belong to this run.");
    }
    return { header, messages: rows };
  } finally { await opened?.handle.close(); }
}

/**
 * Remove transcripts older than the retention window.
 *
 * Deliberately independent of the ledger's own 1,000-run cap: the ledger keeps
 * counters, which are small, and this keeps conversations, which are not.
 * @param {any} project
 * @param {{ retentionDays?: number, now?: Date, beforeRemove?: (runId:string)=>Promise<any> }} [options]
 * @returns {Promise<{ removed: string[] }>}
 */
export async function pruneRunTranscripts(project, options = {}) {
  const retentionDays = options.retentionDays ?? TRANSCRIPT_RETENTION_DAYS;
  const now = options.now ?? new Date();
  const directory = path.join(project.metaDir, TRANSCRIPT_DIR_NAME);
  /** @type {string[]} */
  const removed = [];
  /** @type {string[]} */
  let entries;
  try {
    entries = await readdir(directory);
  } catch {
    return { removed };
  }
  for (const entry of entries) {
    if (!entry.endsWith(".jsonl")) continue;
    const full = path.join(directory, entry);
    try {
      const info = await stat(full);
      if (now.getTime() - info.mtimeMs <= retentionDays * 86_400_000) continue;
      await options.beforeRemove?.(entry.slice(0, -6));
      await rm(full, { force: true });
      removed.push(entry);
    } catch (error) {
      noteIsolatedFailure("evimed_run_transcript_prune_failed_total", error);
    }
  }
  return { removed };
}

/** Every string a value holds, in order, however deep. @param {unknown} value @param {string[]} [into] @returns {string[]} */
function stringLeaves(value, into = []) {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const entry of value) stringLeaves(entry, into);
  else if (value && typeof value === "object") for (const entry of Object.values(value)) stringLeaves(entry, into);
  return into;
}

/**
 * The excerpt a distillation run is allowed to see.
 *
 * Two filters, both of which are the reason this lives here rather than in the
 * distiller: a message carrying a credential or an identifier by SHAPE (`methodSourceIdentifierShapesIn`: an ID number, a phone, a card, an e-mail,
 * a provider key, a secret assigned to a name, a long bare token — not a word list, which dropped any message that mentioned a
 * `token`, a `secret` or 密码, tool output included) is dropped
 * whole rather than redacted, and the excerpt is bounded by message count so a
 * pathological run cannot fill the model's context with its own loop. What is
 * dropped is counted, because an excerpt that silently lost the decisive
 * message produces a confident method about something that did not happen.
 * @param {readonly any[]} messages
 * @param {{ sessionId?: string, fromSeq?: number, toSeq?: number, limit?: number }} range
 * @returns {{ messages: any[], dropped: { sensitive: number, bounded: number } }}
 */
export function transcriptExcerpt(messages, range = {}) {
  const limit = range.limit ?? 80;
  const from = range.fromSeq ?? Number.NEGATIVE_INFINITY;
  const to = range.toSeq ?? Number.POSITIVE_INFINITY;
  let sensitive = 0;
  const inRange = (messages ?? []).filter((message) => {
    if (range.sessionId && message.sessionId !== range.sessionId) return false;
    return message.seq >= from && message.seq <= to;
  });
  const clean = inRange.filter((message) => {
    // The strings a message holds, as text: the shapes are those of plain text, and JSON's escaping would break a labelled secret in two.
    if (methodSourceIdentifierShapesIn(stringLeaves(message.parts).join("\n")).length) { sensitive += 1; return false; }
    return true;
  });
  const bounded = Math.max(0, clean.length - limit);
  return { messages: clean.slice(-limit), dropped: { sensitive, bounded } };
}
