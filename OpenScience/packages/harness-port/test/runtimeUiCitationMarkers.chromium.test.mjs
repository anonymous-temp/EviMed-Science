import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { citationMarkerBootstrapSource } from '../src/runtimeUiCitationMarkers.mjs';

const executablePath = process.env.EVIMED_FRAME_CSS_CHROME ?? '';
const SKIP = !executablePath && 'EVIMED_FRAME_CSS_CHROME names no Chromium';
const require = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
const { chromium } = require('playwright' + '-core');

test('numbered sources are clickable at their prose positions without changing native text, and update safely', { skip: SKIP }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 650 } });
    await page.setContent(`<style>body{font:16px/24px sans-serif;margin:16px}.header{position:fixed;z-index:100;top:0;left:0;width:100%;height:45px;background:white}main{padding-top:50px} .spacer{height:1000px}</style>
      <div class="header">Header</div><main><div data-chat-flow-kind="assistant-step"><p id="prose">Evidence [1][2] and missing [3].</p>
      <p><strong>参考文献</strong></p><ol><li><a href="https://one.example/study">One</a></li><li><a href="https://two.example/study">Two</a></li></ol></div><div class="spacer"></div></main>`);
    await page.evaluate('window.__EVIMED_FRAME__ = { version: 1, off: [] }');
    await page.evaluate(citationMarkerBootstrapSource());
    await page.waitForFunction("document.querySelectorAll('.evimed-citation-marker:not([hidden])').length === 2");
    assert.equal(await page.locator('#prose').innerText(), 'Evidence [1][2] and missing [3].');
    assert.deepEqual(await page.locator('.evimed-citation-marker').evaluateAll((/** @type {any[]} */ nodes) => nodes.map(node => node.href)), ['https://one.example/study', 'https://two.example/study']);
    const first = page.locator('.evimed-citation-marker').first();
    await first.focus();
    assert.equal(await first.evaluate((/** @type {any} */ node) => node === node.ownerDocument.activeElement), true);
    await first.evaluate((/** @type {any} */ node) => node.addEventListener('click', (/** @type {any} */ event) => { event.preventDefault(); node.dataset.clicked = 'yes'; }));
    await first.click();
    assert.equal(await first.getAttribute('data-clicked'), 'yes');
    await page.locator('#prose').evaluate((/** @type {any} */ node) => { const range = node.ownerDocument.createRange(); range.selectNodeContents(node); const selection = node.ownerDocument.defaultView.getSelection(); selection.removeAllRanges(); selection.addRange(range); });
    assert.equal(await page.evaluate('window.getSelection().toString()'), 'Evidence [1][2] and missing [3].');
    await page.locator('ol li').first().locator('a').evaluate((/** @type {any} */ node) => node.setAttribute('href', 'https://new.example/study'));
    await page.waitForFunction("document.querySelector('.evimed-citation-marker[aria-label=\"查看参考文献 1\"]')?.getAttribute('href') === 'https://new.example/study'");
    await page.evaluate('window.scrollTo(0, 100)');
    await page.waitForFunction("document.querySelectorAll('.evimed-citation-marker:not([hidden])').length === 0");
    await page.evaluate('window.__EVIMED_CITATION_MARKERS__()');
    assert.equal(await page.locator('.evimed-citation-marker').count(), 0);
    assert.equal(await page.locator('#prose').innerText(), 'Evidence [1][2] and missing [3].');
    await page.close();
  } finally { await browser.close(); }
});

