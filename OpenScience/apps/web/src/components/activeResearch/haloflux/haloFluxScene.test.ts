import { describe, expect, it } from "vitest";
import { emptyObservation, foldObservation, type Observation } from "@/lib/researchObservation";
import type { RunStreamEvent } from "@/lib/runEvents";
import type { ResearchTeamStep } from "@/lib/researchTeamClient";
import { previewScene, researchScene, type SceneInput } from "./haloFluxScene";
import { STEP_COLOR } from "./haloResearch";

const T0 = Date.parse("2026-12-02T01:00:00Z");
const frame = (seq: number, event: Record<string, unknown>, extra: Record<string, unknown> = {}): RunStreamEvent =>
  ({ seq, type: "run/event", time: new Date(T0 + seq * 1000).toISOString(), event, ...extra });
const steps = (current: number): ResearchTeamStep[] => ["证据", "方案", "数据", "分析", "复核", "撰写", "审稿", "结题"].map((label, index) => ({
  id: String(index), label, code: "X", count: index <= current ? index + 1 : 0, summary: index === 3 ? "3 项分析" : "",
  state: index < current ? "done" : index === current ? "current" : "waiting",
}));

function round(frames: RunStreamEvent[]): Observation {
  const model = emptyObservation();
  for (const item of frames) foldObservation(model, item);
  return model;
}

const NB = "/opt/evimed/socket/presets/evimed-universal/skills/core/research-team/notebook.py";
const base = (over: Partial<SceneInput> = {}): SceneInput => ({
  title: "核验风险比", status: "实时", clock: "00:03:00", live: true, starting: false, active: true, quietSince: null,
  model: round([
    frame(1, { type: "tool/call", callId: "a", tool: "web_search", input: { query: "SGLT2 heart failure" } }),
    frame(2, { type: "tool/result", callId: "a", status: "ok", output: "10 results", durationMs: 800 }),
    frame(3, { type: "tool/call", callId: "b", tool: "bash", input: { command: `cd /workspace && python3 ${NB} run --id R5 --purpose "四种区间构造的对照" --script analysis/t.py` } }),
  ]),
  stage: "analysis", steps: steps(3), sessionLabel: () => null,
  metrics: { requests: 12, tokensIn: 30_000, tokensOut: 1_500, toolTotal: 3, cost: 0.42 },
  notebook: { findings: 3, verified: 2, analyses: 4, reproduced: 3, report: { stated: 23, untraced: 1, version: 2 }, reviews: 1, issues: 3, amendments: 1, planned: true },
  pinned: null, startedMs: T0, endedMs: null, now: T0 + 70_000, ...over,
});

