import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MembershipCheckout } from "./MembershipCheckout";
import type { MembershipOrder } from "@/lib/evimedMembershipClient";
import type { MembershipPurchase } from "./MembershipCatalog";

const api = vi.hoisted(() => ({ create: vi.fn(), order: vi.fn(), wechat: vi.fn(), alipay: vi.fn() }));
vi.mock("@/lib/evimedMembershipClient", async original => ({ ...await original<typeof import("@/lib/evimedMembershipClient")>(), createMembershipOrder: api.create, fetchMembershipOrder: api.order, createWechatPayment: api.wechat, createAlipayPayment: api.alipay }));
const order = (status: number | null, amount: number | null = 30): MembershipOrder => ({ id: "1", orderNo: "ORDER-1", title: "A membership", amount, status, createdAt: "2026-11-09", paidAt: "", raw: {} });
const purchase: MembershipPurchase = { kind: "membership", goodsId: "pro-month", quantity: 1, requestId: "single-checkout-intent", title: "A membership", displayAmount: 30 };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const advance = (milliseconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
function mount(props: Partial<Parameters<typeof MembershipCheckout>[0]> = {}) {
  const callbacks = { onClose: vi.fn(), onPaid: vi.fn(), onOrders: vi.fn() };
  return { ...render(<MembershipCheckout {...callbacks} {...props} />), ...callbacks };
}
const agree = () => fireEvent.click(screen.getByRole("checkbox", { name: "已阅读并同意服务协议" }));

beforeEach(() => {
  vi.useFakeTimers();
  Object.values(api).forEach(mock => mock.mockReset());
  api.order.mockResolvedValue(order(0));
  api.create.mockResolvedValue({ orderNo: "ORDER-1", kind: "membership", amount: 30, membershipPreview: null });
  api.wechat.mockResolvedValue({ orderNo: "ORDER-1", qrCode: "data:image/png;base64,YQ==" });
  api.alipay.mockResolvedValue({ orderNo: "ORDER-1", action: "https://openapi.alipay.com/gateway.do", fields: [{ name: "biz_content", value: "order-data" }] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); window.history.replaceState({}, "", "/"); });

it("requires deliberate agreement and order creation, with a synchronous duplicate-click guard", async () => {
  let resolve!: (value: unknown) => void;
  api.create.mockReturnValue(new Promise(done => { resolve = done; }));
  mount({ purchase });
  expect(api.create).not.toHaveBeenCalled();
  const create = screen.getByRole("button", { name: "确认并创建订单" });
  expect(create).toBeDisabled();
  agree();
  act(() => { fireEvent.click(create); fireEvent.click(create); });
  expect(api.create).toHaveBeenCalledOnce();
  expect(api.create).toHaveBeenCalledWith(purchase, expect.any(AbortSignal));
  await act(async () => { resolve({ orderNo: "ORDER-1", amount: 30, membershipPreview: null }); });
  await flush();
  expect(api.wechat).not.toHaveBeenCalled();
  expect(screen.getByText("订单号：ORDER-1")).toBeInTheDocument();
});

it("reads a pending or returning order without creating or charging it and never trusts return parameters", async () => {
  window.history.replaceState({}, "", "/app/membership?payType=alipay&status=success&orderNo=ORDER-1");
  const view = mount({ existingOrderNo: "ORDER-1" });
  await flush();
  expect(api.order).toHaveBeenCalledWith("ORDER-1", expect.any(AbortSignal));
  expect(api.create).not.toHaveBeenCalled();
  expect(api.wechat).not.toHaveBeenCalled();
  expect(api.alipay).not.toHaveBeenCalled();
  expect(view.onPaid).not.toHaveBeenCalled();
  expect(screen.queryByText("已确认到账")).not.toBeInTheDocument();
});

it("waits for each poll to finish, stops after payment and notifies the owner once", async () => {
  let resolve!: (value: MembershipOrder) => void;
  api.order.mockReturnValueOnce(new Promise<MembershipOrder>(done => { resolve = done; })).mockResolvedValue(order(1));
  const view = mount({ existingOrderNo: "ORDER-1" });
  await advance(20_000);
  expect(api.order).toHaveBeenCalledOnce();
  await act(async () => { resolve(order(0)); });
  await advance(4000);
  expect(api.order).toHaveBeenCalledTimes(2);
  expect(screen.getByText("已确认到账")).toBeInTheDocument();
  expect(view.onPaid).toHaveBeenCalledOnce();
  await advance(60_000);
  expect(api.order).toHaveBeenCalledTimes(2);
  expect(view.onPaid).toHaveBeenCalledOnce();
});

it("stops polling a closed order and cannot prepare a payment for it", async () => {
  api.order.mockResolvedValue(order(2));
  const view = mount({ existingOrderNo: "ORDER-1" });
  await flush();
  expect(screen.getByText("订单已关闭")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "获取微信支付码" })).not.toBeInTheDocument();
  await advance(60_000);
  expect(api.order).toHaveBeenCalledOnce();
  expect(view.onPaid).not.toHaveBeenCalled();
});

