import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchConsole } from "@/components/activeResearch/ResearchConsole";
import { WebApiError } from "@/lib/apiClient";
import type { ObservedRun } from "@/components/activeResearch/researchRunState";
import type { ResearchTeamDetail, ResearchTeamSummary } from "@/lib/researchTeamClient";
import { useTaskPane } from "@/lib/taskPane";
import { useToastStore } from "@/lib/toast";
import { ActiveResearchPage } from "./ActiveResearchPage";

const identity = vi.hoisted(() => ({ projectId: "project-a" }));
const dbMocks = vi.hoisted(() => ({ researchDatabaseStatus: vi.fn(), listResearchDatabases: vi.fn(), listResearchDatabaseTables: vi.fn(), saveResearchDatabase: vi.fn(), snapshotResearchDatabase: vi.fn(), removeResearchDatabase: vi.fn() }));
vi.mock("@/lib/researchDatabaseClient", () => dbMocks);
const teamMocks = vi.hoisted(() => ({
  listResearchTeams: vi.fn(), getResearchTeam: vi.fn(), startResearchTeam: vi.fn(), pauseResearchTeam: vi.fn(), resumeResearchTeam: vi.fn(),
  stopResearchTeam: vi.fn(), noteResearchTeam: vi.fn(), watchResearchTeam: vi.fn(), readResearchTeamFile: vi.fn(), newResearchTeamRequestId: vi.fn(),
  renameResearchTeam: vi.fn(), changeResearchQuestion: vi.fn(), restartResearchTeam: vi.fn(), deleteResearchTeam: vi.fn(), restoreResearchTeam: vi.fn(),
  publishResearchTeamCard: vi.fn(),
}));
vi.mock("@/lib/researchTeamClient", async original => ({ ...(await original<object>()), ...teamMocks }));
const mocks = vi.hoisted(() => ({ pickFiles: vi.fn(), uploadFilesToWorkspace: vi.fn(), partition: vi.fn() }));
vi.mock("@/lib/apiClient", async (original) => ({ ...(await original<object>()), getWebProjectId: () => identity.projectId }));
vi.mock("@/lib/backend", async (original) => ({ ...(await original<object>()), pickFiles: mocks.pickFiles, uploadFilesToWorkspace: mocks.uploadFilesToWorkspace }));
vi.mock("@/lib/knowledgeBaseFiles", async (original) => ({ ...(await original<object>()), partitionKnowledgeBaseFiles: mocks.partition }));
vi.mock("@/components/inspector/FilePreviewInspector", () => ({
  FilePreviewInspector: ({ data }: { data: { path: string } }) => <p>{data.path}</p>,
}));
// The real console owns its drawing and its stream; here it says which 课题 and round it shows, and the stream's end is a button.
const stream = vi.hoisted(() => ({ onObserved: null as ((observed: ObservedRun | null) => void) | null, runId: null as string | null }));
vi.mock("@/components/activeResearch/ResearchConsole", async () => {
  const { emptyObservation } = await import("@/lib/researchObservation");
  return {
    useResearchRound: (runId: string | null, onObserved?: (observed: ObservedRun | null) => void) => {
      stream.runId = runId; stream.onObserved = onObserved ?? null;
      return { runId, model: emptyObservation(), connected: true, run: null, state: null, live: false, now: Date.now() };
    },
    ResearchConsole: ({ team, footer }: ComponentProps<typeof ResearchConsole>) => <section aria-label="研究光环">
      <p data-testid="console">{team ? team.latestRun?.id ?? "no-run" : "none"}</p>
      {footer}
      <button onClick={() => stream.runId && stream.onObserved?.({ runId: stream.runId, state: "succeeded", connected: true })}>stream: ended</button>
    </section>,
  };
});
function PaneProbe() { const pane = useTaskPane(); return <p data-testid="native-pane">{pane ? `${pane.projectId}:${pane.sessionId}` : "none"}</p>; }
const renderPage = () => render(<MemoryRouter initialEntries={[{ pathname: "/app/active-research" }]}><ActiveResearchPage /><PaneProbe /></MemoryRouter>);

