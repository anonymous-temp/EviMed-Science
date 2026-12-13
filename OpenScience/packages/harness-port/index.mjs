/* global AbortController */
/**
 * `@evimed/harness-port` — the anti-corruption layer.
 *
 * Hidden knowledge: every point at which EviMed touches DeepSeek Harness.
 * DSH states plainly that it makes no compatibility promises before its first
 * tagged release and will "rename or repackage freely"; eleven days produced
 * ten npm versions. The response is not to hope, it is to make the contact
 * surface one package: this one. `@deepseek-ai/*` may be imported here and
 * nowhere else — including in a JSDoc `import()` type, which ESLint and a CI
 * grep both enforce — and every seam enters through exactly one export below.
 *
 * The exports own their own shapes rather than forwarding DSH's, because a
 * rename table only survives renames. `seam-manifest.json` is the single source
 * the port's exports, the startup probe, the lint allow-list, the contract
 * tests and the control plane's method allow-list all derive from.
 *
 * @module @evimed/harness-port
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import SEAMS from './seam-manifest.json' with { type: 'json' }
import {
  KNOWN_TURN_END_KINDS,
  toArgs,
  toSessionEvent,
  toSessionRef,
  toStepInfo,
  toSubagentOutcome,
  toToolCall,
  toToolOutcome,
  toTurnEnd,
  toUsage,
} from './src/convert.mjs'
import { HOOK_SOFT_WAIT_MS, waitOnHook } from './src/hookWait.mjs'

export { SEAMS }
export { HOOK_SOFT_WAIT_MS, waitOnHook }

/**
 * A deployment opt-in without exposing the Node environment to sandboxed plugins.
 * Read at use time, like settings supplied through a plugin row; only the literal `1` enables it.
 * @param {string} name
 * @returns {boolean}
 */
export function isLaunchFlagEnabled(name) {
  return globalThis.process?.env?.[name] === '1'
}

export {
  KNOWN_TURN_END_KINDS,
  toArgs,
  toSessionEvent,
  toSessionRef,
  toStepInfo,
  toSubagentOutcome,
  toToolCall,
  toToolOutcome,
  toTurnEnd,
  toUsage,
}

/**
 * Lazily imported DSH modules.
 *
 * Static `import` of `@deepseek-ai/*` at module load would make this package
 * unloadable outside a harness process — and the control plane, the contract
 * tests and the SKILL rewrite script all import it for its manifest and its
 * conversion functions without a harness anywhere. So the harness modules load
 * on first use, and a missing one produces a named error rather than a module
 * resolution failure three frames up.
 * @type {Map<string, Promise<any>>}
 */
const loaded = new Map()

/** Context produced after an inbox claim belongs to the entering step. */
const enteringStepContext = new WeakMap()

/**
 * Kernel packages this port must never import itself.
 *
 * `loadHarnessModule` resolves from this package's own location, and in the
 * runtime image that is inside the profile seed, while the kernel's agent
 * machinery runs from the CLI's install: two copies of every kernel package
 * both sides import (measured on a seed projected the way the container boots,
 * 2026-09-27). A package whose state is plain data or `Symbol.for` survives
 * that; `@deepseek-ai/dsh-scope` does not -- its scope tag is a module-local
 * `Symbol('dsh.scope')` and its parent links a module-local WeakMap -- so its
 * `scopeOf` answered `undefined` for every kernel context and every production
 * plugin probe failed. What a scope would have answered comes from the kernel
 * itself instead: the agent its factory hands `setup`, and its own tool
 * registry (`src/pluginProbe.mjs`).
 */
const KERNEL_SINGLETON_PACKAGES = new Set(['@deepseek-ai/dsh-scope'])

/**
 * The file a kernel package resolves to inside the running kernel's OWN
 * install, or null when this process is not a kernel or the kernel does not
 * carry the package.
 *
 * Why this exists. In the runtime image the kernel runs from the CLI's global
 * install (`/usr/local/lib/node_modules/@deepseek-ai/dsh`), while this package
 * sits inside the profile seed, whose pnpm store holds a second copy of every
 * kernel package. A bare `import()` from here resolves by this file's
 * location, so it reached the seed's copies: at 0.1.5-rc.2, measured on a seed
 * projected the way a container boots, `dsh-storage-domain`,
 * `dsh-typert-protocol` and `schemastery` all came from the seed while the
 * kernel used the CLI's. Anything compared by identity then fails quietly — a
 * `defineTool` parameter error is the seed's `HarnessError`, which the
 * kernel's `errorInfo` does not recognise, so the tool result loses its
 * `{ name, code }`. 0.1.7's loader happens to hand plugin code the kernel's
 * `dsh-*` copies (same measurement, 2026-09-28) but still not `schemastery`,
 * and nothing documents it; resolving from the kernel's install is what makes
 * one copy a property of this code rather than of the loader.
 *
 * The kernel is found from the process entry (`process.argv[1]`, the `dsh`
 * bin), whose nearest `package.json` must name `@deepseek-ai/dsh`. The
 * package's own `package.json` is resolved there and its `exports["."]` read
 * the way an ESM `import` reads it (`import`, then `node`, then `default`), so
 * the file is the one the kernel itself imports — not a CommonJS twin.
 *
 * @param {string} specifier a bare package name
 * @param {string | undefined} [entry] the process entry; injectable for tests
 * @returns {Promise<string | null>} a `file:` URL
 */
export async function kernelModuleUrl(specifier, entry = globalThis.process?.argv?.[1]) {
  if (!entry || typeof entry !== 'string') return null
  try {
    const [{ createRequire }, fs, path, { pathToFileURL }] = await Promise.all([
      import('node:module'), import('node:fs'), import('node:path'), import('node:url'),
    ])
    let dir = path.dirname(fs.realpathSync(entry))
    /** @type {string | null} */
    let kernel = null
    for (;;) {
      const manifest = path.join(dir, 'package.json')
      if (fs.existsSync(manifest)) {
        if (JSON.parse(fs.readFileSync(manifest, 'utf8')).name === '@deepseek-ai/dsh') kernel = manifest
        break
      }
      const up = path.dirname(dir)
      if (up === dir) break
      dir = up
    }
    if (!kernel) return null
    const packageJson = createRequire(kernel).resolve(`${specifier}/package.json`)
    const pkg = JSON.parse(fs.readFileSync(packageJson, 'utf8'))
    if (pkg.name !== specifier) return null
    /** @param {unknown} node @returns {string | null} */
    const pick = (node) => {
      if (typeof node === 'string') return node
      if (node && typeof node === 'object') {
        for (const condition of ['import', 'node', 'default']) {
          const found = pick(/** @type {Record<string, unknown>} */ (node)[condition])
          if (found) return found
        }
      }
      return null
    }
    const exported = pkg.exports && typeof pkg.exports === 'object' && '.' in pkg.exports ? pkg.exports['.'] : pkg.exports
    const target = pick(exported) ?? pkg.module ?? pkg.main ?? 'index.js'
    return pathToFileURL(path.join(path.dirname(packageJson), target)).href
  } catch {
    // Not resolvable from the kernel: the package is not part of its install
    // (a profile-only row), or this is not a kernel. The bare import below is
    // then the same resolution the kernel's loader makes for the profile.
    return null
  }
}

/**
 * @param {string} specifier
 * @returns {Promise<any>}
 */
export async function loadHarnessModule(specifier) {
  if (!Object.prototype.hasOwnProperty.call(SEAMS.packages, specifier)) {
    throw new Error(`evimed: ${specifier} is not listed in seam-manifest.packages`)
  }
  if (KERNEL_SINGLETON_PACKAGES.has(specifier)) {
    throw new Error(`evimed: ${specifier} holds kernel state in module-local symbols; importing it here reaches a second copy in the runtime image -- read it through the kernel's own objects`)
  }
  if (!loaded.has(specifier)) {
    loaded.set(specifier, kernelModuleUrl(specifier)
      .then((url) => import(/* @vite-ignore */ url ?? specifier))
      .catch((error) => {
        loaded.delete(specifier)
        throw new Error(`evimed: seam package ${specifier} is unavailable: ${error?.message ?? error}`)
      }))
  }
  return loaded.get(specifier)
}

/**
 * The port's vocabulary, republished from its entry point.
 *
 * These typedefs live in `src/types.mjs` and were reachable only by that path.
 * Consumers wrote `import('@evimed/harness-port').ToolCall` — the shape the
 * package boundary implies — and got "has no exported member", silently, for as
 * long as nothing typechecked them. `packages/socket` referenced three of them
 * and was never in the CI typecheck at all.
 *
 * Re-exported rather than moved: `src/types.mjs` is where the conversions that
 * produce these shapes are documented, and splitting the definition from the
 * conversion is how the two drift.
 *
 * @typedef {import('./src/types.mjs').ToolCall} ToolCall
 * @typedef {import('./src/types.mjs').ToolOutcome} ToolOutcome
 * @typedef {import('./src/types.mjs').StepInfo} StepInfo
 * @typedef {import('./src/types.mjs').SessionRef} SessionRef
 * @typedef {import('./src/types.mjs').SubagentRequest} SubagentRequest
 * @typedef {import('./src/types.mjs').SubagentOutcome} SubagentOutcome
 * @typedef {import('./src/types.mjs').InjectedMessage} InjectedMessage
 * @typedef {import('./src/types.mjs').PromptSection} PromptSection
 * @typedef {import('./src/types.mjs').NormalizedSessionEvent} NormalizedSessionEvent
 */

/** What a caught value says about itself.
 *
 *  A `catch` binding is `{}` under checkJs, so `error?.message` does not
 *  compile even though it is right at runtime — and the tempting repair is to
 *  drop the message and keep `String(error)`, which turns every probe failure
 *  into `[object Object]`. One narrowing, used by both probes.
 *  @param {unknown} error @returns {string} */
function errorMessage(error) {
  const named = /** @type {{ message?: unknown }} */ (error ?? {})
  return typeof named.message === 'string' && named.message ? named.message : String(error)
}

