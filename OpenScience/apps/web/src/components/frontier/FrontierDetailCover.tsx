import type { FrontierItem, FrontierMedia } from "@/lib/frontierClient";
import { cn } from "@/lib/cn";
import { useFrontierImage } from "./useFrontierImage";

/**
 * Component: FrontierDetailCover; owner: H; rules: DS21/DS22 editorial reading.
 * Anatomy: Rounded cover using an image supplied by the article API.
 * Variants: Reading cover, collection banner or compact profile banner.
 * States: Supplied thumbnail or article media; no cover when absent or unavailable.
 * Hit area: Decorative image; article links and media viewers own their actions.
 * Keyboard: No additional focus stop.
 * Long content: No text is baked into the image or overlaid as a title.
 * Theme: Shared rounded surfaces and a neutral image background.
 * Responsive: Cover height adapts to the reading or collection layout.
 * Verification: Frontier detail route tests and local browser geometry checks.
 */
export function FrontierDetailCover({ thumb, media, variant = "banner", className }: {
  identity: string;
  lane?: string;
  thumb?: FrontierItem["thumb"];
  media?: readonly FrontierMedia[];
  variant?: "article" | "banner" | "profile";
  className?: string;
}) {
  const { picture, onError } = useFrontierImage(thumb, media);
  if (!picture) return null;
  return <div data-frontier-detail-cover="" className={cn("relative overflow-hidden rounded-panel border border-border bg-surface-2 shadow-e1", className)}>
    <img key={picture.url} src={picture.url} alt="" decoding="async" onError={onError}
      className={cn("block w-full object-contain", variant === "article" ? "h-48 sm:h-64" : variant === "profile" ? "h-28 sm:h-36" : "h-36 sm:h-48")} />
  </div>;
}
