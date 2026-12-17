// The document reader (documentParserClient.mjs, 2026-12-12): which reader each format goes to first, what stands in when
// it cannot answer, and the protocol-v1 result each gives — DeepSeek's OCR replayed from the answers recorded on
// 2026-12-12 (fixtures/deepseek-ocr) through the real OCR client and an injected fetch, the intake container as a stub.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SOURCE_API_FORMATS, normalizeSourcePageMap } from "@evimed/domain";
import { createDeepSeekOcr } from "../src/deepseekOcr.mjs";
import { createDocumentMetadataWriter, normalizeDoi } from "../src/documentMetadata.mjs";
import { DocumentParserClient, FORMAT_READERS } from "../src/documentParserClient.mjs";

const sha = (/** @type {Uint8Array} */ bytes) => createHash("sha256").update(bytes).digest("hex");
const PDF = Buffer.from("%PDF-1.4\n% a synthetic document\n");
const DOCX = Buffer.from("PK\u0003\u0004 synthetic docx");
const fixture = async (/** @type {string} */ name) => readFile(new URL(`./fixtures/deepseek-ocr/${name}`, import.meta.url), "utf8");
const ANSWERS = {
  pdf: { text_recognition: await fixture("pdf-text-recognition.json"), rich_layout_recognition: await fixture("pdf-rich-layout-recognition.json") },
  docx: { rich_layout_recognition: await fixture("docx-rich-layout-recognition.json") },
  png: { text_recognition: await fixture("png-text-recognition.json") },
};

/**
 * The real OCR client over a fetch that answers by the uploaded file's extension and the purpose asked, or with a status.
 * @param {{ status?: number, answer?: string }} [script]
 */
function ocrWith(script = {}) {
  /** @type {Array<{ name: string, purpose: string }>} */
  const asked = [];
  const fetchImpl = /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => {
    const file = /** @type {File} */ (init.body.get("file"));
    const purpose = String(init.body.get("purpose"));
    asked.push({ name: file.name, purpose });
    if (script.status) return new Response("{}", { status: script.status });
    const extension = file.name.split(".").pop() ?? "";
    const body = script.answer ?? /** @type {any} */ (ANSWERS)[extension === "doc" ? "docx" : extension === "ppt" || extension === "jpg" ? "png" : extension]?.[purpose]
      ?? JSON.stringify({ object: "ocr.result", page_count: 1, pages: [{ index: 0, text: `${file.name} 的文字`, finish_reason: "stop" }] });
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  });
  return { ocr: createDeepSeekOcr({ deepseekApiKey: "sk-test-only", deepseekBaseUrl: "https://api.deepseek.test" }, { fetchImpl }), asked };
}

/** An intake container stub: answers `read` with a fixed reading, or throws it. @param {any} answer */
function localReader(answer) {
  /** @type {any[]} */
  const calls = [];
  return { calls, async read(/** @type {any} */ input) { calls.push(input); if (answer instanceof Error) throw answer; return answer; } };
}

const LOCAL_PAGES = { text: "第一页正文\n\n第二页正文", pageMap: [{ page: 1, start: 0, end: 5, status: "ok" }, { page: 2, start: 7, end: 12, status: "ok" }], version: "1.1.0" };

test("every format the domain sends to the document reader has a reader named", () => {
  for (const format of SOURCE_API_FORMATS) assert.ok(Object.hasOwn(FORMAT_READERS, format), format);
  for (const format of ["docx", "pptx", "doc", "ppt"]) assert.notEqual(FORMAT_READERS[format].ocr, "text_recognition", `${format}: never text_recognition, which lost a page of a Word file`);
  assert.deepEqual(Object.entries(FORMAT_READERS).filter(([, plan]) => !plan.ocr).map(([format]) => format).sort(), ["xlsm", "xlsx"]);
});

