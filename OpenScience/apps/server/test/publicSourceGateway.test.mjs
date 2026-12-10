import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicSourceGatewayHandler,
  PUBLIC_SOURCE_ALLOWED_ACCEPT_TYPES,
  PUBLIC_SOURCE_ALLOWED_HOSTS,
  PUBLIC_SOURCE_CREDENTIAL_PROFILES,
} from "../src/publicSourceGateway.mjs";
import { createTrialRegistryClient } from "../src/trialRegistryClient.mjs";
import { fetchWebTransport } from "../src/webReadNetwork.mjs";

const connectorSources = ["public_sources.py", "science_connectors.py"].map((name) => {
  const file = path.resolve(
    fileURLToPath(new URL(".", import.meta.url)),
    "../../../runtime/mcp/evimed-research",
    name,
  );
  return { name, text: fs.readFileSync(file, "utf8") };
});

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  if (!server.listening) return;
  server.close();
  await once(server, "close");
}

function runtimeManager() {
  return {
    assertActiveModelGatewayToken(token) {
      if (token !== "runtime-token") throw new Error("invalid token");
      return { userId: "alice", projectId: "paper-1" };
    },
  };
}

test('only a checked open-access PDF reaches the trusted document callback and response resource reference', async t => {
  const bytes = Buffer.from('%PDF-1.4\npublic fixture\n%%EOF');
  let captured = 0;
  const server = createServer(createPublicSourceGatewayHandler(
    { publicSourceCredentials: { unpaywall: 'contact@example.test' } }, runtimeManager(), {
      fetchImpl: async () => Response.json({ best_oa_location: { url_for_pdf: 'https://repo.example/public.pdf' } }),
      resolveImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      pdfTransport: fetchWebTransport(async () => new Response(bytes, { headers: { 'content-type': 'application/pdf' } })),
      capturePdf: async (owner, actual, provenance) => {
        assert.deepEqual(owner, { userId: 'alice', projectId: 'paper-1' });
        assert.deepEqual(actual, bytes); assert.equal(provenance.origin, 'https://repo.example');
        captured++; return { resourceId: 'pub_' + 'a'.repeat(64) };
      },
    }));
  const base = await listen(server); t.after(() => close(server));
  const response = await gatewayRequest(base, { openAccessPdfDoi: '10.1234/public', parse: true });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-evimed-document-resource'), 'pub_' + 'a'.repeat(64));
  assert.equal((await response.json()).pdf.resourceId, 'pub_' + 'a'.repeat(64));
  assert.equal(captured, 1);
});

