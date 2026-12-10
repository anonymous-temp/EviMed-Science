import { optionalOpaqueRuntimeUiIntent } from "@/test/runtimeUiIntentAssertions";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useToastStore } from "@/lib/toast";
import { Toaster } from "@/components/ui/Toaster";
import { FrontierCard } from "./FrontierCard";
import { frontierItem } from "./__fixtures__/frontierItems";

const client = vi.hoisted(() => ({ fetchFrontierAbstractZh: vi.fn(), fetchFrontierItem: vi.fn(), addFrontierFollow: vi.fn() }));
vi.mock("@/lib/frontierClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/frontierClient")>()),
  ...client,
}));

// Creation uses a confirmed publisher permission; native feature gating stays in the real entry hook.
const zoneCreate = vi.hoisted(() => ({ allowed: true }));
vi.mock("@/components/evidence-zone/useEvidenceZoneCreatePermission", () => ({ useEvidenceZoneCreatePermission: () => ({ allowed: zoneCreate.allowed }) }));
beforeEach(() => { zoneCreate.allowed = true; });

function Probe() {
  const location = useLocation();
  const intent = optionalOpaqueRuntimeUiIntent(location.state);
  return <div data-testid="probe">{location.pathname}{location.search}|{intent?.kind}|{intent?.draft}{intent?.originReference ? `|origin:${intent.originReference.kind}:${intent.originReference.id}` : ""}</div>;
}

/** Where the router is, for a menu entry that stays on the page's own route (the directory is the same route with another query). */
function Here() {
  const location = useLocation();
  return <span data-testid="here">{location.pathname}{location.search}</span>;
}

function renderCard(item = frontierItem(), props: Partial<Parameters<typeof FrontierCard>[0]> = {}) {
  const handlers = { onStar: vi.fn(), onHide: vi.fn(), onSave: vi.fn(), onOpened: vi.fn(), onTag: vi.fn() };
  render(
    <MemoryRouter initialEntries={["/app/frontier"]}>
      <Routes>
        <Route path="/app/frontier" element={<ul><FrontierCard item={item} {...handlers} {...props} /></ul>} />
        <Route path="*" element={<Probe />} />
      </Routes>
      <Here />
      <Toaster />
    </MemoryRouter>,
  );
  return handlers;
}

const PARTS = { authority: 27, impact: 25, novelty: 18, relevance: 16 };
const scored = (overrides: Record<string, unknown> = {}) => frontierItem({ score: 86, scoreBand: "high", scoreParts: PARTS, ...overrides });

beforeEach(() => {
  client.fetchFrontierAbstractZh.mockReset();
  client.fetchFrontierItem.mockReset();
  useToastStore.setState({ toasts: [] });
});

describe("a card of the platform's own content", () => {
  it("says 「EviMed 出品」 beside the source, and says nothing of the kind on any other card", () => {
    renderCard(scored({ source: { id: "evimed-evidence", name: "EviMed 证据中心", homepage: null, platformProduced: true } }));
    const card = screen.getByRole("article");
    expect(within(card).getByText("EviMed 出品")).toBeInTheDocument();
    expect(within(card).getByText("EviMed 证据中心")).toBeInTheDocument();
  });

  it("is absent from a card of an outside source", () => {
    renderCard(scored());
    expect(screen.queryByText("EviMed 出品")).not.toBeInTheDocument();
  });
});

