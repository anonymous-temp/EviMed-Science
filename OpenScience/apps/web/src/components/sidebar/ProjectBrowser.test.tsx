import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWebProjectId, setWebProjectId, WebApiError, type WebAgentRun } from "@/lib/apiClient";
import { useProjectStore } from "@/lib/projects";
import { RUNS_CHANGED_EVENT } from "@/lib/runPresentation";
import { newRuntimeUiIntent, prepareRuntimeUiIntent } from "@/lib/runtimeUiNavigation";
import { provideFrameSessionSearch } from "@/lib/runtimeUiBridge";
import { hintVcrDraftProject } from "@/components/vcr/useVcrProjectIds";
import { announceOpenStudy } from "@/lib/studyPresence";
import { ProjectBrowser } from "./ProjectBrowser";

const PROJECTS = [
  { id: "default", name: "我的研究" },
  { id: "paper1", name: "Paper 1" },
  { id: "p-heart", name: "心衰" },
];

const mocks = vi.hoisted(() => ({
  runs: {} as Record<string, WebAgentRun[]>,
  projects: [] as Array<{ id: string; name: string }>,
  listWebProjects: vi.fn(),
  listWebAgentRuns: vi.fn(),
  fetchWebMe: vi.fn(),
  createWebProject: vi.fn(),
  renameWebProject: vi.fn(),
  warmWebRuntime: vi.fn(),
  listGeoProjects: vi.fn(),
  getVcrHome: vi.fn(),
}));

// The real store drives the component; only the network is replaced, and the
// tab's project stays the real session-storage binding, so a switch moves the
// same header every request reads.
vi.mock("@/lib/apiClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apiClient")>()),
  hasWebApi: true,
  listWebProjects: mocks.listWebProjects,
  listWebAgentRuns: mocks.listWebAgentRuns,
  fetchWebMe: mocks.fetchWebMe,
  createWebProject: mocks.createWebProject,
  renameWebProject: mocks.renameWebProject,
}));

vi.mock("@/lib/runtimeWarm", () => ({ warmWebRuntime: mocks.warmWebRuntime }));

vi.mock("@/lib/geoClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/geoClient")>()),
  listGeoProjects: mocks.listGeoProjects,
}));

vi.mock("@/lib/vcrClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vcrClient")>()),
  getVcrHome: mocks.getVcrHome,
}));

function run(overrides: Partial<WebAgentRun> & { id: string }): WebAgentRun {
  return {
    dispatchId: null,
    question: null,
    dispatchStatus: "accepted",
    sessionId: `ses-${overrides.id}`,
    mode: "specialist",
    agentId: null,
    agentVersion: null,
    runtimeAgent: null,
    model: "deepseek",
    status: "succeeded",
    createdAt: "2026-09-04T00:00:00.000Z",
    startedAt: "2026-09-04T00:00:00.000Z",
    finishedAt: "2026-09-04T00:01:00.000Z",
    durationMs: 60_000,
    errorCode: null,
    artifacts: [],
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location">
      {location.pathname}{location.search}
      <span data-testid="intent">{JSON.stringify(location.state?.runtimeUiIntent ?? null)}</span>
    </div>
  );
}

function renderBrowser(initialPath = "/app/chat") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="*" element={<><ProjectBrowser /><LocationProbe /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

/** The ledger reads, by the project each one named. */
function readProjects(): Array<string | undefined> {
  return mocks.listWebAgentRuns.mock.calls.map(([options]) => (options as { projectId?: string } | undefined)?.projectId);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  useProjectStore.getState().clear();
  mocks.projects = [...PROJECTS];
  mocks.runs = {};
  mocks.listWebProjects.mockImplementation(async () => mocks.projects);
  mocks.listWebAgentRuns.mockImplementation(async ({ projectId }: { projectId?: string } = {}) => mocks.runs[projectId ?? "default"] ?? []);
  mocks.fetchWebMe.mockImplementation(async ({ projectId }: { projectId?: string } = {}) => {
    const id = projectId ?? getWebProjectId();
    return { user: { id: "alice", name: "Alice" }, project: { id, name: id }, projects: mocks.projects };
  });
  mocks.renameWebProject.mockImplementation(async (id: string, name: string) => ({ id, name }));
});

afterEach(() => {
  useProjectStore.getState().clear();
});

