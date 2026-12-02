import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { ChevronDown, X } from "lucide-react";
import { RESEARCH_STEPS, RESEARCH_TEAM_KINDS, RESEARCH_TEAM_STATES } from "@evimed/domain";
import { getWebProjectId, WebApiError } from "@/lib/apiClient";
import { pickFiles, uploadFilesToWorkspace } from "@/lib/backend";
import { isSubmitKey } from "@/lib/compositionKeys";
import { formatClock, formatDay, formatLingdou } from "@/lib/format";
import { KNOWLEDGE_BASE_ACCEPT, partitionKnowledgeBaseFiles } from "@/lib/knowledgeBaseFiles";
import { productErrorMessage } from "@/lib/productClient";
import { useProjectStore } from "@/lib/projects";
import { registerTaskPane } from "@/lib/taskPane";
import { researchDatabaseStatus } from "@/lib/researchDatabaseClient";
import { ROOT_AGENT } from "@/lib/researchObservation";
import { plainCall } from "@/lib/researchTeamCalls";
import {
  changeResearchQuestion, deleteResearchTeam, getResearchTeam, listResearchTeams, newResearchTeamRequestId, noteResearchTeam, pauseResearchTeam,
  renameResearchTeam, restartResearchTeam, restoreResearchTeam, resumeResearchTeam, startResearchTeam, stopResearchTeam, watchResearchTeam,
  type NoteContext, type ResearchNote, type ResearchTeamDetail, type ResearchTeamList, type ResearchTeamSummary,
} from "@/lib/researchTeamClient";
import { memberLabel } from "@/lib/researchTeamMembers";
import { toast } from "@/lib/toast";
import { LoadError } from "@/components/cards/LoadError";
import { PageShell } from "@/components/layout/PageShell";
import type { PageActionPlan } from "@/components/layout/HeaderActions";
import { ResearchDatabaseDialog } from "@/components/activeResearch/ResearchDatabaseDialog";
import { ResearchConsole, useResearchRound } from "@/components/activeResearch/ResearchConsole";
import { DataRunsView, FindingsView, OutputsView, OverviewView, PlanView, ProcessView } from "@/components/activeResearch/ResearchTeamViews";
import { runLive, streamEnded, type ObservedRun } from "@/components/activeResearch/researchRunState";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { FormDialog } from "@/components/ui/FormDialog";
import { IconButton } from "@/components/ui/IconButton";
import { Input, Textarea } from "@/components/ui/Input";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Radio } from "@/components/ui/Radio";
import type { StepRailStep } from "@/components/ui/StepRail";
import { Switch } from "@/components/ui/Switch";
import { Tag } from "@/components/ui/Tag";

class MaterialInputError extends Error {}

/** How often the page reads again: the list at the sidebar's pace; faster while a round goes, and every few seconds while one is being started. */
const POLL_MS = 20_000, LIVE_POLL_MS = 10_000, STARTING_POLL_MS = 3_000;

const at = (value: string | null | undefined) => [formatDay(value), formatClock(value)].filter(Boolean).join(" ");

/** The views of the 课题 on show. */
type TeamTab = "overview" | "outputs" | "findings" | "plan" | "data" | "process";
/** The steps each view is made of, which the rail underlines; a step's press opens its view. */
const TAB_STEPS: Record<TeamTab, readonly string[]> = { overview: [], outputs: ["write", "review", "close"], findings: ["analysis", "verify"], plan: ["plan"], data: ["data", "analysis", "verify"], process: [] };
const STEP_TAB: Record<string, TeamTab> = { plan: "plan", data: "data", analysis: "data", verify: "data", write: "outputs", review: "outputs", close: "outputs" };

const nameOf = (team: Pick<ResearchTeamSummary, "name" | "title">) => team.name || team.title;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Whether a round of the 课题 is going: the stream's word while it is open, else the record's. */
function roundGoing(team: ResearchTeamSummary, observed: ObservedRun | null) {
  const latest = team.latestRun;
  return Boolean(latest && runLive(latest.id, latest.status === "running" || latest.status === "queued", observed));
}

