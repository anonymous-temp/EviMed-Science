/** Nonsecret specialist job policy, captured from the generating request. */
import { decorateEngineToolContext, configSchema } from '@evimed/harness-port'

const Schema = await configSchema()
export const Config = Schema.object({})
export const name = 'evimed-engine-context'
export const inject = ['tools']

/** @param {any} ctx */
export function apply(ctx) {
  const said = new Set()
  ctx.effect(() => decorateEngineToolContext(ctx, (tool, reason) => {
    if (said.has(tool)) return
    said.add(tool)
    ctx.get('evimedDiagnostics')?.degrade?.(`engine context not decorated: ${tool} runs without its model route (${reason})`)
  }))
}
