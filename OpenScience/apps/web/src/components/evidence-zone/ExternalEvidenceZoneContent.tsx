import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Toolbar, type ToolbarProps } from "@/components/ui/Toolbar";
import { Section } from "@/components/ui/Section";
import { ShowMore } from "@/components/ui/ShowMore";
import { EmptyState } from "@/components/cards/EmptyState";
import { EvidenceZoneSkeleton, EvidenceZoneError } from "./EvidenceZoneStates";
import { EvidenceZoneFeedbackDialog, EvidenceZoneFollowersDialog } from "./EvidenceZoneDialogs";
import { ExternalEvidenceZoneFollowButton } from "./ExternalEvidenceZoneFollowButton";
import { ExternalEvidenceZoneCards, externalEvidenceCardKey } from "./ExternalEvidenceZoneCards";
import { EvidenceZoneIntroduction, EvidenceZoneReadingLayout } from "./EvidenceZoneIntroduction";
import { useEvidenceZoneData } from "./useEvidenceZoneData";
import { SOURCE_ZONE_CACHE } from "./evidenceZoneCacheKeys";
import { readZoneReaderPosition, rememberZoneReaderPosition, useEvidenceZoneHistoryKey, type EvidenceZoneReaderPosition } from "./evidenceZoneHistory";
import { evidenceZoneRequest, evidenceCardsPage, readEvidenceZoneInfo, readEvidenceZoneRelationship, type EvidenceZoneCard } from "@/lib/evimedEvidenceZoneClient";
import { evimedSearchFailure } from "@/lib/evimedSearchClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";

const SORTS = [{ value: "new", label: "最新发布" }, { value: "score", label: "评分优先" }, { value: "comment", label: "讨论最多" }];
const formatCount = (count: number) => count.toLocaleString("zh-CN");

/** A later page or the deduplicated list can contradict an otherwise well-formed provider total. */
function confirmedEvidenceTotal(page: ReturnType<typeof evidenceCardsPage> | undefined, loaded: number): number | null {
  const total = page?.total ?? null;
  return total !== null && (page?.hasMore ? total > loaded : total >= loaded) ? total : null;
}

export interface ExternalEvidenceZoneContentSlots { title: string; introduction: ReactNode; references: ReactNode; toolbar: ToolbarProps; actions: ReactNode; children: ReactNode }
export interface ExternalEvidenceZoneContentProps {
  id: string;
  /** Compose the same reading slots while the entry's access read is pending. */
  enabled?: boolean;
  onCard(card: EvidenceZoneCard): void;
  render?: (slots: ExternalEvidenceZoneContentSlots) => ReactNode;
}
export interface ExternalEvidenceZonePreviewProps {
  id: string;
  enabled?: boolean;
  showIntroduction?: boolean;
  onCard(card: EvidenceZoneCard): void;
  onShowAll(): void;
}

/**
 * Anatomy: provider introduction and source actions before the evidence list, with independent companion references.
 * Variants: embeddable body with Toolbar, or caller-composed slots for a standalone shell.
 * States: description, evidence and authoritative account membership read independently; unknown membership never offers a follow mutation.
 * Hit area: shared Buttons and full evidence titles.
 * Keyboard: Toolbar and native controls; dialogs retain focus and discard protection.
 * Long content: readable prose and incremental evidence pages, identified by kind and id.
 * Theme: existing paper and text roles.
 * Responsive: host-owned width with references beside the full flow or after the evidence.
 * Verification: EvidenceZonePage.test.tsx covers introduction-before-list composition, refresh, identities and session isolation.
 */
export function ExternalEvidenceZoneContent(props: ExternalEvidenceZoneContentProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <ZoneContent key={`${generation}:${props.id}`} {...props} />;
}

