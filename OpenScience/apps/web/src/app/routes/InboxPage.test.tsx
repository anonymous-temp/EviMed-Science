import { formatRelativeTime } from "@/lib/format";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { InboxPage } from "./InboxPage";
import * as api from "@/lib/inboxClient";
import { useToastStore } from "@/lib/toast";
import { expectComposed } from "@/test/expectComposed";

const operator = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/inboxClient");
vi.mock("@/lib/useOperator", () => ({ useOperator: () => operator.value }));

const review: api.InboxItem = {
  id: "review-one", noticeType: "review", priority: 0, title: "审阅一个研究结论", body: "证据之间存在冲突。",
  actions: [{ id: "adopt", label: "采纳", style: "primary" }, { id: "reject", label: "驳回", style: "danger" }],
  count: 1, readAt: null, resolvedAt: null, resolution: null, revision: 1, createdAt: "2026-09-06T00:00:00Z",
};

const today = new Date();
const at = (hoursAgo: number) => new Date(today.getTime() - hoursAgo * 3_600_000).toISOString();
const todayEarly = (() => { const d = new Date(); d.setHours(0, 30, 0, 0); return d.toISOString(); })();
const yesterdayNoon = (() => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(12, 0, 0, 0); return d.toISOString(); })();

function runNotice(over: Partial<api.InboxItem>): api.InboxItem {
  return {
    ...review, noticeType: "notify", title: "中医药治疗儿童疳证的 Meta 分析检索 已完成", body: "报告和 6 个文件已在对话里",
    source: { type: "run", id: `run_${over.id ?? "x"}` },
    actions: [{ id: "open", label: "打开对话", style: "primary" }],
    createdAt: todayEarly, ...over,
  };
}

/**
 * The list route as the page sees it: the main page, and — for the request that names `severity: "safety"` — the unread
 * clinical-safety findings with their own total, found where the server would find them (pages the main one never reaches).
 */
function serve(main: api.InboxPageResult, safety?: api.InboxPageResult) {
  const unreadSafety = main.items.filter((item) => !item.readAt && item.severity === "safety");
  vi.mocked(api.listInbox).mockImplementation(async (args) => args?.severity === "safety"
    ? (safety ?? { items: unreadSafety, nextCursor: null, unreadTotal: unreadSafety.length })
    : main);
}

const router = { navigate: (() => Promise.resolve()) as unknown as ReturnType<typeof useNavigate> };
function Where() {
  const location = useLocation();
  router.navigate = useNavigate();
  return <p data-testid="where">{location.pathname}{location.search}</p>;
}

function open(search = "") {
  return render(
    <MemoryRouter initialEntries={[`/app/inbox${search}`]}>
      <Routes>
        <Route path="/app/inbox" element={<><Where /><InboxPage /></>} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  operator.value = false;
  serve({ items: [review], nextCursor: null });
  vi.mocked(api.markAllInboxRead).mockResolvedValue({ updated: 0, safetyKept: 0 });
  vi.mocked(api.inboxErrorMessage).mockImplementation(() => "操作未完成，请重试。");
});

// The inbox sat 126 px right of every other page (748 px column, 32 px top);
// it is in the one column now, with its title and nothing under it.
it("sits in the one page column with a one-line header and no subtitle", async () => {
  const { container } = open();
  const heading = await screen.findByRole("heading", { level: 1, name: "收件箱" });
  expect(container.querySelector(".max-w-page")).toContainElement(heading);
  expect(container.querySelector(".max-w-read")).toBeNull();
  expect(screen.queryByText(/研究完成、需要你决定/)).not.toBeInTheDocument();
  // 「全部已读」 acts on the list under the toolbar, so it is the toolbar's — a small text button, not the header's and not a bordered one.
  const banner = screen.getByRole("banner");
  expect(within(banner).queryByRole("button", { name: "全部已读" })).toBeNull();
  const readAll = within(container.querySelector("[data-toolbar]") as HTMLElement).getByRole("button", { name: "全部已读" });
  expect(readAll.className).not.toMatch(/(^|\s)border(\s|$)/);
});

it("switches with two tabs, 全部 and 未读 with its count — the views of the page's toolbar, not chips and not a segmented control", async () => {
  serve({ items: [runNotice({ id: "a" })], nextCursor: null, unreadTotal: 2 });
  open();
  expect(await screen.findByRole("tab", { name: "全部" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: /^未读\s*2$/ })).toHaveAttribute("aria-selected", "false");
  expect(screen.queryAllByRole("radio")).toEqual([]);
  await userEvent.click(screen.getByRole("tab", { name: /^未读\s*2$/ }));
  await waitFor(() => expect(api.listInbox).toHaveBeenLastCalledWith({ unread: true }));
});

it("draws a notice as a row: unread envelope, title, one line of what happened, and the time", async () => {
  serve({ items: [runNotice({ id: "row", createdAt: yesterdayNoon })], nextCursor: null });
  open();
  const link = await screen.findByRole("link", { name: /中医药治疗儿童疳证的 Meta 分析检索 已完成/ });
  const row = link.closest("li")!;
  expect(within(row).getByText("报告和 6 个文件已在对话里")).toBeInTheDocument();
  expect(row.querySelector("time")).toHaveAttribute("datetime", yesterdayNoon);
  expect(row.querySelector("time")).toHaveTextContent(formatRelativeTime(yesterdayNoon));
  expect(row.querySelector(".lucide-clock")).not.toBeNull();
  expect(row.querySelector(".lucide-mail")?.parentElement).toHaveClass("bg-info-soft", "text-info");
  expect(link).toHaveClass("font-semibold");
  expect(within(row).getByRole("checkbox", { name: /选择：中医药/ })).toBeInTheDocument();
  expect(within(row).getByText("（未读）")).toHaveClass("sr-only");
  // No card around it and no buttons under it.
  expect(row.className).not.toMatch(/(^|\s)border(\s|$)/);
  expect(within(row).queryByRole("link", { name: "打开对话" })).not.toBeInTheDocument();
});

it("opens the whole row: it goes where the notice points and marks it read on the way", async () => {
  const notice = runNotice({ id: "follow" });
  serve({ items: [notice], nextCursor: null, unreadTotal: 1 });
  vi.mocked(api.markInboxRead).mockResolvedValue({ ...notice, readAt: at(0), revision: 2 });
  open();
  const link = await screen.findByRole("link", { name: /已完成/ });
  expect(link).toHaveAttribute("href", "/app/runs?run=run_follow");
  // The title is stretched over the row, so the whole row is the target.
  expect(link.className).toMatch(/after:absolute/);
  await userEvent.click(link);
  await waitFor(() => expect(api.markInboxRead).toHaveBeenCalledWith("follow", 1));
  expect(screen.getByTestId("where")).toHaveTextContent("/app/runs?run=run_follow");
});

