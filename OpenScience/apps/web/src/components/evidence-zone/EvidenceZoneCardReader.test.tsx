import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, createMemoryRouter, RouterProvider, useSearchParams } from "react-router";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UnsavedRouteGuard } from "@/app/layout/UnsavedRouteGuard";
import type { EvidenceZoneCard } from "@/lib/evimedEvidenceZoneClient";
import { WebApiError } from "@/lib/apiClient";
import { EvidenceZoneCardReader } from "./EvidenceZoneCardReader";
import { evidenceBody, evidenceCharts, evidenceQuestion } from "./evidenceZoneReaderModel";

const calls = vi.hoisted(() => ({ request: vi.fn(), success: vi.fn(), error: vi.fn() }));
const viewport = vi.hoisted(() => ({ wide: false }));
vi.mock("@/lib/useMediaQuery", async original => ({ ...await original<typeof import("@/lib/useMediaQuery")>(), useWide: () => viewport.wide }));
vi.mock("@/lib/evimedEvidenceZoneClient", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: calls.request }));
vi.mock("@/lib/toast", () => ({ toast: { success: calls.success, error: calls.error } }));
vi.mock("./EvidenceZoneDataChart", () => ({ EvidenceZoneDataChart: () => <div>Chart</div> }));

const card: EvidenceZoneCard = { id: "e-1", title: "研究证据", summary: "", kind: "knowledge", source: "", publishedAt: "", score: null, commentCount: null, raw: {} };
const detail = { title: "临床证据", coreConclusion: [{ content: "保留真实研究结论" }], clinicalPoint: [{ subtitle: "适用人群", item: [{ content: "研究纳入成人。" }] }] };
function open(value = card) { return render(<MemoryRouter><EvidenceZoneCardReader card={value} onClose={vi.fn()} /></MemoryRouter>); }

beforeEach(() => {
  vi.clearAllMocks();
  viewport.wide = false;
  calls.request.mockImplementation(async (operation: string) => {
    if (operation.endsWith("-detail")) return detail;
    if (operation === "comments") return [];
    if (operation === "metrics") return { likeCount: 3, commentCount: 0 };
    return {};
  });
});

