import type { PageActionPlan } from "./HeaderActions";
import { CONTAINERS } from "@evimed/design-tokens";
import { ArrowUp } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PageHeader, type PageTitleVariant } from "@/components/layout/PageHeader";
import { PAGE_CHROME_VAR, PAGE_PRIMARY_CHROME_VAR, STICKY_AT_PRIMARY_BAND, STICKY_BELOW_PRIMARY_BAND, PRIMARY_COLUMN_MAX_HEIGHT } from "@/components/layout/chrome";
import { cn } from "@/lib/cn";
import { useContainerNarrow } from "@/lib/useContainerNarrow";
import { PageNavigation, type PageNavigationProps } from "@/components/ui/PageNavigation";
import { ActivityStrip, type ActivityStripProps } from "@/components/ui/ActivityStrip";
import { Button } from "@/components/ui/Button";
import { Headline, type HeadlineProps } from "@/components/ui/Headline";
import { ScopeMenu, type ScopeMenuProps } from "@/components/ui/ScopeMenu";
import { StepRail, type StepRailProps } from "@/components/ui/StepRail";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { Toolbar, type ToolbarProps, type ToolbarSearch } from "@/components/ui/Toolbar";

/**
 * A page's one container, and the slots a page is composed of (R19, plan §2.1).
 *
 * Every page sits in one of the three columns with the same gutter, so the
 * title, the filter row, the first letter of every list and the empty state
 * share one left edge across the whole product (2026-09-23 plan §4, §5.1).
 * Measured before: the inbox sat 126 px right of every other page because it
 * chose 748 where the rest chose 1000, and a page whose `<h1>` and body were
 * in two containers stepped sideways as it scrolled.
 *
 * `width="wide"` is the dashboard column (1200, DESIGN.md): a data page
 * squeezed into a document column is half of why 循证 GEO looked cheap.
 * `width="read"` is the reading column (720): a report, an evidence card, an
 * event — prose that is read, not scanned. `width="full"` is for the page that
 * lays itself out (a split view) and still shares the gutter.
 *
 * The gutter is 16 px below 768 and 24 above (design reference §5.1, V-1): at
 * 390 px the body is 358 wide, not 342.
 *
 * ## Slots
 *
 * The shell used to have four (`title`, `meta`, `actions`, `back`), and a page
 * drew its tabs, its step rail and its filter row **in the body**, so they
 * scrolled away with it and could stand anywhere — under the content they
 * filter, in the middle of a 6,000 px page, on one tab of seven. The slots
 * below are rendered by the shell in a fixed order, and the page cannot
 * choose another:
 *
 * ```
 * back                                    ‹ 前沿动态
 * header   title · meta · scope ········· actions          (scrolls away)
 * ┌ band ────────────────────────────────────────────┐     (sticky, top 0)
 * │ context  Optional shared project selector          │
 * │ steps    StepRail: 已完成 · 进行中 · 等你 …         │
 * │ activity ActivityStrip: ● 正在生成虚拟患者 · 计算 1,200 / 2,000 [取消] │
 * │ tabs     Tabs                                    │
 * │ toolbar  Toolbar: views · filters · search · actions │
 * └──────────────────────────────────────────────────┘
 * headline Headline: one sentence, its numbers links
 * body     children
 * ```
 *
 * With secondary `navigation`, the primary band keeps steps, activity and tabs.
 * Below it, a left rail sits beside the scoped toolbar, headline and body. In a
 * narrow column the same destinations become one menu in the primary band.
 *
 * The slots take **props, not elements**: `toolbar={{ filters, search }}`, so the
 * page cannot hand the band a hand-drawn row, and the only controls that exist
 * there are the ones the framework draws.
 *
 *  - `scope` (`ScopeMenuProps`) — whose things the page shows, after the title;
 *  - `contextBar` — a module's single persistent project scope; part of the measured sticky band;
 *  - `titleVariant="document"` — the serif title of a reader;
 *  - `steps` (`StepRailProps`) — a module's program; present on **every** tab of
 *    the module with reachable destinations;
 *  - `activity` (`ActivityStripProps`) — while work is going. The one thing in the
 *    band whose presence changes its height, and it follows the module's state,
 *    never the tab;
 *  - `tabs` — the module's views (config of `Tabs`; the shell also makes the body
 *    its tab panel). A page has **one** view-switch row: `tabs`, or `toolbar.views`
 *    for a list page whose views and filters share one row — never both;
 *  - `toolbar` (`ToolbarProps`) — scoped controls; null/undefined omit the row (DS22.4).
 *  - `navigation` (`PageNavigationProps`) — secondary destinations in a left rail; the scoped toolbar and body share
 *    the right column. Below the reading-width threshold the destinations become a menu under the primary tabs;
 *  - `headline` (`HeadlineProps`) — the one sentence over a data page's body;
 *  - `eyebrow` — a reading page's line over its title (who published the article, when);
 *  - `underTitle` — a reading page's line directly under its title (the article's original title, 2026-10-27), before the band: what
 *    belongs to the title stays with it, and the band's controls come after;
 *  - `dock` — a module's collapsed conversation, held at the bottom of the window under a body of any length;
 *  - `aside` — a reading page's right column (the frontier reader's actions, 推荐理由, 专科, 标签 and contents, 2026-10-23): from
 *    `lg` a sticky column of 15.5 rem beside everything from the way back down, its top on the back row; below `lg` it follows the
 *    body. The title, the eyebrow and the text share the left column's edge.
 *
 * The band is sticky at `top-0` of the page's scroll container, covers the
 * gutters (`-mx-4 px-4 md:-mx-6 md:px-6`) so content does not show at its sides,
 * and draws a hairline under itself, as wide as the content, once the header has
 * scrolled away (`data-stuck`; a tab list that is the band's last row has its own).
 * Its height is published as `--page-chrome-h` on the scroll container, which also
 * takes it as its `scroll-padding-top`: an anchor, a `scrollIntoView` and the
 * browser's scroll to a focused control stop below the band, not under it. A
 * sticky element in the body (the `Outline` column) adds its own offset to it.
 * A navigation layout adds its scoped toolbar height to that total; the separate
 * `--page-primary-chrome-h` positions the rail and scoped toolbar below the primary band.
 * An opt-in `fullWidthStickyChrome` without an aside expands the stuck band to its measured scroll viewport, omits the
 * hairline, and keeps the leading controls aligned with the centered column during the transition. The title row reserves one
 * control height so views with and without header actions share the same body inset.
 *
 * ## Markers
 *
 * The attributes the walk (`scripts/ops/ui-walk.mjs`) and
 * `pageComposition.test.tsx` read; they belong to the component, not to the page:
 *
 * | Attribute | On | Meaning |
 * |---|---|---|
 * | `data-page-header` | `PageHeader`'s `<header>` | the page's header line |
 * | `data-page-chrome` | the primary sticky band | steps, activity, tabs; toolbar when there is no secondary rail |
 * | `data-page-section-controls` | the scoped sticky row | toolbar beside a secondary navigation rail |
 * | `data-step-rail` | `StepRail` | a module's rail; same step count on every tab |
 * | `data-activity` | `ActivityStrip` | `strip` or `chip` |
 * | `data-toolbar` | `Toolbar` | the one row of controls |
 * | `data-headline` | `Headline` | the data page's one sentence |
 * | `data-page-navigation` | `PageNavigation` | secondary destinations as `rail` or `menu` |
 * | `data-page-body` | the body wrapper | where content starts |
 * | `data-note` | `Note` | a sentence with an action or a number |
 * | `data-outline` | `Outline` | a table of contents (`column` or folded) |
 * | `data-empty` / `data-reason` | `EmptyState` | an empty state; `data-reason` when it says why it has no action |
 * | `data-step-state` | `StepState` | `empty`, `queued`, `running`, `failed`, `credits` |
 * | `data-tag` | `Tag` | a label; never inside a control |
 * | `data-chart-grid` / `data-chart-row` | `ChartGrid` | a grid whose rows are full |
 * | `data-fact-list` | `FactList` | the one key / value list |
 * | `data-state-screen` | `StateScreen` | a whole page's failure or wrong address |
 * | `data-master-detail` | `MasterDetail` | `split` or `single` |
 * | `data-prose` | `MarkdownViewer`, 前沿动态's cards, rows and reader | a document's or an item's own words; the walk calls it no orphan sentence and reads no back-office vocabulary in it |
 * | `data-show-more` | `ShowMore` | a long list read a page at a time |
 * | `data-page-dock` | the dock | a module's collapsed conversation |
 * | `data-workspace` | `WorkspaceSplit` | `split` (results beside the conversation) or `cover` (the conversation alone) |
 *
 * ```tsx
 * <PageShell title="知识库" scope={…} actions={<Button…/>} toolbar={{ views, filters, search }}>
 *   …
 * </PageShell>
 * ```
 */

