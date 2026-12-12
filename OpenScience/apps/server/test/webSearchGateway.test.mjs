// The open-web channel: DeepSeek's search API behind the control plane's gateway, its only engine since 2026-12-12 (the
// self-hosted SearXNG and Qwen's search on Bailian were deleted). It is the one evidence source that is not a
// bibliographic API, so it is also the one whose failure is easiest to misread: a run that gets an empty result set back
// has to be able to tell "the engine was not asked" from "nothing has been published on this".
//
// The answers replayed here were recorded from the live API on 2026-10-17 (fixtures/deepseek-tools); the statuses DeepSeek
// would not produce on request (403, 429, 5xx) are built on the error envelope it was recorded answering. The query
// operators (`lang:`, `after:`, `site:`) were checked against the live API from the production host on 2026-12-12.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import fc from "fast-check";
import { REFERENCE_PRICE_LIST, priceUsage } from "@evimed/domain";
import { DEEPSEEK_SEARCH_MAX_QUERY, createDeepSeekTools, deepseekResultDate, deepseekToolMetricFamilies } from "../src/deepseekTools.mjs";
import { providerRefusalCount } from "../src/providerRefusals.mjs";
import { createWebSearch, createWebSearchGatewayHandler, deepseekQuery, webSearchHasEngine, WEB_SEARCH_GATEWAY_PATH } from "../src/webSearchGateway.mjs";
import { webSearchGatewayEndpointUrl, webSearchGatewayProviderUrl } from "../src/runtimeManager.mjs";

const recorded = JSON.parse(await readFile(new URL("./fixtures/deepseek-tools/recorded-2026-10-17.json", import.meta.url), "utf8")).answers;
const KEY = "sk-test-only-deepseek-key";
const caller = { userId: "alice", projectId: "paper1", runId: null, dailyLimit: 0, weeklyLimit: 0 };
const identifying = { assertActiveModelGatewayToken: () => caller };
const rejecting = { assertActiveModelGatewayToken() { throw new Error("no such token"); } };
const configured = { webSearchTimeoutMs: 5_000, deepseekApiKey: KEY, deepseekBaseUrl: "https://api.deepseek.com" };
/** 2026-12-12 06:00 in Beijing. */
const NOW = new Date("2026-12-11T22:00:00Z");

function request(body, { method = "POST", path = WEB_SEARCH_GATEWAY_PATH, token = "runtime-token" } = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const stream = (async function* () { if (payload) yield Buffer.from(payload, "utf8"); })();
  return { method, url: path, headers: token ? { authorization: `Bearer ${token}` } : {}, [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator]() };
}

function response() {
  const chunks = [];
  return {
    statusCode: 0,
    headers: {},
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(chunk) { if (chunk) chunks.push(chunk); this.body = Buffer.concat(chunks).toString("utf8"); },
    json() { return JSON.parse(this.body); },
  };
}

function answer(payload, status = 200) {
  const body = JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, headers: new Headers({ "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }), text: async () => body, body: { cancel: async () => {} } };
}

/** A fetch that answers DeepSeek with `deepseek` (an answer, or a function of the request), recording what was sent. */
function upstream(deepseek) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), init });
    if (!String(url).startsWith("https://api.deepseek.com/")) throw new Error(`no other engine may be asked: ${url}`);
    return typeof deepseek === "function" ? deepseek(init) : deepseek;
  };
  return { sent, fetchImpl };
}

function fakeLedger({ refuse = null } = {}) {
  const calls = [];
  return {
    calls,
    async reserveModel(input) { calls.push(["reserve", input]); if (refuse) throw Object.assign(new Error("refused"), { code: refuse }); return { id: input.id }; },
    async settleModel(userId, id, input) { calls.push(["settle", { userId, id, ...input }]); },
    async markUncertain(userId, id, code, options) { calls.push(["uncertain", { userId, id, code, ...options }]); },
    async release(userId, id, code) { calls.push(["release", { userId, id, code }]); },
  };
}

async function search(config, fetchImpl, body, { usageLedger = null, deepseekTools = null, runtimeManager = identifying, requestOptions, onFailure } = {}) {
  const handler = createWebSearchGatewayHandler(config, runtimeManager, { fetchImpl, usageLedger, attributeRun: async () => "run-7", deepseekTools, now: () => NOW });
  const res = response();
  await handler(request(body, requestOptions), res, onFailure);
  return res;
}

