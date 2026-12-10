import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { EvidenceZonePage } from "./EvidenceZonePage";
import { EvidenceZoneEntry } from "./EvidenceZoneEntry";
import { ExternalEvidenceZoneHub } from "@/components/evidence-zone/ExternalEvidenceZoneHub";
import { ExternalEvidenceZoneContent, ExternalEvidenceZonePreview } from "@/components/evidence-zone/ExternalEvidenceZoneContent";
import { PageShell } from "@/components/layout/PageShell";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { WebApiError } from "@/lib/apiClient";
const mocks = vi.hoisted(() => ({ request: vi.fn(), me: vi.fn(), feature: vi.fn(), links: vi.fn() }));
vi.mock("@/lib/apiClient", async original => ({ ...await original<typeof import("@/lib/apiClient")>(), fetchWebMe: mocks.me }));
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: mocks.request }));
vi.mock("@/lib/frontierFeature", () => ({ useFrontierFeature: mocks.feature }));
vi.mock("@/lib/evidenceZoneLinkClient", () => ({ fetchEvidenceZoneLinks: mocks.links }));
vi.mock("@/components/evidence-zone/EvidenceZoneCardReader", () => ({ EvidenceZoneCardReader: ({ card, onClose }: { card: { id: string }; onClose(): void }) => <div role="dialog" aria-label="证据阅读">{card.id}<button onClick={onClose}>关闭证据</button></div> }));
function Location() { const location = useLocation(); return <output aria-label="当前地址" data-state={JSON.stringify(location.state)}>{location.search}</output>; }
function mount(path = "/app/evidence-zone") { return render(<MemoryRouter initialEntries={[path]}><EvidenceZonePage /><Location /></MemoryRouter>); }
beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  mocks.feature.mockReset().mockReturnValue("on");
  mocks.links.mockReset().mockResolvedValue({ links: [] });
  mocks.me.mockReset().mockResolvedValue({ features: { evimedSearch: true } });
  mocks.request.mockReset().mockImplementation(async (operation: string) => {
    if (operation === "classifications") return [{ id: 1, title: "疾病领域", children: [{ id: 2, title: "心血管" }] }];
    if (operation === "mine") return [];
    if (operation === "info") return { id: "zone", title: "Heart evidence", isFollow: 1 };
    if (operation === "cards") return { list: { list: [{ id: "card-1", name: "Current evidence", card: "证据卡片" }], pages: 1, total: 1 } };
    return [{ id: "zone", title: "Heart evidence", describe: "Evidence description", isFollow: 0 }];
  });
});

it.each(["open", "close"] as const)("drops legacy conversation payloads while preserving evidence history on reader %s", async action => {
  const evidenceFrom = { to: "/app/frontier?view=zones", label: "证据专区" };
  render(<MemoryRouter initialEntries={[{
    pathname: "/app/evidence-zone",
    search: action === "open" ? "?zone=zone" : "?zone=zone&cardId=card-1&cardType=knowledge",
    state: { evidenceFrom, runtimeUiIntent: { draft: "Private legacy conversation contents" } },
  }]}><EvidenceZonePage /><Location /></MemoryRouter>);
  if (action === "open") {
    await userEvent.click(await screen.findByRole("button", { name: "Current evidence" }));
    expect(screen.getByRole("dialog", { name: "证据阅读" })).toBeVisible();
  } else {
    await userEvent.click(await screen.findByRole("button", { name: "关闭证据" }));
    expect(screen.queryByRole("dialog", { name: "证据阅读" })).not.toBeInTheDocument();
  }
  const state = JSON.parse(screen.getByLabelText("当前地址").getAttribute("data-state")!);
  expect(state).toMatchObject({ evidenceFrom });
  expect(state).not.toHaveProperty("runtimeUiIntent");
  expect(screen.getByLabelText("当前地址")).toHaveTextContent("zone=zone");
});

