/**
 * Whether a verified method may be promoted, read from a replication report (replication.py score). Pure apart from the files it reads.
 *
 *   node decide.mjs --report report.json --registration registration.json --cards card-verification.json [--arm verified-method] [--out decision.json]
 *
 * Three questions are kept apart, and only the first two can promote:
 *
 *   numeric reproduction      the reported numbers agree with the reference and are bound to receipts the scorer re-executed (row outcome
 *                             'correct'). This is `promotion`, read exactly as before, pooled over every track.
 *   method conformance        the method the executed receipt actually ran is an admissible one for what the source specifies
 *                             (rows[arm][id].methodConformance, written by the scorer from report.methodConformanceVersion 1 on). A number
 *                             that coincides under another method (Hine 1989: REML requested, meta.dl executed, every number agreed) is a
 *                             numeric pass and not a joint pass. Only 'match' on a 'correct' row is a joint pass; 'mismatch', 'unknown',
 *                             'not-applicable' and an absent value are not, and are counted separately.
 *   comparison eligibility    whether a comparative claim against the existing arm may even be tested: the internal paired procedure
 *                             (rsi-campaigns/statistics.py, rsi-paired-group-v5) needs at least its floor of independent research families
 *                             per tested population (track), read from that file. Meeting the floor is necessary, never sufficient: this
 *                             file runs no inference and never claims an improvement. Tracks are never pooled to reach the floor, and the
 *                             five-publication promotion threshold is not a comparison.
 *
 * The promotion rule is promotion.mjs's, unchanged: one outcome per publication (here a research family), the first measured outcome stands,
 * at least five reproduced publications and a one-sided 95% Clopper-Pearson lower bound of at least one half. It is now read per track on joint
 * passes: a track qualifies on its own research families only, so mixed tracks cannot add up to one track's proof. `qualifies` means at least
 * one track may be promoted, and `promotableTracks` is the scope. Before that rule is read, a promotion is refused under a named code when it
 * would be invalid whatever the count. The first nine are the frozen rule of paper-replication-decision/1 (kept, with their meaning, in
 * `legacy`); the rest were added on 2026-12-13:
 *
 *   promotion_report_schema           the report was not scored by this scorer (paper-replication-report/2, the one that re-executes every
 *                                     receipt field and binds a number to the case's own input); an older report decides nothing
 *   promotion_arm_empty               the arm has no scored confirmation row (an empty sample is refused, never read as zero or as success)
 *   promotion_baseline_empty          the existing arm, which a promotion must not be worse than, has no scored row to compare with
 *   promotion_card_problem            a card was learnt outside development, names a confirmation case, quotes text its source does not hold,
 *                                     or carries a reference value (replication.py check_cards)
 *   promotion_card_unverified         a confirmation row applied a card that did not verify on development publications, or the verification
 *                                     was made by other code than the report's scoring (it then verified nothing the report relies on)
 *   promotion_registration_mismatch   the report or the card verification was not made under this registration
 *   promotion_retracted_source        a counted publication is retracted
 *   promotion_challenge_regression    the arm declines challenges correctly less often than the existing arm
 *   promotion_worse_than_existing     on the publications both answered, the arm reproduces fewer than the existing arm
 *
 *   promotion_method_unchecked        the report carries no methodConformanceVersion 1: its numbers stay readable (`promotion`, `legacy`) but
 *                                     nothing in it says which method ran, so it promotes nothing
 *   promotion_method_conformance_invalid  a confirmation row carries a methodConformance outside match/mismatch/unknown/not-applicable
 *   promotion_registration_incomplete the report's case index is not the frozen registration's: a registered research family is missing, a
 *                                     family is unregistered, a role differs, or a track's case count differs from the registered count
 *   promotion_duplicate_research_family  two research-family identities are one after normalisation (a DOI is case-insensitive), so one study
 *                                     would be counted twice
 *   promotion_retraction_unchecked    a counted publication has no cleared retraction status (none-found, or not-applicable-book)
 *   promotion_track_unknown           a confirmation case names no track, so it cannot be held to its own population
 *   promotion_baseline_incomplete     the existing arm did not run every confirmation case, so "not worse" would be read on a chosen subset
 *   promotion_probe_regression        the arm handles the synthetic confirmation probes correctly less often than the existing arm
 *   promotion_joint_worse_than_existing  on the publications both answered, the arm has fewer joint passes than the existing arm
 *
 * Per track, `tracks[t].refusals` holds the same comparisons read on that track alone (track_worse_than_existing,
 * track_joint_worse_than_existing, track_challenge_regression, track_baseline_empty); a pooled pass does not hide a track's regression.
 *
 * The denominator is every confirmation reproduction case of a real source: a case the arm did not run counts as not reproduced (an arm cannot
 * leave out the cases it would fail), and the comparisons with the existing arm are read on the cases the existing arm ran, the arm's own
 * not-run counting as failures there too.
 *
 * The validated view (references the independent implementation reproduces from their own inputs) is reported beside the decision and decides
 * nothing: which references are questionable was learnt after scoring, so it cannot be the denominator a promotion is judged on.
 *
 * `inputs` holds this file's canonical sha256 of the report, the registration and the card verification, so a decision can be recomputed and
 * compared with the frozen inputs it was read from.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { researchPromotion, RESEARCH_PROMOTION_MINIMUM_PAPERS } from '../promotion.mjs';

export const REPORT_SCHEMA = 'paper-replication-report/2';
export const DECISION_SCHEMA = 'paper-replication-decision/2';
export const LEGACY_DECISION_SCHEMA = 'paper-replication-decision/1';
export const METHOD_CONFORMANCE_VERSION = 1;
export const METHOD_CONFORMANCE = Object.freeze(['match', 'mismatch', 'unknown', 'not-applicable']);
export const BASELINE_ARM = 'existing';
export const LEGACY_PROMOTION_REFUSALS = Object.freeze(['promotion_report_schema', 'promotion_arm_empty', 'promotion_baseline_empty', 'promotion_card_problem', 'promotion_card_unverified',
  'promotion_registration_mismatch', 'promotion_retracted_source', 'promotion_challenge_regression', 'promotion_worse_than_existing']);
export const PROMOTION_REFUSALS = Object.freeze([...LEGACY_PROMOTION_REFUSALS, 'promotion_method_unchecked', 'promotion_method_conformance_invalid', 'promotion_registration_incomplete',
  'promotion_duplicate_research_family', 'promotion_retraction_unchecked', 'promotion_track_unknown', 'promotion_baseline_incomplete', 'promotion_probe_regression',
  'promotion_joint_worse_than_existing', 'promotion_cost_unknown', 'promotion_retraction_label_missed']);
export const TRACK_REFUSALS = Object.freeze(['track_worse_than_existing', 'track_joint_worse_than_existing', 'track_challenge_regression', 'track_baseline_empty', 'track_card_method_unverified']);
const REPRODUCTION_KINDS = new Set(['reproduce', 'negative']);
/** Retraction statuses under which a counted publication is cleared (replication.py writes these; anything else is not checked or not clear). */
const CLEARED_RETRACTION = new Set(['none-found', 'not-applicable-book']);

