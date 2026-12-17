import assert from 'node:assert/strict';
import test from 'node:test';
import { startSubagent } from '../index.mjs';

test('native activation carries explicit model options instead of silently inheriting the parent model', async () => {
  /** @type {any} */
  let captured;
  const parent = { id: 'parent', options: { provider: 'deepseek', model: 'deepseek-v4-pro' } };
  const options = { provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high', maxTokens: 8000 };
  const ctx = { subagents: { async startActivation(/** @type {any} */ input) {
    captured = input;
    return { childId: input.childId, messageId: 'm1', result: Promise.resolve({ stopReason: 'completed', structured: {} }), async dispose() {} };
  } } };
  const run = await startSubagent(ctx, { capability: 'patient-matching', label: 'Matching', prompt: 'Read the supplied case.', tools: [], persona: '', outputSchema: { type: 'object', properties: {} }, maxDepth: 1, agentOptions: options }, parent, new globalThis.AbortController().signal);
  assert.deepEqual(captured.agentOptions, options);
  assert.equal(captured.parent, parent);
  assert.equal(captured.request, undefined);
  assert.equal(captured.delivery, "caller");
  assert.equal(captured.maxDepth, 1);
  assert.notEqual(captured.agentOptions, options);
  await run.result;
  await run.dispose();
});

test('scoped activation pairs hold exact live agents, including resumed and nested children', async () => {
  const { onSubagentActivations, SEAMS } = await import('../index.mjs');
  const listeners = new Map();
  const agents = new Map();
  const roots = new Map();
  /** @type {any[]} */
  const stops = [];
  /** @type {string[]} */
  const ends = [];
  /** @type {{root:string,id:string,interrupt:()=>void}[]} */
  const starts = [];
  const ctx = {
    get: () => agents,
    on: (/** @type {string} */ name, /** @type {Function} */ fn) => {
      listeners.set(name, fn);
      return () => listeners.delete(name);
    },
    subagents: {
      rootOf: (/** @type {any} */ agent) => roots.get(agent),
      interrupt: (/** @type {string} */ id, /** @type {any} */ authority) => stops.push([id, authority]),
    },
  };
  const close = onSubagentActivations(ctx, (root, id, interrupt) => starts.push({ root, id, interrupt }), id => ends.push(id));
  const start = listeners.get(SEAMS.events.subagentStarted);
  const end = listeners.get(SEAMS.events.subagentSettled);
  for (const id of ['a', 'b']) {
    const root = { id, session: { id } };
    agents.set(id, root);
    for (const provider of ['spawn', 'fork']) {
      const child = { id: id + provider, name: 'agent-1' };
      const info = { id: child.id, runId: 'first', provider, local: true, parentSessionId: provider === 'spawn' ? id : id + 'spawn' };
      agents.set(child.id, child);
      roots.set(child, root);
      const prior = starts.length;
      for (const local of [false, 'false', 1, undefined]) start({ ...info, local });
      assert.equal(starts.length, prior);
      start(info);
      start(info);
      const first = starts[starts.length - 1];
      assert.equal(first.root, id);
      const priorEnds = ends.length;
      for (const local of [false, 'true', 1, undefined]) end({ ...info, local });
      assert.equal(ends.length, priorEnds);
      end(info);
      end(info);
      const resumed = { ...info, runId: 'second' };
      start(resumed);
      end(info);
      first.interrupt();
      const current = starts[starts.length - 1];
      agents.set(child.id, { ...child });
      current.interrupt();
      agents.set(child.id, child);
      roots.set(child, {});
      current.interrupt();
      roots.set(child, root);
      current.interrupt();
      end(resumed);
      current.interrupt();
    }
  }
  assert.equal(starts.length, 8);
  assert.equal(ends.length, 8);
  assert.deepEqual(stops, ['aspawn', 'afork', 'bspawn', 'bfork'].map(id => [id, { kind: 'user' }]));
  close();
  assert.equal(listeners.size, 0);
});

test('caller delivery is never a second native child and abort disposes only an accepted receipt', async () => {
  const { onSubagentActivations, SEAMS, reservedChildComposition } = await import('../index.mjs');
  for (const phase of ['before', 'during', 'after']) {
    const abort = new globalThis.AbortController();
    const listeners = new Map();
    let disposed = 0, id = '', native = 0;
    const parent = { id: 'root' };
    const ctx = {
      on: (/** @type {string} */ name, /** @type {Function} */ fn) => listeners.set(name, fn),
      subagents: { async startActivation(/** @type {any} */ spec) {
        id = spec.childId;
        assert.equal(spec.parent, parent);
        assert.ok(reservedChildComposition(id));
        spec.signal.throwIfAborted();
        listeners.get(SEAMS.events.subagentStarted)({ id, runId: 'epoch', local: true, parentSessionId: 'root', provider: 'spawn' });
        if (phase === 'during') abort.abort();
        return { childId: id, messageId: 'm', result: new Promise(() => {}), dispose() { disposed++; } };
      } },
    };
    onSubagentActivations(ctx, () => { native++; }, () => {});
    if (phase === 'before') abort.abort();
    const pending = startSubagent(ctx, { capability: 'test', label: 'task', prompt: 'task', persona: '', tools: [], outputSchema: { type: 'object' } }, parent, abort.signal);
    if (phase === 'before') await assert.rejects(pending, { name: 'AbortError' });
    else {
      const run = await pending;
      if (phase === 'after') abort.abort();
      await Promise.resolve();
      assert.equal(disposed, 1);
      await run.dispose();
    }
    assert.equal(reservedChildComposition(id), undefined);
    assert.equal(native, 0);
    assert.equal(disposed, phase === 'before' ? 0 : 1);
  }
});
