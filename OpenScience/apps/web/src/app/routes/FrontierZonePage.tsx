import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { CalendarClock, ChevronDown, Layers, Link2, RotateCw, SearchX } from "lucide-react";
import { WebApiError, webErrorMessage } from "@/lib/apiClient";
import {
  NotTopicZoneError,
  deleteZone,
  fetchZone,
  fetchZoneCards,
  fetchZoneOverview,
  followZone,
  moduleHasContent,
  updateZone,
  type ZoneDetail,
  type ZoneOverview as ZoneOverviewData,
} from "@/lib/evidenceTopicClient";
import { frontierAbsence, useFrontierFeature } from "@/lib/frontierClient";
import { sanitizeRuntimeUiHistoryState, prepareRuntimeUiIntent, newRuntimeUiIntent } from "@/lib/runtimeUiNavigation";
import { toast } from "@/lib/toast";
import { useWide } from "@/lib/useMediaQuery";
import { ZoneSubscription } from "@/components/capsule/ZoneSubscription";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { PageShell, type PageTabs } from "@/components/layout/PageShell";
import { PageTitle } from "@/components/layout/PageTitle";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Note } from "@/components/ui/Note";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { EvidenceZoneAccess, EvidenceZoneLinkDialog } from "@/components/evidence-zone/EvidenceZoneAssociation";
import { EvidenceZoneCardReader } from "@/components/evidence-zone/EvidenceZoneCardReader";
import { ExternalEvidenceZoneContent, ExternalEvidenceZonePreview } from "@/components/evidence-zone/ExternalEvidenceZoneContent";
import { EvidenceZoneError } from "@/components/evidence-zone/EvidenceZoneStates";
import { invalidateEvidenceZoneData, useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { EvidenceZoneScrollPosition } from "@/components/evidence-zone/evidenceZoneHistory";
import { fetchEvidenceZoneLink, type EvidenceZoneLink } from "@/lib/evidenceZoneLinkClient";
import { EVIDENCE_ZONE_LIBRARY } from "@/lib/evidenceZoneNavigation";
import type { EvidenceZoneCard } from "@/lib/evimedEvidenceZoneClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { StateScreen } from "@/components/ui/StateScreen";
import { FrontierBack, evidenceFromState } from "@/components/frontier/FrontierBack";
import { FrontierSkeleton } from "@/components/frontier/FrontierSkeleton";
import { FrontierOffPage } from "@/components/frontier/FrontierStates";
import { LegacyZoneView } from "@/components/frontier/zone/LegacyZoneView";
import { ZoneCardBlock } from "@/components/frontier/zone/ZoneCardBlock";
import { ZoneHeader } from "@/components/frontier/zone/ZoneHeader";
import { ZoneItemsList, useItemsToolbar, useZoneItems } from "@/components/frontier/zone/ZoneItemsTab";
import { ZoneModules } from "@/components/frontier/zone/ZoneModules";
import { ZoneCoreWorkspace, ZoneInlineCoreWorkspace } from "@/components/frontier/zone/ZoneCoreWorkspace";
import { ZoneRail, railHasContent } from "@/components/frontier/zone/ZoneRail";
import type { ZoneEditorProps } from "@/components/frontier/zone/zoneEditor";
import {
  COLLECTING_BACKOFF_MS,
  FILL_TITLE,
  itemsHref,
  itemsParams,
  readItemsView,
  zonePath,
  zoneResearchDraft,
  zoneIsCollecting,
  zoneTabOf,
  type ZoneFill,
  type ZoneItemsView,
  type ZoneTab,
} from "@/components/frontier/zone/zoneText";
import { useZoneCreate } from "@/components/frontier/zone/useZoneCreate";
import { useZoneFrom } from "@/components/frontier/zone/useZoneFrom";
import { useEvidenceScope } from "@/components/frontier/useEvidenceScope";
import { UnifiedEvidenceZoneCreateDrawer } from "@/components/evidence-zone/UnifiedEvidenceZoneCreateDrawer";

/** The directory this page is one step down from. */
const DIRECTORY = "/app/frontier?view=zones";
const ZONE_TABS: PageTabs<ZoneTab>["items"] = [
  { value: "overview", label: "概览" },
  { value: "functions", label: "核心功能" },
  { value: "items", label: "动态" },
  { value: "cards", label: "证据卡片" },
];

function zoneTabParams(current: URLSearchParams, value: ZoneTab) {
  const next = new URLSearchParams(current);
  if (value === "overview") next.delete("tab"); else next.set("tab", value);
  if (value === "functions") {
    for (const key of ["function", "profile", "product", "indication", "evidenceType", "dossierView"]) next.delete(key);
  }
  return next;
}

/**
 * The drawer that creates and edits 我的专区 (`ZoneEditorDrawer`). The page is written against its props (`ZoneEditorProps`) and
 * takes it as `editor`, so a test can render the page without it.
 */
const ZONE_EDITOR: ComponentType<ZoneEditorProps> | null = UnifiedEvidenceZoneCreateDrawer;

/** One Chinese sentence for a refused zone request. */
function zoneErrorMessage(error: unknown): string {
  return webErrorMessage(error, {
    codes: {
      evidence_not_found: "这个专区已不存在。",
    },
    fallback: "暂时读不到这个专区，请稍后重试。",
  });
}

type ZoneState =
  | { kind: "loading" }
  | { kind: "ready"; zone: ZoneDetail }
  /** A zone of the old kind (a reader's container of result cards, a 循证 GEO product zone): its page is `LegacyZoneView`. */
  | { kind: "other" }
  | { kind: "not-offered" }
  | { kind: "missing" }
  | { kind: "off" }
  | { kind: "error"; message: string };

type OverviewState =
  | { kind: "loading" }
  | { kind: "ready"; overview: ZoneOverviewData }
  | { kind: "error"; message: string };

/**
 * Anatomy: canonical topic identity, scope, follow action and overview/items/cards views.
 * Variants: theme overview with related context, filtered news and linked/native evidence.
 * States: independently recoverable reads, collecting, empty, unavailable and retained results.
 * Hit area: existing follow/edit actions, source readers and scoped view/filter controls.
 * Keyboard: shared PageShell tabs, controls and focus-managed dialogs.
 * Long content: compact overview panels and full addressed news/card readers.
 * Theme: shared surfaces, rounded controls and semantic typography.
 * Responsive: wide overview with a contextual rail; phones stack the same content.
 * Verification: FrontierZonePage tests retain canonical IDs, sources, access and session boundaries.
 */
export function FrontierZonePage({ editor = ZONE_EDITOR }: { editor?: ComponentType<ZoneEditorProps> | null } = {}) {
  const feature = useFrontierFeature();
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const { zoneId = "", slug = "" } = useParams();
  if (feature === "off") return <FrontierOffPage />;
  // The server's detail route takes the id or the readable name in the same place.
  const ref = slug || zoneId;
  return <ZoneLoader key={`${generation}:${ref}`} reference={ref} ready={feature !== "loading"} editor={editor} />;
}

function ZoneLoader({ reference, ready, editor }: { reference: string; ready: boolean; editor: ComponentType<ZoneEditorProps> | null }) {
  const generation = sessionGeneration();
  const capture = useEvidenceScope(`${generation}:${reference}`);
  const current = capture();
  const read = useEvidenceZoneData(`zone:${reference}`, () => fetchZone(reference), { sharedScope: "native-zones", enabled: ready });
  const [confirmed, setConfirmed] = useState<ZoneDetail | null>(null);
  const zone = confirmed && (!read.data || confirmed.revision >= read.data.revision) ? confirmed : read.data;
  const absence = frontierAbsence(read.error);
  let state: ZoneState = zone ? { kind: "ready", zone } : { kind: "loading" };
  if (read.error instanceof NotTopicZoneError) state = { kind: "other" };
  else if (absence === "off") state = { kind: "off" };
  else if (absence === "not-offered") state = { kind: "not-offered" };
  else if (read.error instanceof WebApiError && read.error.status === 404) state = { kind: "missing" };
  else if (read.error && !zone) state = { kind: "error", message: zoneErrorMessage(read.error) };

  const location = useLocation();
  const from = evidenceFromState(location.state);
  const explicitReturn = (location.state as { evidenceReturnExplicit?: unknown } | null)?.evidenceReturnExplicit === true;
  // Actual directory visits restore their history entry; a compatibility deep link's generated fallback is an explicit destination.
  const back = from ? <FrontierBack historyBack={!explicitReturn} to={from.to} label={from.label} /> : <FrontierBack to={DIRECTORY} label="证据专区" />;

  if (state.kind === "off") return <FrontierOffPage />;
  if (state.kind === "other") return <LegacyZoneView zoneId={reference} back={back} />;
  if (state.kind === "not-offered") {
    return (
      <StateScreen icon={CalendarClock} title="证据专区还在准备" titleAs="h1" back={{ to: "/app/frontier", label: "回到前沿动态" }}>
        <PageTitle page="证据专区" />
      </StateScreen>
    );
  }
  if (state.kind === "missing") {
    return (
      <StateScreen icon={SearchX} title="这个专区已不存在" titleAs="h1"
        action={<Link to={DIRECTORY} className={buttonClasses({ variant: "secondary" })}>看全部专区</Link>}
        back={{ to: "/app/frontier", label: "回到前沿动态" }}>
        <PageTitle page="证据专区" />
      </StateScreen>
    );
  }
  if (state.kind === "loading") return <ZonePageSkeleton back={back} />;
  if (state.kind === "error") {
    return (
      <PageShell title="证据专区" titleVariant="compact" back={back}>
        <LoadError message={state.message} onRetry={read.reload} />
      </PageShell>
    );
  }
  return <ZoneBody zone={state.zone} back={back} editor={editor} refreshing={read.loading} readError={read.error ? zoneErrorMessage(read.error) : undefined} retry={read.reload} onZone={updated => {
    if (generation !== sessionGeneration()) return;
    if (current()) setConfirmed(updated);
    invalidateEvidenceZoneData("native-zones", "directory:");
    invalidateEvidenceZoneData("native-zones", "zone:");
  }} />;
}

/** Keep the native page's header and tab slots while its identity is still being read. */
function ZonePageSkeleton({ back }: { back: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const wide = useWide();
  const tab = zoneTabOf(params.get("tab"), true);
  return <PageShell title="证据专区" titleVariant="compact" width="wide" back={back}
    aside={tab === "overview" && wide ? <ZoneRailPlaceholder related={[]} path="" /> : undefined}
    asideLabel="专区侧栏"
    underTitle={<div aria-hidden="true" data-zone-loading="header" className="motion-safe:animate-pulse space-y-2.5">
      <div className="flex gap-1.5"><div className="h-tag w-28 rounded-tag bg-surface-2" /><div className="h-tag w-16 rounded-tag bg-surface-2" /></div>
      <div className="h-5 w-full max-w-measure-body rounded bg-surface-2" />
    </div>}
    tabs={{ label: "专区视图", items: ZONE_TABS, value: tab, panelId: "zone-panel", className: "flex-wrap gap-x-5 gap-y-0 overflow-visible", onChange: value => setParams(current => zoneTabParams(current, value), { replace: true, state: sanitizeRuntimeUiHistoryState(location.state) }) }}
  >
    {tab === "overview" && <ZoneOverviewSkeleton />}
    {tab === "functions" && <PendingFeedback stage="正在读取专区核心功能">
      <div aria-hidden="true" className="space-y-3 rounded-panel border border-border bg-surface p-4 motion-safe:animate-pulse">
        <div className="h-6 w-32 rounded bg-surface-2" /><div className="h-4 w-2/3 rounded bg-surface-2" />
      </div>
    </PendingFeedback>}
    {tab === "items" && <FrontierSkeleton />}
    {tab === "cards" && <ZoneAssociationSkeleton />}
  </PageShell>;
}

/** Reserve the lead brief while the overview is being read. */
function ZoneOverviewSkeleton() {
  return <div role="status" aria-label="正在读取专区概览" data-zone-loading="overview">
    <PendingFeedback stage="正在读取专区概览"><div aria-hidden="true" className="space-y-4 rounded-panel border border-border bg-surface p-4 motion-safe:animate-pulse sm:p-6">
      <div className="h-6 w-28 rounded bg-category-research-soft" />
      <div className="max-w-measure-body space-y-3"><div className="h-4 w-full rounded bg-surface-2" /><div className="h-4 w-full rounded bg-surface-2" /><div className="h-4 w-2/3 rounded bg-surface-2" /></div>
    </div></PendingFeedback>
  </div>;
}

/** Reserve the right column while /overview loads so the 2-column grid never shifts width and shrinks 核心功能. */
function ZoneRailPlaceholder({ related, path }: { related: ZoneDetail["related"]; path: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div aria-hidden="true" className="rounded-panel bg-surface p-4 motion-safe:animate-pulse">
        <div className="h-4 w-20 rounded bg-surface-2" />
        <div className="mt-3 flex h-7 items-end gap-1">
          {[35, 55, 70, 48, 88, 62, 76, 52, 64].map((height, index) => (
            <span key={index} className="flex-1 rounded-sm bg-surface-2" style={{ height: `${height}%` }} />
          ))}
        </div>
      </div>
      {related.length > 0 ? (
        <ZoneRail side={{ related, entities: { drugs: [], diseases: [], orgs: [] }, weekly: [], topics: [], congresses: [] }} path={path} />
      ) : (
        <div aria-hidden="true" className="space-y-3 rounded-panel bg-surface p-4 motion-safe:animate-pulse">
          <div className="h-4 w-20 rounded bg-surface-2" />
          <div className="space-y-2.5">
            <div className="h-4 w-5/6 rounded bg-surface-2" />
            <div className="h-4 w-3/4 rounded bg-surface-2" />
            <div className="h-4 w-4/5 rounded bg-surface-2" />
          </div>
        </div>
      )}
      <div aria-hidden="true" className="rounded-panel bg-surface p-4 motion-safe:animate-pulse">
        <div className="h-4 w-20 rounded bg-surface-2" />
        <div className="mt-3 flex flex-wrap gap-1.5">
          <div className="h-7 w-24 rounded-full bg-surface-2" />
          <div className="h-7 w-20 rounded-full bg-surface-2" />
          <div className="h-7 w-28 rounded-full bg-surface-2" />
        </div>
      </div>
    </div>
  );
}

/** An unresolved association reserves its controls only; it does not imply a source-card list. */
function ZoneAssociationSkeleton() {
  return <div role="status" aria-label="正在读取专区关联" data-zone-loading="association">
    <PendingFeedback stage="正在读取专区关联"><div aria-hidden="true" className="motion-safe:animate-pulse flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <div className="min-w-0 flex-1 space-y-2"><div className="h-3 w-28 rounded bg-surface-2" /><div className="h-5 w-1/2 rounded bg-surface-2" /></div>
      <div className="h-sm w-20 rounded bg-surface-2" />
    </div></PendingFeedback>
  </div>;
}

/** Native cards reserve the title, conclusion and metadata inside their existing p-4 card surface. */
function NativeCardsSkeleton({ count }: { count: number }) {
  return <div role="status" aria-label="正在读取主题证据卡片" data-zone-loading="native-cards">
    <PendingFeedback stage="正在读取主题证据卡片"><div aria-hidden="true" className="motion-safe:animate-pulse space-y-3">
      {Array.from({ length: Math.min(3, Math.max(1, count)) }, (_, index) => <Card key={index}>
        <div className="h-6 w-4/5 rounded bg-surface-2" />
        <div className="mt-1.5 max-w-measure space-y-2"><div className="h-4 w-full rounded bg-surface-2" /><div className="h-4 w-2/3 rounded bg-surface-2" /></div>
        <div className="mt-3 flex gap-2"><div className="h-tag w-16 rounded-tag bg-surface-2" /><div className="h-4 w-24 rounded bg-surface-2" /></div>
      </Card>)}
    </div></PendingFeedback>
  </div>;
}

/* ----------------------------------------------------------------------- body */

function ZoneBody({ zone, back, editor: Editor, onZone, refreshing, readError, retry }: {
  zone: ZoneDetail;
  back: ReactNode;
  editor: ComponentType<ZoneEditorProps> | null;
  onZone: (zone: ZoneDetail) => void;
  refreshing: boolean;
  readError?: string;
  retry: () => void;
}) {
  const generation = sessionGeneration();
  const capture = useEvidenceScope(`${generation}:${zone.id}`);
  const navigate = useNavigate();
  const location = useLocation();
  const wide = useWide();
  const [params, setParams] = useSearchParams();
  const path = zonePath(zone);
  const from = useZoneFrom(zone.title);
  const overviewRead = useEvidenceZoneData(`overview:${zone.id}`, () => fetchZoneOverview(zone.id), { sharedScope: "native-zones" });
  const overviewState: OverviewState = overviewRead.data ? { kind: "ready", overview: overviewRead.data }
    : overviewRead.error ? { kind: "error", message: zoneErrorMessage(overviewRead.error) } : { kind: "loading" };
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<ZoneEditorProps["mode"] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [linkRevision, setLinkRevision] = useState(0);
  const [confirmedLink, setConfirmedLink] = useState<{ link: EvidenceZoneLink | null }>();
  const association = useEvidenceZoneData(`association:${zone.id}:${linkRevision}`, signal => fetchEvidenceZoneLink(zone.id, signal));
  const associationData = association.data ?? confirmedLink;
  const [managingLink, setManagingLink] = useState(false);

  const overview = overviewRead.data ?? null;
  // Background collection and manual retries keep the last readable overview on screen.
  const readOverviewQuietly = overviewRead.reload;

  // The team's cards: the zone's own count, else what the overview's module says.
  const cardsModule = overview?.modules.find((module) => module.key === "cards");
  const cardCount = Math.max(zone.cards, cardsModule?.key === "cards" ? cardsModule.total : 0);
  const tab = zoneTabOf(params.get("tab"), true);
  const cardSource = params.get("cardsSource") === "native" && cardCount > 0 ? "native" : "linked";
  const [cardsVisited, setCardsVisited] = useState(tab === "cards");
  useEffect(() => { if (tab === "cards") setCardsVisited(true); }, [tab]);
  const view = useMemo(() => readItemsView(params), [params]);
  const setView = useCallback((patch: Partial<ZoneItemsView>) => {
    setParams(current => {
      const next = new URLSearchParams(current);
      for (const key of ["role", "picked", "window", "q", "week"]) next.delete(key);
      for (const [key, value] of itemsParams({ ...readItemsView(current), ...patch })) next.set(key, value);
      return next;
    }, { replace: true, state: sanitizeRuntimeUiHistoryState(location.state) });
  }, [setParams, location.state]);
  const switchTab = (value: ZoneTab) => setParams(current => zoneTabParams(current, value), { replace: true, state: sanitizeRuntimeUiHistoryState(location.state) });
  const selectCardSource = (source: "native" | "linked") => setParams(current => {
    const next = new URLSearchParams(current);
    if (source === "native") next.set("cardsSource", "native"); else next.delete("cardsSource");
    return next;
  }, { replace: true, state: sanitizeRuntimeUiHistoryState(location.state) });
  const historyState = sanitizeRuntimeUiHistoryState(location.state);
  const openExternalCard = (card: EvidenceZoneCard) => setParams(current => {
    const next = new URLSearchParams(current); next.set("cardId", card.id); next.set("cardType", card.kind); return next;
  }, { state: { ...(typeof historyState === "object" && historyState !== null ? historyState : {}), evidenceCardParent: { pathname: location.pathname, key: location.key } } });
  const closeExternalCard = () => {
    const parent = (location.state as { evidenceCardParent?: { pathname?: unknown; key?: unknown } } | null)?.evidenceCardParent;
    // A locally opened reader has its own history entry. Consume it on close so the topic's Back still reaches the directory.
    if (parent?.pathname === location.pathname && typeof parent.key === "string") { navigate(-1); return; }
    setParams(current => {
      const next = new URLSearchParams(current); next.delete("cardId"); next.delete("cardType"); return next;
    }, { replace: true, state: sanitizeRuntimeUiHistoryState(location.state) });
  };
  const showLinkedCards = () => setParams(current => {
    const next = new URLSearchParams(current); next.set("tab", "cards"); next.delete("cardsSource"); return next;
  }, { replace: true, state: sanitizeRuntimeUiHistoryState(location.state) });
  const cardId = params.get("cardId")?.trim();
  const cardType = params.get("cardType");
  const externalCard: EvidenceZoneCard | null = cardId && cardType && ["knowledge", "academic", "证据卡片", "学术证据"].includes(cardType)
    ? { id: cardId, title: "证据详情", kind: ["knowledge", "证据卡片"].includes(cardType) ? "knowledge" : "academic", summary: "", source: "", publishedAt: "", score: null, commentCount: null, raw: { id: cardId } } : null;


  const items = useZoneItems(zone, view, tab === "items");
  const toolbar = useItemsToolbar({ view, set: setView, items, count: view.week ? items.rows.length : items.total });

  // What an empty zone is doing (audit D6, D7-like): a zone that has been given its first batch is not waiting for one. A new zone that holds
  // nothing is read again on a bounded backoff — about ten minutes — and says what happened when the wait ends: the first batch came (a
  // toast), or it did not and the page stops asking and says so. A zone that was made long ago and is empty never claims to be collecting.
  const overviewEmpty = tab === "overview" && overview !== null && !overview.modules.some(moduleHasContent);
  const itemsEmpty = tab === "items" && items.status === "ready" && items.rows.length === 0 && !items.hasMore && !view.q && !view.role && !view.picked && !view.week && !view.window;
  const empty = overviewEmpty || itemsEmpty;
  const collecting = empty && zoneIsCollecting(zone);
  const [waits, setWaits] = useState(0);
  const fill: ZoneFill = collecting ? (waits >= COLLECTING_BACKOFF_MS.length ? "gave-up" : "collecting") : "established";
  useEffect(() => {
    if (fill !== "collecting") return undefined;
    const timer = setTimeout(() => { setWaits((count) => count + 1); if (tab === "items") items.refresh(); else readOverviewQuietly(); }, COLLECTING_BACKOFF_MS[waits]);
    return () => clearTimeout(timer);
  // `items.refresh` changes with the query; the wait is one timer per count.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fill, waits, tab]);
  // The first batch came while this page was waiting for it, on the view it was waiting on: said once.
  const hasContent = tab === "overview" ? Boolean(overview?.modules.some(moduleHasContent)) : tab === "items" ? items.rows.length > 0 : false;
  const waitingOn = useRef<ZoneTab | null>(null);
  useEffect(() => {
    if (collecting) { waitingOn.current = tab; return; }
    if (waitingOn.current === tab && hasContent) { toast.success(`“${zone.title}”的第一批内容到了`); setWaits(0); }
    waitingOn.current = null;
  }, [collecting, hasContent, tab, zone.title]);

  /* ---------------------------------------------------------------- actions */
  const run = async (action: () => Promise<void>) => {
    const current = capture();
    setBusy(true);
    try { await action(); } catch (error) { toast.error(zoneErrorMessage(error), { sessionGeneration: generation }); } finally { if (current()) setBusy(false); }
  };
  const toggleFollow = () => { if (!refreshing && !busy) void run(async () => { onZone(await followZone(zone, !zone.following)); }); };
  const togglePublished = () => void run(async () => {
    const updated = await updateZone(zone, { published: !zone.published });
    onZone(updated);
    toast.success(updated.published ? "已公开到平台" : "已取消公开", { sessionGeneration: generation });
  });
  const remove = () => void run(async () => {
    await deleteZone(zone.id);
    if (generation !== sessionGeneration()) return;
    invalidateEvidenceZoneData("native-zones");
    toast.success("已删除专区");
    navigate(DIRECTORY, { replace: true });
  });
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      toast.success("已复制链接");
    } catch {
      toast.error("没有复制成功");
    }
  };
  const research = () => navigate("/app/chat", { state: { runtimeUiIntent: prepareRuntimeUiIntent(newRuntimeUiIntent(zoneResearchDraft(zone, overview))) } });

  const ownUserZone = zone.kind === "user" && zone.canEdit;
  const canMakeZone = useZoneCreate();
  const more: MenuEntry[] = [
    { label: "深入研究", onSelect: research },
    { label: "复制链接", onSelect: () => void copyLink() },
    ...(Editor && canMakeZone ? [{ label: "以此新建我的专区", onSelect: () => setEditing("create") }] : []),
    ...(ownUserZone || zone.canDelete ? ["separator" as const] : []),
    ...(ownUserZone ? [{ label: zone.published ? "取消公开" : "公开到平台", disabled: busy, onSelect: togglePublished }] : []),
    ...(zone.canDelete ? [{ label: "删除", destructive: true, onSelect: () => setConfirmDelete(true) }] : []),
  ];
  const linkedCards = tab === "cards" && cardSource === "linked" && (association.loading || associationData?.link);
  const followLabel = zone.following ? "已关注" : "关注";
  const primary = zone.canEdit
    ? (Editor ? { id: "edit", label: "编辑", onSelect: () => setEditing("edit") } : undefined)
    : linkedCards ? undefined
    : { id: "follow", label: associationData?.link ? `${followLabel}动态` : followLabel, kind: "set" as const, loading: busy, disabled: refreshing, onSelect: toggleFollow };

  const tabs: PageTabs<ZoneTab> = {
    label: "专区视图",
    items: ZONE_TABS,
    className: "flex-wrap gap-x-5 gap-y-0 overflow-visible",
    value: tab,
    onChange: switchTab,
    panelId: "zone-panel",
  };
  const rail = overview && railHasContent(overview.side) ? <ZoneRail side={overview.side} path={path} /> : null;
  const overviewAside = tab === "overview" && wide
    ? (rail ?? (overviewState.kind === "loading" ? <ZoneRailPlaceholder related={zone.related} path={path} /> : undefined))
    : undefined;

  return (
    <PageShell
      className="frontier-zone-shell"
      title={zone.title}
      titleVariant="compact"
      documentTitle={`${zone.title} · 证据专区`}
      width="wide"
      back={back}
      actionPlan={{ primary, overflow: more, overflowLabel: "更多操作" }}
      underTitle={<ZoneHeader zone={zone} path={path} cards={cardCount} linked={tab === "overview"} />}
      tabs={tabs}
      activity={fill === "collecting" ? { label: `搜集“${zone.title}”的第一批内容` } : undefined}
      toolbar={tab === "items" ? toolbar : undefined}
      aside={overviewAside}
      asideLabel="专区侧栏"
    >
      <EvidenceZoneScrollPosition />
      {readError && <Note tone="warn" action={<Button variant="text" size="sm" onClick={retry}>重试</Button>}>{readError}</Note>}
      {tab === "overview" && (
        <>
          {overviewRead.data && Boolean(overviewRead.error) && <Note tone="warn" action={<Button variant="text" size="sm" onClick={overviewRead.reload}>重试</Button>}>{zoneErrorMessage(overviewRead.error)}</Note>}
          <OverviewTab zone={zone} state={overviewState} fill={fill} from={from} path={path}
            navigation={<ZoneInlineCoreWorkspace key={`${zone.id}:inline`} zone={zone} path={location.pathname} from={from} />}
            onReload={() => { setWaits(0); overviewRead.reload(); }} />
          {associationData?.link && <section className="mt-8 space-y-4" aria-label="关联专区证据预览">
            <h2 className="text-body font-semibold">{associationData.link.topicTitle}</h2>
            <EvidenceZoneAccess pending={<ExternalEvidenceZonePreview id={associationData.link.topicId} enabled={false} showIntroduction onCard={openExternalCard} onShowAll={showLinkedCards} />}><ExternalEvidenceZonePreview id={associationData.link.topicId} showIntroduction onCard={openExternalCard} onShowAll={showLinkedCards} /></EvidenceZoneAccess>
          </section>}
          {!wide && rail && <div className="mt-10">{rail}</div>}
        </>
      )}
      <ZoneCoreWorkspace key={zone.id} zone={zone} path={location.pathname} from={from} active={tab === "functions"} />
      {tab === "items" && <ZoneItemsList zone={zone} view={view} items={items} fill={fill} onClear={() => { setView({ role: null, picked: false, window: null, q: "", week: null }); }} />}
      {(cardsVisited || tab === "cards") && <div hidden={tab !== "cards"}>
        <AssociatedCardsPane link={associationData?.link} error={association.error} retry={association.reload} onManage={() => setManagingLink(true)}
          nativeCount={cardCount} native={<CardsTab key="native-cards" zone={zone} from={from} />} source={cardSource}
          onSource={selectCardSource} onCard={openExternalCard} />
      </div>}
      {managingLink && associationData && <EvidenceZoneLinkDialog zoneId={zone.id} zoneTitle={zone.title} link={associationData.link} onClose={() => setManagingLink(false)} onChanged={link => {
        setConfirmedLink({ link }); association.invalidate(`association:${zone.id}:`); setLinkRevision(value => value + 1); setManagingLink(false); selectCardSource("linked");
      }} />}
      {externalCard && <EvidenceZoneAccess><EvidenceZoneCardReader key={`${externalCard.kind}:${externalCard.id}`} card={externalCard} onClose={closeExternalCard} /></EvidenceZoneAccess>}
      {editing && Editor && (
        <Editor
          mode={editing}
          zone={editing === "edit" ? zone : undefined}
          seed={editing === "create" ? { baseZoneId: zone.id } : undefined}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            if (generation !== sessionGeneration()) return;
            setEditing(null);
            invalidateEvidenceZoneData("native-zones");
            if (editing === "create") { navigate(zonePath(saved)); return; }
            onZone(saved);
          }}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          title={`删除专区“${zone.title}”？`}
          consequences="专区会被删掉，关注它的人也不会再看到它；专区里的动态不受影响。"
          recovery="删除后不能恢复。"
          confirmLabel="删除"
          busy={busy}
          onConfirm={remove}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </PageShell>
  );
}

/* ------------------------------------------------------------------- overview */

function OverviewTab({ zone, state, fill, from, path, navigation, onReload }: {
  zone: ZoneDetail; state: OverviewState; fill: ZoneFill; from: { to: string; label: string };
  path: string; navigation: ReactNode; onReload: () => void;
}) {
  let feedback: ReactNode;
  if (state.kind === "loading") {
    if (zone.progress) {
      return (
        <div className="space-y-5">
          <ZoneModules modules={[{ key: "progress", progress: zone.progress }]} path={path} from={from} navigation={navigation} />
          <ZoneOverviewSkeleton />
        </div>
      );
    }
    feedback = <ZoneOverviewSkeleton />;
  } else if (state.kind === "error") {
    feedback = <LoadError message={state.message} onRetry={onReload} />;
  } else {
    const modules = state.overview.modules.filter(moduleHasContent);
    if (modules.length) return <ZoneModules modules={modules} path={path} from={from} navigation={navigation} />;
    const action = fill === "established"
      ? zone.counts.all > 0 && <Link to={itemsHref(path, { window: "all" })} className={buttonClasses({ variant: "secondary" })}>看全部动态</Link>
      : <Button variant="secondary" onClick={onReload}><RotateCw size={16} aria-hidden="true" />重新加载</Button>;
    feedback = <EmptyState icon={Layers} title={FILL_TITLE[fill]} action={action} />;
  }
  return <div className="space-y-5">{feedback}{navigation}</div>;
}

/* ---------------------------------------------------------------------- cards */

function AssociatedCardsPane({ link, error, retry, onManage, nativeCount, native, source, onSource, onCard }: {
  link: EvidenceZoneLink | null | undefined; error: unknown; retry(): void; onManage(): void;
  nativeCount: number; native: ReactNode; source: "native" | "linked"; onSource(source: "native" | "linked"): void; onCard(card: EvidenceZoneCard): void;
}) {
  if (link === undefined) return <div className="space-y-5">{error ? <EvidenceZoneError error={error} retry={retry} /> : <ZoneAssociationSkeleton />}{nativeCount > 0 && native}</div>;
  if (!link) return <div className="space-y-5">
    {Boolean(error) && <EvidenceZoneError error={error} retry={retry} retained />}
    <Note action={<Button variant="secondary" size="sm" onClick={onManage}><Link2 size={16} aria-hidden="true" />关联证据专区</Button>}>选择证据卡片库中的一个专区，将它的知识卡片和学术证据放到当前主题中。</Note>
    {nativeCount > 0 ? native : <EmptyState icon={Layers} title="尚未关联证据专区" action={<Link to={EVIDENCE_ZONE_LIBRARY} className={buttonClasses({ variant: "text" })}>浏览证据卡片库</Link>} />}
  </div>;
  const nativeSelected = source === "native" && nativeCount > 0;
  return <div className="space-y-5">
    {Boolean(error) && <EvidenceZoneError error={error} retry={retry} retained />}
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <div className="min-w-0 flex-1"><p className="text-caption text-text-3">关联专区 · 仅当前账号</p><p className="mt-1 break-words text-ui font-semibold">{link.topicTitle}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        {nativeCount > 0 && <Menu label="证据来源" items={[
          { label: "关联专区证据", checked: !nativeSelected, onSelect: () => onSource("linked") },
          { label: "主题已收录卡片", checked: nativeSelected, onSelect: () => onSource("native") },
        ]}><Button variant="secondary" size="sm">{nativeSelected ? "主题已收录卡片" : "关联专区证据"}<ChevronDown size={16} aria-hidden="true" /></Button></Menu>}
        <Button variant="text" size="sm" onClick={onManage}>管理关联</Button>
      </div>
    </div>
    <div hidden={nativeSelected}><EvidenceZoneAccess pending={<ExternalEvidenceZoneContent id={link.topicId} enabled={false} onCard={onCard} />}><ExternalEvidenceZoneContent key={link.topicId} id={link.topicId} onCard={onCard} /></EvidenceZoneAccess></div>
    {nativeSelected && native}
  </div>;
}

/** The 证据卡片 tab: the cards of the team's interface, the overview's card blocks in a list of their own. */
function CardsTab({ zone, from }: { zone: ZoneDetail; from: { to: string; label: string } }) {
  const read = useEvidenceZoneData(`cards:${zone.id}`, () => fetchZoneCards(zone.id), { sharedScope: "native-zones" });
  if (!read.data && read.error) return <LoadError message={zoneErrorMessage(read.error)} onRetry={read.reload} />;
  if (!read.data) return <NativeCardsSkeleton count={zone.cards} />;
  const retainedError = read.error ? <Note tone="warn" action={<Button variant="text" size="sm" onClick={read.reload}>重试</Button>}>{zoneErrorMessage(read.error)}</Note> : null;
  if (read.data.length === 0) {
    return <>{retainedError}<EmptyState icon={Layers} title="这个专区还没有证据卡片" action={<Link to={`${zonePath(zone)}?tab=items`} className={buttonClasses({ variant: "secondary" })}>看专区动态</Link>} /></>;
  }
  return (
    <div className="space-y-4">
      {retainedError}
      {(zone.kind === "official" || zone.published) && <ZoneSubscription zoneId={zone.id} />}
      <ul aria-label="证据卡片" className="space-y-3">
        {read.data.map((card) => <ZoneCardBlock key={`${card.provider}:${card.id}`} card={card} from={from} />)}
      </ul>
    </div>
  );
}
