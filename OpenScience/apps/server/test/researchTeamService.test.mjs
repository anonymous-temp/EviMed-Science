import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm, mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { unzipSync } from "fflate";
import { researchTeamMetricFamilies } from "../src/researchTeamMetrics.mjs";
import { createResearchTeamRoutes } from "../src/researchTeamRoutes.mjs";
import { RESEARCH_TEAM_ROUTES, ResearchTeams, isResearchTeamRun } from "../src/researchTeamService.mjs";

const T0 = Date.UTC(2026, 10, 30, 10, 0);
const iso = (ms) => new Date(ms).toISOString();

/** A research team's world, with every outside thing it acts through written down. */
async function world({ limits = {}, changes = [], startWaitMs = 8_000, gate = null } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "team-"));
  const project = { id: "p", userId: "u", workspaceDir: dir };
  const docs = new Map();
  const calls = { dispatch: [], steer: [], cancel: [], notify: [], changes: [] };
  const state = { now: T0, runs: [], changes };
  const documents = {
    get: async (_, __, id, { includeDeleted = false } = {}) => { const doc = docs.get(id); return doc && (includeDeleted || !doc.deletedAt) ? doc : null; },
    remove: async (_, __, id, revision) => { const doc = docs.get(id); assert.equal(doc.revision, revision); const saved = { ...doc, revision: revision + 1, deletedAt: iso(state.now) }; docs.set(id, saved); return saved; },
    restore: async (_, __, id, revision) => { const doc = docs.get(id); assert.equal(doc.revision, revision); const saved = { ...doc, revision: revision + 1, deletedAt: null }; docs.set(id, saved); return saved; },
    put: async (_, __, id, payload, { expectedRevision }) => {
      const had = docs.get(id);
      if (had?.deletedAt && expectedRevision === 0) { const error = new Error("conflict"); error.status = 409; throw error; }
      if ((had?.revision ?? 0) !== expectedRevision) { const error = new Error("conflict"); error.status = 409; throw error; }
      const saved = { id, payload, revision: expectedRevision + 1 };
      docs.set(id, saved);
      return saved;
    },
    list: async () => ({ items: [...docs.values()].filter((doc) => !doc.deletedAt) }),
  };
  const database = {
    query: async (sql, params) => {
      if (sql.includes("payload->>'sessionId' = $3")) return { rows: [...docs.values()].filter((doc) => doc.payload.sessionId === params[2]).map((doc) => ({ id: doc.id })) };
      return { rows: [...docs.values()].filter((doc) => !doc.deletedAt && (doc.payload.status === "active" || doc.payload.status === "starting" || (doc.payload.status === "finished" && doc.payload.watch?.enabled))).map((doc) => ({ user_id: "u", project_id: "p", id: doc.id })) };
    },
  };
  const teams = new ResearchTeams({
    documents, database, agentRuns: { list: async () => state.runs },
    store: { userById: async () => ({ id: "u" }), requireProject: async () => project },
    dispatchRound: async (_, round) => {
      calls.dispatch.push(round);
      if (gate) await gate(round);
      const run = { id: `run${state.runs.length + 1}`, sessionId: round.sessionId, status: "running", effectiveRouteReason: round.route, startedAt: iso(state.now), automated: !round.attended };
      state.runs.push(run);
      return run;
    },
    steerRound: async (_, run, text) => { calls.steer.push({ run: run.id, text }); },
    cancelRound: async (_, run) => { calls.cancel.push(run.id); },
    sourceChanges: async (identifiers, since) => { calls.changes.push({ identifiers, since }); return state.changes; },
    notify: async (_, item) => { calls.notify.push(item); },
    sessionBusy: async () => state.busy === true,
    runCosts: async (_, runs) => new Map(runs.filter((run) => state.costs?.has(run.id)).map((run) => [run.id, state.costs.get(run.id)])),
    limits: { roundGapMs: 10_000, maxQuietRounds: 3, maxCny: 50, maxRounds: 40, reviveAttempts: 3, reviveBackoffMs: [30_000, 300_000, 900_000], watchIntervalMs: 30 * 86_400_000, tickMs: 15_000, ...limits },
    startWaitMs,
    now: () => new Date(state.now),
  });
  /** End the running round as `status`, `ms` after it started, and move the clock past the gap. */
  const finish = (over = {}) => {
    const run = state.runs.at(-1);
    Object.assign(run, { status: "succeeded", finishedAt: iso(state.now + 60_000), usage: { costCny: 0.5 }, ...over });
    state.now += 60_000 + 11_000;
    return run;
  };
  const notebook = async (team) => path.join(dir, "research", team.id, "notebook.jsonl");
  const write = async (team, entry) => appendFile(await notebook(team), `${JSON.stringify({ v: 1, at: iso(state.now), ...entry })}\n`);
  return { teams, project, state, calls, docs, finish, notebook, write, dir, close: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) };
}

