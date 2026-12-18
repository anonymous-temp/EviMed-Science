#!/usr/bin/env node
/**
 * Every fix commit has a row in the fix ledger (2026-12-11, E6 §F3).
 *
 * A commit after the ledger's `since` whose subject starts with `fix` or `hotfix` (the repository's conventional prefix) and
 * that changes code, shipped instructions or runtime policy data must be named by a row of `evals/fix-ledger.json`: by its commit hash,
 * by its exact subject, or by a `Fix-Ledger: <row id>` trailer in its message (the hash of a commit is not known while it is
 * being written, so the row may land in the same commit, named by subject or trailer). A decidable check on a closed vocabulary
 * — the commit prefix and file paths — never a reading of the message; no reviewer, label or approval: it runs in CI like any test.
 *
 *   node scripts/ops/check-fix-ledger.mjs            # exit 1 and the list when a fix commit has no row
 *
 * It needs the full history from `since` (the CI job checks out with fetch-depth 0); a `since` the clone does not hold is an
 * error, never a pass.
 *
 * @module check-fix-ledger
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OPEN_SCIENCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const LEDGER_DIR = path.join(OPEN_SCIENCE, "evals/fix-ledger");
export const LEDGER_PATH = LEDGER_DIR;

const FIX_SUBJECT = /^(?:fix|hotfix)(?:\(|:|!)/i;
const SOURCE_FILE = /\.(?:mjs|cjs|js|ts|tsx|py|R|r|sh|sql)$/;
// A fix can ship entirely through a loaded skill, tool catalogue, manifest or policy.
const RUNTIME_DATA = /^(?:OpenScience\/)?(?:capability-skills|capabilities|runtime\/(?:mcp|skills)|packages\/(?:domain|socket)\/src|apps\/server\/src)\/.+\.(?:json|ya?ml|toml|md|txt|jinja2?)$/;
const TEST_PATH = /(?:^|\/)(?:test|tests|__tests__|fixtures)\/|\.test\.|\.spec\.|(?:^|\/)test_[^/]*\.py$|_test\.py$/;
const TRAILER = /^Fix-Ledger:\s*(\S+)\s*$/gim;

/** @typedef {{ hash: string, subject: string, body: string, files: string[] }} Commit */
/** @typedef {{ id: string, commit: string | null, subject: string }} LedgerRow */

/** @param {string} file @returns {boolean} a source file a fix changes behaviour through */
export function isSourceFile(file) {
  return (SOURCE_FILE.test(file) || RUNTIME_DATA.test(file)) && !TEST_PATH.test(file);
}

/** @param {Commit} commit @returns {boolean} */
export function isFixCommit(commit) {
  return FIX_SUBJECT.test(commit.subject) && commit.files.some(isSourceFile);
}

/**
 * The fix commits no ledger row names.
 * @param {readonly Commit[]} commits @param {{ entries: readonly LedgerRow[] }} ledger
 * @returns {Commit[]}
 */
export function uncoveredFixCommits(commits, ledger) {
  const ids = new Set(ledger.entries.map((row) => row.id));
  const subjects = new Set(ledger.entries.map((row) => row.subject));
  const hashes = ledger.entries.map((row) => row.commit).filter((hash) => typeof hash === "string" && hash.length >= 7);
  return commits.filter((commit) => {
    if (!isFixCommit(commit)) return false;
    if (hashes.some((hash) => commit.hash.startsWith(/** @type {string} */ (hash)))) return false;
    if (subjects.has(commit.subject)) return false;
    for (const match of commit.body.matchAll(TRAILER)) if (ids.has(match[1])) return false;
    return true;
  });
}

/**
 * The non-merge commits after `since`, with their changed files.
 * @param {string} since @param {{ cwd?: string, git?: (args: string[]) => string }} [options]
 * @returns {Commit[]}
 */
export function commitsSince(since, { cwd = OPEN_SCIENCE, git = (args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }) } = {}) {
  try { git(["cat-file", "-e", `${since}^{commit}`]); }
  catch { throw new Error(`the ledger's since commit ${since} is not in this clone: check out the full history (fetch-depth 0)`); }
  const out = git(["-c", "core.quotePath=false", "log", "--no-merges", "--name-only", "--format=%x1e%H%x1f%s%x1f%B%x1f", `${since}..HEAD`]);
  return out.split("\x1e").filter((chunk) => chunk.trim()).map((chunk) => {
    const [hash, subject, body, files = ""] = chunk.split("\x1f");
    return { hash: hash.trim(), subject, body, files: files.split("\n").map((line) => line.trim()).filter(Boolean)
      .map((file) => file.replace(/^OpenScience\//, "")) };
  });
}

/**
 * Load the fix ledger from either the conflict-free per-row directory (`evals/fix-ledger/` with `_schema.json` + `<id>.json`)
 * or a legacy single JSON file path. Returns the canonical `{ ...schema, entries }` object.
 * @param {string} [targetPath]
 * @returns {any}
 */
export function loadLedger(targetPath = LEDGER_DIR) {
  const stat = statSync(targetPath);
  if (!stat.isDirectory()) return JSON.parse(readFileSync(targetPath, "utf8"));
  const schema = JSON.parse(readFileSync(path.join(targetPath, "_schema.json"), "utf8"));
  const files = readdirSync(targetPath)
    .filter((name) => name.endsWith(".json") && name !== "_schema.json")
    .sort();
  const entries = files.map((file) => {
    const row = JSON.parse(readFileSync(path.join(targetPath, file), "utf8"));
    const expected = `${row?.id}.json`;
    if (file !== expected) {
      throw new Error(`fix ledger file ${file} must match row id (${expected})`);
    }
    return row;
  });
  return { ...schema, entries };
}

/** @param {{ ledgerPath?: string, cwd?: string }} [options] @returns {{ checked: number, fixes: number, uncovered: Commit[] }} */
export function checkFixLedger({ ledgerPath = LEDGER_DIR, cwd = OPEN_SCIENCE } = {}) {
  const ledger = loadLedger(ledgerPath);
  const commits = commitsSince(ledger.since, { cwd });
  return { checked: commits.length, fixes: commits.filter(isFixCommit).length, uncovered: uncoveredFixCommits(commits, ledger) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { checked, fixes, uncovered } = checkFixLedger();
    if (uncovered.length) {
      console.error(`fix ledger: ${uncovered.length} of ${fixes} fix commits since the ledger's start have no row in evals/fix-ledger/:`);
      for (const commit of uncovered) console.error(`  ${commit.hash.slice(0, 12)} ${commit.subject}`);
      console.error("Add a row file evals/fix-ledger/<id>.json (commit or exact subject; or put `Fix-Ledger: <row id>` in the commit message) naming the property, eval case or reason that holds the fix.");
      process.exitCode = 1;
    } else {
      console.log(`fix ledger: ${fixes} fix commits of ${checked} since the ledger's start, every one with a row`);
    }
  } catch (error) {
    console.error(`fix ledger: ${/** @type {Error} */ (error).message}`);
    process.exitCode = 1;
  }
}
