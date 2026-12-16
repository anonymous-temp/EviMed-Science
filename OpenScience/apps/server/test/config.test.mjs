import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { loadConfig } from "../src/config.mjs";
import { parseByteSize } from "../src/runtimeManager.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

for (const [key, property] of [
  ["OPEN_SCIENCE_MEMORY_HISTORY_FUSION_ENABLED", "memoryHistoryFusionEnabled"],
  ["OPEN_SCIENCE_MEMORY_HISTORY_DIVERSITY_ENABLED", "memoryHistoryDiversityEnabled"],
  ["OPEN_SCIENCE_MEMORY_HISTORY_PARALLEL_ENABLED", "memoryHistoryParallelEnabled"],
  ["OPEN_SCIENCE_MEMORY_HISTORY_COMPACT_ENABLED", "memoryHistoryCompactEnabled"],
  ["OPEN_SCIENCE_MEMORY_HISTORY_WIDE_ENABLED", "memoryHistoryWideEnabled"],
  ["OPEN_SCIENCE_MEMORY_HISTORY_DEADLINE_ENABLED", "memoryHistoryDeadlineEnabled"],
  ["OPEN_SCIENCE_METHOD_OFFICIAL_RELEVANCE_ENABLED", "methodOfficialRelevanceEnabled"],
  ["OPEN_SCIENCE_METHOD_INLINE_DETAIL_ENABLED", "methodInlineDetailEnabled"],
  ["OPEN_SCIENCE_METHOD_TASK_OUTCOMES_ENABLED", "methodTaskOutcomesEnabled"],
  ['OPEN_SCIENCE_MEMORY_PEOPLE_ACROSS_PROJECTS_ENABLED', 'memoryPeopleAcrossProjectsEnabled'],
  ['OPEN_SCIENCE_MEMORY_SAFETY_NOTES_MIGRATION_ENABLED', 'memorySafetyNotesMigrationEnabled'],
  ['OPEN_SCIENCE_MEMORY_LITERAL_FALLBACK_ENABLED', 'memoryLiteralFallbackEnabled'],
  ['OPEN_SCIENCE_AGENT_MEMORY_API_INTERNAL_ENABLED', 'agentMemoryApiInternalEnabled'],
  ['OPEN_SCIENCE_MEMORY_NORMALIZE_NAMES_ENABLED', 'memoryNormalizeNamesEnabled'],
  ['OPEN_SCIENCE_MEMORY_COMMIT_VERIFICATION_ENABLED', 'memoryCommitVerificationEnabled'],
  ['OPEN_SCIENCE_MEMORY_OBSERVATION_RECALL_ENABLED', 'memoryObservationRecallEnabled'],
  ['OPEN_SCIENCE_MEMORY_OBSERVATION_INDUCTION_ENABLED', 'memoryObservationInductionEnabled'],
  ['OPEN_SCIENCE_MEMORY_PERSON_MERGE_ENABLED', 'memoryPersonMergeEnabled'],
  ['OPEN_SCIENCE_MEMORY_KEEP_UNEXPLAINED_LINES_ENABLED', 'memoryKeepUnexplainedLinesEnabled'],
  ['OPEN_SCIENCE_MEMORY_PERSON_ALIAS_HINT_ENABLED', 'memoryPersonAliasHintEnabled'],
  ['OPEN_SCIENCE_MEMORY_PROFILE_NAME_DEDUPE_ENABLED', 'memoryProfileNameDedupeEnabled'],
  ['OPEN_SCIENCE_MEMORY_PREFERENCE_RECONCILE_ENABLED', 'memoryPreferenceReconcileEnabled'],
  ['OPEN_SCIENCE_MEMORY_SHARED_CAPTURE_PROOF_ENABLED', 'memorySharedCaptureProofEnabled'],
  ['OPEN_SCIENCE_MEMORY_FORGET_REQUEST_CHECK_ENABLED', 'memoryForgetRequestCheckEnabled'],
  ['OPEN_SCIENCE_MEMORY_FORGET_TOOL_HINT_ENABLED', 'memoryForgetToolHintEnabled'],
  ['OPEN_SCIENCE_MEMORY_DEFERRED_SUMMARY_REBUILD_ENABLED', 'memoryDeferredSummaryRebuildEnabled'],
  ['OPEN_SCIENCE_MEMORY_FORGET_TARGETS_ENABLED', 'memoryForgetTargetsEnabled'],
]) test(`${key} defaults off and supports explicit override`, () => {
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot })[property], false);
    process.env[key] = 'true';
    assert.equal(loadConfig({ rootDir: repoRoot })[property], true);
    assert.equal(loadConfig({ rootDir: repoRoot, [property]: false })[property], false);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test("business request limits default on and can be explicitly disabled", () => {
  const key = "OPEN_SCIENCE_BUSINESS_RATE_LIMITS_ENABLED", saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).businessRateLimitsEnabled, true);
    process.env[key] = "false";
    assert.equal(loadConfig({ rootDir: repoRoot }).businessRateLimitsEnabled, false);
    assert.equal(loadConfig({ rootDir: repoRoot, businessRateLimitsEnabled: true }).businessRateLimitsEnabled, true);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

for (const [name, property, value, fallback] of [
  ['OPEN_SCIENCE_MEMORY_PREFERENCE_JUDGE_DAILY_CALLS', 'memoryPreferenceJudgeDailyCalls', 0, 20],
  ['OPEN_SCIENCE_METHOD_FAILURE_STREAK', 'methodFailureStreak', 2, 3],
]) test(`${name} reads the container setting and lets an explicit override win`, () => {
  const saved = process.env[name];
  try {
    process.env[name] = String(value);
    assert.equal(loadConfig({ rootDir: repoRoot })[property], value);
    assert.equal(loadConfig({ rootDir: repoRoot, [property]: fallback })[property], fallback);
  } finally { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; }
});

test('preference reconciliation judge allowance defaults to twenty and accepts an explicit bound', () => {
  assert.equal(loadConfig({ rootDir: repoRoot }).memoryPreferenceJudgeDailyCalls, 20);
  assert.equal(loadConfig({ rootDir: repoRoot, memoryPreferenceJudgeDailyCalls: 0 }).memoryPreferenceJudgeDailyCalls, 0);
});

