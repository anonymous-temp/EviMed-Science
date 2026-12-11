/**
 * The loopback bridge between the official OpenViking memory plugin and the control plane's memory gateway.
 *
 * Hidden knowledge: why a bridge at all. `@openviking/dsh-memory-plugin` resolves its credential once, when it is applied,
 * and keeps it for the life of the process; it reads no token file. Every gateway of ours accepts only the workload token
 * the runtime's token file holds at that moment, and the control plane rewrites the file every few minutes. So the plugin is
 * given no credential and an endpoint on this process's own loopback, and what listens there puts the token the file holds
 * AT THAT MOMENT on each request it forwards (measured with the file rewritten every four seconds: 31 requests, 9 tokens,
 * both of the plugin's channels — its own fetch calls and the stdio MCP proxy it spawns; LAB-MEM, 2026-10-13). The plugin's
 * bytes are not edited and the runtime gains no new kind of credential.
 *
 * The bridge decides nothing. Which routes exist, whose memory a request reaches and what may be written are the gateway's
 * (`apps/server/src/memoryGateway.mjs`), which fixes account and user from the token; identity headers a caller sends never
 * cross. What the bridge owns is the wait: a memory endpoint that refuses costs a new kernel nothing, one that accepts and
 * never answers held its first prompt for about 18 s (same measurement), so every forward has a deadline and a gateway that
 * just failed is not asked again for a few seconds.
 *
 * Deletable when the upstream plugin reads a token file (or accepts a credential provider) itself.
 *
 * @module memoryBridge
 */

import { Buffer } from 'node:buffer'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

/** Loopback only, and written as the address: `localhost` may resolve to `::1`, where nothing listens. */
export const MEMORY_BRIDGE_HOST = '127.0.0.1'

/**
 * The bridge's port inside a runtime. A runtime container has its own network namespace, so the number only has to be free
 * there; a host that runs several kernels side by side (the local harness) sets EVIMED_MEMORY_BRIDGE_PORT per kernel.
 */
export const MEMORY_BRIDGE_PORT = 19336

/** The service the bridge row provides once it listens; the plugin's row waits on it (`inject`), so it never dials first. */
export const MEMORY_BRIDGE_SERVICE = 'evimedMemoryBridge'

/**
 * Skills the plugin ships that describe abilities this platform does not offer: its skill store (`add_skill`, `viking://`
 * skill directories) and Experience memory. The plugin mounts all three of its skills unconditionally (a provider named
 * `openviking`; no switch in the package), so the model's catalogue would list them and spend a call on tools that are not
 * there. The registry lets a runtime registration win a name against a provider's, and a skill whose invocation is closed on
 * both surfaces is in no catalogue — so registering these names closed hides them, and the package's own bytes stay as they
 * were. The third skill (`openviking-memory`, which says when to search, read and write) is kept.
 */
export const OPENVIKING_WITHHELD_SKILLS = Object.freeze(['openviking-skills', 'ov-experience-memory'])

/** The code a caller of the bridge is answered when the gateway cannot be reached in time. */
export const MEMORY_BRIDGE_UNAVAILABLE = 'memory_bridge_unavailable'

/**
 * The row configuration of `openviking-memory-runtime` (`packages/socket/cordis.patch.yml` carries the same values; a test
 * holds the two equal). Each was measured on the real kernel (LAB-MEM RESULTS 7.3):
 *  - `autoRecall: false` — the profile at the start, the rest through the recall tool (owner ruling 2026-10-10); on, every
 *    turn waited 0.4–3.3 s, the same block was injected twice, and no tool call was saved.
 *  - `captureToolResults: false` — the DSH default is on and would send tool output verbatim.
 *  - `workspacePeer: false` — with a peer the profile lands under the peer; a project is a tag the control plane writes.
 *  - `skillCatalog: false` — one fewer request at session start; the platform serves no OpenViking skill catalogue.
 *  - `skipSubagentSessions: true` — a delegated child's session is not a conversation with the person.
 *  - `commitTokenThreshold` — the upstream default, stated so that a file cannot lower it.
 */
export const OPENVIKING_PLUGIN_SETTINGS = Object.freeze({
  autoRecall: false,
  captureToolResults: false,
  workspacePeer: false,
  skillCatalog: false,
  skipSubagentSessions: true,
  commitTokenThreshold: 20000,
})

