import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import test from "node:test";

import {
  SKILL_BODY_MAX_CHARS,
  buildDelegation,
  capSkillBodies,
  sectionSkillName,
  splitSkillSections,
} from "../index.mjs";

const repo = new URL("../../../", import.meta.url);

/** @param {string} title @param {number} size */
const section = (title, size) => `## ${title}\n\n${"内容".repeat(Math.ceil(size / 2)).slice(0, size)}\n`;

test("a skill body splits at its level-two headings outside fenced code, and joins back byte for byte", () => {
  const body = [
    "---",
    "name: demo",
    "---",
    "# Demo",
    "",
    "## First",
    "text",
    "````markdown",
    "```",
    "## not a heading: a shorter fence does not close a longer one",
    "```",
    "````",
    "### deeper stays inside",
    "## Second",
    "~~~",
    "## also not a heading",
    "~~~",
    "end",
  ].join("\n");
  const { preamble, sections } = splitSkillSections(body);
  assert.equal(preamble, "---\nname: demo\n---\n# Demo\n");
  assert.deepEqual(sections.map((entry) => entry.heading), ["First", "Second"]);
  assert.equal([preamble, ...sections.map((entry) => entry.text)].join("\n"), body);
  assert.match(sections[0].text, /## not a heading/);
  assert.match(sections[1].text, /## also not a heading/);

  const headless = "## Only\nbody";
  const split = splitSkillSections(headless);
  assert.equal(split.preamble, "");
  assert.equal(split.sections.map((entry) => entry.text).join("\n"), headless);
});

test("bodies under the cap pass through untouched", () => {
  const bodies = [{ name: "small", body: section("A", 100) }];
  const capped = capSkillBodies(bodies);
  assert.deepEqual(capped.inline, bodies);
  assert.deepEqual(capped.deferred, []);
});

test("over the cap, the largest sections are deferred, nothing is lost, and every stub names what loads it", () => {
  const main = ["# Main\n", section("Scope", 3_000), section("Search protocol", 20_000), section("Citation rules", 18_000), section("Safety boundaries", 1_500), section("Before delivering", 900)].join("\n");
  const helper = ["# Helper\n", section("Workflow", 800), section("Quality rules", 700)].join("\n");
  const bodies = [{ name: "main-skill", body: main }, { name: "helper-skill", body: helper }];
  const capped = capSkillBodies(bodies, { maxChars: 12_000 });

  const inlineSize = capped.inline.reduce((sum, skill) => sum + skill.body.length, 0);
  assert.ok(inlineSize <= 12_000, `capped to ${inlineSize}`);
  assert.deepEqual(capped.deferred.map((entry) => entry.heading), ["Search protocol", "Citation rules"], "the two phase procedures go; principles and boundaries stay");
  for (const kept of ["## Safety boundaries", "## Before delivering", "## Workflow", "## Quality rules", "## Scope"]) {
    assert.ok(capped.inline.some((skill) => skill.body.includes(kept)), `${kept} stays inline`);
  }

  // No medical content deleted: every original section is either inline
  // verbatim or the exact content of a deferred section skill.
  for (const skill of bodies) {
    for (const original of splitSkillSections(skill.body).sections) {
      const inline = capped.inline.find((entry) => entry.name === skill.name)?.body.includes(original.text);
      const deferred = capped.deferred.some((entry) => entry.skill === skill.name && entry.content === original.text);
      assert.ok(inline || deferred, `${skill.name} / ${original.heading} is neither inline nor loadable`);
    }
  }
  // Each deferred heading keeps its place, with the file and lines that hold it.
  for (const entry of capped.deferred) {
    assert.equal(entry.name, sectionSkillName(entry.skill, entry.index));
    assert.equal(entry.file, `${entry.skill}/SKILL.md`, "no skills directory given, the file is named relative to it");
    const original = bodies.find((skill) => skill.name === entry.skill)?.body.split("\n") ?? [];
    assert.equal(original.slice(entry.startLine - 1, entry.endLine).join("\n"), entry.content, `lines ${entry.startLine}–${entry.endLine} are the section`);
    const body = capped.inline.find((skill) => skill.name === entry.skill)?.body ?? "";
    assert.ok(body.includes(`## ${entry.heading}\n\n〔本节 ${entry.chars} 字未随任务注入。用到它之前用 \`read\` 读取 \`${entry.file}\` 第 ${entry.startLine}–${entry.endLine} 行（offset ${entry.startLine}，limit ${entry.endLine - entry.startLine + 1}）`), `no stub for ${entry.name}`);
  }
  const located = capSkillBodies(bodies, { maxChars: 12_000, skillsDir: "/opt/evimed/capability-skills/" });
  assert.ok(located.deferred.every((entry) => entry.file === `/opt/evimed/capability-skills/${entry.skill}/SKILL.md`), "with a skills directory, the path is absolute");
  assert.deepEqual(capSkillBodies(bodies, { maxChars: 12_000 }), capped, "the same bodies always split the same way");
});

test("the delegation message opens with the stable method and says how to reach what was deferred", () => {
  const manifest = { id: "demo", produces: [{ contractKind: "research-brief", outputs: [{ path: "brief.md", required: true }] }] };
  const item = { id: "d1", title: "简报", contractKind: "research-brief" };
  const plain = buildDelegation({ manifest, item, briefExcerpt: "题面", skillBodies: [{ name: "demo", body: "## 步骤" }], toolFilter: ["read"] });
  assert.ok(plain.prompt.startsWith("## 方法\n"), "the method is the prefix every child of a capability shares");
  assert.ok(plain.prompt.indexOf("## 你的任务") > plain.prompt.indexOf("## 步骤"));
  assert.ok(plain.prompt.indexOf("## 题面") > plain.prompt.indexOf("## 你的任务"));
  assert.doesNotMatch(plain.prompt, /没有随任务注入/, "nothing deferred, nothing said");

  const capped = buildDelegation({
    manifest, item, briefExcerpt: "题面", skillBodies: [{ name: "demo", body: "## 步骤" }], toolFilter: ["read"],
    deferredSections: [{ name: "demo-section-02" }, { name: "demo-section-03" }], skillsDir: "/opt/evimed/capability-skills",
  });
  assert.match(capped.prompt, new RegExp(`方法正文超过 ${SKILL_BODY_MAX_CHARS} 字，较长的 2 节没有随任务注入`));
  assert.match(capped.prompt, /标题下写着原文所在的文件与行号/, "the child is told the stubs say where the text is");
});

test("the delegation message says where the sources and the deliverables it builds on are", () => {
  // The 2026-09-18 aspirin runs: children located themselves with pwd/ls and
  // checked which papers were preserved by walking the sources folder.
  const manifest = { id: "demo", produces: [{ contractKind: "clinical-evidence-report", outputs: [{ path: "report.md", required: true }] }] };
  const item = { id: "brief", title: "综合简报", contractKind: "clinical-evidence-report", dependsOn: ["review", "safety"] };
  const withLocator = buildDelegation({ manifest, item, briefExcerpt: "题面", skillBodies: [{ name: "demo", body: "## 步骤" }], toolFilter: ["read", "mcp__evimed__locate_quote"] });
  assert.match(withLocator.prompt, /## 工作区/);
  assert.match(withLocator.prompt, /`\.evimed-sources\/` 下/);
  assert.match(withLocator.prompt, /mcp__evimed__locate_quote\{sourceId, quote\}/);
  assert.match(withLocator.prompt, /`deliverables\/review\/`、`deliverables\/safety\/`，只读/);
  assert.ok(withLocator.prompt.indexOf("## 工作区") > withLocator.prompt.indexOf("## 你要写出的文件"), "per-task facts close the message");
  const plain = buildDelegation({ manifest, item: { ...item, dependsOn: [] }, briefExcerpt: "题面", skillBodies: [{ name: "demo", body: "## 步骤" }], toolFilter: ["read"] });
  assert.doesNotMatch(plain.prompt, /locate_quote/, "a tool the child does not have is not offered");
  assert.doesNotMatch(plain.prompt, /依赖的交付物/, "no dependency, no line");
});

test("the shipped clinical method fits the cap with its safety boundaries inline", async () => {
  // Walks the real capability, so a skill that grows past what a child can be
  // handed shows up here rather than in a run.
  const manifest = JSON.parse(await readFile(new URL("deploy/runtime-dsh/capabilities/clinical-evidence-synthesis.json", repo), "utf8"));
  assert.ok(manifest.skills.length >= 2, "no skills were read, so this test walked nothing");
  /** @type {{ name: string, body: string }[]} */
  const bodies = [];
  for (const skill of manifest.skills) bodies.push({ name: skill, body: await readFile(new URL(`capability-skills/${skill}/SKILL.md`, repo), "utf8") });
  const capped = capSkillBodies(bodies);
  assert.ok(capped.inline.reduce((sum, skill) => sum + skill.body.length, 0) <= SKILL_BODY_MAX_CHARS);
  assert.equal(capped.deferred.length > 0, capped.total > SKILL_BODY_MAX_CHARS, "sections are deferred exactly when the method is over the cap");
  const main = capped.inline.find((skill) => skill.name === "clinical-evidence-synthesis")?.body ?? "";
  const safety = splitSkillSections(bodies[0].body).sections.find((entry) => /^Safety/.test(entry.heading));
  assert.ok(safety && main.includes(safety.text), "the safety boundaries travel with the task");
});

// The paired prompts are for independent behavioral review. This walk tests
// access to the relevant method under real injection limits, not model uptake.
test("each paired research case has a reachable method section after skill capping", async () => {
  const fixture = JSON.parse(await readFile(new URL("evals/capability-audit/fixtures/method-guidance.json", repo), "utf8"));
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
      for (const { id, section, prompt, expect, control, expectControl } of cases) {
        assert.ok([prompt, expect, control, expectControl].every(value => value?.trim()), section);
        assert.notEqual(prompt, control);
        const method = sections.find(entry => entry.heading === section);
        assert.ok(method?.text.split("\n").slice(1).join("").trim(), `${reference} / ${section}`);
        assert.notEqual(expect, expectControl);
        const key = id ? `${skill} / ${section} / ${id}` : `${skill} / ${section}`;
        assert.ok(!checked.has(key), `duplicate pair: ${key}`);
        checked.add(key);
      }
    }
  }
  assert.equal(checked.size, 27, "seventeen single-workflow cases and five shared two-workflow cases");
  for (const key of [
    "research-topic-selection / Staffing",
    "research-topic-selection / Attribution",
    "research-topic-selection / Causal contrast",
    "research-grant-development / Responsibilities",
    "research-grant-development / Budget authority",
    "research-grant-development / Aim dependencies",
    "peer-review / Secondary estimates",
    "clinical-evidence-synthesis / Analysis population",
    "clinical-evidence-synthesis / Off-treatment and post-trial exposure",
    "clinical-evidence-synthesis / Noninferiority and equivalence",
    "research-grant-development / Eligibility and attachments / exceptions",
    "research-grant-development / Counting limits and workarounds",
    "research-grant-development / Noninferiority and equivalence",
  ]) assert.ok(checked.has(key), key);
});
