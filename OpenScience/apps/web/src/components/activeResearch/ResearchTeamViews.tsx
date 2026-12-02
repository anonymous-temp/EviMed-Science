import { lazy, Suspense, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { FALSIFICATION_OUTCOMES, RESEARCH_STEPS, entrySummary } from "@evimed/domain";
import { formatClock, formatDay, formatDuration } from "@/lib/format";
import { productErrorMessage } from "@/lib/productClient";
import { snapshotHref } from "@/lib/readPages";
import { ROOT_AGENT, type ObservedCall, type Observation } from "@/lib/researchObservation";
import { plainCall } from "@/lib/researchTeamCalls";
import {
  readResearchTeamFile, researchArchiveUrl, researchFileRawUrl, type LabelTone, type NoteContext, type NotebookEvidence,
  type NotebookFigure, type NotebookFinding, type NotebookRun, type ResearchFile, type ResearchOpenAsk, type ResearchTeamDetail,
} from "@/lib/researchTeamClient";
import { memberLabel } from "@/lib/researchTeamMembers";
import { useNarrow } from "@/lib/useMediaQuery";
import { DocumentExportActions } from "@/components/document/DocumentExportActions";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { Button } from "@/components/ui/Button";
import { DataTable } from "@/components/ui/DataTable";
import { Disclosure } from "@/components/ui/Disclosure";
import { Drawer } from "@/components/ui/Drawer";
import { FactList } from "@/components/ui/FactList";
import { Section } from "@/components/ui/Section";
import { Tag, type TagTone } from "@/components/ui/Tag";

const at = (value: string | null | undefined) => [formatDay(value), formatClock(value)].filter(Boolean).join(" ");
const TONE: Record<LabelTone, TagTone> = { ok: "neutral", warn: "warn", info: "neutral" };
/** The platform's marks: ✓ for what was checked and holds, ⚠ for what did not; a fact with neither is left plain. */
const MARK: Record<LabelTone, string> = { ok: "✓ ", warn: "⚠ ", info: "" };
function Mark({ tone, children }: { tone: LabelTone; children: string }) {
  return <Tag tone={TONE[tone]}>{`${MARK[tone]}${children}`}</Tag>;
}
const fileName = (path: string | null | undefined) => (path ? path.split("/").pop() || path : "");
const number = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? String(Number(value.toPrecision(8))) : "—");
const short = (hash: string | null | undefined) => (hash ? hash.slice(0, 10) : "—");
const LINK_CLASS = "text-ui text-accent underline-offset-2 hover:underline";
const FilePreviewInspector = lazy(() => import("@/components/inspector/FilePreviewInspector").then(module => ({ default: module.FilePreviewInspector })));

/** Something the person says to the team, from where they are reading: the instruction bar opens with this context. */
export type SayAbout = (context: NoteContext) => void;

/** A text file of the research, read when it is opened: a script, a results file, the review. */
function ResearchFileText({ projectId, teamId, path, summary }: { projectId: string; teamId: string; path: string; summary: string }) {
  const [state, setState] = useState<{ text?: string; error?: string } | null>(null);
  const load = (open: boolean) => {
    if (!open || state) return;
    setState({});
    readResearchTeamFile(projectId, teamId, path).then(file => setState({ text: file.text }), caught => setState({ error: productErrorMessage(caught) }));
  };
  return <Disclosure summary={summary} onToggle={load} summaryClassName="text-caption text-accent">
    {state?.error ? <p className="text-caption text-error">{state.error}</p>
      : state?.text === undefined ? <p className="text-caption text-text-3">正在读取</p>
        : <pre className="mt-2 max-h-96 overflow-auto rounded-card bg-surface-2 p-3 text-caption text-text">{state.text}</pre>}
  </Disclosure>;
}

/** A file: in the platform's file reader when a round wrote it, else its text in a drawer beside the page. */
function FileLink({ file, projectId, teamId, label }: { file: Pick<ResearchFile, "path" | "runId" | "name">; projectId: string; teamId: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ text?: string; error?: string } | null>(null);
  if (file.runId) return <Link className="text-ui text-accent underline-offset-2 hover:underline" to={snapshotHref(file.runId, file.path)}>{label ?? file.name}</Link>;
  const show = () => {
    setOpen(true);
    if (state) return;
    setState({});
    readResearchTeamFile(projectId, teamId, file.path).then(read => setState({ text: read.text }), caught => setState({ error: productErrorMessage(caught) }));
  };
  return <>
    <button type="button" className="text-ui text-accent underline-offset-2 hover:underline" onClick={show}>{label ?? file.name}</button>
    {open && <Drawer title={file.name} description={file.path} onClose={() => setOpen(false)} widthClassName="max-w-3xl">
      {state?.error ? <p className="text-ui text-error">{state.error}</p>
        : state?.text === undefined ? <p className="text-ui text-text-3">正在读取</p>
          : /\.md$/i.test(file.path) ? <MarkdownViewer variant="document">{state.text}</MarkdownViewer>
            : <pre className="whitespace-pre-wrap break-words text-caption text-text">{state.text}</pre>}
    </Drawer>}
  </>;
}

