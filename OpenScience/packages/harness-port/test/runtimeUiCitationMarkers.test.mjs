import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { citationMarkersInStep, citationMarkerBootstrapSource } from '../src/runtimeUiCitationMarkers.mjs';

const require = createRequire(new URL('../../../apps/web/package.json', import.meta.url));
const { JSDOM } = require('js' + 'dom');
const source = 'https://journals.example/study';
/** @param {string} body */
const dom = (body) => new JSDOM(body, { url: 'https://app.example/frame/' });
/** @param {any} document */
const steps = (document) => [...document.querySelectorAll('[data-chat-flow-kind="assistant-step"]')].flatMap(citationMarkersInStep);

test('numbered references attach only to citations in the same answer and preserve the original prose', () => {
  const page = dom(`<div data-chat-flow-kind="assistant-step" id="one"><p>Evidence [1][2], literal [9] and [[1]]. <a href="https://example.org">[1]</a><code>[1]</code></p>
    <h2>参考文献</h2><ol><li>First <a href="${source}">Source</a></li><li>Second <a href="https://example.org/two">Source</a></li></ol></div>
    <div data-chat-flow-kind="assistant-step"><p>Other answer [1]</p></div><div data-chat-flow-kind="user">[1]</div>`);
  const original = page.window.document.getElementById('one').textContent;
  const found = steps(page.window.document);
  assert.deepEqual(found.map(m => [m.number, m.href]), [[1, source], [2, 'https://example.org/two']]);
  assert.equal(page.window.document.getElementById('one').textContent, original);
  assert.equal(found[0].node.nodeValue.slice(found[0].start, found[0].end), '[1]');
  page.window.close();
});

test('missing, ambiguous, non-HTTP and differently scoped references never create a link', () => {
  const page = dom(`<div data-chat-flow-kind="assistant-step"><p>[1][2][3][4]</p><h2>参考文献</h2><ol>
    <li>No link</li><li><a href="https://a.example/">A</a> <a href="https://b.example/">B</a></li><li><a href="javascript:alert(1)">Bad</a></li><li><a href="https://valid.example/">Valid</a></li></ol>
    <h2>参考文献</h2><ol start="4"><li><a href="https://other.example/">Other</a></li></ol></div>`);
  assert.deepEqual(steps(page.window.document), []);
  page.window.close();
});

test('reference list numbering follows its own start and value and only an explicit reference heading is accepted', () => {
  const page = dom(`<div data-chat-flow-kind="assistant-step"><p>[2][4]</p><p><strong>Sources:</strong></p><ol start="2"><li><a href="${source}">A</a></li><li value="4"><a href="https://four.example">B</a></li></ol></div>
    <div data-chat-flow-kind="assistant-step"><p>[1]</p><h2>Other</h2><ol><li><a href="${source}">A</a></li></ol></div>`);
  assert.deepEqual(steps(page.window.document).map(m => m.number), [2, 4]);
  page.window.close();
});

test('authored labels that conflict with list counters never map a marker to the wrong source', () => {
  const page = dom(`<div data-chat-flow-kind="assistant-step"><p>[1][2][3]</p><h2>参考文献</h2><ol>
    <li>[2] Other <a href="https://two.example/">Two</a></li>
    <li>[1] First <a href="https://one.example/">One</a></li>
    <li>[3] Third <a href="https://three.example/">Three</a></li></ol></div>`);
  assert.deepEqual(steps(page.window.document).map(m => [m.number, m.href]), [[3, 'https://three.example/']]);
  page.window.close();
});

test('the self-contained bootstrap does not depend on imports or cross-frame access', () => {
  const sourceText = citationMarkerBootstrapSource();
  assert.match(sourceText, /installCitationMarkerBootstrap\(globalThis\)/);
  assert.doesNotMatch(sourceText, /require\(|import\(|window\.parent|\.contentDocument/);
  assert.doesNotThrow(() => Function(sourceText)());
});
