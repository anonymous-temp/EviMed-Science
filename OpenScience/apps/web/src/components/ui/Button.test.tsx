import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { Button, buttonClasses } from "./Button";

describe("Button", () => {
  it("renders a button that defaults to type=button (never an accidental submit)", () => {
    render(<Button>保存</Button>);
    const btn = screen.getByRole("button", { name: "保存" });
    expect(btn).toHaveAttribute("type", "button");
  });

  it("keeps an explicit type=submit when asked", () => {
    render(<Button type="submit">登录</Button>);
    expect(screen.getByRole("button", { name: "登录" })).toHaveAttribute("type", "submit");
  });

  it("fires onClick and forwards refs", async () => {
    const onClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    render(
      <Button ref={ref} onClick={onClick}>
        确定
      </Button>,
    );
    await userEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });

  it("uses upstream action variants while preserving the public size geometry", () => {
    render(
      <>
        <Button variant="primary">主按钮</Button>
        <Button variant="secondary">次按钮</Button>
        <Button variant="ghost">旧名</Button>
        <Button variant="text" destructive>移除</Button>
        <Button variant="danger" size="sm">
          删除
        </Button>
      </>,
    );
    // 36 is a page's control height (md); `sm` is 28 with 14 px text, inside a
    // row (spec §16.3, appendix E #9).
    expect(screen.getByRole("button", { name: "主按钮" })).toHaveClass("astryx-button", "h-control", "text-ui");
    expect(screen.getByRole("button", { name: "主按钮" })).toHaveAttribute("data-variant", "primary");
    // No outline buttons: the secondary look is a grey ground, and `ghost` is its retired name.
    for (const name of ["次按钮", "旧名"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveClass("astryx-button");
      expect(button).toHaveAttribute("data-variant", "secondary");
      expect(button.className).not.toMatch(/(^|\s)border(\s|$)/);
    }
    expect(screen.getByRole("button", { name: "移除" })).toHaveClass("text-danger");
    expect(screen.getByRole("button", { name: "移除" })).toHaveAttribute("data-variant", "ghost");
    expect(screen.getByRole("button", { name: "删除" })).toHaveClass("h-sm", "text-ui");
    expect(screen.getByRole("button", { name: "删除" })).toHaveAttribute("data-variant", "destructive");
  });

  it("merges caller classes with conflict resolution", () => {
    render(<Button className="h-11 w-full">宽按钮</Button>);
    expect(screen.getByRole("button", { name: "宽按钮" })).toHaveClass("h-11", "w-full");
    expect(screen.getByRole("button", { name: "宽按钮" })).not.toHaveClass("h-control");
  });

  it("loading shows a spinner and sets busy semantics without removing keyboard focusability", () => {
    render(<Button loading>保存中</Button>);
    const btn = screen.getByRole("button", { name: "保存中" });
    // Activation guards block repeat intent while the button remains focusable.
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).toHaveAttribute("aria-busy", "true");
    expect(btn.querySelector(".animate-spin")).not.toBeNull();
  });

  it("disabled blocks interaction without showing a spinner", () => {
    render(<Button disabled>不可用</Button>);
    const btn = screen.getByRole("button", { name: "不可用" });
    expect(btn).toBeDisabled();
    expect(btn).not.toHaveAttribute("aria-busy");
    expect(btn.querySelector(".animate-spin")).toBeNull();
  });
});

describe("buttonClasses", () => {
  it("exposes the same look as a class string for non-button elements", () => {
    expect(buttonClasses({ variant: "ghost" })).toContain("bg-surface");
    expect(buttonClasses({ variant: "danger", size: "sm" })).toContain("bg-error");
    expect(buttonClasses({ className: "w-full" })).toContain("w-full");
    expect(buttonClasses()).toContain("bg-accent");
    // 44 px is a form's primary action and nothing else.
    expect(buttonClasses({ size: "lg" })).toContain("h-form-primary");
  });
});

it("guards busy mouse, keyboard and submit activation while preserving focus and name", async () => {
 const click=vi.fn(),submit=vi.fn(e=>e.preventDefault());
 const view=render(<form onSubmit={submit}><Button type="submit" onClick={click}>Save</Button></form>);
 const button=screen.getByRole("button",{name:"Save"});button.focus();
 view.rerender(<form onSubmit={submit}><Button type="submit" loading onClick={click}>Save</Button></form>);
 expect(button).toHaveFocus();await userEvent.click(button);await userEvent.keyboard("{Enter} ");
 expect(click).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
});

