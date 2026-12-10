import { Button } from "@/components/ui/Button";
import { List } from "@/components/ui/ListRow";
import { Card } from "@/components/ui/Card";
import { BlockHeading } from "@/components/ui/Section";
import { ChevronRight, FileText } from "lucide-react";
import { formatDate } from "@/lib/format";
import type { EvidenceZoneCard } from "@/lib/evimedEvidenceZoneClient";
import type { ReactNode } from "react";

/** The provider may use the same identifier in its knowledge and academic collections. */
export const externalEvidenceCardKey = (card: EvidenceZoneCard): string => `${card.kind}:${card.id}`;

/**
 * Anatomy: one Card with metadata, heading, excerpt and optional metrics slots.
 * Variants: actual evidence and inert loading placeholders share the same frame.
 * States: loading changes slot contents without changing card padding or gaps.
 * Hit area: supplied title control only; placeholders have none.
 * Keyboard: supplied native controls; no added focus stop.
 * Long content: the heading wraps and excerpts keep the shared reading measure.
 * Theme: shared Card surface and semantic text roles.
 * Responsive: one full-width card with wrapping metadata.
 * Verification: source route tests and pending/settled browser geometry checks.
 */
export function EvidenceCardFrame({ metadata, title, excerpt, metrics }: { metadata: ReactNode; title: ReactNode; excerpt?: ReactNode; metrics?: ReactNode }) {
  return <Card className="transition-colors duration-fast hover:border-strong motion-reduce:transition-none">
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-3">{metadata}</div>
      <BlockHeading>{title}</BlockHeading>
      {excerpt && <p data-prose="" className="max-w-measure line-clamp-2 break-words text-ui text-text-2">{excerpt}</p>}
      {metrics && <div className="flex flex-wrap items-center gap-3 text-caption text-text-3">{metrics}</div>}
    </div>
  </Card>;
}

/**
 * Anatomy: compact evidence cards with a source eyebrow, prominent title and two-line excerpt.
 * Variants: complete list or overview slice supplied by its caller.
 * States: retained rows may report a refresh without changing their identity.
 * Hit area: shared title Button opens the selected record.
 * Keyboard: native buttons without clickable row containers.
 * Long content: titles wrap; two-line 14px excerpts preview the full text available in the reader.
 * Theme: shared Card surfaces, borders and text roles.
 * Responsive: one column with wrapping metadata.
 * Verification: EvidenceZonePage.test.tsx covers mixed-kind identities and append/refresh behavior.
 */
export function ExternalEvidenceZoneCards({ cards, onCard, busy = false }: { cards: EvidenceZoneCard[]; onCard(card: EvidenceZoneCard): void; busy?: boolean }) {
  return <div aria-busy={busy || undefined}><List className="space-y-3">{cards.map(card => <li key={externalEvidenceCardKey(card)}>
    <EvidenceCardFrame metadata={<>
          <span className="inline-flex items-center gap-1.5"><FileText size={16} aria-hidden="true" className="text-accent" />{card.kind === "knowledge" ? "证据卡片" : "学术证据"}</span>
          {card.source && <span className="min-w-0 break-words">{card.source}</span>}
          {formatDate(card.publishedAt) && <time dateTime={card.publishedAt}>{formatDate(card.publishedAt)}</time>}
        </>} title={
          <Button variant="text" className="h-auto min-h-sm w-full items-start justify-between gap-3 whitespace-normal px-0 py-0 text-left text-body font-semibold leading-6 text-text hover:bg-transparent hover:text-accent active:bg-transparent" onClick={() => onCard(card)}>
            <span className="min-w-0 break-words">{card.title}</span>
            <ChevronRight size={16} aria-hidden="true" className="mt-1 shrink-0 text-text-3" />
          </Button>
        } excerpt={card.summary} metrics={(card.score !== null || card.commentCount !== null) && <>
          {card.score !== null && <span>评分 {card.score}</span>}
          {card.commentCount !== null && <span>{card.commentCount} 条讨论</span>}
        </>} />
  </li>)}</List></div>;
}
