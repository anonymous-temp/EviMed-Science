import assert from 'node:assert/strict'
import test from 'node:test'
import { priceUsage, priceListFor, REFERENCE_PRICE_LIST } from '../index.mjs'

// Verified against https://api-docs.deepseek.com/zh-cn/quick_start/pricing/ on 2026-09-10.
test('the versioned model reference prices match the current CNY table', () => {
  assert.equal(REFERENCE_PRICE_LIST.version, 'evimed-reference-2026-12-12')
  /** @type {[string, number, number][]} */
  const cases = [['deepseek-flash', 10, 5], ['deepseek-v4-flash', 10, 5], ['deepseek-v4-flash-vision-exp', 10, 5], ['deepseek-v4-pro', 36, 18]]
  for (const [model, peak, off] of cases) {
    assert.equal(priceUsage({ resourceType: 'model', model, cacheMiss: 1_000_000, output: 1_000_000, peak: true }).cost, peak)
    assert.equal(priceUsage({ resourceType: 'model', model, cacheMiss: 1_000_000, output: 1_000_000, peak: false }).cost, off)
  }
})

// Verified against https://help.aliyun.com/zh/model-studio/qwen3-8-max on 2026-09-23.
test('the reviewer model is priced at DashScope\'s one rate, day and night', () => {
  for (const model of ['qwen3.8-max-0902', 'qwen3.8-max']) {
    const at = (/** @type {boolean} */ peak) => priceUsage({ resourceType: 'model', model, cacheHit: 1_000_000, cacheMiss: 1_000_000, output: 1_000_000, peak })
    assert.equal(at(true).cost, 49.5, `${model}: ¥1.5 cached + ¥12 input + ¥36 output per million`)
    assert.equal(at(false).cost, 49.5, `${model}: DeepSeek's night rate is not DashScope's`)
    assert.equal(at(true).priced, true)
  }
  // The DeepSeek rows the new list carries over are the 2026-09-10 ones, discount and all.
  const september10 = priceListFor('evimed-reference-2026-09-10')
  assert.ok(september10)
  assert.deepEqual(REFERENCE_PRICE_LIST.model['deepseek-flash'], september10.model['deepseek-flash'])
  assert.equal(priceUsage({ resourceType: 'model', model: 'qwen3.8-max-0902', cacheMiss: 1, peak: true }, september10).priced, false,
    'a list from before the reviewer existed cannot price it')
})

// Verified against https://help.aliyun.com/zh/model-studio/model-pricing and
// .../context-cache on 2026-09-28: Qwen-Plus (Beijing, non-thinking, ≤128K).
test('the web-search gateway\'s Qwen-Plus call is priced at DashScope\'s one rate, and only from 2026-09-28', () => {
  const at = (/** @type {boolean} */ peak, /** @type {any[]} */ ...list) => priceUsage({ resourceType: 'model', model: 'qwen-plus', cacheHit: 1_000_000, cacheMiss: 1_000_000, output: 1_000_000, peak }, ...list)
  assert.equal(at(true).cost, 2.96, '¥0.16 cached + ¥0.8 input + ¥2 output per million')
  assert.equal(at(false).cost, 2.96, 'no night rate')
  // A typical search: some 3,000 prompt tokens with the retrieved pages, 8 out.
  assert.equal(priceUsage({ resourceType: 'model', model: 'qwen-plus', cacheMiss: 3_000, output: 8, peak: true }).cost, 0.002416)
  assert.equal(at(true, priceListFor('evimed-reference-2026-09-24')).priced, false, 'a list from before it was metered cannot price it')
  assert.deepEqual(priceListFor('evimed-reference-2026-09-24')?.model['jev-1.13.0'], REFERENCE_PRICE_LIST.model['jev-1.13.0'])
})

// Verified against https://api-docs.deepseek.com/zh-cn/guides/ocr (计费, read 2026-12-12): ¥1.5 per 1,000 recognised pages,
// billed on `page_count`, a failure not at all.
test('DeepSeek OCR is priced by the recognised page, in yuan, and only from 2026-12-12', () => {
  const pages = (/** @type {number} */ count, /** @type {any[]} */ ...list) => priceUsage({ resourceType: 'tool-request', tool: 'deepseek-ocr', requests: count, peak: true }, ...list)
  assert.equal(pages(1_000).cost, 1.5)
  assert.equal(pages(2).cost, 0.003)
  assert.equal(pages(2).currency, 'CNY')
  assert.equal(priceUsage({ resourceType: 'tool-request', tool: 'deepseek-ocr', requests: 2, peak: false }).cost, 0.003, 'no night rate')
  assert.equal(pages(1, priceListFor('evimed-reference-2026-12-01')).priced, false, 'a list from before the tool existed cannot price it')
  // The rows the new list carries over are the earlier ones.
  assert.deepEqual(REFERENCE_PRICE_LIST.toolRequest?.['deepseek-search'], priceListFor('evimed-reference-2026-12-01')?.toolRequest?.['deepseek-search'])
})

