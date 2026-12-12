import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FactDrawer, memorySource } from "./FactDrawer";
import type { FactItem } from "./memoryItems";

const api = vi.hoisted(() => ({ updateStructuredMemory: vi.fn(), deleteStructuredMemory: vi.fn(), forgetReplacedStatement: vi.fn() }));
vi.mock("@/lib/apiClient", async () => ({
  ...(await vi.importActual<typeof import("@/lib/apiClient")>("@/lib/apiClient")),
  updateStructuredMemory: api.updateStructuredMemory,
  deleteStructuredMemory: api.deleteStructuredMemory,
  forgetReplacedStatement: api.forgetReplacedStatement,
  webErrorMessage: (_error: unknown, overrides?: { fallback?: string }) => overrides?.fallback ?? "操作未完成，请重试。",
}));
const client = vi.hoisted(() => ({
  announceMemoryChanged: vi.fn(), archiveMemoryRecord: vi.fn(), undoMemoryRecord: vi.fn(),
  retireCapsuleEntry: vi.fn(), undoCapsuleEntry: vi.fn(), fetchMemorySources: vi.fn(),
}));
vi.mock("@/lib/memoryClient", () => client);
const sources = vi.hoisted(() => ({ getSource: vi.fn() }));
vi.mock("@/lib/sourceClient", () => sources);
const product = vi.hoisted(() => ({ updateCapsuleEntry: vi.fn() }));
vi.mock("@/lib/productClient", async () => ({
  ...(await vi.importActual<typeof import("@/lib/productClient")>("@/lib/productClient")),
  updateCapsuleEntry: product.updateCapsuleEntry,
  productErrorMessage: () => "操作未完成，请重试。",
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: toasts }));
const navigation = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@/lib/projects", () => ({ useProjectStore: { getState: () => ({ select: navigation.select }) } }));

/** A record with only the fields a drawer reads: a sentence of the profile document (a file memory has no `document` and is drawn as its text). */
function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "mem_1", scope: "user", scopeId: "", kind: "preference", key: "preference.x",
    value: "", summary: "证据先用表格", status: "active", origin: "explicit",
    confidence: 1, importance: 0.5, sensitive: false, evidenceCount: 1,
    evidence: [], revisions: [], version: 1, createdAt: "2026-09-12T02:00:00Z", updatedAt: "2026-09-12T02:00:00Z", lastConfirmedAt: null, expiresAt: null,
    provenance: { basis: "stated", observations: 2, runs: 2, conversations: 1 }, document: { id: "nm_profile" },
    ...overrides,
  } as never;
}

function fact(overrides: Record<string, unknown> = {}): FactItem {
  const stored = record(overrides) as { summary: string };
  return { kind: "record", key: "record:mem_1", group: "self", section: "preference", projectId: null, at: "", text: stored.summary, record: stored } as never;
}

/** Where the router is, so a test can say where a click went. */
function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function open(item: FactItem, props: Record<string, unknown> = {}) {
  const onChanged = vi.fn();
  const onClose = vi.fn();
  render(<MemoryRouter initialEntries={["/app/memory"]}><FactDrawer item={item} projectName={null} onClose={onClose} onChanged={onChanged} {...props} /><Where /></MemoryRouter>);
  return { onChanged, onClose };
}

const inferred = { provenance: { basis: "inferred", observations: 1, runs: 1, conversations: 1 } };

async function openMenu() {
  await userEvent.click(screen.getByRole("button", { name: "更多" }));
  return screen.findByRole("menu");
}

