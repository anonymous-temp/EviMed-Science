import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { MCP_TOOL_BASE_NAMES, PATIENT_MATCHING_TOOL_NAMES, validateCapabilityManifest } from "@evimed/domain";

const idPattern = /^[a-z0-9][a-z0-9-]{1,62}$/;
// The server publishes bare names; a kernel adds its own prefix when it
// shows them to the model. A manifest names the tool, not the presentation.
const toolPattern = /^[a-z][a-z0-9_]{1,95}$/;
const inputPattern = /^[a-z][A-Za-z0-9]{0,63}$/;
const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const manifestFileName = "agent.yaml";
const capabilityManifestFileName = "capability.yaml";
const skillFileName = "SKILL.md";
const maxManifestBytes = 128 * 1024;
const maxSkillBytes = 1024 * 1024;

const publicManifestFields = Object.freeze([
  "id",
  "version",
  "title",
  "category",
  "description",
  "skill",
  "companionSkills",
  "estimatedMinutes",
  "starterPrompts",
  "requiredInputs",
  "optionalInputs",
  "requiredTools",
  "optionalTools",
  "dataSources",
  "outputs",
  "completionChecks",
  "visibility",
]);
const optionalManifestFields = new Set(["companionSkills", "visibility"]);

/**
 * The research tools an agent package may declare.
 *
 * Derived from `@evimed/domain` rather than copied. The copy that used to live
 * here is how the two drifted: the MCP server published names with an `evimed_`
 * prefix, the vocabulary defined them without one, and this list agreed with
 * the server — so a manifest could name a tool that the model would never see
 * under the new kernel and nothing anywhere said so.
 *
 * `health` is excluded because it is an operator probe, not something an agent
 * asks for.
 */
export const EVIMED_AGENT_TOOL_IDS = new Set([...MCP_TOOL_BASE_NAMES.filter((name) => name !== "health"), ...PATIENT_MATCHING_TOOL_NAMES]);

export const EVIMED_AGENT_DATA_SOURCES = new Set([
  "faers",
  "jader",
  "meddra",
  "drug-labels",
  "literature",
  "guidelines",
  "clinical-trials",
  "internal-evidence",
  "uploaded-files",
  "metaagent",
  "opengwas",
  "gwas-catalog",
  "local-gwas",
  "bibliometric-records",
  "reporting-guidelines",
  "answering-engines",
  "funding-calls",
  // The public NCBI Gene Expression Omnibus (a series matrix and its platform annotation), not the pharma GEO module.
  "ncbi-gene-expression-omnibus",
]);

export const EVIMED_AGENT_COMPLETION_CHECKS = new Set([
  "requiredOutputsExist",
  "citationsResolvable",
  "citationIntegrity",
  "citedSourcesRecorded",
  "evidenceClaimsTraceable",
  "skillsLoaded",
]);

/** @returns {Error & Record<string, any>} An Error carrying the extra fields its
 *  callers read; a bare Error type rejects every one of them. */
function registryError(message, code = "agent_package_invalid") {
  /** @type {Error & Record<string, any>} */
  const error = new Error(message);
  error.code = code;
  return error;
}

function expectPlainObject(value, label) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw registryError(`${label} must be a mapping.`);
  }
  return value;
}

function expectString(value, label, { min = 1, max = 512 } = {}) {
  if (typeof value !== "string" || value !== value.trim() || value.length < min || value.length > max) {
    throw registryError(`${label} must be a trimmed string between ${min} and ${max} characters.`);
  }
  if (value.includes("\0")) throw registryError(`${label} contains an invalid null byte.`);
  return value;
}

