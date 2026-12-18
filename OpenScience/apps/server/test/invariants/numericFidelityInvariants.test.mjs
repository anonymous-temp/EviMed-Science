// Numeric sign, comparator, and unit fidelity invariants (Wave 2 — A1, A2).
// Witness-first: fails before numericTraceability.mjs and clinicalEvidence.mjs enforce sign, comparator, and unit agreement.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";

import { claimQuantitiesNotInQuote } from "@evimed/domain/clinical-evidence";
import { numericTraceFindings, traceNumber } from "@evimed/domain";

test("INV-38 numeric traceability enforces sign fidelity: flipping the sign of an effect size is mismatched, never verified (fast-check)", () => {
  // Concrete live counterexamples from Wave 1 (A1):
  assert.equal(traceNumber("1.5", [-1.5]), "mismatched");
  assert.equal(traceNumber("-1.5", [1.5]), "mismatched");
  assert.equal(traceNumber("-1.5", [-1.5]), "verified");
  assert.equal(traceNumber("0.69", [-0.69]), "mismatched");

  const flip1 = numericTraceFindings({ reportText: "The mean difference was 1.5 mmHg in favour of control.", outputs: [-1.5] });
  assert.equal(flip1.metrics.verified, 0, "positive report 1.5 against negative output -1.5 must not verify");
  assert.equal(flip1.findings.length, 1);
  assert.equal(flip1.findings[0].verdict, "mismatched");

  const flip2 = numericTraceFindings({ reportText: "The mean difference was -1.5 mmHg.", outputs: [1.5] });
  assert.equal(flip2.metrics.verified, 0, "negative report -1.5 against positive output +1.5 must not verify");
  assert.equal(flip2.findings.length, 1);
  assert.equal(flip2.findings[0].verdict, "mismatched");

  const flip3 = numericTraceFindings({ reportText: "Pooled OR 0.69.", outputs: [-0.69] });
  assert.equal(flip3.metrics.verified, 0, "log-OR -0.69 must not verify OR 0.69");
  assert.equal(flip3.findings.length, 1);

  // Positive control: matching sign verifies cleanly.
  const matchNeg = numericTraceFindings({ reportText: "The mean difference was -1.5 mmHg.", outputs: [-1.5] });
  assert.equal(matchNeg.metrics.verified, 1);
  assert.deepEqual(matchNeg.findings, []);

  let cases = 0;
  fc.assert(fc.property(
    fc.integer({ min: 11, max: 999 }),
    fc.constantFrom("MD", "RD", "HR", "OR", "β"),
    fc.boolean(),
    (scaled, label, outputNegative) => {
      cases += 1;
      const magnitude = scaled / 100;
      const magText = magnitude.toFixed(2).replace(/0$/, "");
      const engineVal = outputNegative ? -magnitude : magnitude;
      const wrongReportText = `${label} = ${outputNegative ? magText : `-${magText}`} mmHg.`;
      const rightReportText = `${label} = ${outputNegative ? `-${magText}` : magText} mmHg.`;

      const wrong = numericTraceFindings({ reportText: wrongReportText, outputs: [engineVal] });
      assert.equal(wrong.metrics.verified, 0, `sign-flipped ${wrongReportText} vs [${engineVal}] must not verify`);
      assert.ok(wrong.findings.length >= 1 && wrong.findings[0].verdict === "mismatched",
        `sign-flipped ${wrongReportText} vs [${engineVal}] must report mismatched`);

      const right = numericTraceFindings({ reportText: rightReportText, outputs: [engineVal] });
      assert.equal(right.metrics.verified, 1, `same-sign ${rightReportText} vs [${engineVal}] must verify`);
      assert.deepEqual(right.findings, []);
    },
  ), { numRuns: 150 });
  assert.equal(cases, 150);
});

