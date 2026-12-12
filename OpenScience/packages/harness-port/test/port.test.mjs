import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

import {
  SEAMS,
  __setHarnessModule,
  agentSeesTool,
  defineTool,
  injectContext,
  isSubagentSession,
  isLaunchFlagEnabled,
  loadHarnessModule,
  onPreStep,
  onPromptAssemble,
  onToolObserved,
  onToolPolicy,
  onTurnEnd,
  parentSessionOf,
  bundleSeamGaps,
  probeSeams,
  readBytesAt,
  readFileAt,
  registerAgentSection,
  registerAgentSkill,
  registerRightSidebarTab,
  registerWebFetchProvider,
  registerWebSearchProvider,
  registeredToolNames,
  renderEnvelope,
  restrictAgentTools,
  steerContext,
  toArgs,
  toSessionRef,
  toSkillName,
  toStepInfo,
  toSubagentOutcome,
  toToolCall,
  toToolOutcome,
  toTurnEnd,
  toUsage,
  withdrawPromptSection,
} from "../index.mjs";

test("launch flags are opt-in booleans read by the port at the time of use", () => {
  const key = "EVIMED_MEMORY_SEARCH_HINT_ENABLED";
  const saved = process.env[key];
  try {
    for (const value of [undefined, "", "0", "true", "false", "1", " 1 "]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
      assert.equal(isLaunchFlagEnabled(key), value === "1", `launch flag ${String(value)}`);
    }
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
});

/**
 * Session format 4's admission rule for a message source, as the kernel ships
 * it (`@deepseek-ai/dsh-session-format-v3-to-v4`, 0.1.7-rc.2): a nonempty
 * string kind that is not the bare word `plugin`. A live 0.1.7-rc.2 kernel
 * accepted `plugin:evimed-run-policy` on 2026-09-28 and refuses `plugin`.
 * @param {any} source
 */
const admittedByFormat4 = (source) => Boolean(source) && typeof source.kind === "string" && source.kind.length > 0 && source.kind !== "plugin";

test("injected context is an identified user message accepted by session format 4", () => {
  /** @type {Array<{id: string, role: string, source: unknown, content: unknown}>} */
  const messages = [];
  const agent = { inject: (/** @type {any} */ message) => messages.push(message) };
  injectContext(agent, "Retain the research constraints.", "evimed-guidance");
  injectContext(agent, "Retain the research constraints.", "evimed-guidance");
  assert.equal(messages[0].role, "user");
  assert.equal(typeof messages[0].id, "string");
  assert.ok(messages[0].id.length > 0);
  assert.notEqual(messages[0].id, messages[1].id);
  assert.deepEqual(messages[0].source, { kind: "plugin:evimed-guidance" });
  assert.ok(admittedByFormat4(messages[0].source));
  assert.deepEqual(messages[0].content, [{ type: "text", text: "Retain the research constraints." }]);
});

test("steered context is the same identified plugin message, handed to the kernel's steer and never to inject", () => {
  // Steer is what wakes an idle driver and what objects to a closing turn;
  // inject does neither. The message must still read as the plugin's, never as
  // the researcher's, because transcript readers tell the two apart by source.
  /** @type {any[]} */
  const steered = [];
  /** @type {any[]} */
  const injected = [];
  const agent = { steer: (/** @type {any} */ message) => steered.push(message), inject: (/** @type {any} */ message) => injected.push(message) };
  steerContext(agent, "Collect the children's results.", "evimed-run-policy");
  assert.equal(injected.length, 0);
  assert.equal(steered.length, 1);
  assert.equal(steered[0].role, "user");
  assert.ok(typeof steered[0].id === "string" && steered[0].id.length > 0);
  assert.deepEqual(steered[0].source, { kind: "plugin:evimed-run-policy" });
  assert.ok(admittedByFormat4(steered[0].source));
  assert.deepEqual(steered[0].content, [{ type: "text", text: "Collect the children's results." }]);
});

test("an agent's tools are narrowed through its own scope, from names the registry actually holds", () => {
  /** @type {any[]} */
  const filters = [];
  const agent = { ctx: { tools: { restrict: (/** @type {any} */ filter) => { filters.push(filter); return () => "disposed"; } } } };
  const dispose = restrictAgentTools(agent, { deny: ["mcp__evimed__meta_analysis"] });
  assert.deepEqual(filters, [{ deny: ["mcp__evimed__meta_analysis"] }], "exactly the filter asked for, and no empty allow list beside it");
  assert.equal(dispose(), "disposed", "the registry's own disposer is handed back");
  const ctx = { get: (/** @type {string} */ key) => (key === "tools" ? { schemas: () => [{ name: "bash" }, { name: "mcp__evimed__meta_analysis" }, { name: "" }] } : undefined) };
  assert.deepEqual(registeredToolNames(ctx), ["bash", "mcp__evimed__meta_analysis"]);
  assert.deepEqual(registeredToolNames({ get: () => ({}) }), [], "a registry without a schema projection narrows nothing rather than guessing");
});

test("context added during pre-step enters that request rather than the next inbox claim", async () => {
  /** @type {any} */
  let handler;
  const queued = [];
  const agent = { id: "agent-1", session: { id: "s1", header: { cwd: "/work" } }, inject: (/** @type {any} */ message) => queued.push(message) };
  const ctx = { on: (/** @type {string} */ _event, /** @type {any} */ callback) => { handler = callback; return () => {}; } };
  onPreStep(ctx, async () => {
    injectContext(agent, "Reply READY on the first step.", "evimed-run-policy");
    return { allow: true };
  }, () => ({ first: true, root: true }));
  const original = { id: "u1", role: "user", content: [{ type: "text", text: "Begin." }], source: { kind: "user" } };
  const decision = await handler({ agent, turn: 1, step: 1 }, async () => ({ kind: "enter", messages: [original] }));
  assert.equal(queued.length, 0);
  assert.equal(decision.messages.length, 2);
  assert.equal(decision.messages[0], original);
  assert.equal(decision.messages[1].content[0].text, "Reply READY on the first step.");
  injectContext(agent, "A later turn.", "evimed-run-policy");
  assert.equal(queued.length, 1, "the request-local collector is removed after admission");
});

test("a restriction lifted while a step is assembled reaches that step's request, in the kernel's name order", async () => {
  // dsh-agent-loop assembles a step's tools, then runs agent/pre-step, then
  // sends what it assembled — so a grant made in pre-step arrived a request
  // late. The assembly waterfall is the last awaited point before the list is
  // final, and the list it returns is the one the request carries.
  /** @type {any} */
  let handler;
  /** @type {string[]} */
  let visible = ["bash", "mcp__evimed__literature_search", "read"];
  const agent = { id: "a1", session: { id: "s1", header: { cwd: "/work" } } };
  const registry = { schemas: (/** @type {any} */ scope) => (scope === agent ? visible : []).map((name) => ({ name, description: `${name}.`, parameters: { type: "object" } })) };
  const ctx = {
    get: (/** @type {string} */ key) => (key === "tools" ? registry : undefined),
    on: (/** @type {string} */ event, /** @type {any} */ callback) => { assert.equal(event, SEAMS.events.promptAssemble); handler = callback; return () => {}; },
  };
  /** @type {any[]} */
  const seen = [];
  let grant = true;
  onPromptAssemble(ctx, async (/** @type {any} */ subject) => {
    seen.push(subject);
    if (!grant) return false;
    visible = [...visible, "mcp__evimed__research_topic_selection", "evimed_claim_upsert"];
    return true;
  });
  const schema = (/** @type {string} */ name) => ({ name, description: `${name}.`, parameters: { type: "object" } });
  const assembly = { sections: [], contexts: [], tools: ["bash", "mcp__evimed__literature_search", "read", "skill_catalog_tool"].map(schema), variables: {} };
  const result = await handler(assembly, { agent, scope: agent }, async () => assembly);
  assert.deepEqual(seen, [agent], "fn is handed the agent the assembly is for");
  assert.deepEqual(result.tools.map((/** @type {any} */ tool) => tool.name), [
    "bash", "evimed_claim_upsert", "mcp__evimed__literature_search", "mcp__evimed__research_topic_selection", "read", "skill_catalog_tool",
  ], "the tools the agent now sees are added where the kernel's sort puts them; a provider's own tool stays");
  assert.deepEqual(result.tools[3], schema("mcp__evimed__research_topic_selection"), "as the registry's model-facing schema");

  grant = false;
  const untouched = { sections: [], contexts: [], tools: ["bash"].map(schema), variables: {} };
  assert.deepEqual((await handler(untouched, { agent, scope: agent }, async () => untouched)).tools.map((/** @type {any} */ tool) => tool.name), ["bash"],
    "nothing changed, nothing added");

  grant = true;
  seen.length = 0;
  const agentless = { sections: [], contexts: [], tools: [], variables: {} };
  await handler(agentless, {}, async () => agentless);
  assert.deepEqual(seen, [], "an assembly for no agent is not ours to shape");

  const codeMode = { sections: [], contexts: [], tools: [schema("run_code")], variables: {} };
  assert.deepEqual((await handler(codeMode, { agent, scope: agent }, async () => codeMode)).tools.map((/** @type {any} */ tool) => tool.name), ["run_code"],
    "a run_code presentation carries no native schemas to add to");
});

/** A minimal cordis-shaped context with the seams the probe walks.
 *
 *  The overrides are named, not `{}`: an untyped default erases every property
 *  the cases set, so `overrides.enforcement` read as "does not exist" and the
 *  whole fixture compiled to nothing checkable. `enforcement: null` is a case
 *  in its own right — it means the sandbox answered without the field, which
 *  the probe must report as unknown rather than as satisfied.
 *  @param {{
 *    services?: Record<string, unknown>,
 *    denied?: boolean,
 *    enforcement?: string | null,
 *    runnerFailed?: unknown,
 *  }} [overrides] */
function fakeContext(overrides = {}) {
  const listeners = new Map();
  /** @type {Map<string, any>} */
  const services = new Map(Object.entries({
    tools: {}, systemPrompt: {}, agents: {}, sessions: { flush: async () => {} }, subagents: {}, agentPresets: {}, shell: {},
    storageDomain: {}, skills: {}, loader: { entries: () => [] }, fs: {}, jobs: {}, workflowEngine: {}, commands: {},
    web: { registerSearchProvider: () => () => {}, registerFetchProvider: () => () => {} },
    ...overrides.services,
  }));
  const registered = new Map();
  const ctx = {
    get: (/** @type {any} */ key) => services.get(key),
    on(/** @type {any} */ event, /** @type {any} */ handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => listeners.set(event, (listeners.get(event) ?? []).filter((/** @type {any} */ item) => item !== handler));
    },
    emit: (/** @type {any} */ event, /** @type {any[]} */ ...args) => (listeners.get(event) ?? []).map((/** @type {any} */ handler) => handler(...args)),
    listeners,
    registered,
  };
  services.set("tools", {
    register(/** @type {any} */ tool) { registered.set(tool.name, tool); return () => registered.delete(tool.name); },
    guard: () => () => {},
    // The kernel's shape from 0.2.2: a batch of calls whose arguments are JSON text, each settled to `{ result }`. A call in any
    // other shape is the kernel's own refusal, before a seam fires, which is what the startup probe has to be held to.
    async execute(/** @type {any} */ batch) {
      if (!Array.isArray(batch?.calls)) throw new Error("Tool batch execution failed");
      /** @type {{ result: any }[]} */
      const results = [];
      for (const call of batch.calls) {
        const input = { callId: call.id, name: call.name, arguments: JSON.parse(call.arguments), signal: batch.signal };
        const chain = listeners.get(SEAMS.events.toolPolicy) ?? [];
        let index = 0;
        const next = async () => (index < chain.length ? chain[index++](input, next) : { kind: "allow" });
        const decision = await next();
        if (decision?.kind === "deny") {
          results.push({ result: { error: { name: "Denied", code: "DENIED" }, content: [] } });
          continue;
        }
        const tool = registered.get(input.name);
        const value = await tool.execute(input.arguments, { ...input, concludeTurn() {} });
        const result = { value, content: tool.output?.render?.(input.arguments, value) ?? [] };
        for (const handler of listeners.get(SEAMS.events.toolObserved) ?? []) handler(input, result);
        results.push({ result });
      }
      return { results };
    },
  });
  // The shape the harness actually returns: `{ mode, denied, enforcement?,
  // runnerFailed? }` under `sandbox`, with `enforcement` optional. The fake used
  // to return it flat, which meant the probe's real read path was never
  // exercised by any test.
  // Two methods, not one, because the executor's contract is two methods:
  // `resolve()` turns a request into a spec — filling `sandboxPolicy` from the
  // deployment's policy service — and `execute()` accepts only a resolved
  // spec, destructuring that policy without a default. A double offering just
  // the second let the probe call it with a raw request and pass, while the
  // real container died on "Cannot destructure property 'mode' of 'policy'".
  // The double refuses a raw request the same way the real one does.
  //
  // `execute()` is 0.1.7's: it replaced `run()` and `start()` and resolves to
  // a process handle whose `result()` is the foreground outcome. There is no
  // `run` here on purpose — the probe calling the retired method is exactly
  // what failed on the first 0.1.7 boot ("shell.run is not a function").
  services.set("shell", {
    resolve: (/** @type {any} */ request) => ({ ...request, workdir: "/workspace", timeoutMs: 10_000, onExpiry: "kill", sandboxPolicy: { mode: "workspace-write" } }),
    execute: async (/** @type {any} */ spec) => {
      if (!spec?.sandboxPolicy) throw new TypeError("Cannot destructure property 'mode' of 'policy' as it is undefined.");
      const outcome = {
        exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: spec.timeoutMs,
        sandbox: {
          mode: "workspace-write",
          denied: overrides.denied ?? false,
          ...(overrides.enforcement === null ? {} : { enforcement: overrides.enforcement ?? "full" }),
          ...(overrides.runnerFailed == null ? {} : { runnerFailed: overrides.runnerFailed }),
        },
      };
      return { done: Promise.resolve(), result: async () => outcome };
    },
  });
  // A real cordis Context exposes each service as `ctx.<key>` as well as through
  // `ctx.get(key)`; the port uses the property form for required seams and the
  // getter form for optional ones, so the fake must offer both.
  for (const key of [...SEAMS.services.required, ...SEAMS.services.optional]) {
    Object.defineProperty(ctx, key, { get: () => services.get(key), configurable: true });
  }
  return ctx;
}

/** The pieces of `@deepseek-ai/dsh-tools` the port actually calls. */
function fakeDshTools() {
  return {
    defineTool(/** @type {any} */ options) {
      return {
        name: options.name,
        description: options.description,
        parameters: options.parameters,
        output: options.output,
        execute: options.execute,
      };
    },
  };
}

test("the manifest is the single source: services, events and wire methods are disjoint and well-formed", () => {
  const allMethods = new Set([...SEAMS.wire.unary, ...SEAMS.wire.denied]);
  assert.equal(allMethods.size, SEAMS.wire.unary.length + SEAMS.wire.denied.length, "a method is both allowed and denied");

  // This used to assert a hand-maintained total — "the apiproxy publishes 52
  // unary methods; the split must cover all of them". 0.1.2 deleted ApiProxy
  // outright, so that number lost its subject: there is no single published
  // surface to be complete against, because what a kernel exposes now follows
  // the composition it was started with.
  //
  // What the assertion was really protecting has also changed shape. It guarded
  // against a method existing that we neither allow nor deny, back when the
  // browser could reach the kernel through a pass-through proxy. That route is
  // retired; `isAllowedWireMethod` now guards only the control plane's own
  // calls, so an unlisted method is not a hole — it is simply uncallable.
  //
  // So the count is gone rather than updated to 50. Restating a number that no
  // longer counts anything would be worse than not checking: it would read as
  // coverage while measuring nothing. What is checked below still means
  // something on the 0.1.2 wire.
  assert.ok(SEAMS.wire.unary.length > 0 && SEAMS.wire.denied.length > 0, "neither half of the split may be empty");
  for (const method of allMethods) {
    assert.match(method, /^[a-zA-Z][a-zA-Z0-9]*\/[a-zA-Z][a-zA-Z0-9]*$/, `${method} is not a 0.1.2 endpoint name`);
  }
  assert.ok(!SEAMS.wire.unary.some((method) => method.includes(".")), "0.1.2 renamed every method from dotted to slashed");
  assert.ok(SEAMS.wire.denied.includes("settings/update"));
  assert.ok(SEAMS.wire.denied.includes("credentials/set"));
  const required = new Set(SEAMS.services.required);
  for (const key of SEAMS.services.optional) assert.ok(!required.has(key), `${key} is both required and optional`);
});

test("an unknown turn-end kind is preserved rather than guessed", () => {
  assert.deepEqual(toTurnEnd({ type: "turn/end", data: { reason: { kind: "completed" } } }), { kind: "completed" });
  assert.deepEqual(toTurnEnd({ data: { reason: { kind: "aborted", reason: { kind: "user" } } } }), { kind: "aborted" });
  assert.deepEqual(toTurnEnd({ data: { reason: { kind: "error", error: { code: "RATE_LIMIT", message: "x" } } } }), { kind: "error", code: "RATE_LIMIT" });
  // The HTTP status of the refused model call travels with the kernel's code: the code is upstream's word and was renamed.
  assert.deepEqual(toTurnEnd({ data: { reason: { kind: "error", error: { code: "QUOTA", status: 402, message: "x" } } } }), { kind: "error", code: "QUOTA", status: 402 });
  assert.deepEqual(toTurnEnd({ data: { reason: { kind: "error", error: { code: "QUOTA", status: "402" } } } }), { kind: "error", code: "QUOTA" });
  assert.deepEqual(toTurnEnd({ data: { reason: { kind: "max-tokens" } } }), { kind: "max-tokens" });
  assert.deepEqual(toTurnEnd({ data: { reason: { kind: "interrupted" } } }), { kind: "interrupted" });
  assert.deepEqual(toTurnEnd({ data: { reason: { kind: "gone-fishing" } } }), { kind: "unknown", rawKind: "gone-fishing" });
  assert.deepEqual(toTurnEnd(null), { kind: "unknown", rawKind: "" });
});

test("malformed model arguments never throw inside a listener", () => {
  assert.deepEqual(toArgs('{"query":"x"}'), { query: "x" });
  assert.deepEqual(toArgs("{not json"), {});
  assert.deepEqual(toArgs("[1,2]"), {});
  assert.deepEqual(toArgs(undefined), {});
  assert.deepEqual(toArgs({ already: true }), { already: true });
});

test("a tool execution converts to the port's own shape", () => {
  const signal = AbortSignal.timeout(1000);
  const call = toToolCall({
    callId: "c1",
    name: "mcp__evimed__literature_search",
    arguments: '{"query":"metformin"}',
    signal,
    parent: undefined,
    agent: { id: "a1", session: { id: "s1", header: { cwd: "/w" } } },
  });
  assert.deepEqual({ ...call, signal: undefined }, {
    callId: "c1", rootCallId: "c1", name: "mcp__evimed__literature_search",
    args: { query: "metformin" }, sessionId: "s1", agentId: "a1", cwd: "/w", nested: false, signal: undefined,
  });
});

test("a tool outcome flattens content and preserves the failure identity", () => {
  const ok = toToolOutcome({ value: { ok: true }, content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] });
  assert.deepEqual(ok, { status: "completed", text: "a\nb", structured: { ok: true }, error: null, meta: undefined });
  // The real `ToolExecutionFailure`: `isError` discriminates and the routable
  // pair sits under `error.info`, not on `error`. The previous version of this
  // test asserted against a flat `{name, code}` the kernel never emits, so it
  // stayed green while every real failure decoded to two empty strings.
  const bad = toToolOutcome({
    isError: true,
    error: { message: "no full text for this DOI", info: { name: "ToolError", code: "full_text_not_available" } },
    content: [{ type: "text", text: "no full text for this DOI" }],
  });
  assert.equal(bad.status, "error");
  assert.deepEqual(bad.error, { name: "ToolError", code: "full_text_not_available", message: "no full text for this DOI" });
  // Negative control: reading one level too shallow must NOT satisfy this.
  const shallow = toToolOutcome({ isError: true, error: { name: "ToolError", code: "flat" }, content: [] });
  assert.equal(shallow.error?.code, "", "a flat name/code is not the kernel's shape and must not be mistaken for it");
  // `info` is optional — a failure without it is still a failure, with a message.
  const bare = toToolOutcome({ isError: true, error: { message: "boom" }, content: [] });
  assert.equal(bare.status, "error");
  assert.deepEqual(bare.error, { name: "", code: "", message: "boom" });
});

