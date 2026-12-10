import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { RUNTIME_UI_MUX_RESPONSE_MAX_BYTES } from "@evimed/domain";
import { createRequire } from "node:module";

// Unmodified published @deepseek-ai/dsh-web-frontend@0.1.5-rc.2 dist/index.html.
const publishedHtml = await readFile(new URL("./fixtures/dsh/rc1/index.html", import.meta.url), "utf8");
const prefix = `/__evimed/f/${"A".repeat(32)}/`;

test("published rc.1 HTML installs a synchronous bootstrap before host boot rows and preserves the native graph and asset chain", async () => {
  const { rebaseRuntimeUiDocument } = await import("../src/runtimeUiDocument.mjs");
  // Exact row order and attribute shapes from published client-modules bootInjections.
  const graph = { entries: [{ url: "/plugins/??@evimed/dsh-socket/client&rev=abc" }], batches: [{ phase: "bootstrap", url: "/plugins/??@deepseek-ai/dsh-client-modules/client&rev=abc" }] };
  const hostRows = `<base href="/"><script>window.__ModuleLoader__={mode:"queue"}</script><link rel="preload" as="script" href="/plugins/??app&rev=abc"><script src="/plugins/??bootstrap&rev=abc"></script><script>window.__DSH_BOOT__=${JSON.stringify(graph)}</script>`;
  const source = publishedHtml.replace("<head>", `<head>${hostRows}`);
  const rendered = rebaseRuntimeUiDocument(Buffer.from(source), { "content-type": "text/html" }, prefix).toString();
  assert.ok(rendered.indexOf(`${prefix}__evimed_bootstrap.js`) < rendered.indexOf("window.__ModuleLoader__"));
  assert.match(rendered, new RegExp(`<script src="${prefix}__evimed_bootstrap.js"></script>`));
  assert.equal((rendered.match(/<base /g) ?? []).length, 1);
  assert.ok(rendered.includes(`<base href="${prefix}">`));
  assert.ok(rendered.includes(`src="${prefix}plugins/??bootstrap&rev=abc"`));
  assert.ok(rendered.includes(`href="${prefix}plugins/??app&rev=abc"`));
  assert.ok(rendered.includes(`window.__DSH_BOOT__=${JSON.stringify(graph)}`));
  for (const relative of ["./assets/index-Df-65__b.js", "./assets/vendor-CCJJTK99.js", "./assets/vendor-BNsW4eBh.css", "./favicon.svg", "./manifest.webmanifest"]) assert.ok(rendered.includes(relative));
  assert.equal(rebaseRuntimeUiDocument(Buffer.from(publishedHtml), { "content-type": "text/html" }, prefix).toString().match(/<base /g).length, 1);
});

test("native Javascript and CSS remain byte-identical and source text containing HTML is never rewritten", async () => {
  const { rebaseRuntimeUiDocument } = await import("../src/runtimeUiDocument.mjs");
  const data = Buffer.from('const html = `<base href="/"><script src="/plugins/a.js"></script>`');
  assert.equal(rebaseRuntimeUiDocument(data, { "content-type": "text/javascript" }, prefix), data);
  const html = Buffer.from(`<html><head><script>const value = '<script src="/plugins/inline.js">';</script><script src='/plugins/actual.js'></script></head></html>`);
  const rendered = rebaseRuntimeUiDocument(html, { "content-type": "text/html" }, prefix).toString();
  assert.ok(rendered.includes(`const value = '<script src="/plugins/inline.js">'`));
  assert.ok(rendered.includes(`src='${prefix}plugins/actual.js'`));
});

test("with the project's stable asset path, the document's own build files are referenced there and nothing else moves", async () => {
  const { rebaseRuntimeUiDocument } = await import("../src/runtimeUiDocument.mjs");
  const rendered = rebaseRuntimeUiDocument(Buffer.from(publishedHtml), { "content-type": "text/html" }, prefix, "/__evimed/a/default/").toString();
  for (const file of ["assets/index-Df-65__b.js", "assets/vendor-CCJJTK99.js", "assets/vendor-BNsW4eBh.css", "assets/index-b24khbeK.css"]) {
    assert.ok(rendered.includes(`"/__evimed/a/default/${file}"`), `${file} was not moved: ${rendered}`);
    assert.ok(!rendered.includes(`"./${file}"`), `${file} is still relative`);
  }
  assert.ok(rendered.includes('href="./favicon.svg"') && rendered.includes('href="./manifest.webmanifest"'), "files outside assets/ stay with the frame");
  assert.ok(rendered.includes(`<base href="${prefix}">`), "the frame's own base is unchanged");
  // A malformed path is not trusted to name anything.
  const refused = rebaseRuntimeUiDocument(Buffer.from(publishedHtml), { "content-type": "text/html" }, prefix, "/elsewhere/").toString();
  assert.ok(refused.includes('src="./assets/index-Df-65__b.js"'));
});

