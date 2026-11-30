import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { ComponentProps } from "react";
import type { ResearchObservatory } from "@/components/activeResearch/ResearchObservatory";
import { useTaskPane } from "@/lib/taskPane";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import type { ResearchTeamDetail, ResearchTeamSummary } from "@/lib/researchTeamClient";
import { ActiveResearchPage } from "./ActiveResearchPage";

const identity = vi.hoisted(() => ({ projectId: "project-a" }));
const dbMocks = vi.hoisted(() => ({ researchDatabaseStatus: vi.fn(), listResearchDatabases: vi.fn(), listResearchDatabaseTables: vi.fn(), saveResearchDatabase: vi.fn(), snapshotResearchDatabase: vi.fn(), removeResearchDatabase: vi.fn() }));
vi.mock("@/lib/researchDatabaseClient", () => dbMocks);
const teamMocks = vi.hoisted(() => ({
  listResearchTeams: vi.fn(), getResearchTeam: vi.fn(), startResearchTeam: vi.fn(), pauseResearchTeam: vi.fn(), resumeResearchTeam: vi.fn(),
  stopResearchTeam: vi.fn(), noteResearchTeam: vi.fn(), watchResearchTeam: vi.fn(), readResearchTeamFile: vi.fn(), newResearchTeamRequestId: vi.fn(),
}));
vi.mock("@/lib/researchTeamClient", () => teamMocks);
const mocks = vi.hoisted(() => ({ pickFiles: vi.fn(), uploadFilesToWorkspace: vi.fn(), partition: vi.fn() }));
vi.mock("@/lib/apiClient", async (original) => ({ ...(await original<object>()), getWebProjectId: () => identity.projectId }));
vi.mock("@/lib/backend", async (original) => ({ ...(await original<object>()), pickFiles: mocks.pickFiles, uploadFilesToWorkspace: mocks.uploadFilesToWorkspace }));
vi.mock("@/lib/knowledgeBaseFiles", async (original) => ({ ...(await original<object>()), partitionKnowledgeBaseFiles: mocks.partition }));
// The real console owns its drawing; here it says which round it shows and which team it was handed.
vi.mock("@/components/activeResearch/ResearchObservatory", () => ({ ResearchObservatory: ({ runId, onObserved, standbyActions, team }: ComponentProps<typeof ResearchObservatory>) => <>
  <p data-testid="observatory">{runId ?? "no-run"}</p>
  <p data-testid="team">{team ? team.members.map(member => `${member.label}:${member.entries}`).join(",") : "none"}</p>
  {standbyActions}
  <button onClick={() => runId && onObserved?.({ runId, state: "succeeded", connected: true })}>stream: ended</button>
</> }));
function PaneProbe() { const pane = useTaskPane(); return <p data-testid="native-pane">{pane ? `${pane.projectId}:${pane.sessionId}` : "none"}</p>; }
const renderPage = () => render(<MemoryRouter initialEntries={[{ pathname: "/app/active-research" }]}><ActiveResearchPage /><PaneProbe /></MemoryRouter>);

