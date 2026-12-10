import { InlineAlert } from "./InlineAlert";
import "./dataTable.css";
import { Freshness } from "./Freshness";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { ScrollRegion } from "@/components/ui/ScrollRegion";

/**
 * Component: DataTable; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: scrollable labelled table or local loading/empty/error state.
 * Variants: numeric, ranked and sticky row-header columns.
 * States: first loading/empty/error are distinct; refresh retains supplied rows with status or recovery.
 * Hit area: native row actions supplied by callers.
 * Keyboard: focusable ScrollRegion and native controls.
 * Long content: local horizontal scrolling preserves row names.
 * Theme: semantic surface and border roles.
 * Responsive: overflow stays inside the table.
 * Verification: DataPrimitives and DataRecovery behavioral tests; rendered overflow remains a browser check.
 */
/**
 * The data page's table: a sticky header, numbers right-aligned in tabular
 * figures, one row optionally marked as ours, and inline bars where a number
 * wants a length (appendix E §4.1: a ranking is a table with bars, never a
 * pie and never a chart library).
 *
 * **Sideways, the row's name stays.** Below its `minWidth` the table scrolls in
 * its own box, and the first column — when it is the row header — is frozen at
 * the left edge, so a number is never read without the name of its row
 * (DESIGN.md, 2026-10-07 audit B-03). The box is a labelled region that takes
 * keyboard focus (`ScrollRegion`), so a reader without a pointer can move it too. A frozen cell
 * must paint over what scrolls under it, so the table keeps its borders on the
 * cells (`border-separate`: a collapsed border stays behind when a cell moves)
 * and says what ground it sits on (`ground`).
 *
 * **A column nothing fills is not drawn.** The source table shipped with three
 * of seven columns reading 「—」 in every row, which is the cheapest thing a
 * dashboard can look like; a column says how to recognise its own emptiness
 * (`isEmpty`) and the table drops it when every row agrees. A column with no
 * `isEmpty` is always drawn — a column can only disappear when its author
 * said what empty means.
 *
 * **A row that opens a record** (`onRowOpen`, R19): pressing anywhere on it opens what it is a row of — a patient's record, a design's
 * run — and it says so with the pointer and a hover ground, like a `ListRow`. The keyboard's way in is a control of the caller's own
 * in the row's first cell (the id as a button), because a row is not a tab stop; a press that lands on a control inside the row
 * does that control's work and not the row's.
 *
 * Four states, like every list on this product: skeleton, empty sentence,
 * error with 重试, content.
 */

export interface DataColumn<T> {
  key: string;
  header: ReactNode;
  /** Numbers go right; everything else left. */
  align?: "left" | "right";
  /** The first column is usually the row's own header. */
  rowHeader?: boolean;
  /** A width class from the scale (`w-24`, `w-40`). */
  width?: string;
  cell: (row: T) => ReactNode;
  /** True when this row has nothing here; a column empty in every row is dropped. */
  isEmpty?: (row: T) => boolean;
}

/** The columns that survive: one a reader would only ever see as 「—」 is gone. */
export function drawnColumns<T>(columns: ReadonlyArray<DataColumn<T>>, rows: readonly T[]): Array<DataColumn<T>> {
  return columns.filter((column) => !column.isEmpty || rows.length === 0 || rows.some((row) => !column.isEmpty!(row)));
}