/** Test seam: lets the consistency suite install fakes without a harness install.
 *  @param {string} specifier @param {unknown} value */
export function __setHarnessModule(specifier, value) {
  loaded.set(specifier, Promise.resolve(value))
}

/* ------------------------------------------------------------------ tools */

/**
 * Defines a model-facing tool from the port's own spec shape.
 *
 * Every EviMed tool answers in one envelope — `{ok, code?, data?, issues?}` —
 * so the model learns one failure shape instead of eight (§14 rule 15). The
 * envelope is applied here rather than in each tool, which is also why the
 * output schema is written once, with `additionalProperties: true` on the
 * object root (a community-documented trap: a closed object root makes the
 * adapter drop fields silently).
 *
 * @param {{
 *   name: string,
 *   description: string,
 *   parameters: Record<string, any>,
 *   dataSchema?: Record<string, any>,
 *   timeoutMs?: number,
 *   concurrencySafe?: boolean,
 *   execute: (args: Record<string, any>, call: import('./src/types.mjs').ToolCall) => Promise<{ok: boolean, code?: string, data?: any, issues?: any[], concludeTurn?: boolean}>,
 * }} spec
 * @returns {Promise<any>} a registry-ready DSH tool definition
 */
export async function defineTool(spec) {
  const { defineTool: dshDefineTool } = await loadHarnessModule('@deepseek-ai/dsh-tools')
  return dshDefineTool({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    ...(spec.timeoutMs ? { timeoutMs: spec.timeoutMs } : {}),
    ...(spec.concurrencySafe === undefined ? {} : { isConcurrencySafe: () => Boolean(spec.concurrencySafe) }),
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          data: { type: 'json' },
          issues: { type: 'array', items: { type: 'json' } },
        },
      },
      render: (/** @type {unknown} */ _args, /** @type {unknown} */ value) => [{ type: 'text', text: renderEnvelope(value) }],
    },
    /** @param {Record<string, any>} args @param {Record<string, any>} exec */
    async execute(args, exec) {
      const call = toToolCall(exec)
      const result = await spec.execute(/** @type {Record<string, any>} */ (args ?? {}), call)
      if (result?.concludeTurn && result.ok) exec.concludeTurn()
      return {
        ok: Boolean(result?.ok),
        ...(result?.code ? { code: result.code } : {}),
        ...(result?.data === undefined ? {} : { data: result.data }),
        ...(result?.issues ? { issues: result.issues } : {}),
      }
    },
  })
}

/**
 * The one text projection of the envelope the model reads. Kept here so the
 * model sees the same layout from every EviMed tool.
 * @param {any} value
 * @returns {string}
 */
export function renderEnvelope(value) {
  const envelope = value && typeof value === 'object' ? value : { ok: false, code: 'invalid_result' }
  const lines = [envelope.ok ? 'ok' : `failed: ${envelope.code ?? 'unknown'}`]
  if (envelope.data !== undefined) lines.push(JSON.stringify(envelope.data, null, 2))
  for (const issue of Array.isArray(envelope.issues) ? envelope.issues : []) {
    const record = issue && typeof issue === 'object' ? issue : { message: String(issue) }
    const where = record.path ? ` [${record.path}${record.line ? `:${record.line}` : ''}]` : ''
    lines.push(`- (${record.severity ?? 'required'}) ${record.code ?? ''}${where} ${record.message ?? ''}`.trim())
  }
  return lines.join('\n')
}

/**
 * Registers a tool in the calling scope.
 * @param {any} ctx @param {any} tool @returns {() => void}
 */
export function registerTool(ctx, tool) {
  return ctx.tools.register(tool)
}

/**
 * Narrow the tools one agent sees, in that agent's own scope.
 *
 * Through `agent.ctx` and nowhere else: the kernel's registry intersects every
 * restriction on an agent's scope chain, so a restriction registered in the
 * preset's scope would narrow every child joined under it too (spec §9.7). A
 * child joins the preset's standing scope, not its parent's, so a restriction
 * here stays with the one agent. Names the registry does not know make it
 * throw; the caller derives the list from `registeredToolNames`.
 * @param {any} agent @param {{ allow?: readonly string[], deny?: readonly string[] }} filter
 * @returns {() => void} the registry's disposer
 */
export function restrictAgentTools(agent, filter) {
  return agent.ctx.tools.restrict({
    ...(filter.allow ? { allow: [...filter.allow] } : {}),
    ...(filter.deny ? { deny: [...filter.deny] } : {}),
  })
}

/**
 * Names of the tools registered in the global layer — the host composition's,
 * which is where the MCP bridge registers the research server's tools. Empty
 * where the registry offers no schema projection, so a caller narrows nothing
 * rather than guessing names the registry would refuse.
 * @param {any} ctx @returns {string[]}
 */
export function registeredToolNames(ctx) {
  const tools = ctx?.get?.('tools') ?? ctx?.tools
  if (typeof tools?.schemas !== 'function') return []
  return tools.schemas().map((/** @type {any} */ schema) => String(schema?.name ?? '')).filter(Boolean)
}

/**
 * Whether one agent's own tool view holds a tool: the registry's scope-aware
 * lookup, which applies that agent's restriction. A delegated child's
 * restriction is installed while it is created, so this already answers for a
 * child at its session start.
 * @param {any} ctx @param {any} agent @param {string} name @returns {boolean}
 */
export function agentSeesTool(ctx, agent, name) {
  const tools = ctx?.get?.('tools') ?? ctx?.tools
  return typeof tools?.get === 'function' && tools.get(name, agent) !== undefined
}

/**
 * Whether an agent's session is a delegated child's. The header fields are the
 * kernel's (`@deepseek-ai/dsh-subagent` writes `origin: "subagent"` and the
 * parent's id when it creates a child), so they are read here and nowhere else.
 * @param {any} agent @returns {boolean}
 */
export function isSubagentSession(agent) {
  return String(agent?.session?.header?.origin ?? '') === 'subagent'
}

/** @param {any} agent @returns {string} the session a child was started from, or '' */
export function parentSessionOf(agent) {
  return String(agent?.session?.header?.parentSession ?? '')
}

/**
 * Register a prompt section in one agent's own scope. The registry merges
 * sections by name along the scope chain, nearest first, so a section named
 * like one the preset registers replaces it for this agent alone — the way the
 * kernel itself gives a child its own persona prefix. Called at the agent's
 * session start, before its first prompt is assembled.
 * @param {any} agent @param {import('./src/types.mjs').PromptSection} section
 * @returns {() => void}
 */
export function registerAgentSection(agent, section) {
  return agent.ctx.systemPrompt.section({ name: section.name, order: section.order, text: section.text })
}

/**
 * Register a skill in one agent's own scope, loadable through the kernel's
 * `skill` tool by that agent alone. Model-invocable only: it is a section of a
 * method, not a command a person types. Registered before the agent's first
 * step, it is part of the agent's first skill catalogue rather than a
 * replacement catalogue appended later.
 * @param {any} agent
 * @param {{ name: string, description: string, content: string, resourceDir?: string }} skill
 * @returns {() => void}
 */
export function registerAgentSkill(agent, skill) {
  return agent.ctx.skills.register({
    name: skill.name,
    description: skill.description,
    content: skill.content,
    source: 'runtime',
    invocation: { modelInvocable: true, userInvocable: false },
    ...(skill.resourceDir ? { resourceBase: { kind: 'directory', path: skill.resourceDir } } : {}),
  })
}

/**
 * The monotonic, final refusal. Reserved for policy: an attempt ceiling, a
 * budget, a path guard. A business verdict is a return value, never this.
 * @param {any} ctx
 * @param {(call: import('./src/types.mjs').ToolCall) => string | undefined} fn
 * @returns {() => void}
 */
export function guardTools(ctx, fn) {
  return ctx.tools.guard((/** @type {any} */ exec) => fn(toToolCall(exec)))
}

/* ------------------------------------------------------- browser: right pane */

/**
 * A tab in the kernel's own right-hand pane.
 *
 * The distinction worth holding: `rightbar` is a LAYOUT slot and occupying it
 * replaces the entire column, exactly as occupying `sidebar` replaces the left
 * one. That was learned the expensive way — the left column was occupied, which
 * removed its content and not its 280 px of width, and undoing it took three
 * CSS rules pinned to grid tracks measured in a live frame. `sidebarRightTabs`
 * is the other thing: it adds a tab to the column the kernel already manages,
 * which keeps the open/close/fullscreen controls, the drag handle, and the
 * kernel's own tabs working.
 *
 * So: content that belongs beside a conversation registers here. Nothing
 * registers `rightbar`.
 *
 * @param {any} ctx the browser plugin context
 * @param {{ key: string, title: string, render: (props?: any) => unknown, order?: number }} tab
 * @returns {() => void}
 */
export function registerRightSidebarTab(ctx, tab) {
  if (!tab || typeof tab.key !== 'string' || !tab.key.trim()) {
    throw new Error('evimed: a right-sidebar tab must carry a key')
  }
  if (typeof ctx?.sidebarRightTabs?.register !== 'function') {
    throw new Error('evimed: the kernel client exposes no sidebarRightTabs seam')
  }
  // Tab slots key by `key`; list slots key by `id`. Getting it the wrong way
  // round registers nothing and reports nothing — the capability dock was
  // silently absent for a whole deploy because of it.
  return ctx.sidebarRightTabs.register(tab.key, {
    title: tab.title,
    render: tab.render,
    ...(tab.order === undefined ? {} : { order: tab.order }),
  })
}

/**
 * Open a workspace file in that pane, rather than rendering our own viewer.
 * @param {any} ctx @param {string} path @param {{ line?: number }} [at]
 * @returns {void}
 */
export function openRightSidebarResource(ctx, path, at) {
  if (typeof ctx?.sidebarRight?.openResource !== 'function') {
    throw new Error('evimed: the kernel client exposes no sidebarRight.openResource seam')
  }
  ctx.sidebarRight.openResource(path, at)
}

/* -------------------------------------------------------------------- web */

