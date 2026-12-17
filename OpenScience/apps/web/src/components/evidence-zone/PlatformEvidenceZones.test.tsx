import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { frontierItem } from "@/components/frontier/__fixtures__/frontierItems";
import { topicDefinition, topicDirectory, topicPreview } from "@/components/frontier/__fixtures__/zoneDirectory";
import { cardRecord, zone } from "@/components/frontier/zone/__fixtures__/zones";
import type { ZoneItemsPage, ZonePreview } from "@/lib/evidenceTopicClient";
import { PlatformEvidenceZones } from "./PlatformEvidenceZones";
import { invalidateEvidenceZoneData } from "./useEvidenceZoneData";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

type TopicApi = typeof import("@/lib/evidenceTopicClient");
const api = vi.hoisted(() => ({
  fetchZoneDirectory: vi.fn<TopicApi["fetchZoneDirectory"]>(),
  fetchZone: vi.fn<TopicApi["fetchZone"]>(),
  fetchZoneItems: vi.fn<TopicApi["fetchZoneItems"]>(),
  fetchZoneCards: vi.fn<TopicApi["fetchZoneCards"]>(),
  followZoneSummary: vi.fn<TopicApi["followZoneSummary"]>(),
  previewZone: vi.fn<TopicApi["previewZone"]>(),
  updateZone: vi.fn<TopicApi["updateZone"]>(),
  zoneItemFeedback: vi.fn<TopicApi["zoneItemFeedback"]>(),
}));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...await original<TopicApi>(), ...api }));
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: async () => [] }));
vi.mock("@/lib/evidenceZoneLinkClient", () => ({ fetchEvidenceZoneLinks: async () => ({ links: [] }) }));

const metabolic = zone({ id: "topic-4281", slug: "metabolic-registry", title: "糖代谢登记研究", definition: topicDefinition });
const optics = zone({
  id: "topic-6829", slug: null, title: "视光测量研究", scope: "收录视光测量与检影方法。",
  keywords: ["视光测量", "检影"], specialties: [], group: "检查技术", definition: null,
});
const page = (items: ZoneItemsPage["items"]): ZoneItemsPage => ({ items, nextCursor: null, total: items.length, roleCounts: {} });
const article = (id: string, title: string) => frontierItem({ id, title, titleZh: title, titleRaw: title });
const admission = article("item-1048", "已收录的登记研究综述");
const candidate = article("item-8174", "新检索到的随访研究");
const opticsAdmission = article("item-1672", "检影方法更新");

function address(view = "directory", id = "") {
  const params = new URLSearchParams({ view: "zones", scope: "recommended", platformView: view });
  if (id) params.set("platformZone", id);
  return `/app/frontier?${params}`;
}
function mount(path = address()) {
  return render(<MemoryRouter initialEntries={[path]}><PlatformEvidenceZones toolbar={{}} /></MemoryRouter>);
}

