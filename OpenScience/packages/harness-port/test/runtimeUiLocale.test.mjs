// The product's language pack: a private-use language over the kernel's `zh`,
// selected on every boot, that rephrases a handful of strings and names one
// object one way — and leaves the document saying `zh-CN`.
import assert from 'node:assert/strict';
import test from 'node:test';

import { EVIMED_DICTIONARIES, EVIMED_DOCUMENT_LANG, EVIMED_LOCALE, apply, evimedDictionaries, inject } from '../src/runtimeUiLocale.mjs';
import { fakeCtx, fakeTarget, kitFor } from './helpers/frameFakes.mjs';

/**
 * A locale runtime shaped like the pinned one: `subscribe` listeners run in
 * subscription order on every publish, and the kernel's own document sync
 * subscribes first (it is in the locale plugin's apply) and writes the active
 * id — mapping only the exact `zh` to `zh-CN`.
 * @param {any} document
 */
function localeRuntime(document) {
  /** @type {any[]} */ const languages = [];
  /** @type {any[]} */ const dictionaries = [];
  /** @type {string[]} */ const selected = [];
  /** @type {Array<() => void>} */ const listeners = [];
  let active = 'zh';
  const publish = () => { for (const listener of [...listeners]) listener(); };
  const runtime = {
    languages, dictionaries, selected,
    addLanguage: (/** @type {any} */ input) => {
      languages.push(input);
      if (input.id === EVIMED_LOCALE) active = input.id;
      publish();
      return () => {};
    },
    register: (/** @type {string} */ ns, /** @type {string} */ id, /** @type {any} */ dict) => { dictionaries.push({ ns, id, dict }); publish(); return () => {}; },
    setLocale: (/** @type {string} */ id) => { selected.push(id); active = id; publish(); },
    getSnapshot: () => ({ active }),
    subscribe: (/** @type {() => void} */ listener) => { listeners.push(listener); return () => {}; },
  };
  // The kernel's `syncDocumentLanguage`, subscribed before any plugin of ours.
  runtime.subscribe(() => { document.documentElement.lang = active === 'zh' ? 'zh-CN' : active; });
  return runtime;
}

function fixture() {
  const target = fakeTarget();
  const locale = localeRuntime(target.document);
  const ctx = fakeCtx({ locale });
  const kit = kitFor(ctx, target, { react: false });
  return { ctx, target, locale, kit };
}

test('the language body requires only the locale runtime', () => {
  assert.deepEqual(inject, ['locale']);
});

test('ordinary project homes share a placeholder and scoped homes retain their own', () => {
  for (const [projectId, scoped, expected] of [
    ['default', false, '询问 EviMed'],
    ['project-a', false, '询问 EviMed'],
    ['project-a', true, '描述你的问题或任务…'],
  ]) {
    const target = fakeTarget({ frame: { projectId, ...(scoped ? { access: { role: 'viewer' } } : {}) } });
    const locale = localeRuntime(target.document);
    const ctx = fakeCtx({ locale });
    apply(ctx, {}, target, undefined, kitFor(ctx, target, { react: false }));
    assert.equal(locale.dictionaries.find((entry) => entry.ns === 'conversation').dict['placeholder.hero'], expected);
  }
});

test('the product language is a private-use pack over zh, registered and selected', () => {
  const f = fixture();
  apply(f.ctx, {}, f.target, undefined, f.kit);
  assert.deepEqual(f.locale.languages, [{ id: EVIMED_LOCALE, label: '中文', fallback: 'zh' }]);
  assert.equal(EVIMED_LOCALE, 'zh-x-evimed');
  assert.equal(f.locale.getSnapshot().active, EVIMED_LOCALE);
  assert.deepEqual(f.locale.selected, [], 'registering the pack must not persist a Host preference');
  assert.deepEqual(f.locale.dictionaries.map((entry) => entry.ns), Object.keys(EVIMED_DICTIONARIES));
  for (const entry of f.locale.dictionaries) {
    assert.equal(entry.id, EVIMED_LOCALE, 'the three-argument register form, never the typed one that demands complete zh and en');
    assert.deepEqual(entry.dict, /** @type {Record<string, any>} */ (evimedDictionaries(true))[entry.ns], `${entry.ns}: the body registers a dictionary the export does not describe`);
  }
  assert.deepEqual(evimedDictionaries(), JSON.parse(JSON.stringify(EVIMED_DICTIONARIES)));
});