describe("ProjectBrowser — the projects and their tasks", () => {
  it("lists every project as a group; only the current one is open, and only its tasks are read", async () => {
    mocks.runs.default = [run({ id: "run-1", question: "阿司匹林一级预防的证据" })];
    mocks.runs.paper1 = [run({ id: "p1-a", question: "论文一的任务" })];
    renderBrowser();

    const current = await screen.findByRole("button", { name: /^我的研究\s*（当前项目）$/ });
    expect(current).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Paper 1" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "心衰" })).toHaveAttribute("aria-expanded", "false");
    expect(await screen.findByRole("link", { name: /阿司匹林一级预防的证据/ })).toHaveAttribute("href", "/app/chat/ses-run-1?project=default");
    expect(screen.queryByText("论文一的任务")).not.toBeInTheDocument();
    // Never every project's ledger on load: the other two were not asked.
    expect(readProjects()).toEqual(["default"]);
  });

  // The section is named and not explained (2026-09-23 plan §4: the
  // interface does not describe how the system works). The sentence that once explained it, kept here so that it stays gone.
  it("names the section without a sentence about what a project is", async () => {
    renderBrowser();
    const section = await screen.findByRole("region", { name: "项目" });
    expect(section).not.toHaveAccessibleDescription("一个项目 = 独立的工作区、对话与记忆范围，各有自己的研究环境。");
    expect(within(section).getByRole("heading", { name: "项目" })).not.toHaveAttribute("title");
  });

  it("tells two projects of one name apart by the day they were made, and renames from the stored name", async () => {
    const year = new Date().getFullYear();
    mocks.projects = [
      { id: "default", name: "我的研究" },
      { id: "g1", name: "波立维", createdAt: new Date(year, 8, 29, 9, 0).toISOString() },
      { id: "g2", name: "波立维", createdAt: new Date(year, 9, 1, 9, 0).toISOString() },
    ] as typeof mocks.projects;
    renderBrowser();
    expect(await screen.findByRole("button", { name: "波立维 · 9月29日" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "波立维 · 10月1日" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "波立维" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重命名项目“波立维 · 10月1日”" }));
    expect(screen.getByLabelText("新的项目名")).toHaveValue("波立维");
  });

  it("opens another project's group and reads its tasks under that project", async () => {
    mocks.runs.paper1 = [run({ id: "p1-a", question: "论文一的任务" })];
    renderBrowser();
    const group = await screen.findByRole("button", { name: "Paper 1" });

    await userEvent.click(group);

    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("button", { name: /论文一的任务/ })).toBeInTheDocument();
    expect(mocks.listWebAgentRuns).toHaveBeenCalledWith({ projectId: "paper1" });
    // Nothing moved: opening a group is looking, not switching.
    expect(useProjectStore.getState().currentId).toBe("default");
    expect(getWebProjectId()).toBe("default");
  });

  it("remembers which groups are open across a reload", async () => {
    const first = renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "Paper 1" }));
    await userEvent.click(screen.getByRole("button", { name: /^我的研究\s*（当前项目）$/ }));
    expect(JSON.parse(window.localStorage.getItem("ai4s.sidebar.projectGroups") ?? "{}")).toEqual({ default: false, paper1: true });
    first.unmount();
    mocks.listWebAgentRuns.mockClear();

    renderBrowser();

    expect(await screen.findByRole("button", { name: "Paper 1" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /^我的研究\s*（当前项目）$/ })).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(readProjects()).toContain("paper1"));
  });

  // The switch used to reload the document (2026-09-19,
  // 「点一个切换的话就得重新刷新一遍」); now it moves the tab and lands.
  it("opens another project's task by switching in place, then landing on its conversation", async () => {
    mocks.runs.paper1 = [run({ id: "p1-a", question: "论文一的任务", sessionId: "ses-p1" })];
    renderBrowser("/app/files");
    await userEvent.click(await screen.findByRole("button", { name: "Paper 1" }));

    await userEvent.click(await screen.findByRole("button", { name: /论文一的任务/ }));

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/app/chat/ses-p1"));
    expect(mocks.fetchWebMe).toHaveBeenCalledWith({ projectId: "paper1" });
    expect(useProjectStore.getState().currentId).toBe("paper1");
    expect(getWebProjectId()).toBe("paper1");
    // The task is a link in the current project now, and it is the open one.
    expect(screen.getByRole("link", { name: /论文一的任务/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: /^Paper 1\s*（当前项目）$/ })).toBeInTheDocument();
  });

  it("gives the keyboard focus back to the task it opened in another project", async () => {
    mocks.runs.paper1 = [run({ id: "p1-a", question: "论文一的任务" })];
    renderBrowser("/app/files");
    await userEvent.click(await screen.findByRole("button", { name: "Paper 1" }));
    const row = await screen.findByRole("button", { name: /论文一的任务/ });

    act(() => row.focus());
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(screen.getByRole("link", { name: /论文一的任务/ })).toHaveFocus());
  });

  it("starts a new task in another project: the switch first, then an intent minted there", async () => {
    renderBrowser("/app/files");

    await userEvent.click(await screen.findByRole("button", { name: "在“Paper 1”新建对话" }));

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(/^\/app\/chat/));
    expect(useProjectStore.getState().currentId).toBe("paper1");
    const intent = JSON.parse(screen.getByTestId("intent").textContent!);
    expect(intent).toMatchObject({ kind: "create", projectId: "paper1" });
    expect(screen.getByRole("button", { name: /^Paper 1\s*（当前项目）$/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("starts a new task in the current project without asking the server anything", async () => {
    renderBrowser("/app/files");

    await userEvent.click(await screen.findByRole("button", { name: "在“我的研究”新建对话" }));

    expect(screen.getByTestId("location")).toHaveTextContent(/^\/app\/chat/);
    expect(JSON.parse(screen.getByTestId("intent").textContent!)).toMatchObject({ kind: "create", projectId: "default" });
    expect(mocks.fetchWebMe).not.toHaveBeenCalled();
  });

  // A switch that fails has to say so where it was asked for. Moving anyway
  // would leave the tab on a project the account cannot open.
  it("stays where it was when a switch is refused, and says why under that project", async () => {
    mocks.runs.paper1 = [run({ id: "p1-a", question: "论文一的任务" })];
    mocks.fetchWebMe.mockRejectedValue(new WebApiError("project unavailable", { status: 503, code: "runtime_unavailable" }));
    renderBrowser("/app/files");
    await userEvent.click(await screen.findByRole("button", { name: "Paper 1" }));

    await userEvent.click(await screen.findByRole("button", { name: /论文一的任务/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("运行时出现问题，稍后重试。");
    expect(useProjectStore.getState().currentId).toBe("default");
    expect(getWebProjectId()).toBe("default");
    expect(screen.getByTestId("location")).toHaveTextContent("/app/files");
  });

  it("stays where it was when the server resolves a different project", async () => {
    mocks.fetchWebMe.mockImplementation(async () => ({ user: { id: "alice", name: "Alice" }, project: { id: "default", name: "我的研究" }, projects: PROJECTS }));
    renderBrowser("/app/files");

    await userEvent.click(await screen.findByRole("button", { name: "在“Paper 1”新建对话" }));

    // Said in the dictionary's words for a switch, as the dropdown before this did.
    expect(await screen.findByRole("alert")).toHaveTextContent("无法切换到这个项目，请稍后重试。");
    expect(useProjectStore.getState().currentId).toBe("default");
    expect(screen.getByTestId("location")).toHaveTextContent("/app/files");
  });

  // The kernel's own list folds at five and says how many it folded.
  it("shows five tasks, then the rest on request, and folds them again", async () => {
    mocks.runs.default = Array.from({ length: 7 }, (_, index) => run({ id: `r${index}`, question: `任务 ${index}` }));
    renderBrowser();
    await screen.findByRole("link", { name: /任务 0/ });
    expect(screen.getAllByRole("link", { name: /^任务 \d/ })).toHaveLength(5);

    const more = screen.getByRole("button", { name: "展开其余 2 条对话" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    expect(screen.getAllByRole("link", { name: /^任务 \d/ })).toHaveLength(7);

    await userEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.getAllByRole("link", { name: /^任务 \d/ })).toHaveLength(5);
  });

  it("marks a project whose task is running, in words as well as the dot", async () => {
    mocks.runs.default = [run({ id: "r", question: "进行中的任务", status: "running", finishedAt: null })];
    renderBrowser();
    expect(await screen.findByRole("button", { name: /^我的研究\s*（当前项目，有对话正在运行）$/ })).toBeInTheDocument();
  });

  it("marks the task on screen as the current page", async () => {
    mocks.runs.default = [run({ id: "a", question: "打开着的任务" }), run({ id: "b", question: "另一个任务" })];
    renderBrowser("/app/chat/ses-a");
    expect(await screen.findByRole("link", { name: /打开着的任务/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: /另一个任务/ })).not.toHaveAttribute("aria-current");
  });

  // Spec §20.6: a project and a conversation are rows of the sidebar's one
  // navigation item (36, the open conversation highlighted as a current
  // destination is); a row's actions are 28 px icon buttons (§8.3). They were
  // 32 px rows and 24 px buttons, kinds of control the walk counted on every
  // page.
  it("draws projects and conversations as the sidebar's navigation items, with 28 px actions", async () => {
    mocks.runs.default = [run({ id: "a", question: "打开着的任务" }), run({ id: "b", question: "另一个任务" })];
    renderBrowser("/app/chat/ses-a");
    const open = await screen.findByRole("link", { name: /打开着的任务/ });
    expect(open).toHaveClass("h-control", "rounded", "bg-accent-soft");
    expect(screen.getByRole("link", { name: /另一个任务/ })).toHaveClass("h-control", "hover:bg-surface-2");
    expect(screen.getByRole("button", { name: /^我的研究/ })).toHaveClass("h-control", "rounded");
    for (const name of ["在“我的研究”新建对话", "重命名项目“我的研究”"]) {
      expect(screen.getByRole("button", { name })).toHaveClass("h-sm", "w-7");
    }
  });

  // Hovering is the cheapest moment to start a cold runtime: by the click it
  // may already be up. Never for the project the shell is already in, and
  // only as a guess — free room only, nothing stopped for it (2026-09-24).
  it("warms another project's runtime when the pointer or keyboard reaches its group", async () => {
    renderBrowser();
    const other = await screen.findByRole("button", { name: "Paper 1" });

    await userEvent.hover(other);
    expect(mocks.warmWebRuntime).toHaveBeenCalledWith("paper1", { speculative: true });

    mocks.warmWebRuntime.mockClear();
    act(() => screen.getByRole("button", { name: "在“心衰”新建对话" }).focus());
    expect(mocks.warmWebRuntime).toHaveBeenCalledWith("p-heart", { speculative: true });

    mocks.warmWebRuntime.mockClear();
    await userEvent.hover(screen.getByRole("button", { name: /^我的研究\s*（当前项目）$/ }));
    expect(mocks.warmWebRuntime).not.toHaveBeenCalled();
  });

  // Opening a group is the strongest signal short of a click, and a cold
  // runtime takes about five seconds (2026-09-19 measurement; plan §3.11).
  // Keyboard, so the pointer's own warming is not what is being observed.
  it("warms a project's runtime when its group is expanded from the keyboard", async () => {
    renderBrowser();
    const other = await screen.findByRole("button", { name: "Paper 1" });
    act(() => other.focus());
    mocks.warmWebRuntime.mockClear();

    await userEvent.keyboard("{Enter}");
    expect(other).toHaveAttribute("aria-expanded", "true");
    expect(mocks.warmWebRuntime).toHaveBeenCalledWith("paper1", { speculative: true });
  });

  // The everyday two: search and a new project. Export, rename and delete
  // live in 设置 → 项目 (2026-09-23 plan §5.2).
  it("offers search and a new project at the head of the section, and nothing else", async () => {
    renderBrowser();
    expect(await screen.findByRole("button", { name: "搜索对话" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建项目" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "管理项目" })).not.toBeInTheDocument();
  });
});

describe("ProjectBrowser — reading the ledgers", () => {
  // A ledger that cannot be read is not an empty ledger. Reporting it as one
  // would tell someone their work is gone.
  it("says a first read failed, with a retry, and keeps rows a later read cannot refresh", async () => {
    mocks.listWebAgentRuns.mockRejectedValueOnce(new Error("boom"));
    renderBrowser();

    expect(await screen.findByText("这个项目的对话暂时读不到")).toBeInTheDocument();
    expect(screen.queryByText("还没有对话")).not.toBeInTheDocument();

    mocks.runs.default = [run({ id: "run-1", question: "已经读到的运行" })];
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("link", { name: /已经读到的运行/ });

    mocks.listWebAgentRuns.mockRejectedValue(new Error("boom"));
    await act(async () => { window.dispatchEvent(new Event(RUNS_CHANGED_EVENT)); });
    expect(screen.getByRole("link", { name: /已经读到的运行/ })).toBeInTheDocument();
    expect(screen.queryByText("这个项目的对话暂时读不到")).not.toBeInTheDocument();
  });

  it("re-reads every open group when a page announces a change to its runs", async () => {
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "Paper 1" }));
    await waitFor(() => expect(readProjects()).toEqual(["default", "paper1"]));

    await act(async () => { window.dispatchEvent(new Event(RUNS_CHANGED_EVENT)); });

    expect(readProjects().slice(2).sort()).toEqual(["default", "paper1"]);
  });

  it("says so when a project has no tasks yet", async () => {
    renderBrowser();
    expect(await screen.findByText("还没有对话")).toBeInTheDocument();
  });

  // The list of projects itself failing must not cost the reader the tasks of
  // the project the tab is in.
  it("shows a project-list failure with a retry and keeps the current project's tasks reachable", async () => {
    mocks.listWebProjects.mockRejectedValueOnce(new WebApiError("gateway down", { status: 503, code: "runtime_unavailable" }));
    mocks.runs.default = [run({ id: "run-1", question: "当前项目里的任务" })];
    renderBrowser();

    expect(await screen.findByRole("alert")).toHaveTextContent("运行时出现问题，稍后重试。");
    expect(screen.getByRole("button", { name: "当前项目" })).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("link", { name: /当前项目里的任务/ })).toBeInTheDocument();
    // Its real name is unknown, so it cannot be renamed from here.
    expect(screen.queryByRole("button", { name: /重命名项目/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /^我的研究\s*（当前项目）$/ })).toBeInTheDocument();
  });
});

describe("ProjectBrowser — task rows", () => {
  // A run whose session id is not addressable has no conversation to open, so
  // it is not a row (it used to be a greyed row with a tooltip explaining why).
  it("lists no row for a run with no addressable session", async () => {
    mocks.runs.default = [
      run({ id: "run-1", question: "早期的运行", sessionId: "not a session id" }),
      run({ id: "run-2", question: "可以打开的运行" }),
    ];
    renderBrowser();
    expect(await screen.findByRole("link", { name: /可以打开的运行/ })).toBeInTheDocument();
    expect(screen.queryByText("早期的运行")).toBeNull();
  });

  // The controls the run ledger page held for one conversation, on its row.
  it("offers stop and rename on a running conversation's row, and the identifiers to operators only", async () => {
    mocks.runs.default = [run({ id: "run-1", question: "进行中的研究", status: "running", finishedAt: null })];
    const view = renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "“进行中的研究”的操作" }));
    expect(await screen.findByRole("menuitem", { name: "停止" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "重命名" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "复制诊断信息" })).toBeNull();
    view.unmount();

    const researcher = mocks.fetchWebMe.getMockImplementation();
    mocks.fetchWebMe.mockImplementation(async (options: { projectId?: string } = {}) => ({ ...(await researcher?.(options)), operator: true }));
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "“进行中的研究”的操作" }));
    expect(await screen.findByRole("menuitem", { name: "复制诊断信息" })).toBeInTheDocument();
  });

  // The ledger records a run per turn; the list shows a conversation once
  // (production, 2026-09-24: a question and its follow-up were two rows).
  it("lists a conversation with a follow-up as one row, named by its first question", async () => {
    mocks.runs.default = [
      run({ id: "turn-2", sessionId: "ses-shared", question: "那 65–69 岁呢？", startedAt: "2026-09-24T02:50:00Z", finishedAt: "2026-09-24T02:50:40Z", createdAt: "2026-09-24T02:50:00Z" }),
      run({ id: "turn-1", sessionId: "ses-shared", question: "阿司匹林一级预防的获益与风险", startedAt: "2026-09-24T02:48:00Z", finishedAt: "2026-09-24T02:49:20Z", createdAt: "2026-09-24T02:48:00Z" }),
    ];
    renderBrowser();
    const rows = await screen.findAllByRole("link", { name: /阿司匹林一级预防的获益与风险/ });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveAttribute("href", "/app/chat/ses-shared?project=default");
    expect(screen.queryByRole("link", { name: /那 65–69 岁呢/ })).toBeNull();
  });

  it("does not offer 停止 on a conversation that has finished", async () => {
    mocks.runs.default = [run({ id: "run-1", question: "做完的研究" })];
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "“做完的研究”的操作" }));
    expect(await screen.findByRole("menuitem", { name: "重命名" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "停止" })).toBeNull();
  });

  // One line: the title and a time. How the verification came out belongs to
  // the report, not to the list (2026-09-23 plan §5.2).
  it("shows no delivery or verification state on a row", async () => {
    mocks.runs.default = [
      run({ id: "clean", question: "干净的运行" }),
      run({ id: "open", question: "有待复核的运行", verification: "unverified" }),
      run({ id: "failed", question: "没做完的运行", status: "failed", errorCode: "runtime_stalled" }),
    ];
    renderBrowser();
    await screen.findByRole("link", { name: /干净的运行/ });
    for (const name of [/干净的运行/, /有待复核的运行/, /没做完的运行/]) {
      const row = screen.getByRole("link", { name });
      expect(row).not.toHaveTextContent(/已交付|核对|未完成|已取消/);
      expect(row.querySelector("[data-run-state]")).toBeNull();
    }
  });

  // A spinner while it works; a dot once it has finished and nobody opened it.
  it("marks a running conversation with a spinner and an unopened finished one with a dot", async () => {
    window.localStorage.setItem("evimed.runs.seen.v1", JSON.stringify({ since: Date.parse("2026-01-01T00:00:00Z"), seen: {} }));
    mocks.runs.default = [
      run({ id: "c", question: "还在做的", status: "running", finishedAt: null }),
      run({ id: "d", question: "刚做完的", finishedAt: new Date().toISOString() }),
    ];
    renderBrowser();
    const running = await screen.findByRole("link", { name: /还在做的/ });
    expect(within(running).getByLabelText("进行中")).toBeInTheDocument();
    const finished = screen.getByRole("link", { name: /刚做完的/ });
    expect(within(finished).getByRole("img", { name: "未打开" })).toBeInTheDocument();
    window.localStorage.removeItem("evimed.runs.seen.v1");
  });

  it("titles a row with the ledger's title before its question", async () => {
    mocks.runs.default = [run({ id: "t", title: "阿司匹林一级预防（≥70 岁）", question: "请以“临床证据深度分析”能力完成以下任务：原题" })];
    renderBrowser();
    expect(await screen.findByRole("link", { name: /阿司匹林一级预防（≥70 岁）/ })).toBeInTheDocument();
    expect(screen.queryByText(/请以“/)).not.toBeInTheDocument();
  });
});

