import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvimedSearchCategory, EvimedSearchDetail } from "@/lib/evimedSearchClient";
import { EvimedSearchReader, EvimedSearchReaderSkeleton } from "./EvimedSearchReader";
import { searchDetailFacts, structuredAbstract } from "./evimedReaderContent";

const viewport = vi.hoisted(() => ({ wide: true }));
vi.mock("@/lib/useMediaQuery", async original => ({ ...await original<typeof import("@/lib/useMediaQuery")>(), useWide: () => viewport.wide }));
const detail: EvimedSearchDetail = {
  title: "A long original study title", source: "Journal of Research", subtitle: "Journal of Research",
  url: "https://example.org/original", doi: "10.1234/research",
  metadata: [{ label: "期刊", value: "Journal of Research" }, { label: "发布日期", value: "2026" }],
  sections: [{ title: "摘要", text: "Introduction: An existing question. Methods: We enrolled 170 patients. Results: 95% CI: 1.299–1.467. Conclusions: Further research is needed." }],
};
function open(category: EvimedSearchCategory = "literature", data = detail) {
  return render(<MemoryRouter><EvimedSearchReader category={category} detail={data}
    backTo="/app/search/literature?q=heart&page=2" onSearch={vi.fn()} onCollectedChange={vi.fn()} /></MemoryRouter>);
}
afterEach(() => { viewport.wide = true; vi.restoreAllMocks(); });

