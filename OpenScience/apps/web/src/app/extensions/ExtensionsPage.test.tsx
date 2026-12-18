import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { UnsavedRouteGuard } from "@/app/layout/UnsavedRouteGuard";
import { WebApiError, getWebProjectId, setWebProjectId } from "@/lib/apiClient";
import { useProjectStore } from "@/lib/projects";
import { useToastStore } from "@/lib/toast";
import { ExtensionsPage } from "./ExtensionsPage";

const NativeRequest = globalThis.Request;
beforeAll(() => { globalThis.Request = class extends NativeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) { super(input, init ? { ...init, signal: undefined } : init); }
}; });
afterAll(() => { globalThis.Request = NativeRequest; });

// Existing authoring and deep-link journeys remain supported by the new catalogue.
const skills = vi.hoisted(() => ({ listPlatformSkills: vi.fn(), projectPlatformSkills: vi.fn(), listPersonalSkills: vi.fn(), pendingPersonalSkillTransfers: vi.fn(),
  getPersonalSkill: vi.fn(), personalSkillHistory: vi.fn(), personalSkillDefaults: vi.fn(), projectSkills: vi.fn(), personalSkillSupply: vi.fn(), createPersonalSkill: vi.fn(), saveProjectSkills: vi.fn(), saveProjectPlatformSkills: vi.fn() }));
const extensions = vi.hoisted(() => ({ projectPatientMatching: vi.fn(), inventory: vi.fn(), extensionCatalogue: vi.fn(), extensionInstallations: vi.fn(), projectExtensions: vi.fn(), projectBuiltinPlugins: vi.fn() }));
const api = vi.hoisted(() => ({ listWebPlugins: vi.fn(), fetchWebMe: vi.fn() }));
vi.mock("@/lib/skillLibraryClient", async original => ({ ...(await original<object>()), ...skills }));
vi.mock("@/lib/extensionsClient", async original => ({ ...(await original<object>()), ...extensions }));
vi.mock("@/lib/apiClient", async original => ({ ...(await original<object>()), ...api }));
const mine = { id: "skill:mine", revision: 1, payload: { title: "我的检索方案", description: "自己写的", instructions: "Use sources.", nativeName: "personal-x", digest: "sha256:x", resources: [], prepared: true }, createdAt: "", updatedAt: "", deletedAt: null };
function Where() { return <p data-testid="where">{useLocation().pathname}</p>; }
function open(path: string) { return render(<MemoryRouter initialEntries={[path]}><UnsavedRouteGuard /><Where /><Routes><Route path="/app/extensions/:tab/:itemId?" element={<ExtensionsPage />} /></Routes></MemoryRouter>); }
const row = (name: string, group: string, extra: object = {}) => ({ id: `curated:${name}`, name, title: `${group}技能 ${name}`, use: `${name} 的一句话用途`, group, source: "platform", canCopy: true, requirement: { required: false, reason: null }, ...extra });
const platformList = { groups: ["科研分析", "长任务", "循证 GEO"], geoGroup: "循证 GEO", loopxGroup: "长任务", items: [row("a", "科研分析"), row("b", "科研分析")] };
const inventoryItem = (id: string, title: string, use: string, extra: object = {}) => ({ id, title, use, icon: "Wrench", state: "on", control: { kind: "none" }, opens: { kind: "drawer" }, does: `${title}做什么`, how: `${title}怎么用`, ...extra });
beforeEach(() => {
  vi.resetAllMocks();
  extensions.projectPatientMatching.mockResolvedValue({ available: false, selected: null });
  useProjectStore.setState({ currentId: "owned-project", projects: [{ id: "owned-project", name: "我的研究" }] });
  skills.listPlatformSkills.mockResolvedValue({ groups: [], geoGroup: "循证 GEO", loopxGroup: "长任务", items: [] });
  skills.projectPlatformSkills.mockResolvedValue({ id: "policy", revision: 1, payload: { disabled: [] }, items: [], activation: { phase: "effective", savedRevision: 1, effectiveRevision: 1, error: null } });
  skills.listPersonalSkills.mockResolvedValue({ items: [], nextCursor: null });
  skills.pendingPersonalSkillTransfers.mockResolvedValue({ items: [], nextCursor: null });
  skills.personalSkillHistory.mockResolvedValue([]);
  skills.personalSkillDefaults.mockResolvedValue({ revision: 1, payload: { skills: [] } });
  skills.projectSkills.mockResolvedValue({ revision: 1, payload: { skills: [] } });
  skills.personalSkillSupply.mockResolvedValue(null);
  skills.saveProjectSkills.mockResolvedValue({ revision: 2, payload: { skills: [] } });
  extensions.inventory.mockResolvedValue({ projectId: "owned-project", groups: [], researchTools: { count: 0, groups: [] } });
  extensions.extensionCatalogue.mockResolvedValue({ items: [], generatedAt: "" });
  extensions.extensionInstallations.mockResolvedValue({ items: [], nextCursor: null });
  extensions.projectExtensions.mockResolvedValue({ revision: 0, selections: [], effectiveGeneration: null });
  extensions.projectBuiltinPlugins.mockResolvedValue({ revision: 1, payload: { disabled: [] }, items: [], activation: { phase: "saved", savedRevision: 1, effectiveRevision: null, error: null } });
  window.sessionStorage.clear();
  api.fetchWebMe.mockImplementation(async ({ projectId }: { projectId: string }) => ({ user: { id: "owner" }, project: { id: projectId } }));
  api.listWebPlugins.mockResolvedValue([]);
});

