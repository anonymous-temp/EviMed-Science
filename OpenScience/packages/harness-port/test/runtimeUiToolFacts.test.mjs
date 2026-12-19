// UX-2 / W4-14, UX-3 / W4-16b, UX-6, UX-8, UX-9, UX-12, UX-20 (2026-12-11): what the frame says about a chosen tool before the
// person starts — what it needs, how long it takes, its first limit, whether it can run now — and how a pick is confirmed.
// Each is a label, never a gate. Seeded generator loops; the ids are in the names.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import { apply, chipClearLabel, pickerFocusIndex, pickerFootnotes, pickNeedsShell, toolDurationText, toolFactLines, toolPageModel, toolRowDescription } from '../src/runtimeUiCommands.mjs';
import { validFrame } from '../src/runtimeUiKit.mjs';
import { shellStylesheet } from '../src/runtimeUiShell.mjs';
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

test('UX-2 property (owner 2026-12-19): the facts under a chosen tool include outputs, materials, minutes range, and first limit — omitting absent fields', () => {
  const next = prng(2);
  for (let index = 0; index < CASES; index += 1) {
    const low = 1 + Math.floor(next() * 90);
    const high = low + Math.floor(next() * 120);
    const hasOutputs = next() < 0.6;
    const entry = {
      materials: next() < 0.5 ? `材料${index}` : '',
      minutes: next() < 0.8 ? [low, high] : null,
      limits: next() < 0.7 ? [`第一条限制${index}`, '第二条限制'] : [],
      outputs: hasOutputs ? [`产出A${index}`, `产出B${index}`, `产出C${index}`, `第四产出${index}`] : [],
      availability: next() < 0.3 ? { label: '暂时不可用', text: `不可用说明${index}` } : null,
    };
    const lines = toolFactLines(/** @type {any} */ (entry));
    assert.equal(lines.some((line) => line === `将得到：产出A${index}、产出B${index}、产出C${index}`), hasOutputs, `case ${index}`);
    assert.ok(!lines.some((line) => line.includes(`第四产出${index}`)), 'at most three outputs');
    assert.equal(lines.some((line) => line === `需要：材料${index}`), Boolean(entry.materials), `case ${index}`);
    assert.equal(lines.includes(`通常需要${low === high ? '约' : ''} ${low === high ? low : `${low}–${high}`} 分钟`), Boolean(entry.minutes), `case ${index}`);
    assert.equal(lines.includes(`第一条限制${index}`), entry.limits.length > 0);
    assert.ok(!lines.some((line) => line.includes('第二条限制')), 'only the first limit');
    assert.equal(lines[0] === `不可用说明${index}`, Boolean(entry.availability), 'the availability sentence leads the block');
    assert.ok(lines.length <= 5);
  }
  assert.deepEqual(toolFactLines(null), []);
  assert.equal(toolDurationText([20, 40]), '通常需要 20–40 分钟');
  assert.equal(toolDurationText([5, 3]), '', 'a range that is not a range is not drawn');
});

