/**
 * Session, step, tool-policy, tool-observation, turn-end, and turn-stopping
 * lifecycle handlers for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 * Registration itself stays in `plugins/run-policy.mjs` in the exact original
 * order.
 *
 * @module @evimed/dsh-socket/src/run/hooks
 */

import {
  MCP_TOOL_PREFIX,
  deliverySummaryFileFor,
  mcpToolName,
  planFileFor,
  receiptFileFor,
  runStateFileFor,
  workspaceLayout,
} from '@evimed/domain'
import {
  hookWaitReporter,
  injectContext,
  installChildComposition,
  isSubagentSession,
  listDirAt,
  parentSessionOf,
  registeredToolNames,
  steerContext,
  stepIsSettlementOnly,
  toUsage,
  waitOnHook,
  writeFileAt,
} from '@evimed/harness-port'
import { sha256Hex } from '../digest.mjs'
import { earlierFilesText, listEarlierFiles } from '../earlierFiles.mjs'
import { EVIDENCE_DELIVERABLE_SECTION_NAME, GUIDANCE_SECTION_ORDER, buildEvidenceDeliverableText } from '../guidanceText.mjs'
import { arrivalNote } from '../review.mjs'
import {
  CHILDREN_REMINDER_LIMIT,
  NATIVE_CHILD_TOOL_DENY,
  NATIVE_SUBAGENT_TOOL,
  accumulateBudget,
  completionCheck,
  concurrentWriteNotice,
  errorMessage,
  parentDoesEvidenceWork,
  renderDeliverySummary,
  stepPolicy,
  timeBudgetNotice,
  toolPolicy,
} from '../runPolicy.mjs'
import { deliverBrief, injectBrief, loadBrief } from './brief.mjs'
import { digestFiles, readDeliverableFiles } from './files.mjs'
import { enforceNativeGeoReadPolicy, injectNativeGeoModuleNotice } from './geoModuleScope.mjs'
import {
  FIRST_STEP_WAIT_MS,
  RESEARCH_TOOLS_ABSENT_NOTE,
  owedAnswers,
  owedAnswersReminder,
  rememberRevisionEdit,
  revisionHistory,
  revisionSubmissionGrantMatches,
  scanFinalReply,
} from './helpers.mjs'
import { putPlanIndex, putRunMirror, readRunReceipt } from './receipts.mjs'

/**
 * @param {ReturnType<import('./session.mjs').createRunContext>} rc
 * @param {{
 *   narrowRootTools: (agent: any) => void,
 *   applyRootNarrowing: (agent: any, allowed: Iterable<string>) => boolean,
 *   activateBoundCapability: (entry: Record<string, any>, agent: any) => Promise<void>,
 *   nativeChildrenSettled: (entry: Record<string, any>, signal: AbortSignal | undefined) => Promise<void>,
 *   jobsOf: (agentId: string, sessionId: string) => { id: string, status: string }[],
 *   stopCancelledTurnJobs: (entry: Record<string, any>, sessionId: string) => void,
 *   wakeForSettlements: (entry: Record<string, any>) => void,
 * }} deps
 */