const openCreate = async () => {
  open("/app/extensions/skills");
  await userEvent.click(await screen.findByRole("button", { name: "添加技能" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "创建技能" }));
  return screen.getByRole("region", { name: "新建技能" });
};
const created = { ...mine, id: "skill:created", revision: 1 };

it.each(["/app/extensions/discover", "/app/extensions/installed"])("添加技能 is the header's one primary action on %s, beside the title and not in the filter row", async path => {
  open(path);
  const add = await screen.findByRole("button", { name: "添加技能" });
  // DESIGN.md 「页面结构」 rule 3: the release walk of evimed-b559d4b7ebd0-1 found it in the toolbar, 73 px down, under the header's row.
  expect(add.closest("[data-page-header]")).not.toBeNull();
  expect(add.closest("[data-toolbar]")).toBeNull();
  expect(add).toHaveAttribute("data-variant", "primary");
  expect(add).toHaveClass("h-control");
  expect(document.querySelectorAll('[data-page-header] [data-variant="primary"], [data-page-header] .bg-accent')).toHaveLength(1);
  await userEvent.click(add);
  expect(screen.getByRole("menuitem", { name: "导入技能" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "创建技能" })).toBeInTheDocument();
});

it("creating a skill saves it from the drawer, selects it for the current project and opens it at its own address", async () => {
  skills.createPersonalSkill.mockResolvedValue(created);
  skills.getPersonalSkill.mockResolvedValue(created);
  skills.projectSkills.mockResolvedValue({ revision: 7, payload: { skills: [{ skillId: "skill:other", revision: 3 }] } });
  const drawer = await openCreate();
  await userEvent.type(within(drawer).getByLabelText("名称"), "我的检索方案");
  await userEvent.type(within(drawer).getByLabelText("用途"), "核对检索资料时使用。");
  await userEvent.type(within(drawer).getByLabelText("技能说明"), "先查指南，再查试验登记。");
  await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(skills.createPersonalSkill).toHaveBeenCalledWith({ expectedRevision: 0, title: "我的检索方案", description: "核对检索资料时使用。", instructions: "先查指南，再查试验登记。" }));
  // The skill is on for the project the reader is in without a second visit.
  await waitFor(() => expect(skills.saveProjectSkills).toHaveBeenCalledTimes(1));
  expect(skills.saveProjectSkills).toHaveBeenCalledWith("owned-project", 7, [{ skillId: "skill:other", revision: 3 }, { skillId: "skill:created", revision: 1 }]);
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/extensions/skills/skill%3Acreated"));
  expect(await screen.findByRole("dialog", { name: "我的检索方案" })).toBeInTheDocument();
});

