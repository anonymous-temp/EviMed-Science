/**
 * A project's instructions: what the researcher wants every conversation of the project to know (owner, 2026-12-11:
 * 「重新接上项目说明文件」).
 *
 * The kernel's own row reads them (`@deepseek-ai/dsh-agent-instructions`, mounted by the socket's preset): at the first
 * request of every session it hands the model the user-global chain, which starts at `$DSH_HOME/AGENTS.md`. The control
 * plane writes that one file into the runtime's DSH home — the same directory it writes the profile patch and the
 * credentials into, outside `/workspace`, so no tool of the model can write its own instructions — at every runtime
 * bootstrap and again when the researcher saves. The project's workspace files are never read as instructions (the
 * row's project candidates are empty): an uploaded or model-written `AGENTS.md` is material, not a standing order.
 *
 * Kept as one file in the project's own meta directory, so it is backed up, exported and deleted with the project and
 * reads the same under either project store. A saved change reaches the conversations that start after it; a
 * conversation already running keeps what it began with.
 *
 * @module projectInstructions
 */

import fs from "node:fs/promises";
import path from "node:path";

import { HttpError, assertNoSymlinkPath, writeFileAtomicNoFollow } from "./security.mjs";

/** The kernel row's own budget for the user-global chain (`maxBytes` in the preset): a longer file would be truncated. */
export const PROJECT_INSTRUCTIONS_MAX_BYTES = 32_768;

/** The file in the project's meta directory, and the one the kernel reads in its home. */
const STORED_FILE = "instructions.md";
export const RUNTIME_INSTRUCTIONS_FILE = "AGENTS.md";

/** @param {any} project @returns {string} */
function storedPath(project) {
  return path.join(project.metaDir ?? path.join(project.rootDir, ".openscience"), STORED_FILE);
}

/**
 * What the project's instructions say now, and when they were saved; empty when there are none.
 * @param {any} project @returns {Promise<{ text: string, updatedAt: string | null }>}
 */
export async function readProjectInstructions(project) {
  const file = storedPath(project);
  await assertNoSymlinkPath(project.rootDir, file, { allowMissingTail: true });
  try {
    const [raw, stat] = await Promise.all([fs.readFile(file, "utf8"), fs.stat(file)]);
    // The file ends with one newline; the text is what was saved, so a text of exactly the budget reads back within it
    // (review R11, 2026-12-11).
    return { text: raw.replace(/\n$/, ""), updatedAt: stat.mtime.toISOString() };
  } catch (error) {
    if (/** @type {any} */ (error)?.code === "ENOENT") return { text: "", updatedAt: null };
    throw error;
  }
}

/**
 * The text as it is kept: line endings normalised, surrounding blank lines dropped, nothing else changed.
 * @param {unknown} value @returns {string}
 */
export function normalizeProjectInstructions(value) {
  if (typeof value !== "string") throw new HttpError(400, "invalid_payload", "Project instructions must be text.");
  if (value.includes("\u0000")) throw new HttpError(400, "invalid_payload", "Project instructions cannot contain a NUL character.");
  const text = value.replace(/\r\n?/g, "\n").trim();
  if (Buffer.byteLength(text, "utf8") > PROJECT_INSTRUCTIONS_MAX_BYTES) {
    throw new HttpError(413, "project_instructions_too_large", `Project instructions are limited to ${PROJECT_INSTRUCTIONS_MAX_BYTES} bytes.`);
  }
  return text;
}

/**
 * Save the project's instructions; an empty text removes them.
 * @param {any} project @param {unknown} value @returns {Promise<{ text: string, updatedAt: string | null }>}
 */
export async function saveProjectInstructions(project, value) {
  const text = normalizeProjectInstructions(value);
  const file = storedPath(project);
  if (!text) {
    await assertNoSymlinkPath(project.rootDir, file, { allowMissingTail: true });
    await fs.rm(file, { force: true });
    return { text: "", updatedAt: null };
  }
  await writeFileAtomicNoFollow(project.rootDir, file, `${text}\n`, { encoding: "utf8", mode: 0o600 });
  return readProjectInstructions(project);
}

/**
 * Put the project's instructions where the kernel reads them, in one runtime's DSH home: written when there are some,
 * removed when there are none (an empty file would still be rendered as an empty section). A remote runtime's writer
 * cannot remove a file, so it is given an empty one.
 * @param {any} project @param {string} dshHomeDir
 * @param {{ writeFile?: (root: string, file: string, content: string, options?: any) => Promise<any>, hostHome?: boolean }} [options]
 * @returns {Promise<"written" | "removed" | "emptied">}
 */
export async function syncProjectInstructionsFile(project, dshHomeDir, { writeFile = writeFileAtomicNoFollow, hostHome = true } = {}) {
  const { text } = await readProjectInstructions(project);
  const target = path.join(dshHomeDir, RUNTIME_INSTRUCTIONS_FILE);
  if (text.trim()) {
    await writeFile(project.rootDir, target, `${text}\n`, { encoding: "utf8", mode: 0o600 });
    return "written";
  }
  if (!hostHome) {
    await writeFile(project.rootDir, target, "", { encoding: "utf8", mode: 0o600 });
    return "emptied";
  }
  await fs.rm(target, { force: true });
  return "removed";
}
