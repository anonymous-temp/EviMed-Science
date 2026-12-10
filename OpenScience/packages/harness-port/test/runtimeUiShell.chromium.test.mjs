/**
 * The shell stylesheet over what the bundles beside the kernel draw, in a real browser (R19.2). Opt-in, like the managed-browser
 * fixture: it needs a Chromium of its own, named by `EVIMED_FRAME_CSS_CHROME`. The pages are the recorded markup and sheets of
 * fixtures/pluginSurfaces.json, no network. Each case carries its control, the page without the shell's rules, so a pass says the
 * rules did it and not that the fixture could not fail.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { kernelThemeTokens } from '@evimed/design-tokens/kernel';

import { GEOMETRY_KERNEL_PIN, shellStylesheet, surfaceThemeBootstrapSource } from '../src/runtimeUiShell.mjs';

const executablePath = process.env.EVIMED_FRAME_CSS_CHROME ?? '';
const enabled = Boolean(executablePath);
const surfaces = JSON.parse(readFileSync(new URL('./fixtures/pluginSurfaces.json', import.meta.url), 'utf8'));
const SKIP = !enabled && 'EVIMED_FRAME_CSS_CHROME names no Chromium';

/** @param {(page: any) => Promise<void>} body */
async function inBrowser(body) {
  const require = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
  const moduleId = 'playwright' + '-core';
  const { chromium } = require(moduleId);
  const browser = await chromium.launch({ headless: true, executablePath, env: { PATH: process.env.PATH }, args: ['--no-sandbox', '--disable-background-networking', '--no-first-run'] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.route('**/*', (/** @type {any} */ route) => route.abort());
    await body(await context.newPage());
    await context.close();
  } finally { await browser.close(); }
}

/** @param {any} page @param {number} width @param {string} head @param {string} markup */
async function lay(page, width, head, markup) {
  await page.setViewportSize({ width, height: 844 });
  await page.setContent(`<!doctype html><html><head><style>*{box-sizing:border-box}:root{--dsw-alias-border-l1:#ebebeb}body{margin:0;font:14px/20px sans-serif}</style>${head}</head><body>${markup}</body></html>`);
}

// The page-side measurements are source text for the page, not code of this package: they use the browser's own globals.
const MEASURE_MERMAID = `(() => {
  // A row is a centre line: the badge is 20 px high and the buttons 28, so their tops differ on one row.
  const box = (e) => { const b = e.getBoundingClientRect(); return { h: Math.round(b.height), top: Math.round(b.top + b.height / 2) }; };
  const bar = document.querySelector('.dsh-mmd-bar');
  const labels = [...document.querySelectorAll('.dsh-mmd-bar .dsh-mmd-badge, .dsh-mmd-bar .dsh-mmd-btn')].map(box);
  const viewer = [...document.querySelectorAll('.dsh-mmd-viewer-bar > *')].map(box);
  return { labels, rows: new Set(labels.map((l) => l.top)).size, tallest: Math.max(...labels.map((l) => l.h)), overflow: bar.scrollWidth > bar.clientWidth, viewerTallest: Math.max(...viewer.map((l) => l.h)), padding: getComputedStyle(document.querySelector('.dsh-mmd-bar .dsh-mmd-btn')).paddingLeft };
})()`;
const MEASURE_GOALBAR = `(() => {
  const panel = document.querySelector('section[aria-busy]');
  const dock = panel.parentElement;
  const card = document.querySelector('.card');
  const style = getComputedStyle(panel);
  return { edge: style.borderBottomWidth, radius: style.borderBottomLeftRadius, margin: getComputedStyle(dock).marginBottom, gap: Math.round((card.getBoundingClientRect().top - panel.getBoundingClientRect().bottom) * 10) / 10 };
})()`;
const MEASURE_MENU = `(() => {
  const row = (id) => {
    const option = document.getElementById(id);
    const name = option.querySelector('[class$="_itemName"]');
    const description = option.querySelector('[class$="_itemDescription"]');
    return { description: getComputedStyle(description).display, nameWidth: Math.round(name.getBoundingClientRect().width), nameTruncated: name.scrollWidth > name.clientWidth };
  };
  return { skill: row('dsh-slash-option-skill-0'), command: row('dsh-slash-option-command-1') };
})()`;

const withShell = () => `<style>${shellStylesheet(GEOMETRY_KERNEL_PIN, false, kernelThemeTokens())}</style>`;

test('blank home composer, toolbar workflow popover, thinking intensity and bound workflow home retain unified glass in light and dark', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const markup = `<main data-phase="hero"><div data-conversation-content><div data-conversation-scroll>
      <div class="native_composerStack">
        <div data-composer-card>
          <div data-input-scroll><textarea aria-label="Draft"></textarea></div>
          <div class="input_row"><div class="input_tools">
            <button class="input_add">+</button>
            <div data-slot="conversation.input.left">
              <span data-evimed-workflow-picker>
                <button data-evimed-workflow-trigger>科研工作流</button>
                <div data-evimed-home-workflows data-placement="below" role="dialog" aria-label="可选科研工作流">
                  <div data-evimed-workflow-groups>
                    <section data-evimed-workflow-group="clinical">
                      <div data-evimed-workflow-group-label><span data-evimed-workflow-dot="clinical"></span><span>临床证据</span></div>
                      <div data-evimed-workflow-grid>
                        <button><span data-evimed-workflow-title>文献综述</span><span data-evimed-workflow-desc>检索并综合研究文献</span></button>
                        <button><span data-evimed-workflow-title>Meta 分析</span><span data-evimed-workflow-desc>合并适用数据并生成图表</span></button>
                      </div>
                    </section>
                  </div>
                  <div data-evimed-workflow-footer>直接输入问题也会自动匹配对应工作流</div>
                </div>
              </span>
            </div>
          </div><div class="input_trailing">
            <div data-slot="conversation.input.model"><div><button type="button" aria-haspopup="menu"><svg style="display:var(--dsh-composer-model-icon-display,none)" width="16" height="16"></svg><span style="display:var(--dsh-composer-model-text-display,block)">思考强度</span><span style="display:var(--dsh-composer-model-text-display,block)">：高</span></button></div></div>
            <button class="input_primary">↑</button>
          </div></div>
        </div>
        <div class="native_heroWorkspaceRow"><div data-evimed-general-home data-evimed-blank-examples><button>整理会议纪要</button><button>做预算表</button></div></div>
      </div></div></div></main>`;
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      for (const width of [390, 1280]) {
        await lay(page, width, `<style>:root{color-scheme:${scheme};--dsw-alias-bg-base:#172235;--dsw-specific-brand-ink:#0a5dc1}</style>${withShell()}`, markup);
        await page.evaluate((/** @type {string} */ source) => { /** @type {any} */ (globalThis).__EVIMED_FRAME__ = { version: 1 }; (0, eval)(source); }, surfaceThemeBootstrapSource());
        for (const selector of ['[data-composer-card]', '[data-evimed-home-workflows]']) {
          const appearance = await page.locator(selector).first().evaluate((/** @type {any} */ node) => {
            const css = node.ownerDocument.defaultView.getComputedStyle(node);
            return { fill: css.backgroundImage, blur: css.backdropFilter, shadow: css.boxShadow, height: node.getBoundingClientRect().height };
          });
          assert.match(appearance.fill, /linear-gradient/, `${scheme} ${selector} has a translucent glass fill`);
          assert.match(appearance.fill, /rgba\(/, `${scheme} ${selector} lets the background show through`);
          assert.match(appearance.blur, /blur\((18|20|24)px\)/, `${scheme} ${selector} blurs what is behind it`);
          assert.match(appearance.shadow, /inset/, `${scheme} ${selector} retains an edge highlight`);
          assert.ok(appearance.height >= (selector === '[data-composer-card]' ? 108 : 80));
        }
        const triggerHeight = (await page.locator('[data-evimed-workflow-trigger]').boundingBox()).height;
        assert.equal(triggerHeight, 32);
        const optionHeight = (await page.locator('[data-evimed-workflow-grid] > button').first().boundingBox()).height;
        assert.ok(optionHeight >= 38);
        const levelBox = await page.locator('[data-slot="conversation.input.model"] button > span').nth(1).boundingBox();
        assert.ok(levelBox && levelBox.width > 0, `${scheme} ${width}px: thinking intensity level (高/中/低) is visibly shown beside send`);
        await page.getByRole('button', { name: '科研工作流' }).focus();
        assert.equal(await page.getByRole('button', { name: '科研工作流' }).evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).outlineStyle), 'solid');
        const composer = page.locator('[data-composer-card]');
        const edge = () => composer.evaluate((/** @type {any} */ node) => {
          const css = node.ownerDocument.defaultView.getComputedStyle(node);
          return { border: css.borderColor, shadow: css.boxShadow, outline: css.outlineColor };
        });
        const unfocused = await edge();
        await page.getByLabel('Draft').focus();
        assert.deepEqual(await edge(), unfocused, `${scheme} home input focus retains its glass edge`);
        await composer.hover();
        assert.equal((await edge()).border, unfocused.border, `${scheme} home input hover does not add a colored border`);
        await page.getByLabel('Draft').fill('Editable draft');
        assert.equal(await page.getByLabel('Draft').inputValue(), 'Editable draft');
      }
    }
    // Selecting a research workflow keeps the exact same unified home surface:
    // hidden brand tile, centered greeting, frosted Liquid Glass active chip,
    // frosted starter pills, portaled unclipped workflow menu, and zero-shift pending notice.
    const boundMarkup = `<main data-phase="hero"><div data-conversation-content><div data-conversation-scroll style="height:260px;overflow:hidden">
      <div class="native_composerStack">
        <div><div class="hero_stack"><div class="hero_headline">
          <span data-evimed-home-brand><span data-evimed-home-brand-tile></span><span data-evimed-home-wordmark>EviMed Science</span><span data-evimed-home-greeting>Greeting</span></span>
        </div></div></div>
        <div data-slot="conversation.input.dock"></div>
        <div data-composer-card>
          <div data-input-scroll><textarea aria-label="Draft"></textarea></div>
          <div class="input_row"><div class="input_tools"><button class="input_add">+</button>
            <div data-slot="conversation.input.left"><span data-evimed-tool-chip="clinical-evidence-synthesis">临床证据深度分析<button type="button" aria-label="移除“临床证据深度分析”">×</button></span></div>
          </div><div class="input_trailing"><button class="input_primary">↑</button></div></div>
        </div>
        <div class="native_heroWorkspaceRow"><div data-evimed-hero-tools="clinical-evidence-synthesis" data-evimed-general-home>
          <span data-evimed-tool-starters="clinical-evidence-synthesis" style="display:contents"><button style="height:32px;border-radius:999px">阿司匹林一级预防</button></span>
        </div></div>
      </div></div></div></main>
      <div data-evimed-home-workflows data-portal style="top:420px;left:260px;max-height:288px">
        <div data-evimed-workflow-groups>
          <section data-evimed-workflow-group="clinical"><div data-evimed-workflow-group-label><span data-evimed-workflow-dot="clinical"></span><span>临床证据</span></div><div data-evimed-workflow-grid>
            <button type="button"><span data-evimed-workflow-title>文献综述</span><span data-evimed-workflow-desc>检索并综合临床证据</span></button>
            <button type="button"><span data-evimed-workflow-title>Meta 分析</span><span data-evimed-workflow-desc>系统评价与定量合并</span></button>
          </div></section>
          <section data-evimed-workflow-group="writing"><div data-evimed-workflow-group-label><span data-evimed-workflow-dot="writing"></span><span>写作与传播</span></div><div data-evimed-workflow-grid>
            <button type="button"><span data-evimed-workflow-title>论文审稿</span><span data-evimed-workflow-desc>结构化同行评审建议</span></button>
            <button type="button"><span data-evimed-workflow-title>基金申报</span><span data-evimed-workflow-desc>国自然立项与标书撰写</span></button>
          </div></section>
          <section data-evimed-workflow-group="pharma"><div data-evimed-workflow-group-label><span data-evimed-workflow-dot="pharma"></span><span>药学评价</span></div><div data-evimed-workflow-grid>
            <button type="button"><span data-evimed-workflow-title>药品安全性分析</span><span data-evimed-workflow-desc>不良反应与警戒信号</span></button>
            <button type="button"><span data-evimed-workflow-title>药品综合评价</span><span data-evimed-workflow-desc>多维度临床价值评估</span></button>
            <button type="button"><span data-evimed-workflow-title>药品遴选</span><span data-evimed-workflow-desc>医院用药目录准入对比</span></button>
            <button type="button"><span data-evimed-workflow-title>超说明书用药分析</span><span data-evimed-workflow-desc>说明书比对与证据分级</span></button>
          </div></section>
          <section data-evimed-workflow-group="design"><div data-evimed-workflow-group-label><span data-evimed-workflow-dot="design"></span><span>研究设计与数据</span></div><div data-evimed-workflow-grid>
            <button type="button"><span data-evimed-workflow-title>文献计量分析</span><span data-evimed-workflow-desc>研究热点与合作网络</span></button>
            <button type="button"><span data-evimed-workflow-title>孟德尔随机化</span><span data-evimed-workflow-desc>遗传工具变量因果推断</span></button>
            <button type="button"><span data-evimed-workflow-title>科研选题</span><span data-evimed-workflow-desc>临床空白与可行方案</span></button>
            <button type="button"><span data-evimed-workflow-title>统计分析</span><span data-evimed-workflow-desc>临床数据建模与检验</span></button>
          </div></section>
        </div>
        <div data-evimed-workflow-footer>直接输入问题也会自动匹配对应工作流</div>
      </div>`;
    await lay(page, 1280, `<style>:root{color-scheme:light;--dsw-alias-bg-base:#fcfcfc;--dsw-specific-brand-ink:#0a5dc1}[data-slot]{display:contents}</style>${withShell()}`, boundMarkup);
    await page.evaluate((/** @type {string} */ source) => { /** @type {any} */ (globalThis).__EVIMED_FRAME__ = { version: 1 }; (0, eval)(source); }, surfaceThemeBootstrapSource());
    assert.equal(await page.locator('[data-evimed-home-brand-tile]').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).display), 'none');
    assert.equal(await page.locator('[data-evimed-home-greeting]').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).display), 'block');
    const chipStyle = await page.locator('[data-evimed-tool-chip]').evaluate((/** @type {any} */ node) => {
      const css = node.ownerDocument.defaultView.getComputedStyle(node);
      return { height: node.getBoundingClientRect().height, fill: css.backgroundImage, blur: css.backdropFilter, shadow: css.boxShadow, borderTopWidth: css.borderTopWidth };
    });
    assert.equal(chipStyle.height, 30);
    assert.match(chipStyle.fill, /linear-gradient/, 'selected workflow chip uses a translucent glass gradient');
    assert.match(chipStyle.blur, /blur\(14px\)/, 'selected workflow chip renders frosted glass blur');
    assert.match(chipStyle.shadow, /inset/, 'selected workflow chip carries a specular highlight');
    assert.equal(chipStyle.borderTopWidth, '1px');
    const starterStyle = await page.locator('[data-evimed-tool-starters] > button').evaluate((/** @type {any} */ node) => {
      const css = node.ownerDocument.defaultView.getComputedStyle(node);
      return { height: node.getBoundingClientRect().height, fill: css.backgroundImage, blur: css.backdropFilter, shadow: css.boxShadow };
    });
    assert.equal(starterStyle.height, 38);
    assert.match(starterStyle.fill, /linear-gradient/, 'selected workflow starter pills use a glass gradient');
    assert.match(starterStyle.blur, /blur\(16px\)/, 'selected workflow starter pills render frosted glass blur');
    assert.match(starterStyle.shadow, /inset/, 'selected workflow starter pills carry a specular highlight');
    const portalStyle = await page.locator('[data-evimed-home-workflows][data-portal]').evaluate((/** @type {any} */ node) => {
      const css = node.ownerDocument.defaultView.getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      const buttons = [...node.querySelectorAll('[data-evimed-workflow-grid] > button')];
      const firstRect = buttons[0].getBoundingClientRect();
      const lastRect = buttons[buttons.length - 1].getBoundingClientRect();
      const firstHit = node.ownerDocument.elementFromPoint(firstRect.left + firstRect.width / 2, firstRect.top + firstRect.height / 2);
      const lastHit = node.ownerDocument.elementFromPoint(lastRect.left + lastRect.width / 2, lastRect.top + lastRect.height / 2);
      return {
        position: css.position, zIndex: css.zIndex, maxHeight: css.maxHeight,
        blur: css.backdropFilter, fill: css.backgroundImage,
        height: rect.height, bottom: rect.bottom, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
        firstVisible: Boolean(firstHit && node.contains(firstHit)),
        lastVisible: Boolean(lastHit && node.contains(lastHit)),
        viewH: node.ownerDocument.defaultView.innerHeight,
      };
    });
    assert.equal(portalStyle.position, 'fixed');
    assert.equal(portalStyle.zIndex, '1100');
    assert.equal(portalStyle.maxHeight, '288px', 'host bootstrap must not override the portaled menu inline maxHeight');
    assert.match(portalStyle.blur, /blur\(24px\)/);
    assert.match(portalStyle.fill, /linear-gradient/);
    assert.ok(portalStyle.height <= 275, `2x2 12-workflow panel stays compact (${portalStyle.height}px)`);
    assert.ok(portalStyle.scrollHeight <= portalStyle.clientHeight + 1, `all 12 workflows fit without vertical clipping (${portalStyle.scrollHeight} <= ${portalStyle.clientHeight})`);
    assert.ok(portalStyle.bottom <= portalStyle.viewH - 12, `portaled menu stays inside viewport (${portalStyle.bottom} <= ${portalStyle.viewH - 12})`);
    assert.equal(portalStyle.firstVisible, true, 'first workflow button is unobstructed');
    assert.equal(portalStyle.lastVisible, true, 'last workflow button is unobstructed');
    const cardBefore = await page.locator('[data-composer-card]').boundingBox();
    assert.ok(cardBefore.height >= 108);
    await page.locator('[data-slot="conversation.input.dock"]').evaluate((/** @type {any} */ dock) => {
      const notice = dock.ownerDocument.createElement('div');
      notice.setAttribute('data-evimed-pending-tool', '');
      notice.textContent = '正在选择科研工具…';
      dock.appendChild(notice);
    });
    const cardAfter = await page.locator('[data-composer-card]').boundingBox();
    assert.equal(cardAfter.y, cardBefore.y, 'pending binding notice causes zero vertical shift on the composer');
  });
});