it.each(["sm", "md", "lg"] as const)("keeps the same %s content footprint and accessible name through loading", (size) => {
  const label = "Save this deliberately long action label";
  const content = <><svg aria-hidden="true" data-testid="action-icon" /><span>{label}</span></>;
  const view = render(<Button size={size}>{content}</Button>);
  const button = screen.getByRole("button", { name: label });
  const footprint = button.querySelector("[data-button-content]");
  const icon = screen.getByTestId("action-icon");
  expect(footprint).not.toHaveClass("opacity-0");
  expect(button.querySelector("[data-button-spinner]")).toBeNull();

  view.rerender(<Button size={size} loading>{content}</Button>);
  expect(screen.getByRole("button", { name: label })).toBe(button);
  expect(button.querySelector("[data-button-content]")).toBe(footprint);
  expect(screen.getByTestId("action-icon")).toBe(icon);
  expect(footprint).toHaveClass("opacity-0");
  expect(footprint).not.toHaveAttribute("aria-hidden");
  expect(footprint).not.toHaveAttribute("hidden");
  const spinner = button.querySelector("[data-button-spinner]");
  expect(spinner).toHaveClass("absolute", "inset-0", "pointer-events-none");
  expect(spinner).toHaveAttribute("aria-hidden", "true");
  // Upstream owns intermediate label wrappers; the overlay still belongs to
  // this same positioned button and sits outside its intrinsic footprint.
  expect(spinner?.closest("button")).toBe(button);
  expect(footprint).not.toContainElement(spinner as HTMLElement);

  view.rerender(<Button size={size} loading={false}>{content}</Button>);
  expect(button.querySelector("[data-button-content]")).toBe(footprint);
  expect(footprint).not.toHaveClass("opacity-0");
  expect(screen.getByTestId("action-icon")).toBe(icon);
  expect(button.querySelector("[data-button-spinner]")).toBeNull();
});

it("loading takes temporary disabled ownership for legacy disabled=busy callers",async()=>{
 const click=vi.fn();const view=render(<Button loading={false} disabled={false} onClick={click}>Save</Button>);
 const button=screen.getByRole('button',{name:'Save'});button.focus();view.rerender(<Button loading disabled onClick={click}>Save</Button>);
 expect(button).toHaveFocus();expect(button).not.toBeDisabled();expect(button).toHaveAttribute('aria-disabled','true');
 await userEvent.click(button);await userEvent.keyboard('{Enter} ');expect(click).not.toHaveBeenCalled();
 view.rerender(<Button loading={false} disabled onClick={click}>Save</Button>);expect(button).toBeDisabled();
});

it("preserves explicit accessible names and descriptions for rich content", () => {
  render(<>
    <span id="button-description">附加说明</span>
    <span id="button-external-name">外部名称</span>
    <Button aria-label="明确名称" aria-describedby="button-description"><svg aria-hidden="true" /><span>可见内容</span></Button>
    <Button aria-labelledby="button-external-name" aria-label="次要名称" loading><span>操作内容</span></Button>
  </>);
  expect(screen.getByRole("button", { name: "明确名称" })).toHaveAccessibleDescription("附加说明");
  expect(screen.getByRole("button", { name: "外部名称" })).toHaveAttribute("aria-busy", "true");
});

it("keeps native title naming when the content has no text", () => {
  render(<Button title="图标操作"><svg aria-hidden="true" /></Button>);
  expect(screen.getByRole("button", { name: "图标操作" })).toHaveAttribute("title", "图标操作");
});

it("keeps native form association, submitter fields and disabled semantics", async () => {
  const submit = vi.fn((event) => event.preventDefault());
  const { rerender } = render(<><form id="button-form" onSubmit={submit} /><Button form="button-form" type="submit" name="intent" value="save" formNoValidate actionKind="external">提交</Button></>);
  const button = screen.getByRole("button", { name: "提交" });
  expect(button).toHaveAttribute("name", "intent");
  expect(button).toHaveAttribute("value", "save");
  expect(button).toHaveAttribute("formnovalidate");
  expect(button).toHaveAttribute("data-action-kind", "external");
  await userEvent.click(button);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0][0].nativeEvent.submitter).toBe(button);

  rerender(<><form id="button-form" onSubmit={submit} /><Button form="button-form" type="submit" name="intent" value="save" disabled>提交</Button></>);
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("name", "intent");
  expect(button).not.toHaveAttribute("aria-disabled");
  await userEvent.click(button);
  expect(submit).toHaveBeenCalledTimes(1);
});

it("forwards native focus, pointer and non-activation keyboard events once", async () => {
  const focus = vi.fn(), mouseDown = vi.fn(), keyDown = vi.fn();
  render(<Button title="浏览器提示" onFocus={focus} onMouseDown={mouseDown} onKeyDown={keyDown}>操作</Button>);
  const button = screen.getByRole("button", { name: "操作" });
  await userEvent.click(button);
  expect(focus).toHaveBeenCalledTimes(1);
  expect(mouseDown).toHaveBeenCalledTimes(1);
  expect(button).toHaveAttribute("title", "浏览器提示");
  await userEvent.keyboard("{ArrowDown}");
  expect(keyDown).toHaveBeenCalledTimes(1);
  expect(keyDown.mock.calls[0][0].key).toBe("ArrowDown");
});