test("a capsule name the user chose is made registrable, not assumed to be", () => {
  // The grammar is the kernel's and `skills.register()` *throws* outside it —
  // inside `ctx.effect` during the capsule plugin's `apply`. So one user method
  // named with a colon, a capital, or a Chinese character did not skip a skill;
  // it failed the plugin that owns memory recall. `capsule:<name>` was itself
  // outside the grammar, so the throw was unconditional for anyone who had
  // distilled even one method.
  //
  // This asserts the production side; `packages/contracts/dsh` pins the local
  // grammar copy against the kernel's own `isSkillName`.
  const registrable = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

  // The clean case stays readable.
  assert.equal(toSkillName("my-method", "capsule"), "capsule-my-method");
  // Everything else must come back registrable — including the shape that used
  // to be produced unconditionally, and a name with no ASCII at all.
  for (const raw of ["My Method", "capsule:x", "我的方法", "", "a".repeat(80), "已有结论/复盘"]) {
    const name = toSkillName(raw, "capsule");
    assert.ok(registrable.test(name), `"${raw}" produced unregistrable "${name}"`);
  }
  // Distinct methods must not collapse: a collapse silently loses one memory.
  const collapsed = new Set(["My Method", "my method", "MY-METHOD", "我的方法", "我的方法二"].map((raw) => toSkillName(raw, "capsule")));
  assert.equal(collapsed.size, 5, "two different user methods normalized to one skill name");
  // Negative control: the pre-fix name must fail the same check that now
  // passes, or this test would prove nothing.
  assert.equal(registrable.test("capsule:my-method"), false);
});

