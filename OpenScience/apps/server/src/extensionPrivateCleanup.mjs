import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { HttpError, openScopedDirectoryNoFollow } from "./security.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 128;

/** Removes `directory/name` without following links; a missing entry is fine.
 * @param {string} directory @param {string} name */
async function removeTree(directory, name) {
  let visited = 0;
  const remove = async (parentDir, entryName, depth) => {
    if (++visited > 100000 || depth > 24) throw new HttpError(413, "project_scan_too_large", "Private extension cleanup remains pending.");
    const target = path.join(parentDir, entryName);
    let before;
    try { before = await fs.lstat(target); } catch (error) { if (error.code === "ENOENT") return; throw error; }
    if (!before.isDirectory() || before.isSymbolicLink()) {
      // Unlinking a link never follows or modifies its target.
      await fs.unlink(target); return;
    }
    const handle = await fs.open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (opened.dev !== before.dev || opened.ino !== before.ino) throw new HttpError(403, "path_forbidden", "Private extension cleanup entry changed.");
      const anchored = process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : target;
      for (const entry of await fs.readdir(anchored)) await remove(anchored, entry, depth + 1);
      await handle.sync();
      const current = await fs.lstat(target);
      if (current.dev !== opened.dev || current.ino !== opened.ino) throw new HttpError(403, "path_forbidden", "Private extension cleanup entry changed.");
      await fs.rmdir(target);
    } finally { await handle.close(); }
  };
  await remove(directory, name, 0);
}

/** Opens `.openscience/<namespace>[/owner]` without following links; null when absent. */
async function openNamespace(dataDir, namespace, ...inner) {
  try { return await openScopedDirectoryNoFollow(dataDir, path.join(dataDir, ".openscience", namespace, ...inner)); }
  catch (error) { if (["ENOENT", "file_not_found"].includes(error.code)) return null; throw error; }
}

/** Called only by the durable account-deletion recovery, after its account
 * transaction committed and while the account admission lock is held.
 * Fixed namespaces only: no customer pathname is accepted.
 * @param {string} dataDir @param {string} userId */
export async function removePrivateExtensionFiles(dataDir, userId) {
  if (!validId(userId)) throw new HttpError(400, "extension_contract_invalid", "Invalid account cleanup identity.");
  const owner = sha(userId);
  for (const namespace of ["skill-library", "personal-skill-generations", "patient-matching-generations", "extension-generations", "extension-operations", "data-analysis"]) {
    const parent = await openNamespace(dataDir, namespace);
    if (!parent) continue;
    try { await removeTree(parent.path, owner); await parent.handle.sync(); } finally { await parent.handle.close(); }
  }
}

/** A deleted project's generation trees (one extracted package copy per generation).
 * Same fixed namespaces and no-follow rules as the account sweep.
 * @param {string} dataDir @param {string} userId @param {string} projectId */
export async function removeProjectGenerationFiles(dataDir, userId, projectId) {
  if (!validId(userId) || !validId(projectId)) throw new HttpError(400, "extension_contract_invalid", "Invalid project cleanup identity.");
  for (const namespace of ["personal-skill-generations", "patient-matching-generations"]) {
    const parent = await openNamespace(dataDir, namespace, sha(userId));
    if (!parent) continue;
    try { await removeTree(parent.path, sha(projectId)); await parent.handle.sync(); } finally { await parent.handle.close(); }
  }
}
