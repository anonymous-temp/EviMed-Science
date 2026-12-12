import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invalidateEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { frontierItem } from "@/components/frontier/__fixtures__/frontierItems";
import { zone } from "./__fixtures__/zones";
import { ZoneCongressWorkbench } from "./ZoneCongressWorkbench";

const api = vi.hoisted(() => ({
  reports: vi.fn(), source: vi.fn(), calendar: [] as Array<{
    id: string; name_zh: string; name_en: string; start: string; end: string; specialty: string;
    source_url: string; keywords_zh: string[]; keywords_en: string[];
  }>,
}));
vi.mock("@evimed/domain", async original => ({ ...await original<typeof import("@evimed/domain")>(), FRONTIER_CONGRESSES: api.calendar }));
vi.mock("@/lib/evidenceTopicClient", async original => ({ ...await original<typeof import("@/lib/evidenceTopicClient")>(), fetchZoneItems: api.reports }));
vi.mock("./ZoneSourceWorkbench", () => ({ ZoneSourceWorkbench: (props: unknown) => { api.source(props); return <div>Conference source controls</div>; } }));
const early = {
  id: "early/id", name_zh: "Early GLP-1 obesity congress", name_en: "Early GLP-1 obesity congress", start: "2026-11-01",
  end: "2026-11-05", specialty: "endocrinology", source_url: "https://example.org/early", keywords_zh: [], keywords_en: [],
};
const late = { ...early, id: "late", name_zh: "Later GLP-1 obesity congress", name_en: "Later GLP-1 obesity congress", start: "2026-11-18", end: "2026-11-20" };
const other = { ...early, id: "other", name_zh: "Other obesity congress", name_en: "Other obesity congress" };
const topic = zone({ id: "topic", title: "GLP-1 obesity", keywords: ["GLP-1", "obesity"] });
const from = { to: "/app/frontier/zones/topic?tab=functions&function=congress", label: "Current topic" };
const page = { items: [], total: 0, roleCounts: {}, nextCursor: null };
const listName = "本专区会议日历";
function mount(current = topic) { return render(<MemoryRouter><ZoneCongressWorkbench zone={current} from={from} /></MemoryRouter>); }
beforeEach(() => {
  invalidateEvidenceZoneData("native-zones");
  vi.clearAllMocks();
  api.reports.mockResolvedValue(page);
  api.calendar.splice(0, api.calendar.length, late, early, other);
});
afterEach(cleanup);

it("shows meetings covering the topic and keeps meeting-specific destinations", async () => {
  mount();
  const list = within(await screen.findByRole("list", { name: listName }));
  expect(list.getAllByRole("link", { name: /congress$/ }).map(link => link.getAttribute("href"))).toEqual(["/app/frontier/congress/early%2Fid", "/app/frontier/congress/late"]);
  expect(list.getAllByRole("link", { name: "会议来源" })[0]).toHaveAttribute("href", early.source_url);
  expect(screen.queryByText(other.name_zh)).not.toBeInTheDocument();
  expect(api.reports).toHaveBeenCalledWith("topic", { role: "conference", window: "all", signal: expect.any(AbortSignal) });
  expect(api.source).toHaveBeenCalledWith(expect.objectContaining({
    zoneId: "topic", role: "conference", from, active: true, defaultPage: expect.objectContaining({ data: page }),
  }));
});

it("adds an exact calendar edition when the zone has a dated report naming the meeting", async () => {
  api.calendar.splice(0, api.calendar.length,
    { ...other, keywords_en: ["Endocrinology Congress"] },
    { ...other, id: "other-2027", name_zh: "Next year's other congress", keywords_en: ["Endocrinology Congress"], start: "2027-11-01", end: "2027-11-05" });
  api.reports.mockResolvedValue({
    ...page, items: [frontierItem({ title: "GLP-1 results at Endocrinology Congress 2026", publishedAt: "2026-11-02T10:00:00Z" })],
  });
  mount();
  const list = within(await screen.findByRole("list", { name: listName }));
  expect(list.getByRole("link", { name: other.name_zh })).toBeInTheDocument();
  expect(list.queryByRole("link", { name: /Next year/ })).not.toBeInTheDocument();
});

it("applies inclusive date overlap on submit and restores matching meetings when cleared", async () => {
  mount(); await screen.findByRole("list", { name: listName });
  fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-11-04" } });
  fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-11-07" } });
  expect(screen.getByText(late.name_zh)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "筛选会议" }));
  expect(screen.getByText(early.name_zh)).toBeInTheDocument();
  expect(screen.queryByText(late.name_zh)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "清除日期" }));
  expect(screen.getByText(late.name_zh)).toBeInTheDocument();
  expect(api.reports).toHaveBeenCalledTimes(1);
});

it("keeps the current results when an invalid date range is entered", async () => {
  mount(); await screen.findByRole("list", { name: listName });
  fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-11-20" } });
  fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-11-01" } });
  expect(screen.getByRole("button", { name: "筛选会议" })).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("结束日期不能早于开始日期");
  expect(screen.getByText(early.name_zh)).toBeInTheDocument();
});

it("expands only matching meetings in the bounded preview", async () => {
  api.calendar.splice(0, api.calendar.length, ...Array.from({ length: 8 }, (_, index) => ({ ...early, id: `meeting-${index}`, name_zh: `GLP-1 obesity meeting ${index}` })), other);
  mount();
  const list = within(await screen.findByRole("list", { name: listName }));
  expect(list.getAllByRole("link", { name: /GLP-1 obesity meeting/ })).toHaveLength(6);
  await userEvent.click(screen.getByRole("button", { name: /2 场会议/ }));
  expect(list.getAllByRole("link", { name: /GLP-1 obesity meeting/ })).toHaveLength(8);
  expect(api.reports).toHaveBeenCalledTimes(1);
});

it("keeps an unrelated topic empty after retry without replacing it with the global calendar", async () => {
  api.reports.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(page);
  mount(zone({ id: "ecg", title: "AI 心电图", keywords: ["AI", "心电图"] }));
  expect(screen.getByText("Conference source controls")).toBeInTheDocument();
  await userEvent.click(await screen.findByRole("button", { name: /重试/ }));
  expect(await screen.findByText("本专区暂无关联会议")).toBeInTheDocument();
  expect(screen.queryByRole("list", { name: listName })).not.toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "全站会议日历" })).not.toBeInTheDocument();
  expect(api.reports).toHaveBeenCalledTimes(2);
  expect(api.reports).toHaveBeenLastCalledWith("ecg", { role: "conference", window: "all", signal: expect.any(AbortSignal) });
});
