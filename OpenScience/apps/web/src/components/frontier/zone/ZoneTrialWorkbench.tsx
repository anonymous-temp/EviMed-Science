import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, Columns3, ExternalLink, LayoutGrid, Plus, Search, X } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { Input } from "@/components/ui/Input";
import { Tag } from "@/components/ui/Tag";
import { cn } from "@/lib/cn";
import { webErrorMessage } from "@/lib/apiClient";
import { fetchZoneTrialWorkspace, type ZoneTrialMode, type ZoneTrialRecord, type ZoneTrialWorkspace } from "@/lib/evidenceZoneWorkspaceClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { formatDay } from "@/lib/format";
import { ZoneCompetitorSuite } from "./ZoneCompetitorSuite";
import { ZonePipelineConstellation } from "./ZonePipelineConstellation";

const MISSING = "未报告";
const MAX_COMPARE_TRIALS = 4;

const LABELS: Record<string, string> = {
  EARLY_PHASE1: "早期 I 期", PHASE1: "I 期", PHASE2: "II 期", PHASE3: "III 期", PHASE4: "IV 期", NA: "不适用",
  RECRUITING: "招募中", NOT_YET_RECRUITING: "尚未招募", ACTIVE_NOT_RECRUITING: "进行中，停止招募", COMPLETED: "已完成",
  ENROLLING_BY_INVITATION: "受邀入组", SUSPENDED: "暂停", TERMINATED: "终止", WITHDRAWN: "撤回", UNKNOWN: "状态未知",
  INTERVENTIONAL: "干预性研究", OBSERVATIONAL: "观察性研究", ACTUAL: "实际入组", ESTIMATED: "计划入组",
  EXPERIMENTAL: "试验组", ACTIVE_COMPARATOR: "活性对照", PLACEBO_COMPARATOR: "安慰剂对照", SHAM_COMPARATOR: "假干预对照", NO_INTERVENTION: "无干预", OTHER: "其他",
  primary: "主要结局", secondary: "次要结局", other: "其他结局", ALL: "所有性别", FEMALE: "女性", MALE: "男性",
  MEDIAN: "中位数", MEAN: "均值", NUMBER: "数值", COUNT_OF_PARTICIPANTS: "参与者计数", COUNT_OF_UNITS: "单位计数",
  GEOMETRIC_MEAN: "几何均值", LEAST_SQUARES_MEAN: "最小二乘均值",
};
const label = (value: string | null) => value ? value.split(" / ").map(part => LABELS[part] ?? part).join(" / ") : MISSING;
const joined = (values: string[] | null) => values?.length ? values.join("；") : MISSING;
const linkClass = "inline-flex items-center gap-1 rounded text-link underline underline-offset-4 hover:bg-surface-2";
const trialTitle = (trial: ZoneTrialRecord) => <div className="space-y-1.5">
  <h4 className="break-words text-ui font-semibold leading-relaxed">{trial.title}</h4>
  <a href={trial.url} target="_blank" rel="noreferrer" className={`${linkClass} text-caption tabular-nums`}>{trial.id}<ExternalLink size={16} aria-hidden="true" /></a>
</div>;
const sourceCell = (trial: ZoneTrialRecord) => <div className="space-y-2 text-caption"><a href={trial.source.url} target="_blank" rel="noreferrer" className={linkClass}>注册原文<ExternalLink size={16} aria-hidden="true" /></a><div>读取：{formatDay(trial.source.retrievedAt) || MISSING}</div><div>更新：{formatDay(trial.lastUpdated) || MISSING}</div></div>;

