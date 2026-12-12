import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import type { SupplierEvidenceDetail } from "@/lib/supplierEvidenceClient";
import { SupplierEvidenceCardPage } from "./SupplierEvidenceCardPage";

const client = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/supplierEvidenceClient", async original => ({ ...await original<typeof import("@/lib/supplierEvidenceClient")>(), fetchSupplierEvidenceCard: client.read }));

function detail(id = "9007199254740993"): SupplierEvidenceDetail {
  return {
    zone: { id: "zone-1", slug: "type-2-diabetes", title: "2 型糖尿病" },
    card: {
      id, provider: "source-evidence", version: "1", title: `药物治疗证据 ${id}`, conclusion: "研究观察了治疗结局。",
      updatedAt: "2026-11-18T04:30:00.000Z", status: "current", certainty: null,
      producer: { name: "EviMed 证据库", kind: "platform" }, sourceCount: 1,
      detail: { kind: "inline", href: `/app/frontier/zones/zone-1/source-cards/${id}` },
    },
    sections: [{ key: "population", title: "研究人群", paragraphs: [{ text: "纳入成年 2 型糖尿病患者。", url: "https://example.org/study" }] }],
    sources: [{ url: "https://example.org/study", label: "研究原文" }], matchedTerms: ["2型糖尿病"],
  };
}
function mount(id = "9007199254740993") {
  return render(<MemoryRouter initialEntries={[`/app/frontier/zones/zone-1/source-cards/${id}`]}>
    <Link to="/app/frontier/zones/zone-1/source-cards/9007199254740995">下一张卡片</Link>
    <Routes><Route path="/app/frontier/zones/:zoneId/source-cards/:cardId" element={<SupplierEvidenceCardPage />} /></Routes>
  </MemoryRouter>);
}
beforeEach(() => { vi.resetAllMocks(); client.read.mockResolvedValue(detail()); });
afterEach(cleanup);

it("reads the exact card id and shows source text with the canonical zone backlink", async () => {
  const { container } = mount();
  expect(await screen.findByRole("heading", { level: 1, name: "药物治疗证据 9007199254740993" })).toBeInTheDocument();
  expect(client.read).toHaveBeenCalledWith("zone-1", "9007199254740993", expect.any(AbortSignal));
  expect(screen.getByRole("link", { name: "2 型糖尿病" })).toHaveAttribute("href", "/app/frontier/zones/type-2-diabetes");
  expect(screen.getByRole("heading", { name: "核心结论" })).toBeInTheDocument();
  expect(screen.getByText("纳入成年 2 型糖尿病患者。")).toBeInTheDocument();
  expect(container.querySelector("time")).toHaveAttribute("datetime", "2026-11-18T04:30:00.000Z");
  expect(container.querySelector("time")).toHaveTextContent("12:30");
  expect(screen.getByRole("link", { name: "1. 研究原文" })).toHaveAttribute("rel", "noopener noreferrer");
  expect(screen.queryByText(/GRADE|高质量|高确定性|演示/)).toBeNull();
  expect(screen.queryByRole("button", { name: /评论|审核|删除|编辑/ })).toBeNull();
});

it("keeps untrusted text literal and offers only credential-free HTTP source links", async () => {
  const value = detail();
  value.sections = [{ key: "source", title: "原始内容", paragraphs: [
    { text: '<script>alert("unsafe")</script>', url: "javascript:alert(1)" },
    { text: "不可信来源", url: "https://fixture-user:test-only-password@example.org/" },
    { text: "普通来源", url: "http://example.org/paper" },
  ] }];
  value.sources.push({ url: "data:text/html,unsafe", label: "不能打开" }, { url: "https://fixture-user:test-only-password@example.org/", label: "不能泄露" });
  client.read.mockResolvedValue(value);
  const { container } = mount();
  await screen.findByText('<script>alert("unsafe")</script>');
  expect(container.querySelector("script, iframe")).toBeNull();
  expect(screen.getByRole("article", { name: "证据卡片正文" }).querySelector("img")).toBeNull();
  expect(container.querySelector("img")).toBeNull();
  expect(screen.queryByRole("link", { name: /不能打开|不能泄露/ })).toBeNull();
  expect(screen.getByRole("link", { name: "查看相关来源" })).toHaveAttribute("href", "http://example.org/paper");
});