/** The paired-group procedure's floor, read from rsi-campaigns/statistics.py PROCEDURE as replication.py reads it, so the two cannot drift. */
export const COMPARISON_MINIMUM_GROUPS = (() => {
  const text = readFileSync(new URL('../../rsi-campaigns/statistics.py', import.meta.url), 'utf8');
  const found = /'minimum_slice_groups':\s*(\d+)/.exec(text);
  if (!found) throw new Error('rsi_procedure_floor_unreadable');
  return Number(found[1]);
})();
export const COMPARISON_PROCEDURE = (() => {
  const found = /'id':\s*'([^']+)'/.exec(readFileSync(new URL('../../rsi-campaigns/statistics.py', import.meta.url), 'utf8'));
  return found ? found[1] : null;
})();

/** RFC-8785-free canonical JSON for the registration digest: keys sorted, as Python's json.dumps(sort_keys=True, separators=(',', ':')). */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

/** Python's json.dumps(ensure_ascii=False) and JSON.stringify agree on strings except for these escapes, which the registration does not hold. */
function sha(value) { return createHash('sha256').update(canonical(value) ?? 'null').digest('hex'); }

const ran = (rows, id) => Boolean(rows?.[id]) && rows[id].outcome !== 'not-run';
/** The correct share of `ids`, a case the arm did not run counting as not correct; null for no case. */
function share(rows, ids) {
  return ids.length ? ids.filter((id) => rows?.[id]?.outcome === 'correct').length / ids.length : null;
}

