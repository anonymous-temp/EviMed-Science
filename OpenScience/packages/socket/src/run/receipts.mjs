/**
 * Receipts, source-artifact collection, subagent records, and run-mirror
 * persistence for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/receipts
 */

import {
  DOMAIN_VERSION,
  RECEIPT_FORMAT_VERSION,
  receiptFileFor,
  receiptFilesFor,
  sourceTypeOfSidecar,
  sourceTypeSidecarPath,
} from '@evimed/domain'
import { readFileAt, toSubagentOutcome, writeFileAt } from '@evimed/harness-port'
import { skillBodyDigestAsync } from '../digest.mjs'
import { errorMessage, retrievalRecord, sourceArtifactPaths } from '../runPolicy.mjs'
import { parseJson, publicItem } from './helpers.mjs'

/**
 * One delegated child's durable record, keyed by deliverable so a retry
 * replaces its first attempt rather than accumulating beside it.
 *
 * The run is named by the caller where it can differ from the session's
 * current one: a child settles on its own schedule now, and a session that has
 * moved on to a follow-up run in the meantime must not file the previous run's
 * child under the new run's id.
 * @param {any} ctx @param {Record<string, any>} entry @param {string} key @param {Record<string, any>} record
 * @param {string} [runId]
 */
export function recordSubagent(ctx, entry, key, record, runId = entry.runId) {
  const store = ctx.get('evimedRun')
  if (!store) return
  store.subagents.set(`${runId}:${key}`, { ...record, runId })
}

/** Publish the kernel-owned child identity before waiting for its result.
 * @param {any} ctx @param {Record<string, any>} entry @param {Record<string, any>} item
 * @param {readonly string[]} skills @param {any} run @param {Record<string, any>} [extra]
 * @param {string} [runId]
 * @returns {string}
 */
export function recordStartedSubagent(ctx, entry, item, skills, run, extra = {}, runId = entry.runId) {
  const childSessionId = toSubagentOutcome(run, null).childSessionId
  item.childSessionId = childSessionId || null
  recordSubagent(ctx, entry, item.id, {
    deliverableId: item.id,
    capability: item.capability,
    skills,
    status: 'running',
    childSessionId,
    ...extra,
  }, runId)
  return childSessionId
}

/**
 * The delegation receipt's digests: which version of each injected skill and
 * capsule method was in the child's room.
 *
 * The names alone could not answer the question the learning loop asks of
 * every finished run. A method amended between two runs keeps its name, so a
 * receipt of names attributes the second run's outcome to text that was never
 * loaded for it; the digests are what make the attribution honest.
 *
 * Computed beside the running child, never in front of it. The hash goes
 * through WebCrypto, which resolves off the event loop, and awaiting it before
 * `startSubagent` — or between the start and the running row — moves that row
 * past the tick a reader waits for it in: the combined-plan suite settles its
 * children one timer tick after delegating, and with the hashing in front it
 * found no running rows and waited forever. So the running row is written
 * first, with names; this fills the digests into that row when they arrive, if
 * it is still this child's running row; and the settled record awaits the
 * result, so the receipt the control plane reads is never missing them.
 *
 * A hashing failure does not fail the delegation. It leaves the digests empty
 * and names itself on the row, because a child that did its work is not undone
 * by the bookkeeping beside it, and an empty receipt that says why is one the
 * ledger can tell from a child that loaded nothing.
 *
 * @param {any} ctx @param {string} runId @param {string} itemId
 * @param {readonly {name: string, body: string}[]} skillBodies @param {string} childSessionId
 * @param {readonly any[]} [capsuleMethods] the methods the child was handed: the conversation's own (`evimedCapsuleMethods.forSession`), the runtime's list when it has none
 * @returns {Promise<{skillDigests: {name: string, digest: string}[], methods: {name: string, digest: string, reason?: string}[], receiptError?: string}>}
 */