describe("a card", () => {
  it.each([
    ["nmpa-gd-mirror", "广东省药监局"],
    ["j-0366-6999", "中华医学杂志英文版 CMJ"],
  ])("shows just the source name in the digest byline for %s without an icon", (id, name) => {
    renderCard(frontierItem({ source: { id, name } }), { layout: "digest" });
    const article = screen.getByRole("article");
    expect(within(article).getByText(name)).toBeVisible();
    expect(article.querySelector("[data-source-avatar]")).toBeNull();
  });

  const tagged = (overrides: Record<string, unknown> = {}) => scored({
    tags: [{ slug: "hypercholesterolemia", name: "高胆固醇血症" }, { slug: "pcsk9", name: "PCSK9 抑制剂" }, { slug: "mace", name: "心血管事件" }, { slug: "fourth", name: "第四个" }],
    ...overrides,
  });

  it("says who said it, what it is, and what it says, under a title that is the row's one title, in the brand's deep ink", () => {
    renderCard(tagged({ alsoReportedBy: [{ sourceId: "stat", sourceName: "STAT", url: "https://www.statnews.com/x" }], alsoReportedCount: 3 }));
    const card = screen.getByRole("article", { name: "口服 PCSK9 抑制剂降低主要心血管事件" });
    const title = within(card).getByRole("heading", { level: 3 });
    expect(title).toHaveAttribute("data-row-title");
    expect(within(title).getByRole("link")).toHaveClass("text-title-ink", "group-hover:text-accent");
    for (const text of ["NEJM", "RCT", "多中心双盲试验纳入 12000 例患者。", "另有 3 家报道 ›", "#高胆固醇血症", "#PCSK9 抑制剂", "#心血管事件"]) {
      expect(card).toHaveTextContent(text);
    }
    // Three of its tags at most; the specialties are not tags.
    expect(card).not.toHaveTextContent("#第四个");
    expect(card).not.toHaveTextContent("#心血管 ");
    expect(within(card).getByText("RCT")).toHaveClass("rounded-tag");
  });

  it("says what the item is — its genre — in the eyebrow where it is not a paper (ct-write 2026-10-24)", () => {
    renderCard(scored({ evidenceType: null, evidenceTypeLabel: null, lane: "regulatory", laneLabel: "审批监管", genre: "approval", genreLabel: "审批上市" }));
    expect(within(screen.getByRole("article")).getByText("审批上市")).toHaveClass("rounded-tag");
    expect(within(screen.getByRole("article")).queryByText("审批监管")).not.toBeInTheDocument();
  });

  it("carries none of what the plan took off it, and no 展开摘要 or 详情", () => {
    renderCard(scored({ facts: { journal: "The New England Journal of Medicine", impact_factor: 78.5, authors_short: "Ray KK, et al." } }));
    const card = screen.getByRole("article");
    // The reason box, the two folds, the original title, the facts line, the source type and the 精选 chip.
    for (const gone of ["为什么值得看", "首个口服 PCSK9 抑制剂的硬终点证据。", "为什么入选", "评估与核对", "因为你在做",
      "Oral PCSK9 Inhibition and Cardiovascular Outcomes", "影响因子", "Ray KK", "期刊", "精选", "来源权威", "展开摘要", "收起摘要", "详情", "编辑评分"]) {
      expect(card).not.toHaveTextContent(gone);
    }
    // The summary is cut by its lines, two on a phone and three from 640 px: there is nothing to expand.
    expect(within(card).getByText("多中心双盲试验纳入 12000 例患者。")).toHaveClass("line-clamp-2", "sm:line-clamp-3");
  });

  it("puts 「AI 评分」 at the right of the meta row as a pill with its name and its number, in its tier's ground", () => {
    renderCard(scored());
    const pill = within(screen.getByRole("article")).getByRole("button", { name: "AI 评分 86，查看构成" });
    expect(pill).toHaveTextContent(/^AI 评分\s*86$/);
    expect(pill).toHaveAttribute("data-score", "high");
    expect(pill).toHaveClass("bg-ai-soft", "text-ai");
    expect(pill).not.toHaveClass("bg-accent", "text-accent-fg"); // never a primary action's look
    // ☆ and ⋯ follow it on the same row; a card with no tags and no other reports has no footer line for them.
    const row = pill.closest("div.ml-auto");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByRole("button", { name: "收藏" })).toBeInTheDocument();
    expect(within(row as HTMLElement).getByRole("button", { name: "更多操作" })).toBeInTheDocument();
  });

  it("carries 「可能改变实践」 only when the server sent it, as content with its reason on hover, never as a control or an alarm", async () => {
    renderCard(scored());
    expect(screen.queryByText("可能改变实践")).not.toBeInTheDocument();
    cleanup();
    renderCard(scored({ practice: { reason: "国内首个获批，改变一线用药选择。" } }));
    const label = screen.getByText("可能改变实践");
    expect(label).toHaveAttribute("data-tag", "");
    expect(label).toHaveClass("bg-accent-soft", "text-accent");
    expect(label.closest("a,button")).toBeNull();
    // In the title row, not the meta row: on a phone the meta row has room for the source's name and the score and no more.
    expect(label.closest("[data-row-title]")).not.toBeNull();
    expect(label).toHaveClass("z-sticky");
    await userEvent.hover(label);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("国内首个获批，改变一线用药选择。");
    // A label with no reason is not shown: the parse drops it.
    cleanup();
    renderCard(scored({ practice: { reason: "  " } }));
    expect(screen.queryByText("可能改变实践")).not.toBeInTheDocument();
  });

  it("draws no footer line when there is nothing for it", () => {
    renderCard(scored({ tags: [], alsoReportedCount: 0, alsoReportedBy: [] }));
    const card = screen.getByRole("article");
    expect(within(card).queryByText(/^#/)).not.toBeInTheDocument();
    expect(card.querySelectorAll(":scope > div")).toHaveLength(2);
  });

  it.each([
    ["medium", 74, "text-ai"],
    ["low", 52, "text-ai"],
  ])("draws a %s score in its own ground", (band, value, ground) => {
    renderCard(scored({ score: value, scoreBand: band, scoreParts: { authority: 20, impact: 20, novelty: (value - 40) / 2, relevance: (value - 40) / 2 } }));
    expect(screen.getByRole("button", { name: `AI 评分 ${value}，查看构成` })).toHaveClass(ground);
  });

  it("is a label and not a control where the server sent no parts", () => {
    renderCard(scored({ scoreParts: null }));
    const card = screen.getByRole("article");
    expect(within(card).queryByRole("button", { name: /AI 评分/ })).not.toBeInTheDocument();
    expect(card.querySelector("[data-score='high']")).toHaveTextContent(/^AI 评分\s*86$/);
  });

  it("opens the score's four parts on keyboard focus, with what it measures, and never a dimension elsewhere", async () => {
    renderCard(scored({ scoreParts: { authority: 27, impact: 25, novelty: 18, relevance: 16 } }));
    const card = screen.getByRole("article");
    // Closed, no part's number is on the card.
    for (const part of ["27/30", "25/30", "18/20", "16/20"]) expect(card.textContent).not.toContain(part);
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "AI 评分 86，查看构成" })).toHaveFocus();
    const breakdown = await screen.findByRole("dialog", { name: "AI 评分构成" });
    expect(breakdown).toHaveTextContent("实践影响25/30权威性27/30新颖性18/20国内相关性16/20");
    expect(breakdown).toHaveTextContent("衡量对临床和科研读者的重要程度，不代表证据等级");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "AI 评分构成" })).not.toBeInTheDocument();
  });

  it("opens the parts on a tap too, and the press does not open the article", async () => {
    renderCard(scored({ scoreParts: { authority: 27, impact: 25, novelty: 18, relevance: 16 } }));
    await userEvent.pointer({ keys: "[TouchA]", target: screen.getByRole("button", { name: "AI 评分 86，查看构成" }) });
    expect(await screen.findByRole("dialog", { name: "AI 评分构成" })).toBeInTheDocument();
    expect(screen.queryByTestId("probe")).not.toBeInTheDocument();
  });

  it("scores no safety notice, and says 安全警示 first", () => {
    renderCard(frontierItem({ score: 90, scoreBand: "high", safetyAlert: true, evidenceType: "safety-notice", evidenceTypeLabel: "安全通告",
      sourceType: "regulator", sourceTypeLabel: "监管", source: { id: "fda-recalls", name: "FDA" } }));
    const card = screen.getByRole("article");
    expect(within(card).queryByRole("button", { name: /AI 评分/ })).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent("AI 评分");
    expect(card.textContent?.indexOf("安全警示")).toBe(0);
    expect(within(card).getByText("安全警示")).toHaveClass("bg-danger-soft");
    // The safety tag already says what the evidence type would, and the lane.
    expect(card).not.toHaveTextContent("安全通告");
    expect(card).not.toHaveTextContent("药物安全");
  });

  it("steps a read card's title down to the secondary colour", () => {
    renderCard(scored({ state: { starred: false, hidden: false, read: true } }));
    expect(within(screen.getByRole("heading", { level: 3 })).getByRole("link")).toHaveClass("text-text-2");
  });

  it("says in words the flags that change how to take it, and a retraction in the safety colour", () => {
    renderCard(frontierItem({ flags: [{ key: "preprint", label: "未经同行评议" }, { key: "retracted", label: "已撤稿" }, { key: "no-abstract", label: "无摘要" }] }));
    expect(screen.getByText("· 未经同行评议")).toBeInTheDocument();
    expect(screen.getByText("已撤稿")).toHaveClass("bg-danger-soft");
    expect(screen.queryByText(/无摘要/)).not.toBeInTheDocument();
  });

  it("in a day group, puts the clock in its own column with a dot, the accent for 精选, and says 精选 where not every item is", () => {
    // 09:05 in Beijing, whatever the machine's zone is.
    renderCard(frontierItem({ timelineAt: "2026-09-22T01:05:00.000Z" }), { markSelected: true, grouped: true });
    const item = screen.getByRole("listitem");
    const column = item.querySelector(".w-14");
    expect(within(column as HTMLElement).getByText("09:05")).toHaveClass("tabular-nums");
    expect(column?.querySelector(".bg-accent")).not.toBeNull();
    expect(column).toHaveClass("hidden", "sm:flex");
    // On a phone the column is not drawn and the clock joins the source line.
    const line = within(within(item).getByRole("article")).getAllByText("09:05").find((node) => node.closest(".sm\\:hidden"));
    expect(line).toBeDefined();
    expect(within(item).getByText("精选")).toHaveClass("sr-only");
  });

  it("in a day group, reads the clock in Beijing time: 11:00Z is 19:00, and 16:30Z is the next day's 00:30", () => {
    renderCard(frontierItem({ timelineAt: "2026-10-25T11:00:00.000Z" }), { grouped: true });
    expect(within(screen.getByRole("listitem").querySelector(".w-14") as HTMLElement).getByText("19:00")).toBeInTheDocument();
    cleanup();
    renderCard(frontierItem({ timelineAt: "2026-10-25T16:30:00.000Z" }), { grouped: true });
    expect(within(screen.getByRole("listitem").querySelector(".w-14") as HTMLElement).getByText("00:30")).toBeInTheDocument();
  });

  it("in a day group, a date-only source keeps its stated day accessible without repeating a day label or inventing a clock", () => {
    renderCard(frontierItem({ datePrecision: "day", publishedAt: "2026-09-22T00:00:00.000Z", timelineAt: "2026-09-23T01:05:00.000Z", selected: true }), { markSelected: true, grouped: true });
    const item = screen.getByRole("listitem");
    const column = item.querySelector(".w-14") as HTMLElement;
    expect(column).not.toBeNull();
    expect(column.querySelector("time")).toBeNull();
    expect(item).not.toHaveTextContent("当天");
    expect(column.querySelector(".bg-accent")).not.toBeNull();
    expect(item).not.toHaveTextContent("09:05");
    expect(item.querySelector(".sm\\:hidden .tabular-nums")).toBeNull();
    // Source publication day survives independently of the later feed-arrival day, with no manufactured hour.
    const sourceDate = within(within(item).getByRole("article")).getByText("2026-09-22，来源只给出了日期");
    expect(sourceDate.tagName).toBe("TIME");
    expect(sourceDate).toHaveAttribute("datetime", "2026-09-22");
    expect(sourceDate).toHaveClass("sr-only");
  });

  it("in a day group, an item with an hour says no 「当天」", () => {
    renderCard(frontierItem({ datePrecision: "instant", timelineAt: "2026-09-22T01:05:00.000Z" }), { grouped: true });
    expect(screen.getByRole("listitem")).not.toHaveTextContent("当天");
  });

  it("in a list not cut into days, an item with only a day says 「今天」 where an instant says its clock", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-22T06:00:00.000Z"));
    try {
      renderCard(frontierItem({ datePrecision: "day", timelineAt: "2026-09-22T01:05:00.000Z", source: { id: "annonc", name: "肿瘤学年鉴" } }));
      expect(within(screen.getByRole("listitem")).getByRole("article")).toHaveTextContent("肿瘤学年鉴 · 今天");
      cleanup();
      renderCard(frontierItem({ datePrecision: "instant", timelineAt: "2026-09-22T01:05:00.000Z", source: { id: "annonc", name: "肿瘤学年鉴" } }));
      expect(within(screen.getByRole("listitem")).getByRole("article")).toHaveTextContent("肿瘤学年鉴 · 09:05");
    } finally {
      vi.useRealTimers();
    }
  });

  it("in a list not cut into days, has no time column and says the date in its meta row after the source", () => {
    renderCard(frontierItem({ timelineAt: "2026-10-20T01:05:00.000Z", source: { id: "annonc", name: "肿瘤学年鉴" } }));
    const item = screen.getByRole("listitem");
    expect(item.querySelector(".w-14")).toBeNull();
    expect(within(item).getByRole("article")).toHaveTextContent("肿瘤学年鉴 · 10月20日");
    expect(within(item).getByText("10月20日").tagName).toBe("TIME");
  });
});

