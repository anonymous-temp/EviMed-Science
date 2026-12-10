import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarSlotProvider, SidebarSlotOutlet } from "@/components/sidebar/SidebarSlot";
import { UnifiedEvidenceZoneLibrary } from "./UnifiedEvidenceZoneLibrary";
import { FrontierPage } from "@/app/routes/FrontierPage";
import { topicDirectory, topicZone } from "@/components/frontier/__fixtures__/zoneDirectory";
import type { ToolbarProps } from "@/components/ui/Toolbar";
import type { FrontierStatus } from "@/lib/frontierClient";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";

const source = vi.hoisted(() => ({ request: vi.fn(), links: vi.fn() }));
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: source.request }));
vi.mock("@/lib/evidenceZoneLinkClient", async original => ({ ...await original<typeof import("@/lib/evidenceZoneLinkClient")>(), fetchEvidenceZoneLinks: source.links }));
const frontier = vi.hoisted(() => ({ useFrontierFeature: vi.fn(), fetchFrontierStatus: vi.fn(), listFrontierItems: vi.fn(), listFrontierFollows: vi.fn(), fetchFrontierHotBoard: vi.fn() }));
vi.mock("@/lib/frontierClient", async original => ({ ...await original<typeof import("@/lib/frontierClient")>(), ...frontier }));
const topics = vi.hoisted(() => ({ fetchZoneDirectory: vi.fn() }));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...await original<typeof import("@/lib/evidenceTopicClient")>(), ...topics }));

const toolbar: ToolbarProps = {
  views: { label: "动态视图", items: [{ value: "selected", label: "精选" }, { value: "zones", label: "证据专区" }], value: "zones", onChange: vi.fn() },
  navigation: [{ kind: "chips", label: "专区视图", options: [{ value: "recommended", label: "全部专区" }, { value: "catalogue", label: "临床专区" }, { value: "mine", label: "我的关注" }], value: "recommended", onChange: vi.fn() }],
  oneRow: true,
};
const libraryQuery = "view=zones&scope=recommended&rank=score&q=heart";
const records = [{ id: "linked", title: "Linked source", isFollow: 1 }, { id: "independent", title: "Independent source", isFollow: 1 }];
function Where() { const location = useLocation(); return <><output aria-label="当前页面">{location.pathname + location.search}</output><output aria-label="返回上下文">{JSON.stringify(location.state)}</output></>; }
function mountLibrary(query = "view=zones&scope=recommended", onCreate?: () => void) {
  return render(<MemoryRouter initialEntries={[`/app/frontier?${query}`]}><SidebarSlotProvider><aside data-testid="frontier-sidebar"><SidebarSlotOutlet name="frontier" /></aside><Routes>
    <Route path="/app/frontier" element={<><UnifiedEvidenceZoneLibrary toolbar={toolbar} onCreate={onCreate} /><Where /></>} />
    <Route path="*" element={<Where />} />
  </Routes></SidebarSlotProvider></MemoryRouter>);
}
function mountFrontier(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><SidebarSlotProvider><aside data-testid="frontier-sidebar"><SidebarSlotOutlet name="frontier" /></aside><FrontierPage /><Where /></SidebarSlotProvider></MemoryRouter>);
}
const currentParams = () => new URL(screen.getByLabelText("当前页面").textContent ?? "", "http://localhost").searchParams;
const pageNavigation = () => screen.getByRole("complementary", { name: "前沿动态分类" });
const viewNavigation = () => within(within(pageNavigation()).getByRole("navigation", { name: "动态视图" }));
const zoneNavigation = () => within(within(pageNavigation()).getByRole("group", { name: "专区视图" }));
const zoneFilterTrigger = () => within(pageNavigation()).getByRole("button", { name: /^分类筛选/ });
const flushSearchDelay = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
function narrowViewport() { vi.spyOn(window, "matchMedia").mockImplementation(query => ({ matches: query === "(max-width: 639px)", media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })); }
afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  vi.clearAllMocks();
  // jsdom has no layout; preserve a viewport and trigger box for detached-anchor checks.
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1024);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(768);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return DOMRect.fromRect({ x: 24, y: 24, width: this.tagName === "BUTTON" ? 160 : 800, height: this.tagName === "BUTTON" ? 36 : 600 });
  });
  sessionStorage.removeItem("evimed.evidence-zone-create.pending");
  source.request.mockImplementation(async (operation: string) => operation === "create-permission" ? 1 : operation === "classifications" ? [{ id: "cardio", title: "心血管" }] : operation === "mine" ? [] : records);
  source.links.mockResolvedValue({ links: [{ zoneId: "native-linked", zoneTitle: "Native zone", topicId: "linked", topicTitle: "Linked source", updatedAt: "2026-11-04T00:00:00Z" }] });
  frontier.useFrontierFeature.mockReturnValue("on");
  const status: FrontierStatus = { enabled: true, audience: "all", plugin: { state: "ok", lastPullAt: null }, lastPublishedAt: null, lastDailyDay: null,
    sources: { total: 1, enabled: 1, healthy: 1, degraded: 0, unreadable: 0, drifted: 0, planned: 0 }, counts: { today: 0, selectedToday: 0 }, personalization: "off",
    capabilities: { saveToLibrary: false, abstractZh: false, forYou: false, hot: false, daily: false }, versions: { content: "1", hot: null, daily: null } };
  frontier.fetchFrontierStatus.mockResolvedValue(status);
  frontier.listFrontierItems.mockResolvedValue({ items: [], nextCursor: null, version: "1", mode: "list", related: false, restarted: false });
  frontier.listFrontierFollows.mockResolvedValue([]);
  frontier.fetchFrontierHotBoard.mockResolvedValue(null);
  topics.fetchZoneDirectory.mockImplementation(async view => topicDirectory(view, [topicZone({ title: "Native result", following: true })]));
});

