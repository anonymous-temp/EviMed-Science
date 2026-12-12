import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EvidenceZonePublicationFields, type EvidenceZonePublicationHandle, type EvidenceZonePublicationFieldsProps } from "./EvidenceZonePublicationFields";
import { WEB_SESSION_ENDED_EVENT } from "@/lib/sessionLifecycle";
import { WebApiError } from "@/lib/apiClient";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: request }));
beforeEach(() => {
  request.mockReset();
  request.mockImplementation(async (operation: string) => operation === "create-permission" ? 1 : operation === "image-moderation" ? { msg: "合规" } : []);
});
afterEach(cleanup);
function open(props: Partial<EvidenceZonePublicationFieldsProps> = {}) {
  const ref = createRef<EvidenceZonePublicationHandle>();
  const defaults = { title: "心衰研究", scope: "持续关注心衰新证据", enabled: true, ...props };
  const ui = (overrides = {}) => <MemoryRouter initialEntries={["/app/frontier?view=zones&scope=mine"]}><EvidenceZonePublicationFields {...defaults} {...overrides} ref={ref} /></MemoryRouter>;
  const result = render(ui());
  return { ...result, ref, update: (next: Partial<EvidenceZonePublicationFieldsProps>) => result.rerender(ui(next)) };
}
async function ready() { await waitFor(() => expect(screen.getByRole("combobox", { name: "创建身份" })).not.toBeDisabled()); }
async function avatar() {
  const file = new File(["picture"], "avatar.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([137, 80, 78, 71]).buffer });
  fireEvent.change(screen.getByLabelText("选择专区头像"), { target: { files: [file] } });
  await screen.findByRole("img", { name: "专区头像预览" });
}
function payload(ref: React.RefObject<EvidenceZonePublicationHandle | null>) {
  let result;
  act(() => { result = ref.current!.getPayload(); });
  return result;
}

it("defers permission reads until publication is enabled and reports pending work", async () => {
  let resolve!: (value: unknown) => void;
  request.mockReturnValue(new Promise(done => { resolve = done; }));
  const onBusyChange = vi.fn();
  const { update, ref } = open({ enabled: false, onBusyChange });
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("专区简介")).not.toBeInTheDocument();
  update({ enabled: true });
  expect(request).toHaveBeenCalledWith("create-permission", {}, expect.any(AbortSignal));
  expect(ref.current!.isBusy()).toBe(true);
  expect(payload(ref)).toBeNull();
  await act(async () => resolve(1));
  await ready();
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
});

it("checks required profile fields and hands off an identical validated publication payload", async () => {
  const { ref } = open(); await ready();
  expect(payload(ref)).toBeNull();
  expect(screen.getByRole("button", { name: "上传专区头像" })).toHaveFocus();
  await avatar();
  expect(payload(ref)).toBeNull();
  expect(screen.getByRole("textbox", { name: "所属医疗机构" })).toHaveFocus();
  await userEvent.type(screen.getByRole("textbox", { name: "所属医疗机构" }), "循证医院");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "职称" }), "中级职称");
  expect(payload(ref)).toMatchObject({ title: "心衰研究", describe: "持续关注心衰新证据", type: 3, image: { name: "avatar.png", type: "image/png", base64: expect.any(String) }, institution: "循证医院", jobTitle: "中级职称", isPub: 0, publishAuth: 0, cardCorrelation: 0, users: "", school: "" });
  expect(request.mock.calls.some(([operation]) => operation === "create")).toBe(false);
});

it("clears inactive identity fields, keeps company exemption users, and preserves publication choices", async () => {
  const { ref } = open(); await ready(); await avatar();
  await userEvent.type(screen.getByRole("textbox", { name: "所属医疗机构" }), "医院资料");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "创建身份" }), "2");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "访问权限" }), "1");
  request.mockImplementation(async (operation: string) => operation === "users" ? [{ phonenumber: "13812345678", nickName: "同事" }] : 1);
  await userEvent.type(screen.getByRole("textbox", { name: "免认证用户" }), "同事");
  await userEvent.click(screen.getByRole("button", { name: "查询" }));
  await userEvent.click(await screen.findByRole("button", { name: "添加" }));
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "其他用户发布证据" }), "1");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "平台关联相关科普文章" }), "1");
  expect(payload(ref)).toMatchObject({ type: 2, institution: "", isPub: 1, users: "13812345678", publishAuth: 1, cardCorrelation: 1 });
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "创建身份" }), "4");
  expect(payload(ref)).toBeNull();
  expect(screen.getByRole("textbox", { name: "学校" })).toHaveFocus();
  await userEvent.type(screen.getByRole("textbox", { name: "学校" }), "医科大学");
  await userEvent.type(screen.getByRole("textbox", { name: "专业" }), "临床医学");
  expect(payload(ref)).toMatchObject({ type: 4, institution: "", school: "医科大学", major: "临床医学", isPub: 0, users: "" });
});

it("seeds the description from scope without overwriting an edited introduction", async () => {
  const { update } = open(); await ready();
  update({ scope: "新的关注范围" });
  expect(screen.getByRole("textbox", { name: "专区简介" })).toHaveValue("新的关注范围");
  await userEvent.clear(screen.getByRole("textbox", { name: "专区简介" }));
  await userEvent.type(screen.getByRole("textbox", { name: "专区简介" }), "自己的简介");
  update({ scope: "又一个范围" });
  expect(screen.getByRole("textbox", { name: "专区简介" })).toHaveValue("自己的简介");
});

