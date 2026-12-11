// B1 (R-PERF, 2026-12-11): a submission no longer waits for the independent review. The review starts at the submission,
// the gate's verdict returns at once, and the findings follow when they arrive. Properties: whichever finishes first —
// the run or the review — no finding the review produced is lost, and a review that fails or outlasts its bound is
// recorded as "review unavailable", never as "no findings". Seeded generator loops; the finding id is in the names.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'

import { arrivalNote, awaitReview, nextStanding, reviewForSubmission, reviewIssues, reviewStanding, settledStanding } from '../src/review.mjs'

/** @param {number} seed */
function prng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const CASES = 300
const KINDS = ['contradiction', 'overclaim', 'safety', 'wording', 'structure', 'reference']
const ctx = { get: (/** @type {string} */ name) => (name === 'fs' ? { resolve: async (/** @type {string} */ path) => path, readText: async () => 'token' } : null) }

/** @param {() => number} next @param {number} count */
const findingsOf = (next, count) => Array.from({ length: count }, (_, k) => {
  const kind = KINDS[Math.floor(next() * KINDS.length)]
  return { id: `F${String(k + 1).padStart(2, '0')}`, kind, label: kind, severity: 'advisory', origin: 'editor', location: 'x', evidence: 'e', fix: 'f', message: `m ${k}`, answerRequired: ['contradiction', 'overclaim', 'safety'].includes(kind) }
})
const reviewOf = (/** @type {any[]} */ findings, reviewId = 'rv_x') => ({ reviewId, status: 'done', tier: 'L2', model: 'm', editor: 'done', findings, checklist: { present: 0, absent: [], unlocated: [] }, acceptance: { met: [], unmet: [], unlocated: [] }, deterministic: { references: null, previous: { open: [], resolved: [] } } })

test('B1 property: whichever finishes first, no finding is lost — the standing and the offer carry every finding the review produced', () => {
  const next = prng(1212)
  for (let index = 0; index < CASES; index += 1) {
    const findings = findingsOf(next, Math.floor(next() * 12))
    const review = /** @type {any} */ (reviewOf(findings, 'rv_a'))
    const pending = nextStanding(undefined, { ok: false, code: 'review_unavailable', pending: true, reviewId: 'rv_a', message: 'x' }, 'aaa')
    // The review finishes while the run is working: the standing carries all of it and the offer lists it.
    const standing = settledStanding(pending, 'rv_a', { ok: true, review }, 'aaa')
    assert.equal(standing?.status, 'done', `case ${index}`)
    assert.equal(standing?.findings.length, findings.length, `case ${index}: the standing holds every finding`)
    assert.equal(standing?.required, findings.filter((entry) => entry.answerRequired).length)
    const note = arrivalNote('d1', review)
    const listed = Math.min(findings.length, 8)
    for (const issue of reviewIssues(review).slice(0, listed)) assert.ok(note.includes(issue.message), `case ${index}: the offer names ${issue.message}`)
    if (!findings.length) assert.match(note, /没有发现需要处理的问题/)
    // The run finishes first (a later submission replaced the standing, or the run reset): the finished review is still
    // asked for by id, so the next look finds the same findings.
    const later = reviewStanding(/** @type {any} */ (reviewOf([], 'rv_b')), 'bbb')
    assert.equal(settledStanding(later, 'rv_a', { ok: true, review }, 'aaa'), later, 'a newer review is the standing; the older one is not written over it')
  }
})

test('B1 property: a review that fails, vanishes or outlasts its bound is "review unavailable" with a reason — never "no findings"', () => {
  const next = prng(1213)
  const failures = [
    { ok: false, code: 'review_unavailable', message: '审查没有完成（review_interrupted）。' },
    { ok: false, code: 'review_unavailable', pending: true, reviewId: 'rv_a', message: '审查还在进行（已等 16 分钟）：它会继续。' },
    { ok: false, code: 'review_unavailable', message: '审查被取消。' },
    { ok: false, code: 'review_disabled', message: '本部署没有启用独立审查。' },
  ]
  const clean = settledStanding(nextStanding(undefined, { ok: false, code: 'review_unavailable', pending: true, reviewId: 'rv_a', message: 'x' }, 'aaa'), 'rv_a', { ok: true, review: /** @type {any} */ (reviewOf([], 'rv_a')) }, 'aaa')
  for (let index = 0; index < CASES; index += 1) {
    const outcome = /** @type {any} */ (failures[Math.floor(next() * failures.length)])
    const started = nextStanding(undefined, { ok: false, code: 'review_unavailable', pending: true, reviewId: 'rv_a', message: 'x' }, 'aaa')
    const standing = settledStanding(next() < 0.5 ? started : undefined, 'rv_a', outcome, 'aaa')
    assert.equal(standing?.status, 'unavailable', `case ${index}`)
    assert.ok(standing?.reason && standing.reason.length > 0, 'it says why')
    assert.deepEqual(standing?.findings, [], 'nothing was found because nothing was read')
    assert.notDeepEqual(standing, clean, 'and it is not the standing of a review that read the package and found nothing')
    assert.equal(standing?.required, 0)
  }
})

/** A control plane whose review answers `running` for a scripted number of reads and then `done`. */
async function gateway(/** @type {any} */ t, /** @type {(n: number) => any} */ answer) {
  let reads = 0
  const server = createServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.method === 'POST') { res.writeHead(202).end(JSON.stringify({ reviewId: 'rv_1', status: 'running' })); return }
      reads += 1
      res.writeHead(200).end(JSON.stringify(answer(reads)))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  return { config: { revisionAuthorizeUrl: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/internal/revisions/v1/authorize`, tokenFile: '/runtime/token' }, reads: () => reads }
}
const request = { runId: 'run_1', sessionId: 's1', deliverableId: 'd1', contractKind: 'statistical-analysis-package', capability: 'statistical-analysis', attempt: 1, pollMs: 10 }

test('B1 original case: the submission returns before the first poll, however long the editor takes', async (t) => {
  const g = await gateway(t, (n) => (n < 1000 ? { reviewId: 'rv_1', status: 'running' } : reviewOf([])))
  const startedAt = Date.now()
  const outcome = await reviewForSubmission(ctx, g.config, { ...request, digest: 'aaa' }, undefined)
  assert.ok(Date.now() - startedAt < 1500, 'the call is a start, not a wait')
  assert.equal(g.reads(), 0)
  assert.equal(!outcome.ok && outcome.started, true)
})

test('B1: awaitReview always ends with a named outcome — done, gone or the bound — and never hangs', async (t) => {
  const stuck = await gateway(t, () => ({ reviewId: 'rv_1', status: 'running' }))
  const bound = await awaitReview(ctx, stuck.config, 'rv_1', { pollMs: 10, waitMs: 120 })
  assert.equal(bound.ok, false)
  assert.equal(!bound.ok && bound.pending, true, 'the bound passed with the review still out')
  const gone = await gateway(t, () => ({ reviewId: 'rv_1', status: 'failed', code: 'review_interrupted' }))
  const failed = await awaitReview(ctx, gone.config, 'rv_1', { pollMs: 10, waitMs: 2000 })
  assert.equal(!failed.ok && failed.code, 'review_unavailable')
  const aborted = new AbortController()
  setTimeout(() => aborted.abort(), 30)
  const stopped = await awaitReview(ctx, stuck.config, 'rv_1', { pollMs: 10, waitMs: 60_000, signal: aborted.signal })
  assert.equal(stopped.ok, false, 'a cancelled run ends the look at once')
})
