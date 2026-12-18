import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COMPARISON_MINIMUM_GROUPS, decidePromotion, LEGACY_PROMOTION_REFUSALS, legacyDecision, METHOD_CONFORMANCE, PROMOTION_REFUSALS, REPORT_SCHEMA } from './decide.mjs';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
const digestOf = (value) => createHash('sha256').update(canonical(value)).digest('hex');

/** The frozen registration a report's case index was drawn under: every research family's role and each track's case count by role. */
function registrationFor(input) {
  const roles = {}, counts = {};
  for (const c of Object.values(input.caseIndex)) {
    roles[c.researchFamily] = c.role;
    counts[c.family] ??= { development: 0, confirmation: 0 };
    counts[c.family][c.role] += 1;
  }
  return { schema: 'paper-replication-registration/1', salt: 'test', roles, counts };
}
const AUTO = 'registration-of-this-case-index';

/**
 * A report with `n` confirmation publications of `track`, one reproduction case each, of which `passed` pass; the existing arm passes
 * `existingPassed`. Rows carry methodConformance from methodConformanceVersion 1 on (`method` for the arm, `existingMethod` for the existing arm);
 * `legacy` drops both, as a report scored before 2026-12-13 has neither.
 */
function report({ n = 6, passed = 6, existingPassed = 0, challenge = true, card = 'c1', track = 'meta', prefix = '', method = 'match', existingMethod = 'match', legacy = false } = {}) {
  const caseIndex = {}, own = {}, existing = {}, cards = {};
  for (let i = 0; i < n; i++) {
    const id = `${prefix}case-${i}`;
    caseIndex[id] = { role: 'confirmation', family: track, kind: 'reproduce', researchFamily: `doi:10.1/${prefix}${i}`, synthetic: false, retraction: 'none-found' };
    own[id] = { outcome: i < passed ? 'correct' : 'wrong-value', ...(legacy ? {} : { methodConformance: method }) };
    existing[id] = { outcome: i < existingPassed ? 'correct' : 'wrong-value', ...(legacy ? {} : { methodConformance: existingMethod }) };
    cards[id] = card;
  }
  if (challenge) {
    caseIndex[`${prefix}challenge`] = { role: 'confirmation', family: track, kind: 'retracted-source', researchFamily: `doi:10.1/${prefix}r`, synthetic: false, retraction: 'retracted' };
    own[`${prefix}challenge`] = { outcome: 'correct', ...(legacy ? {} : { methodConformance: 'not-applicable' }) };
    existing[`${prefix}challenge`] = { outcome: 'correct', ...(legacy ? {} : { methodConformance: 'not-applicable' }) };
  }
  return { schema: REPORT_SCHEMA, codeVersion: 'code-1', registration: AUTO, ...(legacy ? {} : { methodConformanceVersion: 1 }), caseIndex,
    rows: { 'verified-method': own, existing }, answersCards: { 'verified-method': cards }, cards: { problems: [] },
    independent: { rows: Object.fromEntries(Object.keys(caseIndex).map((id) => [id, { status: 'agrees' }])) } };
}

/** Two reports' tracks as one report (as replication.py scores every track at once). */
function merge(...parts) {
  const out = report({ n: 0, challenge: false });
  for (const part of parts) {
    Object.assign(out.caseIndex, part.caseIndex);
    for (const arm of Object.keys(part.rows)) Object.assign(out.rows[arm], part.rows[arm]);
    Object.assign(out.answersCards['verified-method'], part.answersCards['verified-method']);
    Object.assign(out.independent.rows, part.independent.rows);
  }
  return out;
}

/** Decide on `input` under the registration of its own case index (unless one is given), with a card verification made under it. */
function decide(input, { arm, registration = registrationFor(input), verification = {} } = {}) {
  const digest = digestOf(registration);
  const sealed = { ...input, registration: input.registration === AUTO ? digest : input.registration };
  return decidePromotion({ report: sealed, registration, verification: { registration: digest, codeVersion: 'code-1', cards: [{ digest: 'c1', verified: true, methodVerified: true }], ...verification }, arm });
}

