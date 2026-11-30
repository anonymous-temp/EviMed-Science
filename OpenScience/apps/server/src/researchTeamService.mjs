/**
 * 「虚拟课题组」 on the control plane: a 课题 is one document (`research-team`, gone with its project) and one notebook in the
 * project's workspace (`research/<id>/notebook.jsonl`, `@evimed/domain` researchTeam.mjs). The document holds what the
 * platform decides (whether a next round runs, why it rests, the person's switches); the notebook holds the research.
 *
 * Rounds are turns of one conversation on the answer line, started here and not by LoopX. A round ends; the notebook says
 * what is left (a decidable reading of its entries, `notebookView`); if the work is not closed and nothing holds it, the next
 * round goes out with what is left in its context. So the state lives in the workspace and any round can take it up: a
 * release that kills a round costs the round, the next pass starts another, and there is no driver in a kernel's memory to
 * lose (the failure measured on 2026-11-03, `reports/主动科研实测与故障演练.md`).
 *
 * What holds a 课题, each a count or a sum and never the words of a round:
 * - three rounds in a row that added nothing to the notebook (`maxQuietRounds`), its spend past `maxCny`, or `maxRounds`
 *   rounds since a person last took it up: paused, and the person is told;
 * - a round the platform or the provider ended is taken up again a bounded number of times with a backoff; a failure going on
 *   would not mend (no credits) waits for the person;
 * - the person's 暂停 and 停止.
 *
 * 持续跟踪 (living evidence): a closed 课题 with tracking on is opened again for one update round every `watchIntervalMs`, or at
 * once when a retraction, correction or new version is recorded for a source one of its findings cites (`source-change`).
 * The round's context names what changed; the notebook decides whether the update is done (a close after the reopening).
 *
 * Nothing here parses a round's prose or a tool call. Off (`OPEN_SCIENCE_RESEARCH_TEAM_ENABLED`, or no PostgreSQL) the page
 * does not offer it.
 *
 * @module researchTeamService
 */
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, open as openFile, readFile, chmod } from "node:fs/promises";
import path from "node:path";
import {
  RESEARCH_TEAM_DOCUMENT_KIND, RESEARCH_TEAM_ID_PATTERN, RESEARCH_TEAM_KINDS, RESEARCH_TEAM_KIND_IDS, deliverableNumbers, nextStep, notebookView,
  parseNotebook, researchNotebookPath, researchTeamDir,
} from "@evimed/domain";
import { HttpError } from "./security.mjs";
import { goalSpendCny, roundStoppedByPerson, roundWasInterrupted } from "./researchGoalState.mjs";
import { recordResearchTeamEvent } from "./researchTeamMetrics.mjs";

export const RESEARCH_TEAM_ROUTE = "research-team";
/** Routes this service mints, so the ledger and the page can tell its rounds from anything else in the conversation. */
export const RESEARCH_TEAM_ROUTES = Object.freeze({ start: `${RESEARCH_TEAM_ROUTE}:start`, round: `${RESEARCH_TEAM_ROUTE}:round`, note: `${RESEARCH_TEAM_ROUTE}:note`, update: `${RESEARCH_TEAM_ROUTE}:update` });
/** What a round the platform starts says in the conversation: it reads as the person's to anyone who opens it, so it only says to go on. */
export const RESEARCH_TEAM_ROUND_TEXT = "继续推进这项课题。";
export const RESEARCH_TEAM_UPDATE_TEXT = "检查这项课题的证据有没有更新。";

const KIND = RESEARCH_TEAM_DOCUMENT_KIND;
const NOTEBOOK_MAX_BYTES = 4 * 1024 * 1024;
const FILE_MAX_BYTES = 256 * 1024;
const RESULTS_MAX_BYTES = 2 * 1024 * 1024;
const TITLE_MAX = 4000;
/** How often a closed, tracked research looks for recorded changes of its sources: a retraction is rare news, an hour is soon enough. */
const WATCH_CHECK_MS = 60 * 60_000;
const NOTE_MAX = 4000;

/** @param {any} run */
const isLive = (run) => run?.status === "running" || run?.status === "queued";
/** @param {any} run */
const endOf = (run) => Date.parse(run?.finishedAt ?? run?.startedAt ?? run?.createdAt ?? 0);
/** @param {any} run */
const startOf = (run) => Date.parse(run?.startedAt ?? run?.createdAt ?? 0);
/** @param {any} run */
export function isResearchTeamRun(run) {
  const route = String(run?.effectiveRouteReason ?? "");
  return route === RESEARCH_TEAM_ROUTE || route.startsWith(`${RESEARCH_TEAM_ROUTE}:`) || route.includes(`:${RESEARCH_TEAM_ROUTE}:`);
}

