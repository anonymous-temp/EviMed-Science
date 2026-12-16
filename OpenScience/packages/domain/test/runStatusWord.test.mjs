// UX-4 / UX-5 (2026-12-11): one function gives a run its status word, and a run whose analysis did not run is never 已完成.
// Seeded generator loops; the ids are in the names.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ANALYSIS_NOT_RUN_CODE, analysisNotRunMessage, errorCodeMessage, errorCodeOutcome, runOutcomeKind, runStatusWord } from '../index.mjs';

/** @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (/** @type {() => number} */ next, /** @type {readonly any[]} */ list) => list[Math.floor(next() * list.length)];
const CASES = 400;

test('UX-4 original cases: the D4-5 peer review with no manuscript and the D5-1 MR that failed at its source are 未完成, with the reason and the files', () => {
  for (const [detail, words] of [['not_started_missing_input', '没有拿到需要的输入文件'], ['failed_at_source_resolution', '没能读到所需的公开数据']]) {
    const run = { status: 'succeeded', errorCode: ANALYSIS_NOT_RUN_CODE, verification: null };
    assert.equal(runStatusWord(run).label, '未完成');
    assert.equal(runOutcomeKind(run), 'upstream');
    assert.equal(errorCodeMessage(ANALYSIS_NOT_RUN_CODE, detail), `这次没有完成分析：${words}。已写出的文件仍在对话里。`);
  }
  assert.equal(analysisNotRunMessage('some_new_engine_word'), '这次没有完成分析：分析没有开始或中途停止。已写出的文件仍在对话里。');
  assert.equal(errorCodeOutcome(ANALYSIS_NOT_RUN_CODE), 'upstream');
});

test('UX-5 property: the word follows the record — a run with the no-analysis code is never 已完成 or 待核对, and a delivery is 待核对 exactly when something is owed', () => {
  const next = prng(5);
  const statuses = ['running', 'succeeded', 'failed', 'canceled'];
  const codes = [null, null, ANALYSIS_NOT_RUN_CODE, 'runtime_session_error', 'model_empty_reply'];
  const verifications = [null, 'unverified', 'unchecked'];
  for (let index = 0; index < CASES; index += 1) {
    const run = {
      status: pick(next, statuses), errorCode: pick(next, codes), verification: pick(next, verifications),
      phase: next() < 0.2 ? 'degraded' : null,
      claimSummary: next() < 0.5 ? { total: 1 + Math.floor(next() * 20), unverified: Math.floor(next() * 5) } : null,
    };
    const word = runStatusWord(run);
    if (run.status === 'running') assert.equal(word.label, '进行中');
    else if (run.status === 'canceled') assert.equal(word.label, '已停止');
    else if (run.errorCode === ANALYSIS_NOT_RUN_CODE || run.status === 'failed' || run.errorCode) assert.equal(word.label, '未完成', `case ${index}: ${JSON.stringify(run)}`);
    else {
      const owed = run.phase === 'degraded' || run.verification != null || (run.claimSummary?.unverified ?? 0) > 0;
      assert.equal(word.label, owed ? '待核对' : '已完成', `case ${index}: ${JSON.stringify(run)}`);
    }
    // Total: the same record always reads the same word, whichever surface asks.
    assert.deepEqual(runStatusWord({ ...run }), word);
  }
  assert.equal(runStatusWord({ status: 'succeeded', errorCode: null, verification: 'unchecked', claimSummary: null }).label, '待核对', 'pinned: unchecked, no claims');
  assert.equal(runStatusWord({ status: 'succeeded', errorCode: null, verification: null }, 3).label, '待核对', 'a caller that counts findings of its own can say so');
});

test('a successful transport cannot turn incomplete research into a completed result', () => {
  for (const verification of [null, 'unchecked', 'unverified']) {
    const run = { status: 'succeeded', verification };
    assert.equal(runStatusWord({ ...run, research: { completion: 'partial' } }).label, '部分完成');
    assert.equal(runStatusWord({ ...run, research: { completion: 'none' } }).label, '未完成');
    assert.equal(runStatusWord({ ...run, status: 'canceled', research: { completion: 'partial' } }).label, '已停止');
  }
  for (const detail of ['incomplete_running', 'incomplete_queued', 'timeout', 'cancelled', 'execution_failed']) {
    assert.notEqual(analysisNotRunMessage(detail), analysisNotRunMessage('unknown'));
  }
});
