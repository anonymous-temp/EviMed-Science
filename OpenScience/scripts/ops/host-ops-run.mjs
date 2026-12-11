#!/usr/bin/env node
/**
 * Run one host-side ops script of this release with its dependency link prepared (B1-2c).
 *
 *   node [--env-file=<.env>] <release>/OpenScience/scripts/ops/host-ops-run.mjs <script.mjs> [arguments...]
 *
 * A release cut outside host-release-switch.sh has no `node_modules/@evimed/domain`, and every host ops script whose
 * imports reach the server vocabulary (the OpenViking and VCR backup, retention, the checks) then died at link time
 * with ERR_MODULE_NOT_FOUND while the units around them looked configured (release 8cf7ad4b561a, 2026-12-10: no backup
 * ran for a day). The units name this wrapper instead of the script, so the link is prepared (idempotently, by the very
 * helper the switch runs) before the script's imports are resolved; when it cannot be prepared the wrapper exits 1 at
 * once with `host_ops_dependency_missing` and the reason, and the script never starts half-linked. The script is named
 * by its file name inside this directory: no path, no `..`.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareHostOpsDependencies } from "./prepare-host-ops-dependencies.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [name, ...rest] = process.argv.slice(2);
if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.mjs$/.test(name) || name === path.basename(fileURLToPath(import.meta.url))) {
  console.error(JSON.stringify({ status: "failed", errorCode: "host_ops_script_invalid", script: name ?? null }));
  process.exit(2);
}
try {
  const prepared = prepareHostOpsDependencies(path.resolve(here, "../.."));
  if (prepared.createdLink) console.error(JSON.stringify({ notice: "host_ops_dependency_prepared", link: prepared.dependencyLink }));
} catch (error) {
  console.error(JSON.stringify({ status: "failed", errorCode: "host_ops_dependency_missing", reason: error instanceof Error ? error.message : String(error),
    fix: "node scripts/ops/prepare-host-ops-dependencies.mjs --source-root <release>/OpenScience, as the release switch does" }));
  process.exit(1);
}
// The script sees its own arguments, as if it had been started directly.
process.argv = [process.argv[0], path.join(here, name), ...rest];
await import(pathToFileURL(path.join(here, name)).href);
