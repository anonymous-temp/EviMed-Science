/**
 * "When is a run finished, and when is it acceptable."
 *
 * Hidden knowledge: the whole delivery decision on the run side — the plan, the
 * delegation, the gate, the completion check, the path guard, the attempt
 * ceiling and the budget. They remain one cordis plugin row because they share
 * one per-run state, decomposed into cohesive modules under `../src/run/`.
 *
 * The tools it registers are the only way a run can plan, delegate, wait for a
 * child, check, deliver or finish. Claim tools (`evimed_claim_upsert` and
 * `evimed_render_report`) register only when an offered capability declares the
 * clinical evidence matrix (`contractUsesClaimMatrix`).
 *
 * @module @evimed/dsh-socket/plugins/run-policy
 */

import { contractUsesClaimMatrix } from '@evimed/domain'
import {
  beforeClaimedToolResolution,
  configSchema,
  guardTools,
  isSubagentSession,
  onPreStep,
  onSessionEvent,
  onSessionStart,
  onSubagentActivations,
  onToolObserved,
  onToolPolicy,
  onTurnEnd,
  onTurnStopping,
  registerAgentSection,
  registerTool,
  restrictAgentTools,
} from '@evimed/harness-port'
import { capabilityCatalogue } from './guidance.mjs'
import { NATIVE_CHILD_MAX_MS_DEFAULT } from '../src/runPolicy.mjs'
import {
  DELEGATION_MAX_MS,
  FIRST_STEP_WAIT_MS,
  NATIVE_CHILDREN_WAIT_MS,
  RESEARCH_TOOLS_ABSENT_NOTE,
  RUN_LOCK_WAIT_MS,
} from '../src/run/helpers.mjs'
import { createLifecycleHandlers } from '../src/run/hooks.mjs'
import { createNativeChildren } from '../src/run/nativeChildren.mjs'
import { createReviewBridge } from '../src/run/reviewBridge.mjs'
import { createRootScope } from '../src/run/rootScope.mjs'
import { createRunContext } from '../src/run/session.mjs'
import { createDelegationTools } from '../src/run/tools/delegation.mjs'
import { createPlanTool, createReviseTool } from '../src/run/tools/planAndRevise.mjs'
import { createSubmissionTools } from '../src/run/tools/submitAndClaims.mjs'

export {
  DELEGATION_MAX_MS,
  NATIVE_CHILDREN_WAIT_MS,
  RESEARCH_TOOLS_ABSENT_NOTE,
  RUN_LOCK_WAIT_MS,
}

const Schema = await configSchema()

export const name = 'evimed-run-policy'

export const inject = ['tools', 'agents', 'sessions', 'subagents', 'systemPrompt']

/**
 * @typedef {object} Config
 * @property {boolean} [enabled]
 * @property {number} deliveryAttemptLimit
 * @property {number} structuralAttemptAllowance
 * @property {number} maxChildrenTotal
 * @property {number} maxConcurrentChildren
 * @property {number} [childMaxMs]
 * @property {number} maxSteps
 * @property {number} maxTokens
 * @property {string} capabilitiesDir
 * @property {string} skillsDir
 * @property {string} bundleVersion
 * @property {string} [revisionAuthorizeUrl]
 * @property {string} [tokenFile]
 * @property {number} [revisionAuthorizeTimeoutMs]
 * @property {string} [attendancePublicKey]
 * @property {string} [attendanceUserId]
 * @property {string} [attendanceProjectId]
 * @property {boolean} reviewEnabled
 * @property {number} [reviewPollMs]
 * @property {number} [reviewWaitMs]
 * @property {boolean} [guidanceEnabled]
 * @property {string} [disabledToolsFile]
 * @property {number} [toolPreparationWaitMs]
 * @property {() => number} [now] the milliseconds clock a turn's wall-clock budget is measured on; a test seam, never set by the kernel
 */

