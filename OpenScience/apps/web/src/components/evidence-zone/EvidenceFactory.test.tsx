import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useSearchParams } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { EvidenceFactory, type EvidenceFactoryProps } from "./EvidenceFactory";
import { UnifiedEvidenceFactory } from "./UnifiedEvidenceFactory";
import { PageShell } from "@/components/layout/PageShell";
import { WebApiError } from "@/lib/apiClient";
import { WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: request }));
const review = (overrides: Record<string, unknown> = {}) => ({ infoId: "review-1", evidenceId: "evidence-info-1", reviewUserId: "reviewer-1", reviewRef: "proof-1", name: "Pending card", topicId: "topic-1", topicName: "Cardiology", createBy: "A researcher", createTime: "2026-11-04T02:00:00Z", ...overrides });
const detail = () => ({ id: "internal-card-id", name: "Complete evidence title", summary: "The complete evidence summary", coreConclusion: [{ content: "The core conclusion." }], reference: [{ title: "Original reference", url: "https://example.org/paper" }] });
let queue: Record<string, unknown>[];
const defaultRequest = async (operation: string) => {
  if (operation === "create-permission") return 1;
  if (operation === "pending-review") return { list: queue, total: queue.length, pages: 1 };
  if (operation === "knowledge-detail") return detail();
  if (operation === "comments") return [];
  return {};
};
beforeEach(() => { queue = [review(), review({ infoId: "review-2", evidenceId: "evidence-info-2", name: "Another pending card" })]; request.mockReset().mockImplementation(defaultRequest); });
function mount(props: EvidenceFactoryProps = {}) { return render(<MemoryRouter initialEntries={["/app/frontier?view=zones&scope=factory"]}><EvidenceFactory {...props} /></MemoryRouter>); }
async function openCard(name = "Pending card") { await userEvent.click(await screen.findByRole("button", { name })); await screen.findByText("The complete evidence summary"); }
async function openRegeneration() { await openCard(); await userEvent.click(screen.getByRole("button", { name: "重新生成" })); return screen.getByRole("dialog", { name: "填写改进建议" }); }

it("checks the actual review permission before reading the queue and distinguishes denial from empty", async () => {
  request.mockResolvedValue(0);
  mount();
  expect(await screen.findByText("当前账号暂无审核权限")).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("create-permission", {}, expect.any(AbortSignal));
  expect(screen.queryByText("暂无待审核卡片")).not.toBeInTheDocument();
});

it("preserves authorization failure with login recovery instead of claiming an empty queue", async () => {
  request.mockRejectedValue(new WebApiError("Expired", { status: 401, code: "evimed_search_credential_expired" }));
  mount();
  expect(await screen.findByRole("link", { name: "重新登录" })).toHaveAttribute("href", expect.stringContaining("scope%3Dfactory"));
  expect(screen.queryByText("暂无待审核卡片")).not.toBeInTheDocument();
});

it("composes one shell and retains exact topic scope with name filtering and reset", async () => {
  const { container } = mount({ topicId: "topic-external", render: slots => <PageShell title="证据工厂" toolbar={slots.toolbar}>{slots.children}</PageShell> });
  await screen.findByRole("button", { name: "Pending card" });
  expect(container.querySelectorAll("[data-page-body]")).toHaveLength(1);
  expect(container.querySelectorAll("[data-toolbar]")).toHaveLength(1);
  const search = screen.getByRole("searchbox", { name: "按专区名称筛选审核卡片" });
  fireEvent.change(search, { target: { value: "  Cardiology  " } }); fireEvent.keyDown(search, { key: "Enter" });
  await waitFor(() => expect(request).toHaveBeenCalledWith("pending-review", { sort: "new", pageNum: 1, pageSize: 10, topicId: "topic-external", topicName: "Cardiology" }, expect.any(AbortSignal)));
  await userEvent.click(screen.getByRole("button", { name: "清除搜索" }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("pending-review", { sort: "new", pageNum: 1, pageSize: 10, topicId: "topic-external" }, expect.any(AbortSignal)));
});

it("opens the complete reader by evidence identity and publishes only after explicit confirmation", async () => {
  let finish: (() => void) | undefined;
  request.mockImplementation(async operation => operation === "process-review" ? new Promise<void>(resolve => { finish = resolve; }) : defaultRequest(operation));
  mount(); await openCard();
  expect(request).toHaveBeenCalledWith("knowledge-detail", { id: "evidence-info-1" });
  expect(screen.getByText("The core conclusion.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Original reference" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "发布" }));
  expect(request.mock.calls.some(([operation]) => operation === "process-review")).toBe(false);
  const confirm = within(screen.getByRole("dialog", { name: "确认发布" })).getByRole("button", { name: "确认发布" });
  fireEvent.click(confirm); fireEvent.click(confirm);
  expect(request.mock.calls.filter(([operation]) => operation === "process-review")).toHaveLength(1);
  expect(request).toHaveBeenCalledWith("process-review", { infoId: "review-1", action: "approve", reviewUserId: "reviewer-1", reviewRef: "proof-1" }, expect.any(AbortSignal));
  await act(async () => finish?.());
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Pending card" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Another pending card" })).toBeInTheDocument();
});

