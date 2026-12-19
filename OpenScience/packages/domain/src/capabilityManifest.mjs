import { ARTIFACT_ROLES } from './artifactPresentation.mjs';
/**
 * `capability.yaml` — the only definition of a capability.
 *
 * Hidden knowledge: what a capability has to declare before the orchestrator
 * may delegate to it. The manifest replaced `agent.yaml` and grew four fields
 * (`whenToUse`, `persona`, `produces`, `safetyClass`) because the orchestrator
 * now composes capabilities freely instead of being routed to one: it needs a
 * one-line "delegate to me when…", a persona for the child, an explicit list of
 * what the capability produces and under which contract, and a safety class.
 *
 * This module validates a parsed object. It never reads a file — the build-time
 * generator and the control plane both hand it parsed YAML, keeping the domain
 * free of `node:fs` (§14 rule 3).
 */

import { isContractKind } from './contractKinds.mjs'
import { SAFETY_CLASSES } from './contractKinds.mjs'
import {
  MCP_MANAGED_JOB_BASE_NAMES,
  MCP_TOOL_NAMES,
  SOCKET_TOOL_NAMES,
  SOCKET_TOOL_NAME_LIST,
  PATIENT_MATCHING_TOOL_NAMES,
  mcpToolBaseName,
  mcpToolName,
} from './toolNames.mjs'
import { VCR_CAPABILITIES } from './vcrVocabulary.mjs'

/**
 * Tools every delegated child gets regardless of its manifest (§9.5 step 3).
 *
 * Every name here must be a tool the kernel has already registered on the
 * inherited plane when the child's composition is applied, because this list
 * becomes `toolFilter.allow` and the kernel resolves it with
 * `tools.restrict()`, which **throws on a name it does not know** rather than
 * ignoring it. An unknown name therefore does not narrow a child's tools; it
 * turns every delegation into an exception.
 *
 * `report` used to be here and was exactly that defect. It is registered by
 * `@deepseek-ai/dsh-tool-subagent-report` into a child's *own* layer, and two
 * independent things put it out of reach: own-layer names are excluded from
 * `restrictableNames`, and the kernel applies the composition *before* it runs
 * the continuable-setup contributions that would register it
 * (`dsh-subagent`: `applyChildComposition(...)` then `setupRegistry.apply(...)`).
 * Our result channel was never `report` anyway — it is
 * `DELEGATION_REPORT_SCHEMA` through `outputSchema`.
 */
export const DELEGATION_BASE_TOOLS = Object.freeze([
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'skill',
  'evimed_submit_deliverable',
  // Every child submits, so every child may ask for the verdict first. The
  // check runs the gate the submission runs and spends nothing; without it the
  // only way to learn what the gate thinks was to spend an attempt finding out.
  'evimed_package_check',
  // Memory is the researcher's, not the orchestrator's: the child does the work
  // a memory is about, so it gets the same pull channel the root has. The
  // socket registers this tool on every deployment — answering
  // `capsule_unavailable` where no memory service is configured — precisely so
  // the name is always one `tools.restrict()` knows. Measured before it was
  // added: 27 production transcripts, 4 calls, all from root sessions, none
  // from a child, because no child could see it.
  'evimed_capsule_recall',
])

/**
 * Tool names the kernel registers globally, which is the set
 * `DELEGATION_BASE_TOOLS` may draw from.
 *
 * Derived from the plugin rows our preset mounts: `tool-fs` publishes
 * read/write/edit, `tool-fs-search` glob/grep, `tool-skill` skill, `tool-bash`
 * bash, `tool-ask-user` ask_user. (`tool-subagent` left the preset on
 * 2026-09-18; delegation never went through it.) Kept as data next to the list
 * it constrains so that adding a name to one without the other is a test
 * failure rather than a runtime exception at the first delegation.
 * @type {ReadonlySet<string>}
 */
export const KERNEL_GLOBAL_TOOL_NAMES = Object.freeze(new Set([
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'skill',
  'bash',
  'ask_user',
]))

