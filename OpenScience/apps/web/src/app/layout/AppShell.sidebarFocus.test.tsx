import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { createPortal } from "react-dom";
import { createMemoryRouter, Link, RouterProvider, useLocation } from "react-router";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/lib/store";
import { Drawer } from "@/components/ui/Drawer";
import { FormDialog } from "@/components/ui/FormDialog";
import { AppShell } from "./AppShell";

/**
 * Where keyboard focus goes as the sidebar opens and closes, and what is reachable while it is a drawer (2026-10-07 audit B-02,
 * axe `region`). The real UI store drives it: a collapsed sidebar is `inert`, and the focus that was in it must not be left on
 * something nobody can reach.
 *
 * jsdom does not implement `inert` (it neither blurs nor skips the subtree), so what is asserted is the attribute the browser acts
 * on and where `focus()` was sent — the two things this shell controls.
 */

const NativeRequest = globalThis.Request;
class SignalCompatibleRequest extends NativeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, init ? { ...init, signal: undefined } : init);
  }
}

const mocks = vi.hoisted(() => ({ fetchWebMe: vi.fn() }));

vi.mock("@/lib/projects", () => ({
  useProjectStore: Object.assign(vi.fn(() => "default"), { getState: () => ({ clear: vi.fn() }) }),
}));
vi.mock("@/lib/apiClient", () => ({
  fetchWebMe: mocks.fetchWebMe,
  getWebProjectId: () => "default",
  WEB_SESSION_ENDED_EVENT: "open-science:web-session-ended",
  WEB_SESSION_STARTED_EVENT: "open-science:web-session-started",
}));
vi.mock("@/app/layout/SessionFrameHost", () => ({ SessionFrameHost: () => null }));
vi.mock("@/components/ui/Toaster", () => ({ Toaster: () => null }));
// The sidebar has its own tests; here it is a landmark with a nav, a collapse button and an `inert` it takes from the store.
vi.mock("@/components/sidebar/Sidebar", () => ({
  Sidebar: function MockSidebar({ presentation, previewOpen, onCollapse }: { presentation?: "docked" | "flyout"; previewOpen?: boolean; onCollapse?: () => void }) {
    const { sidebarCollapsed, toggleSidebar } = useUiStore();
    const [searchOpen, setSearchOpen] = useState(false);
    return (
      <aside aria-label="侧栏" data-sidebar="" inert={presentation === "flyout" ? !previewOpen : sidebarCollapsed}>
        {presentation !== "flyout" && <button type="button" onClick={onCollapse ?? toggleSidebar}>收起侧边栏</button>}
        <nav aria-label="工作台">
          <a href="/app/chat">新对话</a>
          <a href="/app/files">知识库</a>
          <Link to="/app/frontier">前沿动态</Link>
          <Link to="/app/virtual-research?area=virtual-population">虚拟人群</Link>
          <Link to="/app/virtual-research?area=patient-trajectory">患者轨迹预测</Link>
        </nav>
        <input aria-label="搜索对话" />
        <button type="button" onClick={() => setSearchOpen(true)}>搜索项目与会话</button>
        {searchOpen && createPortal(<div data-sidebar-overlay="search"><FormDialog title="搜索项目与会话" onClose={() => setSearchOpen(false)}><input aria-label="查找项目或会话" /></FormDialog></div>, document.body)}
      </aside>
    );
  },
}));

