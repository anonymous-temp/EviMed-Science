import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PageNavigation, type PageNavigationProps } from "./PageNavigation";

const props: PageNavigationProps = {
  label: "专区导航",
  items: [{ value: "recommended", label: "推荐" }, { value: "community", label: "用户专区" }, { value: "factory", label: "证据工厂" }],
  value: "community",
  onChange: () => {},
};

describe("PageNavigation", () => {
  it("names the current destination without adding another tablist and activates an ordinary row", async () => {
    const onChange = vi.fn();
    render(<PageNavigation {...props} onChange={onChange} />);
    const navigation = screen.getByRole("navigation", { name: "专区导航" });
    expect(within(navigation).getByRole("button", { name: "用户专区" })).toHaveAttribute("aria-current", "page");
    expect(within(navigation).getByRole("button", { name: "推荐" })).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    await userEvent.click(within(navigation).getByRole("button", { name: "证据工厂" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("factory");
  });

  it("keeps all destinations checked and keyboard reachable in the compact menu", async () => {
    const onChange = vi.fn();
    render(<PageNavigation {...props} onChange={onChange} compact />);
    const trigger = screen.getByRole("button", { name: "专区导航：用户专区" });
    await userEvent.click(trigger);
    expect(screen.getByRole("menuitemradio", { name: "用户专区" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(props.items.length);
    await waitFor(() => expect(screen.getByRole("menuitemradio", { name: "推荐" })).toHaveFocus());
    await userEvent.keyboard("{End}{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("factory");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.click(trigger);
    await waitFor(() => expect(screen.getByRole("menuitemradio", { name: "推荐" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