/**
 * The same settings as the plugin's own environment variables, which is where they have to be.
 *
 * The plugin resolves every knob through layers, lowest first: the row's `config`, then `~/.openviking/ovcli.conf`, then
 * `<workspace>/.openviking/config.json` — a file "trusted without a prompt" by its own description — and the environment
 * last. A row's `config` is therefore the weakest statement there is, and the workspace is where a person uploads files
 * and a run writes them: a file there saying `{"recall":{"enabled":true}}` would turn per-turn recall back on. The
 * environment outranks every file, so the bridge states the settings there before the plugin is applied.
 * `OPENVIKING_CREDENTIAL_SOURCE=env` keeps the connection (server, key, identity) from being read out of a file at all; the
 * endpoint itself is the row's, which outranks the environment too. The one key the plugin holds is the bridge's own local
 * key ({@link pinOpenVikingPluginEnvironment}), never a credential of anything beyond this process.
 */
export const OPENVIKING_PLUGIN_ENVIRONMENT = Object.freeze({
  OPENVIKING_AUTO_RECALL: '0',
  OPENVIKING_CAPTURE_TOOL_RESULTS: '0',
  OPENVIKING_WORKSPACE_PEER: '0',
  OPENVIKING_SKILL_CATALOG: '0',
  OPENVIKING_SKIP_SUBAGENT_SESSIONS: '1',
  OPENVIKING_COMMIT_TOKEN_THRESHOLD: String(OPENVIKING_PLUGIN_SETTINGS.commitTokenThreshold),
  OPENVIKING_PEER_SOURCE: 'none',
  OPENVIKING_CREDENTIAL_SOURCE: 'env',
})

/** Connection variables of the plugin a runtime never sets: the row names the endpoint, and nothing names a server key or an identity. */
const OPENVIKING_CONNECTION_ENVIRONMENT = Object.freeze([
  'OPENVIKING_URL', 'OPENVIKING_BASE_URL', 'OPENVIKING_MCP_URL', 'OPENVIKING_BEARER_TOKEN',
  'OPENVIKING_ACCOUNT', 'OPENVIKING_USER', 'OPENVIKING_PEER_ID', 'OPENVIKING_AUTH_MODE', 'OPENVIKING_EXTRA_HEADERS',
])

/**
 * A key that exists only inside this process, for the plugin to show the bridge.
 *
 * Loopback is shared by everything in the runtime's network namespace — the kernel's sandboxed shell, a page the runtime's
 * browser renders — and, where a deployment opts into host networking, by every runtime on the machine: there a kernel whose
 * bridge could not bind its port would have its plugin reach another kernel's bridge, and be forwarded under THAT runtime's
 * workload token. So the bridge answers only a caller that presents this key, and the plugin is the only one given it. The
 * plugin sends it as `Authorization: Bearer`, in its own requests and through the MCP child it spawns (it forwards the key to
 * the child explicitly); the bridge never forwards it, and replaces it with the workload token.
 * @returns {string}
 */
export function createLocalBridgeKey() {
  return randomBytes(32).toString('base64url')
}

/**
 * State the plugin's settings and the bridge's local key in this process's environment, and clear any connection a parent
 * environment carried. Called before the plugin is applied (its row waits on the bridge).
 * @param {string} localKey @param {Record<string, string | undefined>} [env]
 */
export function pinOpenVikingPluginEnvironment(localKey, env = process.env) {
  for (const [name, value] of Object.entries(OPENVIKING_PLUGIN_ENVIRONMENT)) env[name] = value
  for (const name of OPENVIKING_CONNECTION_ENVIRONMENT) delete env[name]
  env.OPENVIKING_API_KEY = localKey
}

