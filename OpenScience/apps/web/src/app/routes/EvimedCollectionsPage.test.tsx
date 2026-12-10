import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { SourcesPage } from "./SourcesPage";
import { EvimedCollectionsRedirect } from "./EvimedCollectionsRedirect";
import * as api from "@/lib/evimedSearchClient";
import { fetchWebMe, WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY, WebApiError } from "@/lib/apiClient";

vi.mock("@/lib/apiClient", async load => ({
  ...await load<typeof import("@/lib/apiClient")>(), hasWebApi: true, getWebProjectId: () => "test-project",
  fetchWebMe: vi.fn(async () => ({ user: { id: "test-user", name: "Test" }, projects: [], features: { evimedSearch: true } })),
}));
vi.mock("@/components/sources/useProjectGroups", () => ({
  useProjectGroups: () => ({ own: [], applicable: [], studies: [], communication: [], labels: new Map() }),
}));
vi.mock("@/components/sources/useDriveEntry", () => ({ useDriveEntry: () => false }));
vi.mock("@/components/sources/ProjectKnowledge", async load => ({
  ...await load<typeof import("@/components/sources/ProjectKnowledge")>(), usePagesOffered: () => false,
}));
vi.mock("@/components/sources/useDocumentList", () => ({
  PAGE_SIZE: 50,
  useDocumentList: () => ({ items: [], setItems: vi.fn(), counts: null, passages: {}, nextCursor: null,
    loadingMore: false, error: null, load: vi.fn(), loadMore: vi.fn() }),
}));

vi.mock("@/lib/evimedSearchClient", async (load) => ({
  ...await load<typeof import("@/lib/evimedSearchClient")>(),
  readEvimedCollections: vi.fn(),
  searchEvimed: vi.fn(),
  readEvimedSearchDetail: vi.fn(),
  setEvimedSearchCollection: vi.fn(),
  readEvimedSearchCitations: vi.fn(),
  exportEvimedSearchRecords: vi.fn(),
  readEvimedFullTextStatus: vi.fn(),
  readEvimedFullTextOffer: vi.fn(),
  requestEvimedFullText: vi.fn(),
  downloadEvimedFullText: vi.fn(),
}));

const item: api.EvimedSearchItem = {
  id: "paper-one", title: "血压管理研究", subtitle: "Blood pressure management", summary: "研究比较了不同干预方案的结果。",
  source: "Journal of Medicine", publishedAt: "2026", authors: ["张三", "Li"], url: "https://example.org/paper", doi: "10.1234/paper",
  detailRef: "record-one", actionRef: "action-one", collected: true, tags: ["随机对照试验"],
};
const result: api.EvimedSearchResult = { category: "literature", query: "", page: 1, pageSize: 10, total: 21, items: [item] };
const detail: api.EvimedSearchDetail = {
  id: item.id, title: item.title, subtitle: item.subtitle, source: item.source, url: item.url, doi: item.doi,
  actionRef: "detail-action-one", collected: true,
  sections: [{ title: "摘要", text: "<script>untrusted text</script>\n研究方法与结果。" }], metadata: [{ label: "发表年份", value: "2026" }],
};
const router = { navigate: (() => Promise.resolve()) as unknown as ReturnType<typeof useNavigate> };

function Location() {
  const location = useLocation();
  router.navigate = useNavigate();
  return <span data-testid="location">{location.pathname}{location.search}</span>;
}

function open(path: string | { pathname: string; search?: string; state?: unknown } = "/app/files?view=collections") {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/app/files" element={<><Location /><SourcesPage /></>} />
    <Route path="/app/collections/:category?" element={<EvimedCollectionsRedirect />} />
    <Route path="*" element={<Location />} />
  </Routes></MemoryRouter>);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function title(category: api.EvimedCollectionCategory, page = 1) { return `${category} collection page ${page}`; }

function serveByRequest() {
  vi.mocked(api.readEvimedCollections).mockImplementation(async (category, request) => ({
    ...result, category, page: request.page, total: 100,
    items: [{ ...item, title: title(category, request.page), actionRef: `${category}-action-${request.page}` }],
  }));
}

function categoryButton(label: string) {
  return within(screen.getByRole("group", { name: "收藏分类" })).getByRole("button", { name: label });
}

function params() { return new URL(screen.getByTestId("location").textContent!, "http://localhost").searchParams; }