/**
 * The kernel's `web` service, which is a provider registry rather than a fetcher.
 *
 * It has been mounted in our composition all along — the baseline's `web` row
 * carries DeepSeek's official search and an http fetcher, and we disable both —
 * so the only thing missing was ever a provider of our own. Registering one is
 * what lets `web.config.searchProvider` name the platform's gateway instead of
 * a direct egress, and it is what a community plugin written against
 * `ctx.web` gets for free.
 *
 * The provider shape is upstream's: `{ id, available(), search|fetch(request,
 * signal) }`. It is validated here rather than trusted, because a provider that
 * throws on registration takes the whole composition down at boot, and a
 * provider missing `available()` is asked for results it cannot produce at the
 * first turn instead of at start-up.
 *
 * `web` is optional in the seam manifest on purpose: a deployment with no
 * search backend configured must still boot, with the provider simply not
 * registered.
 *
 * @param {any} ctx
 * @param {{ id: string, available: () => boolean | Promise<boolean>, search: (request: any, signal?: AbortSignal) => Promise<any> }} provider
 * @returns {() => void}
 */
export function registerWebSearchProvider(ctx, provider) {
  assertProvider(provider, 'search')
  if (typeof ctx?.web?.registerSearchProvider !== 'function') {
    throw new Error('evimed: the kernel exposes no web.registerSearchProvider seam')
  }
  return ctx.web.registerSearchProvider(provider)
}

/**
 * The fetch half of the same registry.
 * @param {any} ctx
 * @param {{ id: string, available: () => boolean | Promise<boolean>, fetch: (request: any, signal?: AbortSignal) => Promise<any> }} provider
 * @returns {() => void}
 */
export function registerWebFetchProvider(ctx, provider) {
  assertProvider(provider, 'fetch')
  if (typeof ctx?.web?.registerFetchProvider !== 'function') {
    throw new Error('evimed: the kernel exposes no web.registerFetchProvider seam')
  }
  return ctx.web.registerFetchProvider(provider)
}

/** @param {any} provider @param {'search'|'fetch'} kind */
function assertProvider(provider, kind) {
  if (!provider || typeof provider !== 'object') throw new Error(`evimed: a web ${kind} provider must be an object`)
  if (typeof provider.id !== 'string' || !provider.id.trim()) throw new Error(`evimed: a web ${kind} provider must carry an id`)
  if (typeof provider.available !== 'function') throw new Error(`evimed: web ${kind} provider ${provider.id} must implement available()`)
  if (typeof provider[kind] !== 'function') throw new Error(`evimed: web ${kind} provider ${provider.id} must implement ${kind}()`)
}

/* ----------------------------------------------------------------- events */

/**
 * Tool policy (`tools/pre-execute`). A waterfall listener that forgets to
 * delegate short-circuits the whole pipeline, so delegation happens here once
 * rather than in every plugin (§14 rule 31).
 * @param {any} ctx
 * @param {(call: import('./src/types.mjs').ToolCall) => Promise<import('./src/types.mjs').PolicyDecision> | import('./src/types.mjs').PolicyDecision} fn
 * @returns {() => void}
 */
export function onToolPolicy(ctx, fn) {
  return ctx.on(SEAMS.events.toolPolicy, async (/** @type {any} */ exec, /** @type {any} */ next) => {
    const decision = await fn(toToolCall(exec))
    if (decision.allow === true) return next()
    // The refusal carries a machine code as well as a sentence: the code is what
    // the ledger records, the sentence is what the model is told.
    const refusal = /** @type {{ allow: false, code: string, reason: string }} */ (decision)
    return { kind: 'deny', reason: `${refusal.code}: ${refusal.reason}` }
  })
}

/**
 * Around-dispatch wrapping (`tools/execute`): timeouts, retries, metering.
 * @param {any} ctx
 * @param {(call: import('./src/types.mjs').ToolCall, proceed: () => Promise<any>) => Promise<any>} fn
 * @returns {() => void}
 */
export function onToolWrap(ctx, fn) {
  return ctx.on(SEAMS.events.toolWrap, async (/** @type {any} */ exec, /** @type {any} */ next) => fn(toToolCall(exec), next))
}

/**
 * Read-only observation of the final outcome (`tools/result`). A listener here
 * can never change what the model sees, which is why evidence ingestion lives
 * on it — the ledger may not be able to alter the run it is recording.
 * @param {any} ctx
 * @param {(call: import('./src/types.mjs').ToolCall, outcome: import('./src/types.mjs').ToolOutcome) => void} fn
 * @returns {() => void}
 */
export function onToolObserved(ctx, fn) {
  return ctx.on(SEAMS.events.toolObserved, (/** @type {any} */ exec, /** @type {any} */ result) => fn(toToolCall(exec), toToolOutcome(result)))
}

/**
 * Every durable session event, normalized.
 * @param {any} ctx
 * @param {(session: import('./src/types.mjs').SessionRef, event: import('./src/types.mjs').NormalizedSessionEvent) => void} fn
 * @returns {() => void}
 */
export function onSessionEvent(ctx, fn) {
  return ctx.on(SEAMS.events.sessionEvent, (/** @type {any} */ session, /** @type {any} */ event) => fn(toSessionRef(session), toSessionEvent(event)))
}

/**
 * Turn ends only, already classified.
 * @param {any} ctx
 * @param {(session: import('./src/types.mjs').SessionRef, end: import('./src/types.mjs').TurnEnd, event: import('./src/types.mjs').NormalizedSessionEvent) => void} fn
 * @returns {() => void}
 */
export function onTurnEnd(ctx, fn) {
  return onSessionEvent(ctx, (session, event) => {
    if (event.type !== 'turn/end') return
    fn(session, toTurnEnd(event), event)
  })
}

/**
 * Session lifecycle start: one agent, configured and entered, before its loop
 * takes queued input. The place a registration in the agent's own scope must
 * be made, because it then precedes the agent's first request.
 *
 * The seam is `agent/created` since 0.1.7, which folded the retired
 * `agent/session-start` into it (same `{ agent, source }` payload, plus an
 * optional `signal`). One property did NOT carry over: `agent/session-start`
 * was a notification, and `agent/created` is a `serial` dispatch whose failed
 * listener fails the agent's creation — so a defect in a registration of ours
 * would have become a session that cannot be created. The listener keeps the
 * old contract: it answers `undefined`, and what it throws is reported on
 * stderr (the runtime's log) instead of vetoing the agent.
 * @param {any} ctx
 * @param {(agent: any, source: string) => void} fn
 * @returns {() => void}
 */
export function onSessionStart(ctx, fn) {
  return ctx.on(SEAMS.events.sessionStart, (/** @type {any} */ payload) => {
    try {
      fn(payload?.agent, String(payload?.source ?? ''))
    } catch (error) {
      console.error(`evimed: a session-start registration failed and the session continued without it: ${errorMessage(error)}`)
    }
    return undefined
  })
}

/** The native text on both session/prompt and a consumed inbox message.
 * @param {unknown} content @returns {string} */
export function nativeInputText(content) {
  return Array.isArray(content) ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : ''
}

/** Only inputs the kernel removed from the inbox for THIS step, never queued
 * follow-ups or reconstructed session history. Opaque request ids are bounded
 * exactly as the control-plane run ledger bounds them.
 * @param {any} payload @returns {{requestId:string,text:string}[]} */
export function stepUserInputs(payload) {
  const inputs = new Map()
  const conflicts = new Set()
  for (const message of (Array.isArray(payload?.messages) ? payload.messages : [])) {
    const requestId = message?.source?.rpcId
    if (message?.source?.kind !== 'user' || typeof requestId !== 'string' || !requestId || requestId.length > 512
      || [...requestId].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || conflicts.has(requestId)) continue
    const text = nativeInputText(message.content)
    if (inputs.has(requestId) && inputs.get(requestId) !== text) { inputs.delete(requestId); conflicts.add(requestId); continue }
    inputs.set(requestId, text)
  }
  return [...inputs].slice(0, 16).map(([requestId, text]) => ({ requestId, text }))
}

/**
 * What a step that waited on a hook leaves behind: a line in the runtime's log for any long wait, and, when a step gave up
 * waiting, the same sentence among the run's degradations (the diagnostics the socket publishes, where an operator looks).
 * @param {any} ctx @param {any} agent
 * @returns {(event: import('./src/hookWait.mjs').HookWaitEvent) => void}
 */
export function hookWaitReporter(ctx, agent) {
  return (event) => {
    const seconds = Math.round(event.ms / 1000)
    const line = event.kind === 'slow'
      ? `a step has waited ${seconds} s on ${event.name}`
      : event.kind === 'deadline'
        ? `a step stopped waiting on ${event.name} after ${seconds} s and went on without it`
        : `a cancelled step stopped waiting on ${event.name} after ${seconds} s`
    console.error(`evimed: ${line}`)
    if (event.kind !== 'deadline') return
    try {
      const diagnostics = ctx.get?.('evimedDiagnostics')
      ;(diagnostics?.forSession?.(String(agent?.session?.id ?? '')) ?? diagnostics)?.degrade?.(line)
    } catch { /* a line that cannot be recorded costs the line, never the step */ }
  }
}

/**
 * Per-step admission (`agent/pre-step`). Rejecting stops the step; the caller
 * is expected to have injected an explanation first, or the model learns
 * nothing from the refusal.
 *
 * The wait on `fn` is the port's (`hookWait.mjs`): the turn's abort ends it, a long one leaves a line, and a caller
 * that names `hardMs` has its step released at that deadline to go on without what `fn` would have added.
 * @param {any} ctx
 * @param {(step: import('./src/types.mjs').StepInfo, payload: any) => Promise<import('./src/types.mjs').StepDecision> | import('./src/types.mjs').StepDecision} fn
 * @param {(payload: any) => { first: boolean, root: boolean, usageSoFar?: any }} classify
 * @param {{ label?: string, hardMs?: number }} [options] `label` names the plugin in the line a long wait leaves
 * @returns {() => void}
 */