describe("its actions", () => {
  it("stars with a pressed star", async () => {
    const item = frontierItem({ state: { starred: true, hidden: false, read: false } });
    const handlers = renderCard(item);
    const star = screen.getByRole("button", { name: "收藏" });
    expect(star).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(star);
    expect(handlers.onStar).toHaveBeenCalledWith(item);
    expect(screen.queryByTestId("probe")).not.toBeInTheDocument();
  });

  it("shows its star and 「⋯」 without a pointer over it, no 深入研究 button, and no second link to the article or the original", () => {
    renderCard();
    const card = screen.getByRole("article");
    for (const name of ["收藏", "更多操作"]) {
      let node: HTMLElement | null = within(card).getByRole("button", { name });
      for (; node && node !== card; node = node.parentElement) expect(node.className).not.toMatch(/(^|\s)opacity-0(\s|$)/);
    }
    expect(within(card).queryByRole("button", { name: "深入研究" })).not.toBeInTheDocument();
    expect(within(card).getAllByRole("link")).toHaveLength(1);
  });

  it("is one link to its addressed reader, stretched over the whole card, which records the reading", async () => {
    const item = frontierItem();
    const handlers = renderCard(item);
    const original = within(screen.getByRole("heading", { level: 3 })).getByRole("link", { name: item.title });
    expect(original).toHaveAttribute("href", `/app/frontier/items/${encodeURIComponent(item.id)}`);
    expect(original).not.toHaveAttribute("target");
    // The link's box covers the card (`after:inset-0` in the card's `relative` box); what sits above it presses on its own.
    expect(original).toHaveClass("after:absolute", "after:inset-0");
    expect(screen.getByRole("article")).toHaveClass("relative", "hover:bg-surface-1");
    expect(screen.getByRole("button", { name: "收藏" }).closest(".z-sticky")).not.toBeNull();
    await userEvent.click(original);
    expect(handlers.onOpened).toHaveBeenCalledWith(item);
    expect(await screen.findByTestId("probe")).toHaveTextContent(`/app/frontier/items/${item.id}`);
  });

  it("has 深入研究 first in 「⋯」: a new conversation with the draft in the composer at once, and nothing sent", async () => {
    const item = frontierItem();
    renderCard(item);
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    const entries = await screen.findAllByRole("menuitem");
    expect(entries[0]).toHaveTextContent("深入研究");
    await userEvent.click(entries[0]);
    const probe = await screen.findByTestId("probe");
    expect(probe.textContent?.startsWith("/app/chat|create|这项研究可靠吗？")).toBe(true);
    expect(probe).toHaveTextContent(`frontier:${item.id}`);
    expect(probe).toHaveTextContent("原文：https://www.nejm.org/doi/full/10.1056/example");
    expect(probe).toHaveTextContent(`origin:frontier-item:${item.id}`);
  });

  it("keeps 存入知识库, 复制为 Markdown and 不感兴趣 in 「⋯」", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const item = frontierItem();
    const handlers = renderCard(item);
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    const entries = (await screen.findAllByRole("menuitem")).map((entry) => entry.textContent);
    expect(entries).toEqual(expect.arrayContaining(["深入研究", "存入知识库", "复制为 Markdown", "不感兴趣", `关注 ${item.source.name}`, `屏蔽 ${item.source.name}`]));
    expect(entries).not.toContain("详情");
    await userEvent.click(screen.getByRole("menuitem", { name: "存入知识库" }));
    expect(handlers.onSave).toHaveBeenCalledWith(item);
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "复制为 Markdown" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("**[口服 PCSK9 抑制剂降低主要心血管事件](https://www.nejm.org/doi/full/10.1056/example)**"));
    expect(await screen.findByText("已复制")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "不感兴趣" }));
    expect(handlers.onHide).toHaveBeenCalledWith(item);
  });

  it("stands aside for its line while the page says it was hidden, and is the card again when it does not (c2-hide)", async () => {
    const item = scored();
    const strip = { noted: false, onReason: vi.fn(), onUndo: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<MemoryRouter><ul><FrontierCard item={item} onStar={vi.fn()} onHide={vi.fn()} hideStrip={strip} /></ul></MemoryRouter>);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(document.querySelector("[data-frontier-item]")).toBeNull();
    const line = screen.getByRole("group", { name: "不感兴趣" });
    await userEvent.click(within(line).getByRole("button", { name: "内容质量不高" }));
    expect(strip.onReason).toHaveBeenCalledWith("low-quality");
    await userEvent.click(within(line).getByRole("button", { name: "撤销" }));
    expect(strip.onUndo).toHaveBeenCalledTimes(1);
    rerender(<MemoryRouter><ul><FrontierCard item={item} onStar={vi.fn()} onHide={vi.fn()} hideStrip={null} /></ul></MemoryRouter>);
    expect(screen.getByRole("article")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "不感兴趣" })).not.toBeInTheDocument();
  });

  it("offers 存入知识库 only where the page does", async () => {
    renderCard(frontierItem(), { onSave: undefined });
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitem", { name: "存入知识库" })).not.toBeInTheDocument();
  });

  it("lists the other institutions and the whole event behind 「另有 N 家报道」", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const item = frontierItem({ alsoReportedBy: [{ sourceId: "stat", sourceName: "STAT", url: "https://www.statnews.com/x" }], alsoReportedCount: 2,
      event: { id: "ev1", title: "口服 PCSK9 抑制剂" } });
    const handlers = renderCard(item);
    await userEvent.click(screen.getByRole("button", { name: "另有 2 家报道 ›" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "STAT" }));
    expect(open).toHaveBeenCalledWith("https://www.statnews.com/x", "_blank", "noopener,noreferrer");
    expect(handlers.onOpened).toHaveBeenCalledWith(item);
    await userEvent.click(screen.getByRole("button", { name: "另有 2 家报道 ›" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "同一事件的全部报道" }));
    expect(await screen.findByTestId("probe")).toHaveTextContent("/app/frontier/events/ev1");
    open.mockRestore();
  });

  it("narrows the feed by one of its tags, and a tag never opens the item", async () => {
    const handlers = renderCard(frontierItem({ tags: [{ slug: "hcc", name: "肝细胞癌" }] }));
    await userEvent.click(screen.getByRole("button", { name: "#肝细胞癌" }));
    expect(handlers.onTag).toHaveBeenLastCalledWith({ slug: "hcc", name: "肝细胞癌" });
    expect(handlers.onOpened).not.toHaveBeenCalled();
    expect(screen.queryByTestId("probe")).not.toBeInTheDocument();
  });

  it("links a tag to 全部 with it where the page does not narrow in place", () => {
    render(<MemoryRouter><ul><FrontierCard item={frontierItem({ tags: [{ slug: "hcc", name: "肝细胞癌" }] })} onStar={vi.fn()} onHide={vi.fn()} /></ul></MemoryRouter>);
    expect(screen.getByRole("link", { name: "#肝细胞癌" })).toHaveAttribute("href", "/app/frontier?view=all&tag=hcc");
  });
});

