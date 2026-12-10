import { MemoryRouter } from "react-router";
import { FormDialog } from "./FormDialog";
import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ToolbarFilterFields, ToolbarSearchField, ToolbarSidebarControls } from "./Toolbar";

const OPTIONS = [{ value: "evidence", label: "临床证据", marker: <span data-testid="evidence-marker" /> }, { value: "safety", label: "药物安全" }];
const SPECIALTIES = [{ value: "oncology", label: "肿瘤" }, { value: "cardiology", label: "心血管" }];

describe("sidebar toolbar controls", () => {
  it("uses the shared menu keyboard contract and restores focus to the selected dimension", async () => {
    function Example() {
      const [value, onChange] = useState<string | null>(null);
      return <ToolbarSidebarControls filters={[{ kind: "select", label: "栏目", allLabel: "不限", value, onChange, options: OPTIONS }]} />;
    }
    render(<Example />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "栏目" }));
    const menu = screen.getByRole("menu", { name: "栏目" });
    await waitFor(() => expect(within(menu).getByRole("menuitemradio", { name: "不限" })).toHaveFocus());
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.queryByRole("menu", { name: "栏目" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "栏目：临床证据" })).toHaveFocus());
    expect(within(screen.getByRole("button", { name: "栏目：临床证据" })).getByTestId("evidence-marker")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "栏目：临床证据" }));
    expect(screen.getByRole("menuitemradio", { name: "临床证据" })).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "栏目：临床证据" })).toHaveFocus());
  });

  it("keeps specialty multi-selection open, preserves follow actions, and resets without clearing search", async () => {
    const follow = vi.fn();
    function Example() {
      const [value, onChange] = useState<string[]>([]);
      const [starred, setStarred] = useState(false);
      const [query, setQuery] = useState("肺癌");
      return <>
        <ToolbarSearchField search={{ label: "搜索", value: query, onChange: setQuery }} />
        <ToolbarSidebarControls onReset={() => { onChange([]); setStarred(false); }} filters={[
          { kind: "panel", label: "专科", chosen: value.length === 1 ? "肿瘤" : `肿瘤 等 ${value.length} 个`, groups: [
            { kind: "chips", label: "专科", multi: true, value, onChange, options: SPECIALTIES,
              chosenAction: () => ({ label: "关注", onClick: follow }) },
          ] },
          { kind: "toggle", label: "只看收藏", pressed: starred, onChange: setStarred },
        ]} />
      </>;
    }
    render(<Example />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "专科" }));
    const panel = screen.getByRole("dialog", { name: "专科" });
    await user.click(within(panel).getByRole("button", { name: "肿瘤" }));
    await user.click(within(panel).getByRole("button", { name: "心血管" }));
    expect(within(panel).getByRole("button", { name: "肿瘤" })).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).getByRole("button", { name: "心血管" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(panel).getByRole("button", { name: "关注：肿瘤" }));
    expect(follow).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("switch", { name: "只看收藏" }));
    expect(screen.getByRole("switch", { name: "只看收藏" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByRole("button", { name: "专科" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "只看收藏" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("searchbox", { name: "搜索" })).toHaveValue("肺癌");
  });

  it("renders destinations vertically and keeps followed-content and applied-tag actions reachable", async () => {
    const navigate = vi.fn(), remove = vi.fn(), follow = vi.fn();
    render(<ToolbarSidebarControls filters={[{ kind: "chips", label: "热榜范围", value: "current", note: "近 72 小时 · 22:40 更新（北京时间）",
      options: [{ value: "current", label: "当前" }, { value: "weekly", label: "本周" }], onChange: () => {} }]}
      navigation={[{ kind: "chips", label: "简报周期", value: "daily", options: [
      { value: "daily", label: "日报" }, { value: "weekly", label: "周报" },
    ], onChange: navigate }]} tokens={[{ label: "#肺癌", onRemove: remove, action: { label: "关注", onClick: follow } }]}
      sheetLead={close => <button onClick={close}>全部关注</button>} />);
    const user = userEvent.setup();
    await user.click(within(screen.getByRole("group", { name: "简报周期" })).getByRole("button", { name: "周报" }));
    expect(navigate).toHaveBeenCalledWith("weekly");
    expect(screen.getByText("近 72 小时 · 22:40 更新（北京时间）")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关注：#肺癌" }));
    expect(follow).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "移除筛选：#肺癌" }));
    expect(remove).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "我的关注" }));
    await user.click(within(screen.getByRole("dialog", { name: "我的关注" })).getByRole("button", { name: "全部关注" }));
    expect(screen.queryByRole("dialog", { name: "我的关注" })).not.toBeInTheDocument();
  });
});

