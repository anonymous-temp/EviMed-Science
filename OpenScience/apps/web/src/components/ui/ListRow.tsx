import type { HTMLAttributes, ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronDown, ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { cn } from "@/lib/cn";
import "./listRow.css";

/**
 * A list of like things — notices, memories, sources, schedules, projects —
 * as rows without a box (2026-09-23 plan §4). A card is for unlike content;
 * a list of six notifications drawn as six bordered cards with two buttons
 * each was the loudest thing on the inbox.
 *
 * By default a row opens with a click anywhere on it: its title is the link or button,
 * stretched over the row, so the whole row is one target and a keyboard user
 * still lands on a real control. Secondary actions — two quiet controls at
 * most — and a 「⋯」 `menu` are always visible.
 * Anything fixed-width goes in `leading` (an icon, a dot, a time column) so
 * every title in the list starts on one vertical line; variable-width
 * metadata goes under the title (`meta`) or at the end (`trailing`).
 *
 * The default whole-row opening says so (R13 V-10; the owner's 「点不进去」):
 *
 * - **Hover** is `surface-2` and **selected** (`selected`, a master/detail list's
 *   open item) is `accent-soft` with `aria-current`. Hover on the page ground
 *   (`surface-1`) was a step the eye could not see.
 * - **A trailing mark**, drawn by the row itself, in `text-3`, from what the row does:
 *   「›」 when it opens something (`to`, or `onOpen` without `expanded`: a drawer, a
 *   page, a conversation), 「⌄」 turned over while open when it expands in place
 *   (`onOpen` with `expanded` defined), 「↗」 when it leaves for an outside address
 *   (`href`, a new tab: a different arrow, because the reader does not stay) and for a route that leaves the section the list is in (`leaves`).
 *   A page does not draw its own arrow; `chevron={false}` is for an explicit title
 *   link or a row whose press is not an opening (a 「返回上级」 row).
 * - **`trailing` does not swallow the press.** Text, a time or a Tag there lets the
 *   click through to the row; a real control placed there (a switch, a button) stays
 *   clickable. `actions` and `menu` are the places a control belongs.
 * - **The second line (`meta`) and `leading` are the same.** Text there opens the row like
 *   any other part of it; a real control inside (a retry button, a link to a passage, a
 *   selection checkbox) stays above the stretched title and keeps its own press. A row
 *   whose second line carries an identifier to copy sets `metaSelectable`: that line
 *   then takes the pointer for itself (text can be selected, nothing opens).
 * - **What a row opens answers what the row says** (page-structure rule 6): a row
 *   with a count opens the things counted; a row that has nothing to open is not given
 *   `onOpen`.
 *
 * Numbers that belong to one measure down the list — a count of citations, of errors —
 * are `columns`: right-aligned, tabular, 96 px each, with a `ListHeader` above the list
 * naming them (and sorting by them) in the same widths. They sit at the row's end, after
 * `trailing`, so a wider `trailing` never moves a column. A cell with `onOpen` is a
 * button of its own (a red count that opens the thing counted); a cell without one lets
 * the press through to the row. Under 640 px the header becomes a line of sort buttons
 * and each row's cells wrap under its title, each with its label.
 */
/**
 * Component: List; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Named ul or ol containing caller list items.
 * Variants: Optional divided and ordered rows.
 * States: Static list; children own loading/selection.
 * Hit area: No built-in action target; supplied child controls own their geometry.
 * Keyboard: No focus stop or key handler added; child controls keep native semantics.
 * Long content: No clipping or pagination added.
 * Theme: Optional border dividers; no independent color.
 * Responsive: Vertical flex list fills parent.
 * Verification: Primitives.test.tsx and Composition.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function List({
  label,
  divided = false,
  ordered = false,
  className,
  children,
  ...attributes
}: Omit<HTMLAttributes<HTMLOListElement | HTMLUListElement>, "aria-label"> & {
  /** The list's accessible name, when the heading above it does not give one. */
  label?: string;
  /** Hairlines between rows; otherwise spacing alone separates them. */
  divided?: boolean;
  /** Rankings retain ordered-list semantics without duplicating the list recipe. */
  ordered?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const Element = ordered ? "ol" : "ul";
  return (
    <Element {...attributes} aria-label={label} className={cn("flex flex-col", divided && "list-row-dividers", className)}>
      {children}
    </Element>
  );
}

/** One numeric column of a list: what it counts, named in the header and for a screen reader. */
export interface ListColumn {
  key: string;
  label: string;
  /** The header makes this column a sort control. */
  sortable?: boolean;
}

