#!/usr/bin/env node
/**
 * Find, and replace by real copies, the symbolic links of a release tree that point out of it (B1-5b).
 *
 *   node scripts/ops/release-tree-links.mjs check       <release-dir> [--allow <prefix>]...
 *   node scripts/ops/release-tree-links.mjs materialize <release-dir> [--allow <prefix>]...
 *
 * The release in service on 2026-12-10 (8cf7ad4b561a) was cut by hand: its monitoring configuration, the SearXNG
 * settings and OpenViking's memory templates were links to `/srv/evimed-science/releases/7e069ece61a7/...`. Release
 * retention (`release-retention.mjs`) holds a release only when a container's mount source or compose label names it, so
 * it would have removed 7e069 at the next switch and the next recreate of Prometheus, SearXNG or OpenViking would have
 * mounted a path that is not there; and a delta seeded from that tree would have written its overlay through the links,
 * into the previous release. A tree whose links stay inside it has neither problem.
 *
 * `check` exits 1, naming each link, when any link resolves outside <release-dir> (relative links that stay inside, such
 * as node_modules/@evimed/domain, are fine; a prefix given with --allow, such as the host's shared directory, which is
 * never pruned, is a place a link may point to). `materialize` replaces each such link, before an overlay is written, by a
 * copy of what it points to (`cp -a`, so modes and owners survive), and checks the result again; a link that cannot be
 * resolved is an error naming it, never skipped. A walk that sees no entry at all is an error: the directory is not a
 * release tree.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @param {string} child @param {string} parent */
const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/**
 * @param {string} releaseDir @param {string[]} [allow]
 * @returns {{ scanned: number, outbound: { path: string, target: string, resolved: string | null }[] }}
 */
export function findOutboundLinks(releaseDir, allow = []) {
  const root = fs.realpathSync(releaseDir);
  const allowed = allow.map((prefix) => path.resolve(prefix));
  /** @type {{ path: string, target: string, resolved: string | null }[]} */
  const outbound = [];
  let scanned = 0;
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      scanned += 1;
      if (entry.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        let resolved = null;
        try { resolved = fs.realpathSync(full); } catch { /* dangling */ }
        // A dangling link is judged by where it points lexically.
        const lexical = path.resolve(path.dirname(full), target);
        const where = resolved ?? lexical;
        if (!inside(where, root) && !allowed.some((prefix) => inside(where, prefix))) outbound.push({ path: path.relative(root, full), target, resolved });
      } else if (entry.isDirectory()) walk(full);
    }
  };
  walk(root);
  if (scanned === 0) throw new Error(`release_tree_links_scanned_nothing: ${releaseDir} holds no entry`);
  return { scanned, outbound };
}

/** Replace every outbound link by a copy of its target; up to three passes, because a copied directory can carry links of its own. */
export function materializeOutboundLinks(releaseDir, allow = []) {
  const root = fs.realpathSync(releaseDir);
  const replaced = [];
  for (let pass = 0; pass < 3; pass += 1) {
    const { outbound } = findOutboundLinks(root, allow);
    if (outbound.length === 0) return { replaced };
    for (const link of outbound) {
      if (!link.resolved) throw new Error(`release_tree_link_dangling: ${link.path} -> ${link.target} points at nothing, so there is nothing to copy`);
      const full = path.join(root, link.path);
      const staging = `${full}.materializing`;
      fs.rmSync(staging, { recursive: true, force: true });
      execFileSync("cp", ["-a", "--", link.resolved, staging], { stdio: "pipe" });
      fs.unlinkSync(full);
      fs.renameSync(staging, full);
      replaced.push({ path: link.path, from: link.resolved });
    }
  }
  const left = findOutboundLinks(root, allow).outbound;
  if (left.length > 0) throw new Error(`release_tree_links_remain: ${left.map((link) => link.path).join(", ")}`);
  return { replaced };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, directory, ...rest] = process.argv.slice(2);
    const allow = [];
    for (let index = 0; index < rest.length; index += 2) {
      if (rest[index] !== "--allow" || !rest[index + 1]) throw new Error(`unknown argument ${rest[index]}`);
      allow.push(rest[index + 1]);
    }
    if (!["check", "materialize"].includes(mode) || !directory) throw new Error("usage: release-tree-links.mjs check|materialize <release-dir> [--allow <prefix>]...");
    if (mode === "check") {
      const { scanned, outbound } = findOutboundLinks(directory, allow);
      if (outbound.length > 0) {
        for (const link of outbound) process.stderr.write(`release_tree_link_leaves_tree: ${link.path} -> ${link.target}\n`);
        process.stderr.write(`${outbound.length} link(s) of ${directory} point out of it; a later release pruning the target would break them. Replace each by a copy (release-tree-links.mjs materialize)\n`);
        process.exit(1);
      }
      process.stdout.write(`${JSON.stringify({ scanned, outbound: 0 })}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(materializeOutboundLinks(directory, allow))}\n`);
    }
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exit(1); }
}
