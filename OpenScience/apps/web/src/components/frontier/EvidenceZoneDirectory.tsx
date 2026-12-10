import { useCallback, useState } from "react";
import { Layers, Star } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { Button } from "@/components/ui/Button";
import { Note } from "@/components/ui/Note";
import type { FilterOption } from "@/components/ui/FilterChips";
import { BlockHeading, Section } from "@/components/ui/Section";
import type { ToolbarFilter, ToolbarProps } from "@/components/ui/Toolbar";
import type { PageNavigationProps } from "@/components/ui/PageNavigation";
import { evidenceErrorMessage } from "@/lib/evidenceZoneClient";
import {
  fetchZoneDirectory,
  followZoneSummary,
  type ZoneDirectory,
  type ZoneDirectoryView,
  type ZoneSummary,
} from "@/lib/evidenceTopicClient";
import { FRONTIER_SPECIALTIES } from "@/lib/frontierClient";
import { formatDay } from "@/lib/format";
import type { EvidenceFrom } from "./FrontierBack";
import { EvidenceZoneDirectoryCard, EvidenceZoneDirectoryGrid } from "@/components/evidence-zone/EvidenceZoneDirectoryCard";
import { EvidenceZoneSkeleton } from "@/components/evidence-zone/EvidenceZoneStates";
import { invalidateEvidenceZoneData, useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { sessionGeneration } from "@/lib/sessionLifecycle";
import { rememberFrontierPosition } from "./frontierReadingState";
import { useEvidenceScope } from "./useEvidenceScope";
import { zonePath } from "./zoneLinks";

/**
 * The topic directory of 「证据专区」 (owner 2026-10-29; plan `2026-10-29-evidence-zone-topics.md` §4.4): a zone is one topic of two or
 * three keywords. The frontier directory exposes one evidence directory and a personal followed destination.
 * The former community destination was removed on 2026-11-09; existing authored-zone records remain readable.
 *
 * Hidden knowledge:
 *
 *  - Public and personal destinations use `scope=recommended|mine`. Former platform and square bookmarks go through
 *    readFrontierZoneScope. `specialty` belongs to the feed filters and is kept across views.
 *  - A directory row carries no revision unless the server sends one, so following reads the zone first (`followZoneSummary`).
 *  - The native mine response lists owned rows first; ownership is `owned` where the server says it, else the first
 *    `userZones.count` rows of an unfiltered list (the server's order). An own zone has no star: it is always followed.
 *  - Nothing here is paged: the server answers the whole directory.
 */

export type ZoneDirectoryScope = "recommended" | "owned" | "mine";

export const ZONE_VIEWS: readonly FilterOption<ZoneDirectoryScope>[] = [
  { value: "recommended", label: "推荐" },
  { value: "owned", label: "我创建的" },
  { value: "mine", label: "我的关注" },
];

/** Reuse the directory's addressed destinations in the shell's vertical navigation slot. */
export function zonePageNavigation(toolbar: ToolbarProps): PageNavigationProps | undefined {
  const destinations = toolbar.navigation?.find(item => item.kind === "chips");
  if (!destinations || destinations.kind !== "chips") return undefined;
  return { label: "专区导航", items: destinations.options, value: destinations.value, onChange: destinations.onChange };
}

/** Personal destinations share the native mine API; the following alias keeps old bookmarks readable. */
export function readZoneView(value: string | null): ZoneDirectoryScope {
  return value === "owned" ? "owned" : value === "mine" || value === "following" ? "mine" : "recommended";
}

/** Canonical destinations of the integrated Frontier directory, including its older bookmarks. */
export function readFrontierZoneScope(params: URLSearchParams): "recommended" | "mine" {
  const scope = params.get("scope");
  if (!scope || scope === "recommended") return "recommended";
  if (["mine", "following", "owned"].includes(scope)
    || (scope === "library" && ["mine", "following"].includes(params.get("libraryView") ?? ""))) return "mine";
  return "recommended";
}

/** The zones of a directory, wherever it lists them (groups of the recommended view, the flat list of the others). */
export function directoryZones(directory: ZoneDirectory): ZoneSummary[] {
  return directory.view === "recommended" ? directory.groups.flatMap((group) => group.sections.flatMap((section) => section.zones)) : directory.zones;
}

function mapZones(directory: ZoneDirectory, change: (zone: ZoneSummary) => ZoneSummary): ZoneDirectory {
  return {
    ...directory,
    groups: directory.groups.map((group) => ({ ...group, sections: group.sections.map((section) => ({ ...section, zones: section.zones.map(change) })) })),
    zones: directory.zones.map(change),
  };
}

export interface ZoneDirectoryState {
  view: ZoneDirectoryView;
  directory: ZoneDirectory | null;
  loading: boolean;
  error: string | null;
  /** Whether this reader may make a zone (the server says so with the list). */
  canCreate: boolean;
  /** The id of the zone whose follow is being changed. */
  busy: string | null;
  /** Whether a search or a specialty narrows the list. */
  filtered: boolean;
  follow: (zone: ZoneSummary) => Promise<void>;
  retry: () => void;
}

/** Resolve ownership before filtering, so the legacy ordered-list fallback cannot shift with the visible rows. */
export function personalZoneDirectory(state: ZoneDirectoryState, scope: ZoneDirectoryScope): ZoneDirectoryState {
  if (scope === "recommended" || !state.directory) return state;
  const directory = state.directory;
  const zones = directoryZones(directory).map((zone, index) => ({ ...zone,
    owned: zone.owned ?? (!state.filtered && zone.kind === "user" && index < directory.userZones.count),
  })).filter(zone => scope === "owned" ? zone.owned : !zone.owned && zone.following);
  return { ...state, directory: { ...directory, groups: [], zones, total: zones.length,
    userZones: scope === "owned" ? directory.userZones : { ...directory.userZones, max: 0 },
  } };
}

/**
 * The directory's data: one view for a specialty and a search, and following a zone in place. Read only while `enabled`, so the feed
 * page can hold it beside its other views and ask nothing until 证据专区 is open.
 */
export function useZoneDirectory({ view, specialty, query, enabled = true }: {
  view: ZoneDirectoryView;
  specialty: string;
  query: string;
  enabled?: boolean;
}): ZoneDirectoryState {
  const key = `directory:${JSON.stringify([view, specialty, query])}`;
  const read = useEvidenceZoneData(key, () => fetchZoneDirectory(view, { specialty: specialty || null, q: query }), { sharedScope: "native-zones", enabled });
  const scope = `${sessionGeneration()}:${key}`;
  const [changes, setChanges] = useState<{ scope: string; zones: Map<string, { following: boolean; revision: number }> }>({ scope, zones: new Map() });
  const [writeError, setWriteError] = useState<{ scope: string; message: string } | null>(null);
  const [writing, setWriting] = useState<{ scope: string; id: string } | null>(null);
  const busy = writing?.scope === scope ? writing.id : null;
  const capture = useEvidenceScope(scope);
  const directory = read.data ? mapZones(read.data, entry => {
    const confirmed = changes.scope === scope ? changes.zones.get(entry.id) : undefined;
    return confirmed && (entry.revision ?? 0) <= confirmed.revision ? { ...entry, ...confirmed } : entry;
  }) : null;
  const error = writeError?.scope === scope ? writeError.message : read.error ? evidenceErrorMessage(read.error) : null;

  const follow = useCallback(async (zone: ZoneSummary) => {
    if (read.loading || busy === zone.id) return;
    const generation = sessionGeneration();
    const current = capture();
    setWriting({ scope, id: zone.id });
    setWriteError(null);
    try {
      const updated = await followZoneSummary(zone, !zone.following);
      if (current()) {
        setChanges(previous => ({ scope, zones: new Map(previous.scope === scope ? previous.zones : []).set(zone.id, { following: updated.following, revision: updated.revision }) }));
      }
      // A write still changes the directory after its originating view has unmounted.
      if (generation === sessionGeneration()) {
        invalidateEvidenceZoneData("native-zones", "directory:");
        invalidateEvidenceZoneData("native-zones", "zone:");
      }
    } catch (reason) {
      if (current()) setWriteError({ scope, message: evidenceErrorMessage(reason) });
    } finally {
      if (current()) setWriting(null);
    }
  }, [capture, scope, read.loading, busy]);

  return {
    view, directory, loading: read.loading, error, busy, follow, canCreate: directory?.canCreate === true,
    filtered: Boolean(specialty || query),
    retry: () => { setWriteError(null); read.reload(); },
  };
}

/**
 * The directory's controls: destinations are adapted to the shell's navigation slot by zonePageNavigation, followed by the
 * specialty menu on recommendations only, and the count of the zones listed. 「新建专区」 is the page's header action.
 */
export function zoneDirectoryControls({ view, onView, specialty, onSpecialty, directory, library, factory }: {
  view: ZoneDirectoryScope;
  onView: (view: ZoneDirectoryScope) => void;
  specialty: string;
  onSpecialty: (specialty: string) => void;
  directory: ZoneDirectoryState;
  library?: { active: boolean; catalogue?: boolean; onSelect(): void; onCatalogue?(): void };
  factory?: { active: boolean; onSelect(): void };
}): { filters: ToolbarFilter[]; summary: string | undefined } {
  const total = directory.directory?.total;
  return {
    filters: [
      { kind: "chips", label: "专区视图", pinned: true,
        options: library ? [
          { value: "recommended", label: "全部专区" },
          { value: "catalogue", label: "临床专区" },
          { value: "mine", label: "我的关注" },
        ] : ZONE_VIEWS,
        value: library ? view === "mine" || view === "owned" ? "mine" : library.catalogue ? "catalogue" : "recommended" : factory?.active ? "factory" : view,
        onChange: (next) => next === "factory" && factory ? factory.onSelect() : next === "catalogue" && library?.onCatalogue ? library.onCatalogue() : next === "library" && library ? library.onSelect() : onView(readZoneView(next)) },
      ...(view === "recommended" && !library && !factory?.active ? [{
        kind: "select" as const, label: "专科", emptyText: "全部专科", allLabel: "全部专科",
        options: FRONTIER_SPECIALTIES.map((entry) => ({ value: entry.key, label: entry.label })),
        value: specialty || null, onChange: (next: string | null) => onSpecialty(next ?? ""),
      }] : []),
    ],
    summary: typeof total === "number" ? view !== "recommended" ? `主题追踪 ${total} 个` : `${total} 个专区` : undefined,
  };
}

/** 「近 7 天 37 条 · 卡片 2」; a quiet zone says when it was last updated instead of a week's count. */
function zoneMeta(zone: ZoneSummary, view: ZoneDirectoryView, own: boolean): string {
  const parts: string[] = [];
  if (own) parts.push(zone.published ? "已公开" : "仅自己可见");
  if (zone.lifecycle === "quiet") {
    const day = formatDay(zone.latest?.at ?? zone.updatedAt);
    parts.push(day ? `最近更新于 ${day}` : "近期没有更新");
  } else parts.push(`近 7 天 ${zone.counts.week} 条`);
  if (zone.cards > 0) parts.push(`卡片 ${zone.cards}`);
  if (view === "community") {
    if (zone.creator) parts.push(`${zone.creator} 创建`);
    if (zone.followers) parts.push(`${zone.followers} 人关注`);
  }
  return parts.join(" · ");
}

function ZoneRow({ zone, view, own, busy, refreshing, from, onFollow }: {
  zone: ZoneSummary;
  view: ZoneDirectoryView;
  own: boolean;
  busy: boolean;
  refreshing: boolean;
  from?: EvidenceFrom;
  onFollow: (zone: ZoneSummary) => void;
}) {
  return (
    <EvidenceZoneDirectoryCard
      to={zonePath(zone)}
      state={from ? { evidenceFrom: from } : undefined}
      onOpen={rememberFrontierPosition}
      title={zone.title}
      logo={zone.logo ?? ""}
      description={zone.scope}
      meta={(
        <>
          <span className="block tabular-nums">{zoneMeta(zone, view, own)}</span>
          {zone.latest && <span className="mt-1 line-clamp-2">最新：{zone.latest.title}</span>}
        </>
      )}
      actions={own ? undefined : (
        <Button
          variant="secondary"
          size="sm"
          aria-label={zone.following ? `取消关注“${zone.title}”` : `关注“${zone.title}”`}
          aria-pressed={zone.following}
          loading={busy}
          disabled={refreshing}
          onClick={() => onFollow(zone)}
        >
          <Star size={16} aria-hidden="true" className={zone.following ? "fill-current" : undefined} />
          {zone.following ? "已关注" : "关注"}
        </Button>
      )}
    />
  );
}

/**
 * Anatomy: specialty/group headings above zone cards, or one personal zone grid.
 * Variants: grouped recommendations and flat owned/followed destinations.
 * States: matching card skeletons, actionable empty/search states and retryable errors.
 * Hit area: full-card native links and independent follow Buttons.
 * Keyboard: links open with Enter; follow buttons retain native activation and pending guards.
 * Long content: card titles wrap fully; descriptions and latest-update excerpts use bounded lines.
 * Theme: shared card, avatar, button and semantic text roles.
 * Responsive: the grid uses its available width, down to one column on narrow screens.
 * Verification: FrontierZonesView tests cover navigation, filters, following and ownership; browser fixture checks layout.
 *
 * The directory under the page's band: recommendations as specialty → group → zones, personal and community results as card grids. What it says with no
 * zones is a way on — to making one, or out of a search — and a search for a group's name ends in a row that makes a zone from it
 * (「新建专区：乳腺癌 + …」), the way to a topic nobody has written yet.
 *
 * `from` is where a zone's page goes back to (`FrontierBack`): the view with its address, so 返回 lands where the reader was.
 */
export function ZoneDirectoryBody({ state, query, from, onCreate, onClearFilters }: {
  state: ZoneDirectoryState;
  query: string;
  from?: EvidenceFrom;
  /**
   * Opens the editor: with words to start from where the reader searched; `generate` drafts them at once (a search that found no zone), where
   * the name of a group is only filled in, for the reader to add the qualifier to (「乳腺癌 + …」).
   */
  onCreate: (text?: string, generate?: boolean) => void;
  onClearFilters: () => void;
}) {
  const { view, directory, error, busy, loading, canCreate, filtered } = state;
  if (error && !directory) return <EmptyState title={error} action={<Button variant="secondary" onClick={state.retry}>重试</Button>} />;
  if (!directory) return <EvidenceZoneSkeleton variant="directory" />;
  const retainedError = error ? <Note tone="warn" action={<Button variant="text" size="sm" onClick={state.retry}>重试</Button>}>{error}</Note> : null;
  const zones = directoryZones(directory);
  // 我的 lists the reader's own zones first: by the server's word, else by the order it keeps while nothing narrows the list.
  const ownCount = filtered ? 0 : directory.userZones.count;
  const isOwn = (zone: ZoneSummary, index: number) => zone.owned ?? (view === "mine" && zone.kind === "user" && index < ownCount);
  const row = (zone: ZoneSummary, index: number) => (
    <ZoneRow key={zone.id} zone={zone} view={view} own={isOwn(zone, index)} busy={busy === zone.id} refreshing={loading} from={from} onFollow={(target) => void state.follow(target)} />
  );
  // A search for a broad word that names a group lists the group's zones and ends in a way to make one from it.
  const groupSearch = view === "recommended" && query.length >= 2 && directory.groups.some((group) => group.sections.some((section) => section.label === query || section.label.includes(query)));
  const createFromSearch = canCreate && groupSearch ? (
    <div className="mt-6">
      <Button variant="secondary" onClick={() => onCreate(query)}>新建专区：{query} + …</Button>
    </div>
  ) : null;

  if (zones.length === 0) {
    const action = filtered
      ? <Button variant="secondary" onClick={onClearFilters}>清除搜索</Button>
      : canCreate ? <Button variant="secondary" onClick={() => onCreate()}>新建专区</Button> : null;
    const title = filtered ? "没有找到匹配的专区"
      : view === "mine" ? "还没有自己的专区。用一句话说出想持续看什么，就能建一个。"
        : view === "community" ? "还没有人公开自己建的专区" : "暂无证据专区";
    return (
      <>
        {retainedError}
        <EmptyState icon={Layers} title={title} {...(action ? { action } : {})} />
        {filtered && canCreate && query.length >= 2 && (
          <div className="mt-4 flex justify-center"><Button variant="text" onClick={() => onCreate(query, true)}>以此新建专区</Button></div>
        )}
      </>
    );
  }

  if (view !== "recommended") {
    return (
      <>
        {retainedError}
        <EvidenceZoneDirectoryGrid label={view === "mine" ? "我的专区" : "用户专区"}>{zones.map(row)}</EvidenceZoneDirectoryGrid>
        {view === "mine" && directory.userZones.max > 0 && (
          <p className="mt-4 text-caption tabular-nums text-text-3">已建 {directory.userZones.count} / {directory.userZones.max} 个</p>
        )}
      </>
    );
  }
  // A running index over the groups: the same zone is never listed twice, so a row's place is its place in the whole list.
  let index = 0;
  return (
    <>
      {retainedError}
      {directory.groups.map((group) => (
        <Section key={group.specialty.key} title={group.specialty.label} count={group.sections.reduce((sum, section) => sum + section.zones.length, 0)}>
          {group.sections.map((section) => (
            section.label && group.sections.length > 0 ? (
              // A group inside a specialty is a label over its zones, in the caption's rung: the page already holds the title, the
              // specialty's heading, the card titles and the meta, and a fifth size × weight pair for a name in between is one too many.
              <div key={section.label} className="mt-6 first:mt-0">
                <BlockHeading className="mb-3 text-caption text-text-3">{section.label}</BlockHeading>
                <EvidenceZoneDirectoryGrid label={`${section.label}专区`}>{section.zones.map((zone) => row(zone, index++))}</EvidenceZoneDirectoryGrid>
              </div>
            ) : (
              <EvidenceZoneDirectoryGrid key="ungrouped" label={`${group.specialty.label}专区`}>{section.zones.map((zone) => row(zone, index++))}</EvidenceZoneDirectoryGrid>
            )
          ))}
        </Section>
      ))}
      {createFromSearch}
    </>
  );
}
