import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserFeedbackWidget } from "./UserFeedbackWidget";

const feedbackApi = vi.hoisted(() => ({
  submitUserFeedback: vi.fn(),
  listMyUserFeedback: vi.fn(),
}));

vi.mock("@/lib/userFeedbackClient", async (original) => ({
  ...await original<typeof import("@/lib/userFeedbackClient")>(),
  submitUserFeedback: feedbackApi.submitUserFeedback,
  listMyUserFeedback: feedbackApi.listMyUserFeedback,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("UserFeedbackWidget", () => {
  it("opens from the bottom-right entry with humble intro, email contact, submission form, and switches to personal history", async () => {
    feedbackApi.submitUserFeedback.mockResolvedValue({
      id: "ufb_001",
      userId: "u1",
      userName: "测试用户",
      category: "experience",
      content: "希望首页按钮间距再宽松一些。",
      contact: "13800138000",
      pagePath: "/app/home",
      attachments: [],
      status: "open",
      operatorNote: "",
      handledBy: null,
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T09:00:00.000Z",
    });

    render(
      <MemoryRouter initialEntries={["/app/home"]}>
        <UserFeedbackWidget />
      </MemoryRouter>,
    );

    const trigger = screen.getByRole("button", { name: "意见反馈" });
    fireEvent.click(trigger);

    expect(screen.getByText(/产品仍在打磨，诚恳期待/)).toBeInTheDocument();
    expect(screen.queryByText(/sentumhealth\.com/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /复制邮箱/ })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveClass("ufb-dialog");

    fireEvent.click(screen.getByRole("radio", { name: /体验不足/ }));
    fireEvent.change(screen.getByLabelText("详细描述"), {
      target: { value: "希望首页按钮间距再宽松一些。" },
    });
    fireEvent.change(screen.getByLabelText("联系方式（选填）"), {
      target: { value: "13800138000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交反馈" }));

    await waitFor(() => expect(feedbackApi.submitUserFeedback).toHaveBeenCalledWith({
      category: "experience",
      content: "希望首页按钮间距再宽松一些。",
      contact: "13800138000",
      pagePath: "/app/home",
      attachments: [],
    }));

    expect(await screen.findByText("希望首页按钮间距再宽松一些。")).toBeInTheDocument();
    expect(screen.queryByText("待处理")).not.toBeInTheDocument();
  });

  it("loads existing personal history including operator reply notes", async () => {
    feedbackApi.listMyUserFeedback.mockResolvedValue({
      total: 1,
      items: [{
        id: "ufb_002",
        userId: "u1",
        userName: "测试用户",
        category: "bug",
        content: "上传大表格偶发卡住。",
        contact: "",
        pagePath: "/app/files",
        attachments: [],
        status: "resolved",
        operatorNote: "已修复并在今天上线，感谢反馈！",
        handledBy: "ops",
        createdAt: "2026-12-06T09:00:00.000Z",
        updatedAt: "2026-12-07T09:00:00.000Z",
      }],
    });

    render(
      <MemoryRouter initialEntries={["/app/files"]}>
        <UserFeedbackWidget />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "意见反馈" }));
    fireEvent.click(screen.getByRole("radio", { name: "我的反馈" }));

    expect(await screen.findByText("上传大表格偶发卡住。")).toBeInTheDocument();
    expect(screen.getByText("已修复并在今天上线，感谢反馈！")).toBeInTheDocument();
    expect(screen.queryByText("已解决")).not.toBeInTheDocument();
  });
});
