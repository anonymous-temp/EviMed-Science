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
 * What holds a 课题, decided from the notebook and run records:
 * - three rounds in a row without research progress (`maxQuietRounds`), its spend past `maxCny`, or `maxRounds`
 *   rounds since a person last took it up: paused, and the person is told;
 * - a round the platform or the provider ended is taken up again a bounded number of times with a backoff; a failure going on
 *   would not mend (no credits) waits for the person;
 * - an open ask waits for the person's reply;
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
import { lstat, mkdir, open as openFile, opendir, readFile, chmod, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Zip, ZipPassThrough } from "fflate";
import {
  RESEARCH_TEAM_DOCUMENT_KIND, RESEARCH_TEAM_ID_PATTERN, RESEARCH_TEAM_KINDS, RESEARCH_TEAM_KIND_IDS, classifyResearchFiles, deliverableNumbers, nextStep, notebookView,
  notesProgress, parseNotebook, researchNotebookPath, researchSteps, researchTeamDir,
} from "@evimed/domain";
import { HttpError, openScopedDirectoryNoFollow, openScopedFileNoFollow, readStableFileHandle } from "./security.mjs";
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
const RAW_MAX_BYTES = 64 * 1024 * 1024;
const ARCHIVE_MAX_BYTES = 256 * 1024 * 1024;
const RESULTS_MAX_BYTES = 2 * 1024 * 1024;
const TITLE_MAX = 4000;
/** How often a closed, tracked research looks for recorded changes of its sources: a retraction is rare news, an hour is soon enough. */
const WATCH_CHECK_MS = 60 * 60_000;
const NOTE_MAX = 4000;
const NAME_MAX = 80;
/** The person's words kept with a 课题, newest last: what the page lists under the instruction bar. */
const NOTES_KEPT = 50;
/**
 * A 课题 whose first round was being started when the process ended is taken up by the driver after this long: the start that
 * was in flight has either reached the ledger (a round exists) or died with the process.
 */
const START_GRACE_MS = 2 * 60_000;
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
The work goes on over several rounds: when this round ends the platform starts the next one, until the notebook is closed. Nobody answers questions during a round: keep going on your own, and when one route cannot answer a question take the next; the person is asked only through notebook.py ask.${materials.length ? ` What the person connected for this research is in the project's knowledge base: ${materials.join(", ")}.` : " Anything the person connected is in the project's knowledge base."}
</evimed-research-team>`;
}

/** The context of a round that goes on. @param {{ id: string, view: ReturnType<typeof notebookView> & { skipped?: number }, interrupted: boolean, quietRounds?: number }} input */
export function researchTeamRoundBlock({ id, view, interrupted, quietRounds = 0 }) {
  const warnings = [];
  const unbound = view.findings.flatMap((finding) => finding.numbers.filter((number) => number.state !== "bound" && number.run).map((number) => `${finding.id}: ${number.label}`));
  if (unbound.length) warnings.push(`numbers that do not match their run: ${unbound.slice(0, 8).join("; ")}`);
  const differing = view.runs.filter((run) => run.rerun && (run.rerun.outcome === "differs" || run.rerun.outcome === "failed")).map((run) => run.runId);
  if (differing.length) warnings.push(`re-runs that did not reproduce: ${differing.join(", ")}`);
  if (view.skipped) warnings.push(`${view.skipped} notebook line(s) could not be read`);
  const questions = view.questions.filter((question) => question.primary).map(({ id: questionId, text, state, blocked }) =>
    `${questionId} [${state}] ${text.replace(/\s+/g, " ")}${blocked.length ? ` (blocked: ${blocked.map(({ route }) => route).join(", ")})` : ""}`);
  const quiet = quietRounds >= 1
    ? `\nThe last ${quietRounds} round(s) added no evidence, data, run, finding, answer or deliverable. Do not revise the report again; take the next route for an unanswered question or record it blocked.`
    : "";
  return `\n\n<evimed-research-team>
${interrupted ? "The previous round was interrupted by the platform, not by the person. " : ""}Research directory ${researchTeamDir(id)}; load the \`research-team\` skill if it is not in this conversation. The notebook is at stage ${view.stage}: ${view.counts.findings} finding(s), ${view.counts.runs} run(s), ${view.counts.data} data file(s), ${view.counts.deliverables} deliverable(s), ${view.counts.reviews} review(s). Next: ${nextStep(view)}${warnings.length ? ` Open in the notebook: ${warnings.join("; ")}.` : ""} Do only what is left; do not start again.${questions.length ? `\n${questions.join("\n")}` : ""}${quiet}
</evimed-research-team>`;
}

