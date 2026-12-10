import { useEffect, useMemo, useState } from "react";
import { CalendarClock, CheckCircle2, Circle, ClipboardList, ExternalLink, GitBranch, Layers, Search, Zap } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MenuSelect } from "@/components/ui/MenuSelect";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { Section } from "@/components/ui/Section";
import { Tag } from "@/components/ui/Tag";
import { webErrorMessage } from "@/lib/apiClient";
import { productRequest } from "@/lib/productClient";
import { safeWebHref } from "@/lib/readPages";
import {
  NRDL_2027_TIMELINE,
  NRDL_2027_TODOS,
  inferCatalogCluster,
  stageCountdown,
} from "./nrdlCatalogModel";

type CatalogType = "basic" | "commercial";
type ChangeKind = "added" | "removed" | "changed";
type ChangeFilter = "all" | ChangeKind;
type CatalogSubView = "changes" | "timeline" | "atc";

type Entry = {
  name: string; form: string | null; scope: string | null; coverage: string | null;
  payment: string | null; brand: string | null; agreementFrom: string | null; agreementThrough: string | null;
  section: string; number: string; url: string; page: number;
};
type Edition = { year: number; publishedOn: string; effectiveOn: string; noticeUrl: string; url: string };
type EntryChange = { id: string; kind: ChangeKind; name: string; form: string | null; fields: string[]; before: Entry | null; after: Entry | null };
type CatalogChanges = {
  status: "ready" | "unavailable" | "unsupported";
  scopeTitle: string;
  counts: Record<ChangeKind, number>; changes: EntryChange[];
  from: Edition | null; to: Edition | null; versions: Edition[];
  page: number; limit: number; total: number;
};

const TYPES: { value: CatalogType; label: string }[] = [
  { value: "basic", label: "国家基本医保目录" }, { value: "commercial", label: "商业健康保险创新药品目录" },
];
const KINDS: Record<ChangeKind, string> = { added: "新增", removed: "调出", changed: "条目调整" };
const FIELDS: Record<string, string> = {
  name: "名称", form: "剂型", section: "目录类别", coverage: "支付类别", scope: "适用范围",
  payment: "支付标准", agreementFrom: "协议起始", agreementThrough: "协议到期", brand: "商品名",
};
const SECTIONS: Record<string, string> = {
  western: "西药", traditional: "中成药", "negotiated-western": "谈判西药", "negotiated-traditional": "谈判中成药",
  "bid-western": "竞价西药", "bid-traditional": "竞价中成药", herbal: "中药饮片", commercial: "商保创新药品", "cold-otc": "复方感冒 OTC 制剂",
};

function readChanges(zoneId: string, query: URLSearchParams, signal: AbortSignal) {
  return productRequest<CatalogChanges>(`/frontier/zones/${encodeURIComponent(zoneId)}/workspace?${query}`, "GET", undefined, { signal });
}