export function delegationReceipt(ctx, runId, itemId, skillBodies, childSessionId, capsuleMethods = ctx.get('evimedCapsuleMethods') ?? []) {
  return Promise.all([
    Promise.all(skillBodies.map(async (skill) => ({ name: skill.name, digest: await skillBodyDigestAsync(skill.body) }))),
    Promise.all(capsuleMethods.map(async (/** @type {any} */ method) => ({ name: method.name, digest: method.digest ?? await skillBodyDigestAsync(method.body ?? ''), ...(typeof method.reason === 'string' && method.reason ? { reason: method.reason } : {}) }))),
  ]).then(([skillDigests, methods]) => {
    const receipt = { skillDigests, methods }
    const store = ctx.get('evimedRun')
    const key = `${runId}:${itemId}`
    const row = store?.subagents.get(key)
    if (row && row.status === 'running' && row.childSessionId === childSessionId) store.subagents.set(key, { ...row, ...receipt })
    return receipt
  }, (error) => ({ skillDigests: [], methods: [], receiptError: errorMessage(error) }))
}

/**
 * The retrieved sources a quote can be checked against, joined from the run's
 * own evidence table rather than asked of the model.
 *
 * Every `direct` and `synthesized` claim must quote a preserved source, and the
 * validator resolves each quote through `sourceArtifacts[artifactPath]`. That
 * map arrived empty on every submission, so every quote-bearing claim was
 * rejected with an issue no run could act on — the model does not have the
 * artifacts, the evidence ledger does. A rejected deliverable then means no
 * receipt, and the receipt is the only durable thing the control plane can
 * read once the container is gone; the first real end-to-end run ended
 * `failed / artifacts 0` at the end of exactly that chain.
 *
 * Read from the domain table rather than from `evimedEvidence.forSession`,
 * because retrieval happens in subagent sessions and the table is the only
 * view keyed by the run rather than by one session.
 *
 * @param {any} ctx @param {Record<string, any>} entry @param {Record<string, any>} call
 * @returns {Promise<Record<string, string>>}
 */
export async function collectSourceArtifacts(ctx, entry, call) {
  const store = ctx.get('evimedRun')
  /** @type {Record<string, string>} */
  const artifacts = {}
  const records = store
    ? [...store.evidence.entries()].map(([, value]) => value)
    : (ctx.get('evimedEvidence')?.forSession?.(call.sessionId) ?? [])
  const cwd = entry.cwd || call.cwd
  for (const artifactPath of sourceArtifactPaths(records, entry.runId)) {
    // A source that could not be preserved is simply absent: the validator
    // already reports an unquotable claim, and inventing an empty string here
    // would turn "we never fetched it" into "the quote is not in it".
    const text = await readFileAt(ctx, cwd, artifactPath)
    if (typeof text === 'string' && text) artifacts[artifactPath] = text
  }
  return artifacts
}

/**
 * What this run's retrieval tools returned, from the same table
 * `collectSourceArtifacts` reads: the platform's record, not the model's list.
 * @param {any} ctx @param {Record<string, any>} entry @param {Record<string, any>} call
 * @returns {Record<string, string>[]}
 */
export function retrievedSourcesOf(ctx, entry, call) {
  const store = ctx.get('evimedRun')
  const records = store
    ? [...store.evidence.entries()].map(([, value]) => value)
    : (ctx.get('evimedEvidence')?.forSession?.(call.sessionId) ?? [])
  return retrievalRecord(records, entry.runId)
}

/**
 * The preserved sources a matrix's claims cite — each claim's own and each
 * synthesized claim's supporting ones — among those this run preserved.
 * @param {unknown} claims @param {Record<string, string>} sourceArtifacts
 * @returns {string[]}
 */
export function citedSourcePaths(claims, sourceArtifacts) {
  const cited = (Array.isArray(claims) ? claims : []).flatMap((/** @type {any} */ claim) => [
    claim?.artifactPath,
    ...(Array.isArray(claim?.supportingSources) ? claim.supportingSources.map((/** @type {any} */ source) => source?.artifactPath) : []),
  ])
  return [...new Set(cited.filter((path) => typeof path === 'string' && Object.hasOwn(sourceArtifacts, path)))]
}

