/**
 * Per-plug availability, off-switch, degradation, and claim-tool decoupling
 * tests for the 12 public research entries (Wave 2 Lane 1 P1 + P4).
 */

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MCP_MANAGED_JOB_BASE_NAMES,
  SOCKET_TOOL_NAMES,
  capabilityWithdrawal,
  contractUsesClaimMatrix,
  mcpToolBaseName,
} from "@evimed/domain";
import { buildGuidanceText } from "../src/guidanceText.mjs";
import { planCapabilityIssues } from "../src/runPolicy.mjs";
import { disabledTools, offeredCapabilities } from "../plugins/guidance.mjs";
import { apply as applyRunPolicy } from "../plugins/run-policy.mjs";

/** Minimal harness context capturing registered tools and event listeners. */
function testHarness() {
  const services = new Map();
  const registered = new Map();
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
    provide: (/** @type {string} */ key, /** @type {any} */ value) => { services.set(key, value); },
    on: () => () => {},
    effect: (/** @type {() => void} */ fn) => { fn(); },
    toolNames: () => [...registered.keys()].sort(),
  };
  return ctx;
}

const CAPABILITIES_DIR = fileURLToPath(new URL("../../../deploy/runtime-dsh/capabilities/", import.meta.url));

/** The 12 public research entries defined by OpenScience/AGENTS.md. */
const PUBLIC_12_PLUGS = Object.freeze([
  "adr-analysis",
  "bibliometric-analysis",
  "clinical-evidence-synthesis",
  "comprehensive-drug-evaluation",
  "drug-selection",
  "mendelian-randomization",
  "meta-analysis",
  "off-label-analysis",
  "peer-review",
  "research-grant-development",
  "research-topic-selection",
  "statistical-analysis",
]);

async function loadAllManifests() {
  const entries = (await readdir(CAPABILITIES_DIR)).filter((name) => name.endsWith(".json")).sort();
  return Promise.all(entries.map(async (name) => JSON.parse(await readFile(path.join(CAPABILITIES_DIR, name), "utf8"))));
}

test("P1 counterexample: disabling meta_analysis withdraws meta-analysis from catalogue, guidance, and evimed_plan", async () => {
  const manifests = await loadAllManifests();
  const offered = offeredCapabilities(manifests, disabledTools("meta_analysis"));
  const offeredIds = offered.map((manifest) => manifest.id);
  assert.equal(offeredIds.includes("meta-analysis"), false, "meta-analysis must be withdrawn when its engine tool is disabled");
  assert.equal(offered.length, manifests.length - 1, "only meta-analysis is withdrawn");

  const guidance = buildGuidanceText(offered, { askUserEnabled: false, runPolicyEnabled: true, reviewEnabled: false, capsuleActive: false });
  assert.equal(guidance.includes("meta-analysis —"), false, "withdrawn capability must not appear in guidance index");

  const planIssues = planCapabilityIssues(
    [{ id: "d1", capability: "meta-analysis", contractKind: "meta-analysis-report", title: "Meta", dependsOn: [] }],
    offered,
  );
  assert.equal(planIssues.length, 1);
  assert.equal(planIssues[0].code, "capability_unknown");
});

test("P1 positive control: disabling a plain shared tool degrades but never withdraws clinical-evidence-synthesis", async () => {
  const manifests = await loadAllManifests();
  const offered = offeredCapabilities(manifests, disabledTools("literature_search"));
  const offeredIds = offered.map((manifest) => manifest.id);
  assert.equal(offeredIds.includes("clinical-evidence-synthesis"), true);
  for (const id of PUBLIC_12_PLUGS) {
    assert.equal(offeredIds.includes(id), true, `plain tool disable must not withdraw ${id}`);
  }
});

test("P1 empty disabled set produces byte-identical guidance text", async () => {
  const manifests = await loadAllManifests();
  const options = { askUserEnabled: false, runPolicyEnabled: true, reviewEnabled: true, capsuleActive: true, capsuleToolEnabled: true };
  const baseline = buildGuidanceText(manifests, options);
  const withEmptyDisabled = buildGuidanceText(offeredCapabilities(manifests, disabledTools("")), options);
  assert.equal(withEmptyDisabled, baseline);
});

