/** Compact reference links over the pinned native anchor anatomy; isolated Chromium fixture, no external requests. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { kernelThemeTokens } from '@evimed/design-tokens/kernel';
import { referenceLinkBootstrapSource } from '../src/runtimeUiShell.mjs';
import { citationMarkersInStep } from '../src/runtimeUiCitationMarkers.mjs';

const executablePath = process.env.EVIMED_FRAME_CSS_CHROME ?? '';
const SKIP = !executablePath && 'EVIMED_FRAME_CSS_CHROME names no Chromium';
const sourceUrl = 'https://journals.example.org/article/full-text/10.1234/very-long-evidence-reference?article=controlled-study&language=en#results';

/** The pinned MarkdownAnchor adds one direct decorative SVG before the authored plain URL. @param {string} id @param {string} [text] */
const anchor = (id, text = sourceUrl) => `<a id="${id}" href="${sourceUrl}" target="_blank" rel="noopener noreferrer"><svg aria-hidden="true" width="14" height="14"><circle cx="7" cy="7" r="5" /></svg>${text}</a>`;
const markup = `<main>
  <div data-chat-flow-kind="assistant-step" id="answer">
    <p>正文中的网址仍可阅读：${anchor('body')}</p>
    <h3 id="references">参考文献（节选）</h3>
    <ol>
      <li id="reference"><p>Author A. A study with preserved bibliographic identity. Journal. 2026.</p><p>${anchor('reference-url')}</p></li>
      <li><p>另一篇研究 ${anchor('named', '完整论文标题')}</p></li>
      <li><p>${anchor('formatted', `<em>${sourceUrl}</em>`)}</p></li>
      <li><pre><code>${anchor('code')}</code></pre></li>
    </ol>
    <p>无法归为编号条目的来源：${anchor('fallback-url')}</p>
    <div data-slot="conversation.chat.reasoning.body"><h3>参考文献</h3><p>${anchor('reasoning')}</p></div>
    <div data-evimed-sources><h3>参考文献</h3><p>${anchor('owned')}</p></div>
    <h3>后续工作</h3><p>${anchor('after')}</p>
  </div>
  <div data-chat-flow-kind="user"><h3>参考文献</h3><p>${anchor('user')}</p></div>
  <div data-chat-flow-kind="tool-call"><h3>参考文献</h3><p>${anchor('tool')}</p></div>
</main>`;

