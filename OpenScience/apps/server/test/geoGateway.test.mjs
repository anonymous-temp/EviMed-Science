// `/internal/geo/v1` against doubles over real HTTP: the runtime's token is
// the only credential and names the project, the module off or closed to the
// account reads `geo_disabled`, a conversation outside a GEO project reads
// `geo_no_project`, calls are bounded and validated by closed vocabularies,
// and a failure underneath reaches the run only as `geo_gateway_unavailable`.
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { classifyEvidenceSourceError } from "@evimed/domain";
import { GEO_GATEWAY_PATH, GEO_GATEWAY_WINDOW_LIMITS, createGeoGatewayHandler, geoGatewayProviderUrl, geoGatewayRoutePattern } from "../src/geoGateway.mjs";
import { GEO_READ_MAX_ITEMS, geoAudienceAllows } from "../src/geoService.mjs";
import { HttpError } from "../src/security.mjs";

const TOKENS = { "token-alice": { userId: "alice", projectId: "p-geo" }, "token-plain": { userId: "alice", projectId: "p-plain" },
  "token-bob": { userId: "bob", projectId: "p-bob" } };
const runtimeManager = {
  assertActiveModelGatewayToken(/** @type {string} */ token) {
    const identity = /** @type {Record<string, any>} */ (TOKENS)[token];
    if (!identity) throw new Error("inactive");
    return identity;
  },
};

/** A geo module double whose store answers only alice's GEO project, and whose read enforces the real bound. */
function geoDouble(config, { failRead = null, failStep = null, social = null } = {}) {
  const calls = /** @type {any[]} */ ([]);
  const project = { id: "geo_1", userId: "alice", projectId: "p-geo", product: {}, engines: ["deepseek"] };
  return {
    calls,
    geo: {
      store: {
        async projectByControlProject(/** @type {string} */ userId, /** @type {string} */ projectId) {
          return userId === project.userId && projectId === project.projectId ? project : null;
        },
        async requestResearch(/** @type {string} */ _userId, /** @type {string} */ id, /** @type {any} */ input, /** @type {any} */ options) {
          calls.push(["requestResearch", id, input.question, options ?? null]);
          return input.question === "over the limit"
            ? { request: null, capped: true, notice: "This project already has 3 research tasks queued or running (the limit is 3)." }
            : { request: { id: "run:research:one", status: "pending" }, notice: null };
        },
        async setStep(/** @type {string} */ id, /** @type {string} */ step, /** @type {any} */ fields) {
          if (failStep) throw failStep;
          calls.push(["setStep", id, step, fields.status]);
          return { ...project, steps: { [step]: fields } };
        },
      },
      service: {
        counters: { writes: 0, writeIssues: 0, ignoredFields: 0, declinedFields: 0 },
        noteWriteFields(/** @type {string} */ what, /** @type {any} */ result) {
          calls.push(["noteWriteFields", what, result.ok]);
        },
        allows: (/** @type {any} */ user) => geoAudienceAllows(config, user),
        async runtimeRead(/** @type {any} */ target, /** @type {string} */ what, /** @type {any} */ filter) {
          if (failRead) throw failRead;
          if ((filter.limit ?? 20) > GEO_READ_MAX_ITEMS) throw new Error("a double must refuse what the real store refuses");
          calls.push(["read", target.id, what, filter]);
          return { items: [], more: false };
        },
      },
      social,
    },
  };
}

