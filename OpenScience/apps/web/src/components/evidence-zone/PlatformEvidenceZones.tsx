import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, ArrowRight, ListTree, RefreshCw, SlidersHorizontal } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { FrontierSearchBar } from "@/components/frontier/FrontierSearchBar";
import { FrontierColumns, FrontierNavigation } from "@/components/frontier/FrontierSidebar";
import type { FrontierZoneFilter } from "@/components/frontier/FrontierZoneFilters";
import { directoryZones, useZoneDirectory } from "@/components/frontier/EvidenceZoneDirectory";
import { PLATFORM_ZONE_CATALOGUE, PLATFORM_ZONE_TERMS, buildZoneDefinition, directoryEntriesForZone } from "@/components/frontier/platformZoneCatalogue";
import { zonePath } from "@/components/frontier/zoneLinks";
import { useEvidenceScope } from "@/components/frontier/useEvidenceScope";
import { ZoneCardBlock } from "@/components/frontier/zone/ZoneCardBlock";
import { EvidenceZoneError, EvidenceZoneSkeleton } from "./EvidenceZoneStates";
import { EvidenceZoneDirectoryCard, EvidenceZoneDirectoryGrid } from "./EvidenceZoneDirectoryCard";
import { CATALOGUE_KINDS, PlatformZoneCatalogueBrowser, type CatalogueKind } from "./PlatformZoneCatalogueBrowser";
import { useEvidenceZoneData } from "./useEvidenceZoneData";
import { useSourceEvidenceDirectory } from "./useSourceEvidenceDirectory";
import { mergeEvidenceZoneDirectory, type EvidenceDirectoryEntry } from "./mergeEvidenceZoneDirectory";
import { ExternalEvidenceZoneFollowButton } from "./ExternalEvidenceZoneFollowButton";
import { EvidenceZoneScrollPosition, useEvidenceZoneWindow } from "./evidenceZoneHistory";
import { EVIDENCE_ZONE_RANKINGS } from "./evidenceZoneRankings";
import { linkedEvidenceLocation } from "@/lib/evidenceZoneNavigation";
import { ShowMore } from "@/components/ui/ShowMore";
import { Button, buttonClasses } from "@/components/ui/Button";
import { DataTable, type DataColumn } from "@/components/ui/DataTable";
import { Drawer } from "@/components/ui/Drawer";
import { Disclosure } from "@/components/ui/Disclosure";
import { Input, Textarea } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Section } from "@/components/ui/Section";
import { Tag } from "@/components/ui/Tag";
import { Toolbar, type ToolbarProps, type ToolbarSearch } from "@/components/ui/Toolbar";
import { EmptyState } from "@/components/cards/EmptyState";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { downloadInlineArtifact } from "@/lib/artifactFile";
import { webErrorMessage } from "@/lib/apiClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { fetchZone, fetchZoneItems, fetchZoneCards, previewZone, type ZoneSummary, type ZoneDefinition, type ZonePreview } from "@/lib/evidenceTopicClient";
import type { FrontierItem } from "@/lib/frontierClient";

const WORKSPACE_VIEWS = [{ value: "rules", label: "匹配规则" }, { value: "results", label: "内容匹配" }] as const;
type PlatformView = "directory" | "catalogue" | typeof WORKSPACE_VIEWS[number]["value"];
const KIND = { discipline: "学科", specialty: "诊疗科目", disease: "疾病", extension: "平台扩展" };

/**
 * Anatomy: one native/source-zone directory, catalogue browser, comparison drawer and matching workspace.
 * Variants: directory, matching rules and matching results share the Frontier shell.
 * States: independent source reads, retained partial results, confirmed ownership and current follow membership.
 * Hit area: canonical card links and independent matching/follow controls.
 * Keyboard: shared navigation, buttons, tables and focus-managed drawers.
 * Long content: full titles wrap; one incremental window follows identity-based deduplication.
 * Theme: existing neutral card surfaces, rounded controls and semantic tokens.
 * Responsive: adaptive card grid and the shared compact Frontier navigation.
 * Verification: PlatformEvidenceZones.test.tsx, UnifiedEvidenceZoneLibrary.test.tsx and authenticated responsive checks.
 */
