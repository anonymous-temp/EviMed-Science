import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { BODY, answerLinkToOpen, installReferenceLinkPresentation, referenceLinkBootstrapSource, referenceLinksInStep, shellStylesheet } from '../src/runtimeUiShell.mjs';

const require = createRequire(new URL('../../../apps/web/package.json', import.meta.url));
const { JSDOM } = require('js' + 'dom');
const marker = 'evimed-reference-url';
/** @param {string} id @param {string} [url] @param {string} [label] */
const link = (id, url = `https://example.org/${id}?source=reference#finding`, label = url) => `<a id="${id}" href="${url}"><svg aria-hidden="true"><path /></svg>${label}</a>`;
/** @param {string} html */
const documentFor = (html) => new JSDOM(html, { url: 'https://app.example/frame/' });
/** The observer and its fallback microtask have both settled. */
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('only matching bare HTTP references are compacted, with semantic boundaries and native surfaces preserved', () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step" id="step">
    <p>${link('body')}</p><h2>参考文献（节选）</h2><ol>
      <li>Author. Bibliographic title. ${link('bare')}</li>
      <li>${link('titled', undefined, 'A meaningful study title')}</li>
      <li>${link('mismatch', 'https://actual.example/study', 'https://other.example/study')}</li>
      <li><code>${link('code')}</code><pre>${link('pre')}</pre></li>
      <li>${link('mailto', 'mailto:author@example.org')}</li>
      <li><a id="formatted" href="https://example.org/formatted"><strong>https://example.org/formatted</strong></a></li>
      <li><a id="download" href="https://example.org/data" download>https://example.org/data</a></li>
    </ol><h3>补充文献</h3><p>${link('paragraph')}</p>
    <div data-evimed-sources><h2>References</h2><p>${link('source-card')}</p></div>
    <div data-slot="conversation.chat.reasoning.body"><h2>References</h2><p>${link('reasoning')}</p></div>
    <blockquote><h2>References</h2><p>${link('quotation')}</p></blockquote>
    <div role="dialog"><h2>References</h2><p>${link('dialog')}</p></div>
    <h2>后续建议</h2><p>${link('after')}</p>
    </div><div data-chat-flow-kind="user"><h2>References</h2>${link('user')}</div>
    <div data-chat-flow-kind="tool-call"><h2>References</h2>${link('tool')}</div>`);
  const step = dom.window.document.getElementById('step');
  assert.deepEqual(referenceLinksInStep(step).map(item => item.anchor.id), ['bare', 'paragraph']);
  assert.deepEqual(referenceLinksInStep(dom.window.document.querySelector('[data-chat-flow-kind="user"]')), []);
  dom.window.close();
});

test('a standalone reference label is recognized without treating a sentence about references as a section', () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step" id="step"><p>These references explain the methods.</p>${link('body')}
    <p><strong>References:</strong></p><p>${link('reference', 'https://example.org')}</p><h3>Next steps</h3>${link('after')}</div>`);
  assert.deepEqual(referenceLinksInStep(dom.window.document.getElementById('step')).map(item => item.anchor.id), ['reference']);
  dom.window.close();
});

test('a reference heading does not leak into a separate native Markdown block in the same assistant step', () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step" id="step"><div><h2>参考文献</h2><p>${link('reference')}</p></div>
    <div><p>Additional answer content: ${link('other-block')}</p></div></div>`);
  assert.deepEqual(referenceLinksInStep(dom.window.document.getElementById('step')).map(item => item.anchor.id), ['reference']);
  dom.window.close();
});

test('bold paragraph sections end at a peer bold title, while prose and nested bibliography titles stay inside references', () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step" id="step"><div>
    <p><strong>参考文献</strong></p><p>${link('reference')}</p>
    <p>普通说明中的<strong>加粗词语</strong>不另起小节。</p><p>${link('after-prose')}</p>
    <ol><li><p><strong>Bibliographic title</strong></p><p>${link('nested-reference')}</p></li></ol>
    <p><strong>下一步建议</strong></p><p>${link('after-section')}</p>
    </div></div>`);
  assert.deepEqual(referenceLinksInStep(dom.window.document.getElementById('step')).map(item => item.anchor.id), ['reference', 'after-prose', 'nested-reference']);
  dom.window.close();
});

