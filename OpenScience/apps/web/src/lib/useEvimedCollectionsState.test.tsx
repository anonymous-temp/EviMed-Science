import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEvimedCollectionsState } from "./useEvimedCollectionsState";
import * as api from "./evimedSearchClient";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY, WebApiError } from "./apiClient";

vi.mock("./evimedSearchClient", async load => ({
  ...await load<typeof import("./evimedSearchClient")>(),
  readEvimedCollections: vi.fn(), readEvimedSearchDetail: vi.fn(),
}));

const item: api.EvimedSearchItem = {
  id: "paper-one", title: "Collection paper", subtitle: "", summary: "Original summary", source: "Journal", publishedAt: "2026",
  authors: ["Author"], url: null, doi: null, detailRef: "record-one", actionRef: "list-action", collected: true, tags: [],
};
const list: api.EvimedSearchResult = { category: "literature", query: "", page: 1, pageSize: 10, total: 21, items: [item] };
const detail: api.EvimedSearchDetail = {
  id: item.id, title: "Original reader", subtitle: "", source: "Journal", url: null, doi: null,
  actionRef: "reader-action", collected: true, sections: [{ title: "Summary", text: "Original source text" }], metadata: [],
};
const base = "/app/files?view=collections&category=literature";
let navigate: ReturnType<typeof useNavigate>;
let location: ReturnType<typeof useLocation>;
function RouterProbe() { navigate = useNavigate(); location = useLocation(); return null; }
function mount({ path = base, masterDetail = true, enabled = true } = {}) {
  const listScroller = { current: document.createElement("div") };
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[path]}><RouterProbe />{children}</MemoryRouter>;
  return { ...renderHook(({ active }) => useEvimedCollectionsState(active, { masterDetail, listScroller }), {
    initialProps: { active: enabled }, wrapper,
  }), listScroller };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function serveByRequest() {
  vi.mocked(api.readEvimedCollections).mockImplementation(async (category, request) => ({
    ...list, category, page: request.page, items: [{ ...item, title: `${category} page ${request.page}` }],
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.readEvimedCollections).mockResolvedValue(list);
  vi.mocked(api.readEvimedSearchDetail).mockResolvedValue(detail);
});
afterEach(() => { vi.restoreAllMocks(); });

it("loads an addressed split list and reader independently, accepting either completion order", async () => {
  const listRead = deferred<api.EvimedSearchResult>();
  const detailRead = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(listRead.promise);
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(detailRead.promise);
  const hook = mount({ path: `${base}&page=2&detail=record-one` });
  expect(api.readEvimedCollections).toHaveBeenCalledWith("literature", { page: 2, pageSize: 10 }, expect.any(AbortSignal));
  expect(api.readEvimedSearchDetail).toHaveBeenCalledWith("literature", "record-one", expect.any(AbortSignal));
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  expect(listSignal).not.toBe(detailSignal);
  await act(async () => detailRead.resolve(detail));
  expect(hook.result.current.readerState.status).toBe("success");
  expect(hook.result.current.state.status).toBe("loading");
  expect(listSignal?.aborted).toBe(false);
  await act(async () => listRead.resolve({ ...list, page: 2 }));
  expect(hook.result.current.result?.page).toBe(2);
  expect(detailSignal?.aborted).toBe(false);
});

it("retains the default full-page reader behavior without starting a companion list read", async () => {
  const hook = mount({ path: `${base}&detail=record-one`, masterDetail: false });
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  expect(api.readEvimedCollections).not.toHaveBeenCalled();
  await act(async () => { await navigate(base); });
  await waitFor(() => expect(hook.result.current.state.status).toBe("success"));
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
});

it.each(["success", "failure"])("changes only the detail request and ignores its predecessor's late %s", async outcome => {
  const listRead = deferred<api.EvimedSearchResult>();
  const oldDetail = deferred<api.EvimedSearchDetail>();
  const nextDetail = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(listRead.promise);
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(oldDetail.promise).mockReturnValueOnce(nextDetail.promise);
  const hook = mount({ path: `${base}&detail=record-one` });
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  const oldSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  await act(async () => { await navigate(`${base}&detail=record-two`); });
  expect(oldSignal?.aborted).toBe(true);
  expect(listSignal?.aborted).toBe(false);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  await act(async () => {
    if (outcome === "success") oldDetail.resolve({ ...detail, title: "Stale reader" });
    else oldDetail.reject(new Error("Stale reader failure"));
  });
  expect(hook.result.current.readerState.status).toBe("loading");
  await act(async () => nextDetail.resolve({ ...detail, title: "Selected reader" }));
  expect(hook.result.current.readerState.data?.title).toBe("Selected reader");
  await act(async () => listRead.resolve(list));
  expect(hook.result.current.result?.items[0].title).toBe(item.title);
});

it("changes a list page without interrupting the same addressed detail", async () => {
  serveByRequest();
  const detailRead = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(detailRead.promise);
  const hook = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(hook.result.current.result?.page).toBe(1));
  const signal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  await act(async () => { await navigate(`${base}&page=2&detail=record-one`); });
  await waitFor(() => expect(hook.result.current.result?.page).toBe(2));
  expect(signal?.aborted).toBe(false);
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(1);
  await act(async () => detailRead.resolve(detail));
  expect(hook.result.current.readerState.data?.title).toBe(detail.title);
});

