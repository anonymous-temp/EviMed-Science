import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageShell, type PageWidth } from "./PageShell";

/**
 * A page's one container: the gutter and the column are classes the stylesheet answers to, so those are what a unit test can see.
 * (jsdom resolves no media query; the 358 px body at 390 px is measured in a browser against the gallery build.)
 */
function column(width?: PageWidth) {
  const { container } = render(<PageShell title="记忆" width={width}><p>内容</p></PageShell>);
  const heading = screen.getByRole("heading", { level: 1, name: "记忆" });
  return { box: container.querySelector(".mx-auto") as HTMLElement, heading, container };
}

describe("PageShell", () => {
  it("retains main content, drafts and focus when an independently loaded aside appears or disappears", () => {
    const { rerender } = render(<PageShell title="研究"><input aria-label="研究笔记" defaultValue="草稿" /></PageShell>);
    const input = screen.getByRole("textbox", { name: "研究笔记" });
    input.focus();
    rerender(<PageShell title="研究" aside={<p>参考资料</p>}><input aria-label="研究笔记" defaultValue="草稿" /></PageShell>);
    expect(screen.getByRole("textbox", { name: "研究笔记" })).toBe(input);
    expect(input).toHaveFocus();
    rerender(<PageShell title="研究"><input aria-label="研究笔记" defaultValue="草稿" /></PageShell>);
    expect(screen.getByRole("textbox", { name: "研究笔记" })).toBe(input);
    expect(input).toHaveValue("草稿");
    expect(input).toHaveFocus();
  });

  it("keeps common secondary actions directly available when the actual content column has room", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1100);
    try {
      render(<MemoryRouter><PageShell title="研究" actionPlan={{
        primary: { id: "run", label: "开始", onSelect: () => {} },
        secondary: [{ id: "report", label: "周报", onSelect: () => {} }, { id: "talk", label: "对话", onSelect: () => {} }],
      }}><p>内容</p></PageShell></MemoryRouter>);
      expect(screen.getByRole("button", { name: "周报" })).toBeVisible();
      expect(screen.getByRole("button", { name: "对话" })).toBeVisible();
    } finally { width.mockRestore(); }
  });

  it("keeps a 16 px gutter on a phone and 24 px from 768 up, on one box that holds the title and the body", () => {
    const { box, heading } = column();
    expect(box).toHaveClass("px-4", "md:px-6");
    expect(box).not.toHaveClass("px-6");
    // One left edge: the header and the body are in the same box.
    expect(box).toContainElement(heading);
    expect(box).toContainElement(screen.getByText("内容"));
  });

  it.each([
    ["read", "max-w-read"],
    ["page", "max-w-page"],
    ["wide", "max-w-wide"],
    ["full", "max-w-none"],
  ] as const)("the %s column is %s", (width, expected) => {
    expect(column(width).box).toHaveClass(expected);
  });

  it("is the list column unless it is told otherwise", () => {
    expect(column().box).toHaveClass("max-w-page");
  });
});

