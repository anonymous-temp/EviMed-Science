import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZoneCoreNavigation, ZoneCoreWorkspace } from "./ZoneCoreWorkspace";
import { zone } from "./__fixtures__/zones";
import { fetchZoneProductWorkspace, fetchZoneTrialWorkspace } from "@/lib/evidenceZoneWorkspaceClient";
import { invalidateEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";

type PanelProps = { zoneId: string; active: boolean };
vi.mock("./ZoneTrialWorkbench", () => ({ ZoneTrialWorkbench: ({ zoneId, mode, active }: PanelProps & { mode: string }) => active ? <div>Registry {zoneId} {mode}</div> : null }));
vi.mock("@/components/evidence-zone/ZonePackageWorkbench", () => ({ ZonePackageWorkbench: ({ active }: PanelProps) => active ? <div>Package selection and versions</div> : null }));
vi.mock("./ZoneCongressWorkbench", () => ({ ZoneCongressWorkbench: ({ active }: { active: boolean }) => active ? <div>Related conferences</div> : null }));
vi.mock("./ZoneSourceWorkbench", () => ({ ZoneSourceWorkbench: ({ role }: { role: string }) => <div>Sources {role ?? "all"}</div> }));
vi.mock("./ZoneCatalogWorkbench", () => ({ ZoneCatalogWorkbench: ({ zoneId, active }: PanelProps) => active ? <div>Catalog {zoneId}</div> : null }));
vi.mock("./ZoneAccessWorkbench", () => ({ ZoneAccessWorkbench: ({ zoneId, active }: PanelProps) => active ? <div>Access {zoneId}</div> : null }));
vi.mock("./ZonePolicyWorkbench", () => ({ ZonePolicyWorkbench: ({ zoneId, active }: PanelProps) => active ? <div>Policy {zoneId}</div> : null }));
vi.mock("@/lib/evidenceZoneWorkspaceClient", () => ({ fetchZoneTrialWorkspace: vi.fn(), fetchZoneProductWorkspace: vi.fn() }));
beforeEach(() => {
  vi.mocked(fetchZoneProductWorkspace).mockResolvedValue({
    profiles: [], coverage: { itemsReviewed: 0, unassigned: 0, truncated: false, supplementalTruncated: false },
  });
  vi.mocked(fetchZoneTrialWorkspace).mockResolvedValue({
    status: "empty", registry: "clinicaltrials.gov", query: null, queriedAt: "2026-11-20T00:00:00Z",
    totalMatches: 0, truncated: false, records: [], phaseCounts: [], statusCounts: [], limitations: [],
  });
});
afterEach(() => { cleanup(); invalidateEvidenceZoneData("native-zones"); vi.clearAllMocks(); });
const path = "/app/frontier/zones/s/glp1-obesity";
const panorama = `${path}?tab=functions`;
const entry = zone({ type: "drug-indication", counts: { week: 0, month: 0, all: 0 }, cards: 0, latest: null });
const destinations = [
  ["pipeline", "管线总览"], ["product", "产品 360°"], ["directory", "医保目录调整"], ["comparison", "竞品分析"],
  ["access", "医保准入分析"], ["package", "证据包"], ["congress", "学术会议动态"], ["policy", "政策情报站"],
] as const;

function mount(feature: string | null = "pipeline", currentZone = entry, withHistoryControls = false) {
  function TestRoute() {
    const location = useLocation();
    const navigate = useNavigate();
    return <>
      <output data-testid="zone-location">{location.pathname}{location.search}</output>
      {withHistoryControls && <>
        <button onClick={() => void navigate(-1)}>Browser Back</button>
        <button onClick={() => void navigate(1)}>Browser Forward</button>
      </>}
      {!location.search && <ZoneCoreNavigation path={path} zone={currentZone} />}
      <ZoneCoreWorkspace zone={currentZone} path={path} from={{ to: path, label: currentZone.title }}
        active={Boolean(location.search)} />
    </>;
  }
  const url = feature === null ? path : feature ? `${panorama}&function=${feature}` : panorama;
  render(<MemoryRouter initialEntries={[url]}><TestRoute /></MemoryRouter>);
}
describe("zone core workspace", () => {
  it.each([null, "", "retired-module"])("shows the current zone with the eight ordered keyboard-accessible links at entry %s", async feature => {
    const currentZone = zone({ title: "自定义疾病专区", latest: null });
    mount(feature, currentZone);
    const navigation = within(await screen.findByRole("navigation", { name: "专区核心功能" }));
    expect(navigation.getByText(currentZone.title)).toBeVisible();
    const links = navigation.getAllByRole("link");
    expect(links).toHaveLength(destinations.length);
    destinations.forEach(([key, label], index) => {
      expect(links[index]).toHaveAttribute("href", `${panorama}&function=${key}`);
      expect(links[index]).toHaveAccessibleName(label);
      expect(links[index].tabIndex).toBe(0);
    });
    expect(screen.queryByText(`Registry ${currentZone.id} pipeline`)).toBeNull();
  });
  it("opens each workbench from the panorama and returns to the same zone", async () => {
    mount("");
    const user = userEvent.setup();
    for (const [key, label] of destinations) {
      const navigation = within(screen.getByRole("navigation", { name: "专区核心功能" }));
      await user.click(navigation.getByRole("link", { name: label }));
      const cockpit = within(screen.getByRole("region", { name: "证据驾驶舱" }));
      expect(cockpit.getByRole("region", { name: label })).toBeVisible();
      expect(cockpit.queryByRole("navigation", { name: "专区核心功能" })).toBeNull();
      expect(screen.getByTestId("zone-location").textContent).toBe(`${panorama}&function=${key}`);
      const back = cockpit.getByRole("link", { name: "返回核心功能" });
      expect(back).toHaveAttribute("href", panorama);
      expect(back).toHaveFocus();
      await user.click(back);
      expect(screen.getByTestId("zone-location").textContent).toBe(panorama);
      expect(screen.getByRole("link", { name: label })).toHaveFocus();
    }
    expect(fetchZoneTrialWorkspace).toHaveBeenCalledWith(entry.id, "comparison", "", expect.any(AbortSignal));
    expect(fetchZoneTrialWorkspace).toHaveBeenCalledTimes(1);
  });
  it("restores the overview, selected module and panorama through browser history", async () => {
    mount(null, entry, true);
    const user = userEvent.setup();
    await user.click(screen.getByRole("link", { name: /证据包/ }));
    expect(screen.getByText("Package selection and versions")).toBeVisible();
    await user.click(screen.getByRole("link", { name: "返回核心功能" }));
    await user.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(screen.getByText("Package selection and versions")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Browser Back" }));
    expect(screen.getByTestId("zone-location").textContent).toBe(path);
    expect(screen.getByRole("heading", { name: "核心功能" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Browser Forward" }));
    expect(screen.getByText("Package selection and versions")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Browser Forward" }));
    expect(screen.getByTestId("zone-location").textContent).toBe(panorama);
    expect(screen.getByRole("navigation", { name: "专区核心功能" })).toBeVisible();
  });
  it.each(["drug-indication", "disease-strategy", "technology-use", "policy", null])("offers Product 360 from the %s overview without a confirmed profile", async type => {
    mount(null, zone({ type }));
    const navigation = within(screen.getByRole("navigation", { name: "专区核心功能" }));
    expect(await navigation.findByRole("link", { name: /^产品 360°/ })).toHaveAttribute("href", `${path}?tab=functions&function=product`);
  });
  it("keeps a product deep link and shows its empty state after a failed read is retried", async () => {
    vi.mocked(fetchZoneProductWorkspace).mockRejectedValueOnce(new Error("Read failed"));
    mount("product", zone({ type: "technology-use" }));
    const product = within(screen.getByRole("region", { name: "产品 360°" }));
    await userEvent.click(await product.findByRole("button", { name: /重试/ }));
    expect(await product.findByText("专区尚无可确认的产品档案")).toBeVisible();
    expect(screen.getByTestId("zone-location").textContent).toBe(`${path}?tab=functions&function=product`);
    expect(fetchZoneProductWorkspace).toHaveBeenCalledTimes(2);
  });
  it.each(["pipeline", "comparison"])("routes %s to registry analysis with the canonical zone", async mode => {
    mount(mode); expect(await screen.findByText(`Registry ${entry.id} ${mode}`)).toBeInTheDocument();
  });
  it.each([["directory", "Catalog"], ["access", "Access"], ["policy", "Policy"]])("opens the %s data workbench", async (mode, label) => {
    mount(mode); expect(await screen.findByText(`${label} ${entry.id}`)).toBeInTheDocument();
  });
  it("opens the conference aggregation rather than a disabled destination", async () => { mount("congress"); expect(await screen.findByText("Related conferences")).toBeInTheDocument(); });
  it("switches between product and indication profiles and keeps unverified coverage explicit", async () => {
    const study = {
      id: "study-a", articleId: "study-a", title: "试验登记", source: "试验注册平台", date: "2026-10-01", dateKind: "published" as const,
      region: null, url: "https://clinicaltrials.gov/study/NCT00000001", quote: null, detail: null,
      eventLabel: null, recommendationScope: null, reimbursementStatus: null,
    };
    const source = { ...study, id: "source-b", articleId: null, url: "https://example.org/current-catalog" };
    const profiles = [
        { id: "profile-a", product: "产品甲", indication: "适应证甲", research: [study], approvals: [], guidelines: [], reimbursement: [] },
        { id: "profile-b", product: "产品乙", indication: "适应证乙", research: [], approvals: [], guidelines: [],
          reimbursement: [{ ...source, title: "目录原文", dateKind: "effective" as const, reimbursementStatus: "announced" as const }] },
    ];
    vi.mocked(fetchZoneProductWorkspace).mockImplementation(async (_id, _signal, selection) => ({
      profiles: selection ? profiles.filter(profile => profile.product === selection.product && profile.indication === selection.indication) : profiles,
      coverage: { itemsReviewed: 2, unassigned: 0, truncated: false, supplementalTruncated: false },
    }));
    mount("product");
    expect(await screen.findByRole("heading", { name: "产品甲" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "试验登记" })).toHaveAttribute("href", "/app/frontier/items/study-a");
    expect(screen.getByText("试验注册平台 · 发布日期 2026-10-01")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /医保支付/ }));
    expect(screen.getByText("当前未取得可核对的目录条目")).toBeInTheDocument();
    expect(screen.queryByText("Sources all")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /切换产品与适应证/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "产品乙 × 适应证乙" }));
    expect(screen.getByRole("heading", { name: "产品乙" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "试验登记" })).toBeNull();
    expect(screen.getByRole("link", { name: "目录原文" })).toHaveAttribute("href", source.url);
    expect(screen.getByText("已发布，待生效")).toBeInTheDocument();
    const requests = vi.mocked(fetchZoneProductWorkspace).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "时间线" }));
    const timeline = within(screen.getByRole("region", { name: "产品证据时间线" }));
    expect(timeline.getByRole("heading", { name: "2026 年" })).toBeInTheDocument();
    expect(timeline.getByRole("link", { name: "目录原文" })).toHaveAttribute("href", source.url);
    expect(fetchZoneProductWorkspace).toHaveBeenCalledTimes(requests);
  });
  it("enriches a confirmed zone dossier even when a legacy link names another product", async () => {
    const coverage = { itemsReviewed: 28, unassigned: 28, truncated: false, supplementalTruncated: false };
    const selection = { product: "替尔泊肽", indication: "肥胖" };
    const local = { ...selection, id: "confirmed", research: [], approvals: [], guidelines: [], reimbursement: [] };
    const profiles = [local];
    vi.mocked(fetchZoneProductWorkspace).mockImplementation(async (_id, _signal, lookup) => lookup ? {
      profiles, coverage, sources: { approvals: "available", guidelines: "unavailable", reimbursement: "available" },
    } : { profiles, coverage });
    mount("product&product=Dapagliflozin&indication=diabetes");
    expect(await screen.findByRole("heading", { name: "替尔泊肽" })).toBeInTheDocument();
    expect(await screen.findByText("国家药监局（NMPA）及药审中心（CDE）的已收录公示资料")).toBeInTheDocument();
    expect(screen.getByText("当前未收录该产品与适应证的中国监管记录")).toBeInTheDocument();
    expect(fetchZoneProductWorkspace).toHaveBeenCalledTimes(2);
    expect(fetchZoneProductWorkspace).toHaveBeenLastCalledWith(entry.id, expect.any(AbortSignal), selection);
    expect(screen.queryByRole("textbox", { name: "药品名称" })).not.toBeInTheDocument();
    expect(screen.getByText("PubMed · 暂不可用")).toBeInTheDocument();
  });
});
