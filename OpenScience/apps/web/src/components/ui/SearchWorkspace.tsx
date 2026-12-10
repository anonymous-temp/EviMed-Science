import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Toolbar, type ToolbarSelect } from "@/components/ui/Toolbar";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { cn } from "@/lib/cn";

/**
 * Component: SearchWorkspace; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Full-width result column, stable summary/quick filters/tools, a strip only for applied filters, and retained filter overlay.
 * Variants: Results alone, a retained filter drawer/bottom sheet, or the same filters beside results on wide screens.
 * States: Controlled overlay visibility; independent pending/known/unknown count; no empty filter-summary row.
 * Hit area: Shared filter trigger, reset and return-to-results controls.
 * Keyboard: Drawer owns trapping and return focus; closed filters are hidden and inert.
 * Long content: Results keep their width; filters scroll independently and remain mounted with drafts intact.
 * Theme: Shared surface, border, type and motion tokens only.
 * Responsive: An opted-in wide layout shows a filter column; narrower screens retain the drawer or bottom sheet.
 * Verification: Search route and Drawer tests cover retention and navigation; browser checks own stable geometry.
 */
export function SearchWorkspace({ filters, filtersOpen = false, onFiltersOpenChange, appliedFilterCount = 0, filterSummary, onResetFilters,
  count, pending, searched, sort, tools, quickFilters, selection, labels, children, desktopFilters = false }: {
  filters?: ReactNode;
  /** Show the same retained filters beside results on a wide screen. */
  desktopFilters?: boolean;
  filtersOpen?: boolean;
  onFiltersOpenChange?(value: boolean): void;
  appliedFilterCount?: number;
  filterSummary?: ReactNode;
  onResetFilters?(): void;
  count: number | undefined;
  pending: boolean;
  searched: boolean;
  sort?: ToolbarSelect;
  tools?: ReactNode;
  /** Frequent filters stay directly available alongside result tools. */
  quickFilters?: ReactNode;
  /** Hosts may name their own list without inheriting medical-search copy. */
  labels?: { heading: string; region: string; pending: string; unavailable: string };
  /** Compact selection controls replace the summary inside its reserved footprint. */
  selection?: { active: boolean; controls: ReactNode };
  children: ReactNode;
}) {
  const compact = useMediaQuery("(max-width: 1023px)");
  const wide = useMediaQuery("(min-width: 1280px)");
  const inlineFilters = desktopFilters && wide;
  const inlineSlot = useRef<HTMLDivElement>(null);
  const drawerSlot = useRef<HTMLDivElement>(null);
  const [filterHost] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  useLayoutEffect(() => {
    const slot = inlineFilters ? inlineSlot.current : drawerSlot.current;
    if (desktopFilters && filterHost && slot && filterHost.parentNode !== slot) slot.appendChild(filterHost);
  }, [desktopFilters, filterHost, inlineFilters, filters]);
  useEffect(() => {
    if (inlineFilters && filtersOpen) onFiltersOpenChange?.(false);
  }, [inlineFilters, filtersOpen, onFiltersOpenChange]);
  const filtersId = useId();
  const filterTrigger = useRef<HTMLButtonElement>(null);
  return (
    <div className={cn("min-w-0", inlineFilters && filters && "grid grid-cols-[15rem_minmax(0,1fr)] items-start gap-4")}>
      {inlineFilters && filters && <div data-search-workspace="" data-search-filter-panel="" className="sticky top-[calc(var(--page-chrome-h,0px)+1rem)] max-h-[calc(100dvh-var(--page-chrome-h,0px)-2rem)] min-w-0 overflow-y-auto rounded-panel border border-border bg-surface p-4">
        <div className="mb-4 flex items-center justify-between gap-2 border-b border-border pb-3">
          <h2 className="text-ui font-semibold text-text">筛选条件</h2>
          {onResetFilters && <Button data-search-filter-reset="" variant="text" size="sm" onClick={onResetFilters}>重置筛选</Button>}
        </div>
        <div ref={inlineSlot} />
      </div>}
    <div className="min-w-0 rounded-panel border border-border bg-surface" data-search-workspace="">
      <section aria-label={labels?.region ?? "检索结果区"} className="min-w-0 flex-1 px-3 py-2.5 md:px-4">
        <div className="mb-0.5 flex min-h-control flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-1.5 pb-2" data-search-result-heading="">
          <div className={cn("relative min-w-0", selection && "flex min-h-sm w-52 max-w-full shrink-0 items-center")}>
            <div aria-hidden={selection?.active || undefined} className={cn("flex min-w-0 flex-wrap items-center gap-x-3", selection?.active && "invisible")}>
              <h2 className="shrink-0 text-ui font-semibold text-text">{labels?.heading ?? "检索结果"}</h2>
              <div aria-live="polite" aria-atomic="true" className="flex h-6 w-32 items-center text-caption tabular-nums text-text-2" data-search-count="">
                {pending ? labels?.pending ?? "正在检索" : count !== undefined ? `共 ${count.toLocaleString("zh-CN")} 条` : searched ? labels?.unavailable ?? "暂未获取结果" : "等待检索"}
              </div>
            </div>
            {selection && <div aria-hidden={!selection.active || undefined} inert={!selection.active}
              className={cn("absolute inset-0 flex items-center", !selection.active && "invisible")}>
              {selection.controls}
            </div>}
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
            {quickFilters && <div className="shrink-0 border-r border-border pr-3 max-sm:border-r-0 max-sm:pr-0">{quickFilters}</div>}
            {tools}
            {/* Cancel Toolbar's leading alignment offset when it follows another control. */}
            {sort && <Toolbar label="结果排序" navigation={[sort]} className="shrink-0 pl-3" />}
            {filters && onFiltersOpenChange && !inlineFilters && <Button ref={filterTrigger} data-search-filter-trigger="" variant="secondary" size="sm" className="w-28" aria-label="筛选条件" aria-haspopup="dialog"
              aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => onFiltersOpenChange(true)}>
              <SlidersHorizontal size={16} aria-hidden="true" />筛选{appliedFilterCount > 0 && <span className="w-5 tabular-nums">{appliedFilterCount}</span>}
            </Button>}
          </div>
        </div>
        {filters && appliedFilterCount > 0 && <div className="mb-1 flex h-11 min-w-0 items-center gap-3 border-b border-border px-2" data-search-applied-filters="">
          <span className="shrink-0 text-caption text-text-3">筛选范围</span>
          <div className="flex h-10 min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden overscroll-contain" style={{ scrollbarGutter: "stable", scrollbarWidth: "thin" }}>
            {filterSummary ?? <span className="text-caption text-text-2">已选 {appliedFilterCount} 项条件</span>}
          </div>
          {onResetFilters && <Button variant="text" size="sm"
            onClick={() => { onResetFilters(); filterTrigger.current?.focus({ preventScroll: true }); }}>清空筛选</Button>}
        </div>}
        {children}
      </section>
      {filters && onFiltersOpenChange && createPortal(<Drawer title="筛选条件" open={filtersOpen} onClose={() => onFiltersOpenChange(false)}
        placement={compact ? "bottom" : "right"} widthClassName="max-w-lg"
        className={compact ? undefined : "h-auto max-h-full self-start rounded-bl-panel"}
        footer={<div className="flex items-center justify-between gap-3">
          <Button variant="text" onClick={onResetFilters} disabled={!onResetFilters}>重置筛选</Button>
          <span role="status" className="min-w-0 text-caption tabular-nums text-text-2">{pending ? "正在更新结果" : `已选 ${appliedFilterCount} 项条件`}</span>
          <Button onClick={() => onFiltersOpenChange(false)}>查看结果</Button>
        </div>}>
        <div id={filtersId} ref={drawerSlot} className="min-w-0">{desktopFilters ? null : filters}</div>
      </Drawer>, document.body)}
    </div>
    {desktopFilters && filterHost && filters && createPortal(filters, filterHost)}
    </div>
  );
}
