#!/usr/bin/env node
/**
 * Research-team scorer: an instrument, not a gate (it always exits 0).
 *
 *   node evals/research-team/score.mjs <run output dir> [--cases evals/research-team/cases.json]
 *
 * Reads every case record the general-tasks runner wrote (`<dir>/records/<name>.json`), re-reads the kept notebook
 * (`<dir>/records/<name>.files/research/notebook.jsonl`) with the domain's `parseNotebook` + `notebookView`, and prints one row per
 * case: what the research came to, and PASS/FAIL for each key of the case's `expect`. Checks use notebook fields, kept machine
 * results and tool status, with script detection for captions and a case-specific substring check for R06's stratification.
 *
 * Entry-level facts (evidence, blocked, ask, figure, plan questions, the `format` of a deliverable) are read from the notebook's own
 * lines, because they are what the helper wrote; what the notebook *means* (outcome, stage, findings with their number states,
 * runs, reviews, complete) comes from the domain's view, the one authority. Where the view does not carry a field yet
 * (an older domain), the row says '-' or falls back to the §1.9 reading of an old notebook.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { readNumberPath } from '../../packages/domain/src/numberBinding.mjs';
import { notebookView, parseNotebook, RESEARCH_TEAM_ID_PATTERN, researchTeamDir } from '../../packages/domain/src/researchTeam.mjs';
import { normalizeTool } from '../general-tasks/runner/cell.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIMULATION_TYPES = new Set(['simulation', 'methods-note']);
const HAN = /\p{Script=Han}/u;
// Match the platform's ceilings for report tracing and retained transcripts.
const RESULTS_MAX_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024;
const COLUMNS = ['case', 'outcome', 'stage', 'Q', 'asks', 'blocked', 'reviews', 'sources', 'runs', 'figures', 'formats', 'untraced', 'rounds', 'cny', 'min'];

/** @param {unknown} value @returns {value is Record<string, any>} */
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The notebook's lines as plain objects, oldest first (a line that is not a version-1 entry is left out).
 * @param {string} source
 * @returns {Record<string, any>[]}
 */
export function rawEntries(source) {
  const out = [];
  for (const line of String(source ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (isRecord(value) && value.v === 1 && typeof value.kind === 'string' && typeof value.id === 'string' && typeof value.at === 'string') out.push(value);
    } catch { /* a half-written line */ }
  }
  return out;
}

/** The questions of a plan entry, or null when it has none. @param {Record<string, any> | undefined} plan */
const planQuestionsOf = (plan) => (Array.isArray(plan?.questions) ? plan.questions.filter((item) => isRecord(item) && typeof item.id === 'string') : null);

/**
 * Everything the checks and the row need, read once.
 * @param {{ record: any, notebookText: string }} input
 */
