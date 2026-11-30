import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { useLocation, useNavigate } from "react-router";
import { RESEARCH_TEAM_KINDS } from "@evimed/domain";
import { getWebProjectId } from "@/lib/apiClient";
import { pickFiles, uploadFilesToWorkspace } from "@/lib/backend";
import { safeWorkspacePath } from "@/lib/claimCitations";
import { formatClock, formatDay, formatLingdou } from "@/lib/format";
import { KNOWLEDGE_BASE_ACCEPT, partitionKnowledgeBaseFiles } from "@/lib/knowledgeBaseFiles";
import { productErrorMessage } from "@/lib/productClient";
import { useProjectStore } from "@/lib/projects";
import { registerTaskPane } from "@/lib/taskPane";
import { snapshotHref } from "@/lib/readPages";
import { researchDatabaseStatus } from "@/lib/researchDatabaseClient";
import {
  getResearchTeam, listResearchTeams, newResearchTeamRequestId, noteResearchTeam, pauseResearchTeam, resumeResearchTeam, startResearchTeam,
  stopResearchTeam, watchResearchTeam, type ResearchTeamDetail, type ResearchTeamList, type ResearchTeamSummary,
} from "@/lib/researchTeamClient";
import { LoadError } from "@/components/cards/LoadError";
import { PageShell } from "@/components/layout/PageShell";
import type { PageActionPlan } from "@/components/layout/HeaderActions";
import { ResearchDatabaseDialog } from "@/components/activeResearch/ResearchDatabaseDialog";
import type { ObservationPosition } from "@/components/activeResearch/ResearchPresentation";
import { ResearchObservatory } from "@/components/activeResearch/ResearchObservatory";
import { ResearchQueue, type QueueEntry, type QueueMode } from "@/components/activeResearch/ResearchQueue";
import { DataRunsView, FindingsView, OutputsView, PlanView } from "@/components/activeResearch/ResearchTeamViews";
import { runLive, streamEnded, type ObservedRun } from "@/components/activeResearch/researchRunState";
import { Button } from "@/components/ui/Button";
import { FormDialog } from "@/components/ui/FormDialog";
import { Textarea } from "@/components/ui/Input";
import { Radio } from "@/components/ui/Radio";
import { Switch } from "@/components/ui/Switch";

class MaterialInputError extends Error {}

/** How often the page reads again: the list at the sidebar's pace, and the research on show with it. */
const POLL_MS = 20_000;

/** Runs `read` every `ms`, except while the document is hidden or an action is under way (`operating`); returns what stops it. */
function pollEvery(read: () => void, ms: number, operating: { current: boolean }): () => void {
  const timer = window.setInterval(() => { if (!document.hidden && !operating.current) read(); }, ms);
  return () => window.clearInterval(timer);
}

const at = (value: string | null | undefined) => [formatDay(value), formatClock(value)].filter(Boolean).join(" ");
const SAFE_RUN = /^[A-Za-z0-9_-]{1,160}$/;

/** The views of the research on show, under the console. */
type TeamTab = "findings" | "plan" | "data" | "outputs" | "conversation";
const TEAM_TABS = [
  { value: "findings", label: "发现" }, { value: "plan", label: "方案" }, { value: "data", label: "数据与分析" }, { value: "outputs", label: "成果" }, { value: "conversation", label: "对话" },
] as const;
const TAB_VALUES = new Set<string>(TEAM_TABS.map(tab => tab.value));

/** A research in the queue: a round going says so; between rounds the research's own state does. */
function teamMode(team: ResearchTeamSummary, observed: ObservedRun | null): QueueMode {
  const latest = team.latestRun;
  if (latest && runLive(latest.id, latest.status === "running" || latest.status === "queued", observed)) return "running";
  switch (team.status) {
    case "active": return "queued";
    case "paused": return "paused";
    case "stopped": return "ended";
    case "finished": return "done";
    case "interrupted": return "interrupted";
    default: return "needs";
  }
}

