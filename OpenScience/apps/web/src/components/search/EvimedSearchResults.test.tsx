import { contentStatuses } from "@/test/contentStatus";
import { render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router";
import { Button } from "@/components/ui/Button";
import { focusableIn } from "@/lib/focusTrap";
import { EvimedSearchResultList } from "./EvimedSearchResultList";
import { EvimedSearchResults } from "./EvimedSearchResults";
import type { EvimedSearchCategory, EvimedSearchItem, EvimedSearchResult } from "@/lib/evimedSearchClient";

const item: EvimedSearchItem = {
  id: "one", title: "A complete study title", subtitle: "Journal of Medicine", source: "Journal of Medicine",
  summary: "A short evidence preview.", authors: ["Author One"], publishedAt: "2026", tags: [],
  fieldLabels: { source: "期刊", subtitle: "期刊", publishedAt: "发表年份", summary: "摘要" },
  url: "https://example.org/study", detailRef: "detail-one", doi: null,
};
const result: EvimedSearchResult = { category: "literature", query: "heart", page: 1, pageSize: 5, total: 12, items: [item] };

it("switches summary and selection controls in place and returns focus after clearing", async () => {
  const selectable = { ...item, actionRef: "selectable-one" };
  function Harness({ pending = false }: { pending?: boolean }) {
    const [selected, setSelected] = useState<EvimedSearchItem[]>([]);
    return <EvimedSearchResults category="literature" result={pending ? null : { ...result, items: [selectable] }} pending={pending} page={1}
      selection={{ items: selected, limit: 20, onChange: (items, value) => setSelected(value ? items : []), onClear: () => setSelected([]) }} />;
  }
  const view = render(<Harness />);
  const checkbox = screen.getByRole("checkbox", { name: "选择本页" });
  const heading = screen.getByRole("heading", { name: "检索结果" });
  const count = view.container.querySelector("[data-search-count]");
  await userEvent.click(checkbox);
  expect(screen.getByRole("button", { name: "导出已选 1 篇" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "检索结果" })).toBeNull();
  expect(heading).toBeInTheDocument();
  expect(view.container.querySelector("[data-search-count]")).toBe(count);
  expect(screen.getByRole("checkbox", { name: "选择本页" })).toBe(checkbox);
  await userEvent.click(screen.getByRole("button", { name: "清空选择" }));
  await waitFor(() => expect(checkbox).toHaveFocus());
  expect(screen.getByRole("heading", { name: "检索结果" })).toBe(heading);
  expect(screen.queryByRole("group", { name: "已选文献操作" })).toBeNull();
  view.rerender(<Harness pending />);
  expect(screen.getByRole("checkbox", { name: "选择本页" })).toBe(checkbox);
  expect(checkbox).toBeDisabled();
  expect(checkbox).not.toBeChecked();
});

function Location() {
  const location = useLocation();
  return <output data-testid="destination">{location.pathname}|{location.state?.returnTo}</output>;
}

it("uses one title/source index frame for loading and ready collection rows while keeping actions independent", async () => {
  const selection = { items: [], limit: 20, onChange: vi.fn(), onClear: vi.fn() };
  const action = vi.fn();
  const props = { density: "index" as const, selection, getDetailLink: () => ({ to: "/app/files?detail=one" }),
    renderActions: () => <Button onClick={action}>引用</Button> };
  const view = render(<MemoryRouter><EvimedSearchResultList {...props} items={[]} loading={{ count: 1, selectable: true, actionCount: 1 }} /></MemoryRouter>);
  const list = view.container.querySelector("ul")!;
  const pendingSlots = [...list.querySelectorAll("[data-search-result-slot]")].map(node => node.getAttribute("data-search-result-slot"));
  view.rerender(<MemoryRouter><EvimedSearchResultList {...props} items={[{ ...item, actionRef: "action-one" }]} currentId={item.id} /></MemoryRouter>);
  expect(view.container.querySelector("ul")).toBe(list);
  expect([...list.querySelectorAll("[data-search-result-slot]")].map(node => node.getAttribute("data-search-result-slot"))).toEqual(pendingSlots);
  expect(screen.getByRole("link", { name: item.title })).toHaveAttribute("aria-current", "true");
  expect(screen.getByText(item.source)).toBeInTheDocument();
  expect(screen.getByText("期刊：")).not.toHaveClass("sr-only");
  expect(screen.getByText("发表年份：")).not.toHaveClass("sr-only");
  expect(screen.queryByText(item.summary)).toBeNull();
  expect(screen.queryByText("摘要：")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "引用" }));
  expect(action).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("checkbox", { name: `选择《${item.title}》` }));
  expect(selection.onChange).toHaveBeenCalledWith([expect.objectContaining({ id: item.id })], true);
});

