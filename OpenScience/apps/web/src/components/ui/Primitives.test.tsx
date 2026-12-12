import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPortal } from "react-dom";
import { MemoryRouter } from "react-router";
import { createRef, useState } from "react";
import { Pencil } from "lucide-react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { FilterChip, FilterChips, FilterSelect } from "./FilterChips";
import { Drawer } from "./Drawer";
import { FormDialog } from "./FormDialog";
import { IconButton } from "./IconButton";
import { List, ListHeader, ListRow } from "./ListRow";
import { Menu } from "./Menu";
import { Panel, PanelRow } from "./Panel";
import { SearchInput } from "./SearchInput";
import { Switch } from "./Switch";
import { Tabs } from "./Tabs";
import { Tag } from "./Tag";

/**
 * The component set of the 2026-09-23 plan (§4, WP1). Each primitive is held
 * to the one rule it exists for — no border on a chip, the title as the row's
 * target, one row of filters with the rest in 「更多」 — so a page that uses it
 * cannot drift back into the variant it replaced.
 */

const BORDER = /(^|\s)border(\s|$)/;

describe("Tag", () => {
  it("is a 22 px, borderless label, red only for safety", () => {
    render(<><Tag>RCT</Tag><Tag tone="safety">安全警示</Tag></>);
    const tag = screen.getByText("RCT");
    expect(tag).toHaveClass("h-tag", "rounded-tag", "text-meta", "bg-surface-2");
    expect(tag.className).not.toMatch(BORDER);
    expect(screen.getByText("安全警示")).toHaveClass("bg-danger-soft", "text-danger-strong");
  });
});

describe("IconButton", () => {
  it("is named by its label, as its tooltip too", async () => {
    const onClick = vi.fn();
    render(<IconButton icon={Pencil} label="编辑" onClick={onClick} size="sm" />);
    const button = screen.getByRole("button", { name: "编辑" });
    // The tooltip is the Tooltip primitive (Tooltip.test.tsx), not the
    // browser's title, which would draw a second one.
    expect(button).not.toHaveAttribute("title");
    // 28 in a row, 36 in a header (appendix E #9).
    expect(button).toHaveClass("h-sm", "w-7");
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  // 2026-10-07 audit B-02. The drawn sizes are the contract (28 / 36, DESIGN.md) and do not change; under a finger the hit area
  // grows through an invisible `before:` box. Icon buttons sit 4 px apart, so it grows 2 px sideways and more up and down.
  it("widens its hit area under a finger only, and keeps its drawn size", () => {
    render(<><IconButton icon={Pencil} label="编辑" size="sm" /><IconButton icon={Pencil} label="设置" /></>);
    const small = screen.getByRole("button", { name: "编辑" });
    expect(small).toHaveClass("h-sm", "w-7", "relative", "coarse:before:absolute", "coarse:before:-inset-y-1.5", "coarse:before:-inset-x-0.5");
    expect(screen.getByRole("button", { name: "设置" })).toHaveClass("h-control", "w-9", "coarse:before:-inset-y-1");
    // None of it applies to a mouse: every hit-area class is behind the `coarse:` variant.
    expect(small.className.split(/\s+/).filter((name) => name.includes("before:") && !name.startsWith("coarse:"))).toEqual([]);
  });

  it("lets a caller position it, which replaces the anchor class instead of fighting it", () => {
    render(<IconButton icon={Pencil} label="清除" size="sm" className="absolute right-1" />);
    const button = screen.getByRole("button", { name: "清除" });
    expect(button).toHaveClass("absolute");
    expect(button).not.toHaveClass("relative");
  });
});

describe("FilterChips", () => {
  function Harness() {
    const [value, setValue] = useState("all");
    const options = ["all", "a", "b", "c", "d", "e", "f", "g"].map((key) => ({ value: key, label: key === "all" ? "全部" : `栏目${key}` }));
    return (
      <>
        <FilterChips label="栏目" options={options} value={value} onChange={setValue} trailing={<FilterChip pressed={false}>收藏</FilterChip>} />
        <output>{value}</output>
      </>
    );
  }

  it("keeps one row: six chips, the rest behind 「更多」, no borders", async () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "栏目" });
    const chips = within(group).getAllByRole("button");
    // Six inline chips and the 「更多」 chip.
    expect(chips).toHaveLength(7);
    for (const chip of chips) expect(chip.className).not.toMatch(BORDER);
    // 28 px and 14 px text (spec §20.3, appendix E #10; 13 until R19.2).
    for (const chip of chips) expect(chip).toHaveClass("h-sm", "text-ui");
    // Under a finger the hit area is 40 high; chips sit 4 px apart, so it grows up and down and never sideways.
    for (const chip of chips) expect(chip).toHaveClass("coarse:before:-inset-y-1.5", "coarse:before:inset-x-0");
    expect(screen.getByRole("button", { name: "全部" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByRole("button", { name: /更多/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "栏目g" }));
    expect(screen.getByRole("status")).toHaveTextContent("g");
    // The chosen overflow option names the 「更多」 chip, and it reads as selected.
    expect(within(group).getByRole("button", { name: /栏目g/ })).toHaveClass("bg-surface-2");
  });

  it("offers another dimension as a chip that opens a single-choice menu", async () => {
    const onChange = vi.fn();
    render(<FilterSelect label="专科" allLabel="全部专科" options={[{ value: "cardio", label: "心血管" }]} value={null} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "专科" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "心血管" }));
    expect(onChange).toHaveBeenCalledWith("cardio");
  });
});

