import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import test from "node:test";

import { capSkillBodies, splitSkillSections } from "../index.mjs";

const repo = new URL("../../../", import.meta.url);

// cmd-1213 G3b. The paired prompts are for independent behavioral review; this
// walk tests access to the method under real injection limits, not model uptake.
test("each paired drug-workflow case has a reachable method section after skill capping", async () => {
  const fixture = JSON.parse(await readFile(new URL("evals/capability-audit/fixtures/drug-method-guidance.json", repo), "utf8"));
  const root = new URL("capability-skills/", repo);
  const checked = new Set();
  for (const { skills, reference, cases } of fixture.groups) {
    for (const skill of skills) {
      const manifest = JSON.parse(await readFile(new URL(`deploy/runtime-dsh/capabilities/${skill}.json`, repo), "utf8"));
      const bodies = [];
      for (const name of manifest.skills) {
        bodies.push({ name, body: await readFile(new URL(`${name}/SKILL.md`, root), "utf8") });
      }
      const { inline } = capSkillBodies(bodies);
      const body = inline.find(entry => entry.name === skill)?.body;
      const link = posix.relative(skill, reference);
      assert.ok(body?.includes(`](${link})`), `${skill} must link to ${reference} inline`);
      const { sections } = splitSkillSections(await readFile(new URL(reference, root), "utf8"));
      for (const { section, prompt, expect, control, expectControl } of cases) {
        assert.ok([prompt, expect, control, expectControl].every(value => value?.trim()), section);
        assert.notEqual(prompt, control);
        assert.notEqual(expect, expectControl);
        const method = sections.find(entry => entry.heading === section);
        assert.ok(method?.text.split("\n").slice(1).join("").trim(), `${reference} / ${section}`);
        const key = `${skill} / ${section}`;
        assert.ok(!checked.has(key), `duplicate pair: ${key}`);
        checked.add(key);
      }
    }
  }
  assert.ok(checked.has("adr-analysis / Label conditions"));
  assert.equal(checked.size, 7, "three pharmacovigilance cases and one per other drug workflow");
});