// 2026-10-07 audit B02: five conversations of one project read 「儿童疳证中医药…」 and nothing said which was which. The date at the
// row's end tells them apart; the title is the tooltip's while it is cut.
describe("ProjectBrowser — a cut title", () => {
  const LONG = "儿童疳证中医药干预的系统评价与荟萃分析：纳入随机对照试验的证据质量";
  /** jsdom lays nothing out: say the line is wider than its box. */
  function cutOff(title: HTMLElement) {
    Object.defineProperty(title, "scrollWidth", { configurable: true, value: 360 });
    Object.defineProperty(title, "clientWidth", { configurable: true, value: 180 });
  }
  // Every icon button on the page has a tooltip of its own; the one that is open is the one that is not hidden.
  const tip = () => [...document.querySelectorAll<HTMLElement>("[role='tooltip']")].find((node) => !node.hidden) ?? null;
  const open = () => tip() !== null;
  // jsdom has no PointerEvent, so the pointer's type is set on the event (as the tooltip's own test does).
  const hover = (element: HTMLElement) => fireEvent.pointerEnter(element, { pointerType: "mouse" });

  it("shows the whole title of a conversation of this project while the line is cut, to the pointer and to the keyboard", async () => {
    mocks.runs.default = [run({ id: "long", title: LONG })];
    renderBrowser();
    const link = await screen.findByRole("link", { name: new RegExp(LONG) });
    cutOff(within(link).getByText(LONG));
    hover(link);
    await waitFor(() => expect(open()).toBe(true));
    expect(tip()).toHaveTextContent(LONG);
    // It is the line's own text, so it is shown and not announced a second time.
    expect(tip()).toHaveAttribute("aria-hidden", "true");
    fireEvent.pointerLeave(link, { pointerType: "mouse" });
    await waitFor(() => expect(open()).toBe(false));
    act(() => { link.focus(); });
    await waitFor(() => expect(open()).toBe(true));
    expect(tip()).toHaveTextContent(LONG);
  });

  it("says nothing more while the title is whole", async () => {
    mocks.runs.default = [run({ id: "short", title: "阿司匹林一级预防" })];
    renderBrowser();
    const link = await screen.findByRole("link", { name: /阿司匹林一级预防/ });
    hover(link);
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(open()).toBe(false);
  });

  it("adds the title to where a click goes, on a conversation of another project, only while it is cut", async () => {
    mocks.runs.paper1 = [run({ id: "p1-long", title: LONG }), run({ id: "p1-short", title: "短标题" })];
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "Paper 1" }));
    const long = await screen.findByRole("button", { name: new RegExp(LONG) });
    cutOff(within(long).getByText(LONG));
    hover(long);
    await waitFor(() => expect(open()).toBe(true));
    expect(tip()).toHaveTextContent(`${LONG} · 切换到“Paper 1”并打开`);
    fireEvent.pointerLeave(long, { pointerType: "mouse" });
    await waitFor(() => expect(open()).toBe(false));
    const short = screen.getByRole("button", { name: /短标题/ });
    hover(short);
    await waitFor(() => expect(open()).toBe(true));
    expect(tip()).toHaveTextContent("切换到“Paper 1”并打开");
    expect(tip()).not.toHaveTextContent("短标题");
  });
});

