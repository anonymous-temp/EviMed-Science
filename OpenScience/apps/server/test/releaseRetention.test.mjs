import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, symlink, readdir, rm, utimes, writeFile as writeFileFs } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { plan, preparationLockHeld, PREPARING_MS, releaseImageTags, releasesHeldThroughCurrent, releasesNamedBy } from "../../../scripts/ops/release-retention.mjs";

/**
 * A releases directory holding the given ids, newest last.
 *
 * @param {readonly string[]} ids @returns {Promise<string>}
 */
async function releasesDir(ids) {
  const root = await mkdtemp(path.join(tmpdir(), "release-retention-"));
  const releases = path.join(root, "releases");
  await mkdir(releases);
  // Releases on a host are days or weeks old; a fresh tree without a manifest would read as a build in progress.
  const old = new Date(Date.now() - 30 * 86_400_000);
  for (const id of ids) { await mkdir(path.join(releases, id)); await utimes(path.join(releases, id), old, old); }
  return releases;
}

const IDS = [
  "evimed-20260901-aaaaaaa",
  "evimed-20260902-bbbbbbb",
  "evimed-20260903-ccccccc",
  "evimed-20260904-ddddddd",
];

test("the newest releases are kept and the rest are removable", async () => {
  const dir = await releasesDir(IDS);
  const result = await plan(dir, 2, async () => new Set());
  assert.deepEqual([...result.keep.keys()].sort(), ["evimed-20260903-ccccccc", "evimed-20260904-ddddddd"]);
  assert.deepEqual(result.remove, ["evimed-20260901-aaaaaaa", "evimed-20260902-bbbbbbb"]);
});

test("a release a container still mounts is kept however old it is", async () => {
  const dir = await releasesDir(IDS);
  // This is the case that matters: on the production host the active release
  // mounts its own manifest and an older one still supplies a receipt, so a
  // rule that counted only names would delete a directory out from under a
  // running container.
  const result = await plan(dir, 1, async () => new Set(["evimed-20260901-aaaaaaa"]));
  assert.equal(result.keep.get("evimed-20260901-aaaaaaa"), "mounted");
  assert.equal(result.keep.get("evimed-20260904-ddddddd"), "newest");
  assert.deepEqual(result.remove, ["evimed-20260902-bbbbbbb", "evimed-20260903-ccccccc"]);
});

test("a release that is both newest and mounted says so once, and is never removed", async () => {
  const dir = await releasesDir(IDS);
  const result = await plan(dir, 1, async () => new Set(["evimed-20260904-ddddddd"]));
  assert.equal(result.keep.get("evimed-20260904-ddddddd"), "newest+mounted");
  assert.ok(!result.remove.includes("evimed-20260904-ddddddd"));
});

test("an unreadable container list refuses rather than reporting nothing in use", async () => {
  const dir = await releasesDir(IDS);
  // An empty set would read as "no release is in use" and delete the live one.
  // Propagating is the only safe answer.
  await assert.rejects(
    () => plan(dir, 1, async () => { throw new Error("docker unreachable"); }),
    /docker unreachable/,
  );
});

test("names that are not release ids are left alone entirely", async () => {
  const dir = await releasesDir(IDS);
  await mkdir(path.join(dir, "acceptance"));
  await symlink(path.join(dir, IDS[3]), path.join(dir, "current"));
  const result = await plan(dir, 1, async () => new Set());
  assert.ok(!result.remove.includes("acceptance"));
  assert.ok(!result.remove.includes("current"));
  assert.ok((await readdir(dir)).includes("acceptance"));
});

test("a symlinked releases directory is refused", async () => {
  const dir = await releasesDir(IDS);
  const link = path.join(path.dirname(dir), "link");
  await symlink(dir, link);
  await assert.rejects(() => plan(link, 1, async () => new Set()), /must not be a symbolic link/);
});