describe("medical search readers", () => {
  it.each(["literature", "guidelines"] as const)("typesets single numeric %s references without changing source text or inventing links", category => {
    const text = "既往研究[1][2]提示需要进一步验证。 Previous studies [12] report similar findings.\n\n95% CI [0.71, 1.23]; 范围 [1, 2]、[1–3]；样本 [n=20]。\n\n[1] Original bibliography entry.";
    const { container } = open(category, { ...detail, sections: [{ title: "正文", text }] });
    const article = screen.getByRole("article");
    expect([...container.querySelectorAll("[data-reader-citation]")].map(node => node.textContent)).toEqual(["[1]", "[2]", "[12]"]);
    expect([...article.querySelectorAll("p")].map(node => node.textContent).join("\n\n")).toBe(text);
    expect(within(article).queryByRole("button")).toBeNull();
    expect(within(article).queryByRole("link")).toBeNull();
  });

  it.each(["drugs", "trials"] as const)("keeps numeric brackets literal in %s", category => {
    const { container } = open(category, { ...detail, sections: [{ title: "正文", text: "Original record [1][2]." }] });
    expect(container.querySelector("sup")).toBeNull();
    expect(screen.getByText("Original record [1][2].")).toBeInTheDocument();
  });

  it("leaves ambiguous bracket syntax and links unchanged in prose", () => {
    const text = "Record [0] [01] [2026] [-1] [1.2] [95%] [[3]] [outer [1] inner] [ [1] ] \\[1] [4](https://example.org) [5][source] [source][6] https://example.org/[7] www.example.org/[8].";
    const { container } = open("literature", { ...detail, sections: [{ title: "正文", text }] });
    expect(container.querySelector("sup")).toBeNull();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it.each(["literature", "guidelines", "drugs", "trials"] as const)("loads %s in a document frame without fabricated actions or navigation", category => {
    const { container } = render(<MemoryRouter><EvimedSearchReaderSkeleton category={category} backTo="/app/search/literature?q=heart&page=2" /></MemoryRouter>);
    expect(screen.getByRole("status", { name: "正在读取详情" })).toBeInTheDocument();
    const heading = screen.getByRole("heading", { name: "正在读取详情", level: 1 });
    expect(heading).toHaveClass("text-doc-title");
    expect(heading.closest("[data-reader-frame]")).toHaveAttribute("aria-busy", "true");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "返回" })).toHaveAttribute("href", "/app/search/literature?q=heart&page=2");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("list", { name: "检索结果" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "阅读辅助" })).toBeInTheDocument();
    expect(container.querySelector("article")).toHaveAttribute("aria-hidden", "true");
  });

  it.each([true, false])("uses the same document, action, information and body slots after loading (wide=%s)", async wide => {
    viewport.wide = wide;
    const { container, rerender } = render(<MemoryRouter><EvimedSearchReaderSkeleton category="literature" backTo="/app/search/literature" /></MemoryRouter>);
    const header = container.querySelector("[data-page-header]")!;
    const actions = container.querySelector("[data-reader-actions]")!;
    const article = container.querySelector("article")!;
    expect(header.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(actions.compareDocumentPosition(article) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector("[data-reader-information]")).toBeInTheDocument();
    expect(Boolean(screen.queryByRole("complementary", { name: "阅读辅助" }))).toBe(wide);

    rerender(<MemoryRouter><EvimedSearchReader category="literature" detail={detail} backTo="/app/search/literature"
      onSearch={vi.fn()} onCollectedChange={vi.fn()} /></MemoryRouter>);
    expect(screen.queryByRole("status", { name: "正在读取详情" })).toBeNull();
    expect(container.querySelector("[data-reader-frame]")).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(detail.title);
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("text-doc-title");
    const settledActions = container.querySelector("[data-reader-actions]")!;
    const settledArticle = screen.getByRole("article", { name: "文献详情" });
    expect(container.querySelector("[data-page-header]")!.compareDocumentPosition(settledActions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(settledActions.compareDocumentPosition(settledArticle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(Boolean(screen.queryByRole("complementary", { name: "阅读辅助" }))).toBe(wide);
    expect(screen.getAllByRole("heading", { name: "文献信息" })).toHaveLength(1);
    expect(await screen.findByText("95% CI: 1.299–1.467.")).toBeInTheDocument();
  });

  it("only offers return to top after the reading pane scrolls and restores keyboard focus when it hides", async () => {
    open();
    const back = screen.getByRole("link", { name: "返回" });
    const scroller = back.closest<HTMLElement>(".overflow-y-auto")!;
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();
    fireEvent.scroll(screen.getByRole("complementary"), { target: { scrollTop: 80 } });
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();
    fireEvent.scroll(scroller, { target: { scrollTop: 150 } });
    expect(screen.getByRole("button", { name: "回到顶部" })).toBeVisible();
    back.parentElement!.scrollIntoView = () => fireEvent.scroll(scroller, { target: { scrollTop: 0 } });
    await userEvent.click(screen.getByRole("button", { name: "回到顶部" }));
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();
    expect(back).toHaveFocus();
    fireEvent.scroll(scroller, { target: { scrollTop: 50 } });
    expect(screen.getByRole("button", { name: "回到顶部" })).toBeVisible();
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } });
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();
  });

  it("navigates the actual abstract headings, preserves numerical content and moves keyboard focus", async () => {
    open();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveClass("line-clamp-2");
    const nav = await screen.findByRole("navigation", { name: "本页目录" });
    expect(within(nav).getAllByRole("button").map(button => button.textContent)).toEqual(["摘要", "Introduction", "Methods", "Results", "Conclusions"]);
    expect(screen.getByText("95% CI: 1.299–1.467.")).toBeInTheDocument();
    const heading = screen.getByRole("heading", { name: "Results", level: 3 });
    const scroll = vi.fn(); heading.scrollIntoView = scroll;
    await userEvent.click(within(nav).getByRole("button", { name: "Results" }));
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(heading).toHaveFocus();
    expect(within(nav).getByRole("button", { name: "Results" })).toHaveAttribute("aria-current", "location");
    expect(screen.getAllByText("Journal of Research")).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: "打开原文" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "返回" })).toHaveAttribute("href", "/app/search/literature?q=heart&page=2");
  });

  it("folds the drug outline above the body on narrow screens and keeps every section accessible", async () => {
    viewport.wide = false;
    open("drugs", { ...detail, sections: [
      { title: "适应症", text: "First paragraph.\n\nSecond paragraph." },
      { title: "警告", text: "<script>untrusted</script>\nDo not omit this warning." },
      { title: "用法用量", text: "Original directions." },
    ] });
    expect(screen.queryByRole("complementary")).toBeNull();
    const disclosure = screen.getByText("本页目录 · 3 节").closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    await userEvent.click(screen.getByText("本页目录 · 3 节"));
    const nav = screen.getByRole("navigation", { name: "本页目录" });
    await userEvent.click(within(nav).getByRole("button", { name: "警告" }));
    expect(screen.getByRole("heading", { name: "警告", level: 2 })).toHaveFocus();
    expect(screen.getByText("First paragraph.").tagName).toBe("P");
    expect(screen.getByText("Second paragraph.").tagName).toBe("P");
    expect(screen.getByText(/<script>untrusted/)).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getAllByRole("heading", { name: "药品信息" })).toHaveLength(1);
  });

  it.each([
    ["literature", "这篇文献暂无可阅读的摘要。"],
    ["guidelines", "这份指南暂无可阅读的正文或内容简介。"],
    ["drugs", "这份说明书暂无可阅读的章节。"],
  ] as const)("uses an accurate empty state for %s and no unsafe source link", (category, message) => {
    open(category, { ...detail, sections: [{ title: "empty", text: " " }], url: "javascript:alert(1)", doi: null });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "打开原文" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "本页目录" })).toBeNull();
  });

  it("preserves guideline structure instead of treating its prose as an abstract", () => {
    open("guidelines");
    expect(screen.getByText(detail.sections[0].text)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Methods" })).toBeNull();
  });

  it("refreshes outline targets when the responsive shell reparents the article", async () => {
    const view = open();
    viewport.wide = false;
    view.rerender(<MemoryRouter><EvimedSearchReader category="literature" detail={detail}
      backTo="/app/search/literature" onSearch={vi.fn()} onCollectedChange={vi.fn()} /></MemoryRouter>);
    await userEvent.click(screen.getByText("本页目录 · 5 节"));
    await userEvent.click(within(screen.getByRole("navigation", { name: "本页目录" })).getByRole("button", { name: "Results" }));
    expect(screen.getByRole("heading", { name: "Results", level: 3 })).toHaveFocus();
    expect(screen.getAllByRole("heading", { name: "文献信息" })).toHaveLength(1);
  });
});