it("leaves slash keys with the mobile sidebar while the page search is inert", () => {
  render(<><button type="button">Sidebar destination</button><main inert>
    <ToolbarSearchField shortcut search={{ label: "搜索", value: "", onChange: () => {} }} />
  </main></>);
  const destination = screen.getByRole("button", { name: "Sidebar destination" });
  destination.focus();
  const event = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  destination.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  expect(destination).toHaveFocus();
});

it("reuses suggestions, slash entry and clear focus in the header search field", async () => {
  const pick = vi.fn();
  function Example() {
    const [value, onChange] = useState("");
    return <ToolbarSearchField shortcut search={{ label: "搜索", value, onChange, onClear: () => onChange(""), suggestions: {
      label: "标签建议", items: [{ value: "lung-cancer", label: "#肺癌" }], onPick: pick,
    } }} />;
  }
  render(<Example />);
  const user = userEvent.setup();
  await user.keyboard("/");
  const field = screen.getByRole("combobox", { name: "搜索" });
  expect(field).toHaveFocus();
  await user.type(field, "肺");
  await user.keyboard("{ArrowDown}{Enter}");
  expect(pick).toHaveBeenCalledWith("lung-cancer");
  await user.click(screen.getByRole("button", { name: "清除搜索" }));
  expect(field).toHaveValue("");
  expect(field).toHaveFocus();
});


it("keeps compact filter fields controlled and preserves specialty, follow and tag actions", async () => {
  const follow = vi.fn(), remove = vi.fn(), close = vi.fn(), chooseTag = vi.fn();
  function Example() {
    const [province, setProvince] = useState<string | null>(null), [specialties, setSpecialties] = useState<string[]>([]), [starred, setStarred] = useState(false);
    return <ToolbarFilterFields onClose={close} filters={[
      { kind: "panel", label: "专科", groups: [{ kind: "chips", label: "专科", multi: true, value: specialties, onChange: setSpecialties, options: SPECIALTIES, chosenAction: () => ({ label: "关注", onClick: follow }) }] },
      { kind: "chips", label: "热门标签", quiet: true, neutral: "", value: "", options: [{ value: "lung", label: "#肺癌" }], onChange: chooseTag },
      { kind: "select", label: "省份", allLabel: "不限", value: province, onChange: setProvince, options: [{ value: "beijing", label: "北京" }] },
      { kind: "toggle", label: "只看收藏", pressed: starred, onChange: setStarred },
    ]} tokens={[{ label: "#肺癌", onRemove: remove }]} sheetLead={done => <button onClick={done}>全部关注</button>} />;
  }
  render(<MemoryRouter><FormDialog title="筛选动态" onClose={close}><Example /></FormDialog></MemoryRouter>);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "省份：不限" }));
  expect(screen.getByRole("menu", { name: "省份" }).closest("[data-sidebar-overlay]")).toBeInTheDocument();
  await user.click(screen.getByRole("menuitemradio", { name: "北京" }));
  const province = screen.getByRole("button", { name: "省份：北京" });
  await user.click(province);
  expect(screen.getByRole("menuitemradio", { name: "北京" })).toHaveAttribute("aria-checked", "true");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu", { name: "省份" })).not.toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "筛选动态" })).toBeInTheDocument();
  await waitFor(() => expect(province).toHaveFocus());
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "肿瘤" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "专科" }));
  await user.click(screen.getByRole("button", { name: "肿瘤" }));
  await user.click(screen.getByRole("button", { name: "心血管" }));
  expect(screen.getByRole("button", { name: "肿瘤" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "心血管" })).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "关注：肿瘤" }));
  await user.click(screen.getByRole("button", { name: "#肺癌" }));
  expect(chooseTag).toHaveBeenCalledWith("lung");
  await user.click(screen.getByRole("button", { name: "移除筛选：#肺癌" }));
  expect(follow).toHaveBeenCalledOnce(); expect(remove).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("switch", { name: "只看收藏" }));
  expect(screen.getByRole("switch", { name: "只看收藏" })).toHaveAttribute("aria-checked", "true");
  await user.click(screen.getByRole("button", { name: "全部关注" }));
  expect(close).toHaveBeenCalledOnce();
});
