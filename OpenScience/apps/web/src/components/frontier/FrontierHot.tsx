import { rememberFrontierPosition, useFrontierOrigin } from "./frontierReadingState";
import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Link } from "react-router";
import { Award, ChevronDown, ChevronRight, Flame, Hash, Medal, Trophy } from "lucide-react";
import { cn } from "@/lib/cn";
import { useFrontierListTracking } from "@/lib/frontierTracking";
import {
  FRONTIER_HOT_WINDOWS, fetchFrontierTopics, listFrontierItems,
  type FrontierHotBoard, type FrontierHotEvent, type FrontierHotWindow, type FrontierItem, type FrontierTopicSummary, type FrontierWindow,
} from "@/lib/frontierClient";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { Button, buttonClasses } from "@/components/ui/Button";
import { List, ListRow } from "@/components/ui/ListRow";
import { Section } from "@/components/ui/Section";
import type { ToolbarFilter } from "@/components/ui/Toolbar";
import { Tag } from "@/components/ui/Tag";
import { Tooltip } from "@/components/ui/Tooltip";
import { FrontierSkeleton } from "./FrontierSkeleton";
import { Sparkline } from "./Sparkline";
import { ago, hotBoardStamp, hotRowMeta, rankChangeLabel, rankLabel } from "./frontierText";

const eventPath = (id: string) => `/app/frontier/events/${encodeURIComponent(id)}`;
/** A hot-event topic's own page (c2-leads 2026-10-25). */
export const topicPath = (id: string) => `/app/frontier/topics/${encodeURIComponent(id)}`;

/**
 * The active hot-event topics (contract §T), read once where they are shown: `null` while reading, a server without the route,
 * or a read that failed — each of which shows nothing, since a section of topics is never a promise the page has to keep.
 */
export function useFrontierTopics(): FrontierTopicSummary[] | null {
  const [topics, setTopics] = useState<FrontierTopicSummary[] | null>(null);
  useEffect(() => {
    let active = true;
    fetchFrontierTopics("active", 6).then((read) => { if (active) setTopics(read ?? []); }, () => { if (active) setTopics([]); });
    return () => { active = false; };
  }, []);
  return topics;
}

/**
 * 「热搜里的健康问题」, under 热榜's ranking (c2-leads 2026-10-25 as 「热点话题」 above it; owner, 2026-10-27: the ranking comes first
 * as 「医学热点」 and these follow it, named for what they are — the health questions that the public boards raised, not a second
 * ranking). Each card opens the question and carries its supplied context, field, report count and date.
 *
 * Anatomy: Named topic list, question links and supplied topic/source metadata.
 * Variants: Active topics only; empty input renders nothing.
 * States: The parent owns topic loading/failure and the records remain unchanged.
 * Hit area: Each question link spans its rounded row.
 * Keyboard: Native links with visible rounded focus and hover states.
 * Long content: Titles and context wrap to two lines on every viewport.
 * Theme: Solid surface rows and neutral category labels; no heat/quality claim.
 * Responsive: One reading order, with wrapping metadata at narrow widths.
 * Verification: FrontierHot.test.tsx and route tests; browser geometry is separate.
 */
