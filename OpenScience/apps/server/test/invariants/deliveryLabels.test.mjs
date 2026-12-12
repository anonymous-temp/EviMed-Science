// Delivery labels (R-INV, INV-29 … INV-32): what a check withholds, when ✓ is drawn, and that "nothing checked" is
// never shown as "all verified". The domain functions are the real ones; the web marks are read from the real
// `apps/web/src/lib/claimCitations.ts` (Node strips its types; `webAlias.mjs` resolves the `@/` alias).
import assert from "node:assert/strict";
import test from "node:test";
import "./webAlias.mjs";
import {
  CLINICAL_CHECK_TIERS, claimEvidenceSources, claimQuantitiesNotInQuote, claimVerification, clinicalCheckTier, quoteIsPresent,
  validateClinicalEvidencePackage,
} from "../../../../packages/domain/src/clinicalEvidence.mjs";
import { rng } from "./modelChecker.mjs";

const SENTENCES = [
  "In the trial, mortality was 12% in the treatment arm and 18% with placebo.",
  "Adverse events were similar between groups.",
  "The hazard ratio was 0.72 (95% CI 0.60 to 0.86).",
  "Patients aged 65 years or older were included.",
  "No dose adjustment is needed in mild renal impairment.",
];

/** A seeded package: a preserved source or two, a matrix of direct / synthesized / derived claims, and a report. */
function generatedPackage(/** @type {() => number} */ random) {
  const pick = (/** @type {any[]} */ list) => list[Math.floor(random() * list.length)];
  const sources = { ".evimed-sources/a.md": SENTENCES.slice(0, 3).join(" "), ".evimed-sources/b.md": SENTENCES.slice(2).join(" ") };
  const paths = [...Object.keys(sources), ".evimed-sources/missing.md", "../escape.md", null];
  const quote = () => (random() < 0.7 ? pick(SENTENCES) : random() < 0.5 ? "a sentence no source holds" : random() < 0.5 ? "" : pick(SENTENCES).replace("12%", "21%"));
  const claims = Array.from({ length: Math.floor(random() * 5) }, (_, index) => {
    const claimId = `CLM-${String(index + 1).padStart(3, "0")}`;
    const kind = pick(["direct", "direct", "synthesized", "derived", undefined]);
    if (kind === "synthesized") {
      return { claimId, claimType: kind, claim: pick(SENTENCES), confidence: "moderate", referenceNumber: index + 1,
        supportingSources: Array.from({ length: Math.floor(random() * 3) }, () => ({ artifactPath: pick(paths), supportQuote: quote() })) };
    }
    if (kind === "derived") return { claimId, claimType: kind, claim: "Estimated 6% absolute risk reduction.", inputs: [], method: "difference" };
    return { claimId, ...(kind ? { claimType: kind } : {}), claim: pick(SENTENCES), artifactPath: pick(paths), supportQuote: quote(), referenceNumber: index + 1 };
  });
  const report = random() < 0.15 ? "" : ["# Report", ...claims.map((claim) => `${claim.claim} [${claim.referenceNumber ?? 1}] <!-- claim:${claim.claimId} -->`), "", "## References", "1. A source."].join("\n");
  return { reportText: report, matrix: random() < 0.1 ? { claims: "not a list" } : { claims }, sourceArtifacts: sources };
}

test("INV-29 a finding withholds only when its check is named `blocking` or `safety`; every other finding is advice (HOLDS, 400 seeded packages)", () => {
  let findings = 0;
  let withheld = 0;
  for (let seed = 1; seed <= 400; seed += 1) {
    const input = generatedPackage(rng(seed));
    const verdict = validateClinicalEvidencePackage(input);
    findings += verdict.findings.length;
    withheld += verdict.blockingIssues.length;
    for (const text of verdict.blockingIssues) {
      const entry = verdict.findings.find((finding) => finding.text === text);
      assert.ok(entry, `seed ${seed}: a withholding issue that is not a finding: ${text}`);
      assert.ok(Object.hasOwn(CLINICAL_CHECK_TIERS, entry.check), `seed ${seed}: check ${entry.check} withholds without a named tier`);
      assert.notEqual(clinicalCheckTier(entry.check), "advisory");
    }
    for (const finding of verdict.findings) {
      if (finding.tier === "advisory") assert.ok(!verdict.blockingIssues.includes(finding.text) || verdict.findings.some((other) => other.text === finding.text && other.tier !== "advisory"),
        `seed ${seed}: advisory ${finding.check} withholds`);
    }
    for (const text of verdict.safetyIssues) assert.ok(verdict.blockingIssues.includes(text), `seed ${seed}: a safety issue outside the withholding set`);
  }
  assert.ok(findings > 400 && withheld > 0, `generator too weak: ${findings} findings, ${withheld} withholding`);
});