test("a PDF is recognised page by page: the page map, the table as a pipe table, and the OCR named as the reader", async () => {
  const { ocr, asked } = ocrWith();
  const reader = localReader(LOCAL_PAGES);
  const result = await new DocumentParserClient({ ocr, localReader: reader }).parseBytes({ bytes: PDF, filename: "指南.pdf", sha256: sha(PDF) });
  assert.deepEqual(asked, [{ name: "指南.pdf", purpose: "text_recognition" }]);
  assert.equal(reader.calls.length, 0, "the text layer is the stand-in, not the first reading");
  assert.deepEqual(result.extractor, { name: "deepseek-ocr", version: "2026-12-12", parser: "ocr", purpose: "text_recognition", pageCount: 2,
    requestId: "ocr-524106cd-4a7a-4771-870c-dc27e5cbe0ce" });
  assert.equal(result.protocolVersion, 1);
  assert.deepEqual(result.units.map((/** @type {any} */ unit) => [unit.id, unit.status]), [["page-1", "extracted"], ["page-2", "extracted"]]);
  assert.match(result.text, /\| 终点 \| 二甲双胍组 \| 安慰剂组 \|/u);
  assert.deepEqual(normalizeSourcePageMap(result.text, result.pageMap), result.pageMap, "a page map the capture keeps");
  assert.match(result.text.slice(result.pageMap[1].start, result.pageMap[1].end), /^## 讨论/u);
  assert.equal("metadata" in result, false, "no payer was named, so no label was written");
});

test("a Word file and a deck are read from the file itself first, exactly and for nothing", async () => {
  const { ocr, asked } = ocrWith();
  const reader = localReader({ text: "段落一\n表格行\t值", version: "1.1.0" });
  const parser = new DocumentParserClient({ ocr, localReader: reader });
  for (const filename of ["报告.docx", "汇报.pptx", "数据.xlsx", "宏.xlsm"]) {
    const result = await parser.parseBytes({ bytes: DOCX, filename });
    assert.deepEqual(result.extractor, { name: "evimed-local-reader", version: "1.1.0", parser: "local" }, filename);
    assert.equal(result.text, "段落一\n表格行\t值");
  }
  assert.deepEqual(reader.calls.map((call) => call.format), ["docx", "pptx", "xlsx", "xlsm"]);
  assert.equal(asked.length, 0);
});

test("a Word file the container cannot read, or finds no text in, is recognised with the layout purpose, its prefixes taken out", async () => {
  for (const [label, answer] of [["refused", Object.assign(new Error("x"), { code: "document_local_read_refused" })], ["no text", { text: "", version: "1.1.0" }]]) {
    const { ocr, asked } = ocrWith();
    const result = await new DocumentParserClient({ ocr, localReader: localReader(answer) }).parseBytes({ bytes: DOCX, filename: "试验.docx" });
    assert.deepEqual(asked, [{ name: "试验.docx", purpose: "rich_layout_recognition" }], label);
    assert.equal(result.extractor.purpose, "rich_layout_recognition");
    assert.equal(result.extractor.after, label === "refused" ? "source_parser_document_unreadable" : "local_no_text");
    assert.doesNotMatch(result.text, /<｜|｜>/u, label);
    assert.equal(result.pageMap.length, 2, `${label}: both pages, where text_recognition lost the second`);
    assert.match(result.text.slice(result.pageMap[1].start, result.pageMap[1].end), /^讨论\n/u);
  }
  // A workbook has no other reader: the container's failure is the answer.
  const { ocr, asked } = ocrWith();
  await assert.rejects(new DocumentParserClient({ ocr, localReader: localReader(Object.assign(new Error("x"), { code: "document_local_read_unavailable" })) })
    .parseBytes({ bytes: DOCX, filename: "表.xlsx" }), { code: "source_parser_unavailable" });
  await assert.rejects(new DocumentParserClient({ ocr }).parseBytes({ bytes: DOCX, filename: "表.xlsx" }), { code: "source_parser_unavailable" });
  assert.equal(asked.length, 0);
});

test("a legacy DOC or PPT and every picture go to the OCR, a picture as plain recognition", async () => {
  const { ocr, asked } = ocrWith();
  const parser = new DocumentParserClient({ ocr, localReader: localReader(LOCAL_PAGES) });
  for (const filename of ["旧.doc", "旧.ppt", "化验单.png", "a.jpg", "b.jpeg", "c.bmp", "d.gif", "e.webp", "f.tif", "g.tiff"]) await parser.parseBytes({ bytes: PDF, filename });
  assert.deepEqual(asked.map((entry) => entry.purpose), ["rich_layout_recognition", "rich_layout_recognition", ...Array(8).fill("text_recognition")]);
  const png = await parser.parseBytes({ bytes: PDF, filename: "化验单.png" });
  assert.match(png.text, /肌酐 98 \$\\mu\$mol\/L/u, "symbols stay as DeepSeek writes them");
});

test("a PDF the OCR cannot give is read from its text layer, labelled with the OCR's failure; anything else has no stand-in", async () => {
  for (const [status, code] of [[401, "source_parser_auth_failed"], [402, "source_parser_quota_exhausted"], [503, "source_parser_unavailable"], [400, "source_parser_document_unreadable"]]) {
    const { ocr } = ocrWith({ status });
    const reader = localReader(LOCAL_PAGES);
    const parser = new DocumentParserClient({ ocr, localReader: reader });
    const result = await parser.parseBytes({ bytes: PDF, filename: "指南.pdf" });
    assert.deepEqual(result.extractor, { name: "evimed-local-reader", version: "1.1.0", parser: "local-fallback", fallbackFor: code }, String(status));
    assert.deepEqual(result.pageMap, LOCAL_PAGES.pageMap);
    assert.deepEqual(parser.counters().filter((row) => row.outcome === "local_fallback"), [{ outcome: "local_fallback", code, value: 1 }]);
    // A picture and a legacy Word file have only the OCR.
    await assert.rejects(parser.parseBytes({ bytes: PDF, filename: "scan.png" }), { code });
    await assert.rejects(parser.parseBytes({ bytes: PDF, filename: "old.doc" }), { code });
  }
  // With no key at all, the same: a PDF's text layer, a Word file from itself, and the rest a named failure.
  const reader = localReader({ text: "本地正文", version: "1.1.0" });
  const keyless = new DocumentParserClient({ ocr: createDeepSeekOcr({}), localReader: reader });
  assert.equal(keyless.configured, false);
  assert.equal((await keyless.parseBytes({ bytes: PDF, filename: "a.pdf" })).extractor.fallbackFor, "source_parser_unconfigured");
  assert.equal((await keyless.parseBytes({ bytes: DOCX, filename: "b.docx" })).extractor.parser, "local");
  for (const filename of ["c.doc", "d.png"]) await assert.rejects(keyless.parseBytes({ bytes: PDF, filename }), { code: "source_parser_unconfigured" }, filename);
  await assert.rejects(new DocumentParserClient().parseBytes({ bytes: PDF, filename: "指南.pdf" }), (error) => error.code === "source_parser_unconfigured" && error.status === 503);
});

test("when the text layer cannot be read either, the OCR's failure stands and both are counted", async () => {
  const { ocr } = ocrWith({ status: 401 });
  const parser = new DocumentParserClient({ ocr, localReader: localReader(Object.assign(new Error("x"), { code: "document_local_read_refused" })) });
  await assert.rejects(parser.parseBytes({ bytes: PDF, filename: "a.pdf" }), { code: "source_parser_auth_failed" });
  assert.deepEqual(parser.counters().map((row) => `${row.outcome}:${row.code}`).sort(), ["failed:source_parser_auth_failed", "local_failed:document_local_read_refused"]);
  assert.equal(parser.status().lastFailure, "source_parser_auth_failed");
});

test("a truncated page keeps its text, says so in the page map, and makes the source read in part", async () => {
  const answer = JSON.stringify({ object: "ocr.result", page_count: 2, pages: [{ index: 0, text: "完整的一页", finish_reason: "stop" }, { index: 1, text: "写到一半", finish_reason: "length" }] });
  const { ocr } = ocrWith({ answer });
  const result = await new DocumentParserClient({ ocr }).parseBytes({ bytes: PDF, filename: "长.pdf" });
  assert.deepEqual(result.pageMap.map((/** @type {any} */ entry) => entry.status), ["ok", "truncated"]);
  assert.deepEqual(result.units.map((/** @type {any} */ unit) => unit.status), ["extracted", "failed"]);
  assert.equal(result.extractor.truncatedPages, 1);
  assert.match(result.text, /写到一半$/u);
});

test("a cancelled parse is a cancellation, and is not read locally", async () => {
  const fetchImpl = /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))));
  const reader = localReader(LOCAL_PAGES);
  const controller = new AbortController();
  const pending = new DocumentParserClient({ ocr: createDeepSeekOcr({ deepseekApiKey: "k" }, { fetchImpl }), localReader: reader })
    .parseBytes({ bytes: PDF, filename: "a.pdf", signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(pending, { code: "source_parser_canceled" });
  assert.equal(reader.calls.length, 0);
});

