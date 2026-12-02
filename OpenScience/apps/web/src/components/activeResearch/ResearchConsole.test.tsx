import { act, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyObservation, foldObservation } from "@/lib/researchObservation";
import type { ResearchTeamSummary } from "@/lib/researchTeamClient";
import type { RunStreamEvent } from "@/lib/runEvents";
import { elapsedClock, ResearchConsole, useResearchRound, type ResearchRound } from "./ResearchConsole";

const mocks = vi.hoisted(() => ({ list: vi.fn(), subscribe: vi.fn(), host: null as unknown, created: 0 }));
vi.mock("@/vendor/haloflux/stage.js", () => ({
  createHaloFlux: (_canvas: unknown, options: { host?: unknown }) => { mocks.host = options.host ?? null; mocks.created += 1; return { resize() {}, draw() {}, setEnergy() {}, setWords() {}, pulse() {} }; },
}));
vi.mock("@/lib/apiClient", () => ({ listWebAgentRuns: mocks.list }));
vi.mock("@/lib/runEvents", () => ({ subscribeRunEvents: mocks.subscribe }));

const T0 = Date.parse("2026-12-02T01:00:00Z");
const frame = (seq: number, event: Record<string, unknown>): RunStreamEvent => ({ seq, type: "run/event", time: new Date(T0 + seq * 1000).toISOString(), event });
const team = (over: Partial<ResearchTeamSummary> = {}): ResearchTeamSummary => ({
  id: "rt-aaaaaaaaaaaaaa", sessionId: "s", title: "核验风险比", name: null, kind: "verification", kindLabel: "核验已发表的结果", status: "active", reason: null,
  statusAt: new Date(T0).toISOString(), createdAt: new Date(T0).toISOString(), watch: { enabled: false, lastAt: null, changes: [] }, stage: "analysis", stageLabel: "分析",
  counts: { entries: 3, findings: 0, verified: 0, runs: 0, data: 0, deliverables: 0, reviews: 0, analyses: 0, rerun: 0, reproduced: 0 }, complete: false,
  outcome: null, outcomeLabel: null, questions: [], openAsk: null,
  steps: ["证据", "方案", "数据", "分析", "复核", "撰写", "审稿", "结题"].map((label, index) => ({ id: String(index), label, code: "X", count: 0, summary: "", state: index < 3 ? "done" : index === 3 ? "current" : "waiting" })),
  rounds: 1, spendCny: 0, latestRun: { id: "run-1", status: "running", startedAt: new Date(T0).toISOString(), finishedAt: null }, ...over,
});
const roundOf = (over: Partial<ResearchRound> = {}): ResearchRound => {
  const model = emptyObservation();
  foldObservation(model, frame(1, { type: "tool/call", callId: "a", tool: "bash", input: { command: "cd /workspace && python3 analysis/verify_rr.py" } }));
  return { runId: "run-1", model, connected: true, run: null, state: "running", live: true, now: T0 + 30_000, ...over };
};

describe("the research console", () => {
  beforeEach(() => {
    mocks.list.mockReset(); mocks.subscribe.mockReset(); mocks.host = null; mocks.created = 0;
    mocks.subscribe.mockImplementation(() => () => {});
  });

  it("with no 课题 is the console switched on with no signal: still, its steps quiet, the recipe under it", async () => {
    render(<ResearchConsole team={null} detail={null} round={roundOf({ runId: null, model: emptyObservation(), live: false, state: null })} footer={<p>recipe</p>} />);
    const console = screen.getByRole("group", { name: "研究光环" });
    expect(console).toHaveAttribute("data-idle", "true");
    expect(within(console).getByRole("status")).toHaveTextContent("等待课题启动");
    expect(screen.getByText("recipe")).toBeInTheDocument();
    expect(within(console).queryByRole("group", { name: "研究仪表" })).not.toBeInTheDocument();
    // The stage is drawn all the same (2026-12-02: without its panels' canvases the engine never started, and the console was a black box).
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(mocks.created).toBe(1);
    // Nothing to watch yet: the corner holds no control, and no row of controls stands over the console.
    expect(screen.queryByRole("button", { name: "全屏观测" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /BGM/ })).not.toBeInTheDocument();
  });

  it("a round going: says who is doing what and since when, and its feed is in words", () => {
    render(<ResearchConsole team={team()} detail={null} round={roundOf()} />);
    const console = screen.getByRole("group", { name: "研究光环" });
    expect(console).not.toHaveAttribute("data-idle");
    expect(within(console).getByRole("status")).toHaveTextContent("分析 · 统计正在运行脚本 verify_rr.py");
    const feed = within(console).getByRole("list", { name: "研究动态" });
    expect(feed).toHaveTextContent("运行脚本 verify_rr.py");
    expect(feed).not.toHaveTextContent("/workspace");
    // The console's own controls stand in its corner.
    for (const name of ["动效", "全屏观测"]) expect(within(console).getByRole("button", { name })).toBeInTheDocument();
    for (const heading of ["研究动态 / ACTIVITY", "成员调度 / TEAM", "课题进度 / PROGRESS", "运行信号 / SIGNALS", "核对 / CHECKS", "模型 / MODEL"]) expect(within(console).getByText(heading)).toBeInTheDocument();
    expect(within(console).getByText(/方案：已完成；数据：已完成；分析：进行中/)).toHaveTextContent(/^证据：已完成；.*；结题：/);
  });

  it("a 课题 being started says so before any round exists", () => {
    render(<ResearchConsole team={team({ status: "starting", latestRun: null })} detail={null} round={roundOf({ runId: null, model: emptyObservation(), live: false, state: null, now: T0 + 9_000 })} />);
    expect(within(screen.getByRole("group", { name: "研究光环" })).getByRole("status")).toHaveTextContent("正在启动运行环境已 9 秒");
  });

  it("a round that ended holds still, dimmed", () => {
    render(<ResearchConsole team={team({ latestRun: { id: "run-1", status: "succeeded", startedAt: null, finishedAt: null } })} detail={null} round={roundOf({ live: false, state: "succeeded" })} />);
    const console = screen.getByRole("group", { name: "研究光环" });
    expect(console).toHaveAttribute("data-idle", "true");
    expect(within(console).getByRole("status")).toHaveTextContent("本轮已结束 · 共 1 项操作");
  });

  it("draws on the stage through the research host, and full screen is the same console", async () => {
    const user = userEvent.setup();
    render(<ResearchConsole team={team()} detail={null} round={roundOf()} />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await user.click(screen.getByRole("button", { name: "全屏观测" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "核验风险比" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "退出全屏" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("follows a round's stream and reports whether it goes", async () => {
    let emit: (event: RunStreamEvent) => void = () => {};
    mocks.subscribe.mockImplementation((_runId: string, onEvent: (event: RunStreamEvent) => void) => { emit = onEvent; return () => {}; });
    mocks.list.mockResolvedValue([{ id: "run-1", status: "running", startedAt: new Date(T0).toISOString() }]);
    const observed = vi.fn();
    const { result } = renderHook(() => useResearchRound("run-1", observed));
    await act(async () => { emit({ seq: 1, type: "run/state", time: new Date(T0).toISOString(), state: "running" }); await new Promise(resolve => setTimeout(resolve, 200)); });
    expect(result.current.live).toBe(true);
    expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ runId: "run-1", state: "running" }));
  });

  it("writes a long research's time the way a long study is read", () => {
    expect(elapsedClock(228 * 3_600_000 + 28 * 60_000 + 33_000)).toBe("228:28:33");
    expect(elapsedClock(null)).toBe("--:--:--");
  });
});