// Verified against https://api-docs.deepseek.com/zh-cn/guides/search (计费, read 2026-10-17): ¥5 per 1,000 successful
// requests each, the yuan table this platform's account is billed on ($0.75 on the English page), no night rate.
test('DeepSeek Search and Fetch are priced by the successful call, in yuan, and only from 2026-10-17', () => {
  for (const tool of ['deepseek-search', 'deepseek-fetch']) {
    const one = (/** @type {boolean} */ peak, /** @type {any[]} */ ...list) => priceUsage({ resourceType: 'tool-request', tool, requests: 1, peak }, ...list)
    assert.equal(one(true).cost, 0.005, `${tool}: ¥5 per thousand`)
    assert.equal(one(false).cost, one(true).cost, `${tool}: billed by the call, around the clock`)
    assert.equal(one(true).priced, true)
    assert.equal(one(true).currency, 'CNY')
    assert.equal(priceUsage({ resourceType: 'tool-request', tool, requests: 1_000, peak: true }).cost, 5)
    assert.equal(one(true, priceListFor('evimed-reference-2026-09-28')).priced, false, 'a list from before the tool existed cannot price it')
  }
  assert.equal(priceUsage({ resourceType: 'tool-request', tool: 'deepseek-chat', requests: 1, peak: true }).priced, false, 'an unknown tool is a visible gap, not a guess')
  // A tool row billed in another currency is converted at the list's own rate, and never billed as yuan without one.
  const dollars = /** @type {any} */ ({ ...REFERENCE_PRICE_LIST, toolRequest: { probe: { perThousand: 0.75, currency: 'USD' } } })
  assert.equal(priceUsage({ resourceType: 'tool-request', tool: 'probe', requests: 1_000, peak: true }, dollars).cost, Math.round(0.75 * Number(REFERENCE_PRICE_LIST.exchangeRates?.USD?.rate) * 1e8) / 1e8)
  assert.equal(priceUsage({ resourceType: 'tool-request', tool: 'probe', requests: 1, peak: true }, { ...dollars, exchangeRates: {} }).priced, false)
  // The model rows did not move: deepseek-flash is V4.1-Flash-1017 at the same price.
  assert.deepEqual(priceListFor('evimed-reference-2026-10-17')?.model, priceListFor('evimed-reference-2026-09-28')?.model, 'the tool rows moved no model row')
})

test('small cache charges remain nonzero before aggregation', () => {
  assert.equal(priceUsage({ resourceType: 'model', model: 'deepseek-flash', cacheHit: 1, peak: false }).cost, 0.00000002)
  assert.equal(priceUsage({ resourceType: 'model', model: 'deepseek-v4-pro', cacheHit: 1, peak: false }).cost, 0.00000015)
})

test('DeepSeek off-peak discounts do not invent discounts on other resources', () => {
  for (const input of [
    { resourceType: 'asr', minutes: 1 },
    { resourceType: 'embedding', tokens: 1_000_000 },
    { resourceType: 'specialist-job', jobType: 'meta-analysis' },
  ]) assert.equal(priceUsage({ ...input, peak: false }).cost, priceUsage({ ...input, peak: true }).cost)
})


test('a Flash price change preserves the historical billed price list', () => {
  const prior = priceListFor('evimed-reference-2026-09-05')
  assert.ok(prior)
  assert.deepEqual(prior.model['deepseek-v4-flash'], { cacheHit: 0.1, cacheMiss: 3, output: 9 })
  assert.equal(priceUsage({ resourceType: 'model', model: 'deepseek-v4-flash', cacheMiss: 1_000_000, output: 1_000_000, peak: true }, prior).cost, 12)
  assert.equal(priceUsage({ resourceType: 'model', model: 'deepseek-flash', cacheMiss: 1, peak: true }, prior).priced, false)
  assert.equal(priceUsage({ resourceType: 'model', model: 'deepseek-v4.1-flash', cacheMiss: 1, peak: true }).priced, false)
})

