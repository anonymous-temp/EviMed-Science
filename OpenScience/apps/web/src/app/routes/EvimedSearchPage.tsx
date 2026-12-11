import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ChevronLeft, SearchX, X } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { Button, buttonClasses } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChips";
import { Tooltip } from "@/components/ui/Tooltip";
import { StateScreen } from "@/components/ui/StateScreen";
import { ToolbarSearchField, type ToolbarFilter } from "@/components/ui/Toolbar";
import { EvimedSearchFilters } from "@/components/search/EvimedSearchFilters";
import { EvimedSearchLanguageFilter } from "@/components/search/EvimedSearchLanguageFilter";
import { EvimedSearchReader, EvimedSearchReaderSkeleton } from "@/components/search/EvimedSearchReader";
import { EvimedReaderBack } from "@/components/search/EvimedReaderBack";
import { SearchWorkspaceNav } from "@/components/search/SearchWorkspaceNav";
import { EvimedSearchHome } from "@/components/search/EvimedSearchHome";
import { EvimedSearchTransition } from "@/components/search/EvimedSearchTransition";
import { EvimedSearchResults } from "@/components/search/EvimedSearchResults";
import { useEvimedSearchState } from "@/lib/useEvimedSearchState";
import { evimedAppliedSearchFilters } from "@/lib/evimedAppliedSearchFilters";
import { EVIMED_SEARCH_DEFAULT_SORT } from "@/lib/evimedSearchFilters";
import {
  type EvimedSearchCategory, type EvimedSearchFailure,
} from "@/lib/evimedSearchClient";

function SearchError({ error, currentPath, onRetry, onSearch }: {
  error: EvimedSearchFailure; currentPath: string; onRetry(): void; onSearch(): void;
}) {
  const action = error.action === "login"
    ? <Link to={`/login?reauth=evimed&next=${encodeURIComponent(currentPath)}`} className={buttonClasses()}>重新登录</Link>
    : error.action === "home"
      ? <Link to="/app/home" className={buttonClasses()}>回到对话</Link>
      : <Button onClick={error.action === "search" ? onSearch : onRetry}>{error.action === "search" ? "重新检索" : "重试"}</Button>;
  return <StateScreen icon={SearchX} title={error.message} role="alert" action={action} />;
}

function DetailReader({ category, state, backTo, currentPath, onSearch, onRetry, onCollectedChange }: {
  category: EvimedSearchCategory;
  state: ReturnType<typeof useEvimedSearchState>["readerState"]; backTo: string; currentPath: string;
  onSearch(): void; onRetry(): void;
  onCollectedChange(actionRef: string, collected: boolean): void;
}) {
  if (state.status === "success") return <EvimedSearchReader key={`${category}:${state.data.id ?? state.data.actionRef ?? state.data.title}`}
    category={category} detail={state.data} backTo={backTo} onSearch={onSearch} onCollectedChange={onCollectedChange} />;
  if (state.status === "loading") return <EvimedSearchReaderSkeleton category={category} backTo={backTo} />;
  return <PageShell width="page" title="检索详情" actionPlan={{}} backPlacement="edge"
    back={<EvimedReaderBack fallback={backTo} />}>
    <SearchError error={state.error} currentPath={currentPath} onRetry={onRetry} onSearch={onSearch} />
  </PageShell>;
}

/**
 * Component: EvimedSearchPage; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: PageShell navigation and search controls compose the home, results or reader.
 * Variants: Four medical categories share controlled result components.
 * States: The search hook owns requests, per-category caches, selection and restored scroll.
 * Hit area: Shared tabs, buttons and search input; result actions stay inside their component.
 * Keyboard: IME-safe submit and native navigation; reader returns preserve entry context.
 * Long content: Shared page measure and complete titles with compact result previews.
 * Theme: Existing design tokens and typography roles only.
 * Responsive: Full-width results and a retained overlay workbench share the same complete filters.
 * Verification: EvimedSearchPage.test.tsx, standalone result tests and Chrome viewport checks.
 */
