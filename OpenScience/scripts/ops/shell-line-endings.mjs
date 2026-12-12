import fs from "node:fs/promises";
import path from "node:path";

const SHELL_SOURCE = /(?:\.sh|^Dockerfile(?:\.[A-Za-z0-9._-]+)?)$/;
const SKIPPED = new Set(["node_modules", ".git", "dist", "build"]);

/**
 * Shell scripts and Dockerfiles under `roots` that contain a carriage return (B2-10). A CRLF `#!/usr/bin/env bash` fails
 * at run time with a message about a file that is not there, and in a Dockerfile it ends up inside a RUN line; the
 * compliance audit reads sources with CRLF folded to LF so that its text checks do not depend on a checkout, which is
 * exactly why it never saw this. A walk that finds no file is an error, not a pass: it means the roots are wrong.
 * @param {string} base @param {string[]} roots directories relative to base
 * @returns {Promise<{ scanned: number, withCarriageReturn: string[] }>}
 */
export async function shellSourcesWithCarriageReturn(base, roots) {
  const found = [];
  let scanned = 0;
  const walk = async (directory) => {
    for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) await walk(full); continue; }
      if (!entry.isFile() || !SHELL_SOURCE.test(entry.name)) continue;
      scanned += 1;
      if ((await fs.readFile(full)).includes(0x0d)) found.push(path.relative(base, full));
    }
  };
  for (const root of roots) await walk(path.join(base, root));
  if (scanned === 0) throw new Error(`shell_line_endings_scanned_nothing: no shell script or Dockerfile under ${roots.join(", ")}`);
  return { scanned, withCarriageReturn: found };
}
