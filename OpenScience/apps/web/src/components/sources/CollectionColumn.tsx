import { Link } from "react-router";
import { RefreshCw, SearchX, Star } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/Button";
import { StateScreen } from "@/components/ui/StateScreen";
import { SelectionCheckbox } from "@/components/ui/SelectionCheckbox";
import { Toolbar } from "@/components/ui/Toolbar";
import { Tooltip } from "@/components/ui/Tooltip";
import { EvimedSearchActions, EvimedSearchBatchActions } from "@/components/search/EvimedSearchActions";
import { EvimedSearchResultList } from "@/components/search/EvimedSearchResultList";
import { EVIMED_COLLECTION_TABS, type useEvimedCollectionsState } from "@/lib/useEvimedCollectionsState";
import type { EvimedSearchFailure } from "@/lib/evimedSearchClient";

type CollectionState = ReturnType<typeof useEvimedCollectionsState>;

/**
 * Component: CollectionFailure; owner: H; rules: DS09, DS21.
 * Anatomy: Local failure with one recovery action. Variants: Login, home, refresh or retry.
 * States: Failed read. Hit area: Shared button/link targets. Keyboard: Native activation.
 * Long content: Natural message wrapping. Theme: Existing StateScreen tokens.
 * Responsive: Fits either knowledge pane. Verification: Collection/knowledge recovery tests.
 */
export function CollectionFailure({ error, currentPath, onRetry, onRefresh }: {
  error: EvimedSearchFailure; currentPath: string; onRetry(): void; onRefresh(): void;
}) {
  const action = error.action === "login"
    ? <Link to={`/login?reauth=evimed&next=${encodeURIComponent(currentPath)}`} className={buttonClasses()}>重新登录</Link>
    : error.action === "home" ? <Link to="/app/home" className={buttonClasses()}>回到对话</Link>
      : <Button variant="secondary" onClick={error.action === "search" ? onRefresh : onRetry}>{error.action === "search" ? "刷新收藏" : "重试"}</Button>;
  return <StateScreen icon={Star} title={error.message} role="alert" action={action} />;
}

/**
 * Component: CollectionToolbar; owner: H; rules: DS21, DS22.
 * Anatomy: Pinned categories and refresh in the existing toolbar slot. Variants: Three record types.
 * States: Selected category and pending refresh. Hit area: Shared chips and small button.
 * Keyboard: Native controls. Long content: Complete labels; the chip group can scroll.
 * Theme: Shared Toolbar tokens. Responsive: Uses its column width.
 * Verification: Knowledge category switching and stable-header integration tests.
 */
export function CollectionToolbar({ collection, medical = true, frontier = false, activeFrontier = false, onFrontier, onMedical, onRefreshFrontier }: {
  collection: CollectionState; medical?: boolean; frontier?: boolean; activeFrontier?: boolean; onFrontier?(): void; onMedical?(category: typeof collection.category): void; onRefreshFrontier?(): void;
}) {
  const options = [...(medical ? EVIMED_COLLECTION_TABS : []), ...(frontier ? [{ value: "frontier", label: "前沿动态" }] : [])];
  return <Toolbar label="收藏分类与操作" filters={[{ kind: "chips", label: "收藏分类", options,
    value: activeFrontier ? "frontier" : collection.category, pinned: true, scroll: true, onChange: value => value === "frontier" ? onFrontier?.() : activeFrontier ? onMedical?.(value as typeof collection.category) : collection.switchCategory(value as typeof collection.category) }]}
    actions={<Tooltip content="刷新收藏" kind="label"><Button variant="text" size="sm" aria-label="刷新收藏" className="w-7 p-0" loading={!activeFrontier && collection.busy} onClick={activeFrontier ? onRefreshFrontier : collection.refresh}>
      <RefreshCw size={16} aria-hidden="true" /><span className="sr-only">刷新收藏</span>
    </Button></Tooltip>} />;
}

/**
 * Component: CollectionColumn; owner: H; rules: DS09, DS21, DS22.
 * Anatomy: The knowledge column's count/selection, shared compact record rows and addressed pagination.
 * Variants: Literature, guidelines and drug labels; literature retains batch selection/export.
 * States: Shared pending/content row geometry, empty, first-read recovery and retained refresh failure.
 * Hit area: Title-only reading links; collection, citation, export/download and checkboxes remain independent.
 * Keyboard: Native links/inputs and shared action dialogs; current reading is distinct from batch selection.
 * Long content: Full titles and source/date form the index; abstracts and authors are read in the selected record.
 * Theme: Knowledge-base ground and shared row, text, surface and selection tokens.
 * Responsive: One independently scrolling list in split mode; the same list fills the page in single mode.
 * Verification: Knowledge/collection integration tests, shared row checks and live split/narrow acceptance.
 */