it("does not accept a stale generated introduction after the title changed", async () => {
  const { update } = open(); await ready();
  let resolve!: (value: unknown) => void;
  request.mockImplementation((operation: string) => operation === "generate-description" ? new Promise(done => { resolve = done; }) : Promise.resolve(1));
  await userEvent.click(screen.getByRole("button", { name: "AI 帮我写" }));
  update({ title: "另一主题" });
  await act(async () => resolve("旧主题简介"));
  expect(screen.getByRole("textbox", { name: "专区简介" })).toHaveValue("持续关注心衰新证据");
});

it("rejects names unsupported by the provider before creating anything", async () => {
  const { ref } = open({ title: "GLP-1 心血管" }); await ready();
  expect(payload(ref)).toBeNull();
  expect(screen.getByText(/请修改上方名称/)).toHaveFocus();
  expect(request.mock.calls.every(([operation]) => operation === "create-permission")).toBe(true);
});

it("offers a permission retry and never validates a denied draft", async () => {
  request.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
  const { ref } = open();
  await screen.findByRole("button", { name: "重新确认" });
  expect(payload(ref)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "重新确认" }));
  await ready();
  expect(request).toHaveBeenCalledTimes(2);
});

it("keeps expired authorization distinct from a permission denial with a login recovery link", async () => {
  request.mockRejectedValue(new WebApiError("expired", { status: 401, code: "evimed_search_login_required" }));
  const { ref } = open();
  const link = await screen.findByRole("link", { name: "重新登录" });
  expect(link).toHaveAttribute("href", "/login?reauth=evimed&next=%2Fapp%2Ffrontier%3Fview%3Dzones%26scope%3Dmine");
  expect(payload(ref)).toBeNull();
});

it("discards moderated avatar and identity data at an account boundary", async () => {
  const { ref } = open(); await ready(); await avatar();
  await userEvent.type(screen.getByRole("textbox", { name: "所属医疗机构" }), "上一账号机构");
  act(() => { window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)); });
  await ready();
  expect(screen.queryByRole("img", { name: "专区头像预览" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "所属医疗机构" })).toHaveValue("");
  expect(payload(ref)).toBeNull();
});

it("aborts an in-flight avatar check when publication is disabled and ignores the late result", async () => {
  const { update } = open(); await ready();
  let resolve!: (value: unknown) => void, signal: AbortSignal | undefined;
  request.mockImplementation((operation: string, _body: unknown, sent: AbortSignal) => operation === "image-moderation" ? new Promise(done => { signal = sent; resolve = done; }) : Promise.resolve(1));
  const file = new File(["picture"], "avatar.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([137, 80]).buffer });
  fireEvent.change(screen.getByLabelText("选择专区头像"), { target: { files: [file] } });
  await waitFor(() => expect(signal).toBeDefined());
  update({ enabled: false });
  expect(signal!.aborted).toBe(true);
  await act(async () => resolve({ msg: "合规" }));
  update({ enabled: true }); await ready();
  expect(screen.queryByRole("img", { name: "专区头像预览" })).not.toBeInTheDocument();
});

it("seeds a rejected publication once and keeps corrections across rerenders", async () => {
  const initialPayload = { title: "旧标题", type: 1, describe: "需要修正的介绍", institution: "团队医院", jobTitle: "副高级职称", teamField: "心血管领域", teamHonor: "研究成果",
    image: { name: "existing.png", type: "image/png", base64: "iVBORw==" }, publishAuth: 1, cardCorrelation: 1 };
  const { ref, update } = open({ initialPayload }); await ready();
  expect(screen.getByRole("combobox", { name: "创建身份" })).toHaveValue("1");
  expect(screen.getByRole("textbox", { name: "所属医疗机构" })).toHaveValue("团队医院");
  expect(screen.getByRole("textbox", { name: "所获荣誉" })).toHaveValue("研究成果");
  expect(screen.getByRole("img", { name: "专区头像预览" })).toHaveAttribute("src", "data:image/png;base64,iVBORw==");
  await userEvent.clear(screen.getByRole("textbox", { name: "专区简介" }));
  await userEvent.type(screen.getByRole("textbox", { name: "专区简介" }), "已修正的介绍");
  update({ initialPayload: { ...initialPayload, describe: "迟到的旧值" } });
  expect(payload(ref)).toMatchObject({ title: "心衰研究", type: 1, describe: "已修正的介绍", institution: "团队医院", teamField: "心血管领域", publishAuth: 1, cardCorrelation: 1 });
  await avatar();
  expect(payload(ref)).toMatchObject({ image: { name: "avatar.png" } });
  expect(request.mock.calls.some(([operation]) => operation === "create")).toBe(false);
});

it("restores company exemptions but never carries a recovery draft across accounts", async () => {
  const initialPayload = { type: 2, describe: "企业专区", isPub: 1, users: "13812345678;13912345678;13812345678", image: { name: "existing.png", type: "image/png", base64: "iVBORw==" } };
  const { ref } = open({ initialPayload }); await ready();
  expect(screen.getByRole("combobox", { name: "访问权限" })).toHaveValue("1");
  expect(screen.getByRole("button", { name: "移除138****5678" })).toBeInTheDocument();
  expect(payload(ref)).toMatchObject({ type: 2, isPub: 1, users: "13812345678;13912345678" });
  act(() => { window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)); });
  await ready();
  expect(screen.getByRole("combobox", { name: "创建身份" })).toHaveValue("3");
  expect(screen.queryByRole("img", { name: "专区头像预览" })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "专区简介" })).toHaveValue("持续关注心衰新证据");
});