/** The context of an update round of a closed 课题. @param {{ id: string, closedAt: string | null, changes: readonly string[] }} input */
export function researchTeamUpdateBlock({ id, closedAt, changes }) {
  return `\n\n<evimed-research-team>
This research was closed${closedAt ? ` on ${closedAt.slice(0, 10)}` : ""}; the person keeps it tracked, and this round checks whether its evidence has changed since. Research directory ${researchTeamDir(id)}; load the \`research-team\` skill if it is not in this conversation. ${changes.length ? `Recorded since: ${changes.join("; ")}. ` : ""}Look for studies or trials published after the last search and for retractions or corrections of the sources the findings cite. If something changed, recompute what it touches as new runs, record the findings again, render and review the report again, and close. If nothing changed, record a note saying what was checked and close again.
</evimed-research-team>`;
}

/** The context beside a message the person wrote to the team. @param {{ id: string, question?: boolean }} input */
export function researchTeamNoteBlock({ id, question = false }) {
  return `\n\n<evimed-research-team>
This message is from the person who leads this research (research directory ${researchTeamDir(id)}; load the \`research-team\` skill if it is not in this conversation). ${question
    ? "They changed the research question: record the new question with notebook.py decision --by pi, amend the plan with notebook.py plan --amend so it answers the new question, and carry on from where the notebook stands; earlier runs and findings stay in the notebook."
    : "Record it with notebook.py decision --by pi when it changes the plan or the work, amend the plan if needed, and carry on from where the notebook stands."}
</evimed-research-team>`;
}