test('UX-2 / UX-20 (owner 2026-12-19): picker row leads with 需先上传 only when structured materialsRequired is true, never from free-text materials', () => {
  assert.equal(
    toolRowDescription({ summary: '围绕一个临床问题检索并综合证据。', minutes: [20, 40], materials: '如有研究方案可上传' }),
    '约 20–40 分钟 · 围绕一个临床问题检索并综合证据。',
    'free-text materials without materialsRequired: true must not tag the row as needing upload',
  );
  assert.equal(
    toolRowDescription({ summary: '审查一篇论文。', minutes: [20, 120], materials: '先用回形针附上稿件', materialsRequired: true }),
    '需先上传 · 约 20–120 分钟 · 审查一篇论文。',
    'structured materialsRequired leads before duration and summary so ellipsis never clips it',
  );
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
  { id: 'peer-review', title: '论文审稿', category: '研究设计与数据', brief: 'b', summary: '审查一篇论文。', minutes: [20, 120], materials: '先用回形针附上稿件', materialsRequired: true, limits: ['不判断研究伦理'], outputs: ['审稿意见'], starters: ['审查我上传的论文'],
    availability: { label: '暂时不可用', text: '这项分析所需的计算服务暂时不可用，可以稍后再试，或直接提问。' } },
  { id: 'research-topic-selection', title: '科研选题', category: '研究设计与数据', brief: 'b', summary: '提出选题。', minutes: [10, 30], materials: '', limits: [], outputs: [], starters: ['给我三个选题'], availability: null },
];

/** @param {Record<string, any>} [frameExtra] @param {any[]} [catalogue] @param {{ document?: any, requestAnimationFrame?: any }} [options] */
function frame(frameExtra = {}, catalogue = CATALOGUE, { document = null, requestAnimationFrame = null } = {}) {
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
  if (document) target.document = document;
  if (requestAnimationFrame) target.requestAnimationFrame = requestAnimationFrame;
  target.setTimeout = (/** @type {() => void} */ fn, /** @type {number} */ ms) => { timers.push({ fn, ms }); return timers.length; };
  target.clearTimeout = (/** @type {number} */ id) => { if (timers[id - 1]) timers[id - 1].cleared = true; };
  const kit = kitFor(ctx, target);
  kit.hub.attach((/** @type {string} */ type, /** @type {any} */ fields) => { sent.push([type, fields]); });
  apply(ctx, {}, target, undefined, kit);
  const seat = (/** @type {string} */ name, /** @type {string} */ id) => ctx.slots.registrations.find((/** @type {any} */ entry) => entry.name === name && entry.options.id === id);
  return { ctx, kit, sent, timers, target, commands: /** @type {any} */ (ctx).__commands, hero: ctx.slots.registrations.find((/** @type {any} */ entry) => entry.name === 'conversation.hero.agentPreset'),
    chip: seat('conversation.input.left', 'evimed-tool'), notice: seat('conversation.input.dock', 'evimed-pending-tool'), picker: seat('conversation.input.left', 'evimed-workflows') };
}
const { JSDOM } = createRequire(new URL('../../../apps/web/package.json', import.meta.url))('jsdom');
const dom = (/** @type {string} */ html) => new JSDOM(`<body>${html}</body>`).window.document;

test('UX-2 / W4-14 (owner 2026-12-19): picking 论文审稿 shows outputs, required material, duration and first limit; empty outputs stay omitted', () => {
  const f = frame();
  f.kit.hub.deliver('capability', { capabilityId: 'peer-review', sessionId: 's' });
  const facts = dom(renderStatic(f.hero.component)).querySelector('[data-evimed-tool-facts]');
  assert.ok(facts, 'the block is under the starters');
  assert.deepEqual([...facts.querySelectorAll('p')].map((line) => line.textContent), [
    '这项分析所需的计算服务暂时不可用，可以稍后再试，或直接提问。', '将得到：审稿意见', '需要：先用回形针附上稿件', '通常需要 20–120 分钟', '不判断研究伦理',
  ]);
  // A tool whose card has empty outputs omits the outputs line.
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
  assert.match(notice.body.textContent ?? '', /没有选上「论文审稿」，已保留原来的选择，请重试/);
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
async function mount(/** @type {any} */ Component, window = new JSDOM('<!doctype html><body><div id="root"></div></body>', { pretendToBeVisual: true }).window) {
  const webRequire = createRequire(new URL('../../../apps/web/package.json', import.meta.url));
  const React = webRequire('react');
  const { createRoot } = webRequire('react-dom/client');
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
  assert.match(mounted.document.getElementById(review?.getAttribute('aria-describedby') ?? '')?.textContent ?? '', /需先上传 · 约 20–120 分钟/);
  assert.equal(review?.hasAttribute('disabled'), false, 'a label, never a gate: the row is clickable');
  await mounted.act(() => review.click());
  assert.equal(f.sent.filter(([type]) => type === 'bind-capability').length, 1);
  await mounted.close();
});

const binds = (/** @type {any} */ f) => f.sent.filter((/** @type {any[]} */ [type]) => type === 'bind-capability').map((/** @type {any[]} */ [, fields]) => fields.capabilityId);

test('2026-12-12 property: a pick asks the shell only when it would change something — never twice for what is shown and confirmed or already waiting; always after a failure', () => {
  const next = prng(1212);
  const ids = [null, 'a', 'b'];
  const draw = () => ids[Math.floor(next() * ids.length)];
  for (let index = 0; index < CASES; index += 1) {
    const confirmed = draw();
    const pendingId = next() < 0.5 ? null : draw();
    const pending = pendingId === null && next() < 0.5 ? null : (pendingId ?? '__clear__');
    const failed = next() < 0.3 ? (draw() ?? '__clear__') : null;
    const id = draw();
    const asked = pickNeedsShell({ confirmed, pending, failed }, id);
    if (pending === (id ?? '__clear__')) assert.equal(asked, false, `case ${index}: the same pick already waits`);
    else if (!pending && !failed && confirmed === id) assert.equal(asked, false, `case ${index}: nothing would change`);
    else assert.equal(asked, true, `case ${index}`);
  }
});

test('2026-12-12 property: the open picker\'s keys keep focus on a row — arrows wrap, Home/End go to the ends, Tab stays inside — and leave every other key alone', () => {
  const next = prng(1213);
  for (let index = 0; index < CASES; index += 1) {
    const count = 1 + Math.floor(next() * 12);
    const at = Math.floor(next() * (count + 1)) - 1;
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End', 'Tab']) {
      const shiftKey = next() < 0.5;
      const to = pickerFocusIndex({ key, shiftKey }, at, count);
      assert.ok(to !== null && Number.isInteger(to) && to >= 0 && to < count, `case ${index} ${key}`);
    }
    assert.equal(pickerFocusIndex({ key: 'ArrowDown' }, count - 1, count), 0, 'wraps forward');
    assert.equal(pickerFocusIndex({ key: 'ArrowUp' }, 0, count), count - 1, 'wraps back');
    assert.equal(pickerFocusIndex({ key: 'ArrowDown' }, -1, count), 0, 'from nowhere to the first');
    assert.equal(pickerFocusIndex({ key: 'ArrowUp' }, -1, count), count - 1, 'from nowhere to the last');
    assert.equal(pickerFocusIndex({ key: 'Tab', shiftKey: true }, at < 0 ? 0 : at, count), ((at < 0 ? 0 : at) - 1 + count) % count);
    for (const key of ['Enter', ' ', 'a', 'Escape']) assert.equal(pickerFocusIndex({ key }, at, count), null, key);
  }
  assert.equal(pickerFocusIndex({ key: 'ArrowDown' }, -1, 0), null, 'no rows, no focus');
});

test('2026-12-12: the picker\'s foot says what a pick costs on a conversation that ran, and that a list read in part does not know which tools run now', () => {
  assert.deepEqual(pickerFootnotes({ blank: true, catalogue: 'ok' }), ['也可以直接提问，会自动选用合适的科研工具']);
  assert.match(pickerFootnotes({ blank: false, catalogue: 'ok' }).join('\n'), /选用后会新开一段对话，输入框里的文字会一起带过去/);
  const slow = validFrame({ version: 1, capabilities: [], catalogue: 'ok', availabilityKnown: false });
  assert.match(pickerFootnotes({ blank: true, ...slow }).join(' '), /暂未读到/);
  const partial = pickerFootnotes({ blank: true, catalogue: 'partial' }).join('\n');
  assert.match(partial, /部分工具的可用状态暂未读到，仍可选用/);
  assert.doesNotMatch(pickerFootnotes({ blank: true, catalogue: 'ok' }).join('\n'), /暂未读到/, 'a full list says nothing of unknowns');
});

test('2026-12-12 idempotency: a second click on the same pick is not a second write; a confirmed tool picked again asks nothing; a retry after a failure asks again', () => {
  const f = frame();
  const command = f.commands[0];
  command.ui.onSelect({ id: 'peer-review' });
  command.ui.onSelect({ id: 'peer-review' });
  assert.deepEqual(binds(f), ['peer-review'], 'one write while it waits');
  f.kit.hub.deliver('capability', { capabilityId: 'peer-review', sessionId: 's' });
  command.ui.onSelect({ id: 'peer-review' });
  assert.deepEqual(binds(f), ['peer-review'], 'already bound: nothing to ask');
  // A different pick is asked, and a newer one supersedes it on screen at once.
  command.ui.onSelect({ id: 'research-topic-selection' });
  assert.match(renderStatic(f.chip.component), /科研选题/);
  f.timers.at(-1).fn();
  assert.match(renderStatic(f.chip.component), /论文审稿/, 'the deadline puts the confirmed tool back');
  command.ui.onSelect({ id: 'research-topic-selection' });
  assert.deepEqual(binds(f), ['peer-review', 'research-topic-selection', 'research-topic-selection'], 'a retry after the failure is asked again');
});

test('2026-12-12 optimistic removal: × takes the chip away at once and, if the shell does not answer, puts it back and says so', () => {
  /** @type {Array<() => void>} */
  const frames = [];
  const f = frame({}, CATALOGUE, { requestAnimationFrame: (/** @type {() => void} */ fn) => { frames.push(fn); return frames.length; } });
  f.kit.hub.deliver('capability', { capabilityId: 'peer-review', sessionId: 's' });
  const drawn = dom(renderStatic(f.chip.component));
  assert.ok(drawn.querySelector('[data-evimed-chip-clear]'));
  // The × is a React handler; call the same path the button runs.
  const command = f.commands[0];
  assert.ok(command);
  // Render through jsdom to click the real button.
  return (async () => {
    const window = new JSDOM('<!doctype html><body><div data-composer-card><div data-input-scroll><div contenteditable="true" id="editor"></div></div><div id="root"></div></div></body>', { pretendToBeVisual: true }).window;
    f.target.document = window.document;
    const mounted = await mount(f.chip.component, window);
    await mounted.act(() => /** @type {any} */ (mounted.document.querySelector('[data-evimed-chip-clear]')).click());
    assert.deepEqual(binds(f), [null]);
    assert.equal(mounted.document.querySelector('[data-evimed-tool-chip]'), null, 'gone before the shell answers');
    assert.equal(renderStatic(f.notice.component), '', 'nothing said while it waits');
    frames.splice(0).forEach((fn) => fn());
    assert.equal(mounted.document.activeElement?.id, 'editor', 'focus goes to where the next step is typed');
    await mounted.act(() => f.timers.at(-1).fn());
    assert.match(mounted.document.querySelector('[data-evimed-tool-chip]')?.textContent ?? '', /论文审稿/, 'the confirmed tool is back');
    assert.match(dom(renderStatic(f.notice.component)).body.textContent ?? '', /没有取消科研工具，已保留原来的选择，请重试/);
    await mounted.close();
  })();
});

test('2026-12-12: a send pressed while a pick waits is held and said — the chip shows it is not settled — and the confirmation clears both', async () => {
  const window = new JSDOM(`<!doctype html><body><div data-composer-card><div data-input-scroll><div contenteditable="true"><span id="draft">draft</span></div></div>
    <button class="native_primary" aria-busy="false" aria-label="Send"><svg><path id="send"></path></svg></button><div id="root"></div></div></body>`, { pretendToBeVisual: true }).window;
  const f = frame({}, CATALOGUE, { document: window.document });
  f.commands[0].ui.onSelect({ id: 'peer-review' });
  const chip = dom(renderStatic(f.chip.component)).querySelector('[data-evimed-tool-chip]');
  assert.equal(chip?.getAttribute('aria-busy'), 'true', 'drawn, and visibly waiting');
  assert.equal(renderStatic(f.notice.component), '', 'nothing said before a send is tried');
  const click = new window.MouseEvent('click', { bubbles: true, cancelable: true });
  assert.equal(window.document.getElementById('send')?.dispatchEvent(click), false, 'the send is held');
  assert.match(dom(renderStatic(f.notice.component)).body.textContent ?? '', /正在选用「论文审稿」，确认后即可发送/);
  f.kit.hub.deliver('capability', { capabilityId: 'peer-review', sessionId: 's' });
  assert.equal(renderStatic(f.notice.component), '');
  assert.equal(dom(renderStatic(f.chip.component)).querySelector('[data-evimed-tool-chip]')?.hasAttribute('aria-busy'), false, 'settled');
  window.close();
});

test('2026-12-12 keyboard: opening the picker lands on its first row, arrows and Tab move inside it, Escape returns to the trigger, a pick sends focus to the editor', async () => {
  const window = new JSDOM('<!doctype html><body><div data-composer-card><div data-input-scroll><div contenteditable="true" id="editor"></div></div><div id="root"></div></div></body>', { pretendToBeVisual: true }).window;
  /** @type {Array<() => void>} */
  const frames = [];
  const f = frame({}, CATALOGUE, { document: window.document, requestAnimationFrame: (/** @type {() => void} */ fn) => { frames.push(fn); return frames.length; } });
  const mounted = await mount(f.picker.component, window);
  const trigger = /** @type {any} */ (mounted.document.querySelector('[data-evimed-workflow-trigger]'));
  await mounted.act(() => trigger.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const rows = [...mounted.document.querySelectorAll('[data-evimed-workflow-grid] button')];
  assert.equal(rows.length, 2);
  assert.equal(mounted.document.activeElement, rows[0], 'the first row has focus');
  const key = (/** @type {string} */ name, shiftKey = false) => mounted.act(() => mounted.document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true })));
  await key('ArrowDown');
  assert.equal(mounted.document.activeElement, rows[1]);
  await key('Tab');
  assert.equal(mounted.document.activeElement, rows[0], 'Tab wraps inside the dialog');
  await key('Tab', true);
  assert.equal(mounted.document.activeElement, rows[1]);
  await key('Escape');
  assert.equal(mounted.document.querySelector('[role=dialog]'), null);
  assert.equal(mounted.document.activeElement, trigger, 'back on the trigger');
  await mounted.act(() => trigger.click());
  await mounted.act(() => /** @type {any} */ (mounted.document.activeElement).click());
  assert.deepEqual(binds(f), ['peer-review']);
  frames.splice(0).forEach((fn) => fn());
  assert.equal(mounted.document.activeElement?.id, 'editor', 'the question is typed next');
  await mounted.close();
});

