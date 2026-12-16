// The research tools' measures and the report that reads their speed (audit 2026-12-11, E3 §G/§H; review R2 #17).
//   - evals/research-tool-metrics.json names, for every tool 科研工具 lists, a quality metric whose instrument exists and two
//     speed metrics; its case counts are the instruments' own; no score is written without a date and a source.
//   - every long workflow's skill carries the same "show results as they come" paragraph, word for word (one wording, decision a),
//     stated as outcomes and boundaries (2026-12-12): no fixed step count, no first look without a source, the person's format first.
//   - a managed job's wait ends at a terminal state, a stalled updatedAt or the engine's wall clock, not a call count from an estimate.
//   - scripts/ops/run-stage-timing.mjs turns run-ledger events and model-call rows into per-run stage timing.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import fc from "fast-check";

import { readLedgerDirectory, runsFromLedgerEvents, stageTiming, unionMs } from "../run-stage-timing.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (/** @type {string} */ relative) => readFileSync(path.join(root, relative), "utf8");
const metrics = JSON.parse(read("evals/research-tool-metrics.json"));
const display = JSON.parse(read("packages/domain/src/capability-display.json")).capabilities;
const listed = Object.entries(display).filter(([, entry]) => entry.listed !== false).map(([id]) => id).sort();

test("E3-metrics-1: every workflow 科研工具 lists has a quality metric whose instruments exist, and nothing else is listed", () => {
  assert.equal(listed.length, 12, "the owner kept twelve listed research tools on 2026-12-11");
  const ids = metrics.workflows.map((/** @type {any} */ row) => row.id).sort();
  assert.deepEqual(ids, listed);
  for (const row of metrics.workflows) {
    assert.ok(typeof row.quality.metric === "string" && row.quality.metric.length > 20, `${row.id} names its metric`);
    assert.ok(Array.isArray(row.quality.instrument) && row.quality.instrument.length > 0, `${row.id} names an instrument`);
    for (const instrument of row.quality.instrument) assert.ok(existsSync(path.join(root, instrument)), `${row.id}: ${instrument} exists`);
    for (const speed of ["timeToFirstUsefulOutput", "timeToFullDeliverable"]) {
      assert.ok(existsSync(path.join(root, row.speed[speed].instrument)), `${row.id}: ${speed} instrument exists`);
    }
  }
});

test("E3-metrics-2: a case count is the instrument's own, and a recorded score always carries its date and source", () => {
  let briefsChecked = 0;
  for (const row of metrics.workflows) {
    const briefs = row.quality.instrument.find((/** @type {string} */ file) => file.endsWith("briefs.json"));
    assert.ok(briefs, `${row.id} is measured on its briefs`);
    assert.equal(row.quality.cases, JSON.parse(read(briefs)).briefs.length, `${row.id}: cases = the briefs in ${briefs}`);
    briefsChecked += 1;
    const scores = [row.quality.latest, row.speed.timeToFirstUsefulOutput.latest, row.speed.timeToFullDeliverable.latest];
    for (const score of scores) {
      if (score === null) continue;
      assert.match(score.date, /^\d{4}-\d{2}-\d{2}$/, `${row.id}: a dated score`);
      assert.ok(typeof score.source === "string" && score.source.length > 0, `${row.id}: a sourced score`);
      assert.ok(Object.keys(metrics.sources).some((key) => score.source.startsWith(key)), `${row.id}: its source is one the file describes`);
    }
  }
  assert.equal(briefsChecked, 12);
  assert.match(metrics.description, /only the cases related to a change/u);
  assert.match(metrics.description, /full set runs only when the owner asks/u);
});

const LONG_WORKFLOWS = [
  "clinical-evidence-synthesis", "comprehensive-drug-evaluation", "meta-analysis", "mendelian-randomization", "research-topic-selection",
  "research-grant-development", "bibliometric-analysis", "drug-selection", "peer-review", "adr-analysis", "off-label-analysis",
  "evidence-appraisal", "statistical-analysis", "manuscript-support",
];

/**
 * The section from its heading to the end of its numbered list: the next heading, or the first blank line after the list.
 * @param {string} body
 */
function earlyResultsSection(body) {
  const start = body.indexOf("## Show results as they come\n");
  if (start < 0) return null;
  const list = body.indexOf("\n\n1. ", start);
  const heading = body.indexOf("\n## ", start + 4);
  const afterList = list < 0 ? -1 : body.indexOf("\n\n", list + 2);
  const ends = [heading, afterList].filter((at) => at > 0);
  return body.slice(start, ends.length ? Math.min(...ends) : body.length).trimEnd();
}

test("E3-first-result-1: every long workflow's skill carries the one 'show results as they come' paragraph, word for word", () => {
  const sections = LONG_WORKFLOWS.map((id) => [id, earlyResultsSection(read(`capability-skills/${id}/SKILL.md`))]);
  for (const [id, section] of sections) assert.ok(section, `${id} has the paragraph`);
  const first = /** @type {string} */ (sections[0][1]);
  for (const [id, section] of sections) assert.equal(section, first, `${id} carries the same wording`);
  for (const phrase of ["`todo_write`", "`present`", "first look", "engine job"]) assert.ok(first.includes(phrase), phrase);
  assert.equal(sections.length, 14);
});