describe("the research console's scene", () => {
  it("with no 课题: eight quiet stations, an empty ring, nothing moving and no panel content", () => {
    const scene = previewScene();
    expect(scene.idle).toBe(true);
    expect(scene.energy).toBe(0);
    expect(scene.ops).toEqual([]);
    expect(scene.steps.map(step => [step.label, step.state])).toEqual(["证据", "方案", "数据", "分析", "复核", "撰写", "审稿", "结题"].map(label => [label, "waiting"]));
    expect(scene.steps[0].code).toBe("EVIDENCE");
    expect(STEP_COLOR).toHaveLength(8);
    expect(scene.feed).toEqual([]);
    expect(scene.checks).toEqual([]);
  });

  it("puts one ring card per operation, numbered in order, in the step of the member whose work it is, in words", () => {
    const scene = researchScene(base());
    expect(scene.ops.map(op => [op.n, op.step, op.label, op.who, op.state])).toEqual([
      [1, 0, "网页搜索", "情报", "done"],
      [2, 3, "运行分析", "统计", "running"],
    ]);
    expect(scene.ops[1].detail).toBe("R5 · 四种区间构造的对照");
    expect(scene.total).toBe(2);
  });

  it("says what is under way, who does it and since when; the current station names who is working there", () => {
    const scene = researchScene(base());
    expect(scene.status.big).toBe("分析 · 统计正在运行分析 R5 · 四种区间构造的对照");
    expect(scene.status.small).toMatch(/^第 2 项操作 · 已 /);
    expect(scene.steps[3]).toMatchObject({ state: "current", working: ["统计"], note: "3 项分析" });
    expect(scene.energy).toBe(1);
    expect(scene.idle).toBe(false);
  });

  it("with nothing under way and nothing coming, says how long the model has been silent instead of 「实时」", () => {
    const model = round([frame(1, { type: "tool/call", callId: "a", tool: "web_search", input: { query: "x" } }), frame(2, { type: "tool/result", callId: "a", status: "ok", output: "" })]);
    const scene = researchScene(base({ model, active: false, quietSince: T0 + 2_000, now: T0 + 102_000 }));
    expect(scene.status.big).toBe("等待模型响应");
    expect(scene.status.small).toMatch(/^已 1 分 40 秒/);
    expect(scene.model.mode).toBe("wait");
    expect(scene.energy).toBeLessThan(0.5);
  });

  it("is still when the round has ended, and says where the research stopped", () => {
    const scene = researchScene(base({ live: false, active: false, status: "已停止", endedMs: T0 + 60_000 }));
    expect(scene.idle).toBe(true);
    expect(scene.energy).toBe(0);
    expect(scene.status).toEqual({ big: "本轮已结束 · 共 2 项操作", small: "停在：分析" });
    expect(scene.steps.every(step => step.working.length === 0)).toBe(true);
  });

  it("while a runtime comes up says so, and counts the time", () => {
    const scene = researchScene(base({ live: false, active: false, starting: true, model: emptyObservation(), startedMs: T0, now: T0 + 12_000 }));
    expect(scene.status).toEqual({ big: "正在启动运行环境", small: "已 12 秒" });
    expect(scene.idle).toBe(false);
  });

  it("the panels read facts: the feed in words, each member's work, the notebook's checks and the model's numbers", () => {
    const scene = researchScene(base());
    expect(scene.feed.map(line => `${line.code} ${line.text} · ${line.who}`)).toEqual(["证据 网页搜索 “SGLT2 heart failure” · 情报", "分析 运行分析 R5 · 四种区间构造的对照 · 统计"]);
    expect(scene.team.find(member => member.label === "统计")).toMatchObject({ working: true, state: "进行中" });
    expect(scene.team.find(member => member.label === "审稿")).toMatchObject({ working: false, state: "待命" });
    expect(scene.checks.map(check => [check.label, check.value, check.tone])).toEqual([
      ["研究方案", "已写定 · 修订 1 次", "ok"], ["发现核对", "2/3", "warn"], ["独立重跑一致", "3/4", "none"], ["报告数字", "22/23", "warn"], ["审稿", "1 次 · 3 条意见", "ok"],
    ]);
    expect(scene.model.rows.map(row => row.value)).toEqual(["12 次", "3万", "1,500", "0.42 灵豆"]);
  });

  it("an unreported count is 「—」, never 0", () => {
    const scene = researchScene(base({ metrics: { requests: null, tokensIn: null, tokensOut: null, toolTotal: 0, cost: null }, notebook: null }));
    expect(scene.kpis.map(kpi => kpi.value)).toEqual(["—", "—", "—", "—", "—", "—"]);
    expect(scene.checks).toEqual([]);
  });

  it("a shell command is said by the program it runs, never as the command line", () => {
    const model = round([
      frame(1, { type: "tool/call", callId: "a", tool: "bash", input: { command: "cd /workspace/research/rt-1 && ls -la runs/R2" } }),
      frame(2, { type: "tool/call", callId: "b", tool: "bash", input: { command: "cd /workspace && /opt/evimed/venv/bin/python3 analysis/verify_rr.py --x 1" } }),
      frame(3, { type: "tool/call", callId: "c", tool: "bash", input: { command: "python3 - <<'PY'\nprint(1)\nPY" } }),
      frame(4, { type: "tool/call", callId: "d", tool: "bash", input: { command: "mkdir -p rc && cp -r a b" } }),
    ]);
    const scene = researchScene(base({ model }));
    expect(scene.ops.map(op => `${op.label}${op.detail ? ` ${op.detail}` : ""}`)).toEqual(["查看文件", "运行脚本 verify_rr.py", "运行代码", "整理文件"]);
    expect(scene.ops.every(op => !op.detail.includes("/workspace"))).toBe(true);
  });

  it("an operation that settles or starts is a beat; a handed-over file is a burst", () => {
    const first = researchScene(base());
    const settled = researchScene(base({ model: round([frame(3, { type: "tool/call", callId: "b", tool: "present", input: { path: "report.md" } }), frame(4, { type: "tool/result", callId: "b", status: "ok", output: "ok" })]) }));
    expect(first.pulse?.kind).toBe("call");
    expect(settled.pulse?.kind).toBe("deliver");
    expect(settled.pulse?.key).not.toBe(first.pulse?.key);
  });
});
