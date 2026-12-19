import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { SEAMS, loadHarnessModule, registerPluginProbe, registerScopedSkillCatalogue } from "@evimed/harness-port";

import {
  ALLOWED_WIRE_METHODS,
  DENIED_WIRE_METHODS,
  DshRuntimeAdapter,
  KERNEL_PLUMBING_EVENT_TYPES,
  decodeSessionFrame,
  isAllowedWireMethod,
  mapWireError,
  normalizeTranscript,
  subagentAddress,
  subagentListItems,
  transcriptToLedgerMessages,
} from "../src/dshRuntimeAdapter.mjs";

const golden = JSON.parse(await readFile(new URL("./fixtures/dsh/golden-frames.json", import.meta.url), "utf8"));
const streamingGolden = JSON.parse(await readFile(new URL("./fixtures/dsh/golden-frames-0.1.5-rc.1.json", import.meta.url), "utf8"));

/** The session the golden run actually happened in. Everything live in the fixture is this one. */
// Read out of the recording, not restated beside it. Every one of these was a
// literal, so a re-record meant editing four tests — and an assertion edited on
// every recording is one that stops being read. What each test is FOR is
// unchanged; only the run-specific values now come from the run.
const RECORDED_SESSION = golden.unary
  .find((entry) => entry.method === "session/create").response.result.value.sessionId;
/** The highest sequence the recorded page carries — what `session/list`
 *  publishes as `projections.asOfSeq` for this session. */
const RECORDED_HEAD = Math.max(...golden.history.map((record) => Number(record?.event?.seq ?? -1)));
/** The workspace the recorded run wrote into, taken from the write it made. */
const RECORDED_WRITE = golden.history
  .find((record) => record?.event?.type === "tool/call" && record.event.data?.name === "write")
  .event.data;

/**
 * A transport that answers from a script, so the adapter is tested without a
 * kernel. `call` is keyed by method name; `stream` by endpoint name, and it is
 * handed the args so a per-session script can answer per session — which is
 * the whole shape of 0.1.2's downlink.
 */
function scriptedTransport(script) {
  const calls = [];
  const opened = [];
  return {
    calls,
    opened,
    async call(method, payload) {
      calls.push({ method, payload });
      const answer = script[method];
      if (typeof answer === "function") return answer(payload, calls.length);
      if (answer === undefined) return { ok: false, error: { code: "gateway/internal", message: `no script for ${method}` } };
      return answer;
    },
    async *stream(endpoint, args) {
      opened.push({ endpoint, args });
      const answer = script[endpoint];
      const frames = typeof answer === "function" ? answer(args) : answer;
      for (const frame of frames ?? []) yield frame;
    },
  };
}

/* ------------------------------------------ the projection into the ledger */

test("a projected tool message reaches the gate, which reads only finished assistant messages", () => {
  // The projection rewrites `tool` to `assistant` — which the ledger wants —
  // but the completion timestamp was attached only to messages that were
  // already assistant. `assistantFinished` reads `info.time.completed`, so
  // every tool message arrived looking like a message still being streamed
  // and the delivery gate filtered it out. Artifacts, evidence provenance and
  // skill loads are all derived from tool parts: the gate saw a run that had
  // called no tools, and nothing said the messages had been dropped rather
  // than never made.
  const transcript = {
    sessionId: "ses_1",
    messages: [
      {
        role: "tool", source: "system", seq: 2, time: 1_700_000_000_000, turn: 1, step: 1,
        parts: [{ type: "tool", tool: "write", callId: "c1", status: "completed", input: { file_path: "a.md" }, output: "ok", error: null }],
        usage: null, interrupted: false,
      },
      {
        role: "assistant", source: "system", seq: 3, time: 1_700_000_000_100, turn: 1, step: 2,
        parts: [{ type: "text", text: "done" }], usage: null, interrupted: false,
      },
      {
        role: "user", source: "user", seq: 1, time: 1_699_999_999_000, turn: 1, step: 0,
        parts: [{ type: "text", text: "go" }], usage: null, interrupted: false,
      },
    ],
  };
  const messages = transcriptToLedgerMessages(transcript);

  // The gate's own filter, verbatim in shape: role assistant AND finished.
  const finished = (message) => Boolean(message?.info?.time?.completed ?? message?.completed ?? message?.info?.error);
  const visible = messages.filter((message) => message.info.role === "assistant" && finished(message));

  assert.equal(visible.length, 2, "the tool message and the assistant message must both be visible to the gate");
  const toolMessage = visible.find((message) => message.parts.some((part) => part.type === "tool"));
  assert.ok(toolMessage, "the message carrying the tool part is the one the gate derives artifacts from");
  assert.equal(toolMessage.parts[0].tool, "write");
  assert.equal(toolMessage.parts[0].state.status, "completed");
  assert.equal(toolMessage.parts[0].state.input.file_path, "a.md");

  // Negative controls.
  // A user message must not become visible: widening the timestamp to every
  // role would make the gate read the question as an answer.
  assert.equal(messages.find((message) => message.info.role === "user")?.info?.time, undefined);
  // And whether the call finished still travels in the part, not in the
  // message: a pending call must stay pending while its message is readable.
  const pending = transcriptToLedgerMessages({
    sessionId: "ses_1",
    messages: [{
      role: "tool", source: "system", seq: 4, time: 1_700_000_000_200, turn: 1, step: 3,
      parts: [{ type: "tool", tool: "read", callId: "c2", status: "pending", input: {}, output: "", error: null }],
      usage: null, interrupted: false,
    }],
  })[0];
  assert.ok(finished(pending), "the record of the call is complete even when the call is not");
  assert.equal(pending.parts[0].state.status, "pending", "and the call's own status must not be overwritten by that");
});

test("how the turn ended reaches the ledger instead of being computed and dropped", () => {
  // `normalizeTranscript` decodes `turn/end` — done, refused, out of tokens,
  // errored — and this projection returned only `messages`, so the stop reason
  // was worked out on every read and thrown away. `readSessionHistory` hands
  // the control plane this array and nothing else, which is why a run that was
  // refused, a run that hit a token ceiling and a run that simply stopped all
  // reached the ledger as the same silence.
  const base = {
    sessionId: "ses_1",
    messages: [
      { role: "assistant", source: "system", seq: 1, time: 10, turn: 1, step: 1, parts: [{ type: "text", text: "a" }], usage: null, interrupted: false },
      { role: "assistant", source: "system", seq: 2, time: 20, turn: 1, step: 2, parts: [{ type: "text", text: "b" }], usage: null, interrupted: false },
    ],
  };

  const errored = transcriptToLedgerMessages({ ...base, turnEnd: { kind: "error", code: "runtime_session_error" } });
  assert.deepEqual(errored.at(-1).info.turnEnd, { kind: "error", code: "runtime_session_error" }, "the last message carries the ending");
  assert.deepEqual(errored.at(-1).info.error, { name: "error", code: "runtime_session_error" });
  assert.equal(errored[0].info.turnEnd, undefined, "only the last message ends the turn");
  assert.equal(errored[0].info.error, undefined);

  const done = transcriptToLedgerMessages({ ...base, turnEnd: { kind: "completed" } });
  assert.deepEqual(done.at(-1).info.turnEnd, { kind: "completed" });
  assert.equal(done.at(-1).info.error, undefined, "finishing is not an error");

  // Negative controls.
  const silent = transcriptToLedgerMessages({ ...base, turnEnd: null });
  assert.equal(silent.at(-1).info.turnEnd, undefined);
  const interrupted = transcriptToLedgerMessages({
    sessionId: "ses_1",
    messages: [{ ...base.messages[0], interrupted: true }],
    turnEnd: { kind: "error", code: "runtime_session_error" },
  });
  assert.deepEqual(interrupted.at(-1).info.error, { name: "interrupted" });
  assert.deepEqual(interrupted.at(-1).info.turnEnd, { kind: "error", code: "runtime_session_error" });
});

/* ------------------------------------------------------- the 0.1.2 method set */

