import { rememberFrontierPosition, useFrontierOrigin } from "./frontierReadingState";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Copy, Sparkles } from "lucide-react";
import {
  fetchFrontierDaily,
  frontierErrorMessage,
  listFrontierDailies,
  type FrontierDaily,
  type FrontierDailySchedule,
  type FrontierDailySummary,
  type FrontierFollowedZone,
  type FrontierItem,
} from "@/lib/frontierClient";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/cn";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Menu } from "@/components/ui/Menu";
import type { ToolbarFilter } from "@/components/ui/Toolbar";
import { FrontierEditorialImage } from "./FrontierEditorialImage";
import { FrontierSourceAvatar } from "./FrontierSourceAvatar";
import { FrontierSkeleton } from "./FrontierSkeleton";
import { INLINE_ACTION, dailyMeta, dateClock, rankLabel, scheduleLabel, shortDate } from "./frontierText";
import { zonePath } from "./zoneLinks";
import { issuedStamp, sectionsBelow, topThings, type TopThing } from "./frontierRecord";

/** Maximum number of past issues in the weekly menu. */
const ARCHIVE_SHOWN = 14;
/** The archive is read this many issues at a time (the server's most): two months, and 「更早的日报」 reads the next page. */
const ARCHIVE_PAGE = 60;

/** The daily's archive and the issue on screen, read together. */
export interface DailyState {
  publication?: import("@/lib/frontierClient").FrontierPublication | null;
  /** null: the daily does not exist on this server yet. */
  index: FrontierDailySummary[] | null;
  issue: FrontierDaily | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
  /** The issue asked for (`?day=`); null for "the newest". Names the day an empty state is about. */
  day?: string | null;
  /** When the server publishes, from its own configuration; absent from a server that names none. */
  schedule?: FrontierDailySchedule | null;
  /** Older issues than the archive holds so far, when there may be some: the calendar's 「更早的日报」. */
  more?: { loading: boolean; load: () => void } | null;
}