function pageScroller() {
  const scroller = screen.getByRole("region", { name: "收藏资料列表" }).querySelector<HTMLElement>(".overflow-y-auto");
  if (!scroller) throw new Error("The collection page must expose its actual scroll container.");
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 3000 }, clientHeight: { configurable: true, value: 600 },
  });
  return scroller;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(fetchWebMe).mockResolvedValue({ user: { id: "test-user", name: "Test" }, project: { id: "test-project", name: "Test" }, projects: [], features: { evimedSearch: true } });
  vi.mocked(api.readEvimedCollections).mockResolvedValue(result);
  vi.mocked(api.readEvimedSearchDetail).mockResolvedValue(detail);
  vi.mocked(api.setEvimedSearchCollection).mockImplementation(async (_category, _ref, collected) => ({ collected }));
  vi.mocked(api.readEvimedSearchCitations).mockResolvedValue({ quotes: [{ label: "GB/T 7714", text: "Test citation" }] });
  vi.mocked(api.exportEvimedSearchRecords).mockRejectedValue(new Error("Export disabled in collection-state test"));
  vi.mocked(api.readEvimedFullTextStatus).mockResolvedValue({ status: 0, canDownload: false, canRequest: true, url: null });
});

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  ["/app/files?view=collections", "literature", "文献", 1],
  ["/app/files?view=collections&category=guidelines&page=2", "guidelines", "指南", 2],
  ["/app/files?view=collections&category=drugs&page=3", "drugs", "说明书", 3],
] as const)("reads the addressed collection at %s without issuing a keyword search", async (path, category, label, page) => {
  serveByRequest();
  const { container } = open(path);
  expect(screen.getByRole("heading", { name: "知识库", level: 1 })).toBeInTheDocument();
  await screen.findByRole("link", { name: title(category, page) });
  expect(categoryButton(label)).toHaveAttribute("aria-pressed", "true");
  expect(within(screen.getByRole("group", { name: "收藏分类" })).getAllByRole("button")).toHaveLength(3);
  expect(within(screen.getByRole("navigation", { name: "知识库的内容" })).getByRole("link", { name: "收藏" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("list", { name: "收藏列表" })).toContainElement(screen.getByRole("link", { name: title(category, page) }));
  expect(screen.getByRole("navigation", { name: "收藏分页" })).toHaveTextContent(`第 ${page} / 10 页`);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  expect(api.readEvimedCollections).toHaveBeenCalledWith(category, { page, pageSize: 10 }, expect.any(AbortSignal));
  expect(api.searchEvimed).not.toHaveBeenCalled();
  expect(container.querySelectorAll("h1")).toHaveLength(1);
  expect(screen.getByRole("region", { name: "收藏资料列表" })).toContainElement(screen.getByRole("list", { name: "收藏列表" }));
});

it("remembers each category's page and cached rows while mounted", async () => {
  serveByRequest();
  open("/app/files?view=collections&category=literature&page=2");
  await screen.findByRole("link", { name: title("literature", 2) });
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: title("guidelines") });
  await userEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByRole("link", { name: title("guidelines", 2) });
  await userEvent.click(categoryButton("说明书"));
  await screen.findByRole("link", { name: title("drugs") });
  await userEvent.click(categoryButton("文献"));
  await screen.findByRole("link", { name: title("literature", 2) });
  expect(params().get("page")).toBe("2");
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: title("guidelines", 2) });
  expect(params().get("page")).toBe("2");
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(4);
});

it("uses the history URL rather than a category's newer remembered page", async () => {
  serveByRequest();
  open("/app/files?view=collections&category=literature&page=2");
  await screen.findByRole("link", { name: title("literature", 2) });
  await userEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByRole("link", { name: title("literature", 3) });
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: title("guidelines") });
  await act(async () => { await router.navigate(-1); });
  await screen.findByRole("link", { name: title("literature", 3) });
  await act(async () => { await router.navigate(-1); });
  await screen.findByRole("link", { name: title("literature", 2) });
  expect(params().get("page")).toBe("2");
  await act(async () => { await router.navigate(1); });
  await screen.findByRole("link", { name: title("literature", 3) });
  expect(params().get("page")).toBe("3");
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(3);
});