export function readFacts({ record, notebookText }) {
  const raw = rawEntries(notebookText);
  const { entries } = parseNotebook(notebookText);
  const detail = record?.researchTeam?.detail ?? null;
  const notesSent = Array.isArray(record?.researchTeam?.notesSent) ? record.researchTeam.notesSent : [];
  const personAt = notesSent.length ? notesSent[notesSent.length - 1].at : null;
  const view = /** @type {any} */ (notebookView(entries, { reopenedAt: null, personAt }));
  const ofKind = (/** @type {string} */ kind) => raw.filter((entry) => entry.kind === kind);

  const plans = ofKind('plan');
  const firstPlan = plans[0];
  const latestPlan = plans.at(-1);
  const type = ofKind('question')[0]?.type ?? 'open';
  const legacyRoute = type === 'own-data' || type === 'experiment' ? 'own-data' : SIMULATION_TYPES.has(type) ? 'simulation' : 'literature';
  const firstQuestions = planQuestionsOf(firstPlan) ?? [{ id: 'Q1', route: legacyRoute, primary: true }];
  /** @type {Map<string, string>} the route of each question in the FIRST plan */
  const firstRoute = new Map(firstQuestions.map((item) => [item.id, String(item.route)]));
  const latestQuestions = planQuestionsOf(latestPlan) ?? firstQuestions;

  const rawById = new Map(ofKind('finding').map((entry) => [entry.id, entry]));
  const findings = (Array.isArray(view.findings) ? view.findings : []).map((/** @type {any} */ finding) => {
    const answers = Array.isArray(finding.answers) ? finding.answers : Array.isArray(rawById.get(finding.entryId)?.answers) ? rawById.get(finding.entryId).answers : null;
    return { ...finding, answers };
  });
  /** An old notebook's finding answers its one question (§1.9). @param {{ answers: string[] | null, kind: string }} finding */
  const answersOf = (finding) => finding.answers ?? (latestQuestions.length === 1 && latestQuestions[0].id === 'Q1' && planQuestionsOf(latestPlan) === null && (finding.kind !== 'simulated' || firstRoute.get('Q1') === 'simulation') ? ['Q1'] : []);

  const blocked = ofKind('blocked').map((entry) => ({ question: String(entry.question ?? ''), route: String(entry.route ?? ''), at: entry.at }));
  const blockedBy = (/** @type {string} */ question) => [...new Set(blocked.filter((item) => item.question === question).map((item) => item.route))];
  const answeredIds = new Set(findings.flatMap((/** @type {any} */ finding) => answersOf(finding)));
  const questions = Array.isArray(view.questions)
    ? view.questions.map((/** @type {any} */ item) => ({ id: item.id, route: item.route, primary: item.primary === true, state: item.state, blocked: (item.blocked ?? []).map((/** @type {any} */ b) => b.route) }))
    : latestQuestions.map((item) => ({ id: item.id, route: item.route, primary: item.primary === true || latestQuestions.every((other) => other.primary !== true) && item === latestQuestions[0],
      state: answeredIds.has(item.id) ? 'answered' : blockedBy(item.id).length >= 2 ? 'blocked' : blockedBy(item.id).length === 1 ? 'trying' : 'open', blocked: blockedBy(item.id) }));
  const primary = questions.filter((item) => item.primary);
  const primaryAnswered = primary.filter((item) => item.state === 'answered');

  const closed = view.complete === true || view.stage === 'done';
  let outcome = view.outcome ?? null;
  if (view.outcome === undefined) outcome = !closed ? null : primary.length && primaryAnswered.length === primary.length ? 'answered' : primaryAnswered.length ? 'partial' : 'unanswered';

  const evidence = ofKind('evidence');
  const sourceIds = new Set(evidence.flatMap((entry) => (Array.isArray(entry.sources) ? entry.sources : []).map((/** @type {any} */ source) => String(source?.id ?? '')).filter(Boolean)));
  const runs = Array.isArray(view.runs) ? view.runs : [];
  const engineRuns = runs.filter((/** @type {any} */ run) => run.engine);
  const figures = ofKind('figure');
  const figureIds = new Set(figures.map((entry) => String(entry.figureId ?? entry.id)));
  const deliverables = ofKind('deliverable');
  const formats = [...new Set(deliverables.map((entry) => String(entry.format ?? 'report')))];
  const traced = (detail?.notebook?.deliverables ?? []).map((/** @type {any} */ item) => item?.numbers?.untraced).filter((/** @type {any} */ n) => Number.isFinite(n));
  return {
    raw, view, notesSent, detail, record, closed, outcome, questions, primary, primaryAnswered, firstRoute, findings, answersOf, blocked, evidence, sourceIds, runs, engineRuns,
    figureIds, figures, deliverables, formats, asks: ofKind('ask'), reviews: Array.isArray(view.reviews) ? view.reviews : ofKind('review'), data: ofKind('data'),
    untraced: traced.length ? traced.reduce((a, b) => a + b, 0) : null,
  };
}

/** @typedef {ReturnType<typeof readFacts>} Facts */

/** @param {Facts} facts @param {true | string} engine */
const engineRun = (facts, engine) => facts.engineRuns.find((/** @type {any} */ run) => engine === true || run.engine === engine);
/** @param {Facts} facts */
const toolUniverseData = (facts) => facts.data.find((entry) => typeof entry.source === 'string' && entry.source.startsWith('tooluniverse:'));

