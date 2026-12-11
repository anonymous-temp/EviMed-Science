// W1-18b: the advisory "an observational body starts at low" must not fire for a body appraised with ROBINS-I/ROBINS-E,
// whose own GRADE route starts at high. W1-20b: a domain reason may carry the passage it rests on; given one, it is
// looked up in the preserved source (an advisory label, never a gate). Seeded generator loops, finding ids in the names.
import assert from "node:assert/strict";
import test from "node:test";

import { appraisalTableFindings } from "../src/appraisalContract.mjs";

/** @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const CASES = 250;
const OBSERVATIONAL = ["prospective-cohort", "retrospective-cohort", "case-control"];
const ROBINS_NAMES = ["ROBINS-I", "ROBINS-E", "robins-i", "ROBINS I", "ROBINS-I (2016)"];
const OTHER_INSTRUMENTS = ["Newcastle-Ottawa Scale", "RoB 2", "QUADAS-2", "JBI checklist"];

/** @param {string} id @param {string} design @param {string | null} instrument @param {Record<string, unknown>} [cellExtra] */
const study = (id, design, instrument, cellExtra = {}) => ({
  id, design, identifier: { type: "pmid", value: String(10000 + Number(id.slice(1))) },
  domains: {
    riskOfBias: { rating: "serious", reason: "confounding", ...(instrument ? { instrument, instrumentRating: "Serious" } : {}), ...cellExtra },
    indirectness: { rating: "low", reason: "same population" },
    imprecision: { rating: "low", reason: "narrow interval" },
  },
});
/** @param {Record<string, unknown>[]} studies @param {string} start */
const files = (studies, start) => ({
  "appraisal-table.json": JSON.stringify({
    question: "q", studies,
    bodies: [{ outcome: "mortality", studies: studies.map((entry) => entry.id), startingCertainty: start, downgrades: start === "high" ? [{ domain: "riskOfBias", steps: 2, reason: "serious confounding" }] : [], upgrades: [], certainty: start === "high" ? "low" : "low", whatWouldChange: "a larger cohort" }],
  }),
});
/** @param {Record<string, string>} f @param {Record<string, string>} [sourceArtifacts] */
const run = (f, sourceArtifacts) => appraisalTableFindings({ files: new Map(Object.entries(f)), ...(sourceArtifacts ? { sourceArtifacts } : {}) });
const codes = (/** @type {{ issues: { code: string }[] }} */ verdict) => verdict.issues.map((issue) => issue.code);

test("W1-18b original case: two ROBINS-I-rated registry cohorts starting at high get no 'starts at low' advisory", () => {
  const verdict = run(files([study("S1", "retrospective-cohort", "ROBINS-I"), study("S2", "prospective-cohort", "ROBINS-I")], "high"));
  assert.ok(!codes(verdict).includes("appraisal_starting_certainty_high_for_observational"));
});

test("W1-18b property: the advisory fires exactly when some member of an all-observational high-start body names no ROBINS instrument", () => {
  const next = prng(18);
  for (let index = 0; index < CASES; index += 1) {
    const count = 1 + Math.floor(next() * 4);
    const names = Array.from({ length: count }, () => {
      const roll = next();
      return roll < 0.5 ? ROBINS_NAMES[Math.floor(next() * ROBINS_NAMES.length)] : roll < 0.8 ? OTHER_INSTRUMENTS[Math.floor(next() * OTHER_INSTRUMENTS.length)] : null;
    });
    const studies = names.map((name, k) => study(`S${k + 1}`, OBSERVATIONAL[Math.floor(next() * OBSERVATIONAL.length)], name));
    const allRobins = names.every((name) => name !== null && /^ROBINS[-\s]?[IE]/i.test(name));
    const fired = codes(run(files(studies, "high"))).includes("appraisal_starting_certainty_high_for_observational");
    assert.equal(fired, !allRobins, `case ${index}: ${JSON.stringify(names)}`);
    assert.ok(!codes(run(files(studies, "low"))).includes("appraisal_starting_certainty_high_for_observational"), "a low start never fires it");
  }
});

