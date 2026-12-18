/**
 * General-prompt footprint snapshot against the native control arm (Wave 2 Lane 1 P5).
 *
 * Captures the exact tool visibility, system-prompt sections, and first-step
 * injected context blocks for:
 *   1. Native control arm (all optional EviMed socket plugins switched off).
 *   2. Default unrouted ordinary prompt with the socket mounted.
 *   3. Routed specialist positive control (`meta-analysis`), proving specialist
 *      tools and method text arrive only when a plug is actually activated.
 */

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CLAIM_TOOLS,
  MCP_MANAGED_JOB_BASE_NAMES,
  MCP_TOOL_NAMES,
  ROOT_VISIBLE_MCP_BASE_NAMES,
  RUN_CONTEXT_PROTOCOL,
  mcpToolName,
  workspaceLayout,
} from "@evimed/domain";
import { SEAMS } from "@evimed/harness-port";
import { apply as applyGuidance } from "../plugins/guidance.mjs";
import { apply as applyRunPolicy } from "../plugins/run-policy.mjs";
import { EVIDENCE_DELIVERABLE_SECTION_NAME, GUIDANCE_SECTION_NAME } from "../src/guidanceText.mjs";
import { admit } from "./helpers/admission.mjs";

/** Minimal event-dispatching harness context for footprint snapshots. */
function testHarness() {
  const services = new Map();
  const registered = new Map();
  /** @type {Map<string, ((...args: any[]) => any)[]>} */
  const listeners = new Map();
  const tools = {
    register(/** @type {any} */ tool) {
      registered.set(tool.name, tool);
      return () => { registered.delete(tool.name); };
    },
    guard() { return () => {}; },
    getAll() { return [...registered.values()]; },
  };
  services.set("tools", tools);
  /** @type {any} */
  const ctx = {
    tools,
    get: (/** @type {string} */ key) => services.get(key),
    provide: (/** @type {string} */ key, /** @type {any} */ value) => {
      services.set(key, value);
      ctx[key] = value;
    },
    on(/** @type {string} */ event, /** @type {(...args: any[]) => any} */ fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const current = listeners.get(event);
        if (!current) return;
        const idx = current.indexOf(fn);
        if (idx >= 0) current.splice(idx, 1);
      };
    },
    emit(/** @type {string} */ event, /** @type {any[]} */ ...args) {
      const results = [];
      for (const fn of listeners.get(event) ?? []) results.push(fn(...args));
      return results;
    },
    async bail(/** @type {string} */ event, /** @type {any[]} */ ...args) {
      for (const fn of listeners.get(event) ?? []) {
        const result = await fn(...args);
        if (result !== undefined) return result;
      }
      return undefined;
    },
    effect: (/** @type {() => void} */ fn) => { fn(); },
    toolNames: () => [...registered.keys()].sort(),
  };
  return ctx;
}

const CAPABILITIES_DIR = path.resolve(fileURLToPath(new URL("../../../deploy/runtime-dsh/capabilities/", import.meta.url)));
const SKILLS_DIR = path.resolve(fileURLToPath(new URL("../../../capability-skills/", import.meta.url)));

/**
 * Mount guidance + run-policy on a synthetic harness with all MCP tools
 * registered, run step 1 of a root session, and collect the exact footprint.
 * @param {{ enabled?: boolean, routedCapability?: string, promptText?: string }} [options]
 */