beforeEach(() => {
  vi.resetAllMocks();
  // jsdom has no layout; preserve a viewport and trigger box for detached-anchor checks.
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1024);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(768);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return DOMRect.fromRect({ x: 24, y: 24, width: this.tagName === "BUTTON" ? 160 : 800, height: this.tagName === "BUTTON" ? 36 : 600 });
  });
  invalidateEvidenceZoneData("native-zones");
  api.fetchZoneDirectory.mockResolvedValue(topicDirectory("recommended", [metabolic, optics, metabolic]));
  api.fetchZone.mockImplementation(async id => id === metabolic.id ? metabolic : optics);
  api.fetchZoneItems.mockImplementation(async id => page([id === metabolic.id ? admission : opticsAdmission]));
  api.fetchZoneCards.mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("preserves canonical readers and follows for directory records and leaves an unfamiliar topic unmapped", async () => {
  api.followZoneSummary.mockResolvedValue({ ...optics, following: true });
  mount();
  expect(await screen.findByRole("link", { name: metabolic.title })).toHaveAttribute("href", "/app/frontier/zones/s/metabolic-registry");
  const link = screen.getByRole("link", { name: optics.title });
  expect(link).toHaveAttribute("href", "/app/frontier/zones/topic-6829");
  expect(api.fetchZoneDirectory).toHaveBeenCalledWith("recommended", { specialty: null, q: "" });
  const directory = screen.getByRole("list", { name: "证据专区" });
  expect(within(directory).getAllByRole("listitem")).toHaveLength(2);
  const card = link.closest("li")!;
  await userEvent.click(within(card).getByRole("button", { name: "关注" }));
  expect(api.followZoneSummary).toHaveBeenCalledWith(expect.objectContaining({ id: optics.id, revision: optics.revision }), true);
  expect(await within(card).findByRole("button", { name: "已关注" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "目录对照与匹配" }));
  const comparison = await screen.findByRole("dialog", { name: "专区目录对照" });
  const row = within(comparison).getByRole("row", { name: new RegExp(optics.title) });
  expect(within(row).getByText("待关联目录")).toBeVisible();
  expect(within(row).queryByText(/3202440|03\.07|肿瘤学/)).toBeNull();
  expect(screen.queryByText(/演示|示例专区/)).toBeNull();
});

it("keeps pending reads for a previous zone out of the current zone after a view change", async () => {
  let finishPrevious!: (result: ZoneItemsPage) => void;
  const pending = new Promise<ZoneItemsPage>(resolve => { finishPrevious = resolve; });
  api.fetchZoneItems.mockImplementation(async id => id === metabolic.id ? pending : page([opticsAdmission]));
  mount(address("results", metabolic.id));
  await screen.findByRole("heading", { level: 1, name: metabolic.title });
  await userEvent.click(screen.getByRole("button", { name: "证据专区" }));
  await screen.findByRole("link", { name: optics.title });
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "目录对照与匹配" }));
  const next = screen.getByRole("row", { name: new RegExp(optics.title) });
  await userEvent.click(within(next).getByRole("button", { name: "核对匹配条件" }));
  expect(await screen.findByRole("textbox", { name: "内容范围" })).toHaveValue(optics.scope);
  await userEvent.click(screen.getByRole("tab", { name: "内容匹配" }));
  expect(await screen.findByRole("link", { name: opticsAdmission.title })).toHaveAttribute("href", "/app/frontier/items/item-1672");
  await act(async () => { finishPrevious(page([admission])); await pending; });
  expect(screen.queryByRole("link", { name: admission.title })).toBeNull();
  expect(api.fetchZoneItems).toHaveBeenCalledWith(metabolic.id, expect.objectContaining({ window: "all" }));
  expect(api.fetchZoneCards).toHaveBeenCalledWith(optics.id);
});

it("previews exactly the edited criteria, retaining memberships even when recall includes an existing item", async () => {
  api.previewZone.mockResolvedValue(topicPreview({ recent: [candidate, admission], borderline: [] }));
  mount(address("rules", metabolic.id));
  const scope = await screen.findByRole("textbox", { name: "内容范围" });
  fireEvent.change(scope, { target: { value: "成人队列随访研究" } });
  fireEvent.change(screen.getByRole("textbox", { name: "核心主题" }), { target: { value: "新随访；心血管结局" } });
  fireEvent.change(screen.getByRole("textbox", { name: "排除条件" }), { target: { value: "排除动物研究" } });
  await userEvent.click(screen.getByRole("button", { name: "校验匹配条件" }));
  expect(api.previewZone).toHaveBeenCalledTimes(1);
  expect(api.previewZone).toHaveBeenCalledWith({
    ...topicDefinition, scope: "成人队列随访研究", exclude: "排除动物研究",
    keywords: [{ label: "新随访", terms: ["新随访"] }, topicDefinition.keywords[1]],
  });
  const current = await screen.findByRole("row", { name: new RegExp(admission.title) });
  expect(within(current).getByText("专区已收录")).toBeVisible();
  const recalled = screen.getByRole("row", { name: new RegExp(candidate.title) });
  expect(within(recalled).getByText("条件召回")).toBeVisible();
  expect(within(recalled).getByRole("link")).toHaveAttribute("href", "/app/frontier/items/item-8174");
  expect(screen.getAllByRole("row", { name: new RegExp(admission.title) })).toHaveLength(1);
  expect(api.updateZone).not.toHaveBeenCalled();
  expect(api.zoneItemFeedback).not.toHaveBeenCalled();
  expect(api.followZoneSummary).not.toHaveBeenCalled();
});

