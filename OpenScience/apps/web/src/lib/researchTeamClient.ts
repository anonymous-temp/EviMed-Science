import { webApiBase } from "./apiClient";
import { productRequest } from "./productClient";

/**
 * 「虚拟课题组」 on 主动科研, as the control plane serves it (`/api/research-teams`). A 课题's notebook is read and labelled on the
 * server by `@evimed/domain`'s `notebookView`, so every ✓ and ⚠ the page shows is that one reading.
 */
export type ResearchTeamStatus = "starting" | "active" | "paused" | "stopped" | "finished" | "interrupted" | "waiting";
export type ResearchOutcome = "answered" | "partial" | "unanswered";
export type LabelTone = "ok" | "warn" | "info";

export interface ResearchOpenAsk { question: string; text: string; at: string }
export interface ResearchQuestion {
  id: string; text: string; state: "answered" | "asked" | "blocked" | "trying" | "open"; stateLabel: string; primary: boolean;
}
export interface NotebookResearchQuestion extends ResearchQuestion {
  route: string; routeLabel: string; answeredBy: string[];
  blocked: { route: string; routeLabel: string; reason: string; at: string }[];
  ask: { text: string; at: string; open: boolean } | null;
}
export interface NotebookEvidence {
  id: string; summary: string; known: string[]; gap: string;
  sources: { id: string; title: string; idKind: "doi" | "pmid" | "nct" | "chictr" | "url" | "other" }[];
  searches: { tool: string; query: string; hits: number }[];
}
export interface NotebookFigure { figureId: string; run: string; path: string | null; caption: string }

export interface ResearchTeamCounts {
  entries: number; findings: number; verified: number; runs: number; data: number; deliverables: number; reviews: number;
  /** Runs that stand (a failed run tried again is an attempt of the later one), those re-run, and those whose re-run came out the same. */
  analyses: number; rerun: number; reproduced: number;
}
/** One of the eight steps (`RESEARCH_STEPS`), as the notebook stands. */
export interface ResearchTeamStep { id: string; label: string; code: string; state: "done" | "current" | "waiting"; count: number; summary: string }
export interface ResearchTeamSummary {
  id: string;
  sessionId: string;
  /** The question as it stands (修改研究问题 changes it). */
  title: string;
  /** The person's name for it, when they gave one. */
  name: string | null;
  kind: string;
  kindLabel: string;
  status: ResearchTeamStatus;
  reason: string | null;
  statusAt: string;
  createdAt: string;
  watch: { enabled: boolean; lastAt: string | null; changes: string[] };
  stage: string;
  stageLabel: string;
  counts: ResearchTeamCounts;
  complete: boolean;
  outcome: ResearchOutcome | null;
  outcomeLabel: string | null;
  questions: ResearchQuestion[];
  openAsk: ResearchOpenAsk | null;
  steps: ResearchTeamStep[];
  rounds: number;
  spendCny: number;
  latestRun: { id: string; status: string; startedAt: string | null; finishedAt: string | null } | null;
}