/** @typedef {{ code: string, message: string, field?: string }} ManifestIssue */

const ID_PATTERN = /^[a-z][a-z0-9-]{1,63}$/

/**
 * @param {unknown} value
 * @returns {{ ok: boolean, manifest: Record<string, any> | null, issues: ManifestIssue[] }}
 */
export function validateCapabilityManifest(value) {
  /** @type {ManifestIssue[]} */
  const issues = []
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, manifest: null, issues: [{ code: 'capability_invalid', message: 'capability.yaml must be a mapping.' }] }
  }
  const raw = /** @type {Record<string, unknown>} */ (value)
  const id = String(raw.id ?? '').trim()
  if (!ID_PATTERN.test(id)) issues.push({ code: 'capability_invalid', message: `capability id "${id}" must match ${ID_PATTERN}.`, field: 'id' })
  const version = String(raw.version ?? '').trim()
  if (!/^\d+\.\d+\.\d+$/.test(version)) issues.push({ code: 'capability_invalid', message: 'version must be semver x.y.z.', field: 'version' })
  const title = String(raw.title ?? '').trim()
  if (!title) issues.push({ code: 'capability_invalid', message: 'title is required.', field: 'title' })
  const description = String(raw.description ?? '').trim()
  if (!description) issues.push({ code: 'capability_invalid', message: 'description is required — it is the catalogue line the orchestrator reads.', field: 'description' })
  const whenToUse = String(raw.whenToUse ?? '').trim()
  if (!whenToUse) issues.push({ code: 'capability_invalid', message: 'whenToUse is required — one sentence saying when to delegate here.', field: 'whenToUse' })
  const persona = String(raw.persona ?? '').trim()
  if (!persona) issues.push({ code: 'capability_invalid', message: 'persona is required — the delegated child runs with it.', field: 'persona' })
  const visibility = raw.visibility ?? 'public'
  if (typeof visibility !== 'string' || !['public', 'internal'].includes(visibility)) issues.push({ code: 'capability_invalid', message: 'visibility must be public or internal.', field: 'visibility' })

  const skills = toStringArray(raw.skills)
  if (!skills.length) issues.push({ code: 'capability_invalid', message: 'skills[] is required — delegation pre-injects them, which is what makes skillsLoaded true by construction.', field: 'skills' })

  const tools = toStringArray(raw.tools)
  for (const tool of tools) {
    if (SOCKET_TOOL_NAME_LIST.includes(tool) || PATIENT_MATCHING_TOOL_NAMES.includes(tool)) continue
    if (DELEGATION_BASE_TOOLS.includes(tool)) continue
    if (MCP_TOOL_NAMES.includes(tool)) continue
    const base = mcpToolBaseName(tool)
    if (base) {
      issues.push({
        code: 'capability_invalid',
        message: `tool "${tool}" uses the legacy spelling; write "${mcpToolName(base)}".`,
        field: 'tools',
      })
      continue
    }
    issues.push({ code: 'capability_invalid', message: `unknown tool "${tool}".`, field: 'tools' })
  }

  const produces = Array.isArray(raw.produces) ? raw.produces : []
  if (!produces.length) issues.push({ code: 'capability_invalid', message: 'produces[] is required.', field: 'produces' })
  /** @type {Record<string, any>[]} */
  const normalizedProduces = []
  const seenKinds = new Set()
  for (const entry of produces) {
    const item = /** @type {Record<string, unknown>} */ (entry ?? {})
    const contractKind = String(item.contractKind ?? '').trim()
    if (!isContractKind(contractKind)) {
      issues.push({ code: 'contract_kind_unknown', message: `unknown contract kind "${contractKind}".`, field: 'produces' })
      continue
    }
    if (seenKinds.has(contractKind)) {
      issues.push({ code: 'capability_invalid', message: `duplicate contract kind "${contractKind}".`, field: 'produces' })
      continue
    }
    seenKinds.add(contractKind)
    const outputs = Array.isArray(item.outputs) ? item.outputs : []
    /** @type {{ path: string, required: boolean, role?: string }[]} */
    const normalizedOutputs = []
    for (const output of outputs) {
      const record = /** @type {Record<string, unknown>} */ (output ?? {})
      const path = String(record.path ?? '').trim()
      if (!path || path.includes('..') || path.startsWith('/')) {
        issues.push({ code: 'capability_invalid', message: `output path "${path}" must be a relative path inside the deliverable directory.`, field: 'produces' })
        continue
      }
      if (record.role !== undefined && !ARTIFACT_ROLES.includes(String(record.role))) {
        issues.push({ code: 'capability_invalid', message: `unknown artifact role "${record.role}".`, field: 'produces' })
      }
      normalizedOutputs.push({ path, required: record.required !== false, ...(typeof record.role === 'string' ? { role: record.role } : {}) })
    }
    if (!normalizedOutputs.length) {
      issues.push({ code: 'capability_invalid', message: `contract kind "${contractKind}" declares no outputs.`, field: 'produces' })
    }
    normalizedProduces.push({
      contractKind,
      outputs: normalizedOutputs,
      checks: toStringArray(item.checks),
    })
  }

  const safetyClass = String(raw.safetyClass ?? 'general').trim()
  if (!SAFETY_CLASSES.includes(safetyClass)) {
    issues.push({ code: 'capability_invalid', message: `unknown safetyClass "${safetyClass}".`, field: 'safetyClass' })
  }

  const inputs = normalizeInputs(raw.inputs, issues)

  const estimatedMinutes = Array.isArray(raw.estimatedMinutes)
    ? raw.estimatedMinutes.map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : []
  if (estimatedMinutes.length !== 2 || !estimatedMinutes.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 480) || estimatedMinutes[0] > estimatedMinutes[1]) {
    issues.push({ code: 'capability_invalid', message: 'estimatedMinutes must be [min, max]: whole minutes, 1 ≤ min ≤ max ≤ 480.', field: 'estimatedMinutes' })
  }

  const budget = normalizeBudget(raw.budget, issues)

  const display = normalizeDisplay(raw.display, issues, estimatedMinutes)

  const manifest = {
    id,
    version,
    title,
    description,
    whenToUse,
    persona,
    ...(visibility === 'internal' ? { visibility } : {}),
    skills,
    tools,
    produces: normalizedProduces,
    inputs,
    safetyClass,
    budget,
    estimatedMinutes,
    category: String(raw.category ?? '').trim(),
    dataSources: toStringArray(raw.dataSources),
    starterPrompts: toStringArray(raw.starterPrompts),
    ...(display ? { display } : {}),
  }
  return { ok: issues.length === 0, manifest, issues }
}

