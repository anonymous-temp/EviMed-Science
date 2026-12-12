// DeepSeek's OCR tool as the control plane's document reader (2026-12-12), replacing the parser team's own parsing API.
//
// `POST /v1/tools/ocr` takes `multipart/form-data` with exactly two fields — `file` and `purpose` — and any other field is a
// 400. `text_recognition` reads a page as Markdown (headings, `<table>` HTML, LaTeX symbols) and drops figures; Word and
// PowerPoint files without pictures are read by direct extraction, which lost a whole page of a two-page DOCX when this was
// written (test/fixtures/deepseek-ocr/docx-text-recognition-lost-page.json), so a Word or PowerPoint file is only ever sent
// with `rich_layout_recognition`, which reads every page and prefixes each block with a layout token
// (`documentOcrText.mjs` takes those out). PDF, DOC, DOCX, PPT, PPTX and images are accepted, detected from the bytes.
//
// What DeepSeek states (api-docs.deepseek.com/guides/ocr and /zh-cn/guides/ocr, read 2026-12-12): at most 100 MiB (413) and
// 1,000 pages; the upload within 120 s with no pause over 30 s (408); 180 s in all from the start of the upload; at most 15
// recognitions in progress per account, counted apart from the chat models (429); 402 when the balance is spent. A
// recognition already under way answers 200, and a later failure arrives as a 200 whose body is `{error:{…}}`. Billing is
// ¥1.5 per 1,000 successfully recognised pages (`page_count`; $0.225 on the English page), and a failure or a timeout is
// not billed — but a client that disconnects does not cancel a recognition whose file was received: it runs to the end and
// is billed. So a request whose answer never arrived is booked as uncertain, never released.
//
// The key is the control plane's own DeepSeek key (`config.deepseekApiKey`); the runtime never reaches this endpoint and
// holds no key. A scan or a picture of a 虚拟临床研究 record is sent here only under its source's cloud permission
// (`VcrDataPlane#cloudBasis` before `createVcrScanReader`), under a neutral file name, for its text alone.
import { priceUsage } from "@evimed/domain";
import { GatewaySpendRefusal, reserveGatewaySpend } from "./gatewaySpend.mjs";
import { recordProviderRefusal } from "./providerRefusals.mjs";
import { HttpError } from "./security.mjs";
import { PROVIDER_REFUSAL_STATUSES } from "./usageLedger.mjs";

export const DEEPSEEK_OCR_PATH = "/v1/tools/ocr";
/** The account's balance: authenticated, no document, no pages — what the probe asks. */
export const DEEPSEEK_BALANCE_PATH = "/user/balance";
export const DEEPSEEK_OCR_PURPOSES = Object.freeze(["text_recognition", "rich_layout_recognition"]);
/** DeepSeek's own limits (413 and the page ceiling). */
export const DEEPSEEK_OCR_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const DEEPSEEK_OCR_MAX_PAGES = 1000;
/** Recognitions DeepSeek runs at once for one account; the process bound (`deepseekOcrConcurrency`) stays below it. */
export const DEEPSEEK_OCR_ACCOUNT_CONCURRENCY = 15;
/** The label a text read here is keyed by in the knowledge-base index (`extractorRevision`): DeepSeek names no model
 *  version, so the date it was adopted is the version, and a later change of reader moves it. */
export const DEEPSEEK_OCR_REVISION = "2026-12-12";
/** The tool's row in the reference price list (`metering.mjs`), billed per recognised page. */
export const DEEPSEEK_OCR_PRICE_TOOL = "deepseek-ocr";
/** A thousand pages of Markdown with tables is well under this; a larger answer is refused, not buffered. */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 5_000;
const PROBE_TTL_MS = 300_000;
const API_HOST = "api.deepseek.com";
/** What a picture is: one page. Everything else may be up to the ceiling, which is what is reserved before the answer
 *  says how many pages there were. */
const SINGLE_PAGE_FORMATS = Object.freeze(new Set(["jpg", "jpeg", "png", "bmp", "gif", "webp", "tif", "tiff"]));

/** How a recognition ended, for the operator's metrics; a closed list so the label set stays closed. */
export const DEEPSEEK_OCR_OUTCOMES = Object.freeze([
  "ok", "empty", "unconfigured", "too_large", "budget", "unrecordable", "canceled", "document_refused", "auth_failed",
  "insufficient_balance", "upload_too_slow", "rate_limited", "timeout", "rejected", "upstream_error", "unavailable", "response_invalid",
]);