export function DataTable<T>({
  label,
  columns,
  rows,
  rowKey,
  highlight,
  rowAttrs,
  onRowOpen,
  state = "content",
  emptyText,
  errorMessage,
  onRetry,
  lastSuccessAt,
  footnote,
  minWidth = "min-w-[36rem]",
  ground = "bg",
  className,
}: {
  /** The table's accessible name. */
  label: string;
  columns: ReadonlyArray<DataColumn<T>>;
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** The row that is ours: the accent ground and the accent rule. */
  highlight?: (row: T) => boolean;
  /** `data-` attributes a walk or a test reads off the row. */
  rowAttrs?: (row: T) => Record<string, string>;
  /** Opens the row's record. The row takes the press; the caller puts the keyboard's control in its first cell. */
  onRowOpen?: (row: T) => void;
  state?: "content" | "loading" | "empty" | "error";
  emptyText?: string;
  errorMessage?: string;
  onRetry?: () => void;
  /** Time of the retained successful read; unknown is explicit after a refresh failure. */
  lastSuccessAt?: string | null;
  /** The denominator, said once for the whole table. */
  footnote?: ReactNode;
  /** The width below which the table scrolls sideways instead of crushing. */
  minWidth?: string;
  /**
   * The ground the table is drawn on: the page (`bg`, the default) or a card
   * (`surface`). The frozen column and the header paint it, so they cover what
   * scrolls under them instead of showing it through.
   */
  ground?: "bg" | "surface";
  className?: string;
}) {
  if (state === "loading" && rows.length === 0) {
    return (
      <div aria-hidden="true" className={cn("animate-pulse", className)}>
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex items-center gap-4 border-b border-faint py-3">
            <div className="h-3.5 w-1/4 rounded bg-surface-2" />
            <div className="h-3.5 w-1/6 rounded bg-surface-2" />
          </div>
        ))}
      </div>
    );
  }
  if (state === "error" && rows.length === 0) {
    return <InlineAlert className={className} onRetry={onRetry}>{errorMessage ?? "暂时无法读取，请稍后重试。"}</InlineAlert>;
  }
  if (state === "empty" || rows.length === 0) {
    return <p className={cn("py-6 text-ui text-text-3", className)}>{emptyText ?? "还没有可以看的数据。"}</p>;
  }
  const drawn = drawnColumns(columns, rows);
  const groundClass = ground === "surface" ? "bg-surface" : "bg-bg";
  return (
    <div className={className} aria-busy={state === "loading" || undefined}>
      {state === "error" && <Freshness at={lastSuccessAt ?? null} error={errorMessage ?? "刷新失败，已保留上次结果。"} onRetry={onRetry} />}
      {state === "loading" && <p role="status" className="py-2 text-caption text-text-2">正在更新，已保留上次结果</p>}
      <ScrollRegion label={label}>
        <table className={cn("w-full border-separate border-spacing-0", minWidth)}>
          <caption className="sr-only">{label}</caption>
          <thead>
            <tr>
              {drawn.map((column, index) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(
                    "sticky top-0 border-b border-border px-2 pb-2 pt-1 text-caption font-normal text-text-3",
                    groundClass,
                    // The corner is above the headers that slide under it.
                    frozenAt(column, index) ? "left-0 z-sticky" : "z-page",
                    column.align === "right" ? "text-right" : "text-left",
                    column.width,
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="data-table-rows">
            {rows.map((row) => {
              const ours = highlight?.(row) ?? false;
              return (
                // The row takes the mouse's press; the keyboard's way in is the caller's control in the first cell (see the header).
                // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
                <tr
                  key={rowKey(row)}
                  {...(rowAttrs?.(row) ?? {})}
                  data-row-ours={ours ? "" : undefined}
                  data-row-open={onRowOpen ? "" : undefined}
                  className={onRowOpen ? "cursor-pointer" : undefined}
                  onClick={onRowOpen
                    ? (event) => {
                      // A control inside the row (a link, the id's button, a menu) does its own work.
                      if ((event.target as Element).closest("a, button, input, select, textarea, label, summary, [role=button]")) return;
                      onRowOpen(row);
                    }
                    : undefined}
                >
                  {drawn.map((column, index) => {
                    const body = column.cell(row);
                    const shared = cn(
                      "border-b border-border px-2 py-2.5 align-middle text-ui text-text",
                      column.align === "right" ? "text-right tabular-nums" : "text-left",
                      (ours || onRowOpen) && !frozenAt(column, index) && "relative",
                    );
                    return column.rowHeader
                      ? (
                        <th
                          key={column.key}
                          scope="row"
                          className={cn(
                            shared,
                            "font-normal",
                            // Keep the frozen cell opaque even outside the rounded fill.
                            frozenAt(column, index) && cn("sticky left-0 z-page", groundClass),
                          )}
                        >
                          {body}
                        </th>
                      )
                      : <td key={column.key} className={shared}>{body}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
      {footnote != null && <p className="mt-2 text-caption text-text-3">{footnote}</p>}
    </div>
  );
}

/** The column that is frozen at the left edge: the row header, when it is also the first one drawn. */
function frozenAt<T>(column: DataColumn<T>, index: number): boolean {
  return index === 0 && column.rowHeader === true;
}

/**
 * A number's length inside a table row. `tone="own"` is the brand and
 * everything else is a neutral grey, which is the whole rule of a comparison
 * chart on this product: a reader must be able to find their own product
 * without reading a legend. The bar keeps its colours in a Windows contrast
 * theme (spec §10.9 rule 6): the theme drops fills, and a bar with no fill is
 * no bar.
 */
/**
 * Component: InlineBar; owner: H; rules: DS21, AT07/37.
 * Anatomy: labelled image track with one proportional fill; value text belongs beside it.
 * Variants: own, rival or quiet.
 * States: missing/nonfinite values or nonpositive max render a dash; visible width clamps to 2-100 percent.
 * Hit area: static graphic with no interaction target.
 * Keyboard: no focus stop; accessible image label supplies meaning.
 * Long content: graphic has no visible text; caller keeps precise value and units readable.
 * Theme: accent own, neutral rival/quiet; data colors explicitly preserved in forced colors.
 * Responsive: fluid full-width track with fixed two-unit height.
 * Verification: DataPrimitives.test.tsx; /__gallery visual coverage; AT reading remains manual.
 */
export function InlineBar({
  value,
  max,
  tone = "rival",
  label,
}: {
  value: number | null;
  max: number;
  tone?: "own" | "rival" | "quiet";
  /** The bar's accessible name; the number itself is printed beside it. */
  label: string;
}) {
  if (typeof value !== "number" || !Number.isFinite(value) || max <= 0) {
    return <span className="text-text-3">—</span>;
  }
  const width = `${Math.max(2, Math.min(100, (value / max) * 100))}%`;
  return (
    <span role="img" aria-label={label} data-bar-tone={tone} data-forced-colors="preserve" className="block h-2 w-full rounded-full bg-surface-2">
      <span
        className={cn("block h-2 rounded-full", tone === "own" ? "bg-accent" : tone === "rival" ? "bg-text-graphic" : "bg-border-control")}
        style={{ width }}
      />
    </span>
  );
}