const start = (w, over = {}) => w.teams.create(w.project, { title: "核验 SGLT2 抑制剂心衰住院的 Meta 分析", kind: "verification", requestId: "req-00000001", ...over });

/** A notebook that is closed: a finding re-run, a deliverable reviewed. */
async function closeNotebook(w, team, { source = "doi:10.1/trial" } = {}) {
  const at = (minutes) => iso(w.state.now + minutes * 1000);
  const lines = [
    { id: "E2", kind: "plan", question: "q", hypotheses: ["h"], target: "t", design: "d", data: ["x"], methods: ["m"], falsification: ["f"], successCriterion: "s", at: at(1) },
    { id: "E3", kind: "run", runId: "R1", interpreter: "python", script: `research/${team.id}/a.py`, results: { path: `research/${team.id}/runs/R1/results.json` }, exitCode: 0, at: at(2) },
    { id: "E4", kind: "finding", findingId: "F1", statement: "HR 0.79", findingKind: "reproduced", runs: ["R1"], numbers: [{ label: "HR", value: 0.79, run: "R1", key: "hr", matches: true }], sources: [{ id: source }], falsification: { criterion: "f", outcome: "supported" }, at: at(3) },
    { id: "E5", kind: "check", check: "rerun", run: "R1", outcome: "identical", at: at(4) },
    { id: "E6", kind: "deliverable", path: `research/${team.id}/report.md`, title: "核验报告", at: at(5) },
    { id: "E7", kind: "review", path: `research/${team.id}/review.md`, issues: 1, at: at(6) },
    { id: "E8", kind: "close", summary: "done", at: at(7) },
  ];
  for (const line of lines) await w.write(team, line);
  await mkdir(path.join(w.dir, "research", team.id, "runs/R1"), { recursive: true });
  await writeFile(path.join(w.dir, "research", team.id, "runs/R1/results.json"), JSON.stringify({ hr: 0.7912, lower: 0.71, upper: 0.88 }));
  await writeFile(path.join(w.dir, "research", team.id, "report.md"), "合并风险比 HR 0.79（95% CI 0.71–0.88）。\n");
}

test("a research starts with the person's question as the notebook's first line and their words as its first round", async () => {
  const w = await world();
  try {
    const team = await start(w);
    assert.match(team.id, /^rt-[a-f0-9]{14}$/);
    const [first] = (await readFile(await w.notebook(team), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual({ id: first.id, kind: first.kind, by: first.by, text: first.text, type: first.type }, { id: "E1", kind: "question", by: "pi", text: "核验 SGLT2 抑制剂心衰住院的 Meta 分析", type: "verification" });
    const [round] = w.calls.dispatch;
    assert.equal(round.route, RESEARCH_TEAM_ROUTES.start);
    assert.equal(round.attended, true);
    assert.equal(round.text, "核验 SGLT2 抑制剂心衰住院的 Meta 分析");
    assert.match(round.system, new RegExp(`research/${team.id}`));
    assert.match(round.system, /research-team/);
    assert.equal(team.watch.enabled, true, "a verification is tracked unless the person says otherwise");
    assert.equal(team.stage, "evidence");
    const again = await start(w);
    assert.equal(again.id, team.id);
    assert.equal(w.calls.dispatch.length, 1, "the same request is the same research, started once");
  } finally { await w.close(); }
});

test("a round that ended starts the next, told what the notebook says is left, after the gap", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await w.write(team, { id: "E2", kind: "plan", question: "q", hypotheses: ["h"], target: "t", design: "d", data: ["x"], methods: ["m"], falsification: ["f"], successCriterion: "s" });
    const run = w.finish();
    await w.teams.observeRound(w.project, run);
    assert.equal(w.calls.dispatch.length, 2);
    const next = w.calls.dispatch[1];
    assert.equal(next.route, RESEARCH_TEAM_ROUTES.round);
    assert.equal(next.attended, false);
    assert.equal(next.text, "继续推进这项课题。");
    assert.match(next.system, /stage data/);
    assert.match(next.system, /notebook\.py data/);
    assert.ok(isResearchTeamRun(w.state.runs.at(-1)));
  } finally { await w.close(); }
});

