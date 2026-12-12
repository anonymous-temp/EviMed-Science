// Fixed bugs, held as properties (2026-12-11, E6 §D/§E): each test names the conversion of E6 §E it holds ("E6-<n>") and
// the commit that fixed the pinned instance. Where the space is finite the property is exhaustive; elsewhere fast-check
// generates the inputs (`numRuns: 200`). Every test asserts how much it enumerated or generated: a property over nothing fails.
// The ledger rows that point here live in evals/fix-ledger.json (`fixLedger.test.mjs` checks each name resolves).
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import fc from "fast-check";

import { MCP_TOOL_BASE_NAMES, MCP_TOOL_PREFIX, isMcpToolName, mcpToolBaseName } from "../../../packages/domain/src/toolNames.mjs";
import { RUNTIME_START_RECOVERY, runtimeStartRecovery } from "../../../packages/domain/src/errorCodes.mjs";
import { canonicalGeoUrl, geoCitationDomain, geoCitationHost, isOurCitation } from "../../../packages/domain/src/geoMetrics.mjs";
import { timeBudgetNotice } from "../../../packages/socket/src/runPolicy.mjs";
import { retryingOnConflict } from "../../../scripts/ops/frontier-rewrite.mjs";
import { pagesCited } from "../src/geoSourceAnswers.mjs";
import { DEFAULT_SCAN_ENTRIES } from "../src/security.mjs";
import { loadConfig } from "../src/config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const openScience = path.resolve(here, "../../..");
const serverSrc = path.join(openScience, "apps/server/src");

/** Every `.mjs` file under a directory, with its text. @param {string} root @returns {Promise<Array<{ file: string, text: string }>>} */
async function sources(root) {
  /** @type {Array<{ file: string, text: string }>} */
  const out = [];
  /** @param {string} directory */
  const walk = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== "test") await walk(full); }
      else if (entry.isFile() && entry.name.endsWith(".mjs")) out.push({ file: path.relative(openScience, full), text: await readFile(full, "utf8") });
    }
  };
  await walk(root);
  return out;
}