it("retains the available conclusion but discloses an unavailable body and does not invent a source timezone", async () => {
  const value = detail();
  value.contentAvailable = false;
  value.card.updatedAt = "2026-11-18T12:30:00";
  value.sections = [{ key: "coreConclusion", title: "核心结论", paragraphs: [{ text: value.card.conclusion, url: null }] }];
  client.read.mockResolvedValue(value);
  const { container } = mount();
  expect(await screen.findByRole("note")).toHaveTextContent("证据正文暂不可用");
  expect(screen.getAllByText("研究观察了治疗结局。")).toHaveLength(1);
  expect(screen.getAllByRole("heading", { name: "核心结论" })).toHaveLength(1);
  expect(container.querySelector("time")).toHaveTextContent("更新于 2026-11-18 12:30:00");
  expect(container.querySelector("time")).toHaveAttribute("datetime", "2026-11-18T12:30:00");
});

it("shows the supplied membership reason and related terms without claiming independent verification", async () => {
  const value = detail();
  value.matchReason = "该卡片主要讨论 2 型糖尿病患者的药物治疗，与本专区主题相关。";
  value.matchedTerms = ["2型糖尿病", "药物治疗"];
  client.read.mockResolvedValue(value);
  mount();
  expect(await screen.findByRole("heading", { name: "匹配依据" })).toBeInTheDocument();
  expect(screen.getByText(value.matchReason)).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "关联主题" })).toHaveTextContent("2型糖尿病药物治疗");
  expect(screen.queryByText(/独立验证|已核实|高质量|高确定性/)).toBeNull();
});

it("uses all structured conclusion paragraphs and their source links in one conclusion section", async () => {
  const value = detail();
  value.card.conclusion = "结论一。 结论二。";
  value.sections.unshift({ key: "coreConclusion", title: "核心结论", paragraphs: [
    { text: "结论一。", url: "https://example.org/first" },
    { text: "结论二。", url: "https://example.org/second" },
  ] });
  client.read.mockResolvedValue(value);
  mount();
  const conclusion = await screen.findByRole("region", { name: "核心结论" });
  expect(screen.getAllByRole("heading", { name: "核心结论" })).toHaveLength(1);
  expect(within(conclusion).getByText("结论一。")).toBeInTheDocument();
  expect(within(conclusion).getByText("结论二。")).toBeInTheDocument();
  expect(within(conclusion).getAllByRole("link", { name: "查看相关来源" }).map(link => link.getAttribute("href")))
    .toEqual(["https://example.org/first", "https://example.org/second"]);
  expect(screen.queryByText(value.card.conclusion)).toBeNull();
  expect(screen.getByRole("heading", { name: "研究人群" })).toBeInTheDocument();
});

it("shows a delayed reading placeholder without treating pending content as empty", async () => {
  let resolve!: (value: SupplierEvidenceDetail) => void;
  client.read.mockReturnValue(new Promise<SupplierEvidenceDetail>(done => { resolve = done; }));
  mount();
  expect(screen.queryByRole("status", { name: "正在读取证据卡片" })).toBeNull();
  expect(await screen.findByRole("status", { name: "正在读取证据卡片" })).toBeInTheDocument();
  await act(async () => resolve(detail()));
  expect(await screen.findByRole("article", { name: "证据卡片正文" })).toBeInTheDocument();
  expect(screen.queryByRole("status")).toBeNull();
});

it("can retry a failed read and keeps the return path available", async () => {
  client.read.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(detail());
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent("证据卡片加载失败");
  expect(screen.getByRole("link", { name: "返回专区" })).toHaveAttribute("href", "/app/frontier/zones/zone-1");
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("article", { name: "证据卡片正文" })).toBeInTheDocument();
});

it("handles a no-longer-public or unmatched card as unavailable without offering writes or retries", async () => {
  client.read.mockRejectedValue(new WebApiError("missing", { status: 404 }));
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent("这张证据卡片当前不可查看");
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  expect(screen.queryByRole("article")).toBeNull();
});

it("aborts the previous identity and never lets a late card replace the next card", async () => {
  let resolvePrevious!: (value: SupplierEvidenceDetail) => void;
  client.read.mockReturnValueOnce(new Promise<SupplierEvidenceDetail>(done => { resolvePrevious = done; })).mockResolvedValueOnce(detail("9007199254740995"));
  mount();
  const firstSignal = client.read.mock.calls[0][2] as AbortSignal;
  await userEvent.click(screen.getByRole("link", { name: "下一张卡片" }));
  expect(await screen.findByRole("heading", { level: 1, name: "药物治疗证据 9007199254740995" })).toBeInTheDocument();
  expect(firstSignal.aborted).toBe(true);
  expect(client.read).toHaveBeenLastCalledWith("zone-1", "9007199254740995", expect.any(AbortSignal));
  await act(async () => resolvePrevious(detail()));
  expect(screen.queryByRole("heading", { name: "药物治疗证据 9007199254740993" })).toBeNull();
});
