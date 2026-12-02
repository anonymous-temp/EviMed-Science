import { RESEARCH_STEPS, workStateLabel } from "@evimed/domain";
import { formatApproxCount, formatDuration, formatLingdou } from "@/lib/format";
import type { ObservedCall, Observation } from "@/lib/researchObservation";
import { plainCall } from "@/lib/researchTeamCalls";
import { memberLabel, WORKING_MEMBERS } from "@/lib/researchTeamMembers";
import type { ResearchTeamStep } from "@/lib/researchTeamClient";
import { STEP_COLOR, type HostOp, type HostStep } from "./haloResearch";

/**
 * What the research console shows of one 课题, pure, so every mark is tested without a canvas. Owner, 2026-12-02: the light ring
 * keeps its look and shows the real progress, and the instrument panels stay. Every value here is a fact of the round or of the
 * notebook — the operations from the run's stream, in words (`plainCall`), the steps and the checks from the notebook — and a value
 * nothing has reported is 「—」, never 0. Nothing animates that does not stand for something: the console is still when nothing runs.
 */

export interface HfKpi { key: string; label: string; value: string; sub: string; ratio: number | null; accent?: boolean }
export interface HfCallout { id: string; kicker: string; value: string }
export interface HfFeedLine { id: string; n: string; step: number; code: string; text: string; who: string; state: ObservedCall["state"] }
export interface HfMemberRow { id: string; label: string; cells: string[]; state: string; working: boolean }
export interface HfCheck { key: string; label: string; value: string; ratio: number | null; tone: "ok" | "warn" | "none" }
export interface HfModel { mode: "call" | "think" | "wait" | "idle"; line: string; rows: { label: string; value: string }[] }
/** An operation as the drawn panels plot it, oldest first. */
export interface HfPoint { step: number; state: ObservedCall["state"]; ms: number | null; at: number }

export interface HfScene {
  /** No 课题 yet: the instrument switched on with no signal. */
  preview: boolean;
  /** Nothing is running: the stage is drawn once and holds still. */
  idle: boolean;
  live: boolean;
  title: string;
  subtitle: string;
  kpis: HfKpi[];
  status: { big: string; small: string };
  callouts: HfCallout[];
  steps: HostStep[];
  ops: HostOp[];
  total: number;
  feed: HfFeedLine[];
  team: HfMemberRow[];
  checks: HfCheck[];
  model: HfModel;
  points: HfPoint[];
  window: { from: number; to: number } | null;
  stepNow: number;
  stepCounts: string[];
  /** 0 still … 1 an operation under way. */
  energy: number;
  /** Changes when an operation starts or settles; the stage answers it with a beat. */
  pulse: { key: string; kind: "call" | "deliver" | "error" } | null;
}

/** What the notebook says, for the checks panel and the counters. */
export interface NotebookFacts {
  findings: number; verified: number; analyses: number; reproduced: number;
  /** The latest deliverable's numbers: how many it states and how many do not trace to a run. */
  report: { stated: number; untraced: number; version: number } | null;
  reviews: number; issues: number | null; amendments: number; planned: boolean;
}

export interface SceneInput {
  title: string;
  /** The round's state in a word (实时, 已停止 …). */
  status: string;
  clock: string;
  live: boolean;
  /** The 课题's first round is being started (a runtime coming up). */
  starting: boolean;
  /** Live, connected, an operation under way. */
  active: boolean;
  /** Live and no operation under way: since when nothing has come (ms), else null. */
  quietSince: number | null;
  model: Observation;
  /** The notebook's stage, for the secretary's work. */
  stage: string;
  steps: readonly ResearchTeamStep[];
  /** A delegated session's name, for a call it made (a session the team named 审稿 is the reviewer). */
  sessionLabel: (call: ObservedCall) => string | null;
  metrics: { requests: number | null; tokensIn: number | null; tokensOut: number | null; toolTotal: number; cost: number | null };
  notebook: NotebookFacts | null;
  pinned: ObservedCall | null;
  startedMs: number | null;
  endedMs: number | null;
  now: number;
}

