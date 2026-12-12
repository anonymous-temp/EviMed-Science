import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserFeedbackOpsCard } from "./UserFeedbackOpsCard";

const feedbackApi = vi.hoisted(() => ({
  listOpsUserFeedback: vi.fn(),
  updateOpsUserFeedback: vi.fn(),
}));

vi.mock("@/lib/userFeedbackClient", async (original) => ({
  ...await original<typeof import("@/lib/userFeedbackClient")>(),
  listOpsUserFeedback: feedbackApi.listOpsUserFeedback,
  updateOpsUserFeedback: feedbackApi.updateOpsUserFeedback,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("UserFeedbackOpsCard", () => {
  it("lists user feedback and lets an operator update status and reply note", async () => {
    const record = {
      id: "ufb_101",
      userId: "u-alice",
      userName: "Alice",
      category: "quality" as const,
      content: "引用列表里有一条年份显示错误。",
      contact: "alice@example.com",
      pagePath: "/app/chat/web-1",
      attachments: [],
      status: "open" as const,
      operatorNote: "",
      handledBy: null,
      createdAt: "2026-12-07T08:00:00.000Z",
      updatedAt: "2026-12-07T08:00:00.000Z",
    };
    feedbackApi.listOpsUserFeedback.mockResolvedValue({
      total: 1,
      items: [record],
      counts: { all: 1, open: 1, reviewing: 0, resolved: 0, closed: 0 },
    });
    feedbackApi.updateOpsUserFeedback.mockResolvedValue({
      ...record,
      status: "resolved",
      operatorNote: "已核对并修正参考文献年份解析。",
      handledBy: "Operator",
    });

    render(<UserFeedbackOpsCard />);

    expect(await screen.findByText("引用列表里有一条年份显示错误。")).toBeInTheDocument();
    expect(screen.getByText("联系方式：alice@example.com")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "处理或回复" }));
    fireEvent.change(screen.getByLabelText("处理状态"), { target: { value: "resolved" } });
    fireEvent.change(screen.getByLabelText("处理备注（用户可在“我的反馈”中看到）"), {
      target: { value: "已核对并修正参考文献年份解析。" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存更新" }));

    await waitFor(() => expect(feedbackApi.updateOpsUserFeedback).toHaveBeenCalledWith("ufb_101", {
      status: "resolved",
      operatorNote: "已核对并修正参考文献年份解析。",
    }));
    expect(await screen.findByText("已核对并修正参考文献年份解析。")).toBeInTheDocument();
  });
});
