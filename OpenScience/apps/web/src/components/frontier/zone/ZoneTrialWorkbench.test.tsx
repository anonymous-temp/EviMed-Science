import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ZoneTrialRecord, ZoneTrialWorkspace } from "@/lib/evidenceZoneWorkspaceClient";
import { WEB_SESSION_ENDED_EVENT } from "@/lib/sessionLifecycle";
import { ZoneTrialWorkbench } from "./ZoneTrialWorkbench";

const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/productClient", () => ({ productRequest: api.request }));
const queriedAt = "2026-11-18T12:00:00Z";
const record = (over: Partial<ZoneTrialRecord> = {}): ZoneTrialRecord => ({
  id: "NCT03548935", title: "A registered study", url: "https://clinicaltrials.gov/study/NCT03548935",
  phase: "PHASE3", status: "COMPLETED", studyType: "INTERVENTIONAL", conditions: ["Obesity"], interventions: ["Semaglutide"],
  enrollment: null, population: null, outcomes: null, arms: null, lastUpdated: null, resultsAvailable: null,
  source: { id: "ctgov:NCT03548935", url: "https://clinicaltrials.gov/study/NCT03548935", retrievedAt: queriedAt, recordHash: null }, ...over,
});
const result = (over: Partial<ZoneTrialWorkspace> = {}): ZoneTrialWorkspace => ({
  status: "ready", query: "semaglutide obesity", queriedAt, registry: "clinicaltrials.gov", totalMatches: 23, truncated: true,
  records: [record()], phaseCounts: [{ label: "PHASE3", count: 1 }], statusCounts: [{ label: "COMPLETED", count: 1 }],
  limitations: ["Only the returned records enter the counts."], ...over,
});
const input = () => screen.getByRole("textbox", { name: "英文检索词或 NCT 注册号" });
async function submit(query = "semaglutide obesity") {
  fireEvent.change(input(), { target: { value: query } });
  await userEvent.click(screen.getByRole("button", { name: "检索注册研究" }));
}
const needsQuery = result({ status: "needs-query", query: null, records: [] });
const empty = result({ status: "empty", records: [], phaseCounts: [], statusCounts: [], totalMatches: 0, truncated: false });
beforeEach(() => { api.request.mockReset().mockResolvedValueOnce(empty).mockResolvedValue(result()); });
afterEach(cleanup);

it("checks registry data by current title on entry and forwards a refinement separately", async () => {
  render(<ZoneTrialWorkbench zoneId="zone/a" zoneTitle="肥胖药物治疗" mode="pipeline" />);
  await screen.findByText(/没有找到符合本次检索条件的注册研究/);
  expect(api.request).toHaveBeenCalledWith("/frontier/zones/zone%2Fa/workspace?function=pipeline&q=", "GET", undefined, { signal: expect.any(AbortSignal) });
  expect(screen.getByText(/按“肥胖药物治疗”查询/)).toBeInTheDocument();
  expect(input()).toHaveValue("");
  expect(screen.getByRole("button", { name: "检索注册研究" })).toBeDisabled();
  fireEvent.change(input(), { target: { value: "NCT03548935" } });
  expect(api.request).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "检索注册研究" }));
  expect(api.request).toHaveBeenCalledWith("/frontier/zones/zone%2Fa/workspace?function=pipeline&q=NCT03548935", "GET", undefined, { signal: expect.any(AbortSignal) });
  expect(await screen.findByRole("link", { name: "NCT03548935" })).toHaveAttribute("href", "https://clinicaltrials.gov/study/NCT03548935");
  expect(screen.getByText(/最多检索 30 条结果、读取 12 条详情/)).toBeInTheDocument();
  expect(screen.getByText(/分期与状态统计只包含下方成功读取的详情/)).toBeInTheDocument();
});

it("keeps refinements unavailable when the title has no complete registry terms", async () => {
  api.request.mockReset().mockResolvedValue(needsQuery);
  render(<ZoneTrialWorkbench zoneId="zone" mode="pipeline" />);
  expect(await screen.findByText("该专区暂无可用的登记库检索词")).toBeInTheDocument();
  expect(input()).toBeDisabled();
  expect(screen.getByRole("button", { name: "检索注册研究" })).toBeDisabled();
  expect(api.request).toHaveBeenCalledTimes(1);
});

