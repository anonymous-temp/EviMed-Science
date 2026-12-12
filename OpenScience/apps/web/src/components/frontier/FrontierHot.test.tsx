import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { FrontierHotEvent } from "@/lib/frontierClient";
import * as frontierClient from "@/lib/frontierClient";
import { HotBoard, HotPanel, HotPreview } from "./FrontierHot";

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const event = (rank: number, overrides: Partial<FrontierHotEvent> = {}): FrontierHotEvent => ({
  rank, id: `ev${rank}`, title: `俄罗斯鼠疫疫情：世界卫生组织的评估 ${rank}`, latest: null, sourceCount72h: 4, reportCount: 5, primary: null, hasPrimary: false,
  firstAt: ago(30), lastAt: ago(3), status: "developing", heat: 40 - rank, rankChange: null, badge: null,
  trend: [20, 22, 25, 27, 30].map((heat, index) => ({ at: ago(24 - index * 4), heat })), period: null, ...overrides,
});

it("shows the first three current events in the feed's hot panel", async () => {
  const openAll = vi.fn();
  const { rerender, container } = render(<MemoryRouter><HotPanel events={[event(1), event(2), event(3), event(4)]} onOpenAll={openAll} /></MemoryRouter>);
  const panel = screen.getByRole("region", { name: "当前热点" });
  expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
  expect(within(panel).getByRole("link", { name: /俄罗斯鼠疫疫情.*1/ })).toHaveAttribute("href", "/app/frontier/events/ev1");
  expect(within(panel).getByText("39 热度")).toBeInTheDocument();
  expect(within(panel).queryByRole("button", { name: /完整热榜/ })).not.toBeInTheDocument();
  await userEvent.click(within(panel).getByRole("button", { name: "当前热点" }));
  expect(openAll).toHaveBeenCalledOnce();
  rerender(<MemoryRouter><HotPanel events={[]} onOpenAll={openAll} /></MemoryRouter>);
  expect(container).toBeEmptyDOMElement();
});

it("keeps real active search topics visible when the current medical ranking is empty", async () => {
  const openAll = vi.fn();
  const topic = { id: "topic1", title: "疾病筛查的真实问题", question: "如何筛查？", peg: null, domain: "health-claim",
    domainLabel: "健康说法", surge: false, firstSeenAt: null, acceptedAt: null, status: "active" as const, itemCount: 0, overview: null };
  render(<MemoryRouter><HotPanel events={[]} topics={[topic]} onOpenAll={openAll} /></MemoryRouter>);
  const panel = screen.getByRole("region", { name: "热搜里的健康问题" });
  expect(within(panel).getByRole("link", { name: topic.title })).toHaveAttribute("href", "/app/frontier/topics/topic1");
  expect(within(panel).queryByText("实时医学热点")).not.toBeInTheDocument();
  await userEvent.click(within(panel).getByRole("button", { name: "热搜里的健康问题" }));
  expect(openAll).toHaveBeenCalledOnce();
});

