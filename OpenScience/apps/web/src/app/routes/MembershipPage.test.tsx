import { useState } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import { normalizeMembershipOverview, type MembershipOverview } from "@/lib/evimedMembershipClient";
import { WEB_SESSION_ENDED_EVENT } from "@/lib/sessionLifecycle";
import { MembershipPage } from "./MembershipPage";

const api = vi.hoisted(() => ({ overview: vi.fn(), balance: vi.fn(), order: vi.fn(), create: vi.fn(), wechat: vi.fn(), alipay: vi.fn() }));
vi.mock("@/lib/evimedMembershipClient", async original => ({ ...await original<object>(), fetchMembershipOverview: api.overview, fetchBeanBalance: api.balance, fetchMembershipOrder: api.order, createMembershipOrder: api.create, createWechatPayment: api.wechat, createAlipayPayment: api.alipay }));
vi.mock("@/components/membership/MembershipCatalog", () => ({
  MembershipCatalog: function Catalog({ onPurchase }: { onPurchase(value: unknown): void }) {
    const [cycle, setCycle] = useState("monthly");
    return <div><label>测试会员周期<select value={cycle} onChange={event => setCycle(event.target.value)}><option value="monthly">月付</option><option value="yearly">年付</option></select></label><button onClick={() => onPurchase({ kind: "membership", goodsId: "pro-month", quantity: 1, requestId: "explicit-intent", title: "会员方案", displayAmount: 99 })}>测试开通会员</button></div>;
  },
  BeanCatalog: function Catalog() {
    const [amount, setAmount] = useState("50");
    return <label>测试自定义充值金额<input value={amount} onChange={event => setAmount(event.target.value)} /></label>;
  },
}));
vi.mock("@/components/membership/MembershipHistory", () => ({
  MembershipHistory: function History({ view, refreshKey, onResumeOrder }: { view: "orders" | "beans"; refreshKey: number; onResumeOrder(value: string): void }) {
    const [orderFilter, setOrderFilter] = useState(""), [beanPage, setBeanPage] = useState("1");
    return <div><output aria-label="历史刷新版本">{refreshKey}</output>{view === "orders" ? <><label>测试订单筛选<input value={orderFilter} onChange={event => setOrderFilter(event.target.value)} /></label><button onClick={() => onResumeOrder("EXISTING-ORDER")}>测试继续付款</button></> : <label>测试明细页码<input value={beanPage} onChange={event => setBeanPage(event.target.value)} /></label>}</div>;
  },
}));
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
const overview = (planName = "专业版"): MembershipOverview => ({ ...normalizeMembershipOverview({ membership: { version: "pro", balance: 88, endTime: "2027-11-09" }, user: { vip: 102 }, freeCount: {} }), planName });
function Location() { const route = useLocation(); return <output aria-label="当前地址">{route.pathname}{route.search}</output>; }
function mount(path = "/app/membership") {
  return render(<MemoryRouter initialEntries={[path]}><Location /><Routes><Route path="/app/membership" element={<MembershipPage />} /><Route path="*" element={<div>目标页面</div>} /></Routes></MemoryRouter>);
}
beforeEach(() => {
  Object.values(api).forEach(mock => mock.mockReset());
  api.overview.mockResolvedValue(overview());
  api.balance.mockResolvedValue(88);
  api.order.mockResolvedValue({ id: "order-id", orderNo: "EXISTING-ORDER", title: "既有订单", status: 0, amount: 99, createdAt: "2026-11-09", paidAt: "", raw: {} });
});
afterEach(cleanup);

