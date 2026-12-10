import { describe, expect, it } from "vitest";
import {
  buildEvidenceCardControlPanels,
  filterEvidenceCards,
  getGeneratedCardStyles,
  getStopVerificationDecision,
  mergeEvidenceCardTasks,
  normalizeEvidenceCardEvents,
  normalizeEvidenceCardSubmission,
  normalizeEvidenceCardTaskStatus,
  normalizeRunningTaskList,
} from "./evimedEvidenceCardsClient";

describe("evimedEvidenceCardsClient pure models", () => {
  it("normalizes all 4 submission outcomes including cancelling and reused", () => {
    expect(
      normalizeEvidenceCardSubmission({
        code: 200,
        data: { task_id: "task-1", keyword: "高血压", status: "running" },
      }),
    ).toMatchObject({
      result: "success",
      taskId: "task-1",
      keyword: "高血压",
    });

    expect(
      normalizeEvidenceCardSubmission({
        code: 200,
        status: "cancelling",
        data: { task_id: "task-2", status: "cancelling" },
      }),
    ).toMatchObject({
      result: "cancelling",
      taskId: "task-2",
    });

    expect(
      normalizeEvidenceCardSubmission({
        code: 200,
        status: "reused",
        data: { task_id: "task-3", keyword: "房颤" },
      }),
    ).toMatchObject({
      result: "reused",
      taskId: "task-3",
    });
  });

  it("normalizes task status progress, finished flag, and stop-pending semantics", () => {
    const running = normalizeEvidenceCardTaskStatus({
      code: 200,
      data: {
        status: "running",
        task_name: "速效救心丸",
        card_count: 3,
        progress: { total: 10, done: 5, percent: 50 },
      },
    });
    expect(running.status).toBe("running");
    expect(running.finished).toBe(false);
    expect(running.cardCount).toBe(3);
    expect(running.progress.percent).toBe(50);

    const finished = normalizeEvidenceCardTaskStatus({
      code: 200,
      data: { status: "completed", card_count: 8, can_continue: true },
    });
    expect(finished.status).toBe("success");
    expect(finished.finished).toBe(true);
    expect(finished.canContinue).toBe(true);
  });

  it("splits events into clue-discovery and card-generation control panels", () => {
    const events = normalizeEvidenceCardEvents([
      { system: "clue_search", message: "检索 PubMed 高血压指南", status: "running", time: "2026-12-02T10:00:00Z" },
      { system: "card_writer", message: "生成第 1 张证据卡片", status: "done", time: "2026-12-02T10:01:00Z" },
    ]);
    const panels = buildEvidenceCardControlPanels(events);
    expect(panels).toHaveLength(2);
    expect(panels[0].key).toBe("clue");
    expect(panels[0].count).toBe(1);
    expect(panels[1].key).toBe("card");
    expect(panels[1].count).toBe(1);
  });

  it("filters cards case-insensitively and merges running + finished tasks cleanly", () => {
    const filtered = filterEvidenceCards(
      [
        { id: "c1", title: "GLP-1 心血管获益", score: 96, createTime: "" },
        { id: "c2", title: "二甲双胍肾功能监测", score: 88, createTime: "" },
      ],
      "glp-1",
    );
    expect(filtered.map((c) => c.id)).toEqual(["c1"]);

    const list = normalizeRunningTaskList({
      code: 200,
      data: {
        running: [{ task_id: "t1", keyword: "高血压", status: "running" }],
        finished: [{ task_id: "t2", keyword: "房颤", status: "completed", card_count: 5 }],
      },
    });
    const merged = mergeEvidenceCardTasks(list.running, list.finished);
    expect(merged.map((t) => t.taskId)).toEqual(["t1", "t2"]);
  });

  it("decides stop verification accurately across running presence and max attempts", () => {
    expect(
      getStopVerificationDecision({
        taskId: "t1",
        tasks: [{ taskId: "t2", title: "x", keyword: "x", status: "running", startTime: "", cardCount: null, group: "running" }],
        attempt: 1,
        missingCount: 1,
        maxAttempts: 5,
      }),
    ).toMatchObject({ state: "resolved" });

    expect(
      getStopVerificationDecision({
        taskId: "t1",
        tasks: [{ taskId: "t1", title: "x", keyword: "x", status: "stopping", startTime: "", cardCount: null, group: "running" }],
        attempt: 2,
        missingCount: 0,
        maxAttempts: 5,
      }),
    ).toMatchObject({ state: "retry", nextAttempt: 3 });

    expect(
      getStopVerificationDecision({
        taskId: "t1",
        tasks: [{ taskId: "t1", title: "x", keyword: "x", status: "stopping", startTime: "", cardCount: null, group: "running" }],
        attempt: 4,
        missingCount: 0,
        maxAttempts: 5,
      }),
    ).toMatchObject({ state: "pending" });
  });

  it("extracts all 7 platform styles with cover/page images and deduplicated Xiaohongshu tags", () => {
    const styles = getGeneratedCardStyles({
      id: "card-1",
      title: "高血压指南解读",
      markdown: "# EviMed 主文",
      wechat: "微信排版正文",
      wechat_cover: "/api/evimed-evidence-cards/asset?path=wechat.png",
      xiaohongshu: "小红书笔记正文",
      xiaohongshu_cover: "/api/evimed-evidence-cards/asset?path=xhs-cover.png",
      xiaohongshu_img: [
        "/api/evimed-evidence-cards/asset?path=xhs-cover.png",
        "/api/evimed-evidence-cards/asset?path=xhs-p2.png",
      ],
      xiaohongshu_tags: ["#高血压", "高血压", "指南解读"],
      baijiahao: "百家号正文",
      toutiao: "今日头条正文",
      zsxq: "知识星球正文",
      zhihu: "知乎正文",
      raw: {
        markdown: "# EviMed 主文",
        wechat: "微信排版正文",
        wechat_cover: "/api/evimed-evidence-cards/asset?path=wechat.png",
        xiaohongshu: "小红书笔记正文",
        xiaohongshu_cover: "/api/evimed-evidence-cards/asset?path=xhs-cover.png",
        xiaohongshu_img: [
          "/api/evimed-evidence-cards/asset?path=xhs-cover.png",
          "/api/evimed-evidence-cards/asset?path=xhs-p2.png",
        ],
        xiaohongshu_tags: ["#高血压", "高血压", "指南解读"],
        baijiahao: "百家号正文",
        toutiao: "今日头条正文",
        zsxq: "知识星球正文",
        zhihu: "知乎正文",
      },
    });

    expect(styles).toHaveLength(7);
    expect(styles.every((style) => style.available)).toBe(true);
    const xhs = styles.find((style) => style.key === "xiaohongshu");
    expect(xhs?.images).toHaveLength(2);
    expect(xhs?.tags).toEqual(["高血压", "指南解读"]);
  });
});
