import { useMemo, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import {
  ChevronsUpDown,
  History,
  LayoutDashboard,
  Maximize2,
  Minimize2,
  Pill,
  RotateCcw,
} from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { Button, buttonClasses } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { Input } from "@/components/ui/Input";
import { List } from "@/components/ui/ListRow";
import { Menu } from "@/components/ui/Menu";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
// Product dimensions belong to the selected dossier within the existing page-level function view.
// eslint-disable-next-line no-restricted-imports
import { Tabs } from "@/components/ui/Tabs";
import { ShowMore, useShowMore } from "@/components/ui/ShowMore";
import { cn } from "@/lib/cn";
import { webErrorMessage } from "@/lib/apiClient";
import type { ZoneDetail } from "@/lib/evidenceTopicClient";
import { fetchZoneProductWorkspace } from "@/lib/evidenceZoneWorkspaceClient";
import { sanitizeRuntimeUiHistoryState } from "@/lib/runtimeUiNavigation";
import { buildProductCockpit, type CockpitWingData, type ProductDimensionKey } from "./productCockpit";
import { ZoneProductExtendedPanels } from "./ZoneProductExtendedPanels";
import { ZoneProductFactRow } from "./ZoneProductFactRow";
import { ZoneProductTimeline } from "./ZoneProductTimeline";
import { PRODUCT_DIMENSIONS, type ProductDimension } from "./zoneProductDimensions";
import { itemsHref } from "./zoneText";

type From = { to: string; label: string };
const SOURCE_LABELS = { available: "已查询", unavailable: "暂不可用", unsupported: "暂无法识别此查询条件" };

/** Four quadrant arc geometry on the center 160x160 optical compass dial (clockwise from top-left). */
const DIAL_ARCS: Readonly<Record<ProductDimensionKey, { d: string; colorClass: string }>> = {
  approvals: { d: "M 22 74 A 58 58 0 0 1 74 22", colorClass: "zone-cockpit-arc-approvals" },
  guidelines: { d: "M 86 22 A 58 58 0 0 1 138 74", colorClass: "zone-cockpit-arc-guidelines" },
  reimbursement: { d: "M 138 86 A 58 58 0 0 1 86 138", colorClass: "zone-cockpit-arc-reimbursement" },
  research: { d: "M 74 138 A 58 58 0 0 1 22 86", colorClass: "zone-cockpit-arc-research" },
};

function CockpitWing({
  wing,
  active,
  focused,
  checking,
  failed,
  selectedYear,
  from,
  onSelect,
  onToggleFocus,
}: {
  wing: CockpitWingData;
  active: boolean;
  focused: boolean;
  checking: boolean;
  failed: boolean;
  selectedYear: string | null;
  from: From;
  onSelect: () => void;
  onToggleFocus: () => void;
}) {
  const { dimension, facts, status, totalCount } = wing;
  const { visible, remaining, more } = useShowMore(facts, {
    first: focused ? 10 : 4,
    step: 8,
    resetKey: `${dimension.key}:${focused ? "f" : "n"}:${selectedYear ?? "all"}`,
  });
  const sourceStatus = dimension.key === "research" ? undefined : status;
  const statusText = checking && dimension.key !== "research"
    ? "正在查询"
    : sourceStatus
      ? SOURCE_LABELS[sourceStatus]
      : "";

  let empty: string = dimension.empty;
  if (selectedYear && totalCount > 0) empty = `${selectedYear} 年暂无该维度记录。`;
  else if (checking && dimension.key !== "research") empty = "正在读取该类资料";
  else if (failed || sourceStatus === "unavailable") empty = "当前来源暂不可用。";
  else if (sourceStatus === "unsupported") empty = "当前来源暂不支持按此产品与适应证查询。";

  const DimensionIcon = dimension.icon;

  return (
    <section
      aria-label={dimension.label}
      data-wing={dimension.key}
      data-active={active ? "true" : "false"}
      data-focused={focused ? "true" : "false"}
      className="zone-cockpit-wing relative flex min-w-0 flex-col rounded-panel p-3.5"
    >
      <header className="flex items-start justify-between gap-2 border-b border-faint pb-2">
        <button
          type="button"
          aria-pressed={active}
          onClick={onSelect}
          className="zone-cockpit-wing-head group flex min-w-0 flex-1 items-start gap-2.5 rounded-card p-0.5 text-left focus-visible:outline-focus"
        >
          <span className="zone-cockpit-wing-icon mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-card">
            <DimensionIcon size={16} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h4 className="text-ui font-semibold leading-normal text-white transition-colors group-hover:text-accent">
              {dimension.label}
            </h4>
            {dimension.provider && (
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-caption leading-snug text-text-2">
                <span>{dimension.provider}</span>
                {dimension.key !== "approvals" && statusText && <span className="text-text-3">{statusText}</span>}
              </p>
            )}
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="zone-cockpit-count rounded-full px-2.5 py-0.5 font-mono text-ui font-semibold tabular-nums">
            {selectedYear ? `${facts.length}/${totalCount}` : totalCount}
          </span>
          <button
            type="button"
            aria-label={focused ? `还原${dimension.shortLabel}视图` : `展开${dimension.shortLabel}全宽视图`}
            aria-pressed={focused}
            onClick={onToggleFocus}
            className="zone-cockpit-focus-btn flex h-8 w-8 items-center justify-center rounded-full focus-visible:outline-focus coarse:h-11 coarse:w-11"
          >
            {focused ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
          </button>
        </div>
      </header>

      <div className="zone-cockpit-wing-body min-w-0">
        {facts.length > 0 ? (
          <>
            <List label={dimension.label} divided>
              {visible.map((fact) => (
                <ZoneProductFactRow key={fact.id} fact={fact} from={from} />
              ))}
            </List>
            <ShowMore unit="条" remaining={remaining} onMore={more} />
          </>
        ) : (
          <p className="zone-cockpit-wing-empty rounded-card border border-dashed border-border px-3 py-3 text-caption leading-relaxed text-text-2">
            {empty}
          </p>
        )}
      </div>
    </section>
  );
}

/**
 * Anatomy: product identity, source and year filters, and the selected dossier in the shared evidence cockpit.
 * Views: four dimensions around the product dial, an expanded dimension, or a chronological timeline.
 * States: source errors, empty results and unavailable sources retain distinct messages and retry controls.
 * Keyboard: filters, document links, disclosures and the product picker retain their native controls.
 * Long content: record titles wrap. The overview bounds the desktop lists; a focused dimension uses full width.
 * Responsive: container width selects a radial grid, a two-column grid, or a single reading column.
 * Verification: ZoneCoreWorkspace and productCockpit tests cover selection, dimensions, timeline and source coverage.
 */
export function ZoneProductWorkbench({ zoneId, revision, path, zone, active = true }: {
  zoneId: string; revision: number; path: string; zone?: ZoneDetail;
  active?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const [focusedWing, setFocusedWing] = useState<ProductDimensionKey | null>(null);
  const [productSearch, setProductSearch] = useState("");
  const scopeKey = `${zoneId}:${revision}`;
  const read = useEvidenceZoneData(`workspace-product:${scopeKey}`, signal => fetchZoneProductWorkspace(zoneId, signal),
    { sharedScope: "native-zones" });
  const profiles = useMemo(() => read.data?.profiles ?? [], [read.data]);
  const matchedProfiles = useMemo(() => {
    const term = productSearch.normalize("NFKC").trim().toLowerCase();
    if (!term) return profiles;
    return profiles.filter(profile => `${profile.product} ${profile.indication}`.toLowerCase().includes(term));
  }, [profiles, productSearch]);
  const profileId = params.get("profile");
  const product = params.get("product")?.normalize("NFKC").trim();
  const indication = params.get("indication")?.normalize("NFKC").trim();
  const local = matchedProfiles.find(profile => profile.id === profileId)
    ?? matchedProfiles.find(profile => profile.product === product && profile.indication === indication)
    ?? matchedProfiles[0]
    ?? profiles[0];
  const selection = local && { product: local.product, indication: local.indication };
  const lookup = useEvidenceZoneData(`workspace-product-lookup:${scopeKey}:${local?.id ?? ""}`,
    signal => fetchZoneProductWorkspace(zoneId, signal, selection), { enabled: Boolean(selection), sharedScope: "native-zones" });

  const selected = lookup.data ? lookup.data.profiles.find(profile => profile.id === local?.id) : local;
  const sources = lookup.data?.sources;
  const cockpit = useMemo(
    () => (selected ? buildProductCockpit(selected, sources, selectedYear) : null),
    [selected, sources, selectedYear],
  );

  if (!active) return null;

  const coverage = lookup.data?.coverage ?? read.data?.coverage;
  const currentParams = new URLSearchParams(params);
  if (selected) currentParams.set("profile", selected.id);
  currentParams.delete("product");
  currentParams.delete("indication");
  const from = { to: `${path}?${currentParams}`, label: "产品 360°" };

  function selectProfile(id: string) {
    setSelectedYear(null);
    setFocusedWing(null);
    const next = new URLSearchParams(currentParams);
    next.set("profile", id);
    next.delete("evidenceType");
    setParams(next, { preventScrollReset: true, state: sanitizeRuntimeUiHistoryState(location.state) });
  }
  function changeView(key: "evidenceType" | "dossierView", value: string) {
    const next = new URLSearchParams(currentParams);
    if (key === "dossierView" && value === "index") next.delete(key);
    else next.set(key, value);
    if (key === "evidenceType") next.delete("dossierView");
    setParams(next, { replace: true, preventScrollReset: true, state: sanitizeRuntimeUiHistoryState(location.state) });
  }

  const dimension = PRODUCT_DIMENSIONS.find(item => item.key === params.get("evidenceType"))
    ?? PRODUCT_DIMENSIONS.find(item => local?.[item.key].length)
    ?? PRODUCT_DIMENSIONS.find(item => selected?.[item.key].length)
    ?? PRODUCT_DIMENSIONS[0];
  const view = params.get("dossierView") === "timeline" ? "timeline" : "index";
  const unavailable = PRODUCT_DIMENSIONS.filter(item => item.key !== "research" && sources?.[item.key] === "unavailable");
  const unsupported = PRODUCT_DIMENSIONS.filter(item => item.key !== "research" && sources?.[item.key] === "unsupported");
  const hasFacts = selected && PRODUCT_DIMENSIONS.some(item => selected[item.key].length > 0);

  const focusedWingData = cockpit?.wings.find(wing => wing.dimension.key === focusedWing);

  const resetCockpit = () => {
    setSelectedYear(null);
    setFocusedWing(null);
  };

  return <div className="zone-cockpit-shell relative min-w-0 overflow-hidden [container-type:inline-size]">
    {selected && <header data-group="research" className="zone-cockpit-header relative flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
      <div className="flex min-w-0 flex-[1_1_13rem] items-center gap-2.5">
        <span className="zone-core-hero-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-card">
          <Pill size={20} aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h3 className="min-w-0 break-words text-section font-semibold leading-normal text-white">{selected.product}</h3>
          <p className="min-w-0 break-words text-ui text-text-2">适应证 · {selected.indication}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {cockpit && (
          <span className="zone-cockpit-badge rounded-full px-3 py-1 font-mono text-ui font-semibold tabular-nums">
            覆盖 {cockpit.coveredDimensions}/4 维度 · {selectedYear ? `${cockpit.filteredFacts}/${cockpit.totalFacts}` : cockpit.totalFacts} 条证据
          </span>
        )}
        {profiles.length > 1 && (
          <div className="w-44">
            <Input aria-label="检索产品或别名" placeholder="搜索产品名/适应证…" value={productSearch} onChange={event => setProductSearch(event.target.value)} />
          </div>
        )}
        {matchedProfiles.length > 1 && <Menu label="切换产品与适应证" align="end" items={matchedProfiles.map(profile => ({
          label: `${profile.product} × ${profile.indication}`, checked: profile.id === selected.id, onSelect: () => selectProfile(profile.id),
        }))}>
          <Button variant="secondary" size="sm" className="zone-cockpit-ctrl" aria-label={`切换产品与适应证：${selected.product} × ${selected.indication}`}>
            切换产品<ChevronsUpDown size={16} aria-hidden="true" />
          </Button>
        </Menu>}
      </div>
    </header>}
    {selected && cockpit && <h3 className="sr-only">产品证据</h3>}
    <div className="zone-cockpit-body relative min-w-0 space-y-3 p-3 sm:p-4">
      {Boolean(read.error) && <LoadError message={webErrorMessage(read.error, { fallback: "产品档案暂时无法读取，请重试。" })} onRetry={read.reload} />}
      {Boolean(lookup.error) && <InlineAlert onRetry={lookup.reload}>{webErrorMessage(lookup.error, { fallback: "补充来源查询失败，请重试。" })}</InlineAlert>}
      {unavailable.length > 0 && <InlineAlert tone="warning" onRetry={lookup.reload}>{`${unavailable.map(item => item.key === "guidelines" ? "PubMed" : item.label).join("、")} · 暂不可用`}</InlineAlert>}
      {!selected && (lookup.loading || read.loading) && <PendingFeedback stage="正在读取专区产品档案"><div aria-hidden="true" className="h-36 rounded-card bg-surface-2" /></PendingFeedback>}
      {!selected && read.data && !read.loading && !lookup.loading && <EmptyState icon={LayoutDashboard} title="专区尚无可确认的产品档案"
        description="收录的专区资料确认了产品和适应证后，这里会查询对应的研究、监管、指南和医保来源。"
        action={<Link to={itemsHref(path, { window: "all" })} className={buttonClasses({ variant: "secondary" })}>查看专区动态</Link>} />}

      {selected && cockpit && <>
        <div className="zone-cockpit-toolbar grid min-w-0 items-center gap-x-3 gap-y-2 rounded-panel px-3 py-2">
          <div className="min-w-0">
            <Tabs<ProductDimension["key"] | "timeline">
              label="资料类型"
              animatedIndicator
              value={view === "timeline" ? "timeline" : dimension.key}
              onChange={(value) => {
                if (value !== "timeline") {
                  changeView("evidenceType", value);
                  if (focusedWing && focusedWing !== value) setFocusedWing(value);
                }
              }}
              items={PRODUCT_DIMENSIONS.map(({ key, shortLabel }) => {
                const count = selected[key].length;
                const unknown = !count && key !== "research" && (lookup.loading || lookup.error || sources?.[key] === "unavailable" || sources?.[key] === "unsupported");
                return { value: key, label: unknown ? `${shortLabel} · 待确认` : shortLabel, count: unknown ? undefined : count };
              })}
            />
          </div>
          <Button
            variant="text"
            size="sm"
            aria-pressed={view === "timeline"}
            onClick={() => changeView("dossierView", view === "timeline" ? "index" : "timeline")}
            className="zone-cockpit-timeline-btn"
          >
            <History size={16} aria-hidden="true" />时间线
          </Button>
          {view === "index" && cockpit.years.length > 0 && (
            <div role="group" aria-label="按年份筛选驾驶舱证据" className="zone-cockpit-years flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={selectedYear === null}
                onClick={() => setSelectedYear(null)}
                className="zone-cockpit-year-btn rounded-full px-2.5 py-1 text-caption focus-visible:outline-focus"
              >
                全部年份
              </button>
              {cockpit.years.slice(0, 5).map((year) => (
                <button
                  key={year}
                  type="button"
                  aria-pressed={selectedYear === year}
                  onClick={() => setSelectedYear(year)}
                  className="zone-cockpit-year-btn rounded-full px-2.5 py-1 font-mono text-caption tabular-nums focus-visible:outline-focus"
                >
                  {year}
                </button>
              ))}
            </div>
          )}
        </div>

        {view === "timeline" ? (
          <div className="zone-cockpit-wing rounded-panel p-4 sm:p-5">
            {lookup.loading && <p role="status" className="text-ui text-text-2">正在读取产品资料</p>}
            {unsupported.length > 0 && <p className="mb-3 text-caption text-text-2">{unsupported.map(item => item.label).join("、")}的来源暂不支持此查询条件。</p>}
            {(hasFacts || !lookup.loading) && <ZoneProductTimeline key={selected.id} profile={selected} from={from} />}
          </div>
        ) : focusedWingData ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-caption text-text-2">
                {focusedWingData.dimension.label}
              </span>
              <button
                type="button"
                onClick={() => setFocusedWing(null)}
                className="zone-cockpit-reset inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-ui font-semibold focus-visible:outline-focus"
              >
                <RotateCcw size={16} aria-hidden="true" />
                返回产品全景
              </button>
            </div>
            <CockpitWing
              wing={focusedWingData}
              active
              focused
              checking={lookup.loading}
              failed={Boolean(lookup.error)}
              selectedYear={selectedYear}
              from={from}
              onSelect={() => changeView("evidenceType", focusedWingData.dimension.key)}
              onToggleFocus={() => setFocusedWing(null)}
            />
          </div>
        ) : (
          <div className="zone-cockpit-stage">
            <div className="zone-cockpit-hub relative flex items-center justify-center">
              <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="zone-cockpit-conduits pointer-events-none absolute">
                <path d="M 0 24 C 20 24 27 50 50 50" data-lit={dimension.key === "approvals"} className="zone-cockpit-beam zone-cockpit-beam-approvals" />
                <path d="M 100 24 C 80 24 73 50 50 50" data-lit={dimension.key === "guidelines"} className="zone-cockpit-beam zone-cockpit-beam-guidelines" />
                <path d="M 0 76 C 20 76 27 50 50 50" data-lit={dimension.key === "research"} className="zone-cockpit-beam zone-cockpit-beam-research" />
                <path d="M 100 76 C 80 76 73 50 50 50" data-lit={dimension.key === "reimbursement"} className="zone-cockpit-beam zone-cockpit-beam-reimbursement" />
              </svg>
              <button
                type="button"
                aria-label={`重置产品 360° 驾驶舱视图：${selected.product}`}
                onClick={resetCockpit}
                className="zone-cockpit-core relative flex flex-col items-center justify-center rounded-full text-center focus-visible:outline-focus"
              >
                <svg aria-hidden="true" viewBox="0 0 160 160" className="pointer-events-none absolute inset-0 h-full w-full">
                  <circle cx="80" cy="80" r="74" className="zone-cockpit-dial-outer" />
                  <circle cx="80" cy="80" r="58" className="zone-cockpit-dial-track" />
                  {cockpit.wings.map((wing) => {
                    const arc = DIAL_ARCS[wing.dimension.key];
                    return (
                      <path
                        key={wing.dimension.key}
                        d={arc.d}
                        data-populated={wing.facts.length > 0 ? "true" : "false"}
                        data-lit={dimension.key === wing.dimension.key ? "true" : "false"}
                        className={cn("zone-cockpit-arc", arc.colorClass)}
                      />
                    );
                  })}
                </svg>
                <span className="font-mono text-ui font-semibold text-accent">360°</span>
                <span className="mt-1 line-clamp-2 max-w-[65%] break-words text-body font-semibold leading-snug text-white">
                  {selected.product}
                </span>
                <span className="mt-1 line-clamp-1 max-w-[65%] text-caption text-text-2">
                  {selected.indication}
                </span>
                <span className="zone-cockpit-core-metric mt-1.5 rounded-full px-2.5 py-0.5 font-mono text-ui font-semibold tabular-nums">
                  {cockpit.filteredFacts} 条证据
                </span>
              </button>
            </div>
            {cockpit.wings.map(wing => {
              const key = wing.dimension.key;
              return <CockpitWing key={key} wing={wing} active={dimension.key === key} focused={false}
                checking={lookup.loading} failed={Boolean(lookup.error)} selectedYear={selectedYear} from={from}
                onSelect={() => changeView("evidenceType", key)}
                onToggleFocus={() => { changeView("evidenceType", key); setFocusedWing(key); }} />;
            })}
          </div>
        )}

        <ZoneProductExtendedPanels selected={selected} zone={zone} path={path} from={from} />

        {coverage && (coverage.truncated || coverage.unassigned > 0 || coverage.supplementalTruncated) && <footer className="space-y-1 border-t border-faint pt-3 text-caption leading-relaxed text-text-2">
          {(coverage.truncated || coverage.unassigned > 0) && <p>本次核对{coverage.truncated ? "最近收录的" : ""} {coverage.itemsReviewed} 条专区资料。{coverage.unassigned > 0 && `其中 ${coverage.unassigned} 条资料尚未归入明确的产品与适应证组合。`}</p>}
          {coverage.supplementalTruncated && <p>专区相关审批及指南仅显示最近核对的部分记录。</p>}
        </footer>}
      </>}
    </div>
  </div>;
}