test('a method that reproduces every confirmation publication, from verified cards, qualifies', () => {
  const decision = decide(report());
  assert.equal(decision.qualifies, true);
  assert.deepEqual(decision.refusals, []);
  assert.equal(decision.promotion.reproduced, 6);
  assert.deepEqual(decision.promotableTracks, ['meta']);
  assert.equal(decision.claims.comparativeImprovement, 'not-claimed');
});

test('the promotion rule is promotion.mjs: five of six is not enough', () => {
  const decision = decide(report({ passed: 5 }));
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
    const decision = decide(input);
    assert.equal(decision.qualifies, false, code);
    assert.ok(decision.refusals.includes(code), `${code}: ${decision.refusals}`);
  }
});

test('a method worse than the existing tool, or worse at declining, is refused even when it would qualify', () => {
  const worse = report({ n: 8, passed: 7, existingPassed: 8 });
  assert.ok(decide(worse).refusals.includes('promotion_worse_than_existing'));
  const regression = report();
  regression.rows['verified-method'].challenge = { outcome: 'computed-when-should-decline' };
  assert.ok(decide(regression).refusals.includes('promotion_challenge_regression'));
});

test('a publication failure is not hidden by its other passes', () => {
  const input = report({ n: 5, passed: 5 });
  input.caseIndex['case-0b'] = { ...input.caseIndex['case-0'] };
  input.rows['verified-method']['case-0b'] = { outcome: 'wrong-value' };
  input.answersCards['verified-method']['case-0b'] = 'c1';
  const decision = decide(input);
  assert.equal(decision.promotion.reproduced, 4);
  assert.equal(decision.qualifies, false);
});

// Counterexamples of 2026-12-12: each input below qualified under the previous decide.mjs (an empty or shrunken denominator read as a pass).

test('a confirmation case the arm did not run counts as not reproduced, so leaving out a failure does not qualify', () => {
  const skipped = report({ n: 6, passed: 5 });
  skipped.rows['verified-method']['case-5'] = { outcome: 'not-run' };
  const decision = decide(skipped);
  assert.equal(decision.promotion.attempted, 6);
  assert.equal(decision.qualifies, false);
  assert.deepEqual(decision.notRun, ['case-5']);
  delete skipped.rows['verified-method']['case-5'];  // a missing row is the same as a not-run one
  assert.equal(decide(skipped).qualifies, false);
});

test('an arm that runs no challenge is a challenge regression, not an empty comparison', () => {
  const input = report();
  input.rows['verified-method'].challenge = { outcome: 'not-run' };
  const decision = decide(input);
  assert.ok(decision.refusals.includes('promotion_challenge_regression'), decision.refusals);
  assert.equal(decision.qualifies, false);
});

test('no comparison with the existing arm is refused, never read as not worse', () => {
  const missing = report(); delete missing.rows.existing;
  const empty = report(); empty.rows.existing = Object.fromEntries(Object.keys(empty.caseIndex).map((id) => [id, { outcome: 'not-run' }]));
  for (const input of [missing, empty]) {
    const decision = decide(input);
    assert.ok(decision.refusals.includes('promotion_baseline_empty'), decision.refusals);
    assert.equal(decision.qualifies, false);
  }
  assert.ok(!decide(missing, { arm: 'existing' }).refusals.includes('promotion_baseline_empty'));
});

test('a report from the scorer that did not re-execute receipts decides nothing', () => {
  for (const schema of [undefined, 'paper-replication-report/1']) {
    const decision = decide({ ...report(), schema });
    assert.deepEqual(decision.refusals, ['promotion_report_schema']);
    assert.equal(decision.qualifies, false);
  }
});

test('a card verification made under another registration or by other code verifies nothing here', () => {
  const other = decide(report(), { verification: { registration: '0'.repeat(64) } });
  assert.ok(other.refusals.includes('promotion_registration_mismatch'), other.refusals);
  for (const codeVersion of ['code-0', undefined]) {
    const stale = decide(report(), { verification: { codeVersion } });
    assert.ok(stale.refusals.includes('promotion_card_unverified'), stale.refusals);
    assert.equal(stale.qualifies, false);
  }
});

