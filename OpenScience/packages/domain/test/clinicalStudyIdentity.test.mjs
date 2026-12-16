import { test } from "node:test";
import assert from "node:assert/strict";
import { validateClinicalEvidencePackage } from "../src/clinicalEvidence.mjs";

const shapeCheck = "claim-study-id-shape";
const conflictCheck = "claim-study-id-conflict";

/** @param {Record<string, unknown>[]} claims */
function findings(claims) {
  const result = validateClinicalEvidencePackage({ reportText: "# Evidence", matrix: { claims } });
  const identity = result.findings.filter(({ check }) => check === shapeCheck || check === conflictCheck);
  for (const { text } of identity) {
    assert.match(text, /^MUST FIX — /);
    assert.ok(!result.blockingIssues.includes(text), "identity findings never withhold a package");
  }
  return identity;
}

test("the EMPA-KIDNEY matrix flags CLM-010 for malformed and conflicting study identity", () => {
  const claims = Array.from({ length: 32 }, (_, index) => ({
    claimId: `CLM-${String(index + 1).padStart(3, "0")}`,
    studyId: index === 9 ? "NCT94110" : "NCT03594110",
    identifier: index >= 8 && index <= 11 ? "PMC7615591" : "PMC7614055",
  }));
  const identity = findings(claims);
  assert.deepEqual(identity.map(({ check }) => check), [shapeCheck, conflictCheck]);
  assert.match(identity[0].text, /CLM-010.*NCT94110.*NCT followed by 8 digits/);
  assert.match(identity[1].text, /PMC7615591.*NCT03594110.*NCT94110.*CLM-010/);
  claims[9].studyId = "NCT03594110";
  assert.deepEqual(findings(claims), []);
});

test("PMCID, PMID and DOI each bind claims and supporting sources to one study ID", () => {
  const aliases = [
    ["PMC7615591", "https://europepmc.org/articles/pmc7615591", "PMC7615591"],
    ["PMID 38643286", "https://pubmed.ncbi.nlm.nih.gov/38643286/", "38643286"],
    ["DOI:10.1000/EXAMPLE", "https://doi.org/10.1000/example", "10.1000/example"],
  ];
  for (const [identifier, sourceUrl, normalized] of aliases) {
    for (const firstNested of [false, true]) {
      for (const secondNested of [false, true]) {
        const first = { identifier, studyId: "NCT03594110" };
        const second = { sourceUrl, studyId: "NCT03594111" };
        const claims = [
          { claimId: "CLM-001", ...(firstNested ? { supportingSources: [first] } : first) },
          { claimId: "CLM-002", ...(secondNested ? { supportingSources: [second] } : second) },
        ];
        const identity = findings(claims);
        assert.deepEqual(identity.map(({ check }) => check), [conflictCheck]);
        for (const detail of [normalized, first.studyId, second.studyId, "CLM-001", "CLM-002"]) {
          assert.ok(identity[0].text.includes(detail), detail);
        }
        assert.deepEqual(findings([
          claims[0],
          { claimId: "CLM-002", supportingSources: [{ sourceUrl, studyId: "nct03594110" }] },
          { claimId: "CLM-003", supportingSources: [{ sourceUrl }] },
        ]), []);
      }
    }
  }
});

test("seeded registry digit mutations are found and well-formed study IDs are accepted", () => {
  // Digits are generated independently of the production format table.
  let seed = 0x161213;
  /** @param {number} length */
  function digits(length) {
    return Array.from({ length }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 16) % 10;
    }).join("");
  }
  /** @type {[string, number, string?][]} */
  const formats = [
    ["NCT", 8], ["ISRCTN", 8], ["ChiCTR", 10], ["ChiCTR-TRC-", 8],
    ["ACTRN", 14], ["UMIN", 9], ["DRKS", 8], ["jRCTs", 9], ["jRCT", 10],
    ["CTRI/2024/04/", 6], ["CRD420", 8], ["PROSPERO CRD420", 9],
    ["EudraCT 2024-", 6, "-01"], ["CTIS: 2024-", 6, "-01-00"],
    ["2024-", 6, "-01"], ["2024-", 6, "-01-00"],
  ];
  for (let trial = 0; trial < 24; trial += 1) {
    const cases = formats.map(([prefix, length, suffix = ""], index) => {
      const body = digits(length);
      const soundId = `${prefix}${body}${suffix}`;
      // PROSPERO has 11- and 12-digit versions. Mutate away from both lengths.
      const remove = prefix.includes("CRD") ? length === 8 : trial % 2 === 0;
      const offset = Number(digits(2)) % body.length;
      const badId = remove
        ? `${prefix}${body.slice(0, offset)}${body.slice(offset + 1)}${suffix}`
        : `${prefix}${body.slice(0, offset)}${digits(1)}${body.slice(offset)}${suffix}`;
      const claimId = `CLM-${String(index + 1).padStart(3, "0")}`;
      const nested = (trial + index) % 2 === 0;
      const sound = nested ? { claimId, supportingSources: [{ studyId: soundId }] } : { claimId, studyId: soundId };
      const mutated = nested ? { claimId, supportingSources: [{ studyId: badId }] } : { claimId, studyId: badId };
      return { claimId, badId, nested, sound, mutated };
    });
    assert.deepEqual(findings(cases.map(({ sound }) => sound)), []);
    const identity = findings(cases.map(({ mutated }) => mutated));
    assert.equal(identity.length, cases.length);
    cases.forEach(({ claimId, badId, nested }, index) => {
      const { check, text } = identity[index];
      assert.equal(check, shapeCheck);
      assert.ok(text.includes(claimId) && text.includes(JSON.stringify(badId)), text);
      assert.equal(text.includes("supportingSources[0]"), nested);
    });
  }
});
