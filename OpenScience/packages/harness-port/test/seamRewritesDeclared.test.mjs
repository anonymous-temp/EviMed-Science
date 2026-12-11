// N10 (2026-12-11): every place the port rewrites a kernel object in place is a seam, and a seam is declared in
// `seam-manifest.json` with its removal condition, so a kernel upgrade that breaks it has a line to read. The audit found
// two `execute` rewrites (engine tools, memory tools) that were not declared while a third rewrite (tool resolution) was.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { decorateEngineToolContext } from "../src/engineContext.mjs";

const root = new URL("../", import.meta.url);

test("N10: every in-place rewrite of a kernel tool definition the port makes is declared in the seam manifest", async () => {
  const manifest = JSON.parse(await readFile(new URL("seam-manifest.json", root), "utf8"));
  const notes = Object.values(manifest.notes).map(String).join("\n");
  const files = ["index.mjs", ...(await readdir(new URL("src/", root))).filter((name) => name.endsWith(".mjs")).map((name) => `src/${name}`)];
  /** @type {string[]} */
  const rewriting = [];
  for (const file of files) {
    const source = await readFile(new URL(file, root), "utf8");
    // An assignment to a kernel definition's `execute`, outside the restore of a value the port itself put there.
    if (/\bdefinition\.execute\s*=\s*wrapped\b/.test(source)) rewriting.push(file);
  }
  assert.ok(rewriting.length >= 2, `the scan found the rewrites it exists for: ${JSON.stringify(rewriting)}`);
  for (const file of rewriting) {
    assert.ok(notes.includes(file), `${file} rewrites a kernel tool definition and no seam-manifest note names it`);
  }
});

test("N10: an engine tool whose definition cannot be rewritten is reported, and runs as the kernel built it", async () => {
  /** @type {Array<[string, string]>} */
  const reported = [];
  const frozen = Object.freeze({ name: "mcp__evimed__research_calculate", execute: async (/** @type {any} */ args) => ({ args }) });
  const open = { name: "mcp__evimed__kb_search", execute: async (/** @type {any} */ args) => ({ args }) };
  const definitions = new Map([[frozen.name, frozen], [open.name, open]]);
  const openOriginal = open.execute;
  const ctx = { tools: { get: (/** @type {string} */ name) => definitions.get(name) }, on: () => () => {} };
  const dispose = decorateEngineToolContext(ctx, (name, reason) => reported.push([name, reason]));
  assert.deepEqual(reported.map(([name]) => name), ["mcp__evimed__research_calculate"]);
  assert.equal(await frozen.execute({ x: 1 }).then((result) => result.args.x), 1, "the frozen tool still runs");
  assert.notEqual(open.execute, openOriginal, "a definition that can be rewritten is");
  dispose();
  assert.equal(open.execute, openOriginal, "and is restored when the row is disposed");
});