/** Files in a run: names side by side, each opening the file; a long run says how many more. */
function FileRun({ files, projectId, teamId, max = 12 }: { files: Pick<ResearchFile, "path" | "runId" | "name">[]; projectId: string; teamId: string; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, max);
  return <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
    {shown.map(file => <FileLink key={file.path} file={file} projectId={projectId} teamId={teamId} />)}
    {files.length > shown.length && <Button variant="text" size="sm" onClick={() => setAll(true)}>另有 {files.length - shown.length} 个</Button>}
  </span>;
}

function Labels({ labels }: { labels: NotebookFinding["labels"] }) {
  return <span className="flex flex-wrap gap-1">{labels.map(label => <Mark key={label.id} tone={label.tone}>{label.label}</Mark>)}</span>;
}

function evidenceSourceUrl({ id, idKind }: NotebookEvidence["sources"][number]) {
  if (idKind === "doi") return `https://doi.org/${id.split("/").map(encodeURIComponent).join("/")}`;
  if (idKind === "pmid") return `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(id)}/`;
  if (idKind === "nct") return `https://clinicaltrials.gov/study/${encodeURIComponent(id)}`;
  return null;
}

function EvidenceTable({ evidence }: { evidence: NotebookEvidence[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = evidence.find(item => item.id === selectedId);
  const open = (item: NotebookEvidence) => setSelectedId(item.id);
  return <Section title="证据">
    <DataTable label="证据" rows={evidence} rowKey={item => item.id} onRowOpen={open} minWidth="min-w-[22rem]" columns={[
      { key: "known", header: "已知", cell: item => <button type="button" className={`${LINK_CLASS} text-left`} onClick={() => open(item)}>
        <span className="line-clamp-2 break-words">{item.known.join("；") || "查看证据"}</span>
      </button> },
      { key: "gap", header: "空白", cell: item => <span className="line-clamp-2 break-words">{item.gap || "—"}</span> },
      { key: "sources", header: "来源数", align: "right", width: "w-20", cell: item => item.sources.length },
      { key: "searches", header: "检索数", align: "right", width: "w-20", cell: item => item.searches.length },
    ]} />
    {selected && <Drawer title="证据" onClose={() => setSelectedId(null)} widthClassName="max-w-3xl">
      <p className="mb-4 whitespace-pre-wrap break-words text-ui text-text">{selected.summary}</p>
      <FactList rows={[
        { label: "已知", value: selected.known.length ? <ul className="list-disc space-y-1 pl-5">{selected.known.map((item, index) => <li key={index}>{item}</li>)}</ul> : "—" },
        { label: "空白", value: selected.gap || "—" },
        { label: "来源", value: selected.sources.length ? <ul className="space-y-1">{selected.sources.map((source, index) => {
          const href = evidenceSourceUrl(source);
          const label = source.title ? `${source.title}（${source.id}）` : source.id;
          return <li key={`${source.id}-${index}`} className="break-words">{href ? <a className={LINK_CLASS} href={href} target="_blank" rel="noreferrer">{label}</a> : label}</li>;
        })}</ul> : "—" },
      ]} />
    </Drawer>}
  </Section>;
}

/**
 * Anatomy: the research's findings, newest last as the notebook has them — each a statement with its kind and its labels, its
 * numbers (the number's name, what was stated, what the run holds at that key, where from, the published value), the
 * pre-stated test and the analyses it rests on; 「这条不对」 tells the team, about this finding.
 * States: no finding yet; a finding whose numbers do not match or whose re-run differs carries a warn label.
 * Verification: ActiveResearchPage.test.tsx.
 */
export function FindingsView({ team, projectId, onSay }: { team: ResearchTeamDetail; projectId: string; onSay: SayAbout }) {
  const { evidence = [], findings, runs } = team.notebook;
  const runOf = (id: string) => runs.find(run => run.runId === id) ?? null;
  return <div className="space-y-6">
    {evidence.length > 0 && <EvidenceTable evidence={evidence} />}
    {findings.length > 0 ? <Section title="发现" count={`${team.notebook.counts.verified} / ${findings.length} 条已核对`}>
    <ol className="space-y-3">{findings.map(finding => <li key={finding.id} className="rounded-card border border-border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          <span className="text-caption tabular-nums text-text-3">{finding.id}</span>
          <Tag>{finding.kindLabel}</Tag>
          <span className="text-caption text-text-3">{memberLabel(finding.by)} · {at(finding.at)}</span>
        </div>
        <Button variant="text" size="sm" onClick={() => onSay({ kind: "finding", id: finding.id, label: `发现 ${finding.id}` })}>这条不对</Button>
      </div>
      <p className="mt-2 text-ui text-text">{finding.statement}</p>
      <div className="mt-2"><Labels labels={finding.labels} /></div>
      {finding.numbers.length > 0 && <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-caption">
        <thead className="text-text-3"><tr><th className="py-1 pr-3 font-normal">数字</th><th className="py-1 pr-3 font-normal">写的是</th><th className="py-1 pr-3 font-normal">运行结果</th><th className="py-1 pr-3 font-normal">来自</th><th className="py-1 pr-3 font-normal">发表值</th></tr></thead>
        <tbody>{finding.numbers.map((item, index) => <tr key={`${item.label}-${index}`} className="border-t border-faint">
          <td className="py-1.5 pr-3 text-text">{item.label}</td>
          <td className="py-1.5 pr-3 tabular-nums text-text">{number(item.value)}</td>
          <td className={`py-1.5 pr-3 tabular-nums ${item.state === "bound" ? "text-text" : "text-warn-strong"}`}>{item.found === null ? (item.state === "bound" ? number(item.value) : item.stateLabel) : number(item.found)}</td>
          <td className="py-1.5 pr-3 text-text-2">{item.run ? `${item.run}${item.key ? ` · ${item.key}` : ""}` : item.source || "文献"}</td>
          <td className="py-1.5 pr-3 tabular-nums text-text-2">{item.published === null ? "—" : `${number(item.published)}${item.publishedLabel ? `（${item.publishedLabel}）` : ""}`}</td>
        </tr>)}</tbody>
      </table></div>}
      {finding.falsification && <p className="mt-3 text-caption text-text-2">事先写定的判定：{finding.falsification.criterion || "—"} → <span className="text-text">{FALSIFICATION_OUTCOMES[finding.falsification.outcome]}</span></p>}
      {finding.sources.length > 0 && <p className="mt-1 text-caption text-text-2">依据：{finding.sources.map(source => source.title ? `${source.title}（${source.id}）` : source.id).join("；")}</p>}
      {finding.runs.length > 0 && <div className="mt-3 space-y-1">{finding.runs.map(id => {
        const run = runOf(id);
        return run ? <RunLine key={id} run={run} projectId={projectId} teamId={team.id} /> : <p key={id} className="text-caption text-warn-strong">{id} 不在分析记录里</p>;
      })}</div>}
    </li>)}</ol>
    </Section> : <p className="text-ui text-text-2">还没有发现</p>}
  </div>;
}

/** One analysis: what it was for, how long it took, whether it re-ran the same, its code and results on demand, and the attempts before it. */
function RunLine({ run, projectId, teamId }: { run: NotebookRun; projectId: string; teamId: string }) {
  const facts = [
    run.engine ? `平台计算 ${run.engine}` : run.interpreter === "r" ? "R" : "Python",
    run.durationMs !== null ? formatDuration(run.durationMs) : null,
    run.values !== null ? `${run.values} 个结果数` : null,
    run.exitCode !== null && run.exitCode !== 0 ? `退出码 ${run.exitCode}` : null,
  ].filter(Boolean).join(" · ");
  return <div className="rounded-card bg-surface-2 px-3 py-2">
    <div className="flex flex-wrap items-baseline gap-2">
      <span className="text-caption font-semibold text-text">{run.runId}</span>
      <span className="min-w-0 text-caption text-text">{run.purpose || fileName(run.script) || run.engine}</span>
      <span className="text-caption text-text-3">{facts}</span>
      {run.rerun ? <Mark tone={run.rerun.outcome === "identical" || run.rerun.outcome === "within_tolerance" ? "ok" : "warn"}>{run.rerun.label}</Mark> : !run.engine && <Tag>待独立重跑</Tag>}
      {run.exploratory && <Tag>方案写定之前</Tag>}
    </div>
    {run.rerun && run.rerun.differences.length > 0 && <p className="mt-1 text-caption text-warn-strong">重跑差异：{run.rerun.differences.slice(0, 4).map(item => `${item.key} ${number(item.original)} → ${number(item.rerun)}`).join("；")}</p>}
    {run.rerun?.inputsChanged && <p className="mt-1 text-caption text-warn-strong">重跑时代码或输入数据已经和记录时不同。</p>}
    <div className="mt-1 flex flex-wrap gap-x-4">
      {run.script && <ResearchFileText projectId={projectId} teamId={teamId} path={run.script} summary={`代码 ${fileName(run.script)}`} />}
      {run.results?.path && <ResearchFileText projectId={projectId} teamId={teamId} path={run.results.path} summary={`结果 ${fileName(run.results.path)}`} />}
      {(run.attempts?.length ?? 0) > 0 && <Disclosure summary={`此前 ${run.attempts.length} 次未成功`} summaryClassName="text-caption text-text-3">
        <ul className="mt-1 space-y-0.5">{run.attempts.map(attempt => <li key={attempt.runId} className="text-caption text-text-3">
          {attempt.runId} · {at(attempt.at)}{attempt.exitCode !== null ? ` · 退出码 ${attempt.exitCode}` : ""}
        </li>)}</ul>
      </Disclosure>}
    </div>
  </div>;
}

/**
 * Anatomy: the plan as it was registered — the question as it stands, the hypotheses, what would show them wrong, how success is
 * judged and the published numbers a verification must reproduce — then each amendment with its reason. 「修改方案」 tells the team.
 * States: no plan yet.
 */
export function PlanView({ team, onSay }: { team: ResearchTeamDetail; onSay: SayAbout }) {
  const { plan } = team.notebook;
  const said = <Button variant="text" size="sm" onClick={() => onSay({ kind: "plan", id: "", label: "研究方案" })}>修改方案</Button>;
  if (!plan) return <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-ui text-text-2">方案还没写定</p>{said}</div>;
  const list = (items: string[]) => (items.length ? <ul className="list-disc space-y-1 pl-5">{items.map(item => <li key={item}>{item}</li>)}</ul> : "—");
  const changed = team.questionChanges?.at(-1) ?? null;
  return <div className="space-y-6">
    <Section title="研究方案" count={plan.registeredAt ? `${at(plan.registeredAt)} 写定` : undefined} toolbar={said}>
      <FactList max={20} rows={[
        { label: "课题", value: changed ? <span>{team.title}<span className="block text-caption text-text-3">{at(changed.at)} 改过研究问题</span></span> : team.title },
        { label: "研究问题", value: plan.question || "—" },
        { label: "假设", value: list(plan.hypotheses) },
        { label: "目标量", value: plan.target || "—" },
        { label: "设计", value: plan.design || "—" },
        { label: "数据", value: list(plan.data) },
        { label: "方法", value: list(plan.methods) },
        { label: "什么结果说明错了", value: list(plan.falsification) },
        { label: "判定标准", value: plan.successCriterion || "—" },
        ...(plan.published.length ? [{ label: "要复现的发表值", value: list(plan.published.map(item => `${item.label} ${item.value}${item.source ? `（${item.source}）` : ""}`)) }] : []),
      ]} />
    </Section>
    {plan.amendments.length > 0 && <Section title="方案修订" count={plan.amendments.length} level="sub">
      <ol className="space-y-2">{plan.amendments.map(item => <li key={item.id} className="text-ui text-text"><span className="text-caption text-text-3">{at(item.at)}</span> {item.reason || "修订"}</li>)}</ol>
    </Section>}
  </div>;
}

/**
 * Anatomy: every data file the research read, with its version and source, then every analysis that stands, in order; a failed
 * attempt that was tried again is folded under the analysis that followed it.
 * States: nothing yet.
 */
export function DataRunsView({ team, projectId }: { team: ResearchTeamDetail; projectId: string }) {
  const { data } = team.notebook;
  const runs = team.notebook.runs.filter(run => !run.retriedBy);
  if (!data.length && !runs.length) return <p className="text-ui text-text-2">还没有数据和分析</p>;
  return <div className="space-y-6">
    {data.length > 0 && <Section title="数据" count={data.length}>
      <table className="w-full table-fixed text-left text-ui">
        <thead className="text-caption text-text-3"><tr><th className="w-1/4 py-1 pr-4 font-normal">文件</th><th className="w-28 py-1 pr-4 font-normal">规模</th><th className="w-28 py-1 pr-4 font-normal">版本</th><th className="py-1 font-normal">来源</th></tr></thead>
        <tbody>{data.map(item => <tr key={item.id} className="border-t border-faint align-baseline">
          <td className="break-all py-1.5 pr-4 text-text">{fileName(item.path)}</td>
          <td className="py-1.5 pr-4 tabular-nums text-text-2">{[item.rows !== null ? `${item.rows} 行` : null, item.columns.length ? `${item.columns.length} 列` : null].filter(Boolean).join(" · ") || "—"}</td>
          <td className="py-1.5 pr-4 font-mono text-caption text-text-3">{short(item.sha256)}</td>
          <td className="py-1.5 text-text-2">{[item.source, item.note].filter(Boolean).join(" · ") || "—"}</td>
        </tr>)}</tbody>
      </table>
    </Section>}
    {runs.length > 0 && <Section title="分析" count={runs.length}>
      <div className="space-y-2">{runs.map(run => <RunLine key={run.id} run={run} projectId={projectId} teamId={team.id} />)}</div>
    </Section>}
  </div>;
}

/**
 * 依据 as one table: a row for the data, a row per analysis that stands — what it was for, its code, its results — and a row for the
 * reviews. Each cell holds what it names, so a row is as wide as its content and no row is a file name alone across the page.
 */
function BasisTable({ team, files, projectId }: { team: ResearchTeamDetail; files: ResearchFile[]; projectId: string }) {
  const of = (role: string, analysis?: string) => files.filter(file => file.role === role && (analysis === undefined || file.analysis === analysis));
  const runs = team.notebook.runs.filter(run => !run.retriedBy && files.some(file => file.analysis === run.runId));
  const data = of("data"), reviews = of("review");
  const cell = (list: ResearchFile[]) => (list.length ? <FileRun files={list} projectId={projectId} teamId={team.id} /> : <span className="text-text-3">—</span>);
  return <table className="w-full table-fixed text-left text-ui">
    <thead className="text-caption text-text-3"><tr><th className="w-16 py-1 pr-4 font-normal" /><th className="py-1 pr-4 font-normal">内容</th><th className="w-2/5 py-1 font-normal">代码与结果</th></tr></thead>
    <tbody>
      {data.length > 0 && <tr className="border-t border-faint align-baseline"><th scope="row" className="py-1.5 pr-4 font-normal text-text-2">数据</th><td colSpan={2} className="py-1.5">{cell(data)}</td></tr>}
      {runs.map(run => <tr key={run.runId} className="border-t border-faint align-baseline">
        <th scope="row" className="py-1.5 pr-4 font-normal text-text-2">{run.runId}</th>
        <td className="py-1.5 pr-4 text-text"><span className="line-clamp-2">{run.purpose || "—"}</span></td>
        <td className="py-1.5">{cell([...of("code", run.runId), ...of("result", run.runId)])}</td>
      </tr>)}
      {reviews.length > 0 && <tr className="border-t border-faint align-baseline"><th scope="row" className="py-1.5 pr-4 font-normal text-text-2">审稿</th><td colSpan={2} className="py-1.5">{cell(reviews)}</td></tr>}
    </tbody>
  </table>;
}

function OutputFigure({ figure, projectId, teamId }: { figure: NotebookFigure; projectId: string; teamId: string }) {
  const [open, setOpen] = useState(false);
  const { path } = figure;
  if (!path) return null;
  const url = researchFileRawUrl(projectId, teamId, path);
  const caption = figure.caption || figure.figureId;
  const pdf = /\.pdf$/i.test(path);
  const close = () => setOpen(false);
  return <figure className="w-fit max-w-[240px]">
    <button type="button" aria-label={caption} onClick={() => setOpen(true)} className={`${LINK_CLASS} max-w-full`}>
      {pdf ? fileName(path) : <img src={url} alt="" loading="lazy" className="block h-auto max-w-full rounded-card" />}
    </button>
    <figcaption className="break-words text-caption text-text-2">{caption}</figcaption>
    {open && <Drawer title={caption} onClose={close} widthClassName="max-w-3xl">
      {pdf ? <>
        <a className={LINK_CLASS} href={url} download>原文件</a>
        <div className="mt-2 h-[65dvh]">
          <Suspense fallback={<p role="status" className="text-ui text-text-3">正在打开预览</p>}>
            <FilePreviewInspector embedded onClose={close} data={{ variant: "file", path, filename: fileName(path), artifact: "figure", root: "workspace", projectId }} />
          </Suspense>
        </div>
      </> : <img src={url} alt={caption} className="h-auto max-w-full" />}
    </Drawer>}
  </figure>;
}

/**
 * Anatomy: what the research produced and what it rests on. 成果: each deliverable at its latest version with how its numbers trace
 * to the runs, then what a round handed over. 依据: the data, each analysis's code and results, the reviews. Then the reviews and the
 * close, and 记录 — the notebook, receipts, templates, findings as files — folded.
 * States: nothing yet; a deliverable whose numbers do not all trace carries a warn tag.
 */
export function OutputsView({ team, projectId, onSay }: { team: ResearchTeamDetail; projectId: string; onSay: SayAbout }) {
  const { deliverables, figures = [], reviews, close } = team.notebook;
  const outputs = team.outputs ?? { results: [], basis: [], records: [] };
  const handed = outputs.results.filter(file => file.role === "presented");
  const hasResults = deliverables.length > 0 || handed.length > 0 || figures.some(figure => figure.path);
  const fileOf = (path: string | null) => outputs.results.find(file => file.path === path) ?? null;
  return <div className="space-y-8">
    {!hasResults && !outputs.basis.length && !reviews.length && <p className="text-ui text-text-2">还没有成果</p>}
    {close && <p className="text-ui text-text"><span className="text-caption text-text-3">{at(close.at)} 结题</span> {close.summary}</p>}
    {(deliverables.length > 0 || handed.length > 0) && <Section title="成果" count={deliverables.length + handed.length}>
      <ul className="space-y-3">
        {[...deliverables].reverse().map(item => {
          const file = fileOf(item.path);
          return <li key={item.id} className="rounded-card border border-border p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="min-w-0 text-ui font-semibold text-text">{item.title || fileName(item.path)}</span>
              <span className="text-caption text-text-3">{at(item.at)}{item.versions && item.versions > 1 ? ` · 第 ${item.versions} 版` : ""}</span>
            </div>
            {item.numbers && <div className="mt-2"><Mark tone={item.numbers.tone}>{item.numbers.label}</Mark></div>}
            {item.numbers && item.numbers.lines.length > 0 && <p className="mt-2 text-caption text-warn-strong">{item.numbers.lines.slice(0, 4).map(line => `第 ${line.line} 行 ${line.numbers.join("、")}`).join("；")}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
              {item.path && (file?.runId || item.runId ? <Link className="text-caption text-accent underline-offset-2 hover:underline" to={snapshotHref((file?.runId ?? item.runId)!, item.path)}>打开</Link>
                : <ResearchFileText projectId={projectId} teamId={team.id} path={item.path} summary="查看全文" />)}
              {item.path && <>
                <DocumentExportActions source={{ artifactId: item.path, root: "workspace" }} groupLabel="下载" projectId={projectId} />
                <a className={LINK_CLASS} href={researchFileRawUrl(projectId, team.id, item.path)} download>原文件</a>
              </>}
              <Button variant="text" size="sm" onClick={() => onSay({ kind: "deliverable", id: "", label: `成果“${item.title || fileName(item.path)}”` })}>修改这份成果</Button>
            </div>
          </li>;
        })}
        {handed.length > 0 && <li className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-caption text-text-3">交付文件</span><FileRun files={handed} projectId={projectId} teamId={team.id} />
        </li>}
      </ul>
    </Section>}
    {figures.some(figure => figure.path) && <div className="flex flex-wrap items-start gap-4">
      {figures.map(figure => <OutputFigure key={figure.figureId} figure={figure} projectId={projectId} teamId={team.id} />)}
    </div>}
    {outputs.basis.length > 0 && <Section title="依据" count={outputs.basis.length} level="sub">
      <BasisTable team={team} files={outputs.basis} projectId={projectId} />
    </Section>}
    {reviews.length > 0 && <Section title="审稿" count={reviews.length} level="sub">
      <ul className="space-y-2">{reviews.map(item => <li key={item.id} className="text-ui text-text">
        <p><span className="text-caption text-text-3">{at(item.at)}</span> {item.issues !== null ? `提出 ${item.issues} 条意见` : "审稿意见"}{item.summary ? `：${item.summary}` : ""}</p>
      </li>)}</ul>
    </Section>}
    {outputs.records.length > 0 && <Disclosure summary={`记录文件 ${outputs.records.length} 个`} summaryClassName="text-caption text-text-3">
      <div className="mt-2"><FileRun files={outputs.records} projectId={projectId} teamId={team.id} max={24} /></div>
    </Disclosure>}
    <a className={LINK_CLASS} href={researchArchiveUrl(projectId, team.id)} download>全部文件（压缩包）</a>
  </div>;
}

/** One operation of the round, in words, opening onto what went in and what came out. */
function OperationRow({ call, n, stage, sessionLabel }: { call: ObservedCall; n: number; stage: string; sessionLabel: (call: ObservedCall) => string | null }) {
  const [open, setOpen] = useState(false);
  const said = plainCall(call, stage, sessionLabel(call));
  const payload = (value: unknown) => { if (value === undefined || value === null) return null; if (typeof value === "string") return value; try { return JSON.stringify(value, null, 2); } catch { return null; } };
  const input = payload(call.input), output = payload(call.output);
  const clipText = (text: string | null) => (text && text.length > 4000 ? `${text.slice(0, 4000)}…` : text);
  return <li className="border-t border-faint py-1.5 first:border-t-0">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="w-10 text-caption tabular-nums text-text-3">#{String(n).padStart(3, "0")}</span>
      <span className="text-caption text-text-3">{formatClock(call.at)}</span>
      <Tag>{RESEARCH_STEPS[said.step]?.label ?? "操作"}</Tag>
      <span className="min-w-0 flex-1 text-ui text-text">{said.label}{said.detail ? ` ${said.detail}` : ""}</span>
      <span className="text-caption text-text-2">{memberLabel(said.member)}</span>
      <span className={`text-caption ${call.state === "error" ? "text-error" : "text-text-3"}`}>{call.state === "running" ? "进行中" : call.state === "error" ? "出错" : "完成"}{call.durationMs !== undefined && call.state !== "running" ? ` · ${formatDuration(call.durationMs)}` : ""}</span>
      {(input || output) && <Button variant="text" size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>原始记录</Button>}
    </div>
    {open && <div className="mt-1 grid gap-2 pl-[3.25rem] md:grid-cols-2">
      <pre aria-label="输入" className="max-h-64 overflow-auto rounded-card bg-surface-2 p-2 text-caption text-text">{clipText(input) ?? "—"}</pre>
      <pre aria-label="结果" className="max-h-64 overflow-auto rounded-card bg-surface-2 p-2 text-caption text-text">{clipText(output) ?? (call.state === "running" ? "等待结果" : "—")}</pre>
    </div>}
  </li>;
}

/**
 * Anatomy: how the research went. 本轮操作: the round's operations newest first, in words, each opening onto its raw input and
 * output. 课题记录: the notebook's entries as lines, who wrote each. 轮次: every round, when, how it ended and what it cost. The
 * round's whole conversation is one press away (`conversation`).
 * States: no round yet; a round going (its operations as they come).
 */
export function ProcessView({ team, model, conversation }: { team: ResearchTeamDetail; model: Observation | null; conversation: ReactNode }) {
  const [showConversation, setShowConversation] = useState(false);
  const calls = model?.calls ?? [];
  const total = Math.max(model?.callCount ?? 0, calls.length);
  const sessionLabel = (call: ObservedCall) => (call.agent === ROOT_AGENT ? null : model?.agents.get(call.agent)?.label ?? null);
  const timeline = notebookLines(team);
  if (showConversation) return <div className="space-y-2">
    <div className="flex justify-end"><Button variant="text" size="sm" onClick={() => setShowConversation(false)}>回到过程</Button></div>
    {conversation}
  </div>;
  return <div className="space-y-8">
    <Section title="本轮操作" count={total || undefined} toolbar={<Button variant="text" size="sm" onClick={() => setShowConversation(true)}>完整对话</Button>}>
      {calls.length ? <ol>{calls.map((call, index) => <OperationRow key={call.id} call={call} n={total - index} stage={team.stage} sessionLabel={sessionLabel} />)}</ol>
        : <p className="text-ui text-text-2">{team.latestRun ? "这一轮还没有操作" : "还没有开始"}</p>}
    </Section>
    {timeline.length > 0 && <Section title="课题记录" count={timeline.length} level="sub">
      <ol className="space-y-1">{timeline.map(line => <li key={line.id} className="flex flex-wrap items-baseline gap-x-3 text-ui">
        <span className="w-24 text-caption text-text-3">{at(line.at)}</span>
        <span className="w-12 text-caption text-text-2">{memberLabel(line.by)}</span>
        <span className="min-w-0 flex-1 text-text">{line.text}</span>
      </li>)}</ol>
    </Section>}
    {team.roundList.length > 0 && <Section title="轮次" count={team.roundList.length} level="sub">
      <table className="w-full table-fixed text-left text-ui">
        <thead className="text-caption text-text-3"><tr><th className="py-1 pr-4 font-normal">轮次</th><th className="py-1 pr-4 font-normal">开始</th><th className="py-1 pr-4 font-normal">结果</th><th className="py-1 pr-4 font-normal">用时</th><th className="py-1 font-normal">花费</th></tr></thead>
        <tbody>{[...team.roundList].reverse().map((round, index) => <tr key={round.id} className="border-t border-faint">
          <td className="py-1.5 pr-4 text-text">第 {team.roundList.length - index} 轮</td>
          <td className="py-1.5 pr-4 tabular-nums text-text-2">{at(round.startedAt)}</td>
          <td className="py-1.5 pr-4 text-text">{ROUND_WORD[round.status] ?? round.status}</td>
          <td className="py-1.5 pr-4 tabular-nums text-text-2">{round.startedAt && round.finishedAt ? formatDuration(Date.parse(round.finishedAt) - Date.parse(round.startedAt)) : "—"}</td>
          <td className="py-1.5 tabular-nums text-text-2">{round.costCny ? `${round.costCny.toFixed(2)} 灵豆` : "—"}</td>
        </tr>)}</tbody>
      </table>
    </Section>}
  </div>;
}

const ROUND_WORD: Record<string, string> = { running: "进行中", queued: "排队中", succeeded: "完成", failed: "失败", canceled: "已停止", cancelled: "已停止" };

/** The notebook's entries as the page reads them: newest first, the same words the members' cards use. */
function notebookLines(team: ResearchTeamDetail): { id: string; at: string; by: string; text: string }[] {
  const n = team.notebook;
  const rows: { id: string; at: string; by: string; text: string }[] = [];
  if (n.question) rows.push({ id: "question", at: n.question.at, by: "pi", text: entrySummary({ kind: "question", text: n.question.text }) });
  if (n.plan) {
    rows.push({ id: "plan", at: n.plan.registeredAt ?? n.plan.at, by: "methods", text: "写定研究方案" });
    for (const item of n.plan.amendments) rows.push({ id: item.id, at: item.at, by: "methods", text: entrySummary({ kind: "plan", amends: item.amends ?? "x", reason: item.reason ?? "" }) });
  }
  for (const item of n.data) rows.push({ id: item.id, at: item.at, by: "data", text: entrySummary({ kind: "data", path: item.path }) });
  for (const item of n.runs) if (!item.retriedBy) rows.push({ id: item.id, at: item.at, by: item.by, text: entrySummary({ kind: "run", runId: item.runId, purpose: item.purpose }) });
  for (const item of n.checks ?? []) rows.push({ id: item.id, at: item.at, by: item.by ?? "verify", text: entrySummary(item) });
  for (const item of n.findings) rows.push({ id: item.entryId, at: item.at, by: item.by, text: entrySummary({ kind: "finding", statement: item.statement }) });
  for (const item of n.deliverables) rows.push({ id: item.id, at: item.at, by: "writer", text: entrySummary({ kind: "deliverable", title: item.title, path: item.path }) });
  for (const item of n.reviews) rows.push({ id: item.id, at: item.at, by: "reviewer", text: entrySummary({ kind: "review", issues: item.issues }) });
  for (const item of n.decisions) rows.push({ id: item.id, at: item.at, by: item.by, text: entrySummary({ kind: item.kind, text: item.text }) });
  if (n.close) rows.push({ id: "close", at: n.close.at, by: "secretary", text: "课题完成" });
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * Anatomy: 概览 — the open ask, the question table, the research console, then the latest deliverable and findings.
 * States: nothing produced yet shows the console alone.
 */
export function OverviewView({ team, openAsk, console: consoleView, onOpen }: {
  team: ResearchTeamDetail | null; openAsk: ResearchOpenAsk | null; console: ReactNode; onOpen: (tab: "outputs" | "findings") => void;
}) {
  const questions = team?.notebook.questions ?? [];
  const narrow = useNarrow();
  const latest = team?.notebook.deliverables.at(-1) ?? null;
  const findings = team?.notebook.findings.slice(-2).reverse() ?? [];
  return <div className="space-y-6">
    {openAsk && <p className="whitespace-pre-wrap break-words text-ui text-text">{openAsk.text}</p>}
    {/* On a phone a question is its own line and what is known of it the line under it: four columns would leave the question four characters wide. */}
    {questions.length > 0 && narrow && <ul aria-label="研究问题" className="divide-y divide-border border-y border-border">
      {questions.map(question => <li key={question.id} className="py-3">
        <p className="break-words text-ui text-text">{question.text}</p>
        <p className="mt-1 text-caption text-text-3">{question.routeLabel} · {question.stateLabel}{question.answeredBy.length > 0 && <> · {question.answeredBy.map(id =>
          <a key={id} href="#research-view" className={`${LINK_CLASS} ml-1`} onClick={event => { event.preventDefault(); onOpen("findings"); }}>{id}</a>)}</>}</p>
      </li>)}
    </ul>}
    {questions.length > 0 && !narrow && <DataTable label="研究问题" rows={questions} rowKey={question => question.id} minWidth="min-w-[27rem]" columns={[
      { key: "question", header: "问题", cell: question => <span className="break-words">{question.text}</span> },
      { key: "route", header: "路线", width: "w-32", cell: question => question.routeLabel },
      { key: "state", header: "状态", width: "w-24", cell: question => question.stateLabel },
      { key: "findings", header: "依据", width: "w-24", cell: question => question.answeredBy.length ? <span className="flex flex-wrap gap-x-2">
        {question.answeredBy.map(id => <a key={id} href="#research-view" className={LINK_CLASS} onClick={event => { event.preventDefault(); onOpen("findings"); }}>{id}</a>)}
      </span> : "—" },
    ]} />}
    {consoleView}
    {(latest || findings.length > 0) && <div className="grid gap-4 md:grid-cols-2">
      {latest && <section aria-label="最新成果" className="rounded-card border border-border p-4">
        <div className="flex items-baseline justify-between gap-2"><h3 className="text-ui font-semibold text-text">最新成果</h3><Button variant="text" size="sm" onClick={() => onOpen("outputs")}>全部成果</Button></div>
        <p className="mt-2 text-ui text-text">{latest.title || fileName(latest.path)}<span className="ml-2 text-caption text-text-3">{at(latest.at)}{latest.versions && latest.versions > 1 ? ` · 第 ${latest.versions} 版` : ""}</span></p>
        {latest.numbers && <div className="mt-2"><Mark tone={latest.numbers.tone}>{latest.numbers.label}</Mark></div>}
      </section>}
      {findings.length > 0 && <section aria-label="最新发现" className="rounded-card border border-border p-4">
        <div className="flex items-baseline justify-between gap-2"><h3 className="text-ui font-semibold text-text">最新发现</h3><Button variant="text" size="sm" onClick={() => onOpen("findings")}>全部发现</Button></div>
        <ul className="mt-2 space-y-2">{findings.map(finding => <li key={finding.id} className="text-ui text-text">
          <span className="mr-2 text-caption tabular-nums text-text-3">{finding.id}</span>{finding.statement}
          <div className="mt-1"><Labels labels={finding.labels.filter(label => label.tone !== "info").slice(0, 3)} /></div>
        </li>)}</ul>
      </section>}
    </div>}
  </div>;
}