/** Why a research rests, when the person should know it. A pause or stop they asked for is not one. */
function restingNote(team: ResearchTeamSummary): string | null {
  if (team.status === "paused") {
    if (team.reason === "no_progress") return "连续几轮没有新的进展，已暂停。";
    if (team.reason === "budget") return "到了这项课题的花费上限，已暂停。";
    if (team.reason === "rounds") return "已经连续推进了很多轮，先停下来等你看一看。";
    return null;
  }
  if (team.status === "interrupted") return team.reason === "credits_exhausted" || team.reason === "simulated_credits_exhausted" ? "余额不足，充值后点“继续”。" : "没能接着做下去，可以点“继续”。";
  if (team.status === "active" && team.reason === "source_changed") return "引用的研究有了变化，课题组正在重新核算。";
  if (team.status === "active" && team.reason === "scheduled_update") return "课题组正在查找新发表的证据。";
  if (team.status === "finished" && team.watch.enabled) return "已结题，持续跟踪新证据。";
  return null;
}

/**
 * 主动科研: research done by a team the person leads. Each 课题 is a notebook its members write — a plan registered before the
 * analysis, every data file's version, every analysis's code and output, findings bound to those outputs, independent re-runs, the
 * report and its review — and the page reads that notebook. The console at the head shows the round at work: the team, the live
 * picture, the operations. New research is one thing to do here (a question and its kind) and data one more.
 *
 * Anatomy: research queue; the subject row with its acts; the console; the views of the notebook under tabs.
 * Variants: a project with no research (the console's standby is the recipe); a research going, resting or closed.
 * States: the notebook's stage and the research's own state determine the words and the acts on offer.
 * Hit area: shared row, tab and action controls own the interactive targets.
 * Keyboard: queue, subject row, tabs and the selected view remain in their reading order.
 * Long content: statements and titles wrap; code and results scroll inside their block.
 * Theme: the console is the fixed dark scene; the views use the shared semantic surfaces.
 * Responsive: the team strip wraps; tables scroll sideways inside their block.
 * Verification: ActiveResearchPage.test.tsx.
 */
export function ActiveResearchPage() {
  useProjectStore(state => state.currentId);
  const projectId = getWebProjectId();
  return <ResearchWorkspace key={projectId} projectId={projectId} />;
}

/** A file visit keeps this research's place. It contains navigation identifiers only. */
function observationReturn(state: unknown, projectId: string) {
  const saved = (state as { researchReturn?: Record<string, unknown> } | null)?.researchReturn;
  if (!saved || saved.projectId !== projectId || typeof saved.team !== "string" || typeof saved.run !== "string" || !SAFE_RUN.test(saved.run)) return null;
  const position: ObservationPosition = {
    view: saved.view === "halo" ? "halo" : "flow",
    expanded: saved.expanded === true && saved.view === "halo",
    member: typeof saved.member === "string" ? saved.member : "all",
    callId: typeof saved.callId === "string" ? saved.callId : null,
  };
  const tab: TeamTab = typeof saved.tab === "string" && TAB_VALUES.has(saved.tab) ? saved.tab as TeamTab : "findings";
  return { team: saved.team, run: saved.run, position, tab };
}