/** @param {any} handler */
async function serve(t, handler) {
  const server = http.createServer((req, res) => { void handler(req, res, (/** @type {any} */ failure) => failures.push(failure)); });
  const failures = /** @type {any[]} */ ([]);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => new Promise((resolve) => server.close(() => resolve(undefined))));
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  /** @param {string} operation @param {unknown} body @param {string | null} [token] */
  const post = async (operation, body, token = "token-alice", method = "POST") => {
    const response = await fetch(`${base}${GEO_GATEWAY_PATH}/${operation}`, {
      method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  return { post, failures };
}

const on = { geoEnabled: true, geoAudience: "all", operatorUsers: [], geoPreviewUsers: [], geoSocialTimeoutMs: 2_000 };

test('signal material reads require the bound context and reject current-data selectors', async t => {
  const { geo, calls } = geoDouble(on), { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  const filter = { planContextRef: 'gpc_' + 'a'.repeat(64), targetKey: 'target_exact', offset: 2, limit: 1 };
  assert.equal((await post('read', { what: 'signal', filter })).status, 200);
  assert.deepEqual(calls.at(-1), ['read', 'geo_1', 'signal', filter]);
  for (const body of [{ what: 'signal' }, { what: 'signal', filter: { ...filter, round: 'latest' } },
    { what: 'signal', filter: { ...filter, targetKey: '' } }, { what: 'claims', filter }, { what: 'analysis', filter }]) {
    assert.equal((await post('read', body)).status, 400);
  }
});

test('selected analysis descriptors pass intact and cannot leak into another read or frozen input', async t => {
  const { geo, calls } = geoDouble(on);
  const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  for (const filter of [{ viewId: 'V02', timeGrain: 'round', dimension: 'engine' }, { viewId: 'V05', dimension: 'group', entityKind: 'generic', entityKey: 'Preserved generic' }]) {
    assert.equal((await post('read', { what: 'analysis', filter })).status, 200);
    const forwarded = calls.at(-1)[3];
    for (const [key, value] of Object.entries(filter)) assert.equal(forwarded[key], value);
  }
  for (const filter of [{ timeGrain: 'round' }, { entityKind: 'generic', entityKey: 'name' }]) assert.equal((await post('read', { what: 'snapshots', filter })).status, 400);
  assert.equal((await post('read', { what: 'analysis', filter: { planContextRef: `gpc_${'a'.repeat(64)}`, timeGrain: 'round' } })).status, 400);
});

test('frozen object continuation forwards its exact row and refuses selection replacement',async t=>{
  const {geo,calls}=geoDouble(on),{post}=await serve(t,createGeoGatewayHandler(on,runtimeManager,{geo}));
  const filter={planContextRef:`gpc_${'a'.repeat(64)}`,rowKey:'same-claim',columnKey:'objects',offset:51,limit:37};
  assert.equal((await post('read',{what:'analysis',filter})).status,200);
  assert.deepEqual(calls.at(-1),['read','geo_1','analysis',filter]);
  for(const bad of [{...filter,columnKey:'observations'},{...filter,rowKey:null},{...filter,round:'latest'},
    {...filter,viewId:'V16'},{...filter,expectedDigest:'a'.repeat(64)}])assert.equal((await post('read',{what:'analysis',filter:bad})).status,400);
});

test("exact member continuation can reach every observation in a bounded selection", async (t) => {
  const { geo, calls } = geoDouble(on);
  const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  const filter = { selectionRef: "gsel_one", member: { metricId: "M-06", scope: "project", observationDate: "2026-10-01" }, offset: 19_950, limit: 50 };
  assert.equal((await post("read", { what: "snapshots", filter })).status, 200);
  assert.deepEqual(calls[0][3], filter);
  assert.equal((await post("read", { what: "snapshots", filter: { ...filter, member: { ...filter.member, observationDate: "" } } })).status, 400);
  assert.equal((await post("read", { what: "snapshots", filter: { ...filter, offset: 20_001 } })).status, 400);
  const sourceFilter = { selectionRef: "gsel_one", sourceId: "source_one", answerLimit: 1, answerOffset: 200 };
  assert.equal((await post("read", { what: "sources", filter: sourceFilter })).status, 200);
  assert.deepEqual(calls[1][3], sourceFilter);
});

test("the gateway address is the model gateway's server, and only when the module is on", () => {
  assert.equal(geoGatewayProviderUrl({ geoEnabled: true, modelGatewayInternalUrl: "http://open-science-web:8787/internal/model/v1" }),
    "http://open-science-web:8787/internal/geo/v1");
  assert.equal(geoGatewayProviderUrl({ geoEnabled: false, modelGatewayInternalUrl: "http://open-science-web:8787/internal/model/v1" }), "");
  assert.equal(geoGatewayProviderUrl({ geoEnabled: true, modelGatewayInternalUrl: "http://user:fake@host/internal/model/v1" }), "");
  assert.equal(geoGatewayRoutePattern("/internal/geo/v1/read"), "/internal/geo/v1/read");
  assert.equal(geoGatewayRoutePattern("/internal/geo/v1/anything-else"), "/internal/geo/v1/:operation", "a label is bounded");
});

test("the runtime's own token is the only way in, and it names the project", async (t) => {
  const { geo, calls } = geoDouble(on);
  const { post, failures } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  assert.deepEqual((await post("read", { what: "claims" }, null)).body.code, "geo_gateway_token_missing");
  assert.deepEqual((await post("read", { what: "claims" }, "token-stolen")).body.code, "geo_gateway_token_invalid");
  const plain = await post("read", { what: "claims" }, "token-plain");
  assert.deepEqual([plain.status, plain.body.code], [404, "geo_no_project"], "a conversation outside a GEO project");
  const read = await post("read", { what: "claims", filter: { engine: "deepseek", limit: 50 } });
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.data, { what: "claims", items: [], more: false });
  assert.deepEqual(calls, [["read", "geo_1", "claims", { engine: "deepseek", limit: 50 }]]);
  assert.equal((await post("nothing", {})).status, 404);
  assert.equal((await post("read", null, "token-alice", "GET")).status, 404, "POST only");
  assert.ok(failures.some((failure) => failure.code === "geo_no_project"), "failures reach the platform's ledger");
});

test('D3 native analysis descriptors retain the selected owned metric through closed gateway fields', async t => {
  const {geo,calls}=geoDouble(on),{post}=await serve(t,createGeoGatewayHandler(on,runtimeManager,{geo}));
  for(const filter of [{viewId:'V20',selectionRef:'gsel_d3',sourceRelationship:'all'}, {viewId:'V21',selectionRef:'gsel_d3'},
    ...['M-08','M-08S'].map(ownedMetricId=>({viewId:'V21',ownedMetricId,selectionRef:'gsel_d3',rowKey:'exact-group',columnKey:'owned',expectedDigest:'a'.repeat(64)}))]) {
    const result=await post('read',{what:'analysis',filter});assert.equal(result.status,200,JSON.stringify(result.body));
    const forwarded=calls.at(-1)[3];for(const [key,value]of Object.entries(filter))assert.equal(forwarded[key],value);
    if(filter.viewId==='V21')assert.equal(forwarded.ownedMetricId,filter.ownedMetricId??'M-08');
  }
  const count=calls.length;
  for(const filter of [{viewId:'V21',ownedMetricId:'M-09'},{viewId:'V20',ownedMetricId:'M-08'}, {viewId:'V99'},
    {ownedMetricId:'M-08'},{viewId:'V21',ownedMetricId:'M-08S',planContextRef:'gpc_'+'a'.repeat(64)}]) {
    const result=await post('read',{what:'analysis',filter});assert.equal(result.status,400);assert.equal(result.body.code,'geo_read_filter_invalid');
  }
  assert.equal((await post('read',{what:'claims',filter:{viewId:'V21',ownedMetricId:'M-08S'}})).status,400);
  assert.equal(calls.length,count,'invalid descriptors never reach runtimeRead');
});

test("off, or not open to the account, every operation says geo_disabled", async (t) => {
  const off = { ...on, geoEnabled: false };
  const { post } = await serve(t, createGeoGatewayHandler(off, runtimeManager, { geo: geoDouble(off).geo }));
  for (const operation of ["read", "write", "social"]) {
    const answer = await post(operation, {});
    assert.deepEqual([answer.status, answer.body.code], [503, "geo_disabled"], operation);
  }
  const { post: nothing } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: null }));
  assert.equal((await nothing("read", { what: "claims" })).body.code, "geo_disabled", "not composed");
  const operators = { ...on, geoAudience: "operators", operatorUsers: ["bob"] };
  const { post: narrow } = await serve(t, createGeoGatewayHandler(operators, runtimeManager, { geo: geoDouble(operators).geo }));
  assert.equal((await narrow("read", { what: "claims" })).body.code, "geo_disabled", "alice is not an operator");
});

