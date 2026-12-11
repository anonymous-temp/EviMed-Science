import fs from "node:fs";
import { resolveRuntimeControllerCallTimeouts } from "./runtimeControllerTimeouts.mjs";
import { adaptiveCapacitySettings } from "./runtimeHostCapacity.mjs";
import { defaultDeepSeekModel, supportedDeepSeekModels } from "./modelGateway.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_TOOL_CALL_TIMEOUT_MS, SOCKET_PLUGIN_SWITCHES } from "./dshProfilePatch.mjs";
import { readReleaseManifestFile, validateReleaseManifest } from "./releaseManifest.mjs";
import { EVIDENCE_PUBLIC_BASE_PATHS, GENE_EXPRESSION_LIMITS, GEO_DEFAULT_ENGINES, GEO_ENGINES, GEO_SOCIAL_PLATFORMS, METHOD_UNUSED_RETIRE_LOADS, RUN_TIME_BUDGET_MINUTES, SIMULATED_START_CREDITS, VCR_MIN_CELL_SIZE } from "@evimed/domain";
import { MAX_MOUNTED_CAPSULE_METHOD_BYTES } from "./capsuleMethods.mjs";
import { researchBillingSettings } from "./researchBillingConfig.mjs";
import { researchDbSettings } from "./researchDbConfig.mjs";
import { EVOLUTION_CONFIG_SCHEMA, validateEvolutionConfiguration } from "./evolutionConfiguration.mjs";
import { REGISTER_JUDGE_MAX_LINES } from "./reportRegisterJudge.mjs";
import { PINNED } from "./pinnedVersions.mjs";
import { patientMatchingConfiguration } from './patientMatchingConfiguration.mjs';

/**
 * How much of the caller's window a gateway leaves itself to answer in.
 *
 * A deadline equal to the ceiling is still a deadline the caller never sees:
 * the abort and the response race, and the response has to be serialized and
 * written. Thirty seconds is generous on purpose — the cost of being wrong the
 * other way is an error message nobody receives.
 */
const GATEWAY_RESPONSE_MARGIN_MS = 30_000;

/**
 * One JSON setting of the evolution module, read from the environment without
 * ever throwing. `??` does not cover an empty value and a JSON.parse of one
 * throws, so a setting that arrived empty or mangled (a private override line
 * `NAME=`, `.env` quoting, `docker run -e NAME=`) used to stop the API and the
 * runtime controller at boot — with the module off, where nothing reads it.
 * Blank is "not set"; anything else that does not parse, or that `check`
 * refuses, is reported as an issue and the setting falls back to empty. Whether
 * an issue matters is `loadConfig`'s question: only a module that is on refuses
 * to start for one, and the platform boots either way.
 * @param {string} name @param {(value: unknown) => unknown} [check]
 * @returns {{ value: any, issue: boolean }}
 */
function environmentJsonList(name, check = (value) => value) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return { value: [], issue: false };
  try { return { value: check(JSON.parse(raw)), issue: false }; }
  catch { return { value: [], issue: true }; }
}

// The one place a tracked upstream pin is written. A Dockerfile ARG, a seam
// manifest, a peer dependency and a release manifest that each carried their
// own copy meant "bump the pin" was four edits and one was always missed.
//
// Read by `pinnedVersions.mjs`, the control plane's one reader of the file.
const depsVersions = PINNED;

const defaultSessionTtlMs = 7 * 24 * 60 * 60 * 1000;
const bundledExamplesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../examples");
const bundledAgentPackagesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../runtime/skills/evimed",
);
const bundledCapabilitiesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../capabilities",
);
const bundledCapabilitySkillsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../capability-skills",
);
const bundledEviMedMcpDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../runtime/mcp/evimed-research",
);

/** DeepSeek's thinking-effort levels, exactly. Anything else is a typo that
 *  would otherwise ride to the provider on every call. */
export const DEEPSEEK_REASONING_EFFORTS = Object.freeze(["off", "low", "high", "max"]);

/** @param {unknown} value */
function parseReasoningEffort(value) {
  const effort = String(value ?? "").trim().toLowerCase();
  if (!DEEPSEEK_REASONING_EFFORTS.includes(effort)) {
    throw new Error(`OPEN_SCIENCE_DEEPSEEK_REASONING_EFFORT must be one of ${DEEPSEEK_REASONING_EFFORTS.join(", ")}, got ${JSON.stringify(value)}.`);
  }
  return effort;
}

/** A job's stage two: how many of a person's best-ranked trials, or every pair. @param {unknown} value @returns {number | 'all'} */
function matchJudgeTopK(value) {
  if (value == null || value === "") return 20;
  if (String(value).trim().toLowerCase() === "all") return "all";
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || number > 500) throw new Error(`OPEN_SCIENCE_VCR_MATCH_JUDGE_TOP_K must be a whole number from 0 to 500 or "all", got ${JSON.stringify(value)}.`);
  return number;
}

/** @param {unknown} value @param {'high' | 'off'} [fallback] @returns {'high' | 'off'} */
function matchJudgeThinking(value, fallback = "high") {
  if (value == null || value === "") return fallback;
  const word = String(value).trim().toLowerCase();
  if (word !== "high" && word !== "off") throw new Error(`OPEN_SCIENCE_VCR_MATCH_JUDGE_THINKING must be "high" or "off", got ${JSON.stringify(value)}.`);
  return /** @type {'high' | 'off'} */ (word);
}

/**
 * How long one engine job's model credential lives, in seconds
 * (modelGatewayEngineTokens.mjs). It has to outlast the job: a credential that
 * expires first fails the job's remaining model calls. Five minutes to a day;
 * anything else is refused at startup rather than at the first long job.
 * @param {unknown} value
 */
function parseEngineModelTokenTtl(value) {
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < 300 || seconds > 86_400) {
    throw new Error(`OPEN_SCIENCE_ENGINE_MODEL_TOKEN_TTL_SECONDS must be a whole number from 300 to 86400, got ${JSON.stringify(value)}.`);
  }
  return seconds;
}

/**
 * The socket plugins every runtime of this deployment runs without, by preset
 * row id. A name that matches no switch is refused here: it would leave that
 * plugin on while the operator believes it is off.
 * @param {readonly string[]} ids
 */
function parseDisabledSocketPlugins(ids) {
  const known = Object.keys(SOCKET_PLUGIN_SWITCHES);
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length) {
    throw new Error(`OPEN_SCIENCE_RUNTIME_DISABLED_SOCKET_PLUGINS must name plugins among ${known.join(", ")}, got ${JSON.stringify(unknown.join(","))}.`);
  }
  return [...new Set(ids)];
}

/**
 * Which of the document parsing service's two engines reads a document. They are not a primary and a standby, so a
 * misspelt value is refused here rather than sent to a route that does not exist.
 * @param {unknown} value
 * @returns {'engine-a'|'engine-b'}
 */
export function parseDocumentParserEngine(value) {
  const engine = String(value ?? '').trim().toLowerCase();
  if (engine === '' || engine === 'engine-a') return 'engine-a';
  if (engine === 'engine-b') return 'engine-b';
  throw new Error(`OPEN_SCIENCE_DOCUMENT_PARSER_ENGINE must be engine-a or engine-b, got ${JSON.stringify(String(value))}.`);
}

/**
 * How the ask-user tool waits for the person: the kernel's own two modes, named for what the turn does.
 * `attended` is the blocking tool every shipped preset uses. `timed` returns "pending" after the tool's own deadline so the
 * model carries on with work that does not depend on the answer, and the answer, whenever it comes, arrives as a message.
 * Anything else is refused here: a misspelt mode would leave the blocking tool on while the operator believes the other is.
 * @param {unknown} value
 * @returns {'attended'|'timed'}
 */

/**
 * An IANA zone name exactly as Intl writes it, or the fallback. A name it rejects or rewrites (a typo, a padded
 * value, a legacy alias) would reach the kernel's clock row, which refuses a non-canonical zone at every step.
 * @param {unknown} value @param {string} fallback
 */
export function canonicalTimeZone(value, fallback) {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  try {
    const resolved = new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
    return resolved === value ? value : fallback;
  } catch {
    return fallback;
  }
}

export function parseAskUserMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  if (mode === '' || mode === 'attended') return 'attended';
  if (mode === 'timed') return 'timed';
  throw new Error(`OPEN_SCIENCE_RUNTIME_ASK_USER_MODE must be attended or timed, got ${JSON.stringify(String(value))}.`);
}

function boolEnv(name, fallback) {
  const value = process.env[name];
  if (value == null || value === "") return fallback;
  return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

/** @param {unknown} value @returns {'memory-templates'|'memory-templates-extraction-v2'|'memory-templates-next'} */
export function parseMemoryTemplatesDirectory(value) {
  const directory = String(value ?? 'memory-templates').trim() || 'memory-templates';
  if (directory === 'memory-templates' || directory === 'memory-templates-extraction-v2' || directory === 'memory-templates-next') return directory;
  throw new Error('OPEN_SCIENCE_MEMORY_TEMPLATES_DIR must be memory-templates, memory-templates-extraction-v2 or memory-templates-next.');
}

/** @param {unknown} value @returns {'merge'|'verify'} */
export function parseNativeMemoryConsolidationMode(value) {
  const mode = String(value ?? 'merge').trim().toLowerCase() || 'merge';
  if (mode === 'merge' || mode === 'verify') return mode;
  throw new Error('OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_MODE must be merge or verify.');
}

function listEnv(name) {
  return (process.env[name] ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * @param {string} file @param {string} codePrefix
 * @param {{ allowGroupRead?: boolean }} [options] a key the knowledge plugin
 *   shares by design (root:10002 0440 on the host: the control plane reads it
 *   as owner, the plugin through its group) may be group-readable; group write
 *   and any access by others are still refused. Every other secret stays
 *   owner-only.
 */
function readSecretFile(file, codePrefix, { allowGroupRead = false } = {}) {
  let handle;
  try {
    handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(handle);
    if (!stat.isFile()) return { value: "", error: `${codePrefix}_file_not_regular` };
    // A secret may carry one LF or CRLF terminator. Bound the content after
    // removing that terminator so every caller agrees on the same 8 KiB value.
    if (stat.size > 8 * 1024 + 2) return { value: "", error: `${codePrefix}_file_too_large` };
    if (process.platform !== "win32" && (stat.mode & (allowGroupRead ? 0o037 : 0o077)) !== 0) {
      return { value: "", error: `${codePrefix}_file_permissions` };
    }
    const value = fs.readFileSync(handle, "utf8").replace(/\r?\n$/, "");
    if (Buffer.byteLength(value, "utf8") > 8 * 1024) {
      return { value: "", error: `${codePrefix}_file_too_large` };
    }
    if (value.includes("\0")) return { value: "", error: `${codePrefix}_file_invalid` };
    return { value, error: null };
  } catch (err) {
    return {
      value: "",
      error: err?.code === "ELOOP"
        ? `${codePrefix}_file_symlink`
        : `${codePrefix}_file_unavailable`,
    };
  } finally {
    if (handle != null) fs.closeSync(handle);
  }
}

/** Validate MySQL read-only connection fields (shared between 0600 file and direct env config). @param {unknown} value */
export function validateEvidenceCardMysqlConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { value: null, error: "evidence_card_mysql_config_invalid" };
  }
  const obj = /** @type {Record<string, any>} */ (value);
  const rawPort = obj.port === undefined || obj.port === null || obj.port === "" ? 3306 : Number(obj.port);
  const host = typeof obj.host === "string" ? obj.host.trim() : "";
  const user = typeof obj.user === "string" ? obj.user.trim() : "";
  const password = typeof obj.password === "string" ? obj.password : "";
  const database = typeof obj.database === "string" ? obj.database.trim() : "";
  if (!host || host.length > 255 || /[\s/]/.test(host)
    || !Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535
    || !user || user.length > 128
    || !password
    || !/^[a-zA-Z0-9_]{1,64}$/.test(database)) {
    return { value: null, error: "evidence_card_mysql_config_invalid" };
  }
  return { value: { host, port: rawPort, user, password, database }, error: null };
}

/** Read the operator-owned card database connection without accepting driver options from the file. @param {string} file */
export function readEvidenceCardMysqlSecret(file) {
  const loaded = readSecretFile(file, "evidence_card_mysql");
  if (loaded.error) return { value: null, error: loaded.error };
  try {
    const parsed = JSON.parse(loaded.value);
    const validated = validateEvidenceCardMysqlConfig(parsed);
    if (!validated.value) return { value: null, error: "evidence_card_mysql_file_invalid" };
    return validated;
  } catch {
    return { value: null, error: "evidence_card_mysql_file_invalid" };
  }
}

/** Validate legacy Java sync account config (shared between 0600 file and direct env config). @param {unknown} value */
export function validateEvidenceZoneSyncAccountConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { value: null, error: "evidence_zone_sync_account_config_invalid" };
  }
  const obj = /** @type {Record<string, any>} */ (value);
  const apiBaseUrl = typeof obj.apiBaseUrl === "string" ? obj.apiBaseUrl.trim() : "";
  const token = typeof obj.token === "string" ? obj.token.trim() : "";
  const loginUrl = typeof obj.loginUrl === "string" ? obj.loginUrl.trim() : "";
  const username = typeof obj.username === "string" ? obj.username.trim() : "";
  const password = typeof obj.password === "string" ? obj.password : "";
  const defaultImagePath = typeof obj.defaultImagePath === "string" ? obj.defaultImagePath.trim() : "";
  const generatePictureUrl = typeof obj.generatePictureUrl === "string" ? obj.generatePictureUrl.trim() : "";
  const generatePicture = obj.generatePicture !== false;
  const hasToken = token.length > 0;
  const hasLogin = Boolean(loginUrl && username && password);
  if (!hasToken && !hasLogin) {
    return { value: null, error: "evidence_zone_sync_account_config_invalid" };
  }
  try {
    for (const candidateUrl of [apiBaseUrl, loginUrl, generatePictureUrl].filter(Boolean)) {
      const parsed = new URL(candidateUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return { value: null, error: "evidence_zone_sync_account_config_invalid" };
      }
    }
  } catch {
    return { value: null, error: "evidence_zone_sync_account_config_invalid" };
  }
  return {
    value: { apiBaseUrl, token, loginUrl, username, password, defaultImagePath, generatePictureUrl, generatePicture },
    error: null,
  };
}

/**
 * Read the official service account credentials used by the background evidence-zone sync worker
 * to call the legacy Java `topic/create` API. Supports either a static `token` or `loginUrl + username + password`.
 * @param {string} file
 */
export function readEvidenceZoneSyncAccountSecret(file) {
  const loaded = readSecretFile(file, "evidence_zone_sync_account");
  if (loaded.error) return { value: null, error: loaded.error };
  try {
    const parsed = JSON.parse(loaded.value);
    const validated = validateEvidenceZoneSyncAccountConfig(parsed);
    if (!validated.value) return { value: null, error: "evidence_zone_sync_account_file_invalid" };
    return validated;
  } catch {
    return { value: null, error: "evidence_zone_sync_account_file_invalid" };
  }
}

function operatorMetricsSecret(overrides) {
  if (Object.hasOwn(overrides, "operatorMetricsToken")) {
    return { value: overrides.operatorMetricsToken ?? "", source: "override", error: null };
  }

  const direct = process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN ?? "";
  const file = overrides.operatorMetricsTokenFile ?? process.env.OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE ?? "";
  if (direct && file) {
    return { value: "", source: "conflict", error: "operator_metrics_token_source_conflict" };
  }
  if (file) {
    const loaded = readSecretFile(file, "operator_metrics_token");
    return { ...loaded, source: "file" };
  }
  return { value: direct, source: direct ? "environment" : "none", error: null };
}

function configuredSecret(overrides, {
  overrideValue,
  overrideFile,
  valueEnv,
  fileEnv,
  codePrefix,
  defaultFile = "",
}) {
  if (Object.hasOwn(overrides, overrideValue)) {
    return { value: overrides[overrideValue] ?? "", source: "override", error: null };
  }
  const direct = process.env[valueEnv] ?? "";
  const file = overrides[overrideFile] ?? process.env[fileEnv] ?? defaultFile;
  if (direct && file) {
    return { value: "", source: "conflict", error: `${codePrefix}_source_conflict` };
  }
  if (file) {
    const loaded = readSecretFile(file, codePrefix);
    return { ...loaded, source: "file" };
  }
  return { value: direct, source: direct ? "environment" : "none", error: null };
}

/** @param {unknown} raw @param {number} fallback @param {number} max */
function positiveIntegerSetting(raw, fallback, max) {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= max ? value : fallback;
}

/**
 * Unified access for the platform's services (serviceAccess.mjs): the Ed25519
 * key access tokens are signed with, the services' credential digests, the role
 * policy, the token lifetime and the audit retention. Every part is optional:
 * without a signing key the token routes answer 503 by name and nothing else
 * changes.
 * @param {Record<string, any>} overrides
 */
function serviceAuthConfig(overrides) {
  const signing = configuredSecret(overrides, {
    overrideValue: "serviceTokenSigningKey",
    overrideFile: "serviceTokenSigningKeyFile",
    valueEnv: "OPEN_SCIENCE_SERVICE_TOKEN_SIGNING_KEY",
    fileEnv: "OPEN_SCIENCE_SERVICE_TOKEN_SIGNING_KEY_FILE",
    codePrefix: "service_token_signing_key",
  });
  const clients = configuredSecret(overrides, {
    overrideValue: "serviceClients",
    overrideFile: "serviceClientsFile",
    valueEnv: "OPEN_SCIENCE_SERVICE_CLIENTS",
    fileEnv: "OPEN_SCIENCE_SERVICE_CLIENTS_FILE",
    codePrefix: "service_clients",
  });
  /** @type {unknown} */
  let policy;
  let policyError = null;
  const policyFile = overrides.servicePolicyFile ?? process.env.OPEN_SCIENCE_SERVICE_POLICY_FILE ?? "";
  if (Object.hasOwn(overrides, "servicePolicy")) {
    policy = overrides.servicePolicy;
  } else if (policyFile) {
    try {
      policy = JSON.parse(fs.readFileSync(policyFile, "utf8"));
    } catch {
      policyError = "service_policy_file_unavailable";
    }
  }
  const ttl = Number(overrides.serviceTokenTtlSeconds ?? process.env.OPEN_SCIENCE_SERVICE_TOKEN_TTL_SECONDS ?? 900);
  const retention = Number(overrides.serviceAuditRetentionDays ?? process.env.OPEN_SCIENCE_SERVICE_AUDIT_RETENTION_DAYS ?? 400);
  return {
    signingKey: signing.value,
    signingKeyError: signing.error,
    clients: clients.value,
    clientsError: clients.error,
    policy,
    policyError,
    ttlSeconds: Number.isSafeInteger(ttl) ? ttl : 900,
    auditRetentionDays: Number.isSafeInteger(retention) && retention >= 0 ? retention : 400,
  };
}

function preferredFileSecret(overrides, {
  overrideValue,
  overrideFile,
  valueEnv,
  fileEnv,
  codePrefix,
  defaultFile = "",
  allowGroupRead = false,
}) {
  const file = overrides[overrideFile] ?? process.env[fileEnv] ?? defaultFile;
  if (file) {
    const loaded = readSecretFile(file, codePrefix, { allowGroupRead });
    return { ...loaded, source: "file" };
  }
  const direct = Object.hasOwn(overrides, overrideValue)
    ? overrides[overrideValue] ?? ""
    : process.env[valueEnv] ?? "";
  return { value: direct, source: direct ? (Object.hasOwn(overrides, overrideValue) ? "override" : "environment") : "none", error: null };
}

function releaseManifestConfig(overrides) {
  if (Object.hasOwn(overrides, "releaseManifest")) {
    if (overrides.releaseManifest == null) return { manifest: null, source: "none", error: null };
    try {
      return { manifest: validateReleaseManifest(overrides.releaseManifest), source: "override", error: null };
    } catch (err) {
      return { manifest: null, source: "override", error: err?.code ?? "release_manifest_invalid" };
    }
  }
  const file = overrides.releaseManifestFile ?? process.env.OPEN_SCIENCE_RELEASE_MANIFEST_FILE ?? "";
  return readReleaseManifestFile(file);
}

/**
 * A whole number inside a range, or the default when nothing was set. Out of range or not a number is refused by name:
 * a limit that silently became `NaN` is no limit.
 * @param {unknown} value @param {number} fallback @param {number} min @param {number} max @param {string} name
 */
function boundedInteger(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(value)}.`);
  }
  return number;
}

/**
 * OpenViking as an engine (v0.5.0, 2026-10-13): the model path of its own
 * extraction, summaries and Compile, and the two switches of what is built on it.
 *
 * Hidden knowledge:
 *
 * - **The engine's model calls come back through our gateway.** Its `vlm`
 *   points at `/internal/model/v1` with the bearer in `openVikingModelKey`, so
 *   the provider key stays in this process and every call is reserved, settled
 *   and visible in the usage ledger. Nothing in such a request says which user
 *   it is for, so the money is the platform's, booked to an internal owner and
 *   held by one daily budget of its own.
 * - **A spent budget is a permanent loss for the request it refuses.** The
 *   engine does not retry a 4xx: an extraction commit refused here is archived
 *   as failed and never extracted again unless the control plane replays it
 *   (lab/memory/RESULTS.md §E-3). That is the reason the default is generous
 *   (¥50 buys about 80 first compiles of eight documents, or some five
 *   thousand short commits) and 0 reads as no cap, like every spend limit here;
 *   the budget exists for the runaway — a compile resubmitted in a loop, an
 *   auto-commit storm — not for an ordinary day.
 * - **One switch, and one fact.** `OPEN_SCIENCE_OV_KNOWLEDGE_ENABLED` (resources,
 *   Compile, the wiki and the graph) defaults to whether the engine is this
 *   deployment's index: on exactly when an OpenViking URL and its key are
 *   configured and no other index provider is named. Set true without the
 *   engine it stays a statement nobody can honour, and readiness says so.
 *   Memory has no switch of its own any more: an account's memory is the
 *   engine's (the legacy engine that kept it in PostgreSQL was deleted on
 *   2026-10-25), so `memoryEngineEnabled` is a fact derived here, not a lever —
 *   an OpenViking URL and its key are configured — and a deployment without
 *   them has memory off, reported as a status, never a fallback.
 *
 * @param {Record<string, any>} overrides
 * @param {{ value: string, source: string, error: string | null }} modelSecret
 * @param {{ value: string, source: string, error: string | null }} rootSecret
 */
function openVikingEngineSettings(overrides, modelSecret, rootSecret) {
  const budgetValue = overrides.openVikingModelDailyBudgetCny ?? (process.env.OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY || 50);
  const budget = Number(budgetValue);
  if (!Number.isFinite(budget) || budget < 0 || budget > 100_000) {
    throw new Error(`OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY must be a number from 0 to 100000, got ${JSON.stringify(budgetValue)}.`);
  }
  const checkValue = overrides.openVikingEngineCheckMs ?? (process.env.OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS || 1_800_000);
  const checkMs = Number(checkValue);
  if (!Number.isSafeInteger(checkMs) || checkMs < 60_000 || checkMs > 86_400_000) {
    throw new Error(`OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS must be a whole number from 60000 to 86400000, got ${JSON.stringify(checkValue)}.`);
  }
  const backupAgeValue = overrides.openVikingBackupMaxAgeSeconds ?? (process.env.OPEN_SCIENCE_OPENVIKING_BACKUP_MAX_AGE_SECONDS || 90_000);
  const backupMaxAgeSeconds = Number(backupAgeValue);
  if (!Number.isSafeInteger(backupMaxAgeSeconds) || backupMaxAgeSeconds < 60 || backupMaxAgeSeconds > 604_800) {
    throw new Error(`OPEN_SCIENCE_OPENVIKING_BACKUP_MAX_AGE_SECONDS must be a whole number from 60 to 604800, got ${JSON.stringify(backupAgeValue)}.`);
  }
  const provider = String(overrides.memoryIndexProvider ?? process.env.OPEN_SCIENCE_MEMORY_INDEX_PROVIDER ?? "").trim();
  const url = String(overrides.openVikingUrl ?? process.env.OPEN_SCIENCE_OPENVIKING_URL ?? "").trim();
  const engineConfigured = Boolean(url) && Boolean(rootSecret.value) && !rootSecret.error;
  // The rule `memoryIndexProvider.memoryIndexSelection` applies, restated because that module reads a finished config.
  const engineSelected = engineConfigured && (provider === "" || provider === "openviking");
  return {
    openVikingModelKey: modelSecret.value,
    openVikingModelKeySource: modelSecret.source,
    openVikingModelKeyError: modelSecret.error,
    openVikingModelDailyBudgetCny: budget,
    // How often the control plane re-reads the engine's facts (`openVikingEngine.mjs`). Each pass costs one refused
    // Compile submission — a task record the engine keeps for seven days — so it is minutes, not seconds.
    openVikingEngineCheckMs: checkMs,
    // What the running engine is held to: the pinned release and the installed bytes of the two official skills.
    openVikingPin: overrides.openVikingPin ?? {
      version: String(depsVersions.openviking?.version ?? ""),
      skills: depsVersions.openviking?.skills ?? {},
    },
    // The receipt the host's backup timer writes after each capture of the engine's volume
    // (`scripts/ops/openviking-backup.mjs`), as the backup overlay mounts it, and how old a verified copy may be before
    // readiness says so (`openVikingBackupReadiness.mjs`; a notice, never a failure). Unset path: nothing is reported.
    openVikingBackupStateFile: String(overrides.openVikingBackupStateFile ?? process.env.OPEN_SCIENCE_OPENVIKING_BACKUP_STATE_FILE ?? "").trim(),
    openVikingBackupMaxAgeSeconds: backupMaxAgeSeconds,
    ovKnowledgeEnabled: overrides.ovKnowledgeEnabled ?? boolEnv("OPEN_SCIENCE_OV_KNOWLEDGE_ENABLED", engineSelected),
    // Derived, not an operator lever (see above): whether the memory engine is configured here. A pinned `builtin` index provider
    // chooses how the capsule's facts are ranked and has no say over where an account's memory lives.
    memoryEngineEnabled: overrides.memoryEngineEnabled ?? engineConfigured,
    // Raw history is appended only to an explicit memory search, never a profile.
    memoryHistorySecretRedactionEnabled: overrides.memoryHistorySecretRedactionEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_SECRET_REDACTION_ENABLED", false),
    memoryHistorySecretRedactionDailyCalls: boundedInteger(overrides.memoryHistorySecretRedactionDailyCalls ?? process.env.OPEN_SCIENCE_MEMORY_HISTORY_SECRET_REDACTION_DAILY_CALLS, 120, 0, 10_000, "OPEN_SCIENCE_MEMORY_HISTORY_SECRET_REDACTION_DAILY_CALLS"),
    memorySharedCaptureProofEnabled: overrides.memorySharedCaptureProofEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_SHARED_CAPTURE_PROOF_ENABLED", false),
    memoryRuntimeLockIsolationEnabled: overrides.memoryRuntimeLockIsolationEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_RUNTIME_LOCK_ISOLATION_ENABLED", false),
    memoryHistorySearchEnabled: overrides.memoryHistorySearchEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_SEARCH_ENABLED", true),
    memoryLiteralFallbackEnabled: overrides.memoryLiteralFallbackEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_LITERAL_FALLBACK_ENABLED", false),
    memoryHistoryFusionEnabled: overrides.memoryHistoryFusionEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_FUSION_ENABLED", false),
    memoryHistoryDiversityEnabled: overrides.memoryHistoryDiversityEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_DIVERSITY_ENABLED", false),
    memoryHistoryParallelEnabled: overrides.memoryHistoryParallelEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_PARALLEL_ENABLED", false),
    memoryHistoryCompactEnabled: overrides.memoryHistoryCompactEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_COMPACT_ENABLED", false),
    memoryHistoryWideEnabled: overrides.memoryHistoryWideEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_WIDE_ENABLED", false),
    memoryHistoryDeadlineEnabled: overrides.memoryHistoryDeadlineEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_DEADLINE_ENABLED", false),
    memoryHistoryRetrievalV2Enabled: overrides.memoryHistoryRetrievalV2Enabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HISTORY_RETRIEVAL_V2_ENABLED", false),
    memorySearchHintEnabled: overrides.memorySearchHintEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_SEARCH_HINT_ENABLED", false),
    memoryPeopleAcrossProjectsEnabled: overrides.memoryPeopleAcrossProjectsEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_PEOPLE_ACROSS_PROJECTS_ENABLED", false),
    memoryFileSearchMinScore: Number(overrides.memoryFileSearchMinScore ?? process.env.OPEN_SCIENCE_MEMORY_FILE_SEARCH_MIN_SCORE ?? 0),
    memoryHumanSegmentsEnabled: overrides.memoryHumanSegmentsEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_HUMAN_SEGMENTS_ENABLED", false),
    memoryClinicalSegmentsEnabled: overrides.memoryClinicalSegmentsEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_CLINICAL_SEGMENTS_ENABLED", false),
    memoryAccountPresentationEnabled: overrides.memoryAccountPresentationEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_ACCOUNT_PRESENTATION_ENABLED", false),
    frontierSourcedInterestsEnabled: overrides.frontierSourcedInterestsEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_SOURCED_INTERESTS_ENABLED", false),
    memoryGoalStatusEnabled: overrides.memoryGoalStatusEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_GOAL_STATUS_ENABLED", false),
    memoryStandingInstructionsEnabled: overrides.memoryStandingInstructionsEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_STANDING_INSTRUCTIONS_ENABLED", false),
    memoryNormalizeNamesEnabled: overrides.memoryNormalizeNamesEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_NORMALIZE_NAMES_ENABLED", false),
    memoryCommitVerificationEnabled: overrides.memoryCommitVerificationEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_COMMIT_VERIFICATION_ENABLED", false),
    memoryObservationRecallEnabled: overrides.memoryObservationRecallEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_OBSERVATION_RECALL_ENABLED", false),
    memoryObservationInductionEnabled: overrides.memoryObservationInductionEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_OBSERVATION_INDUCTION_ENABLED", false),
    memoryPersonMergeEnabled: overrides.memoryPersonMergeEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_PERSON_MERGE_ENABLED", false),
    memoryKeepUnexplainedLinesEnabled: overrides.memoryKeepUnexplainedLinesEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_KEEP_UNEXPLAINED_LINES_ENABLED", false),
    memoryPersonAliasHintEnabled: overrides.memoryPersonAliasHintEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_PERSON_ALIAS_HINT_ENABLED", false),
    memorySafetyNotesMigrationEnabled: overrides.memorySafetyNotesMigrationEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_SAFETY_NOTES_MIGRATION_ENABLED", false),
    memoryProfileNameDedupeEnabled: overrides.memoryProfileNameDedupeEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_PROFILE_NAME_DEDUPE_ENABLED", false),
    memoryPreferenceReconcileEnabled: overrides.memoryPreferenceReconcileEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_PREFERENCE_RECONCILE_ENABLED", false),
    memoryPreferenceJudgeDailyCalls: boundedInteger(overrides.memoryPreferenceJudgeDailyCalls ?? process.env.OPEN_SCIENCE_MEMORY_PREFERENCE_JUDGE_DAILY_CALLS, 20, 0, 1000, "OPEN_SCIENCE_MEMORY_PREFERENCE_JUDGE_DAILY_CALLS"),
    memorySafetyNotesEnabled: overrides.memorySafetyNotesEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_SAFETY_NOTES_ENABLED", false),
    memoryOpeningIndexEnabled: overrides.memoryOpeningIndexEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_OPENING_INDEX_ENABLED", false),
    memoryOpeningByUseEnabled: overrides.memoryOpeningByUseEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_OPENING_BY_USE_ENABLED", false),
    // Zero uses the pinned plugin's current effective opening size, including its profile and listing cuts.
    memoryOpeningMaxChars: Number(overrides.memoryOpeningMaxChars ?? process.env.OPEN_SCIENCE_MEMORY_OPENING_MAX_CHARS ?? 0),
    memoryOpeningNewFileDays: Number(overrides.memoryOpeningNewFileDays ?? process.env.OPEN_SCIENCE_MEMORY_OPENING_NEW_FILE_DAYS ?? 30),
    memoryOpeningTopK: Number(overrides.memoryOpeningTopK ?? process.env.OPEN_SCIENCE_MEMORY_OPENING_TOP_K ?? 5),
  };
}

/**
 * The frontier feed's settings (「前沿动态」, plan §7.4) and the knowledge-source
 * plugin it reads, each checked at load.
 *
 * Hidden knowledge: every one of these is a lever an operator sets in `.env`,
 * and compose passes them value-less (unset is absent, so the code's default
 * applies). A value outside its range stops the process at start with the
 * variable's name, rather than turning into a 0 or a NaN that quietly changes
 * what the worker does — `Number("")` is 0, and a 0 ms poll is a busy loop.
 * An empty value reads as unset for the same reason.
 *
 * - The audience is `all` or `operators`: the one-week dry run (plan §10.5.10)
 *   shows the module to operators and the preview list only, while the whole
 *   pipeline runs in production.
 * - The model is one of the models the gateway certifies; the feed never names
 *   one the gateway would refuse at the first call.
 * - The token file is read by the plugin client on every call, so its path is
 *   all that is configured here; readiness says whether it can be read.
 *
 * @param {Record<string, any>} overrides
 */
function frontierSettings(overrides) {
  /** @param {string} key @param {string} name @param {unknown} fallback */
  const read = (key, name, fallback) => {
    if (overrides[key] !== undefined) return overrides[key];
    const value = process.env[name];
    return value == null || value === "" ? fallback : value;
  };
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const integer = (key, name, fallback, min, max) => {
    const value = read(key, name, fallback);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(value)}.`);
    }
    return number;
  };
  const audience = String(read("frontierAudience", "OPEN_SCIENCE_FRONTIER_AUDIENCE", "all")).trim().toLowerCase();
  if (!["all", "operators"].includes(audience)) {
    throw new Error(`OPEN_SCIENCE_FRONTIER_AUDIENCE must be "all" or "operators", got ${JSON.stringify(audience)}.`);
  }
  const model = String(read("frontierModel", "OPEN_SCIENCE_FRONTIER_MODEL", defaultDeepSeekModel)).trim();
  if (!supportedDeepSeekModels.has(model)) {
    throw new Error(`OPEN_SCIENCE_FRONTIER_MODEL must be one of ${[...supportedDeepSeekModels].join(", ")}, got ${JSON.stringify(model)}.`);
  }
  const dailyTime = String(read("frontierDailyTime", "OPEN_SCIENCE_FRONTIER_DAILY_TIME", "07:30")).trim();
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) {
    throw new Error(`OPEN_SCIENCE_FRONTIER_DAILY_TIME must be HH:MM, got ${JSON.stringify(dailyTime)}.`);
  }
  const timeZone = String(read("frontierTimeZone", "OPEN_SCIENCE_FRONTIER_TIMEZONE", "Asia/Shanghai")).trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
  } catch {
    throw new Error(`OPEN_SCIENCE_FRONTIER_TIMEZONE must be an IANA time zone, got ${JSON.stringify(timeZone)}.`);
  }
  // FRONTIER_DAILY_BUDGET_CNY_DEFAULT (frontierPipeline.mjs, with the reasoning): the owner's ¥300 of 2026-10-22.
  const budgetValue = read("frontierDailyBudgetCny", "OPEN_SCIENCE_FRONTIER_DAILY_BUDGET_CNY", 300);
  const budget = Number(budgetValue);
  if (!Number.isFinite(budget) || budget < 0 || budget > 10_000) {
    throw new Error(`OPEN_SCIENCE_FRONTIER_DAILY_BUDGET_CNY must be a number from 0 to 10000, got ${JSON.stringify(budgetValue)}.`);
  }
  const pluginUrl = String(read("knowledgePluginUrl", "OPEN_SCIENCE_KNOWLEDGE_PLUGIN_URL", "")).trim().replace(/\/+$/, "");
  if (pluginUrl) {
    let parsed = null;
    try { parsed = new URL(pluginUrl); } catch { parsed = null; }
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("OPEN_SCIENCE_KNOWLEDGE_PLUGIN_URL must be an http(s) origin with an optional path and no credentials.");
    }
  }
  const tokenFile = String(read("knowledgePluginTokenFile", "OPEN_SCIENCE_KNOWLEDGE_PLUGIN_TOKEN_FILE", "/run/secrets/knowledge-plugin-token")).trim();
  if (tokenFile && !path.isAbsolute(tokenFile)) {
    throw new Error("OPEN_SCIENCE_KNOWLEDGE_PLUGIN_TOKEN_FILE must be an absolute path.");
  }
  const minContract = String(read("knowledgePluginMinContract", "OPEN_SCIENCE_KNOWLEDGE_PLUGIN_MIN_CONTRACT", "1.0")).trim();
  if (!/^\d{1,4}\.\d{1,4}(?:\.\d{1,6})?$/.test(minContract)) {
    throw new Error(`OPEN_SCIENCE_KNOWLEDGE_PLUGIN_MIN_CONTRACT must be MAJOR.MINOR, got ${JSON.stringify(minContract)}.`);
  }
  return {
    // Off by default: it needs PostgreSQL, an operator account to bill its
    // model calls to, and — to show anything — the plugin.
    frontierEnabled: overrides.frontierEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_ENABLED", false),
    frontierAudience: audience,
    // Accounts that see the module under `operators` without being operators: a person who verifies the dry run without operator rights.
    frontierPreviewUsers: overrides.frontierPreviewUsers ?? listEnv("OPEN_SCIENCE_FRONTIER_PREVIEW_USERS"),
    frontierPollMs: integer("frontierPollMs", "OPEN_SCIENCE_FRONTIER_POLL_MS", 5_000, 1_000, 3_600_000),
    // How long a pipeline stage that found nothing owed rests before scanning again (frontierPipeline.mjs `#stage`). 0 never rests.
    frontierIdleStageRecheckMs: integer("frontierIdleStageRecheckMs", "OPEN_SCIENCE_FRONTIER_IDLE_STAGE_RECHECK_MS", 120_000, 0, 3_600_000),
    frontierLeaseMs: integer("frontierLeaseMs", "OPEN_SCIENCE_FRONTIER_LEASE_MS", 600_000, 60_000, 86_400_000),
    frontierModel: model,
    frontierDailyTime: dailyTime,
    frontierNotifyBatch: integer("frontierNotifyBatch", "OPEN_SCIENCE_FRONTIER_NOTIFY_BATCH", 50, 1, 200),
    frontierSafetyScanBatch: integer("frontierSafetyScanBatch", "OPEN_SCIENCE_FRONTIER_SAFETY_SCAN_BATCH", 100, 1, 500),
    frontierTimeZone: timeZone,
    // The pipeline's own model money per day (frontierPipeline.mjs gates on
    // it: past 80% only urgent items are edited, past 100% none); 0 is no
    // cap, as every spend limit on this platform reads 0.
    frontierDailyBudgetCny: budget,
    frontierProcessConcurrency: integer("frontierProcessConcurrency", "OPEN_SCIENCE_FRONTIER_PROCESS_CONCURRENCY", 2, 1, 8),
    frontierOffpeak: overrides.frontierOffpeak ?? boolEnv("OPEN_SCIENCE_FRONTIER_OFFPEAK", false),
    // FRONTIER_SELECT_THRESHOLD_DEFAULT (frontierPipeline.mjs, where its calibration is written).
    frontierSelectThreshold: integer("frontierSelectThreshold", "OPEN_SCIENCE_FRONTIER_SELECT_THRESHOLD", 64, 0, 100),
    // The preprint lane (owner ruling 2026-10-10, review B D-08): preprint servers cannot reach the line by arithmetic, so each day
    // the best of them are selected anyway, up to this many (0 = no lane), at or above this total — two places inside the genre mix's
    // research group since ct-mix (2026-10-24); a company newsroom's release takes the industry group's floor instead.
    // FRONTIER_PREPRINT_LANE_PER_DAY_DEFAULT and FRONTIER_PREPRINT_LANE_MIN_SCORE_DEFAULT (frontierPipeline.mjs, with the reasoning).
    frontierPreprintLanePerDay: integer("frontierPreprintLanePerDay", "OPEN_SCIENCE_FRONTIER_PREPRINT_LANE_PER_DAY", 2, 0, 10),
    frontierPreprintLaneMinScore: integer("frontierPreprintLaneMinScore", "OPEN_SCIENCE_FRONTIER_PREPRINT_LANE_MIN_SCORE", 50, 0, 100),
    // The most safety pushes one reader receives in a day (owner ruling 2026-10-10: a Class I recall and a boxed-warning alert now go to
    // every reader with the push on). FRONTIER_SAFETY_PUSH_DAILY_CAP_DEFAULT (frontierNotifications.mjs, with the reasoning).
    frontierSafetyPushDailyCap: integer("frontierSafetyPushDailyCap", "OPEN_SCIENCE_FRONTIER_SAFETY_PUSH_DAILY_CAP", 3, 1, 50),
    // The cosine, in hundredths, an item's embedding must reach against a typed follow's words for the embedding leg to match it
    // (c3-watch 2026-10-25; only a follow with no key takes the leg). FRONTIER_FOLLOW_MIN_COSINE_DEFAULT (frontierFollowMatches.mjs).
    frontierFollowMinCosinePercent: integer("frontierFollowMinCosinePercent", "OPEN_SCIENCE_FRONTIER_FOLLOW_MIN_COSINE_PERCENT", 55, 30, 95),
    // Lead triggers (ct-mix 2026-10-24, frontierLeads.mjs): the feed searches the open web through the platform's gateway for
    // what it is missing and hands the pages to the knowledge plugin. On with the module (it needs a web-search engine and
    // the plugin); a day's searches are capped here (FRONTIER_LEADS_DAILY_QUERIES_DEFAULT), each booked under purpose
    // `frontier` and held to the module's daily budget; 0 makes none.
    frontierLeadsEnabled: overrides.frontierLeadsEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_LEADS_ENABLED", true),
    // c3-primary 2026-10-25: a top journal's research paper with no text is read through the published reports of it
    // (frontierPrimaryReports.mjs), and its dropped entries are asked of the plugin again for twenty-one days.
    frontierPrimaryReportsEnabled: overrides.frontierPrimaryReportsEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_PRIMARY_REPORTS_ENABLED", true),
    // rd-server 2026-10-31 (frontierPostText.mjs): a crawl post that says nothing in its text but has pictures is read through the document
    // parser once (the words in its first pictures, at most FRONTIER_POST_LIMITS.postsPerRound posts a round) and written up from them. On
    // where the parser is configured; false leaves such a post out (it has nothing to show).
    frontierPostPicturesEnabled: overrides.frontierPostPicturesEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_POST_PICTURES_ENABLED", true),
    frontierLeadsDailyQueries: integer("frontierLeadsDailyQueries", "OPEN_SCIENCE_FRONTIER_LEADS_DAILY_QUERIES", 120, 0, 1000),
    // c2-leads 2026-10-25 (frontierTopics.mjs): the outside-event trigger — the public hot lists the knowledge plugin reads, a
    // grouping call and a topic call on deepseek-flash under purpose `frontier` and the module's budget, topics with their
    // searches (0.15 of the leads' day) and overview. On with the leads; false makes no topic (the stop rule is in the module).
    frontierOutsideEventEnabled: overrides.frontierOutsideEventEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_OUTSIDE_EVENT_ENABLED", true),
    // c3-faith 2026-10-25 (frontierStudyFacts.mjs, frontierFaith.mjs): the study facts of paper, preprint, trial and conference items
    // (one flash call each, every field anchored to a quotation code found) and the check of a written 导读 or 要点 against them
    // (a second call, one repair by the writer, the sentence that still mismatches removed; a card summary is trimmed, never rewritten).
    // Both under purpose `frontier` and the module's budget. The check needs the facts; false on the first makes neither, false on the
    // second keeps the facts only.
    frontierStudyFactsEnabled: overrides.frontierStudyFactsEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_STUDY_FACTS_ENABLED", true),
    frontierFaithEnabled: overrides.frontierFaithEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_FAITH_ENABLED", true),
    // The re-clustering sweep (c3-cluster 2026-10-25, frontierRecluster.mjs): pairs of events it asks the model about in one run
    // (every ten minutes, only while the day's budget is ok, deepseek-flash under purpose `frontier`); 0 makes none.
    frontierReclusterMaxPairs: integer("frontierReclusterMaxPairs", "OPEN_SCIENCE_FRONTIER_RECLUSTER_MAX_PAIRS", 40, 0, 400),
    // Events one reader's page may report a minute (frontierInteractions.mjs FRONTIER_EVENTS_PER_MINUTE_DEFAULT, with the reasoning):
    // a resource limit on the events route, past which the page keeps its queue and tries again.
    frontierEventsPerMinute: integer("frontierEventsPerMinute", "OPEN_SCIENCE_FRONTIER_EVENTS_PER_MINUTE", 300, 10, 10_000),
    knowledgePluginUrl: pluginUrl,
    knowledgePluginTokenFile: tokenFile,
    knowledgePluginPollMs: integer("knowledgePluginPollMs", "OPEN_SCIENCE_KNOWLEDGE_PLUGIN_POLL_MS", 60_000, 5_000, 3_600_000),
    knowledgePluginTimeoutMs: integer("knowledgePluginTimeoutMs", "OPEN_SCIENCE_KNOWLEDGE_PLUGIN_TIMEOUT_MS", 8_000, 1_000, 60_000),
    knowledgePluginMinContract: minContract,
  };
}

/**
 * The evidence card source of the topic zones: \`none\` (the default) or \`external\`. Anything else is refused by name.
 * @param {unknown} value
 * @returns {"none" | "external"}
 */
function evidenceCardProvider(value) {
  if (value == null || value === "") return "none";
  if (value === "none" || value === "external") return value;
  throw new Error(`OPEN_SCIENCE_EVIDENCE_CARD_PROVIDER must be none or external, got ${JSON.stringify(value)}.`);
}

/**
 * The evidence zones' public pages and the prediction registry's switch (evidence-flywheel plan §5.1, §9, B7, 2026-10-05; the platform's
 * own evidence programme and its recalculation cards were deleted on 2026-10-29, when the platform stopped writing cards),
 * each checked at load, with the discipline of the frontier's: a lever an operator sets in `.env`, passed
 * value-less by compose (unset is absent, so the default here applies), and a value outside its range
 * stops the process at start with the variable's name rather than turning into a 0 or a NaN.
 *
 * - The public pages are off by default; `OPEN_SCIENCE_EVIDENCE_PUBLIC_INDEXABLE` is a second, separate
 *   lever and also off: until the owner has chosen a domain the pages say `noindex` and no sitemap is
 *   served, so a page reachable by IP address can never become a search result by accident.
 * - `OPEN_SCIENCE_EVIDENCE_PUBLIC_BASE_PATH` says where the public pages, their API, the sitemap and the feed are served: `/evidence`
 *   (the plan's address for the eventual domain, the default) or `/evimed-evidence`, for a deployment on a numeric address whose own
 *   `/evidence/` belongs to another product. A closed choice; anything else stops the start by the variable's name.
 * - These are the levers only. What reads them — the public routes — must do nothing at all, and answer 404 by its own code, while
 *   its switch is off.
 *
 * @param {Record<string, any>} overrides
 */
function evidenceSettings(overrides) {
  /** @param {string} key @param {string} name @param {unknown} fallback */
  const read = (key, name, fallback) => {
    if (overrides[key] !== undefined) return overrides[key];
    const value = process.env[name];
    return value == null || value === "" ? fallback : value;
  };
  const publicBasePath = read("evidencePublicBasePath", "OPEN_SCIENCE_EVIDENCE_PUBLIC_BASE_PATH", EVIDENCE_PUBLIC_BASE_PATHS[0]);
  if (typeof publicBasePath !== "string" || !EVIDENCE_PUBLIC_BASE_PATHS.includes(publicBasePath)) {
    throw new Error(`OPEN_SCIENCE_EVIDENCE_PUBLIC_BASE_PATH must be one of ${EVIDENCE_PUBLIC_BASE_PATHS.join(", ")}, got ${JSON.stringify(publicBasePath)}.`);
  }
  /**
   * A whole-number lever with a floor and a ceiling that keep its rule true.
   * @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max
   */
  const whole = (key, name, fallback, min, max) => {
    const raw = read(key, name, fallback);
    const number = Number(raw);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(raw)}.`);
    }
    return number;
  };
  return {
    // The prediction registry (flywheel F25): time-stamped registrations of predictions for trials in progress, scored when the trial's result
    // is published. Off by default; with it off no registration is read or written and no route answers.
    predictionRegistryEnabled: overrides.predictionRegistryEnabled ?? boolEnv("OPEN_SCIENCE_PREDICTION_REGISTRY_ENABLED", false),
    evidencePublicWebEnabled: overrides.evidencePublicWebEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_PUBLIC_WEB_ENABLED", false),
    evidencePublicIndexable: overrides.evidencePublicIndexable ?? boolEnv("OPEN_SCIENCE_EVIDENCE_PUBLIC_INDEXABLE", false),
    // Where the public pages, their API, the sitemap and the feed are served (see the note above): `/evidence` or `/evimed-evidence`.
    evidencePublicBasePath: publicBasePath,
    // What one address may fetch of the public pages and the read-only API in a minute (the pages are outside `/api/`, so the API's own
    // limiter never sees them). A crawler that behaves is far under it; a scraper that does not is answered 429 with Retry-After.
    evidencePublicRatePerMinute: whole("evidencePublicRatePerMinute", "OPEN_SCIENCE_EVIDENCE_PUBLIC_RATE_PER_MINUTE", 120, 10, 100_000),
  };
}

/**
 * The incentive hook of the co-creation loop (evidence-flywheel plan §5.2, F07, 2026-10-05): a card cited by other
 * accounts' research a named number of times (`EVIDENCE_CITATION_MILESTONES`) may be thanked with a gifted lot of
 * 灵豆. Interface only: the owner has not chosen an amount, so the switch is off, the amount is 0, and while either
 * stands the hook neither reads nor writes anything. A value outside its range stops the start by its name.
 *
 * @param {Record<string, any>} overrides
 */
function evidenceCitationGiftSettings(overrides) {
  const value = overrides.evidenceCitationGiftAmount ?? process.env.OPEN_SCIENCE_EVIDENCE_CITATION_GIFT_AMOUNT;
  const amount = value == null || value === "" ? 0 : Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 10_000) {
    throw new Error(`OPEN_SCIENCE_EVIDENCE_CITATION_GIFT_AMOUNT must be a number from 0 to 10000, got ${JSON.stringify(value)}.`);
  }
  return {
    evidenceCitationGiftEnabled: overrides.evidenceCitationGiftEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_CITATION_GIFT_ENABLED", false),
    evidenceCitationGiftAmount: amount,
  };
}

/**
 * Keeping the evidence zones' cards current and answering a reader's challenge (evidence-flywheel plan 2026-10-05 §5.4, F13, F14, §2.5),
 * each lever checked at load with the discipline of the public pages' above.
 *
 * - `OPEN_SCIENCE_EVIDENCE_UPKEEP_ENABLED` (off): the watch for new evidence and source changes, the follow-ups and notices it causes, the
 *   public change log, readers' challenges and a producer's retirement of a card. Off, none of it exists: no loop ticks, no table of it is read,
 *   and its routes answer 404 `evidence_upkeep_not_enabled`. (Finding a zone's candidates by shared keys instead of a title substring, and
 *   refusing automation on a product zone, are corrections of the existing editor and do not wait for this switch.)
 * - `OPEN_SCIENCE_EVIDENCE_UPKEEP_BATCH` (20) cards the watch checks per pass and `OPEN_SCIENCE_EVIDENCE_UPKEEP_INTERVAL_HOURS` (24) the least
 *   time between two checks of one card: the watch reads the frontier feed's index and the source-change record, so this is a bound on the
 *   database's work, not on how soon a retraction is noticed (the source-change feed is polled apart from it).
 * - `OPEN_SCIENCE_EVIDENCE_CHALLENGES_PER_DAY` (10): the challenges one reader may file in a day; each one on a platform card costs a model call.
 * - `OPEN_SCIENCE_EVIDENCE_CHALLENGE_DAILY_BUDGET_CNY` (5): the most the platform's judging of readers' challenges may spend in a day, across every
 *   reader (`evidenceBudget.mjs`, counted from the usage ledger by the judgements' own run scopes). Beyond it a challenge waits, and the reader is told
 *   so (「已收到，排队复核」); 0 is no ceiling. It is the challenges' own day.
 * - `OPEN_SCIENCE_EVIDENCE_VERIFY_READS_PER_DAY` (60): the sources the platform reads for one account in a rolling day when the account asks it to
 *   verify a card's sources (`evidenceSourceVerification.mjs`). Not part of the upkeep: that request is the frontier's and works with the upkeep off.
 *
 * @param {Record<string, any>} overrides
 */
function evidenceUpkeepSettings(overrides) {
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const whole = (key, name, fallback, min, max) => {
    const raw = overrides[key] !== undefined ? overrides[key] : process.env[name];
    const value = raw == null || raw === "" ? fallback : Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(raw)}.`);
    return value;
  };
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const cny = (key, name, fallback, min, max) => {
    const raw = overrides[key] !== undefined ? overrides[key] : process.env[name];
    const value = raw == null || raw === "" ? fallback : Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be a number from ${min} to ${max}, got ${JSON.stringify(raw)}.`);
    return Math.round(value * 100) / 100;
  };
  return {
    evidenceUpkeepEnabled: overrides.evidenceUpkeepEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_UPKEEP_ENABLED", false),
    evidenceUpkeepBatch: whole("evidenceUpkeepBatch", "OPEN_SCIENCE_EVIDENCE_UPKEEP_BATCH", 20, 1, 200),
    evidenceUpkeepIntervalHours: whole("evidenceUpkeepIntervalHours", "OPEN_SCIENCE_EVIDENCE_UPKEEP_INTERVAL_HOURS", 24, 1, 720),
    evidenceChallengesPerDay: whole("evidenceChallengesPerDay", "OPEN_SCIENCE_EVIDENCE_CHALLENGES_PER_DAY", 10, 1, 100),
    evidenceVerifyReadsPerDay: whole("evidenceVerifyReadsPerDay", "OPEN_SCIENCE_EVIDENCE_VERIFY_READS_PER_DAY", 60, 1, 1000),
    evidenceChallengeDailyBudgetCny: cny("evidenceChallengeDailyBudgetCny", "OPEN_SCIENCE_EVIDENCE_CHALLENGE_DAILY_BUDGET_CNY", 5, 0, 1000),
  };
}

/**
 * A non-negative whole number from the overrides or the environment; anything else is a misconfiguration that stops the process by name.
 * @param {Record<string, any>} overrides @param {string} key @param {string} name @param {number} fallback
 * @returns {number}
 */
function countSetting(overrides, key, name, fallback) {
  const raw = overrides[key] !== undefined ? overrides[key] : process.env[name];
  const value = raw == null || raw === "" ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number of at least 0, got ${JSON.stringify(raw)}.`);
  return value;
}

/** @param {any} overrides @param {string} key @param {string} name @param {number} fallback */
function probabilitySetting(overrides, key, name, fallback) {
  const raw = overrides[key] ?? process.env[name];
  const value = raw == null || raw === "" ? fallback : Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} must be a number from 0 to 1.`);
  return value;
}

/**
 * What the evidence flywheel's learning loop and its figures switch on (evidence-flywheel plan §5.2, §5.5, §11, 2026-10-06), each off by default
 * (the official promotion, on since 2026-10-25, is the one that is on) and each doing nothing at all while off — no table read, no timer, and a route that answers 404 by the module's own "not enabled" code.
 *
 * - `OPEN_SCIENCE_EVIDENCE_FLYWHEEL_METRICS_ENABLED` (off): the operator's `GET /api/ops/evidence-flywheel` and the `open_science_evidence_flywheel_*`
 *   families. It reads existing tables only; it is a switch because a scrape that verifies cards is database work an operator chooses to ask for.
 * - `OPEN_SCIENCE_LEARNING_EVIDENCE_OUTCOMES_ENABLED` (off): what becomes of a published card — a correction, a withdrawal — goes back into learning: an incident
 *   document for the eval corpus and an observation on the methods of the run that produced it. Ticked by the learning worker's housekeeping timer, so it
 *   needs the learning loop on; off, no table is read and no timer exists. `OPEN_SCIENCE_LEARNING_EVIDENCE_OUTCOMES_BATCH` (25, at most 200) is the
 *   change-log entries one pass reads: a bound on the database's work, not on how soon an outcome is noticed.
 * - `OPEN_SCIENCE_OFFICIAL_PROMOTION_ENABLED` (on): a method the learning loop wrote for a person that holds no personal or project fact may join the platform's
 *   pack 「大家的做法」 (`officialPromotion.mjs`), after the code's field checks, a generality judge, a harm judge, the author rule and an independent re-check by a
 *   model of another family. It needs the learning loop on and a review provider that is not DeepSeek: with none, nothing is considered and nothing is spent.
 *   `OPEN_SCIENCE_OFFICIAL_PROMOTION_PER_DAY` (3, at most 30) bounds the methods re-checked and activated in a day, each a model call of the platform's own.
 *   An account is a voice only when it is at least `OPEN_SCIENCE_OFFICIAL_PROMOTION_MIN_ACCOUNT_AGE_DAYS` days old (14) and has finished
 *   `OPEN_SCIENCE_OFFICIAL_PROMOTION_MIN_FINISHED_RUNS` runs of its own (3) — the author of a method that waits for a second account and the second
 *   account alike, and the author again when the method is re-checked — because accounts register themselves: two accounts made minutes apart (an
 *   acceptance harness's, on 2026-10-27) corroborated each other and put a test conversation's method on every account's shelf.
 *   (This replaced the platform handbook path, `OPEN_SCIENCE_LEARNING_PLATFORM_HANDBOOKS_*`, whose one producer was a repaired delivery read at share 0; 2026-10-25.)
 *
 * @param {Record<string, any>} overrides
 */
function evidenceFlywheelSettings(overrides) {
  const promotionRaw = overrides.officialPromotionPerDay !== undefined ? overrides.officialPromotionPerDay : process.env.OPEN_SCIENCE_OFFICIAL_PROMOTION_PER_DAY;
  const promotionPerDay = promotionRaw == null || promotionRaw === "" ? 3 : Number(promotionRaw);
  if (!Number.isSafeInteger(promotionPerDay) || promotionPerDay < 1 || promotionPerDay > 30) throw new Error(`OPEN_SCIENCE_OFFICIAL_PROMOTION_PER_DAY must be a whole number from 1 to 30, got ${JSON.stringify(promotionRaw)}.`);
  /** @param {string} key @param {string} name @param {number} fallback @param {number} max */
  const standingFloor = (key, name, fallback, max) => {
    const raw = overrides[key] !== undefined ? overrides[key] : process.env[name];
    const value = raw == null || raw === "" ? fallback : Number(raw);
    if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error(`${name} must be a whole number from 0 to ${max}, got ${JSON.stringify(raw)}.`);
    return value;
  };
  const batchRaw = overrides.learningEvidenceOutcomesBatch !== undefined ? overrides.learningEvidenceOutcomesBatch : process.env.OPEN_SCIENCE_LEARNING_EVIDENCE_OUTCOMES_BATCH;
  const outcomesBatch = batchRaw == null || batchRaw === "" ? 25 : Number(batchRaw);
  if (!Number.isSafeInteger(outcomesBatch) || outcomesBatch < 1 || outcomesBatch > 200) throw new Error(`OPEN_SCIENCE_LEARNING_EVIDENCE_OUTCOMES_BATCH must be a whole number from 1 to 200, got ${JSON.stringify(batchRaw)}.`);
  return {
    evidenceFlywheelMetricsEnabled: overrides.evidenceFlywheelMetricsEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_FLYWHEEL_METRICS_ENABLED", false),
    learningEvidenceOutcomesEnabled: overrides.learningEvidenceOutcomesEnabled ?? boolEnv("OPEN_SCIENCE_LEARNING_EVIDENCE_OUTCOMES_ENABLED", false),
    learningEvidenceOutcomesBatch: outcomesBatch,
    officialPromotionEnabled: overrides.officialPromotionEnabled ?? boolEnv("OPEN_SCIENCE_OFFICIAL_PROMOTION_ENABLED", true),
    officialPromotionPerDay: promotionPerDay,
    officialPromotionMinAccountAgeDays: standingFloor("officialPromotionMinAccountAgeDays", "OPEN_SCIENCE_OFFICIAL_PROMOTION_MIN_ACCOUNT_AGE_DAYS", 14, 365),
    officialPromotionMinFinishedRuns: standingFloor("officialPromotionMinFinishedRuns", "OPEN_SCIENCE_OFFICIAL_PROMOTION_MIN_FINISHED_RUNS", 3, 1000),
  };
}

/**
 * Sharing memory inside the platform (evidence-flywheel plan §7, F17-F19, 2026-10-05), each lever checked at load with
 * the discipline of the frontier's: passed value-less by compose, and a value outside its range stops the process at
 * start with the variable's name.
 *
 * - Every line has its own switch. Sharing is on (owner ruling 2026-10-10, "memory-capsule sharing stays on"; the default was false until
 *   2026-10-23, which contradicted it): `OPEN_SCIENCE_CAPSULE_SHARE_ENABLED` for sharing a capsule with other accounts (deliveries, links,
 *   take-downs: off, those routes answer 404 `capsule_share_not_enabled`, nothing of them is composed or read, and the share panel is
 *   hidden through `features.capsuleShare`). The API-only stack pins it off (`docker-compose.api-only.yml`: it has no people to share
 *   between), and the Agent Skills method pack and the encrypted file export are not behind it. The zone subscription is still off until an
 *   operator turns it on, `OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_ENABLED`, which also needs the frontier on.
 * - A share link lives `OPEN_SCIENCE_CAPSULE_SHARE_LINK_TTL_DAYS` days (30) and is used at most
 *   `OPEN_SCIENCE_CAPSULE_SHARE_LINK_MAX_USES` times (20): both are the default and the ceiling an owner may ask for, because
 *   a link that never ends is a pack nobody can take back without remembering it exists.
 * - A new author's share does not feed platform learning until `OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_ACCOUNTS` other
 *   accounts (3) have imported it and kept it enabled for `OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_KEPT_DAYS` days (14)
 *   without disabling it. An account counts only when it is at least `OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_ACCOUNT_AGE_DAYS`
 *   days old (14) and has finished `OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_FINISHED_RUNS` runs (3), because accounts register
 *   themselves and three of them are cheap (2026-10-10 review, C4b); a keeper that does not count is a counter, never a refusal.
 *   Zero asks nothing of an account. All of it is the write-side defence of plan §7: nothing is filtered at reading time.
 * - An account may deliver to others at most `OPEN_SCIENCE_CAPSULE_SHARE_DELIVERIES_PER_DAY` times in a day (50): a limit that
 *   protects other people's inboxes, not an opinion about what is shared.
 * - What bounds the capsule store itself, whether or not sharing is on (review C4e; each was a constant): a password-wrapped pack
 *   costs a memory-hard derivation (128 MiB) on a pool thread of this one process, so `OPEN_SCIENCE_CAPSULE_KDF_CONCURRENCY` (1)
 *   run at once, `OPEN_SCIENCE_CAPSULE_KDF_MAX_WAITING` (6) accounts may wait for one and none waits longer than
 *   `OPEN_SCIENCE_CAPSULE_KDF_MAX_WAIT_MS` (10 s) — past either the request is refused with a retry hint, which the counter
 *   `open_science_capsule_password_refused_total` tells apart; and an account keeps at most `OPEN_SCIENCE_CAPSULE_MAX_LIVE_SNAPSHOTS`
 *   (300) live snapshots, each a file of up to 2 MiB, counted by `open_science_capsule_share_refused_total{reason="snapshot_limit"}`.
 * - Subscribing a project to an evidence zone is off by default and needs the frontier as well (`OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_ENABLED`):
 *   with the frontier off there is no zone to read. A project holds at most
 *   `OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_MAX_PER_PROJECT` subscriptions (5) and a recall carries at most
 *   `OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_MAX_ITEMS` cards of them (6).
 *
 * @param {Record<string, any>} overrides
 * @param {boolean} frontierEnabled
 */
function memorySharingSettings(overrides, frontierEnabled) {
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const integer = (key, name, fallback, min, max) => {
    const raw = overrides[key] !== undefined ? overrides[key] : (process.env[name] == null || process.env[name] === "" ? fallback : process.env[name]);
    const number = Number(raw);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(raw)}.`);
    }
    return number;
  };
  return {
    capsuleShareEnabled: overrides.capsuleShareEnabled ?? boolEnv("OPEN_SCIENCE_CAPSULE_SHARE_ENABLED", true),
    capsuleShareLinkTtlDays: integer("capsuleShareLinkTtlDays", "OPEN_SCIENCE_CAPSULE_SHARE_LINK_TTL_DAYS", 30, 1, 365),
    capsuleShareLinkMaxUses: integer("capsuleShareLinkMaxUses", "OPEN_SCIENCE_CAPSULE_SHARE_LINK_MAX_USES", 20, 1, 1000),
    capsuleShareCorroborationMinAccounts: integer("capsuleShareCorroborationMinAccounts", "OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_ACCOUNTS", 3, 1, 100),
    capsuleShareCorroborationKeptDays: integer("capsuleShareCorroborationKeptDays", "OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_KEPT_DAYS", 14, 1, 365),
    capsuleShareCorroborationMinAccountAgeDays: integer("capsuleShareCorroborationMinAccountAgeDays", "OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_ACCOUNT_AGE_DAYS", 14, 0, 365),
    capsuleShareCorroborationMinFinishedRuns: integer("capsuleShareCorroborationMinFinishedRuns", "OPEN_SCIENCE_CAPSULE_SHARE_CORROBORATION_MIN_FINISHED_RUNS", 3, 0, 1000),
    capsuleShareDeliveriesPerDay: integer("capsuleShareDeliveriesPerDay", "OPEN_SCIENCE_CAPSULE_SHARE_DELIVERIES_PER_DAY", 50, 1, 1000),
    capsuleKdfConcurrency: integer("capsuleKdfConcurrency", "OPEN_SCIENCE_CAPSULE_KDF_CONCURRENCY", 1, 1, 4),
    capsuleKdfMaxWaiting: integer("capsuleKdfMaxWaiting", "OPEN_SCIENCE_CAPSULE_KDF_MAX_WAITING", 6, 0, 100),
    capsuleKdfMaxWaitMs: integer("capsuleKdfMaxWaitMs", "OPEN_SCIENCE_CAPSULE_KDF_MAX_WAIT_MS", 10_000, 100, 60_000),
    capsuleMaxLiveSnapshots: integer("capsuleMaxLiveSnapshots", "OPEN_SCIENCE_CAPSULE_MAX_LIVE_SNAPSHOTS", 300, 1, 5000),
    // The platform's official starter packs from 「EviMed 证据中心」 (`officialPacks.mjs`, owner decision 2026-10-25): published once at start, held by every
    // ordinary account on its shelf, the lowest tier of the methods a run is offered. Off, none is published, copied or mounted (copies an account
    // already holds stay on its shelf and are mounted by nothing).
    officialPacksEnabled: overrides.officialPacksEnabled ?? boolEnv("OPEN_SCIENCE_OFFICIAL_PACKS_ENABLED", true),
    // Topic zones of 证据专区 (owner 2026-10-29): each zone a topic of two or three keywords, its items assigned by the model, its
    // 最新进展 written daily. Off, the zones keep their pages and the directory, and nothing is assigned or written.
    evidenceZoneTopicsEnabled: frontierEnabled && (overrides.evidenceZoneTopicsEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_ZONE_TOPICS_ENABLED", true)),
    // How many 我的专区 one account may keep (owner 2026-10-29: 30, every one written daily).
    evidenceUserZonesMax: integer("evidenceUserZonesMax", "OPEN_SCIENCE_EVIDENCE_USER_ZONES_MAX", 30, 1, 200),
    // The planner that makes and keeps the platform's zones (the first 30 when there are none, then a weekly pass).
    evidenceZonePlannerEnabled: frontierEnabled && (overrides.evidenceZonePlannerEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_ZONE_PLANNER_ENABLED", true)),
    evidenceZoneSeedCount: integer("evidenceZoneSeedCount", "OPEN_SCIENCE_EVIDENCE_ZONE_SEED_COUNT", 30, 0, 100),
    // How many times an hour a reader's word on an item of a zone (算 / 不算) may send the item back to the model for a second judgement
    // (`evidenceZoneMembership.mjs`): a bound on the model spend one reader can cause, not an opinion about the word. 0 judges none again.
    evidenceZoneFeedbackRejudgesPerHour: integer("evidenceZoneFeedbackRejudgesPerHour", "OPEN_SCIENCE_EVIDENCE_ZONE_FEEDBACK_REJUDGES_PER_HOUR", 20, 0, 1000),
    // Where a zone's evidence cards come from (owner 2026-10-29: the platform writes none; a team interface will supply them).
    // `none` shows no cards; `external` reads a configured supplier.
    evidenceCardProvider: evidenceCardProvider(overrides.evidenceCardProvider ?? process.env.OPEN_SCIENCE_EVIDENCE_CARD_PROVIDER),
    evidenceCardMysqlCredentialsFile: overrides.evidenceCardMysqlCredentialsFile ?? process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_CREDENTIALS_FILE ?? "",
    evidenceCardMysqlHost: String(overrides.evidenceCardMysqlHost ?? process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_HOST ?? "").trim(),
    evidenceCardMysqlPort: integer("evidenceCardMysqlPort", "OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_PORT", 3306, 1, 65535),
    evidenceCardMysqlUser: String(overrides.evidenceCardMysqlUser ?? process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_USER ?? "").trim(),
    evidenceCardMysqlPassword: String(overrides.evidenceCardMysqlPassword ?? process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_PASSWORD ?? ""),
    evidenceCardMysqlDatabase: String(overrides.evidenceCardMysqlDatabase ?? process.env.OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_DATABASE ?? "").trim(),
    // Bidirectional public evidence-zone sync (PG <-> legacy Java API / read-only MySQL). Opt-in by default.
    evidenceZoneSyncEnabled: frontierEnabled && (overrides.evidenceZoneSyncEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_ENABLED", false)),
    evidenceZoneSyncAccountFile: overrides.evidenceZoneSyncAccountFile ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_ACCOUNT_FILE ?? "",
    evidenceZoneSyncApiBaseUrl: String(overrides.evidenceZoneSyncApiBaseUrl ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_API_BASE_URL ?? "").trim(),
    evidenceZoneSyncToken: String(overrides.evidenceZoneSyncToken ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_TOKEN ?? "").trim(),
    evidenceZoneSyncLoginUrl: String(overrides.evidenceZoneSyncLoginUrl ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_LOGIN_URL ?? "").trim(),
    evidenceZoneSyncUsername: String(overrides.evidenceZoneSyncUsername ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_USERNAME ?? "").trim(),
    evidenceZoneSyncPassword: String(overrides.evidenceZoneSyncPassword ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_PASSWORD ?? ""),
    evidenceZoneSyncDefaultImagePath: String(overrides.evidenceZoneSyncDefaultImagePath ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_DEFAULT_IMAGE_PATH ?? "").trim(),
    evidenceZoneSyncGeneratePictureUrl: String(overrides.evidenceZoneSyncGeneratePictureUrl ?? process.env.OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_GENERATE_PICTURE_URL ?? "").trim(),
    evidenceZoneSyncGeneratePicture: overrides.evidenceZoneSyncGeneratePicture ?? boolEnv("OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_GENERATE_PICTURE", true),
    evidenceZoneSyncIntervalMs: integer("evidenceZoneSyncIntervalMs", "OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_INTERVAL_MS", 300_000, 10_000, 86_400_000),
    evidenceZoneSyncInternalToken: configuredSecret(overrides, {
      overrideValue: "evidenceZoneSyncInternalToken",
      overrideFile: "evidenceZoneSyncInternalTokenFile",
      valueEnv: "OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_INTERNAL_TOKEN",
      fileEnv: "OPEN_SCIENCE_EVIDENCE_ZONE_SYNC_INTERNAL_TOKEN_FILE",
      codePrefix: "evidence_zone_sync_internal_token",
    }).value,
    evidenceZoneSubscriptionEnabled: frontierEnabled && (overrides.evidenceZoneSubscriptionEnabled ?? boolEnv("OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_ENABLED", false)),
    evidenceZoneSubscriptionMaxPerProject: integer("evidenceZoneSubscriptionMaxPerProject", "OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_MAX_PER_PROJECT", 5, 1, 20),
    evidenceZoneSubscriptionMaxItems: integer("evidenceZoneSubscriptionMaxItems", "OPEN_SCIENCE_EVIDENCE_ZONE_SUBSCRIPTION_MAX_ITEMS", 6, 1, 30),
  };
}

/**
 * 「循证 GEO」's settings (build spec 2026-09-25 §0, §5, §7), each checked at
 * load, and the media marketplace it places orders through.
 *
 * Hidden knowledge — the same discipline as the frontier's: every one is a
 * lever an operator sets in `.env`, compose passes it value-less (unset is
 * absent, so the default here applies), and a value outside its range stops
 * the process at start with the variable's name.
 *
 * - Off by default, and open to every account once on (the owner's ruling of
 *   2026-10-10; `operators` narrows it to operators and the preview list): the
 *   module spends model money (parse and judge), probe time and, once the
 *   marketplace is wired, real money, each held by its own budget.
 * - The engines are closed words (`GEO_ENGINES`); an unknown one is a startup
 *   error, not a silently unmeasured engine.
 * - The night window is `HH-HH` in the module's time zone (`22-07` wraps
 *   midnight); large rounds wait for it (spec §5).
 * - The social channel is plain HTTP on its host and needs no key; its
 *   timeout is held under the kernel's tool-call ceiling with room for the
 *   gateway to answer, the same clamp the probe learned the hard way.
 * - The marketplace's key is a file path, read by its client at call time;
 *   either the address or the key file missing means `configured: false` —
 *   plans and budgets work, no order leaves. The balance cap unset means no
 *   top-up is ever requested.
 *
 * @param {Record<string, any>} overrides
 */
function geoSettings(overrides) {
  /** @param {string} key @param {string} name @param {unknown} fallback */
  const read = (key, name, fallback) => {
    if (overrides[key] !== undefined) return overrides[key];
    const value = process.env[name];
    return value == null || value === "" ? fallback : value;
  };
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const integer = (key, name, fallback, min, max) => {
    const value = read(key, name, fallback);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(value)}.`);
    }
    return number;
  };
  /** @param {string} key @param {string} name @param {string} fallback */
  const list = (key, name, fallback) => {
    const value = read(key, name, fallback);
    const items = Array.isArray(value) ? value.map(String) : String(value).split(",");
    return items.map((item) => item.trim()).filter(Boolean);
  };
  /** @param {string} key @param {string} name */
  const origin = (key, name) => {
    const value = String(read(key, name, "")).trim().replace(/\/+$/, "");
    if (!value) return "";
    let parsed = null;
    try { parsed = new URL(value); } catch { parsed = null; }
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error(`${name} must be an http(s) origin with an optional path and no credentials.`);
    }
    return value;
  };
  const audience = String(read("geoAudience", "OPEN_SCIENCE_GEO_AUDIENCE", "all")).trim().toLowerCase();
  if (!["all", "operators"].includes(audience)) {
    throw new Error(`OPEN_SCIENCE_GEO_AUDIENCE must be "all" or "operators", got ${JSON.stringify(audience)}.`);
  }
  const engines = list("geoEngines", "OPEN_SCIENCE_GEO_ENGINES", GEO_DEFAULT_ENGINES.join(","));
  if (!engines.length || engines.some((engine) => !GEO_ENGINES.includes(engine)) || new Set(engines).size !== engines.length) {
    throw new Error(`OPEN_SCIENCE_GEO_ENGINES must be distinct values of ${GEO_ENGINES.join(", ")}, got ${JSON.stringify(engines.join(","))}.`);
  }
  const inclusionEngines = [...new Set(list("geoInclusionEngines", "OPEN_SCIENCE_GEO_INCLUSION_ENGINES", "").map((engine) => engine.toLowerCase()))];
  // A path only: the social client reads the key anew for every job request.
  const socialKeyFile = String(read("geoSocialApiKeyFile", "OPEN_SCIENCE_GEO_SOCIAL_API_KEY_FILE", "")).trim();
  if (socialKeyFile && !path.isAbsolute(socialKeyFile)) throw new Error("OPEN_SCIENCE_GEO_SOCIAL_API_KEY_FILE must be an absolute path.");
  if (inclusionEngines.some((engine) => !GEO_ENGINES.includes(engine))) {
    throw new Error(`OPEN_SCIENCE_GEO_INCLUSION_ENGINES must be values of ${GEO_ENGINES.join(", ")}, got ${JSON.stringify(inclusionEngines.join(","))}.`);
  }
  const nightWindow = String(read("geoNightWindow", "OPEN_SCIENCE_GEO_NIGHT_WINDOW", "22-07")).trim();
  const night = /^(\d{1,2})-(\d{1,2})$/.exec(nightWindow);
  if (!night || Number(night[1]) > 23 || Number(night[2]) > 23 || night[1] === night[2]) {
    throw new Error(`OPEN_SCIENCE_GEO_NIGHT_WINDOW must be HH-HH with two different hours from 0 to 23, got ${JSON.stringify(nightWindow)}.`);
  }
  const timeZone = String(read("geoTimeZone", "OPEN_SCIENCE_GEO_TIMEZONE", "Asia/Shanghai")).trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
  } catch {
    throw new Error(`OPEN_SCIENCE_GEO_TIMEZONE must be an IANA time zone, got ${JSON.stringify(timeZone)}.`);
  }
  const budgetValue = read("geoDailyBudgetCny", "OPEN_SCIENCE_GEO_DAILY_BUDGET_CNY", 20);
  const budget = Number(budgetValue);
  if (!Number.isFinite(budget) || budget < 0 || budget > 10_000) {
    throw new Error(`OPEN_SCIENCE_GEO_DAILY_BUDGET_CNY must be a number from 0 to 10000, got ${JSON.stringify(budgetValue)}.`);
  }
  return {
    geoEnabled: overrides.geoEnabled ?? boolEnv("OPEN_SCIENCE_GEO_ENABLED", false),
    geoAudience: audience,
    // Accounts that see the module under `operators` without being operators.
    geoPreviewUsers: overrides.geoPreviewUsers ?? listEnv("OPEN_SCIENCE_GEO_PREVIEW_USERS"),
    geoPollMs: integer("geoPollMs", "OPEN_SCIENCE_GEO_POLL_MS", 5_000, 1_000, 3_600_000),
    geoLeaseMs: integer("geoLeaseMs", "OPEN_SCIENCE_GEO_LEASE_MS", 600_000, 60_000, 86_400_000),
    // The module's own model money per day (parse and judge, purpose `geo`); 0 is no cap.
    geoDailyBudgetCny: budget,
    geoEngines: engines,
    geoNightWindow: nightWindow,
    geoTimeZone: timeZone,
    // Asks one project may make in a week (spec §5): the probe host is shared.
    geoWeeklyAskCap: integer("geoWeeklyAskCap", "OPEN_SCIENCE_GEO_WEEKLY_ASK_CAP", 1_500, 0, 1_000_000),
    // Error rows 准确与安全 carries at most, live ones first; the counts above the list are taken over every row, so a project with
    // more errors than this still reads true and the page says how many the list leaves out.
    geoDiagnosisErrorLimit: integer("geoDiagnosisErrorLimit", "OPEN_SCIENCE_GEO_DIAGNOSIS_ERROR_LIMIT", 300, 20, 5_000),
    // Specialist research one GEO project may have queued or running at once (`geo_write research`). Each is a billed specialist run
    // (a comprehensive evaluation, a meta-analysis), and a run that keeps asking would otherwise queue as many as it names; a
    // request over the limit is answered with a notice and is not lost (the run keeps the question as a finding or an opportunity),
    // and a finished task frees its place. 0 queues none. Counted as `open_science_geo_service_total{kind="researchCapped"}`.
    geoResearchMaxOpen: integer("geoResearchMaxOpen", "OPEN_SCIENCE_GEO_RESEARCH_MAX_OPEN", 5, 0, 100),
    // Versions of a project's value profile kept besides the milestones (a version another stored object points to, and the first of
    // each calendar month): every version stores the whole merged profile, so a project worked on for months would hold hundreds of
    // copies. The latest this many are never pruned; the rest are, by `geoValueUpkeep.mjs`, at most `geoValuePrunePerTick` versions in
    // all per tick (every ten minutes), so a long backlog is worked off in turns. Counted as
    // `open_science_geo_value_upkeep_total{event="versionsPruned"}`.
    geoValueKeepVersions: integer("geoValueKeepVersions", "OPEN_SCIENCE_GEO_VALUE_KEEP_VERSIONS", 20, 1, 1_000),
    geoValuePrunePerTick: integer("geoValuePrunePerTick", "OPEN_SCIENCE_GEO_VALUE_PRUNE_PER_TICK", 200, 1, 10_000),
    // Projects whose findings' sources the upkeep asks the platform's source-change record and the frontier feed about in a tick (every
    // ten minutes), the one looked at longest ago first: a source a finding rests on that was retracted or corrected adds a `needs_review`
    // entry to the project's profile. Each project costs a handful of reads. Counted as `open_science_geo_value_upkeep_total{event="watchProjects"}`.
    geoSourceWatchProjectsPerTick: integer("geoSourceWatchProjectsPerTick", "OPEN_SCIENCE_GEO_SOURCE_WATCH_PROJECTS_PER_TICK", 20, 1, 500),
    // Calls one project's runtime may make to the probe host in a minute (`geo_visibility_probe`: providers, ask, screenshot, counted
    // together). The probe answers one request at a time for minutes through the platform's logged-in vendor accounts, and the skills
    // use the tool for the one question a person asks about; this is the ceiling of a loop, not of a run. A call over it is refused
    // with `geo_probe_gateway_rate_limited` (429), which reaches the operator's ledger by its code. 12 is the social channel's.
    geoProbeCallsPerMinute: integer("geoProbeCallsPerMinute", "OPEN_SCIENCE_GEO_PROBE_CALLS_PER_MINUTE", 12, 1, 600),
    // How long a probe task the host accepted may stay unfinished before the measurement queue gives up on it, counted from the host
    // accepting it. The host answers a question in about five minutes; this is the margin for one that queues, restarts or cannot be
    // reached while a task runs. Past it the job fails as `accepted_result_unavailable` and is never asked again, so a task that
    // finishes late costs nothing twice. Counted as `open_science_geo_probe_tasks_total{outcome="accepted_result_unavailable"}`.
    geoProbeTaskMaxAgeMinutes: integer("geoProbeTaskMaxAgeMinutes", "OPEN_SCIENCE_GEO_PROBE_TASK_MAX_AGE_MINUTES", 45, 5, 1_440),
    // How long the gateway keeps the record of a task it accepted for a runtime (the ask, not the answer), so an interactive ask that
    // outlives the tool's deadline can be read later by its request id. The host's own retention of finished tasks bounds what a later
    // read can still find. Counted as `open_science_geo_probe_tasks_total{outcome="pending"}`.
    geoProbeResultKeepHours: integer("geoProbeResultKeepHours", "OPEN_SCIENCE_GEO_PROBE_RESULT_KEEP_HOURS", 24, 1, 168),
    geoSocialUrl: origin("geoSocialUrl", "OPEN_SCIENCE_GEO_SOCIAL_URL"),
    geoSocialApiKeyFile: socialKeyFile,
    geoSocialAllowPlaintext: overrides.geoSocialAllowPlaintext ?? boolEnv("OPEN_SCIENCE_GEO_SOCIAL_ALLOW_PLAINTEXT", false),
    geoSocialTimeoutMs: integer("geoSocialTimeoutMs", "OPEN_SCIENCE_GEO_SOCIAL_TIMEOUT_MS", 140_000, 5_000,
      MCP_TOOL_CALL_TIMEOUT_MS - GATEWAY_RESPONSE_MARGIN_MS - 10_000),
    // Platforms one social search may name. The collector serves a job's platforms one at a time, measured 30-120 s each, and a call waits one
    // deadline (the timeout above, 140 s by default): at the median two platforms are what fits, so a call naming more is refused by name
    // (`social_posts_platform_invalid`, counted with the gateway's refusals) and asks the rest in another call. A job that does overrun is
    // not lost: it is answered `pending` with its id and read on. 1 to the vocabulary's size, for a collector measured faster or slower.
    geoSocialMaxPlatforms: integer("geoSocialMaxPlatforms", "OPEN_SCIENCE_GEO_SOCIAL_MAX_PLATFORMS", 2, 1, GEO_SOCIAL_PLATFORMS.length),
    // Engines measured through the marketplace's inclusion check instead of the
    // probe (spec §7.4) — only `baidu` (文心) is meant to be here.
    geoInclusionEngines: inclusionEngines,
    // How long the vendor's inclusion check may stay pending (or its poll keep failing) before the job is failed, counted from the request
    // being taken. A leased job keeps its round open, and a vendor that never answers held it for ever; a failed job lets the round close
    // without that question on that engine (「未测」). Counted as `open_science_geo_inclusion_total{event="expired"}`.
    geoInclusionMaxHoldHours: integer("geoInclusionMaxHoldHours", "OPEN_SCIENCE_GEO_INCLUSION_MAX_HOLD_HOURS", 6, 1, 168),
    // Whether the parse loop follows the links an answer cites (flywheel F21, 2026-10-06): each is a public page read through the web
    // reader (robots honoured, paced per site) and a small judge call under the module's daily budget, at most three links per
    // answer. Off by default: the cited sentences are recorded and called neither good nor bad. Counted as
    // `open_science_geo_link_checks_total`.
    geoLinkCheckEnabled: overrides.geoLinkCheckEnabled ?? boolEnv("OPEN_SCIENCE_GEO_LINK_CHECK_ENABLED", false),
    // A media order whose send outcome is unknown holds its money and blocks its outlet until it is settled (geoMarket.mjs
    // `escalateUnknown`, E2 Liveness-4): the operators are alerted again at T, 2T, 4T … after it became unknown (T in hours), the
    // project owner is told once after the second number of hours, and where the vendor's order number is known its status is read
    // at most the third number of times. Counted as `open_science_geo_unknown_order_announcements_total{audience}` and
    // `…_rechecks_total{outcome}`; the oldest is `open_science_geo_unknown_order_oldest_age_seconds`.
    geoUnknownOrderRealertHours: integer("geoUnknownOrderRealertHours", "OPEN_SCIENCE_GEO_UNKNOWN_ORDER_REALERT_HOURS", 6, 1, 168),
    geoUnknownOrderOwnerAfterHours: integer("geoUnknownOrderOwnerAfterHours", "OPEN_SCIENCE_GEO_UNKNOWN_ORDER_OWNER_AFTER_HOURS", 24, 1, 720),
    geoUnknownOrderRechecksMax: integer("geoUnknownOrderRechecksMax", "OPEN_SCIENCE_GEO_UNKNOWN_ORDER_RECHECKS_MAX", 6, 0, 50),
    // The platform's own medication question bank (F22): about sixty neutral questions by drug class, measured monthly on the probe
    // host under the module's budget, in a GEO project the platform publisher holds. Off unless this and the module are on; an
    // engine that is down is skipped and retried the next round. Counted as `open_science_geo_question_bank_total`.
    geoQuestionBankEnabled: overrides.geoQuestionBankEnabled ?? boolEnv("OPEN_SCIENCE_GEO_QUESTION_BANK_ENABLED", false),
    // The media marketplace's settings are `mediaMarketSettings` below.
  };
}

/** The shortest an engine secret may be, in bytes; the engine refuses the same files below it (contract §3.5). */
export const VCR_ENGINE_SECRET_MIN_BYTES = 32;

/**
 * The reviewer (plan 2026-09-22, tiered review), called by the control plane on a
 * submitted deliverable (L2/L3) and on a cited or medicine-naming reply (L1).
 *
 * - Off by default, like every module that calls a paid model: it needs
 *   PostgreSQL for its ledger of findings and answers, and the operator's
 *   selected provider's key. DashScope preserves the cross-family default;
 *   an explicit DeepSeek deployment reuses the control plane's DeepSeek key.
 * - The model and endpoint default to the pin in `deps-version.json`
 *   (`dashscope.review`), recorded off the live wire; a deployment may name
 *   another model, and the price list decides whether it can be billed.
 * - The editor's timeout is long because the work is: a 64 KB report with its
 *   sources is ~70k input tokens and thinks for minutes. The runtime polls; no
 *   request is held open that long.
 *
 * @param {Record<string, any>} overrides
 */
/**
 * 「虚拟临床研究」 (build plan 2026-09-28 §11.2): off by default, opened per
 * account like 「循证 GEO」 and 「前沿动态」 before it.
 *
 * Hidden knowledge: the two ceilings here are not opinions, they are the
 * shared host (plan §11.4). The box this runs on is four cores shared with
 * other products, so the engine runs at a global concurrency of one and every
 * job carries a CPU-second ceiling; a design grid only opens once the engine
 * moves to a compute node of its own, and the interface does not change when
 * it does. `vcrEngineUrl` unset means the engine is not composed: the steps
 * that need it answer 「暂不可用」 and every other step and the conversation
 * carry on (plan §10.5).
 *
 * @param {Record<string, any>} overrides
 */
function vcrSettings(overrides) {
  /** @param {string} key @param {string} name @param {unknown} fallback */
  const read = (key, name, fallback) => {
    if (overrides[key] !== undefined) return overrides[key];
    const value = process.env[name];
    return value == null || value === "" ? fallback : value;
  };
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const integer = (key, name, fallback, min, max) => {
    const value = read(key, name, fallback);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(value)}.`);
    }
    return number;
  };
  /** @param {string} key @param {string} name */
  const origin = (key, name) => {
    const value = String(read(key, name, "") ?? "").trim();
    if (!value) return "";
    let parsed = null;
    try { parsed = new URL(value); } catch { parsed = null; }
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error(`${name} must be an http(s) origin with an optional path and no credentials.`);
    }
    return value.replace(/\/$/, "");
  };
  /** A Docker memory size: a whole number of megabytes or gigabytes, the only forms the launch plan writes. @param {string} key @param {string} name @param {string} fallback */
  const memoryLimit = (key, name, fallback) => {
    const value = String(read(key, name, fallback)).trim().toLowerCase();
    if (!/^[1-9][0-9]{0,5}[mg]$/.test(value)) {
      throw new Error(`${name} must be a whole number of megabytes or gigabytes such as 768m or 2g, got ${JSON.stringify(value)}.`);
    }
    return value;
  };
  const audience = String(read("vcrAudience", "OPEN_SCIENCE_VCR_AUDIENCE", "operators")).trim().toLowerCase();
  if (!["all", "operators"].includes(audience)) {
    throw new Error(`OPEN_SCIENCE_VCR_AUDIENCE must be "all" or "operators", got ${JSON.stringify(audience)}.`);
  }
  /**
   * One of the engine's two shared secrets, read the way the platform reads its
   * other key files: a file named by `<NAME>_FILE`, opened without following a
   * symlink, no wider than owner and group (the engine container reads the same
   * file through its group). There is no value-in-the-environment form: the
   * token authenticates requests; an optional receipt key adds HMAC checking.
   * Engine/job/input identity and output hashes are checked in either case.
   * A process listing or crash report must not carry either secret.
   * An `overrides` value exists for tests alone.
   * @param {string} valueKey @param {string} fileKey @param {string} fileEnv @param {string} code
   * @returns {{ value: string, error: string | null }}
   */
  const engineSecret = (valueKey, fileKey, fileEnv, code) => {
    if (Object.hasOwn(overrides, valueKey)) return { value: String(overrides[valueKey] ?? "").trim(), error: null };
    const file = String(overrides[fileKey] ?? process.env[fileEnv] ?? "").trim();
    if (!file) return { value: "", error: null };
    if (!path.isAbsolute(file)) throw new Error(`${fileEnv} must be an absolute path.`);
    const loaded = readSecretFile(file, code, { allowGroupRead: true });
    // Compose binds /dev/null where a deployment has no engine: that is no
    // secret, not a broken one (the same reading the other optional keys get).
    if (loaded.error === `${code}_file_not_regular`) return { value: "", error: null };
    if (loaded.error) return { value: "", error: loaded.error };
    const value = loaded.value.trim();
    // 32 bytes is the floor the engine itself enforces on the same files.
    return Buffer.byteLength(value, "utf8") >= VCR_ENGINE_SECRET_MIN_BYTES
      ? { value, error: null } : { value: "", error: `${code}_file_short` };
  };
  const engineToken = engineSecret("vcrEngineToken", "vcrEngineTokenFile", "OPEN_SCIENCE_VCR_ENGINE_TOKEN_FILE", "vcr_engine_token");
  const engineReceiptKey = engineSecret("vcrEngineReceiptKey", "vcrEngineReceiptKeyFile",
    "OPEN_SCIENCE_VCR_ENGINE_RECEIPT_KEY_FILE", "vcr_engine_receipt_key");
  const engineUrl = origin("vcrEngineUrl", "OPEN_SCIENCE_VCR_ENGINE_URL");
  return {
    vcrEnabled: overrides.vcrEnabled ?? boolEnv("OPEN_SCIENCE_VCR_ENABLED", false),
    vcrAudience: audience,
    // The deployment's own record of the agreements it holds with the model providers it is configured to call (2026-10-10 owner
    // ruling: the agreements are signed and every study document may be analysed): no retention, no training, no human review,
    // for identifiable patient text as well as de-identified text. On by default. With it a study document needs no per-document
    // attestation to reach those providers, as it is or as a reviewed projection; an operator restricts one source by revoking its
    // permission, and nothing overrides that. Off, every source needs a permission recorded for it. The reference is what the audit
    // row of each read names as the basis. Counter: `open_science_vcr_cloud_reads_total{basis}`.
    vcrProviderAgreements: overrides.vcrProviderAgreements ?? boolEnv('OPEN_SCIENCE_VCR_PROVIDER_AGREEMENTS', true),
    vcrProviderAgreementReference: String(read('vcrProviderAgreementReference', 'OPEN_SCIENCE_VCR_PROVIDER_AGREEMENT_REFERENCE', '')).trim().slice(0, 500),
    // Clinical enrichment (the `clinical` fact field and its terminology) is on for every study (2026-10-10 owner ruling); study ids
    // listed here restrict it to those studies. An empty list is every study.
    vcrClinicalStudyIds: overrides.vcrClinicalStudyIds ?? listEnv('OPEN_SCIENCE_VCR_CLINICAL_STUDY_IDS'),
    // Accounts that see the module under `operators` without being operators.
    vcrPreviewUsers: overrides.vcrPreviewUsers ?? listEnv("OPEN_SCIENCE_VCR_PREVIEW_USERS"),
    // The public 「模拟研究」 column (flywheel plan §5.6, 2026-10-06): a study lead may publish a report there and the public pages
    // package reads it. On wherever the module is on (owner, 2026-10-10: a working feature is not off by default; production already
    // ran it on) — nothing becomes public by itself, since the one caller of the publish step is the lead's own route
    // (`manage_study`). `=false` turns it off: the publication routes then answer 404 `vcr_publications_not_enabled` and no table is
    // read. Counter: `open_science_vcr_publications_total`.
    vcrPublicSimulationsEnabled: overrides.vcrPublicSimulationsEnabled ?? boolEnv("OPEN_SCIENCE_VCR_PUBLIC_SIMULATIONS_ENABLED", true),
    // The frontier feed's trial events for a study's subject (flywheel F24, 2026-10-06): precedent candidates, 「有新证据」 on a card
    // and the request for a new version, ticked by the module's worker. On by default (owner, 2026-10-10: a working feature is not off
    // by default), and composed only where the frontier module is on, since the feed is all it reads; `=false` turns it off, and then no
    // consumer is composed and nothing is read. Each tick looks at this many studies, the one looked at longest ago first (a resource
    // limit: every study is one query set), and reads the feed this many days back (an item enters the feed with its own publication
    // date, so a window, not a cursor). Counters: `open_science_vcr_frontier_events_total`.
    // Platform knowledge packs (flywheel F26, 2026-10-06): a pack the study lead curated may be re-checked and offered as the platform's
    // own immutable version, read by every account beside the shipped packs. On by default with the module; nothing is offered but on
    // the lead's own request. `=false` turns it off: the request routes then answer 404 `vcr_platform_packs_not_enabled`, no platform
    // row is read and the source watch does not run. Counter: `open_science_vcr_platform_packs_total`.
    vcrPlatformPacksEnabled: overrides.vcrPlatformPacksEnabled ?? boolEnv("OPEN_SCIENCE_VCR_PLATFORM_PACKS_ENABLED", true),
    vcrFrontierEventsEnabled: overrides.vcrFrontierEventsEnabled ?? boolEnv("OPEN_SCIENCE_VCR_FRONTIER_EVENTS_ENABLED", true),
    vcrFrontierEventsStudiesPerTick: integer("vcrFrontierEventsStudiesPerTick", "OPEN_SCIENCE_VCR_FRONTIER_EVENTS_STUDIES_PER_TICK", 10, 1, 200),
    vcrFrontierEventsWindowDays: integer("vcrFrontierEventsWindowDays", "OPEN_SCIENCE_VCR_FRONTIER_EVENTS_WINDOW_DAYS", 30, 1, 365),
    // Age in minutes at which a draft becomes a retention candidate. The hosted sweep preserves existing projects because
    // concurrent study, source and native-upload writes cannot establish safe automatic deletion. The environment name stays compatible.
    vcrDraftTtlMinutes: integer("vcrDraftTtlMinutes", "OPEN_SCIENCE_VCR_DRAFT_TTL_MINUTES", 60, 5, 10_080),
    // A step that runs while the researcher's own runtime is open is a turn of the study's own conversation (its visible sentence,
    // the assistant's work and the result, in the one conversation that belongs to the study) and not a hidden programme session.
    // A step nobody is present for (the worker's pass with the runtime closed) keeps the hidden path. Off by default until it has
    // been measured on a real kernel in the shape a person uses it (R19 phase 2).
    vcrStepsInStudySession: overrides.vcrStepsInStudySession ?? boolEnv("OPEN_SCIENCE_VCR_STEPS_IN_STUDY_SESSION", false),
    vcrPollMs: integer("vcrPollMs", "OPEN_SCIENCE_VCR_POLL_MS", 5_000, 1_000, 3_600_000),
    vcrLeaseMs: integer("vcrLeaseMs", "OPEN_SCIENCE_VCR_LEASE_MS", 900_000, 60_000, 86_400_000),
    // Local, non-engine work and durable result delivery have separate bounded budgets.
    vcrLocalConcurrency: integer("vcrLocalConcurrency", "OPEN_SCIENCE_VCR_LOCAL_CONCURRENCY", 2, 1, 4),
    vcrCompletionIntervalMs: integer("vcrCompletionIntervalMs", "OPEN_SCIENCE_VCR_COMPLETION_INTERVAL_MS", 15_000, 1_000, 3_600_000),
    vcrCompletionBatch: integer("vcrCompletionBatch", "OPEN_SCIENCE_VCR_COMPLETION_BATCH", 5, 1, 100),
    vcrCompletionReconcileBatch: integer("vcrCompletionReconcileBatch", "OPEN_SCIENCE_VCR_COMPLETION_RECONCILE_BATCH", 50, 1, 1000),
    vcrCompletionLeaseMs: integer("vcrCompletionLeaseMs", "OPEN_SCIENCE_VCR_COMPLETION_LEASE_MS", 300_000, 1_000, 3_600_000),
    vcrCompletionRetryMs: integer("vcrCompletionRetryMs", "OPEN_SCIENCE_VCR_COMPLETION_RETRY_MS", 15_000, 1_000, 3_600_000),
    vcrCompletionRetryMaxMs: integer("vcrCompletionRetryMaxMs", "OPEN_SCIENCE_VCR_COMPLETION_RETRY_MAX_MS", 900_000, 1_000, 86_400_000),
    vcrCompletionMaxAttempts: integer("vcrCompletionMaxAttempts", "OPEN_SCIENCE_VCR_COMPLETION_MAX_ATTEMPTS", 12, 1, 100),
    vcrCompletionMaxAgeMs: integer("vcrCompletionMaxAgeMs", "OPEN_SCIENCE_VCR_COMPLETION_MAX_AGE_MS", 86_400_000, 60_000, 604_800_000),
    vcrCompletionRetentionMs: integer("vcrCompletionRetentionMs", "OPEN_SCIENCE_VCR_COMPLETION_RETENTION_MS", 604_800_000, 60_000, 31_536_000_000),
    // The deterministic engine. Unset = not composed; the steps that need it say so.
    vcrEngineUrl: engineUrl,
    vcrMethodValidationFile: String(overrides.vcrMethodValidationFile ?? process.env.OPEN_SCIENCE_VCR_METHOD_VALIDATION_FILE ?? '').trim(),
    vcrBackupStateFile: String(overrides.vcrBackupStateFile ?? process.env.OPEN_SCIENCE_VCR_BACKUP_STATE_FILE ?? '').trim(),
    vcrBackupMaxAgeSeconds: integer('vcrBackupMaxAgeSeconds', 'OPEN_SCIENCE_VCR_BACKUP_MAX_AGE_SECONDS', 90_000, 60, 604_800),
    vcrEngineTimeoutMs: integer("vcrEngineTimeoutMs", "OPEN_SCIENCE_VCR_ENGINE_TIMEOUT_MS", 120_000, 5_000, 900_000),
    // A trial-registry read's deadline: the registry client's and the gateway's budget for it are this one key
    // (vcrComposition, vcrGateway); the client clamps it to 5–60 s. Read since the registry client existed, defined
    // here only on 2026-10-10 — until then the variable reached nothing and the deadline was always 20 s.
    vcrTrialCorpusManifest: String(read("vcrTrialCorpusManifest", "OPEN_SCIENCE_VCR_TRIAL_CORPUS_MANIFEST", "") ?? "").trim(),
    vcrRegistryTimeoutMs: integer("vcrRegistryTimeoutMs", "OPEN_SCIENCE_VCR_REGISTRY_TIMEOUT_MS", 20_000, 5_000, 60_000),
    // The most trials one `vcr_read what: candidates` list returns (vcrCandidateSearch, M1). Each one is a record the run may read and
    // structure, so the list is cut to what a reader can go through; the registries are asked for twice as many because some are left out by
    // what their records state. Unset = 20.
    vcrCandidateSearchMax: integer("vcrCandidateSearchMax", "OPEN_SCIENCE_VCR_CANDIDATE_SEARCH_MAX", 20, 5, 50),
    // How deep and how long one search for a patient's trials reads (vcrCandidateRetrieve, G11): the most trials a search keeps for one patient (the list a
    // judging job takes its trials from; the answer shows `vcrCandidateSearchMax` of them at a time), the deadline for the registries' part of the search (a phrase
    // not started by then is said to be not reached), how many phrases of one registry are asked at once, and the least gap between two requests to one public
    // registry (their interfaces limit a caller's rate; 0 = unpaced). Counters: `open_science_vcr_candidate_search_total`.
    vcrCandidateRetrieveMax: integer("vcrCandidateRetrieveMax", "OPEN_SCIENCE_VCR_CANDIDATE_RETRIEVE_MAX", 500, 20, 500),
    vcrCandidateRetrieveDeadlineMs: integer("vcrCandidateRetrieveDeadlineMs", "OPEN_SCIENCE_VCR_CANDIDATE_RETRIEVE_DEADLINE_MS", 30_000, 2_000, 120_000),
    vcrCandidateRetrieveConcurrency: integer("vcrCandidateRetrieveConcurrency", "OPEN_SCIENCE_VCR_CANDIDATE_RETRIEVE_CONCURRENCY", 3, 1, 8),
    vcrRegistryPaceMs: integer("vcrRegistryPaceMs", "OPEN_SCIENCE_VCR_REGISTRY_PACE_MS", 250, 0, 5_000),
    // The reranker of a candidate list (vcrCandidateRerank, G11): DashScope's `qwen3-rerank` reads the run's summary of the patient against each trial's title, conditions,
    // interventions and the head of its eligibility text and puts the list in that order; it falls open to the registries' order. On by default where a DashScope key exists
    // (unset follows the key; `=false` turns it off). One request's limit, all requests' limit, and the documents of a batch (the model takes 500 in one request; a
    // smaller batch keeps one call's tokens and time small). Counters: `open_science_vcr_candidate_rerank_total`.
    patientMatchingProfile: patientMatchingConfiguration(overrides),
    // TrialLink ranking policy triallink-3 (2026-11-08): Jev's fit and graded readings, from one request per candidate, are fused with the Qwen3.7 rerank; one request
    // per candidate, bounded by the depth. Off keeps the rerank order alone. The depth bounds lexical, dense, fused, rerank and Jev stages.
    // Thinking effort of the clinical assessment child (DeepSeek Flash): "high" (default) or "low".
    patientMatchingReasoningEffort: overrides.patientMatchingReasoningEffort ?? (process.env.OPEN_SCIENCE_PATIENT_MATCHING_REASONING_EFFORT?.trim() === "low" ? "low" : "high"),
    patientMatchingJevEnabled: overrides.patientMatchingJevEnabled ?? boolEnv("OPEN_SCIENCE_PATIENT_MATCHING_JEV_ENABLED", true),
    patientMatchingDiscoveryDepth: integer("patientMatchingDiscoveryDepth", "OPEN_SCIENCE_PATIENT_MATCHING_DISCOVERY_DEPTH", 300, 20, 500),
    // A discovery runs once per task and request, detached from the call that started it (`joinableDiscovery`): a call waits at most
    // WAIT_MS (below the plugin's 110 s host call) and then answers `pending` with the same call to make again, which joins the search;
    // RUN_MS bounds the search itself. Each pending and joined answer is a `patient matching discovery: <outcome>` line in the web log.
    patientMatchingDiscoveryWaitMs: integer("patientMatchingDiscoveryWaitMs", "OPEN_SCIENCE_PATIENT_MATCHING_DISCOVERY_WAIT_MS", 90000, 1000, 100000),
    patientMatchingDiscoveryRunMs: integer("patientMatchingDiscoveryRunMs", "OPEN_SCIENCE_PATIENT_MATCHING_DISCOVERY_RUN_MS", 600000, 60000, 1800000),
    // How long a result commit waits for its task's commit lock (commits of one task take turns); below the plugin's 110 s host call.
    patientMatchingCommitLockWaitMs: integer("patientMatchingCommitLockWaitMs", "OPEN_SCIENCE_PATIENT_MATCHING_COMMIT_LOCK_WAIT_MS", 60000, 1000, 100000),
    // How long a trial record read for a judgment is kept per registry and id (live registries; 0 reads every time). One matching
    // conversation reads the same records at every preparation, commit source check and result read, and ChiCTR and CTIS had no
    // cache at all: on production (2026-11-12) those reads failed inside commits. Counter: none; a read that misses goes to the registry.
    vcrJudgmentRecordCacheMs: integer("vcrJudgmentRecordCacheMs", "OPEN_SCIENCE_VCR_JUDGMENT_RECORD_CACHE_MS", 7200000, 0, 86400000),
    patientMatchingRankView: ["balanced", "trial-record"].includes(String(overrides.patientMatchingRankView ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_RANK_VIEW ?? "").trim()) ? String(overrides.patientMatchingRankView ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_RANK_VIEW).trim() : "trial-record",
    patientMatchingJevDepth: integer("patientMatchingJevDepth", "OPEN_SCIENCE_PATIENT_MATCHING_JEV_DEPTH", 300, 0, 500),
    patientMatchingTrialIndexManifest: String(overrides.patientMatchingTrialIndexManifest ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_TRIAL_INDEX_MANIFEST ?? ''),
    patientMatchingCataloguePath: String(overrides.patientMatchingCataloguePath ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_CATALOGUE ?? ''),
    // The release a project gets when its owner never chose one (`PatientMatchingLifecycleService.ensureDefault`): a catalogue release id,
    // `none` for no default, unset for the catalogue's only release.
    patientMatchingDefaultRelease: String(overrides.patientMatchingDefaultRelease ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_DEFAULT_RELEASE ?? '').trim(),
    patientMatchingWorkerSocket: String(overrides.patientMatchingWorkerSocket ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_WORKER_SOCKET ?? ''),
    patientMatchingWorkerTokenFile: String(overrides.patientMatchingWorkerTokenFile ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_WORKER_TOKEN_FILE ?? ''),
    patientMatchingWorkerContainer: String(overrides.patientMatchingWorkerContainer ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_WORKER_CONTAINER ?? ''),
    patientMatchingWorkerImageDigest: String(overrides.patientMatchingWorkerImageDigest ?? process.env.OPEN_SCIENCE_PATIENT_MATCHING_WORKER_IMAGE_DIGEST ?? ''),
    vcrMatchRerankEnabled: process.env.OPEN_SCIENCE_VCR_MATCH_RERANK_ENABLED == null || process.env.OPEN_SCIENCE_VCR_MATCH_RERANK_ENABLED === ""
      ? (overrides.vcrMatchRerankEnabled ?? null) : (overrides.vcrMatchRerankEnabled ?? boolEnv("OPEN_SCIENCE_VCR_MATCH_RERANK_ENABLED", true)),
    vcrMatchRerankTimeoutMs: integer("vcrMatchRerankTimeoutMs", "OPEN_SCIENCE_VCR_MATCH_RERANK_TIMEOUT_MS", 8_000, 1_000, 60_000),
    vcrMatchRerankBudgetMs: integer("vcrMatchRerankBudgetMs", "OPEN_SCIENCE_VCR_MATCH_RERANK_BUDGET_MS", 15_000, 2_000, 120_000),
    vcrMatchRerankBatchSize: integer("vcrMatchRerankBatchSize", "OPEN_SCIENCE_VCR_MATCH_RERANK_BATCH_SIZE", 50, 2, 100),
    // A patient's record longer than this many characters is read through the passages that bear on a criterion (vcrPassages, M4) rather
    // than window after window: past about two windows (20,000 characters each) a chart is more than a run reads in order, and the part of it
    // a criterion asks about is a small part. Unset = 40,000. A shorter record is read as it always was.
    vcrPassagesMinChars: integer("vcrPassagesMinChars", "OPEN_SCIENCE_VCR_PASSAGES_MIN_CHARS", 40_000, 2_000, 1_000_000),
    // How long a research tool's first call waits for its turn to reach the run ledger. A turn typed in the kernel's composer is adopted
    // after the routing decision, whose own limit is 20 s; a call refused meanwhile told the run to go on without the study. The tool waits 30 s for its answer. Unset = 20 s.
    vcrRunAdoptionWaitMs: integer("vcrRunAdoptionWaitMs", "OPEN_SCIENCE_VCR_RUN_ADOPTION_WAIT_MS", 20_000, 0, 120_000),
    // How long one model call of reading a table's codes may take (vcrTableMeaning).
    vcrMatchExtractTimeoutMs: integer("vcrMatchExtractTimeoutMs", "OPEN_SCIENCE_VCR_MATCH_EXTRACT_TIMEOUT_MS", 90_000, 10_000, 300_000),
    // The plan a judging start states beforehand (vcrMatchJudge `planMatchJudge`, owner decisions 2026-11-04; the plugin runs the judgments): how many of a person's best-ranked trials are judged
    // clause by clause (0 none, "all" every pair); thinking `high` or `off`; the output allowance of one call; and the most one start may be estimated at.
    // A selection may name fit, topK and thinking for one start, so a benchmark can ask for each arm.
    vcrMatchJudgeTopK: matchJudgeTopK(overrides.vcrMatchJudgeTopK ?? process.env.OPEN_SCIENCE_VCR_MATCH_JUDGE_TOP_K),
    // Measured on public boards, 2026-11-04: the trial-level call ranks as well with thinking off (SIGIR nDCG@10 .669 off, .648 high; TREC 2021 dev .810,
    // .795; TREC 2022 dev .881, .852) at a third of the price and time; clause by clause thinking helps (746 to 782 of 1,015 on the same prompt).
    vcrMatchJudgeThinking: matchJudgeThinking(overrides.vcrMatchJudgeThinking ?? process.env.OPEN_SCIENCE_VCR_MATCH_JUDGE_THINKING, "off"),
    vcrMatchJudgeCriteriaThinking: matchJudgeThinking(overrides.vcrMatchJudgeCriteriaThinking ?? process.env.OPEN_SCIENCE_VCR_MATCH_JUDGE_CRITERIA_THINKING, "high"),
    vcrMatchJudgeOutputTokens: integer("vcrMatchJudgeOutputTokens", "OPEN_SCIENCE_VCR_MATCH_JUDGE_OUTPUT_TOKENS", 32_000, 2_000, 64_000),
    // The most one judging job may spend, in CNY. The `vcr` purpose has no account cap (owner, 2026-10-10), so this is what stops one selection of a long note against hundreds of trials from
    // running the shared key dry: it is a resource limit and not an opinion (principle 15). At it the job stops `limited`, keeps its work, says so, and one action continues it.
    vcrMatchJudgeJobCeilingCny: integer("vcrMatchJudgeJobCeilingCny", "OPEN_SCIENCE_VCR_MATCH_JUDGE_JOB_CEILING_CNY", 500, 1, 1_000_000),
    // Taking many patients' records in (vcrRecordsImport): how much one turn of the job does, and how many entries are read at once. Each entry may be a conversion in a container or a parser call.
    vcrRecordsImportSliceEntries: integer("vcrRecordsImportSliceEntries", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_SLICE_ENTRIES", 500, 1, 100_000),
    vcrRecordsImportSliceMs: integer("vcrRecordsImportSliceMs", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_SLICE_MS", 300_000, 1_000, 3_600_000),
    vcrRecordsImportConcurrency: integer("vcrRecordsImportConcurrency", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_CONCURRENCY", 4, 1, 16),
    vcrRecordsImportProposalTimeoutMs: integer("vcrRecordsImportProposalTimeoutMs", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_PROPOSAL_TIMEOUT_MS", 120_000, 1_000, 600_000),
    // What one import may cost the shared server, so that one upload cannot take it down or fill its disk: a cell and a row of a table of notes, in characters; the rows or files of one import and
    // the bytes it stores; the files of an archive and what it really inflates to; a person's documents and text. What is over is counted by its own code and said, and the remainder proceeds.
    vcrRecordsImportMaxCellChars: integer("vcrRecordsImportMaxCellChars", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_CELL_CHARS", 1_000_000, 1_000, 16_000_000),
    vcrRecordsImportMaxRowChars: integer("vcrRecordsImportMaxRowChars", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_ROW_CHARS", 2_000_000, 1_000, 32_000_000),
    vcrRecordsImportMaxEntries: integer("vcrRecordsImportMaxEntries", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_ENTRIES", 200_000, 1, 5_000_000),
    vcrRecordsImportMaxBytes: integer("vcrRecordsImportMaxBytes", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_BYTES", 8 * 1024 * 1024 * 1024, 1024, 1024 * 1024 * 1024 * 1024),
    vcrRecordsImportMaxZipEntries: integer("vcrRecordsImportMaxZipEntries", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_ZIP_ENTRIES", 100_000, 1, 1_000_000),
    vcrRecordsImportMaxZipBytes: integer("vcrRecordsImportMaxZipBytes", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_ZIP_BYTES", 8 * 1024 * 1024 * 1024, 1024, 1024 * 1024 * 1024 * 1024),
    vcrRecordsImportMaxPersonDocuments: integer("vcrRecordsImportMaxPersonDocuments", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_PERSON_DOCUMENTS", 2_000, 1, 100_000),
    vcrRecordsImportMaxPersonChars: integer("vcrRecordsImportMaxPersonChars", "OPEN_SCIENCE_VCR_RECORDS_IMPORT_MAX_PERSON_CHARS", 4_000_000, 1_000, 64_000_000),
    // The registry watch (vcrRegistryWatch, G15). Once an hour it looks again at a bounded number of the trials a person holds a verdict about, the one checked
    // longest ago first, and marks the verdicts of a trial whose record changed (the verdict stays; a read offers to judge it again). Batch: how many trials a tick
    // reads (each read is one request to a public registry, which paces itself); hours: how long a trial that read fine waits before it is read again; retry hours:
    // the same after a read that failed, so a registry that was down is asked again while the others go first; read timeout: one trial's read, after which the tick
    // goes on. Off with `=false`, and then nothing is read and no verdict is marked. Counters: `open_science_vcr_registry_watch_total`.
    vcrRegistryWatchEnabled: overrides.vcrRegistryWatchEnabled ?? boolEnv("OPEN_SCIENCE_VCR_REGISTRY_WATCH_ENABLED", true),
    vcrRegistryWatchBatch: integer("vcrRegistryWatchBatch", "OPEN_SCIENCE_VCR_REGISTRY_WATCH_BATCH", 20, 1, 200),
    vcrRegistryWatchHours: integer("vcrRegistryWatchHours", "OPEN_SCIENCE_VCR_REGISTRY_WATCH_HOURS", 168, 1, 8_760),
    vcrRegistryWatchRetryHours: integer("vcrRegistryWatchRetryHours", "OPEN_SCIENCE_VCR_REGISTRY_WATCH_RETRY_HOURS", 6, 1, 168),
    vcrRegistryWatchReadTimeoutMs: integer("vcrRegistryWatchReadTimeoutMs", "OPEN_SCIENCE_VCR_REGISTRY_WATCH_READ_TIMEOUT_MS", 60_000, 5_000, 300_000),
    // The eligibility text of a ChiCTR record (vcrRegistryPages, G10). The registry's listing carries none and its pages refuse a plain request, so the page is read
    // through the platform's web reader (robots.txt, per-site pacing, the address check, a browser where one is configured) and the labelled sections are cut out of it.
    // A page that read is kept this many days before it is read again; a page that could not be read (or held no section) is not asked for again for this many hours,
    // so a job of thousands of pairs does not ask a browser for one page thousands of times; one read's deadline, after which the pair is judged on title and condition.
    // Off with `=false`: no page is read and a ChiCTR pair is judged on what the listing carries. Counters: `open_science_vcr_registry_pages_total`.
    vcrRegistryPagesEnabled: overrides.vcrRegistryPagesEnabled ?? boolEnv("OPEN_SCIENCE_VCR_REGISTRY_PAGES_ENABLED", true),
    vcrRegistryPageDays: integer("vcrRegistryPageDays", "OPEN_SCIENCE_VCR_REGISTRY_PAGE_DAYS", 7, 1, 365),
    vcrRegistryPageFailureHours: integer("vcrRegistryPageFailureHours", "OPEN_SCIENCE_VCR_REGISTRY_PAGE_FAILURE_HOURS", 6, 1, 168),
    vcrRegistryPageTimeoutMs: integer("vcrRegistryPageTimeoutMs", "OPEN_SCIENCE_VCR_REGISTRY_PAGE_TIMEOUT_MS", 45_000, 5_000, 150_000),
    // A second, independent reading of the passage an extracted number was read from, by Flash through the control plane's model client under the
    // purpose `vcr`, compared in code (algorithm round E1, vcrEvidenceSecondRead): on by default; a disagreement is a note, the first value stands.
    vcrEvidenceSecondReadEnabled: overrides.vcrEvidenceSecondReadEnabled ?? boolEnv("OPEN_SCIENCE_VCR_EVIDENCE_SECOND_READ_ENABLED", true),
    vcrEvidenceSecondReadTimeoutMs: integer("vcrEvidenceSecondReadTimeoutMs", "OPEN_SCIENCE_VCR_EVIDENCE_SECOND_READ_TIMEOUT_MS", 20_000, 3_000, 120_000),
    // The smallest cell a model is shown (vcrService.minCell): a deployment may raise the domain's floor, never lower it.
    vcrMinCellSize: integer("vcrMinCellSize", "OPEN_SCIENCE_VCR_MIN_CELL_SIZE", VCR_MIN_CELL_SIZE, VCR_MIN_CELL_SIZE, 1_000),
    // The largest derived table — reconstructed pseudo-patients, a forecast's probabilities — the control plane stores from an engine job (vcrJobs).
    vcrDerivedTableMaxBytes: integer("vcrDerivedTableMaxBytes", "OPEN_SCIENCE_VCR_DERIVED_TABLE_MAX_BYTES", 256 * 1024 * 1024, 1024 * 1024, 2 * 1024 * 1024 * 1024),
    // Request authentication is required; receipt signing is optional, and a
    // receipt is our own evidence of what the engine ran — it labels a result,
    // it never decides whether a person may have one (owner ruling 2026-10-04).
    // A receipt key that is configured and unreadable or short is therefore a
    // readiness failure and a log line, not a reason to refuse every engine step:
    // the key stays empty, results are verified by the output hash and the job's
    // echoed identity (which always run), and each is recorded `signed: false`.
    // The request token is not like that: it authenticates the engine's caller,
    // and a bad one leaves the engine unconfigured. Readiness names only the
    // error, never the secret.
    vcrEngineToken: engineToken.value,
    vcrEngineTokenError: engineToken.error,
    vcrEngineReceiptKey: engineReceiptKey.value,
    vcrEngineReceiptKeyError: engineReceiptKey.error,
    vcrEngineConfigured: Boolean(engineUrl) && Boolean(engineToken.value) && !engineToken.error,
    // One at a time on the shared host (plan §11.4).
    vcrMaxConcurrentJobs: integer("vcrMaxConcurrentJobs", "OPEN_SCIENCE_VCR_MAX_CONCURRENT_JOBS", 1, 1, 64),
    // Every job's own CPU ceiling; over it, the job stops at a checkpoint.
    vcrJobCpuSeconds: integer("vcrJobCpuSeconds", "OPEN_SCIENCE_VCR_JOB_CPU_SECONDS", 600, 10, 86_400),
    // A study's compute budget in CPU-seconds; over it the run stops for one
    // confirmation (plan §10.1, the second of the three human stops).
    vcrStudyCpuBudget: integer("vcrStudyCpuBudget", "OPEN_SCIENCE_VCR_STUDY_CPU_BUDGET", 7_200, 60, 10_000_000),
    // The data plane's own directory: patient-level rows, never mounted into a
    // runtime (plan §8.1). Empty = the data plane is not configured and every
    // tier above T0 answers that it is unavailable.
    vcrDataPlaneDir: String(read("vcrDataPlaneDir", "OPEN_SCIENCE_VCR_DATA_PLANE_DIR", "") ?? "").trim(),
    vcrForecastProvidersFile: String(read('vcrForecastProvidersFile','OPEN_SCIENCE_VCR_FORECAST_PROVIDERS_FILE','') ?? '').trim(),
    // The same directory as the Docker daemon sees it, on the host. Only the
    // runtime controller reads it: the intake conversion of a patient record
    // binds one file and one empty directory out of the plane's scratch area by
    // this path, and the controller mounts no plane of its own (the Docker
    // socket resolves a bind source on the host). The web API reaches the plane
    // at `vcrDataPlaneDir` and never reads this; unset on the controller, a
    // record cannot be converted and says so by name (vcrIntakeController.mjs).
    vcrDataPlaneHostDir: String(read("vcrDataPlaneHostDir", "OPEN_SCIENCE_VCR_DATA_PLANE_HOST_DIR", "") ?? "").trim(),
    // The largest data file an upload may be, in bytes: the request is streamed
    // and cut off at it, and the whole file is read twice (validate, derive), so
    // this bounds memory as well as disk (principle 15). 50 MB by default.
    vcrDataMaxBytes: integer("vcrDataMaxBytes", "OPEN_SCIENCE_VCR_DATA_MAX_BYTES", 50 * 1024 * 1024, 1024 * 1024, 2 * 1024 * 1024 * 1024),
    // Intake conversions: a patient record as PDF or Word becomes text, and a
    // published figure becomes curve points, each inside a disposable container
    // with no network and two directories (vcrIntakeController.mjs). Every limit
    // protects the host and none of them alters what a reader asked for
    // (principle 15): the byte and page ceilings refuse a document that would not
    // fit, the characters-per-page floor is what "scanned" means in code, and the
    // timeout and the memory cap bound one container. All of them reach the
    // controller as well as the API (compose passes both), because the controller
    // builds the container and the API decides what its answer means.
    vcrIntakeMaxBytes: integer("vcrIntakeMaxBytes", "OPEN_SCIENCE_VCR_INTAKE_MAX_BYTES", 25 * 1024 * 1024, 1024 * 1024, 200 * 1024 * 1024),
    vcrIntakeMaxPages: integer("vcrIntakeMaxPages", "OPEN_SCIENCE_VCR_INTAKE_MAX_PAGES", 300, 1, 5_000),
    vcrIntakeMinCharsPerPage: integer("vcrIntakeMinCharsPerPage", "OPEN_SCIENCE_VCR_INTAKE_MIN_CHARS_PER_PAGE", 100, 1, 5_000),
    vcrIntakeTimeoutMs: integer("vcrIntakeTimeoutMs", "OPEN_SCIENCE_VCR_INTAKE_TIMEOUT_MS", 60_000, 5_000, 600_000),
    vcrIntakeMemory: memoryLimit("vcrIntakeMemory", "OPEN_SCIENCE_VCR_INTAKE_MEMORY", "768m"),
    vcrIntakeConcurrency: integer("vcrIntakeConcurrency", "OPEN_SCIENCE_VCR_INTAKE_CONCURRENCY", 2, 1, 8),
    // A figure larger than this many pixels is not decoded: a 10 MB PNG can hold
    // far more pixels than the container's memory holds arrays for.
    vcrDigitizeMaxPixels: integer("vcrDigitizeMaxPixels", "OPEN_SCIENCE_VCR_DIGITIZE_MAX_PIXELS", 24_000_000, 100_000, 100_000_000),
    // How long one `vcr_simulate` start/status call itself waits, in seconds, for the job it just queued to finish, so a
    // computation of seconds needs no second call and a longer one is left to finish by itself (the researcher gets the
    // notice). 0 turns the wait off. Forwarded to the runtime as EVIMED_VCR_STATUS_WAIT_SECONDS (runtimeManager.mjs);
    // the tool reads it clamped to the same 0 to 60 (vcr_platform.py).
    vcrStatusWaitSeconds: integer("vcrStatusWaitSeconds", "OPEN_SCIENCE_VCR_STATUS_WAIT_SECONDS", 20, 0, 60),
  };
}

/**
 * The six limits of the NCBI Gene Expression Omnibus workflow (`gene_expression_series` / `gene_expression_differential`;
 * not 「循证 GEO」), each a whole number inside the bounds `@evimed/domain` fixes (principle 15: a reason, a key, a counter).
 * The two byte limits for a download are enforced here, in the public-source gateway, and every limit reaches the
 * runtime as `EVIMED_GENE_EXPRESSION_*` (runtimeManager.mjs), where the tools enforce what only the runtime can see:
 * the samples and probes a matrix holds, the memory one computation may use, and the time it may take. An input over a
 * limit is refused for that computation with the reason; the operator's counter is
 * `open_science_gene_expression_limits_total{limit,action}`.
 * @param {Record<string, unknown>} overrides
 */
function geneExpressionSettings(overrides) {
  /** @param {string} key @param {{ env: string, default: number, min: number, max: number }} spec */
  const bounded = (key, spec) => {
    const name = `OPEN_SCIENCE_${spec.env}`;
    const raw = overrides[key] !== undefined ? overrides[key] : (process.env[name] == null || process.env[name] === "" ? spec.default : process.env[name]);
    const number = Number(raw);
    if (!Number.isSafeInteger(number) || number < spec.min || number > spec.max) {
      throw new Error(`${name} must be a whole number from ${spec.min} to ${spec.max}, got ${JSON.stringify(raw)}.`);
    }
    return number;
  };
  return Object.fromEntries(Object.values(GENE_EXPRESSION_LIMITS).map((spec) => [spec.configKey, bounded(spec.configKey, spec)]));
}

function reviewSettings(overrides) {
  /** @param {string} key @param {string} name @param {unknown} fallback */
  const read = (key, name, fallback) => {
    if (overrides[key] !== undefined) return overrides[key];
    const value = process.env[name];
    return value == null || value === "" ? fallback : value;
  };
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const integer = (key, name, fallback, min, max) => {
    const value = read(key, name, fallback);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(value)}.`);
    }
    return number;
  };
  const provider = String(read("reviewProvider", "OPEN_SCIENCE_REVIEW_PROVIDER", "dashscope")).trim();
  if (!["dashscope", "deepseek"].includes(provider)) {
    throw new Error("OPEN_SCIENCE_REVIEW_PROVIDER must be dashscope or deepseek.");
  }
  const pin = provider === "deepseek"
    ? { apiBase: overrides.deepseekBaseUrl ?? process.env.OPEN_SCIENCE_DEEPSEEK_BASE_URL ?? depsVersions.deepseek.apiBase, model: "deepseek-v4-pro", thinkingBudget: 16_000 }
    : depsVersions.dashscope?.review ?? {};
  const model = String(read("reviewModel", "OPEN_SCIENCE_REVIEW_MODEL", pin.model ?? "")).trim();
  if (!/^[a-z0-9][a-z0-9.-]{1,63}$/.test(model)) {
    throw new Error(`OPEN_SCIENCE_REVIEW_MODEL must be a model id, got ${JSON.stringify(model)}.`);
  }
  if (provider === "deepseek" && !supportedDeepSeekModels.has(model)) {
    throw new Error("OPEN_SCIENCE_REVIEW_MODEL must be a certified DeepSeek model.");
  }
  const apiBase = String(read("reviewApiBase", "OPEN_SCIENCE_REVIEW_API_BASE", pin.apiBase ?? "")).trim().replace(/\/+$/, "");
  let parsed = null;
  try { parsed = new URL(apiBase); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname)) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("OPEN_SCIENCE_REVIEW_API_BASE must be an https URL with no credentials.");
  }
  return {
    reviewEnabled: reviewConfigured(overrides),
    reviewProvider: provider,
    reviewModel: model,
    reviewApiBase: apiBase,
    reviewEditorTimeoutMs: integer("reviewEditorTimeoutMs", "OPEN_SCIENCE_REVIEW_EDITOR_TIMEOUT_MS", 900_000, 60_000, 3_600_000),
    reviewThinkingBudget: integer("reviewThinkingBudget", "OPEN_SCIENCE_REVIEW_THINKING_BUDGET", Number(pin.thinkingBudget ?? 16_000), 0, 65_536),
    // Room for the thinking budget and a full answer (a 64 KB package's pass
    // answered in ~3k tokens after 8k of reasoning).
    reviewMaxOutputTokens: integer("reviewMaxOutputTokens", "OPEN_SCIENCE_REVIEW_MAX_OUTPUT_TOKENS", 32_000, 1_000, 131_072),
    // Editor passes one deliverable may have in one turn: the first, and one
    // after the writer's repair. Deterministic checks are not counted.
    reviewEditorPasses: integer("reviewEditorPasses", "OPEN_SCIENCE_REVIEW_EDITOR_PASSES", 2, 1, 5),
    reviewRepliesEnabled: overrides.reviewRepliesEnabled ?? boolEnv("OPEN_SCIENCE_REVIEW_REPLIES_ENABLED", true),
    reviewReplyTimeoutMs: integer("reviewReplyTimeoutMs", "OPEN_SCIENCE_REVIEW_REPLY_TIMEOUT_MS", 90_000, 5_000, 600_000),
    reviewReplyConcurrency: integer("reviewReplyConcurrency", "OPEN_SCIENCE_REVIEW_REPLY_CONCURRENCY", 2, 1, 8),
    reviewPollMs: integer("reviewPollMs", "OPEN_SCIENCE_REVIEW_POLL_MS", 3_000, 500, 60_000),
    reviewReferenceTimeoutMs: integer("reviewReferenceTimeoutMs", "OPEN_SCIENCE_REVIEW_REFERENCE_TIMEOUT_MS", 8_000, 1_000, 60_000),
  };
}

/**
 * The media marketplace (「循证 GEO」 distribution, build spec §7) and the
 * vendor's 「GEO 查收录」 channel. Neither the base URL nor the key file has a
 * default a deployment could reach: the vendor's documentation names only a
 * placeholder host, and the key is the operator's. Either missing reads as
 * "not configured" (`mediaMarketClient.mjs`), and the market plans without
 * placing an order.
 *
 * The key file is a path, read on every call (a rotation is a file write), and
 * never loaded into this object: the runtime receives no part of it.
 *
 * @param {Record<string, any>} overrides
 */
function mediaMarketSettings(overrides) {
  /** @param {string} key @param {string} name @param {unknown} fallback */
  const read = (key, name, fallback) => {
    if (overrides[key] !== undefined) return overrides[key];
    const value = process.env[name];
    return value == null || value === "" ? fallback : value;
  };
  const url = String(read("mediaMarketUrl", "OPEN_SCIENCE_MEDIA_MARKET_URL", "")).trim().replace(/\/+$/, "");
  if (url) {
    let parsed = null;
    try { parsed = new URL(url); } catch { parsed = null; }
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("OPEN_SCIENCE_MEDIA_MARKET_URL must be an http(s) origin with an optional path and no credentials.");
    }
  }
  const keyFile = String(read("mediaMarketApiKeyFile", "OPEN_SCIENCE_MEDIA_MARKET_API_KEY_FILE", "")).trim();
  if (keyFile && !path.isAbsolute(keyFile)) {
    throw new Error("OPEN_SCIENCE_MEDIA_MARKET_API_KEY_FILE must be an absolute path.");
  }
  const timeoutValue = read("mediaMarketTimeoutMs", "OPEN_SCIENCE_MEDIA_MARKET_TIMEOUT_MS", 15_000);
  const timeout = Number(timeoutValue);
  if (!Number.isSafeInteger(timeout) || timeout < 1_000 || timeout > 120_000) {
    throw new Error(`OPEN_SCIENCE_MEDIA_MARKET_TIMEOUT_MS must be a whole number from 1000 to 120000, got ${JSON.stringify(timeoutValue)}.`);
  }
  // The most the platform's prepaid balance at the vendor may hold. Unset means
  // no top-up is ever requested: how much of the operator's money may sit with
  // a counterparty is the operator's decision, and the code does not guess it.
  const capValue = read("mediaMarketBalanceCapCny", "OPEN_SCIENCE_MEDIA_MARKET_BALANCE_CAP_CNY", null);
  const cap = capValue == null ? null : Number(capValue);
  if (cap != null && (!Number.isFinite(cap) || cap <= 0 || cap > 10_000_000)) {
    throw new Error(`OPEN_SCIENCE_MEDIA_MARKET_BALANCE_CAP_CNY must be a number above 0 and at most 10000000, got ${JSON.stringify(capValue)}.`);
  }
  return {
    mediaMarketUrl: url,
    mediaMarketApiKeyFile: keyFile,
    mediaMarketTimeoutMs: timeout,
    // Plaintext would carry the key in every form; refused unless the vendor
    // offers nothing else and the operator says so.
    mediaMarketAllowPlaintext: overrides.mediaMarketAllowPlaintext ?? boolEnv("OPEN_SCIENCE_MEDIA_MARKET_ALLOW_PLAINTEXT", false),
    mediaMarketBalanceCapCny: cap,
    // `geoInclusionEngines` (which engines the vendor's 查收录 measures) is `geoSettings`'.
  };
}

/**
 * 灵豆 settlement (fusion plan §9.6): EviMed Science's usage settles in EviMed's
 * own credits currency.
 *
 * Hidden knowledge:
 *
 * - Off by default, and off means off: with `OPEN_SCIENCE_EVIMED_CREDITS_ENABLED`
 *   unset the routes are not mounted, no schema is created, no start is refused
 *   and nothing is charged. The usage ledger keeps reserving and settling in CNY
 *   either way — this is an outbound bridge, not a second ledger.
 * - **The key is the one EviMed already issued us.**
 *   `OPEN_SCIENCE_EVIMED_API_KEY_FILE` is the same file the evidence gateway's
 *   `evimedEvidence` credential is read from; it is named here only as a path,
 *   because the credits client reads it on every call so a rotation is a file
 *   write. A second copy of one secret is a second thing to rotate.
 * - Both addresses are full endpoint URLs, and both must be https unless they
 *   are loopback: the key travels in an `Authorization` header on every call.
 * - The owner approved one credit per CNY on 2026-09-29. An explicit 0 still
 *   means not configured. Settlement also requires the separate enabled
 *   switch and actual billing endpoints; the conversion alone spends nothing.
 * - `OPEN_SCIENCE_EVIMED_CREDITS_SIMULATED` replaces the wallet with a simulated
 *   one that lives in the control plane and moves no money (2026-10-04,
 *   `evimedCreditsSimulator.mjs`). It is mutually exclusive with a real wallet's
 *   addresses, and neither that nor a bad starting allowance is judged here: a
 *   typo in a billing knob must not stop the platform, so the billing module
 *   checks both when it is composed and refuses by a named code
 *   (`evimedCreditsRefusal`), the platform booting regardless. The sign-up gift's
 *   length and the monthly gift (`..._SIGNUP_GIFT_DAYS`, `..._MONTHLY_GIFT`) are
 *   judged there too.
 *
 * @param {Record<string, any>} overrides
 */
function evimedCreditsSettings(overrides) {
  /** @param {string} key @param {string} name @param {unknown} fallback */
  const read = (key, name, fallback) => {
    if (overrides[key] !== undefined) return overrides[key];
    const value = process.env[name];
    return value == null || value === "" ? fallback : value;
  };
  /** @param {string} key @param {string} name */
  const endpoint = (key, name) => {
    const value = String(read(key, name, "")).trim().replace(/\/+$/, "");
    if (!value) return "";
    let parsed = null;
    try { parsed = new URL(value); } catch { parsed = null; }
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error(`${name} must be an http(s) URL with an optional path and no credentials.`);
    }
    if (parsed.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname)) {
      throw new Error(`${name} must be https: the shared key travels in every request.`);
    }
    return value;
  };
  /** @param {string} key @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const integer = (key, name, fallback, min, max) => {
    const value = read(key, name, fallback);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(value)}.`);
    }
    return number;
  };
  const enabled = overrides.evimedCreditsEnabled ?? boolEnv("OPEN_SCIENCE_EVIMED_CREDITS_ENABLED", false);
  const keyFile = String(read("evimedCreditsApiKeyFile", "OPEN_SCIENCE_EVIMED_API_KEY_FILE", "")).trim();
  // Only when the module is on. `.env.example` has carried a path relative to
  // the compose directory for this variable since before there was a credits
  // client — that value is what docker's `secrets:` mapping reads, never what
  // the process is handed, and refusing it here would stop every deployment
  // that has nothing to do with 灵豆.
  if (enabled && keyFile && !path.isAbsolute(keyFile)) {
    throw new Error("OPEN_SCIENCE_EVIMED_API_KEY_FILE must be an absolute path when 灵豆 settlement is enabled.");
  }
  const rateValue = read("evimedCreditsPerCny", "OPEN_SCIENCE_EVIMED_CREDITS_PER_CNY", 1);
  const rate = Number(rateValue);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100_000) {
    throw new Error(`OPEN_SCIENCE_EVIMED_CREDITS_PER_CNY must be a number from 0 to 100000, got ${JSON.stringify(rateValue)}.`);
  }
  return {
    evimedCreditsEnabled: enabled,
    // Where a finished run's 灵豆 are deducted, and where a balance is read.
    evimedCreditsUrl: endpoint("evimedCreditsUrl", "OPEN_SCIENCE_EVIMED_CREDITS_URL"),
    evimedCreditsBalanceUrl: endpoint("evimedCreditsBalanceUrl", "OPEN_SCIENCE_EVIMED_CREDITS_BALANCE_URL"),
    evimedCreditsTimeoutMs: integer("evimedCreditsTimeoutMs", "OPEN_SCIENCE_EVIMED_CREDITS_TIMEOUT_MS", 10_000, 1_000, 60_000),
    // The shared EviMed key file — the same one `publicSourceCredentialSpecs`'
    // `evimedEvidence` profile resolves. Read per call, never held here.
    evimedCreditsApiKeyFile: keyFile,
    evimedCreditsPerCny: rate,
    evimedCreditsSimulated: overrides.evimedCreditsSimulated ?? boolEnv("OPEN_SCIENCE_EVIMED_CREDITS_SIMULATED", false),
    // Whole credits a first read of an account's simulated wallet grants. Left
    // as the number it parses to, NaN included: the module judges it.
    evimedCreditsSimulatedStartCredits: Number(read("evimedCreditsSimulatedStartCredits", "OPEN_SCIENCE_EVIMED_CREDITS_SIMULATED_START_CREDITS", SIMULATED_START_CREDITS)),
    // The sign-up gift is that amount as one gifted lot; this is how many days it lasts (its date is fixed, and shown, when
    // it is granted). Left as the number it parses to, NaN included: the module judges it.
    evimedCreditsSignupGiftDays: Number(read("evimedCreditsSignupGiftDays", "OPEN_SCIENCE_EVIMED_CREDITS_SIGNUP_GIFT_DAYS", 30)),
    // The monthly gift, in 灵豆, on each account's own monthly date; 0 is off. Kept as the text it was written in so an
    // amount that is not exact (more than 8 decimals) is refused by the module instead of rounded here.
    evimedCreditsMonthlyGift: String(read("evimedCreditsMonthlyGift", "OPEN_SCIENCE_EVIMED_CREDITS_MONTHLY_GIFT", 0)).trim(),
    // How often the retry sweep looks for a settlement whose backoff elapsed.
    evimedCreditsPollMs: integer("evimedCreditsPollMs", "OPEN_SCIENCE_EVIMED_CREDITS_POLL_MS", 60_000, 5_000, 3_600_000),
  };
}

/**
 * How many bytes the mounted methods may put in front of the model
 * (`capsuleMethods.mjs`, `MAX_MOUNTED_CAPSULE_METHOD_BYTES`): a capsule entry's
 * whole text, a learned method's card. Re-sent in every delegation, so it is a
 * tax on every child prompt a run starts; lower mounts fewer methods, higher
 * makes every child's prompt longer. What it leaves out is counted
 * (`open_science_mounted_methods_left_out_total`).
 * @param {Record<string, any>} overrides
 */
function mountedMethodPromptBytes(overrides) {
  const value = overrides.mountedMethodPromptBytes ?? process.env.OPEN_SCIENCE_MOUNTED_METHOD_PROMPT_BYTES ?? "";
  if (value === "") return MAX_MOUNTED_CAPSULE_METHOD_BYTES;
  const bytes = Number(value);
  if (!Number.isSafeInteger(bytes) || bytes < 4_096 || bytes > 262_144) {
    throw new Error(`OPEN_SCIENCE_MOUNTED_METHOD_PROMPT_BYTES must be a whole number from 4096 to 262144, got ${JSON.stringify(value)}.`);
  }
  return bytes;
}

/**
 * The cosine a learned method must reach against the conversation's first message to be mounted by similarity
 * (`selectLearnedMethods`, `OPEN_SCIENCE_METHOD_MOUNT_MIN_SIMILARITY`, plan 2026-11-04 §5.4 defect 9). 0, the default, sets no floor,
 * which is the mount as it was; the lexical fallback has no cosine and ignores it (`methodSimilarity.nearest`).
 * @param {Record<string, any>} overrides
 */
function methodMountMinSimilarity(overrides) {
  const value = overrides.methodMountMinSimilarity ?? process.env.OPEN_SCIENCE_METHOD_MOUNT_MIN_SIMILARITY ?? "";
  if (value === "") return 0;
  const floor = Number(value);
  if (!Number.isFinite(floor) || floor < 0 || floor >= 1) {
    throw new Error(`OPEN_SCIENCE_METHOD_MOUNT_MIN_SIMILARITY must be a number from 0 to below 1, got ${JSON.stringify(value)}.`);
  }
  return floor;
}

/** @param {Record<string, any>} overrides */
function reviewConfigured(overrides) {
  return overrides.reviewEnabled ?? boolEnv("OPEN_SCIENCE_REVIEW_ENABLED", false);
}

/**
 * The decision model behind the judge port (judgeService.mjs, the J sites) and the reply check's first pass (reviewService.mjs; plan
 * 2026-09-22 §6, the owner's decision of 2026-09-24).
 *
 * - Two providers speak the same typed-question wire (`/systemone`): Bailian's decision model on DashScope (`dashscope.decision` in
 *   deps-version.json) and TypeSafe's Jev (`typesafe.review`). `OPEN_SCIENCE_DECISION_PROVIDER` picks one, `dashscope` by default: the
 *   owner's decision of 2026-12-01 (Jev was for measuring, Bailian is the platform's decision model, and switching is the owner's to do
 *   by hand), and the production host in Beijing gets HTTP 451 from TypeSafe since 2026-11-30. Each provider's model, endpoint, request
 *   ceilings and site pins are its own block of the pin file and nothing else: a threshold is measured on one model, so a site decides
 *   only on the provider whose block calibrated it, and stands down to its original path on the other. A pin that is an alias for Jev,
 *   or not a decision model for Bailian, stops the process at start.
 * - The key is the provider's: the DashScope key the reranker and the reviewer use, or TypeSafe's. `OPEN_SCIENCE_DECISION_API_BASE`
 *   replaces Bailian's endpoint (its documented host carries the workspace id, `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/
 *   compatible-mode/v1`; the pin is the host that needs none). TypeSafe's endpoint is never configurable.
 * - The reply check's first pass needs a measured support threshold, which only the TypeSafe block carries (`supportConfidence`): on
 *   Bailian it is off and the reviewer reads every sentence, as before Jev. Under TypeSafe it is on wherever a key is present; the lever
 *   turns it off with a key in place (principle 15: the reason is cost and latency, the counter is
 *   `open_science_review_jev_requests_total`).
 * - `OPEN_SCIENCE_JEV_ENABLED` (owner, 2026-10-10; default on) is the one switch for every site at once, the reply check's included:
 *   off, the key stays mounted and each site takes the path it had before. The per-site list (`OPEN_SCIENCE_JEV_DISABLED_SITES`) and the
 *   reply check's own lever stay as narrower switches under it. The names keep "Jev" from the port's first provider.
 * - The timeout is how long a background site or the reply check waits before taking its original path. Both providers answer in
 *   0.1–1.3 s, so fifteen seconds is an outage, not a slow answer.
 *
 * @param {Record<string, any>} overrides @param {{ typesafe: string, dashscope: string }} keys
 */
function reviewJevSettings(overrides, keys) {
  const provider = String(overrides.decisionProvider ?? (process.env.OPEN_SCIENCE_DECISION_PROVIDER || "dashscope")).trim();
  if (!["dashscope", "typesafe"].includes(provider)) throw new Error("OPEN_SCIENCE_DECISION_PROVIDER must be dashscope or typesafe.");
  const typesafePin = depsVersions.typesafe?.review ?? {};
  const pin = provider === "typesafe" ? typesafePin : depsVersions.dashscope?.decision ?? {};
  const model = String(pin.model ?? "");
  if (provider === "typesafe" && !/^jev-\d+\.\d+\.\d+$/.test(model)) {
    throw new Error(`deps-version.json typesafe.review.model must be one Jev version (jev-X.Y.Z), got ${JSON.stringify(model)}.`);
  }
  if (provider === "dashscope" && !/^decision-model[a-z0-9.-]{0,48}$/.test(model)) {
    throw new Error(`deps-version.json dashscope.decision.model must be a Bailian decision model, got ${JSON.stringify(model)}.`);
  }
  // Only the TypeSafe block carries a measured support threshold; without one the reply check's first pass is off.
  const threshold = pin.supportConfidence === undefined ? null : Number(pin.supportConfidence);
  const maxRequestTokens = Number(pin.maxRequestTokens);
  const maxStateTokens = Number(pin.maxStateTokens);
  const maxQuestions = pin.maxQuestions === undefined ? null : Number(pin.maxQuestions);
  if ((threshold !== null && !(threshold > 0 && threshold <= 1)) || !Number.isSafeInteger(maxRequestTokens) || !Number.isSafeInteger(maxStateTokens) || maxStateTokens > maxRequestTokens
    || (maxQuestions !== null && !(Number.isSafeInteger(maxQuestions) && maxQuestions >= 1))) {
    throw new Error(`deps-version.json ${provider === "typesafe" ? "typesafe.review" : "dashscope.decision"} must carry the two request ceilings, and supportConfidence in (0, 1] and maxQuestions when it names them.`);
  }
  let apiBase = String(pin.apiBase ?? "").replace(/\/+$/, "");
  if (provider === "dashscope") {
    // An empty value is "not set", as everywhere in .env.
    apiBase = String(overrides.decisionApiBase ?? (process.env.OPEN_SCIENCE_DECISION_API_BASE || apiBase)).trim().replace(/\/+$/, "");
    let parsed = null;
    try { parsed = new URL(apiBase); } catch { parsed = null; }
    if (!parsed || parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname)) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("OPEN_SCIENCE_DECISION_API_BASE must be an https URL with no credentials.");
    }
  }
  const key = provider === "typesafe" ? keys.typesafe : keys.dashscope;
  const keyPresent = Boolean(key);
  const timeoutValue = overrides.reviewJevTimeoutMs ?? (process.env.OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS || 15_000);
  const timeoutMs = Number(timeoutValue);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) {
    throw new Error(`OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS must be a whole number from 1000 to 120000, got ${JSON.stringify(timeoutValue)}.`);
  }
  for(const [site,policy] of Object.entries(pin.sites??{})) {
    if(!/^J([1-9]|1[0-9]|2[0-4])$/.test(site)&&!['reply-check','meta-evidence-role','peer-review-checklist'].includes(site))throw new Error('Unknown registered Jev policy pin.');
    if(!(Number(policy.threshold)>0&&Number(policy.threshold)<=1)||!['uncalibrated','calibrated'].includes(policy.calibration))throw new Error('Invalid registered Jev threshold or calibration pin.');
    if(policy.calibration==='calibrated'&&!/^[a-f0-9]{64}$/.test(policy.promptFingerprint??''))throw new Error('A calibrated Jev policy needs its measured prompt fingerprint.');
  }
  const disabled = String(overrides.jevDisabledSites ?? process.env.OPEN_SCIENCE_JEV_DISABLED_SITES ?? '').split(',').map(value=>value.trim()).filter(Boolean);
  if(disabled.some(id=>!/^J([1-9]|1[0-9]|2[0-4])$/.test(id)&&!['reply-check','meta-evidence-role','peer-review-checklist'].includes(id)))throw new Error('OPEN_SCIENCE_JEV_DISABLED_SITES contains an unknown site.');
  // An empty value is "not set" (`NAME=` in .env.example and in a private override), not the number 0.
  const onlineTimeout=Number(overrides.jevOnlineTimeoutMs ?? (process.env.OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS || 3000));
  const concurrency=Number(overrides.jevBackgroundConcurrency ?? (process.env.OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY || 4));
  if(!Number.isSafeInteger(onlineTimeout)||onlineTimeout<100||onlineTimeout>3000)throw new Error('OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS must be from 100 to 3000.');
  if(!Number.isSafeInteger(concurrency)||concurrency<1||concurrency>32)throw new Error('OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY must be from 1 to 32.');
  // Report lines the register judge (J4) reads per finished run, one Jev request each:
  // the bound on what one run can cost and take (`reportRegisterJudge.mjs`). Counted
  // as `open_science_jev_skipped_total{site="J4",reason="lines_over_cap"}` when it binds.
  const registerValue = overrides.jevRegisterMaxLines ?? (process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES || REGISTER_JUDGE_MAX_LINES);
  const registerMaxLines = Number(registerValue);
  if(!Number.isSafeInteger(registerMaxLines)||registerMaxLines<1||registerMaxLines>5000)throw new Error(`OPEN_SCIENCE_JEV_REGISTER_MAX_LINES must be a whole number from 1 to 5000, got ${JSON.stringify(registerValue)}.`);
  // Read once and folded into both flags below, so a consumer that reads only the reply check's flag cannot miss the master switch.
  const master = Boolean(overrides.jevEnabled ?? boolEnv("OPEN_SCIENCE_JEV_ENABLED", true));
  return {
    decisionProvider: provider,
    decisionApiKey: key,
    reviewJevEnabled: master && threshold !== null && Boolean(overrides.reviewJevEnabled ?? boolEnv("OPEN_SCIENCE_REVIEW_JEV_ENABLED", keyPresent)),
    reviewJevModel: model,
    reviewJevApiBase: apiBase,
    reviewJevSupportConfidence: threshold,
    reviewJevMaxRequestTokens: maxRequestTokens,
    reviewJevMaxStateTokens: maxStateTokens,
    reviewJevMaxQuestions: maxQuestions,
    // TypeSafe's endpoint whatever the provider: the patient-matching fit (patientMatchingModels.mjs) is Jev's rubric and calls it alone.
    typesafeApiBase: String(typesafePin.apiBase ?? "").replace(/\/+$/, ""),
    reviewJevTimeoutMs: timeoutMs,
    jevEnabled: master && keyPresent,
    jevDisabledSites: disabled,
    jevOnlineTimeoutMs: onlineTimeout,
    jevBackgroundConcurrency: concurrency,
    jevRegisterMaxLines: registerMaxLines,
    jevSites: pin.sites ?? {},
  };
}

export function loadConfig(overrides = {}) {
  const rootDir = overrides.rootDir ?? process.cwd();
  const port = Number(overrides.port ?? process.env.OPEN_SCIENCE_PORT ?? 8787);
  const dataDir =
    overrides.dataDir ??
    process.env.OPEN_SCIENCE_DATA_DIR ??
    path.join(rootDir, ".openscience-web-data");
  // The runtime's *shape*: a real agent kernel in a container, or the in-process
  // fake the tests and local demos run against. The value used to be spelled
  // "opencode" because the only real kernel was OpenCode; the name outlived the
  // kernel, and a deployment still setting it is configuring something that
  // does not exist, so it is refused by name rather than quietly accepted.
  const runtimeMode = String(
    overrides.runtimeMode ?? process.env.OPEN_SCIENCE_RUNTIME_MODE ?? "kernel",
  ).trim().toLowerCase();
  if (runtimeMode === "opencode") {
    throw new Error(
      'OPEN_SCIENCE_RUNTIME_MODE no longer accepts "opencode": DSH is the only kernel. Use "kernel".',
    );
  }
  if (!["kernel", "mock"].includes(runtimeMode)) {
    throw new Error(`OPEN_SCIENCE_RUNTIME_MODE must be "kernel" or "mock", got "${runtimeMode}".`);
  }
  // Removed variables fail loudly for one release rather than being aliased or
  // ignored: a deployment still exporting one is a deployment configuring
  // something that no longer exists, and silence hides that until someone
  // wonders why the setting never took effect.
  for (const [oldName, remedy] of [
    ["OPEN_SCIENCE_RUNTIME_KERNEL", "DSH is the only kernel; remove this variable"],
    ["OPEN_SCIENCE_OPENCODE_BIN", "set OPEN_SCIENCE_DSH_BIN instead"],
    ["OPEN_SCIENCE_OPENCODE_VERSION", "set OPEN_SCIENCE_DSH_VERSION instead"],
    // Research memory is a schema of the control-plane database now, not a
    // service to address and authenticate against. A deployment still setting
    // these is pointing at something that is not there, and the failure it
    // would otherwise get is silence.
    ["OPEN_SCIENCE_MEMOS_URL", "research memory lives in the control-plane database; remove this variable"],
    ["OPEN_SCIENCE_MEMOS_ACCESS_TOKEN", "research memory needs no credential of its own; remove this variable"],
    ["OPEN_SCIENCE_MEMOS_ACCESS_TOKEN_FILE", "research memory needs no credential of its own; remove this variable"],
    ["OPEN_SCIENCE_MEMOS_REQUEST_TIMEOUT_MS", "research memory is an in-process store; remove this variable"],
    ["OPEN_SCIENCE_REQUIRE_MEMOS", "research memory exists exactly when the control-plane database does; remove this variable"],
    ["OPEN_SCIENCE_MEMOS_CONTEXT_LIMIT", "the memory context budget is gone with the legacy memory engine; remove this variable"],
    ["OPEN_SCIENCE_MEMOS_CONTEXT_MAX_CHARS", "the memory context budget is gone with the legacy memory engine; remove this variable"],
    ["OPEN_SCIENCE_MEMOS_ENGINE_URL", "the recall index is OpenViking; set OPEN_SCIENCE_OPENVIKING_URL instead"],
    ["OPEN_SCIENCE_REQUIRE_MEMORY_INDEX", "set OPEN_SCIENCE_MEMORY_INDEX_STRICT instead"],
    // The MinerU container read its input from a shared staging directory
    // under a shared group. The in-house parser receives the bytes in the
    // request itself, so there is no directory, owner or group to configure.
    ["OPEN_SCIENCE_DOCUMENT_PARSER_STAGING_DIR", "the parser receives the bytes over HTTP; remove this variable"],
    ["OPEN_SCIENCE_DOCUMENT_PARSER_UID", "the parser receives the bytes over HTTP; remove this variable"],
    ["OPEN_SCIENCE_DOCUMENT_PARSER_GID", "the parser receives the bytes over HTTP; remove this variable"],
  ]) {
    if (process.env[oldName]) throw new Error(`${oldName} is not read any more: ${remedy}.`);
  }
  const dshBin = overrides.dshBin ?? process.env.OPEN_SCIENCE_DSH_BIN ?? "dsh";
  const legacyDevAuth = overrides.devAuth ?? boolEnv("OPEN_SCIENCE_DEV_AUTH", true);
  const authMode = String(
    overrides.authMode ?? process.env.OPEN_SCIENCE_AUTH_MODE ?? (legacyDevAuth ? "development" : "local"),
  ).trim().toLowerCase();
  const devAuth = authMode === "development";
  const production = overrides.production ?? process.env.NODE_ENV === "production";
  const localAutoConfig = !production && (
    overrides.localAutoConfig ?? boolEnv("OPEN_SCIENCE_LOCAL_AUTO_CONFIG", false)
  );
  const localSecretsDir = localAutoConfig ? path.resolve(rootDir, "..", ".evimed-local", "secrets") : "";
  const localSecretFile = (name) => {
    const candidate = localSecretsDir ? path.join(localSecretsDir, name) : "";
    return candidate && fs.existsSync(candidate) ? candidate : "";
  };
  const runtimeSkillDirs =
    overrides.runtimeSkillDirs ??
    (process.env.OPEN_SCIENCE_RUNTIME_SKILL_DIRS != null
      ? listEnv("OPEN_SCIENCE_RUNTIME_SKILL_DIRS")
      : [
          path.join(rootDir, "runtime/skills/core"),
          path.join(rootDir, "runtime/skills/curated-scientific"),
          path.join(rootDir, "runtime/skills/office"),
        ]);
  // Deliberately NOT the list of everything the release binds. The image bakes
  // its skill roots in rather than copying them per project — adding
  // `capability-skills` here made
  // the host runtime try to deliver a tree it must not, which surfaced as a 409
  // where a timeout was expected. What a release must digest is the generator's
  // list in `scripts/ops/generate-release-manifest.mjs`, which is a superset, so
  // `runtimeReleasePolicyError`'s membership check still holds.
  const agentPackageDirs =
    overrides.agentPackageDirs ??
    (process.env.OPEN_SCIENCE_AGENT_PACKAGE_DIRS != null
      ? listEnv("OPEN_SCIENCE_AGENT_PACKAGE_DIRS")
      : [bundledAgentPackagesDir]);
  const capabilityDirs = overrides.capabilityDirs ?? (process.env.OPEN_SCIENCE_CAPABILITY_DIRS != null
    ? listEnv("OPEN_SCIENCE_CAPABILITY_DIRS") : [bundledCapabilitiesDir]);
  const capabilitySkillsDir = overrides.capabilitySkillsDir ?? bundledCapabilitySkillsDir;
  const configuredMcpSourceDir =
    overrides.evimedMcpSourceDir ??
    process.env.OPEN_SCIENCE_EVIMED_MCP_SOURCE_DIR ??
    bundledEviMedMcpDir;
  const localMetaAgentRoot = localAutoConfig
    ? path.resolve(rootDir, "..", "项目代码", "meta")
    : "";
  const configuredMetaAgentRoot =
    overrides.metaAgentRoot ??
    process.env.OPEN_SCIENCE_META_AGENT_ROOT ??
    (localMetaAgentRoot && fs.existsSync(path.join(localMetaAgentRoot, "new_meta", "main.py"))
      ? localMetaAgentRoot
      : "");
  const configuredMetaAgentPython =
    overrides.metaAgentPython ?? process.env.OPEN_SCIENCE_META_AGENT_PYTHON ?? "";
  const localPharmacyReferenceDb = localAutoConfig
    ? path.resolve(rootDir, "..", ".evimed-local", "data", "pharmacy-reference.sqlite")
    : "";
  const configuredPharmacyReferenceDb =
    overrides.pharmacyReferenceDb ??
    process.env.OPEN_SCIENCE_PHARMACY_REFERENCE_DB ??
    (localPharmacyReferenceDb && fs.existsSync(localPharmacyReferenceDb) ? localPharmacyReferenceDb : "");
  // The terminology file term_normalize reads (scripts/ops/build-terminology.mjs). A host runtime reads it by this path; Docker runtimes reach it
  // through the evidence adapter (EVIMED_TERMINOLOGY_SEARCH_URL), which mounts it from the data volume.
  const configuredTerminologyDb = overrides.terminologyDb ?? process.env.OPEN_SCIENCE_TERMINOLOGY_DB ?? "";
  const specialistAgentDefinitions = {
    mendelianRandomization: {
      rootEnv: "OPEN_SCIENCE_MR_AGENT_ROOT",
      pythonEnv: "OPEN_SCIENCE_MR_AGENT_PYTHON",
      localDir: "孟德尔随机化",
      marker: "mr_agent/core/engine.py",
    },
    bibliometricAnalysis: {
      rootEnv: "OPEN_SCIENCE_BIBLIOMETRIC_AGENT_ROOT",
      pythonEnv: "OPEN_SCIENCE_BIBLIOMETRIC_AGENT_PYTHON",
      localDir: "文献剂量分析",
      marker: "src/bibliometric/pipeline.py",
    },
    researchTopicSelection: {
      rootEnv: "OPEN_SCIENCE_RESEARCH_TOPIC_AGENT_ROOT",
      pythonEnv: "OPEN_SCIENCE_RESEARCH_TOPIC_AGENT_PYTHON",
      localDir: "科研选题",
      marker: "services/task_service.py",
    },
    peerReview: {
      rootEnv: "OPEN_SCIENCE_PEER_REVIEW_AGENT_ROOT",
      pythonEnv: "OPEN_SCIENCE_PEER_REVIEW_AGENT_PYTHON",
      localDir: "论文审稿",
      marker: "src/main_v2.py",
    },
    drugSafetyAnalysis: {
      rootEnv: "OPEN_SCIENCE_DRUG_SAFETY_AGENT_ROOT",
      pythonEnv: "OPEN_SCIENCE_DRUG_SAFETY_AGENT_PYTHON",
      localDir: "药物安全分析agent",
      marker: "safety_agent/analysis/pipeline.py",
    },
  };
  const configuredSpecialistAgents = overrides.specialistAgents ?? Object.fromEntries(
    Object.entries(specialistAgentDefinitions).map(([key, definition]) => {
      const localRoot = localAutoConfig ? path.resolve(rootDir, "..", "项目代码", definition.localDir) : "";
      const root = (process.env[definition.rootEnv] ?? "").trim()
        || (localRoot && fs.existsSync(path.join(localRoot, definition.marker)) ? localRoot : "");
      const python = (process.env[definition.pythonEnv] ?? "").trim();
      return [key, { root, python }];
    }),
  );
  const evimedAdapterUrls = overrides.evimedAdapterUrls ?? Object.fromEntries(
    [
      ["biomedicalSourceSearch", "EVIMED_BIOMEDICAL_SOURCE_SEARCH_URL"],
      ["literatureSearch", "EVIMED_LITERATURE_SEARCH_URL"],
      ["guidelineSearch", "EVIMED_GUIDELINE_SEARCH_URL"],
      ["clinicalTrialSearch", "EVIMED_CLINICAL_TRIAL_SEARCH_URL"],
      ["patentSearch", "EVIMED_PATENT_SEARCH_URL"],
      ["pharmacyReferenceSearch", "EVIMED_PHARMACY_REFERENCE_SEARCH_URL"],
      ["terminologyLookup", "EVIMED_TERMINOLOGY_SEARCH_URL"],
      ["drugLabelSearch", "EVIMED_DRUG_LABEL_SEARCH_URL"],
      ["adrCaseQuery", "EVIMED_ADR_CASE_QUERY_URL"],
      ["adrSignalAnalysis", "EVIMED_ADR_SIGNAL_ANALYSIS_URL"],
      ["offlabelEvidencePacket", "EVIMED_OFFLABEL_EVIDENCE_PACKET_URL"],
      ["comprehensiveDrugEvaluation", "EVIMED_COMPREHENSIVE_DRUG_EVALUATION_URL"],
      ["drugSelectionEvaluation", "EVIMED_DRUG_SELECTION_EVALUATION_URL"],
      ["metaAnalysis", "EVIMED_META_ANALYSIS_URL"],
      ["mendelianRandomization", "EVIMED_MR_ANALYSIS_URL"],
      ["bibliometricAnalysis", "EVIMED_BIBLIOMETRIC_ANALYSIS_URL"],
      ["researchTopicSelection", "EVIMED_RESEARCH_TOPIC_SELECTION_URL"],
      ["peerReview", "EVIMED_PEER_REVIEW_URL"],
      ["drugSafetyAnalysis", "EVIMED_DRUG_SAFETY_ANALYSIS_URL"],
    ]
      .map(([key, envName]) => [key, (process.env[envName] ?? "").trim()])
      .filter(([, value]) => value),
  );
  const evimedWorkloadSecret = configuredSecret(overrides, {
    overrideValue: "evimedWorkloadSigningSecret",
    overrideFile: "evimedWorkloadSigningSecretFile",
    valueEnv: "OPEN_SCIENCE_EVIMED_WORKLOAD_SIGNING_SECRET",
    fileEnv: "OPEN_SCIENCE_EVIMED_WORKLOAD_SIGNING_SECRET_FILE",
    codePrefix: "evimed_workload_signing_secret",
    defaultFile: localSecretFile("evimed-workload.signing"),
  });
  const deepseekSecret = preferredFileSecret(overrides, {
    overrideValue: "deepseekApiKey",
    overrideFile: "deepseekApiKeyFile",
    valueEnv: "OPEN_SCIENCE_DEEPSEEK_API_KEY",
    fileEnv: "OPEN_SCIENCE_DEEPSEEK_API_KEY_FILE",
    codePrefix: "deepseek_api_key",
    defaultFile: localSecretFile("deepseek.api-key"),
  });
  const modelGatewaySecret = preferredFileSecret(overrides, {
    overrideValue: "modelGatewaySigningSecret",
    overrideFile: "modelGatewaySigningSecretFile",
    valueEnv: "OPEN_SCIENCE_MODEL_GATEWAY_SIGNING_SECRET",
    fileEnv: "OPEN_SCIENCE_MODEL_GATEWAY_SIGNING_SECRET_FILE",
    codePrefix: "model_gateway_signing_secret",
    defaultFile: localSecretFile("model-gateway.signing"),
  });
  // Optional. Empty means the probe hop is unauthenticated, which is stated in
  // every answer rather than left for someone to discover.
  const geoProbeSecret = preferredFileSecret(overrides, {
    overrideValue: "geoProbeSigningSecret",
    overrideFile: "geoProbeSigningSecretFile",
    valueEnv: "OPEN_SCIENCE_GEO_PROBE_SIGNING_SECRET",
    fileEnv: "OPEN_SCIENCE_GEO_PROBE_SIGNING_SECRET_FILE",
    codePrefix: "geo_probe_signing_secret",
    defaultFile: localSecretFile("geo-probe.signing"),
  });
  // The probe host's Bearer token (B1-4b, 2026-12-11): the host answers 401 to a request without it, whatever its signature. Optional, like
  // the signing secret: a host that wants none is sent none.
  const geoProbeToken = preferredFileSecret(overrides, {
    overrideValue: "geoProbeToken",
    overrideFile: "geoProbeTokenFile",
    valueEnv: "OPEN_SCIENCE_GEO_PROBE_TOKEN",
    fileEnv: "OPEN_SCIENCE_GEO_PROBE_TOKEN_FILE",
    codePrefix: "geo_probe_token",
    defaultFile: localSecretFile("geo-probe.token"),
  });
  const materialsProjectSecret = preferredFileSecret(overrides, {
    overrideValue: "materialsProjectApiKey",
    overrideFile: "materialsProjectApiKeyFile",
    valueEnv: "OPEN_SCIENCE_MATERIALS_PROJECT_API_KEY",
    fileEnv: "OPEN_SCIENCE_MATERIALS_PROJECT_API_KEY_FILE",
    codePrefix: "materials_project_api_key",
    defaultFile: localSecretFile("materials-project.api-key"),
  });
  const publicSourceCredentialSpecs = {
    evimedEvidence: ["evimedApiKey", "OPEN_SCIENCE_EVIMED_API_KEY", "evimed.api-key"],
    semanticScholar: ["semanticScholarApiKey", "OPEN_SCIENCE_SEMANTIC_SCHOLAR_API_KEY", "semantic-scholar.api-key"],
    core: ["coreApiKey", "OPEN_SCIENCE_CORE_API_KEY", "core.api-key"],
    unpaywall: ["unpaywallEmail", "OPEN_SCIENCE_UNPAYWALL_EMAIL", "unpaywall.email"],
    umls: ["umlsApiKey", "OPEN_SCIENCE_UMLS_API_KEY", "umls.api-key"],
    omim: ["omimApiKey", "OPEN_SCIENCE_OMIM_API_KEY", "omim.api-key"],
    addgene: ["addgeneApiKey", "OPEN_SCIENCE_ADDGENE_API_KEY", "addgene.api-key"],
    biogrid: ["biogridApiKey", "OPEN_SCIENCE_BIOGRID_API_KEY", "biogrid.api-key"],
    iuphar: ["iupharApiKey", "OPEN_SCIENCE_IUPHAR_API_KEY", "iuphar.api-key"],
    opengwas: ["opengwasJwt", "OPEN_SCIENCE_OPENGWAS_JWT", "opengwas.jwt"],
    // Rate-ceiling keys, not authorizing ones: both upstreams serve without
    // them, just slower. Injected by host in the gateway rather than through a
    // credential profile, because a profiled host is *required* to carry one.
    ncbi: ["ncbiApiKey", "OPEN_SCIENCE_NCBI_API_KEY", "ncbi.api-key"],
    openFda: ["openFdaApiKey", "OPEN_SCIENCE_OPENFDA_API_KEY", "openfda.api-key"],
  };
  const publicSourceCredentialSecrets = Object.fromEntries(
    Object.entries(publicSourceCredentialSpecs).map(([profile, [overrideValue, valueEnv, localFile]]) => {
      const loaded = preferredFileSecret(overrides, {
        overrideValue,
        overrideFile: `${overrideValue}File`,
        valueEnv,
        fileEnv: `${valueEnv}_FILE`,
        codePrefix: `public_source_${profile.replaceAll(/([A-Z])/g, "_$1").toLowerCase()}`,
        defaultFile: localSecretFile(localFile),
        // The EviMed evidence key is shared with the knowledge plugin since
        // 2026-09-22 (its evimed-api exit); refusing its group bit silently
        // turned every EviMed evidence call into `credential_missing`.
        allowGroupRead: profile === "evimedEvidence",
      });
      // The deployment's EviMed evidence key is optional (owner ruling
      // 2026-10-04: a researcher configures a source nobody configured where they
      // use it). Compose binds /dev/null where a deployment has none, which reads
      // as none rather than as a broken secret.
      const none = profile === "evimedEvidence" && loaded.error === "public_source_evimed_evidence_file_not_regular";
      return [profile, none ? { value: "", source: "none", error: null } : loaded];
    }),
  );
  // The reranker's credential. It is the same host file the recall index's own
  // configuration is rendered from: the control plane already holds every
  // server-side credential, and the reranker runs here because the index's
  // reranked endpoint cannot reach our memory leaves. The runtime container
  // never receives it.
  const dashscopeSecret = preferredFileSecret(overrides, {
    overrideValue: "dashscopeApiKey",
    overrideFile: "dashscopeApiKeyFile",
    valueEnv: "OPEN_SCIENCE_DASHSCOPE_API_KEY",
    fileEnv: "OPEN_SCIENCE_DASHSCOPE_API_KEY_FILE",
    codePrefix: "dashscope_api_key",
    defaultFile: localSecretFile("dashscope.api-key"),
  });
  // TypeSafe's key, for Jev, the reply check's first pass (reviewService.mjs).
  // Control plane only, like the DashScope key: no runtime ever receives it.
  // Optional: compose binds /dev/null where a deployment has none, which reads
  // as no key rather than as a broken secret, and the reply check then asks
  // the reviewer model about every sentence, as it did before Jev.
  const typesafeSecret = (() => {
    const loaded = preferredFileSecret(overrides, {
      overrideValue: "typesafeApiKey",
      overrideFile: "typesafeApiKeyFile",
      valueEnv: "OPEN_SCIENCE_TYPESAFE_API_KEY",
      fileEnv: "OPEN_SCIENCE_TYPESAFE_API_KEY_FILE",
      codePrefix: "typesafe_api_key",
      defaultFile: localSecretFile("typesafe.api-key"),
    });
    return loaded.error === "typesafe_api_key_file_not_regular" ? { value: "", source: "none", error: null } : loaded;
  })();
  const toolUniverseSecret = preferredFileSecret(overrides, {
    overrideValue: "toolUniverseApiToken", overrideFile: "toolUniverseApiTokenFile",
    valueEnv: "OPEN_SCIENCE_TOOLUNIVERSE_API_TOKEN", fileEnv: "OPEN_SCIENCE_TOOLUNIVERSE_API_TOKEN_FILE",
    codePrefix: "tooluniverse_api_token", defaultFile: localSecretFile("tooluniverse.token"), allowGroupRead: true,
  });
  const openVikingSecret = preferredFileSecret(overrides, {
    overrideValue: "openVikingApiKey",
    overrideFile: "openVikingApiKeyFile",
    valueEnv: "OPEN_SCIENCE_OPENVIKING_API_KEY",
    fileEnv: "OPEN_SCIENCE_OPENVIKING_API_KEY_FILE",
    codePrefix: "openviking_api_key",
    defaultFile: localSecretFile("openviking.api-key"),
  });
  // The static bearer the OpenViking service calls the model gateway with
  // (`openVikingModelCaller.mjs`): generated by `configure:production-state`
  // beside the engine's root key, rendered into the engine's `ov.conf` as
  // `vlm.api_key` and copied into the secrets volume for this process. It is
  // not a provider key and buys nothing outside this deployment. A deployment
  // that has not re-run `configure:production-state` since v0.5.0 has no such
  // file: the caller is then off, named in readiness, and nothing else changes.
  const openVikingModelSecret = preferredFileSecret(overrides, {
    overrideValue: "openVikingModelKey",
    overrideFile: "openVikingModelKeyFile",
    valueEnv: "OPEN_SCIENCE_OPENVIKING_MODEL_KEY",
    fileEnv: "OPEN_SCIENCE_OPENVIKING_MODEL_KEY_FILE",
    codePrefix: "openviking_model_key",
    defaultFile: localSecretFile("openviking-model.key"),
  });
  const documentParserSecret = preferredFileSecret(overrides, {
    overrideValue: "documentParserToken",
    overrideFile: "documentParserTokenFile",
    valueEnv: "OPEN_SCIENCE_DOCUMENT_PARSER_TOKEN",
    fileEnv: "OPEN_SCIENCE_DOCUMENT_PARSER_TOKEN_FILE",
    codePrefix: "document_parser_token",
    defaultFile: localSecretFile("document-parser.token"),
  });
  const openListSecret = preferredFileSecret(overrides, {
    overrideValue: "openListToken",
    overrideFile: "openListTokenFile",
    valueEnv: "OPEN_SCIENCE_OPENLIST_TOKEN",
    fileEnv: "OPEN_SCIENCE_OPENLIST_TOKEN_FILE",
    codePrefix: "openlist_token",
    defaultFile: localSecretFile("openlist.token"),
  });
  const databaseSecret = preferredFileSecret(overrides, {
    overrideValue: "databaseUrl",
    overrideFile: "databaseUrlFile",
    valueEnv: "OPEN_SCIENCE_DATABASE_URL",
    fileEnv: "OPEN_SCIENCE_DATABASE_URL_FILE",
    codePrefix: "database_url",
  });
  const bootstrapSecret = configuredSecret(overrides, {
    overrideValue: "bootstrapPassword",
    overrideFile: "bootstrapPasswordFile",
    valueEnv: "OPEN_SCIENCE_BOOTSTRAP_PASSWORD",
    fileEnv: "OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE",
    codePrefix: "bootstrap_password",
    defaultFile: localSecretFile("bootstrap-password"),
  });
  const metricsSecret = operatorMetricsSecret(overrides);
  // Alertmanager's credential for the alert receiver (alertReceiver.mjs):
  // its own, not the scrape token — reading metrics and writing to the
  // operators' inbox are different permissions. Unset, the receiver answers
  // 404 like the metrics route does without its token.
  const alertReceiverSecret = configuredSecret(overrides, {
    overrideValue: "alertReceiverToken",
    overrideFile: "alertReceiverTokenFile",
    valueEnv: "OPEN_SCIENCE_ALERT_RECEIVER_TOKEN",
    fileEnv: "OPEN_SCIENCE_ALERT_RECEIVER_TOKEN_FILE",
    codePrefix: "alert_receiver_token",
  });
  const oidcClientSecret = configuredSecret(overrides, {
    overrideValue: "oidcClientSecret",
    overrideFile: "oidcClientSecretFile",
    valueEnv: "OPEN_SCIENCE_OIDC_CLIENT_SECRET",
    fileEnv: "OPEN_SCIENCE_OIDC_CLIENT_SECRET_FILE",
    codePrefix: "oidc_client_secret",
  });
  const oidcFlowSecret = configuredSecret(overrides, {
    overrideValue: "oidcFlowSecret",
    overrideFile: "oidcFlowSecretFile",
    valueEnv: "OPEN_SCIENCE_OIDC_FLOW_SECRET",
    fileEnv: "OPEN_SCIENCE_OIDC_FLOW_SECRET_FILE",
    codePrefix: "oidc_flow_secret",
  });
  const release = releaseManifestConfig(overrides);
  const runtimeDataVolume =
    overrides.runtimeDataVolume ?? process.env.OPEN_SCIENCE_RUNTIME_DATA_VOLUME ?? "";
  // The kernel has no TCP transport, and this is where that fact belongs.
  // Its web host refuses to bind anything but loopback, so a published port
  // maps to an interface nothing is listening on; and the container entrypoint
  // that seeds the profile, disables telemetry and injects the deployment's
  // settings is the same script that runs the socat bridge, so the TCP path
  // skipped all of it. A non-production DSH deployment used to take the TCP
  // default silently and produce a container that died during boot saying it
  // had no profile. Kept as a refusal rather than a silent coercion: a
  // deployment that asked for TCP is a deployment expecting a published port.
  // rt: which provider runs a project's runtime (plan §3.1 #1). `docker` is a
  // container on this host behind the runtime controller; `agentbay` is one
  // Alibaba AgentBay cloud session per project, reached over its session link.
  const runtimeProvider = String(overrides.runtimeProvider ?? process.env.OPEN_SCIENCE_RUNTIME_PROVIDER ?? "docker").trim().toLowerCase();
  const runtimeCapacityMode = String(overrides.runtimeCapacityMode ?? process.env.OPEN_SCIENCE_RUNTIME_CAPACITY_MODE ?? "fixed").trim().toLowerCase();
  if (!["fixed", "adaptive"].includes(runtimeCapacityMode)) throw new Error("OPEN_SCIENCE_RUNTIME_CAPACITY_MODE must be fixed or adaptive.");
  if (runtimeCapacityMode === "adaptive" && (runtimeMode !== "kernel" || runtimeProvider !== "docker" ||
      (overrides.runtimeSandboxMode ?? process.env.OPEN_SCIENCE_RUNTIME_SANDBOX_MODE ?? "host") !== "docker")) {
    throw new Error("Adaptive runtime capacity requires the Docker kernel sandbox.");
  }
  if (!["docker", "agentbay"].includes(runtimeProvider)) {
    throw new Error(`OPEN_SCIENCE_RUNTIME_PROVIDER must be "docker" or "agentbay", got "${runtimeProvider}".`);
  }
  // `wss` is the AgentBay session link: the kernel still listens on loopback
  // inside the session, and the control plane reaches it through the link and
  // the session bridge (deploy/runtime-dsh/evimed-session-bridge.mjs). Each
  // provider has exactly one transport. A Docker runtime asked to use `wss` is
  // refused by name; an AgentBay runtime is always reached over its links, and
  // a `unix` beside it is accepted because the compose files hand the Docker
  // value to every service that builds a launch plan — the controller and the
  // receipt scheduler keep running Docker runtimes on this host — so the switch
  // is the provider alone.
  const runtimeTransportSetting =
    overrides.runtimeTransport ?? process.env.OPEN_SCIENCE_RUNTIME_TRANSPORT ?? (runtimeProvider === "agentbay" ? "wss" : "unix");
  if (!["unix", "wss"].includes(runtimeTransportSetting)) {
    throw new Error(`OPEN_SCIENCE_RUNTIME_TRANSPORT must be "unix" or "wss", got "${runtimeTransportSetting}".`);
  }
  if (runtimeProvider === "docker" && runtimeTransportSetting === "wss") {
    throw new Error(`OPEN_SCIENCE_RUNTIME_TRANSPORT "wss" does not fit OPEN_SCIENCE_RUNTIME_PROVIDER "docker": a Docker runtime is reached over its unix socket; "wss" is the AgentBay provider's link.`);
  }
  const runtimeTransport = runtimeProvider === "agentbay" ? "wss" : runtimeTransportSetting;
  const backupDir = overrides.backupDir ?? process.env.OPEN_SCIENCE_BACKUP_DIR ?? "";

  // The JSON setting of the evolution module is read without throwing (`environmentJsonList`).
  const dependencyAllowlist = overrides.evolutionDependencyAllowlist !== undefined
    ? { value: overrides.evolutionDependencyAllowlist, issue: false }
    : environmentJsonList("OPEN_SCIENCE_EVOLUTION_DEPENDENCY_ALLOWLIST");
  const config = {
    host: overrides.host ?? process.env.OPEN_SCIENCE_HOST ?? "127.0.0.1",
    port,
    rootDir,
    dataDir,
    examplesDir:
      overrides.examplesDir ?? process.env.OPEN_SCIENCE_EXAMPLES_DIR ?? bundledExamplesDir,
    usersFile: overrides.usersFile ?? process.env.OPEN_SCIENCE_USERS_FILE ?? path.join(dataDir, "users.json"),
    sessionsFile:
      overrides.sessionsFile ?? process.env.OPEN_SCIENCE_SESSIONS_FILE ?? path.join(dataDir, ".openscience", "sessions.json"),
    sessionTtlMs: Number(overrides.sessionTtlMs ?? process.env.OPEN_SCIENCE_SESSION_TTL_MS ?? defaultSessionTtlMs),
    // How often the web process deletes expired sign-ins from the PostgreSQL
    // session store, and how many at most per pass (store.mjs
    // `purgeExpiredSessions`; counted as open_science_auth_sessions_purged_total).
    // An expired row is never accepted, so these bound the table, not access:
    // hourly passes of a thousand clear a backlog the size production had
    // (1,362 on 2026-09-27) in two hours and outpace a deployment that signs
    // in a few dozen times a day by far, while each pass stays one short
    // indexed delete. The interval is floored at a minute where it is armed.
    authSessionPurgeIntervalMs: Number(
      overrides.authSessionPurgeIntervalMs ?? process.env.OPEN_SCIENCE_AUTH_SESSION_PURGE_INTERVAL_MS ?? 3_600_000,
    ),
    authSessionPurgeBatch: Number(
      overrides.authSessionPurgeBatch ?? process.env.OPEN_SCIENCE_AUTH_SESSION_PURGE_BATCH ?? 1_000,
    ),
    bootstrapUser: overrides.bootstrapUser ?? process.env.OPEN_SCIENCE_BOOTSTRAP_USER ?? "",
    bootstrapPassword: bootstrapSecret.value,
    bootstrapPasswordSource: bootstrapSecret.source,
    bootstrapPasswordError: bootstrapSecret.error,
    publicUrl: overrides.publicUrl ?? process.env.OPEN_SCIENCE_PUBLIC_URL ?? "",
    operatorMetricsToken: metricsSecret.value,
    operatorMetricsTokenSource: metricsSecret.source,
    operatorMetricsTokenError: metricsSecret.error,
    alertReceiverToken: alertReceiverSecret.value,
    alertReceiverTokenSource: alertReceiverSecret.source,
    alertReceiverTokenError: alertReceiverSecret.error,
    releaseManifest: release.manifest,
    releaseManifestSource: release.source,
    releaseManifestError: release.error,
    releaseId: overrides.releaseId ?? process.env.OPEN_SCIENCE_RELEASE_ID ?? release.manifest?.app.releaseId ?? "",
    sourceRevision:
      overrides.sourceRevision ?? process.env.OPEN_SCIENCE_SOURCE_REVISION ?? release.manifest?.source.revision ?? "",
    buildCreatedAt:
      overrides.buildCreatedAt ?? process.env.OPEN_SCIENCE_BUILD_CREATED ?? release.manifest?.source.createdAt ?? "",
    appVersion: overrides.appVersion ?? process.env.OPEN_SCIENCE_APP_VERSION ?? release.manifest?.app.version ?? "0.1.3",
    webContainerImage:
      overrides.webContainerImage ??
      process.env.OPEN_SCIENCE_WEB_CONTAINER_IMAGE ??
      release.manifest?.web.image ??
      "open-science-web:0.1.3",
    staticDir: overrides.staticDir ?? process.env.OPEN_SCIENCE_STATIC_DIR ?? "",
    backupMode: overrides.backupMode ?? process.env.OPEN_SCIENCE_BACKUP_MODE ?? "disabled",
    backupDir,
    backupStateFile:
      overrides.backupStateFile ??
      process.env.OPEN_SCIENCE_BACKUP_STATE_FILE ??
      (backupDir ? path.join(backupDir, ".open-science-backup-state.json") : ""),
    postgresBackupStateFile: overrides.postgresBackupStateFile ?? process.env.OPEN_SCIENCE_POSTGRES_BACKUP_STATE_FILE ?? "",
    postgresBackupMaxAgeSeconds: Number(overrides.postgresBackupMaxAgeSeconds ?? process.env.OPEN_SCIENCE_POSTGRES_BACKUP_MAX_AGE_SECONDS ?? 90000),
    backupIntervalSeconds: Number(
      overrides.backupIntervalSeconds ?? process.env.OPEN_SCIENCE_BACKUP_INTERVAL_SECONDS ?? 86_400,
    ),
    backupHealthGraceSeconds: Number(
      overrides.backupHealthGraceSeconds ?? process.env.OPEN_SCIENCE_BACKUP_HEALTH_GRACE_SECONDS ?? 1_800,
    ),
    backupRetentionDays: Number(overrides.backupRetentionDays ?? process.env.OPEN_SCIENCE_BACKUP_RETENTION_DAYS ?? 0),
    backupPassphraseConfigured:
      overrides.backupPassphraseConfigured ??
      (
        boolEnv("OPEN_SCIENCE_BACKUP_ENCRYPTION_ACK", false) ||
        Boolean(process.env.OPEN_SCIENCE_BACKUP_PASSPHRASE || process.env.OPEN_SCIENCE_BACKUP_PASSPHRASE_FILE)
      ),
    backupExternalAck:
      overrides.backupExternalAck ?? boolEnv("OPEN_SCIENCE_BACKUP_EXTERNAL_ACK", false),
    restoreDrillAck: overrides.restoreDrillAck ?? boolEnv("OPEN_SCIENCE_RESTORE_DRILL_ACK", false),
    authMode,
    devAuth,
    // The owner opened self-registration on 2026-09-29. A deployment can
    // still explicitly disable it; existing account passwords stay unchanged.
    selfRegistrationEnabled:
      overrides.selfRegistrationEnabled ?? boolEnv("OPEN_SCIENCE_SELF_REGISTRATION_ENABLED", true),
    oidcIssuer: overrides.oidcIssuer ?? process.env.OPEN_SCIENCE_OIDC_ISSUER ?? "",
    oidcClientId: overrides.oidcClientId ?? process.env.OPEN_SCIENCE_OIDC_CLIENT_ID ?? "",
    oidcClientAuthMethod:
      overrides.oidcClientAuthMethod ??
      process.env.OPEN_SCIENCE_OIDC_CLIENT_AUTH_METHOD ??
      "client_secret_basic",
    oidcClientSecret: oidcClientSecret.value,
    oidcClientSecretSource: oidcClientSecret.source,
    oidcClientSecretError: oidcClientSecret.error,
    oidcFlowSecret: oidcFlowSecret.value,
    oidcFlowSecretSource: oidcFlowSecret.source,
    oidcFlowSecretError: oidcFlowSecret.error,
    oidcScopes: String(overrides.oidcScopes ?? process.env.OPEN_SCIENCE_OIDC_SCOPES ?? "openid profile email")
      .split(/\s+/)
      .map((scope) => scope.trim())
      .filter(Boolean),
    oidcLabel: overrides.oidcLabel ?? process.env.OPEN_SCIENCE_OIDC_LABEL ?? "Organization SSO",
    oidcAllowedGroups: overrides.oidcAllowedGroups ?? listEnv("OPEN_SCIENCE_OIDC_ALLOWED_GROUPS"),
    oidcGroupClaim: overrides.oidcGroupClaim ?? process.env.OPEN_SCIENCE_OIDC_GROUP_CLAIM ?? "groups",
    oidcAllowedEmailDomains:
      overrides.oidcAllowedEmailDomains ?? listEnv("OPEN_SCIENCE_OIDC_ALLOWED_EMAIL_DOMAINS"),
    oidcTimeoutMs: Number(overrides.oidcTimeoutMs ?? process.env.OPEN_SCIENCE_OIDC_TIMEOUT_MS ?? 10_000),
    oidcFlowTtlMs: Number(overrides.oidcFlowTtlMs ?? process.env.OPEN_SCIENCE_OIDC_FLOW_TTL_MS ?? 10 * 60_000),
    // --- the `evimed` login mode (fusion plan 2026-09-26 §9.2, step one) ---
    // The EviMed shell hands the control plane the credential its own user is
    // signed in with; the control plane introspects it server side and mints a
    // session of its own. Off by default, and `authMode = "evimed"` turns it on
    // by itself: a deployment that selected the mode and left the switch unset
    // meant to have it.
    //
    // It is a switch rather than only a mode because the two have to be able to
    // run together. Under `local` with this on, the operator accounts keep
    // signing in with a password while the shell's researchers arrive through
    // EviMed; flipping the whole mode would have locked the operators out of
    // the deployment they run. The `evimed` mode turns it on whatever the switch
    // says (as host-preflight already reads it): with .env's documented `=0`
    // under that mode nobody could sign in, which is why the evimed overlay
    // used to pin the switch to a literal .env could not move.
    evimedAuthEnabled: overrides.evimedAuthEnabled ?? (authMode === "evimed" || boolEnv("OPEN_SCIENCE_EVIMED_AUTH_ENABLED", false)),
    evimedCredentialCookieName: overrides.evimedCredentialCookieName ?? process.env.OPEN_SCIENCE_EVIMED_CREDENTIAL_COOKIE_NAME,
    // The EviMed endpoint that turns that credential into an identity. Empty
    // means the mode cannot be used, which readiness says by name rather than
    // leaving every sign-in to fail at the first call.
    evimedUserIntrospectUrl: String(
      overrides.evimedUserIntrospectUrl ?? process.env.OPEN_SCIENCE_EVIMED_USER_INTROSPECT_URL ?? "",
    ).trim(),
    // Empty leaves the team's account forms unavailable. The adapter only calls
    // fixed paths under this base, on the same origin as identity introspection.
    evimedAccountApiBaseUrl: String(
      overrides.evimedAccountApiBaseUrl ?? process.env.OPEN_SCIENCE_EVIMED_ACCOUNT_API_BASE_URL ?? "",
    ).trim(),
    // The team's Python regeneration service is distinct from account/search APIs.
    // Only its fixed process-batch path receives the current account credential.
    evimedEvidenceFactoryApiBaseUrl: String(
      overrides.evimedEvidenceFactoryApiBaseUrl ?? process.env.OPEN_SCIENCE_EVIMED_EVIDENCE_FACTORY_API_BASE_URL ?? "",
    ).trim(),
    // Verification codes the team's SMS sends for one phone number in a window (register, reset and login all count), so that the
    // number of someone else's phone cannot be flooded through this adapter: the per-IP auth limit is shared with every other sign-in and
    // does not follow a number. Fixed window, in memory (a restart forgets it); 0 turns it off.
    evimedSmsPerPhoneMax: Number(overrides.evimedSmsPerPhoneMax ?? process.env.OPEN_SCIENCE_EVIMED_SMS_PER_PHONE_MAX ?? 5),
    evimedSmsPerPhoneWindowMs: Number(overrides.evimedSmsPerPhoneWindowMs ?? process.env.OPEN_SCIENCE_EVIMED_SMS_PER_PHONE_WINDOW_MS ?? 3_600_000),
    // One introspection, start to finish. It sits between the shell's page load
    // and the first thing a researcher sees, so it is seconds, not the minute a
    // gateway gets.
    evimedIntrospectTimeoutMs: Number(
      overrides.evimedIntrospectTimeoutMs ?? process.env.OPEN_SCIENCE_EVIMED_INTROSPECT_TIMEOUT_MS ?? 5_000,
    ),
    // How long one introspection result may be reused for the same credential.
    // Short on purpose: it exists so a shell that reloads a few times in a row
    // does not ask EviMed each time, not to keep a revoked credential working.
    // 0 disables the cache.
    evimedIntrospectCacheTtlMs: Number(
      overrides.evimedIntrospectCacheTtlMs ?? process.env.OPEN_SCIENCE_EVIMED_INTROSPECT_CACHE_TTL_MS ?? 60_000,
    ),
    production,
    deploymentProfile: String(
      overrides.deploymentProfile ?? process.env.OPEN_SCIENCE_DEPLOYMENT_PROFILE ?? "controlled-pilot",
    ).trim().toLowerCase(),
    stateStore: String(
      overrides.stateStore ?? process.env.OPEN_SCIENCE_STATE_STORE ?? "file",
    ).trim().toLowerCase(),
    requireSharedStateStore:
      overrides.requireSharedStateStore ?? boolEnv("OPEN_SCIENCE_REQUIRE_SHARED_STATE_STORE", false),
    databaseUrl: databaseSecret.value,
    databaseUrlSource: databaseSecret.source,
    databaseUrlError: databaseSecret.error,
    databasePoolMax: Number(
      overrides.databasePoolMax ?? process.env.OPEN_SCIENCE_DATABASE_POOL_MAX ?? 10,
    ),
    databaseConnectionTimeoutMs: Number(
      overrides.databaseConnectionTimeoutMs ?? process.env.OPEN_SCIENCE_DATABASE_CONNECTION_TIMEOUT_MS ?? 10_000,
    ),
    // How long a control-plane session may sit idle inside an open transaction before PostgreSQL ends it (0 = unbounded).
    // A transaction that waits on something outside the database holds its row and advisory locks and a pool connection for
    // the whole wait (2026-11-05: two such waits on the engine froze ingestion and drained the pool for 8 and 17 minutes).
    databaseIdleInTransactionMs: Number(
      overrides.databaseIdleInTransactionMs ?? process.env.OPEN_SCIENCE_DATABASE_IDLE_IN_TRANSACTION_MS ?? 120_000,
    ),
    // Startup parameters of every control-plane connection (2026-12-11, E2 no-deadlock 1): how long one statement may wait for a
    // row, table or advisory lock (55P03 past it) and how long one statement may run (57014 past it). 0 = unbounded. Work that
    // legitimately needs longer — migrations, retirements, rebuilds — raises them for its own transaction
    // (`raiseMaintenanceBounds`, the two maintenance keys below), never the other way round.
    databaseLockTimeoutMs: ((value) => Number.isFinite(value) ? Math.max(0, Math.min(3_600_000, Math.trunc(value))) : 60_000)(Number(overrides.databaseLockTimeoutMs ?? process.env.OPEN_SCIENCE_DATABASE_LOCK_TIMEOUT_MS ?? 60_000)),
    databaseStatementTimeoutMs: ((value) => Number.isFinite(value) ? Math.max(0, Math.min(86_400_000, Math.trunc(value))) : 900_000)(Number(overrides.databaseStatementTimeoutMs ?? process.env.OPEN_SCIENCE_DATABASE_STATEMENT_TIMEOUT_MS ?? 900_000)),
    databaseMaintenanceLockTimeoutMs: ((value) => Number.isFinite(value) ? Math.max(0, Math.min(86_400_000, Math.trunc(value))) : 600_000)(Number(overrides.databaseMaintenanceLockTimeoutMs ?? process.env.OPEN_SCIENCE_DATABASE_MAINTENANCE_LOCK_TIMEOUT_MS ?? 600_000)),
    databaseMaintenanceStatementTimeoutMs: ((value) => Number.isFinite(value) ? Math.max(0, Math.min(86_400_000, Math.trunc(value))) : 3_600_000)(Number(overrides.databaseMaintenanceStatementTimeoutMs ?? process.env.OPEN_SCIENCE_DATABASE_MAINTENANCE_STATEMENT_TIMEOUT_MS ?? 3_600_000)),
    securityHeaders: overrides.securityHeaders ?? boolEnv("OPEN_SCIENCE_SECURITY_HEADERS", true),
    corsOrigins: overrides.corsOrigins ?? listEnv("OPEN_SCIENCE_CORS_ORIGINS"),
    maxJsonBytes: Number(overrides.maxJsonBytes ?? process.env.OPEN_SCIENCE_MAX_JSON_BYTES ?? 12 * 1024 * 1024),
    maxFileBytes: Number(overrides.maxFileBytes ?? process.env.OPEN_SCIENCE_MAX_FILE_BYTES ?? 50 * 1024 * 1024),
    maxProjectBytes: Number(overrides.maxProjectBytes ?? process.env.OPEN_SCIENCE_MAX_PROJECT_BYTES ?? 1024 * 1024 * 1024),
    // How many projects one account may hold. Each carries its own storage
    // quota and its own runtime, so without a count the per-project limits
    // bound nothing: an account can have as much disk and as many containers
    // as it cares to create projects.
    maxProjectsPerUser: Number(
      overrides.maxProjectsPerUser ?? process.env.OPEN_SCIENCE_MAX_PROJECTS_PER_USER ?? 20,
    ) || 20,
    // How many entries a scan of one project may visit. 10,000 was below a real research project: on 2026-10-12 the
    // owner's default project held 10,874 (6,628 of them preserved sources), and every capacity check in it — an upload,
    // a result version — failed `project_scan_too_large`. The bound protects the server from a pathological tree, not a
    // project from its own sources; a 100,000-entry walk is about two seconds.
    maxWorkspaceScanEntries: Number(
      overrides.maxWorkspaceScanEntries ?? process.env.OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES ?? 100_000,
    ),
    maxArchiveEntries: Number(overrides.maxArchiveEntries ?? process.env.OPEN_SCIENCE_MAX_ARCHIVE_ENTRIES ?? 100_000),
    maxArchiveBytes: Number(overrides.maxArchiveBytes ?? process.env.OPEN_SCIENCE_MAX_ARCHIVE_BYTES ?? 1024 * 1024 * 1024),
    maxProjectUsageScanEntries: Number(
      overrides.maxProjectUsageScanEntries ?? process.env.OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES ?? 100_000,
    ),
    maxLogReadBytes: Number(overrides.maxLogReadBytes ?? process.env.OPEN_SCIENCE_MAX_LOG_READ_BYTES ?? 1024 * 1024),
    maxLogFileBytes: Number(overrides.maxLogFileBytes ?? process.env.OPEN_SCIENCE_MAX_LOG_FILE_BYTES ?? 10 * 1024 * 1024),
    // An operator may relax authenticated business request frequencies without changing auth, upstream, budget or capacity guards.
    businessRateLimitsEnabled: overrides.businessRateLimitsEnabled ?? boolEnv("OPEN_SCIENCE_BUSINESS_RATE_LIMITS_ENABLED", true),
    rateLimitWindowMs: Number(overrides.rateLimitWindowMs ?? process.env.OPEN_SCIENCE_RATE_LIMIT_WINDOW_MS ?? 60_000),
    rateLimitMaxRequests: Number(overrides.rateLimitMaxRequests ?? process.env.OPEN_SCIENCE_RATE_LIMIT_MAX_REQUESTS ?? 600),
    authRateLimitWindowMs: Number(
      overrides.authRateLimitWindowMs ?? process.env.OPEN_SCIENCE_AUTH_RATE_LIMIT_WINDOW_MS ?? 5 * 60_000,
    ),
    authRateLimitMaxRequests: Number(
      overrides.authRateLimitMaxRequests ?? process.env.OPEN_SCIENCE_AUTH_RATE_LIMIT_MAX_REQUESTS ?? 20,
    ),
    commandRateLimitWindowMs: Number(
      overrides.commandRateLimitWindowMs ?? process.env.OPEN_SCIENCE_COMMAND_RATE_LIMIT_WINDOW_MS ?? 60_000,
    ),
    commandRateLimitMaxRequests: Number(
      overrides.commandRateLimitMaxRequests ?? process.env.OPEN_SCIENCE_COMMAND_RATE_LIMIT_MAX_REQUESTS ?? 120,
    ),
    trustProxy: overrides.trustProxy ?? boolEnv("OPEN_SCIENCE_TRUST_PROXY", false),
    // How many proxies of ours stand in front of this server, counted from it
    // outward: the client address is the X-Forwarded-For entry that many places
    // from the right (server.mjs `clientAddress`). 1 is the bundled Caddy or the
    // host nginx alone.
    trustedProxyHops: positiveIntegerSetting(overrides.trustedProxyHops ?? process.env.OPEN_SCIENCE_TRUSTED_PROXY_HOPS, 1, 8),
    serviceAuth: serviceAuthConfig(overrides),
    maxConcurrentCommands: Number(overrides.maxConcurrentCommands ?? process.env.OPEN_SCIENCE_MAX_CONCURRENT_COMMANDS ?? 8),
    maxConcurrentTasks: Number(overrides.maxConcurrentTasks ?? process.env.OPEN_SCIENCE_MAX_CONCURRENT_TASKS ?? 2),
    maxConcurrentTasksPerProject: Number(
      overrides.maxConcurrentTasksPerProject ?? process.env.OPEN_SCIENCE_MAX_CONCURRENT_TASKS_PER_PROJECT ?? 1,
    ),
    maxQueuedTasks: Number(overrides.maxQueuedTasks ?? process.env.OPEN_SCIENCE_MAX_QUEUED_TASKS ?? 100),
    maxQueuedTasksPerProject: Number(
      overrides.maxQueuedTasksPerProject ?? process.env.OPEN_SCIENCE_MAX_QUEUED_TASKS_PER_PROJECT ?? 25,
    ),
    commandTimeoutMs: Number(overrides.commandTimeoutMs ?? process.env.OPEN_SCIENCE_COMMAND_TIMEOUT_MS ?? 120_000),
    // How long a fresh runtime may take to answer its first request. Separate
    // from the per-call connect timeout below because they answer different
    // questions: that one asks "is this call hung", this one asks "has the
    // kernel finished starting". Under DSH those differ by an order of
    // magnitude — composing the profile's plugin tree takes about a minute on
    // this hardware, and the 30s deadline this used to carry killed runtimes
    // that were merely still composing and reported them as failures.
    runtimeReadyTimeoutMs: Number(
      overrides.runtimeReadyTimeoutMs
        ?? process.env.OPEN_SCIENCE_RUNTIME_READY_TIMEOUT_MS
        ?? 180_000,
    ),
    // How long the controller looks for a just-started container to prove its mounts (B3, 2026-12-11): `docker run` returns before the
    // container is visible and under load that takes longer than the five seconds the old fifty looks gave (a new account's start failed
    // with "mount could not be inspected"). A deadline, not a count; the looks back off inside it.
    runtimeMountInspectTimeoutMs: (() => {
      const value = Number(overrides.runtimeMountInspectTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_MOUNT_INSPECT_TIMEOUT_MS ?? 30_000);
      if (!Number.isSafeInteger(value) || value < 1_000 || value > 300_000) throw new Error("OPEN_SCIENCE_RUNTIME_MOUNT_INSPECT_TIMEOUT_MS must be a whole number from 1000 to 300000.");
      return value;
    })(),
    // One `docker inspect` of that proof; the call blocks the controller, so it stays short.
    runtimeInspectCallTimeoutMs: (() => {
      const value = Number(overrides.runtimeInspectCallTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_INSPECT_CALL_TIMEOUT_MS ?? 5_000);
      if (!Number.isSafeInteger(value) || value < 1_000 || value > 60_000) throw new Error("OPEN_SCIENCE_RUNTIME_INSPECT_CALL_TIMEOUT_MS must be a whole number from 1000 to 60000.");
      return value;
    })(),
    // Each call of the control plane to the runtime controller has its own time-out and reason (runtimeControllerTimeouts.mjs).
    runtimeControllerCallTimeoutsMs: resolveRuntimeControllerCallTimeouts(overrides.runtimeControllerCallTimeoutsMs ?? {}),
    runtimeProxyConnectTimeoutMs: Number(
      overrides.runtimeProxyConnectTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_PROXY_CONNECT_TIMEOUT_MS ?? 30_000,
    ),
    // Only source/actor checks and the bounded prompt acceptance RPC hold this same-session fence.
    runtimePromptAdmissionTimeoutMs: (()=>{
      const value=Number(overrides.runtimePromptAdmissionTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_PROMPT_ADMISSION_TIMEOUT_MS ?? 30000);
      if(!Number.isSafeInteger(value) || value<500 || value>60000) throw new Error("OPEN_SCIENCE_RUNTIME_PROMPT_ADMISSION_TIMEOUT_MS must be a whole number from 500 to 60000.");
      return value;
    })(),
    // LoopX's bar acknowledges a pause or a start only after up to four CLI calls of its own (its mutation alone may take 20 s), and the
    // action takes effect whether or not anyone is still waiting: cut at a prompt's deadline, the bar read "unreachable" over a goal that had
    // paused (2026-11-03). The admission's `timedOut` counter counts one that still runs out. Same ceiling as a prompt's, since it holds the same fence.
    runtimeGoalBarActionTimeoutMs: (()=>{
      const value=Number(overrides.runtimeGoalBarActionTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_GOALBAR_ACTION_TIMEOUT_MS ?? 60000);
      if(!Number.isSafeInteger(value) || value<500 || value>60000) throw new Error("OPEN_SCIENCE_RUNTIME_GOALBAR_ACTION_TIMEOUT_MS must be a whole number from 500 to 60000.");
      return value;
    })(),
    // How long the first read of a bar on a cold kernel is asked again while the kernel takes the session up. 0: not asked again.
    runtimeGoalBarReadWaitMs: Math.max(0, Number(overrides.runtimeGoalBarReadWaitMs ?? process.env.OPEN_SCIENCE_RUNTIME_GOALBAR_READ_WAIT_MS ?? 8000) || 0),
    runtimeProxyRequestTimeoutMs: Number(
      overrides.runtimeProxyRequestTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_PROXY_REQUEST_TIMEOUT_MS ?? 120_000,
    ),
    // The deadline of a kernel call that brings none of its own: the event pump's unary calls and replies to kernel questions, and
    // any `requestRuntime` with no signal (2026-12-11, E2 liveness 5). A call with its own signal keeps its own bound.
    runtimeCallTimeoutMs: Math.max(1_000, Math.min(3_600_000, Math.trunc(Number(overrides.runtimeCallTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_CALL_TIMEOUT_MS ?? 120_000)) || 120_000)),
    // The event pump's reconnect wait grows from two seconds to this while a runtime keeps refusing its downlink, and the
    // supervisor that restarts an exited pump loop waits from the first to the second bound (doubling between them).
    runtimeDownlinkReconnectMaxMs: Math.max(2_000, Math.min(600_000, Math.trunc(Number(overrides.runtimeDownlinkReconnectMaxMs ?? process.env.OPEN_SCIENCE_RUNTIME_DOWNLINK_RECONNECT_MAX_MS ?? 30_000)) || 30_000)),
    runtimeEventPumpRestartBaseMs: Math.max(100, Math.min(60_000, Math.trunc(Number(overrides.runtimeEventPumpRestartBaseMs ?? process.env.OPEN_SCIENCE_RUNTIME_EVENT_PUMP_RESTART_BASE_MS ?? 1_000)) || 1_000)),
    runtimeEventPumpRestartMaxMs: Math.max(1_000, Math.min(3_600_000, Math.trunc(Number(overrides.runtimeEventPumpRestartMaxMs ?? process.env.OPEN_SCIENCE_RUNTIME_EVENT_PUMP_RESTART_MAX_MS ?? 60_000)) || 60_000)),
    // How long an idle runtime is kept warm: two hours (owner ruling 2026-12-10, B1-8: the 4 vCPU / 14 GiB host holds four
    // 3 GiB runtimes, and twelve hours kept them resident for half a day). It was twelve hours from 2026-09-22 and thirty
    // minutes before that. The compose default is the same number, so the two cannot disagree. An idle runtime holds no slot
    // anyone needs: past `runtimeIdleYieldAfterMs` it gives way to any start that finds the deployment full (`makeRoomFor`).
    runtimeIdleTimeoutMs: Number(
      overrides.runtimeIdleTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS ?? 2 * 60 * 60_000,
    ),
    // Idle this long, a runtime yields its slot to another researcher's start
    // when the deployment is at its ceiling; the same researcher's other
    // projects may take an idle one of theirs at any age, as before.
    runtimeIdleYieldAfterMs: Number(
      overrides.runtimeIdleYieldAfterMs ?? process.env.OPEN_SCIENCE_RUNTIME_IDLE_YIELD_AFTER_MS ?? 30 * 60_000,
    ),
    // How long a run's dispatch waits for a runtime slot when every one of the
    // deployment's is taken (`RuntimeManager.startWhenRoom`), before it is
    // refused as `runtime_capacity_full`. The slots are the host's limit and
    // are not raised for this: a start is a place in line. Three minutes is
    // past the idle yield a quiet runtime gives way after and inside the five
    // minutes a browser keeps an unanswered request; zero is no wait.
    runtimeStartWaitMs: Number(
      overrides.runtimeStartWaitMs ?? process.env.OPEN_SCIENCE_RUNTIME_START_WAIT_MS ?? 180_000,
    ),
    // A runtime whose container removal was not confirmed holds its project
    // (`runtime_cleanup_required`) until it is, and is retried with a growing
    // pause (`RuntimeManager.reconcileFailedStops`): the first step, doubling up
    // to the ceiling. A start also retries it when asked, at most every five
    // seconds. Without a retry the hold lasted until the process restarted (six
    // hours, 2026-10-07); with an unbounded fast one a wedged container would be
    // hammered, so the ceiling is five minutes.
    runtimeCleanupRetryMs: Number(
      overrides.runtimeCleanupRetryMs ?? process.env.OPEN_SCIENCE_RUNTIME_CLEANUP_RETRY_MS ?? 15_000,
    ),
    runtimeCleanupRetryMaxMs: Number(
      overrides.runtimeCleanupRetryMaxMs ?? process.env.OPEN_SCIENCE_RUNTIME_CLEANUP_RETRY_MAX_MS ?? 300_000,
    ),
    // How long a researcher's start waits for a background runtime that is
    // still coming up or going down before it retires the ones that are up
    // (`RuntimeManager.yieldBackgroundRuntimes`): a runtime start is seconds.
    // No environment lever until a deployment needs one.
    runtimeBackgroundYieldWaitMs: Number(overrides.runtimeBackgroundYieldWaitMs ?? 30_000),
    // How long a deliberate stop may spend reading the transcripts of the runs
    // it is about to finish, before it gives up and closes the container
    // anyway. A bound rather than a budget: the capture is best effort, and a
    // container held open waiting for a pathological run's history is worse
    // than the `history_unavailable` this replaces. Timeouts are audited
    // (`run.transcript.prestop`), never silent.
    runtimePreStopTranscriptTimeoutMs: Number(
      overrides.runtimePreStopTranscriptTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_PRE_STOP_TRANSCRIPT_TIMEOUT_MS ?? 15_000,
    ),
    runtimeQuotaCheckIntervalMs: Number(
      overrides.runtimeQuotaCheckIntervalMs ?? process.env.OPEN_SCIENCE_RUNTIME_QUOTA_CHECK_INTERVAL_MS ?? 30_000,
    ),
    // Readers always accept segments; publish them only after every web instance can read them.
    agentRunLedgerRotationEnabled: overrides.agentRunLedgerRotationEnabled ?? boolEnv("OPEN_SCIENCE_AGENT_RUN_LEDGER_ROTATION_ENABLED", false),
    // A systematic review screens and extracts hundreds of records, so the run
    // monitor has to outlast the specialist rather than the other way round.
    // Twenty-four hours since 2026-09-21 (was four): the owner ruled that no
    // time or money ceiling may stop the product from being exercised while
    // it is being tested; this one only ever ended runs that were working.
    agentRunMonitorTimeoutMs: Number(
      overrides.agentRunMonitorTimeoutMs ?? process.env.OPEN_SCIENCE_AGENT_RUN_MONITOR_TIMEOUT_MS ?? 24 * 60 * 60_000,
    ),
    // The deadline of each step of a dispatch that has already been answered (R-PERF A1): the baseline read that wakes the runtime
    // (and may stand in line for a slot, `runtimeStartWaitMs`) and the prompt's preparation and send. A cold start measured 48-132 s
    // and a room wait is three minutes, so ten minutes only ever catches a hang - which then settles the run `failed` with
    // `dispatch_timeout` instead of leaving it starting. Not an environment variable: nothing about it is a deployment's choice.
    agentRunDispatchStepTimeoutMs: Number(overrides.agentRunDispatchStepTimeoutMs ?? 10 * 60_000),
    // How long a dispatch whose prompt may or may not have reached the kernel (`unknown`) waits to see it in the kernel's log before the
    // run is settled `failed` (`runtime_prompt_not_seen`). Fifteen minutes is past any start; it is what ends a run the monitor would
    // otherwise watch for its 24-hour ceiling.
    agentRunUnseenDispatchGraceMs: Number(overrides.agentRunUnseenDispatchGraceMs ?? 15 * 60_000),
    // The run lifecycle sweep (E2-liveness-1, C-05, C-24): how often every project's running runs are compared with their stored
    // deadline (`agentRunMonitorTimeoutMs` from their start), given a monitor if they have none, and a ledger that could not be read
    // is read again. It also runs once at start. A minute: the bound it enforces is a day.
    agentRunLifecycleSweepMs: boundedInteger(overrides.agentRunLifecycleSweepMs ?? process.env.OPEN_SCIENCE_AGENT_RUN_LIFECYCLE_SWEEP_MS,
      60_000, 5_000, 3_600_000, "OPEN_SCIENCE_AGENT_RUN_LIFECYCLE_SWEEP_MS"),
    // The durable run-finished job (C-02): how often terminal chargeable runs with no settlement row are looked for, and how far
    // back. The window protects the platform from re-running the finish of old runs it never owed; older than it, a run is left as it is.
    runFinishedSweepMs: boundedInteger(overrides.runFinishedSweepMs ?? process.env.OPEN_SCIENCE_RUN_FINISHED_SWEEP_MS,
      15 * 60_000, 60_000, 86_400_000, "OPEN_SCIENCE_RUN_FINISHED_SWEEP_MS"),
    runFinishedSweepWindowMs: boundedInteger(overrides.runFinishedSweepWindowMs ?? process.env.OPEN_SCIENCE_RUN_FINISHED_SWEEP_WINDOW_MS,
      2 * 86_400_000, 3_600_000, 30 * 86_400_000, "OPEN_SCIENCE_RUN_FINISHED_SWEEP_WINDOW_MS"),
    // How long one in-process exclusive section (a GEO project's or a study's pass, a state write) may be waited for before the
    // waiter is refused (`keyedMutex.mjs`): the work holding it awaits engines and the database, and a hung holder must not
    // queue every later operation on that key for the life of the process. Ten minutes is far above any measured pass.
    keyedMutexWaitMs: boundedInteger(overrides.keyedMutexWaitMs ?? process.env.OPEN_SCIENCE_KEYED_MUTEX_WAIT_MS,
      10 * 60_000, 1_000, 3_600_000, "OPEN_SCIENCE_KEYED_MUTEX_WAIT_MS"),
    maxRuntimeProxyConnections: Number(
      overrides.maxRuntimeProxyConnections ?? process.env.OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS ?? 64,
    ),
    maxRuntimeProxyConnectionsPerProject: Number(
      overrides.maxRuntimeProxyConnectionsPerProject ??
        process.env.OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS_PER_PROJECT ??
        8,
    ),
    // rt: an AgentBay session costs this host nothing, so its provider's
    // default is the plan's 100 (Pro allows 200 sessions); Docker keeps 8.
    runtimeCapacityMode,
    ...(runtimeCapacityMode === "adaptive" ? adaptiveCapacitySettings(overrides) : {}),
    maxRunningRuntimes: runtimeCapacityMode === "adaptive" ? null : Number(overrides.maxRunningRuntimes ?? process.env.OPEN_SCIENCE_MAX_RUNNING_RUNTIMES ?? (runtimeProvider === "agentbay" ? 100 : 8)),
    // Spend caps, in the price list's currency, per account. Zero means no
    // cap, which is the default: a limit nobody chose is a limit that fires at
    // the worst moment, and until the deployment has seen a month of real
    // usage there is no number to choose. Both are checked at dispatch, not
    // mid-run — stopping a run halfway spends everything it cost and delivers
    // nothing.
    userDailySpendLimit: Number(
      overrides.userDailySpendLimit ?? process.env.OPEN_SCIENCE_USER_DAILY_SPEND_LIMIT ?? 0,
    ) || 0,
    userWeeklySpendLimit: Number(
      overrides.userWeeklySpendLimit ?? process.env.OPEN_SCIENCE_USER_WEEKLY_SPEND_LIMIT ?? 0,
    ) || 0,
    requireDurableUsageLedger:
      overrides.requireDurableUsageLedger ?? boolEnv("OPEN_SCIENCE_REQUIRE_DURABLE_USAGE_LEDGER", production),
    modelGatewayReservationMaxOutputTokens: Number(
      overrides.modelGatewayReservationMaxOutputTokens
      ?? process.env.OPEN_SCIENCE_MODEL_GATEWAY_RESERVATION_MAX_OUTPUT_TOKENS
      ?? 65_536,
    ),
    // Held in both capacity modes (B2-4): adaptive mode replaces only the global count by the host's headroom.
    maxRunningRuntimesPerUser: Number(
      overrides.maxRunningRuntimesPerUser ?? process.env.OPEN_SCIENCE_MAX_RUNNING_RUNTIMES_PER_USER ?? (runtimeProvider === "agentbay" ? 2 : 4),
    ),
    runtimeMode,
    dshBin,
    allowMockRuntime: overrides.allowMockRuntime ?? boolEnv("OPEN_SCIENCE_ALLOW_MOCK_RUNTIME", !production),
    runtimeSandboxMode: overrides.runtimeSandboxMode ?? process.env.OPEN_SCIENCE_RUNTIME_SANDBOX_MODE ?? "host",
    runtimeContainerBin: overrides.runtimeContainerBin ?? process.env.OPEN_SCIENCE_RUNTIME_CONTAINER_BIN ?? "docker",
    runtimeControllerMode: String(
      overrides.runtimeControllerMode ?? process.env.OPEN_SCIENCE_RUNTIME_CONTROLLER_MODE ?? "direct",
    ).trim().toLowerCase(),
    runtimeControllerSocket:
      overrides.runtimeControllerSocket ??
      process.env.OPEN_SCIENCE_RUNTIME_CONTROLLER_SOCKET ??
      (production
        ? "/run/open-science-controller/controller.sock"
        : path.join(dataDir, ".openscience", "runtime-controller.sock")),
    runtimeControllerTimeoutMs: Number(
      overrides.runtimeControllerTimeoutMs ?? process.env.OPEN_SCIENCE_RUNTIME_CONTROLLER_TIMEOUT_MS ?? 10_000,
    ),
    runtimeControllerPollMs: Number(
      overrides.runtimeControllerPollMs ?? process.env.OPEN_SCIENCE_RUNTIME_CONTROLLER_POLL_MS ?? 500,
    ),
    allowDirectDockerControl:
      overrides.allowDirectDockerControl ?? boolEnv("OPEN_SCIENCE_ALLOW_DIRECT_DOCKER_CONTROL", !production),
    runtimeContainerImage:
      overrides.runtimeContainerImage ??
      process.env.OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE ??
      release.manifest?.runtime.image ??
      `open-science-runtime:dsh-${depsVersions.dsh?.version ?? ""}-uv-0.11.26`,
    uvVersion:
      overrides.uvVersion ?? process.env.OPEN_SCIENCE_UV_VERSION ?? release.manifest?.runtime.uvVersion ?? "0.11.26",
    // Every version below is derived from deps-version.json, which is the one
    // place a tracked upstream pin is written. A test asserts they are equal.
    dshVersion:
      overrides.dshVersion ??
      process.env.OPEN_SCIENCE_DSH_VERSION ??
      release.manifest?.runtime?.dshVersion ??
      depsVersions.dsh?.version ??
      "0.2.2-rc.1",
    socketBundleVersion:
      overrides.socketBundleVersion ??
      process.env.OPEN_SCIENCE_SOCKET_BUNDLE_VERSION ??
      release.manifest?.runtime?.socketVersion ??
      "0.1.0",
    // The one knob for the whole retry story: the run-side submit ceiling and
    // the control plane's repair loop are the same number (§10.4).
    deliveryAttemptLimit: Number(
      overrides.deliveryAttemptLimit ?? process.env.OPEN_SCIENCE_DELIVERY_ATTEMPT_LIMIT ?? 3,
    ),
    // How many times the control plane sends a finished package back to the
    // run after its own gate has looked at it. 0 since 2026-09-17: measured on
    // twelve live runs, 24 such rounds cost 10 to 35 minutes each and produced
    // no package that passed clean; what the gate finds is attached to the
    // delivery instead. The run still repairs inside its own turn (the ceiling
    // above). An empty value reads as 0, which is the default, not a surprise.
    gateRepairRounds: Math.max(0, Math.trunc(Number(
      overrides.gateRepairRounds ?? process.env.OPEN_SCIENCE_GATE_REPAIR_ROUNDS ?? 0,
    )) || 0),
    maxParallelChildren: Number(
      overrides.maxParallelChildren ?? process.env.OPEN_SCIENCE_MAX_PARALLEL_CHILDREN ?? 30,
    ),
    // S2 delegation limits (2026-09-18). `maxParallelChildren` above was one
    // name with two meanings — a lifetime total in delegation, a wave size in
    // screening — and non-blocking delegation needs both, separately. Each
    // falls back to the old variable, so a deployment that set it keeps what
    // it had; unset, both are the old default.
    // The wall-clock limit of one native sub-agent child (`subagent`), enforced by the run policy in the runtime: past it the child is
    // interrupted and recorded. The kernel bounds a child by nothing else; 45 minutes is far above a child's measured work.
    runtimeChildMaxMs: boundedInteger(overrides.runtimeChildMaxMs ?? process.env.OPEN_SCIENCE_RUNTIME_CHILD_MAX_MS,
      45 * 60_000, 60_000, 24 * 3_600_000, "OPEN_SCIENCE_RUNTIME_CHILD_MAX_MS"),
    maxChildrenTotal: Number(
      overrides.maxChildrenTotal ?? overrides.maxParallelChildren
        ?? process.env.OPEN_SCIENCE_MAX_CHILDREN_TOTAL ?? process.env.OPEN_SCIENCE_MAX_PARALLEL_CHILDREN ?? 30,
    ),
    maxConcurrentChildren: Number(
      overrides.maxConcurrentChildren ?? overrides.maxParallelChildren
        ?? process.env.OPEN_SCIENCE_MAX_CONCURRENT_CHILDREN ?? process.env.OPEN_SCIENCE_MAX_PARALLEL_CHILDREN ?? 30,
    ),
    runMaxSteps: Number(overrides.runMaxSteps ?? process.env.OPEN_SCIENCE_RUN_MAX_STEPS ?? 0),
    runMaxTokens: Number(overrides.runMaxTokens ?? process.env.OPEN_SCIENCE_RUN_MAX_TOKENS ?? 0),
    // The wall-clock budget a turn nobody attends is told it has (minutes, 0 = none). Context only: the run policy says the
    // clock to the model at the first step and at 50%, 75% and 90%, and nothing stops at it. A dispatch states its own
    // (`timeBudgetMinutes`) and a person's ordinary turn gets none from here.
    runTimeBudgetMinutes: boundedInteger(overrides.runTimeBudgetMinutes ?? process.env.OPEN_SCIENCE_RUN_TIME_BUDGET_MINUTES, 0, 0, RUN_TIME_BUDGET_MINUTES.max, "OPEN_SCIENCE_RUN_TIME_BUDGET_MINUTES"),
    evidenceStaleMinutes: Number(
      overrides.evidenceStaleMinutes ?? process.env.OPEN_SCIENCE_EVIDENCE_STALE_MINUTES ?? 10,
    ),
    // Records per screening child. The plugin hard-coded 50 and the control
    // plane had no way to say otherwise, so a deployment whose records are
    // long had to edit the bundle. Concurrency is deliberately absent here:
    // screening children are delegation children, and giving them a second
    // ceiling would mean two numbers that must agree and one place to forget
    // (§10.4) — `maxParallelChildren` above governs both.
    screeningBatchSize: Number(
      overrides.screeningBatchSize ?? process.env.OPEN_SCIENCE_SCREENING_BATCH_SIZE ?? 50,
    ),
    // A hosted container must have a working Landlock backend or the shell tool
    // fails closed while the runtime still looks healthy; a laptop gets
    // Seatbelt, which reports partial.
    runtimeSandboxEnforcement: String(
      overrides.runtimeSandboxEnforcement ?? process.env.OPEN_SCIENCE_RUNTIME_SANDBOX_ENFORCEMENT ?? (production ? "full" : "partial"),
    ).trim().toLowerCase(),
    loopxEnabled: overrides.loopxEnabled ?? boolEnv("OPEN_SCIENCE_LOOPX_ENABLED", true),
    // What the control plane does about a long research goal (researchGoalService.mjs). Off, a goal is LoopX's alone: it stops when its
    // kernel stops, and nothing limits its rounds. On by default with LoopX (owner, 2026-11-03).
    researchGoalWatchEnabled: overrides.researchGoalWatchEnabled ?? boolEnv("OPEN_SCIENCE_RESEARCH_GOAL_WATCH_ENABLED", true),
    researchGoalLimits: overrides.researchGoalLimits ?? {
      // How long a goal with no round running is left before LoopX is asked what became of it. LoopX starts its next round within a minute
      // when it means to (20 to 40 s measured on 2026-11-03), so this cannot mistake the gap between two rounds for the end.
      quietMs: Number(process.env.OPEN_SCIENCE_RESEARCH_GOAL_QUIET_MS ?? 180_000),
      // Rounds in a row with no new file before a goal is paused. A real topic alternated file / none / file; a finished goal that kept going
      // showed none, every 21 seconds, about CNY 2 an hour (drills D02, D22). 0 is off.
      maxRoundsWithoutProgress: Number(process.env.OPEN_SCIENCE_RESEARCH_GOAL_MAX_ROUNDS_WITHOUT_PROGRESS ?? 3),
      // What one goal may spend before it is paused and the person is told; 继续 counts from there. A real topic cost about CNY 3.5 in
      // ten rounds, so this is a bound on a goal gone wrong, not on work. 0 is off.
      maxCny: Number(process.env.OPEN_SCIENCE_RESEARCH_GOAL_MAX_CNY ?? 50),
      // How many times a goal the platform interrupted is taken up again before a person is asked, and how long each waits. The first waits
      // out a restart; the later ones wait out a provider that answers "too busy", which lasted about 15 minutes on 2026-11-03.
      reviveAttempts: Number(process.env.OPEN_SCIENCE_RESEARCH_GOAL_REVIVE_ATTEMPTS ?? 3),
      reviveBackoffMs: [30_000, 300_000, 900_000],
      // A goal silent for longer than this is not started again on its own: nobody is expecting it, and it still costs money.
      staleMs: Number(process.env.OPEN_SCIENCE_RESEARCH_GOAL_STALE_MS ?? 48 * 60 * 60_000),
      tickMs: Number(process.env.OPEN_SCIENCE_RESEARCH_GOAL_TICK_MS ?? 30_000),
    },
    // 「虚拟课题组」 on 主动科研 (researchTeamService.mjs): a 课题's rounds, driven by its notebook. On with PostgreSQL.
    researchTeamEnabled: overrides.researchTeamEnabled ?? boolEnv("OPEN_SCIENCE_RESEARCH_TEAM_ENABLED", true),
    researchTeamLimits: overrides.researchTeamLimits ?? {
      // How long after a round ends the next goes out: long enough for the run's own completion (files, usage) to land first.
      roundGapMs: Number(process.env.OPEN_SCIENCE_RESEARCH_TEAM_ROUND_GAP_MS ?? 10_000),
      // Rounds in a row that added nothing to the notebook before a 课题 is paused and the person told. 0 is off.
      maxQuietRounds: Number(process.env.OPEN_SCIENCE_RESEARCH_TEAM_MAX_QUIET_ROUNDS ?? 3),
      // What one 课题 may spend since a person last took it up before it is paused. A bound on work gone wrong, not on work. 0 is off.
      maxCny: Number(process.env.OPEN_SCIENCE_RESEARCH_TEAM_MAX_CNY ?? 50),
      // Rounds since a person last took it up before it stops to be looked at, whatever they added. 0 is off.
      maxRounds: Number(process.env.OPEN_SCIENCE_RESEARCH_TEAM_MAX_ROUNDS ?? 40),
      // A round the platform or the provider ended is taken up again this many times, each after the wait at its place.
      reviveAttempts: Number(process.env.OPEN_SCIENCE_RESEARCH_TEAM_REVIVE_ATTEMPTS ?? 3),
      reviveBackoffMs: [30_000, 300_000, 900_000],
      // 持续跟踪: how often a closed 课题 with tracking on is opened again to look for new evidence. 0 is off; a recorded
      // retraction or correction of a cited source opens it at once either way.
      watchIntervalMs: Number(process.env.OPEN_SCIENCE_RESEARCH_TEAM_WATCH_INTERVAL_MS ?? 30 * 24 * 60 * 60_000),
      tickMs: Number(process.env.OPEN_SCIENCE_RESEARCH_TEAM_TICK_MS ?? 15_000),
    },
    searchTopicsEnabled: overrides.searchTopicsEnabled ?? boolEnv("OPEN_SCIENCE_SEARCH_TOPICS_ENABLED", false),
    // The kernel's ask-user tool, for every runtime of the deployment. On unless the deployment says otherwise
    // (2026-10-12): a person is in the conversation, and 「分析一下我的数据」 with nothing uploaded should be asked about,
    // not assumed about. It was off on the premise that a hosted run is unattended. Which turns are — a scheduled task,
    // a proactive episode, a platform job — is said per dispatch (`researchContext.mjs`, `attended`), because one
    // runtime serves both kinds; a question asked with no page attached is answered by the kernel with an error.
    runtimeAskUserEnabled: overrides.runtimeAskUserEnabled ?? boolEnv("OPEN_SCIENCE_RUNTIME_ASK_USER", true),
    // How that tool waits (2026-10-17, `r19-upstream2a`): `attended` holds the turn until the person answers, `timed`
    // releases the model after the wait it chose (two minutes unless it passes its own number; 5 of 12 measured asks
    // chose longer, one unbounded) to carry on with the work that does not depend on the answer, and the answer reaches
    // it later as a message. Measured on a real kernel before it was offered; `attended` stays the default.
    // A session that has taken a timed answer holds a message kind 0.1.7-rc.2 cannot read, so going back below the
    // 0.2.0-rc.2 pin after this has been on loses those sessions (docs/WEB_DEPLOYMENT.md).
    runtimeAskUserMode: parseAskUserMode(overrides.runtimeAskUserMode ?? process.env.OPEN_SCIENCE_RUNTIME_ASK_USER_MODE),
    // The floor between two fresh conversations of one scheduled task (the kernel's `newSessionIntervalSeconds`, 60 to 604,800).
    // A `new` task has no concurrency cap of its own and each delivery is a whole conversation the person pays for.
    // Starting a stopped runtime when one of its scheduled tasks falls due (`scheduleWake.mjs`). Off, a task is delivered at the runtime's next start.
    scheduleWakeEnabled: overrides.scheduleWakeEnabled ?? boolEnv("OPEN_SCIENCE_SCHEDULE_WAKE_ENABLED", true),
    // How long a runtime started for a task stays up with nothing to do. It stops at the usual idle timeout otherwise, and nobody is coming back to it.
    scheduleWakeRestAfterMs: Number(overrides.scheduleWakeRestAfterMs ?? process.env.OPEN_SCIENCE_SCHEDULE_WAKE_REST_AFTER_MS ?? 600_000),
    scheduleNewSessionIntervalSeconds: Math.min(604_800, Math.max(60, Number(overrides.scheduleNewSessionIntervalSeconds ?? process.env.OPEN_SCIENCE_SCHEDULE_NEW_SESSION_INTERVAL_SECONDS ?? 900) || 900)),
    // The zone the kernel's clock (`time-context`) shows when a turn carries no browser zone: one the control plane
    // dispatched rather than one typed in the kernel's own page, which sends the person's zone with every message. The
    // runtime container runs in UTC; a name Intl does not accept falls back to the default instead of reaching the row.
    runtimeTimeZone: canonicalTimeZone(overrides.runtimeTimeZone ?? process.env.OPEN_SCIENCE_RUNTIME_TIME_ZONE, "Asia/Shanghai"),
    // How many turns in a row a finished background command may open with nobody writing in between (the kernel's
    // `tool-jobs` `maxConsecutiveWakes`). Each is a model turn nobody dispatched; the count starts over at the next
    // message the person sends. 1 to 20.
    runtimeMaxConsecutiveJobWakes: Math.min(20, Math.max(1, Math.trunc(Number(overrides.runtimeMaxConsecutiveJobWakes ?? process.env.OPEN_SCIENCE_RUNTIME_MAX_CONSECUTIVE_JOB_WAKES ?? 3)) || 3)),
    // The socket plugins a runtime runs without (preset row ids, comma
    // separated). Empty — every plugin on — is the product; naming one is how
    // a plugin is measured against the kernel's own composition (principle 11).
    runtimeDisabledSocketPlugins: parseDisabledSocketPlugins(
      overrides.runtimeDisabledSocketPlugins ?? listEnv("OPEN_SCIENCE_RUNTIME_DISABLED_SOCKET_PLUGINS"),
    ),
    // Whether a runtime's submission asks for the independent review. Since
    // 2026-09-23 the reviewer is the control plane's (`reviewService.mjs`,
    // Qwen3.8-Max behind the review gateway), so the runtime is told to ask
    // exactly when the module is on and has a key to call it with. It used to
    // be `OPEN_SCIENCE_RUNTIME_REVIEW_ENABLED`, default on, for the in-kernel
    // reviewer — a lever no compose file forwarded, so production could never
    // turn it off. One switch now, and it is the module's.
    runtimeReviewEnabled: overrides.runtimeReviewEnabled ?? reviewConfigured(overrides),
    runtimeRequireImageLocal:
      overrides.runtimeRequireImageLocal ?? boolEnv("OPEN_SCIENCE_RUNTIME_REQUIRE_IMAGE_LOCAL", production),
    runtimeDataVolume,
    runtimeTransport,
    runtimeNetworkMode:
      overrides.runtimeNetworkMode ??
      process.env.OPEN_SCIENCE_RUNTIME_NETWORK_MODE ??
      (runtimeTransport === "unix" ? "none" : "bridge"),
    runtimeInternalNetworkName:
      overrides.runtimeInternalNetworkName ?? process.env.OPEN_SCIENCE_RUNTIME_INTERNAL_NETWORK_NAME ?? "",
    allowRuntimeNetworkEgress:
      overrides.allowRuntimeNetworkEgress ?? boolEnv("OPEN_SCIENCE_ALLOW_RUNTIME_NETWORK_EGRESS", !production),
    runtimeNetworkEgressPolicyAck:
      overrides.runtimeNetworkEgressPolicyAck ??
      boolEnv("OPEN_SCIENCE_RUNTIME_NETWORK_EGRESS_POLICY_ACK", false),
    runtimeCpuLimit: overrides.runtimeCpuLimit ?? process.env.OPEN_SCIENCE_RUNTIME_CPU_LIMIT ?? "2",
    // 4g was not enough: the DSH kernel alone held 2.9 GiB resident when the
    // cgroup OOM killer took it (`constraint=CONSTRAINT_MEMCG`, dmesg,
    // 2026-08-26), and the container's own limit is what ran out — the host
    // had 9.7 GiB free at the time. Raised with the sampler above watching, so
    // a working set that keeps climbing rather than settling is visible as a
    // leak instead of being absorbed by a bigger number.
    runtimeMemoryLimit: overrides.runtimeMemoryLimit ?? process.env.OPEN_SCIENCE_RUNTIME_MEMORY_LIMIT ?? "8g",
    // 256 was not enough, and the way it failed is why it took nine runs to
    // find. The cgroup counts THREADS, and a clinical run at full stretch holds
    // the kernel, its MCP python, one socat per connection, bash subprocesses
    // and up to `maxParallelChildren` delegated agents at once. Hitting the
    // ceiling produced `socat: E fork(): Resource temporarily unavailable` and
    // an exit code of 1 -- no OOM, no signal, nothing in dmesg or the cgroup's
    // memory events, and the container deleted by `--rm` before anything could
    // ask. Three runs died that way with no diagnosis available at all.
    //
    // Sampled at five minutes into a run it read 17 of 256, which is exactly
    // how a ceiling like this hides: the sample proves the moment, not the peak.
    runtimePidsLimit: Number(overrides.runtimePidsLimit ?? process.env.OPEN_SCIENCE_RUNTIME_PIDS_LIMIT ?? 1024),
    runtimeNoNewPrivileges:
      overrides.runtimeNoNewPrivileges ?? boolEnv("OPEN_SCIENCE_RUNTIME_NO_NEW_PRIVILEGES", true),
    runtimeCapDrop: overrides.runtimeCapDrop ?? process.env.OPEN_SCIENCE_RUNTIME_CAP_DROP ?? "ALL",
    runtimeReadOnlyRoot:
      overrides.runtimeReadOnlyRoot ?? boolEnv("OPEN_SCIENCE_RUNTIME_READ_ONLY_ROOT", true),
    runtimeTmpfs: overrides.runtimeTmpfs ?? process.env.OPEN_SCIENCE_RUNTIME_TMPFS ?? "/tmp:rw,nosuid,nodev,size=64m",
    runtimeContainerUser: overrides.runtimeContainerUser ?? process.env.OPEN_SCIENCE_RUNTIME_CONTAINER_USER ?? "",
    runtimeSkillDirs: runtimeSkillDirs.map((dir) => (path.isAbsolute(dir) ? dir : path.join(rootDir, dir))),
    agentPackageDirs: agentPackageDirs.map((dir) => (path.isAbsolute(dir) ? dir : path.join(rootDir, dir))),
    capabilityDirs: capabilityDirs.map((dir) => (path.isAbsolute(dir) ? dir : path.join(rootDir, dir))),
    capabilitySkillsDir: path.isAbsolute(capabilitySkillsDir) ? capabilitySkillsDir : path.join(rootDir, capabilitySkillsDir),
    evimedMcpSourceDir: path.isAbsolute(configuredMcpSourceDir)
      ? configuredMcpSourceDir
      : path.join(rootDir, configuredMcpSourceDir),
    metaAgentRoot: configuredMetaAgentRoot
      ? (path.isAbsolute(configuredMetaAgentRoot) ? configuredMetaAgentRoot : path.join(rootDir, configuredMetaAgentRoot))
      : "",
    metaAgentPython: configuredMetaAgentPython
      ? (path.isAbsolute(configuredMetaAgentPython) ? configuredMetaAgentPython : path.join(rootDir, configuredMetaAgentPython))
      : "",
    specialistAgents: Object.fromEntries(
      Object.entries(configuredSpecialistAgents).map(([key, value]) => [key, {
        root: value?.root
          ? (path.isAbsolute(value.root) ? value.root : path.join(rootDir, value.root))
          : "",
        python: value?.python
          ? (path.isAbsolute(value.python) ? value.python : path.join(rootDir, value.python))
          : "",
      }]),
    ),
    evimedAdapterUrls,
    // Base tool names this deployment deliberately does not offer, passed to
    // the research MCP so a run never sees a tool nobody will serve. Distinct
    // from an adapter URL left empty, which means "this should work and does
    // not" and is answered with `adapter_unconfigured`.
    evimedDisabledTools: String(
      overrides.evimedDisabledTools ?? process.env.EVIMED_DISABLED_TOOLS ?? "",
    ).split(",").map((name) => name.trim()).filter(Boolean).join(","),
    // The research-database connector (a project's own PostgreSQL, read as a snapshot) exists only when BOTH are set:
    // the egress allowlist, comma-separated `host:port=IPv4` entries, and the independent keyring file that seals the
    // saved credentials (`researchDbKeyring.mjs`: owner-only mode, key ids bound to their key material). The operator's
    // CA directory and every limit, each with its reason, are `researchDbConfig.mjs`.
    ...researchDbSettings(overrides),
    pharmacyReferenceDb: configuredPharmacyReferenceDb
      ? (path.isAbsolute(configuredPharmacyReferenceDb)
        ? configuredPharmacyReferenceDb
        : path.join(rootDir, configuredPharmacyReferenceDb))
      : "",
    terminologyDb: configuredTerminologyDb
      ? (path.isAbsolute(configuredTerminologyDb) ? configuredTerminologyDb : path.join(rootDir, configuredTerminologyDb))
      : "",
    requireAllSpecialistAdapters:
      overrides.requireAllSpecialistAdapters ??
      boolEnv("OPEN_SCIENCE_REQUIRE_ALL_SPECIALIST_ADAPTERS", false),
    evimedWorkloadSigningSecret: evimedWorkloadSecret.value,
    evimedWorkloadSigningSecretSource: evimedWorkloadSecret.source,
    evimedWorkloadSigningSecretError: evimedWorkloadSecret.error,
    evimedWorkloadTokenTtlSeconds: Number(
      overrides.evimedWorkloadTokenTtlSeconds ??
      process.env.OPEN_SCIENCE_EVIMED_WORKLOAD_TOKEN_TTL_SECONDS ??
      300,
    ),
    // The specialist engines' model calls (gap E4). Off, each engine calls
    // DeepSeek from its own container with the key mounted there, and its
    // spend reaches the ledger once per job, after the fact. On, an adapter
    // admitting a job asks `/internal/engines/v1/model-token` for a credential
    // for that job alone, and the engine's calls go through the model gateway:
    // reserved and settled per call, on the certified model, under the
    // account's caps and the starting run's budget. Switched off again, the
    // gateway refuses every engine credential at the next call. The adapters
    // read the same variable (deploy/web/docker-compose.yml), so one lever
    // moves both sides.
    engineModelGatewayEnabled:
      overrides.engineModelGatewayEnabled ?? boolEnv("OPEN_SCIENCE_ENGINE_MODEL_GATEWAY_ENABLED", true),
    // Six hours: twice what the release audit allows one engine job
    // (`run_specialist_jobs.py --job-timeout-seconds`, 10800), and short enough
    // that a credential copied out of a job stops working the same day.
    engineModelTokenTtlSeconds: parseEngineModelTokenTtl(
      overrides.engineModelTokenTtlSeconds ?? ((process.env.OPEN_SCIENCE_ENGINE_MODEL_TOKEN_TTL_SECONDS ?? "").trim() || 21_600),
    ),
    deepseekProviderEnabled:
      overrides.deepseekProviderEnabled ?? boolEnv("OPEN_SCIENCE_DEEPSEEK_PROVIDER_ENABLED", Boolean(deepseekSecret.value)),
    deepseekApiKey: deepseekSecret.value,
    deepseekApiKeySource: deepseekSecret.source,
    deepseekApiKeyError: deepseekSecret.error,
    deepseekBaseUrl:
      overrides.deepseekBaseUrl ?? process.env.OPEN_SCIENCE_DEEPSEEK_BASE_URL ?? "https://api.deepseek.com",
    deepseekModel:
      overrides.deepseekModel ?? process.env.OPEN_SCIENCE_DEEPSEEK_MODEL ?? defaultDeepSeekModel,
    // The thinking budget every managed model call runs at. DeepSeek exposes
    // three levels since 2026-08-13 (low / high / max); this was a literal
    // `high` in the gateway, so the one experiment the clinical line's
    // number-integrity failures call for — the same brief at `max` — needed a
    // code change and a release. A deployment lever, closed vocabulary,
    // refused at load rather than passed upstream to be refused there.
    deepseekReasoningEffort: parseReasoningEffort(
      overrides.deepseekReasoningEffort ?? process.env.OPEN_SCIENCE_DEEPSEEK_REASONING_EFFORT ?? "high",
    ),
    // LLM open-domain routing. On by default: the classifier decides which
    // specialist, if any, an unrouted question commissions, and any error sends
    // it to the ordinary conversation line (see specialistClassifier.mjs). Set
    // OPEN_SCIENCE_LLM_ROUTING_ENABLED=false and only a structured choice or the
    // high-risk-medicine report rule routes; everything else is conversation.
    llmRoutingEnabled:
      overrides.llmRoutingEnabled ?? boolEnv("OPEN_SCIENCE_LLM_ROUTING_ENABLED", true),
    llmRoutingConfidenceThreshold: Number(
      overrides.llmRoutingConfidenceThreshold
        ?? process.env.OPEN_SCIENCE_LLM_ROUTING_CONFIDENCE_THRESHOLD
        ?? 0.75,
    ),
    modelGatewaySigningSecret: modelGatewaySecret.value,
    modelGatewaySigningSecretSource: modelGatewaySecret.source,
    modelGatewaySigningSecretError: modelGatewaySecret.error,
    materialsProjectApiKey: materialsProjectSecret.value,
    materialsProjectApiKeySource: materialsProjectSecret.source,
    materialsProjectApiKeyError: materialsProjectSecret.error,
    // Which individual-saas requirements this deployment knowingly does not
    // meet. Comma-separated requirement ids; see readinessSaasProfile.
    saasProfileUnconfigured:
      overrides.saasProfileUnconfigured ?? process.env.OPEN_SCIENCE_SAAS_PROFILE_UNCONFIGURED ?? "",
    requireMaterialsProject:
      overrides.requireMaterialsProject ?? boolEnv("OPEN_SCIENCE_REQUIRE_MATERIALS_PROJECT", true),
    aiReactEvidenceEnabled: overrides.aiReactEvidenceEnabled ?? boolEnv("OPEN_SCIENCE_AI_REACT_EVIDENCE_ENABLED", false),
    publicSourceCredentials: Object.fromEntries(
      Object.entries(publicSourceCredentialSecrets).map(([profile, secret]) => [profile, secret.value]),
    ),
    publicSourceCredentialSources: Object.fromEntries(
      Object.entries(publicSourceCredentialSecrets).map(([profile, secret]) => [profile, secret.source]),
    ),
    publicSourceCredentialErrors: Object.fromEntries(
      Object.entries(publicSourceCredentialSecrets).map(([profile, secret]) => [profile, secret.error]),
    ),
    releaseGateModelGatewayInternalUrl: overrides.releaseGateModelGatewayInternalUrl ?? process.env.OPEN_SCIENCE_RELEASE_GATE_MODEL_GATEWAY_INTERNAL_URL ?? "",
    modelGatewayInternalUrl:
      overrides.modelGatewayInternalUrl ??
      process.env.OPEN_SCIENCE_MODEL_GATEWAY_INTERNAL_URL ??
      (production
        ? "http://open-science-web:8787/internal/model/v1"
        : `http://127.0.0.1:${port}/internal/model/v1`),
    // The ToolUniverse sidecar's MCP endpoint. Empty by default: a deployment
    // that does not run one emits no MCP row and is unchanged. The runtime
    // control plane reaches this endpoint and holds its service credential.
    // Runtimes receive only the workload-authenticated bridge address.
    toolUniverseMcpUrl:
      overrides.toolUniverseMcpUrl ?? process.env.OPEN_SCIENCE_TOOLUNIVERSE_MCP_URL ?? "",
    toolUniverseApiToken: toolUniverseSecret.value,
    toolUniverseApiTokenError: toolUniverseSecret.error === "tooluniverse_api_token_file_not_regular" ? null : toolUniverseSecret.error,
    toolUniverseGatewayInternalUrl: overrides.toolUniverseGatewayInternalUrl
      ?? process.env.OPEN_SCIENCE_TOOLUNIVERSE_GATEWAY_INTERNAL_URL
      ?? (production ? "http://open-science-web:8787/internal/tooluniverse/v1/rpc" : `http://127.0.0.1:${port}/internal/tooluniverse/v1/rpc`),
    publicSourceGatewayInternalUrl:
      overrides.publicSourceGatewayInternalUrl ??
      process.env.OPEN_SCIENCE_PUBLIC_SOURCE_GATEWAY_INTERNAL_URL ??
      (production
        ? "http://open-science-web:8787/internal/sources/v1/fetch"
        : `http://127.0.0.1:${port}/internal/sources/v1/fetch`),
    publicSourceGatewayTimeoutMs: Number(
      overrides.publicSourceGatewayTimeoutMs ??
      process.env.OPEN_SCIENCE_PUBLIC_SOURCE_GATEWAY_TIMEOUT_MS ??
      60_000,
    ),
    publicSourceGatewayMaxResponseBytes: Number(
      overrides.publicSourceGatewayMaxResponseBytes ??
      process.env.OPEN_SCIENCE_PUBLIC_SOURCE_GATEWAY_MAX_RESPONSE_BYTES ??
      16 * 1024 * 1024,
    ),
    // A named download (a paper's supplementary-file zip, an older label
    // version): Europe PMC builds that zip as it sends it, 33 s to the first
    // byte and 136 s for 3.5 MB on 2026-10-04, so it gets one whole tool
    // call's budget less the margin instead of the buffered fetch's minute.
    // Derived from the ceiling, not an environment lever: a longer deadline
    // would only mean the gateway's own answer never arrives.
    publicSourceDownloadTimeoutMs: Number(
      overrides.publicSourceDownloadTimeoutMs ?? (MCP_TOOL_CALL_TIMEOUT_MS - GATEWAY_RESPONSE_MARGIN_MS),
    ),
    // What one project's runtime may ask of the public-source gateway (`projectGatewayLimit.mjs`). A runtime's token is
    // readable from its shell, so these bound a loop or a fan-out of sub-agents; web reading keeps its own per-site and
    // per-runtime limits besides. 0 turns a limit off. Counted in open_science_gateway_project_limits_total{gateway="sources"}.
    //  - a minute: 600 is NCBI's keyed tier (10 a second), the heaviest source one honest runtime reaches (its own pacing
    //    keeps NCBI to 3 a second unkeyed), and a deep run's 30 sub-agents at one tool call every eight seconds (an estimate, not
    //    a measurement) make about 230 calls a minute, a few requests each;
    //  - in flight: 16 buffered bodies of up to 16 MiB are 256 MiB at the very most; the kernel's 30 children seldom ask at
    //    once, and thirty-two more wait their turn in the project's own queue (web reads are not counted here, their gate is
    //    web reading's own).
    publicSourceProjectRatePerMinute: boundedInteger(overrides.publicSourceProjectRatePerMinute ?? process.env.OPEN_SCIENCE_PUBLIC_SOURCE_PROJECT_RATE_PER_MINUTE, 600, 0, 100_000, "OPEN_SCIENCE_PUBLIC_SOURCE_PROJECT_RATE_PER_MINUTE"),
    publicSourceProjectConcurrency: boundedInteger(overrides.publicSourceProjectConcurrency ?? process.env.OPEN_SCIENCE_PUBLIC_SOURCE_PROJECT_CONCURRENCY, 16, 0, 1_000, "OPEN_SCIENCE_PUBLIC_SOURCE_PROJECT_CONCURRENCY"),
    // The cross-run public evidence cache (publicSourceGateway.mjs): what a public source answered to an unauthenticated read —
    // a label, a guideline page, a DOI record, a PubMed answer — kept for every run of the process, so a repeat question does
    // not fetch it again (audit 2026-12-11, E3 lever E8). It protects memory: 64 MiB in all and 4 MiB an answer bound what the
    // process holds, and six hours bounds how stale a label or a page may be served (a source that changed is read again after
    // that). 0 bytes turns it off. Counted in open_science_public_source_cache_total{event} and the _cache_bytes gauge.
    publicSourceCacheMaxBytes: boundedInteger(overrides.publicSourceCacheMaxBytes ?? process.env.OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_MAX_BYTES, 64 * 1024 * 1024, 0, 1024 * 1024 * 1024, "OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_MAX_BYTES"),
    publicSourceCacheMaxEntryBytes: boundedInteger(overrides.publicSourceCacheMaxEntryBytes ?? process.env.OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_MAX_ENTRY_BYTES, 4 * 1024 * 1024, 0, 64 * 1024 * 1024, "OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_MAX_ENTRY_BYTES"),
    publicSourceCacheTtlMs: 1000 * boundedInteger(overrides.publicSourceCacheTtlSeconds ?? process.env.OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_TTL_SECONDS, 6 * 3600, 0, 7 * 24 * 3600, "OPEN_SCIENCE_PUBLIC_SOURCE_CACHE_TTL_SECONDS"),
    // The self-hosted metasearch origin. Empty means the deployment has no
    // open-web channel; the tool then refuses with a stated reason instead of
    // the runtime silently getting nothing back.
    webSearchUrl: overrides.webSearchUrl ?? process.env.OPEN_SCIENCE_WEB_SEARCH_URL ?? "",
    webSearchGatewayInternalUrl:
      overrides.webSearchGatewayInternalUrl ??
      process.env.OPEN_SCIENCE_WEB_SEARCH_GATEWAY_INTERNAL_URL ??
      (production
        ? "http://open-science-web:8787/internal/search/v1/query"
        : `http://127.0.0.1:${port}/internal/search/v1/query`),
    webSearchTimeoutMs: Number(
      overrides.webSearchTimeoutMs ?? process.env.OPEN_SCIENCE_WEB_SEARCH_TIMEOUT_MS ?? 30_000,
    ),
    // Searches in one minute from one project's runtime. 300 is DeepSeek's own pacer (five a second, the whole process's) over a
    // minute: no single project can use more than the platform's engine allowance, and 30 sub-agents at one tool call every
    // eight seconds (an estimate, not a measurement) make about 230 searches. 0 turns it off.
    // Counted in open_science_gateway_project_limits_total{gateway="search"}.
    webSearchProjectRatePerMinute: boundedInteger(overrides.webSearchProjectRatePerMinute ?? process.env.OPEN_SCIENCE_WEB_SEARCH_PROJECT_RATE_PER_MINUTE, 300, 0, 100_000, "OPEN_SCIENCE_WEB_SEARCH_PROJECT_RATE_PER_MINUTE"),
    // Qwen's web search on Bailian as a second engine, with the DashScope key the
    // reranker already uses; its results are merged with SearXNG's.
    webSearchBailianEnabled: overrides.webSearchBailianEnabled ?? boolEnv("OPEN_SCIENCE_WEB_SEARCH_BAILIAN_ENABLED", false),
    webSearchBailianModel: String(overrides.webSearchBailianModel ?? process.env.OPEN_SCIENCE_WEB_SEARCH_BAILIAN_MODEL ?? "qwen-plus").trim(),
    // DeepSeek's own search API (deepseekTools.mjs, 2026-10-17) as a third engine, asked with the deployment's DeepSeek
    // key: on wherever that key is set, false leaves it out and the other engines answer as before. Paid per request
    // and metered (purpose web-search); held to DeepSeek's five requests a second for the whole process.
    webSearchDeepseekEnabled: overrides.webSearchDeepseekEnabled ?? boolEnv("OPEN_SCIENCE_WEB_SEARCH_DEEPSEEK_ENABLED", true),
    // The GEO probe origin: an internal service this platform runs, not a
    // public source. Empty means the deployment has no measured-visibility
    // channel, and the tool says so instead of the runtime silently getting
    // nothing back and reporting a brand as absent.
    // The kernel's own browser application, proxied per project behind this
    // control plane's session. Off by default: switching it on lets an
    // authenticated browser reach that kernel's whole surface, which is the
    // rule the pass-through route was retired to enforce, so it is an
    // operator's decision rather than a deployment default.
    runtimeUiProxyEnabled: overrides.runtimeUiProxyEnabled
      ?? boolEnv("OPEN_SCIENCE_RUNTIME_UI_PROXY_ENABLED", false),
    // A separate origin prevents the native application from reading the shell.
    // Per-frame prefixes and the official transport hook keep project identity
    // on every resource and API request while cookies remain same-site.
    runtimeUiPort: Number(overrides.runtimeUiPort ?? process.env.OPEN_SCIENCE_RUNTIME_UI_PORT ?? 0),
    // What to put in the iframe. The listener's own port is not it: a browser
    // reaches this deployment through whatever terminates TLS in front of it,
    // and that is the origin the page must name.
    runtimeUiPublicOrigin:
      overrides.runtimeUiPublicOrigin ?? process.env.OPEN_SCIENCE_RUNTIME_UI_PUBLIC_ORIGIN ?? "",
    // Frame tickets cannot outlive the authenticated login that created them,
    // and thirty minutes is what a ticket is for: the browser renews at half
    // of what is left, so a five-minute ticket made a working conversation
    // depend on a renewal every two and a half minutes, and one that threw
    // locally covered it with an alert (2026-09-20 walk, fact 2 — all 52
    // renewals that day reached the server and all 52 answered 200).
    runtimeUiFrameTtlMs: Number(overrides.runtimeUiFrameTtlMs ?? process.env.OPEN_SCIENCE_RUNTIME_UI_FRAME_TTL_MS
      ?? Math.min(1_800_000, Number(overrides.sessionTtlMs ?? process.env.OPEN_SCIENCE_SESSION_TTL_MS ?? defaultSessionTtlMs))),
    // Frame layer (S3, 2026-09-18): which bodies of the kernel page's EviMed
    // layer to switch off (`theme,panels,...`; the bridge is not switchable).
    // Each is off-able on its own, and the kernel's own conversation is what
    // remains with all of them off — the control every body is measured against.
    runtimeUiFrameOff: String(overrides.runtimeUiFrameOff ?? process.env.OPEN_SCIENCE_RUNTIME_UI_FRAME_OFF ?? "")
      .split(",").map((value) => value.trim().toLowerCase()).filter((value) => /^[a-z]{1,32}$/.test(value)),
    geoProbeUrl: overrides.geoProbeUrl ?? process.env.OPEN_SCIENCE_GEO_PROBE_URL ?? "",
    geoProbeGatewayInternalUrl:
      overrides.geoProbeGatewayInternalUrl ??
      process.env.OPEN_SCIENCE_GEO_PROBE_GATEWAY_INTERNAL_URL ??
      (production
        ? "http://open-science-web:8787/internal/geo-probe/v1"
        : `http://127.0.0.1:${port}/internal/geo-probe/v1`),
    // One probe drives a browser through a whole answer; the upstream's own
    // ceiling is about five minutes.
    // Under the kernel's tool-call ceiling, with room to write the answer.
    //
    // It was 360_000 against a ceiling of 180_000, so the gateway's own
    // `geo_probe_timeout` could never be delivered: the kernel abandoned the
    // call first and the run saw an opaque abort at ~183 s. Three production
    // geo-content runs reported "all 10 probe rounds failed" without being able
    // to say that the channel, not the engines, was what failed. A configured
    // value at or above the ceiling is clamped rather than honoured, because
    // honouring it would restore exactly that silence.
    geoProbeTimeoutMs: Math.min(
      MCP_TOOL_CALL_TIMEOUT_MS - GATEWAY_RESPONSE_MARGIN_MS,
      Math.max(1_000, Number(
        overrides.geoProbeTimeoutMs ?? process.env.OPEN_SCIENCE_GEO_PROBE_TIMEOUT_MS ?? 150_000,
      ) || 150_000),
    ),
    // Plaintext to a public address is refused unless the operator says
    // otherwise. The questions are not secret; the measurements are the
    // product, and an unauthenticated hop means a wrong number is
    // indistinguishable from a tampered one.
    geoProbeAllowPlaintext:
      overrides.geoProbeAllowPlaintext ?? process.env.OPEN_SCIENCE_GEO_PROBE_ALLOW_PLAINTEXT === "1",
    geoProbeSigningSecret: geoProbeSecret.value,
    geoProbeSigningSecretSource: geoProbeSecret.source,
    geoProbeSigningSecretError: geoProbeSecret.error,
    geoProbeToken: geoProbeToken.value,
    geoProbeTokenSource: geoProbeToken.source,
    geoProbeTokenError: geoProbeToken.error,
    // Idle time, not total time: the deadline is re-armed on every streamed
    // chunk. As a total it cut reasoning turns off mid-answer — one measured
    // run spent 68 of 87 minutes re-issuing calls killed while they were
    // streaming — and because the abort lands after the response has started,
    // it left neither a status nor a log line. Raise this only if a model
    // genuinely goes quiet for longer between chunks; it is not a cap on how
    // long a turn may take.
    modelGatewayTimeoutMs: Number(
      overrides.modelGatewayTimeoutMs ?? process.env.OPEN_SCIENCE_MODEL_GATEWAY_TIMEOUT_MS ?? 300_000,
    ),
    // Every tool call and result is a message, so a systematic review run
    // reaches several hundred long before it is finished. Request size stays
    // bounded by modelGatewayMaxBodyBytes; this is the structural guard.
    modelGatewayMaxMessages: Number(
      overrides.modelGatewayMaxMessages ?? process.env.OPEN_SCIENCE_MODEL_GATEWAY_MAX_MESSAGES ?? 1024,
    ),
    // 12 MiB since 2026-09-22: an image attached in the composer reaches the
    // provider inline (base64, up to ~1.4 MB each after the kernel normalizes
    // it), which the 2 MiB it was refused with a 413. Text never gets near it:
    // the token threshold compacts a conversation at about 1 MB.
    modelGatewayMaxBodyBytes: Number(
      overrides.modelGatewayMaxBodyBytes ?? process.env.OPEN_SCIENCE_MODEL_GATEWAY_MAX_BODY_BYTES ?? 12 * 1024 * 1024,
    ),
    modelGatewayMaxResponseBytes: Number(
      overrides.modelGatewayMaxResponseBytes ??
      process.env.OPEN_SCIENCE_MODEL_GATEWAY_MAX_RESPONSE_BYTES ??
      32 * 1024 * 1024,
    ),
    deepseekReleaseReceiptFile:
      overrides.deepseekReleaseReceiptFile ?? process.env.OPEN_SCIENCE_DEEPSEEK_RELEASE_RECEIPT_FILE ?? "",
    deepseekReleaseReceiptId:
      overrides.deepseekReleaseReceiptId ?? process.env.OPEN_SCIENCE_DEEPSEEK_RELEASE_RECEIPT_ID ?? "",
    deepseekConfigRevision:
      overrides.deepseekConfigRevision ?? process.env.OPEN_SCIENCE_DEEPSEEK_CONFIG_REVISION ?? "",
    deepseekReleaseReceiptMaxAgeMs: Number(
      overrides.deepseekReleaseReceiptMaxAgeMs ??
      process.env.OPEN_SCIENCE_DEEPSEEK_RELEASE_RECEIPT_MAX_AGE_MS ??
      24 * 60 * 60 * 1000,
    ),
    // The standing profile a conversation is handed up front (review M6, 2026-10-10): the most entries it carries, capsule entries,
    // inside the 1,500 tokens the block is held to. What is always present is paid for on
    // every request and takes attention from the question, so it is capped; the rest is the recall tool's, and the line beside
    // the profile says how many there are.
    memoryProfileMaxRecords: Number(
      overrides.memoryProfileMaxRecords ?? process.env.OPEN_SCIENCE_MEMORY_PROFILE_MAX_RECORDS ?? 24,
    ),
    // How long a dispatch waits to read the project's card for the block it hands a conversation (`residentProfile.mjs`): the card of a
    // native account is the engine's own file, and an engine that hangs would otherwise hold every message of a conversation in a
    // named project for its whole deadline. Past this the conversation goes on without the card
    // (`open_science_memory_resident_card_total{outcome="timeout"}`), and the next message asks again.
    memoryResidentCardTimeoutMs: boundedInteger(overrides.memoryResidentCardTimeoutMs ?? process.env.OPEN_SCIENCE_MEMORY_RESIDENT_CARD_TIMEOUT_MS, 1_500, 100, 30_000, "OPEN_SCIENCE_MEMORY_RESIDENT_CARD_TIMEOUT_MS"),
    // How many items the recall tool answers with when the model does not say, and the most it may ask for. The tool is the
    // one path to episodic and project memory, and an answer is read by the model whole: five, eight at most, each above the
    // relevance floor below.
    memoryRecallToolLimit: Number(
      overrides.memoryRecallToolLimit ?? process.env.OPEN_SCIENCE_MEMORY_RECALL_TOOL_LIMIT ?? 5,
    ),
    memoryRecallToolMaxLimit: Number(
      overrides.memoryRecallToolMaxLimit ?? process.env.OPEN_SCIENCE_MEMORY_RECALL_TOOL_MAX_LIMIT ?? 8,
    ),
    // The memory gateway (`memoryGateway.mjs`): the door between a runtime's memory plugin and OpenViking's native engine.
    // Each limit protects a resource and has a counter (`open_science_memory_gateway_*`):
    //  - requests a minute from one runtime (a session start is seven, a turn a handful; a loop in a plugin is thousands);
    //  - commits an hour from one account (each is one extraction call, paid by the platform);
    //  - the largest body it reads (a captured message, an MCP call);
    //  - how long it waits for the engine before answering 5xx. Short on purpose: a memory service that hangs delays a new
    //    conversation's first prompt by eighteen seconds, one that refuses costs nothing. Session start, health and the MCP
    //    handshake wait a third of it.
    memoryGatewayRatePerMinute: boundedInteger(overrides.memoryGatewayRatePerMinute ?? process.env.OPEN_SCIENCE_MEMORY_GATEWAY_RATE_PER_MINUTE, 600, 0, 100_000, "OPEN_SCIENCE_MEMORY_GATEWAY_RATE_PER_MINUTE"),
    memoryGatewayCommitsPerHour: boundedInteger(overrides.memoryGatewayCommitsPerHour ?? process.env.OPEN_SCIENCE_MEMORY_GATEWAY_COMMITS_PER_HOUR, 120, 0, 100_000, "OPEN_SCIENCE_MEMORY_GATEWAY_COMMITS_PER_HOUR"),
    memoryGatewayMaxBodyBytes: boundedInteger(overrides.memoryGatewayMaxBodyBytes ?? process.env.OPEN_SCIENCE_MEMORY_GATEWAY_MAX_BODY_BYTES, 1_048_576, 1_024, 8_388_608, "OPEN_SCIENCE_MEMORY_GATEWAY_MAX_BODY_BYTES"),
    memoryGatewayTimeoutMs: boundedInteger(overrides.memoryGatewayTimeoutMs ?? process.env.OPEN_SCIENCE_MEMORY_GATEWAY_TIMEOUT_MS, 4_000, 500, 60_000, "OPEN_SCIENCE_MEMORY_GATEWAY_TIMEOUT_MS"),
    // The native memory worker (`nativeMemoryWorker.mjs`): how often it reads commit diffs into the overlay and scans
    // session archives for the commits only the engine made, and how many times a failed commit is replayed before it is
    // given up (the engine never retries one; each replay is one extraction call, backed off from one minute).
    nativeMemoryScanMs: boundedInteger(overrides.nativeMemoryScanMs ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_SCAN_MS, 60_000, 5_000, 3_600_000, "OPEN_SCIENCE_NATIVE_MEMORY_SCAN_MS"),
    nativeMemoryReplayAttempts: boundedInteger(overrides.nativeMemoryReplayAttempts ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_REPLAY_ATTEMPTS, 5, 0, 20, "OPEN_SCIENCE_NATIVE_MEMORY_REPLAY_ATTEMPTS"),
    // The consolidation of a native account's memories (`nativeMemoryConsolidation.mjs`, 重读旧记忆 on the native engine): OpenViking's own
    // `compile --skill memory` over the account's memories, at most once an interval (days) per account and only after its files changed.
    // On by default since the lab probe of 2026-10-24 (v0.5.1.1: the request accepted, the task completed in 8 s, its result read as the
    // fixture `packages/contracts/openviking/fixtures/memory/consolidation-task.json`, and nothing changed where nothing was duplicated).
    // Each run is model calls of the engine's, through the gateway as `memory-extraction` on the OpenViking module's daily budget
    // (`OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY`); every change it makes is a revision the memory page can undo.
    nativeMemoryConsolidationEnabled: overrides.nativeMemoryConsolidationEnabled ?? boolEnv("OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_ENABLED", true),
    nativeMemoryConsolidationMode: parseNativeMemoryConsolidationMode(overrides.nativeMemoryConsolidationMode ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_MODE),
    nativeMemoryVerifyDailyCalls: boundedInteger(overrides.nativeMemoryVerifyDailyCalls ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_VERIFY_DAILY_CALLS, 40, 0, 10_000, "OPEN_SCIENCE_NATIVE_MEMORY_VERIFY_DAILY_CALLS"),
    nativeMemoryConsolidationIntervalDays: boundedInteger(overrides.nativeMemoryConsolidationIntervalDays ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_INTERVAL_DAYS, 7, 1, 90, "OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_INTERVAL_DAYS"),
    // The judge of a reworded repeat (`nativeMemoryRejections.mjs`): a line the engine writes that is near one the person removed is put
    // to one model call a commit (thinking off, memory-extraction, charged to the account), and a line the judge cannot say anything
    // of — unreachable, not the one answer shape, or the account's day spent — is kept. The day's calls per account are the bound
    // (`open_science_native_memory_rejection_judge_total`); off, only a verbatim repeat and a line that contains a removed one are met.
    nativeMemoryRejectionJudgeEnabled: overrides.nativeMemoryRejectionJudgeEnabled ?? boolEnv("OPEN_SCIENCE_NATIVE_MEMORY_REJECTION_JUDGE_ENABLED", true),
    // Experimental attribution check after extraction; a failed check keeps the written line.
    memoryForgetRequestCheckEnabled: overrides.memoryForgetRequestCheckEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_FORGET_REQUEST_CHECK_ENABLED", false),
    memoryDeferredSummaryRebuildEnabled: overrides.memoryDeferredSummaryRebuildEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_DEFERRED_SUMMARY_REBUILD_ENABLED", false),
    memoryForgetTargetsEnabled: overrides.memoryForgetTargetsEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_FORGET_TARGETS_ENABLED", false),
    memoryForgetToolHintEnabled: overrides.memoryForgetToolHintEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_FORGET_TOOL_HINT_ENABLED", false),
    // Same setting selects the engine's read-only template mount in compose and its post-write format check.
    memoryTemplatesDirectory: parseMemoryTemplatesDirectory(overrides.memoryTemplatesDirectory ?? process.env.OPEN_SCIENCE_MEMORY_TEMPLATES_DIR),
    memorySourceEnvelopeEnabled: overrides.memorySourceEnvelopeEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_SOURCE_ENVELOPE_ENABLED", false),
    memoryPastedInstructionCheckEnabled: overrides.memoryPastedInstructionCheckEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_PASTED_INSTRUCTION_CHECK_ENABLED", false),
    memoryPastedInstructionRobustEnabled: overrides.memoryPastedInstructionRobustEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_PASTED_INSTRUCTION_ROBUST_ENABLED", false),
    // The page's import of what another assistant remembered (`nativeMemoryImport.mjs`): one Flash call splits the pasted text, the person
    // reviews the list, the engine writes what they keep. The offers an account may ask for in an hour are the bound on that call
    // (`open_science_native_memory_imports_total{outcome="rate_limited"}`); 0 refuses every import.
    memoryImportOffersPerHour: boundedInteger(overrides.memoryImportOffersPerHour ?? process.env.OPEN_SCIENCE_MEMORY_IMPORT_OFFERS_PER_HOUR, 5, 0, 1_000, "OPEN_SCIENCE_MEMORY_IMPORT_OFFERS_PER_HOUR"),
    nativeMemoryRejectionJudgeDailyCalls: boundedInteger(overrides.nativeMemoryRejectionJudgeDailyCalls ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_REJECTION_JUDGE_DAILY_CALLS, 40, 0, 10_000, "OPEN_SCIENCE_NATIVE_MEMORY_REJECTION_JUDGE_DAILY_CALLS"),
    // The turn committer (`nativeTurnCommit.mjs`): the plugin commits a conversation only at a token threshold no ordinary
    // conversation reaches and when its session is disposed (hours away while the runtime lives), so the control plane
    // commits the engine session itself after an attended turn. Each limit protects a resource and has a counter
    // (`open_science_native_memory_turn_commits_total`):
    //  - the quiet before the commit: the plugin's own writes of the turn are asynchronous, and a person who writes again
    //    within it makes one commit of two turns;
    //  - two reads of the engine's session this far apart must agree before it is committed, for at most this many reads;
    //  - commits in flight at once, and conversations waiting for their quiet (a bound on memory, not an opinion).
    // Each commit that finds something pending is one extraction call, paid by the platform.
    nativeMemoryTurnCommitEnabled: overrides.nativeMemoryTurnCommitEnabled ?? boolEnv("OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ENABLED", true),
    nativeMemoryTurnCommitDebounceMs: boundedInteger(overrides.nativeMemoryTurnCommitDebounceMs ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_DEBOUNCE_MS, 8_000, 500, 600_000, "OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_DEBOUNCE_MS"),
    nativeMemoryTurnCommitSettleMs: boundedInteger(overrides.nativeMemoryTurnCommitSettleMs ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_SETTLE_MS, 2_000, 100, 30_000, "OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_SETTLE_MS"),
    nativeMemoryTurnCommitAttempts: boundedInteger(overrides.nativeMemoryTurnCommitAttempts ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ATTEMPTS, 4, 1, 10, "OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ATTEMPTS"),
    nativeMemoryTurnCommitConcurrency: boundedInteger(overrides.nativeMemoryTurnCommitConcurrency ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_CONCURRENCY, 2, 1, 16, "OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_CONCURRENCY"),
    nativeMemoryTurnCommitMaxScheduled: boundedInteger(overrides.nativeMemoryTurnCommitMaxScheduled ?? process.env.OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_MAX_SCHEDULED, 1_000, 10, 100_000, "OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_MAX_SCHEDULED"),
    // The similarity below which an index hit is not offered: by the memory
    // page's search (2026-09-26 audit, M-4: 「信尔美」 also listed five unrelated
    // memories of another project) and, since 2026-10-10 (review M-3), by the
    // recall into a run, where a greeting was handed its eight nearest
    // neighbours. Measured on the pinned embedder (qwen3.7-text-embedding,
    // 2026-09-14): relevant hits score 0.71–0.87, unrelated ones fall to about
    // 0.21 — as cosines. From OpenViking v0.4.22 a score is (cosine + 1) / 2
    // (re-measured on v0.4.23, 2026-10-12: the same memory 0.712 → 0.861; unchanged on v0.5.0, 2026-10-13), so the
    // same cut is 0.75: relevant hits 0.86–0.94, unrelated about 0.6. The durable kinds (profile, preference, behavior, correction) are
    // not looked up under it: they are the standing profile, handed to a
    // conversation up front whatever they would score (`memoryProfileMaxRecords`).
    memorySearchMinScore: Number(
      overrides.memorySearchMinScore ?? process.env.OPEN_SCIENCE_MEMORY_SEARCH_MIN_SCORE ?? 0.75,
    ),
    // Which component decides *which* of the capsule's facts a question sees.
    // `builtin` is the term matcher inside the capsule store and needs nothing
    // deployed; `openviking` delegates the ranking to a context database. The
    // fact itself stays authoritative in the control-plane database either
    // way, so this switch changes recall quality and nothing else (an account's
    // own memory files are the engine's and are not ranked by this). Unset, the
    // index is selected exactly when it is configured (an OpenViking URL and
    // its key) — `memoryIndexProvider.memoryIndexSelection` decides, and readiness
    // says which way and why.
    memoryIndexProvider: String(
      overrides.memoryIndexProvider ?? process.env.OPEN_SCIENCE_MEMORY_INDEX_PROVIDER ?? "",
    ).trim(),
    // Report-only by default (development principle 4: a new check ships as a
    // notice before it may block). Set this and a capsule recall whose index is
    // down fails instead of falling back to the term matcher.
    memoryIndexStrict: overrides.memoryIndexStrict ?? boolEnv("OPEN_SCIENCE_MEMORY_INDEX_STRICT", false),
    openVikingUrl: String(overrides.openVikingUrl ?? process.env.OPEN_SCIENCE_OPENVIKING_URL ?? "").replace(/\/+$/, ""),
    openVikingApiKey: openVikingSecret.value,
    openVikingApiKeySource: openVikingSecret.source,
    openVikingApiKeyError: openVikingSecret.error,
    openVikingAccount: String(
      overrides.openVikingAccount ?? process.env.OPEN_SCIENCE_OPENVIKING_ACCOUNT ?? "evimed",
    ),
    openVikingRequestTimeoutMs: Number(
      overrides.openVikingRequestTimeoutMs ?? process.env.OPEN_SCIENCE_OPENVIKING_REQUEST_TIMEOUT_MS ?? 8_000,
    ),
    ...openVikingEngineSettings(overrides, openVikingModelSecret, openVikingSecret),
    // The reranker that orders what a recall has already hydrated. The model,
    // the endpoint and the timeout default to the pins the index's own
    // compatibility is recorded under, because a reranker trained against one
    // embedding family and pointed at another is a silent quality regression.
    // With no key the reranker is inert and the vector order stands.
    dashscopeApiKey: dashscopeSecret.value,
    dashscopeApiKeySource: dashscopeSecret.source,
    dashscopeApiKeyError: dashscopeSecret.error,
    typesafeApiKey: typesafeSecret.value,
    typesafeApiKeySource: typesafeSecret.source,
    typesafeApiKeyError: typesafeSecret.error,
    memoryRerankModel: String(
      overrides.memoryRerankModel ?? process.env.OPEN_SCIENCE_MEMORY_RERANK_MODEL
      ?? depsVersions.openviking?.rerank?.model ?? "",
    ),
    memoryRerankApiBase: String(
      overrides.memoryRerankApiBase ?? process.env.OPEN_SCIENCE_MEMORY_RERANK_API_BASE
      ?? depsVersions.openviking?.rerank?.apiBase ?? "",
    ),
    memoryRerankTimeoutMs: Number(
      overrides.memoryRerankTimeoutMs ?? process.env.OPEN_SCIENCE_MEMORY_RERANK_TIMEOUT_MS
      ?? depsVersions.openviking?.rerank?.timeoutMs ?? 3_000,
    ),
    // The memory search's decision when J24 does not settle (`nativeMemoryRecallDecision.mjs`): one DeepSeek Flash call over the
    // search's semantic head. Off, a search J24 did not decide leaves out nothing; the timeout bounds what that call adds to a search.
    memoryRecallDecisionEnabled: overrides.memoryRecallDecisionEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_RECALL_DECISION_ENABLED", true),
    memoryRecallDecisionTimeoutMs: Number(
      overrides.memoryRecallDecisionTimeoutMs ?? process.env.OPEN_SCIENCE_MEMORY_RECALL_DECISION_TIMEOUT_MS ?? 8_000,
    ),
    memoryIndexPollMs: Number(
      overrides.memoryIndexPollMs ?? process.env.OPEN_SCIENCE_MEMORY_INDEX_POLL_MS ?? 1_000,
    ),
    memoryIndexLeaseMs: Number(
      overrides.memoryIndexLeaseMs ?? process.env.OPEN_SCIENCE_MEMORY_INDEX_LEASE_MS ?? 300_000,
    ),
    // How many times one owed withdrawal of the memory index is tried (backoff thirty seconds doubling to an hour) before it stops
    // being tried and is held as `stalled` — counted, exported and alertable — instead of retried silently for ever (2026-12-11,
    // E2 A5). 72 is about three days.
    memoryIndexWithdrawalMaxAttempts: Math.max(1, Math.min(10_000, Math.trunc(Number(overrides.memoryIndexWithdrawalMaxAttempts ?? process.env.OPEN_SCIENCE_MEMORY_INDEX_WITHDRAWAL_MAX_ATTEMPTS ?? 72)) || 72)),
    memoryIndexReconcileMs: Number(
      overrides.memoryIndexReconcileMs ?? process.env.OPEN_SCIENCE_MEMORY_INDEX_RECONCILE_MS ?? 300_000,
    ),
    documentParserUrl: String(overrides.documentParserUrl ?? process.env.OPEN_SCIENCE_DOCUMENT_PARSER_URL ?? "").replace(/\/+$/, ""),
    // Which of the service's two parsing engines reads a document (`engine-a` | `engine-b`; documentParserClient.mjs). They
    // are not a primary and a standby: the service never switches, so this is the one place it is chosen.
    documentParserEngine: parseDocumentParserEngine(overrides.documentParserEngine ?? process.env.OPEN_SCIENCE_DOCUMENT_PARSER_ENGINE),
    documentParserToken: documentParserSecret.value,
    documentParserTokenSource: documentParserSecret.source,
    documentParserTokenError: documentParserSecret.error,
    // The whole parse — every attempt and the waits between them — not one
    // request. 300 s (plan §2.2): the API waits on Alibaba DocMind inside a
    // single request, which takes minutes on a long scanned document; past
    // five minutes the job queue's own retry, with the source's backoff, is a
    // better next step than holding the same connection open.
    documentParserTimeoutMs: Number(
      overrides.documentParserTimeoutMs ?? process.env.OPEN_SCIENCE_DOCUMENT_PARSER_TIMEOUT_MS ?? 300_000,
    ),
    // The label the knowledge-base index is keyed by, with each file's SHA-256.
    // The parser reports no version of its own, so this is the only way a
    // parser upgrade can reach the index: move the label and every document
    // parsed under the old one is re-indexed. Its default is the pin.
    documentParserRevision: String(
      overrides.documentParserRevision ?? process.env.OPEN_SCIENCE_DOCUMENT_PARSER_REVISION
      ?? depsVersions["evimed-extract"]?.revision ?? "",
    ).trim(),
    // One Crossref lookup per parsed document that names a DOI, made by the
    // ingestion worker between parse and capture. 8 s is several times
    // Crossref's usual answer and short enough that an outage costs a source
    // its DOI check (left unconfirmed), never its ingestion.
    sourceDoiCheckTimeoutMs: Number(
      overrides.sourceDoiCheckTimeoutMs ?? process.env.OPEN_SCIENCE_SOURCE_DOI_CHECK_TIMEOUT_MS ?? 8_000,
    ),
    openListUrl: String(overrides.openListUrl ?? process.env.OPEN_SCIENCE_OPENLIST_URL ?? "").replace(/\/+$/, ""),
    openListToken: openListSecret.value,
    openListTokenSource: openListSecret.source,
    openListTokenError: openListSecret.error,
    openListTenantRoot: String(overrides.openListTenantRoot ?? process.env.OPEN_SCIENCE_OPENLIST_TENANT_ROOT ?? "/tenants"),
    openListMaxDownloadBytes: Number(
      overrides.openListMaxDownloadBytes ?? process.env.OPEN_SCIENCE_OPENLIST_MAX_DOWNLOAD_BYTES ?? 64 * 1024 * 1024,
    ),
    // The storage probe: one authenticated listing of the tenant root, shared by
    // readiness and `/api/me` (whether 连接网盘 is offered). The deadline sits
    // inside the web healthcheck's 5 s, which runs every readiness check in turn;
    // the cache is what keeps a page view from being an OpenList request.
    // Counted per outcome as open_science_openlist_storage_probes_total.
    openListProbeTimeoutMs: Number(
      overrides.openListProbeTimeoutMs ?? process.env.OPEN_SCIENCE_OPENLIST_PROBE_TIMEOUT_MS ?? 3_000,
    ),
    openListProbeCacheMs: Number(
      overrides.openListProbeCacheMs ?? process.env.OPEN_SCIENCE_OPENLIST_PROBE_CACHE_MS ?? 60_000,
    ),
    requireOpenList: overrides.requireOpenList ?? boolEnv("OPEN_SCIENCE_REQUIRE_OPENLIST", false),
    sourceIngestionEnabled:
      overrides.sourceIngestionEnabled ?? boolEnv("OPEN_SCIENCE_SOURCE_INGESTION_ENABLED", production),
    // Structured materials (2026-10-04): the tables, figures and spreadsheet cells
    // of a parsed source with their addresses, and the page of each in a PDF
    // (`sourceMaterials.mjs`). It extends the parse and can fail without costing
    // the document anything; the switch is for an operator who wants the intake
    // container's page read gone, not for correctness.
    sourceMaterialsEnabled:
      overrides.sourceMaterialsEnabled ?? boolEnv("OPEN_SCIENCE_SOURCE_MATERIALS_ENABLED", true),
    requireDocumentParser:
      overrides.requireDocumentParser ?? boolEnv("OPEN_SCIENCE_REQUIRE_DOCUMENT_PARSER", production),
    sourceIngestionPollMs: Number(
      overrides.sourceIngestionPollMs ?? process.env.OPEN_SCIENCE_SOURCE_INGESTION_POLL_MS ?? 1_000,
    ),
    sourceIngestionLeaseMs: Number(
      overrides.sourceIngestionLeaseMs ?? process.env.OPEN_SCIENCE_SOURCE_INGESTION_LEASE_MS ?? 900_000,
    ),
    // Source understanding's own caps, counted over `source-understanding`
    // spend only (`boundedRunBudget.mjs`). Zero means no cap, the default since
    // 2026-09-21; they were ¥3 a source, ¥10 a day, ¥50 a week, and compared
    // with everything the account spent.
    sourceUnderstandingRunLimitCny: Number(overrides.sourceUnderstandingRunLimitCny
      ?? process.env.OPEN_SCIENCE_SOURCE_UNDERSTANDING_RUN_LIMIT_CNY ?? 0),
    sourceUnderstandingDailyLimitCny: Number(overrides.sourceUnderstandingDailyLimitCny
      ?? process.env.OPEN_SCIENCE_SOURCE_UNDERSTANDING_DAILY_LIMIT_CNY ?? 0),
    sourceUnderstandingWeeklyLimitCny: Number(overrides.sourceUnderstandingWeeklyLimitCny
      ?? process.env.OPEN_SCIENCE_SOURCE_UNDERSTANDING_WEEKLY_LIMIT_CNY ?? 0),
    // Knowledge-base search (`kb_search`, 2026-09-20). One switch for the tool
    // and the index behind it: off, the gateway answers `kb_search_disabled`,
    // nothing is indexed or embedded, and a run reads the files as before.
    kbSearchEnabled: overrides.kbSearchEnabled ?? boolEnv("OPEN_SCIENCE_KB_SEARCH_ENABLED", true),
    kbSearchGatewayInternalUrl:
      overrides.kbSearchGatewayInternalUrl ??
      process.env.OPEN_SCIENCE_KB_SEARCH_GATEWAY_INTERNAL_URL ??
      (production
        ? "http://open-science-web:8787/internal/kb/v1/search"
        : `http://127.0.0.1:${port}/internal/kb/v1/search`),
    // One search: three SQL legs, one query embedding and one rerank call.
    // 20 s is several times their sum on a large library; past it the run is
    // told to read the files rather than kept waiting.
    kbSearchTimeoutMs: Number(overrides.kbSearchTimeoutMs ?? process.env.OPEN_SCIENCE_KB_SEARCH_TIMEOUT_MS ?? 20_000),
    // Below this many tokens across a project's documents and the library, the
    // search answers with the files to read instead of fragments (plan §3.2:
    // 150–200K; Anthropic's guidance is not to retrieve under ~200K).
    kbSmallLibraryTokens: Number(overrides.kbSmallLibraryTokens ?? process.env.OPEN_SCIENCE_KB_SMALL_LIBRARY_TOKENS ?? 150_000),
    // How often the index worker converges on the sources when nothing woke
    // it. A finished source wakes it at once; this is the safety net.
    kbIndexReconcileMs: Number(overrides.kbIndexReconcileMs ?? process.env.OPEN_SCIENCE_KB_INDEX_RECONCILE_MS ?? 60_000),
    // One embedding request of ten chunks against DashScope.
    kbEmbeddingTimeoutMs: Number(overrides.kbEmbeddingTimeoutMs ?? process.env.OPEN_SCIENCE_KB_EMBEDDING_TIMEOUT_MS ?? 30_000),
    // The model and width are the memory index's pin, so one key and one price
    // cover both and a change of either is one edit in deps-version.json.
    kbEmbeddingModel: String(depsVersions.openviking?.embedding?.model ?? ""),
    kbEmbeddingDimension: Number(depsVersions.openviking?.embedding?.dimension ?? 1024),
    kbEmbeddingApiBase: String(depsVersions.openviking?.embedding?.apiBase ?? ""),
    // How many documents one account's personal library holds. It bounds the
    // library's directory (one Markdown copy per document, which every run of
    // the account mounts), its listing and the search scope it adds to every
    // project; past it the researcher is told to remove one first.
    libraryMaxItems: Number(overrides.libraryMaxItems ?? process.env.OPEN_SCIENCE_LIBRARY_MAX_ITEMS ?? 1_000),
    // What an account's projects may hold of the library together. Each project that has a runtime gets its own real copy of the
    // entries that apply to it (`libraryService.mjs`), so the library costs the disk once per project: a project whose
    // directory does not exist yet and whose copy would pass this gets none, and its runtime starts without /workspace/library.
    libraryViewMaxBytes: Number(overrides.libraryViewMaxBytes ?? process.env.OPEN_SCIENCE_LIBRARY_VIEW_MAX_BYTES ?? 512 * 1024 * 1024),
    // --- frontier: 「前沿动态」 and the knowledge-source plugin (2026-09-22) ---
    ...frontierSettings(overrides),
    ...evidenceSettings(overrides),
    ...evidenceCitationGiftSettings(overrides),
    ...evidenceUpkeepSettings(overrides),
    ...evidenceFlywheelSettings(overrides),
    // --- sharing memory inside the platform (evidence-flywheel F17-F19, 2026-10-05) ---
    ...memorySharingSettings(overrides, overrides.frontierEnabled ?? boolEnv("OPEN_SCIENCE_FRONTIER_ENABLED", false)),
    // --- 循证 GEO and the media marketplace (2026-09-25) ---
    ...geoSettings(overrides),
    // --- 虚拟临床研究: the virtual clinical research module (2026-09-28) ---
    ...vcrSettings(overrides),
    // --- NCBI Gene Expression Omnibus: the six resource limits (2026-10-04; not 循证 GEO) ---
    ...geneExpressionSettings(overrides),
    ...reviewSettings(overrides),
    ...mediaMarketSettings(overrides),
    // --- 灵豆 settlement: EviMed Science's usage in EviMed's currency (2026-09-26) ---
    ...evimedCreditsSettings(overrides),
    ...researchBillingSettings(overrides, evimedCreditsSettings(overrides)),
    ...reviewJevSettings(overrides, { typesafe: typesafeSecret.value, dashscope: dashscopeSecret.value }),
    // The learning loop's own knobs.
    //
    // On by default since 2026-09-08, and the reason it was off is worth keeping
    // rather than deleting. It costs model calls against the same budget a
    // researcher's runs use, so it stayed off while it was a feature nobody had
    // asked for. What changed is that the loop is now the thing being measured:
    // its counters are the production distribution that the retirement window,
    // the contribution floor and the promotion thresholds are supposed to be
    // calibrated against, and every one of those numbers is a guess until a
    // deployment has run with it on. A knob that must be found and set before
    // any evidence accumulates is a knob that produces no evidence.
    //
    // What bounds it now is `learningConcurrency` alone. The off-peak window
    // and the three CNY caps were removed as defaults on 2026-09-21 (owner:
    // 「所有的时间预算和资金预算全部先取消」): the loop had never completed a
    // single lesson in production, and a loop that may only run at night
    // under a budget it shares with the researcher cannot be tested at all.
    // Both remain settable; setting `OPEN_SCIENCE_LEARNING_ENABLED=false`
    // still turns the loop off.
    // 循证进化's closed-code signal store and the code skills' executor (the module that served published tools was deleted 2026-11-09, and its switch with it).
    // Defaults live in `evolutionConfiguration.mjs`'s schema, with the reasons and the bounds; the defaults written here must equal it (`evolutionConfiguration.test.mjs` holds them equal).
    rsiOnlineConfigFile: overrides.rsiOnlineConfigFile ?? process.env.OPEN_SCIENCE_RSI_ONLINE_CONFIG_FILE ?? "",
    // How many different accounts of the operator class a lead needs before it reads as ready for the offline lab; researchers are counted on their own (1 to 5).
    evolutionOperatorSignalFloor: Number(overrides.evolutionOperatorSignalFloor ?? process.env.OPEN_SCIENCE_EVOLUTION_OPERATOR_SIGNAL_FLOOR ?? 1),
    evolutionSignalRetentionDays: Number(overrides.evolutionSignalRetentionDays ?? process.env.OPEN_SCIENCE_EVOLUTION_SIGNAL_RETENTION_DAYS ?? 180),
    evolutionRetentionBatchRows: Number(overrides.evolutionRetentionBatchRows ?? process.env.OPEN_SCIENCE_EVOLUTION_RETENTION_BATCH_ROWS ?? 5000),
    // Code execution has its own controller instance, slots and timeout (`evolutionVerificationController.mjs`): a learned method's scripts run in one disposable
    // container each, and must never share a slot, an admission lock or the sticky `blocked` latch with the document tools tenants use (S2).
    evolutionExecutionMaxConcurrency: Number(overrides.evolutionExecutionMaxConcurrency ?? process.env.OPEN_SCIENCE_EVOLUTION_EXECUTION_MAX_CONCURRENCY ?? 1),
    evolutionExecutionTimeoutMs: Number(overrides.evolutionExecutionTimeoutMs ?? process.env.OPEN_SCIENCE_EVOLUTION_EXECUTION_TIMEOUT_MS ?? 30_000),
    evolutionDependencyAllowlist: dependencyAllowlist.value,
    // File-free routines are experimental; artifact matching remains the default.
    // Later human continuations must bind a delivered version; off preserves the half-hour path.
    learningLateFollowUpEnabled: overrides.learningLateFollowUpEnabled ?? boolEnv("OPEN_SCIENCE_LEARNING_LATE_FOLLOW_UP_ENABLED", false),
    learningToolchainRoutineEnabled: overrides.learningToolchainRoutineEnabled ?? boolEnv("OPEN_SCIENCE_LEARNING_TOOLCHAIN_ROUTINE_ENABLED", false),
    learningToolchainMinSimilarity: probabilitySetting(overrides, "learningToolchainMinSimilarity", "OPEN_SCIENCE_LEARNING_TOOLCHAIN_MIN_SIMILARITY", 0.8),
    learningEnabled: overrides.learningEnabled ?? boolEnv("OPEN_SCIENCE_LEARNING_ENABLED", true),
    learningPollMs: Number(overrides.learningPollMs ?? process.env.OPEN_SCIENCE_LEARNING_POLL_MS ?? 5_000),
    learningLeaseMs: Number(overrides.learningLeaseMs ?? process.env.OPEN_SCIENCE_LEARNING_LEASE_MS ?? 900_000),
    // Two, because the learning worker shares a 15 GB machine with the
    // production control plane and every job it claims starts a container.
    learningConcurrency: Number(overrides.learningConcurrency ?? process.env.OPEN_SCIENCE_LEARNING_CONCURRENCY ?? 2),
    // An optional off-peak window, `HH:MM-HH:MM`. Empty — the default — means
    // any time: a lesson is distilled as soon as its run has finished, and the
    // consolidation after it runs within the hour. The window is an economic
    // lever (`priceUsage` halves a call off peak), not a correctness one.
    learningWindow: String(overrides.learningWindow ?? process.env.OPEN_SCIENCE_LEARNING_WINDOW ?? ""),
    // Which zone the window above is written in.
    //
    // It used to be whatever the process's clock said, and the web container
    // ships with no `TZ`: the operator wrote `22:00-09:00` meaning Beijing and
    // the loop evaluated it in UTC, arming itself for the Chinese working day
    // (2026-09-15 walk, B3). The variable existed and no compose file passed
    // it, so it never reached the container either (plan 2026-09-19 §3.3 #2).
    // Beijing by default, not `TZ`: the zone the window's numbers are written
    // in is a property of how the operator wrote them, not of the clock the
    // container happens to run — a container set to UTC would put the night
    // back in the working day. An empty value reads the process clock.
    learningWindowTimeZone: String(overrides.learningWindowTimeZone
      ?? process.env.OPEN_SCIENCE_LEARNING_WINDOW_TIMEZONE ?? "Asia/Shanghai"),
    // The learning loop's own caps, counted over `learning` spend only
    // (`boundedRunBudget.mjs`). Zero means no cap, and none is set by default:
    // the owner's ruling of 2026-09-21 (nothing is to stop the product from being
    // exercised while it is tested), restored on 2026-10-10 after the daily cap
    // had read 10 CNY since 2026-10-07. The Jev sites booked to this purpose (J1,
    // J14 and J16, `judgeSites.mjs`) draw on a cap that is set as well. A step
    // that meets one defers its job to the next window (`usage_budget_exceeded`)
    // rather than failing it.
    learningDailyLimitCny: Number(overrides.learningDailyLimitCny
      ?? process.env.OPEN_SCIENCE_LEARNING_DAILY_LIMIT_CNY ?? 0),
    learningWeeklyLimitCny: Number(overrides.learningWeeklyLimitCny
      ?? process.env.OPEN_SCIENCE_LEARNING_WEEKLY_LIMIT_CNY ?? 0),
    learningRunLimitCny: Number(overrides.learningRunLimitCny
      ?? process.env.OPEN_SCIENCE_LEARNING_RUN_LIMIT_CNY ?? 0),
    // How often the consolidation pass is queued for each researcher with a
    // method library. Hourly, and once as soon as a new method lands: it was
    // once a night inside the window, so a method learned today could not be
    // related, checked or retired until tomorrow — and in production it never
    // ran at all.
    learningConsolidationIntervalMs: Number(overrides.learningConsolidationIntervalMs
      ?? process.env.OPEN_SCIENCE_LEARNING_CONSOLIDATION_INTERVAL_MS ?? 3_600_000),
    // Report-only: when on, the hourly pass also counts the method library's broken links
    // (`methodLibraryLinkIssues`) and returns them as `linkIssues`. Enabling the check adds
    // an in-memory calculation over the existing graph and changes no method or model decision.
    linkCheckEnabled: overrides.linkCheckEnabled
      ?? boolEnv("OPEN_SCIENCE_LINK_CHECK_ENABLED", false),
    // How many answered runs may carry a learned method's card without one of them opening the method before it is stopped, with the
    // count written on it as the reason (owner ruling of 2026-10-12, live audit §4: eight cards in a run on average, one run in fifty
    // opening any). The card costs prompt room in every research run, and the harm test cannot see a method nobody opens. Restoring a
    // stopped method starts its count again. Zero never stops one for this. Stated beside the rule it feeds: `METHOD_UNUSED_RETIRE_LOADS`.
    learningUnusedRetireLoads: countSetting(overrides, "learningUnusedRetireLoads", "OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS", METHOD_UNUSED_RETIRE_LOADS),
    // Who sees the operations page.
    //
    // An id list, empty by default, no new role and no approval flow. It gates one surface — the
    // readiness board, the audit, error and security ledgers, the hosted task
    // list and the runtime controls — which a researcher was shown in full
    // until 2026-09-15 because the settings page was the deployment's console
    // and the product's settings at the same time. Gating presentation only:
    // every route behind it keeps its own authorization, so an empty list
    // removes a page from a menu, never a check from a request.
    operatorUsers: String(overrides.operatorUsers
      ?? process.env.OPEN_SCIENCE_OPERATOR_USERS ?? "")
      .split(",").map((value) => value.trim()).filter(Boolean),
    mountedMethodPromptBytes: mountedMethodPromptBytes(overrides),
    // The learned-method pyramid (plan 2026-11-04 §5.2 SkillPyramid, §5.4 defect 12), off by default for a measured comparison: an abstract
    // method's level counts the members its `derived_from` names, and the mount adds, above what it selected, the most relevant abstract
    // parent (`METHOD_MOUNT.abstractMax`, reason `abstraction`) and lists the cards abstract first. Off is the flat mount as it was.
    // P34/L4: persistent pair coverage with a provider-call allowance between DECIDE/BUILD steps; all off by default.
    // Queue screening uses .60: L4 kept recall while removing 16-38% of the old screen's candidates. New retrieval views are measured separately.
    methodConsolidationQueueEnabled: overrides.methodConsolidationQueueEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_CONSOLIDATION_QUEUE_ENABLED", false),
    methodConsolidationRecallEnabled: overrides.methodConsolidationRecallEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_CONSOLIDATION_RECALL_ENABLED", false),
    methodPendingRetirementMountEnabled: overrides.methodPendingRetirementMountEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_PENDING_RETIREMENT_MOUNT_ENABLED", false),
    methodConsolidationModelCalls: countSetting(overrides, "methodConsolidationModelCalls", "OPEN_SCIENCE_METHOD_CONSOLIDATION_MODEL_CALLS", 12),
    methodPyramidEnabled: overrides.methodPyramidEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_PYRAMID_ENABLED", false),
    // A cosine floor for the mount's similarity selection (defect 9); 0 is none, as before.
    methodMountMinSimilarity: methodMountMinSimilarity(overrides),
    // The official tier in the learning loop (§5.4 defect 14), off by default: official methods join distillation's related methods and the
    // consolidation's screen and decide as read-only documents, a person's method may depend on one (`sha256:` + its pack sha), and the mount
    // selects the tier like the person's library (closure, parent, own cap) instead of the nearest three, flat.
    methodTaskOutcomesEnabled: overrides.methodTaskOutcomesEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_TASK_OUTCOMES_ENABLED", false),
    methodFailureStreak: boundedInteger(overrides.methodFailureStreak ?? process.env.OPEN_SCIENCE_METHOD_FAILURE_STREAK, 3, 2, 20, "OPEN_SCIENCE_METHOD_FAILURE_STREAK"),
    methodOfficialRelevanceEnabled: overrides.methodOfficialRelevanceEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_OFFICIAL_RELEVANCE_ENABLED", false),
    methodOfficialInLoopEnabled: overrides.methodOfficialInLoopEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_OFFICIAL_IN_LOOP_ENABLED", false),
    // A learned method's card carries up to two quotations it rests on, two situations it is not for, and whether it was used after its last
    // change and not corrected (plan 2026-11-04 item 11), off by default; SKILL.md and the digest never change. Off, the card is two lines.
    methodCardEvidenceEnabled: overrides.methodCardEvidenceEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_CARD_EVIDENCE_ENABLED", false),
    // The training camp's lesson (plan 2026-11-04 §5.3), off by default: the distillation reads a `camp` lesson — any finished run with an outcome
    // a checker decided in code, a failure as much as a success, through excerpts of its decisive and closing steps. Only a camp driver raises
    // one, in lab accounts; NEVER set this for a deployment that serves real accounts. `learningRefusal` is not loosened either way.
    learningCampEnabled: overrides.learningCampEnabled ?? boolEnv("OPEN_SCIENCE_LEARNING_CAMP_ENABLED", false),
    // Two-stage distillation (plan 2026-11-04 §5.2, SkillPyramid's two-stage creation), off by default: a lesson is first framed (which methods on
    // file it reuses, which sub-skills are new, under the `method-frame` contract) and then each new sub-skill is written as its own method that
    // pins what it builds on. Off, a lesson is the one step it was and the skill text is byte-identical.
    methodCorrectionPrecedenceEnabled: overrides.methodCorrectionPrecedenceEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_CORRECTION_PRECEDENCE_ENABLED", false),
    methodInlineDetailEnabled: overrides.methodInlineDetailEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_INLINE_DETAIL_ENABLED", false),
    methodTwoStageDistillationEnabled: overrides.methodTwoStageDistillationEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_TWO_STAGE_DISTILLATION_ENABLED", false),
    // Short method cards with optional detail attachments; existing methods change only through ordinary revisions.
    methodConciseDistillationEnabled: overrides.methodConciseDistillationEnabled ?? boolEnv("OPEN_SCIENCE_METHOD_CONCISE_DISTILLATION_ENABLED", false),
    transcriptRetentionDays: Number(overrides.transcriptRetentionDays
      ?? process.env.OPEN_SCIENCE_TRANSCRIPT_RETENTION_DAYS ?? 90),
    // The context window the kernel is told it has.
    //
    // It was the literal 1,000,000 while a run's own budget was 400,000, and
    // the two are not independent: pressure compaction fires at
    // thresholdRatio x contextWindow, which put the trigger at 800,000 — inside
    // a window that never opens. Compaction has therefore never fired in this
    // deployment, and no measurement could have told us that apart from the
    // absence of any compaction record at all.
    //
    // Defaulting it to the run budget makes the trigger reachable (0.8 x
    // 400,000 = 320,000) without this file asserting a vendor context size it
    // has no way to verify. A deployment that knows its model's real window
    // sets it explicitly.
    runtimeContextWindow: Number(overrides.runtimeContextWindow
      ?? process.env.OPEN_SCIENCE_RUNTIME_CONTEXT_WINDOW
      ?? overrides.runMaxTokens ?? process.env.OPEN_SCIENCE_RUN_MAX_TOKENS ?? 400_000),
    // What the kernel reserves for one answer of the model, out of the context window above.
    //
    // DSH 0.2.1 compacts when the next request would pass contextWindow - maxTokens - 65,536, and its DeepSeek adapter
    // reserves 256,000 when nothing says otherwise: against the 400,000 window that left about 78,000 tokens of input, and a
    // 19-minute review run on the live check of 2026-10-28 compacted nine times, dropping the history it was reasoning
    // over (production's 34-minute run compacted too). 65,536 covers a model turn with long thinking and a long file
    // written in one call, and puts the trigger near 270,000.
    runtimeMaxOutputTokens: Number(overrides.runtimeMaxOutputTokens
      ?? process.env.OPEN_SCIENCE_RUNTIME_MAX_OUTPUT_TOKENS ?? 65_536),
    requireInbox: overrides.requireInbox ?? boolEnv("OPEN_SCIENCE_REQUIRE_INBOX", production),
    // How long a run may produce no new message and no new tool call before it
    // is treated as stalled. A ledger of start/dispatch/finish cannot tell a
    // working run from a dead one, so both used to wait out the full timeout.
    //
    // This was a poll count whose duration depended on an interval nobody
    // passed, and it worked out to two minutes. A report-tier agent is silent
    // for as long as one long model stream takes: across two production
    // evidence-synthesis runs the longest gap between steps was 138s and 113s,
    // so one run was killed mid-step and the other survived by seven seconds.
    // Fifteen minutes leaves room above the observed maximum while still
    // catching a dead runtime long before the overall timeout.
    agentRunMonitorStallMs: Number(
      overrides.agentRunMonitorStallMs ?? process.env.OPEN_SCIENCE_AGENT_RUN_MONITOR_STALL_MS ?? 900_000,
    ),
    // The subsystem's own switch, and the one an operator reaches for. The
    // three underneath it (extraction, the index provider, the learning loop)
    // are finer controls and none of them is the whole thing: extraction off
    // still serves records, an index off still recalls by term match.
    memoryEnabled: overrides.memoryEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_ENABLED", true),
    // The memory dashboard's document (memoryMap.mjs, 2026-10-12): the read-only map of what the platform remembers and knows. A view
    // over the memory store, so it follows the subsystem's switch unless its own is set; off, its routes answer 503 by name and the page hides.
    memoryMapEnabled: overrides.memoryMapEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_MAP_ENABLED",
      overrides.memoryEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_ENABLED", true)),
    // The map's topics (memoryTopics.mjs): one Flash call groups an account's memories into open-vocabulary topics. `Enabled` off
    // leaves the dashboard without topics; `DailyRuns` is the most groupings one account may have made in a day (a grouping
    // is only made when the memories changed, and a researcher's rename, merge or dismissal never costs one); `MinMemories` is how
    // few memories there must be before there is anything to group.
    memoryTopicsEnabled: overrides.memoryTopicsEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_TOPICS_ENABLED", true),
    memoryTopicsDailyRuns: (() => {
      const asked = Number(overrides.memoryTopicsDailyRuns ?? process.env.OPEN_SCIENCE_MEMORY_TOPICS_DAILY_RUNS ?? 4);
      return Number.isFinite(asked) ? Math.max(0, Math.min(48, Math.trunc(asked))) : 4;
    })(),
    memoryTopicsMinMemories: Math.max(4, Math.min(200, Math.trunc(Number(
      overrides.memoryTopicsMinMemories ?? process.env.OPEN_SCIENCE_MEMORY_TOPICS_MIN_MEMORIES ?? 12,
    )) || 12)),
    // Off by default: turning it on lets an account's API key start billed analyses on the existing runtime.
    dataAnalysisApiEnabled: overrides.dataAnalysisApiEnabled ?? boolEnv("OPEN_SCIENCE_DATA_ANALYSIS_API_ENABLED", false),
    dataAnalysisMaxDispatches: boundedInteger(overrides.dataAnalysisMaxDispatches ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_MAX_DISPATCHES, 4, 1, 32, "OPEN_SCIENCE_DATA_ANALYSIS_MAX_DISPATCHES"),
    dataAnalysisMaxInputBytes: boundedInteger(overrides.dataAnalysisMaxInputBytes ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_MAX_INPUT_BYTES, 20 * 1024 * 1024, 1024, 100 * 1024 * 1024, "OPEN_SCIENCE_DATA_ANALYSIS_MAX_INPUT_BYTES"),
    dataAnalysisMaxArtifactBytes: boundedInteger(overrides.dataAnalysisMaxArtifactBytes ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_MAX_ARTIFACT_BYTES, 50 * 1024 * 1024, 1024, 100 * 1024 * 1024, "OPEN_SCIENCE_DATA_ANALYSIS_MAX_ARTIFACT_BYTES"),
    dataAnalysisMaxSnapshotBytes: boundedInteger(overrides.dataAnalysisMaxSnapshotBytes ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_MAX_SNAPSHOT_BYTES, 200 * 1024 * 1024, 1024, 1024 * 1024 * 1024, "OPEN_SCIENCE_DATA_ANALYSIS_MAX_SNAPSHOT_BYTES"),
    dataAnalysisFetchTimeoutMs: boundedInteger(overrides.dataAnalysisFetchTimeoutMs ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_FETCH_TIMEOUT_MS, 30_000, 1000, 120_000, "OPEN_SCIENCE_DATA_ANALYSIS_FETCH_TIMEOUT_MS"),
    dataAnalysisSourcesFile: String(overrides.dataAnalysisSourcesFile ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_SOURCES_FILE ?? ""),
    // An input is held in memory three ways at once (the request body, its decoded copy, the bytes being preserved), and a key costs
    // nothing to mint, so the rate limit per key bounds nothing about memory: these two bound the inputs being handled at one time,
    // for one account and for the whole server. A refusal is 429 `analysis_input_busy`, counted on
    // `open_science_data_analysis_refusals_total{reason=input_account|input_server}`.
    dataAnalysisMaxInputsInFlightPerAccount: boundedInteger(overrides.dataAnalysisMaxInputsInFlightPerAccount ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_INPUTS_IN_FLIGHT_PER_ACCOUNT, 2, 1, 32, "OPEN_SCIENCE_DATA_ANALYSIS_INPUTS_IN_FLIGHT_PER_ACCOUNT"),
    dataAnalysisMaxInputsInFlight: boundedInteger(overrides.dataAnalysisMaxInputsInFlight ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_INPUTS_IN_FLIGHT, 6, 1, 64, "OPEN_SCIENCE_DATA_ANALYSIS_INPUTS_IN_FLIGHT"),
    // The analyses one account keeps. They are the API's own projects and do not count against the account's project ceiling, so
    // this is what bounds their storage (each may hold up to `MAX_SNAPSHOT_BYTES` of preserved bytes and its own workspace).
    // A refusal is 409 `analysis_limit_reached`, counted as `reason=analysis_limit`; deleting an analysis frees one.
    dataAnalysisMaxPerAccount: boundedInteger(overrides.dataAnalysisMaxPerAccount ?? process.env.OPEN_SCIENCE_DATA_ANALYSIS_MAX_PER_ACCOUNT, 50, 1, 1000, "OPEN_SCIENCE_DATA_ANALYSIS_MAX_PER_ACCOUNT"),
    // Off by default: turning it on publishes an account's memory to whoever
    // holds an API key. A deployment decides that, never a default.
    agentMemoryApiInternalEnabled:
      overrides.agentMemoryApiInternalEnabled ?? boolEnv("OPEN_SCIENCE_AGENT_MEMORY_API_INTERNAL_ENABLED", false),
    agentMemoryApiInternalUsers: String(overrides.agentMemoryApiInternalUsers
      ?? process.env.OPEN_SCIENCE_AGENT_MEMORY_API_INTERNAL_USERS ?? "").split(",").map(value => value.trim()).filter(Boolean),
    agentMemoryApiEnabled:
      overrides.agentMemoryApiEnabled ?? boolEnv("OPEN_SCIENCE_AGENT_MEMORY_API_ENABLED", false),
    // 「转为深度研究」 (fusion plan §9.5, researchHandoff.mjs): EviMed's shell
    // hands a quick answer's question and sources to a new research
    // conversation. Off until a deployment is fused with the shell.
    researchHandoffEnabled:
      overrides.researchHandoffEnabled ?? boolEnv("OPEN_SCIENCE_RESEARCH_HANDOFF_ENABLED", false),
    // The model calls the memory side makes on the researcher's behalf (the topic grouping, the rejection judge): they run after the
    // reply is already delivered, so a generous budget costs the user nothing. The legacy engine's extraction, which these keys
    // were named for, was deleted on 2026-10-25; the names stay because deployments set them.
    memoryExtractionTimeoutMs: Number(
      overrides.memoryExtractionTimeoutMs ?? process.env.OPEN_SCIENCE_MEMORY_EXTRACTION_TIMEOUT_MS ?? 120_000,
    ),
    // Structured judgement rather than reasoning, so the flash tier fits.
    memoryExtractionModel: String(
      overrides.memoryExtractionModel ?? process.env.OPEN_SCIENCE_MEMORY_EXTRACTION_MODEL ?? defaultDeepSeekModel,
    ),
    allowRuntimeHostNetwork:
      overrides.allowRuntimeHostNetwork ?? boolEnv("OPEN_SCIENCE_ALLOW_RUNTIME_HOST_NETWORK", false),
    allowUnsandboxedRuntime:
      overrides.allowUnsandboxedRuntime ?? boolEnv("OPEN_SCIENCE_ALLOW_UNSANDBOXED_RUNTIME", devAuth),
    allowHostShell: overrides.allowHostShell ?? boolEnv("OPEN_SCIENCE_ALLOW_HOST_SHELL", false),
    allowDirectShell: overrides.allowDirectShell ?? boolEnv("OPEN_SCIENCE_ALLOW_DIRECT_SHELL", false),
    allowPersistentApprovals:
      overrides.allowPersistentApprovals ?? boolEnv("OPEN_SCIENCE_ALLOW_PERSISTENT_APPROVALS", false),
    allowFullApproval: overrides.allowFullApproval ?? boolEnv("OPEN_SCIENCE_ALLOW_FULL_APPROVAL", false),
    approvalMode: overrides.approvalMode ?? process.env.OPEN_SCIENCE_APPROVAL_MODE ?? "approve",
    sessionCookieName: overrides.sessionCookieName ?? "os_session",
    // --- S1 (run ledger & control-plane APIs, 2026-09-18) ---
    // Per-run spend cap for interactive runs, in CNY; 0 = none. Enforceable
    // since the model gateway attributes an interactive runtime's calls to
    // the run (modelGateway.mjs `attributeRun`); bounded runtimes carry
    // their own cap in their token.
    userRunSpendLimit: Number(overrides.userRunSpendLimit ?? process.env.OPEN_SCIENCE_USER_RUN_SPEND_LIMIT ?? 0),
    // Memory recall, everywhere a run or an agent could receive a memory: the
    // block recalled at dispatch, the resident capsule profile, and the recall
    // tool and API. Off is the native control arm a memory evaluation needs
    // (principle 11) — the ablations had to flip database rows because there
    // was none. Unset follows the memory subsystem's own switch, so a
    // deployment that hid memory from its researchers does not keep feeding it
    // to their runs.
    memoryRecallEnabled: overrides.memoryRecallEnabled ?? boolEnv(
      "OPEN_SCIENCE_MEMORY_RECALL_ENABLED",
      overrides.memoryEnabled ?? boolEnv("OPEN_SCIENCE_MEMORY_ENABLED", true),
    ),
    // --- ops 0920: the routing classifier's own deadline ---
    // One classification, start to finish, on the dispatch path: every second
    // of it is the researcher waiting for a run to start. It borrowed
    // `modelGatewayTimeoutMs` — the gateway's streaming IDLE time — clamped to
    // 120 s (docs/REQUEST_PATH.md C7), so a hung provider held a dispatch for
    // two minutes. With thinking off a verdict takes a second or two; a missed
    // deadline declines with reason `timeout` and the regex net routes instead.
    llmRoutingTimeoutMs: Number(
      overrides.llmRoutingTimeoutMs ?? process.env.OPEN_SCIENCE_LLM_ROUTING_TIMEOUT_MS ?? 20_000,
    ),
    // --- im: Feishu, the channel port and the own-app reservations (2026-09-20) ---
    // The IM module (imService.mjs): scan-to-create Feishu bots, their long
    // connections, progress cards, and inbox pushes to the phone. Off by
    // default: it needs the PostgreSQL product store and a correct
    // OPEN_SCIENCE_PUBLIC_URL for the links it sends. Off, the inbox accepts
    // only in-app delivery, exactly as before the channel port existed.
    imEnabled: overrides.imEnabled ?? boolEnv("OPEN_SCIENCE_IM_ENABLED", false),
    // How often the IM worker looks for inbound messages, runs to report on and
    // pushes to send. Two seconds keeps "收到" under the three seconds a person
    // waits before re-sending, at one indexed query per table per tick.
    imPollMs: Number(overrides.imPollMs ?? process.env.OPEN_SCIENCE_IM_POLL_MS ?? 2_000),
    // A claimed inbound message, task or push is someone else's to retry after
    // this long. Dispatching a question can take a cold runtime start plus a
    // routing call, so five minutes, not seconds.
    imLeaseMs: Number(overrides.imLeaseMs ?? process.env.OPEN_SCIENCE_IM_LEASE_MS ?? 300_000),
    // The shortest gap between two updates of one task's progress card. Feishu
    // allows ten card operations a second per card, but a phone that buzzes on
    // every tool call is a phone that gets muted.
    imProgressIntervalMs: Number(
      overrides.imProgressIntervalMs ?? process.env.OPEN_SCIENCE_IM_PROGRESS_INTERVAL_MS ?? 15_000,
    ),
    // A chat keeps one conversation with the kernel while it keeps talking; a
    // message after this many quiet minutes starts a fresh one. A Feishu chat is
    // one endless thread, and carrying yesterday's 180k-token context into
    // today's unrelated question costs money and confuses the model.
    imConversationIdleMinutes: Number(
      overrides.imConversationIdleMinutes ?? process.env.OPEN_SCIENCE_IM_CONVERSATION_IDLE_MINUTES ?? 360,
    ),
    // At most this many delivered files follow a finished task into the chat
    // (each at most Feishu's 30 MB); the rest are one link away on the page.
    imMaxResultFiles: Number(overrides.imMaxResultFiles ?? process.env.OPEN_SCIENCE_IM_MAX_RESULT_FILES ?? 5),
    // --- sec2 (security review 2026-09-20): IM inbound fairness ---
    // Messages one bound chat may have handled per minute. A person types a
    // few; past this it is a flood, and each handled message is an intent call
    // (up to 30 s) and possibly a run in the worker every account shares. The
    // first message past it is answered 「消息太快了，请稍后再发」, the rest of
    // the minute dropped; counted as `inbound_rate_limited`.
    imInboundPerMinute: Number(overrides.imInboundPerMinute ?? process.env.OPEN_SCIENCE_IM_INBOUND_PER_MINUTE ?? 20),
    // The reserved channels (plan §3.6, 2026-09-19 ruling): each is an adapter
    // file that reports not-configured, and each switch defaults off. On, a
    // channel may be named in notification preferences and says by name that
    // nothing is configured behind it yet.
    channelEnabled: Object.freeze({
      "wechat-service": overrides.channelEnabled?.["wechat-service"]
        ?? boolEnv("OPEN_SCIENCE_CHANNEL_WECHAT_SERVICE_ENABLED", false),
      "wechat-clawbot": overrides.channelEnabled?.["wechat-clawbot"]
        ?? boolEnv("OPEN_SCIENCE_CHANNEL_WECHAT_CLAWBOT_ENABLED", false),
      email: overrides.channelEnabled?.email ?? boolEnv("OPEN_SCIENCE_CHANNEL_EMAIL_ENABLED", false),
      app: overrides.channelEnabled?.app ?? boolEnv("OPEN_SCIENCE_CHANNEL_APP_ENABLED", false),
      dingtalk: overrides.channelEnabled?.dingtalk ?? boolEnv("OPEN_SCIENCE_CHANNEL_DINGTALK_ENABLED", false),
      wecom: overrides.channelEnabled?.wecom ?? boolEnv("OPEN_SCIENCE_CHANNEL_WECOM_ENABLED", false),
    }),
    // Product user feedback automatic email forwarding. No recipient is built in: with none set the mail is off and the
    // feedback is still kept (B2-9); `OPEN_SCIENCE_USER_FEEDBACK_TO_EMAIL` names who receives it.
    userFeedbackEmail: Object.freeze((() => {
      const rawPort = overrides.userFeedbackEmail?.smtpPort ?? process.env.OPEN_SCIENCE_SMTP_PORT;
      const parsedPort = rawPort !== undefined && rawPort !== "" ? Number(rawPort) : Number.NaN;
      const smtpSecure = overrides.userFeedbackEmail?.smtpSecure
        ?? (process.env.OPEN_SCIENCE_SMTP_SECURE !== undefined && process.env.OPEN_SCIENCE_SMTP_SECURE !== ""
          ? boolEnv("OPEN_SCIENCE_SMTP_SECURE", true)
          : (Number.isSafeInteger(parsedPort) ? parsedPort === 465 : true));
      const smtpPort = Number.isSafeInteger(parsedPort) && parsedPort > 0 ? parsedPort : (smtpSecure ? 465 : 587);
      return {
        toEmail: String(overrides.userFeedbackEmail?.toEmail ?? process.env.OPEN_SCIENCE_USER_FEEDBACK_TO_EMAIL ?? "").trim(),
        smtpHost: String(overrides.userFeedbackEmail?.smtpHost ?? process.env.OPEN_SCIENCE_SMTP_HOST ?? "").trim(),
        smtpPort,
        smtpSecure,
        smtpUser: String(overrides.userFeedbackEmail?.smtpUser ?? process.env.OPEN_SCIENCE_SMTP_USER ?? "").trim(),
        smtpPass: String(overrides.userFeedbackEmail?.smtpPass ?? process.env.OPEN_SCIENCE_SMTP_PASS ?? ""),
        from: String(overrides.userFeedbackEmail?.from ?? process.env.OPEN_SCIENCE_SMTP_FROM ?? "").trim(),
      };
    })()),
    // Bearer device tokens for a non-browser client (the own app, reserved).
    // Off: the API accepts only the browser session cookie, as it always has,
    // and the Authorization header is never read.
    appApiEnabled: overrides.appApiEnabled ?? boolEnv("OPEN_SCIENCE_APP_API_ENABLED", false),
    // --- web reading (web stream, 2026-09-20; plan §3.5) ---
    // `web_read`, the one tool that reads any public page. Off hides the tool
    // from the runtime and refuses the gateway's web-read mode; the native
    // conversation is untouched (principle 11).
    webReadEnabled: overrides.webReadEnabled ?? boolEnv("OPEN_SCIENCE_WEB_READ_ENABLED", true),
    // DeepSeek's Fetch (deepseekTools.mjs, 2026-10-17) as web_read's second reader, with the deployment's DeepSeek key:
    // a page our own read found a challenge, an application shell, a 403/429 or out of time is asked of it once, after
    // robots.txt, the public-address pin and the size caps have run; on wherever the key is set. The result says it is
    // DeepSeek's rendition. Paid per request and metered like the search.
    webReadDeepseekFallbackEnabled: overrides.webReadDeepseekFallbackEnabled ?? boolEnv("OPEN_SCIENCE_WEB_READ_DEEPSEEK_FALLBACK_ENABLED", true),
    // Reads in flight at once, every site together. Each may hold a 16 MiB
    // body and, for HTML, a parsed DOM ten times its size; eight bound the
    // worst case on a shared host. Counted in
    // open_science_web_read_limits_total{limit="concurrency"}.
    webReadConcurrency: Math.max(1, Number(
      overrides.webReadConcurrency ?? process.env.OPEN_SCIENCE_WEB_READ_CONCURRENCY ?? 8,
    ) || 8),
    // Of those, the most one project's runtime holds at once (sixteen more of
    // its reads may wait their turn): without it one run fanning out took all
    // eight, and every other project's read waited up to a whole read's budget
    // behind it (the 2026-09-20 release's security review). Counted in
    // open_science_web_read_limits_total{limit="runtime_concurrency"}.
    webReadRuntimeConcurrency: Math.max(1, Number(
      overrides.webReadRuntimeConcurrency ?? process.env.OPEN_SCIENCE_WEB_READ_RUNTIME_CONCURRENCY ?? 3,
    ) || 3),
    // The least time between two requests to one site (a robots.txt
    // Crawl-delay stretches it): a run fanning out over a regulator's notice
    // list must not read as a flood from our address. Counted in
    // open_science_web_read_limits_total{limit="host_interval"}.
    webReadHostIntervalMs: Math.max(0, Number(
      overrides.webReadHostIntervalMs ?? process.env.OPEN_SCIENCE_WEB_READ_HOST_INTERVAL_MS ?? 1_000,
    ) || 0),
    // One whole read — robots, redirects, a render, a document parse. Clamped
    // under the kernel's tool-call ceiling like the GEO probe's: a deadline
    // the caller has already abandoned is a timeout nobody is told about.
    webReadTimeoutMs: Math.min(
      MCP_TOOL_CALL_TIMEOUT_MS - GATEWAY_RESPONSE_MARGIN_MS,
      Math.max(5_000, Number(
        overrides.webReadTimeoutMs ?? process.env.OPEN_SCIENCE_WEB_READ_TIMEOUT_MS ?? 150_000,
      ) || 150_000),
    ),
    // Tier 3: a page drawn in script opened in a browser (webRender.mjs) —
    // the deployment's own headless Chromium when `webRenderCdpUrl` names it,
    // else AgentBay's cloud browser when an AgentBay key file is named. Off,
    // or with neither, a page that needs a browser is the named error
    // `web_read_needs_browser` and the run uses another source.
    webRenderEnabled: overrides.webRenderEnabled ?? boolEnv("OPEN_SCIENCE_WEB_RENDER_ENABLED", false),
    // Interactive browser contexts are opt-in and remain separate from research runtimes.
    managedBrowserEnabled: overrides.managedBrowserEnabled ?? boolEnv("OPEN_SCIENCE_MANAGED_BROWSER_ENABLED", false),
    managedBrowserCdpUrl: String(overrides.managedBrowserCdpUrl ?? process.env.OPEN_SCIENCE_MANAGED_BROWSER_CDP_URL ?? "").trim(),
    managedBrowserMaxContexts: Number(overrides.managedBrowserMaxContexts ?? process.env.OPEN_SCIENCE_MANAGED_BROWSER_MAX_CONTEXTS ?? 4),
    managedBrowserMaxContextsPerUser: Number(overrides.managedBrowserMaxContextsPerUser ?? process.env.OPEN_SCIENCE_MANAGED_BROWSER_MAX_CONTEXTS_PER_USER ?? 2),
    // The DevTools address of the deployment's own browser (the knowledge
    // overlay's `frontier-browser`). Empty = no local browser.
    webRenderCdpUrl: String(overrides.webRenderCdpUrl ?? process.env.OPEN_SCIENCE_WEB_RENDER_CDP_URL ?? "").trim(),
    // What one render in the local browser may download, the page and all it
    // loads together (images, media and fonts are never loaded); past it the
    // render's egress is cut and the read refused as too large. A regulator's
    // notice page with its scripts is a few MiB. Counted in
    // open_science_web_render_events_total{event="byte_cap"}.
    webRenderMaxBytes: Math.max(1024 * 1024, Number(
      overrides.webRenderMaxBytes ?? process.env.OPEN_SCIENCE_WEB_RENDER_MAX_BYTES ?? 33_554_432,
    ) || 33_554_432),
    // Renders at once: each is a browser context — in the one warm AgentBay
    // session, or in the local browser the knowledge plugin also reads its
    // regulator lists through (1 GB for both). Counted in
    // open_science_web_render_events_total.
    webRenderConcurrency: Math.max(1, Number(
      overrides.webRenderConcurrency ?? process.env.OPEN_SCIENCE_WEB_RENDER_CONCURRENCY ?? 2,
    ) || 2),
    // One page's time in the browser, a JavaScript challenge solving itself
    // included (NMPA's resolves in seconds).
    webRenderTimeoutMs: Math.max(5_000, Number(
      overrides.webRenderTimeoutMs ?? process.env.OPEN_SCIENCE_WEB_RENDER_TIMEOUT_MS ?? 30_000,
    ) || 30_000),
    // How long the warm browser session outlives the last render: it saves a
    // session start per page while a run is reading, and costs AgentBay time
    // once nobody is.
    webRenderIdleReleaseMs: Math.max(10_000, Number(
      overrides.webRenderIdleReleaseMs ?? process.env.OPEN_SCIENCE_WEB_RENDER_IDLE_RELEASE_MS ?? 300_000,
    ) || 300_000),
    // Retraction and correction flags on the sources a report cites, read
    // from Crossref when its 「依据」 are opened. A notice, never a gate
    // (principle 13); off, the source cards simply carry none.
    sourceUpdatesEnabled: overrides.sourceUpdatesEnabled ?? boolEnv("OPEN_SCIENCE_SOURCE_UPDATES_ENABLED", true),
    resultsEnabled: overrides.resultsEnabled ?? boolEnv("OPEN_SCIENCE_RESULTS_ENABLED", true),
    // What a project's datasets mean (dataSemanticsService.mjs): the recorded interpretation a repeat analysis starts
    // from, the exact source versions it was read from, and the named outcomes of the data checks. The tool the two
    // data capabilities use reaches it through its own gateway; off, that tool answers `semantics_disabled` and every
    // analysis goes on from the files, as before. Needs the product ledger (Postgres).
    dataSemanticsEnabled: overrides.dataSemanticsEnabled ?? boolEnv("OPEN_SCIENCE_DATA_SEMANTICS_ENABLED", true),
    // 「知识页」 (knowledgePageService.mjs): the project's documents compiled into a linked wiki and a knowledge graph by
    // OpenViking's own Compile (the official `llm-wiki` and `knowledge-graph` skills). The switch is
    // `OPEN_SCIENCE_OV_KNOWLEDGE_ENABLED` (`ovKnowledgeEnabled` above, on when the engine is this deployment's index); the
    // self-built compiler it replaced, and its `OPEN_SCIENCE_KNOWLEDGE_PAGES_ENABLED`, were removed on 2026-10-13 without
    // ever having been switched on. What is here is when to compile: per project, driven by changes to its documents, after
    // `knowledgePagesDebounceMs` of quiet and not before `knowledgePagesMinSources` documents are readable — one by default
    // (2026-10-14: a threshold of five left a researcher with one document, and a small library, with an empty graph and a line
    // asking for four more; a gate of ours, and the account's own caps already bound the cost). The caps count what this account's compile tasks used, as the engine
    // reports it when each ends (CNY; 0 = no cap): a round is not started past them, and a task is asked to stop after
    // `knowledgePagesTaskTimeoutMs`. `knowledgeGraphEnabled` off compiles the wiki only.
    // Explicit operator opt-in: ordinary projects compile only their own inputs. With it on, the account's library root joins a
    // project's compile only while EVERY library entry applies to that project (a document can be limited to some projects,
    // 2026-10-28): the engine reads a compile root whole and holds the account's library under one root, so one entry limited
    // to other projects keeps the root out of this project's compile, and the project compiles from its own documents. Feeding
    // the entries that do apply one by one needs the engine to take a single document as a compile source, which has not been
    // probed.
    knowledgePagesIncludeLibrary: overrides.knowledgePagesIncludeLibrary ?? boolEnv("OPEN_SCIENCE_KNOWLEDGE_PAGES_INCLUDE_LIBRARY", false),
    knowledgePagesMinSources: Math.max(1, Math.min(200, Math.trunc(Number(overrides.knowledgePagesMinSources ?? process.env.OPEN_SCIENCE_KNOWLEDGE_PAGES_MIN_SOURCES ?? 1)) || 1)),
    knowledgePagesDebounceMs: Math.max(0, Math.min(86_400_000, Math.trunc(Number(overrides.knowledgePagesDebounceMs ?? process.env.OPEN_SCIENCE_KNOWLEDGE_PAGES_DEBOUNCE_MS ?? 600_000)) || 0)),
    knowledgePagesDailyLimitCny: Number(overrides.knowledgePagesDailyLimitCny ?? process.env.OPEN_SCIENCE_KNOWLEDGE_PAGES_DAILY_LIMIT_CNY ?? 10),
    knowledgePagesWeeklyLimitCny: Number(overrides.knowledgePagesWeeklyLimitCny ?? process.env.OPEN_SCIENCE_KNOWLEDGE_PAGES_WEEKLY_LIMIT_CNY ?? 40),
    knowledgePagesTaskTimeoutMs: Math.max(60_000, Math.min(7_200_000, Math.trunc(Number(overrides.knowledgePagesTaskTimeoutMs ?? process.env.OPEN_SCIENCE_KNOWLEDGE_PAGES_TASK_TIMEOUT_MS ?? 1_800_000)) || 1_800_000)),
    knowledgePagesPollMs: Math.max(100, Math.min(86_400_000, Math.trunc(Number(overrides.knowledgePagesPollMs ?? process.env.OPEN_SCIENCE_KNOWLEDGE_PAGES_POLL_MS ?? 5_000)) || 5_000)),
    knowledgePagesLeaseMs: Math.max(1_000, Math.min(3_600_000, Math.trunc(Number(overrides.knowledgePagesLeaseMs ?? process.env.OPEN_SCIENCE_KNOWLEDGE_PAGES_LEASE_MS ?? 900_000)) || 900_000)),
    // How long a compile holds its target against write-backs when nothing reads its task (knowledgeTargetLeases.mjs, E7 C-11): longer
    // than the task timeout above, so a write-back never lands while the engine may still be writing the same pages. Counted as
    // `open_science_knowledge_writeback_lease_total{outcome}`.
    knowledgeCompileLeaseMs: Math.max(60_000, Math.min(14_400_000, Math.trunc(Number(overrides.knowledgeCompileLeaseMs ?? process.env.OPEN_SCIENCE_KNOWLEDGE_COMPILE_LEASE_MS ?? 3_600_000)) || 3_600_000)),
    knowledgeGraphEnabled: overrides.knowledgeGraphEnabled ?? boolEnv("OPEN_SCIENCE_KNOWLEDGE_GRAPH_ENABLED", true),
    // How often every project's documents are compared with the engine's copies and repaired (openVikingSourceSync.mjs).
    // A change to one document is pushed at once by its own job; this is the net under that.
    knowledgeSourceSyncReconcileMs: Math.max(60_000, Math.min(86_400_000, Math.trunc(Number(overrides.knowledgeSourceSyncReconcileMs ?? process.env.OPEN_SCIENCE_KNOWLEDGE_SOURCE_SYNC_RECONCILE_MS ?? 900_000)) || 900_000)),
    // A source whose runtime replica is waiting (its project's runtime is not open) is deferred through the job ledger, not re-armed
    // (2026-12-11, E7 C-14): at most this many deferrals, the wait between them doubling from five seconds to the cap; past it the job
    // ends `product_job_deferrals_exhausted` and is counted. Defaults: 400 deferrals, one hour (about seventeen days in all).
    knowledgeSourceReplicaMaxDeferrals: Math.max(1, Math.min(10_000, Math.trunc(Number(overrides.knowledgeSourceReplicaMaxDeferrals ?? process.env.OPEN_SCIENCE_OV_SOURCE_SYNC_REPLICA_MAX_DEFERRALS ?? 400)) || 400)),
    knowledgeSourceReplicaDeferCapMs: Math.max(5_000, Math.min(86_400_000, Math.trunc(Number(overrides.knowledgeSourceReplicaDeferCapMs ?? process.env.OPEN_SCIENCE_OV_SOURCE_SYNC_REPLICA_DEFER_CAP_MS ?? 3_600_000)) || 3_600_000)),
    // The summary and key claims of each readable document, written into the memory capsule's `sources` layer
    // (libraryService.publishSourceUnderstanding). Off since 2026-10-13: cross-document knowledge now has a place a person can
    // see and edit — the compiled pages — and a hidden second channel that is recalled but cannot be read has no reason to be
    // written. Off stops new writes only: what was written stays where it is until its document goes.
    documentMemoryEnabled: overrides.documentMemoryEnabled ?? boolEnv("OPEN_SCIENCE_DOCUMENT_MEMORY_ENABLED", false),
    // Truthful capability availability (availabilityModule.mjs): the collector that joins finished runs to what they
    // used and produced. A label and never a gate, so the switch only decides whether operations are collected; with
    // it off the projection is still served from the deployment's composition and every label that needs a record
    // reads 「未验证」. The sweep is how often runs the finish hook missed (and those from before this existed) are
    // looked for.
    availabilityEnabled: overrides.availabilityEnabled ?? boolEnv("OPEN_SCIENCE_AVAILABILITY_ENABLED", true),
    availabilitySweepIntervalMs: Math.max(60_000, Math.min(86_400_000, Number(
      overrides.availabilitySweepIntervalMs ?? process.env.OPEN_SCIENCE_AVAILABILITY_SWEEP_INTERVAL_MS ?? 3_600_000,
    ) || 3_600_000)),
    resultEngineUrl: String(overrides.resultEngineUrl ?? process.env.OPEN_SCIENCE_RESULT_ENGINE_URL ?? "").trim(),
    resultEngineRequestTimeoutMs: Math.max(1000, Math.min(60000, Number(
      overrides.resultEngineRequestTimeoutMs ?? process.env.OPEN_SCIENCE_RESULT_ENGINE_REQUEST_TIMEOUT_MS ?? 15000,
    ) || 15000)),
    resultReplayTimeoutMs: Math.max(1000, Math.min(1800000, Number(
      overrides.resultReplayTimeoutMs ?? process.env.OPEN_SCIENCE_RESULT_REPLAY_TIMEOUT_MS ?? 300000,
    ) || 300000)),
    resultSnapshotMaxBytes: Math.max(1024, Math.min(256 * 1024 * 1024, Number(
      overrides.resultSnapshotMaxBytes ?? process.env.OPEN_SCIENCE_RESULT_SNAPSHOT_MAX_BYTES ?? 64 * 1024 * 1024,
    ) || 64 * 1024 * 1024)),
    resultExportMaxBytes: Math.max(1024, Math.min(256 * 1024 * 1024, Number(
      overrides.resultExportMaxBytes ?? process.env.OPEN_SCIENCE_RESULT_EXPORT_MAX_BYTES ?? 64 * 1024 * 1024,
    ) || 64 * 1024 * 1024)),
    // How many files one research package may hold. A dependency past it is a named omission in the package
    // (reason over_package_limit), not a refusal; only the selected result itself not fitting refuses.
    resultExportMaxFiles: Math.max(8, Math.min(512, Math.trunc(Number(
      overrides.resultExportMaxFiles ?? process.env.OPEN_SCIENCE_RESULT_EXPORT_MAX_FILES ?? 96,
    )) || 96)),
    // One Crossref request for twenty cited works, made while a reader waits
    // for a report's 「依据」 marks: past this the badges are simply absent.
    // Counted in open_science_source_updates_total{outcome="failed"}. Six
    // seconds since 2026-09-27: at three, a quarter timed out from Beijing
    // (sourceUpdates.mjs SOURCE_UPDATES_DEFAULT_TIMEOUT_MS).
    sourceUpdatesTimeoutMs: Math.max(500, Number(
      overrides.sourceUpdatesTimeoutMs ?? process.env.OPEN_SCIENCE_SOURCE_UPDATES_TIMEOUT_MS ?? 6_000,
    ) || 6_000),
    // --- rt: runtime UX (plan §3.1 #8, 2026-09-20) ---
    // Start the runtime of the account's most recently used project in the
    // background of a sign-in, so it is up by the time the project is opened.
    // Off costs the reader the cold start on first open and nothing else; the
    // idle reaper stops a warmed runtime nobody used, like any other.
    runtimeWarmOnSignIn: overrides.runtimeWarmOnSignIn ?? boolEnv("OPEN_SCIENCE_RUNTIME_WARM_ON_SIGN_IN", true),
    // --- X3: AgentBay client (shared by the rt and web streams; one block) ---
    // The key lives in a file only the control plane reads (agentbay/client.mjs);
    // it never reaches a runtime, a log or an error message. Empty = AgentBay off.
    agentbayApiKeyFile: String(overrides.agentbayApiKeyFile ?? process.env.OPEN_SCIENCE_AGENTBAY_API_KEY_FILE ?? "").trim(),
    // `cn-hangzhou` is AgentBay's only mainland region (2026-09); keys are
    // region-specific.
    agentbayRegion: String(overrides.agentbayRegion ?? process.env.OPEN_SCIENCE_AGENTBAY_REGION ?? "cn-hangzhou").trim(),
    // Empty = the SDK's own endpoint for the region.
    agentbayEndpoint: String(overrides.agentbayEndpoint ?? process.env.OPEN_SCIENCE_AGENTBAY_ENDPOINT ?? "").trim(),
    // --- rt: the AgentBay runtime provider (plan §3.1) ---
    runtimeProvider,
    // The activated custom image (`imgc-…`) the runtime sessions boot from;
    // empty refuses every AgentBay start by name.
    agentbayImageId: String(overrides.agentbayImageId ?? process.env.OPEN_SCIENCE_AGENTBAY_IMAGE_ID ?? "").trim(),
    // Session lifecycle, in minutes, set on every session so the console's
    // defaults (5 idle / 30 max) never apply. Idle 30 matches this control
    // plane's own reaper; the reaper, not AgentBay, decides idleness while the
    // control plane is up (it keeps the session alive), so this only releases a
    // session the control plane lost. 240 bounds a runaway session: a deep run
    // takes ~40 min.
    agentbayIdleReleaseMinutes: Number(overrides.agentbayIdleReleaseMinutes ?? process.env.OPEN_SCIENCE_AGENTBAY_IDLE_RELEASE_MINUTES ?? 30),
    agentbayMaxRuntimeMinutes: Number(overrides.agentbayMaxRuntimeMinutes ?? process.env.OPEN_SCIENCE_AGENTBAY_MAX_RUNTIME_MINUTES ?? 240),
    // An AgentBay policy id for sessions (connection rules bound in the
    // console); empty uses the API key's own policy.
    agentbayPolicyId: String(overrides.agentbayPolicyId ?? process.env.OPEN_SCIENCE_AGENTBAY_POLICY_ID ?? "").trim(),
    // The session bridge's port: AgentBay links open 30100–30199 only.
    agentbayBridgePort: Number(overrides.agentbayBridgePort ?? process.env.OPEN_SCIENCE_AGENTBAY_BRIDGE_PORT ?? 30100),
    // How the per-session bridge secret travels through AgentBay's link proxy:
    // `header` (x-evimed-bridge-secret) or `path` (a /__evimed_bridge/<secret>/
    // prefix) for a proxy that strips custom headers. The bridge accepts both;
    // the first live bring-up decides which one survives the proxy.
    agentbayBridgeSecretMode: String(overrides.agentbayBridgeSecretMode ?? process.env.OPEN_SCIENCE_AGENTBAY_BRIDGE_SECRET_MODE ?? "header").trim().toLowerCase(),
    // How often the link is proven and the session's idle timer refreshed.
    // AgentBay counts SDK calls, not link traffic, as activity; 25 s also sits
    // under any idle cut a proxy in front of a long-lived WebSocket may apply.
    agentbayHeartbeatMs: Number(overrides.agentbayHeartbeatMs ?? process.env.OPEN_SCIENCE_AGENTBAY_HEARTBEAT_MS ?? 25_000),
    // The workload token a remote runtime holds (plan §3.1 #4): renewed every
    // 300 s through the session file API, valid 900 s, so two failed renewals
    // in a row still leave a valid token. Docker keeps its 300 s in-place
    // rewrite (OPEN_SCIENCE_EVIMED_WORKLOAD_TOKEN_TTL_SECONDS).
    agentbayWorkloadTokenTtlSeconds: Number(overrides.agentbayWorkloadTokenTtlSeconds ?? process.env.OPEN_SCIENCE_AGENTBAY_WORKLOAD_TOKEN_TTL_SECONDS ?? 900),
    agentbayWorkloadTokenRefreshSeconds: Number(overrides.agentbayWorkloadTokenRefreshSeconds ?? process.env.OPEN_SCIENCE_AGENTBAY_WORKLOAD_TOKEN_REFRESH_SECONDS ?? 300),
    // Minimum Landlock enforcement a remote runtime must report (plan §3.1 #9).
    // `partial` is the stated fallback for a guest kernel between 5.13 and 6.9:
    // the per-project VM is the outer boundary and DSH's write fence the inner
    // one. No Landlock at all is never accepted: DSH's bash tool refuses to run.
    agentbaySandboxEnforcement: String(overrides.agentbaySandboxEnforcement ?? process.env.OPEN_SCIENCE_AGENTBAY_SANDBOX_ENFORCEMENT ?? "full").trim().toLowerCase(),
    // The in-image firewall that limits the runtime user to DNS and the
    // gateway domain. Required by default; false leaves AgentBay's domain
    // policy as the only egress control and records that it did.
    agentbayFirewallRequired: overrides.agentbayFirewallRequired ?? boolEnv("OPEN_SCIENCE_AGENTBAY_FIREWALL_REQUIRED", true),
    // How often a live session's workspace changes are mirrored back to the
    // host copy the UI and the ledger read (the delivery gate forces one).
    agentbaySyncIntervalMs: Number(overrides.agentbaySyncIntervalMs ?? process.env.OPEN_SCIENCE_AGENTBAY_SYNC_INTERVAL_MS ?? 15_000),
    // The largest single file carried between the host and a session; larger
    // ones stay where they are and are named in the runtime ledger.
    agentbaySyncMaxFileBytes: Number(overrides.agentbaySyncMaxFileBytes ?? process.env.OPEN_SCIENCE_AGENTBAY_SYNC_MAX_FILE_BYTES ?? 256 * 1024 * 1024),
    // Prefix of every AgentBay Context this deployment creates, so two
    // deployments on one account cannot read each other's projects.
    agentbayContextPrefix: String(overrides.agentbayContextPrefix ?? process.env.OPEN_SCIENCE_AGENTBAY_CONTEXT_PREFIX ?? "evimed").trim(),
    // The public HTTPS prefix a remote runtime reaches the gateways through
    // (plan §3.1 #5), e.g. https://evimed.example/runtime-gateway. The host
    // nginx forwards it to this process; empty keeps every gateway internal.
    runtimeGatewayPublicUrl: String(overrides.runtimeGatewayPublicUrl ?? process.env.OPEN_SCIENCE_RUNTIME_GATEWAY_PUBLIC_URL ?? "").trim(),
    // Requests per minute one runtime may make through that prefix. A deep run
    // makes ~13 model calls a minute and bursts with up to 30 children; 600
    // leaves room for both and stops a runaway loop from starving the others.
    runtimeGatewayRateLimitPerMinute: Number(overrides.runtimeGatewayRateLimitPerMinute ?? process.env.OPEN_SCIENCE_RUNTIME_GATEWAY_RATE_LIMIT_PER_MINUTE ?? 600),
    // --- rt: community client bundles in the runtime image (plan §3.9) ---
    // Selection annotation (`@changfenhuang/dsh-annotation`) and fenced
    // Mermaid rendering (`dsh-mermaid`) in the kernel's own conversation view.
    // Each is on by default and switched off deployment-wide by its own key —
    // the answer when an upgrade breaks one, rather than holding the upgrade.
    runtimeAnnotationEnabled: overrides.runtimeAnnotationEnabled ?? boolEnv("OPEN_SCIENCE_RUNTIME_ANNOTATION_ENABLED", true),
    runtimeMermaidEnabled: overrides.runtimeMermaidEnabled ?? boolEnv("OPEN_SCIENCE_RUNTIME_MERMAID_ENABLED", true),
  };
  // A wrong setting of the signal store or the code executor never stops the platform (principle 14): it is said by key (never its value) and the default is used.
  // An invalid dependency allowlist admits nothing.
  for (const issue of [...(dependencyAllowlist.issue ? [{ code: "evolution_dependency_allowlist_invalid", key: "evolutionDependencyAllowlist" }] : []), ...validateEvolutionConfiguration(config)]) {
    process.stderr.write(`evolution: ${issue.code} (${issue.key}); the default is used\n`);
    /** @type {Record<string, any>} */ (config)[issue.key] = issue.key === "evolutionDependencyAllowlist" ? [] : /** @type {Record<string, any>} */ (EVOLUTION_CONFIG_SCHEMA)[issue.key].default;
  }
  return config;
}