export function HotTopics({ topics }: { topics: readonly FrontierTopicSummary[] }) {
  const origin = useFrontierOrigin();
  if (topics.length === 0) return null;
  return (
    <Section title="热搜里的健康问题" count={topics.length}>
      <ul aria-label="热搜里的健康问题" className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
        {topics.map((topic) => (
          <li key={topic.id} className="min-w-0">
            <div data-frontier-glass-card="" className="group relative flex h-full min-w-0 flex-col justify-between rounded-panel border border-faint bg-surface px-4 py-4 transition-colors duration-fast hover:border-border focus-within:border-border sm:px-5">
              <div>
                <Link state={origin} onClick={rememberFrontierPosition} to={topicPath(topic.id)} data-row-title className="flex min-h-control min-w-0 items-center rounded text-ui after:absolute after:inset-0 after:rounded-panel after:content-[''] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus">
                  <span data-prose="" className="line-clamp-2 min-w-0 break-words text-body font-semibold leading-6 text-title-ink group-hover:text-accent">{topic.title}</span>
                </Link>
                {topic.peg && <p data-prose="" className="mt-1.5 line-clamp-2 break-words text-ui text-text-2">{topic.peg.text}</p>}
              </div>
              <div className="mt-3 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-text-3">
                <Tag>{topic.domainLabel}</Tag>
                {topic.itemCount > 0 && <span className="tabular-nums">{topic.itemCount} 篇</span>}
                {topic.itemCount > 0 && topic.acceptedAt && <span aria-hidden="true">·</span>}
                {topic.acceptedAt && <span>{ago(topic.acceptedAt)}</span>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const WINDOW_OPTIONS = FRONTIER_HOT_WINDOWS.map((value) => ({ value, label: value === "current" ? "当前" : value === "week" ? "本周" : "本月" }));
const SELECTED_WINDOWS: Record<FrontierHotWindow, FrontierWindow> = { current: "3d", week: "7d", month: "30d" };
const PREVIEW_ROW = "group relative min-w-0 rounded-card px-2 py-3 transition-colors duration-fast hover:bg-surface-1 focus-within:bg-surface-1";
const PREVIEW_LINK = "flex min-h-control min-w-0 items-start gap-3 rounded text-ui after:absolute after:inset-0 after:rounded-card after:content-[''] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus";
const PREVIEW_RANK = "flex h-6 w-4 shrink-0 items-center justify-center text-caption tabular-nums text-text-3";
const PREVIEW_TITLE = "block min-w-0 break-words leading-6 text-text group-hover:text-accent";

/** Open the ranking from the heading, without a second link beside it. */
export function HotHeading({ onOpenAll }: { onOpenAll: () => void }) {
  return <button type="button" onClick={onOpenAll}
    className="frontier-hot-heading inline-flex min-h-control items-center gap-1 rounded text-body text-title-ink transition-colors duration-fast hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus motion-reduce:transition-none">
    <span className="sr-only">当前热点</span>
    <svg aria-hidden="true" viewBox="0 0 121 30" fill="currentColor" className="h-[1em] w-[4.033em] shrink-0">
      <g>
        <path d="M11.9.6h4v9h10.5v19.1H1.6v-3.6h20.8v-4.2H2.7v-3.5h19.7v-4.2H1.6V9.6h10.3z" />
        <path d="M2.4 2.3 5.7.7l4.2 6.2-3.4 1.8zM22.3.7l3.4 1.6-4.2 6.4-3.4-1.8z" />
      </g>
      <g transform="translate(31)">
        <path d="M5.1.6 8.5 0l2.7 5.3h5.3L19.2 0l3.7.8-2.4 4.5h6.2v3.5H1.3V5.3h6.2z" />
        <path fillRule="evenodd" d="M2.1 10.6h12.1v14.7c0 2.4-1.2 3.4-3.5 3.4H8v-3.4h1.8c.6 0 .9-.2.9-.9v-2.1H5.6v6.4H2.1zm3.5 3.1v1.6h5.1v-1.6zm0 4.2v1.6h5.1v-1.6zM16.3 11.2h3.5v12.5h-3.5zM22.2 10.4h3.6v14.5c0 2.7-1.3 3.8-4 3.8h-3.6v-3.5h2.9c.7 0 1.1-.3 1.1-1z" />
      </g>
      <g transform="translate(62)">
        <path d="M3.4.6h3.8v1.9h2v3.3h-2v4.4h2v3.4h-2v2.1c0 3.2-2.1 5.5-6 6.4v-3.8c1.5-.6 2.2-1.6 2.2-3.2v-1.5H1v-3.4h2.4V5.8H1V2.5h2.4z" />
        <path d="M13.4.6H17v1.9h7v13.2c0 1.8.6 2.7 2.5 3.1v3.4c-4.1-.6-6.1-2.8-6.1-6.4v-10H17v4.4h1.8v3.4H17v1.7c0 3.5-2.2 5.9-6.3 6.8v-3.8c1.8-.6 2.7-1.7 2.7-3.4v-1.3h-2.8v-3.4h2.8V5.8h-2.8V2.5h2.8z" />
        <path d="M3.7 23.1a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 1 1 0-5.2zM8.9 23.5c3.7 1.3 6.1 1.2 9.1.1 2.7-1 5.7-.9 8.4.3v4.1c-3.1-1.3-5.4-1.4-8.2-.4-3.1 1.1-6.1 1.3-9.3 0z" />
      </g>
      <g transform="translate(93)">
        <path fillRule="evenodd" d="M11.8.6h3.9v3.2h9.8v3.4h-9.8v2.5h8.4v11.4H3.9V9.7h7.9zM7.7 13v4.7h12.6V13z" />
        <path d="M4.8 22.2 8.2 23c-.7 2.2-1.8 4.2-3.1 5.7l-3.5-1.8c1.4-1.4 2.5-3.2 3.2-4.7zM10.1 22.9l3.5-.4 1 5.7-3.7.4zM16.1 22.8l3.4-.8 1.8 5.5-3.6 1.1zM22 22l3.1-1.3 2.8 5.7-3.5 1.7z" />
      </g>
    </svg>
    <ChevronRight size={16} aria-hidden="true" />
  </button>;
}

/** The selected feed's desktop companion: the first three events from the current ranking. */
export function HotPanel({ events, topics = [], onOpenAll }: { events: readonly FrontierHotEvent[]; topics?: readonly FrontierTopicSummary[]; onOpenAll: () => void }) {
  const origin = useFrontierOrigin();
  const content = useRef<HTMLElement>(null);
  useFrontierListTracking(content, [events, topics]);
  if (events.length === 0 && topics.length === 0) return null;
  const topThree = events.slice(0, 3);
  const maxHeat = Math.max(1, ...topThree.map((event) => event.heat ?? 0));
  return <section ref={content} aria-labelledby="frontier-hot-panel-title" data-frontier-hot-panel=""
    className="rounded-panel border border-faint bg-surface p-4">
    <h2 id="frontier-hot-panel-title" className="mb-2 border-b border-faint pb-2.5">
      <button type="button" onClick={onOpenAll}
        className="group flex min-h-sm w-full items-center justify-between gap-2 rounded text-left transition-colors duration-fast focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
        <span className="sr-only">{events.length ? "当前热点" : "热搜里的健康问题"}</span>
        <span aria-hidden="true" className="inline-flex items-center gap-1.5 text-ui font-semibold text-title-ink group-hover:text-accent">
          <Flame size={16} className="shrink-0 text-heat" />
          <span>{events.length ? "实时医学热点" : "热搜里的健康问题"}</span>
        </span>
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 text-caption text-accent">
          <span>完整热榜</span>
          <ChevronRight size={16} className="shrink-0" />
        </span>
      </button>
    </h2>
    {events.length > 0 && <List label="当前热点" ordered data-frontier-list="hot" className="space-y-1">
      {topThree.map((event) => {
        const ratio = event.heat !== null ? Math.max(16, Math.round((event.heat / maxHeat) * 100)) : 0;
        const badgeTone = event.rank === 1
          ? "bg-heat-soft text-heat"
          : event.rank === 2
            ? "bg-accent-soft text-accent"
            : "bg-favorite-soft text-favorite";
        return (
          <li key={event.id} className="group relative min-w-0 rounded-card px-2 py-2.5 transition-colors duration-fast hover:bg-surface-1 focus-within:bg-surface-1">
            <Link state={origin} onClick={rememberFrontierPosition} to={eventPath(event.id)} className={PREVIEW_LINK}>
              <span className={cn("mt-0.5 inline-flex h-5 w-6 shrink-0 items-center justify-center rounded-tag text-meta tabular-nums", badgeTone)}>
                {rankLabel(event.rank)}
              </span>
              <span className="min-w-0 flex-1">
                <span data-row-title data-prose="" className="line-clamp-2 block min-w-0 break-words text-ui font-semibold leading-snug text-title-ink group-hover:text-accent">
                  {event.title}
                </span>
                {event.heat !== null && (
                  <span className="mt-2 flex items-center gap-2">
                    <span aria-hidden="true" className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-2">
                      <span className="block h-full rounded-full bg-heat" style={{ width: `${ratio}%` }} />
                    </span>
                    <span className="shrink-0 text-caption tabular-nums text-heat">{event.heat} 热度</span>
                  </span>
                )}
              </span>
            </Link>
          </li>
        );
      })}
    </List>}
    {topics.length > 0 && <div className="mt-3">
      {events.length > 0 && <h3 className="mb-2 text-ui font-semibold text-title-ink">热搜里的健康问题</h3>}
      <ul aria-label="热搜里的健康问题" className="space-y-2">
        {topics.slice(0, 3).map((topic) => <li key={topic.id}>
          <Link state={origin} onClick={rememberFrontierPosition} to={topicPath(topic.id)} className="block rounded px-2 py-1 text-ui text-text-2 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
            {topic.title}
          </Link>
        </li>)}
      </ul>
    </div>}
  </section>;
}

/**
 * Component: HotPreview; owner: H; rules: DS12, DS22.
 * Anatomy: Sticky-bar trigger, optional popover, full-ranking action and rounded ranked rows.
 * States: Empty rankings and topic lists produce no trigger.
 * Hit area: Each title link stretches over its row; the ranking action uses the shared small Button.
 * Keyboard: Native links and button, with a visible whole-row focus outline.
 * Long content: Titles wrap in a bounded scrollable popover.
 * Theme: Surface and subtle hairline; flame, leading rank and labelled heat use the heat family.
 * Responsive: Icon-only trigger on phones and viewport-bounded popover at every width.
 * Verification: FrontierHot.test.tsx and composed feed checks.
 */
export function HotPreview({ events, onOpenAll }: { events: readonly FrontierHotEvent[]; onOpenAll: () => void }) {
  const origin = useFrontierOrigin();
  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  // c2-leads 2026-10-25: one active surge topic — a public event high on several boards at once — leads the card.
  const surge = (useFrontierTopics() ?? []).find((topic) => topic.surge) ?? null;
  const top = events.slice(0, surge ? 2 : 3);
  useFrontierListTracking(content, [open, events, surge]);
  if (top.length === 0 && !surge) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button variant="secondary" className="group ml-auto rounded-card bg-surface-1 px-3 text-text-2 hover:bg-heat-soft hover:text-heat data-[state=open]:bg-heat-soft data-[state=open]:text-heat max-sm:w-9 max-sm:px-0 max-sm:coarse:h-11 max-sm:coarse:w-11">
          <span className="inline-flex items-center justify-center gap-1.5 leading-5">
            <Flame size={16} aria-hidden="true" className="shrink-0 text-heat" />
            <span className="sr-only sm:not-sr-only">当前热点</span>
            <ChevronDown size={16} aria-hidden="true" className="hidden shrink-0 transition-transform duration-fast group-data-[state=open]:rotate-180 motion-reduce:transition-none sm:block" />
          </span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={content} aria-label="当前热点" data-frontier-hot-preview="" side="bottom" align="end" sideOffset={8} collisionPadding={12}
          className="z-popover max-h-[var(--radix-popover-content-available-height)] w-[min(27rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-panel border border-border bg-surface p-4 shadow-e2 outline-none">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-body font-semibold text-title-ink"><Flame size={16} className="text-heat" aria-hidden="true" />当前热点</h2>
            <Button variant="text" size="sm" onClick={() => { setOpen(false); onOpenAll(); }}>完整热榜 ›</Button>
          </div>
          <List label="当前热点" ordered data-frontier-list="hot" className="-mx-2 space-y-1">
            {/* A topic has no event rank; its label remains outside the stretched title link. */}
            {surge && (
              <li className={PREVIEW_ROW}>
                <Link state={origin} onClick={rememberFrontierPosition} to={topicPath(surge.id)} className={PREVIEW_LINK}>
                  <span aria-hidden="true" className={PREVIEW_RANK}><Hash size={16} /></span>
                  <span data-row-title data-prose="" className={PREVIEW_TITLE}>{surge.title}</span>
                </Link>
                <div className="ml-7 mt-1 flex flex-wrap items-center gap-2 text-caption text-text-3">
                  <Tag>话题</Tag>
                  {surge.itemCount > 0 && <span>{surge.itemCount} 篇相关内容</span>}
                </div>
              </li>
            )}
            {top.map((event) => {
              const change = rankChangeLabel(event.rankChange);
              return (
                <li key={event.id} className={PREVIEW_ROW}>
                  <Link state={origin} onClick={rememberFrontierPosition} to={eventPath(event.id)} className={PREVIEW_LINK}>
                    <span className={cn(PREVIEW_RANK, event.rank === 1 && "font-semibold text-heat")}>{event.rank}</span>
                    <span className="min-w-0 flex-1">
                      <span data-row-title data-prose="" className={PREVIEW_TITLE}>{event.title}</span>
                      {(event.heat !== null || event.sourceCount72h > 0 || change) && (
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption tabular-nums text-text-3">
                          {event.heat !== null && <span className="font-semibold text-heat">{event.heat} 热度</span>}
                          {event.sourceCount72h > 0 && <span>{event.sourceCount72h} 家机构报道</span>}
                          {change && <span className="text-text-2">{change}</span>}
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </List>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The hot view's ranking: still being read, unreadable, or read (`board: null` is a server without the route). */
export type HotState = { board: FrontierHotBoard | null; error: string | null } | null;

/**
 * 当前 · 本周 · 本月: the 热榜's time range, in the page's toolbar with when the ranking was taken beside it (small, grey).
 *
 * The chips appear once the server stamps its rankings (`board.takenAt`): a server without them answers every window with the
 * current list, and a chip that changed nothing would say something false. They stay while another window's ranking is read.
 */
export function hotWindowFilter({ window, board, onWindow }: {
  window: FrontierHotWindow;
  /** The ranking on screen, for the time it was taken. */
  board: FrontierHotBoard | null;
  onWindow: (window: FrontierHotWindow) => void;
}): ToolbarFilter {
  return {
    kind: "chips",
    label: "时间范围",
    options: WINDOW_OPTIONS,
    value: window,
    onChange: (next) => onWindow(next as FrontierHotWindow),
    note: board?.takenAt ? hotBoardStamp(board.window, board.takenAt) : undefined,
  };
}

/**
 * 热榜 (plan 2026-09-23 §6.2; research B §8 #1–#7): ten events, each with its
 * rank, an optional 「新」 or 「升温」, the title, how many institutions reported
 * it and whether the parties' own texts are among them, and the
 * supplied heat and trend next to the source facts. The time range chips live
 * in the page's view row (`HotWindowChips`); there is no 「热度怎么算」 any
 * more — the number is shown and the page does not explain the system.
 *
 * On the current list (owner, 2026-10-27: nobody could tell how 热点话题 related to the ranking under it) the ranking comes first,
 * under 「医学热点」 with its count, and 「热搜里的健康问题」 follow it. Sparse rankings also show recent selections for their window.
 *
 * Anatomy: Ranked cards with a headline, update and source facts beside a heat-and-trend column.
 * Variants: Current ranking with heat; weekly/monthly history with the supplied period facts.
 * States: Loading, failed read with retry, unavailable route, empty ranking and populated ranking.
 * Hit area: Each event link stretches across its rounded row; tags remain labels outside the link.
 * Keyboard: Native links and retry; focus marks the whole rounded row.
 * Long content: Three title lines preserve a readable headline; full titles remain available in tooltips.
 * Theme: Solid surfaces, red labelled heat and a gold third-place medal; no gradients or safety symbols.
 * Responsive: The ordered list packs cards into two columns on wide screens and one on phones.
 * Verification: FrontierHot.test.tsx; route integration and browser geometry are checked separately.
 */
export function HotBoard({ state, onRetry }: {
  state: HotState;
  onRetry: () => void;
}) {
  const board = state?.board ?? null;
  // 医学热点 and the health questions under it are the current list's: a week's or a month's ranking is a look back.
  const topics = useFrontierTopics();
  const current = !board || board.window === "current";
  const rows = board?.events.map((event) => <HotRow key={event.id} event={event} />);
  const ranking = board && rows?.length ? (
    <Section title={current ? "医学热点" : board.window === "week" ? "本周热榜" : "本月热榜"} count={rows.length}>
      <ol aria-label="热榜" className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
        {rows}
      </ol>
    </Section>
  ) : null;
  const body = !state ? <FrontierSkeleton />
    : state.error && !board ? <LoadError message={state.error} onRetry={onRetry} />
      : !board ? <EmptyState icon={Flame} title="热榜还在准备" reason="准备好后会出现在这里。" />
        : board.events.length === 0 ? <EmptyState icon={Flame} title="暂无热点" action={<div className="flex flex-wrap gap-2">
          <Link to="/app/frontier?view=all" className={buttonClasses({ variant: "secondary" })}>看全部动态</Link>
          {current && <Link to="/app/frontier?view=hot&window=week" className={buttonClasses({ variant: "secondary" })}>查看本周热榜</Link>}
        </div>} />
          : ranking;
  return (
    <div className="space-y-8">
      {body}
      {current && topics && <HotTopics topics={topics} />}
      {board && board.events.length < 2 && <RecentSelections key={board.window} board={board} />}
    </div>
  );
}

function RecentSelections({ board }: { board: FrontierHotBoard }) {
  const origin = useFrontierOrigin();
  const [items, setItems] = useState<FrontierItem[]>([]);
  const window = SELECTED_WINDOWS[board.window];
  useEffect(() => {
    let active = true;
    listFrontierItems({ view: "selected", window, limit: 12 }).then(
      (page) => { if (active && page.items.length) setItems(page.items); },
      () => undefined,
    );
    return () => { active = false; };
  }, [window]);

  const ranked = new Set(board.events.map((event) => event.id));
  const selections = items.filter((item) => !item.event || !ranked.has(item.event.id)).slice(0, 6);
  if (!selections.length) return null;
  return (
    <Section title="精选动态">
      <List label="精选动态" divided>
        {selections.map((item) => (
          <ListRow key={item.id} title={item.title} to={`/app/frontier/items/${encodeURIComponent(item.id)}`}
            state={origin} onOpen={rememberFrontierPosition} meta={`${item.source.name} · ${ago(item.timelineAt)}`} />
        ))}
      </List>
    </Section>
  );
}

/** A rank stays a printed number; medals emphasize the first three without implying clinical quality. */
function RankBadge({ rank }: { rank: number }) {
  const MedalIcon = rank === 1 ? Trophy : rank === 2 ? Medal : Award;
  return (
    <span className={cn(
      "inline-flex w-fit items-center gap-1 rounded px-1.5 py-0.5 tabular-nums",
      rank === 1 ? "bg-heat-soft text-heat" : rank === 2 ? "bg-surface-2 text-text-2" : rank === 3 ? "bg-favorite-soft text-favorite" : "bg-surface-1 text-text-3",
    )}>
      {rank <= 3 && <MedalIcon size={16} aria-hidden="true" />}
      <span className="text-ui font-semibold leading-4">{rankLabel(rank)}</span>
    </span>
  );
}

/** Trim leading null or zero-heat readings before an event's first real activity when at least two active readings remain. */
function activeTrendPoints(points: FrontierHotEvent["trend"]) {
  if (!points || points.length < 3) return points;
  const firstPositive = points.findIndex(pt => pt.heat !== null && pt.heat > 0);
  if (firstPositive <= 0) return points;
  const trimmed = points.slice(firstPositive);
  const realCount = trimmed.filter(pt => pt.heat !== null).length;
  return realCount >= 2 ? trimmed : points;
}

/**
 * Each event opens from its headline link, stretched across the row. The top three
 * current events may include a distinct update below the title. Each ranked card
 * places its source facts below the headline and its supplied heat and trend on the right.
 */
function HotRow({ event }: { event: FrontierHotEvent }) {
  const origin = useFrontierOrigin();
  const change = rankChangeLabel(event.rankChange);
  const metadata = hotRowMeta(event);
  return (
    <li className="min-w-0">
      <div data-frontier-hot-card="" data-rank={event.rank} className="group relative flex h-full min-w-0 flex-col justify-center rounded-panel border border-faint bg-surface px-4 py-4 transition-colors duration-fast hover:border-border focus-within:border-border sm:px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-caption text-text-3">
              <RankBadge rank={event.rank} />
              {change && change !== "新" && <span className="tabular-nums">{change}</span>}
              {event.badge && <Tag tone="neutral">{event.badge === "new" ? "新" : "升温"}</Tag>}
            </div>
            <div className="mt-1 flex min-w-0 items-start gap-2">
              <Tooltip content={event.title} kind="label" whenTruncated>
                <Link state={origin} onClick={rememberFrontierPosition} to={eventPath(event.id)} data-row-title className="flex min-h-control min-w-0 items-center rounded after:absolute after:inset-0 after:rounded-card after:content-[''] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus">
                  <span className="line-clamp-3 min-w-0 break-words text-body font-semibold leading-6 text-title-ink group-hover:text-accent">{event.title}</span>
                </Link>
              </Tooltip>
            </div>
            {event.rank <= 3 && !event.period && event.latest && event.latest !== event.title && (
              <p data-prose="" className="mt-1 line-clamp-2 break-words text-ui leading-relaxed text-text-2">{event.latest}</p>
            )}
            {metadata && <p className="mt-2 text-caption text-text-3">{metadata}</p>}
          </div>
          {event.heat !== null && (
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-faint pt-3 sm:w-36 sm:flex-col sm:items-end sm:gap-2 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
              <p className="flex items-baseline gap-1 text-heat">
                <Flame size={16} className="self-center" aria-hidden="true" />
                <span className="text-body font-semibold tabular-nums">{event.heat}</span>
                <span className="sr-only"> </span>
                <span className="text-caption">热度</span>
              </p>
              <Sparkline points={activeTrendPoints(event.trend)} width={120} height={40} className="text-heat" />
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/** Whether a query value names one of the hot rankings. */
export function isHotWindow(value: string | null): value is FrontierHotWindow {
  return FRONTIER_HOT_WINDOWS.includes(value as FrontierHotWindow);
}