/**
 * The fields a `display:` block may carry, and nothing else: a key this list
 * does not name is a typo that would otherwise render as nothing.
 */
const DISPLAY_FIELDS = Object.freeze(['title', 'category', 'description', 'listed', 'starterPrompts', 'materials', 'materialsRequired', 'outputs', 'knownLimits'])

/**
 * `display:` — what a researcher is shown about the capability: its name,
 * group, one-line description, starter questions, what they receive, the
 * limits worth knowing before starting, and how long it usually takes.
 *
 * Kept apart from the fields above on purpose. `title`, `description`,
 * `whenToUse` and `starterPrompts` at the top level are read by the
 * orchestrator and the delegation contract, where English identifiers are
 * right; this block is read by people, in Chinese. It used to live as a hand
 * table in `capabilityDisplay.mjs`, one more place for a new capability to be
 * forgotten; the generator now derives that table from these blocks.
 *
 * Optional here, so a manifest built inline by a test stays valid; the
 * generator refuses a public capability in the tree that has none.
 * There is one duration range per capability, the manifest's `estimatedMinutes`; the card shows it as `{ min, max }`. It is derived here,
 * never written twice (W4-15: two ranges drifted, and the larger one told a researcher a wait the run record did not).
 *
 * `listed: false` keeps a public capability out of the lists a researcher picks
 * from — 科研工具 and the kernel frame's tool list — while it stays public, so
 * a session can still be bound to it by id and its chip still has a name. The
 * four 「循证 GEO」 capabilities are opened by their own module (build spec
 * 2026-09-25 §6); `visibility: internal` would make that binding answer 403.
 * Absent means listed, and only `false` is written back, so a manifest that
 * says nothing about it generates exactly what it did before.
 *
 * @param {unknown} value
 * @param {ManifestIssue[]} issues
 * @param {readonly number[]} estimatedMinutes the manifest's own `[min, max]`
 * @returns {Record<string, any> | null}
 */