test("three rounds in a row that add nothing to the notebook pause the research, and the person hears why", async () => {
  const w = await world();
  try {
    const team = await start(w);
    for (let round = 0; round < 3; round += 1) await w.teams.observeRound(w.project, w.finish());
    const { payload } = w.docs.get(team.id);
    assert.equal(payload.status, "paused");
    assert.equal(payload.reason, "no_progress");
    assert.equal(w.calls.dispatch.length, 3, "the start and two rounds; the third quiet one pauses it");
    assert.equal(w.calls.notify.at(-1).title, "课题已暂停");
    assert.match(w.calls.notify.at(-1).body, /连续 3 轮没有新的进展/);
  } finally { await w.close(); }
});

test("past its spend limit a research is paused", async () => {
  const w = await world({ limits: { maxCny: 1 } });
  try {
    const team = await start(w);
    await w.write(team, { id: "E2", kind: "note", text: "x" });
    await w.teams.observeRound(w.project, w.finish({ usage: { costCny: 1.2 } }));
    assert.equal(w.docs.get(team.id).payload.reason, "budget");
    assert.match(w.calls.notify.at(-1).body, /花费上限/);
  } finally { await w.close(); }
});

test("a round's cost comes from the usage ledger, where the run ledger keeps none, and the spend limit holds on it", async () => {
  // 2026-12-03: listed runs carry no usage, so every 课题 read ¥0 and the limit could never pause one.
  const w = await world({ limits: { maxCny: 1 } });
  try {
    const team = await start(w);
    await w.write(team, { id: "E2", kind: "note", text: "x" });
    const run = w.state.runs.at(-1);
    w.state.costs = new Map([[run.id, 1.2]]);
    await w.teams.observeRound(w.project, w.finish());
    assert.equal(w.docs.get(team.id).payload.reason, "budget");
    const listed = (await w.teams.list(w.project)).find((item) => item.id === team.id);
    assert.equal(listed.spendCny, 1.2);
  } finally { await w.close(); }
});

test("a closed notebook finishes the research and starts nothing more", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await closeNotebook(w, team);
    await w.teams.observeRound(w.project, w.finish());
    assert.equal(w.docs.get(team.id).payload.status, "finished");
    assert.equal(w.calls.dispatch.length, 1);
    assert.equal(w.calls.notify.at(-1).title, "课题完成了");
    const whole = await w.teams.get(w.project, team.id);
    assert.equal(whole.notebook.complete, true);
    assert.equal(whole.notebook.deliverables[0].numbers.tone, "ok");
    assert.equal(whole.notebook.findings[0].verified, true);
  } finally { await w.close(); }
});

test("a round the platform ended is taken up after its backoff; a failure going on would not mend waits for the person", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await w.teams.observeRound(w.project, w.finish({ status: "failed", errorCode: "runtime_stopped" }));
    assert.equal(w.calls.dispatch.length, 1, "inside the first backoff nothing is sent");
    w.state.now += 30_000;
    await w.teams.tick();
    assert.equal(w.calls.dispatch.length, 2);
    assert.match(w.calls.dispatch[1].system, /interrupted by the platform/);
    await w.teams.observeRound(w.project, w.finish({ status: "failed", errorCode: "insufficient_credits" }));
    assert.equal(w.docs.get(team.id).payload.status, "interrupted");
    assert.equal(w.calls.notify.at(-1).title, "课题中断了");
  } finally { await w.close(); }
});

test("a round is not sent while the kernel is still at work on the session's earlier turn, and waiting spends no revive", async () => {
  // Lab, 2026-12-02: after a control-plane restart the ledger closed the round while the kernel went on with it; the next
  // round queued behind it and recorded nothing of its own.
  const w = await world();
  try {
    const team = await start(w);
    await w.teams.observeRound(w.project, w.finish({ status: "failed", errorCode: "runtime_stopped" }));
    w.state.now += 30_000;
    w.state.busy = true;
    await w.teams.tick(); await w.teams.ticking;
    await w.teams.tick(); await w.teams.ticking;
    assert.equal(w.calls.dispatch.length, 1, "nothing is queued behind the kernel's own turn");
    assert.equal(Number(w.docs.get(team.id).payload.revive?.attempts ?? 0), 0, "waiting is not a revive attempt");
    w.state.busy = false;
    await w.teams.tick(); await w.teams.ticking;
    assert.equal(w.calls.dispatch.length, 2, "the next pass sends it once the session is idle");
  } finally { await w.close(); }
});