test("a payer's document gets a bibliographic label from one model call; a picture or a text-only read gets none", async () => {
  /** @type {any[]} */
  const calls = [];
  const callModel = async (/** @type {any} */ _deps, /** @type {any} */ call) => {
    calls.push(call);
    return { choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ title: "二甲双胍对2型糖尿病患者心血管结局的影响", authors: "UKPDS Group",
      abstract: "本研究纳入1,248例。", keywords: null, publication_date: null, source: null, doi: "doi:10.1016/S0140-6736(98)07037-8." }) } }] };
  };
  const metadata = createDocumentMetadataWriter({ config: { deepseekApiKey: "k" }, callModel });
  const { ocr } = ocrWith();
  const parser = new DocumentParserClient({ ocr, metadata });
  const spend = { caller: { userId: "u1", projectId: "p1", runId: null }, purpose: "source-understanding" };
  const result = await parser.parseBytes({ bytes: PDF, filename: "a.pdf", spend });
  assert.deepEqual(result.metadata, { title: "二甲双胍对2型糖尿病患者心血管结局的影响", authors: ["UKPDS Group"], abstract: "本研究纳入1,248例。", doi: "10.1016/S0140-6736(98)07037-8" });
  assert.equal(result.summary, "本研究纳入1,248例。");
  assert.deepEqual([calls[0].userId, calls[0].projectId, calls[0].purpose, calls[0].body.model], ["u1", "p1", "source-understanding", "deepseek-flash"]);
  assert.match(calls[0].body.messages[1].content, /二甲双胍/u, "the model reads the document's own text");
  // No payer, a text-only read, or a model that fails: no label, and the parse stands.
  assert.equal("metadata" in await parser.parseBytes({ bytes: PDF, filename: "b.pdf" }), false);
  assert.equal("metadata" in await parser.parseBytes({ bytes: PDF, filename: "c.png", spend, textOnly: true }), false);
  const failing = new DocumentParserClient({ ocr, metadata: createDocumentMetadataWriter({ config: { deepseekApiKey: "k" }, callModel: async () => { throw new Error("402"); } }) });
  assert.equal("metadata" in await failing.parseBytes({ bytes: PDF, filename: "d.pdf", spend }), false);
  assert.equal(calls.length, 1);
  assert.equal(normalizeDoi("not a doi"), undefined);
});