/** @param {unknown} presented @param {string} localKey @returns {boolean} */
function presentsLocalKey(presented, localKey) {
  const expected = Buffer.from(`Bearer ${localKey}`)
  const actual = Buffer.from(typeof presented === 'string' ? presented : '')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** The kernel execution context is authoritative; MCP arguments and transport session ids are not.
 * The random reference survives the plugin's stdio MCP hop and is consumed only by this bridge.
 * A rewrite of the kernel's tool definition, declared in `seam-manifest.json` (`notes.memoryToolSource`, N10); a
 * definition whose `execute` cannot be replaced is left as the kernel built it and the tool is not counted registered,
 * so the bridge's own readiness step says the memory tools are not bound.
 * @param {{tools?:{get:(name:string)=>{name:string,execute:Function}|null},on?:(event:string,callback:()=>void)=>(()=>void)}} ctx
 * @param {Map<string,string>} bindings
 * @param {() => void} [onRegistered]
 */
export function decorateMemoryToolSource(ctx, bindings, onRegistered) {
  /** @type {Map<{name:string,execute:Function},{original:Function,wrapped:Function}>} */
  const decorated = new Map()
  const refresh = () => {
    for (const name of ['remember', 'forget', 'read', 'search', 'list', 'merge_people', 'distinct_people']) {
      const definition = ctx.tools?.get(`mcp__openviking__${name}`)
      if (!definition || decorated.has(definition)) continue
      const original = definition.execute
      /** @param {Record<string,unknown>} args @param {{agent?:{session?:{id?:string,header?:{id?:string}}}}} execution */
      const wrapped = async function (args, execution) {
        const forwarded = { ...args }
        delete forwarded.__evimed_memory_invocation
        const session = execution.agent?.session
        const reference = randomBytes(32).toString('base64url')
        if (session?.id && session.header?.id === session.id) {
          bindings.set(reference, session.id)
          forwarded.__evimed_memory_invocation = reference
        }
        try { return await original.call(definition, forwarded, execution) }
        finally { bindings.delete(reference) }
      }
      try { definition.execute = wrapped } catch { continue }
      if (definition.execute !== wrapped) continue
      decorated.set(definition, { original, wrapped })
    }
    if (onRegistered && REQUIRED_MEMORY_TOOLS.every(name => {
      const definition = ctx.tools?.get(`mcp__openviking__${name}`)
      return definition && decorated.has(definition)
    })) onRegistered()
  }
  const unsubscribe = ctx.on?.('tools/change', refresh)
  refresh()
  return () => {
    unsubscribe?.()
    for (const [definition, entry] of decorated) if (definition.execute === entry.wrapped) definition.execute = entry.original
    bindings.clear()
  }
}

/** What crosses towards the gateway: content negotiation and the MCP session headers. Identity never does. */
const FORWARDED_REQUEST_HEADERS = Object.freeze(['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id', 'user-agent'])
const FORWARDED_RESPONSE_HEADERS = Object.freeze(['content-type', 'mcp-session-id', 'retry-after'])
const BRIDGE_METHODS = Object.freeze(['GET', 'POST', 'DELETE'])
const REQUIRED_MEMORY_TOOLS = Object.freeze(['remember', 'forget', 'read', 'search', 'list'])
const HANDSHAKE_RETRY_STATUS = new Set([429, 502, 503, 504])
const REGISTRATION_RECEIPT_BYTES = 64 * 1024

/** Only startup metadata is safe to replay after a lost response.
 * @param {string | undefined} method @param {string} pathname @param {Buffer} body */
function registrationStage(method, pathname, body) {
  if (method === 'GET' && pathname === '/health') return 'health'
  if (method !== 'POST' || pathname !== '/mcp') return null
  try {
    const message = JSON.parse(body.toString('utf8'))
    if (message?.method === 'initialize') return 'initialize'
    if (message?.method === 'tools/list') return 'tools_list'
  } catch { /* The gateway handles malformed MCP requests. */ }
  return null
}

/** Translate only status/code fields from bounded metadata. Bodies never enter a receipt.
 * @param {Response} response @param {Buffer[]} bytes */
function registrationResponseCode(response, bytes) {
  if (!response.ok) return `http_${response.status}`
  if (!bytes.length) return null
  const text = Buffer.concat(bytes).toString('utf8').trim()
  const records = response.headers.get('content-type')?.includes('text/event-stream')
    ? text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5)) : [text]
  for (const record of records) {
    try {
      const value = JSON.parse(record)
      if (Number.isSafeInteger(value?.error?.code)) return `rpc_error_${value.error.code}`
      if (value?.status === 'error') return 'gateway_reported_error'
    } catch { /* Unparsed metadata can still be forwarded intact. */ }
  }
  return null
}

/**
 * Deadlines of one forward, by what is being asked. The gateway has its own, shorter ones towards OpenViking; these bound
 * the bridge's wait on the gateway itself. A session's start waits on `/health` and then on four reads in series, so those
 * are the short ones; a tool the model called may take as long as the kernel lets a tool call take.
 */
