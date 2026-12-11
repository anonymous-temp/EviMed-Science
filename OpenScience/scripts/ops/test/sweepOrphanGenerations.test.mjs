// B1-1b: the orphan-generation sweep, over seeded random trees of live and dead owners.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { findOrphans, OWNER_NAMESPACES, PROJECT_NAMESPACES, sweep } from "../sweep-orphan-generations.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

async function tree(root, entries) {
  for (const entry of entries) {
    await mkdir(path.join(root, ".openscience", ...entry), { recursive: true });
    await writeFile(path.join(root, ".openscience", ...entry, "file"), "x");
  }
}

test("B1-1b: a generation dir whose account was deleted is an orphan, a live one is not (pinned case)", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "sweep-"));
  try {
    await tree(root, [
      ["patient-matching-generations", sha("gone"), sha("p1"), "g1"],
      ["patient-matching-generations", sha("alive"), sha("p-deleted"), "g1"],
      ["patient-matching-generations", sha("alive"), sha("p-live"), "g1"],
    ]);
    const live = { users: ["alive"], projects: [{ id: "p-live", userId: "alive" }] };
    const report = await sweep(root, live);
    assert.deepEqual(report.orphans.sort(), [
      path.join(".openscience/patient-matching-generations", sha("alive"), sha("p-deleted")),
      path.join(".openscience/patient-matching-generations", sha("gone")),
    ].sort());
    assert.deepEqual(report.removed, [], "a report removes nothing");
    const applied = await sweep(root, live, { apply: true });
    assert.equal(applied.removed.length, 2);
    assert.deepEqual((await sweep(root, live, { apply: true })).orphans, [], "a second run finds nothing");
    assert.deepEqual(await readdir(path.join(root, ".openscience/patient-matching-generations", sha("alive"))), [sha("p-live")]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("B1-1b: over random trees the sweep removes exactly the dead owners and dead projects and nothing else", async () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const next = rng(seed);
    const root = await mkdtemp(path.join(tmpdir(), "sweep-"));
    try {
      const users = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, i) => `u${seed}-${i}`);
      const live = { users: users.filter(() => next() < 0.6), projects: [] };
      if (live.users.length === 0) live.users.push(users[0]);
      const liveProjects = new Set();
      const expected = new Set();
      for (const user of users) {
        for (let p = 0; p < 3; p += 1) {
          const project = `${user}-p${p}`;
          const userLive = live.users.includes(user), projectLive = next() < 0.5;
          if (userLive && projectLive) { live.projects.push({ id: project, userId: user }); liveProjects.add(project); }
          for (const namespace of PROJECT_NAMESPACES) if (next() < 0.7) {
            await tree(root, [[namespace, sha(user), sha(project), "g"]]);
            if (!userLive) expected.add(path.join(".openscience", namespace, sha(user)));
            else if (!(projectLive)) expected.add(path.join(".openscience", namespace, sha(user), sha(project)));
          }
        }
        for (const namespace of OWNER_NAMESPACES) if (next() < 0.7) {
          await tree(root, [[namespace, sha(user), "x"]]);
          if (!live.users.includes(user)) expected.add(path.join(".openscience", namespace, sha(user)));
        }
      }
      const report = await findOrphans(root, live);
      const covered = report.orphans.filter((o) => ![...expected].some((e) => o === e));
      assert.deepEqual(covered, [], `seed ${seed}: nothing live is named`);
      // An orphan project below an orphan owner is covered by the owner entry.
      for (const e of expected) assert.ok(report.orphans.some((o) => e === o || e.startsWith(o + path.sep)), `seed ${seed}: ${e} is found`);
      await sweep(root, live, { apply: true });
      assert.deepEqual((await findOrphans(root, live)).orphans, [], `seed ${seed}: nothing remains`);
      for (const user of live.users) for (const project of live.projects.filter((x) => x.userId === user)) {
        for (const namespace of PROJECT_NAMESPACES) {
          const kept = await readdir(path.join(root, ".openscience", namespace, sha(user))).catch(() => null);
          if (kept && kept.includes(sha(project.id))) continue;
          // A live project's tree is only absent when it was never written.
          assert.ok(!expected.has(path.join(".openscience", namespace, sha(user), sha(project.id))));
        }
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("B1-1b: an empty list of live accounts is a failure, not a licence to remove everything", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "sweep-"));
  try {
    await tree(root, [["extension-generations", sha("anyone"), sha("p"), "g"]]);
    await assert.rejects(sweep(root, { users: [], projects: [] }, { apply: true }), /no_live_accounts/);
    assert.deepEqual(await readdir(path.join(root, ".openscience/extension-generations")), [sha("anyone")]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("B1-1b: names that are not a hash and links are reported as skipped and left alone", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "sweep-"));
  try {
    const namespace = path.join(root, ".openscience", "data-analysis");
    await mkdir(namespace, { recursive: true });
    await mkdir(path.join(namespace, "not-a-hash"));
    await symlink(root, path.join(namespace, sha("linked")));
    const report = await sweep(root, { users: ["alive"], projects: [] }, { apply: true });
    assert.deepEqual(report.removed, []);
    assert.equal(report.skipped.length, 2);
    assert.deepEqual((await readdir(namespace)).sort(), ["not-a-hash", sha("linked")].sort());
    assert.ok((await readdir(root)).includes(".openscience"), "the link target was not followed");
  } finally { await rm(root, { recursive: true, force: true }); }
});