/** @param {(page: any) => Promise<void>} body */
async function inBrowser(body) {
  const require = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
  const { chromium } = require('playwright' + '-core');
  const browser = await chromium.launch({ executablePath, headless: true, env: { PATH: process.env.PATH }, args: ['--no-sandbox', '--disable-background-networking', '--no-first-run'] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.route('**/*', (/** @type {any} */ route) => route.abort());
    await body(await context.newPage());
    await context.close();
  } finally { await browser.close(); }
}

/** @param {any} page @param {'light' | 'dark'} scheme @param {number} width */
async function lay(page, scheme, width) {
  const tokens = kernelThemeTokens();
  const variables = Object.entries(tokens).map(([name, value]) => `${name}:${value[scheme]}`).join(';');
  await page.setViewportSize({ width, height: 844 });
  await page.setContent(`<!doctype html><html><head><style>
    *{box-sizing:border-box}body{${variables};margin:0;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:14px/24px sans-serif}
    main{max-width:680px;margin:16px auto;padding:0 16px}p{margin:8px 0}a{color:var(--dsw-alias-link);overflow-wrap:anywhere}svg{vertical-align:middle;margin-right:3px}
  </style></head><body>${markup}</body></html>`);
}

/** Execute the emitted same-frame bootstrap after transport creates the owned frame marker. @param {any} page */
async function install(page) {
  await page.evaluate('window.__EVIMED_FRAME__ = { version: 1, off: [] }');
  await page.evaluate(referenceLinkBootstrapSource());
}

test('only the reference title is a source action in both themes without changing text or citation links', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      for (const width of [320, 1440]) {
        await lay(page, scheme, width);
        await install(page);
        const actual = await page.evaluate(`(() => {
          const node = document.getElementById('reference-url'), entry = document.getElementById('reference'), range = document.createRange();
          range.selectNodeContents(entry); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
          const selected = selection.toString(); selection.removeAllRanges();
          return { content: node.textContent, href: node.getAttribute('href'), title: node.title,
            name: node.getAttribute('aria-label'), selected, entryText: entry.innerText,
            marked: [...document.querySelectorAll('.evimed-reference-entry-target')].map(link => link.id),
            cards: document.querySelectorAll('.evimed-reference-entry').length,
            width: entry.getBoundingClientRect().width, viewport: document.documentElement.clientWidth,
            border: getComputedStyle(entry).borderWidth, decoration: getComputedStyle(entry).textDecorationLine,
            thickness: getComputedStyle(entry).textDecorationThickness,
            icon: getComputedStyle(entry,'::after').content,
            position: getComputedStyle(node).position, clipping: getComputedStyle(node).clipPath };
        })()`);
        assert.deepEqual(actual.marked, ['reference-url'], `${scheme} ${width}: only the unique raw reference URL is promoted`);
        assert.equal(actual.cards, 1);
        assert.equal(await page.locator('#fallback-url').evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node, '::after').content), '"查看来源"', 'fallback links keep text without an icon');
        assert.equal(actual.content, sourceUrl);
        assert.ok(actual.selected.includes('A study with preserved bibliographic identity.'), 'selection retains the visible title');
        assert.ok(actual.selected.includes('Author A.') && actual.selected.includes('Journal. 2026.'), 'selection retains the visible metadata');
        assert.ok(!actual.entryText.includes('查看来源'), 'the separate source label is not displayed');
        assert.equal(actual.href, sourceUrl);
        assert.equal(actual.title, sourceUrl);
        assert.equal(actual.name, '查看参考文献：A study with preserved bibliographic identity.');
        assert.equal(actual.position, 'absolute');
        assert.equal(actual.clipping, 'inset(50%)');
        assert.equal(actual.border, '0px', 'the reference uses a text link, not a card');
        assert.equal(actual.decoration, 'none', 'the underline is hidden until interaction');
        assert.equal(await page.locator('#reference .evimed-reference-title').innerText(), 'A study with preserved bibliographic identity.');
        assert.equal(await page.locator('#reference .evimed-reference-metadata').innerText(), 'Author A. Journal. 2026.');
        const placement = await page.locator('#reference').evaluate((/** @type {any} */ entry) => {
          const titleNode = entry.querySelector('.evimed-reference-title');
          const title = titleNode.getBoundingClientRect();
          const style = entry.ownerDocument.defaultView.getComputedStyle(titleNode);
          const metadata = entry.querySelector('.evimed-reference-metadata').getBoundingClientRect();
          return { titleTop: title.top, entryTop: entry.getBoundingClientRect().top, titleBottom: title.bottom,
            metadataTop: metadata.top, leading: parseFloat(style.lineHeight) - parseFloat(style.fontSize) };
        });
        // An inline font box can start below its line box by the font's leading, even on the first line.
        assert.ok(Math.abs(placement.titleTop - placement.entryTop) <= Math.max(1, placement.leading),
          'the title starts on the first line beside the list marker');
        assert.ok(placement.titleBottom <= placement.metadataTop, 'the title occupies the first line above the metadata');
        assert.equal(await page.locator('#reference [data-evimed-reference-presentation]').getAttribute('aria-hidden'), 'true', 'the visual projection is not read a second time');
        assert.ok(actual.icon === 'none' || actual.icon === 'normal', 'no external-link icon is generated');
        assert.ok(actual.width < actual.viewport, 'the card fits the viewport');

        // Capture native activation without opening a site or replacing the anchor's event path.
        await page.evaluate(`(() => {
          window.referenceActivations = [];
          document.getElementById('reference-url').addEventListener('click', event => {
            window.referenceActivations.push({ href: event.currentTarget.getAttribute('href'), ctrl: event.ctrlKey, meta: event.metaKey }); event.preventDefault();
          });
        })()`);
        await page.locator('#body').focus();
        await page.keyboard.press('Tab');
        assert.equal(await page.locator('#reference-url').evaluate((/** @type {any} */ node) => node.ownerDocument.activeElement === node), true, 'the reference stays in the native Tab sequence');
        const focus = await page.locator('#reference-url').evaluate((/** @type {any} */ node) => ({ visible: node.matches(':focus-visible'), outline: node.ownerDocument.defaultView.getComputedStyle(node.closest('li').querySelector('.evimed-reference-title')).outlineWidth, offset: node.ownerDocument.defaultView.getComputedStyle(node.closest('li').querySelector('.evimed-reference-title')).outlineOffset }));
        assert.deepEqual(focus, { visible: true, outline: '2px', offset: '2px' });
        await page.keyboard.press('Enter');
        await page.locator('#reference .evimed-reference-title').click();
        await page.locator('#reference .evimed-reference-metadata').click();
        assert.deepEqual(await page.evaluate('window.referenceActivations'), [
          { href: sourceUrl, ctrl: false, meta: false }, { href: sourceUrl, ctrl: false, meta: false },
        ], 'Enter and title clicks open the source; author clicks do not');
        assert.equal(await page.locator('#reference').locator('a[href]').count(), 1, 'inline citation mapping still has exactly one destination');
      }
    }
  });
});

