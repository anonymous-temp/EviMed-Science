#!/usr/bin/env node
/**
 * Prune superseded release trees and their images.
 *
 * A release leaves two things behind on the host: a directory under
 * `releases/` holding the checked-out source, its manifest and its receipt,
 * and a pair of images tagged with the release id. Neither was ever removed.
 * On 2026-09-07 the host reached 99% of a 178 GB disk with twelve superseded
 * runtime images at 4.12 GB each, which is the same shape as the earlier
 * outage where a candidate build filled the filesystem and the public site
 * answered 502.
 *
 * These rules decide what stays, and a directory or image is kept if any
 * rule keeps it:
 *
 *   - the newest `keep` releases by the build time their manifests record
 *     (`sortByBuildTime`);
 *   - anything a container still references, because a stopped container is
 *     restartable and its bind mounts have to survive. The active release
 *     mounts its own `release-manifest.json`, and a previous one can still be
 *     mounted for a receipt, which is exactly the case a name-only rule
 *     would have deleted out from under a running deployment; and
 *   - the releases `current` and `previous` name. `previous` is the release
 *     the last switch replaced (host-release-switch.sh writes it before it
 *     moves `current`): the one a rollback goes back to. Build time alone
 *     could not keep it — a tree cut outside the release scripts carries no
 *     manifest and sorts oldest, and on 2026-12-11 the release serving before
 *     the unified release was such a tree, due for removal by the weekly timer.
 *   - a tree without a manifest that changed within the last day: a candidate still being prepared. Its manifest is
 *     written near the end of the build, so until then the build-time rule sorts it oldest. On 2026-12-14 05:00 CST the
 *     weekly timer removed the candidate 0e7ae9316056 thirteen minutes into its build. With `--apply` the run also stands
 *     down while the host's preparation lock (`shared/candidate-deployment-preparation.lock`) is held.
 *
 * Refuses to follow symlinks and refuses to touch `current` or `previous`.
 */
import fsp from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
/**
 * What a release directory is called.
 *
 * Two forms, because the deployment line changed and the script did not. The
 * dated form `evimed-YYYYMMDD-<rev>` is what the host's own deploy script
 * cuts; the bare revision `f000cf96af5e` is what the 2026-09-14 redeploy wrote.
 * Matching only the first meant the weekly timer reported `0 releases, 0 kept,
 * 0 removed` against a directory holding ten of them — a retention job that
 * had quietly stopped retaining anything and said so in words that read like
 * success (2026-09-15 walk, B6).
 */
const DATED_RELEASE_RE = /^evimed-\d{8}-[0-9a-f]{7,40}$/;
const BARE_RELEASE_RE = /^[0-9a-f]{7,40}$/;
/** @param {string} name */
function isRelease(name) {
  return DATED_RELEASE_RE.test(name) || BARE_RELEASE_RE.test(name);
}
/**
 * The image repositories a release is built into, and how a tag names its
 * release.
 *
 * `open-science-web:<release>` is tagged by the release alone. The runtime is
 * `open-science-runtime:dsh-<kernel>-uv-<uv>-<release>`, so its tag only ENDS
 * with the release. The list used to read `evimed-runtime-dsh`, a repository
 * that stopped existing with the 2026-09-14 redeploy, and an exact-tag match:
 * `--images` reported success and removed nothing, and the 6 GB runtime images
 * were cleared by hand instead — by the same hands that then removed release
 * directories this script would have refused to (2026-09-17).
 */
// `evimed-result-replay:<release>` is rebuilt by every host delta (host-delta-release.sh) when result replay is on; it was not
// listed, so each release left a 690 MB image behind (seven of them on 2026-10-28, when the host stood at 99%).
const IMAGE_REPOS = ["open-science-web", "open-science-runtime", "evimed-runtime-dsh", "evimed-result-replay"];

/**
 * Which of the host's image tags belong to a release.
 * @param {readonly string[]} tags every `repository:tag` on the host
 * @param {string} release @returns {string[]}
 */
