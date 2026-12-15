import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, agentEvents } from '@deepseek-ai/dsh-agent'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { createUserMessage, LlmAdapter, LlmRuntime, ToolCallId } from '@deepseek-ai/dsh-llm'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { registeredToolNames, beforeClaimedToolResolution, restrictAgentTools, SEAMS } from '../index.mjs'

const modelSelection = { provider: 'fixture', model: 'fixture-model' }

test('the pinned loop claims real inbox input and both presents and executes a first-request grant', { timeout: 5000 }, async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new SessionStore(ctx)
  new PersistedSessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  await ctx.plugin(AgentRegistry).await()
  await ctx.plugin(SystemPrompt, {}).await()
  const registry = new ToolsService(ctx)
  registry.setRoot(new NativeToolRegistry())
  const llm = new LlmRuntime(ctx)
  /** @type {import('@deepseek-ai/dsh-llm').GenerateOptions[]} */
  const requests = []
  /** @type {unknown[]} */
  const errors = []
  let executed = 0
  class FixtureAdapter extends LlmAdapter {
    /** @param {import('@deepseek-ai/dsh-llm').GenerateOptions} request
     * @returns {AsyncGenerator<import('@deepseek-ai/dsh-llm').StreamChunk>} */
    async *stream(request) {
      requests.push(request)
      if (requests.length === 1) {
        agent.followup(input('queued'))
        agent.steer(input('steer'))
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'block-end', index: 0, block: {
          type: 'tool-call', id: ToolCallId('research-call'), name: 'research_tool', arguments: '{}',
        } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
  }
  llm.registerAdapter(['fixture'], new FixtureAdapter())
  registry.register({
    name: 'research_tool',
    description: 'Fixture research tool',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'Research result' }] },
    async execute() { executed++; return {} },
  })
  ctx.on('agent/error', ({ error }) => { errors.push(error) })
  await ctx.plugin(AgentLoop, { maxParallelToolCalls: 1 }).await()
  const loop = /** @type {AgentLoop} */ (ctx.get('agentLoop'))
  const preset = {}
  const mounted = createScope(ctx, preset).ctx
  const agent = await loop.create(SessionId('round'), modelSelection)
  bindScopeParent(agent, preset)
  const input = (/** @type {string} */ id) => createUserMessage({
    source: { kind: 'user', rpcId: id }, content: [{ type: 'text', text: id }],
  })
  const release = restrictAgentTools(agent, { deny: ['research_tool'] })
  const premature = ToolStep.capture(registry, agent)
  assert.deepEqual(premature.declarations, [])
  t.after(beforeClaimedToolResolution(mounted, async (subject, claim) => {
    assert.equal(subject, agent)
    if (claim.inputs[0]?.requestId === 'edit') {
      const pending = agent.inbox.nextTurn[0]
      if (claim.inputs[0].text === 'edit') {
        agent.inbox.replace(pending.id, createUserMessage({
          source: { kind: 'user', rpcId: 'edit' }, content: [{ type: 'text', text: 'replacement' }],
        }))
        return () => { throw new Error('the stale grant was published') }
      }
      assert.equal(claim.inputs[0].text, 'replacement')
      return
    }
    if (claim.inputs[0]?.requestId === 'failure') throw new Error('preparation failed')
    if (claim.inputs[0]?.requestId === 'queued') {
      await new Promise(resolve => globalThis.setImmediate(resolve))
      return () => { restrictAgentTools(agent, { deny: ['research_tool'] }) }
    }
    if (claim.inputs.length) {
      assert.deepEqual(claim.inputs, [{ requestId: 'round-1', text: 'Start the round' }])
      await new Promise(resolve => globalThis.setImmediate(resolve))
      return () => release()
    }
  }))

  agent.followup(createUserMessage({
    source: { kind: 'user', rpcId: 'round-1' },
    content: [{ type: 'text', text: 'Start the round' }],
  }))
  await agent.whenIdle()
  assert.deepEqual(errors, [])
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[0].tools?.map(tool => tool.name), ['research_tool'])
  assert.equal(executed, 1)
  assert.deepEqual(requests[1].tools, requests[0].tools)
  assert.ok(JSON.stringify(requests[1].messages).includes('Research result'))
  assert.ok(JSON.stringify(requests[1].messages).includes('steer'))
  assert.deepEqual(requests[2].tools ?? [], [])
  assert.ok(JSON.stringify(requests[2].messages).includes('queued'))
  agent.followup(input('edit'))
  await agent.whenIdle()
  assert.equal(requests.length, 4)
  assert.ok(JSON.stringify(requests[3].messages).includes('replacement'))
  assert.deepEqual(requests[3].tools ?? [], [])
  agent.followup(input('failure'))
  await agent.whenIdle()
  assert.equal(requests.length, 4, 'no model call after failed preparation')
  assert.equal(errors.length, 1)
  assert.match(String(errors[0]), /工具准备失败/)

})

test('a remounted preparation recognizes its live root while a second preset stays mounted', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new PersistedSessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  await ctx.plugin(AgentRegistry).await()
  await ctx.plugin(SystemPrompt, {}).await()
  const registry = new ToolsService(ctx)
  registry.setRoot(new NativeToolRegistry())
  registry.register({
    name: 'fixture_tool',
    description: 'Fixture tool',
    parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [] },
    async execute() { return {} },
  })
  const original = registry.getAll
  /** @type {(string | undefined)[]} */
  const notified = []
  const preset = (/** @type {string} */ id) => {
    const key = {}
    const mounted = createScope(ctx, key).ctx
    /** @type {any} */
    const root = { session: { id } }
    root.ctx = createScope(ctx, root, { parent: key }).ctx
    root.dispatch = agentEvents(ctx, root)
    return { root, mounted }
  }
  const first = preset('first')
  const second = preset('second')
  /** @param {ReturnType<typeof preset>} preset */
  const mount = ({ root, mounted }) => beforeClaimedToolResolution(mounted, async (agent, claimed) => {
    assert.equal(agent, root)
    notified.push(claimed.inputs[0]?.requestId)
    return () => { if (root === first.root) restrictAgentTools(root, { deny: ['fixture_tool'] }) }
  })
  const stale = beforeClaimedToolResolution(first.mounted, async () => assert.fail('the disposed preparation ran'))
  const other = mount(second)
  for (const { root } of [first, second]) await root.dispatch.serial(SEAMS.events.sessionStart, { source: 'startup' })
  stale()
  const fresh = mount(first)
  for (const [root, id, visible] of [[first.root, 'first', false], [second.root, 'second', true]]) {
    const message = { role: 'user', source: { kind: 'user', rpcId: id }, content: [{ type: 'text', text: id }] }
    root.inbox = { nextStep: [], nextTurn: [message] }
    root.status = 'idle'
    let done
    root.runMaintenance = (/** @type {Function} */ job) => (done = job(AbortSignal.timeout(1000)))
    root.dispatch.emit(SEAMS.events.inputInserted, { message })
    await done
    root.dispatch.emit(SEAMS.events.inputClaimed, { turn: 1, message })
    assert.equal(registeredToolNames(ctx, root).includes('fixture_tool'), visible)
  }
  assert.deepEqual(notified, ['first', 'second'])
  other()
  fresh()
  assert.equal(registry.getAll, original)
})