test("a configured deployment returns DeepSeek's rows, its best first, a page once, with the day, the site and its authority", async () => {
  const rows = recorded["search-basic"].body.results;
  // DeepSeek returns the same page twice under another query string: one page, kept once.
  const doubled = { results: [...rows, { ...rows[1], url: `${rows[1].url}?from=share`, rerank_score: 0.1 }] };
  const { sent, fetchImpl } = upstream(answer(doubled));
  const res = await search(configured, fetchImpl, { query: "DeepSeek 2026-10-17 发布", limit: 6 });
  assert.equal(res.statusCode, 200);
  const { data, warnings } = res.json();
  assert.equal(data.results.length, rows.length, "the second copy of a page is not repeated");
  assert.ok(data.results.every((row) => row.engine === "deepseek"));
  const best = [...rows].sort((left, right) => right.rerank_score - left.rerank_score)[0];
  assert.equal(data.results[0].url, best.url, "DeepSeek's own ranking leads");
  const stcn = data.results.find((row) => row.url === "https://stcn.com/article/detail/4223928.html");
  assert.equal(stcn.publishedDate, "2026-10-17", "DeepSeek's 2026-10-16T16:00:00+00:00 is the 17th in Beijing, where the article is dated");
  assert.equal(stcn.site, "证券时报");
  assert.equal(stcn.authority, 4);
  assert.match(stcn.snippet, /V4\.1-Flash-1017/);
  assert.ok(!("rerankScore" in stcn), "the ordering key is not passed to the model");
  assert.deepEqual(data.engines, ["deepseek"]);
  assert.deepEqual(data.unresponsiveEngines, []);
  assert.equal(sent.length, 1, "one engine, asked once");
  assert.deepEqual(JSON.parse(sent[0].init.body), { query: "DeepSeek 2026-10-17 发布", count: 6 });
  assert.equal(sent[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.ok(!res.body.includes(KEY), "the key never leaves in the answer");
  assert.ok(warnings.some((warning) => /read a page before relying on it/.test(warning)));
});

test("an empty result set says so instead of reading as an unoccupied field", async () => {
  const res = await search(configured, upstream(answer({ results: [] })).fetchImpl, { query: "a topic nobody indexed" });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().data.results, []);
  assert.deepEqual(res.json().data.engines, []);
  assert.ok(res.json().warnings.some((warning) => /not evidence that the topic is unoccupied/.test(warning)));
});

test("a deployment without the engine refuses with a reason and names what can still be read", async () => {
  for (const config of [{ webSearchTimeoutMs: 5_000 }, { ...configured, deepseekApiKey: "" }, { ...configured, webSearchDeepseekEnabled: false },
    // The SearXNG address a deployment of before 2026-12-12 still carries in its .env answers nothing now.
    { webSearchTimeoutMs: 5_000, webSearchUrl: "http://open-science-web-search:8080/search" }]) {
    const { sent, fetchImpl } = upstream(answer(recorded["search-basic"].body));
    const res = await search(config, fetchImpl, { query: "anything" });
    assert.equal(res.statusCode, 503, JSON.stringify(config));
    assert.equal(res.json().code, "web_search_unconfigured");
    assert.match(res.json().error, /A page whose address is known can still be read; for published literature the bibliographic databases are one option/);
    assert.equal(sent.length, 0);
  }
});

test("the gateway rejects what it must, and takes the categories an older runtime still sends", async () => {
  const cases = [
    { name: "an unauthenticated caller", body: { query: "x" }, options: { runtimeManager: rejecting }, status: 401 },
    { name: "a caller with no token", body: { query: "x" }, options: { requestOptions: { token: "" } }, status: 401 },
    { name: "a GET", body: { query: "x" }, options: { requestOptions: { method: "GET" } }, status: 404 },
    { name: "another path", body: { query: "x" }, options: { requestOptions: { path: "/internal/search/v2/query" } }, status: 404 },
    { name: "an empty query", body: { query: "   " }, status: 400 },
    { name: "a query with a newline", body: { query: "a\nb" }, status: 400 },
    { name: "a limit past the cap", body: { query: "x", limit: 500 }, status: 400 },
    { name: "a category no runtime ever sent", body: { query: "x", categories: ["images"] }, status: 400 },
    { name: "a malformed language tag", body: { query: "x", language: "english" }, status: 400 },
    { name: "an unsupported time range", body: { query: "x", timeRange: "decade" }, status: 400 },
    { name: "a body that is not JSON", body: "{", status: 400 },
  ];
  for (const { name, body, options = {}, status } of cases) {
    const res = await search(configured, upstream(answer({ results: [] })).fetchImpl, body, options);
    assert.equal(res.statusCode, status, `${name} was not rejected: ${res.body}`);
  }
  const { sent, fetchImpl } = upstream(answer(recorded["search-basic"].body));
  const older = await search(configured, fetchImpl, { query: "x", categories: ["general", "science"] });
  assert.equal(older.statusCode, 200, "a runtime of an older image keeps searching through the switch");
  assert.deepEqual(JSON.parse(sent[0].init.body), { query: "x", count: 10 }, "the categories are not sent anywhere");
});

test("a query over 128 characters is refused by name before it leaves; 128 is within the engine's limit", async () => {
  const over = upstream(answer(recorded["search-basic"].body));
  const refused = await search(configured, over.fetchImpl, { query: "x".repeat(DEEPSEEK_SEARCH_MAX_QUERY + 1) });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().code, "web_search_query_invalid");
  assert.match(refused.json().error, /at most 128 characters; shorten it/);
  assert.equal(over.sent.length, 0, "DeepSeek answers such a query 400 (recorded); it is not asked");
  const exactly = await search(configured, upstream(answer(recorded["search-basic"].body)).fetchImpl, { query: "y".repeat(DEEPSEEK_SEARCH_MAX_QUERY) });
  assert.equal(exactly.statusCode, 200);
});