test("same-day releases are ordered by the build time their manifests record, not by hash", async () => {
  // Three releases on one day: by name `7bd5117` sorts after `5898a48`, but
  // it was built seven hours earlier. Keep-2 by name kept the morning build
  // and would have deleted the one that was live until the next cutover.
  const { writeFile } = await import("node:fs/promises");
  const ids = ["evimed-20260908-5898a48", "evimed-20260908-70e93bd", "evimed-20260908-7bd5117", "evimed-20260909-c7434fb"];
  const dir = await releasesDir(ids);
  const built = { "evimed-20260908-7bd5117": "2026-09-08T03:47:04.000Z", "evimed-20260908-5898a48": "2026-09-08T10:42:06.000Z",
    "evimed-20260908-70e93bd": "2026-09-08T10:44:00.000Z", "evimed-20260909-c7434fb": "2026-09-09T05:32:47.000Z" };
  for (const id of ids) {
    await mkdir(path.join(dir, id, "OpenScience/deploy/web"), { recursive: true });
    await writeFile(path.join(dir, id, "OpenScience/deploy/web/release-manifest.json"), JSON.stringify({ source: { createdAt: built[id] } }));
  }
  const result = await plan(dir, 2, async () => new Set());
  assert.deepEqual(result.releases, ["evimed-20260908-7bd5117", "evimed-20260908-5898a48", "evimed-20260908-70e93bd", "evimed-20260909-c7434fb"]);
  assert.deepEqual([...result.keep.keys()].sort(), ["evimed-20260908-70e93bd", "evimed-20260909-c7434fb"]);
  assert.deepEqual(result.remove, ["evimed-20260908-7bd5117", "evimed-20260908-5898a48"]);
});

test("bare-revision release directories are planned, and ordered by their manifests", async () => {
  // The 2026-09-14 redeploy named releases by revision alone. The pattern only
  // matched `evimed-YYYYMMDD-<rev>`, so the weekly timer walked a directory
  // holding ten of them and reported `0 releases, 0 kept, 0 removed` — success
  // wording for a job that had stopped doing anything (2026-09-15 walk, B6).
  const { writeFile } = await import("node:fs/promises");
  const ids = ["28389d824e1f", "98036fb91f51", "f000cf96af5e"];
  const built = { "28389d824e1f": "2026-09-08T02:00:00.000Z", "98036fb91f51": "2026-09-11T02:00:00.000Z",
    "f000cf96af5e": "2026-09-14T08:00:00.000Z" };
  const dir = await releasesDir([...ids, "acceptance", "ops-source-f000cf96af5e"]);
  for (const id of ids) {
    await mkdir(path.join(dir, id, "OpenScience/deploy/web"), { recursive: true });
    await writeFile(path.join(dir, id, "OpenScience/deploy/web/release-manifest.json"), JSON.stringify({ source: { createdAt: built[id] } }));
  }
  const result = await plan(dir, 2, async () => new Set());
  assert.deepEqual(result.releases, ids);
  assert.deepEqual(result.remove, ["28389d824e1f"]);
  // A hex-looking word is a release; a word that is not hex is not, however
  // much it sits beside them.
  assert.ok(!result.releases.includes("acceptance"));
  assert.ok(!result.releases.includes("ops-source-f000cf96af5e"));
});

test("the release `current` points at is kept even when it is neither newest nor mounted", async () => {
  const dir = await releasesDir(IDS);
  await symlink(path.join(dir, "evimed-20260901-aaaaaaa"), path.join(path.dirname(dir), "current"));
  const result = await plan(dir, 1, async () => new Set());
  assert.equal(result.keep.get("evimed-20260901-aaaaaaa"), "current");
  assert.deepEqual(result.remove, ["evimed-20260902-bbbbbbb", "evimed-20260903-ccccccc"]);
});

