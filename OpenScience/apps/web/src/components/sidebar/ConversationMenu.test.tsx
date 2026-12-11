// UX-14: rename and archive are drawn at once and taken back, with a word, when the server refuses; one
// request covers every turn of a conversation.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError, type WebAgentRun } from "@/lib/apiClient";
import { groupConversations } from "@/lib/conversations";
import { applyConversationOverlay, resetConversationOverlay } from "@/lib/conversationOverlay";
import { useToastStore } from "@/lib/toast";

const mocks = vi.hoisted(() => ({
  setWebConversationState: vi.fn(),
  renameWebAgentRun: vi.fn(),
  cancelWebAgentRun: vi.fn(),
  fetchWebMe: vi.fn(),
}));
vi.mock("@/lib/apiClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apiClient")>()),
  setWebConversationState: mocks.setWebConversationState,
  renameWebAgentRun: mocks.renameWebAgentRun,
  cancelWebAgentRun: mocks.cancelWebAgentRun,
  fetchWebMe: mocks.fetchWebMe,
}));

import { ConversationMenu } from "./ConversationMenu";

const run = (id: string, over: Partial<WebAgentRun> = {}): WebAgentRun => ({
  id, sessionId: "web-1", status: "succeeded", mode: "open-domain", agentId: null, errorCode: null, question: "阿司匹林", title: "阿司匹林",
  createdAt: "2026-12-11T01:00:00Z", startedAt: "2026-12-11T01:00:00Z", finishedAt: "2026-12-11T01:05:00Z", artifacts: [], ...over,
} as unknown as WebAgentRun);

function mount() {
  const [conversation] = groupConversations([run("run_1"), run("run_2", { createdAt: "2026-12-11T02:00:00Z", startedAt: "2026-12-11T02:00:00Z", finishedAt: "2026-12-11T02:05:00Z" })]);
  return render(<MemoryRouter><ConversationMenu conversation={conversation} /></MemoryRouter>);
}

const refused = () => new WebApiError("refused", { status: 409, code: "illegal_state_transition" });
const timedOut = () => new WebApiError("request_timeout", { status: 0, code: "request_timeout" });

async function choose(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "“阿司匹林”的操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name }));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetConversationOverlay();
  useToastStore.setState({ toasts: [] });
  mocks.fetchWebMe.mockResolvedValue({ operator: false, features: {} });
});
afterEach(() => resetConversationOverlay());

describe("UX-14 archive", () => {
  it("hides the conversation before the request answers, in one request for the whole conversation, and offers 撤销", async () => {
    let finish!: () => void;
    mocks.setWebConversationState.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    mount();
    await choose("归档");
    expect(applyConversationOverlay([run("run_1")])).toHaveLength(0);
    expect(mocks.setWebConversationState).toHaveBeenCalledTimes(1);
    expect(mocks.setWebConversationState).toHaveBeenCalledWith("web-1", { archived: true });
    await act(async () => { finish(); await Promise.resolve(); });
    const toast = useToastStore.getState().toasts.at(-1);
    expect(toast?.message).toBe("已归档");
    mocks.setWebConversationState.mockResolvedValue(undefined);
    await act(async () => { toast?.action?.onClick(); await Promise.resolve(); });
    expect(mocks.setWebConversationState).toHaveBeenLastCalledWith("web-1", { archived: false });
    expect(applyConversationOverlay([run("run_1")])).toHaveLength(1);
  });

  it("puts the conversation back and says so when the server refuses", async () => {
    mocks.setWebConversationState.mockRejectedValue(refused());
    mount();
    await choose("归档");
    await waitFor(() => expect(useToastStore.getState().toasts.some((item) => item.tone === "error" && item.message.startsWith("没能归档，已放回"))).toBe(true));
    expect(applyConversationOverlay([run("run_1")])).toHaveLength(1);
  });
});

describe("UX-archive-timeout-unknown", () => {
  it("keeps the conversation archived on a timeout and says the result is not yet known, never 「没能归档」", async () => {
    mocks.setWebConversationState.mockRejectedValue(timedOut());
    mount();
    await choose("归档");
    await waitFor(() => expect(useToastStore.getState().toasts.some((item) => item.message.startsWith("没有收到归档的结果"))).toBe(true));
    expect(useToastStore.getState().toasts.some((item) => item.message.startsWith("没能归档"))).toBe(false);
    expect(applyConversationOverlay([run("run_1")])).toHaveLength(0);
  });
});

describe("UX-delete-waits-for-server", () => {
  it("keeps the row until the server confirms the delete, then removes it", async () => {
    let finish!: () => void;
    mocks.setWebConversationState.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    mount();
    await choose("删除");
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(mocks.setWebConversationState).toHaveBeenCalledWith("web-1", { deleted: true });
    expect(applyConversationOverlay([run("run_1")])).toHaveLength(1);
    await act(async () => { finish(); await Promise.resolve(); });
    await waitFor(() => expect(applyConversationOverlay([run("run_1")])).toHaveLength(0));
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe("已删除");
  });

  it("never removes the row when the server refuses or does not answer", async () => {
    for (const error of [refused(), timedOut()]) {
      resetConversationOverlay();
      mocks.setWebConversationState.mockRejectedValueOnce(error);
      const view = mount();
      await choose("删除");
      fireEvent.click(screen.getByRole("button", { name: "删除" }));
      await waitFor(() => expect(useToastStore.getState().toasts.length).toBeGreaterThan(0));
      expect(applyConversationOverlay([run("run_1")])).toHaveLength(1);
      view.unmount();
      useToastStore.setState({ toasts: [] });
    }
  });
});

describe("UX-14 rename", () => {
  async function rename(next: string) {
    await choose("重命名");
    const box = screen.getByLabelText("对话的新名称");
    fireEvent.change(box, { target: { value: next } });
    fireEvent.submit(box.closest("form")!);
  }

  it("shows the new name before the request answers", async () => {
    let finish!: (value: WebAgentRun) => void;
    mocks.renameWebAgentRun.mockImplementation(() => new Promise<WebAgentRun>((resolve) => { finish = resolve; }));
    mount();
    await rename("新的名称");
    expect(applyConversationOverlay([run("run_1")])[0].title).toBe("新的名称");
    await act(async () => { finish(run("run_1", { title: "新的名称" })); await Promise.resolve(); });
    expect(applyConversationOverlay([run("run_1", { title: "新的名称" })])[0].title).toBe("新的名称");
  });

  it("restores the old name with 「名称没有改成功，已恢复原名」 when refused", async () => {
    mocks.renameWebAgentRun.mockRejectedValue(refused());
    mount();
    await rename("新的名称");
    await waitFor(() => expect(useToastStore.getState().toasts.some((item) => item.message.startsWith("名称没有改成功，已恢复原名"))).toBe(true));
    expect(applyConversationOverlay([run("run_1")])[0].title).toBe("阿司匹林");
  });
});