test('reference lists retain a readable hanging indent and wrap long entries without horizontal overflow', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    for (const width of [320, 1440]) {
      await lay(page, 'light', width);
      // The separate code-preservation case intentionally contains an unwrapped
      // preformatted URL; it is not part of the bibliography layout contract.
      await page.locator('#code').evaluate((/** @type {any} */ node) => node.closest('li').remove());
      await page.locator('#reference p').first().evaluate((/** @type {any} */ node) => {
        node.firstChild.nodeValue = 'Author A. A long research title without unusual punctuation for a narrow reading window. An academic journal with a long name. 2026.';
      });
      await install(page);
      const layout = await page.evaluate(`(() => {
        const list = document.querySelector('#answer ol'), first = document.getElementById('reference'), second = list.children[1];
        const a = first.getBoundingClientRect(), b = second.getBoundingClientRect(), cs = getComputedStyle(first);
        return { listWidth: list.getBoundingClientRect().width, viewport: document.documentElement.clientWidth,
          pageWidth: document.documentElement.scrollWidth, gap: b.top - a.bottom, indent: getComputedStyle(list).paddingInlineStart,
          lineHeight: getComputedStyle(first.querySelector('[data-evimed-reference-presentation]')).lineHeight,
          fontSize: getComputedStyle(first.querySelector('[data-evimed-reference-presentation]')).fontSize,
          text: first.textContent, title: first.querySelector('.evimed-reference-title')?.textContent };
      })()`);
      assert.ok(layout.listWidth <= layout.viewport, `${width}: the list fits the viewport`);
      assert.ok(layout.pageWidth <= layout.viewport, `${width}: the page does not scroll horizontally`);
      assert.ok(layout.gap >= 12, `${width}: adjacent references are separated (${layout.gap}px)`);
      assert.ok(parseFloat(layout.indent) > 0, `${width}: list numbering keeps a hanging indent`);
      assert.ok(parseFloat(layout.lineHeight) >= parseFloat(layout.fontSize) * 1.5, `${width}: wrapped citations remain readable`);
      assert.equal(layout.title, 'A long research title without unusual punctuation for a narrow reading window.');
      assert.match(layout.text, /^Author A\./, 'bibliographic text remains in its original order');
    }
  });
});

