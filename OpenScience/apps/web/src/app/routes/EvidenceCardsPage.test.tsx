import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EvidenceCardsPage } from "./EvidenceCardsPage";
import { splitAiQaScore } from "@/components/evidence-cards/aiQaScore";
import { useEvidenceCardTasksStore } from "@/lib/evidenceCardTasksStore";

const mocks = vi.hoisted(() => ({
  createEvidenceCardTask: vi.fn(),
  getRunningEvidenceCardTasks: vi.fn(),
  stopEvidenceCardTask: vi.fn(),
  getEvidenceCardTaskStatus: vi.fn(),
  getEvidenceCardTaskTrace: vi.fn(),
  getEvidenceCardList: vi.fn(),
  getEvidenceCardDetail: vi.fn(),
  regenerateEvidenceCard: vi.fn(),
}));

vi.mock("@/lib/evimedEvidenceCardsClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/evimedEvidenceCardsClient")>();
  return {
    ...actual,
    createEvidenceCardTask: mocks.createEvidenceCardTask,
    getRunningEvidenceCardTasks: mocks.getRunningEvidenceCardTasks,
    stopEvidenceCardTask: mocks.stopEvidenceCardTask,
    getEvidenceCardTaskStatus: mocks.getEvidenceCardTaskStatus,
    getEvidenceCardTaskTrace: mocks.getEvidenceCardTaskTrace,
    getEvidenceCardList: mocks.getEvidenceCardList,
    getEvidenceCardDetail: mocks.getEvidenceCardDetail,
    regenerateEvidenceCard: mocks.regenerateEvidenceCard,
  };
});

vi.mock("@/components/evidence-zone/EvidenceFactory", () => ({
  EvidenceFactory: () => <div data-testid="evidence-factory-review-mock">待审核卡片工作台</div>,
}));

function renderAt(initialEntry = "/app/evidence-cards") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/app/evidence-cards" element={<EvidenceCardsPage />} />
        <Route path="/app/evidence-cards/:taskId" element={<EvidenceCardsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useEvidenceCardTasksStore.getState().reset();
  Object.values(mocks).forEach((fn) => fn.mockReset());

  mocks.getRunningEvidenceCardTasks.mockResolvedValue({
    running: [],
    finished: [],
    counts: { running: 0, finished: 0 },
    truncated: false,
  });
});


function SearchDetailStub() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>返回卡片</button>;
}

it("restores the task and the open card when returning from its source", async () => {
  const card = { id: "return-card", title: "返回测试卡片", score: 88, createTime: "" };
  mocks.getEvidenceCardTaskStatus.mockResolvedValue({ status: "finished", finished: true, statusText: "已完成", hint: "", canContinue: false, cardCount: 1, taskName: "返回任务", progress: { total: 1, done: 1, processing: 0, pending: 0, abandoned: 0, percent: 100 } });
  mocks.getEvidenceCardTaskTrace.mockResolvedValue({ taskName: "返回任务", events: [] });
  mocks.getEvidenceCardList.mockResolvedValue([card]);
  mocks.getEvidenceCardDetail.mockResolvedValue({ ...card, cardName: card.title, markdown: "正文 [[来源](https://www.evimed.com/details?id=p1)]", knowledgeMarkdown: "", wechat: "微信正文 [[来源](https://www.evimed.com/details?id=p1)]", xiaohongshu: "", baijiahao: "", toutiao: "", zsxq: "", zhihu: "", sourceLinks: [{ url: "https://www.evimed.com/details?id=p1", searchCategory: "literature", detailRef: "signed" }], raw: {} });
  render(<MemoryRouter initialEntries={["/app/evidence-cards/return-task"]}><Routes>
    <Route path="/app/evidence-cards/:taskId" element={<EvidenceCardsPage />} />
    <Route path="/app/search/:category" element={<SearchDetailStub />} />
  </Routes></MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: /返回测试卡片/ }));
  await userEvent.click(await screen.findByRole("tab", { name: "微信风格" }));
  const scroller = document.querySelector<HTMLElement>(".evidence-inspector-body")!;
  scroller.scrollTop = 270;
  await userEvent.click(await screen.findByRole("link", { name: "来源" }));
  expect(await screen.findByRole("button", { name: "返回卡片" })).toBeInTheDocument();
  mocks.getEvidenceCardList.mockImplementation(() => new Promise(() => {}));
  mocks.getEvidenceCardDetail.mockImplementation(() => new Promise(() => {}));
  await userEvent.click(screen.getByRole("button", { name: "返回卡片" }));
  expect(await screen.findByText(/^微信正文/)).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "微信风格" })).toHaveAttribute("aria-selected", "true");
  expect(document.querySelector<HTMLElement>(".evidence-inspector-body")?.scrollTop).toBe(270);
  expect(screen.getByRole("region", { name: "已生成证据卡片", hidden: true })).toHaveTextContent("返回测试卡片");
});

