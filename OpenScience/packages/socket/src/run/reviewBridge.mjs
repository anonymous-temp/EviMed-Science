/**
 * Cross-deliverable review lifecycle bridge (request, background watcher,
 * answers, envelope formatting, and review scope publishing) for
 * `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/reviewBridge
 */

import { deliverablePath } from '@evimed/domain'
import { readFileAt } from '@evimed/harness-port'
import { CLAIM_MATRIX_FILE, readMatrix } from '../claimTools.mjs'
import {
  REVIEW_BACKGROUND_WAIT_MS,
  answerReview,
  awaitReview,
  nextStanding,
  reviewForSubmission,
  reviewIssues,
  reviewSummary,
  settledStanding,
} from '../review.mjs'
import { errorMessage } from '../runPolicy.mjs'
import { putPlanIndex } from './receipts.mjs'

/**
 * @param {ReturnType<import('./session.mjs').createRunContext>} rc
 */
export function createReviewBridge(rc) {
  const { ctx, config, isMounted, withRunLock, store, diagnostics } = rc

  /**
   * Every claim id this run's own matrices carry. A verdict on a claim that is
   * not in here is a verdict on another conversation's package.
   * @param {Record<string, any>} entry @param {string} cwd @returns {Promise<Set<string>>}
   */
  const runClaimIds = async (entry, cwd) => {
    /** @type {Set<string>} */
    const ids = new Set()
    for (const item of entry.items) {
      const matrixText = await readFileAt(ctx, cwd || entry.cwd, deliverablePath(String(item.id), CLAIM_MATRIX_FILE))
      if (matrixText == null) continue
      const read = readMatrix(matrixText)
      if (!read.ok) continue
      for (const claim of read.matrix?.claims ?? []) {
        const claimId = String(claim?.claimId ?? '')
        if (claimId) ids.add(claimId)
      }
    }
    return ids
  }

  /**
   * Follows one started review to its end, off the submission's path.
   * @param {Record<string, any>} entry @param {Record<string, any>} item @param {string} reviewId @param {string} digest
   */
  const watchReview = (entry, item, reviewId, digest) => {
    if (entry.reviewWatchers.has(reviewId)) return
    const controller = new AbortController()
    entry.reviewWatchers.set(reviewId, controller)
    void awaitReview(ctx, config, reviewId, {
      signal: controller.signal,
      ...(config.reviewPollMs ? { pollMs: config.reviewPollMs } : {}),
      waitMs: config.reviewWaitMs || REVIEW_BACKGROUND_WAIT_MS,
    }).then(async (outcome) => {
      if (controller.signal.aborted || !isMounted()) return
      entry.reviewWatchers.delete(reviewId)
      const standing = settledStanding(item.lastReview, reviewId, outcome, digest)
      if (standing) item.lastReview = standing
      if (outcome.ok && 'review' in outcome) entry.reviewArrivals.push({ deliverableId: String(item.id), review: outcome.review })
      else if (!outcome.ok) diagnostics(entry.sessionId)?.degrade?.(`review unavailable for ${String(item.id)}: ${outcome.message}`)
      try {
        await withRunLock(entry, async () => { await putPlanIndex(store(), entry) })
      } catch (error) {
        diagnostics(entry.sessionId)?.degrade?.(`review standing not persisted: ${errorMessage(error)}`)
      }
    }, (error) => {
      entry.reviewWatchers.delete(reviewId)
      diagnostics(entry.sessionId)?.degrade?.(`review watcher failed: ${errorMessage(error)}`)
    })
  }

  /**
   * The independent review of one deliverable, asked of the control plane.
   * @param {Record<string, any>} entry @param {Record<string, any>} item
   * @param {{ sessionId: string, signal?: AbortSignal }} call
   */
  const requestReview = async (entry, item, call, digest = '') => {
    if (!config.reviewEnabled) return null
    const capabilities = ctx.get('evimedCapabilities') ?? []
    if (capabilities.find((/** @type {any} */ manifest) => manifest.id === String(item.capability ?? ''))?.visibility === 'internal') return null
    // A call with no digest is the writer asking for the review (`evimed_review_run`);
    // a submission carries the digest of the bytes it judged.
    const result = await reviewForSubmission(ctx, config, {
      runId: entry.runId,
      sessionId: call.sessionId,
      deliverableId: String(item.id),
      contractKind: String(item.contractKind),
      capability: String(item.capability ?? ''),
      attempt: Number(entry.attempts.get(item.id) ?? 1) || 1,
      acceptance: Array.isArray(item.acceptance) ? item.acceptance : [],
      ...(item.studyType ? { studyType: String(item.studyType) } : {}),
      signal: call.signal,
      digest,
      explicit: !digest,
      ...(config.reviewPollMs ? { pollMs: config.reviewPollMs } : {}),
      ...(config.reviewWaitMs ? { waitMs: config.reviewWaitMs } : {}),
    }, item.lastReview)
    const standing = nextStanding(item.lastReview, result, digest)
    if (standing) item.lastReview = standing
    if (!result.ok && result.started && result.reviewId) watchReview(entry, item, result.reviewId, digest)
    return result
  }

  /**
   * The writer's answers to the last review of this deliverable, sent before
   * its next review so the editor reads them.
   * @param {Record<string, any>} item @param {unknown} responses @param {AbortSignal | undefined} signal
   * @returns {Promise<{ recorded: number, refused: any[] } | null>}
   */
  const answerLastReview = async (item, responses, signal) => {
    if (!config.reviewEnabled || !item.lastReview?.reviewId || !Array.isArray(responses) || !responses.length) return null
    const answered = await answerReview(ctx, config, { reviewId: item.lastReview.reviewId, answers: /** @type {any[]} */ (responses), signal })
    if (!answered.ok) return null
    const refused = new Set(answered.refused.map((/** @type {any} */ entry) => String(entry?.id ?? '')))
    const given = new Set(/** @type {any[]} */ (responses).map((entry) => String(entry?.id ?? '')).filter((id) => id && !refused.has(id)))
    for (const finding of item.lastReview.findings ?? []) if (given.has(finding.id)) finding.answered = true
    return { recorded: answered.recorded, refused: answered.refused }
  }

  /**
   * One envelope carrying the gate's verdict and the reviewer's findings.
   * @param {{ ok: boolean, code?: string, data?: any, issues?: any[] }} envelope @param {any} review
   * @returns {{ ok: boolean, code?: string, data?: any, issues?: any[] }}
   */
  const withReview = (envelope, review) => {
    if (!review) return envelope
    if (!review.ok) {
      return { ...envelope, data: { ...(envelope.data ?? {}), review: { status: review.pending ? 'pending' : 'unavailable', reason: review.message } } }
    }
    if ('skipped' in review) return { ...envelope, data: { ...(envelope.data ?? {}), review: { status: 'skipped', reason: review.skipped } } }
    return {
      ...envelope,
      data: { ...(envelope.data ?? {}), review: reviewSummary(review.review, Boolean(review.reused)) },
      issues: [...(envelope.issues ?? []), ...reviewIssues(review.review)],
    }
  }

  /**
   * What a run-level tool may look at: the deliverables this conversation
   * planned, and the claims they carry.
   * @param {Record<string, any>} entry @param {string} cwd
   */
  const publishReviewScope = (entry, cwd) => {
    const scopes = ctx.get('evimedRun')?.reviewScopes
    if (!scopes) return
    const deliverableIds = entry.items.map((/** @type {any} */ item) => String(item.id)).filter(Boolean)
    if (!deliverableIds.length) {
      scopes.delete(entry.sessionId)
      return
    }
    scopes.set(entry.sessionId, {
      deliverableIds,
      resolveClaimIds: () => runClaimIds(entry, cwd),
      review: (/** @type {string} */ deliverableId, /** @type {AbortSignal | undefined} */ signal) => {
        const item = entry.items.find((/** @type {any} */ candidate) => candidate.id === deliverableId)
        if (!item) return Promise.resolve({ ok: false, code: 'deliverable_unknown', message: `计划里没有交付物「${deliverableId}」。` })
        return requestReview(entry, item, { sessionId: entry.sessionId, signal })
      },
    })
  }

  return {
    requestReview,
    watchReview,
    answerLastReview,
    withReview,
    publishReviewScope,
    runClaimIds,
  }
}
