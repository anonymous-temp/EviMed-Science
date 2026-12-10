import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import type { BeanRecord, MembershipOrder, MembershipPage } from "@/lib/evimedMembershipClient";
import { WEB_SESSION_ENDED_EVENT } from "@/lib/sessionLifecycle";
import { MembershipHistory } from "./MembershipHistory";
import { MembershipInvoiceDialog } from "./MembershipInvoiceDialog";

const api = vi.hoisted(() => ({ fetchMembershipOrders: vi.fn(), fetchBeanRecords: vi.fn(), fetchInvoiceCompanies: vi.fn(), submitMembershipInvoice: vi.fn() }));
vi.mock("@/lib/evimedMembershipClient", async original => ({ ...await original<object>(), ...api }));
const order = (id: string, status: number, extra: Partial<MembershipOrder> = {}): MembershipOrder => ({ id, orderNo: `order-${id}`, title: `商品 ${id}`, amount: 99, status, createdAt: "2026-11-09 10:00:00", paidAt: status === 1 ? "2026-11-09 10:02:00" : "", raw: {}, ...extra });
const rows = [order("paid", 1), order("pending", 0), order("closed", 2), order("invoice", 3)];
const pageOf = <T,>(items: T[], total: number | null = items.length, page = 1): MembershipPage<T> => ({ items, total, hasMore: total === null ? items.length >= 10 : page * 10 < total, page, pageSize: 10 });
const noop = () => {};
const deferred = <T,>() => { let resolve!: (value: T) => void, reject!: (value: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
beforeEach(() => {
  vi.clearAllMocks();
  api.fetchMembershipOrders.mockResolvedValue(pageOf(rows));
  api.fetchBeanRecords.mockResolvedValue(pageOf<BeanRecord>([{ id: "bean-one", title: "文献检索", createdAt: "2026-11-09 10:05:00", change: -2, balance: 18, raw: {} }]));
  api.fetchInvoiceCompanies.mockResolvedValue([]);
  api.submitMembershipInvoice.mockResolvedValue({ submitted: true, amount: "99.00" });
});
afterEach(cleanup);

describe("membership record views", () => {
  it("retains the table and action slots while loading and selecting; only paid orders are eligible", async () => {
    const pending = deferred<MembershipPage<MembershipOrder>>();
    api.fetchMembershipOrders.mockReturnValueOnce(pending.promise);
    render(<MembershipHistory view="orders" onResumeOrder={noop} />);
    const table = screen.getByRole("table", { name: "我的订单" });
    const invoice = screen.getByRole("button", { name: "申请开票" });
    expect(invoice).toBeDisabled();
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
    expect(within(table).getAllByRole("checkbox").every(input => (input as HTMLInputElement).disabled)).toBe(true);
    await act(async () => pending.resolve(pageOf(rows)));
    expect(screen.getByRole("table", { name: "我的订单" })).toBe(table);
    const headers = within(table).getAllByRole("columnheader");
    expect(screen.getByRole("checkbox", { name: "选择订单 order-pending" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "选择订单 order-closed" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "选择订单 order-invoice" })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: "选择本页可开票订单" }));
    expect(invoice).toBeEnabled();
    expect(within(table).getAllByRole("columnheader")).toEqual(headers);
    expect(screen.getByText("已选 1 笔")).toBeInTheDocument();
  });

  it("passes only the pending order number to the checkout flow", async () => {
    const resume = vi.fn();
    render(<MembershipHistory view="orders" onResumeOrder={resume} />);
    await userEvent.click(await screen.findByRole("button", { name: "继续支付" }));
    expect(resume).toHaveBeenCalledWith("order-pending");
  });

  it("keeps known rows on a failed refresh and prevents stale rows from being invoiced", async () => {
    render(<MembershipHistory view="orders" onResumeOrder={noop} />);
    await screen.findByText("商品 paid");
    await userEvent.click(screen.getByRole("checkbox", { name: "选择订单 order-paid" }));
    api.fetchMembershipOrders.mockRejectedValueOnce(new Error("network unavailable"));
    await userEvent.click(screen.getByRole("button", { name: "刷新记录" }));
    expect(await screen.findByText(/已保留.*读取的记录/)).toBeInTheDocument();
    expect(screen.getByText("商品 paid")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "申请开票" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "申请开票" })).toBeEnabled());
  });

  it.each([
    ["orders", 403, "evimed_membership_login_required"],
    ["orders", 401, "session_expired"],
    ["beans", 403, "evimed_search_credential_expired"],
    ["beans", 403, "evimed_search_login_required"],
  ] as const)("offers reauthentication for %s %s/%s while retaining the current address", async (view, status, code) => {
    (view === "orders" ? api.fetchMembershipOrders : api.fetchBeanRecords).mockRejectedValueOnce(new WebApiError("authorization expired", { status, code }));
    const destination = `/app/membership?tab=${view === "orders" ? "orders" : "ledger"}&orderNo=RESUME-123#history`;
    render(<MemoryRouter initialEntries={[destination]}><MembershipHistory view={view} onResumeOrder={noop} /></MemoryRouter>);
    const login = await screen.findByRole("link", { name: "重新登录" });
    const url = new URL(login.getAttribute("href")!, "http://localhost");
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("reauth")).toBe("evimed");
    expect(url.searchParams.get("next")).toBe(destination);
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("keeps the existing feedback slot and rows when authorization expires during an order refresh", async () => {
    const { container } = render(<MemoryRouter initialEntries={["/app/membership?tab=orders"]}><MembershipHistory view="orders" onResumeOrder={noop} /></MemoryRouter>);
    await screen.findByText("商品 paid");
    const slot = container.querySelector("[data-history-feedback]");
    api.fetchMembershipOrders.mockRejectedValueOnce(new WebApiError("authorization expired", { status: 403, code: "evimed_membership_login_required" }));
    await userEvent.click(screen.getByRole("button", { name: "刷新记录" }));
    await screen.findByRole("link", { name: "重新登录" });
    expect(container.querySelector("[data-history-feedback]")).toBe(slot);
    expect(screen.getByText("商品 paid")).toBeInTheDocument();
    expect(screen.getByText(/已保留.*读取的记录/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择订单 order-paid" })).toBeDisabled();
  });

  it("resets the page and selection when a status filter changes", async () => {
    api.fetchMembershipOrders.mockImplementation(async ({ pageNum, status }) => pageOf([order(`${status || "all"}-${pageNum}`, 1)], 30, pageNum));
    render(<MembershipHistory view="orders" onResumeOrder={noop} />);
    await screen.findByText("商品 all-1");
    await userEvent.click(screen.getByRole("button", { name: "下一页" }));
    await screen.findByText("商品 all-2");
    await userEvent.click(screen.getByRole("checkbox", { name: "选择本页可开票订单" }));
    await userEvent.click(screen.getByRole("button", { name: "已支付" }));
    await screen.findByText("商品 1-1");
    expect(api.fetchMembershipOrders).toHaveBeenLastCalledWith({ pageNum: 1, pageSize: 10, status: 1 }, expect.any(AbortSignal));
    expect(screen.getByText("已选 0 笔")).toBeInTheDocument();
  });

  it("caches both tab views but invalidates them after a parent payment refresh", async () => {
    const view = render(<MembershipHistory view="orders" onResumeOrder={noop} />);
    await screen.findByText("商品 paid");
    view.rerender(<MembershipHistory view="beans" onResumeOrder={noop} />);
    await screen.findByText("文献检索");
    view.rerender(<MembershipHistory view="orders" onResumeOrder={noop} />);
    await screen.findByText("商品 paid");
    expect(api.fetchMembershipOrders).toHaveBeenCalledTimes(1);
    view.rerender(<MembershipHistory view="orders" refreshKey={1} onResumeOrder={noop} />);
    await waitFor(() => expect(api.fetchMembershipOrders).toHaveBeenCalledTimes(2));
  });

  it("does not turn unknown balances or totals into zero and still exposes server-derived next-page availability", async () => {
    const unknown: BeanRecord = { id: "unknown", title: "余额待核实", createdAt: "", change: null, balance: null, raw: {} };
    api.fetchBeanRecords.mockResolvedValue({ ...pageOf([unknown], null), hasMore: true });
    render(<MembershipHistory view="beans" onResumeOrder={noop} />);
    const table = await screen.findByRole("table", { name: "灵豆明细" });
    await screen.findByText("余额待核实");
    expect(within(table).getAllByText("—")).toHaveLength(3);
    expect(screen.getByText(/总数暂不可用/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一页" })).toBeEnabled();
  });

  it("discards a previous account's pending response and selection at the session boundary", async () => {
    const pending = deferred<MembershipPage<MembershipOrder>>();
    api.fetchMembershipOrders.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(pageOf([order("new-account", 1)]));
    render(<MembershipHistory view="orders" onResumeOrder={noop} />);
    act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
    await screen.findByText("商品 new-account");
    await act(async () => pending.resolve(pageOf([order("old-account", 1)])));
    expect(screen.queryByText("商品 old-account")).not.toBeInTheDocument();
    expect(screen.getByText("已选 0 笔")).toBeInTheDocument();
  });
});

const fillInvoice = async () => {
  await userEvent.type(screen.getByLabelText("发票抬头"), "测试医学研究有限公司");
  await userEvent.type(screen.getByLabelText("纳税人识别号"), "91310000TEST1234567");
  await userEvent.type(screen.getByLabelText("接收邮箱"), "invoice@example.com");
};
describe("membership invoice submission", () => {
  it("validates fields before submitting, focuses the first invalid field and keeps the draft", async () => {
    render(<MembershipInvoiceDialog orders={[rows[0]]} onClose={noop} onSubmitted={noop} />);
    await userEvent.click(screen.getByRole("button", { name: "提交申请" }));
    expect(api.submitMembershipInvoice).not.toHaveBeenCalled();
    expect(screen.getByLabelText("发票抬头")).toHaveFocus();
    expect(screen.getByText("请填写有效的接收邮箱。")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("发票抬头"), "测试企业");
    expect(screen.queryByText("请填写发票抬头。")).not.toBeInTheDocument();
  });

  it("submits only selected order identities and guards rapid duplicate submissions", async () => {
    const pending = deferred<unknown>(), submitted = vi.fn();
    api.submitMembershipInvoice.mockReturnValueOnce(pending.promise);
    render(<MembershipInvoiceDialog orders={[rows[0]]} onClose={noop} onSubmitted={submitted} />);
    await fillInvoice();
    const form = screen.getByLabelText("发票抬头").closest("form")!;
    fireEvent.submit(form); fireEvent.submit(form);
    expect(api.submitMembershipInvoice).toHaveBeenCalledTimes(1);
    const body = api.submitMembershipInvoice.mock.calls[0][0];
    expect(body).toMatchObject({ ids: ["paid"], invoiceHeaderType: "企业抬头", invoiceHeader: "测试医学研究有限公司", mailAddress: "invoice@example.com" });
    expect(body).not.toHaveProperty("amountOfMoney");
    expect(screen.getByRole("button", { name: "提交申请" })).toHaveAttribute("aria-busy", "true");
    await act(async () => pending.resolve({ submitted: true, amount: "99.00" }));
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  it("requires tax identity only for enterprise invoices and preserves the same fields when switching type", async () => {
    render(<MembershipInvoiceDialog orders={[rows[0]]} onClose={noop} onSubmitted={noop} />);
    const bank = screen.getByLabelText("银行账号（选填）");
    await userEvent.selectOptions(screen.getByLabelText("抬头类型"), "个人/非企业");
    expect(screen.getByLabelText("银行账号（选填）")).toBe(bank);
    await userEvent.type(screen.getByLabelText("发票抬头"), "张三");
    await userEvent.type(screen.getByLabelText("接收邮箱"), "invoice@example.com");
    await userEvent.click(screen.getByRole("button", { name: "提交申请" }));
    expect(api.submitMembershipInvoice).toHaveBeenCalledWith(expect.objectContaining({ invoiceHeaderType: "个人/非企业", taxpayerIdentificationNumber: "" }));
  });

  it("keeps explicit rejected requests open with their draft and never marks them submitted", async () => {
    const submitted = vi.fn();
    api.submitMembershipInvoice.mockRejectedValueOnce(new WebApiError("invalid", { status: 400, code: "invalid_request" }));
    render(<MembershipInvoiceDialog orders={[rows[0]]} onClose={noop} onSubmitted={submitted} />);
    await fillInvoice();
    await userEvent.click(screen.getByRole("button", { name: "提交申请" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "提交申请" })).not.toHaveAttribute("aria-busy"));
    expect(screen.getByRole("dialog", { name: "申请开票" })).toBeInTheDocument();
    expect(screen.getByLabelText("接收邮箱")).toHaveValue("invoice@example.com");
    expect(submitted).not.toHaveBeenCalled();
  });

  it.each(["timeout", "unconfirmed"])("retains %s outcomes without a success claim or a blind retry", async mode => {
    const submitted = vi.fn();
    if (mode === "timeout") api.submitMembershipInvoice.mockRejectedValueOnce(new WebApiError("unknown", { status: 502, code: "evimed_membership_mutation_unknown" }));
    else api.submitMembershipInvoice.mockResolvedValueOnce({ submitted: false });
    render(<MembershipInvoiceDialog orders={[rows[0]]} onClose={noop} onSubmitted={submitted} />);
    await fillInvoice();
    await userEvent.click(screen.getByRole("button", { name: "提交申请" }));
    expect(await screen.findByText(/申请结果尚未确认/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "提交申请" })).toBeDisabled();
    expect(screen.getByLabelText("发票抬头")).toHaveValue("测试医学研究有限公司");
    expect(submitted).not.toHaveBeenCalled();
    fireEvent.submit(screen.getByLabelText("发票抬头").closest("form")!);
    expect(api.submitMembershipInvoice).toHaveBeenCalledTimes(1);
  });

  it("supports keyboard company suggestions without submitting the invoice", async () => {
    api.fetchInvoiceCompanies.mockResolvedValueOnce([{ name: "示例医学有限公司", taxNumber: "91310000EXAMPLE1234" }]);
    render(<MembershipInvoiceDialog orders={[rows[0]]} onClose={noop} onSubmitted={noop} />);
    await userEvent.type(screen.getByLabelText("发票抬头"), "示例医学");
    await screen.findByRole("option", { name: "示例医学有限公司" });
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByLabelText("发票抬头")).toHaveValue("示例医学有限公司");
    expect(screen.getByLabelText("纳税人识别号")).toHaveValue("91310000EXAMPLE1234");
    expect(api.submitMembershipInvoice).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