function normalizeDisplay(value, issues, estimatedMinutes) {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    issues.push({ code: 'capability_invalid', message: 'display must be a mapping.', field: 'display' })
    return null
  }
  const raw = /** @type {Record<string, unknown>} */ (value)
  for (const key of Object.keys(raw)) {
    if (!DISPLAY_FIELDS.includes(key)) issues.push({ code: 'capability_invalid', message: `display.${key} is not a display field (${DISPLAY_FIELDS.join(', ')}).`, field: 'display' })
  }
  /** @param {string} field @param {number} max @param {boolean} required */
  const text = (field, max, required) => {
    const entry = raw[field]
    if (entry == null && !required) return null
    const result = typeof entry === 'string' ? entry.trim() : ''
    if (!result || [...result].length > max) {
      issues.push({ code: 'capability_invalid', message: `display.${field} must be text of 1–${max} characters.`, field: 'display' })
      return null
    }
    return result
  }
  /** @param {string} field @param {number} min @param {number} maxItems @param {number} maxLength */
  const list = (field, min, maxItems, maxLength) => {
    const entry = raw[field] ?? []
    const items = Array.isArray(entry) ? entry : null
    const values = (items ?? []).map((item) => (typeof item === 'string' ? item.trim() : ''))
    if (!items || values.length < min || values.length > maxItems || values.some((item) => !item || [...item].length > maxLength)) {
      issues.push({ code: 'capability_invalid', message: `display.${field} must list ${min}–${maxItems} texts of at most ${maxLength} characters.`, field: 'display' })
      return []
    }
    if (new Set(values).size !== values.length) issues.push({ code: 'capability_invalid', message: `display.${field} repeats an entry.`, field: 'display' })
    return values
  }
  const materials = text('materials', 80, false)
  if (raw.materialsRequired != null && typeof raw.materialsRequired !== 'boolean') {
    issues.push({ code: 'capability_invalid', message: 'display.materialsRequired must be true or false.', field: 'display' })
  }
  if (raw.listed != null && typeof raw.listed !== 'boolean') {
    issues.push({ code: 'capability_invalid', message: 'display.listed must be true or false.', field: 'display' })
  }
  return {
    title: text('title', 40, true),
    category: text('category', 16, true),
    description: text('description', 200, true),
    ...(raw.listed === false ? { listed: false } : {}),
    starterPrompts: list('starterPrompts', 1, 4, 160),
    ...(materials ? { materials } : {}),
    ...(raw.materialsRequired === true ? { materialsRequired: true } : {}),
    estimatedMinutes: estimatedMinutes.length === 2 ? { min: estimatedMinutes[0], max: estimatedMinutes[1] } : null,
    outputs: list('outputs', 1, 4, 60),
    knownLimits: list('knownLimits', 0, 4, 120),
  }
}

/** @param {unknown} value @returns {string[]} */
function toStringArray(value) {
  if (!Array.isArray(value)) return []
  return value.map((item) => String(item ?? '').trim()).filter(Boolean)
}

/**
 * @param {unknown} value
 * @param {ManifestIssue[]} issues
 * @returns {{ required: string[], optional: string[] }}
 */
