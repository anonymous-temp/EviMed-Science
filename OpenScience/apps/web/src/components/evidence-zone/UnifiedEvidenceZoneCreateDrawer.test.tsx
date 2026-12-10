import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import type { ZoneDetail } from "@/lib/evidenceTopicClient";
import { topicDefinition, topicPreview, topicZone } from "@/components/frontier/__fixtures__/zoneDirectory";
import { UnifiedEvidenceZoneCreateDrawer } from "./UnifiedEvidenceZoneCreateDrawer";
import { rememberEvidenceZoneCreation, pendingEvidenceZoneCreation, type EvidenceZoneCreationResult } from "@/lib/evidenceZoneCreationClient";
import { WEB_SESSION_ENDED_EVENT } from "@/lib/sessionLifecycle";

const calls = vi.hoisted(() => ({ draft: vi.fn(), preview: vi.fn(), oldCreate: vi.fn(), create: vi.fn(), read: vi.fn(), resume: vi.fn(), retryPublication: vi.fn(), external: vi.fn() }));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...await original<typeof import("@/lib/evidenceTopicClient")>(), draftZone: calls.draft, previewZone: calls.preview, createZone: calls.oldCreate }));
vi.mock("@/lib/evidenceZoneCreationClient", async original => ({ ...await original<typeof import("@/lib/evidenceZoneCreationClient")>(), createEvidenceZone: calls.create, readEvidenceZoneCreation: calls.read, resumeEvidenceZoneCreation: calls.resume, retryEvidenceZonePublication: calls.retryPublication }));
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: calls.external }));
const zone: ZoneDetail = {
  ...topicZone({ id: "zone_mine", title: "心衰证据", kind: "user", published: false }),
  revision: 1, definition: topicDefinition, canEdit: true, canDelete: true, band: "normal", overviewAt: null, related: [], successors: [], lastItemAt: null,
};
function result(state: EvidenceZoneCreationResult["publication"]["state"], extra: Partial<EvidenceZoneCreationResult["publication"]> = {}): EvidenceZoneCreationResult {
  return { requestId: "creation_test_123", zone, link: null, publication: { state, ...extra } };
}
function mount() {
  const onSaved = vi.fn(), onClose = vi.fn();
  const rendered = render(<MemoryRouter initialEntries={["/app/frontier?view=zones&scope=mine"]}><UnifiedEvidenceZoneCreateDrawer mode="create" onClose={onClose} onSaved={onSaved} /></MemoryRouter>);
  return { ...rendered, onSaved, onClose };
}
async function draft() {
  await userEvent.type(screen.getByRole("textbox", { name: "想持续看什么？" }), "心衰最新进展");
  await userEvent.click(screen.getByRole("button", { name: "生成" }));
  await screen.findByRole("textbox", { name: "名称" });
}
async function enablePublication() {
  await userEvent.click(screen.getByRole("switch", { name: "同时发布到证据专区" }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "创建身份" })).not.toBeDisabled());
}
async function publication() {
  await enablePublication();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "创建身份" }), "2");
  const file = new File(["image"], "private-avatar.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([137, 80, 78, 71]).buffer });
  fireEvent.change(screen.getByLabelText("选择专区头像"), { target: { files: [file] } });
  await screen.findByRole("img", { name: "专区头像预览" });
  await waitFor(() => expect(screen.getByRole("button", { name: "建立" })).toBeEnabled());
}
beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear();
  calls.draft.mockResolvedValue({ draft: { title: "心衰证据", definition: topicDefinition }, readings: [], suggestions: { narrower: [], broader: [] }, preview: topicPreview(), similar: [] });
  calls.preview.mockResolvedValue(topicPreview());
  calls.create.mockResolvedValue(result("skipped"));
  calls.read.mockResolvedValue(result("pending"));
  calls.resume.mockResolvedValue(result("complete"));
  calls.retryPublication.mockResolvedValue(result("complete"));
  calls.external.mockImplementation(async (operation: string) => operation === "create-permission" ? 1 : operation === "image-moderation" ? { msg: "合规" } : []);
});
afterEach(() => { cleanup(); sessionStorage.clear(); });

it("creates a personal topic through one unified call and keeps the preview feedback seeds", async () => {
  const { onSaved } = mount(); await draft();
  await userEvent.click(screen.getByRole("button", { name: "算：减重手术与药物的比较" }));
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(zone));
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.create).toHaveBeenCalledWith({ requestId: expect.any(String), zone: { title: "心衰证据", definition: topicDefinition, seeds: { positive: ["b1"], negative: [] }, published: false } });
  expect(calls.oldCreate).not.toHaveBeenCalled();
  expect(calls.external).not.toHaveBeenCalled();
  expect(pendingEvidenceZoneCreation()).toBeNull();
});