export const Config = Schema.object({
  enabled: Schema.boolean().default(true)
    .description('Off registers nothing: no plan, delegation or delivery tool, no hook, no budget (EVIMED_RUN_POLICY_ENABLED=0).'),
  deliveryAttemptLimit: Schema.number().default(3)
    .description('How many times one deliverable may be submitted before the run must finish partially. Set by the control plane.'),
  structuralAttemptAllowance: Schema.number().default(3)
    .description('How many submissions the gate could not read at all — wrong matrix schema, a required file absent — are charged apart from the content repair budget. Beyond it they count normally, so a run cannot loop on malformed packages.'),
  maxChildrenTotal: Schema.number().default(30)
    .description('Delegations one run may start over its whole life, retries included. The control plane owns it.'),
  maxConcurrentChildren: Schema.number().default(30)
    .description('Delegated children of one run that may be working at the same moment. A smaller container sets it lower.'),
  childMaxMs: Schema.number().default(NATIVE_CHILD_MAX_MS_DEFAULT)
    .description('Wall-clock limit of one native sub-agent child, in ms: past it the child is interrupted and recorded. The control plane owns it (EVIMED_CHILD_MAX_MS).'),
  maxSteps: Schema.number().default(0)
    .description('Step ceiling for one run; 0 means the capability manifest decides. Set per deployment class.'),
  maxTokens: Schema.number().default(0)
    .description('Token ceiling for one run; 0 means the capability manifest decides.'),
  capabilitiesDir: Schema.string().default('')
    .description('Read-only directory of capability manifests. Differs between the hosted image and a local install.'),
  skillsDir: Schema.string().default('')
    .description('Read-only directory of capability skill bodies, pre-injected on delegation.'),
  bundleVersion: Schema.string().default('0.0.0')
    .description('Version stamped into every receipt; the image build sets it and the server-side gate compares it.'),
  revisionAuthorizeUrl: Schema.string().default('')
    .description('Control-plane endpoint that consumes one private-snapshot-backed revision authorization.'),
  tokenFile: Schema.string().default('')
    .description('Path to the current workload token used only for the internal revision authorization call.'),
  revisionAuthorizeTimeoutMs: Schema.number().default(3000)
    .description('Bound for the internal revision authorization call.'),
  attendancePublicKey: Schema.string().default('')
    .description('Control-plane Ed25519 public verifier for attendance authority; never a signing secret.'),
  attendanceUserId: Schema.string().default('')
    .description('The account this runtime belongs to, bound by attendance signatures.'),
  attendanceProjectId: Schema.string().default('')
    .description('The project this runtime belongs to, bound by attendance signatures.'),
  reviewEnabled: Schema.boolean().default(false)
    .description('Whether the control plane reviews submissions (its review module is on). Submission asks for the review when it is.'),
  reviewPollMs: Schema.number().default(3_000)
    .description('How often a running review is asked after, by the submission\'s background watcher and by a read the writer asked for.'),
  reviewWaitMs: Schema.number().default(0)
    .description('How long a review a submission started is followed in the background before it is recorded as unavailable, in milliseconds; 0 leaves it to src/review.mjs (REVIEW_BACKGROUND_WAIT_MS). A submission itself never waits for its review (B1, 2026-12-11).'),
  guidanceEnabled: Schema.boolean().default(true)
    .description('Whether the guidance row is on; off, this row loads the capability catalogue itself (EVIMED_GUIDANCE_ENABLED).'),
  disabledToolsFile: Schema.string().default('')
    .description('The switched-off base tools, as the guidance row reads them; used only when that row is off.'),
})

/**
 * Whether claim tools (`evimed_claim_upsert`, `evimed_render_report`) should be
 * registered for this runtime: true when an offered capability declares the
 * clinical evidence matrix, or when the plugin is mounted in isolation without
 * any capability catalogue at all (no `capabilitiesDir` and no manifests).
 * @param {any} ctx @param {Record<string, any>} config @returns {boolean}
 */
function shouldRegisterClaimTools(ctx, config) {
  const catalogue = ctx.get('evimedCapabilities')
  if (Array.isArray(catalogue) && catalogue.length > 0) {
    return catalogue.some((/** @type {any} */ manifest) => contractUsesClaimMatrix(manifest))
  }
  if (config.capabilitiesDir) return false
  return true
}

/**
 * @param {any} ctx
 * @param {any} config
 * @returns {Promise<void>}
 */