function normalizeInputs(value, issues) {
  if (value == null) return { required: [], optional: [] }
  if (typeof value !== 'object' || Array.isArray(value)) {
    issues.push({ code: 'capability_invalid', message: 'inputs must be a mapping with required[] and optional[].', field: 'inputs' })
    return { required: [], optional: [] }
  }
  const raw = /** @type {Record<string, unknown>} */ (value)
  return { required: toStringArray(raw.required), optional: toStringArray(raw.optional) }
}

/**
 * @param {unknown} value
 * @param {ManifestIssue[]} issues
 * @returns {{ maxSteps: number, maxTokens: number, maxChildren: number }}
 */
function normalizeBudget(value, issues) {
  const fallback = { maxSteps: 120, maxTokens: 4_000_000, maxChildren: 8 }
  if (value == null) return fallback
  if (typeof value !== 'object' || Array.isArray(value)) {
    issues.push({ code: 'capability_invalid', message: 'budget must be a mapping.', field: 'budget' })
    return fallback
  }
  const raw = /** @type {Record<string, unknown>} */ (value)
  /** @param {unknown} input @param {number} initial @param {string} field @returns {number} */
  const positive = (input, initial, field) => {
    if (input == null) return initial
    const number = Number(input)
    if (!Number.isSafeInteger(number) || number <= 0) {
      issues.push({ code: 'capability_invalid', message: `budget.${field} must be a positive integer.`, field: 'budget' })
      return initial
    }
    return number
  }
  return {
    maxSteps: positive(raw.maxSteps, fallback.maxSteps, 'maxSteps'),
    maxTokens: positive(raw.maxTokens, fallback.maxTokens, 'maxTokens'),
    maxChildren: positive(raw.maxChildren, fallback.maxChildren, 'maxChildren'),
  }
}

/**
 * The contract kind a delegation should use. Derived, never passed by the
 * caller when it can be computed (§14 rule 16).
 * @param {{ produces: readonly { contractKind: string }[] }} manifest
 * @param {string} [declared]
 * @returns {{ ok: true, contractKind: string } | { ok: false, code: string, message: string }}
 */
export function resolveContractKind(manifest, declared) {
  const kinds = manifest.produces.map((item) => item.contractKind)
  if (declared) {
    if (!kinds.includes(declared)) {
      return { ok: false, code: 'contract_kind_unknown', message: `capability does not produce "${declared}".` }
    }
    return { ok: true, contractKind: declared }
  }
  if (kinds.length === 1) return { ok: true, contractKind: kinds[0] }
  return { ok: false, code: 'contract_kind_ambiguous', message: `capability produces ${kinds.length} kinds; the plan must name one.` }
}

/**
 * The output whose presence makes a deliverable one the claim tools serve: the
 * clinical contract's evidence matrix, as the contract registry names it.
 */
export const EVIDENCE_MATRIX_OUTPUT = 'clinical-evidence-matrix.json'

/**
 * Socket tools a child is given when its deliverable carries an evidence
 * matrix: write and judge one claim at a time, render the numbering.
 * Registered on every deployment, so `tools.restrict()` always knows them.
 */
export const CLAIM_TOOLS = Object.freeze([SOCKET_TOOL_NAMES.claimUpsert, SOCKET_TOOL_NAMES.renderReport])

/**
 * The 「循证 GEO」 capabilities, by id. The VCR ones are `VCR_CAPABILITIES`.
 */
export const GEO_CAPABILITY_IDS = Object.freeze(['geo-insight', 'geo-strategy', 'geo-content', 'geo-proposal'])

/**
 * The product module a capability is opened from, or null for an ordinary one.
 * @param {unknown} capabilityId
 * @returns {'geo' | 'vcr' | null}
 */
export function moduleOfCapability(capabilityId) {
  const id = String(capabilityId ?? '')
  if (GEO_CAPABILITY_IDS.includes(id)) return 'geo'
  if (VCR_CAPABILITIES.includes(id)) return 'vcr'
  return null
}

