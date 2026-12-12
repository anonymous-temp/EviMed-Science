import type { FrontierItem } from "@/lib/frontierClient";

type CoverTheme = "laboratory" | "literature" | "molecules" | "innovation";

const LANE_THEMES: Readonly<Record<string, readonly CoverTheme[]>> = {
  evidence: ["molecules", "laboratory", "literature"],
  guideline: ["literature"],
  regulatory: ["literature"],
  pipeline: ["laboratory", "innovation"],
  ai: ["innovation"],
};

/** Decorative editorial photography, selected by structured lane and stable identity rather than inferred article claims. */
export function frontierCover(item: Pick<FrontierItem, "id" | "lane">): { url: string; aspectRatio: number } {
  let hash = 2166136261;
  for (const character of item.id) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619) >>> 0;
  const themes = LANE_THEMES[item.lane] ?? ["literature"];
  const theme = themes[hash % themes.length];
  return { url: `/images/frontier/${theme}.webp`, aspectRatio: hash % 2 ? 4 / 3 : 1 };
}