/** A row's value in one column. */
export interface ListCell {
  key: string;
  /** What the column counts, as the header says it. */
  label: string;
  value: ReactNode;
  /** `danger` for a count of what went wrong: red, and the one red thing on the row. */
  tone?: "danger";
  /** The value is a button of its own: it opens what it counts. */
  onOpen?: () => void;
}

/** A column is 96 px wide, in the header and in every row, so they line up (「讲错的回答」 and the sort arrow fit). */
const COLUMN_WIDTH = "w-24";
/** Where a row's mark stands; a list with columns keeps the room when a row has no mark, so the columns stay in line. */
const MARK_WIDTH = "w-4";
/** What stays pressable inside content that lets the press through. */
const CONTROLS = "[&_:is(a,button,input,select,textarea,label,[role=switch],[role=button],[role=menuitem])]:pointer-events-auto";

/**
 * The header of a list with `columns`: the same widths as the rows, each sortable column a button. The active one
 * carries an arrow (shape, not only colour) and `aria-pressed`; pressing the active column again reverses it.
 * The page owns the order — this only reports which column was pressed.
 */
/**
 * Component: ListHeader; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Column labels with optional sort buttons and direction marks.
 * Variants: Static or sortable columns.
 * States: Controlled sort key/direction; active control is aria-pressed.
 * Hit area: Sort buttons are h-5; touch target remains a manual acceptance concern.
 * Keyboard: Native sort buttons; no grid traversal.
 * Long content: Column labels retained; narrow header wraps.
 * Theme: Secondary captions; active main text.
 * Responsive: Fixed column widths above sm; auto widths and wrapping below.
 * Verification: DataPrimitives.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function ListHeader({
  columns,
  sort,
  onSort,
  label = "排序",
  className,
}: {
  columns: ReadonlyArray<ListColumn>;
  /** The active sort: a column's key and whether it runs from most to least. */
  sort?: { key: string; descending: boolean };
  onSort?: (key: string) => void;
  /** The group's accessible name. */
  label?: string;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex items-center gap-3 px-2 pb-1 text-caption text-text-3 max-sm:flex-wrap max-sm:gap-x-4", className)}>
      <div className="min-w-0 flex-1 max-sm:hidden" />
      {columns.map((column) => {
        const active = sort?.key === column.key;
        const Arrow = active && !sort.descending ? ArrowUp : ArrowDown;
        const name = active ? `按${column.label}排序，当前${sort.descending ? "从多到少" : "从少到多"}` : `按${column.label}排序`;
        return (
          <div key={column.key} className={cn(COLUMN_WIDTH, "flex justify-end max-sm:w-auto")}>
            {column.sortable && onSort ? (
              <button
                type="button"
                aria-pressed={active}
                aria-label={name}
                onClick={() => onSort(column.key)}
                // 20 high whether or not the arrow is drawn: a sort button is one kind of control, sorted or not.
                className={cn("inline-flex h-5 items-center gap-0.5 rounded px-1 hover:bg-surface-2", active && "text-text")}
              >
                {column.label}
                {active && <Arrow size={16} aria-hidden="true" />}
              </button>
            ) : <span className="px-1">{column.label}</span>}
          </div>
        )
      })}
      <div className={cn(MARK_WIDTH, "shrink-0 max-sm:hidden")} />
    </div>
  );
}

/**
 * Component: ListRow; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: li with semantic primary title, meta, optional cells and independent actions.
 * Variants: Internal link, external link, button or static row; whole-row or title-only opening.
 * States: Caller owns selected/expanded; no data-fetch state machine.
 * Hit area: Title stretches across the row by default; title-only mode leaves metadata and leading text selectable.
 * Keyboard: Native title and secondary controls; no row tab stop.
 * Long content: meta and leading let the press through to the row, real controls inside them stay pressable; `metaSelectable` makes an identifier line selectable without opening the row; title identity remains accessible.
 * Theme: Selected accent-soft ground; row hover by default, accent and underline on title-only links.
 * Responsive: Cells move below title below sm; row content may wrap.
 * Verification: DataPrimitives.test.tsx and Composition.test.tsx; /__gallery is visual evidence; real AT/touch and browser reflow require manual checks.
 */
