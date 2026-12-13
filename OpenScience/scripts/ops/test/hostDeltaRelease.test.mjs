// host-delta-release.sh end to end on a temporary host tree with a fake docker: what the delta does to the seeded tree.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fixtureGitEnv } from "./deltaFixture.mjs";
import { fileURLToPath } from "node:url";

process.umask(0o022);
const ops = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OLD = "7e069ece61a7", NEW = "8cf7ad4b561a";
const exists = (file) => stat(file).then(() => true, () => false);
const put = async (file, text = "x\n", mode = 0o644) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); await chmod(file, mode); };

async function scene() {
  const base = await mkdtemp(path.join(await realpath(tmpdir()), "delta-release-"));
  const repo = path.join(base, "repo"), host = path.join(base, "host");
  const env = fixtureGitEnv(repo);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { env, cwd: repo, encoding: "utf8" });
  await mkdir(repo, { recursive: true });
  git("init", "-q");
  // The repository: the scripts the delta runs from the tree, the runtime Dockerfile pins, the sources.
  const copy = async (name) => put(path.join(repo, "OpenScience/scripts/ops", name), await readFile(path.join(ops, name), "utf8"));
  for (const name of ["apply-release-deletions.sh", "prepare-host-ops-dependencies.mjs", "release-tree-links.mjs", "result-replay-deployment.mjs"]) await copy(name);
  await put(path.join(repo, "OpenScience/deploy/runtime-dsh/Dockerfile"), "ARG DSH_VERSION=9.9.9-alpha.1\nARG DSH_CORDIS_VERSION=4.0.5\nARG UV_VERSION=0.9.1\n");
  await put(path.join(repo, "OpenScience/packages/domain/package.json"), JSON.stringify({ name: "@evimed/domain", type: "module", exports: { ".": "./index.mjs" } }));
  await put(path.join(repo, "OpenScience/packages/domain/index.mjs"), "export {};\n");
  for (const name of ["internalProjects.mjs", "security.mjs"]) await put(path.join(repo, "OpenScience/apps/server/src", name), "import '@evimed/domain';\n");
  await put(path.join(repo, "OpenScience/apps/web/src/Dead.tsx"), "dead\n");
  await put(path.join(repo, "OpenScience/apps/web/src/Live.tsx"), "live 1\n");
  await put(path.join(repo, "项目代码/meta/start.py"), "stale engine file\n");
  await put(path.join(repo, "项目代码/meta/new_meta/main.py"), "main 1\n");
  git("add", "-A"); git("commit", "-qm", "old");
  const old = git("rev-parse", "HEAD").trim();
  await put(path.join(repo, "OpenScience/apps/web/src/Live.tsx"), "live 2\n");
  await put(path.join(repo, "项目代码/meta/new_meta/main.py"), "main 2\n");
  git("rm", "-q", "OpenScience/apps/web/src/Dead.tsx", "项目代码/meta/start.py");
  git("add", "-A"); git("commit", "-qm", "new");
  // The host: the live release as it is checked out at OLD, plus what makes it the hand-cut kind.
  const live = path.join(host, "releases", OLD);
  await mkdir(live, { recursive: true });
  execFileSync("bash", ["-c", `git archive ${old} | tar -x -C "${live}"`], { env, cwd: repo, stdio: "pipe" });
  const prior = path.join(host, "releases/6a5b4ccbab21");
  await put(path.join(prior, "monitoring/prometheus.json"), "{\"from\":\"prior\"}\n");
  await mkdir(path.join(live, "OpenScience/deploy/web"), { recursive: true });
  await symlink(path.join(prior, "monitoring"), path.join(live, "OpenScience/deploy/web/monitoring"));
  await put(path.join(live, "OpenScience/deploy/web/.env"), `OPEN_SCIENCE_RELEASE_ID=evimed-${OLD}-1\nOPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE=open-science-runtime:dsh-9.9.9-alpha.1-uv-0.9.1-${OLD}\nOPEN_SCIENCE_DSH_VERSION=9.9.9-alpha.1\n`);
  for (const dir of [host, path.join(host, "releases"), live, path.join(live, "OpenScience"), path.join(live, "OpenScience/packages"), path.join(live, "OpenScience/packages/domain")]) await chmod(dir, 0o755);
  await put(path.join(host, `shared/ops-source-${OLD}/compose.builtin.override.yml`), `x: ${host}/releases/${OLD}/a\n`);
  await put(path.join(host, `shared/ops-source-${OLD}/compose.host.override.yml`), `x: ${host}/releases/${OLD}/b\n`);
  const bin = path.join(base, "bin");
  await put(path.join(bin, "docker"), `#!/bin/sh
echo "$@" >> "${base}/docker.log"
case "$1 $2" in
  "image inspect") case "$*" in *RootFS.Layers*) echo 5 ;; *) echo "$3 id=sha256:fake" ;; esac ;;
  *) : ;;
esac
`, 0o755);
  const archive = path.join(base, "delta.tgz");
  execFileSync("bash", [path.join(ops, "make-delta-archive.sh"), old, archive], { env, cwd: repo, stdio: "pipe" });
  return { base, host, live, archive, repo };
}