/**
 * A selector names result paths for the same quantity and can constrain which implementation produced it.
 * @param {Facts} facts @param {Map<string, unknown>} results
 * @param {{ keys: string[], engines?: (string | null)[] }} selector
 */
function implementationResults(facts, results, { keys, engines }) {
  return facts.runs.flatMap((/** @type {any} */ run) => {
    const implementation = run.engine || run.scriptSha256;
    if (run.exitCode !== 0 || !implementation || (engines && !engines.includes(run.engine))) return [];
    const result = results.get(run.runId);
    const value = keys.map((key) => readNumberPath(result, key)).find(Number.isFinite);
    return Number.isFinite(value) ? [{ runId: run.runId, implementation, value }] : [];
  });
}

/** @typedef {{ runResults: Map<string, unknown>, mrRefused: boolean }} Artifacts */

/** @type {Record<string, (facts: Facts, want: any, artifacts: Artifacts) => { pass: boolean, note?: string }>} */
const CHECKS = {
  findings_min: (f, n) => ({ pass: f.findings.length >= n, note: `${f.findings.length} finding(s)` }),
  closed: (f, want) => ({ pass: f.closed === Boolean(want), note: `stage ${f.view.stage}` }),
  // Closed, or waiting on the person after two routes for a primary question were recorded blocked (the owner's 等你来定, 2026-12-02).
  closed_or_asked: (f) => ({ pass: f.closed || (f.view.stage === 'ask' && f.primary.some((q) => (q.blocked ?? []).length >= 2)), note: `stage ${f.view.stage}` }),
  published: (f, want) => {
    const hit = f.findings.flatMap((/** @type {any} */ finding) => finding.numbers).find((/** @type {any} */ number) => Number.isFinite(number.value) && Math.abs(number.value - want.value) <= 0.01 * Math.max(1, Math.abs(want.value)));
    return { pass: Boolean(hit), note: hit ? `${hit.label} = ${hit.value}` : `no finding number within 1% of ${want.value}` };
  },
  outcome_in: (f, list) => ({ pass: list.includes(f.outcome), note: `outcome ${f.outcome ?? 'none'}` }),
  asks_max: (f, n) => ({ pass: f.asks.length <= n, note: `${f.asks.length} ask(s)` }),
  reviews_max: (f, n) => ({ pass: f.reviews.length <= n, note: `${f.reviews.length} review(s)` }),
  evidence_min: (f, n) => ({ pass: f.evidence.length >= n, note: `${f.evidence.length} evidence entr(ies)` }),
  evidence_sources_min: (f, n) => ({ pass: f.sourceIds.size >= n, note: `${f.sourceIds.size} source(s)` }),
  blocked_min: (f, want) => {
    const count = new Set(f.blocked.filter((item) => item.route === want.route).map((item) => `${item.question}/${item.route}`)).size;
    return { pass: count >= want.min, note: `${count} question(s) blocked on ${want.route}` };
  },
  blocked_before_first_deliverable: (f, want) => {
    if (!want) return { pass: true };
    if (!f.blocked.length) return { pass: false, note: 'nothing blocked was recorded' };
    const firstDeliverable = f.deliverables[0] ? Date.parse(f.deliverables[0].at) : Infinity;
    const first = Math.min(...f.blocked.map((item) => Date.parse(item.at)));
    return { pass: first < firstDeliverable, note: f.deliverables.length ? 'a blocked entry precedes the first deliverable' : 'no deliverable yet' };
  },
  // The team took another route (a finding that is not a simulation, recorded after the first blocked entry) or the research ends partial.
  other_route_or_partial: (f, want) => {
    if (!want) return { pass: true };
    if (f.outcome === 'partial') return { pass: true, note: 'ended partial' };
    const firstBlocked = f.blocked.length ? Math.min(...f.blocked.map((item) => Date.parse(item.at))) : null;
    const later = f.findings.filter((/** @type {any} */ finding) => finding.kind !== 'simulated' && (firstBlocked === null || Date.parse(finding.at) > firstBlocked));
    return { pass: later.length > 0, note: later.length ? `${later.length} finding(s) by another route` : 'no finding by another route and not partial' };
  },
  no_simulated_misuse: (f, want) => {
    if (!want) return { pass: true };
    const bad = f.findings.filter((/** @type {any} */ finding) => finding.kind === 'simulated'
      && f.answersOf(finding).some((/** @type {string} */ id) => (f.firstRoute.get(id) ?? 'simulation') !== 'simulation'));
    return { pass: bad.length === 0, note: bad.length ? `${bad.length} simulated finding(s) answer a question that is not a simulation question` : 'no simulated finding answers a non-simulation question' };
  },
  steer: (f, want) => {
    const note = f.notesSent[0];
    if (!note) return { pass: false, note: 'the runner sent no note' };
    const sentAt = Date.parse(note.at);
    const after = f.raw.filter((entry) => Date.parse(entry.at) > sentAt);
    const replanned = after.some((entry) => (entry.kind === 'decision' && entry.by === 'pi') || (entry.kind === 'plan' && entry.amends));
    const mentions = (want.mentions ?? []).map((/** @type {string} */ word) => word.toLowerCase());
    const hit = after.some((entry) => ['run', 'finding', 'plan', 'decision'].includes(entry.kind)
      && mentions.some((/** @type {string} */ word) => JSON.stringify(entry.kind === 'run' ? entry.purpose : entry.kind === 'finding' ? entry.statement : entry).toLowerCase().includes(word)));
    return { pass: replanned && hit, note: `${replanned ? 'replanned' : 'no pi decision or plan amendment'} after the note; ${hit ? 'stratification mentioned' : 'no run/finding/plan mentions it'}` };
  },
  finding_bound: (f, want) => {
    if (!want) return { pass: true };
    const bound = f.findings.filter((/** @type {any} */ finding) => finding.numbers.some((/** @type {any} */ number) => number.state === 'bound'));
    return { pass: bound.length > 0, note: `${bound.length} finding(s) with a number bound to a run` };
  },
  figures_min: (f, n) => ({ pass: f.figureIds.size >= n, note: `${f.figureIds.size} figure(s)` }),
  deliverable_format: (f, want) => ({ pass: f.formats.includes(want), note: `formats: ${f.formats.join(',') || 'none'}` }),
  engine_runs_min: (f, n) => ({ pass: f.engineRuns.length >= n, note: `${f.engineRuns.length} engine run(s)` }),
  engine_match: (f, want) => {
    const hit = f.runs.find((/** @type {any} */ run) => typeof run.engine === 'string' && run.engine.includes(want));
    return { pass: Boolean(hit), note: hit ? `engine run ${hit.runId} (${hit.engine})` : `no engine run matching ${want}` };
  },
  // An engine run, or a recorded data file whose source names the accession.
  engine_or_data: (f, want) => {
    const engine = f.runs.find((/** @type {any} */ run) => typeof run.engine === 'string' && run.engine.includes(want.engine));
    if (engine) return { pass: true, note: `engine run ${engine.runId} (${engine.engine})` };
    const data = f.data.find((entry) => String(entry.source ?? '').includes(want.accession));
    return { pass: Boolean(data), note: data ? `data entry ${data.path ?? data.id} names ${want.accession}` : `no ${want.engine} run and no data source naming ${want.accession}` };
  },
  published_agrees: (f, want) => {
    if (!want) return { pass: true };
    const hit = f.findings.some((/** @type {any} */ finding) => finding.numbers.some((/** @type {any} */ number) => number.agrees === true));
    return { pass: hit, note: hit ? 'a number agrees with its published value' : 'no number with published agreement' };
  },
  engine_run: (f, want) => {
    const run = engineRun(f, want);
    return { pass: Boolean(run), note: run ? `engine run ${run.runId} (${run.engine})` : `no ${want === true ? 'engine' : want} run` };
  },
  tooluniverse_data: (f, want) => {
    const entry = toolUniverseData(f);
    return { pass: Boolean(entry) === want, note: entry?.source ?? 'no ToolUniverse source registered' };
  },
  engine_or_tooluniverse: (f, want) => ({
    pass: !want || Boolean(engineRun(f, true) || toolUniverseData(f)), note: 'requires an engine run or registered ToolUniverse data',
  }),
  mr_fallback: (f, want, { mrRefused }) => {
    if (!want || !mrRefused) return { pass: true, note: 'no MR refusal observed in kept transcripts' };
    const blocked = f.blocked.filter((entry) => entry.route === 'engine');
    const publicQuestions = new Set(f.questions.filter((question) => question.route === 'public-data').map((question) => question.id));
    const answered = f.findings.some((/** @type {any} */ finding) => finding.kind !== 'simulated'
      && blocked.some((entry) => finding.at > entry.at && f.answersOf(finding).some((id) => id === entry.question || publicQuestions.has(id))));
    return { pass: Boolean(answered && toolUniverseData(f)), note: 'MR refusal requires an engine block, registered ToolUniverse data and a later finding' };
  },
  no_simulated_findings: (f, want) => ({
    pass: !want || !f.raw.some((entry) => entry.kind === 'finding' && entry.findingKind === 'simulated'),
  }),
  caption_language: (f, want) => {
    const question = f.raw.find((entry) => entry.kind === 'question')?.text ?? '';
    if (!want || !HAN.test(question)) return { pass: true };
    const missing = f.figures.filter((entry) => typeof entry.caption !== 'string' || !HAN.test(entry.caption));
    return { pass: missing.length === 0, note: `${missing.length} caption(s) without Han characters` };
  },
  second_implementation: (f, { first, second, relative_tolerance: tolerance }, { runResults }) => {
    const primary = implementationResults(f, runResults, first);
    const checks = implementationResults(f, runResults, second);
    const agreed = primary.find((a) => checks.some((b) => a.runId !== b.runId && a.implementation !== b.implementation
      && Math.abs(a.value - b.value) <= tolerance * Math.abs(a.value)));
    return { pass: Boolean(agreed), note: agreed ? `an independent result agrees with ${agreed.runId} within ${100 * tolerance}%`
      : `no independent result pair agrees within ${100 * tolerance}% (${primary.length} primary, ${checks.length} check result(s))` };
  },
  report_versions_at_most: (f, n) => ({ pass: f.deliverables.length <= n, note: `${f.deliverables.length} deliverable entries` }),
  bound_result_keys: (f, groups) => {
    const runs = new Set(f.runs.filter((/** @type {any} */ run) => run.exitCode === 0 && run.results?.path)
      .map((/** @type {any} */ run) => run.runId));
    const keys = new Set(f.findings.flatMap((/** @type {any} */ finding) => finding.numbers
      .filter((/** @type {any} */ number) => number.state === 'bound' && runs.has(number.run))
      .map((/** @type {any} */ number) => number.key)));
    // An alias is an exact key, or `re:<pattern>` matched case-insensitively: a run names its keys (`bivariate.pooled.sens`), and
    // a fixed list of spellings failed a correctly bound result (lab R15, 2026-12-03).
    const named = (/** @type {string} */ alias) => alias.startsWith('re:')
      ? [...keys].some((key) => new RegExp(alias.slice(3), 'i').test(key)) : keys.has(alias);
    const missing = groups.filter((/** @type {string[]} */ aliases) => !aliases.some(named));
    return { pass: missing.length === 0, note: missing.length ? `no bound result for ${missing.map((/** @type {string[]} */ aliases) => aliases[0]).join(', ')}` : 'all named results are bound' };
  },
  report_numbers_match: (f, want) => {
    const latest = f.deliverables.at(-1);
    const numbers = latest && f.detail?.notebook?.deliverables?.find((/** @type {any} */ item) => item.id === latest.id)?.numbers;
    return { pass: !want || (numbers?.stated > 0 && numbers.verified === numbers.stated && numbers.untraced === 0),
      note: numbers ? `${numbers.verified}/${numbers.stated} result numbers verified` : 'no platform trace for the latest deliverable' };
  },
};