test("pause holds the next round, resume sends one, stop stops the round going", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await w.teams.pause(w.project, team.id);
    await w.write(team, { id: "E2", kind: "note", text: "x" });
    await w.teams.observeRound(w.project, w.finish());
    assert.equal(w.calls.dispatch.length, 1);
    await w.teams.resume(w.project, team.id);
    assert.equal(w.calls.dispatch.length, 2);
    await w.teams.stopTeam(w.project, team.id);
    assert.deepEqual(w.calls.cancel, ["run2"]);
    assert.equal(w.docs.get(team.id).payload.status, "stopped");
  } finally { await w.close(); }
});

test("the person's note reaches the round at work, or starts one in their words", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await w.teams.note(w.project, team.id, "主要结局改成全因死亡");
    assert.deepEqual(w.calls.steer, [{ run: "run1", text: "主要结局改成全因死亡" }]);
    w.finish();
    await w.teams.note(w.project, team.id, "再加上 2025 年的两项试验");
    const round = w.calls.dispatch.at(-1);
    assert.equal(round.route, RESEARCH_TEAM_ROUTES.note);
    assert.equal(round.attended, true);
    assert.equal(round.text, "再加上 2025 年的两项试验");
  } finally { await w.close(); }
});

test("持续跟踪: a recorded change to a cited source opens a closed research again for an update round", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await closeNotebook(w, team);
    await w.teams.observeRound(w.project, w.finish());
    assert.equal(w.docs.get(team.id).payload.status, "finished");
    await w.teams.tick();
    assert.equal(w.calls.dispatch.length, 1, "nothing changed and the interval has not passed");
    assert.deepEqual(w.calls.changes.at(-1).identifiers, ["doi:10.1/trial"]);
    w.state.changes = ["doi:10.1/trial: retraction (2026-12-01)"];
    await w.teams.tick();
    assert.equal(w.docs.get(team.id).payload.status, "finished", "a tracked research looks for changes once an hour, not at every pass");
    w.state.now += 60 * 60_000;
    await w.teams.tick();
    const { payload } = w.docs.get(team.id);
    assert.equal(payload.status, "active");
    assert.equal(payload.reason, "source_changed");
    assert.equal(w.calls.dispatch.at(-1).route, RESEARCH_TEAM_ROUTES.update);
    assert.match(w.calls.dispatch.at(-1).system, /retraction/);
    assert.equal(w.calls.notify.at(-1).title, "课题的证据有变化");
    const reopened = await w.teams.get(w.project, team.id);
    assert.equal(reopened.notebook.complete, false);
    assert.equal(reopened.notebook.stage, "update");
  } finally { await w.close(); }
});

test("持续跟踪 off leaves a closed research closed; on, its interval opens it", async () => {
  const w = await world();
  try {
    const team = await start(w, { watch: false });
    await closeNotebook(w, team);
    await w.teams.observeRound(w.project, w.finish());
    w.state.now += 31 * 86_400_000;
    await w.teams.tick();
    assert.equal(w.docs.get(team.id).payload.status, "finished");
    await w.teams.setWatch(w.project, team.id, true);
    w.state.now += 60 * 60_000;
    await w.teams.tick();
    assert.equal(w.docs.get(team.id).payload.reason, "scheduled_update");
  } finally { await w.close(); }
});

test("a file outside the research's own directory is not served", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await writeFile(path.join(w.dir, "secret.txt"), "no");
    await assert.rejects(() => w.teams.file(w.project, team.id, "secret.txt"), { code: "research_file_not_found" });
    await assert.rejects(() => w.teams.file(w.project, team.id, `research/${team.id}/../../secret.txt`), { code: "research_file_not_found" });
    const { text } = await w.teams.file(w.project, team.id, `research/${team.id}/notebook.jsonl`);
    assert.match(text, /question/);
  } finally { await w.close(); }
});

test("发起课题 answers 「正在启动」 while a cold runtime takes its first round, and the driver sends no second round meanwhile", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const w = await world({ startWaitMs: 20, gate: (round) => (round.route === RESEARCH_TEAM_ROUTES.start ? held : undefined) });
  try {
    const team = await start(w);
    assert.equal(team.status, "starting", "the page shows the 课题 at once");
    await w.teams.tick(); await w.teams.ticking;
    assert.equal(w.calls.dispatch.length, 1, "the driver leaves a 课题 being started alone (the race of 2026-12-02)");
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(w.docs.get(team.id).payload.status, "active");
  } finally { await w.close(); }
});

