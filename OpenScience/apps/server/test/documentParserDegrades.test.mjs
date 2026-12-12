/**
 * F-SRV2-4 (document parsing degrades, 2026-12-11): the in-house parsing API rejected this deployment's credential. While it does, a PDF or
 * Office file is read locally (labelled as such), the API is not asked again for every file (a circuit breaker with a bounded re-probe), and
 * every path of one source ends readable or in a named failure — none waits without a bound.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { DocumentParserClient } from "../src/documentParserClient.mjs";
import { PARSER_BREAKER_CODES, ParserBreaker } from "../src/documentParserBreaker.mjs";

/** A small deterministic PRNG (mulberry32): a failing case is replayed from its seed. @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PDF = Buffer.from("%PDF-1.4\n% a synthetic document\n");
const DOCX = Buffer.from("PK\u0003\u0004 a synthetic word file");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const envelope = (/** @type {number} */ code, /** @type {any} */ data) => JSON.stringify({ code, message: code === 200 ? "success" : "error", uuid: "u", timestamp: 1, elapsed_ms: 1, data });

/** The service as a function of the status a test scripts for it. */
function serviceAnswering(/** @type {(call: number) => { status: number, errorCode?: string }} */ script) {
  let calls = 0;
  return {
    calls: () => calls,
    fetchImpl: /** @type {any} */ (async () => {
      calls += 1;
      const answer = script(calls);
      const body = answer.status === 200 ? envelope(200, { content: "parsed by the service" }) : envelope(answer.status, { error_code: answer.errorCode ?? "x" });
      return new Response(body, { status: answer.status, headers: { "content-type": "application/json" } });
    }),
  };
}

test("F-SRV2-4 property: the breaker asks the service at most once per window while it refuses, and looks again within a bounded time", () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = prng(seed);
    const openMs = 1_000 + Math.floor(next() * 600_000);
    const maxMs = openMs * (1 + Math.floor(next() * 12));
    const breaker = new ParserBreaker({ openMs, maxMs, probeLeaseMs: openMs + 10 });
    const healsAt = next() < 0.3 ? Infinity : Math.floor(next() * openMs * 40);
    let now = 0;
    let lastAsked = -Infinity;
    let askedWhileRefused = 0;
    let healedAndAsked = false;
    let previousGap = 0;
    for (let step = 0; step < 400; step += 1) {
      now += Math.floor(next() * openMs * 0.4);
      const gate = breaker.admit(now);
      if (gate === "skip") continue;
      const healed = now >= healsAt;
      if (!healed && lastAsked > -Infinity && breaker.refusal) {
        // Two questions to a refusing service are at least one window apart — and the window only grows, to its bound.
        assert.ok(now - lastAsked >= Math.min(previousGap, openMs), `seed ${seed} step ${step}: asked again inside the window`);
      }
      if (lastAsked > -Infinity) previousGap = now - lastAsked;
      lastAsked = now;
      if (healed) { breaker.success(); healedAndAsked = true; assert.equal(breaker.admit(now), "call", `seed ${seed}: a healed service is asked on every file`); }
      else { askedWhileRefused += 1; breaker.failure({ code: "source_parser_auth_failed", message: "no", status: 502 }, now, gate === "probe"); }
    }
    // Over the whole run the number of questions asked of a refusing service is bounded by the run's length over the first window.
    assert.ok(askedWhileRefused <= Math.ceil(now / openMs) + 2, `seed ${seed}: ${askedWhileRefused} questions in ${now} ms with a ${openMs} ms window`);
    if (healsAt !== Infinity && now > healsAt + maxMs + openMs) assert.ok(healedAndAsked, `seed ${seed}: a healed service is found again within the longest window`);
  }
});

test("F-SRV2-4 property: only a refusal opens the breaker; a time-out, a 5xx or a rate limit closes it", () => {
  for (const code of ["source_parser_timeout", "source_parser_internal_error", "source_parser_rate_limited", "source_parser_unavailable", "source_parser_document_unreadable", "x"]) {
    const breaker = new ParserBreaker();
    breaker.failure({ code: "source_parser_auth_failed" }, 0, false);
    assert.equal(breaker.admit(1), "skip");
    breaker.failure({ code }, 10, true);
    assert.equal(breaker.admit(11), "call", code);
  }
  for (const code of PARSER_BREAKER_CODES) {
    const breaker = new ParserBreaker({ openMs: 100 });
    breaker.failure({ code }, 0, false);
    assert.equal(breaker.admit(50), "skip", code);
    assert.equal(breaker.admit(100), "probe", code);
    assert.equal(breaker.admit(101), "skip", `${code}: one probe at a time`);
  }
});