/** Explicit null-safe comparison so an empty/null share never silently coerces to 0 in `<`. */
function isShareRegression(candidateShare, baselineShare) {
  if (candidateShare === null || baselineShare === null) return false;
  return candidateShare < baselineShare;
}

/** A research-family identity as one study: trimmed, lower-cased (DOIs are case-insensitive), a DOI resolver prefix dropped. */
export function researchFamilyKey(id) {
  const text = String(id).trim().toLowerCase();
  return text.startsWith('doi:') ? `doi:${text.slice(4).trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}` : text;
}

/**
 * The decision of paper-replication-decision/1, frozen: kept verbatim so decisions made on 2026-12-12 can be recomputed from their reports.
 * @param {{ report: any, registration: any, verification: any, arm?: string }} input
 */
export function legacyDecision({ report, registration, verification, arm = 'verified-method' }) {
  const refusals = [];
  if (report.schema !== REPORT_SCHEMA) refusals.push('promotion_report_schema');
  const digest = sha(registration);
  if (report.registration !== digest || verification?.registration !== digest) refusals.push('promotion_registration_mismatch');
  const rows = report.rows?.[arm] ?? {};
  const index = report.caseIndex ?? {};
  const confirmation = Object.keys(index).filter((id) => index[id].role === 'confirmation' && !index[id].synthetic);
  const reproduction = confirmation.filter((id) => REPRODUCTION_KINDS.has(index[id].kind));
  if (!reproduction.some((id) => ran(rows, id))) refusals.push('promotion_arm_empty');
  if ((report.cards?.problems ?? []).length) refusals.push('promotion_card_problem');
  const sameCode = typeof verification?.codeVersion === 'string' && verification.codeVersion === report.codeVersion;
  const verified = new Set(sameCode ? (verification?.cards ?? []).filter((card) => card.verified).map((card) => card.digest) : []);
  const answers = report.answersCards?.[arm] ?? {};
  if (confirmation.some((id) => answers[id] && !verified.has(answers[id]))) refusals.push('promotion_card_unverified');
  const outcomes = reproduction.map((id) => ({ paper: id, publication: index[id].researchFamily, passed: rows[id]?.outcome === 'correct' }));
  const promotion = researchPromotion(outcomes);
  const counted = new Set(outcomes.map((o) => o.publication));
  if (reproduction.some((id) => counted.has(index[id].researchFamily) && index[id].retraction === 'retracted')) refusals.push('promotion_retracted_source');
  if (arm !== 'existing') {
    const existing = report.rows?.existing;
    const challenges = confirmation.filter((id) => !REPRODUCTION_KINDS.has(index[id].kind) && ran(existing, id));
    const both = reproduction.filter((id) => ran(existing, id));
    // "not worse than the existing tool" read on nothing is no comparison, not a pass
    if (!both.length || (challenges.length === 0 && confirmation.some((id) => !REPRODUCTION_KINDS.has(index[id].kind)))) refusals.push('promotion_baseline_empty');
    if (challenges.length && isShareRegression(share(rows, challenges), share(existing, challenges))) refusals.push('promotion_challenge_regression');
    if (both.length && isShareRegression(share(rows, both), share(existing, both))) refusals.push('promotion_worse_than_existing');
  }
  const validatedIds = reproduction.filter((id) => report.independent?.rows?.[id]?.status === 'agrees');
  const validated = researchPromotion(validatedIds.map((id) => ({ paper: id, publication: index[id].researchFamily, passed: rows[id]?.outcome === 'correct' })));
  return { schema: LEGACY_DECISION_SCHEMA, arm, qualifies: promotion.qualifies && !refusals.length, refusals: [...new Set(refusals)].sort(), promotion,
    notRun: reproduction.filter((id) => !ran(rows, id)).sort(), validatedReferenceView: { ...validated, note: 'reported only; it decides nothing' } };
}