export function onPreStep(ctx, fn, classify, options = {}) {
  return ctx.on(SEAMS.events.preStep, async (/** @type {any} */ payload, /** @type {any} */ next) => {
    const agent = payload.agent
    const previous = enteringStepContext.get(agent)
    /** @type {any[]} */
    const messages = []
    enteringStepContext.set(agent, messages)
    try {
      const waited = await waitOnHook({
        name: `agent/pre-step${options.label ? ` (${options.label})` : ''}`,
        work: () => fn(toStepInfo(payload, classify(payload)), payload),
        // Released by the deadline: the step goes on, not admitted by this hook and not refused by it. Released by a
        // cancel: refused below, and the kernel ends the turn at once.
        fallback: /** @type {any} */ ({ allow: true }),
        signal: payload.signal,
        hardMs: options.hardMs,
        report: hookWaitReporter(ctx, agent),
      })
      const admission = waited.outcome === 'aborted' ? { allow: false } : waited.value
      const decision = admission.allow ? await next() : { kind: 'reject' }
      if (decision?.kind === 'enter') {
        const entered = messages.length ? { ...decision, messages: [...(decision.messages ?? []), ...messages] } : decision
        if (admission.allow && admission.onEntered && !payload.signal?.aborted) {
          try { await admission.onEntered() } catch (error) { console.error(`evimed: step-entry observation failed: ${errorMessage(error)}`) }
        }
        return entered
      }
      if (decision?.kind === 'reject' && !(admission.allow && admission.discardOnReject)) for (const message of messages) agent.inject(message)
      return decision
    } finally {
      if (previous) enteringStepContext.set(agent, previous)
      else enteringStepContext.delete(agent)
    }
  })
}

/**
 * Prompt assembly (`system-prompt/assemble`): the last awaited point before a
 * step's tool list is final.
 *
 * The kernel assembles a step's prompt and tools, then runs `agent/pre-step`,
 * then sends the request with the tools it assembled. A restriction lifted in
 * `agent/pre-step` therefore reaches the model one request late — for a first
 * request, after the model has already decided what it can call (2026-09-27: a
 * session bound to a capability was never shown the capability's own tool on
 * the request that planned the run). `fn` runs here instead, awaited, for every
 * assembly that belongs to an agent. When it reports that it changed that
 * agent's tool restrictions, the tools the agent now sees and this assembly
 * lacks are added to it, in the kernel's own name order, so this request
 * carries them.
 *
 * Only adds. A tool a restriction removed here stays in this one request and
 * is gone from the next, and the registry refuses to execute it meanwhile. An
 * assembly presented through `run_code` is left alone: its tools are not
 * native schemas.
 * @param {any} ctx
 * @param {(agent: any) => Promise<boolean> | boolean} fn resolves true when it changed the agent's restrictions
 * @returns {() => void}
 */
export function onPromptAssemble(ctx, fn) {
  return ctx.on(SEAMS.events.promptAssemble, async (/** @type {any} */ assembly, /** @type {any} */ context, /** @type {any} */ next) => {
    const agent = context?.agent
    if (agent && await fn(agent)) addVisibleTools(ctx, assembly, agent)
    return next()
  })
}

/** Current inputs claimed by the loop, excluding pending inbox entries and session history. @param {any} ctx */
function claimedStepInputs(ctx) {
  /** @type {Map<any,{messages:any[],turn:number}>} */ const batches = new Map()
  const claimed = ctx.on(SEAMS.events.inputClaimed, (/** @type {any} */ payload) => {
    if (!payload?.agent || !payload.message) return
    const current = batches.get(payload.agent)
    const turn = Number(payload.turn ?? 0)
    const batch = current?.turn === turn ? current : { messages: [], turn }
    batch.messages.push(payload.message)
    batches.set(payload.agent, batch)
  })
  const ended = ctx.on(SEAMS.events.sessionEvent, (/** @type {any} */ session, /** @type {any} */ event) => {
    if (!['turn/start', 'turn/end'].includes(event?.type)) return
    for (const agent of batches.keys()) if (agent.session === session) batches.delete(agent)
  })
  return {
    take(/** @type {any} */ agent, /** @type {AbortSignal | undefined} */ signal) {
      const batch = batches.get(agent)
      batches.delete(agent)
      return { inputs: stepUserInputs(batch), turn: batch?.turn ?? 0, signal }
    },
    dispose() { batches.clear(); claimed(); ended() },
  }
}

/**
 * Current inputs claimed by the loop before the prompt waterfall. The assembly
 * is passed to the handler for changes to the sections it owns.
 * @param {any} ctx
 * @param {(agent:any, claimed:{inputs:{requestId:string,text:string}[],turn:number,signal?:AbortSignal}, assembly?:any)=>Promise<boolean>} fn
 * @param {{ label?: string, hardMs?: number }} [options]
 * @returns {()=>void}
 */
export function onClaimedPromptAssemble(ctx, fn, options = {}) {
  const claims = claimedStepInputs(ctx)
  const assemble = ctx.on(SEAMS.events.promptAssemble, async (/** @type {any} */ assembly, /** @type {any} */ context, /** @type {any} */ next) => {
    const agent = context?.agent
    if (agent) {
      const claimed = claims.take(agent, context?.signal)
      const changed = context?.signal?.aborted ? false : (await waitOnHook({
        name: `system-prompt/assemble${options.label ? ` (${options.label})` : ''}`,
        work: () => fn(agent, claimed, assembly),
        fallback: false,
        signal: context?.signal,
        hardMs: options.hardMs,
        report: hookWaitReporter(ctx, agent),
      })).value
      if (changed) {
        const registry = ctx?.get?.('tools') ?? ctx?.tools
        // Remove only schemas owned by this registry; provider-generated tools
        // remain intact. run_code carries a different schema surface.
        if (typeof registry?.schemas === 'function' && Array.isArray(assembly?.tools)
          && !assembly.tools.some((/** @type {any} */ tool) => tool?.name === 'run_code')) {
          const visible = new Set(registry.schemas(agent).map((/** @type {any} */ tool) => tool.name))
          const owned = new Set(registeredToolNames(ctx))
          assembly.tools = assembly.tools.filter((/** @type {any} */ tool) => !owned.has(tool.name) || visible.has(tool.name))
        }
        addVisibleTools(ctx, assembly, agent)
      }
    }
    return next()
  })
  return () => { claims.dispose(); assemble() }
}

/** @type {WeakMap<object, { handlers: Set<(context: any) => Promise<void>>, restore: () => void }>} */
const toolResolutionHooks = new WeakMap()
const toolPreparationStack = new AsyncLocalStorage()
const PREPARATION_SCOPE = 'evimed/tool-preparation-scope'

/** @typedef {{ inputs: {requestId:string,text:string}[], turn: number, signal: AbortSignal }} ToolPreparation */

/**
 * Prepare tool restrictions on a root after inbox claim and before the
 * pinned loop snapshots tool admission in `tools.resolve`. There is no
 * awaited event in that interval. The prompt waterfall only owns presentation:
 * the kernel takes its schemas and callable set from that earlier snapshot.
 * Remove this adapter when the kernel exposes a before-resolution hook.
 * @param {any} ctx
 * @param {(agent:any, claimed:ToolPreparation)=>Promise<void>} fn
 * @param {{ label?: string, hardMs?: number, fallback?: (agent:any) => void }} [options]
 * @returns {()=>void}
 */
export function beforeClaimedToolResolution(ctx, fn, options = {}) {
  // All Cordis callers must see the wrapper, while the original resolver
  // must still receive the scope of the caller that actually invokes it.
  const tools = ctx.get('tools')
  const registry = tools?.[Symbol.for('cordis.original')] ?? tools
  if (typeof registry?.resolve !== 'function') return () => {}
  let hooks = toolResolutionHooks.get(registry)
  if (!hooks) {
    const original = registry.resolve
    const descriptor = Object.getOwnPropertyDescriptor(registry, 'resolve')
    /** @type {Set<(context: any) => Promise<void>>} */
    const handlers = new Set()
    /** @this {any} */
    const resolve = async function (/** @type {any} */ context) {
      const { agent } = context
      /** @type {any[]} */
      const stack = toolPreparationStack.getStore() ?? []
      // Nested resolution for the same agent is unsupported. Bypass preparation
      // so the nested call cannot consume the outer call's claim or wait on itself.
      if (stack.includes(agent)) {
        console.error('evimed: nested tools.resolve for the same agent during preparation')
      } else {
        await toolPreparationStack.run([...stack, agent], async () => {
          for (const prepare of [...handlers]) if (handlers.has(prepare)) await prepare(context)
        })
      }
      return original.call(this, context)
    }
    registry.resolve = resolve
    hooks = { handlers, restore() {
      if (registry.resolve !== resolve) return
      if (descriptor) Object.defineProperty(registry, 'resolve', descriptor)
      else delete registry.resolve
    } }
    toolResolutionHooks.set(registry, hooks)
  }
  const claims = claimedStepInputs(ctx)
  // Ask the kernel's scope carrier, which routes to the current preset even
  // for agents created before this mount. Each listener owns its own token.
  const scope = {}
  const scoped = ctx.on(PREPARATION_SCOPE, (/** @type {{owners: Set<object>}} */ { owners }) => { owners.add(scope) })
  /** @type {Map<any, AbortController>} */
  const active = new Map()
  const prepare = async (/** @type {any} */ { agent, signal }) => {
    if (!agent?.session || isSubagentSession(agent)) return
    const owners = new Set()
    agent.dispatch?.emit(PREPARATION_SCOPE, { owners })
    if (!owners.has(scope)) return
    const claimed = claims.take(agent, signal)
    active.get(agent)?.abort()
    const attempt = new AbortController()
    active.set(agent, attempt)
    const preparationSignal = signal ? AbortSignal.any([signal, attempt.signal]) : attempt.signal
    let completed = false
    try {
      const result = await waitOnHook({
        name: `tools.resolve${options.label ? ` (${options.label})` : ''}`,
        work: () => fn(agent, { ...claimed, signal: preparationSignal }),
        fallback: undefined,
        signal: preparationSignal,
        abortGraceMs: 0,
        hardMs: options.hardMs,
        report: hookWaitReporter(ctx, agent),
      })
      completed = result.outcome === 'done' && !preparationSignal.aborted
    } catch (error) {
      console.error(`evimed: tool preparation failed before resolution: ${errorMessage(error)}`)
    } finally {
      attempt.abort()
      if (active.get(agent) === attempt) {
        active.delete(agent)
        if (!completed) options.fallback?.(agent)
      }
    }
  }
  hooks.handlers.add(prepare)
  return () => {
    if (!hooks.handlers.delete(prepare)) return
    for (const attempt of active.values()) attempt.abort()
    active.clear()
    claims.dispose()
    scoped()
    if (hooks.handlers.size === 0) {
      hooks.restore()
      toolResolutionHooks.delete(registry)
    }
  }
}

