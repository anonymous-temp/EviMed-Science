// B1-4b (2026-12-11): the probe host wants a Bearer token on every request and answers 401 without it. The gateway sends the token on
// every request it makes (the ask, the providers check, the run read, the screenshot) and a refusal of the credential is the named
// `geo_probe_unauthorized` — a measurement failure that is never recorded as a measurement.
import assert from "node:assert/strict";
import test from "node:test";
import { probeUpstream, GEO_UNDELIVERED_FAILURE_CODES } from "../src/geoProbeGateway.mjs";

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
const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~+/=";
const randomToken = (/** @type {() => number} */ next) => Array.from({ length: 8 + Math.floor(next() * 56) }, () => ALPHABET[Math.floor(next() * ALPHABET.length)]).join("");

function jsonResponse(payload, status = 200) {
  const body = JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, headers: new Headers({ "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }),
    text: async () => body, body: { cancel: async () => {} } };
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
function pngResponse() {
  return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png", "content-length": String(PNG.length) }), arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength), body: { cancel: async () => {} } };
}
const base = { geoProbeUrl: "http://geo-probe.internal:9999/", geoProbeTimeoutMs: 5_000 };
const SPEC = { question: "q", providers: ["deepseek"], deep: /** @type {0} */ (0), newChat: /** @type {1} */ (1) };

test("B1-4b pinned: the host's 401 is the named geo_probe_unauthorized, a failure and not a measurement", async () => {
  const client = probeUpstream(base, { fetchImpl: async () => jsonResponse({ error: "unauthorized" }, 401) });
  await assert.rejects(() => client.ask(SPEC), (/** @type {any} */ error) => error.code === "geo_probe_unauthorized" && error.status === 503);
});

test("B1-4b property: every refusal of the credential (401, 403) is geo_probe_unauthorized, and it never reaches a retry as 'unknown delivery'", async () => {
  assert.ok(GEO_UNDELIVERED_FAILURE_CODES.includes("geo_probe_unauthorized"), "a refused credential put nothing to an engine: a one-shot cell costs nothing");
  for (let seed = 1; seed <= 200; seed += 1) {
    const next = prng(seed);
    const status = next() < 0.5 ? 401 : 403;
    const token = next() < 0.8 ? randomToken(next) : "";
    const client = probeUpstream({ ...base, geoProbeToken: token }, { fetchImpl: async () => jsonResponse({ error: "no" }, status) });
    const op = ["ask", "providers"][Math.floor(next() * 2)];
    await assert.rejects(() => (op === "ask" ? client.ask(SPEC) : client.providers()), (/** @type {any} */ error) => error.code === "geo_probe_unauthorized", `seed ${seed}`);
  }
});

test("B1-4b property: the Bearer token rides on the ask, the providers check and the screenshot, and on nothing when none is configured", async () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const next = prng(seed);
    const token = next() < 0.85 ? randomToken(next) : "";
    /** @type {Array<Record<string, string>>} */
    const seen = [];
    const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ options) => {
      seen.push(options.headers);
      if (String(url).includes("/screenshots/")) return pngResponse();
      if (String(url).endsWith("/providers")) return jsonResponse({ providers: { deepseek: "tab_found" } });
      return jsonResponse({ results: [{ provider: "deepseek", status: "ok", answer: "a", search_results: [] }] });
    };
    const client = probeUpstream({ ...base, geoProbeToken: token }, { fetchImpl });
    await client.providers();
    await client.ask(SPEC);
    await client.screenshot({ name: "run-1.png" });
    assert.equal(seen.length, 3, `seed ${seed}`);
    for (const headers of seen) {
      if (token) assert.equal(headers.authorization, `Bearer ${token}`, `seed ${seed}`);
      else assert.equal(headers.authorization, undefined, `seed ${seed}`);
    }
  }
});

test("B1-4b: OPEN_SCIENCE_GEO_PROBE_TOKEN_FILE is read as the token (a file-backed key, never an inline one)", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { loadConfig } = await import("../src/config.mjs");
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), "geo-token-"));
  const saved = process.env;
  try {
    const file = path.join(dir, "geo-probe.token");
    writeFileSync(file, "probe-token-value\n", { mode: 0o600 });
    process.env = { OPEN_SCIENCE_GEO_PROBE_TOKEN_FILE: file };
    const config = loadConfig({ rootDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..") });
    assert.equal(config.geoProbeToken, "probe-token-value");
    assert.equal(config.geoProbeTokenSource, "file");
  } finally { process.env = saved; rmSync(dir, { recursive: true, force: true }); }
});