it("shows initial registry results and filters phase and status without a second request", async () => {
  api.request.mockReset().mockResolvedValue(result({ records: [record(), record({ id: "NCT00000002", title: "Missing phase study", phase: null, status: "RECRUITING" })],
    phaseCounts: [{ label: "PHASE3", count: 1 }, { label: "未明确", count: 1 }], statusCounts: [{ label: "COMPLETED", count: 1 }, { label: "RECRUITING", count: 1 }] }));
  render(<ZoneTrialWorkbench zoneId="zone" mode="pipeline" />);
  await screen.findByRole("list", { name: "临床试验管线记录" });
  await userEvent.click(within(screen.getByRole("group", { name: "研究分期" })).getByRole("button", { name: "未明确 1" }));
  expect(screen.getByText("Missing phase study")).toBeInTheDocument();
  expect(screen.queryByText("A registered study")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  expect(screen.getByText("A registered study")).toBeInTheDocument();
  await userEvent.click(within(screen.getByRole("group", { name: "研究状态" })).getByRole("button", { name: "已完成 1" }));
  expect(screen.queryByText("Missing phase study")).not.toBeInTheDocument();
  expect(api.request).toHaveBeenCalledTimes(1);
});

it("keeps all comparison fields and explicitly represents absent data without inventing results", async () => {
  render(<ZoneTrialWorkbench zoneId="zone" mode="comparison" />);
  await submit();
  const list = within(await screen.findByRole("list", { name: "注册研究对照记录" }));
  expect([...list.getByRole("listitem").querySelectorAll("dt")].map(field => field.textContent)).toEqual(["研究设计", "研究人群", "干预与对照", "研究结局", "结果报告", "来源与时间"]);
  expect(list.getByText("入组：未报告 · 未报告")).toBeInTheDocument();
  expect(list.getByText("组别与对照：未报告")).toBeInTheDocument();
  expect(list.getByText("结果状态未报告")).toBeInTheDocument();
  expect(list.queryByText(/0 人/)).not.toBeInTheDocument();
  expect(screen.getByText(/此处不作疗效排序/)).toBeInTheDocument();
  expect(api.request.mock.calls[0]?.[0]).toContain("function=comparison");
});

it("renders supplied population, arms and endpoints without converting registered endpoints into results", async () => {
  api.request.mockResolvedValue(result({ records: [record({ enrollment: { count: 0, type: "ACTUAL" }, resultsAvailable: false,
    population: { sex: "ALL", minimumAge: "18 Years", maximumAge: null, eligibilityCriteria: "Adults with the study condition" },
    arms: [{ label: "Placebo", type: "PLACEBO_COMPARATOR", interventions: ["Placebo"], description: "Matched control" }],
    outcomes: [{ role: "primary", measure: "Body weight change", timeFrame: "Week 68", description: "Registered endpoint" }] })] }));
  render(<ZoneTrialWorkbench zoneId="zone" mode="comparison" />);
  await submit();
  const list = within(await screen.findByRole("list", { name: "注册研究对照记录" }));
  expect(list.getByText("入组：0 人 · 实际入组")).toBeInTheDocument();
  expect(list.getByText("安慰剂对照")).toBeInTheDocument();
  expect(list.getByText("Body weight change")).toBeInTheDocument();
  expect(list.getByText("尚未报告结果")).toBeInTheDocument();
  expect(list.getByText(/缺少结果不等于无效或零事件/)).toBeInTheDocument();
});

it("retains previous results on an unavailable query and retries the submitted query rather than a new draft", async () => {
  api.request.mockResolvedValueOnce(result()).mockResolvedValueOnce(result({ status: "unavailable", query: "new query", records: [], limitations: ["Registry request timed out."] })).mockResolvedValueOnce(result({ query: "new query", records: [record({ title: "Recovered study" })] }));
  render(<ZoneTrialWorkbench zoneId="zone" mode="pipeline" />);
  await submit(); await screen.findByText("A registered study");
  await submit("new query");
  expect(await screen.findByText(/已保留上次检索结果/)).toBeInTheDocument();
  expect(screen.getByText("A registered study")).toBeInTheDocument();
  fireEvent.change(input(), { target: { value: "unsent draft" } });
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("Recovered study")).toBeInTheDocument();
  expect(api.request.mock.calls.at(-1)?.[0]).toContain("q=new+query");
});