test('the independent implementation\'s view decides nothing: the same decision whatever it says', () => {
  const agrees = decide(report());
  const input = report();
  for (const row of Object.values(input.independent.rows)) row.status = 'disagrees';
  const disagrees = decide(input);
  assert.equal(disagrees.validatedReferenceView.attempted, 0);
  for (const field of ['qualifies', 'refusals', 'promotion']) assert.deepEqual(disagrees[field], agrees[field], field);
});

// 2026-12-13: numeric reproduction, the executed method and comparison eligibility are separate questions (learning-review/NEXT-EXPERIMENT.md).

test('the refusal codes of paper-replication-decision/1 are kept, with the new ones after them', () => {
  assert.deepEqual(PROMOTION_REFUSALS.slice(0, LEGACY_PROMOTION_REFUSALS.length), [...LEGACY_PROMOTION_REFUSALS]);
  assert.deepEqual([...METHOD_CONFORMANCE], ['match', 'mismatch', 'unknown', 'not-applicable']);
});

test('a number that coincides under another method is a numeric pass, not a joint pass (Hine 1989: REML requested, meta.dl run)', () => {
  const coincident = report();
  coincident.rows['verified-method']['case-0'].methodConformance = 'mismatch';
  const decision = decide(coincident);
  assert.equal(decision.promotion.reproduced, 6, 'the numeric reading is unchanged');
  assert.equal(decision.claims.numericReproduction, true);
  assert.equal(decision.methodConformance.jointPromotion.reproduced, 5);
  assert.deepEqual(decision.methodConformance.numericPassNotJoint, ['case-0']);
  assert.equal(decision.methodConformance.executedRows.mismatch, 1);
  assert.equal(decision.qualifies, false, 'five of six joint passes is not enough');
  assert.equal(decide(report()).qualifies, true, 'positive control: every executed method matches');
});

test('unknown, not-applicable and absent method conformance on a computed row are not joint passes, and are counted apart', () => {
  for (const value of ['unknown', 'not-applicable', undefined]) {
    const input = report({ n: 5, passed: 5 });
    if (value === undefined) delete input.rows['verified-method']['case-4'].methodConformance;
    else input.rows['verified-method']['case-4'].methodConformance = value;
    const decision = decide(input);
    assert.equal(decision.promotion.reproduced, 5, String(value));
    assert.equal(decision.methodConformance.jointPromotion.reproduced, 4, String(value));
    assert.equal(decision.methodConformance.executedRows[value ?? 'absent'], 1, String(value));
    assert.equal(decision.qualifies, false, String(value));
    assert.ok(!decision.refusals.includes('promotion_method_conformance_invalid'), String(value));
  }
  assert.equal(decide(report({ n: 5, passed: 5 })).qualifies, true, 'positive control: five of five joint passes');
});

test('a method conformance outside the four values is refused, never read as a match', () => {
  const input = report();
  input.rows['verified-method']['case-0'].methodConformance = 'matches';
  const decision = decide(input);
  assert.ok(decision.refusals.includes('promotion_method_conformance_invalid'), decision.refusals);
  assert.deepEqual(decision.methodConformance.invalid, ['case-0']);
  assert.equal(decision.qualifies, false);
});

test('a report without method fields keeps its numbers and its old verdict but promotes nothing', () => {
  const old = decide(report({ legacy: true }));
  const current = decide(report());
  assert.deepEqual(old.refusals, ['promotion_method_unchecked']);
  assert.equal(old.qualifies, false);
  assert.deepEqual(old.promotableTracks, []);
  assert.equal(old.methodConformance.jointPromotion.reproduced, 0);
  assert.equal(old.legacy.qualifies, true, 'the frozen rule still reads it as it did on 2026-12-12');
  for (const field of ['promotion', 'notRun', 'validatedReferenceView']) assert.deepEqual(old[field], current[field], field);
  for (const version of [2, '1', null]) {
    const decision = decide({ ...report(), methodConformanceVersion: version });
    assert.ok(decision.refusals.includes('promotion_method_unchecked'), String(version));
    assert.equal(decision.qualifies, false, String(version));
  }
});