it("the create form says what the purpose and the text are for, with an example in each field and the switch on", async () => {
  const drawer = await openCreate();
  expect(within(drawer).getByLabelText("名称")).toHaveAttribute("placeholder", "例如：随访资料整理");
  const purpose = within(drawer).getByLabelText("用途");
  expect(purpose).toHaveAttribute("placeholder", expect.stringContaining("例如：我给出一批随访记录"));
  expect(purpose).toHaveAccessibleDescription("写清什么时候该用它。对话里 EviMed Science 靠这一句决定要不要用到这个技能。");
  const text = within(drawer).getByLabelText("技能说明");
  expect(text).toHaveAttribute("placeholder", expect.stringContaining("需要的输入：…"));
  expect(text).toHaveAccessibleDescription("写清怎么做：需要什么输入、分几步、产出什么、哪些事不能做。");
  expect(text).not.toHaveClass("font-mono");
  expect(within(drawer).getByRole("switch", { name: "保存后在“我的研究”里使用" })).toBeChecked();
});

it("a skill saved with the switch off is not selected for the project", async () => {
  skills.createPersonalSkill.mockResolvedValue(created);
  skills.getPersonalSkill.mockResolvedValue(created);
  const drawer = await openCreate();
  await userEvent.type(within(drawer).getByLabelText("名称"), "我的检索方案");
  await userEvent.type(within(drawer).getByLabelText("用途"), "核对检索资料时使用。");
  await userEvent.type(within(drawer).getByLabelText("技能说明"), "先查指南。");
  await userEvent.click(within(drawer).getByRole("switch", { name: "保存后在“我的研究”里使用" }));
  await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/extensions/skills/skill%3Acreated"));
  expect(skills.saveProjectSkills).not.toHaveBeenCalled();
});

it("an empty or space-only name or text is named in place and nothing is sent", async () => {
  const drawer = await openCreate();
  await userEvent.type(within(drawer).getByLabelText("名称"), "   ");
  await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));
  expect(within(drawer).getByText("请填写名称")).toBeInTheDocument();
  expect(within(drawer).getByLabelText("名称")).toHaveFocus();
  expect(within(drawer).getByText("请写出这个技能怎么做")).toBeInTheDocument();
  expect(skills.createPersonalSkill).not.toHaveBeenCalled();
  // The sentence leaves as soon as the field is being filled in.
  await userEvent.type(within(drawer).getByLabelText("名称"), "检索");
  expect(within(drawer).queryByText("请填写名称")).not.toBeInTheDocument();
  expect(within(drawer).getByText("请写出这个技能怎么做")).toBeInTheDocument();
  await userEvent.type(within(drawer).getByLabelText("用途"), "核对检索资料时使用。");
  await userEvent.type(within(drawer).getByLabelText("技能说明"), "  \n ");
  await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));
  expect(within(drawer).getByText("请写出这个技能怎么做")).toBeInTheDocument();
  expect(within(drawer).getByLabelText("技能说明")).toHaveFocus();
  expect(skills.createPersonalSkill).not.toHaveBeenCalled();
});

it("two clicks on 保存 while the first is on its way make one skill", async () => {
  let finish!: (value: typeof created) => void;
  skills.createPersonalSkill.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  skills.getPersonalSkill.mockResolvedValue(created);
  const drawer = await openCreate();
  await userEvent.type(within(drawer).getByLabelText("名称"), "我的检索方案");
  await userEvent.type(within(drawer).getByLabelText("用途"), "核对检索资料时使用。");
  await userEvent.type(within(drawer).getByLabelText("技能说明"), "先查指南。");
  const save = within(drawer).getByRole("button", { name: "保存" });
  await userEvent.click(save);
  await userEvent.click(save);
  fireEvent.submit(drawer.querySelector("form")!);
  expect(skills.createPersonalSkill).toHaveBeenCalledTimes(1);
  // The drawer does not close under a save that has not finished.
  await userEvent.click(within(drawer).getByRole("button", { name: "返回技能列表" }));
  expect(screen.getByRole("region", { name: "新建技能" })).toBeInTheDocument();
  finish(created);
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/extensions/skills/skill%3Acreated"));
  expect(skills.createPersonalSkill).toHaveBeenCalledTimes(1);
  expect(skills.saveProjectSkills).toHaveBeenCalledTimes(1);
});

it("a skill that was saved but could not be switched on for the project is kept, opened, and the reader is told where to turn it on", async () => {
  skills.createPersonalSkill.mockResolvedValue(created);
  skills.getPersonalSkill.mockResolvedValue(created);
  skills.saveProjectSkills.mockRejectedValue(new WebApiError("later", { status: 503 }));
  const drawer = await openCreate();
  await userEvent.type(within(drawer).getByLabelText("名称"), "我的检索方案");
  await userEvent.type(within(drawer).getByLabelText("用途"), "核对检索资料时使用。");
  await userEvent.type(within(drawer).getByLabelText("技能说明"), "先查指南。");
  await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/extensions/skills/skill%3Acreated"));
  expect(await screen.findByRole("dialog", { name: "我的检索方案" })).toBeInTheDocument();
  expect(useToastStore.getState().toasts.map(toast => toast.message)).toContain("技能已保存，但没能在当前项目启用，可在详情里打开。");
});

