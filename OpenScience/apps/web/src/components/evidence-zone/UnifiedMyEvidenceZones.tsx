import type { ComponentProps } from "react";
import { Layers } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { ZoneDirectoryBody, directoryZones } from "@/components/frontier/EvidenceZoneDirectory";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/ui/Section";
import { ShowMore } from "@/components/ui/ShowMore";
import { Tag } from "@/components/ui/Tag";
import { fetchEvidenceZoneLinks } from "@/lib/evidenceZoneLinkClient";
import { evidenceZoneRequest, normalizeEvidenceZones, type EvidenceZone } from "@/lib/evimedEvidenceZoneClient";
import { EvidenceZoneDirectoryCard, EvidenceZoneDirectoryGrid } from "./EvidenceZoneDirectoryCard";
import { EvidenceZoneError, EvidenceZoneSkeleton } from "./EvidenceZoneStates";
import { ExternalEvidenceZoneFollowButton } from "./ExternalEvidenceZoneFollowButton";
import { useEvidenceZoneData } from "./useEvidenceZoneData";
import { SOURCE_ZONE_CACHE, SOURCE_ZONE_LINKS_KEY } from "./evidenceZoneCacheKeys";
import { useEvidenceZoneWindow } from "./evidenceZoneHistory";

export type UnifiedMyEvidenceZonesProps = ComponentProps<typeof ZoneDirectoryBody> & {
  scope: "owned" | "following";
  onDiscover?: () => void;
};

/**
 * Anatomy: a scoped personal directory groups topic tracking and evidence zones with one combined empty state.
 * Variants: owned zones or followed non-owned zones; associated pairs use their visible topic row only.
 * States: account-fenced reads; ownership must be known before source follows appear; failures retain readable groups.
 * Hit area: whole-card source links, independent follow Buttons and incremental display.
 * Keyboard: native links and buttons retain their own targets and return context.
 * Long content: descriptions use two lines, titles wrap, and source cards expand by twenty-four.
 * Theme: shared Section, Card, avatar and semantic text roles.
 * Responsive: the shared directory grid uses the actual available width with fixed avatar and footer slots.
 * Verification: UnifiedMyEvidenceZones.test.tsx covers scope separation, failures, search, routing and account changes.
 */
export function UnifiedMyEvidenceZones(props: UnifiedMyEvidenceZonesProps) {
  const { state, query, from, onCreate, onClearFilters, scope, onDiscover } = props;
  const owned = useEvidenceZoneData("directory:owned", async signal =>
    normalizeEvidenceZones(await evidenceZoneRequest("mine", {}, signal)), { sharedScope: SOURCE_ZONE_CACHE });
  const followed = useEvidenceZoneData("directory:personal-followed", async signal =>
    normalizeEvidenceZones(await evidenceZoneRequest("following", {}, signal)), { sharedScope: SOURCE_ZONE_CACHE, enabled: scope === "following" });
  const links = useEvidenceZoneData(SOURCE_ZONE_LINKS_KEY, fetchEvidenceZoneLinks, { sharedScope: SOURCE_ZONE_CACHE });
  const nativeRows = state.directory ? directoryZones(state.directory) : [];
  const visibleNativeIds = new Set(state.error ? [] : nativeRows.map(zone => zone.id));
  const represented = new Set((links.data?.links ?? []).filter(link => visibleNativeIds.has(link.zoneId)).map(link => link.topicId));
  const sources = new Map<string, EvidenceZone>();
  if (scope === "owned") {
    for (const zone of owned.data ?? []) sources.set(zone.id, { ...zone, mine: true, followed: true });
  } else if (owned.data) {
    const ownedIds = new Set(owned.data.map(zone => zone.id));
    // The owned endpoint also catches self-follows whose follow record omits ownership.
    for (const zone of followed.data ?? []) {
      if (!zone.mine && !ownedIds.has(zone.id)) sources.set(zone.id, { ...zone, followed: true });
    }
  }
  const term = query.trim().toLocaleLowerCase();
  const sourceRows = [...sources.values()].filter(zone => !represented.has(zone.id)
    && (!term || `${zone.title} ${zone.description}`.toLocaleLowerCase().includes(term)));
  const window = useEvidenceZoneWindow(sourceRows, `${scope}:${query}`);
  const sourceError = owned.error || (scope === "following" && followed.error);
  const sourceLoading = owned.loading || (scope === "following" && followed.loading) || links.loading;
  const sourcePending = (owned.loading && !owned.data) || (scope === "following" && followed.loading && !followed.data) || (links.loading && !links.data);
  const retrySources = () => { owned.reload(); if (scope === "following") followed.reload(); };
  const nativePending = !state.directory;
  const nativeVisible = nativePending || Boolean(state.error) || nativeRows.length > 0;
  const settledEmpty = !state.loading && !nativePending && !state.error && !sourceLoading && !sourceError && !links.error
    && nativeRows.length === 0 && sourceRows.length === 0;
  const sourceQuery = { view: "zones", scope: scope === "owned" ? "owned" : "mine",
    ...(query ? { q: query } : {}) };

  if (settledEmpty) return <EmptyState icon={Layers} title={state.filtered || term ? "没有找到匹配的专区" : scope === "owned" ? "还没有创建专区" : "还没有关注专区"}
    action={state.filtered || term ? <Button variant="secondary" onClick={onClearFilters}>清除搜索</Button>
      : scope === "owned" && state.canCreate ? <Button variant="secondary" onClick={() => onCreate()}>新建专区</Button>
        : scope === "following" && onDiscover ? <Button variant="secondary" onClick={onDiscover}>发现专区</Button> : undefined} />;

  return <>
    {nativeVisible && <Section title="主题追踪" compact><ZoneDirectoryBody {...props} state={state.error ? { ...state, directory: null } : state} /></Section>}
    {(sourcePending || sourceError || links.error || sourceRows.length > 0) && <Section title="证据专区" compact>
      {Boolean(sourceError) && <EvidenceZoneError error={sourceError} retry={retrySources} retained />}
      {Boolean(links.error) && <EvidenceZoneError error={links.error} retry={links.reload} retained />}
      {(links.loading && !links.data) || (sourcePending && sourceRows.length === 0) ? <EvidenceZoneSkeleton variant="directory" /> : <div aria-busy={sourceLoading || undefined}>
        <EvidenceZoneDirectoryGrid label={scope === "owned" ? "我创建的证据专区" : "我关注的证据专区"}>{window.visible.map(zone => <EvidenceZoneDirectoryCard key={zone.id}
          to={`/app/evidence-zone?${new URLSearchParams({ ...sourceQuery, zone: zone.id })}`}
          state={from ? { evidenceFrom: from } : undefined}
          title={zone.title}
          logo={zone.logo}
          description={zone.description}
          badge={zone.mine ? <Tag>我创建的</Tag> : undefined}
          meta={<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {zone.evidenceCount !== null && zone.evidenceCount > 0 && <span>{zone.evidenceCount.toLocaleString("zh-CN")} 条证据</span>}
            {zone.followers !== null && <span>{zone.followers.toLocaleString("zh-CN")} 人关注</span>}
          </div>}
          actions={zone.mine ? undefined : <ExternalEvidenceZoneFollowButton zone={zone} refreshing={owned.loading || followed.loading} disabled={Boolean(sourceError)} />}
        />)}</EvidenceZoneDirectoryGrid>
        <ShowMore remaining={window.remaining} unit="个专区" onMore={window.more} />
      </div>}
    </Section>}
  </>;
}