test('Chinese drug labels and dated safety references keep their title and source identity', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    await page.setContent('<main><div data-chat-flow-kind="assistant-step"><h2>参考文献</h2><ol></ol></div></main>');
    const rows = [
      ['医脉通. 诺和泰（司美格鲁肽注射液）说明书（修订日期 2026-05-25）.', '诺和泰（司美格鲁肽注射液）说明书', '医脉通. （修订日期 2026-05-25）.'],
      ['丁香园用药助手. 诺和盈（司美格鲁肽注射液）说明书（修改日期 2026-09-08）.', '诺和盈（司美格鲁肽注射液）说明书', '丁香园用药助手. （修改日期 2026-09-08）.'],
      ['丁香园用药助手. 穆峰达（替尔泊肽注射液）说明书（修改日期 2026-05-19）.', '穆峰达（替尔泊肽注射液）说明书', '丁香园用药助手. （修改日期 2026-05-19）.'],
      ['丁香园用药助手. 度易达（度拉糖肽注射液）说明书（修改日期 2025-04-14）.', '度易达（度拉糖肽注射液）说明书', '丁香园用药助手. （修改日期 2025-04-14）.'],
      ['国家药品监督管理局药品评价中心、国家药品不良反应监测中心. 药物警戒快讯 2025 年第 6 期（总第 266 期）：欧洲提示司美格鲁肽的非动脉炎性前部缺血性视神经病变风险. 2025-06-17.', '药物警戒快讯 2025 年第 6 期（总第 266 期）：欧洲提示司美格鲁肽的非动脉炎性前部缺血性视神经病变风险.', '国家药品监督管理局药品评价中心、国家药品不良反应监测中心. 2025-06-17.'],
      ['U.S. FDA. FDA Requires Safety Labeling Changes for GLP-1 RAs Due to Potential Increased Risk of Rare But Serious Eye Condition（Drug Safety Communication）. 2026-11-09.', 'FDA Requires Safety Labeling Changes for GLP-1 RAs Due to Potential Increased Risk of Rare But Serious Eye Condition', 'U.S. FDA. （Drug Safety Communication）. 2026-11-09.'],
      ['Monaco K. FDA Slaps New Safety Warning on GLP-1 Drugs. MedPage Today, 2026-11-09.', 'FDA Slaps New Safety Warning on GLP-1 Drugs.', 'Monaco K. MedPage Today, 2026-11-09.'],
    ];
    await page.evaluate((/** @type {string[][]} */ entries) => {
      const doc = /** @type {any} */ (globalThis).document;
      const list = doc.querySelector('ol');
      entries.forEach(([text], index) => {
        const li = doc.createElement('li');
        const p = doc.createElement('p'); p.textContent = `${text} `;
        const a = doc.createElement('a'); a.href = `https://references.example/${index + 1}`; a.textContent = a.href;
        li.append(p, a); list.append(li);
      });
    }, rows);
    await install(page);
    assert.deepEqual(await page.locator('.evimed-reference-title').allTextContents(), rows.map(row => row[1]));
    assert.deepEqual(await page.locator('.evimed-reference-metadata').allTextContents(), rows.map(row => row[2]));
    assert.deepEqual(await page.locator('ol>li a[href]').evaluateAll((/** @type {any[]} */ anchors) => anchors.map(a => a.href)),
      rows.map((_, index) => `https://references.example/${index + 1}`));
    await page.evaluate(`(() => {
      window.referenceClicks = [];
      for (const anchor of document.querySelectorAll('ol>li a[href]')) anchor.addEventListener('click', event => {
        event.preventDefault(); window.referenceClicks.push(event.currentTarget.href);
      });
    })()`);
    for (const title of await page.locator('.evimed-reference-title').all()) await title.click();
    assert.deepEqual(await page.evaluate('window.referenceClicks'), rows.map((_, index) => `https://references.example/${index + 1}`));
  });
});

test('direct-text native bibliography aligns every number with the title first line', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.setContent(`<style>body{font:16px/1.65 sans-serif} li{line-height:1.65} p{margin:0}</style>
        <div data-chat-flow-kind="assistant-step"><h2>参考文献</h2><ol>
          <li>医脉通. 诺和泰（司美格鲁肽注射液）说明书（修订日期 2026-05-25）. <a href="https://one.example/">https://one.example/</a></li>
          <li>丁香园用药助手. 诺和盈（司美格鲁肽注射液）说明书（修改日期 2026-09-08）. <a href="https://two.example/">https://two.example/</a></li>
          <li>U.S. FDA. FDA Requires Safety Labeling Changes for GLP-1 RAs Due to Potential Increased Risk of Rare But Serious Eye Condition（Drug Safety Communication）. 2026-11-09. <a href="https://three.example/">https://three.example/</a></li>
        </ol></div>`);
      await install(page);
      const layout = await page.locator('ol>li').evaluateAll((/** @type {any[]} */ entries) => entries.map(entry => {
        const title = entry.querySelector('.evimed-reference-title');
        const metadata = entry.querySelector('.evimed-reference-metadata');
        const firstLine = [...title.getClientRects()][0];
        return { entryTop: entry.getBoundingClientRect().top, titleTop: firstLine.top,
          titleBottom: title.getBoundingClientRect().bottom, metadataTop: metadata.getBoundingClientRect().top,
          numberDisplay: entry.ownerDocument.defaultView.getComputedStyle(entry).display };
      }));
      for (const item of layout) {
        assert.ok(Math.abs(item.titleTop - item.entryTop) < 3, `${width}: number and title start on the same line`);
        assert.ok(item.metadataTop >= item.titleBottom, `${width}: metadata follows the complete title`);
        assert.equal(item.numberDisplay, 'list-item');
      }
    }
  });
});