test("the method allow-list is derived from the seam manifest, and 0.1.1's dotted names are not on it", () => {
  // The allow-list is the service methods plus the gateway's own pseudo-
  // endpoints, and the two are separate manifest fields because they are
  // different kinds of thing: `$events/result` is claimed by the gateway before
  // any method lookup, so it obeys neither the `namespace/method` grammar nor
  // the `unaryArgs` contract every typert call has. Folding it into
  // `wire.unary` would have meant relaxing the grammar assertion that proves
  // 0.1.2 renamed every method dotted-to-slashed -- trading a real guarantee
  // for one endpoint that was never of that kind.
  const gateway = Object.values(SEAMS.wire.gatewayEndpoints);
  assert.equal(ALLOWED_WIRE_METHODS.size, SEAMS.wire.unary.length + gateway.length);
  assert.equal(DENIED_WIRE_METHODS.size, SEAMS.wire.denied.length);
  for (const endpoint of gateway) assert.ok(isAllowedWireMethod(endpoint), `${endpoint} must be callable`);
  assert.ok(isAllowedWireMethod("$events/result"), "answering a kernel question is a call this control plane makes");
  // The split used to be pinned as a total ("allowed + denied === 50"). Kept,
  // adjusted, rather than dropped when the gateway endpoint arrived: the number
  // is what notices a method being added to one half without a decision about
  // the other. Disjointness is asserted beside it, because a method that is
  // both allowed and denied would keep the total right.
  // Nine kernel calls, five EviMed probe calls and three scoped skill calls,
  // 129 refused methods and the gateway acknowledgement. Browser model
  // selection has its own validated proxy policy; the run's wire still
  // classifies these methods as denied. 0.2.0 added five: the product-usage
  // reporter's three (denied on the proxy as well) and the two the page's
  // question dialog answers with. 0.2.1 added seven and retired three: the
  // plugin market's three and chain-of-thought translation's two (both denied
  // on the proxy as well), `remoteAccess/follow` (open there: the page's own
  // access snapshot) and `terminal/attach` in place of `follow`, `resize` and
  // `write`; the adapter calls none of them.
  // 0.2.2 added 51 and retired two: the forge's, liveshare's, plugin details' and action cards' (denied on the proxy as well), the
  // automation tasks' and the session-state reads the page uses; the adapter calls `schedule/list` alone of them.
  // The patient-matching plugin adds its two status/cancel methods (allowed).
  // The memory bridge adds one read-only registration receipt method (allowed).
  // 0.3 adds 108 methods and retires six; 0.3.0-rc.4 adds the two userQuestions blocking-timeout methods (denied to the adapter). The adapter calls none of the additions.
  assert.equal(ALLOWED_WIRE_METHODS.size + DENIED_WIRE_METHODS.size, 338);
  for (const method of ["subagents/interruptByUser", "subagents/prompt", "officeKit/render", "officeKit/generation", "workspaceFiles/search", "mcpManager/probe", "agentTeams/setEnabled", "cuaAccess/revoke"]) {
    assert.ok(DENIED_WIRE_METHODS.has(method), method);
  }
  assert.ok(ALLOWED_WIRE_METHODS.has("patientMatching/status"));
  assert.ok(ALLOWED_WIRE_METHODS.has("patientMatching/cancel"));
  for (const method of ALLOWED_WIRE_METHODS) {
    assert.ok(!DENIED_WIRE_METHODS.has(method), `${method} is both allowed and denied`);
  }

  for (const method of ["session/create", "session/prompt", "session/cancel", "session/page", "session/fork", "session/list", "session/projections", "skills/list", "agentPresets/list"]) {
    assert.ok(isAllowedWireMethod(method), method);
  }
  // The rename is the migration: a live 0.1.2 kernel answers 404 to the dotted
  // spelling, so leaving it on the allow-list would turn "this method is gone"
  // into a transport error at the far end of a container boundary.
  for (const method of ["session.create", "session.prompt", "session.list", "session.history", "subagent.list", "skill.list", "agentPreset.list"]) {
    assert.ok(!isAllowedWireMethod(method), `${method} is 0.1.1's name`);
  }
  assert.ok(!isAllowedWireMethod("host.describe"), "0.1.2 removed host.describe with the rest of ApiProxy");
  assert.ok(!isAllowedWireMethod("host/describe"), "and it did not come back under a slash");
  assert.ok(!isAllowedWireMethod("subagents/history"), "subagent history is session/page with a subagent address now");

  assert.ok(!isAllowedWireMethod("settings/update"));
  assert.ok(!isAllowedWireMethod("credentials/set"));
  assert.ok(!isAllowedWireMethod("session/selectModel"), "the model is the deployment's decision, not the run's");
  assert.ok(!isAllowedWireMethod("models/catalog"), "the run cannot enumerate the kernel's provider configuration");
  assert.ok(!isAllowedWireMethod("workspace/delete"));
  assert.ok(!isAllowedWireMethod("session/status"), "the kernel publishes no such method");
});

test("owned plugin probe methods have exact actual Typert registrations and closed argument framing", async () => {
  const { Context } = await loadHarnessModule("@deepseek-ai/cordis");
  const { remoteMethods } = await loadHarnessModule("@deepseek-ai/dsh-typert-protocol");
  const ctx = new Context();
  try {
    const probe = await registerPluginProbe(ctx);
    assert.equal(probe.typertRemote.namespace, "evimedPlugins");
    const actual = remoteMethods(probe).map(item => `${probe.typertRemote.namespace}/${item.method}`).sort();
    assert.deepEqual(actual, ["evimedPlugins/builtin", "evimedPlugins/extensionInvocationFacts", "evimedPlugins/memoryRegistration",
      "evimedPlugins/status", "evimedPlugins/verify", "evimedPlugins/verifyExtensions"]);
    assert.deepEqual(SEAMS.wire.unary.filter(method => method.startsWith("evimedPlugins/")).sort(), actual);
    for (const method of actual) {
      assert.ok(ALLOWED_WIRE_METHODS.has(method));
      const expectedArgs = method === "evimedPlugins/extensionInvocationFacts" ? ["request"] : [];
      assert.deepEqual(SEAMS.wire.unaryArgs[method], expectedArgs);
      assert.equal(probe[method.split("/")[1]].length, expectedArgs.length);
    }
  } finally { await ctx.fiber.dispose(); }
});

test("scoped skill methods have exact actual Typert registrations and positional wire arguments", async () => {
  const { Context } = await loadHarnessModule("@deepseek-ai/cordis");
  const { remoteMethods } = await loadHarnessModule("@deepseek-ai/dsh-typert-protocol");
  const ctx = new Context();
  try {
    const catalogue = await registerScopedSkillCatalogue(ctx);
    const actual = remoteMethods(catalogue).map(item => `${catalogue.typertRemote.namespace}/${item.method}`).sort();
    assert.deepEqual(actual, ["evimedSkills/list", "evimedSkills/read", "evimedSkills/snapshotBuiltin"]);
    assert.deepEqual(SEAMS.wire.unary.filter(method => method.startsWith("evimedSkills/")).sort(), actual);
    for (const method of actual) {
      assert.ok(ALLOWED_WIRE_METHODS.has(method));
      const args = method === "evimedSkills/list" ? ["sessionId"] : ["sessionId", "key"];
      assert.deepEqual(SEAMS.wire.unaryArgs[method], args);
      assert.equal(catalogue[method.split("/")[1]].length, args.length + 1, "the local signal is transport-owned");
    }
  } finally { await ctx.fiber.dispose(); }
});

test("a forbidden method is refused before it reaches the container", async () => {
  const transport = scriptedTransport({});
  const adapter = new DshRuntimeAdapter(transport);
  await assert.rejects(adapter.call("settings/update", {}), /not on the allow-list/);
  await assert.rejects(adapter.call("session.list", {}), /not on the allow-list/);
  assert.deepEqual(transport.calls, [], "a refused method must not be sent");
});

test("kernel error codes map to ours, and an unknown one is named rather than folded away", () => {
  // Every code here was taken off the live 0.1.2 kernel (see the fixture's own
  // `$recorded` lines). 0.1.2 slashed its error codes along with its method
  // names — `session/not-found`, not `session-not-found` — so a map still
  // holding the dashed spellings answers `runtime_wire_protocol_mismatch` to
  // every real failure the kernel can have, and the one code the ledger acts
  // on differently (a session that does not exist yet, which is normal for a
  // run that has not begun) stops being distinguishable from a broken run.
  const byCode = Object.fromEntries(golden.errors.map((error) => [error.code, error]));

  assert.deepEqual(mapWireError(byCode["session/not-found"]), {
    code: "runtime_session_not_found",
    message: 'session "nope" not found',
  });
  assert.equal(mapWireError(byCode["agent-preset/locked"]).code, "runtime_preset_unavailable");
  assert.equal(mapWireError(byCode["gateway/input-invalid"]).code, "runtime_wire_protocol_mismatch");

  // Negative control: a code no build knows must stay named rather than
  // disappearing into a generic failure.
  const unknown = mapWireError(byCode.teleported);
  assert.equal(unknown.code, "runtime_wire_protocol_mismatch");
  assert.match(unknown.message, /teleported/);
});

/* --------------------------------------------------- the unary call shapes */

test("a session is created on the one composition, under 0.1.2's request descriptor", async () => {
  const transport = scriptedTransport({ "session/create": { ok: true, value: { sessionId: "s-1", agentPreset: "evimed-universal" } } });
  const adapter = new DshRuntimeAdapter(transport);
  const created = await adapter.createSession({ cwd: "/workspace" });
  assert.deepEqual(created, { sessionId: "s-1", agentPreset: "evimed-universal" });
  assert.equal(transport.calls[0].method, "session/create");
  // Arguments moved inside a named descriptor in 0.1.2; the flat payload is a
  // boundary-validation refusal, not a tolerated variant.
  assert.deepEqual(transport.calls[0].payload, { request: { cwd: "/workspace", agentPreset: "evimed-universal" } });

  // Shaped exactly like the request the live kernel accepted, modulo our preset.
  const [liveCreate] = golden.unary.filter((entry) => entry.method === "session/create");
  assert.deepEqual(Object.keys(transport.calls[0].payload), Object.keys(liveCreate.request.args));

  await adapter.createSession({ cwd: "/workspace", sessionId: "ses_x" });
  assert.deepEqual(transport.calls[1].payload, { request: { cwd: "/workspace", agentPreset: "evimed-universal", sessionId: "ses_x" } });
});

