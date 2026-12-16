import { csvRecords } from './csvRecords.mjs'
import { workspaceLayout } from './workspaceLayout.mjs'

export const REMOVED_CLAIMS_FENCE = '```removed-claims'

// A standalone edit may only rename a drug or trial. Exact scalar equality
// alone then implicates every table that still lists it. Require a literal
// longer than the 13-code-point identifiers in the regression set. Bound
// allocation even for whole-file replacements (two UTF-16 units per point).
const minWithdrawalLength = 14

/** @param {string} value */
function isWithdrawalCandidate(value) {
  return value.length >= 2 * minWithdrawalLength || Array.from(value).length >= minWithdrawalLength
}

/**
 * Compare one deliverable's current text with literal withdrawals. DSH edit
 * supplies the old span. For script edits the writer can record the spans in
 * a removed-claims JSON fence. Ordinary notes are never parsed as assertions.
 * A match asks for reconciliation, not a judgment about which version is true.
 * Quoted historical statements may legitimately survive. Never block delivery.
 *
 * @param {Map<string, string>} files package-relative names
 * @param {readonly {path: string, before: string}[]} edits successful prose edits
 */
export function revisionCopies(files, edits) {
  /** @type {Set<string>} */
  const withdrawn = new Set()
  let unchecked = false
  for (const { path, before } of edits) {
    const final = files.get(path)
    const value = before.trim()
    if (final == null) unchecked = true
    else if (isWithdrawalCandidate(value) && !final.includes(value)) withdrawn.add(value)
  }
  const notes = files.get(workspaceLayout.revisionNotesFile) ?? ''
  const lines = notes.includes(REMOVED_CLAIMS_FENCE) ? notes.split('\n') : []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== REMOVED_CLAIMS_FENCE) continue
    const start = ++i
    while (i < lines.length && lines[i].trim() !== '```') i++
    try {
      const values = JSON.parse(lines.slice(start, i).join('\n'))
      if (i === lines.length || !Array.isArray(values)) { unchecked = true; continue }
      for (const value of values) {
        if (typeof value !== 'string' || !value.trim()) unchecked = true
        else if (isWithdrawalCandidate(value.trim())) withdrawn.add(value.trim())
      }
    } catch { unchecked = true }
  }
  /** @type {{path: string, location: string}[]} */
  const copies = []
  if (!withdrawn.size) return { copies, unchecked }
  for (const [path, body] of files) {
    if (path === workspaceLayout.revisionNotesFile) continue
    // Keep one notice per file so a repeated cell cannot exhaust the run's
    // notice budget before the committee summary has even been examined.
    let first = ''
    let count = 0
    try {
      for (const [value, location] of textValues(path, body)) {
        if (!withdrawn.has(value.trim())) continue
        first ||= location
        count++
      }
    } catch { unchecked = true }
    if (count) copies.push({ path, location: `${first}（共 ${count} 处）` })
  }
  return { copies, unchecked }
}

/** @typedef {{ edits: readonly {path: string, before: string}[], notes?: string | null }} RevisionWitnesses */

/**
 * Submission uses the gate's current files, plus an optional notes witness
 * outside the manifest. Match the final delivery scan's text formats, edit
 * count and byte ceiling. Only an observed copy needs a repair here. The
 * server independently marks incomplete checks against the delivered bytes.
 * @param {Map<string, string>} files
 * @param {RevisionWitnesses} revision
 */
export function submittedRevisionCopies(files, revision) {
  const notes = workspaceLayout.revisionNotesFile
  const record = files.get(notes) ?? revision.notes
  const edits = revision.edits.filter(edit => files.has(edit.path)).slice(0, 128)
  if (!edits.length && !record?.includes(REMOVED_CLAIMS_FENCE)) return []
  const encoder = new TextEncoder()
  let remaining = 8 * 1024 * 1024
  const current = new Map()
  const names = [...files.keys()].filter(path => path !== notes).sort()
  if (record != null) names.unshift(notes)
  for (const name of names.slice(0, 64)) {
    if (!['.md', '.markdown', '.txt', '.json', '.jsonl', '.csv', '.tsv'].some(ext => name.toLowerCase().endsWith(ext))) continue
    const body = name === notes ? record : files.get(name)
    if (body == null || body.length > remaining) continue
    const bytes = encoder.encode(body).length
    if (bytes > remaining) continue
    remaining -= bytes
    current.set(name, body)
  }
  return revisionCopies(current, edits).copies
}

/**
 * Decoded scalar identities, including escaped values, quoted CSV and list items.
 * Locations contain no withdrawn text or arbitrary JSON keys from a private file.
 * @param {string} path @param {string} body
 * @returns {Generator<[string, string]>}
 */
function * textValues(path, body) {
  const ext = path.toLowerCase().split('.').pop()
  if (ext === 'json' || ext === 'jsonl') {
    let ordinal = 0
    for (const record of ext === 'json' ? [body] : body.split('\n')) {
      if (!record.trim()) continue
      const pending = [JSON.parse(record.trim())]
      while (pending.length) {
        const value = pending.pop()
        if (typeof value === 'string') yield [value, `第 ${++ordinal} 个文本值`]
        else if (value && typeof value === 'object') {
          const children = Object.values(value)
          for (let i = children.length - 1; i >= 0; i--) pending.push(children[i])
        }
      }
    }
  } else if (ext === 'csv' || ext === 'tsv') {
    for (const [row, fields] of csvRecords(body, ext === 'csv' ? ',' : '\t').entries()) {
      for (const [column, field] of fields.entries()) yield [field, `第 ${row + 1} 条记录，第 ${column + 1} 列`]
    }
  } else {
    for (const [index, raw] of body.split('\n').entries()) {
      const line = raw.trim()
      const location = `第 ${index + 1} 行`
      yield [line, location]
      if (['- ', '* ', '+ '].includes(line.slice(0, 2))) yield [line.slice(2), location]
      if (line.startsWith('|')) for (const cell of line.split('|')) yield [cell, location]
    }
  }
}