test('title-first projection leaves the original source for citation mapping and avoids duplicate accessible text', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    await page.setContent(`<main><div data-chat-flow-kind="assistant-step" id="answer"><p>Evidence [1].</p><h2>References</h2><ol>
      <li id="reference"><p>Smith J. An example of a research paper. Journal. 2026.</p><a href="${sourceUrl}">${sourceUrl}</a></li>
      </ol></div></main>`);
    await install(page);
    const entry = page.locator('#reference');
    const snapshot = await entry.ariaSnapshot();
    assert.equal((snapshot.match(/Smith J\./g) ?? []).length, 1, 'the visual projection does not add a second accessible copy');
    assert.match(snapshot, /查看参考文献：An example of a research paper/);
    const mapping = await page.evaluate(`(${citationMarkersInStep.toString()})(document.getElementById('answer')).map(item => [item.number, item.href])`);
    assert.deepEqual(mapping, [[1, sourceUrl]], 'the original reference remains the only source for in-text citation 1');
    assert.equal(await entry.locator('a[href]').count(), 1);
    const selected = await entry.evaluate((/** @type {any} */ node) => {
      const range = node.ownerDocument.createRange(); range.selectNodeContents(node);
      const selection = node.ownerDocument.defaultView.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      return selection.toString();
    });
    assert.equal(selected, 'An example of a research paper.\nSmith J. Journal. 2026.', 'visible content remains selectable in reading order');
    await page.locator('h2').click();
    await page.keyboard.press('ControlOrMeta+a');
    const selectedAll = await page.evaluate('window.getSelection().toString()');
    assert.match(selectedAll, /An example of a research paper\.\s+Smith J\. Journal\. 2026\./, 'select all copies the displayed title and metadata');
    assert.equal((selectedAll.match(/Smith J\./g) ?? []).length, 1, 'select all does not duplicate native and projected text');
    assert.ok(!selectedAll.includes(sourceUrl), 'the hidden source URL is not copied from the visual projection');
    await entry.locator('[data-evimed-reference-presentation]').evaluate((/** @type {any} */ node) => node.remove());
    await page.waitForFunction("document.querySelector('#reference .evimed-reference-title')?.textContent === 'An example of a research paper.'");
    assert.equal(await entry.locator('[data-evimed-reference-presentation]').count(), 1, 'the adapter repairs a removed presentation after native updates');
    await page.evaluate('window.__EVIMED_REFERENCE_LINKS__()');
    assert.equal(await entry.locator('[data-evimed-reference-presentation]').count(), 0, 'teardown leaves no projected content');
    assert.equal(await entry.locator('p').textContent(), 'Smith J. An example of a research paper. Journal. 2026.', 'the native text was never rewritten');
  });
});

