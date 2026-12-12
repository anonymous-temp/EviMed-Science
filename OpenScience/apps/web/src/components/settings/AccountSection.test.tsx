import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSection } from "./AccountSection";

const mocks = vi.hoisted(() => ({
  fetchWebMe: vi.fn(),
  fetchWebAgentKeys: vi.fn(),
  exportWebAccount: vi.fn(),
  deleteWebAccount: vi.fn(),
  logoutWeb: vi.fn(),
  fetchWebAuthMethods: vi.fn(),
  changeWebPassword: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/lib/apiClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apiClient")>()),
  fetchWebMe: mocks.fetchWebMe,
  fetchWebAgentKeys: mocks.fetchWebAgentKeys,
  exportWebAccount: mocks.exportWebAccount,
  deleteWebAccount: mocks.deleteWebAccount,
  logoutWeb: mocks.logoutWeb,
  fetchWebAuthMethods: mocks.fetchWebAuthMethods,
  changeWebPassword: mocks.changeWebPassword,
}));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));

function open() {
  return render(
    <MemoryRouter initialEntries={["/app/account"]}>
      <Routes>
        <Route path="/app/account" element={<AccountSection />} />
        <Route path="/login" element={<p>登录页</p>} />
        <Route path="/app/memory" element={<p>记忆胶囊页</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("账户", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchWebMe.mockResolvedValue({
      user: { id: "alice", name: "cdss-access", authType: "local" },
      project: { id: "default", name: "我的研究" },
      projects: [{ id: "default", name: "我的研究" }],
    });
    mocks.fetchWebAgentKeys.mockResolvedValue({ keys: [], scopes: ["memory.read", "memory.write"] });
    mocks.fetchWebAuthMethods.mockResolvedValue({ mode: "local" });
    mocks.exportWebAccount.mockResolvedValue(new Blob(["account-archive"]));
    mocks.deleteWebAccount.mockResolvedValue(undefined);
    mocks.logoutWeb.mockResolvedValue(undefined);
    mocks.changeWebPassword.mockResolvedValue(undefined);
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:account-archive") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([undefined, {}, { agentMemoryApi: false }])("omits external agent access and its requests when the feature is not offered (%j)", async (features) => {
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "cdss-access", authType: "local" }, features });
    open();
    await screen.findByText("cdss-access");
    expect(screen.queryByRole("heading", { name: "外部智能体访问（API 密钥）" })).not.toBeInTheDocument();
    expect(screen.queryByText("此部署尚未启用外部智能体访问。")).not.toBeInTheDocument();
    expect(mocks.fetchWebAgentKeys).not.toHaveBeenCalled();
  });

  it("offers external agent keys only after the account response explicitly enables the API", async () => {
    let resolve: (value: unknown) => void = () => {};
    const pending = new Promise(settle => { resolve = settle; });
    mocks.fetchWebMe.mockReturnValue(pending);
    mocks.fetchWebAuthMethods.mockResolvedValue({ mode: "oidc" });
    open();
    expect(screen.queryByRole("heading", { name: "外部智能体访问（API 密钥）" })).not.toBeInTheDocument();
    expect(mocks.fetchWebAgentKeys).not.toHaveBeenCalled();
    resolve({ user: { id: "alice", name: "cdss-access", authType: "oidc" }, features: { agentMemoryApi: true } });
    // UX-account-advanced: a developer's setting is folded at the page's end, and its keys are read only once it is opened.
    const summary = await screen.findByText("高级：外部 Agent 接入");
    expect(screen.queryByRole("button", { name: "创建密钥" })).not.toBeInTheDocument();
    expect(mocks.fetchWebAgentKeys).not.toHaveBeenCalled();
    const details = summary.closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(await screen.findByRole("button", { name: "创建密钥" })).toBeInTheDocument();
    expect(mocks.fetchWebAgentKeys).toHaveBeenCalledTimes(1);
  });

  it("keeps account read failure visible and retries without losing the page", async () => {
    mocks.fetchWebMe.mockRejectedValue(new Error("offline"));
    open();
    expect(await screen.findByRole("note")).toHaveTextContent("无法读取账户");
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "alice", name: "Recovered", authType: "local" } });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("Recovered")).toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("is one group, one item per row: 用户名, 密码, 退出登录 — and never the account id", async () => {
    open();
    const group = (await screen.findByRole("heading", { name: "账户" })).closest("section")!;
    expect(await within(group).findByText("cdss-access")).toBeInTheDocument();
    expect(within(group).getByText("用户名")).toBeInTheDocument();
    expect(await within(group).findByRole("button", { name: "修改" })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "退出" })).toBeInTheDocument();
    expect(screen.queryByText("alice")).not.toBeInTheDocument();
    for (const gone of [/每个账号的数据彼此独立/, /数据独立/, /刷新账户/]) expect(screen.queryByText(gone)).not.toBeInTheDocument();
    // Feishu is bound under 通知, in the one row that also switches its push.
    expect(screen.queryByText("飞书")).not.toBeInTheDocument();
  });

  it("says in plain words what memory keeps and does not, where to change it, and that it trains nothing", async () => {
    const user = userEvent.setup();
    open();
    const group = (await screen.findByRole("heading", { name: "记忆" })).closest("section")!;
    for (const label of ["会记什么", "不会记什么"]) expect(within(group).getByText(label)).toBeInTheDocument();
    expect(within(group).getByText(/你说过、确认过、纠正过的做法和背景，以及项目的情况/)).toBeInTheDocument();
    expect(within(group).getByText(/密码、证件号和银行卡号，别人的身份信息，文档和网页里的内容；健康等敏感信息，除非你说“记住”/)).toBeInTheDocument();
    expect(within(group).getByText(/记忆只用来帮你工作，不会用来训练模型/)).toBeInTheDocument();
    // It promises no retention period: nothing here says how long a memory lasts.
    expect(within(group).queryByText(/天|个月|年|保留|过期/)).not.toBeInTheDocument();
    await user.click(within(group).getByRole("button", { name: "打开记忆胶囊" }));
    expect(await screen.findByText("记忆胶囊页")).toBeInTheDocument();
  });

  it("changes the password in place under its row", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "修改" }));
    const form = screen.getByRole("form", { name: "修改密码" });
    await user.type(within(form).getByLabelText("当前密码"), "old-password-1");
    await user.type(within(form).getByLabelText("新密码"), "short");
    expect(within(form).getAllByText("至少 6 位").length).toBeGreaterThan(0);
    await user.clear(within(form).getByLabelText("新密码"));
    await user.type(within(form).getByLabelText("新密码"), "new123");
    await user.type(within(form).getByLabelText("再输一次新密码"), "new123");
    await user.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(mocks.changeWebPassword).toHaveBeenCalledWith("old-password-1", "new123"));
    expect(mocks.toastSuccess).toHaveBeenCalledWith("密码已更新");
    expect(screen.queryByRole("form", { name: "修改密码" })).not.toBeInTheDocument();
  });

  it("offers no password row where the identity provider owns the password", async () => {
    mocks.fetchWebAuthMethods.mockResolvedValue({ mode: "oidc" });
    open();
    await screen.findByText("cdss-access");
    await waitFor(() => expect(mocks.fetchWebAuthMethods).toHaveBeenCalled());
    expect(screen.queryByText("密码")).not.toBeInTheDocument();
  });

  it("keeps local password changes available to a local account in a mixed EviMed deployment", async () => {
    mocks.fetchWebAuthMethods.mockResolvedValue({ mode: "local", evimed: { account: { passwordLoginUrl: "/fixture/password-login" } } });
    open();
    expect(await screen.findByRole("button", { name: "修改" })).toBeInTheDocument();
  });

  it.each(["evimed", "oidc", "development", undefined])("does not offer a local password change to an account with authType %s", async authType => {
    mocks.fetchWebAuthMethods.mockResolvedValue({ mode: "local", evimed: { account: { passwordLoginUrl: "/fixture/password-login" } } });
    mocks.fetchWebMe.mockResolvedValue({ user: { id: "reader", name: "Team reader", ...(authType ? { authType } : {}) } });
    open();
    await screen.findByText("Team reader");
    expect(screen.queryByRole("button", { name: "修改" })).not.toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "修改密码" })).not.toBeInTheDocument();
    expect(mocks.changeWebPassword).not.toHaveBeenCalled();
  });

  it("keeps the account page open after a failed sign-out and permits a retry", async () => {
    mocks.logoutWeb.mockRejectedValueOnce(new Error("Fixture network unavailable"));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "退出" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("无法退出登录")));
    expect(screen.queryByText("登录页")).not.toBeInTheDocument();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "退出" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "退出" }));
    expect(await screen.findByText("登录页")).toBeInTheDocument();
    expect(mocks.logoutWeb).toHaveBeenCalledTimes(2);
  });

  it("signs out and leaves for the login page", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "退出" }));
    await waitFor(() => expect(mocks.logoutWeb).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("登录页")).toBeInTheDocument();
  });

  it("exports the account's archive", async () => {
    open();
    await screen.findByText("cdss-access");
    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(mocks.exportWebAccount).toHaveBeenCalledTimes(1));
    expect(mocks.toastSuccess).toHaveBeenCalledWith("已导出");
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it("deletes the account only as a destructive text action that asks for the exact account id", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText("cdss-access");
    const remove = screen.getByRole("button", { name: "删除" });
    expect(remove).toHaveClass("text-danger");
    await user.click(remove);
    const form = screen.getByRole("form", { name: "删除账户" });
    expect(within(form).getByText("将删除账户及全部项目，不可恢复。")).toBeInTheDocument();
    const confirm = within(form).getByRole("button", { name: "删除账户" });
    expect(confirm).toBeDisabled();
    await user.type(within(form).getByLabelText("输入账户 ID“alice”确认"), "alice-other");
    expect(confirm).toBeDisabled();
    await user.clear(within(form).getByLabelText("输入账户 ID“alice”确认"));
    await user.type(within(form).getByLabelText("输入账户 ID“alice”确认"), "alice");
    await user.type(within(form).getByLabelText("当前密码（如需要）"), "secret-password");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(mocks.deleteWebAccount).toHaveBeenCalledWith("alice", "secret-password"));
    expect(mocks.toastSuccess).toHaveBeenCalledWith("账户已删除");
    expect(await screen.findByText("登录页")).toBeInTheDocument();
  });
});
