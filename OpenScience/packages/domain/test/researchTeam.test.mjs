import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import {
  NOTEBOOK_ENTRY_KINDS, RESEARCH_ROUTES, RESEARCH_STAGES, RESEARCH_TEAM_KIND_IDS, RESEARCH_TEAM_MEMBER_IDS, RESEARCH_TEAM_STATES,
  classifyResearchFiles, deliverableNumbers, entrySummary, memberStep, nextStep, normalizeEntry, notebookView,
  notesProgress, parseNotebook, researchNotebookPath, researchSteps,
} from '../src/researchTeam.mjs'

/** @param {number} minute */
const at = (minute) => `2026-11-30T10:${String(minute).padStart(2, '0')}:00.000Z`
/** @param {Record<string, unknown>} entry */
const line = (entry) => JSON.stringify({ v: 1, ...entry })
const question = { id: 'E1', at: at(0), kind: 'question', by: 'pi', text: '核验一篇 Meta 分析', type: 'verification' }
const plan = { id: 'E2', at: at(1), kind: 'plan', question: 'q', hypotheses: ['h'], target: 'pooled HR', falsification: ['CI crosses 1'], successCriterion: 'within 0.01 of 0.78', published: [{ label: '合并 HR', value: 0.78, source: 'doi:10.1/x' }] }
const data = { id: 'E3', at: at(2), kind: 'data', path: 'research/rt-abcdefgh/data/studies.csv', sha256: 'a'.repeat(64), rows: 12, source: 'Table 2' }
const run = { id: 'E4', at: at(3), kind: 'run', runId: 'R1', interpreter: 'python', script: 'research/rt-abcdefgh/analysis/meta.py', results: { path: 'research/rt-abcdefgh/runs/R1/results.json', sha256: 'b'.repeat(64) }, exitCode: 0 }
const finding = { id: 'E5', at: at(4), kind: 'finding', findingId: 'F1', statement: '合并 HR 为 0.79', findingKind: 'reproduced', runs: ['R1'],
  numbers: [{ label: '合并 HR', value: 0.79, run: 'R1', key: 'pooled.hr', found: 0.7912, matches: true, published: 0.78, agrees: false }],
  falsification: { criterion: 'CI crosses 1', outcome: 'supported' } }

test('a notebook path is under research/<id>', () => {
  assert.equal(researchNotebookPath('rt-abcdefgh'), 'research/rt-abcdefgh/notebook.jsonl')
})

test('vocabularies are closed and non-empty', () => {
  assert.ok(RESEARCH_TEAM_KIND_IDS.includes('verification'))
  assert.ok(RESEARCH_TEAM_MEMBER_IDS.includes('verify') && RESEARCH_TEAM_MEMBER_IDS.includes('pi'))
})

test('a line that is not an entry is skipped and counted, never thrown', () => {
  const { entries, skipped } = parseNotebook([line(question), 'not json', JSON.stringify({ v: 2, id: 'x', at: at(0), kind: 'note' }), line({ id: 'E9', at: at(9), kind: 'mystery' }), ''].join('\n'))
  assert.equal(entries.length, 1)
  assert.equal(skipped, 3)
})

test('an entry keeps only its kind\'s fields, and a path that leaves the workspace is dropped', () => {
  const entry = /** @type {any} */ (normalizeEntry({ v: 1, ...data, path: '../etc/passwd', secret: 'x' }))
  assert.equal(entry.path, null)
  assert.equal('secret' in entry, false)
  assert.equal(entry.by, 'data')
})

test('with no evidence or plan the stage is evidence, and a run before any plan is exploratory', () => {
  const view = notebookView(parseNotebook([line(question), line({ ...run, at: at(1) })].join('\n')).entries)
  assert.equal(view.stage, 'evidence')
  assert.equal(view.runs[0].exploratory, true)
  assert.match(nextStep(view), /notebook\.py evidence/)
})

test('a finding bound to its run, not yet re-run, waits in verify', () => {
  const view = notebookView(parseNotebook([question, plan, data, run, finding].map(line).join('\n')).entries)
  assert.equal(view.stage, 'verify')
  const [only] = view.findings
  assert.equal(only.numbers[0].state, 'bound')
  assert.equal(only.numbers[0].publishedLabel, '与发表值不同')
  assert.ok(only.labels.some((label) => label.id === 'rerun' && label.tone === 'info'))
  assert.ok(only.labels.some((label) => label.id === 'published' && label.tone === 'info'))
  assert.equal(only.verified, false)
})