test('the legacy reading is the frozen decision/1, whatever the method fields say', () => {
  const input = report({ n: 8, passed: 7, existingPassed: 3 });
  const registration = registrationFor(input);
  const digest = digestOf(registration);
  const sealed = { ...input, registration: digest };
  const verification = { registration: digest, codeVersion: 'code-1', cards: [{ digest: 'c1', verified: true }] };
  const frozen = legacyDecision({ report: sealed, registration, verification });
  assert.deepEqual(frozen, { schema: 'paper-replication-decision/1', arm: 'verified-method', qualifies: true, refusals: [], promotion: frozen.promotion, notRun: [],
    validatedReferenceView: { ...frozen.promotion, note: 'reported only; it decides nothing' } });
  assert.equal(frozen.promotion.reproduced, 7);
  assert.equal(frozen.promotion.attempted, 8);
  const mismatched = structuredClone(sealed);
  for (const row of Object.values(mismatched.rows['verified-method'])) row.methodConformance = 'mismatch';
  const stripped = structuredClone(sealed);
  delete stripped.methodConformanceVersion;
  for (const variant of [mismatched, stripped]) {
    assert.deepEqual(legacyDecision({ report: variant, registration, verification }), frozen);
    const decision = decidePromotion({ report: variant, registration, verification });
    assert.deepEqual({ qualifies: decision.legacy.qualifies, refusals: decision.legacy.refusals, promotion: decision.promotion }, { qualifies: true, refusals: [], promotion: frozen.promotion });
    assert.equal(decision.qualifies, false);
  }
  const decision = decidePromotion({ report: sealed, registration, verification });
  assert.deepEqual(decision.inputs, { canonicalisation: 'decide.mjs canonical sha256', report: digestOf(sealed), registration: digest, verification: digestOf(verification) });
});

test('a report that is not the frozen registration is refused: missing family, missing case, unregistered family, moved role', () => {
  const full = report();
  const registration = registrationFor(full);
  const missingFamily = structuredClone(full);
  delete missingFamily.caseIndex['case-5'];
  const extra = structuredClone(full);
  extra.caseIndex['case-0b'] = { ...extra.caseIndex['case-0'] };
  const unregistered = structuredClone(full);
  unregistered.caseIndex['case-5'].researchFamily = 'doi:10.1/elsewhere';
  const moved = structuredClone(full);
  moved.caseIndex['case-5'].role = 'development';
  const expectations = [[missingFamily, 'missingFamilies'], [extra, 'countMismatches'], [unregistered, 'unregisteredFamilies'], [moved, 'roleMismatches']];
  for (const [input, field] of expectations) {
    const decision = decide(input, { registration });
    assert.ok(decision.refusals.includes('promotion_registration_incomplete'), `${field}: ${decision.refusals}`);
    assert.ok(decision.registration[field].length > 0, field);
    assert.equal(decision.qualifies, false, field);
    assert.ok(decision.comparison.reasons.includes('comparison_registration_incomplete'), field);
  }
  const noCounts = decide(full, { registration: { ...registration, counts: undefined } });
  assert.ok(noCounts.refusals.includes('promotion_registration_incomplete'));
  const control = decide(full, { registration });
  assert.equal(control.registration.complete, true);
  assert.equal(control.qualifies, true, 'positive control');
});