function ZoneContent({ id, onCard, render, enabled = true }: ExternalEvidenceZoneContentProps) {
  const historyKey = useEvidenceZoneHistoryKey(`reader:${id}`);
  const saved = readZoneReaderPosition(historyKey);
  const [sort, setSort] = useState(saved?.sort ?? "new");
  const [query, setQuery] = useState(saved?.query ?? "");
  const [page, setPage] = useState(saved?.page ?? 1);
  const [slices, setSlices] = useState<EvidenceZoneReaderPosition["slices"]>(saved?.slices ?? { key: "", pages: new Map() });
  useLayoutEffect(() => {
    rememberZoneReaderPosition(historyKey, { sort, query, page, slices });
  }, [historyKey, sort, query, page, slices]);
  const [dialog, setDialog] = useState<"followers" | "feedback" | null>(null);
  const info = useEvidenceZoneData(`info:${id}:full`, async signal => readEvidenceZoneInfo(await evidenceZoneRequest("info", { id }, signal), id), { sharedScope: SOURCE_ZONE_CACHE, enabled });
  const relationship = useEvidenceZoneData(`directory:relationship:${id}`, async signal => {
    const [owned, followed] = await Promise.all([evidenceZoneRequest("mine", {}, signal), evidenceZoneRequest("following", {}, signal)]);
    return readEvidenceZoneRelationship(id, owned, followed);
  }, { sharedScope: SOURCE_ZONE_CACHE, enabled });
  const cardsPrefix = `cards:${id}:${sort}:`;
  const result = useEvidenceZoneData(`${cardsPrefix}${page}`, signal => evidenceZoneRequest("cards", { id, sort, pageNum: page, pageSize: 20 }, signal).then(data => evidenceCardsPage(data, page, 20)), { sharedScope: SOURCE_ZONE_CACHE, enabled });
  const listKey = `${id}:${sort}`;
  useEffect(() => {
    if (!result.data) return;
    setSlices(previous => {
      const pages = new Map(previous.key === listKey && page !== 1 ? previous.pages : []);
      pages.set(page, result.data!.items);
      return { key: listKey, pages };
    });
  }, [result.data, page, listKey]);
  const cards = useMemo(() => {
    const pages = new Map(slices.key === listKey ? slices.pages : []);
    if (result.data) pages.set(page, result.data.items);
    const byId = new Map<string, EvidenceZoneCard>();
    for (const [, rows] of [...pages].filter(([number]) => number <= page).sort(([a], [b]) => a - b)) {
      for (const card of rows) byId.set(externalEvidenceCardKey(card), card);
    }
    return [...byId.values()];
  }, [slices, listKey, page, result.data]);
  const zone = info.data ? { ...info.data, ...relationship.data } : undefined;
  const infoPending = !enabled || (info.loading && !zone);
  const filter = query.trim().toLowerCase();
  const filtered = cards.filter(card => !filter || `${card.title} ${card.summary} ${card.source}`.toLowerCase().includes(filter));
  const total = confirmedEvidenceTotal(result.data, cards.length);
  const count = filter && (result.data || cards.length)
    ? `匹配 ${formatCount(filtered.length)} 条证据`
    : total !== null ? `${formatCount(total)} 条证据`
      : cards.length ? `已加载 ${formatCount(cards.length)} 条证据` : undefined;
  const sortChanged = (next: string | null) => { const value = next ?? "new"; if (value !== sort) { setPage(1); setSort(value); setQuery(""); } };
  const actions = zone ? relationship.data
    ? <ExternalEvidenceZoneFollowButton zone={zone} refreshing={relationship.loading} disabled={Boolean(relationship.error)} />
    : <Button variant="secondary" size="sm" loading={relationship.loading} disabled>关注状态</Button> : infoPending ? <span aria-hidden="true" className="h-sm w-16 rounded bg-surface-2 motion-safe:animate-pulse" /> : undefined;
  const toolbar: ToolbarProps = {
      label: "证据卡片筛选与搜索",
      className: "evidence-zone-toolbar [&_[aria-pressed=true]]:bg-accent-soft [&_[aria-pressed=true]]:text-accent",
      stackSearchOnNarrow: true,
      filters: [{ kind: "chips", label: "证据排序", options: SORTS, value: sort, neutral: "new", pinned: true, scroll: true, quiet: true, onChange: sortChanged }],
      search: { label: "在已加载证据中搜索", placeholder: "搜索已加载的证据", value: query, onChange: setQuery, onClear: () => setQuery("") },
  };
  const introduction = (content: ReactNode) => <>
    {Boolean(info.error) && !(result.error && evimedSearchFailure(result.error).action === "login") && <EvidenceZoneError error={info.error} retry={info.reload} retained={!!zone} />}
    {Boolean(relationship.error) && !info.error && !(result.error && evimedSearchFailure(result.error).action === "login") && <EvidenceZoneError error={relationship.error} retry={relationship.reload} retained />}
    {(zone || infoPending) && <div className="space-y-4 pb-4">
      {content}
      {zone ? <div className="flex flex-wrap items-center gap-3">
        <Button variant="text" size="sm" disabled={!relationship.data || (!zone.followed && !zone.mine)} onClick={() => setDialog("followers")}>{zone.followers === null ? "关注者" : `${zone.followers.toLocaleString("zh-CN")} 人关注`}</Button>
        <Button variant="text" size="sm" onClick={() => setDialog("feedback")}>反馈</Button>
      </div> : <div aria-hidden="true" className="flex h-sm items-center gap-3 motion-safe:animate-pulse"><span className="h-3 w-16 rounded bg-surface-2" /><span className="h-3 w-8 rounded bg-surface-2" /></div>}
    </div>}
  </>;
  const children = <>
    <Section title="证据卡片" count={count} className="mt-2" headingClassName="text-body leading-6">
      {Boolean(result.error) && <EvidenceZoneError error={result.error} retry={result.reload} retained={cards.length > 0} />}
      {!enabled || (result.loading && cards.length === 0) ? <EvidenceZoneSkeleton /> : !result.error && filtered.length === 0 ? <EmptyState icon={BookOpen} title={query ? "已加载的证据中没有匹配结果" : "暂无证据"} description={query ? "清除搜索条件，或加载更多证据后再搜索。" : undefined}
        action={query ? <Button variant="secondary" onClick={() => setQuery("")}>清除搜索</Button> : undefined} reason={!query ? "该专区尚未发布证据。" : undefined} />
        : <ExternalEvidenceZoneCards cards={filtered} onCard={onCard} busy={result.loading} />}
      {result.data?.hasMore && <ShowMore remaining={total === null ? null : total - cards.length} unit="条证据" loading={result.loading} onMore={() => { if (!result.loading) setPage(value => value + 1); }} />}
    </Section>
    {dialog === "feedback" && createPortal(<EvidenceZoneFeedbackDialog id={id} onClose={() => setDialog(null)} />, document.body)}
    {dialog === "followers" && createPortal(<EvidenceZoneFollowersDialog id={id} onClose={() => setDialog(null)} onCard={card => { setDialog(null); onCard(card); }} />, document.body)}
  </>;
  return <EvidenceZoneIntroduction zone={zone} loading={infoPending} render={({ introduction: content, references }) => {
    const context = introduction(content);
    if (render) return render({ title: zone?.title ?? "证据专区", introduction: context, references, toolbar, actions, children });
    return <EvidenceZoneReadingLayout references={references}>
      {context}<div className="py-4"><Toolbar {...toolbar} actions={<>{toolbar.actions}{actions}</>} /></div>{children}
    </EvidenceZoneReadingLayout>;
  }} />;
}

