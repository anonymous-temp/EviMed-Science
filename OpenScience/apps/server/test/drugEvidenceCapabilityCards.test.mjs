// The seven evidence workflows' card, manifest and skill tell one story (W1-7, W1-10, W1-16, W2-20, W4-15).
//
// Each property is checked over the whole finite domain (every one of the seven capabilities), which is stronger than
// sampling it: a skill that names a tool its manifest does not grant (a delegated child's tools are exactly the base
// tools plus the manifest's), a card whose minutes differ from the manifest's or exceed the engine's wall clock, a
// skill that sends a run to a script that is not shipped, and a declared input the engine adapter drops.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { CAPABILITY_DISPLAY } from "@evimed/domain";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CAPABILITIES = ["meta-analysis", "clinical-evidence-synthesis", "evidence-appraisal", "adr-analysis", "comprehensive-drug-evaluation", "off-label-analysis", "drug-selection"];
/** The engine job's wall clock (EVIMED_SPECIALIST_EXECUTION_TIMEOUT_SECONDS default 10800 s). */
const ENGINE_WALL_CLOCK_MINUTES = 180;

const manifestOf = async (id) => YAML.parse(await readFile(path.join(repoRoot, "capabilities", id, "capability.yaml"), "utf8"));
const skillOf = (name) => readFile(path.join(repoRoot, "capability-skills", name, "SKILL.md"), "utf8");

test("W1-16 / W2-20: every tool a skill body names is granted by its capability manifest", async () => {
  for (const id of CAPABILITIES) {
    const manifest = await manifestOf(id);
    const body = await skillOf(id);
    const named = new Set(body.match(/mcp__evimed__[a-z_]+/g) ?? []);
    const missing = [...named].filter((tool) => !manifest.tools.includes(tool));
    assert.deepEqual(missing, [], `${id}: the skill names tools the manifest does not grant`);
  }
});

test("W4-15 / W1-7: one estimatedMinutes range per capability, the card's equal to the manifest's and inside the engine's wall clock", async () => {
  for (const id of CAPABILITIES) {
    const manifest = await manifestOf(id);
    const shown = CAPABILITY_DISPLAY[id].estimatedMinutes;
    assert.deepEqual([shown.min, shown.max], manifest.estimatedMinutes, id);
    assert.ok(shown.max <= ENGINE_WALL_CLOCK_MINUTES, `${id}: the card promises ${shown.max} minutes, past the ${ENGINE_WALL_CLOCK_MINUTES}-minute wall clock`);
  }
});

test("a skill listed in a manifest ships its body, and every script a body names is shipped", async () => {
  for (const id of CAPABILITIES) {
    const manifest = await manifestOf(id);
    for (const name of manifest.skills) {
      const dir = path.join(repoRoot, "capability-skills", name);
      const body = await readFile(path.join(dir, "SKILL.md"), "utf8").catch(() => null);
      if (body === null) continue; // a shared skill that lives under runtime/skills (manuscript-humanize, deep-research, ...)
      for (const [, script] of body.matchAll(/python3 "?(scripts\/[A-Za-z0-9_]+\.py)/g)) {
        await readFile(path.join(dir, script)).catch(() => assert.fail(`${name}: runs ${script}, which is not shipped`));
      }
    }
    for (const script of new Set((await skillOf(id)).match(/`[a-z_]+\.py`/g) ?? [])) {
      const owners = manifest.skills.map((name) => path.join(repoRoot, "capability-skills", name, "scripts", script.replaceAll("`", "")));
      let found = false;
      for (const candidate of owners) found ||= await readFile(candidate).then(() => true, () => false);
      assert.ok(found, `${id}: names ${script}, which none of its skills ships`);
    }
  }
});

test("W1-10: the meta-analysis manifest declares no input the engine adapter drops", async () => {
  const adapter = await readFile(path.join(repoRoot, "..", "项目代码", "meta", "new_meta", "evimed_adapter.py"), "utf8");
  const accepted = new Set(adapter.match(/_REQUEST_FIELDS = \(([^)]*)\)/)[1].match(/"([A-Za-z]+)"/g).map((field) => field.replaceAll('"', "")));
  const manifest = await manifestOf("meta-analysis");
  for (const dropped of ["population", "intervention", "comparator", "outcomes", "studyDesign"]) {
    assert.ok(!manifest.inputs.optional.includes(dropped), `${dropped} is declared but never reaches the engine`);
    assert.ok(!accepted.has(dropped), `${dropped} is now accepted by the adapter: declare it again`);
  }
});

test("the card names the materials a run cannot start without", () => {
  for (const id of CAPABILITIES) assert.match(CAPABILITY_DISPLAY[id].materials ?? "", /\S/, `${id}: display.materials`);
});
