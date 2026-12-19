import { createHash } from "node:crypto";
import { boundedHalfWidth, halfWidthCeiling, printedNumber } from "./tolerance.mjs";
export const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** A reference's stated tolerance or interval is honoured only up to the bound `tolerance.mjs` derives
 *  from how the number was printed; non-numeric values fail closed and `toleranceClamped` flags widening. */
export function numericScore(actual, reference) {
  if (typeof actual !== "number" || !Number.isFinite(actual)) return { valid: false, reason: "missing_numeric_result" };
  if (!reference || typeof reference !== "object") return { valid: false, reason: "invalid_reference_value" };
  if (reference.value !== undefined && (typeof reference.value !== "number" || !Number.isFinite(reference.value))) {
    return { valid: false, reason: "invalid_reference_value" };
  }
  for (const field of ["absoluteTolerance", "relativeTolerance"]) {
    if (reference[field] !== undefined && (typeof reference[field] !== "number" || !Number.isFinite(reference[field]) || reference[field] < 0)) {
      return { valid: false, reason: "invalid_reference_tolerance" };
    }
  }
  let lo;
  let hi;
  let intervalClamped = false;
  if (reference.interval !== undefined) {
    if (
      !Array.isArray(reference.interval)
      || reference.interval.length !== 2
      || typeof reference.interval[0] !== "number"
      || typeof reference.interval[1] !== "number"
      || !Number.isFinite(reference.interval[0])
      || !Number.isFinite(reference.interval[1])
      || reference.interval[0] > reference.interval[1]
    ) {
      return { valid: false, reason: "invalid_reference_interval" };
    }
    const [rawLo, rawHi] = reference.interval;
    const printed = reference.printed !== undefined ? printedNumber(reference.printed) : null;
    if (reference.printed !== undefined && !printed) {
      return { valid: false, reason: "invalid_reference_printed" };
    }
    const center = reference.value ?? printed?.value ?? ((rawLo + rawHi) / 2);
    const ceiling = halfWidthCeiling({ ...reference, value: center });
    const clampedLo = Math.max(rawLo, center - ceiling);
    const clampedHi = Math.min(rawHi, center + ceiling);
    intervalClamped = clampedLo > rawLo || clampedHi < rawHi;
    lo = clampedLo;
    hi = clampedHi;
  } else {
    if (reference.value === undefined) return { valid: false, reason: "invalid_reference_value" };
    lo = reference.value;
    hi = reference.value;
  }
  const center = reference.value ?? (reference.printed !== undefined ? printedNumber(reference.printed)?.value : undefined) ?? ((lo + hi) / 2);
  const { halfWidth: tolerance, clamped } = boundedHalfWidth({ ...reference, value: center });
  const ceiling = halfWidthCeiling({ ...reference, value: center });
  const acceptLo = Math.max(lo - tolerance, center - ceiling);
  const acceptHi = Math.min(hi + tolerance, center + ceiling);
  const anyClamped = clamped || intervalClamped || acceptLo > lo - tolerance || acceptHi < hi + tolerance;
  const distance = actual < lo ? lo - actual : actual > hi ? actual - hi : 0;
  return {
    valid: actual >= acceptLo && actual <= acceptHi,
    distance,
    ...(anyClamped ? { toleranceClamped: true } : {}),
  };
}