test("E6-10 1e195cc6d every spelling of every research tool resolves to its base name, and no consumer classifies by a hand-written prefix", async () => {
  // Exhaustive: base names × the four spellings the domain knows (bare, `mcp__evimed__`, historic `evimed_`, the retired kernel's wrapper).
  const spellings = (/** @type {string} */ base) => [base, `${MCP_TOOL_PREFIX}${base}`, `evimed_${base}`, `evimed-research_${base}`, `evimed-research_evimed_${base}`];
  let checked = 0;
  for (const base of MCP_TOOL_BASE_NAMES) {
    for (const name of spellings(base)) {
      assert.equal(mcpToolBaseName(name), base, name);
      assert.ok(isMcpToolName(name), name);
      checked += 1;
    }
  }
  assert.ok(checked >= 5 * 30, `checked ${checked} spellings`);
  // A name outside the vocabulary is never classified as one, whatever its prefix.
  const known = new Set(MCP_TOOL_BASE_NAMES);
  fc.assert(fc.property(fc.constantFrom("", MCP_TOOL_PREFIX, "evimed_", "evimed-research_"), fc.stringMatching(/^[a-z_]{1,24}$/), (prefix, base) => {
    fc.pre(!known.has(base) && !known.has(base.replace(/^evimed_/, "")));
    assert.equal(isMcpToolName(`${prefix}${base}`), false);
  }), { numRuns: 200 });
  // The class: a consumer that recognises a research tool by `startsWith('mcp__evimed__')` sees one spelling of four.
  const scanned = [...await sources(serverSrc), ...await sources(path.join(openScience, "packages/socket"))];
  assert.ok(scanned.length >= 400, `scanned ${scanned.length} modules`);
  const prefixTests = scanned.filter(({ text }) => /startsWith\(\s*['"`]mcp__evimed__/.test(text)).map(({ file }) => file);
  assert.deepEqual(prefixTests, [], "classify research tools with isMcpToolName / mcpToolBaseName, never by prefix");
});

test("E6-12 db0c92ddd a definitive admission refusal is a wait, never an error the person must retry (open counterexamples listed)", async () => {
  // runtimeManager marks some refusals as definitive admission refusals: the start did not happen because something else is in the
  // way for a moment. The frame's recovery comes from RUNTIME_START_RECOVERY; a code missing from it reads as `retry` (an error).
  const text = await readFile(path.join(serverSrc, "runtimeManager.mjs"), "utf8");
  const marked = [...text.matchAll(/\[((?:\s*"[a-z_]+",?)+)\]\.includes\(error\?\.code\)\)\s*error\.definitivelyRejected = true/g)]
    .flatMap((match) => [...match[1].matchAll(/"([a-z_]+)"/g)].map((code) => code[1]));
  assert.ok(marked.length >= 3 && marked.includes("plugin_apply_in_progress"), `found ${marked.length} definitive admission codes; the scan did not walk`);
  const waits = new Set(["wait", "preparing", "room", "slots", "autopilot"]);
  const asErrors = marked.filter((code) => !waits.has(runtimeStartRecovery(code))).sort();
  // REFUTED on 2026-12-11 (E6 §E #12): these two read as an error instead of the automatic wait. The fix is one row each in
  // RUNTIME_START_RECOVERY (packages/domain/src/errorCodes.mjs) and a line in the frame's PREPARING_LINES; until it lands this list
  // names them, and the test fails when a third appears or when one is fixed (then drop it here).
  const OPEN = ["memory_context_publication_busy", "runtime_prompt_admission_busy"];
  assert.deepEqual(asErrors, OPEN.filter((code) => !Object.hasOwn(RUNTIME_START_RECOVERY, code)).sort());
});

test("E6-13 fbc6bca84 a citation is ours only by its parsed host: a stored domain string never decides by suffix", () => {
  // The surviving counterexample: rows written before the fix keep `domain` as everything before the first `/`.
  assert.equal(isOurCitation({ domain: "attacker.com?ref=x.owned.com" }, { domains: ["owned.com"] }), false);
  assert.equal(isOurCitation({ domain: "attacker.com#x.owned.com", url: "" }, { domains: ["owned.com"] }), false);
  assert.equal(isOurCitation({ domain: "www.owned.com" }, { domains: ["owned.com"] }), true);
  const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);
  const host = fc.tuple(fc.array(label, { minLength: 1, maxLength: 3 }), fc.constantFrom("com", "org", "cn")).map(([labels, tld]) => [...labels, tld].join("."));
  const owned = "owned.com";
  let generated = 0;
  fc.assert(fc.property(host, fc.constantFrom("", "?ref=x.owned.com", "#x.owned.com", ":443", "/a/b?x=1"), fc.constantFrom("", "user@"), fc.boolean(),
    (name, tail, userinfo, storedOnly) => {
      generated += 1;
      const url = `https://${userinfo}${name}${tail}`;
      const parsed = new URL(url).hostname;
      const ours = parsed === owned || parsed.endsWith(`.${owned}`);
      const citation = storedOnly ? { domain: `${userinfo}${name}${tail}` } : { url, domain: `${name}${tail}` };
      // Differential against WHATWG: the verdict is the parsed host's.
      assert.equal(isOurCitation(citation, { domains: [owned] }), ours, JSON.stringify(citation));
      // Metamorphic: a query, fragment, port or userinfo never changes the host.
      assert.equal(geoCitationDomain(citation), parsed);
    }), { numRuns: 200 });
  assert.ok(generated >= 200);
});

test("E6-13 the host and URL keys are idempotent: normalising twice is normalising once", () => {
  fc.assert(fc.property(fc.webUrl({ withQueryParameters: true, withFragments: true }), (url) => {
    assert.equal(canonicalGeoUrl(canonicalGeoUrl(url)), canonicalGeoUrl(url));
    const host = geoCitationHost(url);
    if (host) assert.equal(geoCitationHost(`https://${host}/`), host);
  }), { numRuns: 200 });
});

test("E6-16 d7be171ae a time budget's notice never reads spent while time is left: elapsed + remaining = budget", () => {
  let told = 0;
  fc.assert(fc.property(fc.integer({ min: 1, max: 240 }), fc.double({ min: 0, max: 1, noNaN: true }), (minutes, share) => {
    const spent = Math.floor(share * minutes * 60_000);
    const notice = timeBudgetNotice(minutes, spent, -1);
    assert.ok(notice, "a first notice is always due");
    told += 1;
    const [, elapsed, remaining] = /已用 (\d+) 分钟，剩余 (\d+) 分钟/.exec(notice.text) ?? [];
    const used = Number(elapsed); const left = Number(remaining);
    if (spent < minutes * 60_000) {
      assert.ok(left >= 1, `${spent} ms of ${minutes} min reads as no time left`);
      assert.equal(used + left, minutes, `${spent} ms of ${minutes} min: ${used} + ${left}`);
    } else assert.equal(left, 0);
  }), { numRuns: 200 });
  // The production instance: 33 s of a 60 s budget.
  assert.match(timeBudgetNotice(1, 33_000, -1)?.text ?? "", /已用 0 分钟，剩余 1 分钟/);
  assert.ok(told >= 200);
});

test("E6-2 a30d5f713 a conflict-retried write equals the single-shot write below the cap, and is the first error at or above it", async () => {
  let scripts = 0;
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 8 }), fc.constantFrom("40P01", "40001", "23505", "57014", ""), fc.integer({ min: 1, max: 6 }),
    async (conflicts, otherCode, attempts) => {
      scripts += 1;
      let calls = 0;
      const database = {
        query: async () => {
          calls += 1;
          if (calls <= conflicts) throw Object.assign(new Error("conflict"), { code: calls === 1 && otherCode && !["40P01", "40001"].includes(otherCode) ? otherCode : "40P01" });
          return { rows: [{ calls }] };
        },
      };
      const retried = retryingOnConflict(database, { attempts, pause: async () => {} });
      const firstIsOther = conflicts >= 1 && otherCode !== "" && !["40P01", "40001"].includes(otherCode);
      if (firstIsOther) {
        await assert.rejects(retried.query("x"), { code: otherCode });
        assert.equal(calls, 1, "a non-conflict error is never asked again");
      } else if (conflicts < attempts) {
        assert.deepEqual(await retried.query("x"), { rows: [{ calls: conflicts + 1 }] });
        assert.equal(calls, conflicts + 1);
      } else {
        await assert.rejects(retried.query("x"), { code: "40P01" });
        assert.equal(calls, attempts, "never more attempts than the cap");
      }
    }), { numRuns: 200 });
  assert.ok(scripts >= 200);
});

