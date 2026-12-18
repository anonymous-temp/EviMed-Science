/**
 * Root tool narrowing, pre-claim request preparation, inline capability
 * activation, and child tool filtering for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/rootScope
 */

import {
  CLAIM_TOOLS,
  FILE_DELIVERABLE_KIND,
  MCP_TOOL_PREFIX,
  RESEARCH_TEAM_TOOLS,
  SOCKET_TOOL_NAMES,
  delegationToolFilter,
  mcpToolName,
  resolveContractKind,
} from '@evimed/domain'
import {
  agentSeesTool,
  injectContext,
  isLaunchFlagEnabled,
  isSubagentSession,
  readFileAt,
  registeredToolNames,
} from '@evimed/harness-port'
import { attendanceReceiptFor, attendanceReceiptsFileFor, verifyRunContextAuthority } from '@evimed/harness-port/run-context-authority'
import { MEMORY_SERVICE as CAPSULE_MEMORY_SERVICE } from '../../plugins/capsule.mjs'
import { sha256Hex } from '../digest.mjs'
import { buildInlineMethod, errorMessage, namedCapabilityIds, rootHiddenMcpTools } from '../runPolicy.mjs'
import { capSkillBodies } from '../skillBodies.mjs'
import { adoptAttendance, readBriefRevision } from './brief.mjs'
import { adoptNativeGeoScope, resetNativeGeoScope } from './geoModuleScope.mjs'
import { QUOTE_LOCATOR, conversationCapsuleMethods, parseJson, readSkillBodies } from './helpers.mjs'

/**
 * @param {ReturnType<import('./session.mjs').createRunContext>} rc
 */