test("the port's copy of the skill-name grammar is still the kernel's", async () => {
  // `registerSkill` must stay synchronous (its return value is the effect's
  // disposer) while harness modules load lazily, so the port carries a literal
  // copy of DSH's `SKILL_NAME`. A copy is only safe if something fails when it
  // drifts — and the failure mode here is not a rejected skill but a thrown
  // `apply`, so the drift would take out memory recall rather than one method.
  //
  // This lives in the port rather than `packages/contracts` because the port is
  // the one package permitted to name `@deepseek-ai/*`; the boundary test
  // enforces that, and it caught this test in the wrong package first.
  const { isSkillName } = await import("@deepseek-ai/dsh-skill");
  const local = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  for (const candidate of [
    "capsule-method", "a", "a1-b2", "capsule-my-method-0000abcd",
    "capsule:method", "capsule-Method", "capsule-", "-a", "a--b", "我的方法", "", "a_b", "a.b",
  ]) {
    assert.equal(local.test(candidate), isSkillName(candidate), `the port's grammar disagrees with the kernel on "${candidate}"`);
  }
  for (const raw of ["My Method", "capsule:x", "我的方法", "", "已有结论/复盘"]) {
    assert.ok(isSkillName(toSkillName(raw, "capsule")), `"${raw}" produced a name the kernel rejects`);
  }
});

