/**
 * Engine registry parity guard + plug-contract domain predicate tests
 * (Wave 2 Lane 1 P2 + P3).
 *
 * Ensures the 6 managed-job engines stay in lockstep across domain, control
 * plane, judge gateway, metering, and MCP Python specs without introducing a
 * code-generating framework.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  EVIDENCE_MATRIX_OUTPUT,
  GEO_CAPABILITY_IDS,
  MCP_MANAGED_JOB_BASE_NAMES,
  REFERENCE_PRICE_LIST,
  VCR_CAPABILITIES,
  capabilityWithdrawal,
  contractUsesClaimMatrix,
  moduleOfCapability,
} from "@evimed/domain";

const REPO_OPEN_SCIENCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Load a server module dynamically so `@evimed/domain`'s `tsc` graph stays package-scoped. @param {string} rel */
const loadServerModule = (rel) => import(pathToFileURL(path.join(REPO_OPEN_SCIENCE, rel)).href);

/** Map managed-job MCP tool base names to the engine-kind spelling used by metering & usage reporting. */
const TOOL_TO_ENGINE_KIND = Object.freeze({
  meta_analysis: "meta-analysis",
  mendelian_randomization: "mendelian-randomization",
  bibliometric_analysis: "bibliometric-analysis",
  research_topic_selection: "research-topic-selection",
  peer_review: "peer-review",
  drug_safety_analysis: "drug-safety-analysis",
});

test("P3 engine parity: MCP_MANAGED_JOB_BASE_NAMES, ENGINE_TOOL_ADAPTER_KEYS, ENGINE_KINDS, metering, judgeGateway, and specialist_jobs.SPECS stay equal", async () => {
  const { ENGINE_TOOL_ADAPTER_KEYS } = await loadServerModule("apps/server/src/deploymentComposition.mjs");
  const { ENGINE_KINDS } = await loadServerModule("apps/server/src/engineUsage.mjs");
  assert.ok(MCP_MANAGED_JOB_BASE_NAMES.length === 6, "expected 6 managed-job engine tools");

  // 1. Domain tool list === server adapter-key map.
  assert.deepEqual(
    Object.keys(ENGINE_TOOL_ADAPTER_KEYS).sort(),
    [...MCP_MANAGED_JOB_BASE_NAMES].sort(),
    "ENGINE_TOOL_ADAPTER_KEYS must match MCP_MANAGED_JOB_BASE_NAMES",
  );

  // 2. Derived engine kinds === ENGINE_KINDS === metering.specialistJob keys.
  const expectedKinds = MCP_MANAGED_JOB_BASE_NAMES.map((tool) => /** @type {Record<string, string>} */ (TOOL_TO_ENGINE_KIND)[tool]).sort();
  assert.deepEqual([...ENGINE_KINDS].sort(), expectedKinds, "ENGINE_KINDS must match managed-job engines");
  assert.deepEqual(
    Object.keys(REFERENCE_PRICE_LIST.specialistJob).sort(),
    expectedKinds,
    "REFERENCE_PRICE_LIST.specialistJob must match ENGINE_KINDS",
  );

  // 3. judgeGateway allowed values ⊆ ENGINE_KINDS.
  const judgeSource = await readFile(path.join(REPO_OPEN_SCIENCE, "apps/server/src/judgeGateway.mjs"), "utf8");
  const allowedBlock = /const allowed = \{([\s\S]*?)\};/.exec(judgeSource);
  assert.ok(allowedBlock, "judgeGateway.mjs must define allowed map");
  const judgeKinds = [...new Set([...allowedBlock[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]))].filter((k) => !/^J\d+$/.test(k) && !["meta-evidence-role", "peer-review-checklist"].includes(k));
  assert.ok(judgeKinds.length >= 5, `expected >= 5 judge engine kinds, found ${judgeKinds.length}`);
  for (const kind of judgeKinds) {
    assert.ok(ENGINE_KINDS.includes(kind), `judgeGateway allowed kind "${kind}" must be in ENGINE_KINDS`);
  }

  // 4. Python MCP specialist_jobs.SPECS keys ∪ {meta_analysis} === MCP_MANAGED_JOB_BASE_NAMES.
  const specsPath = path.join(REPO_OPEN_SCIENCE, "runtime/mcp/evimed-research/specialist_jobs.py");
  const rawKeys = execFileSync("python3", [
    "-c",
    "import ast, json, sys; tree = ast.parse(open(sys.argv[1]).read()); specs = next(n.value for n in tree.body if isinstance(n, ast.Assign) and any(getattr(t, 'id', None) == 'SPECS' for t in n.targets)); print(json.dumps([k.value for k in specs.keys]))",
    specsPath,
  ], { encoding: "utf8" });
  const pythonSpecTools = JSON.parse(rawKeys);
  assert.ok(Array.isArray(pythonSpecTools) && pythonSpecTools.length >= 5, "specialist_jobs.SPECS must be non-empty");
  assert.deepEqual(
    [...new Set([...pythonSpecTools, "meta_analysis"])].sort(),
    [...MCP_MANAGED_JOB_BASE_NAMES].sort(),
    "specialist_jobs.SPECS ∪ {meta_analysis} must equal MCP_MANAGED_JOB_BASE_NAMES",
  );
});