/**
 * Add to an assembly the tools the registry shows `agent` and the assembly
 * does not carry, each at its place in code-unit name order — the order the
 * kernel itself sorts unlisted tools into, so the next step's assembly is the
 * same list and the request series does not restart.
 * @param {any} ctx @param {any} assembly @param {any} agent
 * @returns {string[]} the names added
 */
function addVisibleTools(ctx, assembly, agent) {
  const registry = ctx?.get?.('tools') ?? ctx?.tools
  if (typeof registry?.schemas !== 'function' || !Array.isArray(assembly?.tools)) return []
  if (assembly.tools.some((/** @type {any} */ tool) => tool?.name === 'run_code')) return []
  const present = new Set(assembly.tools.map((/** @type {any} */ tool) => String(tool?.name ?? '')))
  const tools = [...assembly.tools]
  /** @type {string[]} */
  const added = []
  for (const schema of registry.schemas(agent)) {
    const name = String(schema?.name ?? '')
    if (!name || present.has(name)) continue
    const at = tools.findIndex((/** @type {any} */ tool) => String(tool?.name ?? '') > name)
    tools.splice(at < 0 ? tools.length : at, 0, { name, description: schema.description, parameters: schema.parameters })
    present.add(name)
    added.push(name)
  }
  if (added.length) assembly.tools = tools
  return added
}

/**
 * Last chance to push one more step before a turn closes. A listener may also
 * wait: the kernel awaits it, and whatever reached the agent's next step in the
 * meantime (a steer, a child's settlement notice) runs as one more step.
 * `signal` is the turn's own, aborted when the turn is cancelled.
 * @param {any} ctx
 * @param {(agent: any, turn: number, signal: AbortSignal | undefined) => Promise<void> | void} fn
 * @returns {() => void}
 */
export function onTurnStopping(ctx, fn) {
  return ctx.on(SEAMS.events.turnStopping, async (/** @type {any} */ payload) => fn(payload?.agent, Number(payload?.turn ?? 0), payload?.signal))
}

/**
 * Durable storage changes for the plugin's own domain.
 * @param {any} ctx
 * @param {(change: { domain: string, table: string, key: string }) => void} fn
 * @returns {() => void}
 */
export function onDomainChanged(ctx, fn) {
  return ctx.on(SEAMS.events.domainChanged, (/** @type {any} */ change) => fn({
    domain: String(change?.domain ?? ''),
    table: String(change?.table ?? ''),
    key: String(change?.key ?? ''),
  }))
}

/* --------------------------------------------------------------- surfaces */

/**
 * Registers a prompt section. Orders 100–199 are the tool-guidance band by DSH
 * convention, which is where our orchestration guidance belongs.
 * @param {any} ctx @param {import('./src/types.mjs').PromptSection} section
 * @returns {() => void}
 */
export function registerSection(ctx, section) {
  return ctx.systemPrompt.section({ name: section.name, order: section.order, text: section.text })
}

/**
 * Withdraw an upstream prompt section from every agent in the calling scope.
 *
 * The registry merges sections by name along a scope chain and the renderer
 * drops empty ones, so an empty section under the upstream name removes the
 * paragraph and nothing else. That is the difference from `disabled: true` on
 * the host row: the row's other halves keep working, and the recorded host
 * composition does not move. If upstream renames the section, this shadows
 * nothing and the paragraph comes back; nothing else changes.
 * @param {any} ctx @param {keyof typeof SEAMS.promptSections} key
 * @returns {() => void}
 */
export function withdrawPromptSection(ctx, key) {
  const section = SEAMS.promptSections[key]
  return ctx.systemPrompt.section({ name: section.name, order: section.order, text: '' })
}

/**
 * Makes text model-visible by logging it. Not a side channel: it becomes a
 * first-class `user/message` with a producer source of ours (`pluginSource`), which preserves the
 * runtime's "model-visible ⟺ logged" invariant and lets the UI show exactly
 * what the system injected (§18.2).
 * @param {any} agent @param {string} text @param {string} plugin
 * @returns {void}
 */
export function injectContext(agent, text, plugin) {
  const message = pluginMessage(text, plugin)
  const entering = enteringStepContext.get(agent)
  if (entering) entering.push(message)
  else agent.inject(message)
}

/**
 * Makes text model-visible *and* wakes the agent for it: the kernel's steer.
 *
 * `inject` queues context for a driver that is already running and leaves an
 * idle one idle. Two moments need the other half. At `agent/turn-stopping` the
 * kernel's own contract is that "a listener that objects steers
 * (`agent.steer(...)`)" and the turn runs another step; and a parent whose
 * turn has ended while children it started were still working is idle, which
 * is exactly when a steer "starts a turn" — the same route DSH's native
 * background subagents use to hand a parent their settlement.
 *
 * The message is the one `injectContext` writes — a user-role message with a
 * plugin source — so every transcript reader that tells the researcher's words
 * from machine text by source keeps doing so.
 * @param {any} agent @param {string} text @param {string} plugin
 * @returns {void}
 */
export function steerContext(agent, text, plugin) {
  agent.steer(pluginMessage(text, plugin))
}

/** @param {string} text @param {string} plugin */
function pluginMessage(text, plugin) {
  return {
    id: globalThis.crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: pluginSource(plugin),
  }
}

/**
 * The source a message of ours carries: its producer, as its own kind.
 *
 * Session format 4 (DSH 0.1.7) has no shared catch-all `plugin` kind — each
 * producer declares its own, and the log refuses a message whose kind is the
 * bare word `plugin` ("format v4 message requires a producer-owned source
 * kind"). `plugin:<name>` is the kind the kernel's own V3->V4 migration gives
 * the messages we wrote before, so a session's history and its new messages
 * name one producer the same way; every reader here tells machine text from
 * the researcher's by `kind !== 'user'` and keeps doing so.
 * @param {string} plugin
 * @returns {{ kind: string }}
 */
export function pluginSource(plugin) {
  return { kind: `plugin:${plugin}` }
}

/**
 * Registers a runtime skill (used for the capsule's distilled methods, which
 * are read from a deployment-owned read-only directory rather than materialized
 * into the workspace — a workspace file would be an upload away from being an
 * instruction).
 * @param {any} ctx @param {{ name: string, description: string, content: string, whenToUse?: string, resourceDir?: string }} skill
 * @returns {() => void}
 */
export function registerSkill(ctx, skill) {
  return ctx.skills.register({
    name: skill.name,
    description: skill.description,
    content: skill.content,
    source: 'runtime',
    ...(skill.resourceDir ? { resourceBase: { kind: 'directory', path: skill.resourceDir } } : {}),
    // `whenToUse` is a declared field of `SkillSummary`, and the catalog the
    // model reads surfaces it as routing guidance. Under `metadata` it is
    // parsed-frontmatter cargo the catalog never shows, so the skill was
    // advertised with no statement of when to reach for it.
    ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
  })
}

