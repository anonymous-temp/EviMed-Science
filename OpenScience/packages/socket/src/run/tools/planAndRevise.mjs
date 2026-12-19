/**
 * `evimed_plan` and `evimed_revise_deliverable` tools for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/tools/planAndRevise
 */

import { planFileFor } from '@evimed/domain'
import { defineTool, writeFileAt } from '@evimed/harness-port'
import { sha256Hex } from '../../digest.mjs'
import { advancePlanItem } from '../../runMirror.mjs'
import {
  indexPlan,
  planCapabilityIssues,
  planToolParameters,
  reportingChecklistLines,
} from '../../runPolicy.mjs'
import { digestFiles, readDeliverableFiles } from '../files.mjs'
import { issue, publicItem, requestRevisionAuthorization, withSeverity } from '../helpers.mjs'
import { putPlanIndex, putRunMirror, readRunReceipt } from '../receipts.mjs'

/**
 * @param {ReturnType<import('../session.mjs').createRunContext>} rc
 * @param {{
 *   publishReviewScope: (entry: Record<string, any>, cwd: string) => void,
 *   activateBoundCapability: (entry: Record<string, any>, agent: any) => Promise<void>,
 * }} deps
 */
export async function createPlanTool(rc, { publishReviewScope, activateBoundCapability }) {
  const { ctx, config, sessionState, withRunLock, runningDelegations, store, declaredOutputs } = rc
  return defineTool({
    name: 'evimed_plan',
    description: [
      // Said of the professional workflows only since 2026-10-12. It read 「需要产出文件的任务在开始工作前必须先写计划」
      // on every request, and a plan takes a capability and a contract kind: an apology e-mail was planned with zero
      // deliverables, and a market report as a research-topic package (live control on main).
      '写下或读取本次运行的计划。专业工作流的交付物（指引里「专业工作流」列出的那些）在开始工作前先写计划；普通的文件任务不用计划，直接做。',
      'action=write：给出 clarifications（问过的问题，或你直接采用的假设——专业工作流的计划不能为空）与 deliverables（每件含 id、contractKind、capability、title、dependsOn，以及 acceptance：5–10 条按用户要求写的验收项，读者能在交付文件里逐条核对到的东西，独立审查会逐条核对；报告或设计某一项具体研究的交付物再加 studyType）。',
      // The generic kind, said where the plan is written (GA02 / GA25, 2026-10-12): an ordinary file has no capability behind
      // it and nothing to clarify, so the three things a professional plan owes are not asked of it.
      '普通文件（文档、表格、幻灯片、脚本）的 contractKind 是 file-deliverable：不填 capability，clarifications 与 acceptance 都可以不写。',
      'action=status：读回每件交付物当前的状态。',
      '直接回答的问题不需要调用本工具。',
    ].join(' '),
    parameters: planToolParameters(),
    async execute(args, call) {
      const entry = sessionState(call.sessionId)
      if (args.action === 'status') {
        return { ok: true, data: { runId: entry.runId, revision: entry.plan?.revision ?? 0, items: entry.items.map(publicItem) } }
      }
      return withRunLock(entry, async () => {
        const revision = (entry.plan?.revision ?? 0) + 1
        const raw = {
          revision,
          clarifications: args.clarifications ?? [],
          deliverables: args.deliverables ?? [],
          ...(args.reason ? { reason: args.reason } : {}),
        }
        const { ok, plan: indexed, items, issues } = indexPlan(raw)
        if (!ok) return { ok: false, code: 'plan_invalid', issues: issues.map(withSeverity) }
        const unknownCapabilities = planCapabilityIssues(items, ctx.get('evimedCapabilities') ?? [])
        if (unknownCapabilities.length) return { ok: false, code: 'plan_invalid', issues: unknownCapabilities }
        const previous = new Map(entry.items.map((/** @type {any} */ item) => [item.id, item]))
        entry.revisionSubmissionGrants.clear()
        entry.plan = indexed
        entry.completed = false
        entry.steered = false
        entry.childrenReminders = 0
        entry.items = items.map((item) => {
          const merged = {
            ...item,
            ...(previous.get(item.id) ?? {}),
            contractKind: item.contractKind,
            capability: item.capability,
            dependsOn: item.dependsOn,
            title: item.title,
            acceptance: item.acceptance,
          }
          if (item.studyType) merged.studyType = item.studyType
          else delete merged.studyType
          return merged
        })
        for (const delegation of runningDelegations(entry)) {
          if (entry.items.some((/** @type {any} */ item) => item.id === delegation.deliverableId)) continue
          delegation.abort.abort(new Error(`计划修订后不再包含交付物「${delegation.deliverableId}」`))
        }
        await writeFileAt(ctx, entry.cwd || call.cwd, planFileFor(entry.runId), `${JSON.stringify(raw, null, 2)}\n`)
        await putPlanIndex(store(), entry)
        publishReviewScope(entry, entry.cwd || call.cwd)
        await activateBoundCapability(entry, ctx.get('agents')?.get?.(call.agentId))
        const reportingChecklists = entry.items.flatMap((/** @type {any} */ item) => reportingChecklistLines({ item, outputs: declaredOutputs(item), skillsDir: config.skillsDir }))
        return { ok: true, data: { runId: entry.runId, revision, deliverables: entry.items.map(publicItem), ...(reportingChecklists.length ? { reportingChecklists } : {}) } }
      })
    },
  })
}