// A 虚拟临床研究 notice names `<studyId>[/<tab>]` (vcrNotify.mjs). The study page
// has exactly those two segments: anything longer, or anything that is not an
// id, is not an address and must not become a link (CW-13).
it("opens a 虚拟临床研究 notice on its study's tab, and nothing that is not one", async () => {
  const notice = (id: string, title: string, sourceId: string): api.InboxItem => ({
    ...review, id, noticeType: "notify", title, body: "", severity: "attention",
    source: { type: "vcr", id: sourceId }, actions: [{ id: "open", label: "打开", style: "primary" }], readAt: at(1),
  });
  serve({
    items: [
      notice("vcr", "EV-201：P-0192 等 1 人可以联系", "std_1/matching"),
      notice("vcr-study", "EV-201：研究包完成", "std_1"),
      notice("vcr-deep", "一条多了一段路径的通知", "std_1/matching/ref_seed_1"),
      notice("vcr-climb", "一条想跳出研究页的通知", "../../admin"),
    ],
    nextCursor: null,
  });
  open();
  expect(await screen.findByRole("link", { name: "EV-201：P-0192 等 1 人可以联系" })).toHaveAttribute("href", "/app/virtual-research/std_1/matching");
  expect(screen.getByRole("link", { name: "EV-201：研究包完成" })).toHaveAttribute("href", "/app/virtual-research/std_1");
  expect(screen.queryByRole("link", { name: "一条多了一段路径的通知" })).toBeNull();
  expect(screen.queryByRole("link", { name: "一条想跳出研究页的通知" })).toBeNull();
  await userEvent.click(screen.getByRole("link", { name: "EV-201：P-0192 等 1 人可以联系" }));
  expect(screen.getByTestId("where")).toHaveTextContent("/app/virtual-research/std_1/matching");
});

it("opens a digest, the frontier daily and a memory where each lives, without deciding anything", async () => {
  serve({
    items: [
      { ...review, id: "daily", noticeType: "notify", title: "今日前沿 · 9月23日", body: "头条：FDA 发布新方法学专题",
        source: { type: "digest", id: "frontier-daily:2026-09-23" }, actions: [{ id: "open", label: "打开日报", style: "neutral" }], readAt: at(1) },
      { ...review, id: "weekly", noticeType: "notify", title: "本周医学进展", source: { type: "digest", id: "frontier-weekly:2026-09-21" }, actions: [{ id: "open", label: "查看周刊", style: "primary" }], readAt: at(1) },
      { ...review, id: "safety", noticeType: "notify", title: "相关安全公告", source: { type: "system", id: "frontier-safety:item1" }, actions: [{ id: "open", label: "查看公告", style: "primary" }], readAt: at(1) },
      { ...review, id: "memory", noticeType: "notify", title: "一条记忆被改写", body: "",
        source: { type: "memory", id: "rec_1" }, actions: [{ id: "open", label: "查看", style: "primary" }], readAt: at(1) },
      { ...review, id: "memory-import", noticeType: "notify", title: "把你在其他 AI 里的记忆带过来", body: "",
        source: { type: "memory", id: "import" }, actions: [{ id: "open", label: "去导入", style: "neutral" }], readAt: at(1) },
      { ...review, id: "geo", noticeType: "notify", title: "DeepSeek 把玛仕度肽说成每天注射一次", body: "", severity: "safety",
        source: { type: "geo", id: "geo_1/answers/snap_1" }, actions: [{ id: "open", label: "打开", style: "primary" }], readAt: at(1) },
      { ...review, id: "geo-bad", noticeType: "notify", title: "一条来路不明的通知", body: "",
        source: { type: "geo", id: "../../admin" }, actions: [{ id: "open", label: "打开", style: "primary" }], readAt: at(1) },
      { ...review, id: "geo-signal", noticeType: "notify", title: "资料变更待处理", body: "",
        source: { type: "geo", id: `geo_1/signals/gs_${'a'.repeat(64)}` }, actions: [{ id: "open", label: "打开", style: "primary" }], readAt: at(1) },
    ],
    nextCursor: null,
  });
  open();
  expect(await screen.findByRole("link", { name: "DeepSeek 把玛仕度肽说成每天注射一次" })).toHaveAttribute("href", "/app/geo/geo_1/answers/snap_1");
  expect(screen.queryByRole("link", { name: "一条来路不明的通知" })).toBeNull();
  expect(screen.getByRole("link", { name: "资料变更待处理" })).toHaveAttribute("href", `/app/geo/geo_1?signal=gs_${'a'.repeat(64)}`);
  expect(screen.getByRole("link", { name: "今日前沿 · 9月23日" })).toHaveAttribute("href", "/app/frontier?view=daily&day=2026-09-23&from=push");
  expect(screen.getByRole("link", { name: "一条记忆被改写" })).toHaveAttribute("href", "/app/memory?record=rec_1");
  // A new account's one memory invitation opens the import on the overview.
  expect(screen.getByRole("link", { name: "把你在其他 AI 里的记忆带过来" })).toHaveAttribute("href", "/app/memory/overview?import=1");
  expect(screen.getByRole("link", { name: "本周医学进展" })).toHaveAttribute("href", "/app/frontier?view=weekly&week=2026-09-21&from=push");
  expect(screen.getByRole("link", { name: "相关安全公告" })).toHaveAttribute("href", "/app/frontier?item=item1&from=push");
  expect(api.resolveInboxItem).not.toHaveBeenCalled();
  expect(api.markInboxRead).not.toHaveBeenCalled();
});

it("offers 「标为已读」 on the row, including one that carries actions", async () => {
  const notice = runNotice({ id: "with-action" });
  serve({ items: [notice], nextCursor: null, unreadTotal: 1 });
  vi.mocked(api.markInboxRead).mockResolvedValue({ ...notice, readAt: at(0), revision: 2 });
  open();
  const mark = await screen.findByRole("button", { name: "标为已读" });
  // An icon, shown with the row's other quiet actions on hover or focus.
  expect(mark).toHaveClass("h-sm", "w-7");
  await userEvent.click(mark);
  await waitFor(() => expect(api.markInboxRead).toHaveBeenCalledWith("with-action", 1));
  expect(api.announceInboxChanged).toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "标为已读" })).not.toBeInTheDocument();
  expect(screen.queryByText("（未读）")).not.toBeInTheDocument();
  const row = screen.getByRole("link", { name: notice.title }).closest("li")!;
  expect(row.querySelector(".lucide-mail-open")?.parentElement).toHaveClass("bg-surface-2", "text-text-3");
  expect(row.querySelector(".lucide-mail")).toBeNull();
  expect(within(row).queryByRole("checkbox")).not.toBeInTheDocument();
});