test("a prompt carries a request id and no system field, because the protocol has one and not the other", async () => {
  const transport = scriptedTransport({ "session/prompt": { ok: true, value: { accepted: true } } });
  const adapter = new DshRuntimeAdapter(transport);
  await adapter.prompt({ sessionId: "s-1", text: "题面" });
  await adapter.prompt({ sessionId: "s-1", text: "题面", mode: "steer" });
  const [first, second] = transport.calls;

  assert.equal(first.method, "session/prompt");
  assert.equal(first.payload.request.sessionId, "s-1");
  assert.equal(first.payload.request.mode, "queue");
  assert.equal(second.payload.request.mode, "steer");
  assert.deepEqual(first.payload.request.content, [{ type: "text", text: "题面" }]);
  assert.ok(first.payload.request.requestId, "0.1.2 requires the client's own id for the submission");
  assert.notEqual(first.payload.request.requestId, second.payload.request.requestId, "two dispatches sharing one id are indistinguishable in the queue");
  assert.ok(!("system" in first.payload.request), "research context travels as a workspace file, not a side channel");
  assert.ok(!("system" in first.payload), "and not one level up either");

  // The live request's own field set, so a field the kernel requires cannot go
  // missing without this failing.
  const [livePrompt] = golden.unary.filter((entry) => entry.method === "session/prompt");
  assert.deepEqual(Object.keys(first.payload.request).sort(), Object.keys(livePrompt.request.args.request).sort());
});

test("the readiness probe is a real wire call, so it also proves the cookie", async () => {
  // 0.1.2 removed `host.describe`, and a probe that only checked for a
  // listening port would pass against a kernel that refuses every subsequent
  // call as unauthenticated.
  const transport = scriptedTransport({ "session/list": { ok: true, value: { items: [{ sessionId: "a" }, { sessionId: "b" }] } } });
  const adapter = new DshRuntimeAdapter(transport);
  assert.deepEqual(await adapter.describe(), { sessions: 2 });
  assert.equal(transport.calls[0].method, "session/list");
  assert.deepEqual(transport.calls[0].payload, { _request: {} }, "session/list's descriptor is named `_request`, not `request`");
  assert.deepEqual(SEAMS.wire.unaryArgs["session/list"], ["_request"]);
});

test("cancel and fork travel under the request descriptor too", async () => {
  const transport = scriptedTransport({
    "session/cancel": { ok: true, value: { accepted: true } },
    "session/fork": { ok: true, value: { sessionId: "forked" } },
  });
  const adapter = new DshRuntimeAdapter(transport);
  await adapter.cancel({ sessionId: "s-1" });
  assert.deepEqual(transport.calls[0], { method: "session/cancel", payload: { request: { sessionId: "s-1" } } });
  assert.deepEqual(await adapter.fork({ sessionId: "s-1", atSeq: 12 }), { sessionId: "forked" });
  assert.deepEqual(transport.calls[1].payload, { request: { sessionId: "s-1", atSeq: 12 } });
  await adapter.fork({ sessionId: "s-1" });
  assert.deepEqual(transport.calls[2].payload, { request: { sessionId: "s-1" } }, "an absent atSeq is absent, not null");
});

test("a session's children are its own catalogue projection, read without activating it", async () => {
  // 0.1.7 retired `subagents/list`; the recorded answer of `session/projections`.
  const row = { id: "child", createdAt: 1790564989642, mode: "one-shot", label: "证据评价表" };
  const transport = scriptedTransport({ "session/projections": { ok: true, value: { asOfSeq: 65, values: { subagentCatalog: [row] } } } });
  const adapter = new DshRuntimeAdapter(transport);
  assert.deepEqual(await adapter.subagents({ sessionId: "s-1" }), [row]);
  assert.deepEqual(transport.calls[0], { method: "session/projections", payload: { request: { sessionId: "s-1" } } });
  assert.deepEqual(SEAMS.wire.unaryArgs["session/projections"], ["request"]);
  assert.equal(SEAMS.wire.unaryArgs["subagents/list"], undefined, "a retired method stays out of the allowed half");
  // A session that does not exist answers null, and has no children.
  const missing = new DshRuntimeAdapter(scriptedTransport({ "session/projections": { ok: true, value: null } }));
  assert.deepEqual(await missing.subagents({ sessionId: "gone" }), []);
});

/* ----------------------------------------------- normalizing a real transcript */

test("the live session/page records normalize into a transcript the gate can read", () => {
  // `session.history` returned `{events}`; `session/page` returns `{records}`,
  // and a record is `{type:'event'|'chunks', …}`. These are the 32 records the
  // pinned kernel returned for one real run.
  const transcript = normalizeTranscript(RECORDED_SESSION, golden.history);
  assert.equal(transcript.sessionId, RECORDED_SESSION);
  assert.equal(transcript.lastSeq, RECORDED_HEAD);
  assert.deepEqual(transcript.turnEnd, { kind: "completed" });

  const users = transcript.messages.filter((message) => message.role === "user");
  assert.ok(users.length >= 2, "the recording must carry the typed and the injected message this asserts about");
  assert.equal(users[0].source, "user");
  // The prompt the recording sent, read off the recording's own request.
  const recordedPrompt = golden.unary.find((entry) => entry.method === "session/prompt").request.args.request.content[0].text;
  assert.equal(users[0].parts[0].text, recordedPrompt);
  // What the source field is for: telling an injected context apart from
  // something the user typed. Asserted as "at least one of each kind that is
  // not `user`", because the composition decides how many injections a run
  // gets and that is not a property of the decoder.
  const injected = users.slice(1);
  assert.ok(injected.length > 0 && injected.every((message) => message.source !== "user"),
    "every message after the typed one is an injection and must say so");
  // Format 4 names each producer: the runtime context is `runtime-context`,
  // where format 3 said `plugin` for every producer alike. 0.3 words it as a
  // reminder that "describes your current session" (0.2 said "Current runtime context").
  assert.ok(injected.some((message) => message.source === "runtime-context" && /describes your current session/.test(message.parts[0].text)),
    "the runtime context arrives as a user message its producer names, not a side channel");

  // How many assistant turns a model takes is the model's business; that each
  // decodes, and that the last one carries the answer, is the decoder's.
  const assistants = transcript.messages.filter((message) => message.role === "assistant");
  assert.ok(assistants.length >= 2, "the recorded turn must carry more than one assistant message");
  // 0.1.2's usage is `{inputTokens, outputTokens, cacheReadTokens, …}`; the
  // 0.1.1 fixture said `promptCacheHitTokens`. Both names are read, and this
  // compares the decode against the very frame it came from — stronger than a
  // remembered number, which only ever pinned one recording's arithmetic.
  const wireUsage = golden.history
    .filter((record) => record?.event?.type === "assistant/message" && record.event.data?.usage)
    .at(-1).event.data.usage;
  assert.deepEqual(assistants.at(-1).usage, {
    input: wireUsage.inputTokens,
    output: wireUsage.outputTokens,
    cacheHit: wireUsage.cacheReadTokens,
    cacheMiss: 0,
  });
  assert.ok(wireUsage.cacheReadTokens > 0, "the recording must carry a cache hit, or the mapping above proves nothing");
  // An assistant message whose content blocks are a `tool-call` (and, with
  // thinking on, a `reasoning` block) contributes no text and no tool part: the
  // call arrives as its own `tool/call` event, and counting it here as well
  // would double every tool in the transcript.
  assert.ok(assistants[0].parts.length > 0 && assistants[0].parts.every((part) => ["text", "reasoning"].includes(part.type)),
    "the tool call must not also appear as a part of the message that made it");
  // The answer, and only the answer, as text. A reasoning block may sit beside
  // it — `assistants[0]` above asserts reasoning blocks are ordinary — so this
  // pins what the gate reads as prose rather than the block count, which is the
  // model's business and changed between recordings.
  const lastWire = golden.history.filter((record) => record?.event?.type === "assistant/message").at(-1).event.data.message.content;
  assert.deepEqual(assistants.at(-1).parts.filter((part) => part.type === "text"),
    lastWire.filter((block) => block.type === "text").map((block) => ({ type: "text", text: block.text })));
  assert.ok(assistants.at(-1).parts.every((part) => ["text", "reasoning"].includes(part.type)),
    "the settled answer carries prose and reasoning only; a tool part here would double the call");

  const tools = transcript.messages.flatMap((message) => message.parts).filter((part) => part.type === "tool");
  assert.deepEqual(tools.map((part) => part.tool),
    golden.history.filter((record) => record?.event?.type === "tool/call").map((record) => record.event.data.name),
    "every recorded call, once, in order");
  // The delegation is whichever tool the preset offers a conversation: the native one-shot `subagent` since the
  // general conversation line, `evimed_delegate` for a professional workflow. Both decode as one call and one result.
  assert.ok(tools.some((part) => part.tool === "write") && tools.some((part) => ["subagent", "evimed_delegate"].includes(part.tool)),
    "one run, both shapes: a file write and a delegation");
  assert.ok(tools.every((part) => part.status === "completed"), "every call's format-4 result paired with its call");
  assert.equal(tools[0].callId, RECORDED_WRITE.callId);
  // The pairing that matters, and the one a hand-authored fixture got wrong:
  // the live call id hangs off `message.source.callId` and the text sits inside
  // a nested `tool-result` block. Read flat, every call on a real run stayed
  // `pending` with empty output.
  assert.equal(tools[0].status, "completed");
  assert.match(tools[0].output, /Created file/);
  assert.deepEqual(tools[0].input, JSON.parse(RECORDED_WRITE.arguments));

  // A `chunks` record is a run of deltas the following message already
  // summarises; replaying it would double the text. DSH 0.1.5 stopped writing
  // them — the stream settles inside `assistant/message` now — so a live
  // recording no longer carries one, and the rule is asserted against a record
  // of that shape directly. The fixture cannot supply it and a synthetic one
  // must not be smuggled into the fixture, so it is built here, in the open.
  assert.ok(!golden.history.some((record) => record.type === "chunks"),
    "0.1.5 stopped writing chunks records; a recording that has one is from an older kernel");
  const withChunks = normalizeTranscript(RECORDED_SESSION, [
    ...golden.history,
    { type: "chunks", event: { type: "chunkrow/assistant-chunks", seq: RECORDED_HEAD + 1, data: { text: "double me" } } },
  ]);
  assert.ok(!JSON.stringify(withChunks.messages).includes("double me"),
    "a chunks record must contribute no text, whichever kernel wrote it");
  assert.equal(transcript.messages.some((message) => message.parts.some((part) => part.text === "recorded")), false);
});