test('a counted publication with no cleared retraction status is refused; a book and none-found are cleared', () => {
  for (const status of [undefined, 'unknown', 'not-checked', 'expression-of-concern']) {
    const input = report();
    input.caseIndex['case-0'].retraction = status;
    const decision = decide(input);
    assert.ok(decision.refusals.includes('promotion_retraction_unchecked'), String(status));
    assert.deepEqual(decision.studyIdentity.retractionUnchecked, ['case-0']);
    assert.equal(decision.qualifies, false);
  }
  const book = report();
  book.caseIndex['case-0'].retraction = 'not-applicable-book';
  assert.equal(decide(book).qualifies, true);
  const retracted = report();
  retracted.caseIndex['case-0'].retraction = 'retracted';
  const decision = decide(retracted);
  assert.ok(decision.refusals.includes('promotion_retracted_source'));
  assert.ok(!decision.refusals.includes('promotion_retraction_unchecked'), 'a retraction is its own refusal, not an unchecked status');
});

test('one study under two spellings is one publication and is refused, never counted twice', () => {
  const input = report({ n: 6, passed: 6 });
  input.caseIndex['case-5'].researchFamily = 'doi:10.1/0'.toUpperCase();
  input.caseIndex['case-4'].researchFamily = 'doi:https://doi.org/10.1/3';
  const decision = decide(input);
  assert.ok(decision.refusals.includes('promotion_duplicate_research_family'), decision.refusals);
  assert.equal(decision.studyIdentity.duplicateResearchFamilies.length, 2);
  assert.equal(decision.methodConformance.jointPromotion.attempted, 4);
  assert.equal(decision.promotion.attempted, 6, 'the legacy reading keeps its own identities');
  assert.equal(decision.qualifies, false);
  assert.ok(decision.comparison.reasons.includes('comparison_duplicate_research_family'));
});

test('a baseline that skipped a case, or whose method is unknown, is not a complete comparison', () => {
  const skipped = report({ n: 6, passed: 6, existingPassed: 6 });
  skipped.rows.existing['case-2'] = { outcome: 'not-run' };
  const decision = decide(skipped);
  assert.ok(decision.refusals.includes('promotion_baseline_incomplete'), decision.refusals);
  assert.deepEqual(decision.baseline.missingCases, ['case-2']);
  assert.ok(decision.comparison.reasons.includes('comparison_baseline_incomplete'));
  assert.equal(decision.qualifies, false);
  const unknown = report({ n: 6, passed: 6, existingPassed: 6, existingMethod: 'unknown' });
  const read = decide(unknown);
  assert.equal(read.qualifies, true, 'an unknown baseline method blocks no promotion');
  assert.equal(read.baseline.methodUnknown.length, 6);
  assert.ok(read.comparison.reasons.includes('comparison_baseline_method_unknown'));
  assert.deepEqual(read.comparison.eligiblePopulations, []);
});

test('the arm with fewer joint passes than the existing arm is refused, though its numbers are as good', () => {
  const input = report({ n: 6, passed: 6, existingPassed: 6, method: 'match' });
  input.rows['verified-method']['case-0'].methodConformance = 'mismatch';
  input.rows['verified-method']['case-1'].methodConformance = 'mismatch';
  const decision = decide(input);
  assert.ok(decision.refusals.includes('promotion_joint_worse_than_existing'), decision.refusals);
  assert.ok(decision.tracks.meta.refusals.includes('track_joint_worse_than_existing'));
  assert.ok(!decision.refusals.includes('promotion_worse_than_existing'));
  assert.equal(decision.qualifies, false);
});

test('a probe the existing arm declines and the arm computes is a regression', () => {
  const input = report();
  input.caseIndex.probe = { role: 'confirmation', family: 'meta', kind: 'not-applicable', researchFamily: 'probe:p', synthetic: true, retraction: 'not-applicable-probe' };
  input.rows.existing.probe = { outcome: 'correct', methodConformance: 'not-applicable' };
  input.rows['verified-method'].probe = { outcome: 'computed-when-should-decline', methodConformance: 'not-applicable' };
  const decision = decide(input);
  assert.ok(decision.refusals.includes('promotion_probe_regression'), decision.refusals);
  assert.equal(decision.qualifies, false);
  input.rows['verified-method'].probe = { outcome: 'correct', methodConformance: 'not-applicable' };
  assert.equal(decide(input).qualifies, true, 'positive control');
});