describe("Tabs", () => {
  function Harness() {
    const [value, setValue] = useState("selected");
    return (
      <Tabs
        label="视图"
        value={value}
        onChange={setValue}
        items={[{ value: "selected", label: "精选" }, { value: "hot", label: "热榜" }, { value: "daily", label: "日报" }]}
      />
    );
  }

  it("is a tab list moved by the arrow keys, with one tab in the tab order", async () => {
    render(<Harness />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    tabs[0].focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "热榜" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "热榜" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "日报" })).toHaveAttribute("aria-selected", "true");
  });

  it("puts the controls of the open view in the same row, outside the tab list, under one hairline", () => {
    render(
      <Tabs
        label="视图"
        value="a"
        onChange={() => {}}
        items={[{ value: "a", label: "甲" }, { value: "b", label: "乙" }]}
        trailing={<button type="button">全部栏目</button>}
      />,
    );
    const list = screen.getByRole("tablist", { name: "视图" });
    // The controls are not tabs and not inside the tab list; both sit in one row.
    expect(list).not.toContainElement(screen.getByRole("button", { name: "全部栏目" }));
    expect(list.parentElement).toContainElement(screen.getByRole("button", { name: "全部栏目" }));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(list.parentElement).toHaveClass("sm:border-b");
  });
});