it("announces a first read without inventing a zero count, then distinguishes an empty collection", async () => {
  const pending = deferred<api.EvimedSearchResult>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(pending.promise);
  open();
  expect(screen.getByRole("status", { name: "正在读取收藏" })).toBeInTheDocument();
  expect(screen.queryByText("共 0 条")).toBeNull();
  expect(screen.queryByRole("button", { name: "已收藏" })).toBeNull();
  await act(async () => pending.resolve({ ...result, total: 0, items: [] }));
  expect(screen.getByText(/暂无.*收藏|还没有.*收藏/)).toBeInTheDocument();
  expect(screen.queryByRole("status", { name: "正在读取收藏" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("retries a failed collection read on the same category and page without exposing upstream details", async () => {
  vi.mocked(api.readEvimedCollections).mockRejectedValueOnce(new Error("Private collection upstream diagnostic"));
  open("/app/files?view=collections&category=drugs&page=2");
  const error = await screen.findByRole("alert");
  expect(error).toHaveTextContent(/重试/);
  expect(screen.queryByText("Private collection upstream diagnostic")).toBeNull();
  await userEvent.click(within(error).getByRole("button", { name: "重试" }));
  await screen.findByRole("link", { name: item.title });
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
  expect(api.readEvimedCollections).toHaveBeenLastCalledWith("drugs", { page: 2, pageSize: 10 }, expect.any(AbortSignal));
});

it("keeps readable rows and the known count during a refresh and offers recovery if that refresh fails", async () => {
  open();
  const record = await screen.findByRole("link", { name: item.title });
  const pending = deferred<api.EvimedSearchResult>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(pending.promise);
  await userEvent.click(screen.getByRole("button", { name: "刷新收藏" }));
  expect(screen.getByRole("link", { name: item.title })).toBe(record);
  expect(screen.getByText("共 21 条")).toBeInTheDocument();
  await act(async () => pending.reject(new Error("Private refresh diagnostic")));
  expect(await screen.findByRole("alert")).toHaveTextContent(/重试/);
  expect(screen.getByRole("link", { name: item.title })).toBe(record);
  expect(screen.getByText("共 21 条")).toBeInTheDocument();
  expect(screen.queryByText("Private refresh diagnostic")).toBeNull();
  await userEvent.click(within(screen.getByRole("dialog", { name: "刷新收藏失败" })).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(3);
});

it.each(["success", "failure"])("aborts a superseded category request and ignores its late %s", async (outcome) => {
  const old = deferred<api.EvimedSearchResult>();
  serveByRequest();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(old.promise);
  open();
  await waitFor(() => expect(api.readEvimedCollections).toHaveBeenCalledTimes(1));
  const oldSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: title("guidelines") });
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => {
    if (outcome === "success") old.resolve({ ...result, items: [{ ...item, title: "Private stale category row" }] });
    else old.reject(new Error("Stale collection failure"));
  });
  expect(screen.queryByText("Private stale category row")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  await userEvent.click(categoryButton("文献"));
  await screen.findByRole("link", { name: title("literature") });
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(3);
});

it("returns from an addressed reader to the cached page, selection and scroll position", async () => {
  const { container } = open("/app/files?view=collections&category=literature&page=2");
  const record = await screen.findByRole("link", { name: item.title });
  await userEvent.click(screen.getByRole("checkbox", { name: `选择《${item.title}》` }));
  fireEvent.scroll(pageScroller(), { target: { scrollTop: 720 } });
  await userEvent.click(record);
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(params().get("detail")).toBe(item.detailRef);
  expect(params().get("page")).toBe("2");
  expect(api.readEvimedSearchDetail).toHaveBeenCalledWith("literature", item.detailRef, expect.any(AbortSignal));
  expect(screen.getByText(/<script>untrusted text<\/script>/)).toBeInTheDocument();
  expect(container.querySelector("script")).toBeNull();
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  await screen.findByRole("link", { name: item.title });
  expect(params().get("page")).toBe("2");
  expect(params().get("detail")).toBeNull();
  expect(screen.getByRole("checkbox", { name: `选择《${item.title}》` })).toBeChecked();
  expect(screen.getByRole("button", { name: "导出已选 1 篇" })).toBeInTheDocument();
  await waitFor(() => expect(pageScroller().scrollTop).toBe(720));
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("link", { name: item.title }));
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(1);
});

it("honors a direct reader's safe origin while independently reading its collection list", async () => {
  const origin = `/app/search/guidelines?${new URLSearchParams({ q: "血压" })}`;
  open({ pathname: "/app/files", search: "?view=collections&category=guidelines&page=2&detail=record-one", state: { returnTo: origin } });
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  expect(api.readEvimedCollections).toHaveBeenCalledWith("guidelines", { page: 2, pageSize: 10 }, expect.any(AbortSignal));
  expect(screen.getByRole("link", { name: "返回" })).toHaveAttribute("href", origin);
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  expect(screen.getByTestId("location")).toHaveTextContent(origin);
});

it.each([
  ["/app/collections", "literature", 1],
  ["/app/collections/guidelines?page=2", "guidelines", 2],
  ["/app/collections/drugs?page=3&q=discard", "drugs", 3],
] as const)("opens a bookmarked list at %s in the knowledge base without a duplicate read", async (path, category, page) => {
  serveByRequest();
  open(path);
  await screen.findByRole("link", { name: title(category, page) });
  expect(screen.getByTestId("location")).toHaveTextContent(/^\/app\/files\?view=collections&category=/);
  expect(params().get("category")).toBe(category);
  expect(params().get("page")).toBe(page > 1 ? String(page) : null);
  expect(params().has("q")).toBe(false);
  expect(categoryButton({ literature: "文献", guidelines: "指南", drugs: "说明书" }[category])).toHaveAttribute("aria-pressed", "true");
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  expect(api.readEvimedCollections).toHaveBeenCalledWith(category, { page, pageSize: 10 }, expect.any(AbortSignal));
});

it("preserves a legacy reader's category, page, signed reference and safe return origin", async () => {
  const origin = "/app/frontier?view=hot";
  open({ pathname: "/app/collections/drugs", search: "?page=3&detail=record%2Bone", state: { returnTo: origin } });
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(params().get("view")).toBe("collections");
  expect(params().get("category")).toBe("drugs");
  expect(params().get("page")).toBe("3");
  expect(params().get("detail")).toBe("record+one");
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(1);
  expect(api.readEvimedSearchDetail).toHaveBeenCalledWith("drugs", "record+one", expect.any(AbortSignal));
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  expect(api.readEvimedCollections).toHaveBeenCalledWith("drugs", { page: 3, pageSize: 10 }, expect.any(AbortSignal));
  expect(screen.getByRole("link", { name: "返回" })).toHaveAttribute("href", origin);
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  expect(screen.getByTestId("location")).toHaveTextContent(origin);
});

it("returns a legacy reader with an unsafe origin to the same canonical category and page", async () => {
  serveByRequest();
  open({ pathname: "/app/collections/guidelines", search: "?page=2&detail=record-one", state: { returnTo: "https://example.org/outside" } });
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(screen.getByRole("link", { name: "返回" })).toHaveAttribute("href", "/app/files?view=collections&category=guidelines&page=2");
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  await screen.findByRole("link", { name: title("guidelines", 2) });
  expect(params().get("category")).toBe("guidelines");
  expect(params().get("page")).toBe("2");
  expect(params().has("detail")).toBe(false);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
});

it.each(["success", "failure"])("aborts a closed reader and never caches its late %s", async (outcome) => {
  const old = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(old.promise);
  open();
  await userEvent.click(await screen.findByRole("link", { name: item.title }));
  expect(screen.getByRole("status", { name: "正在读取详情" })).toBeInTheDocument();
  const signal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  await screen.findByRole("link", { name: item.title });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    if (outcome === "success") old.resolve({ ...detail, title: "Late closed reader" });
    else old.reject(new Error("Late closed reader failure"));
  });
  expect(screen.queryByText("Late closed reader")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  await userEvent.click(screen.getByRole("link", { name: item.title }));
  await screen.findByRole("heading", { level: 1, name: item.title });
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(2);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
});

it("keeps collection rows and totals unchanged until a single pending removal succeeds, then supports adding it back", async () => {
  const pending = deferred<{ collected: boolean }>();
  vi.mocked(api.setEvimedSearchCollection).mockReturnValueOnce(pending.promise);
  open();
  const record = await screen.findByRole("link", { name: item.title });
  const row = record.closest("li")!;
  const star = within(row).getByRole("button", { name: "已收藏" });
  await userEvent.dblClick(star);
  expect(api.setEvimedSearchCollection).toHaveBeenCalledTimes(1);
  expect(api.setEvimedSearchCollection).toHaveBeenCalledWith("literature", "action-one", false, expect.any(AbortSignal));
  expect(star).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText("共 21 条")).toBeInTheDocument();
  await act(async () => pending.resolve({ collected: false }));
  expect(within(row).getByRole("button", { name: "收藏" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("link", { name: item.title }).closest("li")).toBe(row);
  expect(screen.getByText("共 20 条")).toBeInTheDocument();
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  await userEvent.click(within(row).getByRole("button", { name: "收藏" }));
  await waitFor(() => expect(within(row).getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true"));
  expect(screen.getByText("共 21 条")).toBeInTheDocument();
  expect(api.setEvimedSearchCollection).toHaveBeenLastCalledWith("literature", "action-one", true, expect.any(AbortSignal));
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
});

it("retains a failed removal and its total, with a local retry that uses the same reference", async () => {
  vi.mocked(api.setEvimedSearchCollection).mockRejectedValueOnce(new Error("Private mutation diagnostic"));
  open();
  await screen.findByRole("link", { name: item.title });
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  const failure = await screen.findByRole("dialog", { name: "收藏失败" });
  expect(screen.getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("共 21 条")).toBeInTheDocument();
  expect(screen.queryByText("Private mutation diagnostic")).toBeNull();
  await userEvent.click(within(failure).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /^收藏$/ })).toHaveAttribute("aria-pressed", "false"));
  expect(screen.getByText("共 20 条")).toBeInTheDocument();
  expect(api.setEvimedSearchCollection).toHaveBeenCalledTimes(2);
  expect(api.setEvimedSearchCollection).toHaveBeenLastCalledWith("literature", "action-one", false, expect.any(AbortSignal));
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
});

it("keeps the last removed row available for undo until an explicit refresh removes it", async () => {
  vi.mocked(api.readEvimedCollections).mockResolvedValueOnce({ ...result, total: 1 }).mockResolvedValueOnce({ ...result, total: 0, items: [] });
  open();
  await screen.findByRole("link", { name: item.title });
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  await screen.findByRole("button", { name: /^收藏$/ });
  expect(screen.getByRole("link", { name: item.title })).toBeInTheDocument();
  expect(screen.getByText("共 0 条")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "刷新收藏" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: item.title })).toBeNull());
  expect(screen.getByText(/暂无.*收藏|还没有.*收藏/)).toBeInTheDocument();
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
});