it("keeps a failed 「标为已读」 retryable and says why", async () => {
  serve({ items: [runNotice({ id: "notice-one" })], nextCursor: null });
  vi.mocked(api.markInboxRead).mockRejectedValue(new Error("network"));
  open();
  await userEvent.click(await screen.findByRole("button", { name: "标为已读" }));
  expect(await screen.findByRole("note")).toHaveTextContent("操作未完成，请重试。");
  expect(screen.getByRole("button", { name: "标为已读" })).toBeInTheDocument();
});

it("keeps a decision the notice asks for in its 「⋯」, and it is gone once made", async () => {
  vi.mocked(api.resolveInboxItem).mockResolvedValue({ ...review, revision: 2, readAt: at(0), resolvedAt: at(0), resolution: { actionId: "adopt" } });
  open();
  const row = (await screen.findByText("审阅一个研究结论")).closest("li")!;
  expect(within(row).getByText("待你核对")).toBeInTheDocument();
  await userEvent.click(within(row).getByRole("button", { name: "处理" }));
  expect(await screen.findByRole("menuitem", { name: "驳回" })).toHaveClass("text-danger");
  await userEvent.click(screen.getByRole("menuitem", { name: "采纳" }));
  await waitFor(() => expect(api.resolveInboxItem).toHaveBeenCalledWith("review-one", "adopt", 1));
  expect(await screen.findByText("已处理")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "处理" })).not.toBeInTheDocument();
  expect(screen.queryByText("待你核对")).not.toBeInTheDocument();
});

// Module workspace audit D4: a danger decision asks first, whichever notice it is on.
const unbindNotice: api.InboxItem = {
  ...review, id: "bound", noticeType: "notify", title: "飞书机器人已绑定到你的账号", body: "绑定的飞书身份：张三。",
  source: { type: "system", id: "feishu-binding:1" }, actions: [{ id: "feishu-unbind", label: "解除绑定", style: "danger" }],
};
it("asks what the settings page asks before it unbinds Feishu, and unbinds only on the confirmation", async () => {
  serve({ items: [unbindNotice], nextCursor: null });
  vi.mocked(api.resolveInboxItem).mockResolvedValue({ ...unbindNotice, revision: 2, readAt: at(0), resolvedAt: at(0), resolution: { actionId: "feishu-unbind" } });
  open();
  const row = (await screen.findByText("飞书机器人已绑定到你的账号")).closest("li")!;
  await userEvent.click(within(row).getByRole("button", { name: "处理" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "解除绑定" }));
  // Nothing has happened yet: the dialog is the settings page's, word for word.
  const dialog = await screen.findByRole("alertdialog", { name: "解除飞书机器人的绑定？" });
  expect(dialog).toHaveTextContent("解除后，飞书里的消息不再派发任务，通知也不再推送到飞书");
  expect(api.resolveInboxItem).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(api.resolveInboxItem).not.toHaveBeenCalled();
  await userEvent.click(within(row).getByRole("button", { name: "处理" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "解除绑定" }));
  await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "解除绑定" }));
  await waitFor(() => expect(api.resolveInboxItem).toHaveBeenCalledWith("bound", "feishu-unbind", 1));
});

it("asks before any other danger decision too, and not before one that is not a danger", async () => {
  vi.mocked(api.resolveInboxItem).mockResolvedValue({ ...review, revision: 2, readAt: at(0), resolvedAt: at(0), resolution: { actionId: "adopt" } });
  open();
  const row = (await screen.findByText("审阅一个研究结论")).closest("li")!;
  await userEvent.click(within(row).getByRole("button", { name: "处理" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "驳回" }));
  const dialog = await screen.findByRole("alertdialog", { name: "驳回？" });
  expect(dialog).toHaveTextContent("审阅一个研究结论");
  expect(api.resolveInboxItem).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  // 采纳 is a primary decision: it is made at once, as before.
  await userEvent.click(within(row).getByRole("button", { name: "处理" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "采纳" }));
  await waitFor(() => expect(api.resolveInboxItem).toHaveBeenCalledWith("review-one", "adopt", 1));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

// Module workspace audit D5: the open list reads itself again, in step with the bell and on focus.
describe("the open list", () => {
  afterEach(() => vi.useRealTimers());
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
  it("reads itself again every minute while the tab is visible, keeping what is on screen", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    serve({ items: [runNotice({ id: "first", title: "第一条消息" })], nextCursor: null, unreadTotal: 1 });
    open();
    expect(await screen.findByText("第一条消息")).toBeInTheDocument();
    serve({ items: [runNotice({ id: "second", title: "新来的消息" }), runNotice({ id: "first", title: "第一条消息" })], nextCursor: null, unreadTotal: 2 });
    await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
    expect(screen.queryByText("新来的消息")).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(await screen.findByText("新来的消息")).toBeInTheDocument();
    // The list was never taken away while it read: the first notice stayed, and no skeleton was drawn.
    expect(screen.getByText("第一条消息")).toBeInTheDocument();
  });
  it("reads again when the reader comes back to the tab, and not while it is hidden", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    serve({ items: [runNotice({ id: "first", title: "第一条消息" })], nextCursor: null });
    open();
    await screen.findByText("第一条消息"); await settle();
    const calls = vi.mocked(api.listInbox).mock.calls.length;
    serve({ items: [runNotice({ id: "second", title: "回来时看到的消息" })], nextCursor: null });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(vi.mocked(api.listInbox).mock.calls.length).toBe(calls);
    visibility.mockReturnValue("visible");
    await act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(0); });
    expect(await screen.findByText("回来时看到的消息")).toBeInTheDocument();
    visibility.mockRestore();
  });
  it("leaves the list as it is when a read fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    serve({ items: [runNotice({ id: "first", title: "第一条消息" })], nextCursor: null });
    open();
    await screen.findByText("第一条消息"); await settle();
    vi.mocked(api.listInbox).mockRejectedValue(new Error("offline"));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByText("第一条消息")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

it("opens a notice that points nowhere in place, whole, and reads it", async () => {
  const notice: api.InboxItem = {
    ...review, id: "bound", noticeType: "notify", title: "飞书机器人已绑定到你的账号",
    body: "绑定的飞书身份：张三。\n如果不是你本人扫的码，点「解除绑定」。",
    source: { type: "system", id: "feishu-binding:1" }, actions: [{ id: "feishu-unbind", label: "解除绑定", style: "danger" }],
  };
  serve({ items: [notice], nextCursor: null });
  vi.mocked(api.markInboxRead).mockResolvedValue({ ...notice, readAt: at(0), revision: 2 });
  open();
  const title = await screen.findByRole("button", { name: /飞书机器人已绑定到你的账号/ });
  expect(title).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("绑定的飞书身份：张三。 如果不是你本人扫的码，点「解除绑定」。")).toHaveClass("line-clamp-2");
  await userEvent.click(title);
  expect(title).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("如果不是你本人扫的码，点「解除绑定」。")).toBeInTheDocument();
  await waitFor(() => expect(api.markInboxRead).toHaveBeenCalledWith("bound", 1));
});

