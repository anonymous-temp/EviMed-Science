import { invalidateEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FrontierStatus } from "@/lib/frontierClient";
import { WebApiError } from "@/lib/apiClient";
import { SidebarSlotProvider, SidebarSlotOutlet } from "@/components/sidebar/SidebarSlot";
import { expectComposed } from "@/test/expectComposed";
import { topicDefinition, topicDirectory, topicPreview, topicZone } from "@/components/frontier/__fixtures__/zoneDirectory";
import { FrontierPage } from "./FrontierPage";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";

const client = vi.hoisted(() => ({
  useFrontierFeature: vi.fn(), fetchFrontierStatus: vi.fn(), listFrontierItems: vi.fn(), listFrontierFollows: vi.fn(),
  fetchFrontierHotBoard: vi.fn(), fetchFrontierForYou: vi.fn(), listFrontierDailies: vi.fn(), fetchFrontierDaily: vi.fn(),
}));
vi.mock("@/lib/frontierClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/frontierClient")>()), ...client }));
const topics = vi.hoisted(() => ({ fetchZoneDirectory: vi.fn(), followZoneSummary: vi.fn(), fetchZone: vi.fn(), draftZone: vi.fn(), previewZone: vi.fn(), createZone: vi.fn() }));
vi.mock("@/lib/evidenceTopicClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/evidenceTopicClient")>()), ...topics }));
const evidence = vi.hoisted(() => ({ request: vi.fn(), links: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: evidence.request }));
vi.mock("@/lib/evidenceZoneLinkClient", async original => ({ ...await original<typeof import("@/lib/evidenceZoneLinkClient")>(), fetchEvidenceZoneLinks: evidence.links }));
vi.mock("@/lib/evidenceZoneCreationClient", async original => ({ ...await original<typeof import("@/lib/evidenceZoneCreationClient")>(), createEvidenceZone: evidence.create }));

const status = (): FrontierStatus => ({
  enabled: true, audience: "all", plugin: { state: "ok", lastPullAt: null }, lastPublishedAt: null, lastDailyDay: null,
  sources: { total: 1, enabled: 1, healthy: 1, degraded: 0, unreadable: 0, drifted: 0, planned: 0 }, counts: { today: 0, selectedToday: 0 },
  personalization: "off", capabilities: { saveToLibrary: false, abstractZh: false, forYou: false, hot: false, daily: false },
  versions: { content: "1", hot: null, daily: null },
});

const glp1 = topicZone({ latest: { itemId: "i1", title: "司美格鲁肽心血管结局的新分析", at: "2026-10-28T08:00:00Z" }, cards: 2 });
const adc = topicZone({ id: "zone_adc", title: "ADC 治疗 HER2 低表达乳腺癌", scope: "抗体偶联药物用于 HER2 低表达乳腺癌的治疗研究", keywords: ["ADC", "HER2", "乳腺癌"], group: "乳腺癌", specialties: [{ key: "oncology", label: "肿瘤" }], counts: { week: 12, month: 40, all: 90 }, slug: "adc-her2-low" });
const mineOwn = topicZone({ id: "zone_own", title: "我关心的 SGLT2", kind: "user", published: false, following: true, creator: "我" });
const minePublished = topicZone({ id: "zone_pub", title: "我公开的专区", kind: "user", published: true, following: true });
const followed = topicZone({ id: "zone_f", title: "关注的平台专区", following: true });

function Where() { const location = useLocation(); return <pre data-testid="where">{location.pathname + location.search}</pre>; }
function ZoneStub() { const location = useLocation(); return <><pre data-testid="state">{JSON.stringify(location.state)}</pre><Where /></>; }
const where = () => screen.getByTestId("where").textContent ?? "";
const pageNavigation = () => screen.getByRole("complementary", { name: "前沿动态分类" });
const viewNavigation = () => within(within(pageNavigation()).getByRole("navigation", { name: "动态视图" }));
const zoneNavigation = () => within(within(pageNavigation()).getByRole("group", { name: "专区视图" }));