it("a skill the server refused to create says why and leaves the form as it was", async () => {
  skills.createPersonalSkill.mockRejectedValue(new WebApiError("bad", { status: 400, code: "extension_contract_invalid" }));
  const drawer = await openCreate();
  await userEvent.type(within(drawer).getByLabelText("名称"), "我的检索方案");
  await userEvent.type(within(drawer).getByLabelText("用途"), "核对检索资料时使用。");
  await userEvent.type(within(drawer).getByLabelText("技能说明"), "先查指南。");
  await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));
  expect(await within(drawer).findByRole("alert")).toHaveTextContent("提交的内容格式不正确，请检查后重新提交。");
  expect(screen.getByRole("region", { name: "新建技能" })).toBeInTheDocument();
  expect(within(drawer).getByLabelText("名称")).toHaveValue("我的检索方案");
  expect(skills.saveProjectSkills).not.toHaveBeenCalled();
});

it("an address that names one of the reader's skills opens it, and closing returns to the list", async () => {
  skills.listPersonalSkills.mockResolvedValue({ items: [mine], nextCursor: null });
  skills.getPersonalSkill.mockResolvedValue(mine);
  open("/app/extensions/skills/skill:mine");
  const drawer = await screen.findByRole("dialog", { name: "我的检索方案" });
  await userEvent.click(within(drawer).getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/app\/extensions\/installed$/));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("an empty native purpose is refused in place before saving, then clears as it is supplied", async () => {
  const drawer = await openCreate();
  await userEvent.type(within(drawer).getByLabelText("名称"), "检索核对");
  await userEvent.type(within(drawer).getByLabelText("技能说明"), "Preserve quotations.");
  await userEvent.type(within(drawer).getByLabelText("用途"), "   ");
  await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));
  expect(within(drawer).getByText("请写出什么时候使用这个技能")).toBeInTheDocument();
  expect(within(drawer).getByLabelText("用途")).toHaveFocus();
  expect(within(drawer).getByLabelText("用途")).toHaveAttribute("aria-required", "true");
  expect(skills.createPersonalSkill).not.toHaveBeenCalled();
  await userEvent.type(within(drawer).getByLabelText("用途"), "核对来源时使用。");
  expect(within(drawer).queryByText("请写出什么时候使用这个技能")).not.toBeInTheDocument();
});

it("the long task's entry skill is listed under its own group with the long task's mark, and no switch", async () => {
  skills.listPlatformSkills.mockResolvedValue({ ...platformList, items: [...platformList.items,
    row("loopx", "长任务", { id: "loopx:loopx", title: "长任务", canCopy: false, requirement: { required: true, reason: "long-task-engine" } })] });
  open(`/app/extensions/installed?group=${encodeURIComponent("长任务")}`);
  const added = (await screen.findByRole("button", { name: "长任务" })).closest("li")!;
  expect(added.querySelector("svg.lucide-repeat")).not.toBeNull();
  expect(screen.queryByRole("button", { name: "科研分析技能 a" })).not.toBeInTheDocument();
  expect(within(added).queryByRole("switch")).not.toBeInTheDocument();
  expect(within(added).queryByRole("button", { name: /应用/ })).not.toBeInTheDocument();
});

it("the 循证 GEO method pack's index is its own group with the module's radar, and its retired name still finds it without being shown", async () => {
  skills.listPlatformSkills.mockResolvedValue({ ...platformList, items: [...platformList.items,
    row("geo-x", "循证 GEO", { id: "geo-private:geo-x", title: "证据缺口分析", canCopy: false, requirement: { required: true, reason: "private-workflow" } })] });
  open("/app/extensions/installed");
  await screen.findByRole("button", { name: "科研分析技能 a" });
  await userEvent.type(screen.getByRole("searchbox", { name: "搜索技能与插件" }), "循证传播");
  const pack = (await screen.findByRole("button", { name: "证据缺口分析" })).closest("li")!;
  expect(pack.querySelector("svg.lucide-radar")).not.toBeNull();
  expect(screen.queryByRole("button", { name: "科研分析技能 a" })).not.toBeInTheDocument();
  expect(screen.queryByText(/循证传播/)).not.toBeInTheDocument();
});