/**
 * DSH's public skill-name grammar. Kept as a local copy because
 * `registerSkill` must stay synchronous (its return value is the effect's
 * disposer) and the harness modules load lazily; `test/port.test.mjs` pins
 * this copy against the kernel's own `isSkillName` so it cannot drift.
 */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Produce a registrable skill name from a name we do not control.
 *
 * `skills.register()` *throws* on a name outside the grammar, and the capsule
 * registers inside `ctx.effect` during `apply` — so one user method named with
 * a colon, a capital or a Chinese character does not skip that skill, it fails
 * the plugin that owns memory recall. The prefix `capsule:<name>` was itself
 * outside the grammar, so the throw was unconditional for any user who had
 * distilled even one method.
 *
 * Normalization follows the kernel's own precedent for MCP public names: when
 * slugging changes the identity, an 8-hex digest is appended so two distinct
 * methods can never collapse into one registration (a collapse reads as "my
 * method is missing", which is exactly the failure memory must not have).
 * @param {string} raw   the user's own name for the method
 * @param {string} prefix  kebab-case namespace, e.g. `capsule`
 * @returns {string}
 */
export function toSkillName(raw, prefix) {
  const verbatim = `${prefix}-${raw}`
  if (SKILL_NAME.test(verbatim)) return verbatim
  const slug = String(raw).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  let digest = 0
  // `?? 0` because `codePointAt` is typed as possibly undefined. `for…of` over a
  // string never yields an empty element, so it cannot fire — but an unguarded
  // `undefined` here would poison the digest to NaN silently, and a stable id
  // that quietly becomes NaN is the worst kind of identifier.
  for (const ch of String(raw)) digest = (Math.imul(digest, 31) + (ch.codePointAt(0) ?? 0)) >>> 0
  const suffix = digest.toString(16).padStart(8, '0')
  return slug ? `${prefix}-${slug}-${suffix}` : `${prefix}-${suffix}`
}

/* -------------------------------------------------------------- subagents */

/**
 * What a delegated child is composed of beyond the preset it joins — a persona
 * prefix and a tool mask — keyed by the session id reserved for it, held until
 * its `agent/created`.
 *
 * Until 0.2.0 both travelled in the start request (`toolFilter`, `persona`) and
 * the kernel installed them while it composed the child. 0.2.1 unified every
 * child into one managed activation and took both out of the request: a new
 * child is composed only from an agent preset, and the two fields survive only
 * for restoring children an older kernel recorded. So the parent reserves the
 * child's id, leaves its composition here, and `installChildComposition` makes
 * the same two registrations through the child's own context at the moment the
 * kernel made them: after the child joined its preset (the kernel runs the
 * creation `setup` before it announces the agent) and before its first request.
 * @type {Map<string, { persona?: string, toolFilter: { allow?: readonly string[], deny?: readonly string[] } }>}
 */
const childCompositions = new Map()

/**
 * Starts one delegated child whose result the caller collects.
 *
 * `delivery: 'caller'`: the child's result comes back through the returned
 * `result`, never as a notice in the parent's conversation, which is how a
 * delegation tool waits for its own children (`evimed_await`, screening). The
 * receipt is `{ childId, messageId, result, dispose }`; `dispose` cancels the
 * exact activation, and an abort of the caller's signal calls it.
 * @param {any} ctx
 * @param {import('./src/types.mjs').SubagentRequest} request
 * @param {any} parent
 * @param {AbortSignal} signal
 * @returns {Promise<any>}
 */
export async function startSubagent(ctx, request, parent, signal) {
  const childId = globalThis.crypto.randomUUID()
  childCompositions.set(childId, {
    ...(request.persona ? { persona: request.persona } : {}),
    toolFilter: { allow: [...request.tools] },
  })
  let receipt
  try {
    receipt = await ctx.subagents.startActivation({
      provider: SEAMS.subagentProviders.spawn,
      label: request.label,
      childId,
      delivery: 'caller',
      signal,
      prompt: [{ type: 'text', text: request.prompt }],
      parent,
      outputSchema: request.outputSchema,
      ...(request.agentOptions === undefined ? {} : { agentOptions: { ...request.agentOptions } }),
      ...(request.maxDepth === undefined ? {} : { maxDepth: request.maxDepth }),
    })
  } finally {
    childCompositions.delete(childId)
  }
  // The caller's signal still stops the child it started, as it did when the child lived inside the call: from
  // 0.2.1 the kernel's start signal covers only the start, and a started child is stopped by its exact `dispose`.
  // One release, whoever asks first: the abort here or the caller collecting the result.
  /** @type {Promise<void> | null} */
  let released = null
  const dispose = () => (released ??= Promise.resolve().then(() => receipt.dispose()))
  const stop = () => { void dispose().catch(() => undefined) }
  if (signal?.aborted) stop()
  else if (signal) {
    signal.addEventListener('abort', stop, { once: true })
    void Promise.resolve(receipt.result).finally(() => signal.removeEventListener('abort', stop)).catch(() => undefined)
  }
  return { childId: receipt.childId, messageId: receipt.messageId, result: receipt.result, dispose }
}

/**
 * The composition reserved for a child that has not been created yet (tests stand in for the kernel with it).
 * @param {string} childId
 * @returns {{ persona?: string, toolFilter: { allow?: readonly string[], deny?: readonly string[] } } | undefined}
 */
export function reservedChildComposition(childId) {
  return childCompositions.get(childId)
}

/**
 * The two registrations a delegated child is owed, made at its `agent/created`.
 * A child some other tool started — the kernel's own `subagent` — has no entry
 * and gets `fallback`: the tools a general-work child may not use. Names its
 * view does not hold are left out of a deny list, because the registry throws
 * on a name it does not know and a switched-off row (screening, the capsule)
 * registers none.
 * @param {any} agent a subagent session's agent
 * @param {{ deny: readonly string[] }} fallback
 * @returns {{ reserved: boolean, toolFilter: { allow?: string[], deny?: string[] } | null }}
 */
export function installChildComposition(agent, fallback) {
  const reserved = childCompositions.get(String(agent?.session?.id ?? ''))
  childCompositions.delete(String(agent?.session?.id ?? ''))
  if (reserved?.persona) {
    const prompt = agent.ctx.systemPrompt
    registerAgentSection(agent, {
      name: 'deployment:persona-prefix',
      order: typeof prompt?.getSectionOrder === 'function' ? prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') : 0,
      text: reserved.persona,
    })
  }
  const tools = agent?.ctx?.get?.('tools') ?? agent?.ctx?.tools
  /** @type {{ allow?: string[], deny?: string[] } | null} */
  let toolFilter = null
  if (reserved) toolFilter = { allow: [...(reserved.toolFilter.allow ?? [])] }
  else {
    const deny = fallback.deny.filter((name) => typeof tools?.get === 'function' && tools.get(name, agent) !== undefined)
    if (deny.length) toolFilter = { deny }
  }
  if (toolFilter) restrictAgentTools(agent, toolFilter)
  return { reserved: Boolean(reserved), toolFilter }
}

/**
 * rc.5 returns a sibling name, never an authority. Match lifecycle edges
 * by residency, including cold resumes. A caller-delivered activation starts
 * while its composition is reserved and has its own receipt and budget.
 * @param {any} ctx
 * @param {(rootId:string, childId:string, interrupt:()=>void)=>void} start
 * @param {(childId:string)=>void} end
 */
export function onSubagentActivations(ctx, start, end) {
  /** @type {Map<string, any>} */
  const live = new Map()
  const offStart = ctx.on(SEAMS.events.subagentStarted, (/** @type {any} */ info) => {
    if (info?.local !== true || ![info.id, info.runId, info.parentSessionId, info.provider].every(value => typeof value === 'string' && value)
      || live.has(info.id)) return
    const { id, runId, parentSessionId, provider } = info
    const epoch = { runId, parentSessionId, provider }
    live.set(id, epoch)
    if (childCompositions.has(id)) return
    const agents = ctx.get('agents')
    const child = agents.get(id)
    if (!child || child.id !== id) return
    const root = ctx.subagents.rootOf(child)
    if (root === child || !root?.session?.id) return
    start(root.session.id, id, () => {
      // User authority carries no parent check. Neither a reused session id
      // nor a different live agent in the same tree can inherit this stop.
      if (live.get(id) !== epoch || agents.get(id) !== child || agents.get(root.id) !== root
        || ctx.subagents.rootOf(child) !== root) return
      ctx.subagents.interrupt(id, { kind: 'user' })
    })
  })
  const offEnd = ctx.on(SEAMS.events.subagentSettled, (/** @type {any} */ info) => {
    const epoch = live.get(info?.id)
    if (!epoch || info.local !== true || epoch.runId !== info.runId || epoch.parentSessionId !== info.parentSessionId
      || epoch.provider !== info.provider) return
    live.delete(info.id)
    end(info.id)
  })
  return () => { live.clear(); offEnd(); offStart() }
}

/**
 * Whether a step's input is only children's settlement notices: messages the
 * kernel itself wrote into the parent, marked `source.kind: 'subagent-settled'`
 * (a person's prompt is `user`). Empty input is not.
 * @param {any} payload the `agent/pre-step` payload
 * @returns {boolean}
 */
export function stepIsSettlementOnly(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : []
  return messages.length > 0 && messages.every((/** @type {any} */ message) => message?.source?.kind === SETTLEMENT_SOURCE_KIND)
}

/** The source a child's settlement notice carries (`@deepseek-ai/dsh-subagent`, `createSettlementMessage`). */
export const SETTLEMENT_SOURCE_KIND = SEAMS.messageSourceKinds.subagentSettled

/* -------------------------------------------------------- background jobs */

/**
 * The background jobs one agent owns, as the kernel's job registry lists them
 * (`ctx.jobs`, an optional seam: a composition without the jobs rows has none,
 * and that is an empty list). A job outlives the turn that started it: the
 * person's cancel stops the turn and leaves every job running (from 0.2.1,
 * `session/cancel` → `agent.cancel({ kind: 'user' }, { keepInbox: true })`).
 * Only the agent's own jobs; the registry also lists unowned ones to everyone.
 * @param {any} ctx @param {string} ownerId the agent id (an agent and its session share one)
 * @returns {{ id: string, kind: string, status: string, startedAt: number }[]}
 */
export function agentJobs(ctx, ownerId) {
  const jobs = ctx.get('jobs')
  if (!jobs || typeof jobs.list !== 'function' || !ownerId) return []
  return jobs.list(ownerId)
    .filter((/** @type {any} */ job) => job?.owner === ownerId)
    .map((/** @type {any} */ job) => ({ id: String(job.id), kind: String(job.kind ?? ''), status: String(job.status ?? ''), startedAt: Number(job.startedAt ?? 0) }))
}

/**
 * Stops one background job on the person's account and stays on it until it
 * settles, so that the stop does not come back as a turn of its own.
 *
 * Why the wait: `tool-jobs` turns every settlement nobody waited for into a
 * completion notice, and an idle owner is woken by it (`completionDelivery:
 * 'wakeup'`, the default) — a kill that is not the model's own included, by
 * design, so that the agent hears about it. A settlement a waiter was owed is
 * `awaited`, and then no notice follows. That is the kernel's own way of
 * stopping a job without a notice (`dsh-tool-bash`, `waitOnJob`: "Stop the job
 * on this call's own account and stay on it until it settles, so the
 * settlement is `awaited` and no completion notice follows"). The wait is
 * registered in the same synchronous run as the kill, before the producer can
 * settle; the record is kept, so a later `job_list` / `job_output` still says
 * what happened to it.
 *
 * A job already stopping (another stop is under way) is only waited for; one
 * that already settled is left as it is.
 * @param {any} ctx @param {string} ownerId @param {string} jobId @param {string} reason recorded on the job
 * @param {number} timeoutMs how long to stay on it; a wait that runs out leaves the stop under way and its settlement unawaited
 * @returns {Promise<string>} the job's status when the wait ended: terminal, or still `stopping` when it ran out;
 *   `absent` when there is no registry or the job has left it
 */
export async function stopJobQuietly(ctx, ownerId, jobId, reason, timeoutMs) {
  const jobs = ctx.get('jobs')
  if (!jobs) return 'absent'
  let status
  try {
    status = String(jobs.get(jobId, ownerId)?.status ?? '')
  } catch {
    // Left the registry since it was listed (a foreground call that stopped its own job removes the record).
    return 'absent'
  }
  if (status === 'running') jobs.kill(jobId, ownerId, reason)
  else if (status !== 'stopping') return status
  const settled = await jobs.wait(jobId, timeoutMs, ownerId)
  return String(settled?.status ?? '')
}

/* ---------------------------------------------------------------- storage */

/**
 * Opens the plugin's own durable domain. The only sanctioned home for plugin
 * state; the session log is not one (§14 rule 32).
 *
 * The spec is written in the port's own field vocabulary rather than in zod,
 * which is DSH's current choice for record schemas. That indirection is the
 * whole point of the package: a plugin that wrote zod schemas would have to be
 * rewritten if DSH moved to another validator, and there are seven of them.
 *
 * @param {any} ctx
 * @param {{ name: string, version: number, tables: Record<string, Record<string, FieldType>> }} spec
 * @returns {Promise<any>}
 */
export async function openDomain(ctx, spec) {
  const { defineDomain, domainTable } = await loadHarnessModule('@deepseek-ai/dsh-storage-domain')
  const z = await loadZod()
  /** @type {Record<string, any>} */
  const tables = {}
  for (const [table, fields] of Object.entries(spec.tables)) {
    tables[table] = domainTable(recordSchema(z, fields))
  }
  return ctx.storageDomain.open(defineDomain({ name: spec.name, version: spec.version, tables }))
}

/**
 * The field vocabulary a domain table is declared in.
 * @typedef {'string'|'number'|'boolean'|'json'|'string[]'|'string?'|'number?'|'json?'} FieldType
 */

/**
 * @param {any} z
 * @param {Record<string, FieldType>} fields
 * @returns {any}
 */
function recordSchema(z, fields) {
  /** @type {Record<string, any>} */
  const shape = {}
  for (const [field, type] of Object.entries(fields)) {
    shape[field] = fieldSchema(z, type)
  }
  return z.object(shape)
}

/**
 * @param {any} z @param {FieldType} type @returns {any}
 */
function fieldSchema(z, type) {
  switch (type) {
    case 'string': return z.string()
    case 'string?': return z.string().optional()
    case 'number': return z.number()
    case 'number?': return z.number().optional()
    case 'boolean': return z.boolean()
    case 'string[]': return z.array(z.string())
    case 'json?': return z.unknown().optional()
    case 'json':
    default: return z.unknown()
  }
}

/**
 * zod reaches us as a dependency of the storage-domain package. Loading it by
 * bare specifier keeps the version resolution with the harness rather than
 * pinning a second copy in our tree.
 * @returns {Promise<any>}
 */
async function loadZod() {
  // Loaded by bare specifier so the version resolution stays with the harness
  // that owns it; the dynamic form also keeps this package loadable outside a
  // harness install, which the control plane and the contract tests both need.
  const specifier = 'zod'
  const mod = await import(/* @vite-ignore */ specifier)
  return mod.z ?? mod.default ?? mod
}

/**
 * Plugin configuration schemas. Re-exported so a plugin never depends on
 * schemastery directly (§5.5). `Config` is read at plugin module load, so the
 * plugins await this at the top level.
 * @returns {Promise<any>}
 */
export async function configSchema() {
  const mod = await loadHarnessModule('@deepseek-ai/schemastery')
  return mod.default ?? mod
}

/* ----------------------------------------------------------- workspace IO */

/**
 * File reads and writes go through `ctx.fs`, never `node:fs`: the sandbox
 * policy, the stale-version guard and the remote-execution seam all live on the
 * service, and a plugin that reaches around it is unfenced by construction
 * (§14 rule 36).
 *
 * A read returns null rather than throwing. Every caller here is asking "is
 * there a copy of X" and has a defined answer for "no"; making absence an
 * exception would put a `try` around each of them (ch.10).
 *
 * @param {any} ctx @param {string} baseDir @param {string} relativePath @param {AbortSignal} [signal]
 * @returns {Promise<string | null>}
 */
export async function readFileAt(ctx, baseDir, relativePath, signal) {
  const fs = ctx.get('fs')
  if (!fs) return null
  try {
    const target = await fs.resolve(relativePath, { cwd: baseDir, signal })
    return await fs.readText(target, signal)
  } catch {
    return null
  }
}

/**
 * A file's raw bytes, for the one reader that needs them: the ordinary-file contract, which opens a Word file's zip
 * directory and a PDF's header. `readText` refuses a binary file by design, so this is the second door, bounded by the
 * kernel itself: a file over `maxBytes` fails there instead of being buffered. Null on any failure, like `readFileAt`.
 *
 * @param {any} ctx @param {string} baseDir @param {string} relativePath @param {number} maxBytes @param {AbortSignal} [signal]
 * @returns {Promise<Uint8Array | null>}
 */
export async function readBytesAt(ctx, baseDir, relativePath, maxBytes, signal) {
  const fs = ctx.get('fs')
  if (!fs || typeof fs.readBytes !== 'function') return null
  try {
    const target = await fs.resolve(relativePath, { cwd: baseDir, signal })
    return await fs.readBytes(target, signal, maxBytes)
  } catch {
    return null
  }
}

/**
 * @param {any} ctx @param {string} baseDir @param {string} relativePath @param {AbortSignal} [signal]
 * @param {(error: unknown) => void} [onError] told why the answer is empty, for a caller that has to tell an unreadable
 *   directory from an empty one; the answer is `[]` either way
 * @returns {Promise<{ name: string, directory: boolean }[]>}
 */
export async function listDirAt(ctx, baseDir, relativePath, signal, onError) {
  const fs = ctx.get('fs')
  if (!fs) { onError?.(new Error('ctx.fs is unavailable')); return [] }
  try {
    const target = await fs.resolve(relativePath, { cwd: baseDir, signal })
    const entries = await fs.listDir(target, signal)
    return entries.map((/** @type {any} */ entry) => ({
      name: String(entry?.name ?? ''),
      directory: Boolean(entry?.isDirectory ?? entry?.directory ?? entry?.type === 'directory'),
    })).filter((/** @type {any} */ entry) => entry.name)
  } catch (error) {
    onError?.(error)
    return []
  }
}

/**
 * A write, on the other hand, throws: a caller that asked for something to be
 * persisted and got silence back cannot tell success from failure.
 * @param {any} ctx @param {string} baseDir @param {string} relativePath @param {string} content @param {AbortSignal} [signal]
 * @returns {Promise<boolean>}
 */
export async function writeFileAt(ctx, baseDir, relativePath, content, signal) {
  const fs = ctx.get('fs')
  if (!fs) throw new Error('evimed: ctx.fs is unavailable, cannot write')
  const target = await fs.resolve(relativePath, { cwd: baseDir, signal })
  await fs.writeText(target, content, undefined, signal)
  return true
}

/** Kept for the projection writer, whose failure is isolated by design. */
export const readWorkspaceFile = readFileAt
export const writeWorkspaceFile = writeFileAt

/* ------------------------------------------------------------------ probe */

/**
 * The startup self-check (§5.6).
 *
 * Two levels, because the two failures are not alike. A missing gate-level seam
 * means the deployment cannot enforce what it promises, so it must not start; a
 * missing enhancement means one capability is off, which the run should survive
 * with a named counter and a visible notice.
 *
 * The check that matters most is the full-pipeline probe: DSH renames events
 * freely, and a renamed event does not error — the listener simply never fires.
 * That is a silent failure of a gate, which is the worst kind, so the probe
 * registers a real tool, executes it, and asserts both the policy seam and the
 * observation seam fired.
 *
 * @param {any} ctx
 * @param {{ dshVersion?: string, requiredEnforcement?: 'full'|'partial' }} options
 * @returns {Promise<{ fatal: string[], degraded: string[], gaps: string[], checked: string[] }>}
 */
export async function probeSeams(ctx, options = {}) {
  /** What stops the process: only an engineering boundary that cannot hold (the sandbox). @type {string[]} */
  const fatal = []
  /** @type {string[]} */
  const degraded = []
  /**
   * Gate seams that are missing or silent, or a kernel the seams were not recorded for (N13, 2026-12-11). Each turns off
   * what reads it — a listener on a renamed event never fires — and is said out loud; the process starts, so a renamed
   * seam upstream no longer takes down every conversation, the ones with nothing medical in them included.
   * @type {string[]}
   */
  const gaps = []
  /** @type {string[]} */
  const checked = []

  for (const key of SEAMS.services.required) {
    checked.push(`service:${key}`)
    if (!ctx.get(key)) gaps.push(`seam missing: ctx.${key}`)
  }
  for (const key of SEAMS.services.optional) {
    checked.push(`service:${key}?`)
    if (!ctx.get(key)) degraded.push(`optional seam missing: ctx.${key}`)
  }
  // The awaited `session/flush` checkpoint a pinned bundle drains its queue at (`bundleSeams`): dispatched by this method.
  checked.push('bundle:sessions.flush')
  if (ctx.get('sessions') && typeof ctx.get('sessions').flush !== 'function') degraded.push(`optional seam missing: ctx.sessions.flush (${SEAMS.events.sessionFlush})`)

  if (options.dshVersion && options.dshVersion !== SEAMS.dsh) {
    gaps.push(`dsh version ${options.dshVersion} != seam-manifest.dsh ${SEAMS.dsh}`)
  }

  if (ctx.get('tools')) {
    const pipeline = await probeToolPipeline(ctx)
    checked.push('pipeline:tools')
    if (!pipeline.policyFired) gaps.push(`seam silent: ${SEAMS.events.toolPolicy} never fired`)
    if (!pipeline.observedFired) gaps.push(`seam silent: ${SEAMS.events.toolObserved} never fired`)
    if (pipeline.error) gaps.push(`tool pipeline probe failed: ${pipeline.error}`)
  }

  const sandbox = await probeSandbox(ctx, options.requiredEnforcement ?? 'full')
  checked.push('sandbox')
  if (sandbox.error) fatal.push(sandbox.error)

  return { fatal, degraded, gaps, checked }
}

/**
 * The seams a pinned third-party bundle reads off an agent that no EviMed code uses (`seam-manifest.json` `bundleSeams`):
 * `agent.inbox.nextTurn/nextStep` and `session.ownEvents()`. The OpenViking memory bundle decides from them whether its
 * startup profile is already in the conversation, so a rename upstream would not fail anything — the profile would arrive on
 * every start, or never. Asked of the first agent a kernel creates (`evimed-seam-probe`).
 * @param {any} agent
 * @returns {string[]} the ones missing, as the manifest names them
 */
export function bundleSeamGaps(agent) {
  /** @type {string[]} */
  const gaps = []
  if (!Array.isArray(agent?.inbox?.nextTurn) || !Array.isArray(agent?.inbox?.nextStep)) gaps.push('agent.inbox.nextTurn/nextStep')
  if (typeof agent?.session?.ownEvents !== 'function') gaps.push('session.ownEvents')
  return gaps
}

/**
 * @param {any} ctx
 * @returns {Promise<{ policyFired: boolean, observedFired: boolean, error: string | null }>}
 */
async function probeToolPipeline(ctx) {
  const probeName = 'evimed_seam_probe'
  let policyFired = false
  let observedFired = false
  /** @type {(() => void)[]} */
  const disposers = []
  try {
    disposers.push(ctx.on(SEAMS.events.toolPolicy, async (/** @type {any} */ exec, /** @type {any} */ next) => {
      if (String(exec?.name) === probeName) policyFired = true
      return next()
    }))
    disposers.push(ctx.on(SEAMS.events.toolObserved, (/** @type {any} */ exec) => {
      if (String(exec?.name) === probeName) observedFired = true
    }))
    const tool = await defineTool({
      name: probeName,
      description: 'Internal startup probe. Never advertised to a model.',
      parameters: {},
      execute: async () => ({ ok: true, data: { probe: true } }),
    })
    disposers.push(ctx.tools.register(tool))
    // From 0.2.2 a call is a batch, run by the composition's executor row (`tool-executor-native`). A probe that kept the old shape reads as
    // two silent seams, because the batch is refused before either fires.
    await ctx.tools.execute({ calls: [{ type: 'tool-call', id: `probe-${Date.now()}`, name: probeName, arguments: '{}' }], signal: AbortSignal.timeout(5000) })
    return { policyFired, observedFired, error: null }
  } catch (error) {
    return { policyFired, observedFired, error: errorMessage(error) }
  } finally {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // A disposer that throws must not mask the probe's own verdict.
      }
    }
  }
}