test("a first round refused at once leaves no 课题 and no notebook behind; one that fails later is shown interrupted with why", async () => {
  const refuse = (code) => () => { const error = new Error("refused"); error.code = code; throw error; };
  const w = await world({ gate: refuse("credits_exhausted") });
  try {
    await assert.rejects(start(w), /refused/);
    assert.equal([...w.docs.values()].filter((doc) => !doc.deletedAt).length, 0);
    await assert.rejects(readFile(path.join(w.dir, "research", [...w.docs.keys()][0], "notebook.jsonl"), "utf8"), /ENOENT/);
  } finally { await w.close(); }
  let fail;
  const late = new Promise((_, reject) => { fail = reject; });
  late.catch(() => {});
  const v = await world({ startWaitMs: 20, gate: () => late });
  try {
    const team = await start(v);
    assert.equal(team.status, "starting");
    const error = new Error("runtime"); error.code = "runtime_unavailable";
    fail(error);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual({ status: v.docs.get(team.id).payload.status, reason: v.docs.get(team.id).payload.reason }, { status: "interrupted", reason: "runtime_unavailable" });
    assert.equal(v.calls.notify.at(-1).title, "课题没能启动");
  } finally { await v.close(); }
});

test("a start that died with the process is taken up by the driver after its grace", async () => {
  const w = await world({ startWaitMs: 20, gate: (round) => (round.route === RESEARCH_TEAM_ROUTES.start ? new Promise(() => {}) : undefined) });
  try {
    const team = await start(w);
    w.teams.sending.clear();
    w.state.now += 3 * 60_000;
    await w.teams.tick(); await w.teams.ticking;
    assert.equal(w.calls.dispatch.at(-1).route, RESEARCH_TEAM_ROUTES.round);
    assert.equal(w.docs.get(team.id).payload.status, "active");
  } finally { await w.close(); }
});

test("删除 stops the round going and takes the 课题 off the page; 撤销 brings it back stopped, with its files kept", async () => {
  const w = await world();
  try {
    const team = await start(w);
    assert.deepEqual(await w.teams.remove(w.project, team.id), { id: team.id, deleted: true });
    assert.deepEqual(w.calls.cancel, ["run1"]);
    assert.deepEqual(await w.teams.list(w.project), []);
    await assert.rejects(w.teams.get(w.project, team.id), /unavailable/);
    await readFile(await w.notebook(team), "utf8");
    const back = await w.teams.restore(w.project, team.id);
    assert.equal(back.status, "stopped");
    assert.equal((await w.teams.list(w.project)).length, 1);
    await w.teams.tick(); await w.teams.ticking;
    assert.equal(w.calls.dispatch.length, 1, "a restored 课题 does not start again by itself");
  } finally { await w.close(); }
});

test("改名 names the 课题 on the page; 修改研究问题 changes its question and tells the team to amend the plan", async () => {
  const w = await world();
  try {
    const team = await start(w);
    assert.deepEqual(await w.teams.rename(w.project, team.id, "  SGLT2 核验  "), { id: team.id, name: "SGLT2 核验" });
    assert.equal((await w.teams.list(w.project))[0].name, "SGLT2 核验");
    assert.equal((await w.teams.rename(w.project, team.id, "")).name, null);
    await assert.rejects(w.teams.rename(w.project, team.id, "x".repeat(81)), /80 characters/);
    const answer = await w.teams.changeQuestion(w.project, team.id, "核验 SGLT2 抑制剂心血管死亡的 Meta 分析");
    assert.equal(answer.delivered, "steer");
    assert.match(w.calls.steer.at(-1).text, /^研究问题改为：核验 SGLT2 抑制剂心血管死亡/);
    const detail = await w.teams.get(w.project, team.id);
    assert.equal(detail.title, "核验 SGLT2 抑制剂心血管死亡的 Meta 分析");
    assert.equal(detail.questionChanges[0].from, "核验 SGLT2 抑制剂心衰住院的 Meta 分析");
    w.finish();
    await w.teams.changeQuestion(w.project, team.id, "再改一次");
    assert.match(w.calls.dispatch.at(-1).system, /changed the research question/);
  } finally { await w.close(); }
});

test("重新开始 keeps the old notebook aside and starts the same question in a new conversation", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await w.write(team, { id: "E2", kind: "plan", question: "q", hypotheses: ["h"], target: "t", design: "d", data: ["x"], methods: ["m"], falsification: ["f"], successCriterion: "s" });
    const again = await w.teams.restart(w.project, team.id);
    assert.deepEqual(w.calls.cancel, ["run1"], "the round going is stopped first");
    assert.notEqual(again.sessionId, team.sessionId);
    assert.equal(again.status, "active");
    assert.equal(again.stage, "evidence");
    assert.equal(w.calls.dispatch.at(-1).route, RESEARCH_TEAM_ROUTES.start);
    assert.equal(w.calls.dispatch.at(-1).sessionId, again.sessionId);
    const lines = (await readFile(await w.notebook(team), "utf8")).trim().split("\n");
    assert.equal(lines.length, 1, "the new notebook holds the question alone");
    const archive = w.docs.get(team.id).payload.restarts[0].archive;
    assert.match(await readFile(path.join(w.dir, archive, "notebook.jsonl"), "utf8"), /"plan"/);
  } finally { await w.close(); }
});