it("aborts reads on dismissal and ignores a payment response that arrives afterwards", async () => {
  let resolve!: (value: MembershipOrder) => void;
  api.order.mockReturnValue(new Promise<MembershipOrder>(done => { resolve = done; }));
  const view = mount({ existingOrderNo: "ORDER-1" });
  const signal = api.order.mock.calls[0][1] as AbortSignal;
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { resolve(order(1)); });
  expect(view.onPaid).not.toHaveBeenCalled();
  await advance(60_000);
  expect(api.order).toHaveBeenCalledOnce();
});

it("requires agreement and a verified amount before any payment preparation", async () => {
  api.order.mockResolvedValue(order(0, null));
  const view = mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  expect(screen.getByRole("button", { name: "获取微信支付码" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "获取微信支付码" }));
  expect(api.wechat).not.toHaveBeenCalled();
  view.unmount();
  api.order.mockResolvedValue(order(0));
  mount({ existingOrderNo: "ORDER-1" });
  await flush();
  expect(screen.getByRole("button", { name: "获取微信支付码" })).toBeDisabled();
});

it("keeps a zero-value pending order unconfirmed without offering a payment", async () => {
  api.order.mockResolvedValue(order(0, 0));
  const view = mount({ existingOrderNo: "ORDER-1" });
  await flush(); agree();
  expect(screen.getByRole("button", { name: "获取微信支付码" })).toBeDisabled();
  expect(screen.getByText(/订单金额为 0 元/)).toBeInTheDocument();
  expect(view.onPaid).not.toHaveBeenCalled();
  expect(api.wechat).not.toHaveBeenCalled();
  expect(api.alipay).not.toHaveBeenCalled();
});

it("changes payment method on the same order, rechecks its state and never creates a second order", async () => {
  mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  fireEvent.click(screen.getByRole("button", { name: "获取微信支付码" }));
  await flush();
  expect(api.wechat).toHaveBeenCalledWith("ORDER-1", expect.any(AbortSignal));
  expect(screen.getByAltText("微信支付二维码")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "支付方式" }), { target: { value: "alipay" } });
  fireEvent.click(screen.getByRole("button", { name: "准备支付宝付款" }));
  await flush();
  expect(api.alipay).toHaveBeenCalledWith("ORDER-1", expect.any(AbortSignal));
  expect(api.order).toHaveBeenCalledTimes(3);
  expect(api.create).not.toHaveBeenCalled();
  const form = screen.getByRole("button", { name: "打开支付宝付款" }).closest("form");
  expect(form).toHaveAttribute("action", "https://openapi.alipay.com/gateway.do");
  expect(form?.querySelector('input[name="biz_content"]')).toHaveValue("order-data");
});

it("does not prepare a payment when the immediate recheck says another window already paid", async () => {
  api.order.mockResolvedValueOnce(order(0)).mockResolvedValueOnce(order(1));
  const view = mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  fireEvent.click(screen.getByRole("button", { name: "获取微信支付码" }));
  await flush();
  expect(api.wechat).not.toHaveBeenCalled();
  expect(view.onPaid).toHaveBeenCalledOnce();
});

it("does not let an older background poll overwrite a confirmed paid state", async () => {
  let resolve!: (value: MembershipOrder) => void;
  api.order.mockResolvedValueOnce(order(0)).mockReturnValueOnce(new Promise<MembershipOrder>(done => { resolve = done; })).mockResolvedValueOnce(order(1));
  const view = mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  await advance(4000);
  fireEvent.click(screen.getByRole("button", { name: "获取微信支付码" }));
  await flush();
  expect(screen.getByText("已确认到账")).toBeInTheDocument();
  await act(async () => { resolve(order(0)); });
  expect(screen.getByText("已确认到账")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "获取微信支付码" })).not.toBeInTheDocument();
  expect(view.onPaid).toHaveBeenCalledOnce();
});