test('same-origin absolute routes keep their readable URL while actual external references can be compacted', () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step" id="step"><h2>References</h2>
    <p>${link('local', 'https://app.example/app/chat?session=one#reference')}</p>
    <p>${link('external', 'https://journals.example/study')}</p></div>`);
  assert.deepEqual(referenceLinksInStep(dom.window.document.getElementById('step')).map(item => item.anchor.id), ['external']);
  dom.window.close();
});

test('presentation leaves original text, href, link identity and activation intact and restores only owned attributes', () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step"><h2>参考文献</h2><p>${link('bare')}</p></div>`);
  const anchor = dom.window.document.getElementById('bare');
  const source = anchor.textContent, href = anchor.getAttribute('href');
  const dispose = installReferenceLinkPresentation(dom.window);
  assert.equal(anchor.classList.contains(marker), true);
  assert.equal(anchor.textContent, source); assert.equal(anchor.getAttribute('href'), href);
  assert.equal(anchor.getAttribute('title'), href); assert.equal(anchor.getAttribute('aria-label'), '查看来源：example.org');
  const range = dom.window.document.createRange(); range.selectNodeContents(anchor);
  assert.equal(range.toString(), source, 'the selected source is the original address, not the decorative CSS label');
  assert.equal(answerLinkToOpen({ button: 0, target: anchor }, 'https://app.example'), href, 'the marker never bypasses existing native link navigation');
  dispose();
  assert.equal(dom.window.document.getElementById('bare'), anchor); assert.equal(anchor.classList.contains(marker), false);
  assert.equal(anchor.hasAttribute('title'), false); assert.equal(anchor.hasAttribute('aria-label'), false);
  assert.equal(anchor.textContent, source); assert.equal(anchor.getAttribute('href'), href);
  dom.window.close();
});

test('streamed additions, changed headings and destinations reconcile, and unload cancels later updates', async () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step" id="step"><h2>References</h2><p>${link('first')}</p></div>`);
  const doc = dom.window.document, step = doc.getElementById('step'), first = doc.getElementById('first');
  const dispose = installReferenceLinkPresentation(dom.window);
  first.setAttribute('href', 'https://different.example/'); await tick();
  assert.equal(first.classList.contains(marker), false, 'a changed destination cannot compact a now-mismatched label');
  step.insertAdjacentHTML('beforeend', `<p>${link('late')}</p>`); await tick();
  const late = doc.getElementById('late'); assert.equal(late.classList.contains(marker), true);
  step.querySelector('h2').firstChild.textContent = 'Next steps'; await tick();
  assert.equal(late.classList.contains(marker), false, 'reference section changes restore the raw label');
  step.querySelector('h2').textContent = '参考资料'; await tick();
  assert.equal(late.classList.contains(marker), true);
  late.setAttribute('title', 'A newer owner title');
  dispose();
  assert.equal(late.classList.contains(marker), false); assert.equal(late.getAttribute('title'), 'A newer owner title');
  step.insertAdjacentHTML('beforeend', `<p>${link('after-unload')}</p>`); await tick();
  assert.equal(doc.getElementById('after-unload').classList.contains(marker), false);
  dom.window.close();
});

test('existing accessible names and titles are preserved, and detached references lose the owned presentation', async () => {
  const dom = documentFor(`<div data-chat-flow-kind="assistant-step"><h2>Sources</h2><p>${link('custom')}</p></div>`);
  const anchor = dom.window.document.getElementById('custom');
  anchor.setAttribute('aria-label', 'Original accessible source'); anchor.setAttribute('title', 'Original title');
  const dispose = installReferenceLinkPresentation(dom.window);
  assert.equal(anchor.getAttribute('aria-label'), 'Original accessible source'); assert.equal(anchor.getAttribute('title'), 'Original title');
  anchor.remove(); await tick();
  assert.equal(anchor.classList.contains(marker), false);
  dispose(); assert.equal(anchor.getAttribute('aria-label'), 'Original accessible source'); assert.equal(anchor.getAttribute('title'), 'Original title');
  dom.window.close();
});

test('the standalone host bootstrap carries reference presentation and the image-baked shell body does not install it', () => {
  assert.ok(!BODY.parts.includes(referenceLinksInStep)); assert.ok(!BODY.parts.includes(installReferenceLinkPresentation));
  assert.ok(!shellStylesheet('fixture').includes('evimed-reference-url'));
  const source = referenceLinkBootstrapSource();
  assert.match(source, /installReferenceLinkBootstrap\(globalThis\)/);
  assert.doesNotMatch(source, /require\(|import\(|window\.parent|\.contentDocument/);
  assert.doesNotThrow(() => Function(source)());
});