export function ListRow({
  title,
  to,
  state,
  replace,
  href,
  leaves = false,
  onOpen,
  expanded,
  selected = false,
  chevron,
  openArea = "row",
  columns,
  leading,
  eyebrow,
  meta,
  footer,
  footerLayout = "below",
  metaSelectable = false,
  trailing,
  actions,
  menu,
  unread = false,
  muted = false,
  titleProps,
  className,
}: {
  title: ReactNode;
  /** An in-app route the row opens. */
  to?: string;
  /** Router state handed to the page `to` opens: where it was opened from, so its way back returns here (`FrontierBack`). */
  state?: unknown;
  /** The route replaces the current history entry instead of adding one: a row that switches what a pane shows, not a place Back should return to. Unset, the router decides: a click on the row already open adds no entry, so Back still leaves it in one press. */
  replace?: boolean;
  /** An outside address the row opens in a new tab. */
  href?: string;
  /** A route the row opens that leaves the section the list is in (a file's own page from a memory list): its mark is ↗, as an outside address's. */
  leaves?: boolean;
  /**
   * Opens the row, when it is neither a route nor an address. Beside `to` or
   * `href` it runs as the row is followed: a notice marks itself read on the
   * way to the conversation it names.
   */
  onOpen?: () => void;
  /** A row that opens in place (its detail under the title): whether it is open now. */
  expanded?: boolean;
  /** The open item of a master/detail list: `accent-soft`, and `aria-current` on the title. */
  selected?: boolean;
  /**
   * Whether the row draws its trailing mark (›, ⌄ or ↗, from what it does). On by default for a row that can be pressed;
   * `false` for a row whose press is not an opening or whose title is the explicit entry point.
   */
  chevron?: boolean;
  /** Whether opening spans the row or only the title; title-only mode uses ordinary link hover/focus feedback. */
  openArea?: "row" | "title";
  /** Numeric columns, right-aligned and in line down the list; the page draws a `ListHeader` over them. */
  columns?: ReadonlyArray<ListCell>;
  /** Fixed-width content before the title. A selection control here keeps its own press; anything else lets it through to the row. */
  leading?: ReactNode;
  /** A source or date before a document's title. */
  eyebrow?: ReactNode;
  /** The line under the title. */
  meta?: ReactNode;
  /** Identifiers in the metadata remain selectable without opening the row. */
  metaSelectable?: boolean;
  /** Controls below the summary, keeping the reading column at its full width. */
  footer?: ReactNode;
  /** Reading rows can use the room beside their prose for controls on a wide screen. */
  footerLayout?: "below" | "aside";
  /** Right-aligned, always visible: a time, a score, a switch. */
  trailing?: ReactNode;
  /**
   * At most two quiet controls, always shown: an action that appears only
   * under the pointer reads as missing (owner, 2026-09-24).
   */
  actions?: ReactNode;
  /** A `Menu`, always visible. */
  menu?: ReactNode;
  /**
   * Unread: the title is set in 600. Not 500 — Microsoft YaHei has no 500 cut,
   * so on Windows a 500 title renders at 400 and unread looked read (spec
   * §5.3, appendix E #27).
   */
  unread?: boolean;
  /** Read or inactive: the title steps down to the secondary colour. */
  muted?: boolean;
  /** A `data-*` hook or `aria-current` on the title control — what a test or a master/detail page addresses a row by. */
  titleProps?: { [attribute: `data-${string}`]: string | undefined; "aria-current"?: "true" | "page" | undefined };
  className?: string;
}) {
  // The global focus ring stays on the title itself; the stretched pseudo
  // element only widens where a pointer can press it.
  const interactive = Boolean(to || href || onOpen);
  const rowInteractive = interactive && openArea === "row";
  const stretched = rowInteractive && "after:absolute after:inset-0 after:rounded after:content-['']";
  // `rounded`: a text control's corner is the one every other link and button of the page has (8), so a row's title is not a second kind
  // of text control beside the links of its own meta line, and the focus ring follows the same corner.
  const titleClass = cn(
    "min-w-0 rounded text-left text-ui",
    unread ? "font-semibold text-text" : muted ? "text-text-2" : "text-text",
    interactive && openArea === "title" && "max-w-full self-start underline-offset-4 hover:text-accent hover:underline focus-visible:text-accent focus-visible:underline",
  );
  // `aria-current` follows `selected`; an explicit one in `titleProps` (a page that says `page`) wins.
  const current = selected ? { "aria-current": "true" as const } : {};
  // `data-row-title` is what the release walk measures: every title in a
  // list must start on one left edge (scripts/ops/ui-walk.mjs).
  const heading = to ? (
    <Link to={to} state={state} replace={replace} onClick={onOpen} data-row-title className={cn(titleClass, stretched)} {...current} {...titleProps}>{title}</Link>
  ) : href ? (
    <a href={href} target="_blank" rel="noreferrer" onClick={onOpen} data-row-title className={cn(titleClass, stretched)} {...current} {...titleProps}>{title}</a>
  ) : onOpen ? (
    <button type="button" onClick={onOpen} aria-expanded={expanded} data-row-title className={cn(titleClass, stretched)} {...current} {...titleProps}>{title}</button>
  ) : (
    <span data-row-title className={titleClass} {...current} {...titleProps}>{title}</span>
  );
  // What the row does decides its mark: a route or a drawer opens something (›), an in-place row folds (⌄, turned over while
  // open), an outside address leaves (↗). A row with nothing to press has none.
  const mark = chevron === false || !interactive ? null
    : to ? (leaves ? "away" : "open")
      : href ? "away"
        : expanded !== undefined ? "fold" : "open";
  const MarkIcon = mark === "away" ? ArrowUpRight : mark === "fold" ? ChevronDown : ChevronRight;
  const aligned = mark !== null || (columns?.length ?? 0) > 0;
  return (
    <li
      className={cn(
        // Keep the row's elevated controls above its stretched title but below page-level sticky chrome.
        "relative isolate flex items-start gap-3 rounded px-2 py-3",
        selected ? "bg-accent-soft" : rowInteractive && "hover:bg-surface-2",
        columns?.length && "max-sm:flex-wrap",
        className,
      )}
    >
      {leading && <div data-row-leading="" className={cn("flex shrink-0 items-center self-stretch", rowInteractive && cn("pointer-events-none relative z-sticky", CONTROLS))}>{leading}</div>}
      <div className={cn("flex min-w-0 flex-1 flex-col", footerLayout === "aside" ? "gap-3 xl:flex-row xl:items-start xl:gap-4" : "gap-0.5")}>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {eyebrow && <div className="mb-1 min-w-0 text-caption text-text-3">{eyebrow}</div>}
          {heading}
          {meta && <div data-row-selectable={metaSelectable ? "" : undefined}
            className={cn("min-w-0 text-caption text-text-3", rowInteractive && cn("relative z-page", metaSelectable ? "pointer-events-auto select-text" : cn("pointer-events-none", CONTROLS)))}>{meta}</div>}
        </div>
        {footer && <div className={cn("pointer-events-none relative z-sticky min-w-0", footerLayout === "aside" ? "xl:w-36 xl:shrink-0 xl:self-center" : "mt-3", CONTROLS)}>{footer}</div>}
      </div>
      {(trailing || actions || menu) && (
        // Above the stretched title, so a control stays clickable; what is only text lets the press through to the row.
        // An open row keeps its controls on its first line, beside the title.
        <div className={cn("pointer-events-none relative z-sticky flex shrink-0 items-center gap-1", expanded ? "self-start" : "self-center")}>
          {actions && <div className="pointer-events-auto flex items-center gap-1">{actions}</div>}
          {trailing && <div className={cn("flex items-center gap-2 text-caption text-text-3", CONTROLS)}>{trailing}</div>}
          {menu && <div className="pointer-events-auto flex">{menu}</div>}
        </div>
      )}
      {columns && columns.length > 0 && (
        <div className="pointer-events-none relative z-sticky flex shrink-0 items-start gap-3 text-ui tabular-nums max-sm:order-last max-sm:basis-full max-sm:gap-4">
          {columns.map((cell) => {
            // The name is in the cell for a screen reader, and for a phone, where the header gives way: a button reads 「讲错的回答 14」.
            const body = (
              <>
                <span className="mr-1 text-caption text-text-3 sm:sr-only">{cell.label}</span>
                <span data-list-value="">{cell.value}</span>
              </>
            );
            return (
              <div key={cell.key} className={cn(COLUMN_WIDTH, "text-right max-sm:w-auto max-sm:text-left", !cell.tone && "text-text-2")}>
                {cell.onOpen ? (
                  <button
                    type="button"
                    onClick={cell.onOpen}
                    data-list-cell={cell.key}
                    className={cn("pointer-events-auto rounded px-1 hover:bg-surface-2", cell.tone === "danger" ? "text-danger" : "text-text")}
                  >
                    {body}
                  </button>
                ) : <span data-list-cell={cell.key} className={cn("px-1", cell.tone === "danger" && "text-danger")}>{body}</span>}
              </div>
            );
          })}
        </div>
      )}
      {aligned && (
        <span aria-hidden="true" className={cn(MARK_WIDTH, "flex shrink-0 justify-end text-text-3", expanded || columns?.length ? "self-start pt-0.5" : "self-center", "max-sm:order-2")}>
          {mark && <MarkIcon size={16} className={cn("transition-transform duration-fast motion-reduce:transition-none", mark === "fold" && expanded && "rotate-180")} />}
        </span>
      )}
    </li>
  );
}
