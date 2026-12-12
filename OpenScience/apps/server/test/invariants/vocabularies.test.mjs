// Closed vocabularies and total mappings (R-INV, INV-22 … INV-28): each mapping read from the code on both sides,
// checked total with no dangling member either way. Exhaustive over the finite sets.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import "./webAlias.mjs";
import {
  KERNEL_MOUNTED_TOOL_NAMES, MCP_MANAGED_JOB_BASE_NAMES, MCP_TOOL_BASE_NAMES, MCP_TOOL_PREFIX, MOUNTED_TOOL_NAMES,
  PATIENT_MATCHING_TOOL_NAMES, SOCKET_TOOL_NAME_LIST,
} from "../../../../packages/domain/src/toolNames.mjs";
import { CONTRACT_VALIDATOR_KINDS } from "../../../../packages/domain/src/contractRegistry.mjs";
import { ALL_ERROR_CODES, errorCodeAudience, errorCodeOutcome, runStatusWord } from "../../../../packages/domain/src/errorCodes.mjs";

const OPEN_SCIENCE = path.resolve(import.meta.dirname, "../../../..");
const at = (/** @type {string[]} */ ...parts) => path.join(OPEN_SCIENCE, ...parts);

/** The research server's own registry, asked of the server (the same module DSH mounts). */
function serverToolNames() {
  const result = spawnSync("python3", ["-c", "import sys,json; sys.path.insert(0,'.'); import server; print(json.dumps([t['name'] for t in server.TOOL_DEFINITIONS]))"],
    { cwd: at("runtime/mcp/evimed-research"), encoding: "utf8", timeout: 120_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(result.status, 0, result.stderr);
  return /** @type {string[]} */ (JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "[]"));
}

/** Every capability manifest: id, visibility, tools and contract kinds (the YAML read by its own fields). */
async function capabilities() {
  const root = at("capabilities");
  const out = [];
  for (const id of (await readdir(root)).sort()) {
    const text = await readFile(path.join(root, id, "capability.yaml"), "utf8").catch(() => null);
    if (text == null) continue;
    const block = (/** @type {string} */ key) => {
      const match = text.match(new RegExp(`^${key}:\\n((?:- .*\\n|  .*\\n|#.*\\n)*)`, "m"));
      return match ? [...match[1].matchAll(/^- (\S+)\s*$/gm)].map((item) => item[1]) : [];
    };
    out.push({
      id,
      declaredId: text.match(/^id:\s*(\S+)/m)?.[1],
      visibility: text.match(/^visibility:\s*(\S+)/m)?.[1] ?? "public",
      tools: block("tools"),
      contractKinds: [...text.matchAll(/contractKind:\s*(\S+)/g)].map((item) => item[1]),
    });
  }
  return out;
}

test("INV-22 the domain's MCP tool list is exactly the server's registry (both directions)", () => {
  const registered = serverToolNames();
  assert.ok(registered.length > 0, "the server registered nothing: a vacuous comparison");
  assert.deepEqual(registered.filter((name) => !MCP_TOOL_BASE_NAMES.includes(name)), [], "registered by the server, unknown to the domain");
  assert.deepEqual(MCP_TOOL_BASE_NAMES.filter((name) => !registered.includes(name)), [], "named by the domain, not registered by the server");
  assert.equal(new Set(registered).size, registered.length, "the server registers a name twice");
});

test("INV-23 every tool a capability grants exists: an MCP tool the server registers, or a mounted, socket or patient-matching tool", async () => {
  const registered = new Set(serverToolNames());
  const known = new Set([...SOCKET_TOOL_NAME_LIST, ...KERNEL_MOUNTED_TOOL_NAMES, ...MOUNTED_TOOL_NAMES, ...PATIENT_MATCHING_TOOL_NAMES]);
  const dangling = [];
  let grants = 0;
  for (const capability of await capabilities()) {
    for (const tool of capability.tools) {
      grants += 1;
      if (tool.startsWith(MCP_TOOL_PREFIX) ? !registered.has(tool.slice(MCP_TOOL_PREFIX.length)) : !known.has(tool)) dangling.push(`${capability.id}: ${tool}`);
    }
  }
  assert.ok(grants > 50, `only ${grants} grants read: the manifest reader is broken`);
  assert.deepEqual(dangling, []);
});

test("INV-24 capability ids, the generated contract table and the contract validators agree (total, no dangling member)", async () => {
  const manifests = await capabilities();
  const table = JSON.parse(await readFile(at("packages/domain/src/capability-contracts.json"), "utf8")).capabilities;
  assert.deepEqual(manifests.filter((item) => item.declaredId !== item.id).map((item) => item.id), [], "a manifest whose id is not its directory");
  assert.deepEqual(manifests.map((item) => item.id).sort(), table.map((/** @type {any} */ row) => row.id).sort(), "capabilities and capability-contracts.json differ");
  for (const manifest of manifests) {
    const row = table.find((/** @type {any} */ item) => item.id === manifest.id);
    assert.deepEqual([...manifest.contractKinds].sort(), [...row.contractKinds].sort(), `${manifest.id}: manifest and generated table disagree`);
    assert.ok(manifest.contractKinds.length > 0, `${manifest.id} produces nothing a gate can check`);
    for (const kind of manifest.contractKinds) assert.ok(CONTRACT_VALIDATOR_KINDS.includes(kind), `${manifest.id}: ${kind} has no validator`);
  }
});

test("INV-25 every public capability has a card and every card is a public capability", async () => {
  const manifests = await capabilities();
  const display = JSON.parse(await readFile(at("packages/domain/src/capability-display.json"), "utf8")).capabilities;
  const publicIds = manifests.filter((item) => item.visibility !== "internal").map((item) => item.id).sort();
  assert.ok(publicIds.length > 10);
  assert.deepEqual(Object.keys(display).sort(), publicIds);
});

test("INV-26 every specialist engine the adapter serves has its managed-job tool, and every managed-job tool has an engine", async () => {
  const service = await readFile(at("deploy/specialist-adapter/evimed_specialist_adapter/service.py"), "utf8");
  const specs = service.slice(service.indexOf("SPECS: dict"), service.indexOf("\n}\n", service.indexOf("SPECS: dict")));
  const kinds = [...specs.matchAll(/^ {4}"([a-z-]+)": \{/gm)].map((match) => match[1]);
  assert.ok(kinds.length >= 4, `read ${kinds.length} adapter kinds`);
  const engineTools = kinds.map((kind) => kind.replaceAll("-", "_"));
  // MetaAgent is the one managed job that is not behind the adapter: it is the MCP server's own (`meta_agent.py`).
  const metaRunsInMcp = (await readFile(at("runtime/mcp/evimed-research/meta_agent.py"), "utf8")).length > 0;
  assert.deepEqual(engineTools.filter((name) => !MCP_MANAGED_JOB_BASE_NAMES.includes(name)), [], "an adapter engine no tool starts");
  assert.deepEqual(MCP_MANAGED_JOB_BASE_NAMES.filter((name) => !engineTools.includes(name) && !(name === "meta_analysis" && metaRunsInMcp)), [], "a managed-job tool with no engine");
});

test("INV-27 every error code the run ledger can write is registered, has an outcome class and an audience", async () => {
  const source = await readFile(at("apps/server/src/agentRuns.mjs"), "utf8");
  const written = new Set([...source.matchAll(/errorCode: "([a-z][a-z0-9_.-]*)"/g), ...source.matchAll(/errorCode = "([a-z][a-z0-9_.-]*)"/g),
    ...source.matchAll(/repairNotRunCode = "([a-z][a-z0-9_.-]*)"/g)].map((match) => match[1]));
  assert.ok(written.size > 15, `read ${written.size} codes`);
  const unregistered = [...written].filter((code) => !ALL_ERROR_CODES.includes(code));
  assert.deepEqual(unregistered, [], "written by agentRuns.mjs, absent from ALL_ERROR_CODES");
  const unclassified = [...written].filter((code) => errorCodeOutcome(code) == null || errorCodeOutcome(code) === "unknown" || errorCodeAudience(code) == null);
  assert.deepEqual(unclassified, [], "a written code with no outcome class or audience");
});

test("INV-28 every run status the server writes has a web presentation, and the run card and the inbox name a run by the same word", async () => {
  const { runState, RUN_STATE_LABEL } = await import("../../../web/src/lib/runPresentation.ts");
  const statuses = ["running", "succeeded", "failed", "canceled"];
  const codes = [null, "runtime_stopped", "runtime_canceled", "specialist_required_output_missing"];
  const verifications = [null, "verified", "unverified", "unchecked"];
  const phases = [undefined, "accepted", "degraded", "running"];
  const claimSummaries = [undefined, { total: 0, unverified: 0 }, { total: 3, unverified: 0 }, { total: 3, unverified: 2 }];
  const disagreements = [];
  let records = 0;
  for (const status of statuses) for (const errorCode of codes) for (const verification of verifications) for (const phase of phases) for (const claimSummary of claimSummaries) {
    const run = { id: "r", status, errorCode, verification, phase, claimSummary };
    const card = runState(/** @type {any} */ (run));
    records += 1;
    assert.ok(card.key in RUN_STATE_LABEL && card.label, `no presentation for ${JSON.stringify(run)}`);
    const inbox = runStatusWord(run);
    if (card.key !== inbox.key) disagreements.push(`${JSON.stringify(run)} → card ${card.key} / inbox ${inbox.key}`);
  }
  assert.equal(records, 4 * 4 * 4 * 4 * 4);
  assert.deepEqual(disagreements.slice(0, 5), [], `${disagreements.length} records read differently on the run card (apps/web runState) and in the inbox (domain runStatusWord)`);
});