function ResultsCell({ trial }: { trial: ZoneTrialRecord }) {
  const results = trial.reportedResults;
  const shown = results?.outcomes.reduce((total, outcome) => total + outcome.values.length, 0) ?? 0;
  return <div className="space-y-2">
    <Tag>{trial.resultsAvailable === true ? "已报告结果" : trial.resultsAvailable === false ? "尚未报告结果" : "结果状态未报告"}</Tag>
    {results && shown > 0 ? <Disclosure summary={`查看分组数值（${shown}）`}>
      <div className="space-y-3 break-words text-caption">
        {results.outcomes.map(outcome => <div key={outcome.values[0].path} className="space-y-1">
          <p className="font-semibold">{outcome.title}</p>
          <p>时间窗：{outcome.timeFrame ?? MISSING}</p>
          {outcome.population && <p>分析人群：{outcome.population}</p>}
          <p>统计量：{label(outcome.statistic)} · 单位：{outcome.unit ?? MISSING}</p>
          <ul className="space-y-1">{outcome.values.map(item => <li key={item.path}>
            <span>{[item.group, ...item.strata].join(" / ")}：<strong>{item.value}</strong></span>
            {item.groupTotals.length > 0 && <div>该结局全组分析基数：{item.groupTotals.map(total => `${total.value} ${total.unit ?? "（单位未报告）"}`).join("；")}</div>}
            {item.spread && <div>{outcome.dispersion ?? "离散程度"}：{item.spread}</div>}
            {(item.lower || item.upper) && <div>{outcome.dispersion ?? "登记范围"}：{item.lower ?? MISSING} 至 {item.upper ?? MISSING}</div>}
          </li>)}</ul>
        </div>)}
        {results.count > shown && <p>已展示 {shown} / {results.count} 个可提取的分组数值。</p>}
        <a href={trial.source.url} target="_blank" rel="noreferrer" className={linkClass}>查看登记原文中的完整结果<ExternalLink size={16} aria-hidden="true" /></a>
      </div>
    </Disclosure> : <p className="text-caption text-text-2">{trial.resultsAvailable === true ? "本次未读取到可展示的分组数值，请查看注册原文。" : "缺少结果不等于无效或零事件。"}</p>}
  </div>;
}

function milestone(value: { date: string; type: string | null } | null | undefined) {
  if (!value) return MISSING;
  const kind = value.type === "ACTUAL" ? "实际" : value.type === "ESTIMATED" ? "预计" : "类型未报告";
  return `${value.date}（${kind}）`;
}

