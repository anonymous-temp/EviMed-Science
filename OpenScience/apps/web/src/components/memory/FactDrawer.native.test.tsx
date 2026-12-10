import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import { FactDrawer, memorySource } from "./FactDrawer";
import { factItems } from "./memoryItems";
import { nativeFile, nativeProfile, nativeProfileLine } from "./__fixtures__/memoryProfiles";

const api = vi.hoisted(() => ({ updateStructuredMemory: vi.fn(), deleteStructuredMemory: vi.fn() }));
vi.mock("@/lib/apiClient", async () => ({
  ...(await vi.importActual<typeof import("@/lib/apiClient")>("@/lib/apiClient")),
  updateStructuredMemory: api.updateStructuredMemory,
  deleteStructuredMemory: api.deleteStructuredMemory,
}));
const client = vi.hoisted(() => ({
  announceMemoryChanged: vi.fn(), archiveMemoryRecord: vi.fn(), undoMemoryRecord: vi.fn(),
  retireCapsuleEntry: vi.fn(), undoCapsuleEntry: vi.fn(), fetchMemorySources: vi.fn(),
}));
vi.mock("@/lib/memoryClient", () => client);
vi.mock("@/lib/sourceClient", () => ({ getSource: vi.fn() }));
vi.mock("@/lib/productClient", async () => ({ ...(await vi.importActual<typeof import("@/lib/productClient")>("@/lib/productClient")), updateCapsuleEntry: vi.fn(), productErrorMessage: () => "操作未完成，请重试。" }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: toasts }));
const projects = vi.hoisted(() => ({ select: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/projects", () => ({ useProjectStore: { getState: () => projects } }));
vi.mock("@/components/markdown-viewer/MarkdownViewer", () => ({ MarkdownViewer: ({ children }: { children: string }) => <div data-testid="file-text">{children}</div> }));
vi.mock("./RelatedSection", () => ({ RelatedSection: () => null }));

function show(record: ReturnType<typeof nativeFile>, props: Record<string, unknown> = {}) {
  const [item] = factItems([record], []);
  const onChanged = vi.fn();
  const onClose = vi.fn();
  render(<MemoryRouter><FactDrawer item={item} projectName={null} onClose={onClose} onChanged={onChanged} {...props} /></MemoryRouter>);
  return { onChanged, onClose, record };
}

beforeEach(() => { vi.clearAllMocks(); client.fetchMemorySources.mockResolvedValue([]); });
afterEach(cleanup);

describe("a memory kept as a file, opened from its row", () => {

  it('labels an external statement with the client and original time without inventing a conversation link', () => {
    const file = nativeFile('单位', '- 使用公制单位。');
    file.evidence = [{ sourceType: 'external', sourceRef: 'external/one', fingerprint: 'one', quote: '', observedAt: '2026-11-17T01:00:00Z', weight: 1,
      label: '来自外部助手', externalSource: { client: 'Editor', sessionId: 'outside', saidAt: '2026-11-17T01:00:00Z' } }];
    show(file);
    expect(screen.getByText(/来自外部助手 Editor，/)).toBeInTheDocument();
    expect(memorySource(file)).toBeNull();
    expect(screen.getByTestId('file-text').textContent).toContain('使用公制单位');
  });

  it('offers one source removal for repeated evidence from the same admitted host transcript', () => {
    const file = nativeFile('单位', '- 使用公制单位。');
    const source = { sourceType: 'external', sourceRef: 'external/dsh-external_' + 'a'.repeat(64),
      projectId: 'default', fingerprint: 'one', quote: '', observedAt: '2026-11-17T01:00:00Z', weight: 1,
      externalSource: { operation: 'ingest' as const, client: 'Editor', sessionId: 'outside', saidAt: '2026-11-17T01:00:00Z' } };
    file.evidence = [source, { ...source, fingerprint: 'two' }];
    show(file);
    expect(screen.getAllByRole('button', { name: '删除来源对话' })).toHaveLength(1);
  });

  it("shows the file as it is written, edits all of it and sends the words with the version, never a summary", async () => {
    const file = nativeFile("回答结构", "- 先给结论，再给依据。\n- 表格不超过五列。");
    api.updateStructuredMemory.mockResolvedValue({ ...file, id: file.id });
    const { onChanged } = show(file);
    expect(screen.getByRole("dialog", { name: "偏好" })).toBeInTheDocument();
    expect(screen.getByTestId("file-text").textContent).toBe("- 先给结论，再给依据。\n- 表格不超过五列。");
    // The topic leads, as a line of its own, so the file is read as what it is about.
    expect(within(screen.getByRole("dialog")).getByText("回答结构")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "编辑" }));
    const box = screen.getByRole("textbox", { name: "编辑这条记忆" });
    expect(box).toHaveValue("# 回答结构\n- 先给结论，再给依据。\n- 表格不超过五列。");
    await userEvent.clear(box);
    await userEvent.type(box, "- 先给结论。");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.updateStructuredMemory).toHaveBeenCalledTimes(1));
    const [record, update] = api.updateStructuredMemory.mock.calls[0];
    expect(record).toBe(file);
    expect(update.value).toBe("- 先给结论。");
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("says a save raced a change in one sentence, and reads the list again so the next try starts from what the memory says now", async () => {
    api.updateStructuredMemory.mockRejectedValue(new WebApiError("changed", { status: 409, code: "memory_conflict" }));
    const { onChanged } = show(nativeFile("回答结构", "- 先给结论。"));
    await userEvent.click(screen.getByRole("button", { name: "编辑" }));
    await userEvent.type(screen.getByRole("textbox", { name: "编辑这条记忆" }), "再补一条");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("这条记忆刚刚被更新过，已按最新内容刷新，请再改一次。"));
    expect(onChanged).toHaveBeenCalled();
    // The words typed are still in the box.
    expect(screen.getByRole("textbox", { name: "编辑这条记忆" })).toHaveValue("# 回答结构\n- 先给结论。再补一条");
  });

  it("forgets with the version the file has now, and the toast's undo names the version the forget returned", async () => {
    const file = nativeFile("回答结构", "- 先给结论。");
    client.archiveMemoryRecord.mockResolvedValue({ ...file, status: "archived", version: 99 });
    client.undoMemoryRecord.mockResolvedValue({ undone: "restored", record: file, restored: [] });
    const { onClose } = show(file);
    expect(screen.getByRole("button", { name: "忘记" })).toHaveAttribute("data-variant", "secondary");
    await userEvent.click(screen.getByRole("button", { name: "忘记" }));
    await waitFor(() => expect(client.archiveMemoryRecord).toHaveBeenCalledWith(file.id, file.version));
    expect(onClose).toHaveBeenCalled();
    const [, options] = toasts.success.mock.calls[0];
    options.action.onClick();
    await waitFor(() => expect(client.undoMemoryRecord).toHaveBeenCalledWith(file.id, 99));
  });

  it("names the conversation a memory came out of, without a quotation the engine never kept", () => {
    const file = nativeFile("回答结构", "- 先给结论。", { evidence: [
      { sourceType: "conversation", sourceRef: "sessions/session_ab12/commits/archive_001", quote: "", observedAt: "2026-10-12T02:00:00Z", weight: 1, fingerprint: "revision:7", projectId: "prj_7" },
    ], evidenceCount: 1 });
    show(file, { conversations: { session_ab12: "三期临床试验方案" } });
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByRole("button", { name: /^来源对话：《三期临床试验方案》（\d+月\d+日）$/ })).toBeInTheDocument();
    expect(within(drawer).queryByText("“”")).not.toBeInTheDocument();
    expect(drawer.textContent).not.toMatch(/commits|archive_|session_ab12|revision/);
    // A conversation the control plane could not name is still the link back to it.
    cleanup();
    show(file);
    expect(screen.getByRole("button", { name: /^来源对话（/ })).toBeInTheDocument();
    // And a memory with no conversation has no such line.
    cleanup();
    show(nativeFile("回答结构", "- 先给结论。"));
    expect(screen.queryByRole("button", { name: /^来源对话/ })).not.toBeInTheDocument();
  });

  it("says what a memory the platform wrote from the person's own act was written from, with no conversation to open", () => {
    const evidence = (label: string, sourceType: string) => ({ sourceType, sourceRef: `${sourceType}s/evimed-${sourceType}-ab`, quote: "", observedAt: "2026-10-25T02:00:00Z", weight: 1, fingerprint: "revision:9", label });
    show(nativeFile("回答结构", "- 先给结论。", { evidence: [evidence("从其他 AI 导入", "import")], evidenceCount: 1 }));
    expect(within(screen.getByRole("dialog")).getByText(/^从其他 AI 导入（\d+月\d+日）$/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^来源对话/ })).not.toBeInTheDocument();
    cleanup();
    show(nativeFile("预算表", "- 预算类表格一律带透视表。", { evidence: [evidence("你在两次对话里都这样做", "repetition")], evidenceCount: 1 }));
    expect(within(screen.getByRole("dialog")).getByText(/^你在两次对话里都这样做（/)).toBeInTheDocument();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/evimed-|imports\/|repetitions\//);
  });

  it("opens the conversation in the project it was held in, even for a memory that belongs to no project", () => {
    const file = nativeFile("回答结构", "- 先给结论。", { evidence: [
      { sourceType: "conversation", sourceRef: "sessions/session_ab12/commits/archive_001", quote: "", observedAt: "2026-10-12T02:00:00Z", weight: 1, fingerprint: "revision:7", projectId: "prj_7" },
    ], evidenceCount: 1 });
    expect(memorySource(file)).toEqual({ sessionId: "session_ab12", at: "2026-10-12T02:00:00Z", projectId: "prj_7" });
    expect(memorySource(nativeFile("回答结构", "- 先给结论。"))).toBeNull();
  });

  it('uses the source correlation key when two projects share a session id, keeping its original conversation link', async () => {
    const conversations = { 'source-a': '项目甲的来源', 'source-b': '项目乙的来源', shared: '错误的旧标题' };
    for (const [projectId, titleKey, title] of [['project-a', 'source-a', '项目甲的来源'], ['project-b', 'source-b', '项目乙的来源']]) {
      const file = nativeFile('项目事实', '- 项目事实。', { evidence: [{ sourceType: 'conversation', sourceRef: 'sessions/shared/commits/archive_001',
        quote: '', observedAt: null, weight: 1, fingerprint: titleKey, projectId, conversationTitleKey: titleKey }], evidenceCount: 1 });
      show(file, { conversations });
      const link = screen.getByRole('button', { name: new RegExp(title) });
      await userEvent.click(link);
      expect(projects.select).toHaveBeenLastCalledWith(projectId, expect.any(Function));
      expect(memorySource(file)).toEqual(expect.objectContaining({ projectId, sessionId: 'shared', titleKey }));
      expect(document.body.textContent).not.toContain('错误的旧标题');
      cleanup();
    }
  });

  it('an unknown qualified source never borrows a bare title from another project', () => {
    const file = nativeFile('历史事实', '- 历史事实。', { evidence: [{ sourceType: 'conversation', sourceRef: 'sessions/shared/commits/archive_001',
      quote: '', observedAt: null, weight: 1, fingerprint: 'old-source', projectId: 'historical', conversationTitleKey: 'old-incarnation' }], evidenceCount: 1 });
    show(file, { conversations: { shared: '另一项目的标题', 'new-incarnation': '新项目的标题' } });
    expect(screen.getByRole('button', { name: /^来源对话/ })).toBeInTheDocument();
    expect(memorySource(file)).toEqual(expect.objectContaining({ projectId: 'historical', sessionId: 'shared' }));
    expect(document.body.textContent).not.toContain('另一项目的标题');
    expect(document.body.textContent).not.toContain('新项目的标题');
  });

  it.each(["2026-11-15T20:17:00.000Z", "2026-11-15T20:17:00"])("shows history in Asia/Shanghai across midnight for %s", (changedAt) => {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    const browserZone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...resolved, timeZone: "America/Los_Angeles" });
    try {
      const file = nativeFile("回答结构", "- 先给结论。", { revisions: [{ version: 1, value: "- 旧说法。", summary: "", status: "active", changedAt, reason: "edited" }] });
      show(file);
      const expected = new Date("2026-11-15T20:17:00Z").toLocaleString("zh-CN", {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai",
      });
      expect(expected).toContain("11月16日");
      expect(screen.getByText(new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeInTheDocument();
    } finally {
      browserZone.mockRestore();
    }
  });

  it("shows nothing of the engine: no address, no file name, no kind of account", () => {
    show(nativeFile("回答结构", "- 先给结论。"));
    expect(document.body.textContent).not.toMatch(/viking|\.md|native|legacy|OpenViking|engine|uri/i);
  });
});