test("a tool call whose result never arrived stays pending, and an errored one says why", () => {
  const transcript = normalizeTranscript("s-1", golden.synthesized.history);
  const tools = transcript.messages.flatMap((message) => message.parts).filter((part) => part.type === "tool");
  assert.equal(tools.length, 2);
  const [fullText, submit] = tools;
  assert.equal(fullText.status, "error");
  assert.equal(fullText.error.code, "full_text_not_available");
  assert.equal(submit.status, "pending", "a call whose result never arrived must not look like a success");
  assert.deepEqual(transcript.subagents, [{
    sessionId: "child-1",
    parentSessionId: "s-1",
    label: "证据综述",
    capability: "clinical-evidence-synthesis",
  }]);
});

test("an empty or malformed page is an empty transcript, not a crash", () => {
  assert.deepEqual(normalizeTranscript("s-1", []).messages, []);
  assert.deepEqual(normalizeTranscript("s-1", null).messages, []);
  const junk = normalizeTranscript("s-1", [{ event: null }, { event: { type: "unheard-of", seq: 3, data: {} } }, "nonsense"]);
  assert.deepEqual(junk.messages, []);
  assert.equal(junk.lastSeq, 3);
});

test("each turn-end kind lands on its own code, and an unknown kind is counted", () => {
  const cases = [
    ["completed", null, undefined],
    ["aborted", "runtime_canceled", undefined],
    ["blocked", "runtime_session_error", "turn_blocked"],
    ["error", "runtime_session_error", undefined],
    ["max-tokens", "runtime_session_error", "model_max_tokens"],
    ["interrupted", "runtime_stopped", undefined],
  ];
  assert.deepEqual(cases.map(([kind]) => kind), SEAMS.turnEndKinds, "every kind the manifest publishes must be covered here");
  for (const [kind, code, subCode] of cases) {
    const transcript = normalizeTranscript("s", [{ type: "event", event: { type: "turn/end", seq: 1, data: { turn: 1, reason: { kind } } } }]);
    assert.equal(transcript.turnEnd.kind, kind, kind);
    assert.equal(transcript.turnEnd.code, code ?? undefined, kind);
    assert.equal(transcript.turnEnd.subCode, subCode, kind);
  }
  const unknown = normalizeTranscript("s", [{ type: "event", event: { type: "turn/end", seq: 1, data: { turn: 1, reason: { kind: "teleported" } } } }]);
  assert.equal(unknown.turnEnd.kind, "unknown");
  assert.equal(unknown.turnEnd.code, "runtime_turn_end_unknown");
});

test("a turn the spending limit refused says so, and any other model error stays a session error", () => {
  // As the kernel recorded it on production (2026-09-27): our gateway's 402.
  const ended = (error) => normalizeTranscript("s", [{ type: "event", event: {
    type: "turn/end", seq: 1, data: { turn: 1, reason: { kind: "error", error } } } }]).turnEnd;
  assert.equal(ended({ message: "The model gateway is temporarily unavailable.", code: "HTTP_402", status: 402 }).code, "runtime_spend_limit_reached");
  // Actual v6 kernel specimen: rejected before any assistant computation, preserved as QUOTA.
  const quota={message:"The model gateway is temporarily unavailable.",code:"QUOTA",status:402};
  assert.equal(ended(quota).code,"runtime_spend_limit_reached");
  const quotaFrame=decodeSessionFrame("s",{type:"event",event:{type:"turn/end",seq:1,data:{turn:1,reason:{kind:"error",error:quota}}}});
  assert.equal(/** @type {any} */ (quotaFrame.event).errorCode,"runtime_spend_limit_reached");
  assert.equal(ended({ message: "The model gateway is temporarily unavailable.", code: "HTTP_502", status: 502 }).code, "runtime_session_error");
  // As kernel 0.1.7 recorded the same refusal on production (2026-10-05): the code was renamed, the status was not.
  assert.equal(ended({ message: "The model gateway is temporarily unavailable.", code: "QUOTA", status: 402 }).code, "runtime_spend_limit_reached");
  // The kernel also says `QUOTA` from wording; a provider's exhausted balance reaches it as our 502 and is not the researcher's limit.
  assert.equal(ended({ message: "The model provider refused the call: its balance is exhausted.", code: "QUOTA", status: 502 }).code, "runtime_session_error");
  const live = decodeSessionFrame("s", { type: "event", event: {
    type: "turn/end", seq: 27, data: { turn: 1, reason: { kind: "error", error: { message: "The model gateway is temporarily unavailable.", code: "QUOTA", status: 402 } } } } });
  assert.ok(live);
  assert.equal(/** @type {any} */ (live.event).errorCode, "runtime_spend_limit_reached");
  const decoded = decodeSessionFrame("s", { type: "event", event: {
    type: "turn/end", seq: 1, data: { turn: 1, reason: { kind: "error", error: { code: "HTTP_402", status: 402 } } } } });
  assert.ok(decoded);
  assert.equal(decoded.event.type, "turn/end");
  assert.equal(/** @type {any} */ (decoded.event).errorCode, "runtime_spend_limit_reached");
});

/* ------------------------------------------- decoding one session's own stream */