test('the product face is Chinese: EviMed and the names printed on keys are the only Latin words a string of the pack may carry', () => {
  for (const [ns, dict] of Object.entries(EVIMED_DICTIONARIES)) {
    for (const [key, value] of Object.entries(dict)) {
      // Interpolation names (`{count}`) are the kernel's syntax, not copy.
      const copy = value.replaceAll('EviMed', '').replace(/\b(?:Ctrl|Enter)\b/g, '').replace(/\{\w+\}/g, '');
      assert.doesNotMatch(copy, /[A-Za-z]{2,}/, `${ns}/${key} carries a Latin word: ${value}`);
    }
  }
});

test('a delegated child is called a sub-task, everywhere the kernel names it', () => {
  // Three words for one object across four namespaces (A T5 §3b): the
  // transcript's 「{count} 个 subagent」, the catalogue's 「子代理」 and the
  // `/` menu's 「子智能体」.
  assert.equal(EVIMED_DICTIONARIES.chat['message.turnProcess.subagents.one'], '{count} 个子任务');
  assert.equal(EVIMED_DICTIONARIES.chat['message.turnProcess.subagents.other'], '{count} 个子任务');
  assert.equal(EVIMED_DICTIONARIES.subagent['count.total.one'], '{count} 个子任务');
  assert.equal(EVIMED_DICTIONARIES.subagent['count.running.other'], '{count} 个子任务，正在运行');
  assert.equal(EVIMED_DICTIONARIES.subagent['tree.aria'], '子任务会话');
  assert.equal(EVIMED_DICTIONARIES.subagent['switcher.aria'], '切换子任务：{title}');
  assert.equal(EVIMED_DICTIONARIES.workspace['status.subagentsRunning.other'], '{n} 个子任务运行中');
  assert.equal(EVIMED_DICTIONARIES['slash.menu'].subagent, '子任务');
  for (const dict of Object.values(EVIMED_DICTIONARIES)) {
    for (const value of Object.values(dict)) assert.doesNotMatch(value, /子代理|子智能体|subagent/i);
  }
});

test('the strings written for a coding agent on a laptop are rephrased for a hosted research bench, and short', () => {
  assert.equal(/** @type {any} */ (EVIMED_DICTIONARIES).common, undefined, "the kernel's local-build label is drawn only by the left column this deployment removes");
  assert.equal(EVIMED_DICTIONARIES.conversation['tool.title.code'], '运行代码');
  // What to type, and nothing about the machinery.
  assert.equal(EVIMED_DICTIONARIES.conversation['placeholder.hero'], '描述你的问题或任务…');
  assert.equal(evimedDictionaries(true).conversation['placeholder.hero'], '询问 EviMed');
  assert.equal(EVIMED_DICTIONARIES.conversation['placeholder.default'], '继续提问…');
  assert.equal(EVIMED_DICTIONARIES.conversation['placeholder.workspace'], '正在连接');
  assert.equal(EVIMED_DICTIONARIES.chat['message.maxTokens.hint'], '发送“继续”接着写');
  assert.doesNotMatch(EVIMED_DICTIONARIES.chat['message.maxTokens'], /token/i);
  assert.equal(EVIMED_DICTIONARIES.chat['message.failure.auth'], '服务暂时不可用，请稍后重试', 'a hosted runtime holds no key the reader could fix');
  assert.equal(EVIMED_DICTIONARIES.chat['chat.deepDiving'], 'EviMed 正在思考');
  assert.equal(EVIMED_DICTIONARIES.conversation['hero.preview'], '');
  // A retry says that it is retrying — no attempt count, no countdown.
  assert.equal(EVIMED_DICTIONARIES.chat['message.retry.status'], '{label}');
  assert.equal(EVIMED_DICTIONARIES.chat['message.retry.active'], '正在重试');
  assert.equal(EVIMED_DICTIONARIES.chat['message.retry.scheduled'], '正在重试');
  // The kernel's record format is not the reader's business.
  // `diagnostic.unsupported` was a key of the kernel before 0.1.7 and is gone from the pinned client.
  assert.equal(EVIMED_DICTIONARIES.subagent['diagnostic.unsupported'], undefined);
});