it("retains existing zone membership regardless of whether preview or zone items resolve first", async () => {
  // Order 1 (failing race counterexample): preview resolves while zone items are still pending.
  const pendingItems = deferred<ZoneItemsPage>();
  api.fetchZoneItems.mockReturnValueOnce(pendingItems.promise);
  api.previewZone.mockResolvedValueOnce(topicPreview({ recent: [candidate, admission], borderline: [] }));
  const firstMount = mount(address("rules", metabolic.id));
  await screen.findByRole("textbox", { name: "内容范围" });
  await userEvent.click(screen.getByRole("button", { name: "校验匹配条件" }));
  expect(await screen.findByRole("tab", { name: "内容匹配", selected: true })).toBeVisible();
  // While existing memberships are in flight, never misclassify an admitted item as 条件召回.
  expect(screen.queryByRole("row", { name: new RegExp(admission.title) })).toBeNull();
  expect(screen.queryByText("条件召回")).toBeNull();
  expect(screen.getByText(/正在核对专区当前已收录资讯/)).toBeVisible();
  await act(async () => { pendingItems.resolve(page([admission])); await pendingItems.promise; });
  const currentAfterItems = await screen.findByRole("row", { name: new RegExp(admission.title) });
  expect(within(currentAfterItems).getByText("专区已收录")).toBeVisible();
  expect(within(currentAfterItems).queryByText("条件召回")).toBeNull();
  // Positive control: a non-member item returned by preview still renders as 条件召回.
  const recalledAfterItems = screen.getByRole("row", { name: new RegExp(candidate.title) });
  expect(within(recalledAfterItems).getByText("条件召回")).toBeVisible();
  firstMount.unmount();

  // Order 2: zone items resolve first (cached), then preview resolves while revalidation is still pending.
  invalidateEvidenceZoneData("native-zones");
  const revalidateItems = deferred<ZoneItemsPage>();
  const pendingPreview = deferred<ZonePreview>();
  api.fetchZoneItems.mockResolvedValueOnce(page([admission])).mockReturnValueOnce(revalidateItems.promise);
  api.previewZone.mockReturnValueOnce(pendingPreview.promise);
  mount(address("results", metabolic.id));
  const initialRow = await screen.findByRole("row", { name: new RegExp(admission.title) });
  expect(within(initialRow).getByText("专区已收录")).toBeVisible();
  await userEvent.click(screen.getByRole("tab", { name: "匹配规则" }));
  await screen.findByRole("textbox", { name: "内容范围" });
  await userEvent.click(screen.getByRole("button", { name: "校验匹配条件" }));
  await act(async () => {
    pendingPreview.resolve(topicPreview({ recent: [candidate, admission], borderline: [] }));
    await pendingPreview.promise;
  });
  const currentBeforeRevalidate = await screen.findByRole("row", { name: new RegExp(admission.title) });
  expect(within(currentBeforeRevalidate).getByText("专区已收录")).toBeVisible();
  expect(within(currentBeforeRevalidate).queryByText("条件召回")).toBeNull();
  const recalledBeforeRevalidate = screen.getByRole("row", { name: new RegExp(candidate.title) });
  expect(within(recalledBeforeRevalidate).getByText("条件召回")).toBeVisible();
  await act(async () => { revalidateItems.resolve(page([admission])); await revalidateItems.promise; });
  const currentAfterRevalidate = screen.getByRole("row", { name: new RegExp(admission.title) });
  expect(within(currentAfterRevalidate).getByText("专区已收录")).toBeVisible();
});