it("delegates the parent-authorized header action to the unified creator", async () => {
  const create = vi.fn();
  mountLibrary("view=zones&scope=recommended", create);
  await screen.findByRole("link", { name: "Linked source" });
  await userEvent.click(screen.getByRole("button", { name: "新建专区" }));
  expect(create).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog", { name: "创建专区" })).not.toBeInTheDocument();
});

it("composes top destinations and filters with one content header", async () => {
  const { container } = mountLibrary();
  await screen.findByRole("link", { name: "Linked source" });
  expect(container.querySelectorAll("[data-page-body]")).toHaveLength(1);
  expect(container.querySelectorAll("[data-frontier-search-bar]")).toHaveLength(1);
  expect(screen.queryByRole("tablist", { name: "专区浏览方式" })).not.toBeInTheDocument();
  const sidebar = pageNavigation();
  expect(sidebar).toHaveAttribute("data-frontier-page-navigation");
  expect(container.querySelector("[data-page-chrome]")).toContainElement(sidebar);
  expect(sidebar).toContainElement(within(sidebar).getByRole("navigation", { name: "动态视图" }));
  expect(within(screen.getByTestId("frontier-sidebar")).queryByRole("button", { name: /^分类筛选/ })).not.toBeInTheDocument();
  expect(sidebar).toContainElement(screen.getByRole("group", { name: "专区视图" }));
  expect(viewNavigation().getByRole("link", { name: "证据专区" })).toHaveAttribute("aria-current", "page");
  expect(zoneNavigation().getByRole("button", { name: "全部专区" })).toHaveAttribute("aria-pressed", "true");
  expect(zoneFilterTrigger()).toHaveAttribute("aria-expanded", "false");
  const ranking = await openRankingFilters();
  expect(ranking.getByRole("button", { name: "推荐" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("dialog", { name: "筛选动态" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "疾病领域" })).not.toBeInTheDocument();
  expect(source.request.mock.calls.some(([operation]) => operation === "classifications")).toBe(false);
  expect(currentParams().get("view")).toBe("zones");
  expect(currentParams().get("scope")).toBe("recommended");
  expect(container.querySelector("[data-frontier-search-bar]")).toContainElement(screen.getByRole("searchbox", { name: "搜索专区" }));
});

it("keeps phone navigation visible and discards an unapplied ranking on Escape", async () => {
  narrowViewport();
  mountFrontier("/app/frontier?view=zones&scope=recommended");
  await screen.findByRole("link", { name: "Linked source" });
  expect(pageNavigation()).toBeVisible();
  expect(screen.queryByRole("button", { name: "版面与筛选" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^移除筛选：/ })).not.toBeInTheDocument();
  const ranking = await openRankingFilters();
  const sidebar = pageNavigation();
  expect(within(sidebar).queryByRole("button", { name: "专区范围" })).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole("button", { name: "疾病领域" })).not.toBeInTheDocument();
  expect(within(sidebar).queryByRole("button", { name: "我创建的" })).not.toBeInTheDocument();
  expect(ranking.getByRole("button", { name: "推荐" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("dialog", { name: "筛选动态" })).not.toBeInTheDocument();
  await userEvent.click(ranking.getByRole("button", { name: "活跃榜" }));
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "前沿动态" })).not.toBeInTheDocument();
  expect(currentParams().has("rank")).toBe(false);
  expect(zoneFilterTrigger()).toHaveAttribute("aria-expanded", "false");
  expect((await openRankingFilters()).getByRole("button", { name: "推荐" })).toHaveAttribute("aria-pressed", "true");
});