test('conversation surfaces use the Porcelain Indigo optical canvas in light mode and retain their dark canvas', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const markup = `<main data-content-phase="active"><header><div role="tablist"><button role="tab">Chat</button></div></header>
      <div data-conversation-content><div data-chat-flow>Answer</div><div data-composer-seat>Composer</div></div>
      <aside class="native_rightbarCol">Files</aside></main>`;
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      await lay(page, 1280, `<style>:root{color-scheme:${scheme};--dsw-alias-bg-base:#111111;--dsw-alias-bg-layer-1:#222222}</style>${withShell()}`, markup);
      const backgrounds = await page.locator('main').evaluate((/** @type {any} */ root) => {
        const style = (/** @type {string} */ selector) => root.ownerDocument.defaultView.getComputedStyle(root.querySelector(selector));
        return { header: style('header').backdropFilter, conversation: style('[data-conversation-content]').backgroundColor,
          conversationImage: style('[data-conversation-content]').backgroundImage, composer: style('[data-composer-seat]').backgroundImage,
          rightbar: style('aside').backdropFilter };
      });
      assert.match(backgrounds.header, /blur\(18px\)/);
      assert.match(backgrounds.conversationImage, /radial-gradient/);
      assert.match(backgrounds.composer, /linear-gradient/);
      assert.match(backgrounds.rightbar, /blur\(16px\)/);
      if (scheme === 'light') {
        assert.equal(backgrounds.conversation, 'rgb(243, 246, 252)');
      } else {
        assert.equal(backgrounds.conversation, 'rgb(17, 17, 17)');
      }
    }
  });
});

