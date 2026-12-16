import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Owner 2026-12-16: releases ship on architecture, tests and live checks, not on paired A/B runs. A missing paired proof is a
// label; a proof that exists and fails still stops the switch unless the owner's override file is present.
const script = readFileSync(new URL("../host-release-switch.sh", import.meta.url), "utf8");
const start = script.indexOf("  # Owner 2026-12-16: releases ship on architecture");
const end = script.indexOf("\n  fi\n", start) + "\n  fi\n".length;
assert.ok(start > 0 && end > start, "the qualification block is present");
const block = script.slice(start, end);

function run(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "rq-")); const proof = path.join(dir, "qualification"); mkdirSync(proof);
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(proof, name), body);
  // `node` is stubbed: verify always fails, as for a proof that does not qualify.
  const body = `set -e\nnode() { return 1; }\nRESEARCH_PROOF='${proof}'; NEW=abc; OPS_DIR=/none; LIVE_TREE=/none; REL=/none\n${block}\necho CONTINUED\n`;
  return spawnSync("bash", ["-c", body], { encoding: "utf8" });
}

test("no paired proof: the switch continues with a label", () => {
  const r = run({});
  assert.equal(r.status, 0); assert.match(r.stdout, /no paired proof/); assert.match(r.stdout, /CONTINUED/);
});

test("counterexample kept: a proof that exists and fails still stops the switch", () => {
  const r = run({ "report.json": "{}", "plan.json": "{}" });
  assert.notEqual(r.status, 0); assert.match(r.stdout, /research qualification failed/); assert.doesNotMatch(r.stdout, /CONTINUED/);
});

test("an owner override file lets a failing proof through and says so", () => {
  const r = run({ "report.json": "{}", "plan.json": "{}", "OWNER-OVERRIDE": "owner ruling 2026-12-16" });
  assert.equal(r.status, 0); assert.match(r.stdout, /OWNER OVERRIDE \(owner ruling 2026-12-16/); assert.match(r.stdout, /CONTINUED/);
});