export interface NotebookLabel { id: string; tone: LabelTone; label: string }
export interface NotebookNumber {
  /** The number's own name (「风险比」). */
  label: string; value: number | null; run: string | null; key: string | null; found: number | null; matches: boolean | null;
  published: number | null; agrees: boolean | null; source: string; state: "bound" | "mismatch" | "unbound"; stateLabel: string; publishedLabel?: string;
}
export interface NotebookFinding {
  id: string; entryId: string; at: string; by: string; statement: string; kind: string; kindLabel: string;
  numbers: NotebookNumber[]; runs: string[]; sources: { id: string; title: string }[];
  falsification: { criterion: string; outcome: "supported" | "refuted" | "inconclusive" } | null;
  labels: NotebookLabel[]; verified: boolean;
}
export interface NotebookRun {
  id: string; at: string; by: string; runId: string; interpreter: string | null; engine: string | null; jobId: string | null;
  script: string | null; inputs: { path: string; sha256: string | null }[]; results: { path: string | null; sha256: string | null } | null;
  receipt: string | null; exitCode: number | null; durationMs: number | null; exploratory: boolean; purpose: string; values: number | null; args: string[];
  rerun: { outcome: string; label: string; at: string; differences: { key: string; original: number | null; rerun: number | null }[]; inputsChanged: boolean } | null;
  /** The run that stands for this failed one, when it was tried again. */
  retriedBy: string | null;
  /** Earlier failed attempts of this run. */
  attempts: { runId: string; at: string; exitCode: number | null; durationMs: number | null }[];
}
export interface NotebookData { id: string; at: string; path: string | null; sha256: string | null; bytes: number | null; rows: number | null; columns: string[]; source: string; note: string }
export interface NotebookPlan {
  id: string; at: string; question: string; hypotheses: string[]; target: string; design: string; data: string[]; methods: string[];
  falsification: string[]; successCriterion: string; published: { label: string; value: number; source: string }[];
  amends: string | null; reason: string | null; sha256: string | null; registeredAt: string | null;
  amendments: { id: string; at: string; amends: string | null; reason: string | null }[];
}
export interface NotebookDeliverable {
  id: string; at: string; path: string | null; title: string; template: string | null; versionId: string | null; runId: string | null;
  /** How many times it was recorded as it was revised; the row is its latest. */
  versions?: number;
  numbers: { stated: number; verified: number; untraced: number; label: string; tone: LabelTone; lines: { line: number; numbers: string[]; verdict: string }[] } | null;
}
export interface NotebookReview { id: string; at: string; path: string | null; of: string | null; issues: number | null; summary: string }
export interface NotebookMember { id: string; label: string; holds: string; entries: number; lastAt: string | null; last: string | null }
export interface NotebookViewModel {
  question: { text: string; type: string; at: string } | null;
  questions: NotebookResearchQuestion[];
  evidence: NotebookEvidence[];
  figures: NotebookFigure[];
  outcome: ResearchOutcome | null;
  outcomeLabel: string | null;
  openAsk: ResearchOpenAsk | null;
  plan: NotebookPlan | null;
  data: NotebookData[];
  runs: NotebookRun[];
  findings: NotebookFinding[];
  /** Re-runs and other checks, as recorded. */
  checks: { id: string; at: string; by: string; kind: "check"; check: string; run: string | null; outcome: string }[];
  deliverables: NotebookDeliverable[];
  reviews: NotebookReview[];
  decisions: { id: string; at: string; by: string; kind: string; text: string }[];
  close: { at: string; summary: string } | null;
  stage: string; stageLabel: string; complete: boolean;
  members: NotebookMember[];
  counts: ResearchTeamCounts;
  skipped: number; missing: boolean;
}
/** A file of the research: what it produced, what that rests on, or a record. `runId` is the round that wrote it, for the run file reader. */
export interface ResearchFile {
  path: string; name: string; runId: string | null;
  role: "deliverable" | "presented" | "figure" | "data" | "code" | "result" | "review" | "record";
  title?: string; versions?: number; analysis?: string;
}
export interface NoteContext { kind: "finding" | "plan" | "deliverable" | "run" | "review"; id: string; label: string }
/** Something the person said to the team, and what became of it. */
export interface ResearchNote {
  id: string; at: string; text: string; context: NoteContext | null; question?: boolean;
  delivered: "steer" | "round"; runId: string | null;
  recorded: { at: string; text: string } | null;
  after: { amendments: number; runs: number; findings: number; deliverables: number };
}
export interface ResearchTeamDetail extends ResearchTeamSummary {
  notebook: NotebookViewModel;
  roundList: { id: string; status: string; route: string | null; startedAt: string | null; finishedAt: string | null; costCny: number }[];
  outputs: { results: ResearchFile[]; basis: ResearchFile[]; records: ResearchFile[] };
  notes: ResearchNote[];
  questionChanges: { at: string; from: string }[];
}
export interface ResearchTeamList { available: boolean; evidenceCards?: boolean; teams: ResearchTeamSummary[] }

const query = (projectId: string) => `projectId=${encodeURIComponent(projectId)}`;
const one = (id: string, projectId: string, action = "") => `/research-teams/${encodeURIComponent(id)}${action ? `/${action}` : ""}?${query(projectId)}`;

