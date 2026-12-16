// Metering had a price list and a vocabulary and no caller at all, which meant
// the platform could price a request it never counted. These are the
// properties that make the count worth trusting.
import assert from "node:assert/strict";
import test from "node:test";
import { createUsageTail, parseModelUsage, recordModelUsage, spendAdmission, summarizeUsage } from "../src/usageMetering.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const PEAK = new Date("2026-09-04T02:00:00.000Z"); // inside a weekday peak window
const OFF_PEAK = new Date("2026-09-04T20:00:00.000Z");

test("reads the provider's own token counts out of a non-streaming answer", () => {
  const body = JSON.stringify({
    id: "chat-1",
    choices: [{ message: { content: "hello" } }],
    usage: { prompt_tokens: 1200, completion_tokens: 340, prompt_cache_hit_tokens: 1000, prompt_cache_miss_tokens: 200 },
  });
  assert.deepEqual(parseModelUsage(body), {
    promptTokens: 1200,
    completionTokens: 340,
    cacheHitTokens: 1000,
    cacheMissTokens: 200,
  });
});

test("takes the last usage frame of a stream, not the first", () => {
  // A stream repeats the field; only the final frame describes the whole turn,
  // and billing the first would undercount every long answer.
  const stream = [
    'data: {"choices":[{"delta":{"content":"a"}}],"usage":null}',
    'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1}}',
    'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":900,"prompt_cache_hit_tokens":8}}',
    "data: [DONE]",
  ].join("\n\n");
  assert.deepEqual(parseModelUsage(stream), {
    promptTokens: 10,
    completionTokens: 900,
    cacheHitTokens: 8,
    cacheMissTokens: 2,
  });
});

test("a stream that reported no usage is not invented", () => {
  // `include_usage` is opt-in. A stream without it carries no counts, and a
  // guessed count on an invoice is worse than a visible gap.
  const stream = 'data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: [DONE]';
  assert.equal(parseModelUsage(stream), null);
  assert.equal(parseModelUsage(""), null);
});

test("charges the whole prompt at the miss rate when the split is absent", () => {
  const body = JSON.stringify({ usage: { prompt_tokens: 500, completion_tokens: 20 } });
  assert.deepEqual(parseModelUsage(body), {
    promptTokens: 500,
    completionTokens: 20,
    cacheHitTokens: 0,
    cacheMissTokens: 500,
  });
});

test("provider usage is read only from the response envelope, never assistant prose", () => {
  const body = JSON.stringify({
    id: "chat-prose",
    choices: [{ message: { role: "assistant", content: 'Example: "usage":{"prompt_tokens":999999,"completion_tokens":999999}' } }],
  });
  assert.equal(parseModelUsage(body), null);
  const stream = `data: ${body}\n\ndata: [DONE]\n\n`;
  assert.equal(parseModelUsage(stream), null);
  assert.equal(parseModelUsage(JSON.stringify({ choices: [{ delta: { usage: { prompt_tokens: 9, completion_tokens: 9 } } }] })), null);
});

test("the tail keeps the end of a large body without holding the body", () => {
  const tail = createUsageTail(256, { stream: true });
  const filler = "x".repeat(64 * 1024);
  tail.observe(Buffer.from(filler));
  tail.observe(Buffer.from('\ndata: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n'));
  assert.deepEqual(tail.usage(), {
    promptTokens: 7,
    completionTokens: 3,
    cacheHitTokens: 0,
    cacheMissTokens: 7,
  });
});

test("a stream's events are counted once each, however the chunks cut them, and keep-alives are not events", () => {
  // What the gateway knows of the output a call produced when the call is
  // lost before its usage frame (usageLedger.mjs OPEN_COST_VALUE).
  const body = 'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n: keep-alive\n\n'
    + Array.from({ length: 12 }, (_, index) => `data: {"choices":[{"delta":{"content":"t${index}"}}]}\r\n\r\n`).join("")
    + ": keep-alive\n\n";
  for (const size of [1, 2, 3, 5, 6, 7, 64, body.length]) {
    const tail = createUsageTail(256, { stream: true });
    for (let offset = 0; offset < body.length; offset += size) tail.observe(Buffer.from(body.slice(offset, offset + size)));
    assert.equal(tail.streamedEvents(), 13, `chunks of ${size}`);
  }
  const json = createUsageTail(256);
  json.observe('{"id":"x","choices":[{"message":{"content":"data: not an event"}}]}');
  assert.equal(json.streamedEvents(), 0, "a JSON body has no events");
});

test("a large non-stream response incrementally retains top-level id and usage", () => {
  const body = JSON.stringify({
    id: "provider-large-response",
    choices: [{ message: { content: "x".repeat(32 * 1024) } }],
    usage: { prompt_tokens: 17, completion_tokens: 5, prompt_cache_hit_tokens: 7, prompt_cache_miss_tokens: 10 },
  });
  const observer = createUsageTail(1024);
  for (let offset = 0; offset < body.length; offset += 137) observer.observe(body.slice(offset, offset + 137));
  assert.equal(observer.providerRequestId(), "provider-large-response");
  assert.deepEqual(observer.usage(), { promptTokens: 17, completionTokens: 5, cacheHitTokens: 7, cacheMissTokens: 10 });
  assert.ok(observer.retainedBytes() <= 2048, `observer retained ${observer.retainedBytes()} bytes`);
});