function expectInteger(value, label, { min, max }) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw registryError(`${label} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function expectUniqueStringArray(value, label, { min = 1, max = 64 } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw registryError(`${label} must contain between ${min} and ${max} entries.`);
  }
  const items = value.map((item, index) => expectString(item, `${label}[${index}]`, { max: 512 }));
  if (new Set(items).size !== items.length) throw registryError(`${label} must not contain duplicates.`);
  return items;
}

function expectInputIdentifiers(value, label) {
  const inputs = expectUniqueStringArray(value, label, { min: 0, max: 64 });
  for (const input of inputs) {
    if (!inputPattern.test(input)) throw registryError(`${label} contains invalid input identifier "${input}".`);
  }
  return inputs;
}

function validateOutputPath(value, index) {
  const label = `output path at index ${index}`;
  const outputPath = expectString(value, label, { max: 512 });
  const normalized = path.posix.normalize(outputPath);
  if (
    outputPath.includes("\\") ||
    path.posix.isAbsolute(outputPath) ||
    normalized !== outputPath ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    throw registryError(`${label} must be a normalized relative POSIX path.`);
  }
  return outputPath;
}

function validateTools(value, label, agentId, allowedToolIds, { min }) {
  const tools = expectUniqueStringArray(value, label, { min, max: 64 });
  for (const tool of tools) {
    if (!toolPattern.test(tool) || !allowedToolIds.has(tool)) {
      throw registryError(`Unknown tool "${tool}" declared by agent "${agentId}".`);
    }
  }
  return tools;
}

function validateEstimate(value) {
  if (!Array.isArray(value) || value.length !== 2) {
    throw registryError("estimatedMinutes must be a two-item [minimum, maximum] tuple.");
  }
  const minimum = expectInteger(value[0], "estimatedMinutes minimum", { min: 1, max: 480 });
  const maximum = expectInteger(value[1], "estimatedMinutes maximum", { min: 1, max: 480 });
  if (minimum > maximum) throw registryError("estimatedMinutes minimum must not exceed maximum.");
  return [minimum, maximum];
}

function validateOutputs(value, { requireDeliverable = true } = {}) {
  const minimum = requireDeliverable ? 1 : 0;
  if (!Array.isArray(value) || value.length < minimum || value.length > 64) {
    throw registryError(`outputs must contain between ${minimum} and 64 entries.`);
  }
  const paths = new Set();
  return value.map((rawOutput, index) => {
    const output = expectPlainObject(rawOutput, `output at index ${index}`);
    const unknownFields = Object.keys(output).filter((field) => !["path", "required", "role"].includes(field));
    if (unknownFields.length > 0) throw registryError(`output at index ${index} contains unknown field(s): ${unknownFields.join(", ")}.`);
    if (!Object.hasOwn(output, "path") || !Object.hasOwn(output, "required")) {
      throw registryError(`output at index ${index} requires path and required fields.`);
    }
    const outputPath = validateOutputPath(output.path, index);
    if (paths.has(outputPath)) throw registryError(`outputs must not contain duplicate output path "${outputPath}".`);
    paths.add(outputPath);
    if (typeof output.required !== "boolean") throw registryError(`output at index ${index} required must be boolean.`);
    return Object.freeze({ path: outputPath, required: output.required, ...(output.role ? { role: output.role } : {}) });
  });
}

function validateManifest(value, directoryName, allowedToolIds, allowedDataSources, allowedCompletionChecks, { nativeCapability = false } = {}) {
  const manifest = expectPlainObject(value, "agent.yaml");
  const unknownFields = Object.keys(manifest).filter((field) => !publicManifestFields.includes(field));
  if (unknownFields.length > 0) {
    throw registryError(`agent.yaml contains unknown field(s): ${unknownFields.sort().join(", ")}.`);
  }
  const missingFields = publicManifestFields.filter(
    (field) => !optionalManifestFields.has(field) && !Object.hasOwn(manifest, field),
  );
  if (missingFields.length > 0) {
    throw registryError(`agent.yaml is missing field(s): ${missingFields.join(", ")}.`);
  }

  const id = expectString(manifest.id, "agent id", { max: 63 });
  if (manifest.visibility != null && !["public", "internal"].includes(manifest.visibility)) throw registryError("visibility must be public or internal.");
  if (!idPattern.test(id)) throw registryError(`Invalid agent id "${id}".`);
  const version = expectString(manifest.version, "version", { max: 128 });
  if (!semverPattern.test(version)) throw registryError(`version "${version}" must be semantic versioning.`);
  const skill = expectString(manifest.skill, "skill", { max: 63 });
  if (!idPattern.test(skill)) throw registryError(`Invalid skill id "${skill}".`);
  if (skill !== directoryName) {
    throw registryError(`Manifest skill "${skill}" must match package directory "${directoryName}".`);
  }
  const companionSkills = expectUniqueStringArray(
    manifest.companionSkills ?? [],
    "companionSkills",
    { min: 0, max: 16 },
  );
  for (const companionSkill of companionSkills) {
    if (!idPattern.test(companionSkill)) {
      throw registryError(`Invalid companion skill id "${companionSkill}".`);
    }
    if (companionSkill === skill) {
      throw registryError("companionSkills must not repeat the package skill.");
    }
  }
  const requiredInputs = expectInputIdentifiers(manifest.requiredInputs, "requiredInputs");
  const optionalInputs = expectInputIdentifiers(manifest.optionalInputs, "optionalInputs");
  const overlappingInputs = requiredInputs.filter((input) => optionalInputs.includes(input));
  if (overlappingInputs.length > 0) {
    throw registryError(`requiredInputs and optionalInputs overlap: ${overlappingInputs.join(", ")}.`);
  }
  // A validated capability always receives the native read/write/submit tools.
  // Its external-MCP requirements may honestly be empty; legacy packages keep
  // their existing minimum, and every declared external tool is still checked.
  // So may an answer-mode package's (no `requiredOutputsExist`): the default
  // conversation writes an e-mail or a script with the kernel's own tools, and
  // a research tool it "requires" would be a statement that every conversation
  // is research.
  const answerMode = Array.isArray(manifest.completionChecks) && !manifest.completionChecks.includes("requiredOutputsExist");
  const requiredTools = validateTools(manifest.requiredTools, "requiredTools", id, allowedToolIds, { min: nativeCapability || answerMode ? 0 : 1 });
  const optionalTools = validateTools(manifest.optionalTools, "optionalTools", id, allowedToolIds, { min: 0 });
  const overlappingTools = requiredTools.filter((tool) => optionalTools.includes(tool));
  if (overlappingTools.length > 0) {
    throw registryError(`requiredTools and optionalTools overlap: ${overlappingTools.join(", ")}.`);
  }
  const dataSources = expectUniqueStringArray(manifest.dataSources, "dataSources");
  for (const dataSource of dataSources) {
    if (!allowedDataSources.has(dataSource)) throw registryError(`Unknown data source "${dataSource}" declared by agent "${id}".`);
  }
  const completionChecks = expectUniqueStringArray(manifest.completionChecks, "completionChecks");
  for (const check of completionChecks) {
    if (!allowedCompletionChecks.has(check)) throw registryError(`Unknown completion check "${check}" declared by agent "${id}".`);
  }
  // File-delivery contracts must declare at least one required deliverable;
  // answer-mode contracts (no requiredOutputsExist check) may legitimately
  // declare zero file outputs because their deliverable is the reply itself.
  const requiresDeliverable = completionChecks.includes("requiredOutputsExist");
  const outputs = Object.freeze(validateOutputs(manifest.outputs, { requireDeliverable: requiresDeliverable }));
  if (requiresDeliverable && !outputs.some((output) => output.required)) {
    throw registryError(`Agent "${id}" declares requiredOutputsExist but no required output.`);
  }

  return Object.freeze({
    id,
    ...(manifest.visibility === "internal" ? { visibility: "internal" } : {}),
    version,
    title: expectString(manifest.title, "title", { max: 128 }),
    category: expectString(manifest.category, "category", { max: 96 }),
    description: expectString(manifest.description, "description", { max: 512 }),
    skill,
    companionSkills: Object.freeze(companionSkills),
    estimatedMinutes: Object.freeze(validateEstimate(manifest.estimatedMinutes)),
    starterPrompts: Object.freeze(expectUniqueStringArray(manifest.starterPrompts, "starterPrompts", { min: 1, max: 16 })),
    requiredInputs: Object.freeze(requiredInputs),
    optionalInputs: Object.freeze(optionalInputs),
    requiredTools: Object.freeze(requiredTools),
    optionalTools: Object.freeze(optionalTools),
    dataSources: Object.freeze(dataSources),
    outputs,
    completionChecks: Object.freeze(completionChecks),
    runtimeAgent: `evimed-${id}`,
  });
}

async function readRegularFileNoFollow(file, label, maxBytes) {
  let handle;
  try {
    handle = await fsp.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) throw registryError(`${label} must be a regular file.`);
    if (stat.size > maxBytes) throw registryError(`${label} exceeds its size limit.`);
    return await handle.readFile("utf8");
  } catch (error) {
    if (error?.code === "ENOENT") throw registryError(`${label} is missing.`, "agent_package_missing_file");
    if (error?.code === "ELOOP") throw registryError(`${label} must not be a symlink.`, "agent_package_symlink");
    throw error;
  } finally {
    await handle?.close();
  }
}

async function assertDirectoryNoFollow(directory, label) {
  let stat;
  try {
    stat = await fsp.lstat(directory);
  } catch (error) {
    if (error?.code === "ENOENT") throw registryError(`${label} is missing.`, "agent_package_root_missing");
    throw error;
  }
  if (stat.isSymbolicLink()) throw registryError(`${label} must not be a symlink.`, "agent_package_symlink");
  if (!stat.isDirectory()) throw registryError(`${label} must be a directory.`);
}

function parseYaml(text, label) {
  try {
    return parse(text, { maxAliasCount: 0, uniqueKeys: true });
  } catch (error) {
    throw registryError(`${label} is not valid YAML: ${error.message}`);
  }
}

function parseSkillName(text, label) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) throw registryError(`${label} must start with YAML frontmatter.`);
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) throw registryError(`${label} has unterminated YAML frontmatter.`);
  const frontmatter = expectPlainObject(parseYaml(normalized.slice(4, end), `${label} frontmatter`), `${label} frontmatter`);
  return expectString(frontmatter.name, `${label} frontmatter name`, { max: 63 });
}

/**
 * What a capability owes for each contract kind it produces: the files and the
 * checks of that `produces` entry. The manifest's own `outputs` is the union of
 * every entry (a duplicate path is refused there), which is right for a
 * capability asked for everything and wrong for a run sent for one product.
 * @param {Record<string, any>} source a validated capability manifest: `produces` is `{ contractKind, outputs: { path, required }[], checks }[]`
 */
function productsOf(source) {
  return Object.freeze(/** @type {Array<Record<string, any>>} */ (source.produces).map((product) => Object.freeze({
    contractKind: product.contractKind,
    outputs: Object.freeze(/** @type {Array<Record<string, any>>} */ (product.outputs).map((output) => Object.freeze({ path: String(output.path), required: output.required === true, ...(output.role ? { role: output.role } : {}) }))),
    completionChecks: Object.freeze([.../** @type {string[]} */ (product.checks)]),
  })));
}

/**
 * The capability as a run dispatched for some of its products is held to it:
 * the manifest with `outputs` and `completionChecks` narrowed to those
 * products, in the capability's own order. Null where there is nothing to
 * narrow — one product, none named, none of the names this capability's, or
 * every product named — so the caller holds the run to the whole manifest.
 * @param {{ manifest: Record<string, any>, products?: ReturnType<typeof productsOf> | null }} entry
 * @param {readonly string[] | null | undefined} kinds
 */
function scopedManifest(entry, kinds) {
  const products = entry.products ?? [];
  if (products.length < 2 || !Array.isArray(kinds) || kinds.length === 0) return null;
  const named = products.filter((product) => kinds.includes(product.contractKind));
  if (named.length === 0 || named.length === products.length) return null;
  /** @type {Map<string, { path: string, required: boolean }>} */
  const outputs = new Map();
  for (const product of named) {
    for (const output of product.outputs) {
      const seen = outputs.get(output.path);
      outputs.set(output.path, seen ? { path: output.path, required: seen.required || output.required } : output);
    }
  }
  return Object.freeze({
    ...entry.manifest,
    outputs: Object.freeze([...outputs.values()].map((output) => Object.freeze({ ...output }))),
    completionChecks: Object.freeze([...new Set(named.flatMap((product) => product.completionChecks))]),
  });
}

class AgentRegistry {
  #publicAgents;
  #packagesById;
  /** @type {Map<string, Readonly<Record<string, any>>>} the scoped views already built, by capability and products */
  #scoped = new Map();

  constructor(packages) {
    const sorted = [...packages].sort((left, right) => left.manifest.id.localeCompare(right.manifest.id, "en"));
    this.#publicAgents = Object.freeze(sorted.map((entry) => entry.manifest));
    this.#packagesById = new Map(sorted.map((entry) => [entry.manifest.id, Object.freeze(entry)]));
  }

  list({ includeInternal = false } = {}) {
    return this.#publicAgents.filter(agent => includeInternal || agent.visibility !== "internal");
  }

  /**
   * A capability's manifest. With `products` — the contract kinds a run was
   * dispatched for — a capability that produces several is answered narrowed
   * to those: a run for one product is held to that product's files and
   * checks, not to everything the capability can produce (the live acceptance
   * of 2026-10-03: a retry for the patients alone was marked unverified for a
   * comparability table it was never asked for). Everything else about the
   * manifest is the same object's.
   * @param {string} id @param {{ products?: readonly string[] | null }} [options]
   */
  get(id, { products = null } = {}) {
    const entry = this.#packagesById.get(id);
    if (!entry) return null;
    if (!Array.isArray(products) || products.length === 0) return entry.manifest;
    const key = `${id}\u0000${[...products].sort().join("\u0000")}`;
    if (!this.#scoped.has(key)) {
      const view = scopedManifest(entry, products);
      if (view) this.#scoped.set(key, view);
      else return entry.manifest;
    }
    return this.#scoped.get(key) ?? entry.manifest;
  }

  getPackage(id) {
    return this.#packagesById.get(id) ?? null;
  }
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {Record<string, any>} options0
 */
export async function loadAgentRegistry({
  packageDirs,
  capabilityDirs = [],
  capabilitySkillsDir = "",
  allowedToolIds = EVIMED_AGENT_TOOL_IDS,
  allowedDataSources = EVIMED_AGENT_DATA_SOURCES,
  allowedCompletionChecks = EVIMED_AGENT_COMPLETION_CHECKS,
} = {}) {
  if (!Array.isArray(packageDirs) || packageDirs.length === 0) {
    throw registryError("At least one agent package root is required.", "agent_package_config_invalid");
  }
  const toolIds = new Set(allowedToolIds);
  const dataSources = new Set(allowedDataSources);
  const completionChecks = new Set(allowedCompletionChecks);
  const packages = [];
  const ids = new Set();

  for (const packageRoot of packageDirs) {
    if (typeof packageRoot !== "string" || !path.isAbsolute(packageRoot)) {
      throw registryError("Agent package roots must be absolute paths.", "agent_package_config_invalid");
    }
    await assertDirectoryNoFollow(packageRoot, `Agent package root "${packageRoot}"`);
    const entries = await fsp.readdir(packageRoot, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name, "en"));

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isSymbolicLink()) {
        throw registryError(`Agent package "${entry.name}" must not be a symlink.`, "agent_package_symlink");
      }
      if (!entry.isDirectory()) continue;
      const packageDir = path.join(packageRoot, entry.name);
      await assertDirectoryNoFollow(packageDir, `Agent package "${entry.name}"`);
      const manifestPath = path.join(packageDir, manifestFileName);
      const skillPath = path.join(packageDir, skillFileName);
      const manifestText = await readRegularFileNoFollow(manifestPath, `${entry.name}/${manifestFileName}`, maxManifestBytes);
      const skillText = await readRegularFileNoFollow(skillPath, `${entry.name}/${skillFileName}`, maxSkillBytes);
      const manifest = validateManifest(
        parseYaml(manifestText, `${entry.name}/${manifestFileName}`),
        entry.name,
        toolIds,
        dataSources,
        completionChecks,
      );
      const skillName = parseSkillName(skillText, `${entry.name}/${skillFileName}`);
      if (skillName !== manifest.skill) {
        throw registryError(`${entry.name}/${skillFileName} frontmatter name must be "${manifest.skill}".`);
      }
      if (ids.has(manifest.id)) throw registryError(`Duplicate agent id "${manifest.id}".`);
      ids.add(manifest.id);
      packages.push({ manifest, packageDir, manifestPath, skillPath, skillText });
    }
  }

  if (!Array.isArray(capabilityDirs)) throw registryError("Capability roots must be an array.", "agent_package_config_invalid");
  // A capability's manifest lives in `capabilities/<id>/capability.yaml`; its skill body, scripts and references live once, in
  // `capability-skills/<id>/` — the tree the runtime image ships — so the control plane reads the body from there and no second copy exists.
  if (capabilityDirs.length && (typeof capabilitySkillsDir !== "string" || !path.isAbsolute(capabilitySkillsDir))) {
    throw registryError("Capability skills root must be an absolute path.", "agent_package_config_invalid");
  }
  for (const capabilityRoot of capabilityDirs) {
    if (typeof capabilityRoot !== "string" || !path.isAbsolute(capabilityRoot)) {
      throw registryError("Capability roots must be absolute paths.", "agent_package_config_invalid");
    }
    await assertDirectoryNoFollow(capabilityRoot, `Capability root "${capabilityRoot}"`);
    const entries = (await fsp.readdir(capabilityRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .sort((left, right) => left.name.localeCompare(right.name, "en"));
    for (const entry of entries) {
      const packageDir = path.join(capabilityRoot, entry.name);
      const manifestPath = path.join(packageDir, capabilityManifestFileName);
      const skillPath = path.join(capabilitySkillsDir, entry.name, skillFileName);
      const raw = parseYaml(
        await readRegularFileNoFollow(manifestPath, `${entry.name}/${capabilityManifestFileName}`, maxManifestBytes),
        `${entry.name}/${capabilityManifestFileName}`,
      );
      const capability = validateCapabilityManifest(raw);
      if (!capability.ok || !capability.manifest) {
        throw registryError(`${entry.name}/${capabilityManifestFileName} is invalid: ${capability.issues.map((issue) => issue.message).join("; ")}`);
      }
      const source = capability.manifest;
      const tools = source.tools.map((tool) => tool.replace(/^mcp__evimed__/, ""));
      const outputs = source.produces.flatMap((product) => product.outputs);
      const checks = [...new Set(source.produces.flatMap((product) => product.checks))];
      const mapped = validateManifest({
        id: source.id,
        ...(source.visibility === "internal" ? { visibility: "internal" } : {}),
        version: source.version,
        title: source.title,
        category: source.category,
        description: source.description,
        skill: source.id,
        companionSkills: source.skills.filter((skill) => skill !== source.id),
        estimatedMinutes: source.estimatedMinutes,
        starterPrompts: source.starterPrompts,
        requiredInputs: source.inputs.required,
        optionalInputs: source.inputs.optional,
        requiredTools: tools.filter(tool=>!PATIENT_MATCHING_TOOL_NAMES.includes(tool)),
        optionalTools: tools.filter(tool=>PATIENT_MATCHING_TOOL_NAMES.includes(tool)),
        dataSources: source.dataSources,
        outputs,
        completionChecks: checks,
      }, entry.name, toolIds, dataSources, completionChecks, { nativeCapability: true });
      const skillText = await readRegularFileNoFollow(skillPath, `${entry.name}/${skillFileName}`, maxSkillBytes);
      if (parseSkillName(skillText, `${entry.name}/${skillFileName}`) !== mapped.skill) {
        throw registryError(`${entry.name}/${skillFileName} frontmatter name must be "${mapped.skill}".`);
      }
      const replacement = { manifest: Object.freeze({ ...mapped, listed: source.display?.listed !== false }), packageDir, manifestPath, skillPath, skillText, products: productsOf(source) };
      const existingIndex = packages.findIndex((candidate) => candidate.manifest.id === mapped.id);
      if (existingIndex >= 0) packages[existingIndex] = replacement;
      else { ids.add(mapped.id); packages.push(replacement); }
    }
  }

  return new AgentRegistry(packages);
}