test("a time range and a language are DeepSeek's own operators, counted from Beijing's day; one that does not fit is named, never applied otherwise", async () => {
  assert.deepEqual(deepseekQuery({ query: "二甲双胍 心血管", language: "zh-CN", timeRange: "week" }, NOW),
    { engineQuery: "二甲双胍 心血管 after:2026-12-05 lang:zh", dropped: [] }, "06:00 on the 12th in Beijing, a week back");
  assert.deepEqual(deepseekQuery({ query: "q", language: null, timeRange: "day" }, new Date("2026-12-12T16:30:00Z")).engineQuery, "q after:2026-12-12",
    "00:30 on the 13th in Beijing: a day back is the 12th");
  assert.deepEqual(deepseekQuery({ query: "q", language: "en", timeRange: null }, NOW).engineQuery, "q lang:en");
  assert.deepEqual(deepseekQuery({ query: "q", language: null, timeRange: null }, NOW), { engineQuery: "q", dropped: [] });
  const tight = "x".repeat(DEEPSEEK_SEARCH_MAX_QUERY - 9);
  assert.deepEqual(deepseekQuery({ query: tight, language: "zh", timeRange: "year" }, NOW), { engineQuery: `${tight} lang:zh`, dropped: ["timeRange"] });

  const { sent, fetchImpl } = upstream(answer(recorded["search-basic"].body));
  const res = await search(configured, fetchImpl, { query: "x".repeat(DEEPSEEK_SEARCH_MAX_QUERY - 2), language: "zh", timeRange: "month" });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(sent[0].init.body).query, "x".repeat(DEEPSEEK_SEARCH_MAX_QUERY - 2), "neither filter fits: the words alone are sent");
  assert.ok(res.json().warnings.some((warning) => /no room for the time range and language filter/.test(warning)));
  assert.equal(res.json().data.timeRange, "month", "what was asked is reported as asked");
});