/** The 课题's state in a word. */
function stateWord(team: ResearchTeamSummary, observed: ObservedRun | null): string {
  if (roundGoing(team, observed)) return "进行中";
  if (team.status === "active" && !team.latestRun) return RESEARCH_TEAM_STATES.starting;
  if (team.status === "active") return "两轮之间";
  return RESEARCH_TEAM_STATES[team.status] ?? team.status;
}

/** Why a 课题 rests, when the person should know it. A pause or stop they asked for is not one. */
function restingNote(team: ResearchTeamSummary): string | null {
  if (team.status === "paused") {
    if (team.reason === "no_progress") return "连续几轮没有新的进展，已暂停";
    if (team.reason === "budget") return "到了这项课题的花费上限，已暂停";
    if (team.reason === "rounds") return "已经连续推进了很多轮，先停下来等你看一看";
    return null;
  }
  if (team.status === "interrupted") {
    if (team.reason === "credits_exhausted" || team.reason === "simulated_credits_exhausted") return "余额不足，充值后点“继续”";
    return team.latestRun ? "没能接着做下去，可以点“继续”" : "没能启动，可以点“继续”重试，或删除";
  }
  if (team.status === "active" && team.reason === "source_changed") return "引用的研究有了变化，课题组正在重新核算";
  if (team.status === "active" && team.reason === "scheduled_update") return "课题组正在查找新发表的证据";
  if (team.status === "finished" && team.watch.enabled) return "已结题，持续跟踪新证据";
  return null;
}

/**
 * 主动科研: research done by a team the person leads. Each 课题 is a notebook its members write — a plan registered before the
 * analysis, every data file's version, every analysis's code and output, findings bound to those outputs, independent re-runs, the
 * report and its review — and the page reads that notebook.
 *
 * Anatomy (2026-12-02, owner: 「页面太乱」): the header (发起课题, 接入数据); the band — which 课题 (a switcher with every 课题 by its
 * state) and its acts (暂停/继续, 持续跟踪, ⋯ 改名 · 修改研究问题 · 重新开始 · 删除), the seven steps of the research, the round going
 * (with 停止), the views; the body is the open view: 概览 (the light ring drawing the round and the instrument panels, the latest
 * deliverable and findings), 成果, 发现, 方案, 数据与分析, 过程; the dock is the instruction bar, with what the person said and what
 * became of it.
 * Variants: a project with no 课题 (the console switched on with no signal, the recipe and the two ways to begin); a 课题 starting,
 * going, resting or closed.
 * Keyboard: band, views and the open view in reading order; the instruction bar sends on Enter (Shift+Enter is a new line).
 * Responsive: the band wraps; the console's panels swipe under 620 px; tables scroll inside their block.
 * Verification: ActiveResearchPage.test.tsx.
 */
export function ActiveResearchPage() {
  useProjectStore(state => state.currentId);
  const projectId = getWebProjectId();
  return <ResearchWorkspace key={projectId} projectId={projectId} />;
}

