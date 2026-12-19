/**
 * Shared constants and pure / stateless helpers for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/helpers
 */

import {
  FILE_DELIVERABLE_KIND,
  claimAppraisal,
  deliverableDir,
  deliverableIdOfPath,
  errorCodeMessage,
  normalizeWorkspacePath,
  workspaceLayout,
} from '@evimed/domain'
import { readFileAt } from '@evimed/harness-port'
import { contentTriggerIssues } from '../runPolicy.mjs'
import { sendWithFreshWorkloadToken } from '../workloadRequest.mjs'

/**
 * The research server's quote locator (contract C7), by its base name. Given
 * to a child only when the server publishes it, so this socket works against a
 * server that predates it.
 */
export const QUOTE_LOCATOR = 'locate_quote'

/**
 * What the model is told, once, when the research server registered no tools at session start (N8): the state, and
 * what to do with it. Not a rule of the persona — it is in front of the model only in a session where it is true.
 */
export const RESEARCH_TOOLS_ABSENT_NOTE = '本次会话的科研工具（文献检索、证据保存、精确计算等）没有加载成功，暂时调用不了：需要它们的部分如实说明，其余照常完成。'

/**
 * How long a root's first step waits on this plugin's reads of the dispatch (the brief, the capability's tools and method)
 * before it goes on without them, saying so. They are files in the runtime and a control-plane lookup bounded at three
 * seconds; a minute is a hang, and the kernel hears a cancel only when the hook it awaits returns (`hookWait.mjs`).
 */
export const FIRST_STEP_WAIT_MS = 60_000

/**
 * Liveness bounds (2026-12-11): every wait this plugin makes ends, and says how. The run lock, a root turn waiting for
 * the `subagent` children it started, a delegated child, and an `evimed_await` that named no time-out each had none.
 * The bounds are far above anything measured (a lock is held for file reads and one gateway call; a child works on a
 * step budget), so they never decide a healthy run; they only end a hung one with a named outcome.
 */
export const RUN_LOCK_WAIT_MS = 5 * 60_000
export const NATIVE_CHILDREN_WAIT_MS = 2 * 60 * 60_000
export const DELEGATION_MAX_MS = 4 * 60 * 60_000

/** Reviews a run is reminded of owed answers for, in one turn. */
export const REVIEW_REMINDER_LIMIT = 2

export const REVISION_MAX_BYTES = 8 * 1024 * 1024

/**
 * The methods a conversation was given, for what it hands its children and the inline method it is bound to: its own
 * (`evimedCapsuleMethods.forSession`, which the capsule row decides when the conversation begins), the runtime's list when the row does not say.
 * @param {any} ctx @param {string} sessionId
 * @returns {any[]}
 */
export function conversationCapsuleMethods(ctx, sessionId) {
  const launched = ctx.get('evimedCapsuleMethods') ?? []
  return (typeof launched.forSession === 'function' ? launched.forSession(sessionId) : null) ?? launched
}

/**
 * A run's ceilings: the deployment's, unless the dispatch's own index names a
 * tighter one. `maxChildren` keeps its name because it is the field the run
 * mirror and the control plane's projection already read, and it always meant
 * the lifetime total there.
 * @param {Record<string, any>} config @param {Record<string, any>} [budget]
 * @returns {{ maxSteps: number, maxTokens: number, maxChildren: number, maxConcurrentChildren: number }}
 */
export function runLimits(config, budget = {}) {
  return {
    maxSteps: Number(budget.maxSteps ?? config.maxSteps) || 0,
    maxTokens: Number(budget.maxTokens ?? config.maxTokens) || 0,
    maxChildren: Number(budget.maxChildren ?? config.maxChildrenTotal) || 0,
    maxConcurrentChildren: Number(budget.maxConcurrentChildren ?? config.maxConcurrentChildren) || 0,
  }
}

