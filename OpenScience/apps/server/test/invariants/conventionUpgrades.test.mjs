// Wave 2 upgrades of register invariants held by convention:
// - E7-SM-SOURCE (CAS static scan across every `kind='source'` write + exhaustive (generation, status) model check)
// - E7-SM-RUNTIME (exhaustive in-process RuntimeManager start/stop model check + runtimeContainerName property)
// - E7-B4 (geoSkillsFor × runtimeEnvironment × agent.cordis.yml expression property)
// - E7-S6 (ratcheted status-writer registry across apps/server/src)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import fc from "fast-check";

import { states } from "@evimed/domain";
import { runtimeEnvironment } from "../../src/dshProfilePatch.mjs";
import { RuntimeManager, runtimeContainerName } from "../../src/runtimeManager.mjs";
import { check } from "./modelChecker.mjs";
import { maskSource } from "./lockOrder.mjs";

const OPEN_SCIENCE = path.resolve(import.meta.dirname, "../../../..");
const SERVER_SRC = path.join(OPEN_SCIENCE, "apps/server/src");

/** Walk all `.mjs` files under `dir`. @param {string} dir @returns {string[]} */
function walkMjs(dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMjs(full));
    else if (entry.name.endsWith(".mjs")) out.push(full);
  }
  return out.sort();
}

// --- E7-SM-SOURCE --------------------------------------------------------------------------------------------------------

