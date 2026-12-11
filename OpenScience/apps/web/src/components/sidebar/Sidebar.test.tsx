import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";

const mocks = vi.hoisted(() => ({
  finishedToasts: vi.fn(),
  fetchInboxUnreadCount: vi.fn(),
  fetchWebConnectors: vi.fn(),
  fetchWebMe: vi.fn(),
  listGeoProjects: vi.fn(),
}));

vi.mock("@/lib/geoClient", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/geoClient")>();
  return { ...original, listGeoProjects: mocks.listGeoProjects };
});

vi.mock("@/lib/apiClient", () => ({
  fetchWebConnectors: mocks.fetchWebConnectors,
  fetchWebMe: mocks.fetchWebMe,
  getWebProjectId: () => "default",
}));

// The toast for a finished computation rides the inbox's signal; its own behaviour is held by `useVcrFinishedToasts.test.tsx`.
vi.mock("@/components/vcr/useVcrFinishedToasts", () => ({ useVcrFinishedToasts: mocks.finishedToasts }));

vi.mock("@/lib/inboxClient", () => ({
  fetchInboxUnreadCount: mocks.fetchInboxUnreadCount,
  INBOX_CHANGED_EVENT: "evimed:inbox-changed",
}));

const store = vi.hoisted(() => ({
  collapsed: false,
  width: 260,
  setSidebarWidth: vi.fn(),
  toggleSidebar: vi.fn(),
}));

vi.mock("@/lib/store", () => ({
  SIDEBAR_MIN: 184,
  SIDEBAR_MAX: 340,
  useUiStore: () => ({
    sidebarCollapsed: store.collapsed,
    sidebarWidth: store.width,
    setSidebarCollapsed: vi.fn(),
    setSidebarWidth: store.setSidebarWidth,
    toggleSidebar: store.toggleSidebar,
  }),
}));

// The projects and their tasks read the store and the ledgers on mount and
// have their own tests (ProjectBrowser.test.tsx); here the section is a slot.
// The module the tab's project belongs to is the list's answer (`onCurrentModule`): here a test says it with `projectModule.current`.
const projectModule = vi.hoisted(() => ({ current: null as "geo" | "vcr" | null }));
vi.mock("@/components/sidebar/SidebarConversations", async () => {
  const { useEffect } = await import("react");
  return {
    SidebarConversations: ({ geo, vcr, onCurrentModule }: { geo?: boolean; vcr?: boolean; onCurrentModule?: (module: "geo" | "vcr" | null) => void }) => {
      useEffect(() => { onCurrentModule?.(projectModule.current); }, [onCurrentModule]);
      return <section aria-label="项目" data-testid="project-browser" data-geo={String(Boolean(geo))} data-vcr={String(Boolean(vcr))} />;
    },
  };
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}<span data-testid="intent">{JSON.stringify(location.state?.runtimeUiIntent)}</span><span data-testid="query">{location.search}</span></div>;
}

function renderSidebar(initialPath = "/app/chat") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <Sidebar />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  store.collapsed = false;
  store.width = 260;
  projectModule.current = null;
  mocks.fetchInboxUnreadCount.mockResolvedValue({ unreadTotal: 0, safetyUnread: 0 });
  mocks.fetchWebConnectors.mockResolvedValue([]);
  mocks.listGeoProjects.mockResolvedValue([]);
  // A control plane that says nothing about 前沿动态 has not got it.
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [] });
});