test('the solid blank-home canvas and brand tile preserve native input, menu and module geometry', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const theme = Object.entries(kernelThemeTokens()).map(([name, pair]) => `${name}:${pair.light}`).join(';');
    const tokens = `<style>:root{${theme}}.native_scrollBody{height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center}.native-input{width:80%;height:60px;flex:none}.menu{width:160px;height:40px;flex:none}</style>`;
    // Representative structural fixture, not a running kernel: the public slot's owned marker is the scope authority.
    const brand = '<span data-evimed-home-brand><span data-evimed-home-brand-tile><svg width="36" height="36"></svg></span><span data-evimed-home-wordmark>EviMed Science</span></span>';
    const pane = (/** @type {string} */ id, /** @type {string} */ header) => `<section id="${id}" class="native_scrollBody">${header}<div class="native-input" contenteditable="true">Draft</div><div class="menu" role="menu">Menu</div></section>`;
    const markup = pane('home', brand) + pane('module', `${brand}<span data-evimed-module-hero></span>`) + pane('transcript', '<p>Existing answer</p>');
    const measure = () => page.evaluate(`(() => Object.fromEntries(['home','module','transcript'].map(id => {
      const root=document.getElementById(id), input=root.querySelector('.native-input'), menu=root.querySelector('.menu'), tile=root.querySelector('[data-evimed-home-brand-tile]');
      const box=node=>{const r=node.getBoundingClientRect();return {width:r.width,height:r.height}};
      return [id,{background:getComputedStyle(root).backgroundImage,canvas:getComputedStyle(root).backgroundColor,tile:tile?getComputedStyle(tile).backgroundColor:null,shadow:tile?getComputedStyle(tile).boxShadow:null,input:box(input),menu:box(menu)}];
    })))()`);
    for (const width of [390, 1280]) {
      await lay(page, width, tokens, markup);
      const control = await measure();
      await lay(page, width, `${tokens}${withShell()}`, markup);
      const styled = await measure();
      assert.equal(styled.home.background, 'none', 'the ordinary blank homepage has no gradient');
      const palette = await page.evaluate(`(() => {
        const node=document.createElement('span');document.body.append(node);
        const read=name=>{node.style.backgroundColor='var('+name+')';return getComputedStyle(node).backgroundColor};
        const colors={base:read('--dsw-alias-bg-base'),research:read('--evimed-category-research-soft')};node.remove();return colors;
      })()`);
      assert.equal(styled.home.canvas, palette.base);
      assert.equal(styled.home.tile, palette.research, 'the brand tile uses the shared solid research color');
      assert.equal(styled.home.shadow, 'none');
      for (const id of ['module', 'transcript']) {
        assert.equal(styled[id].background, control[id].background, `${id} keeps its original background image`);
        assert.equal(styled[id].canvas, control[id].canvas, `${id} keeps its original canvas`);
      }
      for (const id of ['home', 'module', 'transcript']) {
        assert.deepEqual(styled[id].input, control[id].input, `${width}px ${id} input retains its native dimensions`);
        assert.deepEqual(styled[id].menu, control[id].menu, `${width}px ${id} menu retains its native dimensions`);
      }
      await page.locator('#home [contenteditable]').fill('Still editable');
      assert.equal(await page.locator('#home [contenteditable]').textContent(), 'Still editable');
    }
  });
});

