// UX-2 / W4-14, UX-3 / W4-16b, UX-6, UX-8, UX-9, UX-12, UX-20 (2026-12-11): what the frame says about a chosen tool before the
// person starts — what it needs, how long it takes, its first limit, whether it can run now — and how a pick is confirmed.
// Each is a label, never a gate. Seeded generator loops; the ids are in the names.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import { apply, chipClearLabel, toolDurationText, toolFactLines, toolPageModel, toolRowDescription } from '../src/runtimeUiCommands.mjs';
import { validFrame } from '../src/runtimeUiKit.mjs';
import { fakeCtx, fakeTarget, kernelSlots, kitFor, renderStatic } from './helpers/frameFakes.mjs';

/** @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const CASES = 300;

test('UX-2 property: the facts under a chosen tool are exactly the ones its card has — materials, a minutes range, the first limit — and never its outputs', () => {
  const next = prng(2);
  for (let index = 0; index < CASES; index += 1) {
    const low = 1 + Math.floor(next() * 90);
    const high = low + Math.floor(next() * 120);
    const entry = {
      materials: next() < 0.5 ? `材料${index}` : '',
      minutes: next() < 0.8 ? [low, high] : null,
      limits: next() < 0.7 ? [`第一条限制${index}`, '第二条限制'] : [],
      outputs: ['不该出现的产出'],
      availability: next() < 0.3 ? { label: '暂时不可用', text: `不可用说明${index}` } : null,
    };
    const lines = toolFactLines(/** @type {any} */ (entry));
    assert.equal(lines.some((line) => line === `需要：材料${index}`), Boolean(entry.materials), `case ${index}`);
    assert.equal(lines.includes(`通常需要${low === high ? '约' : ''} ${low === high ? low : `${low}–${high}`} 分钟`), Boolean(entry.minutes), `case ${index}`);
    assert.equal(lines.includes(`第一条限制${index}`), entry.limits.length > 0);
    assert.ok(!lines.some((line) => line.includes('第二条限制') || line.includes('不该出现的产出')), 'only the first limit; no outputs');
    assert.equal(lines[0] === `不可用说明${index}`, Boolean(entry.availability), 'the availability sentence leads the block');
    assert.ok(lines.length <= 4);
  }
  assert.deepEqual(toolFactLines(null), []);
  assert.equal(toolDurationText([20, 40]), '通常需要 20–40 分钟');
  assert.equal(toolDurationText([5, 3]), '', 'a range that is not a range is not drawn');
});

test('UX-2 / UX-20: a picker row says its purpose, duration and that it needs material, in one description', () => {
  assert.equal(toolRowDescription({ summary: '围绕一个临床问题检索并综合证据。', minutes: [20, 40], materials: '需要你的资料' }), '围绕一个临床问题检索并综合证据。 · 约 20–40 分钟 · 需要资料');
  assert.equal(toolRowDescription({ summary: '摘要', minutes: null, materials: '' }), '摘要');
});

test('UX-12 property: the × says what it does — removes on a blank conversation, opens a new one after a turn — and always names the tool', () => {
  const next = prng(12);
  for (let index = 0; index < CASES; index += 1) {
    const title = `工具${Math.floor(next() * 1000)}`;
    assert.equal(chipClearLabel(title, true), `不用“${title}”`);
    assert.equal(chipClearLabel(title, false), `不用“${title}”，新开对话`);
  }
});

const CATALOGUE = [
  { id: 'peer-review', title: '论文审稿', category: '研究设计与数据', brief: 'b', summary: '审查一篇论文。', minutes: [20, 120], materials: '先用回形针附上稿件', limits: ['不判断研究伦理'], outputs: ['审稿意见'], starters: ['审查我上传的论文'],
    availability: { label: '暂时不可用', text: '这项分析所需的计算服务暂时不可用，可以稍后再试，或直接提问。' } },
  { id: 'research-topic-selection', title: '科研选题', category: '研究设计与数据', brief: 'b', summary: '提出选题。', minutes: [10, 30], materials: '', limits: [], outputs: [], starters: ['给我三个选题'], availability: null },
];