describe("ProjectBrowser — search", () => {
  let release: (() => void) | null = null;
  afterEach(() => {
    release?.();
    release = null;
  });

  it("searches the tasks of every loaded project, naming each one's project, and offers to read the rest", async () => {
    mocks.runs.default = [run({ id: "d1", question: "阿司匹林一级预防" }), run({ id: "d2", question: "二甲双胍" })];
    mocks.runs.paper1 = [run({ id: "p1", question: "阿司匹林与出血" })];
    mocks.runs["p-heart"] = [run({ id: "h1", question: "阿司匹林在心衰中的作用" })];
    renderBrowser();
    await screen.findByRole("link", { name: /阿司匹林一级预防/ });
    await userEvent.click(screen.getByRole("button", { name: "Paper 1" }));
    await screen.findByRole("button", { name: /阿司匹林与出血/ });

    await userEvent.click(screen.getByRole("button", { name: "搜索对话" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索对话" }), "阿司匹林");

    const results = screen.getByRole("list", { name: "搜索结果" });
    expect(within(results).getAllByRole("listitem")).toHaveLength(2);
    expect(within(results).getByRole("button", { name: /阿司匹林与出血/ })).toHaveTextContent("Paper 1");
    expect(within(results).getByRole("link", { name: /阿司匹林一级预防/ })).toHaveTextContent("我的研究");
    expect(within(results).queryByText(/二甲双胍/)).not.toBeInTheDocument();
    // The project nobody opened was not read behind the reader's back…
    expect(readProjects()).not.toContain("p-heart");
    // …but it is one click away.
    await userEvent.click(screen.getByRole("button", { name: "在其余 1 个项目中查找" }));
    expect(await screen.findByRole("button", { name: /阿司匹林在心衰中的作用/ })).toBeInTheDocument();
    expect(mocks.listWebAgentRuns).toHaveBeenCalledWith({ projectId: "p-heart" });
  });

  it("closes with Escape, back to the tree, the focus on the search button", async () => {
    mocks.runs.default = [run({ id: "d1", question: "阿司匹林一级预防" })];
    renderBrowser();
    await screen.findByRole("link", { name: /阿司匹林一级预防/ });
    await userEvent.click(screen.getByRole("button", { name: "搜索对话" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索对话" }), "不存在的词");
    expect(screen.getByText("没有匹配的对话")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /阿司匹林一级预防/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "搜索对话" })).toHaveFocus());
  });

  it("opens a result in another project in place, and the tree shows it where it lives", async () => {
    mocks.runs.paper1 = Array.from({ length: 7 }, (_, index) => run({ id: `p${index}`, question: `论文任务 ${index}` }));
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "Paper 1" }));
    await screen.findByRole("button", { name: /论文任务 0/ });
    await userEvent.click(screen.getByRole("button", { name: "Paper 1" }));
    await userEvent.click(screen.getByRole("button", { name: "搜索对话" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索对话" }), "论文任务 6");

    await userEvent.click(within(screen.getByRole("list", { name: "搜索结果" })).getByRole("button", { name: /论文任务 6/ }));

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/app/chat/ses-p6"));
    expect(useProjectStore.getState().currentId).toBe("paper1");
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    // Its group is open again and unfolded past the first five, so the row is visible.
    expect(screen.getByRole("button", { name: /^Paper 1\s*（当前项目）$/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: /论文任务 6/ })).toHaveAttribute("aria-current", "page");
  });

  it("keeps the conversation-content matches of the project on screen under the results", async () => {
    release = provideFrameSessionSearch(async () => ({
      ok: true,
      hasMore: false,
      items: [{ sessionId: "sess-x", title: "引用了 ASPREE 的对话", snippet: "ASPREE 研究显示…" }],
    }));
    renderBrowser();
    await screen.findByRole("button", { name: /^我的研究\s*（当前项目）$/ });
    await userEvent.click(screen.getByRole("button", { name: "搜索对话" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索对话" }), "ASPREE");

    expect(await screen.findByRole("link", { name: /引用了 ASPREE 的对话/ })).toHaveAttribute("href", "/app/chat/sess-x");
  });
});

// 2026-10-14: a scheduled task's claims are re-checked by runs of their own in the project's ledger, and the owner's 「我的研究」 listed 14 of
// them as 「独立核验另一研究…」 with 45 more behind 「展开其余」. The server marks such a run (`role`); no list of conversations draws it.
describe("ProjectBrowser — the platform's own re-checks are not conversations", () => {
  const recheck = (id: string, overrides: Partial<WebAgentRun> = {}) => run({
    id, question: `独立核验另一研究：主张 ${id}`, role: "verification", agentId: "open-domain-answer", ...overrides,
  });
  let release: (() => void) | null = null;
  afterEach(() => {
    release?.();
    release = null;
  });

  it("leaves them out of the rows and out of the count behind 「展开其余」, whatever their title says", async () => {
    mocks.runs.default = [
      ...Array.from({ length: 6 }, (_, index) => run({ id: `own${index}`, question: `我的任务 ${index}` })),
      ...Array.from({ length: 20 }, (_, index) => recheck(`check${index}`)),
      // A person's conversation that happens to be titled alike is still theirs: the mark decides, never the words.
      run({ id: "alike", question: "独立核验另一研究：我自己写的" }),
    ];
    renderBrowser();
    await screen.findByRole("link", { name: /我的任务 0/ });
    expect(screen.queryByText(/主张 check/)).toBeNull();
    // 7 conversations of the person's, five shown, two behind the button — not 27 and 22.
    expect(screen.getByRole("button", { name: "展开其余 2 条对话" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "展开其余 2 条对话" }));
    expect(screen.getByRole("link", { name: /独立核验另一研究：我自己写的/ })).toBeInTheDocument();
    expect(screen.queryByText(/主张 check/)).toBeNull();
  });

  it("does not make a project look busy while one is running, and says none when only they are there", async () => {
    mocks.runs.default = [run({ id: "own", question: "做完的任务" }), recheck("check0", { status: "running", finishedAt: null })];
    renderBrowser();
    expect(await screen.findByRole("button", { name: /^我的研究\s*（当前项目）$/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /有对话正在运行/ })).toBeNull();

    mocks.runs.default = [recheck("check1"), recheck("check2")];
    window.dispatchEvent(new Event(RUNS_CHANGED_EVENT));
    expect(await screen.findByText("还没有对话")).toBeInTheDocument();
  });

  it("does not find them by search, nor offer them as a match of the kernel's own index", async () => {
    release = provideFrameSessionSearch(async () => ({
      ok: true,
      hasMore: false,
      items: [
        { sessionId: "ses-check0", title: "独立核验另一研究：主张 ASPREE", snippet: "ASPREE" },
        { sessionId: "sess-x", title: "引用了 ASPREE 的对话", snippet: "ASPREE 研究显示…" },
      ],
    }));
    mocks.runs.default = [run({ id: "own", question: "阿司匹林 ASPREE 的任务" }), recheck("check0", { question: "独立核验另一研究：主张 ASPREE" })];
    renderBrowser();
    await screen.findByRole("link", { name: /阿司匹林 ASPREE 的任务/ });
    await userEvent.click(screen.getByRole("button", { name: "搜索对话" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索对话" }), "ASPREE");

    expect(await screen.findByRole("link", { name: /引用了 ASPREE 的对话/ })).toBeInTheDocument();
    expect(screen.queryByText(/独立核验另一研究/)).toBeNull();
    const results = screen.getByRole("list", { name: "搜索结果" });
    expect(within(results).getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("ProjectBrowser — creating and renaming", () => {
  // The field said 「新项目名」 and refused every Chinese name, because it was
  // the server's id (review B §2). It takes a name; the server keys it. And a
  // new project is for a task, so it opens on one — as adding a workspace does
  // in the kernel's own list.
  it("creates a project from a name in any language, then opens a new task in it", async () => {
    mocks.createWebProject.mockImplementation(async (name: string) => {
      const project = { id: "p-1a2b3c4d", name };
      mocks.projects = [...mocks.projects, project];
      return project;
    });
    renderBrowser("/app/files");
    await userEvent.click(await screen.findByRole("button", { name: "新建项目" }));
    await userEvent.type(screen.getByRole("textbox", { name: "新项目名" }), "阿司匹林一级预防{Enter}");

    await waitFor(() => expect(mocks.createWebProject).toHaveBeenCalledWith("阿司匹林一级预防"));
    await waitFor(() => expect(useProjectStore.getState().currentId).toBe("p-1a2b3c4d"));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(/^\/app\/chat/));
    expect(JSON.parse(screen.getByTestId("intent").textContent!)).toMatchObject({ kind: "create", projectId: "p-1a2b3c4d" });
    expect(screen.getByRole("button", { name: /^阿司匹林一级预防\s*（当前项目）$/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("asks for a name before creating, without calling the API", async () => {
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "新建项目" }));
    await userEvent.type(screen.getByRole("textbox", { name: "新项目名" }), "   {Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("请给项目起个名字。");
    expect(mocks.createWebProject).not.toHaveBeenCalled();
  });

  it("explains the project limit in Chinese, with its reason", async () => {
    mocks.createWebProject.mockRejectedValue(new WebApiError("This account already holds 3 projects", { status: 409, code: "project_limit_reached" }));
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "新建项目" }));
    await userEvent.type(screen.getByRole("textbox", { name: "新项目名" }), "第四个{Enter}");

    // The sentence is the error-code registry's (one place for every code's
    // Chinese), not a second copy kept here: the limit, why it exists, and
    // what to do about it.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("项目数已达上限");
    expect(alert).toHaveTextContent("每个项目都有独立的存储空间和研究运行时");
    expect(alert).toHaveTextContent("再新建");
    expect(alert.textContent).not.toMatch(/[A-Za-z]{4,}/);
    expect(useProjectStore.getState().currentId).toBe("default");
  });

  it("renames a project in place, and gives the focus back to its group", async () => {
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "重命名项目“Paper 1”" }));
    const input = screen.getByRole("textbox", { name: "新的项目名" });
    expect(input).toHaveValue("Paper 1");
    await userEvent.clear(input);
    await userEvent.type(input, "论文一{Enter}");

    await waitFor(() => expect(mocks.renameWebProject).toHaveBeenCalledWith("paper1", "论文一"));
    await waitFor(() => expect(screen.getByRole("button", { name: "论文一" })).toHaveFocus());
  });

  it("leaves a rename with Escape, untouched", async () => {
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "重命名项目“Paper 1”" }));
    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("textbox", { name: "新的项目名" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Paper 1" })).toBeInTheDocument();
    expect(mocks.renameWebProject).not.toHaveBeenCalled();
  });

  it("refuses an empty name in a rename, without calling the API", async () => {
    renderBrowser();
    await userEvent.click(await screen.findByRole("button", { name: "重命名项目“Paper 1”" }));
    await userEvent.clear(screen.getByRole("textbox", { name: "新的项目名" }));
    await userEvent.keyboard("{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("请给项目起个名字。");
    expect(mocks.renameWebProject).not.toHaveBeenCalled();
  });
});

/** The browser with a module offered, on the router the others use. */
function renderModules(props: { geo?: boolean; vcr?: boolean }, initialPath = "/app/chat") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <ProjectBrowser {...props} /><LocationProbe />
    </MemoryRouter>,
  );
}

// 2026-10-07 plan §7: every GEO project and every study is an ordinary project underneath, and used to sit among the researcher's own
// with the same names twice over. Under 「项目」 now only the researcher's own; each module's objects gather in one group at the end.
describe("ProjectBrowser — GEO projects", () => {
  beforeEach(() => {
    mocks.listGeoProjects.mockResolvedValue([{ id: "geo_1", projectId: "p-heart", name: "心衰" }]);
  });

  it("lists GEO projects at the same level as ordinary projects with a module icon", async () => {
    renderModules({ geo: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "心衰" }).querySelector("svg.lucide-radar")).not.toBeNull());
    expect(screen.queryByRole("button", { name: /循证 GEO/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Paper 1" }).closest("li")?.parentElement).toBe(screen.getByRole("button", { name: "心衰" }).closest("li")?.parentElement);
  });

  it("does not offer project creation while GEO ownership is still being resolved", async () => {
    let finish!: (value: unknown) => void;
    mocks.listGeoProjects.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    renderModules({ geo: true });
    await screen.findByRole("button", { name: "心衰" });
    expect(screen.queryByRole("button", { name: "在“心衰”新建对话" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "在“Paper 1”新建对话" })).not.toBeInTheDocument();
    await act(async () => finish([{ id: "geo_1", projectId: "p-heart", name: "心衰" }]));
    expect(await screen.findByRole("button", { name: "在“Paper 1”新建对话" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "在“心衰”新建对话" })).not.toBeInTheDocument();
  });

  it("explains a failed classification and restores ordinary creation after retry", async () => {
    mocks.listGeoProjects.mockRejectedValue(new Error("503"));
    renderModules({ geo: true });
    expect(await screen.findByText(/项目归属暂时无法确认/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "在“Paper 1”新建对话" })).not.toBeInTheDocument();
    mocks.listGeoProjects.mockResolvedValue([{ id: "geo_1", projectId: "p-heart", name: "心衰" }]);
    await userEvent.click(screen.getByRole("button", { name: "重试确认" }));
    expect(await screen.findByRole("button", { name: "在“Paper 1”新建对话" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "在“心衰”新建对话" })).not.toBeInTheDocument();
  });

  it("says a new project was saved when GEO ownership is still unresolved", async () => {
    mocks.listGeoProjects.mockReturnValue(new Promise(() => {}));
    mocks.createWebProject.mockImplementation(async (name: string) => { const project = { id: "p-new", name }; mocks.projects = [...mocks.projects, project]; return project; });
    renderModules({ geo: true }, "/app/files");
    await userEvent.click(await screen.findByRole("button", { name: "新建项目" }));
    await userEvent.type(screen.getByRole("textbox", { name: "新项目名" }), "新研究{Enter}");
    expect(await screen.findByText(/项目“新研究”已保存/)).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/app/files");
    expect(screen.queryByRole("button", { name: "在“新研究”新建对话" })).not.toBeInTheDocument();
  });

  it("offers the GEO project instead of an unproven new session while preserving ordinary creation", async () => {
    renderModules({ geo: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "心衰" }).querySelector("svg.lucide-radar")).not.toBeNull());
    expect(screen.queryByRole("button", { name: "在“心衰”新建对话" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "在“Paper 1”新建对话" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "心衰" }));
    expect(screen.getByRole("link", { name: "打开 GEO 项目" })).toHaveAttribute("href", "/app/geo/geo_1");
    await userEvent.click(screen.getByRole("link", { name: "打开 GEO 项目" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/app/geo/geo_1");
  });

  it("does not classify an owner project by a shared GEO project with the same control id", async () => {
    mocks.listGeoProjects.mockResolvedValue([{ id: "shared_geo", projectId: "p-heart", name: "Shared", access: { owner: false, abilities: ["read"], roles: ["viewer"] } }]);
    renderModules({ geo: true });
    await waitFor(() => expect(mocks.listGeoProjects).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "在“心衰”新建对话" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "心衰" }).querySelector("svg.lucide-radar")).toBeNull();
  });

  it("uses the canonical GEO name while preserving a newer project rename", async () => {
    mocks.listGeoProjects.mockResolvedValue([{ id: "geo_1", projectId: "p-heart", name: "信尔美" }]);
    renderModules({ geo: true });
    await screen.findByRole("button", { name: "信尔美" });
    // A stale module read must not undo the name the person just chose.
    mocks.listGeoProjects.mockReturnValue(new Promise(() => {}));
    await userEvent.click(screen.getByRole("button", { name: "重命名项目“信尔美”" }));
    const input = screen.getByRole("textbox", { name: "新的项目名" });
    expect(input).toHaveValue("信尔美");
    await userEvent.clear(input);
    await userEvent.type(input, "产品研究{Enter}");
    expect(await screen.findByRole("button", { name: "产品研究" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "信尔美" })).not.toBeInTheDocument();
  });

  it("links a GEO conversation directly to its project's workflow", async () => {
    mocks.runs["p-heart"] = [run({ id: "geo-answer", question: "产品证据" })];
    renderModules({ geo: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "心衰" }).querySelector("svg.lucide-radar")).not.toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "心衰" }));
    const row = await screen.findByRole("button", { name: /产品证据/ });
    await userEvent.click(row);
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/app/geo/geo_1/chat/ses-geo-answer"));
  });

  it("opens conversations directly under the GEO project", async () => {
    renderModules({ geo: true });
    const heart = await screen.findByRole("button", { name: "心衰" });
    await userEvent.click(heart);
    expect(heart).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("list", { name: "循证 GEO" })).not.toBeInTheDocument();
  });

  it("remembers each GEO project's expansion across reloads", async () => {
    const first = renderModules({ geo: true });
    await userEvent.click(await screen.findByRole("button", { name: "心衰" }));
    expect(JSON.parse(window.localStorage.getItem("ai4s.sidebar.projectGroups") ?? "{}")["p-heart"]).toBe(true);
    first.unmount();
    renderModules({ geo: true });
    expect(await screen.findByRole("button", { name: "心衰" })).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the current GEO project's conversations directly", async () => {
    setWebProjectId("p-heart");
    useProjectStore.setState({ currentId: "p-heart" });
    renderModules({ geo: true });
    expect(await screen.findByRole("button", { name: /^心衰\s*（当前项目）$/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("draws no group when there is no GEO project, and reads no GEO list when the module is not offered", async () => {
    mocks.listGeoProjects.mockResolvedValue([]);
    const first = renderModules({ geo: true });
    await screen.findByRole("button", { name: "Paper 1" });
    await waitFor(() => expect(mocks.listGeoProjects).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /循证 GEO/ })).not.toBeInTheDocument();
    first.unmount();
    mocks.listGeoProjects.mockClear();
    renderBrowser();
    await screen.findByRole("button", { name: "心衰" });
    expect(mocks.listGeoProjects).not.toHaveBeenCalled();
    expect(document.querySelector("svg.lucide-radar")).toBeNull();
  });
});

// The sidebar marks the module a conversation belongs to as the current destination; the list is where projects are told apart.
describe("ProjectBrowser — the module the tab's project belongs to", () => {
  it("says none for an ordinary project, vcr for a study — a draft included — and geo for a GEO project", async () => {
    const seen = vi.fn();
    mocks.getVcrHome.mockResolvedValue({ studies: [], draftProjectIds: ["p-heart"] });
    mocks.listGeoProjects.mockResolvedValue([{ id: "geo_1", projectId: "paper1", name: "Paper 1" }]);
    render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser geo vcr onCurrentModule={seen} /></MemoryRouter>);
    await waitFor(() => expect(mocks.listGeoProjects).toHaveBeenCalled());
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith(null));
    // The draft nobody has spoken in is not in the list, and its conversation still belongs to the module.
    await act(async () => { await useProjectStore.getState().select("p-heart"); });
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith("vcr"));
    await act(async () => { await useProjectStore.getState().select("paper1"); });
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith("geo"));
    await act(async () => { await useProjectStore.getState().select("default"); });
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith(null));
  });

  it("says none where no module is offered, whatever the project", async () => {
    const seen = vi.fn();
    render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser onCurrentModule={seen} /></MemoryRouter>);
    await screen.findByRole("button", { name: "心衰" });
    await act(async () => { await useProjectStore.getState().select("p-heart"); });
    expect(seen).toHaveBeenLastCalledWith(null);
    expect(seen).not.toHaveBeenCalledWith("vcr");
  });
});