test("with the shared asset path, revisioned plugin bundles move there too, and a bundle without a revision stays with the frame", async () => {
  const { rebaseRuntimeUiDocument } = await import("../src/runtimeUiDocument.mjs");
  // A preload the frame's transport will request again by the same URL
  // (`loadBundle`): both sides move a revisioned bundle to `/__evimed/k/`, or
  // the browser fetches 3 MB twice. The HTML spelling `&amp;` is the same URL.
  const hostRows = '<link rel="preload" as="script" href="/plugins/??app,@evimed/dsh-socket/client.js&amp;rev=0123456789ab">'
    + '<script src="/plugins/??bootstrap&rev=abcdef012345"></script><script src="/plugins/??unversioned"></script>';
  const source = publishedHtml.replace("<head>", `<head>${hostRows}`);
  const rendered = rebaseRuntimeUiDocument(Buffer.from(source), { "content-type": "text/html" }, prefix, "/__evimed/k/").toString();
  assert.ok(rendered.includes('href="/__evimed/k/plugins/??app,@evimed/dsh-socket/client.js&amp;rev=0123456789ab"'), rendered);
  assert.ok(rendered.includes('src="/__evimed/k/plugins/??bootstrap&rev=abcdef012345"'));
  assert.ok(rendered.includes(`src="${prefix}plugins/??unversioned"`), "no revision, no promise the bytes are the same next time");
  assert.ok(rendered.includes('src="/__evimed/k/assets/index-Df-65__b.js"'));
  // The per-project path serves build assets only; plugins stay with the frame there.
  const perProject = rebaseRuntimeUiDocument(Buffer.from(source), { "content-type": "text/html" }, prefix, "/__evimed/a/default/").toString();
  assert.ok(perProject.includes(`src="${prefix}plugins/??bootstrap&rev=abcdef012345"`));
});


test("bootstrap always injects the trusted response ceiling over frame input", async () => {
  const { runtimeUiBootstrapSource } = await import("../src/runtimeUiDocument.mjs");
  const sandbox = {};
  runInNewContext(runtimeUiBootstrapSource({ muxResponseMaxBytes: Number.MAX_SAFE_INTEGER }, function () {}), sandbox);
  assert.equal(sandbox.__EVIMED_FRAME__.muxResponseMaxBytes, RUNTIME_UI_MUX_RESPONSE_MAX_BYTES);
  assert.ok(Object.isFrozen(sandbox.__EVIMED_FRAME__));
});

test("the hosted locale is selected at bootstrap only when the language pack is enabled", async () => {
  const { runtimeUiBootstrapSource } = await import("../src/runtimeUiDocument.mjs");
  const sandbox = {};
  runInNewContext(runtimeUiBootstrapSource({ off: [] }, function () {}), sandbox);
  const { languages, preference } = await sandbox.__DSH_LOCALE__.read();
  assert.deepEqual([...languages], ["zh-CN"]);
  assert.equal(preference, "zh-x-evimed");
  assert.doesNotThrow(() => sandbox.__DSH_LOCALE__.onChange(preference));
  const disabled = {};
  runInNewContext(runtimeUiBootstrapSource({ off: ["locale"] }, function () {}), disabled);
  assert.equal(disabled.__DSH_LOCALE__, undefined);
});