test("the release `previous` names is kept even when its tree carries no manifest and sorts oldest (2026-12-11)", async () => {
  // The release serving before the unified release of 2026-12-11 was a tree another line cut by hand: no manifest, so the build-time
  // order put it first, and the weekly timer (keep 2) would have deleted the one release a rollback goes back to.
  const { writeFile } = await import("node:fs/promises");
  const ids = ["2d0ce012d547", "7e069ece61a7", "8841e072c8b6", "55dd7e4731ab"];
  const dir = await releasesDir(ids);
  const built = { "7e069ece61a7": "2026-12-07T10:00:00.000Z", "8841e072c8b6": "2026-12-11T14:00:00.000Z", "55dd7e4731ab": "2026-12-11T17:04:24.000Z" };
  for (const [id, createdAt] of Object.entries(built)) {
    await mkdir(path.join(dir, id, "OpenScience/deploy/web"), { recursive: true });
    await writeFile(path.join(dir, id, "OpenScience/deploy/web/release-manifest.json"), JSON.stringify({ source: { createdAt } }));
  }
  await symlink(path.join(dir, "55dd7e4731ab"), path.join(path.dirname(dir), "current"));
  await symlink(path.join(dir, "2d0ce012d547"), path.join(path.dirname(dir), "previous"));
  const days = new Date(Date.now() - 3 * 86_400_000);
  await utimes(path.join(dir, "2d0ce012d547"), days, days); // cut by hand days before: not a candidate in preparation
  const result = await plan(dir, 2, async () => new Set());
  assert.equal(result.releases[0], "2d0ce012d547", "a tree without a manifest still sorts oldest");
  assert.equal(result.keep.get("2d0ce012d547"), "previous");
  assert.equal(result.keep.get("55dd7e4731ab"), "newest+current");
  assert.deepEqual(result.remove, ["7e069ece61a7"]);
});

test("PROP-release-retention: whatever the trees, links and mounts, the plan removes exactly what no rule keeps", async () => {
  const fc = (await import("fast-check")).default;
  const { writeFile } = await import("node:fs/promises");
  const hex = fc.stringMatching(/^[0-9a-f]{12}$/);
  await fc.assert(fc.asyncProperty(
    fc.uniqueArray(fc.record({
      id: hex,
      // A manifest's build time, or none (a tree cut outside the release scripts).
      createdAt: fc.option(fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 0, 1) }).map((ms) => new Date(ms).toISOString()), { nil: null }),
      // How long ago the tree last changed: a tree without a manifest younger than PREPARING_MS is a build in progress.
      ageMs: fc.integer({ min: 0, max: 3 * PREPARING_MS }),
    }), { minLength: 1, maxLength: 7, selector: (release) => release.id }),
    fc.nat(), fc.option(fc.nat(), { nil: null }), fc.integer({ min: 1, max: 4 }), fc.array(fc.nat(), { maxLength: 3 }),
    async (trees, currentPick, previousPick, keep, mountedPicks) => {
      const dir = await releasesDir(trees.map((tree) => tree.id));
      try {
        const now = Date.now();
        for (const tree of trees) {
          if (tree.createdAt) {
            await mkdir(path.join(dir, tree.id, "OpenScience/deploy/web"), { recursive: true });
            await writeFile(path.join(dir, tree.id, "OpenScience/deploy/web/release-manifest.json"), JSON.stringify({ source: { createdAt: tree.createdAt } }));
          }
          const at = new Date(now - tree.ageMs);
          await utimes(path.join(dir, tree.id), at, at);
        }
        const current = trees[currentPick % trees.length].id;
        const previous = previousPick === null ? null : trees[previousPick % trees.length].id;
        await symlink(path.join(dir, current), path.join(path.dirname(dir), "current"));
        if (previous) await symlink(path.join(dir, previous), path.join(path.dirname(dir), "previous"));
        const mounted = new Set(mountedPicks.map((pick) => trees[pick % trees.length].id));
        const result = await plan(dir, keep, async () => mounted, { now });
        const newest = new Set(result.releases.slice(-keep));
        const preparing = new Set(trees.filter((tree) => !tree.createdAt && tree.ageMs < PREPARING_MS).map((tree) => tree.id));
        const expected = new Set(trees.map((tree) => tree.id).filter((id) => newest.has(id) || mounted.has(id) || preparing.has(id) || id === current || id === previous));
        assert.deepEqual(new Set(result.keep.keys()), expected);
        assert.deepEqual(new Set(result.remove), new Set(trees.map((tree) => tree.id).filter((id) => !expected.has(id))));
        assert.ok(!result.remove.includes(current) && !(previous && result.remove.includes(previous)));
        // Build time orders the trees that have one; a tree without one never sorts after a tree with one.
        const times = result.releases.map((id) => trees.find((tree) => tree.id === id).createdAt);
        const firstTimed = times.findIndex(Boolean);
        if (firstTimed >= 0) assert.ok(times.slice(firstTimed).every(Boolean), "an undated tree sorted after a dated one");
        const dated = times.filter(Boolean);
        assert.deepEqual(dated, [...dated].sort(), "dated trees are in build order");
      } finally {
        await rm(path.dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  ), { numRuns: 60 });
});