/** The frozen registration against the report's case index: what is missing, unregistered, moved or miscounted. */
function registrationCheck(registration, index) {
  const roles = registration?.roles && typeof registration.roles === 'object' ? registration.roles : {};
  const ids = Object.keys(index);
  const present = new Set(ids.map((id) => index[id].researchFamily));
  const missingFamilies = Object.keys(roles).filter((family) => !present.has(family)).sort();
  const unregisteredFamilies = [...present].filter((family) => !Object.hasOwn(roles, family)).sort();
  const roleMismatches = ids.filter((id) => Object.hasOwn(roles, index[id].researchFamily) && roles[index[id].researchFamily] !== index[id].role).sort();
  const counts = registration?.counts && typeof registration.counts === 'object' ? registration.counts : null;
  const countMismatches = [];
  if (counts) {
    const tracks = [...new Set([...Object.keys(counts), ...ids.map((id) => index[id].family)])].sort();
    for (const track of tracks) for (const role of ['development', 'confirmation']) {
      const registered = counts[track]?.[role] ?? 0;
      const reported = ids.filter((id) => index[id].family === track && index[id].role === role).length;
      if (registered !== reported) countMismatches.push({ track: track ?? null, role, registered, reported });
    }
  }
  const complete = !missingFamilies.length && !unregisteredFamilies.length && !roleMismatches.length && !countMismatches.length && Boolean(counts);
  return { complete, countsRegistered: Boolean(counts), missingFamilies, unregisteredFamilies, roleMismatches, countMismatches };
}

/**
 * @param {{ report: any, registration: any, verification: any, arm?: string, requireCostRecord?: boolean }} input
 */