/** @param {string} id */
const kindOf = (id) => RESEARCH_TEAM_KINDS.find((kind) => kind.id === id) ?? RESEARCH_TEAM_KINDS.at(-1);

/** The context of a 课题's first round, in the model's language. @param {{ id: string, kind: string, materials: string[] }} input */
export function researchTeamStartBlock({ id, kind, materials }) {
  const dir = researchTeamDir(id);
  return `\n\n<evimed-research-team>
This conversation is a research project the person started from the research page, carried out by a research team. Load the \`research-team\` skill and work by it. The research directory is ${dir}; its notebook ${researchNotebookPath(id)} already holds the person's question as they wrote it. Kind of research: ${kind} (${kindOf(kind).label}). Notebook helper: python3 "$EVIMED_PRESET_SKILLS_DIR/core/research-team/notebook.py".
The work goes on over several rounds: when this round ends the platform starts the next one, until the notebook is closed. Nobody answers questions during a round.${materials.length ? ` What the person connected for this research is in the project's knowledge base: ${materials.join(", ")}.` : " Anything the person connected is in the project's knowledge base."}
</evimed-research-team>`;
}

/** The context of a round that goes on. @param {{ id: string, view: ReturnType<typeof notebookView>, interrupted: boolean }} input */
export function researchTeamRoundBlock({ id, view, interrupted }) {
  const warnings = [];
  const unbound = view.findings.flatMap((finding) => finding.numbers.filter((number) => number.state !== "bound" && number.run).map((number) => `${finding.id}: ${number.label}`));
  if (unbound.length) warnings.push(`numbers that do not match their run: ${unbound.slice(0, 8).join("; ")}`);
  const differing = view.runs.filter((run) => run.rerun && (run.rerun.outcome === "differs" || run.rerun.outcome === "failed")).map((run) => run.runId);
  if (differing.length) warnings.push(`re-runs that did not reproduce: ${differing.join(", ")}`);
  if (view.skipped) warnings.push(`${view.skipped} notebook line(s) could not be read`);
  return `\n\n<evimed-research-team>
${interrupted ? "The previous round was interrupted by the platform, not by the person. " : ""}Research directory ${researchTeamDir(id)}; load the \`research-team\` skill if it is not in this conversation. The notebook is at stage ${view.stage}: ${view.counts.findings} finding(s), ${view.counts.runs} run(s), ${view.counts.data} data file(s), ${view.counts.deliverables} deliverable(s), ${view.counts.reviews} review(s). Next: ${nextStep(view)}${warnings.length ? ` Open in the notebook: ${warnings.join("; ")}.` : ""} Do only what is left; do not start again.
</evimed-research-team>`;
}

/** The context of an update round of a closed 课题. @param {{ id: string, closedAt: string | null, changes: readonly string[] }} input */
export function researchTeamUpdateBlock({ id, closedAt, changes }) {
  return `\n\n<evimed-research-team>
This research was closed${closedAt ? ` on ${closedAt.slice(0, 10)}` : ""}; the person keeps it tracked, and this round checks whether its evidence has changed since. Research directory ${researchTeamDir(id)}; load the \`research-team\` skill if it is not in this conversation. ${changes.length ? `Recorded since: ${changes.join("; ")}. ` : ""}Look for studies or trials published after the last search and for retractions or corrections of the sources the findings cite. If something changed, recompute what it touches as new runs, record the findings again, render and review the report again, and close. If nothing changed, record a note saying what was checked and close again.
</evimed-research-team>`;
}

/** The context beside a message the person wrote to the team. @param {{ id: string }} input */
export function researchTeamNoteBlock({ id }) {
  return `\n\n<evimed-research-team>
This message is from the person who leads this research (research directory ${researchTeamDir(id)}; load the \`research-team\` skill if it is not in this conversation). Record it with notebook.py decision --by pi when it changes the plan or the work, amend the plan if needed, and carry on from where the notebook stands.
</evimed-research-team>`;
}