it("describes page-opening plugins before an explicit launch and leaves system entries without switches", async () => {
  extensions.inventory.mockResolvedValue({ projectId: "owned-project", researchTools: { count: 0, groups: [] }, groups: [{ id: "conversation", title: "对话里的能力", items: [
    inventoryItem("loopx", "长任务", "给一个要做很多步的目标，它会自己一步步做下去。", { icon: "Repeat" }),
    inventoryItem("memory", "记忆", "记住你说过的偏好和项目背景。", { icon: "Brain", opens: { kind: "page", to: "/app/memory" } }),
    inventoryItem("basics", "基础能力", "待办清单、并行子任务、交付文件。", { icon: "Layers" }),
  ] }] });
  open("/app/extensions/installed?type=plugins");
  const memory = await screen.findByRole("button", { name: "记忆" });
  expect(screen.queryByRole("link", { name: "记忆" })).not.toBeInTheDocument();
  for (const title of ["长任务", "基础能力"]) {
    const item = screen.getByRole("button", { name: title }).closest("li")!;
    expect(within(item).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(item).queryByRole("button", { name: /应用/ })).not.toBeInTheDocument();
  }
  await userEvent.click(memory);
  const details = await screen.findByRole("dialog", { name: "记忆" });
  expect(within(details).getByRole("link", { name: "开始使用" })).toHaveAttribute("href", "/app/memory");
  expect(screen.getByTestId("where")).toHaveTextContent("/app/extensions/installed");
  await userEvent.click(within(details).getByRole("button", { name: "关闭" }));
  expect(screen.queryByText(/系统提供|始终开启/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "基础能力" }));
  expect(await screen.findByRole("dialog", { name: "基础能力" })).toBeInTheDocument();
});

it("opens the installed topic plugin description in place", async () => {
  const view = "installed";
  const purpose = "根据近期医学进展推荐检索主题，可查看相关来源。";
  const does = "从近30天的文献、指南、药品与试验进展中选取主题，并提供原始资料依据。";
  const how = "打开医学检索首页，选择检索类别，点击主题填入搜索框。";
  extensions.inventory.mockResolvedValue({ projectId: "owned-project", researchTools: { count: 0, groups: [] }, groups: [{
    id: "conversation", title: "对话里的能力", items: [inventoryItem("search-topics", "检索主题推荐", purpose,
      { does, how, publisher: "EviMed Science", opens: { kind: "page", to: "/app/search" } })],
  }] });
  open(`/app/extensions/${view}?type=plugins`);
  const title = await screen.findByRole("button", { name: "检索主题推荐" });
  expect(screen.queryByRole("link", { name: "检索主题推荐" })).toBeNull();
  const entry = title.closest("li")!;
  expect(within(entry).getByText(purpose)).toBeInTheDocument();
  await userEvent.click(within(entry).getByRole("button", { name: "查看详情" }));
  const details = await screen.findByRole("dialog", { name: "检索主题推荐" });
  expect(within(details).getByText(does)).toBeInTheDocument();
  expect(within(details).getByText(how)).toBeInTheDocument();
  expect(within(details).getByRole("link", { name: "开始使用" })).toHaveAttribute("href", "/app/search");
  expect(screen.getByTestId("where")).toHaveTextContent(`/app/extensions/${view}`);
  await userEvent.click(within(details).getByRole("button", { name: "关闭" }));
  title.focus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByRole("dialog", { name: "检索主题推荐" })).toBeInTheDocument();
  expect(screen.getByTestId("where")).toHaveTextContent(`/app/extensions/${view}`);
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "检索主题推荐" })).toBeNull();
  expect(title).toHaveFocus();
});

it("an address with no such tab, and the retired discovery address, go to what is added", async () => {
  skills.listPlatformSkills.mockResolvedValue(platformList);
  open("/app/extensions/nothing");
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/extensions/installed"));
  expect(await screen.findByRole("button", { name: "科研分析技能 a" })).toBeInTheDocument();
});


