// A capability's skill body, scripts and references exist once.
//
// They used to be kept in three trees that had to be byte-identical —
// `capabilities/<id>/` (the manifest source), `capability-skills/<id>/` (what
// the image ships) and, for eleven old packages, `runtime/skills/evimed/<id>/`
// — and the copies disagreed three times in production, each time costing a
// finished package: a run was told to satisfy a preflight the gate no longer
// held, and it looked exactly like nothing having happened. A test that held
// the copies equal only reported the disagreement after it had been written.
//
// Now `capability-skills/<id>/` is the one source of `SKILL.md`, `scripts/` and
// `references/`; `capabilities/<id>/` holds `capability.yaml` and nothing else;
// `runtime/skills/evimed/` holds the one agent package the image takes whole,
// `open-domain-answer`. What is left to guard is that this stays true, and that
// the one generated copy — `packages/socket/capability-skills/`, which the
// socket's prepack makes for the npm tarball and which is gitignored — is not a
// stale tarball of an older source.
//
// This is a walk assertion, so it also has to prove it walked: a scan that finds
// nothing is a broken scan reporting a clean tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** @param {string} dir @returns {Promise<string[]>} directory names, sorted */
async function directories(dir) {
  const entries = await readdir(path.join(repoRoot, dir), { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

/** @param {string} dir @returns {Promise<Map<string, Buffer>>} every file under `dir`, by path relative to it */
async function filesUnder(dir) {
  /** @type {Map<string, Buffer>} */
  const found = new Map();
  const absolute = path.join(repoRoot, dir);
  for (const entry of await readdir(absolute, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    found.set(path.relative(absolute, file), await readFile(file));
  }
  return found;
}

test("a capability's directory holds its manifest and nothing else; its body lives once, in capability-skills/", async () => {
  const capabilities = await directories("capabilities");
  assert.ok(capabilities.length >= 20, `only ${capabilities.length} capabilities found — the walk read nothing`);
  const second = [];
  for (const id of capabilities) {
    const files = [...(await filesUnder(path.join("capabilities", id))).keys()];
    for (const file of files) if (file !== "capability.yaml") second.push(`capabilities/${id}/${file}`);
    assert.ok(files.includes("capability.yaml"), `capabilities/${id} has no capability.yaml`);
  }
  assert.deepEqual(second, [], "a second copy of a capability's body, script or reference: it belongs in capability-skills/ only");

  const unshipped = [];
  for (const id of capabilities) {
    const body = await readFile(path.join(repoRoot, "capability-skills", id, "SKILL.md"), "utf8").catch(() => "");
    if (!body.trim()) unshipped.push(id);
  }
  assert.deepEqual(unshipped, [], "a capability whose skill is missing from capability-skills/ delegates a child that reads nothing");
});

test("a shared skill body without a capability of its own ships a body", async () => {
  // capability-skills/ also holds bodies several capabilities name — citation-integrity, manuscript-humanize, deep-research,
  // biomedical-database-search. They own no capability directory, and demanding one would be demanding a capability nobody wants to offer.
  const capabilities = new Set(await directories("capabilities"));
  const shared = (await directories("capability-skills")).filter((name) => !capabilities.has(name));
  assert.ok(shared.length >= 3, `expected the shared bodies, found ${shared.join(", ") || "none"}`);
  for (const name of shared) {
    const body = await readFile(path.join(repoRoot, "capability-skills", name, "SKILL.md"), "utf8");
    assert.ok(body.trim().length > 0, `${name} ships an empty body`);
  }
});

test("runtime/skills/evimed holds the one agent package the image takes whole, and no copy of a capability", async () => {
  assert.deepEqual(await directories("runtime/skills/evimed"), ["open-domain-answer"]);
});

test("the generated prepack copy is the source, when one exists", async () => {
  // `packages/socket/capability-skills/` is made by the socket's prepack (`cpSync` of `capability-skills/`) and is gitignored, so it is
  // absent in a fresh clone until a pack runs. Absent is fine — a copy that does not exist cannot drift. Present and different is a stale tarball.
  const packed = await filesUnder("packages/socket/capability-skills");
  if (packed.size === 0) return;
  const source = await filesUnder("capability-skills");
  assert.ok(source.size > 30, `only ${source.size} files under capability-skills/ — the walk read nothing`);
  const stale = [];
  for (const [file, bytes] of packed) {
    if (!source.get(file)?.equals(bytes)) stale.push(`${file} differs from, or is absent in, capability-skills/`);
  }
  for (const file of source.keys()) if (!packed.has(file)) stale.push(`${file} is missing from the packed copy`);
  assert.deepEqual(
    stale, [],
    "the packed copy of the skill bodies is stale: a tarball would ship instructions the source no longer holds. "
    + `Run: pnpm --filter @evimed/dsh-socket prepack\n${stale.slice(0, 20).join("\n")}`,
  );
});
