import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, agentEvents } from '@deepseek-ai/dsh-agent'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { createUserMessage, LlmAdapter, LlmRuntime, ToolCallId } from '@deepseek-ai/dsh-llm'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import { SessionId, SessionStore } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { beforeClaimedToolResolution, restrictAgentTools, SEAMS } from '../index.mjs'

const modelSelection = { provider: 'fixture', model: 'fixture-model' }

test('the pinned loop claims real inbox input and both presents and executes a first-request grant', { timeout: 5000 }, async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new SessionStore(ctx)
  new SessionProjectionRegistry(ctx)
  await ctx.plugin(AgentRegistry).await()
  new SystemPrompt(ctx, {})
  const registry = new ToolsService(ctx)
  registry.setExecutor(new NativeToolExecutor(ctx))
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
  await ctx.plugin(AgentLoop, { agents: [], maxParallelToolCalls: 1 }).await()
  const loop = /** @type {AgentLoop} */ (ctx.get('agentLoop'))
  const preset = {}
  const mounted = createScope(ctx, preset).ctx
  const agent = await loop.create(SessionId('round'), modelSelection)
  bindScopeParent(agent, preset)
  const release = restrictAgentTools(agent, { deny: ['research_tool'] })
  t.after(beforeClaimedToolResolution(mounted, async (subject, claim) => {
    assert.equal(subject, agent)
    if (claim.inputs.length) {
      assert.deepEqual(claim.inputs, [{ requestId: 'round-1', text: 'Start the round' }])
      release()
    }
  }))

  agent.followup(createUserMessage({
    source: { kind: 'user', rpcId: 'round-1' },
    content: [{ type: 'text', text: 'Start the round' }],
  }))
  await agent.whenIdle()
  assert.deepEqual(errors, [])
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0].tools?.map(tool => tool.name), ['research_tool'])
  assert.equal(executed, 1)
  assert.deepEqual(requests[1].tools, requests[0].tools)
  assert.ok(JSON.stringify(requests[1].messages).includes('Research result'))
})

test('a remounted preparation recognizes its live root while a second preset stays mounted', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new SystemPrompt(ctx, {})
  const registry = new ToolsService(ctx)
  registry.setExecutor(new NativeToolExecutor(ctx))
  registry.register({
    name: 'fixture_tool',
    description: 'Fixture tool',
    parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [] },
    async execute() { return {} },
  })
  const original = registry.resolve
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
    if (root === first.root) restrictAgentTools(root, { deny: ['fixture_tool'] })
  })
  const stale = beforeClaimedToolResolution(first.mounted, async () => assert.fail('the disposed preparation ran'))
  const other = mount(second)
  for (const { root } of [first, second]) await root.dispatch.serial(SEAMS.events.sessionStart, { source: 'startup' })
  stale()
  const fresh = mount(first)
  for (const [root, id, visible] of [[first.root, 'first', false], [second.root, 'second', true]]) {
    root.dispatch.emit(SEAMS.events.inputClaimed, {
      turn: 1, message: { role: 'user', source: { kind: 'user', rpcId: id }, content: [{ type: 'text', text: id }] },
    })
    const resolved = await registry.resolve({ agent: root, modelSelection, signal: AbortSignal.timeout(1000) })
    assert.equal(resolved.view(root).has('fixture_tool'), visible)
    resolved.dispose()
  }
  assert.deepEqual(notified, ['first', 'second'])
  other()
  fresh()
  assert.equal(registry.resolve, original)
})

test('nested same-agent resolution reports the unsupported call and keeps the outer claim', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new SystemPrompt(ctx, {})
  const registry = new ToolsService(ctx)
  registry.setExecutor(new NativeToolExecutor(ctx))
  /** @type {any} */
  const root = { session: { id: 'nested' } }
  root.ctx = createScope(ctx, root).ctx
  root.dispatch = agentEvents(ctx, root)
  const logged = t.mock.method(console, 'error', () => {})
  let preparations = 0
  const signal = AbortSignal.timeout(1000)
  t.after(beforeClaimedToolResolution(ctx, async (_agent, claim) => {
    preparations++
    assert.deepEqual(claim.inputs, [{ requestId: 'outer', text: 'Outer' }])
    const nested = await registry.resolve({ agent: root, modelSelection, signal })
    nested.dispose()
  }))
  root.dispatch.emit(SEAMS.events.inputClaimed, {
    turn: 1, message: { role: 'user', source: { kind: 'user', rpcId: 'outer' }, content: [{ type: 'text', text: 'Outer' }] },
  })
  const resolved = await registry.resolve({ agent: root, modelSelection, signal })
  resolved.dispose()
  assert.equal(preparations, 1)
  assert.match(logged.mock.calls[0].arguments[0], /nested tools.resolve for the same agent/)
})