describe("PageShell slots", () => {
  const steps = {
    label: "进度",
    steps: [{ id: "a", label: "证据", state: "done" as const }, { id: "b", label: "问题", state: "active" as const }],
    activeSteps: ["b"],
  };
  const tabs = { label: "项目视图", items: [{ value: "overview", label: "总览" }, { value: "plan", label: "方案" }], value: "overview", onChange: () => {}, panelId: "tab-panel" };
  const toolbar = { filters: [{ kind: "toggle" as const, label: "只看待处理", pressed: false, onChange: () => {} }] };

  const full = (
    <MemoryRouter>
      <PageShell
        title="信尔美" meta="第 3 周" scope={{ label: "范围", groups: [{ choices: [{ id: "p", label: "项目 P" }] }], value: "p", onChange: () => {} }}
        actions={<button type="button">周报</button>}
        steps={steps}
        activity={{ label: "复测" }}
        tabs={tabs}
        toolbar={toolbar}
        headline={{ parts: ["18 条严重讲错"] }}
      >
        <p>正文</p>
      </PageShell>
    </MemoryRouter>
  );

  const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("renders header, steps, activity, tabs, toolbar, headline and body in one fixed order", () => {
    const { container } = render(full);
    const order = ["[data-page-header]", "[data-step-rail]", "[data-activity]", "[role=tablist]", "[data-toolbar]", "[data-headline]", "[data-page-body]"]
      .map((selector) => container.querySelector(selector) as Element);
    order.forEach((element, index) => expect(element, `slot ${index}`).not.toBeNull());
    for (let index = 1; index < order.length; index += 1) expect(before(order[index - 1], order[index]), `slot ${index} follows slot ${index - 1}`).toBe(true);
  });

  it("puts steps, activity, tabs and toolbar in one sticky band that covers the gutters, and the header and the headline outside it", () => {
    const { container } = render(full);
    const band = container.querySelector("[data-page-chrome]") as HTMLElement;
    expect(band).toHaveClass("sticky", "top-0", "z-sticky", "-mx-4", "px-4", "md:-mx-6", "md:px-6", "bg-bg");
    for (const inside of ["[data-step-rail]", "[data-activity]", "[role=tablist]", "[data-toolbar]"]) expect(band.querySelector(inside), inside).not.toBeNull();
    expect(band.querySelector("[data-page-header], [data-headline], [data-page-body]")).toBeNull();
  });

  it("omits an empty toolbar row while retaining tab navigation (DS22.4)", () => {
    const { container, rerender } = render(<PageShell title="页" tabs={tabs} toolbar={toolbar}><p>正文</p></PageShell>);
    expect(container.querySelector("[data-toolbar]")?.parentElement).toHaveClass("min-h-11");
    rerender(<PageShell title="页" tabs={{ ...tabs, value: "plan" }} toolbar={null}><p>正文</p></PageShell>);
    expect(container.querySelector("[data-toolbar]")).toBeNull();
    const reserved = container.querySelector("[data-page-chrome] > [aria-hidden='true']");
    expect(reserved).toBeNull();
    rerender(<PageShell title="页" tabs={{ ...tabs, value: "plan" }}><p>正文</p></PageShell>);
    expect(container.querySelector("[data-page-chrome] > [aria-hidden='true']")).toBeNull();
  });

  it("is a page with no band at all when it fills no band slot, and renders as it did", () => {
    const { container } = render(<PageShell title="记忆"><p>内容</p></PageShell>);
    expect(container.querySelector("[data-page-chrome]")).toBeNull();
    expect(container.querySelector("[data-page-body]")).toHaveClass("mt-6");
  });

  it("makes the body the tab panel, labelled by the open tab", () => {
    const { container } = render(<PageShell title="页" tabs={tabs}><p>正文</p></PageShell>);
    const body = container.querySelector("[data-page-body]") as HTMLElement;
    expect(body).toHaveAttribute("role", "tabpanel");
    expect(body).toHaveAttribute("id", "tab-panel");
    expect(body).toHaveAttribute("aria-labelledby", "tab-panel-tab-overview");
    expect(screen.getByRole("tab", { name: "总览" })).toHaveAttribute("id", "tab-panel-tab-overview");
  });

  it("draws the scope after the title, in the header", () => {
    const { container } = render(full);
    const header = container.querySelector("[data-page-header]") as HTMLElement;
    const heading = screen.getByRole("heading", { level: 1, name: "信尔美" });
    const scope = screen.getByRole("button", { name: "范围：项目 P" });
    expect(header).toContainElement(scope);
    expect(before(heading, scope)).toBe(true);
  });

  it("lets the title take the room the actions leave, and never shrinks the actions", () => {
    const { container } = render(<PageShell title="一个很长很长很长很长很长的标题" actions={<button type="button">问这条证据</button>}><p>x</p></PageShell>);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveClass("min-w-0", "line-clamp-2");
    expect(screen.getByRole("button", { name: "问这条证据" }).parentElement).toHaveClass("shrink-0");
    expect(container.querySelector("[data-page-header]")).toHaveClass("flex-wrap");
  });

  it("sets a reader's title in the document rung", () => {
    render(<PageShell title="一张证据卡" titleVariant="document" width="read"><p>x</p></PageShell>);
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("text-doc-title");
  });

  it("publishes the band's height for what sticks below it, makes it the scroll padding, and takes it back with the band", () => {
    const { container, rerender, unmount } = render(<PageShell title="页" tabs={tabs}><p>x</p></PageShell>);
    const scroller = container.querySelector("[data-page-scroll]") as HTMLElement;
    expect(scroller).toHaveClass("overflow-y-auto", "scroll-pt-[var(--page-chrome-h,0px)]");
    expect(scroller.style.getPropertyValue("--page-chrome-h")).toBe("0px");
    rerender(<PageShell title="页"><p>x</p></PageShell>);
    expect(scroller.style.getPropertyValue("--page-chrome-h")).toBe("");
    unmount();
  });

  describe("the hairline under the band", () => {
    let callback: IntersectionObserverCallback | null = null;
    afterEach(() => { vi.unstubAllGlobals(); callback = null; });
    const stub = () => {
      vi.stubGlobal("IntersectionObserver", class {
        constructor(cb: IntersectionObserverCallback) { callback = cb; }
        observe() {}
        disconnect() {}
        unobserve() {}
      });
    };
    // Held at the top of the scroll container: the band is no longer wholly inside the root shrunk by a pixel.
    const scrollPast = (container: HTMLElement) => {
      act(() => {
        callback?.([{ intersectionRatio: 0.97, boundingClientRect: { top: 0, bottom: 0 }, rootBounds: { top: 1 } } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      return container.querySelector("[data-page-chrome]") as HTMLElement;
    };

    it("is drawn once the header has scrolled away, when the band's last row has none of its own", () => {
      stub();
      const { container } = render(<PageShell title="页" tabs={tabs} toolbar={toolbar}><p>x</p></PageShell>);
      const band = container.querySelector("[data-page-chrome]") as HTMLElement;
      expect(band).not.toHaveAttribute("data-stuck");
      expect(band.className).toContain("after:opacity-0");
      expect(scrollPast(container)).toHaveAttribute("data-stuck");
    });

    it("is left to the tab row when that is the band's last row", () => {
      stub();
      const { container } = render(<PageShell title="页" tabs={tabs}><p>x</p></PageShell>);
      expect(scrollPast(container).className).not.toContain("after:opacity-0");
    });

    it("floats the opted-in return action outside the scroll viewport and returns focus to the title", () => {
      stub();
      vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      })));
      const { container } = render(<PageShell title="精选动态" fullWidthStickyChrome backToTop
        contextBar={<input aria-label="搜索" />}>动态列表</PageShell>);
      const scroll = container.querySelector<HTMLElement>("[data-page-scroll]")!;
      scroll.scrollTo = vi.fn();
      expect(screen.queryByRole("button", { name: "回到顶部" })).not.toBeInTheDocument();
      scrollPast(container);
      const action = screen.getByRole("button", { name: "回到顶部" });
      expect(scroll).not.toContainElement(action);
      fireEvent.click(action);
      expect(scroll.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
      expect(screen.getByRole("heading", { name: "精选动态", level: 1 })).toHaveFocus();
      act(() => {
        callback?.([{ intersectionRatio: 1, boundingClientRect: { top: 24 }, rootBounds: { top: 0 } } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(screen.queryByRole("button", { name: "回到顶部" })).not.toBeInTheDocument();
    });

    it("measures opt-in full-width chrome against its scroll viewport and shares its stuck state with the context", () => {
      stub();
      let available = 1180;
      const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function(this: HTMLElement) {
        return this.hasAttribute("data-page-scroll") ? available : 0;
      });
      const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function(this: HTMLElement) {
        return this.hasAttribute("data-page-chrome") ? 56 : 0;
      });
      const sizes: { publish: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
      vi.stubGlobal("ResizeObserver", class {
        observe = vi.fn(); disconnect = vi.fn();
        constructor(publish: () => void) { sizes.push({ publish, observe: this.observe, disconnect: this.disconnect }); }
      });
      try {
        const { container, rerender, unmount } = render(<PageShell title="动态" fullWidthStickyChrome
          contextBar={stuck => <button>{stuck ? "紧凑警示" : "展开警示"}</button>}><input aria-label="草稿" defaultValue="保留" /></PageShell>);
        const scroll = container.querySelector<HTMLElement>("[data-page-scroll]")!;
        const band = container.querySelector<HTMLElement>("[data-page-chrome]")!;
        const input = screen.getByRole("textbox", { name: "草稿" });
        const observer = sizes.find(size => size.observe.mock.calls.some(([element]) => element === scroll))!;
        expect(observer).toBeDefined();
        expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("1180px");
        expect(scroll.style.getPropertyValue("--page-chrome-h")).toBe("56px");
        expect(band).not.toHaveAttribute("data-stuck");
        expect(band.className).not.toContain("after:opacity-0");
        expect(screen.getByRole("button", { name: "展开警示" })).toBeInTheDocument();
        available = 940;
        act(() => observer.publish());
        expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("940px");
        expect(scrollPast(container)).toHaveAttribute("data-stuck");
        expect(screen.getByRole("button", { name: "紧凑警示" })).toBeInTheDocument();
        expect(screen.getByRole("textbox", { name: "草稿" })).toBe(input);
        rerender(<PageShell title="动态" contextBar={<button>普通上下文</button>}><input aria-label="草稿" defaultValue="保留" /></PageShell>);
        expect(container.querySelector("[data-page-chrome]")).toBe(band);
        expect(band).not.toHaveAttribute("data-full-width-sticky-chrome");
        expect(band.className).toContain("after:opacity-0");
        expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("");
        expect(scroll.style.getPropertyValue("--page-chrome-h")).toBe("56px");
        expect(observer.disconnect).toHaveBeenCalledOnce();
        unmount();
      } finally { width.mockRestore(); height.mockRestore(); }
    });

    it("updates full-width viewport measurement on window resize without ResizeObserver and releases it on unmount", () => {
      vi.stubGlobal("ResizeObserver", undefined);
      let available = 800;
      const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function(this: HTMLElement) {
        return this.hasAttribute("data-page-scroll") ? available : 0;
      });
      try {
        const { container, unmount } = render(<PageShell title="动态" fullWidthStickyChrome contextBar={<p>内容</p>}>结果</PageShell>);
        const scroll = container.querySelector<HTMLElement>("[data-page-scroll]")!;
        expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("800px");
        available = 390;
        act(() => { window.dispatchEvent(new Event("resize")); });
        expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("390px");
        unmount();
        expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("");
        act(() => { window.dispatchEvent(new Event("resize")); });
        expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("");
      } finally { width.mockRestore(); }
    });

    it("keeps one stationary sticky threshold while full-width chrome compacts or resizes", () => {
      let observed: Element | undefined;
      const intersections: IntersectionObserverInit[] = [];
      vi.stubGlobal("IntersectionObserver", class {
        constructor(cb: IntersectionObserverCallback, options: IntersectionObserverInit) { callback = cb; intersections.push(options); }
        observe(element: Element) { observed = element; }
        disconnect() {}
      });
      let publish = () => {};
      vi.stubGlobal("ResizeObserver", class {
        constructor(measure: () => void) { publish = measure; }
        observe() {}
        disconnect() {}
      });
      let chromeHeight = 120;
      const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function(this: HTMLElement) {
        return this.hasAttribute("data-page-chrome") ? chromeHeight : 0;
      });
      const emit = (bottom: number, ratio: number) => act(() => {
        callback?.([{ target: observed, intersectionRatio: ratio, boundingClientRect: { top: bottom - 1, bottom }, rootBounds: { top: 0 } } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      try {
        const { container, rerender } = render(<PageShell title="动态" width="wide" fullWidthStickyChrome
          contextBar={stuck => <span>{stuck ? "紧凑警示" : "展开警示"}</span>}>结果</PageShell>);
        const scroll = container.querySelector<HTMLElement>("[data-page-scroll]")!;
        const band = container.querySelector<HTMLElement>("[data-page-chrome]")!;
        const anchor = container.querySelector("[data-page-chrome-anchor]");
        expect(observed).toBe(anchor);
        expect(anchor).not.toBe(band);
        expect(intersections.at(-1)).toMatchObject({ root: scroll, rootMargin: "0px", threshold: [1] });
        expect(scroll).toHaveClass("[overflow-anchor:none]");
        expect(container.querySelector(".mx-auto")).toHaveClass("min-[1440px]:max-w-wide-max");
        expect(band.className).not.toContain("data-[stuck]:bg-surface");
        emit(1, 1);
        expect(band).not.toHaveAttribute("data-stuck");
        scroll.scrollTop = 160;
        emit(0, 0);
        expect(screen.getByText("紧凑警示")).toBeInTheDocument();
        chromeHeight = 48;
        for (let round = 0; round < 3; round++) {
          act(() => publish());
          emit(0, 0);
          expect(band).toHaveAttribute("data-stuck");
          expect(scroll.style.getPropertyValue("--page-chrome-h")).toBe("48px");
          expect(scroll.scrollTop).toBe(160);
        }
        emit(1, 1);
        chromeHeight = 120;
        act(() => publish());
        emit(1, 1);
        expect(band).not.toHaveAttribute("data-stuck");
        expect(screen.getByText("展开警示")).toBeInTheDocument();
        rerender(<PageShell title="动态" width="wide" contextBar={<span>普通上下文</span>}>结果</PageShell>);
        expect(observed).toBe(band);
        expect(container.querySelector("[data-page-chrome-anchor]")).toBeNull();
        expect(scroll).not.toHaveClass("[overflow-anchor:none]");
        expect(container.querySelector(".mx-auto")).not.toHaveClass("min-[1440px]:max-w-wide-max");
      } finally { height.mockRestore(); }
    });
  });

  it("warns, in development, that a page has one row of views: tabs and a toolbar's views are both set", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<PageShell title="页" tabs={tabs} toolbar={{ views: { label: "视图", items: [{ value: "a", label: "A" }], value: "a", onChange: () => {} } }}><p>x</p></PageShell>);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("one view-switch row"));
    warn.mockRestore();
  });
});

describe("PageShell secondary navigation", () => {
  const navigation = { label: "专区导航", items: [{ value: "recommended", label: "推荐" }, { value: "library", label: "卡片库" }], value: "library", onChange: () => {} };
  const tabs = { label: "动态视图", items: [{ value: "zones", label: "证据专区" }], value: "zones", onChange: () => {}, panelId: "zone-panel" };
  const toolbar = { label: "专区筛选与搜索", search: { label: "搜索", value: "", onChange: () => {}, placeholder: "搜索" } };

  it("keeps primary tabs above a separate rail and the scoped toolbar before its body", () => {
    const { container } = render(<PageShell title="前沿动态" tabs={tabs} toolbar={toolbar} navigation={navigation}><p>专区列表</p></PageShell>);
    const nav = screen.getByRole("navigation", { name: "专区导航" });
    const band = container.querySelector("[data-page-chrome]")!;
    const controls = container.querySelector<HTMLElement>("[data-toolbar]")!;
    const body = container.querySelector("[data-page-body]")!;
    expect(band).toContainElement(screen.getByRole("tablist", { name: "动态视图" }));
    expect(band).not.toContainElement(nav);
    expect(controls).not.toContainElement(nav);
    expect(body).not.toContainElement(controls);
    expect(controls.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelectorAll("[data-page-body]")).toHaveLength(1);
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(body).toHaveAttribute("aria-labelledby", "zone-panel-tab-zones");
  });

  it("folds navigation by the available column width and leaves the full body available", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
    try {
      const { container } = render(<PageShell title="前沿动态" tabs={tabs} toolbar={toolbar} navigation={navigation}><p>专区列表</p></PageShell>);
      const trigger = screen.getByRole("button", { name: "专区导航：卡片库" });
      expect(container.querySelector("[data-page-chrome]")).toContainElement(trigger);
      expect(container.querySelector("[data-page-navigation=rail]")).toBeNull();
      expect(screen.getByText("专区列表")).toBeVisible();
      expect(container.querySelectorAll("[data-toolbar]")).toHaveLength(1);
    } finally { width.mockRestore(); }
  });

  it("accounts for primary and scoped sticky rows in scroll padding, and cleans up when navigation disappears", () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function(this: HTMLElement) {
      return this.hasAttribute("data-page-chrome") ? 40 : this.hasAttribute("data-page-section-controls") ? 52 : 0;
    });
    try {
      const { container, rerender } = render(<PageShell title="前沿动态" tabs={tabs} toolbar={toolbar} navigation={navigation}><p>专区列表</p></PageShell>);
      const scroller = container.querySelector("[data-page-scroll]") as HTMLElement;
      expect(scroller.style.getPropertyValue("--page-primary-chrome-h")).toBe("40px");
      expect(scroller.style.getPropertyValue("--page-chrome-h")).toBe("92px");
      rerender(<PageShell title="前沿动态" tabs={tabs} toolbar={toolbar}><p>普通动态</p></PageShell>);
      expect(scroller.style.getPropertyValue("--page-primary-chrome-h")).toBe("");
      expect(scroller.style.getPropertyValue("--page-chrome-h")).toBe("40px");
      expect(container.querySelector("[data-page-chrome]")).toContainElement(container.querySelector("[data-toolbar]"));
    } finally { height.mockRestore(); }
  });
});