test('the general home centers the real editor, places its starter rows below it, and grows for a draft or an attachment', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    // Native slot outlets use display:contents. The editor, tools and attachments remain in their original seats.
    const native = `<style>[data-slot]{display:contents}.native_root{height:100dvh;position:relative;display:flex;flex-direction:column}
      [data-conversation-content],[data-conversation-scroll]{display:flex;flex:1;min-height:0;flex-direction:column}
      [data-composer-seat],.native_composerStack,.hero_stack{display:flex;flex-direction:column}
      .hero_stack{gap:12px}.hero_headline{display:flex;justify-content:center}.input_hero{display:flex;flex-direction:column}
      [data-composer-card]{width:100%}[contenteditable]{white-space:pre-wrap;overflow-wrap:anywhere}
      [data-composer-dock]{padding-top:4px}</style>`;
    const choices = '<button><svg width="16" height="16"></svg><span>Task</span></button>'.repeat(3);
    const markup = `<div class="native_root" data-phase="hero"><div data-slot="conversation.header"><header data-window-drag>Header</header></div>
      <div data-conversation-content><div data-conversation-scroll><div data-composer-seat><div class="native_composerStack">
      <div><div class="hero_stack"><div class="hero_headline"><span data-evimed-home-greeting>Greeting</span></div><div></div></div></div>
      <div class="native_heroWorkspaceRow"><div data-slot="conversation.hero.agentPreset"><div data-evimed-general-home data-evimed-blank-examples>${choices}</div></div></div>
      <div data-slot="conversation.composer.bar"><div class="input_hero"><div data-composer-card><div data-slot="conversation.input.attachments"></div>
      <div class="input_scroll" data-input-scroll><div role="textbox" contenteditable="true"></div></div><div class="input_row"><div class="input_tools">
      <button class="input_add">+</button><div data-slot="conversation.input.left"><button>File</button></div></div>
      <div class="input_trailing"><button class="input_primary">↑</button></div></div></div><div data-composer-dock></div></div></div></div></div></div></div></div>`;
    for (const width of [1460, 390, 320]) for (const hostBackport of [false, true]) {
      // Simulate the older runtime client seen in a long-lived local profile.
      // The host bootstrap must correct it without rebuilding that client.
      const sheet = shellStylesheet(GEOMETRY_KERNEL_PIN, false, kernelThemeTokens());
      const oldSheet = sheet.replace('max-height:min(144px,30dvh);overflow-y:auto;overscroll-behavior:contain', '')
        .replaceAll('align-self:end', 'align-self:center');
      await lay(page, width, native + `<style>${hostBackport ? oldSheet : sheet}</style>`, markup);
      if (hostBackport) await page.evaluate((/** @type {string} */ source) => {
        /** @type {any} */ (globalThis).__EVIMED_FRAME__ = { version: 1 };
        (0, eval)(source);
      }, surfaceThemeBootstrapSource());
      const card = page.locator('[data-composer-card]');
      const box = await card.boundingBox();
      assert.equal(box.width, width > 770 ? 770 : width - 24);
      assert.ok(box.height >= 108 && box.height <= 126, `${width}px: two-row home card height ${box.height}`);
      assert.equal(box.x + box.width / 2, width / 2);
      assert.ok(Math.abs(box.y + box.height / 2 - 422) <= 14, `${width}px: card stays optically centered`);
      const topRow = page.locator('[data-evimed-general-home] > button').first();
      const first = await topRow.boundingBox();
      assert.equal(first.y, box.y + box.height + 18);
      assert.equal(first.height, 38);
      await topRow.hover();
      assert.match(await topRow.evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).backdropFilter), /blur\(16px\)/);
      assert.equal(await topRow.evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).borderRadius), '999px');
      const textbox = page.getByRole('textbox');
      assert.ok((await textbox.boundingBox()).width >= box.width - 40, `${width}px: full-width editor on row 3`);
      await textbox.fill('Line one\nLine two\nLine three');
      assert.ok((await card.boundingBox()).height > box.height);
      const longDraft = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}: ${'长文本'.repeat(30)}`).join('\n');
      await textbox.fill(longDraft);
      const editor = page.locator('.input_scroll');
      const metrics = await editor.evaluate((/** @type {any} */ node) => ({ height: node.clientHeight, scrollHeight: node.scrollHeight, overflow: node.ownerDocument.defaultView.getComputedStyle(node).overflowY }));
      assert.ok(metrics.height <= 144, `${width}px: editor height is bounded`);
      assert.ok(metrics.scrollHeight > metrics.height, `${width}px: long drafts scroll inside editor`);
      assert.equal(metrics.overflow, 'auto');
      assert.equal(await textbox.innerText(), longDraft);
      await textbox.press('ControlOrMeta+End');
      assert.ok(await editor.evaluate((/** @type {any} */ node) => node.scrollTop) > 0, `${width}px: keyboard can reach the end`);
      const editorBox = await editor.boundingBox();
      const addBox = await page.locator('.input_add').boundingBox();
      const sendBox = await page.locator('.input_primary').boundingBox();
      assert.ok(addBox.y >= editorBox.y + editorBox.height, `${width}px: add button sits in the bottom toolbar row below the editor`);
      assert.ok(Math.abs((addBox.y + addBox.height / 2) - (sendBox.y + sendBox.height / 2)) <= 4, `${width}px: toolbar buttons share one vertical centerline`);
      await page.locator('[data-slot="conversation.input.attachments"]').evaluate((/** @type {any} */ node) => { node.textContent = 'notes.pdf'; });
      const attachment = await page.getByText('notes.pdf').boundingBox();
      assert.ok(attachment.width >= box.width - 40 && attachment.y < (await editor.boundingBox()).y);
    }
  });
});

test('native project and history surfaces share the canvas and hover corners in both schemes', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const markup = `<section data-content-phase="active"><div data-composer-seat style="height:32px"></div>
      <button>File</button><button class="pill">Send</button>
      <table data-scroll-ready="true"><tbody><tr data-kind="tool"><td>Tool</td><td>Output</td></tr></tbody></table></section>`;
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      await page.emulateMedia({ colorScheme: scheme });
      const tokens = Object.entries(kernelThemeTokens()).map(([key, pair]) => `${key}:${pair[scheme]}`).join(';');
      const native = `<style>:root{${tokens};--dsw-alias-interactive-bg-hover:var(--dsw-alias-bg-layer-2)}button:hover,[data-kind]:hover{background:var(--dsw-alias-interactive-bg-hover)}
        .pill{border-radius:999px}table{border-collapse:separate;border-spacing:0}
        [data-composer-seat]{background:linear-gradient(transparent,var(--dsw-alias-bg-base))}</style>`;
      await lay(page, scheme === 'dark' ? 390 : 1280, native + withShell(), markup);
      const result = await page.getByRole('button', { name: 'File' }).evaluate((/** @type {any} */ node) => {
        const doc = node.ownerDocument, css = (/** @type {any} */ el) => doc.defaultView.getComputedStyle(el);
        const footer = css(doc.querySelector('[data-composer-seat]'));
        return [css(node).borderRadius, css(doc.querySelector('.pill')).borderRadius, footer.backgroundImage, footer.backgroundColor];
      });
      assert.deepEqual(result.slice(0, 2), ['8px', '999px']);
      assert.match(result[2], /^linear-gradient\(to top,/);
      assert.equal(result[3], 'rgba(0, 0, 0, 0)');
      await page.getByText('Tool', { exact: true }).hover();
      const paint = await page.locator('tr').evaluate((/** @type {any} */ row) => {
        const css = (/** @type {any} */ el) => row.ownerDocument.defaultView.getComputedStyle(el);
        return [css(row).backgroundColor, css(row.cells[0]).backgroundColor, css(row.cells[0]).borderTopLeftRadius, css(row.cells[1]).borderTopRightRadius];
      });
      assert.deepEqual([paint[0], paint[2], paint[3]], ['rgba(0, 0, 0, 0)', '8px', '8px']);
      assert.notEqual(paint[1], paint[0]);
    }
  });
});

test('hosted conversation bootstrap paints a Porcelain Indigo optical canvas and frosted Liquid Glass chrome', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      for (const width of [320, 1440]) {
        const native = `<main data-phase="active">
          <header data-window-drag><div data-conversation-tabs role="tablist"><button role="tab" aria-selected="true">Chat</button><button role="tab" aria-selected="false">Run</button></div></header>
          <div data-conversation-content data-content-phase="active"><div data-conversation-scroll>
            <div data-chat-flow><div class="native_bubble">Question</div>Answer</div>
            <div data-composer-seat><div data-composer-card><textarea aria-label="Follow up"></textarea></div></div>
          </div></div>
        </main>`;
        await lay(page, width, `<style>:root{color-scheme:${scheme};--dsw-alias-bg-base:#111820}header,[data-conversation-scroll]{background:white}[data-composer-seat]{background:#eee}</style>${withShell()}`, native);
        await page.evaluate((/** @type {string} */ source) => { /** @type {any} */ (globalThis).__EVIMED_FRAME__ = { version: 1 }; (0, eval)(source); }, surfaceThemeBootstrapSource());
        const surface = await page.locator('[data-conversation-content]').evaluate((/** @type {any} */ node) => {
          const css = node.ownerDocument.defaultView.getComputedStyle(node);
          return { bg: css.backgroundColor, image: css.backgroundImage };
        });
        assert.match(surface.image, /radial-gradient/);
        if (scheme === 'light') assert.equal(surface.bg, 'rgb(243, 246, 252)');
        else assert.notEqual(surface.bg, 'rgb(255, 255, 255)');
        assert.equal(await page.locator('[data-conversation-scroll]').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
        assert.equal(await page.locator('[data-composer-seat]').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
        assert.match(await page.locator('header').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).backdropFilter), /blur\(18px\)/);
        assert.match(await page.locator('.native_bubble').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).backdropFilter), /blur\(16px\)/);
        assert.match(await page.getByRole('tablist').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).backdropFilter), /blur\(14px\)/);
        const card = page.locator('[data-composer-card]');
        assert.match(await card.evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).backdropFilter), /blur\(18px\)/);
        await page.getByLabel('Follow up').fill('Editable draft');
        await page.getByLabel('Follow up').focus();
        assert.equal(await page.getByLabel('Follow up').inputValue(), 'Editable draft');
        assert.equal(await page.getByLabel('Follow up').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).outlineStyle), 'none');
        assert.equal(await card.evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).outlineStyle), 'solid');
      }
    }
    await page.emulateMedia({ forcedColors: 'active' });
    await page.getByLabel('Follow up').focus();
    assert.equal(await page.locator('[data-composer-card]').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).outlineStyle), 'solid');
  });
});