test("usage totals cover a provider that reports only the cache split", () => {
  assert.deepEqual(toUsage({ promptCacheHitTokens: 100, promptCacheMissTokens: 20, completionTokens: 7 }), { input: 120, output: 7, cacheHit: 100, cacheMiss: 20 });
  assert.deepEqual(toUsage({ inputTokens: 5, outputTokens: 6 }), { input: 5, output: 6, cacheHit: 0, cacheMiss: 0 });
  assert.deepEqual(toUsage(undefined), { input: 0, output: 0, cacheHit: 0, cacheMiss: 0 });
});

test("a subagent outcome lands unknown stop reasons explicitly", () => {
  // Written against `SubagentRun` as DSH declares it: `id` on the run, and a
  // `result` the caller has awaited. The earlier version of this test used a
  // shape nobody produces — `{ info: { id }, result: <plain object> }` — and so
  // vouched for a contract the real seam never presented.
  const run = { id: "child-1", result: Promise.resolve({}) };
  const outcome = toSubagentOutcome(run, { stopReason: "completed", output: [{ type: "text", text: "done" }], structured: { ok: true } });
  assert.deepEqual(outcome, { childSessionId: "child-1", stopReason: "completed", output: "done", structured: { ok: true }, diagnostic: "" });
  assert.equal(toSubagentOutcome(run, { stopReason: "exploded" }).stopReason, "unknown");
});

