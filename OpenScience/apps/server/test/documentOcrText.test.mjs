// What DeepSeek's OCR answer becomes as a document's text (documentOcrText.mjs): the layout prefixes out, simple tables as
// pipe tables the materials reader structures, and a page map, over the answers recorded on 2026-12-12
// (fixtures/deepseek-ocr) and, where a rule is a property, over generated text.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import fc from "fast-check";
import { deriveMarkdownStructure, normalizeSourcePageMap, sourcePageForOffset } from "@evimed/domain";
import { htmlTablesToPipeTables, ocrPagesToText, simpleTableRows, stripLayoutTokens } from "../src/documentOcrText.mjs";

const fixture = async (/** @type {string} */ name) => JSON.parse(await readFile(new URL(`./fixtures/deepseek-ocr/${name}`, import.meta.url), "utf8"));
/** @param {any} answer */
const pagesOf = (answer) => answer.pages.map((/** @type {any} */ page) => ({ index: page.index, text: page.text, finishReason: page.finish_reason }));

test("a rich layout answer loses its prefixes and nothing else, page by page", async () => {
  const answer = await fixture("pdf-rich-layout-recognition.json");
  const { text, pageMap } = ocrPagesToText(pagesOf(answer), { layout: true });
  assert.doesNotMatch(text, /<｜|｜>|\[\[\d/u, "no token or box is left");
  assert.match(text, /^二甲双胍对2型糖尿病患者心血管结局的影响：一项随机对照试验\n摘要：本研究纳入1,248例/u, "a block starts where its prefix ended, without the separating space");
  assert.equal(pageMap.length, 2);
  assert.match(text.slice(pageMap[1].start, pageMap[1].end), /^讨论\n与 UKPDS 34 的结果一致/u);
  assert.match(text.slice(pageMap[1].start, pageMap[1].end), /doi:10\.1016\/S0140-6736\(98\)07037-8$/u);
  assert.deepEqual(pageMap.map((entry) => entry.status), ["ok", "ok"]);
});

test("the recorded table becomes a pipe table the materials reader structures, every cell's text kept", async () => {
  const answer = await fixture("pdf-text-recognition.json");
  const { text } = ocrPagesToText(pagesOf(answer));
  assert.match(text, /\n\n\| 终点 \| 二甲双胍组 \| 安慰剂组 \|\n\| --- \| --- \| --- \|\n\| MACE, n \(%\) \| 71 \(11\.4\) \| 88 \(14\.1\) \|\n/u);
  assert.doesNotMatch(text, /<table|<td/u);
  const { tables } = deriveMarkdownStructure({ text });
  const structured = tables.filter((/** @type {any} */ table) => table.status === "structured");
  assert.equal(structured.length, 1, "the table is read, not set aside as HTML");
  assert.equal(structured[0].rows, 4);
  assert.equal(structured[0].columns, 3);
});

test("a table pipe syntax cannot say is left exactly as DeepSeek wrote it, and the materials reader states it as HTML", () => {
  const spanned = "<table><tr><td rowspan=2>终点</td><td>A</td></tr><tr><td>B</td></tr></table>";
  const nested = "<table><tr><td><b>粗体</b></td></tr></table>";
  const ragged = "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>";
  const multiline = "<table><tr><td>第一行\n第二行</td></tr></table>";
  for (const table of [spanned, nested, ragged, multiline]) {
    const text = `前言\n\n${table}\n\n后记`;
    assert.equal(htmlTablesToPipeTables(text), text, table);
    const { tables } = deriveMarkdownStructure({ text });
    assert.deepEqual(tables.map((/** @type {any} */ entry) => [entry.status, entry.reason]), [["unextracted", "html_table"]], table);
  }
  assert.equal(simpleTableRows("<tr><td>a</td></tr>stray<tr><td>b</td></tr>"), null, "text between rows is structure");
});

test("a truncated page keeps its text and says so; an empty page is empty; the map is one the capture accepts", () => {
  const pages = [
    { index: 0, text: "第一页", finishReason: "stop" },
    { index: 1, text: "", finishReason: "stop" },
    { index: 2, text: "第三页写到一半", finishReason: "length" },
  ];
  const { text, pageMap } = ocrPagesToText(pages);
  assert.equal(text, "第一页\n\n\n\n第三页写到一半");
  assert.deepEqual(pageMap, [
    { page: 1, start: 0, end: 3, status: "ok" },
    { page: 2, start: 5, end: 5, status: "empty" },
    { page: 3, start: 7, end: 14, status: "truncated" },
  ]);
  assert.deepEqual(normalizeSourcePageMap(text, pageMap), pageMap);
  assert.equal(sourcePageForOffset(pageMap, text.indexOf("写到")), 3);
});

const plain = fc.string({ unit: fc.constantFrom(..."abc 中文\n|.,()[]0123456789-<>/") }).filter((value) => !value.includes("<｜"));

test("property: stripping the layout prefixes never alters the text outside them", () => {
  const kind = fc.constantFrom("title", "text", "table", "image", "sub_title", "equation");
  const box = fc.array(fc.tuple(fc.nat(1000), fc.nat(1000), fc.nat(1000), fc.nat(1000)), { minLength: 1, maxLength: 3 })
    .map((boxes) => `[${boxes.map((entry) => `[${entry.join(",")}]`).join(", ")}]`);
  fc.assert(fc.property(fc.array(fc.tuple(kind, box, plain.map((value) => value.replace(/\n/g, " "))), { maxLength: 8 }), (blocks) => {
    const raw = blocks.map(([name, boxes, body]) => `<｜ref｜>${name}<｜/ref｜><｜box｜>${boxes}<｜/box｜> ${body}`).join("\n");
    assert.equal(stripLayoutTokens(raw), blocks.map(([, , body]) => body).join("\n"));
  }));
  fc.assert(fc.property(plain, (value) => assert.equal(stripLayoutTokens(value), value)));
});

test("property: a converted table keeps every cell's text, and anything else is left byte for byte", () => {
  const cellText = fc.string({ unit: fc.constantFrom(..."abc 中文|.,()%0123456789-") }).map((value) => value.trim());
  fc.assert(fc.property(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 5 }), fc.infiniteStream(cellText), (columns, rowCount, cells) => {
    const rows = Array.from({ length: rowCount }, () => Array.from({ length: columns }, () => cells.next().value));
    const html = `<table border=1>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table>`;
    const converted = htmlTablesToPipeTables(`段落\n\n${html}\n\n结尾`);
    const lines = converted.split("\n").filter((line) => line.startsWith("|"));
    assert.equal(lines.length, rowCount + 1, "a header, its delimiter and the other rows");
    // The cells read back as the materials reader reads them: split on an unescaped bar, `\|` taken back, ends trimmed.
    const back = [lines[0], ...lines.slice(2)].map((line) => line.slice(1, -1).split(/(?<!\\)\|/u).map((cell) => cell.replace(/\\\|/gu, "|").trim()));
    assert.deepEqual(back, rows);
    assert.ok(converted.startsWith("段落\n\n") && converted.endsWith("\n\n结尾"));
  }));
  fc.assert(fc.property(plain, (value) => {
    if (/<table/iu.test(value)) return;
    assert.equal(htmlTablesToPipeTables(value), value);
  }));
});