/** Whether a one-shot submission grant still names this exact repair.
 * @param {Record<string, any>} entry @param {Record<string, any>|undefined} item
 * @param {Record<string, any>|undefined} grant @returns {boolean} */
export function revisionSubmissionGrantMatches(entry, item, grant) {
  if (
    !grant
    || !item
    || grant.planRevision !== entry.plan?.revision
    || grant.contractKind !== item.contractKind
    || grant.capability !== item.capability
  ) return false
  if (grant.kind === 'accepted-revision') return grant.revisionId === item.revisionId
  return grant.kind === 'control-plane-repair'
    && grant.contextRevision === entry.contextRevision
    && item.status !== 'accepted'
}

/**
 * Ends the local look at every review this run started. The reviews themselves go on at the control plane.
 * @param {Record<string, any>} entry
 */
export function abortReviewWatchers(entry) {
  for (const watcher of entry.reviewWatchers?.values?.() ?? []) watcher.abort(new Error('the run ended'))
  entry.reviewWatchers = new Map()
}

/**
 * The findings of a deliverable's last review that owe an answer and have
 * none: marked 需回应 by the reviewer, not answered by the run, not carried
 * over as declined from an earlier pass.
 * @param {Record<string, any>} item @returns {string[]}
 */
export function owedAnswers(item) {
  const findings = Array.isArray(item?.lastReview?.findings) ? item.lastReview.findings : []
  return findings.filter((/** @type {any} */ finding) => finding?.answerRequired && !finding?.answered).map((/** @type {any} */ finding) => String(finding.id))
}

/**
 * What a turn about to close is told when reviews it received are owed
 * answers, or null. Once per review for each session — the root's reminders
 * are keyed by review id, a child's by its session and the review id — and at
 * most `REVIEW_REMINDER_LIMIT` reviews per session and turn.
 * @param {Record<string, any>} entry the run's state @param {readonly any[]} items the deliverables this session answers for
 * @param {string} prefix '' for the root, `<childSessionId>:` for a child
 * @returns {string | null}
 */
export function owedAnswersReminder(entry, items, prefix) {
  /** @param {any} item */
  const keyOf = (item) => `${prefix}${String(item?.lastReview?.reviewId ?? '')}`
  const owing = items.filter((item) => owedAnswers(item).length && !entry.reviewReminded.has(keyOf(item)))
  const spent = [...entry.reviewReminded].filter((key) => (prefix ? key.startsWith(prefix) : !key.includes(':'))).length
  if (!owing.length || spent >= REVIEW_REMINDER_LIMIT) return null
  for (const item of owing) entry.reviewReminded.add(keyOf(item))
  const lines = owing.map((item) => `「${item.id}」${owedAnswers(item).join('、')}`)
  return `<evimed-run>最近一次独立审查还有需回应的发现没有回应：${lines.join('；')}。`
    + '改了的，重新提交时在 responses 里回 fixed；不改的回 declined 并写一句理由，文件不改也可以直接带 responses 重新提交。'
    + '写进 revision-notes.md 的回应审查读不到；没有回应的发现会原样列给读者。</evimed-run>'
}

/** Ask the control plane to consume the authorization created after its private snapshot.
 * @param {any} ctx @param {Record<string, any>} config
 * @param {{ runId: string, deliverableId: string, acceptedDigest: string }} body
 * @returns {Promise<boolean>} */
export async function requestRevisionAuthorization(ctx, config, body) {
  if (!config.revisionAuthorizeUrl || !config.tokenFile) return false
  const token = await readFileAt(ctx, '/', config.tokenFile.replace(/^\/+/, ''))
  if (!token?.trim()) return false
  try {
    // A token the control plane replaced while the request was in flight is
    // asked once more with the one the file holds now (`workloadRequest.mjs`).
    const response = await sendWithFreshWorkloadToken({
      token: token.trim(),
      readToken: () => readFileAt(ctx, '/', String(config.tokenFile).replace(/^\/+/, '')),
      send: (current) => fetch(String(config.revisionAuthorizeUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${current}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.revisionAuthorizeTimeoutMs ?? 3000),
      }),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return false
    }
    const result = /** @type {any} */ (await response.json())
    return result?.authorized === true
  } catch {
    return false
  }
}

