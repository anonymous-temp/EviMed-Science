import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createKbSearchRoutes, KB_SEARCH_API_PATH } from "../src/kbSearchRoutes.mjs";
import { createKbSearchService } from "../src/kbSearchService.mjs";
import { HttpError, sendError } from "../src/security.mjs";

const SOURCE = `src_${"a".repeat(32)}`;
const OTHER = `src_${"b".repeat(32)}`;

async function fixture(t, options = {}) {
  const calls = [];
  const store = {
    async ensureSessionUser(req, _res, settings) {
      assert.equal(settings.allowDevAuth, false);
      if (req.headers.cookie !== "session=owner") throw new HttpError(401, "authentication_required", "Sign in first.");
      return { user: { id: "owner" } };
    },
    async assertCsrf(req) {
      if (req.method === "POST" && req.headers["x-open-science-csrf"] !== "csrf") {
        throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
      }
    },
    async selectedProject(req, user) {
      assert.equal(user.id, "owner");
      const id = req.headers["x-open-science-project"] || "default";
      if (id !== "default" && id !== "owned") throw new HttpError(404, "project_not_found", "Project not found.");
      return { id, userId: user.id };
    },
  };
  const index = { async search(request) {
    calls.push(request);
    return { mode: "keyword", query: request.query, library: { documents: 1, searchable: 1, tokens: 42 },
      hits: [{ sourceId: SOURCE, title: "A source", page: 2, snippet: "The preserved text", start: 10, end: 28,
        score: 0.5, origin: "project", compiled: true, section: "Results", path: "/private/runtime/path", secret: "do-not-send" }],
      waiting: [{ sourceId: OTHER, title: "Still parsing", status: "pending", path: "/private/waiting" }],
      reranked: false, vectorSkipped: "internal-provider-code", note: "runtime-only instructions", files: ["private"] };
  } };
  const search = createKbSearchService({ kbSearchEnabled: true, kbSearchTimeoutMs: 1_000, ...options.config },
    { index: options.index === undefined ? index : options.index, sourceScope: options.sourceScope });
  const routes = createKbSearchRoutes({ store, search });
  const server = createServer(async (req, res) => {
    try {
      if (!await routes(req, res)) { res.writeHead(404); res.end(); }
    } catch (error) { sendError(res, error); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (body = { query: "question" }, { method = "POST", headers = {}, path = KB_SEARCH_API_PATH } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { "content-type": "application/json", cookie: "session=owner", "x-open-science-csrf": "csrf", ...headers },
      ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  return { calls, search, request };
}

test("app search uses the signed-in owner and selected project, asks for snippets and strips runtime-only fields", async (t) => {
  const f = await fixture(t);
  const response = await f.request({ query: " question ", limit: 3, sourceIds: [SOURCE] },
    { headers: { "x-open-science-project": "owned" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(f.calls, [{ userId: "owner", projectId: "owned", query: "question", limit: 3,
    sourceIds: [SOURCE], preferWholeDocuments: false }]);
  assert.deepEqual(response.body.data, { projectId: "owned", mode: "keyword", query: "question",
    library: { documents: 1, searchable: 1 }, hits: [{ sourceId: SOURCE, title: "A source", snippet: "The preserved text",
      start: 10, end: 28, score: 0.5, origin: "project", page: 2, section: "Results", compiled: true }],
    waiting: [{ sourceId: OTHER, title: "Still parsing", status: "pending" }], reranked: false });
  assert.doesNotMatch(JSON.stringify(response.body), /private|runtime-only|do-not-send|internal-provider/);
  assert.equal((await f.request()).body.data.projectId, "default");
});

test("no session, no CSRF, an unowned project or another method never reaches retrieval", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request(undefined, { headers: { cookie: "" } })).status, 401);
  assert.equal((await f.request(undefined, { headers: { "x-open-science-csrf": "" } })).status, 403);
  assert.equal((await f.request(undefined, { headers: { "x-open-science-project": "another-owner" } })).status, 404);
  assert.equal((await f.request(undefined, { method: "GET" })).status, 405);
  assert.deepEqual(f.calls, []);
});

test("identity, project and internal retrieval preferences cannot be supplied in a payload", async (t) => {
  const f = await fixture(t);
  for (const extra of [{ userId: "other" }, { projectId: "other" }, { preferWholeDocuments: true }]) {
    const answer = await f.request({ query: "q", ...extra });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.code, "kb_search_request_invalid");
  }
  assert.equal((await f.request({ query: "q", limit: 21 })).body.code, "kb_search_limit_invalid");
  assert.equal((await f.request({ query: "" })).body.code, "kb_search_query_invalid");
  assert.equal((await f.request("bad JSON")).body.code, "invalid_json");
  assert.equal((await f.request({ query: "q".repeat(20_000) })).status, 413);
  assert.deepEqual(f.calls, []);
});

test("saved source scope intersects requested documents and cannot broaden after an empty intersection", async (t) => {
  const f = await fixture(t, { sourceScope: async (identity, sessionId) => {
    assert.deepEqual(identity, { userId: "owner", projectId: "default" });
    assert.equal(sessionId, "session-one");
    return [SOURCE];
  } });
  await f.request({ query: "q", sessionId: "session-one", sourceIds: [OTHER] });
  assert.deepEqual(f.calls[0].sourceIds, []);
  await f.request({ query: "q", sessionId: "session-one" });
  assert.deepEqual(f.calls[1].sourceIds, [SOURCE]);
});

test("disabled, failed, unreadable scope and timeout states keep named errors without internal details", async (t) => {
  const disabled = await fixture(t, { index: null });
  assert.equal((await disabled.request()).body.code, "kb_search_disabled");
  const failed = await fixture(t, { index: { async search() { throw new Error("postgres://private:test-only-secret@internal-host"); } } });
  const answer = await failed.request();
  assert.equal(answer.status, 503);
  assert.equal(answer.body.code, "kb_search_unavailable");
  assert.doesNotMatch(JSON.stringify(answer.body), /private|secret|internal-host/);
  const scope = await fixture(t, { sourceScope: async () => { throw new Error("cannot read scope"); } });
  assert.equal((await scope.request({ query: "q", sessionId: "known" })).body.code, "kb_search_unavailable");
  assert.deepEqual(scope.calls, []);
  const slow = await fixture(t, { index: { search: () => new Promise(() => {}) } });
  assert.equal((await slow.request()).body.code, "kb_search_timeout");
});

test("runtime and app calls share the same per-project resource window", async (t) => {
  const f = await fixture(t);
  for (let n = 0; n < 120; n += 1) {
    await f.search({ userId: "owner", projectId: "default" }, { query: "q" }, { preferWholeDocuments: n % 2 === 0 });
  }
  assert.equal((await f.request()).body.code, "kb_search_rate_limited");
  assert.equal((await f.request(undefined, { headers: { "x-open-science-project": "owned" } })).status, 200);
});
