import assert from 'node:assert/strict'
import test from 'node:test'
import { revisionCopies, submittedRevisionCopies } from '../src/revisionCopies.mjs'

const original = '国家医保乙类身份有公开资料支持'
const correction = '医保身份未核实'
const edit = { path: 'report.md', before: original }
const notes = 'revision-notes.md'

test('a withdrawn value is checked in every companion regardless of file order or edit mechanism', () => {
  /** @type {[string, (s: string) => string][]} */
  const variants = [
    ['evaluation-summary.json', s => JSON.stringify({ decision: s })],
    ['evidence-snapshot.json', s => JSON.stringify({ gaps: [s] })],
    ['evidence-table.csv', s => `id,claim\r\n"1,2","${s}"\r\n`],
    ['delivery-summary.md', s => `- ${s}\n`],
  ]
  let cases = 0
  for (let mask = 0; mask < 2 ** variants.length; mask++) {
    for (const script of [true, false]) for (const reverse of [true, false]) {
      const files = new Map([['report.md', correction], [notes, script
        ? '```removed-claims\n' + JSON.stringify([original]) + '\n```' : original]])
      const expected = []
      for (const [i, [file, render]] of variants.entries()) {
        const stale = mask & (1 << i)
        if (stale) expected.push(file)
        files.set(file, render(stale ? original : correction))
      }
      const ordered = reverse ? new Map([...files].reverse()) : files
      const edits = script ? [] : [edit]
      const result = revisionCopies(ordered, edits)
      const submitted = submittedRevisionCopies(ordered, { edits })
      assert.deepEqual(submitted, [...result.copies].sort((a, b) => a.path.localeCompare(b.path)))
      assert.equal(result.unchecked, false)
      assert.deepEqual(result.copies.map(item => item.path).sort(), expected.sort())
      cases++
    }
  }
  assert.equal(cases, 64)
})

test('ordinary notes, undone edits, qualified values and unreadable revisions do not assert a contradiction', () => {
  const files = new Map([['report.md', original], ['summary.json', JSON.stringify([original])], [notes, original]])
  for (const edits of [[], [edit]]) assert.deepEqual(revisionCopies(files, edits), { copies: [], unchecked: false })
  files.set('report.md', correction)
  files.set('summary.json', JSON.stringify(['未核实：' + original]))
  assert.deepEqual(revisionCopies(files, [edit]), { copies: [], unchecked: false })
  files.set(notes, '```removed-claims\n[\n```')
  assert.deepEqual(revisionCopies(files, []), { copies: [], unchecked: true })
  files.set('summary.json', '{')
  files.set('table.csv', original)
  assert.deepEqual(revisionCopies(files, [edit]), {
    copies: [{ path: 'table.csv', location: '第 1 条记录，第 1 列（共 1 处）' }], unchecked: true,
  })
})

test('repeated table values cannot hide a later file and locations do not copy the withdrawn text', () => {
  for (const count of [2, 40, 41, 100]) {
    const files = new Map([
      ['report.md', correction],
      ['evidence-table.csv', Array(count).fill(original).join('\n')],
      ['delivery-summary.md', `| ${original} |\n`],
    ])
    const result = revisionCopies(files, [edit])
    assert.deepEqual(result.copies.map(item => item.path), ['evidence-table.csv', 'delivery-summary.md'])
    assert.ok(result.copies[0].location.includes(`${count} 处`))
    assert.equal(result.unchecked, false)
    assert.ok(!JSON.stringify(result).includes(original))
  }
})

test('short edit identities and fragments of withdrawals are not independent claims', () => {
  const shared = ['Aspirin', 'NCT01234567', 'empagliflozin', '阿司匹林', '0', '🧪'.repeat(13)]
  let controls = 0
  for (const value of shared) for (const script of [true, false]) {
    for (const before of [value, `${value} was supported by the original source.`]) {
      const files = new Map([
        ['report.md', correction],
        ['summary.json', JSON.stringify([value])],
        ['table.csv', `id\n"${value}"`],
        [notes, script ? '```removed-claims\n' + JSON.stringify([before]) + '\n```' : ''],
      ])
      const edits = script ? [] : [{ path: 'report.md', before }]
      assert.deepEqual(revisionCopies(files, edits), { copies: [], unchecked: false }, value)
      controls++
      if (before !== value) {
        files.set('summary.json', JSON.stringify([before]))
        assert.deepEqual(revisionCopies(files, edits).copies.map(copy => copy.path), ['summary.json'])
      }
    }
  }
  assert.equal(controls, 24)
})

test('submission checks use the final text, file and edit bounds and count UTF-8 bytes', () => {
  const files = () => new Map([['report.md', correction], ['summary.json', JSON.stringify({ decision: original })]])
  const unrelated = { path: 'report.md', before: 'Another unrelated sentence.' }
  for (const inside of [true, false]) {
    const expected = inside ? ['summary.json'] : []
    const edits = [...Array(inside ? 127 : 128).fill(unrelated), edit]
    assert.deepEqual(submittedRevisionCopies(files(), { edits }).map(item => item.path), expected)
    const many = files()
    for (let i = 0; i < (inside ? 62 : 63); i++) many.set(`a${i}.md`, correction)
    assert.deepEqual(submittedRevisionCopies(many, { edits: [edit] }).map(item => item.path), expected)
    const large = files()
    const used = new TextEncoder().encode([...large.values()].join('')).byteLength
    large.set('a.txt', 'x'.repeat(8 * 1024 * 1024 - used + Number(!inside)))
    assert.deepEqual(submittedRevisionCopies(large, { edits: [edit] }).map(item => item.path), expected)
  }
  for (const length of [13, 14]) {
    const before = '🧪'.repeat(length)
    const submitted = files()
    submitted.set('summary.json', JSON.stringify([before]))
    submitted.set('summary.pdf', before)
    const record = '```removed-claims\n' + JSON.stringify([before]) + '\n```'
    for (const revision of [{ notes: record, edits: [] }, { edits: [{ path: 'report.md', before }] }]) {
      assert.deepEqual(submittedRevisionCopies(submitted, revision).map(item => item.path), length === 14 ? ['summary.json'] : [])
    }
  }
})