test("a subagent session is recognizable from its header", () => {
  assert.deepEqual(toSessionRef({ id: "s2", header: { cwd: "/w", parentSession: "s1", origin: "subagent" } }), {
    sessionId: "s2", cwd: "/w", parentSessionId: "s1", subagent: true,
  });
  assert.equal(toSessionRef({ id: "s1", header: { cwd: "/w" } }).subagent, false);
});

test("step info carries the root/child verdict the caller computed", () => {
  const info = toStepInfo(
    { agent: { id: "a1", session: { id: "s1", header: { cwd: "/w" } } }, turn: 3, step: 2, signal: AbortSignal.timeout(1000) },
    { first: true, root: false, usageSoFar: { input: 1, output: 2, cacheHit: 0, cacheMiss: 1 } },
  );
  assert.equal(info.turn, 3);
  assert.equal(info.first, true);
  assert.equal(info.root, false);
  assert.equal(info.usageSoFar.output, 2);
});

test("every EviMed tool answers in one envelope, and the object root stays open", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  const tool = await defineTool({
    name: "evimed_demo",
    description: "demo",
    parameters: { id: { type: "string", required: true } },
    execute: async () => ({ ok: false, code: "deliverable_rejected", issues: [{ code: "x", message: "m", severity: "required", path: "a.md", line: 3 }] }),
  });
  assert.equal(tool.output.schema.additionalProperties, true, "a closed object root drops fields silently");
  const value = await tool.execute({ id: "d1" }, { callId: "c", name: "evimed_demo", arguments: { id: "d1" }, signal: AbortSignal.timeout(100), concludeTurn() {} });
  assert.deepEqual(value, { ok: false, code: "deliverable_rejected", issues: [{ code: "x", message: "m", severity: "required", path: "a.md", line: 3 }] });
  assert.match(renderEnvelope(value), /failed: deliverable_rejected/);
  assert.match(renderEnvelope(value), /\[a\.md:3\]/);
});

test("concludeTurn only fires for a successful terminal tool", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  let concluded = 0;
  const tool = await defineTool({
    name: "evimed_complete_run",
    description: "d",
    parameters: {},
    execute: async () => ({ ok: false, code: "run_incomplete", concludeTurn: true }),
  });
  await tool.execute({}, { callId: "c", name: "evimed_complete_run", arguments: {}, signal: AbortSignal.timeout(100), concludeTurn: () => { concluded += 1; } });
  assert.equal(concluded, 0, "a failed completion must not end the turn");
  const good = await defineTool({ name: "t2", description: "d", parameters: {}, execute: async () => ({ ok: true, concludeTurn: true }) });
  await good.execute({}, { callId: "c", name: "t2", arguments: {}, signal: AbortSignal.timeout(100), concludeTurn: () => { concluded += 1; } });
  assert.equal(concluded, 1);
});

test("a policy listener that denies still delegates the rest of the waterfall", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  const ctx = fakeContext();
  let seen = 0;
  onToolPolicy(ctx, (call) => {
    seen += 1;
    return call.name === "blocked" ? { allow: false, code: "path_guard_denied", reason: "no" } : { allow: true };
  });
  /** @type {string[]} */
  const observed = [];
  onToolObserved(ctx, (call) => observed.push(call.name));
  const tool = await defineTool({ name: "allowed", description: "d", parameters: {}, execute: async () => ({ ok: true }) });
  // The registry double, named once: `ctx.get` answers from a Map of unknowns,
  // and asserting the shape here is what the case is about.
  const tools = /** @type {{ register: (tool: any) => void, execute: (input: any) => Promise<any> }} */ (ctx.get("tools"));
  tools.register(tool);
  await tools.execute({ calls: [{ type: "tool-call", id: "1", name: "allowed", arguments: "{}" }], signal: AbortSignal.timeout(100) });
  assert.equal(seen, 1);
  assert.deepEqual(observed, ["allowed"]);
  const denied = await tools.execute({ calls: [{ type: "tool-call", id: "2", name: "blocked", arguments: "{}" }], signal: AbortSignal.timeout(100) });
  assert.equal(denied.results[0].result.error.code, "DENIED");
});

test("onTurnEnd fires only for turn/end and classifies it", () => {
  const ctx = fakeContext();
  /** @type {string[][]} */
  const seen = [];
  onTurnEnd(ctx, (session, end) => seen.push([session.sessionId, end.kind]));
  const session = { id: "s1", header: { cwd: "/w" } };
  ctx.emit(SEAMS.events.sessionEvent, session, { type: "tool/call", seq: 1, time: 0, data: {} });
  ctx.emit(SEAMS.events.sessionEvent, session, { type: "turn/end", seq: 2, time: 0, data: { reason: { kind: "blocked" } } });
  assert.deepEqual(seen, [["s1", "blocked"]]);
});