test('status copy is 正在 + a verb with no ellipsis and never 思考中 (design reference §7.3, E-13)', () => {
  // The five strings that carried one, now said as the shell says its own.
  assert.equal(EVIMED_DICTIONARIES.subagent['loading.label'], '正在加载子任务');
  // `loading.aria` was a key of the kernel before 0.1.7; the pinned kernel draws the loading row from `loading.label` alone.
  assert.equal(EVIMED_DICTIONARIES.subagent['loading.aria'], undefined);
  for (const dict of Object.values(EVIMED_DICTIONARIES)) {
    for (const [key, value] of Object.entries(dict)) {
      assert.doesNotMatch(value, /加载中|处理中|思考中/, `${key} says a state with 中`);
      // A status ends in its verb; a placeholder (「继续提问…」) is not a status.
      assert.doesNotMatch(value, /(?:正在[^…\n]{0,16}|[\u3400-\u9fff]中)(?:…|\.\.\.)/u, `${key} is a status with an ellipsis`);
    }
  }
});

test('what Enter does while a run works is the send button\'s tooltip', () => {
  // `input.send.queue` is the primary button's label and tooltip while a
  // typed message waits on a running agent; Ctrl/⌘+Enter steers instead.
  assert.equal(EVIMED_DICTIONARIES.conversation['input.send.queue'], '排队发送 · Ctrl/⌘+Enter 插话');
});

test('the document says zh-CN while the pack is active, after every publish of the locale runtime', () => {
  const f = fixture();
  apply(f.ctx, {}, f.target, undefined, f.kit);
  // The kernel wrote `zh-x-evimed` on selection; the pack, subscribed after
  // it, put `zh-CN` back.
  assert.equal(f.target.document.documentElement.lang, EVIMED_DOCUMENT_LANG);
  // A later publish (a dictionary registered by another plugin) re-runs the
  // kernel's sync first and ours after it.
  f.locale.register('other', EVIMED_LOCALE, {});
  assert.equal(f.target.document.documentElement.lang, 'zh-CN');
  // Switching to another language is left to the kernel's own mapping.
  f.locale.setLocale('en');
  assert.equal(f.target.document.documentElement.lang, 'en');
});

test('a language-pack failure falls back to the kernel zh rather than to the browser', () => {
  const f = fixture();
  f.locale.addLanguage = () => { throw new Error('duplicate id'); };
  apply(f.ctx, {}, f.target, undefined, f.kit);
  assert.equal(f.locale.getSnapshot().active, 'zh');
  assert.deepEqual(f.locale.selected, []);
});

test('a locale runtime without the documented surface is left alone', () => {
  const target = fakeTarget();
  const ctx = fakeCtx({ locale: {} });
  assert.doesNotThrow(() => apply(ctx, {}, target, undefined, kitFor(ctx, target, { react: false })));
});

test('a page the control plane did not serve keeps the kernel language', () => {
  const target = fakeTarget({ framed: false });
  const locale = localeRuntime(target.document);
  const ctx = fakeCtx({ locale });
  apply(ctx, {}, target, undefined, kitFor(ctx, target, { react: false }));
  assert.deepEqual(locale.selected, []);
  assert.deepEqual(locale.languages, []);
});

test('the native picker separates content additions from advanced diagnostics', () => {
  assert.deepEqual(EVIMED_DICTIONARIES.command, { 'section.add': '添加内容', 'section.commands': '高级命令与诊断' });
});
