import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { createAiReactChatClient } from "../src/aiReactChatClient.mjs";

const endpoint = "https://evidence.example.test/api-evimed/ai-react/evidence/v1/chat/completions";
const apiKey = "service-credential-for-test";
const sessionId = "evidence-science-test-session";
const input = { sessionId, message: "What does the evidence say?" };
const reference = { refId: "REF-LIT-9", num: 1, type: "literature",
  fields: { title: "Trial", author: ["Smith, Jane"], doi: ["10.1000/example"], supportSpan: "A short source excerpt." } };
const frame = (delta = {}, extra = {}, finish = null) => ({
  id: sessionId, object: "chat.completion.chunk", created: 100, choices: [{ index: 0, delta, finish_reason: finish }], ...extra,
});
const sse = value => "data: " + (typeof value === "string" ? value : JSON.stringify(value)) + "\r\n\r\n";
const content = frame({ role: "assistant", content: "An answer.", content_section: "summary" });
const stop = frame({}, {}, "stop");
const good = sse(content) + sse(stop) + sse("[DONE]");
const response = (body, init) => new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" }, ...init });
const clientWith = fetchImpl => createAiReactChatClient({ endpoint, apiKey, fetchImpl });
const collect = async iterable => {
  const events = [];
  for await (const event of iterable) events.push(event);
  return events;
};

test("streams the real wire format across individual bytes and sends only the trusted request fields", async () => {
  const progress = { query_rewrite: { summary: "Searching." } };
  const source = ": comment\r\n\r\n" + sse(frame({}, { keepalive: true }))
    + sse(frame({ reasoning_content: "Searching." }, progress))
    + sse(frame({}, { subagent: { type: "BEGIN", name: "search" } }))
    + sse(content) + sse(frame({ role: "assistant", content: "医学🩺 [REF:REF-LIT-9:1]", content_section: "detail" }))
    + sse(frame({}, { references: [reference] })) + sse(stop) + sse("[DONE]");
  const body = new ReadableStream({
    start(controller) {
      for (const byte of Buffer.from(source)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const userId = "5773064745007712001";
  const calls = [];
  const client = clientWith(async (...args) => { calls.push(args); return response(body); });
  const events = await collect(client.streamTurn({ ...input, userId, token: "browser-token", endpoint: "https://ignored.invalid",
    fileIds: ["unverified-file"], headers: { cookie: "browser-cookie" } }));
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, endpoint);
  assert.deepEqual(options.headers, { authorization: "Bearer " + apiKey, accept: "text/event-stream", "content-type": "application/json" });
  assert.equal(options.redirect, "error");
  assert.equal(options.method, "POST");
  assert.equal(options.credentials, "omit");
  assert.deepEqual(JSON.parse(options.body), { ...input, userId });
  assert.deepEqual(events, [
    { type: "session", sessionId }, { type: "progress", text: "Searching." },
    { type: "text", text: "An answer.", section: "summary" },
    { type: "text", text: "医学🩺 [REF:REF-LIT-9:1]", section: "detail" },
    { type: "references", references: [reference] }, { type: "done" },
  ]);
});

test("public research queries omit userId and read multiline data and LF-separated events", async () => {
  const body = good.replaceAll("\r\n", "\n").replace('"choices":', '\ndata: "choices":');
  const client = clientWith(async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), input);
    return response(body);
  });
  assert.equal((await collect(client.streamTurn(input))).at(-1).type, "done");
});

test("does not mistake keepalive, progress, references, or an unexpected EOF for a successful answer", async () => {
  for (const [body, code] of [
    [sse(frame({}, { keepalive: true })) + sse(stop) + sse("[DONE]"), "ai_react_invalid_stream"],
    [sse(frame({ reasoning_content: "Thinking" })) + sse(frame({}, { references: [reference] })) + sse(stop) + sse("[DONE]"), "ai_react_invalid_stream"],
    [sse(content) + sse("[DONE]"), "ai_react_invalid_stream"],
    [sse(content) + sse(stop), "ai_react_stream_truncated"],
    [sse(content) + sse(stop) + "data: [DONE]", "ai_react_stream_truncated"],
    [sse({ ...content, id: "another-owner-session" }), "ai_react_invalid_stream"],
    [sse(content) + sse({ ...stop, id: "another-owner-session" }), "ai_react_invalid_stream"],
    [sse(frame({}, { references: [{ ...reference, num: "1" }] })), "ai_react_invalid_stream"],
    [sse("not-json"), "ai_react_invalid_stream"],
    [sse(content) + sse(stop) + sse(content) + sse("[DONE]"), "ai_react_invalid_stream"],
    [Buffer.from([0xe8, 0xaf]), "ai_react_invalid_stream"],
    [Buffer.from([0xe8, 0, 0]), "ai_react_invalid_stream"],
  ]) {
    await assert.rejects(collect(clientWith(async () => response(body)).streamTurn(input)), { code });
  }
});