it("returns from main-area creation only after discarding, and keeps the same draft when cancelled", async () => {
  const editor = await openCreate();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  await userEvent.type(within(editor).getByLabelText("名称"), "Draft skill");
  await userEvent.click(screen.getByRole("button", { name: "返回技能列表" }));
  const confirm = screen.getByRole("alertdialog");
  await userEvent.click(within(confirm).getByRole("button", { name: "取消" }));
  expect(screen.getByLabelText("名称")).toHaveValue("Draft skill");
  await userEvent.click(screen.getByRole("button", { name: "返回技能列表" }));
  await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  expect(screen.queryByRole("region", { name: "新建技能" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "添加技能" })).toBeInTheDocument();
});


it("cancels a project switch before identity, storage and draft change, then switches after explicit discard", async () => {
  setWebProjectId("owned-project");
  api.fetchWebMe.mockImplementation(async ({ projectId }: {projectId: string}) => ({user: {id: "owner"},project:{id:projectId,name:"Project"}}));
  await openCreate();
  await userEvent.type(screen.getByLabelText("名称"), "Original project draft");
  let switching!: Promise<void>;
  await act(async () => { switching = useProjectStore.getState().select("second-project"); });
  expect(api.fetchWebMe).not.toHaveBeenCalledWith({ projectId: "second-project" });
  expect(getWebProjectId()).toBe("owned-project");
  expect(useProjectStore.getState().currentId).toBe("owned-project");
  await userEvent.click(screen.getByRole("button", { name: "取消" }));
  await switching;
  expect(screen.getByLabelText("名称")).toHaveValue("Original project draft");
  expect(useProjectStore.getState().switching).toBeNull();
  await act(async () => { switching = useProjectStore.getState().select("second-project"); });
  await userEvent.click(screen.getByRole("button", { name: "放弃修改并切换" }));
  await switching;
  expect(api.fetchWebMe).toHaveBeenCalledWith({ projectId: "second-project" });
  expect(getWebProjectId()).toBe("second-project");
  expect(useProjectStore.getState().currentId).toBe("second-project");
  expect(screen.queryByLabelText("名称")).not.toBeInTheDocument();
});

it("browser Back keeps a dirty personal edit on cancel and restores the catalogue after discard", async () => {
  skills.getPersonalSkill.mockResolvedValue(mine);
  const router = createMemoryRouter([{ path: "/app/extensions/:tab/:itemId?", element: <><UnsavedRouteGuard /><ExtensionsPage /></> }],
    { initialEntries: ["/app/extensions/installed", "/app/extensions/skills/skill%3Amine"], initialIndex: 1 });
  render(<RouterProvider router={router} />);
  await screen.findByRole("dialog", { name: "我的检索方案" });
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
  await userEvent.type(screen.getByLabelText("名称"), " draft");
  await act(() => router.navigate(-1));
  await userEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByLabelText("名称")).toHaveValue("我的检索方案 draft");
  await act(() => router.navigate(-1));
  await userEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
  expect(await screen.findByRole("heading", { name: "技能与插件" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "添加技能" })).toBeInTheDocument();
  expect(screen.queryByLabelText("名称")).not.toBeInTheDocument();
});


it("asks again if a draft changes while the requested project's access proof is pending", async () => {
  let prove!: (value: unknown) => void;
  api.fetchWebMe.mockImplementation(({projectId}: {projectId:string}) => projectId === "second-project" ? new Promise(resolve => { prove = resolve; }) : Promise.resolve({user:{id:"owner"},project:{id:projectId}}));
  await openCreate();
  await userEvent.type(screen.getByLabelText("名称"), "First draft");
  let switching!: Promise<void>;
  await act(async () => { switching = useProjectStore.getState().select("second-project"); });
  await userEvent.click(screen.getByRole("button", { name: "放弃修改并切换" }));
  await waitFor(() => expect(api.fetchWebMe).toHaveBeenCalledWith({projectId:"second-project"}));
  await userEvent.type(screen.getByLabelText("名称"), " changed");
  await act(async () => { prove({ user: { id: "owner" }, project: { id: "second-project" } }); });
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "取消" }));
  await switching;
  expect(useProjectStore.getState().currentId).toBe("owned-project");
  expect(screen.getByLabelText("名称")).toHaveValue("First draft changed");
});


