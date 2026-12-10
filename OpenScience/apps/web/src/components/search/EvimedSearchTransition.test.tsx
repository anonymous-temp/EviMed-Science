import { queryContentStatus } from "@/test/contentStatus";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EvimedSearchTransition } from "./EvimedSearchTransition";

const now = new Date("2026-11-02T08:00:00Z").getTime();
const props = { category: "literature" as const, query: "高血压", onEdit: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  props.onEdit.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("waits for actual dispatch before counting elapsed time", () => {
  const view = render(<EvimedSearchTransition {...props} startedAt={null} />);
  expect(queryContentStatus()).toHaveTextContent("正在发起检索");
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:00");
  expect(vi.getTimerCount()).toBe(0);

  act(() => { vi.advanceTimersByTime(20_000); });
  expect(queryContentStatus()).toHaveTextContent("正在发起检索");
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:00");

  view.rerender(<EvimedSearchTransition {...props} startedAt={Date.now()} />);
  expect(queryContentStatus()).toHaveTextContent(/^等待检索结果$/);
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:00");
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:01");
});

it("measures elapsed time from the request timestamp rather than mounting or rerendering", () => {
  const startedAt = now - 65_000;
  const view = render(<EvimedSearchTransition {...props} startedAt={startedAt} />);
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 01:05");
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 01:06");

  view.rerender(<EvimedSearchTransition {...props} startedAt={startedAt} />);
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 01:06");
});

it("updates each second without live timer announcements and acknowledges a longer wait", () => {
  render(<EvimedSearchTransition {...props} startedAt={now} />);
  const timer = screen.getByRole("timer");
  expect(timer).toHaveAttribute("aria-live", "off");
  act(() => { vi.advanceTimersByTime(999); });
  expect(timer).toHaveTextContent("已等待 00:00");
  act(() => { vi.advanceTimersByTime(1); });
  expect(timer).toHaveTextContent("已等待 00:01");
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(timer).toHaveTextContent("已等待 00:11");
  expect(queryContentStatus()).toHaveTextContent(/^等待检索结果$/);
  act(() => { vi.advanceTimersByTime(1000); });
  expect(timer).toHaveTextContent("已等待 00:12");
  expect(queryContentStatus()).toHaveTextContent("仍在等待检索结果");
});

it("corrects elapsed time when the document becomes visible after timer throttling", () => {
  render(<EvimedSearchTransition {...props} startedAt={now} />);
  act(() => { vi.advanceTimersByTime(2000); });
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:02");

  vi.setSystemTime(now + 73_000);
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:02");
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 01:13");
  expect(queryContentStatus()).toHaveTextContent("仍在等待检索结果");
});

it("resets elapsed time and the long-wait message for a newly dispatched request", () => {
  const view = render(<EvimedSearchTransition {...props} startedAt={now - 65_000} />);
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 01:05");
  expect(queryContentStatus()).toHaveTextContent("仍在等待检索结果");

  view.rerender(<EvimedSearchTransition {...props} query="糖尿病" startedAt={now} />);
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:00");
  expect(queryContentStatus()).toHaveTextContent(/^等待检索结果$/);
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 00:01");
});

it("releases its clock when the pending view is unmounted", () => {
  const view = render(<EvimedSearchTransition {...props} startedAt={now} />);
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps an unresolved request pending without invented stages or percentage progress", () => {
  render(<EvimedSearchTransition {...props} startedAt={now} />);
  act(() => { vi.advanceTimersByTime(60_000); });
  const pending = screen.getByRole("region", { name: "正在检索文献" });
  expect(pending).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("timer")).toHaveTextContent("已等待 01:00");
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.queryByRole("list", { name: "查找流程" })).toBeNull();
  expect(pending).not.toHaveTextContent(/确认关键词|执行检索|展示结果|\d+\s*[%％]/);
  expect(props.onEdit).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "取消并修改" }));
  expect(props.onEdit).toHaveBeenCalledOnce();
});
