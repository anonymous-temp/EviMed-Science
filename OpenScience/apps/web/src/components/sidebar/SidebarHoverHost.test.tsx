import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { Link, MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/lib/store";
import { SIDEBAR_PREVIEW_CLOSED, SIDEBAR_SEARCH_REQUESTED } from "@/lib/sidebarLayout";
import { SidebarHoverHost } from "./SidebarHoverHost";
import { TOOLTIP_DELAYS } from "@evimed/design-tokens";

const features = vi.hoisted(() => ({ geo: "on", vcr: "off" }));
vi.mock("@/lib/geoClient", () => ({ useGeoFeature: () => features.geo }));
vi.mock("@/lib/vcrClient", () => ({ useVcrFeature: () => features.vcr }));

// The full navigation is covered separately; retain a real focus destination and an input to detect remounts.
vi.mock("./Sidebar", () => ({ Sidebar: ({ presentation, previewOpen, category }: {
  presentation: "docked" | "flyout"; previewOpen: boolean; category?: string;
}) => <aside data-sidebar="" data-presentation={presentation} data-category={category} inert={presentation === "flyout" && !previewOpen}>
  <div data-sidebar-body="">
  <nav aria-label="工作台">
    <div hidden={category !== undefined && category !== "workbench"}><Link to="/app/frontier">前沿动态</Link></div>
    <div hidden={category !== "research"}><Link to="/app/capabilities">科研工具</Link></div>
    <div hidden={category !== "knowledge"}><Link to="/app/files?view=collections">资料目录</Link></div>
    <div hidden={category !== "memory"}><Link to="/app/memory/overview">记忆总览</Link></div>
  </nav>
  <div hidden={category !== "recent"}><input aria-label="搜索最近对话" /></div>
  </div>
</aside> }));

function CurrentRoute() { const location = useLocation(); return <output aria-label="当前页面">{location.pathname + location.search}</output>; }

function Harness({ drawerLayout = false, entry = "/app/home" }: { drawerLayout?: boolean; entry?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  return <MemoryRouter initialEntries={[entry]}><SidebarHoverHost drawerLayout={drawerLayout} expandRef={ref} /><button>页面内容</button><CurrentRoute /></MemoryRouter>;
}

const panel = () => document.querySelector<HTMLElement>("[data-sidebar]")!;
const rail = () => screen.getByRole("navigation", { name: "导航分类" });
const logoEntry = () => screen.getByRole("link", { name: "EviMed Science 首页" });
const categoryButton = (name = "工作台") => screen.getByRole("button", { name });
const leave = () => {
  fireEvent.pointerLeave(document.querySelector("[data-sidebar-hover-host]")!);
  fireEvent.pointerOver(screen.getByRole("button", { name: "页面内容" }));
  fireEvent.pointerMove(screen.getByRole("button", { name: "页面内容" }));
};

describe("desktop sidebar preview", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    features.geo = "on";
    features.vcr = "off";
    useUiStore.setState({ sidebarCollapsed: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it.each(["/app/home", "/app/frontier", "/app/files"])("connects the compact desktop shortcuts on %s", (entry) => {
    const search = vi.fn();
    window.addEventListener(SIDEBAR_SEARCH_REQUESTED, search);
    try {
      render(<Harness entry={entry} />);
      expect(logoEntry()).toHaveAttribute("href", "/app/home");
      if (entry === "/app/home") expect(logoEntry()).toHaveAttribute("aria-current", "location");
      else expect(logoEntry()).not.toHaveAttribute("aria-current");
      expect(screen.getByRole("link", { name: "主动科研" })).toHaveAttribute("href", "/app/active-research");
      expect(screen.getByRole("link", { name: "知识库" })).toHaveAttribute("href", "/app/files");
      expect(screen.getByRole("link", { name: "记忆胶囊" })).toHaveAttribute("href", "/app/memory");
      expect(screen.getByRole("link", { name: "证据卡片" })).toHaveAttribute("href", "/app/evidence-cards");
      expect(screen.getByRole("link", { name: "技能与插件" })).toHaveAttribute("href", "/app/extensions/installed");
      expect(screen.getByRole("link", { name: "定时任务" })).toHaveAttribute("href", "/app/autopilot");
      const opener = screen.getByRole("button", { name: "搜索项目与会话" });
      fireEvent.click(opener);
      expect(search).toHaveBeenCalledOnce();
      expect(search.mock.calls[0][0].detail).toBe(opener);
      expect(panel()).toHaveAttribute("data-category", "recent");
      fireEvent.click(screen.getByRole("link", { name: "收件箱" }));
      expect(screen.getByLabelText("当前页面")).toHaveTextContent(/^\/app\/inbox$/);
    } finally { window.removeEventListener(SIDEBAR_SEARCH_REQUESTED, search); }
  });

  it.each([["知识库", "/app/files"], ["记忆胶囊", "/app/memory"], ["证据卡片", "/app/evidence-cards"], ["主动科研", "/app/active-research"], ["技能与插件", "/app/extensions/installed"], ["定时任务", "/app/autopilot"]])("opens %s directly from the rail", (label, path) => {
    render(<Harness />);
    fireEvent.pointerEnter(categoryButton(), { pointerType: "mouse" });
    expect(panel()).not.toHaveAttribute("inert");
    const link = screen.getByRole("link", { name: label });
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(panel()).toHaveAttribute("inert");
    fireEvent.click(link);
    expect(screen.getByLabelText("当前页面")).toHaveTextContent(path);
  });

  it("marks the skills and plugins rail entry current on its detail routes", () => {
    render(<Harness entry="/app/extensions/skills/example" />);
    expect(screen.getByRole("link", { name: "技能与插件" })).toHaveAttribute("aria-current", "page");
    expect(categoryButton("账户")).not.toHaveAttribute("data-rail-current");
    expect(categoryButton("工作台")).not.toHaveAttribute("data-rail-current");
  });

  it("shows a label for each compact icon on mouse hover", () => {
    render(<Harness />);
    const entries = [
      [logoEntry(), "首页"], [categoryButton(), "工作台"], [categoryButton("研究"), "研究"],
      [screen.getByRole("link", { name: "主动科研" }), "主动科研"], [screen.getByRole("link", { name: "知识库" }), "知识库"],
      [screen.getByRole("link", { name: "记忆胶囊" }), "记忆胶囊"], [screen.getByRole("link", { name: "证据卡片" }), "证据卡片"], [screen.getByRole("link", { name: "定时任务" }), "定时任务"],
      [screen.getByRole("link", { name: "技能与插件" }), "技能与插件"],
      [screen.getByRole("button", { name: "搜索项目与会话" }), "搜索项目与会话"],
      [screen.getByRole("link", { name: "收件箱" }), "收件箱"], [categoryButton("账户"), "账户"],
    ] as const;
    for (const [trigger, label] of entries) {
      fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
      act(() => { vi.advanceTimersByTime(TOOLTIP_DELAYS.show); });
      expect([...document.querySelectorAll('[data-tooltip-kind="label"]')].some(tip => tip.textContent === label)).toBe(true);
      fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
      act(() => { vi.advanceTimersByTime(TOOLTIP_DELAYS.hide); });
    }
  });

  it("keeps knowledge as a direct rail entry without a duplicate sidebar directory flyout", () => {
    render(<Harness entry="/app/files" />);
    const entry = screen.getByRole("link", { name: "知识库" });
    expect(entry).not.toHaveAttribute("data-sidebar-category");
    expect(entry).not.toHaveAttribute("aria-expanded");
    act(() => { entry.focus(); });
    expect(panel()).toHaveAttribute("inert");
  });

  it("retains the current memory directory for keyboard navigation", () => {
    render(<Harness entry="/app/memory" />);
    const entry = screen.getByRole("link", { name: "记忆胶囊" });
    act(() => { entry.focus(); });
    fireEvent.keyDown(entry, { key: "ArrowRight" });
    act(() => { vi.advanceTimersByTime(20); });
    expect(panel()).not.toHaveAttribute("inert");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(entry).toHaveFocus();
  });

  it("omits the optional research menu when neither module is offered", () => {
    features.geo = "off";
    render(<Harness />);
    expect(screen.queryByRole("button", { name: "研究" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "主动科研" })).toHaveAttribute("href", "/app/active-research");
  });

  it("opens on hover without pinning or moving the page, and closes after a short exit grace", () => {
    const closed = vi.fn();
    window.addEventListener(SIDEBAR_PREVIEW_CLOSED, closed);
    try {
      render(<Harness />);
      expect(panel()).toHaveAttribute("inert");
      expect(screen.queryByRole("button", { name: "展开侧边栏" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "对话" })).not.toBeInTheDocument();
      fireEvent.pointerEnter(categoryButton(), { pointerType: "mouse" });
      expect(panel()).not.toHaveAttribute("inert");
      expect(panel()).toHaveAttribute("data-presentation", "flyout");
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      expect(window.localStorage.getItem("ai4s.sidebar.pinned.v2")).toBeNull();
      leave();
      act(() => { vi.advanceTimersByTime(219); });
      expect(panel()).not.toHaveAttribute("inert");
      act(() => { vi.advanceTimersByTime(1); });
      expect(panel()).toHaveAttribute("inert");
      expect(closed).toHaveBeenCalledOnce();
    } finally { window.removeEventListener(SIDEBAR_PREVIEW_CLOSED, closed); }
  });

  it.each(["/app/frontier", "/app/frontier?view=all", "/app/frontier/items/article-1"])("dismisses the category preview after selecting Frontier from %s", entry => {
    render(<Harness entry={entry} />);
    fireEvent.pointerEnter(categoryButton(), { pointerType: "mouse" });
    fireEvent.click(screen.getByRole("link", { name: "前沿动态" }));
    expect(screen.getByLabelText("当前页面")).toHaveTextContent(/^\/app\/frontier$/);
    expect(panel()).toHaveAttribute("inert");
    expect(panel()).toHaveAttribute("data-category", "workbench");
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    fireEvent.pointerEnter(categoryButton("研究"), { pointerType: "mouse" });
    fireEvent.click(screen.getByRole("link", { name: "科研工具" }));
    expect(screen.getByLabelText("当前页面")).toHaveTextContent("/app/capabilities");
    expect(panel()).toHaveAttribute("inert");
  });

  it("allows traversal into a portalled selector and closes when the pointer leaves both", () => {
    render(<Harness />);
    fireEvent.pointerEnter(categoryButton(), { pointerType: "mouse" });
    const popup = document.createElement("button");
    popup.setAttribute("data-sidebar-overlay", "");
    document.body.append(popup);
    try {
      leave();
      act(() => { vi.advanceTimersByTime(100); });
      fireEvent.pointerOver(popup);
      popup.focus();
      act(() => { vi.advanceTimersByTime(300); });
      expect(panel()).not.toHaveAttribute("inert");
      fireEvent.pointerOver(screen.getByRole("button", { name: "页面内容" }));
      fireEvent.pointerMove(screen.getByRole("button", { name: "页面内容" }));
      act(() => { vi.advanceTimersByTime(220); });
      // An existing menu and focus from a mouse click must not lock the preview open.
      expect(panel()).toHaveAttribute("inert");
      expect(categoryButton()).toHaveFocus();
    } finally { popup.remove(); }
  });

  it("keeps keyboard entry open until Escape and returns focus to the rail", () => {
    render(<Harness />);
    const expand = categoryButton();
    act(() => { expand.focus(); });
    fireEvent.keyDown(expand, { key: "ArrowRight" });
    act(() => { vi.advanceTimersByTime(20); });
    expect(screen.getByRole("link", { name: "前沿动态" })).toHaveFocus();
    expect(panel()).not.toHaveAttribute("inert");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(panel()).toHaveAttribute("inert");
    expect(expand).toHaveFocus();
  });

  it("leaves the first Escape to a nested selector", () => {
    render(<Harness />);
    fireEvent.pointerEnter(categoryButton(), { pointerType: "mouse" });
    const popup = document.createElement("div");
    popup.setAttribute("data-sidebar-overlay", "");
    document.body.append(popup);
    fireEvent.keyDown(popup, { key: "Escape" });
    expect(panel()).not.toHaveAttribute("inert");
    popup.remove();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(panel()).toHaveAttribute("inert");
  });

  it("keeps the preview available while its modal is open outside the hover boundary", () => {
    render(<Harness />);
    fireEvent.pointerEnter(logoEntry(), { pointerType: "mouse" });
    const overlay = document.createElement("div");
    overlay.setAttribute("data-sidebar-overlay", "");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    overlay.append(dialog);
    document.body.append(overlay);
    try {
      leave();
      act(() => { vi.advanceTimersByTime(300); });
      expect(panel()).not.toHaveAttribute("inert");
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(panel()).not.toHaveAttribute("inert");
      overlay.remove();
      act(() => { screen.getByRole("textbox", { name: "搜索最近对话" }).focus(); });
      fireEvent.pointerOver(screen.getByRole("button", { name: "页面内容" }));
      act(() => { vi.advanceTimersByTime(300); });
      expect(panel()).not.toHaveAttribute("inert");
      expect(screen.getByRole("textbox", { name: "搜索最近对话" })).toHaveFocus();
      leave();
      act(() => { vi.advanceTimersByTime(220); });
      expect(panel()).toHaveAttribute("inert");
    } finally { overlay.remove(); }
  });

  it("preserves the mounted navigation and local input state when the layout preference changes", () => {
    render(<Harness />);
    const retained = panel();
    fireEvent.pointerEnter(logoEntry(), { pointerType: "mouse" });
    const input = screen.getByRole("textbox", { name: "搜索最近对话" });
    fireEvent.change(input, { target: { value: "vitamin" } });
    act(() => { useUiStore.getState().setSidebarCollapsed(false); });
    expect(panel()).toBe(retained);
    expect(input).toHaveValue("vitamin");
    expect(panel()).toHaveAttribute("data-presentation", "docked");
    expect(rail()).toBeInTheDocument();
    expect(logoEntry()).toHaveAttribute("aria-expanded", "true");
    expect(window.localStorage.getItem("ai4s.sidebar.pinned.v2")).toBe("1");
  });

  it("searches the retained conversation list without permanently pinning it", () => {
    render(<Harness />);
    const body = document.querySelector<HTMLElement>("[data-sidebar-body]")!;
    const search = screen.getByLabelText("搜索最近对话");
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue({ top: 80, bottom: 700 } as DOMRect);
    vi.spyOn(search, "getBoundingClientRect").mockReturnValue({ top: 900, bottom: 936 } as DOMRect);
    act(() => { logoEntry().focus(); });
    fireEvent.keyDown(logoEntry(), { key: "ArrowRight" });
    act(() => { vi.advanceTimersByTime(20); });
    expect(search).toHaveFocus();
    expect(body.scrollTop).toBe(252);
    expect(document.documentElement.scrollTop).toBe(0);
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
  });

  it("keeps mobile navigation on the existing drawer path", () => {
    render(<Harness drawerLayout />);
    expect(screen.queryByRole("navigation", { name: "导航分类" })).not.toBeInTheDocument();
    expect(panel()).toHaveAttribute("data-presentation", "docked");
    expect(panel()).not.toHaveAttribute("data-category");
  });

  it("switches category menus on hover without navigating, pinning or focusing conversation search", () => {
    render(<Harness />);
    fireEvent.pointerEnter(categoryButton("研究"), { pointerType: "mouse" });
    expect(panel()).toHaveAttribute("data-category", "research");
    expect(screen.getByRole("link", { name: "科研工具" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "前沿动态" })).not.toBeInTheDocument();
    fireEvent.pointerEnter(logoEntry(), { pointerType: "mouse" });
    expect(panel()).toHaveAttribute("data-category", "recent");
    expect(screen.getByRole("textbox", { name: "搜索最近对话" })).not.toHaveFocus();
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
  });

  it("enters the visible category rather than a retained hidden destination", () => {
    render(<Harness />);
    const research = categoryButton("研究");
    act(() => { research.focus(); });
    fireEvent.keyDown(research, { key: "ArrowRight" });
    act(() => { vi.advanceTimersByTime(20); });
    expect(screen.getByRole("link", { name: "科研工具" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(research).toHaveFocus();
    expect(panel()).toHaveAttribute("inert");
  });

  it.each(["membership", "inbox", "ops"])("retains the account category when expanding the layout on /app/%s", destination => {
    render(<Harness entry={`/app/${destination}`} />);
    fireEvent.pointerEnter(categoryButton("账户"), { pointerType: "mouse" });
    act(() => { useUiStore.getState().setSidebarCollapsed(false); });
    expect(panel()).toHaveAttribute("data-presentation", "docked");
    expect(panel()).toHaveAttribute("data-category", "account");
    expect(categoryButton("账户")).toHaveAttribute("aria-expanded", "true");
  });
});