/**
 * Base tools that represent a product module's read/write surface. When any of
 * them is declined (module off, account outside audience, or module gateway
 * unconfigured), every capability of that module is withdrawn — including
 * module capabilities whose own tool list uses separate tools (`vcr-matching`).
 */
const MODULE_GATE_TOOLS = Object.freeze({
  geo: Object.freeze(['geo_read', 'geo_write']),
  vcr: Object.freeze(['vcr_read', 'vcr_write']),
})

/**
 * Base tool names declared on a capability manifest, covering both the YAML /
 * socket shape (`tools`) and the control-plane registry shape (`requiredTools`
 * + `optionalTools`).
 * @param {Record<string, any> | null | undefined} manifest
 * @returns {string[]}
 */
function declaredBaseTools(manifest) {
  const raw = [
    ...(Array.isArray(manifest?.tools) ? manifest.tools : []),
    ...(Array.isArray(manifest?.requiredTools) ? manifest.requiredTools : []),
    ...(Array.isArray(manifest?.optionalTools) ? manifest.optionalTools : []),
  ]
  return [...new Set(raw.map((tool) => String(tool ?? '').replace(/^mcp__evimed__/, '')).filter(Boolean))]
}

/**
 * @typedef {{
 *   code: 'module-off' | 'module-not-open' | 'engine-not-configured' | 'required-tool-not-offered',
 *   detail: string,
 *   source: 'deployment-composition',
 *   facts?: { why: string },
 * }} CapabilityWithdrawalReason
 */

/**
 * The single shared plug-availability withdrawal predicate read by both the
 * control-plane availability ladder (`availabilityService.mjs`) and the
 * runtime socket capability catalogue (`guidance.mjs`).
 *
 * A capability is withdrawn when:
 * 1. It belongs to a product module (`geo` / `vcr`) whose status is not `on`
 *    or whose module gate tools (`geo_read`/`geo_write`, `vcr_read`/`vcr_write`)
 *    are declined.
 * 2. All of its managed-job engine tools (`MCP_MANAGED_JOB_BASE_NAMES`) are
 *    declined (operator-disabled or `engine-not-configured`). Losing a shared
 *    or non-engine tool degrades a capability rather than withdrawing it.
 *
 * @param {Record<string, any> | null | undefined} manifest
 * @param {ReadonlyMap<string, { why?: string }> | ReadonlySet<string> | readonly string[] | null | undefined} declined
 * @param {{ moduleStatus?: 'on' | 'off' | 'not-open' | null }} [options]
 * @returns {CapabilityWithdrawalReason | null}
 */
export function capabilityWithdrawal(manifest, declined, options = {}) {
  if (!manifest || typeof manifest !== 'object') return null
  const map = declined instanceof Map ? declined : null
  const set = map ? null : declined instanceof Set ? declined : new Set(Array.isArray(declined) ? declined : [])
  /** @param {string} tool */
  const has = (tool) => (map ? map.has(tool) : Boolean(set?.has(tool)))
  /** @param {string} tool */
  const whyOf = (tool) => (map ? String(map.get(tool)?.why ?? 'unknown') : 'operator-disabled')

  const module = moduleOfCapability(manifest.id)
  if (module) {
    const status = options?.moduleStatus
    if (status && status !== 'on') {
      return {
        code: status === 'off' ? 'module-off' : 'module-not-open',
        detail: module,
        source: 'deployment-composition',
      }
    }
    const gateOff = MODULE_GATE_TOOLS[module].find(has)
    if (gateOff) {
      const why = whyOf(gateOff)
      if (!status) {
        return {
          code: why === 'module-not-open' ? 'module-not-open' : 'module-off',
          detail: module,
          source: 'deployment-composition',
        }
      }
      return {
        code: 'required-tool-not-offered',
        detail: gateOff,
        source: 'deployment-composition',
        facts: { why },
      }
    }
  }

  const declared = declaredBaseTools(manifest)
  if (!module && !options?.moduleStatus) {
    for (const [mod, gateTools] of Object.entries(MODULE_GATE_TOOLS)) {
      if (declared.some((tool) => gateTools.includes(tool)) && gateTools.some(has)) {
        return { code: 'module-off', detail: mod, source: 'deployment-composition' }
      }
    }
  }

  const engineTools = declared.filter((tool) => MCP_MANAGED_JOB_BASE_NAMES.includes(tool))
  const missingEngines = engineTools.filter(has)
  if (engineTools.length > 0 && missingEngines.length === engineTools.length) {
    const why = whyOf(missingEngines[0])
    return {
      code: why === 'engine-not-configured' ? 'engine-not-configured' : 'required-tool-not-offered',
      detail: missingEngines[0],
      source: 'deployment-composition',
      facts: { why },
    }
  }
  return null
}