describe("EvidenceCardsPage", () => {
  it("submits a topic from the landing composer and transitions to the live task view", async () => {
    mocks.createEvidenceCardTask.mockResolvedValue({
      result: "success",
      taskId: "task-hypertension",
      keyword: "高血压治疗方案",
      status: "running",
      message: "",
    });
    mocks.getEvidenceCardTaskStatus.mockResolvedValue({
      status: "running",
      finished: false,
      statusText: "正在制作证据卡片",
      hint: "正在筛选最新指南文献",
      canContinue: null,
      cardCount: 0,
      taskName: "高血压治疗方案",
      progress: { total: 4, done: 1, processing: 1, pending: 2, abandoned: 0, percent: 25 },
    });
    mocks.getEvidenceCardTaskTrace.mockResolvedValue({
      taskName: "高血压治疗方案",
      globalStatus: "running",
      message: "",
      events: [
        { system: "clue_search", message: "检索 2024 ESC 高血压指南", status: "running", time: "2026-12-02T10:00:00Z" },
      ],
    });
    mocks.getEvidenceCardList.mockResolvedValue([]);

    renderAt("/app/evidence-cards");

    await userEvent.click(screen.getByRole("button", { name: "高血压治疗方案" }));
    await userEvent.click(screen.getByRole("button", { name: "开始制作" }));

    expect(mocks.createEvidenceCardTask).toHaveBeenCalledWith("高血压治疗方案");
    expect(await screen.findByText("正在检索循证线索并撰写证据卡片")).toBeInTheDocument();

    // Real clues flow into the interactive newest-first console dock AND toggle cleanly between 展开日志 / 收起日志
    const consoleRegion = screen.getByRole("region", { name: "实时计算与线索日志" });
    expect(within(consoleRegion).getByText("检索 2024 ESC 高血压指南")).toBeInTheDocument();
    await userEvent.click(within(consoleRegion).getByRole("button", { name: "展开日志" }));
    expect(within(consoleRegion).getByRole("button", { name: "收起日志" })).toBeInTheDocument();
    await userEvent.click(within(consoleRegion).getByRole("button", { name: "收起日志" }));
    expect(within(consoleRegion).getByRole("button", { name: "展开日志" })).toBeInTheDocument();

    // Task controls (结束生成 / 刷新 / 任务) live directly inside the workbench stage
    const stageEl = document.querySelector("[data-card-forge-stage]") as HTMLElement;
    expect(within(stageEl).getByRole("button", { name: "结束生成" })).toBeInTheDocument();
    expect(within(stageEl).getByRole("button", { name: "刷新" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /查看完整线索轨迹/ }));
    const clueDialog = await screen.findByRole("dialog", { name: "线索发现过程" });
    expect(within(clueDialog).getByText("检索 2024 ESC 高血压指南")).toBeInTheDocument();
  });

  it("renders split-screen results, opens the 7-platform card preview drawer, and supports stop confirmation", async () => {
    mocks.getEvidenceCardTaskStatus.mockResolvedValue({
      status: "running",
      finished: false,
      statusText: "正在制作证据卡片",
      hint: "已完成首张卡片质检",
      canContinue: true,
      cardCount: 1,
      taskName: "二甲双胍临床应用",
      progress: { total: 2, done: 1, processing: 1, pending: 0, abandoned: 0, percent: 50 },
    });
    mocks.getEvidenceCardTaskTrace.mockResolvedValue({
      taskName: "二甲双胍临床应用",
      globalStatus: "running",
      message: "",
      events: [
        { system: "card_writer", message: "生成卡片：二甲双胍肾功能监测要点", status: "done", time: "2026-12-02T10:05:00Z" },
      ],
    });
    mocks.getEvidenceCardList.mockResolvedValue([
      { id: "card-99", title: "二甲双胍肾功能监测要点", score: 96, createTime: "2026-12-02T10:05:00Z" },
    ]);
    mocks.getEvidenceCardDetail.mockResolvedValue({
      id: "card-99",
      title: "二甲双胍肾功能监测要点",
      cardName: "二甲双胍肾功能监测要点",
      score: 96,
      createTime: "2026-12-02T10:05:00Z",
      markdown: "核心循证结论：eGFR < 30 禁用。[1] [[来源](https://www.evimed.com/details?id=paper-1)] [外部](https://example.org/other)",
      knowledgeMarkdown: "",
      wechat: "公众号解读版本内容",
      xiaohongshu: "小红书笔记版本内容",
      baijiahao: "",
      toutiao: "",
      zsxq: "",
      zhihu: "",
      xiaohongshu_tags: ["二甲双胍", "临床药学"],
      sourceLinks: [{ url: "https://www.evimed.com/details?id=paper-1", searchCategory: "literature", detailRef: "signed+ref" }],
      raw: {
        markdown: "核心循证结论：eGFR < 30 禁用。[1] [[来源](https://www.evimed.com/details?id=paper-1)] [外部](https://example.org/other)",
        wechat: "公众号解读版本内容",
        xiaohongshu: "小红书笔记版本内容",
        xiaohongshu_tags: ["二甲双胍", "临床药学"],
      },
    });
    mocks.stopEvidenceCardTask.mockResolvedValue(undefined);

    renderAt("/app/evidence-cards/task-metformin");

    const cardsRegion = await screen.findByRole("region", { name: "已生成证据卡片" });
    const cardButton = await within(cardsRegion).findByRole("button", { name: /二甲双胍肾功能监测要点/ });
    expect(cardButton).toBeInTheDocument();
    expect(within(cardButton).getByText("质检 96 分")).toBeInTheDocument();

    await userEvent.click(cardButton);
    // Opens centered Card-Draw Stage (NOT right-side drawer) with FLIP draw animation
    const drawStage = document.querySelector("[data-card-draw-stage]") as HTMLElement;
    expect(drawStage).toBeInTheDocument();
    expect(drawStage).toHaveAttribute("data-drawing", "true");
    expect(await screen.findByText(/核心循证结论：eGFR < 30 禁用/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "来源" })).toHaveAttribute("href", "/app/search/literature?detail=signed%2Bref");
    expect(screen.getByRole("link", { name: "外部" })).toHaveAttribute("href", "https://example.org/other");

    const xhsTab = screen.getByRole("tab", { name: "小红书风格" });
    await userEvent.click(xhsTab);
    expect(await screen.findByText("小红书笔记版本内容")).toBeInTheDocument();
    expect(screen.getByText("#临床药学")).toBeInTheDocument();

    // Clicking blank backdrop outside the drawn card tucks it cleanly back into the deck
    const drawBackdrop = document.querySelector("[data-card-draw-backdrop]") as HTMLElement;
    await userEvent.click(drawBackdrop);
    expect(document.querySelector("[data-card-draw-stage]")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "结束生成" }));
    const confirmDialog = await screen.findByRole("alertdialog", { name: "结束当前生成任务？" });
    await userEvent.click(within(confirmDialog).getByRole("button", { name: "确认结束" }));

    await waitFor(() => {
      expect(mocks.stopEvidenceCardTask).toHaveBeenCalledWith("task-metformin");
    });
  });

  it("switches to the integrated pending-review tab cleanly", async () => {
    renderAt("/app/evidence-cards");
    await userEvent.click(screen.getByRole("tab", { name: "待审核卡片" }));
    expect(await screen.findByTestId("evidence-factory-review-mock")).toBeInTheDocument();
  });

  it("switches between fan deck and expand-all grid with radial scatter transition, plus flip and fullscreen modes", async () => {
    renderAt("/app/evidence-cards");
    expect(screen.getByRole("tab", { name: "收起" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("button", { name: "翻转看溯源背面" }));
    expect(screen.getByRole("button", { name: "翻转正面" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "展开" }));
    expect(screen.getByRole("tab", { name: "展开" })).toHaveAttribute("aria-selected", "true");
    const scatteredCards = document.querySelectorAll('[data-scatter-card][data-scattering="true"]');
    expect(scatteredCards.length).toBeGreaterThan(0);

    // Clicking blank space in the expanded grid smoothly collapses back to 收起 (Fan Deck)
    const gridBackdrop = document.querySelector("[data-grid-backdrop]") as HTMLElement;
    await userEvent.click(gridBackdrop);
    expect(screen.getByRole("tab", { name: "收起" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(screen.getByRole("button", { name: "全屏展开" }));
    expect(screen.getByRole("button", { name: "退出全屏" })).toBeInTheDocument();
  });

  it("shows live progress bar even when backend percent is null and opens full clue drawer without side list clutter", async () => {
    mocks.getEvidenceCardTaskStatus.mockResolvedValue({
      status: "running",
      finished: false,
      statusText: "正在制作证据卡片",
      hint: "正在提取核心随机对照试验数据",
      canContinue: null,
      cardCount: 0,
      taskName: "秋水仙碱冠心病二级预防",
      progress: { total: null, done: null, processing: null, pending: null, abandoned: null, percent: null },
    });
    mocks.getEvidenceCardTaskTrace.mockResolvedValue({
      taskName: "秋水仙碱冠心病二级预防",
      globalStatus: "running",
      message: "",
      events: [
        { system: "clue_search", message: "检索 LoDoCo2 随机对照试验结果", status: "running", time: "2026-12-03T11:10:00Z" },
      ],
    });
    mocks.getEvidenceCardList.mockResolvedValue([]);

    renderAt("/app/evidence-cards/task-colchicine");

    expect(await screen.findByText(/STAGE 01 · 文献检索/)).toBeInTheDocument();
    expect(screen.getByText(/实时进度/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /查看完整线索轨迹（1）/ })).toBeInTheDocument();
  });

  it("enforces strictly monotonic progress that never shrinks backwards across polls", async () => {
    mocks.getEvidenceCardTaskStatus
      .mockResolvedValueOnce({
        status: "running",
        finished: false,
        statusText: "正在制作证据卡片",
        hint: "已完成指南检索",
        canContinue: null,
        cardCount: 0,
        taskName: "单调进度测试",
        progress: { total: 4, done: 2, processing: 1, pending: 1, abandoned: 0, percent: 60 },
      })
      .mockResolvedValueOnce({
        status: "running",
        finished: false,
        statusText: "正在制作证据卡片",
        hint: "继续解析线索",
        canContinue: null,
        cardCount: 0,
        taskName: "单调进度测试",
        progress: { total: 4, done: 1, processing: 1, pending: 2, abandoned: 0, percent: 25 },
      });
    mocks.getEvidenceCardTaskTrace.mockResolvedValue({
      taskName: "单调进度测试",
      globalStatus: "running",
      message: "",
      events: [],
    });
    mocks.getEvidenceCardList.mockResolvedValue([]);

    renderAt("/app/evidence-cards/task-monotonic");

    expect(await screen.findByText(/实时进度 60%/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(mocks.getEvidenceCardTaskStatus).toHaveBeenCalledTimes(2);
    });
    // Progress must NEVER shrink from 60% down to 25%
    expect(screen.getByText(/实时进度 60%/)).toBeInTheDocument();
    expect(screen.queryByText(/实时进度 25%/)).not.toBeInTheDocument();
  });

  it("places existing recorded cards straight into the spotlight gallery without animation, and animates only newly generated cards", async () => {
    mocks.getEvidenceCardTaskStatus.mockResolvedValue({
      status: "running",
      finished: false,
      statusText: "正在制作证据卡片",
      hint: "正在生成第二张证据卡片",
      canContinue: null,
      cardCount: 1,
      taskName: "高血压联合降压",
      progress: { total: 2, done: 1, processing: 1, pending: 0, abandoned: 0, percent: 50 },
    });
    mocks.getEvidenceCardTaskTrace.mockResolvedValue({
      taskName: "高血压联合降压",
      globalStatus: "running",
      message: "",
      events: [],
    });
    mocks.getEvidenceCardList
      .mockResolvedValueOnce([
        { id: "existing-1", title: "已有历史卡片一", score: 94, createTime: "2026-12-03T10:00:00Z" },
      ])
      .mockResolvedValueOnce([
        { id: "existing-1", title: "已有历史卡片一", score: 94, createTime: "2026-12-03T10:00:00Z" },
        { id: "live-2", title: "刚生成的实时卡片二", score: 98, createTime: "2026-12-03T10:03:00Z" },
      ]);

    renderAt("/app/evidence-cards/task-live-insert");

    const cardsRegion = await screen.findByRole("region", { name: "已生成证据卡片" });
    const existingBtn = await within(cardsRegion).findByRole("button", { name: /已有历史卡片一/ });
    // Existing recorded card is placed directly in the fan deck without the insert animation
    expect(existingBtn.closest(".evidence-vault-fan-card")).not.toHaveAttribute("data-inserting", "true");

    // Trigger next poll where a newly generated card arrives
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));

    const newCardBtn = await within(cardsRegion).findByRole("button", { name: /刚生成的实时卡片二/ });
    expect(newCardBtn.closest(".evidence-vault-fan-card")).toHaveAttribute("data-inserting", "true");
    expect(within(cardsRegion).getByText("新成卡")).toBeInTheDocument();
  });

  it("never fabricates or inflates AI QA scores (shows 待评分 for null and exact backend score otherwise)", async () => {
    mocks.getEvidenceCardTaskStatus.mockResolvedValue({
      status: "success",
      finished: true,
      statusText: "已完成",
      hint: "",
      canContinue: true,
      cardCount: 2,
      taskName: "真实评分校验",
      progress: { total: 2, done: 2, processing: 0, pending: 0, abandoned: 0, percent: 100 },
    });
    mocks.getEvidenceCardTaskTrace.mockResolvedValue({
      taskName: "真实评分校验",
      globalStatus: "completed",
      message: "",
      events: [],
    });
    mocks.getEvidenceCardList.mockResolvedValue([
      { id: "score-null", title: "尚未返回评分的卡片", score: null, createTime: "2026-12-03T10:00:00Z" },
      { id: "score-83", title: "真实 83 分卡片", score: 83, createTime: "2026-12-03T10:02:00Z" },
    ]);

    renderAt("/app/evidence-cards/task-real-scores");

    const cardsRegion = await screen.findByRole("region", { name: "已生成证据卡片" });
    expect(await within(cardsRegion).findByText("待评分")).toBeInTheDocument();
    expect(within(cardsRegion).queryByText("质检 95 分")).not.toBeInTheDocument();

    // Switch to the second card via Next button and verify exact real score 83
    await userEvent.click(within(cardsRegion).getByRole("button", { name: "下一张" }));
    expect(await within(cardsRegion).findByText("质检 83 分")).toBeInTheDocument();
    expect(within(cardsRegion).queryByText("质检 95 分")).not.toBeInTheDocument();

    // Verify 3-step AI QA score decomposition strictly sums to exact backend score across all 0..100
    expect(splitAiQaScore(null)).toBeNull();
    for (const total of [0, 37, 68, 83, 94, 96, 98, 99, 100]) {
      const steps = splitAiQaScore(total);
      expect(steps).not.toBeNull();
      const sum = (steps ?? []).reduce((acc, s) => acc + s.score, 0);
      expect(sum).toBe(total);
      for (const s of steps ?? []) {
        expect(s.score).toBeGreaterThanOrEqual(0);
        expect(s.score).toBeLessThanOrEqual(s.max);
      }
    }
  });

  it("opens a finished historical task from landing gallery and previews its real generated cards without playing demo animation", async () => {
    mocks.getRunningEvidenceCardTasks.mockResolvedValue({
      running: [],
      finished: [
        {
          taskId: "task-history-1",
          title: "历史房颤抗凝循证",
          keyword: "历史房颤抗凝循证",
          status: "completed",
          startTime: "2026-12-02T09:00:00Z",
          cardCount: 1,
          group: "finished",
        },
      ],
      counts: { running: 0, finished: 1 },
      truncated: false,
    });
    mocks.getEvidenceCardTaskStatus.mockResolvedValue({
      status: "success",
      finished: true,
      statusText: "已完成",
      hint: "",
      canContinue: true,
      cardCount: 1,
      taskName: "历史房颤抗凝循证",
      progress: { total: 1, done: 1, processing: 0, pending: 0, abandoned: 0, percent: 100 },
    });
    mocks.getEvidenceCardTaskTrace.mockResolvedValue({
      taskName: "历史房颤抗凝循证",
      globalStatus: "completed",
      message: "",
      events: [],
    });
    mocks.getEvidenceCardList.mockResolvedValue([
      { id: "hist-card-1", title: "DOAC 优于华法林的核心证据", score: 97, createTime: "2026-12-02T09:05:00Z" },
    ]);
    mocks.getEvidenceCardDetail.mockResolvedValue({
      id: "hist-card-1",
      title: "DOAC 优于华法林的核心证据",
      cardName: "DOAC 优于华法林的核心证据",
      score: 97,
      createTime: "2026-12-02T09:05:00Z",
      markdown: "真实历史卡片正文：DOAC 显著降低颅内出血风险。",
      knowledgeMarkdown: "",
      wechat: "",
      xiaohongshu: "",
      baijiahao: "",
      toutiao: "",
      zsxq: "",
      zhihu: "",
      raw: { markdown: "真实历史卡片正文：DOAC 显著降低颅内出血风险。" },
    });

    renderAt("/app/evidence-cards");

    const landingDeck = await screen.findByRole("region", { name: "扇形卡片叠层" });
    const historyTaskBtn = await within(landingDeck).findByRole("button", { name: /历史房颤抗凝循证/ });
    await userEvent.click(historyTaskBtn);

    const cardsRegion = await screen.findByRole("region", { name: "已生成证据卡片" });
    const historyCardBtn = await within(cardsRegion).findByRole("button", { name: /DOAC 优于华法林的核心证据/ });
    expect(historyCardBtn.closest(".evidence-vault-fan-card")).not.toHaveAttribute("data-inserting", "true");

    await userEvent.click(historyCardBtn);
    expect(await screen.findByText(/真实历史卡片正文：DOAC 显著降低颅内出血风险/)).toBeInTheDocument();
  });
});
