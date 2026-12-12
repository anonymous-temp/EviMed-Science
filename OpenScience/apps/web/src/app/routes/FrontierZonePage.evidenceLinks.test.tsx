import { invalidateEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { useState } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cardRecord, overview, zone } from "@/components/frontier/zone/__fixtures__/zones";
import { WEB_SESSION_ENDED_EVENT } from "@/lib/sessionLifecycle";
import type { EvidenceZoneCard } from "@/lib/evimedEvidenceZoneClient";
import { FrontierZonePage } from "./FrontierZonePage";

const calls = vi.hoisted(() => ({ read: vi.fn(), me: vi.fn(), zone: vi.fn(), overview: vi.fn(), cards: vi.fn() }));
vi.mock("@/lib/evidenceZoneLinkClient", () => ({ fetchEvidenceZoneLink: calls.read }));
vi.mock("@/lib/apiClient", async original => ({ ...await original<typeof import("@/lib/apiClient")>(), fetchWebMe: calls.me }));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...await original<typeof import("@/lib/evidenceTopicClient")>(), fetchZone: calls.zone, fetchZoneOverview: calls.overview, fetchZoneCards: calls.cards }));
vi.mock("@/lib/frontierClient", async original => ({ ...await original<typeof import("@/lib/frontierClient")>(), useFrontierFeature: () => "on" }));
vi.mock("@/components/frontier/zone/useZoneCreate", () => ({ useZoneCreate: () => false }));
vi.mock("@/components/frontier/zone/ZoneCoreWorkspace", async original => ({
  ...await original<typeof import("@/components/frontier/zone/ZoneCoreWorkspace")>(), ZoneCoreWorkspace: () => null,
}));
vi.mock("@/components/capsule/ZoneSubscription", () => ({ ZoneSubscription: () => null }));
vi.mock("@/components/frontier/zone/ZoneItemsTab", () => ({ useZoneItems: () => ({ status: "ready", rows: [], total: 0, refresh: vi.fn() }), useItemsToolbar: () => undefined, ZoneItemsList: () => <div>主题动态仍可用</div> }));
vi.mock("@/components/evidence-zone/ExternalEvidenceZoneContent", () => ({
  ExternalEvidenceZoneContent: ({ id, onCard, enabled = true }: { id: string; onCard(card: EvidenceZoneCard): void; enabled?: boolean }) => {
    const [query, setQuery] = useState("");
    if (!enabled) return <div role="status" aria-label="正在读取关联证据" />;
    return <div><span>完整证据 {id}</span><input aria-label="共享列表筛选" value={query} onChange={event => setQuery(event.target.value)} /><button onClick={() => onCard({ id: "card-external", kind: "knowledge" } as EvidenceZoneCard)}>打开关联证据</button></div>;
  },
  ExternalEvidenceZonePreview: ({ id, onShowAll, showIntroduction, enabled = true }: { id: string; showIntroduction?: boolean; onShowAll(): void; enabled?: boolean }) => enabled
    ? <div data-testid="external-preview" data-introduction={showIntroduction}>真实预览 {id}<button onClick={onShowAll}>查看全部证据</button></div>
    : <div role="status" aria-label="正在读取关联证据预览" />,
}));
vi.mock("@/components/evidence-zone/EvidenceZoneCardReader", () => ({ EvidenceZoneCardReader: ({ card, onClose }: { card: EvidenceZoneCard; onClose(): void }) => <div role="dialog" aria-label="共享阅读器">{card.id}<button onClick={onClose}>关闭阅读器</button></div> }));

const link = { zoneId: "zone-glp1", zoneTitle: "GLP-1 受体激动剂减重", topicId: "external", topicTitle: "原专区", updatedAt: "2026-11-04T00:00:00Z" };
function Where() { const location = useLocation(); return <output data-testid="location">{location.pathname + location.search}</output>; }
const current = () => new URL(screen.getByTestId("location").textContent!, "https://local.test");
function mount(search = "?tab=cards") {
  return render(<MemoryRouter initialEntries={[`/app/frontier/zones/zone-glp1${search}`]}><Routes><Route path="/app/frontier/zones/:zoneId" element={<><FrontierZonePage editor={null} /><Where /></>} /></Routes></MemoryRouter>);
}