/** What the person said and what it is about (a finding, the plan, a deliverable), as the team reads it. @param {string} words @param {{ kind: string, id: string, label: string } | null} context */
function noteText(words, context) {
  return context ? `关于${context.label}${context.id ? `（${context.id}）` : ""}：${words}` : words;
}
/** @param {unknown} value */
function noteContext(value) {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? /** @type {Record<string, unknown>} */ (value) : null;
  if (!raw) return null;
  const kind = ["finding", "plan", "deliverable", "run", "review"].includes(String(raw.kind)) ? String(raw.kind) : null;
  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 200) : "";
  const id = typeof raw.id === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(raw.id) ? raw.id : "";
  return kind && label ? { kind, id, label } : null;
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
   *   sessionBusy?: (project: any, sessionId: string) => Promise<boolean>,
   *   runCosts?: (project: any, runs: readonly any[]) => Promise<Map<string, number>>,
   *   limits: { roundGapMs: number, maxQuietRounds: number, maxCny: number, maxRounds: number, reviveAttempts: number, reviveBackoffMs: readonly number[], watchIntervalMs: number, tickMs: number },
   *   startWaitMs?: number, now?: () => Date, log?: (line: string) => void }} dependencies
   */
  constructor({ documents, database, agentRuns, store, dispatchRound, steerRound, cancelRound, sourceChanges = async () => [], notify = async () => {},
    claimingAllowed = () => true, sessionBusy = async () => false, runCosts = async () => new Map(), limits, startWaitMs = 8_000, now = () => new Date(), log = () => {} }) {
    this.documents = documents;
    this.database = database;
    this.agentRuns = agentRuns;
    this.store = store;
    this.dispatchRound = dispatchRound;
    this.steerRound = steerRound;
    this.cancelRound = cancelRound;
    this.sessionBusy = sessionBusy;
    this.runCosts = runCosts;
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
    /**
     * How long 「发起课题」 waits for the first round to go out before answering 「正在启动」: a refusal (no credits) comes back
     * within it and leaves no 课题 behind; a cold runtime takes longer and the page shows the 课题 starting meanwhile.
     */
    this.startWaitMs = startWaitMs;
    /**
     * The 课题 a round is being sent for by a person's act, in this process: the driver leaves them alone meanwhile, so it never sends
     * a second round that turns the person's into 「a round is already going」 (the race seen on 2026-12-02). @type {Set<string>}
     */
    this.sending = new Set();
  }

  /** Runs `send` with the 课题 marked as being sent for. @template T @param {string} id @param {() => Promise<T>} send */
  async #sending(id, send) {
    this.sending.add(id);
    try { return await send(); } finally { this.sending.delete(id); }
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
    if (typeof relative !== "string" || !relative.startsWith(`${dir}/`) || relative.includes("\\") || relative.includes("\0") || relative.split("/").some((part) => part === "" || part === "." || part === "..")) return null;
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

  /** @param {any} project @param {string} id @param {any} payload @param {ReturnType<typeof parseNotebook> & { missing: boolean }} [notebook] */
  async #view(project, id, payload, notebook = undefined) {
    notebook ??= await this.#notebook(project, id);
    const notes = Array.isArray(payload?.notes) ? payload.notes : [];
    const personAt = notes.reduce((latest, note) => typeof note?.at === "string" && (latest === null || note.at > latest) ? note.at : latest, null);
    const view = notebookView(notebook.entries, { reopenedAt: payload?.reopenedAt ?? null, personAt });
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
    return (await this.#runs(project)).filter((run) => run?.sessionId === sessionId).sort((a, b) => startOf(a) - startOf(b));
  }

  /**
   * The project's runs, each research round with what it cost. The run ledger keeps no cost (`usage` is empty on a listed run);
   * the usage ledger does, by run — read here, so the spend a 课题 shows and the ¥ limit that pauses it are real (2026-12-03:
   * both read 0, so the limit could never hold). A run the usage ledger cannot price keeps what it had.
   * @param {any} project
   */
  async #runs(project) {
    const runs = await this.agentRuns.list(project);
    const rounds = runs.filter(isResearchTeamRun);
    if (!rounds.length) return runs;
    const costs = await this.runCosts(project, rounds).catch(() => new Map());
    return runs.map((run) => (costs.has(run.id) ? { ...run, usage: { ...(run.usage ?? {}), costCny: costs.get(run.id) } } : run));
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
    const payload = { id, projectId: project.id, sessionId, title: text, name: null, kind: chosen, status: "starting", reason: null, statusAt: at, createdAt: at,
      takenUpAt: at, reopenedAt: null, watch: { enabled: watch === undefined ? chosen === "verification" : watch === true, lastAt: null, changes: [] },
      progress: { observedRunId: null, fingerprint: JSON.stringify((await this.#view(project, id, null)).progress), quietRounds: 0 },
      revive: { attempts: 0, lastAt: null }, notified: {}, notes: [] };
    const document = await this.documents.put(project.userId, KIND, id, payload, { expectedRevision: 0, projectId: project.id });
    recordResearchTeamEvent("created");
    const first = await this.#start(project, id, { sessionId, text, dispatchId: `rt_${requestId}`, system: researchTeamStartBlock({ id, kind: chosen, materials: names }) });
    if (first.error) {
      // Refused at once (no credits, no room): nothing was started, so nothing is left behind and the person can try again.
      await this.#discard(project, id);
      throw first.error;
    }
    return this.#summary(project, (await this.#read(project, id)) ?? document);
  }

  /**
   * The first round of a 课题 (a new one, or one started over), with the 课题 「正在启动」 until it is out. Waits `startWaitMs` for
   * it; a round still being sent after that goes on, and its outcome is written when it comes (started, or interrupted with why).
   * @param {any} project @param {string} id @param {{ sessionId: string, text: string, dispatchId: string, system: string }} round
   * @returns {Promise<{ error?: unknown }>} an error only when the round was refused within the wait
   */
  async #start(project, id, { sessionId, text, dispatchId, system }) {
    const document = await this.#require(project, id);
    const sent = this.#sending(id, () => this.dispatchRound(project, { sessionId, text, route: RESEARCH_TEAM_ROUTES.start, question: document.payload.title, attended: true, dispatchId, system }));
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    // A held timer, cleared below: the wait belongs to the start request and ends with it. An unref'd one let a process with
    // nothing else pending (Node 22's test runner, 2026-12-02) exit in the middle of the wait.
    const waited = new Promise((resolve) => { timer = setTimeout(() => resolve(null), this.startWaitMs); });
    /** @type {{ ok?: true, error?: unknown } | null} */
    const outcome = await Promise.race([sent.then(() => ({ ok: /** @type {const} */ (true) }), (error) => ({ error })), waited]);
    clearTimeout(timer);
    const started = () => this.#update(project, id, (current) => (current.status === "starting" && current.sessionId === sessionId ? { ...current, status: "active", statusAt: this.now().toISOString() } : null));
    if (outcome?.ok) { await started(); return {}; }
    if (outcome?.error) return { error: outcome.error };
    void sent.then(started, async (error) => {
      const code = String(/** @type {any} */ (error)?.code ?? "start_failed");
      await this.#update(project, id, (current) => (current.status === "starting" && current.sessionId === sessionId ? { ...current, status: "interrupted", reason: code, statusAt: this.now().toISOString() } : null));
      recordResearchTeamEvent("start_failed");
      await this.#tell(project, document.payload, "课题没能启动", `${document.payload.title}：可以在主动科研里重试或删除。`, `research-team-start:${id}:${sessionId}`, null);
    }).catch((error) => this.log(`research team: start outcome not written: ${/** @type {any} */ (error)?.code ?? "research_team_failed"}`));
    return {};
  }

  /** A 课题 whose first round was refused: its record and its one-line notebook go. @param {any} project @param {string} id */
  async #discard(project, id) {
    const document = await this.#read(project, id);
    if (document) await this.documents.remove(project.userId, KIND, id, document.revision).catch(() => {});
    await rm(path.join(project.workspaceDir, researchTeamDir(id)), { recursive: true, force: true }).catch(() => {});
  }

  /** Every 课题 of the project, newest first, with where its notebook stands. @param {any} project */
  async list(project) {
    const page = await this.documents.list(project.userId, KIND, { limit: 100, projectId: project.id });
    const runs = await this.#runs(project);
    const items = [];
    for (const item of page.items) items.push(await this.#summary(project, item, runs));
    return items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /** @param {any} project @param {any} document @param {readonly any[] | null} [runs] */
  async #summary(project, document, runs = null) {
    const payload = document.payload;
    const view = await this.#view(project, payload.id, payload);
    const rounds = (runs ?? await this.#runs(project)).filter((run) => run?.sessionId === payload.sessionId).sort((a, b) => startOf(a) - startOf(b));
    const latest = rounds.at(-1) ?? null;
    return {
      id: payload.id, sessionId: payload.sessionId, title: payload.title, name: typeof payload.name === "string" && payload.name ? payload.name : null,
      kind: payload.kind, kindLabel: kindOf(payload.kind).label,
      status: payload.status, reason: payload.reason ?? null, statusAt: payload.statusAt, createdAt: payload.createdAt, watch: payload.watch,
      stage: view.stage, stageLabel: view.stageLabel, counts: view.counts, complete: view.complete, steps: researchSteps(view),
      outcome: view.outcome, outcomeLabel: view.outcomeLabel,
      questions: view.questions.map(({ id, text, state, stateLabel, primary }) => ({ id, text, state, stateLabel, primary })),
      openAsk: view.openAsk,
      rounds: rounds.length, spendCny: roundsSpend(rounds), latestRun: latest ? { id: latest.id, status: latest.status, startedAt: latest.startedAt ?? null, finishedAt: latest.finishedAt ?? null } : null,
    };
  }

  /**
   * One 课题 whole: its summary, the notebook read, its rounds, and each deliverable's numbers traced to its runs.
   * @param {any} project @param {string} id
   */
  async get(project, id) {
    const document = await this.#require(project, id);
    const runs = await this.#runs(project);
    const summary = await this.#summary(project, document, runs);
    const view = await this.#view(project, id, document.payload);
    const outputFiles = [];
    for (const run of view.runs) {
      const relative = run.results?.path;
      const absolute = relative ? this.#within(project, id, relative) : null;
      const text = absolute ? await this.#readText(absolute, RESULTS_MAX_BYTES) : null;
      if (text !== null) outputFiles.push({ path: relative, text, runId: run.runId });
    }
    const own = runs.filter((run) => run?.sessionId === document.payload.sessionId).sort((a, b) => startOf(b) - startOf(a));
    const deliverables = [];
    for (const deliverable of view.deliverables) {
      const absolute = deliverable.path ? this.#within(project, id, deliverable.path) : null;
      const text = absolute ? await this.#readText(absolute, FILE_MAX_BYTES * 4) : null;
      // The round that wrote it, so the page opens it in the run file reader the rest of the platform uses.
      const writer = own.find((run) => [run.outputFiles, run.presentedFiles, run.artifacts, run.unverifiedArtifacts].some((list) => Array.isArray(list) && list.includes(deliverable.path)));
      deliverables.push({ ...deliverable, runId: writer?.id ?? null, numbers: text === null ? null : deliverableNumbers({ reportText: text, outputFiles, findings: view.findings }) });
    }
    const rounds = runs.filter((run) => run?.sessionId === document.payload.sessionId).sort((a, b) => startOf(a) - startOf(b))
      .map((run) => ({ id: run.id, status: run.status, route: run.effectiveRouteReason ?? null, startedAt: run.startedAt ?? null, finishedAt: run.finishedAt ?? null, costCny: Number(run.usage?.costCny) || 0 }));
    // Every file a round wrote or handed over, with the newest round that did: the run file reader opens it from there.
    /** @type {{ path: string, runId: string | null, presented: boolean }[]} */
    const files = [];
    const seen = new Set();
    for (const run of own) {
      const presented = new Set(Array.isArray(run.presentedFiles) ? run.presentedFiles : []);
      for (const list of [run.presentedFiles, run.outputFiles, run.artifacts, run.unverifiedArtifacts]) {
        for (const file of Array.isArray(list) ? list : []) {
          if (typeof file !== "string" || seen.has(file)) continue;
          seen.add(file);
          files.push({ path: file, runId: run.id, presented: presented.has(file) });
        }
      }
    }
    const notebook = await this.#notebook(project, id);
    return {
      ...summary, notebook: { ...view, deliverables }, roundList: rounds,
      outputs: classifyResearchFiles({ id, view: { ...view, deliverables }, files }),
      notes: notesProgress(Array.isArray(document.payload.notes) ? document.payload.notes : [], notebook.entries),
      questionChanges: Array.isArray(document.payload.questionChanges) ? document.payload.questionChanges : [],
    };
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

  /** Opens a regular file for download and transfers ownership of its handle to the caller.
   * @param {{ workspaceDir: string, userId: string, id: string }} project @param {string} id @param {string} relative */
  async rawFile(project, id, relative) {
    await this.#require(project, id);
    const absolute = this.#within(project, id, relative);
    if (!absolute) throw new HttpError(404, "research_file_not_found", "The file is not part of this research.");
    const opened = await openScopedFileNoFollow(project.workspaceDir, absolute).catch((error) => {
      if (error?.code === "ENOENT") throw new HttpError(404, "research_file_not_found", "The file is unavailable.");
      throw error;
    });
    if (opened.stat.size > RAW_MAX_BYTES) {
      await opened.handle.close();
      throw new HttpError(413, "file_too_large", "Research files over 64 MiB cannot be downloaded here.");
    }
    return { ...opened, filename: path.basename(absolute) };
  }

  /** Makes a ZIP with paths relative to the 课题 directory.
   * @param {{ workspaceDir: string, userId: string, id: string }} project @param {string} id */
  async archive(project, id) {
    const { payload } = await this.#require(project, id);
    const root = path.join(project.workspaceDir, researchTeamDir(id));
    /** @type {Uint8Array[]} */
    const chunks = [];
    const zip = new Zip((error, chunk) => {
      if (error) throw error;
      if (chunk.length) chunks.push(chunk);
    });
    let total = 0;
    let count = 0;
    let metadataBytes = 0;
    /** @param {string} directory */
    const addFiles = async (directory) => {
      const opened = await openScopedDirectoryNoFollow(project.workspaceDir, directory);
      try {
        const listing = await opendir(opened.path);
        for await (const entry of listing) {
          if (directory === root && entry.name === "reruns" && entry.isDirectory()) continue;
          const absolute = path.join(directory, entry.name);
          if (entry.isDirectory()) {
            await addFiles(absolute);
          } else if (entry.isFile()) {
            const relative = path.relative(root, absolute);
            if (relative.includes("\\") || /^[A-Za-z]:/.test(relative)) throw new HttpError(400, "invalid_path", "A research file has an unsafe ZIP entry name.");
            const nameBytes = Buffer.byteLength(relative);
            metadataBytes += 92 + 2 * nameBytes;
            const file = await openScopedFileNoFollow(project.workspaceDir, absolute);
            try {
              total += file.stat.size;
              count += 1;
              if (total > ARCHIVE_MAX_BYTES || metadataBytes > ARCHIVE_MAX_BYTES || count >= 0xffff || nameBytes > 0xffff) {
                throw new HttpError(413, "archive_too_large", "The research archive exceeds the 256 MiB or ZIP format limit.");
              }
              const item = new ZipPassThrough(relative);
              zip.add(item);
              item.push(await readStableFileHandle(file.handle, file.stat), true);
            } finally {
              await file.handle.close();
            }
          }
        }
      } finally {
        await opened.handle.close();
      }
    };
    try {
      await addFiles(root);
    } catch (error) {
      if (error?.code === "ENOENT") throw new HttpError(404, "research_file_not_found", "The research files are unavailable.");
      throw error;
    }
    zip.end();
    // eslint-disable-next-line no-control-regex -- remove controls and characters reserved by common filesystems
    const safeName = String(payload.name || payload.title).replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_").trim();
    const name = Array.from(safeName).slice(0, 60).join("").replace(/[. ]+$/, "") || "research";
    return { filename: `${name}-${id}.zip`, chunks, size: chunks.reduce((size, chunk) => size + chunk.length, 0) };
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
   * 「对课题组说」: the person's own words, into the research's conversation, with what they are about when they came from a finding,
   * the plan or a deliverable. A round going takes them at its next step; with none going, they start one. Either way the 课题 is
   * going again, and the words are kept with it so the page can say what became of them.
   * @param {any} project @param {string} id @param {unknown} text @param {unknown} [context]
   */
  async note(project, id, text, context = null) {
    const words = typeof text === "string" ? text.trim() : "";
    if (!words || words.length > NOTE_MAX) throw new HttpError(400, "invalid_payload", "Write the note in 1 to 4000 characters.");
    return this.#say(project, id, { words, context: noteContext(context), question: false });
  }

  /** 修改研究问题: the 课题's question is the new one, and the team is told to amend its plan. @param {any} project @param {string} id @param {unknown} text */
  async changeQuestion(project, id, text) {
    const words = typeof text === "string" ? text.trim() : "";
    if (!words || words.length > TITLE_MAX) throw new HttpError(400, "invalid_payload", "Write the research question in 1 to 4000 characters.");
    const document = await this.#require(project, id);
    if (words === document.payload.title) return { id, status: document.payload.status, delivered: null };
    const at = this.now().toISOString();
    await this.#update(project, id, (payload) => ({ ...payload, title: words,
      questionChanges: [...(Array.isArray(payload.questionChanges) ? payload.questionChanges : []), { at, from: payload.title }].slice(-10) }));
    return this.#say(project, id, { words: `研究问题改为：${words}`, context: null, question: true });
  }

  /** @param {any} project @param {string} id @param {{ words: string, context: { kind: string, id: string, label: string } | null, question: boolean }} said */
  async #say(project, id, { words, context, question }) {
    const document = await this.#require(project, id);
    const at = this.now().toISOString();
    const reopen = document.payload.status === "finished";
    const message = noteText(words, context);
    const deliver = async () => {
      const live = (await this.#rounds(project, document.payload.sessionId)).find(isLive);
      if (live) { await this.steerRound(project, live, message); return { delivered: /** @type {const} */ ("steer"), runId: live.id }; }
      try {
        await this.dispatchRound(project, { sessionId: document.payload.sessionId, text: message, route: RESEARCH_TEAM_ROUTES.note, question: document.payload.title,
          attended: true, dispatchId: `rtn_${randomBytes(10).toString("hex")}`, system: researchTeamNoteBlock({ id, question }) });
        return { delivered: /** @type {const} */ ("round"), runId: null };
      } catch (error) {
        // A round went out between the look and the send (the person's 继续, a pass that began before this): the words go to it.
        if (/** @type {any} */ (error)?.code !== "agent_run_active") throw error;
        const now = (await this.#rounds(project, document.payload.sessionId)).find(isLive);
        if (!now) throw error;
        await this.steerRound(project, now, message);
        return { delivered: /** @type {const} */ ("steer"), runId: now.id };
      }
    };
    const outcome = await this.#sending(id, deliver);
    await this.#update(project, id, (payload) => ({ ...payload, status: "active", reason: null, statusAt: at, takenUpAt: at, ...(reopen ? { reopenedAt: at } : {}),
      progress: { ...payload.progress, quietRounds: 0 }, revive: { attempts: 0, lastAt: null },
      notes: [...(Array.isArray(payload.notes) ? payload.notes : []), { id: `n${randomBytes(5).toString("hex")}`, at, text: words, context, question, delivered: outcome.delivered, runId: outcome.runId }].slice(-NOTES_KEPT) }));
    recordResearchTeamEvent(question ? "question_person" : "noted_person");
    return { id, status: "active", delivered: outcome.delivered };
  }

  /** 改名: the 课题's name on the page; empty puts its question back as the name. @param {any} project @param {string} id @param {unknown} name */
  async rename(project, id, name) {
    const words = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
    if (words.length > NAME_MAX) throw new HttpError(400, "invalid_payload", "Write the name in at most 80 characters.");
    const document = await this.#update(project, id, (payload) => ({ ...payload, name: words || null }));
    return { id, name: document.payload.name ?? null };
  }

  /**
   * 重新开始: the same question from the beginning. The notebook so far is kept, moved aside under `research/archive/`, a new one
   * holds the question, and the first round goes out in a new conversation; a round going is stopped first.
   * @param {any} project @param {string} id
   */
  async restart(project, id) {
    const document = await this.#require(project, id);
    const live = (await this.#rounds(project, document.payload.sessionId)).find(isLive);
    if (live) await this.cancelRound(project, live).catch(() => {});
    const at = this.now().toISOString();
    const stamp = at.replace(/[-:T]/g, "").slice(0, 14);
    const archive = path.join(project.workspaceDir, "research", "archive");
    await mkdir(archive, { recursive: true });
    await rename(path.join(project.workspaceDir, researchTeamDir(id)), path.join(archive, `${id}-${stamp}`)).catch((error) => {
      if (/** @type {any} */ (error)?.code !== "ENOENT") throw error;
    });
    await this.#createNotebook(project, id, { title: document.payload.title, kind: document.payload.kind });
    const sessionId = `web-${randomBytes(12).toString("hex")}`;
    const fingerprint = JSON.stringify((await this.#view(project, id, null)).progress);
    await this.#update(project, id, (payload) => ({ ...payload, sessionId, status: "starting", reason: null, statusAt: at, takenUpAt: at, reopenedAt: null,
      progress: { observedRunId: null, fingerprint, quietRounds: 0 }, revive: { attempts: 0, lastAt: null }, notified: {}, notes: [], questionChanges: [],
      restarts: [...(Array.isArray(payload.restarts) ? payload.restarts : []), { at, archive: `research/archive/${id}-${stamp}` }].slice(-10) }));
    recordResearchTeamEvent("restarted_person");
    const first = await this.#start(project, id, { sessionId, text: document.payload.title, dispatchId: `rts_${randomBytes(10).toString("hex")}`,
      system: researchTeamStartBlock({ id, kind: document.payload.kind, materials: [] }) });
    if (first.error) {
      await this.#update(project, id, (payload) => ({ ...payload, status: "interrupted", reason: String(/** @type {any} */ (first.error)?.code ?? "start_failed"), statusAt: this.now().toISOString() }));
      throw first.error;
    }
    return this.#summary(project, await this.#require(project, id));
  }

  /**
   * 删除: the 课题 leaves the page (a round going is stopped first, and it comes back stopped if it is restored). Its files stay in
   * the project's workspace. @param {any} project @param {string} id
   */
  async remove(project, id) {
    const document = await this.#require(project, id);
    const live = (await this.#rounds(project, document.payload.sessionId)).find(isLive);
    const going = ["active", "starting"].includes(document.payload.status);
    const held = going ? await this.#update(project, id, (payload) => ({ ...payload, status: "stopped", reason: "person", statusAt: this.now().toISOString() })) : document;
    if (live) await this.cancelRound(project, live).catch(() => {});
    await this.documents.remove(project.userId, KIND, id, held.revision);
    recordResearchTeamEvent("deleted_person");
    return { id, deleted: true };
  }

  /** 撤销删除. @param {any} project @param {string} id */
  async restore(project, id) {
    if (!RESEARCH_TEAM_ID_PATTERN.test(String(id))) throw new HttpError(404, "research_team_not_found", "This research is unavailable.");
    const document = await this.documents.get(project.userId, KIND, id, { includeDeleted: true });
    if (!document || document.payload?.projectId !== project.id) throw new HttpError(404, "research_team_not_found", "This research is unavailable.");
    const restored = document.deletedAt ? await this.documents.restore(project.userId, KIND, id, document.revision) : document;
    recordResearchTeamEvent("restored_person");
    return this.#summary(project, restored);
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
      WHERE kind = 'research-team' AND deleted_at IS NULL AND (payload->>'status' IN ('active', 'starting')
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
    if (this.sending.has(id)) return;
    let document = await this.#read(project, id);
    if (!document) return;
    let payload = document.payload;
    if (payload.status === "finished") { await this.#watch(project, document); return; }
    if (payload.status === "starting") {
      // Its first round is being sent by the person's act; only a start that died with the process (none here, and a while ago) is taken up.
      if (this.now().getTime() - Date.parse(payload.statusAt) < START_GRACE_MS) return;
      document = await this.#update(project, id, (current) => (current.status === "starting" && current.sessionId === payload.sessionId
        ? { ...current, status: "active", statusAt: this.now().toISOString() } : null));
      if (document.payload.sessionId !== payload.sessionId) return;
      payload = document.payload;
    }
    if (payload.status !== "active") return;
    const rounds = await this.#rounds(project, payload.sessionId);
    if (rounds.some(isLive)) return;
    const notebook = await this.#notebook(project, id);
    const view = await this.#view(project, id, payload, notebook);
    const last = rounds.at(-1) ?? null;
    const at = this.now().toISOString();
    const stillActive = (/** @type {Record<string, unknown>} */ current) =>
      current.status === "active" && current.sessionId === payload.sessionId && current.statusAt === payload.statusAt;
    if (view.complete) {
      let closed = false;
      await this.#update(project, id, (current) => {
        closed = stillActive(current);
        return closed ? { ...current, status: "finished", reason: null, statusAt: at, reopenedAt: null, watch: { ...current.watch, lastAt: at, changes: [] } } : null;
      });
      if (!closed) return;
      recordResearchTeamEvent("finished");
      if (view.outcome) recordResearchTeamEvent(view.outcome);
      await this.#tell(project, payload, "课题完成了", `${payload.title}：${view.counts.findings} 条发现，${view.counts.verified} 条已核对。`, `research-team-finished:${id}:${view.close?.at ?? at}`, last);
      return;
    }
    // What the newest round added to the research, counted once per round.
    if (last && last.id !== payload.progress?.observedRunId && !isLive(last)) {
      const observed = await this.#update(project, id, (current) => {
        if (!stillActive(current) || last.id === current.progress?.observedRunId) return null;
        const grew = progressGrew(current.progress?.fingerprint, view.progress);
        const quiet = grew ? 0 : Number(current.progress?.quietRounds ?? 0) + Number(last.status === "succeeded");
        return { ...current, progress: { observedRunId: last.id, fingerprint: JSON.stringify(view.progress), quietRounds: quiet },
          ...(last.status === "succeeded" ? { revive: { attempts: 0, lastAt: null } } : {}) };
      });
      if (!stillActive(observed.payload)) return;
      payload.progress = observed.payload.progress;
    }
    if (view.stage === "ask" && view.openAsk) {
      const ask = view.openAsk;
      const entry = notebook.entries.findLast((item) => item.kind === "ask" && item.at === ask.at
        && "question" in item && item.question === ask.question && "text" in item && item.text === ask.text);
      const key = `research-team-ask:${id}:${entry.id}`;
      let tell = false;
      await this.#update(project, id, (current) => {
        const active = stillActive(current);
        tell = active && !Object.hasOwn(current.notified ?? {}, key);
        if (!active) return null;
        return { ...current, status: "waiting", reason: "asked", statusAt: at, notified: { ...current.notified, [key]: true } };
      });
      if (tell) {
        recordResearchTeamEvent("asked");
        await this.#tell(project, payload, "课题需要你来定", ask.text, key, last);
      }
      return;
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
    // A kernel still at work on the session's earlier turn (a control plane restarted under it: the ledger closed the round, the
    // kernel did not) would queue the next round behind it, and that round would record nothing of its own (lab, 2026-12-02).
    // The next pass looks again; nothing is spent meanwhile.
    if (await this.sessionBusy(project, payload.sessionId).catch(() => false)) return;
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
    await this.#dispatch(project, document, { text: RESEARCH_TEAM_ROUND_TEXT, route: RESEARCH_TEAM_ROUTES.round,
      system: researchTeamRoundBlock({ id, view, interrupted, quietRounds: Number(payload.progress?.quietRounds ?? 0) }) });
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

/** A legacy payload has no fingerprint. Its first observation establishes a baseline.
 * @param {unknown} fingerprint @param {ReturnType<typeof notebookView>["progress"]} progress */
function progressGrew(fingerprint, progress) {
  if (typeof fingerprint !== "string") return true;
  try {
    const previous = /** @type {Record<string, number> | null} */ (JSON.parse(fingerprint));
    return !previous || Object.entries(progress).some(([key, value]) => value > (previous[key] ?? -1));
  } catch {
    return true;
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