it("cancels both superseded category reads and never caches their late private data", async () => {
  const oldList = deferred<api.EvimedSearchResult>();
  const oldDetail = deferred<api.EvimedSearchDetail>();
  serveByRequest();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(oldList.promise);
  vi.mocked(api.readEvimedSearchDetail).mockImplementation(async category => ({ ...detail, title: `${category} reader` })).mockReturnValueOnce(oldDetail.promise);
  const hook = mount({ path: `${base}&detail=record-one` });
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  await act(async () => { await navigate("/app/files?view=collections&category=guidelines&detail=record-one"); });
  await waitFor(() => expect(hook.result.current.readerState.data?.title).toBe("guidelines reader"));
  expect(listSignal?.aborted).toBe(true);
  expect(detailSignal?.aborted).toBe(true);
  await act(async () => { oldList.resolve({ ...list, total: 999 }); oldDetail.resolve({ ...detail, title: "Stale category reader" }); });
  expect(hook.result.current.result?.category).toBe("guidelines");
  expect(hook.result.current.readerState.data?.title).toBe("guidelines reader");
  await act(async () => { await navigate(`${base}&detail=record-one`); });
  await waitFor(() => expect(hook.result.current.readerState.data?.title).toBe("literature reader"));
  expect(hook.result.current.result?.total).toBe(21);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(3);
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(3);
});

it("keeps an ordinary list failure local while its companion detail remains readable", async () => {
  vi.mocked(api.readEvimedCollections).mockRejectedValueOnce(new Error("Private list failure"));
  const hook = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(hook.result.current.state.status).toBe("error"));
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  expect(hook.result.current.state).toMatchObject({ error: { message: "暂时无法读取收藏，请重试。" } });
  expect(hook.result.current.readerState.data?.title).toBe(detail.title);
});

it("retries a failed detail without repeating or cancelling its successful list", async () => {
  vi.mocked(api.readEvimedSearchDetail).mockRejectedValueOnce(new Error("Private reader failure"));
  const hook = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(hook.result.current.state.status).toBe("success"));
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("error"));
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  act(() => hook.result.current.retryDetail());
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(2);
  expect(listSignal?.aborted).toBe(false);
});

it("opens signed details with the canonical origin and leaves the explicit list scroller stable", async () => {
  const hook = mount({ path: `${base}&page=2` });
  await waitFor(() => expect(hook.result.current.result).not.toBeNull());
  const fallback = document.createElement("div");
  fallback.className = "overflow-y-auto";
  fallback.innerHTML = "<div data-page-header></div>";
  fallback.scrollTop = 900;
  hook.result.current.rootRef.current = fallback;
  hook.listScroller.current.scrollTop = 720;
  fireEvent.scroll(hook.listScroller.current);
  act(() => hook.result.current.openDetail(item));
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  expect(location.pathname).toBe("/app/files");
  expect(location.search).toBe("?view=collections&category=literature&page=2&detail=record-one");
  expect(location.state).toEqual({ returnTo: `${base}&page=2` });
  expect(hook.listScroller.current.scrollTop).toBe(720);
  expect(fallback.scrollTop).toBe(900);
  await act(async () => { await navigate(`${base}&page=2`); });
  expect(hook.listScroller.current.scrollTop).toBe(720);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
});

it("restores a remounted list scroller without forcing the existing node on every render", async () => {
  const hook = mount();
  await waitFor(() => expect(hook.result.current.result).not.toBeNull());
  hook.listScroller.current.scrollTop = 720;
  fireEvent.scroll(hook.listScroller.current);
  hook.listScroller.current.scrollTop = 650;
  hook.rerender({ active: true });
  expect(hook.listScroller.current.scrollTop).toBe(650);
  hook.listScroller.current = document.createElement("div");
  hook.rerender({ active: true });
  expect(hook.listScroller.current.scrollTop).toBe(720);
});