test('2026-12-12 partial list: the picker\'s foot says availability is unknown, and no row is disabled or tagged as if it were known', async () => {
  const f = frame({ catalogue: 'partial' }, CATALOGUE.map((entry) => ({ ...entry, availability: null })));
  const mounted = await mount(f.picker.component);
  await mounted.act(() => /** @type {any} */ (mounted.document.querySelector('[data-evimed-workflow-trigger]')).click());
  const foot = mounted.document.querySelector('[data-evimed-workflow-footer]')?.textContent ?? '';
  assert.match(foot, /部分工具的可用状态暂未读到/);
  assert.match(foot, /新开一段对话/, 'no hero is mounted here, so this conversation counts as one that ran');
  for (const row of mounted.document.querySelectorAll('[data-evimed-workflow-grid] button')) {
    assert.equal(row.hasAttribute('disabled'), false, 'unknown is not unavailable: every row stays a choice');
    assert.doesNotMatch(row.textContent ?? '', /暂时不可用/, 'and none is tagged as if it were known');
  }
  await mounted.close();
});

test('2026-12-12 narrow screens: the picker fits a phone — never wider than the window, one column of groups under 640 px and one tool per row under 420 px', () => {
  const css = shellStylesheet('0.0.0');
  assert.match(css, /\[data-evimed-home-workflows\]\{[^}]*width:min\(680px,calc\(100vw - 24px\)\)/);
  assert.match(css, /@media \(max-width:640px\)\{\[data-evimed-workflow-groups\]\{grid-template-columns:minmax\(0,1fr\)/);
  assert.match(css, /@media \(max-width:420px\)\{\[data-evimed-workflow-grid\]\{grid-template-columns:minmax\(0,1fr\)\}\}/);
  assert.match(css, /\[data-evimed-workflow-grid\] > button\{[^}]*min-height:38px/, 'each row keeps a usable touch height');
});

test('2026-12-19 structured materialsRequired: exactly peer-review, research-grant-development and statistical-analysis require upload first; 文献综述 does not', async () => {
  const { CAPABILITY_DISPLAY, capabilityListed } = await import('@evimed/domain');
  const listed = Object.entries(CAPABILITY_DISPLAY).filter(([id]) => capabilityListed(id));
  const flagged = listed.filter(([, card]) => /** @type {any} */ (card).materialsRequired === true).map(([id]) => id).sort();
  assert.deepEqual(flagged, ['peer-review', 'research-grant-development', 'statistical-analysis']);
  const lit = /** @type {any} */ (CAPABILITY_DISPLAY)['clinical-evidence-synthesis'];
  assert.ok(lit && lit.materialsRequired !== true);
  assert.doesNotMatch(toolRowDescription({ summary: lit.description, minutes: [20, 40], materials: lit.materials, materialsRequired: lit.materialsRequired === true }), /需先上传|需要资料/);
});
