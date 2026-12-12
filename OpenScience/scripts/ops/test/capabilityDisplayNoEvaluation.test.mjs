// W4-18: the display table carries no `evaluation` block (nothing read it) and the generator no longer builds one.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("W4-18: no capability in the generated display table has an evaluation block (pinned: 25 blocks before)", async () => {
  const table = JSON.parse(await readFile(path.join(root, "packages/domain/src/capability-display.json"), "utf8"));
  const ids = Object.keys(table.capabilities);
  assert.ok(ids.length >= 20, `${ids.length} capabilities: the table was not read`);
  for (const id of ids) {
    assert.equal("evaluation" in table.capabilities[id], false, `${id} carries an evaluation block`);
    for (const key of ["lastStatus", "lastRunAt", "typicalMinutes"]) assert.equal(JSON.stringify(table.capabilities[id]).includes(`"${key}"`), false, `${id}.${key}`);
  }
  assert.doesNotMatch(table.description, /evaluation facts|acceptance-ledger/);
});

test("W4-18: the generator no longer reads the acceptance ledger or run records", async () => {
  const text = await readFile(path.join(root, "scripts/build/generate-capability-manifests.mjs"), "utf8");
  for (const dead of ["readEvaluations", "acceptance-ledger", "preferEvaluationObservation", "untrackedEvalFiles", "typicalMinutes"]) {
    assert.equal(text.includes(dead), false, `${dead} is still in the generator`);
  }
});
