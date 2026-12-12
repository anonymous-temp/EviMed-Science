import type { ReactNode } from "react";
import { ChartCard } from "@/components/ui/ChartCard";
import { List, ListRow } from "@/components/ui/ListRow";
import { ShowMore, useShowMore } from "@/components/ui/ShowMore";
import { MarkGlyph } from "@/components/memory/map/MarkGlyph";
import { formatClock, formatDay } from "@/lib/format";
import { memoryExcerpt } from "@/lib/memoryText";
import { breath } from "@/components/memory/memoryNative";
import { changeGroups, type ChangeRow } from "./memoryOverviewModel";

/** How many rows the table opens with, and how many each 「显示更多」 adds. */
export const TABLE_FIRST = 12;

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** A day's heading in the list: 今天, 昨天, else 「10月24日 周五」. */
function dayHeading(day: string, today: string): string {
  if (day === today) return "今天";
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === yesterday.toISOString().slice(0, 10)) return "昨天";
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? "";
  return `${formatDay(day)} ${weekday}`.trim();
}

/**
 * 「最近变化」 (owner, 2026-11-30: rows that said only a short name across the whole width are no way to show content — organise it as an
 * activity list does): the changes the selection leaves, newest first, under the day they happened. A row is the memory, method or pack in ink —
 * the memory's own words where the page has them, and a topic's statements under its name — then, in columns down the list, what happened, where
 * it sits and when. A press opens its drawer; documents added on one day are one row that leaves for the knowledge base (↗). With 「只看需要看一眼」
 * on it is 「需要看一眼」 and each row says why. The chart of the same changes stands between the heading and the rows (`chart`).
 *
 * It shares the chart's selection: a range, a week, a topic and the search narrow both, and the rows are what a screen reader gets of the chart.
 *
 * Anatomy: heading with the count, the chart, day groups of rows (glyph, text, kind, place, time), continuation control.
 * Variants: all changes by day, or the subset that needs a look (one group, the reason under each row).
 * States: the caller supplies the actual rows and handles empty or failed reads.
 * Hit area: shared ListRow targets and ShowMore control.
 * Keyboard: row actions and continuation keep their native focus behavior.
 * Long content: a row's text is clamped to two lines and the full item opens from the row.
 * Theme: page surface and semantic text roles.
 * Responsive: the kind, place and time move into the line under the text below `sm`.
 * Verification: ChangesTable and MemoryOverviewPage tests; the rendered overview.
 */
export function ChangesTable({ title, rows, label, chart, today, bento = false, onOpen }: {
  title: string;
  rows: readonly ChangeRow[];
  label: string;
  /** The changes as a chart, between the heading and the rows: one section, one heading (owner, 2026-11-30). */
  chart?: ReactNode;
  /** The researcher's today (YYYY-MM-DD), for 今天 and 昨天. */
  today: string;
  /** When paired beside the observatory on wide screens, stack row metadata cleanly under the title and scroll inside the card. */
  bento?: boolean;
  onOpen: (target: Exclude<ChangeRow["target"], { kind: "files" }>) => void;
}) {
  const { visible, remaining, more } = useShowMore(rows, { first: TABLE_FIRST, step: 12, resetKey: `${label}|${rows.length}|${rows[0]?.key ?? ""}` });
  return (
    <ChartCard
      title={title}
      meta={rows.length}
      className={bento ? "memory-changes-card memory-changes-bento" : "memory-changes-card"}
    >
      {chart && <div className="mb-3 shrink-0">{chart}</div>}
      <div className={bento ? "memory-changes-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5" : undefined}>
        <List label={label}>
          {changeGroups(visible).flatMap((group) => [
            ...(group.day ? [
              // The day's heading, inside the one list so a reader of the list hears every change in order, and a sighted reader sees where a day begins.
              <li key={`day:${group.day}`} data-memory-day="" role="presentation" className="mt-5 border-b border-border px-2 pb-2 text-caption text-text-3 first:mt-0">{dayHeading(group.day, today)}</li>,
            ] : []),
            ...group.rows.map((row) => (
              <ListRow
                key={row.key}
                title={<span className="line-clamp-2 max-w-measure">{memoryExcerpt(breath(row.title), 160)}</span>}
                meta={row.excerpt || row.word ? (
                  <>
                    {row.excerpt && <span className="line-clamp-2 max-w-measure">{memoryExcerpt(breath(row.excerpt), 200)}</span>}
                    {/* On phones — and in the compact right Bento rail at xl — place kind, location and time cleanly below the text. */}
                    {row.word && (
                      <span className={bento ? "mt-0.5 block text-text-3 sm:hidden xl:block" : "block text-text-3 sm:hidden"}>
                        {[row.word, row.place, row.at ? formatClock(row.at) : ""].filter(Boolean).join(" · ")}
                      </span>
                    )}
                  </>
                ) : undefined}
                leading={<MarkGlyph node={{ type: "memory", subtype: null, state: row.state }} glyph={row.glyph} />}
                trailing={row.word ? (
                  <span className={bento ? "flex items-center gap-4 text-caption text-text-3 max-sm:hidden xl:hidden" : "flex items-center gap-4 text-caption text-text-3 max-sm:hidden"}>
                    <span className="w-8 text-text-2">{row.word}</span>
                    <span className="w-32 truncate text-right">{row.place}</span>
                    <span className="w-10 text-right tabular-nums">{row.at ? formatClock(row.at) : ""}</span>
                  </span>
                ) : undefined}
                titleProps={{ "data-overview-row": "" }}
                {...(row.target.kind === "files"
                  ? { to: "/app/files", leaves: true }
                  : { onOpen: () => onOpen(row.target as Exclude<ChangeRow["target"], { kind: "files" }>) })}
              />
            )),
          ])}
        </List>
        <ShowMore remaining={remaining} unit="条" onMore={more} />
      </div>
    </ChartCard>
  );
}
