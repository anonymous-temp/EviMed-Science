import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigationType } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ListRow } from "./ListRow";

function Probe() {
  const location = useLocation();
  const action = useNavigationType();
  return <output>{`${location.pathname}${location.search} ${action}`}</output>;
}

describe("ListRow history", () => {
  it("a click on the row already open adds no history entry, so Back leaves it in one press", async () => {
    render(<MemoryRouter initialEntries={["/list"]}><ListRow title="文档" to="/doc?q=a" /><Probe /></MemoryRouter>);
    fireEvent.click(screen.getByRole("link", { name: "文档" }));
    expect((await screen.findByText("/doc?q=a PUSH")).tagName).toBe("OUTPUT");
    fireEvent.click(screen.getByRole("link", { name: "文档" }));
    expect((await screen.findByText("/doc?q=a REPLACE")).tagName).toBe("OUTPUT");
  });

  it("a row told to replace replaces on its first click", async () => {
    render(<MemoryRouter initialEntries={["/list"]}><ListRow title="文档" to="/doc" replace /><Probe /></MemoryRouter>);
    fireEvent.click(screen.getByRole("link", { name: "文档" }));
    expect((await screen.findByText("/doc REPLACE")).tagName).toBe("OUTPUT");
  });
});

it("contains elevated row controls in a local stacking context while keeping them independent", () => {
  const open = vi.fn();
  const action = vi.fn();
  render(<ListRow title="技能" onOpen={open} leading={<span>图标</span>} actions={<button onClick={action}>管理</button>} />);
  const row = screen.getByRole("listitem");
  expect(row).toHaveClass("relative", "isolate");
  expect(screen.getByText("图标").parentElement).toHaveClass("z-sticky");
  expect(screen.getByRole("button", { name: "管理" }).parentElement?.parentElement).toHaveClass("z-sticky");
  fireEvent.click(screen.getByRole("button", { name: "管理" }));
  expect(action).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "技能" }));
  expect(open).toHaveBeenCalledOnce();
});
