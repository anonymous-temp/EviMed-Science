/**
 * The guidance every conversation reads, over every combination of its switches.
 *
 * Hidden knowledge: the section is assembled from switch-dependent pieces (ask-user, capsule, run policy, the
 * memory wording flags), and a rule that two pieces both carry is read twice by every conversation that has both
 * on. The search hint said 「开场只是部分记忆」 and 「开场展示的只是部分记忆」 in one paragraph, and told the model to
 * search once three times (2026-12-12). What a general task reads also has to stay general under every
 * combination: no rule of one kind of work, no tool of a row that is off, and the person's own form first.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { buildChildGuidanceText, buildGuidanceText } from '../src/guidanceText.mjs'

const FLAGS = /** @type {const} */ ([
  'askUserEnabled', 'capsuleActive', 'reviewEnabled', 'runPolicyEnabled', 'capsuleToolEnabled', 'openVikingMemory',
  'memorySearchHint', 'memoryForgetToolHint', 'memoryForgetTargets', 'memoryPersonMerge', 'memoryStandingInstructions',
])

/** Every combination of the switches the text reads. @returns {Record<string, boolean>[]} */
function combinations() {
  return Array.from({ length: 2 ** FLAGS.length }, (_, mask) =>
    Object.fromEntries(FLAGS.map((flag, bit) => [flag, Boolean(mask & (1 << bit))])))
}

/** One manifest of a listed workflow, so the run-policy paragraph and the index are in the text when the row is on. */
const CATALOGUE = [{ id: 'clinical-evidence-synthesis', visibility: 'public', produces: [{ contractKind: 'evidence-review' }] }]

/**
 * Sentences said more than once, compared without whitespace. A sentence is the text between Chinese or English
 * sentence ends; short fragments (headings, list markers) are not sentences.
 * @param {string} text @returns {string[]}
 */
function repeatedSentences(text) {
  const seen = new Map()
  for (const raw of text.split(/[。！？；\n]|(?<=[.!?])\s+/u)) {
    const sentence = raw.replace(/^[-\d.*\s]+/u, '').replace(/\s+/gu, '')
    if (sentence.length < 16) continue
    seen.set(sentence, (seen.get(sentence) ?? 0) + 1)
  }
  return [...seen].filter(([, count]) => count > 1).map(([sentence]) => sentence)
}

test('no switch combination makes the root or the child guidance say the same sentence twice', () => {
  // The control: a sentence repeated is found, whatever its spacing.
  assert.deepEqual(repeatedSentences('回答前先查一次，已经查过的就不再重复。\n回答前先查一次，  已经查过的就不再重复。'), ['回答前先查一次，已经查过的就不再重复'])
  let checked = 0
  for (const options of combinations()) {
    const root = buildGuidanceText(CATALOGUE, /** @type {any} */ (options))
    assert.deepEqual(repeatedSentences(root), [], `root, ${JSON.stringify(options)}`)
    checked += 1
  }
  for (const capsuleActive of [true, false]) {
    for (const capsuleToolEnabled of [true, false]) {
      assert.deepEqual(repeatedSentences(buildChildGuidanceText({ capsuleActive, capsuleToolEnabled })), [])
      checked += 1
    }
  }
  assert.equal(checked, 2 ** FLAGS.length + 4)
})

test('the search hint asks for one search once: each of its rules is stated a single time', () => {
  const text = buildGuidanceText([], { askUserEnabled: false, capsuleActive: false, reviewEnabled: false, capsuleToolEnabled: false, openVikingMemory: true, memorySearchHint: true })
  const count = (/** @type {string} */ needle) => text.split(needle).length - 1
  assert.equal(count('部分记忆'), 1, 'the partial opening is explained once')
  assert.equal(count('不限定 target_uri'), 1, 'the unrestricted search is asked for once')
  assert.equal(count('如果已查过就不重复') + count('已查不重复'), 1, 'the no-repeat rule is said once')
  // What the hint has to keep (memoryReadPath and memoryEntrance read the same rules).
  for (const kept of ['不同的人、属性或时间', '所问事实没有记录', '查以前的对话一次', '两路均完成才说未找到', '撤回记录不是从未存过', '自成一体的问题不查', '标明 assistant 的原始对话']) {
    assert.ok(text.includes(kept), kept)
  }
})

test('a general task reads no rule of one kind of work and no tool of a row that is off, under every switch combination', () => {
  let checked = 0
  for (const options of combinations()) {
    const text = buildGuidanceText(CATALOGUE, /** @type {any} */ (options))
    for (const medical of ['mcp__evimed__literature_search', '网页只作线索', '可解析的文献', '诊疗建议（剂量']) {
      assert.ok(!text.includes(medical), `「${medical}」 reaches every task with ${JSON.stringify(options)}`)
    }
    // The ordinary paths stay: a short piece is the reply, a file only when one is wanted, and a plain fact needs no tool.
    assert.ok(text.includes('成品直接写在回答里'))
    assert.ok(text.includes('才产出文件'))
    assert.ok(text.includes('教科书层面的常识直接、简明地回答，不检索、不列参考文献'))
    if (!options.runPolicyEnabled) assert.ok(!/evimed_(plan|submit_deliverable|delegate|await)/u.test(text), 'run policy off names none of its tools')
    if (!options.capsuleToolEnabled) assert.ok(!text.includes('evimed_capsule_recall'), 'capsule tools off names none')
    if (!options.openVikingMemory) assert.ok(!text.includes('mcp__openviking__'), 'no OpenViking tool without the native memory')
    checked += 1
  }
  assert.equal(checked, 2 ** FLAGS.length)
})

test("the person's form comes first, sound parts are handed over early, and a handed-over file is not regenerated for wording", () => {
  const text = buildGuidanceText([], { askUserEnabled: true, capsuleActive: false, reviewEnabled: false })
  const research = text.split('\n').find((line) => line.includes('**调研型问题**'))
  assert.ok(research, 'the research-question line')
  assert.ok(research.indexOf('用户指定了形式') >= 0 && research.indexOf('用户指定了形式') < research.indexOf('写成文件报告'),
    'a form the person asked for (a short answer, a format, a length) is followed before the file default applies')
  assert.match(text, /能单独使用的部分（表格、计算结果、图）做好就先交/)
  assert.match(text, /已交出的文件只在输入或要求变了时才重写，不为改措辞整份重新生成/)
  // The input boundary is unchanged: no answer to a question never authorizes made-up data.
  assert.match(text, /缺少必要文件、数据或计算参数的部分，在回复中列出所需信息，不补造/)
})
