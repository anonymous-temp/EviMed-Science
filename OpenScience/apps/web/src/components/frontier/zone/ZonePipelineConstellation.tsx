import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BarChart3,
  Crosshair,
  ExternalLink,
  LayoutGrid,
  List as ListIcon,
  LocateFixed,
  Maximize,
  Minimize,
  Minus,
  Network,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Table2,
  X,
} from "lucide-react";
import { canPaintChart } from "@/components/charts/echartsBase";
import { ConstellationCanvas, type ConstellationHandle } from "@/components/charts/map/ConstellationCanvas";
import { Button } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChips";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Tag } from "@/components/ui/Tag";
import type { ZoneTrialRecord, ZoneTrialWorkspace } from "@/lib/evidenceZoneWorkspaceClient";
import { formatDay, formatNumber } from "@/lib/format";
import type { MapNode } from "@/lib/memoryMapClient";
import {
  buildPipelineGraph,
  pipelineNodeTone,
  pipelinePhaseSortKey,
  pipelineStatusTone,
  type PipelineNodeMeta,
} from "./pipelineGraphModel";
import { ZonePipelineAccessView } from "./ZonePipelineAccessView";

const MISSING = "未报告";
const linkClass = "inline-flex items-center gap-1 rounded text-link underline underline-offset-4 hover:bg-surface-2";

type PipelineViewMode = "graph" | "access" | "table" | "cards";
type NodeLayerKey = "phase" | "intervention" | "sponsor";

const LAYER_CHIPS: ReadonlyArray<{ key: NodeLayerKey; mark: string; label: string }> = [
  { key: "phase", mark: "⬢", label: "分期枢纽" },
  { key: "intervention", mark: "○", label: "干预药物" },
  { key: "sponsor", mark: "■", label: "主要申办方" },
];

function enrollmentText(trial: ZoneTrialRecord, formatLabel: (value: string | null) => string): string {
  if (trial.enrollment?.count === null || trial.enrollment?.count === undefined) return MISSING;
  const kind = trial.enrollment.type ? ` · ${formatLabel(trial.enrollment.type)}` : "";
  return `${formatNumber(trial.enrollment.count)} 人${kind}`;
}

function phaseBreakdown(trials: readonly ZoneTrialRecord[], formatLabel: (value: string | null) => string) {
  const counts = new Map<string, number>();
  for (const trial of trials) {
    const raw = trial.phase ?? "未明确";
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => pipelinePhaseSortKey(a) - pipelinePhaseSortKey(b))
    .map(([raw, count]) => ({ raw, label: raw === "未明确" ? "分期未明确" : formatLabel(raw), count }));
}

function statusBreakdown(trials: readonly ZoneTrialRecord[], formatLabel: (value: string | null) => string) {
  const counts = new Map<string, number>();
  for (const trial of trials) {
    const raw = trial.status ?? "未明确";
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([, a], [, b]) => b - a)
    .map(([raw, count]) => ({
      raw,
      label: raw === "未明确" ? MISSING : formatLabel(raw),
      tone: pipelineStatusTone(raw === "未明确" ? null : raw),
      count,
    }));
}