it("does not publish a card before its evidence content is ready", async () => {
  request.mockImplementation(operation => operation === "knowledge-detail" ? new Promise(() => {}) : defaultRequest(operation));
  mount(); await userEvent.click(await screen.findByRole("button", { name: "Pending card" }));
  expect(screen.getByRole("button", { name: "发布" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "重新生成" })).toBeDisabled();
});

it("requires a written regeneration suggestion and preserves drafts on failure or dismissal", async () => {
  request.mockImplementation(operation => operation === "regenerate-card" ? Promise.reject(new Error("Regeneration temporarily unavailable")) : defaultRequest(operation));
  mount(); const dialog = await openRegeneration();
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "证据不足" }));
  fireEvent.change(within(dialog).getByRole("textbox", { name: "具体改进建议" }), { target: { value: "   " } });
  await userEvent.click(within(dialog).getByRole("button", { name: "提交重新生成" }));
  expect(request.mock.calls.some(([operation]) => operation === "regenerate-card")).toBe(false);
  expect(within(dialog).getByRole("alert")).toHaveTextContent("请填写 1–300 字的具体改进建议");
  fireEvent.change(within(dialog).getByRole("textbox", { name: "具体改进建议" }), { target: { value: " Add the control group and reference. " } });
  await userEvent.click(within(dialog).getByRole("button", { name: "提交重新生成" }));
  await waitFor(() => expect(within(dialog).getByRole("alert")).not.toHaveTextContent("请填写 1–300 字"));
  expect(request).toHaveBeenCalledWith("regenerate-card", { card_id: "evidence-info-1", evidence_focus: "Add the control group and reference.", reviewRef: "proof-1" }, expect.any(AbortSignal));
  expect(within(dialog).getByRole("textbox", { name: "具体改进建议" })).toHaveValue(" Add the control group and reference. ");
  await userEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
  expect(screen.getByRole("alertdialog", { name: "放弃未保存的修改？" })).toBeInTheDocument();
  await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "取消" }));
  expect(within(dialog).getByRole("textbox", { name: "具体改进建议" })).toHaveValue(" Add the control group and reference. ");
});