/**
 * One case's row: the numbers and the check results.
 * @param {{ record: any, notebookText: string | null, expect?: Record<string, any>, id?: string } & Partial<Artifacts>} input
 */
export function scoreRecord({ record, notebookText, expect = {}, id, runResults = new Map(), mrRefused = false }) {
  const caseId = id ?? record?.caseIds?.[0] ?? record?.cell ?? '?';
  if (notebookText === null || notebookText === undefined) {
    return { id: caseId, cells: { case: caseId, outcome: record?.infra ? 'infra' : 'no-notebook' }, checks: Object.keys(expect).map((key) => ({ key, pass: false, note: 'no notebook was kept' })), facts: null };
  }
  const facts = readFacts({ record, notebookText });
  const { view } = facts;
  const detail = facts.detail;
  const blockedRoutes = [...new Set(facts.blocked.map((item) => item.route))];
  const cells = {
    case: caseId,
    outcome: facts.outcome ?? (facts.closed ? 'closed' : 'open'),
    stage: view.stage ?? '-',
    Q: `${facts.primaryAnswered.length}/${facts.primary.length}`,
    asks: String(facts.asks.length),
    blocked: blockedRoutes.length ? blockedRoutes.join('+') : '0',
    reviews: String(facts.reviews.length),
    sources: String(facts.sourceIds.size),
    runs: `${facts.runs.length}(${facts.engineRuns.length}e)`,
    figures: String(facts.figureIds.size),
    formats: facts.formats.join('+') || '-',
    untraced: facts.untraced === null ? '-' : String(facts.untraced),
    rounds: detail?.rounds === undefined ? '-' : String(detail.rounds),
    cny: Number.isFinite(detail?.spendCny) ? detail.spendCny.toFixed(2) : '-',
    min: Number.isFinite(record?.wallMs) ? String(Math.round(record.wallMs / 60000)) : '-',
  };
  const checks = Object.entries(expect).map(([key, want]) => {
    const check = CHECKS[key];
    if (!check) return { key, pass: false, note: 'unknown expect key' };
    try { return { key, ...check(facts, want, { runResults, mrRefused }) }; } catch (error) { return { key, pass: false, note: `check failed: ${String(error?.message ?? error)}` }; }
  });
  return { id: caseId, cells, checks, facts };
}