test('a re-run that agrees verifies the finding and moves the work to writing; a deliverable then waits for review', () => {
  const rerun = { id: 'E6', at: at(5), kind: 'check', check: 'rerun', run: 'R1', outcome: 'identical', compared: 5 }
  const entries = [question, plan, data, run, finding, rerun]
  let view = notebookView(parseNotebook(entries.map(line).join('\n')).entries)
  assert.equal(view.stage, 'write')
  assert.equal(view.findings[0].verified, true)
  const deliverable = { id: 'E7', at: at(6), kind: 'deliverable', path: 'research/rt-abcdefgh/report.md', title: '核验报告' }
  view = notebookView(parseNotebook([...entries, deliverable].map(line).join('\n')).entries)
  assert.equal(view.stage, 'review')
  assert.equal(view.complete, false)
  const review = { id: 'E8', at: at(7), kind: 'review', path: 'research/rt-abcdefgh/review.md', issues: 2 }
  const close = { id: 'E9', at: at(8), kind: 'close', summary: 'done' }
  view = notebookView(parseNotebook([...entries, deliverable, review, close].map(line).join('\n')).entries)
  assert.equal(view.stage, 'done')
  assert.equal(view.complete, true)
  assert.equal(view.members.find((member) => member.id === 'reviewer')?.entries, 1)
})

test('a close before the latest deliverable does not make the work complete', () => {
  const rerun = { id: 'E6', at: at(5), kind: 'check', check: 'rerun', run: 'R1', outcome: 'identical' }
  const entries = [question, plan, data, run, finding, rerun,
    { id: 'E7', at: at(6), kind: 'deliverable', path: 'r.md' }, { id: 'E8', at: at(7), kind: 'review', path: 'v.md' }, { id: 'E9', at: at(8), kind: 'close' },
    { id: 'E10', at: at(9), kind: 'deliverable', path: 'r2.md' }]
  const view = notebookView(parseNotebook(entries.map(line).join('\n')).entries)
  assert.equal(view.complete, false)
  assert.equal(view.stage, 'review')
})

test('a number that did not match its run, a re-run that differs and a missing run are warnings', () => {
  const bad = { ...finding, numbers: [{ label: 'HR', value: 0.5, run: 'R1', key: 'pooled.hr', found: 0.79, matches: false }, { label: 'n', value: 3, run: 'R7', key: 'n' }] }
  const rerun = { id: 'E6', at: at(5), kind: 'check', check: 'rerun', run: 'R1', outcome: 'differs', differences: [{ key: 'pooled.hr', original: 0.79, rerun: 0.81 }] }
  const view = notebookView(parseNotebook([question, plan, run, bad, rerun].map(line).join('\n')).entries)
  const labels = view.findings[0].labels
  assert.ok(labels.some((label) => label.id === 'numbers' && label.tone === 'warn'))
  assert.ok(labels.some((label) => label.id === 'missing-run'))
  assert.equal(view.findings[0].verified, false)
})

test('a finding recorded again under its id replaces the earlier, and supersedes retires another', () => {
  const again = { ...finding, id: 'E6', at: at(5), statement: '合并 HR 为 0.80' }
  const other = { ...finding, id: 'E7', at: at(6), findingId: 'F2', statement: 'new', supersedes: 'F1' }
  const view = notebookView(parseNotebook([question, plan, run, finding, again].map(line).join('\n')).entries)
  assert.equal(view.findings.length, 1)
  assert.equal(view.findings[0].statement, '合并 HR 为 0.80')
  assert.deepEqual(notebookView(parseNotebook([question, plan, run, finding, other].map(line).join('\n')).entries).findings.map((item) => item.id), ['F2'])
})

test('entry summaries are plain sentences', () => {
  assert.equal(entrySummary(normalizeEntry({ v: 1, ...run, purpose: '随机效应合并' })), '完成分析 R1：随机效应合并')
  assert.equal(entrySummary(normalizeEntry({ v: 1, ...plan })), '写定研究方案')
})