/** A fixed step or round count in prose: "five to eight steps", "3 rounds", "at most four passes". @param {string} text */
const fixedCount = (text) => /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)(?:\s*(?:to|-|–)\s*(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+))?\s+(?:steps|rounds|iterations|drafts|passes)\b/iu.test(text);

test("E3-first-result-2: the paragraph sets outcomes and boundaries, not a quota: no fixed step count, nothing written without a source, the person's form first", () => {
  const section = /** @type {string} */ (earlyResultsSection(read("capability-skills/clinical-evidence-synthesis/SKILL.md")));
  // The control: the wording this replaced carried a fixed count, and the detector sees it.
  assert.ok(fixedCount("1. Open with a short step list (`todo_write`, five to eight steps in the person's language)"), "the detector flags the old quota");
  assert.ok(!fixedCount(section), "no fixed number of steps or rounds");
  assert.ok(section.includes("as many steps as the work actually has"), "the step list follows the work");
  assert.ok(section.includes("Once there is something sourced to say"), "a first look waits for something sourced");
  assert.ok(section.includes("With nothing sourced yet, say what is under way instead of writing one"), "no first look written from nothing");
  assert.ok(section.includes("A form, length or file type the person asked for overrides these defaults"), "the person's format comes first");
  assert.ok(section.includes("rewritten only when its inputs or the request changed"), "no regeneration of a file already handed over");
  assert.ok(section.includes("never an interim result it has not written"), "the engine-job boundary stays");
});

/** A status-call budget computed from an estimated duration, e.g. ⌈120 × 60 / 45⌉ or "about 240 status calls". @param {string} text */
const derivedCallBudget = (text) => /⌈[^⌉]*⌉|\b\d+\s+status\s+calls\b|calls\s+are\s+ever\s+useful/u.test(text.replace(/\s+/gu, " "));

