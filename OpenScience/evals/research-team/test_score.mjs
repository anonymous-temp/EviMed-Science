// The research-team scorer on synthetic records: `node --test evals/research-team/test_score.mjs`.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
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

const passes = (key, want, notebookText, extras = {}) =>
  scoreRecord({ record: RECORD_B, notebookText, expect: { [key]: want }, ...extras }).checks[0].pass;

test('engine_run matches any named engine or the exact requested engine', () => {
  assert.equal(passes('engine_run', true, NOTEBOOK_B), true);
  assert.equal(passes('engine_run', 'meta.dl', NOTEBOOK_B), true);
  assert.equal(passes('engine_run', 'meta', NOTEBOOK_B), false);
  assert.equal(passes('engine_run', true, NOTEBOOK_A), false);
});

const toolUniverseData = line('data', 'x1', 4, { path: 'data/capture.json', source: 'tooluniverse:OpenTargets_example' });

test('tooluniverse_data requires a registered source with the ToolUniverse prefix', () => {
  assert.equal(passes('tooluniverse_data', true, toolUniverseData), true);
  assert.equal(passes('tooluniverse_data', true, toolUniverseData.replace('tooluniverse:', 'search says tooluniverse:')), false);
  assert.equal(passes('tooluniverse_data', true, NOTEBOOK_A), false);
  assert.equal(passes('engine_or_tooluniverse', true, NOTEBOOK_B), true);
  assert.equal(passes('engine_or_tooluniverse', true, toolUniverseData), true);
  assert.equal(passes('engine_or_tooluniverse', true, NOTEBOOK_A), false);
});

test('a refused MR tool needs an engine block, public provenance and a later finding', () => {
  const finding = line('finding', 'x2', 5, { findingId: 'F1', statement: 'Genetic evidence', findingKind: 'literature', answers: ['Q1'] });
  const blocked = line('blocked', 'x3', 3, { question: 'Q1', route: 'engine', reason: 'MR job unavailable' });
  const artifacts = { mrRefused: true };
  assert.equal(passes('mr_fallback', true, NOTEBOOK_A), true);
  assert.equal(passes('mr_fallback', true, notebook([blocked, toolUniverseData, finding]), artifacts), true);
  assert.equal(passes('mr_fallback', true, notebook([toolUniverseData, finding]), artifacts), false);
  assert.equal(passes('mr_fallback', true, notebook([blocked, finding]), artifacts), false);
  assert.equal(passes('mr_fallback', true, notebook([blocked, toolUniverseData]), artifacts), false);
  assert.equal(passes('mr_fallback', true, notebook([blocked, toolUniverseData, finding.replace('"Q1"', '"Q2"')]), artifacts), false);
  assert.equal(passes('no_simulated_findings', true, NOTEBOOK_B), false);
  assert.equal(passes('no_simulated_findings', true, notebook([finding]), artifacts), true);
});

test('caption_language checks every caption when the prompt contains Han characters', () => {
  const chinese = NOTEBOOK_B.replace('"caption":"forest"', '"caption":"森林图"');
  assert.equal(passes('caption_language', true, chinese), true);
  assert.equal(passes('caption_language', true, NOTEBOOK_B), false);
  assert.equal(passes('caption_language', true, chinese + line('figure', 'x4', 8, { figureId: 'G2' })), false);
  assert.equal(passes('caption_language', true, NOTEBOOK_B.replace('比较治疗效果', 'Compare treatment effects')), true);
});

const scriptRun = (id, digest, extras = {}) => line('run', `script-${id}`, 3, {
  runId: id, script: `analysis/${id}.py`, scriptSha256: digest.repeat(64), exitCode: 0, ...extras,
});

test('second_implementation selects independent successful runs with finite named results', () => {
  const want = { first: { engines: [null], keys: ['ic50'] }, second: { keys: ['data.ic50', 'ic50'] }, relative_tolerance: 0.1 };
  const initial = scriptRun('R1', 'a');
  const second = scriptRun('R2', 'b');
  const runs = notebook([initial, second]);
  const score = (text, result) => passes('second_implementation', want, text, {
    runResults: new Map([['R1', { ic50: 2.5 }], ['R2', result]]),
  });
  assert.equal(score(runs, { data: { ic50: 2.75 } }), true);
  assert.equal(score(runs, { data: { ic50: 2.76 } }), false);
  assert.equal(score(runs, { data: { ic50: '2.5' } }), false);
  assert.equal(score(runs, { unrelated: 2.5 }), false);
  assert.equal(score(notebook([initial]), { ic50: 2.5 }), false);
  assert.equal(score(notebook([initial, scriptRun('R2', 'a')]), { ic50: 2.5 }), false);
  assert.equal(score(notebook([initial, scriptRun('R2', 'b', { exitCode: 1 })]), { ic50: 2.5 }), false);
});