describe("ProjectBrowser — 虚拟临床研究 studies", () => {
  beforeEach(() => {
    mocks.getVcrHome.mockResolvedValue({ studies: [{ id: "std_1", projectId: "p-heart", name: "EV-201", status: "active" }] });
  });

  it("limits this study to its own conversations without switching projects or repeating its name", async () => {
    mocks.runs["p-heart"] = [run({ id: "study-chat", title: "Study conversation" })];
    mocks.runs.paper1 = [run({ id: "other-chat", title: "Other conversation" })];
    render(<MemoryRouter initialEntries={["/app/virtual-research/std_1"]}><ProjectBrowser vcr studyScope="std_1" /><LocationProbe /></MemoryRouter>);
    expect(await screen.findByText("Study conversation")).toBeInTheDocument();
    expect(screen.queryByText("Other conversation")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "心衰" })).not.toBeInTheDocument();
    expect(getWebProjectId()).toBe("default");
    expect(screen.getByTestId("location")).toHaveTextContent("/app/virtual-research/std_1");
  });

  it("lists studies beside ordinary projects with the people icon", async () => {
    renderModules({ vcr: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "心衰" }).querySelector("svg.lucide-users-round")).not.toBeNull());
    expect(screen.queryByRole("button", { name: /虚拟临床研究/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Paper 1" }).querySelector("svg.lucide-users-round")).toBeNull();
  });

  it("does not list a study that is still a draft anywhere, and a control plane with no draft state hides nothing", async () => {
    // The control plane lists a draft's project apart from the studies (`draftProjectIds`), so no row of `studies` is a draft.
    mocks.getVcrHome.mockResolvedValue({ studies: [], draftProjectIds: ["p-heart"] });
    const first = renderModules({ vcr: true });
    await screen.findByRole("button", { name: "Paper 1" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "心衰" })).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /虚拟临床研究/ })).not.toBeInTheDocument();
    first.unmount();
    mocks.getVcrHome.mockResolvedValue({ studies: [{ id: "std_1", projectId: "p-heart", name: "EV-201" }] });
    renderModules({ vcr: true });
    expect(await screen.findByRole("button", { name: /^心衰/ })).toBeInTheDocument();
  });

  it("keeps each module project's expansion independent without module wrappers", async () => {
    mocks.listGeoProjects.mockResolvedValue([{ id: "geo_1", projectId: "paper1", name: "Paper 1" }]);
    renderModules({ geo: true, vcr: true });
    await userEvent.click(await screen.findByRole("button", { name: "心衰" }));
    expect(screen.getByRole("button", { name: "心衰" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Paper 1" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /循证 GEO|虚拟临床研究/ })).not.toBeInTheDocument();
  });

  // 「新建研究」 makes the study and its project before anything is said in it: until the first definition names it, it is a draft and
  // not one of the account's projects, so the list leaves it out (and an hour with nothing said deletes it).
  it("leaves a draft study's project out of the list, and keeps every other", async () => {
    mocks.getVcrHome.mockResolvedValue({ studies: [], draftProjectIds: ["p-heart"] });
    render(
      <MemoryRouter initialEntries={["/app/chat"]}>
        <ProjectBrowser vcr />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "Paper 1" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "心衰" })).toBeNull());
    expect(screen.getByRole("button", { name: "Paper 1" })).toBeInTheDocument();
  });

  it("keeps a draft's project when the module is not offered: the list only knows drafts from the module", async () => {
    renderBrowser();
    expect(await screen.findByRole("button", { name: "心衰" })).toBeInTheDocument();
  });

  it("leaves a project out at once when this browser has just made it as a draft, before the list has been read again", async () => {
    mocks.getVcrHome.mockResolvedValue({ studies: [], draftProjectIds: [] });
    render(
      <MemoryRouter initialEntries={["/app/chat"]}>
        <ProjectBrowser vcr />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "心衰" });
    act(() => { hintVcrDraftProject("p-heart"); });
    await waitFor(() => expect(screen.queryByRole("button", { name: "心衰" })).toBeNull());
  });

  it("reads no study list when the module is not offered", async () => {
    renderBrowser();
    await screen.findByRole("button", { name: "心衰" });
    expect(mocks.getVcrHome).not.toHaveBeenCalled();
    expect(document.querySelector("svg.lucide-users-round")).toBeNull();
  });
});