export function releaseImageTags(tags, release) {
  return tags.filter((entry) => {
    const split = entry.lastIndexOf(":");
    if (split <= 0) return false;
    const repository = entry.slice(0, split);
    const tag = entry.slice(split + 1);
    // `-<release>-flat` is the one-layer copy host-flatten-runtime-image.sh
    // made of that release's runtime image to build the next delta on; it
    // leaves with the release it was made from.
    return IMAGE_REPOS.includes(repository)
      && (tag === release || tag.endsWith(`-${release}`) || tag.endsWith(`-${release}-flat`));
  });
}

function usage() {
  console.error("Usage: release-retention.mjs prune RELEASES_DIR [--keep N] [--images] [--apply]");
  console.error("  Without --apply the script only reports what it would remove.");
  process.exit(2);
}

/** @param {string} value @returns {number} */
function parseKeep(value) {
  if (!/^\d+$/.test(String(value ?? ""))) throw new Error("--keep must be a positive integer.");
  const keep = Number(value);
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error("--keep must be at least 1.");
  return keep;
}

/** @param {string} dir */
async function assertReleasesDir(dir) {
  const stat = await fsp.lstat(dir);
  if (stat.isSymbolicLink()) throw new Error(`Releases directory must not be a symbolic link: ${dir}`);
  if (!stat.isDirectory()) throw new Error(`Releases path is not a directory: ${dir}`);
}

/**
 * Every release directory a container still names: by a mount source, or as
 * the compose directory it was created from.
 *
 * Read from `docker inspect` over all containers including stopped ones. If
 * docker cannot be reached this throws rather than returning an empty set:
 * an empty set here would read as "nothing is in use" and delete the live
 * release, so the honest failure is to refuse.
 *
 * The compose labels count as well as the mounts (2026-09-17). PostgreSQL and
 * the six engines mount nothing from a release, so by
 * mounts alone the directory whose compose files and `.env` created them read
 * as unused — and once it was gone they could be restarted but not recreated
 * as they were.
 *
 * And a running container that binds through `current` holds whatever release
 * `current` named when it started (2026-09-26, platform audit I3-1). Docker
 * resolves the link once, at start, and records the path it was given: by
 * `.Mounts.Source` such a container names no release at all, so Prometheus,
 * Grafana, the blackbox exporter and the search proxy — started before two
 * later switches, never recreated because their configuration hash had not
 * changed — read as holding nothing, and retention deleted the directory each
 * of them was still reading. Seven mounts sat at link count 0 for days, and
 * the dashboards and the certificate probes were empty while every target
 * reported up. Which release that is cannot be read back from outside the
 * container, so every release built before it started is held
 * (`releasesHeldThroughCurrent`); the release switch restarts such containers,
 * so after a switch there are none and nothing extra is kept.
 *
 * @param {string} releasesDir @returns {Promise<Set<string>>}
 */
