import type { ReactNode } from "react";
import { List, ListRow } from "@/components/ui/ListRow";
import { SelectionCheckbox } from "@/components/ui/SelectionCheckbox";
import { Highlighted } from "@/components/ui/Highlighted";
import { normalizedSearchFact } from "@/components/search/evimedReaderContent";
import { evimedSourceUrl, type EvimedSearchItem } from "@/lib/evimedSearchClient";

export interface SearchResultSelection {
  items: readonly EvimedSearchItem[];
  limit: number;
  onChange(items: EvimedSearchItem[], selected: boolean): void;
  onClear(): void;
}

export interface SearchResultLink {
  to: string;
  state?: unknown;
}

function SkeletonInk({ width = "w-full" }: { width?: string }) {
  return <span className={`inline-block h-3 rounded bg-surface-2 align-middle ${width}`} />;
}

function FactText({ label, value, quiet = false, query }: { label: string; value: string; quiet?: boolean; query?: string }) {
  return <><span className={quiet ? "sr-only" : "text-text-3"}>{label}：</span><span>{query ? <Highlighted text={value} query={query} /> : value}</span></>;
}

function authorText(item?: EvimedSearchItem) {
  const names = item?.authors.map(normalizedSearchFact).filter(Boolean) ?? [];
  return names.slice(0, 3).join("、") + (names.length > 3 ? " 等" : "");
}

function ResultMetadata({ item, query }: { item?: EvimedSearchItem; query?: string }) {
  const loading = !item;
  const authors = authorText(item);
  const subtitle = normalizedSearchFact(item?.subtitle ?? "");
  const summary = normalizedSearchFact(item?.summary ?? "");
  const tags = [...new Set(item?.tags.map(normalizedSearchFact).filter(Boolean) ?? [])];
  return (
    <div data-prose="" className="space-y-1 break-words">
      {(loading || authors) && <div className="line-clamp-1 text-caption text-text-3 sm:hidden">{loading ? <SkeletonInk width="w-2/5" /> : <FactText label="作者" value={authors} />}</div>}
      {item && subtitle && subtitle !== normalizedSearchFact(item.source) && subtitle !== normalizedSearchFact(item.title)
        && <div className="line-clamp-1 text-caption text-text-2"><FactText label={item.fieldLabels?.subtitle || "补充信息"} value={subtitle} /></div>}
      {(loading || summary) && <p className="line-clamp-2 text-ui text-text-2">{loading ? <>
        <span className="block"><SkeletonInk /></span><span className="block"><SkeletonInk width="w-4/5" /></span>
      </> : <FactText label={item?.fieldLabels?.summary || "内容简介"} value={summary} query={query}
        quiet={["摘要", "概要", "内容简介", "简介"].includes(item?.fieldLabels?.summary || "内容简介")} />}</p>}
      {tags.length > 0 && <div className="flex flex-wrap gap-1.5 pt-0.5 text-caption text-text-2">
        {tags.slice(0, 4).map(tag => <span key={tag} data-search-tag="" className="inline-flex items-center rounded-full bg-surface-2 px-2 py-0.5">{tag}</span>)}
      </div>}
    </div>
  );
}

function ResultProvenance({ item, preview = false }: { item?: EvimedSearchItem; preview?: boolean }) {
  const source = normalizedSearchFact(item?.source ?? "");
  const publishedAt = normalizedSearchFact(item?.publishedAt ?? "");
  const authors = preview ? authorText(item) : "";
  return (!item || source || publishedAt || authors) ? <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1 text-caption text-text-2">
    {(!item || source) && <span className={item ? "max-w-full truncate" : "w-44 max-w-full truncate"}>{item ? <FactText label={item.fieldLabels?.source || "来源"} value={source} /> : <SkeletonInk />}</span>}
    {(!item || publishedAt) && <time className="min-w-0 break-words tabular-nums text-text-3">{item ? <FactText label={item.fieldLabels?.publishedAt || "日期"} value={publishedAt} /> : <SkeletonInk width="w-8" />}</time>}
    {preview && (!item || authors) && <span className="hidden max-w-full truncate text-text-3 sm:inline">{item ? <FactText label="作者" value={authors} /> : <SkeletonInk width="w-32" />}</span>}
  </div> : null;
}