describe("external evidence reader", () => {
  it("keeps a single desktop outline beside the document and focuses its actual section", async () => {
    viewport.wide = true;
    open();
    const navigation = await screen.findByRole("navigation", { name: "证据内容目录" });
    const article = screen.getByRole("article", { name: "证据正文" });
    expect(screen.getByRole("dialog", { name: "证据卡片" })).toHaveClass("!max-w-page");
    expect(article.contains(navigation)).toBe(false);
    expect(screen.queryByRole("button", { name: "目录" })).toBeNull();
    const heading = screen.getByRole("heading", { name: "临床关键点" });
    const scroll = vi.fn(); heading.scrollIntoView = scroll;
    await userEvent.click(within(navigation).getByRole("button", { name: "临床关键点" }));
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(heading).toHaveFocus();
  });

  it("preserves discussion drafts and footer extensions when the reading layout changes width", async () => {
    const footer = vi.fn(() => <button>工厂审核操作</button>);
    const tree = <MemoryRouter><EvidenceZoneCardReader card={card} onClose={vi.fn()} footerActions={footer} /></MemoryRouter>;
    const { rerender } = render(tree);
    const input = await screen.findByRole("textbox", { name: "讨论内容" });
    fireEvent.change(input, { target: { value: "保留当前讨论草稿" } });
    viewport.wide = true;
    rerender(<MemoryRouter><EvidenceZoneCardReader card={card} onClose={vi.fn()} footerActions={footer} /></MemoryRouter>);
    expect(screen.getByRole("textbox", { name: "讨论内容" })).toBe(input);
    expect(input).toHaveValue("保留当前讨论草稿");
    expect(screen.getAllByRole("button", { name: "工厂审核操作" })).toHaveLength(1);
    expect(footer).toHaveBeenLastCalledWith({ ready: true, busy: false, dirty: true });
    expect(screen.queryByRole("button", { name: "目录" })).toBeNull();
  });

  it("retains the document when comments fail and retries the dependent reads", async () => {
    let fail = true;
    calls.request.mockImplementation(async (operation: string) => {
      if (operation.endsWith("-detail")) return detail;
      if (operation === "comments" && fail) throw new Error("Unavailable");
      if (operation === "comments") return [{ id: "c-1", content: "恢复的讨论" }];
      return {};
    });
    open();
    expect(await screen.findByText("保留真实研究结论")).toBeInTheDocument();
    expect(await screen.findByText("讨论未能加载")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("恢复的讨论")).toBeInTheDocument();
    expect(calls.request.mock.calls.filter(([operation]) => operation === "knowledge-detail")).toHaveLength(1);
  });

  it("routes references by the signed detail contract and refuses executable links", async () => {
    calls.request.mockImplementation(async (operation: string) => operation === "knowledge-detail" ? {
      ...detail, reference: [
        { title: "原研究", searchCategory: "literature", detailRef: "signed+ref" },
        { title: "不安全地址", url: "javascript:alert(1)" },
      ],
    } : []);
    open();
    expect(await screen.findByRole("link", { name: "原研究" })).toHaveAttribute("href", "/app/search/literature?detail=signed%2Bref");
    expect(screen.queryByRole("link", { name: "不安全地址" })).not.toBeInTheDocument();
  });

  it("retains every knowledge section and labels guide, drug and trial references with their supplied metadata", async () => {
    calls.request.mockImplementation(async operation => operation === "knowledge-detail" ? {
      title: "完整知识卡片", coreConclusion: [{ content: "核心结论原文" }], guide: [{ content: "指南推荐原文" }],
      clinicalPoint: [{ subtitle: "临床人群", item: [{ content: "临床关键点原文" }] }],
      practicalPoint: [{ subtitle: "应用场景", item: [{ content: "实战要点原文" }] }],
      dataSupport: [{ subtitle: "研究数据", item: [{ content: "详细数据原文" }] }],
      reference: [
        { fields: { genericNames: "药品说明书名称", enterpriseName: "生产企业" }, searchCategory: "drugs", detailRef: "drug-ref" },
        { title: "指南原名", fbdate: "2026", zdz: "制定机构", searchCategory: "guidelines", detailRef: "guide-ref" },
        { publicTitle: "试验原名", registerNo: "NCT00000001", author: ["作者甲", "作者乙"], url: "https://example.com/trial" },
      ],
    } : []);
    open();
    for (const text of ["核心结论原文", "指南推荐原文", "临床关键点原文", "实战要点原文", "详细数据原文"]) expect(await screen.findByText(text)).toBeVisible();
    expect(screen.getByRole("link", { name: "药品说明书名称" })).toHaveAttribute("href", "/app/search/drugs?detail=drug-ref");
    expect(screen.getByRole("link", { name: "指南原名" })).toHaveAttribute("href", "/app/search/guidelines?detail=guide-ref");
    expect(screen.getByText("生产企业")).toBeVisible();
    expect(screen.getByText("2026 · 制定机构")).toBeVisible();
    expect(screen.getByText("作者甲、作者乙 · NCT00000001")).toBeVisible();
  });

  it("preserves a failed reply and sends the original root and recipient fields", async () => {
    calls.request.mockImplementation(async (operation: string) => {
      if (operation === "knowledge-detail") return detail;
      if (operation === "comments") return [{ id: "root-1", userId: "u-1", userName: "王医生", content: "请说明人群" }];
      if (operation === "create-comment") throw new Error("Could not post");
      return {};
    });
    open();
    await userEvent.click(await screen.findByRole("button", { name: /^回复$/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "讨论内容" }), "研究纳入成人");
    await userEvent.click(screen.getByRole("button", { name: "发表讨论" }));
    await waitFor(() => expect(calls.error).toHaveBeenCalled());
    expect(calls.request).toHaveBeenCalledWith("create-comment", { evidenceId: "e-1", content: "研究纳入成人", type: 1, rootId: "root-1", toUserId: "u-1", toUserName: "王医生", toCommentId: "root-1" });
    expect(screen.getByRole("textbox", { name: "讨论内容" })).toHaveValue("研究纳入成人");
    expect(screen.queryByRole("button", { name: /^删除$/ })).not.toBeInTheDocument();
  });

  it("keeps single-choice answers exclusive and submits the source question", async () => {
    calls.request.mockImplementation(async (operation: string) => operation === "knowledge-detail" ? {
      ...detail, clinicalPointQuestion: [{ question: "您的临床经验如何？", type: "single choice", options: [{ option_text: "有帮助" }, { option_text: "仍需验证" }] }],
    } : []);
    open();
    await userEvent.click(await screen.findByRole("radio", { name: "有帮助" }));
    await userEvent.click(screen.getByRole("radio", { name: "仍需验证" }));
    expect(screen.getByRole("radio", { name: "有帮助" })).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "提交反馈" }));
    await waitFor(() => expect(calls.request).toHaveBeenCalledWith("point-question", { id: "e-1", question: "您的临床经验如何？", answers: ["仍需验证"] }));
    expect(await screen.findByRole("button", { name: "已参与反馈" })).toBeDisabled();
  });

  it("keeps two single-choice questions independent even when option labels repeat", async () => {
    const options = [{ id: "one", text: "有帮助" }, { id: "two", text: "有帮助" }];
    calls.request.mockImplementation(async operation => operation === "knowledge-detail" ? {
      ...detail, clinicalPointQuestion: { question: "临床反馈", type: "single choice", options },
      practicalPointQuestion: { question: "实战反馈", type: "single choice", options },
    } : []);
    open();
    const clinical = within(await screen.findByRole("group", { name: "临床反馈" })).getAllByRole("radio");
    const practical = within(screen.getByRole("group", { name: "实战反馈" })).getAllByRole("radio");
    await userEvent.click(clinical[0]); await userEvent.click(clinical[1]); await userEvent.click(practical[0]);
    expect(clinical[0]).not.toBeChecked();
    expect(clinical[1]).toBeChecked();
    expect(practical[0]).toBeChecked();
    expect(clinical[0]).not.toHaveAttribute("name", practical[0].getAttribute("name"));
  });

  it("retains multiple selections after failure and guards duplicate submission while pending", async () => {
    let reject: (reason: Error) => void = () => undefined;
    const pending = new Promise((_resolve, onReject) => { reject = onReject; });
    let attempts = 0;
    calls.request.mockImplementation(async operation => {
      if (operation === "knowledge-detail") return { ...detail, clinicalPointQuestion: { question: "需要哪些信息？", options: [{ text: "研究人群" }, { text: "观察时间" }] } };
      if (operation === "point-question") return ++attempts === 1 ? pending : { isSuccess: 1 };
      return [];
    });
    open();
    const group = within(await screen.findByRole("group", { name: "需要哪些信息？" }));
    const submit = group.getByRole("button", { name: "提交反馈" });
    expect(submit).toBeDisabled();
    await userEvent.click(group.getByRole("checkbox", { name: "研究人群" }));
    await userEvent.click(group.getByRole("checkbox", { name: "观察时间" }));
    await userEvent.click(submit); await userEvent.click(submit);
    expect(attempts).toBe(1);
    expect(group.getByRole("checkbox", { name: "研究人群" })).toBeDisabled();
    await act(async () => reject(new Error("Unavailable")));
    expect(group.getByRole("alert")).toHaveTextContent("提交失败，请重试");
    expect(group.getByRole("checkbox", { name: "研究人群" })).toBeChecked();
    expect(group.getByRole("checkbox", { name: "观察时间" })).toBeChecked();
    await userEvent.click(submit);
    expect(await group.findByRole("button", { name: "已参与反馈" })).toBeDisabled();
    expect(calls.request).toHaveBeenLastCalledWith("point-question", { id: "e-1", question: "需要哪些信息？", answers: ["研究人群", "观察时间"] });
  });

  it("shows only supplied counts for a previously completed question and prevents another write", async () => {
    calls.request.mockImplementation(async operation => operation === "knowledge-detail" ? {
      ...detail, clinicalPointQuestion: { question: "既往反馈", isParticipate: 1, type: "single choice", options: [{ text: "有帮助", isSelected: 1, num: 12 }, { text: "不确定", num: 0 }] },
    } : []);
    open();
    const group = within(await screen.findByRole("group", { name: "既往反馈" }));
    expect(group.getByRole("radio", { name: "有帮助 12" })).toBeChecked();
    expect(group.getByText("0")).toBeVisible();
    await userEvent.click(group.getByRole("button", { name: "已参与反馈" }));
    expect(calls.request.mock.calls.some(([operation]) => operation === "point-question")).toBe(false);
  });

  it("requires all five bounded scores and three written review fields", async () => {
    open({ ...card, kind: "academic" });
    await userEvent.click(await screen.findByRole("button", { name: "参与评议" }));
    const dialog = screen.getByRole("dialog", { name: "参与同行评议" });
    await userEvent.click(within(dialog).getByRole("button", { name: "发表评议" }));
    expect(calls.request.mock.calls.some(([op]) => op === "submit-review")).toBe(false);
    for (const input of within(dialog).getAllByRole("spinbutton")) fireEvent.change(input, { target: { value: "4.5" } });
    for (const input of within(dialog).getAllByRole("textbox").slice(0, 3)) fireEvent.change(input, { target: { value: "研究结论有数据支持" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "发表评议" }));
    await waitFor(() => expect(calls.request).toHaveBeenCalledWith("submit-review", expect.objectContaining({ evidenceId: "e-1", totalScore: 4.5, academic: 4.5, text1: "研究结论有数据支持", text4: "" })));
    expect(await screen.findByRole("button", { name: "已参与评议" })).toBeDisabled();
  });

  it("uses the upstream reviewer identity to read the expert profile", async () => {
    calls.request.mockImplementation(async (operation: string) => {
      if (operation === "knowledge-detail") return { ...detail, reviewBy: "李医生", reviewUserId: "9223372036854775001" };
      if (operation === "expert") return { name: "李医生", jobTitle: "主任医师", description: "从事临床研究。" };
      return [];
    });
    open();
    await userEvent.click(await screen.findByRole("button", { name: "审核专家 · 李医生" }));
    expect(await screen.findByText("主任医师")).toBeInTheDocument();
    expect(calls.request).toHaveBeenCalledWith("expert", { id: "9223372036854775001" }, expect.any(AbortSignal));
  });

  it("holds the reaction pending until the refreshed state arrives", async () => {
    let metricReads = 0;
    let release: (value: unknown) => void = () => undefined;
    const updated = new Promise(resolve => { release = resolve; });
    calls.request.mockImplementation(async (operation: string) => {
      if (operation === "knowledge-detail") return detail;
      if (operation === "metrics") return ++metricReads === 1 ? { isLike: 0, likeCount: 3 } : updated;
      if (operation === "comments") return [];
      return {};
    });
    open();
    const button = await screen.findByRole("button", { name: "赞同 3" });
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(button);
    expect(calls.request.mock.calls.filter(([operation]) => operation === "reaction")).toHaveLength(1);
    await act(async () => release({ isLike: 1, likeCount: 4 }));
    expect(await screen.findByRole("button", { name: "已赞 4" })).not.toHaveAttribute("aria-disabled");
  });

  it("offers EviMed reauthentication when interactions expire after the document loaded", async () => {
    calls.request.mockImplementation(async (operation: string) => {
      if (operation === "knowledge-detail") return detail;
      throw new WebApiError("expired", { status: 401, code: "evimed_search_credential_expired" });
    });
    open();
    expect(await screen.findByText("保留真实研究结论")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "重新登录" })).toHaveAttribute("href", "/login?reauth=evimed&next=%2F");
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("formats the review date in Beijing time and renders the guide vote only once", async () => {
    const reviewTime = "2026-09-18T20:17:12.000+00:00";
    calls.request.mockImplementation(async (operation: string) => operation === "knowledge-detail" ? {
      ...detail, reviewTime, guide: [{ content: "指南推荐内容" }], guideQuestion: { question: "您支持这项推荐吗？", support: 3, oppose: 1 },
    } : []);
    open();
    const date = await screen.findByText("审核于 2026-09-19");
    expect(date).toHaveAttribute("datetime", reviewTime);
    expect(screen.getByRole("dialog", { name: "证据卡片" })).toHaveClass("!max-w-read");
    expect(screen.getAllByText("您支持这项推荐吗？")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "提交反馈" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "支持 3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "反对 1" })).toBeInTheDocument();
  });

  it("builds the compact contents menu from present sections and jumps to the heading", async () => {
    open();
    const heading = await screen.findByRole("heading", { name: "临床关键点" });
    const scroll = vi.fn(); heading.scrollIntoView = scroll;
    await userEvent.click(screen.getByRole("button", { name: "目录" }));
    const item = await screen.findByRole("menuitemradio", { name: "临床关键点" });
    expect(screen.queryByRole("menuitemradio", { name: "详细数据支持" })).not.toBeInTheDocument();
    await userEvent.click(item);
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
  });
});