test('conversation reading and composer focus remain usable across sizes and themes', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const markup = `<main data-content-phase="active"><div data-chat-flow>
      <div data-chat-flow-kind="user"><div class="native_bubble">Question</div></div>
      <div data-chat-flow-kind="assistant-step"><h2>Evidence</h2><p>Summary</p><table><thead><tr><th>Outcome</th><th>Estimate</th></tr></thead>
      <tbody><tr><td>Result</td><td>0.85 (0.74–0.98)</td></tr></tbody></table></div></div>
      <div data-composer-card><label for="message">Message</label><textarea id="message"></textarea><button>Send</button></div></main>`;
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      const tokens = Object.entries(kernelThemeTokens()).map(([key, pair]) => `${key}:${pair[scheme]}`).join(';');
      for (const width of [320, 390, 1440]) {
        await lay(page, width, `<style>:root{${tokens}}table{width:100%;border-collapse:collapse}textarea{width:100%}</style>${withShell()}`, markup);
        const table = page.locator('table');
        const metrics = await table.evaluate((/** @type {any} */ node) => {
          const css = node.ownerDocument.defaultView.getComputedStyle(node);
          const heading = node.ownerDocument.defaultView.getComputedStyle(node.querySelector('th'));
          return { numeric: css.fontVariantNumeric, headingWeight: heading.fontWeight, overflow: node.scrollWidth > node.clientWidth };
        });
        assert.match(metrics.numeric, /tabular-nums/);
        assert.equal(metrics.headingWeight, '600');
        assert.equal(metrics.overflow, false);
        await page.locator('textarea').focus();
        const outline = await page.locator('[data-composer-card]').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).outlineStyle);
        assert.equal(outline, 'solid');
        await page.locator('textarea').fill('Draft remains editable');
        assert.equal(await page.locator('textarea').inputValue(), 'Draft remains editable');
      }
    }
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await page.locator('textarea').focus();
    assert.equal(await page.locator('[data-composer-card]').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).transitionDuration), '0s');
  });
});

test('trajectory text and controls grow without changing virtual row geometry', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    // These row sizes and the toolbar variable are owned by the native virtualizer.
    const native = `<style>.native_root{--dsh-trajectory-toolbar-height:32px}.native_toolbar{height:var(--dsh-trajectory-toolbar-height);display:flex;align-items:center}
      .native_actions{display:flex}.native_toggle,.native_action{height:20px;font:12px/16px sans-serif}.native_search{display:flex;height:22px;flex:0 164px;margin-left:auto}.native_searchInput{min-width:0;width:100%;font:12px/16px sans-serif}
      .native_plot{display:grid;grid-template-columns:44px 1fr;height:50px}.native_labels{font:10px/10px sans-serif}.native_span{display:block;height:8px}
      table{border-spacing:0;table-layout:fixed;width:100%;font:12px/18px sans-serif}td{height:30px;padding:0;white-space:nowrap;overflow:hidden}
      tr[data-collapsed-summary] td{height:20px}tr[data-terminal-request-boundary] td{height:9px}
      table tbody tr[data-kind=tool] .native_contentText,table tbody tr[data-kind=tool] .native_resultPreview{font-size:12px}.native_kindTag{display:inline-flex;align-items:center;height:19px;font-size:10px}.native_contentText{display:block;white-space:nowrap;overflow:hidden}
      .native_toolCallNameTypeface,.native_toolCallPayload{font:12px/18px monospace}</style>`;
    const markup = `<main class="native_root" data-conversation-composer-overlay><div role="toolbar" class="native_toolbar"><div class="native_actions">
      <button class="native_toggle">Time</button><button class="native_action">Calls</button></div><div class="native_search"><input type="search" class="native_searchInput" aria-label="Search"></div></div>
      <div class="native_plot"><div class="native_labels"><span>Input</span></div><div><span class="native_span" data-timeline-span="tool"></span></div></div>
      <table data-scroll-ready="true"><tbody><tr data-kind="user"><td><span class="native_kindTag">User</span></td><td><span class="native_contentText">Question text</span></td></tr>
      <tr data-kind="tool"><td><span class="native_kindTag">Tool</span></td><td><span class="native_contentText"><span class="native_toolCallNameTypeface">Lookup</span><span class="native_toolCallPayload">Arguments</span></span></td></tr>
      <tr data-kind="message" data-collapsed-summary="turn"><td><span class="native_kindTag">Summary</span></td><td></td></tr><tr data-terminal-request-boundary="true"><td></td><td></td></tr></tbody></table></main>`;
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      const tokens = Object.entries(kernelThemeTokens()).map(([key, pair]) => `${key}:${pair[scheme]}`).join(';');
      for (const width of [320, 390, 1440]) {
        await page.emulateMedia({ colorScheme: scheme });
        await lay(page, width, `<style>:root{${tokens}}</style>${native}${withShell()}`, markup);
        const metrics = await page.locator('main').evaluate((/** @type {any} */ root) => {
          const css = (/** @type {any} */ node) => root.ownerDocument.defaultView.getComputedStyle(node);
          const box = (/** @type {string} */ selector) => Math.round(root.querySelector(selector).getBoundingClientRect().height);
          return { toolbar: box('[role=toolbar]'), row: box('tr[data-kind]'), summary: box('tr[data-collapsed-summary]'), boundary: box('tr[data-terminal-request-boundary]'),
            text: css(root.querySelector('[data-kind=user] .native_contentText')).fontSize, textHeight: box('[data-kind=user] .native_contentText'), code: css(root.querySelector('.native_toolCallPayload')).fontSize,
            tag: css(root.querySelector('.native_kindTag')).fontSize, collapsedTag: box('[data-collapsed-summary] .native_kindTag'), search: box('.native_search'), overflow: root.scrollWidth > root.clientWidth };
        });
        assert.deepEqual(metrics, { toolbar: 44, row: 30, summary: 20, boundary: 9, text: '16px', textHeight: 22, code: '14px', tag: '12px', collapsedTag: 19, search: 32, overflow: false });
        await page.getByRole('searchbox', { name: 'Search' }).fill('Example');
        assert.equal(await page.getByRole('searchbox', { name: 'Search' }).inputValue(), 'Example');
      }
    }
  });
});

test('the run view shares the conversation reading column without changing its virtual rows', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const native = `<style>[data-conversation-content]{--dsh-chat-content-width:var(--dsh-chat-user-width,clamp(680px,calc(var(--dsh-conversation-column-width) * .64),920px))}
      .native_scroll{padding-inline:calc(var(--dsh-composer-side-clearance,16px) + 16px)}
      .native_conversation{width:100%;max-width:var(--dsh-chat-content-width);margin-inline:auto;height:30px}
      .native_composer{width:min(100%,calc(var(--dsh-chat-content-width) + 32px));margin-inline:auto;height:40px}
      [data-conversation-composer-overlay]{width:100%;height:250px;display:flex;flex-direction:column;box-sizing:border-box}
      [role="toolbar"]{display:flex;align-items:center}.native_search{display:flex;flex:0 1 200px;margin-left:auto}.native_searchInput{min-width:0;width:100%}
      .native_ledger{display:flex;min-width:0;flex:1}.native_tablePane{min-width:0;flex:1;overflow:auto}table{width:100%;border-spacing:0;table-layout:fixed}
      td{box-sizing:border-box;height:30px;white-space:nowrap;overflow:hidden;padding:0}.native_detail{width:32%;min-width:0}
      tr[data-collapsed-summary] td{height:20px}tr[data-terminal-request-boundary] td{height:9px}</style>`;
    // The tabs are mutually exclusive: only the conversation tab has a chat
    // flow. A combined fixture masks rules that depend on that descendant.
    const chat = `<main data-conversation-content><div class="native_scroll"><div class="native_conversation" data-chat-flow>Conversation</div></div><div class="native_composer">Composer</div></main>`;
    const run = `<main data-conversation-content><div data-conversation-composer-overlay><div role="toolbar"><button>Time</button><div class="native_search"><input class="native_searchInput" aria-label="Search"></div></div><div class="native_timeline">Timeline</div>
      <div class="native_ledger"><div class="native_tablePane"><table data-scroll-ready="true"><tbody>
      <tr data-kind="user"><td>Question</td></tr><tr data-kind="message" data-collapsed-summary="turn"><td>Summary</td></tr>
      <tr data-terminal-request-boundary="true"><td></td></tr></tbody></table></div><aside class="native_detail">Details</aside></div></div>
      <div class="native_composer">Composer</div></main>`;
    for (const width of [320, 390, 1024, 1440, 1920]) {
      const head = `<style>:root{--dsh-conversation-column-width:${width}px;--dsh-chat-user-width:2400px}</style>${native}${withShell()}`;
      await lay(page, width, head, chat);
      const chatBox = await page.locator('[data-chat-flow]').boundingBox();
      await lay(page, width, head, run);
      const measures = await page.locator('main').evaluate((/** @type {any} */ root) => {
        const box = (/** @type {string} */ selector) => root.querySelector(selector).getBoundingClientRect();
        const run = box('[data-conversation-composer-overlay]'), composer = box('.native_composer');
        return { runX: run.x, runWidth: run.width, composerCenter: composer.x + composer.width / 2,
          runCenter: run.x + run.width / 2, row: box('tr[data-kind]').height, summary: box('tr[data-collapsed-summary]').height,
          boundary: box('tr[data-terminal-request-boundary]').height, overflow: root.scrollWidth > root.clientWidth };
      });
      assert.ok(chatBox);
      assert.equal(measures.runX, chatBox.x);
      assert.equal(measures.runWidth, chatBox.width);
      assert.equal(measures.runCenter, measures.composerCenter);
      assert.deepEqual([measures.row, measures.summary, measures.boundary], [30, 20, 9]);
      assert.equal(measures.overflow, false);
      await page.getByRole('button', { name: 'Time' }).focus();
      assert.equal(await page.getByRole('button', { name: 'Time' }).evaluate((/** @type {any} */ node) => node === node.ownerDocument.activeElement), true);
    }
  });
});

