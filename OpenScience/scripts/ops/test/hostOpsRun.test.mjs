// B1-2c: a host ops script started through host-ops-run.mjs has its dependency link, or fails by name at once.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ops = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (args) => new Promise((resolve) => execFile(process.execPath, args, { encoding: "utf8" }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));

/** A release tree as a git archive leaves it: sources, no node_modules. */
async function release({ domain = true } = {}) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "host-ops-run-"));
  const rel = path.join(root, "OpenScience");
  for (const dir of ["", "packages", "packages/domain", "apps", "apps/server", "apps/server/src", "scripts", "scripts/ops"]) {
    await mkdir(path.join(rel, dir), { recursive: true }); await chmod(path.join(rel, dir), 0o755);
  }
  await chmod(root, 0o755);
  if (domain) {
    await writeFile(path.join(rel, "packages/domain/package.json"), JSON.stringify({ name: "@evimed/domain", type: "module", exports: { ".": "./index.mjs" } }));
    await writeFile(path.join(rel, "packages/domain/index.mjs"), "export const VOCABULARY = 'ok';\n");
  }
  for (const name of ["internalProjects.mjs", "security.mjs"]) await writeFile(path.join(rel, "apps/server/src", name), "import '@evimed/domain';\n");
  // The preparer refuses group-writable sources, whatever this process's umask is.
  for (const file of ["packages/domain/package.json", "packages/domain/index.mjs", "apps/server/src/internalProjects.mjs", "apps/server/src/security.mjs"]) {
    await chmod(path.join(rel, file), 0o644).catch(() => {});
  }
  for (const name of ["host-ops-run.mjs", "prepare-host-ops-dependencies.mjs"]) await copyFile(path.join(ops, name), path.join(rel, "scripts/ops", name));
  await writeFile(path.join(rel, "scripts/ops/probe.mjs"), "import { VOCABULARY } from '@evimed/domain';\nconsole.log(VOCABULARY, process.argv.slice(2).join(','));\n");
  return { root, rel, wrapper: path.join(rel, "scripts/ops/host-ops-run.mjs"), direct: path.join(rel, "scripts/ops/probe.mjs") };
}

test("B1-2c: the script alone dies on the missing link; through the wrapper it runs with its own arguments (pinned 8cf7 case)", async () => {
  const r = await release();
  try {
    const bare = await run([r.direct, "a"]);
    assert.notEqual(bare.code, 0);
    assert.match(bare.stderr, /ERR_MODULE_NOT_FOUND/);
    const wrapped = await run([r.wrapper, "probe.mjs", "a", "b"]);
    assert.equal(wrapped.code, 0, wrapped.stderr);
    assert.equal(wrapped.stdout.trim(), "ok a,b");
    assert.match(wrapped.stderr, /host_ops_dependency_prepared/);
    // Idempotent: the second start prepares nothing and says nothing.
    const again = await run([r.wrapper, "probe.mjs"]);
    assert.equal(again.code, 0); assert.equal(again.stderr, "");
  } finally { await rm(r.root, { recursive: true, force: true }); }
});

test("B1-2c: a tree whose resolver cannot be prepared fails at once by name and the script never starts", async () => {
  const r = await release({ domain: false });
  try {
    const result = await run([r.wrapper, "probe.mjs"]);
    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.stderr.trim().split("\n").at(-1)).errorCode, "host_ops_dependency_missing");
    assert.equal(result.stdout, "");
  } finally { await rm(r.root, { recursive: true, force: true }); }
});

test("B1-2c: only a sibling script file name is accepted, over generated names", async () => {
  const r = await release();
  try {
    const bad = ["", "../x.mjs", "/etc/passwd", "sub/probe.mjs", "probe.js", ".hidden.mjs", "host-ops-run.mjs", "a b.mjs", "probe.mjs/../probe.mjs"];
    for (const name of bad) {
      const result = await run([r.wrapper, ...(name ? [name] : [])]);
      assert.equal(result.code, 2, `${JSON.stringify(name)} is refused`);
      assert.equal(JSON.parse(result.stderr.trim()).errorCode, "host_ops_script_invalid");
    }
  } finally { await rm(r.root, { recursive: true, force: true }); }
});
