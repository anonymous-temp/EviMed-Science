import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import { CapsuleSharePanel, recipientsOf } from "./CapsuleSharePanel";

const client = vi.hoisted(() => ({
  createShareLink: vi.fn(), deliverCapsule: vi.fn(), listSentDeliveries: vi.fn(), listShareLinks: vi.fn(), revokeShareLink: vi.fn(),
}));
vi.mock("@/lib/capsuleShareClient", () => client);
vi.mock("@/lib/productClient", () => ({ productErrorMessage: (error: { message?: string }) => error?.message ?? "操作未完成，请重试。" }));

describe("分享给平台里的人", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.listSentDeliveries.mockResolvedValue([]);
    client.listShareLinks.mockResolvedValue([]);
  });
  afterEach(cleanup);

  it("reads names separated by commas or lines, each once, never more than thirty-two", () => {
    expect(recipientsOf("Alice Reader, Bob，Alice Reader\n\ncarol、dave")).toEqual(["Alice Reader", "Bob", "carol", "dave"]);
    expect(recipientsOf(Array.from({ length: 40 }, (_, index) => `u${index}`).join(","))).toHaveLength(32);
    expect(recipientsOf("  ,  ")).toEqual([]);
  });

  it("sends to the names typed and says how many arrived — the same words whatever kept the others", async () => {
    client.deliverCapsule.mockResolvedValue({ delivered: 1, notDelivered: 2, snapshot: null });
    render(<CapsuleSharePanel capsuleId="cap-1" />);
    const send = screen.getByRole("button", { name: "发送" });
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "Alice Reader, nobody, 另一个人");
    await userEvent.click(send);
    await waitFor(() => expect(client.deliverCapsule).toHaveBeenCalledWith("cap-1", { requestId: expect.any(String), recipients: ["Alice Reader", "nobody", "另一个人"] }));
    expect(await screen.findByText("已发给 1 位；其余 2 位没有送达（名字没有对上，或对方不能接收）。")).toBeInTheDocument();
  });

  it("signs a delivery and a link with the card it is given — the sender's 署名 — and sends nothing extra without one", async () => {
    client.deliverCapsule.mockResolvedValue({ delivered: 1, notDelivered: 0, snapshot: null });
    client.createShareLink.mockResolvedValue({ token: "t".repeat(32), path: `/app/memory/shared/${"t".repeat(32)}`, link: {}, snapshot: {} });
    const { rerender } = render(<CapsuleSharePanel capsuleId="cap-1" card={{ author: "心内科 王医生" }} />);
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "Alice Reader");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(client.deliverCapsule).toHaveBeenCalledWith("cap-1", { requestId: expect.any(String), recipients: ["Alice Reader"], card: { author: "心内科 王医生" } }));
    await userEvent.click(screen.getByRole("button", { name: "创建分享链接" }));
    await waitFor(() => expect(client.createShareLink).toHaveBeenCalledWith("cap-1", { card: { author: "心内科 王医生" } }));
    // The signature is the dialog's to change between shares: the next one is made with whatever it holds then.
    rerender(<CapsuleSharePanel capsuleId="cap-1" card={undefined} />);
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "Bob Reader");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(client.deliverCapsule).toHaveBeenLastCalledWith("cap-1", { requestId: expect.any(String), recipients: ["Bob Reader"] }));
    await userEvent.click(screen.getByRole("button", { name: "创建分享链接" }));
    await waitFor(() => expect(client.createShareLink).toHaveBeenLastCalledWith("cap-1"));
  });

  it("says nothing arrived without saying why, and shows what an unsuccessful send said", async () => {
    client.deliverCapsule.mockResolvedValueOnce({ delivered: 0, notDelivered: 1, snapshot: null });
    render(<CapsuleSharePanel capsuleId="cap-1" />);
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "ghost");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText("没有送达任何人：名字没有对上，或对方现在不能接收。")).toBeInTheDocument();
    client.deliverCapsule.mockRejectedValueOnce(new WebApiError("还没有可以分享的内容。", { status: 409, code: "capsule_export_empty" }));
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "alice");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("还没有可以分享的内容。");
  });

  it("lists what became of each delivery, per recipient, in words", async () => {
    client.listSentDeliveries.mockResolvedValue([
      { id: "d1", state: "imported", createdAt: "2026-10-05T01:00:00Z", recipient: { name: "Alice Reader" } },
      { id: "d2", state: "declined", createdAt: "2026-10-05T01:00:00Z", recipient: { name: "Bob Reader" } },
      { id: "d3", state: "taken_down", createdAt: "2026-10-05T01:00:00Z", recipient: { name: "Carol Reader" } },
    ]);
    render(<CapsuleSharePanel capsuleId="cap-1" />);
    await userEvent.click(await screen.findByText("发出的分享 3 条"));
    expect(screen.getByText(/已收下/)).toBeInTheDocument();
    expect(screen.getByText(/已拒收/)).toBeInTheDocument();
    expect(screen.getByText(/已下架/)).toBeInTheDocument();
  });

  it("shows a new link once, lists links with their uses and expiry, and revokes one after asking", async () => {
    client.createShareLink.mockResolvedValue({ token: "t".repeat(32), path: `/app/memory/shared/${"t".repeat(32)}`, link: {}, snapshot: {} });
    client.listShareLinks.mockResolvedValue([
      { id: "l1", state: "active", uses: 2, maxUses: 20, importedCount: 1, expiresAt: "2026-11-04T00:00:00Z", createdAt: "2026-10-05T00:00:00Z", revokedAt: null },
      { id: "l2", state: "expired", uses: 5, maxUses: 20, importedCount: 0, expiresAt: "2026-09-01T00:00:00Z", createdAt: "2026-08-01T00:00:00Z", revokedAt: null },
    ]);
    client.revokeShareLink.mockResolvedValue({});
    render(<CapsuleSharePanel capsuleId="cap-1" />);
    await userEvent.click(screen.getByRole("button", { name: "创建分享链接" }));
    expect(await screen.findByText(new RegExp(`/app/memory/shared/${"t".repeat(32)}$`))).toBeInTheDocument();
    expect(screen.getByText("链接只显示这一次，请现在复制：")).toBeInTheDocument();
    await userEvent.click(await screen.findByText("分享链接 2 个"));
    expect(screen.getByText(/有效 · 已用 2 \/ 20 次 · 已收下 1 人/)).toBeInTheDocument();
    expect(screen.getByText(/已过期 · 已用 5 \/ 20 次/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "撤回" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "撤回" }));
    expect(client.revokeShareLink).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "撤回链接" }));
    await waitFor(() => expect(client.revokeShareLink).toHaveBeenCalledWith("cap-1", "l1"));
  });

  it("hands over what the sender unticked, to a delivery and to a link, and sends nothing extra when nothing was", async () => {
    client.deliverCapsule.mockResolvedValue({ delivered: 1, notDelivered: 0, snapshot: null });
    client.createShareLink.mockResolvedValue({ token: "t".repeat(32), path: `/app/memory/shared/${"t".repeat(32)}`, link: {}, snapshot: {} });
    const { rerender } = render(<CapsuleSharePanel capsuleId="cap-1" excludeEntryIds={["fact:one"]} />);
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "Alice Reader");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(client.deliverCapsule).toHaveBeenCalledWith("cap-1", { requestId: expect.any(String), recipients: ["Alice Reader"], excludeEntryIds: ["fact:one"] }));
    await userEvent.click(screen.getByRole("button", { name: "创建分享链接" }));
    await waitFor(() => expect(client.createShareLink).toHaveBeenCalledWith("cap-1", { excludeEntryIds: ["fact:one"] }));
    rerender(<CapsuleSharePanel capsuleId="cap-1" excludeEntryIds={[]} />);
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "Bob Reader");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(client.deliverCapsule).toHaveBeenLastCalledWith("cap-1", { requestId: expect.any(String), recipients: ["Bob Reader"] }));
  });

  it("is not where the method pack is: that is no share between accounts, and works with sharing off", () => {
    render(<CapsuleSharePanel capsuleId="cap-1" />);
    expect(screen.queryByRole("button", { name: "导出做法" })).not.toBeInTheDocument();
  });

  // UX-share-lists-read-state: a failed read of the sent shares or the live links says so with a retry; it is never drawn as none.
  it("says a list it could not read, with its retry, and draws nothing only for a list read as empty", async () => {
    client.listSentDeliveries.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue([
      { id: "d1", state: "imported", createdAt: "2026-10-05T01:00:00Z", recipient: { name: "Alice Reader" } },
    ]);
    client.listShareLinks.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<CapsuleSharePanel capsuleId="cap-1" />);
    expect(await screen.findByText("暂时读不到发出的分享。")).toBeInTheDocument();
    expect(screen.getByText("暂时读不到分享链接。")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "重试" })[0]);
    expect(await screen.findByText("发出的分享 1 条")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "重试" })[0]);
    await waitFor(() => expect(screen.queryByText("暂时读不到分享链接。")).not.toBeInTheDocument());
    expect(screen.queryByText(/分享链接 \d+ 个/)).not.toBeInTheDocument();
  });

  // UX-capsule-send-request-id: a second press after an answer that never came is the same send, with the same request id; a new
  // recipient list is a new send.
  it("sends the same request id again after an unknown outcome, and a new one for a new intent", async () => {
    client.deliverCapsule.mockRejectedValueOnce(new WebApiError("request_timeout", { status: 0, code: "request_timeout" }))
      .mockResolvedValue({ delivered: 1, notDelivered: 0, snapshot: null });
    render(<CapsuleSharePanel capsuleId="cap-1" />);
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "Alice");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText("没有收到发送的结果；再按「发送」只会发出一次。")).toBeInTheDocument();
    expect(screen.getByLabelText("发给平台内的账号")).toHaveValue("Alice");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    await screen.findByText("已发给 1 位。");
    const [first, second] = client.deliverCapsule.mock.calls.map((call) => call[1].requestId);
    expect(first).toMatch(/^req_/);
    expect(second).toBe(first);
    await userEvent.type(screen.getByLabelText("发给平台内的账号"), "Bob");
    await userEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(client.deliverCapsule).toHaveBeenCalledTimes(3));
    expect(client.deliverCapsule.mock.calls[2][1].requestId).not.toBe(first);
  });

  it("does nothing without a capsule", () => {
    render(<CapsuleSharePanel capsuleId={null} />);
    expect(screen.getByRole("button", { name: "创建分享链接" })).toBeDisabled();
    expect(client.listSentDeliveries).not.toHaveBeenCalled();
  });
});