test("E6-5 3a036beb0 paging returns every item exactly once, in order, and the total is the list's", () => {
  let lists = 0;
  fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 40 }), fc.integer({ min: 1, max: 4 })), { maxLength: 30 }), fc.integer({ min: 1, max: 7 }),
    (spec, limit) => {
      lists += 1;
      // One answer per (page, repeat): page i is cited `count` times by distinct answers.
      const answers = spec.flatMap(([page, count]) => Array.from({ length: count }, () => ({ citations: [{ url: `https://a.com/p${page}` }], wrongOurs: false })));
      const whole = pagesCited(answers, "a.com");
      const seen = [];
      for (let offset = 0; offset < whole.total; offset += limit) {
        const part = pagesCited(answers, "a.com", { offset, limit });
        assert.equal(part.total, whole.total);
        assert.ok(part.pages.length <= limit);
        seen.push(...part.pages);
      }
      assert.deepEqual(seen, whole.pages, "concatenated pages are the whole list");
      assert.equal(new Set(seen.map((page) => page.url)).size, seen.length, "no page twice");
      assert.deepEqual(pagesCited(answers, "a.com", { offset: whole.total, limit }).pages, [], "past the end is empty");
    }), { numRuns: 200 });
  assert.ok(lists >= 200);
});

test("E6-23 0ce499a39 a project scan bound has one source: no module keeps a literal of its own beside the configured one", async () => {
  const modules = await sources(serverSrc);
  assert.ok(modules.length >= 500, `scanned ${modules.length} modules`);
  const copies = modules.filter(({ file }) => !file.endsWith("/config.mjs"))
    .flatMap(({ file, text }) => [...text.matchAll(/(maxProjectUsageScanEntries|maxWorkspaceScanEntries)\s*[:,]\s*[0-9_]+|positiveLimit\(config\.max\w*ScanEntries,\s*[0-9_]+\)/g)]
      .map((match) => `${file}: ${match[0]}`));
  assert.deepEqual(copies, [], "read the configured bound (or DEFAULT_SCAN_ENTRIES), never a literal");
  const saved = { usage: process.env.OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES, workspace: process.env.OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES };
  delete process.env.OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES; delete process.env.OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES;
  try {
    const config = loadConfig({ rootDir: openScience });
    assert.equal(config.maxProjectUsageScanEntries, DEFAULT_SCAN_ENTRIES);
    assert.equal(config.maxWorkspaceScanEntries, DEFAULT_SCAN_ENTRIES);
  } finally {
    if (saved.usage !== undefined) process.env.OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES = saved.usage;
    if (saved.workspace !== undefined) process.env.OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES = saved.workspace;
  }
  // The rest of the class, not yet moved to a configured bound (each refuses its own write with project_scan_too_large past the
  // literal): a ratchet, so a new literal bound fails here and a moved one must leave the list.
  const literalBounds = modules.flatMap(({ file, text }) => [...text.matchAll(/directorySize\([^)]*\{\s*maxEntries:\s*([0-9_]+)\s*\}/g)].map(() => file)).sort();
  assert.deepEqual([...new Set(literalBounds)], [
    "apps/server/src/dataAnalysisArtifacts.mjs", "apps/server/src/extensionGenerationService.mjs",
    "apps/server/src/extensionOperationService.mjs", "apps/server/src/personalSkillGenerationService.mjs", "apps/server/src/skillLibraryArtifacts.mjs",
  ]);
});