// R19 (2026-10-14), the owner's 「项目会话创建后，还不能自动置顶，还得往下找去」: the list is in the order of use, the project the reader is in
// is first, a study named in its conversation appears without a reload, and the way back into a study is its conversation's row.
describe("ProjectBrowser — the order of use", () => {
  const withActivity = (...entries: Array<[string, string | null]>) => {
    mocks.projects = PROJECTS.map((project) => {
      const found = entries.find(([id]) => id === project.id);
      return found ? { ...project, lastActiveAt: found[1] } : project;
    });
  };
  it("lists the projects by what moved last, not by pinyin — the account's default project is not pinned above one used since", async () => {
    withActivity(["default", "2026-09-01T00:00:00.000Z"], ["paper1", "2026-10-01T00:00:00.000Z"], ["p-heart", "2026-10-10T00:00:00.000Z"]);
    mocks.projects = mocks.projects.map((project) => ({ ...project }));
    useProjectStore.setState({ currentId: "default" });
    setWebProjectId("default");
    renderBrowser();
    await screen.findByRole("button", { name: /^我的研究/ });
    // The project the reader is in is first, whatever its use; the rest follow by use, newest first.
    const rows = [...document.querySelectorAll("[data-project-id]")].map((row) => row.getAttribute("data-project-id"));
    expect(rows).toEqual(["default", "p-heart", "paper1"]);
  });

  it("puts the project the reader moves to first, and the one they left second", async () => {
    withActivity(["default", "2026-09-01T00:00:00.000Z"], ["paper1", "2026-10-01T00:00:00.000Z"], ["p-heart", "2026-10-10T00:00:00.000Z"]);
    renderBrowser();
    await screen.findByRole("button", { name: /^我的研究/ });
    await act(async () => { await useProjectStore.getState().select("paper1"); });
    const rows = () => [...document.querySelectorAll("[data-project-id]")].map((row) => row.getAttribute("data-project-id"));
    await waitFor(() => expect(rows()[0]).toBe("paper1"));
    await act(async () => { await useProjectStore.getState().select("default"); });
    await waitFor(() => expect(rows()).toEqual(["default", "paper1", "p-heart"]));
  });

  it("moves a project up when a ledger it has read shows something newer than the list said", async () => {
    withActivity(["default", "2026-09-01T00:00:00.000Z"], ["paper1", "2026-10-01T00:00:00.000Z"], ["p-heart", "2026-10-10T00:00:00.000Z"]);
    renderBrowser();
    await screen.findByRole("button", { name: /^我的研究/ });
    // Opening Paper 1 reads its ledger, in which a conversation began a minute ago.
    mocks.runs.paper1 = [run({ id: "p1-new", question: "刚开始的对话", createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: null, status: "running" })];
    await userEvent.click(screen.getByRole("button", { name: "Paper 1" }));
    await screen.findByText("刚开始的对话");
    const rows = [...document.querySelectorAll("[data-project-id]")].map((row) => row.getAttribute("data-project-id"));
    // The reader is still in 我的研究: it is first; Paper 1, which moved just now, is above 心衰.
    expect(rows).toEqual(["default", "paper1", "p-heart"]);
  });
});