export async function mountedReleases(releasesDir) {
  const { stdout: ids } = await run("docker", ["ps", "-aq"]);
  const containers = ids.split("\n").map((line) => line.trim()).filter(Boolean);
  const held = new Set();
  const throughCurrent = [];
  const currentPrefix = path.join(path.dirname(path.resolve(releasesDir)), "current") + path.sep;
  for (const container of containers) {
    const { stdout } = await run("docker", [
      "inspect", "-f",
      "{{.Name}}\t{{.State.Running}}\t{{.State.StartedAt}}\n"
        + "{{range .Mounts}}{{if eq .Type \"bind\"}}{{.Source}}\n{{end}}{{end}}"
        + "\n{{range .Mounts}}{{.Source}}\n{{end}}"
        + "{{index .Config.Labels \"com.docker.compose.project.working_dir\"}}\n"
        + "{{index .Config.Labels \"com.docker.compose.project.config_files\"}}\n",
      container,
    ]);
    const [head, ...rest] = stdout.split("\n");
    const [name, running, startedAt] = head.split("\t");
    // Bind sources first, up to the empty line; then every mount and the
    // compose labels, which name releases but hold no file open.
    const blank = rest.indexOf("");
    const binds = blank >= 0 ? rest.slice(0, blank) : rest;
    for (const release of releasesNamedBy(releasesDir, rest.join("\n").split(/[\n,]/))) held.add(release);
    if (running === "true" && binds.some((source) => source.trim().startsWith(currentPrefix))) {
      throughCurrent.push({ name: name.replace(/^\//, ""), startedAt: Date.parse(startedAt) });
    }
  }
  if (throughCurrent.length) {
    const switchedAt = (await fsp.lstat(currentPrefix.slice(0, -1))).mtimeMs;
    const releases = (await buildTimes(releasesDir)).filter((entry) => isRelease(entry.name));
    for (const release of releasesHeldThroughCurrent(throughCurrent, switchedAt, releases)) held.add(release);
    for (const container of throughCurrent) {
      if (!(container.startedAt >= switchedAt)) {
        console.error(`note    ${container.name} started before \`current\` last moved and binds through it: the releases built before it started are kept until it is restarted`);
      }
    }
  }
  return held;
}

/**
 * The releases running containers may still hold through `current`: for each
 * container started before `current` last moved, every release built before
 * the container started — the one it holds is among them, and which one is
 * not visible from outside. A start time docker could not report counts as
 * "before", and a release without a readable build time counts as "built
 * before": both are the answer that keeps a directory rather than deleting
 * one a container reads.
 *
 * @param {ReadonlyArray<{name: string, startedAt: number}>} containers
 * @param {number} switchedAt when `current` last moved (the link's own mtime), in ms
 * @param {ReadonlyArray<{name: string, builtAt: number}>} releases
 * @returns {Set<string>}
 */
export function releasesHeldThroughCurrent(containers, switchedAt, releases) {
  const held = new Set();
  for (const container of containers) {
    const started = Number.isFinite(container.startedAt) ? container.startedAt : -Infinity;
    if (Number.isFinite(container.startedAt) && started >= switchedAt) continue;
    for (const release of releases) {
      if (!Number.isFinite(release.builtAt) || !Number.isFinite(container.startedAt) || release.builtAt <= started) held.add(release.name);
    }
  }
  return held;
}

/**
 * Every release directory with the build time its manifest records.
 * @param {string} releasesDir @returns {Promise<Array<{name: string, builtAt: number}>>}
 */
async function buildTimes(releasesDir) {
  const entries = await fsp.readdir(releasesDir, { withFileTypes: true });
  return Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
    try {
      const manifest = JSON.parse(await fsp.readFile(path.join(releasesDir, entry.name, "OpenScience/deploy/web/release-manifest.json"), "utf8"));
      return { name: entry.name, builtAt: Date.parse(manifest?.source?.createdAt ?? "") };
    } catch {
      return { name: entry.name, builtAt: Number.NaN };
    }
  }));
}

/**
 * The releases a list of host paths falls under.
 * @param {string} releasesDir @param {readonly string[]} paths @returns {Set<string>}
 */
export function releasesNamedBy(releasesDir, paths) {
  const prefix = path.resolve(releasesDir) + path.sep;
  const named = new Set();
  for (const entry of paths) {
    const value = entry.trim();
    if (!value.startsWith(prefix)) continue;
    const name = value.slice(prefix.length).split(path.sep)[0];
    if (name) named.add(name);
  }
  return named;
}

/**
 * @param {string} releasesDir @param {number} keep
 * @param {(dir: string) => Promise<Set<string>>} [heldBy] which releases a container
 *   still names. Injectable so the retention rules can be exercised without a
 *   docker daemon; production always passes the real reader, and a caller that
 *   omits it gets the real reader rather than an empty set.
 */