test("P2 parity & derivation: RESULT_ORIGINALITY_BY_CAPABILITY keys exist in capabilities/, and resultAiSteps derives from contractUsesClaimMatrix", async () => {
  const { RESULT_ORIGINALITY_BY_CAPABILITY, resultAiSteps } = await loadServerModule("apps/server/src/evidenceCardFromResult.mjs");
  const capDir = path.join(REPO_OPEN_SCIENCE, "capabilities");
  const deployedIds = new Set((await readdir(capDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name));
  assert.ok(deployedIds.size >= 24);
  for (const key of Object.keys(RESULT_ORIGINALITY_BY_CAPABILITY)) {
    assert.ok(deployedIds.has(key), `RESULT_ORIGINALITY_BY_CAPABILITY key "${key}" must exist in capabilities/`);
  }

  // Positive control 1: CES manifest shape (`produces`).
  const cesManifest = {
    id: "clinical-evidence-synthesis",
    produces: [{ contractKind: "clinical-evidence-report", outputs: [{ path: EVIDENCE_MATRIX_OUTPUT, required: true }] }],
  };
  assert.equal(contractUsesClaimMatrix(cesManifest), true);
  assert.deepEqual(resultAiSteps(cesManifest), ["search", "screen", "extract", "synthesize"]);

  // Positive control 2: synthetic second plug using server registry shape (`outputs`).
  const syntheticPlug = {
    id: "custom-evidence-synthesis",
    outputs: [{ path: "report.md", required: true }, { path: EVIDENCE_MATRIX_OUTPUT, required: true }],
  };
  assert.equal(contractUsesClaimMatrix(syntheticPlug), true);
  assert.deepEqual(resultAiSteps(syntheticPlug), ["search", "screen", "extract", "synthesize"]);

  // Counterexamples: non-matrix plugs and null never inherit CES's AI steps.
  const metaPlug = {
    id: "meta-analysis",
    produces: [{ contractKind: "meta-analysis-report", outputs: [{ path: "meta-analysis-report.md", required: true }] }],
  };
  assert.equal(contractUsesClaimMatrix(metaPlug), false);
  assert.deepEqual(resultAiSteps(metaPlug), []);
  assert.deepEqual(resultAiSteps(null), []);
});

test("domain moduleOfCapability and capabilityWithdrawal cover GEO, VCR, and managed-job engines consistently", () => {
  for (const id of GEO_CAPABILITY_IDS) assert.equal(moduleOfCapability(id), "geo");
  for (const id of VCR_CAPABILITIES) assert.equal(moduleOfCapability(id), "vcr");
  assert.equal(moduleOfCapability("meta-analysis"), null);

  assert.equal(
    capabilityWithdrawal({ id: "vcr-matching", tools: ["match_context"] }, new Set(["vcr_read"]))?.code,
    "module-off",
  );
  assert.equal(
    capabilityWithdrawal(
      { id: "meta-analysis", tools: ["mcp__evimed__meta_analysis"] },
      new Map([["meta_analysis", { why: "engine-not-configured" }]]),
    )?.code,
    "engine-not-configured",
  );
  assert.equal(
    capabilityWithdrawal(
      { id: "statistical-analysis", tools: ["mcp__evimed__research_calculate"] },
      new Map([["research_calculate", { why: "result-engine-missing" }]]),
    ),
    null,
  );
});
