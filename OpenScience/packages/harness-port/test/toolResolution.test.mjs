import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope, scopeTarget } from '@deepseek-ai/dsh-scope'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { beforeClaimedToolResolution, restrictAgentTools, SEAMS } from '../index.mjs'

test('claimed preparation changes the native tool set through the loop context before prompt assembly', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new SystemPrompt(ctx, {})
  const registry = new ToolsService(ctx)
  registry.setExecutor(new NativeToolExecutor(ctx))
  registry.register({
    name: 'research_tool',
    description: 'Fixture research tool',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [] },
    async execute() { return {} },
  })
  /** @type {any} */
  const agent = { session: { id: 'round' } }
  /** @type {any} */
  const loop = ctx.extend()
  agent.ctx = createScope(loop, agent).ctx
  const release = restrictAgentTools(agent, { deny: ['research_tool'] })
  const original = registry.resolve
  const preset = {}
  const mounted = createScope(ctx, preset).ctx
  bindScopeParent(agent, preset)
  const dispose = beforeClaimedToolResolution(mounted, async (subject, claim) => {
    assert.equal(subject, agent)
    assert.deepEqual(claim.inputs, [{ requestId: 'round-1', text: 'Start the round' }])
    release()
  })
  t.after(dispose)

  const carrier = scopeTarget(agent, agent)
  await loop.serial(carrier, SEAMS.events.sessionStart, { agent, source: 'startup' })
  loop.emit(carrier, SEAMS.events.inputClaimed, {
    agent,
    turn: 1,
    message: { role: 'user', source: { kind: 'user', rpcId: 'round-1' }, content: [{ type: 'text', text: 'Start the round' }] },
  })
  const signal = AbortSignal.timeout(2000)
  const toolSet = await loop.get('tools').resolve({ agent, signal })
  assert.ok(toolSet.view(agent).has('research_tool'))
  const assembly = await loop.get('systemPrompt').assemble({ agent, scope: agent, signal, toolSet })
  assert.deepEqual(assembly.tools.map((/** @type {{name:string}} */ schema) => schema.name), ['research_tool'])
  toolSet.dispose()
  dispose()
  assert.equal(registry.resolve, original)
})