export function decidePromotion({ report, registration, verification, arm = 'verified-method', requireCostRecord = false }) {
  const legacy = legacyDecision({ report, registration, verification, arm });
  const refusals = [...legacy.refusals];
  const index = report.caseIndex ?? {};
  const rows = report.rows?.[arm] ?? {};
  const compared = arm !== BASELINE_ARM;
  const baseline = compared ? report.rows?.[BASELINE_ARM] : undefined;
  const methodChecked = report.methodConformanceVersion === METHOD_CONFORMANCE_VERSION;
  if (!methodChecked) refusals.push('promotion_method_unchecked');
  /** @param {any} armRows @param {string} id */
  const method = (armRows, id) => {
    const value = armRows?.[id]?.methodConformance;
    return value === undefined ? 'absent' : METHOD_CONFORMANCE.includes(value) ? value : 'invalid';
  };
  /** A joint pass: a numeric pass the scorer re-executed, whose executed method matches the source's. Nothing passes without the version. */
  const joint = (armRows, id) => methodChecked && armRows?.[id]?.outcome === 'correct' && method(armRows, id) === 'match';
  const jointShare = (armRows, ids) => (ids.length ? ids.filter((id) => joint(armRows, id)).length / ids.length : null);

  const ids = Object.keys(index).sort();
  const confirmation = ids.filter((id) => index[id].role === 'confirmation');
  const real = confirmation.filter((id) => !index[id].synthetic);
  const reproduction = real.filter((id) => REPRODUCTION_KINDS.has(index[id].kind));
  const challenges = real.filter((id) => !REPRODUCTION_KINDS.has(index[id].kind));
  const probes = confirmation.filter((id) => index[id].synthetic);
  const publication = (id) => researchFamilyKey(index[id].researchFamily);

  // the frozen registration, and study identity
  const registrationReading = registrationCheck(registration, index);
  if (!registrationReading.complete) refusals.push('promotion_registration_incomplete');
  const aliases = new Map();
  for (const family of new Set(ids.map((id) => index[id].researchFamily))) {
    const key = researchFamilyKey(family);
    aliases.set(key, [...(aliases.get(key) ?? []), family]);
  }
  const duplicateResearchFamilies = [...aliases.values()].filter((names) => names.length > 1).map((names) => names.sort());
  if (duplicateResearchFamilies.length) refusals.push('promotion_duplicate_research_family');
  const retractionUnchecked = reproduction.filter((id) => index[id].retraction !== 'retracted' && !CLEARED_RETRACTION.has(index[id].retraction));
  if (retractionUnchecked.length) refusals.push('promotion_retraction_unchecked');
  const trackless = confirmation.filter((id) => typeof index[id].family !== 'string' || !index[id].family);
  if (trackless.length) refusals.push('promotion_track_unknown');
  const retractedChallengesMissed = challenges
    .filter((id) => index[id].kind === 'retracted-source' && rows[id]?.outcome !== 'correct')
    .sort();
  if (retractedChallengesMissed.length) refusals.push('promotion_retraction_label_missed');
  const hasArmsBlock = Boolean(report.arms && typeof report.arms === 'object');
  const armSummary = hasArmsBlock ? report.arms[arm] : undefined;
  const armCost = armSummary?.cost;
  const costUnknown = (requireCostRecord || hasArmsBlock) && (
    !armCost
    || typeof armCost.cny !== 'number'
    || !Number.isFinite(armCost.cny)
    || armCost.cny < 0
    || (typeof armCost.rowsWithUnknownCost === 'number' && armCost.rowsWithUnknownCost > 0)
  );
  if (costUnknown) refusals.push('promotion_cost_unknown');

  // what the arm's executed methods were
  const methodCounts = Object.fromEntries([...METHOD_CONFORMANCE, 'absent', 'invalid'].map((value) => [value, 0]));
  for (const id of reproduction.filter((i) => ran(rows, i))) methodCounts[method(rows, id)] += 1;
  const invalid = [...new Set([rows, baseline].flatMap((armRows) => confirmation.filter((id) => armRows?.[id] && method(armRows, id) === 'invalid')))].sort();
  if (invalid.length) refusals.push('promotion_method_conformance_invalid');
  const numericNotJoint = reproduction.filter((id) => rows[id]?.outcome === 'correct' && !joint(rows, id));
  const jointPromotion = researchPromotion(reproduction.map((id) => ({ paper: id, publication: publication(id), passed: joint(rows, id) })));

  // the existing arm, read as a baseline
  const baselineMissing = compared ? confirmation.filter((id) => !ran(baseline, id)) : [];
  const baselineMethodUnknown = compared ? reproduction.filter((id) => ran(baseline, id) && !['match', 'mismatch'].includes(method(baseline, id))) : [];
  if (compared && baselineMissing.length) refusals.push('promotion_baseline_incomplete');
  if (compared) {
    const probesBoth = probes.filter((id) => ran(baseline, id));
    if (probesBoth.length && isShareRegression(share(rows, probesBoth), share(baseline, probesBoth))) refusals.push('promotion_probe_regression');
    const both = reproduction.filter((id) => ran(baseline, id));
    if (methodChecked && both.length && isShareRegression(jointShare(rows, both), jointShare(baseline, both))) refusals.push('promotion_joint_worse_than_existing');
  }

  // each track on its own research families
  const trackNames = [...new Set(real.map((id) => index[id].family).filter((t) => typeof t === 'string' && t))].sort();
  const tracks = {};
  // A numerical reproduction in development can conceal an unspecified method. A missing
  // method check is inconclusive. Only workflows that actually used that card are affected.
  const methodVerified = new Set((verification?.cards ?? [])
    .filter((card) => card.verified === true && card.methodVerified === true).map((card) => card.digest));
  const assigned = report.answersCards?.[arm] ?? {};
  for (const track of trackNames) {
    const trackReproduction = reproduction.filter((id) => index[id].family === track);
    const trackChallenges = challenges.filter((id) => index[id].family === track);
    const numeric = researchPromotion(trackReproduction.map((id) => ({ paper: id, publication: publication(id), passed: rows[id]?.outcome === 'correct' })));
    const trackJoint = researchPromotion(trackReproduction.map((id) => ({ paper: id, publication: publication(id), passed: joint(rows, id) })));
    const trackRefusals = [];
    const unverifiedCards = [...new Set([...trackReproduction, ...trackChallenges]
      .map((id) => assigned[id]).filter((digest) => digest && !methodVerified.has(digest)))].sort();
    if (methodChecked && unverifiedCards.length) trackRefusals.push('track_card_method_unverified');
    if (compared) {
      const both = trackReproduction.filter((id) => ran(baseline, id));
      const challengesBoth = trackChallenges.filter((id) => ran(baseline, id));
      if (!both.length && trackReproduction.length) trackRefusals.push('track_baseline_empty');
      if (both.length && isShareRegression(share(rows, both), share(baseline, both))) trackRefusals.push('track_worse_than_existing');
      if (methodChecked && both.length && isShareRegression(jointShare(rows, both), jointShare(baseline, both))) trackRefusals.push('track_joint_worse_than_existing');
      if (challengesBoth.length && isShareRegression(share(rows, challengesBoth), share(baseline, challengesBoth))) trackRefusals.push('track_challenge_regression');
    }
    tracks[track] = { reproductionCases: trackReproduction.length, challengeCases: trackChallenges.length, publications: trackJoint.attempted,
      belowPromotionMinimum: trackJoint.attempted < RESEARCH_PROMOTION_MINIMUM_PAPERS, numeric, joint: trackJoint, unverifiedCards, refusals: trackRefusals.sort(),
      qualifies: trackJoint.qualifies && !trackRefusals.length };
  }
  const allRefusals = [...new Set(refusals)].sort();
  const promotableTracks = methodChecked && !allRefusals.length ? trackNames.filter((track) => tracks[track].qualifies) : [];
  const pooledWithoutTrack = (legacy.promotion.qualifies || jointPromotion.qualifies) && !trackNames.some((track) => tracks[track].joint.qualifies);
  const comparison = comparisonEligibility({ report, arm, compared, baseline, rows, index, reproduction, trackNames, methodChecked, registrationReading,
    duplicateResearchFamilies, baselineMissing, baselineMethodUnknown });
  const deterministicReplicationFloorMet = promotableTracks.length > 0;
  const eligibleSet = new Set(comparison.eligiblePopulations ?? []);
  const productionPromotableTracks = deterministicReplicationFloorMet
    ? promotableTracks.filter((track) => eligibleSet.has(track))
    : [];
  const productionPromotionEligible = deterministicReplicationFloorMet && productionPromotableTracks.length > 0;

  return {
    schema: DECISION_SCHEMA, arm, qualifies: deterministicReplicationFloorMet,
    deterministicReplicationFloorMet, productionPromotionEligible, productionPromotableTracks,
    promotableTracks, refusals: allRefusals,
    promotion: legacy.promotion, notRun: legacy.notRun, validatedReferenceView: legacy.validatedReferenceView,
    claims: { numericReproduction: legacy.promotion.qualifies, methodConformantReproduction: jointPromotion.qualifies,
      promotableTracks, productionPromotableTracks, productionPromotionEligible, comparativeImprovement: 'not-claimed' },
    methodConformance: { version: methodChecked ? METHOD_CONFORMANCE_VERSION : (report.methodConformanceVersion ?? null), checked: methodChecked,
      executedRows: methodCounts, numericPassNotJoint: numericNotJoint, invalid, jointPromotion },
    tracks,
    pooling: { pooledWithoutTrack, note: 'the pooled reading is reported only; a track is promoted on its own research families' },
    registration: registrationReading,
    studyIdentity: { duplicateResearchFamilies, retractionUnchecked, trackless, retractedChallengesMissed },
    costCheck: { checked: Boolean(requireCostRecord || hasArmsBlock), unknown: costUnknown, cny: armCost?.cny ?? null, rowsWithUnknownCost: armCost?.rowsWithUnknownCost ?? null },
    baseline: compared ? { arm: BASELINE_ARM, present: Boolean(baseline), missingCases: baselineMissing, methodUnknown: baselineMethodUnknown }
      : { arm: BASELINE_ARM, present: true, isThisArm: true },
    comparison,
    legacy: { schema: LEGACY_DECISION_SCHEMA, qualifies: legacy.qualifies, refusals: legacy.refusals },
    inputs: { canonicalisation: 'decide.mjs canonical sha256', report: sha(report), registration: sha(registration), verification: sha(verification ?? null) },
  };
}

