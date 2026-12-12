import { Link, useLocation } from "react-router";
import { rememberFrontierPosition, useFrontierOrigin } from "./frontierReadingState";
import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/cn";
import type { FrontierItem } from "@/lib/frontierClient";
import { INLINE_ACTION, ago, titleOnlyAlert } from "./frontierText";

/** How far back the strip looks (plan 2026-09-23 §6.2: 近 48 小时). */
export const SAFETY_STRIP_HOURS = 48;

/** The safety alerts, still being read, unreadable, or read. */
export type SafetyAlerts = "loading" | "failed" | FrontierItem[];

/** The alerts of the strip's window, newest first. */
export function recentAlerts(items: readonly FrontierItem[], now = Date.now()): FrontierItem[] {
  const since = now - SAFETY_STRIP_HOURS * 3_600_000;
  return items
    .filter((item) => item.safetyAlert && Date.parse(item.timelineAt) >= since)
    .sort((a, b) => Date.parse(b.timelineAt) - Date.parse(a.timelineAt));
}

/**
 * An alert the strip carries for 精选 (owner, 2026-10-27): a title-only one (`titleOnlyAlert`) inside the strip's window. 精选's day groups
 * leave it out, so the same notice is not drawn twice; one older than the window stays a card, because nothing else would show it.
 */
export function foldedIntoStrip(item: FrontierItem, now = Date.now()): boolean {
  return titleOnlyAlert(item) && recentAlerts([item], now).length > 0;
}

/** One alert's line: the title, then who issued it and when, in grey. */
function AlertLink({ item, onOpened, className }: { item: FrontierItem; onOpened: (item: FrontierItem) => void; className?: string }) {
  const when = ago(item.timelineAt);
  const origin = useFrontierOrigin();
  const location = useLocation();
  return (
    <Link to={`/app/frontier/items/${encodeURIComponent(item.id)}`} state={{ ...origin, evidenceFrom: { to: `${location.pathname}${location.search}`, label: "前沿动态" } }} onClick={() => { rememberFrontierPosition(); onOpened(item); }} className={cn("flex h-control min-w-0 flex-1 items-center rounded text-ui text-text hover:underline", className)}>
      <span className="truncate">
        {item.title}
        <span className="text-caption text-text-3"> · {item.source.name}{when && ` · ${when}`}</span>
      </span>
    </Link>
  );
}

/**
 * Component: SafetyStrip; owner: H; rules: DS12.
 * Anatomy: Borderless softly tinted notice, safety icon and labelled count, newest title and optional disclosure.
 * Variants: Current alerts or a retryable read failure; no placeholder for an empty window.
 * States: Loading, failed, collapsed and expanded alert list.
 * Hit area: Native article links and disclosure/retry buttons retain the shared control height.
 * Keyboard: Native links and buttons; the disclosure announces expansion.
 * Long content: The newest title truncates within its link; the addressed reader retains the full notice.
 * Theme: Shared danger-soft surface with danger-strong confined to the icon and safety label.
 * Responsive: One compact desktop line; below sm the newest title gets its own full-width line.
 * Verification: FrontierPage.test.tsx; the composed feed supplies browser geometry evidence.
 *
 * 安全警示, at the top of 精选 whenever there is one from the last 48 hours —
 * at every width, where the old rail fell below the feed on a laptop (plan
 * 2026-09-23 §6.2; research B §8 #32). One compact notice: how many, the
 * newest, who issued it and when. 「全部」 opens the rest in place. It does
 * not follow the filters: an official safety notice is here whatever the
 * reader narrowed the feed to.
 *
 * Nothing in the window, nothing on the page. A list that could not be read
 * says so, because a strip that is simply absent would read as 「没有」 — the
 * one fact a pharmacist came to check.
 */
