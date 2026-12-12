#!/usr/bin/env node
/**
 * Find, and with `--apply` remove, the private extension trees whose owner no longer exists (B1-1b).
 *
 *   node --env-file=<release>/OpenScience/deploy/web/.env scripts/ops/sweep-orphan-generations.mjs --data-dir <dir>
 *   ... --apply                      # remove what the report listed
 *   ... --live-file <json>           # {"users":["id"],"projects":[{"id":"p","userId":"u"}]} instead of the database
 *
 * Under `<data-dir>/.openscience/<namespace>/` every tree is named by the SHA-256 of the account id and, below it in
 * three of the namespaces, of the project id. Account and project deletion remove their own trees (since d081a7851);
 * trees left by a deletion before that, or by any future leak, are found here: an owner hash that is the hash of no
 * live account, or a project hash that is the hash of no live project of that owner. The sweep:
 *   - is a report unless `--apply`; a second run after `--apply` finds nothing (idempotent);
 *   - never follows a link (an entry that is not a plain directory is reported as `skipped` and left alone) and never
 *     touches a name that is not 64 hex characters;
 *   - refuses to run against an empty list of live accounts: a database that answered with no account at all is a
 *     failure to read, not a platform with nothing in it (no vacuous truth), and would otherwise name everything an orphan.
 * Output is one JSON object with counts and the orphan paths relative to the data directory — never file contents.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Namespaces keyed by owner hash only, and by owner hash then project hash (the layout each service writes). */
export const OWNER_NAMESPACES = Object.freeze(["skill-library", "extension-operations", "data-analysis"]);
export const PROJECT_NAMESPACES = Object.freeze(["personal-skill-generations", "patient-matching-generations", "extension-generations"]);
const HEX64 = /^[0-9a-f]{64}$/;
const sha = (value) => createHash("sha256").update(value).digest("hex");

/** @param {string} directory @returns {Promise<string[] | null>} entry names, or null when the directory is absent */
async function names(directory) {
  try { return await fsp.readdir(directory); }
  catch (error) { if (/** @type {any} */ (error).code === "ENOENT") return null; throw error; }
}

/** @param {string} target */
async function isPlainDirectory(target) {
  try { const info = await fsp.lstat(target); return info.isDirectory() && !info.isSymbolicLink(); }
  catch (error) { if (/** @type {any} */ (error).code === "ENOENT") return false; throw error; }
}

/**
 * @param {string} dataDir
 * @param {{ users: Iterable<string>, projects: Iterable<{ id: string, userId: string }> }} live
 * @returns {Promise<{ orphans: string[], skipped: string[], scanned: number }>}
 */
export async function findOrphans(dataDir, live) {
  const users = new Set([...live.users].map(sha));
  if (users.size === 0) throw new Error("sweep_orphan_generations_no_live_accounts: refusing to treat every tree as an orphan");
  /** @type {Map<string, Set<string>>} owner hash -> project hashes */
  const projects = new Map();
  for (const project of live.projects) {
    const owner = sha(project.userId);
    if (!projects.has(owner)) projects.set(owner, new Set());
    projects.get(owner)?.add(sha(project.id));
  }
  const orphans = [], skipped = [];
  let scanned = 0;
  const root = path.join(dataDir, ".openscience");
  for (const namespace of [...OWNER_NAMESPACES, ...PROJECT_NAMESPACES]) {
    const parent = path.join(root, namespace);
    const owners = await names(parent);
    if (!owners) continue;
    for (const owner of owners.sort()) {
      scanned += 1;
      const ownerPath = path.join(parent, owner);
      const relative = path.relative(dataDir, ownerPath);
      if (!HEX64.test(owner) || !(await isPlainDirectory(ownerPath))) { skipped.push(relative); continue; }
      if (!users.has(owner)) { orphans.push(relative); continue; }
      if (!PROJECT_NAMESPACES.includes(namespace)) continue;
      const liveProjects = projects.get(owner) ?? new Set();
      for (const project of (await names(ownerPath) ?? []).sort()) {
        scanned += 1;
        const projectPath = path.join(ownerPath, project);
        const projectRelative = path.relative(dataDir, projectPath);
        if (!HEX64.test(project) || !(await isPlainDirectory(projectPath))) { skipped.push(projectRelative); continue; }
        if (!liveProjects.has(project)) orphans.push(projectRelative);
      }
    }
  }
  return { orphans, skipped, scanned };
}

/** Report, and with `apply` remove, the orphans. A removal that fails is named and the sweep goes on to the next. */
export async function sweep(dataDir, live, { apply = false } = {}) {
  const found = await findOrphans(dataDir, live);
  /** @type {string[]} */ const removed = [];
  /** @type {{ path: string, error: string }[]} */ const failed = [];
  if (apply) {
    for (const relative of found.orphans) {
      try {
        // fs.rm never follows a link inside the tree; the entry itself was checked to be a plain directory above.
        await fsp.rm(path.join(dataDir, relative), { recursive: true, force: true, maxRetries: 2 });
        removed.push(relative);
      } catch (error) { failed.push({ path: relative, error: /** @type {any} */ (error).code ?? "remove_failed" }); }
    }
  }
  return { applied: apply, scanned: found.scanned, orphans: found.orphans, skipped: found.skipped, removed, failed };
}

/** @param {string[]} argv */
function parseArguments(argv) {
  const options = { apply: false, dataDir: "", liveFile: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--apply") options.apply = true;
    else if (argument === "--data-dir" || argument === "--live-file") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${argument} needs a value`);
      if (argument === "--data-dir") options.dataDir = value; else options.liveFile = value;
      index += 1;
    } else throw new Error(`unknown argument ${argument}`);
  }
  if (!options.dataDir) throw new Error("--data-dir is required");
  return options;
}

function databaseUrl() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const direct = process.env.OPEN_SCIENCE_DATABASE_URL;
  const file = process.env.OPEN_SCIENCE_DATABASE_URL_FILE
    ?? process.env.OPEN_SCIENCE_DATABASE_URL_HOST_FILE
    ?? path.join(repoRoot, "deploy/web/secrets/database-url.txt");
  if (direct && fs.existsSync(file)) throw new Error("Database URL has conflicting direct and file sources.");
  if (direct) return direct;
  const stat = fs.statSync(file);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error("Database URL file must be an owner-only regular file.");
  return fs.readFileSync(file, "utf8").trim();
}

async function liveFromDatabase() {
  const { ControlPlaneDatabase } = await import("../../apps/server/src/controlPlaneDatabase.mjs");
  const database = new ControlPlaneDatabase({ databaseUrl: databaseUrl(), databasePoolMax: 2, databaseConnectionTimeoutMs: 5_000 });
  try {
    const users = (await database.query("SELECT id FROM evimed_control.users")).rows.map((row) => row.id);
    const projects = (await database.query("SELECT id, user_id FROM evimed_control.projects")).rows.map((row) => ({ id: row.id, userId: row.user_id }));
    return { users, projects };
  } finally { await database.close?.(); }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const live = options.liveFile ? JSON.parse(fs.readFileSync(options.liveFile, "utf8")) : await liveFromDatabase();
  const result = await sweep(path.resolve(options.dataDir), live, { apply: options.apply });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
}