// A08: the list keeps its place in its address, and Back from a row finds it.
it("keeps the filter in the address and reads it back from there", async () => {
  serve({ items: [runNotice({ id: "a" })], nextCursor: null, unreadTotal: 2 });
  const { unmount } = open();
  await userEvent.click(await screen.findByRole("tab", { name: /^未读\s*2$/ }));
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/inbox?filter=unread"));
  await userEvent.click(screen.getByRole("tab", { name: "全部" }));
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/app\/inbox$/));
  unmount();
  vi.mocked(api.listInbox).mockClear();
  open("?filter=unread");
  expect(await screen.findByRole("tab", { name: /^未读\s*2$/ })).toHaveAttribute("aria-selected", "true");
  expect(api.listInbox).toHaveBeenCalledWith({ unread: true });
});

it("keeps the row that is open in place in the address, and opens it again from there", async () => {
  const notice: api.InboxItem = {
    ...review, id: "bound", noticeType: "notify", title: "飞书机器人已绑定到你的账号", body: "绑定的飞书身份：张三。\n如果不是你本人扫的码，点“解除绑定”。",
    source: { type: "system", id: "feishu-binding:1" }, actions: [{ id: "feishu-unbind", label: "解除绑定", style: "danger" }], readAt: at(0),
  };
  serve({ items: [notice], nextCursor: null });
  const { unmount } = open();
  const title = await screen.findByRole("button", { name: /飞书机器人已绑定到你的账号/ });
  await userEvent.click(title);
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/inbox?open=bound"));
  await userEvent.click(title);
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/app\/inbox$/));
  unmount();
  open("?open=bound");
  expect(await screen.findByRole("button", { name: /飞书机器人已绑定到你的账号/ })).toHaveAttribute("aria-expanded", "true");
});

it("brings back the pages the address names, in turn, and keeps count as 「显示更多」 adds one", async () => {
  const note = (id: string) => runNotice({ id, title: `第 ${id} 条通知`, readAt: at(0) });
  vi.mocked(api.listInbox).mockImplementation(async ({ cursor = null } = {}) => {
    if (cursor === "c2") return { items: [note("2")], nextCursor: "c3" };
    if (cursor === "c3") return { items: [note("3")], nextCursor: "c4" };
    return { items: [note("1")], nextCursor: "c2" };
  });
  const { unmount } = open();
  await userEvent.click(await screen.findByRole("button", { name: "显示更多" }));
  expect(await screen.findByText("第 2 条通知")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/app/inbox?pages=2"));
  unmount();
  vi.mocked(api.listInbox).mockClear();
  open("?pages=3");
  expect(await screen.findByText("第 3 条通知")).toBeInTheDocument();
  expect(screen.getByText("第 1 条通知")).toBeInTheDocument();
  expect(screen.getByText("第 2 条通知")).toBeInTheDocument();
  expect(vi.mocked(api.listInbox).mock.calls.filter(([args]) => args?.severity !== "safety")).toEqual([[{ unread: false }], [{ unread: false, cursor: "c2" }], [{ unread: false, cursor: "c3" }]]);
  // The next page is still one tap away.
  expect(screen.getByRole("button", { name: "显示更多" })).toBeInTheDocument();
});

it("reads one page for a pages value that is not a small number, and keeps the pages it could read when a later one fails", async () => {
  const note = (id: string) => runNotice({ id, title: `第 ${id} 条通知`, readAt: at(0) });
  vi.mocked(api.listInbox).mockImplementation(async ({ cursor = null } = {}) => {
    if (cursor === "c2") throw new Error("down");
    return { items: [note("1")], nextCursor: "c2" };
  });
  const { unmount } = open("?pages=-4");
  expect(await screen.findByText("第 1 条通知")).toBeInTheDocument();
  expect(vi.mocked(api.listInbox).mock.calls.filter(([args]) => args?.cursor)).toEqual([]);
  unmount();
  open("?pages=2");
  expect(await screen.findByText("第 1 条通知")).toBeInTheDocument();
  // The second page failed quietly: the first stays, with the way to ask again.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "显示更多" })).toBeInTheDocument();
});

it("comes back to the place in the list the reader had scrolled to, and a new visit opens at the top", async () => {
  const notice = runNotice({ id: "follow", readAt: at(0) });
  serve({ items: [notice], nextCursor: null, unreadTotal: 1 });
  const { container } = open("?filter=unread");
  const scroller = () => container.querySelector<HTMLElement>(".overflow-y-auto")!;
  await screen.findByRole("link", { name: /已完成/ });
  // The reader scrolls the page ground, then opens the row.
  scroller().scrollTop = 240;
  fireEvent.scroll(scroller());
  await userEvent.click(screen.getByRole("link", { name: /已完成/ }));
  expect(screen.getByTestId("where")).toHaveTextContent("/app/runs?run=run_follow");
  await act(async () => { await router.navigate(-1); });
  await screen.findByRole("link", { name: /已完成/ });
  expect(scroller().scrollTop).toBe(240);
  // A fresh visit is another entry: no offset.
  await act(async () => { await router.navigate("/app/runs?run=elsewhere"); });
  await act(async () => { await router.navigate("/app/inbox?filter=unread"); });
  await screen.findByRole("link", { name: /已完成/ });
  expect(scroller().scrollTop).toBe(0);
});

it("comes back from the row's destination to the list as it was", async () => {
  const notice = runNotice({ id: "follow", readAt: at(0) });
  serve({ items: [notice], nextCursor: null, unreadTotal: 1 });
  open("?filter=unread&pages=1");
  await userEvent.click(await screen.findByRole("link", { name: /已完成/ }));
  expect(screen.getByTestId("where")).toHaveTextContent("/app/runs?run=run_follow");
  await act(async () => { await router.navigate(-1); });
  expect(await screen.findByRole("tab", { name: /^未读\s*1$/ })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByTestId("where")).toHaveTextContent("/app/inbox?filter=unread");
});

it("empties the view with one sentence and no button", async () => {
  serve({ items: [], nextCursor: null });
  open();
  expect(await screen.findByText("收件箱为空")).toBeInTheDocument();
  // An empty inbox says what arrives here: a new account opened at night has nothing yet and nothing to do about it.
  expect(screen.getByText("定时任务的结果、长任务的进展、别人分享给你的记忆和每天的前沿精选会送到这里。")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("tab", { name: "未读" }));
  await waitFor(() => expect(api.listInbox).toHaveBeenLastCalledWith({ unread: true }));
  expect(await screen.findByText("没有未读消息")).toBeInTheDocument();
  expect(screen.queryByText(/新的研究结果和待决事项/)).not.toBeInTheDocument();
});

it("says so, with a retry, when the list cannot be read, rather than showing an empty inbox", async () => {
  let calls = 0;
  vi.mocked(api.listInbox).mockImplementation(async (args) => {
    if (args?.severity === "safety") return { items: [], nextCursor: null, unreadTotal: 0 };
    if (calls++ === 0) throw new Error("down");
    return { items: [review], nextCursor: null };
  });
  open();
  expect(await screen.findByRole("note")).toHaveTextContent("操作未完成，请重试。");
  expect(screen.queryByText("收件箱为空")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("审阅一个研究结论")).toBeInTheDocument();
});

it("discards a late page after changing filters and prevents duplicate page requests", async () => {
  let finishPage!: (value: api.InboxPageResult) => void;
  vi.mocked(api.listInbox).mockImplementation(async ({ unread = false, cursor = null } = {}) => {
    if (unread) return { items: [], nextCursor: null };
    if (cursor) return new Promise((resolve) => { finishPage = resolve; });
    return { items: [review], nextCursor: "old-page" };
  });
  open();
  const more = await screen.findByRole("button", { name: "显示更多" });
  await userEvent.click(more);
  expect(more).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(more);
  // The page, the unread safety findings it pins, and the one next page — not two.
  expect(api.listInbox).toHaveBeenCalledTimes(3);
  await userEvent.click(screen.getByRole("tab", { name: "未读" }));
  expect(await screen.findByText("没有未读消息")).toBeInTheDocument();
  finishPage({ items: [{ ...review, id: "late-review", title: "旧筛选消息" }], nextCursor: null });
  await waitFor(() => expect(screen.queryByText("旧筛选消息")).not.toBeInTheDocument());
});

it("removes a read item from the unread view and ignores a late mutation after reload", async () => {
  const notice = runNotice({ id: "read-one", title: "研究完成" });
  serve({ items: [notice], nextCursor: null });
  let finishRead!: (value: api.InboxItem) => void;
  vi.mocked(api.markInboxRead).mockImplementation(() => new Promise((resolve) => { finishRead = resolve; }));
  open();
  await userEvent.click(await screen.findByRole("tab", { name: "未读" }));
  await userEvent.click(await screen.findByRole("button", { name: "标为已读" }));
  await userEvent.click(screen.getByRole("tab", { name: "全部" }));
  finishRead({ ...notice, readAt: "2026-09-06T00:01:00Z", revision: 2 });
  await waitFor(() => expect(screen.getByText("研究完成")).toBeInTheDocument());

  await userEvent.click(screen.getByRole("tab", { name: "未读" }));
  vi.mocked(api.markInboxRead).mockResolvedValue({ ...notice, readAt: "2026-09-06T00:01:00Z", revision: 2 });
  await userEvent.click(await screen.findByRole("button", { name: "标为已读" }));
  await waitFor(() => expect(screen.queryByText("研究完成")).not.toBeInTheDocument());
});

it("does not leak an old mutation failure or busy state into a reloaded filter", async () => {
  const notice = runNotice({ id: "stale-read", title: "旧请求" });
  serve({ items: [notice], nextCursor: null });
  let failRead!: (error: Error) => void;
  vi.mocked(api.markInboxRead).mockImplementation(() => new Promise((_resolve, reject) => { failRead = reject; }));
  open();
  await userEvent.click(await screen.findByRole("tab", { name: "未读" }));
  await userEvent.click(await screen.findByRole("button", { name: "标为已读" }));
  await userEvent.click(screen.getByRole("tab", { name: "全部" }));
  expect(await screen.findByRole("button", { name: "标为已读" })).toBeEnabled();
  failRead(new Error("old request failed"));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: "标为已读" })).toBeEnabled();
});

