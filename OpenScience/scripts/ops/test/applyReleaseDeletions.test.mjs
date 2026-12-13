// R-DEAD Step 0: every deleted path of the repository reaches the host's release tree, and none leaves the tree.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fixtureGitEnv } from "./deltaFixture.mjs";
import { fileURLToPath } from "node:url";

const ops = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apply = path.join(ops, "apply-release-deletions.sh");
const makeArchive = path.join(ops, "make-delta-archive.sh");
const HEADER = "# evimed-delta-deleted v2: paths relative to the repository root";
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const exists = (file) => stat(file).then(() => true, () => false);
const bash = (args, options = {}) => new Promise((resolve) => execFile("bash", args, { encoding: "utf8", ...options }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })));

async function tree(files) {
  const root = await mkdtemp(path.join(tmpdir(), "deletions-"));
  const release = path.join(root, "release");
  for (const file of files) { await mkdir(path.dirname(path.join(release, file)), { recursive: true }); await writeFile(path.join(release, file), "x\n"); }
  return { root, release, list: async (lines, header = HEADER) => { const file = path.join(root, "DELETED"); await writeFile(file, `${header === null ? "" : header + "\n"}${lines.join("\n")}${lines.length ? "\n" : ""}`); return file; } };
}

test("Step 0: a file deleted under 项目代码/ is removed, as is one under OpenScience/ (pinned: the old list kept only OpenScience/)", async () => {
  const t = await tree(["OpenScience/apps/web/src/Dead.tsx", "OpenScience/apps/web/src/Live.tsx", "项目代码/meta/start.py", "项目代码/meta/new_meta/main.py", "项目代码/service-kit/a.py"]);
  try {
    const list = await t.list(["OpenScience/apps/web/src/Dead.tsx", "项目代码/meta/start.py", "项目代码/service-kit/a.py", "docs/not-in-the-release.md"]);
    const result = await bash([apply, t.release, list]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /deleted 项目代码\/meta\/start\.py/);
    assert.match(result.stdout, /deleted 3, already absent 1/);
    for (const gone of ["OpenScience/apps/web/src/Dead.tsx", "项目代码/meta/start.py", "项目代码/service-kit/a.py"]) assert.equal(await exists(path.join(t.release, gone)), false, gone);
    for (const kept of ["OpenScience/apps/web/src/Live.tsx", "项目代码/meta/new_meta/main.py"]) assert.equal(await exists(path.join(t.release, kept)), true, kept);
    // The directory a deletion emptied is gone, up to the top-level directory and no further.
    assert.equal(await exists(path.join(t.release, "项目代码/service-kit")), false);
    assert.equal(await exists(path.join(t.release, "项目代码")), true);
    // Idempotent.
    assert.match((await bash([apply, t.release, list])).stdout, /deleted 0, already absent 4/);
  } finally { await rm(t.root, { recursive: true, force: true }); }
});

test("Step 0: a list without its version header is refused whole, so an old-style list cannot read as 'already gone'", async () => {
  const t = await tree(["OpenScience/apps/web/src/Dead.tsx"]);
  try {
    for (const header of [null, "# something else", ""]) {
      const result = await bash([apply, t.release, await t.list(["apps/web/src/Dead.tsx"], header)]);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /lacks its first line/);
    }
    assert.equal(await exists(path.join(t.release, "OpenScience/apps/web/src/Dead.tsx")), true);
  } finally { await rm(t.root, { recursive: true, force: true }); }
});

test("Step 0: a path that leaves the release directory is refused before anything is removed (generated paths)", async () => {
  const t = await tree(["OpenScience/keep.txt", "项目代码/keep.txt"]);
  const outside = path.join(t.root, "outside");
  await mkdir(outside); await writeFile(path.join(outside, "secret.txt"), "not the release's");
  await symlink(outside, path.join(t.release, "项目代码/linked"));
  try {
    const hostile = ["../outside/secret.txt", "/etc/hostname", "OpenScience/../../outside/secret.txt", "项目代码/linked/secret.txt", "OpenScience//keep.txt", "OpenScience/./keep.txt",
      "项目代码", "OpenScience/a\\b", "OpenScience/a\tb", ""];
    const next = rng(11);
    for (let i = 0; i < 20; i += 1) hostile.push(`${"../".repeat(1 + Math.floor(next() * 4))}outside/secret.txt`);
    for (const bad of hostile) {
      // A good line first: a refused list removes nothing, not even what came before the bad line.
      const result = await bash([apply, t.release, await t.list(["OpenScience/keep.txt", bad])]);
      assert.notEqual(result.code, 0, JSON.stringify(bad));
      assert.match(result.stderr, /refusing/, JSON.stringify(bad));
      assert.equal(await exists(path.join(t.release, "OpenScience/keep.txt")), true, `${JSON.stringify(bad)} left the first line applied`);
      assert.equal(await readFile(path.join(outside, "secret.txt"), "utf8"), "not the release's");
    }
    assert.deepEqual((await readdir(outside)).sort(), ["secret.txt"]);
  } finally { await rm(t.root, { recursive: true, force: true }); }
});