describe("ProjectBrowser — a study of the 虚拟临床研究 group", () => {
  beforeEach(() => {
    mocks.getVcrHome.mockResolvedValue({ studies: [{ id: "std_1", projectId: "p-heart", name: "EV-201", status: "active" }], draftProjectIds: [] });
    setWebProjectId("p-heart");
    useProjectStore.setState({ currentId: "p-heart" });
  });


  it("keeps two task scopes from changing a general project's module or sibling session links", async () => {
    mocks.getVcrHome.mockResolvedValue({ studies: [{ id: "task_a", projectId: "p-heart", purpose: "task" }, { id: "task_b", projectId: "p-heart", purpose: "task" }], draftProjectIds: [] });
    mocks.runs["p-heart"] = [run({ id: "first", question: "每周报告" }), run({ id: "second", question: "匹配患者" })];
    const seen = vi.fn();
    render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser vcr onCurrentModule={seen} /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: /每周报告/ })).toHaveAttribute("href", "/app/chat/ses-first?project=p-heart");
    expect(screen.getByRole("link", { name: /匹配患者/ })).toHaveAttribute("href", "/app/chat/ses-second?project=p-heart");
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith(null));
  });

  it("keeps an explicit null canonical session separate from an ordinary sibling", async () => {
    mocks.runs["p-heart"] = [run({ id: "sibling", question: "另一段讨论" })];
    const withdraw = announceOpenStudy({ studyId: "std_1", projectId: "p-heart", sessionId: null });
    try {
      renderModules({ vcr: true }, "/app/virtual-research/std_1/population");
      expect(await screen.findByRole("link", { name: /另一段讨论/ })).toHaveAttribute("href", "/app/chat/ses-sibling?project=p-heart");
      expect(document.querySelector("[data-conversation-placeholder]")).toHaveAttribute("href", "/app/virtual-research/std_1/chat");
    } finally { withdraw(); }
  });

  it("keeps a held canonical conversation even when only a sibling has ledger rows", async () => {
    mocks.runs["p-heart"] = [run({ id: "sibling", question: "另一段讨论" })];
    const withdraw = announceOpenStudy({ studyId: "std_1", projectId: "p-heart", sessionId: "ses_canonical_missing" });
    try {
      renderModules({ vcr: true }, "/app/virtual-research/std_1/population");
      expect(await screen.findByRole("link", { name: /另一段讨论/ })).toHaveAttribute("href", "/app/chat/ses-sibling?project=p-heart");
      expect(document.querySelector("[data-conversation-placeholder]")).toHaveAttribute("href", "/app/virtual-research/std_1/chat");
    } finally { withdraw(); }
  });
  it("opens a calculation container explicitly without treating it as a seven-step study", async () => {
    mocks.getVcrHome.mockResolvedValue({ studies: [{ id: "calc_1", projectId: "p-heart", name: "Small calculation", purpose: "calculation", status: "active" }], draftProjectIds: [] });
    renderModules({ vcr: true }, "/app/capabilities/calculations/calc_1");
    expect(await screen.findByRole("link", { name: "打开计算空间" })).toHaveAttribute("href", "/app/capabilities/calculations/calc_1");
  });
  it("opens its group and brings its row into view when the study is opened, once per visit to it", async () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      window.localStorage.setItem("ai4s.sidebar.moduleGroups", JSON.stringify({ vcr: false }));
      renderModules({ vcr: true }, "/app/virtual-research/std_1");
      await waitFor(() => expect(screen.getByRole("button", { name: /^心衰/ })).toHaveAttribute("aria-expanded", "true"));
      await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: "nearest" }));
      const calls = scroll.mock.calls.length;
      // Another tab of the same study is not another visit: the reader's own scrolling of the sidebar is left alone.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
      expect(scroll.mock.calls.length).toBe(calls);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("shows a study named in its conversation without a reload: the list is read again when something says it changed", async () => {
    mocks.getVcrHome.mockResolvedValue({ studies: [], draftProjectIds: ["p-heart"] });
    renderModules({ vcr: true }, "/app/virtual-research/std_1/chat");
    await screen.findByRole("button", { name: "Paper 1" });
    // The draft the reader is in is shown while they are in it, as a study of the group.
    expect(await screen.findByRole("button", { name: /^心衰/ })).toBeInTheDocument();
    mocks.getVcrHome.mockResolvedValue({ studies: [{ id: "std_1", projectId: "p-heart", name: "EV-201 二线 NSCLC", status: "active" }], draftProjectIds: [] });
    mocks.projects = PROJECTS.map((project) => (project.id === "p-heart" ? { ...project, name: "EV-201 二线 NSCLC" } : project));
    const { announceVcrStudiesChanged } = await import("@/components/vcr/useVcrProjectIds");
    act(() => { announceVcrStudiesChanged(); });
    await waitFor(() => expect(mocks.getVcrHome.mock.calls.length).toBeGreaterThan(1), { timeout: 5_000 });
  });

  it("gives a conversation nobody has spoken in a row of its own, which is the study's conversation view", async () => {
    mocks.runs["p-heart"] = [];
    // The study's page says which conversation is its own while it is open.
    const withdraw = announceOpenStudy({ studyId: "std_1", projectId: "p-heart", sessionId: "ses-study" });
    try {
      renderModules({ vcr: true }, "/app/virtual-research/std_1/chat");
      const placeholder = await waitFor(() => {
        const found = document.querySelector("[data-conversation-placeholder]");
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      expect(placeholder).toHaveAttribute("href", "/app/virtual-research/std_1/chat");
      expect(placeholder).toHaveAttribute("aria-current", "page");
      expect(placeholder).toHaveTextContent("新对话");
      expect(screen.queryByText("还没有对话")).toBeNull();
    } finally {
      withdraw();
    }
  });

  it("gives a conversation the reader has just begun in an ordinary project a row, until the ledger has it", async () => {
    setWebProjectId("default");
    useProjectStore.setState({ currentId: "default" });
    mocks.runs.default = [run({ id: "old", question: "之前的对话" })];
    const intent = newRuntimeUiIntent();
    render(
      <MemoryRouter initialEntries={[{ pathname: "/app/chat", state: { runtimeUiIntent: prepareRuntimeUiIntent(intent) } }]}>
        <ProjectBrowser />
      </MemoryRouter>,
    );
    const placeholder = await waitFor(() => {
      const found = document.querySelector("[data-conversation-placeholder]");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(placeholder).toHaveTextContent("新对话");
    expect(placeholder).toHaveAttribute("href", "/app/chat");
    // The ledger's own conversations stay below it.
    expect(screen.getByRole("link", { name: /之前的对话/ })).toBeInTheDocument();
  });

  it("makes no row of an address alone: only a conversation this list was told was begun", async () => {
    setWebProjectId("default");
    useProjectStore.setState({ currentId: "default" });
    mocks.runs.default = [];
    renderBrowser("/app/chat/ses-an-old-one");
    await screen.findByRole("button", { name: /^我的研究/ });
    expect(document.querySelector("[data-conversation-placeholder]")).toBeNull();
  });

  it("opens the study's own conversation from its row as the study's page, and a second conversation of the project as the chat surface", async () => {
    mocks.runs["p-heart"] = [
      run({ id: "later", question: "后来另开的对话", createdAt: "2026-10-02T00:00:00.000Z", startedAt: "2026-10-02T00:00:00.000Z", finishedAt: "2026-10-02T00:01:00.000Z" }),
      run({ id: "first", question: "说明研究要做什么", createdAt: "2026-10-01T00:00:00.000Z", startedAt: "2026-10-01T00:00:00.000Z", finishedAt: "2026-10-01T00:01:00.000Z" }),
    ];
    renderModules({ vcr: true }, "/app/virtual-research/std_1/population");
    expect(await screen.findByRole("link", { name: /说明研究要做什么/ })).toHaveAttribute("href", "/app/virtual-research/std_1/chat");
    expect(screen.getByRole("link", { name: /后来另开的对话/ })).toHaveAttribute("href", "/app/chat/ses-later?project=p-heart");
  });

  it("does not list a step the programme dispatched as a conversation, and does not count it", async () => {
    mocks.runs["p-heart"] = [
      run({ id: "step", question: "生成虚拟患者", role: "programme", createdAt: "2026-10-03T00:00:00.000Z" }),
      run({ id: "chat", question: "我自己的对话", createdAt: "2026-10-01T00:00:00.000Z" }),
    ];
    renderModules({ vcr: true }, "/app/virtual-research/std_1");
    expect(await screen.findByRole("link", { name: /我自己的对话/ })).toBeInTheDocument();
    expect(screen.queryByText("生成虚拟患者")).toBeNull();
  });
});


it("hides the repeated project heading in embedded management while keeping project actions and names", async () => {
  mocks.projects = [{ id: "default", name: "我的项目" }];
  render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser hideHeading /></MemoryRouter>);
  expect(screen.getByRole("heading", { name: "项目" })).toHaveClass("sr-only");
  expect(screen.getByRole("button", { name: "搜索对话" })).toBeVisible();
  expect(screen.getByRole("button", { name: "新建项目" })).toBeVisible();
  expect(await screen.findByText("我的项目")).toBeVisible();
});


it("keeps logo project conversations collapsed until explicitly expanded even for the current saved project", async () => {
  window.localStorage.setItem("ai4s.sidebar.projectGroups", JSON.stringify({ default: true, paper1: true }));
  mocks.runs.default = [run({ id: "logo-run", question: "Only after expansion" })];
  render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser hideHeading initiallyCollapsed /></MemoryRouter>);
  const current = await screen.findByRole("button", { name: /^我的研究\s*（当前项目）$/ });
  expect(current).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Paper 1" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("Only after expansion")).not.toBeInTheDocument();
  await userEvent.click(current);
  expect(current).toHaveAttribute("aria-expanded", "true");
  expect(await screen.findByText("Only after expansion")).toBeVisible();
});