function ResearchWorkspace({ projectId }: { projectId: string }) {
  const [list, setList] = useState<ResearchTeamList | null>(null);
  const [listError, setListError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chosen, setChosen] = useState(false);
  const [detail, setDetail] = useState<ResearchTeamDetail | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [tab, setTab] = useState<TeamTab>("overview");
  const [observed, setObserved] = useState<ObservedRun | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [dialog, setDialog] = useState<"rename" | "question" | "restart" | "delete" | null>(null);
  const [intake, setIntake] = useState(false);
  const [databaseOpen, setDatabaseOpen] = useState(false);
  const [databaseAvailable, setDatabaseAvailable] = useState(false);
  const [about, setAbout] = useState<{ context: NoteContext; nonce: number } | null>(null);
  const operating = useRef(false);
  // The request a 课题 is started with, kept across the dialog's closing and opening until the 课题 is known to have started.
  const startRequest = useRef<{ key: string; requestId: string } | null>(null);
  const listGeneration = useRef(0);
  const detailGeneration = useRef(0);
  const mounted = useRef(true);

  const teams = list?.teams ?? [];
  // Until the person chooses, the page shows what is at work: a 课题 with a round going, then the newest.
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
  // The 课题 on show is read whole when it changes and with every poll; a detail of another 课题 never stays on screen.
  useEffect(() => { setDetail(old => (old && old.id !== teamId ? null : old)); void loadDetail(teamId); }, [teamId, loadDetail]);
  const reads = useRef({ all: () => {} });
  reads.current = { all: () => { void loadList(); void loadDetail(teamId); } };

  const live = team ? roundGoing(team, observed) : false;
  const startingTeam = Boolean(team && (team.status === "starting" || (team.status === "active" && !team.latestRun)));
  const round = useResearchRound(team?.latestRun?.id ?? null, setObserved, startingTeam);
  const ended = streamEnded(observed);
  useEffect(() => { if (ended) reads.current.all(); }, [ended, observed?.runId]);
  const pace = startingTeam ? STARTING_POLL_MS : live ? LIVE_POLL_MS : POLL_MS;
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden && !operating.current) reads.current.all(); }, pace);
    return () => window.clearInterval(timer);
  }, [pace]);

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
  /** 「接入数据」: into the project's knowledge base, where every 课题 of the project reads it. */
  const connectFiles = () => { setIntake(false); void operation(async () => {
    const accepted = await uploadToKnowledgeBase(() => mounted.current && getWebProjectId() === projectId);
    if (accepted.length && mounted.current) setActionNotice(`已接入 ${accepted.length} 份资料，这个项目的课题都可以使用。`);
  }); };
  const connectData = () => { if (databaseAvailable) setIntake(true); else connectFiles(); };
  // The 课题's acts. The control plane keeps its state; after each the page reads at once, so it says what happened.
  const act = (action: () => Promise<unknown>) => void operation(async () => { await action(); await Promise.all([loadList(), loadDetail(teamId)]); });
  const onStarted = (started: ResearchTeamSummary) => {
    startRequest.current = null;
    setStarting(false); setChosen(true); setSelectedId(started.id); setTab("overview");
    setList(old => ({ available: true, teams: [started, ...(old?.teams ?? []).filter(item => item.id !== started.id)] }));
    void loadList();
  };
  const choose = (key: string) => {
    if (operating.current) return;
    setChosen(true); setSelectedId(key); setTab("overview"); setAbout(null);
  };
  const remove = (current: ResearchTeamSummary) => void operation(async () => {
    await deleteResearchTeam(projectId, current.id);
    setDialog(null); setChosen(false); setSelectedId(null);
    setList(old => (old ? { ...old, teams: old.teams.filter(item => item.id !== current.id) } : old));
    toast.success(`已删除「${clip(nameOf(current), 24)}」`, { action: { label: "撤销", onClick: () => {
      void restoreResearchTeam(projectId, current.id).then(back => { if (!mounted.current) return; setChosen(true); setSelectedId(back.id); void loadList(); },
        caught => toast.error(productErrorMessage(caught)));
    } } });
    await loadList();
  });
  const say = (context: NoteContext) => setAbout({ context, nonce: Date.now() });

  // Nothing is known of the 课题 until its list has been read, or when it could not be: the recipe for a first 课题 is not shown
  // over a read that is still out or that failed, where it would say there is none.
  const reading = list === null && !listError;
  const nothing = list !== null && teams.length === 0;
  const available = list?.available === true;
  const shownDetail = detail && detail.id === teamId ? detail : null;
  const actionPlan: PageActionPlan = {
    primary: { id: "start-research", label: "发起课题", disabled: !available, onSelect: () => setStarting(true) },
    secondary: [{ id: "connect-data", label: "接入数据", kind: "set", disabled: busy, onSelect: connectData }],
  };

  // What is under way now, in words, for the rail's end: the round's operations as the console says them.
  const sessionLabel = (agent: string) => (agent === ROOT_AGENT ? null : round.model.agents.get(agent)?.label ?? null);
  const runningNow = live ? round.model.calls.filter(call => call.state === "running").map(call => plainCall(call, team?.stage ?? "plan", sessionLabel(call.agent))) : [];
  const trailing = !team ? undefined
    : runningNow.length ? `${memberLabel(runningNow[0].member)}正在${runningNow[0].label}${runningNow[0].detail ? ` ${clip(runningNow[0].detail, 24)}` : ""}`
      : live ? "课题组正在推进" : startingTeam ? "正在启动" : restingNote(team) ?? (team.complete ? "已结题" : undefined);
  const steps: StepRailStep[] = (team?.steps ?? RESEARCH_STEPS.map(step => ({ ...step, state: "waiting" as const, count: 0, summary: "" }))).map(step => ({
    id: step.id, label: step.label, summary: step.summary || null,
    state: step.state === "done" ? "done" : step.state === "current" ? "active" : "todo",
    onSelect: () => setTab(STEP_TAB[step.id] ?? "overview"),
  }));
  const counts = shownDetail?.notebook.counts ?? team?.counts;
  const handed = shownDetail?.outputs?.results.filter(file => file.role === "presented").length ?? 0;
  const tabs = [
    { value: "overview" as const, label: "概览" },
    { value: "outputs" as const, label: "成果", count: (counts?.deliverables ?? 0) + handed || undefined },
    { value: "findings" as const, label: "发现", count: counts?.findings || undefined },
    { value: "plan" as const, label: "方案" },
    { value: "data" as const, label: "数据与分析", count: counts?.analyses || undefined },
    { value: "process" as const, label: "过程" },
  ];

  const consoleView = <ResearchConsole team={team} detail={shownDetail} round={round} footer={nothing ? <div className="hf-foot">
    <p>提出一个课题，课题组先写定方案，再取数、分析、独立重跑核对，最后成稿送审。每个数字都能追到算出它的数据和代码。</p>
    <div><Button disabled={!available} onClick={() => setStarting(true)}>发起课题</Button><Button variant="secondary" actionKind="set" disabled={busy} onClick={connectData}>接入数据</Button></div>
  </div> : undefined} />;
  const conversation = team ? <NativeResearchPane key={`${projectId}:${team.sessionId}`} projectId={projectId} sessionId={team.sessionId} /> : null;
  const body = !team ? null
    : tab === "overview" ? <OverviewView team={shownDetail} console={consoleView} onOpen={setTab} />
      : !shownDetail ? (detailError ? <LoadError message="课题记录暂时无法载入。" onRetry={() => void loadDetail(teamId)} /> : <div role="status" aria-label="正在载入课题" className="h-40 animate-pulse rounded-card bg-surface-2" />)
        : tab === "plan" ? <PlanView team={shownDetail} onSay={say} />
          : tab === "data" ? <DataRunsView team={shownDetail} projectId={projectId} />
            : tab === "outputs" ? <OutputsView team={shownDetail} projectId={projectId} onSay={say} />
              : tab === "process" ? <ProcessView team={shownDetail} model={round.runId ? round.model : null} conversation={conversation} />
                : <FindingsView team={shownDetail} projectId={projectId} onSay={say} />;

  const activity = team && (live || startingTeam) ? {
    label: live ? `推进「${clip(nameOf(team), 24)}」` : `启动「${clip(nameOf(team), 24)}」`,
    startedAt: live ? team.latestRun?.startedAt ?? team.statusAt : team.statusAt,
    onCancel: () => act(() => stopResearchTeam(projectId, team.id)), cancelling: busy, cancelLabel: "停止",
  } : undefined;

  return <PageShell title="主动科研" width="wide" actionPlan={nothing || reading ? undefined : actionPlan}
    contextBar={team ? <TeamBar teams={teams} team={team} observed={observed} busy={busy} onChoose={choose}
      onPause={() => act(() => pauseResearchTeam(projectId, team.id))} onResume={() => act(() => resumeResearchTeam(projectId, team.id))}
      onWatch={enabled => act(() => watchResearchTeam(projectId, team.id, enabled))} onDialog={setDialog} live={live} /> : undefined}
    steps={team ? { label: "课题进度", steps, activeSteps: TAB_STEPS[tab], trailing, visible: true } : undefined}
    activity={activity}
    tabs={team ? { label: "课题视图", items: tabs, value: tab, onChange: value => setTab(value as TeamTab), panelId: "research-view" } : undefined}
    dock={team ? <InstructionBar key={team.id} notes={shownDetail?.notes ?? []} about={about} onClearAbout={() => setAbout(null)}
      onSend={async (text, context) => {
        await noteResearchTeam(projectId, team.id, text, context);
        setAbout(null); setActionNotice("已交给课题组。"); await Promise.all([loadList(), loadDetail(team.id)]);
      }} /> : undefined}>
    <div className="space-y-6">
      {listError && <LoadError message="课题暂时无法载入。" onRetry={() => void loadList()} />}
      {list && !available && <p className="text-ui text-text">这个部署暂未开通课题组。</p>}
      {actionError && <p role="alert" className="text-ui text-error">{actionError}</p>}
      {actionNotice && <p role="status" className="text-ui text-text">{actionNotice}</p>}
      {reading && <div role="status" aria-label="正在载入课题" className="h-64 animate-pulse rounded-card bg-surface-2" />}
      {nothing && consoleView}
      {body}
      {databaseOpen && <ResearchDatabaseDialog key={projectId} projectId={projectId} onClose={() => setDatabaseOpen(false)} onCaptured={() => {}} />}
      {starting && <StartTeamDialog projectId={projectId} request={startRequest} onClose={() => setStarting(false)} onStarted={onStarted} />}
      {dialog === "rename" && team && <RenameDialog team={team} onClose={() => setDialog(null)} onSave={async name => {
        await renameResearchTeam(projectId, team.id, name); setDialog(null); await loadList();
      }} />}
      {dialog === "question" && team && <QuestionDialog team={team} onClose={() => setDialog(null)} onSave={async text => {
        await changeResearchQuestion(projectId, team.id, text); setDialog(null); setActionNotice("研究问题已改，课题组会据此修订方案。"); await Promise.all([loadList(), loadDetail(team.id)]);
      }} />}
      {dialog === "restart" && team && <ConfirmDialog title="重新开始这个课题？" subject={clip(nameOf(team), 40)} confirmLabel="重新开始" tone="danger" busy={busy}
        consequences="正在进行的一轮会停止，课题组从写方案开始重新做。" recovery="已有的记录保留在项目文件的 research/archive 里。"
        onCancel={() => setDialog(null)} onConfirm={() => act(async () => { await restartResearchTeam(projectId, team.id); setDialog(null); setTab("overview"); })} />}
      {dialog === "delete" && team && <ConfirmDialog title="删除这个课题？" subject={clip(nameOf(team), 40)} confirmLabel="删除" tone="danger" busy={busy}
        consequences="正在进行的一轮会停止，课题从这里移除；文件留在项目里。" recovery="删除后可以立即撤销。"
        onCancel={() => setDialog(null)} onConfirm={() => remove(team)} />}
      {intake && <FormDialog title="接入数据" onClose={() => setIntake(false)}><div className="flex flex-wrap gap-2">
        <Button actionKind="set" onClick={connectFiles}>上传文件</Button>
        <Button variant="secondary" onClick={() => { setIntake(false); setDatabaseOpen(true); }}>从数据库导入</Button>
      </div></FormDialog>}
    </div>
  </PageShell>;
}

