import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./AppShell";

const NativeRequest = globalThis.Request;

class SignalCompatibleRequest extends NativeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, init ? { ...init, signal: undefined } : init);
  }
}

const mocks = vi.hoisted(() => {
  const clearProjects = vi.fn();
  const fetchWebMe = vi.fn();
  const useProjectStore = Object.assign(vi.fn(), {
    getState: vi.fn(() => ({ clear: clearProjects })),
  });
  const useUiStore = Object.assign(
    vi.fn(() => ({
      sidebarCollapsed: false,
      setSidebarCollapsed: vi.fn(),
    })),
    { getState: vi.fn(() => ({ toggleSidebar: vi.fn() })) },
  );
  return { clearProjects, fetchWebMe, useProjectStore, useUiStore };
});

vi.mock("@/lib/projects", () => ({ useProjectStore: mocks.useProjectStore }));
vi.mock("@/lib/store", () => ({ useUiStore: mocks.useUiStore }));
vi.mock("@/lib/apiClient", () => ({
  fetchWebMe: mocks.fetchWebMe,
  getWebProjectId: () => "default",
  listWebAgentRuns: vi.fn(),
  listWebProjects: vi.fn(),
  WEB_SESSION_ENDED_EVENT: "open-science:web-session-ended",
  WEB_SESSION_STARTED_EVENT: "open-science:web-session-started",
}));
// The conversation surface the shell now hosts above the router has its own
// tests (RuntimeUiFrame.test.tsx); this file is about the authentication gate.
vi.mock("@/app/layout/SessionFrameHost", () => ({ SessionFrameHost: () => <div>Resident frame</div> }));
vi.mock("@/components/sidebar/Sidebar", () => ({ Sidebar: () => <aside>Sidebar</aside> }));
vi.mock("@/components/command-palette/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("@/components/ui/Toaster", () => ({ Toaster: () => null }));
// The login-time connector prompt has its own test; here it is a slot.

function LoginProbe() {
  const location = useLocation();
  return <main>账号密码登录<output aria-label="登录页地址">{location.pathname}{location.search}</output></main>;
}

function renderRoute(path = "/app/chat") {
  const router = createMemoryRouter(
    [
      { path: "/login", element: <LoginProbe /> },
      {
        path: "/app",
        element: <AppShell />,
        children: [
          { path: "chat", element: <main>Chat workspace</main> },
          { path: "settings", element: <h1>账户</h1> },
          { path: "frontier/items/:itemId", element: <div data-page-scroll="">动态详情</div> },
          { path: "autopilot", element: <aside aria-label="定时任务列表">Task context</aside> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("AppShell hosted authentication gate", () => {
  beforeAll(() => {
    vi.stubGlobal("Request", SignalCompatibleRequest);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useUiStore.mockReturnValue({ sidebarCollapsed: false, setSidebarCollapsed: vi.fn() });
  });

  it("redirects an unauthenticated browser to the standalone login page", async () => {
    mocks.fetchWebMe.mockResolvedValue(null);
    renderRoute();

    expect(screen.getByLabelText("正在检查登录状态")).toBeInTheDocument();
    expect(await screen.findByText("账号密码登录")).toBeInTheDocument();
  });

  // Design reference §16.3: from a deep link to the login page, and back to it after the sign-in.
  it("sends a browser without a session to the login page with the address it asked for", async () => {
    mocks.fetchWebMe.mockResolvedValue(null);
    renderRoute("/app/chat?run=run_1#CLM-001");
    expect(await screen.findByText("账号密码登录")).toBeInTheDocument();
    const address = screen.getByLabelText("登录页地址").textContent ?? "";
    expect(address).toBe("/login?next=%2Fapp%2Fchat%3Frun%3Drun_1%23CLM-001");
    expect(new URLSearchParams(address.split("?")[1]).get("next")).toBe("/app/chat?run=run_1#CLM-001");
  });

  it("brings a session that ended in the middle of the work back to the page it was on", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    renderRoute("/app/settings?tab=account");
    expect(await screen.findByRole("heading", { name: "账户" })).toBeInTheDocument();
    fireEvent(window, new CustomEvent("open-science:web-session-ended", { detail: { deliberate: false } }));
    expect(await screen.findByText("账号密码登录")).toBeInTheDocument();
    expect(screen.getByLabelText("登录页地址")).toHaveTextContent("/login?next=%2Fapp%2Fsettings%3Ftab%3Daccount");
  });

  it("does not ask to come back to the page a person left by signing out", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    renderRoute("/app/settings");
    expect(await screen.findByRole("heading", { name: "账户" })).toBeInTheDocument();
    fireEvent(window, new CustomEvent("open-science:web-session-ended", { detail: { deliberate: true } }));
    expect(await screen.findByText("账号密码登录")).toBeInTheDocument();
    expect(screen.getByLabelText("登录页地址")).toHaveTextContent(/^\/login$/);
  });

  it("renders the workbench once the account answers", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    renderRoute();

    expect(await screen.findByText("Chat workspace")).toBeInTheDocument();
  });

  it("scopes the frontier canvas to its detail routes and removes it on leaving", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    const router = renderRoute("/app/frontier/items/item-1");
    expect((await screen.findByText("动态详情")).closest("[data-frontier-route]")).toBeInTheDocument();
    await act(async () => { await router.navigate("/app/settings"); });
    expect((await screen.findByRole("heading", { name: "账户" })).closest("[data-frontier-route]")).toBeNull();
  });

  // R19 live walk: `scrollIntoView` on a block near the end of a GEO page moved the whole shell — sidebar, header and band — up by
  // the rest of the distance. A page's table caption (`sr-only`, absolute) below the fold lengthens a root that is only `hidden`,
  // and a hidden root can still be scrolled by code. The shell is never a scroller: `clip` after `hidden` (the fallback).
  it("is never a scroll container itself: clip, with hidden before it where clip is unknown", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    renderRoute();
    await screen.findByText("Chat workspace");
    const shell = document.getElementById("main")?.parentElement;
    expect(shell).toHaveClass("h-dvh", "overflow-hidden", "overflow-clip");
    expect(shell?.className.indexOf("overflow-hidden")).toBeLessThan(shell?.className.indexOf("overflow-clip") ?? -1);
  });
  // 2026-10-07 audit (live A01): the rebuilt 定时任务 page kept the old own-shell hack and dropped the global sidebar, the expand
  // button and Ctrl+B — a dead end with no way to any other page. It is an ordinary page of the workbench.
  it.each(["/app/autopilot", "/app/autopilot/"])("keeps the workbench sidebar and its toggle on %s, as on every other page", async (path) => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    const router = renderRoute(path);
    expect(await screen.findByLabelText("定时任务列表")).toBeInTheDocument();
    expect(screen.getByText("Sidebar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭侧边栏" })).toBeInTheDocument();
    await router.navigate("/app/chat");
    expect(await screen.findByText("Sidebar")).toBeInTheDocument();
  });

  it("keeps category navigation on 定时任务 without a desktop expand button", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    mocks.useUiStore.mockReturnValue({ sidebarCollapsed: true, setSidebarCollapsed: vi.fn() });
    renderRoute("/app/autopilot");
    expect(await screen.findByLabelText("定时任务列表")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "导航分类" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "定时任务" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("button", { name: "展开侧边栏" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "关闭侧边栏" })).not.toBeInTheDocument();
  });

  // Spec §10.3, appendix E #3: the first thing Tab reaches is a way past the
  // sidebar, and it lands focus on the page's main region.
  it("opens with a skip link that moves focus to the main region", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    renderRoute("/app/settings");
    await screen.findByRole("heading", { name: "账户" });

    const skip = screen.getByRole("link", { name: "跳到主要内容" });
    expect(skip).toHaveClass("sr-only", "focus:not-sr-only", "focus:z-skip");
    // The first focusable element in the shell.
    const focusable = document.querySelectorAll("a[href], button, [tabindex]:not([tabindex='-1'])");
    expect(focusable[0]).toBe(skip);
    fireEvent.click(skip);
    expect(document.getElementById("main")).toHaveFocus();
    expect(screen.getByText("Sidebar")).toBeInTheDocument();
  });

  // Audit F-G6: the EviMed Vue shell mounts a Science page with ?embed=1 and
  // draws its own sidebar around it.
  it("renders only the content area when embedded, and keeps it that way after a link drops the query", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    const router = renderRoute("/app/settings?embed=1");
    expect(await screen.findByRole("heading", { name: "账户" })).toBeInTheDocument();
    expect(screen.queryByText("Sidebar")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "跳到主要内容" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "展开侧边栏" })).not.toBeInTheDocument();

    await router.navigate("/app/chat");
    expect(await screen.findByText("Chat workspace")).toBeInTheDocument();
    expect(screen.queryByText("Sidebar")).not.toBeInTheDocument();
  });

  it("is an ordinary shell with embed=0 or no flag", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    renderRoute("/app/settings?embed=0");
    expect(await screen.findByRole("heading", { name: "账户" })).toBeInTheDocument();
    expect(screen.getByText("Sidebar")).toBeInTheDocument();
  });

  // Logging out has to drop the previous account's projects from this tab.
  // Leaving them behind is how the next person to log in on a shared machine
  // sees a project list that is not theirs.
  it("clears the account's projects and returns to login when the session ends", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
    renderRoute();
    expect(await screen.findByText("Chat workspace")).toBeInTheDocument();

    fireEvent(window, new Event("open-science:web-session-ended"));

    expect(await screen.findByText("账号密码登录")).toBeInTheDocument();
    await waitFor(() => expect(mocks.clearProjects).toHaveBeenCalledTimes(1));
  });


