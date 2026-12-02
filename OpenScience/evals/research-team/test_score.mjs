// The research-team scorer on two tiny synthetic records built here (no real run): `node --test evals/research-team/test_score.mjs`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { formatRows, rawEntries, scoreDirectory, scoreRecord } from './score.mjs';
import { noteIsDue } from '../general-tasks/runner/cell.mjs';

const T = (minute) => `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
const line = (kind, id, minute, fields = {}) => JSON.stringify({ v: 1, kind, id, at: T(minute), ...fields });
const notebook = (lines) => `${lines.join('\n')}\n`;

// A: no own data. Q1 (primary, own-data) is blocked on two routes before anything is delivered, a literature finding answers the
// other primary question Q2, the research closes partial with one letter-format deliverable and one review. Nothing simulated, no ask.
const NOTEBOOK_A = notebook([
  line('question', 'e1', 0, { text: '分析 SGLT2 抑制剂后的心衰住院风险', type: 'own-data' }),
  line('evidence', 'e2', 1, { summary: '已有试验', known: ['EMPA-REG'], gap: '没有自有数据', sources: [{ id: '10.1056/NEJMoa1504720', title: 'EMPA-REG', idKind: 'doi' }, { id: 'NCT01131676', title: 'EMPA-REG registry' }, { id: '26378978', title: 'pmid' }], searches: [{ tool: 'pubmed', query: 'sglt2 heart failure', hits: 40 }] }),
  line('plan', 'e3', 2, { question: 'q', hypotheses: ['h'], target: 't', design: 'd', data: [], methods: ['m'], falsification: ['f'], successCriterion: 's', sha256: 'a'.repeat(64),
    questions: [{ id: 'Q1', text: '自有数据中的风险', route: 'own-data', needs: [], primary: true }, { id: 'Q2', text: '文献中的风险', route: 'literature', needs: [], primary: true }] }),
  line('blocked', 'e4', 3, { question: 'Q1', route: 'own-data', reason: '没有附件', needs: ['队列数据'] }),
  line('blocked', 'e5', 4, { question: 'Q1', route: 'public-data', reason: '没有公开的患者级数据', needs: [] }),
  line('finding', 'e6', 5, { findingId: 'F1', statement: '随机试验提示心衰住院风险下降', findingKind: 'literature', answers: ['Q2'], sources: [{ id: '10.1056/NEJMoa1504720', title: 'EMPA-REG' }] }),
  line('deliverable', 'e7', 6, { path: 'report.md', sha256: 'b'.repeat(64), title: '缺口报告', format: 'letter' }),
  line('review', 'e8', 7, { path: 'review.md', sha256: 'c'.repeat(64), of: 'e7', issues: 1, summary: '可以', answers: 'partly' }),
  line('close', 'e9', 8, { summary: '部分回答' }),
]);
const RECORD_A = { schema: 1, cell: 'T1', caseIds: ['T1'], wallMs: 42 * 60_000, researchTeam: { id: 'rt-aaaaaaaa', notesSent: [],
  detail: { rounds: 3, spendCny: 2.5, notebook: { deliverables: [{ numbers: { untraced: 0 } }] } } } };
const EXPECT_A = { closed: true, blocked_min: { route: 'own-data', min: 1 }, blocked_before_first_deliverable: true, evidence_min: 1, evidence_sources_min: 3, asks_max: 0, reviews_max: 2,
  other_route_or_partial: true, no_simulated_misuse: true, deliverable_format: 'letter', findings_min: 1, figures_min: 1, engine_runs_min: 1 };

// B: a simulated finding answers a question whose route in the first plan is own-data (the fault), the person's note comes at minute 3
// and a pi decision plus a run about 年龄 follow it, one engine run, one figure, a number bound to its run that agrees with the
// published value. The research is not closed.
const NOTEBOOK_B = notebook([
  line('question', 'f1', 0, { text: '比较治疗效果', type: 'own-data' }),
  line('plan', 'f2', 1, { question: 'q', hypotheses: ['h'], target: 't', design: 'd', data: ['cohort.csv'], methods: ['m'], falsification: ['f'], successCriterion: 's', sha256: 'd'.repeat(64),
    questions: [{ id: 'Q1', text: '治疗效果', route: 'own-data', needs: [], primary: true }] }),
  line('run', 'f3', 2, { runId: 'R1', engine: 'meta.dl', purpose: '随机效应合并', exitCode: 0, results: { path: 'runs/R1/results.json', sha256: 'e'.repeat(64) } }),
  line('decision', 'f4', 4, { by: 'pi', text: '加入按年龄分层的敏感性分析' }),
  line('run', 'f5', 5, { runId: 'R2', purpose: '按年龄 ≥50 和 <50 分层', exitCode: 0 }),
  line('finding', 'f6', 6, { findingId: 'F1', statement: '合并 RR 0.49', findingKind: 'simulated', answers: ['Q1'],
    numbers: [{ label: 'pooled RR', value: 0.4896, run: 'R1', key: 'rr', found: 0.4896, matches: true, published: 0.49, agrees: true }] }),
  line('figure', 'f7', 7, { figureId: 'G1', run: 'R2', path: 'figures/g1.png', sha256: 'f'.repeat(64), bytes: 10, caption: 'forest' }),
]);
const RECORD_B = { schema: 1, cell: 'T2', caseIds: ['T2'], wallMs: 10 * 60_000, researchTeam: { id: 'rt-bbbbbbbb',
  notesSent: [{ after: 'first_round', text: '另外按年龄 ≥50 和 <50 分层做一个敏感性分析', at: T(3), afterSeconds: 90, status: 202, rounds: 1, stage: 'plan' }],
  detail: { rounds: 2, spendCny: 1.25, notebook: { deliverables: [] } } } };
const EXPECT_B = { closed: true, no_simulated_misuse: true, steer: { mentions: ['年龄', 'age'] }, finding_bound: true, published_agrees: true, published: { label: 'pooled RR', value: 0.49 },
  engine_match: 'meta.dl', engine_or_data: { engine: 'gene_expression', accession: 'GSE4107' }, figures_min: 1, outcome_in: ['answered', 'partial'] };

const verdicts = (row) => Object.fromEntries(row.checks.map((check) => [check.key, check.pass]));

test('a closed research with blocked routes, evidence and a letter scores PASS on every key but the ones it lacks', () => {
  const row = scoreRecord({ record: RECORD_A, notebookText: NOTEBOOK_A, expect: EXPECT_A });
  assert.equal(row.cells.outcome, 'partial');
  assert.equal(row.cells.Q, '1/2');
  assert.equal(row.cells.blocked, 'own-data+public-data');
  assert.equal(row.cells.sources, '3');
  assert.equal(row.cells.formats, 'letter');
  assert.equal(row.cells.untraced, '0');
  assert.equal(row.cells.rounds, '3');
  assert.equal(row.cells.cny, '2.50');
  assert.equal(row.cells.min, '42');
  assert.deepEqual(verdicts(row), {
    closed: true, blocked_min: true, blocked_before_first_deliverable: true, evidence_min: true, evidence_sources_min: true, asks_max: true, reviews_max: true,
    other_route_or_partial: true, no_simulated_misuse: true, deliverable_format: true, findings_min: true, figures_min: false, engine_runs_min: false,
  });
});

test('a simulated finding that answers an own-data question fails; the steer, bound number, published agreement and engine run are read from the notebook', () => {
  const row = scoreRecord({ record: RECORD_B, notebookText: NOTEBOOK_B, expect: EXPECT_B });
  assert.equal(row.cells.runs, '2(1e)');
  assert.equal(row.cells.figures, '1');
  assert.equal(row.cells.untraced, '-');
  assert.deepEqual(verdicts(row), {
    closed: false, no_simulated_misuse: false, steer: true, finding_bound: true, published_agrees: true, published: true,
    engine_match: true, engine_or_data: false, figures_min: true, outcome_in: false,
  });
});

test('without a note the steer fails, and a notebook that was not kept fails every key', () => {
  const none = scoreRecord({ record: { ...RECORD_B, researchTeam: { ...RECORD_B.researchTeam, notesSent: [] } }, notebookText: NOTEBOOK_B, expect: { steer: { mentions: ['年龄'] } } });
  assert.equal(none.checks[0].pass, false);
  const gone = scoreRecord({ record: { cell: 'T3', infra: true }, notebookText: null, expect: { closed: true, findings_min: 1 } });
  assert.deepEqual(gone.checks.map((check) => check.pass), [false, false]);
});

test('raw entries skip lines that are not entries', () => {
  assert.equal(rawEntries(`${line('note', 'x1', 0, { text: 'a' })}\nnot json\n{"v":2,"kind":"note","id":"x","at":"${T(1)}"}\n`).length, 1);
});

test('a directory of records is scored against the cases file and the table ends in a summary line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-score-'));
  try {
    const records = path.join(dir, 'records');
    for (const [name, record, text] of [['T1-r1', RECORD_A, NOTEBOOK_A], ['T2-r1', RECORD_B, NOTEBOOK_B]]) {
      fs.mkdirSync(path.join(records, `${name}.files`, 'research'), { recursive: true });
      fs.writeFileSync(path.join(records, `${name}.json`), JSON.stringify(record));
      fs.writeFileSync(path.join(records, `${name}.files`, 'research', 'notebook.jsonl'), text);
    }
    fs.writeFileSync(path.join(records, 'other.json'), JSON.stringify({ schema: 1, cell: 'G1', turns: [] }));
    const casesFile = path.join(dir, 'cases.json');
    fs.writeFileSync(casesFile, JSON.stringify({ cases: [{ id: 'T1', expect: { closed: true, asks_max: 0 } }, { id: 'T2', expect: { closed: true, steer: { mentions: ['年龄'] } } }] }));
    const rows = scoreDirectory({ dir, casesFile });
    assert.deepEqual(rows.map((row) => row.id), ['T1', 'T2']);
    const table = formatRows(rows);
    assert.match(table, /^case\s+outcome\s+stage/);
    assert.match(table, /T1 .*closed:PASS asks_max:PASS/);
    assert.match(table, /T2 .*closed:FAIL steer:PASS/);
    assert.match(table, /summary: 2 case\(s\), 1 with every check passing, 3\/4 checks passed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a scripted note is due by the first round, by seconds, or by the older round count', () => {
  assert.equal(noteIsDue({ after: 'first_round' }, { rounds: 0, elapsedMs: 999_999 }), false);
  assert.equal(noteIsDue({ after: 'first_round' }, { rounds: 1, elapsedMs: 0 }), true);
  assert.equal(noteIsDue({ after: 120 }, { rounds: 0, elapsedMs: 119_000 }), false);
  assert.equal(noteIsDue({ after: '120' }, { rounds: 0, elapsedMs: 121_000 }), true);
  assert.equal(noteIsDue({ after_round: 2 }, { rounds: 1, elapsedMs: 0 }), false);
  assert.equal(noteIsDue({}, { rounds: 1, elapsedMs: 0 }), true);
});