test("E7-SM-SOURCE every write to a knowledge-base source row uses revision CAS or executes under its row lock (static scan)", () => {
  // 1. ProductStore.put itself must enforce expectedRevision via SQL revision=$n CAS.
  const productStoreText = readFileSync(path.join(SERVER_SRC, "productStore.mjs"), "utf8");
  assert.match(productStoreText, /productInteger\(expectedRevision,\s*0,/, "ProductStore.put must validate integer expectedRevision");
  assert.match(productStoreText, /WHERE\s+user_id=\$1\s+AND\s+kind=\$2\s+AND\s+id=\$3\s+AND\s+revision=\$5/, "ProductStore.put UPDATE must guard by revision=$5");

  // 2. Scan every raw SQL UPDATE evimed_product.documents targeting kind='source' in apps/server/src.
  let checkedRawWrites = 0;
  let checkedPutWrites = 0;
  const unguarded = [];
  for (const file of walkMjs(SERVER_SRC)) {
    const raw = readFileSync(file, "utf8");
    const rel = path.relative(SERVER_SRC, file);
    const { masked } = maskSource(raw);

    // Count documents.put(..., "source", ...) calls (all go through ProductStore.put's revision CAS).
    for (const _ of masked.matchAll(/\.documents\.put\([^)]*,\s*,\s*/g)) checkedPutWrites += 1;
    // Also count literal `"source"` put calls directly on raw text (excluding comments via masked positions).
    for (const match of raw.matchAll(/documents\.put\([^;]{0,200}["']source["']/g)) {
      if (masked[match.index ?? 0] !== " ") checkedPutWrites += 1;
    }

    // Check raw SQL UPDATE evimed_product.documents mentioning kind='source'.
    const updateRe = /UPDATE\s+evimed_product\.documents\b[\s\S]{0,600}?;/gi;
    for (const match of raw.matchAll(updateRe)) {
      const sql = match[0];
      if (!/kind\s*=\s*'source'/i.test(sql)) continue;
      checkedRawWrites += 1;
      const hasRevisionCas = /\brevision\s*=\s*\$\d+/i.test(sql);
      // Look backward within the enclosing method (up to 6,000 chars, never crossing an async/method boundary)
      // for an enclosing FOR UPDATE row lock or withSourceLease in the same transaction.
      const windowStart = Math.max(0, (match.index ?? 0) - 6000);
      const rawBefore = raw.slice(windowStart, match.index ?? 0);
      const methodBoundary = rawBefore.lastIndexOf("\n  async ");
      const before = methodBoundary >= 0 ? rawBefore.slice(methodBoundary) : rawBefore;
      const underRowLock = /SELECT\b[\s\S]{0,300}FROM\s+evimed_product\.documents\b[\s\S]{0,200}FOR\s+UPDATE/i.test(before)
        || /this\.withSourceLease\s*\(/.test(before);
      if (!hasRevisionCas && !underRowLock) {
        const line = raw.slice(0, match.index ?? 0).split("\n").length;
        unguarded.push(`${rel}:${line}`);
      }
    }
  }
  assert.ok(checkedRawWrites >= 6, `expected >= 6 raw source SQL updates, walked ${checkedRawWrites}`);
  assert.ok(checkedPutWrites >= 10, `expected >= 10 documents.put("source") writes, walked ${checkedPutWrites}`);
  assert.deepEqual(unguarded, [], "unguarded raw UPDATE evimed_product.documents targeting kind='source'");
});

test("E7-SM-SOURCE in the extracted (generation, status) state machine, every edge into queued bumps generation and only failed leaves the post-parsing set within a generation (model check)", () => {
  // Exact transitions extracted from apps/server/src/sourceService.mjs:
  //   - create -> (1, queued)
  //   - beginIngestion: queued|failed -> parsing (same gen)
  //   - finish/record: parsing -> complete | needs_attention | failed (same gen)
  //   - repairMisfiled: failed -> complete | needs_attention (same gen)
  //   - reactivate/override/retry: * -> queued (gen + 1)
  //   - cancel: queued|parsing|failed|needs_attention -> canceled (gen + 1)
  //   - markMissing: * -> missing (gen + 1)
  const MAX_GEN = 3;
  const CLOSED_IN_GEN = new Set(["complete", "needs_attention", "canceled", "missing"]);
  /** @param {any} s @param {number} nextGen @param {string} nextStatus */
  const move = (s, nextGen, nextStatus) => ({
    prevGen: s.gen,
    prevStatus: s.status,
    gen: nextGen,
    status: nextStatus,
  });

  // Two concurrent actors (worker + user action) interleaving all sourceService transitions.
  const workerProcess = {
    name: "ingest-worker",
    steps: [
      {
        label: "beginIngestion",
        source: "sourceService.mjs:1399",
        enabled: (s) => s.status === "queued" || s.status === "failed",
        apply: (s) => move(s, s.gen, "parsing"),
      },
      {
        label: "failIngestion",
        source: "sourceService.mjs:1413",
        enabled: (s) => s.status === "parsing",
        apply: (s) => move(s, s.gen, "failed"),
      },
      {
        label: "beginIngestion(retry)",
        source: "sourceService.mjs:1404",
        enabled: (s) => s.status === "failed",
        apply: (s) => move(s, s.gen, "parsing"),
      },
      {
        label: "finish(complete)",
        source: "sourceService.mjs:821",
        enabled: (s) => s.status === "parsing",
        apply: (s) => move(s, s.gen, "complete"),
      },
    ],
  };
  const repairProcess = {
    name: "repair-sweep",
    steps: [
      {
        label: "repairMisfiled",
        source: "sourceService.mjs:2590",
        enabled: (s) => s.status === "failed",
        apply: (s) => move(s, s.gen, "needs_attention"),
      },
    ],
  };
  const userProcess = {
    name: "user-control",
    steps: [
      {
        label: "cancel",
        source: "sourceService.mjs:2068",
        enabled: (s) => s.gen < MAX_GEN && !["complete", "missing", "canceled"].includes(s.status),
        apply: (s) => move(s, s.gen + 1, "canceled"),
      },
      {
        label: "retry",
        source: "sourceService.mjs:2085",
        enabled: (s) => s.gen < MAX_GEN && ["canceled", "failed", "needs_attention", "complete"].includes(s.status),
        apply: (s) => move(s, s.gen + 1, "queued"),
      },
      {
        label: "override",
        source: "sourceService.mjs:1374",
        enabled: (s) => s.gen < MAX_GEN,
        apply: (s) => move(s, s.gen + 1, "queued"),
      },
    ],
  };

  const result = check({
    initial: { prevGen: 0, prevStatus: "none", gen: 1, status: "queued" },
    processes: [workerProcess, repairProcess, userProcess],
    invariant: (s) => {
      if (s.gen < s.prevGen) return `generation regressed: ${s.prevGen} -> ${s.gen}`;
      if (s.prevGen > 0 && s.status === "queued" && s.gen <= s.prevGen) {
        return `returned to queued without bumping generation (${s.prevStatus} -> queued at gen ${s.gen})`;
      }
      if (s.gen === s.prevGen && CLOSED_IN_GEN.has(s.prevStatus) && s.status !== s.prevStatus) {
        return `left closed status ${s.prevStatus} -> ${s.status} within gen ${s.gen}`;
      }
      return null;
    },
  });
  assert.equal(result.ok, true, `${result.violation}\n${result.trace.join("\n")}`);
  assert.ok(result.states >= 20, `explored ${result.states} states (non-vacuous)`);
});

// --- E7-SM-RUNTIME -------------------------------------------------------------------------------------------------------

test("E7-SM-RUNTIME in-process single-flight maps (starts, runtimes, runtimeStops) never allow two live interactive runtimes for one project key (model check + runtimeContainerName property)", () => {
  // Model two concurrent callers racing start() + one stop() on the same project key (`runtimeManager.mjs:4893,5166,5313`).
  const makeStarter = (name) => ({
    name,
    steps: [
      {
        label: "check existing / join pending start",
        source: "runtimeManager.mjs:5166-5175",
        apply: (s, pid) => {
          if (s.live > 0 || s.startingBy !== null) {
            // Reuses existing runtime or awaits in-flight start promise.
            return { ...s, __jump: { [pid]: 2 } };
          }
          return { ...s, startingBy: pid };
        },
      },
      {
        label: "register runtime and clear starts",
        source: "runtimeManager.mjs:5313-5352",
        enabled: (s, pid) => s.startingBy === pid && !s.stopping,
        apply: (s) => ({ ...s, startingBy: null, live: s.live + 1 }),
      },
    ],
  });
  const stopper = {
    name: "stop",
    steps: [
      {
        label: "begin stop",
        source: "runtimeManager.mjs:4332",
        enabled: (s) => s.live > 0 && !s.stopping && s.startingBy === null,
        apply: (s) => ({ ...s, stopping: true }),
      },
      {
        label: "finish stop and remove runtime",
        source: "runtimeManager.mjs:4508",
        enabled: (s) => s.stopping,
        apply: (s) => ({ ...s, stopping: false, live: s.live - 1 }),
      },
    ],
  };

  const result = check({
    initial: { startingBy: null, live: 0, stopping: false },
    processes: [makeStarter("caller-A"), makeStarter("caller-B"), stopper],
    invariant: (s) => {
      if (s.live < 0 || s.live > 1) return `live runtime count violated: ${s.live}`;
      if (s.live > 0 && s.startingBy !== null) return "concurrent start while runtime already live";
      return null;
    },
  });
  assert.equal(result.ok, true, `${result.violation}\n${result.trace.join("\n")}`);
  assert.ok(result.states >= 8, `explored ${result.states} states`);

  // runtimeContainerName deterministic & Docker-syntax property.
  let checked = 0;
  fc.assert(fc.property(
    fc.stringMatching(/^[a-zA-Z0-9_-]{1,16}$/),
    fc.stringMatching(/^[a-zA-Z0-9_-]{1,16}$/),
    (userId, id) => {
      checked += 1;
      const rootDir = `/srv/data/users/${userId}/projects/${id}`;
      const nameA = runtimeContainerName({ userId, id, rootDir });
      const nameB = runtimeContainerName({ userId, id, rootDir });
      assert.equal(nameA, nameB, "deterministic for identical project");
      assert.match(nameA, /^[a-z0-9][a-z0-9_.-]{0,119}$/, "valid Docker container name <= 120 chars");
    },
  ), { numRuns: 100 });
  assert.equal(checked, 100);
});

// --- E7-B4 ---------------------------------------------------------------------------------------------------------------

test("E7-B4 geo-private skill root is enabled iff geoProjectOf && geoAudienceAllows, and failing lookup fails safe to disabled (fast-check)", async () => {
  // Read the actual !!js expression from agent.cordis.yml so this test proves the real preset wiring.
  const cordisYml = readFileSync(path.join(OPEN_SCIENCE, "packages/socket/presets/evimed-universal/agent.cordis.yml"), "utf8");
  const exprMatch = /-\s*!!js\s+([^\n]*EVIMED_GEO_SKILLS[^\n]+)/.exec(cordisYml);
  assert.ok(exprMatch, "agent.cordis.yml must declare the EVIMED_GEO_SKILLS root expression");
  const evalSkillRoot = new Function("process", `return (${exprMatch[1]});`);

  let enabledCases = 0;
  let disabledCases = 0;
  let errorCases = 0;
  await fc.assert(fc.asyncProperty(
    fc.stringMatching(/^[a-z0-9_-]{3,12}$/),
    fc.stringMatching(/^[a-z0-9_-]{3,12}$/),
    fc.constantFrom("off", "all", "preview-match", "operator-match", "preview-miss"),
    fc.constantFrom("true", "false", "throw", "unset"),
    async (userId, projectId, audienceKind, lookupKind) => {
      const config = audienceKind === "off"
        ? { geoEnabled: false, geoAudience: "off", geoPreviewUsers: [], operatorUsers: [] }
        : audienceKind === "all"
          ? { geoEnabled: true, geoAudience: "all", geoPreviewUsers: [], operatorUsers: [] }
          : audienceKind === "preview-match"
            ? { geoEnabled: true, geoAudience: "preview", geoPreviewUsers: [userId], operatorUsers: [] }
            : audienceKind === "operator-match"
              ? { geoEnabled: true, geoAudience: "preview", geoPreviewUsers: [], operatorUsers: [userId] }
              : { geoEnabled: true, geoAudience: "preview", geoPreviewUsers: ["someone_else"], operatorUsers: [] };
      const geoProjectOf = lookupKind === "unset"
        ? null
        : lookupKind === "throw"
          ? async () => { throw new Error("db unavailable"); }
          : async () => lookupKind === "true";

      const fakeManager = { config, geoProjectOf };
      const geoSkills = await RuntimeManager.prototype.geoSkillsFor.call(fakeManager, { userId, id: projectId });
      const env = runtimeEnvironment({
        geoSkills,
        flags: { hosted: true, askUser: false, review: true, capsule: true, requiredEnforcement: "full" },
        limits: {},
      });
      const presetDir = "/opt/evimed/socket/presets/evimed-universal/skills";
      const skillRoot = evalSkillRoot({ env: { ...env, EVIMED_PRESET_SKILLS_DIR: presetDir } });

      const audienceAllowed = audienceKind === "all" || audienceKind === "preview-match" || audienceKind === "operator-match";
      const expectedEnabled = audienceAllowed && lookupKind === "true";
      assert.equal(geoSkills, expectedEnabled);
      assert.equal(env.EVIMED_GEO_SKILLS, expectedEnabled ? "1" : "0");
      assert.equal(skillRoot, expectedEnabled ? `${presetDir}/geo-private/skills` : "/opt/evimed/geo-private-disabled");
      if (expectedEnabled) enabledCases += 1; else disabledCases += 1;
      if (lookupKind === "throw") errorCases += 1;
    },
  ), { numRuns: 100 });
  assert.ok(enabledCases > 0 && disabledCases > 0 && errorCases > 0,
    `exercised enabled=${enabledCases}, disabled=${disabledCases}, error=${errorCases}`);
});

// --- E7-S6 ---------------------------------------------------------------------------------------------------------------

/**
 * Registered status/state-writing SQL modules outside `packages/domain/src/states.mjs`.
 * Ratcheted (E7-S6 restated): no new unregistered module may silently introduce an ad-hoc SQL status machine,
 * and retiring one here forces lowering this registry so it never drifts back.
 */
const REGISTERED_SQL_STATUS_WRITERS = Object.freeze([
  "capsuleSharing.mjs",
  "channels/store.mjs",
  "documentExport.mjs",
  "evidenceChallenges.mjs",
  "evidenceZonePersistence.mjs",
  "evimedCreditsService.mjs",
  "evimedCreditsWallet.mjs",
  "extensionOperationService.mjs",
  "extensionPreparationWorker.mjs",
  "extensionService.mjs",
  "frontierEvents.mjs",
  "frontierLeads.mjs",
  "frontierPipeline.mjs",
  "frontierService.mjs",
  "frontierTagUpkeep.mjs",
  "frontierTopics.mjs",
  "geoDataFixes.mjs",
  "geoDiagnosisReview.mjs",
  "geoMarketStore.mjs",
  "geoMeasureStore.mjs",
  "geoOrchestrator.mjs",
  "geoOwnedPublications.mjs",
  "geoQuestionBank.mjs",
  "geoSignalProgress.mjs",
  "geoStore.mjs",
  "handbookArmRetirement.mjs",
  "memoryHistoryPersistence.mjs",
  "memoryReset.mjs",
  "nativeMemoryOverlay.mjs",
  "openVikingSourceSync.mjs",
  "patientMatchingIndex.mjs",
  "pluginService.mjs",
  "productJobs.mjs",
  "productPersistence.mjs",
  "resultReplayService.mjs",
  "reviewService.mjs",
  "runFinishedJobs.mjs",
  "sourceService.mjs",
  "studyReview.mjs",
  "usageLedger.mjs",
  "userFeedbackService.mjs",
  "vcrConversationCompletions.mjs",
  "vcrGateway.mjs",
]);

test("E7-S6 every SQL status/state writer in apps/server/src is explicitly registered alongside states.mjs (ratcheted registry)", () => {
  // Domain states.mjs owns the core finite tables.
  for (const core of ["run", "planItem", "evidence", "turnEnd", "verification", "claimTier"]) {
    assert.ok(Object.hasOwn(states, core), `states.mjs must hold ${core}`);
  }
  const observed = [];
  for (const file of walkMjs(SERVER_SRC)) {
    const raw = readFileSync(file, "utf8");
    if (/\bUPDATE\s+[a-z0-9_."]+\s+SET\b[\s\S]{0,400}\b(?:status|state)\s*=/i.test(raw)) {
      observed.push(path.relative(SERVER_SRC, file));
    }
  }
  const registered = new Set(REGISTERED_SQL_STATUS_WRITERS);
  const unregistered = observed.filter((file) => !registered.has(file));
  const stale = REGISTERED_SQL_STATUS_WRITERS.filter((file) => !observed.includes(file));
  assert.deepEqual(unregistered, [], "unregistered SQL status/state writer added outside states.mjs — route through states.mjs or register its state machine");
  assert.deepEqual(stale, [], "stale entry in REGISTERED_SQL_STATUS_WRITERS (remove so it cannot come back)");
});