it("keeps the last row on page three after removal without claiming there are fewer pages than the current page", async () => {
  vi.mocked(api.readEvimedCollections).mockResolvedValueOnce({ ...result, page: 3 });
  open("/app/files?view=collections&category=literature&page=3");
  const record = await screen.findByRole("link", { name: item.title });
  expect(screen.getByRole("navigation", { name: "收藏分页" })).toHaveTextContent("第 3 / 3 页");
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  await screen.findByRole("button", { name: /^收藏$/ });
  expect(screen.getByRole("link", { name: item.title })).toBe(record);
  expect(screen.getByText("共 20 条")).toBeInTheDocument();
  const pagination = screen.getByRole("navigation", { name: "收藏分页" });
  expect(pagination).toHaveTextContent("第 3 页");
  expect(pagination).not.toHaveTextContent("第 3 / 2 页");
  expect(within(pagination).getByRole("button", { name: "上一页" })).toBeEnabled();
  expect(within(pagination).getByRole("button", { name: "下一页" })).toBeDisabled();
  expect(params().get("page")).toBe("3");
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
});

it.each(["category", "reader"])("re-reads collection membership after a pending row removal was left for another %s", async (destination) => {
  let removed = false;
  vi.mocked(api.readEvimedCollections).mockImplementation(async (category, request) => ({
    ...result, category, page: request.page, total: category === "literature" && removed ? 0 : 21,
    items: category === "literature" && removed ? [] : [{ ...item, title: category === "literature" ? item.title : "指南收藏记录" }],
  }));
  vi.mocked(api.readEvimedSearchDetail).mockImplementation(async () => ({ ...detail, collected: !removed }));
  open();
  await userEvent.click(await screen.findByRole("link", { name: item.title }));
  await screen.findByRole("heading", { level: 1, name: item.title });
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  await screen.findByRole("link", { name: item.title });
  const mutation = deferred<{ collected: boolean }>();
  vi.mocked(api.setEvimedSearchCollection).mockReturnValueOnce(mutation.promise);
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  const signal = vi.mocked(api.setEvimedSearchCollection).mock.calls[0][3];
  if (destination === "category") {
    await userEvent.click(categoryButton("指南"));
    await screen.findByRole("link", { name: "指南收藏记录" });
  } else {
    await userEvent.click(screen.getByRole("link", { name: item.title }));
    await screen.findByRole("heading", { level: 1, name: item.title });
    expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(2);
  }
  expect(signal?.aborted).toBe(true);
  removed = true;
  await act(async () => mutation.resolve({ collected: false }));
  expect(screen.getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
  if (destination === "category") await userEvent.click(categoryButton("文献"));
  else await userEvent.click(screen.getByRole("link", { name: "返回" }));
  await waitFor(() => expect(api.readEvimedCollections).toHaveBeenCalledWith("literature", { page: 1, pageSize: 10 }, expect.any(AbortSignal)));
  await waitFor(() => expect(screen.queryByRole("link", { name: item.title })).toBeNull());
  expect(screen.getByText("共 0 条")).toBeInTheDocument();
  expect(vi.mocked(api.readEvimedCollections).mock.calls.filter(([category]) => category === "literature")).toHaveLength(2);
});

it("invalidates a category read made before an aborted removal later commits on the server", async () => {
  let removed = false;
  vi.mocked(api.readEvimedCollections).mockImplementation(async (category, request) => ({
    ...result, category, page: request.page, total: category === "literature" && removed ? 0 : 21,
    items: category === "literature" && removed ? [] : [{ ...item, title: category === "literature" ? item.title : "指南收藏记录" }],
  }));
  open();
  await screen.findByRole("link", { name: item.title });
  const mutation = deferred<{ collected: boolean }>();
  vi.mocked(api.setEvimedSearchCollection).mockReturnValueOnce(mutation.promise);
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: "指南收藏记录" });
  await userEvent.click(categoryButton("文献"));
  await screen.findByRole("link", { name: item.title });
  expect(vi.mocked(api.readEvimedCollections).mock.calls.filter(([category]) => category === "literature")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: "指南收藏记录" });
  removed = true;
  await act(async () => mutation.resolve({ collected: false }));
  await userEvent.click(categoryButton("文献"));
  await waitFor(() => expect(screen.queryByRole("link", { name: item.title })).toBeNull());
  expect(screen.getByText("共 0 条")).toBeInTheDocument();
  expect(vi.mocked(api.readEvimedCollections).mock.calls.filter(([category]) => category === "literature")).toHaveLength(3);
});