/**
 * The band's first row: which 课题 is on show (a switcher holding every 课题 under its state) and what can be done with it.
 */
function TeamBar({ teams, team, observed, busy, live, onChoose, onPause, onResume, onWatch, onDialog }: {
  teams: ResearchTeamSummary[]; team: ResearchTeamSummary; observed: ObservedRun | null; busy: boolean; live: boolean;
  onChoose: (id: string) => void; onPause: () => void; onResume: () => void; onWatch: (enabled: boolean) => void;
  onDialog: (dialog: "rename" | "question" | "restart" | "delete") => void;
}) {
  const groups: { heading: string; items: ResearchTeamSummary[] }[] = [
    { heading: "进行中", items: teams.filter(item => roundGoing(item, observed) || item.status === "active" || item.status === "starting") },
    { heading: "暂停、停止或中断", items: teams.filter(item => !roundGoing(item, observed) && ["paused", "stopped", "interrupted", "waiting"].includes(item.status)) },
    { heading: "已完成", items: teams.filter(item => !roundGoing(item, observed) && item.status === "finished") },
  ];
  const items: MenuEntry[] = groups.filter(group => group.items.length).flatMap((group, index) => [
    ...(index ? ["separator" as const] : []),
    { heading: `${group.heading} · ${group.items.length}` },
    ...group.items.map(item => ({ label: clip(nameOf(item), 40), checked: item.id === team.id, onSelect: () => onChoose(item.id) })),
  ]);
  const resting = !live ? restingNote(team) : null;
  const canPause = team.status === "active" && !busy;
  const canResume = !live && ["paused", "stopped", "interrupted", "waiting"].includes(team.status);
  const facts = [team.kindLabel, team.rounds ? `已推进 ${team.rounds} 轮` : "", team.spendCny > 0 ? `消耗 ${formatLingdou(team.spendCny)}` : ""].filter(Boolean).join(" · ");
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2" data-research-team-bar="">
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <Menu label="切换课题" align="start" items={items}>
        <Button variant="text" className="max-w-full" aria-label={`当前课题：${nameOf(team)}，切换课题`}>
          <span className="max-w-[28rem] truncate">{nameOf(team)}</span><ChevronDown size={16} aria-hidden="true" />
        </Button>
      </Menu>
      <Tag>{stateWord(team, observed)}</Tag>
      <span className="text-caption text-text-3">{facts}</span>
      {resting && <span className="text-caption text-text-2">{resting}</span>}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Switch label="持续跟踪新证据" showLabel checked={team.watch.enabled} disabled={busy} onChange={onWatch} />
      {canPause && <Button variant="secondary" actionKind="set" disabled={busy} onClick={onPause}>暂停</Button>}
      {canResume && <Button variant="secondary" actionKind="start" disabled={busy} onClick={onResume}>继续</Button>}
      <Menu label="课题操作" items={[
        { label: "改名", onSelect: () => onDialog("rename") },
        { label: "修改研究问题", onSelect: () => onDialog("question") },
        { label: "重新开始", onSelect: () => onDialog("restart") },
        "separator",
        { label: "删除", destructive: true, onSelect: () => onDialog("delete") },
      ]} />
    </div>
  </div>;
}