test("an event names who it bills, and costs half off peak", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-usage-"));
  try {
    const config = { dataDir, maxLogFileBytes: 1024 * 1024 };
    const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000, cacheHitTokens: 0, cacheMissTokens: 1_000_000 };
    const peak = await recordModelUsage({ config, userId: "alice", projectId: "paper1", model: "deepseek-v4-pro", usage, at: PEAK });
    const off = await recordModelUsage({ config, userId: "alice", projectId: "paper1", model: "deepseek-v4-pro", usage, at: OFF_PEAK });

    assert.equal(peak.userId, "alice");
    assert.equal(peak.projectId, "paper1");
    assert.equal(peak.peak, true);
    assert.equal(off.peak, false);
    // 1M cache-miss prompt at 9 + 1M output at 27 = 36, halved off peak.
    assert.equal(peak.cost, 36);
    assert.equal(off.cost, 18);
    assert.equal(peak.priced, true);

    const written = await readFile(path.join(dataDir, ".openscience", "usage.jsonl"), "utf8");
    assert.equal(written.trim().split("\n").length, 2);
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a model the price list does not know is still counted, and marked unpriced", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-usage-"));
  try {
    const config = { dataDir, maxLogFileBytes: 1024 * 1024 };
    const event = await recordModelUsage({
      config,
      userId: "alice",
      projectId: "paper1",
      model: "some-model-nobody-priced",
      usage: { promptTokens: 10, completionTokens: 5, cacheHitTokens: 0, cacheMissTokens: 10 },
      at: PEAK,
    });
    assert.equal(event.priced, false);
    assert.equal(event.cost, 0);
    assert.equal(summarizeUsage([event]).unpricedCalls, 1);
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("nothing is written when the answer reported no usage", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-usage-"));
  try {
    const config = { dataDir, maxLogFileBytes: 1024 * 1024 };
    assert.equal(await recordModelUsage({ config, userId: "a", projectId: "p", model: "deepseek-v4-pro", usage: null }), null);
    await assert.rejects(readFile(path.join(dataDir, ".openscience", "usage.jsonl"), "utf8"));
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a summary totals one account and leaves the others out", () => {
  const rows = [
    { at: "2026-09-03T00:00:00.000Z", resourceType: "model", userId: "alice", projectId: "p1", model: "deepseek-v4-pro", cacheHit: 0, cacheMiss: 100, output: 50, cost: 1.5, priced: true },
    { at: "2026-09-03T01:00:00.000Z", resourceType: "model", userId: "bob", projectId: "p2", model: "deepseek-v4-pro", cacheHit: 0, cacheMiss: 100, output: 50, cost: 9, priced: true },
    { at: "2026-08-01T00:00:00.000Z", resourceType: "model", userId: "alice", projectId: "p1", model: "deepseek-v4-flash", cacheHit: 0, cacheMiss: 10, output: 5, cost: 0.25, priced: true },
  ];
  const summary = summarizeUsage(rows, { userId: "alice", since: new Date("2026-09-01T00:00:00.000Z") });
  assert.equal(summary.calls, 1);
  assert.equal(summary.cost, 1.5);
  assert.equal(summary.promptTokens, 100);
  assert.equal(summary.completionTokens, 50);
  assert.deepEqual(summary.byModel, [{ model: "deepseek-v4-pro", calls: 1, cost: 1.5 }]);
});

const DAY = 24 * 60 * 60 * 1000;

function event(userId, cost, atMsAgo, now = Date.now()) {
  return {
    at: new Date(now - atMsAgo).toISOString(),
    resourceType: "model",
    userId,
    projectId: "p1",
    model: "deepseek-v4-pro",
    cacheHit: 0,
    cacheMiss: 1000,
    output: 500,
    cost,
    currency: "CNY",
    priced: true,
  };
}

test("no cap configured refuses nothing", () => {
  const rows = [event("alice", 1000, 0)];
  assert.deepEqual(spendAdmission(rows, { userId: "alice" }), { allowed: true });
});

test("a daily cap refuses once the day's spend reaches it, and says when it frees up", () => {
  const now = new Date("2026-09-04T12:00:00.000Z");
  const rows = [
    event("alice", 6, 20 * 60 * 60 * 1000, now.getTime()),
    event("alice", 5, 1 * 60 * 60 * 1000, now.getTime()),
  ];
  const verdict = spendAdmission(rows, { userId: "alice", dailyLimit: 10, now });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.window, "day");
  assert.equal(verdict.spent, 11);
  assert.equal(verdict.limit, 10);
  // The window is rolling, so it frees up 24h after the oldest charge still
  // inside it — not at a midnight the reader cannot see coming.
  assert.equal(verdict.resetsAt, new Date(now.getTime() - 20 * 60 * 60 * 1000 + DAY).toISOString());
});

test("spend outside the window does not count against it", () => {
  const now = new Date("2026-09-04T12:00:00.000Z");
  const rows = [event("alice", 100, 2 * DAY, now.getTime())];
  assert.deepEqual(spendAdmission(rows, { userId: "alice", dailyLimit: 10, now }), { allowed: true });
});

test("a weekly cap catches what a daily cap lets through", () => {
  const now = new Date("2026-09-04T12:00:00.000Z");
  const rows = [1, 2, 3, 4, 5, 6].map((days) => event("alice", 9, days * DAY - 3600_000, now.getTime()));
  assert.deepEqual(spendAdmission(rows, { userId: "alice", dailyLimit: 10, now }), { allowed: true });
  const weekly = spendAdmission(rows, { userId: "alice", dailyLimit: 10, weeklyLimit: 50, now });
  assert.equal(weekly.allowed, false);
  assert.equal(weekly.window, "week");
});

test("one account's spend never refuses another's run", () => {
  const now = new Date("2026-09-04T12:00:00.000Z");
  const rows = [event("bob", 1000, 3600_000, now.getTime())];
  assert.deepEqual(spendAdmission(rows, { userId: "alice", dailyLimit: 10, now }), { allowed: true });
});