test("P1 all 12 public research plugs: every managed-job engine plug withdraws when its engine tools are disabled, and non-engine plugs degrade without withdrawal", async () => {
  const manifests = await loadAllManifests();
  const byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));
  assert.equal(PUBLIC_12_PLUGS.length, 12);

  let checked = 0;
  let enginePlugCount = 0;
  let nonEnginePlugCount = 0;

  for (const id of PUBLIC_12_PLUGS) {
    const manifest = byId.get(id);
    assert.ok(manifest, `manifest ${id} must exist in packages/socket/capabilities`);
    const baseTools = (manifest.tools ?? []).map((/** @type {string} */ tool) => mcpToolBaseName(tool) ?? tool);
    const engineTools = baseTools.filter((/** @type {string} */ tool) => MCP_MANAGED_JOB_BASE_NAMES.includes(tool));

    if (engineTools.length > 0) {
      enginePlugCount += 1;
      const disabled = disabledTools(engineTools.join(","));
      const offered = offeredCapabilities(manifests, disabled);
      const ids = offered.map((candidate) => candidate.id);
      assert.equal(ids.includes(id), false, `disabling ${engineTools.join(",")} must withdraw ${id}`);
      for (const sibling of PUBLIC_12_PLUGS) {
        if (sibling === id) continue;
        const siblingManifest = byId.get(sibling);
        const siblingEngines = (siblingManifest?.tools ?? [])
          .map((/** @type {string} */ tool) => mcpToolBaseName(tool) ?? tool)
          .filter((/** @type {string} */ tool) => MCP_MANAGED_JOB_BASE_NAMES.includes(tool));
        const siblingAllEnginesOff = siblingEngines.length > 0 && siblingEngines.every((/** @type {string} */ tool) => disabled.has(tool));
        assert.equal(
          ids.includes(sibling),
          !siblingAllEnginesOff,
          `disabling ${engineTools.join(",")} should ${siblingAllEnginesOff ? "withdraw" : "keep"} ${sibling}`,
        );
      }
      const reason = capabilityWithdrawal(manifest, disabled);
      assert.ok(reason && reason.code === "required-tool-not-offered", `${id} reports required-tool-not-offered`);
      // Positive control for multi-engine plug (e.g. research-topic-selection): disabling only one of two engine tools degrades without withdrawing.
      if (engineTools.length > 1) {
        const partialDisabled = disabledTools(engineTools[0]);
        assert.equal(capabilityWithdrawal(manifest, partialDisabled), null, `${id} stays offered when one of its ${engineTools.length} engines remains`);
      }
    } else {
      nonEnginePlugCount += 1;
      assert.ok(baseTools.length > 0, `${id} declares at least one tool`);
      const disabled = disabledTools(baseTools[0]);
      const offered = offeredCapabilities(manifests, disabled);
      assert.equal(offered.some((candidate) => candidate.id === id), true, `disabling plain tool ${baseTools[0]} must not withdraw ${id}`);
      assert.equal(capabilityWithdrawal(manifest, disabled), null);
    }
    checked += 1;
  }

  assert.ok(checked >= 12, `expected >= 12 public plug checks, ran ${checked}`);
  assert.equal(enginePlugCount, 7, "all 7 public plugs declaring managed-job engine tools tested");
  assert.equal(nonEnginePlugCount, 5, "all 5 non-engine public plugs tested");
});