test("reads and writes are refused whole only when the call itself cannot be read", async (t) => {
  const { geo, calls } = geoDouble(on);
  const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  const refused = async (/** @type {string} */ operation, /** @type {unknown} */ body, /** @type {string} */ code, status = 400) => {
    const answer = await post(operation, body);
    assert.deepEqual([answer.status, answer.body.code], [status, code], JSON.stringify(body));
  };
  await refused("read", { what: "passwords" }, "geo_read_what_invalid");
  await refused("read", { what: "claims", extra: 1 }, "geo_request_invalid");
  await refused("read", { what: "claims", filter: { engine: "bing" } }, "geo_read_filter_invalid");
  await refused("read", { what: "claims", filter: { pool: "P9" } }, "geo_read_filter_invalid");
  await refused("read", { what: "claims", filter: { limit: GEO_READ_MAX_ITEMS + 1 } }, "geo_read_filter_invalid");
  await refused("read", { what: "claims", filter: { round: "../../etc" } }, "geo_read_filter_invalid");
  await refused("read", { what: "claims", filter: { sql: "1" } }, "geo_read_filter_invalid");
  // an action is named by its key, as the list shows it: nothing else is one
  await refused("read", { what: "actions", filter: { key: "../../etc/passwd" } }, "geo_read_filter_invalid");
  await refused("read", { what: "actions", filter: { key: "fill_gap:ggr_1" } }, "geo_read_filter_invalid");
  await refused("read", { what: "actions", filter: { key: 7 } }, "geo_read_filter_invalid");
  await refused("read", { what: "actions", filter: { key: `fill_gap:${"g".repeat(81)}:benefit_only` } }, "geo_read_filter_invalid");
  await refused("write", { what: "passwords" }, "geo_write_what_invalid");
  await refused("write", { what: "claims", items: [{}], data: {} }, "geo_write_payload_invalid");
  await refused("write", { what: "claims", data: {} }, "geo_write_payload_invalid");
  const huge = await post("write", { what: "claims", items: [{ claimKey: "x".repeat(400 * 1024) }] });
  assert.deepEqual([huge.status, huge.body.code], [413, "geo_request_too_large"]);
  // A write whose one item is wrong is a 200 that wrote nothing and says why.
  const step = await post("write", { what: "step", data: { step: "diagnosis", status: "done" } });
  assert.equal(step.status, 200);
  assert.equal(step.body.data.ok, false);
  assert.equal(step.body.data.issues[0].code, "refused");
  const good = await post("write", { what: "step", data: { step: "evidence", status: "running" } });
  assert.deepEqual([good.status, good.body.data.ok], [200, true]);
  assert.deepEqual(calls.filter((call) => call[0] === "setStep"), [["setStep", "geo_1", "evidence", "running"]]);
  assert.equal(geo.service.counters.writes, 2);
});