test("a release is held by the compose directory a container was created from, not only by its mounts", () => {
  // 2026-09-17, on the host: PostgreSQL and the engines mount nothing from a
  // release, so `releases/39111b6b4821` — the compose files and `.env` they were
  // created from — read as unused and was removed from under them.
  const held = releasesNamedBy("/srv/evimed-science/releases", [
    "/srv/evimed-science/shared/secrets/postgres-password.txt",
    "/srv/evimed-science/releases/a48c91c265af/OpenScience/deploy/web/monitoring/prometheus.json",
    "/srv/evimed-science/releases/39111b6b4821/OpenScience/deploy/web",
    " /srv/evimed-science/releases/39111b6b4821/OpenScience/deploy/web/docker-compose.yml",
    "/srv/evimed-science/releases-old/zzz/x",
    "",
  ]);
  assert.deepEqual([...held].sort(), ["39111b6b4821", "a48c91c265af"]);
});

test("a container that binds through `current` and started before it moved holds the releases built before it started", () => {
  // 2026-09-26 (platform audit I3-1): Prometheus started on 09-24 while
  // `a48c…` was current, was not recreated by the next two switches (its
  // configuration hash had not changed), and by `.Mounts.Source` — which reads
  // `/srv/evimed-science/current/...` — held nothing, so retention deleted the
  // directory it was reading. Its rules, targets and Grafana's dashboards sat
  // at link count 0 for days.
  const at = (iso) => Date.parse(iso);
  const releases = [
    { name: "a48c91c265af", builtAt: at("2026-09-24T05:00:00.000Z") },
    { name: "e5e78fc830c9", builtAt: at("2026-09-25T09:00:00.000Z") },
    { name: "1cf308956b6e", builtAt: at("2026-09-26T12:53:18.000Z") },
  ];
  const switchedAt = at("2026-09-26T13:39:00.000Z");
  const prometheus = { name: "web-prometheus-1", startedAt: at("2026-09-24T07:05:00.000Z") };
  assert.deepEqual([...releasesHeldThroughCurrent([prometheus], switchedAt, releases)], ["a48c91c265af"]);
  // Restarted after the switch, it holds the current release and nothing else.
  assert.deepEqual([...releasesHeldThroughCurrent([{ ...prometheus, startedAt: at("2026-09-26T13:40:00.000Z") }], switchedAt, releases)], []);
  // What cannot be read keeps directories rather than deleting them.
  assert.deepEqual([...releasesHeldThroughCurrent([{ ...prometheus, startedAt: Number.NaN }], switchedAt, releases)].sort(),
    ["1cf308956b6e", "a48c91c265af", "e5e78fc830c9"]);
  assert.deepEqual([...releasesHeldThroughCurrent([prometheus], switchedAt, [...releases, { name: "0ld", builtAt: Number.NaN }])].sort(),
    ["0ld", "a48c91c265af"]);
});

