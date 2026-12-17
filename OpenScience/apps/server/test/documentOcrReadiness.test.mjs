// The document reader's state as an operator reads it (2026-12-12, DeepSeek's OCR): a gauge for whether the OCR is usable
// and why not, asked of DeepSeek's balance endpoint (no document, no charge), on a readiness check that stays green —
// a PDF is still read from its text layer and an Office file from itself while the OCR is out.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../src/server.mjs";

const METRICS_TOKEN = "metrics-token-for-document-ocr-readiness";

/** @param {import("node:test").TestContext} t @param {Record<string, unknown>} overrides */
async function app(t, overrides) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-ocr-ready-"));
  const instance = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true, operatorMetricsToken: METRICS_TOKEN,
    // Nothing else of the control plane may reach a real DeepSeek from a test.
    deepseekBaseUrl: "http://127.0.0.1:9",
    vcrIntakeController: { runVcrIntake: async () => { throw Object.assign(new Error("no controller"), { code: "runtime_controller_unavailable" }); } },
    ...overrides });
  const address = await instance.listen(0, "127.0.0.1");
  t.after(async () => { await instance.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const base = `http://127.0.0.1:${address.port}`;
  return {
    check: async () => (await (await fetch(`${base}/api/ready`)).json()).data.checks.documentParser,
    metrics: async () => (await fetch(`${base}/api/ops/metrics`, { headers: { Authorization: `Bearer ${METRICS_TOKEN}` } })).text(),
  };
}

test("a refused key and a spent balance are the usable gauge's cause and do not fail readiness", async (t) => {
  for (const [answer, warning, auth, balance] of /** @type {const} */ ([
    [() => new Response("{}", { status: 401 }), "source_parser_auth_failed", "rejected", "unknown"],
    [() => new Response(JSON.stringify({ is_available: false, balance_infos: [] }), { status: 200 }), "source_parser_quota_exhausted", "ok", "insufficient"],
    [() => new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "99.00" }] }), { status: 200 }), undefined, "ok", "available"],
  ])) {
    /** @type {string[]} */
    const asked = [];
    const { check, metrics } = await app(t, { deepseekApiKey: "sk-test-only", documentOcrFetch: async (/** @type {string} */ url) => { asked.push(String(url)); return answer(); } });
    const state = await check();
    assert.equal(state.ok, true, JSON.stringify(state));
    assert.deepEqual([state.state, state.warning, state.auth, state.balance, state.reader], [warning ? "degraded" : "ready", warning, auth, balance, "deepseek-ocr"]);
    const text = await metrics();
    assert.match(text, new RegExp(`^open_science_document_parser_usable\\{reader="deepseek-ocr",code="${warning ?? "none"}"\\} ${warning ? 0 : 1}$`, "m"));
    assert.match(text, /^open_science_readiness_check\{check="documentParser",code="ok"\} 1$/m, "the platform stays ready");
    assert.match(text, /^open_science_document_ocr_requests_total\{outcome="ok"\} 0$/m);
    assert.equal(text.includes("sk-test-only") || JSON.stringify(state).includes("sk-test-only"), false, "the key is never in a readiness body or a metric");
    assert.equal(text.includes("99.00"), false, "no amount is kept");
    assert.ok(asked.length >= 1 && asked.every((url) => url === "http://127.0.0.1:9/user/balance"), "only the balance is asked: no document, no page");
  }
});

test("without a DeepSeek key the reader is off, and says nothing more", async (t) => {
  const { check } = await app(t, { deepseekApiKey: "", documentOcrFetch: async () => { throw new Error("never asked"); } });
  const state = await check();
  assert.deepEqual([state.ok, state.state, state.configured, "warning" in state], [true, "off", false, false]);
});