test("F-SRV2-4 pinned: with the credential refused, 60 PDFs and Word files cost the service one request and are all read locally, labelled so", async () => {
  const service = serviceAnswering(() => ({ status: 401, errorCode: "invalid_api_key" }));
  let clock = 5_000_000;
  const reads = [];
  const parser = new DocumentParserClient({ baseUrl: "http://parser.test", token: "k", revision: "evimed-extract@1.0.0", fetchImpl: service.fetchImpl, now: () => clock,
    sleep: async () => {}, localReader: { read: async (/** @type {any} */ input) => { reads.push(input.format); return { text: "page text", version: "1.1.0", pageMap: [{ page: 1, start: 0, end: 9, status: "ok" }] }; } } });
  for (let at = 0; at < 60; at += 1) {
    const result = await parser.parseBytes({ bytes: at % 2 ? PDF : DOCX, filename: at % 2 ? `a${at}.pdf` : `a${at}.docx` });
    assert.equal(result.extractor.parser, "local-fallback", "labelled as read locally");
    assert.equal(result.extractor.fallbackFor, "source_parser_auth_failed");
    assert.equal(result.text, "page text");
  }
  assert.equal(service.calls(), 1, "the credential is refused once, not once per file");
  assert.equal(reads.length, 60);
  assert.equal(parser.breakerStatus().open, true);
  clock += 300_000;
  await parser.parseBytes({ bytes: PDF, filename: "again.pdf" });
  assert.equal(service.calls(), 2, "after the window one file is the probe");
});

test("F-SRV2-4 property: every path of one source ends readable or in a named failure, within a bounded number of requests", async () => {
  const statuses = [200, 200, 401, 403, 404, 413, 415, 422, 429, 500, 503, 504, 502];
  const known = /^(source_[a-z_]+|document_local_read_[a-z]+)$/;
  for (let seed = 1; seed <= 300; seed += 1) {
    const next = prng(seed);
    const format = ["pdf", "docx", "png"][Math.floor(next() * 3)];
    const bytes = format === "pdf" ? PDF : format === "docx" ? DOCX : PNG;
    const readerMode = ["text", "empty", "throws", "none"][Math.floor(next() * 4)];
    const scripted = Array.from({ length: 8 }, () => statuses[Math.floor(next() * statuses.length)]);
    const service = serviceAnswering((call) => ({ status: scripted[(call - 1) % scripted.length], errorCode: ["quota_exhausted", "corrupt_document", "x"][Math.floor(next() * 3)] }));
    let slept = 0;
    const localReader = readerMode === "none" ? null : { read: async () => {
      if (readerMode === "throws") throw Object.assign(new Error("no"), { code: "document_local_read_unavailable" });
      return { text: readerMode === "text" ? "local text" : "", version: "1.1.0" };
    } };
    const parser = new DocumentParserClient({ baseUrl: "http://parser.test", token: "k", fetchImpl: service.fetchImpl, now: () => 1_000_000, sleep: async (/** @type {number} */ ms) => { slept += ms; }, localReader });
    const outcomes = [];
    for (let file = 0; file < 4; file += 1) {
      try {
        const result = await parser.parseBytes({ bytes, filename: `f${file}.${format}` });
        // Readable: text, or an empty text the ingestion records as the named `source_original_no_text`; always labelled by its extractor.
        assert.ok(result.extractor?.name && result.extractor?.parser, `seed ${seed}: an unlabelled result`);
        assert.equal(typeof result.text, "string");
        outcomes.push("readable");
      } catch (error) {
        assert.match(String(/** @type {any} */ (error)?.code), known, `seed ${seed}: a failure with no name (${/** @type {any} */ (error)?.code})`);
        outcomes.push(error.code);
      }
    }
    assert.equal(outcomes.length, 4);
    assert.ok(service.calls() <= 4 * 3, `seed ${seed}: at most three requests a file (${service.calls()})`);
    assert.ok(slept <= 4 * 10_000, `seed ${seed}: retry waits are bounded (${slept} ms)`);
  }
});
