import { measurement } from "@/lib/measurement";
import { Freshness } from "./Freshness";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { TOOLTIP_DELAYS } from "@evimed/design-tokens";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ChartCard, LegendMark } from "./ChartCard";
import { DataTable, InlineBar, drawnColumns } from "./DataTable";
import { Delta, deltaSense } from "./Delta";
import { ProgressRail } from "./ProgressRail";
import { SeverityBadge } from "./SeverityBadge";
import { BulletBar, StatBand, StatTile } from "./StatTile";
import { HeatGrid } from "@/components/charts/HeatGrid";
import { ShareBar } from "@/components/charts/ShareBar";

/**
 * The data-page primitives. They are the reference implementation the Vue side
 * copies, so what is asserted here is their contract: the states each one
 * carries, and the three honesty rules a dashboard can most easily break —
 * a change inside the noise is 「持平」, a rival is never the brand colour, and
 * a column nothing fills is not drawn.
 */

describe("Delta", () => {
  it("reads a change inside the fluctuation band as 持平, with no arrow", () => {
    expect(deltaSense(2, { noise: 3 })).toBe("flat");
    render(<Delta value={2} noise={3} />);
    expect(screen.getByText("持平")).toBeInTheDocument();
    expect(screen.queryByText("▲")).not.toBeInTheDocument();
  });

  it("says the direction three ways: a shape, a colour and a word", () => {
    const { container } = render(<Delta value={8} unit="point" />);
    expect(screen.getByText("▲")).toBeInTheDocument();
    expect(screen.getByText("上升个百分点")).toHaveClass("sr-only");
    expect(container.querySelector("[data-delta='up']")).toHaveClass("text-accent");
  });

  it("follows the metric's own direction: a fall in a 「越低越好」 metric is an improvement", () => {
    expect(deltaSense(-2, { polarity: "down" })).toBe("up");
    const { container } = render(<Delta value={-2} polarity="down" />);
    expect(container.querySelector("[data-delta='up']")).toHaveClass("text-accent");
    expect(screen.getByText("▼")).toBeInTheDocument();
  });

  it("renders nothing when there is no second reading to compare", () => {
    const { container } = render(<Delta value={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("spends red only where the worsening is a clinical one", () => {
    const plain = render(<Delta value={-5} />);
    expect(plain.container.querySelector("[data-delta='down']")).toHaveClass("text-text-2");
    plain.unmount();
    const safety = render(<Delta value={-5} tone="safety" />);
    expect(safety.container.querySelector("[data-delta='down']")).toHaveClass("text-danger");
  });
});

describe("StatTile", () => {
  it("carries the number, its unit, its rank, its change and its target", () => {
    render(
      <StatTile
        label="综合可见度"
        reading={measurement(61, "/ 100", "示例读数")}

        rank="第 3 / 6"
        delta={<Delta value={17} />}
        note="较基线 · 目标 65"
        hint="61，264 次回答"
        lead
      />,
    );
    const tile = screen.getByRole("group", { name: "综合可见度" });
    expect(tile).toHaveTextContent("61");
    expect(tile).toHaveTextContent("第 3 / 6");
    expect(tile).toHaveTextContent("较基线 · 目标 65");
    // The sample is a tooltip, never a printed line in the tile.
    expect(tile).toHaveAccessibleDescription("61，264 次回答");
    expect(tile).not.toHaveTextContent("264 次回答");
    // The leading tile is first, at the band's own metric rung: a 40 px figure was a sixth pair on a data page (owner, 2026-10-19).
    expect(within(tile).getByText("61")).toHaveClass("text-metric");
    expect(within(tile).getByText("61")).not.toHaveClass("text-metric-lg");
  });

  // R1 P2-5: a screen reader was told 「观测时间未知」 on every tile, or the raw ISO text; a time that is not known is not mentioned.
  it("gives a screen reader the scope, and the observation time in Beijing time only when there is one", () => {
    const { rerender } = render(<StatTile label="提及率" reading={measurement(31, "%", "最近一轮", "2026-09-26T08:00:00Z")} />);
    expect(screen.getByRole("group", { name: "提及率" })).toHaveTextContent("范围：最近一轮 · 观测于 2026/9/26 16:00:00");
    expect(screen.getByRole("group", { name: "提及率" })).not.toHaveTextContent("T08:00");
    rerender(<StatTile label="提及率" reading={measurement(31, "%", "最近一轮")} />);
    expect(screen.getByRole("group", { name: "提及率" })).toHaveTextContent("范围：最近一轮");
    expect(screen.getByRole("group", { name: "提及率" })).not.toHaveTextContent(/未知|观测/);
  });

  // 2026-10-27, the memory section's clickability grammar: a tile that is a door to a list is pressed as a whole, the figure stays ink, and the mark at
  // its end says where it goes (› here, ↗ out of the section).
  it("is pressed as a whole when it is a door: one link named for its number, an ink figure, a mark at its end, no link in the figure", async () => {
    const onOpen = vi.fn();
    render(
      <MemoryRouter>
        <StatBand label="五个数字" columns={3} separate>
          <StatTile whole label="关于你" reading={measurement(23, "", "示例")} to="/app/memory?tab=self" note="近 30 天 +11" />
          <StatTile whole leaves label="知识" reading={measurement(14, "", "示例")} to="/app/files" />
          <StatTile whole label="收到的" reading={measurement(6, "", "示例")} onOpen={onOpen} />
        </StatBand>
      </MemoryRouter>,
    );
    const about = screen.getByRole("link", { name: "关于你 23，查看" });
    expect(about).toHaveAttribute("href", "/app/memory?tab=self");
    expect(about).toHaveTextContent("近 30 天 +11");
    expect(about).toHaveClass("rounded", "hover:bg-surface-2");
    expect(about.querySelector("[data-stat-value]")).toHaveClass("text-text");
    expect(about.querySelector("[data-stat-value]")).not.toHaveClass("text-accent");
    expect(about.querySelector("a, button")).toBeNull();
    expect(about.querySelector("svg.lucide-chevron-right")).not.toBeNull();
    expect(screen.getByRole("link", { name: "知识 14，查看" }).querySelector("svg.lucide-arrow-up-right")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "收到的 6，查看" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("draws a band of separate tiles as cards of one frame, and a tile that is not a door as it always was", () => {
    const { container } = render(
      <StatBand label="三个数字" columns={3} separate>
        <StatTile label="记忆" reading={measurement(7, "", "示例")} />
      </StatBand>,
    );
    const grid = container.querySelector("section > div")!;
    // No hairline between cells: each tile is a card of the frame every card of a data page has.
    expect(grid.className).not.toMatch(/border-l|border-t/);
    expect(grid.className).toContain("[&>*]:rounded-card");
    expect(screen.getByRole("group", { name: "记忆" })).toBeInTheDocument();
  });

  it("has a skeleton of its own, and says a missing number in words", () => {
    const { container, rerender } = render(<StatTile label="引用命中率" reading={{ kind: "loading" }} />);
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
    rerender(<StatTile label="引用命中率" reading={{ kind: "unmeasured", reason: "样本不足" }} />);
    expect(screen.getByRole("group", { name: "引用命中率" })).toHaveTextContent("样本不足");
  });

  // axe `heading-order`, 2026-10-07 audit B-04: the tile's label was an <h3> in a <section>, so every tile was a landmark and the
  // outline went from the page title to level three. A tile is data: a named group, its label a paragraph.
  it("is a named group whose label is not a heading, so it takes no place in the page's outline", () => {
    render(<StatTile label="品牌提及率" reading={measurement(43, "%", "示例读数")} />);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "品牌提及率" })).toHaveTextContent("品牌提及率");
  });

  it("has a dense variant for a band of small counts: padded and sized down on a phone only, the ordinary tile from sm up", () => {
    const { rerender } = render(<StatTile label="可发布" reading={measurement(37, "", "示例读数")} />);
    const ordinary = screen.getByRole("group", { name: "可发布" });
    expect(ordinary).toHaveClass("p-4");
    expect(ordinary.className).not.toMatch(/max-sm:/);
    expect(within(ordinary).getByText("37").className).not.toMatch(/max-sm:/);
    rerender(<StatTile label="可发布" reading={measurement(37, "", "示例读数")} dense />);
    const dense = screen.getByRole("group", { name: "可发布" });
    // The base classes are unchanged, so from `sm` up it is the same tile.
    expect(dense).toHaveClass("p-4", "max-sm:p-3");
    expect(within(dense).getByText("37")).toHaveClass("text-metric", "max-sm:text-heading");
    // A leading metric and a word standing in for a number keep their own sizes.
    rerender(<StatTile label="可发布" reading={measurement(37, "", "示例读数")} dense lead />);
    expect(within(screen.getByRole("group", { name: "可发布" })).getByText("37")).not.toHaveClass("max-sm:text-heading");
    rerender(<StatTile label="可发布" reading={{ kind: "unmeasured", reason: "未测" }} dense />);
    expect(within(screen.getByRole("group", { name: "可发布" })).getByText("未测")).not.toHaveClass("max-sm:text-heading");
  });

  it("puts a dense band two tiles to a row on a phone, and leaves every other band in one column", () => {
    const { rerender } = render(<StatBand label="本周" columns={4}><StatTile label="A" reading={measurement(1, "", "示例读数")} /></StatBand>);
    const grid = () => screen.getByRole("region", { name: "本周" }).firstElementChild as HTMLElement;
    expect(grid()).toHaveClass("grid-cols-1", "sm:grid-cols-2", "lg:grid-cols-4");
    rerender(<StatBand label="本周" columns={4} dense><StatTile label="A" reading={measurement(1, "", "示例读数")} dense /></StatBand>);
    expect(grid()).toHaveClass("grid-cols-2", "sm:grid-cols-2", "lg:grid-cols-4");
    expect(grid()).not.toHaveClass("grid-cols-1");
  });

  // R19 live walk: two tiles of four columns drew the dividers' grey ground as a block where the tiles ran out. The lines are the
  // tiles' own now, and a band of two or three has the columns of that many.
  it("shows no ground where a row runs out of tiles, and spreads two or three tiles over two or three columns", () => {
    const { rerender } = render(<StatBand label="本周" columns={2}><StatTile label="A" reading={measurement(1, "", "示例读数")} /><StatTile label="B" reading={measurement(2, "", "示例读数")} /></StatBand>);
    const grid = () => screen.getByRole("region", { name: "本周" }).firstElementChild as HTMLElement;
    expect(grid()).toHaveClass("bg-surface", "sm:grid-cols-2");
    expect(grid()).not.toHaveClass("bg-border");
    expect(grid()).not.toHaveClass("gap-px");
    expect(grid().className).toContain("[&>*]:border-l");
    rerender(<StatBand label="本周" columns={3}><StatTile label="A" reading={measurement(1, "", "示例读数")} /><StatTile label="B" reading={measurement(2, "", "示例读数")} /><StatTile label="C" reading={measurement(3, "", "示例读数")} /></StatBand>);
    expect(grid()).toHaveClass("sm:grid-cols-3");
  });

  it("declares the band's denominator once, under the band", () => {
    render(
      <StatBand label="本轮指标" columns={4} footnote="按 4 个引擎、264 次有效回答计算">
        <StatTile label="A" reading={measurement(1, "", "示例读数")} />
        <StatTile label="B" reading={measurement(2, "", "示例读数")} />
      </StatBand>,
    );
    expect(within(screen.getByRole("region", { name: "本轮指标" })).getAllByText(/次有效回答计算/)).toHaveLength(1);
  });

  it("associates visible scientific disclosures with their own figures", () => {
    render(<>
      <StatBand label="本轮指标" footnote="按 4 个引擎、178 次有效回答计算 · DeepSeek 本轮未测：探测暂停"><StatTile label="提及率" reading={measurement(31, "%", "示例读数")} /></StatBand>
      <StatBand label="未知指标" footnote="事实准确率、引用命中率、检索触发率这一轮没有读数"><StatTile label="事实准确率" reading={{ kind: "unmeasured", reason: "—" }} /></StatBand>
      <StatBand label="无注释"><StatTile label="数量" reading={measurement(2, "", "示例读数")} /></StatBand>
    </>);
    const measured = screen.getByRole("region", { name: "本轮指标" });
    const unknown = screen.getByRole("region", { name: "未知指标" });
    expect(measured).toHaveAccessibleDescription("按 4 个引擎、178 次有效回答计算 · DeepSeek 本轮未测：探测暂停");
    expect(unknown).toHaveAccessibleDescription("事实准确率、引用命中率、检索触发率这一轮没有读数");
    expect(measured.getAttribute("aria-describedby")).not.toBe(unknown.getAttribute("aria-describedby"));
    expect(within(measured).getByText(/178 次有效回答/)).toBeVisible();
    expect(within(unknown).getByText(/这一轮没有读数/)).toHaveAttribute("data-note");
    expect(screen.getByRole("region", { name: "无注释" })).not.toHaveAttribute("aria-describedby");
  });

  it("puts the target and the leading rival on the same measure as the value", () => {
    const { container } = render(<BulletBar label="综合可见度" value={61} target={65} targetLabel="目标 65" rival={72} rivalLabel="诺和盈 72" />);
    expect(screen.getByRole("img", { name: "综合可见度 61，目标 65，诺和盈 72" })).toBeInTheDocument();
    expect((container.querySelector("[data-bullet-target]") as HTMLElement).style.left).toBe("65%");
    expect((container.querySelector("[data-bullet-rival]") as HTMLElement).style.left).toBe("72%");
  });
});

describe("SeverityBadge", () => {
  it("says the grade, its colour and its consequence", () => {
    vi.useFakeTimers();
    try {
      render(<SeverityBadge level="S3" />);
      const badge = screen.getByText(/S3/);
      expect(badge).toHaveClass("bg-severity-s3");
      // A screen reader hears the consequence with the grade…
      expect(badge).toHaveTextContent("可致暂时伤害");
      // …and the pointer gets it as the Tooltip primitive, not the browser's title.
      expect(badge).not.toHaveAttribute("title");
      fireEvent.pointerEnter(badge, { pointerType: "mouse" });
      act(() => { vi.advanceTimersByTime(TOOLTIP_DELAYS.show); });
      expect(screen.getByRole("tooltip", { hidden: true })).toHaveTextContent("可致暂时伤害");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the severity palette for potential consequences", () => {
    const { container } = render(<><SeverityBadge level="S2" /><SeverityBadge level="S1" /></>);
    expect(screen.getByText(/可能需要监测或干预/)).toBeInTheDocument();
    expect(container.querySelector("[data-severity='S2']")).toHaveClass("bg-severity-s2");
    expect(container.querySelector("[data-severity='S1']")).toHaveClass("bg-severity-s1");
  });
});

describe("ChartCard", () => {
  it("has the four states, and an empty chart is a sentence rather than a frame", () => {
    const retry = vi.fn();
    const { rerender, container } = render(<ChartCard title="可见度升到 61" state="loading" height={200}>x</ChartCard>);
    expect(container.querySelector(".animate-pulse")).not.toBeNull();

    rerender(<ChartCard title="可见度升到 61" state="empty" emptyText="还没有开始持续监测。">x</ChartCard>);
    expect(screen.getByText("还没有开始持续监测。")).toBeInTheDocument();
    expect(screen.queryByText("x")).not.toBeInTheDocument();

    rerender(<ChartCard title="可见度升到 61" state="error" errorMessage="读不到" onRetry={retry}>x</ChartCard>);
    expect(screen.getByRole("alert")).toHaveTextContent("读不到");

    rerender(<ChartCard title="可见度升到 61" footnote="按 4 个引擎计算">x</ChartCard>);
    expect(screen.getByRole("heading", { name: "可见度升到 61" })).toBeInTheDocument();
    expect(screen.getByText("按 4 个引擎计算")).toBeInTheDocument();
  });

  it("associates chart denominators only while their chart is drawn", () => {
    const note = "每格是提到我们的回答数 / 回答数";
    const { rerender } = render(<ChartCard title="引擎对比" footnote={note}>plot</ChartCard>);
    const card = () => screen.getByRole("heading", { name: "引擎对比" }).closest("section")!;
    expect(card()).toHaveAccessibleDescription(note);
    expect(screen.getByText(note)).toBeVisible();
    expect(screen.getByText(note)).toHaveAttribute("data-note");
    for (const state of ["loading", "empty", "error"] as const) {
      rerender(<ChartCard title="引擎对比" state={state} footnote={note}>plot</ChartCard>);
      expect(card()).not.toHaveAttribute("aria-describedby");
      expect(screen.queryByText(note)).not.toBeInTheDocument();
    }
    rerender(<ChartCard title="引擎对比" footnote={note}>plot</ChartCard>);
    expect(card()).toHaveAccessibleDescription(note);
  });

  it("retries from the card", async () => {
    const retry = vi.fn();
    render(<ChartCard title="t" state="error" errorMessage="读不到" onRetry={retry}>x</ChartCard>);
    await userEvent.click(screen.getByRole("button", { name: /重试/ }));
    expect(retry).toHaveBeenCalled();
  });

  it("marks a legend entry with the series it stands for", () => {
    const { container } = render(<LegendMark series="rival-1" color="var(--chart-rival-1)">诺和盈</LegendMark>);
    expect((container.querySelector("[data-legend-mark='rival-1']") as HTMLElement).style.background).toBe("var(--chart-rival-1)");
  });
});

describe("DataTable", () => {
  interface Row { id: string; name: string; rival: string | null; value: number; ours: boolean }
  const rows: Row[] = [
    { id: "a", name: "诺和盈", rival: null, value: 31, ours: false },
    { id: "b", name: "信尔美", rival: null, value: 15, ours: true },
  ];
  const columns = [
    { key: "name", header: "同类药", rowHeader: true, cell: (row: Row) => row.name },
    { key: "rival", header: "头部竞品", cell: (row: Row) => row.rival ?? "—", isEmpty: (row: Row) => !row.rival },
    { key: "value", header: "提及率", align: "right" as const, cell: (row: Row) => `${row.value}%` },
  ];

  it("does not draw a column that would be 「—」 in every row", () => {
    expect(drawnColumns(columns, rows).map((column) => column.key)).toEqual(["name", "value"]);
    render(<DataTable label="同类药" columns={columns} rows={rows} rowKey={(row) => row.id} />);
    const table = screen.getByRole("table", { name: "同类药" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["同类药", "提及率"]);
    expect(within(table).queryByText("—")).not.toBeInTheDocument();
  });

  it("draws a column as soon as one row fills it", () => {
    const filled = [rows[0], { ...rows[1], rival: "穆峰达 18%" }];
    expect(drawnColumns(columns, filled).map((column) => column.key)).toEqual(["name", "rival", "value"]);
  });

  it("marks our own row and gives every row a handle", () => {
    render(
      <DataTable
        label="同类药"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        highlight={(row) => row.ours}
        rowAttrs={(row) => ({ "data-rank-row": row.id })}
      />,
    );
    const ours = document.querySelector("[data-rank-row='b']") as HTMLElement;
    expect(ours).toHaveAttribute("data-row-ours");
    expect(ours).not.toHaveClass("bg-accent-soft");
    expect(ours.parentElement).toHaveClass("data-table-rows");
    expect(document.querySelector("[data-rank-row='a']")).not.toHaveAttribute("data-row-ours");
  });

  it("has the four states", async () => {
    const retry = vi.fn();
    const { rerender, container } = render(<DataTable label="t" columns={columns} rows={[]} rowKey={(row) => row.id} state="loading" />);
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
    rerender(<DataTable label="t" columns={columns} rows={[]} rowKey={(row) => row.id} emptyText="还没有数据。" />);
    expect(screen.getByText("还没有数据。")).toBeInTheDocument();
    rerender(<DataTable label="t" columns={columns} rows={rows} rowKey={(row) => row.id} state="error" errorMessage="读不到" onRetry={retry} />);
    await userEvent.click(within(screen.getByRole("note")).getByRole("button", { name: /重试/ }));
    expect(retry).toHaveBeenCalled();
  });

  // DESIGN.md: "tables scroll horizontally with the first column frozen" — and nothing did it (2026-10-07 audit B-03).
  describe("sideways", () => {
    it("freezes the row header at the left edge, with a ground of its own so what scrolls under it is covered", () => {
      render(<DataTable label="同类药" columns={columns} rows={rows} rowKey={(row) => row.id} highlight={(row) => row.ours} />);
      const table = screen.getByRole("table", { name: "同类药" });
      // Borders live on the cells: a collapsed border stays behind when a cell sticks.
      expect(table).toHaveClass("border-separate", "border-spacing-0");
      const [corner, last] = within(table).getAllByRole("columnheader");
      expect(corner).toHaveClass("sticky", "left-0", "z-sticky", "bg-bg");
      expect(last).not.toHaveClass("left-0");
      const [plain, ours] = within(table).getAllByRole("rowheader");
      expect(plain).toHaveClass("sticky", "left-0", "bg-bg");
      expect(ours, "the frozen cell also covers what scrolls beneath the corners of the highlight").toHaveClass("sticky", "left-0", "bg-bg");
      // The other cells scroll.
      for (const cell of within(table).getAllByRole("cell")) expect(cell).not.toHaveClass("sticky");
    });

    it("paints the card's ground when the table is on one", () => {
      render(<DataTable label="同类药" ground="surface" columns={columns} rows={rows} rowKey={(row) => row.id} />);
      const table = screen.getByRole("table", { name: "同类药" });
      expect(within(table).getAllByRole("columnheader")[0]).toHaveClass("bg-surface");
      expect(within(table).getAllByRole("rowheader")[0]).toHaveClass("bg-surface");
    });

    it("freezes nothing when no column is the row header, or when the row header is not the first column", () => {
      const plain = [{ key: "value", header: "提及率", cell: (row: Row) => `${row.value}%` }, { ...columns[0], key: "second" }];
      render(<DataTable label="无行头" columns={plain} rows={rows} rowKey={(row) => row.id} />);
      const table = screen.getByRole("table", { name: "无行头" });
      for (const cell of [...within(table).getAllByRole("rowheader"), ...within(table).getAllByRole("cell")]) expect(cell).not.toHaveClass("left-0");
    });

    it("scrolls in a labelled region a keyboard reaches, only while it overflows", () => {
      const { unmount } = render(<DataTable label="同类药" columns={columns} rows={rows} rowKey={(row) => row.id} />);
      expect(screen.queryByRole("region", { name: "同类药" }), "a table that fits is not another stop in the tab order").not.toBeInTheDocument();
      unmount();
      overflowing(() => {
        render(<DataTable label="同类药" columns={columns} rows={rows} rowKey={(row) => row.id} />);
        const region = screen.getByRole("region", { name: "同类药" });
        expect(region).toHaveAttribute("tabindex", "0");
        expect(region).toHaveClass("overflow-x-auto");
        expect(region).toContainElement(screen.getByRole("table", { name: "同类药" }));
      });
    });
  });

  it("paints an inline bar in the brand only when the row is ours", () => {
    const { container } = render(
      <>
        <InlineBar value={15} max={31} tone="own" label="信尔美 提及率" />
        <InlineBar value={31} max={31} tone="rival" label="诺和盈 提及率" />
      </>,
    );
    const [ours, rival] = [...container.querySelectorAll("[data-bar-tone]")];
    expect(ours.firstElementChild).toHaveClass("bg-accent");
    expect(rival.firstElementChild).not.toHaveClass("bg-accent");
  });
});

/** jsdom has no layout: say a box is 400 wide holding 900. */
function overflowing(run: () => void): void {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
  const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => 900 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
  try {
    run();
  } finally {
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollWidth", scroll); else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth;
    if (client) Object.defineProperty(HTMLElement.prototype, "clientWidth", client); else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
  }
}

describe("ProgressRail", () => {
  const steps = [
    { key: "evidence", name: "证据", note: "86 条事实", state: "done" as const, to: "/app/geo/g/plan" },
    { key: "content", name: "内容", note: "14/20", state: "active" as const },
    { key: "distribution", name: "投放", note: "待你确认预算", state: "waiting" as const },
    { key: "monitoring", name: "监测", state: "todo" as const },
  ];

  it("shows each step's state as a shape, a colour and a word, and what it produced", () => {
    render(<MemoryRouter><ProgressRail label="进度" steps={steps} /></MemoryRouter>);
    const rail = screen.getByRole("list", { name: "进度" });
    expect([...rail.querySelectorAll("[data-rail-step]")].map((step) => step.getAttribute("data-rail-state")))
      .toEqual(["done", "active", "waiting", "todo"]);
    expect(within(rail).getByText("86 条事实")).toBeInTheDocument();
    expect(within(rail).getByRole("link", { name: /证据/ })).toHaveAttribute("href", "/app/geo/g/plan");
    expect(within(rail).getByText("，等你")).toHaveClass("sr-only");
  });

  it("is not a progress bar, and never a second one", () => {
    render(<MemoryRouter><ProgressRail label="进度" steps={steps} /></MemoryRouter>);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("sets a word that stands in for a number smaller than a number", () => {
    // 「未测」 and 「样本不足」 are words, and a word at the 40 px metric rung
    // shouts a non-measurement louder than every measurement beside it. It is set at the section rung (18 / 600) — the page's own
    // heading pair — and not at a 20 / 600 of its own (R19.2).
    const { container, rerender } = render(<StatTile label="豆包" reading={{ kind: "unmeasured", reason: "未测" }} />);
    const word = container.querySelector("[data-stat-value]");
    expect(word).toHaveClass("text-section");
    expect(word).not.toHaveClass("text-heading");
    expect(word).not.toHaveClass("text-metric");
    expect(word).not.toHaveClass("text-metric-lg");
    rerender(<StatTile label="品牌提及率" reading={measurement(21, "%", "示例读数")} lead />);
    expect(container.querySelector("[data-stat-value]")).toHaveClass("text-metric");
  });

});

describe("HeatGrid sideways", () => {
  const props = {
    label: "引擎 × 指标",
    columns: [{ key: "a", header: "提及" }, { key: "b", header: "准确" }],
    rows: [
      { key: "kimi", header: "Kimi", cells: [{ value: 10, text: "10" }, { value: 30, text: "30" }] },
      { key: "off", header: "豆包", cells: [], unmeasured: "未测" },
    ],
  };

  it("freezes the row names at the left edge on the card's ground", () => {
    render(<HeatGrid {...props} />);
    const table = screen.getByRole("table", { name: "引擎 × 指标" });
    expect(within(table).getAllByRole("rowheader").map((header) => header.textContent)).toEqual(["Kimi", "豆包"]);
    for (const header of within(table).getAllByRole("rowheader")) expect(header).toHaveClass("sticky", "left-0", "bg-surface");
    // The corner is above the column heads that slide under it.
    expect(within(table).getAllByRole("columnheader")[0]).toHaveClass("sticky", "left-0", "z-sticky", "bg-surface");
    expect(within(table).getAllByRole("columnheader")[1]).not.toHaveClass("sticky");
  });

  it("sets every row name in the regular weight — a th is bold by default, a pair of its own — and tells the one in view by a ring round its cells", () => {
    render(<HeatGrid {...props} emphasis={{ row: "kimi" }} />);
    const [kimi, off] = within(screen.getByRole("table")).getAllByRole("rowheader");
    expect(kimi).toHaveClass("font-normal");
    expect(off).toHaveClass("font-normal");
    expect(kimi).toHaveAttribute("data-heat-emphasis");
    expect(off).not.toHaveAttribute("data-heat-emphasis");
    const cells = [...document.querySelectorAll("[data-heat-row] td")];
    expect(cells.filter((cell) => cell.classList.contains("ring-1")).map((cell) => cell.textContent)).toEqual(["10", "30"]);
  });

  it("takes the page's ground when it is drawn on the page", () => {
    render(<HeatGrid {...props} ground="bg" />);
    for (const header of within(screen.getByRole("table")).getAllByRole("rowheader")) expect(header).toHaveClass("bg-bg");
  });

  it("scrolls in a labelled region a keyboard reaches, only while it overflows", () => {
    const { unmount } = render(<HeatGrid {...props} />);
    expect(screen.queryByRole("region", { name: "引擎 × 指标" })).not.toBeInTheDocument();
    unmount();
    overflowing(() => {
      render(<HeatGrid {...props} />);
      expect(screen.getByRole("region", { name: "引擎 × 指标" })).toHaveAttribute("tabindex", "0");
    });
  });
});

describe("colour that is the data keeps it in a Windows contrast theme (spec §10.9 rule 6)", () => {
  // The theme drops every fill and background; a legend swatch, a bar and a
  // heat cell drawn with one would be left as nothing. The token layer's
  // forced-colours block exempts `[data-forced-colors="preserve"]`, and these
  // are the elements that have to carry it.
  const preserved = (element: Element | null) => element?.closest("[data-forced-colors='preserve']") ?? null;

  it("marks a legend swatch, and not the name beside it", () => {
    const { container } = render(<LegendMark series="own" color="var(--chart-own)">信尔美</LegendMark>);
    expect(container.querySelector("[data-legend-mark='own']")).toHaveAttribute("data-forced-colors", "preserve");
    expect(preserved(screen.getByText("信尔美"))).toBeNull();
  });

  it("marks an inline bar, its track and its fill", () => {
    const { container } = render(<InlineBar value={15} max={31} tone="own" label="信尔美 提及率" />);
    const bar = container.querySelector("[data-bar-tone='own']");
    expect(bar).toHaveAttribute("data-forced-colors", "preserve");
    expect(preserved(bar?.firstElementChild ?? null)).toBe(bar);
  });

  it("marks a bullet bar with its target and its rival", () => {
    const { container } = render(<BulletBar value={61} target={70} rival={55} label="综合可见度" />);
    const bar = screen.getByRole("img", { name: /综合可见度 61/ });
    expect(bar).toHaveAttribute("data-forced-colors", "preserve");
    expect(preserved(container.querySelector("[data-bullet-target]"))).toBe(bar);
    expect(preserved(container.querySelector("[data-bullet-rival]"))).toBe(bar);
  });

  it("marks a share bar and each of its legend swatches", () => {
    const { container } = render(
      <ShareBar label="提及份额" segments={[
        { key: "ours", label: "信尔美", value: 48, tone: "own" },
        { key: "rival", label: "诺和盈", value: 30, tone: "rival-1" },
      ]} />,
    );
    expect(container.querySelector("[data-share-bar]")).toHaveAttribute("data-forced-colors", "preserve");
    const swatches = [...container.querySelectorAll("li > span[aria-hidden='true']")];
    expect(swatches).toHaveLength(2);
    for (const swatch of swatches) expect(swatch).toHaveAttribute("data-forced-colors", "preserve");
  });

  it("marks a heat grid's ramp and every measured cell, and leaves an unmeasured one to the theme", () => {
    const { container } = render(
      <HeatGrid
        label="引擎 × 问题组"
        columns={[{ key: "a", header: "病因" }, { key: "b", header: "用药" }]}
        rows={[{ key: "kimi", header: "Kimi", cells: [{ value: 10, text: "10" }, { value: null, text: "—" }] }]}
        legend={{ low: "低", high: "高" }}
      />,
    );
    expect(container.querySelector("[data-heat-step]")).toHaveAttribute("data-forced-colors", "preserve");
    expect(screen.getByText("—")).not.toHaveAttribute("data-forced-colors");
    expect(preserved(container.querySelector("span.bg-heat-0"))).not.toBeNull();
  });
});

describe("Freshness", () => {
  it("draws the last successful read when it is known, and no sentence at all when it is not", () => {
    const { rerender } = render(<Freshness at="2026-09-26T08:00:00Z" error="刷新失败" onRetry={() => {}} />);
    expect(screen.getByText(/上次成功读取/)).toHaveTextContent("上次成功读取 2026/9/26 16:00:00");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    rerender(<Freshness at={null} error="刷新失败" onRetry={() => {}} />);
    expect(screen.queryByText(/上次成功读取|未知/)).not.toBeInTheDocument();
    expect(screen.getByText("刷新失败")).toBeInTheDocument();
  });
});
