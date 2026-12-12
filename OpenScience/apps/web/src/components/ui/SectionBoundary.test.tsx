// UX-section-boundary: one failing tab, chart, reader or drawer affects only itself.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SectionBoundary } from "./SectionBoundary";

let broken = true;
function Fragile() {
  if (broken) throw new Error("cannot draw");
  return <p>画好了</p>;
}

it("shows one failure in the failing part's place and leaves its siblings rendered; 重试 draws it again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  broken = true;
  render(<div><p>旁边的内容</p><SectionBoundary what="这张图" marker="chart-error"><Fragile /></SectionBoundary></div>);
  expect(screen.getByText("旁边的内容")).toBeInTheDocument();
  expect(screen.getByText("这张图暂时显示不出来，其余部分不受影响。")).toBeInTheDocument();
  expect(document.querySelector("[data-chart-error]")).not.toBeNull();
  broken = false;
  await userEvent.click(screen.getByRole("button", { name: /重试/ }));
  expect(screen.getByText("画好了")).toBeInTheDocument();
});

it("tries again by itself when it is given a new reset key (a new tab or item)", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  broken = true;
  const view = render(<SectionBoundary resetKey="a"><Fragile /></SectionBoundary>);
  expect(document.querySelector("[data-section-error]")).not.toBeNull();
  broken = false;
  view.rerender(<SectionBoundary resetKey="b"><Fragile /></SectionBoundary>);
  expect(screen.getByText("画好了")).toBeInTheDocument();
});