async function gatewayRequest(base, body, token = "runtime-token") {
  return fetch(`${base}/internal/sources/v1/fetch`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("DSH evidence answers use an isolated upstream session and only the platform credential", async t => {
  const upstream = [];
  const reference = { refId: "REF-LIT-1", num: 1, type: "literature", fields: { title: "Trial design", doi: ["10.1000/test"] } };
  const handler = createPublicSourceGatewayHandler({
    aiReactEvidenceEnabled: true, publicSourceCredentials: { evimedEvidence: "service-key" },
  }, runtimeManager(), { fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    upstream.push(body);
    assert.equal(String(url), "https://www.evimed.com/api-evimed/ai-react/evidence/v1/chat/completions");
    assert.equal(init.headers.authorization, "Bearer service-key");
    assert.equal(init.redirect, "error");
    assert.deepEqual(Object.keys(body).sort(), ["message", "sessionId"]);
    const chunk = (delta, extra = {}, finish_reason = null) => JSON.stringify({
      id: body.sessionId, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], ...extra,
    });
    const events = [chunk({ reasoning_content: "progress" }), chunk({ role: "assistant", content: "A definition." }),
      chunk({}, { references: [reference] }), chunk({}, {}, "stop"), "[DONE]"];
    return new Response(events.map(value => `data: ${value}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  } });
  const server = createServer(handler);
  const base = await listen(server); t.after(() => close(server));
  const request = { mode: "evidence_answer", question: "  Define an RCT.  " };
  assert.equal((await gatewayRequest(base, request, "invalid")).status, 401);
  for (const extra of [{ sessionId: "foreign" }, { userId: "other" }, { url: "https://example.org" },
    { credentialProfile: "other" }, { question: "\u0000question" }, { question: "a".repeat(2001) }]) {
    assert.equal((await gatewayRequest(base, { ...request, ...extra })).status, 400);
  }
  assert.equal(upstream.length, 0);
  for (let n = 0; n < 2; n++) {
    const reply = await gatewayRequest(base, request);
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { source: "evimed-ai-react", answer: "A definition.", references: [reference] });
  }
  assert.equal(upstream[0].message, "Define an RCT.");
  assert.notEqual(upstream[0].sessionId, upstream[1].sessionId);
});

test("evidence answers require deployment opt-in and the platform key", async t => {
  for (const config of [{ publicSourceCredentials: { evimedEvidence: "existing-key" } }, { aiReactEvidenceEnabled: true }]) {
    const server = createServer(createPublicSourceGatewayHandler(config, runtimeManager(), {
      fetchImpl: () => { throw new Error("unexpected upstream call"); },
    }));
    const base = await listen(server); t.after(() => close(server));
    const result = await gatewayRequest(base, { mode: "evidence_answer", question: "Define an RCT." });
    assert.equal(result.status, 503);
    assert.equal((await result.json()).error.code, "ai_react_unconfigured");
  }
});

test("open-access PDF requests carry only a DOI and the server picks the host", async (t) => {
  // The runtime must not be able to name a destination: open-access PDFs live
  // on the publisher's own domain, so no host allowlist can cover them and the
  // resolution has to happen here.
  const seen = [];
  const server = createServer(createPublicSourceGatewayHandler(
    { publicSourceCredentials: { unpaywall: "contact@example.test" } },
    runtimeManager(),
    {
      fetchImpl: async (url) => {
        if (String(url).startsWith("https://api.unpaywall.org/")) {
          return Response.json({
            best_oa_location: { url_for_pdf: "http://publisher.example/a.pdf", host_type: "publisher" },
            oa_locations: [
              { url_for_pdf: "https://blocked.example/a.pdf", host_type: "repository" },
              { url_for_pdf: "https://repo.example/a.pdf", host_type: "repository", version: "publishedVersion", license: "cc-by" },
            ],
          });
        }
        throw new Error("a PDF is never fetched with a plain fetch");
      },
      resolveImpl: async () => [{ address: "93.184.216.34", family: 4 }],
      // The deployment passes its pinned web transport; a fixture one reads
      // the same stub here (the pin has its own test below).
      pdfTransport: fetchWebTransport(async (url) => {
        seen.push(String(url));
        if (String(url).startsWith("https://blocked.example/")) return new Response("denied", { status: 403 });
        return new Response(Buffer.from("%PDF-1.7 body"), { status: 200, headers: { "content-type": "application/pdf" } });
      }),
    },
  ));
  t.after(() => close(server));
  const base = await listen(server);

  const response = await gatewayRequest(base, { openAccessPdfDoi: "10.1016/j.jclinepi.2021.03.001" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(decodeURIComponent(response.headers.get("x-evimed-oa-source")), "https://repo.example");
  assert.equal(decodeURIComponent(response.headers.get("x-evimed-oa-license")), "cc-by");
  // http was skipped, the refusing host was tried and abandoned, the next one served it.
  assert.ok(!seen.some((url) => url.startsWith("http://")), "a plain-http location must never be fetched");
  assert.ok(seen.some((url) => url.startsWith("https://blocked.example/")), "a refusing host must not end the search");
  assert.ok(seen.some((url) => url.startsWith("https://repo.example/")));
});

test("an open-access PDF request cannot be used to reach a private address", async (t) => {
  let resolved = 0;
  const server = createServer(createPublicSourceGatewayHandler(
    { publicSourceCredentials: { unpaywall: "contact@example.test" } },
    runtimeManager(),
    {
      fetchImpl: async (url) => {
        if (String(url).startsWith("https://api.unpaywall.org/")) {
          return Response.json({
            best_oa_location: { url_for_pdf: "https://127.0.0.1/internal.pdf", host_type: "repository" },
            oa_locations: [{ url_for_pdf: "https://169.254.169.254/latest/meta-data", host_type: "repository" }],
          });
        }
        throw new Error("a private address must never be fetched");
      },
      // Never consulted: a literal private address is refused by name, before
      // anything is resolved.
      resolveImpl: async () => { resolved += 1; return [{ address: "93.184.216.34", family: 4 }]; },
    },
  ));
  t.after(() => close(server));
  const base = await listen(server);

  const response = await gatewayRequest(base, { openAccessPdfDoi: "10.1234/private" });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "public_source_pdf_not_open_access");
  assert.equal(resolved, 0);
});

test("an open-access PDF request rejects anything other than a DOI", async (t) => {
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async () => { throw new Error("must not reach upstream"); },
  }));
  t.after(() => close(server));
  const base = await listen(server);

  for (const body of [
    { openAccessPdfDoi: "not-a-doi" },
    { openAccessPdfDoi: "10.1234/ok", url: "https://api.crossref.org/works" },
  ]) {
    const response = await gatewayRequest(base, body);
    assert.equal(response.status, 400, `expected rejection for ${JSON.stringify(body)}`);
  }
});

test("public-source gateway authenticates the runtime and forwards bounded official GET requests", async (t) => {
  let observed;
  const fetchImpl = async (url, options) => {
    observed = { url: String(url), method: options.method, redirect: options.redirect, accept: options.headers.accept };
    return new Response(JSON.stringify({ result: "traceable" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const server = createServer(createPublicSourceGatewayHandler({
    publicSourceGatewayTimeoutMs: 1_000,
    publicSourceGatewayMaxResponseBytes: 4096,
  }, runtimeManager(), { fetchImpl }));
  const base = await listen(server);
  t.after(() => close(server));

  const response = await gatewayRequest(base, {
    url: "https://api.crossref.org/works?query=observed",
    accept: ["application/json"],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { result: "traceable" });
  assert.deepEqual(observed, {
    url: "https://api.crossref.org/works?query=observed",
    method: "GET",
    redirect: "error",
    accept: "application/json",
  });
  assert.equal(PUBLIC_SOURCE_ALLOWED_HOSTS.has("api.crossref.org"), true);
  for (const host of ["api.clinpgx.org", "api.materialsproject.org", "api.open-meteo.com", "fred.stlouisfed.org", "services.swpc.noaa.gov", "waterservices.usgs.gov"]) {
    assert.equal(PUBLIC_SOURCE_ALLOWED_HOSTS.has(host), true);
  }
});

test("an official source's refusal reaches the error ledger with its host and status, never its URL", async (t) => {
  // 2026-09-21: 202 `public_source_gateway_upstream_error` in twelve hours,
  // none of which said which source had refused or how.
  const failures = [];
  const handler = createPublicSourceGatewayHandler({ publicSourceGatewayTimeoutMs: 1_000 }, runtimeManager(), {
    fetchImpl: async () => new Response("busy", { status: 503, headers: { "content-type": "text/plain" } }),
  });
  const server = createServer((req, res) => handler(req, res, (failure) => failures.push(failure)));
  const base = await listen(server);
  t.after(() => close(server));
  const response = await gatewayRequest(base, { url: "https://api.crossref.org/works?query=observed&mailto=x", accept: ["application/json"] });
  assert.equal(response.status, 502);
  assert.deepEqual(failures.map((failure) => [failure.code, failure.upstream]),
    [["public_source_gateway_upstream_error", { host: "api.crossref.org", status: 503 }]]);
});

test("the API mode reads APIs only: web pages are the web-read mode's", async (t) => {
  // Until 2026-09-20 seventeen official hosts' HTML paths were fetched here as
  // raw HTML — unpaced, robots.txt unread, never rendered. Pages now go
  // through `{ webRead: { url } }` (webRead.test.mjs), and HTML is not a type
  // this mode will ask any upstream for.
  let fetchCalls = 0;
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response("<main><h1>Guideline</h1></main>", { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  for (const [url, accept, code] of [
    ["https://professional.heart.org/en/science-news/2024-aha-and-american-red-cross-guidelines-for-first-aid", ["text/html"], "public_source_gateway_url_forbidden"],
    ["https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json", ["text/html"], "public_source_gateway_accept_invalid"],
    ["https://www.nhs.uk/symptoms/chest-pain/", ["application/json"], "public_source_gateway_url_forbidden"],
    ["https://www.nice.org.uk/guidance/ng136", ["application/json"], "public_source_gateway_url_forbidden"],
  ]) {
    const response = await gatewayRequest(base, { url, accept });
    assert.equal((await response.json()).error.code, code, url);
  }
  assert.equal(PUBLIC_SOURCE_ALLOWED_ACCEPT_TYPES.has("text/html"), false);
  assert.equal(fetchCalls, 0);
});

test("public-source gateway permits only fixed read-only GraphQL operations", async (t) => {
  let observed;
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async (url, options) => {
      observed = { url: String(url), method: options.method, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ data: { gene: { gene_id: "ENSG00000012048", symbol: "BRCA1" } } }), {
        headers: { "content-type": "application/json" },
      });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const query = "query EviMedGnomad($symbol:String!){ gene(gene_symbol:$symbol, reference_genome:GRCh38){ gene_id symbol } }";
  const response = await gatewayRequest(base, {
    url: "https://gnomad.broadinstitute.org/api",
    accept: ["application/json"],
    method: "POST",
    body: { query, variables: { symbol: "BRCA1" } },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(observed, {
    url: "https://gnomad.broadinstitute.org/api",
    method: "POST",
    body: { query, variables: { symbol: "BRCA1" } },
  });

  const rummageoQuery = "query EviMedRummaGeo($terms:[String]!, $first:Int!){ geneSetTermSearch(terms:$terms, first:$first, offset:0){ nodes { id term gse platform pmid publishedDate title geneSetById { nGeneIds species } } totalCount } }";
  const rummageo = await gatewayRequest(base, {
    url: "https://rummageo.com/graphql",
    accept: ["application/json"],
    method: "POST",
    body: { query: rummageoQuery, variables: { terms: ["kidney"], first: 2 } },
  });
  assert.equal(rummageo.status, 200);
  assert.deepEqual(observed, {
    url: "https://rummageo.com/graphql",
    method: "POST",
    body: { query: rummageoQuery, variables: { terms: ["kidney"], first: 2 } },
  });

  for (const body of [
    {
      url: "https://gnomad.broadinstitute.org/api",
      accept: ["application/json"], method: "POST",
      body: { query: "mutation { forbidden }", variables: { symbol: "BRCA1" } },
    },
    {
      url: "https://api.crossref.org/works",
      accept: ["application/json"], method: "POST",
      body: { query, variables: { symbol: "BRCA1" } },
    },
    {
      url: "https://gnomad.broadinstitute.org/api",
      accept: ["application/json"], method: "POST",
      body: { query, variables: { symbol: "BRCA1\nmutation" } },
    },
    {
      url: "https://rummageo.com/graphql",
      accept: ["application/json"], method: "POST",
      body: { query: rummageoQuery, variables: { terms: ["kidney"], first: 5000 } },
    },
    {
      url: "https://rummageo.com/graphql",
      accept: ["application/json"], method: "POST",
      body: { query: rummageoQuery, variables: { terms: ["kidney\nmutation"], first: 2 } },
    },
  ]) {
    const rejected = await gatewayRequest(base, body);
    assert.notEqual(rejected.status, 200);
  }
});

test("public-source gateway injects the server-held Materials Project key without accepting caller headers", async (t) => {
  let observedHeaders;
  const server = createServer(createPublicSourceGatewayHandler({
    materialsProjectApiKey: "mp-server-secret",
  }, runtimeManager(), {
    fetchImpl: async (_url, options) => {
      observedHeaders = options.headers;
      return new Response(JSON.stringify({ data: [{ material_id: "mp-149" }] }), {
        headers: { "content-type": "application/json" },
      });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const response = await gatewayRequest(base, {
    url: "https://api.materialsproject.org/materials/summary/?material_ids=mp-149",
    accept: ["application/json"],
    credentialProfile: "materials-project",
  });
  assert.equal(response.status, 200);
  assert.equal(observedHeaders["x-api-key"], "mp-server-secret");

  // The host now requires the profile, so an unauthenticated Materials Project
  // call cannot slip past as one the gateway happens not to sign.
  const unprofiled = await gatewayRequest(base, {
    url: "https://api.materialsproject.org/materials/summary/?material_ids=mp-149",
    accept: ["application/json"],
  });
  assert.equal(unprofiled.status, 403);
});

test("public-source gateway injects source-specific credentials only into matching official endpoints", async (t) => {
  const observations = [];
  const credentials = {
    evimedEvidence: "evimed-secret",
    semanticScholar: "s2-secret",
    core: "core-secret",
    unpaywall: "researcher@example.org",
    umls: "umls-secret",
    omim: "omim-secret",
    addgene: "addgene-secret",
    biogrid: "biogrid-secret",
    opengwas: "opengwas-secret",
    iuphar: "iuphar-secret",
  };
  const server = createServer(createPublicSourceGatewayHandler({
    publicSourceCredentials: credentials,
    // Not a `publicSourceCredentials` entry: its profile names a first-party
    // config secret with `configValue`.
    materialsProjectApiKey: "mp-secret",
  }, runtimeManager(), {
    fetchImpl: async (url, options) => {
      observations.push({ url: new URL(url), headers: options.headers });
      return new Response(JSON.stringify({ result: "traceable" }), {
        headers: { "content-type": "application/json" },
      });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const cases = [
    ["evimed-evidence", "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/guide", "POST", { query: "高血压", count: 3, language: "zh" }],
    ["semantic-scholar", "https://api.semanticscholar.org/graph/v1/paper/search?query=TP53"],
    ["core", "https://api.core.ac.uk/v3/search/works?q=TP53"],
    ["unpaywall", "https://api.unpaywall.org/v2/search?query=TP53"],
    ["umls", "https://uts-ws.nlm.nih.gov/rest/search/current?string=TP53"],
    ["omim", "https://api.omim.org/api/entry/search?search=TP53"],
    ["addgene", "https://api.developers.addgene.org/catalog/plasmid/?name=TP53"],
    ["biogrid", "https://webservice.thebiogrid.org/interactions?geneList=TP53"],
    ["opengwas", "https://api.opengwas.io/api/gwasinfo?id=ieu-a-2"],
    ["materials-project", "https://api.materialsproject.org/materials/summary/?formula=Fe2O3"],
    ["iuphar", "https://www.guidetopharmacology.org/services/targets?name=BRCA1"],
  ];
  for (const [credentialProfile, url, method, body] of cases) {
    const response = await gatewayRequest(base, {
      url, accept: ["application/json"], credentialProfile,
      ...(method ? { method, body } : {}),
    });
    assert.equal(response.status, 200, credentialProfile);
  }

  // Derived, not counted. A profile added without a case here would otherwise
  // ship unexercised, and a count in this file says nothing about which one.
  assert.deepEqual(
    cases.map(([profile]) => profile).sort(),
    [...PUBLIC_SOURCE_CREDENTIAL_PROFILES.keys()].sort(),
    "every credential profile must be exercised against its own endpoint",
  );
  assert.equal(observations[0].headers.authorization, "Bearer evimed-secret");
  assert.equal(observations[1].headers["x-api-key"], "s2-secret");
  assert.equal(observations[2].headers.authorization, "Bearer core-secret");
  assert.equal(observations[3].url.searchParams.get("email"), "researcher@example.org");
  assert.equal(observations[4].url.searchParams.get("apiKey"), "umls-secret");
  assert.equal(observations[5].url.searchParams.get("apiKey"), "omim-secret");
  assert.equal(observations[6].headers.authorization, "Token addgene-secret");
  assert.equal(observations[7].url.searchParams.get("accesskey"), "biogrid-secret");
  assert.equal(observations[8].headers.authorization, "Bearer opengwas-secret");
  assert.equal(observations[9].headers["x-api-key"], "mp-secret");
  assert.equal(observations[10].headers["gtp-api-key"], "iuphar-secret");
  assert.equal(observations[10].url.searchParams.has("GTP-API-Key"), false);
});

test("EviMed evidence POST requests are fixed, read-only, and schema bounded", async (t) => {
  let observed;
  const server = createServer(createPublicSourceGatewayHandler({
    publicSourceCredentials: { evimedEvidence: "server-secret" },
  }, runtimeManager(), {
    fetchImpl: async (url, options) => {
      observed = { url: String(url), method: options.method, body: JSON.parse(options.body), authorization: options.headers.authorization };
      return new Response(JSON.stringify({ code: 200, data: { list: [] } }), {
        headers: { "content-type": "application/json" },
      });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const accepted = await gatewayRequest(base, {
    url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/guide",
    accept: ["application/json"],
    method: "POST",
    credentialProfile: "evimed-evidence",
    body: { query: "高血压", count: 10, startYear: 2021, language: "zh" },
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(observed, {
    url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/guide",
    method: "POST",
    body: { query: "高血压", count: 10, startYear: 2021, language: "zh" },
    authorization: "Bearer server-secret",
  });

  for (const body of [
    { query: "高血压", unexpected: true },
    { query: "高血压\nforbidden" },
    { query: "高血压", count: 1000 },
    { query: "高血压", language: "fr" },
  ]) {
    const rejected = await gatewayRequest(base, {
      url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/guide",
      accept: ["application/json"], method: "POST", credentialProfile: "evimed-evidence", body,
    });
    assert.equal(rejected.status, 400);
  }
});

test("PROSPERO: its public search is approved with the page's own request shape and header, and nothing else on that host is", async (t) => {
  const upstream = [];
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async (url, init) => {
      upstream.push({ url: String(url), method: init.method, body: JSON.parse(init.body), headers: init.headers });
      return new Response(JSON.stringify([{ hits: 0, retvals: { hits: { hits: [] } } }]), { headers: { "content-type": "application/json" } });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));
  const url = "https://www.crd.york.ac.uk/PROSPERO/api/search";
  const good = { term: "gout AND colchicine", actual: "gout AND colchicine", line: 1, page: 1, nperpage: 10, sort: "score", sortorder: "desc", filters: [], download: false };
  const answered = await gatewayRequest(base, { url, accept: ["application/json"], method: "POST", body: good });
  assert.equal(answered.status, 200);
  assert.deepEqual(upstream[0].body, good);
  assert.ok(Number(Buffer.from(upstream[0].headers["prospero-auth-token"], "base64").toString()) > 0, "the header its own page sends");
  assert.equal(upstream[0].headers.authorization, undefined);
  // The registry is read page by page, up to the tenth (the connector's `PROSPERO_REACHABLE` of 500 at 50 a page).
  const later = await gatewayRequest(base, { url, accept: ["application/json"], method: "POST", body: { ...good, page: 10, nperpage: 50 } });
  assert.equal(later.status, 200);
  assert.deepEqual(upstream[1].body, { ...good, page: 10, nperpage: 50 });
  /** @type {[string, Record<string, unknown>, number][]} */
  const refused = [
    ["another path", { url: "https://www.crd.york.ac.uk/PROSPERO/api/record/dashboardcounts", method: "POST", body: good }, 403],
    ["GET on the search", { url }, 403],
    ["a download of the result", { url, method: "POST", body: { ...good, download: true } }, 400],
    ["an unknown field", { url, method: "POST", body: { ...good, command: "x" } }, 400],
    ["a page size over the bound", { url, method: "POST", body: { ...good, nperpage: 500 } }, 400],
    ["a page past the tenth", { url, method: "POST", body: { ...good, page: 11 } }, 400],
    ["page zero", { url, method: "POST", body: { ...good, page: 0 } }, 400],
    ["a second result line", { url, method: "POST", body: { ...good, line: 2 } }, 400],
    ["a line break in the term", { url, method: "POST", body: { ...good, term: "a\nb", actual: "a\nb" } }, 400],
  ];
  for (const [label, request, status] of refused) {
    const before = upstream.length;
    const response = await gatewayRequest(base, { accept: ["application/json"], ...request });
    assert.equal(response.status, status, label);
    assert.equal(upstream.length, before, `${label}: nothing reached the site`);
  }
});

test("the EU CTIS portal: the registry client's own search and retrieve are approved, and nothing else on that host is", async (t) => {
  // The requests are the ones the registry client really builds, replayed through the gateway: a client whose body drifts from
  // the approved shape would be refused here, and a gateway that stopped approving it would be caught.
  const built = [];
  const client = createTrialRegistryClient({
    fetchImpl: async (url, init) => {
      built.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ showWarning: false, pagination: { totalRecords: 0, currentPage: 1, totalPages: 0, nextPage: false, prevPage: false }, data: [] }), { headers: { "content-type": "application/json" } });
    },
  });
  await client.searchCtis({ condition: "breast cancer", intervention: "linzagolix", term: "density", phases: ["PHASE2", "PHASE3"], statuses: [3, 4], hasResults: true, limit: 100, pageToken: "3" });
  await client.recordCtis("2024-513060-26-00");
  assert.deepEqual(built.map((call) => call.method), ["POST", "GET"]);

  const upstream = [];
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async (url, init) => {
      upstream.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined, redirect: init.redirect });
      return new Response(JSON.stringify({ data: [] }), { headers: { "content-type": "application/json" } });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));
  assert.equal(PUBLIC_SOURCE_ALLOWED_HOSTS.has("euclinicaltrials.eu"), true);
  assert.equal(PUBLIC_SOURCE_ALLOWED_HOSTS.has("www.crd.york.ac.uk"), true);

  for (const call of built) {
    const answered = await gatewayRequest(base, { url: call.url, accept: ["application/json"], method: call.method, ...(call.body ? { body: call.body } : {}) });
    assert.equal(answered.status, 200, `${call.method} ${call.url}`);
  }
  assert.deepEqual(upstream.map((call) => [call.method, call.url, call.redirect]), [
    ["POST", "https://euclinicaltrials.eu/ctis-public-api/search", "error"],
    ["GET", "https://euclinicaltrials.eu/ctis-public-api/retrieve/2024-513060-26-00", "error"],
  ]);
  assert.deepEqual(upstream[0].body, built[0].body, "the body travels as the client built it");

  const refused = [];
  /** @param {string} label @param {Record<string, unknown>} request @param {number} status */
  const expectRefused = async (label, request, status) => {
    const before = upstream.length;
    const response = await gatewayRequest(base, { accept: ["application/json"], ...request });
    refused.push([label, response.status]);
    assert.equal(response.status, status, label);
    assert.equal(upstream.length, before, `${label}: nothing reached the portal`);
  };
  const search = "https://euclinicaltrials.eu/ctis-public-api/search";
  const good = { pagination: { page: 1, size: 10 }, searchCriteria: { containAll: "x" } };
  // Only the search may be POSTed, and only its own shape.
  await expectRefused("POST to retrieve", { url: "https://euclinicaltrials.eu/ctis-public-api/retrieve/2024-513060-26-00", method: "POST", body: good }, 403);
  await expectRefused("POST to another path", { url: "https://euclinicaltrials.eu/ctis-public-api/other", method: "POST", body: good }, 403);
  await expectRefused("POST outside the API", { url: "https://euclinicaltrials.eu/ctis-public/search", method: "POST", body: good }, 403);
  await expectRefused("query string on the search", { url: `${search}?x=1`, method: "POST", body: good }, 403);
  await expectRefused("a credential profile", { url: search, method: "POST", body: good, credentialProfile: "evimed-evidence" }, 403);
  for (const [label, body] of Object.entries({
    "an unknown top-level field": { ...good, command: "x" },
    "no criteria object": { pagination: good.pagination },
    "criteria that is an array": { pagination: good.pagination, searchCriteria: [] },
    "an unknown criterion": { pagination: good.pagination, searchCriteria: { evil: "x" } },
    "a text criterion that is not text": { pagination: good.pagination, searchCriteria: { containAll: 5 } },
    "a text criterion over 512 characters": { pagination: good.pagination, searchCriteria: { containAll: "x".repeat(513) } },
    "a line break in a criterion": { pagination: good.pagination, searchCriteria: { containAll: "a\nb" } },
    "a code list that is not numbers": { pagination: good.pagination, searchCriteria: { status: ["3"] } },
    "a code list of 21": { pagination: good.pagination, searchCriteria: { status: Array.from({ length: 21 }, (_, index) => index) } },
    "a flag that is not a boolean": { pagination: good.pagination, searchCriteria: { hasStudyResults: "yes" } },
    "page 0": { pagination: { page: 0, size: 10 }, searchCriteria: {} },
    "page past the cap": { pagination: { page: 10_001, size: 10 }, searchCriteria: {} },
    "a page of 101": { pagination: { page: 1, size: 101 }, searchCriteria: {} },
    "a pagination field of its own": { pagination: { page: 1, size: 10, offset: 5 }, searchCriteria: {} },
    "a sort by something else": { pagination: good.pagination, sort: { property: "password", direction: "ASC" }, searchCriteria: {} },
    "a body that is a string": "x",
  })) await expectRefused(label, { url: search, method: "POST", body }, 400);
  // Only a trial's record may be read with a GET.
  for (const url of [
    "https://euclinicaltrials.eu/ctis-public-api/search",
    "https://euclinicaltrials.eu/ctis-public-api/retrieve/NCT02296125",
    "https://euclinicaltrials.eu/ctis-public-api/retrieve/2024-513060-26-00/extra",
    "https://euclinicaltrials.eu/ctis-public-api/retrieve/../search",
    "https://euclinicaltrials.eu/ctis-public/view/2024-513060-26-00",
    "https://euclinicaltrials.eu/",
    "https://euclinicaltrials.eu/ctis-public-api/retrieve/2024-513060-26-00#x",
    "http://euclinicaltrials.eu/ctis-public-api/retrieve/2024-513060-26-00",
    "https://euclinicaltrials.eu:8443/ctis-public-api/retrieve/2024-513060-26-00",
  ]) await expectRefused(`GET ${url}`, { url, method: "GET" }, 403);
  assert.ok(refused.length > 25);
});

test("EviMed evidence gateway registers every documented retrieval endpoint", async (t) => {
  const observed = [];
  const server = createServer(createPublicSourceGatewayHandler({
    publicSourceCredentials: { evimedEvidence: "server-secret" },
  }, runtimeManager(), {
    fetchImpl: async (url, options) => {
      observed.push({ url: String(url), body: JSON.parse(options.body) });
      return new Response(JSON.stringify({ code: 200, data: { list: [] } }), {
        headers: { "content-type": "application/json" },
      });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const cases = [
    ["instruction", { query: "阿司匹林", count: 200, source: ["nmpa", "fda"] }],
    ["literature", { query: "乌帕替尼", count: 100, articleTypes: ["随机对照试验"], hasPdf: true, minImpactFactor: 1 }],
    ["guide", { query: "高血压", count: 100, publishers: ["NCCN"], language: "zh" }],
    ["guide-block", { query: "高血压", publisher: "中华医学会", startYear: 2020, endYear: 2026 }],
    ["clinical-trial", { query: "aspirin", count: 100, registry: 2, source: "PubMed", minSampleSize: 0 }],
    ["patent", { query: "pembrolizumab", count: 100 }],
  ];
  for (const [name, body] of cases) {
    const response = await gatewayRequest(base, {
      url: `https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/${name}`,
      accept: ["application/json"],
      method: "POST",
      credentialProfile: "evimed-evidence",
      body,
    });
    assert.equal(response.status, 200, name);
  }
  assert.equal(observed.length, cases.length);

  const invalidInstruction = await gatewayRequest(base, {
    url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/instruction",
    accept: ["application/json"], method: "POST", credentialProfile: "evimed-evidence",
    body: { query: "aspirin", source: ["unknown"] },
  });
  assert.equal(invalidInstruction.status, 400);
  const crossEndpointInstruction = await gatewayRequest(base, {
    url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/instruction",
    accept: ["application/json"], method: "POST", credentialProfile: "evimed-evidence",
    body: { query: "aspirin", source: "PubMed" },
  });
  assert.equal(crossEndpointInstruction.status, 400);
  const crossEndpointTrial = await gatewayRequest(base, {
    url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/clinical-trial",
    accept: ["application/json"], method: "POST", credentialProfile: "evimed-evidence",
    body: { query: "aspirin", source: ["nmpa"] },
  });
  assert.equal(crossEndpointTrial.status, 400);
});

test("credential profiles fail closed when missing, caller-supplied, or used on another host", async (t) => {
  let fetchCalls = 0;
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response("{}", { headers: { "content-type": "application/json" } });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const missing = await gatewayRequest(base, {
    url: "https://uts-ws.nlm.nih.gov/rest/search/current?string=TP53",
    accept: ["application/json"], credentialProfile: "umls",
  });
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).error.code, "public_source_umls_credential_missing");

  const iupharMissing = await gatewayRequest(base, {
    url: "https://www.guidetopharmacology.org/services/targets?name=BRCA1",
    accept: ["application/json"], credentialProfile: "iuphar",
  });
  assert.equal(iupharMissing.status, 503);
  assert.equal((await iupharMissing.json()).error.code, "public_source_iuphar_credential_missing");

  for (const body of [
    { url: "https://uts-ws.nlm.nih.gov/rest/search/current?string=TP53", accept: ["application/json"] },
    { url: "https://uts-ws.nlm.nih.gov/rest/search/current?string=TP53&apiKey=caller-secret", accept: ["application/json"], credentialProfile: "umls" },
    { url: "https://api.crossref.org/works?query=TP53", accept: ["application/json"], credentialProfile: "umls" },
    { url: "https://www.guidetopharmacology.org/services/targets?GTP-API-Key=caller-secret", accept: ["application/json"], credentialProfile: "iuphar" },
    { url: "https://www.guidetopharmacology.org/services/targets?gtp-api-key=caller-secret", accept: ["application/json"], credentialProfile: "iuphar" },
    { url: "https://www.guidetopharmacology.org/GRAC/ObjectDisplayForward?objectId=2332", accept: ["application/json"], credentialProfile: "iuphar" },
    { url: "https://api.crossref.org/works?query=TP53", accept: ["application/json"], credentialProfile: "iuphar" },
  ]) {
    const rejected = await gatewayRequest(base, body);
    assert.notEqual(rejected.status, 200);
  }
  assert.equal(fetchCalls, 0);
});

test("a keyless source with no key goes upstream anonymously; a configured key is sent, a broken one refused", async (t) => {
  // 2026-09-26 audit I1-3: the domain registry, the account page and the ops
  // checker called Semantic Scholar keyless, and this gateway answered every
  // keyless request with public_source_semantic_scholar_credential_missing.
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url: String(url), key: options.headers["x-api-key"] ?? null });
    return new Response("{\"data\":[]}", { headers: { "content-type": "application/json" } });
  };
  const request = { url: "https://api.semanticscholar.org/graph/v1/paper/search?query=TP53", accept: ["application/json"], credentialProfile: "semantic-scholar" };
  for (const [config, status, key] of [
    [{}, 200, null],
    [{ publicSourceCredentials: { semanticScholar: "s2-secret" } }, 200, "s2-secret"],
    // A key the operator configured and the process could not read is not
    // quietly replaced by the public tier: the refusal is what says so.
    [{ publicSourceCredentials: { semanticScholar: "" }, publicSourceCredentialErrors: { semanticScholar: "public_source_semantic_scholar_file_permissions" } }, 503, undefined],
  ]) {
    const server = createServer(createPublicSourceGatewayHandler(config, runtimeManager(), { fetchImpl }));
    const base = await listen(server);
    t.after(() => close(server));
    seen.length = 0;
    const answer = await gatewayRequest(base, request);
    assert.equal(answer.status, status);
    if (status === 200) {
      assert.deepEqual(seen, [{ url: request.url, key }]);
      // The runtime is told which tier answered, so it can say so.
      assert.equal(answer.headers.get("x-evimed-credential-mode"), key ? "managed" : "anonymous");
    } else {
      assert.equal((await answer.json()).error.code, "public_source_semantic_scholar_credential_missing");
      assert.deepEqual(seen, []);
    }
  }
});

test("every refusal for a missing credential is counted by source and by why", async (t) => {
  const { publicSourceCredentialMissingMetricFamily } = await import("../src/publicSourceGateway.mjs");
  const count = (source, reason) => publicSourceCredentialMissingMetricFamily().series
    .find((series) => series.labels.source === source && series.labels.reason === reason)?.value;
  // Present at zero before any refusal, so the first one is an increase.
  assert.equal(count("evimed-evidence", "unusable") >= 0, true);
  assert.equal(count("umls", "absent") >= 0, true);
  const before = { evimed: count("evimed-evidence", "unusable"), umls: count("umls", "absent") };
  // 2026-09-22: the EviMed key file lost its group bit; config loaded an
  // empty key with a load error, and every literature search was refused.
  const broken = createServer(createPublicSourceGatewayHandler({
    publicSourceCredentials: { evimedEvidence: "" },
    publicSourceCredentialErrors: { evimedEvidence: "public_source_evimed_evidence_file_permissions" },
  }, runtimeManager(), { fetchImpl: async () => { throw new Error("must not be called"); } }));
  const bare = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), { fetchImpl: async () => { throw new Error("must not be called"); } }));
  const brokenBase = await listen(broken);
  const bareBase = await listen(bare);
  t.after(() => close(broken));
  t.after(() => close(bare));
  const evimed = await gatewayRequest(brokenBase, {
    url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/literature", accept: ["application/json"], method: "POST",
    credentialProfile: "evimed-evidence", body: { query: "aspirin" },
  });
  assert.equal(evimed.status, 503);
  const umls = await gatewayRequest(bareBase, { url: "https://uts-ws.nlm.nih.gov/rest/search/current?string=TP53", accept: ["application/json"], credentialProfile: "umls" });
  assert.equal(umls.status, 503);
  assert.equal(count("evimed-evidence", "unusable"), before.evimed + 1);
  assert.equal(count("umls", "absent"), before.umls + 1);
  // A keyless source with no key is never counted as absent: it went upstream.
  assert.equal(count("semantic-scholar", "absent"), 0);
  // And the alerts read exactly this family, on labels it carries.
  const rules = JSON.parse(fs.readFileSync(new URL("../../../deploy/web/monitoring/open-science.rules.json", import.meta.url), "utf8"));
  const group = rules.groups.find((entry) => entry.name === "evimed-evidence-sources");
  assert.deepEqual(group?.rules.map((rule) => rule.alert), ["PublicSourceCredentialUnusable", "EvimedEvidenceRefused"]);
  const family = publicSourceCredentialMissingMetricFamily();
  for (const rule of group.rules) {
    assert.match(rule.expr, new RegExp(`\\b${family.name}\\{`));
    for (const [, label, value] of rule.expr.matchAll(/(\w+)="([^"]+)"/g)) {
      assert.ok(family.series.some((series) => series.labels[label] === value), `${rule.alert} selects ${label}="${value}", which no series carries`);
    }
  }
});

test("public-source gateway rejects arbitrary hosts, plain HTTP, and inactive runtime tokens", async (t) => {
  let fetchCalls = 0;
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response("{}", { headers: { "content-type": "application/json" } });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  for (const [url, token, code] of [
    ["https://example.com/private", "runtime-token", "public_source_gateway_url_forbidden"],
    ["http://api.crossref.org/works", "runtime-token", "public_source_gateway_url_forbidden"],
    ["https://api.crossref.org/works", "inactive", "public_source_gateway_token_invalid"],
  ]) {
    const response = await gatewayRequest(base, { url, accept: ["application/json"] }, token);
    assert.notEqual(response.status, 200);
    assert.equal((await response.json()).error.code, code);
  }
  assert.equal(fetchCalls, 0);
});

test("public-source gateway enforces response content type and size", async (t) => {
  const responses = [
    new Response("plain", { headers: { "content-type": "text/plain" } }),
    new Response("x".repeat(2048), { headers: { "content-type": "application/json" } }),
  ];
  const server = createServer(createPublicSourceGatewayHandler({
    publicSourceGatewayMaxResponseBytes: 1024,
  }, runtimeManager(), { fetchImpl: async () => responses.shift() }));
  const base = await listen(server);
  t.after(() => close(server));

  const unexpectedType = await gatewayRequest(base, {
    url: "https://api.crossref.org/works",
    accept: ["application/json"],
  });
  assert.equal((await unexpectedType.json()).error.code, "public_source_gateway_response_invalid");
  const tooLarge = await gatewayRequest(base, {
    url: "https://api.crossref.org/works",
    accept: ["application/json"],
  });
  assert.equal((await tooLarge.json()).error.code, "public_source_gateway_response_too_large");
});

test("public-source gateway stops reading an unbounded chunked response at the configured limit", async (t) => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(700));
    },
    cancel() {
      cancelled = true;
    },
  });
  const server = createServer(createPublicSourceGatewayHandler({
    publicSourceGatewayMaxResponseBytes: 1024,
  }, runtimeManager(), {
    fetchImpl: async () => new Response(body, { headers: { "content-type": "application/json" } }),
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const response = await gatewayRequest(base, {
    url: "https://api.crossref.org/works",
    accept: ["application/json"],
  });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "public_source_gateway_response_too_large");
  assert.equal(cancelled, true);
});

test("a rate-ceiling key is added when configured, and its absence is not an error", async (t) => {
  // NCBI answers without a key at 3 req/s and with one at 10; openFDA gives
  // 1,000 requests/day without and 120,000 with. Both are optional upstream,
  // so they are injected by host rather than through a credential profile —
  // a profiled host is *required* to carry one, and adding these two there
  // would have turned every PubMed and openFDA call the runtime already makes
  // into a 403.
  const seen = [];
  const make = (credentials) => createPublicSourceGatewayHandler(
    { publicSourceCredentials: credentials },
    runtimeManager(),
    {
      fetchImpl: async (url) => {
        seen.push(String(url));
        return Response.json({ ok: true });
      },
    },
  );

  const withKey = createServer(make({ ncbi: "ncbi-secret", openFda: "fda-secret" }));
  const base = await listen(withKey);
  t.after(() => close(withKey));

  const ncbi = await gatewayRequest(base, {
    url: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=aspirin",
    accept: ["application/json"],
  });
  assert.equal(ncbi.status, 200);
  const fda = await gatewayRequest(base, {
    url: "https://api.fda.gov/drug/event.json?limit=1",
    accept: ["application/json"],
  });
  assert.equal(fda.status, 200);

  assert.ok(seen[0].includes("api_key=ncbi-secret"), `NCBI key must be added: ${seen[0]}`);
  assert.ok(seen[1].includes("api_key=fda-secret"), `openFDA key must be added: ${seen[1]}`);

  // The control that matters: with nothing configured the same calls must
  // still succeed, un-keyed. Making these mandatory would break working calls.
  const unconfigured = [];
  const withoutKey = createServer(createPublicSourceGatewayHandler(
    { publicSourceCredentials: {} },
    runtimeManager(),
    { fetchImpl: async (url) => { unconfigured.push(String(url)); return Response.json({ ok: true }); } },
  ));
  const bare = await listen(withoutKey);
  t.after(() => close(withoutKey));

  const noKey = await gatewayRequest(bare, {
    url: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=aspirin",
    accept: ["application/json"],
  });
  assert.equal(noKey.status, 200, "an absent rate key must not fail the request");
  assert.ok(!unconfigured[0].includes("api_key="), "and must not append an empty key");
});

test("the runtime cannot supply, override, or read back a rate-ceiling key", async (t) => {
  // Same rule as the authorizing credentials: the container never holds one
  // and never gets to choose one. A runtime-supplied api_key would otherwise
  // ride through untouched and bill someone else's quota.
  const seen = [];
  const server = createServer(createPublicSourceGatewayHandler(
    { publicSourceCredentials: { ncbi: "server-key" } },
    runtimeManager(),
    { fetchImpl: async (url) => { seen.push(String(url)); return Response.json({ ok: true }); } },
  ));
  const base = await listen(server);
  t.after(() => close(server));

  const response = await gatewayRequest(base, {
    url: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=x&api_key=runtime-forged",
    accept: ["application/json"],
  });
  const body = await response.text();

  assert.equal(response.status, 400, "a runtime-supplied api_key must be refused, not quietly ignored");
  assert.match(body, /credential_parameter_forbidden/);
  assert.deepEqual(seen, [], "and nothing must reach the upstream");
  assert.ok(!body.includes("server-key"), "the server key must never appear in a response to the runtime");
});

test("every host a shipped specialist agent calls is on the gateway allowlist", async () => {
  // These four were missing while the agents that call them shipped and ran:
  // the MR agent dials gwas.mrcieu.ac.uk, meta and the bibliometric agent dial
  // api.ror.org, drug-safety dials pmc.ncbi.nlm.nih.gov. They survived only
  // because those agents reach the network directly today; the moment their
  // egress is routed through this gateway, a delivered capability breaks.
  for (const host of [
    "gwas.mrcieu.ac.uk",
    "api.ror.org",
    "pmc.ncbi.nlm.nih.gov",
    "pubmed.ncbi.nlm.nih.gov",
  ]) {
    assert.ok(PUBLIC_SOURCE_ALLOWED_HOSTS.has(host), `${host} is called by a shipped agent and must be allowed`);
  }
});

test("the gateway accepts every content type the connectors ask it for", () => {
  // Read the asks back out of the connectors rather than restating them. The
  // two lists are in different languages in different trees, and when they
  // disagree the gateway refuses the call with a 400 before it reaches the
  // upstream -- so the connector looks broken and the upstream looks down.
  // `application/csv` was the live instance: the FRED connector was corrected
  // to accept what FRED actually serves and every call started failing.
  const asked = new Map();
  let tuples = 0;
  for (const { name, text } of connectorSources) {
    for (const match of text.matchAll(/accepted(?:=|\s*=\s*)?\(([^)]*)\)|_get_text\([^,]+,\s*\(([^)]*)\)/g)) {
      const body = match[1] ?? match[2];
      const types = [...body.matchAll(/"([a-z]+\/[a-z0-9.+-]+)"/g)].map((item) => item[1]);
      if (types.length === 0) continue;
      tuples += 1;
      for (const type of types) if (!asked.has(type)) asked.set(type, name);
    }
  }
  assert.ok(tuples >= 5, `the scan found ${tuples} accept lists; it is not reading the connectors`);
  assert.ok(asked.has("application/csv"), "the scan missed the FRED connector's accept list");
  for (const [type, source] of asked) {
    assert.ok(
      PUBLIC_SOURCE_ALLOWED_ACCEPT_TYPES.has(type),
      `${source} asks for ${type}; the gateway refuses it, so every such call is a 400`,
    );
  }
});

test("no connector names a credential profile the gateway does not define", () => {
  // Same failure in the other direction: `credential_profile="materials-project"`
  // named a profile that was never in the map, and the gateway answered 400 --
  // "the credential profile is invalid" -- to every `search_materials` call,
  // while the key it needed was already being injected by host.
  let named = 0;
  for (const { name, text } of connectorSources) {
    for (const match of text.matchAll(/credential_profile\s*=\s*"([a-z0-9-]+)"/g)) {
      named += 1;
      assert.ok(
        PUBLIC_SOURCE_CREDENTIAL_PROFILES.has(match[1]),
        `${name} asks for the ${match[1]} credential profile, which the gateway does not define`,
      );
    }
  }
  assert.ok(named >= 1, `the scan found ${named} credential-profile asks; it is not reading the connectors`);
});

test("a researcher's own credential fills a profile the deployment has not configured, and only theirs", async (t) => {
  // OpenGWAS is the standing case: its token belongs to a person and the
  // deployment has none. Alice saved hers; Bob did not. The deployment's
  // UMLS key wins over Alice's own, because a personal key fills a gap and
  // never overrides how a deployment reaches a source.
  const observations = [];
  const asked = [];
  const connectorCredentials = {
    async resolveOwn(userId, connector) {
      asked.push([userId, connector]);
      return userId === "alice" && connector === "opengwas" ? "alice-opengwas-jwt" : null;
    },
  };
  const manager = {
    assertActiveModelGatewayToken(token) {
      if (token === "alice-token") return { userId: "alice", projectId: "p" };
      if (token === "bob-token") return { userId: "bob", projectId: "p" };
      throw new Error("invalid token");
    },
  };
  const server = createServer(createPublicSourceGatewayHandler({
    publicSourceCredentials: { umls: "deployment-umls" },
  }, manager, {
    fetchImpl: async (url, options) => {
      observations.push({ url: new URL(url), headers: options.headers });
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
    },
    connectorCredentials,
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const opengwas = { url: "https://api.opengwas.io/api/gwasinfo?id=ieu-a-2", accept: ["application/json"], credentialProfile: "opengwas" };
  assert.equal((await gatewayRequest(base, opengwas, "alice-token")).status, 200);
  assert.equal(observations.at(-1).headers.authorization, "Bearer alice-opengwas-jwt");

  const refused = await gatewayRequest(base, opengwas, "bob-token");
  assert.equal(refused.status, 503);
  const body = await refused.json();
  assert.equal(body.error.code, "public_source_opengwas_credential_missing");
  assert.match(body.error.message, /设置 → 数据源/, "the refusal says where a credential can be added");

  const umls = { url: "https://uts-ws.nlm.nih.gov/rest/search/current?string=TP53", accept: ["application/json"], credentialProfile: "umls" };
  assert.equal((await gatewayRequest(base, umls, "alice-token")).status, 200);
  assert.equal(observations.at(-1).url.searchParams.get("apiKey"), "deployment-umls");
  // The store was never consulted for a profile the deployment serves.
  assert.deepEqual(asked, [["alice", "opengwas"], ["bob", "opengwas"]]);
});

test("WikiPathways metadata fallback is confined to its exact read-only official index", async (t) => {
  let fetchCalls = 0;
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response('{"pathwayInfo":[]}', { headers: { "content-type": "application/json" } });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));
  const url = "https://www.wikipathways.org/json/getPathwayInfo.json";
  assert.equal((await gatewayRequest(base, { url, accept: ["application/json"] })).status, 200);
  for (const request of [
    { url: `${url}/other`, accept: ["application/json"] },
    { url: "https://www.wikipathways.org/json/listPathways.json", accept: ["application/json"] },
    { url: "https://www.wikipathways.org/instance/WP1", accept: ["application/json"] },
    { url, accept: ["application/json"], method: "POST", body: {} },
  ]) assert.equal((await gatewayRequest(base, request)).status, 403);
  assert.equal(fetchCalls, 1);
});

test("an approved host that serves more than one API is bounded to the approved API", async (t) => {
  // `www.ncbi.nlm.nih.gov` is the whole of NCBI's web estate — every database
  // front end and every download path. Only PubTator3 on it is approved, and
  // only for reading, so allowing the host has to mean less than allowing the
  // host (2026-09-15: PubTator3 substance taken from `dsh-pubmed`).
  let fetchCalls = 0;
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), {
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify([{ _id: "@CHEMICAL_Metformin", biotype: "chemical" }]), {
        headers: { "content-type": "application/json" },
      });
    },
  }));
  const base = await listen(server);
  t.after(() => close(server));

  const allowed = await gatewayRequest(base, {
    url: "https://www.ncbi.nlm.nih.gov/research/pubtator3-api/entity/autocomplete/?query=metformin&limit=3",
    accept: ["application/json"],
  });
  assert.equal(allowed.status, 200);
  assert.match(await allowed.text(), /@CHEMICAL_Metformin/);

  const elsewhere = await gatewayRequest(base, {
    url: "https://www.ncbi.nlm.nih.gov/books/NBK1/",
    accept: ["application/json"],
  });
  assert.equal(elsewhere.status, 403);
  assert.equal((await elsewhere.json()).error.code, "public_source_api_path_forbidden");

  const written = await gatewayRequest(base, {
    url: "https://www.ncbi.nlm.nih.gov/research/pubtator3-api/search/",
    accept: ["application/json"],
    method: "POST",
    body: { text: "anything" },
  });
  assert.equal(written.status, 403);
  // POST is refused on the host rule, before the approved-POST-endpoint list is
  // consulted, so the reason names the host rather than the endpoint.
  assert.equal((await written.json()).error.code, "public_source_api_request_forbidden");
  assert.equal(fetchCalls, 1);
});

test("a publisher host that resolves inside this network is refused after resolution", async (t) => {
  // The negative control for the name check: nothing in `pdfs.example.org`
  // is rejectable, and Unpaywall is an index, not an oracle. Only the
  // resolution says where it goes (2026-09-15, borrowed from `citeguard`).
  const fetched = [];
  const resolutions = new Map([
    // Looks like a publisher, answers with loopback.
    ["loopback.example.org", [{ address: "127.0.0.1", family: 4 }]],
    // One public address and one private one: the connection picks, not us.
    ["split.example.org", [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.7", family: 4 }]],
    // IPv4 smuggled through an IPv6 answer, at the address that matters most.
    ["mapped.example.org", [{ address: "::ffff:169.254.169.254", family: 6 }]],
    // Unique-local IPv6.
    ["ula.example.org", [{ address: "fd00::1", family: 6 }]],
    ["good.example.org", [{ address: "93.184.216.34", family: 4 }]],
  ]);
  const server = createServer(createPublicSourceGatewayHandler(
    { publicSourceCredentials: { unpaywall: "contact@example.test" } },
    runtimeManager(),
    {
      fetchImpl: async (url) => {
        if (String(url).startsWith("https://api.unpaywall.org/")) {
          const inward = [
            { url_for_pdf: "https://loopback.example.org/a.pdf", host_type: "repository" },
            { url_for_pdf: "https://split.example.org/a.pdf", host_type: "repository" },
            { url_for_pdf: "https://mapped.example.org/a.pdf", host_type: "repository" },
          ];
          return Response.json({
            oa_locations: String(url).includes("nowhere")
              ? [{ url_for_pdf: "https://absent.example.org/a.pdf", host_type: "repository" }]
              : [...inward, { url_for_pdf: "https://good.example.org/a.pdf", host_type: "repository" }],
          });
        }
        throw new Error("a PDF is never fetched with a plain fetch");
      },
      resolveImpl: async (hostname) => {
        const record = resolutions.get(hostname);
        if (!record) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
        return record;
      },
      pdfTransport: fetchWebTransport(async (url) => {
        fetched.push(new URL(String(url)).hostname);
        return new Response(Buffer.from("%PDF-1.7 body"), { status: 200, headers: { "content-type": "application/pdf" } });
      }),
    },
  ));
  t.after(() => close(server));
  const base = await listen(server);

  const response = await gatewayRequest(base, { openAccessPdfDoi: "10.1234/resolves-inward" });
  assert.equal(response.status, 200);
  // The three inward-resolving hosts were never connected to; the fourth served it.
  assert.deepEqual(fetched, ["good.example.org"]);
  assert.equal(decodeURIComponent(response.headers.get("x-evimed-oa-source")), "https://good.example.org");

  // And when the only location resolves nowhere, the article is reported as
  // not retrievable rather than as forbidden: an unresolvable name is an
  // upstream condition, not an attempt to reach inward.
  const unresolvable = await gatewayRequest(base, { openAccessPdfDoi: "10.1234/nowhere" });
  assert.equal(unresolvable.status, 404);
  const failure = await unresolvable.json();
  assert.equal(failure.error.code, "public_source_pdf_not_open_access");
  assert.match(failure.error.message, /did not resolve/);
  assert.deepEqual(fetched, ["good.example.org"]);
});

test("an open-access PDF is fetched over a socket pinned to the address checked when it connects", async (t) => {
  // DNS rebinding: the name answers a public address to the check and a
  // private one when the socket connects. A plain fetch resolves again, unchecked,
  // and would connect inward; the pinned transport resolves at connect time,
  // refuses, and connects nowhere (2026-09-28 review).
  /** @type {string[]} */
  const answers = [];
  const server = createServer(createPublicSourceGatewayHandler(
    { publicSourceCredentials: { unpaywall: "contact@example.test" } },
    runtimeManager(),
    {
      fetchImpl: async (url) => {
        if (String(url).startsWith("https://api.unpaywall.org/")) {
          return Response.json({ best_oa_location: { url_for_pdf: "https://rebinding.example.org/a.pdf", host_type: "repository" } });
        }
        throw new Error("a PDF is never fetched with a plain fetch");
      },
      // The default transport: the pinned one, resolving through this stub.
      resolveImpl: async (hostname) => {
        const address = answers.length === 0 ? "93.184.216.34" : "127.0.0.1";
        answers.push(`${hostname}=${address}`);
        return [{ address, family: 4 }];
      },
    },
  ));
  t.after(() => close(server));
  const base = await listen(server);

  const response = await gatewayRequest(base, { openAccessPdfDoi: "10.1234/rebinding" });
  assert.equal(response.status, 404);
  const failure = await response.json();
  assert.equal(failure.error.code, "public_source_pdf_not_open_access");
  // Refused by the connect-time check, not by a failed connection to 127.0.0.1:443.
  assert.match(failure.error.message, /rebinding\.example\.org: not publicly routable/);
  assert.doesNotMatch(failure.error.message, /unreachable/);
  assert.deepEqual(answers, ["rebinding.example.org=93.184.216.34", "rebinding.example.org=127.0.0.1"],
    "checked once before, and again by the socket itself");
});

// --- a source nobody configured is the researcher's to configure (2026-10-04) ---

/** A store that answers per user, and records who was asked for what. */
function ownCredentials(held, asked = []) {
  return {
    async resolveOwn(userId, connector) {
      asked.push([userId, connector]);
      return held[`${userId}:${connector}`] ?? null;
    },
  };
}

const twoUsers = {
  assertActiveModelGatewayToken(token) {
    if (token === "alice-token") return { userId: "alice", projectId: "p" };
    if (token === "bob-token") return { userId: "bob", projectId: "p" };
    throw new Error("invalid token");
  },
};

test("a refusal for an unconfigured source names it, says the researcher can add it, and says where", async (t) => {
  const server = createServer(createPublicSourceGatewayHandler({}, runtimeManager(), { fetchImpl: async () => { throw new Error("must not be called"); } }));
  const base = await listen(server);
  t.after(() => close(server));
  const cases = [
    [{ url: "https://uts-ws.nlm.nih.gov/rest/search/current?string=TP53", accept: ["application/json"], credentialProfile: "umls" }, "public_source_umls_credential_missing", /^UMLS is not configured/],
    [{ url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/literature", accept: ["application/json"], method: "POST", credentialProfile: "evimed-evidence", body: { query: "aspirin" } }, "public_source_evimed_evidence_credential_missing", /^EviMed 证据库 is not configured/],
    [{ openAccessPdfDoi: "10.1234/public" }, "public_source_unpaywall_credential_missing", /^Unpaywall is not configured/],
  ];
  for (const [body, code, sentence] of cases) {
    const answer = await gatewayRequest(base, body);
    assert.equal(answer.status, 503, code);
    const { error } = await answer.json();
    assert.equal(error.code, code);
    assert.match(error.message, sentence);
    assert.match(error.message, /the user can add their own credential under 设置 → 数据源/, code);
  }
});

test("a rate-ceiling key the researcher saved is sent where the deployment has none, and only for them", async (t) => {
  const seen = [];
  const asked = [];
  const held = { "alice:ncbi": "alice-ncbi-key", "alice:openfda": "alice-fda-key" };
  const make = (credentials) => createServer(createPublicSourceGatewayHandler({ publicSourceCredentials: credentials }, twoUsers, {
    fetchImpl: async (url) => { seen.push(new URL(url)); return Response.json({ ok: true }); },
    connectorCredentials: ownCredentials(held, asked),
  }));
  const ncbiRequest = { url: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=aspirin", accept: ["application/json"] };
  const fdaRequest = { url: "https://api.fda.gov/drug/event.json?limit=1", accept: ["application/json"] };

  const bare = make({});
  const bareBase = await listen(bare);
  t.after(() => close(bare));
  for (const request of [ncbiRequest, fdaRequest]) {
    assert.equal((await gatewayRequest(bareBase, request, "alice-token")).status, 200);
  }
  assert.equal(seen[0].searchParams.get("api_key"), "alice-ncbi-key", "NCBI: the value saved under 设置 → 数据源 is used");
  assert.equal(seen[1].searchParams.get("api_key"), "alice-fda-key", "openFDA: the same");
  // Bob saved nothing: anonymous, as before, and no empty key appended.
  seen.length = 0;
  assert.equal((await gatewayRequest(bareBase, ncbiRequest, "bob-token")).status, 200);
  assert.equal(seen[0].searchParams.has("api_key"), false);
  assert.ok(asked.some(([user, connector]) => user === "bob" && connector === "ncbi"));

  // Deployment first: with the deployment's key set, the researcher's is never consulted.
  const withKeys = make({ ncbi: "deployment-ncbi", openFda: "deployment-fda" });
  const withKeysBase = await listen(withKeys);
  t.after(() => close(withKeys));
  seen.length = 0;
  asked.length = 0;
  assert.equal((await gatewayRequest(withKeysBase, ncbiRequest, "alice-token")).status, 200);
  assert.equal((await gatewayRequest(withKeysBase, fdaRequest, "alice-token")).status, 200);
  assert.deepEqual(seen.map((url) => url.searchParams.get("api_key")), ["deployment-ncbi", "deployment-fda"]);
  assert.deepEqual(asked, []);
});

test("a store that cannot be read is the anonymous tier, never a failed request, for a rate-ceiling key", async (t) => {
  const seen = [];
  const server = createServer(createPublicSourceGatewayHandler({}, twoUsers, {
    fetchImpl: async (url) => { seen.push(new URL(url)); return Response.json({ ok: true }); },
    connectorCredentials: { async resolveOwn() { throw new Error("database down"); } },
  }));
  const base = await listen(server);
  t.after(() => close(server));
  const answer = await gatewayRequest(base, { url: "https://api.fda.gov/drug/event.json?limit=1", accept: ["application/json"] }, "alice-token");
  assert.equal(answer.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].searchParams.has("api_key"), false);
});

test("a researcher's mistyped rate-ceiling key is retried anonymously once; the deployment's own is not", async (t) => {
  const seen = [];
  const refuseKeyed = async (url) => {
    const keyed = new URL(url).searchParams.has("api_key");
    seen.push({ keyed });
    return keyed ? new Response("{}", { status: 403, headers: { "content-type": "application/json" } }) : Response.json({ ok: true });
  };
  const fdaRequest = { url: "https://api.fda.gov/drug/event.json?limit=1", accept: ["application/json"] };
  // Alice's own key is refused upstream: the request still works, anonymously.
  const own = createServer(createPublicSourceGatewayHandler({}, twoUsers, {
    fetchImpl: refuseKeyed, connectorCredentials: ownCredentials({ "alice:openfda": "typo-key" }),
  }));
  const ownBase = await listen(own);
  t.after(() => close(own));
  assert.equal((await gatewayRequest(ownBase, fdaRequest, "alice-token")).status, 200);
  assert.deepEqual(seen, [{ keyed: true }, { keyed: false }]);
  // The deployment's key refused is the operator's problem and surfaces as it always did.
  seen.length = 0;
  const deployment = createServer(createPublicSourceGatewayHandler({ publicSourceCredentials: { openFda: "deployment-key" } }, twoUsers, {
    fetchImpl: refuseKeyed, connectorCredentials: ownCredentials({ "alice:openfda": "typo-key" }),
  }));
  const deploymentBase = await listen(deployment);
  t.after(() => close(deployment));
  const refused = await gatewayRequest(deploymentBase, fdaRequest, "alice-token");
  assert.equal(refused.status, 400);
  assert.deepEqual(seen, [{ keyed: true }]);
  // A 404 or a 5xx is not a bad key: no second request.
  seen.length = 0;
  const unavailable = createServer(createPublicSourceGatewayHandler({}, twoUsers, {
    fetchImpl: async (url) => { seen.push(new URL(url).searchParams.has("api_key")); return new Response("{}", { status: 503, headers: { "content-type": "application/json" } }); },
    connectorCredentials: ownCredentials({ "alice:openfda": "good-key" }),
  }));
  const unavailableBase = await listen(unavailable);
  t.after(() => close(unavailable));
  assert.equal((await gatewayRequest(unavailableBase, fdaRequest, "alice-token")).status, 502);
  assert.deepEqual(seen, [true]);
});

test("the Unpaywall PDF path uses the researcher's own address where the deployment has none", async (t) => {
  const lookups = [];
  const pdf = Buffer.from("%PDF-1.4\npublic fixture\n%%EOF");
  const make = (credentials) => createServer(createPublicSourceGatewayHandler({ publicSourceCredentials: credentials }, twoUsers, {
    fetchImpl: async (url) => {
      lookups.push(new URL(url));
      return Response.json({ best_oa_location: { url_for_pdf: "https://repo.example/public.pdf" } });
    },
    resolveImpl: async () => [{ address: "93.184.216.34", family: 4 }],
    pdfTransport: fetchWebTransport(async () => new Response(pdf, { headers: { "content-type": "application/pdf" } })),
    connectorCredentials: ownCredentials({ "alice:unpaywall": "alice@lab.example" }),
  }));
  const bare = make({});
  const base = await listen(bare);
  t.after(() => close(bare));
  const own = await gatewayRequest(base, { openAccessPdfDoi: "10.1234/public" }, "alice-token");
  assert.equal(own.status, 200);
  assert.deepEqual(Buffer.from(await own.arrayBuffer()), pdf);
  assert.equal(lookups[0].searchParams.get("email"), "alice@lab.example", "the address she saved is the one Unpaywall is told");
  // Bob saved none and the deployment has none: refused by name, nothing asked of Unpaywall.
  lookups.length = 0;
  const refused = await gatewayRequest(base, { openAccessPdfDoi: "10.1234/public" }, "bob-token");
  assert.equal(refused.status, 503);
  assert.equal((await refused.json()).error.code, "public_source_unpaywall_credential_missing");
  assert.deepEqual(lookups, []);
  // Deployment first.
  const configured = make({ unpaywall: "ops@evimed.example" });
  const configuredBase = await listen(configured);
  t.after(() => close(configured));
  assert.equal((await gatewayRequest(configuredBase, { openAccessPdfDoi: "10.1234/public" }, "alice-token")).status, 200);
  assert.equal(lookups[0].searchParams.get("email"), "ops@evimed.example");
});

test("the EviMed evidence API takes the researcher's own key where the deployment has none, and the deployment's first", async (t) => {
  const seen = [];
  const request = {
    url: "https://www.evimed.com/api-evimed/medicine-api/ai-api/review/api/literature",
    accept: ["application/json"], method: "POST", credentialProfile: "evimed-evidence", body: { query: "aspirin" },
  };
  const make = (credentials) => createServer(createPublicSourceGatewayHandler({ publicSourceCredentials: credentials }, twoUsers, {
    fetchImpl: async (url, options) => { seen.push(options.headers.authorization ?? null); return Response.json({ code: 200, data: {} }); },
    connectorCredentials: ownCredentials({ "alice:evimed-evidence": "alice-evimed-key" }),
  }));
  const bare = make({});
  const base = await listen(bare);
  t.after(() => close(bare));
  assert.equal((await gatewayRequest(base, request, "alice-token")).status, 200);
  assert.deepEqual(seen, ["Bearer alice-evimed-key"]);
  const refused = await gatewayRequest(base, request, "bob-token");
  assert.equal(refused.status, 503, "bob has none: the literature search can fall back by name, not by silence");
  assert.equal((await refused.json()).error.code, "public_source_evimed_evidence_credential_missing");
  seen.length = 0;
  const configured = make({ evimedEvidence: "deployment-evimed-key" });
  const configuredBase = await listen(configured);
  t.after(() => close(configured));
  assert.equal((await gatewayRequest(configuredBase, request, "alice-token")).status, 200);
  assert.deepEqual(seen, ["Bearer deployment-evimed-key"]);
});

test("the gateway's profiles and the connector registry say the same thing", async () => {
  const { CONNECTOR_CREDENTIALS } = await import("@evimed/domain");
  const registry = new Set(CONNECTOR_CREDENTIALS.map((spec) => spec.id));
  const profiles = new Set(PUBLIC_SOURCE_CREDENTIAL_PROFILES.keys());
  // Every profile is a connector a researcher can hold a credential for...
  assert.deepEqual([...profiles].filter((id) => !registry.has(id)), []);
  // ...and the only connectors with no profile are the two rate-ceiling keys,
  // which the gateway adds by host (an optional key must not make its host
  // refuse every request that carries none).
  assert.deepEqual([...registry].filter((id) => !profiles.has(id)).sort(), ["ncbi", "openfda"]);
});