test("the host bootstrap installs polyfills and reference presentation after transport, including native content parsed later", async () => {
  const { runtimeUiBootstrapSource } = await import("../src/runtimeUiDocument.mjs");
  const require = createRequire(new URL("../../web/package.json", import.meta.url));
  const { JSDOM } = require("js" + "dom");
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: `https://runtime.example${prefix}`, runScripts: "outside-only" });
  const source = runtimeUiBootstrapSource({ version: 1, frameId: "A".repeat(32), projectId: "default", prefix, off: [] }, function (frame) {
    if (globalThis.document.querySelector("[data-evimed-reference-links]")) throw new Error("Presentation preceded transport");
    globalThis.__testTransportFrame = frame;
  }, function (target) {
    if (!target.__testTransportFrame) throw new Error("Polyfills preceded transport");
    if (target.document.querySelector("[data-evimed-reference-links]")) throw new Error("Presentation preceded polyfills");
    target.__testPolyfillsInstalled = true;
  });
  dom.window.eval(source);
  assert.equal(dom.window.__testTransportFrame, dom.window.__EVIMED_FRAME__);
  assert.equal(dom.window.__testPolyfillsInstalled, true);
  assert.ok(Object.isFrozen(dom.window.__EVIMED_FRAME__));
  assert.equal(dom.window.document.querySelectorAll("[data-evimed-reference-links]").length, 1);
  // No socket/client bundle or loader is installed in this document: only the server bootstrap delivered the decoration.
  assert.equal(dom.window.__ModuleLoader__, undefined);
  const url = "https://journals.example/study?source=reference#findings";
  dom.window.document.body.innerHTML = `<div data-chat-flow-kind="assistant-step"><h2>参考文献</h2><p><a href="${url}">${url}</a></p></div>`;
  await new Promise(resolve => setTimeout(resolve, 0));
  const anchor = dom.window.document.querySelector("a");
  assert.ok(anchor.classList.contains("evimed-reference-url"));
  assert.equal(anchor.textContent, url); assert.equal(anchor.getAttribute("href"), url);
  dom.window.__EVIMED_REFERENCE_LINKS__(); dom.window.close();
});

test("the host presentation follows shell-off without changing the frozen frame or preventing transport installation", async () => {
  const { runtimeUiBootstrapSource } = await import("../src/runtimeUiDocument.mjs");
  const require = createRequire(new URL("../../web/package.json", import.meta.url));
  const { JSDOM } = require("js" + "dom");
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: `https://runtime.example${prefix}`, runScripts: "outside-only" });
  dom.window.eval(runtimeUiBootstrapSource({ version: 1, frameId: "A".repeat(32), projectId: "default", prefix, off: ["shell"] }, function (frame) {
    globalThis.__testTransportFrame = frame;
  }));
  assert.equal(dom.window.__testTransportFrame, dom.window.__EVIMED_FRAME__);
  assert.deepEqual(Array.from(dom.window.__EVIMED_FRAME__.off), ["shell"]);
  assert.ok(Object.isFrozen(dom.window.__EVIMED_FRAME__));
  assert.equal(dom.window.document.querySelectorAll("[data-evimed-reference-links]").length, 0);
  assert.equal(dom.window.__EVIMED_REFERENCE_LINKS__, undefined);
  dom.window.close();
});

test("bootstrap gives native date rendering the same default display zone as hosted pages", async () => {
  const { runtimeUiBootstrapSource } = await import("../src/runtimeUiDocument.mjs");
  const sandbox = {};
  runInNewContext(runtimeUiBootstrapSource({}, function () {}, function (target, timeZone) { target.displayTimeZone = timeZone; }), sandbox);
  assert.equal(sandbox.__EVIMED_FRAME__.timeZone, "Asia/Shanghai");
  assert.equal(sandbox.displayTimeZone, "Asia/Shanghai");
});


test("rc.2 relative native plugin preloads use the same immutable asset route as absolute URLs", async () => {
  const { rebaseRuntimeUiDocument } = await import("../src/runtimeUiDocument.mjs");
  for (const base of ["", "./", "/"]) {
    const graph = { batches: [{ url: "plugins/??@deepseek-ai/dsh-client-modules/client.js&rev=66cb7eb2888d" }] };
    const source = `<html><head><link rel="preload" as="script" href="${base}plugins/??app&amp;rev=0123456789ab"><script src="${base}plugins/??@deepseek-ai/dsh-client-modules/client.js&amp;rev=66cb7eb2888d"></script><script>window.__DSH_BOOT__=${JSON.stringify(graph)}</script></head></html>`;
    const shared = rebaseRuntimeUiDocument(Buffer.from(source), { "content-type": "text/html" }, prefix, "/__evimed/k/").toString();
    assert(shared.includes('href="/__evimed/k/plugins/??app&amp;rev=0123456789ab"'));
    assert(shared.includes('src="/__evimed/k/plugins/??@deepseek-ai/dsh-client-modules/client.js&amp;rev=66cb7eb2888d"'));
    assert(shared.includes(`window.__DSH_BOOT__=${JSON.stringify(graph)}`), "native graph bytes remain unchanged");
  }
});