it("closes an opened reader back to its topic entry, so the topic Back reaches its saved directory", async () => {
  const directory = "/app/frontier?view=zones&scope=library&libraryView=following";
  render(<MemoryRouter initialEntries={[directory, { pathname: "/app/frontier/zones/zone-glp1", search: "?tab=cards", state: { evidenceFrom: { to: directory, label: "证据专区" } } }]} initialIndex={1}>
    <Routes><Route path="/app/frontier/zones/:zoneId" element={<FrontierZonePage editor={null} />} /><Route path="/app/frontier" element={<div>已回到原目录</div>} /></Routes><Where />
  </MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: "打开关联证据" }));
  await userEvent.click(await screen.findByRole("button", { name: "关闭阅读器" }));
  await userEvent.click(screen.getByRole("link", { name: "证据专区" }));
  expect(await screen.findByText("已回到原目录")).toBeInTheDocument();
  expect(current().pathname + current().search).toBe(directory);
});

it("closes a direct reader link in place and previews always open the associated source", async () => {
  mount("?cardId=deep-link&cardType=academic&cardsSource=native");
  await userEvent.click(await screen.findByRole("button", { name: "关闭阅读器" }));
  expect(current().pathname).toBe("/app/frontier/zones/zone-glp1");
  expect(current().searchParams.has("cardId")).toBe(false);
  await userEvent.click(await screen.findByRole("button", { name: "查看全部证据" }));
  expect(current().searchParams.get("tab")).toBe("cards");
  expect(current().searchParams.has("cardsSource")).toBe(false);
  expect(await screen.findByText("完整证据 external")).toBeInTheDocument();
});

it("uses the generated directory fallback for a mapped deep link instead of an unrelated previous history entry", async () => {
  const directory = "/app/frontier?view=zones&scope=library&rank=score";
  render(<MemoryRouter initialEntries={["/unrelated", { pathname: "/app/frontier/zones/zone-glp1", search: "?tab=cards&cardId=direct&cardType=knowledge", state: { evidenceFrom: { to: directory, label: "证据专区" }, evidenceReturnExplicit: true } }]} initialIndex={1}>
    <Routes><Route path="/app/frontier/zones/:zoneId" element={<FrontierZonePage editor={null} />} /><Route path="/app/frontier" element={<div>证据卡片库</div>} /><Route path="/unrelated" element={<div>无关页面</div>} /></Routes><Where />
  </MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: "关闭阅读器" }));
  await userEvent.click(screen.getByRole("link", { name: "证据专区" }));
  expect(await screen.findByText("证据卡片库")).toBeInTheDocument();
  expect(current().pathname + current().search).toBe(directory);
  expect(screen.queryByText("无关页面")).toBeNull();
});
beforeEach(() => {
  invalidateEvidenceZoneData("native-zones");
  vi.resetAllMocks();
  calls.zone.mockResolvedValue(zone()); calls.overview.mockResolvedValue(overview()); calls.cards.mockResolvedValue([cardRecord()]);
  calls.me.mockResolvedValue({ features: { evimedSearch: true } }); calls.read.mockResolvedValue({ link });
});
afterEach(cleanup);

it("reserves only the association header while known native cards remain readable", async () => {
  calls.zone.mockResolvedValue(zone({ cards: 1 }));
  let resolve!: (value: { link: null }) => void;
  calls.read.mockReturnValue(new Promise(done => { resolve = done; }));
  mount("?tab=cards&cardsSource=native");
  const nativeCards = await screen.findByRole("list", { name: "证据卡片" });
  const pending = screen.getByRole("status", { name: "正在读取专区关联" });
  expect(pending.querySelector("section, li")).toBeNull();
  expect(calls.me).not.toHaveBeenCalled();
  await act(async () => resolve({ link: null }));
  expect(screen.queryByRole("status", { name: "正在读取专区关联" })).toBeNull();
  expect(screen.getByRole("list", { name: "证据卡片" })).toBe(nativeCards);
  expect(calls.cards).toHaveBeenCalledTimes(1);
});

it("uses a native card placeholder while the selected native cards are being read", async () => {
  calls.zone.mockResolvedValue(zone({ cards: 1 }));
  calls.read.mockResolvedValue({ link: null });
  calls.cards.mockReturnValue(new Promise(() => {}));
  mount("?tab=cards&cardsSource=native");
  await screen.findByRole("button", { name: "关联证据专区" });
  expect(screen.getByRole("status", { name: "正在读取主题证据卡片" })).toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "证据卡片" })).toBeNull();
  expect(calls.me).not.toHaveBeenCalled();
});