export async function apply(ctx, config) {
  if (config.enabled === false) return
  if (config.guidanceEnabled === false) {
    ctx.provide('evimedCapabilities', await capabilityCatalogue(ctx, config.capabilitiesDir, config.disabledToolsFile ?? ''), true)
  }

  const rc = createRunContext(ctx, config, {
    name,
    restrictTools: (agent, filter) => restrictAgentTools(agent, filter),
    registerChildSection: (agent, section) => registerAgentSection(agent, section),
  })
  ctx.effect(() => rc.disposeState)
  ctx.effect(() => rc.disposeRootScopes)

  const rootScope = createRootScope(rc)
  const reviewBridge = createReviewBridge(rc)
  const nativeChildren = createNativeChildren(rc)
  const delegationTools = createDelegationTools(rc, { childToolFilter: rootScope.childToolFilter })
  const submissionTools = createSubmissionTools(rc, {
    requestReview: reviewBridge.requestReview,
    answerLastReview: reviewBridge.answerLastReview,
    withReview: reviewBridge.withReview,
  })
  const hooks = createLifecycleHandlers(rc, {
    narrowRootTools: rootScope.narrowRootTools,
    applyRootNarrowing: rootScope.applyRootNarrowing,
    activateBoundCapability: rootScope.activateBoundCapability,
    nativeChildrenSettled: nativeChildren.nativeChildrenSettled,
    jobsOf: nativeChildren.jobsOf,
    stopCancelledTurnJobs: nativeChildren.stopCancelledTurnJobs,
    wakeForSettlements: delegationTools.wakeForSettlements,
  })

  // Hook registration order is load-bearing in Cordis and locked by
  // `test/runPolicyHookOrder.test.mjs`. Preserve this exact sequence.
  ctx.effect(() => onSessionStart(ctx, hooks.handleSessionStart))
  ctx.effect(() => onPreStep(
    ctx,
    hooks.handlePreStep,
    (payload) => ({
      first: Number(payload?.turn ?? 0) <= 1 && Number(payload?.step ?? 0) <= 1,
      root: !isSubagentSession(payload?.agent),
    }),
    { label: name },
  ))
  ctx.effect(() => onSessionEvent(ctx, hooks.handleSessionEvent))
  ctx.effect(() => onSubagentActivations(ctx, nativeChildren.trackNativeChild, nativeChildren.releaseNativeChild))
  ctx.effect(() => onToolPolicy(ctx, hooks.handleToolPolicy))
  ctx.effect(() => guardTools(ctx, hooks.handleGuardTools))
  ctx.effect(() => onToolObserved(ctx, hooks.handleToolObserved))
  ctx.effect(() => onTurnEnd(ctx, hooks.handleTurnEnd))
  ctx.effect(() => onTurnStopping(ctx, hooks.handleTurnStopping))
  ctx.effect(() => beforeClaimedToolResolution(ctx, rootScope.prepareRootRequest, {
    label: name,
    hardMs: config.toolPreparationWaitMs ?? FIRST_STEP_WAIT_MS,
    fallback: rootScope.fallbackRootRequest,
    steer: hooks.handleSteer,
  }))

  const registerClaims = shouldRegisterClaimTools(ctx, config)
  const [plan, delegate, awaitChildren, revise, submit, packageCheck, claimUpsert, renderReport] = await Promise.all([
    createPlanTool(rc, {
      publishReviewScope: reviewBridge.publishReviewScope,
      activateBoundCapability: rootScope.activateBoundCapability,
    }),
    delegationTools.createDelegateTool(),
    delegationTools.createAwaitTool(),
    createReviseTool(rc),
    submissionTools.createSubmitTool(),
    submissionTools.createPackageCheckTool(),
    registerClaims ? submissionTools.createClaimUpsertTool() : Promise.resolve(null),
    registerClaims ? submissionTools.createRenderReportTool() : Promise.resolve(null),
  ])
  ctx.effect(() => registerTool(ctx, plan))
  ctx.effect(() => registerTool(ctx, delegate))
  ctx.effect(() => registerTool(ctx, awaitChildren))
  ctx.effect(() => registerTool(ctx, revise))
  ctx.effect(() => registerTool(ctx, submit))
  ctx.effect(() => registerTool(ctx, packageCheck))
  if (claimUpsert) ctx.effect(() => registerTool(ctx, claimUpsert))
  if (renderReport) ctx.effect(() => registerTool(ctx, renderReport))
}
