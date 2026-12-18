/**
 * `evimed_delegate`, `evimed_await`, background delegation settlement, and
 * root wake-up for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/tools/delegation
 */

import { FILE_DELIVERABLE_KIND, canTransition, resolveContractKind } from '@evimed/domain'
import { defineTool, startSubagent, steerContext } from '@evimed/harness-port'
import { advancePlanItem } from '../../runMirror.mjs'
import {
  AWAIT_TIMEOUT_SECONDS,
  awaitSelection,
  buildDelegation,
  childReport,
  errorMessage,
  settleDelegation,
  submissionVerdict,
  unmetDependencies,
} from '../../runPolicy.mjs'
import { capSkillBodies } from '../../skillBodies.mjs'
import {
  DELEGATION_MAX_MS,
  cancellationReason,
  conversationCapsuleMethods,
  issue,
  readSkillBodies,
  refusal,
  settleWithin,
} from '../helpers.mjs'
import {
  delegationReceipt,
  putPlanIndex,
  putRunMirror,
  recordStartedSubagent,
  recordSubagent,
} from '../receipts.mjs'

/**
 * @param {ReturnType<import('../session.mjs').createRunContext>} rc
 * @param {{ childToolFilter: (manifest: any, contractKind: string) => string[] }} deps
 */
export function createDelegationTools(rc, { childToolFilter }) {
  const {
    ctx,
    config,
    name,
    sessionState,
    bindChildOwner,
    awaitOwnedSubagent,
    abandonStartedChild,
    withRunLock,
    runningDelegations,
    store,
    diagnostics,
    submissionsSpent,
    attemptsSpentAdvice,
    deliveredUnaccepted,
    describeDependency,
  } = rc

  /**
   * One delegation as `evimed_await` reports it (contract C6).
   * @param {Record<string, any>} entry @param {Record<string, any>} delegation
   */
  const delegationResult = (entry, delegation) => {
    const item = entry.runId === delegation.runId
      ? entry.items.find((/** @type {any} */ candidate) => candidate.id === delegation.deliverableId)
      : null
    const attempts = item ? Number(entry.attempts.get(item.id) ?? 0) : 0
    const summary = delegation.status === 'failed' && delegation.reason
      ? [delegation.reason, delegation.summary].filter(Boolean).join(' ')
      : delegation.summary
    return {
      handle: delegation.handle,
      deliverableId: delegation.deliverableId,
      childSessionId: delegation.childSessionId,
      status: delegation.status,
      ...(summary ? { summary } : {}),
      ...(delegation.unresolved ? { unresolved: delegation.unresolved } : {}),
      ...(delegation.failedSources ? { failedSources: delegation.failedSources } : {}),
      ...(item && attempts > 0 ? { submission: { attempts, verdict: submissionVerdict({ status: item.status, spent: submissionsSpent(entry, item) }) } } : {}),
      ...(delegation.next ? { next: delegation.next } : {}),
    }
  }

  /**
   * Hand settled results to a root that is not waiting for them.
   * @param {Record<string, any>} entry
   * @returns {void}
   */
  const wakeForSettlements = (entry) => {
    if (entry.rootActive || entry.completed || entry.wakeSuppressed) return
    if (runningDelegations(entry).length) return
    const unreported = [...entry.delegations.values()].filter((delegation) => delegation.runId === entry.runId && !delegation.reported)
    if (!unreported.length) return
    const agent = ctx.get('agents')?.get?.(entry.agentId)
    if (!agent) return
    const results = unreported.map((delegation) => delegationResult(entry, delegation))
    try {
      steerContext(agent, [
        '<evimed-run>',
        '你委派的子代理都已结束，下面是它们的结果（与 evimed_await 返回的相同）。汇总后把结论写给用户。',
        JSON.stringify({ results }, null, 2),
        '</evimed-run>',
      ].join('\n'), name)
      for (const delegation of unreported) delegation.reported = true
    } catch (error) {
      diagnostics(entry.sessionId)?.degrade?.(`waking the root for settled children failed: ${errorMessage(error)}`)
    }
  }

  /**
   * Close a delegation: its final status, what the child said, the time — and
   * the durable write that lets the control plane see it without waiting for
   * the parent's next tool call.
   * @param {Record<string, any>} entry @param {Record<string, any>} delegation
   * @param {'completed'|'failed'} status @param {Record<string, any>} [details]
   * @returns {Promise<null>}
   */
  const finishDelegation = async (entry, delegation, status, details = {}) => {
    Object.assign(delegation, details, { status, settledAt: new Date().toISOString() })
    if (entry.runId === delegation.runId) {
      await putPlanIndex(store(), entry)
      await putRunMirror(ctx, entry, config.bundleVersion)
      wakeForSettlements(entry)
    }
    return null
  }

  /**
   * One settled child, decided under the run lock. Returns the retry's run when
   * one was started, null when the delegation is finished.
   * @param {Record<string, any>} entry @param {Record<string, any>} delegation
   * @param {ReturnType<typeof import('@evimed/harness-port').toSubagentOutcome>} outcome @param {Record<string, any>} receipt
   * @param {{ request: any, injected: string[], signal: AbortSignal, parentAgentId: string }} context
   * @returns {Promise<any>}
   */
  const settleRound = async (entry, delegation, outcome, receipt, context) => {
    const { skillDigests = [], methods = [], receiptError } = receipt ?? {}
    recordSubagent(ctx, entry, delegation.deliverableId, {
      deliverableId: delegation.deliverableId,
      capability: delegation.capability,
      skills: context.injected,
      skillDigests,
      methods,
      ...(receiptError ? { receiptError } : {}),
      status: outcome.stopReason,
      childSessionId: outcome.childSessionId,
      handle: delegation.handle,
      ...(delegation.retried ? { retried: true } : {}),
    }, delegation.runId)
    const report = childReport(outcome)
    const item = entry.runId === delegation.runId
      ? entry.items.find((/** @type {any} */ candidate) => candidate.id === delegation.deliverableId)
      : null
    if (!item) {
      return finishDelegation(entry, delegation, 'failed', {
        ...report,
        reason: entry.runId === delegation.runId ? `交付物「${delegation.deliverableId}」已不在当前计划中。` : '本次运行已被后续运行取代，这个子代理随之取消。',
      })
    }
    item.childSessionId = outcome.childSessionId
    if (item.status === 'accepted') return finishDelegation(entry, delegation, 'completed', report)
    if (submissionsSpent(entry, item)) {
      return finishDelegation(entry, delegation, outcome.stopReason === 'completed' ? 'completed' : 'failed', { ...report, next: attemptsSpentAdvice(item.id) })
    }
    if (context.signal.aborted) {
      const reason = cancellationReason(context.signal)
      if (canTransition('planItem', item.status, 'fail')) {
        Object.assign(item, advancePlanItem(item, 'fail', { lastIssues: [issue('subagent_cancelled', reason)] }))
      }
      return finishDelegation(entry, delegation, 'failed', { ...report, reason })
    }
    const settlement = settleDelegation({ item, outcome, alreadyRetried: entry.redelegated.has(item.id) })
    if (settlement.action === 'settled') return finishDelegation(entry, delegation, 'completed', report)
    if (settlement.action === 'fail') {
      Object.assign(item, advancePlanItem(item, 'fail', { lastIssues: [issue('subagent_failed', settlement.reason)] }))
      return finishDelegation(entry, delegation, 'failed', { ...report, reason: settlement.reason })
    }
    entry.redelegated.add(item.id)
    let retry
    try {
      retry = await startSubagent(
        ctx,
        { ...context.request, prompt: `${context.request.prompt}\n\n## 上一次失败\n\n${settlement.reason}` },
        ctx.get('agents')?.get?.(context.parentAgentId),
        context.signal,
      )
    } catch (error) {
      Object.assign(item, advancePlanItem(item, 'fail', { lastIssues: [issue('subagent_failed', settlement.reason)] }))
      return finishDelegation(entry, delegation, 'failed', { ...report, reason: `${settlement.reason} 重派没有启动：${errorMessage(error)}` })
    }
    try {
      delegation.retried = true
      delegation.childSessionId = recordStartedSubagent(ctx, entry, item, context.injected, retry, { retried: true, handle: delegation.handle, skillDigests, methods }, delegation.runId)
      bindChildOwner(delegation.childSessionId, entry, item)
      await putPlanIndex(store(), entry)
      await putRunMirror(ctx, entry, config.bundleVersion)
    } catch (error) {
      abandonStartedChild(retry, delegation.abort, entry.sessionId, error)
      throw error
    }
    return retry
  }

  /**
   * Everything that follows a child's settlement, off the call that started it.
   * @param {Record<string, any>} entry @param {Record<string, any>} delegation @param {any} firstRun
   * @param {{ request: any, receipt: Promise<Record<string, any>>, injected: string[], signal: AbortSignal, parentAgentId: string }} context
   * @returns {Promise<void>}
   */
  const followDelegation = async (entry, delegation, firstRun, context) => {
    let run = firstRun
    try {
      for (;;) {
        const outcome = await awaitOwnedSubagent(run, delegation.childSessionId, entry.sessionId)
        const receipt = await context.receipt
        const retry = await withRunLock(entry, () => settleRound(entry, delegation, outcome, receipt, context))
        if (!retry) return
        run = retry
      }
    } catch (error) {
      await withRunLock(entry, () => finishDelegation(entry, delegation, 'failed', { reason: `子代理的结算没有完成：${errorMessage(error)}` }))
    }
  }

  async function createDelegateTool() {
    return defineTool({
      name: 'evimed_delegate',
      description: [
        '把一件交付物委派给能力目录中的一项能力：启动一个子代理后立即返回句柄（handle），不等它完成；用 evimed_await 取回结果。',
        '默认不用它：一件交付物就在这次对话里做完。值得委派的只有两种情况——同时有多件互相独立的活可以并行，或者一段附带工作会带回大量你不会再用的内容。',
        '子代理带着该能力的技能正文、工具集与人设启动，把文件写进 deliverables/<交付物 id>/ 并自行提交。互不依赖的交付物可以一起委派，它们会同时进行。',
        '它依赖的交付物还没有交付时，委派会被拒绝，并告诉你还差哪一件。',
        '委派前不要替子代理检索、读取来源或预写交付文件；需要证据时，让同一个子代理完成完整证据链。',
      ].join(' '),
      parameters: {
        deliverableId: { type: 'string', required: true, description: '计划中的交付物 id。' },
        brief: { type: 'string', description: '交给子代理的题面摘录；留空则使用本次运行的题面。' },
        inputs: { type: 'object', additionalProperties: true, description: '能力清单声明的输入参数。' },
      },
      concurrencySafe: true,
      async execute(args, call) {
        const entry = sessionState(call.sessionId)
        return withRunLock(entry, async () => {
          const item = entry.items.find((/** @type {any} */ candidate) => candidate.id === args.deliverableId)
          if (!item) return refusal('deliverable_unknown', `计划里没有交付物「${args.deliverableId}」。`)
          if (item.status === 'accepted') return refusal('deliverable_already_accepted', `交付物「${item.id}」已经通过，不需要再委派。`)
          if (item.status === 'failed') {
            return refusal('deliverable_failed', `交付物「${item.id}」的分工已经连续失败，不会再自动委派。修订计划换一种做法，或者自己把这件做完。`)
          }
          const working = runningDelegations(entry).find((delegation) => delegation.deliverableId === item.id)
          if (working) {
            return refusal('deliverable_already_delegated', `交付物「${item.id}」的子代理（句柄 ${working.handle}）还在工作；用 evimed_await 等它的结果，不要再委派一次。`)
          }
          if (submissionsSpent(entry, item)) return refusal('deliverable_attempts_spent', attemptsSpentAdvice(item.id))
          const unmet = unmetDependencies(item, entry.items, deliveredUnaccepted(entry))
          if (unmet.length) {
            return refusal('deliverable_dependency_pending', `交付物「${item.id}」依赖的 ${unmet.map((dependency) => describeDependency(entry, dependency)).join('、')} 还没有交付。`
              + '等它们交付后再委派这一件；正在运行的可以用 evimed_await 等待。')
          }
          const concurrent = runningDelegations(entry).length
          if (entry.limits.maxConcurrentChildren > 0 && concurrent >= entry.limits.maxConcurrentChildren) {
            return refusal('delegation_concurrency_limit', `已有 ${concurrent} 个子代理在运行，达到本部署同时运行的上限 ${entry.limits.maxConcurrentChildren}。`
              + '用 evimed_await{mode:"any"} 等其中一个结束，再委派这一件。')
          }
          if (item.contractKind === FILE_DELIVERABLE_KIND) {
            return refusal('capability_unknown', `交付物「${item.id}」是普通文件，没有可委派的专业能力：自己写进 deliverables/${item.id}/，再用 evimed_submit_deliverable 提交。`)
          }
          const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
          if (!manifest) return refusal('capability_unknown', `能力目录里没有「${item.capability}」。`)
          if (manifest.visibility === 'internal') {
            return refusal('capability_background_only', 'This capability is managed by its background workflow; use the Sources page to adjust or retry source understanding.')
          }
          const kind = resolveContractKind(manifest, item.contractKind)
          if (!kind.ok) return refusal(kind.code, kind.message)

          const skillBodies = await readSkillBodies(ctx, config.skillsDir, manifest)
          const method = capSkillBodies(skillBodies, { skillsDir: config.skillsDir })
          const request = buildDelegation({
            runId: entry.runId,
            sessionId: entry.sessionId,
            manifest,
            item,
            briefExcerpt: String(args.brief ?? entry.briefText ?? ''),
            skillBodies: method.inline,
            deferredSections: method.deferred,
            skillsDir: config.skillsDir,
            capsuleMethods: conversationCapsuleMethods(ctx, entry.sessionId),
            inputs: args.inputs ?? {},
            toolFilter: childToolFilter(manifest, kind.contractKind),
            memoryText: entry.memoryText ?? null,
            knowledgeEntries: Number(entry.knowledgeEntries ?? 0),
          })
          const injected = skillBodies.map((skill) => skill.name)
          const abort = new AbortController()
          const signal = AbortSignal.any([call.signal, abort.signal])
          let run
          try {
            run = await startSubagent(ctx, request, ctx.get('agents')?.get?.(call.agentId), signal)
          } catch (error) {
            return refusal('subagent_start_failed', `分工没有启动：${errorMessage(error)}`)
          }
          /** @type {Record<string, any>} */
          let delegation
          try {
            const runId = entry.runId
            const sequence = [...entry.delegations.values()].filter((earlier) => earlier.deliverableId === item.id).length + 1
            const handle = `${item.id}#${sequence}`
            const childSessionId = recordStartedSubagent(ctx, entry, item, injected, run, { handle }, runId)
            bindChildOwner(childSessionId, entry, item)
            entry.budget.children += 1
            Object.assign(item, advancePlanItem(item, 'delegate'))
            delegation = {
              handle,
              runId,
              deliverableId: item.id,
              capability: item.capability,
              childSessionId,
              status: 'running',
              startedAt: new Date().toISOString(),
              abort,
              reported: false,
              retried: false,
            }
            entry.delegations.set(handle, delegation)
            const receipt = delegationReceipt(ctx, runId, item.id, skillBodies, childSessionId, conversationCapsuleMethods(ctx, entry.sessionId))
            const limit = setTimeout(() => abort.abort(new Error(`子代理超过 ${DELEGATION_MAX_MS / 3_600_000} 小时仍未结束`)), DELEGATION_MAX_MS)
            limit.unref?.()
            delegation.settled = followDelegation(entry, delegation, run, { request, receipt, injected, signal, parentAgentId: call.agentId }).finally(() => clearTimeout(limit))
          } catch (error) {
            abandonStartedChild(run, abort, entry.sessionId, error)
            throw error
          }
          await putPlanIndex(store(), entry)
          await putRunMirror(ctx, entry, config.bundleVersion)
          return { ok: true, data: { handle: delegation.handle, deliverableId: item.id, childSessionId: delegation.childSessionId, status: 'started' } }
        })
      },
    })
  }

  async function createAwaitTool() {
    return defineTool({
      name: 'evimed_await',
      description: [
        '等待已委派的子代理并取回结果：每个句柄的状态（completed / failed / running）、子代理的总结与提交情况。',
        'mode=all 等全部结束（默认），mode=any 等任意一个结束；省略 handles 时，等本次运行里还没取回过结果的子代理。',
        'timeoutSeconds 可限定最长等待时间，到时仍在运行的标为 running。',
      ].join(' '),
      parameters: {
        handles: { type: 'array', items: { type: 'string' }, description: 'evimed_delegate 返回的句柄；省略则按上面的规则选择。' },
        mode: { type: 'string', enum: ['all', 'any'], description: 'all（默认）或 any。' },
        timeoutSeconds: { type: 'number', description: `最多等待的秒数，${AWAIT_TIMEOUT_SECONDS.min}–${AWAIT_TIMEOUT_SECONDS.max}；省略则最多等 ${AWAIT_TIMEOUT_SECONDS.max} 秒。` },
      },
      concurrencySafe: true,
      async execute(args, call) {
        const entry = sessionState(call.sessionId)
        const all = [...entry.delegations.values()]
        const requested = Array.isArray(args.handles) ? args.handles.map((handle) => String(handle)) : null
        if (requested) {
          const unknown = requested.filter((handle) => !entry.delegations.has(handle))
          if (unknown.length) {
            return refusal('delegation_handle_unknown', `本次运行没有这些句柄：${unknown.join('、')}。本次运行的句柄：${all.map((delegation) => delegation.handle).join('、') || '（还没有委派过）'}。`)
          }
        }
        const selected = requested ? requested.map((handle) => entry.delegations.get(handle)) : awaitSelection(all)
        if (!selected.length) return { ok: true, data: { results: [], note: '本次运行还没有委派过子代理。' } }
        const mode = args.mode === 'any' ? 'any' : 'all'
        const seconds = Number(args.timeoutSeconds)
        const timeoutMs = Number.isFinite(seconds) && seconds > 0
          ? Math.min(Math.max(seconds, AWAIT_TIMEOUT_SECONDS.min), AWAIT_TIMEOUT_SECONDS.max) * 1000
          : AWAIT_TIMEOUT_SECONDS.max * 1000
        const running = selected.filter((delegation) => delegation.status === 'running')
        const satisfied = !running.length || (mode === 'any' && running.length < selected.length)
        const waitedOut = satisfied
          ? false
          : await settleWithin(
            mode === 'all' ? Promise.all(running.map((delegation) => delegation.settled)) : Promise.race(running.map((delegation) => delegation.settled)),
            timeoutMs,
            call.signal,
          )
        const results = selected.map((delegation) => delegationResult(entry, delegation))
        for (const delegation of selected) if (delegation.status !== 'running') delegation.reported = true
        return { ok: true, data: { results, ...(waitedOut ? { timedOut: true } : {}) } }
      },
    })
  }

  return {
    createDelegateTool,
    createAwaitTool,
    wakeForSettlements,
  }
}