const FEED_LINES = 12, CALLOUTS = 4;
/** The operations that hand something over, by their words (`plainCall`'s closed vocabulary): the stage sends a burst out of the ring. */
const DELIVERING = new Set(["登记成果", "交付文件"]);
const pad = (n: number, width = 3) => String(Math.max(0, n)).padStart(width, "0");
const ratio = (part: number, whole: number) => (whole > 0 ? Math.min(1, part / whole) : null);
const since = (ms: number) => formatDuration(Math.max(0, ms)) || "不到 1 秒";

function hostSteps(steps: readonly ResearchTeamStep[], working: Map<number, Set<string>>): HostStep[] {
  const source = steps.length ? steps : RESEARCH_STEPS.map(step => ({ ...step, state: "waiting" as const, count: 0, summary: "" }));
  return source.map((step, index) => ({ label: step.label, code: step.code, state: step.state, note: step.summary, working: [...(working.get(index) ?? [])] }));
}

/** The console with no 课题: seven quiet stations, an empty ring, nothing moving. */
export function previewScene(): HfScene {
  const dash = (key: string, label: string): HfKpi => ({ key, label, value: "—", sub: "", ratio: null });
  return {
    preview: true, idle: true, live: false, title: "等待课题启动", subtitle: "研究光环",
    kpis: [dash("requests", "模型调用"), dash("tokens", "Token 吞吐"), dash("ops", "研究操作"), dash("findings", "发现核对"), dash("reruns", "独立重跑"), dash("cost", "消耗")],
    status: { big: "等待课题启动", small: "" }, callouts: [], steps: hostSteps([], new Map()), ops: [], total: 0, feed: [], team: [], checks: [],
    model: { mode: "idle", line: "", rows: [] }, points: [], window: null, stepNow: -1, stepCounts: RESEARCH_STEPS.map(() => "—"), energy: 0, pulse: null,
  };
}