it("reserves a separate dock viewport so scrolling content never passes behind conversation controls", () => {
  const { container } = render(<PageShell title="研究" dock={<button>打开对话</button>}><button>查看结果</button></PageShell>);
  const scroll = container.querySelector('[data-page-scroll]')!;
  const dock = container.querySelector('[data-page-dock]')!;
  expect(scroll.contains(screen.getByRole('button', { name: '查看结果' }))).toBe(true);
  expect(scroll.contains(dock)).toBe(false);
  expect(scroll.parentElement).toBe(dock.parentElement);
  expect(scroll.nextElementSibling).toBe(dock);
  expect(dock.contains(screen.getByRole('button', { name: '打开对话' }))).toBe(true);
});

it("reattaches chrome observers when adding or removing the dock changes the viewport geometry", () => {
  const intersections: { root: Element | Document | null | undefined; disconnect: ReturnType<typeof vi.fn>; observe: ReturnType<typeof vi.fn> }[] = [];
  const sizes: { disconnect: ReturnType<typeof vi.fn>; observe: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal('IntersectionObserver', class {
    disconnect = vi.fn(); observe = vi.fn();
    constructor(_callback: unknown, options: IntersectionObserverInit) { intersections.push({ root: options.root, disconnect: this.disconnect, observe: this.observe }); }
  });
  vi.stubGlobal('ResizeObserver', class {
    disconnect = vi.fn(); observe = vi.fn();
    constructor() { sizes.push(this); }
  });
  try {
    const tabs = { label: '结果', value: 'one', items: [{ value: 'one', label: '结果' }], onChange: () => {} };
    const view = (dock?: React.ReactNode) => <PageShell title="页" tabs={tabs} dock={dock}>结果</PageShell>;
    const { container, rerender } = render(view(<button>对话</button>));
    for (const dock of [undefined, <button key="dock">对话</button>]) {
      const previous = intersections.at(-1)!;
      const oldSize = sizes.at(-1)!;
      rerender(view(dock));
      expect(previous.disconnect).toHaveBeenCalledOnce();
      expect(oldSize.disconnect).toHaveBeenCalledOnce();
      const scroll = container.querySelector('[data-page-scroll]');
      const band = container.querySelector('[data-page-chrome]');
      expect(intersections.at(-1)!.root).toBe(scroll);
      expect(intersections.at(-1)!.observe).toHaveBeenCalledWith(band);
      expect(sizes.at(-1)!.observe).toHaveBeenCalledWith(band);
      expect((scroll as HTMLElement).style.getPropertyValue('--page-chrome-h')).toBe('0px');
    }
  } finally { vi.unstubAllGlobals(); }
});


it("preserves child drafts, DOM identity and scroll position while the dock toggles", () => {
  const view = (dock?: React.ReactNode) => <PageShell title="研究" dock={dock}><input aria-label="草稿" defaultValue="原稿" /></PageShell>;
  const { container, rerender } = render(view(<button>对话</button>));
  const input = screen.getByRole('textbox', { name: '草稿' }) as HTMLInputElement;
  input.value = '未发送的修改';
  const scroll = container.querySelector('[data-page-scroll]') as HTMLElement;
  scroll.scrollTop = 120;
  for (const dock of [undefined, <button key="dock">对话</button>]) {
    rerender(view(dock));
    expect(screen.getByRole('textbox', { name: '草稿' })).toBe(input);
    expect(input.value).toBe('未发送的修改');
    expect(container.querySelector('[data-page-scroll]')).toBe(scroll);
    expect(scroll.scrollTop).toBe(120);
  }
});

it("expands full-width sticky chrome with an aside column and reveals stickyActions only while stuck", () => {
  let callback: IntersectionObserverCallback | undefined;
  let observed: Element | undefined;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(cb: IntersectionObserverCallback) { callback = cb; }
    observe(element: Element) { observed = element; }
    disconnect() {}
  });
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function(this: HTMLElement) {
    return this.hasAttribute("data-page-scroll") ? 1320 : 0;
  });
  try {
    const { container } = render(
      <PageShell
        title="文章"
        fullWidthStickyChrome
        toolbar={{ label: "阅读视图", views: { label: "切换", items: [{ value: "ai", label: "速读" }, { value: "text", label: "正文" }], value: "ai", onChange: () => {} } }}
        stickyLeading={<button type="button" aria-label="返回前沿动态">‹</button>}
        stickyActions={<button type="button">吸顶研究</button>}
        aside={<div>右侧栏</div>}
        asideLabel="侧栏"
      >
        <p>正文内容</p>
      </PageShell>,
    );
    const scroll = container.querySelector<HTMLElement>("[data-page-scroll]")!;
    const band = container.querySelector<HTMLElement>("[data-page-chrome]")!;
    const aside = screen.getByRole("complementary", { name: "侧栏" });
    expect(scroll.style.getPropertyValue("--page-scroll-width")).toBe("1320px");
    expect(band).toHaveAttribute("data-full-width-sticky-chrome");
    expect(aside.className).toContain("lg:top-[calc(var(--page-chrome-h,0px)+1rem)]");
    expect(screen.queryByRole("button", { name: "返回前沿动态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "吸顶研究" })).not.toBeInTheDocument();
    act(() => {
      callback?.([{ target: observed, intersectionRatio: 0, boundingClientRect: { top: -10, bottom: -9 }, rootBounds: { top: 0 } } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(band).toHaveAttribute("data-stuck");
    expect(screen.getByRole("button", { name: "返回前沿动态" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "吸顶研究" })).toBeInTheDocument();
  } finally {
    width.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("keeps a module's single project context in measured sticky chrome", () => {
  const { container } = render(<PageShell title="AI 表现" contextBar={<button>选择整个项目</button>}><p>结果</p></PageShell>);
  const band = container.querySelector('[data-page-chrome]');
  expect(band).toHaveClass('sticky', 'top-0');
  expect(band).toContainElement(screen.getByRole('button', { name: '选择整个项目' }));
  expect(band).not.toContainElement(screen.getByRole('heading', { name: 'AI 表现' }));
  expect(container.querySelectorAll('[data-page-context]')).toHaveLength(1);
});
