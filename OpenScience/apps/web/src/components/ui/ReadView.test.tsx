// UX-read-three-states: data, truly empty, and not read are three different screens; a failed read is never drawn as empty.
import { render, renderHook, screen, waitFor, act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useRead, type ReadState } from "@/lib/useRead";
import { ReadView } from "./ReadView";

const show = (state: ReadState<string[]>) => render(<ReadView state={state} what="分享链接" onRetry={vi.fn()} empty={<p>没有链接</p>}>{(rows) => <ul>{rows.map((row) => <li key={row}>{row}</li>)}</ul>}</ReadView>);

it("renders the data, the empty view, and the failure with its retry as three different things", () => {
  show({ kind: "data", data: ["一个"] }).unmount();
  show({ kind: "empty" });
  expect(screen.getByText("没有链接")).toBeInTheDocument();
  expect(screen.queryByText(/暂时读不到/)).toBeNull();
});

it("never shows the empty view for a failed read, and keeps what was read before under the failure", () => {
  const first = show({ kind: "failed", error: new Error("x") });
  expect(screen.getByText("暂时读不到分享链接。")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /重试/ })).toBeInTheDocument();
  expect(screen.queryByText("没有链接")).toBeNull();
  first.unmount();
  show({ kind: "failed", error: new Error("x"), previous: ["上次的"] });
  expect(screen.getByText("分享链接没有更新，显示上次读到的内容。")).toBeInTheDocument();
  expect(screen.getByText("上次的")).toBeInTheDocument();
});

it("useRead tells an empty answer from a failed one, and reads again on reload", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce([]).mockResolvedValueOnce(["a"]);
  const { result } = renderHook(() => useRead<string[]>(read, []));
  await waitFor(() => expect(result.current.state.kind).toBe("failed"));
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.state.kind).toBe("empty"));
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.state).toEqual({ kind: "data", data: ["a"] }));
  expect(read).toHaveBeenCalledTimes(3);
});