async function openCatalogueFilters(trigger: HTMLElement, scope: Pick<typeof screen, "findByRole"> = screen) {
  // jsdom has no layout, so give the floating popover a visible anchor and viewport.
  const viewport = document.documentElement;
  const dimensions = { clientWidth: viewport.clientWidth || 1024, clientHeight: 768 };
  const originals = Object.entries(dimensions).map(([name, value]) => {
    const original = Object.getOwnPropertyDescriptor(viewport, name);
    Object.defineProperty(viewport, name, { configurable: true, value });
    return { name, original };
  });
  const anchor = vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(80, 96, 128, 36));
  onTestFinished(() => {
    anchor.mockRestore();
    for (const { name, original } of originals) {
      if (original) Object.defineProperty(viewport, name, original);
      else Reflect.deleteProperty(viewport, name);
    }
  });
  await userEvent.click(trigger);
  const dialog = await scope.findByRole("dialog", { name: "分类方式" });
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(trigger).toHaveAttribute("aria-controls", dialog.id);
  return within(within(dialog).getByRole("group", { name: "分类方式" }));
}

function mount(path = "/app/frontier?view=zones") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SidebarSlotProvider>
      <aside data-testid="frontier-sidebar"><SidebarSlotOutlet name="frontier" /></aside>
      <Routes>
        <Route path="/app/frontier" element={<><FrontierPage /><Where /></>} />
        <Route path="/app/frontier/zones/*" element={<ZoneStub />} />
        <Route path="*" element={<Where />} />
      </Routes>
      </SidebarSlotProvider>
    </MemoryRouter>,
  );
}

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  invalidateEvidenceZoneData("native-zones");
  vi.clearAllMocks();
  // jsdom has no layout; preserve a viewport and trigger box for Radix Popover hideWhenDetached checks.
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1024);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(768);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return DOMRect.fromRect({ x: 24, y: 24, width: this.tagName === "BUTTON" ? 160 : 800, height: this.tagName === "BUTTON" ? 36 : 600 });
  });
  sessionStorage.removeItem("evimed.evidence-zone-create.pending");
  evidence.request.mockImplementation(async operation => operation === "create-permission" ? 1 : operation === "recommend" || operation === "search" ? [{ id: "square-glp1", title: "广场 GLP-1 专区" }] : []);
  evidence.links.mockResolvedValue({ links: [] });
  client.useFrontierFeature.mockReturnValue("on");
  client.fetchFrontierStatus.mockResolvedValue(status());
  client.listFrontierItems.mockResolvedValue({ items: [], nextCursor: null, version: "1", mode: "list", related: false, restarted: false });
  client.listFrontierFollows.mockResolvedValue([]);
  client.fetchFrontierHotBoard.mockResolvedValue(null);
  topics.fetchZoneDirectory.mockImplementation(async (view: "recommended" | "mine" | "community") =>
    topicDirectory(view, view === "recommended" ? [glp1, adc] : view === "mine" ? [mineOwn, minePublished, followed] : [followed], view === "mine" ? { userZones: { count: 2, max: 30 } } : {}));
});