const run = (s, archive = s.archive) => new Promise((resolve) => execFile("bash", [path.join(ops, "host-delta-release.sh"), OLD, NEW, "f".repeat(40), "2026-12-11T00:00:00.000Z", archive], {
  env: { PATH: `${path.join(s.base, "bin")}:${path.dirname(process.execPath)}:${process.env.PATH}`, EVIMED_ROOT: s.host, EVIMED_BUILD_LOG_DIR: path.join(s.base, "logs") }, encoding: "utf8", timeout: 60_000,
}, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));

test("Step 0 and B1-5b end to end: deleted engine and web files leave the seeded tree, an outbound link is a copy and the previous release is untouched", async () => {
  const s = await scene();
  try {
    const out = await run(s);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    const dst = path.join(s.host, "releases", NEW);
    assert.equal(await exists(path.join(dst, "项目代码/meta/start.py")), false, "the stale engine file is gone (the old list kept only OpenScience/)");
    assert.equal(await exists(path.join(dst, "OpenScience/apps/web/src/Dead.tsx")), false);
    assert.equal(await readFile(path.join(dst, "项目代码/meta/new_meta/main.py"), "utf8"), "main 2\n");
    assert.equal(await readFile(path.join(dst, "OpenScience/apps/web/src/Live.tsx"), "utf8"), "live 2\n");
    // The link was replaced by a copy before the overlay, and the release it pointed into still holds its own bytes.
    const monitoring = path.join(dst, "OpenScience/deploy/web/monitoring");
    assert.equal(await readFile(path.join(monitoring, "prometheus.json"), "utf8"), "{\"from\":\"prior\"}\n");
    assert.equal((await readdir(path.join(dst, "OpenScience/deploy/web"))).includes("monitoring"), true);
    // The tree is born prepared (B1-2c) and the live release was not touched.
    assert.equal(await exists(path.join(dst, "OpenScience/node_modules/@evimed/domain")), true);
    assert.equal(await exists(path.join(s.live, "项目代码/meta/start.py")), true);
    assert.match(out.stdout, /deleted 项目代码\/meta\/start\.py/);
    // The host override follows the release too.
    assert.equal(await readFile(path.join(s.host, `shared/ops-source-${NEW}/compose.host.override.yml`), "utf8"), `x: ${s.host}/releases/${NEW}/b\n`);
    assert.match(await readFile(path.join(s.host, `shared/ops-source-${NEW}/compose.builtin.override.yml`), "utf8"), new RegExp(`releases/${NEW}/a`));
  } finally { await rm(s.base, { recursive: true, force: true }); }
});

test("Step 0: an archive without its deleted-paths list, an empty archive and a missing one are refused by name before a tree is seeded", async () => {
  const s = await scene();
  try {
    const noList = path.join(s.base, "no-list.tgz");
    const work = path.join(s.base, "work");
    await mkdir(path.join(work, "src/OpenScience"), { recursive: true });
    await writeFile(path.join(work, "src/OpenScience/x.txt"), "x\n");
    execFileSync("tar", ["-czf", noList, "-C", work, "src"]);
    const refused = await run(s, noList);
    assert.equal(refused.code, 1);
    assert.match(refused.stdout, /the delta archive has no src\/DELETED/);
    await rm(path.join(s.host, "releases", NEW), { recursive: true, force: true });
    await rm(path.join(s.host, "shared", `ops-source-${NEW}`), { recursive: true, force: true });
    const empty = path.join(s.base, "empty.tgz");
    execFileSync("tar", ["-czf", empty, "-T", "/dev/null"]);
    for (const archive of [empty, path.join(s.base, "missing.tgz")]) {
      const result = await run(s, archive);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /missing or holds no files; refusing/);
      assert.equal(await exists(path.join(s.host, "releases", NEW)), false, "nothing was seeded");
    }
  } finally { await rm(s.base, { recursive: true, force: true }); }
});
