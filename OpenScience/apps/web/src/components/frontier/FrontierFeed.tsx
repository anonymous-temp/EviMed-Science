import { useEffect, useRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowUp, CalendarDays, Filter, ListFilter, Loader2, Newspaper, Search } from "lucide-react";
import type { FrontierItem } from "@/lib/frontierClient";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { Button, buttonClasses } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChips";
import type { ToolbarAction } from "@/components/ui/Toolbar";
import { cn } from "@/lib/cn";
import { useMasonryGrid } from "./useMasonryGrid";
import { FrontierSkeleton } from "./FrontierSkeleton";
import { dayHeading, feedDayKey, groupByDay } from "./frontierText";

/** A page of the feed as it is on screen, with the query it answers and when it was read. */
export interface Listing {
  key: string;
  items: FrontierItem[];
  nextCursor: string | null;
  version: string | null;
  loadedAt: number;
  /** A search whose words matched nothing: the items are the nearest by meaning. */
  related?: boolean;
}

/** 「有 N 条新的」 says 「N+」 from a full page on. */
export const FEED_PAGE_SIZE = 30;

/** Observe the page's own scroll viewport; a failed request waits for an explicit retry. */
function FeedPageEnd({ cursor, loading, paused, error, onMore }: {
  cursor: string;
  loading: boolean;
  paused: boolean;
  error: string | null;
  onMore: () => void;
}) {
  const marker = useRef<HTMLDivElement>(null);
  const request = useRef(onMore);
  useEffect(() => { request.current = onMore; }, [onMore]);
  useEffect(() => {
    const element = marker.current;
    if (!element || loading || paused || error || typeof IntersectionObserver === "undefined") return;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      if (!active || !entries.some(entry => entry.isIntersecting)) return;
      active = false;
      observer.disconnect();
      request.current();
    }, { root: element.closest("[data-page-scroll]"), rootMargin: "0px 0px 120px 0px" });
    observer.observe(element);
    return () => { active = false; observer.disconnect(); };
  }, [cursor, loading, paused, error]);

  return (
    <div ref={marker} data-frontier-page-end="" className="flex min-h-12 items-center justify-center gap-2 text-ui text-text-3">
      {error ? <div role="alert" className="flex flex-wrap items-center justify-center gap-3">
        <span>{error}</span><Button variant="text" size="sm" onClick={onMore}>重试</Button>
      </div> : loading ? <span role="status" className="inline-flex items-center gap-2">
        <Loader2 size={16} aria-hidden="true" className="motion-safe:animate-spin" />正在读取动态
      </span> : null}
    </div>
  );
}

export function DiscoveryGrid({ children, className, aligned = false, ...listProps }: ComponentPropsWithoutRef<"ul"> & { aligned?: boolean }) {
  const grid = useMasonryGrid<HTMLUListElement>(children, !aligned);
  return <ul {...listProps} ref={grid} className={cn("frontier-discovery-grid", aligned && "frontier-aligned-grid", className)}>{children}</ul>;
}

type RenderItem = (item: FrontierItem, grouped: boolean, layout?: "discovery" | "digest", featured?: boolean) => ReactNode;

/** Keep the dated feed in time order even when a later page contains a newer source date. */
function feedDays(items: FrontierItem[]) {
  const newestFirst = (a: FrontierItem, b: FrontierItem) => (Date.parse(b.timelineAt) || 0) - (Date.parse(a.timelineAt) || 0);
  return groupByDay([...items].sort(newestFirst));
}

