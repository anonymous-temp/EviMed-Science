import { useRef, type ReactNode } from "react";
import { SearchX } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SearchWorkspace } from "@/components/ui/SearchWorkspace";
import { SelectionCheckbox } from "@/components/ui/SelectionCheckbox";
import { StateScreen } from "@/components/ui/StateScreen";
import type { ToolbarSelect } from "@/components/ui/Toolbar";
import { EvimedSearchActions, EvimedSearchBatchActions } from "@/components/search/EvimedSearchActions";
import { EvimedSearchResultList, type SearchResultLink, type SearchResultSelection } from "@/components/search/EvimedSearchResultList";
import type { EvimedSearchCategory, EvimedSearchItem, EvimedSearchResult } from "@/lib/evimedSearchClient";

/**
 * Component: EvimedSearchResults; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Full-width results, optional filter workbench, stable summary/selection slot and pagination.
 * Variants: Medical-search or account-collection copy; filters, selection and pagination are independently optional.
 * States: Pending and populated share the list and pagination DOM; supplied recovery and empty remain distinct.
 * Hit area: Shared buttons and checkboxes; collection/citation/export/download reuse existing actions.
 * Keyboard: Native controls and retained overlay drafts through SearchWorkspace.
 * Long content: Count and batch controls share reserved space; full titles lead quieter, bounded previews.
 * Theme: Existing shared workspace and row primitives; no plugin/runtime dependency.
 * Responsive: Medical-search filters sit beside results on wide screens and open in an overlay on narrower screens.
 * Verification: Standalone composition tests, search route regressions and Chrome desktop/mobile checks.
 */
export function EvimedSearchResults({ category, result, pending, page, error, emptyAction, refinements, sort, quickFilters,
  selection, getDetailLink, onPageChange, onRefresh, onCollectedChange, onCollectionPendingChange, context = "search" }: {
  category: EvimedSearchCategory;
  result: EvimedSearchResult | null;
  pending: boolean;
  page: number;
  error?: ReactNode;
  emptyAction?: ReactNode;
  refinements?: { content: ReactNode; open: boolean; onOpenChange(value: boolean): void; appliedCount?: number; summary?: ReactNode; onReset?(): void };
  sort?: ToolbarSelect;
  quickFilters?: ReactNode;
  selection?: SearchResultSelection;
  getDetailLink?(item: EvimedSearchItem): SearchResultLink | undefined;
  onPageChange?(page: number): void;
  onRefresh?(): void;
  onCollectedChange?(actionRef: string, collected: boolean): void;
  onCollectionPendingChange?(actionRef: string, pending: boolean): void;
  context?: "search" | "collections";
}) {
  const collections = context === "collections";
  const labels = collections ? { heading: "收藏列表", region: "收藏结果区", pending: "正在读取收藏", unavailable: "暂未获取收藏" } : undefined;
  const activeSelection = category === "literature" ? selection : undefined;
  const selectedIds = new Set(activeSelection?.items.map(item => item.id));
  const selectableItems = activeSelection ? result?.items.filter(item => item.actionRef) ?? [] : [];
  const selectedOnPage = selectableItems.filter(item => selectedIds.has(item.id)).length;
  const pageCount = result ? Math.max(1, Math.ceil(result.total / Math.max(1, result.pageSize))) : 1;
  const lastPageSize = useRef(10);
  if (result && Number.isInteger(result.pageSize) && result.pageSize > 0) lastPageSize.current = result.pageSize;
  const showRows = pending || Boolean(!error && result?.items.length);
  const selectionControl = useRef<HTMLDivElement>(null);
  const clearSelection = () => {
    activeSelection?.onClear();
    // The clear action disappears; return to the persistent control after disabled state settles.
    requestAnimationFrame(() => selectionControl.current?.querySelector("input")?.focus({ preventScroll: true }));
  };
  return <SearchWorkspace desktopFilters={!collections} count={result?.total} pending={pending} searched sort={sort} quickFilters={quickFilters} labels={labels}
    filters={refinements?.content} filtersOpen={refinements?.open}
    onFiltersOpenChange={refinements?.onOpenChange} appliedFilterCount={refinements?.appliedCount}
    filterSummary={refinements?.summary} onResetFilters={refinements?.onReset}
    selection={activeSelection ? { active: activeSelection.items.length > 0, controls:
      <EvimedSearchBatchActions category={category} items={activeSelection.items} onClear={clearSelection} onRefresh={onRefresh} refreshLabel={collections ? "刷新收藏" : undefined} /> } : undefined}
    tools={activeSelection && <div ref={selectionControl} className="shrink-0">
      <SelectionCheckbox label="选择本页" showLabel checked={selectableItems.length > 0 && selectedOnPage === selectableItems.length}
        mixed={selectedOnPage > 0 && selectedOnPage < selectableItems.length}
        disabled={pending || selectableItems.length === 0 || (selectedOnPage === 0 && activeSelection.items.length >= activeSelection.limit)}
        onChange={value => activeSelection.onChange(selectableItems, value)} />
    </div>}>
    {showRows ? <>
        <EvimedSearchResultList items={result?.items ?? []} query={result?.query} selection={activeSelection} getDetailLink={getDetailLink}
          label={collections ? "收藏列表" : undefined} loadingLabel={labels?.pending}
          loading={pending ? { count: lastPageSize.current, selectable: Boolean(activeSelection),
            actionCount: category === "literature" ? 3 : category === "trials" ? 0 : 2 } : undefined}
          renderActions={item => <EvimedSearchActions category={category} item={item} onRefresh={onRefresh} refreshLabel={collections ? "刷新收藏" : undefined}
            onCollectionPendingChange={pending => { if (item.actionRef) onCollectionPendingChange?.(item.actionRef, pending); }}
            onCollectedChange={value => { if (item.actionRef) onCollectedChange?.(item.actionRef, value); }} />} />
        {onPageChange && <nav aria-label={collections ? "收藏分页" : "结果分页"} className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <Button variant="secondary" disabled={pending || page <= 1} onClick={() => onPageChange(page - 1)}>上一页</Button>
          <span role={pending ? undefined : "status"} className="inline-flex h-control w-40 items-center justify-center text-ui tabular-nums text-text-2">
            {pending ? <span aria-hidden="true" className="h-3 w-24 rounded bg-surface-2 motion-safe:animate-pulse" /> : page > pageCount ? `第 ${page} 页` : `第 ${page} / ${pageCount} 页`}
          </span>
          <Button variant="secondary" disabled={pending || page >= pageCount || page >= 1000} onClick={() => onPageChange(page + 1)}>下一页</Button>
        </nav>}
      </> : error || (result && result.items.length === 0 &&
        <StateScreen icon={SearchX} title={collections ? page > 1 ? "这一页暂无收藏，请返回第一页。" : "当前分类暂无收藏。" : page > 1 ? "这一页暂无结果，请返回第一页。" : "没有找到符合条件的结果，请换个关键词或放宽筛选。"}
          action={page > 1 && onPageChange ? <Button variant="secondary" onClick={() => onPageChange(1)}>返回第一页</Button> : emptyAction} />)}
  </SearchWorkspace>;
}
