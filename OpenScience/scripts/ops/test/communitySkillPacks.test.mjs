import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import {
  methodPurpose,
  methodRPackages,
  methodTable,
  methodTargets,
  packIntakeFailures,
  provenance,
  withMethodTable,
} from "../../dev/community-skill-packs.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const communityDir = path.join(repoRoot, "runtime/skills/community");
const manifest = JSON.parse(readFileSync(path.join(communityDir, "sources.json"), "utf8"));

const withTree = (/** @type {(dir: string) => void} */ build) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "skill-pack-"));
  try { build(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test("a method nested in another listed method stays inside its parent's copy; the others land by their last segment", () => {
  const targets = methodTargets(["admiral/admiral-adae", "admiral", "group-sequential-design", "awesome/Academic Writing/cover-letter-drafter"]);
  assert.deepEqual(targets.map((row) => row.target), [
    "methods/admiral/admiral-adae", "methods/admiral", "methods/group-sequential-design", "methods/cover-letter-drafter",
  ]);
  assert.deepEqual(targets.map((row) => row.nested), [true, false, false, false]);
  assert.throws(() => methodTargets(["a/ttest", "b/ttest"]), /two methods land at methods\/ttest/);
});

test("a table cell is the first clause of an upstream description, before its trigger list", () => {
  assert.equal(methodPurpose("R语言医学统计：t检验。涵盖单样本t检验。TRIGGER when user mentions t检验"), "R语言医学统计：t检验。涵盖单样本t检验。");
  assert.equal(methodPurpose("Derives an ADaM dataset. Use when the user asks for ADSL."), "Derives an ADaM dataset.");
  assert.ok(methodPurpose("x".repeat(400)).endsWith("…"));
  assert.ok(!methodPurpose("a | b").includes("|"), "a pipe would break the Markdown table");
});

test("the R packages a method loads come from its R files and R fences, not from a nested method or a one-letter name", () => withTree((dir) => {
  mkdirSync(path.join(dir, "child"), { recursive: true });
  writeFileSync(path.join(dir, "METHOD.md"), "# m\n\n```r\nlibrary(survminer)\nrms::cph(y ~ x)\np::q\n```\n\n```python\nimport rms\n```\n");
  writeFileSync(path.join(dir, "fit.R"), "suppressPackageStartupMessages(require('psych'))\n# library(commented)\n");
  writeFileSync(path.join(dir, "child", "METHOD.md"), "```r\nlibrary(admiral)\n```\n");
  assert.deepEqual(methodRPackages(dir), ["psych", "rms", "survminer"]);
}));

test("the generated table replaces only its own block and names each method's file", () => withTree((dir) => {
  mkdirSync(path.join(dir, "methods/ttest"), { recursive: true });
  writeFileSync(path.join(dir, "methods/ttest/METHOD.md"), "---\nname: medical-stat-ttest\ndescription: \"R语言医学统计：t检验，比较一到两组均值。TRIGGER when t\"\n---\n```r\nlibrary(stats)\nlibrary(notInstalledAnywhere)\n```\n");
  const table = methodTable(dir, methodTargets(["basic-stats/ttest"]));
  assert.match(table, /\| medical-stat-ttest \| R语言医学统计：t检验，比较一到两组均值。 \| `methods\/ttest\/METHOD\.md` \| notInstalledAnywhere \|/);
  const body = "# Pack\n\nintro\n\n<!-- methods:begin -->\n<!-- methods:end -->\n\ntail\n";
  const written = withMethodTable(body, table);
  assert.ok(written.startsWith("# Pack\n\nintro\n\n") && written.endsWith("\n\ntail\n"));
  assert.equal(withMethodTable(written, table), written, "regenerating is a fixed point");
  assert.throws(() => withMethodTable("# no block", table), /no <!-- methods:begin/);
}));

test("every vendored pack passes its intake: methods present and renamed, table and provenance current, no connector named", () => {
  assert.ok(manifest.packs.length >= 4);
  for (const pack of manifest.packs) {
    assert.match(pack.commit, /^[0-9a-f]{40}$/, `${pack.name}.commit`);
    assert.ok(pack.methods.length > 0 && pack.screening && pack.why, `${pack.name} says what it took, how it was screened and why`);
    for (const row of pack.left ?? []) assert.ok(row.path && row.reason, `${pack.name}: every method left out has a reason`);
    assert.deepEqual(packIntakeFailures(pack, communityDir, () => []), [], pack.name);
    assert.equal(readFileSync(path.join(communityDir, pack.name, "PROVENANCE.md"), "utf8"), provenance(pack));
  }
});

test("the vendoring check passes for the whole community root", () => {
  const result = spawnSync(process.execPath, [path.join(repoRoot, "scripts/dev/vendor-community-skills.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /pack\(s\) of \d+ method\(s\)/);
});

test("the medical component catalogue's data is the file its record describes, and every row passed the screen", () => {
  const dir = path.join(repoRoot, "runtime/skills/core/medical-component-catalogue/data");
  const meta = JSON.parse(readFileSync(path.join(dir, "catalogue.meta.json"), "utf8"));
  const bytes = readFileSync(path.join(dir, meta.data.file));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), meta.data.sha256);
  const rows = gunzipSync(bytes).toString("utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(rows.length, meta.entries.kept);
  assert.match(meta.source.commit, /^[0-9a-f]{40}$/);
  /** @type {Record<string, number>} */ const byType = {};
  for (const row of rows) {
    byType[row.type] = (byType[row.type] ?? 0) + 1;
    assert.match(row.commit, /^[0-9a-f]{40}$/, row.id);
    assert.ok(row.quality >= 3, `${row.id} is above the quality floor`);
    if (row.type === "skill") assert.ok(typeof row.path === "string" && row.repository.includes("/"), `${row.id} carries import coordinates`);
  }
  assert.deepEqual(byType, meta.entries.byType);
});

test("the catalogue search finds by every word and says when it fell back to some", () => {
  const script = path.join(repoRoot, "runtime/skills/core/medical-component-catalogue/scripts/search_catalogue.py");
  const run = (/** @type {string[]} */ args) => JSON.parse(spawnSync("python3", ["-I", script, ...args], { encoding: "utf8" }).stdout);
  const found = run(["--query", "cover letter", "--limit", "5"]);
  assert.ok(found.matched > 0 && !found.partial);
  assert.ok(found.results.every((/** @type {any} */ row) => /cover/i.test(JSON.stringify(row)) && /letter/i.test(JSON.stringify(row))));
  assert.ok(found.results.some((/** @type {any} */ row) => row.type === "skill" && /commit [0-9a-f]{40}/.test(row.coordinates)));
  const partial = run(["--query", "cover zzzunmatchedzzz"]);
  assert.ok(partial.partial && partial.matched > 0);
});