test("N13: the startup probe names a missing gate seam as a gap, degrades on a missing enhancement, and stops only for the sandbox", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  const healthy = await probeSeams(fakeContext(), { dshVersion: SEAMS.dsh });
  assert.deepEqual(healthy.fatal, []);
  assert.deepEqual(healthy.degraded, []);
  assert.deepEqual(healthy.gaps, []);
  assert.ok(healthy.checked.includes("pipeline:tools"));

  // Every required service the fake can take away (its tool registry and shell are built in), one at a time: a gap that
  // is said, never a process that does not start.
  const removable = SEAMS.services.required.filter((name) => name !== "shell" && name !== "tools");
  assert.ok(removable.length >= 4, "the loop takes services away");
  for (const key of removable) {
    const missing = await probeSeams(fakeContext({ services: { [key]: undefined } }), { dshVersion: SEAMS.dsh });
    assert.ok(missing.gaps.some((line) => line.includes(`ctx.${key}`)), `${key}: ${JSON.stringify(missing)}`);
    assert.deepEqual(missing.fatal, [], `${key} stops nothing by itself`);
  }

  const noStorage = fakeContext({ services: { storageDomain: undefined } });
  const degraded = await probeSeams(noStorage, { dshVersion: SEAMS.dsh });
  assert.deepEqual(degraded.fatal, []);
  assert.ok(degraded.degraded.some((line) => line.includes("ctx.storageDomain")));
  const noLoader = await probeSeams(fakeContext({ services: { loader: undefined } }), { dshVersion: SEAMS.dsh });
  assert.deepEqual(noLoader.fatal, []);
  assert.ok(noLoader.degraded.some((line) => line.includes('ctx.loader')));

  // The awaited checkpoint a pinned bundle (the OpenViking memory plugin) drains its capture queue at: an enhancement's seam.
  const noFlush = await probeSeams(fakeContext({ services: { sessions: {} } }), { dshVersion: SEAMS.dsh });
  assert.deepEqual(noFlush.fatal, []);
  assert.deepEqual(noFlush.degraded, ["optional seam missing: ctx.sessions.flush (session/flush)"]);
  assert.ok(noFlush.checked.includes("bundle:sessions.flush"));
});

test("the agent half of what a pinned bundle reads is asked of the first agent, by the names the manifest gives", () => {
  const agent = { inbox: { nextTurn: [], nextStep: [] }, session: { ownEvents: () => [] } };
  assert.deepEqual(bundleSeamGaps(agent), []);
  assert.deepEqual(bundleSeamGaps({ ...agent, inbox: { nextTurn: [] } }), ["agent.inbox.nextTurn/nextStep"]);
  assert.deepEqual(bundleSeamGaps({ ...agent, session: {} }), ["session.ownEvents"]);
  assert.deepEqual(bundleSeamGaps(undefined), ["agent.inbox.nextTurn/nextStep", "session.ownEvents"]);
  const declared = SEAMS.bundleSeams["@openviking/dsh-memory-plugin"];
  assert.ok(declared.agent.includes("inbox.nextTurn") && declared.agent.includes("inbox.nextStep"));
  assert.ok(declared.session.includes("ownEvents"));
  assert.deepEqual(declared.probed, ["sessions.flush", "agent.inbox.nextTurn", "agent.inbox.nextStep", "session.ownEvents"]);
  assert.equal(declared.row, "openviking-memory-runtime");
  assert.equal(SEAMS.events.sessionFlush, "session/flush");
});

test("a renamed event shows up as a silent seam, not as a passing probe", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  const ctx = fakeContext();
  const realOn = ctx.on;
  // Simulate DSH renaming the observation event: registering succeeds, the
  // listener simply never fires. This is the failure mode the probe exists for.
  // The rename simulation returns a disposer, like the real `on` does; the
  // fake's own `on` happens to return the listener Map, so the union has to be
  // spelled or the assignment reads as a signature change rather than a stub.
  ctx.on = /** @type {any} */ ((/** @type {any} */ event, /** @type {any} */ handler) => (
    event === SEAMS.events.toolObserved ? () => {} : realOn.call(ctx, event, handler)
  ));
  const result = await probeSeams(ctx, { dshVersion: SEAMS.dsh });
  // N13: said, and only what reads the seam is off — the process starts.
  assert.ok(result.gaps.some((line) => line.includes("seam silent")), JSON.stringify(result));
  assert.deepEqual(result.fatal, [], "a silent gate seam does not stop the process");
});

test("N13: a version drift between the image and the manifest is a gap that is said, not a process that does not start", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  const result = await probeSeams(fakeContext(), { dshVersion: "0.9.9" });
  assert.ok(result.gaps.some((line) => line.includes("seam-manifest.dsh")));
  assert.deepEqual(result.fatal, []);
});

test("a sandbox that cannot enforce fails a hosted profile closed", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  const partial = await probeSeams(fakeContext({ enforcement: "partial" }), { dshVersion: SEAMS.dsh, requiredEnforcement: "full" });
  assert.ok(partial.fatal.some((line) => line.includes('enforcement is "partial"')));
  const allowed = await probeSeams(fakeContext({ enforcement: "partial" }), { dshVersion: SEAMS.dsh, requiredEnforcement: "partial" });
  assert.deepEqual(allowed.fatal, []);
});