test("PROP-web-search-query: what DeepSeek is sent is within its limit, begins with the words as given, and adds only its operators", () => {
  fc.assert(fc.property(
    fc.string({ minLength: 1, maxLength: DEEPSEEK_SEARCH_MAX_QUERY }).map((value) => value.trim()).filter(Boolean),
    fc.option(fc.constantFrom("zh", "zh-CN", "en", "en-US", "ja"), { nil: null }),
    fc.option(fc.constantFrom("day", "week", "month", "year"), { nil: null }),
    fc.date({ min: new Date("2026-01-01T00:00:00Z"), max: new Date("2030-12-31T00:00:00Z"), noInvalidDate: true }),
    (query, language, timeRange, now) => {
      const { engineQuery, dropped } = deepseekQuery({ query, language, timeRange }, now);
      assert.ok(engineQuery.length <= DEEPSEEK_SEARCH_MAX_QUERY);
      assert.ok(engineQuery.startsWith(query));
      const added = engineQuery.slice(query.length).trim().split(" ").filter(Boolean);
      assert.ok(added.every((part) => /^after:\d{4}-\d{2}-\d{2}$/.test(part) || /^lang:[a-z]{2}$/.test(part)), engineQuery);
      assert.equal(added.length + dropped.length, (language ? 1 : 0) + (timeRange ? 1 : 0), "every filter is either sent or named");
    },
  ), { numRuns: 300 });
});

test("a refusal from DeepSeek is a named code with its status in the error ledger, never its words", async () => {
  const envelope = (status, type) => answer({ error: { message: "refused (request_id: <request-id>)", type, param: null, code: type } }, status);
  const cases = [[403, "web_search_content_refused", 403], [429, "web_search_rate_limited", 429], [500, "web_search_upstream_error", 502], [504, "web_search_timeout", 504], [401, "web_search_upstream_error", 502]];
  for (const [status, code, ours] of cases) {
    const failures = [];
    const res = await search(configured, upstream(status === 401 ? answer(recorded["search-bogus-key"].body, 401) : envelope(status, "x")).fetchImpl, { query: "q" },
      { onFailure: (failure) => failures.push(failure) });
    assert.equal(res.statusCode, ours, `DeepSeek ${status}`);
    assert.equal(res.json().code, code);
    assert.ok(!res.body.includes("request_id") && !res.body.includes("****"), "DeepSeek's own message, and even the masked key of a 401, are never passed on");
    assert.deepEqual(failures.map((failure) => [failure.code, failure.upstream]), [[code, { host: "api.deepseek.com", status }]]);
  }
  const before = providerRefusalCount("deepseek", 402);
  const broke = await search(configured, upstream(envelope(402, "insufficient_balance")).fetchImpl, { query: "q" });
  assert.equal(broke.statusCode, 502);
  assert.equal(providerRefusalCount("deepseek", 402), before + 1, "an exhausted balance is counted for the operator's alert, as the model gateway's is");
  const lost = await search(configured, upstream(() => { throw new TypeError("fetch failed"); }).fetchImpl, { query: "q" });
  assert.equal(lost.statusCode, 502);
  assert.equal(lost.json().code, "web_search_unavailable");
  const unreadable = await search(configured, upstream({ ...answer({}), text: async () => "<html>gateway</html>" }).fetchImpl, { query: "q" });
  assert.equal(unreadable.statusCode, 502);
  assert.equal(unreadable.json().code, "web_search_response_invalid");
});