describe("证据专区 opens in place", () => {
  it.each(["", "&scope=library", "&scope=factory"])("keeps the directory layout while feature access is pending at %s", scope => {
    client.useFrontierFeature.mockReturnValue("loading");
    mount(`/app/frontier?view=zones${scope}`);
    const pending = screen.getByRole("status", { name: "正在加载证据专区" });
    expect(pending.querySelector(".evidence-zone-directory-grid")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "专区视图" })).toBeInTheDocument();
    expect(viewNavigation().getByRole("link", { name: "证据专区" })).toHaveAttribute("aria-current", "page");
    expect(topics.fetchZoneDirectory).not.toHaveBeenCalled();
    expect(evidence.request).not.toHaveBeenCalled();
    expect(client.fetchFrontierStatus).not.toHaveBeenCalled();
    expect(client.listFrontierItems).not.toHaveBeenCalled();
  });

  it("opens native and source zones together with one discovery destination", async () => {
    mount("/app/frontier");
    await userEvent.click(await viewNavigation().findByRole("link", { name: "证据专区" }));
    await waitFor(() => expect(where()).toBe("/app/frontier?view=zones&scope=recommended"));
    expect(zoneNavigation().getByRole("button", { name: "全部专区" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("link", { name: glp1.title })).toHaveAttribute("href", "/app/frontier/zones/zone_glp1");
    expect(await screen.findByRole("link", { name: "广场 GLP-1 专区" })).toHaveAttribute("href", "/app/evidence-zone?view=zones&scope=recommended&zone=square-glp1");
    const directory = within(screen.getByRole("list", { name: "证据专区" }));
    expect(directory.getByRole("link", { name: glp1.title })).toBeInTheDocument();
    expect(directory.getByRole("link", { name: "广场 GLP-1 专区" })).toBeInTheDocument();
    const facts = expectComposed(document.body, { tablists: 0, stepRail: false, toolbar: false });
    expect(screen.getByRole("heading", { level: 1, name: "证据专区" })).toBeInTheDocument();
    const destination = viewNavigation().getByRole("link", { name: "证据专区" });
    const navigation = screen.getByRole("group", { name: "专区视图" });
    const sidebar = pageNavigation();
    expect(destination).toHaveAttribute("aria-current", "page");
    expect(sidebar).toHaveAttribute("data-frontier-page-navigation");
    expect(document.querySelector("[data-page-chrome]")).toContainElement(sidebar);
    expect(sidebar).toContainElement(destination);
    expect(sidebar).toContainElement(navigation);
    expect(facts.header).not.toContainElement(navigation);
    expect(facts.header).toHaveClass("min-h-control");
    expect(within(navigation).getAllByRole("button").map(button => button.textContent)).toEqual(["全部专区", "临床专区", "我的关注"]);
    expect(zoneNavigation().getByRole("button", { name: "全部专区" })).toHaveAttribute("aria-pressed", "true");
    expect(facts.chrome).toContainElement(screen.getByRole("searchbox", { name: "搜索专区" }));
    expect(facts.chrome).toHaveAttribute("data-full-width-sticky-chrome");
    expect(facts.chrome?.querySelector("[data-frontier-search-bar]")).toContainElement(screen.getByRole("searchbox", { name: "搜索专区" }));
    expect(topics.fetchZoneDirectory.mock.calls.map(([view]) => view)).toEqual(["recommended"]);
  });

  it("searches native and source zones through the same field", async () => {
    mount();
    await screen.findByRole("link", { name: adc.title });
    const search = screen.getByRole("searchbox", { name: "搜索专区" });
    await userEvent.type(search, "GLP{Enter}");
    await waitFor(() => expect(where()).toBe("/app/frontier?view=zones&scope=recommended&q=GLP"));
    expect(evidence.request).toHaveBeenCalledWith("search", { title: "GLP" }, expect.any(AbortSignal));
    const directory = within(screen.getByRole("list", { name: "证据专区" }));
    expect(directory.getByRole("link", { name: glp1.title })).toBeInTheDocument();
    expect(await directory.findByRole("link", { name: "广场 GLP-1 专区" })).toBeInTheDocument();
    expect(directory.queryByRole("link", { name: adc.title })).not.toBeInTheDocument();
    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
  });

  it("keeps platform workspace bookmarks and removes their context from other destinations", async () => {
    const address = "/app/frontier?view=zones&scope=recommended&platformView=directory&standard=unmapped&platformZone=zone_glp1&q=GLP";
    mount(address);
    await screen.findByRole("heading", { name: "临床专区" });
    expect(where()).toBe(address);
    expect(viewNavigation().getByRole("link", { name: "全部" })).toHaveAttribute("href", "/app/frontier?view=all");
    await userEvent.click(zoneNavigation().getByRole("button", { name: "我的关注" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=mine");
  });

  it("switches between the unified directory and followed zones and clears their scope when leaving", async () => {
    mount("/app/frontier?view=zones&scope=library");
    await screen.findByRole("link", { name: "广场 GLP-1 专区" });
    await userEvent.click(zoneNavigation().getByRole("button", { name: "我的关注" }));
    await waitFor(() => expect(topics.fetchZoneDirectory).toHaveBeenLastCalledWith("mine", { specialty: null, q: "" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=mine");
    expect(zoneNavigation().getByRole("button", { name: "我的关注" })).toHaveAttribute("aria-pressed", "true");
    await screen.findByRole("link", { name: followed.title });
    expect(screen.queryByRole("link", { name: mineOwn.title })).not.toBeInTheDocument();
    await userEvent.click(zoneNavigation().getByRole("button", { name: "全部专区" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended");
    await userEvent.click(viewNavigation().getByRole("link", { name: "全部" }));
    expect(where()).toBe("/app/frontier?view=all");
  });

  it("nests clinical catalogue destinations and filters, preserving the search between public views", async () => {
    mount("/app/frontier?view=zones&scope=recommended&q=GLP");
    await screen.findByRole("link", { name: glp1.title });
    await userEvent.click(zoneNavigation().getByRole("button", { name: "临床专区" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended&q=GLP&libraryView=catalogue");
    expect(await screen.findByRole("heading", { name: "临床专区", level: 1 })).toBeInTheDocument();
    expect(zoneNavigation().getByRole("button", { name: "临床专区" })).toHaveAttribute("aria-pressed", "true");
    const zoneLink = viewNavigation().getByRole("link", { name: "证据专区" });
    const filters = within(pageNavigation()).getByRole("button", { name: "分类筛选" });
    expect(pageNavigation()).toContainElement(zoneLink);
    expect(pageNavigation()).toContainElement(filters);
    expect(filters).toHaveAttribute("aria-expanded", "false");
    const kinds = await openCatalogueFilters(filters);
    expect(kinds.getByRole("button", { name: "临床专科" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(kinds.getByRole("button", { name: "疾病" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended&q=GLP&libraryView=catalogue&catalogueKind=disease");
    expect(filters).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tablist", { name: "专区浏览方式" })).not.toBeInTheDocument();
    await userEvent.click(zoneNavigation().getByRole("button", { name: "全部专区" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended&q=GLP");
    expect(await screen.findByRole("link", { name: glp1.title })).toBeInTheDocument();
  });

  it.each(["libraryView=catalogue", "platformView=catalogue", "standard=specialty-endocrinology"])("keeps the clinical destination selected for the %s bookmark", async address => {
    mount(`/app/frontier?view=zones&scope=recommended&${address}`);
    await screen.findByRole("heading", { name: "临床专区", level: 1 });
    expect(zoneNavigation().getByRole("button", { name: "临床专区" })).toHaveAttribute("aria-pressed", "true");
    expect(where()).toContain(address);
    const kinds = await openCatalogueFilters(within(pageNavigation()).getByRole("button", { name: "分类筛选" }));
    await userEvent.click(kinds.getByRole("button", { name: "学科" }));
    expect(await screen.findByRole("list", { name: "学科目录" })).toBeInTheDocument();
    expect(zoneNavigation().getByRole("button", { name: "临床专区" })).toHaveAttribute("aria-pressed", "true");
    const params = new URL(where(), "http://localhost").searchParams;
    expect(params.get("catalogueKind")).toBe("discipline");
    expect(params.has("standard")).toBe(false);
    await userEvent.click(zoneNavigation().getByRole("button", { name: "我的关注" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=mine");
  });

  it("keeps the clinical destination and nested classification filters reachable below 768px", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(736);
    onTestFinished(() => width.mockRestore());
    mount();
    await screen.findByRole("link", { name: glp1.title });
    const navigation = pageNavigation();
    expect(within(navigation).getByRole("navigation", { name: "动态视图" })).toHaveClass("overflow-x-auto");
    expect(screen.queryByRole("button", { name: "版面与筛选" })).not.toBeInTheDocument();
    await userEvent.click(within(navigation).getByRole("button", { name: "临床专区" }));
    expect(await screen.findByRole("heading", { level: 1, name: "临床专区" })).toBeInTheDocument();
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended&libraryView=catalogue");
    expect(zoneNavigation().getByRole("button", { name: "临床专区" })).toHaveAttribute("aria-pressed", "true");
    const kinds = await openCatalogueFilters(within(navigation).getByRole("button", { name: "分类筛选" }));
    await userEvent.click(kinds.getByRole("button", { name: "学科" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended&libraryView=catalogue&catalogueKind=discipline");
    expect(await screen.findByRole("list", { name: "学科目录" })).toBeInTheDocument();
  });

  it("excludes owned native zones and creation counts from My Following", async () => {
    mount("/app/frontier?view=zones&scope=mine");
    expect(await screen.findByRole("link", { name: followed.title })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: mineOwn.title })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: minePublished.title })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: `取消关注“${followed.title}”` })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("已建 2 / 30 个")).not.toBeInTheDocument();
    expect(screen.getByText("主题追踪 1 个")).toBeInTheDocument();
  });

  it("excludes provider ownership and deduplicates source zones already represented by followed native topics", async () => {
    const own = { id: "external-own", title: "本人广场专区" };
    const linked = { id: "external-linked", title: "已经关联的广场专区" };
    evidence.request.mockImplementation(async operation => operation === "mine" ? [own] : operation === "following" ? [own, linked, { id: "external-followed", title: "关注的广场专区" }] : []);
    evidence.links.mockResolvedValue({ links: [{ zoneId: followed.id, topicId: linked.id }] });
    mount("/app/frontier?view=zones&scope=mine");
    await screen.findByRole("link", { name: "关注的广场专区" });
    expect(screen.getByRole("link", { name: followed.title })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: own.title })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: linked.title })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: mineOwn.title })).not.toBeInTheDocument();
  });

  it("uses explicit native ownership on filtered results instead of list positions", async () => {
    topics.fetchZoneDirectory.mockResolvedValue(topicDirectory("mine", [{ ...followed, owned: false }, { ...mineOwn, owned: true }], { userZones: { count: 8, max: 30 } }));
    mount("/app/frontier?view=zones&scope=mine&q=SGLT2");
    expect(await screen.findByRole("link", { name: followed.title })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: mineOwn.title })).not.toBeInTheDocument();
  });

  it("removes a native unfollow from My Following and updates its scoped count", async () => {
    topics.followZoneSummary.mockResolvedValue({ ...followed, following: false, revision: 2 });
    mount("/app/frontier?view=zones&scope=mine");
    await userEvent.click(await screen.findByRole("button", { name: `取消关注“${followed.title}”` }));
    await waitFor(() => expect(screen.queryByRole("link", { name: followed.title })).not.toBeInTheDocument());
    expect(await screen.findByText("还没有关注专区")).toBeInTheDocument();
    expect(screen.getByText("主题追踪 0 个")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: mineOwn.title })).not.toBeInTheDocument();
  });

  it.each(["library", "community", "factory"])("opens the unified directory for the %s bookmark and preserves its query", async scope => {
    mount(`/app/frontier?view=zones&scope=${scope}&q=GLP&zoneSpecialty=oncology`);
    await screen.findByRole("link", { name: "广场 GLP-1 专区" });
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended&q=GLP");
    expect(topics.fetchZoneDirectory).toHaveBeenCalledWith("recommended", { specialty: null, q: "" });
    expect(screen.getByRole("link", { name: glp1.title })).toBeInTheDocument();
    expect(evidence.request).toHaveBeenCalledWith("search", { title: "GLP" }, expect.any(AbortSignal));
    expect(zoneNavigation().getByRole("button", { name: "全部专区" })).toHaveAttribute("aria-pressed", "true");
  });

  it.each(["owned", "mine", "following", "library&libraryView=following"])("normalizes %s to My Following and clears hidden classifications while preserving feed specialty", async scope => {
    mount(`/app/frontier?view=zones&scope=${scope}&zoneSpecialty=oncology&classification=cardio&q=heart&specialty=oncology`);
    await waitFor(() => expect(topics.fetchZoneDirectory).toHaveBeenCalledWith("mine", { specialty: null, q: "heart" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=mine&q=heart&specialty=oncology");
    expect(screen.queryByRole("button", { name: "专科" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "疾病领域" })).not.toBeInTheDocument();
  });

  it("searches followed zones as the reader types without searching the feed", async () => {
    mount("/app/frontier?view=zones&scope=mine");
    await screen.findByRole("link", { name: followed.title });
    topics.fetchZoneDirectory.mockResolvedValue(topicDirectory("mine", [{ ...adc, following: true }]));
    await userEvent.type(screen.getByRole("searchbox", { name: "搜索" }), "ADC");
    await waitFor(() => expect(topics.fetchZoneDirectory).toHaveBeenLastCalledWith("mine", { specialty: null, q: "ADC" }));
    expect(where()).toBe("/app/frontier?view=zones&scope=mine&q=ADC");
    expect(await screen.findByText("主题追踪 1 个")).toBeInTheDocument();
    expect(client.listFrontierItems.mock.calls.some(([query]) => query.q)).toBe(false);
  });

  it.each(["recommended", "mine", "library"])("offers the shared creator in the %s header only with confirmed permission", async scope => {
    mount(`/app/frontier?view=zones&scope=${scope}`);
    const create = await screen.findByRole("button", { name: "新建专区" });
    expect(document.querySelector("[data-page-header]")).toContainElement(create);
    expect(screen.getByTestId("frontier-sidebar")).not.toContainElement(create);
    await userEvent.click(create);
    const drawer = await screen.findByRole("dialog", { name: "新建专区" });
    expect(within(drawer).getByRole("textbox", { name: "想持续看什么？" })).toBeInTheDocument();
    expect(evidence.request.mock.calls.some(([operation]) => operation === "create-permission")).toBe(true);
  });

  it.each(["recommended", "mine", "library"])("hides the %s create action despite native canCreate when publisher permission is denied", async scope => {
    evidence.request.mockResolvedValue(0);
    mount(`/app/frontier?view=zones&scope=${scope}&new=1&fromItem=denied-item`);
    await waitFor(() => expect(evidence.request.mock.calls.some(([operation]) => operation === "create-permission")).toBe(true));
    await waitFor(() => expect(where()).not.toContain("new=1"));
    expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "新建专区" })).not.toBeInTheDocument();
    expect(topics.draftZone).not.toHaveBeenCalled();
  });

  it("waits for permission before consuming a requested creation seed", async () => {
    let allow!: (permission: number) => void;
    const permission = new Promise<number>(resolve => { allow = resolve; });
    evidence.request.mockImplementation(async operation => operation === "create-permission" ? permission : []);
    topics.draftZone.mockResolvedValue({ draft: { title: "来自这条动态", definition: topicDefinition }, readings: [], suggestions: { narrower: [], broader: [] }, preview: topicPreview(), similar: [] });
    mount("/app/frontier?view=zones&new=1&fromItem=item-7");
    await waitFor(() => expect(evidence.request.mock.calls.some(([operation]) => operation === "create-permission")).toBe(true));
    expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "新建专区" })).not.toBeInTheDocument();
    expect(where()).toContain("new=1");
    await act(async () => allow(1));
    const drawer = await screen.findByRole("dialog", { name: "新建专区" });
    expect(await within(drawer).findByRole("textbox", { name: "名称" })).toHaveValue("来自这条动态");
    expect(topics.draftZone).toHaveBeenCalledWith({ text: "", baseZoneId: null, fromItemId: "item-7" });
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended");
  });

  it("fails closed when the permission request fails without hiding readable followed zones", async () => {
    evidence.request.mockImplementation(async operation => { if (operation === "create-permission") throw new WebApiError("unavailable", { status: 502 }); return []; });
    mount("/app/frontier?view=zones&scope=mine&new=1&fromItem=failed-item");
    await screen.findByRole("link", { name: followed.title });
    await waitFor(() => expect(where()).not.toContain("new=1"));
    expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "新建专区" })).not.toBeInTheDocument();
    expect(topics.draftZone).not.toHaveBeenCalled();
  });

  it("opens the created zone with the current My Following return context", async () => {
    topics.draftZone.mockResolvedValue({ draft: { title: "我的新专区", definition: topicDefinition }, readings: [], suggestions: { narrower: [], broader: [] }, preview: topicPreview({ borderline: [] }), similar: [] });
    evidence.create.mockImplementation(async input => ({ requestId: input.requestId, zone: { ...glp1, id: "zone_new", title: "我的新专区", revision: 1, definition: topicDefinition, canEdit: true, canDelete: true, band: "normal", overviewAt: null, related: [] }, link: null, publication: { state: "skipped" } }));
    mount("/app/frontier?view=zones&scope=mine");
    await userEvent.click(await screen.findByRole("button", { name: "新建专区" }));
    await userEvent.type(await screen.findByRole("textbox", { name: "想持续看什么？" }), "SGLT2 抑制剂心肾保护");
    await userEvent.click(screen.getByRole("button", { name: "生成" }));
    await userEvent.click(await screen.findByRole("button", { name: "建立" }));
    await waitFor(() => expect(where()).toBe("/app/frontier/zones/zone_new"));
    expect(evidence.create).toHaveBeenCalledWith(expect.objectContaining({ requestId: expect.any(String), zone: expect.objectContaining({ title: "我的新专区", definition: topicDefinition }) }));
    expect(evidence.create.mock.calls[0][0]).not.toHaveProperty("publication");
    expect(topics.createZone).not.toHaveBeenCalled();
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}")).toMatchObject({ evidenceFrom: { to: "/app/frontier?view=zones&scope=mine", label: "证据专区" } });
  });

  it("shows a retryable native failure without treating it as an empty personal directory", async () => {
    topics.fetchZoneDirectory.mockRejectedValueOnce(new WebApiError("unavailable", { status: 502 }));
    mount("/app/frontier?view=zones&scope=mine");
    await userEvent.click(await screen.findByRole("button", { name: "重试" }));
    expect(await screen.findByRole("link", { name: followed.title })).toBeInTheDocument();
    expect(screen.queryByText("还没有关注专区")).not.toBeInTheDocument();
  });

  it("offers discovery when My Following is empty", async () => {
    topics.fetchZoneDirectory.mockResolvedValue(topicDirectory("mine", []));
    mount("/app/frontier?view=zones&scope=mine");
    expect(await screen.findByText("还没有关注专区")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "发现专区" }));
    expect(await screen.findByRole("link", { name: "广场 GLP-1 专区" })).toBeInTheDocument();
    expect(where()).toBe("/app/frontier?view=zones&scope=recommended");
  });

  it("clears an unmatched personal search without exposing an unpermitted creation action", async () => {
    evidence.request.mockResolvedValue([]);
    topics.fetchZoneDirectory.mockResolvedValue(topicDirectory("mine", []));
    mount(`/app/frontier?view=zones&scope=mine&q=${encodeURIComponent("长新冠")}`);
    expect(await screen.findByText("没有找到匹配的专区")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "以此新建专区" })).not.toBeInTheDocument();
    const clear = screen.getAllByRole("button", { name: "清除搜索" }).find(button => !button.closest("[data-toolbar]"));
    await userEvent.click(clear!);
    await waitFor(() => expect(where()).toBe("/app/frontier?view=zones&scope=mine"));
  });
});