test("E6-7 608e05219 the model retry policy keeps every code the kernel's own default retries, plus the ones we add (read from the installed package)", async () => {
  // A configured retryableCodes REPLACES the adapter's default list, so a code the default retries and ours omits stops being
  // retried the day we configure the policy (the MR run of 2026-09-28 died on MALFORMED_RESPONSE, which neither list had).
  const { MODEL_RETRY_POLICY } = await import("../src/dshProfilePatch.mjs");
  const lib = path.join(openScience, "packages/harness-port/node_modules/@deepseek-ai/dsh-llm/lib/types");
  const source = await readFile(path.join(lib, "retry-policy.js"), "utf8");
  const errors = await readFile(path.join(lib, "error.js"), "utf8");
  const declared = /DEFAULT_RETRYABLE_CODES = Object\.freeze\(\[([\s\S]*?)\]\)/.exec(source)?.[1] ?? "";
  // An entry is a literal or a constant the package exports from error.js; each is resolved, none is skipped.
  const defaults = declared.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const literal = /^["']([A-Z_]+)["']$/.exec(entry)?.[1];
    if (literal) return literal;
    const constant = new RegExp(`export const ${entry} = ["']([A-Z_]+)["']`).exec(errors)?.[1];
    assert.ok(constant, `could not resolve ${entry} in the installed kernel package`);
    return constant;
  });
  assert.ok(defaults.length >= 3 && defaults.includes("EMPTY_RESPONSE"), `read ${defaults.length} default retry codes from the installed kernel; the scan did not find them`);
  const ours = new Set(MODEL_RETRY_POLICY.retryableCodes);
  assert.deepEqual(defaults.filter((code) => !ours.has(code)), [], "the policy drops a code the kernel retries by default");
  assert.ok(ours.has("MALFORMED_RESPONSE"));
});

test("E6-17 4573b87af a percent quantity round-trips exactly: what is typed is what is shown again, and a stored value shows as typed", async () => {
  const { formatQuantity, parseQuantity } = await import("../../web/src/lib/quantity.ts");
  const percent = { scale: /** @type {const} */ ("percent"), unit: "%" };
  let pairs = 0;
  fc.assert(fc.property(fc.integer({ min: -1_000_000, max: 1_000_000 }), fc.integer({ min: 0, max: 4 }), (units, places) => {
    pairs += 1;
    const typed = String(Number((units / 10 ** places).toFixed(places)));
    const parsed = parseQuantity(typed, percent);
    assert.ok(parsed.ok, typed);
    if (!parsed.ok) return;
    assert.equal(formatQuantity(parsed.value, percent), typed, `typed ${typed}`);
    const reparsed = parseQuantity(formatQuantity(parsed.value, percent), percent);
    assert.ok(reparsed.ok && reparsed.value === parsed.value, `stored ${parsed.value}`);
  }), { numRuns: 200 });
  assert.equal(formatQuantity(0.07, percent), "7");
  assert.ok(pairs >= 200);
});