async function runFirstStepFootprint({ enabled = true, routedCapability = "", promptText = "请帮我写一封简短的感谢邮件。" } = {}) {
  const ctx = testHarness();
  /** @type {string[]} */
  const promptSections = [];
  /** @type {{ text: string, source: any }[]} */
  const injected = [];
  /** @param {any} msg */
  const recordInjected = (msg) => {
    const text = Array.isArray(msg?.content)
      ? msg.content.map((/** @type {any} */ part) => String(part?.text ?? "")).join("\n")
      : String(msg ?? "");
    injected.push({ text, source: msg?.source ?? null });
  };
  /** @type {{ allow?: string[], deny?: string[], disposed?: boolean }[]} */
  const restrictions = [];

  // Register every MCP research tool so root narrowing is exercised over the full surface.
  for (const toolName of MCP_TOOL_NAMES) {
    ctx.tools.register({ name: toolName, execute: async () => ({ ok: true }) });
  }
  ctx.provide("systemPrompt", {
    section: (/** @type {any} */ section) => {
      promptSections.push(String(section.name));
      return () => {};
    },
    tools: () => () => {},
  });
  ctx.provide("fs", {
    resolve: async (/** @type {string} */ rel, /** @type {{ cwd: string }} */ { cwd }) => path.resolve(cwd, rel),
    listDir: async (/** @type {string} */ target) => {
      if (target === CAPABILITIES_DIR) {
        return (await readdir(CAPABILITIES_DIR, { withFileTypes: true })).map((e) => ({ name: e.name, isDirectory: e.isDirectory() }));
      }
      return [];
    },
    readText: async (/** @type {string} */ target) => {
      if (target.startsWith(CAPABILITIES_DIR) || target.startsWith(SKILLS_DIR)) {
        try { return await readFile(target, "utf8"); } catch { return null; }
      }
      if (routedCapability && target.endsWith(`/sessions/root-session/index.json`)) {
        return JSON.stringify({
          protocol: RUN_CONTEXT_PROTOCOL,
          runId: "run_routed_meta",
          sessionId: "root-session",
          contextRevision: "req-1",
          capability: routedCapability,
        });
      }
      if (routedCapability && target.endsWith(`/sessions/root-session/brief.md`)) {
        return promptText;
      }
      return null;
    },
    writeText: async () => {},
  });

  /** @type {any} */
  const agent = {
    id: "root-agent",
    status: "idle",
    inbox: {
      nextStep: [],
      nextTurn: [{ id: "req-1", source: { kind: "user" }, content: [{ type: "text", text: promptText }] }],
    },
    runMaintenance: async (/** @type {(signal: AbortSignal) => Promise<void>} */ work) => work(new AbortController().signal),
    ctx: {
      effect: () => () => {},
      tools: {
        restrict: (/** @type {any} */ filter) => {
          const entry = { ...filter, disposed: false };
          restrictions.push(entry);
          return () => { entry.disposed = true; };
        },
      },
      systemPrompt: {
        section: (/** @type {any} */ section) => {
          promptSections.push(`agent:${section.name}`);
          return () => {};
        },
      },
    },
    dispatch: { emit: ctx.emit },
    session: { id: "root-session", header: { cwd: "/workspace" } },
    inject: (/** @type {any} */ message) => { recordInjected(message); },
    steer: () => {},
  };
  ctx.provide("agents", { get: (/** @type {string} */ id) => (id === "root-agent" ? agent : undefined), list: () => [agent] });
  ctx.provide("evimedRun", {
    runMirror: { put: async () => {} },
    planIndex: { put: async () => {} },
    gateRuns: { put: async () => {} },
    evidence: { entries: () => [] },
    subagents: new Map(),
    sessionRuns: new Map(),
    activeRuns: new Map(),
    reviewScopes: new Map(),
  });

  await applyGuidance(ctx, {
    enabled,
    capabilitiesDir: CAPABILITIES_DIR,
    askUserEnabled: false,
    capsuleActive: false,
    reviewEnabled: false,
    runPolicyEnabled: enabled,
  });
  await applyRunPolicy(ctx, {
    enabled,
    capabilitiesDir: CAPABILITIES_DIR,
    skillsDir: SKILLS_DIR,
    maxSteps: 100,
    maxTokens: 100_000,
    maxChildrenTotal: 3,
    maxConcurrentChildren: 3,
    deliveryAttemptLimit: 3,
    structuralAttemptAllowance: 3,
    bundleVersion: "0.1.0",
    reviewEnabled: false,
  });

  ctx.emit(SEAMS.events.sessionStart, { agent });
  await admit(ctx, agent, 1, [{ id: "req-1", source: { kind: "user" }, content: [{ type: "text", text: promptText }] }]);
  const stepFns = ctx.emit(SEAMS.events.preStep, { agent, turn: 1, step: 1, messages: [], signal: new AbortController().signal }, async () => ({ kind: "enter", messages: [] }));
  for (const decision of await Promise.all(stepFns)) {
    for (const message of decision?.messages ?? []) recordInjected(message);
  }

  const activeRestrictions = restrictions.filter((r) => !r.disposed);
  const visibleTools = /** @type {string[]} */ (ctx.toolNames()).filter((/** @type {string} */ tool) =>
    activeRestrictions.every((filter) => (!filter.allow || filter.allow.includes(tool)) && !(filter.deny ?? []).includes(tool)));

  return { promptSections, injected, visibleTools, allRegisteredTools: /** @type {string[]} */ (ctx.toolNames()) };
}