test("plain-text formats are read here, byte for byte, and cost nothing", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-parser-client-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const file = path.join(root, "研究笔记.txt");
  const text = `${"中文研究内容。".repeat(900)}\r\n\n结论段：利伐沙班 15 mg qd。`;
  await writeFile(file, text, "utf8");
  const { ocr, asked } = ocrWith();
  const result = await new DocumentParserClient({ ocr, chunkChars: 2048 }).parse({ path: file, mimeType: "text/plain", sha256: sha(Buffer.from(text, "utf8")), sourceId: "s" });
  assert.deepEqual(result.extractor, { name: "plain-text", version: "1.0.0", parser: "local" });
  assert.equal(result.text, text);
  assert.ok(result.units.length > 1 && result.units.every((/** @type {any} */ unit) => unit.status === "extracted" && unit.unitType === "chunk"));
  // GB18030 as Excel writes a CSV on a Chinese Windows machine, and an empty file.
  const gb = Buffer.concat([Buffer.from("drug,dose\n"), Buffer.from([0xc0, 0xfb, 0xb7, 0xa5, 0xc9, 0xb3, 0xb0, 0xe0]), Buffer.from(",15mg\n")]);
  assert.equal((await new DocumentParserClient().parseBytes({ bytes: gb, filename: "剂量表.csv" })).text, "drug,dose\n利伐沙班,15mg\n");
  const empty = await new DocumentParserClient().parseBytes({ bytes: Buffer.alloc(0), filename: "empty.md" });
  assert.deepEqual([empty.text, empty.units[0].status, empty.summary], ["", "no_content", "The source contains no extractable text."]);
  assert.equal(asked.length, 0);
});

