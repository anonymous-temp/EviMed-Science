/** Fixed hosted-plugin proof. This is deliberately not a general tool runner. */
import { randomUUID } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RESEARCH_NATIVE_BUNDLES, nativeResearchToolProfileHolds } from '@evimed/domain'
import { loadHarnessModule } from '../index.mjs'
import SEAMS from '../seam-manifest.json' with { type: 'json' }
/** The citation bundle this runtime is built with: the seam manifest names it, and a test holds the name equal to `deps-version.json`. */
const CITE_VERSION = SEAMS.plugins['dsh-cite']
export const CITATION_TOOLS = Object.freeze(['cite_lookup', 'cite_format', 'cite_bibtex', 'cite_check', 'cite_health'])
/** Actual Loader state of the two admitted optional client integrations; no profile administration is exposed.
 * The loader is read where this context has one (`ctx.get`), never injected: the probe also proves citations and
 * extensions, and a runtime without the loader service loses only this one proof (`extension_probe_unavailable`).
 * @param {any} ctx */
export async function builtinPluginState(ctx) {
  const loader = typeof ctx.get === 'function' ? ctx.get('loader') : undefined
  if (!loader || typeof loader.entries !== 'function') throw probeFailure('extension_probe_unavailable')
  const { readPluginInventory } = await loadHarnessModule('@deepseek-ai/dsh-host-plugin-inventory')
  const inventory = await readPluginInventory({ get: (/** @type {string} */ name) => ctx.get(name), loader })
  return { items: Object.entries({ annotation: 'dsh-annotation', mermaid: 'ui-mermaid' }).map(([id, rowId]) => {
    const rows = inventory.entries.filter((/** @type {any} */ entry) => entry.entryId === rowId)
    if (rows.length !== 1 || rows[0].enabled && rows[0].fiberPhase !== 'active') throw probeFailure('extension_probe_config_invalid')
    return { id, enabled: rows[0].enabled }
  }) }
}
/**
 * What `evimedPlugins/builtin` answers: the loader's actual state, and whether it is what this kernel's own launch
 * environment expected (`matchesLaunch`). The control plane decides the proof by comparing the state with the profile it
 * wrote itself (`probePersonalSkillGeneration`, the runtime's `builtinPlugins`). The environment is the controller's, from
 * another container whose deployment flags can disagree with the web's, so a disagreement is reported here and never
 * refuses the proof: it used to fail every personal-generation proof on such a deployment.
 * @param {{items:{id:string,enabled:boolean}[]}} state @param {unknown} disabledClientBundles
 */
export function builtinProof(state, disabledClientBundles) {
  const expected = Array.isArray(disabledClientBundles) ? disabledClientBundles : null
  return { ...state, matchesLaunch: expected ? state.items.every(item => item.enabled !== expected.includes(item.id)) : null }
}
/** Read the installed package selected by the bundle's own module resolver.
 * @param {string} manifestUrl */
export async function installedCitationVersion(manifestUrl) {
  const manifest = JSON.parse(await readFile(new URL(manifestUrl), 'utf8'))
  if (manifest.name !== 'dsh-cite' || manifest.version !== CITE_VERSION) throw new Error('citation_binary_unapproved')
  return manifest.version
}

/**
 * The configurations the citation bridge is live with in this runtime, one
 * entry per mount, removed when the mount is disposed. No process-global
 * Cordis service is published.
 *
 * What it is keyed by is the point. It used to be keyed by the agent the
 * bridge's context belonged to, read with this package's own `scopeOf`, and
 * looked up along the probe agent's scope chain. Both halves read
 * `@deepseek-ai/dsh-scope`, whose scope tag is a module-local
 * `Symbol('dsh.scope')` and whose parent links are a module-local WeakMap; in
 * the runtime image the kernel's agent machinery runs from the CLI's install
 * while this package, inside the profile seed, resolves the seed's own copy --
 * two module instances, two symbols -- so `scopeOf` answered `undefined` for
 * every kernel context: nothing was ever registered and the probe's own setup
 * found no agent (`citation_probe_agent_unavailable`, production 2026-09-27).
 *
 * Nothing here needs a scope. The bridge is a row of the preset's standing
 * composition -- mounted once and joined by every agent on that preset -- and
 * its configuration is read from the container's environment
 * (`EVIMED_CITE_*`), so every live mount in one runtime carries the same
 * values. Which agent sees the tools is the kernel's own answer
 * (`ctx.tools.get(name, agent)`), asked of the kernel's own registry.
 * @type {Set<Readonly<Record<string, any>>>}
 */
