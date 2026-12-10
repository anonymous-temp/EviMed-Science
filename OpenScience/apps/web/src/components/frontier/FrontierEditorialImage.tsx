import type { FrontierItem, FrontierMedia } from "@/lib/frontierClient";
import { cn } from "@/lib/cn";
import { useFrontierImage } from "./useFrontierImage";

/**
 * Component: FrontierEditorialImage; owner: H; rules: DS12.
 * Anatomy: One noninteractive image supplied by the article API.
 * Variants: Original article thumbnail or article media.
 * States: Missing or unreadable images leave no reserved cover.
 * Hit area: None; the parent owns navigation.
 * Keyboard: Decorative images add no focus stop and no duplicate article title.
 * Long content: The parent supplies the crop; images retain their aspect ratio before loading.
 * Theme: Shared rounded corners and a neutral image background.
 * Responsive: Intrinsic width follows the card, with a reserved aspect ratio.
 * Verification: Frontier view tests and browser image/overflow checks.
 */
export function FrontierEditorialImage({ item, className }: {
  item?: FrontierItem & { media?: readonly FrontierMedia[] };
  identity?: string;
  lane?: string;
  className?: string;
}) {
  const { picture, onError } = useFrontierImage(item?.thumb, item?.media);
  if (!picture) return null;
  return <div className={cn("relative aspect-[4/3] min-w-0 overflow-hidden rounded-card bg-surface-2", className)}>
    <img key={picture.url} src={picture.url} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" onError={onError} />
  </div>;
}