test("W1-20b original case: 'allocation concealment adequate' with a quote the methods do not contain is labelled", () => {
  const path = ".evimed-sources/trial/fulltext.md";
  const reason = (/** @type {string} */ quote) => run(files([study("S1", "randomized-controlled-trial", null, { quote, artifactPath: path })], "high"), { [path]: "Patients were randomised into two groups." });
  assert.ok(codes(reason("allocation was concealed with sealed opaque envelopes")).includes("appraisal_domain_quote_not_found"));
  assert.ok(!codes(reason("Patients were randomised into two groups.")).includes("appraisal_domain_quote_not_found"));
});

test("W1-20b property: a quote that is in the source is never flagged; one that is not always is; no quote and no source are never flagged", () => {
  const next = prng(20);
  const words = ["randomised", "blinded", "sealed", "concealed", "allocation", "centrally", "envelopes", "outcome", "assessors", "masked", "block", "stratified"];
  for (let index = 0; index < CASES; index += 1) {
    const path = `.evimed-sources/s${index}/fulltext.md`;
    const sentence = (/** @type {number} */ n) => Array.from({ length: n }, () => words[Math.floor(next() * words.length)]).join(" ");
    const source = `${sentence(12)}. ${sentence(8)}.`;
    const inside = source.split(". ")[Math.floor(next() * 2)].replace(/\.$/, "");
    const outside = `zzqx ${sentence(5)} ${index}`;
    const find = (/** @type {string | undefined} */ quote, /** @type {boolean} */ withSource = true) => codes(run(
      files([study("S1", "randomized-controlled-trial", null, quote === undefined ? {} : { quote, artifactPath: path })], "high"),
      withSource ? { [path]: source } : undefined,
    ));
    assert.ok(!find(inside).includes("appraisal_domain_quote_not_found"), `case ${index}: ${inside}`);
    assert.ok(find(outside).includes("appraisal_domain_quote_not_found"), `case ${index}: ${outside}`);
    assert.ok(!find(undefined).includes("appraisal_domain_quote_not_found"));
    assert.ok(!find(outside, false).includes("appraisal_domain_quote_not_found"), "a source the platform did not hand over cannot refute");
  }
});

test("W1-20b: a quote with no artifactPath is named, and every finding stays advisory", () => {
  const verdict = run(files([study("S1", "randomized-controlled-trial", null, { quote: "sealed envelopes" })], "high"));
  assert.ok(codes(verdict).includes("appraisal_domain_quote_unanchored"));
  assert.ok(verdict.issues.every((issue) => issue.severity === "advisory"));
});

test("F-CAP1 property: a prognostic body appraised with QUIPS or PROBAST starts high without the 'starts at low' advisory; a mixed body is told", () => {
  const next = prng(31);
  const prognostic = ["QUIPS", "quips", "PROBAST", "PROBAST (2019)"];
  for (let index = 0; index < CASES; index += 1) {
    const count = 1 + Math.floor(next() * 4);
    const names = Array.from({ length: count }, () => {
      const roll = next();
      return roll < 0.6 ? prognostic[Math.floor(next() * prognostic.length)] : roll < 0.8 ? ROBINS_NAMES[Math.floor(next() * ROBINS_NAMES.length)] : OTHER_INSTRUMENTS[Math.floor(next() * OTHER_INSTRUMENTS.length)];
    });
    const studies = names.map((name, k) => study(`S${k + 1}`, "prospective-cohort", name));
    const exempt = names.every((name) => /^(?:ROBINS[-\s]?[IE]|QUIPS|PROBAST)(?![A-Za-z])/i.test(name));
    const fired = codes(run(files(studies, "high"))).includes("appraisal_starting_certainty_high_for_observational");
    assert.equal(fired, !exempt, `case ${index}: ${JSON.stringify(names)}`);
  }
  // The original case: two QUIPS-rated cohorts of one prognostic factor.
  assert.ok(!codes(run(files([study("S1", "prospective-cohort", "QUIPS"), study("S2", "prospective-cohort", "QUIPS")], "high"))).includes("appraisal_starting_certainty_high_for_observational"));
});