test("each search is reserved at its per-request price as web-search and settled on success; a failure is released, a lost answer uncertain", async () => {
  const price = priceUsage({ resourceType: "tool-request", tool: "deepseek-search", requests: 1, peak: true }).cost;
  assert.equal(price, 0.005, "¥5 per thousand successful requests");
  let ledger = fakeLedger();
  let res = await search({ ...configured, userDailySpendLimit: 20, userRunSpendLimit: 5 }, upstream(answer(recorded["search-basic"].body)).fetchImpl, { query: "q" }, { usageLedger: ledger });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ledger.calls.map(([kind]) => kind), ["reserve", "settle"]);
  const [, reserve] = ledger.calls[0];
  assert.deepEqual([reserve.model, reserve.purpose, reserve.runId, reserve.priceVersion, reserve.estimatedCost, reserve.dailyLimit, reserve.runLimit],
    ["deepseek-search", "web-search", "run-7", REFERENCE_PRICE_LIST.version, price, 20, 5]);
  assert.match(reserve.requestFingerprint, /^[0-9a-f]{64}$/);
  const [, settle] = ledger.calls[1];
  assert.deepEqual([settle.id, settle.actualCost, settle.priced], [reserve.id, price, true]);
  assert.deepEqual(settle.usage, { cacheHitTokens: 0, cacheMissTokens: 0, completionTokens: 0 });

  for (const [status, code] of [[400, "provider_refused_400"], [429, "provider_refused_429"], [403, "provider_refused_403"], [500, "provider_failed_500"], [504, "provider_failed_504"]]) {
    ledger = fakeLedger();
    await search(configured, upstream(answer(recorded["search-too-long"].body, status)).fetchImpl, { query: "q" }, { usageLedger: ledger });
    assert.deepEqual(ledger.calls.map(([kind, input]) => [kind, input.code ?? null]), [["reserve", null], ["release", code]], `HTTP ${status}: DeepSeek bills only a successful request`);
  }
  // A 200 with no result is not billed either ("搜索无结果…不计费"); a 200 whose body cannot be read may have been.
  ledger = fakeLedger();
  res = await search(configured, upstream(answer({ results: [] })).fetchImpl, { query: "q" }, { usageLedger: ledger });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ledger.calls.map(([kind, input]) => [kind, input.code ?? null]), [["reserve", null], ["release", "provider_no_result"]]);
  ledger = fakeLedger();
  await search(configured, upstream({ ...answer({}), text: async () => "<html>gateway</html>" }).fetchImpl, { query: "q" }, { usageLedger: ledger });
  assert.deepEqual(ledger.calls.map(([kind, input]) => [kind, input.code ?? null]), [["reserve", null], ["uncertain", "response_usage_missing"]]);
  ledger = fakeLedger();
  await search(configured, upstream(() => { throw new TypeError("socket hang up"); }).fetchImpl, { query: "q" }, { usageLedger: ledger });
  assert.deepEqual(ledger.calls.map(([kind, input]) => [kind, input.code ?? null]), [["reserve", null], ["uncertain", "provider_response_incomplete"]]);
  assert.equal(ledger.calls[1][1].estimatedCost, price, "sent and lost: possibly served, bounded at one request");

  // Over budget: never sent, and a named refusal. Where the ledger is required and absent, DeepSeek is not called at all.
  let sent = 0;
  const counting = upstream(() => { sent += 1; return answer(recorded["search-basic"].body); });
  res = await search(configured, counting.fetchImpl, { query: "q" }, { usageLedger: fakeLedger({ refuse: "usage_budget_exceeded" }) });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().code, "web_search_unavailable");
  assert.match(res.json().error, /spending limit is reached/);
  res = await search({ ...configured, requireDurableUsageLedger: true }, counting.fetchImpl, { query: "q" });
  assert.equal(res.statusCode, 503);
  assert.equal(sent, 0, "a search the caps refuse never leaves");
});

test("the process holds half of DeepSeek's search rate: a burst waits its turn, and what would wait past two seconds is shed by name", async () => {
  let clock = 1_000_000;
  const waits = [];
  const tools = createDeepSeekTools(configured, { fetchImpl: upstream(answer(recorded["search-basic"].body)).fetchImpl, now: () => clock, wait: async (ms) => { waits.push(ms); } });
  // Fifty a second: slots 20 ms apart from one instant. The 2nd–101st wait 20…2000 ms; the 102nd would wait 2020 ms.
  const burst = await Promise.all(Array.from({ length: 102 }, () => search(configured, upstream(answer(recorded["search-basic"].body)).fetchImpl, { query: "q" }, { deepseekTools: tools })));
  assert.deepEqual(waits, Array.from({ length: 100 }, (_, index) => 20 * (index + 1)));
  assert.equal(burst.filter((res) => res.statusCode === 200).length, 101);
  const shed = burst.filter((res) => res.statusCode !== 200);
  assert.equal(shed.length, 1);
  assert.deepEqual([shed[0].statusCode, shed[0].json().code], [429, "web_search_rate_limited"]);
  const stats = tools.stats();
  assert.deepEqual(stats.limiter.search, { waited: 100, refused: 1 });
  assert.deepEqual([stats.outcomes.search.ok, stats.outcomes.search.shed], [101, 1]);
  assert.deepEqual(stats.limiter.fetch, { waited: 0, refused: 0 }, "fetch has a pacer of its own");
  const families = deepseekToolMetricFamilies(stats);
  assert.ok(families[0].series.some((row) => row.labels.tool === "search" && row.labels.outcome === "shed" && row.value === 1));
  clock += 5_000;
  const later = await search(configured, upstream(answer(recorded["search-basic"].body)).fetchImpl, { query: "q" }, { deepseekTools: tools });
  assert.equal(later.statusCode, 200, "the rate frees again as time passes");
});