export async function plan(releasesDir, keep, heldBy = mountedReleases, { now = Date.now(), preparingMs = PREPARING_MS } = {}) {
  await assertReleasesDir(releasesDir);
  const entries = await fsp.readdir(releasesDir, { withFileTypes: true });
  const named = entries
    .filter((entry) => entry.isDirectory() && isRelease(entry.name))
    .map((entry) => entry.name);
  const releases = await sortByBuildTime(releasesDir, named);
  const newest = new Set(releases.slice(-keep));
  const held = await heldBy(releasesDir);
  const current = await linkedRelease(releasesDir, "current");
  const previous = await linkedRelease(releasesDir, "previous");
  const preparing = await releasesBeingPrepared(releasesDir, releases, now, preparingMs);
  const keptFor = new Map();
  for (const name of releases) {
    const reasons = [];
    if (newest.has(name)) reasons.push("newest");
    if (preparing.has(name)) reasons.push("preparing");
    if (held.has(name)) reasons.push("mounted");
    if (name === current) reasons.push("current");
    if (name === previous) reasons.push("previous");
    if (reasons.length) keptFor.set(name, reasons.join("+"));
  }
  return { releases, keep: keptFor, remove: releases.filter((name) => !keptFor.has(name)) };
}

/** How long a tree without a manifest counts as a candidate still being prepared. */
export const PREPARING_MS = 24 * 3_600_000;

/**
 * The trees without a readable manifest whose directory changed within `preparingMs` of `now`: candidates a build is
 * still preparing (the manifest is written near its end). An older tree without one stays a removal candidate.
 *
 * @param {string} releasesDir @param {readonly string[]} names @param {number} now @param {number} preparingMs
 */
async function releasesBeingPrepared(releasesDir, names, now, preparingMs) {
  const found = new Set();
  for (const name of names) {
    try {
      await fsp.access(path.join(releasesDir, name, "OpenScience/deploy/web/release-manifest.json"));
      continue;
    } catch { /* no manifest yet */ }
    const stat = await fsp.lstat(path.join(releasesDir, name)).catch(() => null);
    if (stat?.isDirectory() && now - stat.mtimeMs < preparingMs) found.add(name);
  }
  return found;
}

/**
 * Oldest first, by the build time each release's own manifest records.
 *
 * The id sorts chronologically only to the day. Three releases were cut on
 * 2026-09-08, and by name `7bd5117` — the morning's — came after `5898a48`,
 * the one that was live until the next cutover; a keep-2 by name would have
 * kept the older one and deleted the rollback target. The manifest's
 * `source.createdAt` is the build timestamp both images are labelled with,
 * so it orders same-day releases as they were actually built. A release
 * without a readable manifest falls back to its name, which still places it
 * on the right day.
 *
 * @param {string} releasesDir @param {readonly string[]} names
 */
async function sortByBuildTime(releasesDir, names) {
  const keyed = await Promise.all(names.map(async (name) => {
    let createdAt = "";
    try {
      const manifest = JSON.parse(await fsp.readFile(path.join(releasesDir, name, "OpenScience/deploy/web/release-manifest.json"), "utf8"));
      createdAt = typeof manifest?.source?.createdAt === "string" ? manifest.source.createdAt : "";
    } catch { /* no manifest, or unreadable: the name decides */ }
    // One axis for both name forms: an ISO instant. The dated form can supply
    // a day from its own name when its manifest is unreadable; the bare
    // revision form carries no date at all, so its manifest is the only
    // source and a missing one sorts oldest — a removal candidate rather than
    // something permanently "newest" and therefore permanently kept.
    const day = DATED_RELEASE_RE.test(name) ? name.slice(7, 15) : "";
    const named = day ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T00:00:00.000Z` : "";
    return { name, key: `${createdAt || named || "0000-00-00T00:00:00.000Z"}#${name}` };
  }));
  return keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((entry) => entry.name);
}

/**
 * The release a link beside the releases directory points at, if any: `current`, or `previous`.
 * Each is kept whatever the other rules say. `current`: a cutover that has just moved the link and not yet recreated every container
 * is the one moment neither the build-time rule nor the mount rule is guaranteed to protect it. `previous`: the rollback target, which
 * no container mounts once the cutover is done and which the build-time rule orders oldest when its tree carries no manifest.
 *
 * @param {string} releasesDir @param {"current" | "previous"} link
 */