describe("one memory, opened from its row", () => {
  beforeEach(() => { vi.clearAllMocks(); client.fetchMemorySources.mockResolvedValue([]); });
  afterEach(cleanup);

  // Owner ruling of 2026-10-10 (review R9): whose words a memory is, is not said on the page — not for what the researcher said,
  // not for what was learned from a conversation. The drawer says what it is and since when.
  it("says what it is and since when, and nothing of whose words it is, and shows the sentence whole", () => {
    open(fact());
    const drawer = screen.getByRole("dialog", { name: "偏好" });
    expect(within(drawer).getByText("证据先用表格")).toBeInTheDocument();
    expect(within(drawer).getByText("9月12日")).toBeInTheDocument();
    cleanup();
    open(fact(inferred), { projectName: "疳证 Meta 文献检索" });
    expect(screen.getByText("疳证 Meta 文献检索 · 9月12日")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/你说的|你确认的|你改过的|从对话中学到|推断|助手|未经/);
  });

  // Eleven whole `<evimed-brief>` task briefs were once stored as durable
  // preferences and rendered verbatim, tag and all (2026-09-16 review, M1).
  it("shows a stored brief without the machine's envelope", () => {
    open(fact({ summary: "<evimed-brief> 请以《某某》为题完成证据评审。</evimed-brief>" }));
    expect(screen.getByText("请以《某某》为题完成证据评审。")).toBeInTheDocument();
  });

  it("shows the words it rests on, the versions it had, and a link to the conversation it came from — only here", async () => {
    open(fact({
      evidence: [{ fingerprint: "f1", sourceType: "conversation_message", sourceRef: "sessions/ses_9/messages/m1",
        quote: "请用中文回答。", observedAt: "2026-09-12T08:00:00.000Z", weight: 1 }],
      revisions: [{ version: 1, value: "证据先用列表", summary: "证据先用列表", status: "active", changedAt: "2026-09-10T08:00:00.000Z", reason: "x", by: "user" }],
      version: 2,
    }));
    expect(screen.getByText("“请用中文回答。”")).toBeInTheDocument();
    // The earlier wording and when it changed; who made the change is not said (R11).
    expect(screen.getByText(/：证据先用列表/)).toBeInTheDocument();
    expect(screen.queryByText(/你改的|系统整理|从对话中学到/)).not.toBeInTheDocument();
    expect(screen.getByText("以前的版本")).toBeInTheDocument();
    // Never the store's own references.
    expect(screen.queryByText(/conversation_message|sessions\/ses_9/)).not.toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/app/memory");
    // The conversation is dated by the observation that named it.
    await userEvent.click(screen.getByRole("button", { name: "来源对话（9月12日）" }));
    // A user-scope memory opens its conversation in the project the shell is in, and only when the link is clicked.
    expect(screen.getByTestId("where")).toHaveTextContent("/app/chat/ses_9");
    expect(navigation.select).not.toHaveBeenCalled();
  });

  it("moves the shell to the project a project's fact came from before opening its conversation", async () => {
    navigation.select.mockImplementation(async (_id: string, land: () => void) => { land(); });
    open(fact({ scope: "project", scopeId: "prj_9", kind: "project_fact",
      evidence: [{ fingerprint: "f1", sourceType: "conversation_message", sourceRef: "sessions/ses_9/messages/m1", quote: "q", observedAt: null, weight: 1 }] }));
    await userEvent.click(screen.getByRole("button", { name: /^来源对话/ }));
    expect(navigation.select).toHaveBeenCalledWith("prj_9", expect.any(Function));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/chat/ses_9"));
  });

  it("says so, and stays where it was, when the project of a conversation cannot be opened", async () => {
    navigation.select.mockRejectedValue(new Error("gone"));
    open(fact({ scope: "project", scopeId: "prj_gone", kind: "project_fact",
      evidence: [{ fingerprint: "f1", sourceType: "conversation_message", sourceRef: "sessions/ses_9/messages/m1", quote: "q", observedAt: null, weight: 1 }] }));
    await userEvent.click(screen.getByRole("button", { name: /^来源对话/ }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("原始研究暂不可用"));
    expect(screen.getByTestId("where")).toHaveTextContent("/app/memory");
  });

  it("draws how long a memory held only when it has a real term: a replacement or an end, or an interval a source stated", () => {
    // Made today, never changed: the date under the title is all there is to say.
    open(fact({ createdAt: new Date().toISOString() }));
    expect(screen.queryByRole("img", { name: /^有效期/ })).not.toBeInTheDocument();
    cleanup();
    // Replaced on 10-03 after one change on 09-20: begun 09-12, ended 10-03, one tick between.
    open(fact({
      status: "superseded", invalidSince: "2026-10-03T02:00:00Z", version: 2,
      revisions: [{ version: 1, value: "旧", summary: "旧", status: "active", changedAt: "2026-09-20T02:00:00Z", reason: "x" }],
    }));
    const bar = screen.getByRole("img", { name: "有效期：9月12日起，10月3日止，中间改过 1 次" });
    expect(within(bar.parentElement!).getByText("9月12日")).toBeInTheDocument();
    expect(within(bar.parentElement!).getByText("10月3日")).toBeInTheDocument();
    expect(bar.querySelectorAll("span")).toHaveLength(2);
    cleanup();
    // Changed twice and still holding, with no term anyone stated: an age is not a lifetime, so no bar — the date under the
    // title (「9月12日」) is the since date, and the versions are listed under 「以前的版本」.
    open(fact({
      version: 3,
      revisions: [
        { version: 1, value: "旧", summary: "旧", status: "active", changedAt: "2026-09-20T02:00:00Z", reason: "x" },
        { version: 2, value: "旧二", summary: "旧二", status: "active", changedAt: "2026-09-25T02:00:00Z", reason: "x" },
      ],
    }));
    expect(screen.queryByRole("img", { name: /^有效期/ })).not.toBeInTheDocument();
    expect(screen.getByText("9月12日")).toBeInTheDocument();
    cleanup();
    // A source stated the interval and it still holds: it runs from the stated start to today.
    open(fact({ relations: { validity: { from: "2026-01-01T00:00:00Z", until: null }, caveats: [], conflicts: [] } }));
    const holding = screen.getByRole("img", { name: /^有效期：1月1日起，至今/ });
    expect(within(holding.parentElement!).getByText("至今")).toBeInTheDocument();
  });

  it("names the knowledge-base documents a memory rests on and opens them on their own page", async () => {
    client.fetchMemorySources.mockResolvedValue([
      { type: "doi", id: "10.1000/x", state: "current" },
      { type: "knowledge_source", id: "src_abc", state: "current" },
      { type: "knowledge_source", id: "src_gone", state: "current" },
    ]);
    sources.getSource.mockImplementation(async (id: string) => {
      if (id === "src_gone") throw new Error("404");
      return { id, display: { title: "ARISTOTLE 试验全文" } };
    });
    open(fact({ evidence: [{ fingerprint: "f1", sourceType: "conversation_message", sourceRef: "sessions/ses_9/messages/m1", quote: "q", observedAt: null, weight: 1 }] }));
    const link = await screen.findByRole("link", { name: "依据的资料：《ARISTOTLE 试验全文》" });
    expect(link).toHaveAttribute("href", "/app/files/src_abc");
    expect(client.fetchMemorySources).toHaveBeenCalledWith("mem_1");
    // A document the reader cannot open is not offered, and a published work is not a document of theirs.
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(sources.getSource).toHaveBeenCalledTimes(2);
  });

  it("stands without the sources when they cannot be read", async () => {
    client.fetchMemorySources.mockRejectedValue(new Error("503"));
    open(fact());
    await waitFor(() => expect(client.fetchMemorySources).toHaveBeenCalled());
    expect(screen.getByText("证据先用表格")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("finds the conversation a memory came out of from its first evidence", () => {
    expect(memorySource(record({ evidence: [{ sourceRef: "sessions/ses_9/messages/m1", observedAt: "2026-09-12T08:00:00.000Z" }] }))).toEqual({ sessionId: "ses_9", at: "2026-09-12T08:00:00.000Z" });
    expect(memorySource(record({ evidence: [{ sourceRef: "tools/x", observedAt: null }] }))).toBeNull();
  });

  it("「忘记」 archives at once, closes, and the toast's 撤销 takes it back", async () => {
    client.archiveMemoryRecord.mockResolvedValue({ id: "mem_1", version: 2 });
    client.undoMemoryRecord.mockResolvedValue({ undone: "restored", record: null, restored: [] });
    const { onChanged, onClose } = open(fact());
    await userEvent.click(screen.getByRole("button", { name: "忘记" }));
    expect(client.archiveMemoryRecord).toHaveBeenCalledWith("mem_1", 1);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalled();
    const [message, options] = toasts.success.mock.calls.at(-1)!;
    expect(message).toBe("已忘记");
    options.action.onClick();
    await waitFor(() => expect(client.undoMemoryRecord).toHaveBeenCalledWith("mem_1", 2));
  });

  // UX-memory-forget-optimistic: the drawer closes before the server answers; a refusal says so and keeps the line, an answer that
  // never came is not called a failure.
  it("closes before the server answers, says a refusal with the way back, and never calls a timeout a failure", async () => {
    let finish!: (value: unknown) => void;
    client.archiveMemoryRecord.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = open(fact());
    await userEvent.click(screen.getByRole("button", { name: "忘记" }));
    expect(first.onClose).toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
    finish({ id: "mem_1", version: 2 });
    await waitFor(() => expect(toasts.success.mock.calls.at(-1)?.[0]).toBe("已忘记"));
    cleanup();
    const { WebApiError } = await vi.importActual<typeof import("@/lib/apiClient")>("@/lib/apiClient");
    client.archiveMemoryRecord.mockRejectedValueOnce(new WebApiError("refused", { status: 403, code: "forbidden" }));
    open(fact());
    await userEvent.click(screen.getByRole("button", { name: "忘记" }));
    await waitFor(() => expect(String(toasts.error.mock.calls.at(-1)?.[0])).toMatch(/^没能忘记/));
    cleanup();
    client.archiveMemoryRecord.mockRejectedValueOnce(new WebApiError("request_timeout", { status: 0, code: "request_timeout" }));
    open(fact());
    await userEvent.click(screen.getByRole("button", { name: "忘记" }));
    await waitFor(() => expect(String(toasts.error.mock.calls.at(-1)?.[0])).toMatch(/^没有收到忘记的结果/));
  });

  it("「编辑」 changes it in place, in the drawer", async () => {
    api.updateStructuredMemory.mockImplementation(async (value: object, update: object) => ({ ...value, ...update }));
    open(fact());
    await userEvent.click(screen.getByRole("button", { name: "编辑" }));
    const field = screen.getByRole("textbox", { name: "编辑这条记忆" });
    await userEvent.clear(field);
    await userEvent.type(field, "证据先用森林图");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.updateStructuredMemory).toHaveBeenCalledWith(
      expect.objectContaining({ id: "mem_1" }), { value: "证据先用森林图", summary: "证据先用森林图", status: "active" }));
    expect(toasts.success).toHaveBeenCalledWith("已保存");
  });

  // Review R10: the item used to appear only on what was learned from a conversation, so having it said the memory was an inference.
  it("offers 「不再记这条」 in the 「⋯」 of every memory, so that having it says nothing about where the memory came from", async () => {
    open(fact(inferred));
    const menu = await openMenu();
    expect(within(menu).getByRole("menuitem", { name: "不再记这条" })).toHaveClass("text-danger");
    cleanup();
    open(fact());
    const plain = await openMenu();
    expect(within(plain).getByRole("menuitem", { name: "不再记这条" })).toBeInTheDocument();
  });

  it("「不再记这条」 deletes only after asking, and says what the gentler option is", async () => {
    api.deleteStructuredMemory.mockResolvedValue(undefined);
    const { onClose } = open(fact(inferred));
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "不再记这条" }));
    const dialog = await screen.findByRole("alertdialog", { name: "不再记这条？" });
    expect(dialog).toHaveTextContent("删除后也不会再记下类似的内容");
    expect(dialog).toHaveTextContent("请选“忘记”");
    expect(dialog.textContent).not.toMatch(/推断/);
    expect(api.deleteStructuredMemory).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(api.deleteStructuredMemory).toHaveBeenCalledWith("mem_1"));
    expect(onClose).toHaveBeenCalled();
  });

  it("offers to undo the last change, in the 「⋯」, only where there is one", async () => {
    client.undoMemoryRecord.mockResolvedValue({ undone: "restored", record: null, restored: [] });
    open(fact({ version: 3, revisions: [{ version: 2, value: "表格优先", summary: "表格优先", status: "active", changedAt: null, reason: "x", by: "extraction" }] }));
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "撤销上次改动" }));
    await waitFor(() => expect(client.undoMemoryRecord).toHaveBeenCalledWith("mem_1", 3));
    expect(client.announceMemoryChanged).toHaveBeenCalled();
    cleanup();
    open(fact());
    // The 「⋯」 of a memory always holds 「不再记这条」; the undo is in it only once there is a change to take back.
    expect(within(await openMenu()).queryByRole("menuitem", { name: "撤销上次改动" })).not.toBeInTheDocument();
  });
});