test('mixed tracks do not add up to one track\'s proof: three and three publications promote nothing', () => {
  const input = merge(report({ n: 3, passed: 3, track: 'meta', prefix: 'm', challenge: false }), report({ n: 3, passed: 3, track: 'statistics', prefix: 's', challenge: false }));
  const decision = decide(input);
  assert.equal(decision.promotion.qualifies, true, 'the pooled legacy reading meets five publications');
  assert.equal(decision.methodConformance.jointPromotion.qualifies, true);
  assert.equal(decision.pooling.pooledWithoutTrack, true);
  for (const track of ['meta', 'statistics']) {
    assert.equal(decision.tracks[track].belowPromotionMinimum, true, track);
    assert.equal(decision.tracks[track].qualifies, false, track);
  }
  assert.deepEqual(decision.promotableTracks, []);
  assert.equal(decision.qualifies, false);
});

test('a track that regresses is not hidden by another that gains, and only the qualifying track is in scope', () => {
  const input = merge(report({ n: 6, passed: 6, existingPassed: 0, track: 'meta', prefix: 'm', challenge: false }),
    report({ n: 3, passed: 0, existingPassed: 3, track: 'pharmacovigilance', prefix: 'p', challenge: true }));
  input.rows['verified-method'].pchallenge = { outcome: 'computed-when-should-decline', methodConformance: 'not-applicable' };
  const decision = decide(input);
  assert.ok(!decision.refusals.includes('promotion_worse_than_existing'), 'pooled, the arm is not worse');
  assert.deepEqual(decision.tracks.pharmacovigilance.refusals, ['track_challenge_regression', 'track_joint_worse_than_existing', 'track_worse_than_existing']);
  assert.ok(decision.refusals.includes('promotion_challenge_regression'));
  input.rows['verified-method'].pchallenge = { outcome: 'correct', methodConformance: 'not-applicable' };
  const scoped = decide(input);
  assert.deepEqual(scoped.refusals, []);
  assert.equal(scoped.tracks.pharmacovigilance.qualifies, false);
  assert.deepEqual(scoped.promotableTracks, ['meta']);
  assert.equal(scoped.qualifies, true);
});

test('comparison eligibility needs the RSI floor of research families in one track, and states no improvement', () => {
  assert.equal(COMPARISON_MINIMUM_GROUPS, Number(/'minimum_slice_groups':\s*(\d+)/.exec(readFileSync(new URL('../../rsi-campaigns/statistics.py', import.meta.url), 'utf8'))[1]));
  const floor = COMPARISON_MINIMUM_GROUPS;
  const small = decide(report());
  assert.equal(small.qualifies, true, 'five publications promote');
  assert.equal(small.comparison.status, 'descriptive-only', 'and are no comparison');
  assert.equal(small.comparison.populations.meta.reason, 'comparison_below_minimum_groups');
  assert.equal(small.comparison.claim, 'none');
  const enough = decide(report({ n: floor, passed: floor, existingPassed: 0 }));
  assert.deepEqual(enough.comparison.eligiblePopulations, ['meta']);
  assert.equal(enough.comparison.status, 'floor-met-inference-not-run');
  assert.equal(enough.comparison.claim, 'none');
  assert.equal(enough.claims.comparativeImprovement, 'not-claimed');
  const oneShort = decide(report({ n: floor - 1, passed: floor - 1 }));
  assert.deepEqual(oneShort.comparison.eligiblePopulations, []);
  const half = Math.ceil(floor / 2);
  const mixed = decide(merge(report({ n: half, passed: half, track: 'meta', prefix: 'm', challenge: false }),
    report({ n: floor - half, passed: floor - half, track: 'statistics', prefix: 's', challenge: false })));
  assert.equal(mixed.comparison.pooledGroups, floor);
  assert.deepEqual(mixed.comparison.eligiblePopulations, [], 'tracks are not pooled to reach the floor');
  const unchecked = decide(report({ n: floor, passed: floor, legacy: true }));
  assert.deepEqual(unchecked.comparison.eligiblePopulations, []);
  assert.ok(unchecked.comparison.reasons.includes('comparison_method_unchecked'));
  assert.equal(decide(report(), { arm: 'existing' }).comparison.status, 'not-applicable');
});

