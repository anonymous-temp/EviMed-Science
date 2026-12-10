import { createContext, useContext, useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { SidebarSlotContent, SidebarSlotOutlet, SidebarSlotProvider } from "./SidebarSlot";

const RouteContext = createContext("outside");

function RouteControls() {
  const scope = useContext(RouteContext);
  const [value, setValue] = useState("");
  return <input aria-label={scope} value={value} onChange={event => setValue(event.target.value)} />;
}

function Fixture() {
  const [hidden, setHidden] = useState(false);
  const [route, setRoute] = useState(true);
  return <SidebarSlotProvider>
    <button onClick={() => setHidden(current => !current)}>Toggle menu</button>
    <button onClick={() => setRoute(false)}>Leave route</button>
    <aside aria-label="Sidebar" hidden={hidden}>
      <SidebarSlotOutlet name="frontier" fallback={<a href="/app/frontier">Frontier home</a>} />
    </aside>
    <main><RouteContext.Provider value="Route filter">
      {route && <SidebarSlotContent name="frontier"><RouteControls /></SidebarSlotContent>}
    </RouteContext.Provider></main>
  </SidebarSlotProvider>;
}

describe("route controls in the global sidebar", () => {
  it("retains route context, input state and the same DOM control across menu collapse", async () => {
    render(<Fixture />);
    const input = await screen.findByRole("textbox", { name: "Route filter" });
    expect(within(screen.getByRole("complementary", { name: "Sidebar" })).getByRole("textbox")).toBe(input);
    expect(within(screen.getByRole("main")).queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("link", { name: "Frontier home" })).toBeNull();
    await userEvent.type(input, "cardiology");
    await userEvent.click(screen.getByRole("button", { name: "Toggle menu" }));
    expect(input).not.toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Toggle menu" }));
    expect(screen.getByRole("textbox")).toBe(input);
    expect(input).toHaveValue("cardiology");
  });

  it("removes departed route controls and restores navigation for detail pages", async () => {
    render(<Fixture />);
    await screen.findByRole("textbox", { name: "Route filter" });
    await userEvent.click(screen.getByRole("button", { name: "Leave route" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(await screen.findByRole("link", { name: "Frontier home" })).toHaveAttribute("href", "/app/frontier");
  });

  it("uses only the route's explicit fallback when the host shell is disabled", () => {
    render(<SidebarSlotProvider disabled><SidebarSlotContent name="frontier" fallback={<button>Open filters</button>}>
      <RouteControls />
    </SidebarSlotContent></SidebarSlotProvider>);
    expect(screen.getByRole("button", { name: "Open filters" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