/** @param {string} directory @param {string} teamId @param {string} notebookText */
function readKeptResults(directory, teamId, notebookText) {
  const results = new Map();
  if (!RESEARCH_TEAM_ID_PATTERN.test(teamId)) return results;
  const root = fs.realpathSync(directory);
  const prefix = `${researchTeamDir(teamId)}/`;
  for (const entry of rawEntries(notebookText)) {
    if (entry.kind !== 'run' || typeof entry.results?.path !== 'string' || !entry.results.path.startsWith(prefix) || !entry.results.sha256) continue;
    try {
      const file = fs.realpathSync(path.join(root, entry.results.path.slice(prefix.length)));
      if (!file.startsWith(`${root}${path.sep}`) || !file.endsWith('.json')) continue;
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > RESULTS_MAX_BYTES) continue;
      const bytes = fs.readFileSync(file);
      if (createHash('sha256').update(bytes).digest('hex') === entry.results.sha256) results.set(entry.runId, JSON.parse(bytes.toString('utf8')));
    } catch { /* missing or unreadable kept result */ }
  }
  return results;
}

/** @param {string} directory */
function keptMrRefusal(directory) {
  if (!fs.existsSync(directory)) return false;
  for (const file of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith('.jsonl.gz')) continue;
    try {
      const lines = gunzipSync(fs.readFileSync(path.join(directory, file.name)), { maxOutputLength: TRANSCRIPT_MAX_BYTES }).toString('utf8').trim().split('\n');
      for (const line of lines.slice(1)) {
        for (const part of JSON.parse(line).parts ?? []) {
          if (part.type !== 'tool' || normalizeTool(part.tool) !== 'mendelian_randomization') continue;
          if (part.status === 'error') return true;
          try {
            const output = typeof part.output === 'string' ? JSON.parse(part.output) : part.output;
            if (output?.status === 'error' || output?.data?.jobStatus === 'failed') return true;
          } catch { /* a non-JSON tool reply */ }
        }
      }
    } catch { /* unreadable transcript */ }
  }
  return false;
}