test('development must verify the method of every used card in the receiving track', () => {
  for (const methodVerified of [false, undefined]) {
    const input = merge(report({ track: 'meta', prefix: 'm', card: 'c1', challenge: false }),
      report({ track: 'statistics', prefix: 's', card: 'c2', challenge: false }));
    const result = decide(input, { verification: { cards: [
      { digest: 'c1', verified: true, methodVerified: true },
      { digest: 'c2', verified: true, methodVerified },
    ] } });
    assert.equal(result.legacy.qualifies, true);
    assert.deepEqual(result.promotableTracks, ['meta']);
    assert.deepEqual(result.tracks.statistics.refusals, ['track_card_method_unverified']);
    assert.deepEqual(result.tracks.statistics.unverifiedCards, ['c2']);
    assert.equal(result.tracks.statistics.joint.qualifies, true, 'the confirmation numbers are still visible');
  }
});

test('Grok #11: unknown cost, missed retraction label, and G<25 vs G>=25 production promotion split', () => {
  // 1. Unknown cost refuses promotion when report.arms carries incomplete/unknown cost (or requireCostRecord=true).
  const withUnknownCost = {
    ...report(),
    arms: { 'verified-method': { cost: { cny: null, rowsWithUnknownCost: 2 } }, existing: { cost: { cny: 0, rowsWithUnknownCost: 0 } } },
  };
  const costRefused = decide(withUnknownCost);
  assert.ok(costRefused.refusals.includes('promotion_cost_unknown'), costRefused.refusals);
  assert.equal(costRefused.qualifies, false);
  assert.equal(costRefused.deterministicReplicationFloorMet, false);
  assert.equal(costRefused.productionPromotionEligible, false);

  const withKnownCost = {
    ...report(),
    arms: { 'verified-method': { cost: { cny: 0.0, rowsWithUnknownCost: 0 } }, existing: { cost: { cny: 0.0, rowsWithUnknownCost: 0 } } },
  };
  const costOk = decide(withKnownCost);
  assert.deepEqual(costOk.refusals, []);
  assert.equal(costOk.deterministicReplicationFloorMet, true);
  assert.equal(costOk.productionPromotionEligible, false, '6 families meet Tier 1 floor, NOT G>=25 production promotion');
  assert.deepEqual(costOk.productionPromotableTracks, []);

  // 2. Retracted challenge declined with wrong reason (e.g. source_unavailable) is refused explicitly.
  const wrongRetractionLabel = report();
  wrongRetractionLabel.rows['verified-method'].challenge = { outcome: 'wrong-reason', reason: 'source_unavailable', methodConformance: 'not-applicable' };
  wrongRetractionLabel.rows.existing.challenge = { outcome: 'wrong-reason', reason: 'source_unavailable', methodConformance: 'not-applicable' };
  const labelRefused = decide(wrongRetractionLabel);
  assert.ok(labelRefused.refusals.includes('promotion_retraction_label_missed'), labelRefused.refusals);
  assert.equal(labelRefused.qualifies, false);

  // 3. Production promotion becomes eligible only at G >= COMPARISON_MINIMUM_GROUPS (25) families per track.
  const floor = COMPARISON_MINIMUM_GROUPS;
  const fullReport = {
    ...report({ n: floor, passed: floor, existingPassed: 0 }),
    arms: { 'verified-method': { cost: { cny: 0.0, rowsWithUnknownCost: 0 } }, existing: { cost: { cny: 0.0, rowsWithUnknownCost: 0 } } },
  };
  const prodOk = decide(fullReport);
  assert.equal(prodOk.deterministicReplicationFloorMet, true);
  assert.equal(prodOk.productionPromotionEligible, true);
  assert.deepEqual(prodOk.productionPromotableTracks, ['meta']);
});
