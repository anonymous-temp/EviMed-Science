import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { EvidenceZoneAccess, EvidenceZoneLinkDialog } from "./EvidenceZoneAssociation";

const calls = vi.hoisted(() => ({ me: vi.fn(), request: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/apiClient", async original => ({ ...await original<typeof import("@/lib/apiClient")>(), fetchWebMe: calls.me }));
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: calls.request }));
vi.mock("@/lib/evidenceZoneLinkClient", () => ({ setEvidenceZoneLink: calls.save, removeEvidenceZoneLink: calls.remove }));
const link = { zoneId: "native", zoneTitle: "主题甲", topicId: "external", topicTitle: "原专区乙", updatedAt: "2026-11-04T00:00:00Z" };
beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  vi.resetAllMocks();
  calls.me.mockResolvedValue({ features: { evimedSearch: true } });
  calls.request.mockResolvedValue([{ id: "external", title: "原专区乙", description: "保留来源内容" }]);
  calls.save.mockResolvedValue({ link }); calls.remove.mockResolvedValue({ link: null });
});
afterEach(cleanup);
function open(existing = false) {
  const onChanged = vi.fn(), onClose = vi.fn();
  const rendered = render(<MemoryRouter initialEntries={["/app/frontier/zones/native?tab=cards"]}><EvidenceZoneLinkDialog zoneId="native" zoneTitle="主题甲" link={existing ? link : null} onChanged={onChanged} onClose={onClose} /></MemoryRouter>);
  return { ...rendered, onChanged, onClose };
}

it("requires an explicit selection and confirmation, showing both identities before saving", async () => {
  const { onChanged } = open();
  expect(screen.getByRole("button", { name: "确认关联" })).toBeDisabled();
  await userEvent.click(await screen.findByRole("radio", { name: "原专区乙" }));
  expect(calls.save).not.toHaveBeenCalled();
  expect(screen.getByText("主题甲 → 原专区乙")).toBeInTheDocument();
  expect(screen.getByText("关联仅对当前账号生效，关注状态分别保留。")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "确认关联" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(link));
  expect(calls.save).toHaveBeenCalledWith("native", "external", expect.any(AbortSignal));
  expect(calls.request.mock.calls.some(([operation]) => operation === "follow" || operation === "unfollow")).toBe(false);
});

it("searches the original service and keeps the selected target after a failed save", async () => {
  calls.save.mockRejectedValue(new Error("Conflict"));
  const { onChanged } = open();
  await userEvent.type(await screen.findByRole("textbox", { name: "查找原专区" }), "临床");
  await userEvent.click(screen.getByRole("button", { name: "查找" }));
  await waitFor(() => expect(calls.request).toHaveBeenCalledWith("search", { title: "临床" }, expect.any(AbortSignal)));
  await userEvent.click(await screen.findByRole("radio", { name: "原专区乙" }));
  await userEvent.click(screen.getByRole("button", { name: "确认关联" }));
  expect(await screen.findByText("关联没有保存，请重试。")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "原专区乙" })).toBeChecked();
  expect(onChanged).not.toHaveBeenCalled();
});

it("can detach an existing mapping even while the external service is unauthorized", async () => {
  calls.me.mockResolvedValue({ features: { evimedSearch: false } });
  const { onChanged } = open(true);
  expect(await screen.findByRole("link", { name: "前往登录" })).toHaveAttribute("href", "/login?reauth=evimed&next=%2Fapp%2Ffrontier%2Fzones%2Fnative%3Ftab%3Dcards");
  expect(calls.request).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "解除关联" }));
  expect(calls.remove).not.toHaveBeenCalled();
  const confirmation = screen.getByRole("alertdialog", { name: "解除证据关联？" });
  await userEvent.click(within(confirmation).getByRole("button", { name: "解除关联" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(null));
});

it("does not adopt a late write after the dialog is unmounted", async () => {
  let resolve!: (result: { link: typeof link }) => void;
  calls.save.mockReturnValue(new Promise(done => { resolve = done; }));
  const { onChanged, unmount } = open();
  await userEvent.click(await screen.findByRole("radio", { name: "原专区乙" }));
  await userEvent.click(screen.getByRole("button", { name: "确认关联" }));
  unmount();
  await act(async () => resolve({ link }));
  expect(onChanged).not.toHaveBeenCalled();
});

it("does not confuse access failure with an empty library and lets the reader retry", async () => {
  calls.me.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ features: { evimedSearch: true } });
  render(<MemoryRouter><EvidenceZoneAccess><div>授权后显示</div></EvidenceZoneAccess></MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: "重新加载" }));
  expect(await screen.findByText("授权后显示")).toBeInTheDocument();
});

it("keeps the caller's pending content until access is confirmed", async () => {
  let resolve!: (value: { features: { evimedSearch: boolean } }) => void;
  calls.me.mockReturnValue(new Promise(done => { resolve = done; }));
  render(<MemoryRouter><EvidenceZoneAccess pending={<div role="status" aria-label="正在加载关联概览" />}><div>授权后显示</div></EvidenceZoneAccess></MemoryRouter>);
  expect(screen.getByRole("status", { name: "正在加载关联概览" })).toBeInTheDocument();
  expect(screen.queryByText("授权后显示")).not.toBeInTheDocument();
  await act(async () => resolve({ features: { evimedSearch: true } }));
  expect(await screen.findByText("授权后显示")).toBeInTheDocument();
  expect(screen.queryByRole("status", { name: "正在加载关联概览" })).not.toBeInTheDocument();
});