it("follows a card's structured source identity without invoking hide or external navigation", async () => {
  client.addFrontierFollow.mockResolvedValue({ id: "9", kind: "source", key: "nejm", label: "NEJM", muted: false });
  const item = frontierItem();
  const handlers = renderCard(item);
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: `关注 ${item.source.name}` }));
  expect(client.addFrontierFollow).toHaveBeenCalledWith({ kind: "source", key: item.source.id, label: item.source.name, muted: false });
  expect(handlers.onHide).not.toHaveBeenCalled();
  expect(await screen.findByText("已关注")).toBeInTheDocument();
});

it("offers 「以此新建专区」 in ⋯, which opens the directory with the editor on that item — and no card for the platform to write", async () => {
  renderCard(frontierItem({ id: "source/item" }));
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  expect(screen.queryByRole("menuitem", { name: "整理为证据卡片" })).not.toBeInTheDocument();
  await userEvent.click(await screen.findByRole("menuitem", { name: "以此新建专区" }));
  await waitFor(() => expect(screen.getByTestId("here")).toHaveTextContent("/app/frontier?view=zones&new=1&fromItem=source%2Fitem"));
});

it("leaves 「以此新建专区」 out of ⋯ without confirmed publisher permission, and keeps the rest", async () => {
  zoneCreate.allowed = false;
  renderCard(frontierItem({ id: "source/item" }));
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  expect(await screen.findByRole("menuitem", { name: "复制为 Markdown" })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "以此新建专区" })).not.toBeInTheDocument();
});