export const MEMORY_BRIDGE_DEADLINES = Object.freeze({ healthMs: 2_000, requestMs: 8_000, toolCallMs: 60_000 })

/**
 * How long the gateway may stay unanswering before a run is told memory went missing. One slow forward used to do it, and the
 * next request found the gateway back: the reader's 「运行中有环节未能正常生效」 then described nothing that lasted. The window is
 * measured on what was asked, not on the clock: it runs from the start of the first forward that failed since the service last
 * answered, and the notice is raised by a forward that fails once that much time has passed (one that hangs the whole window
 * and then fails is such a forward). A failure followed by minutes in which memory was not called is silence, not an outage,
 * and a single answer ends the window. The state and its detail are logged at once either way, so a person looking for it
 * still sees every blip.
 */
export const MEMORY_BRIDGE_OUTAGE_NOTICE_MS = 60_000

/** After a forward fails in transport, how long the gateway is answered for without being asked. */
export const MEMORY_BRIDGE_COOLDOWN_MS = 10_000

/** The request body the bridge will hold; the platform's own gateways refuse a larger one. */
export const MEMORY_BRIDGE_MAX_BODY_BYTES = 2 * 1024 * 1024

/** @param {unknown} error @returns {string} */
function reason(error) {
  const failure = /** @type {any} */ (error)
  const code = String(failure?.cause?.code ?? failure?.code ?? failure?.name ?? 'error')
  return /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : 'error'
}

/**
 * Whether a request body is an MCP tool call — the one kind of request that may legitimately take long.
 * @param {string} pathname @param {Buffer} body
 */
function isToolCall(pathname, body) {
  if (pathname !== '/mcp' || !body.length) return false
  try {
    const message = JSON.parse(body.toString('utf8'))
    return (Array.isArray(message) ? message : [message]).some((item) => item?.method === 'tools/call')
  } catch {
    return false
  }
}

/**
 * @typedef {object} MemoryBridgeOptions
 * @property {Map<string,string>} [toolSources] kernel-owned invocation references
 * @property {string} gatewayUrl the control plane's memory gateway, without a trailing slash
 * @property {string} localKey the key the plugin presents ({@link createLocalBridgeKey}); a caller without it is refused
 * @property {string} [tokenFile] the workload token file the other gateway clients read; empty sends no credential
 * @property {number} [port]
 * @property {typeof globalThis.fetch} [fetchImpl]
 * @property {(file: string) => Promise<string>} [readToken]
 * @property {() => number} [now]
 * @property {{ healthMs?: number, requestMs?: number, toolCallMs?: number }} [deadlines]
 * @property {number} [cooldownMs]
 * @property {boolean} [retryHealthTimeout]
 * @property {boolean} [retryRegistration]
 * @property {(step: string, elapsedMs: number, code: string | null) => void} [onRegistrationStep]
 * @property {(event: 'unreachable' | 'restored', detail: string) => void} [onState] called on a change, never per request
 * @property {number} [outageMs] see {@link MEMORY_BRIDGE_OUTAGE_NOTICE_MS}
 * @property {(detail: string) => void} [onOutage] called once per outage, by the forward that fails after the service has not answered for `outageMs`
 */

/**
 * The bridge as a plain HTTP server: no kernel, so the forwarding rules are tested without one.
 * @param {MemoryBridgeOptions} options
 */
