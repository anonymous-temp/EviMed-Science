import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  RESEARCH_TEAM_KIND_IDS, RESEARCH_TEAM_MEMBER_IDS, deliverableNumbers, entrySummary, nextStep, normalizeEntry, notebookView, parseNotebook,
  researchNotebookPath,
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

test('with no plan the stage is plan, and a run before any plan is exploratory', () => {
  const view = notebookView(parseNotebook([line(question), line({ ...run, at: at(1) })].join('\n')).entries)
  assert.equal(view.stage, 'plan')
  assert.equal(view.runs[0].exploratory, true)
  assert.match(nextStep(view), /notebook\.py plan/)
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