test("what the person says is kept with what it is about, and the page reads what the team recorded of it", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await w.teams.note(w.project, team.id, "下限要用 Koopman 法再算一次", { kind: "finding", id: "F2", label: "发现 F2", junk: "x" });
    assert.equal(w.calls.steer.at(-1).text, "关于发现 F2（F2）：下限要用 Koopman 法再算一次");
    w.state.now += 30_000;
    await w.write(team, { id: "E2", kind: "decision", by: "pi", text: "课题负责人要求：下限同时报告 Koopman 法" });
    await w.write(team, { id: "E3", kind: "run", runId: "R2", interpreter: "python", script: `research/${team.id}/k.py`, exitCode: 0 });
    const [said] = (await w.teams.get(w.project, team.id)).notes;
    assert.deepEqual({ text: said.text, context: said.context, delivered: said.delivered, recorded: said.recorded?.text, runs: said.after.runs },
      { text: "下限要用 Koopman 法再算一次", context: { kind: "finding", id: "F2", label: "发现 F2" }, delivered: "steer", recorded: "课题负责人要求：下限同时报告 Koopman 法", runs: 1 });
  } finally { await w.close(); }
});

test("a note that meets a round sent meanwhile goes to that round", async () => {
  let raced = false;
  const w = await world({ gate: (round) => {
    if (round.route !== RESEARCH_TEAM_ROUTES.note) return;
    raced = true;
    const error = new Error("active"); error.code = "agent_run_active"; throw error;
  } });
  try {
    const team = await start(w);
    w.finish();
    w.state.runs.push({ id: "run9", sessionId: team.sessionId, status: "running", effectiveRouteReason: RESEARCH_TEAM_ROUTES.round, startedAt: iso(w.state.now) });
    // The look sees no round (the pass's round is recorded only after the look): drop it from the first read.
    let looks = 0;
    const list = w.teams.agentRuns.list;
    w.teams.agentRuns.list = async (project) => (looks++ === 0 ? (await list(project)).filter((run) => run.id !== "run9") : list(project));
    const answer = await w.teams.note(w.project, team.id, "先别写报告");
    assert.ok(raced);
    assert.equal(answer.delivered, "steer");
    assert.deepEqual(w.calls.steer.at(-1), { run: "run9", text: "先别写报告" });
  } finally { await w.close(); }
});

test("a 课题's files come in three kinds: what it produced, what that rests on, and its records", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await closeNotebook(w, team);
    const dir = `research/${team.id}`;
    Object.assign(w.state.runs[0], { status: "succeeded", finishedAt: iso(w.state.now), presentedFiles: [`${dir}/report.md`, `${dir}/data-request.md`],
      outputFiles: [`${dir}/a.py`, `${dir}/runs/R1/results.json`, `${dir}/runs/R1/receipt.json`, `${dir}/notebook.jsonl`, `${dir}/report.template.md`, `${dir}/findings/F1.json`, `${dir}/review.md`] });
    const { outputs } = await w.teams.get(w.project, team.id);
    assert.deepEqual(outputs.results.map((file) => [file.name, file.role]), [["report.md", "deliverable"], ["data-request.md", "presented"]]);
    assert.deepEqual(outputs.basis.map((file) => [file.name, file.role]), [["a.py", "code"], ["results.json", "result"], ["review.md", "review"]]);
    assert.deepEqual(outputs.records.map((file) => file.name).sort(), ["F1.json", "notebook.jsonl", "receipt.json", "report.template.md"]);
    assert.equal(outputs.results[0].runId, "run1");
  } finally { await w.close(); }
});

const metric = (event) => researchTeamMetricFamilies()[0].series.find((item) => item.labels.event === event).value;

async function writeQuestions(w, team) {
  await w.write(team, { id: "E2", kind: "plan", question: "Treatment outcomes", questions: [
    { id: "Q1", text: "What was the effect?", route: "own-data", primary: true },
    { id: "Q2", text: "What was the dropout rate?", route: "literature", primary: false },
  ] });
  await w.write(team, { id: "E3", kind: "blocked", question: "Q1", route: "own-data", reason: "No outcome column" });
  await w.write(team, { id: "E4", kind: "blocked", question: "Q1", route: "public-data", reason: "No matching dataset" });
}