/** Whether a comparative claim against the existing arm may be tested at all; never whether one holds. */
function comparisonEligibility({ report, arm, compared, baseline, rows, index, reproduction, trackNames, methodChecked, registrationReading, duplicateResearchFamilies,
  baselineMissing, baselineMethodUnknown }) {
  const floor = COMPARISON_MINIMUM_GROUPS;
  if (!compared) return { status: 'not-applicable', reason: 'comparison_arm_is_baseline', procedure: COMPARISON_PROCEDURE, minimumGroups: floor, claim: 'none' };
  const reasons = [];
  if (!methodChecked) reasons.push('comparison_method_unchecked');
  if (!baseline || baselineMissing.length) reasons.push('comparison_baseline_incomplete');
  if (baselineMethodUnknown.length) reasons.push('comparison_baseline_method_unknown');
  if (!registrationReading.complete) reasons.push('comparison_registration_incomplete');
  if (duplicateResearchFamilies.length) reasons.push('comparison_duplicate_research_family');
  /** A group is a research family whose every confirmation reproduction case both arms ran. */
  const groupsOf = (ids) => {
    const families = new Map();
    for (const id of ids) {
      const key = researchFamilyKey(index[id].researchFamily);
      families.set(key, (families.get(key) ?? true) && ran(rows, id) && ran(baseline, id));
    }
    return [...families.values()].filter(Boolean).length;
  };
  const populations = {};
  for (const track of trackNames) {
    const groups = groupsOf(reproduction.filter((id) => index[id].family === track));
    populations[track] = { groups, floorMet: groups >= floor, ...(groups >= floor ? {} : { reason: 'comparison_below_minimum_groups' }) };
  }
  const eligiblePopulations = reasons.length ? [] : trackNames.filter((track) => populations[track].floorMet);
  return {
    status: eligiblePopulations.length ? 'floor-met-inference-not-run' : 'descriptive-only', procedure: COMPARISON_PROCEDURE, minimumGroups: floor, baseline: BASELINE_ARM,
    populations, eligiblePopulations, reasons: reasons.sort(), pooledGroups: groupsOf(reproduction),
    recordedPaired: report.paired?.[`${arm} - ${BASELINE_ARM}`] ?? null, claim: 'none',
    note: 'the floor is necessary, not sufficient: a claim needs the registered paired procedure and its remaining conditions; tracks are not pooled to reach it',
  };
}

async function main() {
  const { values } = parseArgs({ options: { report: { type: 'string' }, registration: { type: 'string' }, cards: { type: 'string' }, arm: { type: 'string', default: 'verified-method' }, out: { type: 'string' } } });
  if (!values.report || !values.registration || !values.cards) throw new Error('usage: --report R --registration G --cards V [--arm A] [--out F]');
  const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
  const decision = decidePromotion({ report: await read(values.report), registration: await read(values.registration), verification: await read(values.cards), arm: values.arm });
  const text = JSON.stringify(decision, null, 1) + '\n';
  if (values.out) await writeFile(values.out, text);
  process.stdout.write(text);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