const citationRegistrations = new Set()
/** Standing preset registrations, removed with their native contexts. */
const extensionRegistrations = new Set()
/** Actual definitions installed by the five first-party research bundles. */
const researchRegistrations = new Set()
const RESEARCH_TOOLS = Object.freeze(Object.fromEntries(Object.entries(RESEARCH_NATIVE_BUNDLES).map(([id, spec]) => [id, spec.tools])))
/** @param {any} ctx @param {{extensionId:string, definitions:Map<string,any>}} configuration */
export async function registerResearchConfiguration(ctx, configuration) {
  const expected = RESEARCH_TOOLS[configuration.extensionId]
  if (!expected || !(configuration.definitions instanceof Map) ||
      JSON.stringify([...configuration.definitions.keys()].sort()) !== JSON.stringify([...expected].sort())) {
    throw probeFailure('extension_probe_config_invalid')
  }
  const value = { extensionId: configuration.extensionId, definitions: new Map(configuration.definitions) }
  ctx.effect(() => { researchRegistrations.add(value); return () => { researchRegistrations.delete(value) } })
}
/** Verify both absence and identity against the kernel's agent-scoped registry.
 * @param {any} ctx @param {any} agent @param {string[]} enabledIds */
export function verifyResearchAgent(ctx, agent, enabledIds) {
  if (!Array.isArray(enabledIds) || new Set(enabledIds).size !== enabledIds.length ||
      enabledIds.some(id => !Object.hasOwn(RESEARCH_TOOLS, id))) throw probeFailure('extension_probe_config_invalid')
  for (const [id, names] of Object.entries(RESEARCH_TOOLS)) {
    const registrations = [...researchRegistrations].filter(value => value.extensionId === id)
    for (const name of names) {
      const actual = ctx.tools.get(name, agent)
      if (enabledIds.includes(id) ? !actual || !registrations.some(value => value.definitions.get(name) === actual) : Boolean(actual)) {
        throw probeFailure('extension_probe_registrations_invalid', `research:${id}:${name} selected=${enabledIds.includes(id)} visible=${Boolean(actual)} registrations=${registrations.length}`)
      }
    }
  }
}
/** @param {any} ctx @param {any} configuration */
export async function registerExtensionConfiguration(ctx, configuration) {
  const value = { plugins: globalThis.structuredClone(configuration.plugins), definitions: new Map(configuration.definitions) }
  ctx.effect(() => { extensionRegistrations.add(value); return () => { extensionRegistrations.delete(value) } })
}
/** Exact native definitions and independent citation configuration, not a generic health flag.
 * @param {any} ctx @param {any} agent */