it.each([false, true])("omits only the canonical default project in logo groups (custom same-name project: %s)", async custom => {
  mocks.projects = [{ id: "default", name: "我的项目" }, ...(custom ? [{ id: "custom", name: "我的项目" }] : [])];
  render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser hideHeading initiallyCollapsed excludeDefault /></MemoryRouter>);
  await waitFor(() => expect(useProjectStore.getState().projects.length).toBe(custom ? 2 : 1));
  expect(screen.queryByRole("button", { name: /^我的项目\s*（当前项目）$/ })).not.toBeInTheDocument();
  if (custom) expect(screen.getByRole("button", { name: "我的项目" })).toHaveAttribute("aria-expanded", "false");
  else expect(await screen.findByText("暂无项目")).toBeVisible();
  expect(screen.getByRole("button", { name: "新建项目" })).toBeVisible();
  expect(useProjectStore.getState().projects.find(project => project.id === "default")?.name).toBe("我的项目");
  expect(mocks.renameWebProject).not.toHaveBeenCalled();
});


it("keeps project creation while unified logo search replaces its local search", async () => {
  render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser hideHeading initiallyCollapsed excludeDefault hideSearch /></MemoryRouter>);
  expect(screen.queryByRole("button", { name: "搜索对话" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "新建项目" }));
  expect(await screen.findByRole("textbox", { name: "新项目名" })).toBeVisible();
});

it.each([0, 1, 5, 6, 10, 11])("bounds the logo project list with %i projects", async count => {
  mocks.projects = [{ id: "default", name: "Default" }, ...Array.from({ length: count }, (_, index) => ({ id: `project-${index}`, name: `Project ${index}` }))];
  render(<MemoryRouter initialEntries={["/app/chat"]}><ProjectBrowser hideHeading initiallyCollapsed excludeDefault hideSearch limitProjects /></MemoryRouter>);
  await waitFor(() => expect(useProjectStore.getState().projects).toHaveLength(count + 1));
  const rows = () => screen.queryAllByRole("button", { name: /^Project \d+$/ });
  expect(rows()).toHaveLength(Math.min(count, 5));
  if (count <= 5) {
    expect(screen.queryByRole("button", { name: "全部展开" })).not.toBeInTheDocument();
    return;
  }
  const expand = screen.getByRole("button", { name: "全部展开" });
  expect(expand).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(expand);
  expect(rows()).toHaveLength(count);
  const list = screen.getByRole("list", { name: "项目列表" });
  expect(list).toHaveClass("overflow-y-auto");
  expect(list.style.maxHeight).toContain("var(--height-control)");
  const collapse = screen.getByRole("button", { name: "收起项目" });
  expect(collapse).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(collapse);
  expect(rows()).toHaveLength(5);
  expect(screen.getByRole("button", { name: "全部展开" })).toHaveFocus();
});
