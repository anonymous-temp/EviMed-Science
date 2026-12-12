// DeepSeek's OCR and the document's metadata call as a test app sees them: the real clients, over answers shaped as the ones
// recorded from the live API on 2026-12-12 (fixtures/deepseek-ocr), built from pages a test names. Handed to the app as
// `documentOcr` / `documentMetadata`, so the app itself holds no DeepSeek key and nothing else of it reaches for DeepSeek.
import { createDeepSeekOcr } from "../../src/deepseekOcr.mjs";
import { createDocumentMetadataWriter } from "../../src/documentMetadata.mjs";

/** An OCR answer of these pages. @param {string[]} pages */
export function ocrAnswer(pages) {
  return new Response(JSON.stringify({
    id: "ocr-test", object: "ocr.result", created: 1797042043, purpose: "text_recognition", page_count: pages.length,
    pages: pages.map((text, index) => ({ index, text, finish_reason: "stop" })), usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  }), { status: 200, headers: { "content-type": "application/json" } });
}

/**
 * The OCR client over a fetch standing in for `POST /v1/tools/ocr`: the pages `pagesFor` gives for the uploaded file, every
 * request recorded in `seen`.
 * @param {(file: { name: string, purpose: string }) => string[] | Response} pagesFor
 */
export function testDocumentOcr(pagesFor) {
  /** @type {Array<{ url: string, name: string, purpose: string, authorization: string }>} */
  const seen = [];
  const fetchImpl = /** @type {any} */ (async (/** @type {any} */ url, /** @type {any} */ init) => {
    const file = /** @type {File} */ (init.body.get("file"));
    const entry = { url: String(url), name: file.name, purpose: String(init.body.get("purpose")), authorization: String(init.headers?.authorization ?? "") };
    seen.push(entry);
    const answer = pagesFor(entry);
    return answer instanceof Response ? answer : ocrAnswer(answer);
  });
  return { ocr: createDeepSeekOcr({ deepseekApiKey: "sk-test-only", deepseekBaseUrl: "https://api.deepseek.test" }, { fetchImpl }), seen };
}

/**
 * The metadata writer over a model standing in for the deepseek-flash call: the metadata `metadataFor` gives for the excerpt
 * it was sent, every call recorded in `calls`.
 * @param {(excerpt: string) => Record<string, unknown> | null} metadataFor
 */
export function testDocumentMetadata(metadataFor) {
  /** @type {any[]} */
  const calls = [];
  const callModel = async (/** @type {any} */ _deps, /** @type {any} */ call) => {
    calls.push(call);
    const content = JSON.stringify(metadataFor(String(call.body.messages.at(-1).content)) ?? {});
    return { choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }] };
  };
  return Object.assign(createDocumentMetadataWriter({ config: { deepseekApiKey: "sk-test-only" }, callModel }), { calls });
}
