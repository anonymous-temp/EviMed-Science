import assert from 'node:assert/strict'
import test from 'node:test'
import { declaredOutputCopies } from '../index.mjs'

test('only a present declared original can displace copies outside other planned packages', () => {
  const canonical = 'deliverables/main/report.md'
  const sibling = 'deliverables/second/report.md'
  const paths = [canonical, sibling, 'report.md', 'deliverables/draft/report.md', 'deliverables/main/tables/report.md',
    'inputs/report.md', 'deliverables/main/notes.md', 'notes.md', 'deliverables/main/figures/figure.png']
  const planned = new Set(['main', 'second'])
  for (const files of [paths, [...paths].reverse()]) {
    const copies = declaredOutputCopies(files, ['report.md'], 'main', planned)
    assert.deepEqual(copies.map(copy => copy.file).sort(), ['deliverables/draft/report.md', 'deliverables/main/tables/report.md', 'report.md'])
    assert.ok(copies.every(copy => copy.canonical === canonical))
    assert.deepEqual(declaredOutputCopies(files.filter(file => file !== canonical), ['report.md'], 'main', planned), [])
    assert.deepEqual(declaredOutputCopies(files, [], 'main', planned), [])
  }
})
