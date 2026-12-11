// B2-10: a shell script or Dockerfile with a carriage return is a finding, whatever the checkout's line-ending setting.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { shellSourcesWithCarriageReturn } from "../shell-line-endings.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test("B2-10: over random trees exactly the shell sources holding a CR are named (pinned: a CRLF install script)", async () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const next = rng(seed);
    const dir = await mkdtemp(path.join(tmpdir(), "eol-"));
    try {
      await mkdir(path.join(dir, "scripts/sub"), { recursive: true });
      await mkdir(path.join(dir, "node_modules/x"), { recursive: true });
      const expected = [];
      const names = ["a.sh", "sub/b.sh", "Dockerfile", "sub/Dockerfile.delta", "c.mjs", "sub/notes.md"];
      for (const name of names) {
        const crlf = next() < 0.4;
        await writeFile(path.join(dir, "scripts", name), crlf ? "#!/bin/sh\r\nexit 0\r\n" : "#!/bin/sh\nexit 0\n");
        if (crlf && /\.sh$|Dockerfile/.test(name)) expected.push(path.join("scripts", name));
      }
      await writeFile(path.join(dir, "node_modules/x/dep.sh"), "x\r\n");
      const result = await shellSourcesWithCarriageReturn(dir, ["scripts"]);
      assert.deepEqual(result.withCarriageReturn.sort(), expected.sort(), `seed ${seed}`);
      assert.equal(result.scanned, 4);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test("B2-10: a walk that finds nothing is an error, not a pass", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "eol-"));
  try {
    await mkdir(path.join(dir, "scripts"));
    await assert.rejects(shellSourcesWithCarriageReturn(dir, ["scripts"]), /scanned_nothing/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("B2-10: the repository's own shell sources are LF and .gitattributes pins it", async () => {
  const result = await shellSourcesWithCarriageReturn(repo, ["scripts", "deploy", "runtime", "capabilities"]);
  assert.deepEqual(result.withCarriageReturn, []);
  assert.ok(result.scanned > 50);
  const attributes = await readFile(path.join(repo, "../.gitattributes"), "utf8");
  for (const line of ["*.sh text eol=lf", "Dockerfile text eol=lf", "Dockerfile.* text eol=lf"]) assert.ok(attributes.split("\n").includes(line), line);
});