test('adjacent numbered source faces omit brackets without hiding source text from copying', { skip: SKIP }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    for (const scheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 650 }, colorScheme: /** @type {'light'|'dark'} */ (scheme), reducedMotion: 'reduce' });
      await page.setContent(`<style>html{color-scheme:${scheme}}body{font:16px/24px sans-serif;margin:16px}</style>
        <div data-chat-flow-kind="assistant-step"><p id="prose">Evidence [1][12][123].</p>
        <h2>参考文献</h2><ol><li><a href="https://one.example/">One</a></li><li value="12"><a href="https://twelve.example/">Twelve</a></li><li value="123"><a href="https://last.example/">Last</a></li></ol></div>`);
      await page.evaluate('window.__EVIMED_FRAME__ = { version: 1, off: [] }');
      await page.evaluate(citationMarkerBootstrapSource());
      await page.waitForFunction("document.querySelectorAll('.evimed-citation-marker:not([hidden])').length === 3");
      const markers = page.locator('.evimed-citation-marker');
      assert.deepEqual(await markers.allTextContents(), ['1', '12', '123']);
      assert.equal(await page.locator('#prose').innerText(), 'Evidence [1][12][123].');
      const boxes = await markers.evaluateAll((/** @type {any[]} */ anchors) => anchors.map(anchor => {
        const box = anchor.getBoundingClientRect();
        const faceNode = anchor.firstElementChild;
        const face = faceNode.getBoundingClientRect();
        const range = anchor.ownerDocument.createRange();
        range.selectNodeContents(faceNode);
        const text = range.getBoundingClientRect();
        const color = anchor.ownerDocument.defaultView.getComputedStyle(anchor).backgroundColor;
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, faceWidth: face.width, faceHeight: face.height, textWidth: text.width, color };
      }));
      assert.ok(boxes.every((/** @type {any} */ box) => box.faceHeight > 0 && box.faceHeight <= 20 && /^rgb\(/.test(box.color)), `${scheme}: number face and opaque backing`);
      assert.ok(boxes.every((/** @type {any} */ box) => Math.abs(box.faceWidth - box.faceHeight) < 0.1 && box.textWidth <= box.faceWidth), `${scheme}: every digit count fits a circular face`);
      assert.ok(boxes.every((/** @type {any} */ box, /** @type {number} */ index) => !index || box.left >= boxes[index - 1].right - 0.1), `${scheme}: adjacent faces do not overlap`);
      const first = markers.first();
      const before = await first.locator('span').evaluate((/** @type {any} */ face) => face.ownerDocument.defaultView.getComputedStyle(face).backgroundColor);
      await first.hover();
      const hover = await first.locator('span').evaluate((/** @type {any} */ face) => face.ownerDocument.defaultView.getComputedStyle(face).backgroundColor);
      assert.notEqual(hover, before, `${scheme}: hover changes the number face`);
      await page.locator('#prose').evaluate((/** @type {any} */ node) => { const range = node.ownerDocument.createRange(); range.selectNodeContents(node); const selection = node.ownerDocument.defaultView.getSelection(); selection.removeAllRanges(); selection.addRange(range); });
      assert.equal(await page.evaluate('window.getSelection().toString()'), 'Evidence [1][12][123].');
      await first.focus();
      assert.equal(await first.evaluate((/** @type {any} */ node) => node === node.ownerDocument.activeElement), true);
      assert.equal(await first.evaluate((/** @type {any} */ node) => node.matches(':focus-visible')), true);
      assert.equal(await first.evaluate((/** @type {any} */ node) => node.ownerDocument.defaultView.getComputedStyle(node).outlineStyle), 'solid');
      assert.equal(await first.getAttribute('aria-label'), '查看参考文献 1');
      await page.close();
    }
  } finally { await browser.close(); }
});

test('citation backings match the surface under prose and table cells', { skip: SKIP }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-background-networking'] });
  try {
    for (const scheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: 600, height: 650 }, colorScheme: /** @type {'light'|'dark'} */ (scheme) });
      const surface = scheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(21, 29, 41)';
      await page.setContent(`<style>html{color-scheme:${scheme}}body{font:16px/24px sans-serif;margin:16px}.table-cell{background:${surface}}</style>
        <div data-chat-flow-kind="assistant-step"><p style="background:rgb(230, 235, 240)">Prose [1].</p>
        <table><tbody><tr><td class="table-cell">Table [1].</td></tr></tbody></table>
        <div style="background:rgb(200, 200, 200)"><p style="background:rgba(100, 100, 100, .5)">Tinted [1].</p></div>
        <h2>参考文献</h2><ol><li><a href="https://one.example/">One</a></li></ol></div>`);
      await page.evaluate('window.__EVIMED_FRAME__ = { version: 1, off: [] }');
      await page.evaluate(citationMarkerBootstrapSource());
      await page.waitForFunction("document.querySelectorAll('.evimed-citation-marker:not([hidden])').length === 3");
      const colors = await page.locator('.evimed-citation-marker').evaluateAll((/** @type {any[]} */ anchors) => anchors.map(anchor => anchor.ownerDocument.defaultView.getComputedStyle(anchor).backgroundColor));
      assert.deepEqual(colors, ['rgb(230, 235, 240)', surface, 'rgb(150, 150, 150)']);
      await page.close();
    }
  } finally { await browser.close(); }
});