test("every live session/follow frame decodes, and an unrecognized event is visible rather than dropped", async () => {
  const adapter = new DshRuntimeAdapter(scriptedTransport({ "session/follow": golden.session }));
  const decoded = [];
  for await (const item of adapter.watchSession({ sessionId: RECORDED_SESSION, signal: AbortSignal.timeout(2000) })) decoded.push(item);
  assert.ok(decoded.length > 0, "the recording must not be empty, or this test proves nothing");

  // Not a census of one run — how many deltas a model emits is not a property
  // of the decoder. What is: which decoded shapes this build produces at all,
  // and that nothing the kernel sent vanished on the way.
  const produced = new Set(decoded.map((item) => item.event.type));
  // No `assistant/delta` here, and that is the build changing rather than the
  // decoder: DSH 0.1.5 retired `assistant/chunk`, and a successful attempt now
  // settles as one `assistant/message` carrying the whole stream in
  // `data.stream`. The delta path still has coverage — the synthesized section
  // below, and the `assistant/attempt` case that a failed attempt produces —
  // but a live recording of a run that succeeds no longer contains one.
  // `assistant/delta` is back at 0.1.7: the recording follows with
  // `assistantStream: true` and the kernel now streams the live deltas as
  // `assistant-stream` frames beside the durable events.
  assert.deepEqual([...produced].sort(), [
    "assistant/delta",
    "message/assistant",
    "message/user",
    "session/title",
    "step/end",
    "step/start",
    // The parent's own `subagent/catalog` fact. It was on this recording all
    // along and decoded as `unknown`, which is how no delegated child ever
    // reached the event pump (2026-09-18).
    "subagent/started",
    "tool/call",
    "tool/result",
    "turn/end",
    "turn/start",
    // Frames this build has no variant for — the kernel's own bookkeeping,
    // checked just below. Surfaced under a named `unknown` rather than dropped,
    // which is what makes a kernel that adds a frame countable instead of
    // disappearing.
    "unknown",
  ], "a shape this build stops producing, or starts producing, must be read here");

  // Every record of the live recording that has no variant is one the manifest
  // classifies as the kernel's bookkeeping, so none of it is unclassified: not a
  // blank card, not a count for an operator to chase. A re-recording at a new
  // pin that writes a record nobody has classified fails here, by name.
  const unclassified = decoded.map((item) => item.event)
    .filter((event) => event.type === "unknown" && !KERNEL_PLUMBING_EVENT_TYPES.has(event.rawType))
    .map((event) => event.rawType);
  assert.deepEqual([...new Set(unclassified)], [], "a record type this recording carries is neither decoded nor classified");
  // And the classification is not vacuous: the bookkeeping the brief names is
  // on this wire and is recognised as such, each by the type it was written under.
  const plumbingSeen = new Set(decoded.map((item) => item.event).filter((event) => event.type === "unknown").map((event) => event.rawType));
  for (const rawType of ["request/header", "request/context", "session/title-llm-request", "agent/inbox/spliced", "system/message"]) {
    assert.ok(plumbingSeen.has(rawType), `${rawType} should be on the recording, as bookkeeping`);
  }
  // The titles the kernel wrote, as the wire carries them: its stand-in first,
  // the model's name for the conversation second.
  const titles = decoded.filter((item) => item.event.type === "session/title").map((item) => item.event);
  assert.deepEqual(titles.map((event) => event.source), ["fallback", "provider"]);
  const recordedTitles = golden.session.filter((frame) => frame?.event?.type === "session/title").map((frame) => frame.event);
  assert.deepEqual(titles.map((event) => event.title), recordedTitles.map((event) => event.data.title));
  assert.deepEqual(titles.map((event) => event.seq), recordedTitles.map((event) => event.seq));

  // And the accounting, which is the half a set check cannot give: nothing the
  // kernel sent may decode to nothing except for reasons named here. A decoder
  // that started returning null for a whole class would still satisfy the set
  // above while losing most of the run.
  // `assistant-stream` frames are not events: they are read by the stateful
  // stream reader in `watchSession` (attempt, revision, index), not by the
  // per-frame decoder, and what they carry is accounted for below instead.
  const dropped = golden.session
    .filter((frame) => frame?.type !== "snapshot" && frame?.type !== "assistant-stream" && !decodeSessionFrame(RECORDED_SESSION, frame))
    .map((frame) => String(frame?.event?.type ?? "?"));
  // Every live text delta the kernel streamed arrives as an `assistant/delta`,
  // in order: the stream reader drops only structure (start, block edges,
  // tool-call argument deltas, usage, finish, end), never text.
  const streamedText = golden.session
    .filter((frame) => frame?.type === "assistant-stream" && frame.frame?.chunk?.type === "text-delta")
    .map((frame) => frame.frame.chunk.text).join("");
  assert.ok(streamedText.length > 0, "the recording must carry streamed text, or this proves nothing");
  assert.equal(decoded.filter((item) => item.event.type === "assistant/delta" && item.event.kind === "text").map((item) => item.event.text).join(""), streamedText);
  // Empty at 0.1.5, where it used to be the five structural `assistant/chunk`
  // markers. Those frames do not exist any more, so the list they populated is
  // empty — and an exact empty is a stronger assertion than the list was: any
  // frame class that starts decoding to null fails here by name, which is the
  // thing the old list was protecting.
  assert.deepEqual([...new Set(dropped)].sort(), [],
    "a frame class that stops decoding must be added here deliberately, not discovered in production");
  // The vacuity guard the drop count used to provide. A recording that shrank
  // to nothing, or a decoder that started returning null for everything, must
  // not read as "all frames accounted for".
  assert.ok(decoded.length >= 10, `only ${decoded.length} frames decoded; the recording, not the decoder, is what this test needs`);
  const unknowns = decoded.filter((item) => item.event.type === "unknown");
  assert.ok(unknowns.length > 0, "an unrecognized frame must still arrive, or this test proves nothing");

  // The child the recorded run delegated, as the parent's log names it: the
  // id, the mode its durable address needs, and the parent it hangs from.
  const started = decoded.find((item) => item.event.type === "subagent/started").event;
  const catalogFrame = golden.session.find((frame) => frame?.event?.type === "subagent/catalog").event;
  assert.equal(started.childSessionId, catalogFrame.data.childId);
  // `continuable` from 0.2.1: every local child is a managed activation (the 0.2.0 recording's child was `one-shot`).
  assert.equal(started.mode, "continuable");
  assert.equal(started.parentSessionId, RECORDED_SESSION);
  assert.equal(started.label, catalogFrame.data.label);

  const call = decoded.find((item) => item.event.type === "tool/call").event;
  assert.equal(call.tool, "write");
  assert.equal(call.narration, `写入 ${JSON.parse(RECORDED_WRITE.arguments).file_path}`);
  const result = decoded.find((item) => item.event.type === "tool/result").event;
  assert.equal(result.callId, call.callId, "the result must pair with the call it answers");
  assert.equal(result.status, "completed");
  assert.match(result.output, /Created file/);
  // Recorded as observed, not as wished for: a live `tool/result` carries no
  // tool name of its own, so the narration falls back. Asserting the fallback
  // is how a kernel that starts sending one becomes visible.
  assert.equal(result.tool, "");

  // A failed attempt settles its presentation stream as an interrupted
  // message. Both channels survive independently, including attempts that
  // never reached the answer channel. The successful recording cannot provoke
  // these on demand, so use the upstream settle-path shape here.
  const attempt = (members) => decodeSessionFrame(RECORDED_SESSION,
    { type: "event", event: { type: "assistant/attempt", seq: 1, data: { turn: 1, step: 1, stream: members.map((chunk) => ({ chunk })) } } });
  const attempts = [
    attempt([{ type: "reasoning-delta", text: "thinking " }, { type: "reasoning-delta", text: "aloud" }]).event,
    attempt([{ type: "text-delta", text: "the " }, { type: "text-delta", text: "answer" }]).event,
  ];
  assert.deepEqual(attempts.map(({ type, text, reasoning, interrupted }) => ({ type, text, reasoning, interrupted })), [
    { type: "message/assistant", text: "", reasoning: "thinking aloud", interrupted: true },
    { type: "message/assistant", text: "the answer", reasoning: "", interrupted: true },
  ], "partial attempts settle without merging their channels or appending another delta");
  assert.equal(attempt([{ type: "text-delta", text: "" }]), null, "an attempt that carried no text decodes to nothing");
  // The live half of the same claim: the recorded run's answer arrives whole on
  // the settled message, which is where 0.1.5 puts it.
  const settledText = golden.session.filter((frame) => frame?.event?.type === "assistant/message").at(-1)
    .event.data.message.content.filter((block) => block.type === "text").map((block) => block.text).join("");
  assert.ok(settledText, "the recording must end on an answer");
  assert.equal(decoded.filter((item) => item.event.type === "message/assistant").at(-1).event.text, settledText);
  assert.equal(decoded.at(-1).event.type, "turn/end");
  assert.equal(decoded.at(-1).event.endKind, "completed");

  // The snapshot is not an event: `watchSession` unwraps its records itself.
  assert.equal(golden.session[0].type, "snapshot");
  assert.equal(decodeSessionFrame(RECORDED_SESSION, golden.session[0]), null);
  // Nor is a `chunks` record, which the following message already summarises.
  assert.equal(decodeSessionFrame(RECORDED_SESSION, { type: "chunks", event: { type: "chunkrow/tool-call-chunks", seq: 1, data: {} } }), null);
  assert.equal(decodeSessionFrame(RECORDED_SESSION, null), null);
  assert.equal(decodeSessionFrame(RECORDED_SESSION, { type: "event" }), null);
});

test("a session title with no title in it is a counted unknown, not a title change", () => {
  const frame = (data) => ({ type: "event", event: { type: "session/title", seq: 7, data } });
  assert.deepEqual(decodeSessionFrame("s-1", frame({ title: "  ", source: { kind: "provider" } })).event, { type: "unknown", seq: 7, rawType: "session/title" });
  assert.deepEqual(decodeSessionFrame("s-1", frame({ source: { kind: "provider" } })).event, { type: "unknown", seq: 7, rawType: "session/title" });
  // A title is one line of the kernel's choosing; the stream carries a bounded one.
  const long = decodeSessionFrame("s-1", frame({ title: "题".repeat(500), source: { kind: "fallback" } })).event;
  assert.equal(long.type, "session/title");
  assert.equal(long.title.length, 200);
  assert.equal(decodeSessionFrame("s-1", frame({ title: "A title" })).event.source, "", "a source the kernel did not name stays unnamed");
});

test("the plumbing the manifest names is a subset of the vocabulary it records, with nothing twice", () => {
  assert.ok(KERNEL_PLUMBING_EVENT_TYPES.size >= 12);
  const known = new Set(SEAMS.sessionEventTypes);
  assert.equal(known.size, SEAMS.sessionEventTypes.length, "a session event type is listed once");
  assert.equal(KERNEL_PLUMBING_EVENT_TYPES.size, SEAMS.sessionEventPlumbing.length, "a plumbing type is listed once");
  for (const rawType of KERNEL_PLUMBING_EVENT_TYPES) assert.ok(known.has(rawType), `${rawType} is plumbing but not a recorded session event type`);
  // What a reader is given is never also plumbing: a decoded type is not on the list.
  for (const rawType of ["turn/start", "turn/end", "step/start", "step/end", "user/message", "assistant/message", "tool/call", "tool/result",
    "subagent/catalog", "subagent/descriptor", "compaction/end", "session/title"]) {
    assert.ok(!KERNEL_PLUMBING_EVENT_TYPES.has(rawType), `${rawType} has a variant and must not be listed as plumbing`);
  }
});

test("the event kinds a single short run cannot produce still decode", () => {
  const decoded = golden.synthesized.session.map((frame) => decodeSessionFrame("s-1", frame)).filter(Boolean);
  assert.deepEqual(decoded.map((item) => item.event.type), ["assistant/delta", "compaction", "workflow/stage", "unknown", "turn/end"]);
  assert.equal(decoded[0].event.kind, "reasoning");
  assert.equal(decoded[1].event.replaced, 12);
  assert.equal(decoded[2].event.state, "started");
  assert.equal(decoded[3].event.rawType, "hook/invoked", "an unknown event keeps its name so it can be counted");
  assert.equal(decoded[4].event.endKind, "max-tokens");
  assert.equal(decoded[4].event.subCode, "model_max_tokens");
});