test("INV-30 ✓ is drawn only for a claim that passed what ✓ stands for: every source's quotation is in its preserved text and every stated quantity is in the quotation (HOLDS, 600 seeded matrices)", async () => {
  const { claimCheckMark } = await import("../../../web/src/lib/claimCitations.ts");
  let verified = 0;
  for (let seed = 1; seed <= 600; seed += 1) {
    const { matrix, sourceArtifacts } = generatedPackage(rng(5000 + seed));
    const verdict = claimVerification({ matrix, sourceArtifacts });
    for (const check of verdict.claims) {
      const mark = claimCheckMark({ claimType: check.claimType }, /** @type {any} */ (check));
      if (!mark.text.startsWith("✓")) continue;
      verified += 1;
      assert.equal(check.status, "verified", `seed ${seed}: ✓ on status ${check.status}`);
      const claim = (/** @type {any[]} */ (matrix.claims)).find((item) => item.claimId === check.claimId);
      const origins = claimEvidenceSources(claim);
      assert.ok(origins.length > 0, `seed ${seed}: ✓ on a claim with no source`);
      for (const origin of origins) {
        const text = /** @type {Record<string, string>} */ (sourceArtifacts)[origin.artifactPath];
        assert.ok(typeof text === "string" && quoteIsPresent(text, origin.supportQuote), `seed ${seed}: ✓ on a quotation its source does not hold`);
      }
      assert.deepEqual(claimQuantitiesNotInQuote(claim), [], `seed ${seed}: ✓ with a stated quantity missing from the quotation`);
    }
  }
  assert.ok(verified > 50, `only ${verified} ✓ drawn: the generator does not exercise the mark`);
});

test("INV-31 no claims, or claims nobody could check, are never shown as verified (exhaustive over the empty and all-unchecked cases)", async () => {
  const { claimVerificationSummary, claimCheckMark } = await import("../../../web/src/lib/claimCitations.ts");
  for (const matrix of [undefined, null, {}, { claims: [] }, { claims: "x" }, { claims: [null, 3, "x", {}] }]) {
    const verdict = claimVerification({ matrix });
    assert.deepEqual(verdict.claims, [], `${JSON.stringify(matrix)} produced claims`);
    assert.equal(verdict.counts.verified ?? 0, 0);
    assert.equal(claimVerificationSummary(verdict), null, "an empty verdict draws a line");
  }
  // A claim with no preserved source or no quotation is never ✓, whichever way it is missing.
  for (const claim of [{ claimId: "CLM-001" }, { claimId: "CLM-001", supportQuote: "x" }, { claimId: "CLM-001", artifactPath: ".evimed-sources/a.md" },
    { claimId: "CLM-001", claimType: "synthesized", supportingSources: [] }]) {
    const [check] = claimVerification({ matrix: { claims: [claim] }, sourceArtifacts: {} }).claims;
    assert.notEqual(check.status, "verified");
    assert.ok(!claimCheckMark({ claimType: check.claimType }, /** @type {any} */ (check)).text.startsWith("✓"));
  }
});

test("INV-32 every status claimVerification can give that is neither verified nor derived is drawn ⚠ and counted in the report's opening line (refuted on the tree read on 2026-12-11: number_not_in_quote was drawn blank and not counted)", async () => {
  const { claimCheckMark, claimVerificationSummary } = await import("../../../web/src/lib/claimCitations.ts");
  // Every status the domain can emit, produced by the domain itself rather than listed by hand.
  const statuses = new Set();
  for (let seed = 1; seed <= 600; seed += 1) {
    const { matrix, sourceArtifacts } = generatedPackage(rng(9000 + seed));
    for (const check of claimVerification({ matrix, sourceArtifacts }).claims) statuses.add(check.status);
  }
  for (const status of ["quote_not_found", "source_unavailable", "no_quote", "number_not_in_quote", "verified", "derived"]) {
    assert.ok(statuses.has(status), `the generator never produced ${status}`);
  }
  const unmarked = [];
  for (const status of statuses) {
    if (status === "verified" || status === "derived") continue;
    const mark = claimCheckMark({ claimType: "direct" }, /** @type {any} */ ({ claimId: "CLM-001", claimType: "direct", status, sources: [] }));
    const counted = claimVerificationSummary(/** @type {any} */ ({ claims: [], counts: { [status]: 1 } }));
    if (mark.kind !== "attention" || !mark.text.startsWith("⚠") || !counted) unmarked.push(`${status}: mark ${JSON.stringify(mark.text)}, opening line ${counted ? "counts it" : "silent"}`);
  }
  assert.deepEqual(unmarked, []);
});