async function openRankingFilters() {
  const trigger = zoneFilterTrigger();
  if (trigger.getAttribute("aria-expanded") !== "true") await userEvent.click(trigger);
  return within(await screen.findByRole("group", { name: "推荐排序" }));
}
async function chooseRanking(label: string) {
  const ranking = await openRankingFilters();
  await userEvent.click(ranking.getByRole("button", { name: label }));
}

const rankingMarkers = [
  { value: "active", label: "活跃榜", color: "var(--series-2)" },
  { value: "like", label: "高赞榜", color: "var(--series-5)" },
  { value: "comment", label: "热议榜", color: "var(--series-1)" },
  { value: "score", label: "同评高分", color: "var(--series-4)" },
];

it("keeps ranking category markers and selection in the top filter popover", async () => {
  mountLibrary();
  await screen.findByRole("link", { name: "Linked source" });
  for (const ranking of rankingMarkers) {
    const group = await openRankingFilters();
    const option = group.getByRole("button", { name: ranking.label });
    const marker = option.querySelector(`[data-zone-ranking="${ranking.value}"]`);
    expect(marker).toHaveStyle({ backgroundColor: ranking.color });
    expect(marker?.closest('[aria-hidden="true"]')).not.toBeNull();
    await userEvent.click(option);
    expect(option).toHaveAttribute("aria-pressed", "true");
    expect(currentParams().get("rank")).not.toBe(ranking.value);
    expect(currentParams().get("scope")).toBe("recommended");
    await userEvent.click(screen.getByRole("button", { name: "查看结果" }));
    await waitFor(() => expect(source.request).toHaveBeenCalledWith(ranking.value, {}, expect.any(AbortSignal)));
    expect(currentParams().get("rank")).toBe(ranking.value);
    expect(zoneFilterTrigger()).toHaveAttribute("aria-expanded", "false");
  }
  await chooseRanking("推荐");
  const recommended = screen.getByRole("button", { name: "推荐" });
  expect(recommended).toHaveAttribute("aria-pressed", "true");
  expect(recommended.querySelector("[data-zone-ranking]")).toBeNull();
});

it("carries ranking markers through the phone popover, selected row and reset", async () => {
  narrowViewport();
  mountFrontier("/app/frontier?view=zones&scope=recommended&rank=active");
  await screen.findByRole("link", { name: "Linked source" });
  const group = await openRankingFilters();
  for (const ranking of rankingMarkers) {
    const option = group.getByRole("button", { name: ranking.label });
    expect(option.querySelector(`[data-zone-ranking="${ranking.value}"]`)).toHaveStyle({ backgroundColor: ranking.color });
    expect(option).toHaveAttribute("aria-pressed", String(ranking.value === "active"));
  }
  await chooseRanking("高赞榜");
  expect(currentParams().get("rank")).toBe("active");
  expect(group.getByRole("button", { name: "高赞榜" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: "查看结果" }));
  expect(currentParams().get("rank")).toBe("like");
  const reopened = await openRankingFilters();
  await userEvent.click(screen.getByRole("button", { name: "重置" }));
  expect(currentParams().get("rank")).toBe("like");
  expect(reopened.getByRole("button", { name: "推荐" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: "查看结果" }));
  expect(currentParams().get("rank")).toBe("recommend");
});