test("DeepSeek's day is read in Beijing; any other instant passes unchanged", () => {
  assert.equal(deepseekResultDate("2026-10-16T16:00:00+00:00"), "2026-10-17");
  assert.equal(deepseekResultDate("2026-08-12T16:00:00+00:00"), "2026-08-13");
  assert.equal(deepseekResultDate("2026-10-17T08:34:00+00:00"), "2026-10-17T08:34:00+00:00");
  assert.equal(deepseekResultDate(null), null);
  assert.equal(deepseekResultDate("not a date"), null);
});

test("a runtime is offered web_search exactly when DeepSeek's search is there; the controller, holding no key, takes the address the web API decided", async () => {
  const internal = { webSearchGatewayInternalUrl: "http://open-science-web:8787/internal/search/v1/query" };
  const cases = [
    [{}, false],
    [{ deepseekApiKey: KEY }, true],
    [{ deepseekApiKey: KEY, webSearchDeepseekEnabled: false }, false],
    [{ webSearchUrl: "http://open-science-web-search:8080/search" }, false, "SearXNG is gone: its old address offers nothing"],
    [{ dashscopeApiKey: "sk-dashscope-not-real", webSearchBailianEnabled: true }, false, "Bailian's search is gone with it"],
  ];
  for (const [config, expected, why] of cases) {
    assert.equal(webSearchHasEngine(config), expected, why ?? JSON.stringify(config));
    assert.equal(webSearchGatewayProviderUrl({ ...internal, ...config }), expected ? internal.webSearchGatewayInternalUrl : "");
  }
  assert.equal(webSearchGatewayEndpointUrl(internal), internal.webSearchGatewayInternalUrl, "the route itself, engine or not: what the controller checks a sent address against");
});

test("ct-mix: the control plane searches in-process under its module's purpose and budget, charged to no run and to nobody's caps", async () => {
  const price = priceUsage({ resourceType: "tool-request", tool: "deepseek-search", requests: 1, peak: true }).cost;
  const ledger = fakeLedger();
  let attributed = 0;
  const service = createWebSearch({ ...configured, userDailySpendLimit: 20 }, { fetchImpl: upstream(answer(recorded["search-basic"].body)).fetchImpl,
    usageLedger: ledger, attributeRun: async () => { attributed += 1; return "run-7"; }, now: () => NOW });
  const frontierCaller = { userId: "operator", projectId: "evimed-frontier", runId: null, purpose: "frontier", moduleLimit: 300 };
  const answered = await service.search({ query: "国家药监局 批准上市", limit: 8, timeRange: "day", language: "zh-CN" }, { caller: frontierCaller });
  assert.ok(answered.data.results.length > 0);
  assert.equal(answered.data.timeRange, "day");
  const [kind, reserve] = ledger.calls[0];
  assert.equal(kind, "reserve");
  assert.deepEqual([reserve.purpose, reserve.runId, reserve.dailyLimit, reserve.weeklyLimit, reserve.runLimit, reserve.moduleLimit],
    ["frontier", null, 0, 0, 0, 300]);
  assert.deepEqual([reserve.userId, reserve.projectId, reserve.estimatedCost], ["operator", "evimed-frontier", price]);
  assert.equal(attributed, 0, "no run is looked for");
  assert.deepEqual(ledger.calls.map(([name]) => name), ["reserve", "settle"]);
  // The module's budget spent: DeepSeek is not asked, and the search is refused by name.
  const refused = createWebSearch(configured, { fetchImpl: upstream(answer(recorded["search-basic"].body)).fetchImpl,
    usageLedger: fakeLedger({ refuse: "usage_module_budget_exceeded" }) });
  await assert.rejects(refused.search({ query: "q" }, { caller: frontierCaller }), { code: "web_search_unavailable" });
  // A body the door would refuse is refused here too, by the same code.
  await assert.rejects(service.search({ query: "" }, { caller: frontierCaller }), { code: "web_search_query_invalid" });
  assert.equal(service.hasEngine, true);
});