/** The viewport: below `lg` the sidebar is a drawer. */
function viewport(drawer: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: drawer && query === "(max-width: 1023px)",
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

/** A window whose width can change while the page is open: the change listeners are kept so a test can cross `lg`. */
function resizableViewport(narrow: boolean) {
  let isNarrow = narrow;
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => ({
    get matches() { return isNarrow && query === "(max-width: 1023px)"; },
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (_type: string, listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); },
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return { cross: (next: boolean) => act(() => { isNarrow = next; listeners.forEach((listener) => listener()); }) };
}

/** A real retained modal outside main, matching the search filter workbench. */
function FilterPage() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>筛选条件</button>
    {createPortal(<Drawer title="筛选条件" open={open} onClose={() => setOpen(false)}>
      <input aria-label="结果中搜索" />
    </Drawer>, document.body)}
  </>;
}

async function renderShell(entry = "/app/chat") {
  mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
  const router = createMemoryRouter(
    [{ path: "/app", element: <AppShell />, children: [{ path: "chat", element: <div>页面内容</div> }, { path: "next", element: <h1>新页面</h1> }, { path: "filters", element: <FilterPage /> }] }],
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  if (entry === "/app/filters") await screen.findByRole("button", { name: "筛选条件" });
  else await screen.findByText("页面内容");
  return router;
}

const main = () => document.getElementById("main") as HTMLElement;

function GeoSettingsPage() {
  const location = useLocation();
  return <><h1>GEO</h1>{new URLSearchParams(location.search).get("panel") === "settings" && <Drawer title="项目设置" onClose={() => {}}>设置内容</Drawer>}</>;
}

describe("the sidebar's focus and the page behind it", () => {
  beforeAll(() => { vi.stubGlobal("Request", SignalCompatibleRequest); });
  afterAll(() => { vi.unstubAllGlobals(); });
  beforeEach(() => {
    window.localStorage.clear();
    useUiStore.setState({ sidebarCollapsed: false });
    viewport(false);
  });

  it("returns focus to the current category after closing and enters navigation when the shortcut expands its preview", async () => {
    const user = userEvent.setup();
    await renderShell();
    await user.click(screen.getByRole("button", { name: "收起侧边栏" }));
    const expand = await screen.findByRole("link", { name: "EviMed Science 首页" });
    expect(expand).toHaveFocus();
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    expect(screen.queryByRole("button", { name: "展开侧边栏" })).not.toBeInTheDocument();

    await user.hover(expand);
    expect(document.querySelector("[data-sidebar]")).not.toHaveAttribute("inert");
    expect(screen.queryByRole("button", { name: "固定侧边栏" })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(screen.getByRole("link", { name: "新对话" })).toHaveFocus();
  });

  it("leaves focus alone when the sidebar is closed from the page, outside it", async () => {
    await renderShell();
    const box = document.createElement("input");
    main().append(box);
    box.focus();
    act(() => { useUiStore.getState().setSidebarCollapsed(true); });
    expect(await screen.findByRole("link", { name: "EviMed Science 首页" })).not.toHaveFocus();
    expect(box).toHaveFocus();
  });

  it("closes with Ctrl+B and opens with it, taking the reader into the sidebar only when it opens", async () => {
    await renderShell();
    const search = screen.getByRole("textbox", { name: "搜索对话" });
    search.focus();
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(await screen.findByRole("link", { name: "EviMed Science 首页" })).toHaveFocus();
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(screen.getByRole("link", { name: "新对话" })).toHaveFocus();
  });

  it("keeps Ctrl+B whatever the single-character switch says: a chord is not a character key (WCAG 2.2 SC 2.1.4)", async () => {
    useUiStore.setState({ singleKeyShortcuts: false });
    try {
      await renderShell();
      fireEvent.keyDown(window, { key: "b", ctrlKey: true });
      expect(await screen.findByRole("link", { name: "EviMed Science 首页" })).toBeInTheDocument();
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    } finally {
      act(() => { useUiStore.setState({ singleKeyShortcuts: true }); });
    }
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("leaves sidebar shortcuts to an active input method: %j", async composition => {
    await renderShell();
    const search = screen.getByRole("textbox", { name: "搜索对话" });
    search.focus();
    fireEvent.keyDown(search, { key: "b", ctrlKey: true, ...composition });
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(search).toHaveFocus();
  });

  it("does not toggle the sidebar for a chord already handled by its owner", async () => {
    await renderShell();
    const search = screen.getByRole("textbox", { name: "搜索对话" });
    search.focus();
    const key = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true });
    key.preventDefault();
    fireEvent(search, key);
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(search).toHaveFocus();
  });

  describe("below lg, where it is a drawer over the page", () => {
    beforeEach(() => { viewport(true); });

    it("closes the owned search dialog on Escape while preserving its mobile drawer and opener focus", async () => {
      await renderShell();
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      const search = screen.getByRole("button", { name: "搜索项目与会话" });
      await userEvent.click(search);
      const dialog = await screen.findByRole("dialog", { name: "搜索项目与会话" });
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: "搜索项目与会话" })).not.toBeInTheDocument();
      expect(useUiStore.getState().sidebarCollapsed).toBe(false);
      expect(main()).toHaveAttribute("inert");
      expect(search).toHaveFocus();
    });

    it("closes the mobile sidebar when a GEO settings destination opens on the same path", async () => {
      mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
      const router = createMemoryRouter([{ path: "/app", element: <AppShell />, children: [{ path: "geo/:geoId/:tab?", element: <GeoSettingsPage /> }] }], { initialEntries: ["/app/geo/geo_1/visibility"] });
      render(<RouterProvider router={router} />);
      await screen.findByRole("heading", { name: "GEO" });
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      expect(main()).toHaveAttribute("inert");
      await act(() => router.navigate("/app/geo/geo_1/visibility?panel=settings"));
      expect(main()).not.toHaveAttribute("inert");
      expect(screen.getByRole("dialog", { name: "项目设置" })).toHaveFocus();
    });

    it("closes query-addressed module navigation while leaving modified clicks in the current drawer", async () => {
      mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
      const router = createMemoryRouter([{ path: "/app", element: <AppShell />, children: [{ path: "virtual-research", element: <h1>虚拟临床研究</h1> }] }], { initialEntries: ["/app/virtual-research"] });
      render(<RouterProvider router={router} />);
      await screen.findByRole("heading", { name: "虚拟临床研究" });
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      const link = screen.getByRole("link", { name: "虚拟人群" });
      // The browser owns opening another tab; no committed destination occurs in this shell.
      link.addEventListener("click", event => { if (event.ctrlKey) event.preventDefault(); });
      fireEvent.click(link, { ctrlKey: true });
      expect(router.state.location.search).toBe("");
      expect(main()).toHaveAttribute("inert");
      await userEvent.click(link);
      expect(router.state.location.search).toBe("?area=virtual-population");
      expect(main()).not.toHaveAttribute("inert");
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(screen.getByRole("button", { name: "展开侧边栏" })).toHaveFocus();
      await userEvent.click(screen.getByRole("button", { name: "展开侧边栏" }));
      await userEvent.click(screen.getByRole("link", { name: "患者轨迹预测" }));
      expect(router.state.location.search).toBe("?area=patient-trajectory");
      expect(main()).not.toHaveAttribute("inert");
    });

    it.each(["/app/frontier", "/app/frontier?province=jiangsu"])("closes the workbench drawer on selecting the Frontier entry from %s", async entry => {
      mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Alice" } });
      const router = createMemoryRouter([{ path: "/app", element: <AppShell />, children: [{ path: "frontier", element: <h1>前沿动态</h1> }] }], { initialEntries: [entry] });
      render(<RouterProvider router={router} />);
      await screen.findByRole("heading", { name: "前沿动态" });
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      await userEvent.click(screen.getByRole("link", { name: "前沿动态" }));
      expect(router.state.location.search).toBe("");
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(main()).not.toHaveAttribute("inert");
      expect(screen.getByRole("button", { name: "展开侧边栏" })).toHaveFocus();
    });

    it.each([{ ctrlKey: true }, { metaKey: true }])("keeps the sidebar behind an open filter modal for %j and restores shortcuts after close", async modifier => {
      await renderShell("/app/filters");
      const trigger = screen.getByRole("button", { name: "筛选条件" });
      await userEvent.click(trigger);
      const dialog = screen.getByRole("dialog", { name: "筛选条件" });
      expect(dialog).toHaveFocus();

      fireEvent.keyDown(dialog, { key: "b", ...modifier });
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(document.querySelector("[data-sidebar]")).toHaveAttribute("inert");
      expect(main()).not.toHaveAttribute("inert");
      expect(dialog).toHaveFocus();

      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: "筛选条件" })).toBeNull();
      expect(trigger).toHaveFocus();
      fireEvent.keyDown(window, { key: "b", ...modifier });
      expect(useUiStore.getState().sidebarCollapsed).toBe(false);
      expect(main()).toHaveAttribute("inert");
      expect(screen.getByRole("link", { name: "新对话" })).toHaveFocus();
    });

    it("makes the page behind an open drawer inert, and the page live again when it closes", async () => {
      // The shell opens a narrow viewport closed; the reader opens it.
      await renderShell();
      expect(document.querySelector("[data-sidebar]")).toHaveAttribute("inert");
      expect(main()).not.toHaveAttribute("inert");
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      expect(main()).toHaveAttribute("inert");
      expect(screen.getByRole("link", { name: "新对话" })).toHaveFocus();
      await userEvent.click(screen.getByRole("button", { name: "关闭侧边栏" }));
      expect(main()).not.toHaveAttribute("inert");
    });

    it("closes only on an accepted destination, including browser history", async () => {
      const router = await renderShell();
      await userEvent.click(screen.getByRole("button", { name: "展开侧边栏" }));
      await act(() => router.navigate("/app/chat?filter=mine"));
      expect(main()).not.toHaveAttribute("inert");
      await userEvent.click(screen.getByRole("button", { name: "展开侧边栏" }));
      await act(() => router.navigate("/app/next"));
      expect(main()).not.toHaveAttribute("inert");
      expect(await screen.findByRole("heading", { name: "新页面" })).toHaveFocus();
      await userEvent.click(screen.getByRole("button", { name: "展开侧边栏" }));
      await act(() => router.navigate(-1));
      expect(main()).not.toHaveAttribute("inert");
    });

    it("closes on Escape and puts focus on the button that opens it", async () => {
      await renderShell();
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      await userEvent.keyboard("{Escape}");
      expect(await screen.findByRole("button", { name: "展开侧边栏" })).toHaveFocus();
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(main()).not.toHaveAttribute("inert");
    });

    it("lets a layer above it take the Escape first: a menu or a rename field closes, the drawer stays", async () => {
      await renderShell();
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      const search = screen.getByRole("textbox", { name: "搜索对话" });
      search.addEventListener("keydown", (event) => { if (event.key === "Escape") event.preventDefault(); });
      search.focus();
      await userEvent.keyboard("{Escape}");
      expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    });

    // L-13 (live walk 2026-10-10): a tap closed the drawer, focus went to the expand button, and 「展开侧边栏 (Ctrl+B)」 opened over the title.
    it("pops no tooltip on the expand button when a tap on the scrim closes the drawer", async () => {
      await renderShell();
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      const scrim = screen.getByRole("button", { name: "关闭侧边栏" });
      await userEvent.setup().pointer([{ keys: "[TouchA>]", target: scrim }, { keys: "[/TouchA]", target: scrim }]);
      const expand = await screen.findByRole("button", { name: "展开侧边栏" });
      expect(expand).toHaveFocus();
      expect(document.querySelector("[role='tooltip']:not([hidden])")).toBeNull();
    });
    it("still names the expand button's shortcut when the keyboard closed the drawer", async () => {
      await renderShell();
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      await userEvent.keyboard("{Escape}");
      expect(await screen.findByRole("button", { name: "展开侧边栏" })).toHaveFocus();
      expect(document.querySelector("[role='tooltip']:not([hidden])")).toHaveTextContent("展开侧边栏 (Ctrl+B)");
    });
    it("closes on the scrim and puts focus on the expand button, the scrim having gone", async () => {
      await renderShell();
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      await userEvent.click(screen.getByRole("button", { name: "关闭侧边栏" }));
      expect(await screen.findByRole("button", { name: "展开侧边栏" })).toHaveFocus();
    });
  });

  // L-13 (live walk 2026-10-10): the sidebar a phone had closed stayed closed at desktop width in the same browser.
  describe("when the window crosses lg", () => {
    it("keeps the drawer's state out of the column's preference, and settles the sidebar by the layout both ways", async () => {
      window.localStorage.setItem("ai4s.sidebar.pinned.v2", "1");
      const resize = resizableViewport(true);
      await renderShell();
      // Narrow: the drawer starts closed, and the reader opens it and shuts it again.
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      await userEvent.click(await screen.findByRole("button", { name: "展开侧边栏" }));
      await userEvent.click(screen.getByRole("button", { name: "关闭侧边栏" }));
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(window.localStorage.getItem("ai4s.sidebar.pinned.v2")).toBe("1");
      // Wide again: the column is as the reader left it (open), not the drawer the phone closed.
      await resize.cross(false);
      expect(useUiStore.getState().sidebarCollapsed).toBe(false);
      expect(document.querySelector("[data-sidebar]")).not.toHaveAttribute("inert");
      expect(screen.queryByRole("button", { name: "展开侧边栏" })).not.toBeInTheDocument();
      // And back: a column left open is not a drawer standing open over a narrow page.
      await resize.cross(true);
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(main()).not.toHaveAttribute("inert");
    });

    it("gives a reader who closed the column at desktop width a closed column again when the window widens", async () => {
      window.localStorage.setItem("ai4s.sidebar.pinned.v2", "0");
      const resize = resizableViewport(true);
      await renderShell();
      await resize.cross(false);
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(await screen.findByRole("navigation", { name: "导航分类" })).toBeVisible();
      expect(screen.getByRole("link", { name: "EviMed Science 首页" })).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByRole("button", { name: "展开侧边栏" })).not.toBeInTheDocument();
      expect(document.querySelector("[data-sidebar]")).toHaveAttribute("inert");
      expect(main()).not.toHaveAttribute("inert");
    });
  });

  it("keeps the desktop column open on query-addressed navigation", async () => {
    const router = await renderShell();
    await act(() => router.navigate("/app/chat?area=virtual-population"));
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(document.querySelector("[data-sidebar]")).not.toHaveAttribute("inert");
    expect(main()).not.toHaveAttribute("inert");
  });

  it("is a column beside the page from lg up: nothing is made inert and Escape does not close it", async () => {
    await renderShell();
    expect(main()).not.toHaveAttribute("inert");
    await userEvent.keyboard("{Escape}");
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(document.querySelector("[data-sidebar]")).not.toHaveAttribute("inert");
  });
});