it("retains the original project and draft when access proof fails after discard was authorized", async () => {
  api.fetchWebMe.mockImplementation(({projectId}: {projectId:string}) => projectId === "denied-project" ? Promise.reject(new Error("Project access denied")) : Promise.resolve({user:{id:"owner"},project:{id:projectId}}));
  await openCreate();
  await userEvent.type(screen.getByLabelText("名称"), "Still valuable");
  let switching!: Promise<unknown>;
  await act(async () => { switching = useProjectStore.getState().select("denied-project").catch(error => error); });
  await userEvent.click(screen.getByRole("button", { name: "放弃修改并切换" }));
  await expect(switching).resolves.toEqual(expect.objectContaining({ message: "Project access denied" }));
  expect(screen.getByLabelText("名称")).toHaveValue("Still valuable");
  expect(useProjectStore.getState().currentId).toBe("owned-project");
  await userEvent.click(screen.getByRole("button", { name: "返回技能列表" }));
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
});


// Creating and importing are modes of the page held in its address, so leaving by a link, Back or the sidebar is asked about while a
// draft is open, a discarded draft is really closed, and the page's own address can be used to come back to the list.
async function openDataRoute(path: string) {
  const router = createMemoryRouter([{ path: "/app/extensions/:tab/:itemId?", element: <><UnsavedRouteGuard /><ExtensionsPage /></> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "技能与插件" });
  return router;
}
async function startCreate() {
  await userEvent.click(await screen.findByRole("button", { name: "添加技能" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "创建技能" }));
}

it("closes a draft that was discarded to leave: the list of the other tab shows, not the form with a spent guard", async () => {
  const router = await openDataRoute("/app/extensions/installed");
  await startCreate();
  await userEvent.type(screen.getByLabelText("名称"), "Draft to drop");
  await act(() => router.navigate("/app/extensions/installed?type=skills"));
  await userEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
  expect(await screen.findByRole("heading", { name: "技能与插件" })).toBeInTheDocument();
  expect(screen.queryByLabelText("名称")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "添加技能" })).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/app/extensions/installed");
  expect(router.state.location.search).not.toContain("compose");
});

it("keeps a draft that was kept guarded: Cancel stays on the form, and the next way out asks again", async () => {
  const router = await openDataRoute("/app/extensions/installed");
  await startCreate();
  await userEvent.type(screen.getByLabelText("名称"), "Draft to keep");
  await act(() => router.navigate("/app/extensions/installed?type=skills"));
  await userEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByLabelText("名称")).toHaveValue("Draft to keep");
  expect(router.state.location.pathname).toBe("/app/extensions/installed");
  expect(router.state.location.search).toBe("?compose=create");
  await act(() => router.navigate("/app/extensions/installed?type=skills"));
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
});

it("lets the page's own address (the sidebar link from /discover) bring the person back to the list, asking first when a draft is open", async () => {
  const router = await openDataRoute("/app/extensions/installed");
  await startCreate();
  await act(() => router.navigate("/app/extensions/installed"));
  // No draft: nothing to ask, and the list is back.
  expect(await screen.findByRole("button", { name: "添加技能" })).toBeInTheDocument();
  expect(screen.queryByLabelText("名称")).not.toBeInTheDocument();
  await startCreate();
  await userEvent.type(screen.getByLabelText("名称"), "Draft");
  await act(() => router.navigate("/app/extensions/installed"));
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  expect(screen.getByLabelText("名称")).toHaveValue("Draft");
  await userEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
  expect(await screen.findByRole("button", { name: "添加技能" })).toBeInTheDocument();
  expect(screen.queryByLabelText("名称")).not.toBeInTheDocument();
});

it("asks only once when 返回技能列表 is confirmed: the local dialog is the decision, the address change is not asked again", async () => {
  const router = await openDataRoute("/app/extensions/installed");
  await startCreate();
  await userEvent.type(screen.getByLabelText("名称"), "Draft");
  await userEvent.click(screen.getByRole("button", { name: "返回技能列表" }));
  await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "放弃修改" }));
  expect(await screen.findByRole("button", { name: "添加技能" })).toBeInTheDocument();
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(router.state.location.search).not.toContain("compose");
});

it("opens the form from its address, without taking focus from the page it was linked into", async () => {
  const router = createMemoryRouter([{ path: "/app/extensions/:tab/:itemId?", element: <><UnsavedRouteGuard /><ExtensionsPage /></> }], { initialEntries: ["/app/extensions/discover?compose=import"] });
  render(<RouterProvider router={router} />);
  const form = await screen.findByRole("region", { name: "导入技能" });
  expect(form).toBeInTheDocument();
  expect(form).not.toHaveFocus();
});