/** @param {Record<string, any>} item @returns {Record<string, any>} */
export function publicItem(item) {
  return {
    id: item.id,
    title: item.title,
    contractKind: item.contractKind,
    capability: item.capability,
    dependsOn: item.dependsOn,
    // The design the deliverable reports or designs, when the plan declared one.
    ...(item.studyType ? { studyType: String(item.studyType) } : {}),
    status: item.status,
    attempts: item.attempts ?? 0,
    issues: (item.lastIssues ?? []).slice(0, 20),
    // The child currently working on the item, from the moment it starts. The
    // control plane used to learn it only when the delegate call returned,
    // which was when the child was done.
    ...(item.childSessionId ? { childSessionId: String(item.childSessionId) } : {}),
    // How many of its claims are written and how many verify, as of the last
    // `evimed_claim_upsert`: evidence progress the control plane can show.
    ...(item.claims ? { claims: { total: Number(item.claims.total) || 0, verified: Number(item.claims.verified) || 0 } } : {}),
  }
}

/** @param {string} code @param {string} message @returns {Record<string, any>} */
export function issue(code, message) {
  return { code, message: message || errorCodeMessage(code), severity: 'required' }
}

/** @param {Record<string, any>} entry @returns {Record<string, any>} */
export function withSeverity(entry) {
  return { severity: 'required', ...entry }
}

/** A refusal the model can act on, as every tool here answers one.
 * @param {string} code @param {string} message */
export function refusal(code, message) {
  return { ok: false, code, issues: [issue(code, message)] }
}

/**
 * Wait for `promise`, but no longer than `timeoutMs` (0 = no bound) and no
 * longer than the calling tool's own signal allows. Resolves true when it
 * stopped waiting before the promise settled, false when the promise settled.
 * Never rejects: what the caller does next is read the state, whichever way
 * the wait ended.
 * @param {Promise<unknown>} promise @param {number} timeoutMs @param {AbortSignal} [signal]
 * @returns {Promise<boolean>}
 */
export function settleWithin(promise, timeoutMs, signal) {
  return new Promise((resolve) => {
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null
    /** @param {boolean} stopped */
    const done = (stopped) => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolve(stopped)
    }
    const onAbort = () => done(true)
    if (signal?.aborted) {
      done(true)
      return
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    if (timeoutMs > 0) timer = setTimeout(() => done(true), timeoutMs)
    promise.then(() => done(false), () => done(false))
  })
}

/**
 * Why a child was cancelled, in the words the parent is told. Our own
 * cancellations carry an Error saying which of them it was; a cancelled turn
 * carries whatever the kernel put there, which is not ours to render.
 * @param {AbortSignal} signal @returns {string}
 */
export function cancellationReason(signal) {
  const reason = /** @type {unknown} */ (signal?.reason)
  const detail = reason instanceof Error && reason.message ? reason.message : ''
  return detail ? `子代理已取消：${detail}` : '子代理随所在回合一起取消。'
}