// Verified against https://docs.typesafe.ai/models on 2026-09-24: $0.042 per
// million input tokens, output free. The rate is the CFETS central parity the
// list names, fixed with the list.
test('Jev is billed in dollars per input token, converted to yuan at the rate its list fixed', () => {
  const usd = REFERENCE_PRICE_LIST.exchangeRates?.USD
  assert.ok(usd, 'the list that prices a dollar row fixes a dollar rate')
  assert.ok(usd.rate > 6 && usd.rate < 8, `a USD/CNY central parity, not ${usd.rate}`)
  assert.match(usd.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.match(usd.source, /chinamoney\.com\.cn/, 'the rate names the official source it was read from')
  const at = (/** @type {boolean} */ peak) => priceUsage({ resourceType: 'model', model: 'jev-1.13.0', cacheMiss: 1_000_000, output: 5_000_000, peak })
  const expected = Math.round(0.042 * usd.rate * 100_000_000) / 100_000_000
  assert.deepEqual(at(true), { cost: expected, priced: true, currency: 'CNY' }, 'input at $0.042/M in yuan; output free')
  assert.deepEqual(at(false), at(true), 'no night rate: DeepSeek\'s discount is not TypeSafe\'s')
  // A reply check's typical request, 6,000 input tokens: a fraction of a fen.
  assert.equal(priceUsage({ resourceType: 'model', model: 'jev-1.13.0', cacheMiss: 6_000, output: 40, peak: true }).cost,
    Math.round(6_000 / 1_000_000 * 0.042 * usd.rate * 100_000_000) / 100_000_000)
})

test('a dollar row is never billed as yuan: a list with no rate for its currency cannot price it', () => {
  const noRate = /** @type {any} */ ({ ...REFERENCE_PRICE_LIST, exchangeRates: {} })
  assert.deepEqual(priceUsage({ resourceType: 'model', model: 'jev-1.13.0', cacheMiss: 1_000_000, peak: true }, noRate), { cost: 0, priced: false, currency: 'CNY' })
  const badRate = /** @type {any} */ ({ ...REFERENCE_PRICE_LIST, exchangeRates: { USD: { rate: 0, date: '2026-09-24', source: 'x' } } })
  assert.equal(priceUsage({ resourceType: 'model', model: 'jev-1.13.0', cacheMiss: 1_000_000, peak: true }, badRate).priced, false)
  // A row in the list's own currency needs no rate at all.
  assert.equal(priceUsage({ resourceType: 'model', model: 'deepseek-flash', cacheMiss: 1_000_000, peak: true }, noRate).cost, 2)
})

test('the lists that priced rows before Jev are untouched', () => {
  const september23 = priceListFor('evimed-reference-2026-09-23')
  assert.ok(september23)
  assert.equal(september23.effectiveFrom, '2026-09-23T00:00:00.000Z')
  assert.equal('jev-1.13.0' in september23.model, false)
  assert.equal(september23.exchangeRates, undefined)
  assert.deepEqual(september23.model['qwen3.8-max-0902'], { cacheHit: 1.5, cacheMiss: 12, output: 36, offPeak: false })
  assert.equal(priceUsage({ resourceType: 'model', model: 'jev-1.13.0', cacheMiss: 1, peak: true }, september23).priced, false,
    'a list from before Jev cannot price it')
  // Every rate the new list carries over is the old one's.
  for (const [model, rate] of Object.entries(september23.model)) assert.deepEqual(REFERENCE_PRICE_LIST.model[model], rate, model)
})


// Verified against https://help.aliyun.com/zh/model-studio/qwen3-rerank (华北2（北京）: 文本输入 ¥0.5 每百万 tokens), read 2026-11-04.
test('the candidate reranker is priced by the provider\'s token count at DashScope\'s one rate, and only from 2026-11-04', () => {
  const at = (/** @type {boolean} */ peak, /** @type {any[]} */ ...list) => priceUsage({ resourceType: 'model', model: 'qwen3-rerank', cacheMiss: 1_000_000, peak }, ...list)
  assert.equal(at(true).cost, 0.5)
  assert.equal(at(false).cost, 0.5, 'no night rate')
  assert.equal(priceUsage({ resourceType: 'model', model: 'qwen3-rerank', cacheMiss: 79, peak: true }).cost, 0.0000395)
  assert.equal(at(true).priced, true)
  assert.equal(at(true, priceListFor('evimed-reference-2026-10-17')).priced, false, 'a list from before it was metered cannot price it')
  assert.equal(priceUsage({ resourceType: 'model', model: 'gte-rerank-v2', cacheMiss: 1_000_000, peak: true }).priced, false, 'a rerank model with no row is a visible gap')
  assert.deepEqual(REFERENCE_PRICE_LIST.model['deepseek-flash'], priceListFor('evimed-reference-2026-10-17')?.model['deepseek-flash'])
})

// https://www.alibabacloud.com/help/en/model-studio/decision-model-preview, read 2026-12-01: Beijing is limited-time free.
test('Bailian\'s decision model is priced, at nothing, from the list that took it on, and by no list before', () => {
  const usage = { resourceType: 'model', model: 'decision-model', cacheMiss: 1_000_000, output: 0, peak: true }
  assert.deepEqual([priceUsage(usage).priced, priceUsage(usage).cost], [true, 0])
  const november5 = priceListFor('evimed-reference-2026-11-05')
  assert.ok(november5)
  assert.equal(priceUsage(usage, november5).priced, false)
})