describe("evidence content normalization", () => {
  it("preserves structured prose and nested chart data without printing objects", () => {
    expect(evidenceBody(detail.clinicalPoint)).toBe("### 适用人群\n\n研究纳入成人。");
    expect(evidenceQuestion({ question: '{"question":"支持推荐吗？","support":3}', isParticipate: 1 })).toMatchObject({ question: "支持推荐吗？", support: 3, isParticipate: 1 });
    expect(evidenceCharts([{ item: [{ echarts_option: '{"series":[{"type":"bar","data":[3]}]}' }] }])).toHaveLength(1);
  });
});


describe("addressed evidence comment drafts", () => {
  const NativeRequest = globalThis.Request;
  beforeAll(() => {
    globalThis.Request = class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) { super(input, init ? { ...init, signal: undefined } : init); }
    };
  });
  afterAll(() => { globalThis.Request = NativeRequest; });

  function AddressedReader() {
    const [params, setParams] = useSearchParams();
    const id = params.get("cardId"), kind = params.get("cardType") === "academic" ? "academic" : "knowledge";
    return <><UnsavedRouteGuard />{id ? <EvidenceZoneCardReader card={{ ...card, id, kind }} onClose={() => setParams(previous => { const next = new URLSearchParams(previous); next.delete("cardId"); next.delete("cardType"); return next; }, { replace: true })} /> : <h1>专区证据列表</h1>}</>;
  }
  function addressed() {
    const router = createMemoryRouter([{ path: "/app/evidence-zone", element: <AddressedReader /> }], {
      initialEntries: ["/app/evidence-zone?zone=z", "/app/evidence-zone?zone=z&cardId=e-1&cardType=knowledge", "/app/evidence-zone?zone=z&cardId=e-2&cardType=academic"], initialIndex: 1,
    });
    render(<RouterProvider router={router} />);
    return router;
  }

  it("preserves the exact draft and its focus when browser Back or Forward is cancelled", async () => {
    const router = addressed();
    const input = await screen.findByRole("textbox", { name: "讨论内容" });
    fireEvent.change(input, { target: { value: "尚未发表的研究讨论" } });
    await act(() => router.navigate("/app/evidence-zone?zone=z&cardId=e-1&cardType=knowledge&q=heart", { replace: true }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    for (const direction of [-1, 1]) {
      input.focus();
      await act(() => router.navigate(direction));
      expect(screen.getByRole("alertdialog", { name: "离开并放弃未保存的修改？" })).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "取消" }));
      expect(router.state.location.search).toContain("cardId=e-1");
      expect(input).toHaveValue("尚未发表的研究讨论");
      expect(input).toHaveFocus();
    }
    await act(() => router.navigate(-1));
    await userEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(await screen.findByRole("heading", { name: "专区证据列表" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("guards a card-type change and clears only the explicitly discarded draft", async () => {
    const router = addressed();
    const input = await screen.findByRole("textbox", { name: "讨论内容" });
    fireEvent.change(input, { target: { value: "Knowledge-card draft" } });
    await act(() => router.navigate("/app/evidence-zone?zone=z&cardId=e-1&cardType=academic"));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(await screen.findByRole("dialog", { name: "学术证据" })).toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "讨论内容" })).toHaveValue("");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("keeps dirty Escape to one local confirmation and does not ask again when closing its URL", async () => {
    const router = addressed();
    const input = await screen.findByRole("textbox", { name: "讨论内容" });
    input.focus(); fireEvent.change(input, { target: { value: "Unsaved comment" } });
    await userEvent.keyboard("{Escape}");
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(await screen.findByRole("heading", { name: "专区证据列表" })).toBeInTheDocument();
    expect(router.state.location.search).toBe("?zone=z");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