test("docker's own answers are read into the releases held through `current`, by bind mounts only", { skip: process.platform === "win32" }, async () => {
  const { chmod, lutimes, rm, writeFile } = await import("node:fs/promises");
  const { mountedReleases } = await import("../../../scripts/ops/release-retention.mjs");
  const releases = await releasesDir([]);
  const root = path.dirname(releases);
  const built = { a48c91c265af: "2026-09-24T05:00:00.000Z", e5e78fc830c9: "2026-09-25T09:00:00.000Z", "1cf308956b6e": "2026-09-26T12:53:18.000Z" };
  for (const [id, createdAt] of Object.entries(built)) {
    await mkdir(path.join(releases, id, "OpenScience/deploy/web"), { recursive: true });
    await writeFile(path.join(releases, id, "OpenScience/deploy/web/release-manifest.json"), JSON.stringify({ source: { createdAt } }));
  }
  await symlink(path.join(releases, "1cf308956b6e"), path.join(root, "current"));
  const switched = new Date("2026-09-26T13:39:00.000Z");
  await lutimes(path.join(root, "current"), switched, switched);
  const bin = path.join(root, "bin");
  await mkdir(bin);
  const web = `${root}/current/OpenScience/deploy/web`;
  // Prometheus binds its rules through `current` and started before the
  // switch; PostgreSQL was created from the compose directory under `current`
  // but binds nothing from it; a stopped one-shot holds nothing open.
  await writeFile(path.join(bin, "docker"), `#!/bin/sh
case "$1" in
  ps) printf 'prom\\npg\\ninit\\n' ;;
  inspect) case "$4" in
    prom) printf '/web-prometheus-1\\ttrue\\t2026-09-24T07:05:00.123456789Z\\n${web}/monitoring/open-science.rules.json\\n\\n${web}/monitoring/open-science.rules.json\\n/var/lib/docker/volumes/web_prometheus-data/_data\\n${web}\\n${web}/docker-compose.yml\\n' ;;
    pg) printf '/web-evimed-postgres-1\\ttrue\\t2026-09-14T11:24:00Z\\n/srv/shared/secrets/postgres-password.txt\\n\\n/srv/shared/secrets/postgres-password.txt\\n${web}\\n${web}/docker-compose.yml\\n' ;;
    init) printf '/web-evimed-openviking-init-1\\tfalse\\t2026-09-01T00:00:00Z\\n${web}/openviking-init.sh\\n\\n${web}/openviking-init.sh\\n${web}\\n\\n' ;;
  esac ;;
esac
`);
  await chmod(path.join(bin, "docker"), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try {
    assert.deepEqual([...await mountedReleases(releases)], ["a48c91c265af"]);
  } finally {
    process.env.PATH = saved;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a release held through `current` is kept by the plan even past the keep count", async () => {
  const dir = await releasesDir(IDS);
  const held = releasesHeldThroughCurrent(
    [{ name: "web-grafana-1", startedAt: Date.parse("2026-09-01T12:00:00.000Z") }],
    Date.parse("2026-09-04T12:00:00.000Z"),
    IDS.map((name) => ({ name, builtAt: Date.parse(`${name.slice(7, 11)}-${name.slice(11, 13)}-${name.slice(13, 15)}T00:00:00.000Z`) })),
  );
  const result = await plan(dir, 1, async () => held);
  assert.equal(result.keep.get("evimed-20260901-aaaaaaa"), "mounted");
  assert.deepEqual(result.remove, ["evimed-20260902-bbbbbbb", "evimed-20260903-ccccccc"]);
});

test("a release's images are found under the names this deployment actually tags them with", () => {
  // `--images` matched `evimed-runtime-dsh:<release>`, a repository that no
  // longer exists, so it reported success over images it never touched.
  const tags = [
    "open-science-web:526261d6a154",
    "open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26-526261d6a154",
    "open-science-web:a7af1f75e3d5",
    "open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26-a7af1f75e3d5",
    "szmi-open-science-web:526261d6a154",
    "postgres:16.14-bookworm",
    "open-science-web:<none>",
  ];
  assert.deepEqual(releaseImageTags(tags, "526261d6a154"), [
    "open-science-web:526261d6a154",
    "open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26-526261d6a154",
  ]);
  assert.deepEqual(releaseImageTags(tags, "6a154"), [], "a suffix of a revision is not that revision");
  // The flattened copy a later delta was built on leaves with its release.
  const flat = [...tags, "open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26-526261d6a154-flat"];
  assert.deepEqual(releaseImageTags(flat, "526261d6a154"), [
    "open-science-web:526261d6a154",
    "open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26-526261d6a154",
    "open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26-526261d6a154-flat",
  ]);
  // The aggregate replay image every delta rebuilds leaves with its release too.
  assert.deepEqual(releaseImageTags([...tags, "evimed-result-replay:526261d6a154", "evimed-result-replay:9682d4bfa1a7"], "526261d6a154"), [
    "open-science-web:526261d6a154",
    "open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26-526261d6a154",
    "evimed-result-replay:526261d6a154",
  ]);
});


test("retention invoked through the deployment current symlink executes its CLI", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "retention-current-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const script = fileURLToPath(new URL("../../../scripts/ops/release-retention.mjs", import.meta.url));
  await symlink(path.dirname(script), path.join(root, "current"));
  await assert.rejects(promisify(execFile)(process.execPath, [path.join(root, "current/release-retention.mjs"), "invalid-command"]),
    error => error.code === 2 && /Usage: release-retention/.test(error.stderr));
});

test("a candidate still being prepared (no manifest yet, changed within the day) is kept; an old tree without one is not (2026-12-14)", async () => {
  // Counterexample: at 05:00 CST the weekly timer (keep 2) removed 0e7ae9316056 thirteen minutes into its build, because a
  // tree without a manifest sorts oldest and nothing else held it.
  const ids = ["98dfc3158811", "44dd6db88a6c", "8db1bfdc3ec5", "561fecd0cb43", "0e7ae9316056", "86214a0d79a1"];
  const dir = await releasesDir(ids);
  try {
    const built = { "98dfc3158811": "2026-12-11T23:00:00.000Z", "44dd6db88a6c": "2026-12-12T05:30:00.000Z", "8db1bfdc3ec5": "2026-12-12T09:00:00.000Z", "561fecd0cb43": "2026-12-12T10:00:00.000Z" };
    for (const [id, createdAt] of Object.entries(built)) {
      await mkdir(path.join(dir, id, "OpenScience/deploy/web"), { recursive: true });
      await writeFileFs(path.join(dir, id, "OpenScience/deploy/web/release-manifest.json"), JSON.stringify({ source: { createdAt } }));
    }
    const now = Date.parse("2026-12-13T21:00:02.000Z");
    await utimes(path.join(dir, "0e7ae9316056"), new Date(now - 13 * 60_000), new Date(now - 13 * 60_000));
    await utimes(path.join(dir, "86214a0d79a1"), new Date(now - 3 * 86_400_000), new Date(now - 3 * 86_400_000));
    await symlink(path.join(dir, "44dd6db88a6c"), path.join(path.dirname(dir), "current"));
    await symlink(path.join(dir, "98dfc3158811"), path.join(path.dirname(dir), "previous"));
    const result = await plan(dir, 2, async () => new Set(["44dd6db88a6c"]), { now });
    assert.equal(result.keep.get("0e7ae9316056"), "preparing");
    assert.ok(!result.remove.includes("0e7ae9316056"));
    assert.deepEqual(result.remove, ["86214a0d79a1"], "control: a manifest-less tree three days old is still removed");
  } finally {
    await rm(path.dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("retention stands down while a build holds the preparation lock, and runs once it is released", { skip: process.platform !== "linux" }, async () => {
  const dir = await releasesDir(["44dd6db88a6c"]);
  const shared = path.join(path.dirname(dir), "shared");
  await mkdir(shared);
  const lock = path.join(shared, "candidate-deployment-preparation.lock");
  try {
    assert.equal(await preparationLockHeld(dir), false, "no lock file: no build");
    await writeFileFs(lock, "");
    assert.equal(await preparationLockHeld(dir), false, "a lock file nobody holds");
    const { spawn } = await import("node:child_process");
    // Its own process group: killing flock alone would leave the sleep it runs holding the inherited lock.
    const holder = spawn("flock", ["-x", lock, "sleep", "5"], { stdio: "ignore", detached: true });
    try {
      let held = false;
      for (let i = 0; i < 50 && !held; i += 1) { held = await preparationLockHeld(dir); if (!held) await new Promise((r) => setTimeout(r, 100)); }
      assert.equal(held, true, "a build holding the lock is seen");
    } finally {
      const exited = new Promise((r) => holder.once("exit", r));
      process.kill(-holder.pid, "SIGKILL");
      await exited;
    }
    assert.equal(await preparationLockHeld(dir), false, "released: retention may run");
  } finally {
    await rm(path.dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
