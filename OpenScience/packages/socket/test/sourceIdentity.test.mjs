import assert from 'node:assert/strict'
import test from 'node:test'
import { withRetrievedSources } from '@evimed/domain'
import { evidenceFromOutcome, mergeEvidence } from '../src/evidenceIngest.mjs'
import { retrievalRecord } from '../src/runPolicy.mjs'

const sourceId = 'EVIMED-GUIDE:1'
const guideline = '中国慢性肾脏病筛查、诊断及治疗临床实践指南（2026版）'
const consensus = '2型糖尿病合并慢性肾脏病患者多重用药安全中国专家共识'

/** @param {string | undefined} title @param {string} tool @param {string} now @param {string} [url] */
function observe(title, tool, now, url) {
  return evidenceFromOutcome({ name: `mcp__evimed__${tool}`, args: {} }, {
    status: 'completed', structured: { sources: [{ id: sourceId, title, url }] }, text: '',
  }, { runId: 'r1', now, digest: () => 'same-digest' })[0]
}

/** @template T @param {T[]} rows @returns {T[][]} */
function permutations(rows) {
  if (rows.length === 0) return [[]]
  return rows.flatMap((row, index) => permutations(rows.filter((_, i) => i !== index)).map((rest) => [row, ...rest]))
}

test('same-id documents survive repeated calls to one tool and different tools in every order', () => {
  const first = observe(guideline, 'guideline_search', '2026-12-14T01:00:00Z')
  const second = observe(consensus, 'guideline_search', '2026-12-14T02:00:00Z')
  const fromAssessment = observe(consensus, 'comprehensive_drug_evaluation', '2026-12-14T00:00:00Z')
  const sparse = observe(undefined, 'guideline_search', '2026-12-14T03:00:00Z')
  for (const observed of permutations([first, second, fromAssessment, sparse])) {
    const durable = [...new Map(observed.map((row) => [row.evidenceId, row])).values()]
    const memory = observed.reduce((rows, row) => mergeEvidence(rows, [row]), /** @type {typeof observed} */ ([]))
    for (const records of [durable, memory]) {
      const frozen = withRetrievedSources(JSON.stringify({ sources: [{ sourceId, title: guideline }] }), retrievalRecord(records, 'r1'))
      const snapshot = JSON.parse(frozen.text)
      assert.deepEqual(snapshot.sources, [{ sourceId, title: guideline }])
      assert.deepEqual(snapshot.retrieved.map((/** @type {Record<string, string>} */ row) => [row.sourceId, row.title, row.tool, row.identityStatus]), [
        [sourceId, consensus, 'comprehensive_drug_evaluation', 'source_id_collision'],
        [sourceId, guideline, 'guideline_search', 'source_id_collision'],
        [sourceId, undefined, 'guideline_search', 'source_id_collision'],
      ])
    }
  }
})

test('an equivalent repeat and a later record that supplies its address yield one source', () => {
  const first = observe('Example  guideline', 'guideline_search', '2026-12-14T00:00:00Z')
  const repeat = observe('Ｅｘａｍｐｌｅ guideline', 'guideline_search', '2026-12-14T01:00:00Z')
  const later = observe('Example guideline', 'comprehensive_drug_evaluation', '2026-12-14T02:00:00Z', 'https://example.invalid/Guide')
  assert.equal(first.evidenceId, repeat.evidenceId)
  const rows = retrievalRecord([{ ...later, status: 'ready' }, repeat, first], 'r1')
  assert.deepEqual(rows, [{
    sourceId, title: first.title, tool: first.tool, recordedAt: first.recordedAt,
    status: 'ready', url: later.url, sourceType: first.sourceType,
  }])
})