it("does not prepare payment from an old pre-payment read after a newer poll confirmed settlement", async () => {
  let resolve!: (value: MembershipOrder) => void;
  api.order.mockResolvedValueOnce(order(0)).mockReturnValueOnce(new Promise<MembershipOrder>(done => { resolve = done; })).mockResolvedValueOnce(order(1));
  const view = mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  fireEvent.click(screen.getByRole("button", { name: "获取微信支付码" }));
  await advance(4000);
  expect(screen.getByText("已确认到账")).toBeInTheDocument();
  await act(async () => { resolve(order(0)); });
  expect(api.wechat).not.toHaveBeenCalled();
  expect(api.alipay).not.toHaveBeenCalled();
  expect(view.onPaid).toHaveBeenCalledOnce();
});

it("pauses repeated failed polling and keeps an explicit manual result check available", async () => {
  api.order.mockRejectedValue(new Error("Unavailable"));
  mount({ existingOrderNo: "ORDER-1" });
  await flush();
  await advance(8000);
  expect(api.order).toHaveBeenCalledTimes(3);
  expect(screen.getByText(/自动查询已暂停/)).toBeInTheDocument();
  await advance(60_000);
  expect(api.order).toHaveBeenCalledTimes(3);
  api.order.mockResolvedValue(order(0));
  fireEvent.click(screen.getByRole("button", { name: "查询支付结果" }));
  await flush();
  expect(api.order).toHaveBeenCalledTimes(4);
});

it.each(["wechat", "alipay"])("does not overwrite settlement with late %s preparation or its failure", async method => {
  let reject!: (reason: unknown) => void;
  api.order.mockResolvedValueOnce(order(0)).mockResolvedValueOnce(order(0)).mockResolvedValueOnce(order(1));
  api[method as "wechat" | "alipay"].mockReturnValue(new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
  mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  if (method === "alipay") fireEvent.change(screen.getByRole("combobox", { name: "支付方式" }), { target: { value: "alipay" } });
  fireEvent.click(screen.getByRole("button", { name: method === "wechat" ? "获取微信支付码" : "准备支付宝付款" }));
  await flush();
  await advance(4000);
  expect(screen.getByText("支付成功，权益与余额正在刷新。")).toBeInTheDocument();
  await act(async () => { reject(new Error("Late payment preparation failure")); });
  expect(screen.getByText("支付成功，权益与余额正在刷新。")).toBeInTheDocument();
  expect(screen.queryByText(/Late payment preparation failure/)).not.toBeInTheDocument();
});

it("does not overwrite settlement with a late QR response", async () => {
  let resolve!: (value: unknown) => void;
  api.order.mockResolvedValueOnce(order(0)).mockResolvedValueOnce(order(0)).mockResolvedValueOnce(order(1));
  api.wechat.mockReturnValue(new Promise(done => { resolve = done; }));
  mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  fireEvent.click(screen.getByRole("button", { name: "获取微信支付码" }));
  await flush();
  await advance(4000);
  await act(async () => { resolve({ orderNo: "ORDER-1", qrCode: "data:image/png;base64,YQ==" }); });
  expect(screen.getByText("支付成功，权益与余额正在刷新。")).toBeInTheDocument();
  expect(screen.queryByText(/请使用微信扫码付款/)).not.toBeInTheDocument();
});

it.each(["unknown", "error"])("does not overwrite settlement with a late %s background read", async result => {
  let resolve!: (value: MembershipOrder) => void;
  let reject!: (reason: unknown) => void;
  api.order.mockResolvedValueOnce(order(0)).mockReturnValueOnce(new Promise<MembershipOrder>((done, fail) => { resolve = done; reject = fail; })).mockResolvedValueOnce(order(1));
  mount({ existingOrderNo: "ORDER-1" });
  await flush();
  agree();
  await advance(4000);
  fireEvent.click(screen.getByRole("button", { name: "获取微信支付码" }));
  await flush();
  await act(async () => { if (result === "unknown") resolve(order(null)); else reject(new Error("A late poll error")); });
  expect(screen.getByText("支付成功，权益与余额正在刷新。")).toBeInTheDocument();
  expect(screen.queryByText(/暂未确认/)).not.toBeInTheDocument();
});
