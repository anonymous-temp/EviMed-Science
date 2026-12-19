// Each native sub-agent child has a wall-clock limit (E2-liveness-2): the kernel bounds a child by nothing, so a child that never settles
// is interrupted by the run policy at the limit and recorded; one that settles first is never touched.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import fc from 'fast-check'

import { NATIVE_CHILD_MAX_MS_DEFAULT, armChildLimit, nativeChildMaxMs } from '../src/runPolicy.mjs'

/** A clock the test advances: timers fire in order when their time comes. */
function fakeClock() {
  let now = 0
  /** @type {{ at: number, fn: () => void, id: number }[]} */
  let timers = []
  let ids = 0
  return {
    setTimer: (/** @type {() => void} */ fn, /** @type {number} */ ms) => { const timer = { at: now + ms, fn, id: ++ids }; timers.push(timer); return timer },
    clearTimer: (/** @type {any} */ timer) => { timers = timers.filter((item) => item !== timer) },
    advance(/** @type {number} */ ms) {
      now += ms
      for (const timer of timers.filter((item) => item.at <= now).sort((a, b) => a.at - b.at)) { timers = timers.filter((item) => item !== timer); timer.fn() }
    },
  }
}

test('E2-liveness-2 for any child and any settle time, the limit interrupts it exactly once if and only if it has not settled by then (fast-check)', () => {
  let cases = 0
  fc.assert(fc.property(fc.integer({ min: 60_000, max: 3 * 3_600_000 }), fc.option(fc.integer({ min: 0, max: 4 * 3_600_000 }), { nil: null }),
    (limitMs, settleAt) => {
      cases += 1
      const clock = fakeClock()
      let expired = 0
      const limit = armChildLimit({ limitMs, expire: () => { expired += 1 }, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
      if (settleAt !== null && settleAt < limitMs) { clock.advance(settleAt); limit.settle() }
      clock.advance(5 * 3_600_000)
      if (settleAt !== null && settleAt >= limitMs) limit.settle()
      assert.equal(expired, settleAt !== null && settleAt < limitMs ? 0 : 1)
      assert.equal(limit.ended, true)
    }), { numRuns: 200 })
  assert.equal(cases, 200)
})

test('E2-liveness-2 the configured limit is read safely: a minute at least, a day at most, the default otherwise', () => {
  assert.equal(NATIVE_CHILD_MAX_MS_DEFAULT, 45 * 60_000)
  assert.equal(nativeChildMaxMs(undefined), NATIVE_CHILD_MAX_MS_DEFAULT)
  assert.equal(nativeChildMaxMs('abc'), NATIVE_CHILD_MAX_MS_DEFAULT)
  assert.equal(nativeChildMaxMs(10), NATIVE_CHILD_MAX_MS_DEFAULT, 'below a minute is not a limit a child can work under')
  assert.equal(nativeChildMaxMs(90_000), 90_000)
  assert.equal(nativeChildMaxMs(10 * 24 * 3_600_000), 24 * 3_600_000)
})

test('E2-liveness-2 the run policy arms the limit for each native child, settles it on the child\'s end, interrupts and records an expired one, and the deployment sets it', async () => {
  const policy = [
    await readFile(new URL('../plugins/run-policy.mjs', import.meta.url), 'utf8'),
    await readFile(new URL('../src/run/nativeChildren.mjs', import.meta.url), 'utf8'),
    await readFile(new URL('../src/run/receipts.mjs', import.meta.url), 'utf8'),
  ].join('\n')
  assert.match(policy, /armChildLimit\(\{ limitMs: nativeChildMaxMs\(config\.childMaxMs\), expire: \(\) => expireNativeChild\(entry, childId\) \}\)/)
  assert.match(policy, /entry\.nativeChildren\?\.get\(childId\)\?\.limit\?\.settle\?\.\(\)/, 'a settled child disarms its limit')
  const expire = policy.slice(policy.indexOf('const expireNativeChild'), policy.indexOf('const trackNativeChild'))
  assert.match(expire, /entry\.nativeChildren\.get\(childId\)\.interrupt\(\)/)
  assert.match(expire, /entry\.childrenTimedOut = /)
  assert.match(policy, /childrenTimedOut: Number\(entry\.childrenTimedOut \?\? 0\)/, 'the count reaches the run mirror')
  assert.match(policy, /childMaxMs: Schema\.number\(\)\.default\(NATIVE_CHILD_MAX_MS_DEFAULT\)/)
  const preset = await readFile(new URL('../presets/evimed-universal/agent.cordis.yml', import.meta.url), 'utf8')
  assert.match(preset, /childMaxMs: !!js Number\(process\.env\.EVIMED_CHILD_MAX_MS \?\? 2700000\)/)
})