it("reads the whole inbox in one request", async () => {
  serve({ items: [runNotice({ id: "a" })], nextCursor: null, unreadTotal: 7 });
  vi.mocked(api.markAllInboxRead).mockResolvedValue({ updated: 7 });
  open();
  expect(await screen.findByRole("tab", { name: /^未读\s*7$/ })).toBeInTheDocument();
  serve({ items: [runNotice({ id: "a", readAt: at(0) })], nextCursor: null, unreadTotal: 0 });
  await userEvent.click(screen.getByRole("button", { name: "全部已读" }));
  await waitFor(() => expect(api.markAllInboxRead).toHaveBeenCalledTimes(1));
  expect(api.markInboxRead).not.toHaveBeenCalled();
  expect(api.announceInboxChanged).toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: "全部已读" })).toBeDisabled());
  // No status sentence about how many were marked.
  expect(screen.queryByText(/已把 .* 条标为已读/)).not.toBeInTheDocument();
});

// The fold 「自动运行 N 条（评测与主动科研，不计入未读）」 is gone: nothing is
// silent any more, a proactive result arrives as its digest, and whatever the
// list route returns is a row — no grouping field is read.
it("renders every item as a row: no automated-run fold, no merged completions", async () => {
  serve({
    items: [
      { ...review, id: "digest", title: "主动科研简报：GLP-1 受体激动剂在心衰中的新证据", body: "3 条重点发现，1 条待验证线索。",
        source: { type: "digest", id: "digest-1" }, actions: [{ id: "open", label: "查看简报", style: "neutral" }], readAt: at(0) },
      runNotice({ id: "c1", title: "研究已完成" }),
      runNotice({ id: "c2", title: "研究已完成", groupKey: "run-finished:default:2026-09-18", count: 3 }),
    ],
    nextCursor: null,
  });
  open();
  expect(await screen.findByText("主动科研简报：GLP-1 受体激动剂在心衰中的新证据")).toBeInTheDocument();
  expect(screen.getAllByText("研究已完成")).toHaveLength(2);
  expect(screen.queryByText(/自动运行/)).not.toBeInTheDocument();
  expect(screen.queryByText(/合并 \d+ 条/)).not.toBeInTheDocument();
  expect(document.querySelector("details")).toBeNull();
  expect(within(screen.getByRole("list", { name: "消息" })).getAllByRole("listitem")).toHaveLength(3);
});