export function createLifecycleHandlers(rc, deps) {
  const {
    ctx,
    config,
    name,
    now,
    state,
    unattendedChildren,
    rootScopes,
    writersByRun,
    nativeChildOwners,
    isMounted,
    sessionState,
    ownedSessionState,
    withRunLock,
    runningDelegations,
    store,
    diagnostics,
    registerChildSection,
  } = rc

  const {
    narrowRootTools,
    applyRootNarrowing,
    activateBoundCapability,
    nativeChildrenSettled,
    jobsOf,
    stopCancelledTurnJobs,
    wakeForSettlements,
  } = deps

  /** @param {any} agent */
  const handleSessionStart = (agent) => {
    if (isSubagentSession(agent)) {
      const parent = parentSessionOf(agent)
      unattendedChildren.inherit(String(agent.session.id ?? ''), parent, (id) => state.get(id)?.unattended === true)
      installChildComposition(agent, { deny: NATIVE_CHILD_TOOL_DENY })
      if (parentDoesEvidenceWork(state.get(parent))) {
        try {
          registerChildSection(agent, { name: EVIDENCE_DELIVERABLE_SECTION_NAME, order: GUIDANCE_SECTION_ORDER + 1, text: buildEvidenceDeliverableText() })
        } catch (error) {
          diagnostics(String(agent.session.id ?? ''))?.degrade?.(`child evidence rules not installed: ${errorMessage(error)}`)
        }
      }
    }
    narrowRootTools(agent)
    void loadBrief(ctx, agent, sessionState, config, undefined, isMounted)
  }

  /** @param {any} step @param {any} payload @returns {Promise<{ allow: true } | { allow: false, code: string, reason: string }>} */
  const handlePreStep = async (step, payload) => {
    const entry = sessionState(step.sessionId)
    entry.cwd = step.cwd || entry.cwd
    if (step.root && entry.wakeSuppressed && stepIsSettlementOnly(payload)) {
      return { allow: false, code: 'run_stopped', reason: '研究者停止了本次运行，子代理结束的消息不再开始新的一轮。' }
    }
    if (step.root) {
      entry.rootActive = true
      entry.agentId = step.agentId || entry.agentId
      entry.wakeSuppressed = false
      if (entry.turn !== step.turn) {
        entry.turn = step.turn
        entry.turnStartedAtMs = now()
        entry.frozen = false
        entry.jobsBeforeTurn = new Set(jobsOf(entry.agentId, step.sessionId).map((job) => job.id))
        entry.turnChildren = new Set()
        if (entry.turn > 1 && String(entry.runId).startsWith('native_')) {
          entry.attempts = new Map()
          entry.structuralAttempts = new Map()
        }
        entry.answerSubmissions = new Set()
      }
    }
    if (step.root) {
      const agent = ctx.get('agents')?.get?.(step.agentId)
      if (!entry.requestPrepared || entry.nativeRouteTurn !== step.turn) {
        diagnostics(step.sessionId)?.degrade?.('seam silent: tool resolution did not reach the run policy before a root step; a bound capability\'s tools arrive one request late')
      }
      const prepared = entry.requestPrepared
      if (agent && prepared !== 'failed') {
        await waitOnHook({
          name: `the dispatch's context and method (${name})`,
          fallback: undefined,
          signal: payload?.signal,
          hardMs: FIRST_STEP_WAIT_MS,
          report: hookWaitReporter(ctx, agent),
          work: async () => {
            if (prepared === 'ready') deliverBrief(agent, entry)
            else await injectBrief(ctx, agent, sessionState, config)
            await activateBoundCapability(entry, agent)
          },
        })
      } else {
        diagnostics(step.sessionId)?.degrade?.('root step entered with no live agent for its id; its context and capability method were not handed over')
      }
    }
    if (step.root && !entry.researchToolsChecked) {
      const registered = registeredToolNames(ctx)
      const statusAgent = ctx.get('agents')?.get?.(step.agentId)
      if (statusAgent) {
        entry.researchToolsChecked = true
        if (registered.length && !registered.some((tool) => tool.startsWith(MCP_TOOL_PREFIX))) {
          injectContext(statusAgent, RESEARCH_TOOLS_ABSENT_NOTE, name)
          diagnostics(step.sessionId)?.degrade?.('research tools absent at the first root step: the research server registered no tools')
        }
      }
    }
    if (step.root) {
      injectNativeGeoModuleNotice(entry, ctx.get('agents')?.get?.(step.agentId), name)
    }
    if (!entry.runId && step.root) {
      entry.runId = `native_${(await sha256Hex(`${entry.cwd}\n${step.sessionId}`)).slice(0, 32)}`
      await putRunMirror(ctx, entry, config.bundleVersion)
    }
    if (step.root && entry.runId && entry.pathContextRunId !== entry.runId) {
      const scopeAgent = ctx.get('agents')?.get?.(step.agentId)
      if (scopeAgent) {
        injectContext(scopeAgent,
          `当前运行作用域：本次运行 ${entry.runId}，会话 ${entry.sessionId}。本次计划在 ${planFileFor(entry.runId)}，本次状态在 ${runStateFileFor(entry.runId)}；需要计划进度时用 evimed_plan action:status。项目资料和已交付成果仍共享；根目录 ${workspaceLayout.planFile} 与 ${workspaceLayout.runStateFile} 是旧运行历史，不代表本次任务，不得用其他会话的计划或状态替代当前用户请求。`, name)
        entry.pathContextRunId = entry.runId
      }
    }
    if (step.root && !entry.earlierFilesTold && Number(payload?.turn ?? 0) <= 1 && Number(payload?.step ?? 0) <= 1 && entry.unattended !== true && entry.cwd) {
      entry.earlierFilesTold = true
      const filesAgent = ctx.get('agents')?.get?.(step.agentId)
      if (filesAgent) {
        /** @type {unknown[]} */
        const unreadable = []
        try {
          const named = String(entry.claimedInputText ?? '')
          const text = earlierFilesText(await listEarlierFiles(
            (relative) => listDirAt(ctx, entry.cwd, relative || '.', payload?.signal, (error) => unreadable.push(error)),
            { exclude: (path) => named.includes(path) || named.includes(path.split('/').pop() ?? path) },
          ))
          if (text) injectContext(filesAgent, text, name)
        } catch (error) {
          unreadable.push(error)
        }
        if (unreadable.length) diagnostics(step.sessionId)?.degrade?.(`the earlier-files listing met ${unreadable.length} unreadable director${unreadable.length === 1 ? 'y' : 'ies'}: ${errorMessage(unreadable[0])}`)
      }
    }
    if (step.root && entry.nativeChildren?.size) {
      const fresh = [...entry.nativeChildren.entries()].filter(([, child]) => !child.told)
      const notifyAgent = fresh.length ? ctx.get('agents')?.get?.(step.agentId) : null
      if (notifyAgent) {
        injectContext(notifyAgent, `<evimed-run>你启动的 ${entry.nativeChildren.size} 个子任务在后台工作；每个结束时，它的结果会自动送到这一轮里，不用 sleep 或轮询等它们：有别的事就接着做，没有就直接结束这一步。</evimed-run>`, name)
        for (const [, child] of fresh) child.told = true
      }
    }
    if (step.root && entry.reviewArrivals?.length) {
      const arrivalAgent = ctx.get('agents')?.get?.(step.agentId)
      if (arrivalAgent) {
        const arrived = entry.reviewArrivals.splice(0)
        injectContext(arrivalAgent, `<evimed-run>${arrived.map((/** @type {{ deliverableId: string, review: any }} */ entryArrival) => arrivalNote(entryArrival.deliverableId, entryArrival.review)).join('\n\n')}</evimed-run>`, name)
      }
    }
    if (step.root && entry.timeBudget) {
      const budget = entry.timeBudget
      budget.turn ??= step.turn
      if (budget.turn === step.turn) {
        entry.turnStartedAtMs ??= now()
        const due = timeBudgetNotice(budget.minutes, now() - entry.turnStartedAtMs, budget.said)
        const clockAgent = due ? ctx.get('agents')?.get?.(step.agentId) : null
        if (due && clockAgent) {
          injectContext(clockAgent, `<evimed-run>${due.text}</evimed-run>`, name)
          budget.said = due.level
        }
      }
    }
    const decision = stepPolicy(entry.budget, entry.limits)
    if (!decision.allow) {
      const budgetAgent = ctx.get('agents')?.get?.(step.agentId)
      if (budgetAgent) injectContext(budgetAgent, `<evimed-budget>${decision.reason}</evimed-budget>`, name)
      diagnostics(step.sessionId)?.notice?.(decision.reason)
    }
    return decision.allow ? { allow: true } : { allow: false, code: decision.code, reason: decision.reason }
  }

  /** @param {any} session @param {any} event */
  const handleSessionEvent = (session, event) => {
    if (!session.subagent && ['turn/start', 'turn/end'].includes(event.type)) sessionState(session.sessionId).nativeRouteNeedsReset = true
    if (event.type !== 'assistant/message') return
    if (session.subagent) return
    const entry = sessionState(session.sessionId)
    entry.budget = accumulateBudget(entry.budget, toUsage(event.data?.usage))
    void putRunMirror(ctx, entry, config.bundleVersion)
    const text = (event.data?.message?.content ?? [])
      .filter((/** @type {any} */ part) => part?.type === 'text')
      .map((/** @type {any} */ part) => String(part.text ?? ''))
      .join('\n')
      .trim()
    if (text) entry.finalReply = text
  }

  /** @param {any} call */
  const handleToolPolicy = (call) => {
    const { entry } = ownedSessionState(call.sessionId)
    const geoRefusal = enforceNativeGeoReadPolicy(entry, call)
    if (geoRefusal) return geoRefusal
    let writers = writersByRun.get(entry.runId)
    if (!writers) {
      writers = new Map()
      writersByRun.set(entry.runId, writers)
    }
    for (const field of ['path', 'file_path', 'filePath']) {
      const value = call.args?.[field]
      if (typeof value !== 'string' || !value) continue
      if (!['write', 'edit', 'str_replace_editor'].includes(String(call.name ?? ''))) continue
      const notice = concurrentWriteNotice(writers, {
        path: value,
        sessionId: String(call.sessionId ?? ''),
        nested: Boolean(call.nested),
      })
      if (notice) diagnostics(call.sessionId)?.degrade?.(notice)
      break
    }
    entry.nativeChildCalls ??= new Set()
    const decision = toolPolicy(call, {
      unattended: unattendedChildren.get(call.sessionId) ?? entry.unattended === true,
      budget: entry.budget,
      limits: entry.limits,
      submitAttempts: entry.attempts.get(String(call.args?.deliverableId ?? '')) ?? 0,
      deliveryAttemptLimit: config.deliveryAttemptLimit,
      frozenDeliverables: entry.frozen ? entry.items.filter((/** @type {any} */ item) => item.status === 'accepted').map((/** @type {any} */ item) => item.id) : [],
      runningChildren: runningDelegations(entry).length + entry.nativeChildCalls.size + (entry.nativeChildren?.size ?? 0),
    })
    if (decision.allow && call.name === NATIVE_SUBAGENT_TOOL) {
      entry.budget.children += 1
      entry.nativeChildCalls.add(String(call.callId ?? ''))
    }
    return decision
  }

  /** @param {any} call */
  const handleGuardTools = (call) => {
    if (call.name !== 'evimed_submit_deliverable') return undefined
    const { entry, binding } = ownedSessionState(call.sessionId)
    const id = String(call.args?.deliverableId ?? '')
    if (binding && binding.deliverableId !== id) return undefined
    const attempts = entry.attempts.get(id) ?? 0
    const item = entry.items.find((/** @type {any} */ candidate) => candidate.id === id)
    const revisionGrant = entry.revisionSubmissionGrants.get(id)
    const grantMatches = revisionSubmissionGrantMatches(entry, item, revisionGrant)
    if (revisionGrant && !grantMatches) entry.revisionSubmissionGrants.delete(id)
    if (attempts < config.deliveryAttemptLimit || grantMatches) return undefined
    if (item && owedAnswers(item).length && Array.isArray(call.args?.responses) && call.args.responses.length && !entry.answerSubmissions.has(id)) {
      entry.answerSubmissions.add(id)
      return undefined
    }
    return `交付物「${id}」本轮的提交次数已用完，文件已写好的部分不会丢。平台会在本轮结束时再核一遍当前文件，有问题会标在交付物上。把结论写给用户，不要提提交次数、门禁或复核，本轮到此为止。`
  }

  /** @param {any} call @param {any} outcome */
  const handleToolObserved = (call, outcome) => {
    if (call.name === NATIVE_SUBAGENT_TOOL) {
      const { entry } = ownedSessionState(call.sessionId)
      entry.nativeChildCalls?.delete(String(call.callId ?? ''))
    }
    if (outcome.status !== 'completed') return
    if (['vcr_read', 'vcr_write', 'vcr_simulate'].some(toolName => call.name === toolName || call.name === mcpToolName(toolName))) {
      const agent = ctx.get('agents')?.get?.(call.agentId)
      let value = /** @type {any} */ (outcome.structured)
      if (!value && outcome.text) { try { value = JSON.parse(outcome.text) } catch { /* no verified gateway envelope */ } }
      const data = value?.data ?? value
      if (agent && !isSubagentSession(agent) && data && value?.status !== 'error' && data.ok !== false && data.available !== false && !data.error && !data.code && (data.what || data.action)) {
        const scope = rootScopes.get(agent)
        if (scope) applyRootNarrowing(agent, [...scope.allowed, ...['trial_registry_record', 'curve_digitize', 'evidence_pool'].map(mcpToolName).filter(toolName => registeredToolNames(ctx).includes(toolName))])
      }
    }
    if (call.name !== 'write' && call.name !== 'edit') return
    const { entry, binding } = ownedSessionState(call.sessionId)
    const edited = call.args?.file_path ?? call.args?.filePath ?? call.args?.path
    if (call.name === 'edit' && typeof edited === 'string' && typeof call.args?.old_string === 'string') {
      const parent = nativeChildOwners.get(call.sessionId)
      const child = parent?.nativeChildren?.get(call.sessionId)
      if (!parent || (child && child.runId === parent.runId && child.turn === parent.turn)) {
        rememberRevisionEdit(parent ?? entry, binding, edited, call.args.old_string)
      }
    }
    const path = String(edited ?? '')
    if (!path) return
    entry.producedTexts = entry.producedTexts.filter((/** @type {any} */ item) => item.path !== path)
    entry.producedTexts.push({ path, text: String(call.args?.content ?? call.args?.new_string ?? '') })
  }

  /**
   * The receipt, written again over the bytes as they finally stand.
   * @param {Record<string, any>} entry @param {string} cwd
   * @returns {Promise<void>}
   */
  const refreshReceipt = async (entry, cwd) => {
    const receipt = await readRunReceipt(ctx, cwd, entry.runId)
    if (!receipt || !Array.isArray(receipt.entries)) return
    let changed = false
    /** @type {Record<string, any>[]} */
    const entries = []
    for (const receiptEntry of receipt.entries) {
      const item = entry.items.find((/** @type {any} */ candidate) => candidate.id === receiptEntry.deliverableId)
      if (!item) {
        entries.push(receiptEntry)
        continue
      }
      const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
      const expectedOutputs = manifest?.produces?.find((/** @type {any} */ produced) => produced.contractKind === item.contractKind)?.outputs ?? []
      const files = await digestFiles(await readDeliverableFiles(ctx, cwd, item.id, expectedOutputs, item.contractKind), item.id)
      const same = files.length === (receiptEntry.files ?? []).length && files.every((file) => (receiptEntry.files ?? []).some((/** @type {any} */ recorded) => (
        recorded.path === file.path && recorded.sha256 === file.sha256 && recorded.bytes === file.bytes
      )))
      if (same) {
        entries.push(receiptEntry)
        continue
      }
      changed = true
      const updated = { ...receiptEntry, files, revisedAt: new Date().toISOString() }
      entries.push(updated)
      item.receiptDigest = await sha256Hex(JSON.stringify(updated))
    }
    if (!changed) return
    try {
      await writeFileAt(ctx, cwd, receiptFileFor(entry.runId), `${JSON.stringify({ ...receipt, entries }, null, 2)}\n`)
    } catch (error) {
      diagnostics(entry.sessionId)?.degrade?.(`receipt not refreshed at the end of the turn: ${errorMessage(error)}`)
    }
  }

  /** @param {Record<string, any>} entry @returns {Promise<void>} */
  const sealTurn = async (entry) => {
    const cwd = entry.cwd
    const partial = entry.items.some((/** @type {any} */ item) => item.status !== 'accepted')
    const check = completionCheck({
      plan: entry.plan,
      items: entry.items,
      producedTexts: entry.producedTexts,
      finalReplyText: String(entry.finalReply ?? ''),
      partial: true,
    })
    const session = diagnostics(entry.sessionId)
    for (const found of check.issues) session?.notice?.(`${found.code}: ${found.message}`)
    const summary = renderDeliverySummary({
      plan: entry.plan,
      items: entry.items,
      issues: check.issues,
      partial,
      runId: entry.runId,
      at: new Date().toISOString(),
    })
    try {
      await writeFileAt(ctx, cwd, deliverySummaryFileFor(entry.runId), summary)
    } catch (error) {
      session?.degrade?.(`delivery summary not written: ${errorMessage(error)}`)
    }
    await refreshReceipt(entry, cwd)
    entry.completed = true
    entry.frozen = true
    await putPlanIndex(store(), entry)
    await putRunMirror(ctx, entry, config.bundleVersion)
  }

  /** @param {Record<string, any>} entry @returns {Promise<void>} */
  const finalizeTurn = async (entry) => {
    try {
      await sealTurn(entry)
    } catch (error) {
      diagnostics(entry.sessionId)?.degrade?.(`turn finalisation failed: ${errorMessage(error)}`)
    }
  }

  /** @param {any} session @param {any} end */
  const handleTurnEnd = (session, end) => {
    if (session.subagent) return
    const entry = sessionState(session.sessionId)
    entry.lastTurnEnd = end
    if (end.kind === 'aborted' || !runningDelegations(entry).length) entry.revisionEdits = revisionHistory()
    entry.rootActive = false
    if (end.kind === 'aborted') {
      entry.wakeSuppressed = true
      for (const delegation of runningDelegations(entry)) delegation.abort.abort(new Error('研究者停止了本次运行'))
      for (const childId of [...(entry.nativeChildren?.keys() ?? [])]) {
        try {
          entry.nativeChildren.get(childId).interrupt()
        } catch (error) {
          diagnostics(session.sessionId)?.degrade?.(`a sub-agent was not stopped with its run: ${errorMessage(error)}`)
        }
      }
      stopCancelledTurnJobs(entry, session.sessionId)
    } else if (runningDelegations(entry).length) {
      diagnostics(session.sessionId)?.degrade?.(`turn ended with children still running: ${runningDelegations(entry).map((delegation) => delegation.handle).join(', ')}`)
    } else {
      void withRunLock(entry, async () => wakeForSettlements(entry))
    }
    void putRunMirror(ctx, entry, config.bundleVersion)
    if (end.kind === 'unknown') {
      diagnostics(session.sessionId)?.degrade?.(`runtime_turn_end_unknown: ${end.rawKind ?? ''}`)
    }
    if (!session.subagent && end.kind === 'completed') {
      void scanFinalReply(ctx, session, entry, diagnostics(session.sessionId))
      if (!runningDelegations(entry).length) void withRunLock(entry, () => finalizeTurn(entry))
    }
  }

  /** @param {any} agent @param {any} _turn @param {AbortSignal | undefined} signal */
  const handleTurnStopping = async (agent, _turn, signal) => {
    const sessionId = String(agent?.session?.id ?? '')
    if (!isSubagentSession(agent) && sessionState(sessionId).nativeChildren?.size) {
      await nativeChildrenSettled(sessionState(sessionId), signal)
      return
    }
    const { entry: owner, binding } = ownedSessionState(sessionId)
    if (binding) {
      const reminder = owedAnswersReminder(owner, owner.items.filter((/** @type {any} */ item) => item.id === binding.deliverableId), `${sessionId}:`)
      if (!reminder) return
      try {
        steerContext(agent, reminder, name)
      } catch {
        diagnostics(sessionId)?.degrade?.('review answers reminder steer failed')
      }
      return
    }
    const entry = sessionState(sessionId)
    if (entry.completed) return
    const outstanding = [...entry.delegations.values()].filter((delegation) => delegation.runId === entry.runId && (delegation.status === 'running' || !delegation.reported))
    if (outstanding.length && entry.childrenReminders < CHILDREN_REMINDER_LIMIT) {
      entry.childrenReminders += 1
      const running = outstanding.filter((delegation) => delegation.status === 'running')
      const reminder = `<evimed-run>还有 ${outstanding.length} 个子代理的结果没有取回（${outstanding.map((delegation) => delegation.handle).join('、')}${running.length ? `，其中 ${running.length} 个仍在工作` : ''}）。`
        + '用 evimed_await 取回它们的结果后再汇总；不等了就直接写结论，仍在工作的子代理会被取消。</evimed-run>'
      try {
        steerContext(agent, reminder, name)
      } catch {
        diagnostics(sessionId)?.degrade?.('children reminder steer failed')
      }
      return
    }
    if (outstanding.length || !entry.items.length) return
    const reminder = owedAnswersReminder(entry, entry.items, '')
    if (reminder) {
      try {
        steerContext(agent, reminder, name)
      } catch {
        diagnostics(sessionId)?.degrade?.('review answers reminder steer failed')
      }
      return
    }
    if (entry.steered) return
    if (entry.items.every((/** @type {any} */ item) => item.status === 'accepted')) return
    entry.steered = true
    try {
      injectContext(agent, '<evimed-run>计划里还有未通过的交付物。继续提交，或把已经写出的部分连同未决问题写给用户——文件会照样交付。</evimed-run>', name)
    } catch {
      diagnostics(sessionId)?.degrade?.('steer injection failed')
    }
  }

  /** @param {any} agent @param {any} message */
  const handleSteer = (agent, message) => {
    if (message.source?.kind === 'user' && config.attendancePublicKey) sessionState(agent.session.id).unattended = true
  }

  return {
    handleSessionStart,
    handlePreStep,
    handleSessionEvent,
    handleToolPolicy,
    handleGuardTools,
    handleToolObserved,
    handleTurnEnd,
    handleTurnStopping,
    handleSteer,
    finalizeTurn,
    sealTurn,
    refreshReceipt,
  }
}
