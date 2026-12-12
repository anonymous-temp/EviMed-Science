#!/usr/bin/env node
/**
 * `node --test <globs>` that fails when it ran nothing (2026-12-11, E2 D5).
 *
 * Hidden knowledge: `node --test 'dir/*.test.mjs'` whose pattern matches no file
 * exits 0 (Node 22 and 24 expand the pattern themselves and run the empty set), and
 * a `--test-name-pattern` that matches no test exits 0 too. A package script built
 * on a glob is therefore green the day its directory is renamed. This wrapper
 * expands the patterns itself, refuses an empty file list by name, runs one
 * `node --test` with the counting reporter beside the caller's (or the default)
 * reporter, and fails a run that executed zero tests.
 *
 *   node scripts/test/runNodeTests.mjs [node and --test flags…] <file or glob>…
 *
 * Arguments that start with `-` are passed to node as given (write values with
 * `=`, as in `--import=./x.mjs` or `--test-concurrency=1`); the rest are files or
 * glob patterns relative to the current directory.
 *
 * @module runNodeTests
 */
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { countingReporterFlags, readCounts } from "./runServerTests.mjs";

/**
 * Split the arguments into node flags and the files the patterns name.
 * @param {readonly string[]} args
 * @param {{ cwd?: string, glob?: (pattern: string, options: { cwd: string }) => string[] }} [options]
 * @returns {{ flags: string[], patterns: string[], files: string[], unmatched: string[] }}
 */
export function resolveTestArguments(args, { cwd = process.cwd(), glob = (pattern, options) => globSync(pattern, options) } = {}) {
  const flags = args.filter((arg) => arg.startsWith("-"));
  const patterns = args.filter((arg) => !arg.startsWith("-"));
  /** @type {Set<string>} */
  const files = new Set();
  /** @type {string[]} */
  const unmatched = [];
  for (const pattern of patterns) {
    const matched = glob(pattern, { cwd }).filter((name) => /\.(c|m)?[jt]s$/.test(name));
    if (!matched.length) unmatched.push(pattern);
    for (const name of matched) files.add(name);
  }
  return { flags, patterns, files: [...files].sort(), unmatched };
}

/**
 * @param {readonly string[]} args
 * @param {{ execute?: typeof spawnSync, env?: Record<string, string | undefined>, cwd?: string, glob?: (pattern: string, options: { cwd: string }) => string[], counts?: typeof readCounts }} [options]
 * @returns {number} the exit status
 */
export function runNodeTests(args, { execute = spawnSync, env = process.env, cwd = process.cwd(), glob, counts = readCounts } = {}) {
  const { flags, patterns, files, unmatched } = resolveTestArguments(args, { cwd, glob });
  if (!patterns.length) {
    console.error("node tests: no file or pattern was given — a run of nothing is not a pass.");
    return 1;
  }
  if (unmatched.length) {
    console.error(`node tests: no test file matches ${unmatched.map((pattern) => `"${pattern}"`).join(", ")} — a pattern that matches nothing is not a pass.`);
    return 1;
  }
  const scratch = mkdtempSync(path.join(os.tmpdir(), "node-test-counts-"));
  try {
    const destination = path.join(scratch, "counts.json");
    const testFlags = flags.filter((flag) => !flag.startsWith("--import"));
    const nodeFlags = flags.filter((flag) => flag.startsWith("--import"));
    const result = execute(process.execPath, [...nodeFlags, "--test", ...testFlags, ...countingReporterFlags(testFlags, destination), ...files], { stdio: "inherit", cwd, env });
    if (result.status === null) return 1;
    const counted = counts(destination);
    if (!counted) {
      console.error(`node tests: the run (${files.length} files) left no test count, so it cannot be told from a run of nothing — failed.`);
      return result.status || 1;
    }
    if (counted.executed === 0) {
      console.error(`node tests: ${files.length} files ran and executed no test (${counted.skipped} skipped) — not a pass.`);
      return result.status || 1;
    }
    return result.status;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = runNodeTests(process.argv.slice(2));
}
