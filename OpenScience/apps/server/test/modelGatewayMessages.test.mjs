/**
 * The model gateway's Messages route: the only one DSH 0.1.7's DeepSeek
 * adapter speaks.
 *
 * 0.1.7 removed the adapter's chat-completions protocol ("Configuration accepts
 * Messages only and has no `protocol` field"). Given our `baseURL` it posts to
 * `<base>/messages` — the final `/v1` of `/internal/model/v1` is reused — with
 * the workload token in `x-api-key`, and before that tries the Files API for a
 * request's images. The event shapes below are the ones the kernel's adapter
 * parses and that a live 0.1.7-rc.2 kernel sent through this gateway on
 * 2026-09-28 (a scripted Messages upstream stood in for DeepSeek).
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

import { createModelGatewayHandler, isModelGatewayPath, MODEL_GATEWAY_FILES_PREFIX, MODEL_GATEWAY_MESSAGES_PATH, MODEL_GATEWAY_PATH, modelGatewayFilesRefusals } from "../src/modelGateway.mjs";
import { createUsageTail, messagesUsage, parseMessagesReceipt } from "../src/usageMetering.mjs";

const signingSecret = "test-only-model-gateway-signing-secret-32-bytes";

/** @param {import("node:http").Server} server */
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`;
}

/** @param {string} baseUrl */
function config(baseUrl) {
  return {
    deepseekApiKey: "test-provider-key",
    deepseekBaseUrl: baseUrl,
    deepseekModel: "deepseek-flash",
    deepseekReasoningEffort: "high",
    modelGatewayMaxBodyBytes: 256 * 1024,
    modelGatewayMaxResponseBytes: 1024 * 1024,
    modelGatewayTimeoutMs: 2_000,
    modelGatewayReservationMaxOutputTokens: 4096,
    modelGatewaySigningSecret: signingSecret,
  };
}

const runtimeManager = {
  /** @param {string} token */
  assertActiveModelGatewayToken(token) {
    if (token !== "workload-token") throw new Error("unknown token");
    return { userId: "usage-owner", projectId: "default" };
  },
};

/** @param {any[]} events */
function ledger(events) {
  return {
    /** @param {any} input */
    async reserveModel(input) { events.push({ type: "reserve", input }); return { id: input.id }; },
    /** @param {string} userId @param {string} id @param {any} input */
    async settleModel(userId, id, input) { events.push({ type: "settle", id, input }); },
    /** @param {string} userId @param {string} id @param {string} code @param {any} input */
    async markUncertain(userId, id, code, input) { events.push({ type: "uncertain", code, input }); },
    /** @param {string} userId @param {string} id @param {string} code */
    async release(userId, id, code) { events.push({ type: "release", code }); },
  };
}

/** One Messages stream, as the kernel's adapter reads it. @param {string} text @param {number} [padding] */
function messagesStream(text, padding = 0) {
  /** @param {string} name @param {any} data */
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    event("message_start", { type: "message_start", message: { id: "msg_provider_1", type: "message", role: "assistant", model: "deepseek-flash", content: [], stop_reason: null, usage: { input_tokens: 120, cache_read_input_tokens: 880, cache_creation_input_tokens: 0, output_tokens: 1 } } }),
    event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    // Enough deltas to push `message_start` out of any tail window.
    ...Array.from({ length: padding }, () => event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x".repeat(64) } })),
    event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
    event("content_block_stop", { type: "content_block_stop", index: 0 }),
    event("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 57 } }),
    event("message_stop", { type: "message_stop" }),
  ].join("");
}

/**
 * @param {import("node:test").TestContext} t
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, body: any) => void} upstreamHandler
 * @param {any[]} events
 * @param {{ path?: string, headers?: Record<string, string>, body?: any, sourceBound?: boolean }} request
 */
async function call(t, upstreamHandler, events, request) {
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    upstreamHandler(req, res, raw ? JSON.parse(raw) : null);
  });
  const upstreamBase = await listen(upstream);
  t.after(() => new Promise((resolve) => { upstream.closeAllConnections(); upstream.close(resolve); }));
  const gateway = createServer(createModelGatewayHandler({ ...config(upstreamBase), memorySourceEnvelopeEnabled: request.sourceBound }, runtimeManager, { usageLedger: ledger(events) }));
  const gatewayBase = await listen(gateway);
  t.after(() => new Promise((resolve) => { gateway.closeAllConnections(); gateway.close(resolve); }));
  return fetch(`${gatewayBase}${request.path ?? MODEL_GATEWAY_MESSAGES_PATH}`, {
    method: "POST",
    headers: { "x-api-key": "workload-token", "content-type": "application/json", "anthropic-version": "2023-06-01", ...(request.headers ?? {}) },
    body: JSON.stringify(request.body ?? {}),
  });
}

/** What the 0.1.7 adapter's `serialize` writes for a first request. */
function kernelRequest(overrides = {}) {
  return {
    model: "deepseek-flash",
    stream: true,
    messages: [{ role: "user", content: [{ type: "text", text: "你好" }] }],
    max_tokens: 256000,
    thinking: { type: "enabled" },
    output_config: { effort: "high" },
    system: "You are an AI agent powered by DeepSeek Harness.",
    tools: [{ name: "evimed_plan", description: "plan", input_schema: { type: "object", properties: {} } }],
    ...overrides,
  };
}

test("the kernel's Messages request reaches DeepSeek's Messages API under the deployment's key, held to the certified model", async (t) => {
  /** @type {any[]} */
  const events = [];
  /** @type {any} */
  let seen = null;
  const response = await call(t, (req, res, body) => {
    seen = { path: req.url, headers: req.headers, body };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(messagesStream("answer"));
  }, events, { body: kernelRequest({ model: "some-other-model", output_config: { effort: "max" }, thinking: { type: "disabled" } }) });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /message_stop/);
  assert.equal(seen.path, "/anthropic/v1/messages");
  assert.equal(seen.headers["x-api-key"], "test-provider-key", "the provider sees the deployment's key, never the workload token");
  assert.equal(seen.headers.authorization, undefined);
  assert.equal(seen.headers["anthropic-version"], "2023-06-01");
  assert.equal(seen.body.model, "deepseek-flash", "the certified model, whatever the request named");
  assert.deepEqual(seen.body.thinking, { type: "disabled" });
  assert.equal(seen.body.output_config, undefined);
  assert.equal(seen.body.system, "You are an AI agent powered by DeepSeek Harness.");
  assert.deepEqual(events.map((event) => event.type), ["reserve", "settle"]);
  assert.deepEqual(events[1].input.usage, { cacheHitTokens: 880, cacheMissTokens: 120, completionTokens: 57 });
  assert.equal(events[1].input.providerRequestId, "msg_provider_1");
});

test("a call is sent with no more than the deployment's output ceiling, and what is held is the price of that", async (t) => {
  /** @param {any} body */
  const sent = async (body) => {
    /** @type {any[]} */
    const events = [];
    /** @type {any} */
    let seen = null;
    const response = await call(t, (req, res, upstreamBody) => {
      seen = upstreamBody;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(messagesStream("answer"));
    }, events, { body });
    assert.equal(response.status, 200);
    await response.text();
    return { seen, reserve: events.find((event) => event.type === "reserve").input };
  };
  // The kernel asks for 256,000 tokens on every request; the test deployment's ceiling is 4,096.
  const asked = await sent(kernelRequest());
  assert.equal(asked.seen.max_tokens, 4096, "the provider is sent the ceiling, so the reservation is a true ceiling of the call's cost");
  // A caller that asks for less is sent what it asked for, and held for less.
  const modest = await sent(kernelRequest({ max_tokens: 512 }));
  assert.equal(modest.seen.max_tokens, 512);
  // A caller that names no limit gets the ceiling, as before.
  const { max_tokens: _unnamed, ...unnamed } = kernelRequest();
  assert.equal((await sent(unnamed)).seen.max_tokens, 4096);
  assert.ok(asked.reserve.estimatedCost > modest.reserve.estimatedCost, "a smaller limit is a smaller hold");
  assert.equal(asked.reserve.estimatedCost, (await sent(kernelRequest({ max_tokens: 4096 }))).reserve.estimatedCost,
    "256,000 asked and 4,096 asked are the same call once the ceiling is applied, and are held the same");
});

test("the prompt counts are read from message_start even when a long answer pushed it out of the tail", async (t) => {
  /** @type {any[]} */
  const events = [];
  const response = await call(t, (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(messagesStream("end", 600));
  }, events, { body: kernelRequest() });
  await response.text();
  assert.equal(events.at(-1).type, "settle", "a long answer is still settled exactly, not booked uncertain");
  assert.deepEqual(events.at(-1).input.usage, { cacheHitTokens: 880, cacheMissTokens: 120, completionTokens: 57 });
});

test("the session log and the plugin inventory are refused, not stripped", async (t) => {
  // 0.1.7's adapter adds provider-side extension fields to the same body, and
  // `dsh_session_log` defaulted ON: the whole session, uploaded with each call.
  for (const field of ["dsh_session_log", "dsh_plugin_packages"]) {
    /** @type {any[]} */
    const events = [];
    let dispatched = false;
    const response = await call(t, (_req, res) => { dispatched = true; res.end(); }, events, { body: kernelRequest({ [field]: { version: 1 } }) });
    assert.equal(response.status, 400, field);
    assert.equal((await response.json()).error.code, "model_gateway_field_invalid");
    assert.equal(dispatched, false, `${field} never reaches the provider`);
    assert.deepEqual(events, [], "and nothing is reserved for it");
  }
});

test("images travel inline: a provider-side file is refused, and so is the Files API", async (t) => {
  /** @type {any[]} */
  const events = [];
  const fileImage = kernelRequest({ messages: [{ role: "user", content: [{ type: "image", source: { type: "file", file_id: "file-of-someone-else" } }] }] });
  const refused = await call(t, (_req, res) => res.end(), events, { body: fileImage });
  assert.equal(refused.status, 400);
  const upload = await call(t, (_req, res) => res.end(), events, { path: `${MODEL_GATEWAY_FILES_PREFIX}`, body: {} });
  assert.equal(upload.status, 404);
  assert.equal((await upload.json()).error.code, "model_gateway_files_unsupported");
  const inline = kernelRequest({ messages: [{ role: "user", content: [
    { type: "text", text: "见附图" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
  ] }] });
  const accepted = await call(t, (_req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.end(messagesStream("ok")); }, events, { body: inline });
  assert.equal(accepted.status, 200);
  await accepted.text();
});

test("the adapter's image-upload probe is the protocol working: counted on its own, never reported as a gateway failure", async (t) => {
  // 2026-09-28 onwards: the pinned kernel's DeepSeek adapter tries POST <base>/files
  // before every model request whose history holds an image and has no setting
  // that turns the attempt off. The refusal is deliberate (an uploaded file lives
  // under the one provider key) and the image then travels inline, so 166 of them
  // in the error ledger read as a failing gateway and were nothing of the kind.
  /** @type {any[]} */
  const failures = [];
  const handler = createModelGatewayHandler(config("http://127.0.0.1:1"), runtimeManager, { usageLedger: ledger([]) });
  const gateway = createServer((req, res) => { void handler(req, res, (/** @type {any} */ failure) => failures.push(failure)); });
  const base = await listen(gateway);
  t.after(() => new Promise((resolve) => { gateway.closeAllConnections(); gateway.close(resolve); }));
  const before = modelGatewayFilesRefusals();
  for (const [method, suffix] of [["POST", ""], ["POST", "/file_abc"], ["GET", "/file_abc"], ["DELETE", "/file_abc"], ["GET", ""]]) {
    const response = await fetch(`${base}${MODEL_GATEWAY_FILES_PREFIX}${suffix}`, { method, ...(method === "POST" ? { body: "{}", headers: { "content-type": "application/json" } } : {}) });
    assert.equal(response.status, 404, `${method} ${suffix}`);
    assert.equal((await response.json()).error.code, "model_gateway_files_unsupported");
  }
  assert.deepEqual(failures, [], "the probe's answer is not a failure the ledger should carry");
  assert.equal(modelGatewayFilesRefusals() - before, 5, "but it is counted");
  // A real refusal beside it is still reported, with its own code.
  const wrongMethod = await fetch(`${base}${MODEL_GATEWAY_MESSAGES_PATH}`, { method: "GET" });
  assert.equal(wrongMethod.status, 404);
  assert.deepEqual(failures.map((failure) => failure.code), ["not_found"]);
  assert.equal(modelGatewayFilesRefusals() - before, 5, "and is not counted as a probe");
});

test("the Messages route authenticates the workload token from x-api-key, and a bearer header is not it", async (t) => {
  /** @type {any[]} */
  const events = [];
  const wrong = await call(t, (_req, res) => res.end(), events, { headers: { "x-api-key": "not-the-token" }, body: kernelRequest() });
  assert.equal(wrong.status, 401);
  const bearer = await call(t, (_req, res) => res.end(), events, { headers: { "x-api-key": "", authorization: "Bearer workload-token" }, body: kernelRequest() });
  assert.equal(bearer.status, 401);
  assert.deepEqual(events, []);
});

test("a tool round trip keeps its shape: results ride in a user message, and the newest person's words are the prompt", async (t) => {
  /** @type {any[]} */
  const events = [];
  /** @type {any} */
  let body = null;
  const response = await call(t, (_req, res, received) => {
    body = received;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(messagesStream("done"));
  }, events, { body: kernelRequest({ messages: [
    { role: "user", content: [{ type: "text", text: "查看计划状态。" }] },
    { role: "assistant", content: [{ type: "text", text: "查看。" }, { type: "tool_use", id: "toolu_1", name: "evimed_plan", input: { action: "status" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "ok" }], is_error: false }] },
  ] }) });
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(body.messages.length, 3);
  assert.equal(body.messages[2].content[0].type, "tool_result");
});

test("both routes and the Files prefix are the gateway's, and nothing else under /internal/model is", () => {
  assert.ok(isModelGatewayPath(MODEL_GATEWAY_PATH));
  assert.ok(isModelGatewayPath(MODEL_GATEWAY_MESSAGES_PATH));
  assert.ok(isModelGatewayPath(`${MODEL_GATEWAY_FILES_PREFIX}/file-1/content`));
  assert.ok(!isModelGatewayPath("/internal/model/v1/filesystem"));
  assert.ok(!isModelGatewayPath("/internal/model/v1"));
});

test("Messages usage: a read from the cache is a hit, uncached input and cache writes are misses", () => {
  assert.deepEqual(messagesUsage({ input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 5, output_tokens: 7 }),
    { promptTokens: 105, completionTokens: 7, cacheHitTokens: 90, cacheMissTokens: 15 });
  assert.equal(messagesUsage({ output_tokens: 7 }), null, "no prompt count is no invoice");
  assert.equal(messagesUsage({ input_tokens: -1, output_tokens: 7 }), null);
  const receipt = parseMessagesReceipt(messagesStream("x"));
  assert.equal(receipt.id, "msg_provider_1");
  assert.deepEqual(receipt.usage, { promptTokens: 1000, completionTokens: 57, cacheHitTokens: 880, cacheMissTokens: 120 });
  // A 1 KiB window (the gateway keeps 16 KiB) against a ~6 KiB stream: the
  // opening event is only in the head, the closing ones only in the tail.
  const tail = createUsageTail(1024, { stream: true, protocol: "messages" });
  for (const chunk of messagesStream("y", 40).match(/[\s\S]{1,97}/g) ?? []) tail.observe(chunk);
  assert.equal(tail.finished(), true, "message_stop ends the stream the way [DONE] does");
  assert.deepEqual(tail.usage(), { promptTokens: 1000, completionTokens: 57, cacheHitTokens: 880, cacheMissTokens: 120 });
});


test("native Messages preserves the user's chosen effort, including off, without changing the certified model", async t => {
  for (const effort of ["low", "max", "off"]) {
    let seen;
    const response = await call(t, (_req, res, body) => { seen = body; res.writeHead(200, { "content-type": "text/event-stream" }); res.end(messagesStream("ok")); }, [], {
      body: kernelRequest({ model: "not-the-certified-model", thinking: { type: effort === "off" ? "disabled" : "enabled" },
        output_config: effort === "off" ? undefined : { effort } }) });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(seen.model, "deepseek-flash");
    assert.equal(seen.thinking.type, effort === "off" ? "disabled" : "enabled");
    assert.equal(seen.output_config?.effort, effort === "off" ? undefined : effort);
  }
});

test('the native Messages adapter carries material attribution with an empty capsule', async t => {
  let forwarded;
  const response = await call(t, (_req, res, body) => {
    forwarded = body;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(messagesStream('answer'));
  }, [], { sourceBound: true, body: kernelRequest({ messages: [{ role: 'user', content: 'Summarize “an example history”.' }] }) });
  assert.equal(response.status, 200);
  await response.text();
  const source = JSON.parse(forwarded.messages[0].content);
  assert.equal(source.parts[1].source.kind, 'quoted_material');
  assert.equal(source.parts[1].source.subject, 'unknown');
  assert.match(forwarded.system, /answer-source-check/);
});

/**
 * What the pinned adapter's `serialize` writes once a conversation's system prompt changed and a tool joined it, for a
 * model whose entry says `systemPromptUpdate: in-history` and `toolUpdate: addition-only` (`@deepseek-ai/dsh-llm-deepseek`
 * 0.2.2-rc.1): the update rides after the user turn as a system-role message, the joining tool is declared deferred and
 * named by reference, and the request carries the tool-changes beta. DeepSeek answered this shape with HTTP 200 on
 * 2026-12-11.
 */
function inHistoryUpdateRequest() {
  return kernelRequest({
    messages: [
      { role: "user", content: [{ type: "text", text: "整理这份表格。" }] },
      { role: "assistant", content: [{ type: "text", text: "好的。" }] },
      { role: "user", content: [{ type: "text", text: "再查一下知识库里有没有相关的。" }] },
      { role: "system", content: [
        { type: "text", text: "You are an AI agent powered by DeepSeek Harness. Today is 2026-12-11." },
        { type: "tool_addition", tool: { type: "tool_reference", name: "kb_search" } },
      ] },
    ],
    tools: [
      { name: "evimed_plan", description: "plan", input_schema: { type: "object", properties: {} } },
      { name: "kb_search", description: "search", input_schema: { type: "object", properties: {} }, defer_loading: true },
    ],
  });
}

test("N2/N14: the kernel's in-history system update and tool addition reach DeepSeek as written, with the tool-changes beta", async (t) => {
  /** @type {any[]} */
  const events = [];
  /** @type {any} */
  let seen = null;
  const response = await call(t, (req, res, body) => {
    seen = { headers: req.headers, body };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(messagesStream("ok"));
  }, events, { body: inHistoryUpdateRequest(), headers: { "anthropic-beta": "mid-conversation-tool-changes-2026-07-01" } });
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(seen.headers["anthropic-beta"], "mid-conversation-tool-changes-2026-07-01");
  assert.deepEqual(seen.body.messages, inHistoryUpdateRequest().messages, "the update is forwarded byte for byte, never folded into the person's words");
  assert.equal(seen.body.tools[1].defer_loading, true);
  assert.deepEqual(events.map((event) => event.type), ["reserve", "settle"]);
});

test("N14 property: a system update carries only the new prompt or a tool reference, and nothing else reaches the provider", async (t) => {
  const fc = (await import("fast-check")).default;
  const smuggled = fc.oneof(
    fc.constant({ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }),
    fc.constant({ type: "tool_use", id: "toolu_x", name: "evimed_plan", input: {} }),
    fc.constant({ type: "tool_result", tool_use_id: "toolu_x", content: "ok" }),
    fc.constant({ type: "thinking", thinking: "…", signature: "s" }),
    fc.constant({ type: "text", text: "" }),
    fc.constant({ type: "text", text: "x", cache_control: { type: "ephemeral" } }),
    fc.constant({ type: "tool_addition", tool: { type: "tool_reference", name: "kb_search" }, extra: true }),
    fc.constant({ type: "tool_addition", tool: { type: "tool_reference", name: "kb search" } }),
    fc.constant({ type: "tool_removal", tool: { type: "custom", name: "kb_search" } }),
    fc.constant({ type: "tool_addition", tool: { type: "tool_reference", name: "kb_search", input_schema: {} } }),
    fc.string({ maxLength: 12 }).filter((type) => !["text", "tool_addition", "tool_removal"].includes(type)).map((type) => ({ type })),
  );
  const placement = fc.constantFrom("system", "user", "assistant");
  await fc.assert(fc.asyncProperty(smuggled, placement, async (block, role) => {
    // A valid tool change in a user or assistant message is refused as well: tool changes ride only in a system update.
    const inner = role === "system" ? block : { type: "tool_addition", tool: { type: "tool_reference", name: "kb_search" } };
    const body = inHistoryUpdateRequest();
    body.messages[3] = { role, content: [{ type: "text", text: "update" }, inner] };
    /** @type {any[]} */
    const events = [];
    let dispatched = false;
    const response = await call(t, (_req, res) => { dispatched = true; res.end(); }, events, { body });
    assert.equal(response.status, 400, JSON.stringify({ role, inner }));
    assert.equal((await response.json()).error.code, "model_gateway_messages_invalid");
    assert.equal(dispatched, false);
    assert.deepEqual(events, [], "nothing is reserved for a refused request");
  }), { numRuns: 25 });
});

test("N14 property: anthropic-beta is forwarded only with values the pinned adapter writes; any other is refused, not stripped", async (t) => {
  const fc = (await import("fast-check")).default;
  const unknown = fc.string({ minLength: 1, maxLength: 40 })
    .map((value) => value.replace(/[\r\n\0,]/g, "").trim())
    .filter((value) => value !== "" && value !== "mid-conversation-tool-changes-2026-07-01");
  await fc.assert(fc.asyncProperty(unknown, fc.boolean(), async (value, alongside) => {
    const header = alongside ? `mid-conversation-tool-changes-2026-07-01, ${value}` : value;
    /** @type {any[]} */
    const events = [];
    let dispatched = false;
    const response = await call(t, (_req, res) => { dispatched = true; res.end(); }, events, { body: inHistoryUpdateRequest(), headers: { "anthropic-beta": header } });
    assert.equal(response.status, 400, header);
    assert.equal((await response.json()).error.code, "model_gateway_beta_invalid");
    assert.equal(dispatched, false);
    assert.deepEqual(events, []);
  }), { numRuns: 20 });
  // The known value is normalised (whitespace, repeats) and forwarded once; a request with none sends none.
  /** @type {any[]} */
  const seen = [];
  for (const header of [" mid-conversation-tool-changes-2026-07-01 ,mid-conversation-tool-changes-2026-07-01", undefined]) {
    const response = await call(t, (req, res) => {
      seen.push(req.headers["anthropic-beta"]);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(messagesStream("ok"));
    }, [], { body: header ? inHistoryUpdateRequest() : kernelRequest(), headers: header ? { "anthropic-beta": header } : {} });
    assert.equal(response.status, 200);
    await response.text();
  }
  assert.deepEqual(seen, ["mid-conversation-tool-changes-2026-07-01", undefined]);
});

test("N5: every answered stream is counted by what it carried, so a reasoning-only ending is measured, not guessed", async (t) => {
  const { modelStreamEndingMetricFamily, modelStreamShape } = await import("../src/modelGateway.mjs");
  const fc = (await import("fast-check")).default;
  // The shape is a total function of the three counts, and reasoning_only is exactly "reasoning, no text, no tool".
  fc.assert(fc.property(fc.nat(5), fc.nat(5), fc.nat(5), (text, reasoning, tools) => {
    const shape = modelStreamShape({ text, reasoning, tools });
    assert.equal(shape === "reasoning_only", reasoning > 0 && text === 0 && tools === 0);
    assert.equal(shape === "empty", reasoning === 0 && text === 0 && tools === 0);
  }), { numRuns: 200 });
  const series = () => Object.fromEntries(modelStreamEndingMetricFamily().series.map((row) => [`${row.labels.shape}|${row.labels.finish}|${row.labels.outcome}`, row.value]));
  const before = series();
  /** @param {string} name @param {any} data */
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const thinkingOnly = [
    event("message_start", { type: "message_start", message: { id: "msg_t", type: "message", role: "assistant", model: "deepseek-flash", content: [], usage: { input_tokens: 10, output_tokens: 1 } } }),
    event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
    event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "让我想想……" } }),
    event("content_block_stop", { type: "content_block_stop", index: 0 }),
    event("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }),
    event("message_stop", { type: "message_stop" }),
  ].join("");
  const argumentlessTool = [
    event("message_start", { type: "message_start", message: { id: "msg_u", type: "message", role: "assistant", model: "deepseek-flash", content: [], usage: { input_tokens: 10, output_tokens: 1 } } }),
    event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_9", name: "evimed_plan", input: {} } }),
    event("content_block_stop", { type: "content_block_stop", index: 0 }),
    event("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } }),
    event("message_stop", { type: "message_stop" }),
  ].join("");
  for (const [stream] of [[thinkingOnly], [argumentlessTool], [messagesStream("answer")]]) {
    const response = await call(t, (_req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.end(stream); }, [], { body: kernelRequest() });
    assert.equal(response.status, 200);
    await response.text();
  }
  const after = series();
  const grew = (key) => (after[key] ?? 0) - (before[key] ?? 0);
  assert.equal(grew("reasoning_only|end|completed"), 1, "a stream of reasoning alone that ended normally");
  assert.equal(grew("tools|tool_use|completed"), 1, "a tool call with no arguments is still a tool call");
  assert.equal(grew("text|end|completed"), 1);
});