test("P1 module switches withdraw GEO and VCR capabilities (including vcr-matching) without affecting the 12 public research plugs", async () => {
  const manifests = await loadAllManifests();

  const noGeo = offeredCapabilities(manifests, disabledTools("geo_read")).map((m) => m.id);
  for (const id of ["geo-insight", "geo-strategy", "geo-content", "geo-proposal"]) {
    assert.equal(noGeo.includes(id), false, `${id} withdrawn when geo_read is disabled`);
  }
  for (const id of PUBLIC_12_PLUGS) assert.equal(noGeo.includes(id), true);

  const noVcr = offeredCapabilities(manifests, disabledTools("vcr_read")).map((m) => m.id);
  for (const id of ["vcr-protocol", "vcr-evidence", "vcr-analysis", "vcr-matching", "vcr-package"]) {
    assert.equal(noVcr.includes(id), false, `${id} withdrawn when vcr_read is disabled`);
  }
  for (const id of PUBLIC_12_PLUGS) assert.equal(noVcr.includes(id), true);
});

test("P4 claim tools register only when an offered capability declares clinical-evidence-matrix.json", async () => {
  const manifests = await loadAllManifests();
  const nonMatrix = manifests.filter((manifest) => !contractUsesClaimMatrix(manifest));
  assert.ok(nonMatrix.length >= 11);

  const ctxWithout = testHarness();
  ctxWithout.provide("evimedCapabilities", nonMatrix);
  await applyRunPolicy(ctxWithout, {
    maxSteps: 100,
    maxTokens: 100_000,
    maxChildrenTotal: 3,
    maxConcurrentChildren: 3,
    deliveryAttemptLimit: 2,
  });
  assert.equal(ctxWithout.toolNames().includes(SOCKET_TOOL_NAMES.claimUpsert), false);
  assert.equal(ctxWithout.toolNames().includes(SOCKET_TOOL_NAMES.renderReport), false);
  assert.equal(ctxWithout.toolNames().includes("evimed_plan"), true);

  // Positive control: adding a synthetic second plug that declares the claim matrix registers both tools without naming CES.
  const syntheticMatrixPlug = {
    ...nonMatrix[0],
    id: "synthetic-evidence-review",
    produces: [{
      contractKind: "clinical-evidence-report",
      outputs: [
        { path: "clinical-evidence-report.md", required: true },
        { path: "clinical-evidence-matrix.json", required: true },
      ],
      checks: ["requiredOutputsExist"],
    }],
  };
  const ctxWithSynthetic = testHarness();
  ctxWithSynthetic.provide("evimedCapabilities", [...nonMatrix, syntheticMatrixPlug]);
  await applyRunPolicy(ctxWithSynthetic, {
    maxSteps: 100,
    maxTokens: 100_000,
    maxChildrenTotal: 3,
    maxConcurrentChildren: 3,
    deliveryAttemptLimit: 2,
  });
  assert.equal(ctxWithSynthetic.toolNames().includes(SOCKET_TOOL_NAMES.claimUpsert), true);
  assert.equal(ctxWithSynthetic.toolNames().includes(SOCKET_TOOL_NAMES.renderReport), true);

  // Explicit empty capabilitiesDir also omits claim tools.
  const emptyDir = await mkdtemp(path.join(os.tmpdir(), "evimed-empty-caps-"));
  try {
    const ctxEmptyDir = testHarness();
    ctxEmptyDir.provide("fs", {
      listDir: async () => [],
      readText: async () => null,
      writeText: async () => {},
      resolve: async (/** @type {string} */ rel, /** @type {{ cwd: string }} */ { cwd }) => path.join(cwd, rel),
    });
    await writeFile(path.join(emptyDir, ".keep"), "");
    await applyRunPolicy(ctxEmptyDir, {
      guidanceEnabled: false,
      capabilitiesDir: emptyDir,
      maxSteps: 100,
      maxTokens: 100_000,
      maxChildrenTotal: 3,
      maxConcurrentChildren: 3,
      deliveryAttemptLimit: 2,
    });
    assert.equal(ctxEmptyDir.toolNames().includes(SOCKET_TOOL_NAMES.claimUpsert), false);
    assert.equal(ctxEmptyDir.toolNames().includes(SOCKET_TOOL_NAMES.renderReport), false);
  } finally {
    await rm(emptyDir, { recursive: true, force: true });
  }
});