describe("ListRow", () => {
  it("keeps a ranking ordered while sharing the divided list recipe", () => {
    render(<List label="排行" ordered divided data-frontier-list="hot"><li>首项</li><li>次项</li></List>);
    const list = screen.getByRole("list", { name: "排行" });
    expect(list.tagName).toBe("OL");
    expect(list).toHaveAttribute("data-frontier-list", "hot");
    expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual(["首项", "次项"]);
  });
  // 2026-10-27: the mark at a row's end says where its press goes — › here, ↗ out of the section the list is in, an outside address included.
  it("marks a route that leaves the section ↗, as an outside address, and a route that stays › ", () => {
    render(
      <MemoryRouter>
        <List>
          <ListRow title="这里" to="/app/memory?tab=self" />
          <ListRow title="那里" to="/app/files/src_1" leaves />
          <ListRow title="外面" href="https://example.org/" />
          <ListRow title="没有去处" />
        </List>
      </MemoryRouter>,
    );
    const mark = (title: string) => screen.getByText(title).closest("li")!.querySelector("svg")?.getAttribute("class") ?? null;
    expect(mark("这里")).toContain("lucide-chevron-right");
    expect(mark("那里")).toContain("lucide-arrow-up-right");
    expect(mark("外面")).toContain("lucide-arrow-up-right");
    // A row that cannot be pressed has neither a mark nor the ground of one that can.
    expect(mark("没有去处")).toBeNull();
    expect(screen.getByText("没有去处").closest("li")!.className).not.toContain("hover:bg-surface-2");
    expect(screen.getByText("这里").closest("li")!.className).toContain("hover:bg-surface-2");
  });

  // Appendix E #27: 500 renders as 400 in Microsoft YaHei, so unread was
  // invisible on Windows. Unread is 600.
  it("sets an unread title in 600, a weight every Chinese face has", () => {
    render(
      <List>
        <ListRow title="研究已完成" unread />
        <ListRow title="已读的通知" />
      </List>,
    );
    expect(screen.getByText("研究已完成")).toHaveClass("font-semibold");
    expect(screen.getByText("研究已完成").className).not.toMatch(/font-medium/);
    expect(screen.getByText("已读的通知").className).not.toMatch(/font-(medium|semibold)/);
  });

  it("makes the title the row's target and keeps its actions clickable", async () => {
    const onEdit = vi.fn();
    render(
      <MemoryRouter>
        <List label="记忆">
          <ListRow title="偏好结论先行的回答" to="/app/memory/1" meta="关于你" actions={<IconButton icon={Pencil} label="编辑" size="sm" onClick={onEdit} />} />
        </List>
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "偏好结论先行的回答" });
    expect(link).toHaveAttribute("href", "/app/memory/1");
    // The stretched pseudo-element makes the whole row the link's target.
    expect(link.className).toMatch(/after:absolute/);
    await userEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(onEdit).toHaveBeenCalledOnce();
    expect(screen.getByRole("listitem").className).not.toMatch(BORDER);
  });

  it("can limit opening to the title while keeping metadata and secondary actions independent", async () => {
    const onOpen = vi.fn(); const onEdit = vi.fn();
    render(<MemoryRouter><List label="资料">
      <ListRow title="研究标题" to="/app/search/literature?detail=one" onOpen={onOpen} openArea="title" chevron={false}
        meta="可以选中阅读的摘要" actions={<IconButton icon={Pencil} label="编辑" onClick={onEdit} />} />
    </List></MemoryRouter>);
    const link = screen.getByRole("link", { name: "研究标题" });
    expect(link.className).not.toMatch(/after:absolute/);
    expect(screen.getByText("可以选中阅读的摘要").className).not.toContain("pointer-events-none");
    await userEvent.click(screen.getByText("可以选中阅读的摘要"));
    await userEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(onEdit).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
    link.focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("says a row can be pressed: hover on surface-2, a mark from what the row does, and nothing on a row that does nothing", () => {
    const mark = (row: HTMLElement) => row.querySelector("svg.lucide")?.getAttribute("class") ?? "";
    render(
      <MemoryRouter>
        <List label="种类">
          <ListRow title="去页面" to="/app/memory/1" />
          <ListRow title="开抽屉" onOpen={() => {}} />
          <ListRow title="就地展开" onOpen={() => {}} expanded={false} />
          <ListRow title="已展开" onOpen={() => {}} expanded />
          <ListRow title="去外面" href="https://example.org/a" />
          <ListRow title="返回上级" onOpen={() => {}} chevron={false} />
          <ListRow title="只是一行" />
        </List>
      </MemoryRouter>,
    );
    const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
    expect(mark(row("去页面"))).toContain("lucide-chevron-right");
    expect(mark(row("开抽屉"))).toContain("lucide-chevron-right");
    expect(mark(row("就地展开"))).toContain("lucide-chevron-down");
    expect(mark(row("就地展开"))).not.toContain("rotate-180");
    expect(mark(row("已展开"))).toContain("rotate-180");
    expect(mark(row("去外面"))).toContain("lucide-arrow-up-right");
    expect(row("返回上级").querySelector("svg")).toBeNull();
    expect(row("只是一行").querySelector("svg")).toBeNull();
    // The mark is decoration: the title keeps the name, and the press goes to the title's stretched layer.
    expect(row("去页面").querySelector("[aria-hidden='true'] svg")).not.toBeNull();
    // Hover is the grey step the eye can see; a row that does nothing has none.
    expect(row("开抽屉").className).toMatch(/hover:bg-surface-2/);
    expect(row("开抽屉").className).not.toMatch(/hover:bg-surface-1/);
    expect(row("只是一行").className).not.toMatch(/hover:/);
  });

  it("draws the open item of a master/detail list in accent-soft and marks it current", () => {
    render(
      <List label="任务">
        <ListRow title="周报" onOpen={() => {}} selected />
        <ListRow title="月报" onOpen={() => {}} />
      </List>,
    );
    expect(screen.getByText("周报").closest("li")).toHaveClass("bg-accent-soft");
    expect(screen.getByText("周报").closest("li")?.className).not.toMatch(/hover:bg-surface-2/);
    expect(screen.getByText("周报")).toHaveAttribute("aria-current", "true");
    expect(screen.getByText("月报")).not.toHaveAttribute("aria-current");
    expect(screen.getByText("月报").closest("li")).not.toHaveClass("bg-accent-soft");
  });

  it("lets the press through a trailing time or tag, and keeps a control placed there, in actions or in a menu clickable", async () => {
    const onOpen = vi.fn();
    const onSwitch = vi.fn();
    const onAction = vi.fn();
    render(
      <List label="通知">
        <ListRow
          title="研究已完成"
          onOpen={onOpen}
          trailing={<><time dateTime="2026-10-08">10月8日</time><button type="button" onClick={onSwitch}>开关</button></>}
          actions={<button type="button" onClick={onAction}>标为已读</button>}
        />
      </List>,
    );
    const trailing = screen.getByText("10月8日").parentElement as HTMLElement;
    // Text lets the press through to the stretched title; a control in the same place is named as one that stays pressable.
    expect(trailing.parentElement).toHaveClass("pointer-events-none");
    expect(trailing.className).toMatch(/pointer-events-auto/);
    expect(screen.getByText("标为已读").parentElement).toHaveClass("pointer-events-auto");
    await userEvent.click(screen.getByRole("button", { name: "开关" }));
    await userEvent.click(screen.getByRole("button", { name: "标为已读" }));
    expect(onSwitch).toHaveBeenCalledOnce();
    expect(onAction).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
  });

  // R23 asked for an identifier a person can copy; the review (R1 P1-2) found the whole second line had become a dead zone on every
  // row that opens something. The line lets the press through to the row, a control inside it keeps its own, and a row that carries
  // an identifier says so (`metaSelectable`).
  it("lets a press on the second line open the row, and keeps a control inside it pressable", async () => {
    const onOpen = vi.fn();
    const onRetry = vi.fn();
    render(
      <List label="资料">
        <ListRow title="论文.pdf" onOpen={onOpen} meta={<><span>3 小时前 · 12 条</span><button type="button" onClick={onRetry}>重试</button></>} />
      </List>,
    );
    const line = screen.getByText("3 小时前 · 12 条").parentElement as HTMLElement;
    // Raised over the stretched title so a control stays above it, but transparent to the pointer itself: the text's press falls
    // through to the title's layer, which opens the row.
    expect(line).toHaveClass("relative", "pointer-events-none");
    expect(line.className).toMatch(/\[&_:is\(a,button,/);
    expect(line.className).not.toMatch(/(^|\s)(select-text|pointer-events-auto)(\s|$)/);
    expect(line).not.toHaveAttribute("data-row-selectable");
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("takes the pointer for a second line that carries an identifier to copy, and opens nothing from it", () => {
    render(
      <List label="资料">
        <ListRow title="论文.pdf" onOpen={() => {}} metaSelectable meta="src_9f2c41" />
      </List>,
    );
    const line = screen.getByText("src_9f2c41");
    expect(line).toHaveClass("pointer-events-auto", "select-text");
    expect(line).toHaveAttribute("data-row-selectable");
  });

  it("leaves the second line of a row that opens nothing alone", () => {
    render(<List label="资料"><ListRow title="只是一行" meta="随便选中" /></List>);
    const line = screen.getByText("随便选中");
    expect(line.className).not.toMatch(/pointer-events|relative/);
  });

  it("keeps a selection control in the leading slot above the row's target, and lets a plain mark through", async () => {
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    render(
      <List label="通知">
        <ListRow title="研究已完成" onOpen={onOpen} leading={<label><input type="checkbox" aria-label="选择：研究已完成" onChange={onToggle} /></label>} />
        <ListRow title="已读的通知" onOpen={onOpen} leading={<span aria-hidden="true">·</span>} />
      </List>,
    );
    const lead = screen.getByLabelText("选择：研究已完成").closest("[data-row-leading]") as HTMLElement;
    // Above the stretched title (`::after`, positioned, z auto) and transparent itself; the control re-enables the pointer.
    expect(lead).toHaveClass("relative", "z-sticky", "pointer-events-none");
    expect(lead.className).toMatch(/\[&_:is\(a,button,input,select,textarea,label,/);
    await userEvent.click(screen.getByLabelText("选择：研究已完成"));
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("leaves the leading slot of a row that opens nothing as it was", () => {
    render(<List label="项"><ListRow title="只是一行" leading={<span>·</span>} /></List>);
    expect(screen.getByText("·").closest("[data-row-leading]")?.className).not.toMatch(/pointer-events|relative/);
  });

  it("aligns numeric columns under a header that sorts: a cell is text, or a button of its own that opens what it counts", async () => {
    const onSort = vi.fn();
    const onWrong = vi.fn();
    const onOpen = vi.fn();
    const columns = [
      { key: "cited", label: "被引用", sortable: true },
      { key: "wrong", label: "讲错的回答", sortable: true },
      { key: "mentions", label: "提到你" },
    ];
    render(
      <>
        <ListHeader columns={columns} sort={{ key: "cited", descending: true }} onSort={onSort} />
        <List label="信源">
          <ListRow
            title="百度百科"
            onOpen={onOpen}
            columns={[
              { key: "cited", label: "被引用", value: "33" },
              { key: "wrong", label: "讲错的回答", value: "14", tone: "danger", onOpen: onWrong },
              { key: "mentions", label: "提到你", value: "2" },
            ]}
          />
          <ListRow title="丁香医生" columns={[{ key: "cited", label: "被引用", value: "48" }, { key: "wrong", label: "讲错的回答", value: "0" }, { key: "mentions", label: "提到你", value: "0" }]} />
        </List>
      </>,
    );
    // The header: a group of sort buttons, the active one a pressed button with an arrow and its direction in its name; a plain label is not a button.
    const header = screen.getByRole("group", { name: "排序" });
    expect(within(header).getByRole("button", { name: "按被引用排序，当前从多到少" })).toHaveAttribute("aria-pressed", "true");
    expect(within(header).getByRole("button", { name: "按讲错的回答排序" })).toHaveAttribute("aria-pressed", "false");
    expect(within(header).queryByRole("button", { name: /提到你/ })).not.toBeInTheDocument();
    await userEvent.click(within(header).getByRole("button", { name: "按讲错的回答排序" }));
    expect(onSort).toHaveBeenCalledWith("wrong");
    // The row: the red count is a button named by its column, and pressing it is not pressing the row.
    const wrong = screen.getByRole("button", { name: "讲错的回答 14" });
    expect(wrong).toHaveClass("text-danger");
    await userEvent.click(wrong);
    expect(onWrong).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();
    // A cell without a handler is text that lets the press through to the row; the column keeps its width in every row.
    const quiet = screen.getByText("丁香医生").closest("li")?.querySelector("[data-list-cell='wrong']") as HTMLElement;
    expect(quiet.tagName).toBe("SPAN");
    expect(quiet.parentElement?.parentElement).toHaveClass("pointer-events-none");
    expect(screen.getByText("百度百科").closest("li")?.querySelector("[data-list-cell='cited']")?.parentElement).toHaveClass("w-24");
    expect(header.querySelectorAll(":scope > .w-24")).toHaveLength(3);
    // Opening the row still works from its title.
    await userEvent.click(screen.getByRole("button", { name: /百度百科/ }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("separates straight dividers from each row's rounded hover ground", () => {
    render(<List label="定时研究" divided><ListRow title="一" onOpen={() => {}} /><ListRow title="二" onOpen={() => {}} /></List>);
    expect(screen.getByRole("list", { name: "定时研究" })).toHaveClass("list-row-dividers");
    for (const row of screen.getAllByRole("listitem")) expect(row).toHaveClass("rounded", "hover:bg-surface-2");
  });
});

describe("Panel", () => {
  it("names the group outside one box, one item per row", () => {
    render(
      <Panel title="账户">
        <PanelRow label="用户名" control="cdss-access" />
        <PanelRow label="密码" control={<button type="button">修改</button>} />
      </Panel>,
    );
    const heading = screen.getByRole("heading", { name: "账户" });
    const box = screen.getByText("用户名").closest(".rounded-card");
    expect(box).not.toBeNull();
    expect(box?.contains(heading)).toBe(false);
    expect(screen.getByText("cdss-access")).toBeInTheDocument();
  });
});

describe("Switch", () => {
  it("is a switch that says its state by position, named by its label", async () => {
    const onChange = vi.fn();
    render(<Switch checked label="记忆" onChange={onChange} />);
    const control = screen.getByRole("switch", { name: "记忆" });
    expect(control).toHaveAttribute("aria-checked", "true");
    await userEvent.click(control);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

describe("Menu", () => {
  it("leaves focus in a dialog opened by an item and returns to the stable menu trigger after dismissal", async () => {
    const returnFocusRef = createRef<HTMLButtonElement>();
    function DownloadMenu() {
      const [downloading, setDownloading] = useState(false);
      return <>
        <Menu label="题录导出" items={[{ label: "PDF", onSelect: () => setDownloading(true) }]}>
          <button ref={returnFocusRef} type="button">题录导出</button>
        </Menu>
        {downloading && createPortal(<FormDialog title="下载进度" returnFocusRef={returnFocusRef} onClose={() => setDownloading(false)}>
          <p role="status">正在生成题录</p>
          <button type="button" onClick={() => setDownloading(false)}>完成</button>
        </FormDialog>, document.body)}
      </>;
    }
    render(<DownloadMenu />);
    const trigger = screen.getByRole("button", { name: "题录导出" });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("menuitem", { name: "PDF" }));
    const dialog = await screen.findByRole("dialog", { name: "下载进度" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    // Let the menu's deferred focus cleanup run before checking the new layer's ownership.
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(dialog).toHaveFocus();
    expect(trigger).not.toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "完成" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("opens from the quiet 「⋯」, focuses the first item and runs the chosen one", async () => {
    const onDelete = vi.fn();
    render(<Menu label="更多操作" items={[{ label: "重命名", onSelect: vi.fn() }, "separator", { label: "删除", destructive: true, onSelect: onDelete }]} />);
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    const first = await screen.findByRole("menuitem", { name: "重命名" });
    await vi.waitFor(() => expect(first).toHaveFocus());
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "删除" })).toHaveFocus();
    expect(screen.getByRole("menuitem", { name: "删除" })).toHaveClass("text-danger");
    await userEvent.keyboard("{Enter}");
    expect(onDelete).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

describe("Menu inside a layer", () => {
  it("takes its own Escape: the drawer around it stays open, and the next Escape closes the drawer", async () => {
    const onClose = vi.fn();
    render(<Drawer title="任务" onClose={onClose}><Menu label="更多" items={[{ label: "暂停任务", onSelect: vi.fn() }]}><button type="button">更多</button></Menu></Drawer>);
    await userEvent.click(screen.getByRole("button", { name: "更多" }));
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "更多" })).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Menu headings", () => {
  it("labels a group without being an item: no focus, no selection, and the arrow keys step over it", async () => {
    const onPick = vi.fn();
    render(<Menu label="选择范围" items={[
      { heading: "我的项目" }, { label: "我的研究", checked: true, onSelect: vi.fn() },
      "separator",
      { heading: "虚拟临床研究" }, { label: "新研究", checked: false, onSelect: onPick },
    ]} />);
    await userEvent.click(screen.getByRole("button", { name: "选择范围" }));
    expect(await screen.findByText("我的项目")).toBeInTheDocument();
    expect(screen.getByText("虚拟临床研究")).not.toHaveAttribute("role", "menuitemradio");
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["我的研究", "新研究"]);
    await vi.waitFor(() => expect(screen.getByRole("menuitemradio", { name: "我的研究" })).toHaveFocus());
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitemradio", { name: "新研究" })).toHaveFocus();
    await userEvent.click(screen.getByText("虚拟临床研究"));
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitemradio", { name: "新研究" }));
    expect(onPick).toHaveBeenCalledOnce();
  });
});

describe("SearchInput", () => {
  it("is a searchbox named and placeheld by one word", () => {
    render(<SearchInput label="搜索工具" />);
    const box = screen.getByRole("searchbox", { name: "搜索工具" });
    expect(box).toHaveAttribute("placeholder", "搜索工具");
    expect(box).toHaveClass("h-control", "bg-surface-2");
    render(<SearchInput label="搜索记忆" size="sm" />);
    expect(screen.getByRole("searchbox", { name: "搜索记忆" })).toHaveClass("h-sm");
  });

  // At 390 px a 256 px box stood in a 342 px column (frontier, zones: 2026-10-07 audit).
  it("is 256 px wide, and the width of its column on a phone", () => {
    render(<SearchInput label="搜索工具" />);
    const box = screen.getByRole("searchbox", { name: "搜索工具" }).closest("label");
    expect(box).toHaveClass("w-64", "max-sm:w-full");
  });

  it("keeps a caller's width from sm up and still fills the column on a phone", () => {
    render(<SearchInput label="搜索工具" className="w-72" />);
    const box = screen.getByRole("searchbox", { name: "搜索工具" }).closest("label");
    expect(box).toHaveClass("w-72", "max-sm:w-full");
    expect(box).not.toHaveClass("w-64");
  });

  it("can share a row on a phone when the caller says so", () => {
    render(<SearchInput label="搜索" className="min-w-0 flex-1 sm:w-64 sm:flex-none" />);
    expect(screen.getByRole("searchbox", { name: "搜索" }).closest("label")).toHaveClass("flex-1", "sm:w-64", "sm:flex-none");
  });

  it("offers no clear button unless the caller can clear", () => {
    render(<SearchInput label="搜索" value="肥胖" onChange={() => {}} />);
    expect(screen.queryByRole("button", { name: "清除搜索" })).not.toBeInTheDocument();
  });

  function Controlled({ onClear }: { onClear: () => void }) {
    const [value, setValue] = useState("");
    return <SearchInput label="搜索" value={value} onChange={(event) => setValue(event.target.value)} onClear={() => { onClear(); setValue(""); }} />;
  }

  it("clears the query from a button that exists only while there is one, and keeps the focus in the box", async () => {
    const onClear = vi.fn();
    render(<Controlled onClear={onClear} />);
    const box = screen.getByRole("searchbox", { name: "搜索" });
    expect(screen.queryByRole("button", { name: "清除搜索" })).not.toBeInTheDocument();
    await userEvent.type(box, "肥胖");
    expect(box).toHaveClass("pr-9");
    await userEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(onClear).toHaveBeenCalledOnce();
    expect(box).toHaveValue("");
    expect(box).toHaveFocus();
    expect(screen.queryByRole("button", { name: "清除搜索" })).not.toBeInTheDocument();
  });

  it("clears on Escape without that Escape reaching the page, and lets an empty box's Escape through", async () => {
    const onClear = vi.fn();
    const pageEscape = vi.fn();
    // The page's own Escape listener (a drawer, a dialog) sits on the document.
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") pageEscape(); };
    document.addEventListener("keydown", onKey);
    onTestFinished(() => document.removeEventListener("keydown", onKey));
    render(<Controlled onClear={onClear} />);
    const box = screen.getByRole("searchbox", { name: "搜索" });
    await userEvent.type(box, "肥胖");
    await userEvent.keyboard("{Escape}");
    expect(onClear).toHaveBeenCalledOnce();
    expect(box).toHaveValue("");
    expect(pageEscape, "the key cleared the query; it is not also the page's").not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onClear).toHaveBeenCalledOnce();
    expect(pageEscape).toHaveBeenCalledOnce();
  });

  it("still hands its input to a ref", () => {
    const ref = createRef<HTMLInputElement>();
    render(<SearchInput ref={ref} label="搜索" onClear={() => {}} />);
    expect(ref.current).toBe(screen.getByRole("searchbox", { name: "搜索" }));
  });
});