test("a session's events are attributed to the session whose stream they arrived on", async () => {
  // The 0.1.2 change with the sharpest edge. There is no all-sessions stream
  // any more and **the session id is not in the frame**: it is whichever
  // session the stream was opened for. So mis-attribution became possible for
  // the first time, and a decoder that quietly used an empty string — or, worse,
  // trusted a stray id inside the frame — would file a subagent's whole
  // transcript under the wrong run with nothing anywhere saying so.
  const frame = golden.session.find((item) => item.type === "event" && item.event.type === "turn/start");
  assert.ok(frame, "the recording must contain the frame this test decodes");

  const mine = decodeSessionFrame("s-parent", frame);
  const theirs = decodeSessionFrame("s-child", frame);
  assert.equal(mine.sessionId, "s-parent");
  assert.equal(theirs.sessionId, "s-child");
  assert.deepEqual(mine.event, theirs.event, "the same bytes decode to the same event; only the attribution differs");

  // A frame carrying its own `sessionId` must not be believed over the stream
  // it arrived on. The wire does not send one, so anything that looks like one
  // is either a subagent's inner id or a kernel change — and neither may
  // silently re-route a run's events.
  const impostor = { ...frame, sessionId: "s-somebody-else", event: { ...frame.event, sessionId: "s-somebody-else" } };
  assert.equal(decodeSessionFrame("s-parent", impostor).sessionId, "s-parent");

  // And end to end through `watchSession`, with two sessions live at once on
  // one transport, each answered from its own script.
  const transport = scriptedTransport({
    "session/follow": (args) => {
      const sessionId = args?.request?.address?.sessionId;
      return [{ type: "event", event: { type: "turn/start", seq: 1, data: { turn: sessionId === "s-parent" ? 1 : 2 } } }];
    },
  });
  const adapter = new DshRuntimeAdapter(transport);
  /** @param {string} sessionId */
  const follow = async (sessionId) => {
    const seen = [];
    for await (const item of adapter.watchSession({ sessionId, signal: AbortSignal.timeout(2_000) })) seen.push(item);
    return seen;
  };
  const [parent, child] = await Promise.all([follow("s-parent"), follow("s-child")]);
  assert.deepEqual(parent.map((item) => item.sessionId), ["s-parent"]);
  assert.deepEqual(child.map((item) => item.sessionId), ["s-child"]);
  assert.equal(parent[0].event.turn, 1);
  assert.equal(child[0].event.turn, 2, "each stream carried its own session's frame, and neither took the other's");

  // The stream this adapter opens, and the address it opens it with.
  assert.deepEqual(transport.opened.map((entry) => entry.endpoint), ["session/follow", "session/follow"]);
  assert.equal(SEAMS.wire.streamEndpoints.session, "session/follow");
  assert.deepEqual(transport.opened[0].args, { request: { address: { kind: "session", sessionId: "s-parent" }, assistantStream: true } });
});

test("the recorded rc.1 presentation feed still produces transient deltas after the pin upgrade", async () => {
  assert.equal(streamingGolden.dsh, "0.1.5-rc.1");
  const chunks = streamingGolden.session.filter((frame) => frame.type === "assistant-stream"
    && frame.frame?.type === "chunk" && ["text-delta", "reasoning-delta"].includes(frame.frame.chunk?.type));
  assert.ok(chunks.length > 0, "the original recording must exercise the presentation feed");
  const transport = scriptedTransport({ "session/follow": streamingGolden.session });
  const seen = [];
  for await (const item of new DshRuntimeAdapter(transport).watchSession({ sessionId: "recorded-rc1", signal: AbortSignal.timeout(2000) })) {
    if (item.event.stream) seen.push(item);
  }
  assert.deepEqual(seen.map((item) => item.event.text), chunks.map((frame) => frame.frame.chunk.text ?? frame.frame.chunk.delta));
  assert.ok(seen.every((item) => item.replay === false && item.sessionId === "recorded-rc1"));
});

test("v3 assistant streams retain their durable anchor and ignore replayed chunk indexes", async () => {
  const transport = scriptedTransport({ "session/follow": [
    { type: "snapshot", records: [], assistantStream: { revision: 3, activeAttempt: { attemptId: "a1", startedAfterSeq: 12, nextIndex: 1, stream: [] } } },
    { type: "assistant-stream", frame: { type: "chunk", revision: 4, attemptId: "a1", index: 0, chunk: { type: "text-delta", text: "duplicate" } } },
    { type: "assistant-stream", frame: { type: "chunk", revision: 5, attemptId: "a1", index: 1, chunk: { type: "text-delta", text: "new text" } } },
    { type: "assistant-stream", frame: { type: "chunk", revision: 5, attemptId: "a1", index: 1, chunk: { type: "text-delta", text: "duplicate" } } },
    { type: "assistant-stream", frame: { type: "chunk", revision: 6, attemptId: "a1", index: 2, chunk: { type: "reasoning-delta", text: "new reasoning" } } },
    { type: "assistant-stream", frame: { type: "end", revision: 7, attemptId: "a1", index: 3, outcome: { kind: "committed", eventType: "assistant/message", seq: 13 } } },
  ] });
  const seen = [];
  for await (const item of new DshRuntimeAdapter(transport).watchSession({ sessionId: "s1", signal: AbortSignal.timeout(2000) })) seen.push(item);
  assert.deepEqual(seen.map(({ event, replay }) => [event.text, event.seq, event.stream, replay]), [
    ["new text", 12, { attemptId: "a1", index: 1 }, false],
    ["new reasoning", 12, { attemptId: "a1", index: 2 }, false],
  ]);
});

test("v3 assistant stream gaps request a fresh baseline instead of inventing missing text", async () => {
  const transport = scriptedTransport({ "session/follow": [
    { type: "assistant-stream", frame: { type: "start", revision: 1, attemptId: "a1", startedAfterSeq: 12, turn: 1, step: 1 } },
    { type: "assistant-stream", frame: { type: "chunk", revision: 2, attemptId: "a1", index: 2, chunk: { type: "text-delta", text: "suffix" } } },
  ] });
  await assert.rejects(async () => {
    for await (const _item of new DshRuntimeAdapter(transport).watchSession({ sessionId: "s1", signal: AbortSignal.timeout(2000) })) { /* drain */ }
  }, { code: "runtime_assistant_stream_gap" });
});

const failedAttemptChunks = [
  { type: "reasoning-delta", text: "private reasoning " },
  { type: "text-delta", text: "partial " },
  { type: "reasoning-delta", delta: "continued" },
  { type: "text-delta", delta: "answer" },
];
const failedAttemptRecord = {
  type: "event",
  event: { type: "assistant/attempt", seq: 13, data: {
    turn: 1, step: 1,
    stream: failedAttemptChunks.map((chunk, index) => ({ index, chunk })),
  } },
};
const failedAttemptMessage = {
  type: "message/assistant", seq: 13, text: "partial answer",
  reasoning: "private reasoning continued", usage: null, interrupted: true,
};

test("a mixed failed attempt keeps reasoning out of answer text and ignores nonprose chunks", () => {
  const record = structuredClone(failedAttemptRecord);
  record.event.data.stream.push({ index: 4, chunk: { type: "tool-input-delta", text: "tool arguments are not an answer" } });
  assert.deepEqual(decodeSessionFrame("s1", record), { sessionId: "s1", event: failedAttemptMessage });
});

for (const settlementOrder of ["record-before-end", "record-after-end"]) {
  test(`a live failed attempt settles without replaying its deltas (${settlementOrder})`, async () => {
    const end = { type: "assistant-stream", frame: { type: "end", revision: 6, attemptId: "a1",
      outcome: { kind: "committed", eventType: "assistant/attempt", seq: 13 } } };
    const transport = scriptedTransport({ "session/follow": [
      { type: "snapshot", records: [], assistantStream: { revision: 0, activeAttempt: null } },
      { type: "assistant-stream", frame: { type: "start", revision: 1, attemptId: "a1", startedAfterSeq: 12 } },
      ...failedAttemptChunks.map((chunk, index) => ({ type: "assistant-stream",
        frame: { type: "chunk", revision: index + 2, attemptId: "a1", index, chunk } })),
      ...(settlementOrder === "record-before-end" ? [failedAttemptRecord, end] : [end, failedAttemptRecord]),
    ] });
    const seen = [];
    for await (const item of new DshRuntimeAdapter(transport).watchSession({ sessionId: "s1" })) seen.push(item);
    const deltas = seen.filter(({ event }) => event.type === "assistant/delta");
    assert.equal(deltas.length, failedAttemptChunks.length, "the durable record must not emit a second copy of the deltas");
    assert.equal(deltas.filter(({ event }) => event.kind === "text").map(({ event }) => event.text).join(""), "partial answer");
    assert.deepEqual(seen.at(-1), { sessionId: "s1", event: failedAttemptMessage, replay: false });
  });
}

for (const replay of [false, true]) {
  test(`a persisted mixed attempt remains readable without a native feed (replay=${replay})`, async () => {
    const transport = scriptedTransport({ "session/follow": replay
      ? [{ type: "snapshot", records: [failedAttemptRecord], assistantStream: { revision: 6, activeAttempt: null } }]
      : [failedAttemptRecord] });
    const seen = [];
    for await (const item of new DshRuntimeAdapter(transport).watchSession({ sessionId: "s1" })) seen.push(item);
    assert.deepEqual(seen, [{ sessionId: "s1", event: failedAttemptMessage, replay }]);
  });
}

