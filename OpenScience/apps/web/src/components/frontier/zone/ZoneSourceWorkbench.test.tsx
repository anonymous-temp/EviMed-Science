import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invalidateEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { frontierItem } from "@/components/frontier/__fixtures__/frontierItems";
import { ZoneSourceWorkbench } from "./ZoneSourceWorkbench";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { WebApiError } from "@/lib/apiClient";
import { useToastStore } from "@/lib/toast";
const api = vi.hoisted(() => ({ fetchZoneItems: vi.fn(), starFrontierItem: vi.fn(), unstarFrontierItem: vi.fn() }));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...(await original<typeof import("@/lib/evidenceTopicClient")>()), fetchZoneItems: api.fetchZoneItems }));
vi.mock("@/lib/frontierClient", async original => ({ ...(await original<typeof import("@/lib/frontierClient")>()), starFrontierItem: api.starFrontierItem, unstarFrontierItem: api.unstarFrontierItem }));
const item = frontierItem({ id: "source-1", title: "Actual policy source" });
const page = { items: [item], total: 2, nextCursor: "page-2", roleCounts: { policy: 2 } };
beforeEach(() => { vi.clearAllMocks(); invalidateEvidenceZoneData("native-zones"); api.fetchZoneItems.mockResolvedValue(page); api.starFrontierItem.mockResolvedValue({}); });
afterEach(cleanup);
function mount() {
  const props = { zoneId: "zone-1", role: "policy" as const, from: { to: "/zone", label: "Topic" } };
  render(<MemoryRouter><ZoneSourceWorkbench {...props} /></MemoryRouter>);
}
it("submits bounded keyword queries and resets pagination when filters change", async () => {
  mount(); await screen.findByText("Actual policy source");
  await userEvent.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() => expect(api.fetchZoneItems).toHaveBeenLastCalledWith("zone-1", expect.objectContaining({ cursor: "page-2", role: "policy" })));
  await userEvent.type(screen.getByRole("textbox"), "payment");
  expect(api.fetchZoneItems).toHaveBeenCalledTimes(2);
  await userEvent.click(screen.getByRole("button", { name: "检索" }));
  await waitFor(() => expect(api.fetchZoneItems).toHaveBeenLastCalledWith("zone-1", expect.objectContaining({ cursor: undefined, q: "payment" })));
  await userEvent.click(screen.getByRole("button", { name: "近 30 天收录" }));
  await waitFor(() => expect(api.fetchZoneItems).toHaveBeenLastCalledWith("zone-1", expect.objectContaining({ window: "30d", role: "policy", q: "payment" })));
});
// UX-frontier-star-one-behaviour: the star fills at once, as on the feed, and empties again with the reason when refused.
it("saves the actual source and does not claim success after a refused mutation", async () => {
  mount(); await screen.findByText("Actual policy source");
  api.starFrontierItem.mockRejectedValueOnce(new WebApiError("refused", { status: 403, code: "frontier_not_enabled" }));
  await userEvent.click(screen.getByRole("button", { name: "收藏" }));
  await waitFor(() => expect(useToastStore.getState().toasts.some(toast => toast.tone === "error")).toBe(true));
  expect(screen.getByRole("button", { name: "收藏" })).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(screen.getByRole("button", { name: "收藏" }));
  expect(await screen.findByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
  expect(api.starFrontierItem).toHaveBeenLastCalledWith("source-1");
});
it("preserves a read failure as retryable instead of displaying a false empty result", async () => {
  api.fetchZoneItems.mockRejectedValueOnce(new Error("offline")); mount();
  await screen.findByText("资料暂时无法读取，请重试。");
  expect(screen.queryByText("当前条件下没有收录资料")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /重试/ }));
  await screen.findByText("Actual policy source");
});

it("clears locally saved membership and search drafts when the account changes", async () => {
  mount(); await screen.findByText("Actual policy source");
  await userEvent.type(screen.getByRole("textbox"), "private draft");
  await userEvent.click(screen.getByRole("button", { name: "收藏" }));
  await screen.findByRole("button", { name: "已收藏" });
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  expect(await screen.findByRole("button", { name: "收藏" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it("ignores a late previous-account save without releasing the new account's pending save", async () => {
  let resolveOld!: (value: unknown) => void;
  let resolveNew!: (value: unknown) => void;
  api.starFrontierItem.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockReturnValueOnce(new Promise(resolve => { resolveNew = resolve; }));
  mount(); await screen.findByText("Actual policy source");
  await userEvent.click(screen.getByRole("button", { name: "收藏" }));
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  const current = await screen.findByRole("button", { name: "收藏" });
  await userEvent.click(current);
  expect(screen.getByRole("button", { name: "已收藏" })).toBeDisabled();
  await act(async () => { resolveOld({}); });
  expect(screen.getByRole("button", { name: "已收藏" })).toBeDisabled();
  await act(async () => { resolveNew({}); });
  expect(await screen.findByRole("button", { name: "已收藏" })).toBeEnabled();
});

it("does not carry save errors or filters into another zone when an old save rejects", async () => {
  let rejectOld!: (error: Error) => void;
  api.starFrontierItem.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOld = reject; }));
  const props = { role: "policy" as const, from: { to: "/zone", label: "Topic" } };
  const mounted = render(<MemoryRouter><ZoneSourceWorkbench zoneId="old-zone" {...props} /></MemoryRouter>);
  await screen.findByText("Actual policy source");
  await userEvent.type(screen.getByRole("textbox"), "old zone draft");
  await userEvent.click(screen.getByRole("button", { name: "收藏" }));
  mounted.rerender(<MemoryRouter><ZoneSourceWorkbench zoneId="new-zone" {...props} /></MemoryRouter>);
  await screen.findByRole("button", { name: "收藏" });
  await act(async () => { rejectOld(new Error("old owner failed")); });
  expect(screen.queryByText("收藏未成功，请重试。")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(screen.getByRole("button", { name: "收藏" })).toBeEnabled();
});
