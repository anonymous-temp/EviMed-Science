// B1-5b: a release tree must not depend on another release's directory through a link.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findOutboundLinks, materializeOutboundLinks } from "../release-tree-links.mjs";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../release-tree-links.mjs");
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const run = (args) => new Promise((resolve) => execFile(process.execPath, [script, ...args], { encoding: "utf8" }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));

/** /srv/releases/{new,old}, /srv/shared: the 8cf7 shape, a tree whose monitoring config is a link into the previous release. */
async function layout() {
  const root = await mkdtemp(path.join(tmpdir(), "release-links-"));
  const fresh = path.join(root, "releases/8cf7"), old = path.join(root, "releases/7e06"), shared = path.join(root, "shared");
  for (const dir of [fresh, old, shared]) await mkdir(dir, { recursive: true });
  await mkdir(path.join(old, "OpenScience/deploy/web/monitoring/grafana"), { recursive: true });
  await writeFile(path.join(old, "OpenScience/deploy/web/monitoring/prometheus.json"), "{\"from\":\"7e06\"}\n");
  await writeFile(path.join(old, "OpenScience/deploy/web/monitoring/grafana/dash.json"), "{}\n");
  await mkdir(path.join(fresh, "OpenScience/deploy/web"), { recursive: true });
  await mkdir(path.join(fresh, "OpenScience/packages/domain"), { recursive: true });
  await writeFile(path.join(fresh, "OpenScience/packages/domain/index.mjs"), "export {};\n");
  return { root, fresh, old, shared };
}

test("B1-5b: the 8cf7 shape is found, copied, and the previous release is left as it was (pinned)", async () => {
  const l = await layout();
  try {
    await symlink(path.join(l.old, "OpenScience/deploy/web/monitoring"), path.join(l.fresh, "OpenScience/deploy/web/monitoring"));
    const check = await run(["check", l.fresh]);
    assert.equal(check.code, 1);
    assert.match(check.stderr, /release_tree_link_leaves_tree: OpenScience\/deploy\/web\/monitoring -> /);
    const done = await run(["materialize", l.fresh]);
    assert.equal(done.code, 0, done.stderr);
    const copy = path.join(l.fresh, "OpenScience/deploy/web/monitoring");
    assert.equal((await lstat(copy)).isSymbolicLink(), false);
    assert.equal(await readFile(path.join(copy, "prometheus.json"), "utf8"), "{\"from\":\"7e06\"}\n");
    // Writing into the copy (the overlay) does not touch the previous release.
    await writeFile(path.join(copy, "prometheus.json"), "{\"from\":\"8cf7\"}\n");
    assert.equal(await readFile(path.join(l.old, "OpenScience/deploy/web/monitoring/prometheus.json"), "utf8"), "{\"from\":\"7e06\"}\n");
    assert.equal((await run(["check", l.fresh])).code, 0);
  } finally { await rm(l.root, { recursive: true, force: true }); }
});

test("B1-5b: over random link shapes, exactly the links that resolve outside the tree and the allowed prefixes are reported; materialize clears them", async () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const next = rng(seed);
    const l = await layout();
    try {
      await mkdir(path.join(l.fresh, "a/b"), { recursive: true });
      await writeFile(path.join(l.fresh, "a/real.txt"), "inside\n");
      await writeFile(path.join(l.shared, "s.txt"), "shared\n");
      await writeFile(path.join(l.old, "o.txt"), "old\n");
      const expected = new Set();
      const kinds = ["relative-inside", "absolute-inside", "outside-old", "shared", "dangling-inside", "dangling-outside-file"];
      for (let i = 0; i < 1 + Math.floor(next() * 6); i += 1) {
        const kind = kinds[Math.floor(next() * kinds.length)];
        const name = path.join("a/b", `link${i}`);
        const full = path.join(l.fresh, name);
        if (kind === "relative-inside") await symlink("../real.txt", full);
        else if (kind === "absolute-inside") await symlink(path.join(l.fresh, "a/real.txt"), full);
        else if (kind === "outside-old") { await symlink(path.join(l.old, "o.txt"), full); expected.add(name); }
        else if (kind === "shared") await symlink(path.join(l.shared, "s.txt"), full);
        else if (kind === "dangling-inside") await symlink("nowhere.txt", full);
        else { await symlink(path.join(l.old, "missing.txt"), full); expected.add(name); }
      }
      const found = findOutboundLinks(l.fresh, [l.shared]);
      assert.deepEqual(found.outbound.map((link) => link.path).sort(), [...expected].sort(), `seed ${seed}`);
      const dangling = found.outbound.filter((link) => link.resolved === null);
      if (dangling.length > 0) assert.throws(() => materializeOutboundLinks(l.fresh, [l.shared]), /release_tree_link_dangling/, `seed ${seed}: a dangling link is named, not skipped`);
      else {
        materializeOutboundLinks(l.fresh, [l.shared]);
        assert.deepEqual(findOutboundLinks(l.fresh, [l.shared]).outbound, [], `seed ${seed}`);
        for (const name of expected) assert.equal(await readFile(path.join(l.fresh, name), "utf8"), "old\n");
      }
      // Links that stay inside are never rewritten.
      for (const [name, want] of Object.entries({ "a/b/link0": "../real.txt" })) {
        const info = await lstat(path.join(l.fresh, name)).catch(() => null);
        if (info?.isSymbolicLink() && !expected.has(name)) assert.ok([want, path.join(l.fresh, "a/real.txt"), path.join(l.shared, "s.txt"), "nowhere.txt"].includes(await readlink(path.join(l.fresh, name))));
      }
    } finally { await rm(l.root, { recursive: true, force: true }); }
  }
});

test("B1-5b: an empty directory is not a release tree", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "release-links-"));
  try {
    assert.throws(() => findOutboundLinks(dir), /scanned_nothing/);
    assert.equal((await run(["check", dir])).code, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