function ResearchWorkspace({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [returned, setReturned] = useState(() => observationReturn(location.state, projectId));
  const [list, setList] = useState<ResearchTeamList | null>(null);
  const [listError, setListError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(returned?.team ?? null);
  const [chosen, setChosen] = useState(false);
  const [detail, setDetail] = useState<ResearchTeamDetail | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [tab, setTab] = useState<TeamTab>(returned?.tab ?? "findings");
  const [observed, setObserved] = useState<ObservedRun | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [noting, setNoting] = useState(false);
  const [intake, setIntake] = useState(false);
  const [databaseOpen, setDatabaseOpen] = useState(false);
  const [databaseAvailable, setDatabaseAvailable] = useState(false);
  const operating = useRef(false);
  // The request a research is started with, kept across the dialog's closing and opening until the research is known to have started.
  const startRequest = useRef<{ key: string; requestId: string } | null>(null);
  const listGeneration = useRef(0);
  const detailGeneration = useRef(0);
  const mounted = useRef(true);

  const teams = list?.teams ?? [];
  // Until the person chooses, the page shows what is at work: a research with a round going, then the newest.
  const opening = chosen ? null : teams.find(item => item.latestRun?.status === "running") ?? teams[0] ?? null;
  const team = teams.find(item => item.id === selectedId) ?? opening;
  const teamId = team?.id ?? null;

  const loadList = useCallback(async () => {
    const request = ++listGeneration.current;
    try {
      const answer = await listResearchTeams(projectId);
      if (mounted.current && request === listGeneration.current) { setList(answer); setListError(false); }
    } catch { if (mounted.current && request === listGeneration.current) setListError(true); }
  }, [projectId]);
  const loadDetail = useCallback(async (id: string | null) => {
    const request = ++detailGeneration.current;
    if (!id) { setDetail(null); return; }
    try {
      const answer = await getResearchTeam(projectId, id);
      if (mounted.current && request === detailGeneration.current) { setDetail(answer); setDetailError(false); }
    } catch { if (mounted.current && request === detailGeneration.current) setDetailError(true); }
  }, [projectId]);
  useEffect(() => {
    const generations = [listGeneration, detailGeneration];
    mounted.current = true; void loadList();
    return () => { mounted.current = false; for (const generation of generations) generation.current++; };
  }, [loadList]);
  useEffect(() => { void researchDatabaseStatus(projectId).then(status => { if (mounted.current) setDatabaseAvailable(status.available === true); }).catch(() => {}); }, [projectId]);
  // The research on show is read whole when it changes and with every poll; a detail of another research never stays on screen.
  useEffect(() => { setDetail(old => (old && old.id !== teamId ? null : old)); void loadDetail(teamId); }, [teamId, loadDetail]);
  const reads = useRef({ all: () => {} });
  reads.current = { all: () => { void loadList(); void loadDetail(teamId); } };
  const ended = streamEnded(observed);
  useEffect(() => { if (ended) reads.current.all(); }, [ended, observed?.runId]);
  useEffect(() => pollEvery(() => reads.current.all(), POLL_MS, operating), []);

  const queue: QueueEntry[] = teams.map(item => {
    const mode = teamMode(item, observed);
    return { key: item.id, title: item.title, kind: item.kindLabel, mode,
      meta: mode === "running" ? `第 ${item.rounds} 轮 · ${item.stageLabel}` : `${item.stageLabel} · ${item.counts.findings} 条发现${item.latestRun ? ` · ${at(item.latestRun.finishedAt ?? item.latestRun.startedAt)}` : ""}` };
  }).sort((a, b) => Number(b.mode === "running" || b.mode === "queued") - Number(a.mode === "running" || a.mode === "queued"));
  const working = teams.filter(item => teamMode(item, observed) === "running").map(item => ({ key: item.id, label: `推进“${item.title}”`, since: item.latestRun?.startedAt ?? item.statusAt }));
  const shownWork = working.find(item => item.key === teamId) ?? working[0];

  async function operation(action: () => Promise<unknown>) {
    if (operating.current) return;
    operating.current = true; setBusy(true); setActionError(null); setActionNotice(null);
    try { await action(); }
    catch (caught) { if (mounted.current) setActionError(caught instanceof MaterialInputError ? caught.message : productErrorMessage(caught)); }
    finally { operating.current = false; if (mounted.current) setBusy(false); }
  }
  /** Picks files and puts them in the project's knowledge base; what was accepted comes back, nothing when the person picked nothing. */
  const uploadToKnowledgeBase = async (current: () => boolean) => {
    const files = await pickFiles(KNOWLEDGE_BASE_ACCEPT);
    if (!current()) throw new Error("项目已切换，请重新选择资料。");
    const { accepted, refused } = partitionKnowledgeBaseFiles(files);
    if (refused.length) throw new MaterialInputError(`部分文件无法添加：${refused.map(file => `${file.name}（${file.reason}）`).join("、")}`);
    if (!accepted.length) return accepted;
    if (accepted.length > 10) throw new MaterialInputError("每次最多添加 10 份资料，请分批选择。");
    const names = await uploadFilesToWorkspace(accepted, "knowledge-base", "base", projectId, current);
    if (names.length !== accepted.length) throw new Error("上传未完成，请到知识库查看后重试。");
    return accepted;
  };
  /** 「接入数据」: into the project's knowledge base, where every research of the project reads it. */
  const connectFiles = () => { setIntake(false); void operation(async () => {
    const accepted = await uploadToKnowledgeBase(() => mounted.current && getWebProjectId() === projectId);
    if (accepted.length && mounted.current) setActionNotice(`已接入 ${accepted.length} 份资料，这个项目的课题都可以使用。`);
  }); };
  const connectData = () => { if (databaseAvailable) setIntake(true); else connectFiles(); };
  // The research's acts. The control plane keeps its state; after each the page reads at once, so it says what happened.
  const act = (action: () => Promise<unknown>) => void operation(async () => { await action(); await Promise.all([loadList(), loadDetail(teamId)]); });
  const openFile = (path: string, runId: string, position: ObservationPosition) => {
    if (!safeWorkspacePath(path) || !SAFE_RUN.test(runId) || !team) return;
    const researchReturn = { projectId, team: team.id, run: runId, tab, ...position };
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: { ...location.state, researchReturn } });
    navigate(snapshotHref(runId, path), { state: { researchOriginRun: runId } });
  };
  const onStarted = (started: ResearchTeamSummary) => {
    startRequest.current = null;
    setStarting(false); setChosen(true); setSelectedId(started.id); setTab("findings"); setReturned(null);
    setList(old => ({ available: true, teams: [started, ...(old?.teams ?? []).filter(item => item.id !== started.id)] }));
    void loadList();
  };
  const choose = (key: string) => {
    if (operating.current) return;
    setReturned(null); setChosen(true); setSelectedId(key); setTab("findings");
  };

  // Nothing is known of the research until its list has been read, or when it could not be: the recipe for a first research is not
  // shown over a read that is still out or that failed, where it would say there is none.
  const reading = list === null && !listError;
  const nothing = list !== null && teams.length === 0;
  const available = list?.available === true;
  const runId = team?.latestRun?.id ?? null;
  const live = team ? teamMode(team, observed) === "running" : false;
  const shownDetail = detail && detail.id === teamId ? detail : null;
  const actionPlan: PageActionPlan = {
    primary: { id: "start-research", label: "发起课题", disabled: !available, onSelect: () => setStarting(true) },
    secondary: [{ id: "connect-data", label: "接入数据", kind: "set", disabled: busy, onSelect: connectData }],
  };

  const resting = team && !live ? restingNote(team) : null;
  const canPause = team?.status === "active" && !busy;
  const canResume = team && !live && (team.status === "paused" || team.status === "stopped" || team.status === "interrupted" || team.status === "waiting");
  const subline = team ? [team.kindLabel, team.stageLabel, `已推进 ${team.rounds} 轮`, team.spendCny > 0 ? `消耗 ${formatLingdou(team.spendCny)}` : ""].filter(Boolean).join(" · ") : "";
  const subjectRow = team && <section aria-label="当前课题" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
    <p className="min-w-0 truncate text-caption text-text-3">{subline}</p>
    <div className="flex flex-wrap items-center gap-2">
      {resting && <p className="text-caption text-text-3">{resting}</p>}
      <Switch label="持续跟踪新证据" showLabel checked={team.watch.enabled} disabled={busy} onChange={enabled => act(() => watchResearchTeam(projectId, team.id, enabled))} />
      {canPause && <Button variant="secondary" actionKind="set" disabled={busy} onClick={() => act(() => pauseResearchTeam(projectId, team.id))}>暂停</Button>}
      {live && <Button variant="secondary" actionKind="set" disabled={busy} onClick={() => act(() => stopResearchTeam(projectId, team.id))}>停止</Button>}
      {canResume && <Button variant="secondary" actionKind="start" disabled={busy} onClick={() => act(() => resumeResearchTeam(projectId, team.id))}>继续</Button>}
      <Button variant="secondary" disabled={busy} onClick={() => setNoting(true)}>写给课题组</Button>
    </div>
  </section>;

  const body = !team ? null
    : tab === "conversation" ? <NativeResearchPane key={`${projectId}:${team.sessionId}`} projectId={projectId} sessionId={team.sessionId} onClose={() => setTab("findings")} />
      : !shownDetail ? (detailError ? <LoadError message="课题记录暂时无法载入。" onRetry={() => void loadDetail(teamId)} /> : <div role="status" aria-label="正在载入课题" className="h-40 animate-pulse rounded-card bg-surface-2" />)
        : tab === "plan" ? <PlanView team={shownDetail} />
          : tab === "data" ? <DataRunsView team={shownDetail} projectId={projectId} />
            : tab === "outputs" ? <OutputsView team={shownDetail} projectId={projectId} />
              : <FindingsView team={shownDetail} projectId={projectId} />;

  const introduction = <div className="space-y-6">
    {listError && <LoadError message="课题暂时无法载入。" onRetry={() => void loadList()} />}
    {list && !available && <p className="text-ui text-text">这个部署暂未开通课题组。</p>}
    {actionError && <p role="alert" className="text-ui text-error">{actionError}</p>}
    {actionNotice && <p role="status" className="text-ui text-text">{actionNotice}</p>}
    {reading && <div role="status" aria-label="正在载入课题" className="h-64 animate-pulse rounded-card bg-surface-2" />}
    {!reading && (!listError || teams.length > 0) && <div className="space-y-2">
      {queue.length > 0 && <ResearchQueue entries={queue} selected={teamId} disabled={busy} onSelect={choose} />}
      {subjectRow}
      <ResearchObservatory runId={runId} resume={returned && runId === returned.run ? returned.position : undefined} title={team?.title} onOpenFile={openFile} onObserved={setObserved}
        team={shownDetail ? { members: shownDetail.notebook.members, counts: {
          findings: shownDetail.notebook.counts.findings, verified: shownDetail.notebook.counts.verified, runs: shownDetail.notebook.runs.length,
          reproduced: shownDetail.notebook.runs.filter(run => run.rerun?.outcome === "identical" || run.rerun?.outcome === "within_tolerance").length,
        } } : undefined}
        standbyActions={nothing ? <>
          <Button disabled={!available} onClick={() => setStarting(true)}>发起课题</Button>
          <Button variant="secondary" actionKind="set" disabled={busy} onClick={connectData}>接入数据</Button>
        </> : undefined} />
    </div>}
  </div>;

  // With nothing yet the standby console carries the two ways to begin, and until the list is read nothing is offered at all.
  return <PageShell title="主动科研" width="wide" actionPlan={nothing || reading ? undefined : actionPlan}
    introduction={introduction}
    activity={shownWork ? { label: shownWork.label, startedAt: shownWork.since } : undefined}
    tabs={team ? { label: "课题视图", items: TEAM_TABS, value: tab, onChange: value => setTab(value as TeamTab), panelId: "research-view" } : undefined}>
    <div className="space-y-6">
      {body}
      {databaseOpen && <ResearchDatabaseDialog key={projectId} projectId={projectId} onClose={() => setDatabaseOpen(false)} onCaptured={() => {}} />}
      {starting && <StartTeamDialog projectId={projectId} request={startRequest} onClose={() => setStarting(false)} onStarted={onStarted} />}
      {noting && team && <NoteDialog onClose={() => setNoting(false)} onSend={async text => {
        await noteResearchTeam(projectId, team.id, text);
        setNoting(false); setActionNotice("已交给课题组。"); await Promise.all([loadList(), loadDetail(team.id)]);
      }} />}
      {intake && <FormDialog title="接入数据" onClose={() => setIntake(false)}><div className="flex flex-wrap gap-2">
        <Button actionKind="set" onClick={connectFiles}>上传文件</Button>
        <Button variant="secondary" onClick={() => { setIntake(false); setDatabaseOpen(true); }}>从数据库导入</Button>
      </div></FormDialog>}
    </div>
  </PageShell>;
}