it("opens an event from more actions even when it has only one report", async () => {
  renderCard(frontierItem({ alsoReportedCount: 0, alsoReportedBy: [], event: { id: "single-event", title: "Single-source event" } }));
  expect(screen.queryByRole("button", { name: /另有/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "同一事件的全部报道" }));
  expect(await screen.findByTestId("probe")).toHaveTextContent("/app/frontier/events/single-event");
});

describe("a social post's card", () => {
  const post = (overrides: Record<string, unknown> = {}) => frontierItem({
    platform: "x", channel: "x", author: { name: "Arena.ai", handle: "arena", url: null, role: "organisation" },
    source: { id: "x-arena", name: "X 精选账号", homepage: null, platformProduced: false }, ...overrides,
  });

  it("is said by its account, its handle and its platform, where any other item is said by its institution", () => {
    renderCard(post());
    expect(screen.getByRole("article")).toHaveTextContent("Arena.ai @arena · X");
    expect(screen.getByRole("article")).not.toHaveTextContent("X 精选账号");
  });

  it("shows its first picture beside the title, from this deployment's proxy, and the title stays the card's one link to the article", async () => {
    renderCard(post({ thumb: { id: "c".repeat(64), width: 400, height: 300, alt: "图" } }));
    const picture = document.querySelector("article img") as HTMLImageElement;
    expect(picture).toHaveAttribute("src", `/api/frontier/media/${"c".repeat(64)}`);
    expect(picture.closest("a")).toBeNull();
    expect(document.querySelectorAll('article a[aria-hidden="true"]')).toHaveLength(0);
  });

  it("draws no picture where there is none, or where it cannot be served", () => {
    renderCard(frontierItem());
    expect(document.querySelector("article img")).toBeNull();
  });
});

