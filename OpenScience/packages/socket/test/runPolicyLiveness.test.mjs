// Liveness (2026-12-11): every wait in the run policy ends, and says how. The bounds are exported so a test names them.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

import { DELEGATION_MAX_MS, NATIVE_CHILDREN_WAIT_MS, RUN_LOCK_WAIT_MS } from '../plugins/run-policy.mjs'
import { AWAIT_TIMEOUT_SECONDS } from '../src/runPolicy.mjs'
import { REVIEW_BACKGROUND_WAIT_MS, REVIEW_EXPLICIT_WAIT_MS } from '../src/review.mjs'

/** Recursively read all `.mjs` files under `dirUrl`. @param {URL} dirUrl @returns {Promise<string[]>} */
async function readMjsTree(dirUrl) {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  /** @type {string[]} */
  const out = []
  for (const entry of entries) {
    const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dirUrl)
    if (entry.isDirectory()) out.push(...(await readMjsTree(child)))
    else if (entry.name.endsWith('.mjs')) out.push(await readFile(child, 'utf8'))
  }
  return out
}

test('every bound exists, is finite and is above what a healthy run takes', () => {
  for (const [name, ms] of Object.entries({ RUN_LOCK_WAIT_MS, NATIVE_CHILDREN_WAIT_MS, DELEGATION_MAX_MS, REVIEW_BACKGROUND_WAIT_MS, REVIEW_EXPLICIT_WAIT_MS })) {
    assert.ok(Number.isFinite(ms) && ms > 0, name)
  }
  assert.ok(RUN_LOCK_WAIT_MS >= 60_000, 'a lock is held for file reads and one gateway call')
  assert.ok(AWAIT_TIMEOUT_SECONDS.max > 0 && Number.isFinite(AWAIT_TIMEOUT_SECONDS.max))
})

test('no wait in the run policy or the review is left without a bound: each unbounded form is gone from the source', async () => {
  const runPolicySources = [
    await readFile(new URL('../plugins/run-policy.mjs', import.meta.url), 'utf8'),
    ...(await readMjsTree(new URL('../src/run/', import.meta.url))),
  ]
  assert.ok(runPolicySources.length >= 10, `expected >= 10 run-policy modules, read ${runPolicySources.length}`)
  const policy = runPolicySources.join('\n')
  assert.doesNotMatch(policy, /: 0\n\s*const running = selected/, 'evimed_await names a time-out by default')
  assert.doesNotMatch(policy, /\(entry\.lock \?\? Promise\.resolve\(\)\)\.then\(fn, fn\)/, 'the run lock is waited for with a bound')
  const review = await readFile(new URL('../src/review.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(review, /REVIEW_WAIT_MS|REVIEW_REPEAT_WAIT_MS/, 'a submission has no review wait left')
})
