/**
 * Hook and tool registration-order snapshot for `evimed-run-policy` (Wave 2 Lane 1 P4).
 *
 * Cordis invokes event listeners in registration order. Decomposing
 * `plugins/run-policy.mjs` into `src/run/*.mjs` must preserve the exact
 * registration sequence of lifecycle hooks, disposers, and tools.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { SEAMS } from "@evimed/harness-port";
import { apply as applyRunPolicy } from "../plugins/run-policy.mjs";

/**
 * Build a minimal recording context that logs every `on`, `tools.register`,
 * and `effect` registration in exact call order.
 * @param {readonly Record<string, any>[] | undefined} capabilities
 */
function recordingHarness(capabilities) {
  /** @type {string[]} */
  const sequence = [];
  const services = new Map();
  if (capabilities !== undefined) services.set("evimedCapabilities", capabilities);

  const tools = {
    register(/** @type {any} */ tool) {
      sequence.push(`tool:${tool.name}`);
      return () => {};
    },
    guard() {
      sequence.push("tools:guard");
      return () => {};
    },
    getAll() { return []; },
  };
  const subagents = {
    onActivation() {
      sequence.push("subagent:onActivation");
      return () => {};
    },
  };
  services.set("tools", tools);
  services.set("subagents", subagents);

  /** @type {any} */
  const ctx = {
    tools,
    subagents,
    get(/** @type {string} */ key) { return services.get(key); },
    provide(/** @type {string} */ key, /** @type {any} */ value) { services.set(key, value); },
    on(/** @type {string} */ event) {
      sequence.push(`event:${event}`);
      return () => {};
    },
    effect(/** @type {() => (() => void) | void} */ fn) {
      const before = sequence.length;
      fn();
      if (sequence.length === before) sequence.push("effect:disposer");
    },
  };
  return { ctx, sequence };
}

const EXPECTED_CORE_SEQUENCE = Object.freeze([
  "effect:disposer", // disposeState (review watchers + mounted flag)
  "effect:disposer", // disposeRootScopes
  `event:${SEAMS.events.sessionStart}`,
  `event:${SEAMS.events.preStep}`,
  `event:${SEAMS.events.sessionEvent}`,
  `event:${SEAMS.events.subagentStarted}`,
  `event:${SEAMS.events.subagentSettled}`,
  `event:${SEAMS.events.toolPolicy}`,
  "tools:guard",
  `event:${SEAMS.events.toolObserved}`,
  `event:${SEAMS.events.sessionEvent}`, // onTurnEnd subscribes to session/event
  `event:${SEAMS.events.turnStopping}`,
  `event:${SEAMS.events.inputInserted}`, // beforeClaimedToolResolution
  `event:${SEAMS.events.turnStopping}`,
  `event:${SEAMS.events.inputClaimed}`,
  `event:${SEAMS.events.promptAssemble}`,
  "tool:evimed_plan",
  "tool:evimed_delegate",
  "tool:evimed_await",
  "tool:evimed_revise_deliverable",
  "tool:evimed_submit_deliverable",
  "tool:evimed_package_check",
]);

const BASE_CONFIG = {
  maxSteps: 100,
  maxTokens: 100_000,
  maxChildrenTotal: 3,
  maxConcurrentChildren: 3,
  deliveryAttemptLimit: 3,
  structuralAttemptAllowance: 3,
  bundleVersion: "0.1.0",
  capabilitiesDir: "",
  skillsDir: "",
  reviewEnabled: false,
};

test("run-policy preserves exact hook and tool registration order with claim tools present", async () => {
  const { ctx, sequence } = recordingHarness(undefined);
  await applyRunPolicy(ctx, BASE_CONFIG);
  assert.deepEqual(sequence, [
    ...EXPECTED_CORE_SEQUENCE,
    "tool:evimed_claim_upsert",
    "tool:evimed_render_report",
  ]);
});

test("run-policy preserves identical hook order while omitting claim tools when no offered capability uses a claim matrix", async () => {
  const { ctx, sequence } = recordingHarness([{
    id: "meta-analysis",
    tools: ["mcp__evimed__meta_analysis"],
    produces: [{ contractKind: "meta-analysis-report", outputs: [{ path: "meta-analysis-report.md", required: true }] }],
  }]);
  await applyRunPolicy(ctx, BASE_CONFIG);
  assert.deepEqual(sequence, EXPECTED_CORE_SEQUENCE);
});
