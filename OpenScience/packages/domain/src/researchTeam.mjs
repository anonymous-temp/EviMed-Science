/**
 * 「虚拟课题组」: a long piece of research done by a team the person leads, kept in one notebook.
 *
 * The team plans questions and pursues routes that can answer them. It records prior evidence, what each route found or
 * why it was blocked, and any decision it needs from the person. Computed findings bind to the runs that produced them.
 * The notebook is where the team writes all of it, one line of JSON per entry, in the
 * project's workspace (`research/<id>/notebook.jsonl`), and nowhere else: any round can start from it, a release that kills a
 * round loses nothing but the round, and the page reads the same file the model wrote.
 *
 * The members are named by what they hold, not by a persona. 复核 is a program (`notebook.py rerun`, the number trace below);
 * 审稿 is a session that sees only the notebook and the deliverable; 统计's numbers come only from recorded runs; the person
 * is the one who leads. Who wrote an entry is a closed field (`by`), so the page can say what each member did without
 * reading any prose.
 *
 * Hidden knowledge:
 *
 * - **Facts are recorded by the tool, labels are computed here.** `notebook.py` hashes files, executes scripts, looks a
 *   finding's number up at its key in its run's results and records what it found. Whether that is ✓ or ⚠, whether a
 *   finding is reproduced, exploratory or contradicted, and what stage the work is at, is decided only by `notebookView`,
 *   which both the control plane and the page call. A label never withholds anything (principles 4 and 13).
 * - **A plan written after the analysis is still a plan, and says so.** A run that predates the first plan is exploratory;
 *   a finding that rests on one carries that label. Nothing refuses the run.
 * - **Disagreeing with a published number is a result, not an error.** `agrees: false` on a number with a published value
 *   is the verification finding itself.
 * - **The stage is derived.** It reflects the work on record, from evidence and planning through writing and review,
 *   with an open ask taking priority over unfinished work.
 * - **Done requires a current close.** The deliverable and review conditions must hold, every primary question must
 *   have an answer or two blocked routes, and any ask must be resolved.
 *
 * Pure, browser-safe, no I/O.
 * @module @evimed/domain/researchTeam
 */

import { conclusoryQuantities } from './clinicalEvidence.mjs'
import { numericTraceFindings, outputNumbers } from './numericTraceability.mjs'

export const RESEARCH_TEAM_DOCUMENT_KIND = 'research-team'
export const RESEARCH_NOTEBOOK_VERSION = 1
/** Where a 课题's files live in the project's workspace. */
export const RESEARCH_TEAM_ROOT = 'research'
export const RESEARCH_NOTEBOOK_FILE = 'notebook.jsonl'
/** A 课题's id, as the control plane mints it. */
export const RESEARCH_TEAM_ID_PATTERN = /^rt-[a-z0-9]{8,24}$/

/** @param {string} id */
export function researchTeamDir(id) {
  return `${RESEARCH_TEAM_ROOT}/${id}`
}

/** @param {string} id */
export function researchNotebookPath(id) {
  return `${researchTeamDir(id)}/${RESEARCH_NOTEBOOK_FILE}`
}

/**
 * The kinds of research a team takes on, by what the experiment is. `purpose` and `inputs` are task guidance the start
 * dialog shows (the 2026-10-20 ruling admits a short purpose, inputs and outputs); `example` fills its box.
 */
export const RESEARCH_TEAM_KINDS = Object.freeze([
  Object.freeze({
    id: 'verification', label: '核验已发表的结果',
    purpose: '重新取数、重新计算一篇已发表的研究，看结论现在还成不成立；加入之后发表的新研究，去掉撤稿的。',
    inputs: '论文、DOI 或 PMID', outputs: '核验报告，以及更新后的结果',
    example: '核验 EMPA-REG OUTCOME 之后关于 SGLT2 抑制剂降低心衰住院风险的 Meta 分析，现在加入新试验后结论是否仍然成立',
  }),
  Object.freeze({
    id: 'own-data', label: '用我的数据做研究',
    purpose: '从你接入的病例、处方或登记数据出发，先写定方案和判定标准，再分析。',
    inputs: '数据文件或数据库表', outputs: '研究报告、可复现代码和计算结果',
    example: '用接入的住院病例数据，比较两种抗凝方案出院后 90 天的出血风险',
  }),
  Object.freeze({
    id: 'experiment', label: '实验数据分析',
    purpose: '分析细胞实验、动物实验的数据：先写定方案和判定标准，再按实验设计做统计和出图，写成报告或论文。',
    inputs: '实验数据表（每个重复一行）和实验设计说明', outputs: '分析报告、图表和可复现代码',
    example: '用上传的 CCK-8 数据，比较三种浓度药物处理 48 小时后细胞活力的差异，算 IC50',
  }),
  Object.freeze({
    id: 'triangulation', label: '多证据互证',
    purpose: '同一个问题分别用遗传、药物警戒、临床试验和表达数据去检验，看是否指向同一个结论。',
    inputs: '一个具体的因果问题', outputs: '各条证据的结果和综合判断',
    example: '用孟德尔随机化、FAERS 不良事件和已发表试验，分别检验 GLP-1 受体激动剂与胰腺炎风险的关系',
  }),
  Object.freeze({
    id: 'simulation', label: '模拟与方法',
    purpose: '用模拟比较方法、估算样本量或搜索试验设计，结果全部标明是模拟。',
    inputs: '要比较的方法或设计条件', outputs: '模拟研究报告和代码',
    example: '模拟比较三种处理缺失数据的方法在小样本队列中的偏倚和覆盖率',
  }),
  Object.freeze({
    id: 'methods-note', label: '方法学短文',
    purpose: '针对一个方法学问题做模拟或再分析，写成短文或 letter，结果全部标明来源。',
    inputs: '方法学问题和要比较的方法', outputs: '短文稿、模拟代码和结果',
    example: '比较小样本 Meta 分析中 DerSimonian-Laird 与 HKSJ 方法的区间覆盖率，写成一篇 letter',
  }),
  Object.freeze({
    id: 'open', label: '其他课题',
    purpose: '其他能在电脑上完成的研究：数据公开或由你提供，或可以从文献和平台知识回答。',
    inputs: '研究问题和可用的资料', outputs: '研究报告和可复现的分析',
    example: '',
  }),
])
export const RESEARCH_TEAM_KIND_IDS = Object.freeze(RESEARCH_TEAM_KINDS.map((kind) => kind.id))

/** The members, by what each holds. `holds` is what the page says of them. */
export const RESEARCH_TEAM_MEMBERS = Object.freeze([
  Object.freeze({ id: 'pi', label: '课题负责人', holds: '你：定题、取舍、拍板' }),
  Object.freeze({ id: 'secretary', label: '课题秘书', holds: '排计划、分工、记录进度' }),
  Object.freeze({ id: 'intel', label: '情报', holds: '检索文献、试验登记和新发表的证据' }),
  Object.freeze({ id: 'methods', label: '方法学', holds: '在分析之前写定方案和“什么结果说明错了”' }),
  Object.freeze({ id: 'data', label: '数据', holds: '登记每份数据的版本、来源和字段' }),
  Object.freeze({ id: 'stats', label: '统计', holds: '写代码、跑分析，数字只从运行结果来' }),
  Object.freeze({ id: 'verify', label: '复核', holds: '由程序独立重跑，逐个核对数字' }),
  Object.freeze({ id: 'writer', label: '写作', holds: '从记录生成报告，数字由程序填入' }),
  Object.freeze({ id: 'reviewer', label: '审稿', holds: '不看过程，只看记录和成品，独立提意见' }),
])
export const RESEARCH_TEAM_MEMBER_IDS = Object.freeze(RESEARCH_TEAM_MEMBERS.map((member) => member.id))
const MEMBER_SET = new Set(RESEARCH_TEAM_MEMBER_IDS)