test("partial and failed final events keep their state even when followed by DONE; upstream error text stays private", async () => {
  for (const status of ["partial", "failed"]) {
    const failure = frame({}, { answer_status: status, error: { code: "generation", message: "sensitive upstream message", retryable: true } }, "error");
    const chunks = sse(content) + sse(failure) + sse("[DONE]");
    const events = [];
    await assert.rejects(async () => {
      for await (const event of clientWith(async () => response(chunks)).streamTurn(input)) events.push(event);
    }, error => error.code === "ai_react_generation_" + status && !error.message.includes("sensitive"));
    assert.deepEqual(events, [{ type: "session", sessionId }, { type: "text", text: "An answer.", section: "summary" }]);
  }
});

test("denied HTTP responses, bad content types and transport failures never expose upstream secrets or replay the turn", async () => {
  for (const [factory, code] of [
    [() => response("private body", { status: 401 }), "ai_react_credential_rejected"],
    [() => response("private body", { status: 403 }), "ai_react_credential_rejected"],
    [() => response("private body", { status: 429 }), "ai_react_rate_limited"],
    [() => response("private body", { status: 503 }), "ai_react_unavailable"],
    [() => response("private body", { headers: { "content-type": "application/json" } }), "ai_react_invalid_stream"],
    [() => { throw new Error("private upstream " + apiKey); }, "ai_react_unavailable"],
  ]) {
    let calls = 0;
    await assert.rejects(collect(clientWith(async () => { calls++; return factory(); }).streamTurn(input)),
      error => error.code === code && !/private|credential-for-test/.test(error.message));
    assert.equal(calls, 1);
  }
});

test("invalid config, absent/invalid input or an already cancelled signal do not send a request", async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; throw new Error("unexpected fetch"); };
  for (const options of [{ endpoint: "", apiKey }, { endpoint, apiKey: "" }, { endpoint: "http://public.example.test/chat", apiKey },
    { endpoint: "https://user:example-pass@example.test/chat", apiKey }, { endpoint: endpoint + "?key=secret", apiKey }]) {
    await assert.rejects(collect(createAiReactChatClient({ ...options, fetchImpl }).streamTurn(input)), { code: "ai_react_unconfigured" });
  }
  for (const changes of [{ message: "" }, { sessionId: " " }, { userId: 5773064745007712001n }]) {
    await assert.rejects(collect(clientWith(fetchImpl).streamTurn({ ...input, ...changes })), { code: "ai_react_invalid_input" });
  }
  await assert.rejects(collect(clientWith(fetchImpl).streamTurn({ ...input, signal: AbortSignal.abort() })), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("rejects an oversized frame and cancels the upstream body even before a boundary", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from("data: " + "a".repeat(4 * 1024 * 1024))); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(collect(clientWith(async () => response(body)).streamTurn(input)), { code: "ai_react_invalid_stream" });
  assert.equal(cancelled, true);
});

test("real HTTP POST never follows a redirect and aborting after the first text closes its upstream connection", { timeout: 10_000 }, async t => {
  const paths = [];
  let resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  const server = http.createServer((request, reply) => {
    paths.push(request.url);
    if (request.url === "/redirect") {
      reply.writeHead(307, { location: "/must-not-receive-credentials" }).end();
    } else {
      reply.on("close", resolveClosed);
      reply.writeHead(200, { "content-type": "text/event-stream" });
      reply.write(sse(content));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const origin = "http://127.0.0.1:" + server.address().port;
  const client = path => createAiReactChatClient({ endpoint: origin + path, apiKey });
  await assert.rejects(collect(client("/redirect").streamTurn(input)), { code: "ai_react_unavailable" });
  const controller = new AbortController();
  const events = client("/chat").streamTurn({ ...input, signal: controller.signal });
  assert.deepEqual((await events.next()).value, { type: "session", sessionId });
  assert.equal((await events.next()).value.type, "text");
  const pending = events.next();
  controller.abort("private reason");
  await assert.rejects(pending, { name: "AbortError" });
  await closed;
  assert.deepEqual(paths, ["/redirect", "/chat"]);
});