export function researchScene(input: SceneInput): HfScene {
  const { model, metrics, live, notebook } = input;
  const newestFirst = model.calls;
  const total = Math.max(model.callCount, newestFirst.length);
  const words = new Map(newestFirst.map(call => [call.id, plainCall(call, input.stage, input.sessionLabel(call))]));
  const word = (call: ObservedCall) => words.get(call.id) ?? plainCall(call, input.stage, input.sessionLabel(call));
  const number = (index: number) => total - index;
  const running = newestFirst.filter(call => call.state === "running");
  const working = new Map<number, Set<string>>();
  if (live) for (const call of running) { const said = word(call); working.set(said.step, new Set([...(working.get(said.step) ?? []), memberLabel(said.member)])); }
  const steps = hostSteps(input.steps, working);
  const currentStep = steps.findIndex(step => step.state === "current");

  const ops: HostOp[] = [...newestFirst].reverse().map(call => {
    const said = word(call);
    return { key: call.id, n: number(newestFirst.indexOf(call)), step: said.step, label: said.label, detail: said.detail, who: memberLabel(said.member),
      state: call.state, ms: call.durationMs ?? null };
  });

  const newest = newestFirst[0] ?? null;
  const focus = running[0] ?? newest;
  const focusWords = focus ? word(focus) : null;
  const status = input.starting ? { big: "正在启动运行环境", small: input.startedMs !== null ? `已 ${since(input.now - input.startedMs)}` : "" }
    : !live ? { big: total ? `本轮已结束 · 共 ${formatApproxCount(total)} 项操作` : input.status, small: currentStep >= 0 ? `停在：${steps[currentStep].label}` : steps.every(step => step.state === "done") ? "已结题" : "" }
      : running.length && focus && focusWords ? { big: `${RESEARCH_STEPS[focusWords.step]?.label ?? ""} · ${memberLabel(focusWords.member)}正在${focusWords.label}${focusWords.detail ? ` ${focusWords.detail}` : ""}`,
        small: `第 ${number(newestFirst.indexOf(focus))} 项操作 · 已 ${since(input.now - Date.parse(focus.at))}${running.length > 1 ? ` · 另有 ${running.length - 1} 项进行中` : ""}` }
        : input.quietSince !== null ? { big: "等待模型响应", small: `已 ${since(input.now - input.quietSince)} · 共 ${formatApproxCount(total)} 项操作` }
          : { big: total ? "模型正在推理" : "等待第一个操作", small: `共 ${formatApproxCount(total)} 项操作` };

  const callout = (call: ObservedCall): HfCallout => {
    const said = word(call);
    return { id: call.id, kicker: `${RESEARCH_STEPS[said.step]?.code ?? "STEP"} · ${memberLabel(said.member)} · #${pad(number(newestFirst.indexOf(call)))}`, value: `${said.label}${said.detail ? ` ${said.detail}` : ""}` };
  };

  const feed: HfFeedLine[] = newestFirst.slice(0, FEED_LINES).map((call, index) => {
    const said = word(call);
    return { id: call.id, n: pad(number(index)), step: said.step, code: RESEARCH_STEPS[said.step]?.label ?? "", text: `${said.label}${said.detail ? ` ${said.detail}` : ""}`, who: memberLabel(said.member), state: call.state };
  }).reverse();

  const own = new Map<string, ObservedCall[]>();
  for (const call of newestFirst) { const id = word(call).member; own.set(id, [...(own.get(id) ?? []), call]); }
  const team: HfMemberRow[] = WORKING_MEMBERS.map(id => {
    const calls = own.get(id) ?? [];
    const busy = live && calls.some(call => call.state === "running");
    const recent = calls.slice(0, 6).reverse();
    return { id, label: memberLabel(id), working: busy, state: busy ? workStateLabel("running") : calls.length ? `本轮 ${calls.length} 项` : "待命",
      cells: Array.from({ length: 6 }, (_, i) => { const call = recent[i]; return !call ? "#1d1f24" : call.state === "running" ? "#5a5e66" : call.state === "error" ? "#f0a6c6" : STEP_COLOR[word(call).step] ?? "#8a8e97"; }) };
  });

  const checks: HfCheck[] = [];
  if (notebook) {
    checks.push({ key: "plan", label: "研究方案", value: notebook.planned ? (notebook.amendments ? `已写定 · 修订 ${notebook.amendments} 次` : "已写定") : "—", ratio: notebook.planned ? 1 : null, tone: notebook.planned ? "ok" : "none" });
    checks.push({ key: "findings", label: "发现核对", value: notebook.findings ? `${notebook.verified}/${notebook.findings}` : "—", ratio: ratio(notebook.verified, notebook.findings),
      tone: !notebook.findings ? "none" : notebook.verified === notebook.findings ? "ok" : "warn" });
    checks.push({ key: "reruns", label: "独立重跑一致", value: notebook.analyses ? `${notebook.reproduced}/${notebook.analyses}` : "—", ratio: ratio(notebook.reproduced, notebook.analyses),
      tone: !notebook.analyses ? "none" : notebook.reproduced === notebook.analyses ? "ok" : "none" });
    checks.push({ key: "report", label: "报告数字", value: notebook.report && notebook.report.stated ? `${notebook.report.stated - notebook.report.untraced}/${notebook.report.stated}` : "—",
      ratio: notebook.report ? ratio(notebook.report.stated - notebook.report.untraced, notebook.report.stated) : null, tone: !notebook.report?.stated ? "none" : notebook.report.untraced ? "warn" : "ok" });
    checks.push({ key: "reviews", label: "审稿", value: notebook.reviews ? `${notebook.reviews} 次${notebook.issues !== null ? ` · ${notebook.issues} 条意见` : ""}` : "—", ratio: notebook.reviews ? 1 : null, tone: notebook.reviews ? "ok" : "none" });
  }

  const quiet = live && !running.length;
  const waiting = quiet && input.quietSince !== null;
  const modelLine = !live ? "" : running.length && focusWords ? `正在${focusWords.label} · ${since(input.now - Date.parse(focus!.at))}`
    : waiting ? `等待模型响应 · ${since(input.now - input.quietSince!)}` : "模型正在推理";
  const modelPanel: HfModel = {
    mode: !live ? "idle" : running.length ? "call" : waiting ? "wait" : "think", line: input.starting ? "正在启动运行环境" : modelLine,
    rows: [
      { label: "模型调用", value: metrics.requests === null ? "—" : `${formatApproxCount(metrics.requests)} 次` },
      { label: "输入 Token", value: metrics.tokensIn === null ? "—" : formatApproxCount(metrics.tokensIn) },
      { label: "输出 Token", value: metrics.tokensOut === null ? "—" : formatApproxCount(metrics.tokensOut) },
      { label: "消耗", value: metrics.cost === null ? "—" : formatLingdou(metrics.cost) || "—" },
    ],
  };

  const times = newestFirst.map(call => Date.parse(call.at)).filter(Number.isFinite);
  const from = input.startedMs ?? (times.length ? Math.min(...times) : null);
  const to = live ? input.now : input.endedMs ?? (times.length ? Math.max(...times) : null);
  const tokens = metrics.tokensIn === null && metrics.tokensOut === null ? null : (metrics.tokensIn ?? 0) + (metrics.tokensOut ?? 0);
  const kpis: HfKpi[] = [
    { key: "requests", label: "模型调用", value: metrics.requests === null ? "—" : formatApproxCount(metrics.requests), sub: metrics.requests === null ? "" : "次", ratio: null },
    { key: "tokens", label: "Token 吞吐", value: tokens === null ? "—" : formatApproxCount(tokens), sub: "", ratio: null },
    { key: "ops", label: "研究操作", value: metrics.toolTotal ? formatApproxCount(metrics.toolTotal) : "—", sub: metrics.toolTotal ? "次" : "", ratio: newestFirst.length ? (newestFirst.length - running.length) / newestFirst.length : null, accent: true },
    { key: "findings", label: "发现核对", value: notebook?.findings ? `${notebook.verified}/${notebook.findings}` : "—", sub: notebook?.findings ? "条" : "", ratio: notebook ? ratio(notebook.verified, notebook.findings) : null },
    { key: "reruns", label: "独立重跑", value: notebook?.analyses ? `${notebook.reproduced}/${notebook.analyses}` : "—", sub: notebook?.analyses ? "一致" : "", ratio: notebook ? ratio(notebook.reproduced, notebook.analyses) : null },
    { key: "cost", label: "消耗", value: metrics.cost === null ? "—" : String(Math.round(metrics.cost * 100) / 100), sub: metrics.cost === null ? "" : "灵豆", ratio: null },
  ];

  return {
    preview: false,
    idle: !live && !input.starting,
    live,
    title: input.title,
    subtitle: `研究光环 · ${input.status} · ${input.clock}`,
    kpis,
    status,
    callouts: input.pinned ? [callout(input.pinned)] : newestFirst.slice(0, live ? 1 : CALLOUTS).map(callout),
    steps,
    ops,
    total,
    feed,
    team,
    checks,
    model: modelPanel,
    points: [...newestFirst].reverse().map(call => ({ step: word(call).step, state: call.state, ms: call.durationMs ?? null, at: Date.parse(call.at) })).filter(point => Number.isFinite(point.at)),
    window: from !== null && to !== null ? { from, to: Math.max(to, from + 1) } : null,
    stepNow: currentStep,
    stepCounts: steps.map((_, index) => { const count = input.steps[index]?.count ?? 0; return count ? formatApproxCount(count) : "—"; }),
    energy: input.active ? 1 : input.starting ? 0.18 : live ? 0.22 : 0,
    pulse: newest ? { key: `${newest.id}:${newest.state}`, kind: newest.state === "error" ? "error" : newest.state === "done" && DELIVERING.has(word(newest).label) ? "deliver" : "call" } : null,
  };
}