describe("a discovery card", () => {
  it("keeps one addressed title and independent collection, tag and overflow actions", async () => {
    const item = scored({ tags: [{ slug: "cardiology", name: "心血管" }] });
    const handlers = renderCard(item, { layout: "discovery", grouped: true });
    const card = screen.getByRole("article", { name: item.title });
    expect(within(card).getAllByRole("link", { name: item.title })).toHaveLength(1);
    expect(within(card).getByRole("heading", { level: 3 })).toHaveTextContent(item.title);
    expect(card.querySelector("[data-timeline-node]")).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "收藏" }));
    expect(handlers.onStar).toHaveBeenCalledWith(item);
    await userEvent.click(within(card).getByRole("button", { name: "#心血管" }));
    expect(handlers.onTag).toHaveBeenCalledWith(item.tags[0]);
    expect(handlers.onOpened).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("button", { name: "更多操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "不感兴趣" }));
    expect(handlers.onHide).toHaveBeenCalledWith(item);
    await userEvent.click(within(card).getByRole("link", { name: item.title }));
    expect(handlers.onOpened).toHaveBeenCalledWith(item);
    expect(await screen.findByTestId("probe")).toHaveTextContent(`/app/frontier/items/${item.id}`);
  });

  it("keeps an item without an API picture compact and readable without a theme cover", () => {
    const item = scored({ lane: "guideline", title: "Guideline update", summary: "A useful summary." });
    renderCard(item, { layout: "discovery" });
    const card = screen.getByRole("article", { name: item.title });
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector(".frontier-discovery-cover")).toBeNull();
    expect(card).toHaveClass("border", "border-border");
    expect(within(card).getByText("A useful summary.")).toHaveClass("line-clamp-5");
    expect(within(card).getAllByText(item.title)).toHaveLength(1);
    expect(within(card).getByRole("button", { name: "收藏" })).toBeInTheDocument();
  });

  it.each(["discovery", "recommendation"] as const)("shows the API picture and retains readable safety and date metadata when it fails in %s", (layout) => {
    const item = scored({
      thumb: { id: "d".repeat(64), width: 400, height: 100, alt: "图" },
      safetyAlert: true, flags: [{ key: "retracted", label: "已撤稿" }],
      datePrecision: "day", publishedAt: "2026-09-22", timelineAt: "2026-09-22T06:30:00.000Z",
    });
    renderCard(item, { layout, grouped: layout === "discovery" });
    const card = screen.getByRole("article", { name: item.title });
    const picture = card.querySelector("img")!;
    expect(picture).toHaveAttribute("src", `/api/frontier/media/${"d".repeat(64)}`);
    expect(picture.style.aspectRatio).toBe("4");
    expect(card).not.toHaveTextContent("主题配图");
    expect(card.querySelector(".frontier-discovery-cover")).not.toHaveTextContent(item.title);
    fireEvent.error(picture);
    expect(screen.getByRole("article", { name: item.title })).toBe(card);
    if (layout === "recommendation") expect(card).toHaveClass("border-faint");
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector(".frontier-discovery-cover")).toBeNull();
    expect(within(card).getAllByText(item.title)).toHaveLength(1);
    expect(card).toHaveTextContent("安全警示");
    expect(card).toHaveTextContent("已撤稿");
    expect(card).toHaveTextContent("来源只给出了日期");
    expect(card.querySelector("time.sr-only")).toHaveAttribute("datetime", "2026-09-22");
  });

});

