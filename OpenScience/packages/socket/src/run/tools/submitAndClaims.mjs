/**
 * `evimed_submit_deliverable`, `evimed_package_check`, `evimed_claim_upsert`,
 * and `evimed_render_report` tools for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/tools/submitAndClaims
 */

import {
  EVIDENCE_SNAPSHOT_FILE,
  FILE_DELIVERABLE_KIND,
  SOCKET_TOOL_NAMES,
  contractKindLabel,
  declaredOutputCopies,
  deliverablePath,
  normalizeWorkspacePath,
  unreadableSubmission,
  withRetrievedSources,
  workspaceLayout,
} from '@evimed/domain'
import { validateEvidenceClaim } from '@evimed/domain/clinical-evidence'
import { defineTool, readFileAt, writeFileAt } from '@evimed/harness-port'
import {
  CLAIM_BATCH_LIMIT,
  CLAIM_ISSUE_LIMIT,
  CLAIM_MATRIX_FILE,
  CLAIM_REPORT_FILE,
  CLAIM_VERDICT_MEMORY,
  readMatrix,
  renderClinicalReport,
  upsertClaim,
} from '../../claimTools.mjs'
import { sha256Hex } from '../../digest.mjs'
import { proseShape } from '../../proseShape.mjs'
import { settledNote } from '../../review.mjs'
import { advancePlanItem } from '../../runMirror.mjs'
import { boundedSuggestions, gateDeliverable, rejectionEnvelope } from '../../runPolicy.mjs'
import {
  digestFiles,
  readDeliverableFiles,
  readFileDeliverableBytes,
  readRevisionNotes,
} from '../files.mjs'
import {
  parseJson,
  recomputedAppraisal,
  refusal,
  revisionSubmissionGrantMatches,
} from '../helpers.mjs'
import {
  citedSourcePaths,
  collectSourceArtifacts,
  collectSourceTypes,
  putPlanIndex,
  putRunMirror,
  recordGateRun,
  retrievedSourcesOf,
  writeReceipt,
} from '../receipts.mjs'

/**
 * @param {ReturnType<import('../session.mjs').createRunContext>} rc
 * @param {{
 *   requestReview: (entry: Record<string, any>, item: Record<string, any>, call: { sessionId: string, signal?: AbortSignal }, digest?: string) => Promise<any>,
 *   answerLastReview: (item: Record<string, any>, responses: unknown, signal: AbortSignal | undefined) => Promise<{ recorded: number, refused: any[] } | null>,
 *   withReview: (envelope: { ok: boolean, code?: string, data?: any, issues?: any[] }, review: any) => { ok: boolean, code?: string, data?: any, issues?: any[] },
 * }} deps
 */