test('ambiguous references stay unchanged and a replaced wrapped title remains clickable', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    await lay(page, 'light', 320);
    await install(page);
    await page.evaluate(`(() => {
      const list = document.querySelector('#answer ol');
      for (const [id, text] of [
        ['corporate', 'Cochrane. What are the benefits and risks of prostate enucleation? 2026. '],
        ['journal-only', 'Draaisma K, et al. Acta Neuropathol Commun. 2015;3:1. '],
        ['journal-volume', 'Smith J. New England Journal of Medicine. Volume 42. 2026. '],
        ['journal-published', 'Smith J. Nature Medicine. Published online. 2026. '],
        ['initials', "F. Hoffmann-La Roche. FDA approves Roche's Gazyva/Gazyvaro for systemic lupus erythematosus. 2026-12-04. "],
        ['abbreviation', 'Goueli R, et al. A study of U.S. surgical management. Journal. 2026. '],
        ['saint', 'Smith J. Trials from St. Jude Childrens Hospital. Lancet. 2026. '],
        ['unfinished', 'Author A. A study without completed metadata ']
      ]) {
        const li = document.createElement('li'); li.id = id; li.append(document.createTextNode(text));
        const a = document.createElement('a'); a.href = '${sourceUrl}'; a.textContent = '${sourceUrl}'; li.append(a); list.append(li);
      }
    })()`);
    await page.waitForFunction("document.querySelectorAll('[data-evimed-reference-presentation]').length === 2");
    assert.deepEqual(await page.locator('.evimed-reference-title').allTextContents(), [
      'A study with preserved bibliographic identity.', 'What are the benefits and risks of prostate enucleation?',
    ]);
    for (const id of ['journal-only', 'journal-volume', 'journal-published', 'initials', 'abbreviation', 'saint', 'unfinished']) {
      assert.equal(await page.locator(`#${id} a`).evaluate((/** @type {any} */ node) => node.classList.contains('evimed-reference-url')), true, `${id} retains a visible source`);
    }
    await page.evaluate(`(() => {
      const li = document.createElement('li'); li.id = 'styled';
      const span = document.createElement('span'); span.style.fontSize = '16px';
      span.textContent = 'Smith J. An example of a research paper. Journal. 2026. ';
      const a = document.createElement('a'); a.href = '${sourceUrl}'; a.textContent = '${sourceUrl}';
      li.append(span, a); document.querySelector('#answer ol').append(li);
    })()`);
    await page.waitForFunction("document.querySelector('#styled a')?.classList.contains('evimed-reference-url')");
    assert.equal(await page.locator('#styled [data-evimed-reference-presentation]').count(), 0, 'nested native font styling uses the unmodified fallback');
    await page.locator('#corporate').evaluate((/** @type {any} */ li) => { const old = li.firstChild; li.ownerDocument.defaultView.priorReferencePresentation = li.querySelector('[data-evimed-reference-presentation]'); old.replaceWith(old.cloneNode(true)); });
    await page.waitForFunction("document.querySelector('#corporate [data-evimed-reference-presentation]') !== window.priorReferencePresentation && document.querySelector('#corporate .evimed-reference-title')?.textContent?.startsWith('What are the benefits')");
    const rects = await page.locator('#corporate .evimed-reference-title').evaluate((/** @type {any} */ node) => {
      const range = node.ownerDocument.createRange(); range.selectNodeContents(node);
      return [...range.getClientRects()].map(rect => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }));
    });
    assert.ok(rects.length >= 2, 'a wrapped title stays usable on every line');
    await page.locator('#corporate a').evaluate((/** @type {any} */ anchor) => anchor.addEventListener('click', (/** @type {any} */ event) => { event.preventDefault(); anchor.dataset.clicked = 'yes'; }));
    await page.mouse.click(rects.at(-1).x, rects.at(-1).y);
    assert.equal(await page.locator('#corporate a').getAttribute('data-clicked'), 'yes');
  });
});