const DIR = "research/rt-aaaaaaaaaaaaaa";
const counts = { entries: 9, findings: 1, verified: 1, runs: 3, data: 1, deliverables: 1, reviews: 0, analyses: 1, rerun: 1, reproduced: 1 };
const steps = (current: number): ResearchTeamSummary["steps"] => ["证据", "方案", "数据", "分析", "复核", "撰写", "审稿", "结题"].map((label, index) => ({
  id: ["evidence", "plan", "data", "analysis", "verify", "write", "review", "close"][index], label, code: "X", count: index < current ? 1 : 0, summary: index === 3 ? "1 项分析 · 1 条发现" : "",
  state: index < current ? "done" as const : index === current ? "current" as const : "waiting" as const,
}));
const summary = (over: Partial<ResearchTeamSummary> = {}): ResearchTeamSummary => ({
  id: "rt-aaaaaaaaaaaaaa", sessionId: "web-session-1", title: "核验 SGLT2 抑制剂心衰住院的 Meta 分析", name: null, kind: "verification", kindLabel: "核验已发表的结果",
  status: "active", reason: null, statusAt: "2026-11-30T10:00:00Z", createdAt: "2026-11-30T09:00:00Z", watch: { enabled: true, lastAt: null, changes: [] },
  stage: "review", stageLabel: "审稿", counts, complete: false, outcome: null, outcomeLabel: null, questions: [], openAsk: null,
  steps: steps(6), rounds: 3, spendCny: 1.2,
  latestRun: { id: "run-3", status: "succeeded", startedAt: "2026-11-30T09:50:00Z", finishedAt: "2026-11-30T09:58:00Z" }, ...over,
});
const run = (over: Partial<ResearchTeamDetail["notebook"]["runs"][number]>): ResearchTeamDetail["notebook"]["runs"][number] => ({
  id: "E4", at: "2026-11-30T09:20:00Z", by: "stats", runId: "R1", interpreter: "python", engine: null, jobId: null, script: `${DIR}/analysis/meta.py`,
  inputs: [], results: { path: `${DIR}/runs/R1/results.json`, sha256: null }, receipt: null, exitCode: 0, durationMs: 1200, exploratory: false, purpose: "随机效应合并", values: 6, args: [],
  rerun: { outcome: "identical", label: "重跑结果完全一致", at: "2026-11-30T09:25:00Z", differences: [], inputsChanged: false }, retriedBy: null, attempts: [], ...over,
});
const detail = (over: Partial<ResearchTeamSummary> = {}, extra: Partial<ResearchTeamDetail> = {}): ResearchTeamDetail => ({
  ...summary(over),
  roundList: [{ id: "run-3", status: "succeeded", route: "research-team:round", startedAt: "2026-11-30T09:50:00Z", finishedAt: "2026-11-30T09:58:00Z", costCny: 0.4 }],
  notebook: {
    question: { text: "核验 SGLT2 抑制剂心衰住院的 Meta 分析", type: "verification", at: "2026-11-30T09:00:00Z" },
    plan: { id: "E2", at: "2026-11-30T09:05:00Z", question: "合并 HR 是否仍小于 1", hypotheses: ["SGLT2 抑制剂降低心衰住院"], target: "合并 HR", design: "重新计算", data: ["纳入试验的事件数"], methods: ["随机效应"],
      falsification: ["合并 HR 的 95% CI 包含 1"], successCriterion: "复现发表的 HR 0.70", published: [{ label: "合并 HR", value: 0.7, source: "doi:10.1/x" }], amends: null, reason: null, sha256: null,
      registeredAt: "2026-11-30T09:05:00Z", amendments: [{ id: "E9", at: "2026-11-30T09:40:00Z", amends: "E2", reason: "加入 2025 年的 DELIVER 延伸研究" }] },
    data: [{ id: "E3", at: "2026-11-30T09:10:00Z", path: `${DIR}/data/trials.csv`, sha256: "a".repeat(64), bytes: 120, rows: 5, columns: ["trial", "events"], source: "原文表 2", note: "" }],
    runs: [
      run({ id: "E10", runId: "R0", exitCode: 2, results: null, rerun: null, retriedBy: "R1", at: "2026-11-30T09:15:00Z" }),
      run({ id: "E11", runId: "R0b", exitCode: 1, results: null, rerun: null, retriedBy: "R1", at: "2026-11-30T09:17:00Z" }),
      run({ attempts: [{ runId: "R0", at: "2026-11-30T09:15:00Z", exitCode: 2, durationMs: 100 }, { runId: "R0b", at: "2026-11-30T09:17:00Z", exitCode: 1, durationMs: 100 }] }),
    ],
    findings: [{ id: "F1", entryId: "E5", at: "2026-11-30T09:22:00Z", by: "stats", statement: "合并 HR 为 0.71，与发表值一致", kind: "reproduced", kindLabel: "复现已发表结果",
      numbers: [{ label: "合并 HR", value: 0.71, run: "R1", key: "pooled.hr", found: 0.7104, matches: true, published: 0.7, agrees: false, source: "", state: "bound", stateLabel: "对得上运行结果", publishedLabel: "与发表值不同" }],
      runs: ["R1"], sources: [{ id: "doi:10.1/x", title: "" }], falsification: { criterion: "合并 HR 的 95% CI 包含 1", outcome: "supported" },
      labels: [{ id: "numbers", tone: "ok", label: "1 个数字对得上运行结果" }, { id: "rerun", tone: "ok", label: "独立重跑一致" }], verified: true }],
    checks: [{ id: "E6", at: "2026-11-30T09:25:00Z", by: "verify", kind: "check", check: "rerun", run: "R1", outcome: "identical" }],
    deliverables: [{ id: "E7", at: "2026-11-30T09:50:00Z", path: `${DIR}/report.md`, title: "核验报告", template: null, versionId: null, runId: "run-3", versions: 2,
      numbers: { stated: 4, verified: 3, untraced: 1, label: "1 个结果数字对不上运行结果", tone: "warn", lines: [{ line: 12, numbers: ["0.69"], verdict: "mismatched" }] } }],
    reviews: [], decisions: [{ id: "P1", at: "2026-11-30T09:30:00Z", by: "pi", kind: "decision", text: "主要结局只看心衰住院" }], close: null,
    stage: "review", stageLabel: "审稿", complete: false, outcome: null, outcomeLabel: null, openAsk: null,
    questions: [{ id: "Q1", text: "合并 HR 是否仍小于 1", route: "literature", routeLabel: "文献与平台知识", primary: true,
      state: "answered", stateLabel: "已回答", answeredBy: ["F1"], blocked: [], ask: null }],
    evidence: [], figures: [],
    members: [{ id: "pi", label: "课题负责人", holds: "你", entries: 2, lastAt: null, last: null }, { id: "stats", label: "统计", holds: "x", entries: 3, lastAt: null, last: null }],
    counts, skipped: 0, missing: false,
  },
  outputs: {
    results: [{ path: `${DIR}/report.md`, name: "report.md", runId: "run-3", role: "deliverable", title: "核验报告", versions: 2 }, { path: `${DIR}/data-request.md`, name: "data-request.md", runId: "run-3", role: "presented" }],
    basis: [{ path: `${DIR}/data/trials.csv`, name: "trials.csv", runId: "run-3", role: "data" }, { path: `${DIR}/analysis/meta.py`, name: "meta.py", runId: "run-3", role: "code", analysis: "R1" }],
    records: [{ path: `${DIR}/notebook.jsonl`, name: "notebook.jsonl", runId: "run-3", role: "record" }, { path: `${DIR}/runs/R1/receipt.json`, name: "receipt.json", runId: "run-3", role: "record" }],
  },
  notes: [{ id: "n1", at: "2026-11-30T09:29:00Z", text: "主要结局只看心衰住院", context: null, delivered: "steer", runId: "run-2",
    recorded: { at: "2026-11-30T09:30:00Z", text: "主要结局只看心衰住院" }, after: { amendments: 1, runs: 1, findings: 0, deliverables: 1 } }],
  questionChanges: [],
  ...extra,
});