/**
 * The evidence type the preserving tool stamped beside each cited source
 * (`source.json`, contract C8), by path. The same file the control plane's
 * `claim_verification` reads for its badge, so the design a GRADE certainty is
 * judged against here is the one a reader's badge is drawn from. A capture
 * older than the stamp has no entry; its certainty falls back to the
 * instrument and the stated start.
 * @param {any} ctx @param {Record<string, any>} entry @param {Record<string, any>} call
 * @param {readonly string[]} artifactPaths
 * @returns {Promise<Record<string, string>>}
 */
export async function collectSourceTypes(ctx, entry, call, artifactPaths) {
  const cwd = entry.cwd || call.cwd
  /** @type {Record<string, string>} */
  const types = {}
  for (const artifactPath of artifactPaths) {
    const sidecar = sourceTypeSidecarPath(artifactPath)
    const type = sidecar ? sourceTypeOfSidecar(await readFileAt(ctx, cwd, sidecar)) : null
    if (type) types[artifactPath] = type
  }
  return types
}

/**
 * @param {any} ctx @param {Record<string, any>} entry @param {Record<string, any>} receiptEntry
 * @param {string} bundleVersion @param {Record<string, any>} call
 * @returns {Promise<void>}
 */
export async function writeReceipt(ctx, entry, receiptEntry, bundleVersion, call) {
  const cwd = entry.cwd || call.cwd
  // This run's entries, in this run's own file. The receipt was once one file at
  // the workspace root that kept every entry already in it and stamped the whole
  // file with the current run's id: read on production 2026-09-16, five runs'
  // accepted packages filed under whichever run wrote last, and the control plane
  // snapshotted a previous run's package as this run's. Keeping only the current
  // run's entries cured that and left its twin: two runs alive at once still
  // shared the file and erased each other's entries (2026-10-10, two concurrent
  // sessions, one lost four of its six package files from its artifact list).
  // What carries over now is what an earlier submission of this run wrote to its
  // own file — or, for a run that began before receipts were per-run, the
  // project-wide file when it names this run.
  const existing = await readRunReceipt(ctx, cwd, entry.runId)
  const entries = Array.isArray(existing?.entries)
    ? existing.entries.filter((/** @type {any} */ item) => item.deliverableId !== receiptEntry.deliverableId)
    : []
  const receipt = {
    // The domain's constant, not a literal. The reader parses this file
    // against a version it imports; a second copy here is a number that can be
    // bumped on one side, and the symptom would be a receipt silently read
    // under the wrong rules rather than an error.
    formatVersion: RECEIPT_FORMAT_VERSION,
    runId: entry.runId,
    bundleVersion,
    domainVersion: DOMAIN_VERSION,
    entries: [...entries, receiptEntry],
  }
  await writeFileAt(ctx, cwd, receiptFileFor(entry.runId), `${JSON.stringify(receipt, null, 2)}\n`)
}

/**
 * The receipt of one run: its own file, or — for a run that began before
 * receipts were per-run — the project-wide file, accepted only when it names
 * this run (that file belongs to whichever run wrote it last).
 * @param {any} ctx @param {string} cwd @param {string} runId
 * @returns {Promise<Record<string, any> | null>}
 */
export async function readRunReceipt(ctx, cwd, runId) {
  for (const relative of receiptFilesFor([runId])) {
    const receipt = parseJson(await readFileAt(ctx, cwd, relative) ?? '')
    if (receipt && receipt.runId === runId) return receipt
  }
  return null
}

/**
 * Writes the run's identity and running totals into the mirror.
 *
 * Hidden knowledge: nothing else creates this row, and everything downstream
 * is gated on it existing. The evidence store selects the active row for each
 * root session and writes a run-scoped projection; with no writer the control
 * plane's view of evidence, budget and stall signals is indistinguishable from
 * a run that has not started doing work.
 *
 * Called on every event that changes what the row says rather than once at the
 * start: a mirror that is written once is a mirror of the first second.
 *
 * @param {any} ctx @param {Record<string, any>} entry @param {string} bundleVersion
 * @returns {Promise<void>}
 */
