// Anti-vacuous-truth invariants for check states and research outcomes (Wave 2 — L2 / V2).
// Witness-first: fails before runResearchOutcome.mjs stops labeling 0-claim/ungated/0-file succeeded runs as `clean`.
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";

import {
  CHECK_STATES, CHECK_STATE_VALUES, checkStateWords, formatCheckStateLabel, normalizeCheckState,
} from "@evimed/domain/check-state";
import { RESEARCH_VERIFICATION_STATES, researchOutcome, researchOutcomeCheckState } from "../../src/runResearchOutcome.mjs";

test("INV-37 checkState distinguishes checked_clean, empty, unchecked and unavailable, and never renders zero-scope or zero-count as clean (fast-check)", () => {
  assert.deepEqual([...CHECK_STATE_VALUES].sort(), ["checked_clean", "empty", "unavailable", "unchecked"]);

  // Counterexample: checked_clean with 0 checked items or no scope MUST NOT render as clean.
  assert.equal(normalizeCheckState(CHECK_STATES.CHECKED_CLEAN, {}), CHECK_STATES.UNCHECKED);
  assert.equal(normalizeCheckState(CHECK_STATES.CHECKED_CLEAN, { checkedCount: 0 }), CHECK_STATES.UNCHECKED);
  assert.equal(normalizeCheckState(CHECK_STATES.CHECKED_CLEAN, { checkedCount: -3 }), CHECK_STATES.UNCHECKED);
  assert.equal(normalizeCheckState(CHECK_STATES.CHECKED_CLEAN, { scope: "   " }), CHECK_STATES.UNCHECKED);
  assert.equal(formatCheckStateLabel(CHECK_STATES.CHECKED_CLEAN, { checkedCount: 0 }), "未检查");

  // Positive control: positive count or non-empty scope renders clean with denominator/scope.
  assert.equal(normalizeCheckState(CHECK_STATES.CHECKED_CLEAN, { checkedCount: 12 }), CHECK_STATES.CHECKED_CLEAN);
  assert.match(formatCheckStateLabel(CHECK_STATES.CHECKED_CLEAN, { checkedCount: 12 }), /已检查，未发现问题.*12/);
  assert.equal(formatCheckStateLabel(CHECK_STATES.EMPTY), "暂无数据");
  assert.equal(formatCheckStateLabel(CHECK_STATES.UNCHECKED), "未检查");
  assert.equal(formatCheckStateLabel(CHECK_STATES.UNAVAILABLE), "服务暂不可用");

  let cases = 0;
  fc.assert(fc.property(
    fc.constantFrom(...CHECK_STATE_VALUES, "clean", "", "unknown"),
    fc.option(fc.integer({ min: -5, max: 100 }), { nil: undefined }),
    fc.option(fc.constantFrom("", "   ", "共 3 项", "主报告"), { nil: undefined }),
    (rawState, checkedCount, scope) => {
      cases += 1;
      const normalized = normalizeCheckState(rawState, { checkedCount, scope });
      assert.ok(CHECK_STATE_VALUES.includes(normalized));
      const words = checkStateWords(rawState, { checkedCount, scope });
      assert.equal(words.state, normalized);
      assert.equal(words.label, formatCheckStateLabel(rawState, { checkedCount, scope }));
      // Vacuous truth forbidden: checked_clean requires strictly positive count OR non-empty scope (and never count <= 0).
      if (normalized === CHECK_STATES.CHECKED_CLEAN) {
        assert.equal(rawState, CHECK_STATES.CHECKED_CLEAN);
        const positiveCount = typeof checkedCount === "number" && checkedCount > 0;
        const nonEmptyScope = typeof scope === "string" && scope.trim().length > 0;
        assert.ok(positiveCount || (checkedCount === undefined && nonEmptyScope));
        assert.match(words.label, /已检查，未发现问题/);
      } else {
        assert.doesNotMatch(words.label, /已检查，未发现问题/);
      }
    },
  ), { numRuns: 200 });
  assert.equal(cases, 200);
});

test("INV-37 researchOutcome never labels 0-claim, ungated, or 0-file succeeded runs as clean (fast-check)", () => {
  // Concrete counterexamples that previously returned `verification: "clean"`:
  assert.notEqual(researchOutcome({ status: "succeeded", verification: null, usefulFiles: 0 }).verification, "clean");
  assert.equal(researchOutcome({ status: "succeeded", verification: null, usefulFiles: 0 }).verification, "unchecked");
  assert.equal(researchOutcome({ status: "succeeded", verification: null, usefulFiles: 2, checkedClaims: 0 }).verification, "unchecked");
  assert.equal(researchOutcome({ status: "succeeded", verification: null, usefulFiles: 2, claims: 0 }).verification, "unchecked");
  assert.equal(researchOutcome({ status: "succeeded", verification: null, usefulFiles: 2, gateChecked: false }).verification, "unchecked");
  assert.equal(researchOutcome({ status: "succeeded", verification: "clean", usefulFiles: 2, checkedClaims: 0 }).verification, "unchecked");

  // Positive control: explicitly gate-checked with >0 claims produces `clean` and `CHECKED_CLEAN`.
  const verified = researchOutcome({ status: "succeeded", verification: "checked_clean", usefulFiles: 2, checkedClaims: 5 });
  assert.equal(verified.verification, "clean");
  assert.equal(researchOutcomeCheckState(verified, { checkedClaims: 5 }), CHECK_STATES.CHECKED_CLEAN);
  assert.equal(researchOutcomeCheckState(verified, { checkedClaims: 0 }), CHECK_STATES.UNCHECKED);

  let checked = 0;
  fc.assert(fc.property(
    fc.constantFrom("succeeded", "failed", "canceled"),
    fc.constantFrom(null, undefined, "clean", "checked_clean", "unverified", "unchecked"),
    fc.integer({ min: 0, max: 4 }),
    fc.option(fc.integer({ min: 0, max: 10 }), { nil: undefined }),
    fc.option(fc.boolean(), { nil: undefined }),
    (status, verification, usefulFiles, checkedClaims, gateChecked) => {
      checked += 1;
      const out = researchOutcome({ status, verification, usefulFiles, checkedClaims, gateChecked });
      assert.ok(RESEARCH_VERIFICATION_STATES.includes(out.verification));
      if (out.verification === "clean") {
        assert.equal(status, "succeeded");
        assert.ok(usefulFiles > 0, "0 delivered files can never be clean");
        assert.notEqual(gateChecked, false, "ungated run can never be clean");
        if (checkedClaims !== undefined) assert.ok(checkedClaims > 0, "0 checked claims can never be clean");
      }
      const mapped = researchOutcomeCheckState(out, { checkedClaims, gateChecked });
      assert.ok(CHECK_STATE_VALUES.includes(mapped));
      if (mapped === CHECK_STATES.CHECKED_CLEAN) {
        assert.equal(out.verification, "clean");
        assert.ok((typeof checkedClaims === "number" && checkedClaims > 0) || gateChecked === true);
      }
    },
  ), { numRuns: 200 });
  assert.equal(checked, 200);
});
