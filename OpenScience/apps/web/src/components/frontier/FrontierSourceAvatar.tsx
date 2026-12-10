import { useState } from "react";
import { cn } from "@/lib/cn";
import { EXTERNAL } from "./frontierText";

const OFFICIAL_ICONS: Readonly<Record<string, string>> = {
  "同花顺": "tonghuashun", "同花顺财经": "tonghuashun", "同花顺7x24快讯": "tonghuashun",
  "nature": "nature", "自然": "nature", "自然杂志": "nature", "自然nature": "nature", "naturementalhealth": "nature",
  "ansm": "ansm", "法国ansm": "ansm",
  "who": "who", "世界卫生组织": "who", "worldhealthorganization": "who",
};

/**
 * Component: FrontierSourceAvatar; owner: H; rules: DS12/DS21.
 * Anatomy: Optional official publisher icon beside the visible source name.
 * Variants: Compact card or larger reader identity; optional displayed author name.
 * States: A missing or failed icon collapses entirely.
 * Hit area: ANSM's original icon links to its homepage. Other icons are decorative.
 * Keyboard: The homepage link has its own accessible name and focus outline.
 * Long content: The source name is rendered by the caller.
 * Theme: Neutral rounded tile; original publisher colors remain brand identifiers.
 * Responsive: Fixed shared 24px/36px identity sizes, never a flexible text column.
 * Verification: FrontierSourceAvatar.test.tsx covers journal/stream identity and load failure.
 */
export function FrontierSourceAvatar({ source, name = source.name, size = "sm", className }: {
  source: { name: string; platformProduced?: boolean };
  name?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  // A retrieval homepage may be PubMed while the displayed journal is Nature.
  // Exact displayed-brand matching prevents a stream or syndicator logo claiming another identity.
  const label = name.trim().toLowerCase().replace(/\s+/g, "");
  const brand = Object.hasOwn(OFFICIAL_ICONS, label) ? OFFICIAL_ICONS[label] : null;
  const platformIdentity = source.platformProduced && name === source.name;
  const url = platformIdentity ? "/icons/evimed-192.png"
    : brand ? `/images/sources/${brand}.png` : null;
  const [failed, setFailed] = useState<string | null>(null);
  if (!url || failed === url) return null;
  const image = <img key={url} src={url} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" onError={() => setFailed(url)} />;
  const tile = cn("inline-flex shrink-0 items-center justify-center", size === "md" ? "size-9" : "size-6", className);
  // ANSM supplies the complete, uncropped mark as a link to its homepage.
  if (brand === "ansm" && !platformIdentity) {
    return <a data-source-avatar="" href="https://ansm.sante.fr/" {...EXTERNAL} aria-label="法国 ANSM 官网"
      className={cn(tile, "relative z-sticky focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus")}>{image}</a>;
  }
  return <span data-source-avatar="" aria-hidden="true" className={cn(tile, "overflow-hidden rounded-full bg-surface-2")}>
    {image}
  </span>;
}