export function EvimedSearchPage() {
  const navigate = useNavigate();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterResetVersion, setFilterResetVersion] = useState(0);
  const [searchMode, setSearchMode] = useState<"browse" | "submit" | "edit">("browse");
  const {
    rootRef, category, params, query, page, detailRef, language, sort, scholarly,
    draft, setDraft, composing, result, state, readerState, busy, searchStartedAt, update, submit, clearSearch, editSearch,
    retrySearch, retryCurrent, retryDetail, backTo, currentPath, filters, facets, facetsBusy, retryFacets, resetFilters,
    selectedItems, selectItems, clearSelection, updateCollected,
  } = useEvimedSearchState();
  useEffect(() => {
    if (!busy) setSearchMode(value => value === "submit" ? "browse" : value);
  }, [busy]);
  useEffect(() => { setFiltersOpen(false); }, [category, query]);
  const appliedFilters = evimedAppliedSearchFilters(category, filters, facets);
  function resetSearchFilters() {
    setFilterResetVersion(value => value + 1);
    resetFilters();
  }
  function submitSearch() {
    if (composing.current || !draft.trim() || (busy && draft.trim() === query)) return;
    setSearchMode("submit");
    submit();
  }
  function returnToEdit() {
    setSearchMode("edit");
    editSearch();
  }
  function retrySearchWithTransition() { setSearchMode("submit"); retrySearch(); }
  function retryCurrentWithTransition() { setSearchMode("submit"); retryCurrent(); }
  if (detailRef) return <div ref={rootRef} data-search-canvas="" className="h-full min-h-0"><DetailReader category={category} state={readerState} backTo={backTo}
    currentPath={currentPath} onSearch={retrySearch} onRetry={retryDetail} onCollectedChange={updateCollected} /></div>;
  if (!query) return <div ref={rootRef} data-search-canvas="" className="h-full min-h-0"><PageShell title="医学检索" headerVisibility="sr-only" width="wide" spacing="compact" contentClassName="xl:pt-4 2xl:pt-8">
    <EvimedSearchHome category={category} draft={draft} onDraftChange={setDraft}
      onSubmit={submitSearch} onClear={clearSearch} onCompositionChange={value => { composing.current = value; }}
      onCategoryChange={next => navigate(`/app/search/${next}`)} focusQuery={searchMode === "edit"} />
  </PageShell></div>;
  const sortOptions = [
    { value: "comprehensive", label: "综合" },
    { value: "oldest", label: "最早发表" },
    ...(category === "literature" ? [{ value: "relevance", label: "相关性" }] : []),
    ...(category === "literature" && language === "en" ? [{ value: "impact-high", label: "影响因子从高到低" }, { value: "impact-low", label: "影响因子从低到高" }] : []),
  ];
  const sortControl: ToolbarFilter | undefined = scholarly ? {
    kind: "select", label: "排序", allLabel: "最新发表", emptyText: "最新发表", value: sort === EVIMED_SEARCH_DEFAULT_SORT ? null : sort,
    options: sortOptions, onChange: value => update({ sort: value, page: null }),
  } : undefined;
  return (
    <div ref={rootRef} data-search-canvas="" data-search-results-page="" className="h-full min-h-0"><PageShell title="医学检索" headerVisibility="sr-only" width="wide" spacing="compact" fullWidthStickyChrome contentClassName="mt-2"
      contextBar={<div data-search-results-controls="" data-toolbar="" role="group" aria-label="检索条件" className="flex min-w-0 items-center gap-2">
        <Tooltip content="检索首页" kind="label"><Link to={`/app/search/${category}`} data-search-back="" aria-label="检索首页" className="inline-flex h-control w-9 shrink-0 items-center justify-center rounded-full text-text-2 transition-colors duration-fast hover:text-text"><ChevronLeft size={16} aria-hidden="true" /></Link></Tooltip>
        <ToolbarSearchField className="min-w-0 flex-1 sm:w-full sm:max-w-[36rem] sm:flex-1" search={{
          label: "检索关键词", placeholder: category === "drugs" ? "药品名称" : "输入关键词", value: draft, maxLength: 200,
          onChange: setDraft, onClear: clearSearch, onSubmit: submitSearch,
          inputProps: { onCompositionStart: () => { composing.current = true; }, onCompositionEnd: () => { composing.current = false; } },
        }} />
        <Button data-search-result-control="" variant="secondary" actionKind="start" disabled={!draft.trim()} loading={busy && draft.trim() === query} onClick={submitSearch}>检索</Button>
      </div>}>
      <SearchWorkspaceNav />
      {busy && searchMode === "submit" ? <EvimedSearchTransition key={state.key} category={category} query={query} startedAt={searchStartedAt} onEdit={returnToEdit} />
        // An account that cannot search at all (no EviMed login, or no medical search on this deployment) has no results to sort,
        // select or refine: the answer stands alone under the keyword row, not inside a filter rail that cannot load either.
        : state.status === "error" && (state.error.action === "login" || state.error.action === "home")
          ? <SearchError error={state.error} currentPath={currentPath} onRetry={retryCurrentWithTransition} onSearch={retrySearchWithTransition} />
        : <EvimedSearchResults category={category} result={result} pending={busy} page={page} sort={sortControl}
          quickFilters={scholarly ? <EvimedSearchLanguageFilter label="检索语言" size="sm" filters={filters} onChange={update} /> : undefined}
          selection={{ items: selectedItems, limit: 20, onChange: selectItems, onClear: clearSelection }}
          refinements={{ open: filtersOpen, onOpenChange: setFiltersOpen, appliedCount: appliedFilters.length, onReset: resetSearchFilters,
            summary: appliedFilters.length ? <div role="group" aria-label="已应用筛选" className="flex min-w-0 items-center gap-1">
              {appliedFilters.map(filter => <Tooltip key={filter.key} kind="label" whenTruncated
                content={filter.label.length > 40 ? `${filter.label.slice(0, 39)}…` : filter.label}>
                <FilterChip pressed icon={X} iconEnd className="max-w-64" aria-pressed={undefined}
                  aria-label={`移除筛选：${filter.label}`} onClick={() => {
                    const trigger = rootRef.current?.querySelector<HTMLButtonElement>("[data-search-filter-trigger], [data-search-filter-reset]");
                    update(filter.clear);
                    trigger?.focus({ preventScroll: true });
                  }}>
                  <span className="min-w-0 truncate">{filter.label}</span>
                </FilterChip>
              </Tooltip>)}
            </div> : undefined,
            content: <EvimedSearchFilters embedded key={`${category}:${query}:${filterResetVersion}`} category={category} query={query} filters={filters} facets={facets}
              loading={facetsBusy} onChange={values => update({ ...values, page: null })} onReset={resetSearchFilters} onRetry={retryFacets} /> }}
          error={state.status === "error" && <SearchError error={state.error} currentPath={currentPath}
            onRetry={retryCurrentWithTransition} onSearch={retrySearchWithTransition} />}
          emptyAction={Object.entries(filters).some(([key, value]) => value !== "" && !(key === "sort" && value === EVIMED_SEARCH_DEFAULT_SORT) && !(key === "source" && value === "0"))
            ? <Button variant="secondary" onClick={resetSearchFilters}>清除筛选</Button> : undefined}
          getDetailLink={item => {
            if (!item.detailRef) return undefined;
            const detailParams = new URLSearchParams(params);
            detailParams.set("detail", item.detailRef);
            return { to: `/app/search/${category}?${detailParams}`, state: { returnTo: currentPath } };
          }}
          onPageChange={value => update({ page: value === 1 ? null : String(value) })}
          onRefresh={retrySearch} onCollectedChange={updateCollected} />}
    </PageShell></div>
  );
}