test('streaming changes, forced colors, reduced motion and teardown keep the native link recoverable', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    await lay(page, 'light', 320);
    await install(page);
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await page.locator('#reference-url').focus();
    const forced = await page.locator('#reference-url').evaluate((/** @type {any} */ node) => {
      const doc = node.ownerDocument, style = doc.defaultView.getComputedStyle;
      const system = doc.createElement('span'); system.style.color = 'Highlight'; doc.body.append(system);
      const highlight = style(system).color; system.remove();
      const entry = node.closest('li');
      return { outline: style(entry.querySelector('.evimed-reference-title')).outlineColor, highlight, width: style(entry.querySelector('.evimed-reference-title')).outlineWidth,
        transition: style(entry).transitionDuration,
        text: node.textContent, href: node.getAttribute('href') };
    });
    assert.equal(forced.width, '2px');
    assert.equal(forced.transition, '0s', 'reduced motion disables card transitions');
    assert.equal(forced.text, sourceUrl);
    assert.equal(forced.href, sourceUrl);
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });

    // A streamed heading change turns the same anchor back into ordinary prose.
    await page.locator('#references').evaluate((/** @type {any} */ node) => { node.textContent = '研究背景'; });
    await page.waitForFunction("!document.getElementById('reference-url')?.classList.contains('evimed-reference-entry-target')");
    assert.equal(await page.locator('#reference-url').getAttribute('title'), null);
    assert.equal(await page.locator('#reference-url').getAttribute('aria-label'), null);
    await page.locator('#references').evaluate((/** @type {any} */ node) => { node.textContent = '参考文献'; });
    await page.waitForFunction("document.getElementById('reference-url')?.classList.contains('evimed-reference-entry-target')");

    // Changing a streamed raw label to a useful title restores the authored label immediately.
    await page.locator('#reference-url').evaluate((/** @type {any} */ node) => { node.lastChild.textContent = '完整论文标题'; });
    await page.waitForFunction("!document.getElementById('reference-url')?.classList.contains('evimed-reference-entry-target')");
    assert.equal(await page.locator('#reference-url').innerText(), '完整论文标题');
    await page.locator('#reference-url').evaluate((/** @type {any} */ node, /** @type {string} */ text) => { node.lastChild.textContent = text; }, sourceUrl);
    await page.waitForFunction("document.getElementById('reference-url')?.classList.contains('evimed-reference-entry-target')");
    await page.evaluate('window.__EVIMED_REFERENCE_LINKS__()');
    assert.equal(await page.locator('.evimed-reference-entry').count(), 0);
    assert.equal(await page.locator('style[data-evimed-reference-links]').count(), 0);
    assert.equal(await page.locator('#reference-url').getAttribute('title'), null);
    assert.equal(await page.locator('#reference-url').getAttribute('aria-label'), null);
    assert.equal(await page.locator('#reference-url').textContent(), sourceUrl);
    assert.equal(await page.locator('#reference-url').getAttribute('href'), sourceUrl);
    // The observer is gone: later updates do not put our class back.
    await page.locator('#references').evaluate((/** @type {any} */ node) => { node.textContent = 'References'; });
    await page.evaluate('new Promise(requestAnimationFrame)');
    assert.equal(await page.locator('.evimed-reference-entry').count(), 0);
  });
});

test('the served bootstrap respects frame ownership and shell-off, and replaces its prior installation once', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    await lay(page, 'light', 390);
    // No host bootstrap marker, the wrong protocol version, or a disabled shell must leave the page untouched.
    for (const frame of [null, { version: 2, off: [] }, { version: 1, off: ['shell'] }]) {
      await page.evaluate(`window.__EVIMED_FRAME__ = ${JSON.stringify(frame)}`);
      await page.evaluate(referenceLinkBootstrapSource());
      assert.equal(await page.locator('style[data-evimed-reference-links]').count(), 0);
      assert.equal(await page.locator('.evimed-reference-url').count(), 0);
    }
    await install(page);
    await page.evaluate('window.priorReferenceLinks = window.__EVIMED_REFERENCE_LINKS__');
    await page.evaluate(referenceLinkBootstrapSource());
    assert.equal(await page.locator('style[data-evimed-reference-links]').count(), 1, 're-executing the served source owns exactly one stylesheet');
    assert.equal(await page.locator('.evimed-reference-entry').count(), 1);
    assert.equal(await page.evaluate('window.priorReferenceLinks === window.__EVIMED_REFERENCE_LINKS__'), false, 'a fresh lifecycle replaces its predecessor');
    await page.evaluate('window.priorReferenceLinks()');
    assert.equal(await page.locator('style[data-evimed-reference-links]').count(), 1, 'an already released predecessor cannot remove the current style');
    assert.equal(await page.locator('.evimed-reference-entry').count(), 1);
    assert.equal(await page.locator('#reference-url').textContent(), sourceUrl);
    assert.equal(await page.locator('#reference-url').getAttribute('href'), sourceUrl);
    await page.evaluate('window.__EVIMED_REFERENCE_LINKS__()');
    assert.equal(await page.locator('style[data-evimed-reference-links]').count(), 0);
    assert.equal(await page.locator('.evimed-reference-entry').count(), 0);
    assert.equal(await page.locator('#reference-url').getAttribute('title'), null);
    assert.equal(await page.locator('#reference-url').getAttribute('aria-label'), null);
  });
});

test('browsers without custom highlights still render title-first references', { skip: SKIP }, async () => {
  await inBrowser(async (page) => {
    await lay(page, 'light', 390);
    await page.evaluate('window.Highlight = undefined');
    await install(page);
    assert.equal(await page.locator('.evimed-reference-entry').count(), 1);
    assert.equal(await page.locator('#reference .evimed-reference-title').innerText(), 'A study with preserved bibliographic identity.');
    assert.equal(await page.locator('#reference-url').getAttribute('href'), sourceUrl);
  });
});