it("offers explicit association when native cards are absent without requesting an external catalog", async () => {
  calls.read.mockResolvedValue({ link: null });
  mount();
  expect(await screen.findByText("尚未关联证据专区")).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "证据卡片" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("button", { name: "关联证据专区" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "浏览证据卡片库" })).toHaveAttribute("href", "/app/frontier?view=zones&scope=recommended");
  expect(calls.me).not.toHaveBeenCalled();
  expect(calls.read).toHaveBeenCalledWith("zone-glp1", expect.any(AbortSignal));
});

it("keeps list state across tabs and addresses the shared reader without clearing native filters", async () => {
  mount("?tab=cards&q=保留查询&window=all");
  await userEvent.type(await screen.findByRole("textbox", { name: "共享列表筛选" }), "保留草稿");
  await userEvent.click(screen.getByRole("tab", { name: "动态" }));
  expect(screen.getByText("主题动态仍可用")).toBeInTheDocument();
  expect(current().searchParams.get("q")).toBe("保留查询");
  await userEvent.click(screen.getByRole("tab", { name: "证据卡片" }));
  expect(screen.getByRole("textbox", { name: "共享列表筛选" })).toHaveValue("保留草稿");
  await userEvent.click(screen.getByRole("button", { name: "打开关联证据" }));
  expect(await screen.findByRole("dialog", { name: "共享阅读器" })).toBeInTheDocument();
  expect(current().searchParams.get("cardId")).toBe("card-external");
  expect(current().searchParams.get("cardType")).toBe("knowledge");
  expect(current().searchParams.get("window")).toBe("all");
  await userEvent.click(screen.getByRole("button", { name: "关闭阅读器" }));
  expect(current().searchParams.has("cardId")).toBe(false);
  expect(current().searchParams.get("q")).toBe("保留查询");
  expect(screen.getByRole("textbox", { name: "共享列表筛选" })).toHaveValue("保留草稿");
});

it("only offers the native updates subscription on native views of an associated zone", async () => {
  mount();
  await screen.findByText("完整证据 external");
  expect(screen.queryByRole("button", { name: /^关注(?:动态)?$/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: "动态" }));
  expect(screen.getByRole("button", { name: "关注动态" })).toBeEnabled();
});

it("keeps native cards reachable through an explicit source choice", async () => {
  calls.zone.mockResolvedValue(zone({ cards: 1 }));
  mount();
  await screen.findByText("完整证据 external");
  await userEvent.click(screen.getByRole("button", { name: "关联专区证据" }));
  await userEvent.click(await screen.findByRole("menuitemradio", { name: "主题已收录卡片" }));
  expect(await screen.findByRole("list", { name: "证据卡片" })).toBeInTheDocument();
  expect(calls.cards).toHaveBeenCalledWith("zone-glp1");
  expect(current().searchParams.get("cardsSource")).toBe("native");
  expect(screen.queryByRole("textbox", { name: "共享列表筛选" })).toBeNull();
});

it("localizes denied external access and retains the native overview and card tab", async () => {
  calls.me.mockResolvedValue({ features: { evimedSearch: false } });
  mount("");
  expect(await screen.findByRole("link", { name: "前往登录" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: link.zoneTitle })).toBeInTheDocument();
  expect(screen.queryByText("真实预览 external")).toBeNull();
  await userEvent.click(screen.getByRole("tab", { name: "动态" }));
  expect(screen.getByText("主题动态仍可用")).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "证据卡片" })).toBeInTheDocument();
});

it("requests the complete source introduction alongside the linked overview preview", async () => {
  mount("");
  expect(await screen.findByTestId("external-preview")).toHaveAttribute("data-introduction", "true");
  expect(screen.getByRole("heading", { level: 1, name: link.zoneTitle })).toBeInTheDocument();
});

it("does not hide native cards when the optional association read fails", async () => {
  calls.zone.mockResolvedValue(zone({ cards: 1 })); calls.read.mockRejectedValue(new Error("Association unavailable"));
  mount();
  expect(await screen.findByRole("list", { name: "证据卡片" })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "重新加载" })).toBeInTheDocument();
});

it("discards old account associations and ignores a late response after the session boundary", async () => {
  let resolve!: (value: { link: typeof link }) => void;
  calls.read.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValue({ link: null });
  mount();
  await waitFor(() => expect(calls.read).toHaveBeenCalledTimes(1));
  act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
  expect(await screen.findByText("尚未关联证据专区")).toBeInTheDocument();
  await act(async () => resolve({ link }));
  expect(screen.queryByText("原专区")).toBeNull();
  expect(screen.queryByText("完整证据 external")).toBeNull();
});