const counts = { entries: 9, findings: 1, verified: 1, runs: 1, data: 1, deliverables: 1, reviews: 0 };
const summary = (over: Partial<ResearchTeamSummary> = {}): ResearchTeamSummary => ({
  id: "rt-aaaaaaaaaaaaaa", sessionId: "web-session-1", title: "核验 SGLT2 抑制剂心衰住院的 Meta 分析", kind: "verification", kindLabel: "核验已发表的结果",
  status: "active", reason: null, statusAt: "2026-11-30T10:00:00Z", createdAt: "2026-11-30T09:00:00Z", watch: { enabled: true, lastAt: null, changes: [] },
  stage: "review", stageLabel: "审稿", counts, complete: false, rounds: 3, spendCny: 1.2,
  latestRun: { id: "run-3", status: "succeeded", startedAt: "2026-11-30T09:50:00Z", finishedAt: "2026-11-30T09:58:00Z" }, ...over,
});
const detail = (over: Partial<ResearchTeamSummary> = {}): ResearchTeamDetail => ({
  ...summary(over),
  roundList: [],
  notebook: {
    question: { text: "核验 SGLT2 抑制剂心衰住院的 Meta 分析", type: "verification", at: "2026-11-30T09:00:00Z" },
    plan: { id: "E2", at: "2026-11-30T09:05:00Z", question: "合并 HR 是否仍小于 1", hypotheses: ["SGLT2 抑制剂降低心衰住院"], target: "合并 HR", design: "重新计算", data: ["纳入试验的事件数"], methods: ["随机效应模型"],
      falsification: ["合并 HR 的 95% CI 包含 1"], successCriterion: "复现发表的 HR 0.70", published: [{ label: "合并 HR", value: 0.7, source: "doi:10.1/x" }], amends: null, reason: null, sha256: null,
      registeredAt: "2026-11-30T09:05:00Z", amendments: [{ id: "E9", at: "2026-11-30T09:40:00Z", amends: "E2", reason: "加入 2025 年的 DELIVER 延伸研究" }] },
    data: [{ id: "E3", at: "2026-11-30T09:10:00Z", path: "research/rt-aaaaaaaaaaaaaa/data/trials.csv", sha256: "a".repeat(64), bytes: 120, rows: 5, columns: ["trial", "events"], source: "原文表 2", note: "" }],
    runs: [{ id: "E4", at: "2026-11-30T09:20:00Z", by: "stats", runId: "R1", interpreter: "python", engine: null, jobId: null, script: "research/rt-aaaaaaaaaaaaaa/analysis/meta.py",
      inputs: [], results: { path: "research/rt-aaaaaaaaaaaaaa/runs/R1/results.json", sha256: null }, receipt: null, exitCode: 0, durationMs: 1200, exploratory: false, purpose: "随机效应合并", values: 6, args: [],
      rerun: { outcome: "identical", label: "重跑结果完全一致", at: "2026-11-30T09:25:00Z", differences: [], inputsChanged: false } }],
    findings: [{ id: "F1", entryId: "E5", at: "2026-11-30T09:22:00Z", by: "stats", statement: "合并 HR 为 0.71，与发表值一致", kind: "reproduced", kindLabel: "复现已发表结果",
      numbers: [{ label: "合并 HR", value: 0.71, run: "R1", key: "pooled.hr", found: 0.7104, matches: true, published: 0.7, agrees: false, source: "", state: "bound", publishedLabel: "与发表值不同" }],
      runs: ["R1"], sources: [{ id: "doi:10.1/x", title: "" }], falsification: { criterion: "合并 HR 的 95% CI 包含 1", outcome: "supported" },
      labels: [{ id: "numbers", tone: "ok", label: "1 个数字对得上运行结果" }, { id: "rerun", tone: "ok", label: "独立重跑一致" }], verified: true }],
    deliverables: [{ id: "E7", at: "2026-11-30T09:50:00Z", path: "research/rt-aaaaaaaaaaaaaa/report.md", title: "核验报告", template: null, versionId: null, runId: "run-3",
      numbers: { stated: 4, verified: 3, untraced: 1, label: "1 个结果数字对不上运行结果", tone: "warn", lines: [{ line: 12, numbers: ["0.69"], verdict: "mismatched" }] } }],
    reviews: [], decisions: [{ id: "P1", at: "2026-11-30T09:30:00Z", by: "pi", kind: "decision", text: "主要结局只看心衰住院" }], close: null,
    stage: "review", stageLabel: "审稿", complete: false,
    members: [{ id: "pi", label: "课题负责人", holds: "你", entries: 2, lastAt: null, last: null }, { id: "stats", label: "统计", holds: "x", entries: 3, lastAt: null, last: null }],
    counts, skipped: 0, missing: false,
  },
});

