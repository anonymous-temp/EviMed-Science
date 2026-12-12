import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { KB_SEARCH_GATEWAY_PATH, createKbSearchGatewayHandler, kbSearchGatewayProviderUrl } from "../src/kbSearchGateway.mjs";

const SOURCE = `src_${"b".repeat(32)}`;
const runtimeManager = {
  assertActiveModelGatewayToken(token) {
    if (token !== "runtime-token") throw new Error("inactive");
    return { userId: "user-1", projectId: "project-1" };
  },
};

async function withGateway(t, { config = {}, index = null, goalStatus = null, sourceScope = undefined, contextFor = null } = {}) {
  const failures = [];
  const handler = createKbSearchGatewayHandler({ kbSearchEnabled: true, kbSearchTimeoutMs: 1_000, ...config }, runtimeManager, { index, sourceScope, contextFor, goalStatus });
  const server = createServer((req, res) => { void handler(req, res, (failure) => failures.push(failure)); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}${KB_SEARCH_GATEWAY_PATH}`;
  const call = async (body, { token = "runtime-token", method = "POST", path = KB_SEARCH_GATEWAY_PATH } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  return { url, call, failures };
}

test("the runtime's own token names the account and project searched, and the answer is the index's", async (t) => {
  const calls = [];
  const index = { async search(request) { calls.push(request); return { mode: "keyword", hits: [{ sourceId: SOURCE }] }; } };
  const { call } = await withGateway(t, { index });
  const answer = await call({ query: " 利伐沙班 ", limit: 3, sourceIds: [SOURCE, SOURCE] });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.data.hits, [{ sourceId: SOURCE }]);
  assert.deepEqual(calls, [{ userId: "user-1", projectId: "project-1", query: "利伐沙班", limit: 3, sourceIds: [SOURCE] }]);
  const defaults = await call({ query: "q" });
  assert.equal(defaults.status, 200);
  assert.deepEqual(calls[1], { userId: "user-1", projectId: "project-1", query: "q", limit: 8, sourceIds: null });
});

test('trusted project context excludes library before search and proves saved session scope independently', async t => {
  const calls = [], acceptSource = async () => true;
  let ordinaryScope = 0;
  const f = await withGateway(t, { index: { search: async input => { calls.push(input); return {}; } },
    // The sessionless check (`resolveConversationSourceScope`): null while no conversation of the project holds a selection.
    sourceScope: async (_identity, sessionId) => { ordinaryScope += 1; assert.ok(!sessionId); return null; }, contextFor: async identity => {
      assert.deepEqual(identity, { userId: 'user-1', projectId: 'project-1' });
      return { kind: 'geo-project', acceptSource, sourceScope: async id => {
        if (id !== 'proven-session') throw new Error('Session not proven');
        return [];
      } };
    } });
  assert.equal((await f.call({ query: 'q' })).status, 200);
  assert.equal(calls[0].includeLibrary, false); assert.equal(calls[0].acceptSource, acceptSource);
  assert.equal((await f.call({ query: 'q', sessionId: 'proven-session', sourceIds: [SOURCE] })).status, 200);
  assert.deepEqual(calls[1].sourceIds, []);
  assert.equal((await f.call({ query: 'q', sessionId: 'foreign-session' })).status, 503);
  assert.equal(calls.length, 2); assert.equal(ordinaryScope, 1, 'only the sessionless call asks the project-wide check; a session is proved by the shared context');
  assert.equal((await f.call({ query: 'q', includeLibrary: true })).status, 400);
});

test('a sessionless shared-context search is refused while a conversation of the project holds a selection', async t => {
  let held = true, searched = 0;
  const f = await withGateway(t, { index: { search: async () => { searched += 1; return {}; } },
    sourceScope: async (_identity, sessionId) => {
      if (sessionId) throw new Error('A session is the shared context\'s to prove');
      if (held) throw new Error('Knowledge tools require native session context.');
      return null;
    },
    contextFor: async () => ({ kind: 'geo-project', acceptSource: async () => true, sourceScope: async () => [SOURCE] }) });
  assert.equal((await f.call({ query: 'q' })).status, 503);
  assert.equal(searched, 0, 'no selection is broadened by leaving the session out');
  assert.equal((await f.call({ query: 'q', sessionId: 'proven-session' })).status, 200);
  held = false;
  assert.equal((await f.call({ query: 'q' })).status, 200);
  assert.equal(searched, 2);
});

test('an unavailable project policy never falls back to the ordinary source scope', async t => {
  for (const value of [null, {}, { kind: 'unknown' }, { kind: 'geo-project' }]) {
    let searched = false;
    const f = await withGateway(t, { index: { search: async () => { searched = true; return {}; } }, contextFor: async () => value });
    assert.equal((await f.call({ query: 'q' })).status, 503); assert.equal(searched, false);
  }
});

test("no token, a stale token, another route or another method is refused before the index is asked", async (t) => {
  let asked = 0;
  const { call } = await withGateway(t, { index: { async search() { asked += 1; return {}; } } });
  assert.deepEqual((await call({ query: "q" }, { token: "" })).body.code, "kb_search_gateway_token_missing");
  assert.deepEqual((await call({ query: "q" }, { token: "someone-elses" })).body.code, "kb_search_gateway_token_invalid");
  assert.equal((await call({ query: "q" }, { path: `${KB_SEARCH_GATEWAY_PATH}/x` })).status, 404);
  assert.equal((await call(null, { method: "GET" })).status, 404);
  assert.equal(asked, 0);
});

test("switched off, it says disabled and nothing else", async (t) => {
  const off = await withGateway(t, { config: { kbSearchEnabled: false }, index: { async search() { throw new Error("never"); } } });
  const answer = await off.call({ query: "q" });
  assert.equal(answer.status, 503);
  assert.equal(answer.body.code, "kb_search_disabled");
  assert.match(answer.body.error, /read and grep/);
  assert.equal((await off.call("not JSON")).body.code, "kb_search_disabled");
  assert.deepEqual(off.failures, [{ code: "kb_search_disabled", status: 503 }, { code: "kb_search_disabled", status: 503 }]);
  const unbuilt = await withGateway(t, { index: null });
  assert.equal((await unbuilt.call({ query: "q" })).body.code, "kb_search_disabled");
});

test("a request it cannot parse is named, field by field", async (t) => {
  const { call } = await withGateway(t, { index: { async search() { return {}; } } });
  for (const [body, code] of [
    ["not json", "kb_search_request_invalid"],
    [{ query: "q", extra: 1 }, "kb_search_request_invalid"],
    [{ query: "" }, "kb_search_query_invalid"],
    [{ query: "x".repeat(513) }, "kb_search_query_invalid"],
    [{ query: "q", limit: 21 }, "kb_search_limit_invalid"],
    [{ query: "q", limit: 1.5 }, "kb_search_limit_invalid"],
    [{ query: "q", sourceIds: ["../etc"] }, "kb_search_source_ids_invalid"],
  ]) {
    const answer = await call(body);
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal(answer.body.code, code, JSON.stringify(body));
  }
});

test("a slow or failing index is a named answer that says what the run can do instead", async (t) => {
  const slow = await withGateway(t, { config: { kbSearchTimeoutMs: 1_000 }, index: { search: () => new Promise(() => {}) } });
  const timedOut = await slow.call({ query: "q" });
  assert.equal(timedOut.status, 504);
  assert.equal(timedOut.body.code, "kb_search_timeout");
  const broken = await withGateway(t, { index: { async search() { throw new Error("connection to 10.0.0.5 refused: internal detail"); } } });
  const failed = await broken.call({ query: "q" });
  assert.equal(failed.status, 503);
  assert.equal(failed.body.code, "kb_search_unavailable");
  assert.doesNotMatch(JSON.stringify(failed.body), /10\.0\.0\.5|internal detail/, "an internal error never reaches the runtime");
});

test("a runaway loop is bounded per project, not per request", async (t) => {
  const { call } = await withGateway(t, { index: { async search() { return { mode: "keyword", hits: [] }; } } });
  let last;
  for (let attempt = 0; attempt < 121; attempt += 1) last = await call({ query: "q" });
  assert.equal(last.status, 429);
  assert.equal(last.body.code, "kb_search_rate_limited");
});

test("the runtime learns the route only when the switch is on and the address is sound", () => {
  const url = "http://open-science-web:8787/internal/kb/v1/search";
  assert.equal(kbSearchGatewayProviderUrl({ kbSearchEnabled: true, kbSearchGatewayInternalUrl: url }), url);
  assert.equal(kbSearchGatewayProviderUrl({ kbSearchEnabled: false, kbSearchGatewayInternalUrl: url }), "");
  assert.equal(kbSearchGatewayProviderUrl({ kbSearchEnabled: true, kbSearchGatewayInternalUrl: "http://user:fake@host/x" }), "");
  assert.equal(kbSearchGatewayProviderUrl({ kbSearchEnabled: true, kbSearchGatewayInternalUrl: "not a url" }), "");
});

test("saved conversation scope intersects requested sources before either search mode, including an empty intersection", async (t) => {
  const other = `src_${"c".repeat(32)}`;
  const calls = [];
  const { call } = await withGateway(t, {
    index: { async search(request) { calls.push(request); return { mode: "small-library", files: [] }; } },
    sourceScope: async (identity, sessionId) => {
      assert.deepEqual(identity, { userId: "user-1", projectId: "project-1" });
      assert.equal(sessionId, "selected-session");
      return [SOURCE];
    },
  });
  assert.equal((await call({ query: "q", sessionId: "selected-session" })).status, 200);
  assert.deepEqual(calls[0].sourceIds, [SOURCE]);
  await call({ query: "q", sessionId: "selected-session", sourceIds: [other] });
  assert.deepEqual(calls[1].sourceIds, [], "no overlap never broadens the library");
  const unavailable = await withGateway(t, {
    index: { search() { assert.fail("must not search without the scope"); } },
    sourceScope: async () => { throw new Error("database down"); },
  });
  assert.equal((await unavailable.call({ query: "q", sessionId: "selected-session" })).body.code, "kb_search_unavailable");
});


test("trusted owning-root scope remains selected or empty and unknown children fail closed", async t => {
  const { resolveConversationSourceScope } = await import("../src/sourceConversationContext.mjs");
  const records = { parent: { sourceScope: [SOURCE] }, empty: { sourceScope: [] }, normal: { sourceScope: null } };
  const sessions = { get: async (_project, id) => records[id], list: async () => Object.values(records) };
  const requests = [];
  const { call } = await withGateway(t, { index: { search: async request => { requests.push(request); return { files: [] }; } }, sourceScope: (_identity, id) => resolveConversationSourceScope(sessions, {}, id) });
  assert.equal((await call({ query: "q", sessionId: "parent" })).status, 200);
  assert.deepEqual(requests.at(-1).sourceIds, [SOURCE]);
  assert.equal((await call({ query: "q", sessionId: "empty" })).status, 200);
  assert.deepEqual(requests.at(-1).sourceIds, []);
  assert.equal((await call({ query: "q", sessionId: "normal" })).status, 200);
  assert.equal(requests.at(-1).sourceIds, null);
  const count = requests.length;
  assert.equal((await call({ query: "q", sessionId: "unknown-child" })).status, 503);
  assert.equal((await call({ query: "q" })).status, 503);
  assert.equal(requests.length, count);
});

test('goal lookup respects the runtime identity, session, switch and saved source selection', async t => {
  let calls = 0, selected = null;
  const deps = {index:{search:async()=>({mode:'empty'})}, sourceScope:async()=>selected,
    goalStatus:async(identity,session,query)=>{calls++; assert.equal(identity.projectId,'project-1');
      assert.equal(session,'owned'); assert.equal(query,'目标状态'); return [{sourceId:'goal-owned'}];}};
  const on = await withGateway(t,{...deps,config:{memoryGoalStatusEnabled:true}});
  const query = {query:'目标状态',sessionId:'owned'};
  assert.equal((await on.call(query)).body.data.researchGoals[0].sourceId,'goal-owned');
  assert.equal((await on.call({...query,sourceIds:[]})).body.data.researchGoals,undefined);
  assert.equal((await on.call({query:'目标状态'})).body.data.researchGoals,undefined);
  selected=[]; assert.equal((await on.call(query)).body.data.researchGoals,undefined);
  selected=null;
  const off = await withGateway(t,deps);
  assert.equal((await off.call(query)).body.data.researchGoals,undefined);
  assert.equal(calls,1);
});
