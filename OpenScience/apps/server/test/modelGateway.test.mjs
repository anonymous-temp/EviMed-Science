import assert from "node:assert/strict";
import { once } from "node:events";
import { EventEmitter } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.mjs";
import { summarizeUsage } from "../src/usageMetering.mjs";
import { readFile } from "node:fs/promises";
import {
  certifiedDeepSeekModel,
  createModelGatewayHandler,
  createModelProgress,
  deepSeekModelDisplayName,
  pipeModelGatewayBody,
  supportedDeepSeekModels,
} from "../src/modelGateway.mjs";

test("semantic progress distinguishes heartbeat frames from text, reasoning and tool deltas", () => {
  const progress = createModelProgress();
  const feed = text => progress.observe(Buffer.from(text));
  feed(': keepalive\n\n');
  assert.deepEqual(progress.snapshot(), { heartbeats: 1, text: 0, reasoning: 0, tools: 0, firstMs: null, lastMs: null, finishReason: null });
  feed('data: {"choices":[{"delta":{"reasoning_content":"private');
  feed(' text"}}]}\n\ndata: {"choices":[{"delta":{"content":"secret"}}]}\n\n');
  feed('data: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}\n\n');
  const seen = progress.snapshot();
  assert.deepEqual([seen.heartbeats, seen.text, seen.reasoning, seen.tools], [1, 1, 1, 1]);
  assert.ok(seen.firstMs <= seen.lastMs);
  assert.doesNotMatch(JSON.stringify(seen), /private|secret/);
  feed('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n');
  assert.equal(progress.snapshot().finishReason, 'max_tokens');
});

test("receipt producer drain waits past DONE and reports a bounded timeout without canceling", async (t) => {
  let finishUpstream;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[],"usage":{"prompt_tokens":40,"completion_tokens":5,"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":40}}\n\ndata: [DONE]\n\n');
    finishUpstream = () => res.end();
  });
  const upstreamBase = await listen(upstream); t.after(() => close(upstream));
  const receipts = [];
  let releaseSettlement;
  const settlement = new Promise(resolve => { releaseSettlement = resolve; });
  let settlementStarted = false;
  const ledger = { reserveModel: async () => ({ id: 'reservation' }), settleModel: async () => { settlementStarted = true; await settlement; } };
  const handler = createModelGatewayHandler(config(upstreamBase), runtimeManager(), { usageLedger: ledger, onModelCall: receipt => receipts.push(receipt) });
  const gateway = createServer(handler); const base = await listen(gateway); t.after(() => close(gateway));
  await (await fetch(`${base}/internal/model/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer runtime-token', 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }], stream: true }) })).text();
  assert.deepEqual(await handler.drainModelCalls({ timeoutMs: 20 }), { drained: false, pending: 1 });
  assert.equal(receipts.length, 0);
  finishUpstream();
  for (let attempt = 0; !settlementStarted && attempt < 200; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(settlementStarted, true);
  assert.deepEqual(await handler.drainModelCalls({ timeoutMs: 20 }), { drained: false, pending: 1 }, 'usage settlement also keeps the producer alive');
  releaseSettlement();
  assert.deepEqual(await handler.drainModelCalls({ timeoutMs: 1000 }), { drained: true, pending: 0 });
  assert.equal(receipts.length, 1);
});

test("optional per-call receipts report forwarded configuration and outcomes without content", async (t) => {
  let refused = false;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    if (refused) { res.writeHead(503); res.end('provider secret'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"model":"deepseek-flash","choices":[{"delta":{"content":"patient secret"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const upstreamBase = await listen(upstream); t.after(() => close(upstream));
  const receipts = [];
  const handler = createModelGatewayHandler(config(upstreamBase), runtimeManager(), { onModelCall: receipt => receipts.push(receipt) });
  const gateway = createServer(handler); const base = await listen(gateway); t.after(() => close(gateway));
  const call = () => fetch(`${base}/internal/model/v1/chat/completions`, { method: 'POST',
    headers: { authorization: 'Bearer runtime-token', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: 'patient secret' }], stream: true, max_tokens: 123 }) });
  await (await call()).text();
  refused = true; await (await call()).text();
  assert.equal(receipts.length, 2);
  assert.notEqual(receipts[0].callId, receipts[1].callId);
  assert.deepEqual([receipts[0].requestedModel, receipts[0].forwardedModel, receipts[0].servedModel, receipts[0].outputLimit, receipts[0].finishReason, receipts[0].outcome],
    ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-flash', 123, 'stop', 'completed']);
  assert.equal(receipts[1].outcome, 'failed');
  assert.equal(receipts[1].errorCode, 'model_gateway_upstream_error');
  assert.deepEqual(receipts.map(receipt => receipt.dispatch), ['accepted', 'rejected']);
  assert.equal(receipts[0].upstreamStatus, null);
  assert.equal(receipts[1].upstreamStatus, 503);
  assert.ok(receipts.every(receipt => Date.parse(receipt.startedAt) <= Date.parse(receipt.finishedAt)));
  assert.doesNotMatch(JSON.stringify(receipts), /patient secret|provider secret|server-only-test-secret/);
});

test("non-streaming receipts extract an allowlisted finish reason without exposing output", async (t) => {
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'deepseek-flash', choices: [{ finish_reason: 'length', message: { content: 'patient secret' } }] }));
  });
  const upstreamBase = await listen(upstream); t.after(() => close(upstream));
  const receipts = [];
  const gateway = createServer(createModelGatewayHandler(config(upstreamBase), runtimeManager(), { onModelCall: value => receipts.push(value) }));
  const base = await listen(gateway); t.after(() => close(gateway));
  await (await fetch(`${base}/internal/model/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer runtime-token', 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'secret' }] }) })).text();
  assert.equal(receipts[0].finishReason, 'length');
  assert.doesNotMatch(JSON.stringify(receipts), /patient secret/);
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

function config(baseUrl, overrides = {}) {
  return {
    deepseekProviderEnabled: true,
    deepseekApiKey: "server-only-test-secret",
    deepseekBaseUrl: baseUrl,
    deepseekModel: "deepseek-v4-pro",
    modelGatewayMaxBodyBytes: 32 * 1024,
    modelGatewayTimeoutMs: 1_000,
    modelGatewayMaxResponseBytes: 32 * 1024 * 1024,
    ...overrides,
  };
}

test("an explicitly disabled model provider never dispatches with a loaded upstream key", async (t) => {
  let upstreamCalls = 0;
  const gateway = createServer(createModelGatewayHandler(config("https://provider.invalid", {
    deepseekProviderEnabled: false,
  }), runtimeManager(), {
    fetchImpl: async () => {
      upstreamCalls += 1;
      return new Response(JSON.stringify({ choices: [] }), { headers: { "content-type": "application/json" } });
    },
  }));
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));
  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(response.status, 503);
  const body = await response.text();
  assert.match(body, /model_gateway_unavailable/);
  assert.doesNotMatch(body, /server-only-test-secret/);
  assert.equal(upstreamCalls, 0);
});

