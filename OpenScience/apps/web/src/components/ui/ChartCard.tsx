import { useId, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { FilterSelect, type FilterOption } from "@/components/ui/FilterChips";
import { Button } from "@/components/ui/Button";
import { HeadingLevelScope, useBlockHeadingLevel } from "@/components/ui/Section";
import { cn } from "@/lib/cn";
import { SectionBoundary } from "./SectionBoundary";

/**
 * A chart and the sentence it proves (fusion plan §5.9: every chart's heading
 * is a conclusion — 「元宝对信尔美提及最多」 — and never 「图 1」).
 *
 * The card owns the four states a read can be in, so no chart has to invent
 * them: a skeleton the size of the plot, one sentence when there is nothing
 * to draw, an error with 重试, and the chart. **`empty` is a sentence, never
 * an empty frame**: a fixed-height box with no line in it is what made the
 * monitoring page look broken, and a chart with one reading draws that
 * reading rather than reporting itself as empty.
 *
 * `footnote` is where a block declares its denominator, once — 「按 4 个引擎、
 * 264 次有效回答计算」 — instead of repeating it in every cell.
 */

/** Settings for this chart alone; observation filters remain in the page toolbar. */
export interface ChartSelector {
  label: string;
  options: readonly FilterOption<string>[];
  value: string | null;
  onChange: (value: string | null) => void;
}

export type ChartCardState = "content" | "loading" | "empty" | "error";

/**
 * Component: ChartCard; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Heading, compact chart-local selectors, meta, wrapping legend, plot state and linked shared footnote.
 * Variants: content/loading/empty/error; explicit or contextual heading level.
 * States: Caller selects state; retry is optional; footnote appears only with content.
 * Hit area: Optional retry uses small secondary Button.
 * Keyboard: No focus stop or key handler added; child controls keep native semantics.
 * Long content: Heading and legend wrap; fixed skeleton height does not size actual chart.
 * Theme: Semantic surface, danger feedback and skeleton roles.
 * Responsive: min-w-0 content; child chart owns plot resizing.
 * Verification: ChartCard.test.tsx and DataPrimitives.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function ChartCard({
  title,
  level,
  meta,
  legend,
  selectors,
  footnote,
  state = "content",
  emptyText,
  errorMessage,
  onRetry,
  height,
  className,
  children,
}: {
  /** The conclusion this chart shows, as a sentence. */
  title: ReactNode;
  /** The heading level of the title; by default where the card stands (`useBlockHeadingLevel`): 2 at the page's level, 3 in a `Section`. */
  level?: 2 | 3 | 4 | 5 | 6;
  /** A count or a link at the heading's right end. */
  meta?: ReactNode;
  /** Compact chart-local metric or series settings, separate from the page observation scope. */
  selectors?: readonly ChartSelector[];
  /** The series legend, under the heading on a narrow screen and beside it otherwise. */
  legend?: ReactNode;
  /** The denominator and anything else true of every number in the card. */
  footnote?: ReactNode;
  state?: ChartCardState;
  /** The one sentence shown when there is nothing to draw. */
  emptyText?: string;
  errorMessage?: string;
  onRetry?: () => void;
  /** The plot's height in px, used by the skeleton and the empty state too. */
  height?: number;
  className?: string;
  children?: ReactNode;
}) {
  const footnoteId = useId();
  const showsFootnote = footnote != null && state === "content";
  const standing = useBlockHeadingLevel();
  const own = level ?? standing;
  const Heading = (`h${own}`) as "h2" | "h3" | "h4" | "h5" | "h6";
  return (
    <section aria-describedby={showsFootnote ? footnoteId : undefined} className={cn("flex min-w-0 flex-col rounded-card border border-border bg-surface p-4", className)}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <Heading className="min-w-0 text-section font-semibold text-text">{title}</Heading>
        {(selectors?.length || meta != null) && <div className="flex max-w-full flex-wrap items-center gap-2 text-caption tabular-nums text-text-3">
          {selectors?.map(selector => <FilterSelect key={selector.label} {...selector} />)}
          {meta != null && <span>{meta}</span>}
        </div>}
      </header>
      {legend != null && <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">{legend}</div>}
      <div className="mt-3 min-w-0 flex-1">
        {state === "loading" ? (
          <div aria-hidden="true" className="animate-pulse rounded bg-surface-1" style={{ height: height ?? 176 }} />
        ) : state === "error" ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded border border-danger bg-danger-soft px-3 py-2 text-ui text-danger-strong">
            <span className="min-w-0 flex-1 break-words">{errorMessage ?? "暂时无法读取，请稍后重试。"}</span>
            {onRetry && (
              <Button size="sm" variant="secondary" onClick={onRetry}>
                <RefreshCw size={16} aria-hidden="true" />重试
              </Button>
            )}
          </div>
        ) : state === "empty" ? (
          <p data-chart-empty="" className="py-6 text-ui text-text-3">{emptyText ?? "还没有可以画出来的测量。"}</p>
        ) : <HeadingLevelScope level={own}><SectionBoundary what="这张图">{children}</SectionBoundary></HeadingLevelScope>}
      </div>
      {showsFootnote && <p id={footnoteId} data-note="" className="mt-3 text-caption text-text-3">{footnote}</p>}
    </section>
  );
}

/**
 * One entry of a chart's legend: the mark in the series' own colour, then its
 * name. The colour is a CSS custom property from the data palette, so a rival
 * can never pick up the brand by accident — `LegendMark` takes the role, not
 * a colour. The mark's colour is the data, so it keeps it in a Windows
 * contrast theme (`data-forced-colors="preserve"`, spec §10.9 rule 6); the
 * name beside it takes the theme's colours like any text.
 */
/**
 * Component: LegendMark; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Decorative series mark beside readable legend text.
 * Variants: line, dash or band; caller supplies series color.
 * States: Static; series identity is data, not selection.
 * Hit area: No built-in action target; supplied child controls own their geometry.
 * Keyboard: No focus stop or key handler added; child controls keep native semantics.
 * Long content: Text is retained without truncation.
 * Theme: Data color is explicitly preserved in forced colors; text follows theme.
 * Responsive: Inline mark does not shrink; parent legend owns wrapping.
 * Verification: ChartCard.test.tsx and DataPrimitives.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function LegendMark({
  color,
  shape = "line",
  children,
  series,
}: {
  /** A `var(--chart-…)` reference from the data palette. */
  color: string;
  shape?: "line" | "dash" | "band";
  children: ReactNode;
  /** `own` or `rival-1…3` — what the walk and the tests read off the mark. */
  series?: string;
}) {
  return (
    <span data-legend-role={series} className="inline-flex items-center gap-1.5 text-caption text-text-2">
      <span
        aria-hidden="true"
        data-legend-mark={series}
        data-forced-colors="preserve"
        className={cn("inline-block shrink-0", shape === "band" ? "h-2.5 w-4 rounded-tag" : "h-0.5 w-4 rounded-full")}
        style={shape === "dash"
          ? { backgroundImage: `repeating-linear-gradient(90deg, ${color} 0 4px, transparent 4px 7px)` }
          : { background: color }}
      />
      {children}
    </span>
  );
}
