// The cross-run public evidence cache (audit 2026-12-11, E3 lever E8): a public read answered once is served to the next run
// from the gateway's own bounded, expiring cache — never an answer that a credential granting access, a researcher's own key or
// a POST produced, never past its time, never bytes that no longer hash to what was kept.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import fc from "fast-check";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createPublicSourceCache,
  createPublicSourceGatewayHandler,
  publicSourceCacheKey,
  publicSourceCacheMetricFamilies,
} from "../src/publicSourceGateway.mjs";
import { loadConfig } from "../src/config.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CACHE = { publicSourceCacheMaxBytes: 1024 * 1024, publicSourceCacheMaxEntryBytes: 256 * 1024, publicSourceCacheTtlMs: 60_000 };

function runtimeManager() {
  return {
    assertActiveModelGatewayToken(token) {
      if (token !== "runtime-token") throw new Error("invalid token");
      return { userId: "alice", projectId: "paper-1" };
    },
  };
}

/** @param {any} config @param {any} options */
async function gateway(config, options) {
  const server = createServer(createPublicSourceGatewayHandler(config, runtimeManager(), options));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/internal/sources/v1/fetch`;
  /** @param {any} body */
  const ask = async (body) => {
    const response = await fetch(base, { method: "POST", headers: { authorization: "Bearer runtime-token", "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, cache: response.headers.get("x-evimed-cache"), mode: response.headers.get("x-evimed-credential-mode"), text: await response.text() };
  };
  return { ask, close: async () => { const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed; } };
}

/** A counting upstream that answers each address with its own body. */
function upstream() {
  const calls = /** @type {string[]} */ ([]);
  const fetchImpl = async (/** @type {URL} */ url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ url: String(url), n: calls.length }), { headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

const counts = () => Object.fromEntries(publicSourceCacheMetricFamilies()[0].series.map((row) => [row.labels?.event, row.value]));

test("E8-cache-1: a repeated public GET is served from the cache, whatever order its query parameters came in", async (t) => {
  const source = upstream();
  const g = await gateway(CACHE, { fetchImpl: source.fetchImpl });
  t.after(g.close);
  const before = counts();
  const first = await g.ask({ url: "https://api.crossref.org/works?query=aspirin&rows=5", accept: ["application/json"] });
  const second = await g.ask({ url: "https://api.crossref.org/works?rows=5&query=aspirin", accept: ["application/json"] });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(source.calls.length, 1, "the source was asked once");
  assert.equal(second.text, first.text, "the cached bytes are the bytes the source sent");
  assert.equal(first.cache, null);
  assert.equal(second.cache, "hit");
  const after = counts();
  assert.equal(after.hit - before.hit, 1);
  assert.equal(after.store - before.store, 1);
  const gauge = publicSourceCacheMetricFamilies()[1].series;
  assert.ok(gauge.find((row) => row.labels?.measure === "entries")?.value >= 1, "the gauge counts what is held");
});

test("E8-cache-2: an answer under a credential that grants access, or a POST, is never kept", async (t) => {
  const source = upstream();
  const config = { ...CACHE, publicSourceCredentials: { umls: "deployment-umls-key", evimedEvidence: "deployment-evimed-key" } };
  const g = await gateway(config, { fetchImpl: source.fetchImpl });
  t.after(g.close);
  const umls = { url: "https://uts-ws.nlm.nih.gov/rest/search/current?string=aspirin", accept: ["application/json"], credentialProfile: "umls" };
  assert.equal((await g.ask(umls)).status, 200);
  assert.equal((await g.ask(umls)).status, 200);
  assert.equal(source.calls.length, 2, "a licensed source is asked every time");
  const ctis = { url: "https://euclinicaltrials.eu/ctis-public-api/search", accept: ["application/json"], method: "POST", body: { pagination: { page: 1, size: 20 }, sort: { property: "decisionDate", direction: "DESC" }, searchCriteria: { containAll: "aspirin" } } };
  const posted = await g.ask(ctis);
  assert.equal(posted.status, 200, posted.text);
  await g.ask(ctis);
  assert.equal(source.calls.length, 4, "a POST is asked every time");
});

test("E8-cache-3: an answer fetched with the researcher's own key is not kept for anyone; the deployment's rate key is", async (t) => {
  const source = upstream();
  const own = { resolveOwn: async (/** @type {string} */ _user, /** @type {string} */ connector) => connector === "ncbi" ? "researchers-own-ncbi-key" : "" };
  const g = await gateway(CACHE, { fetchImpl: source.fetchImpl, connectorCredentials: own });
  t.after(g.close);
  const ask = { url: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=aspirin&retmode=json", accept: ["application/json"] };
  await g.ask(ask);
  await g.ask(ask);
  assert.equal(source.calls.length, 2, "nothing fetched under a researcher's key was served again");
  assert.ok(source.calls.every((url) => url.includes("api_key=researchers-own-ncbi-key")));

  const deployment = upstream();
  const h = await gateway({ ...CACHE, publicSourceCredentials: { ncbi: "deployment-ncbi-key" } }, { fetchImpl: deployment.fetchImpl, connectorCredentials: own });
  t.after(h.close);
  await h.ask(ask);
  const again = await h.ask(ask);
  assert.equal(deployment.calls.length, 1, "the deployment's own rate key does not change what the public source says");
  assert.equal(again.cache, "hit");
  assert.ok(!again.text.includes("researchers-own"), "and no key reaches the cache key");
});

test("E8-cache-4: an address that carries a credential is never a cache key; an ordinary one is normalised", () => {
  assert.equal(publicSourceCacheKey("web-read", "https://example.org/page?token=abc"), null);
  assert.equal(publicSourceCacheKey("web-read", "https://example.org/report.pdf?X-Amz-Signature=abc&X-Amz-Credential=x"), null);
  assert.equal(publicSourceCacheKey("fetch", "https://eutils.ncbi.nlm.nih.gov/x?api_key=k"), null);
  assert.equal(publicSourceCacheKey("fetch", "https://test-only-user:test-only-pass@example.org/"), null);
  assert.equal(publicSourceCacheKey("web-read", "ftp://example.org/"), null);
  assert.equal(
    publicSourceCacheKey("web-read", "https://WWW.Example.org/a?b=2&a=1#section"),
    publicSourceCacheKey("web-read", "https://www.example.org/a?a=1&b=2"),
  );
  assert.notEqual(publicSourceCacheKey("fetch", "https://a.org/x", ["application/json"]), publicSourceCacheKey("fetch", "https://a.org/x", ["text/xml"]));
  assert.notEqual(publicSourceCacheKey("fetch", "https://a.org/x"), publicSourceCacheKey("web-read", "https://a.org/x"));
});

test("E8-cache-5: an answer is served until its time and fetched again after it; a refusal is never kept", async (t) => {
  let clock = 1_000_000;
  const source = upstream();
  const g = await gateway(CACHE, { fetchImpl: source.fetchImpl, now: () => clock });
  t.after(g.close);
  const ask = { url: "https://api.openalex.org/works?search=aspirin", accept: ["application/json"] };
  await g.ask(ask);
  clock += 59_000;
  assert.equal((await g.ask(ask)).cache, "hit");
  clock += 2_000;
  assert.equal((await g.ask(ask)).cache, null, "expired, so the source is asked again");
  assert.equal(source.calls.length, 2);

  let failing = 0;
  const refusing = await gateway(CACHE, { fetchImpl: async () => { failing += 1; return new Response("busy", { status: 503 }); } });
  t.after(refusing.close);
  const refusal = { url: "https://api.openalex.org/works?search=metformin", accept: ["application/json"] };
  assert.notEqual((await refusing.ask(refusal)).status, 200);
  assert.notEqual((await refusing.ask(refusal)).status, 200);
  assert.equal(failing, 2, "a refusal is asked again, never replayed");
});

test("E8-cache-6: a web read is cached; a second reader's rendition is not", async (t) => {
  let reads = 0;
  const webReader = { read: async (/** @type {string} */ url) => { reads += 1; return { receipt: { finalUrl: url, sha256: "a".repeat(64) }, text: `page ${reads}`, links: [] }; } };
  const g = await gateway({ ...CACHE, webReadEnabled: true }, { webReader });
  t.after(g.close);
  const first = await g.ask({ webRead: { url: "https://www.who.int/publications/guideline" } });
  const second = await g.ask({ webRead: { url: "https://www.who.int/publications/guideline" } });
  assert.equal(first.status, 200, first.text);
  assert.equal(reads, 1);
  assert.equal(second.text, first.text);
  assert.equal(second.cache, "hit");
  await g.ask({ webRead: { url: "https://www.who.int/publications/guideline?token=signed" } });
  await g.ask({ webRead: { url: "https://www.who.int/publications/guideline?token=signed" } });
  assert.equal(reads, 3, "a tokenised address is read every time");

  let renditions = 0;
  const rendered = { read: async (/** @type {string} */ url) => { renditions += 1; return { via: "deepseek-fetch", url, text: "rendition" }; } };
  const h = await gateway({ ...CACHE, webReadEnabled: true }, { webReader: rendered });
  t.after(h.close);
  await h.ask({ webRead: { url: "https://example.org/drawn-in-script" } });
  await h.ask({ webRead: { url: "https://example.org/drawn-in-script" } });
  assert.equal(renditions, 2);
});

test("E8-cache-7: with no size in its config the cache is off and every request reaches the source", async (t) => {
  const source = upstream();
  const g = await gateway({}, { fetchImpl: source.fetchImpl });
  t.after(g.close);
  const ask = { url: "https://api.crossref.org/works?query=statin", accept: ["application/json"] };
  await g.ask(ask);
  await g.ask(ask);
  assert.equal(source.calls.length, 2);
});

test("E8-cache-8: bytes that no longer hash to what was kept are dropped, not served", () => {
  const cache = createPublicSourceCache({ maxBytes: 1024, maxEntryBytes: 512, ttlMs: 1000, now: () => 0 });
  assert.equal(cache.put("k", Buffer.from("original"), "text/plain"), true);
  const held = /** @type {NonNullable<ReturnType<typeof cache.get>>} */ (cache.get("k"));
  held.bytes.write("tampered", 0);
  const before = counts();
  assert.equal(cache.get("k"), null);
  assert.equal(counts().evict_integrity - before.evict_integrity, 1);
  assert.deepEqual(cache.size(), { bytes: 0, entries: 0 });
});

test("E8-cache-9 (property): the cache never holds more than its bound, never serves past an entry's time, and serves only bytes that hash to what it kept", () => {
  let scanned = 0;
  fc.assert(fc.property(
    fc.integer({ min: 64, max: 2048 }),
    fc.integer({ min: 1, max: 1024 }),
    fc.integer({ min: 1, max: 500 }),
    fc.array(fc.oneof(
      fc.record({ op: fc.constant("put"), key: fc.integer({ min: 0, max: 15 }), size: fc.integer({ min: 0, max: 1500 }) }),
      fc.record({ op: fc.constant("get"), key: fc.integer({ min: 0, max: 15 }) }),
      fc.record({ op: fc.constant("tick"), ms: fc.integer({ min: 0, max: 400 }) }),
    ), { minLength: 1, maxLength: 60 }),
    (maxBytes, maxEntryBytes, ttlMs, ops) => {
      let clock = 0;
      const cache = createPublicSourceCache({ maxBytes, maxEntryBytes, ttlMs, now: () => clock });
      /** @type {Map<number, { sha256: string, at: number }>} the model: what was last kept under a key and when */
      const kept = new Map();
      for (const step of ops) {
        scanned += 1;
        if (step.op === "tick") clock += step.ms;
        else if (step.op === "put") {
          const body = Buffer.alloc(step.size, step.key + 1);
          const stored = cache.put(String(step.key), body, "application/json");
          assert.equal(stored, step.size <= maxEntryBytes && step.size <= maxBytes, "kept exactly when it fits the per-answer and total bounds");
          if (stored) kept.set(step.key, { sha256: createHash("sha256").update(body).digest("hex"), at: clock });
          else kept.delete(step.key);
        } else {
          const hit = cache.get(String(step.key));
          if (hit) {
            const model = kept.get(step.key);
            assert.ok(model, "served only what was put");
            assert.ok(clock < model.at + ttlMs, "never served at or past its time");
            assert.equal(createHash("sha256").update(hit.bytes).digest("hex"), model.sha256, "the bytes are the bytes kept");
            assert.equal(hit.sha256, model.sha256);
          }
        }
        assert.ok(cache.size().bytes <= maxBytes, "never more than the bound");
      }
    },
  ), { numRuns: 200 });
  assert.ok(scanned >= 200, `the property exercised ${scanned} operations`);
});

test("E8-cache-10: the deployment's config sizes the cache by default and 0 turns it off", () => {
  const levers = ["OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_MAX_BYTES", "OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_MAX_ENTRY_BYTES", "OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_TTL_SECONDS"];
  const saved = levers.map((name) => [name, process.env[name]]);
  for (const name of levers) delete process.env[name];
  let defaults;
  try {
    defaults = loadConfig({ rootDir: repoRoot });
  } finally {
    for (const [name, value] of saved) if (value !== undefined) process.env[/** @type {string} */ (name)] = value;
  }
  assert.equal(defaults.publicSourceCacheMaxBytes, 64 * 1024 * 1024);
  assert.equal(defaults.publicSourceCacheMaxEntryBytes, 4 * 1024 * 1024);
  assert.equal(defaults.publicSourceCacheTtlMs, 6 * 3600 * 1000);
  const off = createPublicSourceCache({ maxBytes: 0, maxEntryBytes: 4, ttlMs: 1000 });
  assert.equal(off.enabled, false);
  assert.equal(off.put("k", Buffer.from("x"), "text/plain"), false);
});
