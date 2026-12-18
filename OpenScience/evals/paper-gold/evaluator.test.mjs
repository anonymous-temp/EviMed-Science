import test from "node:test";
import assert from "node:assert/strict";
import { numericScore } from "./evaluator.mjs";
test("numeric tolerances and defensible intervals", () => {
  assert.equal(numericScore(1.02, { value: 1, absoluteTolerance: .03 }).valid, true);
  assert.equal(numericScore(3, { interval: [1, 2] }).valid, false);
  assert.equal(numericScore(NaN, { value: 1 }).valid, false);
});

test("B6: non-numeric values and wide intervals cannot bypass tolerance.mjs bounds", () => {
  // String reference.value previously skipped boundedHalfWidth and coerced in JS arithmetic.
  const strVal = numericScore(1.0, { value: "1.30", absoluteTolerance: 0.5 });
  assert.equal(strVal.valid, false);
  assert.equal(strVal.reason, "invalid_reference_value");

  // Wide interval without value previously bypassed halfWidthCeiling and accepted null OR 1.0.
  const widePrinted = numericScore(1.0, { interval: [0.5, 2.0], printed: "1.30", quantity: "ratio" });
  assert.equal(widePrinted.valid, false);
  assert.equal(widePrinted.toleranceClamped, true);
  assert.equal(numericScore(1.302, { interval: [0.5, 2.0], printed: "1.30", quantity: "ratio" }).valid, true);

  // Wide interval alongside value is also clamped to the printed half-unit bound.
  const wideWithValue = numericScore(1.0, { value: 1.30, interval: [0.5, 2.0], printed: "1.30" });
  assert.equal(wideWithValue.valid, false);
  assert.equal(wideWithValue.toleranceClamped, true);

  // Inverted or non-finite intervals and negative tolerances fail closed.
  assert.equal(numericScore(1.5, { interval: [2, 1] }).reason, "invalid_reference_interval");
  assert.equal(numericScore(1.3, { value: 1.3, absoluteTolerance: -0.01 }).reason, "invalid_reference_tolerance");
  assert.equal(numericScore(1.3, { value: 1.3, relativeTolerance: Number.NaN }).reason, "invalid_reference_tolerance");
});
