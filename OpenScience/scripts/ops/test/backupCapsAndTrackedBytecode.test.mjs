// B1-1 (FIXED in round 1, example only): the writer's and the reader's manifest caps are one derived number.
// B2-11 (FIXED in round 1, no test): no compiled Python is tracked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ops = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(ops, "../..");

test("B1-1: the byte cap is entries x bytes-per-entry on both sides, and 1 M entries at the old 64 MiB cap would have failed (pinned)", async () => {
  const writer = await readFile(path.join(ops, "backup-archive.mjs"), "utf8");
  const reader = await readFile(path.join(ops, "backup_integrity.py"), "utf8");
  const num = (text, pattern) => Number(pattern.exec(text)?.[1].replaceAll("_", ""));
  const w = { perEntry: num(writer, /const manifestBytesPerEntry = (\d[\d_]*);/), entries: num(writer, /const maximumManifestEntries = (\d[\d_]*);/) };
  const r = { perEntry: num(reader, /^MANIFEST_BYTES_PER_ENTRY = (\d[\d_]*)$/m), entries: num(reader, /^MAX_MANIFEST_ENTRIES = (\d[\d_]*)$/m) };
  assert.deepEqual(w, r, "the writer and the reader state the same two numbers");
  assert.match(writer, /const maximumManifestBytes = maximumManifestEntries \* manifestBytesPerEntry;/);
  assert.match(reader, /^MAX_MANIFEST_BYTES = MAX_MANIFEST_ENTRIES \* MANIFEST_BYTES_PER_ENTRY$/m);
  assert.equal(w.entries * w.perEntry, 128 * 1024 * 1024, "the derived cap is the 128 MiB the reader can hold in memory (its parse is ~8x the text)");
  const oldCap = 64 * 1024 * 1024, realisticEntry = 330;
  assert.ok(oldCap / realisticEntry < 250_000, "the old byte cap was reached at about 190-250 k entries, far under its 1 M entry cap");
  assert.ok(w.entries * w.perEntry >= w.entries * realisticEntry, "the derived cap holds the entry cap at a realistic 330 bytes per entry");
});

test("B2-11: no compiled Python is tracked, and .gitignore keeps it out", () => {
  const tracked = execFileSync("git", ["-c", "core.quotePath=false", "ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
  assert.ok(tracked.length > 1000, `${tracked.length} tracked files: the listing must reach the repository`);
  assert.deepEqual(tracked.filter((file) => /(^|\/)__pycache__\/|\.py[co]$/.test(file)), []);
  assert.match(execFileSync("git", ["check-ignore", "-v", "--no-index", "OpenScience/scripts/ops/__pycache__/x.pyc"], { cwd: path.dirname(root), encoding: "utf8" }), /pycache|\*\.py\[cod\]|\.pyc/);
});
