import { useState } from "react";
import { EviMedMark } from "@/components/brand/EviMedMark";

/**
 * Anatomy: a fixed image slot accompanying the zone's full title.
 * Variants: same-origin image or the owner's EviMed mark in one rounded square.
 * States: missing, unsafe and failed images retain the same fallback footprint.
 * Hit area: decorative; the adjacent title owns navigation.
 * Keyboard: omitted from the tab order and accessibility tree.
 * Long content: the adjacent title remains intact; the fallback mark has no text.
 * Theme: semantic surface and text roles; supplied image colours are preserved.
 * Responsive: the 64px slot preserves the original image proportions while the title wraps.
 * Verification: EvidenceZoneAvatar.test.tsx covers image failures and source changes.
 */
const ALLOWED_LOGO_PATH = /^\/api\/(?:evimed-evidence-zone\/logo\/[A-Za-z0-9_-]+|frontier\/zones\/[A-Za-z0-9_-]+\/logo)$/;

export function EvidenceZoneAvatar({ logo }: { title: string; logo: string }) {
  const source = ALLOWED_LOGO_PATH.test(logo) ? logo : undefined;
  const [failedSource, setFailedSource] = useState<string>();
  return <div aria-hidden="true" className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-2 text-body font-semibold text-text-2">
    {source && source !== failedSource
      ? <img key={source} src={source} alt="" width={64} height={64} loading="lazy" decoding="async" className="h-full w-full object-contain" onError={() => setFailedSource(source)} />
      : <EviMedMark className="h-8 w-8" />}
  </div>;
}