// G2, stated as a test: in a container bwrap is unavailable, so the chain falls
// to Landlock, and if Landlock is unavailable too the bash tool refuses every
// command while every other signal says the runtime is healthy. Each way that
// can present has to be fatal on its own.
test("a runtime that cannot run a command does not pass as healthy", async () => {
  __setHarnessModule("@deepseek-ai/dsh-tools", fakeDshTools());
  /** @type {{ dshVersion: string, requiredEnforcement: "full" | "partial" }} */
  const options = { dshVersion: SEAMS.dsh, requiredEnforcement: "full" };

  const failed = await probeSeams(fakeContext({ runnerFailed: true }), options);
  assert.ok(
    failed.fatal.some((line) => line.includes("runner failed to launch")),
    "a backend that never launched reports full enforcement of nothing",
  );

  // `enforcement` is optional in the harness's own type, so a missing field must
  // read as unknown rather than as satisfied.
  const silent = await probeSeams(fakeContext({ enforcement: null }), options);
  assert.ok(silent.fatal.some((line) => line.includes('enforcement is "unknown"')));

  const denied = await probeSeams(fakeContext({ denied: true }), options);
  assert.ok(denied.fatal.some((line) => line.includes("denied a no-op command")));
});

test("a harness package outside the manifest cannot be loaded", async () => {
  await assert.rejects(loadHarnessModule("@deepseek-ai/dsh-experimental-agent-team"), /not listed in seam-manifest/);
});

test("no source file writes an event name as a literal outside the manifest", async () => {
  const files = await readdir(new URL("../src/", import.meta.url));
  const sources = [["index.mjs", await readFile(new URL("../index.mjs", import.meta.url), "utf8")]];
  for (const name of files.filter((file) => file.endsWith(".mjs"))) {
    sources.push([name, await readFile(new URL(`../src/${name}`, import.meta.url), "utf8")]);
  }
  const eventNames = Object.values(SEAMS.events);
  for (const [name, source] of sources) {
    for (const eventName of eventNames) {
      const literal = new RegExp(`\\.on\\(\\s*['"\`]${eventName.replace("/", "\\/")}`);
      assert.ok(!literal.test(source), `${name} subscribes to "${eventName}" as a literal instead of through SEAMS.events`);
    }
  }
});

test("a tool outcome carries its structure whether the tool is native or MCP", () => {
  // The research tools are all MCP tools, and `dsh-mcp-client` answers in the
  // MCP shape — `structuredContent`, never `value`. A converter that read only
  // `value` handed every retrieval to the evidence ledger as structurally
  // empty, so the ledger stayed at zero rows while the workspace filled with
  // preserved sources, and every downstream check that reads the ledger —
  // quote resolution, provenance, the stale sweep — had nothing to work from.
  const native = toToolOutcome({ value: { sources: [{ id: "a" }] }, content: [] });
  assert.deepEqual(native.structured, { sources: [{ id: "a" }] });

  // The MCP envelope IS the tool's canonical value, not a sibling of it, so the
  // payload sits one level down and has to be unwrapped.
  const mcp = toToolOutcome({
    value: { content: [{ type: "text", text: "t" }], structuredContent: { sources: [{ id: "b" }] } },
    content: [{ type: "text", text: "t" }],
  });
  assert.deepEqual(mcp.structured, { sources: [{ id: "b" }] }, "an MCP result's structure must survive the conversion");
  assert.equal(mcp.status, "completed");

  // A native value that merely has a `content` array is not an envelope unless
  // it also declares `structuredContent`.
  const lookalike = toToolOutcome({ value: { content: ["a"], sources: [{ id: "native" }] }, content: [] });
  assert.deepEqual(lookalike.structured, { content: ["a"], sources: [{ id: "native" }] });
});

test("a delegated child's outcome comes from its settled result and its own id", () => {
  // `SubagentRun` declares `id` and a `result` PROMISE. Reading fields off the
  // promise yields an empty object, and there is no `info` property at all — so
  // callers that passed `{ info: run.info ?? {}, result: await run.result }`
  // got the right result and an empty session id, while anything reading
  // `run.result` directly got nothing about the child whatsoever.
  const settled = { output: [{ type: "text", text: "done" }], structured: { ok: true }, stopReason: "completed" };
  const run = { id: "session-child-1", result: Promise.resolve(settled) };

  const outcome = toSubagentOutcome(run, settled);
  assert.equal(outcome.childSessionId, "session-child-1");
  assert.equal(outcome.stopReason, "completed");
  assert.equal(outcome.output, "done");
  assert.deepEqual(outcome.structured, { ok: true });

  // DSH's own stop-reason vocabulary, not this package's guesses: `aborted` and
  // `max-tokens` are real, `cancelled` and `max-turns` never were.
  assert.equal(toSubagentOutcome(run, { ...settled, stopReason: "aborted" }).stopReason, "aborted");
  assert.equal(toSubagentOutcome(run, { ...settled, stopReason: "max-tokens" }).stopReason, "max-tokens");
  assert.equal(toSubagentOutcome(run, { ...settled, stopReason: "refusal" }).stopReason, "refusal");
  assert.equal(toSubagentOutcome(run, { ...settled, stopReason: "cancelled" }).stopReason, "unknown");

  // Handed the run alone, the promise must not be mistaken for a result.
  assert.equal(toSubagentOutcome(run).stopReason, "unknown");
});

test("a web provider is validated before it is registered, and registration is refused without the seam", async () => {
  // A provider that throws at registration takes the whole composition down at
  // boot, and one missing `available()` is asked for results at the first turn
  // instead of at start-up. Both are cheaper as an error here.
  const ctx = fakeContext();
  /** @type {any[]} */
  const registered = [];
  const web = /** @type {any} */ (ctx.get("web"));
  web.registerSearchProvider = (/** @type {any} */ provider) => { registered.push(provider); return () => {}; };

  registerWebSearchProvider(ctx, { id: "evimed-gateway", available: () => true, search: async () => ({ results: [] }) });
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, "evimed-gateway");

  for (const bad of [
    null,
    { available: () => true, search: async () => ({}) },
    { id: "x", search: async () => ({}) },
    { id: "x", available: () => true },
  ]) {
    assert.throws(() => registerWebSearchProvider(ctx, /** @type {any} */ (bad)), /web search provider|must carry an id|must be an object/);
  }
  assert.equal(registered.length, 1, "a malformed provider must not reach the registry");

  // `web` is optional: a kernel without it says so rather than crashing on a
  // property of undefined three frames up.
  const noWeb = fakeContext({ services: { web: undefined } });
  assert.throws(
    () => registerWebFetchProvider(noWeb, { id: "evimed-gateway", available: () => true, fetch: async () => ({}) }),
    /no web\.registerFetchProvider seam/,
  );
});

