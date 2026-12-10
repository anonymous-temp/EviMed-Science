import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY, WebApiError } from "@/lib/apiClient";
import type { SourceRecord } from "@/lib/sourceClient";
import { CollectionLibraryAction } from "./CollectionLibraryAction";

const api = vi.hoisted(() => ({ add: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/evimedSearchClient", async original => ({ ...await original<typeof import("@/lib/evimedSearchClient")>(), addEvimedCollectionToLibrary: api.add }));
vi.mock("@/lib/toast", () => ({ toast: { success: api.success, error: api.error } }));

const source: SourceRecord = {
  id: "src_synthetic", projectId: "evimed-library", revision: 1, createdAt: "2026-11-03T08:00:00Z", updatedAt: "2026-11-03T08:00:00Z", deletedAt: null,
  personal: true, readable: true, libraryProjects: "all", appliesTo: "all",
  display: { title: "Synthetic saved study", gist: "Preserved abstract.", docType: "published-paper", typeLabel: "已发表论文", typeShort: "论文",
    kind: "literature", origin: "link", format: "md", pages: null, size: 100, site: "example.org", url: "https://example.org/synthetic", shared: true },
  payload: { paths: ["knowledge-base/synthetic-collection.md"], status: "complete", docType: "published-paper", depth: "structured", version: 1,
    reasons: [], valueVector: {}, coverage: null, outputs: { summary: "Preserved abstract." } },
};
const saved = { source, reused: false, changed: false };
const address = "/app/files?view=collections&category=literature&page=2&detail=sealed-detail";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}
function open(onAdded = vi.fn()) {
  return { ...render(<MemoryRouter initialEntries={[address]}>
    <CollectionLibraryAction category="literature" detailRef="sealed-detail" onAdded={onAdded} /><Location />
  </MemoryRouter>), onAdded };
}

beforeEach(() => {
  Object.values(api).forEach(mock => mock.mockReset());
  api.add.mockResolvedValue(saved);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("saving a collection record as a readable document", () => {
  it("guards pending saves and replaces the action with the resulting document link only after success", async () => {
    const pending = deferred<typeof saved>(); api.add.mockReturnValueOnce(pending.promise);
    const { onAdded } = open(); const user = userEvent.setup();
    const button = screen.getByRole("button", { name: "加入资料" });
    expect(api.add).not.toHaveBeenCalled();
    expect(button).toHaveClass("w-28");
    await user.dblClick(button);
    expect(api.add).toHaveBeenCalledOnce();
    expect(api.add).toHaveBeenCalledWith("literature", "sealed-detail", expect.any(AbortSignal));
    expect(screen.getByRole("button", { name: "加入资料" })).toBe(button);
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(onAdded).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "查看资料" })).toBeNull();
    await act(async () => pending.resolve(saved));
    const link = screen.getByRole("link", { name: "查看资料" });
    expect(link).toHaveAttribute("href", "/app/files/src_synthetic");
    expect(link).toHaveClass("w-28");
    expect(onAdded).toHaveBeenCalledOnce();
    expect(onAdded).toHaveBeenCalledWith(source);
    expect(api.success).toHaveBeenCalledOnce();
    expect(api.success).toHaveBeenCalledWith("已加入资料");
    await user.click(link);
    expect(screen.getByTestId("location")).toHaveTextContent("/app/files/src_synthetic");
    expect(api.add).toHaveBeenCalledOnce();
  });

  it.each([
    [false, false, "已加入资料"], [true, false, "这条收藏已在资料中"], [false, true, "已更新资料"],
  ] as const)("reports the authoritative save result reused=%s changed=%s", async (reused, changed, message) => {
    api.add.mockResolvedValueOnce({ source, reused, changed });
    const { onAdded } = open();
    await userEvent.click(screen.getByRole("button", { name: "加入资料" }));
    expect(await screen.findByRole("link", { name: "查看资料" })).toHaveAttribute("href", "/app/files/src_synthetic");
    expect(onAdded).toHaveBeenCalledOnce();
    expect(onAdded).toHaveBeenCalledWith(source);
    expect(api.success).toHaveBeenCalledOnce();
    expect(api.success).toHaveBeenCalledWith(message);
    expect(api.error).not.toHaveBeenCalled();
  });

  it("keeps a failed save in a recovery dialog and retries the same signed detail reference only when requested", async () => {
    api.add.mockRejectedValueOnce(new Error("Private provider diagnostic"));
    const { onAdded } = open(); const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "加入资料" }));
    const dialog = await screen.findByRole("dialog", { name: "未能加入资料" });
    expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Private provider diagnostic")).toBeNull();
    expect(screen.queryByRole("link", { name: "查看资料" })).toBeNull();
    expect(onAdded).not.toHaveBeenCalled();
    expect(api.add).toHaveBeenCalledOnce();
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    await screen.findByRole("link", { name: "查看资料" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.add).toHaveBeenCalledTimes(2);
    expect(api.add).toHaveBeenLastCalledWith("literature", "sealed-detail", expect.any(AbortSignal));
    expect(onAdded).toHaveBeenCalledOnce();
  });

  it("offers reauthentication with the actual collection address rather than replaying an expired credential", async () => {
    api.add.mockRejectedValueOnce(new WebApiError("Private credential", { status: 403, code: "evimed_search_credential_expired" }));
    const { onAdded } = open();
    await userEvent.click(screen.getByRole("button", { name: "加入资料" }));
    const dialog = await screen.findByRole("dialog", { name: "未能加入资料" });
    const link = within(dialog).getByRole("link", { name: "重新登录" });
    const destination = new URL(link.getAttribute("href")!, "https://evimed.test");
    expect(destination.pathname).toBe("/login");
    expect(destination.searchParams.get("reauth")).toBe("evimed");
    expect(destination.searchParams.get("next")).toBe(address);
    expect(within(dialog).queryByRole("button", { name: "重试" })).toBeNull();
    expect(api.add).toHaveBeenCalledOnce();
    expect(onAdded).not.toHaveBeenCalled();
  });

  it.each(["success", "failure"] as const)("aborts an unmounted save and suppresses its late %s", async outcome => {
    const pending = deferred<typeof saved>(); api.add.mockReturnValueOnce(pending.promise);
    const { unmount, onAdded } = open();
    await userEvent.click(screen.getByRole("button", { name: "加入资料" }));
    const signal = api.add.mock.calls[0][2] as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      if (outcome === "success") pending.resolve(saved); else pending.reject(new Error("Late private failure"));
    });
    expect(onAdded).not.toHaveBeenCalled();
    expect(api.success).not.toHaveBeenCalled();
    expect(api.error).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

const boundaries = ["ended", "started", "other-tab", "storage-clear"] as const;
function changeSession(boundary: typeof boundaries[number]) {
  window.dispatchEvent(boundary === "ended" ? new Event(WEB_SESSION_ENDED_EVENT)
    : boundary === "started" ? new Event(WEB_SESSION_STARTED_EVENT)
      : new StorageEvent("storage", { key: boundary === "storage-clear" ? null : WEB_SESSION_SYNC_STORAGE_KEY, newValue: "changed" }));
}

describe("collection library action session boundaries", () => {
  it.each(boundaries.flatMap(boundary => (["success", "failure"] as const).map(outcome => [boundary, outcome] as const)))("clears a pending save on %s and suppresses its old %s", async (boundary, outcome) => {
    const pending = deferred<typeof saved>(); api.add.mockReturnValueOnce(pending.promise);
    const { onAdded } = open();
    await userEvent.click(screen.getByRole("button", { name: "加入资料" }));
    const signal = api.add.mock.calls[0][2] as AbortSignal;
    act(() => changeSession(boundary));
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "加入资料" })).not.toHaveAttribute("aria-busy");
    await act(async () => {
      if (outcome === "success") pending.resolve(saved); else pending.reject(new Error("Late private failure"));
    });
    expect(onAdded).not.toHaveBeenCalled();
    expect(api.success).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "查看资料" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clears a saved document link on an account boundary while ignoring unrelated storage changes", async () => {
    open();
    await userEvent.click(screen.getByRole("button", { name: "加入资料" }));
    await screen.findByRole("link", { name: "查看资料" });
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "unrelated-preference", newValue: "changed" })));
    expect(screen.getByRole("link", { name: "查看资料" })).toBeInTheDocument();
    act(() => changeSession("ended"));
    expect(screen.queryByRole("link", { name: "查看资料" })).toBeNull();
    expect(screen.getByRole("button", { name: "加入资料" })).not.toHaveAttribute("aria-busy");
  });

  it("does not let an old session's settlement unlock or replace a newer pending save", async () => {
    const old = deferred<typeof saved>(); const current = deferred<typeof saved>();
    api.add.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const { onAdded } = open(); const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "加入资料" }));
    act(() => changeSession("started"));
    await user.click(screen.getByRole("button", { name: "加入资料" }));
    await act(async () => old.resolve(saved));
    expect(screen.getByRole("button", { name: "加入资料" })).toHaveAttribute("aria-busy", "true");
    await user.click(screen.getByRole("button", { name: "加入资料" }));
    expect(api.add).toHaveBeenCalledTimes(2);
    expect(onAdded).not.toHaveBeenCalled();
    const nextSource = { ...source, id: "src_current_session" };
    await act(async () => current.resolve({ ...saved, source: nextSource }));
    await waitFor(() => expect(screen.getByRole("link", { name: "查看资料" })).toHaveAttribute("href", "/app/files/src_current_session"));
    expect(onAdded).toHaveBeenCalledOnce();
    expect(onAdded).toHaveBeenCalledWith(nextSource);
    expect(api.success).toHaveBeenCalledOnce();
  });
});
