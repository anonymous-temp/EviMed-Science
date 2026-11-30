import { useState } from "react";
import { Link } from "react-router";
import { FALSIFICATION_OUTCOMES } from "@evimed/domain";
import { formatClock, formatDay, formatDuration } from "@/lib/format";
import { productErrorMessage } from "@/lib/productClient";
import { snapshotHref } from "@/lib/readPages";
import { readResearchTeamFile, type LabelTone, type NotebookFinding, type NotebookRun, type ResearchTeamDetail } from "@/lib/researchTeamClient";
import { memberLabel } from "@/lib/researchTeamMembers";
import { Disclosure } from "@/components/ui/Disclosure";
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

/** A text file of the research, read when it is opened: a script, a results file, the review. */
function ResearchFile({ projectId, teamId, path, summary }: { projectId: string; teamId: string; path: string; summary: string }) {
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

function Labels({ labels }: { labels: NotebookFinding["labels"] }) {
  return <span className="flex flex-wrap gap-1">{labels.map(label => <Mark key={label.id} tone={label.tone}>{label.label}</Mark>)}</span>;
}

/**
 * Anatomy: the research's findings, newest last as the notebook has them — each a statement with its kind and its labels, opening
 * onto its numbers (what was stated, what the run holds at that key, the published value) and the analyses it rests on.
 * States: no finding yet reads as what will be here; a finding whose numbers do not match or whose re-run differs carries a warn label.
 * Long content: statements wrap; code and results are read when opened, inside a scrolling block.
 * Verification: ActiveResearchPage.test.tsx.
 */
export function FindingsView({ team, projectId }: { team: ResearchTeamDetail; projectId: string }) {
  const { findings, runs } = team.notebook;
  const runOf = (id: string) => runs.find(run => run.runId === id) ?? null;
  if (!findings.length) {
    return <p className="text-ui text-text-2">还没有发现。课题组写定方案、跑完分析后，每条发现会列在这里，并附上算出它的数据、代码和独立重跑的结果。</p>;
  }
  return <Section title="发现" count={`${team.notebook.counts.verified} / ${findings.length} 条已核对`}>
    <ol className="space-y-3">{findings.map(finding => <li key={finding.id} className="rounded-card border border-border p-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-caption tabular-nums text-text-3">{finding.id}</span>
        <Tag>{finding.kindLabel}</Tag>
        <span className="text-caption text-text-3">{memberLabel(finding.by)} · {at(finding.at)}</span>
      </div>
      <p className="mt-2 text-ui text-text">{finding.statement}</p>
      <div className="mt-2"><Labels labels={finding.labels} /></div>
      {finding.numbers.length > 0 && <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-caption">
        <thead className="text-text-3"><tr><th className="py-1 pr-3 font-normal">数字</th><th className="py-1 pr-3 font-normal">写的是</th><th className="py-1 pr-3 font-normal">运行结果</th><th className="py-1 pr-3 font-normal">来自</th><th className="py-1 pr-3 font-normal">发表值</th></tr></thead>
        <tbody>{finding.numbers.map((item, index) => <tr key={`${item.label}-${index}`} className="border-t border-faint">
          <td className="py-1.5 pr-3 text-text">{item.label}</td>
          <td className="py-1.5 pr-3 tabular-nums text-text">{number(item.value)}</td>
          <td className={`py-1.5 pr-3 tabular-nums ${item.state === "bound" ? "text-text" : "text-warn-strong"}`}>{item.found === null ? item.state === "bound" ? number(item.value) : "没有对应的值" : number(item.found)}</td>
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
  </Section>;
}

/** One analysis: what it was for, how long it took, whether it re-ran the same, and its code and results on demand. */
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
      {run.script && <ResearchFile projectId={projectId} teamId={teamId} path={run.script} summary={`代码 ${fileName(run.script)}`} />}
      {run.results?.path && <ResearchFile projectId={projectId} teamId={teamId} path={run.results.path} summary={`结果 ${fileName(run.results.path)}`} />}
    </div>
  </div>;
}

/**
 * Anatomy: the plan as it was registered — the question, the hypotheses, what would show them wrong, how success is judged and the
 * published numbers a verification must reproduce — then each amendment with its reason.
 * States: no plan yet reads as the step it is.
 */
export function PlanView({ team }: { team: ResearchTeamDetail }) {
  const { plan, question } = team.notebook;
  if (!plan) return <p className="text-ui text-text-2">方案还没写定。方法学会在动手分析之前，写下要检验的假设、什么结果说明错了，以及怎样判断分析回答了问题。</p>;
  const list = (items: string[]) => (items.length ? <ul className="list-disc space-y-1 pl-5">{items.map(item => <li key={item}>{item}</li>)}</ul> : "—");
  return <div className="space-y-6">
    <Section title="研究方案" count={plan.registeredAt ? `${at(plan.registeredAt)} 写定` : undefined}>
      <FactList max={20} rows={[
        { label: "课题", value: question?.text ?? team.title },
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
 * Anatomy: every data file the research read, with its version and source, then every analysis it ran, in order.
 * States: nothing yet reads as what will be here.
 */
export function DataRunsView({ team, projectId }: { team: ResearchTeamDetail; projectId: string }) {
  const { data, runs } = team.notebook;
  if (!data.length && !runs.length) return <p className="text-ui text-text-2">还没有登记数据或运行分析。每份用到的数据都会记下版本和来源，每次分析都会留下代码和结果。</p>;
  return <div className="space-y-6">
    {data.length > 0 && <Section title="数据" count={data.length}>
      <ul className="divide-y divide-faint">{data.map(item => <li key={item.id} className="py-2">
        <p className="text-ui text-text">{fileName(item.path)}</p>
        <p className="text-caption text-text-3">{[item.rows !== null ? `${item.rows} 行` : null, item.columns.length ? `${item.columns.length} 列` : null, `版本 ${short(item.sha256)}`, item.source].filter(Boolean).join(" · ")}</p>
        {item.note && <p className="text-caption text-text-2">{item.note}</p>}
      </li>)}</ul>
    </Section>}
    {runs.length > 0 && <Section title="分析" count={runs.length}>
      <div className="space-y-2">{runs.map(run => <RunLine key={run.id} run={run} projectId={projectId} teamId={team.id} />)}</div>
    </Section>}
  </div>;
}

/**
 * Anatomy: what the research produced — each deliverable with how its numbers trace to the runs, the reviews of it, the person's
 * decisions, and the close.
 * States: nothing yet; a deliverable whose numbers do not all trace carries a warn tag.
 */
export function OutputsView({ team, projectId }: { team: ResearchTeamDetail; projectId: string }) {
  const { deliverables, reviews, decisions, close } = team.notebook;
  const fromPi = decisions.filter(item => item.by === "pi");
  if (!deliverables.length && !reviews.length && !fromPi.length) return <p className="text-ui text-text-2">还没有成果。报告里的数字会从分析结果直接填入，写完后由审稿独立看过，再交给你。</p>;
  return <div className="space-y-6">
    {deliverables.length > 0 && <Section title="成果" count={deliverables.length}>
      <ul className="space-y-3">{[...deliverables].reverse().map(item => <li key={item.id} className="rounded-card border border-border p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          {item.runId && item.path ? <Link className="min-w-0 text-ui font-semibold text-accent underline" to={snapshotHref(item.runId, item.path)}>{item.title || fileName(item.path)}</Link>
            : <span className="text-ui font-semibold text-text">{item.title || fileName(item.path)}</span>}
          <span className="text-caption text-text-3">{at(item.at)}{item.versions && item.versions > 1 ? ` · 第 ${item.versions} 版` : ""}</span>
        </div>
        {item.numbers && <div className="mt-2"><Mark tone={item.numbers.tone}>{item.numbers.label}</Mark></div>}
        {item.numbers && item.numbers.lines.length > 0 && <p className="mt-2 text-caption text-warn-strong">{item.numbers.lines.slice(0, 4).map(line => `第 ${line.line} 行 ${line.numbers.join("、")}`).join("；")}</p>}
        {item.path && <div className="mt-2"><ResearchFile projectId={projectId} teamId={team.id} path={item.path} summary="查看全文" /></div>}
      </li>)}</ul>
    </Section>}
    {reviews.length > 0 && <Section title="审稿" count={reviews.length} level="sub">
      <ul className="space-y-2">{reviews.map(item => <li key={item.id} className="text-ui text-text">
        <p><span className="text-caption text-text-3">{at(item.at)}</span> {item.issues !== null ? `提出 ${item.issues} 条意见` : "审稿意见"}{item.summary ? `：${item.summary}` : ""}</p>
        {item.path && <ResearchFile projectId={projectId} teamId={team.id} path={item.path} summary="审稿意见全文" />}
      </li>)}</ul>
    </Section>}
    {fromPi.length > 0 && <Section title="你的决定" count={fromPi.length} level="sub">
      <ul className="space-y-1">{fromPi.map(item => <li key={item.id} className="text-ui text-text"><span className="text-caption text-text-3">{at(item.at)}</span> {item.text}</li>)}</ul>
    </Section>}
    {close && <Section title="结题" level="sub"><p className="text-ui text-text"><span className="text-caption text-text-3">{at(close.at)}</span> {close.summary}</p></Section>}
  </div>;
}