export function SafetyStrip({ alerts, onRetry, onOpened, compact = false }: {
  alerts: SafetyAlerts;
  onRetry: () => void;
  onOpened: (item: FrontierItem) => void;
  /** The sticky header's condensed entry; the same notices open in a bounded popover. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (alerts === "loading") return null;
  if (compact && alerts === "failed") return <button type="button" onClick={onRetry} className="inline-flex h-control items-center gap-2 whitespace-nowrap rounded-full bg-danger-soft px-3 text-ui text-danger-strong" aria-label="安全警示暂不可用，重试">
    <ShieldAlert size={16} aria-hidden="true" /><span className="hidden sm:inline">安全警示</span><span>重试</span>
  </button>;
  if (alerts === "failed") {
    return (
      <div role="alert" className="flex min-h-control items-center gap-3 rounded-card bg-danger-soft px-4 py-2 text-ui text-text">
        <ShieldAlert size={16} className="shrink-0 text-danger-strong" aria-hidden="true" />
        <span className="min-w-0 flex-1">无法读取安全警示</span>
        <button type="button" onClick={onRetry} className={cn(INLINE_ACTION, "px-1.5")}>重试</button>
      </div>
    );
  }
  if (alerts.length === 0) return null;
  if (compact) return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`安全警示 ${alerts.length}，查看全部`} className="group inline-flex h-control shrink-0 items-center gap-1.5 whitespace-nowrap rounded-card bg-danger-soft px-2.5 text-ui font-semibold leading-5 text-danger-strong transition-colors duration-fast hover:bg-surface-2 sm:gap-2 sm:px-3">
          <ShieldAlert size={16} aria-hidden="true" /><span className="hidden sm:inline">安全警示</span><span className="tabular-nums">{alerts.length}</span><ChevronDown size={16} aria-hidden="true" className="hidden transition-transform duration-fast group-data-[state=open]:rotate-180 motion-reduce:transition-none sm:block" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-frontier-safety-popover="" aria-label="安全警示列表" side="bottom" align="start" sideOffset={8} collisionPadding={12} className="z-popover w-[min(30rem,calc(100vw-1.5rem))] rounded-panel border border-border bg-surface p-4 shadow-e2 outline-none">
          <h2 className="mb-2 flex items-center gap-2 text-body font-semibold text-danger-strong"><ShieldAlert size={16} aria-hidden="true" />安全警示 <span className="tabular-nums">{alerts.length}</span></h2>
          <ul className="max-h-[min(20rem,60dvh)] space-y-1 overflow-y-auto overscroll-contain">
            {alerts.map(item => <li key={item.id}><AlertLink item={item} onOpened={onOpened} className="h-auto min-h-control px-2 py-2 hover:bg-surface-1 [&>span]:whitespace-normal [&>span]:overflow-visible [&>span]:text-clip" /></li>)}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
  const [first, ...rest] = alerts;
  return (
    <section aria-label="安全警示" data-frontier-safety-strip="" className="w-fit max-w-full rounded-panel px-3 py-1.5 sm:px-3.5 lg:max-w-[calc(100%-22rem)] xl:max-w-[calc(100%-24rem)]">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="frontier-safety-badge inline-flex h-tag shrink-0 items-center gap-1.5 rounded-full px-2.5 text-caption">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>安全警示 <span className="tabular-nums">{alerts.length}</span></span>
        </span>
        <AlertLink item={first} onOpened={onOpened} className="order-last basis-full sm:order-none sm:basis-auto" />
        {rest.length > 0 && (
          <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}
            className={cn(INLINE_ACTION, "group ml-auto gap-1 px-2 leading-5 text-danger-strong hover:bg-danger-soft")}>
            <span>{open ? "收起" : "全部"}</span>
            <ChevronDown size={16} aria-hidden="true" className="transition-transform duration-fast group-aria-expanded:rotate-180 motion-reduce:transition-none" />
          </button>
        )}
      </div>
      {open && (
        <ul aria-label="其余安全警示" className="mt-1.5 max-h-[min(16rem,30dvh)] overflow-y-auto overscroll-contain border-t border-faint pb-1 pt-1.5 sm:pl-2">
          {rest.map((item) => <li key={item.id} className="flex"><AlertLink item={item} onOpened={onOpened} /></li>)}
        </ul>
      )}
    </section>
  );
}
