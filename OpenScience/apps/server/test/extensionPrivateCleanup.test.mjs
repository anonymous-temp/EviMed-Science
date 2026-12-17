import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { patientMatchingGenerationRoot } from "../src/patientMatchingLifecycleArtifacts.mjs";
import { removePrivateExtensionFiles, removeProjectGenerationFiles } from "../src/extensionPrivateCleanup.mjs";

test("account cleanup removes only its fixed private namespaces without following links or deleting another account", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "evimed-extension-purge-")));
  const hash = value => createHash("sha256").update(value).digest("hex");
  try {
    const untouched = path.join(root, "untouched");
    await fs.writeFile(untouched, "outside bytes");
    for (const namespace of ["skill-library", "personal-skill-generations", "patient-matching-generations", "extension-generations", "extension-operations", "data-analysis"]) {
      const owned = path.join(root, ".openscience", namespace, hash("alice"));
      const other = path.join(root, ".openscience", namespace, hash("bob"));
      await fs.mkdir(path.join(owned, "nested"), { recursive: true });
      await fs.mkdir(other, { recursive: true });
      await fs.writeFile(path.join(owned, "nested", "resource"), "private bytes");
      await fs.symlink(untouched, path.join(owned, "link"));
      await fs.writeFile(path.join(other, "resource"), "other bytes");
    }
    await removePrivateExtensionFiles(root, "alice");
    await removePrivateExtensionFiles(root, "alice");
    assert.equal(await fs.readFile(untouched, "utf8"), "outside bytes");
    for (const namespace of ["skill-library", "personal-skill-generations", "patient-matching-generations", "extension-generations", "extension-operations", "data-analysis"]) {
      await assert.rejects(fs.stat(path.join(root, ".openscience", namespace, hash("alice"))), { code: "ENOENT" });
      assert.equal(await fs.readFile(path.join(root, ".openscience", namespace, hash("bob"), "resource"), "utf8"), "other bytes");
    }
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("project cleanup removes only that project's generation trees, at the path the generation writer uses, without following links", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "evimed-generation-purge-")));
  const hash = value => createHash("sha256").update(value).digest("hex");
  try {
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "keep"), "outside bytes");
    const generation = "a".repeat(64);
    const rootOf = (user, project) => patientMatchingGenerationRoot({ dataDir: root },
      { ownerHash: hash(user), projectHash: hash(project), generationHash: generation });
    for (const [user, project] of [["alice", "p1"], ["alice", "p2"], ["bob", "p1"]]) {
      await fs.mkdir(path.join(rootOf(user, project), "selected", "package"), { recursive: true });
      await fs.writeFile(path.join(rootOf(user, project), "selected", "package", "index.mjs"), "x");
    }
    await removeProjectGenerationFiles(root, "alice", "p1");
    await removeProjectGenerationFiles(root, "alice", "p1");
    await assert.rejects(fs.stat(path.dirname(rootOf("alice", "p1"))), { code: "ENOENT" });
    await fs.stat(rootOf("alice", "p2"));
    await fs.stat(rootOf("bob", "p1"));
    // A symlinked owner directory is unreachable: the scoped open refuses it and nothing outside is touched.
    const linked = path.join(root, ".openscience", "personal-skill-generations", hash("carol"));
    await fs.mkdir(path.dirname(linked), { recursive: true });
    await fs.symlink(outside, linked);
    await removeProjectGenerationFiles(root, "carol", "p1").catch(() => {});
    assert.equal(await fs.readFile(path.join(outside, "keep"), "utf8"), "outside bytes");
    // No tree at all is fine.
    await removeProjectGenerationFiles(await fs.mkdtemp(path.join(root, "empty-")), "dave", "p9");
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