describe("a zone opened from My Following", () => {
  it("preserves the current directory and search as its return context", async () => {
    mount("/app/frontier?view=zones&scope=mine");
    await userEvent.click(await screen.findByRole("link", { name: followed.title }));
    expect(where()).toBe("/app/frontier/zones/zone_f");
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}")).toEqual({ evidenceFrom: { to: "/app/frontier?view=zones&scope=mine", label: "证据专区" } });
  });
});

describe("the leads from the feed to the zones its words belong to", () => {
  const sibling = (n: number) => topicZone({ id: `zone_glp1_${n}`, title: `GLP-1 专题 ${n}` });

  it("puts one line over a search's results naming the zones the words belong to, two at most, each a link", async () => {
    topics.fetchZoneDirectory.mockImplementation(async (view: "recommended") => topicDirectory(view, [glp1, sibling(1), sibling(2), adc]));
    mount("/app/frontier?view=all&q=GLP-1");
    const line = (await screen.findByText("专区：")).closest("[data-note]") as HTMLElement;
    expect(topics.fetchZoneDirectory).toHaveBeenCalledWith("recommended", { q: "GLP-1" });
    expect(within(line).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["GLP-1 受体激动剂减重 ›", "/app/frontier/zones/zone_glp1"], ["GLP-1 专题 1 ›", "/app/frontier/zones/zone_glp1_1"],
    ]);
    // It sits over the results, not in the band.
    expect(document.querySelector("[data-page-body]")).toContainElement(line);
  });

  it("offers 「以此新建专区」 when the words name no zone, drafts those words at once, and not for a single character", async () => {
    topics.fetchZoneDirectory.mockImplementation(async (view: "recommended") => topicDirectory(view, [adc]));
    topics.draftZone.mockResolvedValue({ draft: { title: "长新冠", definition: topicDefinition }, readings: [], suggestions: { narrower: [], broader: [] }, preview: topicPreview({ borderline: [] }), similar: [] });
    const { unmount } = mount(`/app/frontier?view=all&q=${encodeURIComponent("长新冠")}`);
    await userEvent.click(await screen.findByRole("button", { name: "以此新建专区" }));
    const drawer = await screen.findByRole("dialog", { name: "新建专区" });
    expect(await within(drawer).findByRole("textbox", { name: "名称" })).toHaveValue("长新冠");
    expect(topics.draftZone).toHaveBeenCalledWith({ text: "长新冠", baseZoneId: null, fromItemId: null });
    unmount();
    mount(`/app/frontier?view=all&q=${encodeURIComponent("癌")}`);
    await waitFor(() => expect(topics.fetchZoneDirectory).toHaveBeenLastCalledWith("recommended", { q: "癌" }));
    expect(screen.queryByRole("button", { name: "以此新建专区" })).not.toBeInTheDocument();
  });

  it("says nothing where the zones cannot be read: the results stand alone", async () => {
    topics.fetchZoneDirectory.mockRejectedValue(new WebApiError("down", { status: 502 }));
    mount("/app/frontier?view=all&q=GLP-1");
    await waitFor(() => expect(topics.fetchZoneDirectory).toHaveBeenCalled());
    expect(screen.queryByText("专区：")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "以此新建专区" })).not.toBeInTheDocument();
  });

  it("leads from a chosen tag to the zones it is in and to the directory searched for it", async () => {
    topics.fetchZoneDirectory.mockImplementation(async (view: "recommended") => topicDirectory(view, [glp1, adc]));
    mount("/app/frontier?view=all&tag=semaglutide");
    const line = (await screen.findByText("含“semaglutide”的专区：")).closest("[data-note]") as HTMLElement;
    expect(within(line).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["GLP-1 受体激动剂减重 ›", "/app/frontier/zones/zone_glp1"], ["ADC 治疗 HER2 低表达乳腺癌 ›", "/app/frontier/zones/s/adc-her2-low"], ["全部专区 ›", "/app/frontier?view=zones&q=semaglutide"],
    ]);
  });

  it("draws no line for a tag that is in no zone", async () => {
    topics.fetchZoneDirectory.mockImplementation(async (view: "recommended") => topicDirectory(view, []));
    mount("/app/frontier?view=all&tag=semaglutide");
    await waitFor(() => expect(topics.fetchZoneDirectory).toHaveBeenCalled());
    expect(screen.queryByText(/的专区：/)).not.toBeInTheDocument();
  });
});