export function listResearchTeams(projectId: string) {
  return productRequest<ResearchTeamList>(`/research-teams?${query(projectId)}`);
}
export function getResearchTeam(projectId: string, id: string, options: { signal?: AbortSignal } = {}) {
  return productRequest<ResearchTeamDetail>(one(id, projectId), "GET", undefined, options);
}
/** One 「发起课题」. The same `requestId` again is the same 课题, started once. */
export function startResearchTeam(projectId: string, input: { title: string; kind: string; watch: boolean; requestId: string }) {
  return productRequest<ResearchTeamSummary>(`/research-teams?${query(projectId)}`, "POST", input);
}
export function pauseResearchTeam(projectId: string, id: string) { return productRequest<{ id: string; status: ResearchTeamStatus }>(one(id, projectId, "pause"), "POST"); }
/** Answers 409 `agent_run_active` while a round is going. */
export function resumeResearchTeam(projectId: string, id: string) { return productRequest<{ id: string; status: ResearchTeamStatus }>(one(id, projectId, "resume"), "POST"); }
export function stopResearchTeam(projectId: string, id: string) { return productRequest<{ id: string; status: ResearchTeamStatus }>(one(id, projectId, "stop"), "POST"); }
export function noteResearchTeam(projectId: string, id: string, text: string, context: NoteContext | null = null) {
  return productRequest<{ id: string; delivered: "steer" | "round" }>(one(id, projectId, "note"), "POST", context ? { text, context } : { text });
}
/** 修改研究问题: the team is told and amends its plan. */
export function changeResearchQuestion(projectId: string, id: string, text: string) { return productRequest<{ id: string; delivered: "steer" | "round" | null }>(one(id, projectId, "question"), "POST", { text }); }
/** 改名; an empty name puts the question back as the name. */
export function renameResearchTeam(projectId: string, id: string, name: string) { return productRequest<{ id: string; name: string | null }>(one(id, projectId, "rename"), "POST", { name }); }
/** 重新开始: the old notebook is kept aside, the same question starts over in a new conversation. */
export function restartResearchTeam(projectId: string, id: string) { return productRequest<ResearchTeamSummary>(one(id, projectId, "restart"), "POST"); }
/** 删除: the files stay in the project's workspace; `restoreResearchTeam` undoes it. */
export function deleteResearchTeam(projectId: string, id: string) { return productRequest<{ id: string; deleted: true }>(one(id, projectId), "DELETE"); }
export function restoreResearchTeam(projectId: string, id: string) { return productRequest<ResearchTeamSummary>(one(id, projectId, "restore"), "POST"); }
export function watchResearchTeam(projectId: string, id: string, enabled: boolean) { return productRequest<{ id: string; watch: ResearchTeamSummary["watch"] }>(one(id, projectId, "watch"), "POST", { enabled }); }
/** A text file under the 课题's own directory: a script, a results file, the review. */
/** A closed 课题 as a draft evidence card in the person's own zone; `omitted` names the findings a card cannot carry, and why. */
export interface ResearchTeamCard {
  evidence: { id: string };
  zone: { id: string; name?: string };
  created: boolean;
  outcome: "created" | "next_version" | "existing";
  omitted: { findingId: string; reason: string }[];
}
export function publishResearchTeamCard(projectId: string, id: string) {
  return productRequest<ResearchTeamCard>(one(id, projectId, "evidence-card"), "POST", {});
}
export function readResearchTeamFile(projectId: string, id: string, path: string) {
  return productRequest<{ path: string; text: string }>(`/research-teams/${encodeURIComponent(id)}/file?${query(projectId)}&path=${encodeURIComponent(path)}`);
}
function researchDownloadUrl(projectId: string, id: string) {
  const root = webApiBase.endsWith("/api") ? webApiBase : `${webApiBase}/api`;
  return `${root}/projects/${encodeURIComponent(projectId)}/research-teams/${encodeURIComponent(id)}`;
}
export function researchFileRawUrl(projectId: string, id: string, path: string) {
  return `${researchDownloadUrl(projectId, id)}/files/raw?path=${encodeURIComponent(path)}`;
}
export function researchArchiveUrl(projectId: string, id: string) {
  return `${researchDownloadUrl(projectId, id)}/archive`;
}
export function newResearchTeamRequestId(): string {
  return `rt${crypto.randomUUID().replace(/-/g, "")}`;
}