describe("embedded collection readers", () => {
  it("uses the actual pane width for compact facts and keeps its complete h2 and library action", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(620);
    const add = vi.fn();
    const { container } = render(<MemoryRouter><EvimedSearchReader category="literature" detail={{ ...detail, actionRef: "paper-action", collected: true }}
      mode="pane" backTo="/app/files?view=collections&category=literature" onSearch={vi.fn()} onCollectedChange={vi.fn()}
      libraryAction={<button onClick={add}>加入资料</button>} /></MemoryRouter>);
    const title = screen.getByRole("heading", { name: detail.title, level: 2 });
    expect(title).not.toHaveClass("line-clamp-2");
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(container.querySelector("[data-page-header]")).toBeNull();
    expect(container.querySelector("[data-page-body]")).toBeNull();
    expect(screen.queryByRole("link", { name: "返回" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "阅读辅助" })).toBeNull();
    const actions = container.querySelector("[data-reader-actions]") as HTMLElement;
    expect(actions).toContainElement(screen.getByRole("button", { name: "已收藏" }));
    expect(actions).toContainElement(screen.getByRole("heading", { name: "文献信息" }));
    expect(actions).not.toContainElement(screen.getByRole("button", { name: "加入资料" }));
    expect(container.querySelector("[data-reader-heading]")).toContainElement(screen.getByRole("button", { name: "加入资料" }));
    await userEvent.click(screen.getByRole("button", { name: "加入资料" }));
    expect(add).toHaveBeenCalledOnce();
    expect(container.querySelector("[data-reader-scroll]")).toHaveClass("overflow-y-auto", "h-full");
  });

  it("uses an information rail only when the pane itself has room, independently of the viewport flag", () => {
    viewport.wide = false;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1100);
    render(<MemoryRouter><EvimedSearchReader category="literature" detail={detail} mode="pane"
      backTo="/app/files?view=collections" onSearch={vi.fn()} onCollectedChange={vi.fn()} /></MemoryRouter>);
    const rail = screen.getByRole("complementary", { name: "阅读辅助" });
    expect(within(rail).getByRole("heading", { name: "文献信息" })).toBeInTheDocument();
    expect(within(rail).getByRole("navigation", { name: "本页目录" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "文献信息" })).toHaveLength(1);
    expect(screen.getByRole("article", { name: "文献详情" })).toBeInTheDocument();
  });

  it.each([620, 1100])("shares the pane heading, action, facts and article slots across loading and content at %spx", width => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    const { container, rerender } = render(<MemoryRouter><EvimedSearchReaderSkeleton category="literature" mode="pane"
      backTo="/app/files?view=collections" libraryAction={<button disabled>加入资料</button>} /></MemoryRouter>);
    const slots = () => ({ heading: container.querySelector("[data-reader-heading]"), actions: container.querySelector("[data-reader-actions]"),
      information: container.querySelector("[data-reader-information]"), article: container.querySelector("article") });
    const pending = slots();
    expect(screen.getByRole("status", { name: "正在读取详情" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "正在读取详情", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "加入资料" })).toBeDisabled();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(pending.heading!.compareDocumentPosition(pending.actions!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pending.actions!.compareDocumentPosition(pending.article!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pending.information).toBeInTheDocument();
    expect(pending.article).toHaveAttribute("aria-hidden", "true");
    expect(Boolean(screen.queryByRole("complementary", { name: "阅读辅助" }))).toBe(width >= 1024);
    rerender(<MemoryRouter><EvimedSearchReader category="literature" detail={detail} mode="pane" backTo="/app/files?view=collections"
      onSearch={vi.fn()} onCollectedChange={vi.fn()} libraryAction={<button>加入资料</button>} /></MemoryRouter>);
    const ready = slots();
    expect(ready.actions).toHaveClass(...pending.actions!.className.split(" "));
    expect(ready.heading!.compareDocumentPosition(ready.actions!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ready.actions!.compareDocumentPosition(ready.article!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ready.information).toBeInTheDocument();
    expect(ready.article).not.toHaveAttribute("aria-hidden");
    expect(screen.queryByRole("status", { name: "正在读取详情" })).toBeNull();
    expect(Boolean(screen.queryByRole("complementary", { name: "阅读辅助" }))).toBe(width >= 1024);
  });

  it("keeps outline focus in the article and returns to the pane title without scrolling its host", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(620);
    const { container } = render(<MemoryRouter><EvimedSearchReader category="literature" detail={detail} mode="pane"
      backTo="/app/files?view=collections" onSearch={vi.fn()} onCollectedChange={vi.fn()} /></MemoryRouter>);
    const scroller = container.querySelector<HTMLElement>("[data-reader-scroll]")!;
    const title = screen.getByRole("heading", { name: detail.title, level: 2 });
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();
    await userEvent.click(screen.getByText("本页目录 · 5 节"));
    const results = screen.getByRole("heading", { name: "Results", level: 3 });
    results.scrollIntoView = vi.fn();
    await userEvent.click(within(screen.getByRole("navigation", { name: "本页目录" })).getByRole("button", { name: "Results" }));
    expect(results).toHaveFocus();
    expect(results.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    fireEvent.scroll(scroller, { target: { scrollTop: 180 } });
    const top = screen.getByRole("button", { name: "回到顶部" });
    expect(top).toHaveClass("absolute");
    scroller.scrollTo = vi.fn(() => { fireEvent.scroll(scroller, { target: { scrollTop: 0 } }); });
    await userEvent.click(top);
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(title).toHaveFocus();
    expect(screen.queryByRole("button", { name: "回到顶部" })).toBeNull();
  });
});

describe("source-preserving presentation", () => {
  it("only splits an abstract with explicit, non-repeating labels from its beginning", () => {
    for (const text of ["These are the Results: an example. Methods: more text.", "Methods: Only one label.", "Methods: One. Methods: Two.", "Methods: One. Results: "]) {
      expect(structuredAbstract(text)).toBeNull();
    }
    expect(structuredAbstract("目的：研究。\n方法：保留原文。\n结果：n=20，P<0.05。"))
      .toEqual([{ title: "目的", text: "研究。" }, { title: "方法", text: "保留原文。" }, { title: "结果", text: "n=20，P<0.05。" }]);
    expect(structuredAbstract("BACKGROUND\nA gap remains.\nAIM\nTo assess outcomes.\nMETHODS\nA prospective study."))
      .toEqual([{ title: "BACKGROUND", text: "A gap remains." }, { title: "AIM", text: "To assess outcomes." }, { title: "METHODS", text: "A prospective study." }]);
    expect(structuredAbstract("BACKGROUND\nA gap remains.\nMETHODS\nRESULTS\nOutcomes.")).toBeNull();
    expect(structuredAbstract("The background is unclear.\nMethods were reviewed.\nResults were recorded.")).toBeNull();
  });
  it("uses the named metadata field before a repeated subtitle and omits placeholders", () => {
    expect(searchDetailFacts({ ...detail, source: "N/A", subtitle: "Publisher", doi: null,
      metadata: [{ label: "发布机构", value: "Publisher" }, { label: "作者", value: "暂无信息" }] }))
      .toEqual([{ label: "发布机构", value: "Publisher" }]);
  });
});