describe("a note of the researcher's own capsule, opened from its row", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(cleanup);

  function note(overrides: Record<string, unknown> = {}): FactItem {
    const entry = { id: "entry_1", revision: 1, createdAt: "2026-09-14T02:00:00Z", updatedAt: "2026-09-14T02:00:00Z", deletedAt: null, projectId: null,
      payload: { capsuleId: "cap_1", factKind: "writing_style", layer: "profile", content: "引用写到页码。", status: "approved", origin: "explicit", provenance: [] },
      ...overrides };
    return { kind: "entry", key: "entry:entry_1", group: "self", section: "habit", projectId: null, at: "", text: "引用写到页码。", entry } as never;
  }

  it("is the same drawer: its words, its date, 编辑 and 忘记", () => {
    open(note());
    const drawer = screen.getByRole("dialog", { name: "写作习惯" });
    expect(within(drawer).getByText("引用写到页码。")).toBeInTheDocument();
    expect(within(drawer).getByText("9月14日")).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: "编辑" })).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: "忘记" })).toBeInTheDocument();
  });

  it("saves an edit through the capsule, with the revision it read", async () => {
    product.updateCapsuleEntry.mockResolvedValue({});
    open(note());
    await userEvent.click(screen.getByRole("button", { name: "编辑" }));
    const field = screen.getByRole("textbox", { name: "编辑这条记忆" });
    await userEvent.clear(field);
    await userEvent.type(field, "引用写到页码和行号。");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(product.updateCapsuleEntry).toHaveBeenCalledWith("cap_1", "entry_1", { content: "引用写到页码和行号。", expectedRevision: 1 }));
  });

  it("forgets it with an undo, and says nothing of whether it was the researcher's own word", async () => {
    client.retireCapsuleEntry.mockResolvedValue({ id: "entry_1", revision: 2 });
    client.undoCapsuleEntry.mockResolvedValue({ undone: "restored", entry: {} });
    const { onClose } = open(note({ payload: { capsuleId: "cap_1", factKind: "preference", layer: "profile", content: "偏好表格。", status: "approved", origin: "inferred", provenance: [] } }));
    expect(screen.getByText("9月14日")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/从对话中学到|你说的|推断/);
    await userEvent.click(screen.getByRole("button", { name: "忘记" }));
    await waitFor(() => expect(client.retireCapsuleEntry).toHaveBeenCalledWith("cap_1", "entry_1", 1));
    expect(onClose).toHaveBeenCalled();
    const [, options] = toasts.success.mock.calls.at(-1)!;
    options.action.onClick();
    await waitFor(() => expect(client.undoCapsuleEntry).toHaveBeenCalledWith("cap_1", expect.objectContaining({ id: "entry_1", revision: 2 })));
  });

  it("shows a note an outside agent proposed as waiting for confirmation: 确认 takes it, 不要 puts it away with an undo, and a note in force has neither", async () => {
    const proposed = (): FactItem => note({ payload: { capsuleId: "cap_1", factKind: "preference", layer: "profile", content: "报告先给结论。", status: "candidate", origin: "inferred", provenance: [] } });
    product.updateCapsuleEntry.mockResolvedValue({});
    const first = open(proposed());
    const drawer = screen.getByRole("dialog", { name: "偏好" });
    expect(within(drawer).getByText("待确认")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/外部|代理|agent|推断|提议/i);
    await userEvent.click(within(drawer).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(product.updateCapsuleEntry).toHaveBeenCalledWith("cap_1", "entry_1", { status: "approved", expectedRevision: 1 }));
    await waitFor(() => expect(first.onChanged).toHaveBeenCalled());
    expect(toasts.success).toHaveBeenCalledWith("已确认");
    cleanup();
    client.retireCapsuleEntry.mockResolvedValue({ id: "entry_1", revision: 2 });
    const second = open(proposed());
    await userEvent.click(screen.getByRole("button", { name: "不要" }));
    await waitFor(() => expect(client.retireCapsuleEntry).toHaveBeenCalledWith("cap_1", "entry_1", 1));
    expect(second.onClose).toHaveBeenCalled();
    expect(toasts.success.mock.calls.at(-1)![1].action.label, "restorable from 已忘记的内容 and by the toast").toBe("撤销");
    cleanup();
    open(note());
    expect(screen.queryByText("待确认")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "不要" })).not.toBeInTheDocument();
  });

  it("offers to undo the last change only once it has had one", async () => {
    client.undoCapsuleEntry.mockResolvedValue({ undone: "restored", entry: {} });
    open(note({ revision: 3 }));
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "撤销上次改动" }));
    await waitFor(() => expect(client.undoCapsuleEntry).toHaveBeenCalled());
    cleanup();
    open(note());
    expect(screen.queryByRole("button", { name: "更多" })).not.toBeInTheDocument();
  });
});

describe("what a memory used to say", () => {
  const formerly = [{ id: "nm_1~old", text: "目标期刊：Kidney International", until: "2026-09-01T00:00:00Z" }];

  it("lists its old words where the map knows them, and has one gone only when asked twice, keeping what it says now", async () => {
    api.forgetReplacedStatement.mockResolvedValue(undefined);
    const { onChanged, onClose } = open(fact({ lastRecalledAt: "2026-09-10T00:00:00Z" }), { formerly });
    expect(screen.getByText(/最近用到/)).toBeInTheDocument();
    expect(screen.getByText(/目标期刊：Kidney International/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "删掉" }));
    expect(api.forgetReplacedStatement).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(api.forgetReplacedStatement).toHaveBeenCalledWith("mem_1", "nm_1~old"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says a memory long unused is still kept, and shows no such section without old words", () => {
    open(fact({ freshness: 0.1 }));
    expect(screen.getByText(/很久没用到，仍然记着/)).toBeInTheDocument();
    expect(screen.queryByText("以前的说法")).not.toBeInTheDocument();
  });
});