describe("主动科研: the research team page", () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); useToastStore.setState({ toasts: [] }); });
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

  it("with no 课题: the header's two ways to begin, the console with no signal and its recipe, and nothing else over them", async () => {
    const view = renderPage();
    expect(await screen.findByTestId("console")).toHaveTextContent("none");
    expect(screen.getByText(/课题组先查证据、写定方案/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "发起课题" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "接入数据" })).toBeInTheDocument();
    expect(view.container.querySelector("[data-page-chrome]")).toBeNull();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("对课题组说")).not.toBeInTheDocument();
  });

  it("does not offer a 课题 where the deployment has no research team", async () => {
    teamMocks.listResearchTeams.mockResolvedValue({ available: false, teams: [] });
    renderPage();
    expect(await screen.findByText("这个部署暂未开通课题组。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发起课题" })).toBeDisabled();
  });

  it("starts a 课题; a lost answer is retried as the same request, a refusal makes the next try a new one", async () => {
    const user = userEvent.setup();
    const started = summary({ id: "rt-bbbbbbbbbbbbbb", status: "starting", latestRun: null, kind: "own-data", kindLabel: "用我的数据做研究" });
    teamMocks.getResearchTeam.mockResolvedValue(detail({ id: "rt-bbbbbbbbbbbbbb", status: "starting", latestRun: null }));
    teamMocks.startResearchTeam
      .mockRejectedValueOnce(new WebApiError("network", { status: 0, code: "network" }))
      .mockRejectedValueOnce(new WebApiError("refused", { status: 402, code: "credits_exhausted" }))
      .mockImplementationOnce(async () => { teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [started] }); return started; });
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
    await user.click(within(dialog).getByRole("button", { name: "开始课题" }));
    await waitFor(() => expect(teamMocks.startResearchTeam).toHaveBeenCalledTimes(3));
    expect(teamMocks.startResearchTeam.mock.calls.map(call => call[1].requestId)).toEqual(["request-1", "request-1", "request-2"]);
    expect(await screen.findByText(/^正在启动/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "发起课题" })).not.toBeInTheDocument();
  });

  it.each([
    ["实验数据分析", "分析细胞实验、动物实验的数据", "实验数据表（每个重复一行）和实验设计说明", "分析报告、图表和可复现代码", /CCK-8/],
    ["方法学短文", "针对一个方法学问题做模拟或再分析", "方法学问题和要比较的方法", "短文稿、模拟代码和结果", /DerSimonian-Laird/],
  ])("shows purpose, inputs, outputs and an example for %s", async (label, purpose, inputs, outputs, example) => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "发起课题" }));
    const dialog = within(screen.getByRole("dialog", { name: "发起课题" }));
    await user.click(dialog.getByRole("radio", { name: label }));
    expect(dialog.getByText(new RegExp(purpose))).toHaveTextContent(purpose);
    expect(dialog.getByText(new RegExp(purpose))).toHaveTextContent(inputs);
    expect(dialog.getByText(new RegExp(purpose))).toHaveTextContent(outputs);
    expect(dialog.getByPlaceholderText(example)).toHaveAccessibleName("研究问题");
  });

  it("says where the 课题 stands in one sentence at the end of the views' row: its state, the step it is at of eight, its rounds", async () => {
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    const view = renderPage();
    expect(await screen.findByText("两轮之间 · 审稿 7/8 · 共 3 轮")).toBeInTheDocument();
    expect(view.container.querySelector("[data-step-rail]")).toBeNull();
    cleanup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [
      summary({ name: "SGLT2 核验", status: "finished", complete: true, outcome: "partial", outcomeLabel: "部分回答", steps: steps(8) }),
    ] });
    renderPage();
    expect(await screen.findByText("已完成 · 部分回答")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "课题：SGLT2 核验 · 部分回答" }));
    expect(screen.getByRole("menuitemradio", { name: "SGLT2 核验 · 部分回答" })).toBeInTheDocument();
  });

  it("offers a finished 课题's findings as a draft evidence card and says what it left out", async () => {
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, evidenceCards: true, teams: [
      summary({ name: "SGLT2 核验", status: "finished", complete: true, outcome: "answered", outcomeLabel: "已回答", steps: steps(8), latestRun: null }),
    ] });
    teamMocks.publishResearchTeamCard.mockResolvedValue({ evidence: { id: "ev-1" }, zone: { id: "zone-1" }, created: true, outcome: "created",
      omitted: [{ findingId: "F2", reason: "no_engine_receipt" }] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "生成证据卡草稿" }));
    expect(teamMocks.publishResearchTeamCard).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa");
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe("证据卡草稿已生成，1 条发现未收入");
    // A deployment without evidence zones offers nothing that could only fail.
    cleanup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, evidenceCards: false, teams: [
      summary({ name: "SGLT2 核验", status: "finished", complete: true, outcome: "answered", outcomeLabel: "已回答", steps: steps(8), latestRun: null }),
    ] });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "更多" }));
    expect(screen.queryByRole("menuitem", { name: "生成证据卡草稿" })).not.toBeInTheDocument();
  });

  it("on a phone lists each question on its own line with what is known of it under it", async () => {
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches: query.includes("max-width: 639px"), media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as unknown as MediaQueryList);
    try {
      teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
      renderPage();
      const list = await screen.findByRole("list", { name: "研究问题" });
      expect(within(list).getAllByRole("listitem").length).toBeGreaterThan(0);
      expect(screen.queryByRole("table", { name: "研究问题" })).not.toBeInTheDocument();
    } finally { media.mockRestore(); }
  });

  it("shows an open ask above the overview and prepares the dock for a reply", async () => {
    const question = "还需要一份带有用药日期和结局日期的数据表，请确认可以提供哪一批病例，包括纳入的起止日期。";
    const waiting = { status: "waiting", openAsk: { question: "Q1", text: question, at: "2026-11-30T10:00:00Z" } } as const;
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary(waiting)] });
    teamMocks.getResearchTeam.mockResolvedValue(detail(waiting));
    renderPage();
    expect(await screen.findByText(`等你来定 · ${question.slice(0, 39)}…`)).toBeInTheDocument();
    const ask = screen.getByText(question, { exact: true });
    const overview = screen.getByRole("tabpanel", { name: "概览" });
    expect(ask.parentElement?.firstElementChild).toBe(ask);
    expect(overview).toContainElement(ask);
    expect(screen.getByLabelText("对课题组说")).toHaveAttribute("placeholder", "回复课题组");
  });

  it("shows each question, route, state and linked finding before the console", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    renderPage();
    const questions = await screen.findByRole("table", { name: "研究问题" });
    expect(within(questions).getAllByRole("columnheader").map(header => header.textContent)).toEqual(["问题", "路线", "状态", "依据"]);
    const answer = within(questions).getByRole("row", { name: /合并 HR 是否仍小于 1/ });
    expect(answer).toHaveTextContent("文献与平台知识");
    expect(answer).toHaveTextContent("已回答");
    expect(questions.compareDocumentPosition(screen.getByTestId("console")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(answer).getByRole("link", { name: "F1" }));
    expect(screen.getByRole("tab", { name: /发现/, selected: true })).toBeInTheDocument();
    expect(screen.getByText("合并 HR 为 0.71，与发表值一致")).toBeInTheDocument();
  });

  it("opens recorded evidence before the findings and links recognized source IDs", async () => {
    const user = userEvent.setup();
    const research = detail();
    research.notebook.evidence = [{ id: "E12", summary: "现有证据来自三类记录", known: ["已发表心衰住院结果"], gap: "缺少长期随访",
      sources: [{ id: "10.1234/example", title: "合并结果", idKind: "doi" }, { id: "12345678", title: "文献", idKind: "pmid" },
        { id: "NCT12345678", title: "试验注册", idKind: "nct" }], searches: [{ tool: "web_search", query: "heart failure", hits: 3 }] }];
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    teamMocks.getResearchTeam.mockResolvedValue(research);
    renderPage();
    await user.click(await screen.findByRole("tab", { name: /发现/ }));
    const evidence = await screen.findByRole("table", { name: "证据" });
    expect(within(evidence).getAllByRole("columnheader").map(header => header.textContent)).toEqual(["已知", "空白", "来源数", "检索数"]);
    expect(evidence.compareDocumentPosition(screen.getByText("合并 HR 为 0.71，与发表值一致")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(evidence).getByRole("cell", { name: "缺少长期随访" }));
    const drawer = screen.getByRole("dialog", { name: "证据" });
    expect(within(drawer).getByText("现有证据来自三类记录")).toBeInTheDocument();
    expect(within(drawer).getByRole("link", { name: /合并结果/ })).toHaveAttribute("href", "https://doi.org/10.1234/example");
    expect(within(drawer).getByRole("link", { name: /文献/ })).toHaveAttribute("href", "https://pubmed.ncbi.nlm.nih.gov/12345678/");
    expect(within(drawer).getByRole("link", { name: /试验注册/ })).toHaveAttribute("href", "https://clinicaltrials.gov/study/NCT12345678");
  });

  it("shows a finding's numbers by their names, and 「这条不对」 opens the instruction bar about it", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    teamMocks.noteResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", delivered: "steer" });
    renderPage();
    await user.click(await screen.findByRole("tab", { name: /发现/ }));
    expect(await screen.findByText("合并 HR 为 0.71，与发表值一致")).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByText("合并 HR")).toBeInTheDocument();
    expect(within(table).queryByText("对得上运行结果")).not.toBeInTheDocument();
    expect(screen.getByText("0.7104")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "这条不对" }));
    expect(screen.getByText("关于发现 F1")).toBeInTheDocument();
    await user.type(screen.getByLabelText("对课题组说"), "下限再用 Koopman 法算一次");
    await user.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(teamMocks.noteResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa", "下限再用 Koopman 法算一次", { kind: "finding", id: "F1", label: "发现 F1" }));
    expect(await screen.findByText("已交给课题组。")).toBeInTheDocument();
  });

  it("lists what the person said and what became of it", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "你说过的 1 条" }));
    const said = screen.getByRole("list", { name: "你说过的" });
    expect(within(said).getByText(/已交给正在进行的一轮/)).toBeInTheDocument();
    expect(within(said).getByText(/课题组记下：主要结局只看心衰住院/)).toBeInTheDocument();
    expect(within(said).getByText(/修订方案 1 次/)).toBeInTheDocument();
  });

  it("成果: deliverables and what was handed over, then what they rest on, with the records folded", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    renderPage();
    await user.click(await screen.findByRole("tab", { name: /成果/ }));
    expect(await screen.findByText("核验报告")).toBeInTheDocument();
    expect(screen.getByText("⚠ 1 个结果数字对不上运行结果")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "打开" })).toHaveAttribute("href", expect.stringContaining("run-3"));
    expect(screen.getByRole("link", { name: "data-request.md" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "trials.csv" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "notebook.jsonl" })).not.toBeVisible();
    expect(screen.getByText("记录文件 2 个")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "下载" }));
    for (const format of ["Word", "PDF", "HTML"]) expect(screen.getByRole("menuitem", { name: `导出 ${format}` })).toBeInTheDocument();
    const prefix = "/api/projects/project-a/research-teams/rt-aaaaaaaaaaaaaa";
    const original = screen.getByRole("link", { name: "原文件" });
    expect(original).toHaveAttribute("href", `${prefix}/files/raw?path=${encodeURIComponent(`${DIR}/report.md`)}`);
    expect(original).toHaveAttribute("download");
    const archive = screen.getByRole("link", { name: "全部文件（压缩包）" });
    expect(archive).toHaveAttribute("href", `${prefix}/archive`);
    expect(archive).toHaveAttribute("download");
  });

  it("opens a figure thumbnail and renders a Markdown file in the drawer", async () => {
    const user = userEvent.setup();
    const research = detail();
    const path = `${DIR}/forest.png`;
    const notes = `${DIR}/notes.md`;
    research.notebook.figures = [{ figureId: "G1", run: "R1", path, caption: "纳入研究的森林图" }];
    research.outputs.results.push({ path: notes, name: "notes.md", runId: null, role: "presented" });
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    teamMocks.getResearchTeam.mockResolvedValue(research);
    teamMocks.readResearchTeamFile.mockResolvedValue({ path: notes, text: "# 核验说明\n\n**主要发现**" });
    renderPage();
    await user.click(await screen.findByRole("tab", { name: /成果/ }));
    const thumbnail = await screen.findByRole("button", { name: "纳入研究的森林图" });
    const src = `/api/projects/project-a/research-teams/rt-aaaaaaaaaaaaaa/files/raw?path=${encodeURIComponent(path)}`;
    expect(thumbnail.querySelector("img")).toHaveAttribute("src", src);
    expect(screen.getByText("纳入研究的森林图")).toBeInTheDocument();
    await user.click(thumbnail);
    const drawer = screen.getByRole("dialog", { name: "纳入研究的森林图" });
    expect(within(drawer).getByRole("img", { name: "纳入研究的森林图" })).toHaveAttribute("src", src);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "notes.md" }));
    expect(await within(screen.getByRole("dialog", { name: "notes.md" })).findByRole("heading", { name: "核验说明" })).toBeInTheDocument();
    expect(teamMocks.readResearchTeamFile).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa", notes);
  });

  it("opens a PDF figure using the document preview and offers its original file", async () => {
    const user = userEvent.setup();
    const research = detail();
    const path = `${DIR}/funnel.pdf`;
    research.notebook.figures = [{ figureId: "G2", run: "R1", path, caption: "漏斗图" }];
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    teamMocks.getResearchTeam.mockResolvedValue(research);
    renderPage();
    await user.click(await screen.findByRole("tab", { name: /成果/ }));
    await user.click(await screen.findByRole("button", { name: "漏斗图" }));
    const drawer = within(screen.getByRole("dialog", { name: "漏斗图" }));
    expect(await drawer.findByText(path)).toBeInTheDocument();
    expect(drawer.getByRole("link", { name: "原文件" })).toHaveAttribute("download");
  });

  it("数据与分析: an analysis that stands, with the failed attempts before it folded under it", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    renderPage();
    await user.click(await screen.findByRole("tab", { name: /数据与分析/ }));
    expect(await screen.findByText("trials.csv")).toBeInTheDocument();
    expect(screen.getAllByText("随机效应合并")).toHaveLength(1);
    expect(screen.getByText("此前 2 次未成功")).toBeInTheDocument();
  });

  it("pauses and takes up; says why a 课题 rests", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    teamMocks.pauseResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", status: "paused" });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: /^暂停/ }));
    expect(teamMocks.pauseResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa");
    cleanup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary({ status: "paused", reason: "no_progress" })] });
    teamMocks.resumeResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", status: "active" });
    renderPage();
    expect(await screen.findByText(/^连续几轮没有新的进展，已暂停 · 审稿 7\/8/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续" }));
    expect(teamMocks.resumeResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa");
  });

  it("names, re-asks, restarts and deletes a 课题, and a deletion can be undone", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    teamMocks.renameResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", name: "SGLT2 核验" });
    teamMocks.changeResearchQuestion.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", delivered: "round" });
    teamMocks.restartResearchTeam.mockResolvedValue(summary({ status: "starting", latestRun: null }));
    teamMocks.deleteResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", deleted: true });
    teamMocks.restoreResearchTeam.mockResolvedValue(summary());
    renderPage();
    const actions = async (label: string) => { await user.click(await screen.findByRole("button", { name: "更多" })); await user.click(screen.getByRole("menuitem", { name: label })); };
    await actions("改名");
    await user.type(within(screen.getByRole("dialog", { name: "改名" })).getByLabelText("课题名称"), "SGLT2 核验");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(teamMocks.renameResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa", "SGLT2 核验"));
    await actions("修改研究问题");
    const question = within(screen.getByRole("dialog", { name: "修改研究问题" })).getByLabelText("研究问题");
    await user.clear(question); await user.type(question, "核验 SGLT2 抑制剂心血管死亡的 Meta 分析");
    await user.click(screen.getByRole("button", { name: "交给课题组" }));
    await waitFor(() => expect(teamMocks.changeResearchQuestion).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa", "核验 SGLT2 抑制剂心血管死亡的 Meta 分析"));
    await actions("重新开始");
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "重新开始" }));
    await waitFor(() => expect(teamMocks.restartResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa"));
    await actions("删除");
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(teamMocks.deleteResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa"));
    const toast = useToastStore.getState().toasts.at(-1);
    expect(toast?.message).toMatch(/已删除/);
    await act(async () => { toast?.action?.onClick(); });
    await waitFor(() => expect(teamMocks.restoreResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa"));
  });

  it("a round going says so with its step and its time, with 停止 beside it; its end reads the 课题 again", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary({ latestRun: { id: "run-4", status: "running", startedAt: "2026-11-30T10:00:00Z", finishedAt: null } })] });
    teamMocks.stopResearchTeam.mockResolvedValue({ id: "rt-aaaaaaaaaaaaaa", status: "stopped" });
    renderPage();
    expect(await screen.findByText(/^正在推进 · 审稿 7\/8 · /)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "停止" }));
    expect(teamMocks.stopResearchTeam).toHaveBeenCalledWith("project-a", "rt-aaaaaaaaaaaaaa");
    const reads = teamMocks.listResearchTeams.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "stream: ended" }));
    await waitFor(() => expect(teamMocks.listResearchTeams.mock.calls.length).toBeGreaterThan(reads));
  });

  it("过程 keeps the notebook's record and the rounds, and opens the whole conversation in the shell's own pane", async () => {
    const user = userEvent.setup();
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary()] });
    renderPage();
    await user.click(await screen.findByRole("tab", { name: "过程" }));
    expect(await screen.findByText("写定研究方案")).toBeInTheDocument();
    expect(screen.getByText(/第 1 轮/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "完整对话" }));
    expect(screen.getByTestId("native-pane")).toHaveTextContent("project-a:web-session-1");
  });

  it("switches between 课题 grouped by their state", async () => {
    const user = userEvent.setup();
    const other = summary({ id: "rt-cccccccccccccc", sessionId: "web-session-2", title: "另一个课题", name: "抗凝出血", status: "finished", complete: true, latestRun: null });
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary(), other] });
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^课题：/ }));
    expect(screen.getByText("进行中 · 1")).toBeInTheDocument();
    expect(screen.getByText("已完成 · 1")).toBeInTheDocument();
    await user.click(screen.getByRole("menuitemradio", { name: "抗凝出血" }));
    await waitFor(() => expect(teamMocks.getResearchTeam).toHaveBeenCalledWith("project-a", "rt-cccccccccccccc"));
  });
});