function loadDoneTodos(zoneId: string): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(`evimed:nrdl-todos:${zoneId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function SourceLink({ url, label }: { url: string; label: string }) {
  const href = safeWebHref(url);
  return href ? <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClasses({ variant: "text", size: "sm" })}>
    {label}<ExternalLink size={16} aria-hidden="true" />
  </a> : null;
}

function EditionDetails({ edition }: { edition: Edition }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-card bg-surface-2 px-3 py-2">
    <span className="text-ui font-semibold">{edition.year} 版</span>
    {edition.publishedOn && <span className="text-caption text-text-2">发布 {edition.publishedOn}</span>}
    <span className="text-caption text-text-2">施行 {edition.effectiveOn}</span>
    <SourceLink url={edition.noticeUrl} label="官方通知" />
  </div>;
}

function EntryDetails({ entry, year }: { entry: Entry; year: number }) {
  return <div className="min-w-0 space-y-2 rounded-card bg-surface-2 p-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-ui font-semibold">{year} 版</span>
      <SourceLink url={entry.url} label="目录原文" />
    </div>
    <p className="text-ui">{entry.name}{entry.form && ` · ${entry.form}`}</p>
    <p className="text-caption text-text-2">{[SECTIONS[entry.section], entry.coverage && `${entry.coverage}类`, `目录编号 ${entry.number}`, entry.brand].filter(Boolean).join(" · ")}</p>
    {entry.scope && <p className="text-ui text-text-2">{entry.scope}</p>}
    {entry.payment && <p className="text-caption text-text-2">{entry.payment === "*" ? "支付标准未公开" : `支付标准 ${entry.payment}`}</p>}
    {entry.agreementFrom && entry.agreementThrough && <p className="text-caption text-text-2">条目有效期 {entry.agreementFrom} 至 {entry.agreementThrough}</p>}
  </div>;
}

function ChangeRow({ item, from, to }: { item: EntryChange; from: Edition; to: Edition }) {
  return <details className="zone-core-record-card group rounded-card">
    <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 rounded-card px-3 py-3 outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent">
      <span className="shrink-0 text-caption text-text-2">{KINDS[item.kind]}</span>
      <span className="min-w-0 flex-1 text-ui font-semibold [overflow-wrap:anywhere]">{item.name}{item.form && ` · ${item.form}`}</span>
      {item.fields.length > 0 && <span className="text-caption text-text-3">{item.fields.map(field => FIELDS[field]).filter(Boolean).join("、")}</span>}
      <span className="text-caption text-accent group-open:hidden">查看依据</span>
      <span className="hidden text-caption text-accent group-open:inline">收起</span>
    </summary>
    <div className={item.before && item.after ? "grid gap-2 p-3 pt-0 [@container(min-width:36rem)]:grid-cols-2" : "p-3 pt-0"}>
      {item.before && <EntryDetails entry={item.before} year={from.year} />}
      {item.after && <EntryDetails entry={item.after} year={to.year} />}
    </div>
  </details>;
}

/**
 * ③ 医保目录及调整:
 * - Official edition comparison (2025 vs 2026) with source-linked PDF pages
 * - 2027 NRDL adjustment timeline with live countdowns, annual acceleration callout & 22 persisted todos
 * - ATC / pharmacologic class grouping over recalled catalog entries
 */
export function ZoneCatalogWorkbench({ zoneId, active = true }: { zoneId: string; active?: boolean }) {
  const [subView, setSubView] = useState<CatalogSubView>("changes");
  const [selectedStage, setSelectedStage] = useState<string>("all");
  const [doneTodos, setDoneTodos] = useState<ReadonlySet<string>>(() => loadDoneTodos(zoneId));
  const [selectedCluster, setSelectedCluster] = useState<string | null>(null);

  const [type, setType] = useState<CatalogType>("basic");
  const [change, setChange] = useState<ChangeFilter>("all");
  const [draft, setDraft] = useState("");
  const [q, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [fromYear, setFromYear] = useState<number>();
  const [toYear, setToYear] = useState<number>();

  useEffect(() => {
    setDoneTodos(loadDoneTodos(zoneId));
  }, [zoneId]);

  const toggleTodo = (id: string) => {
    setDoneTodos(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        window.localStorage.setItem(`evimed:nrdl-todos:${zoneId}`, JSON.stringify([...next]));
      } catch {
        // Ignore storage quota / private mode failures.
      }
      return next;
    });
  };

  const params = new URLSearchParams({ function: "directory", type, change, q, page: String(page) });
  if (fromYear) params.set("from", String(fromYear));
  if (toYear) params.set("to", String(toYear));
  const read = useEvidenceZoneData(`workspace-directory:${zoneId}:${params}`, signal => readChanges(zoneId, params, signal), { sharedScope: "native-zones" });

  const data = read.data;
  const clusters = useMemo(() => {
    const groups = new Map<string, EntryChange[]>();
    for (const item of data?.changes ?? []) {
      const entry = item.after ?? item.before;
      const sectionLabel = entry ? SECTIONS[entry.section] ?? entry.section : "其他";
      const cluster = inferCatalogCluster(item.name, sectionLabel);
      groups.set(cluster, [...(groups.get(cluster) ?? []), item]);
    }
    return [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "zh"));
  }, [data?.changes]);

  if (!active) return null;

  const from = data?.from;
  const to = data?.to;
  const changes: { value: ChangeFilter; label: string }[] = [
    { value: "all", label: "全部" },
    ...(["added", "changed", "removed"] as const).map(kind => ({ value: kind, label: data ? `${KINDS[kind]} ${data.counts[kind]}` : KINDS[kind] })),
  ];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const visibleTodos = selectedStage === "all" ? NRDL_2027_TODOS : NRDL_2027_TODOS.filter(item => item.stageId === selectedStage);
  const doneCount = NRDL_2027_TODOS.filter(item => doneTodos.has(item.id)).length;
  const activeClusterRows = selectedCluster ? (clusters.find(([name]) => name === selectedCluster)?.[1] ?? []) : (data?.changes ?? []);

  return <div className="space-y-4">
    <div role="group" aria-label="医保目录视图切换" className="flex flex-wrap items-center justify-between gap-2">
      <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-border bg-surface-2 p-1">
        {([
          { key: "changes", label: "版本变更对照", icon: ClipboardList },
          { key: "timeline", label: `2027 年度时间轴 · ${doneCount}/${NRDL_2027_TODOS.length}`, icon: CalendarClock },
          { key: "atc", label: `ATC 分类浏览${clusters.length ? ` · ${clusters.length}` : ""}`, icon: GitBranch },
        ] as const).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            aria-pressed={subView === key}
            onClick={() => setSubView(key)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-caption font-medium transition-colors focus-visible:outline-focus ${
              subView === key ? "bg-accent text-accent-fg" : "text-text-2 hover:text-white"
            }`}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-3 py-1 text-caption text-text-2">
        <Zap size={16} className="text-accent" aria-hidden="true" />
        2027 年度节奏提速：谈判由 11 月提前至 9 月中旬
      </span>
    </div>

    {subView === "timeline" && (
      <div className="space-y-4">
        <Card className="zone-core-surface-card">
          <Section level="sub" title="2027 年度医保目录调整时间轴" count={NRDL_2027_TIMELINE.length}>
            <div className="grid gap-3 [@container(min-width:44rem)]:grid-cols-3">
              {NRDL_2027_TIMELINE.map((stage) => {
                const countdown = stageCountdown(stage.targetDate);
                const stageTodos = NRDL_2027_TODOS.filter(item => item.stageId === stage.id);
                const stageDone = stageTodos.filter(item => doneTodos.has(item.id)).length;
                const activeStage = selectedStage === stage.id;
                return (
                  <button
                    key={stage.id}
                    type="button"
                    aria-pressed={activeStage}
                    onClick={() => setSelectedStage(activeStage ? "all" : stage.id)}
                    className={`flex flex-col gap-2 rounded-card border p-3 text-left transition-colors focus-visible:outline-focus ${
                      activeStage ? "border-accent bg-accent-soft" : "border-border bg-surface-2 hover:border-border-control"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-caption font-semibold text-accent">{stage.monthLabel}</span>
                      <Tag tone={countdown.state === "soon" ? "accent" : "neutral"}>{countdown.label}</Tag>
                    </div>
                    <p className="text-ui font-semibold text-white">{stage.title}</p>
                    <p className="text-caption leading-relaxed text-text-2">{stage.summary}</p>
                    {stage.acceleratedNote && (
                      <p className="rounded-tag bg-surface px-2 py-1 text-caption text-accent">{stage.acceleratedNote}</p>
                    )}
                    <span className="mt-auto pt-1 font-mono text-caption tabular-nums text-text-3">
                      待办 {stageDone}/{stageTodos.length} · 目标日 {stage.targetDate}
                    </span>
                  </button>
                );
              })}
            </div>
          </Section>
        </Card>

        <Card className="zone-core-surface-card">
          <Section
            level="sub"
            title={selectedStage === "all" ? "年度准入 22 项待办清单" : `${NRDL_2027_TIMELINE.find(s => s.id === selectedStage)?.title ?? ""} · 挂载待办`}
            count={visibleTodos.length}
            toolbar={selectedStage !== "all" ? <Button variant="text" size="sm" onClick={() => setSelectedStage("all")}>查看全部 22 项</Button> : undefined}
          >
            <ul className="space-y-2">
              {visibleTodos.map(todo => {
                const checked = doneTodos.has(todo.id);
                const stage = NRDL_2027_TIMELINE.find(s => s.id === todo.stageId);
                return (
                  <li key={todo.id}>
                    <button
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggleTodo(todo.id)}
                      className="flex w-full items-start gap-3 rounded-card border border-border bg-surface-2 px-3 py-2.5 text-left transition-colors hover:border-border-control focus-visible:outline-focus"
                    >
                      {checked
                        ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
                        : <Circle size={16} className="mt-0.5 shrink-0 text-text-3" aria-hidden="true" />}
                      <div className="min-w-0 flex-1">
                        <p className={`text-ui font-medium ${checked ? "line-through text-text-3" : "text-white"}`}>{todo.title}</p>
                        <p className="mt-0.5 text-caption text-text-3">
                          {stage?.monthLabel} {stage?.title} · 产出物：{todo.deliverable}
                        </p>
                      </div>
                      <Tag>{todo.category}</Tag>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Section>
        </Card>
      </div>
    )}

    {subView === "atc" && (
      <Card className="zone-core-surface-card">
        <Section level="sub" title="ATC / 靶点分类归类浏览" count={data?.changes.length ?? 0}>
          {clusters.length > 0 ? (
            <div className="space-y-4">
              <div className="grid gap-2 [@container(min-width:40rem)]:grid-cols-2">
                {clusters.map(([cluster, items]) => {
                  const activeCluster = selectedCluster === cluster;
                  const pct = Math.max(8, Math.round((items.length / Math.max(1, data?.changes.length ?? 1)) * 100));
                  return (
                    <button
                      key={cluster}
                      type="button"
                      aria-pressed={activeCluster}
                      onClick={() => setSelectedCluster(activeCluster ? null : cluster)}
                      className={`rounded-card border p-3 text-left transition-colors focus-visible:outline-focus ${
                        activeCluster ? "border-accent bg-accent-soft" : "border-border bg-surface-2 hover:border-border-control"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ui font-semibold text-white">{cluster}</span>
                        <span className="font-mono text-caption tabular-nums text-accent">{items.length} 条</span>
                      </div>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>
              {from && to && (
                <ul className="space-y-2">
                  {activeClusterRows.map(item => <li key={item.id}><ChangeRow item={item} from={from} to={to} /></li>)}
                </ul>
              )}
            </div>
          ) : (
            <EmptyState icon={Layers} title="当前目录筛选结果暂无可归类条目" description="可切换回「版本变更对照」调整目录类型或筛选词。" />
          )}
        </Section>
      </Card>
    )}

    {subView === "changes" && <>
      <Card className="zone-core-filter-panel">
        <div className="space-y-3">
          {data && <p className="text-caption text-text-2">查询范围 · {data.scopeTitle}</p>}
          <div className="grid items-end gap-3 [@container(min-width:44rem)]:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.4fr)]">
            <MenuSelect label="目录类型" value={type} options={TYPES} onChange={value => { setType(value); setPage(1); }} />
            <MenuSelect label="变更类型" value={change} options={changes} onChange={value => { setChange(value); setPage(1); }} />
            <form aria-label="搜索目录变更" className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2" onSubmit={event => {
              event.preventDefault(); setQuery(draft.trim()); setPage(1);
            }}>
              <Input label="筛选本专区变更" placeholder="按药品名称或支付条件筛选" value={draft} onChange={event => setDraft(event.target.value)} maxLength={120} />
              <Button type="submit"><Search size={16} aria-hidden="true" />筛选</Button>
            </form>
          </div>
          {data?.from && data.to && <div className="grid gap-2 [@container(min-width:36rem)]:grid-cols-2">
            <EditionDetails edition={data.from} /><EditionDetails edition={data.to} />
          </div>}
          {data && data.versions.length > 2 && data.from && data.to && <div className="grid gap-2 [@container(min-width:36rem)]:grid-cols-2">
            <MenuSelect label="起始版本" value={data.from.year} options={data.versions.filter(version => version.year < (data.to?.year ?? Infinity))
              .map(version => ({ value: version.year, label: `${version.year} 版` }))} onChange={year => { setFromYear(year); setPage(1); }} />
            <MenuSelect label="对照版本" value={data.to.year} options={data.versions.filter(version => version.year > (data.from?.year ?? 0))
              .map(version => ({ value: version.year, label: `${version.year} 版` }))} onChange={year => { setToYear(year); setPage(1); }} />
          </div>}
        </div>
      </Card>
      {Boolean(read.error) && <LoadError message={webErrorMessage(read.error, { fallback: "目录对比暂不可用，请重试。" })} onRetry={read.reload} />}
      {!data && read.loading && <PendingFeedback stage="正在比较官方目录"><div aria-hidden="true" className="h-36 rounded-card bg-surface-2" /></PendingFeedback>}
      {data?.status === "unavailable" && <LoadError message="正式目录暂时无法读取，请重试。" onRetry={read.reload} />}
      {data?.status === "unsupported" && <Card className="zone-core-surface-card"><EmptyState icon={ClipboardList} title="当前版本组合无法比较" /></Card>}
      {data?.status === "ready" && from && to && <Card className="zone-core-surface-card">
        <Section level="sub" title="目录变更" count={data.total}>
          {data.changes.length ? <ul className="space-y-2">
            {data.changes.map(item => <li key={item.id}><ChangeRow item={item} from={from} to={to} /></li>)}
          </ul> : <EmptyState icon={ClipboardList} title={q ? "未找到符合筛选条件的目录变更" : "当前专区暂无此类目录变更"}
            action={q ? <Button variant="secondary" onClick={() => { setDraft(""); setQuery(""); setPage(1); }}>清除筛选</Button> : undefined} />}
          {pages > 1 && <div role="group" aria-label="目录变更分页" className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <span className="text-caption tabular-nums text-text-2">{data.page} / {pages} 页</span>
            <Button variant="secondary" size="sm" disabled={data.page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
            <Button variant="secondary" size="sm" disabled={data.page >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
          </div>}
        </Section>
      </Card>}
    </>}
  </div>;
}