test("an open ask waits, notifies once, and a later note resumes the project and answers the ask in the view", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await writeQuestions(w, team);
    const ask = { question: "Q1", text: "Can you share the outcome sheet?", at: iso(w.state.now) };
    await w.write(team, { id: "E5", kind: "ask", ...ask });
    const before = metric("asked");
    const run = w.finish();
    await Promise.all([w.teams.observeRound(w.project, run), w.teams.observeRound(w.project, run)]);
    await w.teams.tick();
    assert.equal(w.calls.dispatch.length, 1);
    assert.equal(w.calls.notify.length, 1);
    const [notice] = w.calls.notify;
    assert.deepEqual([notice.title, notice.body, notice.idempotencyKey],
      ["课题需要你来定", ask.text, `research-team-ask:${team.id}:E5`]);
    assert.equal(metric("asked"), before + 1);
    for (const summary of [(await w.teams.list(w.project))[0], await w.teams.get(w.project, team.id)]) {
      assert.deepEqual([summary.status, summary.reason, summary.stage], ["waiting", "asked", "ask"]);
      assert.deepEqual(summary.openAsk, ask);
      assert.deepEqual(summary.questions, [
        { id: "Q1", text: "What was the effect?", state: "asked", stateLabel: "等你来定", primary: true },
        { id: "Q2", text: "What was the dropout rate?", state: "open", stateLabel: "待回答", primary: false },
      ]);
      assert.deepEqual([summary.outcome, summary.outcomeLabel], [null, null]);
    }
    await w.teams.resume(w.project, team.id);
    assert.equal(w.calls.dispatch.length, 1);
    assert.equal(w.calls.notify.length, 1);
    assert.equal(metric("asked"), before + 1);
    assert.deepEqual(await w.teams.note(w.project, team.id, "I uploaded the outcome sheet."),
      { id: team.id, status: "active", delivered: "round" });
    assert.equal(w.calls.dispatch.at(-1).route, RESEARCH_TEAM_ROUTES.note);
    await w.teams.observeRound(w.project, w.finish());
    const after = await w.teams.get(w.project, team.id);
    assert.equal(after.status, "active");
    assert.equal(after.openAsk, null);
    assert.equal(after.notebook.openAsk, null);
    assert.equal(w.calls.notify.length, 1);
  } finally { await w.close(); }
});

test("a close publishes the outcome and increments its metric once", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await closeNotebook(w, team);
    const before = metric("answered");
    const run = w.finish();
    await Promise.all([w.teams.observeRound(w.project, run), w.teams.observeRound(w.project, run)]);
    const [summary] = await w.teams.list(w.project);
    assert.deepEqual([summary.outcome, summary.outcomeLabel, summary.questions[0].state], ["answered", "已回答", "answered"]);
    assert.equal(metric("answered"), before + 1);
  } finally { await w.close(); }
});

test("progress ignores reviews and notes, counts runs, and treats a legacy entry count as an unobserved baseline", async () => {
  const w = await world();
  try {
    const team = await start(w);
    const first = w.calls.dispatch[0];
    assert.ok(first.system.includes("Nobody answers questions during a round: keep going on your own, and when one route cannot answer a question take the next; the person is asked only through notebook.py ask."));
    w.docs.get(team.id).payload.progress = { observedRunId: null, entries: 1000, quietRounds: 2 };
    await writeQuestions(w, team);
    await w.teams.observeRound(w.project, w.finish());
    const before = w.docs.get(team.id).payload.progress;
    assert.equal(before.quietRounds, 0);
    assert.equal(Object.hasOwn(before, "entries"), false);
    await w.write(team, { id: "E5", kind: "note", text: "Looking again." });
    await w.write(team, { id: "E6", kind: "review", path: `research/${team.id}/review.md`, issues: 1 });
    await w.teams.observeRound(w.project, w.finish());
    const quiet = w.docs.get(team.id).payload.progress;
    assert.equal(quiet.quietRounds, 1);
    assert.equal(quiet.fingerprint, before.fingerprint);
    const { system } = w.calls.dispatch.at(-1);
    assert.ok(system.includes("The last 1 round(s) added no evidence, data, run, finding, answer or deliverable. Do not revise the report again; take the next route for an unanswered question or record it blocked."));
    assert.ok(system.split("\n").includes("Q1 [blocked] What was the effect? (blocked: own-data, public-data)"));
    assert.doesNotMatch(system, /^Q2 /m);
    await w.write(team, { id: "E7", kind: "run", runId: "R1", interpreter: "python", script: `research/${team.id}/a.py`, exitCode: 0 });
    await w.teams.observeRound(w.project, w.finish());
    const progressed = w.docs.get(team.id).payload.progress;
    assert.equal(progressed.quietRounds, 0);
    assert.equal(JSON.parse(progressed.fingerprint).runs, 1);
    assert.doesNotMatch(w.calls.dispatch.at(-1).system, /added no evidence/);
  } finally { await w.close(); }
});