/**
 * Whether a capability manifest (or one named contract it produces) outputs the
 * clinical evidence matrix (`clinical-evidence-matrix.json`), which activates
 * claim tools, claim-matrix repair prompts, and evidence-synthesis AI step
 * disclosures without hard-coding a capability id.
 *
 * Accepts both the capability manifest shape (`produces: [{ contractKind, outputs }]`)
 * and the control-plane registry's flattened shape (`outputs: [{ path }]`).
 * When `contractKind` is omitted on a multi-contract manifest, returns true if
 * any contract outputs the matrix unless `options.exactSingle` is true.
 *
 * @param {Record<string, any> | null | undefined} manifest
 * @param {string} [contractKind]
 * @param {{ exactSingle?: boolean }} [options]
 * @returns {boolean}
 */
export function contractUsesClaimMatrix(manifest, contractKind = '', options = {}) {
  if (!manifest || typeof manifest !== 'object') return false
  /** @param {unknown} outputs */
  const hasMatrix = (outputs) =>
    Array.isArray(outputs) && outputs.some((/** @type {any} */ output) => output?.path === EVIDENCE_MATRIX_OUTPUT)
  if (Array.isArray(manifest.produces)) {
    const produces = manifest.produces
    if (contractKind) {
      const contract = produces.find((/** @type {any} */ entry) => entry?.contractKind === contractKind)
      return hasMatrix(contract?.outputs)
    }
    if (options.exactSingle) {
      return produces.length === 1 && hasMatrix(produces[0]?.outputs)
    }
    return produces.some((/** @type {any} */ entry) => hasMatrix(entry?.outputs))
  }
  if (Array.isArray(manifest.outputs)) {
    return hasMatrix(manifest.outputs)
  }
  return false
}

/**
 * The full tool allow-list for a delegated child: what the manifest asks for
 * plus the tools every child needs to be able to deliver at all (G3), plus the
 * claim tools when the delegated contract's outputs include an evidence matrix.
 * The contract is the one named, or the manifest's only one; a child whose
 * deliverable has no matrix is not shown two tools it could only misuse.
 * @param {{ tools: readonly string[], produces?: readonly { contractKind: string, outputs?: readonly { path: string }[] }[] }} manifest
 * @param {{ allowBash?: boolean, contractKind?: string }} [options]
 * @returns {string[]}
 */
export function delegationToolFilter(manifest, options = {}) {
  const set = new Set([...DELEGATION_BASE_TOOLS, ...manifest.tools])
  if (options.allowBash) set.add('bash')
  if (contractUsesClaimMatrix(manifest, options.contractKind ?? '', { exactSingle: true })) {
    for (const tool of CLAIM_TOOLS) set.add(tool)
  }
  return [...set].sort()
}

/** The one-line catalogue the orchestrator sees (§9.6 — the edge of extrapolation).
 *  @param {{ id: string, description: string, whenToUse: string, produces: readonly { contractKind: string }[] }} manifest
 *  @returns {string} */
export function capabilityCatalogueLine(manifest) {
  const kinds = manifest.produces.map((item) => item.contractKind).join(' / ')
  return `${manifest.id} — ${manifest.description} 何时用：${manifest.whenToUse} 产出：${kinds}`
}