/** @param {number} status @param {string} code @param {string} message @param {string} outcome */
function ocrError(status, code, message, outcome) {
  return Object.assign(new HttpError(status, code, message), { outcome });
}

/**
 * How a non-200 answer is treated: its code (`source_parser_*`, the document reader's vocabulary, whichever reader stands
 * behind it) and its outcome. None is retried here; the ingestion queue and the frontier's rounds retry with their own backoff.
 * @param {number} status
 */
function failureOf(status) {
  // The form is always the two fields DeepSeek asks for, so a 400 is the file it could not process.
  if (status === 400) return ocrError(422, "source_parser_document_unreadable", "The OCR service could not process this file.", "document_refused");
  if (status === 401 || status === 403) return ocrError(502, "source_parser_auth_failed", "The OCR service refused this deployment's DeepSeek key.", "auth_failed");
  if (status === 402) return ocrError(503, "source_parser_quota_exhausted", "The DeepSeek account's balance is spent.", "insufficient_balance");
  if (status === 408) return ocrError(503, "source_parser_timeout", "The upload to the OCR service was too slow.", "upload_too_slow");
  if (status === 413) return ocrError(413, "source_parser_payload_too_large", "The document exceeds the OCR service's limits.", "too_large");
  if (status === 429) return ocrError(503, "source_parser_rate_limited", "The DeepSeek account has as many recognitions running as it may.", "rate_limited");
  if (status === 503) return ocrError(503, "source_parser_unavailable", "The OCR service is busy.", "unavailable");
  if (status === 504) return ocrError(503, "source_parser_timeout", "The OCR service did not finish in its time.", "timeout");
  if (status >= 500) return ocrError(502, "source_parser_upstream_error", `The OCR service failed with HTTP ${status}.`, "upstream_error");
  return ocrError(502, "source_parser_rejected", `The OCR service rejected the request with HTTP ${status}.`, "rejected");
}

/** Abort a pending read when the signal ends, including on injected transports that ignore it. */
async function abortable(operation, signal) {
  signal.throwIfAborted();
  let listener;
  const canceled = new Promise((_, reject) => {
    listener = () => reject(signal.reason);
    signal.addEventListener("abort", listener, { once: true });
  });
  try { return await Promise.race([operation(), canceled]); }
  finally { signal.removeEventListener("abort", listener); }
}

/** The body as UTF-8, refused past `limit` without buffering the rest. @param {Response} response @param {number} limit @param {AbortSignal} signal */
async function boundedText(response, limit, signal) {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > limit) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(() => reader.read(), signal);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) return null;
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally { void reader.cancel().catch(() => {}); }
}

/**
 * The pages of a well-formed answer, or null: `pages` a list of `{index, text, finish_reason}` with indices 0, 1, 2 … and
 * `page_count` its length, as the guide states.
 * @param {any} payload @returns {{ index: number, text: string, finishReason: string }[] | null}
 */
function answerPages(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.pages)) return null;
  if (!Number.isSafeInteger(payload.page_count) || payload.page_count !== payload.pages.length) return null;
  const pages = [];
  for (const [position, page] of payload.pages.entries()) {
    if (!page || typeof page !== "object" || page.index !== position || typeof page.text !== "string") return null;
    pages.push({ index: position, text: page.text, finishReason: String(page.finish_reason ?? "") });
  }
  return pages;
}

/**
 * A process-wide bound on recognitions in flight, below DeepSeek's per-account 15: one account may serve more than this
 * deployment (a lab, a developer's box), and a 429 costs the document its turn. Waiting is FIFO and ends with the caller's
 * signal; a recognition holds its slot only until its own deadline.
 */
class Slots {
  /** @param {number} limit */
  constructor(limit) {
    this.limit = limit;
    this.inFlight = 0;
    /** @type {Array<{ resolve: () => void, reject: (reason: unknown) => void }>} */
    this.waiting = [];
    this.waited = 0;
  }