export function createSubmissionTools(rc, { requestReview, answerLastReview, withReview }) {
  const {
    ctx,
    config,
    ownedSessionState,
    withRunLock,
    withDeliverableLock,
    store,
    resolveDeliverable,
    attemptStanding,
  } = rc

  /**
   * The gate's verdict on a deliverable exactly as it stands on disk.
   * @param {Record<string, any>} entry @param {Record<string, any>} item @param {Record<string, any>} call
   * @returns {Promise<{ verdict: ReturnType<typeof gateDeliverable>, files: Map<string, string>, expectedOutputs: any[] }>}
   */
  const judgeDeliverable = async (entry, item, call) => {
    const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
    const produced = manifest?.produces?.find((/** @type {any} */ entryProduces) => entryProduces.contractKind === item.contractKind)
    const expectedOutputs = produced?.outputs ?? []
    const checks = Array.isArray(produced?.checks) ? produced.checks.map(String) : []
    const files = await readDeliverableFiles(ctx, entry.cwd || call.cwd, item.id, expectedOutputs, item.contractKind)
    const sourceArtifacts = await collectSourceArtifacts(ctx, entry, call)
    /** @type {import('@evimed/domain').GateInput['revisionWitnesses']} */
    const revisionWitnesses = item.contractKind === FILE_DELIVERABLE_KIND ? undefined : {
      edits: entry.revisionEdits.byPackage.get(item.id)?.slice() ?? [],
      notes: files.has(workspaceLayout.revisionNotesFile) ? null : await readRevisionNotes(ctx, entry.cwd || call.cwd, item.id, call.signal),
    }
    const matrix = parseJson(files.get('clinical-evidence-matrix.json'))
    const verdict = gateDeliverable({
      contractKind: item.contractKind,
      packagePath: `${workspaceLayout.deliverablesDir}/${item.id}`,
      files,
      expectedOutputs,
      briefText: entry.briefText,
      matrix,
      sourceArtifacts,
      sourceTypes: await collectSourceTypes(ctx, entry, call, citedSourcePaths(matrix?.claims, sourceArtifacts)),
      staleEvidenceCount: 0,
      checks,
      ...(revisionWitnesses ? { revisionWitnesses } : {}),
      ...(checks.includes('citedSourcesRecorded') ? { retrievedSources: retrievedSourcesOf(ctx, entry, call) } : {}),
      ...(item.contractKind === FILE_DELIVERABLE_KIND ? { fileBytes: await readFileDeliverableBytes(ctx, entry.cwd || call.cwd, item.id) } : {}),
    })
    if (expectedOutputs.length && entry.producedTexts.length) {
      const cwd = entry.cwd || call.cwd
      const paths = new Set([...files.keys()].map(fileName => deliverablePath(item.id, fileName)))
      for (const { path } of entry.producedTexts) {
        if (path.startsWith('/') && !path.startsWith(cwd + '/')) continue
        const relative = normalizeWorkspacePath(path.startsWith('/') ? path.slice(cwd.length + 1) : path)
        if (relative) paths.add(relative)
      }
      const copies = declaredOutputCopies(paths, expectedOutputs.map((/** @type {any} */ output) => output.path), item.id,
        new Set(entry.items.map((/** @type {any} */ sibling) => sibling.id)))
      for (const { file, canonical } of copies.slice(0, 8)) {
        if (await readFileAt(ctx, cwd, file, call.signal) == null) continue
        verdict.issues.unshift({ code: 'duplicate_output', severity: 'advisory', path: file,
          message: `计划交付的是「${canonical}」。「${file}」与它同名，请核对内容并将本轮的副本改名，保留有效内容。` })
      }
    }
    return { verdict, files, expectedOutputs }
  }

  /**
   * Write what this run's retrieval tools returned into the deliverable's
   * evidence snapshot, under the key the run does not author.
   * @param {Record<string, any>} entry @param {Record<string, any>} item @param {Record<string, any>} call
   * @returns {Promise<{ file: string, sources: number } | null>}
   */
  const renderRetrieved = async (entry, item, call) => {
    const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
    const produced = manifest?.produces?.find((/** @type {any} */ entryProduces) => entryProduces.contractKind === item.contractKind)
    if (!Array.isArray(produced?.checks) || !produced.checks.includes('citedSourcesRecorded')) return null
    if (!(produced.outputs ?? []).some((/** @type {any} */ output) => output.path === EVIDENCE_SNAPSHOT_FILE)) return null
    const rows = retrievedSourcesOf(ctx, entry, call)
    const cwd = entry.cwd || call.cwd
    return withDeliverableLock(entry, item.id, async () => {
      const path = deliverablePath(item.id, EVIDENCE_SNAPSHOT_FILE)
      const rendered = withRetrievedSources(await readFileAt(ctx, cwd, path), rows)
      if (!rendered.written) return null
      if (rendered.changed) await writeFileAt(ctx, cwd, path, rendered.text)
      return { file: path, sources: rows.length }
    })
  }

  /**
   * Put a deliverable's citation numbering in order.
   * @param {Record<string, any>} entry @param {Record<string, any>} item @param {string} cwd
   * @returns {Promise<{ ok: boolean, code?: string, data?: any, issues?: any[] } | null>}
   */
  const renderNumbering = async (entry, item, cwd) => {
    const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
    const outputs = manifest?.produces?.find((/** @type {any} */ produced) => produced.contractKind === item.contractKind)?.outputs ?? []
    const carries = (/** @type {string} */ path) => outputs.some((/** @type {any} */ output) => output.path === path)
    if (!carries(CLAIM_REPORT_FILE) || !carries(CLAIM_MATRIX_FILE)) return null
    return withDeliverableLock(entry, item.id, async () => {
      const reportPath = deliverablePath(item.id, CLAIM_REPORT_FILE)
      const matrixPath = deliverablePath(item.id, CLAIM_MATRIX_FILE)
      const reportText = await readFileAt(ctx, cwd, reportPath)
      if (reportText == null || !String(reportText).trim()) {
        return refusal('report_missing', `还没有 ${reportPath}；先写报告，再整理编号。`)
      }
      const matrixText = await readFileAt(ctx, cwd, matrixPath)
      const read = readMatrix(matrixText)
      if (!read.ok) return refusal('matrix_unreadable', `${read.reason} 这个文件不会被覆盖；修好后再整理编号。`)
      const rendered = renderClinicalReport({ reportText: String(reportText), matrix: matrixText == null ? null : read.matrix })
      if (rendered.changed.report) await writeFileAt(ctx, cwd, reportPath, rendered.text)
      if (rendered.changed.matrix && rendered.matrix) await writeFileAt(ctx, cwd, matrixPath, `${JSON.stringify(rendered.matrix, null, 2)}\n`)
      const unresolved = [
        ...rendered.unresolved.citations.map((/** @type {number} */ number) => `[${number}]`),
        ...rendered.unresolved.claims,
      ]
      return {
        ok: true,
        data: {
          file: reportPath,
          references: rendered.references,
          markersSynced: rendered.markersSynced,
          renumbered: rendered.renumbered,
          ...(rendered.merged.length ? { merged: rendered.merged } : {}),
          ...(rendered.added.length ? { added: rendered.added } : {}),
          ...(rendered.uncited.length ? { uncited: rendered.uncited } : {}),
          ...(unresolved.length ? { unresolved } : {}),
        },
      }
    })
  }

  /**
   * The deliverable a claim tool may write, or the refusal that says why not.
   * @param {Record<string, any>} call @param {string} deliverableId
   * @returns {{ refusal: Record<string, any> } | { refusal?: undefined, entry: Record<string, any>, item: Record<string, any> }}
   */
  const claimDeliverable = (call, deliverableId) => {
    const resolved = resolveDeliverable(call, deliverableId)
    if (resolved.refusal) return resolved
    const { entry, item } = resolved
    const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === item.capability)
    const outputs = manifest?.produces?.find((/** @type {any} */ produced) => produced.contractKind === item.contractKind)?.outputs ?? []
    if (!outputs.some((/** @type {any} */ output) => output.path === CLAIM_MATRIX_FILE)) {
      return { refusal: refusal('claim_matrix_unsupported', `交付物「${item.id}」的契约（${contractKindLabel(item.contractKind)}）没有证据矩阵，这两个工具只用于有 ${CLAIM_MATRIX_FILE} 的交付物。`) }
    }
    if (entry.frozen) {
      return { refusal: refusal('deliverable_frozen', `交付物「${item.id}」在上一轮结束时已出回执并冻结；要改先调用 evimed_revise_deliverable。`) }
    }
    return { entry, item }
  }

  /**
   * A claim's verdict, remembered by what it depends on.
   * @param {Record<string, any>} entry @param {Record<string, any>} claim @param {readonly any[]} claims
   * @param {Record<string, string>} sourceArtifacts @param {Record<string, string>} sourceTypes
   * @returns {ReturnType<typeof validateEvidenceClaim>}
   */
  const judgeClaim = (entry, claim, claims, sourceArtifacts, sourceTypes) => {
    const paths = [claim?.artifactPath, ...(Array.isArray(claim?.supportingSources) ? claim.supportingSources.map((/** @type {any} */ source) => source?.artifactPath) : [])]
      .filter((path) => typeof path === 'string')
    const key = claim?.claimType === 'derived'
      ? null
      : `${JSON.stringify(claim)}\u0000${paths.map((path) => `${path}:${sourceArtifacts[path] ? sourceArtifacts[path].length : 0}:${sourceTypes[path] ?? ''}`).join('\u0000')}`
    entry.claimVerdicts ??= new Map()
    if (key && entry.claimVerdicts.has(key)) return entry.claimVerdicts.get(key)
    const verdict = validateEvidenceClaim({ claim, claims, sourceArtifacts, sourceTypes })
    if (key) {
      if (entry.claimVerdicts.size >= CLAIM_VERDICT_MEMORY) entry.claimVerdicts.delete(entry.claimVerdicts.keys().next().value)
      entry.claimVerdicts.set(key, verdict)
    }
    return verdict
  }

  async function createSubmitTool() {
    return defineTool({
      name: 'evimed_submit_deliverable',
      description: [
        '提交一件交付物，当场得到裁定：先把引用编号与参考文献表渲染整齐，再跑门禁，裁定立即返回；同时请独立审查在后台读（另一家族的模型逐条核对参考文献、数字与论断，发现带编号与原文），读完后发现会送到这一轮里，不用为它等。',
        '第一次不通过是常态：按 issues 修好，再提交，直到 ok。ok 之后交付物已成立，不需要再提交，除非审查标了「需回应」的发现；建议和之后的小改动不必重新提交，回执按最终文件生成。契约种类由计划派生，不需要你传。',
        '审查发现里标了「需回应」的，下次提交时在 responses 里逐条回应：改了回 fixed，不改回 declined 并写一句理由；审查只读 responses，写进 revision-notes.md 的不算回应。',
        '本轮对话结束前文件都还能改；回执与冻结在本轮结束时才发生。',
      ].join(' '),
      parameters: {
        deliverableId: { type: 'string', required: true, description: '计划中的交付物 id。' },
        responses: {
          type: 'array',
          description: '对上一次审查发现的回应（可选）。每条：id（如 F03）、response（fixed 或 declined）、reason（declined 时必填，一句话）。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              response: { type: 'string', enum: ['fixed', 'declined'] },
              reason: { type: 'string' },
            },
          },
        },
      },
      async execute(args, call) {
        /** @type {{ envelope: { ok: boolean, code?: string, data?: any, issues?: any[] }, entry?: Record<string, any>, digest?: string }} */
        const judged = await withRunLock(ownedSessionState(call.sessionId).entry, async () => {
          const resolved = resolveDeliverable(call, args.deliverableId)
          if (resolved.refusal) return { envelope: resolved.refusal }
          const { entry, item } = resolved
          const rendered = await renderNumbering(entry, item, entry.cwd || call.cwd)
          const recorded = await renderRetrieved(entry, item, call)
          const attempts = (entry.attempts.get(item.id) ?? 0) + 1

          const { verdict, files } = await judgeDeliverable(entry, item, call)
          const unreadable = unreadableSubmission(verdict)
          const structural = (entry.structuralAttempts.get(item.id) ?? 0) + (unreadable ? 1 : 0)
          const structuralAllowanceApplies = unreadable && structural <= config.structuralAttemptAllowance
          if (structuralAllowanceApplies) {
            entry.structuralAttempts.set(item.id, structural)
          } else {
            entry.attempts.set(item.id, attempts)
            item.attempts = attempts
          }
          const revisionGrant = entry.revisionSubmissionGrants.get(item.id)
          const grantMatches = revisionSubmissionGrantMatches(entry, item, revisionGrant)
          if (!structuralAllowanceApplies && grantMatches) entry.revisionSubmissionGrants.delete(item.id)
          const charged = entry.attempts.get(item.id) ?? 0
          await recordGateRun(store(), entry, item, verdict, charged)
          await putRunMirror(ctx, entry, config.bundleVersion)

          const renderedData = {
            ...(rendered?.ok ? { rendered: rendered.data } : {}),
            ...(recorded ? { retrieved: recorded } : {}),
          }
          if (!verdict.ok) {
            if (item.status === 'accepted') {
              Object.assign(item, { lastIssues: verdict.issues })
              await putPlanIndex(store(), entry)
              return { envelope: { ...rejectionEnvelope(verdict), data: { deliverableId: item.id, ...renderedData } } }
            }
            Object.assign(item, { status: item.status === 'delegated' ? 'submitted' : item.status, lastIssues: verdict.issues })
            Object.assign(item, advancePlanItem({ ...item, status: 'submitted' }, 'reject', { lastIssues: verdict.issues }))
            await putPlanIndex(store(), entry)
            return { envelope: { ...rejectionEnvelope(verdict), data: { deliverableId: item.id, ...renderedData } } }
          }

          const receiptEntry = {
            deliverableId: item.id,
            contractKind: item.contractKind,
            capability: item.capability,
            files: await digestFiles(files, item.id),
            acceptedAt: new Date().toISOString(),
            attempt: attempts,
            notices: verdict.issues.filter((entryIssue) => entryIssue.severity !== 'required').map((entryIssue) => entryIssue.message),
          }
          await writeReceipt(ctx, entry, receiptEntry, config.bundleVersion, call)
          Object.assign(item, advancePlanItem({ ...item, status: 'submitted' }, 'accept', { receiptDigest: await sha256Hex(JSON.stringify(receiptEntry)), lastIssues: [] }))
          await putPlanIndex(store(), entry)
          return {
            envelope: { ok: true, data: { deliverableId: item.id, contractKind: item.contractKind, label: contractKindLabel(item.contractKind), metrics: verdict.metrics, ...renderedData, notices: boundedSuggestions(receiptEntry.notices, (count) => `另有 ${count} 条建议记在回执里，不需要再处理。`) } },
            entry,
            digest: await sha256Hex(JSON.stringify(receiptEntry.files)),
          }
        })
        const owner = ownedSessionState(call.sessionId).entry
        const answeredItem = owner.items.find((/** @type {any} */ candidate) => candidate.id === String(args.deliverableId ?? ''))
        const answered = answeredItem ? await answerLastReview(answeredItem, args.responses, call.signal) : null
        const withAnswers = answered
          ? { ...judged.envelope, data: { ...(judged.envelope.data ?? {}), responses: answered } }
          : judged.envelope
        if (!judged.entry) return withAnswers
        const item = judged.entry.items.find((/** @type {any} */ candidate) => candidate.id === String(args.deliverableId ?? ''))
        if (!item) return withAnswers
        const review = await requestReview(judged.entry, item, call, judged.digest)
        const reviewed = withReview(withAnswers, review)
        const delivery = item.contractKind === FILE_DELIVERABLE_KIND ? {} : {
          deliveryVerification: 'pending',
          scope: '本次提交检查的结果仅适用于当前版本。最终交付核验在本轮结束后进行，回复中不要宣称整包已通过核验。',
        }
        return { ...reviewed, data: { ...(reviewed.data ?? {}), ...delivery, next: settledNote(review) } }
      },
    })
  }

  async function createPackageCheckTool() {
    return defineTool({
      name: 'evimed_package_check',
      description: [
        '对一件交付物运行与 evimed_submit_deliverable 完全相同的核验，返回同样的裁定。',
        '不提交、不写回执、不占提交次数；提交前随时可用它看还差什么。',
        '加 prose:true 时另附报告正文的形状（每段所在小节、字数、开头）与 watchPhrases 中每个词出现的次数，不必整篇读回。',
      ].join(' '),
      parameters: {
        deliverableId: { type: 'string', required: true, description: '计划中的交付物 id。' },
        prose: { type: 'boolean', description: '同时返回报告正文的形状。默认不返回。' },
        watchPhrases: { type: 'array', items: { type: 'string' }, description: '要计数的词语，最多 40 个，每个不超过 24 字；只在 prose 为 true 时使用。' },
      },
      concurrencySafe: true,
      async execute(args, call) {
        const resolved = resolveDeliverable(call, args.deliverableId)
        if (resolved.refusal) return resolved.refusal
        const { entry, item } = resolved
        const { verdict, files, expectedOutputs } = await judgeDeliverable(entry, item, call)
        const attempts = attemptStanding(entry, item)
        const reportPath = expectedOutputs.find((/** @type {any} */ output) => /\.md$/i.test(String(output.path ?? '')))?.path
        const prose = args.prose && reportPath && files.has(reportPath)
          ? { prose: { file: reportPath, ...proseShape(String(files.get(reportPath)), Array.isArray(args.watchPhrases) ? args.watchPhrases : []) } }
          : {}
        if (!verdict.ok) return { ...rejectionEnvelope(verdict), data: { deliverableId: item.id, attempts, ...prose } }
        const notices = verdict.issues.filter((entryIssue) => entryIssue.severity !== 'required').map((entryIssue) => entryIssue.message)
        return {
          ok: true,
          data: {
            deliverableId: item.id,
            contractKind: item.contractKind,
            label: contractKindLabel(item.contractKind),
            metrics: verdict.metrics,
            notices: boundedSuggestions(notices, (count) => `另有 ${count} 条建议没有列出，它们不影响通过。`),
            attempts,
            ...prose,
          },
        }
      },
    })
  }

  async function createClaimUpsertTool() {
    return defineTool({
      name: SOCKET_TOOL_NAMES.claimUpsert,
      description: [
        '在证据矩阵里写入或更新主张（按 claimId；不给 claimId 则分配下一个），并当场用门禁自己的规则核验：引文是否逐字出现在所引来源的保存原文里、字段是否齐全、数字是否有出处。',
        `一次可写一条（claim）或一批（claims，至多 ${CLAIM_BATCH_LIMIT} 条）；逐条返回 verified 或 unverified 与原因。unverified 的主张也照样写入，改好后用同一个 claimId 再写一次即可。`,
        '主张带 certainty / riskOfBias 时，另返回按各分项重算的等级，与你标注的并列。',
      ].join(' '),
      parameters: {
        deliverableId: { type: 'string', required: true, description: '计划中的交付物 id。' },
        claim: { type: 'object', additionalProperties: true, description: '一条主张，字段同 clinical-evidence-matrix.json 的 claims[]。与 claims 二选一。' },
        claims: { type: 'array', items: { type: 'object', additionalProperties: true }, description: `一批主张（至多 ${CLAIM_BATCH_LIMIT} 条），字段同 claims[]。与 claim 二选一。` },
      },
      concurrencySafe: true,
      async execute(args, call) {
        const resolved = claimDeliverable(call, args.deliverableId)
        if (resolved.refusal) return resolved.refusal
        const { entry, item } = resolved
        /** @param {unknown} value */
        const parsed = (value) => {
          if (typeof value !== 'string') return value
          try { return JSON.parse(value) } catch { return null }
        }
        const batchInput = parsed(args.claims)
        const batch = Array.isArray(batchInput) ? batchInput.map(parsed) : (args.claim !== undefined ? [parsed(args.claim)] : [])
        if (batch.length === 0) return refusal('claim_invalid', '给出 `claim`（一条）或 `claims`（一批），字段同证据矩阵的 claims[]。')
        if (batch.length > CLAIM_BATCH_LIMIT) return refusal('claim_invalid', `一次至多 ${CLAIM_BATCH_LIMIT} 条主张；分几次写。`)
        const bad = batch.findIndex((claim) => !claim || typeof claim !== 'object' || Array.isArray(claim))
        if (bad >= 0) {
          return refusal('claim_invalid', args.claims === undefined
            ? '`claim` 必须是一个 JSON 对象，字段同证据矩阵的 claims[]。'
            : `claims[${bad}] 必须是一个 JSON 对象，字段同证据矩阵的 claims[]。`)
        }
        return withDeliverableLock(entry, item.id, async () => {
          const cwd = entry.cwd || call.cwd
          const path = deliverablePath(item.id, CLAIM_MATRIX_FILE)
          const read = readMatrix(await readFileAt(ctx, cwd, path))
          if (!read.ok) return refusal('matrix_unreadable', `${read.reason} 这个文件不会被覆盖；修好后再写主张。`)
          let matrix = read.matrix
          /** @type {{ claim: any, created: boolean }[]} */
          const writtenClaims = []
          for (const claim of batch) {
            const written = upsertClaim(matrix, claim)
            matrix = written.matrix
            writtenClaims.push({ claim: written.claim, created: written.created })
          }
          await writeFileAt(ctx, cwd, path, `${JSON.stringify(matrix, null, 2)}\n`)
          const sourceArtifacts = await collectSourceArtifacts(ctx, entry, call)
          const claims = matrix.claims
          const sourceTypes = await collectSourceTypes(ctx, entry, call, citedSourcePaths(claims, sourceArtifacts))
          const verified = claims.filter((/** @type {any} */ entryClaim) => entryClaim && typeof entryClaim === 'object'
            && judgeClaim(entry, entryClaim, claims, sourceArtifacts, sourceTypes).status === 'verified').length
          const totals = { total: claims.length, verified }
          item.claims = totals
          await putPlanIndex(store(), entry)
          const results = writtenClaims.map(({ claim, created }) => {
            const verdict = judgeClaim(entry, claim, claims, sourceArtifacts, sourceTypes)
            const appraisal = recomputedAppraisal(claim, sourceTypes)
            return {
              claimId: verdict.claimId || claim.claimId,
              status: verdict.status,
              issues: verdict.issues.slice(0, CLAIM_ISSUE_LIMIT).map((finding) => ({
                code: finding.code,
                message: finding.message,
                severity: finding.tier === 'advisory' ? 'advisory' : 'required',
              })),
              ...(appraisal ? { appraisal } : {}),
              ...(created ? { created: true } : {}),
            }
          })
          if (args.claims === undefined) return { ok: true, data: { ...results[0], totals } }
          return { ok: true, data: { results, totals } }
        })
      },
    })
  }

  async function createRenderReportTool() {
    return defineTool({
      name: SOCKET_TOOL_NAMES.renderReport,
      description: [
        '整理报告的编号与参考文献：按正文首次出现的顺序重排 [n]，合并同一来源的重复条目，按新顺序重建参考文献表（缺条目时用矩阵里该来源的题名、标识符与链接补上），把新编号同步进证据矩阵，并把可见的 [claim:…] 改为隐藏标记。',
        '只动编号与标记，不改一句正文；已经有序时原样返回。',
      ].join(' '),
      parameters: {
        deliverableId: { type: 'string', required: true, description: '计划中的交付物 id。' },
      },
      concurrencySafe: true,
      async execute(args, call) {
        const resolved = claimDeliverable(call, args.deliverableId)
        if (resolved.refusal) return { ok: false, code: String(resolved.refusal.code), issues: resolved.refusal.issues }
        const { entry, item } = resolved
        const rendered = await renderNumbering(entry, item, entry.cwd || call.cwd)
        return rendered ?? refusal('claim_matrix_unsupported', `交付物「${item.id}」的契约（${contractKindLabel(item.contractKind)}）没有报告与证据矩阵这一对文件，没有编号可整理。`)
      },
    })
  }

  return {
    createSubmitTool,
    createPackageCheckTool,
    createClaimUpsertTool,
    createRenderReportTool,
  }
}
