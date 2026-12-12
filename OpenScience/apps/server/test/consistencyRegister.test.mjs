// E2 consistency-1 / E7 §E: every data class has a written consistency level (packages/domain/src/consistency.json) and something that
// holds it. Every strong class names at least one existing test file, database constraint or reconciliation query, and every name
// given resolves: a test file exists, a constraint is declared in the server's DDL (or the consistency constraints), a reconciliation
// id is a check of scripts/ops/reconcile-invariants.mjs.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CONSISTENCY_CONSTRAINTS } from "../src/consistencyConstraints.mjs";
import { RECONCILIATION_CHECKS } from "../../../scripts/ops/reconcile-invariants.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const register = JSON.parse(readFileSync(path.join(ROOT, "packages/domain/src/consistency.json"), "utf8"));
const SRC = path.join(ROOT, "apps/server/src");

/** Every server source file's text, read once (only apps/server/src). */
function serverSources() {
  /** @type {string[]} */
  const texts = [];
  const walk = (/** @type {string} */ directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".mjs")) texts.push(readFileSync(full, "utf8"));
    }
  };
  walk(SRC);
  return texts.join("\n");
}

test("E2-consistency-1: every data class has a level, and every strong class names a mechanism that exists", () => {
  const classes = register.classes;
  assert.ok(Array.isArray(classes) && classes.length >= 15, `the register lists ${classes?.length} classes`);
  const ids = new Set();
  const sources = serverSources();
  const declared = new Set(CONSISTENCY_CONSTRAINTS.map((constraint) => constraint.name));
  const checks = new Set(RECONCILIATION_CHECKS.map((check) => check.id));
  let resolved = 0;
  for (const entry of classes) {
    assert.ok(!ids.has(entry.id), `${entry.id} once`);
    ids.add(entry.id);
    assert.ok(register.levels.includes(entry.level), `${entry.id}: level ${entry.level}`);
    assert.ok(typeof entry.data === "string" && entry.data && typeof entry.holds === "string" && entry.holds, `${entry.id}: says what it is and what holds it`);
    for (const file of entry.tests) { assert.ok(existsSync(path.join(ROOT, file)), `${entry.id}: test ${file} exists`); resolved += 1; }
    for (const name of entry.constraints) {
      assert.ok(declared.has(name) || new RegExp(`\\b${name}\\b`).test(sources), `${entry.id}: constraint ${name} is declared`);
      resolved += 1;
    }
    for (const id of entry.reconcile) { assert.ok(checks.has(id), `${entry.id}: reconciliation ${id} is a check of the script`); resolved += 1; }
    if (entry.level === "strong") {
      assert.ok(entry.tests.length + entry.constraints.length + entry.reconcile.length > 0, `${entry.id} is strong and names what holds it`);
    }
  }
  assert.ok(resolved >= 40, `resolved ${resolved} names`);
  // Every consistency constraint and every reconciliation check belongs to a class of the register.
  for (const constraint of CONSISTENCY_CONSTRAINTS) {
    assert.ok(classes.some((entry) => entry.constraints.includes(constraint.name)), `${constraint.name} is in a class`);
  }
  for (const check of RECONCILIATION_CHECKS) {
    const holder = check.holds.startsWith("constraint:") ? classes.find((entry) => entry.constraints.includes(check.holds.slice("constraint:".length)))
      : classes.find((entry) => entry.id === check.holds);
    assert.ok(holder, `${check.id} holds a class of the register (${check.holds})`);
  }
});