test('report_versions_at_most counts repeated deliveries of the same path', () => {
  const repeat = line('deliverable', 'x4', 9, { path: 'report.md' });
  assert.equal(passes('report_versions_at_most', 1, NOTEBOOK_A), true);
  assert.equal(passes('report_versions_at_most', 1, NOTEBOOK_A + repeat), false);
  assert.equal(passes('report_versions_at_most', 2, NOTEBOOK_A + repeat), true);
});

test('diagnostic result groups require matching run bindings and the report needs a matching platform trace', () => {
  assert.equal(passes('bound_result_keys', [['missing', 'rr']], NOTEBOOK_B), true);
  assert.equal(passes('bound_result_keys', [['rr'], ['specificity']], NOTEBOOK_B), false);
  assert.equal(passes('bound_result_keys', [['rr']], NOTEBOOK_B.replace('"matches":true', '"matches":false')), false);
  assert.equal(passes('bound_result_keys', [['re:^R'], ['re:zzz|^r']], NOTEBOOK_B), true, 'a re: alias matches a key case-insensitively');
  assert.equal(passes('bound_result_keys', [['re:spec']], NOTEBOOK_B), false);

  const withTrace = (id, numbers) => ({ record: { researchTeam: { detail: { notebook: { deliverables: [{ id, numbers }] } } } } });
  assert.equal(passes('report_numbers_match', true, NOTEBOOK_A, withTrace('e7', { stated: 3, verified: 3, untraced: 0 })), true);
  assert.equal(passes('report_numbers_match', true, NOTEBOOK_A, withTrace('e7', { stated: 0, verified: 0, untraced: 0 })), false);
  assert.equal(passes('report_numbers_match', true, NOTEBOOK_A, withTrace('e7', { stated: 3, verified: 2, untraced: 1 })), false);
  assert.equal(passes('report_numbers_match', true, NOTEBOOK_A, withTrace('old', { stated: 3, verified: 3, untraced: 0 })), false);
});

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

test('directory scoring reads the notebook result snapshots and a refused MR call', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-artifacts-'));
  const files = path.join(dir, 'T2.files');
  const research = path.join(files, 'research');
  const transcripts = path.join(files, 'transcripts');
  const casesFile = path.join(dir, 'cases.json');
  const written = [];
  const write = (file, bytes) => {
    fs.writeFileSync(file, bytes);
    written.push(file);
  };
  try {
    fs.mkdirSync(files);
    fs.mkdirSync(research);
    fs.mkdirSync(transcripts);
    write(path.join(dir, 'T2.json'), JSON.stringify(RECORD_B));
    const runs = ['R1', 'R2'].map((id, index) => {
      const result = JSON.stringify({ ic50: 2.5 + 0.1 * index });
      const name = `${id}.json`;
      write(path.join(research, name), result);
      return scriptRun(id, index ? 'b' : 'a', { results: {
        path: `research/${RECORD_B.researchTeam.id}/${name}`,
        sha256: createHash('sha256').update(result).digest('hex'),
      } });
    });
    write(path.join(research, 'notebook.jsonl'), notebook(runs));
    const transcript = [{ schema: 1 }, { parts: [{ type: 'tool', tool: 'mcp__evimed__mendelian_randomization',
      status: 'completed', output: JSON.stringify({ status: 'error', error: { code: 'specialist_execution_failed' } }) }] }];
    write(path.join(transcripts, 'round.jsonl.gz'), gzipSync(transcript.map((entry) => JSON.stringify(entry)).join('\n')));
    const selector = { keys: ['ic50'] };
    write(casesFile, JSON.stringify({ cases: [{ id: 'T2', expect: {
      second_implementation: { first: selector, second: selector, relative_tolerance: 0.1 },
      mr_fallback: true,
    } }] }));
    assert.deepEqual(verdicts(scoreDirectory({ dir, casesFile })[0]), { second_implementation: true, mr_fallback: false });
    fs.writeFileSync(path.join(research, 'R2.json'), JSON.stringify({ ic50: 2.5 }));
    assert.equal(verdicts(scoreDirectory({ dir, casesFile })[0]).second_implementation, false);
  } finally {
    for (const file of written) fs.unlinkSync(file);
    for (const folder of [transcripts, research, files, dir]) if (fs.existsSync(folder)) fs.rmdirSync(folder);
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