async function linkedRelease(releasesDir, link) {
  try {
    const target = await fsp.realpath(path.join(path.dirname(releasesDir), link));
    const name = path.basename(target);
    return path.dirname(target) === (await fsp.realpath(releasesDir)) && isRelease(name) ? name : null;
  } catch {
    return null;
  }
}

/** @param {string} dir @param {string} name */
async function removeRelease(dir, name) {
  const target = path.join(dir, name);
  const stat = await fsp.lstat(target);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to delete symbolic link: ${target}`);
  if (!stat.isDirectory()) throw new Error(`Refusing to delete non-directory release: ${target}`);
  await fsp.rm(target, { recursive: true, force: true });
}

/**
 * Remove the image pair of every release that is going away.
 *
 * `docker rmi` refuses an image a container references, so a tag that is
 * still in use survives this loop and is reported rather than forced. That is
 * the intended behaviour: the directory rule and the image rule are allowed
 * to disagree, and docker is the authority on the second one.
 *
 * @param {readonly string[]} removable @param {boolean} apply
 */
async function pruneImages(removable, apply) {
  const removed = [];
  const refused = [];
  const { stdout } = await run("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"]);
  const present = stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  for (const release of removable) {
    for (const tag of releaseImageTags(present, release)) {
      if (!apply) { removed.push(tag); continue; }
      try {
        await run("docker", ["rmi", tag]);
        removed.push(tag);
      } catch (error) {
        const message = String(error?.stderr ?? error?.message ?? "");
        if (/No such image/i.test(message)) continue;
        refused.push(`${tag} (${message.trim().split("\n")[0]})`);
      }
    }
  }
  return { removed, refused };
}

/**
 * Whether a build holds the host's preparation lock (`<root>/shared/candidate-deployment-preparation.lock`, taken by the
 * release kits from the first build step to the switch). Asked without waiting; a host without `flock` or without the
 * lock file has no build holding it.
 * @param {string} releasesDir
 */
export async function preparationLockHeld(releasesDir) {
  const lock = path.join(path.dirname(path.resolve(releasesDir)), "shared", "candidate-deployment-preparation.lock");
  try { await fsp.access(lock); } catch { return false; }
  try {
    await run("flock", ["-n", "-s", lock, "true"], { timeout: 10_000 });
    return false;
  } catch (error) {
    return /** @type {any} */ (error)?.code === 1;
  }
}

/** @returns {boolean} true when this module was started as a program, not imported by a test. */
function invokedDirectly() {
  const entry = process.argv[1];
  if (typeof entry !== "string") return false;
  try { return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

async function main() {
  const [command, releasesDir, ...rest] = process.argv.slice(2);
  if (command !== "prune" || !releasesDir) usage();
  let keep = 2;
  let apply = false;
  let images = false;
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === "--keep") { keep = parseKeep(rest[index + 1]); index += 1; }
    else if (rest[index] === "--apply") apply = true;
    else if (rest[index] === "--images") images = true;
    else usage();
  }

  if (apply && await preparationLockHeld(releasesDir)) {
    console.log("a candidate is being prepared (the preparation lock is held): nothing removed this run");
    return;
  }
  const result = await plan(releasesDir, keep);
  for (const [name, reason] of result.keep) console.log(`keep    ${name} (${reason})`);
  for (const name of result.remove) console.log(`${apply ? "removed" : "would remove"} ${name}`);
  if (apply) for (const name of result.remove) await removeRelease(releasesDir, name);

  if (images) {
    const { removed, refused } = await pruneImages(result.remove, apply);
    for (const tag of removed) console.log(`${apply ? "removed" : "would remove"} image ${tag}`);
    for (const tag of refused) console.log(`kept    image ${tag}`);
  }

  console.log(`${result.releases.length} releases, ${result.keep.size} kept, ${result.remove.length} ${apply ? "removed" : "removable"}`);
}

if (invokedDirectly()) {
  main().catch((error) => {
    console.error(String(error?.message ?? error));
    process.exit(1);
  });
}