/**
 * @param {ReturnType<import('../session.mjs').createRunContext>} rc
 */
export async function createReviseTool(rc) {
  const { ctx, config, sessionState, withRunLock, store } = rc
  return defineTool({
    name: 'evimed_revise_deliverable',
    description: [
      '为已经通过本地门禁的交付物开启一次新修订。',
      '服务端门禁提出修复时，已接受字节会先保存在运行容器不可见的控制面私有存储；本工具再次核对当前回执，只有一致时才重新允许修改。',
      '按问题修改后必须重新调用 evimed_submit_deliverable，让新字节生成新回执。',
    ].join(' '),
    parameters: {
      deliverableId: { type: 'string', required: true, description: '已接受、需要修订的交付物 id。' },
      reason: { type: 'string', required: true, description: '开启修订的具体原因，例如服务端门禁返回的问题。' },
    },
    async execute(args, call) {
      const entry = sessionState(call.sessionId)
      return withRunLock(entry, async () => {
        const item = entry.items.find((/** @type {any} */ candidate) => candidate.id === args.deliverableId)
        if (!item) return { ok: false, code: 'deliverable_unknown', issues: [issue('deliverable_unknown', `计划里没有交付物「${args.deliverableId}」。`)] }
        if (item.status !== 'accepted') return { ok: false, code: 'deliverable_revision_unavailable', issues: [issue('deliverable_revision_unavailable', '只有已经通过门禁且仍与当前回执一致的交付物才能开启新修订。')] }
        if (!entry.frozen) {
          return { ok: true, data: { deliverableId: item.id, revisionId: '', priorFiles: 0, note: '本轮的文件还没有冻结：直接改，然后重新提交即可。' } }
        }
        const reason = String(args.reason ?? '').trim()
        if (!reason || reason.length > 1000) return { ok: false, code: 'deliverable_revision_reason_invalid', issues: [issue('deliverable_revision_reason_invalid', '修订原因必须是 1 到 1000 个字符。')] }
        const runStore = store()
        if (!runStore) return { ok: false, code: 'deliverable_revision_store_unavailable', issues: [issue('deliverable_revision_store_unavailable', '运行状态存储当前不可用，原版本未解除冻结。')] }
        const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
        const expectedOutputs = manifest?.produces?.find((/** @type {any} */ entryProduces) => entryProduces.contractKind === item.contractKind)?.outputs ?? []
        const cwd = entry.cwd || call.cwd
        const files = await readDeliverableFiles(ctx, cwd, item.id, expectedOutputs, item.contractKind)
        const receipt = await readRunReceipt(ctx, cwd, entry.runId)
        const priorReceipt = Array.isArray(receipt?.entries) ? receipt.entries.find((/** @type {any} */ candidate) => candidate.deliverableId === item.id) : null
        const currentDigests = await digestFiles(files, item.id)
        const receiptFiles = Array.isArray(priorReceipt?.files) ? priorReceipt.files : []
        const matches = currentDigests.length === receiptFiles.length && currentDigests.every((file) => receiptFiles.some((/** @type {any} */ recorded) => (
          recorded.path === file.path && recorded.sha256 === file.sha256 && recorded.bytes === file.bytes
        )))
        if (!priorReceipt || !matches) return { ok: false, code: 'accepted_deliverable_drifted', issues: [issue('accepted_deliverable_drifted', '当前文件已经不再匹配已接受回执，不能把它登记为原始版本；请保留现场并让控制面重判。')] }
        const acceptedDigest = await sha256Hex(JSON.stringify(priorReceipt))
        const authorized = await requestRevisionAuthorization(ctx, config, {
          runId: entry.runId,
          deliverableId: item.id,
          acceptedDigest,
        })
        if (!authorized) return { ok: false, code: 'deliverable_revision_unauthorized', issues: [issue('deliverable_revision_unauthorized', '控制面尚未为当前已接受字节创建可消费的修订授权，原版本继续冻结。')] }
        const revisionId = `${entry.runId}:${item.id}:${acceptedDigest}`
        Object.assign(item, advancePlanItem(item, 'revise', { revisionId, lastIssues: [] }))
        entry.frozen = false
        entry.revisionSubmissionGrants.set(item.id, {
          kind: 'accepted-revision',
          revisionId,
          planRevision: entry.plan?.revision ?? 0,
          contractKind: item.contractKind,
          capability: item.capability,
        })
        entry.completed = false
        await putPlanIndex(runStore, entry)
        await putRunMirror(ctx, entry, config.bundleVersion)
        return { ok: true, data: { deliverableId: item.id, revisionId, priorFiles: receiptFiles.length } }
      })
    },
  })
}
