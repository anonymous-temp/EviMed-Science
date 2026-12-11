/**
 * The model retry policy the platform writes is a superset of the kernel's own defaults.
 *
 * A provider's `retryPolicy` replaces the adapter's default list instead of extending it,
 * so every code the installed kernel retries by default must also be in ours: a code the
 * kernel adds at a pin bump would otherwise stop being retried the moment it shipped,
 * with nothing failing. The kernel is read here, in the one package allowed to import it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { MODEL_RETRY_POLICY } from '@evimed/domain'

test('N4: every code the kernel retries by default is retried by the platform policy', () => {
  const resolved = resolveRetryPolicy(undefined, 'retryPolicy')
  // The default is the bounded ("normal") policy; the "always" variant carries no code list.
  assert.ok('retryableCodes' in resolved && 'maxRetries' in resolved, 'the kernel answered its bounded default policy')
  const kernel = /** @type {{ retryableCodes: readonly string[], maxRetries: number }} */ (resolved)
  assert.ok(kernel.retryableCodes.length > 0, 'the kernel answered a default policy with codes in it')
  for (const code of kernel.retryableCodes) {
    assert.ok(MODEL_RETRY_POLICY.retryableCodes.includes(code), `the kernel retries ${code} by default; the platform policy dropped it`)
  }
  assert.ok(MODEL_RETRY_POLICY.maxRetries > 0 && MODEL_RETRY_POLICY.maxRetries <= kernel.maxRetries, 'bounded, never above the kernel default')
})

test('N4: a stream cut before its final event is asked again', () => {
  assert.ok(MODEL_RETRY_POLICY.retryableCodes.includes('STREAM_CLOSED'))
  assert.ok(MODEL_RETRY_POLICY.retryableCodes.includes('MALFORMED_RESPONSE'))
})

test('N3: the gateway\'s own oversize refusal and a provider\'s overflow read as a context window exceeded to the kernel', async () => {
  const { isContextWindowExceededError } = await import('@deepseek-ai/dsh-llm')
  const { MODEL_GATEWAY_OVERSIZE_REFUSAL } = await import('@evimed/domain')
  const { type, code, message } = MODEL_GATEWAY_OVERSIZE_REFUSAL
  assert.equal(isContextWindowExceededError(`${type} ${code} ${message}`), true, 'the kernel adapter joins type, code and message and classifies the result')
  assert.equal(isContextWindowExceededError("invalid_request_error invalid_request_error This model's maximum context length is 131072 tokens. However, you requested 150000 tokens."), true)
})