/** What a notebook line may be. */
export const NOTEBOOK_ENTRY_KINDS = Object.freeze(['question', 'evidence', 'plan', 'data', 'run', 'finding', 'figure', 'check', 'deliverable', 'review', 'blocked', 'ask', 'decision', 'note', 'close'])
const ENTRY_KIND_SET = new Set(NOTEBOOK_ENTRY_KINDS)
/** Who writes each kind when the entry does not say (`by`). */
const DEFAULT_AUTHOR = Object.freeze({
  question: 'pi', evidence: 'intel', plan: 'methods', data: 'data', run: 'stats', finding: 'stats', figure: 'stats', check: 'verify', deliverable: 'writer',
  review: 'reviewer', blocked: 'secretary', ask: 'secretary', decision: 'secretary', note: 'secretary', close: 'secretary',
})

/** The routes a question can take, in order. */
export const RESEARCH_ROUTES = Object.freeze([
  Object.freeze({ id: 'own-data', label: '你的数据' }),
  Object.freeze({ id: 'public-data', label: '公开数据' }),
  Object.freeze({ id: 'literature', label: '文献与平台知识' }),
  Object.freeze({ id: 'engine', label: '平台引擎' }),
  Object.freeze({ id: 'simulation', label: '模拟' }),
])
/** @type {Map<string, string>} */
const ROUTE_LABEL = new Map(RESEARCH_ROUTES.map(({ id, label }) => [id, label]))
const QUESTION_STATE_LABEL = Object.freeze({ answered: '已回答', asked: '等你来定', blocked: '走不通', trying: '换路线中', open: '待回答' })
const OUTCOME_LABEL = Object.freeze({ answered: '已回答', partial: '部分回答', unanswered: '未回答' })

/** What kind of evidence a finding is. Beyond 「原文里有这句话」: computed, re-run, simulated, predicted, and nothing found. */
export const FINDING_KINDS = Object.freeze([
  Object.freeze({ id: 'computed', label: '计算得出' }),
  Object.freeze({ id: 'reproduced', label: '复现已发表结果' }),
  Object.freeze({ id: 'simulated', label: '模拟' }),
  Object.freeze({ id: 'prediction', label: '事先登记的预测' }),
  Object.freeze({ id: 'null', label: '阴性结果' }),
  Object.freeze({ id: 'literature', label: '文献结论' }),
])
export const FINDING_KIND_IDS = Object.freeze(FINDING_KINDS.map((kind) => kind.id))

/** What a pre-stated falsification came to. */
export const FALSIFICATION_OUTCOMES = Object.freeze({ supported: '未被推翻', refuted: '被推翻', inconclusive: '无法判定' })
/** What re-running a recorded analysis in a fresh directory came to. */
export const RERUN_OUTCOMES = Object.freeze({ identical: '重跑结果完全一致', within_tolerance: '重跑结果在容差内一致', differs: '重跑结果不一致', failed: '重跑失败' })

/** The work in the order its data dependency gives it. `next` is what the model is told is left; `label` is the page's. */
export const RESEARCH_STAGES = Object.freeze([
  Object.freeze({ id: 'evidence', label: '查证据', next: 'Search what is already known before planning: the literature, guidelines, trial registries, the frontier feed and the person\'s knowledge base; record it with notebook.py evidence — what is known, what the gap is, the sources and the searches, even an empty one.' }),
  Object.freeze({ id: 'plan', label: '写方案', next: 'Write the plan with notebook.py plan before touching the outcome data: question, hypotheses, target quantity, design, data, methods, what result would show it wrong, and the success criterion.' }),
  Object.freeze({ id: 'data', label: '准备数据', next: 'Get the data the plan names and register every file with notebook.py data.' }),
  Object.freeze({ id: 'analysis', label: '分析', next: 'Answer the open primary questions. For each, work on its route; when the route cannot answer it, record notebook.py blocked and take the next route (your data → public data → literature and platform knowledge → platform engines). Record each finding with answers naming the questions it answers.' }),
  Object.freeze({ id: 'ask', label: '等你来定', next: 'The person was asked; wait for their answer. Do not start new work on the asked question.' }),
  Object.freeze({ id: 'verify', label: '复核', next: 'Re-run every analysis a finding rests on with notebook.py rerun, and settle each finding\'s falsification outcome.' }),
  Object.freeze({ id: 'write', label: '撰写', next: 'Write the report as a template with {{n:alias.key|format}} references, render it with research_calculate action=render from the runs\' results, and record it with notebook.py deliver.' }),
  Object.freeze({ id: 'review', label: '审稿', next: 'Hand the notebook and the deliverable to a reviewer sub-agent that sees nothing else, record its review with notebook.py review, answer what it found, then notebook.py close.' }),
  Object.freeze({ id: 'update', label: '更新证据', next: 'Check whether the evidence changed since the research was closed: studies published after the last search, retractions or corrections of cited sources. Recompute what changed as new runs, record the findings again, render and review the report again and close; if nothing changed, record a note of what was checked and close.' }),
  Object.freeze({ id: 'done', label: '完成', next: 'The research is closed. Answer the person if they wrote.' }),
])
/** @type {Map<string, number>} */
const STAGE_INDEX = new Map(RESEARCH_STAGES.map((stage, index) => [stage.id, index]))

/** The 课题's own states, as the control plane keeps them. */
export const RESEARCH_TEAM_STATES = Object.freeze({
  starting: '正在启动', active: '进行中', paused: '已暂停', stopped: '已停止', finished: '已完成', interrupted: '已中断', waiting: '等你来定',
})

const LIMITS = Object.freeze({ entries: 2000, text: 4000, numbers: 40, list: 40 })

/** @param {unknown} value @returns {value is Record<string, any>} */
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
/** @param {unknown} value @param {number} [max] */
const text = (value, max = LIMITS.text) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
/** @param {unknown} value @param {number} [max] @param {number} [size] */
const texts = (value, max = LIMITS.list, size = 600) => (Array.isArray(value) ? value.map((item) => text(item, size)).filter(Boolean).slice(0, max) : typeof value === 'string' && value.trim() ? [text(value, size)] : [])
/** @param {unknown} value */
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
/** @param {unknown} value */
const iso = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null)
/** @param {unknown} value */
const hash = (value) => (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null)
/** @param {unknown} value */
const relativePath = (value) => {
  const raw = text(value, 512)
  if (!raw || raw.startsWith('/') || raw.includes('\\') || raw.split('/').some((part) => part === '' || part === '.' || part === '..')) return null
  return raw
}

const QUESTION_ID = /^Q[0-9]{1,2}$/
const FIGURE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/