describe("membership centre navigation", () => {
  it("has four addressed views, an account return and a separate AI usage destination", async () => {
    mount();
    expect(await screen.findByText("专业版")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "会员中心" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["会员权益", "灵豆充值", "我的订单", "灵豆明细"]);
    expect(screen.getByRole("link", { name: "账户设置" })).toHaveAttribute("href", "/app/account");
    expect(screen.getByRole("link", { name: "查看 AI 用量" })).toHaveAttribute("href", "/app/account?tab=usage");
    await userEvent.click(screen.getByRole("tab", { name: "我的订单" }));
    expect(screen.getByLabelText("当前地址")).toHaveTextContent("/app/membership?tab=orders");
    expect(screen.getByRole("tab", { name: "我的订单" })).toHaveAttribute("aria-selected", "true");
    expect(api.create).not.toHaveBeenCalled();
    expect(api.wechat).not.toHaveBeenCalled();
    expect(api.alipay).not.toHaveBeenCalled();
  });

  it("preserves the four views' local inputs while exposing only the active controls", async () => {
    mount();
    await screen.findByText("专业版");
    await userEvent.selectOptions(screen.getByLabelText("测试会员周期"), "yearly");
    await userEvent.click(screen.getByRole("tab", { name: "灵豆充值" }));
    const amount = screen.getByLabelText("测试自定义充值金额");
    await userEvent.clear(amount); await userEvent.type(amount, "777");
    expect(screen.getByLabelText("测试会员周期")).not.toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "我的订单" }));
    await userEvent.type(screen.getByLabelText("测试订单筛选"), "paid");
    await userEvent.click(screen.getByRole("tab", { name: "灵豆明细" }));
    await userEvent.clear(screen.getByLabelText("测试明细页码")); await userEvent.type(screen.getByLabelText("测试明细页码"), "3");
    await userEvent.click(screen.getByRole("tab", { name: "会员权益" }));
    expect(screen.getByLabelText("测试会员周期")).toBeVisible();
    expect(screen.getByLabelText("测试会员周期")).toHaveValue("yearly");
    await userEvent.click(screen.getByRole("tab", { name: "灵豆充值" }));
    expect(screen.getByLabelText("测试自定义充值金额")).toBe(amount);
    expect(amount).toHaveValue("777");
    await userEvent.click(screen.getByRole("tab", { name: "我的订单" }));
    expect(screen.getByLabelText("测试订单筛选")).toHaveValue("paid");
    await userEvent.click(screen.getByRole("tab", { name: "灵豆明细" }));
    expect(screen.getByLabelText("测试明细页码")).toHaveValue("3");
  });

  it("defaults an unknown view to membership without activating a purchase", async () => {
    mount("/app/membership?tab=untrusted&goodsId=unexpected&payType=1");
    await screen.findByText("专业版");
    expect(screen.getByRole("tab", { name: "会员权益" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });
});

describe("membership session and recovery", () => {
  it.each(["overview", "balance"] as const)("offers reauthentication for the membership %s authorization error and preserves the destination", async source => {
    api[source].mockRejectedValueOnce(new WebApiError("expired", { status: 403, code: "evimed_membership_login_required" }));
    mount("/app/membership?tab=orders&orderNo=RETURN-ORDER");
    const login = await screen.findByRole("link", { name: "重新登录" });
    const url = new URL(login.getAttribute("href")!, "http://localhost");
    expect(url.searchParams.get("reauth")).toBe("evimed");
    expect(url.searchParams.get("next")).toBe("/app/membership?tab=orders&orderNo=RETURN-ORDER");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps prior balances on an ordinary failed refresh and permits retry without treating it as an expired session", async () => {
    mount();
    await screen.findByText("专业版");
    api.overview.mockRejectedValueOnce(new WebApiError("unavailable", { status: 503 }));
    api.balance.mockRejectedValueOnce(new WebApiError("unavailable", { status: 503 }));
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByRole("button", { name: "重试" });
    expect(screen.getByText("专业版")).toBeInTheDocument();
    expect(screen.getByText("88")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "重新登录" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument());
  });

  it("clears account-scoped drafts and ignores reads from an ended session", async () => {
    const old = deferred<MembershipOverview>();
    api.overview.mockReturnValueOnce(old.promise).mockResolvedValueOnce(overview("新账号方案"));
    api.balance.mockResolvedValueOnce(88).mockResolvedValueOnce(9);
    mount();
    await userEvent.selectOptions(screen.getByLabelText("测试会员周期"), "yearly");
    await userEvent.click(screen.getByRole("tab", { name: "灵豆充值" }));
    await userEvent.clear(screen.getByLabelText("测试自定义充值金额")); await userEvent.type(screen.getByLabelText("测试自定义充值金额"), "777");
    act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
    await screen.findByText("新账号方案");
    expect(screen.getByLabelText("测试自定义充值金额")).toHaveValue("50");
    await act(async () => old.resolve(overview("旧账号私有方案")));
    expect(screen.queryByText("旧账号私有方案")).not.toBeInTheDocument();
    expect(screen.getByText("9")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "会员权益" }));
    expect(screen.getByLabelText("测试会员周期")).toHaveValue("monthly");
  });
});

describe("membership payment entry boundaries", () => {
  it("reads a provider-return order without creating an order or initiating a payment", async () => {
    mount("/app/membership?orderNo=EXISTING-ORDER&payType=alipay&productType=member");
    await screen.findByText("订单号：EXISTING-ORDER");
    await waitFor(() => expect(api.order).toHaveBeenCalledWith("EXISTING-ORDER", expect.any(AbortSignal)));
    expect(api.create).not.toHaveBeenCalled();
    expect(api.wechat).not.toHaveBeenCalled();
    expect(api.alipay).not.toHaveBeenCalled();
    expect(screen.queryByText("已确认到账")).not.toBeInTheDocument();
  });

  it("moves from provider return to orders in one navigation and removes the checkout parameters", async () => {
    mount("/app/membership?orderNo=EXISTING-ORDER&payType=alipay&productType=member");
    await screen.findByText("订单号：EXISTING-ORDER");
    await userEvent.click(screen.getByRole("button", { name: "查看我的订单" }));
    expect(screen.getByLabelText("当前地址")).toHaveTextContent(/^\/app\/membership\?tab=orders$/);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("测试订单筛选")).toBeVisible();
  });

  it("opens an explicit purchase for review and does not create an order on the catalogue click", async () => {
    mount();
    await screen.findByText("专业版");
    await userEvent.click(screen.getByRole("button", { name: "测试开通会员" }));
    expect(screen.getByRole("dialog", { name: "确认订单与付款" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认并创建订单" })).toBeDisabled();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.order).not.toHaveBeenCalled();
  });
});
