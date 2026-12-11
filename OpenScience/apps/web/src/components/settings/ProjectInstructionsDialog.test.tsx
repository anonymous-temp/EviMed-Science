import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectInstructionsDialog } from "./ProjectInstructionsDialog";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/lib/apiClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/apiClient")>()),
  getWebProjectInstructions: mocks.get,
  saveWebProjectInstructions: mocks.save,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toastSuccess, error: vi.fn() } }));

function renderDialog(onClose = vi.fn()) {
  render(<MemoryRouter><ProjectInstructionsDialog projectId="p1" projectLabel="心衰研究" onClose={onClose} /></MemoryRouter>);
  return onClose;
}

describe("ProjectInstructionsDialog", () => {
  beforeEach(() => {
    mocks.get.mockReset();
    mocks.save.mockReset();
    mocks.toastSuccess.mockReset();
  });

  it("reads the saved instructions, saves the edit and closes", async () => {
    mocks.get.mockResolvedValue({ text: "回答用中文。\n", updatedAt: "2026-12-11T00:00:00.000Z", maxBytes: 32768 });
    mocks.save.mockResolvedValue({ text: "回答用中文。\n表格保留两位小数。\n", updatedAt: "2026-12-11T01:00:00.000Z", maxBytes: 32768 });
    const onClose = renderDialog();
    const field = await screen.findByLabelText("这个项目里每次对话开头都会带上的说明");
    expect((field as HTMLTextAreaElement).value).toBe("回答用中文。\n");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    fireEvent.change(field, { target: { value: "回答用中文。\n表格保留两位小数。" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith("p1", "回答用中文。\n表格保留两位小数。"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.toastSuccess).toHaveBeenCalledWith("项目说明已保存，之后开始的对话会带上它。");
  });

  it("a failed read is said with a retry, never shown as an empty text a save would overwrite", async () => {
    mocks.get.mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce({ text: "既有说明\n", updatedAt: null, maxBytes: 32768 });
    renderDialog();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByLabelText("这个项目里每次对话开头都会带上的说明")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    const field = await screen.findByLabelText("这个项目里每次对话开头都会带上的说明");
    expect((field as HTMLTextAreaElement).value).toBe("既有说明\n");
  });

  it("past the budget the save is not offered", async () => {
    mocks.get.mockResolvedValue({ text: "", updatedAt: null, maxBytes: 10 });
    renderDialog();
    const field = await screen.findByLabelText("这个项目里每次对话开头都会带上的说明");
    fireEvent.change(field, { target: { value: "超出上限的一段说明" } });
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
