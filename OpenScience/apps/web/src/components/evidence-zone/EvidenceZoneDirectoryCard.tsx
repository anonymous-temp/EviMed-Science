import type { ReactNode } from "react";
import { Link } from "react-router";
import { Card } from "@/components/ui/Card";
import { List } from "@/components/ui/ListRow";
import { cn } from "@/lib/cn";
import { EvidenceZoneAvatar } from "./EvidenceZoneAvatar";

/**
 * Anatomy: a named list of evidence-zone cards using the host's available content width.
 * Variants: recommended groups, personal directories and the source square share one grid.
 * States: children own loading, empty, failure and follow state.
 * Hit area: each card supplies its own title link and independent actions.
 * Keyboard: native links and buttons follow ordinary document order.
 * Long content: columns shrink to the host width and cards retain their full titles.
 * Theme: spacing from the existing token scale; no independent surface.
 * Responsive: directories use at most two columns, with one below the 17rem-per-card minimum.
 * Clinical catalogue results can opt into the width-based grid.
 * Verification: EvidenceZoneDirectoryCard.test.tsx covers list and action semantics; browser reflow is checked by the host.
 */
export function EvidenceZoneDirectoryGrid({ children, label, columns = "two" }: { children: ReactNode; label?: string; columns?: "two" | "auto" }) {
  return <List label={label} className={cn("grid evidence-zone-directory-grid", columns === "auto" && "evidence-zone-directory-grid-auto")}>{children}</List>;
}

export interface EvidenceZoneDirectoryCardProps {
  title: string;
  to: string;
  state?: unknown;
  logo?: string;
  description?: string;
  meta?: ReactNode;
  actions?: ReactNode;
  badge?: ReactNode;
  onOpen?: () => void;
}

/**
 * Anatomy: a directory tile with image, text, metadata and independent action slots.
 * Variants: settled directory cards and inert loading placeholders.
 * States: slot contents change while the image and footer keep their geometry.
 * Hit area: supplied title link and footer controls.
 * Keyboard: no additional focus stop.
 * Long content: text and metadata wrap without a fixed card height.
 * Theme: shared Card surface and token spacing.
 * Responsive: fills the directory grid with a wrapping footer.
 * Verification: directory card tests and pending/settled browser checks.
 */
export function EvidenceZoneDirectoryCardFrame({ image, children, meta, actions }: { image: ReactNode; children: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  return <Card padding="p-4" className="group relative isolate h-full min-w-0 rounded-panel border-faint bg-surface transition-colors duration-fast hover:border-border hover:bg-surface-1 focus-within:border-border focus-within:bg-surface-1 [&>div]:flex [&>div]:h-full [&>div]:flex-col [&>div]:gap-3">
    <div className="flex items-start gap-3">
      {image}
      <div className="min-w-0 flex-1 space-y-1.5">{children}</div>
    </div>
    <footer className="mt-auto flex min-h-sm flex-wrap items-center gap-x-3 gap-y-1 border-t border-faint pt-2.5">
      {meta && <div className="min-w-0 flex-1 basis-24 break-words text-caption tabular-nums text-text-3">{meta}</div>}
      {actions && <div className="pointer-events-none relative z-sticky ml-auto shrink-0 [&>*]:pointer-events-auto">{actions}</div>}
    </footer>
  </Card>;
}

/**
 * Anatomy: distinct supplier identity, full title and description, then a metadata and action footer.
 * Variants: supplied same-origin avatar or mark; optional ownership badge and follow action.
 * States: callers own follow state; the avatar keeps its footprint when missing or failed.
 * Hit area: the title link stretches over the tile; footer controls keep independent targets.
 * Keyboard: one native title link followed by native action controls; no extra card tab stop.
 * Long content: titles wrap without truncation, descriptions use two lines, metadata wraps.
 * Theme: existing Card surface, border and semantic text roles; no shadow or custom palette.
 * Responsive: full-height cards fill the shared grid; the action footer remains at the bottom.
 * Verification: EvidenceZoneDirectoryCard.test.tsx covers keyboard navigation, independent actions and full title identity.
 */
export function EvidenceZoneDirectoryCard({ title, to, state, logo = "", description, meta, actions, badge, onOpen }: EvidenceZoneDirectoryCardProps) {
  return <li className="min-w-0">
    <EvidenceZoneDirectoryCardFrame image={<EvidenceZoneAvatar title={title} logo={logo} />} meta={meta} actions={actions}>
          <Link to={to} state={state} onClick={onOpen}
            className="block break-words rounded text-body font-semibold text-text group-hover:text-link focus-visible:text-link focus-visible:underline after:absolute after:inset-0 after:rounded-panel after:content-['']">{title}</Link>
          {description && <p data-prose="" className="line-clamp-2 break-words text-caption text-text-2">{description}</p>}
          {badge && <div className="flex flex-wrap gap-2">{badge}</div>}
    </EvidenceZoneDirectoryCardFrame>
  </li>;
}
