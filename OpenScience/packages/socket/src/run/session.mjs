/**
 * Per-session state, child ownership, run/deliverable locks, and shared
 * run-context accessors for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/session
 */

import { toSubagentOutcome } from '@evimed/harness-port'
import { ChildAttendance } from '../childAttendance.mjs'
import { PLAN_ITEM_STATE_WORDS, errorMessage } from '../runPolicy.mjs'
import { collectSubagentRun } from '../subagentRun.mjs'
import {
  RUN_LOCK_WAIT_MS,
  abortReviewWatchers,
  issue,
  revisionHistory,
  revisionSubmissionGrantMatches,
  runLimits,
  settleWithin,
} from './helpers.mjs'

/**
 * Create the shared runtime context (`rc`) passed to every run-policy module.
 * @param {any} ctx
 * @param {Record<string, any>} config
 * @param {{
 *   name: string,
 *   restrictTools: (agent: any, filter: any) => () => void,
 *   registerChildSection: (agent: any, section: any) => () => void,
 * }} options
 */
export function createRunContext(ctx, config, options) {
  /** The one clock a turn's wall-clock budget is measured on (principle 17): injectable for tests, the system's otherwise. */
  const now = typeof config.now === 'function' ? config.now : Date.now
  /** Per-session state. A later control-plane run resets the run-scoped fields. */
  const state = new Map()
  let mounted = true
  /** A child may submit only the one parent-plan item that created it. */
  const childOwners = new Map()
  /** A child keeps the attendance of the trusted parent turn that created it, even if its parent later moves on; released when it settles. */
  const unattendedChildren = new ChildAttendance()
  /**
   * Root agents whose tool surface this plugin narrowed, with the disposers.
   *
   * Kept rather than forgotten: the registry intersects every restriction on an
   * agent's scope, so the only way to hand a tool back is to dispose the
   * restriction and re-apply a smaller one. That is what the inline path needs
   * — a session doing a capability's work itself must be able to call the
   * capability's tools, and the root is narrowed before it has a plan.
   * @type {Map<any, { disposers: (() => void)[], allowed: Set<string>, registry?: string, fallback: (() => void)[], lifetime?: () => void }>}
   */
  const rootScopes = new Map()
  /** Who last wrote each path, partitioned by run. @type {Map<string, Map<string, { sessionId: string, nested: boolean }>>} */
  const writersByRun = new Map()
  /** @type {Map<string, Record<string, any>>} */
  const nativeChildOwners = new Map()
  /** Native children stopped at their wall-clock limit since this plugin started (`expireNativeChild`). */
  const nativeChildTimeouts = { count: 0 }

  /** @param {string} sessionId @returns {Record<string, any>} */
  const sessionState = (sessionId) => {
    let entry = state.get(sessionId)
    if (!entry) {
      entry = {
        runId: '',
        sessionId,
        startedAt: new Date().toISOString(),
        cwd: '',
        briefText: null,
        memoryText: null,
        knowledgeEntries: 0,
        contextInjected: false,
        contextRevision: '',
        /** Set only by a matching protected dispatch index, cleared by a later native user input. */
        unattended: false,
        attendanceRevision: '',
        attendanceIssuedAtMs: 0,
        pendingAttendance: null,
        contextInjection: null,
        /** The dispatch's context block, read and waiting for the step it
         *  belongs to; see `deliverBrief`. */
        pendingContext: null,
        /** Whether tool preparation ran for the step now entering. */
        requestPrepared: undefined,
        subagent: false,
        plan: null,
        items: [],
        budget: { steps: 0, tokens: 0, children: 0 },
        limits: runLimits(config),
        /** The wall-clock budget the dispatch stated and what has been said of it (`timeBudgetNotice`), or null. Bound to the
         *  turn that first saw it (`turn`), so a turn typed in later has none; cleared with the run. */
        timeBudget: null,
        /** When the root's current turn began, on the clock below; null before the first. */
        turnStartedAtMs: null,
        /** Every child this run delegated, by handle, running or settled. */
        delegations: new Map(),
        /** Tail of the run's write lock; see `withRunLock`. */
        lock: Promise.resolve(),
        attempts: new Map(),
        /** Submissions the gate could not read, budgeted apart from content repairs. */
        structuralAttempts: new Map(),
        /** One-shot submissions granted by a control-plane-authorized revision. */
        revisionSubmissionGrants: new Map(),
        redelegated: new Set(),
        producedTexts: [],
        // Old spans stay in memory, off the plan, receipt and run mirror.
        revisionEdits: revisionHistory(),
        finalReply: '',
        steered: false,
        /** How many times a stopping turn was told children are outstanding. */
        childrenReminders: 0,
        /** Reviews whose owed answers a stopping turn was already reminded of. */
        reviewReminded: new Set(),
        /** The reviews this run started at a submission and is still looking at, by review id (B1: a submission does not wait). */
        reviewWatchers: new Map(),
        /** Reviews that finished while the run was working and have not been offered to it yet: `{ deliverableId, review }`. */
        reviewArrivals: [],
        /** Deliverables that spent their one answering submission past the ceiling this turn. */
        answerSubmissions: new Set(),
        /** Whether the root is inside a turn; a settlement that lands while it
         *  is not is handed to it by waking it. */
        rootActive: false,
        /** The root agent, for the wake. Agent and session share one id. */
        agentId: '',
        /** Set when the researcher cancelled: nothing may wake the run again. */
        wakeSuppressed: false,
        /** The root's background jobs that were already there when its current turn began: a cancel stops only the
         *  jobs the cancelled turn started, never one an earlier turn left running. */
        jobsBeforeTurn: new Set(),
        /** Every `subagent` child the current turn started, settled or not: their jobs are the turn's work too. */
        turnChildren: new Set(),
        completed: false,
        /** Capabilities whose method is already in front of this session. */
        inlineCapabilities: new Set(),
        /** The capability the control plane routed this dispatch to, from the
         *  index it wrote, or ''. Never read out of the context block: that
         *  carries recalled memories and knowledge text. */
        routedCapability: '',
        /** The capability the control plane bound this conversation to when it was opened, or ''. */
        binding: '',
        /** The hand-off protocol disagreements already said for this session, so each is said once. */
        protocolSaid: new Set(),
        /** Set when the turn ended: the receipt is written and the bytes are
         *  the delivery. Within a turn a deliverable stays editable. */
        frozen: false,
        /** The turn this session is in, so the next one can thaw the freeze. */
        turn: 0,
      }
      state.set(sessionId, entry)
    }
    return entry
  }

  /** @param {string} sessionId @returns {{ entry: Record<string, any>, binding: Record<string, any>|null }} */
  const ownedSessionState = (sessionId) => {
    const binding = childOwners.get(sessionId)
    if (!binding) return { entry: sessionState(sessionId), binding: null }
    const entry = sessionState(binding.parentSessionId)
    if (entry.runId !== binding.runId) {
      childOwners.delete(sessionId)
      return { entry: sessionState(sessionId), binding: null }
    }
    return { entry, binding }
  }

  /** @param {string} childSessionId @param {Record<string, any>} entry @param {Record<string, any>} item */
  const bindChildOwner = (childSessionId, entry, item) => {
    if (!childSessionId) return
    unattendedChildren.bind(childSessionId, entry.unattended === true)
    childOwners.set(childSessionId, {
      parentSessionId: entry.sessionId,
      runId: entry.runId,
      deliverableId: item.id,
    })
  }

  const store = () => ctx.get('evimedRun')
  /** @param {string} sessionId */
  const diagnostics = (sessionId) => ctx.get('evimedDiagnostics')?.forSession?.(sessionId) ?? ctx.get('evimedDiagnostics')

  /**
   * A child's outcome, once it is in — and the child released after it.
   * @param {Record<string, any>} run @param {string} childSessionId @param {string} sessionId the parent's
   */
  const awaitOwnedSubagent = async (run, childSessionId, sessionId) => {
    const collection = await collectSubagentRun(run)
    childOwners.delete(childSessionId)
    unattendedChildren.release(childSessionId)
    if (collection.releaseError) diagnostics(sessionId)?.degrade?.(`child session ${childSessionId || '(unnamed)'} not released: ${collection.releaseError}`)
    if (!collection.ok) throw collection.error
    return toSubagentOutcome(run, collection.settled)
  }

  /**
   * Stop and release a child whose start succeeded but whose bookkeeping did
   * not, so no one will follow it.
   * @param {any} run @param {AbortController} abort @param {string} sessionId the parent's
   * @param {unknown} error what the bookkeeping threw
   */
  const abandonStartedChild = (run, abort, sessionId, error) => {
    const childSessionId = toSubagentOutcome(run, null).childSessionId
    abort.abort(new Error(`子代理的启动记录没有写成：${errorMessage(error)}`))
    childOwners.delete(childSessionId)
    unattendedChildren.release(childSessionId)
    void awaitOwnedSubagent(run, childSessionId, sessionId).catch((failure) => {
      diagnostics(sessionId)?.degrade?.(`stopped child session ${childSessionId || '(unnamed)'} ended in a fault: ${errorMessage(failure)}`)
    })
  }

  /**
   * Run `fn` while no other read-modify-write of this run's state is in flight.
   * @template T
   * @param {Record<string, any>} entry @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  const withRunLock = (entry, fn) => {
    // The earlier holder is waited for at most RUN_LOCK_WAIT_MS: one that never lets go is said so and gone ahead of,
    // because a lock nobody can take again is a run nobody can finish.
    const turn = settleWithin(entry.lock ?? Promise.resolve(), RUN_LOCK_WAIT_MS).then((stopped) => {
      if (stopped) diagnostics(entry.sessionId)?.degrade?.(`the run lock was held more than ${RUN_LOCK_WAIT_MS / 1000} s by an earlier step; this step goes ahead without it`)
      return fn()
    })
    entry.lock = turn.then(() => undefined, () => undefined)
    return turn
  }

  /**
   * One deliverable's claim files are read, changed and written by one call at
   * a time. Per deliverable rather than the run lock: a child writing claims
   * must not wait on another child's submission, and two claim writes to one
   * matrix in the same step must not both start from the same file.
   * @param {Record<string, any>} entry @param {string} deliverableId @param {() => Promise<any>} fn
   */
  const withDeliverableLock = (entry, deliverableId, fn) => {
    entry.deliverableLocks ??= new Map()
    const turn = (entry.deliverableLocks.get(deliverableId) ?? Promise.resolve()).then(fn, fn)
    entry.deliverableLocks.set(deliverableId, turn.then(() => undefined, () => undefined))
    return turn
  }

  /** The delegations of this run that have not settled.
   * @param {Record<string, any>} entry @returns {Record<string, any>[]} */
  const runningDelegations = (entry) => [...entry.delegations.values()].filter((delegation) => delegation.status === 'running')

  /**
   * The files a planned deliverable's contract declares, read off the
   * capability catalogue this runtime mounted.
   * @param {Record<string, any>} item @returns {{ path: string, required: boolean }[]}
   */
  const declaredOutputs = (item) => {
    const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
    return manifest?.produces?.find((/** @type {any} */ entry) => entry.contractKind === item.contractKind)?.outputs ?? []
  }

  /** Whether a deliverable has used every submission it may make, and holds no
   *  grant for one more. @param {Record<string, any>} entry @param {Record<string, any>} item */
  const submissionsSpent = (entry, item) => item.status !== 'accepted'
    && (entry.attempts.get(item.id) ?? 0) >= config.deliveryAttemptLimit
    && !revisionSubmissionGrantMatches(entry, item, entry.revisionSubmissionGrants.get(item.id))

  /** @param {string} id */
  const attemptsSpentAdvice = (id) => `交付物「${id}」的 ${config.deliveryAttemptLimit} 次提交已经用完，再委派一个子代理也无法提交。`
    + `它的文件留在 deliverables/${id}/ 里，会连同没有通过的核验项按「未核验」交付给读者——这不是失败。`
    + '不要为同一件事重新规划一个新交付物；把结论写给用户，本轮到此为止。'

  /** Whether a dependency is delivered even though it was never accepted: its
   *  submissions are spent, so it goes to the reader as it stands.
   *  @param {Record<string, any>} entry */
  const deliveredUnaccepted = (entry) => (/** @type {Record<string, any>} */ dependency) => submissionsSpent(entry, dependency)

  /** A pending dependency as the refusal names it.
   * @param {Record<string, any>} entry @param {{ id: string, status: string }} dependency */
  const describeDependency = (entry, dependency) => {
    const running = runningDelegations(entry).find((delegation) => delegation.deliverableId === dependency.id)
    if (running) return `${dependency.id}（子代理正在做，句柄 ${running.handle}）`
    const word = /** @type {Record<string, string>} */ (PLAN_ITEM_STATE_WORDS)[dependency.status] ?? dependency.status
    return `${dependency.id}（${word}）`
  }

  /**
   * Which deliverable a call is about, and whether this session may ask.
   * @param {Record<string, any>} call @param {unknown} deliverableId
   * @returns {{ refusal: { ok: false, code: string, issues: any[] } } | { refusal?: undefined, entry: Record<string, any>, binding: Record<string, any> | null, item: any }}
   */
  const resolveDeliverable = (call, deliverableId) => {
    const { entry, binding } = ownedSessionState(call.sessionId)
    if (binding && binding.deliverableId !== deliverableId) {
      return { refusal: { ok: false, code: 'deliverable_not_owned', issues: [issue('deliverable_not_owned', `此能力子代理只负责交付物「${binding.deliverableId}」。`)] } }
    }
    const item = entry.items.find((/** @type {any} */ candidate) => candidate.id === deliverableId)
    if (!item) return { refusal: { ok: false, code: 'deliverable_unknown', issues: [issue('deliverable_unknown', `计划里没有交付物「${deliverableId}」。`)] } }
    if (binding && item.childSessionId !== call.sessionId) {
      return { refusal: { ok: false, code: 'deliverable_not_owned', issues: [issue('deliverable_not_owned', '此能力子代理已不再是该交付物的当前负责人。')] } }
    }
    return { entry, binding, item }
  }

  /**
   * How many submissions this deliverable still has, as a check reports it.
   * @param {Record<string, any>} entry @param {Record<string, any>} item
   * @returns {{ used: number, limit: number, remaining: number }}
   */
  const attemptStanding = (entry, item) => {
    const used = Number(entry.attempts.get(item.id) ?? 0)
    const limit = Number(config.deliveryAttemptLimit)
    const granted = used >= limit && revisionSubmissionGrantMatches(entry, item, entry.revisionSubmissionGrants.get(item.id))
    return { used, limit, remaining: Math.max(0, limit - used) + (granted ? 1 : 0) }
  }

  return {
    ctx,
    config,
    name: options.name,
    now,
    state,
    childOwners,
    unattendedChildren,
    rootScopes,
    writersByRun,
    nativeChildOwners,
    nativeChildTimeouts,
    restrictTools: options.restrictTools,
    registerChildSection: options.registerChildSection,
    isMounted: () => mounted,
    disposeState: () => {
      mounted = false
      // The reviews this run was watching go on at the control plane and are recorded there; only the local look ends.
      for (const entry of state.values()) abortReviewWatchers(entry)
    },
    disposeRootScopes: () => {
      for (const scope of rootScopes.values()) {
        for (const dispose of [...scope.disposers, ...scope.fallback]) dispose()
        scope.lifetime?.()
      }
      rootScopes.clear()
    },
    sessionState,
    ownedSessionState,
    bindChildOwner,
    awaitOwnedSubagent,
    abandonStartedChild,
    withRunLock,
    withDeliverableLock,
    runningDelegations,
    store,
    diagnostics,
    declaredOutputs,
    submissionsSpent,
    attemptsSpentAdvice,
    deliveredUnaccepted,
    describeDependency,
    resolveDeliverable,
    attemptStanding,
  }
}