test('Mermaid toolbars: one line per label at 390 px, the buttons and the name on one row, and the full-screen bar wraps as a whole', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const measure = () => page.evaluate(MEASURE_MERMAID);
    const card = `<div style="width:317px">${surfaces.mermaid.html}</div>${surfaces.mermaid.viewerHtml}`;
    // Control: the bundle alone breaks 「代码」 and 「flowchart」 over two lines.
    await lay(page, 390, `<style>${surfaces.mermaid.css}</style>`, card);
    const before = await measure();
    assert.ok(before.tallest > 36, `without the shell's rules a label breaks (tallest ${before.tallest})`);
    // With the rules.
    await lay(page, 390, `<style>${surfaces.mermaid.css}</style>${withShell()}`, card);
    const after = await measure();
    assert.ok(after.tallest <= 32, `every label is one line (tallest ${after.tallest})`);
    assert.equal(after.rows, 1, 'the name and the four buttons fit one row at 390 px');
    assert.equal(after.overflow, false);
    assert.ok(after.viewerTallest <= 32, 'the full-screen bar keeps its labels on one line too');
    // A frame too narrow for the row wraps it, never breaks a label.
    await lay(page, 320, `<style>${surfaces.mermaid.css}</style>${withShell()}`, `<div style="width:247px">${surfaces.mermaid.html}</div>`);
    const narrow = await measure();
    assert.ok(narrow.tallest <= 32 && narrow.rows === 2 && narrow.overflow === false, `a narrow frame wraps the row (rows ${narrow.rows}, tallest ${narrow.tallest})`);
    // At full width nothing changes shape: one row, the buttons keep their own padding.
    await lay(page, 1280, `<style>${surfaces.mermaid.css}</style>${withShell()}`, `<div style="width:817px">${surfaces.mermaid.html}</div>`);
    const wide = await measure();
    assert.equal(wide.rows, 1);
    assert.equal(wide.padding, '10px');
  });
});

test("LoopX's goal bar has its lower edge and clears the composer card, at 390 and 1280 px", { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const stack = `<div style="display:flex;flex-direction:column;gap:6px;--dsh-composer-stack-gap:6px;--dsh-composer-dock-inset:8px;--dsh-composer-side-clearance:16px;--dsh-composer-card-max-width:984px;padding-top:40px">`
      + `<div data-slot="conversation.input.dock" style="display:contents">${surfaces.goalbar.html}</div>`
      + `<div class="card" style="height:98px;border:1px solid #ddd;border-radius:20px;position:relative"></div></div>`;
    const measure = () => page.evaluate(MEASURE_GOALBAR);
    for (const width of [390, 1280]) {
      await lay(page, width, `<style>${surfaces.goalbar.css}</style>`, stack);
      const before = await measure();
      assert.equal(before.edge, '0px', 'the bundle draws no lower edge');
      assert.ok(before.gap < 0, `and tucks the bar under the card (${before.gap} px)`);
      await lay(page, width, `<style>${surfaces.goalbar.css}</style>${withShell()}`, stack);
      const after = await measure();
      assert.equal(after.edge, '1px');
      assert.equal(after.radius, '12px');
      assert.equal(after.margin, '0px');
      assert.equal(after.gap, 6, 'the dock\'s own gap is all that separates the bar from the card');
    }
  });
});

test("the `/` menu: a skill row shows its name in the whole row and no description; a command row keeps its line", { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const measure = () => page.evaluate(MEASURE_MENU);
    const menu = `<div style="width:350px">${surfaces.menu.html}</div>`;
    await lay(page, 390, `<style>${surfaces.menu.css}</style>`, menu);
    const before = await measure();
    assert.notEqual(before.skill.description, 'none');
    assert.equal(before.skill.nameTruncated, true, 'the English line leaves a long skill name 40% of the row');
    await lay(page, 390, `<style>${surfaces.menu.css}</style>${withShell()}`, menu);
    const after = await measure();
    assert.equal(after.skill.description, 'none');
    assert.equal(after.skill.nameTruncated, false);
    assert.notEqual(after.command.description, 'none', 'a command keeps its description');
    assert.equal(after.command.nameWidth, before.command.nameWidth, 'and its row is laid out as before');
  });
});