it.each([
  ["", "recommend"], ["&rank=active", "active"], ["&rank=like", "like"], ["&rank=comment", "comment"], ["&rank=score", "score"],
  ["&classification=cardio", "recommend"], ["&q=heart", "search"],
])("excludes provider-owned zones from discovery results at %s", async (query, operation) => {
  source.request.mockImplementation(async name => (name === "classifications" || name === "mine") ? [] : name === "following" ? [{ id: "followed" }] : [
    { id: "owned", title: "Owned source", isMyTopic: 1 },
    { id: "followed", title: "Followed source", isMyTopic: 0, isFollow: 0 },
    { id: "other", title: "Other source", isMyTopic: 0, isFollow: 1 },
  ]);
  mountLibrary(`view=zones&scope=recommended${query}`);
  await screen.findByRole("link", { name: "Other source" });
  expect(screen.queryByRole("link", { name: "Owned source" })).not.toBeInTheDocument();
  expect(screen.queryByText("我创建的")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Followed source" })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "关注Other source" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "取消关注Followed source" })).toBeEnabled();
  expect(source.request).toHaveBeenCalledWith(operation, expect.any(Object), expect.any(AbortSignal));
  expect(source.request.mock.calls.some(([name]) => name === "classifications" || name === "by-classification")).toBe(false);
  expect(source.request).toHaveBeenCalledWith("mine", {}, expect.any(AbortSignal));
});

it("removes a stale classification without requesting or surfacing the retired category source", async () => {
  source.request.mockImplementation(async operation => {
    if (operation === "classifications" || operation === "by-classification") throw new Error("Retired category source");
    return operation === "mine" ? [] : records;
  });
  mountFrontier("/app/frontier?view=zones&scope=library&rank=score&classification=cardio&q=heart");
  await screen.findByRole("link", { name: "Independent source" });
  expect(currentParams().has("classification")).toBe(false);
  expect(currentParams().get("rank")).toBe("score");
  expect(currentParams().get("q")).toBe("heart");
  expect(source.request).toHaveBeenCalledWith("search", { title: "heart" }, expect.any(AbortSignal));
  expect(source.request.mock.calls.some(([operation]) => operation === "classifications" || operation === "by-classification")).toBe(false);
  expect(screen.queryByRole("button", { name: "重新加载" })).not.toBeInTheDocument();
  await chooseRanking("活跃榜");
  await userEvent.click(screen.getByRole("button", { name: "查看结果" }));
  await waitFor(() => expect(source.request).toHaveBeenCalledWith("active", {}, expect.any(AbortSignal)));
  expect(currentParams().has("classification")).toBe(false);
  expect(currentParams().has("q")).toBe(false);
  expect(currentParams().get("rank")).toBe("active");
});

it("waits for authoritative ownership and excludes owned ids even when discovery omits flags", async () => {
  let resolveOwned!: (value: unknown[]) => void;
  const owned = new Promise<unknown[]>(resolve => { resolveOwned = resolve; });
  source.request.mockImplementation(async operation => operation === "mine" ? owned : operation === "classifications" ? [] : [
    { id: "owned", title: "Unflagged owned source" }, ...records,
  ]);
  mountLibrary();
  await waitFor(() => expect(source.request).toHaveBeenCalledWith("recommend", {}, expect.any(AbortSignal)));
  expect(await screen.findByRole("link", { name: "Native result" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Unflagged owned source" })).not.toBeInTheDocument();
  expect(screen.queryByText("暂无专区")).not.toBeInTheDocument();
  await act(async () => resolveOwned([{ id: "owned", title: "Unflagged owned source" }]));
  expect(await screen.findByRole("link", { name: "Independent source" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Unflagged owned source" })).not.toBeInTheDocument();
});

it("does not interpret an ownership failure as an empty ownership list and retries that read locally", async () => {
  let fail = true;
  source.request.mockImplementation(async operation => {
    if (operation === "mine") { if (fail) throw new Error("Ownership unavailable"); return [{ id: "owned" }]; }
    return operation === "classifications" ? [] : [{ id: "owned", title: "Owned source" }, ...records];
  });
  mountLibrary();
  await screen.findByRole("button", { name: "重新加载" });
  expect(screen.queryByRole("link", { name: "Owned source" })).not.toBeInTheDocument();
  expect(screen.queryByText("暂无专区")).not.toBeInTheDocument();
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByRole("link", { name: "Independent source" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Owned source" })).not.toBeInTheDocument();
  expect(source.request.mock.calls.filter(([operation]) => operation === "recommend")).toHaveLength(1);
});

it("retains known ownership and readable discovery results after an ownership refresh fails", async () => {
  let fail = false;
  source.request.mockImplementation(async operation => {
    if (operation === "mine") { if (fail) throw new Error("Ownership unavailable"); return [{ id: "owned" }]; }
    return operation === "classifications" ? [] : [{ id: "owned", title: "Owned source" }, ...records];
  });
  mountLibrary();
  await screen.findByRole("link", { name: "Independent source" });
  fail = true;
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "刷新专区" }));
  await screen.findByRole("button", { name: "重新加载" });
  expect(screen.getByRole("link", { name: "Independent source" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Owned source" })).not.toBeInTheDocument();
  expect(screen.queryByText("暂无专区")).not.toBeInTheDocument();
});

it("counts incremental results after excluding owned rows", async () => {
  source.request.mockImplementation(async operation => (operation === "classifications" || operation === "mine") ? [] : [
    ...Array.from({ length: 4 }, (_, index) => ({ id: `owned-${index}`, title: `Owned ${index}`, isMyTopic: 1 })),
    ...Array.from({ length: 25 }, (_, index) => ({ id: `other-${index}`, title: `Other ${index}`, isMyTopic: 0 })),
  ]);
  mountLibrary();
  await screen.findByRole("link", { name: "Other 0" });
  expect(within(screen.getByRole("list", { name: "证据专区" })).getAllByRole("listitem")).toHaveLength(24);
  expect(screen.getByRole("link", { name: "Native result" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Other 24" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /显示更多.*2/ }));
  expect(within(screen.getByRole("list", { name: "证据专区" })).getAllByRole("listitem")).toHaveLength(26);
  expect(screen.getByRole("link", { name: "Other 24" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /^Owned/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /显示更多/ })).not.toBeInTheDocument();
});

it("resets a non-default ranking through the top filter popover", async () => {
  mountLibrary("view=zones&scope=recommended&rank=active");
  await screen.findByRole("link", { name: "Linked source" });
  await chooseRanking("推荐");
  await userEvent.click(screen.getByRole("button", { name: "查看结果" }));
  await waitFor(() => expect(source.request).toHaveBeenCalledWith("recommend", {}, expect.any(AbortSignal)));
  expect(currentParams().get("rank")).toBe("recommend");
  expect(screen.queryByRole("button", { name: /^移除筛选：/ })).not.toBeInTheDocument();
});

it("opens a mapped native zone with the complete library return query", async () => {
  source.request.mockImplementation(async operation => (operation === "classifications" || operation === "mine") ? [] : records.map(record => ({ ...record, describe: "heart" })));
  mountLibrary(libraryQuery);
  const link = await screen.findByRole("link", { name: "Linked source" });
  await waitFor(() => expect(link).toHaveAttribute("href", "/app/frontier/zones/native-linked?tab=cards"));
  await userEvent.click(link);
  expect(screen.getByLabelText("当前页面")).toHaveTextContent("/app/frontier/zones/native-linked?tab=cards");
  expect(JSON.parse(screen.getByLabelText("返回上下文").textContent ?? "null")).toEqual({ evidenceFrom: { to: `/app/frontier?${libraryQuery}`, label: "证据专区" } });
});

it("keeps an unmapped zone reachable through its source route with the same return context", async () => {
  source.request.mockImplementation(async operation => (operation === "classifications" || operation === "mine") ? [] : records.map(record => ({ ...record, describe: "heart" })));
  mountLibrary(libraryQuery);
  const link = await screen.findByRole("link", { name: "Independent source" });
  expect(link).toHaveAttribute("href", `/app/evidence-zone?${libraryQuery}&zone=independent`);
  await userEvent.click(link);
  expect(screen.getByLabelText("当前页面")).toHaveTextContent(`/app/evidence-zone?${libraryQuery}&zone=independent`);
  expect(JSON.parse(screen.getByLabelText("返回上下文").textContent ?? "null")).toEqual({ evidenceFrom: { to: `/app/frontier?${libraryQuery}`, label: "证据专区" } });
});

it("keeps source navigation usable when associations cannot be read", async () => {
  source.links.mockRejectedValue(new Error("Associations unavailable"));
  mountLibrary();
  expect(await screen.findByRole("link", { name: "Linked source" })).toHaveAttribute("href", "/app/evidence-zone?view=zones&scope=recommended&zone=linked");
  expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
  expect(screen.queryByText("暂无专区")).not.toBeInTheDocument();
});

it("clears personal search on entering the unified directory and never writes a pending draft back", async () => {
  mountFrontier("/app/frontier?view=zones&scope=mine&q=native-query");
  await screen.findByRole("link", { name: "Native result" });
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索" }), { target: { value: "pending-native-query" } });
  await userEvent.click(zoneNavigation().getByRole("button", { name: "全部专区" }));
  await screen.findByRole("link", { name: "Linked source" });
  await flushSearchDelay();
  expect(currentParams().get("scope")).toBe("recommended");
  expect(currentParams().get("view")).toBe("zones");
  expect(currentParams().has("q")).toBe(false);
  expect(screen.getByRole("searchbox", { name: "搜索专区" })).toHaveValue("");
});

it("clears directory filters when opening My Following and never replays its query", async () => {
  source.request.mockImplementation(async operation => operation === "create-permission" ? 1 : (operation === "classifications" || operation === "mine") ? [] : records.map(record => ({ ...record, describe: "heart" })));
  mountFrontier(`/app/frontier?${libraryQuery}`);
  await screen.findByRole("link", { name: "Linked source" });
  await userEvent.click(zoneNavigation().getByRole("button", { name: "我的关注" }));
  await screen.findByRole("link", { name: "Native result" });
  await flushSearchDelay();
  expect(currentParams().get("view")).toBe("zones");
  expect(currentParams().get("scope")).toBe("mine");
  for (const name of ["q", "libraryView", "rank", "classification"]) expect(currentParams().has(name)).toBe(false);
  expect(screen.getByRole("searchbox", { name: "搜索" })).toHaveValue("");
  expect(topics.fetchZoneDirectory).toHaveBeenLastCalledWith("mine", { specialty: null, q: "" });
  expect(zoneNavigation().getAllByRole("button").map(button => button.textContent)).toEqual(["全部专区", "临床专区", "我的关注"]);
  expect(zoneNavigation().getByRole("button", { name: "我的关注" })).toHaveAttribute("aria-pressed", "true");
});

it.each([
  ["", "recommended"], ["recommended", "recommended"], ["library", "recommended"], ["community", "recommended"], ["factory", "recommended"],
])("resolves the %s bookmark to %s while preserving its search", async (scope, destination) => {
  mountFrontier(`/app/frontier?view=zones${scope ? `&scope=${scope}` : ""}&q=heart&zoneSpecialty=oncology&factoryReview=review-1&factoryTopic=topic-1`);
  await waitFor(() => expect(currentParams().get("scope")).toBe(destination));
  expect(currentParams().get("q")).toBe("heart");
  for (const key of ["zoneSpecialty", "factoryReview", "factoryTopic"]) expect(currentParams().has(key)).toBe(false);
  expect(zoneNavigation().getAllByRole("button").map(button => button.textContent)).toEqual(["全部专区", "临床专区", "我的关注"]);
  expect(zoneNavigation().getByRole("button", { name: "全部专区" })).toHaveAttribute("aria-pressed", "true");
  expect(topics.fetchZoneDirectory).toHaveBeenCalledWith("recommended", { specialty: null, q: "" });
});

it.each(["owned", "following"])("redirects the retired %s personal directory to My Following", async scope => {
  mountFrontier(`/app/frontier?view=zones&scope=${scope}&q=native-query&zoneSpecialty=oncology`);
  await screen.findByRole("link", { name: "Native result" });
  expect(currentParams().get("scope")).toBe("mine");
  expect(currentParams().get("q")).toBe("native-query");
  expect(currentParams().has("zoneSpecialty")).toBe(false);
  expect(zoneNavigation().getByRole("button", { name: "我的关注" })).toHaveAttribute("aria-pressed", "true");
});

it("clears retired factory context when returning to another frontier view", async () => {
  mountFrontier("/app/frontier?view=zones&scope=factory&factoryReview=review-1&factoryTopic=topic-1");
  await screen.findByRole("link", { name: "Linked source" });
  await userEvent.click(viewNavigation().getByRole("link", { name: "全部" }));
  expect(currentParams().get("view")).toBe("all");
  for (const key of ["scope", "factoryReview", "factoryTopic"]) expect(currentParams().has(key)).toBe(false);
});

it("keeps source ranking pending until results are applied and discards a cancelled change", async () => {
  mountLibrary(libraryQuery);
  await screen.findByRole("link", { name: "Linked source" });
  const user = userEvent.setup();
  const trigger = zoneFilterTrigger();
  const reads = source.request.mock.calls.length;
  await chooseRanking("活跃榜");
  expect(source.request).toHaveBeenCalledTimes(reads);
  expect(currentParams().get("rank")).toBe("score");
  expect(currentParams().get("q")).toBe("heart");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(currentParams().get("rank")).toBe("score");
  const ranking = await openRankingFilters();
  expect(ranking.getByRole("button", { name: "同评高分" })).toHaveAttribute("aria-pressed", "true");
  await chooseRanking("活跃榜");
  expect(source.request).toHaveBeenCalledTimes(reads);
  await user.click(screen.getByRole("button", { name: "查看结果" }));
  await waitFor(() => expect(source.request).toHaveBeenCalledWith("active", {}, expect.any(AbortSignal)));
  expect(source.request.mock.calls.filter(([operation]) => operation === "active")).toHaveLength(1);
  expect(currentParams().get("rank")).toBe("active");
  expect(currentParams().get("q")).toBeNull();
  expect(currentParams().get("view")).toBe("zones");
  expect(currentParams().get("scope")).toBe("recommended");
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("combines both directories in one interleaved list with the native URL and follow action", async () => {
  mountLibrary();
  await screen.findByRole("link", { name: "Independent source" });
  const list = within(screen.getByRole("list", { name: "证据专区" }));
  expect(list.getAllByRole("link").map(link => link.textContent)).toEqual(["Native result", "Linked source", "Independent source"]);
  expect(list.getByRole("link", { name: "Native result" })).toHaveAttribute("href", "/app/frontier/zones/zone_glp1");
  expect(within(list.getAllByRole("listitem")[0]).getByRole("button", { name: "已关注" })).toBeInTheDocument();
  expect(list.getByRole("button", { name: "取消关注Linked source" })).toBeEnabled();
  expect(screen.getByRole("heading", { level: 1, name: "证据专区" })).toBeInTheDocument();
});

it("deduplicates verified native associations while retaining unassociated equal titles and provider ids", async () => {
  topics.fetchZoneDirectory.mockImplementation(async view => topicDirectory(view, [
    topicZone({ id: "native-linked", title: "Native linked", following: true }),
    topicZone({ id: "independent", title: "Independent source" }),
  ]));
  mountLibrary();
  await screen.findByRole("button", { name: "取消关注Independent source" });
  const list = within(screen.getByRole("list", { name: "证据专区" }));
  expect(list.getAllByRole("listitem")).toHaveLength(3);
  expect(list.queryByRole("link", { name: "Linked source" })).not.toBeInTheDocument();
  expect(list.getByRole("link", { name: "Native linked" })).toHaveAttribute("href", "/app/frontier/zones/native-linked");
  expect(list.getAllByRole("link", { name: "Independent source" }).map(link => link.getAttribute("href"))).toEqual([
    "/app/evidence-zone?view=zones&scope=recommended&zone=independent",
    "/app/frontier/zones/independent",
  ]);
});

it("applies the same search to native themes and the source title search", async () => {
  topics.fetchZoneDirectory.mockImplementation(async view => topicDirectory(view, [
    topicZone({ id: "native-heart", title: "Heart native theme" }),
    topicZone({ id: "native-other", title: "Other native theme" }),
  ]));
  source.request.mockImplementation(async operation => operation === "search" ? [{ id: "source-heart", title: "Heart source theme" }] : []);
  mountLibrary("view=zones&scope=recommended&q=heart");
  await screen.findByRole("link", { name: "Heart source theme" });
  expect(screen.getByRole("link", { name: "Heart native theme" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Other native theme" })).not.toBeInTheDocument();
  expect(source.request).toHaveBeenCalledWith("search", { title: "heart" }, expect.any(AbortSignal));
});

it("keeps native topics available while source discovery fails, with a local source retry", async () => {
  let fail = true;
  source.request.mockImplementation(async operation => {
    if (operation === "recommend") { if (fail) throw new Error("Source directory unavailable"); return records; }
    return operation === "mine" ? [] : records;
  });
  mountLibrary();
  await screen.findByRole("button", { name: "重新加载" });
  expect(screen.getByRole("link", { name: "Native result" })).toBeInTheDocument();
  expect(screen.queryByText("暂无已发布的专区")).not.toBeInTheDocument();
  const nativeReads = topics.fetchZoneDirectory.mock.calls.length;
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByRole("link", { name: "Independent source" })).toBeInTheDocument();
  expect(topics.fetchZoneDirectory).toHaveBeenCalledTimes(nativeReads);
});

it("keeps source topics available while the native directory fails, with a local native retry", async () => {
  topics.fetchZoneDirectory.mockRejectedValueOnce(new Error("Native directory unavailable"))
    .mockImplementation(async view => topicDirectory(view, [topicZone({ title: "Native result", following: true })]));
  mountLibrary();
  await screen.findByRole("button", { name: "重新加载" });
  expect(await screen.findByRole("link", { name: "Independent source" })).toBeInTheDocument();
  expect(screen.queryByText("暂无已发布的专区")).not.toBeInTheDocument();
  const sourceReads = source.request.mock.calls.length;
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByRole("link", { name: "Native result" })).toBeInTheDocument();
  expect(source.request).toHaveBeenCalledTimes(sourceReads);
});

it("keeps source links readable but follow actions unresolved when membership cannot be confirmed", async () => {
  source.request.mockImplementation(async operation => {
    if (operation === "following") throw new Error("Membership unavailable");
    return operation === "mine" ? [] : records;
  });
  mountLibrary();
  await screen.findByRole("button", { name: "重新加载" });
  expect(await screen.findByRole("link", { name: "Independent source" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "关注状态" })).toHaveLength(2);
  for (const action of screen.getAllByRole("button", { name: "关注状态" })) expect(action).toBeDisabled();
  expect(screen.queryByRole("button", { name: "关注Independent source" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "取消关注Independent source" })).not.toBeInTheDocument();
});

it("finds source title themes through clinical and disease catalogues without replacing their destinations", async () => {
  const sourceZones = [
    { id: "linked", title: "2型糖尿病指南" },
    { id: "independent", title: "2型糖尿病药物治疗" },
  ];
  source.request.mockImplementation(async operation => operation === "mine" ? [] : sourceZones);
  mountLibrary("view=zones&scope=recommended&platformView=catalogue&q=2型糖尿病");
  await screen.findByRole("button", { name: "内分泌专业" });
  await userEvent.click(screen.getByRole("button", { name: "内分泌专业" }));
  expect(await screen.findByRole("link", { name: "2型糖尿病指南" })).toHaveAttribute("href", "/app/frontier/zones/native-linked?tab=cards");
  const checkSourceDestination = () => {
    const href = new URL(screen.getByRole("link", { name: "2型糖尿病药物治疗" }).getAttribute("href")!, "http://localhost");
    expect(href.pathname).toBe("/app/evidence-zone");
    expect(href.searchParams.get("zone")).toBe("independent");
    expect(href.searchParams.get("standard")).toBe(currentParams().get("standard"));
  };
  checkSourceDestination();
  expect(currentParams().get("standard")).toBe("specialty-endocrinology");
  await userEvent.click(zoneFilterTrigger());
  const catalogue = within(await screen.findByRole("group", { name: "分类方式" }));
  expect(catalogue.getByRole("button", { name: "临床专科" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(catalogue.getByRole("button", { name: "疾病" }));
  expect(currentParams().get("catalogueKind")).toBe("disease");
  expect(currentParams().has("standard")).toBe(false);
  expect(currentParams().get("q")).toBe("2型糖尿病");
  expect(zoneFilterTrigger()).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(screen.getByRole("button", { name: "2 型糖尿病" }));
  expect(currentParams().get("standard")).toBe("disease-diabetes");
  expect(screen.getByRole("link", { name: "2型糖尿病指南" })).toHaveAttribute("href", "/app/frontier/zones/native-linked?tab=cards");
  checkSourceDestination();
  expect(source.request).toHaveBeenCalledWith("recommend", {}, expect.any(AbortSignal));
  expect(source.request.mock.calls.some(([operation]) => operation === "search")).toBe(false);
});

it("keeps unmatched native and source zones accessible from the unassociated catalogue row", async () => {
  topics.fetchZoneDirectory.mockImplementation(async view => topicDirectory(view, [topicZone({
    id: "unknown-native", title: "罕见病数据登记", keywords: [], specialties: [], scope: "2型糖尿病仅作背景", following: true,
  })]));
  source.links.mockResolvedValue({ links: [] });
  source.request.mockImplementation(async operation => operation === "mine" ? [] : [
    { id: "unknown-source", title: "影像算法验证", describe: "2型糖尿病仅作背景" },
    { id: "diabetes-source", title: "2型糖尿病药物治疗" },
  ]);
  mountLibrary("view=zones&scope=recommended&platformView=catalogue");
  await screen.findByText("1 / 3");
  await userEvent.click(screen.getByRole("button", { name: "未关联到此目录的专区" }));
  expect(currentParams().get("standard")).toBe("unmapped");
  const list = within(screen.getByRole("list", { name: "证据专区" }));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  expect(list.getByRole("link", { name: "罕见病数据登记" })).toHaveAttribute("href", "/app/frontier/zones/unknown-native");
  expect(list.getByRole("link", { name: "影像算法验证" })).toHaveAttribute("href", "/app/evidence-zone?view=zones&scope=recommended&platformView=catalogue&standard=unmapped&zone=unknown-source");
  expect(list.queryByRole("link", { name: "2型糖尿病药物治疗" })).not.toBeInTheDocument();
  expect(list.getByRole("button", { name: "已关注" })).toBeInTheDocument();
  expect(list.getByRole("button", { name: "取消关注影像算法验证" })).toBeEnabled();
});

it("continues source catalogue browsing when the native directory is unavailable", async () => {
  topics.fetchZoneDirectory.mockRejectedValue(new Error("Native directory unavailable"));
  source.request.mockImplementation(async operation => operation === "mine" ? [] : [{ id: "independent", title: "2型糖尿病药物治疗" }]);
  mountLibrary("view=zones&scope=recommended&platformView=catalogue");
  await screen.findByRole("button", { name: "重新加载" });
  await screen.findByText("1 / 1");
  await userEvent.click(screen.getByRole("button", { name: "内分泌专业" }));
  expect(await screen.findByRole("link", { name: "2型糖尿病药物治疗" })).toHaveAttribute("href", "/app/evidence-zone?view=zones&scope=recommended&platformView=catalogue&standard=specialty-endocrinology&zone=independent");
  expect(screen.queryByRole("link", { name: "Native result" })).not.toBeInTheDocument();
  expect(screen.queryByText("暂无关联专题")).not.toBeInTheDocument();
});