it("unmounts private content for consecutive external account changes and ignores a late identity", async () => {
  vi.clearAllMocks();
  let resolveFirst: (value: unknown) => void = () => {};
  let resolveSecond: (value: unknown) => void = () => {};
  const recheck = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve; }));
  // The shell and the rail both read the current account. Only an external account change starts a silent recheck.
  mocks.fetchWebMe.mockImplementation(options => options?.silentUnauthorized
    ? recheck(options)
    : Promise.resolve({ user: { id: "a", name: "A" } }));
  renderRoute();
  expect(await screen.findByText("Chat workspace")).toBeInTheDocument();
  const oldFrame = screen.getByText("Resident frame");
  expect(oldFrame).toBeInTheDocument();
  fireEvent(window, new StorageEvent("storage", { key: "open-science:web-session-sync", newValue: "first" }));
  expect(screen.queryByText("Chat workspace")).toBeNull();
  expect(screen.queryByText("Sidebar")).toBeNull();
  expect(screen.queryByText("Resident frame")).toBeNull();
  fireEvent(window, new StorageEvent("storage", { key: "open-science:web-session-sync", newValue: "second" }));
  resolveFirst({ user: { id: "old", name: "Old" } });
  await Promise.resolve();
  expect(screen.queryByText("Chat workspace")).toBeNull();
  resolveSecond({ user: { id: "b", name: "B" } });
  expect(await screen.findByText("Chat workspace")).toBeInTheDocument();
  expect(screen.getByText("Resident frame")).toBeInTheDocument();
  expect(screen.getByText("Resident frame")).not.toBe(oldFrame);
  expect(mocks.clearProjects).toHaveBeenCalledTimes(2);
  const options = { projectId: "default", silentUnauthorized: true };
  expect(recheck.mock.calls).toEqual([[options], [options]]);
});


it("ends an external logout without a network recheck or rebroadcast", async () => {
  vi.clearAllMocks();
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "a", name: "A" } });
  renderRoute(); await screen.findByText("Chat workspace");
  mocks.fetchWebMe.mockClear();
  const writes = vi.spyOn(Storage.prototype, "setItem");
  fireEvent(window, new StorageEvent("storage", { key: "open-science:web-session-sync", newValue: JSON.stringify({ kind: "ended", nonce: "other-tab" }) }));
  expect(await screen.findByText("账号密码登录")).toBeInTheDocument();
  expect(mocks.fetchWebMe).not.toHaveBeenCalled();
  expect(writes.mock.calls.filter(([key]) => key === "open-science:web-session-sync")).toHaveLength(0);
  writes.mockRestore();
});

});