describe("a line of the profile, opened from its row", () => {
  beforeEach(() => { vi.clearAllMocks(); client.fetchMemorySources.mockResolvedValue([]); });
  afterEach(cleanup);

  it("shows the line, and the other lines of the document it is a line of, each opening in this drawer", async () => {
    const lines = nativeProfile.records.filter((record) => record.document);
    const onOpenRecord = vi.fn();
    show(lines[0], { siblings: nativeProfile.records, onOpenRecord, canOpenRecord: () => true });
    const drawer = screen.getByRole("dialog", { name: "背景" });
    expect(within(drawer).getAllByText("临床药师，关注老年人慢病管理。")).toHaveLength(1);
    const others = within(drawer).getByText("个人档案里的其他内容").closest("section")!;
    expect(within(others).getAllByRole("button")).toHaveLength(2);
    await userEvent.click(within(others).getByRole("button", { name: "所在科室是临床药学部。" }));
    expect(onOpenRecord).toHaveBeenCalledWith(lines[1].id);
    // A file has no such section.
    cleanup();
    show(nativeFile("回答结构", "- 先给结论。"), { siblings: nativeProfile.records });
    expect(screen.queryByText("个人档案里的其他内容")).not.toBeInTheDocument();
  });

  it("follows an edited line to its new name: the drawer reopens on the line the save answered with", async () => {
    const [line] = nativeProfile.records.filter((record) => record.document);
    const renamed = nativeProfileLine("临床药师，关注抗栓治疗。");
    api.updateStructuredMemory.mockResolvedValue(renamed);
    const onOpenRecord = vi.fn();
    show(line, { onOpenRecord });
    await userEvent.click(screen.getByRole("button", { name: "编辑" }));
    const box = screen.getByRole("textbox", { name: "编辑这条记忆" });
    await userEvent.clear(box);
    await userEvent.type(box, "临床药师，关注抗栓治疗。");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onOpenRecord).toHaveBeenCalledWith(renamed.id));
    expect(api.updateStructuredMemory.mock.calls[0][1].value).toBe("临床药师，关注抗栓治疗。");
  });
});