describe("a card of a stream source shown by its journal", () => {
  it("offers no 关注 or 屏蔽 of the source, which would act on the whole stream", async () => {
    const item = frontierItem({ source: { id: "pubmed-cardiology", name: "The Lancet Oncology", homepage: null, platformProduced: false, followable: false } });
    renderCard(item);
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    const entries = (await screen.findAllByRole("menuitem")).map((entry) => entry.textContent);
    expect(entries).toContain("不感兴趣");
    expect(entries).not.toContain("关注 The Lancet Oncology");
    expect(entries).not.toContain("屏蔽 The Lancet Oncology");
  });
});

describe("the featured editorial lead card", () => {
  it("uses the unified chevron icon for its reading CTA and centers its timeline node on the shared axis", () => {
    renderCard(scored({ timelineAt: "2026-12-02T04:08:00.000Z" }), { grouped: true, featured: true });
    const row = screen.getByRole("listitem");
    const cta = row.querySelector("[data-lead-cta]") as HTMLElement;
    expect(cta).not.toBeNull();
    expect(cta).toHaveTextContent("进入速读与 AI 溯源");
    expect(cta.textContent).not.toContain("→");
    expect(cta.querySelector("svg")).not.toBeNull();
    const column = row.querySelector(".w-14") as HTMLElement;
    expect(column.querySelector("[data-timeline-node]")).not.toBeNull();
    expect(column.querySelector("[data-timeline-clock]")).toHaveTextContent("12:08");
  });
});
