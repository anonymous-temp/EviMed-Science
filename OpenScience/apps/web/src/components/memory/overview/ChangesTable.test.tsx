import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeRow } from "./memoryOverviewModel";
import { ChangesTable } from "./ChangesTable";

afterEach(cleanup);

describe("recent change titles", () => {
  it("renders file statements as plain text without Markdown heading or bullet marks", () => {
    const row: ChangeRow = {
      key: "noted:memory:mother:0", lane: "noted",
      title: "# 母亲 68 岁\n## 用药\n- 对头孢类过敏。\n- 使用氨氯地平。",
      meta: "记下 · 11月15日 · 关于你", glyph: "●", state: "current",
      target: { kind: "drawer", open: { kind: "record", id: "mother" } },
    };
    render(<ChangesTable title="最近变化" rows={[row]} label="最近变化" today="2026-11-30" onOpen={vi.fn()} />);
    const item = screen.getByRole("listitem");
    expect(item).toHaveTextContent("对头孢类过敏；使用氨氯地平");
    expect(item).not.toHaveTextContent("母亲 68 岁");
    expect(item.textContent).not.toMatch(/#|- 对头孢/);
  });

  it("lists the changes under the day they happened, each row its words with what happened, where and when", () => {
    const row = (key: string, day: string, at: string, title: string, excerpt: string | null): ChangeRow => ({
      key, lane: "noted", title, excerpt, meta: "", word: "记下", day, at, place: "房颤队列研究", glyph: "●", state: "current",
      target: { kind: "drawer", open: { kind: "record", id: key } },
    });
    render(<ChangesTable title="最近变化" today="2026-11-30" label="最近变化" onOpen={vi.fn()} rows={[
      row("a", "2026-11-30", "2026-11-30T06:20:00.000Z", "系统综述的待办", "请第二位评审员核对 20% 的初筛结果"),
      row("b", "2026-11-29", "2026-11-29T02:00:00.000Z", "结果表按匹配前后并排放", null),
      row("c", "2026-11-24", "2026-11-24T02:00:00.000Z", "术语统一", "hazard ratio 统一译作风险比"),
    ]} />);
    const list = screen.getByRole("list", { name: "最近变化" });
    expect(list).toHaveTextContent("今天");
    expect(list).toHaveTextContent("昨天");
    expect(list).toHaveTextContent("11月24日 周二");
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("系统综述的待办");
    expect(items[0]).toHaveTextContent("请第二位评审员核对 20% 的初筛结果");
    expect(items[0]).toHaveTextContent("记下");
    expect(items[0]).toHaveTextContent("房颤队列研究");
  });
});