it("reuses standalone rows outside the search route with host destinations, origin state and independent actions", async () => {
  const action = vi.fn();
  render(<MemoryRouter initialEntries={["/app/library"]}>
    <EvimedSearchResultList items={[item]} getDetailLink={record => ({ to: `/app/library/${record.id}`, state: { returnTo: "/app/library" } })}
      renderActions={() => <Button onClick={action}>添加到项目</Button>} /><Location />
  </MemoryRouter>);
  expect(screen.getAllByText("Journal of Medicine")).toHaveLength(1);
  expect(screen.getAllByText("期刊：")).toHaveLength(1);
  for (const label of screen.getAllByText("作者：")) expect(label).not.toHaveClass("sr-only");
  expect(screen.getByText("摘要：")).toHaveClass("sr-only");
  expect(screen.getAllByText("Author One").some(name => name.closest('[data-search-result-slot="provenance"]'))).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "添加到项目" }));
  expect(action).toHaveBeenCalledOnce();
  expect(screen.getByTestId("destination")).toHaveTextContent("/app/library|");
  await userEvent.click(screen.getByRole("link", { name: item.title }));
  expect(screen.getByTestId("destination")).toHaveTextContent("/app/library/one|/app/library");
});

it("falls back to safe external sources and an explicit absent title without inventing record information", () => {
  render(<EvimedSearchResultList items={[item, { ...item, id: "unsafe", title: "Unsafe source", url: "javascript:alert(1)" },
    { ...item, id: "untitled", title: "", source: "unknown", subtitle: "null", summary: "暂无内容", publishedAt: "--", authors: [],
      tags: ["研究阶段：N/A"], fieldLabels: undefined, url: "https://example.org/untitled" }]} />);
  expect(screen.getByRole("link", { name: item.title })).toHaveAttribute("href", item.url);
  expect(screen.queryByRole("link", { name: "Unsafe source" })).not.toBeInTheDocument();
  const untitled = screen.getByRole("link", { name: "未提供标题" });
  expect(untitled).toHaveAttribute("href", "https://example.org/untitled");
  const row = within(untitled.closest("li")!);
  expect(row.getByText("研究阶段：N/A")).toBeInTheDocument();
  expect(row.queryByText(/unknown|null|暂无内容|--/)).toBeNull();
  expect(row.queryByText("日期：")).toBeNull();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

it("composes results without a filter rail and paginates using the supplied page size", async () => {
  const onPageChange = vi.fn();
  const props = { category: "literature" as const, result, pending: false, page: 1, onPageChange };
  const view = render(<EvimedSearchResults {...props} />);
  expect(screen.queryByRole("complementary", { name: "筛选条件" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "收起筛选栏" })).not.toBeInTheDocument();
  expect(screen.getByText("第 1 / 3 页")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(onPageChange).toHaveBeenLastCalledWith(2);
  view.rerender(<EvimedSearchResults {...props} page={3} result={{ ...result, page: 3 }} />);
  expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
  view.rerender(<EvimedSearchResults {...props} onPageChange={undefined} />);
  expect(screen.queryByRole("navigation", { name: "结果分页" })).not.toBeInTheDocument();
});

it("keeps pending, recovery and empty states distinct in a host without search routing", async () => {
  const onPageChange = vi.fn();
  const retry = vi.fn();
  const props = { category: "guidelines" as const, result: null, pending: true, page: 2, onPageChange };
  const view = render(<EvimedSearchResults {...props} />);
  expect(screen.getByRole("status", { name: "正在检索" })).toBeInTheDocument();
  expect(screen.queryByText("共 0 条")).not.toBeInTheDocument();
  view.rerender(<EvimedSearchResults {...props} pending={false} error={<Button onClick={retry}>重新连接</Button>} />);
  await userEvent.click(screen.getByRole("button", { name: "重新连接" }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.queryByRole("list", { name: "检索结果" })).not.toBeInTheDocument();
  view.rerender(<EvimedSearchResults {...props} pending={false} result={{ ...result, category: "guidelines", items: [] }} />);
  await userEvent.click(screen.getByRole("button", { name: "返回第一页" }));
  expect(onPageChange).toHaveBeenCalledWith(1);
});

it.each([
  { category: "literature", selectable: true, actionCount: 3 },
  { category: "literature", selectable: false, actionCount: 3 },
  { category: "guidelines", selectable: true, actionCount: 2 },
  { category: "drugs", selectable: true, actionCount: 2 },
  { category: "trials", selectable: true, actionCount: 0 },
] as const)("uses category-specific decorative result rows without fake controls: $category, selection=$selectable", ({ category, selectable, actionCount }) => {
  const view = render(<EvimedSearchResults category={category} result={null} pending page={1}
    selection={selectable ? { items: [], limit: 20, onChange: vi.fn(), onClear: vi.fn() } : undefined} />);
  const list = view.container.querySelector<HTMLUListElement>('ul[aria-label="检索结果"]');
  expect(list).toBeInTheDocument();
  const rows = Array.from(list!.querySelectorAll(":scope > li"));
  expect(rows).toHaveLength(10);
  const leading = category === "literature" && selectable;
  for (const row of rows) {
    for (const slot of ["title", "provenance", "metadata"]) {
      expect(row.querySelectorAll(`[data-search-result-slot="${slot}"]`)).toHaveLength(1);
    }
    const actions = row.querySelector('[data-search-result-slot="actions"]');
    expect(actions ? Array.from(actions.children) : []).toHaveLength(actionCount);
    expect(row.querySelector("[data-row-leading]") !== null).toBe(leading);
  }
  expect(list!.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(list!.querySelector("a,button,input,select,textarea")).toBeNull();
  expect(focusableIn(list)).toHaveLength(0);
  expect(screen.queryByRole("list", { name: "检索结果" })).not.toBeInTheDocument();
  expect(contentStatuses()).toHaveLength(1);
  expect(screen.getByRole("status", { name: "正在检索" })).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  if (leading) {
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "选择本页" })).toBeDisabled();
  } else expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

it("retains the same result list and shared content slots while loading settles, with independent real selection", async () => {
  const selectableItem = { ...item, actionRef: "selectable-one" };
  const onSelection = vi.fn();
  function Harness({ pending }: { pending: boolean }) {
    const [selected, setSelected] = useState<EvimedSearchItem[]>([]);
    return <>
      <EvimedSearchResults category="literature" result={pending ? null : { ...result, items: [selectableItem] }} pending={pending} page={1}
        selection={{ items: selected, limit: 20, onChange: (items, value) => { onSelection(items, value); setSelected(value ? items : []); }, onClear: () => setSelected([]) }}
        getDetailLink={record => ({ to: `/app/library/${record.id}`, state: { returnTo: "/app/search" } })} />
      <Location />
    </>;
  }
  const view = render(<MemoryRouter initialEntries={["/app/search"]}><Harness pending /></MemoryRouter>);
  const list = view.container.querySelector<HTMLUListElement>('ul[aria-label="检索结果"]')!;
  expect(list).toBeInTheDocument();
  const pendingSlots = Array.from(list.querySelector(":scope > li")!.querySelectorAll<HTMLElement>("[data-search-result-slot]"))
    .map(slot => slot.dataset.searchResultSlot);
  const pageSelection = screen.getByRole("checkbox", { name: "选择本页" });
  expect(pageSelection).toBeDisabled();

  view.rerender(<MemoryRouter initialEntries={["/app/search"]}><Harness pending={false} /></MemoryRouter>);
  expect(screen.getByRole("list", { name: "检索结果" })).toBe(list);
  const resolvedSlots = Array.from(list.querySelector(":scope > li")!.querySelectorAll<HTMLElement>("[data-search-result-slot]"))
    .map(slot => slot.dataset.searchResultSlot);
  expect(resolvedSlots).toEqual(pendingSlots);
  expect(list.closest('[aria-hidden="true"]')).toBeNull();
  expect(screen.queryByRole("status", { name: "正在检索" })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "选择本页" })).toBe(pageSelection);
  expect(pageSelection).toBeEnabled();
  const rowSelection = within(list).getByRole("checkbox", { name: `选择《${item.title}》` });
  await userEvent.click(rowSelection);
  expect(rowSelection).toBeChecked();
  expect(onSelection).toHaveBeenCalledWith([selectableItem], true);
  expect(screen.getByTestId("destination")).toHaveTextContent("/app/search|");
  await userEvent.click(within(list).getByRole("link", { name: item.title }));
  expect(screen.getByTestId("destination")).toHaveTextContent("/app/library/one|/app/search");
});

it("retains pagination and the last known page-size skeleton while hiding unknown counts during refresh", async () => {
  const onPageChange = vi.fn();
  const category: EvimedSearchCategory = "literature";
  const props = { category, page: 2, onPageChange };
  const view = render(<EvimedSearchResults {...props} result={null} pending />);
  const list = view.container.querySelector<HTMLUListElement>('ul[aria-label="检索结果"]')!;
  const pagination = screen.getByRole("navigation", { name: "结果分页" });
  const previous = within(pagination).getByRole("button", { name: "上一页" });
  const next = within(pagination).getByRole("button", { name: "下一页" });
  expect(list.querySelectorAll(":scope > li")).toHaveLength(10);
  expect(previous).toBeDisabled();
  expect(next).toBeDisabled();
  expect(within(pagination).queryByText(/第.*页/)).not.toBeInTheDocument();
  expect(screen.queryByText("共 0 条")).not.toBeInTheDocument();
  expect(contentStatuses()).toHaveLength(1);
  await userEvent.click(previous);
  await userEvent.click(next);
  expect(onPageChange).not.toHaveBeenCalled();

  view.rerender(<EvimedSearchResults {...props} result={{ ...result, page: 2 }} pending={false} />);
  expect(screen.getByRole("navigation", { name: "结果分页" })).toBe(pagination);
  expect(within(pagination).getByRole("button", { name: "上一页" })).toBe(previous);
  expect(within(pagination).getByRole("button", { name: "下一页" })).toBe(next);
  expect(within(pagination).getByText("第 2 / 3 页")).toBeInTheDocument();
  expect(previous).toBeEnabled();
  expect(next).toBeEnabled();

  view.rerender(<EvimedSearchResults {...props} result={null} pending />);
  expect(view.container.querySelector('ul[aria-label="检索结果"]')).toBe(list);
  expect(list.querySelectorAll(":scope > li")).toHaveLength(5);
  expect(screen.getByRole("navigation", { name: "结果分页" })).toBe(pagination);
  expect(previous).toBeDisabled();
  expect(next).toBeDisabled();
  expect(within(pagination).queryByText(/第.*页/)).not.toBeInTheDocument();
  expect(contentStatuses()).toHaveLength(1);
  await userEvent.click(next);
  expect(onPageChange).not.toHaveBeenCalled();
});