test('a deliverable\'s result numbers are traced to the runs\' outputs, and a literature sentence is not counted', () => {
  const outputFiles = [{ path: 'runs/R1/results.json', text: JSON.stringify({ pooled: { hr: 0.7912, lower: 0.71, upper: 0.88 } }) }]
  const ok = deliverableNumbers({ reportText: '合并风险比 HR 0.79（95% CI 0.71–0.88）。', outputFiles })
  assert.equal(ok.untraced, 0)
  assert.equal(ok.tone, 'ok')
  const off = deliverableNumbers({ reportText: '合并风险比 HR 0.69（95% CI 0.71–0.88）。\n既往研究报告 HR 0.62 [3]。', outputFiles })
  assert.equal(off.untraced, 1)
  assert.equal(off.tone, 'warn')
})

test('a research opened again after its close is not complete until it closes again, and stands at update', () => {
  const rerun = { id: 'E6', at: at(5), kind: 'check', check: 'rerun', run: 'R1', outcome: 'identical' }
  const closed = [question, plan, data, run, finding, rerun,
    { id: 'E7', at: at(6), kind: 'deliverable', path: 'r.md' }, { id: 'E8', at: at(7), kind: 'review', path: 'v.md' }, { id: 'E9', at: at(8), kind: 'close' }]
  const entries = parseNotebook(closed.map(line).join('\n')).entries
  assert.equal(notebookView(entries).complete, true)
  const reopened = notebookView(entries, { reopenedAt: at(20) })
  assert.equal(reopened.complete, false)
  assert.equal(reopened.stage, 'update')
  const again = parseNotebook([...closed, { id: 'E10', at: at(21), kind: 'note', text: 'nothing new' }, { id: 'E11', at: at(22), kind: 'close' }].map(line).join('\n')).entries
  assert.equal(notebookView(again, { reopenedAt: at(20) }).complete, true)
})

test('a deliverable recorded again as it is revised is one row, and digit groups are one number', () => {
  const rerun = { id: 'E6', at: at(5), kind: 'check', check: 'rerun', run: 'R1', outcome: 'identical' }
  const entries = [question, plan, data, run, finding, rerun,
    { id: 'E7', at: at(6), kind: 'deliverable', path: 'r.md', title: 'v1' }, { id: 'E8', at: at(7), kind: 'deliverable', path: 'r.md', title: 'v2' }]
  const view = notebookView(parseNotebook(entries.map(line).join('\n')).entries)
  assert.equal(view.deliverables.length, 1)
  assert.equal(view.deliverables[0].title, 'v2')
  assert.equal(view.deliverables[0].versions, 2)
  const outputFiles = [{ path: 'runs/R1/results.json', text: JSON.stringify({ total: 357347, events: 2575, rr: 0.4896 }) }]
  const traced = deliverableNumbers({ reportText: '合计 357,347 人、2 575 例结核；合并 RR 0.49。', outputFiles })
  assert.equal(traced.untraced, 0)
})

test('a refuted hypothesis is a result: it carries no warning and does not unverify the finding', () => {
  const refuted = { ...finding, falsification: { criterion: 'CI crosses 1', outcome: 'refuted' } }
  const rerun = { id: 'E6', at: at(5), kind: 'check', check: 'rerun', run: 'R1', outcome: 'identical' }
  const view = notebookView(parseNotebook([question, plan, data, run, refuted, rerun].map(line).join('\n')).entries)
  assert.equal(view.findings[0].labels.find((label) => label.id === 'falsification')?.tone, 'info')
  assert.equal(view.findings[0].verified, true)
})

/** @param {Record<string, unknown>[]} raw */
const view = (raw) => notebookView(parseNotebook(raw.map(line).join('\n')).entries)

test("a finding's number keeps its own name; what it came to is its state label", () => {
  const [number] = view([question, plan, data, run, finding]).findings[0].numbers
  assert.equal(number.label, '合并 HR')
  assert.deepEqual([number.state, number.stateLabel], ['bound', '对得上运行结果'])
})