export async function verifyExtensionAgent(ctx, agent) {
  const values = [...extensionRegistrations]
  const distinct = new Set(values.map(value => JSON.stringify(value.plugins)))
  if (!values.length || distinct.size !== 1) throw probeFailure('extension_probe_config_invalid')
  /** @type {any[]} */ const plugins = values[0].plugins
  const citation = liveCitationConfiguration()
  const legacy = plugins.find(plugin => plugin.compatibility === 'legacy-citation-v1')
  if (legacy && (legacy.extensionId !== 'dsh-cite' || legacy.enabled !== citation.enabled || legacy.configRevision !== citation.revision
    || legacy.settings.timeoutMs !== citation.timeoutMs)) throw probeFailure('extension_probe_config_invalid')
  const citationTools = CITATION_TOOLS.filter(name => Boolean(ctx.tools.get(name, agent)))
  if (citationTools.length !== (citation.enabled ? CITATION_TOOLS.length : 0)) throw probeFailure('extension_probe_registrations_invalid', `citation enabled=${citation.enabled} registered=${citationTools.length}`)
  const external = plugins.filter(plugin => plugin.compatibility !== 'legacy-citation-v1')
  const native = external.filter(plugin => plugin.executionClass === 'managed-native')
  const isolated = external.filter(plugin => plugin.executionClass !== 'managed-native')
  if (isolated.length > 1 || native.length > 5 || new Set(external.map(plugin => plugin.extensionId)).size !== external.length
    || native.some(plugin => !nativeResearchToolProfileHolds(plugin))) throw probeFailure('extension_probe_config_invalid')
  verifyResearchAgent(ctx, agent, native.filter(plugin => plugin.enabled).map(plugin => plugin.extensionId))
  for (const name of ['doc_read', 'doc_write']) {
    const actual = ctx.tools.get(name, agent)
    if (isolated[0]?.enabled ? !actual || !values.some(value => value.definitions.get(name) === actual) : Boolean(actual)) throw probeFailure('extension_probe_registrations_invalid', `document:${name} selected=${Boolean(isolated[0]?.enabled)} visible=${Boolean(actual)}`)
  }
  return { inventory: plugins.map(plugin => ({ extensionId: plugin.extensionId, artifactDigest: plugin.artifactDigest,
    configRevision: plugin.configRevision, configDigest: plugin.configDigest, enabled: plugin.enabled })), citation: {
    enabled: citation.enabled, revision: citation.revision, timeoutMs: citation.timeoutMs, binaryVersion: citation.binaryVersion,
  }, tools: ['doc_read', 'doc_write', ...Object.values(RESEARCH_TOOLS).flat()].filter(name => Boolean(ctx.tools.get(name, agent))) }
}
/** Target-session facts do not authorize a caller, child, or request. @param {any} ctx @param {string} sessionId */
export function extensionInvocationFacts(ctx, sessionId) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(sessionId)) throw probeFailure('extension_probe_agent_unavailable')
  const agent = ctx.agents.get(sessionId)
  if (!agent || agent.id !== sessionId || agent.session?.header?.id !== sessionId) throw probeFailure('extension_probe_agent_unavailable')
  if (!['idle', 'running'].includes(agent.status) || ![undefined, 'subagent'].includes(agent.session.header.origin)) throw probeFailure('extension_probe_agent_unavailable')
  const values = [...extensionRegistrations]
  if (!values.length || new Set(values.map(value => JSON.stringify(value.plugins))).size !== 1) throw probeFailure('extension_probe_config_invalid')
  const tools = ['doc_read', 'doc_write'].filter(name => {
    const actual = ctx.tools.get(name, agent)
    return actual && values.some(value => value.definitions.get(name) === actual)
  })
  return { sessionId, agentId: agent.id, tools, running: agent.status === 'running', origin: agent.session.header.origin === 'subagent' ? 'subagent' : 'root' }
}
/** @param {any} ctx @param {any} configuration */
export async function registerCitationConfiguration(ctx, configuration) {
  const value = Object.freeze({ ...configuration })
  ctx.effect(() => {
    citationRegistrations.add(value)
    return () => { citationRegistrations.delete(value) }
  })
}

/** The one citation configuration this runtime is live with. */
function liveCitationConfiguration() {
  const distinct = [...new Map([...citationRegistrations].map((value) => [JSON.stringify(value), value])).values()]
  if (!distinct.length) throw probeFailure('citation_probe_config_invalid', 'no citation configuration is registered in this runtime')
  if (distinct.length > 1) throw probeFailure('citation_probe_config_invalid', `${distinct.length} different citation configurations are live in this runtime`)
  return distinct[0]
}

/** Includes durable pending input and maintenance, whose public status is idle.
 * @param {any} ctx */