function downloadRequests(w) {
  const route = createResearchTeamRoutes({ teams: w.teams, store: {
    ensureSessionUser: async (_, __, options) => {
      assert.deepEqual(options, { allowDevAuth: false });
      return { user: { id: w.project.userId } };
    },
    assertCsrf: async () => {},
    requireProject: async (user, projectId) => {
      assert.equal(user.id, w.project.userId);
      assert.equal(projectId, w.project.id);
      return w.project;
    },
  } });
  return async (url) => {
    const response = new PassThrough();
    const chunks = [];
    let headers;
    response.on("data", (chunk) => chunks.push(chunk));
    response.writeHead = (status, value) => { assert.equal(status, 200); headers = value; };
    assert.equal(await route({ method: "GET", url }, response), true);
    return { headers, bytes: Buffer.concat(chunks) };
  };
}

test("a raw download streams exact bytes and refuses paths outside the research or through a symlink", async () => {
  const w = await world();
  try {
    const team = await start(w);
    const dir = `research/${team.id}`;
    const relative = `${dir}/分析图.png`;
    const data = Buffer.from([137, 80, 78, 71, 0, 255]);
    await writeFile(path.join(w.dir, relative), data);
    await writeFile(path.join(w.dir, "outside.txt"), "outside");
    await symlink(path.join(w.dir, "outside.txt"), path.join(w.dir, dir, "link.txt"));
    await symlink(w.dir, path.join(w.dir, dir, "linkdir"));
    const request = downloadRequests(w);
    const raw = (file) => request(`/api/projects/p/research-teams/${team.id}/files/raw?path=${encodeURIComponent(file)}`);
    const { headers, bytes } = await raw(relative);
    assert.deepEqual(bytes, data);
    assert.equal(headers["Content-Type"], "image/png");
    assert.equal(headers["Content-Length"], String(data.length));
    assert.match(headers["Content-Disposition"], /^attachment;.*filename\*=UTF-8''%E5%88%86%E6%9E%90%E5%9B%BE\.png$/);
    for (const file of ["outside.txt", `${dir}/../../outside.txt`]) {
      await assert.rejects(raw(file), { status: 404, code: "research_file_not_found" });
    }
    for (const file of [`${dir}/link.txt`, `${dir}/linkdir/outside.txt`]) {
      await assert.rejects(raw(file), { status: 403, code: "path_forbidden" });
    }
    await truncate(path.join(w.dir, relative), 64 * 1024 * 1024 + 1);
    await assert.rejects(raw(relative), { status: 413, code: "file_too_large" });
  } finally { await w.close(); }
});

test("the research archive contains regular files at their relative paths and excludes reruns and symlinks", async () => {
  const w = await world();
  try {
    const team = await start(w);
    await w.teams.rename(w.project, team.id, "Study / figures");
    const root = path.join(w.dir, "research", team.id);
    await mkdir(path.join(root, "figures"));
    await mkdir(path.join(root, "reruns"));
    await writeFile(path.join(root, "report.md"), "# Findings\n");
    await writeFile(path.join(root, "figures", "plot.svg"), "<svg/>");
    await writeFile(path.join(root, "reruns", "scratch.txt"), "excluded");
    await symlink(path.join(root, "report.md"), path.join(root, "alias.md"));
    const request = downloadRequests(w);
    const url = `/api/research-teams/${team.id}/archive?projectId=p`;
    const { headers, bytes } = await request(url);
    assert.equal(headers["Content-Type"], "application/zip");
    assert.equal(headers["Content-Length"], String(bytes.length));
    assert.equal(headers["Content-Disposition"], `attachment; filename="Study _ figures-${team.id}.zip"; filename*=UTF-8''Study%20_%20figures-${team.id}.zip`);
    const files = unzipSync(bytes);
    assert.deepEqual(Object.keys(files).sort(), ["figures/plot.svg", "notebook.jsonl", "report.md"]);
    assert.equal(Buffer.from(files["report.md"]).toString(), "# Findings\n");
    assert.equal(Buffer.from(files["figures/plot.svg"]).toString(), "<svg/>");
    await truncate(path.join(root, "report.md"), 256 * 1024 * 1024 + 1);
    await assert.rejects(request(url), { status: 413, code: "archive_too_large" });
  } finally { await w.close(); }
});