/** The line the Landlock launcher prints on stderr when the running kernel's ABI covers only part of the ruleset. */
const LANDLOCK_PARTIAL_LINE = /^landlock-run: partial enforcement \(older Landlock ABI\)$/m

/**
 * Runs one empty command through the sandbox. In a container bwrap is
 * unavailable (it needs an unprivileged user namespace, which Docker's default
 * seccomp and Ubuntu's AppArmor both refuse), so the chain falls to Landlock —
 * and if Landlock is unavailable too, the bash tool fails closed while the
 * runtime still looks healthy. That combination is why this check exists.
 * @param {any} ctx @param {'full'|'partial'} required
 * @returns {Promise<{ error: string | null, enforcement: string }>}
 */
export async function probeSandbox(ctx, required) {
  const shell = ctx.get('shell')
  if (!shell) return { error: 'seam missing: ctx.shell', enforcement: 'none' }
  // `run()` takes a spec from `resolve()`, never a raw request — the executor's
  // own documentation says so, and the sandboxing subclass is where it bites:
  // `resolve()` is what fills `sandboxPolicy` from `ctx.sandboxPolicy`, and
  // `run()` destructures that policy without a default. Calling `run()`
  // directly crashed the probe on "Cannot destructure property 'mode' of
  // 'policy'" — a probe written to prove the seams work, failing on the seam it
  // was using to test them, because until a real container booted nothing had
  // ever executed it.
  if (typeof shell.resolve !== 'function') {
    return { error: 'seam missing: ctx.shell.resolve', enforcement: 'none' }
  }
  // 0.1.7 replaced `run(spec)` and `start(spec)` with one `execute(spec)`,
  // which resolves to a process handle once the command is prepared; awaiting
  // its `result()` is what running it in the foreground means now. The result
  // carries the same `sandbox` facts `run()` returned.
  if (typeof shell.execute !== 'function') {
    return { error: 'seam missing: ctx.shell.execute', enforcement: 'none' }
  }
  try {
    const spec = shell.resolve({ command: 'true', signal: AbortSignal.timeout(10_000) })
    const execution = await shell.execute(spec)
    const result = await execution.result()
    // The harness reports this as `{ mode, denied, enforcement?, runnerFailed? }`
    // under `sandbox`; the flat read is a fallback for a shape that moves.
    const sandbox = result?.sandbox && typeof result.sandbox === 'object' ? result.sandbox : {}
    // A custom runner (the sandbox row's `runnerCommand`, which `deploy/runtime-dsh/evimed-landlock-run.sh` is) is asserted `full` by
    // the kernel without a probe; the Landlock launcher says on stderr, for every command, when the host's kernel enforces only part
    // of the ruleset. The kernel's own Landlock runner reports that as `partial`; this reads the same line, so a profile that
    // requires `full` is not satisfied by a host that does not give it.
    const reported = String(result?.enforcement ?? sandbox.enforcement ?? 'unknown')
    const enforcement = reported === 'full' && LANDLOCK_PARTIAL_LINE.test(String(result?.stderr?.text ?? '')) ? 'partial' : reported
    // `enforcement` is optional in the harness's own type, so its absence has to
    // read as unknown rather than as satisfied — a probe that treats a missing
    // field as a pass is the one that certifies exactly the broken deployment.
    if (sandbox.runnerFailed === true) {
      // The precise shape of G2: the backend never launched, so the bash tool
      // will refuse every command, and nothing else about the runtime looks
      // wrong. Reported separately from the enforcement level because the
      // remedy is different — a host prerequisite, not a profile setting.
      return { error: `sandbox runner failed to launch (enforcement "${enforcement}"); the bash tool will refuse every command`, enforcement }
    }
    if (sandbox.denied === true) {
      return { error: 'the sandbox denied a no-op command; its policy does not match this workspace', enforcement }
    }
    // `true` cannot fail by itself: a command that did not exit 0 never ran. A custom runner is asserted `full` by the kernel whatever
    // happened, and a shell that cannot exec the launcher (dash exits 127) prints nothing the failure signatures could match, so the
    // exit status is the only thing that tells such a deployment from a working one. An absent status is unknown and is not read as a failure.
    const exitCode = result?.exitCode
    const signal = result?.signal
    if ((typeof exitCode === 'number' && exitCode !== 0) || (exitCode === null && signal)) {
      const how = typeof exitCode === 'number' ? `exit ${exitCode}` : `signal ${String(signal)}`
      return { error: `the sandbox could not run a no-op command (${how}); the bash tool will not work (enforcement "${enforcement}")`, enforcement }
    }
    if (required === 'full' && enforcement !== 'full') {
      return { error: `sandbox enforcement is "${enforcement}", this profile requires "full"`, enforcement }
    }
    return { error: null, enforcement }
  } catch (error) {
    return { error: `sandbox probe failed: ${errorMessage(error)}`, enforcement: 'none' }
  }
}

