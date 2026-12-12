// DeepSeek's OCR tool as the control plane's document reader (deepseekOcr.mjs): the request it sends, how each answer
// ends, who pays and when, and the process's bound on recognitions in flight. Answers are the ones recorded from the live
// API on 2026-12-12 (fixtures/deepseek-ocr), replayed through an injected fetch; the statuses are the guide's.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { REFERENCE_PRICE_LIST } from "@evimed/domain";
import { DEEPSEEK_OCR_OUTCOMES, createDeepSeekOcr, deepseekOcrMetricFamilies } from "../src/deepseekOcr.mjs";

const KEY = "sk-ocr-test-0000";
const BASE = "https://api.deepseek.test";
const PDF = Buffer.from("%PDF-1.4\n% synthetic\n");
const recorded = async (/** @type {string} */ name) => readFile(new URL(`./fixtures/deepseek-ocr/${name}`, import.meta.url), "utf8");

/** A ledger that records what was asked of it. */
function ledger() {
  /** @type {any[]} */
  const calls = [];
  return {
    calls,
    async reserveModel(/** @type {any} */ input) { calls.push(["reserve", input]); return { id: `r${calls.length}` }; },
    async settleModel(/** @type {string} */ userId, /** @type {string} */ id, /** @type {any} */ input) { calls.push(["settle", userId, id, input]); },
    async release(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string} */ code) { calls.push(["release", userId, id, code]); },
    async markUncertain(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string} */ code, /** @type {any} */ extra) { calls.push(["uncertain", userId, id, code, extra]); },
  };
}

/** @param {(url: string, init: any) => Promise<Response>} answer */
function transport(answer) {
  /** @type {Array<{ url: string, init: any }>} */
  const seen = [];
  const fetchImpl = /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => { seen.push({ url, init }); return answer(url, init); });
  return { seen, fetchImpl };
}

const json = (/** @type {number} */ status, /** @type {string} */ body) => new Response(body, { status, headers: { "content-type": "application/json" } });
const caller = { userId: "u1", projectId: "p1", runId: null };
const config = (/** @type {Record<string, unknown>} */ extra = {}) => ({ deepseekApiKey: KEY, deepseekBaseUrl: BASE, ...extra });