export function PlatformEvidenceZones({ toolbar, onCreate }: { toolbar: ToolbarProps; compactNavigation?: boolean; onCreate?: () => void }) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (!params.has("classification")) return;
    setParams(current => { const next = new URLSearchParams(current); next.delete("classification"); return next; }, { replace: true });
  }, [params, setParams]);
  const view: PlatformView = params.get("platformView") === "rules" ? "rules" : params.get("platformView") === "results" ? "results" : params.get("libraryView") === "catalogue" || params.get("platformView") === "catalogue" || params.has("standard") ? "catalogue" : "directory";
  const browsing = view === "directory" || view === "catalogue";
  const standard = params.get("standard") ?? "";
  const q = params.get("q") ?? "";
  const [searchDraft, setSearchDraft] = useState(q);
  useEffect(() => { setSearchDraft(q); }, [q]);
  const rank = EVIDENCE_ZONE_RANKINGS.some(item => item.value === params.get("rank")) ? params.get("rank")! : "recommend";
  const source = useSourceEvidenceDirectory({ query: view === "catalogue" ? "" : q, rank: view === "catalogue" ? "recommend" : rank, enabled: browsing });
  const changeRank = (value: string) => {
    if (value === rank) return;
    setParams(current => {
      const next = new URLSearchParams(current);
      next.set("rank", value);
      next.delete("q");
      return next;
    });
  };
  const state = useZoneDirectory({ view: "recommended", specialty: "", query: "" });
  const zones = state.directory ? [...new Map(directoryZones(state.directory).map(zone => [zone.id, zone])).values()] : [];
  const associations = new Map(zones.map(zone => [zone.id, directoryEntriesForZone(zone)]));
  const rows = zones.filter(zone => `${zone.title} ${zone.scope} ${zone.keywords.join(" ")}`.toLowerCase().includes(q.toLowerCase()) && (!standard || (standard === "unmapped" ? associations.get(zone.id)?.length === 0 : associations.get(zone.id)?.some(match => match.entry.id === standard))));
  const entries = mergeEvidenceZoneDirectory(rows, source.rows, source.linkByTopic);
  const window = useEvidenceZoneWindow(entries, JSON.stringify([q, rank]));
  const catalogueZones = mergeEvidenceZoneDirectory(zones, source.rows, source.linkByTopic).map(item => ({
    id: `${item.kind}:${item.zone.id}`, title: item.zone.title,
    keywords: item.kind === "native" ? item.zone.keywords : [],
    specialties: item.kind === "native" ? item.zone.specialties : [], entry: item,
  }));
  const sourceErrors = new Map<string, { error: unknown; retries: Array<() => void> }>();
  for (const read of Object.values(source.reads)) {
    if (!read.error) continue;
    const key = webErrorMessage(read.error, { fallback: "证据专区暂时无法加载，请重试。" });
    const group = sourceErrors.get(key) ?? { error: read.error, retries: [] };
    group.retries.push(read.reload); sourceErrors.set(key, group);
  }
  const loaded = Boolean(state.directory) || source.ready;
  const loading = state.loading || source.loading;
  const reload = () => { state.retry(); source.reload(); };
  const selected = zones.find(zone => zone.id === params.get("platformZone")) ?? rows[0] ?? zones[0];
  const [detailState, setDetailState] = useState<{ generation: number; zone: ZoneSummary } | null>(null);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const detail = detailState?.generation === generation ? detailState.zone : null;
  const setDetail = (zone: ZoneSummary | null) => { setComparisonOpen(false); setDetailState(zone ? { generation, zone } : null); };
  const setParam = (key: string, value: string) => setParams(current => { const next = new URLSearchParams(current); if (value) next.set(key, value); else next.delete(key); return next; });
  const openWorkspace = (zone: ZoneSummary, nextView: PlatformView) => { setComparisonOpen(false); setParams(current => { const next = new URLSearchParams(current); next.set("platformZone", zone.id); next.set("platformView", nextView); return next; }); };
  const entry = PLATFORM_ZONE_CATALOGUE.find(item => item.id === standard);
  const catalogueKind: CatalogueKind = entry?.kind ?? CATALOGUE_KINDS.find(item => item.value === params.get("catalogueKind"))?.value ?? "specialty";
  const changeView = (nextView: string) => setParams(current => {
    const next = new URLSearchParams(current); next.set("platformView", nextView);
    if (nextView === "directory") { next.delete("libraryView"); next.delete("standard"); next.delete("platformZone"); next.delete("catalogueKind"); }
    return next;
  });
  const browseCatalogue = (kind: string) => setParams(current => {
    const next = new URLSearchParams(current);
    if (next.get("platformView") !== "catalogue") next.set("libraryView", "catalogue");
    next.set("catalogueKind", kind);
    next.delete("standard");
    return next;
  });
  const selectCatalogueEntry = (id: string) => {
    if (!id) { browseCatalogue(catalogueKind); return; }
    setParams(current => {
      const next = new URLSearchParams(current);
      next.set("standard", id);
      if (id === "unmapped") next.delete("q");
      return next;
    });
  };
  const renderNativeZone = (zone: ZoneSummary) => <EvidenceZoneDirectoryCard key={`native:${zone.id}`} to={zonePath(zone)} state={{ evidenceFrom: { to: `/app/frontier?${params}`, label: "证据专区" } }} title={zone.title} description={zone.scope}
    badge={<Tag>{zone.specialties[0]?.label ?? zone.group ?? "专题"}</Tag>}
    meta={<span>近 7 天 {zone.counts.week} 条{zone.cards > 0 ? ` · ${zone.cards} 张卡片` : ""}</span>}
    actions={<Button size="sm" variant={zone.following ? "text" : "secondary"} loading={state.busy === zone.id} disabled={state.loading} onClick={() => void state.follow(zone)}>{zone.following ? "已关注" : "关注"}</Button>} />;
  const renderEntry = (item: EvidenceDirectoryEntry) => {
    if (item.kind === "native") return renderNativeZone(item.zone);
    const { zone, link } = item;
    const href = link ? linkedEvidenceLocation(link) : `/app/evidence-zone?${new URLSearchParams({ ...Object.fromEntries(params), zone: zone.id })}`;
    const membership = source.reads.membership;
    return <EvidenceZoneDirectoryCard key={`source:${zone.id}`} title={zone.title} to={href} state={{ evidenceFrom: { to: `/app/frontier?${params}`, label: "证据专区" } }} logo={zone.logo} description={zone.description}
      badge={zone.tags.length ? <Tag>{zone.tags[0]}</Tag> : undefined}
      meta={<span>{[zone.evidenceCount !== null && zone.evidenceCount > 0 ? `${zone.evidenceCount.toLocaleString("zh-CN")} 条证据` : "", zone.followers !== null ? `${zone.followers} 人关注` : ""].filter(Boolean).join(" · ")}</span>}
      actions={zone.followStatus === undefined ? <Button variant="secondary" size="sm" loading={membership.loading} disabled>关注状态</Button> : <ExternalEvidenceZoneFollowButton zone={{ ...zone, followed: zone.followStatus }} refreshing={source.reads.directory.loading || membership.loading} disabled={Boolean(source.reads.directory.error || membership.error)} />} />;
  };
  const zoneFilter: FrontierZoneFilter | undefined = view === "directory"
    ? { label: "推荐排序", value: rank, options: EVIDENCE_ZONE_RANKINGS, onChange: changeRank, resetValue: "recommend" }
    : view === "catalogue" ? { label: "分类方式", value: catalogueKind, options: CATALOGUE_KINDS, onChange: browseCatalogue } : undefined;
  const zoneSearch: ToolbarSearch = {
    value: view === "catalogue" ? q : searchDraft,
    onChange: value => { setSearchDraft(value); if (view === "catalogue") setParam("q", value); },
    onSubmit: () => setParam("q", searchDraft.trim()),
    onClear: () => { setSearchDraft(""); setParam("q", ""); },
    label: "搜索专区",
    placeholder: view === "catalogue" ? "搜索目录或相关专题" : "搜索专区、疾病或治疗主题",
  };
  const exportDirectory = () => downloadInlineArtifact(JSON.stringify({ exportedAt: new Date().toISOString(), catalogue: PLATFORM_ZONE_CATALOGUE, vocabulary: PLATFORM_ZONE_TERMS, zones: zones.map(zone => ({ id: zone.id, url: zonePath(zone), title: zone.title, scope: zone.scope, keywords: zone.keywords, associations: associations.get(zone.id), associationStatus: "proposed" })) }, null, 2), "evimed-platform-zone-directory.json");
  const columns: DataColumn<ZoneSummary>[] = [
    { key: "zone", header: "现有专区", rowHeader: true, width: "w-56", cell: zone => <div className="space-y-2"><Link to={zonePath(zone)} state={{ evidenceFrom: { to: `/app/frontier?${params}`, label: "证据专区" } }} className="rounded text-link font-semibold hover:underline underline-offset-4">{zone.title}</Link><div className="text-meta text-text-3">近 7 天 {zone.counts.week} 条{zone.cards > 0 ? ` · 证据卡片 ${zone.cards} 张` : ""}</div><Button size="sm" variant="text" loading={state.busy === zone.id} disabled={state.loading} onClick={() => void state.follow(zone)}>{zone.following ? "取消关注" : "关注专区"}</Button></div> },
    { key: "standard", header: "对应的标准目录条目", cell: zone => <div className="space-y-2">{associations.get(zone.id)?.length ? associations.get(zone.id)!.map(({ entry: item }) => <div key={item.id} className="text-ui">{KIND[item.kind]} · {item.name}<div className="text-meta text-text-3">{item.code ?? (item.kind === "extension" ? "平台扩展" : "代码待核对")} · {item.version}</div></div>) : <Tag tone="warn">待关联目录</Tag>}<button type="button" className="rounded text-link hover:underline underline-offset-4" onClick={() => setDetail(zone)}>查看关联依据</button></div> },
    { key: "conditions", header: "匹配条件", cell: zone => <div className="space-y-2"><p>{zone.scope || "尚未提供内容范围"}</p><div className="flex flex-wrap gap-1">{zone.keywords.map(term => <Tag key={term}>{term}</Tag>)}</div></div> },
    { key: "action", header: "处理事项", width: "w-40", cell: zone => <div className="flex flex-col items-start gap-2"><Button size="sm" variant="text" onClick={() => openWorkspace(zone, "rules")}>核对匹配条件</Button><Button size="sm" variant="text" onClick={() => openWorkspace(zone, "results")}>查看关联内容<ArrowRight size={16} aria-hidden="true" /></Button></div> },
  ];
  const navigation = <FrontierNavigation toolbar={toolbar} zoneFilter={zoneFilter} />;
  return <PageShell title={view === "catalogue" ? "临床专区" : browsing ? "证据专区" : selected?.title ?? "证据专区"} titleVariant="compact" documentTitle={view === "catalogue" ? "临床专区" : "证据专区"} width="wide" spacing="compact"
    fullWidthStickyChrome={browsing}
    back={!browsing ? <Button variant="text" size="sm" onClick={() => changeView("directory")}><ArrowLeft size={16} aria-hidden="true" />证据专区</Button> : undefined}
    actionPlan={browsing ? { primary: onCreate ? { id: "create-zone", label: "新建专区", onSelect: onCreate } : undefined, overflow: [{ id: "zone-mapping", label: "目录对照与匹配", icon: ListTree, onSelect: () => setComparisonOpen(true), disabled: !zones.length }, { id: "refresh-zones", label: "刷新专区", icon: RefreshCw, onSelect: reload, loading }, { id: "export-zones", label: "导出专区对照表", onSelect: exportDirectory, disabled: !zones.length }] } : { secondary: selected ? [{ id: "open-zone", label: "查看主题总览", to: zonePath(selected) }] : [] }}
    tabs={!browsing ? { label: "证据专区视图", items: WORKSPACE_VIEWS, value: view, onChange: changeView } : undefined}
    contextBar={browsing ? stuck => <FrontierSearchBar expanded={stuck} search={zoneSearch} navigationControl={<aside aria-label="前沿动态分类" data-frontier-page-navigation="" className="min-w-0">{navigation}</aside>} /> : undefined}>
    <EvidenceZoneScrollPosition />
    <FrontierColumns navigation={browsing ? undefined : navigation}>
      <div className="space-y-5">
        {state.error && <EvidenceZoneError error={state.error} retry={state.retry} retained={loaded} />}
        {browsing && [...sourceErrors].map(([message, group]) => <EvidenceZoneError key={message} error={group.error} retry={() => group.retries.forEach(retry => retry())} retained={loaded} />)}
        {view === "directory" ? <Section title="发现专业领域" count={loaded ? `${entries.length} 个专区${loading ? " · 更新中" : source.ready && state.directory ? "" : " · 部分已加载"}` : undefined}>

          {!entries.length && loading ? <EvidenceZoneSkeleton variant="directory" /> : entries.length ? <>
            <EvidenceZoneDirectoryGrid label="证据专区">{window.visible.map(renderEntry)}</EvidenceZoneDirectoryGrid>
            <ShowMore remaining={window.remaining} unit="个专区" onMore={window.more} />
          </> : state.directory && source.ready ? <EmptyState title={q ? "没有符合条件的专区" : "暂无已发布的专区"} action={q ? <Button variant="secondary" onClick={() => setParam("q", "")}>清除筛选</Button> : undefined} /> : null}
        </Section> : !loaded && loading ? <EvidenceZoneSkeleton variant="directory" directoryColumns={view === "catalogue" ? "auto" : "two"} /> : loaded && <>
          {view === "catalogue" ? <PlatformZoneCatalogueBrowser kind={catalogueKind} selected={entry} showUnmapped={standard === "unmapped"} query={q} zones={catalogueZones} onSelect={selectCatalogueEntry} renderZones={items => <EvidenceZoneDirectoryGrid label="证据专区" columns="auto">{items.map(item => renderEntry(item.entry))}</EvidenceZoneDirectoryGrid>} />
          : selected ? <PlatformZoneWorkspace key={`${generation}:${selected.id}`} zone={selected} view={view} onView={next => setParam("platformView", next)} /> : <EmptyState title="暂无可核对的专区" action={<Button variant="secondary" onClick={state.retry}>重新加载</Button>} />}
        </>}
      </div>
    </FrontierColumns>
    {comparisonOpen && <Drawer title="专区目录对照" description="按现有主题整理，查看各目录条目及关联依据。" widthClassName="max-w-6xl" onClose={() => setComparisonOpen(false)} footer={<Button variant="secondary" onClick={exportDirectory}>导出专区对照表</Button>}><DataTable label="证据专区对照表" columns={columns} rows={rows} rowKey={zone => zone.id} minWidth="min-w-[46rem]" /></Drawer>}
    {detail && <Drawer title={detail.title} onClose={() => setDetail(null)} description="目录关联依据">
      <div className="space-y-5 text-ui"><p>{detail.scope}</p>{directoryEntriesForZone(detail).map(({ entry: item, reason }) => <Section key={item.id} title={`${KIND[item.kind]} · ${item.name}`}><div className="space-y-2"><p>{reason}</p><p>{item.note}</p><a href={item.sourceUrl} target="_blank" rel="noreferrer" className="rounded text-link underline underline-offset-4">{item.code ?? "代码待核对"} · {item.version}</a></div></Section>)}<InlineAlert tone="info">目录关系依据专区现有主题整理，尚待逐项确认；原专区记录和地址保持不变。</InlineAlert><Link to={zonePath(detail)} className={buttonClasses({ variant: "secondary" })}>打开原专区<ArrowRight size={16} aria-hidden="true" /></Link></div>
    </Drawer>}
  </PageShell>;
}

