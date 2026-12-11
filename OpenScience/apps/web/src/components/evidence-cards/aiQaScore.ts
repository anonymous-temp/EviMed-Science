export interface AiQaStepScore {
  key: "provenance" | "safety" | "compliance";
  step: "01" | "02" | "03";
  label: string;
  max: number;
  score: number;
}

/**
 * Splits a real backend AI QA total score (0–100) into 3 sequential evaluation steps:
 *   01 溯源核对 (max 35)
 *   02 安全审查 (max 33)
 *   03 规范校验 (max 32)
 *
 * Invariant: step1.score + step2.score + step3.score === Math.round(clampedTotal) ALWAYS.
 * Returns null when backend score is null (never fabricates or inflates scores).
 */
export function splitAiQaScore(total: number | null): readonly AiQaStepScore[] | null {
  if (total === null || !Number.isFinite(total)) return null;
  const target = Math.max(0, Math.min(100, Math.round(total)));
  const max1 = 35;
  const max2 = 33;
  const max3 = 32;

  let s1 = Math.min(max1, Math.round(target * (max1 / 100)));
  let s2 = Math.min(max2, Math.round(target * (max2 / 100)));
  let s3 = target - s1 - s2;

  if (s3 < 0) {
    const deficit = -s3;
    const take2 = Math.min(s2, deficit);
    s2 -= take2;
    s1 = Math.max(0, s1 - (deficit - take2));
    s3 = target - s1 - s2;
  } else if (s3 > max3) {
    const excess = s3 - max3;
    const give1 = Math.min(max1 - s1, excess);
    s1 += give1;
    s2 = Math.min(max2, s2 + (excess - give1));
    s3 = target - s1 - s2;
  }

  return [
    { key: "provenance", step: "01", label: "溯源核对", max: max1, score: s1 },
    { key: "safety", step: "02", label: "安全审查", max: max2, score: s2 },
    { key: "compliance", step: "03", label: "规范校验", max: max3, score: s3 },
  ] as const;
}