export async function putRunMirror(ctx, entry, bundleVersion) {
  const store = ctx.get('evimedRun')
  if (!store || !entry.runId || entry.subagent) return
  store.activeRuns?.set?.(entry.sessionId, entry.runId)
  store.sessionRuns?.set?.(entry.sessionId, entry.runId)
  // isolated: evimed_run_mirror_write_failures_total — a mirror that cannot be
  // written must not end the run it describes.
  try {
    await store.runMirror.put(entry.runId, {
      runId: entry.runId,
      sessionId: entry.sessionId ?? '',
      cwd: entry.cwd ?? '',
      bundleVersion,
      domainVersion: DOMAIN_VERSION,
      briefDigest: entry.briefDigest ?? '',
      attempts: [...entry.attempts.values()].reduce((sum, value) => sum + Number(value ?? 0), 0),
      steps: Number(entry.budget?.steps ?? 0),
      tokens: Number(entry.budget?.tokens ?? 0),
      children: Number(entry.budget?.children ?? 0),
      childrenTimedOut: Number(entry.childrenTimedOut ?? 0),
      budget: entry.limits,
      lastTurnEnd: entry.lastTurnEnd ?? null,
      startedAt: entry.startedAt ?? new Date().toISOString(),
    })
  } catch {
    ctx.get('evimedDiagnostics')?.forSession?.(entry.sessionId)?.degrade?.('run mirror unwritable')
  }
}

/** @param {any} store @param {Record<string, any>} entry @returns {Promise<void>} */
export async function putPlanIndex(store, entry) {
  if (!store || !entry.runId) return
  await store.planIndex.put(entry.runId, {
    runId: entry.runId,
    revision: entry.plan?.revision ?? 0,
    items: entry.items.map(publicItem),
  })
}

/**
 * @param {any} store @param {Record<string, any>} entry @param {Record<string, any>} item
 * @param {Record<string, any>} verdict @param {number} attempt
 * @returns {Promise<void>}
 */
export async function recordGateRun(store, entry, item, verdict, attempt) {
  if (!store || !entry.runId) return
  // Keyed by the submission's place in the sequence, not by the charged
  // attempt: a submission inside the structural allowance does not advance
  // `attempt`, so two unreadable submissions in a row wrote one key and the
  // second erased the first's issues — the history that allowance exists to
  // keep visible (2026-09-18 review, E §9.5). Every submission advances
  // exactly one of the two counters, so their sum counts submissions.
  const sequence = attempt + (entry.structuralAttempts?.get(item.id) ?? 0)
  await store.gateRuns.put(`${entry.runId}:${item.id}:${sequence}`, {
    runId: entry.runId,
    attempt,
    sequence,
    deliverableId: item.id,
    contractKind: item.contractKind,
    issues: verdict.issues,
    // Attribution, recorded beside the issues rather than derived from them
    // later. `null` where the raising code has not declared a check: an
    // unattributed finding is counted as unattributed, never as "unknown"
    // bucketed with the rest, because that would read as coverage.
    checks: (verdict.issues ?? []).map((/** @type {any} */ raised) => raised?.check ?? null),
    // One axis finer than `checks`, and the reason it exists: a check that
    // holds several rules (clinical-safety-rules holds four) reports every one
    // of them under a single id, so a distribution over `checks` cannot say
    // which rule produced a false positive — the question the blocking budget
    // asks before any rule is widened, narrowed or moved to the judge path.
    // Same discipline as above: null where the raising code declared no rule,
    // never a shared "unknown" bucket that would read as coverage.
    rules: (verdict.issues ?? []).map((/** @type {any} */ raised) => raised?.rule ?? null),
    lines: (verdict.issues ?? []).map((/** @type {any} */ raised) => raised?.line ?? null),
    // Whether each finding withheld the delivery or only spoke. A ledger that
    // cannot tell the two apart cannot answer the one question the blocking
    // budget asks -- how often would this check have blocked, and how often
    // was it wrong -- so a notice can never earn the right to become a block.
    severities: (verdict.issues ?? []).map((/** @type {any} */ raised) => raised?.severity ?? 'required'),
    metrics: verdict.metrics,
    ok: verdict.ok,
    at: new Date().toISOString(),
  })
}
