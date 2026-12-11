// W1-12 / D3-3 (2026-12-11): a claim marked ✓ only meant its quotation occurs in the source. A quantity the claim states
// that its own quotation does not contain is now labelled `number_not_in_quote` — a label, never a gate, in no check tier.
// Property tests are seeded generator loops: a small deterministic PRNG, >= 200 cases, the original case pinned.
import assert from "node:assert/strict";
import test from "node:test";

import { CLINICAL_CHECK_TIERS, claimQuantitiesNotInQuote, claimVerification } from "../src/clinicalEvidence.mjs";

/** mulberry32: a deterministic PRNG so a failure names its seed. @param {number} seed */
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
const CASES = 300;
/** @param {() => number} next @param {readonly any[]} list */
const pick = (next, list) => list[Math.floor(next() * list.length)];
/** @param {() => number} next @param {number} low @param {number} high */
const between = (next, low, high) => low + Math.floor(next() * (high - low + 1));

const PATH = ".evimed-sources/trial/page.md";
const UNITS = ["%", " mg", " patients", " participants", " mmHg", " weeks", " months"];

/** A quantity as the quotation spells it, and its value as an interchangeable list of spellings.
 *  @param {() => number} next @param {Set<string>} taken
 *  @returns {{ value: string, unit: string, spellings: string[] }} */
function quantity(next, taken) {
  for (;;) {
    const whole = between(next, 2, 99999);
    const decimal = next() < 0.4 ? between(next, 1, 99) : null;
    const value = decimal === null ? String(whole) : `${whole}.${String(decimal).padStart(2, "0").replace(/0$/, "") || "0"}`;
    // A bare integer from 1900 to 2099 is a calendar year, which the quantity extractor leaves out on purpose.
    if (taken.has(value) || (decimal === null && whole >= 1900 && whole <= 2099)) continue;
    taken.add(value);
    const unit = pick(next, UNITS);
    const [integerPart, fraction] = value.split(".");
    const grouped = integerPart.length > 3 ? integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : integerPart;
    const fullWidth = value.replace(/[0-9]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0x30 + 0xff10)).replace(".", "．");
    const spellings = [value, fraction === undefined ? grouped : `${grouped}.${fraction}`, fullWidth];
    return { value, unit, spellings: unit === "%" ? [...spellings, `${fullWidth}％`] : spellings };
  }
}

/** @param {{ value: string, unit: string, spellings: string[] }} entry @param {string} spelling */
const written = (entry, spelling) => `${spelling}${spelling.endsWith("％") ? "" : entry.unit}`;

/** @param {Record<string, any>} claim @param {string} quote */
const verdictOf = (claim, quote) => claimVerification({
  matrix: { claims: [{ claimId: "CLM-001", claimType: "direct", artifactPath: PATH, supportQuote: quote, ...claim }] },
  sourceArtifacts: { [PATH]: `# Source\n\nThe trial reported: ${quote} End of the passage.\n` },
}).claims[0];

test("W1-12 original case: 'twice the predicted risk' says a number the quotation does not contain, so ✓ becomes number_not_in_quote", () => {
  const quote = "The observed risk was 12% in the treated group and 9% in the control group.";
  const verdict = verdictOf({ claim: "The treated group had 24% risk, twice the predicted 12% risk." }, quote);
  assert.equal(verdict.status, "number_not_in_quote");
  assert.deepEqual(verdict.missingNumbers, ["24"]);
  assert.deepEqual(verdict.sources.map((source) => source.status), ["verified"], "the quotation itself is found");
  assert.equal(verdictOf({ claim: "Risk was 12% in the treated group and 9% in the control group." }, quote).status, "verified");
});

test("W1-12: the label is advice — it is in no check tier, so it cannot withhold a delivery", () => {
  assert.equal(Object.hasOwn(CLINICAL_CHECK_TIERS, "number_not_in_quote"), false);
  assert.notEqual(CLINICAL_CHECK_TIERS["claim-numeric-support"], "blocking");
});

