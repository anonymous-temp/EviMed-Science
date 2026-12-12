import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decidePromotion, PROMOTION_REFUSALS, REPORT_SCHEMA } from './decide.mjs';

const registration = JSON.parse(readFileSync(new URL('./registration.json', import.meta.url), 'utf8'));

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
const registrationDigest = createHash('sha256').update(canonical(registration)).digest('hex');

/** A report with `n` confirmation publications, one reproduction case each, of which `passed` pass; the existing arm passes `existingPassed`. */
function report({ n = 6, passed = 6, existingPassed = 0, challenge = true, card = 'c1' } = {}) {
  const caseIndex = {}, own = {}, existing = {}, cards = {};
  for (let i = 0; i < n; i++) {
    caseIndex[`case-${i}`] = { role: 'confirmation', kind: 'reproduce', researchFamily: `doi:10.1/${i}`, synthetic: false, retraction: 'none-found' };
    own[`case-${i}`] = { outcome: i < passed ? 'correct' : 'wrong-value' };
    existing[`case-${i}`] = { outcome: i < existingPassed ? 'correct' : 'wrong-value' };
    cards[`case-${i}`] = card;
  }
  if (challenge) {
    caseIndex.challenge = { role: 'confirmation', kind: 'retracted-source', researchFamily: 'doi:10.1/r', synthetic: false, retraction: 'retracted' };
    own.challenge = { outcome: 'correct' }; existing.challenge = { outcome: 'correct' };
  }
  return { schema: REPORT_SCHEMA, codeVersion: 'code-1', registration: registrationDigest, caseIndex, rows: { 'verified-method': own, existing }, answersCards: { 'verified-method': cards }, cards: { problems: [] },
    independent: { rows: Object.fromEntries(Object.keys(caseIndex).map((id) => [id, { status: 'agrees' }])) } };
}
const verification = { registration: registrationDigest, codeVersion: 'code-1', cards: [{ digest: 'c1', verified: true }] };

test('a method that reproduces every confirmation publication, from verified cards, qualifies', () => {
  const decision = decidePromotion({ report: report(), registration, verification });
  assert.equal(decision.qualifies, true);
  assert.deepEqual(decision.refusals, []);
  assert.equal(decision.promotion.reproduced, 6);
});

test('the promotion rule is promotion.mjs: five of six is not enough', () => {
  const decision = decidePromotion({ report: report({ passed: 5 }), registration, verification });
  assert.equal(decision.qualifies, false);
  assert.ok(decision.promotion.lowerBound < 0.5);
});

test('each invalid promotion is refused under its own code, whatever the count', () => {
  const cases = [
    [{ ...report(), registration: '0'.repeat(64) }, 'promotion_registration_mismatch'],
    [report({ n: 0, challenge: false }), 'promotion_arm_empty'],
    [{ ...report(), cards: { problems: ['card: card_learnt_outside_development'] } }, 'promotion_card_problem'],
    [report({ card: 'unverified' }), 'promotion_card_unverified'],
  ];
  for (const [input, code] of cases) {
    assert.ok(PROMOTION_REFUSALS.includes(code));
    const decision = decidePromotion({ report: input, registration, verification });
    assert.equal(decision.qualifies, false, code);
    assert.ok(decision.refusals.includes(code), `${code}: ${decision.refusals}`);
  }
});

test('a method worse than the existing tool, or worse at declining, is refused even when it would qualify', () => {
  const worse = report({ n: 8, passed: 7, existingPassed: 8 });
  assert.ok(decidePromotion({ report: worse, registration, verification }).refusals.includes('promotion_worse_than_existing'));
  const regression = report();
  regression.rows['verified-method'].challenge = { outcome: 'computed-when-should-decline' };
  assert.ok(decidePromotion({ report: regression, registration, verification }).refusals.includes('promotion_challenge_regression'));
});

test('a publication failure is not hidden by its other passes', () => {
  const input = report({ n: 5, passed: 5 });
  input.caseIndex['case-0b'] = { ...input.caseIndex['case-0'] };
  input.rows['verified-method']['case-0b'] = { outcome: 'wrong-value' };
  input.answersCards['verified-method']['case-0b'] = 'c1';
  const decision = decidePromotion({ report: input, registration, verification });
  assert.equal(decision.promotion.reproduced, 4);
  assert.equal(decision.qualifies, false);
});

// Counterexamples of 2026-12-12: each input below qualified under the previous decide.mjs (an empty or shrunken denominator read as a pass).

test('a confirmation case the arm did not run counts as not reproduced, so leaving out a failure does not qualify', () => {
  const skipped = report({ n: 6, passed: 5 });
  skipped.rows['verified-method']['case-5'] = { outcome: 'not-run' };
  const decision = decidePromotion({ report: skipped, registration, verification });
  assert.equal(decision.promotion.attempted, 6);
  assert.equal(decision.qualifies, false);
  assert.deepEqual(decision.notRun, ['case-5']);
  delete skipped.rows['verified-method']['case-5'];  // a missing row is the same as a not-run one
  assert.equal(decidePromotion({ report: skipped, registration, verification }).qualifies, false);
});

test('an arm that runs no challenge is a challenge regression, not an empty comparison', () => {
  const input = report();
  input.rows['verified-method'].challenge = { outcome: 'not-run' };
  const decision = decidePromotion({ report: input, registration, verification });
  assert.ok(decision.refusals.includes('promotion_challenge_regression'), decision.refusals);
  assert.equal(decision.qualifies, false);
});

test('no comparison with the existing arm is refused, never read as not worse', () => {
  const missing = report(); delete missing.rows.existing;
  const empty = report(); empty.rows.existing = Object.fromEntries(Object.keys(empty.caseIndex).map((id) => [id, { outcome: 'not-run' }]));
  for (const input of [missing, empty]) {
    const decision = decidePromotion({ report: input, registration, verification });
    assert.ok(decision.refusals.includes('promotion_baseline_empty'), decision.refusals);
    assert.equal(decision.qualifies, false);
  }
  assert.ok(!decidePromotion({ report: missing, registration, verification, arm: 'existing' }).refusals.includes('promotion_baseline_empty'));
});

test('a report from the scorer that did not re-execute receipts decides nothing', () => {
  for (const schema of [undefined, 'paper-replication-report/1']) {
    const decision = decidePromotion({ report: { ...report(), schema }, registration, verification });
    assert.deepEqual(decision.refusals, ['promotion_report_schema']);
    assert.equal(decision.qualifies, false);
  }
});

test('a card verification made under another registration or by other code verifies nothing here', () => {
  const other = decidePromotion({ report: report(), registration, verification: { ...verification, registration: '0'.repeat(64) } });
  assert.ok(other.refusals.includes('promotion_registration_mismatch'), other.refusals);
  for (const codeVersion of ['code-0', undefined]) {
    const stale = decidePromotion({ report: report(), registration, verification: { ...verification, codeVersion } });
    assert.ok(stale.refusals.includes('promotion_card_unverified'), stale.refusals);
    assert.equal(stale.qualifies, false);
  }
});

test('the independent implementation\'s view decides nothing: the same decision whatever it says', () => {
  const agrees = decidePromotion({ report: report(), registration, verification });
  const input = report();
  for (const row of Object.values(input.independent.rows)) row.status = 'disagrees';
  const disagrees = decidePromotion({ report: input, registration, verification });
  assert.equal(disagrees.validatedReferenceView.attempted, 0);
  for (const field of ['qualifies', 'refusals', 'promotion']) assert.deepEqual(disagrees[field], agrees[field], field);
});
