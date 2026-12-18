import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import test from "node:test";

import { runGate } from "@evimed/domain";

import { capSkillBodies, splitSkillSections } from "../index.mjs";

const repo = new URL("../../../", import.meta.url);

// Repair-list-1216 rows 3-5. The paired prompts are for independent behavioral
// review; this walk verifies reachability under real skill capping and that the
// Feasibility section carries the per-question rule without bloating SKILL.md.
test("per-question topic feasibility cases reach the updated Feasibility section after skill capping", async () => {
  const fixture = JSON.parse(await readFile(new URL("evals/capability-audit/fixtures/topic-feasibility-guidance.json", repo), "utf8"));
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
      const body = inline.find((entry) => entry.name === skill)?.body;
      const link = posix.relative(skill, reference);
      assert.ok(body?.includes(`](${link})`), `${skill} must link to ${reference} inline`);

      const { sections } = splitSkillSections(await readFile(new URL(reference, root), "utf8"));
      for (const { id, section, prompt, expect, control, expectControl } of cases) {
        assert.ok([id, prompt, expect, control, expectControl].every((value) => value?.trim()), `${section}/${id}`);
        assert.notEqual(prompt, control);
        assert.notEqual(expect, expectControl);
        const method = sections.find((entry) => entry.heading === section);
        const sectionBody = method?.text.split("\n").slice(1).join(" ").trim() ?? "";
        assert.ok(sectionBody, `${reference} / ${section}`);
        assert.match(sectionBody, /per question/i);
        assert.match(sectionBody, /coarser substitute/i);
        assert.match(sectionBody, /removes only the questions or components that need it/i);
        const key = `${skill} / ${section} / ${id}`;
        assert.ok(!checked.has(key), `duplicate pair: ${key}`);
        checked.add(key);
      }
    }
  }

  for (const key of [
    "research-topic-selection / Feasibility / granularity-substitute",
    "research-topic-selection / Feasibility / independent-linkage-drop",
    "research-topic-selection / Feasibility / independent-component-drop",
  ]) {
    assert.ok(checked.has(key), key);
  }
  assert.equal(checked.size, 3);
});

test("researchTopicContract keeps per-question feasibility on candidates and rejects extra keys in researchContext", () => {
  const basePortfolio = {
    schemaVersion: "1.0.0",
    researchDirection: "Missed clinic visits and access barriers",
    researchContext: {
      availableData: "Existing visit and dispatch records from one hospital; no biospecimens.",
      population: "Adults on scheduled outpatient care",
      studySetting: "Community hospital",
      resourceConstraints: ["Six months", "No new recruitment", "One part-time analyst"],
    },
    candidates: [
      {
        candidateId: "R1",
        title: "Definitional audit of missed visits",
        sourceOpportunityId: "BOM1",
        supportLevel: "indirect",
        sourceEvidenceIds: ["PMID:12345678"],
        sourceEvidencePmids: ["12345678"],
        hypothesis: "Rate estimates vary across windows and denominators.",
        studyDesign: { type: "Retrospective audit", rationale: "Uses existing attendance records." },
        estimand: "Missed-visit rates across rolling 30-day and full-period windows.",
        dataRequirements: "Patient IDs, scheduled dates, follow-up dates, attended status.",
        falsification: "Drop reason-based rules if absent; keep window and denominator comparisons.",
        feasibility: "High with complete dated attendance roster.",
        noveltyBasis: "No same-roster comparison identified in bounded search.",
        gaps: [],
      },
    ],
  };
  const evidence = JSON.stringify([
    {
      id: "PMID:12345678",
      pmid: "12345678",
      publicationStatus: "active",
      statusCheckedAt: "2026-12-18T00:00:00Z",
      statusSource: "pubmed",
    },
  ]);
  const runReceipt = JSON.stringify({ researchContext: basePortfolio.researchContext });

  const valid = runGate({
    contractKind: "research-topic-report",
    files: new Map([
      ["research-topic-report.md", "# Topic report\nA bounded agenda."],
      ["research-portfolio.json", JSON.stringify(basePortfolio)],
      ["evidence-records.json", evidence],
      ["research-topic-run.json", runReceipt],
    ]),
  });
  const validPortfolio = /** @type {{ schemaValid?: boolean } | undefined} */ (valid.metrics.topicPortfolio);
  assert.equal(validPortfolio?.schemaValid, true);
  assert.equal(valid.issues.some((issue) => issue.check === "topic-research-context-fields"), false);

  const leaked = {
    ...basePortfolio,
    researchContext: {
      ...basePortfolio.researchContext,
      fieldAudit: "Dispatch records lack per-event timestamps",
    },
  };
  const invalid = runGate({
    contractKind: "research-topic-report",
    files: new Map([
      ["research-topic-report.md", "# Topic report\nA bounded agenda."],
      ["research-portfolio.json", JSON.stringify(leaked)],
      ["evidence-records.json", evidence],
      ["research-topic-run.json", runReceipt],
    ]),
  });
  const invalidPortfolio = /** @type {{ schemaValid?: boolean } | undefined} */ (invalid.metrics.topicPortfolio);
  assert.equal(invalidPortfolio?.schemaValid, false);
  assert.equal(invalid.issues.some((issue) => issue.check === "topic-research-context-fields"), true);
});