export async function pluginRuntimeBusy(ctx) {
  for (const agent of ctx.agents.list()) {
    if (agent.status !== 'idle' || agent.inbox.hasPending) return true
    try { await agent.runMaintenance(async () => {}) } catch { return true }
    if (agent.status !== 'idle' || agent.inbox.hasPending) return true
  }
  return false
}

/**
 * A probe failure that says which check failed and why, not only that one did.
 *
 * The code stays the first word, so every reader matching on it still matches;
 * what follows is the reason, bounded and on one line. The reasons are the
 * probe's own findings and the citation tools' own error text, which the
 * managed transport already reduces to its codes (no address, no token).
 * The first production apply (2026-09-27) failed with nothing recorded but a
 * bare code, which could not tell a token the runtime could not read from a
 * gateway it could not reach from a source that said no.
 * @param {string} code @param {string} [reason]
 */
function probeFailure(code, reason = '') {
  // eslint-disable-next-line no-control-regex
  const detail = String(reason).replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, 240)
  return new Error(detail ? `${code}: ${detail}` : code)
}

/**
 * The managed transport's own failures that are this deployment's, not the
 * source's: the runtime was given no gateway or token file, it cannot read the
 * token, or it cannot reach the control plane's gateway. The names are the
 * codes `createManagedFetch` in the socket's citation bridge throws -- a closed
 * vocabulary.
 */
const TRANSPORT_FAILURES = Object.freeze({
  citation_gateway_unconfigured: 'the runtime was given no source gateway or token file',
  citation_gateway_token_unavailable: 'the runtime could not read its gateway token',
  citation_gateway_unavailable: 'the runtime could not reach the source gateway',
})

/**
 * Gateway statuses that are the gateway's own refusal and never a source's:
 * `publicSourceGateway.mjs` passes an upstream 404 and 429 through, maps every
 * other upstream 4xx to 400 and every 5xx to 502, and answers 401 only for a
 * token it does not accept and 403 only for an endpoint its policy refuses.
 */
const GATEWAY_REFUSALS = Object.freeze({
  401: 'the source gateway refused the runtime token',
  403: 'the source gateway refused the approved endpoint',
})

/**
 * What one `cite_health` call says about the source behind the gateway, kept
 * apart from the configuration proof.
 *
 * The proof is what the control plane owns -- the build, the revision, the
 * switch, the settings and the tools registered -- plus a transport it can
 * use: a token the runtime reads and the gateway accepts. Those failures throw.
 * Everything past the gateway is Crossref, measured at about a quarter of
 * requests timing out from the production host (2026-09-26 audit), and a proof
 * that needed a live answer from it failed applies at random. So the source's
 * health is reported, `{ ok, code }`, and never fails the proof: `code` is
 * `http_<status>` for a status the gateway passed on, one of the transport's
 * own codes (`citation_gateway_timeout`, `citation_response_too_large`), or
 * `cite_health_failed` for anything else.
 *
 * `cite_health` reports its checks as the pinned dsh-cite writes them (the
 * version this probe approves, `CITE_VERSION` above; its health code is the
 * same in 0.3.2 and 0.3.5): `HTTP <status>` for an answer, the thrown error's
 * message for a transport failure.
 * @param {any} health the `cite_health` result
 * @returns {{ ok: boolean, code: string | null }}
 */