/**
 * 「发起课题」: the question in the person's words and the kind of research it is. The same question retried is the same request, so a
 * lost answer cannot start it twice: the request lives with the page, not the dialog, until the page knows the research started.
 */
function StartTeamDialog({ projectId, request, onClose, onStarted }: { projectId: string; request: MutableRefObject<{ key: string; requestId: string } | null>; onClose: () => void; onStarted: (team: ResearchTeamSummary) => void }) {
  const [kind, setKind] = useState("verification");
  const [text, setText] = useState("");
  const [watch, setWatch] = useState(true);
  const [watchTouched, setWatchTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const chosen = RESEARCH_TEAM_KINDS.find(item => item.id === kind) ?? RESEARCH_TEAM_KINDS[0];
  const pick = (id: string) => { setKind(id); if (!watchTouched) setWatch(id === "verification"); };
  const submit = async () => {
    const title = text.trim();
    if (!title || busy) return;
    const key = `${kind}\u0000${title}\u0000${watch}`;
    if (request.current?.key !== key) request.current = { key, requestId: newResearchTeamRequestId() };
    setBusy(true); setFailure(null);
    try { onStarted(await startResearchTeam(projectId, { title, kind, watch, requestId: request.current.requestId })); }
    catch (caught) { setFailure(productErrorMessage(caught)); setBusy(false); }
  };
  return <FormDialog title="发起课题" busy={busy} dirty={text.trim().length > 0} onClose={() => { if (!busy) onClose(); }}><div className="space-y-4">
    <fieldset className="space-y-1">
      <legend className="text-caption text-text-3">课题类型</legend>
      {RESEARCH_TEAM_KINDS.map(item => <Radio key={item.id} name="research-kind" value={item.id} checked={kind === item.id} onChange={() => pick(item.id)} label={item.label} />)}
    </fieldset>
    <p className="text-caption text-text-2">{chosen.purpose}<br />需要：{chosen.inputs}；产出：{chosen.outputs}。</p>
    <Textarea label="研究问题" rows={4} value={text} maxLength={4000} placeholder={chosen.example ? `例如：${chosen.example}` : "写下要研究的问题"} onChange={event => setText(event.target.value)} />
    <Switch label="结题后持续跟踪新证据" showLabel checked={watch} onChange={value => { setWatchTouched(true); setWatch(value); }} />
    {failure && <p role="alert" className="text-ui text-error">{failure}</p>}
    <div className="flex justify-end gap-2"><Button variant="secondary" disabled={busy} onClick={onClose}>取消</Button><Button actionKind="start" disabled={busy || !text.trim()} onClick={() => void submit()}>{busy ? "正在启动" : "开始课题"}</Button></div>
  </div></FormDialog>;
}

/** 「写给课题组」: the person's own words, as the lead's instruction. */
function NoteDialog({ onClose, onSend }: { onClose: () => void; onSend: (text: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const send = async () => {
    const words = text.trim();
    if (!words || busy) return;
    setBusy(true); setFailure(null);
    try { await onSend(words); } catch (caught) { setFailure(productErrorMessage(caught)); setBusy(false); }
  };
  return <FormDialog title="写给课题组" busy={busy} dirty={text.trim().length > 0} onClose={() => { if (!busy) onClose(); }}><div className="space-y-4">
    <Textarea label="你的决定或要求" rows={4} value={text} maxLength={4000} placeholder="例如：主要结局改为全因死亡；补上 2025 年发表的两项试验" onChange={event => setText(event.target.value)} />
    {failure && <p role="alert" className="text-ui text-error">{failure}</p>}
    <div className="flex justify-end gap-2"><Button variant="secondary" disabled={busy} onClick={onClose}>取消</Button><Button actionKind="start" disabled={busy || !text.trim()} onClick={() => void send()}>{busy ? "正在发送" : "发送"}</Button></div>
  </div></FormDialog>;
}

/** The least a conversation pane is high, so a short window still holds the composer and some of the conversation. */
const PANE_MIN_HEIGHT = 360;

/**
 * The shell's resident native conversation, placed inside this page without creating another composer.
 *
 * The resident frame is laid over this element's rectangle (`SessionFrameHost`) and the shell clips at the window's bottom, so a pane taller
 * than what the window leaves below its top loses the frame's bottom, the composer first. The pane is therefore as tall as the window leaves
 * below its top, measured once the page has scrolled to it and again when the window changes size.
 */
function NativeResearchPane({ projectId, sessionId, onClose }: { projectId: string; sessionId: string; onClose: () => void }) {
  const pane = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = pane.current;
    if (!element) return undefined;
    const withdraw = registerTaskPane({ element, projectId, sessionId });
    element.scrollIntoView?.({ block: "start" });
    const fit = () => {
      const next = Math.max(PANE_MIN_HEIGHT, Math.floor(window.innerHeight - Math.max(0, element.getBoundingClientRect().top)));
      setHeight(old => (old === next ? old : next));
    };
    fit();
    const settle = window.requestAnimationFrame?.(fit);
    let settling: ReturnType<typeof setTimeout> | undefined;
    const resized = () => { fit(); clearTimeout(settling); settling = setTimeout(fit, 300); };
    window.addEventListener("resize", resized);
    return () => { withdraw(); window.removeEventListener("resize", resized); clearTimeout(settling); if (settle !== undefined) window.cancelAnimationFrame?.(settle); };
  }, [projectId, sessionId]);
  return <section aria-label="课题对话" className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-ui font-semibold text-text">课题对话</h2><Button variant="secondary" onClick={onClose}>收起对话</Button></div>
    <div ref={pane} role="region" aria-label="原生课题对话" className="relative" style={{ height: height ?? "100dvh", minHeight: PANE_MIN_HEIGHT }} />
  </section>;
}