it("preserves preview recall rows with explicit recovery when existing zone items fail to load", async () => {
  api.previewZone.mockResolvedValueOnce(topicPreview({ recent: [candidate, admission], borderline: [] }));
  api.fetchZoneItems.mockRejectedValueOnce(new Error("Items unavailable")).mockResolvedValueOnce(page([admission]));
  mount(address("rules", metabolic.id));
  await screen.findByRole("textbox", { name: "内容范围" });
  await userEvent.click(screen.getByRole("button", { name: "校验匹配条件" }));
  expect(await screen.findByText(/当前已收录资讯暂未加载/)).toBeVisible();
  expect(screen.getByRole("row", { name: new RegExp(candidate.title) })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  const current = await screen.findByRole("row", { name: new RegExp(admission.title) });
  expect(within(current).getByText("专区已收录")).toBeVisible();
  expect(within(screen.getByRole("row", { name: new RegExp(candidate.title) })).getByText("条件召回")).toBeVisible();
});

it("keeps live news visible on card failure and shows only the provider's records after retry", async () => {
  const href = "/app/frontier/zones/topic-6829/evidence/supplier-27";
  const card = cardRecord({ id: "supplier-27", title: "检影方法证据综述", detail: { kind: "inline", href } });
  api.fetchZoneCards.mockRejectedValueOnce(new Error("Provider unavailable")).mockResolvedValueOnce([]).mockResolvedValueOnce([card]);
  mount(address("results", optics.id));
  expect(await screen.findByRole("link", { name: opticsAdmission.title })).toBeVisible();
  expect(screen.queryByText(/暂无可展示的证据卡片/)).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "重新加载" }));
  expect(await screen.findByText(/暂无可展示的证据卡片/)).toBeVisible();
  expect(screen.queryByRole("link", { name: card.title })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "刷新卡片" }));
  expect(await screen.findByRole("link", { name: card.title })).toHaveAttribute("href", href);
  expect(screen.queryByText(/暂无可展示的证据卡片/)).toBeNull();
  expect(api.fetchZoneCards.mock.calls).toEqual([[optics.id], [optics.id], [optics.id]]);
});


it("browses separate catalogue systems without replacing the original topic identity", async () => {
  mount(address("catalogue") + "&standard=specialty-endocrinology");
  const original = await screen.findByRole("link", { name: metabolic.title });
  expect(original).toHaveAttribute("href", "/app/frontier/zones/s/metabolic-registry");
  expect(screen.getByText("03.07")).toBeVisible();
  expect(screen.getByRole("link", { name: "查看标准依据" })).toHaveAttribute("href", expect.stringContaining("wsjkw.cq.gov.cn"));
  expect(screen.queryByRole("link", { name: optics.title })).toBeNull();
  const filter = screen.getByRole("button", { name: "分类筛选" });
  const kinds = () => within(screen.getByRole("group", { name: "分类方式" }));
  await userEvent.click(filter);
  await screen.findByRole("group", { name: "分类方式" });
  expect(kinds().getByRole("button", { name: "临床专科" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(kinds().getByRole("button", { name: "学科" }));
  await userEvent.click(screen.getByRole("button", { name: "内分泌病学与代谢病学" }));
  expect(screen.getByText("3202440")).toBeVisible();
  expect(screen.getByRole("link", { name: metabolic.title })).toHaveAttribute("href", "/app/frontier/zones/s/metabolic-registry");
  await userEvent.click(filter);
  await screen.findByRole("group", { name: "分类方式" });
  expect(kinds().getByRole("button", { name: "学科" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(kinds().getByRole("button", { name: "临床专科" }));
  expect(await screen.findByRole("list", { name: "临床专科目录" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "肿瘤科" }));
  expect(screen.getByText("暂无关联专题")).toBeVisible();
  expect(screen.getByRole("link", { name: "检索相关动态" })).toHaveAttribute("href", "/app/frontier?view=all&q=" + encodeURIComponent("肿瘤科"));
  expect(screen.queryByRole("tablist", { name: "专区浏览方式" })).not.toBeInTheDocument();
});