// C1: SAFETY is the only class allowed to interrupt.
it("keeps an unread clinical-safety finding above everything, and only it", async () => {
  serve({
    items: [
      { ...review, id: "later", title: "今天的审阅", createdAt: at(0) },
      runNotice({ id: "safety", title: "〈研究〉：有 1 处用药安全提示", severity: "safety", createdAt: yesterdayNoon }),
    ],
    nextCursor: null,
  });
  open();
  const pinned = await screen.findByRole("heading", { name: /需要优先查看 · 未读 1 条/ });
  const section = pinned.closest("section")!;
  const safetyTitle = within(section).getByText("〈研究〉：有 1 处用药安全提示");
  expect(safetyTitle).toBeInTheDocument();
  const safetyRow = safetyTitle.closest("li")!;
  expect(safetyRow.querySelector(".lucide-shield-alert")?.parentElement).toHaveClass("bg-danger-soft", "text-danger");
  expect(safetyRow.querySelector(".lucide-mail")).toBeNull();
  expect(within(section).queryByText("今天的审阅")).not.toBeInTheDocument();
  expect(pinned.compareDocumentPosition(screen.getByText("今天的审阅")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const sheet = section.closest<HTMLElement>('[data-inbox-sheet="messages"]')!;
  expect(within(sheet).getByText("今天的审阅")).toBeInTheDocument();
  expect(sheet.querySelectorAll('[data-inbox-sheet]')).toHaveLength(0);
});

// The list route orders by notice type, so fifty briefings come before a safety notice written as a plain notify: the
// pinned section is asked for by name, not cut out of the page that happens to be loaded (2026-10-07, 27 unread, 2 shown).
it("finds an unread safety finding that is not on the loaded page, and counts what the bell counts", async () => {
  const hidden = (id: string, title: string) => runNotice({ id, title, severity: "safety", createdAt: yesterdayNoon });
  serve(
    { items: [{ ...review, id: "briefing", title: "主动科研简报：GLP-1" }], nextCursor: "page-2", unreadTotal: 306 },
    { items: [hidden("s1", "Kimi 把玛仕度肽说成口服药"), hidden("s2", "豆包讲错玛仕度肽")], nextCursor: "safety-2", unreadTotal: 27 },
  );
  open();
  const heading = await screen.findByRole("heading", { name: "需要优先查看 · 未读 27 条" });
  const section = heading.closest("section")!;
  expect(within(section).getByText("Kimi 把玛仕度肽说成口服药")).toBeInTheDocument();
  expect(within(section).getByText("豆包讲错玛仕度肽")).toBeInTheDocument();
  expect(api.listInbox).toHaveBeenCalledWith({ unread: true, severity: "safety" });
  // Not drawn twice: nothing in the ordinary list repeats a pinned row.
  expect(within(screen.getByRole("list", { name: "消息" })).queryByText("Kimi 把玛仕度肽说成口服药")).not.toBeInTheDocument();
  // The rest of the class is one click away, in its own section.
  serve(
    { items: [{ ...review, id: "briefing", title: "主动科研简报：GLP-1" }], nextCursor: "page-2", unreadTotal: 306 },
    { items: [hidden("s3", "Qwen 讲错替尔泊肽")], nextCursor: null, unreadTotal: 27 },
  );
  await userEvent.click(within(section).getByRole("button", { name: "显示更多" }));
  expect(await within(section).findByText("Qwen 讲错替尔泊肽")).toBeInTheDocument();
  expect(api.listInbox).toHaveBeenLastCalledWith({ unread: true, severity: "safety", cursor: "safety-2" });
  expect(within(section).queryByRole("button", { name: "显示更多" })).not.toBeInTheDocument();
});

it("lowers the section's number when a pinned finding is read, and shows no section once none is unread", async () => {
  const finding = runNotice({ id: "s1", title: "Kimi 把玛仕度肽说成口服药", severity: "safety", createdAt: yesterdayNoon, revision: 3 });
  serve({ items: [], nextCursor: null, unreadTotal: 1 }, { items: [finding], nextCursor: null, unreadTotal: 1 });
  vi.mocked(api.markInboxRead).mockResolvedValue({ ...finding, readAt: at(0), revision: 4 });
  open();
  const heading = await screen.findByRole("heading", { name: "需要优先查看 · 未读 1 条" });
  await userEvent.click(within(heading.closest("section")!).getByRole("button", { name: "标为已读" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: /需要优先查看/ })).not.toBeInTheDocument());
  expect(api.announceInboxChanged).toHaveBeenCalled();
});

// 全部已读 must not swallow the class the pin exists for: the server keeps them unread, and the page says so.
it("says how many safety findings 「全部已读」 left to open one by one, and offers it only while something else is unread", async () => {
  const finding = runNotice({ id: "s1", title: "Kimi 把玛仕度肽说成口服药", severity: "safety", createdAt: yesterdayNoon });
  serve({ items: [runNotice({ id: "a" }), finding], nextCursor: null, unreadTotal: 5 }, { items: [finding], nextCursor: null, unreadTotal: 2 });
  vi.mocked(api.markAllInboxRead).mockResolvedValue({ updated: 3, safetyKept: 2 });
  open();
  await screen.findByRole("heading", { name: "需要优先查看 · 未读 2 条" });
  // 5 unread, 2 of them safety: 3 can be swept, so the button is live.
  expect(screen.getByRole("button", { name: "全部已读" })).toBeEnabled();
  serve({ items: [runNotice({ id: "a", readAt: at(0) }), finding], nextCursor: null, unreadTotal: 2 }, { items: [finding], nextCursor: null, unreadTotal: 2 });
  await userEvent.click(screen.getByRole("button", { name: "全部已读" }));
  await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain("已读 3 条；另有 2 条需要优先查看，请逐条处理。"));
  expect(await screen.findByRole("heading", { name: "需要优先查看 · 未读 2 条" })).toBeInTheDocument();
  // Only safety findings are unread now: nothing is left for a sweep.
  expect(screen.getByRole("button", { name: "全部已读" })).toBeDisabled();
});

it("keeps a long title to two lines in the row, and whole once the row is open", async () => {
  const long = "Kimi 把玛仕度肽说成每天注射一次的口服药并且给出了没有任何依据的剂量建议和适应证扩展说法";
  const notice = { ...review, id: "long", noticeType: "notify" as const, title: long, body: "点开看这条回答和依据。\n依据：“每天一次”", actions: [] };
  serve({ items: [notice], nextCursor: null });
  vi.mocked(api.markInboxRead).mockResolvedValue({ ...notice, readAt: at(0), revision: 2 });
  open();
  const title = await screen.findByRole("button", { name: new RegExp(long.slice(0, 12)) });
  expect(title.querySelector(".line-clamp-2")).not.toBeNull();
  await userEvent.click(title);
  expect(title.querySelector(".line-clamp-2")).toBeNull();
});

// Bodies written before 2026-09-18 carried the gate's sentences verbatim; they
// are held back, and shown as written only to an operator.
it("holds back the sentences an old run notice quoted for the agent, except for an operator", async () => {
  const old = runNotice({
    id: "old-run", title: "研究已交付，待你复核",
    body: ["结果已交付，但有质量检查没有通过。", "MUST FIX — claims[52].claim numeric fact 6 is not present in its direct support."].join("\n"),
  });
  serve({ items: [old], nextCursor: null });
  const first = open();
  expect(await screen.findByText("结果已交付，但有质量检查没有通过。")).toBeInTheDocument();
  expect(screen.queryByText(/numeric fact/)).not.toBeInTheDocument();
  expect(screen.queryByText(/技术提示/)).not.toBeInTheDocument();
  first.unmount();

  operator.value = true;
  open();
  expect(await screen.findByText(/另有 1 条技术原文（仅运维账号可见）/)).toBeInTheDocument();
});