test('active header stays one compact centered row and Markdown tables retain glass framing and edge padding', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const nativeCss = `<style>
      .hdr_header{box-sizing:border-box;display:grid;grid-template-columns:auto minmax(0,1fr);min-height:76px;padding:10px 28px 0 20px}
      .hdr_headerLeading{grid-area:1/1;display:flex;align-items:center}
      .hdr_titleRow{display:flex;align-items:center;min-height:30px;grid-column:2}
      .hdr_titleCluster{display:flex;align-items:center;flex:1;min-width:0}
      .hdr_crumbCurrent{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .hdr_headerUtilities{display:flex;align-items:center;margin-left:20px}
      .hdr_headerCorner{display:flex;align-items:center;margin-left:8px}
      .hdr_tabs{grid-column:1/-1;display:flex;gap:36px;margin-top:10px;padding-left:8px}
      .hdr_tab{padding:0 0 9px;border:0;background:transparent}
      .md_tableScroll{max-width:100%;overflow-x:auto}
      .md_tableScroll.md-table-wide{width:calc(100% + 80px);max-width:none;margin-left:-40px;padding-left:40px;overflow-x:hidden;padding-bottom:5px}
      .md_tableScroll table{border-collapse:collapse;width:max-content;max-width:max-content}
      .md_tableScroll th,.md_tableScroll td{padding:10px 16px;min-width:100px}
      .md_tableScroll th:first-child,.md_tableScroll td:first-child{padding-left:0}
      .md_tableScroll td:last-child{padding-right:0}
    </style>`;
    const markup = `<div data-phase="active" style="position:relative;width:100%;--dsh-chat-content-width:760px">
      <header class="hdr_header" data-window-drag="true">
        <div class="hdr_headerLeading" data-conversation-header-leading><div data-slot="conversation.header.leading" style="display:contents"></div></div>
        <div class="hdr_titleRow">
          <div class="hdr_titleCluster"><span class="hdr_crumbCurrent">Evidence Synthesis Summary</span></div>
          <div class="hdr_headerUtilities"><div data-slot="conversation.header.utilities" style="display:contents"></div></div>
          <div class="hdr_headerCorner" data-conversation-header-corner><button type="button" aria-label="Panel" style="width:28px;height:28px;padding:0;display:grid;place-items:center"><svg width="16" height="16" viewBox="0 0 16 16"></svg></button></div>
        </div>
        <div class="hdr_tabs"><div role="tablist" data-conversation-tabs>
          <button type="button" role="tab" aria-selected="true" class="hdr_tab">对话</button>
          <button type="button" role="tab" aria-selected="false" class="hdr_tab">运行</button>
        </div>
        </div>
      </header>
      <div data-conversation-content data-content-phase="active"><div class="native_scroll"><div data-chat-flow style="max-width:760px;margin:0 auto">
        <div data-chat-flow-kind="assistant-step">
          <div class="md_tableScroll md-table-wide"><table>
            <thead><tr><th>Trial</th><th>Population</th><th>Endpoint</th><th>HR (95% CI)</th></tr></thead>
            <tbody><tr><td>FLOW</td><td>T2DM + CKD</td><td>Kidney composite</td><td>0.76 (0.66-0.88)</td></tr></tbody>
          </table></div>
          <div class="md_compact"><div class="md_tableScroll"><table>
            <thead><tr><th>Key</th><th>Value</th></tr></thead>
            <tbody><tr><td>Metric</td><td>Compact</td></tr></tbody>
          </table></div></div>
        </div>
      </div></div></div>
    </div>`;
    const measure = () => page.locator('body').evaluate((/** @type {any} */ root) => {
      const doc = root.ownerDocument;
      const win = doc.defaultView;
      const header = doc.querySelector('header[data-window-drag]');
      const tabs = doc.querySelector('[data-conversation-tabs]');
      const title = doc.querySelector('[class$="_titleCluster"]');
      const corner = doc.querySelector('[data-conversation-header-corner]');
      const wideScroll = doc.querySelector('.md-table-wide');
      const wideFirstTh = wideScroll.querySelector('th:first-child');
      const wideFirstTd = wideScroll.querySelector('td:first-child');
      const wideLastTh = wideScroll.querySelector('th:last-child');
      const wideLastTd = wideScroll.querySelector('td:last-child');
      const compactTd = doc.querySelector('.md_compact td:first-child');
      const hr = header.getBoundingClientRect();
      const tr = tabs.getBoundingClientRect();
      const tcr = title.getBoundingClientRect();
      const cr = corner.getBoundingClientRect();
      const cs = (/** @type {any} */ el) => win.getComputedStyle(el);
      return {
        headerHeight: Math.round(hr.height),
        firstContentTop: doc.querySelector('[data-chat-flow]').getBoundingClientRect().top,
        headerBottom: hr.bottom,
        tabsCenterDiff: Math.abs(Math.round((tr.left + tr.width / 2) - (hr.left + hr.width / 2))),
        titleRowSpread: Math.max(Math.abs(tr.top - tcr.top), Math.abs(tr.top - cr.top)),
        firstThLeft: cs(wideFirstTh).paddingLeft,
        firstTdLeft: cs(wideFirstTd).paddingLeft,
        lastThRight: cs(wideLastTh).paddingRight,
        lastTdRight: cs(wideLastTd).paddingRight,
        wideCardRadius: cs(wideScroll).borderTopLeftRadius,
        wideCardMarginLeft: cs(wideScroll).marginLeft,
        compactTdLeft: cs(compactTd).paddingLeft,
        overflow: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
      };
    });

    await lay(page, 1280, nativeCss, markup);
    const before = await measure();
    assert.ok(before.headerHeight >= 76);
    assert.equal(before.firstThLeft, '0px');
    assert.equal(before.lastTdRight, '0px');

    for (const mode of ['shell', 'bootstrap']) {
      await lay(page, 1280, mode === 'shell' ? `${nativeCss}${withShell()}` : nativeCss, markup);
      if (mode === 'bootstrap') {
        await page.evaluate((/** @type {string} */ src) => { /** @type {any} */ (globalThis).__EVIMED_FRAME__ = { version: 1 }; (0, eval)(src); }, surfaceThemeBootstrapSource());
      }
      const after = await measure();
      assert.ok(after.headerHeight <= 48, `${mode} header stays one compact row (${after.headerHeight}px)`);
      assert.ok(after.firstContentTop >= after.headerBottom, `${mode} first message starts below the header`);
      assert.ok(after.tabsCenterDiff <= 2, `${mode} tabs stay centered (${after.tabsCenterDiff}px)`);
      assert.ok(after.titleRowSpread <= 8, `${mode} tabs sit on the title row (spread ${after.titleRowSpread}px)`);
      assert.deepEqual([after.firstThLeft, after.firstTdLeft, after.lastThRight, after.lastTdRight], ['16px', '16px', '16px', '16px']);
      assert.equal(after.wideCardRadius, '14px');
      assert.equal(after.wideCardMarginLeft, '0px');
      assert.equal(after.compactTdLeft, '10px');
      assert.equal(after.overflow, false);
    }

    await lay(page, 390, `${nativeCss}${withShell()}`, markup);
    const mobile = await measure();
    assert.ok(mobile.headerHeight <= 48, `mobile header stays compact (${mobile.headerHeight}px)`);
    assert.equal(mobile.firstTdLeft, '12px');
    assert.equal(mobile.lastTdRight, '12px');
    assert.equal(mobile.overflow, false);
  });
});