/** Pick today's editorial lead by real clinical signals: practice-changing flag first, then highest AI score, keeping chronological order on ties. */
function pickLeadIndex(items: readonly FrontierItem[]): number {
  if (items.length <= 1) return 0;
  let bestIndex = 0;
  let bestRank = -1;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const score = item.score ?? -1;
    const rank = (item.practice ? 1000 : 0) + score;
    if (rank > bestRank) {
      bestRank = rank;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * Component: FeedList; owner: H; rules: DS12, DS22.
 * Anatomy: Day-grouped timeline or discovery cards, compact calendar headings, unread filter and pagination.
 * Variants: Day-grouped discovery cards, a chronological timeline and ungrouped search.
 * States: Loading, retained refresh failure, empty, new arrivals and incremental loading.
 * Hit area: Shared buttons and caller-owned article links.
 * Keyboard: Native controls; sticky dates respect the shell's measured chrome offset.
 * Long content: Article rendering belongs to the caller; date and count remain separate inline elements.
 * Theme: Opaque canvas under the heading, information-colored calendar and secondary counts.
 * Responsive: Date headings share the list width and keep the unread control reachable.
 * Verification: FrontierPage.test.tsx; browser composition and text reflow are checked with the complete feed.
 *
 * The feed itself (plan 2026-09-23 §6.2): its four states, 「有 N 条新的」, the
 * day groups and automatic next-page loading near the bottom. A day is headed by its date — 「今天 · 10月23日
 * 周四 · 11 条」 — and, once the whole day is on screen, how many items it holds
 * (the last day may continue on the next page, so its count waits); the heading
 * stays under the page's band while its day scrolls by. Search results are one
 * list in relevance or time order, so they are not cut into days, and each card
 * says its own date.
 *
 * The list is a stacking context of its own (`isolate`): a sticky heading rises
 * over the cards under it, and the band rises over both.
 *
 * 只看未读 is a toggle at the right end of the first day's heading (`unread`), as
 * AIHOT's timeline has it — not one more filter on the band (owner, 2026-10-25);
 * while it empties the list it stays above the empty state. A search's results
 * open with 「关注“<词>”」 (`followSearch`), which makes the words a topic follow.
 *
 * `omit` leaves an item out of the day groups (owner, 2026-10-27: 精选 gives a title-only safety alert to its strip); the heading's count
 * is of what is drawn. A search's results are not cut into days and keep every match.
 */
export function FeedList({
  view, q, filtered, empty, listing, error, fresh, firstRun, loadingMore, refreshing, moreError, renderItem,
  onRetry, onFresh, onMore, onAll, onClear, unread, followSearch, omit, layout = "list",
}: {
  view: "selected" | "all";
  /** Discovery cards keep the same date groups, queries and pagination. */
  layout?: "list" | "discovery";
  q: string;
  /** A filter or one narrowed follow is set: an empty list means it excluded everything. */
  filtered: boolean;
  /** What an empty list says when nothing excluded anything (the 关注 view: nothing new). */
  empty?: string;
  listing: Listing | null;
  error: string | null;
  fresh: number;
  firstRun: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  moreError: string | null;
  /** One card; `grouped` is whether it sits in a day group. */
  renderItem: RenderItem;
  onRetry: () => void;
  onFresh: () => void;
  onMore: () => void;
  onAll: () => void;
  /** Take the search and the filters away: the way on from a list they emptied. */
  onClear: () => void;
  /** 只看未读, on the first day's heading. */
  unread?: { pressed: boolean; onChange: (pressed: boolean) => void };
  /** A search's 「关注“<词>”」 (or 「已关注“<词>”」). */
  followSearch?: ToolbarAction | null;
  /** Items the day groups do not draw (not applied to a search's results). */
  omit?: (item: FrontierItem) => boolean;
}) {
  if (!listing) {
    return error ? <LoadError message={error} onRetry={onRetry} /> : <FrontierSkeleton layout={layout} />;
  }
  const drawn = q || !omit ? listing.items : listing.items.filter((item) => !omit(item));
  const days = q ? [] : feedDays(drawn);
  const last = listing.items.at(-1);
  const boundaryDay = last && feedDayKey(last.timelineAt);
  // An omitted (or empty) page with a cursor still has content to ask for.
  const leftToLoad = drawn.length === 0 && listing.nextCursor !== null;
  const promoteLead = view === "selected" && !q && !filtered && layout === "list" && !unread?.pressed;
  const unreadToggle = !q && unread && <FilterChip pressed={unread.pressed} icon={ListFilter}
    className={cn("h-8 gap-1.5 rounded-full px-3 leading-5 hover:bg-info-soft hover:text-info",
      unread.pressed ? "bg-info-soft text-info" : "frontier-filter-pill bg-surface")}
    onClick={() => unread.onChange(!unread.pressed)}>只看未读</FilterChip>;
  return (
    // A block of its own (the walk judges a control against the content of its block): 只看未读 above a list it emptied is the list's
    // control, not one standing under 精选's safety strip.
    <section id="frontier-list-top" className={cn("isolate space-y-10", layout === "discovery" && "frontier-discovery")}>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-ui text-text-2">
          <span>未能刷新</span>
          <Button variant="secondary" onClick={onRetry}>重试</Button>
        </div>
      )}
      {fresh > 0 && (
        <Button variant="secondary" className="w-full" onClick={onFresh}>
          <ArrowUp size={16} aria-hidden="true" />有 {fresh >= FEED_PAGE_SIZE ? `${fresh}+` : fresh} 条新的
        </Button>
      )}
      {drawn.length === 0 && unread?.pressed && unreadToggle}
      {drawn.length === 0 && !leftToLoad ? (
        // An empty list always says where to go from it (DESIGN.md rule 8): out of a search or a filter, to the full list, or to the zones.
        q ? <EmptyState icon={Search} title={`没有找到和“${q}”相关的动态`} action={<Button variant="secondary" onClick={onClear}>清除搜索</Button>} />
          : filtered ? <EmptyState icon={Filter} title="没有结果" action={<Button variant="secondary" onClick={onClear}>清除筛选</Button>} />
            : empty ? <EmptyState icon={Newspaper} title={empty} action={<Button variant="secondary" onClick={onAll}>看全部动态</Button>} />
              : firstRun || view === "all"
                ? <EmptyState icon={Newspaper} title="暂无内容" action={<Link to="/app/frontier?view=zones" className={buttonClasses({ variant: "secondary" })}>看证据专区</Link>} />
                : <EmptyState icon={Newspaper} title="暂无精选" action={<Button variant="secondary" onClick={onAll}>看全部</Button>} />
      ) : q ? (
        <section aria-label="搜索结果">
          {(listing.related || followSearch) && (
            <div className="mb-2 flex items-center gap-3">
              {listing.related && <p className="min-w-0 flex-1 text-ui text-text-3">没有找到包含“{q}”的动态，下面是意思相近的内容</p>}
              {followSearch && (
                <Button variant="text" size="sm" className="ml-auto shrink-0 text-accent" disabled={followSearch.disabled} onClick={followSearch.onClick}>
                  {followSearch.label}
                </Button>
              )}
            </div>
          )}
          {layout === "discovery" ? <DiscoveryGrid aligned>{listing.items.map((item) => renderItem(item, false))}</DiscoveryGrid>
            : <ul>{listing.items.map((item) => renderItem(item, false))}</ul>}
        </section>
      ) : days.map((group, index) => {
        const whole = !listing.nextCursor || (layout === "list" ? index < days.length - 1
          : boundaryDay && group.key !== "unknown" && group.key > boundaryDay);
        const dateId = `frontier-day-${layout}-${group.key}`;
        return (
          <section key={dateId} aria-labelledby={dateId} className={layout === "discovery" ? "frontier-discovery-day" : undefined}
            data-sequence-continues={layout === "discovery" && index < days.length - 1 ? "true" : undefined}>
            <div data-day-heading="" className={cn("sticky top-[var(--page-chrome-h,0px)] z-sticky -mx-3 flex min-h-14 flex-wrap items-center gap-2 bg-bg px-3 py-2.5 sm:-mx-4 sm:px-4", layout === "list" ? "mb-4" : "mb-2")}>
              <span aria-hidden="true" className={cn("flex size-6 shrink-0 items-center justify-center rounded-full bg-info-soft text-info", layout === "list" && "sm:ml-1")}><CalendarDays size={16} /></span>
              <h2 id={dateId} className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                <span className="text-ui font-semibold text-text">{dayHeading(group, false)}</span>
                {(whole || layout === "discovery") && <span aria-hidden={!whole || undefined} className={cn("text-caption tabular-nums text-text-3", layout === "discovery" && "h-5 w-16 shrink-0")}>{whole ? `· ${group.items.length} 条` : null}</span>}
              </h2>
              {index === 0 && unreadToggle}
            </div>
            {layout === "discovery" ? <DiscoveryGrid aligned aria-label="图文报道" className="frontier-photo-grid">{group.items.map(item => renderItem(item, true, "discovery"))}</DiscoveryGrid>
              : (() => {
                const ordered = (() => {
                  if (!promoteLead || index !== 0 || group.items.length <= 1) return group.items;
                  const leadIndex = pickLeadIndex(group.items);
                  if (leadIndex <= 0) return group.items;
                  return [group.items[leadIndex], ...group.items.slice(0, leadIndex), ...group.items.slice(leadIndex + 1)];
                })();
                return <ul className="frontier-timeline">{ordered.map((item, itemIndex) => renderItem(item, true, undefined, promoteLead && index === 0 && itemIndex === 0))}</ul>;
              })()}
          </section>
        );
      })}
      {listing.nextCursor && <FeedPageEnd key={listing.key} cursor={listing.nextCursor} loading={loadingMore} paused={refreshing || Boolean(error)} error={moreError} onMore={onMore} />}
    </section>
  );
}