// A share notice (flywheel F17): a delivery opens the page that previews it, tries it and takes it in; its withdrawal and a take-down
// open the memory page; and an id that is not a delivery's address opens nothing it should not.
it("opens a share where it lives: a delivery on its own page, a withdrawal or take-down on the memory page", async () => {
  const notice = (id: string, title: string, sourceId: string): api.InboxItem => ({
    ...review, id, noticeType: "notify", title, body: "2 条做法", severity: "info",
    source: { type: "share", id: sourceId }, actions: [{ id: "open", label: "查看并试用", style: "primary" }], readAt: at(1),
  });
  serve({
    items: [
      notice("delivery", "李主任 向你分享了一套工作方式", "delivery/dlv_abc123"),
      notice("withdrawn", "李主任撤回了发给你的一份分享", "withdrawn/dlv_abc123"),
      notice("takedown", "作者撤回了「李主任的工作方式」，已停用", "takedown/cap_1"),
      notice("climb", "一条想跳出去的通知", "delivery/../../admin"),
    ],
    nextCursor: null,
  });
  open();
  expect(await screen.findByRole("link", { name: "李主任 向你分享了一套工作方式" })).toHaveAttribute("href", "/app/memory/delivered/dlv_abc123");
  expect(screen.getByRole("link", { name: "李主任撤回了发给你的一份分享" })).toHaveAttribute("href", "/app/memory");
  expect(screen.getByRole("link", { name: "作者撤回了「李主任的工作方式」，已停用" })).toHaveAttribute("href", "/app/memory");
  expect(screen.getByRole("link", { name: "一条想跳出去的通知" })).toHaveAttribute("href", "/app/memory");
  await userEvent.click(screen.getByRole("link", { name: "李主任 向你分享了一套工作方式" }));
  expect(screen.getByTestId("where")).toHaveTextContent("/app/memory/delivered/dlv_abc123");
});

