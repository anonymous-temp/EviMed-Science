import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DailyArchiveCalendar } from "./DailyArchiveCalendar";

const issue = (day: string, itemCount = 24) => ({ day, itemCount, title: null, generatedAt: null });
const archive = [issue("2026-11-28"), issue("2026-11-25"), issue("2026-11-18"), issue("2025-12-31")];

describe("selecting a published daily in the archive", () => {
  it("shows the current full date and a scrollable list of published dates with keyboard navigation", async () => {
    const user = userEvent.setup();
    const onDay = vi.fn();
    render(<DailyArchiveCalendar index={archive} current="2026-11-28" onDay={onDay} />);
    const trigger = screen.getByRole("button", { name: "选择日期：2026年11月28日 周六" });
    expect(trigger).toHaveTextContent("2026年11月28日 周六");
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "选择简报日期" });
    const list = within(dialog).getByRole("list", { name: "往期日报" });
    expect(list.parentElement).toHaveClass("overflow-y-auto");
    expect(within(list).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "2026年11月28日 周六，24 条", "2026年11月25日 周三，24 条", "2026年11月18日 周三，24 条", "2025年12月31日 周三，24 条",
    ]);
    const selected = within(list).getByRole("button", { name: "2026年11月28日 周六，24 条" });
    expect(selected).toHaveAttribute("aria-current", "date");
    await waitFor(() => expect(selected).toHaveFocus());
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(within(list).getByRole("button", { name: /^2026年11月18日/ })).toHaveFocus();
    await user.keyboard("{End}");
    expect(within(list).getByRole("button", { name: /^2025年12月31日/ })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(onDay).not.toHaveBeenCalled();
  });

  it("selects an issue, closes the list and reflects the selected date when the parent updates", async () => {
    const user = userEvent.setup();
    const onDay = vi.fn();
    const { rerender } = render(<DailyArchiveCalendar index={archive} current="2026-11-28" onDay={onDay} />);
    await user.click(screen.getByRole("button", { name: "选择日期：2026年11月28日 周六" }));
    await user.click(screen.getByRole("button", { name: "2025年12月31日 周三，24 条" }));
    expect(onDay.mock.calls).toEqual([["2025-12-31"]]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    rerender(<DailyArchiveCalendar index={archive} current="2025-12-31" onDay={onDay} />);
    expect(screen.getByRole("button", { name: "选择日期：2025年12月31日 周三" })).toHaveTextContent("2025年12月31日 周三");
    await user.click(screen.getByRole("button", { name: "选择日期：2025年12月31日 周三" }));
    const selected = screen.getByRole("button", { name: "2025年12月31日 周三，24 条" });
    expect(selected).toHaveFocus();
    await user.keyboard("{Home}{Escape}");
    await user.click(screen.getByRole("button", { name: "选择日期：2025年12月31日 周三" }));
    expect(screen.getByRole("button", { name: "2025年12月31日 周三，24 条" })).toHaveFocus();
  });

  it("reveals the selected date when the popover constrains the list after it opens", async () => {
    const user = userEvent.setup();
    let height = 1000;
    let resized: (() => void) | undefined;
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: () => void) {}
      observe(target: HTMLElement) { if (target.classList.contains("overflow-y-auto")) resized = this.callback; }
      disconnect() {}
    });
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("overflow-y-auto")) return new DOMRect(0, 100, 300, height);
      if (this.hasAttribute("data-calendar-focus")) {
        const scroller = this.closest("ul")?.parentElement;
        return new DOMRect(0, 500 - (scroller?.scrollTop ?? 0), 300, 44);
      }
      return new DOMRect();
    });
    try {
      render(<DailyArchiveCalendar index={archive} current="2025-12-31" onDay={vi.fn()} />);
      await user.click(screen.getByRole("button", { name: "选择日期：2025年12月31日 周三" }));
      const list = screen.getByRole("list", { name: "往期日报" }).parentElement!;
      expect(list.scrollTop).toBe(0);
      height = 120;
      resized?.();
      expect(list.scrollTop).toBe(362);
      expect(screen.getByRole("button", { name: "2025年12月31日 周三，24 条" })).toHaveFocus();
    } finally {
      geometry.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("distinguishes a deep-linked published issue from a requested day without an issue", async () => {
    const user = userEvent.setup();
    const props = { index: archive, onDay: vi.fn() };
    const { rerender } = render(<DailyArchiveCalendar {...props} current="2024-02-29" />);
    await user.click(screen.getByRole("button", { name: "选择日期：2024年2月29日 周四" }));
    expect(screen.getByRole("button", { name: "2024年2月29日 周四" })).toHaveAttribute("aria-current", "date");
    await user.keyboard("{Escape}");
    rerender(<DailyArchiveCalendar {...props} current={null} initialDay="2025-12-01" />);
    await user.click(screen.getByRole("button", { name: "选择日期：2025年12月1日 周一" }));
    expect(screen.getByRole("button", { name: /^2025年12月31日/ })).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("button", { name: /^2025年12月1日/ })).not.toBeInTheDocument();
  });

  it("keeps the list open and focuses newly loaded dates, including when the last page removes the load button", async () => {
    const user = userEvent.setup();
    const load = vi.fn();
    const props = { current: "2026-11-28", onDay: vi.fn() };
    const index = [archive[0]];
    const { rerender } = render(<DailyArchiveCalendar {...props} index={index} more={{ loading: false, load }} />);
    await user.click(screen.getByRole("button", { name: "选择日期：2026年11月28日 周六" }));
    await user.click(screen.getByRole("button", { name: "更早的日报" }));
    expect(load).toHaveBeenCalledTimes(1);
    rerender(<DailyArchiveCalendar {...props} index={index} more={{ loading: true, load }} />);
    expect(screen.getByRole("button", { name: "更早的日报" })).toHaveAttribute("aria-busy", "true");
    rerender(<DailyArchiveCalendar {...props} index={archive} more={null} />);
    expect(screen.getByRole("button", { name: /^2026年11月25日/ })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "更早的日报" })).not.toBeInTheDocument();
    expect(props.onDay).not.toHaveBeenCalled();
  });
});