/**
 * 「对课题组说」: the person's words to the team, at any time — into the round at work, or starting one. With a context (from a
 * finding, the plan or a deliverable) the words are about it. Above the box, what they said before and what became of it: taken
 * into the round or a new one, what the team recorded of it, what the notebook gained since.
 */
function InstructionBar({ notes, about, onClearAbout, onSend }: {
  notes: ResearchNote[]; about: { context: NoteContext; nonce: number } | null; onClearAbout: () => void;
  onSend: (text: string, context: NoteContext | null) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (about) box.current?.focus(); }, [about]);
  const send = async () => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true); setFailure(null);
    try { await onSend(words, about?.context ?? null); setText(""); setHistory(true); }
    catch (caught) { setFailure(productErrorMessage(caught)); }
    finally { setSending(false); }
  };
  const shown = [...notes].reverse().slice(0, 20);
  return <div className="mx-auto w-full max-w-wide space-y-2" data-instruction-bar="">
    {history && shown.length > 0 && <ol aria-label="你说过的" className="max-h-56 space-y-2 overflow-y-auto rounded-card border border-border bg-surface p-3">
      {shown.map(note => <li key={note.id} className="text-ui">
        <p className="text-text"><span className="mr-2 text-caption text-text-3">{at(note.at)}</span>{note.context ? <span className="mr-1 text-caption text-text-2">关于{note.context.label}：</span> : null}{note.text}</p>
        <p className="mt-0.5 text-caption text-text-3">
          {note.delivered === "steer" ? "已交给正在进行的一轮" : "已开始新的一轮"}
          {note.recorded ? <> · <span className="text-text-2">课题组记下：{clip(note.recorded.text, 60)}</span></> : " · 课题组还没记下"}
          {afterWords(note) && ` · 此后${afterWords(note)}`}
        </p>
      </li>)}
    </ol>}
    {failure && <p role="alert" className="text-caption text-error">{failure}</p>}
    <div className="flex w-full items-end gap-2 rounded-composer bg-surface py-1 pl-4 pr-1">
      <div className="min-w-0 flex-1">
        {about && <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-surface-2 pl-2 text-caption text-text-2">
          关于{about.context.label}
          <IconButton size="sm" icon={X} label="不针对这一项" onClick={onClearAbout} />
        </span>}
        <textarea ref={box} rows={1} aria-label="对课题组说" placeholder="对课题组说：要求、修改、补充的资料…" value={text}
          onChange={event => setText(event.target.value)} onKeyDown={event => { if (isSubmitKey(event)) { event.preventDefault(); void send(); } }}
          className="block min-h-9 w-full resize-none bg-transparent py-1.5 text-ui text-text outline-none placeholder:text-text-3" />
      </div>
      {notes.length > 0 && <Button variant="text" size="sm" aria-expanded={history} onClick={() => setHistory(open => !open)}>你说过的 {notes.length} 条</Button>}
      <Button actionKind="start" loading={sending} disabled={!text.trim()} onClick={() => void send()}>发送</Button>
    </div>
  </div>;
}