export function createRootScope(rc) {
  const { ctx, config, name, state, rootScopes, sessionState, diagnostics, restrictTools } = rc

  /**
   * Show the root session only the research tools its own work calls for.
   *
   * Session start is advisory. Retry a failed or stale narrowing at claim,
   * when the registry contains the tools that capture will see.
   * @param {any} agent
   */
  const narrowRootTools = (agent) => {
    if (!agent?.ctx || isSubagentSession(agent) || rootScopes.has(agent)) return
    try {
      applyRootNarrowing(agent, [])
    } catch (error) {
      diagnostics(String(agent.session.id))?.degrade?.(`root narrowing failed: ${errorMessage(error)}`)
    }
  }

  /**
   * Narrow this root to its own tools plus `allowed`, replacing whatever
   * narrowing it carried. A set equal to the one it carries changes nothing:
   * the restriction is left in place rather than lifted and re-applied.
   * @param {any} agent @param {Iterable<string>} allowed
   * @returns {boolean} whether the restriction changed
   */
  const applyRootNarrowing = (agent, allowed) => {
    const sessionId = String(agent?.session?.id ?? '')
    // Route changes replace capability grants. Research round tools ride the whole session.
    const keep = new Set([...allowed, ...(state.get(sessionId)?.researchTeamTools ?? [])])
    const registry = JSON.stringify(registeredToolNames(ctx))
    let current = rootScopes.get(agent)
    if (!current) {
      current = { disposers: [], allowed: new Set(), fallback: [], lifetime: agent.ctx.effect?.(() => () => { rootScopes.delete(agent) }) }
      rootScopes.set(agent, current)
    } else {
      const known = current.allowed
      if (current.registry === registry && known.size === keep.size && [...keep].every((tool) => known.has(tool))) return false
    }
    current.registry = undefined
    for (const dispose of current.disposers) dispose()
    current.disposers = restrictRoot(agent, keep)
    current.registry = registry
    current.allowed = keep
    return true
  }

  /** @param {any} agent @param {Set<string>} keep */
  const restrictRoot = (agent, keep) => {
    const sessionId = String(agent?.session?.id ?? '')
    /** @type {(() => void)[]} */
    const disposers = []
    try {
      // A deny may name a tool whose optional plugin has not yet registered.
      const claims = CLAIM_TOOLS.filter(tool => !keep.has(tool))
      if (claims.length) disposers.push(restrictTools(agent, { deny: claims }))
      const registered = registeredToolNames(ctx)
      if (registered.length && !registered.some(tool => tool.startsWith(MCP_TOOL_PREFIX))) {
        diagnostics(sessionId)?.degrade?.('root research-tool narrowing found no research tools registered at session start')
      }
      const deny = rootHiddenMcpTools(registered, isLaunchFlagEnabled('EVIMED_MEMORY_PERSON_MERGE_ENABLED')).filter(tool => !keep.has(tool))
      if (deny.length) disposers.push(restrictTools(agent, { deny }))
    } catch (error) {
      for (const dispose of disposers) dispose()
      throw error
    }
    return disposers
  }

  /**
   * The manifest of a capability this root may take on itself, or null.
   * @param {Record<string, any>} entry @param {string} capabilityId
   * @returns {any}
   */
  const inlineManifest = (entry, capabilityId) => {
    const manifest = (ctx.get('evimedCapabilities') ?? []).find((/** @type {any} */ candidate) => candidate.id === capabilityId)
    if (!manifest) return null
    if (manifest.visibility === 'internal' && entry.routedCapability !== capabilityId) return null
    return manifest
  }

  /** @param {any} manifest @param {string} requested @returns {string} */
  const inlineContractKind = (manifest, requested) => {
    const kind = resolveContractKind(manifest, requested)
    return kind.ok ? kind.contractKind : ''
  }

  /**
   * The capability this session is working as, when there is exactly one.
   * @param {Record<string, any>} entry
   * @returns {{ capabilityId: string, item: Record<string, any> | null } | null}
   */
  const boundCapability = (entry) => {
    if (entry.nativeCapability !== undefined && !entry.nativeManagedDispatch) return entry.nativeCapability ? { capabilityId: entry.nativeCapability, item: null } : null
    if (entry.routedCapability) return { capabilityId: entry.routedCapability, item: null }
    if (entry.binding) return { capabilityId: entry.binding, item: null }
    // An ordinary file names no capability worth binding, even when the model wrote one beside it.
    const professional = entry.items.filter((/** @type {any} */ item) => item.contractKind !== FILE_DELIVERABLE_KIND)
    const planned = [...new Set(professional.map((/** @type {any} */ item) => String(item.capability ?? '')).filter(Boolean))]
    if (planned.length > 1) return null
    if (planned.length === 1) {
      return { capabilityId: planned[0], item: professional.find((/** @type {any} */ candidate) => String(candidate.capability ?? '') === planned[0]) ?? null }
    }
    const named = namedCapabilityIds(entry.briefText, ctx.get('evimedCapabilities') ?? [])
    if (named.length === 1) return { capabilityId: named[0], item: null }
    if (named.length > 1) return null
    return null
  }

  /**
   * Show this root the tools a delegated child of `manifest` would be given.
   * @param {Record<string, any>} entry @param {any} agent @param {any} manifest @param {string} contractKind
   * @returns {boolean} whether the restriction changed
   */
  const grantCapabilityTools = (entry, agent, manifest, contractKind) => {
    const scope = rootScopes.get(agent)
    const changed = scope
      ? applyRootNarrowing(agent, [...scope.allowed, ...delegationToolFilter(manifest, { allowBash: true, contractKind })])
      : false
    const unseen = (manifest.tools ?? []).filter((/** @type {string} */ tool) => !agentSeesTool(ctx, agent, tool))
    if (unseen.length) {
      const registered = new Set(registeredToolNames(ctx))
      const described = unseen.map((/** @type {string} */ tool) => `${tool} (${registered.has(tool) ? 'registered, hidden from this session' : 'not registered'})`)
      diagnostics(entry.sessionId)?.degrade?.(`capability ${manifest.id}: tools this session cannot call: ${described.join(', ')}`)
    }
    return changed
  }

  /**
   * Settle the tools a root's next request carries before tool resolution.
   * @param {any} agent
   * @param {{inputs:{requestId:string,text:string}[],signal:AbortSignal}} claimed
   */
  const prepareRootRequest = async (agent, claimed) => {
    if (!agent?.session || isSubagentSession(agent)) return
    const entry = sessionState(String(agent.session.id ?? ''))
    const { signal } = claimed
    if (agent.status === 'idle' && claimed.inputs.length && config.attendancePublicKey) entry.unattended = true
    const cwd = String(agent.session.header?.cwd ?? '')
    // A queued request must not change the running turn, even while the
    // driver awaits turn-stopping. Stage bytes and proofs, then publish only
    // inside the synchronous claim of the corresponding inbox entry.
    if (entry.contextInjection) await entry.contextInjection.read
    if (signal.aborted) return
    const publish = await readBriefRevision(ctx, agent, entry, config, () => !signal.aborted, signal)
    if (signal.aborted) return
    // The session's one receipts file, read once. A receipt restricts by its request id alone; it lifts a restriction only when it
    // also signs the exact text the kernel claimed (`inputDigest`): a request id used again with other words proves nobody.
    const receiptsFile = claimed.inputs.length ? parseJson((await readFileAt(ctx, cwd, attendanceReceiptsFileFor(entry.sessionId), signal)) ?? undefined) : null
    const receipts = await Promise.all(claimed.inputs.map(async input => {
      const authority = verifyRunContextAuthority(attendanceReceiptFor(receiptsFile, input.requestId), {
        publicKey: config.attendancePublicKey ?? '', userId: config.attendanceUserId ?? '',
        projectId: config.attendanceProjectId ?? '', sessionId: entry.sessionId,
      })
      if (authority?.contextRevision !== input.requestId) return null
      return { ...authority, textMatches: authority.inputDigest !== null && authority.inputDigest === await sha256Hex(input.text) }
    }))
    if (signal.aborted) return
    const resolve = ctx.get('evimedNativeRoute')
    const inputs = typeof resolve === 'function'
      ? await Promise.all(claimed.inputs.map(async (input) => ({ requestId: input.requestId, textDigest: await sha256Hex(input.text) })))
      : []
    if (signal.aborted) return
    /** @type {any[]} */
    let contexts = []
    if (inputs.length) {
      try {
        contexts = await resolve(entry.sessionId, inputs)
      } catch (error) {
        if (signal.aborted) return
        // The route is an enhancement read from the control plane: without it the turn goes on unrouted, so it is
        // granted no capability scope, and ordinary work does not depend on the memory service (live 2026-12-15: a
        // capsule 401 failed every turn of a disposable project before the model was asked).
        diagnostics(entry.sessionId)?.degrade?.(`native route unavailable during tool preparation: ${errorMessage(error)}`)
      }
    }
    if (signal.aborted) return

    return (/** @type {number} */ turn) => {
      const revision = entry.preparedContextRevision ?? ''
      entry.cwd = cwd
      void publish?.()
      // A remount can meet a live root mid-turn, without the input that proved its attendance.
      const liveAtMount = !rootScopes.has(agent)
      applyRootNarrowing(agent, rootScopes.get(agent)?.allowed ?? [])
      entry.requestPrepared = undefined
      const authorityEnabled = Boolean(config.attendancePublicKey && config.attendanceUserId && config.attendanceProjectId)
      if (authorityEnabled && (liveAtMount || claimed.inputs.length)) entry.unattended = true
      // What the first message names, for the earlier-files block: a file the person attached to it is not an earlier conversation's.
      entry.claimedInputText = claimed.inputs.map((input) => String(input.text ?? '')).join('\n')
      if (entry.nativeRouteNeedsReset || turn > 0 && entry.nativeRouteTurn !== turn) {
        entry.nativeRouteNeedsReset = false
        entry.nativeRouteTurn = turn
        resetNativeGeoScope(entry, agent, applyRootNarrowing)
      }
      const scope = rootScopes.get(agent)
      if (scope) {
        for (const dispose of scope.fallback) dispose()
        scope.fallback = []
        if (entry.researchTeam && !entry.researchTeamTools) {
          const registered = new Set(registeredToolNames(ctx))
          entry.researchTeamTools = RESEARCH_TEAM_TOOLS.map(mcpToolName).filter(tool => registered.has(tool))
          applyRootNarrowing(agent, scope.allowed)
        }
      }
      const receiptUnattended = receipts.some(authority => authority?.unattended === true)
      const receiptsAttended = receipts.length > 0 && receipts.every(authority => authority?.unattended === false && authority.textMatches)
      const pending = entry.pendingAttendance
      if (pending && pending.issuedAtMs > entry.attendanceIssuedAtMs
        && claimed.inputs.some(input => input.requestId === pending.contextRevision)) {
        adoptAttendance(entry, pending)
      }
      // A valid index — older, or this very request's — proves its own origin, not the words the kernel now claims: without a
      // receipt that signs them, the claimed input is unattended until its native route proves a person below.
      if (receiptUnattended) entry.unattended = true
      else if (receiptsAttended) entry.unattended = false
      else if (authorityEnabled && claimed.inputs.length) entry.unattended = true
      if (revision !== entry.contextRevision && entry.routedCapability) {
        entry.nativeManagedDispatch = true
        entry.nativeGeoGrantOrphaned = false
        entry.inlineCapabilities.clear()
        applyRootNarrowing(agent, [])
      }
      if (inputs.length) {
        const matching = contexts.filter((/** @type {any} */ item) => inputs.some(input => input.requestId === item?.requestId && input.textDigest === item?.textDigest)
          && /^[a-f0-9]{64}$/.test(item?.digest ?? '') && typeof item?.route?.effectiveAgentId === 'string')
        // Only the native UI proxy creates these exact request+text snapshots in the control plane. Scheduled
        // dispatches never do, so a matching snapshot proves a person is attending this newly claimed input.
        if (!receiptUnattended && inputs.every(input => matching.some((/** @type {any} */ item) => item.requestId === input.requestId))) entry.unattended = false
        // Adoption uses the initiating input, never a union of queued requests or a later matching route.
        const selected = matching.find((/** @type {any} */ item) => item.requestId === inputs[0]?.requestId && item.textDigest === inputs[0]?.textDigest)
        const capabilityId = selected?.route.effectiveAgentId
        if (capabilityId) {
          const manifest = inlineManifest(entry, capabilityId)
          // An ordinary route is also authoritative: it removes a former
          // capability's tools. Unknown/internal ids never authorize tools.
          if (capabilityId === 'open-domain-answer' || (manifest && manifest.visibility !== 'internal')) {
            entry.nativeCapability = capabilityId === 'open-domain-answer' ? '' : capabilityId
            entry.nativeManagedDispatch = Boolean(entry.routedCapability && (revision !== entry.contextRevision
              || inputs.some(input => input.requestId === entry.contextRevision)))
            entry.nativeGeoGrantOrphaned = false
            entry.inlineCapabilities.clear()
            applyRootNarrowing(agent, [])
            adoptNativeGeoScope(entry, agent, selected, capabilityId, applyRootNarrowing)
          }
        }
      }
      const bound = boundCapability(entry)
      if (bound && !entry.inlineCapabilities.has(bound.capabilityId)) {
        const manifest = inlineManifest(entry, bound.capabilityId)
        if (manifest) grantCapabilityTools(entry, agent, manifest, inlineContractKind(manifest, bound.item?.contractKind ?? ''))
      }
      entry.preparedContextRevision = entry.contextRevision
      entry.requestPrepared = 'ready'
    }
  }

  /** @param {any} agent */
  const fallbackRootRequest = (agent) => {
    const entry = sessionState(String(agent.session.id ?? ''))
    entry.contextInjection = null // Invalidate any joined session-start read as well.
    entry.requestPrepared = 'failed'
    entry.unattended = true
    narrowRootTools(agent)
    const scope = rootScopes.get(agent)
    if (scope?.allowed.size && !scope.fallback.length) scope.fallback = restrictRoot(agent, new Set())
  }

  /**
   * Give this session what a delegated child would have been given for one
   * capability: its method, its persona, and the tools its manifest asks for.
   * @param {Record<string, any>} entry @param {any} agent @param {string} capabilityId
   * @param {{ contractKind?: string, item?: Record<string, any> | null }} [options]
   * @returns {Promise<boolean>}
   */
  const activateInlineCapability = async (entry, agent, capabilityId, options = {}) => {
    if (!agent || entry.subagent || !capabilityId) return false
    if (entry.inlineCapabilities.has(capabilityId)) return false
    const manifest = inlineManifest(entry, capabilityId)
    if (!manifest) return false
    const item = options.item ?? null
    const contractKind = inlineContractKind(manifest, options.contractKind ?? item?.contractKind ?? '')
    entry.inlineCapabilities.add(capabilityId)
    // Tools before the method: a method naming a tool the session cannot call
    // is worse than no method at all. A routed session's were already granted
    // while its first request was assembled (`prepareRootRequest`); a plan that
    // names the capability later is what relies on this call.
    grantCapabilityTools(entry, agent, manifest, contractKind)
    /** @type {{ name: string, body: string }[]} */
    let skillBodies = []
    try {
      skillBodies = await readSkillBodies(ctx, config.skillsDir, manifest)
    } catch (error) {
      diagnostics(entry.sessionId)?.degrade?.(`capability method unreadable: ${errorMessage(error)}`)
      return false
    }
    const method = capSkillBodies(skillBodies, { skillsDir: config.skillsDir })
    try {
      injectContext(agent, buildInlineMethod({
        manifest,
        item,
        contractKind,
        skillBodies: method.inline,
        deferredSections: method.deferred,
        capsuleMethods: conversationCapsuleMethods(ctx, entry.sessionId),
        reviewEnabled: config.reviewEnabled,
        skillsDir: config.skillsDir,
      }), name)
    } catch (error) {
      diagnostics(entry.sessionId)?.degrade?.(`inline capability method not injected: ${errorMessage(error)}`)
      return false
    }
    // The receipt. `skillsLoaded` is a deterministic property — was the method
    // in front of the model — and this is the same channel delegation writes it
    // through, read by the control plane out of the run-state projection.
    for (const skill of skillBodies) ctx.get('evimedDiagnostics')?.injectedSkill?.(skill.name)
    return true
  }

  /**
   * Hand this session the method of the capability it is working as, when
   * there is exactly one (`boundCapability`).
   * @param {Record<string, any>} entry @param {any} agent
   * @returns {Promise<void>}
   */
  const activateBoundCapability = async (entry, agent) => {
    if (!agent || entry.subagent) return
    const bound = boundCapability(entry)
    if (bound) await activateInlineCapability(entry, agent, bound.capabilityId, { item: bound.item, contractKind: bound.item?.contractKind ?? '' })
  }

  /**
   * A child's tools: the domain's allow-list for its capability and contract,
   * and the research server's quote locator when the deliverable carries an
   * evidence matrix and this deployment's server publishes it.
   * @param {any} manifest a validated capability manifest @param {string} contractKind
   * @returns {string[]}
   */
  const childToolFilter = (manifest, contractKind) => {
    const tools = delegationToolFilter(manifest, { allowBash: true, contractKind })
      .filter((tool) => tool !== SOCKET_TOOL_NAMES.capsuleRecall || ctx.get(CAPSULE_MEMORY_SERVICE) !== undefined)
    const locator = mcpToolName(QUOTE_LOCATOR)
    if (tools.includes(SOCKET_TOOL_NAMES.claimUpsert) && !tools.includes(locator) && registeredToolNames(ctx).includes(locator)) {
      tools.push(locator)
    }
    return tools
  }

  return {
    narrowRootTools,
    applyRootNarrowing,
    restrictRoot,
    inlineManifest,
    inlineContractKind,
    boundCapability,
    grantCapabilityTools,
    prepareRootRequest,
    fallbackRootRequest,
    activateInlineCapability,
    activateBoundCapability,
    childToolFilter,
  }
}