test("a round the project does not have is the filter being wrong; a failure underneath is only 'unavailable'", async (t) => {
  const reports = /** @type {string[]} */ ([]);
  const notFound = geoDouble(on, { failRead: new HttpError(404, "geo_round_not_found", "Round not found.") });
  const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: notFound.geo }));
  const answer = await post("read", { what: "diagnosis", filter: { round: "r-nope" } });
  assert.deepEqual([answer.status, answer.body.code], [400, "geo_read_filter_invalid"], "a route code never reaches a run");
  const broken = geoDouble(on, { failRead: Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" }) });
  const { post: down } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: broken.geo, report: (code) => reports.push(code) }));
  const failed = await down("read", { what: "claims" });
  assert.deepEqual([failed.status, failed.body.code], [503, "geo_gateway_unavailable"]);
  assert.equal(JSON.stringify(failed.body).includes("10.0.0.5"), false, "an internal address never reaches the run");
  assert.deepEqual(reports, ["ECONNREFUSED"]);
});

test("an action key is passed to the read as it was written; a key the project does not have is the filter being wrong", async (t) => {
  const { geo, calls } = geoDouble(on);
  const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  const key = "fill_gap:ggr_5cb286e63ea76584d2b0fea518fc9c64:benefit_only";
  const answer = await post("read", { what: "actions", filter: { key, limit: 1 } });
  assert.equal(answer.status, 200);
  assert.deepEqual(calls.at(-1), ["read", "geo_1", "actions", { key, limit: 1 }]);
  const missing = geoDouble(on, { failRead: new HttpError(404, "geo_action_not_found", "This project has no action with that key; read the list (no filter) and copy a key from it.") });
  const { post: absent } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: missing.geo }));
  const none = await absent("read", { what: "actions", filter: { key } });
  assert.deepEqual([none.status, none.body.code], [400, "geo_read_filter_invalid"], "a route code never reaches a run; the sentence does");
  assert.match(none.body.error, /no action with that key/);
});

test("a write the database refuses by a constraint of its own is the payload's fault, not an outage", async (t) => {
  // D-01: a `caregiver` group on a database whose CHECK predates the word came back as
  // `geo_gateway_unavailable` (503), the code that tells a run to give the data up.
  const reports = /** @type {string[]} */ ([]);
  const refusal = Object.assign(new Error('new row for relation "question_groups" violates check constraint "question_groups_audience_check"'),
    { code: "23514", table: "question_groups", constraint: "question_groups_audience_check" });
  const { geo } = geoDouble(on, { failStep: refusal });
  const { post, failures } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo, report: (code) => reports.push(code) }));
  const rejected = await post("write", { what: "step", data: { step: "evidence", status: "running" } });
  assert.deepEqual([rejected.status, rejected.body.code], [422, "geo_write_rejected"]);
  assert.match(rejected.body.error, /refused this write/);
  const heard = JSON.stringify(rejected.body);
  assert.equal(heard.includes("question_groups") || heard.includes("23514"), false, "which constraint refused it is the operator's");
  assert.deepEqual(reports, ["23514"], "the operator hears the SQLSTATE");
  assert.deepEqual(failures.map((failure) => [failure.code, failure.status]), [["geo_write_rejected", 422]]);
  assert.equal(classifyEvidenceSourceError(rejected.body.code), "terminal", "the payload is the run's to correct, not a source to wait for");

  // Any other failure underneath stays an outage: only an integrity violation says the payload is at fault.
  for (const code of ["57014", "ECONNREFUSED", "40P01", "22P02"]) {
    const outage = geoDouble(on, { failStep: Object.assign(new Error("boom"), { code }) });
    const { post: broken } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: outage.geo, report: (reported) => reports.push(reported) }));
    const answer = await broken("write", { what: "step", data: { step: "evidence", status: "running" } });
    assert.deepEqual([answer.status, answer.body.code], [503, "geo_gateway_unavailable"], code);
  }
});