function afterWords(note: ResearchNote): string {
  const parts = [note.after.amendments ? `修订方案 ${note.after.amendments} 次` : "", note.after.runs ? `新分析 ${note.after.runs} 项` : "",
    note.after.findings ? `新发现 ${note.after.findings} 条` : "", note.after.deliverables ? `成果更新 ${note.after.deliverables} 次` : ""].filter(Boolean);
  return parts.join("、");
}

/**
 * 「发起课题」: the question in the person's words and the kind of research it is. The same question retried is the same request, so a
 * lost answer cannot start it twice: the request lives with the page, not the dialog, until the page knows the 课题 started. A
 * refusal (no credits) leaves no 课题, so the next try is a new request.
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
    catch (caught) {
      // The service answered (a refusal leaves no 课题), so the next try is a request of its own; a lost answer keeps the request.
      if (caught instanceof WebApiError && caught.status > 0) request.current = null;
      setFailure(productErrorMessage(caught)); setBusy(false);
    }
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

/** 改名: a short name for the 课题; empty puts its question back as the name. */
function RenameDialog({ team, onClose, onSave }: { team: ResearchTeamSummary; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(team.name ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setFailure(null);
    try { await onSave(name.trim()); } catch (caught) { setFailure(productErrorMessage(caught)); setBusy(false); }
  };
  return <FormDialog title="改名" busy={busy} dirty={name.trim() !== (team.name ?? "")} onClose={() => { if (!busy) onClose(); }}><div className="space-y-4">
    <Input label="课题名称" value={name} maxLength={80} placeholder={clip(team.title, 40)} onChange={event => setName(event.target.value)}
      onKeyDown={event => { if (isSubmitKey(event)) { event.preventDefault(); void save(); } }} />
    {failure && <p role="alert" className="text-ui text-error">{failure}</p>}
    <div className="flex justify-end gap-2"><Button variant="secondary" disabled={busy} onClick={onClose}>取消</Button><Button actionKind="set" disabled={busy} onClick={() => void save()}>保存</Button></div>
  </div></FormDialog>;
}

/** 修改研究问题: the question as it now stands; the team is told and amends its plan. */
function QuestionDialog({ team, onClose, onSave }: { team: ResearchTeamSummary; onClose: () => void; onSave: (text: string) => Promise<void> }) {
  const [text, setText] = useState(team.title);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = async () => {
    const words = text.trim();
    if (!words || busy) return;
    setBusy(true); setFailure(null);
    try { await onSave(words); } catch (caught) { setFailure(productErrorMessage(caught)); setBusy(false); }
  };
  return <FormDialog title="修改研究问题" busy={busy} dirty={text.trim() !== team.title} onClose={() => { if (!busy) onClose(); }}><div className="space-y-4">
    <Textarea label="研究问题" rows={5} value={text} maxLength={4000} onChange={event => setText(event.target.value)} />
    {failure && <p role="alert" className="text-ui text-error">{failure}</p>}
    <div className="flex justify-end gap-2"><Button variant="secondary" disabled={busy} onClick={onClose}>取消</Button><Button actionKind="start" disabled={busy || !text.trim() || text.trim() === team.title} onClick={() => void save()}>交给课题组</Button></div>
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
function NativeResearchPane({ projectId, sessionId }: { projectId: string; sessionId: string }) {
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
  return <section aria-label="课题对话">
    <div ref={pane} role="region" aria-label="原生课题对话" className="relative" style={{ height: height ?? "100dvh", minHeight: PANE_MIN_HEIGHT }} />
  </section>;
}