/** @param {unknown} value */
function planQuestions(value) {
  if (!Array.isArray(value)) return null
  const questions = []
  const seen = new Set()
  for (const item of value.slice(0, 12)) {
    if (!isRecord(item)) continue
    const id = text(item.id)
    const route = text(item.route)
    const prompt = text(item.text, 600)
    if (!QUESTION_ID.test(id) || seen.has(id) || !ROUTE_LABEL.has(route)) continue
    seen.add(id)
    questions.push({ id, text: prompt, route, needs: texts(item.needs, 20, 300), primary: item.primary === true, explicitPrimary: typeof item.primary === 'boolean' })
  }
  const implicitPrimary = questions.every((item) => !item.explicitPrimary)
  return questions.map(({ explicitPrimary: _explicitPrimary, ...item }, index) => ({ ...item, primary: item.primary || (implicitPrimary && index === 0) }))
}

/** @param {unknown} value */
function evidenceSource(value) {
  const raw = text(value, 200)
  const doi = raw.replace(/^(?:doi:\s*|https:\/\/doi\.org\/)/i, '')
  if (/^10\.\d{4,9}\/\S+$/.test(doi)) return { id: doi, idKind: 'doi' }
  const pmid = /^(?:PMID:?\s*)?(\d{1,9})$/i.exec(raw)
  if (pmid) return { id: pmid[1], idKind: 'pmid' }
  if (/^NCT\d{8}$/.test(raw)) return { id: raw, idKind: 'nct' }
  if (/^ChiCTR[-A-Za-z0-9]{4,30}$/.test(raw)) return { id: raw, idKind: 'chictr' }
  return { id: raw, idKind: /^https?:\/\//i.test(raw) ? 'url' : 'other' }
}

/**
 * One notebook line as the rest of this module reads it, or null for a line that is not an entry. Every field is
 * re-read from the raw value; nothing the line carries beyond its kind's fields reaches a reader.
 * @param {unknown} raw
 */
export function normalizeEntry(raw) {
  if (!isRecord(raw) || raw.v !== RESEARCH_NOTEBOOK_VERSION || !ENTRY_KIND_SET.has(raw.kind)) return null
  const id = text(raw.id, 40)
  const at = iso(raw.at)
  if (!id || !at) return null
  const kind = /** @type {string} */ (raw.kind)
  const by = MEMBER_SET.has(raw.by) ? raw.by : DEFAULT_AUTHOR[/** @type {keyof typeof DEFAULT_AUTHOR} */ (kind)]
  const base = { id, at, kind, by }
  switch (kind) {
    case 'question': return { ...base, text: text(raw.text), type: RESEARCH_TEAM_KIND_IDS.includes(raw.type) ? raw.type : 'open' }
    case 'evidence': {
      const summary = text(raw.summary, 2000)
      const sources = Array.isArray(raw.sources) ? raw.sources.filter(isRecord).slice(0, 40).map((item) => ({
        ...evidenceSource(item.id), title: text(item.title, 400),
      })).filter((item) => item.id) : []
      const searches = Array.isArray(raw.searches) ? raw.searches.filter(isRecord).slice(0, 20).flatMap((item) => {
        const hits = finite(item.hits)
        return hits !== null && Number.isInteger(hits) && hits >= 0
          ? [{ tool: text(item.tool, 60), query: text(item.query, 400), hits }] : []
      }) : []
      if (!summary || (!sources.length && !searches.length)) return null
      return { ...base, summary, known: texts(raw.known, 20), gap: text(raw.gap, 1200), sources, searches }
    }
    case 'plan': return {
      ...base, question: text(raw.question), hypotheses: texts(raw.hypotheses), target: text(raw.target, 1200), design: text(raw.design, 1200),
      data: texts(raw.data), methods: texts(raw.methods), falsification: texts(raw.falsification), successCriterion: text(raw.successCriterion, 1200),
      published: Array.isArray(raw.published) ? raw.published.filter(isRecord).slice(0, LIMITS.numbers).map((item) => ({ label: text(item.label, 200), value: finite(item.value), source: text(item.source, 300) })).filter((item) => item.label && item.value !== null) : [],
      amends: text(raw.amends, 40) || null, reason: text(raw.reason, 1200) || null, sha256: hash(raw.sha256), questions: planQuestions(raw.questions),
    }
    case 'data': return {
      ...base, path: relativePath(raw.path), sha256: hash(raw.sha256), bytes: finite(raw.bytes), rows: finite(raw.rows), columns: texts(raw.columns, 200),
      source: text(raw.source, 600), note: text(raw.note, 1200),
    }
    case 'run': return {
      ...base, runId: text(raw.runId, 40), interpreter: text(raw.interpreter, 20) || null, engine: text(raw.engine, 60) || null, jobId: text(raw.jobId, 160) || null,
      script: relativePath(raw.script), scriptSha256: hash(raw.scriptSha256), package: relativePath(raw.package),
      inputs: Array.isArray(raw.inputs) ? raw.inputs.filter(isRecord).slice(0, LIMITS.list).map((item) => ({ path: relativePath(item.path), sha256: hash(item.sha256) })).filter((item) => item.path) : [],
      results: isRecord(raw.results) ? { path: relativePath(raw.results.path), sha256: hash(raw.results.sha256) } : null,
      receipt: relativePath(raw.receipt), exitCode: finite(raw.exitCode), durationMs: finite(raw.durationMs), exploratory: raw.exploratory === true,
      purpose: text(raw.purpose, 600), values: finite(raw.values), args: texts(raw.args).map((item) => item.slice(0, 400)),
    }
    case 'finding': return {
      ...base, findingId: text(raw.findingId, 40), statement: text(raw.statement, 2000), findingKind: FINDING_KIND_IDS.includes(raw.findingKind) ? raw.findingKind : 'computed',
      numbers: Array.isArray(raw.numbers) ? raw.numbers.filter(isRecord).slice(0, LIMITS.numbers).map((item) => ({
        label: text(item.label, 200), value: finite(item.value), run: text(item.run, 40) || null, key: text(item.key, 300) || null,
        found: finite(item.found), matches: typeof item.matches === 'boolean' ? item.matches : null,
        published: finite(item.published), agrees: typeof item.agrees === 'boolean' ? item.agrees : null, source: text(item.source, 300),
      })).filter((item) => item.label) : [],
      runs: texts(raw.runs, LIMITS.list).map((item) => item.slice(0, 40)),
      ...(Array.isArray(raw.answers) ? { answers: [...new Set(raw.answers.slice(0, 10).map((item) => text(item)).filter((item) => QUESTION_ID.test(item)))] } : {}),
      sources: Array.isArray(raw.sources) ? raw.sources.filter(isRecord).slice(0, LIMITS.list).map((item) => ({ id: text(item.id, 200), title: text(item.title, 400) })).filter((item) => item.id) : [],
      falsification: isRecord(raw.falsification) ? { criterion: text(raw.falsification.criterion, 1200), outcome: Object.hasOwn(FALSIFICATION_OUTCOMES, raw.falsification.outcome) ? raw.falsification.outcome : 'inconclusive' } : null,
      supersedes: text(raw.supersedes, 40) || null,
    }
    case 'figure': {
      const figureId = text(raw.figureId)
      const path = relativePath(raw.path)
      if (!FIGURE_ID.test(figureId)) return null
      return { ...base, figureId, run: text(raw.run, 40), path: path && /\.(?:png|svg|jpe?g|pdf)$/i.test(path) ? path : null,
        sha256: hash(raw.sha256), bytes: finite(raw.bytes), caption: text(raw.caption, 600) }
    }
    case 'check': return {
      ...base, check: raw.check === 'rerun' ? 'rerun' : text(raw.check, 40), run: text(raw.run, 40) || null,
      outcome: Object.hasOwn(RERUN_OUTCOMES, raw.outcome) ? raw.outcome : 'failed', compared: finite(raw.compared),
      differences: Array.isArray(raw.differences) ? raw.differences.filter(isRecord).slice(0, 20).map((item) => ({ key: text(item.key, 300), original: finite(item.original), rerun: finite(item.rerun) })) : [],
      inputsChanged: raw.inputsChanged === true, results: isRecord(raw.results) ? { path: relativePath(raw.results.path), sha256: hash(raw.results.sha256) } : null,
    }
    case 'deliverable': return { ...base, path: relativePath(raw.path), sha256: hash(raw.sha256), title: text(raw.title, 300), template: relativePath(raw.template), versionId: text(raw.versionId, 80) || null,
      format: raw.format === 'manuscript' || raw.format === 'letter' || raw.format === 'gap' ? raw.format : 'report' }
    case 'review': return { ...base, path: relativePath(raw.path), sha256: hash(raw.sha256), of: text(raw.of, 40) || null, issues: finite(raw.issues), summary: text(raw.summary, 2000),
      answers: raw.answers === 'yes' || raw.answers === 'partly' || raw.answers === 'no' ? raw.answers : null }
    case 'blocked': {
      const question = text(raw.question)
      const route = text(raw.route)
      return QUESTION_ID.test(question) && ROUTE_LABEL.has(route)
        ? { ...base, question, route, reason: text(raw.reason, 1200), needs: texts(raw.needs, 20, 300) } : null
    }
    case 'ask': {
      const question = text(raw.question)
      return QUESTION_ID.test(question) ? { ...base, question, text: text(raw.text, 1200), needs: texts(raw.needs, 20, 300) } : null
    }
    case 'decision': case 'note': return { ...base, text: text(raw.text) }
    case 'close': return { ...base, summary: text(raw.summary, 2000) }
    default: return null
  }
}

/**
 * The notebook's text as entries, oldest first, and how many lines were not entries (a reader says so rather than
 * hiding a half-written line).
 * @param {string} source
 */
export function parseNotebook(source) {
  const entries = []
  let skipped = 0
  for (const line of String(source ?? '').split('\n')) {
    if (!line.trim()) continue
    if (entries.length >= LIMITS.entries) { skipped += 1; continue }
    let value
    try { value = JSON.parse(line) } catch { skipped += 1; continue }
    const entry = normalizeEntry(value)
    if (entry) entries.push(entry)
    else skipped += 1
  }
  return { entries, skipped }
}

/** What a finding's number came to against its run. `label` stays the number's own name (「风险比」); this is `stateLabel`. @param {any} number */
function numberState(number) {
  if (number.matches === true) return { state: 'bound', stateLabel: '对得上运行结果' }
  if (number.matches === false) return { state: 'mismatch', stateLabel: '与运行结果不一致' }
  return { state: 'unbound', stateLabel: '没有对应的运行结果' }
}

/** @typedef {{ id: string, text: string, route: string, primary: boolean, needs: string[] }} PlannedQuestion */
/** @typedef {{ question: string, text: string, at: string }} ResearchAsk */
/** @typedef {{ route: string, routeLabel: string, reason: string, at: string }} BlockedRoute */

/** @param {string | undefined} type */
function legacyRoute(type) {
  if (type === 'own-data' || type === 'experiment') return 'own-data'
  if (type === 'simulation' || type === 'methods-note') return 'simulation'
  return 'literature'
}

/**
 * @param {readonly { kind: string, at: string, by: string, question?: string, text?: string }[]} entries
 * @param {Set<string>} questionIds
 * @param {string | null} personAt
 */
function questionAsks(entries, questionIds, personAt) {
  /** @type {Map<string, ResearchAsk & { open: boolean }>} */
  const asks = new Map()
  /** @type {ResearchAsk | null} */
  let openAsk = null
  let personReplied = false
  const personTime = Date.parse(personAt ?? '')
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry.by === 'pi' && (entry.kind === 'decision' || entry.kind === 'note')) personReplied = true
    if (entry.kind !== 'ask' || !entry.question || !questionIds.has(entry.question)) continue
    const ask = { question: entry.question, text: entry.text ?? '', at: entry.at }
    const open = !personReplied && !(personTime > Date.parse(ask.at))
    if (!asks.has(ask.question)) asks.set(ask.question, { ...ask, open })
    if (open && !openAsk) openAsk = ask
  }
  return { asks, openAsk }
}