it("distinguishes a completed empty search from a transport failure", async () => {
  api.request.mockReset().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(empty);
  render(<ZoneTrialWorkbench zoneId="zone" mode="pipeline" />);
  expect(await screen.findByRole("button", { name: "重试" })).toBeInTheDocument();
  expect(screen.queryByText(/没有找到符合本次检索条件/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText(/没有找到符合本次检索条件的注册研究/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
});

it("aborts a previous zone read and starts automatic discovery for the new zone", async () => {
  let resolve!: (value: ZoneTrialWorkspace) => void;
  api.request.mockReturnValueOnce(new Promise<ZoneTrialWorkspace>(done => { resolve = done; }));
  const view = render(<ZoneTrialWorkbench zoneId="old-zone" mode="pipeline" />);
  await submit();
  const signal = api.request.mock.calls[1]?.[3]?.signal as AbortSignal;
  api.request.mockResolvedValueOnce(needsQuery);
  view.rerender(<ZoneTrialWorkbench zoneId="new-zone" mode="comparison" />);
  expect(signal.aborted).toBe(true);
  await act(async () => { resolve(result()); });
  expect(screen.queryByText("A registered study")).not.toBeInTheDocument();
  expect(input()).toHaveValue("");
  expect(api.request).toHaveBeenCalledTimes(3);
});

it("clears retained results and queries across an account boundary", async () => {
  render(<ZoneTrialWorkbench zoneId="zone" mode="pipeline" />);
  await submit(); await screen.findByText("A registered study");
  api.request.mockResolvedValueOnce(needsQuery);
  act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
  await waitFor(() => expect(screen.queryByText("A registered study")).not.toBeInTheDocument());
  expect(input()).toHaveValue("");
  expect(api.request).toHaveBeenCalledTimes(3);
});

it.each([
  { records: [{}] },
  { phaseCounts: [{ label: "PHASE3", count: -1 }] },
  { records: [record({ url: "javascript:alert(1)" })] },
])("rejects malformed registry data or unsafe links without presenting them as facts: %j", async malformed => {
  api.request.mockResolvedValue(result(malformed as Partial<ZoneTrialWorkspace>));
  render(<ZoneTrialWorkbench zoneId="zone" mode="pipeline" />);
  await submit();
  expect(await screen.findByRole("button", { name: "重试" })).toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "临床试验管线记录" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "NCT03548935" })).not.toBeInTheDocument();
});

it("supports combined phase and status filtering, layer chips, and compact pipeline table view", async () => {
  api.request.mockReset().mockResolvedValue(result({
    records: [
      record({ id: "NCT03548935", title: "Phase 3 completed trial", phase: "PHASE3", status: "COMPLETED", enrollment: { count: 1961, type: "ACTUAL" }, resultsAvailable: true, leadSponsor: "Novo Nordisk" }),
      record({ id: "NCT00000002", title: "Phase 3 recruiting trial", phase: "PHASE3", status: "RECRUITING", enrollment: { count: 420, type: "ESTIMATED" }, resultsAvailable: false, leadSponsor: "Eli Lilly" }),
      record({ id: "NCT00000003", title: "Phase 2 recruiting trial", phase: "PHASE2", status: "RECRUITING", enrollment: null, resultsAvailable: null, leadSponsor: "Eli Lilly" }),
    ],
    phaseCounts: [{ label: "PHASE3", count: 2 }, { label: "PHASE2", count: 1 }],
    statusCounts: [{ label: "COMPLETED", count: 1 }, { label: "RECRUITING", count: 2 }],
  }));
  render(<ZoneTrialWorkbench zoneId="zone" zoneTitle="GLP-1 肥胖管线" mode="pipeline" />);
  await screen.findByRole("list", { name: "临床试验管线记录" });

  await userEvent.click(within(screen.getByRole("group", { name: "研究分期" })).getByRole("button", { name: "III 期 2" }));
  await userEvent.click(within(screen.getByRole("group", { name: "研究状态" })).getByRole("button", { name: "招募中 2" }));
  expect(screen.getByText("Phase 3 recruiting trial")).toBeInTheDocument();
  expect(screen.queryByText("Phase 3 completed trial")).not.toBeInTheDocument();
  expect(screen.queryByText("Phase 2 recruiting trial")).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  expect(screen.getByText("Phase 3 completed trial")).toBeInTheDocument();

  await userEvent.click(within(screen.getByRole("group", { name: "管线视图切换" })).getByRole("button", { name: "紧凑管线表" }));
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(screen.getByText("1,961 人 · 实际入组")).toBeInTheDocument();
  expect(screen.getByText("已报告结果")).toBeInTheDocument();
});
