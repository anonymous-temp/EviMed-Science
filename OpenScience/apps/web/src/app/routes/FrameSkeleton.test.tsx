import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameSkeleton } from "./RuntimeUiFrame";

// UX-16: a cold open takes 48–132 s; the person is told what to expect, with no list of steps.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("UX-16 the opening cover", () => {
  it("says only 「正在打开」 at first, an expectation at 15 s and 「比平时慢，仍在打开」 at 90 s", () => {
    render(<FrameSkeleton />);
    expect(screen.getByText("正在打开")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(14_999); });
    expect(screen.queryByText("首次打开通常需要 1–2 分钟")).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByText("首次打开通常需要 1–2 分钟")).toBeInTheDocument();
    expect(screen.getByText("正在打开")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(75_000); });
    expect(screen.getByText("比平时慢，仍在打开")).toBeInTheDocument();
    expect(screen.queryByText("首次打开通常需要 1–2 分钟")).not.toBeInTheDocument();
    // Nothing else: no step names.
    expect(screen.getByRole("status").textContent).toBe("正在打开比平时慢，仍在打开");
  });

  it("leaves a caller's own line alone", () => {
    render(<FrameSkeleton line="正在读取" />);
    act(() => { vi.advanceTimersByTime(120_000); });
    expect(screen.getByRole("status").textContent).toBe("正在读取");
  });
});
