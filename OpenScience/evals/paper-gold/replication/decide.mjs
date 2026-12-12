/**
 * Whether a verified method may be promoted, read from a replication report (replication.py score). Pure apart from the files it reads.
 *
 *   node decide.mjs --report report.json --registration registration.json --cards card-verification.json [--arm verified-method] [--out decision.json]
 *
 * The rule is promotion.mjs's, unchanged: one outcome per publication (here a research family), the first measured outcome stands, at least five
 * reproduced publications and a one-sided 95% Clopper-Pearson lower bound of at least one half. Only confirmation publications count, only real
 * sources (a synthetic probe reproduces nothing), and a failure is not hidden by a pass. Before that rule is read, a promotion is refused under a
 * named code when it would be invalid whatever the count:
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
 * The denominator is every confirmation reproduction case of a real source: a case the arm did not run counts as not reproduced (an arm cannot
 * leave out the cases it would fail), and the comparisons with the existing arm are read on the cases the existing arm ran, the arm's own
 * not-run counting as failures there too.
 *
 * The validated view (references the independent implementation reproduces from their own inputs) is reported beside the decision and decides
 * nothing: which references are questionable was learnt after scoring, so it cannot be the denominator a promotion is judged on.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { researchPromotion } from '../promotion.mjs';

export const REPORT_SCHEMA = 'paper-replication-report/2';
export const PROMOTION_REFUSALS = Object.freeze(['promotion_report_schema', 'promotion_arm_empty', 'promotion_baseline_empty', 'promotion_card_problem', 'promotion_card_unverified', 'promotion_registration_mismatch',
  'promotion_retracted_source', 'promotion_challenge_regression', 'promotion_worse_than_existing']);
const REPRODUCTION_KINDS = new Set(['reproduce', 'negative']);

/** RFC-8785-free canonical JSON for the registration digest: keys sorted, as Python's json.dumps(sort_keys=True, separators=(',', ':')). */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

/** Python's json.dumps(ensure_ascii=False) and JSON.stringify agree on strings except for these escapes, which the registration does not hold. */
function sha(value) { return createHash('sha256').update(canonical(value)).digest('hex'); }

const ran = (rows, id) => Boolean(rows?.[id]) && rows[id].outcome !== 'not-run';
/** The correct share of `ids`, a case the arm did not run counting as not correct; null for no case. */
function share(rows, ids) {
  return ids.length ? ids.filter((id) => rows?.[id]?.outcome === 'correct').length / ids.length : null;
}

/**
 * @param {{ report: any, registration: any, verification: any, arm?: string }} input
 */
export function decidePromotion({ report, registration, verification, arm = 'verified-method' }) {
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
    if (challenges.length && share(rows, challenges) < share(existing, challenges)) refusals.push('promotion_challenge_regression');
    if (both.length && share(rows, both) < share(existing, both)) refusals.push('promotion_worse_than_existing');
  }
  const validatedIds = reproduction.filter((id) => report.independent?.rows?.[id]?.status === 'agrees');
  const validated = researchPromotion(validatedIds.map((id) => ({ paper: id, publication: index[id].researchFamily, passed: rows[id]?.outcome === 'correct' })));
  return { schema: 'paper-replication-decision/1', arm, qualifies: promotion.qualifies && !refusals.length, refusals: [...new Set(refusals)].sort(), promotion,
    notRun: reproduction.filter((id) => !ran(rows, id)).sort(), validatedReferenceView: { ...validated, note: 'reported only; it decides nothing' } };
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