test('a failed run tried again is an attempt of the run that stands, not an analysis of its own', () => {
  const failed = { ...run, id: 'E6', at: at(3), runId: 'R0', exitCode: 2, results: null }
  const later = { ...run, id: 'E7', at: at(5), runId: 'R2', purpose: 'pool', exitCode: 0 }
  const again = { ...failed, id: 'E8', runId: 'R1b', purpose: 'pool', script: 'research/rt-abcdefgh/analysis/other.py' }
  const shown = view([question, plan, data, { ...failed, purpose: 'pool' }, again, later])
  const [first, second, third] = shown.runs
  assert.deepEqual([first.retriedBy, second.retriedBy, third.retriedBy], ['R2', 'R2', null])
  assert.deepEqual(third.attempts.map((/** @type {{ runId: string }} */ attempt) => attempt.runId), ['R0', 'R1b'])
  assert.equal(shown.counts.analyses, 1)
  assert.equal(shown.counts.runs, 3)
})

test('eight steps: done before the stage, current at it, waiting after; a closed research is done throughout', () => {
  const working = researchSteps(view([question, plan, data, run, finding]))
  assert.deepEqual(working.map((step) => step.state), ['done', 'done', 'done', 'done', 'current', 'waiting', 'waiting', 'waiting'])
  assert.deepEqual(working.map((step) => step.label), ['证据', '方案', '数据', '分析', '复核', '撰写', '审稿', '结题'])
  assert.equal(working[3].summary, '1 项分析 · 1 条发现')
  assert.deepEqual(researchSteps(view([question])).map((step) => step.state), ['current', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting', 'waiting'])
  const closed = view([question, plan, data, run, finding, { id: 'E6', at: at(5), kind: 'check', check: 'rerun', run: 'R1', outcome: 'identical' },
    { id: 'E7', at: at(6), kind: 'deliverable', path: 'research/rt-abcdefgh/report.md', title: '核验报告' }, { id: 'E8', at: at(7), kind: 'review', path: 'research/rt-abcdefgh/review.md', issues: 2 },
    { id: 'E9', at: at(8), kind: 'close', summary: 'done' }])
  assert.ok(researchSteps(closed).every((step) => step.state === 'done'))
  assert.equal(researchSteps(closed)[4].summary, '1/1 项重跑一致')
})

test("a member's work stands in its step; the secretary's wherever the research is", () => {
  assert.equal(memberStep('stats', 'plan'), 'analysis')
  assert.equal(memberStep('reviewer', 'analysis'), 'review')
  assert.equal(memberStep('secretary', 'verify'), 'verify')
  assert.equal(memberStep('secretary', 'update'), 'evidence')
})

test("each thing the person said meets the next decision of theirs the notebook recorded after it, one each", () => {
  const entries = parseNotebook([
    line(question), line({ id: 'E2', at: at(5), kind: 'decision', by: 'pi', text: '改主要结局' }), line({ id: 'E3', at: at(6), kind: 'decision', by: 'secretary', text: '分工' }),
    line({ id: 'E4', at: at(7), kind: 'plan', amends: 'E1', reason: '结局改了', question: 'q' }), line({ id: 'E5', at: at(9), kind: 'decision', by: 'pi', text: '加两项试验' }),
  ].join('\n')).entries
  const said = notesProgress([{ id: 'n2', at: at(8), text: '再加两项' }, { id: 'n1', at: at(4), text: '结局改为全因死亡' }], entries)
  assert.deepEqual(said.map((note) => [note.id, note.recorded?.text ?? null]), [['n1', '改主要结局'], ['n2', '加两项试验']])
  assert.equal(said[0].after.amendments, 1)
  assert.equal(said[1].after.amendments, 0)
})

test('files: deliverables and what was handed over, then what they rest on, then the records', () => {
  const dir = 'research/rt-abcdefgh'
  const shown = view([question, plan, data, run, finding, { id: 'E7', at: at(6), kind: 'deliverable', path: `${dir}/report.md`, title: '核验报告' },
    { id: 'E8', at: at(7), kind: 'deliverable', path: `${dir}/report.md`, title: '核验报告' }])
  const files = classifyResearchFiles({ id: 'rt-abcdefgh', view: shown, files: [
    { path: `${dir}/report.md`, runId: 'run2', presented: true }, { path: `${dir}/plan.json`, runId: 'run1' }, { path: `${dir}/runs/R1/receipt.json`, runId: 'run1', presented: true },
    { path: 'deliverables/x/summary.md', runId: 'run2', presented: true },
  ] })
  assert.deepEqual(files.results.map((file) => [file.name, file.role, file.versions ?? null]), [['report.md', 'deliverable', 2], ['summary.md', 'presented', null]])
  assert.deepEqual(files.basis.map((file) => file.role), ['data', 'code', 'result'])
  assert.deepEqual(files.records.map((file) => file.name), ['plan.json', 'receipt.json'])
})

const evidence = { id: 'Ee', at: at(1), kind: 'evidence', summary: '已有证据', searches: [{ tool: 'web_search', query: 'systematic review', hits: 0 }] }
const currentPlan = { ...plan, at: at(2), questions: [{ id: 'Q1', text: '主要问题', route: 'own-data' }, { id: 'Q2', text: '次要问题', route: 'literature' }] }
const ownBlocked = { id: 'Eb1', at: at(3), kind: 'blocked', question: 'Q1', route: 'own-data', reason: '没有数据' }
const publicBlocked = { ...ownBlocked, id: 'Eb2', at: at(4), route: 'public-data', reason: '没有公开数据' }
const ask = { id: 'Ea', at: at(5), kind: 'ask', question: 'Q1', text: '能提供数据吗？' }
const literature = { ...finding, findingKind: 'literature', numbers: [], runs: [], falsification: null }
const answered = { ...literature, answers: ['Q1'] }
const gap = { id: 'Ed', at: at(7), kind: 'deliverable', path: 'gap.md', format: 'gap' }
const gapReview = { id: 'Er', at: at(8), kind: 'review', path: 'review.md', answers: 'no' }
const gapClose = { id: 'Ec', at: at(9), kind: 'close' }

test('the research kind, route, entry and waiting vocabularies match the notebook contract', () => {
  assert.deepEqual(RESEARCH_TEAM_KIND_IDS, ['verification', 'own-data', 'experiment', 'triangulation', 'simulation', 'methods-note', 'open'])
  assert.deepEqual(RESEARCH_ROUTES.map(({ id, label }) => [id, label]), [
    ['own-data', '你的数据'], ['public-data', '公开数据'], ['literature', '文献与平台知识'], ['engine', '平台引擎'], ['simulation', '模拟'],
  ])
  assert.deepEqual(NOTEBOOK_ENTRY_KINDS, ['question', 'evidence', 'plan', 'data', 'run', 'finding', 'figure', 'check', 'deliverable', 'review', 'blocked', 'ask', 'decision', 'note', 'close'])
  assert.equal(RESEARCH_TEAM_STATES.waiting, '等你来定')
})

test('evidence recomputes identifier kinds, keeps zero-hit searches, and caps its fields', () => {
  const ids = ['doi: 10.1000/x', 'https://doi.org/10.1371/pone.0000001', 'PMID: 12345', '54321', 'NCT01234567', 'ChiCTR-1234', 'https://example.org/a', 'source-8']
  const [entry] = view([{ ...evidence, summary: 's'.repeat(2001), known: Array(21).fill('k'.repeat(601)), gap: 'g'.repeat(1201),
    sources: ids.map((id) => ({ id, idKind: 'forged', title: 't'.repeat(401) })) }]).evidence
  assert.equal(entry.by, 'intel')
  assert.equal(entry.summary.length, 2000)
  assert.equal(entry.known.length, 20)
  assert.equal(entry.known[0].length, 600)
  assert.equal(entry.gap.length, 1200)
  assert.equal(entry.sources[0].title.length, 400)
  assert.deepEqual(entry.sources.map(({ id, idKind }) => [id, idKind]), [
    ['10.1000/x', 'doi'], ['10.1371/pone.0000001', 'doi'], ['12345', 'pmid'], ['54321', 'pmid'],
    ['NCT01234567', 'nct'], ['ChiCTR-1234', 'chictr'], ['https://example.org/a', 'url'], ['source-8', 'other'],
  ])
  assert.deepEqual(entry.searches, evidence.searches)
  assert.equal(view([{ ...evidence, searches: [] }]).stage, 'evidence')
  assert.equal(view([evidence]).stage, 'plan')
  assert.deepEqual(view([evidence, { ...evidence, id: 'Ee2', at: at(2) }]).evidence.map(({ id }) => id), ['Ee', 'Ee2'])
  assert.equal(researchSteps(view([evidence]))[0].count, 1)
})

test('new question, answer, route, file and format fields are normalized', () => {
  const planned = normalizeEntry({ v: 1, ...currentPlan, questions: [
    { id: 'Q1', text: 'q'.repeat(601), route: 'own-data', needs: Array(21).fill('n'.repeat(301)) },
    { id: 'Q1', text: 'duplicate', route: 'public-data' }, { id: 'Q2', text: 'invalid route', route: 'other' },
  ] })
  assert.ok(planned && 'questions' in planned && planned.questions)
  assert.deepEqual(planned.questions.map(({ id, primary }) => [id, primary]), [['Q1', true]])
  assert.equal(planned.questions[0].text.length, 600)
  assert.equal(planned.questions[0].needs.length, 20)
  assert.equal(planned.questions[0].needs[0].length, 300)
  assert.equal(normalizeEntry({ v: 1, ...ownBlocked, route: 'other' }), null)
  assert.equal(normalizeEntry({ v: 1, ...ask, question: 'Q123' }), null)
  const shown = view([currentPlan, { ...run, package: 'research/rt-abcdefgh/runs/package' }, { ...answered, answers: ['Q1', 'Q1', 'Q99', 'bad'] },
    { ...gap, format: 'letter' }, gapReview, ownBlocked, publicBlocked, ask])
  assert.equal(shown.runs[0].package, 'research/rt-abcdefgh/runs/package')
  assert.equal(view([{ ...run, package: '../outside' }]).runs[0].package, null)
  assert.equal(shown.deliverables[0].format, 'letter')
  assert.equal(view([{ ...gap, format: undefined }]).deliverables[0].format, 'report')
  assert.equal(shown.reviews[0].answers, 'no')
  assert.deepEqual(shown.findings[0].answers, ['Q1', 'Q99'])
  assert.deepEqual(shown.questions.map(({ id, state, answeredBy }) => [id, state, answeredBy]), [['Q1', 'answered', ['F1']], ['Q2', 'open', []]])
})

test('a question shows the newest reason per blocked route and the latest ask', () => {
  const updated = { ...ownBlocked, id: 'Eb3', at: at(4), reason: '数据缺字段' }
  assert.equal(view([currentPlan, ownBlocked, updated]).questions[0].stateLabel, '换路线中')
  const entries = [question, evidence, currentPlan, ownBlocked, updated, publicBlocked, ask]
  const shown = view(entries)
  assert.deepEqual(shown.questions[0], {
    id: 'Q1', text: '主要问题', route: 'own-data', routeLabel: '你的数据', primary: true, state: 'asked', stateLabel: '等你来定',
    answeredBy: [], blocked: [
      { route: 'own-data', routeLabel: '你的数据', reason: '数据缺字段', at: at(4) },
      { route: 'public-data', routeLabel: '公开数据', reason: '没有公开数据', at: at(4) },
    ], ask: { text: ask.text, at: ask.at, open: true },
  })
  assert.deepEqual(shown.openAsk, { question: 'Q1', text: ask.text, at: ask.at })
  assert.equal(shown.stage, 'ask')
  assert.equal(shown.stageLabel, '等你来定')
  assert.match(nextStep(shown), /wait for their answer/)
  assert.equal(researchSteps(shown).find((step) => step.state === 'current')?.id, 'analysis')
  const laterAsk = { ...ask, id: 'Ea2', at: at(7), text: '能提供补充说明吗？' }
  const normalized = parseNotebook([...entries, laterAsk].map(line).join('\n')).entries
  assert.equal(notebookView(normalized, { personAt: at(6) }).openAsk?.text, laterAsk.text)
  assert.equal(notebookView(normalized, { personAt: at(7) }).openAsk?.text, laterAsk.text)
  const replied = notebookView(normalized, { personAt: at(8) })
  assert.equal(replied.openAsk, null)
  assert.equal(replied.questions[0].ask?.open, false)
  assert.equal(replied.questions[0].stateLabel, '走不通')
  assert.equal(view([...entries, { id: 'En', kind: 'note', by: 'pi', at: at(6), text: '我会上传' }]).openAsk, null)
  assert.equal(view([...entries, { id: 'En', kind: 'note', at: at(6), text: 'I can help' }]).openAsk?.text, ask.text)
})

test('only current findings answer questions, and simulations use the original route', () => {
  const simulationPlan = { ...currentPlan, questions: [{ ...currentPlan.questions[0], route: 'simulation' }, currentPlan.questions[1]] }
  const amended = { ...simulationPlan, id: 'Ep2', at: at(3), amends: plan.id }
  const simulated = { ...answered, findingKind: 'simulated' }
  const open = view([question, currentPlan, amended, simulated])
  assert.equal(open.questions[0].state, 'open')
  assert.equal(open.stage, 'analysis')
  assert.match(nextStep(open), /notebook\.py blocked/)
  const realDataAmendment = { ...currentPlan, id: amended.id, at: amended.at, amends: plan.id }
  assert.deepEqual(view([question, simulationPlan, realDataAmendment, simulated]).questions[0].answeredBy, ['F1'])
  assert.equal(view([question, currentPlan, answered, { ...literature, findingId: 'F2', supersedes: 'F1' }]).questions[0].state, 'open')
  assert.equal(view([question, currentPlan, literature]).questions[0].state, 'open')
})

test('legacy plans keep their implied question and their compatible findings', () => {
  for (const [type, route] of [['own-data', 'own-data'], ['experiment', 'own-data'], ['simulation', 'simulation'], ['methods-note', 'simulation'], ['open', 'literature']]) {
    const entries = [{ ...question, type }, plan]
    const [legacy] = view([...entries, literature]).questions
    assert.deepEqual([legacy.id, legacy.text, legacy.primary, legacy.route, legacy.state], ['Q1', plan.question, true, route, 'answered'])
    assert.equal(view([...entries, { ...literature, findingKind: 'simulated' }]).questions[0].state, route === 'simulation' ? 'answered' : 'open')
    assert.equal(view([...entries, { ...literature, answers: [] }]).questions[0].state, 'open')
    assert.equal(view(entries).stage, 'data')
  }
})

test('a gap closes without findings only when the primary questions and asks permit it, and needs no review', () => {
  const entries = [question, currentPlan, ownBlocked, publicBlocked]
  // A gap report has nothing a reviewer could check (2026-12-02): it closes without a review.
  const done = view([...entries, gap, gapClose])
  assert.equal(done.complete, true)
  assert.deepEqual([done.outcome, done.outcomeLabel], ['unanswered', '未回答'])
  assert.equal(view([...entries, gap, gapReview, gapClose]).complete, true)
  // An open ask, or a primary question blocked on one route only, still keeps it open.
  assert.equal(view([...entries, ask, gap, gapClose]).complete, false)
  assert.equal(view([question, currentPlan, ownBlocked, gap, gapClose]).complete, false)
  // Any other deliverable still needs a review after it (or two on record).
  const report = { ...gap, format: 'report' }
  assert.equal(view([...entries, report, gapClose]).complete, false)
  const olderReview = { ...gapReview, at: at(6) }
  assert.equal(view([...entries, olderReview, report, gapClose]).complete, false)
  assert.equal(view([...entries, { ...olderReview, id: 'Er1', at: at(5) }, olderReview, report, gapClose]).complete, true)
  const tiedReview = { ...gapReview, at: report.at }
  assert.equal(view([...entries, tiedReview, report, gapClose]).complete, false)
  assert.equal(view([...entries, report, tiedReview, { ...gapClose, at: report.at }]).complete, true)
})

test('the same figure file recorded under new ids is one figure, the latest', () => {
  /** @param {string} id @param {number} n @param {number} at_ */
  const figure = (id, n, at_) => ({ id: `Ef${n}`, at: at(at_), kind: 'figure', figureId: id, run: 'R1', path: 'research/rt-abcdefgh/figures/coverage.png', caption: `v${n}` })
  const other = { id: 'Ef9', at: at(9), kind: 'figure', figureId: 'G9', run: 'R1', path: 'research/rt-abcdefgh/figures/forest.png', caption: 'forest' }
  const shown = view([question, evidence, currentPlan, data, run, figure('G1', 1, 6), figure('G2', 2, 7), other, figure('G3', 3, 8)])
  assert.deepEqual(shown.figures.map(({ figureId, caption }) => [figureId, caption]), [['G3', 'v3'], ['G9', 'forest']])
  assert.equal(shown.progress.figures, 2)
})

test('progress counts current findings, answers, figures and deliverables and ignores bookkeeping', () => {
  const figure = { id: 'Ef1', at: at(6), kind: 'figure', figureId: 'G1', run: 'R1', path: 'research/rt-abcdefgh/figure.png', caption: '第一版' }
  const revised = { ...figure, id: 'Ef2', at: at(7), path: 'research/rt-abcdefgh/final.svg', caption: 'Final' }
  const entries = [question, evidence, currentPlan, data, run, answered, figure, gap]
  const shown = view(entries)
  assert.deepEqual(shown.progress, { stage: RESEARCH_STAGES.findIndex(({ id }) => id === 'review'), evidence: 1, data: 1, runs: 1, findings: 1, answered: 1, figures: 1, deliverables: 1 })
  const updated = view([...entries, ownBlocked, revised, { ...currentPlan, id: 'Ep2', amends: plan.id }, gapReview, { id: 'En', at: at(9), kind: 'note', text: 'again' }])
  assert.deepEqual(updated.progress, shown.progress)
  assert.deepEqual(updated.figures.map(({ by, path, caption }) => [by, path, caption]), [['stats', revised.path, revised.caption]])
  const files = classifyResearchFiles({ id: 'rt-abcdefgh', view: updated, files: [{ path: 'research/rt-abcdefgh/notebook.jsonl', runId: null, presented: true }] })
  assert.deepEqual(files.results.map(({ name, role }) => [name, role]), [['gap.md', 'deliverable'], ['final.svg', 'figure']])
  assert.deepEqual(files.records.map(({ name }) => name), ['notebook.jsonl'])
  assert.equal(view([{ ...figure, path: '../figure.png' }]).figures[0].path, null)
  assert.equal(view([{ ...figure, path: 'figure.exe' }]).figures[0].path, null)
})

test('new notebook records have summaries, and asks and evidence do not alter note follow-up counts', () => {
  assert.equal(entrySummary(normalizeEntry({ v: 1, ...evidence })), '查明已有证据：已有证据')
  assert.equal(entrySummary(normalizeEntry({ v: 1, ...ownBlocked })), 'Q1 走不通（你的数据）：没有数据')
  assert.equal(entrySummary(normalizeEntry({ v: 1, ...ask })), '请你来定：能提供数据吗？')
  assert.equal(entrySummary(normalizeEntry({ v: 1, id: 'Ef', at: at(4), kind: 'figure', figureId: 'G1', caption: '图注' })), '生成图 G1：图注')
  assert.equal(memberStep('intel', 'analysis'), 'evidence')
  const notes = [{ id: 'n1', at: at(0), text: '数据呢' }]
  assert.deepEqual(notesProgress(notes, parseNotebook([evidence, ownBlocked, ask].map(line).join('\n')).entries), notesProgress(notes, []))
})

test('shared fixtures agree with the research notebook contract', () => {
  const fixtures = new URL('../../../evals/research-team/fixtures/contract/', import.meta.url)
  const expected = JSON.parse(readFileSync(new URL('expected.json', fixtures), 'utf8'))
  const files = readdirSync(fixtures).filter((name) => name.endsWith('.jsonl'))
  assert.deepEqual(files.sort(), Object.keys(expected).sort())
  for (const name of files) {
    const { entries, skipped } = parseNotebook(readFileSync(new URL(name, fixtures), 'utf8'))
    assert.equal(skipped, 0, name)
    const shown = notebookView(entries)
    assert.deepEqual({
      stage: shown.stage, outcome: shown.outcome,
      questions: Object.fromEntries(shown.questions.map(({ id, state }) => [id, state])),
      openAsk: Boolean(shown.openAsk),
    }, expected[name], name)
  }
})

test('the notebook and page report the same untraced estimates beside rate denominators, dates and citations', () => {
  const file = new URL('../../../evals/research-team/fixtures/contract/report-numbers.json', import.meta.url)
  const example = JSON.parse(readFileSync(file, 'utf8'))
  const outputFiles = [{ runId: 'R1', path: 'results.json', text: JSON.stringify(example.results) }]
  const findings = [{ numbers: [{ ...example.finding, matches: true }] }]
  const traced = deliverableNumbers({ reportText: example.report, outputFiles, findings })
  assert.equal(traced.untraced, example.missing.length)
  assert.deepEqual(traced.lines.flatMap((findingLine) => findingLine.numbers), example.missing)
})