it("moves focus into the form when 创建技能 opens it, and back to 添加技能 when the list returns", async () => {
  await openDataRoute("/app/extensions/installed");
  await startCreate();
  expect(await screen.findByRole("region", { name: "新建技能" })).toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: "返回技能列表" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "添加技能" })).toHaveFocus());
  await userEvent.click(screen.getByRole("button", { name: "添加技能" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "导入技能" }));
  expect(await screen.findByRole("region", { name: "导入技能" })).toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: "返回技能列表" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "添加技能" })).toHaveFocus());
});

it.each([
  ["stale", null, "需要更新以适配新版本"],
  ["refreshing", null, "等待项目空闲后更新至新版本"],
  ["retrying", "patient_matching_probe_failed", "更新未完成，稍后自动重试。患者匹配工具未通过验证。"],
  ["refresh-failed", "patient_matching_release_invalid", "更新失败。患者匹配版本与当前环境不兼容或文件校验失败。"],
])("shows the project's matching state %s on the installed plugins page", async (state, failure, label) => {
  extensions.projectPatientMatching.mockResolvedValue({ available: true, selected: { enabled: true, releaseId: "r1" }, effective: null, revision: 2, state, failure });
  open("/app/extensions/installed?type=plugins");
  expect(await screen.findByText(label!)).toBeInTheDocument();
  expect(screen.getByText("患者匹配")).toBeInTheDocument();
  expect(screen.queryByText("已启用")).not.toBeInTheDocument();
  expect(extensions.projectPatientMatching).toHaveBeenCalledWith("owned-project");
});

it("shows a completed automatic version update on the installed plugin", async () => {
  extensions.projectPatientMatching.mockResolvedValue({ available: true, selected: { enabled: true, releaseId: "r2", upgradedFrom: "r1" },
    effective: { releaseId: "r2", generation: "verified" }, revision: 3, state: "effective", failure: null });
  open("/app/extensions/installed?type=plugins");
  expect(await screen.findByText("已更新到新版本")).toBeInTheDocument();
});

// Wave 2 (E1): switches save whole revisioned documents, so they stay one at a time — but the row in flight is the one marked busy.
it("marks only the row being saved as busy, holds the others until it is done, and then saves the next on the new revision", async () => {
  skills.listPlatformSkills.mockResolvedValue(platformList);
  let finish!: (value: unknown) => void;
  skills.saveProjectPlatformSkills.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  open("/app/extensions/installed");
  const first = await screen.findByRole("switch", { name: "在“我的研究”里使用科研分析技能 a" });
  const second = await screen.findByRole("switch", { name: "在“我的研究”里使用科研分析技能 b" });
  expect(first).toBeEnabled();
  expect(second).toBeEnabled();
  await userEvent.click(first);
  await waitFor(() => expect(skills.saveProjectPlatformSkills).toHaveBeenCalledWith("owned-project", 1, ["curated:a"]));
  // The row in flight says so; the other cannot start a write on a revision that is about to change.
  await waitFor(() => expect(second).toBeDisabled());
  expect(first).toHaveAttribute("aria-busy", "true");
  expect(first).toBeEnabled();
  expect(second).not.toHaveAttribute("aria-busy");
  await userEvent.click(second);
  expect(skills.saveProjectPlatformSkills).toHaveBeenCalledTimes(1);
  finish({ id: "policy", revision: 2, payload: { disabled: ["curated:a"] }, items: [], activation: { phase: "effective", savedRevision: 2, effectiveRevision: 2, error: null } });
  await waitFor(() => expect(second).toBeEnabled());
  expect(first).not.toHaveAttribute("aria-busy");
  // The next flip carries the revision the first one made, not the one the page opened with.
  skills.saveProjectPlatformSkills.mockResolvedValueOnce({ id: "policy", revision: 3, payload: { disabled: ["curated:a", "curated:b"] }, items: [], activation: { phase: "effective", savedRevision: 3, effectiveRevision: 3, error: null } });
  await userEvent.click(second);
  await waitFor(() => expect(skills.saveProjectPlatformSkills).toHaveBeenLastCalledWith("owned-project", 2, expect.arrayContaining(["curated:b"])));
});
