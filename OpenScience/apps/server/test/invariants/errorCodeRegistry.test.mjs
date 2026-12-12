// E6 P05 / item "every error code the source emits is in the domain error registry, and the reverse" (2026-12-11).
//
// REFUTED both ways when first written: 716 codes thrown as `new HttpError(status, "code")` under apps/server/src were not in
// ALL_ERROR_CODES (so the web shows no sentence of its own for them), and 149 registered codes were spelled nowhere outside the
// registry. Registering seven hundred codes is a sweep of its own; until it is done the two sets are frozen in
// `errorCodeRegistry.frozen.json`: a NEW unregistered emission fails here (register it with its sentence), a NEW dead entry fails
// (delete it), and an entry that stopped being a gap must leave the frozen list, so both lists only shrink.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { ALL_ERROR_CODES } from "../../../../packages/domain/src/errorCodes.mjs";

const OPEN_SCIENCE = path.resolve(import.meta.dirname, "../../../..");
const FROZEN = JSON.parse(await readFile(new URL("./errorCodeRegistry.frozen.json", import.meta.url), "utf8"));

/** @param {string} root @param {RegExp} names @param {(file: string, text: string) => void} visit */
async function walk(root, names, visit) {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) { if (!["node_modules", "test", "tests", "dist", "fixtures", "__pycache__"].includes(entry.name)) await walk(full, names, visit); }
    else if (entry.isFile() && names.test(entry.name) && !/\.test\./.test(entry.name)) visit(path.relative(OPEN_SCIENCE, full), await readFile(full, "utf8"));
  }
}

/** The codes the server throws as HttpError, and every quoted identifier the source trees spell. */
export async function scanErrorCodes() {
  /** @type {Set<string>} */
  const emitted = new Set();
  let serverFiles = 0;
  await walk(path.join(OPEN_SCIENCE, "apps/server/src"), /\.mjs$/, (_file, text) => {
    serverFiles += 1;
    for (const match of text.matchAll(/new HttpError\(\s*\d{3}\s*,\s*["']([a-z][a-z0-9_]+)["']/g)) emitted.add(match[1]);
  });
  /** @type {Set<string>} */
  const spelled = new Set();
  let spellingFiles = 0;
  for (const root of ["apps/server/src", "apps/web/src", "packages/domain/src", "packages/socket/src", "packages/socket/plugins", "packages/harness-port/src", "runtime/mcp/evimed-research"]) {
    await walk(path.join(OPEN_SCIENCE, root), /\.(mjs|js|ts|tsx|py)$/, (file, text) => {
      if (file === "packages/domain/src/errorCodes.mjs") return;
      spellingFiles += 1;
      for (const match of text.matchAll(/["'`]([a-z][a-z0-9_-]{2,})["'`]/g)) spelled.add(match[1]);
    });
  }
  return { emitted, spelled, serverFiles, spellingFiles };
}

test("REG-1 every code the server throws is registered, except the frozen backlog, which only shrinks", async () => {
  const { emitted, serverFiles } = await scanErrorCodes();
  assert.ok(serverFiles >= 500 && emitted.size >= 1000, `scanned ${serverFiles} modules and found ${emitted.size} thrown codes; the scan did not walk`);
  const registered = new Set(ALL_ERROR_CODES);
  const unregistered = [...emitted].filter((code) => !registered.has(code)).sort();
  const frozen = new Set(FROZEN.unregisteredEmitted);
  assert.deepEqual(unregistered.filter((code) => !frozen.has(code)), [], "thrown but not registered: add each to packages/domain/src/errorCodes.mjs with its sentence");
  assert.deepEqual([...frozen].filter((code) => !unregistered.includes(code)), [], "registered or no longer thrown: drop it from errorCodeRegistry.frozen.json");
});

test("REG-2 every registered code is spelled somewhere outside the registry, except the frozen backlog, which only shrinks", async () => {
  const { spelled, spellingFiles } = await scanErrorCodes();
  assert.ok(spellingFiles >= 1500 && ALL_ERROR_CODES.length >= 1000, `scanned ${spellingFiles} files against ${ALL_ERROR_CODES.length} codes`);
  const dead = ALL_ERROR_CODES.filter((code) => !spelled.has(code)).sort();
  const frozen = new Set(FROZEN.registeredNeverSpelled);
  assert.deepEqual(dead.filter((code) => !frozen.has(code)), [], "registered and spelled nowhere: delete it from the registry, or emit it");
  assert.deepEqual([...frozen].filter((code) => !dead.includes(code)), [], "spelled again (or deleted from the registry): drop it from errorCodeRegistry.frozen.json");
});