describe("主动科研: two rows over the content", () => {
  afterEach(() => { cleanup(); });
  it("the header holds the title, the scope and the two page actions; the band is one row of views, the state sentence and the 课题's acts", async () => {
    teamMocks.listResearchTeams.mockResolvedValue({ available: true, teams: [summary({ latestRun: { id: "run-4", status: "running", startedAt: "2026-11-30T10:00:00Z", finishedAt: null } })] });
    teamMocks.getResearchTeam.mockResolvedValue(detail());
    dbMocks.researchDatabaseStatus.mockResolvedValue({ available: false });
    const view = renderPage();
    await screen.findByText(/^正在推进/);
    const header = view.container.querySelector("[data-page-header]") as HTMLElement;
    expect(within(header).getByRole("button", { name: /^课题：/ })).toBeInTheDocument();
    expect(header.querySelector("[data-activity]")).toBeNull();
    const band = view.container.querySelector("[data-page-chrome]") as HTMLElement;
    expect([...band.children]).toHaveLength(1);
    expect(band.querySelectorAll("[data-toolbar]")).toHaveLength(1);
    expect(band.querySelector("[data-step-rail]")).toBeNull();
    expect(within(band).getAllByRole("tab")).toHaveLength(6);
    expect(within(band).getByText(/^正在推进 · 审稿 7\/8/)).toBeInTheDocument();
    expect(within(band).getByRole("button", { name: "停止" })).toBeInTheDocument();
    expect(within(band).getByRole("button", { name: "更多" })).toBeInTheDocument();
  });
});