describe("当前热点 preview", () => {
  it("opens the bounded preview and returns focus to its trigger on Escape", async () => {
    render(<MemoryRouter><HotPreview events={[event(1), event(2), event(3), event(4)]} onOpenAll={vi.fn()} /></MemoryRouter>);
    const trigger = screen.getByRole("button", { name: "当前热点" });
    expect(screen.queryByRole("dialog", { name: "当前热点" })).not.toBeInTheDocument();
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    const preview = screen.getByRole("dialog", { name: "当前热点" });
    expect(within(preview).getAllByRole("listitem")).toHaveLength(3);
    expect(within(preview).getByRole("button", { name: "完整热榜 ›" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("is not drawn at all when nothing is hot", () => {
    const { container } = render(<MemoryRouter><HotPreview events={[]} onOpenAll={vi.fn()} /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("热榜's rows on a phone", () => {
  const board = (events: FrontierHotEvent[]) => render(<MemoryRouter><HotBoard state={{ board: { window: "current", takenAt: ago(0.2), since: ago(72.2), events }, error: null }} onRetry={vi.fn()} /></MemoryRouter>);

  it("keeps a three-line headline without adding an image absent from the API", () => {
    board([event(1)]);
    const title = screen.getByText("俄罗斯鼠疫疫情：世界卫生组织的评估 1");
    expect(title).toHaveClass("line-clamp-3");
    expect(title).not.toHaveClass("truncate");
    expect(screen.getByRole("listitem").querySelector("img")).toBeNull();
    expect(screen.queryByText("主题配图")).toBeNull();
  });

  it("keeps the supplied trend visible on phones as well as wide cards", () => {
    board([event(1)]);
    const row = screen.getByRole("listitem");
    const heat = within(row).getByText("热度").closest("div")!;
    expect(heat).toHaveClass("flex", "items-center");
    expect(heat.querySelector(".max-sm\\:hidden")).toBeNull();
    expect(heat.querySelector("svg[data-sparkline] path")).not.toBeNull();
    expect(within(row).getByText("39")).toBeInTheDocument();
  });

  it("draws preserved readings even when a new event has no six-hour rank comparison", () => {
    board([event(1, {
      firstAt: ago(1), rankChange: null, badge: "new",
      trend: [{ at: ago(0.5), heat: 30 }, { at: ago(0.25), heat: 35 }, { at: ago(0), heat: 39 }],
    })]);
    const row = screen.getByRole("listitem");
    expect(row.querySelector("svg[data-sparkline] path")).not.toBeNull();
    expect(within(row).queryByText("暂无走势")).toBeNull();
  });

  it("keep the meta line whole: how many institutions, whether their own texts are among them", () => {
    board([event(1, { primary: "paper" })]);
    expect(screen.getByText(/4 家机构报道 · 含原始论文/)).toBeInTheDocument();
  });

  it("shows the supplied update once for leading current events, keeping every rank in order", () => {
    const events = [event(1, { latest: "新增两家机构发布数据" }), event(2), event(3), event(4, { latest: "后续进展" })];
    events[1].latest = events[1].title;
    board(events);
    const rows = within(screen.getByRole("list", { name: "热榜" })).getAllByRole("listitem");
    expect(rows.map(row => within(row).getByRole("link").textContent)).toEqual(events.map(item => item.title));
    expect(rows[0]).toHaveTextContent(events[0].latest!);
    expect(within(rows[1]).getAllByText(events[1].title)).toHaveLength(1);
    expect(rows[3]).not.toHaveTextContent(events[3].latest!);
  });
});

describe("热榜 with nothing on it", () => {
  // An empty list is a recipe with a way on (DESIGN.md rule 8): the full list is a link away, and the state that is still being
  // prepared says why there is nothing to press.
  it("has a mark, a title and the way to the full feed", () => {
    const { container } = render(<MemoryRouter><HotBoard state={{ board: { window: "current", takenAt: ago(0.2), since: ago(72.2), events: [] }, error: null }} onRetry={vi.fn()} /></MemoryRouter>);
    const empty = container.querySelector("[data-empty]") as HTMLElement;
    expect(empty.querySelector("svg")).not.toBeNull();
    expect(within(empty).getByText("暂无热点")).toBeInTheDocument();
    expect(within(empty).getByRole("link", { name: "看全部动态" })).toHaveAttribute("href", "/app/frontier?view=all");
    expect(within(empty).getByRole("link", { name: "查看本周热榜" })).toHaveAttribute("href", "/app/frontier?view=hot&window=week");
  });

  it("says why there is nothing to press while the board is being prepared", () => {
    const { container } = render(<MemoryRouter><HotBoard state={{ board: null, error: null }} onRetry={vi.fn()} /></MemoryRouter>);
    const empty = container.querySelector("[data-empty]") as HTMLElement;
    expect(empty).toHaveAttribute("data-reason");
    expect(within(empty).getByText("热榜还在准备")).toBeInTheDocument();
  });
});

it("keeps a historical ranking's period facts and event destination without inventing heat or a trend", () => {
  const historical = event(2, {
    id: "history/one", heat: null, trend: null,
    period: { institutions: 9, reports: 20, hoursOnList: 31, bestRank: 2 },
  });
  render(<MemoryRouter><HotBoard state={{ board: { window: "week", takenAt: ago(0.2), since: ago(168), events: [historical] }, error: null }} onRetry={vi.fn()} /></MemoryRouter>);
  expect(screen.getByRole("heading", { level: 2, name: "本周热榜" })).toBeInTheDocument();
  const ranking = screen.getByRole("list", { name: "热榜" });
  expect(ranking).toHaveTextContent("9 家机构报道 · 在榜 31 小时 · 最高第 2 名");
  expect(ranking).not.toHaveTextContent("4 家机构报道");
  expect(within(ranking).getByRole("link", { name: historical.title })).toHaveAttribute("href", "/app/frontier/events/history%2Fone");
  expect(within(ranking).queryByText("热度")).not.toBeInTheDocument();
  expect(ranking.querySelector("[data-sparkline]")).toBeNull();
});

it("supplements a sparse weekly ranking with separate selections from the same period", async () => {
  const ranked = event(1);
  const article = { url: "https://example.org/article", timelineAt: ago(4), source: { name: "医学期刊" }, selected: true };
  const items = [
    frontierClient.parseFrontierItem({ ...article, id: "ranked-article", title: "已上榜报道", event: ranked }),
    frontierClient.parseFrontierItem({ ...article, id: "weekly/story", title: "本周精选报道" }),
  ].filter((item): item is frontierClient.FrontierItem => item !== null);
  const read = vi.spyOn(frontierClient, "listFrontierItems").mockResolvedValueOnce({
    items, nextCursor: null, version: null, mode: "list", related: false, restarted: false,
  });
  try {
    render(<MemoryRouter><HotBoard state={{ board: { window: "week", takenAt: ago(0.2), since: ago(168), events: [ranked] }, error: null }} onRetry={vi.fn()} /></MemoryRouter>);
    const selections = await screen.findByRole("list", { name: "精选动态" });
    expect(read).toHaveBeenCalledWith({ view: "selected", window: "7d", limit: 12 });
    expect(within(screen.getByRole("list", { name: "热榜" })).getAllByRole("listitem")).toHaveLength(1);
    expect(within(selections).getByRole("link", { name: "本周精选报道" })).toHaveAttribute("href", "/app/frontier/items/weekly%2Fstory");
    expect(within(selections).queryByText("已上榜报道")).not.toBeInTheDocument();
    expect(within(selections).queryByText("热度")).not.toBeInTheDocument();
  } finally { read.mockRestore(); }
});

describe("热榜's 「新」 and 「升温」", () => {
  it("stand beside the title's link, not in it: a tag is a label and never part of a control", () => {
    render(<MemoryRouter><HotBoard state={{ board: { window: "current", takenAt: ago(0.2), since: ago(72.2), events: [event(1, { badge: "new" }), event(2, { badge: "warming" as FrontierHotEvent["badge"] })] }, error: null }} onRetry={vi.fn()} /></MemoryRouter>);
    for (const row of screen.getAllByRole("listitem")) {
      const tag = row.querySelector("[data-tag]");
      expect(tag).not.toBeNull();
      expect(tag!.closest("a, button")).toBeNull();
      // The rank/badge band precedes the headline and remains outside its link.
      expect(within(row).getByRole("link")).not.toContainElement(tag as HTMLElement);
      expect(within(row).getByRole("link").compareDocumentPosition(tag as HTMLElement) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    }
  });
});


it("shows popularity in neutral tags with readable words", () => {
  render(<MemoryRouter><HotBoard state={{ board: { window: "current", takenAt: ago(0.2), since: ago(72.2), events: [event(1, { badge: "new" }), event(2, { badge: "warming" as FrontierHotEvent["badge"] })] }, error: null }} onRetry={vi.fn()} /></MemoryRouter>);
  for (const text of ["新", "升温"]) {
    const tag = screen.getByText(text);
    expect(tag.className).not.toMatch(/(?:accent|warn|danger)/);
    expect(tag).toHaveClass("text-text-2");
  }
});
