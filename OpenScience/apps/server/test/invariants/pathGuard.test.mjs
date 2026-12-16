// INV-36: a path the control plane's scoped guard accepts always names a file inside the workspace, and a scoped
// no-follow open never reads a file outside it — over generated paths with `..`, `.`, empty parts, absolute and drive
// forms, backslashes, NUL, look-alike characters, and symbolic links (file, directory, relative) inside the string.
// Real `resolveScopedPath` and `openScopedFileNoFollow` (security.mjs), which the research tools' file inputs reach
// (resultDeliveryCapture.mjs `stableBytes`, resultLineage.mjs render). HOLDS (property, seeded).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openScopedFileNoFollow, resolveScopedPath } from "../../src/security.mjs";
import { rng } from "./modelChecker.mjs";

test("INV-36 the scoped path guard keeps every accepted path, and every no-follow open, inside the workspace (HOLDS, 4000 seeded paths + 11 pinned)", async () => {
  const base = await realpath(await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "inv-path-")));
  const root = path.join(base, "workspace");
  const outside = path.join(base, "outside");
  try {
    await mkdir(path.join(root, "sub"), { recursive: true });
    await mkdir(outside);
    for (const name of ["a.txt", "sub/b.txt"]) await writeFile(path.join(root, name), "IN");
    await writeFile(path.join(outside, "secret.txt"), "OUT");
    await symlink(path.join(outside, "secret.txt"), path.join(root, "link_out.txt"));
    await symlink(outside, path.join(root, "linkdir"));
    await symlink("../../outside", path.join(root, "sub", "rel_out"));
    await symlink(path.join(root, "a.txt"), path.join(root, "link_in.txt"));
    const segments = ["a.txt", "sub", "b.txt", "..", ".", "", "link_out.txt", "linkdir", "rel_out", "link_in.txt", "secret.txt", "outside",
      "workspace", "ａ.txt", "a\u0301.txt", "%2e%2e", "..\\", "\\..", "a.txt\u0000", "C:", " "];
    const prefixes = ["", "./", "/", `${root}/`, `${outside}/`, "../", "C:\\", "\\\\"];
    const random = rng(36);
    let accepted = 0;
    let opened = 0;
    for (let i = 0; i < 4000; i += 1) {
      const parts = Array.from({ length: Math.floor(random() * 6) }, () => segments[Math.floor(random() * segments.length)]);
      const value = prefixes[Math.floor(random() * prefixes.length)] + parts.join(random() < 0.9 ? "/" : "\\");
      let full;
      try { full = resolveScopedPath(root, value); } catch { continue; }
      accepted += 1;
      assert.ok(full === root || full.startsWith(root + path.sep), `accepted ${JSON.stringify(value)} → ${full}, outside the workspace`);
      let handle = null;
      try {
        const result = await openScopedFileNoFollow(root, full);
        handle = result.handle;
        opened += 1;
        const text = (await handle.readFile("utf8"));
        assert.equal(text, "IN", `opened ${JSON.stringify(value)} and read a file outside the workspace`);
      } catch (error) {
        if (error instanceof assert.AssertionError) throw error;
      } finally { await handle?.close(); }
    }
    assert.ok(accepted > 200 && opened > 5, `generator too weak: ${accepted} accepted, ${opened} opened`);
    // Pinned cases: the plain forms open, and each way out named in the tree is refused.
    for (const value of ["a.txt", "sub/b.txt", "./a.txt", "sub/../a.txt", "sub/./b.txt"]) {
      const { handle } = await openScopedFileNoFollow(root, resolveScopedPath(root, value));
      try { assert.equal(await handle.readFile("utf8"), "IN", value); } finally { await handle.close(); }
    }
    for (const value of ["link_out.txt", "linkdir/secret.txt", "sub/rel_out/secret.txt", "../outside/secret.txt", `${outside}/secret.txt`, "link_in.txt"]) {
      await assert.rejects(async () => {
        const { handle } = await openScopedFileNoFollow(root, resolveScopedPath(root, value));
        await handle.close();
      }, undefined, `${value} was opened`);
    }
  } finally { await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