it('shows unverified source context without presenting it as a confirmed human fact',()=>{
  const file=nativeFile('来源记录','Assistant suggested an option.');Object.assign(file,{origin:'unknown',confidence:null,lastConfirmedAt:null,attribution:{schemaVersion:1,origins:['unknown'],confirmed:false}});
  show(file);expect(screen.getByText('来源尚未核实')).toBeInTheDocument();expect(screen.queryByText('已确认')).not.toBeInTheDocument();
});

it('a profile title uses the same editable row and forget action as its neighbouring facts', async () => {
  vi.clearAllMocks(); client.fetchMemorySources.mockResolvedValue([]);
  const title = nativeProfileLine('Mara Santos');
  const corrected = nativeProfileLine('Mara Chen');
  api.updateStructuredMemory.mockResolvedValue(corrected);
  const onOpenRecord = vi.fn();
  show(title, { onOpenRecord });
  expect(screen.getByText('Mara Santos')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '忘记' })).toBeEnabled();
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  const field = screen.getByRole('textbox', { name: '编辑这条记忆' });
  await userEvent.clear(field); await userEvent.type(field, 'Mara Chen');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(onOpenRecord).toHaveBeenCalledWith(corrected.id));
  expect(api.updateStructuredMemory.mock.calls[0][1].value).toBe('Mara Chen');
  cleanup();
});