test("P5 general prompt footprint vs native control arm and routed specialist positive control", async () => {
  // 1. Native control arm (all optional EviMed plugins off).
  const nativeArm = await runFirstStepFootprint({ enabled: false });
  assert.deepEqual(nativeArm.promptSections, []);
  assert.deepEqual(nativeArm.injected, []);
  assert.equal(nativeArm.allRegisteredTools.filter((t) => t.startsWith("evimed_")).length, 0);

  // 2. Ordinary unrouted prompt with socket plugins enabled.
  const ordinary = await runFirstStepFootprint({ enabled: true, routedCapability: "" });
  assert.deepEqual(ordinary.promptSections, [GUIDANCE_SECTION_NAME], "only orchestration guidance section on ordinary root step");
  assert.equal(ordinary.promptSections.includes(EVIDENCE_DELIVERABLE_SECTION_NAME), false);

  // Specialist managed-job engine tools and claim tools stay hidden from an ordinary root turn.
  for (const engineTool of MCP_MANAGED_JOB_BASE_NAMES) {
    assert.equal(ordinary.visibleTools.includes(mcpToolName(engineTool)), false, `ordinary prompt must not expose ${engineTool}`);
  }
  for (const claimTool of CLAIM_TOOLS) {
    assert.equal(ordinary.visibleTools.includes(claimTool), false, `ordinary prompt must not expose ${claimTool}`);
  }
  // Ordinary evidence/web tools remain model-chosen on root.
  for (const rootTool of ROOT_VISIBLE_MCP_BASE_NAMES) {
    assert.equal(ordinary.visibleTools.includes(mcpToolName(rootTool)), true, `ordinary prompt keeps model-chosen ${rootTool}`);
  }
  // No inline capability method is injected on an ordinary prompt.
  assert.equal(ordinary.injected.some((entry) => entry.text.includes("<evimed-method")), false);
  // Snapshot current baseline injected blocks (the single run-scope notice tracked by F7/P5).
  assert.equal(ordinary.injected.length, 1, "ordinary unrouted first step injects only the baseline run-scope notice");
  assert.ok(ordinary.injected[0].text.includes(workspaceLayout.planFile));

  // 3. Positive control: routed meta-analysis session receives its engine tool and inline method.
  const routed = await runFirstStepFootprint({
    enabled: true,
    routedCapability: "meta-analysis",
    promptText: "Conduct a meta-analysis of SGLT2 inhibitors in HFrEF.",
  });
  assert.equal(routed.visibleTools.includes(mcpToolName("meta_analysis")), true, "routed meta-analysis unlocks its managed-job tool");
  assert.equal(routed.visibleTools.includes(mcpToolName("peer_review")), false, "unrelated engine stays hidden");
  assert.equal(routed.injected.some((entry) => entry.text.includes('<evimed-method capability="meta-analysis">')), true, "routed meta-analysis injects its method body");
});