function MilestoneTrack({ milestones }: { milestones: ZoneTrialRecord["milestones"] }) {
  if (!milestones || (!milestones.firstPosted && !milestones.start && !milestones.completion)) return null;
  const steps = [
    { key: "firstPosted", title: "首次公开", value: milestones.firstPosted },
    { key: "start", title: "研究开始", value: milestones.start },
    { key: "completion", title: "研究完成", value: milestones.completion },
  ] as const;
  return (
    <div aria-label="试验里程碑时间轴" className="zone-trial-milestone-track mt-3 grid gap-2 rounded-card px-3 py-2.5 [@container(min-width:36rem)]:grid-cols-3">
      {steps.map((step) => {
        const present = Boolean(step.value);
        const state = !step.value ? "missing" : step.value.type === "ACTUAL" ? "actual" : "estimated";
        return (
          <div key={step.key} className="flex min-w-0 items-center gap-2">
            <span aria-hidden="true" data-milestone-state={state} className="zone-trial-milestone-dot h-2 w-2 shrink-0 rounded-full" />
            <div className="min-w-0">
              <div className="text-caption text-text-3">{step.title}</div>
              <div className={cn("truncate text-caption tabular-nums", present ? "font-semibold text-text" : "text-text-3")}>
                {milestone(step.value)}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

type TrialField = { key: string; header: string; cell: (trial: ZoneTrialRecord) => ReactNode };

const COMPARISON_FIELDS: TrialField[] = [
  { key: "design", header: "研究设计", cell: trial => <div className="space-y-2"><div>{label(trial.studyType)}</div><div>分期：{label(trial.phase)}</div><div>状态：{label(trial.status)}</div></div> },
  { key: "patients", header: "研究人群", cell: trial => <div className="space-y-2"><div>{joined(trial.conditions)}</div><div>入组：{trial.enrollment?.count ?? MISSING}{trial.enrollment?.count !== null && trial.enrollment?.count !== undefined ? " 人" : ""} · {label(trial.enrollment?.type ?? null)}</div><div>{label(trial.population?.sex ?? null)} · 年龄 {trial.population?.minimumAge ?? MISSING} 至 {trial.population?.maximumAge ?? MISSING}</div>{trial.population?.eligibilityCriteria && <Disclosure summary="查看入排标准"><p className="whitespace-pre-wrap text-caption">{trial.population.eligibilityCriteria}</p></Disclosure>}</div> },
  { key: "interventions", header: "干预与对照", cell: trial => trial.arms?.length ? <div className="space-y-3">{trial.arms.map((arm, index) => <div key={index} className="space-y-1"><div className="font-semibold">{arm.label ?? MISSING}</div><div>{label(arm.type)}</div><div>{joined(arm.interventions)}</div>{arm.description && <Disclosure summary="组别说明"><p className="text-caption">{arm.description}</p></Disclosure>}</div>)}</div> : <div className="space-y-2"><div>组别与对照：{MISSING}</div><div>登记干预：{joined(trial.interventions)}</div></div> },
  { key: "outcomes", header: "研究结局", cell: trial => trial.outcomes?.length ? <div className="space-y-3">{trial.outcomes.map((outcome, index) => <div key={index} className="space-y-1"><div className="font-semibold">{label(outcome.role)}</div><div>{outcome.measure ?? MISSING}</div><div className="text-caption text-text-2">时间窗：{outcome.timeFrame ?? MISSING}</div>{outcome.description && <Disclosure summary="结局说明"><p className="text-caption">{outcome.description}</p></Disclosure>}</div>)}</div> : MISSING },
  { key: "results", header: "结果报告", cell: trial => <ResultsCell trial={trial} /> },
  { key: "source", header: "来源与时间", cell: sourceCell },
];

/**
 * Anatomy: title-scoped registry query, bounded retrieval status, constellation pipeline or structured comparison, and traceable study records.
 * Variants: interactive knowledge-graph pipeline constellation with local zoom, or descriptive side-by-side comparison.
 * States: idle, loading, empty, partial and retained results after a failed query; account changes reset local state.
 * Hit area: shared form buttons, rounded summary filters, constellation nodes and original registry links.
 * Keyboard: form submission, Escape to exit local zoom, native controls and expandable source details.
 * Long content: full study titles, wrapped fields and expandable registry details.
 * Theme: existing neutral surfaces and shared semantic tokens, without efficacy or quality ranking.
 * Responsive: constellation adapts to container size with accessible table and card list fallbacks.
 * Verification: explicit query, error recovery, late-response fencing, missing data, graph model and filter interaction tests.
 */
type TrialWorkspaceProps = {
  zoneId: string;
  zoneTitle?: string;
  mode: ZoneTrialMode;
  active?: boolean;
  defaultRead?: ReturnType<typeof useEvidenceZoneData<ZoneTrialWorkspace>>;
};

export function ZoneTrialWorkbench(props: TrialWorkspaceProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <TrialWorkspace key={`${generation}:${props.zoneId}:${props.zoneTitle ?? ""}:${props.mode}`} {...props} />;
}

function TrialWorkspace({ zoneId, zoneTitle, mode, active = true, defaultRead }: TrialWorkspaceProps) {
  const localRead = useEvidenceZoneData(`workspace-trial:${zoneId}:${mode}`,
    signal => fetchZoneTrialWorkspace(zoneId, mode, "", signal), { enabled: !defaultRead });
  const baseline = defaultRead ?? localRead;
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState("");
  const [refined, setRefined] = useState<ZoneTrialWorkspace | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [comparisonView, setComparisonView] = useState<"cards" | "matrix">("cards");
  const [selectedCompareIds, setSelectedCompareIds] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  async function search(value: string) {
    const q = value.trim(); if (!q) return;
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setAttempt(q); setSearching(true); setSearchError(null);
    try {
      const result = await fetchZoneTrialWorkspace(zoneId, mode, q, controller.signal);
      if (controller.signal.aborted || request.current !== controller) return;
      if (result.status === "unavailable" || result.status === "needs-query") {
        setSearchError(result.limitations.join("；") || "暂时无法读取注册资料，请调整检索词或重试。");
      } else {
        setRefined(result); setSelectedCompareIds([]); setComparisonView("cards");
      }
    } catch (reason) {
      if (!controller.signal.aborted && request.current === controller) setSearchError(webErrorMessage(reason, { fallback: "注册资料暂时无法读取，请重试。" }));
    } finally { if (!controller.signal.aborted && request.current === controller) setSearching(false); }
  }
  if (!active) return null;
  const result = baseline.data;
  const data = refined ?? (result?.status === "ready" || result?.status === "empty" ? result : null);
  const scopeUnavailable = !attempt && result?.status === "needs-query";
  const loading = attempt ? searching : baseline.loading;
  const baselineError = baseline.error ? webErrorMessage(baseline.error, { fallback: "注册资料暂时无法读取，请重试。" })
    : result?.status === "unavailable" ? result.limitations.join("；") || "注册资料暂时无法读取，请重试。" : null;
  const error = attempt ? searchError : baselineError;
  const retry = attempt ? () => void search(attempt) : baseline.reload;
  const rows = data?.records ?? [];
  const scope = zoneTitle ? `“${zoneTitle}”` : "当前专区标题";
  const pipeline = mode === "pipeline";
  const fields = COMPARISON_FIELDS;
  const listLabel = "注册研究对照记录";
  const knownResults = !pipeline && data ? data.records.filter(trial => trial.resultsAvailable !== null) : [];
  const activeCompareIds = selectedCompareIds.filter((id) => rows.some((trial) => trial.id === id));
  const matrixTrials = activeCompareIds.length >= 2
    ? activeCompareIds.map((id) => rows.find((trial) => trial.id === id)).filter((trial): trial is ZoneTrialRecord => Boolean(trial))
    : rows.slice(0, Math.min(3, rows.length));
  const toggleCompare = (trialId: string) => {
    setSelectedCompareIds((current) => {
      const cleaned = current.filter((id) => rows.some((trial) => trial.id === id));
      if (cleaned.includes(trialId)) return cleaned.filter((id) => id !== trialId);
      if (cleaned.length >= MAX_COMPARE_TRIALS) return cleaned;
      return [...cleaned, trialId];
    });
  };
  const openMatrix = () => {
    if (activeCompareIds.length < 2 && rows.length >= 2) {
      setSelectedCompareIds(rows.slice(0, Math.min(3, rows.length)).map((trial) => trial.id));
    }
    setComparisonView("matrix");
  };
  return <div className="min-w-0 space-y-4 [container-type:inline-size]">
    {error && <InlineAlert onRetry={loading ? undefined : retry}>{`${attempt ? `“${attempt}”` : "专区"}检索未完成。${error}${data ? " 已保留上次检索结果。" : ""}`}</InlineAlert>}
    {loading && <div role="status" className="flex items-center gap-2 px-1 py-2 text-ui text-text-2">
      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-current motion-safe:animate-pulse" />
      {attempt ? `正在读取“${attempt}”的注册资料…` : "正在读取专区关联的注册研究"}
    </div>}
    {scopeUnavailable && <EmptyState icon={Search} title="该专区暂无可用的登记库检索词" description="当前标题还没有完整的英文检索术语。" />}

    {pipeline ? (
      <ZonePipelineConstellation
        data={data}
        zoneId={zoneId}
        zoneTitle={zoneTitle}
        query={query}
        onQueryChange={setQuery}
        onSearch={(value) => void search(value)}
        searching={searching}
        loading={loading}
        scopeUnavailable={scopeUnavailable}
        formatLabel={label}
        formatMilestone={milestone}
        renderMilestoneTrack={(milestones) => <MilestoneTrack milestones={milestones} />}
        renderResultsCell={(trial) => <ResultsCell trial={trial} />}
      />
    ) : (
      <>
        <ZoneCompetitorSuite zoneId={zoneId} zoneTitle={zoneTitle} records={rows} />
        {data && <section aria-label="本次登记库结果" className="zone-core-surface-card overflow-hidden rounded-panel">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-faint px-5 py-4">
            <dl className="flex flex-wrap gap-3">
              <div className="zone-core-metric-pill rounded-card px-3.5 py-2"><dt className="text-caption text-text-2">已读取研究</dt><dd className="mt-1 flex items-baseline gap-1 text-category-research"><strong className="text-title font-semibold leading-none tabular-nums">{data.records.length}</strong><span className="text-caption">项</span></dd></div>
              {data.totalMatches !== null && <div className="zone-core-metric-pill rounded-card px-3.5 py-2"><dt className="text-caption text-text-2">登记库匹配结果</dt><dd className="mt-1 text-ui font-semibold tabular-nums">{data.totalMatches.toLocaleString("zh-CN")} 项</dd></div>}
              {data.records.length > 0 && <div className="zone-core-metric-pill rounded-card px-3.5 py-2">
                <dt className="text-caption text-text-2">已确认报告结果</dt>
                <dd className="mt-1 text-ui font-semibold tabular-nums">{knownResults.length ? `${knownResults.filter(trial => trial.resultsAvailable).length} 项` : MISSING}</dd>
                {knownResults.length > 0 && knownResults.length < data.records.length && <dd className="text-caption text-text-2">另有 {data.records.length - knownResults.length} 项状态未知</dd>}
              </div>}
            </dl>
            <p className="font-mono text-caption leading-relaxed text-text-2"><span className="block font-semibold text-accent">ClinicalTrials.gov</span>读取日期：{formatDay(data.queriedAt) || MISSING}</p>
          </div>
          {data.truncated && <p className="border-t border-faint bg-surface-2 px-4 py-2 text-caption leading-relaxed text-text-2">当前仅对照本次成功读取的研究。</p>}
        </section>}
        <form aria-label="检索临床注册研究" onSubmit={event => { event.preventDefault(); void search(query); }} className="zone-core-filter-panel grid items-end gap-3 rounded-panel p-4 [@container(min-width:30rem)]:grid-cols-[minmax(0,1fr)_auto]">
          <Input label="英文检索词或 NCT 注册号" value={query} maxLength={200} onChange={event => setQuery(event.target.value)} placeholder="在当前专区内缩小范围" disabled={scopeUnavailable} />
          <Button type="submit" variant="secondary" loading={searching} disabled={loading || scopeUnavailable || !query.trim()}><Search size={16} aria-hidden="true" />检索注册研究</Button>
        </form>

        {data && <section className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-ui font-semibold">研究对照</h3>
            </div>
            {rows.length >= 2 && (
              <div role="group" aria-label="对照视图切换" className="flex items-center gap-1.5">
                <Button size="sm" variant="text" aria-pressed={comparisonView === "cards"} onClick={() => setComparisonView("cards")}>
                  <LayoutGrid size={16} aria-hidden="true" />卡片详情
                </Button>
                <Button size="sm" variant="text" aria-pressed={comparisonView === "matrix"} onClick={openMatrix}>
                  <Columns3 size={16} aria-hidden="true" />矩阵对照
                </Button>
              </div>
            )}
          </div>
          <InlineAlert tone="info">各研究的人群、设计与结局可能不同，此处不作疗效排序，也不推断缺失结果。</InlineAlert>
          {rows.length >= 2 && (
            <div aria-label="已选对照试验托盘" className="zone-core-filter-panel flex flex-wrap items-center justify-between gap-3 rounded-panel px-4 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-ui font-semibold text-text-2">
                  对照托盘（{activeCompareIds.length} / {Math.min(MAX_COMPARE_TRIALS, rows.length)}）
                </span>
                {activeCompareIds.length > 0 ? activeCompareIds.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggleCompare(id)}
                    className="zone-compare-chip inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-caption text-accent focus-visible:outline-focus"
                  >
                    <span>{id}</span>
                    <X size={16} aria-hidden="true" />
                  </button>
                )) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {activeCompareIds.length < 2 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSelectedCompareIds(rows.slice(0, Math.min(3, rows.length)).map((trial) => trial.id));
                      setComparisonView("matrix");
                    }}
                  >
                    <Columns3 size={16} aria-hidden="true" />一键对照前 {Math.min(3, rows.length)} 项
                  </Button>
                )}
                {activeCompareIds.length > 0 && (
                  <Button size="sm" variant="text" onClick={() => { setSelectedCompareIds([]); setComparisonView("cards"); }}>
                    清空对照
                  </Button>
                )}
              </div>
            </div>
          )}
          {rows.length ? (
            comparisonView === "matrix" && matrixTrials.length >= 2 ? (
              <div className="zone-core-surface-card overflow-x-auto rounded-panel">
                <table aria-label="多试验结构化对照矩阵" className="zone-comparison-matrix w-full border-collapse text-left text-ui">
                  <thead>
                    <tr>
                      <th scope="col" className="zone-matrix-sticky w-32 px-4 py-3.5 align-top text-ui font-semibold text-text-2">
                        对照维度
                      </th>
                      {matrixTrials.map((trial) => (
                        <th key={trial.id} scope="col" className="min-w-[15rem] border-l border-faint px-4 py-3.5 align-top">
                          <div className="flex items-start justify-between gap-2">
                            <a href={trial.url} target="_blank" rel="noreferrer" className={`${linkClass} font-mono text-ui font-semibold tabular-nums`}>
                              {trial.id}<ExternalLink size={16} aria-hidden="true" />
                            </a>
                            {activeCompareIds.includes(trial.id) && activeCompareIds.length > 2 && (
                              <button
                                type="button"
                                aria-label={`移出对照 ${trial.id}`}
                                className="rounded-full p-0.5 text-text-3 hover:text-text"
                                onClick={() => toggleCompare(trial.id)}
                              >
                                <X size={16} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 text-ui font-semibold leading-snug text-text">{trial.title}</p>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <Tag>{label(trial.phase)}</Tag>
                            <Tag>{label(trial.status)}</Tag>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {COMPARISON_FIELDS.map((field) => (
                      <tr key={field.key} className="border-t border-faint">
                        <th scope="row" className="zone-matrix-sticky px-4 py-3.5 align-top text-ui font-semibold text-text-2">
                          {field.header}
                        </th>
                        {matrixTrials.map((trial) => (
                          <td key={trial.id} className="min-w-[15rem] border-l border-faint px-4 py-3.5 align-top text-ui leading-relaxed text-text [overflow-wrap:anywhere]">
                            {field.cell(trial)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <ul aria-label={listLabel} className="space-y-3">
                {rows.map(trial => {
                  const pinned = activeCompareIds.includes(trial.id);
                  const compareLimitReached = !pinned && activeCompareIds.length >= MAX_COMPARE_TRIALS;
                  return <li key={trial.id} className="zone-core-record-card min-w-0 rounded-panel p-4 sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">{trialTitle(trial)}</div>
                      {rows.length >= 2 && (
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-pressed={pinned}
                          disabled={compareLimitReached}
                          onClick={() => toggleCompare(trial.id)}
                        >
                          {pinned ? <Check size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
                          {pinned ? "已加入对照" : "加入对照"}
                        </Button>
                      )}
                    </div>
                    <dl className="mt-4 grid min-w-0 gap-x-6 gap-y-4 border-t border-border pt-4 [@container(min-width:36rem)]:grid-cols-2">
                      {fields.map(field => <div key={field.key} className="min-w-0 [overflow-wrap:anywhere]">
                        <dt className="mb-1 text-ui font-semibold text-text-3">{field.header}</dt>
                        <dd className="text-ui leading-relaxed text-text">{field.cell(trial)}</dd>
                      </div>)}
                    </dl>
                  </li>;
                })}
              </ul>
            )
          ) : <p className="rounded-card bg-home-rail px-4 py-5 text-ui text-text-2">没有找到符合本次检索条件的注册研究，可调整检索词再试。</p>}
        </section>}
      </>
    )}

    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 border-t border-faint pt-2">
      <Disclosure summary="查看检索范围与缺失说明" className="min-w-0 flex-auto" summaryClassName="text-caption">
        <div className="space-y-1 pb-2 text-caption leading-relaxed text-text-2">
          <p>按{scope}查询 ClinicalTrials.gov。每次最多检索 30 条结果、读取 12 条详情。</p>
          {data?.query && <p className="[overflow-wrap:anywhere]">本次检索词：{data.query}</p>}
          {data && data.limitations.length > 0 && <ul className="list-disc space-y-1 pl-5">{data.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul>}
        </div>
      </Disclosure>
      <a href="https://clinicaltrials.gov/" target="_blank" rel="noreferrer" className={`${linkClass} min-h-sm text-caption`}>打开登记库<ExternalLink size={16} aria-hidden="true" /></a>
    </div>
  </div>;
}