function frame(frameExtra = {}, catalogue = CATALOGUE) {
  /** @type {any[]} */
  const sent = [];
  /** @type {any[]} */
  const timers = [];
  const ctx = fakeCtx({
    slots: kernelSlots(),
    sessions: { list: { getSnapshot: () => ({ byId: { 's': { id: 's', retainedBy: { mainView: 1 } } } }), subscribe: () => () => {} }, scope: (/** @type {string} */ id) => ({ id }) },
    conversation: { input: { for: () => ({ setDraft: () => {}, state: { getSnapshot: () => ({ draft: '' }) } }) } },
    commandUi: { register(/** @type {any} */ contribution) { ctx.__commands.push(contribution); return () => {}; } },
  });
  /** @type {any} */ (ctx).__commands = [];
  const target = fakeTarget({ frame: { capabilities: catalogue, projectId: 'project-a', ...frameExtra } });
  target.setTimeout = (/** @type {() => void} */ fn, /** @type {number} */ ms) => { timers.push({ fn, ms }); return timers.length; };
  target.clearTimeout = (/** @type {number} */ id) => { if (timers[id - 1]) timers[id - 1].cleared = true; };
  const kit = kitFor(ctx, target);
  kit.hub.attach((/** @type {string} */ type, /** @type {any} */ fields) => { sent.push([type, fields]); });
  apply(ctx, {}, target, undefined, kit);
  const seat = (/** @type {string} */ name, /** @type {string} */ id) => ctx.slots.registrations.find((/** @type {any} */ entry) => entry.name === name && entry.options.id === id);
  return { ctx, kit, sent, timers, commands: /** @type {any} */ (ctx).__commands, hero: ctx.slots.registrations.find((/** @type {any} */ entry) => entry.name === 'conversation.hero.agentPreset'),
    chip: seat('conversation.input.left', 'evimed-tool'), notice: seat('conversation.input.dock', 'evimed-pending-tool'), picker: seat('conversation.input.left', 'evimed-workflows') };
}
const { JSDOM } = createRequire(new URL('../../../apps/web/package.json', import.meta.url))('jsdom');
const dom = (/** @type {string} */ html) => new JSDOM(`<body>${html}</body>`).window.document;

test('UX-2 / W4-14 original case: a person picks 论文审稿 and the hero says it needs a manuscript, how long it takes and its first limit — not its outputs', () => {
  const f = frame();
  f.kit.hub.deliver('capability', { capabilityId: 'peer-review', sessionId: 's' });
  const facts = dom(renderStatic(f.hero.component)).querySelector('[data-evimed-tool-facts]');
  assert.ok(facts, 'the block is under the starters');
  assert.deepEqual([...facts.querySelectorAll('p')].map((line) => line.textContent), [
    '这项分析所需的计算服务暂时不可用，可以稍后再试，或直接提问。', '需要：先用回形针附上稿件', '通常需要 20–120 分钟', '不判断研究伦理',
  ]);
  assert.doesNotMatch(facts.textContent ?? '', /审稿意见/);
  // A tool whose card has no facts has no block.
  f.kit.hub.deliver('capability', { capabilityId: 'research-topic-selection', sessionId: 's' });
  assert.deepEqual([...dom(renderStatic(f.hero.component)).querySelectorAll('[data-evimed-tool-facts] p')].map((line) => line.textContent), ['通常需要 10–30 分钟']);
});

test('UX-3: validFrame carries each card\'s availability and the list\'s trust; unknown is nothing, never "available"', () => {
  const checked = validFrame({ version: 1, frameId: 'a'.repeat(32), prefix: `/__evimed/f/${'a'.repeat(32)}/`, catalogue: 'partial', capabilities: [
    { id: 'a', title: 'A', category: 'c', brief: 'b', availability: { label: '暂时不可用文字过长很长很长', text: 'x'.repeat(300) } },
    { id: 'b', title: 'B', category: 'c', brief: 'b', availability: null },
    { id: 'c', title: 'C', category: 'c', brief: 'b' },
  ] });
  assert.equal(checked.catalogue, 'partial');
  assert.deepEqual(checked.capabilities.map((/** @type {any} */ entry) => entry.availability && [entry.availability.label.length, entry.availability.text.length]), [[12, 120], null, null]);
  assert.equal(validFrame({ version: 1, capabilities: [], catalogue: 'weird' }).catalogue, 'ok');
  assert.equal(toolPageModel(checked.capabilities, 'b')?.availability, null);
});