test("a recognition is one multipart POST of exactly the file and the purpose, with the deployment's key", async () => {
  const body = await recorded("pdf-text-recognition.json");
  const { seen, fetchImpl } = transport(async () => json(200, body));
  const ocr = createDeepSeekOcr(config(), { fetchImpl });
  const answer = await ocr.recognize({ bytes: PDF, filename: "指南.pdf", format: "pdf", mediaType: "application/pdf", purpose: "text_recognition" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${BASE}/v1/tools/ocr`);
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.equal("content-type" in seen[0].init.headers, false, "the multipart boundary is the body's to set");
  // Serialised the way it goes on the wire, and read back as the server reads it.
  const form = await new Response(seen[0].init.body).formData();
  assert.deepEqual([...form.keys()].sort(), ["file", "purpose"], "any other field is a 400");
  assert.equal(form.get("purpose"), "text_recognition");
  const file = /** @type {File} */ (form.get("file"));
  assert.equal(file.name, "指南.pdf");
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), PDF);
  assert.equal(answer.pageCount, 2);
  assert.deepEqual(answer.pages.map((page) => [page.index, page.finishReason]), [[0, "stop"], [1, "stop"]]);
  assert.match(answer.pages[1].text, /^## 讨论/u);
  assert.equal(answer.requestId, "ocr-524106cd-4a7a-4771-870c-dc27e5cbe0ce");
  assert.equal(ocr.stats().outcomes.ok, 1);
  assert.equal(ocr.stats().unmetered, 1, "a call that names no payer is counted as such");
});

test("the account pays for the pages DeepSeek recognised: reserved on the ceiling, settled on page_count", async () => {
  const book = ledger();
  const { fetchImpl } = transport(async () => json(200, await recorded("pdf-text-recognition.json")));
  const ocr = createDeepSeekOcr(config(), { fetchImpl, usageLedger: book });
  await ocr.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "source-understanding" } });
  const [reserve, settle] = book.calls;
  assert.equal(reserve[0], "reserve");
  assert.deepEqual([reserve[1].userId, reserve[1].projectId, reserve[1].runId, reserve[1].purpose, reserve[1].model], ["u1", "p1", null, "source-understanding", "deepseek-ocr"]);
  assert.equal(reserve[1].priceVersion, REFERENCE_PRICE_LIST.version);
  assert.equal(reserve[1].estimatedCost, 1.5, "a document may have up to 1,000 pages until the answer says how many");
  assert.deepEqual(settle.slice(0, 3), ["settle", "u1", "r1"]);
  assert.deepEqual([settle[3].actualCost, settle[3].priced], [0.003, true], "two pages at ¥1.5 per thousand");
  assert.equal(ocr.stats().pages, 2);

  // A picture is one page, and is reserved as one.
  const png = createDeepSeekOcr(config(), { fetchImpl: transport(async () => json(200, await recorded("png-text-recognition.json"))).fetchImpl, usageLedger: book });
  await png.recognize({ bytes: Buffer.from("png"), filename: "a.png", format: "png", purpose: "text_recognition", spend: { caller, purpose: "web-search" } });
  assert.equal(book.calls[2][1].estimatedCost, 0.0015);
  assert.equal(book.calls[2][1].purpose, "web-search");
});

test("each refusal ends with its own code and outcome, is not billed, and is not retried here", async () => {
  for (const [status, code, outcome] of /** @type {const} */ ([
    [400, "source_parser_document_unreadable", "document_refused"],
    [401, "source_parser_auth_failed", "auth_failed"],
    [402, "source_parser_quota_exhausted", "insufficient_balance"],
    [408, "source_parser_timeout", "upload_too_slow"],
    [413, "source_parser_payload_too_large", "too_large"],
    [429, "source_parser_rate_limited", "rate_limited"],
    [500, "source_parser_upstream_error", "upstream_error"],
    [503, "source_parser_unavailable", "unavailable"],
    [504, "source_parser_timeout", "timeout"],
    [418, "source_parser_rejected", "rejected"],
  ])) {
    const book = ledger();
    const { seen, fetchImpl } = transport(async () => json(status, JSON.stringify({ error: { message: "masked ****0000", type: "x" } })));
    const ocr = createDeepSeekOcr(config(), { fetchImpl, usageLedger: book });
    await assert.rejects(ocr.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "source-understanding" } }),
      (error) => error.code === code && !String(error.message).includes("****"), String(status));
    assert.equal(seen.length, 1, `${status}: one request`);
    assert.equal(book.calls.at(-1)[0], "release", `${status}: released`);
    assert.equal(ocr.stats().outcomes[outcome], 1, `${status}: ${outcome}`);
    assert.equal(ocr.status().lastFailure, code);
  }
});

test("a recognition that failed after it began is a 200 carrying DeepSeek's error: released, and named", async () => {
  const book = ledger();
  const { fetchImpl } = transport(async () => json(200, JSON.stringify({ error: { message: "timed out", type: "gateway_timeout_error" } })));
  const ocr = createDeepSeekOcr(config(), { fetchImpl, usageLedger: book });
  await assert.rejects(ocr.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "web-search" } }),
    { code: "source_parser_timeout" });
  assert.deepEqual(book.calls.at(-1).slice(0, 4), ["release", "u1", "r1", "provider_failed_200"]);
});

test("an answer that cannot be read may still have been billed: booked as uncertain, never released", async () => {
  for (const body of ["<html>proxy</html>", JSON.stringify({ object: "ocr.result", page_count: 3, pages: [{ index: 0, text: "x" }] }),
    JSON.stringify({ page_count: 2, pages: [{ index: 1, text: "a" }, { index: 0, text: "b" }] })]) {
    const book = ledger();
    const ocr = createDeepSeekOcr(config(), { fetchImpl: transport(async () => json(200, body)).fetchImpl, usageLedger: book });
    await assert.rejects(ocr.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "web-search" } }),
      { code: "source_parser_response_invalid" });
    assert.deepEqual(book.calls.at(-1).slice(0, 4), ["uncertain", "u1", "r1", "response_usage_missing"]);
  }
});

test("a caller that hangs up after the upload is a cancellation, booked as uncertain: DeepSeek finishes and bills it", async () => {
  const book = ledger();
  const controller = new AbortController();
  const { fetchImpl } = transport(async (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))));
  const ocr = createDeepSeekOcr(config(), { fetchImpl, usageLedger: book });
  const pending = ocr.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "web-search" }, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(pending, { code: "source_parser_canceled" });
  assert.deepEqual(book.calls.at(-1).slice(0, 4), ["uncertain", "u1", "r1", "provider_response_incomplete"]);
  assert.equal(ocr.stats().outcomes.canceled, 1);

  // Its own deadline is a timeout, booked the same way. (The deadline's timer does not hold the process open — a server's
  // sockets do — so the test holds it while it waits.)
  const hold = setTimeout(() => {}, 5_000);
  const late = createDeepSeekOcr(config({ deepseekOcrTimeoutMs: 30 }), { fetchImpl, usageLedger: book });
  await assert.rejects(late.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "web-search" } }),
    { code: "source_parser_timeout" });
  clearTimeout(hold);
  assert.equal(book.calls.at(-1)[0], "uncertain");
});

test("a spent cap or an unrecordable spend stops the recognition before a byte is sent", async () => {
  const { seen, fetchImpl } = transport(async () => json(200, "{}"));
  for (const [error, code] of [[Object.assign(new Error("cap"), { code: "usage_budget_exceeded" }), "source_parser_budget_exceeded"],
    [new Error("database down"), "source_parser_spend_unrecordable"]]) {
    const refusing = { async reserveModel() { throw error; } };
    const ocr = createDeepSeekOcr(config(), { fetchImpl, usageLedger: refusing });
    await assert.rejects(ocr.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "web-search" } }), { code });
  }
  // With the ledger required and absent, nothing is sent either.
  const required = createDeepSeekOcr(config({ requireDurableUsageLedger: true }), { fetchImpl });
  await assert.rejects(required.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition", spend: { caller, purpose: "web-search" } }),
    { code: "source_parser_spend_unrecordable" });
  assert.equal(seen.length, 0);
});

test("no key, a file over 100 MiB and an unknown purpose are refused without a request", async () => {
  const { seen, fetchImpl } = transport(async () => json(200, "{}"));
  const keyless = createDeepSeekOcr({ deepseekApiKey: "" }, { fetchImpl });
  assert.equal(keyless.enabled, false);
  await assert.rejects(keyless.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "text_recognition" }), (error) => error.code === "source_parser_unconfigured" && error.status === 503);
  const ocr = createDeepSeekOcr(config(), { fetchImpl });
  await assert.rejects(ocr.recognize({ bytes: new Uint8Array(100 * 1024 * 1024 + 1), filename: "a.pdf", format: "pdf", purpose: "text_recognition" }), { code: "source_parser_payload_too_large" });
  await assert.rejects(ocr.recognize({ bytes: PDF, filename: "a.pdf", format: "pdf", purpose: "layout" }), TypeError);
  assert.equal(seen.length, 0);
});

test("recognitions in flight never exceed the process bound; the next waits in order and a waiter can leave", async () => {
  /** @type {Array<() => void>} */
  const open = [];
  let inFlight = 0;
  let most = 0;
  const body = await recorded("png-text-recognition.json");
  const { fetchImpl } = transport(async () => {
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise((resolve) => open.push(() => resolve(undefined)));
    inFlight -= 1;
    return json(200, body);
  });
  const ocr = createDeepSeekOcr(config({ deepseekOcrConcurrency: 2 }), { fetchImpl });
  const ask = (/** @type {AbortSignal | undefined} */ signal) => ocr.recognize({ bytes: Buffer.from("png"), filename: "a.png", format: "png", purpose: "text_recognition", signal });
  const leaving = new AbortController();
  const all = [ask(), ask(), ask(leaving.signal), ask()];
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([open.length, ocr.status().concurrency.inFlight, ocr.status().concurrency.waiting], [2, 2, 2]);
  leaving.abort();
  await assert.rejects(all[2], { code: "source_parser_canceled" });
  while (open.length || inFlight) {
    open.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await Promise.all([all[0], all[1], all[3]]);
  assert.equal(most, 2);
  assert.equal(ocr.stats().waited, 2);
  assert.equal(ocr.status().concurrency.inFlight, 0);
  // The bound stays below DeepSeek's 15 whatever is configured.
  assert.equal(createDeepSeekOcr(config({ deepseekOcrConcurrency: 99 }), { fetchImpl }).status().concurrency.limit, 14);
});

test("the probe asks the balance, which reads no document and costs nothing, and keeps no amount", async () => {
  for (const [answer, expected] of /** @type {const} */ ([
    [json(200, JSON.stringify({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "110.00" }] })), { auth: "ok", balance: "available" }],
    [json(200, JSON.stringify({ is_available: false, balance_infos: [] })), { auth: "ok", balance: "insufficient" }],
    [json(401, "{}"), { auth: "rejected", balance: "unknown" }],
    [json(503, "{}"), { auth: "unknown", balance: "unknown" }],
  ])) {
    const { seen, fetchImpl } = transport(async () => answer);
    const ocr = createDeepSeekOcr(config(), { fetchImpl });
    assert.deepEqual(await ocr.probe(), expected);
    assert.equal(seen[0].url, `${BASE}/user/balance`);
    assert.equal(seen[0].init.headers.authorization, `Bearer ${KEY}`);
    assert.equal(JSON.stringify(ocr.status()).includes("110"), false);
  }
  assert.deepEqual(await createDeepSeekOcr({}, { fetchImpl: transport(async () => json(200, "{}")).fetchImpl }).probe(), { auth: "unknown", balance: "unknown" });
});

test("the metric families cover every outcome, and nothing else", () => {
  const ocr = createDeepSeekOcr(config(), { fetchImpl: /** @type {any} */ (async () => json(200, "{}")) });
  const families = deepseekOcrMetricFamilies(ocr.stats());
  const requests = families.find((family) => family.name === "open_science_document_ocr_requests_total");
  assert.deepEqual(requests?.series.map((row) => row.labels.outcome), [...DEEPSEEK_OCR_OUTCOMES]);
  assert.deepEqual(deepseekOcrMetricFamilies(null), []);
});