test("the research limit is the deployment's, and a request over it is counted and answered with a notice (D-06)", async (t) => {
  const limited = { ...on, geoResearchMaxOpen: 3 };
  const { geo, calls } = geoDouble(limited);
  const { post } = await serve(t, createGeoGatewayHandler(limited, runtimeManager, { geo }));
  const queued = await post("write", { what: "research", data: { capabilityId: "adr-analysis", question: "fits" } });
  assert.deepEqual([queued.status, queued.body.data.ok, queued.body.data.capped], [200, true, undefined]);
  const capped = await post("write", { what: "research", data: { capabilityId: "adr-analysis", question: "over the limit" } });
  assert.deepEqual([capped.status, capped.body.data.ok, capped.body.data.capped], [200, false, true]);
  assert.match(capped.body.data.issues[0].message, /the limit is 3/);
  assert.deepEqual(calls.filter((call) => call[0] === "requestResearch").map((call) => call[3]), [{ maxOpen: 3 }, { maxOpen: 3 }], "the deployment's limit reaches the store");
  assert.equal(geo.service.counters.researchCapped, 1, "only the refusal is counted");
  // A configuration without the key leaves the store's own default.
  const plain = geoDouble(on);
  const { post: unconfigured } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: plain.geo }));
  await unconfigured("write", { what: "research", data: { capabilityId: "adr-analysis", question: "fits" } });
  assert.deepEqual(plain.calls.filter((call) => call[0] === "requestResearch").map((call) => call[3]), [null]);
});

test("each project has a per-minute ceiling per operation", async (t) => {
  const { geo } = geoDouble(on);
  const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  for (let index = 0; index < GEO_GATEWAY_WINDOW_LIMITS.write; index += 1) {
    assert.equal((await post("write", { what: "step", data: { step: "journey", status: "running" } })).status, 200);
  }
  const limited = await post("write", { what: "step", data: { step: "journey", status: "running" } });
  assert.deepEqual([limited.status, limited.body.code], [429, "geo_gateway_rate_limited"]);
  assert.equal((await post("read", { what: "claims" })).status, 200, "reads have their own ceiling");
});

test("the business switch relaxes GEO reads but retains paid-operation limits", async (t) => {
  const config = { ...on, businessRateLimitsEnabled: false };
  const { geo } = geoDouble(config);
  const { post } = await serve(t, createGeoGatewayHandler(config, runtimeManager, { geo }));
  for (let i = 0; i <= GEO_GATEWAY_WINDOW_LIMITS.read; i++) assert.equal((await post("read", { what: "claims" })).status, 200);
  for (let i = 0; i <= GEO_GATEWAY_WINDOW_LIMITS.write; i++) assert.equal((await post("write", { what: "step", data: { step: "journey", status: "running" } })).status, 200);
  for (let i = 0; i < GEO_GATEWAY_WINDOW_LIMITS.write; i++) assert.equal((await post("write", { what: "research", data: { capabilityId: "adr-analysis", question: "fits" } })).status, 200);
  assert.equal((await post("write", { what: "research", data: { capabilityId: "adr-analysis", question: "fits" } })).status, 429);
  const article = { path: "articles/checked.md", layer: "correction", title: "Correction", safety: "clear", contentSha256: "a".repeat(64) };
  Object.assign(geo, { articleExists: async (project, file) => project.id === "geo_1" && file === article.path });
  Object.assign(geo.store, {
    claimIds: async () => new Set(), query: async () => ({ rows: [] }),
    registerArticles: async (user, project, records) => {
      assert.deepEqual([user, project, records.map(row => row.path)], ["alice", "geo_1", [article.path]]);
      return ["art_1"];
    },
  });
  const register = (file, token = "token-alice") => post("write", { what: "articles", items: [{ ...article, path: file }] }, token);
  const registered = await register(article.path);
  assert.equal(registered.status, 200);
  assert.deepEqual(registered.body.data.ids, ["art_1"]);
  const missing = await register("articles/missing.md");
  assert.equal(missing.status, 200);
  assert.deepEqual(missing.body.data.ids, []);
  assert.ok(missing.body.data.issues.some(issue => issue.field === "path" && issue.code === "not_found"));
  assert.equal((await register(article.path, "token-plain")).body.code, "geo_no_project");
});