// 2026-10-07 audit B-02 and axe `region` (all 21 scans): the divider stood outside the landmark, and a collapsed sidebar —
// 0 wide, clipped — kept 46 links and buttons in the tab order, the second Tab stop of every page on a phone.
describe("Sidebar landmark and collapse", () => {
  it("shows the current desktop category and retains its module entry between switches", async () => {
    store.collapsed = true;
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, features: { frontier: true }, projects: [] });
    const view = (category: "workbench" | "knowledge" | "memory" | "account") => <MemoryRouter initialEntries={["/app/frontier"]}>
      <Sidebar category={category} presentation="flyout" previewOpen />
    </MemoryRouter>;
    const rendered = render(view("workbench"));
    const frontier = await screen.findByRole("link", { name: "前沿动态" });
    expect(screen.getByRole("complementary", { name: "侧栏" })).toHaveStyle({ width: `${store.width}px` });
    expect(screen.queryByRole("link", { name: "知识库" })).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "侧栏" })).not.toHaveAttribute("inert");
    rendered.rerender(view("knowledge"));
    expect(screen.getByRole("link", { name: "知识库" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "记忆胶囊" })).not.toBeInTheDocument();
    rendered.rerender(view("memory"));
    expect(screen.getByRole("link", { name: "记忆胶囊" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "知识库" })).not.toBeInTheDocument();
    expect(frontier).not.toBeVisible();
    expect(frontier).toBeInTheDocument();
    rendered.rerender(view("account"));
    expect(screen.getByRole("link", { name: "设置" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "技能与插件" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "知识库" })).not.toBeInTheDocument();
    rendered.rerender(view("workbench"));
    expect(screen.getByRole("link", { name: "前沿动态" })).toBe(frontier);
    expect(frontier).not.toHaveAttribute("aria-expanded");
  });

  it("is one landmark that holds everything of the sidebar, the divider too", async () => {
    renderSidebar();
    const landmark = await screen.findByRole("complementary", { name: "侧栏" });
    expect(within(landmark).getByRole("navigation", { name: "工作台" })).toBeInTheDocument();
    expect(within(landmark).getByTestId("project-browser")).toBeInTheDocument();
    expect(within(landmark).getByRole("separator", { name: "调整侧边栏宽度" })).toBeInTheDocument();
    expect(within(landmark).getByRole("link", { name: "设置" })).toBeInTheDocument();
    // Nothing of it is a sibling of the landmark.
    expect(landmark.parentElement?.querySelector("[role='separator']")?.closest("aside")).toBe(landmark);
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
  });

  it("keeps the account row at least 1 rem above the window's bottom, or the device's safe area (R13 V-12)", async () => {
    renderSidebar();
    const landmark = await screen.findByRole("complementary", { name: "侧栏" });
    const row = within(landmark).getByRole("link", { name: "设置" }).parentElement!.parentElement!;
    expect(row).toHaveClass("pb-[max(1rem,env(safe-area-inset-bottom))]");
  });

  it("is live while open", async () => {
    renderSidebar();
    expect(await screen.findByRole("complementary", { name: "侧栏" })).not.toHaveAttribute("inert");
    expect(screen.getByRole("separator", { name: "调整侧边栏宽度" })).toHaveAttribute("tabindex", "0");
  });

  it("is inert while collapsed, so none of its links and buttons is a stop in the tab order or in the reading order", async () => {
    store.collapsed = true;
    const { container } = renderSidebar();
    const landmark = container.querySelector("aside[data-sidebar]") as HTMLElement;
    expect(landmark).toHaveAttribute("inert");
    expect(landmark).toHaveStyle({ width: "0px" });
    // The splitter is inside the inert landmark and out of the tab order.
    expect(landmark.querySelector("[role='separator']")).toHaveAttribute("tabindex", "-1");
    expect(landmark.querySelectorAll("a[href], button").length).toBeGreaterThan(5);
  });

  it("stays live while a drag is in flight, because the drag may open it again", async () => {
    store.collapsed = true;
    const { container } = renderSidebar();
    const landmark = container.querySelector("aside[data-sidebar]") as HTMLElement;
    expect(landmark).toHaveAttribute("inert");
    const divider = landmark.querySelector("[role='separator']") as HTMLElement;
    divider.setPointerCapture = vi.fn();
    fireEvent.pointerDown(divider, { pointerId: 1 });
    expect(landmark).not.toHaveAttribute("inert");
    fireEvent.pointerUp(divider, { pointerId: 1 });
    expect(landmark).toHaveAttribute("inert");
  });
});

