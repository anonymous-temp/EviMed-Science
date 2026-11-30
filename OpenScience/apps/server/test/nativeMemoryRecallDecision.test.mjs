// The memory search's decision when J24 does not settle: DeepSeek Flash names the related memories, and anything it cannot answer decides
// nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { RECALL_DECISION_PROMPT, createRecallDecision, parseRecallDecision } from "../src/nativeMemoryRecallDecision.mjs";

const config = { deepseekProviderEnabled: true, deepseekApiKey: "test-not-a-key", memoryExtractionModel: "deepseek-flash" };
const memories = [{ id: "a", text: "对青霉素过敏" }, { id: "b", text: "家住杭州西湖区" }];

test("an answer naming offered ids decides one boolean a memory; anything else decides nothing", () => {
  assert.deepEqual(parseRecallDecision('{"related":["a"]}', ["a", "b"]), [true, false]);
  assert.deepEqual(parseRecallDecision('{"related":[]}', ["a", "b"]), [false, false]);
  for (const content of ['{"related":["c"]}', '{"related":"a"}', "not json", '{"ids":["a"]}', null]) assert.equal(parseRecallDecision(content, ["a", "b"]), null);
});

test("one Flash call as the account's memory work, thinking off, the measured instruction, and the verdicts it returns", async () => {
  const calls = [];
  const decision = createRecallDecision({ config, callModel: async (_deps, call) => { calls.push(call); return { choices: [{ message: { content: '{"related":["a"]}' } }] }; } });
  assert.equal(decision.available, true);
  assert.deepEqual(await decision.decide("u1", "我对什么药过敏", memories), [true, false]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].purpose, "memory-extraction");
  assert.equal(calls[0].userId, "u1");
  assert.deepEqual(calls[0].body.thinking, { type: "disabled" });
  assert.equal(calls[0].body.messages[0].content, RECALL_DECISION_PROMPT);
  assert.deepEqual(JSON.parse(calls[0].body.messages[1].content).memories.map((memory) => memory.id), ["a", "b"]);
  assert.deepEqual(decision.counts, { decided: 1, failed: 0 });
});

test("off, unconfigured, failing or answering out of shape, it decides nothing and asks nobody when it cannot", async () => {
  let asked = 0;
  const callModel = async () => { asked += 1; throw new Error("down"); };
  assert.equal(await createRecallDecision({ config: { ...config, memoryRecallDecisionEnabled: false }, callModel }).decide("u", "q", memories), null);
  assert.equal(await createRecallDecision({ config: { ...config, deepseekApiKey: "" }, callModel }).decide("u", "q", memories), null);
  assert.equal(asked, 0);
  const failing = createRecallDecision({ config, callModel });
  assert.equal(await failing.decide("u", "q", memories), null);
  assert.deepEqual(failing.counts, { decided: 0, failed: 1 });
  const odd = createRecallDecision({ config, callModel: async () => ({ choices: [{ message: { content: '{"related":["zzz"]}' } }] }) });
  assert.equal(await odd.decide("u", "q", memories), null);
  assert.equal(await createRecallDecision({ config, callModel }).decide("u", "q", []), null, "nothing to decide, nothing asked");
});