test('schedule manager page applies Porcelain Indigo Liquid Glass chrome in both shell and bootstrap modes', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    const nativeCss = `<style>
      .sA1b2c_page{display:flex;width:100%;height:100%;background:var(--dsw-alias-bg-base);overflow:hidden}
      .sA1b2c_listPane{display:flex;flex-direction:column;flex:1;min-width:0}
      .sA1b2c_pageScroll{flex:1;overflow:auto}
      .sA1b2c_pageHeading{display:flex;justify-content:space-between;align-items:center;padding-top:28px;margin-bottom:24px}
      .sA1b2c_createGroup{display:inline-flex;align-items:stretch}
      .sA1b2c_headerAction{height:32px;border-radius:16px;padding:0 12px}
      .sA1b2c_createPrimary{border-top-right-radius:0;border-bottom-right-radius:0}
      .sA1b2c_createMore{width:32px;height:32px;border-radius:0 12px 12px 0}
      .sA1b2c_filterTabs{display:flex;gap:12px}
      .sA1b2c_filterTab{height:28px;border:0;background:transparent;border-radius:14px}
      .sA1b2c_searchTools{display:flex;gap:8px}
      .sA1b2c_searchField{display:flex;flex:1;height:36px;border:.5px solid #ccc;border-radius:12px}
      .sA1b2c_listRows{display:flex;flex-direction:column;gap:2px;list-style:none;padding:0}
      .sA1b2c_row{display:flex;width:100%;padding:8px;border:0;border-radius:12px;background:transparent}
      .sA1b2c_rowTitle{font-weight:500}
      .sA1b2c_rowSummary{display:block;font-size:13px}
      .sA1b2c_detail{flex:0 0 47%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);border-left:.5px solid #e5e7eb}
      .sA1b2c_detailTabsBar{display:flex;justify-content:space-between;align-items:center;height:44px;padding:0 24px}
      .sA1b2c_detailTabs{display:flex;align-self:flex-end;gap:36px}
      .sA1b2c_detailTab{position:relative;border:0;background:transparent;padding:0 0 13px}
      .sA1b2c_detailTab[aria-selected="true"]::after{content:"";position:absolute;inset:auto 0 -1px;height:2px;background:#2563eb}
      @media (max-width:760px){.sA1b2c_hasDetails .sA1b2c_listPane{display:none}.sA1b2c_detail{flex-basis:100%;border-left:0}}
    </style>`;
    const markup = `
      <section class="sA1b2c_page sA1b2c_hasDetails" data-testid="task-manager-page">
        <div class="sA1b2c_listPane"><div class="sA1b2c_pageScroll"><div class="sA1b2c_pageContent">
          <div class="sA1b2c_pageHeading">
            <h1>定时任务</h1>
            <span class="sA1b2c_createGroup"><button class="_button_1ulci_2 sA1b2c_headerAction sA1b2c_createPrimary">+ 新建</button><button class="_button_1ulci_2 sA1b2c_createMore">▾</button></span>
          </div>
          <div class="sA1b2c_filters"><div class="sA1b2c_filterTabs" role="group"><button class="sA1b2c_filterTab sA1b2c_filterTabActive" aria-pressed="true">已开启</button><button class="sA1b2c_filterTab" aria-pressed="false">已暂停</button></div></div>
          <div class="sA1b2c_searchTools"><div class="sA1b2c_searchField"><input type="search" placeholder="搜索定时任务" /></div><button class="_button_1ulci_2 _outline_1ulci_56 sA1b2c_catalogMore">⋯</button></div>
          <button class="_button_1ulci_2 _outline_1ulci_56 sA1b2c_emptyAction">新建定时任务</button>
          <ul class="sA1b2c_listRows">
            <li><button class="sA1b2c_row sA1b2c_selectedRow" aria-expanded="true"><span class="sA1b2c_rowContent"><span class="sA1b2c_rowTitle">GLP-1 研究跟踪</span><span class="sA1b2c_rowSummary">每天 08:30</span></span></button></li>
          </ul>
        </div></div></div>
        <aside class="sA1b2c_detail">
          <div class="sA1b2c_detailTabsBar">
            <div class="sA1b2c_detailTabs" role="tablist"><button role="tab" aria-selected="true" class="sA1b2c_detailTab">规则</button><button role="tab" aria-selected="false" class="sA1b2c_detailTab">任务运行记录</button></div>
            <div class="sA1b2c_detailActions"><button class="_button_1ulci_2 _sm_1ulci_28 sA1b2c_detailIconButton">✕</button></div>
          </div>
          <div class="sA1b2c_detailScroll">
            <div class="sA1b2c_confirmActions"><button class="_button_1ulci_2 _outline_1ulci_56 sA1b2c_deleteButton">删除</button></div>
          </div>
          <footer class="sA1b2c_hostSessionFooter"><button class="_button_1ulci_2 _outline_1ulci_56">关联会话</button></footer>
          <footer class="sA1b2c_saveFooter"><button class="_button_1ulci_2">放弃</button><button class="_button_1ulci_2 _primary_1ulci_36">保存修改</button></footer>
        </aside>
      </section>`;

    const measure = () => page.locator('body').evaluate((/** @type {any} */ root) => {
      const doc = root.ownerDocument;
      const win = doc.defaultView;
      const cs = (/** @type {any} */ el, /** @type {string} */ pseudo = '') => win.getComputedStyle(el, pseudo || null);
      const glassOf = (/** @type {any} */ el) => ({
        radius: cs(el).borderTopLeftRadius,
        backdrop: cs(el).backdropFilter || cs(el).webkitBackdropFilter,
        boxShadow: cs(el).boxShadow,
        bgImage: cs(el).backgroundImage,
        borderColor: cs(el).borderTopColor,
        color: cs(el).color,
      });
      const pageEl = doc.querySelector('[data-testid="task-manager-page"]');
      const createGroup = pageEl.querySelector('[class$="_createGroup"]');
      const createPrimary = pageEl.querySelector('[class$="_createPrimary"]');
      const createMore = pageEl.querySelector('[class$="_createMore"]');
      const filterTabs = pageEl.querySelector('[class$="_filterTabs"]');
      const activeFilter = filterTabs.querySelector('[aria-pressed="true"]');
      const rowBtn = pageEl.querySelector('[class$="_listRows"] > li > button');
      const rowTitle = pageEl.querySelector('[class$="_rowTitle"]');
      const detail = pageEl.querySelector('[class$="_detail"]');
      const detailBar = pageEl.querySelector('[class$="_detailTabsBar"]');
      const detailTabs = pageEl.querySelector('[class$="_detailTabs"]');
      const activeDetailTab = detailTabs.querySelector('[aria-selected="true"]');
      return {
        pageBgImage: cs(pageEl).backgroundImage,
        createPrimaryLeftRadius: cs(createPrimary).borderTopLeftRadius,
        createMoreRightRadius: cs(createMore).borderTopRightRadius,
        createHeights: [Math.round(createPrimary.getBoundingClientRect().height), Math.round(createMore.getBoundingClientRect().height)],
        createGroupGlass: glassOf(createGroup),
        catalogMoreGlass: glassOf(pageEl.querySelector('[class*="_catalogMore"]')),
        emptyActionGlass: glassOf(pageEl.querySelector('[class*="_emptyAction"]')),
        detailIconGlass: glassOf(pageEl.querySelector('[class*="_detailIconButton"]')),
        deleteBtnGlass: glassOf(pageEl.querySelector('[class*="_deleteButton"]')),
        hostSessionGlass: glassOf(pageEl.querySelector('[class$="_hostSessionFooter"] button')),
        discardGlass: glassOf(pageEl.querySelector('[class$="_saveFooter"] > button:not([class*="_primary"])')),
        saveGlass: glassOf(pageEl.querySelector('[class$="_saveFooter"] [class*="_primary"]')),
        filterTrayRadius: cs(filterTabs).borderTopLeftRadius,
        activeFilterRadius: cs(activeFilter).borderTopLeftRadius,
        rowRadius: cs(rowBtn).borderTopLeftRadius,
        rowTitleBorder: cs(rowTitle).borderTopWidth,
        rowTitlePadding: cs(rowTitle).paddingLeft,
        detailBackdrop: cs(detail).backdropFilter || cs(detail).webkitBackdropFilter,
        detailRadius: cs(detail).borderTopLeftRadius,
        detailBarHeight: Math.round(detailBar.getBoundingClientRect().height),
        detailTabsRadius: cs(detailTabs).borderTopLeftRadius,
        detailTabAfterContent: cs(activeDetailTab, '::after').content,
        overflow: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
      };
    });

    for (const mode of ['shell', 'bootstrap']) for (const scheme of ['light', 'dark']) {
      const theme = `<style>:root{color-scheme:${scheme};--dsw-alias-label-primary:${scheme === 'light' ? '#1b2430' : '#e6edf4'}}</style>`;
      await lay(page, 1280, theme + (mode === 'shell' ? `${nativeCss}${withShell()}` : nativeCss), markup);
      if (mode === 'bootstrap') {
        await page.evaluate((/** @type {string} */ src) => { /** @type {any} */ (globalThis).__EVIMED_FRAME__ = { version: 1 }; (0, eval)(src); }, surfaceThemeBootstrapSource());
      }
      await page.mouse.move(0, 0);
      const res = await measure();
      assert.ok(res.pageBgImage.includes('radial-gradient'), `${mode} uses Porcelain Indigo ambient backdrop`);
      assert.equal(res.createPrimaryLeftRadius, '999px');
      assert.equal(res.createMoreRightRadius, '999px');
      assert.deepEqual(res.createHeights, [34, 34]);
      for (const [name, g] of /** @type {const} */ ([
        ['createGroup', res.createGroupGlass],
        ['catalogMore', res.catalogMoreGlass],
        ['emptyAction', res.emptyActionGlass],
        ['detailIcon', res.detailIconGlass],
        ['deleteBtn', res.deleteBtnGlass],
        ['hostSession', res.hostSessionGlass],
        ['discard', res.discardGlass],
        ['save', res.saveGlass],
      ])) {
        assert.equal(g.radius, '999px', `${mode} ${name} uses pill glass radius`);
        assert.ok(String(g.backdrop).includes('blur('), `${mode} ${name} has backdrop-filter blur`);
        assert.notEqual(g.boxShadow, 'none', `${mode} ${name} preserves specular rim box-shadow`);
      }
      assert.equal(res.emptyActionGlass.color, scheme === 'light' ? 'rgb(27, 36, 48)' : 'rgb(230, 237, 244)');
      assert.equal(res.saveGlass.color, res.emptyActionGlass.color, `${mode} ${scheme} save text stays readable on glass`);
      assert.match(res.createGroupGlass.bgImage, /linear-gradient\(152deg/, `${mode} ${scheme} renders the glass gradient`);
      assert.ok(res.createGroupGlass.bgImage.includes(scheme === 'light' ? '255, 255, 255, 0.64' : '42, 54, 78, 0.5'), `${mode} ${scheme} uses the Frontier glass colors`);
      for (const button of [res.emptyActionGlass, res.saveGlass, res.discardGlass, res.catalogMoreGlass]) {
        assert.equal(button.bgImage, res.createGroupGlass.bgImage, `${mode} ${scheme} controls share the glass surface`);
      }
      await page.locator('[class*="_emptyAction"]').hover();
      const hovered = await measure();
      assert.notEqual(hovered.emptyActionGlass.bgImage, res.emptyActionGlass.bgImage, `${mode} ${scheme} hover is visible`);
      assert.ok(hovered.emptyActionGlass.bgImage.includes(scheme === 'light' ? '255, 255, 255, 0.78' : '52, 68, 96, 0.62'), `${mode} ${scheme} uses the Frontier hover colors`);
      assert.equal(hovered.emptyActionGlass.borderColor, scheme === 'light' ? 'rgba(147, 197, 253, 0.85)' : 'rgba(125, 211, 252, 0.34)', `${mode} ${scheme} uses the Frontier hover border`);
      assert.equal(res.filterTrayRadius, '999px');
      assert.equal(res.activeFilterRadius, '999px');
      assert.equal(res.rowRadius, '16px');
      assert.equal(res.rowTitleBorder, '0px', `${mode} nested rowTitle never receives card border`);
      assert.equal(res.rowTitlePadding, '0px', `${mode} nested rowTitle never receives card padding`);
      assert.ok(String(res.detailBackdrop).includes('blur('), `${mode} detail pane is frosted glass`);
      assert.equal(res.detailRadius, '22px');
      assert.equal(res.detailBarHeight, 52);
      assert.equal(res.detailTabsRadius, '999px');
      assert.equal(res.detailTabAfterContent, 'none');
      assert.equal(res.overflow, false);
    }

    await lay(page, 390, `${nativeCss}${withShell()}`, markup);
    const mobile = await measure();
    assert.equal(mobile.detailRadius, '0px');
    assert.equal(mobile.overflow, false);
  });
});