it("reconciles an abandoned row write after opening its reader even though the split list remains enabled", async () => {
  let removed = false;
  vi.mocked(api.readEvimedCollections).mockImplementation(async () => ({ ...list, total: removed ? 20 : 21, items: removed ? [] : [item] }));
  const hook = mount();
  await waitFor(() => expect(hook.result.current.result).not.toBeNull());
  const pending = hook.result.current.collectionPending;
  act(() => pending("list-action", true));
  act(() => hook.result.current.openDetail(item));
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  removed = true;
  act(() => pending("list-action", false));
  await waitFor(() => expect(hook.result.current.result?.items).toEqual([]));
  expect(hook.result.current.result?.total).toBe(20);
  expect(detailSignal?.aborted).toBe(false);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
});

it("pauses without losing selection, cached pages or remembered category pages to another knowledge view", async () => {
  serveByRequest();
  const hook = mount({ path: `${base}&page=2` });
  await waitFor(() => expect(hook.result.current.result?.page).toBe(2));
  act(() => hook.result.current.selectItems([item], true));
  hook.rerender({ active: false });
  await act(async () => { await navigate("/app/files?view=documents&page=7"); });
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  act(() => hook.result.current.switchCategory("guidelines"));
  hook.rerender({ active: true });
  await waitFor(() => expect(hook.result.current.result?.category).toBe("guidelines"));
  act(() => hook.result.current.switchCategory("literature"));
  await waitFor(() => expect(hook.result.current.result?.page).toBe(2));
  expect(hook.result.current.selectedItems).toEqual([item]);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
});

it("expires list and reader caches by their original TTL rather than extending them on a cache hit", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const hook = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(hook.result.current.state.status).toBe("success"));
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  hook.rerender({ active: false });
  now += 299_000;
  hook.rerender({ active: true });
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(1);
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(1);
  hook.rerender({ active: false });
  now += 2_000;
  hook.rerender({ active: true });
  await waitFor(() => expect(api.readEvimedCollections).toHaveBeenCalledTimes(2));
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(2);
});

it("refreshes both split resources without closing the selected reader and preserves old rows on failure", async () => {
  const hook = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(hook.result.current.state.status).toBe("success"));
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  act(() => hook.result.current.selectItems([item], true));
  const nextList = deferred<api.EvimedSearchResult>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(nextList.promise);
  vi.mocked(api.readEvimedSearchDetail).mockResolvedValueOnce({ ...detail, title: "Refreshed reader" });
  act(() => hook.result.current.refresh());
  expect(location.search).toBe("?view=collections&category=literature&detail=record-one");
  expect(hook.result.current.result?.items).toEqual([item]);
  expect(hook.result.current.selectedItems).toEqual([]);
  await waitFor(() => expect(hook.result.current.readerState.data?.title).toBe("Refreshed reader"));
  await act(async () => nextList.reject(new Error("Private refresh failure")));
  expect(hook.result.current.state.status).toBe("error");
  expect(hook.result.current.result?.total).toBe(21);
  act(() => hook.result.current.updateCollected("list-action", false));
  expect(hook.result.current.state.status).toBe("error");
  expect(hook.result.current.result?.total).toBe(20);
});

it("supersedes a pre-mutation list snapshot without aborting the parallel reader", async () => {
  const hook = mount();
  await waitFor(() => expect(hook.result.current.state.status).toBe("success"));
  const oldList = deferred<api.EvimedSearchResult>();
  const pendingDetail = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(oldList.promise);
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(pendingDetail.promise);
  act(() => { hook.result.current.refresh(); hook.result.current.openDetail(item); });
  await waitFor(() => expect(api.readEvimedCollections).toHaveBeenCalledTimes(2));
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[1][2];
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  act(() => {
    hook.result.current.collectionPending("list-action", true);
    hook.result.current.updateCollected("list-action", false);
    hook.result.current.collectionPending("list-action", false);
  });
  expect(listSignal?.aborted).toBe(true);
  expect(detailSignal?.aborted).toBe(false);
  expect(hook.result.current.state.status).toBe("success");
  expect(hook.result.current.result?.total).toBe(20);
  await act(async () => { oldList.resolve(list); pendingDetail.resolve(detail); });
  expect(hook.result.current.result?.total).toBe(20);
  expect(hook.result.current.readerState.data?.collected).toBe(false);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(2);
});

it("restarts a superseded first list read when the reader confirms a collection change before any rows arrive", async () => {
  const oldList = deferred<api.EvimedSearchResult>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(oldList.promise).mockResolvedValueOnce({ ...list, total: 20, items: [] });
  const hook = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  act(() => hook.result.current.updateCollected("reader-action", false));
  await waitFor(() => expect(hook.result.current.result?.total).toBe(20));
  expect(listSignal?.aborted).toBe(true);
  expect(detailSignal?.aborted).toBe(false);
  await act(async () => oldList.resolve(list));
  expect(hook.result.current.result?.items).toEqual([]);
  expect(hook.result.current.readerState.data?.collected).toBe(false);
});