/**
 * Anatomy: the first three provider records and an explicit route to the complete evidence list.
 * Variants: embeddable overview without a second page shell or navigation layer.
 * States: loading, confirmed empty and recoverable failure stay distinct.
 * Hit area: shared title and view-all Buttons.
 * Keyboard: native buttons preserve the surrounding page's tab order.
 * Long content: shared readable excerpts with the complete record available on activation.
 * Theme: shared evidence rows and semantic text roles.
 * Responsive: reference layout follows the available preview width, including a narrow native overview.
 * Verification: EvidenceZonePage.test.tsx covers actual records, unknown counts and login recovery.
 */
export function ExternalEvidenceZonePreview(props: ExternalEvidenceZonePreviewProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <ZonePreview key={`${generation}:${props.id}`} {...props} />;
}

function ZonePreview({ id, onCard, onShowAll, showIntroduction = false, enabled = true }: ExternalEvidenceZonePreviewProps) {
  const info = useEvidenceZoneData(`${id}:preview-info:${showIntroduction}`, signal => showIntroduction
    ? evidenceZoneRequest("info", { id }, signal).then(data => readEvidenceZoneInfo(data, id)) : Promise.resolve(null), { enabled });
  const result = useEvidenceZoneData(`${id}:preview`, signal => evidenceZoneRequest("cards", { id, sort: "new", pageNum: 1, pageSize: 3 }, signal).then(data => evidenceCardsPage(data, 1, 3)), { enabled });
  const cards = useMemo(() => [...new Map((result.data?.items ?? []).map(card => [externalEvidenceCardKey(card), card])).values()].slice(0, 3), [result.data]);
  const total = confirmedEvidenceTotal(result.data, cards.length);
  const credentialError = [info.error, result.error].find(error => error && evimedSearchFailure(error).action === "login");
  if (credentialError) return <EvidenceZoneError error={credentialError} retry={() => { info.reload(); result.reload(); }} retained />;
  return <EvidenceZoneIntroduction zone={showIntroduction ? info.data ?? undefined : undefined} loading={showIntroduction && (!enabled || info.loading)} render={({ introduction, references }) => <EvidenceZoneReadingLayout references={references}>
    {showIntroduction && <div className="mb-6 border-b border-border pb-5">
      {Boolean(info.error) && <EvidenceZoneError error={info.error} retry={info.reload} retained={!!info.data} />}
      {introduction}
    </div>}
    {Boolean(result.error) && <EvidenceZoneError error={result.error} retry={result.reload} retained={!!result.data} />}
    {!enabled || (!result.data && result.loading) ? <EvidenceZoneSkeleton count={3} /> : result.data && cards.length === 0 ? <EmptyState icon={BookOpen} title="暂无证据" reason="该专区尚未发布证据。" /> : <ExternalEvidenceZoneCards cards={cards} onCard={onCard} busy={result.loading} />}
    {result.data && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <span className="text-caption text-text-3">{total !== null ? `共 ${formatCount(total)} 条证据` : cards.length ? `已展示 ${formatCount(cards.length)} 条证据` : "最新发布"}</span>
      <Button variant="text" size="sm" onClick={onShowAll}>查看全部证据</Button>
    </div>}
  </EvidenceZoneReadingLayout>} />;
}
