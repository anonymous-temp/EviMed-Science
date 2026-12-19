import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const openScienceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const repoRoot = path.resolve(openScienceRoot, "..");

const DOC_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "OpenScience/AGENTS.md",
  "OpenScience/DESIGN.md",
  "OpenScience/docs/FRONTEND_DESIGN_SYSTEM.md",
  "OpenScience/PROGRESS.md",
];

const PATH_PATTERN = /(?:docs\/(?:superpowers|ui-ux-audit)|evals)\/[A-Za-z0-9_.\u4e00-\u9fff/-]+(?:\.[A-Za-z0-9]+|\/)/g;

/**
 * Extract repo-relative `docs/(superpowers|ui-ux-audit)/...` and `evals/...` references.
 * @param {string} markdown
 * @returns {string[]}
 */
export function extractReferencedDocPaths(markdown) {
  const refs = new Set();
  for (const match of markdown.matchAll(PATH_PATTERN)) {
    const cleaned = match[0].replace(/[.,;:)`"']+$/, "");
    if (cleaned.includes("*") || cleaned.includes("<") || cleaned.includes("...")) continue;
    refs.add(cleaned);
  }
  return [...refs];
}

/**
 * Find missing referenced paths relative to repository root or `OpenScience/`.
 * @param {string} markdown
 * @param {string} [rootDir]
 * @returns {{ checked: number, missing: string[] }}
 */
export function findBrokenDocPaths(markdown, rootDir = repoRoot) {
  const refs = extractReferencedDocPaths(markdown);
  const missing = [];
  for (const ref of refs) {
    const candidateA = path.join(rootDir, ref);
    const candidateB = ref.startsWith("evals/") ? path.join(rootDir, "OpenScience", ref) : candidateA;
    if (!existsSync(candidateA) && !existsSync(candidateB)) missing.push(ref);
  }
  return { checked: refs.length, missing };
}

test("active guidance, design, and progress docs have zero broken doc/eval links", async () => {
  let totalChecked = 0;
  /** @type {string[]} */
  const allMissing = [];
  for (const rel of DOC_FILES) {
    const content = await readFile(path.join(repoRoot, rel), "utf8");
    const { checked, missing } = findBrokenDocPaths(content);
    totalChecked += checked;
    for (const item of missing) allMissing.push(`${rel}: ${item}`);
  }
  assert.ok(totalChecked >= 50, `expected >= 50 referenced doc/eval paths, checked only ${totalChecked}`);
  assert.deepEqual(allMissing, [], `broken links found:\n${allMissing.join("\n")}`);
});

test("findBrokenDocPaths catches a synthetic dangling link (negative control)", () => {
  const result = findBrokenDocPaths("See docs/superpowers/plans/nonexistent-plan-9999.md for details.");
  assert.equal(result.checked, 1);
  assert.deepEqual(result.missing, ["docs/superpowers/plans/nonexistent-plan-9999.md"]);
});