it("preserves a refresh failure when an already pending removal succeeds afterward", async () => {
  open();
  const record = await screen.findByRole("link", { name: item.title });
  const mutation = deferred<{ collected: boolean }>();
  vi.mocked(api.setEvimedSearchCollection).mockReturnValueOnce(mutation.promise);
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  vi.mocked(api.readEvimedCollections).mockRejectedValueOnce(new Error("Private failed refresh"));
  await userEvent.click(screen.getByRole("button", { name: "刷新收藏" }));
  const failure = await screen.findByRole("dialog", { name: "刷新收藏失败" });
  const alert = within(failure).getByRole("alert");
  expect(alert).toHaveTextContent(/重试/);
  await act(async () => mutation.resolve({ collected: false }));
  expect(screen.getByRole("dialog", { name: "刷新收藏失败" })).toBe(failure);
  expect(within(failure).getByRole("alert")).toBe(alert);
  expect(within(failure).getByRole("button", { name: "重试" })).toBeEnabled();
  expect(screen.getByRole("link", { name: item.title })).toBe(record);
  expect(screen.getByRole("button", { name: /^收藏$/ })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText("共 20 条")).toBeInTheDocument();
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
});

it("does not roll back a successful removal count when an earlier refresh returns its old snapshot", async () => {
  open();
  await screen.findByRole("link", { name: item.title });
  const refresh = deferred<api.EvimedSearchResult>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(refresh.promise);
  await userEvent.click(screen.getByRole("button", { name: "刷新收藏" }));
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  await screen.findByRole("button", { name: /^收藏$/ });
  expect(screen.getByText("共 20 条")).toBeInTheDocument();
  await act(async () => refresh.resolve(result));
  expect(screen.getByRole("button", { name: /^收藏$/ })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText("共 20 条")).toBeInTheDocument();
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
});

