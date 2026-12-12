/** Per-invocation model policy for specialist and deterministic MCP bodies. */
export const ENGINE_EXECUTION_CONTEXT = '__evimed_execution_context'
const ENGINE_TOOLS = Object.freeze(['meta_analysis', 'mendelian_randomization', 'bibliometric_analysis',
  'research_topic_selection', 'peer_review', 'drug_safety_analysis', 'research_calculate', 'kb_search', 'kb_browse', 'vcr_read', 'vcr_write', 'vcr_simulate', 'trial_registry_record', 'curve_digitize', 'evidence_pool'].map(name => `mcp__evimed__${name}`))

/**
 * Decorate existing global definitions without registering scoped shadows or
 * changing visibility, schemas, guards, or result projection. Public arguments
 * are frozen by DSH; only the fresh object handed to the MCP body is extended.
 *
 * A rewrite of the kernel's tool definition, declared in `seam-manifest.json` (`notes.engineToolContext`, N10): DSH 0.2.2's
 * MCP client forwards no per-call context. A definition whose `execute` cannot be replaced (a frozen definition in a
 * later kernel) is reported through `onUndecorated` and the tool runs as the kernel built it, without the context.
 * @param {any} ctx @param {(name: string, reason: string) => void} [onUndecorated] @returns {() => void}
 */
export function decorateEngineToolContext(ctx, onUndecorated = () => {}) {
  /** @type {Map<any, {original: Function, wrapped: Function}>} */
  const decorated = new Map()
  const refresh = () => {
    for (const [definition, entry] of decorated) {
      if (ctx.tools?.get(definition.name) === definition) continue
      if (definition.execute === entry.wrapped) definition.execute = entry.original
      decorated.delete(definition)
    }
    for (const name of ENGINE_TOOLS) {
      const definition = ctx.tools?.get(name)
      if (!definition || definition.name !== name || typeof definition.execute !== 'function' || decorated.has(definition)) continue
      const original = definition.execute
      /** @param {any} args @param {any} exec */
      const wrapped = function (args, exec) {
        if (!args || typeof args !== 'object' || Array.isArray(args)) return original.call(definition, args, exec)
        const forwarded = { ...args }
        delete forwarded[ENGINE_EXECUTION_CONTEXT]
        const session = exec.agent?.session
        let knowledgeSession = session
        if (name === 'mcp__evimed__kb_search' || name === 'mcp__evimed__kb_browse') {
          const visited = new Set()
          while (knowledgeSession?.header?.origin === 'subagent') {
            if (visited.has(knowledgeSession.id) || visited.size >= 8 || ctx.sessions?.get?.(knowledgeSession.id) !== knowledgeSession) throw new Error('Knowledge session lineage unavailable')
            visited.add(knowledgeSession.id)
            knowledgeSession = ctx.sessions.get(knowledgeSession.header.parentSession)
            if (!knowledgeSession) throw new Error('Knowledge session lineage unavailable')
          }
        }
        const config = session?.requestHeader?.()?.config
        if (config && typeof session.id === 'string') {
          forwarded[ENGINE_EXECUTION_CONTEXT] = {
            v: 1, sessionId: knowledgeSession.id, callId: String(exec.callId), rootCallId: String(exec.rootCallId ?? exec.callId),
            provider: config.provider, model: config.model,
            ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: String(config.reasoningEffort) }),
          }
        }
        return original.call(definition, forwarded, exec)
      }
      try {
        definition.execute = wrapped
      } catch (error) {
        onUndecorated(name, error instanceof Error ? error.message : String(error))
        continue
      }
      if (definition.execute !== wrapped) {
        onUndecorated(name, 'the definition kept its own execute')
        continue
      }
      decorated.set(definition, { original, wrapped })
    }
  }
  const unsubscribe = ctx.on('tools/change', refresh)
  refresh()
  return () => {
    unsubscribe()
    for (const [definition, entry] of decorated) {
      if (definition.execute === entry.wrapped) definition.execute = entry.original
    }
    decorated.clear()
  }
}