/**
 * `read` (720) is the reading column, `page` (1040) the list column, `wide`
 * (1200) the dashboard column, `full` lets a page lay itself out.
 */
export type PageWidth = "read" | "page" | "wide" | "full";

const COLUMN: Readonly<Record<PageWidth, string>> = {
  read: "max-w-read",
  page: "max-w-page",
  wide: "max-w-wide",
  full: "max-w-none",
};

/** The module's tabs, as `Tabs` takes them. */
export interface PageTabs<V extends string = string> {
  /** The tab list's accessible name (「项目视图」). */
  label: string;
  items: readonly TabItem<V>[];
  value: V;
  onChange(value: V): void;
  /** Makes the body this tab list's panel (`role="tabpanel"`, labelled by the open tab). */
  panelId?: string;
  /** Optional tab-row layout for pages whose views must wrap in narrow panes. */
  className?: string;
}

export interface PageShellProps<V extends string = string> {
  title: string;
  /** Keep a landing page's heading accessible when its body already introduces the task. */
  headerVisibility?: "visible" | "sr-only";
  /** @deprecated Pages carry no subtitle; ignored. */
  description?: ReactNode;
  /** A grey count or update time after the title. */
  meta?: ReactNode;
  /** The page's primary action and at most two icon buttons or a search box. */
  /** @deprecated Migrate to actionPlan during DS22 adoption. */
  actions?: ReactNode;
  actionPlan?: PageActionPlan;
  /** Search in the title row when the workbench sidebar owns navigation and filtering. */
  search?: ToolbarSearch;
  /** A compact header entry when module navigation cannot use a host sidebar. */
  navigationControl?: ReactNode;
  /** The way back, over the title (「‹ 前沿动态」): a page that is one step down from another. */
  back?: ReactNode;
  /** Readers may place the return link at the page gutter, outside the centered reading column. */
  backPlacement?: "column" | "edge";
  /** The browser tab's name, when it should differ from the heading. */
  documentTitle?: string;
  width?: PageWidth;
  /** Compact discovery pages reduce chrome spacing while preserving control target sizes. */
  spacing?: "default" | "compact";
  /** Classes for the scroll container (the page ground). */
  className?: string;
  /** Classes for the inner column — spacing between the header and the body. */
  contentClassName?: string;
  /** Whose things the page shows, after the title. */
  scope?: ScopeMenuProps;
  /** Compact for a dense workbench, document for a serif reading title. */
  titleVariant?: PageTitleVariant;
  /** Useful task entry content, before the canonical list toolbar. */
  introduction?: ReactNode;
  /** The module's program, on every tab. */
  steps?: StepRailProps;
  /** Work in progress, under the rail. */
  activity?: ActivityStripProps;
  /** The module's views. */
  tabs?: PageTabs<V>;
  /** The one row of controls; `null` omits the row on a tab that has no controls. */
  toolbar?: ToolbarProps | null;
  /** Expand sticky chrome to the actual scroll viewport after it sticks; with an aside, the aside sticks beneath the expanded chrome. */
  fullWidthStickyChrome?: boolean;
  /** Optional leading control (e.g. compact back icon) shown at the left end of expanded sticky chrome once stuck. */
  stickyLeading?: ReactNode;
  /** Optional trailing controls shown at the right end of expanded sticky chrome once the header scrolls away. */
  stickyActions?: ReactNode;
  /** Notify the page when the primary sticky chrome enters or leaves its stuck state. */
  onStuckChange?: (stuck: boolean) => void;
  /** Float a return button in the scroll viewport's lower-right corner when the band is stuck. */
  backToTop?: boolean;
  /** Secondary destinations beside the scoped toolbar and body, folded into a menu in a narrow container. */
  navigation?: PageNavigationProps;
  /** The one sentence over a data page's body. */
  headline?: HeadlineProps;
  /** A reading page's line over its title. */
  eyebrow?: ReactNode;
  /** A reading page's line directly under its title (the original-language title), before the band. */
  underTitle?: ReactNode;
  /** Persistent scope; a render function may compact its content using the band's shared stuck state. */
  contextBar?: ReactNode | ((stuck: boolean) => ReactNode);
  /** What stays at the window's bottom under the body, full width: a module's collapsed conversation (`ConversationBar`). */
  dock?: ReactNode;
  /** A reading page's right column, sticky beside the page from `lg`. */
  aside?: ReactNode;
  /** Reading references use a wider companion and a smaller inter-column gap. */
  asideWidth?: "compact" | "reading";
  /** Keep the main column's geometry when optional companion content is absent; adds no empty landmark. */
  reserveAside?: boolean;
  /** The right column's accessible name. */
  asideLabel?: string;
  children: ReactNode;
}