describe("active research: the research team", () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); });
  beforeEach(() => {
    identity.projectId = "project-a";
    Object.values(teamMocks).forEach(fn => fn.mockReset());
    Object.values(mocks).forEach(fn => fn.mockReset());
    Object.values(dbMocks).forEach(fn => fn.mockReset());
    dbMocks.researchDatabaseStatus.mockResolvedValue({ available: false });
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [] });
    teamMocks.getResearchTeam.mockResolvedValue(detail());
    teamMocks.newResearchTeamRequestId.mockReturnValueOnce("request-1").mockReturnValueOnce("request-2");
    mocks.partition.mockImplementation((files: File[]) => ({ accepted: files, refused: [] }));
  });

  it("offers a first research from the standby console, with the team waiting", async () => {
    renderPage();
    expect(await screen.findByTestId("observatory")).toHaveTextContent("no-run");
    expect(screen.getByRole("button", { name: "发起课题" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "接入数据" })).toBeInTheDocument();
  });

  it("does not offer a research where the deployment has no research team", async () => {
    teamMocks.listResearchTeams.mockResolvedValue({ available: false, teams: [] });
    renderPage();
    expect(await screen.findByText("这个部署暂未开通课题组。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发起课题" })).toBeDisabled();
  });

  it("starts a research of a chosen kind from the person's words, and a retry after a lost answer is the same request", async () => {
    const user = userEvent.setup();
    const started = summary({ id: "rt-bbbbbbbbbbbbbb", kind: "own-data", kindLabel: "用我的数据做研究", status: "active", latestRun: { id: "run-1", status: "running", startedAt: "2026-11-30T10:00:00Z", finishedAt: null } });
    teamMocks.getResearchTeam.mockResolvedValue(detail({ id: "rt-bbbbbbbbbbbbbb" }));
    teamMocks.startResearchTeam.mockRejectedValueOnce(new WebApiError("network", { status: 0, code: "network" })).mockImplementationOnce(async () => {
      teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [started] });
      return started;
    });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "发起课题" }));
    const dialog = screen.getByRole("dialog", { name: "发起课题" });
    await user.click(within(dialog).getByRole("radio", { name: "用我的数据做研究" }));
    expect(within(dialog).getByRole("switch", { name: "结题后持续跟踪新证据" })).not.toBeChecked();
    await user.type(within(dialog).getByLabelText("研究问题"), "比较两种抗凝方案的出血风险");
    await user.click(within(dialog).getByRole("button", { name: "开始课题" }));
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "开始课题" }));
    await waitFor(() => expect(teamMocks.startResearchTeam).toHaveBeenCalledTimes(2));
    expect(teamMocks.startResearchTeam.mock.calls.map(call => call[1].requestId)).toEqual(["request-1", "request-1"]);
    expect(teamMocks.startResearchTeam.mock.calls[1]).toEqual(["project-a", { title: "比较两种抗凝方案的出血风险", kind: "own-data", watch: false, requestId: "request-1" }]);
    expect(await screen.findByTestId("observatory")).toHaveTextContent("run-1");
    expect(screen.queryByRole("dialog", { name: "发起课题" })).not.toBeInTheDocument();
  });

  it("shows the findings with their labels and numbers, and the plan, the analyses and the outputs under their tabs", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    renderPage();
    expect(await screen.findByText("合并 HR 为 0.71，与发表值一致")).toBeInTheDocument();
    expect(screen.getByText("✓ 独立重跑一致")).toBeInTheDocument();
    expect(screen.getByText("0.7104")).toBeInTheDocument();
    expect(screen.getByText(/与发表值不同/)).toBeInTheDocument();
    expect(screen.getByTestId("team")).toHaveTextContent("课题负责人:2,统计:3");
    await user.click(screen.getByRole("tab", { name: "方案" }));
    expect(screen.getByText("合并 HR 的 95% CI 包含 1")).toBeInTheDocument();
    expect(screen.getByText(/加入 2025 年的 DELIVER 延伸研究/)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "数据与分析" }));
    expect(screen.getByText("trials.csv")).toBeInTheDocument();
    expect(screen.getAllByText("随机效应合并").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("tab", { name: "成果" }));
    expect(screen.getByRole("link", { name: "核验报告" })).toHaveAttribute("href", expect.stringContaining("run-3"));
    expect(screen.getByText("⚠ 1 个结果数字对不上运行结果")).toBeInTheDocument();
    expect(screen.getByText("主要结局只看心衰住院")).toBeInTheDocument();
  });

  it("pauses, takes up, and passes the lead's words to the team", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    teamMocks.pauseResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", status: "paused" });
    teamMocks.noteResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", delivered: "round" });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "暂停" }));
    expect(teamMocks.pauseResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa");
    await user.click(screen.getByRole("button", { name: "写给课题组" }));
    const dialog = screen.getByRole("dialog", { name: "写给课题组" });
    await user.type(within(dialog).getByLabelText("你的决定或要求"), "补上 2025 年的两项试验");
    await user.click(within(dialog).getByRole("button", { name: "发送" }));
    await waitFor(() => expect(teamMocks.noteResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa", "补上 2025 年的两项试验"));
    expect(await screen.findByText("已交给课题组。")).toBeInTheDocument();
  });

  it("says why a research rests and offers to take it up", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary({ status: "paused", reason: "no_progress" })] });
    teamMocks.resumeResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", status: "active" });
    renderPage();
    expect(await screen.findByText("连续几轮没有新的进展，已暂停。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续" }));
    expect(teamMocks.resumeResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa");
  });

  it("opens the research's conversation in the shell's own pane", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    renderPage();
    await user.click(await screen.findByRole("tab", { name: "对话" }));
    expect(screen.getByTestId("native-pane")).toHaveTextContent("project-a:web-session-1");
  });
});