/**
 * Everything the notebook says, with every label decided. `reopenedAt` is when the platform or the person opened a closed
 * research again. `personAt` is when the person last wrote to the research and answers any earlier ask.
 * @param {readonly any[]} entries normalized, oldest first
 * @param {{ reopenedAt?: string | null, personAt?: string | null }} [options]
 */
export function notebookView(entries, { reopenedAt = null, personAt = null } = {}) {
  const list = Array.isArray(entries) ? entries : []
  const question = list.find((entry) => entry.kind === 'question') ?? null
  const plans = list.filter((entry) => entry.kind === 'plan')
  const plan = plans.at(-1) ?? null
  const firstPlanAt = plans[0]?.at ?? null
  /** @type {Extract<NonNullable<ReturnType<typeof normalizeEntry>>, { known: string[] }>[]} */
  const evidence = list.filter((entry) => entry.kind === 'evidence')
  const data = list.filter((entry) => entry.kind === 'data')
  const runs = list.filter((entry) => entry.kind === 'run')
  const checks = list.filter((entry) => entry.kind === 'check')
  // A deliverable recorded again as it is revised is one deliverable: its latest entry, with how many versions it went through.
  /** @type {Map<string, any>} */
  const deliverableByPath = new Map()
  for (const entry of list) {
    if (entry.kind !== 'deliverable') continue
    const key = entry.path ?? entry.id
    deliverableByPath.set(key, { ...entry, versions: Number(deliverableByPath.get(key)?.versions ?? 0) + 1 })
  }
  const deliverables = [...deliverableByPath.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const reviews = list.filter((entry) => entry.kind === 'review')
  const close = [...list].reverse().find((entry) => entry.kind === 'close') ?? null
  /** @type {Map<string, any>} */
  const runById = new Map()
  for (const run of runs) if (run.runId) runById.set(run.runId, run)
  /** The latest re-run of each run. */
  /** @type {Map<string, any>} */
  const rerunOf = new Map()
  for (const check of checks) if (check.check === 'rerun' && check.run) rerunOf.set(check.run, check)

  // A run that failed (a non-zero exit) and was tried again — a later run for the same purpose or with the same script — is an
  // attempt of that later run, not an analysis of its own: the page folds it under the run that stands.
  /** @type {Map<string, string>} */
  const retriedBy = new Map()
  runs.forEach((run, index) => {
    if (run.exitCode === null || run.exitCode === 0) return
    const later = runs.slice(index + 1).find((next) => (run.purpose && next.purpose === run.purpose) || (run.script && next.script === run.script))
    if (later?.runId && later.runId !== run.runId) retriedBy.set(run.runId, later.runId)
  })
  /** @param {string} id */
  const standing = (id) => { let at = id; for (let hop = 0; hop < runs.length && retriedBy.has(at); hop += 1) at = /** @type {string} */ (retriedBy.get(at)); return at }

  const runViews = runs.map((run) => {
    const rerun = rerunOf.get(run.runId) ?? null
    // Before the first plan, or with no plan at all: what an analysis is when nothing said in advance what it was for.
    const exploratory = run.exploratory === true || !firstPlanAt || Date.parse(run.at) < Date.parse(firstPlanAt)
    const retried = retriedBy.has(run.runId) ? standing(run.runId) : null
    const attempts = runs.filter((other) => other.runId !== run.runId && retriedBy.has(other.runId) && standing(other.runId) === run.runId)
      .map((other) => ({ runId: other.runId, at: other.at, exitCode: other.exitCode, durationMs: other.durationMs }))
    return { ...run, exploratory, retriedBy: retried, attempts, rerun: rerun ? { outcome: rerun.outcome, label: RERUN_OUTCOMES[/** @type {keyof typeof RERUN_OUTCOMES} */ (rerun.outcome)], at: rerun.at, differences: rerun.differences, inputsChanged: rerun.inputsChanged } : null }
  })
  const runView = new Map(runViews.map((run) => [run.runId, run]))

  // A finding recorded again under its id replaces the earlier one; `supersedes` names an earlier id it replaces.
  /** @type {Map<string, any>} */
  const latestFinding = new Map()
  for (const entry of list) {
    if (entry.kind !== 'finding') continue
    latestFinding.set(entry.findingId || entry.id, entry)
  }
  // Only a finding as it now stands retires another, and never itself: a correction recorded as "F1 supersedes F1" (lab,
  // 2026-12-02) is F1 recorded again, and once took F1–F4 out of the view for good while the helper still counted them.
  const superseded = new Set()
  for (const [key, entry] of latestFinding) if (entry.supersedes && entry.supersedes !== key) superseded.add(entry.supersedes)
  const findings = [...latestFinding.entries()].filter(([key]) => !superseded.has(key)).map(([key, finding]) => {
    const numbers = finding.numbers.map((/** @type {any} */ number) => ({ ...number, ...numberState(number),
      ...(number.published !== null ? { publishedLabel: number.agrees === true ? '与发表值一致' : number.agrees === false ? '与发表值不同' : '未与发表值比较' } : {}) }))
    const used = [...new Set([...finding.runs, ...numbers.map((/** @type {any} */ number) => number.run).filter(Boolean)])]
    const usedRuns = used.map((id) => runView.get(id)).filter(Boolean)
    const missingRuns = used.filter((id) => !runById.has(id))
    const reruns = usedRuns.map((run) => run.rerun?.outcome ?? null)
    const reproduced = usedRuns.length > 0 && reruns.every((outcome) => outcome === 'identical' || outcome === 'within_tolerance')
    const rerunFailed = reruns.some((outcome) => outcome === 'differs' || outcome === 'failed')
    const computedKind = finding.findingKind !== 'literature' && finding.findingKind !== 'null'
    /** @type {{ id: string, tone: 'ok' | 'warn' | 'info', label: string }[]} */
    const labels = []
    if (numbers.length) {
      const bound = numbers.filter((/** @type {any} */ number) => number.state === 'bound').length
      labels.push(bound === numbers.length ? { id: 'numbers', tone: 'ok', label: `${numbers.length} 个数字对得上运行结果` } : { id: 'numbers', tone: 'warn', label: `${numbers.length - bound} 个数字没对上运行结果` })
    } else if (computedKind) {
      labels.push({ id: 'numbers', tone: 'warn', label: '没有绑定到运行结果的数字' })
    }
    if (usedRuns.length) {
      labels.push(reproduced ? { id: 'rerun', tone: 'ok', label: '独立重跑一致' } : rerunFailed ? { id: 'rerun', tone: 'warn', label: '独立重跑不一致' } : { id: 'rerun', tone: 'info', label: '待独立重跑' })
    }
    if (missingRuns.length) labels.push({ id: 'missing-run', tone: 'warn', label: `引用了记录里没有的运行 ${missingRuns.join('、')}` })
    if (usedRuns.some((run) => run.exploratory)) labels.push({ id: 'exploratory', tone: 'info', label: '方案写定之前的探索' })
    if (finding.findingKind === 'simulated') labels.push({ id: 'simulated', tone: 'info', label: '模拟结果，不是真实数据' })
    const published = numbers.filter((/** @type {any} */ number) => number.published !== null)
    if (published.length) {
      const agreeing = published.filter((/** @type {any} */ number) => number.agrees === true).length
      labels.push(agreeing === published.length ? { id: 'published', tone: 'ok', label: '与发表值一致' } : { id: 'published', tone: 'info', label: `${published.length - agreeing} 个数与发表值不同` })
    }
    if (finding.falsification) {
      const outcome = finding.falsification.outcome
      // A hypothesis the data refuted is a result like any other, never a defect of the finding: it carries no warning.
      labels.push({ id: 'falsification', tone: outcome === 'supported' ? 'ok' : 'info', label: `证伪检验：${FALSIFICATION_OUTCOMES[/** @type {keyof typeof FALSIFICATION_OUTCOMES} */ (outcome)]}` })
    }
    return {
      id: key, entryId: finding.id, at: finding.at, by: finding.by, statement: finding.statement, kind: finding.findingKind,
      kindLabel: FINDING_KINDS.find((item) => item.id === finding.findingKind)?.label ?? '计算得出',
      numbers, runs: used, sources: finding.sources, falsification: finding.falsification, labels,
      answers: /** @type {string[]} */ (finding.answers ?? []),
      verified: labels.every((label) => label.tone !== 'warn') && (!usedRuns.length || reproduced),
    }
  })

  /** @param {{ questions?: PlannedQuestion[] | null, question: string } | null} item @returns {PlannedQuestion[]} */
  const questionsOf = (item) => item?.questions ?? (item ? [{ id: 'Q1', text: item.question, route: legacyRoute(question?.type), primary: true, needs: [] }] : [])
  const planned = questionsOf(plan)
  const firstRoutes = new Map(questionsOf(plans[0] ?? null).map((item) => [item.id, item.route]))
  const legacyAnswers = plan && !plan.questions && !list.some((entry) => entry.kind === 'finding' && Array.isArray(entry.answers))
  const { asks, openAsk } = questionAsks(list, new Set(planned.map((item) => item.id)), personAt)
  const questions = planned.map(({ id, text: prompt, route, primary }) => {
    const answeredBy = findings.filter((finding) => (finding.answers.includes(id) || (legacyAnswers && id === 'Q1'))
      && (finding.kind !== 'simulated' || firstRoutes.get(id) === 'simulation')).map((finding) => finding.id)
    /** @type {Map<string, BlockedRoute>} */
    const blockedByRoute = new Map()
    for (const entry of list) {
      if (entry.kind !== 'blocked' || entry.question !== id) continue
      blockedByRoute.set(entry.route, { route: entry.route, routeLabel: ROUTE_LABEL.get(entry.route) ?? entry.route, reason: entry.reason, at: entry.at })
    }
    const blocked = [...blockedByRoute.values()]
    const latestAsk = asks.get(id)
    const ask = latestAsk ? { text: latestAsk.text, at: latestAsk.at, open: latestAsk.open } : null
    const state = answeredBy.length ? 'answered' : ask?.open ? 'asked' : blocked.length >= 2 ? 'blocked' : blocked.length ? 'trying' : 'open'
    return { id, text: prompt, route, routeLabel: ROUTE_LABEL.get(route) ?? route, primary, state, stateLabel: QUESTION_STATE_LABEL[state], answeredBy, blocked, ask }
  })
  const primary = questions.filter((item) => item.primary)
  const settled = primary.every((item) => item.answeredBy.length || item.blocked.length >= 2)
  /** @type {Extract<NonNullable<ReturnType<typeof normalizeEntry>>, { figureId: string }>[]} */
  // A figure recorded again — under its id, or the same file under a new id (lab R09, 2026-12-02: one file as G1–G5) — is one figure.
  const figureById = [...new Map(list.filter((entry) => entry.kind === 'figure').map((entry) => [entry.figureId, entry])).values()]
  const figures = [...new Map(figureById.sort((a, b) => list.indexOf(a) - list.indexOf(b)).map((entry) => [entry.path ?? entry.figureId, entry])).values()]
  const latestDeliverable = deliverables.at(-1) ?? null
  const deliveredAt = Date.parse(latestDeliverable?.at ?? '')
  const deliveryIndex = list.findLastIndex((entry) => entry.kind === 'deliverable' && Date.parse(entry.at) === deliveredAt)
  /** @param {{ at: string }} entry */
  const afterDelivery = (entry) => {
    const entryTime = Date.parse(entry.at)
    return entryTime > deliveredAt || (entryTime === deliveredAt && list.indexOf(entry) > deliveryIndex)
  }
  const reviewed = reviews.some(afterDelivery)
  const reopened = reopenedAt && Number.isFinite(Date.parse(reopenedAt)) ? Date.parse(reopenedAt) : null
  const closedBefore = Boolean(close) && reopened !== null && Date.parse(close?.at ?? '') <= reopened
  // A gap report (no primary question could be answered) has nothing a reviewer could check: it closes without a review.
  const complete = Boolean(close && !closedBefore && afterDelivery(close) && (reviewed || reviews.length >= 2 || latestDeliverable?.format === 'gap') && !openAsk && settled)
  const pendingRerun = findings.some((finding) => finding.runs.some((id) => !runView.get(id)?.rerun))
  /** @type {string} */
  const stage = complete ? 'done'
    : closedBefore && !pendingRerun && !openAsk ? 'update'
      : openAsk ? 'ask'
        : !evidence.length && !plan ? 'evidence'
          : !plan ? 'plan'
            : runs.length === 0 && data.length === 0 && findings.length === 0 ? 'data'
              : !settled ? 'analysis'
                : pendingRerun || findings.some((finding) => finding.falsification === null && finding.kind !== 'literature') ? 'verify'
                  : !latestDeliverable ? 'write'
                    : 'review'
  const members = RESEARCH_TEAM_MEMBERS.map((member) => {
    const own = list.filter((entry) => entry.by === member.id)
    const last = own.at(-1) ?? null
    return { id: member.id, label: member.label, holds: member.holds, entries: own.length, lastAt: last?.at ?? null, last: last ? entrySummary(last) : null }
  })
  const answeredPrimary = primary.filter((item) => item.state === 'answered').length
  const outcome = !complete ? null : !answeredPrimary ? 'unanswered' : answeredPrimary === primary.length ? 'answered' : 'partial'
  const stageIndex = STAGE_INDEX.get(stage) ?? 0
  return {
    question: question ? { text: question.text, type: question.type, at: question.at } : null,
    plan: plan ? { ...plan, registeredAt: firstPlanAt, amendments: plans.slice(1).map((item) => ({ id: item.id, at: item.at, amends: item.amends, reason: item.reason })) } : null,
    questions, evidence, figures, openAsk, outcome, outcomeLabel: outcome ? OUTCOME_LABEL[outcome] : null,
    progress: { stage: stageIndex, evidence: evidence.length, data: data.length, runs: runs.length, findings: findings.length,
      answered: questions.filter((item) => item.state === 'answered').length, figures: figures.length, deliverables: deliverables.length },
    data, runs: runViews, findings, checks, deliverables, reviews,
    decisions: list.filter((entry) => entry.kind === 'decision' || entry.kind === 'note'),
    close: close ? { at: close.at, summary: close.summary } : null,
    stage, stageLabel: RESEARCH_STAGES[stageIndex].label, complete, members,
    counts: { entries: list.length, findings: findings.length, verified: findings.filter((finding) => finding.verified).length, runs: runs.length, data: data.length, deliverables: deliverables.length, reviews: reviews.length,
      analyses: runViews.filter((run) => !run.retriedBy).length, reproduced: runViews.filter((run) => !run.retriedBy && (run.rerun?.outcome === 'identical' || run.rerun?.outcome === 'within_tolerance')).length,
      rerun: runViews.filter((run) => !run.retriedBy && run.rerun).length },
  }
}

/**
 * One entry as a line on the page: closed words for the kind, the entry's own short field after them.
 * @param {any} entry
 */
export function entrySummary(entry) {
  const clip = (/** @type {string} */ value, max = 80) => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
  switch (entry?.kind) {
    case 'question': return `提出课题：${clip(entry.text)}`
    case 'evidence': return `查明已有证据：${clip(entry.summary)}`
    case 'plan': return entry.amends ? `修订方案：${clip(entry.reason ?? '')}` : '写定研究方案'
    case 'data': return `登记数据：${entry.path ?? ''}`
    case 'run': return `完成分析 ${entry.runId}${entry.purpose ? `：${clip(entry.purpose, 60)}` : ''}`
    case 'finding': return `记录发现：${clip(entry.statement)}`
    case 'figure': return `生成图 ${entry.figureId}：${clip(entry.caption)}`
    case 'check': return `重跑 ${entry.run ?? ''}：${RERUN_OUTCOMES[/** @type {keyof typeof RERUN_OUTCOMES} */ (entry.outcome)] ?? ''}`
    case 'deliverable': return `生成成果：${entry.title || entry.path || ''}`
    case 'review': return `完成审稿${entry.issues !== null ? `，提出 ${entry.issues} 条意见` : ''}`
    case 'blocked': return `${entry.question} 走不通（${ROUTE_LABEL.get(entry.route) ?? entry.route}）：${clip(entry.reason)}`
    case 'ask': return `请你来定：${clip(entry.text)}`
    case 'decision': return `决定：${clip(entry.text)}`
    case 'note': return clip(entry.text)
    case 'close': return '课题完成'
    default: return ''
  }
}

/**
 * What the next round is told is left: the stage's instruction, in the model's language. A finished notebook has none.
 * @param {ReturnType<typeof notebookView>} view
 */
export function nextStep(view) {
  return RESEARCH_STAGES[STAGE_INDEX.get(view.stage) ?? 0].next
}

/** A finding supplies the metric name, scale and run key for an inequality. Look up that key in
 * the bytes supplied to the trace. A similarly sized value at another key cannot support the bound.
 * @param {readonly {path: string, text: string, runId?: string}[]} files
 * @param {readonly {numbers: {label: string, run?: string, key?: string, matches?: boolean}[]}[]} findings */
function boundMetrics(files, findings) {
  /** @type {Map<string, Set<number>>} */
  const metrics = new Map()
  const byRun = new Map(files.map((file) => [file.runId, file]))
  const parsed = new Map()
  for (const number of findings.flatMap((finding) => finding.numbers)) {
    if (!number.matches || !number.key || !number.run) continue
    // Only stand-alone statistical symbols bind. A subgroup or drug prefix is part of its name.
    const metric = /^([a-zA-Z][a-zA-Z0-9²]*)\s*[(（]%[)）]$/.exec(number.label)
    const file = byRun.get(number.run)
    if (!metric || !file || !file.path.toLowerCase().endsWith('.json')) continue
    if (!parsed.has(file)) {
      try { parsed.set(file, JSON.parse(file.text)) } catch { parsed.set(file, null) }
    }
    let value = parsed.get(file)
    for (const key of number.key.replace(/\[(\d+)\]/g, '.$1').split('.')) {
      value = value && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : null
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    const values = metrics.get(metric[1]) ?? new Set()
    values.add(value)
    metrics.set(metric[1], values)
  }
  return metrics
}

/** Include unlabelled decimals, e.g. a simulation estimate in a Markdown table cell.
 * @param {string} line @param {Map<string, Set<number>>} metrics */
function researchQuantities(line, metrics) {
  /** @type {{literal: string, verdict: 'verified'|'mismatched'|'unsupported'}[]} */
  const bounds = []
  line = line.replace(/(?<![a-zA-Z0-9_])([a-zA-Z][a-zA-Z0-9²]*)[ \t]*(>=|<=|>|<|≥|≤)[ \t]*(\d+(?:\.\d+)?)[ \t]*%/g,
    (expression, metric, operator, literal) => {
      const values = metrics.get(metric)
      if (!values?.size) return expression
      const threshold = Number(literal)
      const holds = [...values].every((v) => operator === '>' ? v > threshold : operator === '<' ? v < threshold
        : operator === '≥' || operator === '>=' ? v >= threshold : v <= threshold)
      bounds.push({ literal, verdict: holds ? 'verified' : 'mismatched' })
      return ' '
    })
  const quantities = conclusoryQuantities(line)
  const labelled = new Set([...quantities].flatMap((token) => token.split('-')))
  for (const match of line.matchAll(/(?<![\w.])\d+\.\d+(?!\w|\.\d)/g)) {
    if (!labelled.has(String(Number(match[0])))) quantities.add(match[0])
  }
  return [...quantities, ...bounds]
}

/**
 * The numbers a deliverable states, traced to what the 课题's runs output. The caller (the control plane) reads the report
 * and the runs' results files; the rule is the platform's one numeric trace (`numericTraceability.mjs`): a result number
 * in a sentence that cites the literature is the literature's and is not counted.
 * @param {{ reportText: string, outputFiles: readonly { path: string, text: string, runId?: string }[], findings?: Parameters<typeof boundMetrics>[1] }} input
 */
export function deliverableNumbers({ reportText, outputFiles, findings: recorded = [] }) {
  // A number written with digit-group separators (357,347 · 357 347 · 357 347) is one number, not two: a format, read as such.
  const normalized = String(reportText ?? '')
    .replace(/(?<![\d.])\d{1,3}(?:[,\u2009\u202f ]\d{3})+(?!\d)/g, (grouped) => grouped.replace(/[,\u2009\u202f ]/g, ''))
    // Numeric metadata has a closed syntax. Keep the rate itself and all quantities beside it.
    .replace(/(?:每|\/|\bper)[ \t]*\d+[ \t]*(?:人年|person[- ]years?\b)/gi, ' ')
    .replace(/(?<!\d)(?:19|20)\d{2}[ \t]*[-–—][ \t]*(?:19|20)\d{2}(?=[ \t]*年)/g, ' ')
    .replace(/数[十百千万亿]+(?=例|人|项)/g, ' ')
    .replace(/\b10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]+/gi, ' ')
  const named = /(?:[<>]=?|[≥≤])[ \t]*\d+(?:\.\d+)?[ \t]*%/.test(normalized) ? boundMetrics(outputFiles, recorded) : new Map()
  const { findings, metrics } = numericTraceFindings({
    reportText: normalized, outputs: outputNumbers(outputFiles), outputLabel: '课题的运行结果', quantities: (line) => researchQuantities(line, named),
  })
  const untraced = metrics.mismatched + metrics.unsupported
  return {
    stated: metrics.stated, verified: metrics.verified, untraced,
    lines: findings.slice(0, 20).map((finding) => ({ line: finding.line, numbers: finding.numbers, verdict: finding.verdict })),
    label: metrics.stated === 0 ? '没有需要核对的结果数字' : untraced === 0 ? `${metrics.stated} 个结果数字都对得上运行结果` : `${untraced} 个数字需要核对来源`,
    tone: metrics.stated > 0 && untraced === 0 ? 'ok' : untraced > 0 ? 'warn' : 'info',
  }
}

/**
 * The research as the person follows it: eight steps in the order the work's data dependency gives them. A step is done, the one
 * the notebook stands at, or still to come; its count and its one line are what the notebook holds for it. The steps are the page's
 * rail and the light ring's stations, so both say the same thing; the notebook's stage decides which one is current.
 */
export const RESEARCH_STEPS = Object.freeze([
  Object.freeze({ id: 'evidence', label: '证据', code: 'EVIDENCE' }),
  Object.freeze({ id: 'plan', label: '方案', code: 'PLAN' }),
  Object.freeze({ id: 'data', label: '数据', code: 'DATA' }),
  Object.freeze({ id: 'analysis', label: '分析', code: 'ANALYZE' }),
  Object.freeze({ id: 'verify', label: '复核', code: 'VERIFY' }),
  Object.freeze({ id: 'write', label: '撰写', code: 'WRITE' }),
  Object.freeze({ id: 'review', label: '审稿', code: 'REVIEW' }),
  Object.freeze({ id: 'close', label: '结题', code: 'CLOSE' }),
])
/** The notebook's stage → the step it is at. An update of a closed research gathers evidence again first. */
const STAGE_STEP = Object.freeze({ evidence: 'evidence', plan: 'plan', data: 'data', analysis: 'analysis', ask: 'analysis', verify: 'verify', write: 'write', review: 'review', update: 'evidence', done: 'close' })
/** Whose work belongs to which step: a closed field of the member, never a reading of what they wrote. The secretary and the person are wherever the research is. */
const MEMBER_STEP = Object.freeze({ methods: 'plan', intel: 'evidence', data: 'data', stats: 'analysis', verify: 'verify', writer: 'write', reviewer: 'review' })

/**
 * The step a member's work stands in, with the research at `stage`.
 * @param {string} member @param {string} stage a `RESEARCH_STAGES` id
 */
export function memberStep(member, stage) {
  return /** @type {Record<string, string>} */ (MEMBER_STEP)[member] ?? /** @type {Record<string, string>} */ (STAGE_STEP)[stage] ?? 'plan'
}

/**
 * The eight steps of one research, from its notebook.
 * @param {ReturnType<typeof notebookView>} view
 * @returns {{ id: string, label: string, code: string, state: 'done' | 'current' | 'waiting', count: number, summary: string }[]}
 */
export function researchSteps(view) {
  const counts = view.counts
  const plan = view.plan
  const latest = view.deliverables.at(-1) ?? null
  const current = view.complete ? -1 : RESEARCH_STEPS.findIndex((step) => step.id === (/** @type {Record<string, string>} */ (STAGE_STEP)[view.stage] ?? 'plan'))
  const facts = {
    evidence: { count: view.evidence.length, summary: view.evidence.length ? `${view.evidence.length} 条证据记录` : '' },
    plan: { count: plan ? 1 + plan.amendments.length : 0, summary: plan ? (plan.amendments.length ? `已写定 · 修订 ${plan.amendments.length} 次` : '已写定') : '' },
    data: { count: counts.data, summary: counts.data ? `${counts.data} 份数据` : '' },
    analysis: { count: counts.analyses, summary: counts.analyses ? `${counts.analyses} 项分析 · ${counts.findings} 条发现` : counts.findings ? `${counts.findings} 条发现` : '' },
    verify: { count: counts.rerun, summary: counts.rerun ? `${counts.reproduced}/${counts.rerun} 项重跑一致` : '' },
    write: { count: counts.deliverables, summary: latest ? `${latest.title || latest.path || '成果'}${latest.versions > 1 ? ` · 第 ${latest.versions} 版` : ''}` : '' },
    review: { count: counts.reviews, summary: counts.reviews ? `${counts.reviews} 次审稿` : '' },
    close: { count: view.complete ? 1 : 0, summary: view.complete ? '已结题' : '' },
  }
  return RESEARCH_STEPS.map((step, index) => ({
    ...step, ...facts[/** @type {keyof typeof facts} */ (step.id)],
    state: view.complete || (current >= 0 && index < current) ? 'done' : index === current ? 'current' : 'waiting',
  }))
}

/**
 * What became of each thing the person said to the team: the notebook's next decision of the person's that came after it (in
 * order, one each), and what the notebook gained since — closed counts of entries, never a reading of the words.
 * @param {readonly { id: string, at: string, text: string }[]} notes oldest first
 * @param {readonly any[]} entries the notebook, normalized, oldest first
 */
export function notesProgress(notes, entries) {
  const list = Array.isArray(entries) ? entries : []
  const decisions = list.filter((entry) => entry.kind === 'decision' && entry.by === 'pi')
  const claimed = new Set()
  return [...(Array.isArray(notes) ? notes : [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((note) => {
    const from = Date.parse(note.at)
    const recorded = decisions.find((entry) => !claimed.has(entry.id) && Date.parse(entry.at) >= from) ?? null
    if (recorded) claimed.add(recorded.id)
    const since = list.filter((entry) => Date.parse(entry.at) >= from)
    const after = {
      amendments: since.filter((entry) => entry.kind === 'plan' && entry.amends).length,
      runs: since.filter((entry) => entry.kind === 'run').length,
      findings: since.filter((entry) => entry.kind === 'finding').length,
      deliverables: since.filter((entry) => entry.kind === 'deliverable').length,
    }
    return { ...note, recorded: recorded ? { at: recorded.at, text: recorded.text } : null, after }
  })
}

/** Files of a research that are the platform's own bookkeeping and never a reader's: by name, a closed list. */
const RECORD_FILE = /(?:^|\/)(?:notebook\.jsonl|receipt\.json|[^/]*\.template\.md)$/

/**
 * A research's files in three kinds, by what its notebook says of them: what it produced (成果: deliverables, figures, and
 * what a round handed over), what that rests on (依据: data, code, run results, reviews), and the rest (记录: the notebook,
 * which also holds evidence and asks, receipts, templates, findings as files, re-run copies). `files` are what the rounds wrote, with
 * the round that wrote each.
 * @param {{ id: string, view: ReturnType<typeof notebookView>, files: readonly { path: string, runId: string | null, presented?: boolean }[] }} input
 */
export function classifyResearchFiles({ id, view, files }) {
  const dir = `${researchTeamDir(id)}/`
  /** @type {Map<string, { path: string, runId: string | null, presented: boolean }>} */
  const known = new Map()
  for (const file of Array.isArray(files) ? files : []) {
    if (!file?.path || known.has(file.path)) continue
    known.set(file.path, { path: file.path, runId: file.runId ?? null, presented: file.presented === true })
  }
  /** A notebook path is relative to the workspace (`research/rt-…/report.md`). @param {string | null | undefined} path */
  const add = (path) => { if (path && !known.has(path)) known.set(path, { path, runId: null, presented: false }) }
  const deliverables = view.deliverables
  const standing = view.runs.filter((run) => !run.retriedBy)
  for (const item of deliverables) add(item.path)
  for (const figure of view.figures) add(figure.path)
  for (const item of view.data) add(item.path)
  for (const run of standing) { add(run.script); add(run.results?.path) }
  for (const review of view.reviews) add(review.path)

  /** @type {Map<string, { role: string, title?: string, versions?: number, at?: string, runId?: string }>} */
  const role = new Map()
  for (const item of deliverables) if (item.path) role.set(item.path, { role: 'deliverable', title: item.title, versions: item.versions, at: item.at })
  for (const figure of view.figures) if (figure.path && !role.has(figure.path)) role.set(figure.path, { role: 'figure', title: figure.caption, runId: figure.run, at: figure.at })
  for (const item of view.data) if (item.path && !role.has(item.path)) role.set(item.path, { role: 'data', at: item.at })
  for (const run of standing) {
    if (run.script && !role.has(run.script)) role.set(run.script, { role: 'code', runId: run.runId, at: run.at })
    if (run.results?.path && !role.has(run.results.path)) role.set(run.results.path, { role: 'result', runId: run.runId, at: run.at })
  }
  for (const review of view.reviews) if (review.path && !role.has(review.path)) role.set(review.path, { role: 'review', at: review.at })

  const name = (/** @type {string} */ path) => path.split('/').pop() || path
  const results = [], basis = [], records = []
  for (const file of known.values()) {
    const said = role.get(file.path)
    const row = { path: file.path, name: name(file.path), runId: file.runId, ...(said ? { role: said.role, ...(said.title ? { title: said.title } : {}), ...(said.versions ? { versions: said.versions } : {}), ...(said.runId ? { analysis: said.runId } : {}) } : { role: 'record' }) }
    if (said?.role === 'deliverable' || said?.role === 'figure') results.push(row)
    else if (said) basis.push(row)
    else if (file.presented && !RECORD_FILE.test(file.path) && !/\.json$/.test(file.path)) results.push({ ...row, role: 'presented' })
    else records.push(row)
  }
  const order = { data: 0, code: 1, result: 2, review: 3 }
  basis.sort((a, b) => (/** @type {Record<string, number>} */ (order)[a.role] ?? 9) - (/** @type {Record<string, number>} */ (order)[b.role] ?? 9) || a.path.localeCompare(b.path))
  records.sort((a, b) => Number(!a.path.startsWith(dir)) - Number(!b.path.startsWith(dir)) || a.path.localeCompare(b.path))
  return { results, basis, records }
}
