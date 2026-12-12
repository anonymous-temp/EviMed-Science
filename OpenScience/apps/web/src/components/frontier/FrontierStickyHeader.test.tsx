import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { frontierItem } from "./__fixtures__/frontierItems";
import { FrontierStickyHeader } from "./FrontierStickyHeader";

const alerts = [frontierItem({ id: "notice-1", title: "First notice" }), frontierItem({ id: "notice-2", title: "Second notice" })];
const props = {
  search: { value: "", label: "搜索", onChange: vi.fn(), onClear: vi.fn() },
  alerts, onRetry: vi.fn(), onOpened: vi.fn(),
};
const header = (stuck: boolean) => <MemoryRouter><FrontierStickyHeader {...props} stuck={stuck} /></MemoryRouter>;

it("keeps the same search input and its focus through both sticky transitions", () => {
  const view = render(header(false));
  const input = screen.getByRole("searchbox", { name: "搜索" });
  input.focus();
  view.rerender(header(true));
  expect(screen.getByRole("searchbox", { name: "搜索" })).toBe(input);
  expect(input).toHaveFocus();
  view.rerender(header(false));
  expect(input).toHaveFocus();
});

it("hands warning focus to the visible branch and preserves popover destinations", async () => {
  const user = userEvent.setup();
  const view = render(header(false));
  screen.getByRole("button", { name: "全部" }).focus();
  view.rerender(header(true));
  const trigger = screen.getByRole("button", { name: "安全警示 2，查看全部" });
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole("region", { name: "安全警示" })).not.toBeInTheDocument();
  await user.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "安全警示列表" });
  const links = within(dialog).getAllByRole("link");
  expect(links.map(link => link.getAttribute("href"))).toEqual(["/app/frontier/items/notice-1", "/app/frontier/items/notice-2"]);
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  within(screen.getByRole("dialog", { name: "安全警示列表" })).getAllByRole("link")[0].focus();
  view.rerender(header(false));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "安全警示" })).getAllByRole("link")[0]).toHaveFocus();
});