test("W1-12 property: a claim whose numbers are all copied from the quotation is never flagged, in any spelling or spacing", () => {
  const next = prng(20261211);
  for (let index = 0; index < CASES; index += 1) {
    const taken = new Set();
    const entries = Array.from({ length: between(next, 1, 4) }, () => quantity(next, taken));
    const quote = `Reported ${entries.map((entry) => written(entry, entry.value)).join(", and ")} in the cohort.`;
    const claim = `The cohort reported ${entries.map((entry) => written(entry, pick(next, entry.spellings))).join(` ${" ".repeat(between(next, 1, 3))}and `)}.`;
    assert.deepEqual(claimQuantitiesNotInQuote({ claimType: "direct", claim, supportQuote: quote }), [], `case ${index}: ${claim} | ${quote}`);
    assert.equal(verdictOf({ claim }, quote).status, "verified", `case ${index}`);
  }
});

test("W1-12 property: the check is invariant to whitespace and digit width", () => {
  const next = prng(1211);
  for (let index = 0; index < CASES; index += 1) {
    const taken = new Set();
    const present = quantity(next, taken);
    const absent = quantity(next, taken);
    const quote = `The cohort reported ${written(present, present.value)} overall.`;
    const plain = `It reported ${written(present, present.value)} and ${written(absent, absent.value)}.`;
    const widened = `It   reported\u00a0${written(present, present.spellings[2])}  and   ${written(absent, absent.spellings[2])}.`;
    assert.deepEqual(claimQuantitiesNotInQuote({ claimType: "direct", claim: widened, supportQuote: `${quote}   \n` }),
      claimQuantitiesNotInQuote({ claimType: "direct", claim: plain, supportQuote: quote }), `case ${index}`);
    assert.deepEqual(claimQuantitiesNotInQuote({ claimType: "direct", claim: plain, supportQuote: quote }), [absent.value], `case ${index}`);
  }
});

test("W1-12 property: adding a number absent from the quotation always flags it", () => {
  const next = prng(7);
  for (let index = 0; index < CASES; index += 1) {
    const taken = new Set();
    const entries = Array.from({ length: between(next, 1, 3) }, () => quantity(next, taken));
    const extra = quantity(next, taken);
    const quote = `Reported ${entries.map((entry) => written(entry, entry.value)).join(" and ")}.`;
    const claim = `Reported ${entries.map((entry) => written(entry, entry.value)).join(" and ")} and also ${written(extra, extra.value)}.`;
    assert.deepEqual(claimQuantitiesNotInQuote({ claimType: "direct", claim, supportQuote: quote }), [extra.value], `case ${index}: ${claim}`);
    const verdict = verdictOf({ claim }, quote);
    assert.equal(verdict.status, "number_not_in_quote", `case ${index}`);
    assert.deepEqual(verdict.missingNumbers, [extra.value]);
  }
});

test("W1-12: a quotation that is not in the source stays quote_not_found, the worse label", () => {
  const verdict = claimVerification({
    matrix: { claims: [{ claimId: "CLM-001", claimType: "direct", claim: "Risk was 99%.", artifactPath: PATH, supportQuote: "Risk was 12%." }] },
    sourceArtifacts: { [PATH]: "Another passage entirely." },
  }).claims[0];
  assert.equal(verdict.status, "quote_not_found");
  assert.equal(verdict.missingNumbers, undefined);
});

test("W1-12: a synthesized claim reads its numbers from all of its quotations; a source count is not a quantity of one", () => {
  const second = ".evimed-sources/other/page.md";
  const claim = {
    claimId: "CLM-002", claimType: "synthesized", claim: "Two studies found a 12% and a 9% reduction.",
    supportingSources: [{ artifactPath: PATH, supportQuote: "reduction of 12%" }, { artifactPath: second, supportQuote: "reduction of 9%" }],
  };
  const verdict = claimVerification({ matrix: { claims: [claim] }, sourceArtifacts: { [PATH]: "A reduction of 12% was seen.", [second]: "A reduction of 9% was seen." } }).claims[0];
  assert.equal(verdict.status, "verified");
  assert.equal(claimVerification({ matrix: { claims: [{ ...claim, claim: "Two studies found a 12% and a 31% reduction." }] }, sourceArtifacts: { [PATH]: "A reduction of 12% was seen.", [second]: "A reduction of 9% was seen." } }).claims[0].status, "number_not_in_quote");
});

test("W1-12: a derived claim and a claim with no quotation have no quotation to compare with", () => {
  assert.deepEqual(claimQuantitiesNotInQuote({ claimType: "derived", claim: "About 40% fewer events." }), []);
  assert.deepEqual(claimQuantitiesNotInQuote({ claimType: "direct", claim: "40% fewer events." }), []);
});
