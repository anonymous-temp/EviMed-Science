import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router";
import { ChevronRight, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { FormDialog } from "@/components/ui/FormDialog";
import { ToolbarFilterFields, ToolbarTopNavigation, type ToolbarProps } from "@/components/ui/Toolbar";
import { navItemClasses } from "@/components/ui/NavItem";
import { frontierViewParams, type PageView } from "./FrontierViews";
import { FrontierZoneFilters, type FrontierZoneFilter } from "./FrontierZoneFilters";

export type FrontierFilterDialogActions = { onOpen: () => void; onClose: () => void; onApply: () => void; onResetApplied?: () => void };

/**
 * Component: FrontierColumns; owner: H; rules: DS12/DS22.
 * Anatomy: Top navigation followed by one full-width content area.
 * Variants: One placement at every viewport width.
 * States: Supplied content owns loading/error/empty behavior.
 * Hit area: Links and controls are supplied by FrontierNavigation.
 * Keyboard: DOM order puts navigation before content.
 * Long content: Navigation scrolls horizontally; content can shrink without overflow.
 * Theme: Shared neutral canvas and rounded controls.
 * Responsive: Both desktop and mobile retain top navigation.
 * Verification: FrontierPage tests and local all-page browser preview.
 */
export function FrontierColumns({ navigation, children }: { navigation?: ReactNode; children: ReactNode }) {
  return <div className="grid min-w-0 gap-3">
    {navigation && <aside aria-label="前沿动态分类" data-frontier-page-navigation="" className="min-w-0 rounded-panel">{navigation}</aside>}
    <div className="min-w-0">{children}</div>
  </div>;
}

type FrontierNavigationControls = {
  toolbar: ToolbarProps;
  filterDialog?: FrontierFilterDialogActions;
  zoneFilter?: FrontierZoneFilter;
  navigationTrailing?: ReactNode;
};

/**
 * Component: FrontierNavigation; owner: H; rules: DS12/DS22.
 * Anatomy: Main destination row, contextual choices and one filter dialog.
 * Variants: Top navigation only; secondary choices occupy their own row.
 * States: URL-owned selected view and staged dialog filters.
 * Hit area: Shared navigation rows with 44px touch targets.
 * Keyboard: Native links/buttons; the dialog restores focus after Escape or apply.
 * Long content: Each destination row scrolls horizontally without clipping the page.
 * Theme: Shared navigation, surface and text tokens.
 * Responsive: Identical placement on phones and desktop.
 * Verification: FrontierPage.test.tsx and local route screenshots.
 */
export function FrontierNavigation({ toolbar, filterDialog, zoneFilter, navigationTrailing, children }: FrontierNavigationControls & { children?: ReactNode }) {
  const [params] = useSearchParams();
  const hasFilters = Boolean(toolbar.filters?.length || toolbar.tokens?.length || toolbar.sheetLead);
  const activeCount = (toolbar.filters ?? []).filter(filter => filter.kind === "select" ? filter.value !== null
    : filter.kind === "toggle" ? filter.pressed : filter.kind === "panel" ? Boolean(filter.chosen)
      : filter.value !== (filter.neutral ?? filter.options[0]?.value)).length + (toolbar.tokens?.filter(token => token.filter).length ?? 0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterDialogRef = useRef(filterDialog); filterDialogRef.current = filterDialog;
  const closeFilters = () => { filterDialog?.onClose(); setFiltersOpen(false); };
  useEffect(() => {
    if (!filtersOpen) return;
    return () => filterDialogRef.current?.onClose();
  }, [filtersOpen]);
  const views = toolbar.views;
  const destinationRow = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = destinationRow.current;
    const current = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !current) return;
    const bounds = row.getBoundingClientRect();
    const active = current.getBoundingClientRect();
    if (active.left < bounds.left) row.scrollLeft -= bounds.left - active.left;
    else if (active.right > bounds.right) row.scrollLeft += active.right - bounds.right;
  }, [views?.value]);
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    {views && <nav ref={destinationRow} aria-label={views.label} className="frontier-nav-scroll flex w-full min-w-0 flex-none items-center overflow-x-auto py-0.5 sm:w-auto sm:flex-1">
      <div className="frontier-nav-tray inline-flex items-center gap-0.5">
        {views.items.map(item => {
          const current = views.value === item.value;
          const destination = current ? params : frontierViewParams(params, item.value as PageView);
          return <Link key={item.value} to={`/app/frontier?${destination}`} aria-current={current ? "page" : undefined}
            className={navItemClasses({ current, variant: "page", className: "w-auto shrink-0 rounded-full px-3.5 max-lg:min-h-11" })}
            onClick={event => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault(); views.onChange(item.value);
            }}>{item.label}</Link>;
        })}
      </div>
    </nav>}
    {zoneFilter && <div className="flex shrink-0 items-center gap-1"><FrontierZoneFilters filter={zoneFilter} /></div>}
      {hasFilters && filterDialog && <div className="flex shrink-0 items-center gap-1">
        <button ref={filterTrigger} type="button" className={navItemClasses({ variant: "page", className: "frontier-filter-pill rounded-full px-3.5 text-text-2" })}
          aria-haspopup="dialog" aria-expanded={filtersOpen} onClick={() => { filterDialog.onOpen(); setFiltersOpen(true); }}>
          <SlidersHorizontal size={16} aria-hidden="true" />
          <span className="flex-1">分类筛选</span>
          {activeCount > 0 && <span className="text-ui tabular-nums text-accent">{activeCount}</span>}
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-text-3" />
        </button>
        {!filtersOpen && activeCount > 0 && filterDialog.onResetApplied && (
          <Button variant="text" aria-label="重置筛选" onClick={() => {
            filterTrigger.current?.focus({ preventScroll: true });
            filterDialog.onResetApplied?.();
          }}>重置</Button>
        )}
        {filtersOpen && createPortal(<div data-frontier-filter-dialog="">
          <FormDialog title="筛选动态" onClose={closeFilters} returnFocusRef={filterTrigger} preventScrollOnReturn
            className="max-h-[min(36rem,calc(100dvh-2rem))] max-w-lg"
            footer={<div className="flex items-center justify-between gap-3">{(toolbar.onReset || toolbar.onClear) ? <Button variant="text" disabled={activeCount === 0} onClick={toolbar.onReset ?? toolbar.onClear}>重置</Button> : <span />}<Button onClick={() => { filterDialog.onApply(); setFiltersOpen(false); }}>查看结果</Button></div>}>
            <ToolbarFilterFields filters={toolbar.filters} tokens={toolbar.tokens} sheetLead={toolbar.sheetLead} onClose={closeFilters} />
          </FormDialog>
        </div>, document.body)}
      </div>}

    {Boolean(toolbar.navigation?.length) && <div className="w-full min-w-0 pt-0.5">{navigationTrailing ? (
      <div className="frontier-subnav-tray inline-flex max-w-full flex-wrap items-center gap-1"><div className="min-w-0 max-w-full shrink-0"><ToolbarTopNavigation navigation={toolbar.navigation} /></div>{navigationTrailing}</div>
    ) : <div className="frontier-subnav-tray inline-flex max-w-full overflow-x-auto"><ToolbarTopNavigation navigation={toolbar.navigation} /></div>}</div>}
    {children && <div className="w-full min-w-0 pt-1">{children}</div>}
  </div>;
}