it("restores expanded directory and reader state on Back and Forward while data revalidates", async () => {
  const zones = Array.from({ length: 30 }, (_, index) => ({ id: `history-${index + 1}`, title: `History zone ${index + 1}` }));
  let holdDirectory = false;
  let holdReader = false;
  mocks.request.mockImplementation(async (operation, input) => {
    if (operation === "active") return holdDirectory ? new Promise(() => {}) : zones;
    if (operation === "info") return holdReader ? new Promise(() => {}) : zones[25];
    if (operation === "cards") return holdReader ? new Promise(() => {}) : {
      list: { list: [{ id: `history-card-${input.pageNum}`, name: `History evidence ${input.pageNum}` }], pages: 2, total: 2 },
    };
    return [];
  });
  function HistoryControls() {
    const navigate = useNavigate();
    return <button onClick={() => navigate(1)}>前进</button>;
  }
  render(<MemoryRouter initialEntries={["/app/evidence-zone?view=discover&rank=active"]}>
    <EvidenceZonePage /><Location /><HistoryControls />
  </MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: /^显示更多/ }));
  await userEvent.click(screen.getByRole("link", { name: "History zone 26" }));
  await screen.findByRole("button", { name: "History evidence 1" });
  await userEvent.click(screen.getByRole("button", { name: /^显示更多/ }));
  await screen.findByRole("button", { name: "History evidence 2" });
  await userEvent.type(screen.getByRole("searchbox", { name: "在已加载证据中搜索" }), "evidence 2");
  holdDirectory = true;
  holdReader = true;
  await userEvent.click(screen.getByRole("button", { name: "返回专区" }));
  expect(screen.getByRole("link", { name: "History zone 26" })).toBeVisible();
  expect(screen.getByLabelText("当前地址")).toHaveTextContent("rank=active");
  await userEvent.click(screen.getByRole("button", { name: "前进" }));
  expect(screen.getByRole("heading", { name: "History zone 26" })).toBeVisible();
  expect(screen.getByRole("searchbox", { name: "在已加载证据中搜索" })).toHaveValue("evidence 2");
  expect(screen.getByRole("button", { name: "History evidence 2" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "History evidence 1" })).not.toBeInTheDocument();
});
it("waits for the offer and makes no upstream request when unavailable", async () => {
  mocks.me.mockResolvedValueOnce({ features: { evimedSearch: false } });
  mount();
  expect(await screen.findByText("需要 EviMed 检索授权")).toBeInTheDocument();
  expect(mocks.request).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "前往登录" })).toHaveAttribute("href", expect.stringContaining("reauth=evimed"));
});
it("reserves the reading context before authorization and keeps evidence usable while its introduction is pending", async () => {
  let authorize!: (value: unknown) => void;
  let resolveInfo!: (value: unknown) => void;
  mocks.me.mockReturnValue(new Promise(resolve => { authorize = resolve; }));
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((operation, ...args) => operation === "info"
    ? new Promise(resolve => { resolveInfo = resolve; }) : request(operation, ...args));
  mount("/app/evidence-zone?zone=zone");
  expect(screen.getByRole("button", { name: "返回专区" })).toBeEnabled();
  expect(screen.getByRole("status", { name: "正在加载专区介绍" })).toBeVisible();
  expect(screen.getByRole("complementary", { name: "专区参考资料" })).toBeVisible();
  expect(mocks.request).not.toHaveBeenCalled();
  await act(async () => authorize({ features: { evimedSearch: true } }));
  const card = await screen.findByRole("button", { name: "Current evidence" });
  expect(screen.getByRole("status", { name: "正在加载专区介绍" })).toBeVisible();
  await act(async () => resolveInfo({ id: "zone", title: "Loaded zone", describe: "A complete introduction" }));
  expect(screen.queryByRole("status", { name: "正在加载专区介绍" })).not.toBeInTheDocument();
  expect(screen.queryByRole("complementary", { name: "专区参考资料" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Current evidence" })).toBe(card);
  expect(screen.getByText("A complete introduction")).toBeVisible();
});
it("keeps discovery, followed and owner scopes distinct without inventing counts", async () => {
  mocks.request.mockImplementation(async operation => operation === "mine" ? [{ id: "own", title: "Owned zone" }] : operation === "following" ? [{ id: "other", title: "Followed zone" }] : []);
  mount("/app/evidence-zone?view=mine");
  expect(await screen.findByRole("link", { name: "Owned zone" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Followed zone" })).not.toBeInTheDocument();
  expect(mocks.request).toHaveBeenCalledWith("mine", {}, expect.any(AbortSignal));
  expect(screen.queryByText("0 条证据")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: "已关注" }));
  expect(await screen.findByRole("link", { name: "Followed zone" })).toBeInTheDocument();
});
it("keeps ownership markers and suppresses self-follow in the standalone legacy directory", async () => {
  mocks.request.mockImplementation(async operation => operation === "recommend" ? [
    { id: "own", title: "Owned discovery zone", isMyTopic: 1, isFollow: 0, logoRef: "session-bound-logo" },
    { id: "other", title: "Other discovery zone", isMyTopic: 0, isFollow: 0 },
  ] : []);
  mount();
  const owned = (await screen.findByRole("link", { name: "Owned discovery zone" })).closest("li")!;
  expect(within(owned).getByText("我创建的")).toBeVisible();
  expect(owned.querySelector("img")).toHaveAttribute("src", "/api/evimed-evidence-zone/logo/session-bound-logo");
  expect(within(owned).queryByRole("button", { name: /关注/ })).not.toBeInTheDocument();
  const other = screen.getByRole("link", { name: "Other discovery zone" }).closest("li")!;
  expect(within(other).queryByText("我创建的")).not.toBeInTheDocument();
  expect(within(other).getByRole("button", { name: "关注Other discovery zone" })).toBeEnabled();
  expect(mocks.request).toHaveBeenCalledWith("recommend", {}, expect.any(AbortSignal));
  expect(mocks.request).not.toHaveBeenCalledWith("mine", expect.anything(), expect.anything());
});
it("passes classification ids and global title search to their own endpoints", async () => {
  mount("/app/evidence-zone?classification=2");
  await screen.findByRole("link", { name: "Heart evidence" });
  expect(mocks.request).toHaveBeenCalledWith("by-classification", { classification: "2" }, expect.any(AbortSignal));
  const search = screen.getByRole("searchbox", { name: "搜索专区" });
  fireEvent.change(search, { target: { value: "hypertension" } });
  fireEvent.keyDown(search, { key: "Enter" });
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("search", { title: "hypertension" }, expect.any(AbortSignal)));
  expect(screen.getByLabelText("当前地址").textContent).not.toContain("classification=");
});
it("shows one actionable credential recovery even when both discovery reads expire", async () => {
  mocks.request.mockRejectedValue(new WebApiError("Expired", { status: 401, code: "evimed_search_credential_expired" }));
  mount();
  expect(await screen.findByRole("link", { name: "重新登录" })).toHaveAttribute("href", expect.stringContaining("next=%2Fapp%2Fevidence-zone"));
  expect(screen.getAllByRole("link", { name: "重新登录" })).toHaveLength(1);
});
it("addresses evidence dialogs and supports standalone deep links", async () => {
  mount("/app/evidence-zone?zone=zone");
  await userEvent.click(await screen.findByRole("button", { name: "Current evidence" }));
  expect(screen.getByRole("dialog", { name: "证据阅读" })).toHaveTextContent("card-1");
  expect(screen.getByLabelText("当前地址")).toHaveTextContent("cardId=card-1&cardType=knowledge");
  await userEvent.click(screen.getByRole("button", { name: "关闭证据" }));
  expect(screen.queryByRole("dialog", { name: "证据阅读" })).not.toBeInTheDocument();
});

it.each(["owned", "mine"])("returns an independent source reader to the %s directory with its search intact", async scope => {
  function Destination() {
    const location = useLocation();
    return <output aria-label="返回地址">{location.pathname + location.search}</output>;
  }
  render(<MemoryRouter initialEntries={[`/app/evidence-zone?view=zones&scope=${scope}&q=heart&zone=zone`]}><Routes>
    <Route path="/app/evidence-zone" element={<EvidenceZoneEntry />} />
    <Route path="/app/frontier" element={<Destination />} />
  </Routes></MemoryRouter>);
  await screen.findByRole("button", { name: "Current evidence" });
  await userEvent.click(screen.getByRole("button", { name: "返回专区" }));
  expect((await screen.findByLabelText("返回地址")).textContent).toBe("/app/frontier?view=zones&scope=mine&q=heart");
});

it("places standalone zone context before list-specific controls and keeps participation with the introduction", async () => {
  mocks.request.mockImplementation(async operation => operation === "info" ? { id: "zone", title: "Heart evidence", describe: "Full zone context", isFollow: 1, followNum: 4 } : { list: [{ id: "card", name: "Evidence to read" }] });
  const { container } = mount("/app/evidence-zone?zone=zone");
  await screen.findByRole("button", { name: "Evidence to read" });
  const introduction = container.querySelector("[data-page-introduction]")!;
  const controls = screen.getByRole("group", { name: "证据卡片筛选与搜索" });
  const evidence = screen.getByRole("region", { name: "证据卡片" });
  expect(introduction).toContainElement(screen.getByText("Full zone context"));
  expect(introduction).toContainElement(screen.getByRole("button", { name: "反馈" }));
  expect(introduction.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(controls.compareDocumentPosition(evidence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(introduction).not.toContainElement(screen.getByRole("searchbox", { name: "在已加载证据中搜索" }));
  expect(screen.queryByRole("button", { name: "刷新" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "反馈" }));
  expect(screen.getByRole("dialog", { name: "专区反馈" })).toBeVisible();
});

it("keeps long reference lists outside the introduction and evidence flow when background is folded", async () => {
  mocks.request.mockImplementation(async operation => {
    if (operation === "info") return { id: "zone", title: "Zone with references", describe: "A short introduction", background: {
      lead: "Background lead [1]",
      sections: [{ title: "Extended dimension", text: "Complete background detail" }],
      references: Array.from({ length: 15 }, (_, index) => ({ num: index + 1, title: `Reference ${index + 1}` })),
    } };
    if (operation === "cards") return { list: [{ id: "evidence", name: "Evidence below background" }] };
    return [];
  });
  const { container } = mount("/app/evidence-zone?zone=zone");
  const evidence = await screen.findByRole("button", { name: "Evidence below background" });
  const references = screen.getByRole("complementary", { name: "专区参考资料" });
  expect(references).toContainElement(screen.getByRole("button", { name: "15. Reference 15" }));
  expect(container.querySelector("[data-page-introduction]")).not.toContainElement(references);
  expect(container.querySelector("[data-page-body]")).toContainElement(evidence);
  expect(references).not.toContainElement(evidence);
  expect(screen.getByText("Complete background detail")).not.toBeVisible();
  await userEvent.click(screen.getByText("查看完整领域背景"));
  expect(screen.getByText("Complete background detail")).toBeVisible();
  await userEvent.click(screen.getByText("查看完整领域背景"));
  expect(screen.getByText("Complete background detail")).not.toBeVisible();
  expect(evidence).toBeVisible();
});

it("keeps evidence readable while the independent introduction read fails", async () => {
  mocks.request.mockImplementation(async operation => {
    if (operation === "info") throw new Error("Introduction unavailable");
    if (operation === "cards") return { list: [{ id: "evidence", name: "Independently readable evidence" }] };
    return [];
  });
  mount("/app/evidence-zone?zone=zone");
  expect(await screen.findByRole("button", { name: "Independently readable evidence" })).toBeVisible();
  expect(screen.getByRole("button", { name: "重新加载" })).toBeVisible();
});
it("suppresses double follow and waits for the authoritative refresh", async () => {
  let finish: (() => void) | undefined;
  mocks.request.mockImplementation(async operation => {
    if (operation === "follow") return new Promise<void>(resolve => { finish = resolve; });
    if (operation === "classifications" || (operation === "following" && !finish)) return [];
    return [{ id: "zone", title: "Heart evidence", isFollow: finish ? 1 : 0 }];
  });
  mount();
  const follow = await screen.findByRole("button", { name: "关注Heart evidence" });
  fireEvent.click(follow); fireEvent.click(follow);
  expect(mocks.request.mock.calls.filter(([operation]) => operation === "follow")).toHaveLength(1);
  await act(async () => finish?.());
  expect(await screen.findByRole("button", { name: "取消关注Heart evidence" })).toBeInTheDocument();
});

it("keeps a followed zone followed from the directory into its detail and updates the directory on return", async () => {
  let followed = true;
  mocks.request.mockImplementation(async operation => {
    if (operation === "info") return { id: "zone", title: "Already followed", isFollow: 0 };
    if (operation === "following") return followed ? [{ id: "zone", title: "Already followed" }] : [];
    if (operation === "unfollow") { followed = false; return {}; }
    return [];
  });
  mount("/app/evidence-zone?view=following");
  expect(await screen.findByRole("button", { name: "取消关注Already followed" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("link", { name: "Already followed" }));
  const action = await screen.findByRole("button", { name: "取消关注Already followed" });
  expect(action).toHaveTextContent("已关注");
  await userEvent.click(action);
  expect(await screen.findByRole("button", { name: "关注Already followed" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "返回专区" }));
  expect(await screen.findByText("还没有关注专区")).toBeInTheDocument();
});

it("composes embedded library controls in one shell without replacing the frontier view", async () => {
  const { container } = render(<MemoryRouter initialEntries={["/app/frontier?view=zones&scope=library&classification=2"]}>
    <ExternalEvidenceZoneHub embedded render={({ toolbar, actions, children }) => <PageShell title="前沿动态" toolbar={toolbar} actions={actions}>{children}</PageShell>} /><Location />
  </MemoryRouter>);
  await screen.findByRole("link", { name: "Heart evidence" });
  expect(container.querySelectorAll("[data-page-body]")).toHaveLength(1);
  expect(container.querySelectorAll("[data-toolbar]")).toHaveLength(1);
  await userEvent.click(screen.getByRole("tab", { name: "已关注" }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("following", {}, expect.any(AbortSignal)));
  const params = new URLSearchParams(screen.getByLabelText("当前地址").textContent ?? "");
  expect(params.get("view")).toBe("zones");
  expect(params.get("scope")).toBe("library");
  expect(params.get("libraryView")).toBe("following");
  expect(params.has("classification")).toBe(false);
});

it("uses caller-owned zone destinations and return context", async () => {
  function Destination() { const location = useLocation(); return <output aria-label="目标页面">{JSON.stringify({ path: location.pathname, state: location.state })}</output>; }
  render(<MemoryRouter initialEntries={["/app/frontier?view=zones&scope=library&rank=score"]}>
    <ExternalEvidenceZoneHub embedded linkForZone={zone => `/app/frontier/zones/native-${zone.id}`} stateForZone={() => ({ evidenceFrom: { to: "/app/frontier?view=zones&scope=library&rank=score", label: "证据专区" } })} /><Destination />
  </MemoryRouter>);
  const link = await screen.findByRole("link", { name: "Heart evidence" });
  expect(link).toHaveAttribute("href", "/app/frontier/zones/native-zone");
  await userEvent.click(link);
  expect(screen.getByLabelText("目标页面")).toHaveTextContent('"path":"/app/frontier/zones/native-zone"');
  expect(screen.getByLabelText("目标页面")).toHaveTextContent('"to":"/app/frontier?view=zones&scope=library&rank=score"');
});

it("embeds the complete provider body without a nested page shell and preserves mixed-kind identities", async () => {
  mocks.request.mockImplementation(async (operation, input) => operation === "info" ? { id: "zone", title: "Heart evidence", describe: "Full introduction", isFollow: 1 } : {
    list: { list: input.pageNum === 1 ? [{ id: "same", name: "Knowledge first", card: "证据卡片" }, { id: "same", name: "Academic evidence", card: "学术证据" }] : [{ id: "same", name: "Knowledge updated", card: "证据卡片" }], pages: 2, total: 2 },
  });
  const { container } = render(<MemoryRouter><ExternalEvidenceZoneContent id="zone" onCard={vi.fn()} /></MemoryRouter>);
  await screen.findByRole("button", { name: "Knowledge first" });
  expect(screen.getByRole("button", { name: "Academic evidence" })).toBeInTheDocument();
  expect(container.querySelector("[data-page-body]")).toBeNull();
  expect(screen.getByRole("searchbox", { name: "在已加载证据中搜索" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "反馈" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "关注者" })).toBeInTheDocument();
  expect(screen.getByText("Full introduction")).toBeInTheDocument();
  expect(screen.getByText("Full introduction").compareDocumentPosition(screen.getByRole("group", { name: "证据卡片筛选与搜索" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("region", { name: "证据卡片" })).toContainElement(screen.getByRole("button", { name: "Knowledge first" }));
  await userEvent.click(screen.getByRole("button", { name: /^显示更多/ }));
  expect(await screen.findByRole("button", { name: "Knowledge updated" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Knowledge first" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Academic evidence" })).toHaveLength(1);
});

it("reports the loaded and filtered evidence counts when the provider total contradicts its list", async () => {
  const rows = [{ id: 1, name: "Latest guidance" }, { id: 2, name: "Trial evidence" }];
  mocks.request.mockImplementation(async operation => operation === "info" ? { id: "zone", title: "Heart evidence" }
    : operation === "cards" ? { list: { list: rows, total: 0, pages: 1 } } : []);
  render(<MemoryRouter><ExternalEvidenceZoneContent id="zone" onCard={vi.fn()} /></MemoryRouter>);
  expect(await screen.findByText("已加载 2 条证据")).toBeVisible();
  expect(screen.queryByText("0 条证据", { exact: true })).not.toBeInTheDocument();
  await userEvent.type(screen.getByRole("searchbox", { name: "在已加载证据中搜索" }), "guidance");
  expect(screen.getByText("匹配 1 条证据")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Trial evidence" })).not.toBeInTheDocument();
});

it("keeps an open feedback draft and its discard guard visible when the cached panel is hidden", async () => {
  const onCard = vi.fn();
  const tree = (hidden: boolean) => <MemoryRouter><div hidden={hidden}><ExternalEvidenceZoneContent id="zone" onCard={onCard} /></div></MemoryRouter>;
  const { rerender } = render(tree(false));
  await userEvent.click(await screen.findByRole("button", { name: "反馈" }));
  await userEvent.type(screen.getByRole("textbox", { name: "反馈内容" }), "Preserve this draft");
  rerender(tree(true));
  expect(screen.getByRole("dialog", { name: "专区反馈" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "反馈内容" })).toHaveValue("Preserve this draft");
  await userEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(screen.getByRole("alertdialog", { name: "放弃未保存的修改？" })).toBeVisible();
  expect(mocks.request.mock.calls.some(([operation]) => operation === "feedback")).toBe(false);
});

it("discards cached account content and dialog drafts at a session boundary", async () => {
  render(<MemoryRouter><ExternalEvidenceZoneContent id="zone" onCard={vi.fn()} /></MemoryRouter>);
  await screen.findByRole("button", { name: "Current evidence" });
  await userEvent.click(screen.getByRole("button", { name: "反馈" }));
  await userEvent.type(screen.getByRole("textbox", { name: "反馈内容" }), "Account A draft");
  mocks.request.mockImplementation(async operation => operation === "info" ? { id: "zone", title: "Account B zone" } : { list: { list: [{ id: "new", name: "Account B evidence" }], pages: 1 } });
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  expect(await screen.findByRole("button", { name: "Account B evidence" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Current evidence" })).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("previews three real records without inventing an unknown total", async () => {
  const onCard = vi.fn(), onShowAll = vi.fn();
  mocks.request.mockResolvedValue({ list: { list: [1, 2, 3, 4].map(id => ({ id, name: `Evidence ${id}` })) } });
  render(<MemoryRouter><ExternalEvidenceZonePreview id="zone" onCard={onCard} onShowAll={onShowAll} /></MemoryRouter>);
  await screen.findByRole("button", { name: "Evidence 1" });
  expect(screen.getByRole("button", { name: "Evidence 3" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Evidence 4" })).not.toBeInTheDocument();
  expect(screen.queryByText(/共 .* 条证据/)).not.toBeInTheDocument();
  expect(mocks.request).toHaveBeenCalledWith("cards", { id: "zone", sort: "new", pageNum: 1, pageSize: 3 }, expect.any(AbortSignal));
  await userEvent.click(screen.getByRole("button", { name: "Evidence 1" }));
  expect(onCard).toHaveBeenCalledWith(expect.objectContaining({ id: "1", kind: "academic" }));
  await userEvent.click(screen.getByRole("button", { name: "查看全部证据" }));
  expect(onShowAll).toHaveBeenCalledOnce();
});

it("offers local login recovery for an expired preview instead of claiming the zone is empty", async () => {
  mocks.request.mockRejectedValue(new WebApiError("Expired", { status: 401, code: "evimed_search_credential_expired" }));
  render(<MemoryRouter initialEntries={["/app/frontier/zones/native-zone?tab=overview"]}><ExternalEvidenceZonePreview id="zone" onCard={vi.fn()} onShowAll={vi.fn()} /></MemoryRouter>);
  expect(await screen.findByRole("link", { name: "重新登录" })).toHaveAttribute("href", expect.stringContaining("next=%2Fapp%2Ffrontier%2Fzones%2Fnative-zone%3Ftab%3Doverview"));
  expect(screen.queryByText("暂无证据")).not.toBeInTheDocument();
  expect(screen.queryByText("共 0 条证据")).not.toBeInTheDocument();
});

it("shows the linked overview introduction, background lead and references before any disclosure is opened", async () => {
  mocks.request.mockImplementation(async operation => operation === "info" ? { id: "zone", title: "原专区", describe: "完整的专区介绍\n第二段介绍", background: { lead: "背景导语 [1]", sections: [{ title: "研究维度", content: "完整研究维度" }], references: [{ num: 1, title: "可追溯来源", abstract: "参考摘要" }] } } : { list: [{ id: "first", name: "可打开的证据", card: "证据卡片" }] });
  const onCard = vi.fn();
  render(<MemoryRouter><ExternalEvidenceZonePreview id="zone" showIntroduction onCard={onCard} onShowAll={vi.fn()} /></MemoryRouter>);
  expect(await screen.findByRole("heading", { name: "专区介绍" })).toBeVisible();
  expect(screen.getByText(/完整的专区介绍/)).toHaveTextContent("第二段介绍");
  expect(screen.getByText(/背景导语/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "1. 可追溯来源" }));
  expect(screen.getByRole("dialog", { name: "参考资料" })).toHaveTextContent("参考摘要");
  await userEvent.click(screen.getByRole("button", { name: "关闭" }));
  await userEvent.click(screen.getByRole("button", { name: "可打开的证据" }));
  expect(onCard).toHaveBeenCalledWith(expect.objectContaining({ id: "first", kind: "knowledge" }));
});

it("offers one local login action when both linked introduction and preview expire", async () => {
  mocks.request.mockRejectedValue(new WebApiError("Expired", { status: 401, code: "evimed_search_credential_expired" }));
  render(<MemoryRouter><ExternalEvidenceZonePreview id="zone" showIntroduction onCard={vi.fn()} onShowAll={vi.fn()} /></MemoryRouter>);
  expect(await screen.findByRole("link", { name: "重新登录" })).toBeVisible();
  expect(screen.getAllByRole("link", { name: "重新登录" })).toHaveLength(1);
  expect(screen.queryByText("该专区暂未填写介绍。")).not.toBeInTheDocument();
});

it("keeps evidence sorting visible on phones and resets loaded pages through Latest", async () => {
  const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({ matches: query === "(max-width: 639px)", media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
  onTestFinished(() => media.mockRestore());
  mocks.request.mockImplementation(async (operation, input) => operation === "info" ? { id: "zone", title: "Heart evidence" } : { list: { list: [{ id: `${input.sort}-${input.pageNum}`, name: input.sort === "score" ? input.pageNum === 1 ? "Score result" : "More score results" : "Latest result" }], pages: input.sort === "score" ? 2 : 1 } });
  render(<MemoryRouter><ExternalEvidenceZoneContent id="zone" onCard={vi.fn()} /></MemoryRouter>);
  await screen.findByRole("button", { name: "Latest result" });
  expect(screen.queryByRole("button", { name: /^移除筛选：/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "最新发布" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "讨论最多" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "评分优先" }));
  await screen.findByRole("button", { name: "Score result" });
  await userEvent.click(screen.getByRole("button", { name: /^显示更多/ }));
  await screen.findByRole("button", { name: "More score results" });
  fireEvent.change(screen.getByRole("searchbox", { name: "在已加载证据中搜索" }), { target: { value: "Score" } });
  await userEvent.click(screen.getByRole("button", { name: "最新发布" }));
  await screen.findByRole("button", { name: "Latest result" });
  expect(mocks.request).toHaveBeenLastCalledWith("cards", { id: "zone", sort: "new", pageNum: 1, pageSize: 20 }, expect.any(AbortSignal));
  expect(screen.getByRole("searchbox", { name: "在已加载证据中搜索" })).toHaveValue("");
  expect(screen.queryByRole("button", { name: "More score results" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^移除筛选：/ })).not.toBeInTheDocument();
});