  /** @param {AbortSignal | undefined} signal */
  async acquire(signal) {
    signal?.throwIfAborted();
    if (this.inFlight < this.limit) { this.inFlight += 1; return; }
    this.waited += 1;
    await new Promise((resolve, reject) => {
      const entry = { resolve: () => { signal?.removeEventListener("abort", onAbort); resolve(undefined); }, reject };
      const onAbort = () => {
        const at = this.waiting.indexOf(entry);
        if (at !== -1) this.waiting.splice(at, 1);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(entry);
    });
  }

  release() {
    const next = this.waiting.shift();
    // The slot passes straight to the next waiter, so `inFlight` does not move.
    if (next) next.resolve();
    else this.inFlight = Math.max(0, this.inFlight - 1);
  }
}

/**
 * @param {any} config `deepseekApiKey`, `deepseekBaseUrl`, `deepseekOcrConcurrency`, `deepseekOcrTimeoutMs`
 * @param {{ fetchImpl?: typeof fetch, usageLedger?: any, now?: () => number }} [options]
 */
export function createDeepSeekOcr(config, { fetchImpl = fetch, usageLedger = null, now = Date.now } = {}) {
  const key = String(config.deepseekApiKey ?? "").trim();
  const base = String(config.deepseekBaseUrl ?? "").trim().replace(/\/+$/, "") || `https://${API_HOST}`;
  const timeoutMs = Number(config.deepseekOcrTimeoutMs) || 190_000;
  const slots = new Slots(Math.min(DEEPSEEK_OCR_ACCOUNT_CONCURRENCY - 1, Math.max(1, Number(config.deepseekOcrConcurrency) || 8)));
  /** @type {Record<string, number>} */
  const outcomes = Object.fromEntries(DEEPSEEK_OCR_OUTCOMES.map((name) => [name, 0]));
  const totals = { pages: 0, unmetered: 0 };
  /** @type {{ at: number, result: { auth: "ok" | "rejected" | "unknown", balance: "available" | "insufficient" | "unknown" } } | null} */
  let probed = null;
  /** @type {string | null} */
  let lastFailure = null;

  /** @param {string} outcome */
  const count = (outcome) => { outcomes[outcome] = (outcomes[outcome] ?? 0) + 1; };

  /**
   * Recognise one file. `spend` names who pays — `{ caller, purpose }` as `reserveGatewaySpend` takes them; without it the
   * recognition is not metered (counted as `unmetered`), which is the case only for a caller with no account behind it.
   * @param {{ bytes: Uint8Array, filename: string, format: string, mediaType?: string, purpose: string,
   *   spend?: { caller: any, purpose: string } | null, signal?: AbortSignal }} request
   * @returns {Promise<{ purpose: string, pageCount: number, pages: { index: number, text: string, finishReason: string }[], requestId: string | null }>}
   */
  async function recognize({ bytes, filename, format, mediaType = "application/octet-stream", purpose, spend = null, signal }) {
    try {
      if (!DEEPSEEK_OCR_PURPOSES.includes(purpose)) throw new TypeError(`Unknown OCR purpose ${JSON.stringify(purpose)}.`);
      if (!key) throw ocrError(503, "source_parser_unconfigured", "Document OCR needs the deployment's DeepSeek key.", "unconfigured");
      if (bytes.byteLength > DEEPSEEK_OCR_MAX_UPLOAD_BYTES) throw ocrError(413, "source_parser_payload_too_large", "The document exceeds the OCR service's 100 MiB limit.", "too_large");
      try {
        await slots.acquire(signal);
      } catch (error) {
        throw Object.assign(ocrError(409, "source_parser_canceled", "Document parsing was canceled.", "canceled"), { cause: error });
      }
      try {
        return await send({ bytes, filename, format, mediaType, purpose, spend, signal });
      } finally { slots.release(); }
    } catch (error) {
      const outcome = /** @type {any} */ (error)?.outcome;
      if (typeof outcome === "string") {
        count(outcome);
        if (outcome !== "canceled") lastFailure = /** @type {any} */ (error).code ?? null;
      }
      throw error;
    }
  }

  /** @param {{ bytes: Uint8Array, filename: string, format: string, mediaType: string, purpose: string, spend: { caller: any, purpose: string } | null, signal?: AbortSignal }} request */
  async function send({ bytes, filename, format, mediaType, purpose, spend, signal: callerSignal }) {
    const estimatePages = SINGLE_PAGE_FORMATS.has(format) ? 1 : DEEPSEEK_OCR_MAX_PAGES;
    // Billed per page around the clock: no night rate applies to a tool request (`peak` is read only for model rows).
    const estimate = priceUsage({ resourceType: "tool-request", tool: DEEPSEEK_OCR_PRICE_TOOL, requests: estimatePages, peak: true });
    let reservation = null;
    if (spend?.caller) {
      try {
        reservation = await reserveGatewaySpend({
          config, usageLedger, caller: spend.caller, purpose: spend.purpose, model: DEEPSEEK_OCR_PRICE_TOOL, estimatedCost: estimate.cost,
          fingerprint: { tool: DEEPSEEK_OCR_PRICE_TOOL, purpose, format, bytes: bytes.byteLength },
        });
      } catch (error) {
        if (!(error instanceof GatewaySpendRefusal)) throw error;
        throw error.reason === "budget"
          ? ocrError(402, "source_parser_budget_exceeded", `Document OCR was not started: ${error.message}`, "budget")
          : ocrError(503, "source_parser_spend_unrecordable", `Document OCR was not started: ${error.message}`, "unrecordable");
      }
    } else {
      totals.unmetered += 1;
    }
    /** @param {(ledger: any) => Promise<unknown>} write */
    const close = (write) => (reservation ? write(usageLedger).catch(() => { /* the reconciliation sweep books what this could not */ }) : undefined);
    const userId = spend?.caller?.userId;
    if (callerSignal?.aborted) {
      await close((ledger) => ledger.release(userId, reservation.id, "client_canceled"));
      throw ocrError(409, "source_parser_canceled", "Document parsing was canceled.", "canceled");
    }
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline;
    let response;
    try {
      const form = new FormData();
      form.append("file", new Blob([/** @type {any} */ (bytes)], { type: mediaType }), filename);
      form.append("purpose", purpose);
      response = await abortable(() => fetchImpl(`${base}${DEEPSEEK_OCR_PATH}`, {
        method: "POST",
        headers: { accept: "application/json", authorization: `Bearer ${key}` },
        body: form,
        redirect: "error",
        signal,
      }), signal);
    } catch {
      // Sent, and no answer: a recognition whose file was received runs on and is billed, so it may be.
      await close((ledger) => ledger.markUncertain(userId, reservation.id, "provider_response_incomplete", { estimatedCost: estimate.cost }));
      if (callerSignal?.aborted) throw ocrError(409, "source_parser_canceled", "Document parsing was canceled.", "canceled");
      if (deadline.aborted) throw ocrError(503, "source_parser_timeout", "Document OCR did not answer in time.", "timeout");
      throw ocrError(503, "source_parser_unavailable", "The OCR service could not be reached.", "unavailable");
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      recordProviderRefusal("deepseek", response.status);
      // DeepSeek bills recognised pages only: an error answer releases its reservation, whatever the status.
      const code = PROVIDER_REFUSAL_STATUSES.includes(response.status) ? `provider_refused_${response.status}` : `provider_failed_${response.status}`;
      await close((ledger) => ledger.release(userId, reservation.id, code));
      throw failureOf(response.status);
    }
    let text;
    try {
      text = await boundedText(response, MAX_RESPONSE_BYTES, signal);
    } catch {
      await close((ledger) => ledger.markUncertain(userId, reservation.id, "provider_response_incomplete", { estimatedCost: estimate.cost }));
      if (callerSignal?.aborted) throw ocrError(409, "source_parser_canceled", "Document parsing was canceled.", "canceled");
      throw ocrError(503, "source_parser_timeout", "Document OCR's answer did not arrive in time.", "timeout");
    }
    /** @type {any} */
    let payload = null;
    try { payload = text == null ? null : JSON.parse(text); } catch { payload = null; }
    // A recognition that failed after it began: a 200 carrying DeepSeek's error, which is not billed.
    if (payload && typeof payload === "object" && payload.error && typeof payload.error === "object") {
      await close((ledger) => ledger.release(userId, reservation.id, "provider_failed_200"));
      const type = String(payload.error.type ?? payload.error.code ?? "");
      throw type.includes("timeout")
        ? ocrError(503, "source_parser_timeout", "The OCR service did not finish in its time.", "timeout")
        : ocrError(502, "source_parser_upstream_error", "The OCR service failed during recognition.", "upstream_error");
    }
    const pages = answerPages(payload);
    if (!pages) {
      // A 200 that cannot be read may still have been billed.
      await close((ledger) => ledger.markUncertain(userId, reservation.id, "response_usage_missing", { estimatedCost: estimate.cost }));
      throw ocrError(502, "source_parser_response_invalid", "The OCR service returned an unusable answer.", "response_invalid");
    }
    const actual = priceUsage({ resourceType: "tool-request", tool: DEEPSEEK_OCR_PRICE_TOOL, requests: pages.length, peak: true });
    await close((ledger) => ledger.settleModel(userId, reservation.id, {
      usage: { cacheHitTokens: 0, cacheMissTokens: 0, completionTokens: 0 }, actualCost: actual.cost, priced: actual.priced,
    }));
    totals.pages += pages.length;
    count(pages.some((page) => page.text.trim()) ? "ok" : "empty");
    lastFailure = null;
    return { purpose, pageCount: pages.length, pages, requestId: typeof payload.id === "string" ? payload.id.slice(0, 80) : null };
  }

  /**
   * Whether the key is accepted and the balance can pay, asked of `GET /user/balance` — no document and no page, so no
   * charge. Cached for a few minutes; the amounts are never kept or shown.
   * @returns {Promise<{ auth: "ok" | "rejected" | "unknown", balance: "available" | "insufficient" | "unknown" }>}
   */
  async function probe() {
    if (!key) return { auth: "unknown", balance: "unknown" };
    if (probed && now() - probed.at < PROBE_TTL_MS) return probed.result;
    /** @type {{ auth: "ok" | "rejected" | "unknown", balance: "available" | "insufficient" | "unknown" }} */
    let result = { auth: "unknown", balance: "unknown" };
    try {
      const response = await fetchImpl(`${base}${DEEPSEEK_BALANCE_PATH}`, {
        headers: { accept: "application/json", authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (response.status === 401 || response.status === 403) {
        void response.body?.cancel().catch(() => {});
        result = { auth: "rejected", balance: "unknown" };
      } else if (response.ok) {
        const body = await boundedText(response, 64 * 1024, AbortSignal.timeout(PROBE_TIMEOUT_MS));
        /** @type {any} */
        let answer = null;
        try { answer = body == null ? null : JSON.parse(body); } catch { answer = null; }
        result = { auth: "ok", balance: answer?.is_available === true ? "available" : answer?.is_available === false ? "insufficient" : "unknown" };
      } else {
        void response.body?.cancel().catch(() => {});
      }
      probed = { at: now(), result };
    } catch { /* unreachable: the state stays unknown */ }
    return result;
  }

  return {
    /** Whether anything can be recognised: a key to ask with. */
    get enabled() { return Boolean(key); },
    recognize,
    probe,
    /** What an operator reads; never a secret. */
    status() {
      return {
        configured: Boolean(key),
        concurrency: { limit: slots.limit, inFlight: slots.inFlight, waiting: slots.waiting.length },
        timeoutMs,
        lastFailure,
      };
    },
    /** Counters for the operator's metrics endpoint. */
    stats() {
      return { outcomes: { ...outcomes }, pages: totals.pages, unmetered: totals.unmetered, waited: slots.waited, inFlight: slots.inFlight, waiting: slots.waiting.length };
    },
  };
}

/**
 * The OCR client's counters as metric families (principle 15): every recognition by how it ended, the pages recognised,
 * the recognitions no account paid for, and how often the concurrency bound made one wait.
 * @param {ReturnType<ReturnType<typeof createDeepSeekOcr>["stats"]> | null | undefined} stats
 * @returns {Array<{ name: string, help: string, type: "counter" | "gauge", series: Array<{ value: number, labels: Record<string, string> }> }>}
 */
export function deepseekOcrMetricFamilies(stats) {
  if (!stats) return [];
  return [
    {
      name: "open_science_document_ocr_requests_total",
      help: "Document recognitions sent to DeepSeek's OCR tool, by how they ended. ok and empty are billed by page; a failure is not.",
      type: "counter",
      series: DEEPSEEK_OCR_OUTCOMES.map((outcome) => ({ value: stats.outcomes[outcome] ?? 0, labels: { outcome } })),
    },
    { name: "open_science_document_ocr_pages_total", help: "Pages DeepSeek's OCR tool recognised (what it bills).", type: "counter", series: [{ value: stats.pages, labels: {} }] },
    { name: "open_science_document_ocr_unmetered_total", help: "Recognitions sent with no account to book them to.", type: "counter", series: [{ value: stats.unmetered, labels: {} }] },
    { name: "open_science_document_ocr_waited_total", help: "Recognitions that waited for one of the process's OCR slots (OPEN_SCIENCE_DEEPSEEK_OCR_CONCURRENCY).", type: "counter", series: [{ value: stats.waited, labels: {} }] },
    {
      name: "open_science_document_ocr_slots",
      help: "Document recognitions in flight and waiting for a slot.",
      type: "gauge",
      series: [{ value: stats.inFlight, labels: { state: "in_flight" } }, { value: stats.waiting, labels: { state: "waiting" } }],
    },
  ];
}