it("supports manual creation when no AI draft is requested", async () => {
  const { onSaved } = mount();
  await userEvent.click(screen.getByRole("button", { name: "手动填写" }));
  await userEvent.type(screen.getByRole("textbox", { name: "名称" }), "临床心衰");
  await userEvent.type(screen.getByRole("textbox", { name: "范围" }), "心衰相关临床研究");
  await userEvent.type(screen.getByRole("textbox", { name: "添加关键词" }), "心力衰竭{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(calls.draft).not.toHaveBeenCalled();
  expect(calls.create).toHaveBeenCalledWith(expect.objectContaining({ zone: expect.objectContaining({ title: "临床心衰", published: false, definition: expect.objectContaining({ scope: "心衰相关临床研究", keywords: [{ label: "心力衰竭", terms: ["心力衰竭"] }] }) }) }));
});

it("validates publication fields before one combined creation and makes its topic public", async () => {
  calls.create.mockResolvedValue(result("complete"));
  const { onSaved } = mount(); await draft(); await enablePublication();
  expect(screen.getByRole("switch", { name: "公开到平台" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("switch", { name: "公开到平台" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  expect(calls.create).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "上传专区头像" })).toHaveFocus();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "创建身份" }), "2");
  const file = new File(["image"], "avatar.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([137, 80]).buffer });
  fireEvent.change(screen.getByLabelText("选择专区头像"), { target: { files: [file] } });
  await screen.findByRole("img", { name: "专区头像预览" });
  await waitFor(() => expect(screen.getByRole("button", { name: "建立" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(zone));
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.create).toHaveBeenCalledWith(expect.objectContaining({ zone: expect.objectContaining({ published: true }), publication: expect.objectContaining({ title: "心衰证据", describe: topicDefinition.scope, type: 2, image: expect.objectContaining({ base64: expect.any(String) }) }) }));
  expect(calls.external.mock.calls.some(([operation]) => operation === "create")).toBe(false);
});

it("keeps personal creation available after publication permission is refused", async () => {
  calls.external.mockResolvedValue(0);
  const { onSaved } = mount(); await draft();
  await userEvent.click(screen.getByRole("switch", { name: "同时发布到证据专区" }));
  await screen.findByRole("button", { name: "重新确认" });
  await waitFor(() => expect(screen.getByRole("button", { name: "建立" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  expect(calls.create).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("switch", { name: "同时发布到证据专区" }));
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(calls.create.mock.calls[0][0]).not.toHaveProperty("publication");
  expect(calls.create.mock.calls[0][0].zone.published).toBe(false);
});

it("resumes only the association for a known published topic and never creates a second zone", async () => {
  calls.create.mockResolvedValue(result("pending", { topicId: "topic_existing" }));
  const { onSaved } = mount(); await draft(); await publication();
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await userEvent.click(await screen.findByRole("button", { name: "继续关联" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(zone));
  expect(calls.resume).toHaveBeenCalledWith(expect.any(String));
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(pendingEvidenceZoneCreation()).toBeNull();
});

it("reads an uncertain result before offering another step instead of repeating the create", async () => {
  calls.create.mockRejectedValue(new WebApiError("timeout", { status: 504 }));
  calls.read.mockResolvedValue(result("unknown"));
  const { onSaved } = mount(); await draft(); await publication();
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await userEvent.click(await screen.findByRole("button", { name: "检查创建结果" }));
  await screen.findByRole("button", { name: "关联已发布的证据专区" });
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.read).toHaveBeenCalledWith(expect.any(String));
  expect(calls.resume).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

it("persists only an attempt ID and reloads it with a read rather than replaying publication", async () => {
  calls.create.mockResolvedValue(result("unknown"));
  const first = mount(); await draft(); await publication();
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await screen.findByRole("button", { name: "检查创建结果" });
  const pending = pendingEvidenceZoneCreation();
  expect(pending).toEqual(expect.any(String));
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(pending);
  expect(JSON.stringify(sessionStorage)).not.toContain("private-avatar");
  first.unmount(); calls.read.mockResolvedValue(result("complete"));
  const next = mount();
  await waitFor(() => expect(calls.read).toHaveBeenCalledWith(pending, expect.any(AbortSignal)));
  await userEvent.click(await screen.findByRole("button", { name: "查看专区" }));
  expect(next.onSaved).toHaveBeenCalledWith(zone);
  expect(calls.create).toHaveBeenCalledTimes(1);
});

it("ignores a late completed creation after the signed-in account changed", async () => {
  let resolve!: (value: EvidenceZoneCreationResult) => void;
  calls.create.mockReturnValue(new Promise(done => { resolve = done; }));
  calls.read.mockRejectedValue(new WebApiError("not found", { status: 404 }));
  const { onSaved } = mount(); await draft();
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
  act(() => { window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)); });
  await act(async () => resolve(result("complete")));
  expect(onSaved).not.toHaveBeenCalled();
});

it("reopens an unrecorded attempt for correction only after its read returned 404", async () => {
  rememberEvidenceZoneCreation("unknown_attempt_123");
  calls.read.mockRejectedValue(new WebApiError("not found", { status: 404 }));
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "返回填写" }));
  expect(screen.getByRole("textbox", { name: "想持续看什么？" })).toBeInTheDocument();
  expect(pendingEvidenceZoneCreation()).toBeNull();
  expect(calls.create).not.toHaveBeenCalled();
});


it("repairs a proven rejected publication from the existing draft without creating another native topic", async () => {
  calls.create.mockResolvedValue(result("failed", { code: "evimed_evidence_zone_content_rejected" }));
  const { onSaved } = mount(); await draft(); await publication();
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await screen.findByRole("button", { name: "重试发布" });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "创建身份" })).not.toBeDisabled());
  expect(screen.getByRole("combobox", { name: "创建身份" })).toHaveValue("2");
  expect(screen.getByRole("img", { name: "专区头像预览" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "专区简介" })).toHaveValue(topicDefinition.scope);
  const attemptId = calls.create.mock.calls[0][0].requestId;
  await userEvent.clear(screen.getByRole("textbox", { name: "专区简介" }));
  await userEvent.type(screen.getByRole("textbox", { name: "专区简介" }), "修正后的心衰研究介绍");
  await userEvent.click(screen.getByRole("button", { name: "重试发布" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(zone));
  expect(calls.retryPublication).toHaveBeenCalledWith(attemptId, expect.objectContaining({ title: zone.title, describe: "修正后的心衰研究介绍", type: 2, image: expect.objectContaining({ name: "private-avatar.png" }) }));
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.resume).not.toHaveBeenCalled();
  expect(pendingEvidenceZoneCreation()).toBeNull();
});

it("reconstructs only blank publication fields after reload and repairs under the original attempt ID", async () => {
  rememberEvidenceZoneCreation("failed_publication_123");
  calls.read.mockResolvedValue(result("failed", { code: "evimed_evidence_zone_content_rejected" }));
  const { onSaved } = mount();
  await screen.findByRole("button", { name: "重试发布" });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "创建身份" })).not.toBeDisabled());
  expect(screen.getByRole("combobox", { name: "创建身份" })).toHaveValue("3");
  expect(screen.getByRole("textbox", { name: "所属医疗机构" })).toHaveValue("");
  expect(screen.queryByRole("img", { name: "专区头像预览" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "重试发布" }));
  expect(calls.retryPublication).not.toHaveBeenCalled();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "创建身份" }), "2");
  const file = new File(["replacement"], "replacement.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([137, 80]).buffer });
  fireEvent.change(screen.getByLabelText("选择专区头像"), { target: { files: [file] } });
  await screen.findByRole("img", { name: "专区头像预览" });
  await waitFor(() => expect(screen.getByRole("button", { name: "重试发布" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "重试发布" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(zone));
  expect(calls.retryPublication).toHaveBeenCalledWith("failed_publication_123", expect.objectContaining({ title: zone.title, type: 2, image: expect.objectContaining({ name: "replacement.png" }) }));
  expect(calls.create).not.toHaveBeenCalled();
  expect(calls.resume).not.toHaveBeenCalled();
});

it("resumes a known native creation failure after reload with its existing attempt ID", async () => {
  rememberEvidenceZoneCreation("native_failed_123");
  calls.read.mockResolvedValue({ ...result("failed"), zone: null });
  const { onSaved } = mount();
  await userEvent.click(await screen.findByRole("button", { name: "继续创建" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(zone));
  expect(calls.resume).toHaveBeenCalledWith("native_failed_123");
  expect(calls.create).not.toHaveBeenCalled();
  expect(calls.retryPublication).not.toHaveBeenCalled();
});

it("preserves an explicit native public choice when optional square publication is switched off", async () => {
  const { onSaved } = mount(); await draft();
  await userEvent.click(screen.getByRole("switch", { name: "公开到平台" }));
  await enablePublication();
  await userEvent.click(screen.getByRole("switch", { name: "同时发布到证据专区" }));
  expect(screen.getByRole("switch", { name: "公开到平台" })).toHaveAttribute("aria-checked", "true");
  await userEvent.click(screen.getByRole("button", { name: "建立" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(calls.create.mock.calls[0][0].zone.published).toBe(true);
  expect(calls.create.mock.calls[0][0]).not.toHaveProperty("publication");
});