test('internal agent-memory audience defaults empty and accepts exact account IDs and overrides', () => {
  const key = 'OPEN_SCIENCE_AGENT_MEMORY_API_INTERNAL_USERS', saved = process.env[key];
  try {
    delete process.env[key];
    assert.deepEqual(loadConfig({ rootDir: repoRoot }).agentMemoryApiInternalUsers, []);
    process.env[key] = 'account-1, account-2,,';
    assert.deepEqual(loadConfig({ rootDir: repoRoot }).agentMemoryApiInternalUsers, ['account-1', 'account-2']);
    assert.deepEqual(loadConfig({ rootDir: repoRoot, agentMemoryApiInternalUsers: [] }).agentMemoryApiInternalUsers, []);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test('standing reply instructions default off and support environment and explicit overrides', () => {
  const key = 'OPEN_SCIENCE_MEMORY_STANDING_INSTRUCTIONS_ENABLED', saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryStandingInstructionsEnabled, false);
    process.env[key] = 'true';
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryStandingInstructionsEnabled, true);
    assert.equal(loadConfig({ rootDir: repoRoot, memoryStandingInstructionsEnabled: false }).memoryStandingInstructionsEnabled, false);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test("run-ledger rotation defaults off and supports environment and explicit overrides", () => {
  const key = "OPEN_SCIENCE_AGENT_RUN_LEDGER_ROTATION_ENABLED";
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).agentRunLedgerRotationEnabled, false);
    process.env[key] = "true";
    assert.equal(loadConfig({ rootDir: repoRoot }).agentRunLedgerRotationEnabled, true);
    assert.equal(loadConfig({ rootDir: repoRoot, agentRunLedgerRotationEnabled: false }).agentRunLedgerRotationEnabled, false);
    process.env[key] = "false";
    assert.equal(loadConfig({ rootDir: repoRoot }).agentRunLedgerRotationEnabled, false);
    assert.equal(loadConfig({ rootDir: repoRoot, agentRunLedgerRotationEnabled: true }).agentRunLedgerRotationEnabled, true);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test("the pasted-instruction attribution experiment defaults off and supports environment and explicit overrides", () => {
  const key = "OPEN_SCIENCE_MEMORY_PASTED_INSTRUCTION_CHECK_ENABLED";
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryPastedInstructionCheckEnabled, false);
    process.env[key] = "true";
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryPastedInstructionCheckEnabled, true);
    assert.equal(loadConfig({ rootDir: repoRoot, memoryPastedInstructionCheckEnabled: false }).memoryPastedInstructionCheckEnabled, false);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test("source envelopes defaults off and supports environment and explicit overrides", () => {
  const key = "OPEN_SCIENCE_MEMORY_SOURCE_ENVELOPE_ENABLED";
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).memorySourceEnvelopeEnabled, false);
    process.env[key] = "true";
    assert.equal(loadConfig({ rootDir: repoRoot }).memorySourceEnvelopeEnabled, true);
    assert.equal(loadConfig({ rootDir: repoRoot, memorySourceEnvelopeEnabled: false }).memorySourceEnvelopeEnabled, false);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test("robust instruction attribution is independently default off and accepts explicit overrides", () => {
  const key = "OPEN_SCIENCE_MEMORY_PASTED_INSTRUCTION_ROBUST_ENABLED";
  const saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryPastedInstructionRobustEnabled, false);
    process.env[key] = "true";
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryPastedInstructionRobustEnabled, true);
    assert.equal(loadConfig({ rootDir: repoRoot, memoryPastedInstructionRobustEnabled: false }).memoryPastedInstructionRobustEnabled, false);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test('opening-by-use defaults off, derives today’s character size, and exposes in-process experiment overrides', () => {
  const config = loadConfig({ rootDir: repoRoot });
  assert.equal(config.memoryOpeningByUseEnabled, false);
  assert.equal(config.memoryOpeningMaxChars, 0); assert.equal(config.memoryOpeningNewFileDays, 30); assert.equal(config.memoryOpeningTopK, 5);
  const experiment = loadConfig({ rootDir: repoRoot, memoryOpeningByUseEnabled: true, memoryOpeningMaxChars: 800, memoryOpeningNewFileDays: 7, memoryOpeningTopK: 3 });
  assert.deepEqual([experiment.memoryOpeningByUseEnabled, experiment.memoryOpeningMaxChars, experiment.memoryOpeningNewFileDays, experiment.memoryOpeningTopK], [true, 800, 7, 3]);
});

test('memory search hint and opening index default off and have independent environment and plain overrides', () => {
  const names = ['OPEN_SCIENCE_MEMORY_SEARCH_HINT_ENABLED', 'OPEN_SCIENCE_MEMORY_OPENING_INDEX_ENABLED'];
  const saved = names.map(name => process.env[name]);
  try {
    for (const name of names) delete process.env[name];
    const off = loadConfig({ rootDir: repoRoot });
    assert.deepEqual([off.memorySearchHintEnabled, off.memoryOpeningIndexEnabled], [false, false]);
    process.env[names[0]] = 'true';
    const a = loadConfig({ rootDir: repoRoot });
    assert.deepEqual([a.memorySearchHintEnabled, a.memoryOpeningIndexEnabled], [true, false]);
    delete process.env[names[0]]; process.env[names[1]] = 'true';
    const b = loadConfig({ rootDir: repoRoot });
    assert.deepEqual([b.memorySearchHintEnabled, b.memoryOpeningIndexEnabled], [false, true]);
    const both = loadConfig({ rootDir: repoRoot, memorySearchHintEnabled: true, memoryOpeningIndexEnabled: true });
    assert.deepEqual([both.memorySearchHintEnabled, both.memoryOpeningIndexEnabled], [true, true]);
  } finally {
    names.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  }
});

test("review provider selects compatible defaults and refuses invalid provider/model pairs", () => {
  const config = loadConfig({ rootDir: repoRoot, reviewProvider: "deepseek", deepseekApiKey: "test-key" });
  assert.equal(config.reviewProvider, "deepseek");
  assert.equal(config.reviewModel, "deepseek-v4-pro");
  assert.equal(config.reviewApiBase, "https://api.deepseek.com");
  assert.equal(config.dashscopeApiKey, "");
  assert.throws(() => loadConfig({ rootDir: repoRoot, reviewProvider: "unknown" }), /OPEN_SCIENCE_REVIEW_PROVIDER/);
  assert.throws(() => loadConfig({ rootDir: repoRoot, reviewProvider: "deepseek", reviewModel: "qwen3.8-max-0902" }), /certified DeepSeek/);
});

async function withoutRuntimeEnvironment(run) {
  const names = ["OPEN_SCIENCE_RUNTIME_MODE", "OPEN_SCIENCE_OPENCODE_BIN"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try {
    await run();
  } finally {
    for (const name of names) {
      if (saved[name] == null) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

test("the research-database connector reads its allowlist and keyring file from the environment, and is off with neither", () => {
  const names = ["OPEN_SCIENCE_RESEARCH_DB_ALLOW", "OPEN_SCIENCE_RESEARCH_DB_KEYRING_FILE"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    const off = loadConfig({ rootDir: repoRoot });
    assert.equal(off.researchDbAllow, ""); assert.equal(off.researchDbKeyringFile, "");
    process.env.OPEN_SCIENCE_RESEARCH_DB_ALLOW = " db.example.org:5432=8.8.8.8 ";
    process.env.OPEN_SCIENCE_RESEARCH_DB_KEYRING_FILE = "/run/secrets/research-db-keyring";
    const on = loadConfig({ rootDir: repoRoot });
    assert.equal(on.researchDbAllow, "db.example.org:5432=8.8.8.8"); assert.equal(on.researchDbKeyringFile, "/run/secrets/research-db-keyring");
    const overridden = loadConfig({ rootDir: repoRoot, researchDbAllow: "other.example.org:5433=1.1.1.1", researchDbKeyringFile: "/tmp/keys" });
    assert.equal(overridden.researchDbAllow, "other.example.org:5433=1.1.1.1"); assert.equal(overridden.researchDbKeyringFile, "/tmp/keys");
  } finally {
    for (const name of names) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  }
});

test("every research-database limit has a key, a default that did not change, a range and a reason, and two that cannot both hold are refused", async () => {
  const { RESEARCH_DB_LIMIT_DEFAULTS, RESEARCH_DB_LIMIT_SPECS, researchDbLimitSettings } = await import("../src/researchDbConfig.mjs");
  // The defaults are the values the connector shipped with.
  assert.deepEqual({ ...RESEARCH_DB_LIMIT_DEFAULTS }, { rows: 20_000, columns: 64, cellBytes: 32_768, bytes: 12 * 1024 * 1024, tables: 200, slots: 4, perUser: 1,
    connections: 50, connectionMs: 30_000, readMs: 20_000, wireBytes: 24 * 1024 * 1024 });
  assert.equal(RESEARCH_DB_LIMIT_SPECS.length, 11);
  const names = RESEARCH_DB_LIMIT_SPECS.map((spec) => spec.env);
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    assert.deepEqual({ ...loadConfig({ rootDir: repoRoot }).researchDbLimits }, { ...RESEARCH_DB_LIMIT_DEFAULTS });
    for (const spec of RESEARCH_DB_LIMIT_SPECS) {
      assert.match(spec.why, /.{40}/, `${spec.env} says why it exists`);
      assert.ok(spec.env.startsWith("OPEN_SCIENCE_RESEARCH_DB_"));
      assert.ok(spec.min <= spec.fallback && spec.fallback <= spec.max, `${spec.env}'s default is inside its range`);
      // A value outside the range, or not a number, is refused by the name of its key; one inside it is taken.
      assert.throws(() => researchDbLimitSettings({ researchDbLimits: { [spec.key]: spec.max + 1 } }, {}), new RegExp(spec.env), spec.env);
      assert.throws(() => researchDbLimitSettings({ researchDbLimits: { [spec.key]: spec.min - 1 } }, {}), new RegExp(spec.env), spec.env);
      assert.throws(() => researchDbLimitSettings({}, { [spec.env]: "not a number" }), new RegExp(spec.env), spec.env);
      assert.equal(researchDbLimitSettings({}, { [spec.env]: String(spec.fallback) })[spec.key], spec.fallback);
    }
    // The config object carries them, and an override wins over the environment.
    process.env.OPEN_SCIENCE_RESEARCH_DB_MAX_ROWS = "5000";
    assert.equal(loadConfig({ rootDir: repoRoot }).researchDbLimits.rows, 5000);
    assert.equal(loadConfig({ rootDir: repoRoot, researchDbLimits: { rows: 7 } }).researchDbLimits.rows, 7);
    delete process.env.OPEN_SCIENCE_RESEARCH_DB_MAX_ROWS;
    // Limits that could not both hold are refused when the process starts, not when a snapshot meets them.
    assert.throws(() => researchDbLimitSettings({ researchDbLimits: { readMs: 28_000, connectionMs: 30_000 } }, {}), /READ_MS/);
    assert.throws(() => researchDbLimitSettings({ researchDbLimits: { bytes: 20 * 1024 * 1024, wireBytes: 20 * 1024 * 1024 } }, {}), /WIRE_BYTES/);
    assert.throws(() => researchDbLimitSettings({ researchDbLimits: { slots: 2, perUser: 3 } }, {}), /MAX_PER_USER/);
    // The operator's CA directory is read like the allowlist.
    process.env.OPEN_SCIENCE_RESEARCH_DB_CA_DIR = " /run/evimed/research-db-ca ";
    assert.equal(loadConfig({ rootDir: repoRoot }).researchDbCaDir, "/run/evimed/research-db-ca");
    delete process.env.OPEN_SCIENCE_RESEARCH_DB_CA_DIR;
    assert.equal(loadConfig({ rootDir: repoRoot }).researchDbCaDir, "");
  } finally {
    for (const name of [...names, "OPEN_SCIENCE_RESEARCH_DB_CA_DIR"]) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  }
});

test("the runtime mode defaults to a real kernel rather than a mock", async () => {
  // It used to default to "opencode" and point at a bundled binary. There is
  // one kernel now and it ships inside the runtime image, so what remains
  // worth asserting is that the default is the real thing: a default of "mock"
  // would make a deployment answer every question convincingly without ever
  // running an agent.
  await withoutRuntimeEnvironment(async () => {
    const config = loadConfig({ rootDir: repoRoot });
    assert.equal(config.runtimeMode, "kernel");
    assert.equal(config.modelGatewayTimeoutMs, 300_000);
  });
});

test("the mounted-method prompt budget has a key, a default and a bound", () => {
  assert.equal(loadConfig({ rootDir: repoRoot }).mountedMethodPromptBytes, 32 * 1024);
  assert.equal(loadConfig({ rootDir: repoRoot, mountedMethodPromptBytes: "65536" }).mountedMethodPromptBytes, 65_536);
  for (const value of ["0", "4095", "262145", "32k"]) {
    assert.throws(() => loadConfig({ rootDir: repoRoot, mountedMethodPromptBytes: value }), /OPEN_SCIENCE_MOUNTED_METHOD_PROMPT_BYTES/);
  }
});

test("the three VCR limits the code reads have keys, defaults and bounds", () => {
  // They were read (vcrComposition/vcrGateway, vcrService.minCell, vcrJobs) but never defined, so the
  // variables reached nothing: the registry deadline was always 20 s and the floor could not be raised.
  const base = loadConfig({ rootDir: repoRoot });
  assert.equal(base.vcrRegistryTimeoutMs, 20_000);
  assert.equal(base.vcrMinCellSize, 10);
  assert.equal(base.vcrDerivedTableMaxBytes, 256 * 1024 * 1024);
  const set = loadConfig({ rootDir: repoRoot, vcrRegistryTimeoutMs: "45000", vcrMinCellSize: "20", vcrDerivedTableMaxBytes: String(64 * 1024 * 1024) });
  assert.deepEqual([set.vcrRegistryTimeoutMs, set.vcrMinCellSize, set.vcrDerivedTableMaxBytes], [45_000, 20, 64 * 1024 * 1024]);
  assert.throws(() => loadConfig({ rootDir: repoRoot, vcrMinCellSize: "5" }), /OPEN_SCIENCE_VCR_MIN_CELL_SIZE/, "a deployment may raise the floor, never lower it");
  assert.throws(() => loadConfig({ rootDir: repoRoot, vcrRegistryTimeoutMs: "1000" }), /OPEN_SCIENCE_VCR_REGISTRY_TIMEOUT_MS/);
});

test("the deployment's provider agreements are on unless the deployment says otherwise, and name their reference", () => {
  // 2026-10-10 owner ruling: the agreements with the model providers are the cloud permission. On by default;
  // the off switch and the reference an audit row names must be reachable from the environment.
  const base = loadConfig({ rootDir: repoRoot });
  assert.equal(base.vcrProviderAgreements, true);
  assert.equal(base.vcrProviderAgreementReference, "");
  assert.equal(loadConfig({ rootDir: repoRoot, vcrProviderAgreements: false }).vcrProviderAgreements, false);
  const previous = { agreements: process.env.OPEN_SCIENCE_VCR_PROVIDER_AGREEMENTS, reference: process.env.OPEN_SCIENCE_VCR_PROVIDER_AGREEMENT_REFERENCE };
  try {
    process.env.OPEN_SCIENCE_VCR_PROVIDER_AGREEMENTS = "false";
    process.env.OPEN_SCIENCE_VCR_PROVIDER_AGREEMENT_REFERENCE = `  Agreement 2026-017 ${"x".repeat(600)}`;
    const set = loadConfig({ rootDir: repoRoot });
    assert.equal(set.vcrProviderAgreements, false);
    assert.equal(set.vcrProviderAgreementReference.length, 500, "bounded like every reference the record holds");
    assert.ok(set.vcrProviderAgreementReference.startsWith("Agreement 2026-017"));
  } finally {
    for (const [key, value] of [["OPEN_SCIENCE_VCR_PROVIDER_AGREEMENTS", previous.agreements], ["OPEN_SCIENCE_VCR_PROVIDER_AGREEMENT_REFERENCE", previous.reference]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("the number of candidate trials a study holds has a key, a default and bounds", () => {
  // 「给患者找试验」: each candidate costs an evaluation for every patient the study judges against it.
  // The registry search for a patient (M1) and the length past which a record is read through the passages that bear on a criterion (M4).
  assert.deepEqual([loadConfig({ rootDir: repoRoot }).vcrCandidateSearchMax, loadConfig({ rootDir: repoRoot }).vcrPassagesMinChars], [20, 40_000]);
  assert.equal(loadConfig({ rootDir: repoRoot }).vcrRunAdoptionWaitMs, 20_000);
  assert.deepEqual([loadConfig({ rootDir: repoRoot, vcrCandidateSearchMax: "30", vcrPassagesMinChars: "60000" }).vcrCandidateSearchMax,
    loadConfig({ rootDir: repoRoot, vcrCandidateSearchMax: "30", vcrPassagesMinChars: "60000" }).vcrPassagesMinChars], [30, 60_000]);
  for (const [key, value, name] of [["vcrCandidateSearchMax", "4", "OPEN_SCIENCE_VCR_CANDIDATE_SEARCH_MAX"], ["vcrCandidateSearchMax", "51", "OPEN_SCIENCE_VCR_CANDIDATE_SEARCH_MAX"],
    ["vcrPassagesMinChars", "1000", "OPEN_SCIENCE_VCR_PASSAGES_MIN_CHARS"], ["vcrPassagesMinChars", "2000000", "OPEN_SCIENCE_VCR_PASSAGES_MIN_CHARS"]]) {
    assert.throws(() => loadConfig({ rootDir: repoRoot, [key]: value }), new RegExp(name));
  }
});

test("the registry watch and the ChiCTR page reader are on, bounded, and each limit has a name", () => {
  const config = loadConfig({ rootDir: repoRoot });
  assert.deepEqual([config.vcrRegistryWatchEnabled, config.vcrRegistryWatchBatch, config.vcrRegistryWatchHours, config.vcrRegistryWatchRetryHours, config.vcrRegistryWatchReadTimeoutMs], [true, 20, 168, 6, 60_000]);
  assert.deepEqual([config.vcrRegistryPagesEnabled, config.vcrRegistryPageDays, config.vcrRegistryPageFailureHours, config.vcrRegistryPageTimeoutMs], [true, 7, 6, 45_000]);
  const set = loadConfig({ rootDir: repoRoot, vcrRegistryWatchEnabled: false, vcrRegistryWatchBatch: "200", vcrRegistryWatchHours: "1", vcrRegistryPagesEnabled: false, vcrRegistryPageDays: "365" });
  assert.deepEqual([set.vcrRegistryWatchEnabled, set.vcrRegistryWatchBatch, set.vcrRegistryWatchHours, set.vcrRegistryPagesEnabled, set.vcrRegistryPageDays], [false, 200, 1, false, 365]);
  for (const [bad, name] of [[{ vcrRegistryWatchBatch: "0" }, "OPEN_SCIENCE_VCR_REGISTRY_WATCH_BATCH"], [{ vcrRegistryWatchBatch: "201" }, "OPEN_SCIENCE_VCR_REGISTRY_WATCH_BATCH"],
    [{ vcrRegistryWatchHours: "0" }, "OPEN_SCIENCE_VCR_REGISTRY_WATCH_HOURS"], [{ vcrRegistryWatchRetryHours: "169" }, "OPEN_SCIENCE_VCR_REGISTRY_WATCH_RETRY_HOURS"],
    [{ vcrRegistryWatchReadTimeoutMs: "1000" }, "OPEN_SCIENCE_VCR_REGISTRY_WATCH_READ_TIMEOUT_MS"], [{ vcrRegistryPageDays: "0" }, "OPEN_SCIENCE_VCR_REGISTRY_PAGE_DAYS"],
    [{ vcrRegistryPageFailureHours: "0" }, "OPEN_SCIENCE_VCR_REGISTRY_PAGE_FAILURE_HOURS"], [{ vcrRegistryPageTimeoutMs: "151000" }, "OPEN_SCIENCE_VCR_REGISTRY_PAGE_TIMEOUT_MS"]]) {
    assert.throws(() => loadConfig({ rootDir: repoRoot, ...bad }), new RegExp(name), JSON.stringify(bad));
  }
});

test("batch matching has a bound on one table-code call and on judging", () => {
  const config = loadConfig({ rootDir: repoRoot });
  assert.deepEqual([config.vcrMatchExtractTimeoutMs], [90_000]);
  assert.deepEqual([config.vcrMatchJudgeTopK, config.vcrMatchJudgeThinking, config.vcrMatchJudgeOutputTokens], [20, "off", 32_000]);
  const judged = loadConfig({ rootDir: repoRoot, vcrMatchJudgeTopK: "all", vcrMatchJudgeThinking: "off", vcrMatchJudgeOutputTokens: "2000" });
  assert.deepEqual([judged.vcrMatchJudgeTopK, judged.vcrMatchJudgeThinking, judged.vcrMatchJudgeOutputTokens], ["all", "off", 2_000]);
  assert.equal(loadConfig({ rootDir: repoRoot, vcrMatchJudgeTopK: "0" }).vcrMatchJudgeTopK, 0);
  for (const bad of [{ vcrMatchJudgeTopK: "some" }, { vcrMatchJudgeTopK: "501" }, { vcrMatchJudgeThinking: "low" }, { vcrMatchJudgeOutputTokens: "1000" }]) {
    assert.throws(() => loadConfig({ rootDir: repoRoot, ...bad }), /OPEN_SCIENCE_VCR_MATCH_JUDGE_/, JSON.stringify(bad));
  }
  assert.equal(loadConfig({ rootDir: repoRoot, vcrMatchExtractTimeoutMs: "20000" }).vcrMatchExtractTimeoutMs, 20_000);
  assert.throws(() => loadConfig({ rootDir: repoRoot, vcrMatchExtractTimeoutMs: "5000" }), /OPEN_SCIENCE_VCR_MATCH_EXTRACT_TIMEOUT_MS/);
});

test("memory extraction is given longer than one extraction actually takes", () => {
  // Measured against deepseek-v4-pro, one extraction request takes 40-46s. At
  // the previous 30s budget every request aborted, so the store only ever held
  // raw run summaries and never a single extracted memory. The failure was
  // silent because an aborted extraction and an empty one both reported zero.
  const config = loadConfig({ rootDir: repoRoot });
  assert.ok(
    config.memoryExtractionTimeoutMs >= 60_000,
    `memory extraction budget ${config.memoryExtractionTimeoutMs}ms is below one measured request`,
  );
});

// What the deployment's own files hand the process, held against the code.
//
// A `${VAR:-fallback}` in a compose file and a line in .env.example are second
// copies of a default, and a default raised in config.mjs after an incident
// reads as fixed while the container keeps the old number. Three were found on
// production on one day (2026-09-19): the extraction timeout (30 s against
// 120 s), the runtime pids limit (256 against 1024) and its memory (4g against
// 8g) — each raised in code because runs died at the old value, each still in
// force because the compose copy won.
//
// Every value is evaluated through loadConfig itself, in the environment a
// hosted container has, so what is compared is what the process ends up with:
// an empty `${KEY:-}`, a clamp and a derived default all included. A variable
// with no row must leave the whole configuration exactly as the code's default
// leaves it. A row relaxes that for one variable, one way, and says why:
//   gte         a ceiling on legitimate work: less kills or refuses it, more only waits
//   lte         a lifetime or a staleness bound: shorter is stricter, longer is laxer
//   eq          policy the code owns, where neither direction is safer
//   deployment  the value belongs to the deployment; the word says what it is
const HOSTED_ENV = Object.freeze({ NODE_ENV: "production", OPEN_SCIENCE_AUTH_MODE: "local" });
const UNDER_THE_TOOL_CALL_CEILING = "the kernel abandons an MCP call at 180 s; a longer deadline means the gateway's own error never arrives";
const ON_THE_DISPATCH_PATH = "recall runs before a run starts; longer holds every dispatch while the index is down";
const FALLBACK_RULES = {
  // Explicit operator endpoint enables only the receipt/controller release-gate profile.
  OPEN_SCIENCE_RELEASE_GATE_MODEL_GATEWAY_INTERNAL_URL: ["deployment", "url"],
  // EviMed's optional authentication overlay chooses the deployed account service and
  // its existing session cookie. These are deployment identities, not global defaults.
  OPEN_SCIENCE_EVIMED_ACCOUNT_API_BASE_URL: ["deployment", "url"],
  OPEN_SCIENCE_EVIMED_USER_INTROSPECT_URL: ["deployment", "url"],
  OPEN_SCIENCE_EVIMED_CREDENTIAL_COOKIE_NAME: ["deployment", "cookie name"],
  OPEN_SCIENCE_RUNTIME_PIDS_LIMIT: ["gte", "runtimePidsLimit", "256 killed three runs with fork(): EAGAIN"],
  OPEN_SCIENCE_RUNTIME_MEMORY_LIMIT: ["gte", "runtimeMemoryLimit", "4g OOM-killed the kernel on 2026-08-26"],
  OPEN_SCIENCE_MEMORY_EXTRACTION_TIMEOUT_MS: ["gte", "memoryExtractionTimeoutMs", "30 s aborted a deep run's extraction on 2026-09-19"],
  OPEN_SCIENCE_MODEL_GATEWAY_TIMEOUT_MS: ["gte", "modelGatewayTimeoutMs", "an idle deadline per streamed chunk; shorter cut reasoning turns off mid-answer"],
  OPEN_SCIENCE_COMMAND_TIMEOUT_MS: ["gte", "commandTimeoutMs", "a queued command's ceiling"],
  OPEN_SCIENCE_RUNTIME_PROXY_CONNECT_TIMEOUT_MS: ["gte", "runtimeProxyConnectTimeoutMs", "compose waits 90 s: a slow container is waited for, not failed"],
  OPEN_SCIENCE_RUNTIME_PROXY_REQUEST_TIMEOUT_MS: ["gte", "runtimeProxyRequestTimeoutMs", "a proxied kernel request's ceiling"],
  OPEN_SCIENCE_RUNTIME_CONTROLLER_TIMEOUT_MS: ["gte", "runtimeControllerTimeoutMs", "compose gives a container start 30 s"],
  OPEN_SCIENCE_RUNTIME_PRE_STOP_TRANSCRIPT_TIMEOUT_MS: ["gte", "runtimePreStopTranscriptTimeoutMs", "shorter loses a stopping run's history"],
  OPEN_SCIENCE_OIDC_TIMEOUT_MS: ["gte", "oidcTimeoutMs", "an identity provider's round trip"],
  OPEN_SCIENCE_MODEL_GATEWAY_MAX_RESPONSE_BYTES: ["gte", "modelGatewayMaxResponseBytes", "a smaller cap refuses a finished answer"],
  OPEN_SCIENCE_PUBLIC_SOURCE_GATEWAY_MAX_RESPONSE_BYTES: ["gte", "publicSourceGatewayMaxResponseBytes", "a smaller cap refuses a full text"],
  OPEN_SCIENCE_OPENLIST_MAX_DOWNLOAD_BYTES: ["gte", "openListMaxDownloadBytes", "a smaller cap refuses a document import"],
  OPEN_SCIENCE_PUBLIC_SOURCE_GATEWAY_TIMEOUT_MS: ["eq", "publicSourceGatewayTimeoutMs", UNDER_THE_TOOL_CALL_CEILING],
  OPEN_SCIENCE_WEB_SEARCH_TIMEOUT_MS: ["eq", "webSearchTimeoutMs", UNDER_THE_TOOL_CALL_CEILING],
  OPEN_SCIENCE_GEO_PROBE_TIMEOUT_MS: ["eq", "geoProbeTimeoutMs", "clamped under the tool-call ceiling; the 360000 compose said was never honoured"],
  OPEN_SCIENCE_OPENVIKING_REQUEST_TIMEOUT_MS: ["eq", "openVikingRequestTimeoutMs", ON_THE_DISPATCH_PATH],
  OPEN_SCIENCE_MEMORY_RERANK_TIMEOUT_MS: ["eq", "memoryRerankTimeoutMs", ON_THE_DISPATCH_PATH],
  OPEN_SCIENCE_MEMORY_RECALL_DECISION_TIMEOUT_MS: ["eq", "memoryRecallDecisionTimeoutMs", ON_THE_DISPATCH_PATH],
  OPEN_SCIENCE_LLM_ROUTING_TIMEOUT_MS: ["eq", "llmRoutingTimeoutMs", "classification runs before a run starts; longer holds the dispatch while the provider hangs"],
  // Quotas: what one account may store, send or read. Higher is laxer, lower
  // refuses real use; the number is a product decision either way.
  OPEN_SCIENCE_MAX_PROJECT_BYTES: ["eq", "maxProjectBytes", "quota"],
  OPEN_SCIENCE_MAX_FILE_BYTES: ["eq", "maxFileBytes", "quota"],
  OPEN_SCIENCE_MAX_JSON_BYTES: ["eq", "maxJsonBytes", "quota, and the controller must agree with the web API"],
  OPEN_SCIENCE_MAX_ARCHIVE_BYTES: ["eq", "maxArchiveBytes", "quota"],
  OPEN_SCIENCE_MAX_ARCHIVE_ENTRIES: ["eq", "maxArchiveEntries", "quota"],
  OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES: ["eq", "maxWorkspaceScanEntries", "scan bound"],
  OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES: ["eq", "maxProjectUsageScanEntries", "scan bound"],
  OPEN_SCIENCE_MAX_LOG_READ_BYTES: ["eq", "maxLogReadBytes", "read bound"],
  OPEN_SCIENCE_MAX_LOG_FILE_BYTES: ["eq", "maxLogFileBytes", "rotation bound"],
  OPEN_SCIENCE_MAX_PROJECTS_PER_USER: ["eq", "maxProjectsPerUser", "quota"],
  OPEN_SCIENCE_MODEL_GATEWAY_MAX_BODY_BYTES: ["eq", "modelGatewayMaxBodyBytes", "the compaction guard is a share of it, in both containers; attached images travel inside it"],
  OPEN_SCIENCE_RATE_LIMIT_WINDOW_MS: ["eq", "rateLimitWindowMs", "rate limit"],
  OPEN_SCIENCE_RATE_LIMIT_MAX_REQUESTS: ["eq", "rateLimitMaxRequests", "rate limit"],
  OPEN_SCIENCE_AUTH_RATE_LIMIT_WINDOW_MS: ["eq", "authRateLimitWindowMs", "rate limit"],
  OPEN_SCIENCE_AUTH_RATE_LIMIT_MAX_REQUESTS: ["eq", "authRateLimitMaxRequests", "rate limit"],
  OPEN_SCIENCE_COMMAND_RATE_LIMIT_WINDOW_MS: ["eq", "commandRateLimitWindowMs", "rate limit"],
  OPEN_SCIENCE_COMMAND_RATE_LIMIT_MAX_REQUESTS: ["eq", "commandRateLimitMaxRequests", "rate limit"],
  // sec2 (2026-09-20): IM inbound fairness.
  OPEN_SCIENCE_IM_INBOUND_PER_MINUTE: ["eq", "imInboundPerMinute", "rate limit"],
  // Capacity on a host shared with other products: more for one tenant is
  // less for the rest, so neither direction is the safe one.
  OPEN_SCIENCE_RUNTIME_CPU_LIMIT: ["eq", "runtimeCpuLimit", "capacity"],
  OPEN_SCIENCE_RUNTIME_TMPFS: ["eq", "runtimeTmpfs", "mount options, compared whole"],
  OPEN_SCIENCE_MAX_CONCURRENT_COMMANDS: ["eq", "maxConcurrentCommands", "capacity"],
  OPEN_SCIENCE_MAX_CONCURRENT_TASKS: ["eq", "maxConcurrentTasks", "capacity"],
  OPEN_SCIENCE_MAX_CONCURRENT_TASKS_PER_PROJECT: ["eq", "maxConcurrentTasksPerProject", "capacity"],
  OPEN_SCIENCE_MAX_QUEUED_TASKS: ["eq", "maxQueuedTasks", "capacity"],
  OPEN_SCIENCE_MAX_QUEUED_TASKS_PER_PROJECT: ["eq", "maxQueuedTasksPerProject", "capacity"],
  OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS: ["eq", "maxRuntimeProxyConnections", "capacity"],
  OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS_PER_PROJECT: ["eq", "maxRuntimeProxyConnectionsPerProject", "capacity"],
  OPEN_SCIENCE_MAX_RUNNING_RUNTIMES: ["eq", "maxRunningRuntimes", "capacity; the web API and the controller compare it"],
  OPEN_SCIENCE_MAX_RUNNING_RUNTIMES_PER_USER: ["eq", "maxRunningRuntimesPerUser", "capacity; the web API and the controller compare it"],
  OPEN_SCIENCE_LEARNING_CONCURRENCY: ["eq", "learningConcurrency", "capacity"],
  // Budgets: money and prompt space. A limit nobody chose fires at the worst moment.
  OPEN_SCIENCE_USER_DAILY_SPEND_LIMIT: ["eq", "userDailySpendLimit", "budget"],
  OPEN_SCIENCE_USER_WEEKLY_SPEND_LIMIT: ["eq", "userWeeklySpendLimit", "budget"],
  OPEN_SCIENCE_USER_RUN_SPEND_LIMIT: ["eq", "userRunSpendLimit", "budget"],
  OPEN_SCIENCE_GATE_REPAIR_ROUNDS: ["eq", "gateRepairRounds", "0 since the 2026-09-17 ruling"],
  OPEN_SCIENCE_LLM_ROUTING_CONFIDENCE_THRESHOLD: ["eq", "llmRoutingConfidenceThreshold", "classifier policy"],
  // Cadences: how often and how long a worker holds work.
  OPEN_SCIENCE_RUNTIME_CONTROLLER_POLL_MS: ["eq", "runtimeControllerPollMs", "cadence"],
  OPEN_SCIENCE_RUNTIME_QUOTA_CHECK_INTERVAL_MS: ["eq", "runtimeQuotaCheckIntervalMs", "cadence"],
  OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS: ["eq", "runtimeIdleTimeoutMs", "how long an idle runtime stays warm; two hours is product policy (2026-12-10)"],
  OPEN_SCIENCE_RUNTIME_IDLE_YIELD_AFTER_MS: ["eq", "runtimeIdleYieldAfterMs", "when an idle runtime gives way to another researcher's start"],
  OPEN_SCIENCE_RUNTIME_START_WAIT_MS: ["eq", "runtimeStartWaitMs", "how long a run's dispatch waits for a free runtime slot"],
  OPEN_SCIENCE_RUNTIME_CLEANUP_RETRY_MS: ["eq", "runtimeCleanupRetryMs", "first pause before an unconfirmed container removal is retried"],
  OPEN_SCIENCE_RUNTIME_CLEANUP_RETRY_MAX_MS: ["eq", "runtimeCleanupRetryMaxMs", "ceiling of that pause as it doubles"],
  OPEN_SCIENCE_BACKUP_INTERVAL_SECONDS: ["eq", "backupIntervalSeconds", "cadence"],
  OPEN_SCIENCE_BACKUP_HEALTH_GRACE_SECONDS: ["eq", "backupHealthGraceSeconds", "alert grace"],
  OPEN_SCIENCE_SESSION_TTL_MS: ["lte", "sessionTtlMs", "a login's lifetime"],
  OPEN_SCIENCE_OIDC_FLOW_TTL_MS: ["lte", "oidcFlowTtlMs", "a sign-in flow's lifetime"],
  OPEN_SCIENCE_RUNTIME_UI_FRAME_TTL_MS: ["lte", "runtimeUiFrameTtlMs", "compose makes a frame ticket thirty minutes; the frame renews it at half of what is left"],
  OPEN_SCIENCE_DEEPSEEK_RELEASE_RECEIPT_MAX_AGE_MS: ["lte", "deepseekReleaseReceiptMaxAgeMs", "staleness bound"],
  OPEN_SCIENCE_POSTGRES_BACKUP_MAX_AGE_SECONDS: ["lte", "postgresBackupMaxAgeSeconds", "staleness bound"],
  // A feature module the hosted deployment turns on (the IM module, 2026-09-20):
  // off is the code's default because it needs a public URL and PostgreSQL.
  OPEN_SCIENCE_IM_ENABLED: ["deployment", "switch"],
  // docker-compose.api-only.yml (2026-09-27): the memory capsule service alone.
  // It turns on the one API it exists for and off the workers and warm-ups
  // that would start runs in a runtime this shape does not have.
  OPEN_SCIENCE_AGENT_MEMORY_API_ENABLED: ["deployment", "switch"],
  // The API-only (CDSS) stack has no web app and no person to share with: sharing stays off there while the hosted default is on.
  OPEN_SCIENCE_CAPSULE_SHARE_ENABLED: ["deployment", "switch"],
  // The official starter packs are published for the web app's people; the API-only stack serves an institution's subjects and publishes none.
  OPEN_SCIENCE_OFFICIAL_PACKS_ENABLED: ["deployment", "switch"],
  OPEN_SCIENCE_LEARNING_ENABLED: ["deployment", "switch"],
  OPEN_SCIENCE_RUNTIME_WARM_ON_SIGN_IN: ["deployment", "switch"],
  OPEN_SCIENCE_PUBLIC_URL: ["deployment", "url"],
  OPEN_SCIENCE_OPENVIKING_URL: ["deployment", "url"],
  // docker-compose.knowledge.yml points the control plane at the plugin's
  // compose service; the code's default is no plugin.
  OPEN_SCIENCE_KNOWLEDGE_PLUGIN_URL: ["deployment", "url"],
  // ...and web reading at the plugin's browser; the code's default is no
  // local browser.
  OPEN_SCIENCE_WEB_RENDER_CDP_URL: ["deployment", "url"],
  // The optional interactive browser overlay names its own isolated service.
  OPEN_SCIENCE_MANAGED_BROWSER_CDP_URL: ["deployment", "url"],
  OPEN_SCIENCE_MANAGED_BROWSER_MAX_CONTEXTS: ["eq", "managedBrowserMaxContexts", "browser capacity"],
  OPEN_SCIENCE_MANAGED_BROWSER_MAX_CONTEXTS_PER_USER: ["eq", "managedBrowserMaxContextsPerUser", "browser capacity"],
  EVIMED_PHARMACY_REFERENCE_SEARCH_URL: ["deployment", "url"],
  EVIMED_TERMINOLOGY_SEARCH_URL: ["deployment", "url"],
  EVIMED_ADR_CASE_QUERY_URL: ["deployment", "url"],
  EVIMED_ADR_SIGNAL_ANALYSIS_URL: ["deployment", "url"],
  EVIMED_OFFLABEL_EVIDENCE_PACKET_URL: ["deployment", "url"],
  EVIMED_COMPREHENSIVE_DRUG_EVALUATION_URL: ["deployment", "url"],
  EVIMED_DRUG_SELECTION_EVALUATION_URL: ["deployment", "url"],
  EVIMED_META_ANALYSIS_URL: ["deployment", "url"],
  EVIMED_MR_ANALYSIS_URL: ["deployment", "url"],
  EVIMED_BIBLIOMETRIC_ANALYSIS_URL: ["deployment", "url"],
  EVIMED_RESEARCH_TOPIC_SELECTION_URL: ["deployment", "url"],
  EVIMED_PEER_REVIEW_URL: ["deployment", "url"],
  EVIMED_DRUG_SAFETY_ANALYSIS_URL: ["deployment", "url"],
  OPEN_SCIENCE_MEMORY_INDEX_PROVIDER: ["deployment", "provider"],
  OPEN_SCIENCE_DEEPSEEK_PROVIDER_ENABLED: ["deployment", "provider"],
  OPEN_SCIENCE_RUNTIME_SANDBOX_MODE: ["deployment", "sandbox"],
  OPEN_SCIENCE_RUNTIME_DATA_VOLUME: ["deployment", "volume"],
  OPEN_SCIENCE_RUNTIME_NETWORK_MODE: ["deployment", "network"],
  OPEN_SCIENCE_RUNTIME_INTERNAL_NETWORK_NAME: ["deployment", "network"],
  OPEN_SCIENCE_RUNTIME_UI_PORT: ["deployment", "port"],
  OPEN_SCIENCE_TRUST_PROXY: ["deployment", "proxy"],
  OPEN_SCIENCE_REQUIRE_ALL_SPECIALIST_ADAPTERS: ["deployment", "requirement"],
  OPEN_SCIENCE_BACKUP_MODE: ["deployment", "mode"],
  OPEN_SCIENCE_BACKUP_RETENTION_DAYS: ["deployment", "retention"],
  OPEN_SCIENCE_BACKUP_DIR: ["deployment", "path"],
  OPEN_SCIENCE_BACKUP_STATE_FILE: ["deployment", "path"],
  OPEN_SCIENCE_DEEPSEEK_RELEASE_RECEIPT_FILE: ["deployment", "path"],
  OPEN_SCIENCE_BOOTSTRAP_USER: ["deployment", "identity"],
  OPEN_SCIENCE_RELEASE_ID: ["deployment", "release"],
  OPEN_SCIENCE_SOURCE_REVISION: ["deployment", "release"],
  OPEN_SCIENCE_BUILD_CREATED: ["deployment", "release"],
  OPEN_SCIENCE_DEEPSEEK_RELEASE_RECEIPT_ID: ["deployment", "release"],
  OPEN_SCIENCE_DEEPSEEK_CONFIG_REVISION: ["deployment", "release"],
  OPEN_SCIENCE_OPERATOR_METRICS_TOKEN: ["deployment", "credential"],
  OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE: ["deployment", "credential"],
  OPEN_SCIENCE_BACKUP_PASSPHRASE_FILE: ["deployment", "credential"],
  OPEN_SCIENCE_DEEPSEEK_API_KEY_FILE: ["deployment", "credential"],
  OPEN_SCIENCE_EVIMED_API_KEY_FILE: ["deployment", "credential"],
  OPEN_SCIENCE_MATERIALS_PROJECT_API_KEY_FILE: ["deployment", "credential"],
  OPEN_SCIENCE_GEO_SOCIAL_API_KEY_FILE: ["deployment", "credential"],
  OPEN_SCIENCE_DASHSCOPE_API_KEY_FILE: ["deployment", "credential"],
};

/** loadConfig under exactly `env` — nothing from the shell that runs the test. */
function configUnder(env) {
  const saved = process.env;
  process.env = { ...env };
  try {
    return loadConfig({ rootDir: repoRoot });
  } finally {
    process.env = saved;
  }
}

/** Every variable loadConfig reads, observed rather than grepped: a name built
 *  at run time (`${valueEnv}_FILE`, the specialist roots) is read all the same. */
function variablesLoadConfigReads() {
  const read = new Set();
  const saved = process.env;
  process.env = new Proxy({ ...HOSTED_ENV }, {
    get(target, name) {
      if (typeof name === "string") read.add(name);
      return target[name];
    },
  });
  try {
    loadConfig({ rootDir: repoRoot });
  } finally {
    process.env = saved;
  }
  return read;
}

/** `${A:-${B:-x}}` resolves to `x` when neither is set; `${A:?msg}` has no fallback. */
function composeFallback(value) {
  let text = String(value);
  let fallback = null;
  for (let match; (match = /^\$\{[A-Za-z_][A-Za-z0-9_]*:?-(.*)\}$/s.exec(text));) fallback = text = match[1];
  return fallback;
}

/** Every value a deployment's files hand a process when .env says nothing about
 *  it: compose fallbacks per service (merge keys resolved, so the shared
 *  `x-runtime-caps` block counts once per service that merges it), and every
 *  uncommented line of .env.example, which is what an operator copies. */
async function deploymentValues() {
  const deployDir = path.join(repoRoot, "deploy/web");
  const names = (await readdir(deployDir)).filter((name) => /^docker-compose.*\.yml$/.test(name)).sort();
  const values = [];
  for (const name of names) {
    const document = YAML.parse(await readFile(path.join(deployDir, name), "utf8"), { merge: true });
    for (const [service, definition] of Object.entries(document?.services ?? {})) {
      const environment = Array.isArray(definition?.environment)
        ? Object.fromEntries(definition.environment.map((entry) => String(entry).split(/=(.*)/s, 2)))
        : definition?.environment ?? {};
      const command = [definition?.command ?? []].flat().join(" ");
      for (const [variable, value] of Object.entries(environment)) {
        const fallback = value == null ? null : composeFallback(value);
        if (fallback != null) values.push({ where: `${name} ${service}`, file: name, service, command, variable, value: fallback });
      }
    }
  }
  const example = await readFile(path.join(deployDir, ".env.example"), "utf8");
  for (const [, variable, raw] of example.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)) {
    // Compose's own .env reading strips one pair of matching quotes.
    const value = /^(["']).*\1$/s.test(raw) ? raw.slice(1, -1) : raw;
    values.push({ where: ".env.example", file: ".env.example", service: "", command: "", variable, value });
  }
  return { composeFiles: names, values };
}

/** Numbers, and docker sizes as bytes; anything else compares as text. */
function magnitude(value) {
  if (typeof value === "number") return value;
  const text = String(value ?? "").trim();
  return /^\d+(?:\.\d+)?\s*[kmgt]?b?$/i.test(text) ? (Number(text) || parseByteSize(text)) : text;
}

test("no deployment file hands the process a default the code does not have", async () => {
  const read = variablesLoadConfigReads();
  const { composeFiles, values } = await deploymentValues();
  const configured = values.filter(({ variable }) => read.has(variable));

  // The walk must prove it walked: a parse that silently finds nothing passes
  // every rule below.
  assert.ok(read.size >= 200, `loadConfig was seen reading ${read.size} variables; the observation is broken`);
  assert.ok(composeFiles.length >= 8, `found ${composeFiles.length} compose files; the scan is wrong, not the directory`);
  assert.ok(configured.length >= 250, `found ${configured.length} deployment values loadConfig reads; the parse is wrong`);
  const carriers = (variable) => configured.filter((entry) => entry.variable === variable).map((entry) => entry.where);
  for (const [variable, expected] of [
    ["OPEN_SCIENCE_RUNTIME_PIDS_LIMIT", ["docker-compose.yml open-science-web", "docker-compose.yml open-science-runtime-controller", ".env.example"]],
    ["OPEN_SCIENCE_RUNTIME_MEMORY_LIMIT", ["docker-compose.yml open-science-web", "docker-compose.yml open-science-runtime-controller", ".env.example"]],
    ["OPEN_SCIENCE_MEMORY_EXTRACTION_TIMEOUT_MS", ["docker-compose.yml open-science-web", ".env.example"]],
    // Only reachable through the `<<: *runtime-caps` merge.
    ["OPEN_SCIENCE_MAX_RUNNING_RUNTIMES", ["docker-compose.yml open-science-web", "docker-compose.yml open-science-runtime-controller"]],
  ]) {
    for (const where of expected) {
      assert.ok(carriers(variable).includes(where), `the walk did not find ${variable} in ${where}; it walked past the value this test exists for`);
    }
  }
  const limitRows = Object.values(FALLBACK_RULES).filter(([rule]) => rule !== "deployment");
  assert.ok(limitRows.length >= 60, `the table decides ${limitRows.length} limits; rows were lost`);

  const defaults = configUnder(HOSTED_ENV);
  const problems = [];
  for (const { where, variable, value } of configured) {
    const [rule, key, why] = FALLBACK_RULES[variable] ?? ["same"];
    if (rule === "deployment") continue;
    let config;
    try {
      config = configUnder({ ...HOSTED_ENV, [variable]: value });
    } catch (error) {
      problems.push(`${where}: ${variable}=${JSON.stringify(value)} makes loadConfig throw: ${error.message}`);
      continue;
    }
    if (rule === "same") {
      const changed = Object.keys(defaults).filter((name) => !isDeepStrictEqual(config[name], defaults[name]));
      if (changed.length > 0) {
        problems.push(`${where}: ${variable}=${JSON.stringify(value)} changes ${changed.map((name) => `${name} from ${JSON.stringify(defaults[name])} to ${JSON.stringify(config[name])}`).join(", ")}; use the code's default, or give it a row in FALLBACK_RULES`);
      }
      continue;
    }
    assert.ok(Object.hasOwn(defaults, key), `FALLBACK_RULES names ${key} for ${variable}, which loadConfig does not return`);
    const code = magnitude(defaults[key]);
    // Both the number as written and the number the process keeps: a clamp
    // makes the second agree while the first tells the operator something false.
    const failing = [magnitude(config[key]), ...(String(value).trim() === "" ? [] : [magnitude(value)])]
      .find((given) => !(rule === "gte" ? given >= code : rule === "lte" ? given <= code : given === code));
    if (failing !== undefined) {
      problems.push(`${where}: ${variable}=${JSON.stringify(value)} gives ${key} ${JSON.stringify(failing)} against the code's ${JSON.stringify(code)} (${rule}: ${why})`);
    }
  }
  assert.deepEqual(problems, []);

  // A row for a variable no deployment file sets any more protects nothing.
  const seen = new Set(configured.map(({ variable }) => variable));
  assert.deepEqual(Object.keys(FALLBACK_RULES).filter((variable) => !seen.has(variable)), [], "rows for variables no deployment file sets; drop them");
});

test("the schedulers' own defaults agree with the compose files that start them", async () => {
  // The backup and receipt schedulers read their knobs themselves, through
  // `integerEnv(name, default, bounds)`, not through loadConfig. Same class,
  // second copy: the service that runs the script must hand it the script's
  // own number when .env is silent.
  const { values } = await deploymentValues();
  let compared = 0;
  for (const script of ["scripts/ops/backup-scheduler.mjs", "scripts/ops/release-receipt-scheduler.mjs"]) {
    const source = await readFile(path.join(repoRoot, script), "utf8");
    const defaults = new Map([...source.matchAll(/integerEnv\("([A-Z0-9_]+)", ([\d_]+)/g)]
      .map(([, variable, number]) => [variable, Number(number.replaceAll("_", ""))]));
    assert.ok(defaults.size >= 4, `read ${defaults.size} integer defaults from ${script}; the parse is wrong`);
    const services = new Set(values.filter(({ command }) => command.includes(script)).map(({ service }) => service));
    assert.ok(services.size >= 1, `no compose service runs ${script}; the scan is wrong`);
    for (const { where, service, variable, value } of values) {
      if (!defaults.has(variable) || !(services.has(service) || where === ".env.example")) continue;
      compared += 1;
      assert.equal(Number(value), defaults.get(variable), `${where}: ${variable}=${value}, but ${script} defaults it to ${defaults.get(variable)}`);
    }
  }
  assert.ok(compared >= 10, `compared ${compared} scheduler values; the walk found too few`);
});

test("the routing classifier has its own total deadline, not the gateway's streaming idle time", () => {
  // It borrowed modelGatewayTimeoutMs (300 s of streaming idle, clamped to
  // 120 s), so a hung provider held a dispatch for two minutes.
  const saved = process.env.OPEN_SCIENCE_LLM_ROUTING_TIMEOUT_MS;
  delete process.env.OPEN_SCIENCE_LLM_ROUTING_TIMEOUT_MS;
  try {
    assert.equal(loadConfig({ rootDir: repoRoot }).llmRoutingTimeoutMs, 20_000);
    assert.equal(loadConfig({ rootDir: repoRoot, llmRoutingTimeoutMs: 5_000 }).llmRoutingTimeoutMs, 5_000);
    process.env.OPEN_SCIENCE_LLM_ROUTING_TIMEOUT_MS = "8000";
    assert.equal(loadConfig({ rootDir: repoRoot }).llmRoutingTimeoutMs, 8_000);
  } finally {
    if (saved == null) delete process.env.OPEN_SCIENCE_LLM_ROUTING_TIMEOUT_MS;
    else process.env.OPEN_SCIENCE_LLM_ROUTING_TIMEOUT_MS = saved;
  }
});

test("the retired kernel's runtime mode is refused by name, not ignored", async () => {
  // The value "opencode" meant "a real kernel in a container" back when there
  // was only one. A deployment still setting it is configuring something this
  // build does not contain, and accepting it silently would leave that
  // deployment believing it had chosen something.
  await withoutRuntimeEnvironment(async () => {
    assert.throws(
      () => loadConfig({ rootDir: repoRoot, runtimeMode: "opencode" }),
      /OPEN_SCIENCE_RUNTIME_MODE no longer accepts "opencode"/,
      "the retired value must name its replacement rather than being aliased away",
    );
  });
});

test("the mock runtime must be selected explicitly", async () => {
  const config = loadConfig({ rootDir: repoRoot, runtimeMode: "mock" });
  assert.equal(config.runtimeMode, "mock");
});

test("Materials Project credentials load from a private server-only file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evimed-materials-config-"));
  try {
    const secret = path.join(root, "materials-project-api-key.txt");
    await writeFile(secret, "test-materials-project-key\n", { mode: 0o600 });
    const config = loadConfig({ rootDir: repoRoot, materialsProjectApiKeyFile: secret });
    assert.equal(config.materialsProjectApiKey, "test-materials-project-key");
    assert.equal(config.materialsProjectApiKeySource, "file");
    assert.equal(config.materialsProjectApiKeyError, null);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("file secrets accept 8 KiB content plus one line ending and reject larger content", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evimed-secret-limit-"));
  try {
    const secret = path.join(root, "bootstrap-password.txt");
    await writeFile(secret, `${"x".repeat(8192)}\r\n`, { mode: 0o600 });
    const accepted = loadConfig({ rootDir: repoRoot, bootstrapPasswordFile: secret });
    assert.equal(Buffer.byteLength(accepted.bootstrapPassword, "utf8"), 8192);
    assert.equal(accepted.bootstrapPasswordError, null);
    await writeFile(secret, "x".repeat(8193), { mode: 0o600 });
    const rejected = loadConfig({ rootDir: repoRoot, bootstrapPasswordFile: secret });
    assert.equal(rejected.bootstrapPassword, "");
    assert.equal(rejected.bootstrapPasswordError, "bootstrap_password_file_too_large");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("credentialed public-source adapters load server-only credentials from private files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evimed-public-source-config-"));
  try {
    const secret = path.join(root, "umls-api-key.txt");
    await writeFile(secret, "test-umls-key\n", { mode: 0o600 });
    const iupharSecret = path.join(root, "iuphar-api-key.txt");
    await writeFile(iupharSecret, "test-iuphar-key\n", { mode: 0o600 });
    const config = loadConfig({ rootDir: repoRoot, umlsApiKeyFile: secret, iupharApiKeyFile: iupharSecret });
    assert.equal(config.publicSourceCredentials.umls, "test-umls-key");
    assert.equal(config.publicSourceCredentialSources.umls, "file");
    assert.equal(config.publicSourceCredentialErrors.umls, null);
    assert.equal(config.publicSourceCredentials.iuphar, "test-iuphar-key");
    assert.equal(config.publicSourceCredentialSources.iuphar, "file");
    assert.equal(config.publicSourceCredentialErrors.iuphar, null);
    // Named, not counted. A bare count told you a number had changed and
    // nothing about which credential appeared or vanished -- and a rename
    // would have kept it passing.
    assert.deepEqual(Object.keys(config.publicSourceCredentials).sort(), [
      "addgene",
      "core",
      "evimedEvidence",
      "ncbi",      // rate ceiling, not authorization: injected by host
      "omim",
      "openFda",   // same
      "opengwas",
      "semanticScholar",
      "umls",
      "unpaywall",
      "biogrid",
      "iuphar",
    ].sort());
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("EviMed evidence credentials load from a private server-only file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evimed-evidence-config-"));
  try {
    const secret = path.join(root, "evimed-api-key.txt");
    await writeFile(secret, "test-evimed-key\n", { mode: 0o600 });
    const config = loadConfig({ rootDir: repoRoot, evimedApiKeyFile: secret });
    assert.equal(config.publicSourceCredentials.evimedEvidence, "test-evimed-key");
    assert.equal(config.publicSourceCredentialSources.evimedEvidence, "file");
    assert.equal(config.publicSourceCredentialErrors.evimedEvidence, null);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("opt-in local auto configuration loads mode-600 EviMed service secrets", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "evimed-local-config-"));
  try {
    const rootDir = path.join(parent, "OpenScience");
    const secretsDir = path.join(parent, ".evimed-local", "secrets");
    await Promise.all([mkdir(rootDir), mkdir(secretsDir, { recursive: true })]);
    await Promise.all([
      writeFile(path.join(secretsDir, "deepseek.api-key"), "test-deepseek-key\n", { mode: 0o600 }),
      writeFile(path.join(secretsDir, "evimed.api-key"), "test-evimed-key\n", { mode: 0o600 }),
      writeFile(path.join(secretsDir, "model-gateway.signing"), "model-signing-secret-with-at-least-32-bytes\n", { mode: 0o600 }),
      writeFile(path.join(secretsDir, "evimed-workload.signing"), "workload-signing-secret-with-at-least-32-bytes\n", { mode: 0o600 }),
      writeFile(path.join(secretsDir, "dashscope.api-key"), "test-dashscope-key\n", { mode: 0o600 }),
      writeFile(path.join(secretsDir, "typesafe.api-key"), "apikey_test-typesafe\n", { mode: 0o600 }),
      writeFile(path.join(secretsDir, "bootstrap-password"), "local-password-with-at-least-16-bytes\n", { mode: 0o600 }),
    ]);

    const disabled = loadConfig({ rootDir, localAutoConfig: false });
    assert.equal(disabled.deepseekProviderEnabled, false);
    assert.equal(disabled.dashscopeApiKey, "");
    assert.equal(disabled.typesafeApiKey, "");

    const enabled = loadConfig({ rootDir, localAutoConfig: true });
    assert.equal(enabled.deepseekProviderEnabled, true);
    assert.equal(enabled.deepseekApiKeySource, "file");
    assert.equal(enabled.publicSourceCredentialSources.evimedEvidence, "file");
    assert.equal(enabled.modelGatewaySigningSecretSource, "file");
    assert.equal(enabled.evimedWorkloadSigningSecretSource, "file");
    assert.equal(enabled.dashscopeApiKeySource, "file");
    assert.equal(enabled.typesafeApiKeySource, "file");
    assert.equal(enabled.typesafeApiKey, "apikey_test-typesafe");
    assert.equal(enabled.bootstrapPasswordSource, "file");
  } finally {
    await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the learning loop has no cap by default, a day, a week or a run (owner ruling of 2026-09-21; the daily one read 10 CNY from 2026-10-07 to 2026-10-10)", () => {
  const config = loadConfig({ dataDir: "/tmp/os-config-learning-caps" });
  assert.deepEqual([config.learningDailyLimitCny, config.learningWeeklyLimitCny, config.learningRunLimitCny], [0, 0, 0]);
  // A deployment that sets one still has it: zero is the default, not a ceiling on what may be set.
  assert.equal(loadConfig({ dataDir: "/tmp/os-config-learning-caps", learningDailyLimitCny: 25 }).learningDailyLimitCny, 25);
});

test("the loop stops a method its model never opens after twenty loads (owner, 2026-10-12), and has no lever for a repaired delivery any more (deleted 2026-10-25)", () => {
  assert.equal("learningRepairDistillShare" in loadConfig({ dataDir: "/tmp/os-config-learn" }), false);
  assert.equal("learningRepairDistillShare" in configUnder({ OPEN_SCIENCE_LEARNING_REPAIR_DISTILL_SAMPLE_SHARE: "1" }), false, "a value left in an old .env is read by nothing");
  assert.equal(loadConfig({ dataDir: "/tmp/os-config-learn" }).learningUnusedRetireLoads, 20);
  assert.equal(loadConfig({ dataDir: "/tmp/os-config-learn", learningUnusedRetireLoads: 0 }).learningUnusedRetireLoads, 0, "zero is the switch, not an error");
  assert.equal(configUnder({ OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS: "35" }).learningUnusedRetireLoads, 35);
  assert.equal(configUnder({ OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS: "" }).learningUnusedRetireLoads, 20, "an empty value is unset");
  for (const bad of ["-1", "2.5", "many"]) {
    assert.throws(() => configUnder({ OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS: bad }), /OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS must be a whole number of at least 0/, bad);
  }
});

test("the agent run monitor outlasts a systematic review by default", () => {
  // A day since 2026-09-21: no time ceiling may end a run that is working
  // while the product is being tested (owner ruling).
  assert.equal(loadConfig({ dataDir: "/tmp/os-config-monitor" }).agentRunMonitorTimeoutMs, 24 * 60 * 60_000);
});

test("learning and source-understanding are uncapped by default", () => {
  const config = loadConfig({ dataDir: "/tmp/os-config-budgets" });
  assert.equal(config.learningWindow, "", "a lesson is distilled whenever its run has finished");
  for (const key of ["learningDailyLimitCny", "learningRunLimitCny", "learningWeeklyLimitCny",
    "sourceUnderstandingRunLimitCny", "sourceUnderstandingDailyLimitCny", "sourceUnderstandingWeeklyLimitCny",
    "userRunSpendLimit", "userDailySpendLimit", "userWeeklySpendLimit"]) {
    assert.equal(config[key], 0, `${key} is no cap`);
  }
  assert.equal(config.learningConsolidationIntervalMs, 3_600_000, "the library is consolidated hourly, not nightly");
});

test("the agent run monitor timeout is configurable", () => {
  const config = loadConfig({ dataDir: "/tmp/os-config-monitor", agentRunMonitorTimeoutMs: 90 * 60_000 });
  assert.equal(config.agentRunMonitorTimeoutMs, 90 * 60_000);
});

// The shipped default is a posture, not a preference, so it is pinned by a test
// rather than left to whoever edits the file next.
//
// It read `opencode` "until the DSH session view lands", and that condition was
// met on 2026-08-31: the session layer was accepted on a real DSH run — 3981
// frames, terminal `succeeded`, a reconnect at seq 40 that lost and repeated
// nothing. So this now pins the other side.
//
// The environment variable is the rollback lever for the change window, and it
// is the only reason the appendix-B trees still exist. Deleting them in the same
// change as the flip would have removed every way back in the same second the
// switch was thrown; they are frozen instead, and come out in their own change
// after the quiet period. A frozen rollback lever is not a second stack.
test("the kernel is not selectable, and the variable that used to select it is refused", () => {
  // This file used to assert that OPEN_SCIENCE_RUNTIME_KERNEL=opencode still
  // worked, with the note "if this stops working the appendix-B deletion has
  // effectively happened already". It has happened: the product owner dropped
  // the rollback requirement, and the second kernel is gone.
  //
  // So the assertion inverts. A deployment still exporting that variable is
  // reaching for a lever that no longer exists, and it must be told rather than
  // have its setting quietly do nothing -- which is what the whole suite spent
  // this migration learning to detect.
  const saved = process.env.OPEN_SCIENCE_RUNTIME_KERNEL;
  delete process.env.OPEN_SCIENCE_RUNTIME_KERNEL;
  try {
    assert.equal(loadConfig({ dataDir: "/tmp/os-config-kernel" }).runtimeKernel, undefined);
    process.env.OPEN_SCIENCE_RUNTIME_KERNEL = "opencode";
    assert.throws(
      () => loadConfig({ dataDir: "/tmp/os-config-kernel" }),
      /OPEN_SCIENCE_RUNTIME_KERNEL/,
    );
  } finally {
    if (saved == null) delete process.env.OPEN_SCIENCE_RUNTIME_KERNEL;
    else process.env.OPEN_SCIENCE_RUNTIME_KERNEL = saved;
  }
});

// The same property, for the memory service that was retired into a schema of
// the control-plane database (and that schema's records have since gone too).
test("the retired memory variables are refused by name", () => {
  const retired = {
    OPEN_SCIENCE_MEMOS_URL: "http://memos.internal",
    OPEN_SCIENCE_MEMOS_ACCESS_TOKEN: "pat",
    OPEN_SCIENCE_MEMOS_ACCESS_TOKEN_FILE: "/run/secrets/memos-pat",
    OPEN_SCIENCE_MEMOS_REQUEST_TIMEOUT_MS: "8000",
    OPEN_SCIENCE_REQUIRE_MEMOS: "true",
    OPEN_SCIENCE_MEMOS_CONTEXT_LIMIT: "12",
    OPEN_SCIENCE_MEMOS_CONTEXT_MAX_CHARS: "40000",
    OPEN_SCIENCE_MEMOS_ENGINE_URL: "http://memos-engine:8001",
    OPEN_SCIENCE_REQUIRE_MEMORY_INDEX: "true",
  };
  for (const [name, value] of Object.entries(retired)) {
    const saved = process.env[name];
    process.env[name] = value;
    try {
      assert.throws(() => loadConfig({ dataDir: "/tmp/os-config-memory" }), new RegExp(name),
        `${name} is still read, or is ignored in silence`);
    } finally {
      if (saved == null) delete process.env[name];
      else process.env[name] = saved;
    }
  }

  const config = loadConfig({ dataDir: "/tmp/os-config-memory" });
  assert.equal(config.requireMemos, undefined, "the requirement flag is gone: the store exists with the database");
  // The legacy memory engine's recall budget went with it (2026-10-25).
  assert.equal(config.memoryContextLimit, undefined);
  assert.equal(config.memoryContextMaxChars, undefined);
});

test("the reranker defaults to the pins the index's own compatibility is recorded under", async () => {
  const pins = JSON.parse(await readFile(path.join(repoRoot, "deps-version.json"), "utf8"));
  const config = loadConfig({ dataDir: "/tmp/os-config-rerank" });
  assert.equal(config.memoryRerankModel, pins.openviking.rerank.model);
  assert.equal(config.memoryRerankApiBase, pins.openviking.rerank.apiBase);
  assert.equal(config.memoryRerankTimeoutMs, pins.openviking.rerank.timeoutMs);
});

test("the decision model is Bailian's by default: its pin, the DashScope key, its question limit, an endpoint the operator may name, and no reply-check pass", async () => {
  const pins = JSON.parse(await readFile(path.join(repoRoot, "deps-version.json"), "utf8"));
  const root = await mkdtemp(path.join(os.tmpdir(), "evimed-decision-config-"));
  const saved = { provider: process.env.OPEN_SCIENCE_DECISION_PROVIDER, base: process.env.OPEN_SCIENCE_DECISION_API_BASE, reply: process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED };
  try {
    for (const name of ["OPEN_SCIENCE_DECISION_PROVIDER", "OPEN_SCIENCE_DECISION_API_BASE", "OPEN_SCIENCE_REVIEW_JEV_ENABLED"]) delete process.env[name];
    const none = loadConfig({ rootDir: repoRoot, dashscopeApiKeyFile: path.join(root, "absent.api-key") });
    assert.equal(none.decisionProvider, "dashscope");
    assert.equal(none.reviewJevModel, pins.dashscope.decision.model);
    assert.equal(none.reviewJevApiBase, pins.dashscope.decision.apiBase);
    assert.equal(none.reviewJevMaxQuestions, 64);
    assert.deepEqual(none.jevSites, pins.dashscope.decision.sites, "the sites decide on this model's own pins");
    assert.equal(none.typesafeApiBase, pins.typesafe.review.apiBase, "the patient-matching fit keeps TypeSafe's endpoint");
    assert.equal(none.jevEnabled, false, "no key, no decisions");
    const keyFile = path.join(root, "dashscope.api-key");
    await writeFile(keyFile, "test-dashscope-not-a-key\n", { mode: 0o600 });
    const keyed = loadConfig({ rootDir: repoRoot, dashscopeApiKeyFile: keyFile });
    assert.equal(keyed.decisionApiKey, "test-dashscope-not-a-key");
    assert.equal(keyed.jevEnabled, true);
    process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED = "true";
    assert.equal(loadConfig({ rootDir: repoRoot, dashscopeApiKeyFile: keyFile }).reviewJevEnabled, false, "no measured support threshold on this provider");
    delete process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED;
    process.env.OPEN_SCIENCE_DECISION_API_BASE = "https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/";
    assert.equal(loadConfig({ rootDir: repoRoot }).reviewJevApiBase, "https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
    process.env.OPEN_SCIENCE_DECISION_API_BASE = "";
    assert.equal(loadConfig({ rootDir: repoRoot }).reviewJevApiBase, pins.dashscope.decision.apiBase, "empty reads as unset");
    process.env.OPEN_SCIENCE_DECISION_API_BASE = "http://example.com/v1";
    assert.throws(() => loadConfig({ rootDir: repoRoot }), /OPEN_SCIENCE_DECISION_API_BASE must be an https URL/);
    delete process.env.OPEN_SCIENCE_DECISION_API_BASE;
    process.env.OPEN_SCIENCE_DECISION_PROVIDER = "typesafe";
    const typesafe = loadConfig({ rootDir: repoRoot, dashscopeApiKeyFile: keyFile });
    assert.deepEqual([typesafe.decisionProvider, typesafe.reviewJevModel, typesafe.decisionApiKey, typesafe.reviewJevMaxQuestions], ["typesafe", pins.typesafe.review.model, "", null], "switched by hand, on TypeSafe's own pin and key");
    process.env.OPEN_SCIENCE_DECISION_PROVIDER = "openai";
    assert.throws(() => loadConfig({ rootDir: repoRoot }), /OPEN_SCIENCE_DECISION_PROVIDER must be dashscope or typesafe/);
  } finally {
    for (const [name, value] of [["OPEN_SCIENCE_DECISION_PROVIDER", saved.provider], ["OPEN_SCIENCE_DECISION_API_BASE", saved.base], ["OPEN_SCIENCE_REVIEW_JEV_ENABLED", saved.reply]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("on TypeSafe, Jev's model, gate and ceilings are the pin and nothing else, and it is on wherever its key is", async () => {
  const pins = JSON.parse(await readFile(path.join(repoRoot, "deps-version.json"), "utf8"));
  const root = await mkdtemp(path.join(os.tmpdir(), "evimed-typesafe-config-"));
  const saved = { enabled: process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED, timeout: process.env.OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS };
  try {
    const none = loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe" });
    assert.equal(none.reviewJevModel, pins.typesafe.review.model);
    assert.match(none.reviewJevModel, /^jev-\d+\.\d+\.\d+$/, "a version, never an alias");
    assert.equal(none.reviewJevApiBase, pins.typesafe.review.apiBase);
    assert.equal(none.reviewJevSupportConfidence, pins.typesafe.review.supportConfidence);
    assert.equal(none.reviewJevMaxRequestTokens, pins.typesafe.review.maxRequestTokens);
    assert.equal(none.reviewJevMaxStateTokens, pins.typesafe.review.maxStateTokens);
    assert.equal(none.reviewJevTimeoutMs, 15_000);
    assert.equal(none.reviewJevEnabled, false, "no key, no Jev");

    const keyFile = path.join(root, "typesafe.api-key");
    await writeFile(keyFile, "apikey_test-typesafe\n", { mode: 0o600 });
    const keyed = loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe", typesafeApiKeyFile: keyFile });
    assert.equal(keyed.typesafeApiKey, "apikey_test-typesafe");
    assert.equal(keyed.typesafeApiKeySource, "file");
    assert.equal(keyed.reviewJevEnabled, true, "a key present turns it on");
    process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED = "false";
    assert.equal(loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe", typesafeApiKeyFile: keyFile }).reviewJevEnabled, false, "the lever keeps the key and stops the calls");
    delete process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED;

    // A key others can read is refused by name, and Jev stays off.
    const loose = path.join(root, "loose.api-key");
    await writeFile(loose, "apikey_test-typesafe\n", { mode: 0o644 });
    const refused = loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe", typesafeApiKeyFile: loose });
    assert.equal(refused.typesafeApiKey, "");
    assert.equal(refused.typesafeApiKeyError, "typesafe_api_key_file_permissions");
    assert.equal(refused.reviewJevEnabled, false);

    process.env.OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS = "30000";
    assert.equal(loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe" }).reviewJevTimeoutMs, 30_000);
    process.env.OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS = "";
    assert.equal(loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe" }).reviewJevTimeoutMs, 15_000, "empty reads as unset");
    process.env.OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS = "500";
    assert.throws(() => loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe" }), /OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS must be a whole number from 1000 to 120000/);
  } finally {
    for (const [name, value] of [["OPEN_SCIENCE_REVIEW_JEV_ENABLED", saved.enabled], ["OPEN_SCIENCE_REVIEW_JEV_TIMEOUT_MS", saved.timeout]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("OPEN_SCIENCE_JEV_ENABLED is the one switch for every decision site: on by default wherever the key is, off with it, and an empty value reads as unset", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evimed-jev-master-"));
  const saved = { master: process.env.OPEN_SCIENCE_JEV_ENABLED, reply: process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED, sites: process.env.OPEN_SCIENCE_JEV_DISABLED_SITES };
  try {
    delete process.env.OPEN_SCIENCE_JEV_ENABLED;
    delete process.env.OPEN_SCIENCE_REVIEW_JEV_ENABLED;
    delete process.env.OPEN_SCIENCE_JEV_DISABLED_SITES;
    const keyFile = path.join(root, "typesafe.api-key");
    await writeFile(keyFile, "apikey_test-typesafe\n", { mode: 0o600 });
    const keyed = () => loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe", typesafeApiKeyFile: keyFile });
    assert.equal(loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe" }).jevEnabled, false, "no key, no Jev");
    assert.equal(keyed().jevEnabled, true, "a key present turns every site on");
    assert.equal(keyed().reviewJevEnabled, true);
    process.env.OPEN_SCIENCE_JEV_ENABLED = "";
    assert.equal(keyed().jevEnabled, true, "empty reads as unset");
    for (const off of ["false", "0", "no", "off", "FALSE"]) {
      process.env.OPEN_SCIENCE_JEV_ENABLED = off;
      const config = keyed();
      assert.equal(config.jevEnabled, false, `OPEN_SCIENCE_JEV_ENABLED=${off} keeps the key and stops every site`);
      assert.equal(config.reviewJevEnabled, false, "the reply check's own lever is read under the master switch, not beside it");
    }
    process.env.OPEN_SCIENCE_JEV_ENABLED = "true";
    assert.equal(keyed().jevEnabled, true);
    // A test or an embedding caller can still say it outright.
    delete process.env.OPEN_SCIENCE_JEV_ENABLED;
    assert.equal(loadConfig({ rootDir: repoRoot, decisionProvider: "typesafe", typesafeApiKeyFile: keyFile, jevEnabled: false }).jevEnabled, false);
    // The per-site list and the master switch are separate levers.
    process.env.OPEN_SCIENCE_JEV_DISABLED_SITES = "J4";
    assert.deepEqual(keyed().jevDisabledSites, ["J4"]);
    assert.equal(keyed().jevEnabled, true);
  } finally {
    for (const [name, value] of [["OPEN_SCIENCE_JEV_ENABLED", saved.master], ["OPEN_SCIENCE_REVIEW_JEV_ENABLED", saved.reply], ["OPEN_SCIENCE_JEV_DISABLED_SITES", saved.sites]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the Jev levers read an empty value as unset, and keep their bounds", () => {
  // `.env.example` shows these as `NAME=`, and a private override line `NAME=` is the common way to leave one alone; an
  // empty string is not a number (`Number("")` is 0), so reading it as one stopped the process at start.
  const names = ["OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS", "OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY", "OPEN_SCIENCE_JEV_DISABLED_SITES"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    const defaults = loadConfig({ rootDir: repoRoot });
    assert.equal(defaults.jevOnlineTimeoutMs, 3000);
    assert.equal(defaults.jevBackgroundConcurrency, 4);
    assert.deepEqual(defaults.jevDisabledSites, []);
    for (const name of names) process.env[name] = "";
    const empty = loadConfig({ rootDir: repoRoot });
    assert.equal(empty.jevOnlineTimeoutMs, 3000, "empty reads as unset");
    assert.equal(empty.jevBackgroundConcurrency, 4, "empty reads as unset");
    assert.deepEqual(empty.jevDisabledSites, []);
    process.env.OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS = "1500";
    process.env.OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY = "8";
    const set = loadConfig({ rootDir: repoRoot });
    assert.equal(set.jevOnlineTimeoutMs, 1500);
    assert.equal(set.jevBackgroundConcurrency, 8);
    for (const [name, bad, message] of [
      ["OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS", "50", /OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS must be from 100 to 3000/],
      ["OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS", "4000", /OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS must be from 100 to 3000/],
      ["OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS", "soon", /OPEN_SCIENCE_JEV_ONLINE_TIMEOUT_MS must be from 100 to 3000/],
      ["OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY", "0", /OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY must be from 1 to 32/],
      ["OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY", "33", /OPEN_SCIENCE_JEV_BACKGROUND_CONCURRENCY must be from 1 to 32/],
    ]) {
      const before = process.env[name];
      process.env[name] = bad;
      assert.throws(() => loadConfig({ rootDir: repoRoot }), message, `${name}=${bad}`);
      process.env[name] = before;
    }
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test("the register judge's per-run line cap has a default, bounds, and reads an empty value as unset", () => {
  const saved = process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES;
  try {
    delete process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES;
    assert.equal(loadConfig({ rootDir: repoRoot }).jevRegisterMaxLines, 600);
    process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES = "";
    assert.equal(loadConfig({ rootDir: repoRoot }).jevRegisterMaxLines, 600, "empty reads as unset");
    process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES = "1200";
    assert.equal(loadConfig({ rootDir: repoRoot }).jevRegisterMaxLines, 1200);
    assert.equal(loadConfig({ rootDir: repoRoot, jevRegisterMaxLines: 5 }).jevRegisterMaxLines, 5);
    for (const bad of ["0", "5001", "12.5", "many", "-3"]) {
      process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES = bad;
      assert.throws(() => loadConfig({ rootDir: repoRoot }), /OPEN_SCIENCE_JEV_REGISTER_MAX_LINES must be a whole number from 1 to 5000/, bad);
    }
  } finally {
    if (saved === undefined) delete process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES;
    else process.env.OPEN_SCIENCE_JEV_REGISTER_MAX_LINES = saved;
  }
});

test("the thinking effort is a closed vocabulary, refused at load rather than upstream", () => {
  assert.equal(loadConfig({ rootDir: repoRoot }).deepseekReasoningEffort, "high");
  assert.equal(loadConfig({ rootDir: repoRoot, deepseekReasoningEffort: "MAX" }).deepseekReasoningEffort, "max");
  // A typo here used to ride to the provider on every call and be refused
  // there, one run at a time, with a provider error nobody had configured.
  assert.throws(() => loadConfig({ rootDir: repoRoot, deepseekReasoningEffort: "highest" }), /OPEN_SCIENCE_DEEPSEEK_REASONING_EFFORT must be one of off, low, high, max/);
});

test("a key shared with the knowledge plugin may be group-readable; every other secret stays owner-only", async () => {
  // 2026-09-22 made evimed.api-key root:10002 0440 so the plugin reads it
  // through its group; the owner-only rule then refused it here, and every
  // EviMed evidence call answered `credential_missing`.
  const root = await mkdtemp(path.join(os.tmpdir(), "os-shared-keys-"));
  try {
    const shared = path.join(root, "evimed.api-key");
    await writeFile(shared, "evimed-test-key\n", { mode: 0o440 });
    const config = loadConfig({ rootDir: repoRoot, evimedApiKeyFile: shared, semanticScholarApiKeyFile: shared });
    assert.equal(config.publicSourceCredentials.evimedEvidence, "evimed-test-key");
    assert.equal(config.publicSourceCredentialErrors.evimedEvidence, null);
    assert.equal(config.publicSourceCredentials.semanticScholar ?? "", "", "another source's key is still owner-only");
    assert.equal(config.publicSourceCredentialErrors.semanticScholar, "public_source_semantic_scholar_file_permissions");

    const world = path.join(root, "world.api-key");
    await writeFile(world, "evimed-test-key\n", { mode: 0o444 });
    assert.equal(loadConfig({ rootDir: repoRoot, evimedApiKeyFile: world }).publicSourceCredentialErrors.evimedEvidence,
      "public_source_evimed_evidence_file_permissions", "readable by others is refused");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("owner-approved registration and one-credit-per-CNY defaults preserve an explicit opt-out", () => {
  const config = loadConfig({ rootDir: repoRoot });
  assert.equal(config.selfRegistrationEnabled, true);
  assert.equal(config.evimedCreditsPerCny, 1);
  const disabled = loadConfig({ rootDir: repoRoot, selfRegistrationEnabled: false, evimedCreditsPerCny: 0 });
  assert.equal(disabled.selfRegistrationEnabled, false);
  assert.equal(disabled.evimedCreditsPerCny, 0);
});

test("OpenViking as an engine: the knowledge switch follows whether the engine is the deployment's index, memory is a fact (the engine is configured), and the levers are checked", () => {
  // The knowledge switch gates behaviour another module implements, so its default has to be a fact about the deployment and not
  // an opinion: on exactly when there is an engine to build on. A literal `true` would switch it on for a deployment that pinned the
  // term matcher. Memory has no lever: every account's memory is the engine's, so `memoryEngineEnabled` is whether it is configured,
  // whichever component ranks the capsule's facts.
  const engine = { openVikingUrl: "http://evimed-openviking:1933", openVikingApiKey: "root-key-of-a-fixture" };
  const base = configUnder({ ...HOSTED_ENV });
  assert.equal(base.ovKnowledgeEnabled, false);
  assert.equal(base.memoryEngineEnabled, false);
  assert.equal(base.openVikingModelDailyBudgetCny, 50);
  assert.equal(base.openVikingEngineCheckMs, 1_800_000);
  assert.equal(base.openVikingModelKey, "");
  assert.match(base.openVikingPin.version, /^\d+\.\d+\.\d+(?:\.\d+)?$/, "upstream tags a patch of a patch as a fourth number (v0.5.1.1)");
  assert.deepEqual(Object.keys(base.openVikingPin.skills).sort(), ["knowledge-graph", "llm-wiki"]);

  const withEngine = loadConfig({ rootDir: repoRoot, ...engine });
  assert.equal(withEngine.ovKnowledgeEnabled, true);
  assert.equal(withEngine.memoryEngineEnabled, true);
  // Named `openviking`, the same; pinned to the term matcher, the knowledge switch is off though the engine is configured and memory stays on.
  assert.equal(loadConfig({ rootDir: repoRoot, ...engine, memoryIndexProvider: "openviking" }).memoryEngineEnabled, true);
  const pinned = loadConfig({ rootDir: repoRoot, ...engine, memoryIndexProvider: "builtin" });
  assert.equal(pinned.ovKnowledgeEnabled, false);
  assert.equal(pinned.memoryEngineEnabled, true);
  // An unreadable root key is no engine.
  const unreadable = loadConfig({ rootDir: repoRoot, openVikingUrl: engine.openVikingUrl, openVikingApiKey: "" });
  assert.equal(unreadable.ovKnowledgeEnabled, false);
  assert.equal(unreadable.memoryEngineEnabled, false);

  // The operator's word wins on the knowledge switch, and the memory engine is not one of the operator's words.
  const saved = process.env;
  try {
    process.env = { ...HOSTED_ENV, OPEN_SCIENCE_OV_KNOWLEDGE_ENABLED: "false" };
    const oneOff = loadConfig({ rootDir: repoRoot, ...engine });
    assert.equal(oneOff.ovKnowledgeEnabled, false);
    assert.equal(oneOff.memoryEngineEnabled, true);
    // A leftover of the retired lever is not read: memory is not on because it says so.
    process.env = { ...HOSTED_ENV, OPEN_SCIENCE_OV_NATIVE_MEMORY_ENABLED: "true", OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY: "0", OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS: "600000" };
    const forced = loadConfig({ rootDir: repoRoot });
    assert.equal(forced.memoryEngineEnabled, false);
    assert.equal(forced.openVikingModelDailyBudgetCny, 0, "0 is no cap, like every spend limit here");
    assert.equal(forced.openVikingEngineCheckMs, 600_000);
    // Empty reads as unset: `Number("")` is 0, and an unset budget must not become "no cap" by accident.
    process.env = { ...HOSTED_ENV, OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY: "", OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS: "" };
    assert.equal(loadConfig({ rootDir: repoRoot }).openVikingModelDailyBudgetCny, 50);
    assert.equal(loadConfig({ rootDir: repoRoot }).openVikingEngineCheckMs, 1_800_000);
    for (const [name, value] of [
      ["OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY", "-1"], ["OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY", "plenty"],
      ["OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS", "1000"], ["OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS", "soon"],
    ]) {
      process.env = { ...HOSTED_ENV, [name]: value };
      assert.throws(() => loadConfig({ rootDir: repoRoot }), new RegExp(name), `${name}=${value} was accepted`);
    }
  } finally {
    process.env = saved;
  }
});

test("the turn committer: on by default with bounded levers, and a value outside a bound is refused by name", () => {
  const saved = process.env;
  try {
    process.env = { ...HOSTED_ENV };
    const base = loadConfig({ rootDir: repoRoot });
    assert.deepEqual(
      [base.nativeMemoryTurnCommitEnabled, base.nativeMemoryTurnCommitDebounceMs, base.nativeMemoryTurnCommitSettleMs, base.nativeMemoryTurnCommitAttempts, base.nativeMemoryTurnCommitConcurrency, base.nativeMemoryTurnCommitMaxScheduled],
      [true, 8_000, 2_000, 4, 2, 1_000]);
    process.env = { ...HOSTED_ENV, OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ENABLED: "false", OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_DEBOUNCE_MS: "30000", OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_CONCURRENCY: "1" };
    const set = loadConfig({ rootDir: repoRoot });
    assert.deepEqual([set.nativeMemoryTurnCommitEnabled, set.nativeMemoryTurnCommitDebounceMs, set.nativeMemoryTurnCommitConcurrency], [false, 30_000, 1]);
    // Empty reads as unset: the compose file passes a value-less key through as nothing.
    process.env = { ...HOSTED_ENV, OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_DEBOUNCE_MS: "", OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ENABLED: "" };
    assert.deepEqual([loadConfig({ rootDir: repoRoot }).nativeMemoryTurnCommitDebounceMs, loadConfig({ rootDir: repoRoot }).nativeMemoryTurnCommitEnabled], [8_000, true]);
    for (const [name, value] of [
      ["OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_DEBOUNCE_MS", "10"], ["OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_SETTLE_MS", "soon"],
      ["OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ATTEMPTS", "0"], ["OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_CONCURRENCY", "99"],
      ["OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_MAX_SCHEDULED", "1"],
    ]) {
      process.env = { ...HOSTED_ENV, [name]: value };
      assert.throws(() => loadConfig({ rootDir: repoRoot }), new RegExp(name), `${name}=${value} was accepted`);
    }
  } finally {
    process.env = saved;
  }
});

test("the engine's service key is read from its file and never from a value that is not there", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evimed-ov-model-key-"));
  try {
    const file = path.join(directory, "model-key");
    await writeFile(file, "service-key-of-a-fixture-0123456789abcdef\n", { mode: 0o600 });
    const loaded = loadConfig({ rootDir: repoRoot, openVikingModelKeyFile: file });
    assert.equal(loaded.openVikingModelKey, "service-key-of-a-fixture-0123456789abcdef");
    assert.equal(loaded.openVikingModelKeySource, "file");
    assert.equal(loaded.openVikingModelKeyError, null);
    // A file anyone can read is not a credential; the caller is then off, by name, and nothing else changes.
    await chmod(file, 0o644);
    const exposed = loadConfig({ rootDir: repoRoot, openVikingModelKeyFile: file });
    assert.equal(exposed.openVikingModelKey, "");
    assert.equal(exposed.openVikingModelKeyError, "openviking_model_key_file_permissions");
    // A deployment that has not re-run configure:production-state since v0.5.0 has no such file.
    const missing = loadConfig({ rootDir: repoRoot, openVikingModelKeyFile: path.join(directory, "absent") });
    assert.equal(missing.openVikingModelKeyError, "openviking_model_key_file_unavailable");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('same-session prompt admission has one bounded configured acceptance deadline',()=>{
 assert.equal(loadConfig({rootDir:repoRoot}).runtimePromptAdmissionTimeoutMs,30000);
 for(const value of [500,60000])assert.equal(loadConfig({rootDir:repoRoot,runtimePromptAdmissionTimeoutMs:value}).runtimePromptAdmissionTimeoutMs,value);
 for(const value of [0,499,60001,NaN,Infinity])assert.throws(()=>loadConfig({rootDir:repoRoot,runtimePromptAdmissionTimeoutMs:value}),/OPEN_SCIENCE_RUNTIME_PROMPT_ADMISSION_TIMEOUT_MS/);
});

test("social credential paths stay in web and the runtime receives no social secret mount", async () => {
  const raw = await readFile(path.join(repoRoot, "deploy/web/docker-compose.yml"), "utf8");
  const compose = YAML.parse(raw);
  const serviceEntries = Object.entries(compose.services);
  const mounted = serviceEntries.filter(([_name, service]) => service.volumes?.some(volume => volume?.target === "/run/secrets/geo-social-api-key"));
  assert.equal(mounted.length, 1);
  const [name, service] = mounted[0];
  assert.equal(name, "open-science-web");
  assert.equal(service.environment.OPEN_SCIENCE_GEO_SOCIAL_API_KEY_FILE, "/run/secrets/geo-social-api-key");
  assert.deepEqual(service.volumes.find(volume => volume?.target === "/run/secrets/geo-social-api-key"), {
    type: "bind", source: "${OPEN_SCIENCE_GEO_SOCIAL_API_KEY_HOST_FILE:-/dev/null}", target: "/run/secrets/geo-social-api-key", read_only: true,
  });
  for (const [otherName, other] of serviceEntries.filter(([otherName]) => otherName !== name)) {
    assert.equal(Object.hasOwn(other.environment ?? {}, "OPEN_SCIENCE_GEO_SOCIAL_API_KEY_FILE"), false, otherName);
  }
});


test('history semantic secret redaction defaults off with a bounded daily cap and explicit experiment overrides', () => {
  const name='OPEN_SCIENCE_MEMORY_HISTORY_SECRET_REDACTION_ENABLED',saved=process.env[name];
  try {
    delete process.env[name];
    const off=loadConfig({rootDir:repoRoot});assert.equal(off.memoryHistorySecretRedactionEnabled,false);assert.equal(off.memoryHistorySecretRedactionDailyCalls,120);
    process.env[name]='true';assert.equal(loadConfig({rootDir:repoRoot}).memoryHistorySecretRedactionEnabled,true);
    assert.equal(loadConfig({rootDir:repoRoot,memoryHistorySecretRedactionEnabled:false}).memoryHistorySecretRedactionEnabled,false);
    assert.equal(loadConfig({rootDir:repoRoot,memoryHistorySecretRedactionDailyCalls:3}).memoryHistorySecretRedactionDailyCalls,3);
  } finally { if(saved===undefined)delete process.env[name];else process.env[name]=saved; }
});

test('history retrieval V2 defaults off and accepts environment and explicit overrides',()=>{
  const name='OPEN_SCIENCE_MEMORY_HISTORY_RETRIEVAL_V2_ENABLED',saved=process.env[name];
  try {
    delete process.env[name];assert.equal(loadConfig({rootDir:repoRoot}).memoryHistoryRetrievalV2Enabled,false);
    process.env[name]='true';assert.equal(loadConfig({rootDir:repoRoot}).memoryHistoryRetrievalV2Enabled,true);
    assert.equal(loadConfig({rootDir:repoRoot,memoryHistoryRetrievalV2Enabled:false}).memoryHistoryRetrievalV2Enabled,false);
  } finally { if(saved===undefined)delete process.env[name];else process.env[name]=saved; }
});


test('native memory search floor defaults to zero and supports environment and override', () => {
  const key = 'OPEN_SCIENCE_MEMORY_FILE_SEARCH_MIN_SCORE', saved = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryFileSearchMinScore, 0);
    process.env[key] = '0.8';
    assert.equal(loadConfig({ rootDir: repoRoot }).memoryFileSearchMinScore, 0.8);
    assert.equal(loadConfig({ rootDir: repoRoot, memoryFileSearchMinScore: 0 }).memoryFileSearchMinScore, 0);
  } finally { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; }
});

test('late follow-up learning defaults off and is selectable by environment and override', () => {
  const key = 'OPEN_SCIENCE_LEARNING_LATE_FOLLOW_UP_ENABLED';
  const previous = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).learningLateFollowUpEnabled, false);
    process.env[key] = 'true';
    assert.equal(loadConfig({ rootDir: repoRoot }).learningLateFollowUpEnabled, true);
    assert.equal(loadConfig({ rootDir: repoRoot, learningLateFollowUpEnabled: false }).learningLateFollowUpEnabled, false);
  } finally { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; }
});

test("method failure streak uses a bounded positive run count", () => {
  assert.equal(loadConfig({ rootDir: repoRoot }).methodFailureStreak, 3);
  assert.equal(loadConfig({ rootDir: repoRoot, methodFailureStreak: 4 }).methodFailureStreak, 4);
  for (const n of [1, 21, 3.5]) assert.throws(() => loadConfig({ rootDir: repoRoot, methodFailureStreak: n }), /METHOD_FAILURE_STREAK/);
});

test('method library link diagnostics default off and support the environment and override independently of GEO', () => {
  const key = 'OPEN_SCIENCE_LINK_CHECK_ENABLED';
  const previous = process.env[key];
  try {
    delete process.env[key];
    assert.equal(loadConfig({ rootDir: repoRoot }).linkCheckEnabled, false);
    process.env[key] = 'true';
    const enabled = loadConfig({ rootDir: repoRoot, geoLinkCheckEnabled: false });
    assert.equal(enabled.linkCheckEnabled, true);
    assert.equal(enabled.geoLinkCheckEnabled, false);
    assert.equal(loadConfig({ rootDir: repoRoot, linkCheckEnabled: false }).linkCheckEnabled, false);
  } finally { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; }
});

for (const [key, variable] of [
  ['memoryHumanSegmentsEnabled', 'OPEN_SCIENCE_MEMORY_HUMAN_SEGMENTS_ENABLED'],
  ['memoryClinicalSegmentsEnabled', 'OPEN_SCIENCE_MEMORY_CLINICAL_SEGMENTS_ENABLED'],
  ['memoryAccountPresentationEnabled', 'OPEN_SCIENCE_MEMORY_ACCOUNT_PRESENTATION_ENABLED'],
  ['frontierSourcedInterestsEnabled', 'OPEN_SCIENCE_FRONTIER_SOURCED_INTERESTS_ENABLED'],
  ['memoryGoalStatusEnabled', 'OPEN_SCIENCE_MEMORY_GOAL_STATUS_ENABLED'],
]) {
  test(`${variable} defaults off and respects an explicit override`, () => {
    const saved = process.env[variable];
    try {
      delete process.env[variable];
      assert.equal(loadConfig({ rootDir: repoRoot })[key], false);
      process.env[variable] = 'true';
      assert.equal(loadConfig({ rootDir: repoRoot })[key], true);
      assert.equal(loadConfig({ rootDir: repoRoot, [key]: false })[key], false);
    } finally {
      if (saved === undefined) delete process.env[variable];
      else process.env[variable] = saved;
    }
  });
}
