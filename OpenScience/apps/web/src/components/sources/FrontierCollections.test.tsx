import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { frontierItem } from "@/components/frontier/__fixtures__/frontierItems";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY } from "@/lib/sessionLifecycle";
import { WebApiError } from "@/lib/apiClient";
import { FrontierCollections } from "./FrontierCollections";

const api = vi.hoisted(() => ({ list: vi.fn(), unstar: vi.fn() }));
vi.mock("@/lib/frontierClient", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/frontierClient")>(),
  listFrontierItems: api.list,
  unstarFrontierItem: api.unstar,
}));

const item = (id: string, title: string) => frontierItem({ id, title, titleZh: title, state: { starred: true, hidden: false, read: false } });
const page = (items: ReturnType<typeof item>[], nextCursor: string | null = null, restarted = false) => ({ items, nextCursor, restarted, version: null, mode: "list", related: false });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function show(enabled = true) {
  return render(<MemoryRouter><FrontierCollections enabled={enabled} /></MemoryRouter>);
}

beforeEach(() => { api.list.mockReset(); api.unstar.mockReset(); });

describe("Frontier collections", () => {
  it("reads all starred genres, opens their original articles and loads another page", async () => {
    api.list.mockResolvedValueOnce(page([item("a", "研究论文")], "next"))
      .mockResolvedValueOnce(page([item("b", "政策动态")]));
    show();
    const first = await screen.findByRole("link", { name: "研究论文" });
    expect(first).toHaveAttribute("href", "/app/frontier/items/a");
    expect(api.list).toHaveBeenCalledWith({ view: "all", starred: true });
    await userEvent.click(screen.getByRole("button", { name: "显示更多" }));
    expect(await screen.findByRole("link", { name: "政策动态" })).toHaveAttribute("href", "/app/frontier/items/b");
    expect(api.list).toHaveBeenLastCalledWith({ view: "all", starred: true, cursor: "next" });
    expect(within(screen.getByRole("list", { name: "前沿收藏列表" })).getAllByRole("listitem")).toHaveLength(2);
  });

  // UX-frontier-star-one-behaviour: unstarring takes the row off at once, and a refusal puts it back where it was.
  it("removes the row at once and puts it back when the removal is refused", async () => {
    api.list.mockResolvedValue(page([item("a", "研究论文")]));
    api.unstar.mockRejectedValueOnce(new WebApiError("private diagnostics", { status: 409, code: null })).mockResolvedValueOnce({ starred: false });
    show();
    await userEvent.click(await screen.findByRole("button", { name: "取消收藏：研究论文" }));
    expect(await screen.findByRole("link", { name: "研究论文" })).toBeInTheDocument();
    expect(screen.queryByText("private diagnostics")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "取消收藏：研究论文" }));
    expect(await screen.findByText("还没有收藏前沿动态")).toBeInTheDocument();
    expect(api.unstar).toHaveBeenCalledTimes(2);
  });

  it("preserves loaded rows when pagination fails and retries that cursor", async () => {
    api.list.mockResolvedValueOnce(page([item("a", "第一条")], "next"))
      .mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(page([item("b", "第二条")]));
    show();
    await screen.findByRole("link", { name: "第一条" });
    await userEvent.click(screen.getByRole("button", { name: "显示更多" }));
    expect(screen.getByRole("link", { name: "第一条" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("link", { name: "第二条" })).toBeInTheDocument();
    expect(api.list).toHaveBeenLastCalledWith({ view: "all", starred: true, cursor: "next" });
  });

  it("retries the first read and refreshes when requested", async () => {
    api.list.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(page([item("a", "旧结果")]))
      .mockResolvedValueOnce(page([item("b", "更新结果")]));
    const { rerender } = show();
    await userEvent.click(await screen.findByRole("button", { name: "重试" }));
    await screen.findByRole("link", { name: "旧结果" });
    rerender(<MemoryRouter><FrontierCollections enabled refreshKey={1} /></MemoryRouter>);
    await screen.findByRole("link", { name: "更新结果" });
    expect(screen.queryByRole("link", { name: "旧结果" })).toBeNull();
    expect(api.list).toHaveBeenCalledTimes(3);
  });

  it("replaces a stale cursor page and does not restore a star removed while loading", async () => {
    const pending = deferred<ReturnType<typeof page>>();
    api.list.mockResolvedValueOnce(page([item("a", "第一条")], "next")).mockReturnValueOnce(pending.promise);
    api.unstar.mockResolvedValue({ starred: false });
    show();
    await screen.findByRole("link", { name: "第一条" });
    await userEvent.click(screen.getByRole("button", { name: "显示更多" }));
    await userEvent.click(screen.getByRole("button", { name: "取消收藏：第一条" }));
    await act(async () => pending.resolve(page([item("a", "第一条"), item("b", "第二条")], null, true)));
    expect(screen.queryByRole("link", { name: "第一条" })).toBeNull();
    expect(screen.getByRole("link", { name: "第二条" })).toBeInTheDocument();
  });

  it.each([WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, "cross-tab"])("clears old account data and rejects late reads after %s", async event => {
    const old = deferred<ReturnType<typeof page>>();
    api.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([item("new", "新账号消息")]));
    show();
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
    act(() => window.dispatchEvent(event === "cross-tab" ? new StorageEvent("storage", { key: WEB_SESSION_SYNC_STORAGE_KEY, newValue: JSON.stringify({ kind: "started" }) }) : new Event(event)));
    expect(await screen.findByRole("link", { name: "新账号消息" })).toBeInTheDocument();
    await act(async () => old.resolve(page([item("old", "旧账号消息")])));
    expect(screen.queryByText("旧账号消息")).toBeNull();
  });

  it("does not request or show data while disabled", async () => {
    const { rerender } = show(false);
    expect(api.list).not.toHaveBeenCalled();
    api.list.mockResolvedValue(page([item("a", "已收藏")]));
    rerender(<MemoryRouter><FrontierCollections enabled /></MemoryRouter>);
    await screen.findByText("已收藏");
    rerender(<MemoryRouter><FrontierCollections enabled={false} /></MemoryRouter>);
    expect(screen.queryByText("已收藏")).toBeNull();
  });
});