test("reconnecting during an attempt preserves the complete partial text when it settles", async () => {
  const transport = scriptedTransport({ "session/follow": [
    { type: "snapshot", records: [], assistantStream: { revision: 3,
      activeAttempt: { attemptId: "a1", startedAfterSeq: 12, nextIndex: 2,
        stream: failedAttemptChunks.slice(0, 2).map((chunk, index) => ({ index, chunk })) } } },
    { type: "assistant-stream", frame: { type: "chunk", revision: 4, attemptId: "a1", index: 1,
      chunk: failedAttemptChunks[1] } },
    ...failedAttemptChunks.slice(2).map((chunk, index) => ({ type: "assistant-stream",
      frame: { type: "chunk", revision: index + 5, attemptId: "a1", index: index + 2, chunk } })),
    failedAttemptRecord,
  ] });
  const seen = [];
  for await (const item of new DshRuntimeAdapter(transport).watchSession({ sessionId: "s1" })) seen.push(item);
  assert.deepEqual(seen.filter(({ event }) => event.type === "assistant/delta").map(({ event }) => event.text), ["continued", "answer"]);
  assert.deepEqual(seen.at(-1).event, failedAttemptMessage, "the durable message includes the prefix from before reconnect");
});

test("the opening snapshot is replayed as events, so a tab that connects mid-run sees what it missed", async () => {
  const transport = scriptedTransport({ "session/follow": golden.session });
  const adapter = new DshRuntimeAdapter(transport);
  const seen = [];
  for await (const item of adapter.watchSession({ sessionId: RECORDED_SESSION, signal: AbortSignal.timeout(2_000) })) seen.push(item);

  const snapshot = golden.session[0];
  assert.equal(snapshot.type, "snapshot");
  assert.ok(snapshot.records.length > 0);
  // Every record inside the snapshot is decoded through the same path as the
  // frames after it, in the same vocabulary, attributed to the same session.
  assert.ok(seen.every((item) => item.sessionId === RECORDED_SESSION));
  const direct = golden.session.map((frame) => decodeSessionFrame(RECORDED_SESSION, frame)).filter(Boolean);
  const fromSnapshot = snapshot.records.map((record) => decodeSessionFrame(RECORDED_SESSION, record)).filter(Boolean);
  assert.deepEqual(seen.filter(({ event }) => event.type !== "assistant/delta" || !event.stream), [
    ...fromSnapshot.map((item) => ({ ...item, replay: true })),
    ...direct.map((item) => ({ ...item, replay: false })),
  ]);
  assert.ok(seen.slice(0, fromSnapshot.length).every((item) => item.replay === true));
  assert.ok(seen.slice(fromSnapshot.length).every((item) => item.replay === false));
  assert.ok(fromSnapshot.length > 0, "the snapshot's own records must reach the caller, not just the frames after it");
});

/* --------------------------------------------------------------- host facts */

test("running state comes from the $events stream, and 'we were not told' is not 'idle'", async () => {
  // Live emit signatures, transcribed from the recording and matched by the
  // kernel's own published list: `api-session/added(summary)` puts an object in
  // args[0], while `api-session/status(sessionId, running)` and
  // `api-session/removed(sessionId)` are **positional** — args[0] is a bare
  // string. A reader that only knows the object form drops every status change
  // and a running session reads as idle forever, which is the failure that
  // looks exactly like nothing having happened.
  const status = golden.events.filter((frame) => frame.event === "api-session/status");
  assert.ok(status.length >= 2, "the recording must contain the status emits this test replays");
  assert.equal(typeof status[0].args[0], "string", "args[0] is the session id itself, not a summary");
  assert.equal(status[0].args[1], true);

  const transport = scriptedTransport({ $events: golden.events });
  const adapter = new DshRuntimeAdapter(transport);
  assert.equal(adapter.runningStatus(RECORDED_SESSION), "unknown", "an unasked session must not read as idle");

  const seen = [];
  await adapter.watchHost({ signal: AbortSignal.timeout(2_000), onEvent: (frame) => seen.push(frame) });
  assert.equal(transport.opened[0].endpoint, "$events");
  assert.equal(SEAMS.wire.streamEndpoints.events, "$events");

  // The opening `ready` frame carries the host facts `host.describe` used to
  // answer, exactly once per connection generation.
  assert.equal(seen[0].type, "ready");
  assert.deepEqual(adapter.hostInfo, golden.events[0].host);

  assert.equal(adapter.runningStatus(RECORDED_SESSION), "idle", "the run finished, and the last status emit said so");
  assert.equal(adapter.runningStatus("never-mentioned"), "unknown");

  // Replayed up to the first status emit only, the same session must read busy.
  const untilBusy = golden.events.slice(0, golden.events.findIndex((frame) => frame.event === "api-session/status") + 1);
  const busyAdapter = new DshRuntimeAdapter(scriptedTransport({ $events: untilBusy }));
  await busyAdapter.watchHost({ signal: AbortSignal.timeout(2_000) });
  assert.equal(busyAdapter.runningStatus(RECORDED_SESSION), "busy", "a running session must read busy, not idle and not unknown");

  // A removal forgets the session rather than pinning it to a stale answer.
  // Until 0.1.5 the recorded run's delegated child was added, ran and was
  // removed inside the recording; 0.1.7 kept a finished one-shot child resident
  // (`agentAvailable: true`, recorded 2026-09-28), so for that pin the removal
  // was the synthesized section's frame pointed at the live child. 0.2.0-rc.2
  // removes it again: the recording carries `api-session/removed(childId)`
  // itself, positional as the kernel declares it, right after the child's last
  // `api-session/added` (`agentAvailable: false`). The live frame is what is
  // replayed. 0.2.1-rc.2 does the same for a settled managed activation (the
  // child is released after its settlement; recorded 2026-10-17).
  const liveChild = golden.events.find((frame) => frame.event === "api-session/added" && frame.args[0]?.origin === "subagent");
  assert.ok(liveChild, "the recording must contain the delegated child this asserts about");
  const removedSession = String(liveChild.args[0].sessionId);
  const liveRemoval = golden.events.find((frame) => frame.event === "api-session/removed" && String(frame.args[0]) === removedSession);
  assert.ok(liveRemoval, "a settled child is removed live (0.2.0-rc.2 one-shot, 0.2.1-rc.2 managed activation), and the recording must carry that frame");
  const synthesizedRemoval = golden.synthesized.events.find((frame) => frame.event === "api-session/removed");
  assert.ok(synthesizedRemoval, "the synthesized section keeps its removal frame for pins that keep a finished child resident");
  const removedIndex = golden.events.indexOf(liveRemoval);
  const throughRemoval = golden.events.slice(0, removedIndex + 1);
  const removedAdapter = new DshRuntimeAdapter(scriptedTransport({ $events: throughRemoval }));
  await removedAdapter.watchHost({ signal: AbortSignal.timeout(2_000) });
  // The control, and it has to be a replay: an adapter that was never told
  // anything answers "unknown" by construction, so comparing against one would
  // assert nothing. Replayed to just before the removal, the same session is
  // known.
  const beforeRemoval = new DshRuntimeAdapter(scriptedTransport({ $events: throughRemoval.slice(0, removedIndex) }));
  await beforeRemoval.watchHost({ signal: AbortSignal.timeout(2_000) });
  assert.notEqual(beforeRemoval.runningStatus(removedSession), "unknown", "up to the removal the session is known");
  assert.equal(removedAdapter.runningStatus(removedSession), "unknown", "a removed session is forgotten, not frozen at its last status");
});

test("a waterfall the control plane cannot answer is surfaced, not swallowed", async () => {
  // The kernel asks this control plane a question and waits for a reply on
  // `POST /api/$events/result`. Nothing answers one yet; dropping it silently
  // would leave the kernel waiting for a reply that never comes.
  const transport = scriptedTransport({ $events: golden.synthesized.events });
  const adapter = new DshRuntimeAdapter(transport);
  const seen = [];
  await adapter.watchHost({ signal: AbortSignal.timeout(2_000), onEvent: (frame) => seen.push(frame) });
  assert.ok(seen.some((frame) => frame.type === "waterfall"), "the caller has to be told, because only the caller can answer");
  assert.ok(seen.some((frame) => frame.type === "cancel"));
});

/* ------------------------------------------------------------------ paging */

test("the transcript is read through to its head sequence, page by page, back to the first", async () => {
  // 0.1.2 requires the caller to name the sequence it is reading through, and a
  // value past the end returns nothing rather than the tail — so asking for
  // "everything" with a large constant reads as an empty run, which is exactly
  // what the delivery gate would then grade. The head is published per session
  // by `session/list` as `projections.asOfSeq`.
  const head = RECORDED_HEAD;
  // Split in the middle of whatever was recorded, newest page first — the order
  // the kernel pages in. A fixed index only ever split the one recording it was
  // written against.
  const split = Math.floor(golden.history.length / 2);
  const pages = [
    { ok: true, value: { records: golden.history.slice(split), hasMore: true } },
    { ok: true, value: { records: golden.history.slice(0, split), hasMore: false } },
  ];
  let index = 0;
  const transport = scriptedTransport({
    "session/list": { ok: true, value: { items: [{ sessionId: RECORDED_SESSION, running: false, projections: { asOfSeq: head } }] } },
    "session/page": () => pages[index++],
  });
  const adapter = new DshRuntimeAdapter(transport);
  const transcript = await adapter.transcript({ sessionId: RECORDED_SESSION, maxMessages: 20 });

  assert.deepEqual(transport.calls.map((call) => call.method), ["session/list", "session/page", "session/page"]);
  const first = transport.calls[1].payload.request;
  assert.deepEqual(first.address, { kind: "session", sessionId: RECORDED_SESSION }, "a page is addressed, not named");
  assert.equal(first.throughSeq, head, "the head comes from the kernel, never from a constant");
  assert.equal(first.maxMessages, 20);
  assert.equal(first.beforeSeq, undefined);
  const second = transport.calls[2].payload.request;
  assert.equal(second.beforeSeq, Number(golden.history[split].event.seq), "the second page must be anchored to the first event of the first");
  assert.equal(second.throughSeq, head, "and still read through the same head");

  // The whole run survives the walk: a truncated transcript would mark the
  // earliest work as never done. Compared against the same records read in one
  // go, which is the property — "the walk loses nothing" — rather than a census
  // of one recording.
  assert.deepEqual(transcript, { ...normalizeTranscript(RECORDED_SESSION, golden.history), exhausted: true });
  assert.equal(transcript.lastSeq, head);
  // Whether the walk reached the start of the session, said by the reader that
  // did the walking. It is the only truthful truncation signal: the receipt
  // used to derive one by comparing the highest event sequence against the
  // highest message sequence, which differ on every session that ends on a
  // turn-end, and so marked every finished run partial.
  assert.equal(transcript.exhausted, true);
});

