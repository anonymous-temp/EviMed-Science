// Project instructions (owner, 2026-12-11): saved per project, handed to the kernel's own instruction row through the
// runtime's DSH home, never read from the workspace the model can write.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import fc from "fast-check";

import { PROJECT_INSTRUCTIONS_MAX_BYTES, RUNTIME_INSTRUCTIONS_FILE, normalizeProjectInstructions, readProjectInstructions, saveProjectInstructions, syncProjectInstructionsFile } from "../src/projectInstructions.mjs";
import { createWebApiApp } from "../src/server.mjs";

async function withProject(fn) {
  const root = await mkdtemp(path.join(tmpdir(), "os-project-instructions-"));
  const project = { id: "p1", userId: "u1", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.metaDir, { recursive: true });
  await mkdir(project.workspaceDir, { recursive: true });
  try { await fn(project); } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
}

test("project instructions: saved text is what the kernel's home receives, and clearing them removes the file", async () => {
  await withProject(async (project) => {
    assert.deepEqual(await readProjectInstructions(project), { text: "", updatedAt: null });
    const home = path.join(project.rootDir, "runtime", "container-runtime", "dsh-home");
    await mkdir(home, { recursive: true });
    const saved = await saveProjectInstructions(project, "\r\n回答用中文。\r\n表格保留两位小数。\r\n\r\n");
    assert.equal(saved.text, "回答用中文。\n表格保留两位小数。", "line endings normalised, the text as saved");
    assert.ok(saved.updatedAt);
    assert.equal(await syncProjectInstructionsFile(project, home), "written");
    assert.equal(await readFile(path.join(home, RUNTIME_INSTRUCTIONS_FILE), "utf8"), "回答用中文。\n表格保留两位小数。\n");
    // Nothing lands in the workspace: an AGENTS.md there is material, not an instruction.
    await assert.rejects(stat(path.join(project.workspaceDir, RUNTIME_INSTRUCTIONS_FILE)));
    assert.deepEqual(await saveProjectInstructions(project, "   "), { text: "", updatedAt: null });
    assert.equal(await syncProjectInstructionsFile(project, home), "removed");
    await assert.rejects(stat(path.join(home, RUNTIME_INSTRUCTIONS_FILE)), "an empty file would still render as an empty section");
    // A remote runtime's writer cannot remove a file: it is given an empty one.
    /** @type {string[]} */ const written = [];
    assert.equal(await syncProjectInstructionsFile(project, "/remote/home", { hostHome: false, writeFile: async (_root, file, content) => { written.push(`${file}=${content}`); } }), "emptied");
    assert.deepEqual(written, [`/remote/home/${RUNTIME_INSTRUCTIONS_FILE}=`]);
  });
});

test("project instructions property: any text within the kernel's budget round-trips; past it, or not text, is refused", () => {
  fc.assert(fc.property(fc.string({ maxLength: 400 }), (value) => {
    if (value.includes("\u0000")) return assert.throws(() => normalizeProjectInstructions(value), /NUL/);
    const kept = normalizeProjectInstructions(value);
    assert.equal(kept, value.replace(/\r\n?/g, "\n").trim());
    assert.equal(normalizeProjectInstructions(kept), kept, "normalising is idempotent");
  }), { numRuns: 200 });
  assert.throws(() => normalizeProjectInstructions("字".repeat(PROJECT_INSTRUCTIONS_MAX_BYTES)), (error) => /** @type {any} */ (error).code === "project_instructions_too_large");
  for (const value of [null, 3, ["a"], { text: "a" }]) assert.throws(() => normalizeProjectInstructions(value), /must be text/);
});

test("project instructions route: read, saved, refused past the budget, and never a field it does not know", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-project-instructions-route-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { "X-Open-Science-Project": "default", "Content-Type": "application/json" };
  try {
    const empty = await (await fetch(`${base}/api/projects/default/instructions`, { headers })).json();
    assert.deepEqual({ text: empty.data.text, updatedAt: empty.data.updatedAt }, { text: "", updatedAt: null });
    assert.equal(empty.data.maxBytes, PROJECT_INSTRUCTIONS_MAX_BYTES);
    const saved = await fetch(`${base}/api/projects/default/instructions`, { method: "PUT", headers, body: JSON.stringify({ text: "回答用中文。" }) });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).data.text, "回答用中文。");
    const reread = await (await fetch(`${base}/api/projects/default/instructions`, { headers })).json();
    assert.equal(reread.data.text, "回答用中文。", "a person sees their own write right after making it");
    // R11: a text of exactly the budget is saved and reads back within it.
    const exact = "字".repeat(Math.floor(PROJECT_INSTRUCTIONS_MAX_BYTES / 3)) + "a".repeat(PROJECT_INSTRUCTIONS_MAX_BYTES % 3);
    assert.equal(Buffer.byteLength(exact, "utf8"), PROJECT_INSTRUCTIONS_MAX_BYTES);
    const atBudget = await fetch(`${base}/api/projects/default/instructions`, { method: "PUT", headers, body: JSON.stringify({ text: exact }) });
    assert.equal(atBudget.status, 200);
    const back = (await (await fetch(`${base}/api/projects/default/instructions`, { headers })).json()).data.text;
    assert.ok(Buffer.byteLength(back, "utf8") <= PROJECT_INSTRUCTIONS_MAX_BYTES, "what comes back fits the budget it was saved under");
    const tooLarge = await fetch(`${base}/api/projects/default/instructions`, { method: "PUT", headers, body: JSON.stringify({ text: "字".repeat(PROJECT_INSTRUCTIONS_MAX_BYTES) }) });
    assert.equal(tooLarge.status, 413);
    const unknown = await fetch(`${base}/api/projects/default/instructions`, { method: "PUT", headers, body: JSON.stringify({ text: "x", scope: "all" }) });
    assert.equal(unknown.status, 400);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
