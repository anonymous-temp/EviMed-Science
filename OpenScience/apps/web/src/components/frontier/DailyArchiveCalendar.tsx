import * as Popover from "@radix-ui/react-popover";
import { CalendarDays, Check, ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/Button";
import { navItemClasses } from "@/components/ui/NavItem";
import { cn } from "@/lib/cn";
import type { FrontierDailySummary } from "@/lib/frontierClient";
import { archiveEntryName } from "./frontierRecord";
import { shortDate } from "./frontierText";

interface CalendarProps {
  index: FrontierDailySummary[];
  /** Only an issue that has actually been published may be selected. */
  current: string | null;
  /** An addressed day without an issue is displayed without claiming it was published. */
  initialDay?: string | null;
  onDay: (day: string) => void;
  more?: { loading: boolean; load: () => void } | null;
}

/**
 * Component: DailyArchiveCalendar; owner: Frontier; rules: DS12, DS21.
 * Anatomy: Current date trigger and vertically scrolling published issue list.
 * Variants: An open edition, or a requested day without an edition.
 * States: Current issue, available dates, loading and end of the archive.
 * Hit area: Full-width issue buttons and shared control heights.
 * Keyboard: Arrow keys move between issues, Home/End move to either end, Enter/Space select,
 * and Escape returns focus to the trigger.
 * Long content: Each issue shows its full date, weekday and supplied count.
 * Theme: Shared surface, accent, border, focus and shadow tokens.
 * Responsive: The popover fits the available screen and scrolls internally.
 * Verification: DailyArchiveCalendar.test.tsx covers dates, selection, keyboard, deep links and paging.
 */
export function DailyArchiveCalendar({ index, current, initialDay, onDay, more }: CalendarProps) {
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(true);
  const published = new Map<string, number | null>(index.map((entry) => [entry.day, entry.itemCount]));
  if (current && !published.has(current)) published.set(current, null);
  const newestFirst = [...published.keys()].filter((day) => shortDate(day) !== day).sort().reverse();
  if (!newestFirst.length) return null;
  const displayDay = current ?? initialDay;
  const date = displayDay && shortDate(displayDay, { year: true }) !== displayDay
    ? shortDate(displayDay, { year: true }) : null;
  const initial = current && newestFirst.includes(current) ? current
    : (initialDay && newestFirst.find((day) => day <= initialDay)) || newestFirst[0];

  return <Popover.Root open={open} onOpenChange={(next) => {
    if (next) {
      restoreFocus.current = true;
      setOpening((value) => value + 1);
    }
    setOpen(next);
  }}>
    <Popover.Trigger asChild>
      <button ref={trigger} type="button" aria-label={date ? `选择日期：${date}` : "选择日期"}
        className={navItemClasses({ variant: "page", className: "frontier-filter-pill w-auto shrink-0 whitespace-nowrap px-3.5 max-lg:min-h-11 data-[state=open]:bg-home-hover data-[state=open]:text-text" })}>
        <CalendarDays size={16} aria-hidden="true" className="text-text-3" />
        <span>{date ?? "选择日期"}</span>
        <ChevronDown size={16} aria-hidden="true" className="text-text-3" />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content aria-label="选择简报日期" side="bottom" align="end" sideOffset={6} collisionPadding={8}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>("[data-calendar-focus]")?.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onInteractOutside={(event) => { restoreFocus.current = !!trigger.current?.contains(event.target as Node); }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (restoreFocus.current) trigger.current?.focus({ preventScroll: true });
        }}
        className="z-popover flex w-80 max-w-[var(--radix-popover-content-available-width)] max-h-[min(24rem,var(--radix-popover-content-available-height))] flex-col overflow-hidden rounded-panel border border-home-edge bg-surface p-3 text-text shadow-e2 outline-none animate-menu-in motion-reduce:animate-none">
        <p className="px-2 pb-2 text-ui font-semibold">选择简报日期</p>
        <ArchiveList key={opening} newestFirst={newestFirst} published={published} initial={initial} current={current} more={more}
          choose={(day) => { setOpen(false); onDay(day); }} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

function revealActive(list: HTMLDivElement | null, button: HTMLButtonElement | null) {
  if (!button || !list) return;
  const bounds = list.getBoundingClientRect();
  const item = button.getBoundingClientRect();
  if (item.top < bounds.top || item.bottom > bounds.bottom) {
    list.scrollTop += item.top - bounds.top - (bounds.height - item.height) / 2;
  }
}

function ArchiveList({ newestFirst, published, initial, current, more, choose }: {
  newestFirst: string[];
  published: Map<string, number | null>;
  initial: string;
  current: string | null;
  more: CalendarProps["more"];
  choose: (day: string) => void;
}) {
  const [active, setActive] = useState(initial);
  const activeButton = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const beforeLoading = useRef<Set<string> | null>(null);

  useLayoutEffect(() => {
    activeButton.current?.focus({ preventScroll: true });
    revealActive(scroller.current, activeButton.current);
  }, [active]);

  // Popper can constrain the list after its first layout. Recheck the active
  // row once its scroll viewport changes, without moving focus or the page.
  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => revealActive(scroller.current, activeButton.current));
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  // Move to the first newly loaded issue, even when the load button disappears.
  useLayoutEffect(() => {
    if (!beforeLoading.current || more?.loading) return;
    const previous = beforeLoading.current;
    beforeLoading.current = null;
    const next = newestFirst.find((day) => !previous.has(day));
    if (next) setActive(next);
    else activeButton.current?.focus({ preventScroll: true });
  }, [newestFirst, more?.loading]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    const index = newestFirst.indexOf(day);
    let next: string | undefined;
    switch (event.key) {
      case "ArrowUp": next = newestFirst[index - 1]; break;
      case "ArrowDown": next = newestFirst[index + 1]; break;
      case "Home": next = newestFirst[0]; break;
      case "End": next = newestFirst.at(-1); break;
      default: return;
    }
    event.preventDefault();
    if (next) setActive(next);
  }

  return <div ref={scroller} className="min-h-0 overflow-y-auto overscroll-contain">
    <ul aria-label="往期日报" className="space-y-1">
      {newestFirst.map((day) => {
        const entries = published.get(day) ?? null;
        const selected = day === current;
        return <li key={day}>
          <button type="button" ref={day === active ? activeButton : undefined} tabIndex={day === active ? 0 : -1}
            data-calendar-focus={day === active ? "" : undefined} aria-current={selected ? "date" : undefined}
            aria-label={entries === null ? shortDate(day, { year: true }) : archiveEntryName({ day, itemCount: entries })}
            className={cn("flex min-h-11 w-full items-center gap-3 rounded-input px-3 text-left text-ui",
              selected ? "bg-accent-soft font-semibold text-accent" : "text-text hover:bg-home-hover")}
            onFocus={() => setActive(day)} onKeyDown={(event) => navigate(event, day)} onClick={() => choose(day)}>
            <time dateTime={day} className="min-w-0 flex-1">{shortDate(day, { year: true })}</time>
            {entries !== null && entries > 0 && <span aria-hidden="true" className="shrink-0 text-caption tabular-nums text-text-3">{entries} 条</span>}
            {selected && <Check size={16} aria-hidden="true" className="shrink-0" />}
          </button>
        </li>;
      })}
    </ul>
    {more && <div className="mt-2 border-t border-home-edge pt-2">
      <Button variant="text" size="sm" loading={more.loading} className="w-full" onClick={() => {
        beforeLoading.current = new Set(newestFirst);
        more.load();
      }}>更早的日报</Button>
    </div>}
  </div>;
}
