// C-15 (E7): a vocabulary written into a database CHECK equals the module's vocabulary on an EXISTING database. Every module whose
// DDL declares a literal or spliced `CHECK (col IN (...))` refreshes it on start with `refreshVocabularyChecks` — a word added to
// the list later is otherwise refused on production only, where the table already exists (the 2026-10-04 incident class) — and
// every literal one is a check `declaredVocabularyChecks` actually reads out of that DDL, so the refresh can see it.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { declaredVocabularyChecks } from "../src/vocabularyChecks.mjs";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/**
 * Modules that declare a list CHECK and are not refreshed, each with its reason. The list may only shrink.
 */
const NOT_REFRESHED = new Map([
  ["controlPlaneDatabase.mjs", "the control plane's own schema, migrated once by `migrationSql` under its own lock; owned by lane L2a (follow-up: run refreshVocabularyChecks after `migrationSql`)"],
  ["evidenceCardMatchPersistence.mjs", "its DDL is a constant frontierPersistence runs and refreshes in the feed's migration (asserted below)"],
  ["legacySchedulerRetirement.mjs", "a one-shot ALTER that rebuilds evimed_product's job CHECKs from productPersistence's own lists; productPersistence refreshes those columns"],
]);

/** Every `CHECK (` … `)` with balanced parentheses in a text. @param {string} text */
function checksIn(text) {
  /** @type {{ check: string, line: number }[]} */
  const found = [];
  const pattern = /\bCHECK\s*\(/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < text.length; end += 1) {
      if (text[end] === "(") depth += 1;
      else if (text[end] === ")" && --depth === 0) break;
    }
    found.push({ check: text.slice(match.index, end + 1), line: text.slice(0, match.index).split("\n").length });
  }
  return found;
}

/** A vocabulary check: an IN list over a column (a NOT IN, a range, a length are not). @param {string} check */
const isVocabulary = (check) => /\bIN\s*\(/.test(check) && !/\bNOT\s+IN\s*\(/.test(check) && /'[^']*'|\$\{/.test(check);

async function sourceFiles(/** @type {string} */ directory) {
  /** @type {string[]} */
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(full));
    else if (entry.name.endsWith(".mjs")) files.push(full);
  }
  return files;
}

test("C-15: every module that declares a vocabulary CHECK refreshes it on start, and the refresh reads each literal one", async () => {
  /** @type {Map<string, { checks: { check: string, line: number }[], refreshes: boolean, text: string }>} */
  const declaring = new Map();
  for (const file of await sourceFiles(SRC)) {
    const name = path.relative(SRC, file);
    if (name === "vocabularyChecks.mjs") continue;
    const text = await readFile(file, "utf8");
    const checks = checksIn(text).filter(({ check }) => isVocabulary(check));
    if (checks.length) declaring.set(name, { checks, refreshes: /\brefreshVocabularyChecks(?:Once)?\s*\(/.test(text), text });
  }
  // The scan proves it scanned: the modules the 2026-12-11 audit named are among those found.
  for (const known of ["frontierPersistence.mjs", "reviewPersistence.mjs", "notificationPersistence.mjs", "evimedCreditsWallet.mjs", "productPersistence.mjs", "vcrPersistence.mjs"]) {
    assert.ok(declaring.has(known), `the scan found ${known}`);
  }
  assert.ok(declaring.size >= 20, `found ${declaring.size} modules declaring vocabulary CHECKs`);

  const unrefreshed = [...declaring].filter(([name, module]) => !module.refreshes && !NOT_REFRESHED.has(name))
    .map(([name, module]) => `${name}:${module.checks[0].line}`);
  assert.deepEqual(unrefreshed, [], "declares a vocabulary CHECK that nothing refreshes on an existing database");
  for (const name of NOT_REFRESHED.keys()) assert.ok(declaring.has(name) && !declaring.get(name)?.refreshes, `${name} is still an exception`);
  assert.match(declaring.get("frontierPersistence.mjs")?.text ?? "", /refreshVocabularyChecks\(client, EVIDENCE_CARD_MATCHES_SQL, "evimed_frontier"\)/);

  // Each literal column CHECK inside a CREATE TABLE / ADD COLUMN of a refreshed module is one the refresh reads: a check written
  // where `declaredVocabularyChecks` does not look (a table-level constraint, a check split over lines) would be refreshed by nobody.
  let literal = 0;
  for (const [name, module] of declaring) {
    if (!module.refreshes) continue;
    // A schema named by a constant (`${SCHEMA}`) is read as the constant's value, as the module's DDL string has it at run time.
    let text = module.text;
    for (const [, constant, value] of module.text.matchAll(/const (\w+) = "(evimed_\w+)";/g)) text = text.replaceAll(`\${${constant}}`, value);
    const schemas = [...new Set([...text.matchAll(/(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE) (evimed_\w+)\./g)].map((match) => match[1]))];
    const read = new Set(schemas.flatMap((schema) => declaredVocabularyChecks(text, schema).map((check) => check.check.replace(/\s+/g, " "))));
    for (const { check, line } of module.checks) {
      if (check.includes("${")) continue;
      const lines = module.text.split("\n");
      const lineText = lines[line - 1];
      // A CHECK on its own line continues the column above it when that line has no comma (`state text NOT NULL` / `CHECK (…)`).
      const continues = /^\s*CHECK\b/.test(lineText) && /^\s+\w+\s+\w+\b/.test(lines[line - 2] ?? "") && !/[,(;]\s*$/.test(lines[line - 2] ?? "")
        && !/^\s*(CONSTRAINT|ALTER|ADD|UPDATE|SELECT|WHERE|AND|OR|CREATE)\b/i.test(lines[line - 2] ?? "");
      // Only a column definition is the refresh's to read; an ALTER … ADD CONSTRAINT names its constraint and is its own block.
      if (!continues && (!/^\s+\w+\s+\w+\b/.test(lineText) || /^\s*(CONSTRAINT|CHECK|ALTER|ADD|UPDATE|SELECT|WHERE|AND|OR)\b/i.test(lineText))) continue;
      literal += 1;
      assert.ok(read.has(check.replace(/\s+/g, " ")), `${name}:${line} ${check} is a column vocabulary CHECK the refresh does not read`);
    }
  }
  assert.ok(literal >= 40, `checked ${literal} literal column CHECKs`);
});