test("the social search needs a channel, validates its words, and answers within the channel's own time", async (t) => {
  const { geo: withoutChannel } = geoDouble(on);
  const { post: unconfigured } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: withoutChannel }));
  const refused = await unconfigured("social", { query: "降糖药", platforms: ["xhs"] });
  assert.deepEqual([refused.status, refused.body.code], [503, "social_posts_unconfigured"]);

  const searched = /** @type {any[]} */ ([]);
  const social = {
    configured: true,
    async search(/** @type {any} */ request) {
      searched.push(request);
      return { status: "collected", platforms: [{ platform: "xhs", status: "collected", posts: 1 }], posts: [{ platform: "xhs", url: "https://x", postId: "1" }] };
    },
  };
  const { geo } = geoDouble(on, { social });
  const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  const answer = await post("social", { query: "  二甲双胍   饭前 ", platforms: ["xhs"], sort: "latest", limit: 5 });
  assert.equal(answer.status, 200);
  // The token, never the request, names whose search it is: the job ledger and the Idempotency-Key are both under it.
  assert.deepEqual(searched, [{ query: "二甲双胍 饭前", platforms: ["xhs"], sort: "latest", limit: 5, scope: { userId: "alice", projectId: "p-geo" } }]);
  assert.equal(answer.body.data.status, "collected");
  assert.equal((await post("social", { query: "q".repeat(256), platforms: ["xhs", "douyin", "zhihu", "weibo", "bilibili", "wechat_channels"] })).status, 200);
  assert.equal(searched.at(-1).platforms.length, 6);
  // It reads no project data, so any conversation of an account the module is open to may ask.
  assert.equal((await post("social", { query: "降糖药", platforms: ["zhihu"] }, "token-plain")).status, 200);
  for (const [body, code] of [
    [{ query: "" }, "social_posts_query_invalid"], [{ query: "x".repeat(257) }, "social_posts_query_invalid"],
    [{ query: "q", platforms: ["tiktok"] }, "social_posts_platform_invalid"], [{ query: "q", platforms: ["xhs", "xhs"] }, "social_posts_platform_invalid"],
    [{ query: "q" }, "social_posts_platform_invalid"],
    [{ query: "q", platforms: ["xhs"], sort: "random" }, "social_posts_sort_invalid"], [{ query: "q", platforms: ["xhs"], limit: 51 }, "social_posts_limit_invalid"],
  ]) {
    const bad = await post("social", body);
    assert.deepEqual([bad.status, bad.body.code], [400, code], JSON.stringify(body));
  }
  // A channel that hangs is cut at its own timeout plus the gateway's margin.
  const hanging = geoDouble(on, { social: { configured: true, search: () => new Promise(() => {}) } });
  const { post: slow } = await serve(t, createGeoGatewayHandler({ ...on, geoSocialTimeoutMs: 100 }, runtimeManager, { geo: hanging.geo, budgetMs: 200 }));
  const timedOut = await slow("social", { query: "q", platforms: ["xhs"] });
  assert.deepEqual([timedOut.status, timedOut.body.code], [504, "geo_gateway_timeout"]);
});

test("a call names at most the deployment's bound of platforms, and says how many and why", async (t) => {
  const searched = /** @type {any[]} */ ([]);
  const social = { configured: true, async search(/** @type {any} */ request) { searched.push(request); return { status: "collected", platforms: [], posts: [] }; } };
  const { geo } = geoDouble(on, { social });
  const { post } = await serve(t, createGeoGatewayHandler({ ...on, geoSocialMaxPlatforms: 2 }, runtimeManager, { geo }));
  assert.equal((await post("social", { query: "q", platforms: ["xhs", "zhihu"] })).status, 200);
  const over = await post("social", { query: "q", platforms: ["xhs", "zhihu", "douyin"] });
  assert.deepEqual([over.status, over.body.code], [400, "social_posts_platform_invalid"]);
  assert.match(over.body.error, /At most 2 platforms per call/);
  assert.match(over.body.error, /another call/);
  assert.equal(searched.length, 1, "nothing was collected for the refused call");
  const one = await serve(t, createGeoGatewayHandler({ ...on, geoSocialMaxPlatforms: 1 }, runtimeManager, { geo }));
  assert.match((await one.post("social", { query: "q", platforms: ["xhs", "zhihu"] })).body.error, /At most 1 platform per call/);
  // The bound is never above the vocabulary's size, whatever the configuration says.
  const wide = await serve(t, createGeoGatewayHandler({ ...on, geoSocialMaxPlatforms: 99 }, runtimeManager, { geo }));
  assert.equal((await wide.post("social", { query: "q", platforms: ["xhs", "douyin", "zhihu", "weibo", "bilibili", "wechat_channels"] })).status, 200);
});

