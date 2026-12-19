/**
 * Native sub-agent (`subagent`) wall-clock limits, settlement tracking, and
 * background-job cancellation for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/nativeChildren
 */

import { agentJobs, stopJobQuietly } from '@evimed/harness-port'
import { CANCELLED_JOB_STOP_WAIT_MS, armChildLimit, errorMessage, nativeChildMaxMs } from '../runPolicy.mjs'
import { NATIVE_CHILDREN_WAIT_MS } from './helpers.mjs'
import { putRunMirror } from './receipts.mjs'

/**
 * @param {ReturnType<import('./session.mjs').createRunContext>} rc
 */
export function createNativeChildren(rc) {
  const { ctx, config, state, unattendedChildren, nativeChildOwners, nativeChildTimeouts, diagnostics } = rc

  /**
   * A child past its wall-clock limit (`childMaxMs`): interrupted, as a cancelled turn interrupts its children, and recorded - on the
   * run (`childrenTimedOut`, in the run mirror) and as a degraded line. Its settlement then arrives as for any interrupted child.
   * @param {Record<string, any>} entry @param {string} childId
   */
  const expireNativeChild = (entry, childId) => {
    if (!entry.nativeChildren?.has(childId)) return
    entry.childrenTimedOut = Number(entry.childrenTimedOut ?? 0) + 1
    nativeChildTimeouts.count += 1
    diagnostics(entry.sessionId)?.degrade?.(`a sub-agent was stopped after ${Math.round(nativeChildMaxMs(config.childMaxMs) / 60_000)} min, its time limit: ${childId}`)
    try {
      entry.nativeChildren.get(childId).interrupt()
    } catch (error) {
      diagnostics(entry.sessionId)?.degrade?.(`a sub-agent past its time limit was not stopped: ${errorMessage(error)}`)
    }
    void putRunMirror(ctx, entry, config.bundleVersion)
  }

  /** @param {string} rootId @param {string} childId @param {()=>void} interrupt */
  const trackNativeChild = (rootId, childId, interrupt) => {
    const entry = state.get(rootId)
    if (!entry || entry.subagent || (!entry.rootActive && !entry.wakeSuppressed)) return
    entry.turnChildren?.add(childId)
    entry.nativeChildren ??= new Map()
    // Each child's wall-clock limit (E2-liveness-2): the kernel bounds a child by nothing, so a child that never settles is stopped here.
    const limit = armChildLimit({ limitMs: nativeChildMaxMs(config.childMaxMs), expire: () => expireNativeChild(entry, childId) })
    entry.nativeChildren.set(childId, { startedAt: new Date().toISOString(), limit, interrupt, runId: entry.runId, turn: entry.turn })
    nativeChildOwners.set(childId, entry)
    if (entry.wakeSuppressed) interrupt()
  }

  /** @param {string} childId */
  const releaseNativeChild = (childId) => {
    // A settled child runs no further step: what it inherited goes with it.
    unattendedChildren.release(childId)
    const entry = nativeChildOwners.get(childId)
    if (!entry) return
    nativeChildOwners.delete(childId)
    entry.nativeChildren?.get(childId)?.limit?.settle?.()
    entry.nativeChildren?.delete(childId)
    if (!entry.nativeChildren?.size) for (const resolve of (entry.nativeChildWaiters ?? []).splice(0)) resolve()
  }

  /**
   * Until every child the root started with `subagent` has settled, or the turn is cancelled.
   * @param {Record<string, any>} entry @param {AbortSignal | undefined} signal @returns {Promise<void>}
   */
  const nativeChildrenSettled = (entry, signal) => new Promise((resolve) => {
    if (!entry.nativeChildren?.size || signal?.aborted) return resolve(undefined)
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null
    const done = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener?.('abort', done)
      resolve(undefined)
    }
    ;(entry.nativeChildWaiters ??= []).push(done)
    signal?.addEventListener?.('abort', done, { once: true })
    // Bounded: past it the turn closes and each child's settlement wakes the root instead (the kernel's own design).
    timer = setTimeout(() => {
      diagnostics(entry.sessionId)?.degrade?.(`sub-agent children still working after ${NATIVE_CHILDREN_WAIT_MS / 60_000} min; the turn closes and their settlement wakes the root`)
      done()
    }, NATIVE_CHILDREN_WAIT_MS)
  })

  /**
   * The background jobs an agent owns; none when the composition has no job registry or it cannot be read.
   * @param {string} agentId @param {string} sessionId @returns {{ id: string, status: string }[]}
   */
  const jobsOf = (agentId, sessionId) => {
    try {
      return agentJobs(ctx, agentId || sessionId)
    } catch (error) {
      diagnostics(sessionId)?.degrade?.(`background jobs not read: ${errorMessage(error)}`)
      return []
    }
  }

  /**
   * Stops every background job the cancelled turn started — the root's that were not there when it began, and every
   * job of each child it started — on the person's account, each awaited so that its settlement raises no notice.
   * @param {Record<string, any>} entry @param {string} sessionId
   */
  const stopCancelledTurnJobs = (entry, sessionId) => {
    const before = entry.jobsBeforeTurn ?? new Set()
    /** @type {[string, { id: string, status: string }][]} */
    const owned = [
      ...jobsOf(entry.agentId, sessionId).filter((job) => !before.has(job.id)).map((job) => /** @type {[string, any]} */ ([entry.agentId || sessionId, job])),
      ...[...(entry.turnChildren ?? [])].flatMap((childId) => jobsOf(childId, sessionId).map((job) => /** @type {[string, any]} */ ([childId, job]))),
    ]
    for (const [ownerId, job] of owned) {
      if (job.status !== 'running' && job.status !== 'stopping') continue
      // The kill and its wait happen before `stopJobQuietly` first awaits, i.e. now.
      void stopJobQuietly(ctx, ownerId, job.id, '研究者停止了本次运行', CANCELLED_JOB_STOP_WAIT_MS).then((status) => {
        if (status === 'running' || status === 'stopping') diagnostics(sessionId)?.degrade?.(`a background job had not stopped ${CANCELLED_JOB_STOP_WAIT_MS / 1000} s after its run was stopped: ${job.id}`)
      }, (error) => diagnostics(sessionId)?.degrade?.(`a background job was not stopped with its run: ${job.id}: ${errorMessage(error)}`))
    }
  }

  return {
    expireNativeChild,
    trackNativeChild,
    releaseNativeChild,
    nativeChildrenSettled,
    jobsOf,
    stopCancelledTurnJobs,
  }
}