test('UX-6: a pick draws the chip at once; the send stays held but only for the deadline, then the pick is undone with a message and a retry', () => {
  const f = frame();
  const command = f.commands[0];
  command.ui.onSelect({ id: 'peer-review' });
  assert.match(renderStatic(f.chip.component), /论文审稿/, 'the chip is there before the shell has answered');
  assert.equal(renderStatic(f.notice.component), '', 'a pick in flight says nothing');
  assert.equal(f.timers.at(-1).ms, 10_000, 'the hold is bounded');
  // No answer: the deadline runs out.
  f.timers.at(-1).fn();
  assert.equal(renderStatic(f.chip.component), '', 'the last confirmed tool (none) is back');
  const notice = dom(renderStatic(f.notice.component));
  assert.match(notice.body.textContent ?? '', /没有选上「论文审稿」，请重试/);
  // Retry binds again, and a confirmation clears the message.
  notice.querySelector('[data-evimed-pending-retry]');
  const before = f.sent.filter(([type]) => type === 'bind-capability').length;
  command.ui.onSelect({ id: 'peer-review' });
  assert.equal(f.sent.filter(([type]) => type === 'bind-capability').length, before + 1);
  assert.equal(renderStatic(f.notice.component), '');
  f.kit.hub.deliver('capability', { capabilityId: 'peer-review', sessionId: 's' });
  assert.match(renderStatic(f.chip.component), /论文审稿/);
  assert.equal(renderStatic(f.notice.component), '');
  assert.equal(f.timers.at(-1).cleared, true, 'the confirmation ends the deadline');
});

test('UX-8: when the shell could not read which tool the conversation runs, the picker is not drawn — a chip that asks again is', () => {
  const f = frame();
  f.kit.hub.deliver('capability', { capabilityId: null, sessionId: 's', unknown: true });
  const drawn = dom(renderStatic(f.picker.component));
  assert.equal(drawn.querySelector('[data-evimed-workflow-trigger]'), null);
  assert.match(drawn.querySelector('[data-evimed-tool-unknown]')?.textContent ?? '', /科研工具未读到 · 重试/);
});

/** Mounts a component in a jsdom document with the shell's own React and returns the container after `act`. */
async function mount(/** @type {any} */ Component) {
  const webRequire = createRequire(new URL('../../../apps/web/package.json', import.meta.url));
  const React = webRequire('react');
  const { createRoot } = webRequire('react-dom/client');
  const window = new JSDOM('<!doctype html><body><div id="root"></div></body>', { pretendToBeVisual: true }).window;
  const previous = { window: /** @type {any} */ (globalThis).window, document: /** @type {any} */ (globalThis).document, act: /** @type {any} */ (globalThis).IS_REACT_ACT_ENVIRONMENT };
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(window.document.getElementById('root'));
  await React.act(async () => { root.render(React.createElement(Component)); });
  return {
    document: window.document,
    act: (/** @type {() => void} */ fn) => React.act(async () => { fn(); }),
    close: async () => { await React.act(async () => { root.unmount(); }); Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act }); window.close(); },
  };
}

test('UX-9 / UX-20 / UX-3: the open picker says why a list is empty, describes each row to a screen reader, and tags a tool that cannot run now — the row stays clickable', async () => {
  const empty = frame({ catalogue: 'unavailable' }, []);
  const unreadable = await mount(empty.picker.component);
  await unreadable.act(() => unreadable.document.querySelector('[data-evimed-workflow-trigger]').click());
  assert.match(unreadable.document.body.textContent ?? '', /科研工具列表暂时读不到。可以直接输入问题，稍后再试。/);
  assert.equal(unreadable.document.querySelector('[role=dialog]')?.getAttribute('aria-label'), '选择科研工具');
  await unreadable.close();

  const f = frame();
  const mounted = await mount(f.picker.component);
  await mounted.act(() => mounted.document.querySelector('[data-evimed-workflow-trigger]').click());
  const rows = [...mounted.document.querySelectorAll('[data-evimed-workflow-grid] button')];
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const description = mounted.document.getElementById(row.getAttribute('aria-describedby') ?? '');
    assert.ok(description, 'each row points at its description');
    assert.equal(description.getAttribute('aria-hidden'), null, 'which is not hidden from a screen reader');
  }
  const review = rows.find((row) => row.textContent?.includes('论文审稿'));
  assert.match(review?.textContent ?? '', /暂时不可用/, 'the tag is on the tool');
  assert.match(mounted.document.getElementById(review?.getAttribute('aria-describedby') ?? '')?.textContent ?? '', /约 20–120 分钟 · 需要资料/);
  assert.equal(review?.hasAttribute('disabled'), false, 'a label, never a gate: the row is clickable');
  await mounted.act(() => review.click());
  assert.equal(f.sent.filter(([type]) => type === 'bind-capability').length, 1);
  await mounted.close();
});
