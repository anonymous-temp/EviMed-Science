import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { BookOpen } from "lucide-react";
import type { FrontierFilterDialogActions } from "@/components/frontier/FrontierSidebar";
import { PageShell } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/Button";
import { Tag } from "@/components/ui/Tag";
import { Toolbar, type ToolbarProps } from "@/components/ui/Toolbar";
import { ShowMore } from "@/components/ui/ShowMore";
import { EmptyState } from "@/components/cards/EmptyState";
import { EvidenceZoneSkeleton, EvidenceZoneError } from "./EvidenceZoneStates";
import { EvidenceZoneDirectoryCard, EvidenceZoneDirectoryGrid } from "./EvidenceZoneDirectoryCard";
import { EvidenceZoneCreateDialog } from "./EvidenceZoneDialogs";
import { ExternalEvidenceZoneFollowButton } from "./ExternalEvidenceZoneFollowButton";
import { invalidateEvidenceZoneData, useEvidenceZoneData } from "./useEvidenceZoneData";
import { useEvidenceZoneCreatePermission } from "./useEvidenceZoneCreatePermission";
import { SOURCE_ZONE_CACHE, SOURCE_ZONE_DIRECTORY_PREFIX } from "./evidenceZoneCacheKeys";
import { EvidenceZoneScrollPosition, useEvidenceZoneWindow } from "./evidenceZoneHistory";
import { evidenceZoneRequest, normalizeEvidenceZone, normalizeEvidenceZones, normalizeZoneClassifications, readEvidenceZoneMembershipIds, type EvidenceZone } from "@/lib/evimedEvidenceZoneClient";
import { webErrorMessage } from "@/lib/apiClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { toast } from "@/lib/toast";
import { EVIDENCE_ZONE_RANKINGS } from "./evidenceZoneRankings";

const VIEWS = [{ value: "discover", label: "发现" }, { value: "following", label: "已关注" }, { value: "mine", label: "我创建的" }];
const RANKINGS = EVIDENCE_ZONE_RANKINGS;

export interface ExternalEvidenceZoneHubSlots { filterDialog: FrontierFilterDialogActions; toolbar: ToolbarProps; actions: ReactNode; children: ReactNode }
export interface ExternalEvidenceZoneHubProps {
  /** The frontier workspace supplies its one shared creation flow. */
  onCreate?: () => void;
  embedded?: boolean;
  /** The unified sidebar commits filter changes only through its result action. */
  deferFilters?: boolean;
  /** Personal directories live in the frontier navigation; the square only discovers other zones. */
  discoveryOnly?: boolean;
  linkForZone?: (zone: EvidenceZone) => string;
  stateForZone?: (zone: EvidenceZone) => unknown;
  render?: (slots: ExternalEvidenceZoneHubSlots) => ReactNode;
}

/**
 * Anatomy: provider directory controls, avatar card grid and permission-checked creation dialog.
 * Variants: standalone legacy views with classifications, embedded body, or a square with ranking and search only.
 * States: independent first-read, retained refresh, empty and retryable failure; discovery waits for ownership and creation requires confirmed permission.
 * Hit area: shared controls, whole-card title links and independent follow buttons.
 * Keyboard: shared Toolbar/Menu behavior and native links; dialogs protect drafts.
 * Long content: full titles, bounded excerpts and explicit incremental display.
 * Theme: existing semantic roles without a provider-specific palette.
 * Responsive: cards use the available content width; the shared Toolbar folds independently.
 * Verification: EvidenceZonePage.test.tsx covers legacy scopes, embedded query isolation and destination links.
 */
export function ExternalEvidenceZoneHub(props: ExternalEvidenceZoneHubProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <HubContent key={generation} {...props} />;
}