export function CollectionColumn({ collection, currentId }: { collection: CollectionState; currentId?: string }) {
  const { category, result, state, busy, page, selectedItems, listPath, currentPath, selectItems, clearSelection,
    refresh, changePage, updateCollected, collectionPending } = collection;
  const selection = category === "literature" ? { items: selectedItems, limit: 20, onChange: selectItems, onClear: clearSelection } : undefined;
  const selectable = result?.items.filter(item => item.actionRef) ?? [];
  const selected = new Set(selectedItems.map(item => item.id));
  const onPage = selectable.filter(item => selected.has(item.id)).length;
  const pending = busy && !result;
  const failure = state.status === "error" ? state.error : null;
  const pageCount = result ? Math.max(1, Math.ceil(result.total / Math.max(1, result.pageSize))) : 1;
  return <div data-knowledge-collections="" className="min-w-0">
    <div className="flex h-control items-center justify-between gap-2 px-2">
      <div className="relative flex h-sm min-w-0 flex-1 items-center">
        <span data-search-count="" className={selection && selectedItems.length > 0 ? "sr-only" : "text-caption tabular-nums text-text-2"}>{result ? `共 ${result.total} 条` : pending ? "正在读取收藏" : "暂未获取收藏"}</span>
        {selection && <div className="absolute inset-y-0 left-0 flex max-w-full items-center" aria-label="收藏批量操作">
          <EvimedSearchBatchActions category={category} items={selectedItems} onClear={clearSelection} onRefresh={refresh} refreshLabel="刷新收藏" compact />
        </div>}
      </div>
      {selection && <SelectionCheckbox label="选择本页" showLabel checked={selectable.length > 0 && onPage === selectable.length}
        mixed={onPage > 0 && onPage < selectable.length} disabled={!selectable.length || (!onPage && selectedItems.length >= 20)}
        onChange={value => selectItems(selectable, value)} />}
    </div>
    {failure && !result ? <CollectionFailure error={failure} currentPath={currentPath} onRetry={refresh} onRefresh={refresh} />
      : pending || result?.items.length ? <EvimedSearchResultList label="收藏列表" loadingLabel="正在读取收藏"
        items={result?.items ?? []} selection={selection} currentId={currentId} density="index"
        loading={pending ? { count: 5, selectable: Boolean(selection), actionCount: category === "literature" ? 3 : 2 } : undefined}
        getDetailLink={item => item.detailRef ? { to: `${listPath}&detail=${encodeURIComponent(item.detailRef)}`, state: { returnTo: listPath } } : undefined}
        renderActions={item => <EvimedSearchActions category={category} item={item} onRefresh={refresh} refreshLabel="刷新收藏"
          onCollectionPendingChange={value => { if (item.actionRef) collectionPending(item.actionRef, value); }}
          onCollectedChange={value => { if (item.actionRef) updateCollected(item.actionRef, value); }} />} />
        : <StateScreen icon={SearchX} title={page > 1 ? "这一页暂无收藏，请返回第一页。" : "当前分类暂无收藏。"}
          action={page > 1 ? <Button variant="secondary" onClick={() => changePage(1)}>返回第一页</Button>
            : <Link to={`/app/search/${category}`} className={buttonClasses({ variant: "secondary" })}>去医学检索</Link>} />}
    <nav aria-label="收藏分页" className="flex min-h-control flex-wrap items-center justify-center gap-2 py-3">
      <Button size="sm" variant="secondary" disabled={pending || page <= 1} onClick={() => changePage(page - 1)}>上一页</Button>
      <span role={pending ? undefined : "status"} className="inline-flex h-sm w-24 items-center justify-center text-caption tabular-nums text-text-2">
        {pending ? <span aria-hidden="true" className="h-3 w-16 rounded bg-surface-2 motion-safe:animate-pulse" /> : page > pageCount ? `第 ${page} 页` : `第 ${page} / ${pageCount} 页`}
      </span>
      <Button size="sm" variant="secondary" disabled={pending || page >= pageCount || page >= 1000} onClick={() => changePage(page + 1)}>下一页</Button>
    </nav>
  </div>;
}