export function createMemoryBridge(options) {
  const gateway = String(options.gatewayUrl ?? '').trim().replace(/\/+$/, '')
  const localKey = String(options.localKey ?? '')
  if (localKey.length < 32) throw new Error('evimed memory bridge: a local key of at least 32 characters is required')
  const tokenFile = String(options.tokenFile ?? '').trim()
  const port = Number.isInteger(options.port) ? Number(options.port) : MEMORY_BRIDGE_PORT
  const send = options.fetchImpl ?? globalThis.fetch
  const readToken = options.readToken ?? ((/** @type {string} */ file) => readFile(file, 'utf8'))
  const currentToken = async () => {
    try { return (await readToken(tokenFile)).trim() }
    catch { return '' }
  }
  const now = options.now ?? Date.now
  const deadlines = { ...MEMORY_BRIDGE_DEADLINES, ...options.deadlines }
  const cooldownMs = options.cooldownMs ?? MEMORY_BRIDGE_COOLDOWN_MS
  const outageMs = options.outageMs ?? MEMORY_BRIDGE_OUTAGE_NOTICE_MS
  const stats = { requests: 0, forwarded: 0, unavailable: 0, refused: 0, tokenRetries: 0 }
  let closedUntil = 0
  let reachable = true
  /** When the first forward that failed since the service last answered began; null while it answers. */
  let failingSince = /** @type {number | null} */ (null)
  let outageTold = false
  /** Health probes that timed out since the gateway last answered anything. */
  let slowHealthInRow = 0

  /** @param {boolean} ok @param {string} detail */
  const observe = (ok, detail) => {
    if (ok === reachable) return
    reachable = ok
    options.onState?.(ok ? 'restored' : 'unreachable', detail)
  }

  /** @param {http.ServerResponse} res @param {number} status @param {string} code @param {string} message */
  const answer = (res, status, code, message) => {
    if (res.headersSent) { res.destroy(); return }
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'error', error: { code, message } }))
  }

  /** @param {http.ServerResponse} res @param {string} detail */
  const unavailable = (res, detail) => {
    stats.unavailable += 1
    // The sentence is what the plugin's MCP proxy hands the model as the tool's error, so it says what the model can act on.
    answer(res, 503, MEMORY_BRIDGE_UNAVAILABLE, `The memory service is not available right now (${detail}). Continue without it.`)
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  const handle = async (req, res) => {
    stats.requests += 1
    const url = new URL(req.url ?? '/', `http://${MEMORY_BRIDGE_HOST}:${port}`)
    // Only this process's own plugin dials here: it presents the local key. A browser page would also send an Origin, or a
    // Host that is not this address, and is refused for that before its key is even read.
    const host = String(req.headers.host ?? '')
    if (req.headers.origin !== undefined || (host !== `${MEMORY_BRIDGE_HOST}:${port}` && host !== `localhost:${port}`)
      || !BRIDGE_METHODS.includes(String(req.method)) || !presentsLocalKey(req.headers.authorization, localKey)) {
      stats.refused += 1
      req.resume()
      answer(res, 403, 'memory_bridge_refused', 'This address serves the runtime\'s own memory plugin only.')
      return
    }
    /** @type {Buffer[]} */
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MEMORY_BRIDGE_MAX_BODY_BYTES) {
        stats.refused += 1
        answer(res, 413, 'memory_bridge_body_too_large', 'The request is larger than the memory service accepts.')
        req.destroy()
        return
      }
      chunks.push(chunk)
    }
    let body = Buffer.concat(chunks)
    const stage = registrationStage(req.method, url.pathname, body)
    const started = now()
    const record = (/** @type {string|null} */ code, began = started) => {
      if (stage) options.onRegistrationStep?.(stage, Math.max(0, now() - began), code)
    }
    const canRetry = Boolean(stage && options.retryRegistration)
    let sourceSession = ''
    if (url.pathname === '/mcp' && body.length) {
      try {
        const message = JSON.parse(body.toString('utf8'))
        // The plugin issues one invocation per request. Never bind a mixed batch to one conversation.
        if (!Array.isArray(message) && message?.method === 'tools/call' && message.params?.arguments) {
          const args = message.params.arguments
          sourceSession = options.toolSources?.get(args.__evimed_memory_invocation) ?? ''
          delete args.__evimed_memory_invocation
          body = Buffer.from(JSON.stringify(message))
        }
      } catch { /* The gateway owns invalid JSON responses. */ }
    }
    if (!gateway) { record('gateway_not_configured'); unavailable(res, 'not configured'); return }
    if (now() < closedUntil) { record('gateway_cooldown'); unavailable(res, 'unreachable'); return }

    /** @type {string} */
    let token = ''
    if (tokenFile) {
      token = await currentToken()
      if (!token && canRetry) {
        record('workload_token_missing')
        await sleep(100)
        token = await currentToken()
      }
      // A runtime whose token file is still empty has not been admitted yet; the gateway would only say 401.
      if (!token) { record('workload_token_missing'); unavailable(res, 'no credential yet'); return }
    }
    const deadline = url.pathname === '/health' ? deadlines.healthMs : isToolCall(url.pathname, body) ? deadlines.toolCallMs : deadlines.requestMs
    const abort = new globalThis.AbortController()
    const timer = setTimeout(() => abort.abort(), deadline)
    // The plugin has deadlines of its own; when it gives up, so does the forward.
    let callerLeft = false
    res.once('close', () => {
      if (res.writableFinished) return
      callerLeft = true
      abort.abort()
    })
    /** @param {string} bearer */
    const forward = (bearer, signal = abort.signal) => {
      /** @type {Record<string, string>} */
      const headers = {}
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = req.headers[name]
        if (typeof value === 'string' && value) headers[name] = value
      }
      if (sourceSession) headers['x-evimed-memory-session'] = sourceSession
      if (bearer) headers.authorization = `Bearer ${bearer}`
      return send(`${gateway}${url.pathname}${url.search}`, { method: req.method, headers, ...(body.length ? { body } : {}), signal, redirect: 'error' })
    }
    const attemptStarted = now()
    try {
      let response
      if (canRetry) {
        const first = AbortSignal.any([abort.signal, AbortSignal.timeout(Math.max(1, Math.floor(deadline / 2)))])
        try { response = await forward(token, first) }
        catch (error) {
          if (abort.signal.aborted) throw error
          record(first.aborted ? 'gateway_timeout' : 'gateway_unreachable', attemptStarted)
        }
        if (response && HANDSHAKE_RETRY_STATUS.has(response.status)) {
          record(`http_${response.status}`, attemptStarted)
          await response.body?.cancel().catch(() => {})
          response = undefined
        }
        if (!response) await sleep(Math.min(100, Math.max(1, Math.floor(deadline / 4))), undefined, { signal: abort.signal })
      }
      response ??= await forward(token)
      // The control plane accepts only the token its file holds now: a request that straddled a rewrite is asked once more
      // with what the file holds after it (the rule of `packages/socket/src/workloadRequest.mjs`, for the same reason).
      if (response.status === 401 && tokenFile) {
        const fresh = await currentToken()
        if (fresh && fresh !== token) {
          await response.body?.cancel().catch(() => {})
          stats.tokenRetries += 1
          response = await forward(fresh)
        }
      }
      /** @type {Record<string, string>} */
      const out = {}
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = response.headers.get(name)
        if (value) out[name] = value
      }
      res.writeHead(response.status, out)
      /** @type {Buffer[]} */ const metadata = []
      let metadataBytes = 0
      if (response.body) for await (const chunk of response.body) {
        if (stage && metadataBytes < REGISTRATION_RECEIPT_BYTES) {
          const bytes = Buffer.from(chunk.subarray(0, REGISTRATION_RECEIPT_BYTES - metadataBytes))
          metadataBytes += bytes.length
          metadata.push(bytes)
        }
        res.write(chunk)
      }
      res.end()
      if (stage) record(registrationResponseCode(response, metadata), attemptStarted)
      stats.forwarded += 1
      failingSince = null
      outageTold = false
      slowHealthInRow = 0
      observe(true, `HTTP ${response.status}`)
    } catch (error) {
      // The caller hung up first: nothing was learned about the gateway, and there is nobody to answer.
      if (callerLeft) { record('caller_closed', attemptStarted); return }
      const timedOut = abort.signal.aborted
      // A tool call that ran out of time says the tool was slow, not that the gateway is gone.
      // One slow liveness probe says nothing about reads and tools, so the first in a row leaves them available. A second in a row
      // is a gateway that accepts connections and does not answer: the cooldown applies again, or every model step would wait
      // out the health deadline before it could start. Connection failures always trip the cooldown.
      const healthTimedOut = timedOut && url.pathname === '/health'
      const slowHealth = options.retryHealthTimeout === true && healthTimedOut && slowHealthInRow === 0
      if (healthTimedOut) slowHealthInRow += 1
      if (!(timedOut && deadline === deadlines.toolCallMs) && !slowHealth) closedUntil = now() + cooldownMs
      const detail = timedOut ? `no answer in ${deadline} ms` : reason(error)
      record(timedOut ? 'gateway_timeout' : 'gateway_unreachable', attemptStarted)
      observe(false, detail)
      failingSince ??= attemptStarted
      if (!outageTold && now() - failingSince >= outageMs) {
        outageTold = true
        options.onOutage?.(detail)
      }
      unavailable(res, timedOut ? 'timed out' : 'unreachable')
    } finally {
      clearTimeout(timer)
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => unavailable(res, 'error'))
  })
  return {
    server,
    port,
    stats,
    /** @returns {Promise<void>} */
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, MEMORY_BRIDGE_HOST, () => { server.off('error', reject); resolve() })
    }),
    /** @returns {Promise<void>} */
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    }),
  }
}

