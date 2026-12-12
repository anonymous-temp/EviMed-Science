import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvimedSearchActions, EvimedSearchBatchActions } from "./EvimedSearchActions";
import { EvimedSearchReader } from "./EvimedSearchReader";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY, WebApiError } from "@/lib/apiClient";
import type { EvimedDownloadProgress } from "@/lib/evimedSearchClient";

const api = vi.hoisted(() => ({ collect: vi.fn(), citations: vi.fn(), export: vi.fn(), status: vi.fn(), offer: vi.fn(), request: vi.fn(), download: vi.fn() }));
vi.mock("@/lib/evimedSearchClient", async (original) => ({ ...await original<typeof import("@/lib/evimedSearchClient")>(),
  setEvimedSearchCollection: api.collect, readEvimedSearchCitations: api.citations, exportEvimedSearchRecords: api.export,
  readEvimedFullTextStatus: api.status, readEvimedFullTextOffer: api.offer, requestEvimedFullText: api.request, downloadEvimedFullText: api.download,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const item = { id: "paper-1", title: "A controlled study", actionRef: "opaque-action-one", collected: false };
const available = { status: 2, url: "https://example.org/paper.pdf", canRequest: false, canDownload: true };
const offer = { status: 2, url: "https://example.org/paper.pdf", offerRef: "opaque-offer", filename: "paper.pdf", daily: 0, permanent: 0,
  unlimited: false, kind: "beans" as const, amount: 3 };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function reportDownload(progress: EvimedDownloadProgress) {
  const report = api.download.mock.calls.at(-1)![3] as (value: EvimedDownloadProgress) => void;
  act(() => report(progress));
}
const createObjectURL = URL.createObjectURL;
const revokeObjectURL = URL.revokeObjectURL;
beforeEach(() => {
  Object.values(api).forEach((mock) => mock.mockReset());
  api.collect.mockResolvedValue({ collected: true });
  api.citations.mockResolvedValue({ quotes: [{ label: "GB/T 7714", text: "A controlled study [J]. 2026." }] });
  api.export.mockResolvedValue({ filename: "references.xlsx", contentType: "application/octet-stream", base64: btoa("file content") });
  api.status.mockResolvedValue(available); api.offer.mockResolvedValue(offer);
  api.request.mockResolvedValue({ status: 1, url: null, canRequest: false, canDownload: false });
  api.download.mockResolvedValue({ blob: new Blob(["%PDF-1.7 test"]), filename: "paper.pdf" });
  URL.createObjectURL = vi.fn(() => "blob:test-download"); URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); URL.createObjectURL = createObjectURL; URL.revokeObjectURL = revokeObjectURL;
});

describe("search result actions", () => {
  it("opens export formats from the compact overflow without fetching or downloading on menu open", async () => {
    const user = userEvent.setup();
    render(<EvimedSearchActions category="literature" item={item} />);
    expect(screen.getByRole("button", { name: "收藏" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "引用" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "原文下载" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(screen.getByRole("menuitem", { name: "原文下载" })).toBeInTheDocument();
    expect(screen.getByText("题录导出")).toBeInTheDocument();
    expect(api.status).not.toHaveBeenCalled();
    expect(api.export).not.toHaveBeenCalled();
    await user.click(screen.getByRole("menuitem", { name: "PDF" }));
    await waitFor(() => expect(api.export).toHaveBeenCalledWith("literature", [item.actionRef], 2, expect.any(AbortSignal)));
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
  });

  it("retains labelled direct actions in the reader and does not offer literature exports for drug labels", async () => {
    const user = userEvent.setup();
    const view = render(<EvimedSearchActions category="literature" item={item} compact={false} />);
    expect(screen.getByRole("button", { name: "题录导出" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "原文下载" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "更多操作" })).not.toBeInTheDocument();
    view.rerender(<EvimedSearchActions category="drugs" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(screen.getByRole("menuitem", { name: "原文下载" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "PDF" })).not.toBeInTheDocument();
  });

  it("offers no unsupported trial actions or actions without an admitted reference", () => {
    const pending = vi.fn();
    const view = render(<EvimedSearchActions category="trials" item={item} onCollectionPendingChange={pending} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    view.rerender(<EvimedSearchActions category="literature" item={{ ...item, actionRef: null }} onCollectionPendingChange={pending} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(api.status).not.toHaveBeenCalled(); expect(api.collect).not.toHaveBeenCalled();
    expect(pending).not.toHaveBeenCalled();
  });

  it("commits collection state only after success and prevents duplicate writes", async () => {
    const pending = deferred<{ collected: boolean }>(); api.collect.mockReturnValueOnce(pending.promise);
    const update = vi.fn(); const lifecycle = vi.fn(); const user = userEvent.setup();
    render(<EvimedSearchActions category="literature" item={item} onCollectedChange={update} onCollectionPendingChange={lifecycle} />);
    await user.click(screen.getByRole("button", { name: "收藏" }));
    expect(screen.getByRole("button", { name: "收藏" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "收藏" })).toHaveAttribute("aria-busy", "true");
    await user.click(screen.getByRole("button", { name: "收藏" }));
    expect(api.collect).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(lifecycle.mock.calls).toEqual([[true]]);
    await act(async () => pending.resolve({ collected: true }));
    expect(screen.getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
    expect(api.collect).toHaveBeenCalledWith("literature", item.actionRef, true, expect.any(AbortSignal));
    expect(update).toHaveBeenCalledWith(true);
    expect(lifecycle.mock.calls).toEqual([[true], [false]]);
  });

  it("balances failed and retried writes even when the host lifecycle observer throws", async () => {
    api.collect.mockRejectedValueOnce(new Error("offline"));
    const lifecycle = vi.fn(() => { throw new Error("Host observer failed"); });
    const user = userEvent.setup();
    render(<EvimedSearchActions category="literature" item={item} onCollectionPendingChange={lifecycle} />);
    await user.click(screen.getByRole("button", { name: "收藏" }));
    const failure = await screen.findByRole("dialog", { name: "收藏失败" });
    expect(lifecycle.mock.calls).toEqual([[true], [false]]);
    await user.click(within(failure).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true"));
    expect(api.collect).toHaveBeenCalledTimes(2);
    expect(lifecycle.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it.each(["unmount", "session-change"] as const)("settles the host lifecycle after a pending write is cancelled by %s", async reason => {
    api.collect.mockImplementationOnce((_category, _reference, _collected, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const lifecycle = vi.fn(); const update = vi.fn(); const user = userEvent.setup();
    const view = render(<EvimedSearchActions category="literature" item={item} onCollectionPendingChange={lifecycle} onCollectedChange={update} />);
    await user.click(screen.getByRole("button", { name: "收藏" }));
    const signal = api.collect.mock.calls[0][3] as AbortSignal;
    expect(lifecycle.mock.calls).toEqual([[true]]);
    if (reason === "unmount") view.unmount();
    else act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(lifecycle.mock.calls).toEqual([[true], [false]]));
    expect(api.collect).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
  });

  it("binds the reader's collection lifecycle to its admitted action reference", async () => {
    const lifecycle = vi.fn(); const user = userEvent.setup();
    render(<MemoryRouter><EvimedSearchReader category="literature" detail={{ ...item, subtitle: "", source: "Journal", url: null, doi: null,
      sections: [{ title: "摘要", text: "An existing study." }], metadata: [] }} backTo="/app/collections/literature"
      onSearch={vi.fn()} onCollectedChange={vi.fn()} onCollectionPendingChange={lifecycle} /></MemoryRouter>);
    await user.click(screen.getByRole("button", { name: "收藏" }));
    await waitFor(() => expect(lifecycle.mock.calls).toEqual([[item.actionRef, true], [item.actionRef, false]]));
    expect(api.collect).toHaveBeenCalledWith("literature", item.actionRef, true, expect.any(AbortSignal));
  });

  it("keeps a failed collection unchanged and suppresses a late response for a different item", async () => {
    const user = userEvent.setup(); api.collect.mockRejectedValueOnce(new Error("offline"));
    const update = vi.fn(); const view = render(<EvimedSearchActions category="guidelines" item={item} onCollectedChange={update} />);
    await user.click(screen.getByRole("button", { name: "收藏" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收藏" })).toHaveAttribute("aria-pressed", "false");
    const pending = deferred<{ collected: boolean }>(); api.collect.mockReturnValueOnce(pending.promise);
    await user.click(screen.getByRole("button", { name: "重试" }));
    const signal = api.collect.mock.calls.at(-1)![3] as AbortSignal;
    view.rerender(<EvimedSearchActions category="guidelines" item={{ ...item, id: "second", actionRef: "opaque-two" }} onCollectedChange={update} />);
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve({ collected: true }));
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "收藏" })).toHaveAttribute("aria-pressed", "false");
  });

  it("switches citation format without allowing the old response to replace it and copies plain text", async () => {
    const pending = deferred<{ quotes: { label: string; text: string }[] }>(); api.citations.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "引用" }));
    const firstSignal = api.citations.mock.calls[0][3] as AbortSignal;
    api.citations.mockResolvedValueOnce({ quotes: [{ label: "Bibtex", text: "@article{paper,title={A controlled study}}" }] });
    await user.click(screen.getByRole("button", { name: "引用格式：GB/T 7714" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Bibtex" }));
    expect(firstSignal.aborted).toBe(true);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "引用内容" })).toHaveValue("@article{paper,title={A controlled study}}"));
    await act(async () => pending.resolve({ quotes: [{ label: "Old", text: "stale citation" }] }));
    await user.click(screen.getByRole("button", { name: "复制引用" }));
    expect(copy).toHaveBeenCalledWith("@article{paper,title={A controlled study}}");
    expect(api.citations).toHaveBeenLastCalledWith("literature", [item.actionRef], 5, expect.any(AbortSignal));
  });

  it("retains the citation field and label while initial and format reads replace skeletons with real text", async () => {
    const initial = deferred<{ quotes: { label: string; text: string }[] }>();
    const next = deferred<{ quotes: { label: string; text: string }[] }>();
    api.citations.mockReturnValueOnce(initial.promise).mockReturnValueOnce(next.promise);
    const user = userEvent.setup(); const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "引用" }));
    const dialog = screen.getByRole("dialog", { name: "引用文献" });
    // Upstream buttons retain empty live regions; count only messages a reader can actually hear.
    const announcements = () => within(dialog).queryAllByRole("status").filter(node => node.textContent?.trim());
    const field = within(dialog).getByRole("textbox", { name: "引用内容" });
    const label = within(dialog).getByText("引用内容", { selector: "label" });
    const fieldContainer = field.parentElement;
    const copyButton = within(dialog).getByRole("button", { name: "复制引用" });
    expect(field).toBeDisabled();
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("readonly");
    expect(field).toHaveAttribute("rows", "6");
    expect(field).toHaveAttribute("aria-busy", "true");
    expect(label).toHaveAttribute("for", field.id);
    expect(announcements()).toHaveLength(1);
    expect(announcements()[0]).toHaveTextContent("正在读取引用格式");
    fireEvent.click(copyButton);
    expect(copy).not.toHaveBeenCalled();

    await act(async () => initial.resolve({ quotes: [{ label: "GB/T 7714", text: "Initial citation [J]. 2026." }] }));
    expect(within(dialog).getByRole("textbox", { name: "引用内容" })).toBe(field);
    expect(within(dialog).getByText("引用内容", { selector: "label" })).toBe(label);
    expect(field.parentElement).toBe(fieldContainer);
    expect(field).toBeEnabled();
    expect(field).toHaveValue("Initial citation [J]. 2026.");
    expect(field).not.toHaveAttribute("aria-busy");
    expect(announcements()).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "引用格式：GB/T 7714" }));
    await user.click(screen.getByRole("menuitemradio", { name: "GB/T 7714" }));
    expect(api.citations).toHaveBeenCalledOnce();
    expect(field).toBeEnabled();
    expect(field).toHaveValue("Initial citation [J]. 2026.");

    await user.click(within(dialog).getByRole("button", { name: "引用格式：GB/T 7714" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Bibtex" }));
    expect(within(dialog).getByRole("textbox", { name: "引用内容" })).toBe(field);
    expect(field.parentElement).toBe(fieldContainer);
    expect(field).toBeDisabled();
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("aria-busy", "true");
    expect(announcements()).toHaveLength(1);
    expect(announcements()[0]).toHaveTextContent("正在读取引用格式");
    expect(copyButton).toBeDisabled();
    fireEvent.click(copyButton);
    expect(copy).not.toHaveBeenCalled();
    expect((api.citations.mock.calls[0][3] as AbortSignal).aborted).toBe(true);

    await act(async () => next.resolve({ quotes: [{ label: "Bibtex", text: "@article{new,title={New citation}}" }] }));
    expect(within(dialog).getByRole("textbox", { name: "引用内容" })).toBe(field);
    expect(field).toBeEnabled();
    expect(field).toHaveValue("@article{new,title={New citation}}");
    expect(announcements()).toHaveLength(0);
    await user.click(copyButton);
    expect(copy).toHaveBeenCalledOnce();
    expect(copy).toHaveBeenCalledWith("@article{new,title={New citation}}");
  });

  it("retains the citation field through error, empty and retry recovery without enabling an empty copy", async () => {
    const user = userEvent.setup(); const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "引用" }));
    const field = screen.getByRole("textbox", { name: "引用内容" });
    await waitFor(() => expect(field).toHaveValue("A controlled study [J]. 2026."));
    api.citations.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "引用格式：GB/T 7714" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Bibtex" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("textbox", { name: "引用内容" })).toBe(field);
    expect(field).toBeDisabled();
    expect(field).toHaveValue("");
    expect(screen.getByRole("button", { name: "复制引用" })).toBeDisabled();
    api.citations.mockResolvedValueOnce({ quotes: [] });
    await user.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("暂无可用的引用格式。");
    expect(screen.getByRole("textbox", { name: "引用内容" })).toBe(field);
    expect(field).toBeDisabled();
    expect(field).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "复制引用" }));
    expect(copy).not.toHaveBeenCalled();

    api.citations.mockResolvedValueOnce({ quotes: [{ label: "Bibtex", text: "@article{recovered}" }] });
    await user.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(field).toHaveValue("@article{recovered}"));
    expect(screen.getByRole("textbox", { name: "引用内容" })).toBe(field);
    expect(field).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "复制引用" })).toBeEnabled();
  });

  it("keeps copy errors local and ignores a late clipboard completion after the citation format changes", async () => {
    const copied = deferred<void>();
    const next = deferred<{ quotes: { label: string; text: string }[] }>();
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("clipboard unavailable"))
      .mockReturnValueOnce(copied.promise).mockResolvedValue();
    render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "引用" }));
    const field = screen.getByRole("textbox", { name: "引用内容" });
    await waitFor(() => expect(field).toHaveValue("A controlled study [J]. 2026."));
    const copyButton = screen.getByRole("button", { name: "复制引用" });
    await user.click(copyButton);
    const feedback = await screen.findByRole("alert");
    expect(feedback).toHaveTextContent("复制失败，请选中下方引用内容后手动复制。");
    expect(field).toHaveAttribute("aria-describedby", feedback.id);
    expect(screen.getByRole("textbox", { name: "引用内容" })).toBe(field);
    expect(field).toBeEnabled();
    await user.click(copyButton);
    api.citations.mockReturnValueOnce(next.promise);
    await user.click(screen.getByRole("button", { name: "引用格式：GB/T 7714" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Bibtex" }));
    expect(field).toHaveValue("");
    expect(field).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => copied.resolve());
    expect(screen.queryByRole("button", { name: "已复制" })).toBeNull();
    await act(async () => next.resolve({ quotes: [{ label: "Bibtex", text: "@article{current}" }] }));
    expect(screen.getByRole("textbox", { name: "引用内容" })).toBe(field);
    await user.click(copyButton);
    expect(copy).toHaveBeenLastCalledWith("@article{current}");
    expect(screen.getByRole("button", { name: "已复制" })).toBe(copyButton);
  });

  it("lists all citation formats and keeps Escape and keyboard selection inside the citation dialog", async () => {
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "引用" }));
    const dialog = screen.getByRole("dialog", { name: "引用文献" });
    await within(dialog).findByRole("textbox", { name: "引用内容" });
    const trigger = within(dialog).getByRole("button", { name: "引用格式：GB/T 7714" });
    await user.click(trigger);
    const menu = screen.getByRole("menu", { name: "引用格式" });
    const formats = within(menu).getAllByRole("menuitemradio");
    expect(formats.map(option => option.textContent)).toEqual(["GB/T 7714", "查新格式", "Refworks", "EndNote", "NoteFirst", "Bibtex", "NoteExpress"]);
    expect(formats[0]).toHaveAttribute("aria-checked", "true");
    expect(formats.slice(1).every(option => option.getAttribute("aria-checked") === "false")).toBe(true);
    expect(api.citations).toHaveBeenCalledOnce();
    await waitFor(() => expect(formats[0]).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "引用格式" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "引用文献" })).toBe(dialog);
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(api.citations).toHaveBeenCalledOnce();

    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole("menuitemradio", { name: "GB/T 7714" })).toHaveFocus());
    await user.keyboard("{End}{Enter}");
    await waitFor(() => expect(api.citations).toHaveBeenLastCalledWith("literature", [item.actionRef], 6, expect.any(AbortSignal)));
    expect(screen.queryByRole("menu", { name: "引用格式" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "引用格式：NoteExpress" })).toBe(trigger);
    expect(api.citations).toHaveBeenCalledTimes(2);
  });

  it("downloads only after cost confirmation and retains measured progress through browser handoff", async () => {
    const pending = deferred<{ blob: Blob; filename: string }>(); api.download.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    const dialog = screen.getByRole("dialog", { name: "原文下载" });
    expect(await within(dialog).findByText("免费次数已用完，本次下载消耗 3 灵豆。")).toBeInTheDocument();
    expect(dialog).toHaveFocus();
    expect(api.download).not.toHaveBeenCalled(); expect(api.request).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "确认下载 · 3 灵豆" }));
    expect(api.download).toHaveBeenCalledWith("literature", offer, expect.any(AbortSignal), expect.any(Function));
    expect(within(dialog).getByText("正在连接文件源")).toBeInTheDocument();
    expect(within(dialog).getByRole("progressbar", { name: "文件下载进度" })).not.toHaveAttribute("aria-valuenow");
    expect(within(dialog).getByRole("button", { name: "取消下载" })).toBeEnabled();
    reportDownload({ phase: "receiving", receivedBytes: 25, totalBytes: 100 });
    expect(within(dialog).getByText("正在下载文件")).toBeInTheDocument();
    expect(within(dialog).getByRole("progressbar", { name: "文件下载进度" })).toHaveAttribute("aria-valuenow", "25");
    reportDownload({ phase: "receiving", receivedBytes: 75, totalBytes: 100 });
    expect(within(dialog).getByRole("progressbar", { name: "文件下载进度" })).toHaveAttribute("aria-valuenow", "75");
    reportDownload({ phase: "verifying", receivedBytes: 100, totalBytes: 100 });
    expect(within(dialog).getByText("正在检查文件")).toBeInTheDocument();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    const cancel = within(dialog).getByRole("button", { name: "取消下载" });
    const report = api.download.mock.calls[0][3] as (progress: EvimedDownloadProgress) => void;
    act(() => {
      // Authorization can start before React paints its disabled button.
      report({ phase: "confirming", receivedBytes: 100, totalBytes: 100 });
      fireEvent.click(cancel);
    });
    expect(within(dialog).getByText("正在确认下载")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "取消下载" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "取消下载" }));
    await user.keyboard("{Escape}");
    expect(api.download.mock.calls[0][2].aborted).toBe(false);
    expect(screen.getByRole("dialog", { name: "原文下载" })).toBe(dialog);
    await act(async () => pending.resolve({ blob: new Blob(["%PDF-1.7 test"]), filename: "paper.pdf" }));
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(within(dialog).getByText("已交给浏览器保存")).toBeInTheDocument();
    expect(within(dialog).getByRole("progressbar", { name: "文件下载进度" })).toHaveAttribute("aria-valuenow", "100");
    expect(api.download).toHaveBeenCalledOnce();
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows received bytes without a percentage when the source has no usable total", async () => {
    const pending = deferred<{ blob: Blob; filename: string }>(); api.download.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    await user.click(await screen.findByRole("button", { name: "确认下载 · 3 灵豆" }));
    reportDownload({ phase: "receiving", receivedBytes: 4096 });
    const progress = screen.getByRole("progressbar", { name: "文件下载进度" });
    expect(progress).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByText(/4(?:\.0)?\s*KB/)).toBeInTheDocument();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "取消下载" }));
    await act(async () => pending.reject(new DOMException("Aborted", "AbortError")));
    expect(screen.getByText("已取消下载。")).toBeInTheDocument();
  });

  it("cancels before authorization and ignores late progress and file responses", async () => {
    const pending = deferred<{ blob: Blob; filename: string }>(); api.download.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    await user.click(await screen.findByRole("button", { name: "确认下载 · 3 灵豆" }));
    const signal = api.download.mock.calls[0][2] as AbortSignal;
    reportDownload({ phase: "verifying", receivedBytes: 100, totalBytes: 100 });
    await user.click(screen.getByRole("button", { name: "取消下载" }));
    expect(signal.aborted).toBe(true);
    expect(screen.getByText("已取消下载。")).toBeInTheDocument();
    reportDownload({ phase: "confirming", receivedBytes: 100, totalBytes: 100 });
    await act(async () => pending.resolve({ blob: new Blob(["%PDF-1.7 late"]), filename: "late.pdf" }));
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(screen.queryByText("已交给浏览器保存")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认下载 · 3 灵豆" })).toBeEnabled();
    expect(api.offer).toHaveBeenCalledOnce();
    expect(api.download).toHaveBeenCalledOnce();
  });

  it("ignores a transfer callback and file completion after its account session changes", async () => {
    const pending = deferred<{ blob: Blob; filename: string }>(); api.download.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    await user.click(await screen.findByRole("button", { name: "确认下载 · 3 灵豆" }));
    const signal = api.download.mock.calls[0][2] as AbortSignal;
    act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
    expect(signal.aborted).toBe(true);
    reportDownload({ phase: "receiving", receivedBytes: 50, totalBytes: 100 });
    await act(async () => pending.resolve({ blob: new Blob(["%PDF-1.7 late"]), filename: "late.pdf" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  });

  it("requires a new offer and another confirmation after a failed download authorization", async () => {
    api.download.mockRejectedValueOnce(new Error("cost changed"));
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    await user.click(await screen.findByRole("button", { name: "确认下载 · 3 灵豆" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "确认下载 · 3 灵豆" })).not.toBeInTheDocument();
    expect(api.download).toHaveBeenCalledTimes(1);
    api.offer.mockResolvedValueOnce({ ...offer, amount: 4 });
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "确认下载 · 4 灵豆" })).toBeInTheDocument();
    expect(api.download).toHaveBeenCalledTimes(1);
  });

  it("identifies a file-source read failure and requires a fresh offer before retrying", async () => {
    api.download.mockRejectedValueOnce(new WebApiError("file unavailable", { status: 502, code: "evimed_search_file_read_failed" }));
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    await user.click(await screen.findByRole("button", { name: "确认下载 · 3 灵豆" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法从文件源读取原文，请稍后重试。");
    expect(screen.queryByRole("button", { name: "确认下载 · 3 灵豆" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "确认下载 · 3 灵豆" })).toBeInTheDocument();
    expect(api.download).toHaveBeenCalledOnce();
  });

  it("cancels an unfinished offer when its dialog closes without authorizing a download", async () => {
    const pending = deferred<typeof offer>(); api.offer.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    await waitFor(() => expect(api.offer).toHaveBeenCalledOnce());
    const signal = api.offer.mock.calls[0][2] as AbortSignal;
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(offer));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.download).not.toHaveBeenCalled(); expect(api.request).not.toHaveBeenCalled();
  });

  it("requests an unavailable original only when the reader chooses to obtain it", async () => {
    api.status.mockResolvedValue({ status: 0, url: null, canRequest: true, canDownload: false });
    const user = userEvent.setup(); render(<EvimedSearchActions category="drugs" item={item} />);
    expect(screen.queryByRole("button", { name: "引用" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    expect(await screen.findByRole("button", { name: "获取原文" })).toBeInTheDocument();
    expect(api.request).not.toHaveBeenCalled(); expect(api.offer).not.toHaveBeenCalled();
    api.status.mockResolvedValueOnce({ status: 1, url: null, canRequest: false, canDownload: false });
    await user.click(screen.getByRole("button", { name: "获取原文" }));
    expect(await screen.findByText("原文正在获取中。")).toBeInTheDocument();
    expect(api.request).toHaveBeenCalledOnce(); expect(api.download).not.toHaveBeenCalled();
  });

  it("exports the selected literature once and never offers batch actions for other categories", async () => {
    const clear = vi.fn(); const user = userEvent.setup();
    const view = render(<EvimedSearchBatchActions category="literature" items={[item, item, { ...item, id: "two", actionRef: "opaque-two" }]} onClear={clear} />);
    await user.click(screen.getByRole("button", { name: "导出已选 2 篇" }));
    await user.click(screen.getByRole("menuitem", { name: "Excel" }));
    await waitFor(() => expect(api.export).toHaveBeenCalledWith("literature", [item.actionRef, "opaque-two"], 1, expect.any(AbortSignal)));
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "完成" }));
    await user.click(screen.getByRole("button", { name: "清空选择" })); expect(clear).toHaveBeenCalledOnce();
    view.rerender(<EvimedSearchBatchActions category="guidelines" items={[item]} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows an unbounded export preparation and retains successful browser handoff until dismissed", async () => {
    const pending = deferred<{ filename: string; contentType: string; base64: string }>(); api.export.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "Excel" }));
    const dialog = screen.getByRole("dialog", { name: "题录下载" });
    expect(dialog).toHaveFocus();
    expect(within(dialog).getByText("正在生成题录")).toBeInTheDocument();
    expect(within(dialog).getByRole("progressbar", { name: "文件下载进度" })).not.toHaveAttribute("aria-valuenow");
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ filename: "references.xlsx", contentType: "application/octet-stream", base64: btoa("file content") }));
    expect(within(dialog).getByText("已交给浏览器保存")).toBeInTheDocument();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(api.export).toHaveBeenCalledOnce();
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("cancels export preparation without saving a late response", async () => {
    const pending = deferred<{ filename: string; contentType: string; base64: string }>(); api.export.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "PDF" }));
    const signal = api.export.mock.calls[0][3] as AbortSignal;
    await user.click(screen.getByRole("button", { name: "取消下载" }));
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve({ filename: "references.pdf", contentType: "application/pdf", base64: btoa("late export") }));
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(screen.queryByText("已交给浏览器保存")).not.toBeInTheDocument();
    expect(api.export).toHaveBeenCalledOnce();
  });

  it("keeps a completed export successful when the old cancel control is pressed before its next paint", async () => {
    const pending = deferred<{ filename: string; contentType: string; base64: string }>(); api.export.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "Excel" }));
    const cancel = screen.getByRole("button", { name: "取消下载" });
    await act(async () => {
      pending.resolve({ filename: "references.xlsx", contentType: "application/octet-stream", base64: btoa("file content") });
      // Complete the transfer before React replaces the still-clickable cancel control.
      await Promise.resolve();
      expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
      expect(cancel).toHaveTextContent("取消下载");
      fireEvent.click(cancel);
    });
    expect(screen.getByText("已交给浏览器保存")).toBeInTheDocument();
    expect(screen.queryByText("已取消下载。")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "完成" })).toBeInTheDocument();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(api.export).toHaveBeenCalledOnce();
  });

  it("retries a failed export only when requested and keeps the chosen format", async () => {
    api.export.mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "XML" }));
    const dialog = await screen.findByRole("dialog", { name: "题录导出失败" });
    expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    expect(api.export).toHaveBeenCalledOnce();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce());
    expect(api.export).toHaveBeenCalledTimes(2);
    expect(api.export).toHaveBeenLastCalledWith("literature", [item.actionRef], 3, expect.any(AbortSignal));
    expect(screen.getByRole("dialog", { name: "题录下载" })).toHaveTextContent("已交给浏览器保存");
  });

  it("shows reauthentication instead of retrying a refused account action", async () => {
    api.collect.mockRejectedValueOnce(new WebApiError("Expired", { status: 401, code: "evimed_search_credential_expired" }));
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "收藏" }));
    expect(await screen.findByRole("link", { name: "重新登录" })).toHaveAttribute("href", expect.stringContaining("/login?reauth=evimed"));
    expect(api.collect).toHaveBeenCalledOnce();
  });

  it("keeps batch export recovery outside the toolbar and restores the trigger on dismissal", async () => {
    api.export.mockRejectedValueOnce(new WebApiError("Expired", { status: 401, code: "evimed_search_credential_expired" }));
    const user = userEvent.setup();
    const view = render(<EvimedSearchBatchActions category="literature" items={[item]} />);
    const trigger = screen.getByRole("button", { name: "导出已选 1 篇" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Excel" }));
    const dialog = await screen.findByRole("dialog", { name: "题录导出失败" });
    expect(view.container).not.toContainElement(dialog);
    expect(within(dialog).getByRole("link", { name: "重新登录" })).toBeInTheDocument();
    await user.click(within(dialog).getAllByRole("button", { name: "关闭" })[0]);
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "导出已选 1 篇" })).toBe(trigger);
  });

  it.each(["local", "other-tab"])("closes actions and cancels outstanding reads on a %s account change", async (source) => {
    const pending = deferred<typeof offer>(); api.offer.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "原文下载" }));
    await waitFor(() => expect(api.offer).toHaveBeenCalledOnce());
    const signal = api.offer.mock.calls[0][2] as AbortSignal;
    act(() => window.dispatchEvent(source === "local" ? new Event(WEB_SESSION_ENDED_EVENT)
      : new StorageEvent("storage", { key: WEB_SESSION_SYNC_STORAGE_KEY, newValue: "changed" })));
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(offer));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "原文下载" })).not.toBeInTheDocument();
    expect(api.download).not.toHaveBeenCalled();
  });

  it("refreshes the search instead of replaying an expired action reference", async () => {
    api.collect.mockRejectedValueOnce(new WebApiError("Expired", { status: 403, code: "evimed_search_reference_invalid" }));
    const refresh = vi.fn(); const user = userEvent.setup(); render(<EvimedSearchActions category="literature" item={item} onRefresh={refresh} />);
    await user.click(screen.getByRole("button", { name: "收藏" }));
    await user.click(await screen.findByRole("button", { name: "重新检索" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(api.collect).toHaveBeenCalledOnce();
  });

  it.each(["collection", "citation", "export", "fulltext", "batch-export"] as const)("uses the collection recovery action for an expired %s reference", async action => {
    const endpoint = action === "collection" ? api.collect : action === "citation" ? api.citations : action === "fulltext" ? api.offer : api.export;
    endpoint.mockRejectedValueOnce(new WebApiError("Expired", { status: 403, code: "evimed_search_reference_invalid" }));
    const refresh = vi.fn(); const user = userEvent.setup();
    render(action === "batch-export"
      ? <EvimedSearchBatchActions category="literature" items={[item]} onRefresh={refresh} refreshLabel="刷新收藏" />
      : <EvimedSearchActions category="literature" item={item} onRefresh={refresh} refreshLabel="刷新收藏" />);
    if (action === "collection") await user.click(screen.getByRole("button", { name: "收藏" }));
    else if (action === "citation") await user.click(screen.getByRole("button", { name: "引用" }));
    else {
      await user.click(screen.getByRole("button", { name: action === "batch-export" ? "导出已选 1 篇" : "更多操作" }));
      await user.click(screen.getByRole("menuitem", { name: action === "fulltext" ? "原文下载" : "Excel" }));
    }
    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: "刷新收藏" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(endpoint).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "重新检索" })).not.toBeInTheDocument();
  });
});