/** A toolbar row: 28 px of controls between two 8 px paddings. Reserved as-is where a tab has none. */
const TOOLBAR_ROW = "min-h-11";

/**
 * Component: PageShell; owner: H; rules: DS22/AT52–AT54.
 * Anatomy: Scrollable header, sticky navigation/controls, headline and body; optional dock is a sibling below the scroll viewport.
 * Variants: Read, page, wide, full, compact/reading aside, optional full-width sticky chrome, compact spacing and secondary navigation rail.
 * States: Owner supplies content state; absent toolbar reserves no row; changing the aside preserves the main content tree.
 * Hit area: Shared slot components own targets.
 * Keyboard: Tabpanel labels and measured scroll padding preserve focus visibility.
 * Long content: Bounded columns with independently measured chrome height.
 * Theme: Semantic page ground and border roles.
 * Responsive: Token gutters, actual-container navigation folding and content-dependent chrome.
 * Verification: PageShell.test.tsx; DS22.4/AT54; browser focus/anchor evidence remains page-specific.
 */
export function PageShell<V extends string = string>({
  title,
  headerVisibility = "visible",
  meta,
  actions,
  actionPlan,
  search,
  navigationControl,
  back,
  backPlacement = "column",
  documentTitle,
  width = "page",
  spacing = "default",
  className,
  contentClassName,
  scope,
  titleVariant,
  steps,
  introduction,
  activity,
  tabs,
  toolbar,
  fullWidthStickyChrome = false,
  stickyLeading,
  stickyActions,
  onStuckChange,
  backToTop = false,
  navigation,
  headline,
  eyebrow,
  underTitle,
  contextBar,
  aside,
  asideWidth = "compact",
  reserveAside = false,
  asideLabel,
  dock,
  children,
}: PageShellProps<V>) {
  const scroller = useRef<HTMLDivElement>(null);
  const band = useRef<HTMLDivElement>(null);
  const bandAnchor = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const scopedToolbar = useRef<HTMLDivElement>(null);
  const narrowNavigation = useContainerNarrow(column, CONTAINERS.read);
  const hasNavigation = Boolean(navigation);
  const hasScopedToolbar = Boolean(navigation && toolbar);
  const hasAsideColumn = aside != null || reserveAside;
  const expandStickyChrome = fullWidthStickyChrome;
  // The band has a hairline under it once the header has scrolled out from over it.
  const [stuck, setStuck] = useState(false);
  useEffect(() => { onStuckChange?.(stuck); }, [onStuckChange, stuck]);
  const hasBand = Boolean(contextBar || steps || activity || tabs || (!navigation && toolbar) || (navigation && narrowNavigation));
  const hasDock = dock != null;
  // Re-measure chrome when the dock changes the scroll viewport geometry; its DOM stays stable.

  useEffect(() => {
    const element = band.current;
    const holder = scroller.current;
    const scoped = scopedToolbar.current;
    const col = column.current;
    if ((!hasBand && !hasScopedToolbar) || !holder) return undefined;
    const publish = () => {
      const primary = element?.offsetHeight ?? 0;
      holder.style.setProperty(PAGE_CHROME_VAR, `${primary + (scoped?.offsetHeight ?? 0)}px`);
      if (hasNavigation) holder.style.setProperty(PAGE_PRIMARY_CHROME_VAR, `${primary}px`);
      if (expandStickyChrome && holder.clientWidth > 0) {
        holder.style.setProperty("--page-scroll-width", `${holder.clientWidth}px`);
        if (hasAsideColumn && col) {
          const left = Math.max(0, Math.ceil(col.getBoundingClientRect().left - holder.getBoundingClientRect().left));
          holder.style.setProperty("--page-chrome-left", `${left}px`);
        } else {
          holder.style.removeProperty("--page-chrome-left");
        }
      }
    };
    publish();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    if (element) observer?.observe(element);
    if (scoped) observer?.observe(scoped);
    // Sidebar pinning and narrow layouts change this viewport independently of the browser window.
    if (expandStickyChrome) observer?.observe(holder);
    if (expandStickyChrome && hasAsideColumn && col) observer?.observe(col);
    if (expandStickyChrome && !observer) window.addEventListener("resize", publish);
    return () => {
      observer?.disconnect();
      if (expandStickyChrome && !observer) window.removeEventListener("resize", publish);
      holder.style.removeProperty(PAGE_CHROME_VAR);
      holder.style.removeProperty(PAGE_PRIMARY_CHROME_VAR);
      if (expandStickyChrome) {
        holder.style.removeProperty("--page-scroll-width");
        holder.style.removeProperty("--page-chrome-left");
      }
    };
  }, [hasBand, hasScopedToolbar, hasNavigation, narrowNavigation, hasDock, expandStickyChrome, hasAsideColumn]);

  // Expanding chrome also compacts its content: observe a stationary flow anchor before it, so the band's changing size cannot
  // move its own sticky threshold. Ordinary pages retain their existing band observation.
  useEffect(() => {
    const element = expandStickyChrome ? bandAnchor.current : band.current;
    setStuck(false);
    if (!hasBand || !element || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const rootTop = entry.rootBounds?.top ?? 0;
        setStuck(expandStickyChrome
          ? entry.boundingClientRect.top < rootTop
          : entry.intersectionRatio < 1 && entry.boundingClientRect.top <= rootTop);
      },
      { root: scroller.current, rootMargin: expandStickyChrome ? "0px" : "-1px 0px 0px 0px", threshold: [1] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasBand, hasDock, expandStickyChrome]);

  if (import.meta.env.DEV && tabs && toolbar?.views) {
    console.warn("PageShell: a page has one view-switch row — `tabs` and `toolbar.views` are both set.");
  }

  // The tab list's own hairline closes the band when it is the last row; otherwise the band draws one once it is stuck.
  const lastRowRuled = navigation ? Boolean(tabs) && !narrowNavigation : toolbar ? Boolean(toolbar.views) : Boolean(tabs);
  const panel = tabs ?? toolbar?.views;

  const returnToTop = () => {
    const holder = scroller.current;
    if (!holder) return;
    const heading = holder.querySelector<HTMLElement>("[data-page-header] h1");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    holder.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
  };

  const body = (<>
      {headline && <Headline {...headline} className={cn("mt-4", headline.className)} />}
      <div
        data-page-body=""
        id={panel?.panelId}
        role={panel?.panelId ? "tabpanel" : undefined}
        aria-labelledby={panel?.panelId ? `${panel.panelId}-tab-${panel.value}` : undefined}
        className={cn(spacing === "compact" ? "mt-2" : "mt-6", contentClassName)}
      >
        {children}
      </div>
  </>);

  const page = (
    <div ref={column} className="min-w-0">
      {back && backPlacement === "column" && <div className="mb-2">{back}</div>}
      {eyebrow && <div className="mb-2">{eyebrow}</div>}
      <PageHeader
        title={title}
        className={headerVisibility === "sr-only" ? "sr-only" : expandStickyChrome ? "min-h-control" : undefined}
        meta={meta}
        actions={actions}
        actionPlan={actionPlan}
        search={search}
        navigationControl={navigationControl}
        scope={scope && <ScopeMenu {...scope} />}
        titleVariant={titleVariant}
        documentTitle={documentTitle}
      />
      {underTitle && <div className="mt-1">{underTitle}</div>}
      {introduction && <div data-page-introduction="" className="mt-6">{introduction}</div>}
      {hasBand && (<>
        {expandStickyChrome && <div ref={bandAnchor} data-page-chrome-anchor="" aria-hidden="true" className="pointer-events-none -mb-px h-px w-px" />}
        <div
          ref={band}
          data-page-chrome=""
          data-stuck={stuck ? "" : undefined}
          data-full-width-sticky-chrome={expandStickyChrome ? "" : undefined}
          className={cn(
            "sticky top-0 z-sticky -mx-4 bg-bg px-4 md:-mx-6 md:px-6",
            // Cancel the leftward bleed with matching padding so controls grow toward the right without shifting left.
            expandStickyChrome && !hasAsideColumn && [
              "w-[calc(100%+2rem)] rounded-b-card md:w-[calc(100%+3rem)]",
              "transition-[width,margin-left,margin-right,padding-left] duration-base ease-standard motion-reduce:transition-none",
              "data-[stuck]:mx-[calc((100%-var(--page-scroll-width,100%))/2)] data-[stuck]:w-[var(--page-scroll-width,100%)]",
              "data-[stuck]:pl-[calc((var(--page-scroll-width,100%)-100%)/2)]",
            ],
            // With an aside column, measure the column's actual left offset so the stuck band spans the full scroll viewport edge-to-edge.
            expandStickyChrome && hasAsideColumn && [
              "transition-[width,margin-left,padding-left,padding-right,background-color,box-shadow] duration-base ease-standard motion-reduce:transition-none",
              "data-[stuck]:ml-[calc(-1*var(--page-chrome-left,0px))] data-[stuck]:mr-0 data-[stuck]:w-[var(--page-scroll-width,100%)]",
              "data-[stuck]:pl-[var(--page-chrome-left,0px)] data-[stuck]:pr-[var(--page-chrome-left,0px)]",
            ],
            // The hairline is as wide as the content, not the band: it is drawn only once the header has gone from over it.
            !fullWidthStickyChrome && !lastRowRuled && "after:pointer-events-none after:absolute after:inset-x-4 after:bottom-0 after:h-px after:bg-border after:opacity-0 after:transition-opacity after:duration-fast data-[stuck]:after:opacity-100 md:after:inset-x-6",
          )}
        >
          {contextBar && <div data-page-context="" className={spacing === "compact" ? "py-1" : "py-2"}>{typeof contextBar === "function" ? contextBar(stuck) : contextBar}</div>}
          {steps && <StepRail {...steps} />}
          {activity && <div className="pb-2"><ActivityStrip {...activity} /></div>}
          {tabs && <Tabs label={tabs.label} items={tabs.items} value={tabs.value} onChange={tabs.onChange} panelId={tabs.panelId} className={tabs.className} />}
          {!navigation && toolbar && (
            <div className={cn(
              toolbar.views ? ((stickyLeading || stickyActions) && stuck ? "flex items-center justify-between gap-3" : undefined) : cn(TOOLBAR_ROW, "py-2"),
            )}>
              {stickyLeading && stuck && (
                <div data-page-chrome-leading="" className="flex shrink-0 items-center gap-2">
                  {stickyLeading}
                  <span aria-hidden="true" className="h-4 w-px bg-border" />
                </div>
              )}
              <Toolbar {...toolbar} inBand className={cn(toolbar.className, (stickyLeading || stickyActions) && stuck && "min-w-0 flex-1")} />
              {stickyActions && stuck && (
                <div data-page-chrome-actions="" className="relative flex shrink-0 items-center gap-2 py-1">
                  {stickyActions}
                </div>
              )}
            </div>
          )}
          {navigation && narrowNavigation && <div className="py-2"><PageNavigation {...navigation} compact /></div>}
        </div>
      </>)}
      {navigation ? <div className={cn("flex min-w-0 items-start gap-6", narrowNavigation ? "mt-2" : "mt-6")}>
        {!narrowNavigation && <div className={cn("sticky w-40 shrink-0 self-start overflow-y-auto", STICKY_BELOW_PRIMARY_BAND, PRIMARY_COLUMN_MAX_HEIGHT)}>
          <PageNavigation {...navigation} />
        </div>}
        <div className="min-w-0 flex-1">
          {toolbar && <div ref={scopedToolbar} data-page-section-controls="" className={cn("sticky z-sticky bg-bg py-2", !fullWidthStickyChrome && "border-b border-border", STICKY_AT_PRIMARY_BAND, TOOLBAR_ROW)}>
            <Toolbar {...toolbar} inBand />
          </div>}
          {body}
        </div>
      </div> : body}
    </div>
  );

  const content = (
    // `scroll-pt`: an anchor, a `scrollIntoView` and the browser's scroll to a focused control all stop below the band, not under it.
    <div ref={scroller} data-page-scroll="" className={cn("min-h-0 overflow-y-auto bg-bg scroll-pt-[var(--page-chrome-h,0px)]", "flex-1", fullWidthStickyChrome && "[overflow-anchor:none]", className)}>
      {back && backPlacement === "edge" && <div className="px-4 pt-4 md:px-6 md:pt-6">{back}</div>}
      {/* The column owns all four gutters. An edge back link supplies the top gutter itself. */}
      <div className={cn("mx-auto w-full px-4 md:px-6", back && backPlacement === "edge" ? "pt-2" : "pt-4 md:pt-6", COLUMN[width],
        fullWidthStickyChrome && width === "wide" && "min-[1440px]:max-w-wide-max",
        backToTop ? "pb-[calc(var(--page-return-inset)+var(--height-form-primary)+0.5rem)]" : "pb-4 md:pb-6",
        hasAsideColumn && "lg:grid",
        hasAsideColumn && (asideWidth === "reading" ? "lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-x-8" : "lg:grid-cols-[minmax(0,1fr)_15.5rem] lg:gap-x-12"))}>
        {page}
        {aside != null && (
          <aside
            aria-label={asideLabel}
            className={cn(
              "mt-10 min-w-0 lg:sticky lg:mt-0 lg:self-start lg:overflow-y-auto",
              expandStickyChrome && hasBand
                ? "lg:top-[calc(var(--page-chrome-h,0px)+1rem)] lg:max-h-[calc(100vh-var(--page-chrome-h,0px)-2.5rem)]"
                : "lg:top-6 lg:max-h-[calc(100vh-3rem)]",
            )}
          >
            {aside}
          </aside>
        )}
      </div>
    </div>
  );
  return <div data-page-shell="" className="flex h-full min-h-0 flex-col bg-bg">
    {backToTop ? <div className="relative flex min-h-0 flex-1 flex-col [--page-return-inset:calc(4rem+env(safe-area-inset-bottom))] md:[--page-return-inset:calc(1.5rem+env(safe-area-inset-bottom))]">
      {content}
      {stuck && <div className="absolute bottom-[var(--page-return-inset)] right-4 z-sticky md:right-6">
        <Button data-page-back-to-top="" variant="secondary" size="lg" onClick={returnToTop}
          className="group rounded-full border border-border bg-surface px-4 text-accent shadow-e2 transition-colors duration-fast hover:border-border-control hover:bg-info-soft hover:text-info active:bg-surface-2 max-sm:w-11 max-sm:px-0 motion-reduce:transition-none">
          <span className="inline-flex items-center justify-center gap-2 leading-5">
            <ArrowUp size={16} aria-hidden="true" className="transition-transform duration-fast ease-standard motion-safe:group-hover:-translate-y-0.5 motion-safe:group-active:translate-y-0 motion-reduce:transition-none" />
            <span className="sr-only sm:not-sr-only">回到顶部</span>
          </span>
        </Button>
      </div>}
    </div> : content}
    {hasDock && <div data-page-dock="" className="flex-none bg-bg px-4 py-2 md:px-6">{dock}</div>}
  </div>;
}