describe("Sidebar navigation", () => {
  it("opens medical search only when the deployment offers it", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, features: { evimedSearch: true }, projects: [] });
    renderSidebar("/app/search/literature");
    const entry = await screen.findByRole("link", { name: "医学检索" });
    expect(entry).toHaveAttribute("href", "/app/search");
    await userEvent.click(entry);
    expect(screen.getByTestId("location")).toHaveTextContent("/app/search");
  });

  it("does not offer medical search on deployments without its account service", async () => {
    renderSidebar();
    await screen.findByRole("link", { name: "设置" });
    expect(screen.queryByRole("link", { name: "医学检索" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "证据专区" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "我的收藏" })).not.toBeInTheDocument();
  });

  it("keeps the collections view under Knowledge Base without adding a standalone destination", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, features: { evimedSearch: true }, projects: [] });
    renderSidebar("/app/files?view=collections&category=literature&page=2&detail=sealed-record");
    await screen.findByRole("link", { name: "医学检索" });
    const entry = screen.getByRole("link", { name: "知识库" });
    expect(entry).toHaveAttribute("href", "/app/files");
    expect(entry).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("navigation", { name: "工作台" })).toContainElement(entry);
    expect(screen.queryByRole("link", { name: "我的收藏" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "个人" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "医学检索" }));
    expect(entry).not.toHaveAttribute("aria-current");
    await userEvent.click(entry);
    expect(screen.getByTestId("location")).toHaveTextContent("/app/files");
  });

  it("keeps legacy source URLs without adding a separate sidebar destination", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, features: { evimedSearch: true }, projects: [] });
    renderSidebar("/app/evidence-zone?zone=provider-zone");
    await screen.findByRole("link", { name: "医学检索" });
    expect(screen.queryByRole("link", { name: "证据专区" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "医学检索" })).not.toHaveAttribute("aria-current");
  });

  it.each([
    "/app/frontier?view=all&province=JS&specialty=oncology",
    "/app/frontier?view=zones",
    "/app/frontier?view=zones&scope=factory",
    "/app/frontier/zones/topic-1?tab=cards",
    "/app/evidence-zone?zone=source-1",
    "/app/frontier/items/story-one?from=selected",
  ])("links directly to the Frontier feed from %s and leaves filtering to the page", async path => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, features: { frontier: true }, projects: [] });
    renderSidebar(path);
    const workbench = screen.getByRole("navigation", { name: "工作台" });
    const entry = await within(workbench).findByRole("link", { name: "前沿动态" });
    expect(entry).toHaveAttribute("aria-current", "page");
    expect(entry).toHaveAttribute("href", "/app/frontier");
    expect(entry).not.toHaveAttribute("aria-expanded");
    expect(entry).not.toHaveAttribute("aria-controls");
    expect(within(workbench).queryByRole("navigation", { name: "前沿动态视图" })).not.toBeInTheDocument();
    expect(within(workbench).queryByRole("button", { name: /前沿动态菜单|分类筛选/ })).not.toBeInTheDocument();
    entry.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/app\/frontier$/);
    expect(screen.getByTestId("query")).toBeEmptyDOMElement();
  });

  it("uses the global entry for New Conversation and the brand", async () => {
    renderSidebar();
    expect(screen.getByRole("link", { name: "新对话" })).toHaveAttribute("href", "/app/home");
    expect(screen.getByRole("link", { name: "EviMed Science 首页" })).toHaveAttribute("href", "/app/home");
    await userEvent.click(screen.getByRole("link", { name: "新对话" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/app/home");
    expect(screen.getByTestId("intent")).toBeEmptyDOMElement();
  });

  // Five rows and one footer row. Ten rows with no grouping described the
  // implementation's modules, not the researcher's work (2026-09-15 walk, C8),
  // and three of them were views of one body of material.
  it("lists the workbench destinations in order and navigates to each", async () => {
    renderSidebar();

    const order = ["新对话", "主动科研", "知识库", "记忆胶囊", "定时任务"];
    const buttons = order.map((label) => screen.getByRole("link", { name: label }));
    for (let i = 1; i < buttons.length; i += 1) {
      expect(
        buttons[i - 1].compareDocumentPosition(buttons[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }

    await userEvent.click(screen.getByRole("link", { name: "知识库" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/app/files");

    await userEvent.click(screen.getByRole("link", { name: "设置" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/app/account");
  });
  // UX-nav-vocabulary: 「技能与插件」 is a workbench destination in the docked column as in the rail (it was the rail's only).
  it("offers 技能与插件 in the workbench, current on its pages", () => {
    renderSidebar("/app/extensions/installed");
    const link = within(screen.getByRole("navigation", { name: "工作台" })).getByRole("link", { name: "技能与插件" });
    expect(link).toHaveAttribute("href", "/app/extensions/installed");
    expect(link).toHaveAttribute("aria-current", "page");
  });

  it("keeps Frontier views and search categories on their pages", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { frontier: true, evimedSearch: true, memoryMap: true, knowledgePages: true } });
    const view = renderSidebar("/app/frontier?view=hot");
    await screen.findByRole("link", { name: "前沿动态" });
    expect(screen.queryByRole("navigation", { name: "前沿动态视图" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "医学检索类别" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "记忆胶囊的内容" })).not.toBeInTheDocument();
    view.unmount();
    renderSidebar("/app/search/drugs");
    expect(await screen.findByRole("link", { name: "医学检索" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("navigation", { name: "医学检索类别" })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "前沿动态视图" })).not.toBeInTheDocument();
  });

  it("shows the memory directory on its page and leaves knowledge views to the page header", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { memoryMap: true, knowledgePages: true } });
    const view = renderSidebar("/app/files");
    await screen.findByRole("link", { name: "知识库" });
    expect(screen.queryByRole("navigation", { name: "知识库的内容" })).not.toBeInTheDocument();
    view.unmount();
    renderSidebar("/app/memory/overview");
    const memory = await screen.findByRole("navigation", { name: "记忆胶囊的内容" });
    expect(within(memory).getByRole("link", { name: "总览" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps the VCR directory off other pages even when the last conversation was a study's", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true, geo: true, frontier: true } });
    projectModule.current = "vcr";
    const view = renderSidebar("/app/memory?tab=self");
    await screen.findByRole("link", { name: "虚拟临床研究" });
    expect(screen.queryByRole("navigation", { name: "虚拟临床研究工作区" })).not.toBeInTheDocument();
    view.unmount();
    renderSidebar("/app/chat/ses_1");
    expect(await screen.findByRole("navigation", { name: "虚拟临床研究工作区" })).toBeInTheDocument();
  });

  // 运维 left 设置 for a page of its own (R19): the footer holds its entry for an operator, beside the gear, and for nobody else.
  it("holds an entry to 运维 in the footer for an operator account only", async () => {
    renderSidebar();
    await screen.findByRole("link", { name: "设置" });
    await waitFor(() => expect(mocks.fetchWebMe).toHaveBeenCalled());
    expect(screen.queryByRole("link", { name: "运维" })).not.toBeInTheDocument();
    cleanup();
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, operator: true, project: { id: "default", name: "我的研究" }, projects: [] });
    renderSidebar();
    const link = await screen.findByRole("link", { name: "运维" });
    expect(link).toHaveAttribute("href", "/app/ops");
    expect(link.parentElement).toBe(screen.getByRole("link", { name: "设置" }).parentElement);
  });

  // 「前沿动态」 is a row only where `/api/me` offers it to this account; a
  // row that led to 「还没有开放」 would be a destination that is not one.
  it("has no 前沿动态 row unless the account is offered the module", async () => {
    renderSidebar();
    await screen.findByRole("link", { name: "设置" });
    await waitFor(() => expect(mocks.fetchWebMe).toHaveBeenCalled());
    expect(screen.queryByRole("link", { name: "前沿动态" })).not.toBeInTheDocument();
  });

  it("puts 前沿动态 right after 新对话 when the account is offered it", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { frontier: true } });
    renderSidebar();
    const row = await screen.findByRole("link", { name: "前沿动态" });
    expect(row).toHaveAttribute("href", "/app/frontier");
    const rows = screen.getAllByRole("link").filter(link => link.getAttribute("aria-label") !== "EviMed Science 首页").map((link) => link.textContent);
    expect(rows.indexOf("前沿动态")).toBe(rows.indexOf("新对话") + 1);
    await userEvent.click(row);
    expect(screen.getByTestId("location")).toHaveTextContent("/app/frontier");
    expect(row).toHaveAttribute("aria-current", "page");
  });

  // 「循证 GEO」 is a row below 「科研工具」 and 「主动科研」, and only where `/api/me`
  // offers the module to this account (`features.geo`).
  it("has no 循证 GEO row unless the account is offered the module", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { frontier: true, geo: false } });
    renderSidebar();
    await screen.findByRole("link", { name: "前沿动态" });
    expect(screen.queryByRole("link", { name: "循证 GEO" })).not.toBeInTheDocument();
  });

  it("puts 主动科研 below 前沿动态 and 循证 GEO below it when the account is offered it", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { frontier: true, geo: true } });
    renderSidebar();
    const row = await screen.findByRole("link", { name: "循证 GEO" });
    expect(row).toHaveAttribute("href", "/app/geo");
    await screen.findByRole("link", { name: "前沿动态" });
    const rows = screen.getAllByRole("link").filter(link => link.getAttribute("aria-label") !== "EviMed Science 首页").map((link) => link.textContent);
    expect(rows.slice(0, 9)).toEqual(["新对话", "前沿动态", "证据卡片", "技能与插件", "主动科研", "循证 GEO", "知识库", "记忆胶囊", "定时任务"]);
    await userEvent.click(row);
    expect(screen.getByTestId("location")).toHaveTextContent("/app/geo");
    expect(row).toHaveAttribute("aria-current", "page");
  });

  // 「虚拟临床研究」 sits between 「主动科研」 and 「循证 GEO」, and only where
  // `/api/me` offers it (`features.vcr`).
  it("has no 虚拟临床研究 row unless the account is offered the module", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { geo: true } });
    renderSidebar();
    await screen.findByRole("link", { name: "循证 GEO" });
    expect(screen.queryByRole("link", { name: "虚拟临床研究" })).not.toBeInTheDocument();
  });

  it("puts 虚拟临床研究 between 主动科研 and 循证 GEO when the account is offered both", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { frontier: true, vcr: true, geo: true } });
    renderSidebar();
    const row = await screen.findByRole("link", { name: "虚拟临床研究" });
    expect(row).toHaveAttribute("href", "/app/virtual-research");
    const rows = screen.getAllByRole("link").filter(link => link.getAttribute("aria-label") !== "EviMed Science 首页").map((link) => link.textContent);
    expect(rows.slice(0, 10)).toEqual(["新对话", "前沿动态", "证据卡片", "技能与插件", "主动科研", "虚拟临床研究", "循证 GEO", "知识库", "记忆胶囊", "定时任务"]);
    await userEvent.click(row);
    expect(screen.getByTestId("location")).toHaveTextContent("/app/virtual-research");
    expect(row).toHaveAttribute("aria-current", "page");
  });

  // A conversation is `/app/chat/:sessionId` in whatever project it is in; the destination marked current follows the project's module.
  it("marks 虚拟临床研究, not 新对话, in a conversation of a study — a draft study too", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true, geo: true } });
    projectModule.current = "vcr";
    renderSidebar("/app/chat/ses_1");
    const row = await screen.findByRole("link", { name: "虚拟临床研究" });
    await waitFor(() => expect(row).toHaveAttribute("aria-current", "page"));
    expect(screen.getByRole("link", { name: "新对话" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "循证 GEO" })).not.toHaveAttribute("aria-current");
  });

  it("marks 循证 GEO in a conversation of a GEO project", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true, geo: true } });
    projectModule.current = "geo";
    renderSidebar("/app/chat/ses_2");
    const row = await screen.findByRole("link", { name: "循证 GEO" });
    await waitFor(() => expect(row).toHaveAttribute("aria-current", "page"));
    expect(screen.getByRole("link", { name: "新对话" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "虚拟临床研究" })).not.toHaveAttribute("aria-current");
  });

  it("keeps 新对话 current in a conversation of an ordinary project, and on the blank conversation", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true, geo: true } });
    renderSidebar("/app/chat/ses_3");
    await screen.findByRole("link", { name: "虚拟临床研究" });
    expect(screen.getByRole("link", { name: "新对话" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "虚拟临床研究" })).not.toHaveAttribute("aria-current");
  });

  it("shows the GEO work areas inside the existing sidebar on a GEO project", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true, geo: true } });
    projectModule.current = "vcr";
    renderSidebar("/app/geo/geo_1/visibility");
    const nav = await screen.findByRole("navigation", { name: "循证 GEO 工作区" });
    expect(within(nav).getByRole("link", { name: "AI 表现" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "项目工作" })).toHaveAttribute("href", "/app/geo/geo_1");
    expect(within(nav).getByRole("link", { name: "内容与发布" })).toHaveAttribute("href", "/app/geo/geo_1/actions");
    expect(within(nav).getByRole("link", { name: "产品与资料" })).toHaveAttribute("href", "/app/geo/geo_1/evidence");
    expect(within(nav).queryByRole("link", { name: "返回平台" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "新对话" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "循证 GEO" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps the current project's scope and session in work-area links", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { geo: true } });
    renderSidebar("/app/geo/geo_1/accuracy?engines=kimi&session=ses_1");
    const nav = await screen.findByRole("navigation", { name: "循证 GEO 工作区" });
    const link = within(nav).getByRole("link", { name: "AI 表现" });
    const target = new URL(link.getAttribute("href")!, "https://example.invalid");
    expect(target.pathname).toBe("/app/geo/geo_1/visibility");
    expect(target.searchParams.get("engines")).toBe("kimi");
    expect(target.searchParams.get("session")).toBe("ses_1");
  });

  // One board offered and the other not: the one that is there keeps its place
  // under 主动科研 rather than inheriting the missing one's.
  it("puts 虚拟临床研究 under 主动科研 with no 循证 GEO beside it", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true } });
    renderSidebar();
    await screen.findByRole("link", { name: "虚拟临床研究" });
    const rows = screen.getAllByRole("link").filter(link => link.getAttribute("aria-label") !== "EviMed Science 首页").map((link) => link.textContent);
    expect(rows.slice(0, 8)).toEqual(["新对话", "证据卡片", "技能与插件", "主动科研", "虚拟临床研究", "知识库", "记忆胶囊", "定时任务"]);
    expect(screen.queryByRole("link", { name: "循证 GEO" })).not.toBeInTheDocument();
  });

  it("puts 循证 GEO below 主动科研 without the frontier feed too", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { geo: true } });
    renderSidebar();
    await screen.findByRole("link", { name: "循证 GEO" });
    const rows = screen.getAllByRole("link").filter(link => link.getAttribute("aria-label") !== "EviMed Science 首页").map((link) => link.textContent);
    expect(rows.slice(0, 8)).toEqual(["新对话", "证据卡片", "技能与插件", "主动科研", "循证 GEO", "知识库", "记忆胶囊", "定时任务"]);
  });

  // The people icon on a study in 「最近」: the project list is told which
  // modules are offered, and reads a module's own list only for one that is.
  it("tells the project list which of the two modules are offered", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true } });
    renderSidebar();
    await screen.findByRole("link", { name: "虚拟临床研究" });
    await waitFor(() => expect(screen.getByTestId("project-browser")).toHaveAttribute("data-vcr", "true"));
    expect(screen.getByTestId("project-browser")).toHaveAttribute("data-geo", "false");
  });

  it("watches for a finished computation only where the module is offered", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { vcr: true } });
    renderSidebar();
    await screen.findByRole("link", { name: "虚拟临床研究" });
    await waitFor(() => expect(mocks.finishedToasts).toHaveBeenLastCalledWith(true));
  });

  it("does not watch for one where it is not", async () => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default", name: "我的研究" }, projects: [], features: { geo: true } });
    renderSidebar();
    await screen.findByRole("link", { name: "循证 GEO" });
    expect(mocks.finishedToasts).not.toHaveBeenCalledWith(true);
  });

  it("keeps the row out when /api/me cannot be read", async () => {
    mocks.fetchWebMe.mockRejectedValue(new Error("offline"));
    renderSidebar();
    await waitFor(() => expect(mocks.fetchWebMe).toHaveBeenCalled());
    expect(screen.queryByRole("link", { name: "前沿动态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "虚拟临床研究" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "循证 GEO" })).not.toBeInTheDocument();
  });

  // The footer is who is signed in and a gear (2026-09-23 plan §5.2). The
  // count of data sources without a credential is a fact about the
  // deployment, not the reader's work, and no longer rides on it.
  it("ends with the account's name and a gear to 设置, and no data-source count", async () => {
    mocks.fetchWebConnectors.mockResolvedValue([
      { id: "opengwas", needsAttention: true },
      { id: "core", needsAttention: true },
    ]);
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "cdss-access" }, project: { id: "default", name: "我的研究" }, projects: [] });
    renderSidebar();
    expect(await screen.findByText("cdss-access")).toBeInTheDocument();
    const gear = screen.getByRole("link", { name: "设置" });
    expect(gear).toHaveAttribute("href", "/app/account");
    expect(screen.queryByText(/数据源没有可用凭据/)).not.toBeInTheDocument();
  });

  // The rows that used to be here and are now tabs of one of the six. The
  // inbox is not in this list: it is still reachable, as a footer utility.
  it("no longer offers a row for a view of another destination", async () => {
    renderSidebar();
    for (const gone of ["资料整理", "科研笔记本", "科研记忆", "记忆胶囊", "能力模板", "设置", "账户与额度", "运行记录"]) {
      expect(screen.queryByRole("button", { name: gone })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole("link", { name: "账户与设置" })).not.toBeInTheDocument();
    // Let the bell and the account's feature answer land inside the test.
    await waitFor(() => expect(mocks.fetchInboxUnreadCount).toHaveBeenCalled());
    await waitFor(() => expect(mocks.fetchWebMe).toHaveBeenCalled());
    await screen.findByRole("link", { name: "设置" });
  });

  // The kernel's column, top to bottom: brand, the destinations, the
  // workspace list filling the rest, the account at the foot. The project
  // dropdown that sat under the wordmark is gone — every project is a group in
  // the list now — and so is the 「最近任务」 list of the current one only.
  it("puts the projects between the destinations and the account row, and no project dropdown above them", async () => {
    renderSidebar();
    const lastRow = screen.getByRole("link", { name: "定时任务" });
    const projects = screen.getByRole("region", { name: "项目" });
    const account = await screen.findByRole("link", { name: "设置" });
    expect(lastRow.compareDocumentPosition(projects) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(projects.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^当前项目：/ })).not.toBeInTheDocument();
    expect(screen.queryByText("最近任务")).not.toBeInTheDocument();
  });

  it("keeps the brand above navigation and the inbox with account utilities", async () => {
    mocks.fetchInboxUnreadCount.mockResolvedValue({ unreadTotal: 2, safetyUnread: 0 });
    renderSidebar();
    expect(screen.getByRole("img", { name: "EviMed Science" })).toBeInTheDocument();
    const brand = screen.getByRole("link", { name: "EviMed Science 首页" });
    const navigation = screen.getByRole("navigation", { name: "工作台" });
    expect(brand.compareDocumentPosition(navigation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The inbox shares the account menu and keeps the unread count in its name.
    const bell = await screen.findByRole("button", { name: "收件箱，2 条未读" });
    const settings = screen.getByRole("link", { name: "设置" });
    expect(bell.parentElement).toBe(settings.parentElement);
    expect(screen.getByRole("region", { name: "项目" }).compareDocumentPosition(bell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(bell);
    expect(screen.getByTestId("location")).toHaveTextContent("/app/inbox");
  });

  // The native link fills its continuous 36px row;
  // the brand header uses the smaller shared icon size while utilities stay 36px.
  it("draws destinations as continuous navigation rows and uses shared icon sizes", async () => {
    renderSidebar("/app/autopilot");
    const current = screen.getByRole("link", { name: "定时任务" });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current).toHaveClass("h-control", "w-full", "rounded-card", "text-ui", "bg-surface-2");
    const other = screen.getByRole("link", { name: "知识库" });
    expect(other).not.toHaveAttribute("aria-current");
    expect(other).toHaveClass("h-control", "hover:bg-surface-2");
    expect(other).not.toHaveClass("bg-surface");

    const bell = await screen.findByRole("button", { name: "收件箱" });
    const collapse = screen.getByRole("button", { name: "收起侧边栏" });
    expect(bell).toHaveClass("h-control", "w-full", "rounded-card");
    expect(collapse).toHaveClass("h-sm", "w-7", "rounded");
  });
});

describe("Sidebar chrome", () => {
  it.each([184, 232])("keeps the full brand and all account actions at %i px", async (width) => {
    store.width = width;
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "Researcher" }, operator: true, project: { id: "default", name: "我的研究" }, projects: [] });
    renderSidebar();
    const operations = await screen.findByRole("link", { name: "运维" });
    const brand = screen.getByRole("link", { name: "EviMed Science 首页" });
    expect(within(brand).getByText("EviMed Science")).toHaveClass("whitespace-nowrap", "text-ui");
    expect(brand.parentElement).toBe(screen.getByRole("button", { name: "收起侧边栏" }).parentElement);
    const utilities = operations.parentElement!;
    expect(within(utilities).getByRole("button", { name: "收件箱" })).toBeInTheDocument();
    expect(within(utilities).getByRole("link", { name: "设置" })).toBeInTheDocument();
    expect(within(utilities.parentElement!).getByText("Researcher").compareDocumentPosition(utilities) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // A width a mouse can set, a keyboard can (WAI-ARIA window splitter).
  it("resizes from the keyboard through a focusable separator", async () => {
    renderSidebar();
    const separator = await screen.findByRole("separator", { name: "调整侧边栏宽度" });
    expect(separator).toHaveAttribute("aria-valuenow", "260");
    expect(separator).toHaveAttribute("aria-valuemin", "184");
    expect(separator).toHaveAttribute("aria-valuemax", "340");
    separator.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(store.setSidebarWidth).toHaveBeenLastCalledWith(276);
    await userEvent.keyboard("{Home}");
    expect(store.setSidebarWidth).toHaveBeenLastCalledWith(184);
    await userEvent.keyboard("{Enter}");
    expect(store.toggleSidebar).toHaveBeenCalled();
  });

  it("has no quick-jump palette: the five destinations are the navigation", async () => {
    // Removed 2026-09-22 (「快速跳转有必要吗，就这几个板块」).
    renderSidebar();
    await screen.findByRole("link", { name: "主动科研" });
    expect(screen.queryByRole("button", { name: /快速跳转/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Ctrl K|⌘K/)).not.toBeInTheDocument();
  });
});

it("groups destinations without changing their order or dropping the tools that remain", () => {
  renderSidebar();
  const nav = screen.getByRole("navigation", { name: "工作台" });
  expect(within(nav).getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
    "工作台", "研究", "资料与记忆", "自动化",
  ]);
  const destinations = within(nav).getAllByRole("link").map((link) => link.getAttribute("href"));
  expect(destinations.indexOf("/app/active-research")).toBeLessThan(destinations.indexOf("/app/files"));
  expect(destinations.indexOf("/app/files")).toBeLessThan(destinations.indexOf("/app/autopilot"));
  expect(destinations.some((href) => href?.startsWith("/app/capabilities"))).toBe(false);
  expect(destinations).toContain("/app/extensions/installed");
});

// UX-nav-vocabulary: every row of the column is the vocabulary's destination under the vocabulary's name, and its group heading is the
// vocabulary's group.
it("names every row as the vocabulary does, groups it as the vocabulary does, and finds the rows it scans", async () => {
  const { DESTINATIONS, NAV_GROUPS } = await import("@/lib/navigationVocabulary");
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default" }, projects: [], features: { frontier: true, evimedSearch: true, vcr: true, geo: true } });
  renderSidebar();
  const nav = screen.getByRole("navigation", { name: "工作台" });
  await within(nav).findByRole("link", { name: "循证 GEO" });
  const links = within(nav).getAllByRole("link").filter((link) => !link.closest("[aria-label$='工作区']"));
  const grouped = DESTINATIONS.filter((entry) => entry.group);
  expect(links.length).toBe(grouped.length);
  for (const link of links) {
    const entry = DESTINATIONS.find((candidate) => candidate.to === link.getAttribute("href"));
    expect(entry, link.getAttribute("href") ?? "").toBeDefined();
    expect(link).toHaveAccessibleName(entry!.label);
  }
  expect(within(nav).getAllByRole("heading").map((heading) => heading.textContent)).toEqual(Object.values(NAV_GROUPS));
});

// UX-sidebar-off-vs-unread (E8 §23): an account whose features could not be read is told so, with a way to read again, and the rows come
// back once the read succeeds — never the silence of a module not offered.
it("says the entries could not be read, reads again on 重新读取入口, and shows the offered rows after", async () => {
  mocks.fetchWebMe.mockRejectedValue(new Error("offline"));
  renderSidebar();
  expect(await screen.findByText("部分入口暂时读不到")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "前沿动态" })).not.toBeInTheDocument();
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default" }, projects: [], features: { frontier: true } });
  await userEvent.click(screen.getByRole("button", { name: "重新读取入口" }));
  expect(await screen.findByRole("link", { name: "前沿动态" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("部分入口暂时读不到")).not.toBeInTheDocument());
});