export { registerPluginProbe, registerCitationConfiguration, installedCitationVersion, registerExtensionConfiguration, registerResearchConfiguration, verifyResearchAgent, verifyExtensionAgent, extensionInvocationFacts } from './src/pluginProbe.mjs'

// The compaction settings both sides of the container boundary derive, and the
// request-size guard's measurement and trigger. The compaction itself is the
// kernel's own engine: nothing here replaces it.
export {
  COMPACTION_DEFAULTS,
  COMPACTION_ENV_KEYS,
  REQUEST_BYTES_GUARD,
  compactionConfigFromEnv,
  compactionRuntimeEnv,
  forceCompaction,
  nextRequestBytes,
} from './src/compaction.mjs'

export { decorateEngineToolContext, ENGINE_EXECUTION_CONTEXT } from './src/engineContext.mjs'
export { parsePersonalSkill, createPersonalSkillProvider, validatePersonalSkillRoot } from './src/personalSkills.mjs'
export { createNativeExtensionPreparer, createDisposableNativeExtensionPreparer } from './src/extensionPreparation.mjs'

export { createScopedSkillCatalogue, registerScopedSkillCatalogue, SCOPED_SKILL_ROOTS } from './src/scopedSkillCatalogue.mjs'
export { registerProjectSkillProvider } from './src/projectSkills.mjs'

export { registerHostedLoopx, verifyHostedLoopx } from './src/loopxBootstrap.mjs'

// The official OpenViking memory plugin's way to the control plane: a loopback
// listener that carries the workload token of the moment, the settings stated
// where the plugin cannot be overruled by a file, and the row that starts both.
export {
  MEMORY_BRIDGE_COOLDOWN_MS,
  MEMORY_BRIDGE_DEADLINES,
  MEMORY_BRIDGE_HOST,
  MEMORY_BRIDGE_MAX_BODY_BYTES,
  MEMORY_BRIDGE_PORT,
  MEMORY_BRIDGE_SERVICE,
  MEMORY_BRIDGE_UNAVAILABLE,
  OPENVIKING_PLUGIN_ENVIRONMENT,
  OPENVIKING_PLUGIN_SETTINGS,
  OPENVIKING_WITHHELD_SKILLS,
  createLocalBridgeKey,
  createMemoryBridge,
  pinOpenVikingPluginEnvironment,
  registerMemoryBridge,
} from './src/memoryBridge.mjs'

export { registerPatientMatchingStatus } from './src/patientMatchingStatus.mjs'
