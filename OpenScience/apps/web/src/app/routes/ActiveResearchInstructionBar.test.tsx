// UX-research-note-optimistic: a note to the research team appears as it is sent; a refusal takes it back into the box with the
// reason, and an answer that never came leaves it in the list, not yet confirmed.
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import { InstructionBar } from "./ActiveResearchPage";

function mount(onSend: (text: string) => Promise<void>) {
  return render(<MemoryRouter><InstructionBar notes={[]} replying={false} about={null} onClearAbout={() => {}} onSend={onSend} /></MemoryRouter>);
}

it("shows the note in the list before the server answers and clears the box", async () => {
  const user = userEvent.setup();
  let finish!: () => void;
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  mount(onSend);
  await user.type(screen.getByLabelText("对课题组说"), "再算一次下限");
  await user.click(screen.getByRole("button", { name: "发送" }));
  expect(screen.getByRole("list", { name: "你说过的" })).toHaveTextContent("再算一次下限");
  expect(screen.getByText("正在送达")).toBeInTheDocument();
  expect(screen.getByLabelText("对课题组说")).toHaveValue("");
  await act(async () => { finish(); });
  expect(screen.queryByText("正在送达")).not.toBeInTheDocument();
});

it("takes a refused note out of the list and puts the words back in the box with the reason", async () => {
  const user = userEvent.setup();
  mount(() => Promise.reject(new WebApiError("refused", { status: 409, code: null })));
  await user.type(screen.getByLabelText("对课题组说"), "再算一次下限");
  await user.click(screen.getByRole("button", { name: "发送" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByLabelText("对课题组说")).toHaveValue("再算一次下限");
  expect(screen.queryByText("正在送达")).not.toBeInTheDocument();
});

it("keeps a note whose answer never came, marked as not yet confirmed, and never says it failed", async () => {
  const user = userEvent.setup();
  mount(() => Promise.reject(new WebApiError("request_timeout", { status: 0, code: "request_timeout" })));
  await user.type(screen.getByLabelText("对课题组说"), "再算一次下限");
  await user.click(screen.getByRole("button", { name: "发送" }));
  expect(await screen.findByText(/没有收到送达结果/)).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "你说过的" })).toHaveTextContent("再算一次下限");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
