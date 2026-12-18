/**
 * Deliverable file, byte, digest and revision-notes IO for `evimed-run-policy`.
 *
 * Moved from `plugins/run-policy.mjs` (P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/files
 */

import {
  FILE_DELIVERABLE_KIND,
  contractCompanionPaths,
  deliverableDir,
  deliverablePath,
  fileFormatOf,
  workspaceLayout,
} from '@evimed/domain'
import { listDirAt, readBytesAt, readFileAt } from '@evimed/harness-port'
import { sha256Hex } from '../digest.mjs'
import { REVISION_MAX_BYTES, byteLength } from './helpers.mjs'

/** The most files an ordinary deliverable's directory is read for, and the largest one read as bytes. */
const FILE_DELIVERABLE_MAX_FILES = 64
const FILE_DELIVERABLE_MAX_BYTES = 32 * 1024 * 1024

/**
 * @param {Map<string, string>} files @param {string} deliverableId
 * @returns {Promise<{ path: string, sha256: string, bytes: number }[]>}
 */
export async function digestFiles(files, deliverableId) {
  return Promise.all([...files.entries()].map(async ([path, text]) => ({
    path: deliverablePath(deliverableId, path),
    sha256: await sha256Hex(text),
    bytes: byteLength(text),
  })))
}

/**
 * Some manifests omit revision-notes.md. Only this fixed witness may be
 * read beside the named files. It does not extend the receipt's file list.
 * @param {any} ctx @param {string} cwd @param {string} id @param {AbortSignal} signal
 */
export async function readRevisionNotes(ctx, cwd, id, signal) {
  const bytes = await readBytesAt(ctx, cwd, deliverablePath(id, workspaceLayout.revisionNotesFile), REVISION_MAX_BYTES, signal)
  if (!bytes || bytes.length > REVISION_MAX_BYTES) return null
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return null }
}

/**
 * A deliverable's files as the gate and the receipt read them: every output
 * the manifest declares, then every file the contract's own index names.
 *
 * The second half exists for the GEO content pack, whose articles are
 * `articles/<id>.md` with ids the run chooses — a manifest can only declare
 * fixed paths, so `articles.json` names them and the domain says which of its
 * paths to read (`contractCompanionPaths`, inside the deliverable only). Read
 * here, the articles are what the gate judges and what the receipt freezes,
 * rather than an index pointing at files neither ever opened.
 * @param {any} ctx @param {string} cwd @param {string} deliverableId
 * @param {readonly {path: string, required: boolean}[]} expectedOutputs
 * @param {string} [contractKind]
 * @returns {Promise<Map<string, string>>}
 */
export async function readDeliverableFiles(ctx, cwd, deliverableId, expectedOutputs, contractKind = '') {
  /** @type {Map<string, string>} */
  const files = new Map()
  const base = deliverableDir(deliverableId)
  // An ordinary file declares no outputs: its files are whatever its directory holds, text read as text (a receipt
  // freezes what it can hash as text) and the rest by `readFileDeliverableBytes`, for the gate's eyes only.
  if (contractKind === FILE_DELIVERABLE_KIND) {
    for (const fileName of await listDeliverableFileNames(ctx, cwd, base)) {
      const kind = fileFormatOf(fileName).kind
      if (kind === 'office' || kind === 'pdf' || kind === 'image') continue
      const text = await readFileAt(ctx, cwd, `${base}/${fileName}`)
      if (text != null) files.set(fileName, text)
    }
    return files
  }
  for (const output of expectedOutputs) {
    const text = await readFileAt(ctx, cwd, `${base}/${output.path}`)
    if (text != null) files.set(output.path, text)
  }
  for (const relative of contractCompanionPaths(contractKind, files)) {
    if (files.has(relative)) continue
    const text = await readFileAt(ctx, cwd, `${base}/${relative}`)
    if (text != null) files.set(relative, text)
  }
  return files
}

/**
 * The regular, visible files directly inside a deliverable's directory, by name.
 * @param {any} ctx @param {string} cwd @param {string} base
 * @returns {Promise<string[]>}
 */
export async function listDeliverableFileNames(ctx, cwd, base) {
  const entries = await listDirAt(ctx, cwd, base)
  return entries
    .filter((entry) => !entry.directory && !entry.name.startsWith('.') && !entry.name.includes('/'))
    .map((entry) => entry.name)
    .sort()
    .slice(0, FILE_DELIVERABLE_MAX_FILES)
}

/**
 * The bytes of an ordinary deliverable's files that are not text — a Word file, a workbook, a deck, a PDF, a picture —
 * which is all the gate reads of them: whether the package opens. They are never digested into a receipt.
 * @param {any} ctx @param {string} cwd @param {string} deliverableId
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function readFileDeliverableBytes(ctx, cwd, deliverableId) {
  /** @type {Map<string, Uint8Array>} */
  const bytes = new Map()
  const base = deliverableDir(deliverableId)
  for (const fileName of await listDeliverableFileNames(ctx, cwd, base)) {
    const kind = fileFormatOf(fileName).kind
    if (kind !== 'office' && kind !== 'pdf' && kind !== 'image') continue
    const read = await readBytesAt(ctx, cwd, `${base}/${fileName}`, FILE_DELIVERABLE_MAX_BYTES)
    if (read) bytes.set(fileName, read)
  }
  return bytes
}