test("a pending social search is read on through social_job, under the token's user and project, and its refusals keep their names", async (t) => {
  const reads = /** @type {any[]} */ ([]);
  const JOB = "a".repeat(32);
  const social = {
    configured: true,
    async search() { return { status: "pending", reason: "pending", jobId: JOB, platforms: [{ platform: "xhs", status: "request_failed", posts: 0, reason: "pending" }], posts: [] }; },
    async job(/** @type {any} */ request) {
      reads.push(request);
      if (request.jobId === "b".repeat(32)) throw Object.assign(new Error("x"), { code: "social_posts_job_unknown" });
      if (request.jobId === "c".repeat(32)) throw Object.assign(new Error("x"), { code: "social_posts_job_unavailable" });
      if (request.jobId === "d".repeat(32)) throw Object.assign(new Error("x"), { code: "response_invalid" });
      return { query: "q", sort: "hot", status: "collected", platforms: [], posts: [{ platform: "xhs", postId: "1" }] };
    },
  };
  const { geo } = geoDouble(on, { social });
  const { post, failures } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
  const pending = await post("social", { query: "q", platforms: ["xhs"] });
  assert.deepEqual([pending.status, pending.body.data.status, pending.body.data.jobId], [200, "pending", JOB]);
  // It reads no project data either: a conversation outside a GEO project reads on its own jobs.
  const read = await post("social_job", { jobId: JOB }, "token-plain");
  assert.deepEqual([read.status, read.body.data.status, read.body.data.jobId, read.body.data.posts.length], [200, "collected", JOB, 1]);
  assert.deepEqual(reads, [{ jobId: JOB, scope: { userId: "alice", projectId: "p-plain" } }], "the scope is the token's");
  for (const [jobId, status, code] of [["b".repeat(32), 404, "social_posts_job_unknown"], ["c".repeat(32), 503, "social_posts_job_unavailable"], ["d".repeat(32), 503, "geo_gateway_unavailable"]]) {
    const answer = await post("social_job", { jobId });
    assert.deepEqual([answer.status, answer.body.code], [status, code], jobId);
  }
  assert.ok(failures.some((failure) => failure.code === "social_posts_job_unknown"), "the refusal reaches the ledger of failures by its code");
  for (const [body, code] of [[{}, "social_posts_job_invalid"], [{ jobId: "../x" }, "social_posts_job_invalid"], [{ jobId: JOB, query: "q" }, "geo_request_invalid"]]) {
    const bad = await post("social_job", body);
    assert.deepEqual([bad.status, bad.body.code], [400, code], JSON.stringify(body));
  }
  // Its own ceiling and the same channel check as the search.
  const { geo: withoutChannel } = geoDouble(on);
  const unconfigured = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo: withoutChannel }));
  assert.deepEqual([(await unconfigured.post("social_job", { jobId: JOB })).body.code], ["social_posts_unconfigured"]);
  assert.equal(geoGatewayRoutePattern("/internal/geo/v1/social_job"), "/internal/geo/v1/social_job");
  for (let index = 0; index < GEO_GATEWAY_WINDOW_LIMITS.social_job; index += 1) await post("social_job", { jobId: JOB });
  assert.equal((await post("social_job", { jobId: JOB })).body.code, "geo_gateway_rate_limited");
  assert.equal((await post("social", { query: "q", platforms: ["xhs"] })).status, 200, "a search has its own ceiling");
});

test("native import and explicit recovery refusals retain actionable messages without becoming outages", async (t) => {
  // Refusals the run corrects in its payload, including a round that cannot be planned as sent (they read 「gateway unavailable」).
  for (const [status, code] of [[400, "geo_question_import_invalid"], [400, "geo_diagnosis_invalid"], [409, "geo_contract_missing"],
    [400, "geo_recovery_invalid"], [409, "geo_round_empty"], [409, "geo_round_question_invalid"], [400, "geo_round_engine_invalid"], [400, "geo_round_too_large"]]) {
    const message = `Correct this request: ${code}`;
    const { geo } = geoDouble(on, { failStep: new HttpError(Number(status), String(code), message) });
    const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
    const answer = await post("write", { what: "step", data: { step: "evidence", status: "running" } });
    assert.deepEqual([answer.status, answer.body.code, answer.body.error], [status, "geo_write_payload_invalid", message]);
  }
  // Refusals with their own next step reach the run by name: a new request key, a used recovery, the person's acceptance.
  for (const [status, code] of [[409, "geo_request_key_conflict"], [409, "geo_recovery_exhausted"], [409, "geo_recovery_acknowledgment_required"]]) {
    const message = `Named refusal: ${code}`;
    const { geo } = geoDouble(on, { failStep: new HttpError(Number(status), String(code), message) });
    const { post } = await serve(t, createGeoGatewayHandler(on, runtimeManager, { geo }));
    const answer = await post("write", { what: "step", data: { step: "evidence", status: "running" } });
    assert.deepEqual([answer.status, answer.body.code, answer.body.error], [status, code, message]);
  }
});

