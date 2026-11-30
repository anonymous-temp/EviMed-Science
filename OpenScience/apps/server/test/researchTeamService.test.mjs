import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { RESEARCH_TEAM_ROUTES, ResearchTeams, isResearchTeamRun } from "../src/researchTeamService.mjs";

const T0 = Date.UTC(2026, 10, 30, 10, 0);
const iso = (ms) => new Date(ms).toISOString();

/** A research team's world, with every outside thing it acts through written down. */
async function world({ limits = {}, changes = [] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "team-"));
  const project = { id: "p", userId: "u", workspaceDir: dir };
  const docs = new Map();
  const calls = { dispatch: [], steer: [], cancel: [], notify: [], changes: [] };
  const state = { now: T0, runs: [], changes };
  const documents = {
    get: async (_, __, id) => docs.get(id) ?? null,
    put: async (_, __, id, payload, { expectedRevision }) => {
      const had = docs.get(id);
      if ((had?.revision ?? 0) !== expectedRevision) { const error = new Error("conflict"); error.status = 409; throw error; }
      const saved = { id, payload, revision: expectedRevision + 1 };
      docs.set(id, saved);
      return saved;
    },
    list: async () => ({ items: [...docs.values()] }),
  };
  const database = {
    query: async (sql, params) => {
      if (sql.includes("payload->>'sessionId' = $3")) return { rows: [...docs.values()].filter((doc) => doc.payload.sessionId === params[2]).map((doc) => ({ id: doc.id })) };
      return { rows: [...docs.values()].filter((doc) => doc.payload.status === "active" || (doc.payload.status === "finished" && doc.payload.watch?.enabled)).map((doc) => ({ user_id: "u", project_id: "p", id: doc.id })) };
    },
  };
  const teams = new ResearchTeams({
    documents, database, agentRuns: { list: async () => state.runs },
    store: { userById: async () => ({ id: "u" }), requireProject: async () => project },
    dispatchRound: async (_, round) => {
      calls.dispatch.push(round);
      const run = { id: `run${state.runs.length + 1}`, sessionId: round.sessionId, status: "running", effectiveRouteReason: round.route, startedAt: iso(state.now), automated: !round.attended };
      state.runs.push(run);
      return run;
    },
    steerRound: async (_, run, text) => { calls.steer.push({ run: run.id, text }); },
    cancelRound: async (_, run) => { calls.cancel.push(run.id); },
    sourceChanges: async (identifiers, since) => { calls.changes.push({ identifiers, since }); return state.changes; },
    notify: async (_, item) => { calls.notify.push(item); },
    limits: { roundGapMs: 10_000, maxQuietRounds: 3, maxCny: 50, maxRounds: 40, reviveAttempts: 3, reviveBackoffMs: [30_000, 300_000, 900_000], watchIntervalMs: 30 * 86_400_000, tickMs: 15_000, ...limits },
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
  return { teams, project, state, calls, docs, finish, notebook, write, dir, close: () => rm(dir, { recursive: true, force: true }) };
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
    assert.equal(team.stage, "plan");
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