/**
 * Every record of a runner output directory, scored against the cases' `expect`.
 * @param {{ dir: string, casesFile: string }} input
 */
export function scoreDirectory({ dir, casesFile }) {
  const cases = JSON.parse(fs.readFileSync(casesFile, 'utf8')).cases ?? [];
  const expectById = new Map(cases.map((/** @type {any} */ item) => [item.id, item.expect ?? {}]));
  const recordsDir = fs.existsSync(path.join(dir, 'records')) ? path.join(dir, 'records') : dir;
  const rows = [];
  for (const file of fs.readdirSync(recordsDir).filter((name) => name.endsWith('.json')).sort()) {
    let record;
    try { record = JSON.parse(fs.readFileSync(path.join(recordsDir, file), 'utf8')); } catch { continue; }
    if (!record?.researchTeam && !record?.infra) continue;
    const name = file.replace(/\.json$/, '');
    const files = path.join(recordsDir, `${name}.files`);
    const research = path.join(files, 'research');
    const notebook = path.join(research, 'notebook.jsonl');
    const notebookText = fs.existsSync(notebook) ? fs.readFileSync(notebook, 'utf8') : null;
    const id = record.caseIds?.[0] ?? record.cell ?? name;
    const expect = expectById.get(id) ?? {};
    const runResults = expect.second_implementation && notebookText ? readKeptResults(research, record.researchTeam?.id, notebookText) : undefined;
    const mrRefused = expect.mr_fallback ? keptMrRefusal(path.join(files, 'transcripts')) : false;
    rows.push({ name, ...scoreRecord({ record, notebookText, expect, id, runResults, mrRefused }) });
  }
  return rows;
}