it("regenerates exactly the selected evidence and retains other queue records", async () => {
  request.mockImplementation(async operation => { if (operation === "regenerate-card") { queue = queue.map(row => row.infoId === "review-1" ? { ...row, infoStatus: 3, reviewRef: "" } : row); return { accepted: true }; } return defaultRequest(operation); });
  mount(); const dialog = await openRegeneration();
  await userEvent.type(within(dialog).getByRole("textbox", { name: "具体改进建议" }), "Clarify the endpoint.");
  await userEvent.click(within(dialog).getByRole("button", { name: "提交重新生成" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Another pending card" })).toBeInTheDocument();
  expect(screen.getByText("正在重新生成")).toBeInTheDocument();
  await openCard();
  expect(screen.getByRole("button", { name: "发布" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "重新生成" })).toBeDisabled();
});

it("allows regeneration but not publication when the reviewer identity is unavailable", async () => {
  queue = [review({ reviewUserId: "" })]; mount(); await openCard();
  expect(screen.getByRole("button", { name: "发布" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "重新生成" })).toBeEnabled();
});

it("retains useful rows after a refresh failure and retries the failed first page", async () => {
  let fail = false;
  request.mockImplementation(operation => operation === "pending-review" && fail ? Promise.reject(new Error("Read failed")) : defaultRequest(operation));
  mount(); await screen.findByRole("button", { name: "Pending card" });
  fail = true; await userEvent.click(screen.getByRole("button", { name: "刷新" }));
  expect(await screen.findByRole("button", { name: "重新加载" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Pending card" })).toBeInTheDocument();
  fail = false; await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("pending-review", { sort: "new", pageNum: 1, pageSize: 10 }, expect.any(AbortSignal)));
});

it("resolves an addressed review on later pages without using its review id as the evidence id", async () => {
  request.mockImplementation((operation, input) => operation === "pending-review" ? Promise.resolve({ list: input.pageNum === 1 ? [review()] : [review({ infoId: "review-2", evidenceId: "evidence-info-2", name: "Another pending card" })], total: 2, pages: 2 }) : defaultRequest(operation));
  function Addressed() { const [params, setParams] = useSearchParams(); return <><EvidenceFactory reviewId={params.get("factoryReview") ?? ""} onReviewChange={id => setParams(previous => { const next = new URLSearchParams(previous); if (id) next.set("factoryReview", id); else next.delete("factoryReview"); return next; })} /><output aria-label="地址">{params.toString()}</output></>; }
  render(<MemoryRouter initialEntries={["/app/frontier?view=zones&scope=factory&factoryReview=review-2"]}><Addressed /></MemoryRouter>);
  await screen.findByText("The complete evidence summary");
  expect(request).toHaveBeenCalledWith("knowledge-detail", { id: "evidence-info-2" });
  await userEvent.click(within(screen.getByRole("dialog", { name: "证据卡片" })).getByRole("button", { name: "关闭" }));
  expect(screen.getByLabelText("地址")).not.toHaveTextContent("factoryReview");
});

it("does not discard an unfinished discussion through a review action", async () => {
  mount(); await openCard();
  await userEvent.type(screen.getByRole("textbox", { name: "讨论内容" }), "Keep this discussion draft.");
  expect(screen.getByRole("button", { name: "发布" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "重新生成" })).toBeDisabled();
  expect(screen.getByText("请先提交或清空讨论草稿，再处理这张卡片。")).toBeInTheDocument();
});

it("clears old queue and regeneration drafts at the account boundary", async () => {
  mount(); const dialog = await openRegeneration();
  await userEvent.type(within(dialog).getByRole("textbox", { name: "具体改进建议" }), "Account A draft");
  queue = [review({ infoId: "account-b-review", name: "Account B card" })];
  act(() => window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)));
  expect(await screen.findByRole("button", { name: "Account B card" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Pending card" })).not.toBeInTheDocument();
});

it("opens a clicked record through the integrated controlled factory route and portal", async () => {
  queue = [review({ infoId: 157123, evidenceId: 157201, name: "Real-shaped pending row" })];
  function Location() { const [params] = useSearchParams(); return <output aria-label="地址">{params.toString()}</output>; }
  const { container } = render(<MemoryRouter initialEntries={["/app/frontier?view=zones&scope=factory"]}><UnifiedEvidenceFactory toolbar={{ views: { label: "动态视图", items: [{ value: "zones", label: "证据专区" }], value: "zones", onChange: vi.fn() } }} /><Location /></MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: "Real-shaped pending row" }));
  expect(screen.getByLabelText("地址")).toHaveTextContent("factoryReview=157123");
  expect(await screen.findByRole("dialog", { name: "证据卡片" })).toBeVisible();
  expect(await screen.findByText("The complete evidence summary")).toBeVisible();
  expect(request).toHaveBeenCalledWith("knowledge-detail", { id: "157201" });
  expect(container.querySelectorAll("[data-page-body]")).toHaveLength(1);
  await userEvent.click(within(screen.getByRole("dialog", { name: "证据卡片" })).getByRole("button", { name: "关闭" }));
  expect(screen.getByLabelText("地址")).not.toHaveTextContent("factoryReview");
});
