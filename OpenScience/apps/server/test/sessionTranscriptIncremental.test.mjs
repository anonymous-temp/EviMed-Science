// The run monitor's history read reads only what is new (E8-26): a whole read that reached the session's start is kept, and the next
// read pages back only to it, joining the records after it. For any append-only log and any schedule of polls the transcript is the one
// a fresh whole read returns.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { RuntimeManager } from "../src/runtimeManager.mjs";

/** A kernel holding one append-only session log, answering `session/list` and `session/page` the way the pinned kernel pages. */
function kernel() {
  /** @type {Record<string, any>[]} */
  const log = [];
  const calls = { list: 0, page: 0 };
  let turn = 0;
  let call = 0;
  const append = (/** @type {string} */ type, /** @type {Record<string, any>} */ data = {}) => log.push({ event: { seq: log.length + 1, type, time: 1_000 + log.length, data } });
  const answer = async (/** @type {any} */ _runtime, /** @type {any} */ _project, /** @type {string} */ method, /** @type {any} */ body) => {
    if (method === "session/list") { calls.list += 1; return { items: [{ sessionId: "s", projections: { asOfSeq: log.length } }] }; }
    if (method !== "session/page") throw new Error(`unexpected ${method}`);
    calls.page += 1;
    const { throughSeq, beforeSeq, maxMessages } = body.request;
    const upto = Math.min(throughSeq, beforeSeq == null ? Infinity : beforeSeq - 1);
    const visible = log.filter((entry) => entry.event.seq <= upto);
    // Pages by message: the last `maxMessages` message records and every record between them.
    const messageTypes = new Set(["user/message", "assistant/message", "tool/call", "tool/result"]);
    let messages = 0;
    let from = visible.length;
    while (from > 0 && messages < maxMessages) { from -= 1; if (messageTypes.has(visible[from].event.type)) messages += 1; }
    return { records: visible.slice(from), hasMore: from > 0 };
  };
  const actions = {
    turn: () => { turn += 1; append("turn/start", { turn }); append("user/message", { turn, content: [{ type: "text", text: `q${turn}` }], source: { kind: "user" } }); },
    chunk: () => append("assistant/chunk", { text: "x" }),
    reply: () => append("assistant/message", { turn, message: { content: [{ type: "text", text: `a${turn}` }] } }),
    tool: () => { call += 1; append("tool/call", { name: "bash", callId: `c${call}`, arguments: { n: call } }); },
    result: () => { if (call) append("tool/result", { callId: `c${call}`, message: { toolCallId: `c${call}`, content: [{ type: "text", text: "ok" }] } }); },
    end: () => append("turn/end", { turn, kind: "completed" }),
  };
  return { log, calls, answer, actions };
}

function manager(answer) {
  const runtime = { startedAt: new Date().toISOString() };
  const project = { userId: "u", id: "p" };
  const instance = new RuntimeManager({ runtimeIdleTimeoutMs: 0 });
  instance.runtimes.set(instance.key(project), runtime);
  instance.callKernel = answer;
  return { instance, project, runtime };
}

test("E8-26 for any append-only log and any schedule of polls, the resumed read equals a fresh whole read, and an unchanged head reads no page (fast-check)", async () => {
  let polls = 0;
  let resumed = 0;
  await fc.assert(fc.asyncProperty(
    fc.array(fc.array(fc.constantFrom("turn", "chunk", "reply", "tool", "result", "end", "chunk", "chunk"), { maxLength: 30 }), { minLength: 1, maxLength: 8 }),
    async (batches) => {
      const live = kernel();
      const fresh = kernel();
      const monitored = manager(live.answer);
      const control = manager(fresh.answer);
      for (const batch of batches) {
        for (const step of batch) { live.actions[step](); fresh.actions[step](); }
        const pagesBefore = live.calls.page;
        const got = await monitored.instance.sessionTranscript(monitored.project, "s", { wake: false });
        // The control reads the whole log from nothing each time, as every poll did before.
        control.instance.transcriptReads.clear();
        const expected = await control.instance.sessionTranscript(control.project, "s", { wake: false });
        assert.deepEqual(got, expected);
        if (!batch.length && live.log.length) assert.equal(live.calls.page, pagesBefore, "an unchanged head reads no page");
        polls += 1;
      }
      assert.ok(live.calls.page <= fresh.calls.page, "never more pages than reading everything every time");
      resumed += monitored.instance.transcriptReadStats.incremental + monitored.instance.transcriptReadStats.unchanged;
    },
  ), { numRuns: 200 });
  assert.ok(polls >= 200);
  assert.ok(resumed > 100, `the resumed paths were exercised (${resumed})`);
});

test("E8-26 a long session polled while it grows reads only its new pages, not the whole history again", async () => {
  const live = kernel();
  const { instance, project } = manager(live.answer);
  for (let index = 0; index < 40; index += 1) { live.actions.turn(); live.actions.tool(); live.actions.result(); live.actions.reply(); live.actions.end(); }
  await instance.sessionTranscript(project, "s", { wake: false });
  const whole = live.calls.page;
  assert.ok(whole >= 6, `the first read walks the whole session (${whole} pages)`);
  live.actions.turn(); live.actions.reply();
  const before = live.calls.page;
  const after = await instance.sessionTranscript(project, "s", { wake: false });
  assert.equal(live.calls.page - before, 1, "one page holds everything new");
  assert.equal(after.messages.filter((message) => message.role === "user").length, 41);
  assert.equal(instance.transcriptReadStats.incremental, 1);
  // A read the monitor does not make (one turn, a page before a sequence) walks as before and does not use what was kept.
  await instance.sessionTranscript(project, "s", { wake: false, currentTurn: true });
  assert.equal(instance.transcriptReadStats.incremental, 1);
  // A new runtime is a new log: nothing kept from the old one is used.
  instance.runtimes.set(instance.key(project), { startedAt: "later" });
  const pages = live.calls.page;
  await instance.sessionTranscript(project, "s", { wake: false });
  assert.ok(live.calls.page - pages >= whole, "a replaced runtime's session is read whole");
});