test("a walk stopped by the page bound says it did not reach the start", async () => {
  // `hasMore` still true when the loop runs out of pages. The negative control
  // for the assertion above: without it, a reader that always claimed to be
  // exhausted would pass every case in this file.
  const head = 9_999;
  const page = { records: [{ event: { seq: 4_000, kind: "message" }, message: { id: "m", role: "assistant", parts: [] } }], hasMore: true };
  const transport = scriptedTransport({
    "session/list": { ok: true, value: { items: [{ sessionId: RECORDED_SESSION, projections: { asOfSeq: head } }] } },
    "session/page": { ok: true, value: page },
  });
  const adapter = new DshRuntimeAdapter(transport);
  const transcript = await adapter.transcript({ sessionId: RECORDED_SESSION, maxPages: 2 });
  assert.equal(transcript.exhausted, false);
});

test("a session the kernel never heard of is said so, not returned as an empty run", async () => {
  const transport = scriptedTransport({ "session/list": { ok: true, value: { items: [] } } });
  const adapter = new DshRuntimeAdapter(transport);
  await assert.rejects(
    adapter.transcript({ sessionId: "s-missing" }),
    (error) => error.code === "runtime_session_not_found" && error.status === 502,
  );
  assert.equal(transport.calls.some((call) => call.method === "session/page"), false, "there is no head to read through");
});

test("a page bigger than the engine's argument limit still reads", async () => {
  // Each page carries every assistant/chunk delta between its messages, and one
  // real run put 130k of them under a single page. `entries.unshift(
  // ...pageEntries)` passes every element as a call argument, so that page threw
  // `Maximum call stack size exceeded` — in the control plane's copy of this
  // loop, on every monitor poll, leaving a finished run reading `running` for an
  // hour with one identical log line each time.
  const huge = Array.from({ length: 200_000 }, (_, index) => ({
    type: "event",
    event: { seq: index + 1, type: "assistant/chunk" },
  }));
  const pages = [
    { ok: true, value: { records: huge, hasMore: true } },
    { ok: true, value: { records: golden.history, hasMore: false } },
  ];
  let index = 0;
  const transport = scriptedTransport({
    "session/list": { ok: true, value: { items: [{ sessionId: "s-1", projections: { asOfSeq: 200_000 } }] } },
    "session/page": () => pages[index++],
  });
  const adapter = new DshRuntimeAdapter(transport);
  const transcript = await adapter.transcript({ sessionId: "s-1", maxMessages: 25 });
  assert.equal(transport.calls.filter((call) => call.method === "session/page").length, 2, "the walk must reach the second page");
  assert.ok(transcript.messages.length > 0, "the real messages must survive the oversized page");
});

test("a kernel failure becomes a named control-plane error, not a thrown wire object", async () => {
  const notFound = golden.errors.find((error) => error.code === "session/not-found");
  const transport = scriptedTransport({ "session/prompt": { ok: false, error: notFound } });
  const adapter = new DshRuntimeAdapter(transport);
  await assert.rejects(
    adapter.prompt({ sessionId: "s-9", text: "x" }),
    (error) => error.code === "runtime_session_not_found" && error.status === 502,
  );
});

/* ------------------------------------------------------------- the fixture */

test("the golden fixtures are pinned to the kernel version the manifest names", () => {
  assert.equal(golden.dsh, SEAMS.dsh, "re-record the golden frames when the pin moves, and read the diff");
  assert.equal(golden.muxPath, SEAMS.wire.mux);
  assert.equal(golden.muxTransport, SEAMS.wire.downlinkTransport);
});

test("every section of the fixture says where it came from, and the live ones are not empty", () => {
  // A fixture that claims a provenance it does not have is worse than no
  // fixture: it certifies the wrong shape and defeats the audit it exists to
  // be. So each section is named here, and a section that quietly emptied out
  // fails rather than passing as "nothing to check".
  const live = ["unary", "history", "session", "events", "workspace", "mux", "errors"];
  for (const section of live) {
    assert.ok(golden.$recorded[section], `${section} must say where it came from`);
    assert.ok(Array.isArray(golden[section]) && golden[section].length > 0, `${section} must not be empty`);
  }
  // Derived from the pin, not written out. A literal here meant every repin
  // edited this assertion, and an assertion edited on every repin is one that
  // stops being read.
  assert.ok(
    golden.$recorded.procedure.includes(SEAMS.dsh),
    `the procedure must name the kernel it was taken from (${SEAMS.dsh})`,
  );
  assert.match(golden.$recorded.synthesized, /NOT recorded/);
  // The synthesized section is the one place a hand-written frame may live, and
  // it must keep saying so in its own body, not only in the index above.
  assert.match(golden.synthesized.$recorded, /NOT recorded/);
  for (const section of ["history", "session", "events", "mux"]) {
    assert.ok(golden.synthesized[section].length > 0, `synthesized.${section} must not be empty`);
  }
  // Every error entry carries its own line, because they do not share a source.
  for (const error of golden.errors) assert.ok(error.$recorded, `error ${error.code} must say where it came from`);
  assert.equal(golden.errors.filter((error) => error.$recorded.startsWith("verbatim")).length, 3);

  // The live sections are the frames of one run, in one session.
  assert.equal(golden.unary.every((entry) => entry.method.includes("/")), true, "0.1.2 has no dotted method left");
  assert.equal(golden.events[0].type, "ready");
  assert.equal(golden.session[0].type, "snapshot");
  assert.equal(golden.mux.every((frame) => frame.type === "item" && typeof frame.streamId === "string"), true);
  assert.equal(new Set(golden.mux.map((frame) => frame.streamId)).size, 3, "three logical streams shared one socket");
});

test("a kernel refusal carries its method and the kernel's own code as tokens, and a job ledger can name them", async () => {
  const { wireRefusal, wireClause } = await import("../src/dshRuntimeAdapter.mjs");
  const refused = wireRefusal(502, mapWireError({ code: "gateway/arguments-invalid", message: "prompt.parts[0] must be a string" }), "session/prompt", "gateway/arguments-invalid");
  assert.equal(refused.code, "runtime_wire_protocol_mismatch");
  assert.equal(refused.status, 502);
  assert.deepEqual(refused.wire, { method: "session/prompt", kernelCode: "gateway/arguments-invalid" });
  assert.equal(wireClause(refused), " (kernel gateway/arguments-invalid on session/prompt)");
  // Anything that is not a token is dropped, never copied into a ledger.
  const odd = wireRefusal(502, { code: "runtime_wire_protocol_mismatch", message: "x" }, "session/prompt", "secret key sk-123 leaked here");
  assert.equal(odd.wire.kernelCode, null);
  assert.equal(wireClause(odd), " (kernel error on session/prompt)");
  assert.equal(wireClause(new Error("plain")), "");
});

test("a catalogued local child is identified by childId across event versions, never by a sibling name", () => {
  const decode = (data) => decodeSessionFrame("parent", { type: "event", event: { type: "subagent/catalog", seq: 1, data } }).event;
  for (const version of [0, 1, 2, 3]) {
    const data = { version, childId: "durable", childCreatedAt: 1, mode: "continuable", label: "task", ...(version === 3 ? { name: "agent-1" } : {}) };
    assert.equal(decode(data).childSessionId, "durable");
    for (const childId of [undefined, "parent", 42]) assert.equal(decode({ ...data, childId }).type, "unknown");
  }
  for (const version of [2, 3]) {
    assert.equal(decode({ version, name: "agent-1", mode: "external", childId: "remote" }).type, "unknown");
  }
});

test("only an exact local child of the cataloguing parent has a readable address", () => {
  for (const mode of ["continuable", "one-shot", "unknown"]) {
    const row = { id: "child", name: "agent-1", mode, parentSessionId: "parent" };
    const external = { ...row, mode: "external" };
    assert.deepEqual(subagentListItems({ values: { subagentCatalog: [external, row] } }), [row]);
    assert.deepEqual(subagentAddress("parent", row), {
      kind: "subagent", parentSessionId: "parent", childSessionId: "child", mode,
    });
    for (const bad of [external, { ...row, parentSessionId: "other" }, { ...row, mode: undefined },
      ...[undefined, "", 3, "parent"].map(id => ({ ...row, id }))]) {
      assert.equal(subagentAddress("parent", bad), null);
    }
  }
});