test("a right-pane tab registers as a tab, keyed the way tab slots are keyed", () => {
  // Tab slots key by `key`, list slots key by `id`, and getting it the wrong
  // way round registers nothing and reports nothing.
  const ctx = fakeContext();
  /** @type {any[]} */
  const calls = [];
  const client = { sidebarRightTabs: { register: (/** @type {any} */ key, /** @type {any} */ spec) => { calls.push([key, spec]); return () => {}; } } };
  registerRightSidebarTab(client, { key: "evimed-evidence", title: "证据", render: () => null, order: 10 });
  assert.equal(calls[0][0], "evimed-evidence");
  assert.equal(calls[0][1].order, 10);
  assert.throws(() => registerRightSidebarTab(client, /** @type {any} */ ({ title: "x", render: () => null })), /must carry a key/);
  assert.throws(() => registerRightSidebarTab(ctx, { key: "k", title: "t", render: () => null }), /no sidebarRightTabs seam/);
});

test("a withdrawn upstream prompt section is an empty section under the upstream name and order", () => {
  /** @type {any[]} */
  const sections = [];
  const ctx = { systemPrompt: { section: (/** @type {any} */ section) => { sections.push(section); return () => {}; } } };
  const dispose = withdrawPromptSection(ctx, "deliverableFileReferences");
  assert.equal(typeof dispose, "function");
  assert.deepEqual(sections, [{ name: "ui:deliverable-file-references", order: 9000, text: "" }]);
  assert.equal(SEAMS.promptSections.deliverableFileReferences.package, "@deepseek-ai/dsh-client-ui-deliverables");
});

test("a child is recognised by the kernel's own header fields, and what it sees is asked of its own scope", () => {
  const child = { session: { header: { origin: "subagent", parentSession: "root-1" } } };
  const root = { session: { header: { cwd: "/workspace" } } };
  assert.equal(isSubagentSession(child), true);
  assert.equal(isSubagentSession(root), false);
  assert.equal(isSubagentSession(undefined), false);
  assert.equal(parentSessionOf(child), "root-1");
  assert.equal(parentSessionOf(root), "");

  /** @type {any[]} */
  const lookups = [];
  const ctx = { get: (/** @type {string} */ key) => (key === "tools" ? { get: (/** @type {string} */ name, /** @type {any} */ scope) => { lookups.push([name, scope]); return name === "read" ? {} : undefined; } } : undefined) };
  assert.equal(agentSeesTool(ctx, child, "read"), true);
  assert.equal(agentSeesTool(ctx, child, "evimed_submit_deliverable"), false);
  assert.equal(lookups[0][1], child, "the lookup is scoped to the agent, which is what applies its restriction");
  assert.equal(agentSeesTool({ get: () => ({}) }, child, "read"), false, "a registry without a scoped lookup answers no");
});

test("a section and a skill registered for one agent go through that agent's own context", () => {
  /** @type {any[]} */
  const sections = [];
  /** @type {any[]} */
  const skills = [];
  const agent = { ctx: {
    systemPrompt: { section: (/** @type {any} */ section) => { sections.push(section); return () => {}; } },
    skills: { register: (/** @type {any} */ skill) => { skills.push(skill); return () => {}; } },
  } };
  registerAgentSection(agent, { name: "evimed:orchestration", order: 120, text: "child" });
  assert.deepEqual(sections, [{ name: "evimed:orchestration", order: 120, text: "child" }]);
  registerAgentSkill(agent, { name: "demo-section-02", description: "demo 的第 2 节：Two", content: "## Two", resourceDir: "/skills/demo" });
  registerAgentSkill(agent, { name: "demo-section-03", description: "demo 的第 3 节：Three", content: "## Three" });
  assert.deepEqual(skills[0], {
    name: "demo-section-02",
    description: "demo 的第 2 节：Two",
    content: "## Two",
    source: "runtime",
    invocation: { modelInvocable: true, userInvocable: false },
    resourceBase: { kind: "directory", path: "/skills/demo" },
  });
  assert.equal(skills[1].resourceBase, undefined);
});

test("a file's bytes are read through the kernel's own fs service, bounded by the kernel, and absence is null", async () => {
  /** @type {any[]} */
  const calls = [];
  const fs = {
    resolve: async (/** @type {string} */ relative, /** @type {any} */ options) => `${options.cwd}/${relative}`,
    readText: async (/** @type {string} */ target) => {
      // The kernel refuses a binary file to its text reader: that is why the bytes have a door of their own.
      if (target.endsWith(".docx")) throw new Error("FS_BINARY_FILE");
      return "text";
    },
    readBytes: async (/** @type {string} */ target, /** @type {any} */ _signal, /** @type {number} */ maxBytes) => {
      calls.push({ target, maxBytes });
      if (target.endsWith("missing.docx")) throw new Error("FS_NOT_FOUND");
      return Uint8Array.from([0x50, 0x4b, 3, 4]);
    },
  };
  const ctx = { get: (/** @type {string} */ name) => (name === "fs" ? fs : undefined) };
  assert.equal(await readFileAt(ctx, "/w", "a.docx"), null, "the text reader says nothing about a binary file");
  assert.deepEqual([...(await readBytesAt(ctx, "/w", "a.docx", 1024) ?? [])], [0x50, 0x4b, 3, 4]);
  assert.deepEqual(calls, [{ target: "/w/a.docx", maxBytes: 1024 }], "the bound is the kernel's: it is handed the cap");
  assert.equal(await readBytesAt(ctx, "/w", "missing.docx", 1024), null);
  assert.equal(await readBytesAt({ get: () => undefined }, "/w", "a.docx", 1024), null, "no fs service, no bytes");
  assert.equal(await readBytesAt({ get: () => ({ resolve: fs.resolve }) }, "/w", "a.docx", 1024), null, "a kernel without the bytes door is not an error");
});