it.each(["list", "detail"])("revokes both private resources if the %s read reports expired authorization", async lane => {
  const listRead = deferred<api.EvimedSearchResult>();
  const detailRead = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(listRead.promise);
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(detailRead.promise);
  const hook = mount({ path: `${base}&detail=record-one` });
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  const failure = new WebApiError("Private expired credential", { status: 403, code: "evimed_search_credential_expired" });
  await act(async () => { if (lane === "list") listRead.reject(failure); else detailRead.reject(failure); });
  expect(listSignal?.aborted).toBe(true);
  expect(detailSignal?.aborted).toBe(true);
  expect(hook.result.current.state).toMatchObject({ status: "error", error: { action: "login" } });
  expect(hook.result.current.readerState).toMatchObject({ status: "error", error: { action: "login" } });
  await act(async () => { if (lane === "list") detailRead.resolve(detail); else listRead.resolve(list); });
  expect(hook.result.current.result).toBeNull();
  expect(hook.result.current.readerState.data).toBeUndefined();
});

it.each(["logout", "new-session", "cross-tab", "storage-clear"])("clears both private lanes after %s without pulling an inactive knowledge view back to collections", async reason => {
  const hook = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(hook.result.current.state.status).toBe("success"));
  await waitFor(() => expect(hook.result.current.readerState.status).toBe("success"));
  act(() => hook.result.current.selectItems([item], true));
  const oldList = deferred<api.EvimedSearchResult>();
  const oldDetail = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(oldList.promise);
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(oldDetail.promise);
  act(() => hook.result.current.refresh());
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[1][2];
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[1][2];
  const oldUpdate = hook.result.current.updateCollected;
  hook.rerender({ active: false });
  await act(async () => { await navigate("/app/files?view=documents&page=7"); });
  act(() => {
    if (reason === "logout") window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT));
    else if (reason === "new-session") window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
    else window.dispatchEvent(new StorageEvent("storage", { key: reason === "cross-tab" ? WEB_SESSION_SYNC_STORAGE_KEY : null }));
  });
  expect(location.search).toBe("?view=documents&page=7");
  expect(listSignal?.aborted).toBe(true);
  expect(detailSignal?.aborted).toBe(true);
  await act(async () => { oldList.resolve({ ...list, items: [{ ...item, title: "Old private row" }] }); oldDetail.resolve({ ...detail, title: "Old private reader" }); });
  expect(hook.result.current.result).toBeNull();
  expect(hook.result.current.selectedItems).toEqual([]);
  vi.mocked(api.readEvimedCollections).mockResolvedValueOnce({ ...list, total: 7 });
  await act(async () => { await navigate(`${base}&detail=record-one`); });
  hook.rerender({ active: true });
  await waitFor(() => expect(hook.result.current.result?.total).toBe(7));
  act(() => oldUpdate("list-action", false));
  expect(hook.result.current.result?.total).toBe(7);
  expect(hook.result.current.result?.items[0].collected).toBe(true);
  expect(api.readEvimedCollections).toHaveBeenCalledTimes(3);
  expect(api.readEvimedSearchDetail).toHaveBeenCalledTimes(3);
});

it("aborts both lanes on unmount and does not admit their late results in another mount", async () => {
  const oldList = deferred<api.EvimedSearchResult>();
  const oldDetail = deferred<api.EvimedSearchDetail>();
  vi.mocked(api.readEvimedCollections).mockReturnValueOnce(oldList.promise);
  vi.mocked(api.readEvimedSearchDetail).mockReturnValueOnce(oldDetail.promise);
  const old = mount({ path: `${base}&detail=record-one` });
  const listSignal = vi.mocked(api.readEvimedCollections).mock.calls[0][2];
  const detailSignal = vi.mocked(api.readEvimedSearchDetail).mock.calls[0][2];
  old.unmount();
  expect(listSignal?.aborted).toBe(true);
  expect(detailSignal?.aborted).toBe(true);
  const current = mount({ path: `${base}&detail=record-one` });
  await waitFor(() => expect(current.result.current.state.status).toBe("success"));
  await act(async () => { oldList.resolve({ ...list, total: 999 }); oldDetail.resolve({ ...detail, title: "Old reader" }); });
  expect(current.result.current.result?.total).toBe(21);
  expect(current.result.current.readerState.data?.title).toBe(detail.title);
});