it("says nothing when the account was read and the modules are simply not offered", async () => {
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default" }, projects: [], features: {} });
  renderSidebar();
  await screen.findByRole("link", { name: "主动科研" });
  await waitFor(() => expect(mocks.fetchWebMe).toHaveBeenCalled());
  expect(screen.queryByText("部分入口暂时读不到")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "前沿动态" })).not.toBeInTheDocument();
});

it("nests VCR directories in the existing sidebar only within the offered module", async () => {
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default" }, features: { vcr: true } });
  renderSidebar("/app/virtual-research?area=virtual-population");
  const nav = await screen.findByRole("navigation", { name: "虚拟临床研究工作区" });
  expect(within(nav).getByRole("link", { name: "虚拟人群" })).toHaveAttribute("aria-current", "page");
  expect(nav.parentElement?.closest("nav")).toBe(screen.getByRole("navigation", { name: "工作台" }));
  expect(screen.getByRole("link", { name: "虚拟临床研究" })).toHaveAttribute("aria-current", "page");
});
it("does not display VCR directories when the feature is off", async () => {
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default" }, features: { vcr: false } });
  renderSidebar("/app/virtual-research/std_1/population");
  await screen.findByRole("link", { name: "设置" });
  expect(screen.queryByRole("navigation", { name: "虚拟临床研究工作区" })).not.toBeInTheDocument();
});
it("never infers a study for directories shown in a VCR project's general conversation", async () => {
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "u", name: "u" }, project: { id: "default" }, features: { vcr: true } });
  projectModule.current = "vcr";
  renderSidebar("/app/chat/ses_1");
  const nav = await screen.findByRole("navigation", { name: "虚拟临床研究工作区" });
  expect(within(nav).getByRole("link", { name: "患者轨迹预测" })).toHaveAttribute("href", "/app/virtual-research?area=patient-trajectory");
});