test("E3-poll-bound-1: a managed job's wait is bounded by its terminal state, a stalled updatedAt and the engine's wall clock, never by a call count derived from an estimate", () => {
  // The control: the wording this replaced is what the detector flags.
  assert.ok(derivedCallBudget("The card allows up to two hours, so at most ⌈120 × 60 / 45⌉ status\n   calls are ever useful"));
  assert.ok(derivedCallBudget("so it needs at most about 240\n   status calls"));
  const polling = ["bibliometric-analysis", "mendelian-randomization", "meta-analysis", "peer-review", "research-topic-selection"];
  for (const id of polling) {
    const body = read(`capability-skills/${id}/SKILL.md`);
    assert.ok(!derivedCallBudget(body), `${id} derives a call count from an estimate`);
    assert.ok(body.replace(/\s+/gu, " ").includes("`updatedAt` has not moved for 10 minutes"), `${id} keeps the stall boundary`);
    assert.ok(body.replace(/\s+/gu, " ").toLowerCase().includes("the engine's own wall clock ends a job that overruns"), `${id} names the engine's own limit`);
  }
  const offenders = readdirSync(path.join(root, "capability-skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(root, "capability-skills", entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .filter((id) => derivedCallBudget(read(`capability-skills/${id}/SKILL.md`)));
  assert.ok(offenders.length === 0, `call budgets derived from estimates: ${offenders.join(", ")}`);
});

test("E3-parallel-reading-1: reading may be delegated in clinical-evidence-synthesis, only as verbatim passages that pass the check", () => {
  const body = read("capability-skills/clinical-evidence-synthesis/SKILL.md");
  assert.ok(!/Never delegate reading/u.test(body), "the old ban is gone");
  const rule = body.split("\n").find((line) => line.startsWith("7. Reading may be shared out."));
  assert.ok(rule, "the rule that replaced it");
  for (const phrase of ["`subagent`", "verbatim passages", "`sourceId`", "never a summary or a paraphrase", "`mcp__evimed__locate_quote`"]) {
    assert.ok(rule.includes(phrase), phrase);
  }
});

test("E3-meta-no-rewrite-1: the meta-analysis skill hands over the engine's manuscript and never regenerates it", () => {
  const body = read("capability-skills/meta-analysis/SKILL.md");
  assert.ok(body.includes("**The engine's manuscript is the review.**"));
  assert.ok(body.includes("Never regenerate, re-narrate or restyle the"));
  assert.ok(body.includes("never on the\nengine's manuscript"), "the two finishing passes touch only the cover");
});

test("E3-engine-first-1: the statistics skill computes with the shipped helpers or the platform engine before writing", () => {
  const body = read("capability-skills/statistical-analysis/SKILL.md");
  assert.ok(body.includes("**Compute first, then write.**"));
  const helpers = read("capability-skills/statistical-analysis/scripts/analysis_methods.py");
  for (const name of ["compare_groups", "contingency_test", "adjust_pvalues"]) {
    assert.ok(body.includes(`\`${name}\``), `${name} is named`);
    assert.ok(helpers.includes(`def ${name}(`), `${name} exists in analysis_methods.py`);
  }
  assert.ok(body.includes("`mcp__evimed__research_calculate`"));
  assert.ok(read("capabilities/statistical-analysis/capability.yaml").includes("- mcp__evimed__research_calculate"), "the tool is declared");
});

const at = (/** @type {number} */ minute) => new Date(Date.UTC(2026, 11, 10, 15, 0) + minute * 60_000).toISOString();

test("E3-stage-timing-1: run-ledger events and model-call rows become per-run turns, model and engine time, and the dominant term", () => {
  const events = [
    { event: "started", id: "run_a", agentId: "meta-analysis", startedAt: at(0) },
    { event: "progress", id: "run_a", snapshot: { firstServerTextAt: at(2), updatedAt: at(2) } },
    { event: "progress", id: "run_a", snapshot: { firstServerTextAt: at(1), updatedAt: at(3) } },
    { event: "finished", id: "run_a", status: "succeeded", finishedAt: at(100) },
    { event: "finished", id: "run_a", status: "succeeded", finishedAt: at(101) },
    { event: "started", id: "run_b", agentId: null, mode: "open-domain", startedAt: at(0) },
    { event: "finished", id: "run_b", status: "succeeded", finishedAt: at(10) },
    { event: "started", id: "run_c", agentId: "statistical-analysis", startedAt: at(0) },
  ];
  const runs = runsFromLedgerEvents(events);
  assert.equal(runs.length, 3);
  const calls = [
    { run_id: "run_a", purpose: "kernel", created_at: at(0), settled_at: at(5) },
    { run_id: "run_a", purpose: "kernel", created_at: at(90), settled_at: at(100) },
    { run_id: "run_a", purpose: "engine", created_at: at(10), settled_at: at(60) },
    { run_id: "run_a", purpose: "engine", created_at: at(20), settled_at: at(80), output_tokens: 5 },
    { run_id: "run_b", purpose: "kernel", created_at: at(0), settled_at: at(8), cache_hit_tokens: 10, cache_miss_tokens: "2" },
    { run_id: "elsewhere", purpose: "kernel", created_at: at(0), settled_at: at(9) },
  ];
  const { perRun, perCapability } = stageTiming({ runs, calls });
  assert.equal(perRun.length, 2, "a run that has not finished is not timed");
  const a = /** @type {any} */ (perRun.find((row) => row.runId === "run_a"));
  assert.equal(a.wallMinutes, 100, "the earliest finished event ends the run");
  assert.equal(a.turns, 2);
  assert.equal(a.modelMinutes, 15);
  assert.equal(a.engineMinutes, 70, "overlapping engine calls count once");
  assert.equal(a.otherMinutes, 15);
  assert.equal(a.firstTextMinutes, 1, "the earliest first-text time recorded");
  assert.equal(a.dominant, "engine");
  const b = /** @type {any} */ (perRun.find((row) => row.runId === "run_b"));
  assert.equal(b.capability, "conversation");
  assert.equal(b.dominant, "model");
  assert.equal(b.inputTokens, 12);
  assert.deepEqual(perCapability.map((row) => row.capability), ["conversation", "meta-analysis"]);
});

test("E3-stage-timing-2: a ledger directory is read across its segments, and a torn last line is skipped", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stage-timing-"));
  try {
    writeFileSync(path.join(dir, "runs.000001.jsonl"), `${JSON.stringify({ event: "started", id: "r1", agentId: "peer-review", startedAt: at(0) })}\n`);
    writeFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify({ event: "finished", id: "r1", status: "succeeded", finishedAt: at(6) })}\n{"event":"progr`);
    writeFileSync(path.join(dir, "unrelated.jsonl"), "not json\n");
    const runs = readLedgerDirectory(dir);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].finishedAt, at(6));
    assert.equal(runs[0].capability, "peer-review");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E3-stage-timing-3 (property): the union of intervals is at most their sum, at least the longest, and the covered span bounds it", () => {
  let scanned = 0;
  fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 10_000 }), fc.integer({ min: 0, max: 5_000 })), { minLength: 1, maxLength: 40 }), (pairs) => {
    scanned += pairs.length;
    const intervals = pairs.map(([start, length]) => /** @type {[number, number]} */ ([start, start + length]));
    const union = unionMs(intervals);
    const sum = intervals.reduce((total, [start, end]) => total + (end - start), 0);
    const longest = Math.max(...intervals.map(([start, end]) => end - start));
    const span = Math.max(...intervals.map(([, end]) => end)) - Math.min(...intervals.map(([start]) => start));
    assert.ok(union <= sum && union >= longest && union <= span);
    assert.equal(unionMs([...intervals].reverse()), union, "order does not matter");
  }), { numRuns: 200 });
  assert.ok(scanned >= 200);
});