/** One structural frame owns both real rows and their non-interactive placeholders. */
function ResultRowFrame({ title, leading, provenance, actions, metadata, link, href, current = false, index = false }: {
  title: ReactNode; leading?: ReactNode; provenance: ReactNode; actions?: ReactNode; metadata?: ReactNode;
  link?: SearchResultLink; href?: string; current?: boolean; index?: boolean;
}) {
  return <ListRow title={<span data-search-result-slot="title" className={`block ${index ? "text-ui font-normal" : "text-body font-semibold leading-6"}`}>{title}</span>}
    leading={leading} to={link?.to} state={link?.state} href={href}
    meta={<div className="space-y-1">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div data-search-result-slot="provenance" className="min-w-0 flex-1">{provenance}</div>
        {actions && <div data-search-result-slot="actions" className="ml-auto flex max-w-full items-center gap-1">{actions}</div>}
      </div>
      {metadata && <div data-search-result-slot="metadata">{metadata}</div>}
    </div>}
    openArea="title" chevron={false} selected={current} className={metadata ? "break-words py-2.5" : "break-words py-3"} />;
}

/**
 * Component: EvimedSearchResultList; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Full titles lead a compact source/date/author line and a quiet two-line preview; ambiguous facts retain visible labels.
 * Variants: Search previews or a title/source index; internal destinations, safe external links, or static items.
 * States: Pending and ready share the same row frame; the host owns selection, fetching, caching and collection changes.
 * Hit area: Only the title opens details; selection and supplied actions keep independent targets.
 * Keyboard: Native links and checkboxes; complete titles remain in the document.
 * Long content: Titles wrap in full; metadata wraps between fields, abstracts use the read measure and two lines; absent titles have an explicit fallback.
 * Theme: Existing semantic tokens; title-only row controls stay in normal flow below sticky page chrome.
 * Responsive: Compact actions share the source line; mobile bylines use the full row below it, and previews stay within the reading measure.
 * Verification: EvimedSearchResults.test.tsx and route regressions; Chrome checks density/reflow.
 */
export function EvimedSearchResultList({ items, selection, getDetailLink, renderActions, loading, label = "检索结果", loadingLabel = "正在检索", currentId, density = "preview", query }: {
  items: readonly EvimedSearchItem[];
  selection?: SearchResultSelection;
  getDetailLink?(item: EvimedSearchItem): SearchResultLink | undefined;
  renderActions?(item: EvimedSearchItem): ReactNode;
  /** Shape only: no records or interactive actions are fabricated while pending. */
  loading?: { count: number; selectable: boolean; actionCount: number };
  label?: string;
  loadingLabel?: string;
  /** The record open beside this list; independent of batch selection. */
  currentId?: string;
  /** An adjacent reader owns abstracts/authors; its list is a title/source index. */
  density?: "preview" | "index";
  /** What was searched for: its words are marked in each title and preview, as the knowledge base marks its passages. */
  query?: string;
}) {
  const selectedIds = new Set(selection?.items.map(item => item.id));
  return <div aria-busy={Boolean(loading) || undefined} data-search-result-list="">
    <span role={loading ? "status" : undefined} aria-label={loading ? loadingLabel : undefined} className="sr-only">{loading ? loadingLabel : ""}</span>
    <div aria-hidden={Boolean(loading) || undefined} className={loading ? "motion-safe:animate-pulse" : undefined}>
    <List label={label} divided>
    {loading ? Array.from({ length: Math.max(1, loading.count) }, (_, index) => <ResultRowFrame key={`pending-${index}`} index={density === "index"}
      title={<SkeletonInk width="w-4/5" />}
      leading={loading.selectable ? <span className="inline-flex h-sm w-4 items-center self-start"><span className="selection-checkbox-shape h-4 w-4 border border-border-control bg-surface-2" /></span> : undefined}
      provenance={<ResultProvenance preview={density === "preview"} />}
      actions={loading.actionCount > 0 ? Array.from({ length: loading.actionCount }, (_, action) =>
        <span key={action} className="inline-grid h-sm w-7 place-items-center"><span className="h-4 w-4 rounded bg-surface-2" /></span>) : undefined}
      metadata={density === "preview" ? <ResultMetadata /> : undefined} />) : items.map((item, index) => {
      const link = getDetailLink?.(item);
      const href = link ? undefined : evimedSourceUrl(item.url) ?? undefined;
      const title = normalizedSearchFact(item.title) || "未提供标题";
      return <ResultRowFrame key={`${item.id}-${index}`} title={query ? <Highlighted text={title} query={query} /> : title} current={item.id === currentId} index={density === "index"}
        leading={selection && item.actionRef ? <div className="self-start">
          <SelectionCheckbox label={`选择《${title}》`} checked={selectedIds.has(item.id)}
            disabled={selection.items.length >= selection.limit && !selectedIds.has(item.id)}
            onChange={value => selection.onChange([item], value)} />
        </div> : undefined}
        link={link} href={href} provenance={<ResultProvenance item={item} preview={density === "preview"} />}
        actions={renderActions?.(item)} metadata={density === "preview" ? <ResultMetadata item={item} query={query} /> : undefined} />;
    })}
    </List>
    </div>
  </div>;
}
