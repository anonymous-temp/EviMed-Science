import assert from "node:assert/strict";
import test from "node:test";
import { RunEventChannel } from "../src/runEventStream.mjs";

/** What a subscriber receives: each frame's type (its `event:` line) and its data, which carries the sequence. */
function listen(channel, since = 0) {
  const got = [];
  channel.subscribe({ write: (chunk) => {
    const lines = chunk.split("\n");
    const type = lines.find((part) => part.startsWith("event: "))?.slice(7);
    const data = lines.find((part) => part.startsWith("data: "));
    if (type && data) { const parsed = JSON.parse(data.slice(6)); got.push({ type, seq: parsed.seq, data: parsed }); }
  }, close() {} }, since);
  return got;
}

test("a tab opened in the middle of a round gets the round's operations back, not only the last tokens", () => {
  const channel = new RunEventChannel("run-1");
  channel.publish("run/state", { state: "running" });
  channel.publish("run/event", { event: { type: "tool/call", callId: "a", tool: "bash", input: { command: "ls" } } });
  channel.publish("run/event", { event: { type: "tool/result", callId: "a", status: "ok", output: "x" } });
  for (let i = 0; i < 2000; i += 1) channel.publish("run/event", { event: { type: "assistant/delta", text: "t" } });
  channel.publish("run/event", { event: { type: "tool/call", callId: "b", tool: "web_search", input: { query: "q" } } });
  const got = listen(channel);
  const calls = got.filter((envelope) => envelope.type === "run/event" && envelope.data?.event?.type?.startsWith("tool/")).map((envelope) => `${envelope.data.event.type}:${envelope.data.event.callId}`);
  assert.deepEqual(calls, ["tool/call:a", "tool/result:a", "tool/call:b"]);
  assert.equal(got[0].type, "run/state");
  assert.deepEqual(got.map((envelope) => envelope.seq), [...got.map((envelope) => envelope.seq)].sort((x, y) => x - y), "one sequence, in order");
  assert.ok(got.filter((envelope) => envelope.data?.event?.type === "assistant/delta").length <= 500, "tokens stay bounded by the replay buffer");
});

test("a resuming tab gets only what came after where it was, and the token buffer still bounds a long run", () => {
  const channel = new RunEventChannel("run-2");
  for (let i = 0; i < 700; i += 1) channel.publish("run/event", { event: { type: "tool/call", callId: `c${i}`, tool: "bash" } });
  assert.equal(channel.landmarks.length, 600);
  assert.equal(channel.buffer.length, 500);
  const got = listen(channel, 650);
  assert.deepEqual(got.map((envelope) => envelope.seq), Array.from({ length: 50 }, (_, i) => 651 + i));
});