test("model gateway caps declared upstream response bodies without leaking provider data", async (t) => {
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    const body = "provider-secret-body".repeat(128);
    res.writeHead(200, { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) });
    res.end(body);
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(createModelGatewayHandler(config(upstreamBase, {
    modelGatewayMaxResponseBytes: 1024,
  }), runtimeManager()));
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));
  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(response.status, 502);
  const text = await response.text();
  assert.match(text, /model_gateway_response_too_large/);
  assert.doesNotMatch(text, /provider-secret-body|server-only-test-secret/);
});

test("model gateway backpressure exits immediately when the downstream closes", async () => {
  const response = new EventEmitter();
  response.destroyed = false;
  response.writableEnded = false;
  response.write = () => false;
  response.end = () => { response.writableEnded = true; };
  response.destroy = () => { response.destroyed = true; response.emit("close"); };
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
    },
  });
  const controller = new AbortController();
  const startedAt = Date.now();
  const pending = pipeModelGatewayBody(body, response, controller.signal, 1024);
  setImmediate(() => response.emit("close"));
  await assert.rejects(pending, (error) => error?.code === "model_gateway_downstream_closed");
  assert.equal(Date.now() - startedAt < 500, true);
});

/** The recorded usage lines, once the append has landed. */
async function usageRows(dataDir, timeoutMs = 2_000) {
  const file = path.join(dataDir, ".openscience", "usage.jsonl");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const text = await readFile(file, "utf8").catch(() => null);
    if (text) return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    if (Date.now() > deadline) throw new Error(`no usage was recorded within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function runtimeManager(activeToken = "runtime-token") {
  return {
    assertActiveModelGatewayToken(token) {
      if (token !== activeToken) {
        const error = new Error("invalid");
        error.status = 401;
        error.code = "model_gateway_token_invalid";
        throw error;
      }
      return { userId: "alice", projectId: "paper-1", jti: "runtime-1" };
    },
  };
}

test("DeepSeek configuration prefers secret files and keeps a safe host-development gateway default", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "model-gateway-config-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const keyFile = path.join(root, "deepseek.key");
  const signingFile = path.join(root, "gateway-signing.key");
  await writeFile(keyFile, "file-deepseek-key\n", { mode: 0o600 });
  await writeFile(signingFile, "gateway-signing-secret-with-at-least-32-bytes\n", { mode: 0o600 });

  const loaded = loadConfig({
    rootDir: root,
    port: 9123,
    deepseekApiKey: "ignored-direct-key",
    deepseekApiKeyFile: keyFile,
    modelGatewaySigningSecret: "ignored-direct-secret-with-at-least-32-bytes",
    modelGatewaySigningSecretFile: signingFile,
  });

  assert.equal(loaded.deepseekApiKey, "file-deepseek-key");
  assert.equal(loaded.deepseekApiKeySource, "file");
  assert.equal(loaded.modelGatewaySigningSecret, "gateway-signing-secret-with-at-least-32-bytes");
  assert.equal(loaded.modelGatewaySigningSecretSource, "file");
  assert.equal(loaded.deepseekModel, "deepseek-flash");
  assert.equal(loaded.memoryExtractionModel, "deepseek-flash");
  assert.equal(loaded.deepseekBaseUrl, "https://api.deepseek.com");
  assert.equal(loaded.modelGatewayInternalUrl, "http://127.0.0.1:9123/internal/model/v1");
});

test("DeepSeek and model-gateway secret files must be private on POSIX", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "model-gateway-secret-mode-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const keyFile = path.join(root, "deepseek.key");
  const signingFile = path.join(root, "gateway-signing.key");
  await writeFile(keyFile, "file-deepseek-key\n", { mode: 0o600 });
  await writeFile(signingFile, "gateway-signing-secret-with-at-least-32-bytes\n", { mode: 0o600 });
  if (process.platform !== "win32") {
    await chmod(keyFile, 0o644);
    await chmod(signingFile, 0o644);
    const rejected = loadConfig({ deepseekApiKeyFile: keyFile, modelGatewaySigningSecretFile: signingFile });
    assert.equal(rejected.deepseekApiKeyError, "deepseek_api_key_file_permissions");
    assert.equal(rejected.modelGatewaySigningSecretError, "model_gateway_signing_secret_file_permissions");
    assert.equal(rejected.deepseekApiKey, "");
    assert.equal(rejected.modelGatewaySigningSecret, "");
  }
  await chmod(keyFile, 0o600);
  await chmod(signingFile, 0o600);
  const accepted = loadConfig({ deepseekApiKeyFile: keyFile, modelGatewaySigningSecretFile: signingFile });
  assert.equal(accepted.deepseekApiKey, "file-deepseek-key");
  assert.equal(accepted.modelGatewaySigningSecret, "gateway-signing-secret-with-at-least-32-bytes");
});

test("model gateway authenticates runtime, forces DeepSeek policy, and forwards tool calls", async (t) => {
  let upstreamRequest;
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    upstreamRequest = {
      authorization: req.headers.authorization,
      contentType: req.headers["content-type"],
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "chat-1", choices: [] }));
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));

  const gateway = createServer(createModelGatewayHandler(config(upstreamBase), runtimeManager()));
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));

  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: "Bearer runtime-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "untrusted-model",
      messages: [{ role: "user", content: "Analyze this." }],
      tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }],
      stream: false,
      thinking: { type: "disabled" },
      reasoning_effort: "low",
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: "chat-1", choices: [] });
  assert.equal(upstreamRequest.authorization, "Bearer server-only-test-secret");
  assert.equal(upstreamRequest.contentType, "application/json");
  assert.equal(upstreamRequest.body.model, "deepseek-v4-pro");
  assert.deepEqual(upstreamRequest.body.thinking, { type: "disabled" });
  assert.equal(upstreamRequest.body.reasoning_effort, undefined);
  assert.equal(upstreamRequest.body.stream, false);
  assert.equal(upstreamRequest.body.tools[0].function.name, "lookup");
});

test("native thinking effort follows the request instead of the deployment default", async (t) => {
  let upstreamBody = null;
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    upstreamBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "chat-2", choices: [] }));
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(createModelGatewayHandler(config(upstreamBase, { deepseekReasoningEffort: "max" }), runtimeManager()));
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));

  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ model: "x", messages: [{ role: "user", content: "hi" }], stream: false, reasoning_effort: "low" }),
  });
  assert.equal(response.status, 200);
  assert.equal(upstreamBody.reasoning_effort, "low");
});

test("model gateway preserves streaming response content type and chunks", async (t) => {
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    res.write("data: {\"id\":1}\n\n");
    setTimeout(() => res.end("data: [DONE]\n\n"), 10);
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(createModelGatewayHandler(config(upstreamBase), runtimeManager()));
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));

  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "stream" }], stream: true }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  assert.equal(await response.text(), "data: {\"id\":1}\n\ndata: [DONE]\n\n");
});

// The deadline used to be total time, armed before the request and left running
// through the response, so a reasoning turn that streamed steadily for longer
// than the limit was cut off while it was working — and because the abort lands
// after writeHead(200), the caller saw a truncated stream with no status and no
// log line. One measured production run spent 68 of its 87 minutes re-issuing
// calls that had been killed mid-answer.
//
// The limit is idle time now: a stream still delivering is not a stalled one.
test("a stream that keeps delivering outlives the idle deadline", async (t) => {
  const idleMs = 120;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    // Six chunks, each well inside the idle window, together far beyond it.
    let sent = 0;
    const tick = () => {
      sent += 1;
      if (sent > 6) {
        res.end("data: [DONE]\n\n");
        return;
      }
      res.write(`data: {"i":${sent}}\n\n`);
      setTimeout(tick, idleMs / 2);
    };
    tick();
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(
    createModelGatewayHandler({ ...config(upstreamBase), modelGatewayTimeoutMs: idleMs }, runtimeManager()),
  );
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));

  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "stream" }], stream: true }),
  });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /data: \[DONE\]/, "the stream completed instead of being aborted mid-answer");
  assert.equal((text.match(/data: \{"i":/g) ?? []).length, 6, "every chunk arrived");
});

test("model gateway rejects stale tokens, unknown fields, and oversized collections without leaking secrets", async (t) => {
  let calls = 0;
  const upstream = createServer((_req, res) => {
    calls += 1;
    res.writeHead(500);
    res.end("should not run");
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(createModelGatewayHandler(config(upstreamBase), runtimeManager()));
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));

  const stale = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer old-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(stale.status, 401);
  assert.doesNotMatch(await stale.text(), /server-only-test-secret|old-token/);

  const unknown = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }], api_key: "attacker" }),
  });
  assert.equal(unknown.status, 400);

  const tooMany = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: Array.from({ length: 1025 }, () => ({ role: "user", content: "x" })) }),
  });
  assert.equal(tooMany.status, 400);

  // A long specialist run legitimately reaches several hundred messages and
  // must still be forwarded.
  const longRun = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: Array.from({ length: 400 }, () => ({ role: "user", content: "x" })) }),
  });
  assert.notEqual(longRun.status, 400);
  assert.equal(calls, 1);
});

test("model gateway maps upstream errors and timeouts to redacted stable errors", async (t) => {
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    if (req.url.includes("timeout")) return;
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "upstream mentions server-only-test-secret" } }));
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));

  const errorGateway = createServer(createModelGatewayHandler(config(upstreamBase), runtimeManager()));
  const errorBase = await listen(errorGateway);
  t.after(() => close(errorGateway));
  const errorResponse = await fetch(`${errorBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(errorResponse.status, 429);
  assert.doesNotMatch(await errorResponse.text(), /server-only-test-secret|upstream mentions/);

  const timeoutGateway = createServer(createModelGatewayHandler(
    config(`${upstreamBase}/timeout`, { modelGatewayTimeoutMs: 30 }),
    runtimeManager(),
  ));
  const timeoutBase = await listen(timeoutGateway);
  t.after(() => close(timeoutGateway));
  const timeoutResponse = await fetch(`${timeoutBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(timeoutResponse.status, 504);
  assert.deepEqual(await timeoutResponse.json(), {
    error: { code: "model_gateway_timeout", message: "The model gateway request timed out." },
  });
});

test("provider refusal reports only a safe upstream status and opaque request id", async (t) => {
  const failures = [];
  let requestId = "01234567-89ab-cdef-0123-456789abcdef";
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(503, { "x-request-id": requestId });
    res.end("sensitive upstream body");
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const handler = createModelGatewayHandler(config(upstreamBase), runtimeManager());
  const gateway = createServer((req, res) => handler(req, res, (failure) => failures.push(failure)));
  const base = await listen(gateway);
  t.after(() => close(gateway));
  for (const id of [requestId, "patient-name-secret"]) {
    requestId = id;
    const response = await fetch(`${base}/internal/model/v1/chat/completions`, {
      method: "POST", headers: { authorization: "Bearer runtime-token", "content-type": "application/json", "x-open-science-project": "spoofed-project" },
      body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
    });
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /sensitive|patient-name/);
  }
  assert.deepEqual(failures, [
    { code: "model_gateway_upstream_error", status: 502, truncated: false, upstreamStatus: 503, providerRequestId: "01234567-89ab-cdef-0123-456789abcdef", verifiedProjectId: "paper-1" },
    { code: "model_gateway_upstream_error", status: 502, truncated: false, upstreamStatus: 503, verifiedProjectId: "paper-1" },
  ]);
});

test("a truncated stream reports authenticated attribution and semantic activity without payload", async (t) => {
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(': heartbeat\n\ndata: {"choices":[{"delta":{"reasoning_content":"patient secret"}}]}\n\n');
    setTimeout(() => res.destroy(), 20);
  });
  const upstreamBase = await listen(upstream); t.after(() => close(upstream));
  const failures = [];
  const handler = createModelGatewayHandler(config(upstreamBase), runtimeManager(), { attributeRun: async () => "run-1" });
  const gateway = createServer((req, res) => handler(req, res, failure => failures.push(failure)));
  const base = await listen(gateway); t.after(() => close(gateway));
  const response = await fetch(`${base}/internal/model/v1/chat/completions`, { method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json", "x-open-science-project": "spoofed-project" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }], stream: true }) });
  await assert.rejects(response.text());
  assert.equal(failures.length, 1);
  assert.deepEqual([failures[0].verifiedProjectId, failures[0].verifiedRunId], ["paper-1", "run-1"]);
  assert.deepEqual([failures[0].progress.heartbeats, failures[0].progress.reasoning, failures[0].progress.text], [1, 1, 0]);
  assert.doesNotMatch(JSON.stringify(failures), /patient secret|spoofed-project/);
});

test("production model gateway sends credentials only to the exact official DeepSeek origin", async (t) => {
  let calls = 0;
  const gateway = createServer(createModelGatewayHandler(config("https://mirror.example.com", {
    production: true,
  }), runtimeManager(), {
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    },
  }));
  const base = await listen(gateway);
  t.after(() => close(gateway));
  const rejected = await fetch(`${base}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(rejected.status, 500);
  assert.equal(calls, 0);

  let officialRequest;
  const official = createServer(createModelGatewayHandler(config("https://api.deepseek.com", {
    production: true,
  }), runtimeManager(), {
    fetchImpl: async (url, options) => {
      officialRequest = { url: String(url), authorization: options.headers.authorization, redirect: options.redirect };
      return new Response(JSON.stringify({ choices: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  }));
  const officialBase = await listen(official);
  t.after(() => close(official));
  const accepted = await fetch(`${officialBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(officialRequest, {
    url: "https://api.deepseek.com/chat/completions",
    authorization: "Bearer server-only-test-secret",
    redirect: "error",
  });
});

test("the message ceiling accommodates a long specialist run and stays configurable", async () => {
  const config = loadConfig({ dataDir: "/tmp/os-model-gateway-messages" });
  assert.equal(config.modelGatewayMaxMessages, 1024);
  assert.equal(
    loadConfig({ dataDir: "/tmp/os-model-gateway-messages", modelGatewayMaxMessages: 64 }).modelGatewayMaxMessages,
    64,
  );
});

test("only a certified DeepSeek model is served, and it is the one configured", () => {
  // The model is certified end to end, not merely configured: the release gate
  // runs the tool chain against whatever this resolves to and signs a receipt
  // naming it. An uncertified name must resolve to nothing rather than to a
  // default, or a typo would quietly serve on a model no gate ever exercised.
  assert.equal(certifiedDeepSeekModel({}), "deepseek-flash");
  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: "" }), "deepseek-flash");
  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: "deepseek-v4-flash" }), "deepseek-v4-flash");
  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: " deepseek-v4-flash " }), "deepseek-v4-flash");
  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: "deepseek-v4-turbo" }), null);
  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: "gpt-4o" }), null);

  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: "deepseek-flash" }), "deepseek-flash");
  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: "deepseek-v4-flash-vision-exp" }), "deepseek-v4-flash-vision-exp");
  assert.equal(certifiedDeepSeekModel({ OPEN_SCIENCE_DEEPSEEK_MODEL: "deepseek-v4.1-flash" }), null);
  assert.equal(deepSeekModelDisplayName("deepseek-flash"), "DeepSeek V4.1 Flash");

  for (const model of supportedDeepSeekModels) {
    const config = loadConfig({ dataDir: "/tmp/os-model-gateway-certified", deepseekModel: model });
    assert.equal(config.deepseekModel, model);
  }
});

test("a gateway failure is reported to the caller's ledger, including one that arrives after the stream started", async (t) => {
  // Every failure below used to end at sendError: the code went back to the
  // container and nowhere else. The truncated case is the one that matters —
  // headers are already out, so the answer is a destroyed socket, and to the
  // reader that is indistinguishable from a model that stopped talking.
  const failures = [];
  const onFailure = (failure) => failures.push(failure);

  const rejecting = createServer(createModelGatewayHandler(config("http://127.0.0.1:1"), runtimeManager()));
  const rejectingBase = await listen(rejecting);
  t.after(() => close(rejecting));
  const unauthorized = await fetch(`${rejectingBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer wrong-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(unauthorized.status, 401);
  assert.equal(failures.length, 0, "a handler invoked without the hook must still answer");

  const withHook = createServer((req, res) =>
    createModelGatewayHandler(config("http://127.0.0.1:1"), runtimeManager())(req, res, onFailure));
  const withHookBase = await listen(withHook);
  t.after(() => close(withHook));
  const reported = await fetch(`${withHookBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer wrong-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  assert.equal(reported.status, 401);
  assert.deepEqual(failures, [{ code: "model_gateway_token_invalid", status: 401, truncated: false }]);

  failures.length = 0;
  const stalling = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: {}\n\n");
    // and then never another byte, which is what an idle deadline is for
  });
  const stallingBase = await listen(stalling);
  t.after(() => close(stalling));
  const streaming = createServer((req, res) =>
    createModelGatewayHandler(config(stallingBase, { modelGatewayTimeoutMs: 200 }), runtimeManager())(req, res, onFailure));
  const streamingBase = await listen(streaming);
  t.after(() => close(streaming));
  const truncated = await fetch(`${streamingBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }], stream: true }),
  });
  assert.equal(truncated.status, 200, "the status was already sent; only the body is cut");
  await assert.rejects(truncated.text());
  assert.equal(failures.length, 1);
  assert.equal(failures[0].code, "model_gateway_timeout");
  assert.equal(failures[0].truncated, true, "a stream cut after its 200 must say so");

  // The caller hanging up mid-stream is not the provider failing: it is
  // reported as client_closed, still marked truncated.
  failures.length = 0;
  const patient = createServer((req, res) =>
    createModelGatewayHandler(config(stallingBase, { modelGatewayTimeoutMs: 60_000 }), runtimeManager())(req, res, onFailure));
  const patientBase = await listen(patient);
  t.after(() => close(patient));
  const caller = new AbortController();
  const hungUp = await fetch(`${patientBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }], stream: true }),
    signal: caller.signal,
  });
  assert.equal(hungUp.status, 200);
  caller.abort();
  const deadline = Date.now() + 5_000;
  while (failures.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([failures[0].code, failures[0].status, failures[0].truncated, failures[0].verifiedProjectId], ["model_gateway_client_closed", 499, true, "paper-1"]);
});

test("a provider stream that breaks off mid-answer is named as such, not as a gateway that is not configured", async (t) => {
  // Every model_gateway_unavailable on production's error ledger from
  // 2026-09-04 to 09-27 (about 500) was this: truncated, after the 200.
  const failures = [];
  const breaking = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n");
    setTimeout(() => res.socket?.destroy(), 20);
  });
  const breakingBase = await listen(breaking);
  t.after(() => close(breaking));
  const gateway = createServer((req, res) =>
    createModelGatewayHandler(config(breakingBase, { modelGatewayTimeoutMs: 60_000 }), runtimeManager())(req, res, (failure) => failures.push(failure)));
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));
  const answer = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }], stream: true }),
  });
  assert.equal(answer.status, 200);
  await assert.rejects(answer.text(), "the caller still sees a cut stream");
  const deadline = Date.now() + 5_000;
  while (failures.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([failures[0].code, failures[0].status, failures[0].truncated, failures[0].verifiedProjectId], ["model_gateway_upstream_interrupted", 502, true, "paper-1"]);
  assert.equal(failures[0].progress.text, 1);
});

test("a forwarded answer is counted against the account that asked for it", async (t) => {
  // The gateway is the only place the provider's own token counts pass
  // through, and it authenticates the runtime, so it knows whose call it is.
  // Nothing else in the system can say both at once.
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-gateway-usage-"));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    const body = JSON.stringify({
      id: "chat-1",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1_000_000 },
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(
    createModelGatewayHandler(config(upstreamBase, { dataDir, maxLogFileBytes: 1024 * 1024 }), runtimeManager()),
  );
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));

  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(response.status, 200);
  // The answer reaches the caller unchanged; metering is not in its way.
  assert.equal((await response.json()).choices[0].message.content, "ok");

  // The ledger write happens after the last byte reaches the caller, on
  // purpose: accounting must never be in the answer's way. So the answer can
  // arrive first, and this waits for the write rather than assuming the order.
  const rows = await usageRows(dataDir);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].userId, "alice");
  assert.equal(rows[0].projectId, "paper-1");
  assert.equal(rows[0].model, "deepseek-v4-pro");
  assert.equal(summarizeUsage(rows, { userId: "alice" }).calls, 1);
  assert.ok(summarizeUsage(rows, { userId: "alice" }).cost > 0);
  // And it is this account's, not everyone's.
  assert.equal(summarizeUsage(rows, { userId: "bob" }).calls, 0);
});

test("a call the provider refused is not billed", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-gateway-usage-"));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "rate limited" }));
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(
    createModelGatewayHandler(config(upstreamBase, { dataDir, maxLogFileBytes: 1024 * 1024 }), runtimeManager()),
  );
  const gatewayBase = await listen(gateway);
  t.after(() => close(gateway));

  const response = await fetch(`${gatewayBase}/internal/model/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(response.status, 429);
  // Give the write the same window the successful case gets, so "nothing was
  // billed" is a fact rather than a race this test happened to win.
  await new Promise((resolve) => setTimeout(resolve, 200));
  await assert.rejects(readFile(path.join(dataDir, ".openscience", "usage.jsonl"), "utf8"));
});

test("a reservation is estimated in tokens, not bytes, and a conversation's repeated prefix is priced as cached", async () => {
  const { estimateModelReservation, estimatePromptTokens } = await import("../src/modelGateway.mjs");
  const chinese = "阿司匹林一级预防在七十岁以上人群的获益与出血风险。".repeat(50);
  assert.equal(estimatePromptTokens("阿司匹林"), 4, "one token per CJK character");
  assert.equal(estimatePromptTokens("abcdef"), 2, "one per three of anything else");
  const body = { model: "deepseek-flash", messages: [{ role: "user", content: chinese }], max_tokens: 1000 };
  const cold = estimateModelReservation(body, {}, new Date("2026-09-18T02:00:00Z"));
  assert.ok(cold.promptTokens < Buffer.byteLength(chinese, "utf8") / 2, `estimated ${cold.promptTokens} tokens for ${Buffer.byteLength(chinese)} bytes`);
  assert.ok(cold.promptTokens >= [...chinese].length, "never below one token per character");
  const warm = estimateModelReservation(body, {}, new Date("2026-09-18T02:00:00Z"), { cachedTokens: cold.promptTokens });
  assert.equal(warm.cacheHitTokens, cold.promptTokens);
  assert.ok(warm.cost < cold.cost, "the cached prefix is priced at the cache-hit rate");
  const over = estimateModelReservation(body, {}, new Date("2026-09-18T02:00:00Z"), { cachedTokens: 10 * cold.promptTokens });
  assert.equal(over.cacheHitTokens, cold.promptTokens, "never more cached than the prompt holds");
});

test('a revoked source permission refuses the provider request before any external bytes are sent', async t => {
  let sent = 0;
  const gateway = createServer(createModelGatewayHandler(config('https://provider.invalid'), runtimeManager(), {
    assertModelAccess: async () => { throw Object.assign(new Error('Source permission revoked'), { status: 403, code: 'vcr_cloud_processing_not_authorized' }); },
    fetchImpl: async () => { sent++; return new Response('{}'); },
  }));
  const base = await listen(gateway); t.after(() => close(gateway));
  const response = await fetch(`${base}/internal/model/v1/chat/completions`, { method:'POST',
    headers:{ authorization:'Bearer runtime-token','content-type':'application/json' },
    body:JSON.stringify({ messages:[{role:'user',content:'Previously admitted clinical context'}] }) });
  assert.equal(response.status, 403);
  assert.equal(sent, 0);
});

test("N3: a provider's request-shape refusal reaches the kernel with the provider's own fields, so a context overflow is recognised", async (t) => {
  const overflow = { error: { type: "invalid_request_error", code: "invalid_request_error", message: "This model's maximum context length is 131072 tokens. However, you requested 150000 tokens." } };
  let reply = { status: 400, body: JSON.stringify(overflow) };
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume */ }
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(reply.body);
  });
  const upstreamBase = await listen(upstream);
  t.after(() => close(upstream));
  const gateway = createServer(createModelGatewayHandler(config(upstreamBase), runtimeManager()));
  const base = await listen(gateway);
  t.after(() => close(gateway));
  const call = () => fetch(`${base}/internal/model/v1/chat/completions`, {
    method: "POST", headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });

  let response = await call();
  assert.equal(response.status, 400);
  assert.deepEqual((await response.json()).error, overflow.error, "the provider's type, code and message pass through");

  // A credential the provider echoes never passes, whatever field it is in.
  reply = { status: 400, body: JSON.stringify({ error: { type: "invalid_request_error", message: "bad key sk-test-only-abcdefghijklmnopqrstuvwxyz0123 in Bearer test-only-abcdefghijklmnop" } }) };
  response = await call();
  const echoed = (await response.json()).error;
  assert.doesNotMatch(JSON.stringify(echoed), /sk-test-only|Bearer test-only/);
  assert.match(echoed.message, /\[redacted\]/);

  // Authentication refusals and server errors keep the gateway's own sentence: their bodies can carry anything.
  for (const status of [401, 403, 503]) {
    reply = { status, body: JSON.stringify({ error: { type: "authentication_error", message: "Incorrect API key provided: sk-test-only-secret-value-123456" } }) };
    response = await call();
    assert.doesNotMatch(await response.text(), /sk-test-only|Incorrect API key/, `status ${status} never passes provider text`);
  }

  // Not JSON: the gateway's own answer, nothing of the body.
  reply = { status: 400, body: "<html>proxy error with patient name</html>" };
  response = await call();
  assert.doesNotMatch(await response.text(), /patient name|proxy error/);
});

test("N3: whatever a provider's message holds, what passes through is bounded and free of credential shapes", async () => {
  const { default: fc } = await import("fast-check");
  const { withoutCredentialShapes } = await import("../src/modelGateway.mjs");
  const secret = fc.oneof(
    fc.stringMatching(/^sk-[A-Za-z0-9]{12,40}$/),
    fc.stringMatching(/^Bearer [A-Za-z0-9._-]{8,40}$/),
    fc.stringMatching(/^eyJ[A-Za-z0-9_-]{8,20}\.[A-Za-z0-9_-]{8,20}\.[A-Za-z0-9_-]{4,20}$/),
  );
  fc.assert(fc.property(fc.string({ maxLength: 300 }), secret, fc.string({ maxLength: 300 }), (before, credential, after) => {
    const out = withoutCredentialShapes(`${before} ${credential} ${after}`);
    assert.ok(out.length <= 400);
    assert.equal(out.includes(credential), false, `kept ${credential}`);
  }), { numRuns: 300 });
});

test("N3: the gateway's own oversize refusal is worded as a context window exceeded", async (t) => {
  const gateway = createServer(createModelGatewayHandler(config("http://127.0.0.1:1", { modelGatewayMaxBodyBytes: 1024 }), runtimeManager()));
  const base = await listen(gateway);
  t.after(() => close(gateway));
  const response = await fetch(`${base}/internal/model/v1/chat/completions`, {
    method: "POST", headers: { authorization: "Bearer runtime-token", "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "x".repeat(4096) }] }),
  });
  assert.equal(response.status, 413);
  const { error } = await response.json();
  assert.equal(error.type, "invalid_request_error");
  assert.equal(error.code, "model_gateway_body_too_large");
  assert.match(error.message, /too large for the model's context window/);
});