it("updates the retained list after removing in the reader without changing another category with the same id", async () => {
  serveByRequest();
  open();
  await screen.findByRole("link", { name: title("literature") });
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: title("guidelines") });
  await userEvent.click(categoryButton("文献"));
  await userEvent.click(await screen.findByRole("link", { name: title("literature") }));
  await screen.findByRole("heading", { level: 1, name: item.title });
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  await screen.findByRole("button", { name: /^收藏$/ });
  expect(api.setEvimedSearchCollection).toHaveBeenLastCalledWith("literature", "detail-action-one", false, expect.any(AbortSignal));
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  await screen.findByRole("link", { name: title("literature") });
  expect(screen.getByRole("button", { name: /^收藏$/ })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText("共 99 条")).toBeInTheDocument();
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: title("guidelines") });
  expect(screen.getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("共 100 条")).toBeInTheDocument();
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
});

it("preserves literature selections across pages and categories and exports only their action references", async () => {
  vi.mocked(api.readEvimedCollections).mockImplementation(async (category, request) => ({
    ...result, category, page: request.page, total: 40,
    items: Array.from({ length: 10 }, (_, index) => ({ ...item, id: `${category}-${request.page}-${index}`,
      title: `${category} ${request.page}-${index}`, actionRef: `${category}-action-${request.page}-${index}` })),
  }));
  open();
  await userEvent.click(await screen.findByRole("checkbox", { name: "选择《literature 1-0》" }));
  expect(screen.getByRole("checkbox", { name: "选择本页" })).toBePartiallyChecked();
  await userEvent.click(screen.getByRole("button", { name: "下一页" }));
  await userEvent.click(await screen.findByRole("checkbox", { name: "选择《literature 2-0》" }));
  await userEvent.click(categoryButton("指南"));
  await screen.findByRole("link", { name: "guidelines 1-0" });
  expect(screen.queryByRole("group", { name: "已选文献操作" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "选择本页" })).toBeNull();
  await userEvent.click(categoryButton("文献"));
  await screen.findByRole("link", { name: "literature 2-0" });
  expect(screen.getByRole("checkbox", { name: "选择《literature 2-0》" })).toBeChecked();
  await userEvent.click(screen.getByRole("button", { name: "导出已选 2 篇" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Excel" }));
  await waitFor(() => expect(api.exportEvimedSearchRecords).toHaveBeenCalledTimes(1));
  expect(api.exportEvimedSearchRecords).toHaveBeenCalledWith("literature",
    ["literature-action-1-0", "literature-action-2-0"], 1, expect.any(AbortSignal));
});

it("offers explicit reauthentication for expired collection authorization", async () => {
  vi.mocked(api.readEvimedCollections).mockRejectedValueOnce(new WebApiError("private credential", { status: 403, code: "evimed_search_credential_expired" }));
  open("/app/files?view=collections&category=drugs&page=2");
  const login = await screen.findByRole("link", { name: "重新登录" });
  const url = new URL(login.getAttribute("href")!, "http://localhost");
  expect(url.searchParams.get("reauth")).toBe("evimed");
  expect(url.searchParams.get("next")).toBe("/app/files?view=collections&category=drugs&page=2");
  expect(screen.queryByRole("checkbox", { name: "选择本页" })).toBeNull();
  expect(screen.getByTestId("location")).toHaveTextContent("/app/files?view=collections&category=drugs&page=2");
});

const sessionChanges = ["logout", "new-session", "cross-tab", "storage-clear"] as const;
function changeSession(reason: typeof sessionChanges[number]) {
  if (reason === "logout") window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
  else if (reason === "new-session") window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  else window.dispatchEvent(new StorageEvent("storage", {
    key: reason === "storage-clear" ? null : WEB_SESSION_SYNC_STORAGE_KEY,
    newValue: reason === "storage-clear" ? null : JSON.stringify({ at: Date.now(), nonce: "collection-test", kind: "ended" }),
  }));
}

it.each(sessionChanges)("clears private cached pages, readers and selections after %s and refuses a pending list's late result", async (reason) => {
  serveByRequest();
  vi.mocked(api.readEvimedSearchDetail).mockResolvedValue({ ...detail, title: "Previous account reader" });
  open("/app/files?view=collections&category=literature&page=2");
  await userEvent.click(await screen.findByRole("checkbox", { name: `选择《${title("literature", 2)}》` }));
  await userEvent.click(screen.getByRole("link", { name: title("literature", 2) }));
  await screen.findByRole("heading", { level: 1, name: "Previous account reader" });
  await userEvent.click(screen.getByRole("link", { name: "返回" }));
  await screen.findByRole("link", { name: title("literature", 2) });
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "unrelated-preference", newValue: "changed" })); });
  expect(screen.getByRole("button", { name: "导出已选 1 篇" })).toBeInTheDocument();
  const old = deferred<api.EvimedSearchResult>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(old.promise);
  await userEvent.click(categoryButton("指南"));
  const oldSignal = vi.mocked(api.readEvimedCollections).mock.calls.at(-1)![2];
  vi.mocked(api.readEvimedCollections).mockImplementation(async (category, request) => ({
    ...result, category, page: request.page, total: 0, items: [],
  }));
  vi.mocked(api.readEvimedSearchDetail).mockResolvedValue({ ...detail, title: "Current account reader" });
  await act(async () => { changeSession(reason); });
  expect(oldSignal?.aborted).toBe(true);
  expect(screen.queryByRole("group", { name: "已选文献操作" })).toBeNull();
  await act(async () => old.resolve({ ...result, category: "guidelines", items: [{ ...item, title: "Late previous account row" }] }));
  expect(screen.queryByText("Late previous account row")).toBeNull();
  await act(async () => { await router.navigate("/app/files?view=collections&category=literature&page=2"); });
  expect(screen.queryByRole("link", { name: title("literature", 2) })).toBeNull();
  expect(screen.queryByRole("group", { name: "已选文献操作" })).toBeNull();
  await act(async () => { await router.navigate("/app/files?view=collections&category=literature&page=2&detail=record-one"); });
  expect(screen.queryByRole("heading", { name: "Previous account reader" })).toBeNull();
});