export function citationUpstreamHealth(health) {
  if (health?.ok === true) return { ok: true, code: null }
  const checks = Array.isArray(health?.checks) ? health.checks : []
  const text = checks.filter((/** @type {any} */ check) => check?.ok !== true).map((/** @type {any} */ check) => String(check?.detail ?? '')).join(' ')
  const transport = Object.keys(TRANSPORT_FAILURES).find(code => new RegExp(`\\b${code}\\b`, 'u').test(text))
  if (transport) throw probeFailure('citation_probe_gateway_failed', `${TRANSPORT_FAILURES[/** @type {keyof typeof TRANSPORT_FAILURES} */ (transport)]} (${transport})`)
  const status = /\bHTTP (\d{3})\b/u.exec(text)?.[1]
  if (status && Object.hasOwn(GATEWAY_REFUSALS, status)) {
    throw probeFailure('citation_probe_gateway_failed', `${GATEWAY_REFUSALS[/** @type {keyof typeof GATEWAY_REFUSALS} */ (Number(status))]} (HTTP ${status})`)
  }
  if (status) return { ok: false, code: `http_${status}` }
  const own = /\b(citation_gateway_timeout|citation_response_too_large)\b/u.exec(text)?.[1]
  if (own) return { ok: false, code: own }
  // `cite_health` and the managed transport time out at the same moment, and
  // when the tool's own timer wins, what it reports is the platform's
  // `TimeoutError` message rather than the transport's code. Measured on a
  // local kernel with a source slower than the timeout (2026-09-27).
  if (text.includes('The operation was aborted due to timeout')) return { ok: false, code: 'citation_gateway_timeout' }
  return { ok: false, code: 'cite_health_failed' }
}

/** Read the metadata provided in that same Agent scope, then its real registry.
 *
 * The proof holds the configuration the control plane owns and a usable
 * transport; the source's own health rides beside it as `upstream`
 * (`citationUpstreamHealth`), `null` when the tools are switched off and there
 * is nothing to ask.
 * @param {any} ctx @param {any} agent */
export async function verifyCitationAgent(ctx, agent) {
  const config = liveCitationConfiguration()
  if (config.binaryVersion !== CITE_VERSION || !Number.isSafeInteger(config.timeoutMs)
    || config.timeoutMs < 2000 || config.timeoutMs > 15000 || !Number.isSafeInteger(config.revision)
    || config.revision < 0 || typeof config.enabled !== 'boolean') {
    throw probeFailure('citation_probe_config_invalid', `binaryVersion=${config.binaryVersion} timeoutMs=${config.timeoutMs} revision=${config.revision} enabled=${config.enabled}`)
  }
  const tools = CITATION_TOOLS.filter(name => Boolean(ctx.tools.get(name, agent)))
  if (tools.length !== (config.enabled ? CITATION_TOOLS.length : 0)) {
    throw probeFailure('citation_probe_registrations_invalid', `enabled=${config.enabled}, registered ${tools.length ? tools.join(',') : 'none'}`)
  }
  /** @type {{ ok: boolean, code: string | null } | null} */
  let upstream = null
  if (config.enabled) {
    const [{ Context }, { ToolRuntime }, { SystemPrompt }, { NativeToolRegistry }] = await Promise.all([
      loadHarnessModule('@deepseek-ai/cordis'), loadHarnessModule('@deepseek-ai/dsh-tools'),
      loadHarnessModule('@deepseek-ai/dsh-system-prompt'), loadHarnessModule('@deepseek-ai/dsh-tool-registry-native'),
    ])
    // Use the identical registered definitions in an owned native pipeline.
    // Native argument/output validation and cancellation still apply, while
    // probe results cannot notify the research host's business observers.
    const isolated = new Context()
    try {
      new SystemPrompt(isolated, { includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: { get: () => '' }, personaSuffix: { get: () => '' } })
      const pipeline = new ToolRuntime(isolated)
      // From 0.2.2 a registry runs nothing by itself: its executor is the composition's `tool-registry-native`, and a call is a batch of one.
      pipeline.setRoot(new NativeToolRegistry())
      for (const name of tools) pipeline.register(ctx.tools.get(name, agent))
      // One call, `cite_health`: it exercises the registered definition, the
      // managed transport and the token, and it is the whole of what the
      // source is asked. A DOI lookup used to follow it, a second Crossref
      // request per probe that proved nothing about the configuration.
      await agent.runMaintenance(async (/** @type {AbortSignal} */ signal) => {
        const batch = await pipeline.execute({ agent,
          calls: [{ type: 'tool-call', id: `evimed-plugin-cite_health-${Date.now()}`, name: 'cite_health', arguments: '{}' }],
          signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs + 2000)]) })
        const result = batch.results[0].result
        // The native pipeline refusing the registered definition -- its input
        // or output schema, a denial -- is the registration failing, not the
        // source: `cite_health` reports a transport or source failure in its
        // result and throws only when this call itself is cancelled.
        if (result.isError) throw probeFailure('citation_probe_gateway_failed', `cite_health: ${result.error?.message ?? 'failed'}`)
        upstream = citationUpstreamHealth(result.value)
      })
    } finally { await isolated.fiber.dispose() }
  }
  return { binaryVersion: config.binaryVersion, enabled: config.enabled, revision: config.revision, timeoutMs: config.timeoutMs, tools, upstream }
}