export class ResearchTeams {
  /**
   * @param {{ documents: any, database: any, agentRuns: any, store: any,
   *   dispatchRound: (project: any, round: { sessionId: string, text: string, route: string, question: string, system: string, attended: boolean, dispatchId: string }) => Promise<any>,
   *   steerRound: (project: any, run: any, text: string) => Promise<any>,
   *   cancelRound: (project: any, run: any) => Promise<any>,
   *   sourceChanges?: (identifiers: readonly string[], since: string | null) => Promise<string[]>,
   *   notify?: (userId: string, item: any) => Promise<any>,
   *   claimingAllowed?: () => boolean,
   *   limits: { roundGapMs: number, maxQuietRounds: number, maxCny: number, maxRounds: number, reviveAttempts: number, reviveBackoffMs: readonly number[], watchIntervalMs: number, tickMs: number },
   *   now?: () => Date, log?: (line: string) => void }} dependencies
   */
  constructor({ documents, database, agentRuns, store, dispatchRound, steerRound, cancelRound, sourceChanges = async () => [], notify = async () => {},
    claimingAllowed = () => true, limits, now = () => new Date(), log = () => {} }) {
    this.documents = documents;
    this.database = database;
    this.agentRuns = agentRuns;
    this.store = store;
    this.dispatchRound = dispatchRound;
    this.steerRound = steerRound;
    this.cancelRound = cancelRound;
    this.sourceChanges = sourceChanges;
    this.notify = notify;
    this.claimingAllowed = claimingAllowed;
    this.limits = limits;
    this.now = now;
    this.log = log;
    /** @type {NodeJS.Timeout | null} */ this.timer = null;
    /** @type {Promise<void> | null} */ this.ticking = null;
    /** When each closed, tracked research last looked for changes, in this process. @type {Map<string, number>} */
    this.watchChecked = new Map();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.limits.tickMs);
    this.timer.unref?.();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.ticking?.catch(() => {});
  }

  // ---- the notebook -------------------------------------------------------------------------------------------------

  /** The workspace path of a file of the 课题, or null for anything outside its directory. @param {any} project @param {string} id @param {string} relative */
  #within(project, id, relative) {
    const dir = researchTeamDir(id);
    if (typeof relative !== "string" || !relative.startsWith(`${dir}/`) || relative.includes("\\") || relative.split("/").some((part) => part === "" || part === "." || part === "..")) return null;
    const absolute = path.resolve(project.workspaceDir, relative);
    return absolute.startsWith(path.resolve(project.workspaceDir, dir) + path.sep) ? absolute : null;
  }

  /** @param {string} absolute @param {number} limit */
  async #readText(absolute, limit) {
    try {
      const info = await lstat(absolute);
      if (!info.isFile() || info.size > limit) return null;
      return await readFile(absolute, "utf8");
    } catch { return null; }
  }

  /** The notebook as entries, and how many lines were not. @param {any} project @param {string} id */
  async #notebook(project, id) {
    const text = await this.#readText(path.join(project.workspaceDir, researchNotebookPath(id)), NOTEBOOK_MAX_BYTES);
    return text === null ? { entries: [], skipped: 0, missing: true } : { ...parseNotebook(text), missing: false };
  }

  /** @param {any} project @param {string} id @param {any} payload */
  async #view(project, id, payload) {
    const notebook = await this.#notebook(project, id);
    const view = notebookView(notebook.entries, { reopenedAt: payload?.reopenedAt ?? null });
    return { ...view, skipped: notebook.skipped, missing: notebook.missing };
  }

  /**
   * Make the 课题's directory and its first line, the person's question as they wrote it. Writable by the runtime whatever
   * user it runs as: the platform writes the first line and the team every later one.
   * @param {any} project @param {string} id @param {{ title: string, kind: string }} question
   */
  async #createNotebook(project, id, { title, kind }) {
    const dir = path.join(project.workspaceDir, researchTeamDir(id));
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o777).catch(() => {});
    await chmod(path.join(project.workspaceDir, "research"), 0o777).catch(() => {});
    const file = path.join(project.workspaceDir, researchNotebookPath(id));
    const line = `${JSON.stringify({ v: 1, id: "E1", at: this.now().toISOString(), kind: "question", by: "pi", text: title, type: kind })}\n`;
    const handle = await openFile(file, "wx", 0o666);
    try { await handle.writeFile(line, "utf8"); } finally { await handle.close(); }
    await chmod(file, 0o666).catch(() => {});
  }

  // ---- the document -------------------------------------------------------------------------------------------------

  /** @param {any} project @param {string} id */
  async #read(project, id) {
    if (!RESEARCH_TEAM_ID_PATTERN.test(String(id))) return null;
    const document = await this.documents.get(project.userId, KIND, id);
    return document && document.payload?.projectId === project.id ? document : null;
  }

  /** @param {any} project @param {string} id */
  async #require(project, id) {
    const document = await this.#read(project, id);
    if (!document) throw new HttpError(404, "research_team_not_found", "This research is unavailable.");
    return document;
  }

  /** @param {any} project @param {string} id @param {(payload: Record<string, any>) => Record<string, any> | null} change */
  async #update(project, id, change) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await this.#require(project, id);
      const next = change(current.payload);
      if (!next) return current;
      try {
        return await this.documents.put(project.userId, KIND, id, next, { expectedRevision: current.revision, projectId: project.id });
      } catch (error) {
        if (/** @type {any} */ (error)?.status !== 409 && /** @type {any} */ (error)?.statusCode !== 409) throw error;
      }
    }
    throw new HttpError(409, "research_team_conflict", "The research changed while it was being updated.");
  }

  /** @param {any} project @param {string} sessionId */
  async #rounds(project, sessionId) {
    return (await this.agentRuns.list(project)).filter((run) => run?.sessionId === sessionId).sort((a, b) => startOf(a) - startOf(b));
  }

  // ---- what the page does -------------------------------------------------------------------------------------------

  /**
   * 「发起课题」: the person's question, the kind of research, and whether to keep tracking it. The same request retried is the
   * same 课题 (`requestId`), so a lost answer starts nothing twice.
   * @param {any} project @param {{ title: unknown, kind: unknown, watch?: unknown, requestId: unknown, materials?: unknown }} input
   */
  async create(project, { title, kind, watch, requestId, materials }) {
    const text = typeof title === "string" ? title.trim() : "";
    if (!text || text.length > TITLE_MAX) throw new HttpError(400, "invalid_payload", "Write the research question in 1 to 4000 characters.");
    const chosen = RESEARCH_TEAM_KIND_IDS.includes(/** @type {any} */ (kind)) ? /** @type {string} */ (kind) : "open";
    if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) throw new HttpError(400, "invalid_payload", "A request id is required.");
    const names = Array.isArray(materials) ? materials.filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim().slice(0, 200)).slice(0, 10) : [];
    const id = `rt-${createHashId(requestId, project.id)}`;
    const existing = await this.#read(project, id);
    if (existing) return this.#summary(project, existing);
    const at = this.now().toISOString();
    const sessionId = `web-${randomBytes(12).toString("hex")}`;
    await this.#createNotebook(project, id, { title: text, kind: chosen }).catch((error) => {
      if (/** @type {any} */ (error)?.code !== "EEXIST") throw error;
    });
    const payload = { id, projectId: project.id, sessionId, title: text, kind: chosen, status: "active", reason: null, statusAt: at, createdAt: at,
      takenUpAt: at, reopenedAt: null, watch: { enabled: watch === undefined ? chosen === "verification" : watch === true, lastAt: null, changes: [] },
      progress: { observedRunId: null, entries: 1, quietRounds: 0 }, revive: { attempts: 0, lastAt: null }, notified: {} };
    const document = await this.documents.put(project.userId, KIND, id, payload, { expectedRevision: 0, projectId: project.id });
    recordResearchTeamEvent("created");
    try {
      await this.dispatchRound(project, { sessionId, text, route: RESEARCH_TEAM_ROUTES.start, question: text, attended: true, dispatchId: `rt_${requestId}`,
        system: researchTeamStartBlock({ id, kind: chosen, materials: names }) });
    } catch (error) {
      // The 课题 exists and its first round could not go out (no credits, no room): it rests, and the person is told why on the page.
      await this.#update(project, id, (current) => ({ ...current, status: "interrupted", reason: String(/** @type {any} */ (error)?.code ?? "start_failed"), statusAt: this.now().toISOString() }));
      throw error;
    }
    return this.#summary(project, document);
  }

  /** Every 课题 of the project, newest first, with where its notebook stands. @param {any} project */
  async list(project) {
    const page = await this.documents.list(project.userId, KIND, { limit: 100, projectId: project.id });
    const runs = await this.agentRuns.list(project);
    const items = [];
    for (const item of page.items) items.push(await this.#summary(project, item, runs));
    return items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /** @param {any} project @param {any} document @param {readonly any[] | null} [runs] */
  async #summary(project, document, runs = null) {
    const payload = document.payload;
    const view = await this.#view(project, payload.id, payload);
    const rounds = (runs ?? await this.agentRuns.list(project)).filter((run) => run?.sessionId === payload.sessionId).sort((a, b) => startOf(a) - startOf(b));
    const latest = rounds.at(-1) ?? null;
    return {
      id: payload.id, sessionId: payload.sessionId, title: payload.title, kind: payload.kind, kindLabel: kindOf(payload.kind).label,
      status: payload.status, reason: payload.reason ?? null, statusAt: payload.statusAt, createdAt: payload.createdAt, watch: payload.watch,
      stage: view.stage, stageLabel: view.stageLabel, counts: view.counts, complete: view.complete,
      rounds: rounds.length, spendCny: roundsSpend(rounds), latestRun: latest ? { id: latest.id, status: latest.status, startedAt: latest.startedAt ?? null, finishedAt: latest.finishedAt ?? null } : null,
    };
  }

  /**
   * One 课题 whole: its summary, the notebook read, its rounds, and each deliverable's numbers traced to its runs.
   * @param {any} project @param {string} id
   */
  async get(project, id) {
    const document = await this.#require(project, id);
    const runs = await this.agentRuns.list(project);
    const summary = await this.#summary(project, document, runs);
    const view = await this.#view(project, id, document.payload);
    const outputFiles = [];
    for (const run of view.runs) {
      const relative = run.results?.path;
      const absolute = relative ? this.#within(project, id, relative) : null;
      const text = absolute ? await this.#readText(absolute, RESULTS_MAX_BYTES) : null;
      if (text !== null) outputFiles.push({ path: relative, text });
    }
    const own = runs.filter((run) => run?.sessionId === document.payload.sessionId).sort((a, b) => startOf(b) - startOf(a));
    const deliverables = [];
    for (const deliverable of view.deliverables) {
      const absolute = deliverable.path ? this.#within(project, id, deliverable.path) : null;
      const text = absolute ? await this.#readText(absolute, FILE_MAX_BYTES * 4) : null;
      // The round that wrote it, so the page opens it in the run file reader the rest of the platform uses.
      const writer = own.find((run) => [run.outputFiles, run.presentedFiles, run.artifacts, run.unverifiedArtifacts].some((list) => Array.isArray(list) && list.includes(deliverable.path)));
      deliverables.push({ ...deliverable, runId: writer?.id ?? null, numbers: text === null ? null : deliverableNumbers({ reportText: text, outputFiles }) });
    }
    const rounds = runs.filter((run) => run?.sessionId === document.payload.sessionId).sort((a, b) => startOf(a) - startOf(b))
      .map((run) => ({ id: run.id, status: run.status, route: run.effectiveRouteReason ?? null, startedAt: run.startedAt ?? null, finishedAt: run.finishedAt ?? null, costCny: Number(run.usage?.costCny) || 0 }));
    return { ...summary, notebook: { ...view, deliverables }, roundList: rounds };
  }

  /** A text file of the 课题's directory, for the page to show a script, a results file or a report. @param {any} project @param {string} id @param {string} relative */
  async file(project, id, relative) {
    await this.#require(project, id);
    const absolute = this.#within(project, id, relative);
    if (!absolute) throw new HttpError(404, "research_file_not_found", "The file is not part of this research.");
    const text = await this.#readText(absolute, FILE_MAX_BYTES);
    if (text === null) throw new HttpError(404, "research_file_not_found", "The file is unavailable or too large to show here.");
    return { path: relative, text };
  }

  /** 暂停: no next round; one going is let finish. @param {any} project @param {string} id */
  async pause(project, id) {
    await this.#update(project, id, (payload) => ({ ...payload, status: "paused", reason: "person", statusAt: this.now().toISOString() }));
    recordResearchTeamEvent("paused_person");
    return { id, status: "paused" };
  }

  /** 停止: the round going is stopped and no other starts. @param {any} project @param {string} id */
  async stopTeam(project, id) {
    const document = await this.#require(project, id);
    const live = (await this.#rounds(project, document.payload.sessionId)).find(isLive);
    await this.#update(project, id, (payload) => ({ ...payload, status: "stopped", reason: "person", statusAt: this.now().toISOString() }));
    if (live) await this.cancelRound(project, live).catch(() => {});
    recordResearchTeamEvent("stopped_person");
    return { id, status: "stopped" };
  }

  /** 继续, from any state a 课题 rests in: a person took it up, so the limits count from here. @param {any} project @param {string} id */
  async resume(project, id) {
    const document = await this.#require(project, id);
    if ((await this.#rounds(project, document.payload.sessionId)).some(isLive)) throw new HttpError(409, "agent_run_active", "This research already has a round going.");
    const at = this.now().toISOString();
    const reopen = document.payload.status === "finished";
    await this.#update(project, id, (payload) => ({ ...payload, status: "active", reason: null, statusAt: at, takenUpAt: at, ...(reopen ? { reopenedAt: at } : {}),
      progress: { ...payload.progress, quietRounds: 0 }, revive: { attempts: 0, lastAt: null } }));
    recordResearchTeamEvent("resumed_person");
    await this.#review(project, id, { force: true });
    return { id, status: "active" };
  }

  /** 持续跟踪 on or off. @param {any} project @param {string} id @param {boolean} enabled */
  async setWatch(project, id, enabled) {
    const document = await this.#update(project, id, (payload) => ({ ...payload, watch: { ...payload.watch, enabled: enabled === true } }));
    return { id, watch: document.payload.watch };
  }

  /**
   * 「写给课题组」: the person's own words, into the research's conversation. A round going takes them at its next step; with none
   * going, they start one. Either way the 课题 is going again.
   * @param {any} project @param {string} id @param {unknown} text
   */
  async note(project, id, text) {
    const words = typeof text === "string" ? text.trim() : "";
    if (!words || words.length > NOTE_MAX) throw new HttpError(400, "invalid_payload", "Write the note in 1 to 4000 characters.");
    const document = await this.#require(project, id);
    const rounds = await this.#rounds(project, document.payload.sessionId);
    const live = rounds.find(isLive);
    const at = this.now().toISOString();
    const reopen = document.payload.status === "finished";
    await this.#update(project, id, (payload) => ({ ...payload, status: "active", reason: null, statusAt: at, takenUpAt: at, ...(reopen ? { reopenedAt: at } : {}),
      progress: { ...payload.progress, quietRounds: 0 }, revive: { attempts: 0, lastAt: null } }));
    if (live) await this.steerRound(project, live, words);
    else await this.dispatchRound(project, { sessionId: document.payload.sessionId, text: words, route: RESEARCH_TEAM_ROUTES.note, question: document.payload.title,
      attended: true, dispatchId: `rtn_${randomBytes(10).toString("hex")}`, system: researchTeamNoteBlock({ id }) });
    recordResearchTeamEvent("noted_person");
    return { id, status: "active", delivered: live ? "steer" : "round" };
  }

  // ---- the driver ---------------------------------------------------------------------------------------------------

  /** A round of a 课题 ended: look at it now rather than at the next pass. Never throws. @param {any} project @param {any} run */
  async observeRound(project, run) {
    try {
      if (!isResearchTeamRun(run) || typeof run?.sessionId !== "string") return;
      const { rows } = await this.database.query(`SELECT id FROM evimed_product.documents WHERE kind = 'research-team' AND deleted_at IS NULL
        AND user_id = $1 AND project_id = $2 AND payload->>'sessionId' = $3 LIMIT 1`, [project.userId, project.id, run.sessionId]);
      if (!rows[0]) return;
      if (roundStoppedByPerson(run)) {
        await this.#update(project, rows[0].id, (payload) => (payload.status === "active" ? { ...payload, status: "stopped", reason: "person", statusAt: this.now().toISOString() } : null));
        return;
      }
      await this.#review(project, rows[0].id);
    } catch (error) {
      recordResearchTeamEvent("observe_failed");
      this.log(`research team: round not observed: ${/** @type {any} */ (error)?.code ?? "research_team_failed"}`);
    }
  }

  /** One pass over every 课题 that may need something. Never overlaps itself, and stands down while the deployment is held. */
  async tick() {
    if (this.ticking || !this.claimingAllowed()) return;
    this.ticking = this.#pass().catch((error) => {
      recordResearchTeamEvent("tick_failed");
      this.log(`research team: pass failed: ${/** @type {any} */ (error)?.code ?? "research_team_failed"}`);
    }).finally(() => { this.ticking = null; });
    await this.ticking;
  }

  async #pass() {
    const { rows } = await this.database.query(`SELECT user_id, project_id, id FROM evimed_product.documents
      WHERE kind = 'research-team' AND deleted_at IS NULL AND (payload->>'status' = 'active'
        OR (payload->>'status' = 'finished' AND payload->'watch'->>'enabled' = 'true'))
      ORDER BY updated_at LIMIT 200`);
    for (const row of rows) {
      try {
        const user = await this.store.userById(row.user_id);
        if (!user) continue;
        await this.#review(await this.store.requireProject(user, row.project_id), row.id);
      } catch (error) {
        recordResearchTeamEvent("review_failed");
        this.log(`research team: review failed: ${/** @type {any} */ (error)?.code ?? "research_team_failed"}`);
      }
    }
  }

  /** @param {any} project @param {string} id @param {{ force?: boolean }} [options] */
  async #review(project, id, { force = false } = {}) {
    const document = await this.#read(project, id);
    if (!document) return;
    const payload = document.payload;
    if (payload.status === "finished") { await this.#watch(project, document); return; }
    if (payload.status !== "active") return;
    const rounds = await this.#rounds(project, payload.sessionId);
    if (rounds.some(isLive)) return;
    const view = await this.#view(project, id, payload);
    const last = rounds.at(-1) ?? null;
    const at = this.now().toISOString();
    if (view.complete) {
      await this.#update(project, id, (current) => ({ ...current, status: "finished", reason: null, statusAt: at, reopenedAt: null, watch: { ...current.watch, lastAt: at, changes: [] } }));
      recordResearchTeamEvent("finished");
      await this.#tell(project, payload, "课题完成了", `${payload.title}：${view.counts.findings} 条发现，${view.counts.verified} 条已核对。`, `research-team-finished:${id}:${view.close?.at ?? at}`, last);
      return;
    }
    // What the newest round added to the notebook, counted once per round.
    if (last && last.id !== payload.progress?.observedRunId && !isLive(last)) {
      const grew = view.counts.entries > Number(payload.progress?.entries ?? 0);
      const quiet = last.status === "succeeded" && !grew ? Number(payload.progress?.quietRounds ?? 0) + 1 : grew ? 0 : Number(payload.progress?.quietRounds ?? 0);
      await this.#update(project, id, (current) => ({ ...current, progress: { observedRunId: last.id, entries: view.counts.entries, quietRounds: quiet },
        ...(last.status === "succeeded" ? { revive: { attempts: 0, lastAt: null } } : {}) }));
      payload.progress = { observedRunId: last.id, entries: view.counts.entries, quietRounds: quiet };
    }
    const since = Date.parse(payload.takenUpAt ?? payload.createdAt);
    const recent = rounds.filter((run) => startOf(run) >= since);
    const spent = goalSpendCny(recent);
    const hold = this.limits.maxCny > 0 && spent >= this.limits.maxCny ? "budget"
      : this.limits.maxQuietRounds > 0 && Number(payload.progress?.quietRounds ?? 0) >= this.limits.maxQuietRounds ? "no_progress"
        : this.limits.maxRounds > 0 && recent.length >= this.limits.maxRounds ? "rounds" : null;
    if (hold) {
      await this.#update(project, id, (current) => ({ ...current, status: "paused", reason: hold, statusAt: at }));
      recordResearchTeamEvent(`paused_${hold}`);
      const body = hold === "budget" ? `已花费约 ¥${spent.toFixed(2)}，到了这项课题的花费上限，已暂停：${payload.title}`
        : hold === "rounds" ? `已连续推进 ${recent.length} 轮，先停下来等你看一看：${payload.title}`
          : `连续 ${payload.progress?.quietRounds} 轮没有新的进展，已暂停：${payload.title}`;
      await this.#tell(project, payload, "课题已暂停", body, `research-team-paused:${id}:${at}`, last);
      return;
    }
    if (last && !force && this.now().getTime() - endOf(last) < this.limits.roundGapMs) return;
    let interrupted = false;
    if (last && last.status !== "succeeded") {
      if (!roundWasInterrupted(last)) {
        // A failure going on would not mend (no credits, a refused start): it waits for the person.
        await this.#update(project, id, (current) => ({ ...current, status: "interrupted", reason: String(last.errorCode ?? "failed"), statusAt: at }));
        recordResearchTeamEvent("interrupted");
        await this.#tell(project, payload, "课题中断了", `没能接着做，可以在主动科研里点“继续”：${payload.title}`, `research-team-interrupted:${id}:${last.id}`, last);
        return;
      }
      const attempts = Number(payload.revive?.attempts ?? 0);
      if (attempts >= this.limits.reviveAttempts) {
        await this.#update(project, id, (current) => ({ ...current, status: "interrupted", reason: String(last.errorCode ?? "not_revived"), statusAt: at }));
        recordResearchTeamEvent("interrupted");
        await this.#tell(project, payload, "课题中断了", `多次自动接续没有成功，可以在主动科研里点“继续”：${payload.title}`, `research-team-interrupted:${id}:${last.id}`, last);
        return;
      }
      const wait = this.limits.reviveBackoffMs[Math.min(attempts, this.limits.reviveBackoffMs.length - 1)];
      if (!force && this.now().getTime() - endOf(last) < wait) return;
      await this.#update(project, id, (current) => ({ ...current, revive: { attempts: attempts + 1, lastAt: at } }));
      interrupted = true;
    }
    await this.#dispatch(project, document, { text: RESEARCH_TEAM_ROUND_TEXT, route: RESEARCH_TEAM_ROUTES.round, system: researchTeamRoundBlock({ id, view, interrupted }) });
    recordResearchTeamEvent(interrupted ? "revived" : "round");
  }

  /** @param {any} project @param {any} document @param {{ text: string, route: string, system: string }} round */
  async #dispatch(project, document, { text, route, system }) {
    try {
      await this.dispatchRound(project, { sessionId: document.payload.sessionId, text, route, question: document.payload.title, attended: false,
        dispatchId: `rtr_${randomBytes(10).toString("hex")}`, system });
    } catch (error) {
      const code = String(/** @type {any} */ (error)?.code ?? "dispatch_failed");
      // No room or the runtime busy: the next pass tries again. Anything else (no credits, the provider unconfigured) waits for the person.
      if (code === "runtime_busy" || code === "agent_run_active" || code === "runtime_quota_exceeded") return;
      await this.#update(project, document.payload.id, (current) => ({ ...current, status: "interrupted", reason: code, statusAt: this.now().toISOString() }));
      recordResearchTeamEvent("dispatch_failed");
      await this.#tell(project, document.payload, "课题中断了", `下一轮没能开始，可以在主动科研里点“继续”：${document.payload.title}`, `research-team-dispatch:${document.payload.id}:${code}:${this.now().toISOString().slice(0, 13)}`, null);
    }
  }

  /**
   * 持续跟踪: a closed 课题 opened again when a source its findings cite has a recorded change, or when its interval has passed.
   * @param {any} project @param {any} document
   */
  async #watch(project, document) {
    const payload = document.payload;
    if (payload.watch?.enabled !== true) return;
    const checked = this.watchChecked.get(payload.id) ?? 0;
    if (this.now().getTime() - checked < WATCH_CHECK_MS) return;
    this.watchChecked.set(payload.id, this.now().getTime());
    const view = await this.#view(project, payload.id, payload);
    const identifiers = [...new Set(view.findings.flatMap((finding) => finding.sources.map((/** @type {any} */ source) => source.id)))].slice(0, 200);
    const changes = identifiers.length ? await this.sourceChanges(identifiers, payload.watch.lastAt ?? payload.statusAt).catch(() => []) : [];
    const due = this.limits.watchIntervalMs > 0 && this.now().getTime() - Date.parse(payload.watch.lastAt ?? payload.statusAt) >= this.limits.watchIntervalMs;
    if (!changes.length && !due) return;
    const at = this.now().toISOString();
    await this.#update(project, payload.id, (current) => ({ ...current, status: "active", reason: changes.length ? "source_changed" : "scheduled_update", statusAt: at,
      takenUpAt: at, reopenedAt: at, watch: { ...current.watch, lastAt: at, changes: changes.slice(0, 20) }, progress: { ...current.progress, quietRounds: 0 },
      revive: { attempts: 0, lastAt: null } }));
    recordResearchTeamEvent(changes.length ? "update_source_changed" : "update_scheduled");
    await this.#dispatch(project, document, { text: RESEARCH_TEAM_UPDATE_TEXT, route: RESEARCH_TEAM_ROUTES.update,
      system: researchTeamUpdateBlock({ id: payload.id, closedAt: view.close?.at ?? payload.statusAt, changes }) });
    if (changes.length) {
      await this.#tell(project, payload, "课题的证据有变化", `${payload.title}：${changes.slice(0, 3).join("；")}。课题组正在重新核算。`, `research-team-changed:${payload.id}:${at.slice(0, 10)}`, null);
    }
  }

  /** @param {any} project @param {any} payload @param {string} title @param {string} body @param {string} key @param {any} run */
  async #tell(project, payload, title, body, key, run) {
    await this.notify(project.userId, { noticeType: "notify", projectId: project.id, title, body, groupKey: `research-team:${payload.id}`, idempotencyKey: key,
      severity: "info", actions: [{ id: "open", label: "查看课题", style: "primary" }], ...(run ? { source: { type: "run", id: run.id } } : {}) }).catch(() => {});
  }
}

/** A stable id from the request that made it, so a retried 「发起课题」 is the same 课题. @param {string} requestId @param {string} projectId */
function createHashId(requestId, projectId) {
  return createHash("sha256").update(`${projectId}\u0000${requestId}`).digest("hex").slice(0, 14);
}

/** What a list of rounds cost, CNY. @param {readonly any[]} rounds */
function roundsSpend(rounds) {
  return Math.round(goalSpendCny(rounds) * 100) / 100;
}