it('offers a similar-name person for explicit confirmation without merging from the page hint', async () => {
  vi.clearAllMocks(); client.fetchMemorySources.mockResolvedValue([]);
  const file = nativeFile('王阿姨', '# 王阿姨\n- 喜欢喝茶。', { nativeType: 'people', folder: 'people', kind: 'person', scope: 'project', scopeId: 'family',
    possibleSamePerson: [{ id: 'nm_other', label: '小王阿姨' }] });
  const onAskAbout = vi.fn();
  show(file, { onAskAbout });
  expect(screen.getByText('可能是同一人')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '去确认' }));
  expect(onAskAbout).toHaveBeenCalledWith(expect.stringContaining('王阿姨'), 'family');
  expect(onAskAbout).toHaveBeenCalledWith(expect.stringContaining('小王阿姨'), 'family');
  expect(api.updateStructuredMemory).not.toHaveBeenCalled();
  expect(client.archiveMemoryRecord).not.toHaveBeenCalled();
  cleanup();
});

it('labels an earlier preference and opens its current value without editing the label into memory', async () => {
  const line = nativeProfileLine('回答一律用中文。', { earlierValues: ['回答一律用中文。'], currentPreferenceId: 'nm_current' });
  const onOpenRecord = vi.fn();
  show(line, { onOpenRecord, canOpenRecord: () => true });
  expect(screen.getByText('早先值：回答一律用中文。')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '查看当前值' }));
  expect(onOpenRecord).toHaveBeenCalledWith('nm_current');
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect(screen.getByRole('textbox', { name: '编辑这条记忆' })).toHaveValue('回答一律用中文。');
  cleanup();
});

it('a filename-only topic is editable as the file heading without changing its independent facts', async () => {
  vi.clearAllMocks(); client.fetchMemorySources.mockResolvedValue([]);
  const file = nativeFile('Mara Santos', '- Designs reports.');
  api.updateStructuredMemory.mockResolvedValue({ ...file, value: '# Mara Chen\n- Designs reports.' });
  show(file);
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  const field = screen.getByRole('textbox', { name: '编辑这条记忆' });
  expect(field).toHaveValue('# Mara Santos\n- Designs reports.');
  await userEvent.clear(field); await userEvent.type(field, '# Mara Chen\n- Designs reports.');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(api.updateStructuredMemory).toHaveBeenCalled());
  expect(api.updateStructuredMemory.mock.calls[0][1].value).toBe('# Mara Chen\n- Designs reports.');
  cleanup();
});