/** Bounded platform probes cross the authenticated kernel wire.
 * @param {any} ctx @param {{disabledClientBundles?:string[]}} [options] */
export async function registerPluginProbe(ctx, options = {}) {
  const { TypertRemoteService, Remote } = await loadHarnessModule('@deepseek-ai/dsh-typert-protocol')
  /** @type {((this:any)=>void)[]} */
  const initializers = []
  class PluginProbe extends TypertRemoteService {
    constructor() {
      super(ctx, 'evimedPlugins')
      for (const initialize of initializers) initialize.call(this)
    }
    async status() { return { busy: await pluginRuntimeBusy(ctx) } }
    async memoryRegistration() { return ctx.get('evimedMemoryBridge')?.registration?.() ?? null }
    async builtin() { return builtinProof(await builtinPluginState(ctx), options.disabledClientBundles) }
    async verify() { return this.probe(false) }
    async verifyExtensions() { return this.probe(true) }
    /** @param {{sessionId:string}} request */
    async extensionInvocationFacts(request) {
      if (!request || Object.keys(request).join(',') !== 'sessionId') throw probeFailure('extension_probe_agent_unavailable')
      return extensionInvocationFacts(ctx, request.sessionId)
    }
    /** @param {boolean} extensions */
    async probe(extensions) {
      if (await pluginRuntimeBusy(ctx)) throw probeFailure('citation_probe_runtime_busy', 'an agent is running, has queued input or is in maintenance')
      const { Context } = await loadHarnessModule('@deepseek-ai/cordis')
      const workspace = await mkdtemp(path.join(tmpdir(), 'evimed-plugin-check-'))
      try {
        // Receiver filters are installed on these exact unpublished instances,
        // before SessionStore.enter captures its lifecycle carrier. No host
        // listener, prototype, user-supplied id or durable identity is changed.
        const handle = await ctx.agents.create({
          sessionId: `evimed_plugin_${randomUUID()}`,
          meta: { cwd: workspace, agentPreset: 'evimed-universal' },
          signal: AbortSignal.timeout(45000),
          // The kernel hands setup the agent it is creating
          // (`setup(agent.ctx, agent)`). It used to be recovered with this
          // package's own `scopeOf(agentCtx)`, which reads another module's
          // symbol in the runtime image and found nothing: every production
          // probe failed here. `Context.filter` is safe to take from any
          // copy -- cordis registers its symbols with `Symbol.for`.
          setup: async (/** @type {any} */ agentCtx, /** @type {any} */ agent) => {
            if (!agent?.session) throw probeFailure('citation_probe_agent_unavailable', 'the kernel handed setup no agent with a session')
            Object.defineProperty(agent, Context.filter, { value: () => false })
            Object.defineProperty(agent.session, Context.filter, { value: () => false })
            await ctx.agentPresets.mount(agentCtx, 'evimed-universal')
          },
        })
        try { return extensions ? await verifyExtensionAgent(ctx, handle.agent) : await verifyCitationAgent(ctx, handle.agent) }
        finally { await handle.dispose() }
      } finally { await rm(workspace, { recursive: true, force: true }) }
    }
  }
  for (const name of ['status', 'memoryRegistration', 'builtin', 'verify', 'verifyExtensions', 'extensionInvocationFacts']) Remote(PluginProbe.prototype[name], {
    kind: 'method', name, static: false, private: false,
    addInitializer: (/** @type {(this:any)=>void} */ initialize) => initializers.push(initialize),
  })
  return new PluginProbe()
}