type ResultRow = { item: FrontierItem; status: "current" | "candidate" | "borderline" };
const RESULT_LABELS = { current: "专区已收录", candidate: "条件召回", borderline: "待核对" };

/**
 * Anatomy: selected-zone criteria or real news/card results, with contextual reading.
 * Variants: rules and results; previews never mutate membership.
 * States: independently recoverable detail, news and supplier-card reads.
 * Hit area: explicit preview, source and reading actions.
 * Keyboard: labelled fields, native disclosures and shared drawer focus handling.
 * Long content: criteria grow; result tables scroll inside their available width.
 * Theme: shared form, panel, table and note primitives.
 * Responsive: paired criteria stack below the large breakpoint.
 * Verification: preview fidelity, identity isolation and provider recovery tests.
 */
function PlatformZoneWorkspace({ zone, view, onView }: { zone: ZoneSummary; view: "rules" | "results"; onView: (view: PlatformView) => void }) {
  const capture = useEvidenceScope(zone.id);
  const detail = useEvidenceZoneData(`zone:${zone.id}`, () => fetchZone(zone.id), { sharedScope: "native-zones" });
  const news = useEvidenceZoneData(`platform-items:${zone.id}`, () => fetchZoneItems(zone.id, { window: "all" }), { enabled: view === "results", sharedScope: "native-zones" });
  const cards = useEvidenceZoneData(`platform-cards:${zone.id}`, () => fetchZoneCards(zone.id), { enabled: view === "results", sharedScope: "native-zones" });
  const [draft, setDraft] = useState<ZoneDefinition | null>(null);
  const [keywordText, setKeywordText] = useState<string | null>(null);
  const definition = draft ?? (detail.data ? buildZoneDefinition(detail.data) : null);
  const editedKeywords = keywordText === null ? definition?.keywords ?? [] : [...new Set(keywordText.split(/[；;]/).map(label => label.trim()).filter(Boolean))].map(label => definition?.keywords.find(keyword => keyword.label === label) ?? { label, terms: [label] });
  const [preview, setPreview] = useState<{ data: ZonePreview; definition: ZoneDefinition } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [resultFilter, setResultFilter] = useState<string | null>(null);
  const [reading, setReading] = useState<ResultRow | null>(null);
  const previewRun = useRef(0);
  const run = async () => {
    if (!definition || busy) return;
    const current = capture();
    const request = ++previewRun.current;
    const submitted = structuredClone({ ...definition, keywords: editedKeywords });
    setBusy(true); setError(undefined);
    try {
      const data = await previewZone(submitted);
      if (current() && previewRun.current === request) { setPreview({ data, definition: submitted }); setResultFilter(null); onView("results"); }
    }
    catch (reason) { if (current() && previewRun.current === request) setError(reason); }
    finally { if (current() && previewRun.current === request) setBusy(false); }
  };
  const membershipsPending = news.loading && !news.data;
  const membershipsUnavailable = Boolean(news.error) && !news.data;
  const resultMap = new Map<string, ResultRow>();
  // Wait for initial zone memberships before merging preview recall so already-admitted items are never labeled as unverified candidates.
  if (!membershipsPending) {
    for (const item of preview?.data.borderline ?? []) resultMap.set(item.id, { item, status: "borderline" });
    for (const item of preview?.data.recent ?? []) resultMap.set(item.id, { item, status: "candidate" });
    for (const item of news.data?.items ?? []) resultMap.set(item.id, { item, status: "current" });
  }
  const results = [...resultMap.values()];
  const shown = results.filter(row => !resultFilter || row.status === resultFilter);
  const activeReading = reading ? resultMap.get(reading.item.id) ?? reading : null;
  const clues = (item: FrontierItem) => {
    const words = (preview?.definition ?? definition)?.keywords.flatMap(keyword => [keyword.label, ...keyword.terms]) ?? zone.keywords;
    const text = `${item.title} ${item.summary ?? ""}`.toLowerCase();
    return [...new Set(words.filter(word => word.length > 1 && text.includes(word.toLowerCase())))];
  };
  const exportResults = () => downloadInlineArtifact(JSON.stringify({ exportedAt: new Date().toISOString(), zoneId: zone.id, zoneUrl: zonePath(zone), conditions: preview?.definition ?? definition, news: results.map(row => ({ id: row.item.id, title: row.item.title, url: `/app/frontier/items/${encodeURIComponent(row.item.id)}`, status: row.status, titleAndSummaryTerms: clues(row.item) })), cards: cards.data ?? null, nextCursor: news.data?.nextCursor ?? null }, null, 2), "evimed-zone-matching-results.json");
  if (!detail.data) return detail.error ? <EvidenceZoneError error={detail.error} retry={detail.reload} /> : <EvidenceZoneSkeleton variant="rows" />;
  const columns: DataColumn<ResultRow>[] = [
    { key: "title", header: "资讯", rowHeader: true, cell: row => <div className="space-y-2"><Link to={`/app/frontier/items/${encodeURIComponent(row.item.id)}`} className="rounded text-link hover:underline underline-offset-4">{row.item.title}</Link><div className="text-meta text-text-3">{row.item.source.name}</div></div> },
    { key: "status", header: "归属状态", width: "w-32", cell: row => <Tag tone={row.status === "borderline" ? "warn" : "neutral"}>{RESULT_LABELS[row.status]}</Tag> },
    { key: "reason", header: "匹配线索", cell: row => <div className="space-y-2"><div className="flex flex-wrap gap-1">{clues(row.item).map(term => <Tag key={term}>{term}</Tag>)}</div><button type="button" className="rounded text-link hover:underline underline-offset-4" onClick={() => setReading(row)}>查看依据与原文</button></div> },
  ];
  return <div className="space-y-5">
    {Boolean(detail.error) && <EvidenceZoneError error={detail.error} retry={detail.reload} retained />}
    {Boolean(error) && <EvidenceZoneError error={error} retry={() => void run()} retained />}
    {view === "rules" ? <>
      <Section title="匹配条件" toolbar={<Button loading={busy} disabled={!definition || !definition.scope.trim() || editedKeywords.length < 2} onClick={() => void run()}><SlidersHorizontal size={16} aria-hidden="true" />校验匹配条件</Button>}>
        {definition ? <div className="space-y-4 rounded-panel border border-border bg-surface p-5">
          <Textarea label="内容范围" value={definition.scope} onChange={event => setDraft({ ...definition, scope: event.target.value })} />
          <Input label="核心主题" hint="用中文分号分隔；至少两个主题共同定义专区。" value={keywordText ?? definition.keywords.map(keyword => keyword.label).join("；")} onChange={event => setKeywordText(event.target.value)} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Textarea label="纳入条件" value={definition.include} onChange={event => setDraft({ ...definition, include: event.target.value })} />
            <Textarea label="排除条件" value={definition.exclude} onChange={event => setDraft({ ...definition, exclude: event.target.value })} />
          </div>
          <Disclosure summary="查看本专区的别名与缩写"><div className="flex flex-wrap gap-2">{editedKeywords.flatMap(keyword => keyword.terms).map((term, index) => <Tag key={`${term}:${index}`}>{term}</Tag>)}</div></Disclosure>
        </div> : <InlineAlert tone="info">当前专区未提供足够的公开匹配条件，可打开原专区查看范围与内容。</InlineAlert>}
      </Section>
      <Note action={<Link className={buttonClasses({ variant: "text", size: "sm" })} to={zonePath(zone)}>打开原专区</Link>}>{detail.data.definition ? "依据专区当前规则进行匹配召回校验。" : "依据公开主题与范围整理条件，完整规则尚未公开。"}本页调整只用于本次校验，不修改已有收录与关注关系；召回线索需结合原文核对主体与背景。</Note>
      <Disclosure summary="通用术语对照"><DataTable label="术语对照表" rows={PLATFORM_ZONE_TERMS} rowKey={term => term.name} columns={[{ key: "name", header: "统一主题", rowHeader: true, cell: term => term.name }, { key: "aliases", header: "别名与缩写", cell: term => term.aliases.join("、") }, { key: "parent", header: "上位主题", cell: term => term.parent ? `${term.parent}（包含关系）` : "独立主题" }]} /></Disclosure>
    </> : <>
      <Section title={`${zone.title} · 资讯`} count={membershipsPending ? undefined : shown.length} toolbar={<Toolbar label="内容归属筛选" filters={[{ kind: "select", label: "归属状态", allLabel: "全部资讯", value: resultFilter, options: Object.entries(RESULT_LABELS).map(([value, label]) => ({ value, label })), onChange: setResultFilter, pinned: true }]} actionPlan={{ secondary: [{ id: "export-matches", label: "导出匹配结果", onSelect: exportResults, disabled: membershipsPending || (!news.data && !cards.data) }] }} />}>
        <Note action={<Button variant="text" size="sm" onClick={() => onView("rules")}>调整匹配条件</Button>}>{preview ? membershipsPending ? `近 30 天匹配召回 ${preview.data.count30} 条，正在核对专区当前已收录资讯。` : membershipsUnavailable ? `近 30 天匹配召回 ${preview.data.count30} 条；当前已收录资讯暂未加载，下方仅展示本次召回结果，收录状态待重新加载核对。` : `近 30 天匹配召回 ${preview.data.count30} 条，下面展示最新匹配结果与当前已收录资讯。` : "当前已收录资讯使用专区原有匹配结果。"}标题与摘要中的命中词仅作为核对线索。</Note>
        {Boolean(news.error) && !membershipsPending && <EvidenceZoneError error={news.error} retry={news.reload} retained={Boolean(news.data || preview)} />}
        <DataTable label="专区内容匹配结果" columns={columns} rows={shown} rowKey={row => row.item.id} state={membershipsPending ? "loading" : "content"} emptyText="当前条件下暂无资讯，可调整匹配条件或到原专区查看。" />
        {news.data?.nextCursor && <div className="mt-3"><Link to={`${zonePath(zone)}?tab=items`} className={buttonClasses({ variant: "text", size: "sm" })}>查看专区全部资讯<ArrowRight size={16} aria-hidden="true" /></Link></div>}
      </Section>
      <Section title="证据卡片" count={cards.data?.length}>
        {cards.error ? <EvidenceZoneError error={cards.error} retry={cards.reload} retained={Boolean(cards.data)} /> : null}
        {cards.loading && !cards.data ? <EvidenceZoneSkeleton variant="cards" count={2} /> : cards.data?.length ? <ul className="space-y-3">{cards.data.map(card => <ZoneCardBlock key={`${card.provider}:${card.id}`} card={card} from={{ to: `/app/frontier?view=zones&scope=recommended&platformView=results&platformZone=${encodeURIComponent(zone.id)}`, label: "证据专区" }} />)}</ul> : !cards.error && <Note action={<Button variant="text" size="sm" onClick={cards.reload}>刷新卡片</Button>}>当前专区暂无可展示的证据卡片。</Note>}
      </Section>
    </>}
    {activeReading && <Drawer title="匹配依据" onClose={() => setReading(null)}><div className="space-y-5 text-ui"><h2 className="text-section font-semibold">{activeReading.item.title}</h2><Tag>{RESULT_LABELS[activeReading.status]}</Tag><p>{activeReading.item.summary || "暂无摘要，请查看原文。"}</p><Section title="标题与摘要中的主题词"><div className="flex flex-wrap gap-2">{clues(activeReading.item).map(term => <Tag key={term}>{term}</Tag>)}</div>{!clues(activeReading.item).length && <p>未发现直接命中词，需要查看原文中的研究对象与干预措施。</p>}</Section><InlineAlert tone="info">{activeReading.status === "current" ? "该资讯已由专区原有流程收录，暂无单条匹配的详细说明。" : "这是本次条件召回的匹配内容，完整收录状态请在原专区核对；本次校验不会修改收录。"}主题词出现不等于内容主体符合条件。</InlineAlert><Link to={`/app/frontier/items/${encodeURIComponent(activeReading.item.id)}`} className={buttonClasses({ variant: "primary" })}>阅读资讯<ArrowRight size={16} aria-hidden="true" /></Link></div></Drawer>}
  </div>;
}