/** The archive's issues of two reads, newest first, each day once. */
function mergeArchive(held: FrontierDailySummary[] | null, read: readonly FrontierDailySummary[]): FrontierDailySummary[] {
  const byDay = new Map((held ?? []).map((entry) => [entry.day, entry]));
  for (const entry of read) byDay.set(entry.day, entry);
  return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/**
 * The archive, then the issue asked for (`?day=`) or the newest one. The
 * archive answering 404 is the whole daily not existing yet, and the view says
 * so instead of failing.
 *
 * The archive is read sixty issues at a time and kept while the reader moves from issue to issue (a read of the first page again
 * adds to what is held and takes nothing away), so the months a reader opened with 「更早的日报」 stay open on the issue they chose.
 */
export function useFrontierDaily(day: string | null, enabled: boolean): DailyState {
  const [index, setIndex] = useState<FrontierDailySummary[] | null>(null);
  const [schedule, setSchedule] = useState<FrontierDailySchedule | null>(null);
  const [issue, setIssue] = useState<FrontierDaily | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [publication, setPublication] = useState<DailyState["publication"]>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [older, setOlder] = useState<"maybe" | "none" | "loading">("none");
  const paged = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setLoading(true);
    setError(null);
    (async () => {
      const archive = await listFrontierDailies(ARCHIVE_PAGE, day);
      const wanted = day ?? archive?.publication?.day ?? archive?.dailies[0]?.day ?? null;
      const found = wanted && archive !== null ? await fetchFrontierDaily(wanted) : null;
      return { archive, found };
    })().then(
      ({ archive, found }) => {
        if (!active) return;
        setIndex((held) => (archive ? mergeArchive(held, archive.dailies) : null));
        // Whether there may be older issues is known from the first page only; a page read again must not forget a page after it.
        if (!paged.current) setOlder(archive && archive.dailies.length >= ARCHIVE_PAGE ? "maybe" : "none");
        setSchedule(archive?.schedule ?? null);
        setIssue(found);
        setPublication(archive?.publication);
      },
      (caught: unknown) => { if (active) setError(frontierErrorMessage(caught)); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [day, enabled, attempt]);
  const loadOlder = () => {
    const last = index?.at(-1)?.day;
    if (!last || older !== "maybe") return;
    setOlder("loading");
    paged.current = true;
    listFrontierDailies(ARCHIVE_PAGE, null, last).then(
      (page) => {
        setIndex((held) => mergeArchive(held, page?.dailies ?? []));
        setOlder(page && page.dailies.length >= ARCHIVE_PAGE ? "maybe" : "none");
      },
      (caught: unknown) => { setOlder("maybe"); toast.error(frontierErrorMessage(caught)); },
    );
  };
  return {
    index, issue, loading, error, retry: () => setAttempt((value) => value + 1), day, schedule, publication,
    more: older === "none" ? null : { loading: older === "loading", load: loadOlder },
  };
}

/**
 * The issues on either side of this one: the server's, or — from a server
 * that does not name them — the archive's neighbours. A quiet day has no
 * issue, so these are the nearest issues, not the calendar's days.
 */
function neighbours(issue: FrontierDaily, index: readonly FrontierDailySummary[]): { previous: string | null; next: string | null } {
  const at = index.findIndex((entry) => entry.day === issue.day);
  return {
    previous: issue.previousDay ?? (at >= 0 ? index[at + 1]?.day ?? null : null),
    next: issue.nextDay ?? (at > 0 ? index[at - 1]?.day ?? null : null),
  };
}

/** 「分类」: the lane's heading to the top of the page, under the issue's header; the address does not change. */
function goToLane(id: string) {
  document.getElementById(`daily-${id}`)?.scrollIntoView({ block: "start" });
}

/** 「复制」: the issue exactly as the server composed it, for a department chat. */
async function copyMarkdown(markdown: string) {
  try {
    await navigator.clipboard.writeText(markdown);
    toast.success("已复制");
  } catch {
    toast.error("没有复制成功");
  }
}

/**
 * What an issue draws: its three things (a day's with enough to show; a week has none) and the lanes under them, which skip the items
 * already shown above — the lead is in no lane, and a lane that had nothing else is not drawn.
 */
function issueParts(issue: FrontierDaily, weekly: boolean) {
  const things = weekly ? null : topThings(issue);
  return { things, sections: sectionsBelow(issue, things) };
}

/** The lanes an issue draws, safety first, each with its count: what 「分类」 lists. */
function issueLanes(issue: FrontierDaily, weekly: boolean) {
  return [
    ...(issue.safety.length > 0 ? [{ id: "safety-alerts", title: "安全警示", count: issue.safety.length }] : []),
    ...issueParts(issue, weekly).sections.map((section) => ({ id: section.lane, title: section.laneLabel || "其他", count: section.items.length })),
  ];
}

/** A week's range, ending at the current day when it is a preview. */
function weekRange({ day, weekEnd, preview }: Pick<FrontierDailySummary, "day" | "weekEnd" | "preview">): string {
  const last = new Date(`${day}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + 6);
  const range = `${shortDate(day)}—${shortDate(weekEnd ?? last.toISOString().slice(0, 10))}`;
  return preview ? `本周预览 · ${range}` : range;
}

/** The issue's toolbar offers its sections and copy action. The weekly also lists past issues here. */
export function dailyControls(state: DailyState, { weekly = false, onDay }: { weekly?: boolean; onDay: (day: string) => void }): { filters: ToolbarFilter[]; actions: ReactNode } {
  const issue = state.issue;
  if (!issue || state.error || state.index === null) return { filters: [], actions: null };
  const lanes = issueLanes(issue, weekly);
  const archive = weekly ? state.index.slice(0, ARCHIVE_SHOWN) : [];
  return {
    filters: [
      ...(lanes.length >= 3 ? [{ kind: "select" as const, label: "分类", options: lanes.map((lane) => ({ value: lane.id, label: `${lane.title} ${lane.count}` })), value: null, onChange: (id: string | null) => { if (id) goToLane(id); } }] : []),
      ...(archive.length > 0 ? [{
        kind: "select" as const, label: "往期",
        options: archive.map((entry) => ({ value: entry.day, label: weekRange(entry) })),
        value: null, onChange: (day: string | null) => { if (day) onDay(day); },
      }] : []),
    ],
    actions: (
      <Button variant="text" size="sm" disabled={!issue.markdown} onClick={() => void copyMarkdown(issue.markdown)}>
        <Copy size={16} aria-hidden="true" />复制
      </Button>
    ),
  };
}

export interface DigestExpansion { ids: string[]; onExpand: (id: string) => void }

/**
 * Anatomy: Dated issue header, lead cards and numbered source rows.
 * Variants: Daily and weekly issues share supplied dates, sections and expansion controls.
 * States: Loading, failed, absent, unpublished and readable issues retain their existing recovery.
 * Hit area: Article titles, issue navigation and archive entries remain native links or buttons.
 * Keyboard: Semantic reading order follows the visual cards and preserves focus controls.
 * Long content: Titles wrap; summaries remain bounded and complete stories open in the reader.
 * Theme: Surface cards, a violet AI label and distinct safety notices.
 * Responsive: The header wraps on narrow screens.
 * Verification: DailyView and WeeklyView tests cover publication, navigation, copy and expansion.
 */
export function DailyIssue({ state, onDay, weekly = false, laneLimit, expansion }: { state: DailyState; onDay: (day: string) => void; weekly?: boolean; laneLimit?: number; expansion?: DigestExpansion }) {
  if (state.loading && !state.issue) return <FrontierSkeleton />;
  if (state.error) return <LoadError message={state.error} onRetry={state.retry} />;
  // Nothing to read here is not a dead end: the page's own feed is a link away (DESIGN.md rule 8).
  const toFeed = <Link to="/app/frontier" className={buttonClasses({ variant: "secondary" })}>看精选动态</Link>;
  if (state.index === null) return <EmptyState icon={CalendarDays} title={weekly ? "暂无周报" : "暂无日报"} action={toFeed} />;
  if (!state.issue) {
    // Only a durable publication outcome distinguishes an empty day from a failed issue. One sentence says which, once, and past
    // issues stay one tap away whenever there are any (R19, audit D C3: it was the same fact twice, and 「周三日报」 joined).
    const when = state.schedule ? scheduleLabel(state.schedule) : null;
    const asked = !weekly ? state.day ?? state.publication?.day ?? null : null;
    const outcome = !weekly ? state.publication?.state : null;
    const dateLabel = asked ? shortDate(asked, { year: true }) : "今日";
    let action = toFeed;
    if (weekly && state.index.length > 0) {
      action = (
        <Menu label="往期" items={state.index.slice(0, ARCHIVE_SHOWN).map((entry) => ({ label: weekRange(entry), checked: false, onSelect: () => onDay(entry.day) }))}>
          <Button variant="secondary">往期<ChevronDown size={16} aria-hidden="true" /></Button>
        </Menu>
      );
    }
    return (
      <EmptyState
        icon={CalendarDays}
        title={outcome === "failed" ? `${dateLabel}的日报生成失败。`
          : outcome === "empty" ? `${dateLabel}没有符合条件的内容，没有出刊。`
            : outcome === "pending" ? `${dateLabel}的日报尚未发布${when ? `，每天 ${when}发布` : ""}。`
              : weekly ? "暂无周报"
                : asked ? `${dateLabel}没有日报：当天没有符合条件的内容时不出刊。`
                  : when ? `今日日报 ${when}发布` : "今日日报尚未发布"}
        action={action}
      />
    );
  }
  const issue = state.issue;
  const cutoff = issue.preview ? dateClock(issue.windowEnd) : "";
  const issued = cutoff ? `截至 ${cutoff}` : issuedStamp(issue.generatedAt, issue.day);
  const meta = [dailyMeta(issue), issued].filter(Boolean).join(" · ");
  return (
    <article aria-labelledby="frontier-daily-title" className={issue.aiMinute ? "frontier-brief-overview" : undefined}>
      {weekly ? (
        <header className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 id="frontier-daily-title" className="text-section font-semibold leading-6 text-text">{weekRange(issue)}</h2>
          <span className="text-caption tabular-nums text-text-3">{meta}</span>
        </header>
      ) : (
        <header className="min-w-0">
          <h2 id="frontier-daily-title" className="sr-only">
            <time dateTime={issue.day}>{shortDate(issue.day, { year: true })}</time>
          </h2>
          {meta && <p className="text-caption tabular-nums text-text-3">{meta}</p>}
        </header>
      )}

      <IssueBody issue={issue} state={state} weekly={weekly} laneLimit={laneLimit} expansion={expansion} onDay={onDay} />
    </article>
  );
}

/** Rows of the safety lane a day shows before 「展开其余 N 条」. */
const DAILY_SAFETY_ROWS = 3;

/** What follows an issue's header: the AI minute, its three things (or its lead), the safety alerts, the lanes, the reader's own follows and the way to the issues beside it. */
function IssueBody({ issue, state, weekly, laneLimit, expansion, onDay }: { issue: FrontierDaily; state: DailyState; weekly: boolean; laneLimit?: number; expansion?: DigestExpansion; onDay: (day: string) => void }) {
  const origin = useFrontierOrigin();
  const { previous, next } = neighbours(issue, state.index ?? []);
  const leadText = issue.lead ? issue.lead.text ?? issue.lead.item.summary : null;
  // 先看三件事: the issue's lead and the two items its lanes score highest, each as a title and its 速读; the lanes below skip them. A week keeps
  // its headline and its lanes, and a day with fewer than three to show keeps its lead as it was.
  const { things, sections } = issueParts(issue, weekly);
  // 「AI 一分钟」 opens the issue (owner, 2026-10-27: the day in one paragraph first, then its three things); what follows it stands a
  // section's distance below, and the first section under the header a smaller one.
  const gap = issue.aiMinute ? "mt-6" : "mt-5";
  return (
    <>
      {issue.aiMinute && (
        <section aria-labelledby="daily-ai-minute" className="frontier-brief-minute mt-3 grid max-w-5xl items-start gap-1.5 rounded-panel border border-faint bg-surface px-4 py-3 sm:grid-cols-[max-content_minmax(0,1fr)] sm:gap-3">
          <h3 id="daily-ai-minute" className="inline-flex w-fit items-center gap-1.5 rounded-full bg-ai-soft px-2.5 py-1 text-ui font-semibold text-ai">
            <Sparkles size={16} aria-hidden="true" />AI 一分钟
          </h3>
          <p data-prose="" className="min-w-0 text-ui leading-relaxed text-text-2">{issue.aiMinute}</p>
        </section>
      )}

      {things && <TopThings things={things} className={gap} />}

      {!things && issue.lead && (
        <section aria-label="头条" data-frontier-glass-card="" className={cn(
          gap,
          "grid items-center gap-4 rounded-panel border border-faint bg-surface p-5 sm:grid-cols-3",
          !issue.lead.item.thumb && "max-w-4xl sm:grid-cols-1 sm:p-6",
        )}>
          <FrontierEditorialImage item={issue.lead.item} className="aspect-video" />
          <div className="min-w-0 only:col-span-full sm:col-span-2">
          {/* Feed and digest headlines share the same addressed reader. */}
          <h3 className="max-w-measure-body text-title font-semibold text-text"><ArticleLink item={issue.lead.item}>{issue.lead.item.title}</ArticleLink></h3>
          <p className="mt-2 flex items-center gap-2 text-caption text-text-3"><FrontierSourceAvatar source={issue.lead.item.source} />{issue.lead.item.source.name}</p>
          {(leadText || issue.lead.event) && (
            // The issue's own text (`data-prose`), as a row's summary is: content of the issue, not a sentence of the page's.
            <p data-prose="" className="mt-2.5 max-w-measure-body text-ui leading-relaxed text-text-2">
              {leadText}
              {issue.lead.event && (
                <Link state={origin} onClick={rememberFrontierPosition} to={`/app/frontier/events/${encodeURIComponent(issue.lead.event.id)}`} className={cn(INLINE_ACTION, "ml-1 px-1 align-middle text-accent")}>
                  事件页 ›
                </Link>
              )}
            </p>
          )}
          </div>
        </section>
      )}

      {/* A day shows the first three alerts and the rest behind 「展开其余 N 条」 (owner, 2026-10-27: a day of PMDA notices was a wall of
        * red); a week keeps its lane limit. */}
      {issue.safety.length > 0 && <DailySection key={`${issue.day}-safety-alerts`} expansion={expansion} expansionId={`digest:${weekly ? "week" : "day"}:${issue.day}:safety-alerts`} id="safety-alerts" title="安全警示" items={issue.safety} safety limit={laneLimit ?? DAILY_SAFETY_ROWS} />}
      {sections.map((section) => <DailySection key={`${issue.day}-${section.lane}`} expansion={expansion} expansionId={`digest:${weekly ? "week" : "day"}:${issue.day}:${section.lane}`} id={section.lane} title={section.laneLabel || "其他"} items={section.items} limit={laneLimit} />)}

      {issue.followedZones && issue.followedZones.length > 0 && <FollowedZones zones={issue.followedZones} weekly={weekly} />}

      {(previous || next) && (
        <nav aria-label={weekly ? "周报翻页" : "日报翻页"} className="mt-8 flex items-center justify-between gap-2">
          {previous ? <Button variant="text" size={weekly ? "md" : "lg"} onClick={() => onDay(previous)}>{weekly ? "‹ 前一期" : <><ChevronLeft size={16} aria-hidden="true" /><span className="text-left">上一期<time dateTime={previous} className="block text-caption text-text-3">{shortDate(previous)}</time></span></>}</Button> : <span />}
          {next ? <Button variant="text" size={weekly ? "md" : "lg"} onClick={() => onDay(next)}>{weekly ? "后一期 ›" : <><span className="text-right">下一期<time dateTime={next} className="block text-caption text-text-3">{shortDate(next)}</time></span><ChevronRight size={16} aria-hidden="true" /></>}</Button> : <span />}
        </nav>
      )}
    </>
  );
}

/**
 * 先看三件事: the three things an issue is read for first, each a title (which opens the addressed reader) and its 速读 sentence and
 * nothing more — not a lane row, whose source and 详情 would be the same item drawn twice: the lanes below skip these three — and, for
 * the lead, the way to its event after its sentence. Numbered like the lanes' rows, since the order is the issue's.
 */
function TopThings({ things, className }: { things: TopThing[]; className: string }) {
  const origin = useFrontierOrigin();
  return (
    <section aria-labelledby="daily-top-things" className={className}>
      <h3 id="daily-top-things" className="flex items-baseline gap-2">
        <span className="text-body font-semibold text-text">先看三件事</span>
      </h3>
      <ol aria-label="先看三件事" className="frontier-daily-highlights mt-3 grid items-stretch gap-4 lg:grid-cols-3">
        {things.map((thing, index) => (
          <li key={thing.item.id} data-frontier-glass-card="" className="flex min-w-0 flex-col overflow-hidden rounded-panel border border-faint bg-surface">
            <FrontierEditorialImage item={thing.item} className="frontier-highlight-cover aspect-[3/2] rounded-b-none" />
            <div className="frontier-highlight-copy flex flex-1 min-w-0 gap-3 p-4">
            <span className="mt-0.5 inline-flex h-6 w-7 shrink-0 items-center justify-center rounded-tag bg-accent-soft text-caption tabular-nums text-accent">{rankLabel(index + 1)}</span>
            <div className="min-w-0 flex-1">
              <p data-row-title data-prose="" className="break-words text-body font-semibold leading-6 text-title-ink"><ArticleLink item={thing.item}>{thing.item.title}</ArticleLink></p>
              {(thing.text || thing.event) && (
                <p data-prose="" className="mt-1.5 line-clamp-3 text-ui text-text-2">
                  {thing.text}
                  {thing.event && (
                    <Link state={origin} onClick={rememberFrontierPosition} to={`/app/frontier/events/${encodeURIComponent(thing.event.id)}`} className={cn(INLINE_ACTION, "ml-1 px-1 align-middle text-accent")}>
                      事件页 ›
                    </Link>
                  )}
                </p>
              )}
            </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * 「你关注的专区」: the key updates, in the issue's window, of the zones this reader owns or follows — a zone's title, which opens it, and
 * under it the items as an issue's rows (a day two a zone, a week three, each with the week's category in front). It is the reader's
 * alone — the issue above it reads the same to everyone — so it is a section of its own, not a lane.
 */
function FollowedZones({ zones, weekly }: { zones: FrontierFollowedZone[]; weekly: boolean }) {
  return (
    <section aria-labelledby="daily-followed-zones" className="mt-8">
      <h3 id="daily-followed-zones" className="text-body font-semibold text-text">你关注的专区</h3>
      {zones.map((zone) => (
        <div key={zone.zoneId} className="mt-2">
          <Link to={zonePath({ id: zone.zoneId, slug: zone.slug })} className={cn(INLINE_ACTION, "-ml-1 px-1 text-text-3 hover:text-accent")}>
            <span className="text-caption">{zone.zoneTitle}</span>
          </Link>
          <ul aria-label={zone.zoneTitle} className="mt-2 grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
            {zone.entries.map(({ item, categoryLabel }) => (
              <li key={item.id} className="min-w-0">
                <div data-frontier-glass-card="" className="flex h-full gap-3 rounded-panel border border-faint bg-surface p-4">
                  <FrontierEditorialImage item={item} className="frontier-list-thumbnail order-last shrink-0 self-start" />
                  <div className="min-w-0 flex-1">
                    {weekly && <p className="mb-1 text-caption text-text-3">{categoryLabel}</p>}
                    <p data-row-title data-prose="" className="break-words text-body font-semibold leading-6 text-title-ink"><ArticleLink item={item}>{item.title}</ArticleLink></p>
                    {item.summary && <p data-prose="" className="mt-1 line-clamp-2 max-w-measure text-ui text-text-2">{item.summary}</p>}
                    <p className="mt-2 flex items-center gap-2 text-caption text-text-3"><FrontierSourceAvatar source={item.source} /><span className="truncate">{item.source.name}</span></p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/**
 * One lane of the issue, or its safety alerts: a heading and its count, then numbered rows — all of
 * them, or the first `limit` and 「展开其余 N 条」, which opens the rest where it stands.
 */
function DailySection({ id, title, items, safety = false, limit, expansion, expansionId }: { id: string; title: string; items: FrontierItem[]; safety?: boolean; limit?: number; expansion?: DigestExpansion; expansionId: string }) {
  const [localAll, setAll] = useState(false);
  const all = expansion ? expansion.ids.includes(expansionId) : localAll;
  const shown = limit !== undefined && !all ? items.slice(0, limit) : items;
  const rest = items.length - shown.length;
  const rows = shown.map((item, index) => <DailyRow key={item.id} item={item} number={index + 1} safety={safety} />);
  return (
    <section aria-labelledby={`daily-${id}`} className="mt-8">
      <h3 id={`daily-${id}`} className="flex scroll-mt-24 items-baseline gap-2">
        <span className={cn("text-body font-semibold", safety ? "text-danger-strong" : "text-text")}>{title}</span>
        <span className="text-caption tabular-nums text-text-3">{items.length}</span>
      </h3>
      <ol aria-label={title} className={cn("mt-3 grid grid-cols-1 items-stretch lg:grid-cols-2", safety ? "gap-3" : "gap-4")}>
        {rows}
      </ol>
      {rest > 0 && <Button variant="text" size="sm" className="-ml-2 mt-1" onClick={() => expansion ? expansion.onExpand(expansionId) : setAll(true)}>展开其余 {rest} 条</Button>}
    </section>
  );
}

/**
 * A digest row keeps its source and opens the shared article reader. `summary` is the sentence under the title (the item's 速读 unless
 * the issue wrote another), `clamp` how many lines of it show, and `event` the lead's way to its event page.
 */
function DailyRow({ item, number, safety, summary = item.summary, clamp = "line-clamp-3", event = null }: {
  item: FrontierItem; number: number; safety: boolean; summary?: string | null; clamp?: string; event?: { id: string; title: string } | null;
}) {
  const origin = useFrontierOrigin();
  return (
    <li className="min-w-0">
      <div
        data-frontier-daily-safety={safety ? "" : undefined}
        data-frontier-glass-card={safety ? undefined : ""}
        className={cn("flex h-full min-w-0 gap-3 rounded-panel px-4 py-3.5", safety ? "bg-surface" : "border border-faint bg-surface sm:px-5")}
      >
        {!safety && <FrontierEditorialImage item={item} className="frontier-list-thumbnail order-last shrink-0 self-start" />}
        <span className={cn("w-5 shrink-0 text-caption leading-6 tabular-nums", safety ? "font-semibold text-danger-strong" : "text-text-3")}>{rankLabel(number)}</span>
        <div className="min-w-0 flex-1">
          <p data-row-title data-prose="" className="break-words text-body font-semibold leading-6 text-title-ink"><ArticleLink item={item}>{item.title}</ArticleLink></p>
          {!safety && summary && <p data-prose="" className={cn("mt-1.5 break-words text-ui text-text-2", clamp)}>{summary}</p>}
          <div className="mt-1.5 flex items-center gap-1.5 text-caption text-text-3">
            <FrontierSourceAvatar source={item.source} />
            <span className="min-w-0 truncate">{item.source.name}</span>
            {/* The feed card's own look for this action: a sized button here was the page's tenth kind of control. */}
            <ArticleLink item={item} className={cn(INLINE_ACTION, "px-1 text-accent")}>详情</ArticleLink>
            {event && (
              <Link state={origin} onClick={rememberFrontierPosition} to={`/app/frontier/events/${encodeURIComponent(event.id)}`} className={cn(INLINE_ACTION, "px-1 text-accent")}>
                事件页 ›
              </Link>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

function ArticleLink({ item, children, className = "hover:text-accent hover:underline" }: { item: FrontierItem; children: ReactNode; className?: string }) {
  const origin = useFrontierOrigin();
  const location = useLocation();
  return <Link to={`/app/frontier/items/${encodeURIComponent(item.id)}`} state={{ ...origin, evidenceFrom: { to: `${location.pathname}${location.search}`, label: "简报" } }} onClick={rememberFrontierPosition} className={className}>{children}</Link>;
}