it("delivery and link use the preview's exact scopes and private digests and reset consent only on success", async () => {
  client.listSentDeliveries.mockResolvedValue([]); client.listShareLinks.mockResolvedValue([]);
  client.deliverCapsule.mockResolvedValue({delivered:1,notDelivered:0,snapshot:null});
  client.createShareLink.mockResolvedValue({path:"/app/memory/shared/test",link:{},snapshot:{}});
  const includePrivateEntries=[{id:"native:nm_aaaaaaaaaaaaaaaaaaaaaaaa",sha256:"a".repeat(64)}];
  const scopes=["workstyle","+knowledge"]; const onShared=vi.fn();
  render(<CapsuleSharePanel capsuleId="cap-1" scopes={scopes} includePrivateEntries={includePrivateEntries} onShared={onShared}/>);
  await userEvent.type(screen.getByLabelText("发给平台内的账号"),"Alice");
  await userEvent.click(screen.getByRole("button",{name:"发送"}));
  await waitFor(()=>expect(client.deliverCapsule).toHaveBeenCalledWith("cap-1",{requestId: expect.any(String), recipients:["Alice"],scopes,includePrivateEntries}));
  expect(onShared).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button",{name:"创建分享链接"}));
  await waitFor(()=>expect(client.createShareLink).toHaveBeenCalledWith("cap-1",{scopes,includePrivateEntries}));
  expect(onShared).toHaveBeenCalledTimes(2);
});
