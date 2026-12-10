import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GeoStrategyView } from "@/lib/geoClient";
import { geoProject, strategyFilled } from "../__fixtures__/geoTabs";
import { GeoFrameHarness } from "../__fixtures__/geoFrameHarness";
import { PlanTab } from "./PlanTab";
import { headRows } from "./PlanStrategy";

const client = vi.hoisted(() => ({
  getGeoStrategy: vi.fn(),
  getGeoProject: vi.fn(),
  stageGeoPlanContext: vi.fn(),
  getGeoSources: vi.fn(),
  getGeoValue: vi.fn(),
  getGeoEvidence: vi.fn(),
  getGeoJourney: vi.fn(),
  setGeoTier: vi.fn(),
  skipGeoAction: vi.fn(),
  runGeoStep: vi.fn(),
}));
vi.mock("@/lib/geoClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/geoClient")>()),
  ...client,
}));

const moduleSession=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/geoNativeClient",async original=>({...await original<typeof import("@/lib/geoNativeClient")>(),openGeoConversation:moduleSession}));
const open = vi.hoisted(() => vi.fn());
vi.mock("../useOpenGeoConversation", () => ({ useOpenGeoConversation: () => open }));

const project = geoProject({ evidence: "done", journey: "done", sources: "done" });
const props = { geoId: "geo_1", project };

function renderPlan(reload: () => void = () => undefined) {
  return render(
    <MemoryRouter>
      <GeoFrameHarness project={project} tab="plan" reload={reload}><PlanTab {...props} /></GeoFrameHarness>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  for (const fn of Object.values(client)) fn.mockReset();
  open.mockReset().mockResolvedValue(true);
  // The module's open: a session by name, else the project's own primary (its kept session, or a new one when it has none).
  moduleSession.mockReset().mockImplementation(async(geoId,target)=>{const sessionId=target.sessionId??(await client.getGeoProject(geoId)).sessionId??"created-plan-session";return {projectId:project.projectId,sessionId,scope:{kind:"geo",geoProjectId:geoId,sessionId}};});
  client.getGeoStrategy.mockResolvedValue(strategyFilled);
  client.getGeoProject.mockResolvedValue({...project,sessionId:"current-native-session"});
  client.stageGeoPlanContext.mockResolvedValue({referenceId:`gpc_${"a".repeat(64)}`,sessionId:"current-native-session",draft:"Selected plan draft"});
});

/** The headings of the page, by text, in document order. */
const headingsOf = () => screen.getAllByRole("heading").map((heading) => heading.textContent);

describe("方案: what it is", () => {
  it("is one plan in five blocks, in the order a reader asks — and nothing of the settings, the journey or the claims", async () => {
    renderPlan();
    await screen.findByRole("heading", { name: "目标" });
    const order = ["目标", "战场", "各引擎的机会与限制", "需要你做的", "假设"];
    const headings = order.map((name) => screen.getByRole("heading", { name }));
    headings.slice(1).forEach((heading, index) => {
      expect(headings[index].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING, `${heading.textContent} follows ${headings[index].textContent}`).toBeTruthy();
    });
    for (const gone of ["测量方案", "患者与医生的旅程", "产品与依据", "药品价值分析", "布局"]) expect(headingsOf()).not.toContain(gone);
    expect(screen.queryByText("测量的 AI 引擎")).not.toBeInTheDocument();
  });

  it("reads the plan's one route, not the project's every source, and not the value analysis", async () => {
    renderPlan();
    await screen.findByRole("heading", { name: "目标" });
    expect(client.getGeoStrategy).toHaveBeenCalledWith("geo_1");
    expect(client.getGeoSources).not.toHaveBeenCalled();
    expect(client.getGeoValue).not.toHaveBeenCalled();
    expect(client.getGeoEvidence).not.toHaveBeenCalled();
    expect(client.getGeoJourney).not.toHaveBeenCalled();
  });

  it("offers frozen-plan analysis as an explicit main-area entry", async () => {
    const view = renderPlan();
    await screen.findByRole("heading", { name: "目标" });
    expect([...view.container.querySelectorAll("[role=tablist], [data-toolbar], [role=searchbox], input")].filter(node=>!node.closest("[data-geo-analysis]"))).toHaveLength(0);
    expect(view.container.querySelector("[data-toolbar]")).toBeNull();
    expect(screen.getByRole("link", { name: "方案目标与实测分析" })).toHaveAttribute("href", expect.stringContaining("analysis=V26"));
    // The only controls on the page that can be pressed are 「选这一档」 buttons: none is a chip of a filter group.
    for (const group of view.container.querySelectorAll("[role=group]")) {
      expect(group.querySelectorAll("[aria-pressed]"), group.getAttribute("aria-label") ?? "").toHaveLength(0);
    }
  });
});