it.each(sessionChanges)("aborts a pending reader after %s and never displays its old account's document", async (reason) => {
  const old = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(old.promise);
  open();
  await userEvent.click(await screen.findByRole("link", { name: item.title }));
  expect(screen.getByRole("status", { name: "正在读取详情" })).toBeInTheDocument();
  const signal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  vi.mocked(api.readEvimedCollections).mockResolvedValue({ ...result, total: 0, items: [] });
  await act(async () => { changeSession(reason); });
  expect(signal?.aborted).toBe(true);
  await act(async () => old.resolve({ ...detail, title: "Private previous account document" }));
  expect(screen.queryByRole("heading", { name: "Private previous account document" })).toBeNull();
  expect(screen.queryByRole("link", { name: item.title })).toBeNull();
});

it.each(sessionChanges)("aborts a pending collection mutation after %s and refuses its late answer", async (reason) => {
  const old = deferred<{ collected: boolean }>();
  vi.mocked(api.setEvimedSearchCollection).mockReturnValueOnce(old.promise);
  open();
  await screen.findByRole("link", { name: item.title });
  await userEvent.click(screen.getByRole("button", { name: "已收藏" }));
  const signal = vi.mocked(api.setEvimedSearchCollection).mock.calls[0][3];
  vi.mocked(api.readEvimedCollections).mockResolvedValue({ ...result, total: 0, items: [] });
  await act(async () => { changeSession(reason); });
  expect(signal?.aborted).toBe(true);
  await act(async () => old.resolve({ collected: false }));
  expect(screen.queryByRole("link", { name: item.title })).toBeNull();
  expect(screen.queryByRole("button", { name: /^收藏$|^已收藏$/ })).toBeNull();
  expect(screen.queryByText("共 20 条")).toBeNull();
});

it("aborts an unmounted page's pending read and does not share cached rows with a later mount", async () => {
  serveByRequest();
  const mounted = open();
  await screen.findByRole("link", { name: title("literature") });
  const old = deferred<api.EvimedSearchResult>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(old.promise);
  await userEvent.click(screen.getByRole("button", { name: "下一页" }));
  const signal = vi.mocked(api.readEvimedCollections).mock.calls.at(-1)![2];
  mounted.unmount();
  expect(signal?.aborted).toBe(true);
  open();
  await screen.findByRole("link", { name: title("literature") });
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(3);
  await act(async () => old.resolve({ ...result, page: 2, items: [{ ...item, title: "Unmounted private page" }] }));
  expect(screen.queryByText("Unmounted private page")).toBeNull();
});