test("Step 0: a name that merely contains two dots is an ordinary file name, not a traversal", async () => {
  const t = await tree(["项目代码/meta/a..b.py"]);
  try {
    const result = await bash([apply, t.release, await t.list(["项目代码/meta/a..b.py"])]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(await exists(path.join(t.release, "项目代码/meta/a..b.py")), false);
  } finally { await rm(t.root, { recursive: true, force: true }); }
});

test("make-delta-archive: the archive carries changed files, every deleted path (项目代码 included, unquoted) and the header", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "delta-archive-"));
  const env = fixtureGitEnv(dir);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { env, cwd: dir, encoding: "utf8" });
  try {
    git("init", "-q");
    for (const [file, text] of [["OpenScience/a.txt", "a\n"], ["OpenScience/gone.txt", "g\n"], ["项目代码/meta/start.py", "s\n"], ["项目代码/meta/keep.py", "k\n"], ["docs/old.md", "d\n"]]) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true }); await writeFile(path.join(dir, file), text);
    }
    git("add", "-A"); git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD").trim();
    await writeFile(path.join(dir, "OpenScience/a.txt"), "a2\n");
    await writeFile(path.join(dir, "项目代码/meta/new.py"), "n\n");
    await rm(path.join(dir, "OpenScience/gone.txt")); await rm(path.join(dir, "项目代码/meta/start.py")); await rm(path.join(dir, "docs/old.md"));
    git("add", "-A"); git("commit", "-qm", "change");
    const out = path.join(dir, "..", `delta-${process.pid}.tgz`);
    const made = await bash([makeArchive, base, out], { env, cwd: dir });
    assert.equal(made.code, 0, made.stderr);
    const listing = execFileSync("tar", ["-tzf", out], { encoding: "utf8" }).split("\n").filter(Boolean);
    assert.ok(listing.includes("src/OpenScience/a.txt") && listing.includes("src/项目代码/meta/new.py") && listing.includes("src/DELETED"), listing.join(","));
    assert.ok(!listing.includes("src/项目代码/meta/keep.py"), "an unchanged file is not carried");
    const extract = path.join(dir, "..", `extract-${process.pid}`);
    await mkdir(extract);
    execFileSync("tar", ["-xzf", out, "-C", extract]);
    const deleted = (await readFile(path.join(extract, "src/DELETED"), "utf8")).split("\n");
    assert.equal(deleted[0], HEADER);
    assert.deepEqual(deleted.slice(1).filter(Boolean).sort(), ["OpenScience/gone.txt", "docs/old.md", "项目代码/meta/start.py"]);
    await rm(extract, { recursive: true, force: true }); await rm(out, { force: true });
    // Nothing changed: no archive, by name.
    const empty = await bash([makeArchive, "HEAD", path.join(dir, "e.tgz")], { env, cwd: dir });
    assert.notEqual(empty.code, 0);
    assert.match(empty.stderr, /changes nothing/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("delta fixture commits cannot use an inherited repository or index", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "git-isolation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, "fixture"), decoy = path.join(root, "outside");
  await mkdir(cwd);
  await mkdir(decoy);
  const env = fixtureGitEnv(cwd, {
    PATH: process.env.PATH, GIT_DIR: path.join(decoy, "git"),
    GIT_WORK_TREE: decoy, GIT_INDEX_FILE: path.join(decoy, "index"),
  });
  const git = (...args) => execFileSync("git", args, { env, cwd, encoding: "utf8" });
  git("init", "-q");
  await writeFile(path.join(cwd, "test.txt"), "test");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "test");
  assert.deepEqual(await readdir(decoy), []);
  assert.equal(git("ls-files").trim(), "test.txt");
  assert.equal(git("rev-parse", "--git-dir").trim(), ".git");
});