describe("方案: 目标", () => {
  it("puts the three tiers side by side as three columns, each with the choice in its header", async () => {
    renderPlan();
    const columns = await waitFor(() => {
      const found = document.querySelectorAll("[data-geo-tier]");
      expect(found).toHaveLength(3);
      return [...found] as HTMLElement[];
    });
    expect(columns.map((column) => column.getAttribute("data-geo-tier"))).toEqual(["1", "2", "3"]);
    // 档二 is the chosen one: it says so and offers no button; the other two offer 「选这一档」 in their header.
    expect(columns[1]).toHaveAttribute("aria-current", "true");
    expect(within(columns[1]).queryByRole("button", { name: "选这一档" })).not.toBeInTheDocument();
    expect(within(columns[1]).getByText("这一档")).toBeInTheDocument();
    for (const column of [columns[0], columns[2]]) {
      const header = column.querySelector("header") as HTMLElement;
      expect(within(header).getByRole("button", { name: "选这一档" })).toBeInTheDocument();
    }
    // A tier is never named without what it is: its name and its numbers.
    expect(within(columns[0]).getByRole("heading", { name: "档一：讲准为先" })).toBeInTheDocument();
    expect(within(columns[1]).getByRole("heading", { name: "档二：讲准 + 进入被提及" })).toBeInTheDocument();
  });

  it("draws each head metric as where it began, where it is and where this tier puts it, with the dates", async () => {
    renderPlan();
    const second = await waitFor(() => {
      const found = document.querySelector("[data-geo-tier='2']");
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    const rows = within(second).getAllByRole("listitem").filter((row) => row.hasAttribute("data-geo-target"));
    expect(rows.map((row) => row.getAttribute("data-geo-target"))).toEqual(["M-19", "M-01S", "M-06"]);
    // One reader name per metric id: 品类问题可见率, never 品牌提及率.
    expect(within(second).getByText("品类问题可见率")).toBeInTheDocument();
    expect(within(second).queryByText("品牌提及率")).not.toBeInTheDocument();
    const mention = second.querySelector("[data-geo-target='M-01S']") as HTMLElement;
    expect(mention).toHaveTextContent("12%");
    expect(mention).toHaveTextContent("基线 7% · 9月25日 → 现在 21% · 10月12日");
    // The target falls due on the baseline round's day plus the plan's weeks — where the reading has not reached it. This one has
    // (21% against 12%): it says so, and gives no deadline for something done.
    const index = second.querySelector("[data-geo-target='M-19']") as HTMLElement;
    expect(index).toHaveTextContent("55");
    expect(index).toHaveTextContent("12月18日前");
    expect(index).not.toHaveTextContent("已达到");
    expect(mention).toHaveTextContent("已达到");
    expect(mention).not.toHaveTextContent("12月18日前");
    // A bar with the baseline's tick and the target's, under the figure.
    expect(mention.querySelector("[data-bullet-baseline]")).not.toBeNull();
    expect(mention.querySelector("[data-bullet-target]")).not.toBeNull();
    // The columns share the reading and differ in the target.
    const first = document.querySelector("[data-geo-tier='1'] [data-geo-target='M-01S']") as HTMLElement;
    expect(first).toHaveTextContent("9%");
    expect(first).toHaveTextContent("基线 7% · 9月25日 → 现在 21% · 10月12日");
  });

  it("says what the tier buys and what it does not promise, and keeps the pools' own rows behind the columns", async () => {
    renderPlan();
    const second = await waitFor(() => {
      const found = document.querySelector("[data-geo-tier='2']");
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(second).toHaveTextContent("16 篇稿件 · 24 个投放位 · 预算 8,000 灵豆");
    expect(second).toHaveTextContent("12 个位次 + 16 篇稿件");
    const promised = within(second).getByRole("list", { name: "不适用的目标" });
    expect(within(promised).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["不承诺 P3 泛症状池被提及", "不承诺豆包任何变化（未测）"]);
    // 品牌提及率 is M-01 over 增量 questions: a row of the table behind the columns, under its own name.
    await userEvent.click(screen.getByText("各问句池和其余指标的目标"));
    expect(screen.getByRole("rowheader", { name: "品牌提及率（增量）" })).toBeInTheDocument();
  });

  it("writes the choice, says so, and reads the plan again — a person's reversible word, never an approval", async () => {
    client.setGeoTier.mockResolvedValue({});
    const reload = vi.fn();
    renderPlan(reload);
    const third = await waitFor(() => {
      const found = document.querySelector("[data-geo-tier='3']");
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    client.getGeoStrategy.mockResolvedValue({
      ...strategyFilled,
      chosenTier: "3",
      tiers: strategyFilled.tiers.map((tier) => ({ ...tier, chosen: tier.tier === "3" })),
    });
    await userEvent.click(within(third).getByRole("button", { name: "选这一档" }));
    await waitFor(() => expect(client.setGeoTier).toHaveBeenCalledWith("geo_1", "3"));
    await waitFor(() => expect(document.querySelector("[data-geo-tier='3']")).toHaveAttribute("aria-current", "true"));
    expect(document.querySelector("[data-geo-tier='2']")).not.toHaveAttribute("aria-current");
    expect(reload).toHaveBeenCalled();
  });

  it("offers no choice to a person who may not edit the project", async () => {
    const viewer = { ...project, access: { roles: ["viewer"], abilities: ["read"], owner: false } };
    render(
      <MemoryRouter>
        <GeoFrameHarness project={viewer} tab="plan"><PlanTab geoId="geo_1" project={viewer} /></GeoFrameHarness>
      </MemoryRouter>,
    );
    await screen.findByRole("heading", { name: "目标" });
    expect(screen.queryByRole("button", { name: "选这一档" })).not.toBeInTheDocument();
  });
});

describe("方案: 战场", () => {
  it("names the main battlefield by its groups — each a link to its question group where the plan resolved it — and says why", async () => {
    renderPlan();
    const field = await waitFor(() => {
      const found = document.querySelector("[data-geo-battlefield]");
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(within(field).getByRole("link", { name: "恶心呕吐与胃肠反应" })).toHaveAttribute("href", "/app/geo/geo_1/questions?group=gq_1");
    // A group the plan could not resolve is its name, not a link and never an id.
    expect(within(field).getByText("说明书安全题组")).toBeInTheDocument();
    expect(within(field).queryByRole("link", { name: "说明书安全题组" })).not.toBeInTheDocument();
    expect(field).toHaveTextContent("品牌身份组事实准确率 36%（4/11）。");
    expect(field).toHaveTextContent("先写事实与安全稿，再补纠错稿。");
    expect(document.body.textContent).not.toMatch(/ggr_/);
  });

  it("names the secondary battlefields and what is not worth doing, each with its reason", async () => {
    renderPlan();
    const field = await waitFor(() => {
      const found = document.querySelector("[data-geo-battlefield]");
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(within(field).getByRole("heading", { name: "次要战场" })).toBeInTheDocument();
    expect(within(field).getByRole("link", { name: "停药后体重反弹" })).toHaveAttribute("href", "/app/geo/geo_1/questions?group=gq_2");
    expect(field).toHaveTextContent("提及率 6%（1/16），可动但证据偏弱。");
    expect(within(field).getByRole("heading", { name: "不做" })).toBeInTheDocument();
    expect(field).toHaveTextContent("泛症状池的抢排名：品牌不在检索结果里，写了也不会被引");
  });
});

describe("方案: 各引擎的机会与限制", () => {
  it("merges the promise with the layout: the retrieval it rests on, the level, the layer, the account and its state", async () => {
    renderPlan();
    const deepseek = await waitFor(() => {
      const found = document.querySelector("[data-geo-expectation='deepseek']");
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(deepseek).toHaveTextContent("DeepSeek");
    expect(deepseek).toHaveTextContent("96%");
    expect(deepseek).toHaveTextContent("62 次里 60 次");
    expect(within(deepseek).getByText("存在被提及与表述改善的机会")).toBeInTheDocument();
    expect(within(deepseek).getByText("锚点 + 覆盖")).toBeInTheDocument();
    expect(deepseek).toHaveTextContent("认证自有公众号");
    expect(deepseek).toHaveTextContent("还没有");
    expect(deepseek).toHaveTextContent("进入引用：锚点层 + 覆盖层");
    const kimi = document.querySelector("[data-geo-expectation='kimi']") as HTMLElement;
    expect(within(kimi).getByText("以表述纠错为主，提及机会有限")).toBeInTheDocument();
    // An engine measured only for being mentioned says so, in the retrieval's place.
    expect(within(document.querySelector("[data-geo-expectation='baidu']") as HTMLElement).getByText("只测提及")).toBeInTheDocument();
  });
});

describe("方案: 需要你做的", () => {
  it("lists what the strategy asks of the client, the open ones first, and marks one done and back — reversible, the only thing written", async () => {
    client.skipGeoAction.mockResolvedValue({ key: "client:0a1b2c3d", skipped: true, sourceDomain: null, updatedAt: null, cleared: false });
    renderPlan();
    const heading = await screen.findByRole("heading", { name: "需要你做的" });
    const list = within(heading.closest("section") as HTMLElement).getByRole("list", { name: "需要你做的事" });
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      expect.stringContaining("开通并认证自有微信公众号"),
      expect.stringContaining("提供说明书最新版 PDF"),
    ]);
    await userEvent.click(within(list).getByRole("button", { name: "已经做了" }));
    await waitFor(() => expect(client.skipGeoAction).toHaveBeenCalledWith("geo_1", "client:0a1b2c3d", true));
    await userEvent.click(within(list).getByRole("button", { name: "还没做" }));
    await waitFor(() => expect(client.skipGeoAction).toHaveBeenCalledWith("geo_1", "client:4e5f6a7b", false));
  });

  it("draws no block where the strategy asks nothing of the client", async () => {
    client.getGeoStrategy.mockResolvedValue({ ...strategyFilled, layout: { ...strategyFilled.layout, clientActions: [] } });
    renderPlan();
    await screen.findByRole("heading", { name: "目标" });
    expect(screen.queryByRole("heading", { name: "需要你做的" })).not.toBeInTheDocument();
  });
});

describe("方案: 假设", () => {
  it("lists what the plan took as given, one line each, and changes one in the conversation with the line in the draft, unsent", async () => {
    renderPlan();
    const heading = await screen.findByRole("heading", { name: "假设" });
    await userEvent.click(within(heading.closest("section") as HTMLElement).getByText("方案按这些假设做，不对的可以改"));
    const rows = within(heading.closest("section") as HTMLElement).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    // A code is never printed: the line is the reason, with a plain value in front of it.
    expect(rows[0]).toHaveTextContent("没有指定档位，三档都给出，默认按档二执行");
    expect(rows[0]).not.toHaveTextContent("tier");
    expect(rows[1]).toHaveTextContent("豆包没有有效回答，本周期只写“未测”");
    await userEvent.click(within(rows[1]).getByRole("button", { name: "让 AI 修改" }));
    // No conversation named: the hook opens the one the page holds (`useOpenGeoConversation`).
    expect(open).toHaveBeenCalledWith({ projectId: "prj_geo_1" }, expect.stringContaining("豆包没有有效回答"));
  });
});

describe("方案: before there is a plan, and when it cannot be read", () => {
  it("is the recipe of the step that makes it where no strategy has been written", async () => {
    client.getGeoStrategy.mockResolvedValue({
      ...strategyFilled, version: null, createdAt: null, runId: null, summary: null, chosenTier: null,
      tiers: [], battlefield: null, noGo: [], engines: [], layout: { layers: null, constraints: [], clientActions: [] }, assumptions: [],
    });
    renderPlan();
    expect(await screen.findByRole("button", { name: "让 AI 生成方案" })).toBeInTheDocument();
    expect(screen.getByText(/尚无引用信源也可以制定方案/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/档[一二三]/);
  });

  it("says a failed read in its place, with 重试", async () => {
    client.getGeoStrategy.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(strategyFilled);
    renderPlan();
    await userEvent.click(await screen.findByRole("button", { name: /重试/ }));
    expect(await screen.findByRole("heading", { name: "目标" })).toBeInTheDocument();
  });
});

describe("headRows", () => {
  it("is the head metrics over the whole project, in the overview's order — and the rows there are when the plan names none of the four", () => {
    expect(headRows(strategyFilled.targets.rows).map((row) => row.metricId)).toEqual(["M-19", "M-01S", "M-06"]);
    const onlyPools: GeoStrategyView["targets"]["rows"] = strategyFilled.targets.rows.filter((row) => row.pool !== "all");
    expect(headRows(onlyPools).map((row) => row.metricId)).toEqual(["M-01"]);
  });
});


it("stages a versioned action as an unsent draft in the current native conversation without changing actual budget", async () => {
  const action = {key:"fill_gap:g1:missing_evidence",kind:"fill_gap",group:{id:"g1",name:"Selected group"},need:{judgment:"Explain the finding"},what:{title:"Selected content"},sources:[],work:{mode:"new",outputs:["article.md"]}};
  client.getGeoStrategy.mockResolvedValue({...strategyFilled,version:7,implementation:{actions:[action]},freshness:{status:"unknown",reasons:["basis_unavailable"]}});
  renderPlan();
  const use = await screen.findByRole("button",{name:"让 AI 按此写稿"});
  // A module tab's body holds no primary action (DESIGN.md T3: the page's is the header's): the plan's actions are its section's, and
  // 刷新方案 is the text action of its sentence (the fixture walk of b559d4b7e found 53 primaries under the header's row on 方案).
  for (const button of [use, screen.getByRole("button",{name:"让 AI 调整方案"}), screen.getByRole("button",{name:"刷新方案"})]) expect(button).not.toHaveAttribute("data-variant", "primary");
  expect(screen.getByRole("button",{name:"刷新方案"}).closest("[data-note]")).not.toBeNull();
  await userEvent.click(use);
  await waitFor(()=>expect(client.stageGeoPlanContext).toHaveBeenCalled());
  expect(client.stageGeoPlanContext.mock.calls[0][1]).toMatchObject({mode:"content",strategyVersion:7,sessionId:"current-native-session",groupIds:["g1"],actionKeys:[action.key]});
  expect(open).toHaveBeenCalledWith(expect.objectContaining({sessionId:"current-native-session",geoPlanContext:{referenceId:`gpc_${"a".repeat(64)}`}}),"Selected plan draft");
  expect(client.setGeoTier).not.toHaveBeenCalled(); expect(client.runGeoStep).not.toHaveBeenCalled();
  expect(screen.getByRole("link",{name:"查看实际投放预算"}).getAttribute("href")).toContain("/actions#geo-budget");
  expect(screen.getByText(/金额未估/)).toBeInTheDocument();
});


it("reads the plan's actions a page at a time, each a heading over its facts, its reason and channels rows of them", async () => {
  const action = (n: number) => ({key:`fill_gap:g${n}:missing_evidence`,kind:"fill_gap",sequence:n,group:{id:`g${n}`,name:`Group ${n}`},need:{judgment:`第 ${n} 项行动的原因写在这里，长过十二个字`},
    what:{title:`行动 ${n}`},sources:[{domain:`site-${n}.example.com`,channel:"site",why:"官网常被引用"}],work:{mode:"new",outputs:["article.md"]}});
  client.getGeoStrategy.mockResolvedValue({...strategyFilled,version:7,implementation:{actions:Array.from({length:8},(_,i)=>action(i+1))}});
  renderPlan();
  // A long plan was 26 windows of sentences standing alone (the fixture walk of b559d4b7e): five actions first, the rest on demand.
  expect(await screen.findByRole("heading",{level:3,name:"1. 行动 1"})).toBeInTheDocument();
  expect(screen.getAllByRole("heading",{level:3}).filter(h=>/^\d+\. 行动/.test(h.textContent ?? ""))).toHaveLength(5);
  const reason = screen.getByText("第 1 项行动的原因写在这里，长过十二个字");
  expect(reason.closest("dd")).not.toBeNull();
  expect(reason.closest("dd")!.previousElementSibling).toHaveTextContent("原因");
  expect(screen.getByText(/site-1\.example\.com · 可选渠道 · 官网常被引用/).closest("dd")!.previousElementSibling).toHaveTextContent("渠道");
  await userEvent.click(screen.getByRole("button",{name:"显示更多 · 还有 3 项行动"}));
  expect(screen.getAllByRole("heading",{level:3}).filter(h=>/^\d+\. 行动/.test(h.textContent ?? ""))).toHaveLength(8);
  expect(screen.getAllByRole("button",{name:"让 AI 按此写稿"})).toHaveLength(8);
});

it("shows supported time, workload, audience and price basis as estimates",async()=>{
  const action={key:"fill_gap:g1:missing_evidence",kind:"fill_gap",group:{id:"g1",name:"Selected group"},need:{judgment:"Explain"},what:{title:"Plan content",layer:"popular",channel:"wechat_mp"},sources:[],
    work:{mode:"new",audience:"patient",outputs:["article.md"]},timing:{durationDays:{low:2,high:4},basis:"Supplied schedule"},effort:{unit:"hours",low:3,high:5,basis:"Editorial workload"},
    estimate:{currency:"CNY",low:50,high:80,basis:[{kind:"source_price",id:"quote"}],assumption:"One placement",observedAt:"2026-10-24"}};
  client.getGeoStrategy.mockResolvedValue({...strategyFilled,implementation:{actions:[action]},basis:{priceReferences:[{id:"quote",name:"Source quotation"}]}});
  renderPlan();
  expect(await screen.findByText(/2–4天/)).toBeInTheDocument();
  expect(screen.getByText(/Editorial workload/)).toBeInTheDocument();
  expect(screen.getByText(/患者 · 科普稿件 · 微信公众号/)).toBeInTheDocument();
  expect(screen.getByText(/Source quotation.*One placement.*2026-10-24/)).toBeInTheDocument();
});


it("labels frozen historical readings as plan-time values instead of current readings",async()=>{
  client.getGeoStrategy.mockResolvedValue({...strategyFilled,readingsKind:"frozen_basis",basis:{capturedAt:"2026-10-01T00:00:00Z"}});
  renderPlan();
  await screen.findByText("方案依据日期");
  expect(screen.getByText("2026-10-01")).toBeInTheDocument();
  expect(document.body.textContent).toContain("方案时");
  expect(document.body.textContent).not.toContain("现在 21%");
});


it("resolves the first module primary before staging a plan draft",async()=>{
  client.getGeoProject.mockResolvedValue({...project,sessionId:null});

  client.stageGeoPlanContext.mockImplementation(async(_geo,input)=>({referenceId:"gpc_first_plan",sessionId:input.sessionId,draft:"Selected unsent plan"}));
  render(<MemoryRouter><GeoFrameHarness project={{...project,sessionId:null}} tab="plan"><PlanTab geoId="geo_1" project={{...project,sessionId:null}}/></GeoFrameHarness></MemoryRouter>);
  await userEvent.click(await screen.findByRole("button",{name:"让 AI 调整方案"}));
  await waitFor(()=>expect(client.stageGeoPlanContext).toHaveBeenCalledWith("geo_1",expect.objectContaining({sessionId:"created-plan-session",mode:"strategy"})));
  expect(moduleSession).toHaveBeenCalledWith("geo_1",{kind:"primary"});
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({projectId:project.projectId,sessionId:"created-plan-session",geoPlanContext:{referenceId:"gpc_first_plan"}}),"Selected unsent plan");
});


it("shows three narrative-only tiers and their metric qualifications to a reader without inventing numeric targets", async () => {
  const summaries = [
    "除平台硬线外不写效果预测：g1 仅 1 条回答且未判定，M-01、M-06 均为 not_measurable（0/0）；位置数与预算也未取得依据。",
    "平台默认档位。除平台硬线外不写效果预测；位置数与预算无依据，保持未知。",
    "除平台硬线外不写效果预测；位置数与预算无依据，保持未知。",
  ];
  const note = "平台准确率硬线 98%，不是本项目基线推算；g1 的 M-06 判定为 0/0（not_adjudicated），基线不可测。";
  const plan: GeoStrategyView = { ...strategyFilled, targets: { ...strategyFilled.targets, rows: [] },
    tiers: strategyFilled.tiers.map((tier, index) => ({ ...tier, name: null, summary: summaries[index], buys: null, notPromised: [], contentUnits: null,
      placements: null, budgetCny: null, targetCount: 0, targetNotes: [{ metricId: "M-06", name: "事实准确率", pool: "P2", note }] })) };
  client.getGeoStrategy.mockResolvedValue(plan);
  const viewer = { ...project, access: { roles: ["viewer"], abilities: ["read"], owner: false } };
  const view = render(<MemoryRouter><GeoFrameHarness project={viewer} tab="plan"><PlanTab geoId="geo_1" project={viewer} /></GeoFrameHarness></MemoryRouter>);
  await screen.findByRole("heading", { name: "目标" });
  const cards = [...view.container.querySelectorAll<HTMLElement>("[data-geo-tier]")];
  expect(cards).toHaveLength(3);
  cards.forEach((card, index) => {
    expect(within(card).getByText(summaries[index])).toBeInTheDocument();
    const notes = within(card).getByRole("list", { name: "指标说明" });
    expect(notes).toHaveTextContent("事实准确率"); expect(notes).toHaveTextContent("P2"); expect(notes).toHaveTextContent(note);
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent(/已达到|月.*日前|预算 [0-9]|0 个投放位|0 篇稿件/);
  });
  expect(view.container.querySelectorAll("[data-geo-target], [data-bullet-target], [role=progressbar]")).toHaveLength(0);
});

it("keeps non-head metric notes and multiline plain text visible without interpreting markup", async () => {
  const extra = "First\n\n<script>plain text</script>";
  client.getGeoStrategy.mockResolvedValue({ ...strategyFilled, tiers: strategyFilled.tiers.map(tier => ({ ...tier,
    targetNotes: [{ metricId: "M-09", name: "Other metric", pool: null, note: extra }] })) });
  const view = renderPlan(); await screen.findByRole("heading", { name: "目标" });
  expect(screen.getAllByRole("list", { name: "指标说明" })).toHaveLength(3);
  expect(screen.getAllByText("Other metric")).toHaveLength(3);
  expect(screen.getAllByText(/<script>plain text<\/script>/)).toHaveLength(3);
  expect(view.container.querySelector("script")).toBeNull();
});

it("opens the exact source-plan primary before staging and keeps the draft unsent",async()=>{
  client.getGeoProject.mockResolvedValue({...project,sessionId:null});
  render(<MemoryRouter><GeoFrameHarness project={{...project,sessionId:null}} tab="plan"><PlanTab geoId="geo_1" project={{...project,sessionId:null}} sourceId={`src_${"a".repeat(32)}`} sourceUrl="https://example.org/exact-source" selectionRef="gsel_source"/></GeoFrameHarness></MemoryRouter>);
  await userEvent.click(await screen.findByRole("button",{name:"让 AI 调整方案"}));
  await waitFor(()=>expect(client.stageGeoPlanContext).toHaveBeenCalledWith("geo_1",expect.objectContaining({sessionId:"created-plan-session",sourceId:`src_${"a".repeat(32)}`,url:"https://example.org/exact-source"})));
  expect(moduleSession).toHaveBeenCalledWith("geo_1",{kind:"primary"});
  expect(moduleSession.mock.invocationCallOrder[0]).toBeLessThan(client.stageGeoPlanContext.mock.invocationCallOrder[0]);
  expect(client.stageGeoPlanContext.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0]);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({geoPlanContext:{referenceId:`gpc_${"a".repeat(64)}`}}),"Selected plan draft");
});
it("retains the source plan when an exact conversation is unavailable",async()=>{
  moduleSession.mockRejectedValue(new Error("Selected conversation unavailable"));
  renderPlan();await userEvent.click(await screen.findByRole("button",{name:"让 AI 调整方案"}));
  await screen.findByText("方案暂时无法打开，请刷新后重试。");
  expect(client.stageGeoPlanContext).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
});

it("keeps source-embedded generation subordinate while preserving its source context", async () => {
  client.getGeoStrategy.mockResolvedValue({ ...strategyFilled, version: null });
  render(<MemoryRouter><GeoFrameHarness project={project} tab="sources"><PlanTab {...props} embedded sourceUrl="https://example.org/selected-page" /></GeoFrameHarness></MemoryRouter>);
  const generate = await screen.findByRole("button", { name: "让 AI 生成方案" });
  expect(generate).toHaveAttribute("data-variant", "secondary");
  expect(generate).not.toHaveAttribute("data-variant", "primary");
  expect(screen.getByRole("link", { name: "方案目标与实测分析" })).toHaveAttribute("href", expect.stringContaining("analysis=V26"));
  await userEvent.click(generate);
  await waitFor(() => expect(client.stageGeoPlanContext).toHaveBeenCalled());
  expect(client.stageGeoPlanContext.mock.calls[0][1]).toMatchObject({ mode: "strategy", url: "https://example.org/selected-page" });
});

it('reads the exact source plan URL identity and frozen version from the main-area address', async () => {
  render(<MemoryRouter initialEntries={['/app/geo/geo_1/plan?planSource=source_exact&planUrl=https%3A%2F%2Fexample.org%2Fexact&selectionRef=gsel_exact&strategyVersion=7&session=s1']}><GeoFrameHarness project={project} tab="plan"><PlanTab {...props} /></GeoFrameHarness></MemoryRouter>);
  await screen.findByRole('heading', {name:'实施方案'});
  expect(client.getGeoStrategy).toHaveBeenCalledWith('geo_1', {sourceId:'source_exact',url:'https://example.org/exact',selectionRef:'gsel_exact',strategyVersion:7});
  expect(screen.getByRole('link', {name:'方案目标与实测分析'})).toHaveAttribute('href', expect.stringContaining('strategyVersion='));
});