// R19 (audit D C2): the first screen was eleven rows of one GEO project's wrong statements, one for each engine and each fact.
describe("a module's repeating notices", () => {
  const wrong = (id: number, over: Partial<api.InboxItem> = {}): api.InboxItem => ({
    ...review, id: `wrong-${id}`, noticeType: "notify", severity: "safety", title: `${["豆包", "Kimi", "文心"][id % 3]}讲错信尔美：第 ${id} 条错话`, body: "依据：“原文”",
    source: { type: "geo", id: `geo_x/answers/snap_${id}` }, projectId: "p1", actions: [{ id: "open", label: "打开", style: "primary" }], createdAt: at(id), ...over,
  });
  const eleven = Array.from({ length: 11 }, (_, index) => wrong(index + 1));

  it("is one row for the project and the kind, in the section that comes first, whose number is still the bell's", async () => {
    serve({ items: [...eleven, runNotice({ id: "later", createdAt: at(30) })], nextCursor: null });
    open();
    const pinned = await screen.findByRole("heading", { name: /需要优先查看 · 未读 11 条/ });
    const section = pinned.closest("section")!;
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("11 条新的讲错");
    expect(rows[0]).toHaveTextContent("11 条未读");
    // The newest of them is the line under it.
    expect(rows[0]).toHaveTextContent("讲错信尔美：第 1 条错话");
    expect(within(screen.getByRole("list", { name: "消息" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("opens the notices it holds in a drawer, one row each, newest first — and a safety finding is read by opening it, not by a sweep", async () => {
    vi.mocked(api.markInboxRead).mockImplementation(async (id) => ({ ...eleven.find((entry) => entry.id === id)!, readAt: at(0), revision: 2 }));
    serve({ items: eleven, nextCursor: null });
    open();
    await userEvent.click(await screen.findByRole("button", { name: /11 条新的讲错/ }));
    const drawer = await screen.findByRole("dialog");
    expect(drawer).toHaveTextContent("11 条，11 条未读");
    const members = within(drawer).getAllByRole("listitem");
    expect(members).toHaveLength(11);
    expect(members[0]).toHaveTextContent("第 1 条错话");
    // No bulk 「已读」 for findings that must each be opened.
    expect(within(drawer).queryByRole("button", { name: "全部标为已读" })).not.toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("group=geo%3Ageo_x%3Aanswers%3Asafety");
    await userEvent.click(within(drawer).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is read at once for a group that is not clinical safety, from the row and from its drawer", async () => {
    const quiet = Array.from({ length: 4 }, (_, index) => wrong(index + 1, { severity: "info" }));
    vi.mocked(api.markInboxRead).mockImplementation(async (id) => ({ ...quiet.find((entry) => entry.id === id)!, readAt: at(0), revision: 2 }));
    serve({ items: quiet, nextCursor: null, unreadTotal: 4 });
    open();
    await userEvent.click(await screen.findByRole("button", { name: "全部标为已读" }));
    await waitFor(() => expect(api.markInboxRead).toHaveBeenCalledTimes(4));
    expect(await screen.findByText(/4 条新的讲错/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "全部标为已读" })).not.toBeInTheDocument();
    expect(api.announceInboxChanged).toHaveBeenCalled();
  });

  it("narrows to a source by chips, drawn only for the sources the notices come from, and not at all for one", async () => {
    serve({ items: [...eleven, runNotice({ id: "r1", createdAt: at(30) }), runNotice({ id: "r2", createdAt: at(31) })], nextCursor: null });
    open();
    const toolbar = await screen.findByRole("group", { name: "收件箱筛选" });
    expect(within(toolbar).getByRole("button", { name: "循证 GEO 11" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "研究运行 2" })).toBeInTheDocument();
    expect(within(toolbar).queryByRole("button", { name: /简报|记忆|分享|虚拟临床研究/ })).not.toBeInTheDocument();
    await userEvent.click(within(toolbar).getByRole("button", { name: "研究运行 2" }));
    expect(screen.queryByRole("heading", { name: /需要优先查看/ })).not.toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "消息" })).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByTestId("where")).toHaveTextContent("source=run");
  });

  it("draws no source chips where every notice comes from one place, and the toolbar comes before the list", async () => {
    serve({ items: [runNotice({ id: "r1" }), runNotice({ id: "r2" })], nextCursor: null });
    open();
    const toolbar = await screen.findByRole("group", { name: "收件箱筛选" });
    expect(within(toolbar).queryByRole("button", { name: /全部来源/ })).not.toBeInTheDocument();
    expect(toolbar.compareDocumentPosition(screen.getByRole("list", { name: "消息" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("the inbox's composition", () => {
  it("has its header, then the toolbar with the views over the list, and one primary action at most", async () => {
    serve({ items: [runNotice({ id: "a" }), runNotice({ id: "b" })], nextCursor: null });
    const { container } = open();
    await screen.findByRole("list", { name: "消息" });
    const facts = expectComposed(container, { tablists: 1, stepRail: false, toolbar: true });
    expect(facts.toolbars[0].compareDocumentPosition(screen.getByRole("list", { name: "消息" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("moves multi-select batch actions into a bottom dock outside the sticky toolbar and keeps page composition valid", async () => {
    const a = runNotice({ id: "a", title: "第一条通知", createdAt: at(1) });
    const b = runNotice({ id: "b", title: "第二条通知", createdAt: at(2) });
    serve({ items: [a, b], nextCursor: null, unreadTotal: 2 });
    vi.mocked(api.markInboxRead).mockImplementation(async (id) => ({ ...(id === "a" ? a : b), readAt: at(0), revision: 2 }));
    const { container } = open();
    expect(screen.queryByRole("region", { name: "批量标为已读" })).not.toBeInTheDocument();

    await userEvent.click(await screen.findByRole("checkbox", { name: "选择：第一条通知" }));
    const dock = await screen.findByRole("region", { name: "批量标为已读" });
    expect(container.querySelector("[data-toolbar]")?.contains(dock)).toBe(false);
    expect(within(dock).getByText("已选 1 条")).toBeInTheDocument();
    expectComposed(container, { tablists: 1, stepRail: false, toolbar: true });

    await userEvent.click(within(dock).getByRole("button", { name: "全选已加载的 2 条" }));
    expect(within(dock).getByText("已选 2 条")).toBeInTheDocument();
    await userEvent.click(within(dock).getByRole("button", { name: "所选标为已读" }));
    await waitFor(() => expect(api.markInboxRead).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("region", { name: "批量标为已读" })).not.toBeInTheDocument());
  });

  it("prunes stale batch selections when a background refresh marks an item read", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const a = runNotice({ id: "a", title: "待刷新的第一条", createdAt: at(1) });
      const b = runNotice({ id: "b", title: "待刷新的第二条", createdAt: at(2) });
      serve({ items: [a, b], nextCursor: null, unreadTotal: 2 });
      open();
      fireEvent.click(await screen.findByRole("checkbox", { name: "选择：待刷新的第一条" }));
      expect(await screen.findByText("已选 1 条")).toBeInTheDocument();

      serve({ items: [{ ...a, readAt: at(0), revision: 2 }, b], nextCursor: null, unreadTotal: 1 });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      await waitFor(() => expect(screen.queryByRole("region", { name: "批量标为已读" })).not.toBeInTheDocument());
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a stale readOnOpen completion after switching filters and helps load more on an empty filtered page", async () => {
    const delayed = runNotice({ id: "stale-open", title: "慢请求消息", createdAt: at(1) });
    let resolveRead!: (value: api.InboxItem) => void;
    vi.mocked(api.markInboxRead).mockImplementation(() => new Promise((resolve) => { resolveRead = resolve; }));
    vi.mocked(api.listInbox).mockImplementation(async (args) => {
      if (args?.severity === "safety") return { items: [], nextCursor: null, unreadTotal: 0 };
      if (args?.unread) return { items: [delayed], nextCursor: null, unreadTotal: 1 };
      return {
        items: [
          delayed,
          { ...review, id: "sys-1", title: "系统提醒", source: { type: "system", id: "sys_1" }, readAt: at(1) },
        ],
        nextCursor: null,
        unreadTotal: 1,
      };
    });

    open();
    expect(await screen.findByText("系统提醒")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /^未读\s*1$/ }));
    const link = await screen.findByRole("link", { name: /慢请求消息/ });
    link.addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);
    await userEvent.click(screen.getByRole("tab", { name: "全部" }));
    await act(async () => { resolveRead({ ...delayed, readAt: at(0), revision: 2 }); });
    const restLink = await screen.findByRole("link", { name: /慢请求消息/ });
    expect(within(restLink.closest("li")!).getByText("（未读）")).toBeInTheDocument();
  });

  it("shows source tags in mixed-source lists and prompts to load more when a selected source has no matches on loaded pages", async () => {
    const olderDigest = { ...review, id: "d2", title: "第二页简报", source: { type: "digest" as const, id: "digest-2" }, readAt: at(5) };
    vi.mocked(api.listInbox).mockImplementation(async (args) => {
      if (args?.severity === "safety") return { items: [], nextCursor: null, unreadTotal: 0 };
      if (args?.cursor === "p2") return { items: [olderDigest], nextCursor: null };
      return {
        items: [
          runNotice({ id: "r1", title: "研究消息一", readAt: at(1) }),
          { ...review, id: "d1", title: "简报一", source: { type: "digest", id: "digest-1" }, readAt: at(1) },
        ],
        nextCursor: "p2",
      };
    });
    const first = open();
    const list = await screen.findByRole("list", { name: "消息" });
    expect(within(list).getByText("研究运行")).toBeInTheDocument();
    expect(within(list).getByText("简报")).toBeInTheDocument();
    first.unmount();

    const filterOnlyRunOnPage1 = runNotice({ id: "only-run", title: "页一仅研究", readAt: at(1) });
    vi.mocked(api.listInbox).mockImplementation(async (args) => {
      if (args?.severity === "safety") return { items: [], nextCursor: null, unreadTotal: 0 };
      if (args?.unread && args?.cursor === "p2") return { items: [olderDigest], nextCursor: null };
      if (args?.unread) return { items: [filterOnlyRunOnPage1], nextCursor: "p2" };
      return { items: [], nextCursor: null };
    });
    open("?filter=unread&source=digest");
    expect(await screen.findByText(/当前已加载消息中暂无此来源/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "显示更多" }));
    expect(await screen.findByText("第二页简报")).toBeInTheDocument();
  });
});

// UX-17: a failed read of the safety list is said, and the loaded page stays.
it("UX-17 says the priority messages could not be read, keeps the page, and retries", async () => {
  const list = { items: [{ ...review, id: "briefing", title: "主动科研简报：GLP-1" }], nextCursor: null, unreadTotal: 1 };
  vi.mocked(api.listInbox).mockImplementation(async (args) => {
    if (args?.severity === "safety") throw new Error("down");
    return list;
  });
  open();
  expect(await screen.findByText("主动科研简报：GLP-1")).toBeInTheDocument();
  expect(await screen.findByText("需要优先查看的消息暂时读不到")).toBeInTheDocument();
  const finding = runNotice({ id: "s1", title: "Kimi 把玛仕度肽说成口服药", severity: "safety", createdAt: yesterdayNoon });
  serve(list, { items: [finding], nextCursor: null, unreadTotal: 1 });
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("heading", { name: "需要优先查看 · 未读 1 条" })).toBeInTheDocument();
  expect(screen.queryByText("需要优先查看的消息暂时读不到")).not.toBeInTheDocument();
});
