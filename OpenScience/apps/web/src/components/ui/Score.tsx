import { useEffect, useRef, useState, type FocusEvent, type MouseEvent, type PointerEvent } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Sparkles } from "lucide-react";
import { TOOLTIP_DELAYS } from "@evimed/design-tokens";
import { cn } from "@/lib/cn";

/**
 * A score as a small pill — its name small, a hairline, the number in tabular figures (AIHOT's `Score`, MIT) — and the parts it is
 * made of, as thin bars (前沿动态's 「AI 评分」, owner 2026-10-23: a lone grey 「● 84」 told a reader neither what it was nor what made it).
 *
 * Every tier keeps the violet AI identity: `high` on pale violet, `medium` and `low` on a neutral ground (`surface-3`, so it stands
 * on a hovered card). The printed number owns the score's meaning. With `parts` the pill opens them under it: on hover and on keyboard
 * focus (after the tooltip's delays, and the pointer may move onto it), and on a tap; Escape and a press outside close it. Without
 * parts it is a label and not a control.
 */
export type ScoreTier = "high" | "medium" | "low";

export interface ScorePart {
  key: string;
  label: string;
  value: number;
  max: number;
}

const TIER: Readonly<Record<ScoreTier, string>> = {
  // No tier is the accent's solid ground: that is a primary action's look (the walk reads `bg-accent` as one, 2026-10-23), and a
  // list of cards is not a row of buttons to press first.
  high: "bg-ai-soft text-ai",
  medium: "bg-surface-3 text-ai",
  low: "bg-surface-3 text-ai",
};

function PillFace({ label, value }: { label: string; value: number }) {
  return (
    <>
      <Sparkles size={16} aria-hidden="true" className="shrink-0" />
      <span className="text-meta">{label}</span>
      <span aria-hidden="true" className="h-2.5 w-px bg-current" />
      <span className="sr-only"> </span>
      <span className="text-ui font-semibold tabular-nums">{value}</span>
    </>
  );
}

const PILL = "inline-flex h-tag shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2";

/** The parts as one row each: the name, a thin bar of its share, and 「x/30」. */
/**
 * Component: ScoreBars; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Definition list of score parts with decorative share bars and printed values.
 * Variants: Caller part labels, values and maxima.
 * States: No loading/missing validation; caller owns numerical truth.
 * Hit area: No built-in action target; supplied child controls own their geometry.
 * Keyboard: No focus stop or key handler added; child controls keep native semantics.
 * Long content: Fixed-width labels/readouts; bars shrink within remaining width.
 * Theme: Violet AI bars on neutral tracks; semantic text and printed values.
 * Responsive: Rows flex within parent width.
 * Verification: Marks.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function ScoreBars({ parts, className }: { parts: readonly ScorePart[]; className?: string }) {
  return (
    <dl className={cn("space-y-1.5", className)}>
      {parts.map((part) => (
        <div key={part.key} className="flex items-center gap-2 text-caption">
          <dt className="w-16 shrink-0 text-text-2">{part.label}</dt>
          <dd className="flex min-w-0 flex-1 items-center gap-2">
            <span aria-hidden="true" className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-2">
              <span className="block h-full rounded-full bg-ai" style={{ width: `${Math.max(0, Math.min(100, (part.value / part.max) * 100))}%` }} />
            </span>
            <span className="w-10 shrink-0 text-right font-semibold tabular-nums text-ai">{part.value}/{part.max}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Component: ScorePill; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Decorative sparkle, label/value pill; optional portalled breakdown with ScoreBars and note.
 * Variants: high/medium/low; static without parts.
 * States: Local open state with delayed pointer transitions; interactive pills brighten on hover/focus without moving.
 * Hit area: h-tag button when parts exist; static span otherwise.
 * Keyboard: Focus/tap opens; Escape/outside closes through Radix; no auto focus.
 * Long content: Pill is nowrap; breakdown note retained.
 * Theme: Violet AI identity on soft/neutral tier surfaces; independent status is not inferred.
 * Responsive: Intrinsic pill; collision-aware fixed-width popover.
 * Verification: Marks.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function ScorePill({ label, value, tier, parts, note, className }: {
  /** The score's name (「AI 评分」), on the pill and in its accessible name. */
  label: string;
  value: number;
  tier: ScoreTier;
  /** What it is made of; without them the pill opens nothing. */
  parts?: readonly ScorePart[] | null;
  /** One line under the bars: what the score measures. */
  note?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const pointer = useRef<string>("");
  // A press focuses the pill before its click: the click decides, not the focus.
  const pressing = useRef(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const name = `${label} ${value}`;
  if (!parts?.length) {
    return <span data-score={tier} className={cn(PILL, TIER[tier], className)}><PillFace label={label} value={value} /></span>;
  }
  const schedule = (next: boolean, delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(next), delay);
  };
  const hover = (event: PointerEvent, next: boolean) => {
    pointer.current = event.pointerType;
    if (event.pointerType === "mouse" || event.pointerType === "pen") schedule(next, next ? TOOLTIP_DELAYS.show : TOOLTIP_DELAYS.hide);
  };
  const focus = (event: FocusEvent<HTMLButtonElement>) => {
    if (pressing.current) return;
    let keyboard = true;
    try { keyboard = event.currentTarget.matches(":focus-visible"); } catch { /* an engine without the selector: the keyboard's */ }
    if (keyboard) { window.clearTimeout(timer.current); setOpen(true); }
  };
  const press = (event: MouseEvent) => {
    pressing.current = false;
    // The press opened by the pointer resting on it keeps it open; a tap (or a second press) toggles it.
    if (open && (pointer.current === "mouse" || pointer.current === "pen")) event.preventDefault();
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`${name}，查看构成`}
          onPointerEnter={(event) => hover(event, true)}
          onPointerLeave={(event) => hover(event, false)}
          onPointerDown={(event) => { pointer.current = event.pointerType; pressing.current = true; }}
          onFocus={focus}
          onBlur={() => { window.clearTimeout(timer.current); setOpen(false); }}
          onClick={press}
          data-score={tier}
          className={cn(PILL, "relative z-sticky cursor-pointer outline-none transition-colors duration-fast hover:bg-ai-soft focus-visible:bg-ai-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus", TIER[tier], className)}
        >
          <PillFace label={label} value={value} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={`${label}构成`}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onPointerEnter={() => window.clearTimeout(timer.current)}
          onPointerLeave={(event) => hover(event, false)}
          className="z-popover w-64 rounded-card border border-border bg-surface p-3 shadow-e2 outline-none animate-menu-in"
        >
          <ScoreBars parts={parts} />
          {note && <p className="mt-2.5 border-t border-border pt-2 text-caption text-text-3">{note}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
