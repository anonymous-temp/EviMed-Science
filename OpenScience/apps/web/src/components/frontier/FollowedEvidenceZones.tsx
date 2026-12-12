import { Link } from "react-router";
import type { EvidenceCard } from "@/lib/evidenceZoneClient";
import type { ZoneSummary } from "@/lib/evidenceTopicClient";
import { zonePath } from "./zoneLinks";

/** How many zones the 关注 view previews before its owned and followed directory links. */
const SHOWN = 5;

/**
 * The first group of the 关注 feed, headed like the day groups below it (not a bordered block of its own above the feed's filters,
 * 2026-10-07): 「我的专区与关注的专区」 (2026-10-29, when a reader's typed follows became zones of their own), up to five of them
 * with the week's count of each, and the three latest cards of them. The view hands them over and draws this only when the reader
 * has a zone or follows one, so there is no 「还没有关注」 line here — nothing followed is the view's one empty state.
 * Anatomy: compact zone links with weekly counts and title-first evidence updates.
 * Variants: up to five zones and three cards; the card heading is absent without cards.
 * States: the parent owns loading, failure and empty presentation; this component renders supplied rows.
 * Hit area: each zone, evidence card and directory destination is an independent link.
 * Keyboard: native links preserve tab order and Enter activation.
 * Long content: titles wrap; evidence summaries keep two lines and open in full through their links.
 * Theme: White reading surfaces and faint boundaries group each destination.
 * Responsive: grids collapse to one column; headings and directory destinations wrap.
 * Verification: FollowedEvidenceZones.test.tsx covers limits, destinations, counts and absent cards.
 */
export function FollowedEvidenceZones({ zones, cards }: { zones: readonly ZoneSummary[]; cards: readonly EvidenceCard[] }) {
  const shownZones = zones.slice(0, SHOWN);
  const shownCards = cards.slice(0, 3);
  return (
    <section aria-label="我的专区与关注的专区">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-body font-semibold leading-6 text-text">我的专区与关注的专区</h2>
        <div className="flex flex-wrap gap-3">
          <Link to="/app/frontier?view=zones&scope=recommended" className="rounded text-ui text-accent hover:underline hover:underline-offset-4">证据专区</Link>
          <Link to="/app/frontier?view=zones&scope=mine" className="rounded text-ui text-accent hover:underline hover:underline-offset-4">我的关注</Link>
        </div>
      </div>
      <ul aria-label="我的专区与关注的专区" className="mt-3 grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
        {shownZones.map((zone) => (
          <li key={zone.id} className="min-w-0">
            <div data-frontier-glass-card="" className="group relative flex h-full min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-panel border border-faint bg-surface px-4 py-3.5 hover:border-border focus-within:border-border">
              <Link to={zonePath(zone)} className="min-w-0 break-words text-body font-semibold text-title-ink after:absolute after:inset-0 after:rounded-panel focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus group-hover:text-accent">{zone.title}</Link>
              <span className="shrink-0 text-caption tabular-nums text-text-3">{zone.lifecycle === "quiet" ? "近期没有更新" : `近 7 天 ${zone.counts.week} 条`}</span>
            </div>
          </li>
        ))}
      </ul>
      {shownCards.length > 0 && (
        <div>
          <h3 className="mt-6 text-body font-semibold text-text">最近证据更新</h3>
          <ul aria-label="最近证据更新" className="mt-3 grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
            {shownCards.map((card) => (
              <li key={card.id} className="min-w-0">
                <div data-frontier-glass-card="" className="group relative flex h-full min-w-0 flex-col rounded-panel border border-faint bg-surface px-4 py-3.5 hover:border-border focus-within:border-border">
                  <Link to={`/app/frontier/zones/${encodeURIComponent(card.zoneId)}/evidence/${encodeURIComponent(card.id)}`} className="block break-words text-body font-semibold text-title-ink after:absolute after:inset-0 after:rounded-panel focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus group-hover:text-accent">{card.content?.question || card.title}</Link>
                  {(card.summary || card.content?.answer) && <p className="mt-1.5 line-clamp-2 break-words text-ui leading-relaxed text-text-2">{card.summary || card.content?.answer}</p>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