function HubContent({ embedded = false, deferFilters = false, discoveryOnly = false, linkForZone, stateForZone, render, onCreate }: ExternalEvidenceZoneHubProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const viewKey = embedded ? "libraryView" : "view";
  const [params, setParams] = useSearchParams();
  const [filterDraft, setFilterDraft] = useState<{ base: string; value: URLSearchParams } | null>(null);
  const filterParams = deferFilters && filterDraft?.base === params.toString() ? filterDraft.value : params;
  const view = !discoveryOnly && VIEWS.some(item => item.value === params.get(viewKey)) ? params.get(viewKey)! : "discover";
  const rank = RANKINGS.some(item => item.value === params.get("rank")) ? params.get("rank")! : "recommend";
  const classification = discoveryOnly ? "" : params.get("classification") ?? "";
  const query = params.get("q") ?? "";
  const [draft, setDraft] = useState(query), [createOpen, setCreateOpen] = useState(false), [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const permission = useEvidenceZoneCreatePermission();
  useEffect(() => { setDraft(query); }, [query]);
  useEffect(() => {
    if (!discoveryOnly || !params.has("classification")) return;
    setParams(previous => { const next = new URLSearchParams(previous); next.delete("classification"); return next; }, { replace: true });
  }, [discoveryOnly, params, setParams]);
  const updateParams = (patch: Record<string, string>) => setParams(previous => { const next = new URLSearchParams(previous); for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); } return next; });
  const updateFilters = (patch: Record<string, string>) => {
    if (!deferFilters) { updateParams(patch); return; }
    setFilterDraft(current => {
      const next = new URLSearchParams(current?.base === params.toString() ? current.value : params);
      for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); }
      return { base: params.toString(), value: next };
    });
  };
  const filterDialog: FrontierFilterDialogActions = {
    onOpen: () => setFilterDraft({ base: params.toString(), value: new URLSearchParams(params) }),
    onClose: () => setFilterDraft(null),
    onApply: () => {
      if (filterDraft?.base === params.toString() && filterDraft.value.toString() !== params.toString()) setParams(filterDraft.value, { replace: true });
      setFilterDraft(null);
    },
  };
  const pendingRank = RANKINGS.some(item => item.value === filterParams.get("rank")) ? filterParams.get("rank")! : "recommend";
  const pendingClassification = discoveryOnly ? "" : filterParams.get("classification") ?? "";
  const listKey = JSON.stringify([discoveryOnly, view, rank, classification, query]);
  const result = useEvidenceZoneData(`directory:hub:${listKey}`, async signal => {
    const operation = view === "mine" ? "mine" : view === "following" ? "following" : query ? "search" : classification ? "by-classification" : rank;
    const body = operation === "search" ? { title: query } : operation === "by-classification" ? { classification } : {};
    const rows = normalizeEvidenceZones(await evidenceZoneRequest(operation, body, signal)).map(row => operation === "mine" ? { ...row, mine: true, followed: true } : operation === "following" ? { ...row, followed: true } : row);
    return rows;
  }, { sharedScope: SOURCE_ZONE_CACHE });
  const owned = useEvidenceZoneData("directory:owned", async signal =>
    normalizeEvidenceZones(await evidenceZoneRequest("mine", {}, signal)), { sharedScope: SOURCE_ZONE_CACHE, enabled: discoveryOnly });
  const followed = useEvidenceZoneData("directory:followed-ids", async signal =>
    readEvidenceZoneMembershipIds(await evidenceZoneRequest("following", {}, signal)), { sharedScope: SOURCE_ZONE_CACHE, enabled: view === "discover" });
  const classes = useEvidenceZoneData("classifications", async signal =>
    normalizeZoneClassifications(await evidenceZoneRequest("classifications", {}, signal)), { sharedScope: SOURCE_ZONE_CACHE, enabled: !discoveryOnly });
  const ownershipReady = !discoveryOnly || owned.data !== undefined;
  const ownershipPending = discoveryOnly && !ownershipReady && owned.loading;
  const filtered = useMemo(() => {
    const ownedIds = new Set((owned.data ?? []).map(zone => zone.id));
    return (result.data ?? []).filter(zone => (!discoveryOnly || (!zone.mine && !ownedIds.has(zone.id)))
      && (view === "discover" || !query || `${zone.title} ${zone.description}`.toLowerCase().includes(query.toLowerCase())));
  }, [result.data, owned.data, discoveryOnly, view, query]);
  const window = useEvidenceZoneWindow(filtered, listKey);
  const reloadDirectory = () => { result.reload(); if (view === "discover") followed.reload(); };
  const reload = () => { reloadDirectory(); permission.reload(); if (discoveryOnly) owned.reload(); };
  const openCreate = async () => {
    if (checkingRef.current || !permission.allowed) return;
    checkingRef.current = true; setChecking(true);
    const generation = sessionGeneration();
    try {
      const allowed = await evidenceZoneRequest("create-permission");
      if (generation !== sessionGeneration()) return;
      if (allowed !== 1 && allowed !== "1") { permission.reload(); toast.error("当前账号暂无创建专区权限。", { sessionGeneration: generation }); return; }
      if (onCreate) onCreate(); else setCreateOpen(true);
    } catch (error) { permission.reload(); toast.error(webErrorMessage(error, { fallback: "无法确认创建权限，请重试。" }), { sessionGeneration: generation }); }
    finally { checkingRef.current = false; if (generation === sessionGeneration()) setChecking(false); }
  };
  const actions = permission.allowed ? <Button loading={checking} onClick={() => void openCreate()}>{onCreate ? "新建专区" : "创建专区"}</Button> : null;
  const toolbar: ToolbarProps = {
      views: discoveryOnly ? undefined : { label: "专区视图", items: VIEWS, value: view, onChange: next => updateParams({ [viewKey]: next, classification: "", q: "" }) },
      filters: view === "discover" ? [
        { kind: "select", label: "推荐排序", value: pendingRank === "recommend" ? null : pendingRank, emptyText: "推荐", allLabel: "推荐", options: RANKINGS.filter(item => item.value !== "recommend"), onChange: next => updateFilters({ rank: next ?? "recommend", q: "", classification: "" }) },
        ...(!discoveryOnly ? [{ kind: "select" as const, label: "疾病领域", value: pendingClassification || null, allLabel: "全部领域", options: (classes.data ?? []).map(item => ({ value: item.id, label: `${item.parentId ? "　" : ""}${item.title}` })), onChange: (next: string | null) => updateFilters({ classification: next ?? "", q: "" }) }] : []),
      ] : [],
      onReset: deferFilters && view === "discover" ? () => updateFilters({ rank: "recommend", classification: "" }) : undefined,
      search: { label: "搜索专区", placeholder: "搜索专区名称", value: draft, onChange: setDraft, onSubmit: () => updateParams({ q: draft.trim(), classification: "" }), onClear: () => { setDraft(""); updateParams({ q: "" }); } },
      actions: <Button variant="text" size="sm" loading={(result.loading || followed.loading || (discoveryOnly && owned.loading)) && !!result.data} onClick={reload}>刷新</Button>,
  };
  const legacyLink = (zone: EvidenceZone) => `/app/evidence-zone?${new URLSearchParams({ view, rank, ...(classification ? { classification } : {}), ...(query ? { q: query } : {}), zone: zone.id }).toString()}`;
  const children = <>
    {Boolean(permission.error) && !result.error && !owned.error && !followed.error && !classes.error && <EvidenceZoneError error={permission.error} retry={permission.reload} retained />}
    {!discoveryOnly && Boolean(classes.error) && !result.error && view === "discover" && <EvidenceZoneError error={classes.error} retry={classes.reload} retained />}
    {Boolean(result.error) && <EvidenceZoneError error={result.error} retry={reload} retained={!!result.data && ownershipReady} />}
    {discoveryOnly && Boolean(owned.error) && !result.error && <EvidenceZoneError error={owned.error} retry={owned.reload} retained={ownershipReady && !!result.data} />}
    {view === "discover" && Boolean(followed.error) && !result.error && !owned.error && <EvidenceZoneError error={followed.error} retry={followed.reload} retained />}
    {(!result.data && result.loading) || ownershipPending ? <EvidenceZoneSkeleton variant="directory" /> : !ownershipReady ? null : result.data && filtered.length === 0 ? <EmptyState icon={BookOpen} title={query ? "没有找到匹配的专区" : view === "mine" ? "还没有创建专区" : view === "following" ? "还没有关注专区" : "暂无专区"}
      description={query ? "换个名称，或清除检索条件后再试。" : view === "following" ? "关注感兴趣的领域，在这里持续查看相关证据。" : undefined}
      action={<Button variant="secondary" onClick={() => updateParams({ [viewKey]: "discover", q: "", classification: "", rank: "recommend" })}>{view === "following" || view === "mine" ? "发现专区" : "清除筛选"}</Button>} />
      : <div aria-busy={result.loading || undefined}><EvidenceZoneDirectoryGrid>{window.visible.map(zone => {
        const status = view === "discover" ? followed.data?.has(zone.id) : zone.followed;
        const actions = zone.mine ? undefined : status === undefined
          ? <Button variant="secondary" size="sm" loading={followed.loading} disabled>关注状态</Button>
          : <ExternalEvidenceZoneFollowButton zone={{ ...zone, followed: status }} refreshing={result.loading || followed.loading} disabled={Boolean(result.error || followed.error)} />;
        const state = stateForZone?.(zone) ?? { evidenceFrom: { to: location.pathname + location.search, label: "证据专区" } };
        return <ZoneListItem key={zone.id} zone={zone} href={linkForZone ? linkForZone(zone) : legacyLink(zone)} state={state} actions={actions} />;
      })}</EvidenceZoneDirectoryGrid></div>}
    {ownershipReady && <ShowMore remaining={window.remaining} unit="个专区" onMore={window.more} />}
    {createOpen && <EvidenceZoneCreateDialog onClose={() => setCreateOpen(false)} onCreated={id => { setCreateOpen(false); invalidateEvidenceZoneData(SOURCE_ZONE_CACHE, SOURCE_ZONE_DIRECTORY_PREFIX); if (id) { if (embedded || linkForZone) { const created = normalizeEvidenceZone({ id }); navigate((linkForZone ?? legacyLink)(created), { state: stateForZone?.(created) }); } else updateParams({ zone: id }); } }} />}
  </>;
  if (render) return render({ toolbar, filterDialog, actions, children });
  if (embedded) return <><Toolbar {...toolbar} actions={<>{toolbar.actions}{actions}</>} />{children}</>;
  return <PageShell title="证据专区" width="page" actions={actions} toolbar={toolbar}><EvidenceZoneScrollPosition />{children}</PageShell>;
}

function ZoneListItem({ zone, href, state, actions }: { zone: EvidenceZone; href: string; state?: unknown; actions?: ReactNode }) {
  return <EvidenceZoneDirectoryCard title={zone.title} to={href} state={state} logo={zone.logo} description={zone.description}
    badge={zone.mine ? <Tag>我创建的</Tag> : undefined}
    meta={<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {zone.evidenceCount !== null && zone.evidenceCount > 0 && <span>{zone.evidenceCount.toLocaleString("zh-CN")} 条证据</span>}
      {zone.followers !== null && <span>{zone.followers.toLocaleString("zh-CN")} 人关注</span>}
      {zone.tags.slice(0, 2).map(tag => {
        const name = tag.trim().replace(/榜$/, "");
        const tone = RANKINGS.find(ranking => ranking.label.replace(/榜$/, "") === name)?.tagClass;
        return <Tag key={tag} className={tone ? `${tone} text-text` : undefined}>{tag}</Tag>;
      })}
    </div>}
    actions={actions} />;
}