test("INV-38 claimQuantitiesNotInQuote detects sign flips and p-value comparator flips between claim and quote (fast-check)", () => {
  // Concrete live counterexamples from Wave 1 (A1):
  const negClaim = claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "The risk difference was -3.2% (95% CI -5.1% to -1.3%).",
    supportQuote: "The risk difference was 3.2% (95% CI 1.3% to 5.1%).",
  });
  assert.ok(negClaim.length > 0, `sign-flipped risk difference must be flagged, got ${JSON.stringify(negClaim)}`);

  const zhNegClaim = claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "风险差为-3.2%。",
    supportQuote: "风险差为3.2%。",
  });
  assert.ok(zhNegClaim.length > 0, `Chinese sign-flipped risk difference must be flagged, got ${JSON.stringify(zhNegClaim)}`);

  const compFlip = claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "The difference was significant (p < 0.05).",
    supportQuote: "The difference was not significant (p > 0.05).",
  });
  assert.ok(compFlip.length > 0, `comparator flip p<0.05 vs p>0.05 must be flagged, got ${JSON.stringify(compFlip)}`);

  // Positive controls:
  assert.deepEqual(claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "The risk difference was -3.2% (95% CI -5.1% to -1.3%).",
    supportQuote: "The risk difference was -3.2% (95% CI -5.1% to -1.3%).",
  }), []);
  assert.deepEqual(claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "The difference was significant (p < 0.05).",
    supportQuote: "The difference was significant (P < 0.05).",
  }), []);

  let cases = 0;
  fc.assert(fc.property(
    fc.integer({ min: 11, max: 500 }),
    (scaled) => {
      cases += 1;
      const val = (scaled / 10).toFixed(1).replace(/\.0$/, "");
      const flipped = claimQuantitiesNotInQuote({
        claimType: "direct",
        claim: `Effect size was -${val}%.`,
        supportQuote: `Effect size was ${val}%.`,
      });
      assert.ok(flipped.length > 0, `-${val}% vs ${val}% must be flagged`);
      const matched = claimQuantitiesNotInQuote({
        claimType: "direct",
        claim: `Effect size was -${val}%.`,
        supportQuote: `Effect size was -${val}%.`,
      });
      assert.deepEqual(matched, []);
    },
  ), { numRuns: 100 });
  assert.equal(cases, 100);
});

test("INV-39 claimQuantitiesNotInQuote enforces unit fidelity across same-dimension scales (fast-check)", () => {
  // Concrete live counterexample from Wave 1 (A2):
  const doseMismatch = claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "Administered dose 5 g daily.",
    supportQuote: "Administered dose 5 mg daily.",
  });
  assert.ok(doseMismatch.length > 0, `5 g vs 5 mg must be flagged, got ${JSON.stringify(doseMismatch)}`);

  // Positive controls (same unit or exact Chinese/ASCII equivalent):
  assert.deepEqual(claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "Administered dose 5 mg daily.",
    supportQuote: "Administered dose 5 mg daily.",
  }), []);
  assert.deepEqual(claimQuantitiesNotInQuote({
    claimType: "direct",
    claim: "每日给药 5 毫克。",
    supportQuote: "Administered dose 5 mg daily.",
  }), []);

  const unitPairs = [
    ["g", "mg"],
    ["mg", "µg"],
    ["kg", "g"],
    ["mmol", "µmol"],
    ["L", "mL"],
    ["%", "‰"],
    ["weeks", "months"],
  ];

  let cases = 0;
  fc.assert(fc.property(
    fc.integer({ min: 2, max: 950 }),
    fc.constantFrom(...unitPairs),
    (num, [claimUnit, quoteUnit]) => {
      cases += 1;
      const mismatch = claimQuantitiesNotInQuote({
        claimType: "direct",
        claim: `Measured ${num} ${claimUnit} in cohort.`,
        supportQuote: `Measured ${num} ${quoteUnit} in cohort.`,
      });
      assert.ok(mismatch.length > 0, `${num} ${claimUnit} vs ${num} ${quoteUnit} must be flagged`);

      const same = claimQuantitiesNotInQuote({
        claimType: "direct",
        claim: `Measured ${num} ${claimUnit} in cohort.`,
        supportQuote: `Measured ${num} ${claimUnit} in cohort.`,
      });
      assert.deepEqual(same, [], `${num} ${claimUnit} vs ${num} ${claimUnit} must pass`);
    },
  ), { numRuns: 150 });
  assert.equal(cases, 150);
});