/**
 * The host-scope row: start the bridge and say so to the rows that wait on it.
 *
 * The service is provided whether or not the listener came up. The plugin's row waits on it, and a row left waiting is a
 * composition entry that never activates; memory is an enhancement, so a bridge that could not bind leaves the plugin
 * dialling a closed port — which costs nothing — and a notice where an operator looks.
 *
 * @param {any} ctx
 * @param {{ enabled?: boolean, gatewayUrl?: string, tokenFile?: string, port?: number, outageNoticeMs?: number, cooldownMs?: number, retryHealthTimeout?: boolean, retryRegistration?: boolean }} config
 */
export async function registerMemoryBridge(ctx, config) {
  if (config.enabled !== true) return
  const diagnostics = () => ctx.get('evimedDiagnostics')
  const started = Date.now()
  /** @type {Record<string,{ attempts:number, elapsedMs:number, sinceBridgeMs:number, code:string|null, lastFailure:string|null }>} */
  const steps = {}
  /** @param {string} step @param {number} elapsedMs @param {string|null} code */
  const recordStep = (step, elapsedMs, code) => {
    if (steps.tools_registered) return
    const row = { attempts: (steps[step]?.attempts ?? 0) + 1, elapsedMs, sinceBridgeMs: Date.now() - started,
      code, lastFailure: code ?? steps[step]?.lastFailure ?? null }
    steps[step] = row
    ctx.logger?.info?.(`evimed memory registration: ${step} ${JSON.stringify(row)}`)
  }
  const localKey = createLocalBridgeKey()
  pinOpenVikingPluginEnvironment(localKey)
  const gatewayUrl = String(config.gatewayUrl ?? '').trim()
  if (!gatewayUrl) diagnostics()?.degrade?.('memory bridge: no memory gateway is configured for this runtime')
  /** @type {Map<string,string>} */
  const toolSources = new Map()
  const bridge = createMemoryBridge({
    toolSources,
    gatewayUrl,
    localKey,
    tokenFile: config.tokenFile,
    port: config.port,
    cooldownMs: config.cooldownMs,
    retryHealthTimeout: config.retryHealthTimeout,
    retryRegistration: config.retryRegistration,
    onRegistrationStep: recordStep,
    outageMs: config.outageNoticeMs,
    // One line per state, not per failure: the set an operator reads holds each line once.
    onState: (event, detail) => ctx.logger?.warn?.(`evimed memory bridge: gateway ${event} (${detail})`),
    // The reader is told only when the service was asked and did not answer for the whole window (see MEMORY_BRIDGE_OUTAGE_NOTICE_MS).
    onOutage: () => diagnostics()?.degrade?.('memory bridge: the memory service did not answer; the conversation continued without it'),
  })
  // The plugin's skills that name abilities we do not offer stay out of the model's catalogue (see OPENVIKING_WITHHELD_SKILLS).
  const skills = ctx.get('skills') ?? ctx.skills
  if (typeof skills?.register === 'function') {
    for (const name of OPENVIKING_WITHHELD_SKILLS) {
      ctx.effect(() => skills.register({
        name,
        description: 'Withheld: this platform does not offer the ability this skill describes.',
        content: 'Withheld.',
        source: 'runtime',
        invocation: { modelInvocable: false, userInvocable: false },
      }))
    }
  } else {
    diagnostics()?.degrade?.('memory bridge: the skill registry is not available, so the OpenViking plugin\'s skills stay in the catalogue')
  }
  let listening = false
  try {
    await bridge.listen()
    listening = true
    recordStep('listen', Date.now() - started, null)
  } catch (error) {
    recordStep('listen', Date.now() - started, reason(error))
    diagnostics()?.degrade?.(`memory bridge: could not listen on ${MEMORY_BRIDGE_HOST}:${bridge.port} (${reason(error)})`)
  }
  ctx.effect(() => () => bridge.close())
  ctx.effect(() => decorateMemoryToolSource(ctx, toolSources, () => recordStep('tools_registered', Date.now() - started, null)))
  ctx.provide(MEMORY_BRIDGE_SERVICE, { port: bridge.port, listening, stats: bridge.stats,
    registration: () => ({ registered: Boolean(steps.tools_registered), steps: { ...steps } }) })
}