/** @param {string | undefined} text @returns {any} */
export function parseJson(text) {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** @param {string} text @returns {number} */
export function byteLength(text) {
  return new TextEncoder().encode(text).length
}

// Bound temporary spans across the whole run, including edits before the plan.
export function revisionHistory() {
  return { byPackage: new Map(), bytes: 0 }
}

/**
 * Never open a path from an edit. The gate joins
 * successful edits to the files it already read for this deliverable.
 * @param {Record<string, any>} entry @param {Record<string, any> | null} binding
 * @param {string} path @param {string} before
 */
export function rememberRevisionEdit(entry, binding, path, before) {
  if (!entry.runId) return
  const root = entry.cwd.endsWith('/') ? entry.cwd : `${entry.cwd}/`
  if (path.startsWith('/') && (!entry.cwd || !path.startsWith(root))) return
  const file = normalizeWorkspacePath(path.startsWith('/') ? path.slice(root.length) : path)
  const id = file && deliverableIdOfPath(file)
  if (!file || !id || (binding && binding.deliverableId !== id)) return
  if (entry.items.some((/** @type {any} */ item) => item.id === id && item.contractKind === FILE_DELIVERABLE_KIND)) return
  const relative = file.slice(deliverableDir(id).length + 1)
  if (relative.split('/').at(-1) === workspaceLayout.revisionNotesFile
    || !['.md', '.markdown', '.txt'].some(ext => relative.toLowerCase().endsWith(ext))) return
  const history = entry.revisionEdits
  const edits = history.byPackage.get(id) ?? []
  if (edits.length >= 128 || before.length > REVISION_MAX_BYTES - history.bytes) return
  const bytes = byteLength(before)
  if (!bytes || bytes > REVISION_MAX_BYTES - history.bytes) return
  history.bytes += bytes
  edits.push({ path: relative, before })
  history.byPackage.set(id, edits)
}

/**
 * @param {any} ctx
 * @param {import('@evimed/harness-port').SessionRef} session
 * @param {Record<string, any>} entry
 * @param {any} diagnostics
 * @returns {Promise<void>}
 */
export async function scanFinalReply(ctx, session, entry, diagnostics) {
  const finalReply = String(entry.finalReply ?? '')
  if (!finalReply) {
    // Distinguished from "scanned and found nothing". A completed turn that
    // produced no assistant text at all is unusual enough to say so; silence
    // here is what let the missing service go unnoticed.
    diagnostics?.degrade?.('final reply unavailable: nothing to scan')
    return
  }
  // A run that answered in prose instead of delivering a file still said
  // something about a medicine, so the content triggers run over the reply too.
  for (const found of contentTriggerIssues([], finalReply, entry.items)) {
    diagnostics?.notice?.(`${found.code}: ${found.message}`)
  }
}

/**
 * @param {any} ctx @param {string} skillsDir @param {Record<string, any>} manifest
 * @returns {Promise<{ name: string, body: string }[]>}
 */
export async function readSkillBodies(ctx, skillsDir, manifest) {
  if (!skillsDir) return []
  /** @type {{ name: string, body: string }[]} */
  const bodies = []
  for (const skill of manifest.skills ?? []) {
    const body = await readFileAt(ctx, skillsDir, `${skill}/SKILL.md`)
    if (body) bodies.push({ name: skill, body })
  }
  return bodies
}

/**
 * What an upsert says about the claim's structured appraisal: each certainty
 * and each risk-of-bias overall as stated, beside what its parts give. The
 * PICO is not echoed — the run wrote it and nothing in it is recomputed.
 * @param {Record<string, any>} claim @param {Record<string, string>} sourceTypes
 * @returns {Record<string, any> | null}
 */
export function recomputedAppraisal(claim, sourceTypes) {
  const view = claimAppraisal(claim, { sourceTypes })
  if (!view?.certainty && !view?.riskOfBias) return null
  return {
    ...(view.certainty ? {
      certainty: view.certainty.map((entry) => ({
        ...(entry.outcome ? { outcome: entry.outcome } : {}),
        stated: entry.stated,
        computed: entry.computed,
        agrees: entry.agrees,
      })),
    } : {}),
    ...(view.riskOfBias ? {
      riskOfBias: view.riskOfBias.map((entry) => ({
        ...(entry.source !== null ? { source: entry.source } : {}),
        tool: entry.toolName,
        stated: entry.stated,
        computed: entry.computed,
        agrees: entry.agrees,
      })),
    } : {}),
  }
}