test('a project token cannot turn an active other-session plan hint into scoped authority or omit the hint to mutate legacy plans', async t => {
  const {geo,calls} = geoDouble(on);
  let active = false;
  geo.service.planContexts = {activeScoped:async()=>active};
  const {post} = await serve(t,createGeoGatewayHandler(on,runtimeManager,{geo}));
  const hint = await post('write',{what:'strategy',data:{summary:'Forged'},planContextRef:`gpc_${'a'.repeat(64)}`,promptRequestId:'other-active-request'});
  assert.equal(hint.status,409); assert.equal(hint.body.code,'geo_plan_file_required');
  active = true;
  for (const what of ['strategy','actions','targets']) {
    const refused = await post('write',{what,data:{summary:'No hint'}});
    assert.equal(refused.status,409); assert.equal(refused.body.code,'geo_plan_file_required');
  }
  assert.equal(calls.some(call=>String(call[0]).includes('Strategy')),false);
  active = false;
  assert.notEqual((await post('write',{what:'actions',items:[]})).status,409,'legacy unbound path remains available');
});

test('error distribution and addressed diagnosis selectors stay on their own read contract',async t=>{
 const {geo,calls}=geoDouble(on),{post}=await serve(t,createGeoGatewayHandler(on,runtimeManager,{geo}));
 for(const [what,filter] of [['analysis',{viewId:'V13',errorFacet:'severity',errorView:'withdrawn'}],['diagnosis',{selectionRef:'gsel_exact',errorFingerprint:'rare',errorLimit:500,errorOffset:500}]]){
  assert.equal((await post('read',{what,filter})).status,200);for(const [key,value] of Object.entries(filter))assert.deepEqual(calls.at(-1)[3][key],value);
 }
 for(const [what,filter] of [['analysis',{viewId:'V16',errorFacet:'severity'}],['analysis',{viewId:'V13',errorView:'bad'}],['analysis',{viewId:'V13',errorFingerprint:'rare'}],['claims',{errorFingerprint:'rare'}],['analysis',{planContextRef:'gpc_'+'a'.repeat(64),viewId:'V13',errorView:'all'}]])assert.equal((await post('read',{what,filter})).status,400);
});

test('analytical reads reject every unsupported diagnosis-list filter instead of ignoring it',async t=>{
 const {geo,calls}=geoDouble(on),{post}=await serve(t,createGeoGatewayHandler(on,runtimeManager,{geo}));
 for(const filter of [{errorSeverities:['S4']},{errorStatuses:['open']},{errorTypes:['number']},{errorSearch:'x'},{errorLimit:5},{errorOffset:1},{questionId:'q'},{errorTrace:'traced'},{errorJudgmentState:'active'},{errorFingerprint:'f'}])assert.equal((await post('read',{what:'analysis',filter:{viewId:'V13',...filter}})).status,400);
 assert.equal(calls.length,0);
});

test('publication descriptors are scoped and unrelated legacy filters cannot silently narrow analytics',async t=>{
 const {geo,calls}=geoDouble(on),{post}=await serve(t,createGeoGatewayHandler(on,runtimeManager,{geo}));
 for(const filter of [{viewId:'V23',publicationFacet:'group'},{viewId:'V23',publicationFacet:'audience'},{viewId:'V23',publicationFacet:'channel'},{viewId:'V24'}]){
  assert.equal((await post('read',{what:'analysis',filter})).status,200);for(const [key,value] of Object.entries(filter))assert.equal(calls.at(-1)[3][key],value);
 }
 for(const filter of [{viewId:'V24',publicationFacet:'group'},{viewId:'V23',publicationFacet:'platform'},...['audience','sourceId','url','key','strategyVersion','member','answerLimit','answerOffset'].map(key=>({viewId:'V23',[key]:key==='strategyVersion'||key.endsWith('Limit')?1:'unapplied'})),{planContextRef:'gpc_'+'a'.repeat(64),publicationFacet:'group'}])assert.equal((await post('read',{what:'analysis',filter})).status,400);
});