function PipelineNodePreview({
  meta,
  totalTrials,
  formatLabel,
  formatMilestone,
  renderMilestoneTrack,
  renderResultsCell,
  onSelectId,
  onClose,
}: {
  meta: PipelineNodeMeta;
  totalTrials: number;
  formatLabel: (value: string | null) => string;
  formatMilestone: (value: { date: string; type: string | null } | null | undefined) => string;
  renderMilestoneTrack: (milestones: ZoneTrialRecord["milestones"]) => ReactNode;
  renderResultsCell: (trial: ZoneTrialRecord) => ReactNode;
  onSelectId: (id: string) => void;
  onClose: () => void;
}) {
  if (meta.kind === "trial") {
    const { trial, phaseRaw, phaseLabel, statusTone } = meta;
    const sponsorKey = trial.leadSponsor?.trim().replace(/\s+/g, " ").toLowerCase();
    return (
      <aside aria-label="试验节点透视" className="min-w-0 rounded-card border border-faint bg-star-panel p-4 shadow-e3 backdrop-blur-md" aria-live="polite">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <a href={trial.url} target="_blank" rel="noreferrer" className={`${linkClass} font-mono text-caption font-semibold tabular-nums`}>
              {trial.id}<ExternalLink size={16} aria-hidden="true" />
            </a>
            <button
              type="button"
              onClick={() => onSelectId(`phase:${phaseRaw}`)}
              className="rounded-tag bg-surface-2 px-2 py-0.5 text-caption font-semibold text-accent hover:bg-accent-soft focus-visible:outline-focus"
            >
              {phaseLabel}
            </button>
            <span className="inline-flex items-center gap-1 text-caption text-text-2">
              <span aria-hidden="true" data-status-tone={statusTone} className="zone-trial-status-dot h-2 w-2 shrink-0 rounded-full" />
              {formatLabel(trial.status)}
            </span>
          </div>
          <IconButton size="sm" icon={X} label="返回全景" onClick={onClose} />
        </div>

        <h4 className="mt-2.5 break-words text-ui font-semibold leading-snug text-text">{trial.title}</h4>

        {renderMilestoneTrack(trial.milestones)}

        <dl className="mt-3 space-y-2.5 border-t border-faint pt-3 text-caption">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <dt className="text-text-3">入组规模</dt>
            <dd className="font-semibold tabular-nums text-text">{enrollmentText(trial, formatLabel)}</dd>
          </div>
          <div>
            <dt className="text-text-3">疾病 / 人群</dt>
            <dd className="mt-0.5 break-words text-text-2">{trial.conditions?.length ? trial.conditions.join("；") : MISSING}</dd>
          </div>
          <div>
            <dt className="text-text-3">登记干预</dt>
            <dd className="mt-1 flex flex-wrap gap-1.5">
              {trial.interventions?.length ? trial.interventions.map((item) => {
                const key = item.trim().replace(/\s+/g, " ").toLowerCase();
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => onSelectId(`intervention:${key}`)}
                    className="rounded-full border border-faint bg-surface-2 px-2.5 py-0.5 text-caption text-text hover:border-accent hover:text-accent focus-visible:outline-focus"
                  >
                    {item}
                  </button>
                );
              }) : <span className="text-text-3">{MISSING}</span>}
            </dd>
          </div>
          <div>
            <dt className="text-text-3">主要申办方</dt>
            <dd className="mt-0.5">
              {trial.leadSponsor && sponsorKey ? (
                <button
                  type="button"
                  onClick={() => onSelectId(`sponsor:${sponsorKey}`)}
                  className="text-left text-text underline decoration-faint underline-offset-4 hover:text-accent focus-visible:outline-focus"
                >
                  {trial.leadSponsor}
                </button>
              ) : <span className="text-text-3">{MISSING}</span>}
            </dd>
          </div>
          {trial.resultsAvailable !== null && (
            <div className="border-t border-faint pt-2.5">
              <dt className="mb-1 text-text-3">结果报告</dt>
              <dd>{renderResultsCell(trial)}</dd>
            </div>
          )}
        </dl>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-faint pt-2.5 text-caption text-text-3">
          <span>更新：{formatDay(trial.lastUpdated) || MISSING} · 完成：{formatMilestone(trial.milestones?.completion)}</span>
          <a href={trial.source.url} target="_blank" rel="noreferrer" className={linkClass}>
            注册原文<ExternalLink size={16} aria-hidden="true" />
          </a>
        </div>
      </aside>
    );
  }

  if (meta.kind === "zone") {
    return (
      <aside aria-label="专区管线总览透视" className="min-w-0 rounded-card border border-faint bg-star-panel p-4 shadow-e3 backdrop-blur-md" aria-live="polite">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-caption text-accent">专区管线核心</p>
            <h4 className="mt-0.5 text-ui font-semibold text-text">{meta.title}</h4>
          </div>
          <IconButton size="sm" icon={X} label="返回全景" onClick={onClose} />
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-caption">
          <div className="rounded-card border border-faint bg-surface-2 px-3 py-2">
            <dt className="text-text-3">图谱试验</dt>
            <dd className="mt-0.5 text-ui font-semibold tabular-nums text-text">{formatNumber(meta.trialCount)} 项</dd>
          </div>
          <div className="rounded-card border border-faint bg-surface-2 px-3 py-2">
            <dt className="text-text-3">覆盖分期</dt>
            <dd className="mt-0.5 text-ui font-semibold tabular-nums text-text">{formatNumber(meta.phaseCount)} 个</dd>
          </div>
          <div className="rounded-card border border-faint bg-surface-2 px-3 py-2">
            <dt className="text-text-3">关键干预</dt>
            <dd className="mt-0.5 text-ui font-semibold tabular-nums text-text">{formatNumber(meta.interventionCount)} 项</dd>
          </div>
          <div className="rounded-card border border-faint bg-surface-2 px-3 py-2">
            <dt className="text-text-3">主要申办方</dt>
            <dd className="mt-0.5 text-ui font-semibold tabular-nums text-text">{formatNumber(meta.sponsorCount)} 家</dd>
          </div>
        </dl>
        <p className="mt-3 text-caption leading-relaxed text-text-2">点击任意分期枢纽、试验星体、干预药物或申办方节点，镜头会自动推进并展示对应详情。</p>
      </aside>
    );
  }

  const kindTag = meta.kind === "phase" ? "临床分期枢纽" : meta.kind === "intervention" ? "登记干预药物" : "主要申办方";
  const heading = meta.kind === "phase" ? meta.label : meta.name;
  const pct = Math.round((meta.trials.length / Math.max(1, totalTrials)) * 100);
  const statuses = statusBreakdown(meta.trials, formatLabel);
  const phases = meta.kind === "phase" ? [] : phaseBreakdown(meta.trials, formatLabel);

  return (
    <aside aria-label={`${kindTag}透视`} className="min-w-0 rounded-card border border-faint bg-star-panel p-4 shadow-e3 backdrop-blur-md" aria-live="polite">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-caption text-accent">{kindTag}</p>
          <h4 className="mt-0.5 break-words text-ui font-semibold text-text">{heading}</h4>
        </div>
        <IconButton size="sm" icon={X} label="返回全景" onClick={onClose} />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2 text-caption">
        <Tag>{meta.trials.length} 项试验 · 占 {pct}%</Tag>
        {statuses.slice(0, 3).map((item) => (
          <span key={item.raw} className="inline-flex items-center gap-1 text-text-2">
            <span aria-hidden="true" data-status-tone={item.tone} className="zone-trial-status-dot h-2 w-2 shrink-0 rounded-full" />
            {item.label} <strong className="tabular-nums text-text">{item.count}</strong>
          </span>
        ))}
      </div>

      {phases.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-faint pt-2.5 text-caption">
          <span className="text-text-3">分期分布：</span>
          {phases.map((item) => (
            <button
              key={item.raw}
              type="button"
              onClick={() => onSelectId(`phase:${item.raw}`)}
              className="rounded-tag bg-surface-2 px-2 py-0.5 text-text-2 hover:text-accent focus-visible:outline-focus"
            >
              {item.label} <span className="font-semibold tabular-nums text-text">{item.count}</span>
            </button>
          ))}
        </div>
      )}

      <div className="mt-3 border-t border-faint pt-2.5">
        <p className="mb-2 text-caption text-text-3">关联试验（点击飞镜聚焦）</p>
        <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
          {meta.trials.map((trial) => {
            const tone = pipelineStatusTone(trial.status);
            return (
              <li key={trial.id}>
                <button
                  type="button"
                  onClick={() => onSelectId(`trial:${trial.id}`)}
                  className="flex w-full flex-col gap-0.5 rounded-card border border-transparent bg-surface-2 px-2.5 py-2 text-left hover:border-accent focus-visible:outline-focus"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-caption font-semibold tabular-nums text-accent">{trial.id}</span>
                    <span className="inline-flex items-center gap-1 text-caption text-text-2">
                      <span aria-hidden="true" data-status-tone={tone} className="zone-trial-status-dot h-1.5 w-1.5 shrink-0 rounded-full" />
                      {formatLabel(trial.status)}
                    </span>
                  </div>
                  <span className="line-clamp-2 text-caption leading-snug text-text">{trial.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}

/**
 * Pipeline Constellation Observatory: mirrors Memory Capsule's `GraphView` + `ConstellationScene`
 * with click-to-zoom local inspection, 4-corner reticle + optical leader line, combined phase/status filters,
 * and accessible compact table / detail card fallbacks.
 */
export function ZonePipelineConstellation({
  data,
  zoneId = "default",
  zoneTitle,
  query,
  onQueryChange,
  onSearch,
  searching,
  loading,
  scopeUnavailable,
  formatLabel,
  formatMilestone,
  renderMilestoneTrack,
  renderResultsCell,
}: {
  data: ZoneTrialWorkspace | null;
  zoneId?: string;
  zoneTitle?: string;
  query: string;
  onQueryChange: (next: string) => void;
  onSearch: (value: string) => void;
  searching: boolean;
  loading: boolean;
  scopeUnavailable: boolean;
  formatLabel: (value: string | null) => string;
  formatMilestone: (value: { date: string; type: string | null } | null | undefined) => string;
  renderMilestoneTrack: (milestones: ZoneTrialRecord["milestones"]) => ReactNode;
  renderResultsCell: (trial: ZoneTrialRecord) => ReactNode;
}) {
  const stageRef = useRef<HTMLElement>(null);
  const constellationRef = useRef<ConstellationHandle>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nodeListId = useId();

  const [viewMode, setViewMode] = useState<PipelineViewMode>("graph");
  const [phaseFilter, setPhaseFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [hiddenLayers, setHiddenLayers] = useState<ReadonlySet<NodeLayerKey>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [moving, setMoving] = useState(true);
  const [listOpen, setListOpen] = useState(false);
  const [full, setFull] = useState(false);

  const paintable = canPaintChart();

  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === stageRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // Reset local selection when the underlying query result changes.
  useEffect(() => {
    setSelectedId(null);
    setPhaseFilter(null);
    setStatusFilter(null);
  }, [data?.queriedAt, data?.query]);

  useEffect(() => {
    if (!selectedId) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      setSelectedId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId]);

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.();
  };

  const toggleLayer = (layer: NodeLayerKey) => {
    setHiddenLayers((current) => {
      const next = new Set(current);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      return next;
    });
  };

  const sortedPhases = useMemo(
    () => (data ? [...data.phaseCounts].sort((a, b) => pipelinePhaseSortKey(a.label) - pipelinePhaseSortKey(b.label) || b.count - a.count) : []),
    [data],
  );

  const rows = useMemo(() => {
    if (!data) return [];
    return data.records.filter((trial) => {
      const matchesPhase = !phaseFilter || (trial.phase ?? "未明确") === phaseFilter;
      const matchesStatus = !statusFilter || (trial.status ?? "未明确") === statusFilter;
      return matchesPhase && matchesStatus;
    });
  }, [data, phaseFilter, statusFilter]);

  const graph = useMemo(
    () => buildPipelineGraph({ zoneTitle, records: rows, formatLabel }),
    [zoneTitle, rows, formatLabel],
  );

  const drawnGraph = useMemo(() => {
    const shownNodes = graph.nodes.filter((node) => {
      if (node.group === "phase" && hiddenLayers.has("phase")) return false;
      if (node.group === "intervention" && hiddenLayers.has("intervention")) return false;
      if (node.group === "sponsor" && hiddenLayers.has("sponsor")) return false;
      return true;
    });
    const keptIds = new Set(shownNodes.map((node) => node.id));
    const shownEdges = graph.edges.filter((edge) => keptIds.has(edge.from) && keptIds.has(edge.to));
    return { nodes: shownNodes, edges: shownEdges, keptIds };
  }, [graph, hiddenLayers]);

  const effectiveSelected = selectedId && drawnGraph.keptIds.has(selectedId) ? selectedId : null;
  const selectedMeta = effectiveSelected ? graph.metaById.get(effectiveSelected) ?? null : null;

  const constellationData = useMemo(
    () => ({
      nodes: drawnGraph.nodes,
      edges: drawnGraph.edges,
      positions: graph.positions,
      hits: new Set<string>(),
      selected: effectiveSelected,
      pickedEdgeId: null,
      nodeTone: pipelineNodeTone,
    }),
    [drawnGraph, graph.positions, effectiveSelected],
  );

  const describeNode = useCallback((node: MapNode) => {
    const meta = graph.metaById.get(node.id);
    if (!meta) return null;
    if (meta.kind === "trial") {
      return {
        title: `${meta.trial.id} · ${meta.trial.title}`,
        facts: [
          meta.phaseLabel,
          formatLabel(meta.trial.status),
          meta.trial.enrollment?.count !== null && meta.trial.enrollment?.count !== undefined
            ? `入组 ${formatNumber(meta.trial.enrollment.count)} 人`
            : "",
          meta.trial.resultsAvailable === true ? "已报告结果" : "",
        ].filter(Boolean),
      };
    }
    if (meta.kind === "phase") {
      return { title: `${meta.label}`, facts: [`${meta.trials.length} 项试验`, "点击局部放大"] };
    }
    if (meta.kind === "intervention") {
      return { title: meta.name, facts: ["登记干预", `关联 ${meta.trials.length} 项试验`] };
    }
    if (meta.kind === "sponsor") {
      return { title: meta.name, facts: ["主要申办方", `主导 ${meta.trials.length} 项试验`] };
    }
    return { title: meta.title, facts: [`${meta.trialCount} 项试验 · ${meta.phaseCount} 个分期`] };
  }, [graph.metaById, formatLabel]);

  const handleOpenNode = useCallback((node: MapNode) => {
    setSelectedId(node.id);
  }, []);

  const handleDismiss = useCallback(() => {
    setSelectedId(null);
  }, []);

  const hasFilter = Boolean(phaseFilter || statusFilter);
  const clearFilters = () => {
    setPhaseFilter(null);
    setStatusFilter(null);
    setSelectedId(null);
  };

  const focusTrialInGraph = (trialId: string) => {
    setViewMode("graph");
    setSelectedId(`trial:${trialId}`);
  };

  const showAccessibleList = viewMode === "cards" || (viewMode === "graph" && (!paintable || listOpen));
  const canvasLabel = `临床试验管线知识图谱，${formatNumber(graph.counts.trials)} 项试验，${formatNumber(graph.counts.phases)} 个分期，${formatNumber(graph.counts.interventions)} 项干预，${formatNumber(graph.counts.sponsors)} 家申办方。`;

  return (
    <section
      ref={stageRef}
      data-memory-stage=""
      data-theme="dark"
      data-fullscreen={full ? "true" : undefined}
      aria-label="本次登记库结果"
      className={`zone-core-surface-card flex min-w-0 flex-col overflow-hidden rounded-panel text-text ${full ? "h-screen p-3" : ""}`}
    >
      {/* Unified Observatory Head: view switch + compact metrics + stage controls */}
      <div className="memory-stage-head flex flex-wrap items-center justify-between gap-2 border-b border-faint px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="管线视图切换" className="inline-flex flex-wrap items-center gap-0.5 rounded-full border border-faint bg-surface-2 p-0.5">
            <Button size="sm" variant="text" aria-pressed={viewMode === "graph"} onClick={() => setViewMode("graph")}>
              <Network size={16} aria-hidden="true" />管线图谱
            </Button>
            <Button size="sm" variant="text" aria-pressed={viewMode === "access"} onClick={() => setViewMode("access")}>
              <BarChart3 size={16} aria-hidden="true" />准入评分与阶段
            </Button>
            <Button size="sm" variant="text" aria-pressed={viewMode === "table"} onClick={() => setViewMode("table")}>
              <Table2 size={16} aria-hidden="true" />紧凑管线表
            </Button>
            <Button size="sm" variant="text" aria-pressed={viewMode === "cards"} onClick={() => setViewMode("cards")}>
              <LayoutGrid size={16} aria-hidden="true" />详情卡片
            </Button>
          </div>
          {data && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-2 tabular-nums">
              <span>已读取 <strong className="text-text">{data.records.length}</strong> 项</span>
              {data.totalMatches !== null && <span>候选 <strong className="text-text">{data.totalMatches.toLocaleString("zh-CN")}</strong> 项</span>}
              <span className="font-mono text-text-3">ClinicalTrials.gov · {formatDay(data.queriedAt) || MISSING}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          {viewMode === "graph" && paintable && effectiveSelected && (
            <IconButton size="sm" icon={RotateCcw} label="返回全景" onClick={handleDismiss} />
          )}
          {viewMode === "graph" && paintable && rows.length > 0 && (
            <>
              <IconButton size="sm" icon={moving ? Pause : Play} label={moving ? "暂停流动" : "继续流动"} aria-pressed={!moving} active={!moving} onClick={() => setMoving((v) => !v)} />
              <IconButton size="sm" icon={LocateFixed} label="回正" onClick={() => constellationRef.current?.resetView()} />
              <IconButton size="sm" icon={ListIcon} label="节点列表" active={listOpen} aria-expanded={listOpen} aria-controls={nodeListId} onClick={() => setListOpen((v) => !v)} />
            </>
          )}
          <IconButton size="sm" icon={full ? Minimize : Maximize} label={full ? "退出全屏" : "全屏"} onClick={toggleFull} />
        </div>
      </div>

      {/* Integrated Command & Filter Ribbon */}
      <div className="space-y-2.5 border-b border-faint px-4 py-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <form
            aria-label="检索临床注册研究"
            onSubmit={(event) => { event.preventDefault(); onSearch(query); }}
            className="grid min-w-0 flex-[1_1_22rem] items-end gap-2 [@container(min-width:26rem)]:grid-cols-[minmax(0,1fr)_auto]"
          >
            <Input
              label="英文检索词或 NCT 注册号"
              value={query}
              maxLength={200}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="在当前专区内缩小范围（如药物名或 NCT 号）"
              disabled={scopeUnavailable}
            />
            <Button type="submit" variant="secondary" loading={searching} disabled={loading || scopeUnavailable || !query.trim()}>
              <Search size={16} aria-hidden="true" />检索注册研究
            </Button>
          </form>

          {viewMode === "graph" && rows.length > 0 && (
            <div role="group" aria-label="图谱图层筛选" className="flex flex-wrap items-center gap-1.5">
              {LAYER_CHIPS.map((layer) => {
                const count = layer.key === "phase" ? graph.counts.phases : layer.key === "intervention" ? graph.counts.interventions : graph.counts.sponsors;
                if (count === 0) return null;
                return (
                  <FilterChip key={layer.key} pressed={!hiddenLayers.has(layer.key)} onClick={() => toggleLayer(layer.key)}>
                    <span aria-hidden="true">{layer.mark}</span>{layer.label}
                    <span className="tabular-nums text-text-3">{count}</span>
                  </FilterChip>
                );
              })}
            </div>
          )}
        </div>

        {data && data.records.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
            <div role="group" aria-label="研究分期" className="flex flex-wrap items-center gap-1.5">
              <span className="text-caption font-semibold text-text-3">分期</span>
              {sortedPhases.map((item) => {
                const pressed = phaseFilter === item.label;
                return (
                  <FilterChip
                    key={item.label}
                    pressed={pressed}
                    aria-label={`${formatLabel(item.label)} ${item.count}`}
                    onClick={() => { setPhaseFilter(pressed ? null : item.label); setSelectedId(null); }}
                  >
                    {formatLabel(item.label)}
                    <span className="font-semibold tabular-nums text-text-3">{item.count}</span>
                  </FilterChip>
                );
              })}
            </div>

            <div role="group" aria-label="研究状态" className="flex flex-wrap items-center gap-1.5">
              <span className="text-caption font-semibold text-text-3">状态</span>
              {data.statusCounts.map((item) => {
                const pressed = statusFilter === item.label;
                return (
                  <FilterChip
                    key={item.label}
                    pressed={pressed}
                    aria-label={`${formatLabel(item.label)} ${item.count}`}
                    onClick={() => { setStatusFilter(pressed ? null : item.label); setSelectedId(null); }}
                  >
                    <span aria-hidden="true" data-status-tone={pipelineStatusTone(item.label)} className="zone-trial-status-dot h-2 w-2 shrink-0 rounded-full" />
                    {formatLabel(item.label)}
                    <span className="font-semibold tabular-nums text-text-3">{item.count}</span>
                  </FilterChip>
                );
              })}
            </div>

            {hasFilter && (
              <div className="flex items-center gap-2">
                <Tag>命中 {rows.length} 项</Tag>
                <Button variant="text" size="sm" onClick={clearFilters}>清除筛选</Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {data && (
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${viewMode === "graph" && paintable && rows.length > 0 ? "" : "p-4"}`}>
          {rows.length > 0 ? (
            <>
              {viewMode === "graph" && paintable && (
                <div className={full ? "relative isolate min-h-0 flex-1 overflow-hidden" : "relative isolate h-[clamp(440px,calc(100svh-22rem),36rem)] overflow-hidden"}>
                  <ConstellationCanvas
                    handle={constellationRef}
                    data={constellationData}
                    byId={graph.byId}
                    moving={moving}
                    label={canvasLabel}
                    onOpenNode={handleOpenNode}
                    onFocusNode={handleOpenNode}
                    onPickEdge={() => {}}
                    onDismiss={handleDismiss}
                    describeNode={describeNode}
                  />

                  {selectedMeta && (
                    <div className="pointer-events-none absolute inset-y-4 right-4 z-sticky flex w-[min(24rem,46%)] items-center justify-end">
                      <div className="pointer-events-auto max-h-full w-full overflow-y-auto">
                        <PipelineNodePreview
                          meta={selectedMeta}
                          totalTrials={rows.length}
                          formatLabel={formatLabel}
                          formatMilestone={formatMilestone}
                          renderMilestoneTrack={renderMilestoneTrack}
                          renderResultsCell={renderResultsCell}
                          onSelectId={(id) => setSelectedId(id)}
                          onClose={handleDismiss}
                        />
                      </div>
                    </div>
                  )}

                  <div className="pointer-events-none absolute bottom-3 left-3 z-sticky flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-faint bg-star-panel px-3 py-1.5 text-caption text-text-3 backdrop-blur-md">
                    <span className="tabular-nums">
                      {formatNumber(graph.counts.trials)} 项试验 · {formatNumber(graph.counts.interventions)} 项干预 · {formatNumber(graph.counts.sponsors)} 家申办方
                    </span>
                    <span className="inline-flex items-center gap-1"><span aria-hidden="true" data-status-tone="live" className="zone-trial-status-dot h-1.5 w-1.5 rounded-full" />招募中</span>
                    <span className="inline-flex items-center gap-1"><span aria-hidden="true" data-status-tone="done" className="zone-trial-status-dot h-1.5 w-1.5 rounded-full" />进行中/已完成</span>
                    <span className="inline-flex items-center gap-1"><span aria-hidden="true" data-status-tone="stop" className="zone-trial-status-dot h-1.5 w-1.5 rounded-full" />暂停/终止</span>
                    <span>◆ 已报告结果</span>
                  </div>

                  {!selectedMeta && (
                    <div role="group" aria-label="缩放管线图谱" className="absolute bottom-3 right-3 z-sticky flex items-center gap-0.5 rounded-card border border-faint bg-star-panel p-0.5 shadow-e1 backdrop-blur-md">
                      <IconButton size="sm" icon={Minus} label="缩小管线图谱" onClick={() => constellationRef.current?.zoomBy(1 / 1.25)} />
                      <IconButton size="sm" icon={Plus} label="放大管线图谱" onClick={() => constellationRef.current?.zoomBy(1.25)} />
                    </div>
                  )}
                </div>
              )}

              {viewMode === "access" && <ZonePipelineAccessView zoneId={zoneId} records={rows} />}

              {viewMode === "table" && (
                <div className="overflow-x-auto rounded-card border border-faint">
                  <table className="zone-comparison-matrix w-full border-collapse text-left text-ui">
                    <thead>
                      <tr>
                        <th scope="col" className="px-4 py-3 text-caption font-semibold text-text-2">注册号 / 研究标题</th>
                        <th scope="col" className="whitespace-nowrap px-4 py-3 text-caption font-semibold text-text-2">分期</th>
                        <th scope="col" className="whitespace-nowrap px-4 py-3 text-caption font-semibold text-text-2">研究状态</th>
                        <th scope="col" className="whitespace-nowrap px-4 py-3 text-caption font-semibold text-text-2">入组规模</th>
                        <th scope="col" className="px-4 py-3 text-caption font-semibold text-text-2">登记干预</th>
                        <th scope="col" className="px-4 py-3 text-caption font-semibold text-text-2">主要申办方</th>
                        <th scope="col" className="whitespace-nowrap px-4 py-3 text-caption font-semibold text-text-2">研究完成</th>
                        {paintable && <th scope="col" className="whitespace-nowrap px-4 py-3 text-caption font-semibold text-text-2">定位</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((trial) => (
                        <tr key={trial.id} className="border-t border-faint">
                          <td className="min-w-[16rem] px-4 py-3 align-top">
                            <div className="font-semibold leading-snug text-text">{trial.title}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <a href={trial.url} target="_blank" rel="noreferrer" className={`${linkClass} text-caption tabular-nums`}>
                                {trial.id}<ExternalLink size={16} aria-hidden="true" />
                              </a>
                              {trial.resultsAvailable === true && <Tag>已报告结果</Tag>}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 align-top text-caption font-semibold">{formatLabel(trial.phase)}</td>
                          <td className="whitespace-nowrap px-4 py-3 align-top text-caption">
                            <span className="inline-flex items-center gap-1.5">
                              <span aria-hidden="true" data-status-tone={pipelineStatusTone(trial.status)} className="zone-trial-status-dot h-2 w-2 shrink-0 rounded-full" />
                              {formatLabel(trial.status)}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 align-top text-caption tabular-nums text-text-2">{enrollmentText(trial, formatLabel)}</td>
                          <td className="min-w-[10rem] px-4 py-3 align-top text-caption text-text-2">{trial.interventions?.length ? trial.interventions.join("；") : MISSING}</td>
                          <td className="min-w-[9rem] px-4 py-3 align-top text-caption text-text-2">{trial.leadSponsor ?? MISSING}</td>
                          <td className="whitespace-nowrap px-4 py-3 align-top text-caption tabular-nums text-text-2">{formatMilestone(trial.milestones?.completion)}</td>
                          {paintable && (
                            <td className="whitespace-nowrap px-4 py-3 align-top">
                              <Button size="sm" variant="text" onClick={() => focusTrialInGraph(trial.id)}>
                                <Crosshair size={16} aria-hidden="true" />图谱聚焦
                              </Button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {showAccessibleList && (
                <div
                  id={nodeListId}
                  ref={listRef}
                  className={viewMode === "graph" && paintable ? "border-t border-faint p-4" : undefined}
                >
                  <ul aria-label="临床试验管线记录" className="space-y-3">
                    {rows.map((trial) => (
                      <li key={trial.id} className="zone-core-record-card min-w-0 rounded-panel p-4 sm:p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <h4 className="break-words text-ui font-semibold leading-relaxed">{trial.title}</h4>
                            <div className="flex flex-wrap items-center gap-2">
                              <a href={trial.url} target="_blank" rel="noreferrer" className={`${linkClass} text-caption tabular-nums`}>
                                {trial.id}<ExternalLink size={16} aria-hidden="true" />
                              </a>
                              <Tag>{formatLabel(trial.phase)}</Tag>
                              <span className="inline-flex items-center gap-1.5 text-caption text-text-2">
                                <span aria-hidden="true" data-status-tone={pipelineStatusTone(trial.status)} className="zone-trial-status-dot h-2 w-2 shrink-0 rounded-full" />
                                {formatLabel(trial.status)}
                              </span>
                              {trial.resultsAvailable === true && <Tag>已报告结果</Tag>}
                            </div>
                          </div>
                          {paintable && (
                            <Button size="sm" variant="secondary" onClick={() => focusTrialInGraph(trial.id)}>
                              <Crosshair size={16} aria-hidden="true" />图谱聚焦
                            </Button>
                          )}
                        </div>
                        {renderMilestoneTrack(trial.milestones)}
                        <dl className="mt-4 grid min-w-0 gap-x-6 gap-y-3 border-t border-border pt-3.5 [@container(min-width:36rem)]:grid-cols-2">
                          <div className="min-w-0 [overflow-wrap:anywhere]">
                            <dt className="mb-1 text-caption font-semibold text-text-3">入组规模</dt>
                            <dd className="text-ui leading-relaxed tabular-nums text-text">{enrollmentText(trial, formatLabel)}</dd>
                          </div>
                          <div className="min-w-0 [overflow-wrap:anywhere]">
                            <dt className="mb-1 text-caption font-semibold text-text-3">主要申办方</dt>
                            <dd className="text-ui leading-relaxed text-text">{trial.leadSponsor ?? MISSING}</dd>
                          </div>
                          <div className="min-w-0 [overflow-wrap:anywhere]">
                            <dt className="mb-1 text-caption font-semibold text-text-3">疾病 / 人群</dt>
                            <dd className="text-ui leading-relaxed text-text">{trial.conditions?.length ? trial.conditions.join("；") : MISSING}</dd>
                          </div>
                          <div className="min-w-0 [overflow-wrap:anywhere]">
                            <dt className="mb-1 text-caption font-semibold text-text-3">登记干预</dt>
                            <dd className="text-ui leading-relaxed text-text">{trial.interventions?.length ? trial.interventions.join("；") : MISSING}</dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <p className="rounded-card bg-home-rail px-4 py-5 text-ui text-text-2">
              {hasFilter
                ? "本次结果中没有符合当前筛选条件的研究。"
                : "没有找到符合本次检索条件的注册研究，可调整检索词再试。"}
            </p>
          )}
        </div>
      )}

      {data?.truncated && (
        <p className="border-t border-faint bg-surface-2 px-4 py-2 text-caption leading-relaxed text-text-2">
          当前仅展示部分研究。分期与状态统计只包含下方成功读取的详情。
        </p>
      )}
    </section>
  );
}
