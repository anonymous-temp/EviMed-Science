import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { FrontierHotEvent, FrontierHotWindow } from "@/lib/frontierClient";
import { frontierRingSnapshot } from "./frontierRingSnapshot";
import { FrontierObservatory } from "./FrontierObservatory";

const event = (rank: number, overrides: Partial<FrontierHotEvent> = {}): FrontierHotEvent => ({
  rank, id: `event-${rank}`, title: `热点 ${rank}`, latest: null, sourceCount72h: 2, reportCount: 3,
  primary: null, hasPrimary: false, firstAt: null, lastAt: null, status: "developing", heat: 50 - rank,
  rankChange: null, badge: null, trend: null, period: null, ...overrides,
});

function mount(overrides: Partial<Parameters<typeof FrontierObservatory>[0]> = {}) {
  const onOpenHot = vi.fn();
  const props = { view: "selected" as const, events: [], sourceCount: 8, onOpenHot, window: "current" as const, state: "empty" as const, ...overrides };
  const result = render(<MemoryRouter><FrontierObservatory {...props} /></MemoryRouter>);
  return { ...result, onOpenHot };
}

describe("前沿观测台", () => {
  it("links the supplied top three events and shows only supplied heat", () => {
    const events = [event(1, { id: "first/one", heat: 42 }), event(2, { heat: null }), event(3), event(4)];
    mount({ events, state: "ready" });
    const region = screen.getByRole("region", { name: "前沿观测台" });
    const rows = within(within(region).getByRole("list", { name: "热点前三" })).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByRole("link", { name: /热点 1/ })).toHaveAttribute("href", "/app/frontier/events/first%2Fone");
    expect(rows[0]).toHaveTextContent("42 热度");
    expect(rows[1]).not.toHaveTextContent("热度");
    expect(within(region).queryByRole("link", { name: /热点 4/ })).not.toBeInTheDocument();
    expect(within(region).getByText("8 个信息来源")).toBeInTheDocument();
  });

  it.each<[FrontierHotWindow, string]>([
    ["current", "当前热点"], ["week", "本周热点"], ["month", "本月热点"],
  ])("labels the %s ranking with its period", (window, label) => {
    mount({ view: "hot", window, events: [event(1)], state: "ready" });
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "探索热榜" })).not.toBeInTheDocument();
  });

  it.each([
    ["loading", "正在读取热点"], ["error", "热点暂时无法读取"], ["empty", "暂无热点数据"],
  ] as const)("describes the %s state without inventing events", (state, message) => {
    mount({ state });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "热点前三" })).not.toBeInTheDocument();
  });

  it("opens the hot view from the curated feed", async () => {
    const { onOpenHot } = mount();
    await userEvent.click(screen.getByRole("button", { name: "探索热榜" }));
    expect(onOpenHot).toHaveBeenCalledOnce();
  });

  it("keeps first-seen order across reranking and pulses a new report only after the first board", () => {
    const first = event(1, { trend: [{ at: "2026-11-30T06:00:00Z", heat: null }] });
    const second = event(2);
    const initial = frontierRingSnapshot([first, second]);
    expect(initial.pulse).toBeNull();
    expect(initial.signals[0].trend).toEqual([null]);
    const reranked = frontierRingSnapshot([second, first], initial);
    expect(reranked.signals[1].order).toBe(initial.signals[0].order);
    expect(reranked.pulse).toBeNull();
    const updated = frontierRingSnapshot([second, { ...first, reportCount: 4 }], reranked);
    expect(updated.pulse?.id).toBe(first.id);
  });
});