test("a name nobody listed is text when its bytes are; an e-book, a web page and RTF are the engine's whatever their bytes", async () => {
  const { ocr, asked } = ocrWith();
  const parser = new DocumentParserClient({ ocr });
  for (const filename of ["Makefile", "LICENSE", ".env", "notes.unknownext"]) {
    const text = `# ${filename}\nall: build\n`;
    assert.equal((await parser.parseBytes({ bytes: Buffer.from(text), filename })).text, text, filename);
  }
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x08, 0x00]);
  for (const filename of ["src.zip", "clip.ts", "noext"]) await assert.rejects(parser.parseBytes({ bytes: zip, filename }), { code: "source_format_unsupported", status: 415 });
  /** @type {string[]} */
  const engineAsked = [];
  const engine = async (/** @type {any} */ file) => { engineAsked.push(file.name); return { text: `# ${file.name}\u0000` }; };
  for (const filename of ["page.html", "letter.rtf", "book.epub", "book.mobi", "old.xls"]) {
    const result = await parser.parseBytes({ bytes: Buffer.from("<html><p>Results</p></html>"), filename, engine });
    assert.deepEqual([result.text, result.extractor.parser], [`# ${filename}`, "engine"], filename);
  }
  await assert.rejects(parser.parseBytes({ bytes: Buffer.from("<html></html>"), filename: "page.html" }), { code: "source_format_unsupported" });
  await assert.rejects(parser.parseBytes({ bytes: zip, filename: "broken.zip", engine: async () => { throw new Error("down"); } }), { code: "source_original_engine_failed", status: 502 });
  await assert.rejects(parser.parseBytes({ bytes: PDF, filename: "查房录音.m4a" }), { code: "source_format_unsupported", status: 415 });
  assert.deepEqual(engineAsked, ["page.html", "letter.rtf", "book.epub", "book.mobi", "old.xls"]);
  assert.equal(asked.length, 0, "the OCR is never sent what the engine or the local reader reads");
});

test("parse() reads the resolved file once, never through a link, checks its digest, and holds it to its reader's limit", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "evimed-parser-file-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const { ocr, asked } = ocrWith();
  const file = path.join(root, "论文.pdf");
  await writeFile(file, PDF);
  const result = await new DocumentParserClient({ ocr }).parse({ path: file, mimeType: "application/pdf", sha256: sha(PDF), sourceId: "src" });
  assert.equal(result.extractor.name, "deepseek-ocr");
  assert.equal(asked[0].name, "论文.pdf");
  const link = path.join(root, "linked.pdf");
  await symlink(file, link);
  await assert.rejects(new DocumentParserClient({ ocr }).parse({ path: link, sha256: sha(PDF) }), { code: "ELOOP" });
  await assert.rejects(new DocumentParserClient({ ocr }).parseBytes({ bytes: PDF, filename: "a.pdf", sha256: "0".repeat(64) }), { code: "source_changed", status: 409 });
  const small = new DocumentParserClient({ ocr, maxTextBytes: 1024, maxUploadBytes: 4096 });
  await writeFile(path.join(root, "server.log"), Buffer.alloc(2000, 0x61));
  await assert.rejects(small.parse({ path: path.join(root, "server.log"), sha256: sha(Buffer.alloc(2000, 0x61)) }), { code: "source_parser_input_too_large", status: 413 });
  await assert.rejects(small.parseBytes({ bytes: Buffer.alloc(5000), filename: "big.pdf" }), { code: "source_parser_payload_too_large", status: 413 });
  assert.equal(asked.length, 1);
});