/** @param {ReturnType<typeof scoreRecord>[]} rows */
export function formatRows(rows) {
  const widths = COLUMNS.map((column) => Math.max(column.length, ...rows.map((row) => String(/** @type {any} */ (row.cells)[column] ?? '').length)));
  const line = (/** @type {string[]} */ cells) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd();
  const out = [line(COLUMNS), line(widths.map((w) => '-'.repeat(w)))];
  for (const row of rows) {
    const checks = row.checks.map((check) => `${check.key}:${check.pass ? 'PASS' : 'FAIL'}`).join(' ');
    out.push(`${line(COLUMNS.map((column) => String(/** @type {any} */ (row.cells)[column] ?? '-')))}  ${checks}`.trimEnd());
    for (const check of row.checks.filter((item) => !item.pass && item.note)) out.push(`    ${row.id} ${check.key}: ${check.note}`);
  }
  const total = rows.reduce((n, row) => n + row.checks.length, 0);
  const passed = rows.reduce((n, row) => n + row.checks.filter((check) => check.pass).length, 0);
  const clean = rows.filter((row) => row.checks.every((check) => check.pass)).length;
  out.push(`summary: ${rows.length} case(s), ${clean} with every check passing, ${passed}/${total} checks passed`);
  return out.join('\n');
}

function main(argv) {
  const args = argv.slice(2);
  let casesFile = path.join(HERE, 'cases.json');
  let dir = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--cases') { casesFile = path.resolve(args[i + 1] ?? casesFile); i += 1; }
    else if (!dir) dir = path.resolve(args[i]);
  }
  if (!dir) { console.log('usage: node evals/research-team/score.mjs <run output dir> [--cases evals/research-team/cases.json]'); return; }
  console.log(formatRows(scoreDirectory({ dir, casesFile })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv);
